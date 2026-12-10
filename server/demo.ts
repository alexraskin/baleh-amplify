import { createHmac, randomBytes } from "node:crypto";

import { createServerAdmin } from "@aws-amplifygen3/auth-js/server";
import { z } from "zod";

import {
  createDemoSchema,
  demoConversation,
  demoPersonas,
  demoRoomName,
  demoSeedSchema,
  demoShowcase,
  type DemoCredentials,
} from "../shared/demo.ts";
import { languageCodes, type LanguageCode } from "../shared/languages.ts";
import { voiceDuration } from "../shared/voice.ts";
import { HttpError, json, parseJson } from "./http.ts";
import { deletePrefix, deleteRoomMedia } from "./media.ts";
import type { Statement } from "./platform/db.ts";
import type { Env } from "./platform/env.ts";
import { messageAad, seal, translationAad, unseal } from "./sealed.ts";
import { assertSameOrigin, type DemoAccountKind } from "./session.ts";
import { sweepAuthorized } from "./sweep-auth.ts";
import { translateMessage } from "./translation.ts";

/*
 * Two ways in without an account, both off unless their flag is set (Terraform:
 * `showcase_enabled`, `demo_enabled`):
 *
 * - Showcase (SHOWCASE_ENABLED): one shared account that reads the sample conversation.
 *   It is read-only (server/index.ts), so it never spends anything; the sample is translated
 *   into every language when it's seeded, so switching language costs nothing either.
 * - Visitor demo (DEMO_ENABLED): each click makes a throwaway account with its own copy of
 *   the sample, deleted after an hour. Copies reuse the stored translations, so a new demo costs
 *   nothing until the visitor writes; then their sends count against small per-account limits
 *   and one daily total for all visitors (chargeDailyBudget).
 *
 * The sample is seeded once per environment: `mise run demo:seed` (scripts/seed-showcase.ts)
 * records the voice lines and posts them to POST /api/internal/demo/seed.
 */

const DEMO_DOMAIN = "demo.baleh.invalid";
const showcaseEmail = `showcase@${DEMO_DOMAIN}`;
const personaEmail = (slug: string) => `persona-${slug}@${DEMO_DOMAIN}`;

/** How long a visitor account lasts. The sweep deletes it after this. */
export const VISITOR_LIFETIME_MS = 60 * 60 * 1000;
/** Visitor accounts made per UTC day, across everyone. */
export const DEMO_DAILY_ACCOUNTS = 100;
/** Visitor accounts made per minute, across everyone. */
const DEMO_ACCOUNTS_PER_MINUTE = 10;
/** Showcase sign-ins per minute, across everyone (each one is two auth admin calls). */
const SHOWCASE_SIGN_INS_PER_MINUTE = 30;
/** Expired visitors removed per sweep run (production sweeps hourly; visitors last an hour). */
const SWEEP_BATCH = 50;
/**
 * The seed translates inline until this much time has passed; the sweep does the rest. Kept
 * under Amplify's ~25 s origin timeout, or the seed answers 504 after the rows are written.
 */
const SEED_TRANSLATE_MS = 20_000;

const noStore = { "Cache-Control": "no-store" };

function admin(env: Env) {
  return createServerAdmin({ baseUrl: `${env.BACKEND_URL}/auth` });
}

function adminFailed(action: string, error: { code?: string; status?: number }): never {
  console.error(`Demo: ${action} failed`, error.code, error.status);
  throw new HttpError(503, "The demo isn't available right now.");
}

/** A global fixed-window counter (no user): throws 429 past `limit` per minute. */
async function assertGlobalRate(env: Env, key: string, limit: number) {
  const row = await env.DB.prepare(
    `insert into "rateLimit" ("key", "window", "count") values (?1, ?2, 1)
     on conflict ("key", "window") do update set "count" = "rateLimit"."count" + 1
     returning "count"`,
  )
    .bind(key, new Date().toISOString().slice(0, 16))
    .first<{ count: number }>();
  if ((row?.count ?? 0) > limit) {
    throw new HttpError(429, "The demo is busy. Try again in a minute.");
  }
}

/** A password for the auth service: random, or derived (the showcase's, so it's stable). */
function randomPassword() {
  return randomBytes(24).toString("base64url");
}

function showcasePassword(env: Env, userId: string) {
  if (!env.SIGNING_SECRET) throw new HttpError(503, "The demo isn't available right now.");
  return createHmac("sha256", env.SIGNING_SECRET)
    .update(`showcase:${userId}`)
    .digest("base64url")
    .slice(0, 32);
}

/** The auth account for a fixed demo address, created (password unknown to anyone) if new. */
async function ensureAuthUser(env: Env, email: string, name: string) {
  const { data, error } = await admin(env).listUsers({
    search: { field: "email", value: email, operator: "contains" },
    limit: 10,
  });
  if (error) adminFailed("lookup", error);
  const existing = data.users.find((user) => user.email?.toLowerCase() === email);
  if (existing) return existing.id;
  const created = await admin(env).createUser({
    email,
    name,
    password: randomPassword(),
    data: { emailVerified: true },
  });
  if (created.error || !created.data.user) adminFailed("create", created.error ?? {});
  return created.data.user.id;
}

/** The app's profile row and demo marker for an account the server made. */
function profileStatements(
  env: Env,
  account: { id: string; email: string; name: string; language: LanguageCode },
  kind: DemoAccountKind,
  expiresAt: string | null,
): Statement[] {
  return [
    env.DB.prepare(
      `insert into "user" ("id", "name", "email", "displayName", "preferredLanguage")
       values (?1, ?2, ?3, ?2, ?4)
       on conflict ("id") do update set "name" = excluded."name",
         "displayName" = excluded."displayName", "preferredLanguage" = excluded."preferredLanguage",
         "email" = excluded."email", "updatedAt" = private.iso_now()`,
    ).bind(account.id, account.name, account.email, account.language),
    env.DB.prepare(
      `insert into "demoAccount" ("userId", "kind", "expiresAt") values (?1, ?2, ?3)
       on conflict ("userId") do update set "kind" = excluded."kind",
         "expiresAt" = excluded."expiresAt"`,
    ).bind(account.id, kind, expiresAt),
  ];
}

/** The sample conversation: the newest room the showcase account owns. */
async function sampleRoomId(env: Env) {
  const row = await env.DB.prepare(
    `select rm."roomId" from "roomMember" rm
     join "demoAccount" d on d."userId" = rm."userId"
     where d."kind" = 'showcase' and rm."role" = 'owner'
     order by rm."joinedAt" desc limit 1`,
  ).first<{ roomId: string }>();
  return row?.roomId ?? null;
}

/** Translates the given messages a few at a time until the time budget runs out. */
async function translateFor(env: Env, messageIds: string[], budgetMs: number) {
  const deadline = Date.now() + budgetMs;
  const queue = [...messageIds];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let id = queue.shift(); id && Date.now() < deadline; id = queue.shift()) {
        await translateMessage(env, id);
      }
    }),
  );
}

/**
 * POST /api/internal/demo/seed (sweep secret). Creates the showcase and persona accounts if
 * they're missing and writes the sample conversation, with voice lines from the request.
 * Every line is queued for translation into every language; most finish here, the sweep
 * finishes the rest.
 */
export async function seedShowcase(request: Request, env: Env) {
  if (!sweepAuthorized(request, env)) throw new HttpError(404, "Not found");
  const { voices, reset } = await parseJson(request, demoSeedSchema);

  const recordings = new Map<number, Uint8Array>();
  for (const [index, encoded] of Object.entries(voices)) {
    const line = demoConversation[Number(index)];
    if (!line?.voice) throw new HttpError(400, `Line ${index} isn't a voice line`);
    const bytes = new Uint8Array(Buffer.from(encoded, "base64"));
    try {
      voiceDuration(bytes);
    } catch {
      throw new HttpError(400, `Line ${index}: not a valid recording`);
    }
    recordings.set(Number(index), bytes);
  }

  const showcase = {
    id: await ensureAuthUser(env, showcaseEmail, demoShowcase.name),
    email: showcaseEmail,
    name: demoShowcase.name,
    language: demoShowcase.language,
  };
  const personas = new Map<string, { id: string; language: LanguageCode }>();
  const accounts: Statement[] = profileStatements(env, showcase, "showcase", null);
  for (const persona of demoPersonas) {
    const email = personaEmail(persona.slug);
    const id = await ensureAuthUser(env, email, persona.name);
    personas.set(persona.slug, { id, language: persona.language });
    accounts.push(
      ...profileStatements(
        env,
        { id, email, name: persona.name, language: persona.language },
        "persona",
        null,
      ),
    );
  }
  await env.DB.batch(accounts);

  const existing = await sampleRoomId(env);
  if (existing && !reset)
    throw new HttpError(409, "Already seeded. Send reset: true to replace it.");
  if (existing) {
    await env.DB.prepare(`delete from "room" where "id" = ?`).bind(existing).run();
    await deleteRoomMedia(env, existing);
  }

  const roomId = crypto.randomUUID();
  const now = Date.now();
  const spacing = 3 * 60_000;
  const statements: Statement[] = [
    env.DB.prepare(`insert into "room" ("id", "name", "createdBy") values (?, ?, ?)`).bind(
      roomId,
      demoRoomName,
      showcase.id,
    ),
    env.DB.prepare(
      `insert into "roomMember" ("roomId", "userId", "role") values (?, ?, 'owner')`,
    ).bind(roomId, showcase.id),
    ...[...personas.values()].map(({ id }) =>
      env.DB.prepare(
        `insert into "roomMember" ("roomId", "userId", "role") values (?, ?, 'member')`,
      ).bind(roomId, id),
    ),
  ];
  const messageIds: string[] = [];
  let lastAt = "";
  for (const [index, line] of demoConversation.entries()) {
    const sender = line.from === "you" ? showcase : personas.get(line.from)!;
    const id = crypto.randomUUID();
    const createdAt = new Date(now - (demoConversation.length - index) * spacing).toISOString();
    messageIds.push(id);
    lastAt = createdAt;
    statements.push(
      env.DB.prepare(
        `insert into "message" ("id", "roomId", "senderId", "sealedText", "originalLanguage",
           "createdAt", "updatedAt")
         values (?1, ?2, ?3, ?4, ?5, ?6, ?6)`,
      ).bind(
        id,
        roomId,
        sender.id,
        await seal(env.MESSAGE_KEY, line.text, messageAad(id)),
        sender.language,
        createdAt,
      ),
      env.DB.prepare(
        `insert into "messageTranslation" ("id", "messageId", "targetLanguage", "createdAt", "updatedAt")
         select replace(gen_random_uuid()::text, '-', ''), ?1, value, ?2, ?2
         from jsonb_array_elements_text(?3::jsonb) as j(value)`,
      ).bind(
        id,
        createdAt,
        JSON.stringify(languageCodes.filter((code) => code !== sender.language)),
      ),
    );
    const recording = recordings.get(index);
    if (recording) {
      // The recording was made from the line, so its text is the transcript: no Transcribe job.
      const key = `voice/${roomId}/${id}/${crypto.randomUUID()}`;
      await env.MEDIA.put(key, recording, {
        contentType: "audio/wav",
        metadata: { verified: "voice" },
      });
      statements.push(
        env.DB.prepare(
          `insert into "messageTranscription" ("messageId", "objectKey", "status", "createdAt", "updatedAt")
           values (?1, ?2, 'done', ?3, ?3)`,
        ).bind(id, key, createdAt),
      );
    }
  }
  statements.push(
    env.DB.prepare(`update "room" set "updatedAt" = ? where "id" = ?`).bind(lastAt, roomId),
  );
  try {
    await env.DB.batch(statements);
  } catch (error) {
    await deleteRoomMedia(env, roomId);
    throw error;
  }

  await translateFor(env, messageIds, SEED_TRANSLATE_MS);
  const pending = await env.DB.prepare(
    `select count(*)::int as "count" from "messageTranslation" t
     join "message" m on m."id" = t."messageId" where m."roomId" = ? and t."status" = 'pending'`,
  )
    .bind(roomId)
    .first<{ count: number }>();
  return json({
    roomId,
    messages: messageIds.length,
    voice: recordings.size,
    pendingTranslations: pending?.count ?? 0,
  });
}

/** POST /api/demo/showcase: credentials for the shared, read-only showcase account. */
export async function showcaseSignIn(request: Request, env: Env) {
  if (!env.SHOWCASE_ENABLED) throw new HttpError(404, "Not found");
  assertSameOrigin(request, env);
  await parseJson(request, z.object({}).strict());
  await assertGlobalRate(env, "demo:showcase", SHOWCASE_SIGN_INS_PER_MINUTE);

  const account = await env.DB.prepare(
    `select d."userId", u."email" from "demoAccount" d join "user" u on u."id" = d."userId"
     where d."kind" = 'showcase' limit 1`,
  ).first<{ userId: string; email: string }>();
  if (!account) throw new HttpError(503, "The demo isn't ready yet.");

  // Anyone signed in to it could change its password or turn on two-step sign-in and lock
  // the next visitor out, so every sign-in puts both back. The password is derived, not
  // stored, and the same each time, so two visitors signing in at once don't race.
  const password = showcasePassword(env, account.userId);
  const [reset, twoFactor] = await Promise.all([
    admin(env).setUserPassword({ userId: account.userId, newPassword: password }),
    admin(env).updateUser({ userId: account.userId, data: { twoFactorEnabled: false } }),
  ]);
  if (reset.error) adminFailed("password reset", reset.error);
  if (twoFactor.error) adminFailed("two-step reset", twoFactor.error);
  return json({ email: account.email, password } satisfies DemoCredentials, {
    headers: noStore,
  });
}

interface SampleMessage {
  id: string;
  senderId: string | null;
  sealedText: string | null;
  originalLanguage: LanguageCode;
  createdAt: string;
  objectKey: string | null;
}

/**
 * Copies the sample conversation into a new room for a visitor, who takes the showcase
 * account's place in it. Texts are re-sealed for their new rows; stored translations come
 * along, so nothing is translated again. Returns the statements and the voice objects to
 * write, so the caller can do it all in one transaction.
 */
async function copySample(env: Env, sampleId: string, visitorId: string, language: LanguageCode) {
  const { results: members } = await env.DB.prepare(
    `select rm."userId", d."kind" from "roomMember" rm
     join "demoAccount" d on d."userId" = rm."userId"
     where rm."roomId" = ? order by rm."joinedAt", rm."userId"`,
  )
    .bind(sampleId)
    .all<{ userId: string; kind: DemoAccountKind }>();
  const showcaseId = members.find((member) => member.kind === "showcase")?.userId;
  const personaIds = members.filter((m) => m.kind === "persona").map((m) => m.userId);
  if (!showcaseId || personaIds.length === 0) {
    throw new HttpError(503, "The demo isn't ready yet.");
  }

  const { results: messages } = await env.DB.prepare(
    `select m."id", m."senderId", m."sealedText", m."originalLanguage", m."createdAt",
       t."objectKey"
     from "message" m
     left join "messageTranscription" t on t."messageId" = m."id" and t."status" = 'done'
     where m."roomId" = ? and m."deletedAt" is null
     order by m."createdAt", m."id" limit 100`,
  )
    .bind(sampleId)
    .all<SampleMessage>();
  const { results: translations } = await env.DB.prepare(
    `select t."messageId", t."targetLanguage", t."sealedText"
     from "messageTranslation" t join "message" m on m."id" = t."messageId"
     where m."roomId" = ? and t."status" = 'done' and t."sealedText" is not null`,
  )
    .bind(sampleId)
    .all<{ messageId: string; targetLanguage: LanguageCode; sealedText: string }>();

  const roomId = crypto.randomUUID();
  const statements: Statement[] = [
    env.DB.prepare(`insert into "room" ("id", "name", "createdBy") values (?, ?, ?)`).bind(
      roomId,
      demoRoomName,
      personaIds[0],
    ),
    ...personaIds.map((id, index) =>
      env.DB.prepare(`insert into "roomMember" ("roomId", "userId", "role") values (?, ?, ?)`).bind(
        roomId,
        id,
        index === 0 ? "owner" : "member",
      ),
    ),
    env.DB.prepare(
      `insert into "roomMember" ("roomId", "userId", "role") values (?, ?, 'member')`,
    ).bind(roomId, visitorId),
  ];
  const voices: { from: string; to: string }[] = [];

  // The conversation ends a minute ago, keeping its spacing.
  const last = messages.at(-1);
  const shift = last ? Date.now() - 60_000 - Date.parse(last.createdAt) : 0;
  let lastAt = new Date().toISOString();

  for (const message of messages) {
    if (!message.sealedText) continue;
    const id = crypto.randomUUID();
    const createdAt = new Date(Date.parse(message.createdAt) + shift).toISOString();
    lastAt = createdAt;
    const texts = new Map<LanguageCode, string>();
    texts.set(
      message.originalLanguage,
      await unseal(env.MESSAGE_KEY, message.sealedText, messageAad(message.id)),
    );
    for (const row of translations) {
      if (row.messageId !== message.id) continue;
      texts.set(
        row.targetLanguage,
        await unseal(
          env.MESSAGE_KEY,
          row.sealedText,
          translationAad(message.id, row.targetLanguage),
        ),
      );
    }
    const ours = message.senderId === showcaseId;
    // The visitor's own typed lines read as written in their language.
    let original = message.originalLanguage;
    if (ours && !message.objectKey && texts.has(language)) original = language;

    statements.push(
      env.DB.prepare(
        `insert into "message" ("id", "roomId", "senderId", "sealedText", "originalLanguage",
           "createdAt", "updatedAt")
         values (?1, ?2, ?3, ?4, ?5, ?6, ?6)`,
      ).bind(
        id,
        roomId,
        ours ? visitorId : message.senderId,
        await seal(env.MESSAGE_KEY, texts.get(original)!, messageAad(id)),
        original,
        createdAt,
      ),
    );
    for (const [target, text] of texts) {
      if (target === original) continue;
      statements.push(
        env.DB.prepare(
          `insert into "messageTranslation"
             ("id", "messageId", "targetLanguage", "status", "sealedText", "createdAt", "updatedAt")
           values (replace(gen_random_uuid()::text, '-', ''), ?1, ?2, 'done', ?3, ?4, ?4)`,
        ).bind(
          id,
          target,
          await seal(env.MESSAGE_KEY, text, translationAad(id, target)),
          createdAt,
        ),
      );
    }
    if (message.objectKey) {
      const key = `voice/${roomId}/${id}/${crypto.randomUUID()}`;
      voices.push({ from: message.objectKey, to: key });
      statements.push(
        env.DB.prepare(
          `insert into "messageTranscription" ("messageId", "objectKey", "status", "createdAt", "updatedAt")
           values (?1, ?2, 'done', ?3, ?3)`,
        ).bind(id, key, createdAt),
      );
    }
  }
  statements.push(
    env.DB.prepare(`update "room" set "updatedAt" = ? where "id" = ?`).bind(lastAt, roomId),
  );
  return { roomId, statements, voices };
}

/** POST /api/demo: a throwaway visitor account with its own copy of the sample. */
export async function createVisitor(request: Request, env: Env) {
  if (!env.DEMO_ENABLED) throw new HttpError(404, "Not found");
  assertSameOrigin(request, env);
  const { language = "en" } = await parseJson(request, createDemoSchema);
  const sampleId = await sampleRoomId(env);
  if (!sampleId) throw new HttpError(503, "The demo isn't ready yet.");
  await assertGlobalRate(env, "demo:create", DEMO_ACCOUNTS_PER_MINUTE);

  const day = new Date().toISOString().slice(0, 10);
  const counted = await env.DB.prepare(
    `insert into "demoUsage" ("day", "accounts") values (?1, 1)
     on conflict ("day") do update set "accounts" = "demoUsage"."accounts" + 1
       where "demoUsage"."accounts" < ?2
     returning "accounts"`,
  )
    .bind(day, DEMO_DAILY_ACCOUNTS)
    .first();
  if (!counted) throw new HttpError(429, "The demo is full for today. Try again tomorrow.");

  const email = `guest-${crypto.randomUUID()}@${DEMO_DOMAIN}`;
  const password = randomPassword();
  const created = await admin(env).createUser({
    email,
    name: "Guest",
    password,
    data: { emailVerified: true },
  });
  if (created.error || !created.data.user) adminFailed("create", created.error ?? {});
  const userId = created.data.user.id;

  const copied: string[] = [];
  try {
    const expiresAt = new Date(Date.now() + VISITOR_LIFETIME_MS).toISOString();
    const copy = await copySample(env, sampleId, userId, language);
    for (const voice of copy.voices) {
      const object = await env.MEDIA.get(voice.from);
      if (!object) continue;
      await env.MEDIA.put(voice.to, await object.bytes(), {
        contentType: "audio/wav",
        metadata: { verified: "voice" },
      });
      copied.push(voice.to);
    }
    await env.DB.batch([
      ...profileStatements(
        env,
        { id: userId, email, name: "Guest", language },
        "visitor",
        expiresAt,
      ),
      ...copy.statements,
    ]);
  } catch (error) {
    // The auth account's delete cascades to anything of it that was written.
    if (copied.length > 0) await env.MEDIA.delete(copied).catch(() => {});
    await admin(env).deleteUser({ userId });
    throw error;
  }
  return json({ email, password } satisfies DemoCredentials, { status: 201, headers: noStore });
}

/**
 * Scheduled: deletes visitor accounts past their expiry, with their rooms and media. Runs
 * whether or not the demo is on, so turning it off still cleans up.
 */
export async function sweepDemoAccounts(env: Env, now = Date.now()) {
  const { results } = await env.DB.prepare(
    `select "userId" from "demoAccount" where "kind" = 'visitor' and "expiresAt" < ?
     order by "expiresAt" limit ?`,
  )
    .bind(new Date(now).toISOString(), SWEEP_BATCH)
    .all<{ userId: string }>();
  let removed = 0;
  for (const { userId } of results) {
    // Visitors only ever belong to their own copy of the sample.
    const { results: rooms } = await env.DB.prepare(
      `delete from "room" where "id" in (select "roomId" from "roomMember" where "userId" = ?)
       returning "id"`,
    )
      .bind(userId)
      .all<{ id: string }>();
    for (const room of rooms) await deleteRoomMedia(env, room.id);
    await deletePrefix(env, `avatars/${userId}/`);
    const { error } = await admin(env).deleteUser({ userId });
    if (error && error.status !== 404) {
      console.error("Demo: visitor delete failed", error.code, error.status);
      continue;
    }
    // Gone from auth already (404), or the cascade didn't reach this schema: remove the rows.
    await env.DB.prepare(`delete from "user" where "id" = ?`).bind(userId).run();
    removed += 1;
  }
  return removed;
}
