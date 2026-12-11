import type * as Ai from "ai";
import { generateText } from "ai";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { demoConversation, demoPersonas } from "../../shared/demo.ts";
import { MESSAGE_MAX_LENGTH } from "../../shared/messages.ts";
import { encodeVoice, VOICE_SAMPLE_RATE } from "../../shared/voice.ts";
import type { Env } from "../../server/platform/env.ts";
import { seal, translationAad } from "../../server/sealed.ts";
import { DEMO_DAILY_CHARACTER_BUDGET, DEMO_DAILY_MESSAGE_LIMIT } from "../../server/session.ts";
import { env, mintToken, roomFeed, sweep, SWEEP_SECRET, TestClient } from "./harness.ts";

/*
 * The showcase (one shared read-only account reading the sample conversation) and the visitor
 * demo (a throwaway account per click with its own copy). Both are off by default. Bedrock
 * isn't configured here, so seeded translations stay pending; tests that need finished ones
 * write them directly.
 */

// Bedrock, faked at the AI SDK, for the persona replies; most tests run without it.
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof Ai>()),
  generateText: vi.fn(),
}));
const generate = vi.mocked(generateText);

const showcaseOn: Partial<Env> = { SHOWCASE_ENABLED: true };
const demoOn: Partial<Env> = { DEMO_ENABLED: true };

const voiceLine = demoConversation.findIndex((line) => line.voice);
const tone = () =>
  encodeVoice(
    Float32Array.from({ length: VOICE_SAMPLE_RATE / 2 }, (_, i) => Math.sin(i / 10) * 0.2),
  );

function seed(body: Record<string, unknown> = {}, secret = SWEEP_SECRET) {
  return new TestClient().request("/api/internal/demo/seed", {
    method: "POST",
    body,
    headers: { "X-Sweep-Secret": secret },
  });
}

/** A client signed in as the account behind demo credentials (as the browser would be). */
async function signedInAs(email: string, envOverrides: Partial<Env> = {}) {
  const row = await env.DB.prepare(`select "id", "name" from "user" where "email" = ?`)
    .bind(email)
    .first<{ id: string; name: string }>();
  if (!row) throw new Error(`No account for ${email}`);
  const token = await mintToken({ sub: row.id, email, name: row.name, email_verified: true });
  return { id: row.id, client: new TestClient({ token, env: envOverrides }) };
}

let sampleRoomId: string;

beforeAll(async () => {
  const seeded = await seed({ voices: { [voiceLine]: Buffer.from(tone()).toString("base64") } });
  if (seeded.status !== 200 && seeded.status !== 409) {
    throw new Error(`Seed failed: ${seeded.status} ${JSON.stringify(seeded.data)}`);
  }
  // Another run left one behind: start from a fresh copy.
  const fresh =
    seeded.status === 409
      ? await seed({ reset: true, voices: { [voiceLine]: Buffer.from(tone()).toString("base64") } })
      : seeded;
  expect(fresh.status).toBe(200);
  sampleRoomId = fresh.data.roomId;
});

describe("seeding", () => {
  it("needs the sweep secret", async () => {
    expect((await seed({}, "wrong")).status).toBe(404);
  });

  it("writes the conversation, its voice line and every translation", async () => {
    const counts = await env.DB.prepare(
      `select count(distinct m."id")::int as "messages",
         count(t."id")::int as "translations",
         (select count(*)::int from "messageTranscription" x join "message" y on y."id" = x."messageId"
          where y."roomId" = ?1 and x."status" = 'done') as "voice"
       from "message" m left join "messageTranslation" t on t."messageId" = m."id"
       where m."roomId" = ?1`,
    )
      .bind(sampleRoomId)
      .first<{ messages: number; translations: number; voice: number }>();
    expect(counts).toEqual({
      messages: demoConversation.length,
      translations: demoConversation.length * 5,
      voice: 1,
    });
  });

  it("refuses to seed twice unless asked to reset", async () => {
    expect((await seed()).status).toBe(409);
  });

  it("rejects a recording for a text line", async () => {
    const textLine = demoConversation.findIndex((line) => !line.voice);
    const response = await seed({
      reset: true,
      voices: { [textLine]: Buffer.from(tone()).toString("base64") },
    });
    expect(response.status).toBe(400);
  });
});

describe("showcase", () => {
  it("is off unless enabled", async () => {
    const config = await new TestClient().request("/api/config");
    expect(config.data).toMatchObject({ demoEnabled: false, showcaseEnabled: false });
    const response = await new TestClient().request("/api/demo/showcase", {
      method: "POST",
      body: {},
    });
    expect(response.status).toBe(404);
  });

  it("hands out the showcase account's credentials", async () => {
    const response = await new TestClient({ env: showcaseOn }).request("/api/demo/showcase", {
      method: "POST",
      body: {},
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.data.email).toMatch(/^showcase@/);
    expect(response.data.password).toHaveLength(32);
    // Derived, so every visitor gets the same one and sign-ins can't race.
    const again = await new TestClient({ env: showcaseOn }).request("/api/demo/showcase", {
      method: "POST",
      body: {},
    });
    expect(again.data.password).toBe(response.data.password);
  });

  it("reads the sample but can't write anything others would see", async () => {
    const { client } = await signedInAs("showcase@demo.baleh.invalid");
    expect((await client.request("/api/me")).data.demo).toBe("showcase");
    const rooms = await client.request("/api/rooms");
    expect(rooms.data.rooms.map((room: { id: string }) => room.id)).toContain(sampleRoomId);
    const history = await client.request(`/api/rooms/${sampleRoomId}/messages`);
    expect(history.status).toBe(200);

    expect((await client.sendMessage(sampleRoomId, "hello")).status).toBe(403);
    for (const [method, path, body] of [
      ["POST", "/api/rooms", { name: "Mine" }],
      ["PATCH", `/api/rooms/${sampleRoomId}`, { name: "Renamed" }],
      ["POST", `/api/rooms/${sampleRoomId}/invitations`, { email: "someone@example.com" }],
      ["PATCH", "/api/me", { displayName: "Vandal" }],
      ["POST", `/api/rooms/${sampleRoomId}/leave`, undefined],
    ] as const) {
      expect((await client.request(path, { method, body })).status, `${method} ${path}`).toBe(403);
    }
    const language = await client.request("/api/me/language", {
      method: "PUT",
      body: { preferredLanguage: "de" },
    });
    expect(language.status).toBe(200);
    await client.request("/api/me/language", { method: "PUT", body: { preferredLanguage: "en" } });
  });
});

describe("visitor demo", () => {
  it("is off unless enabled", async () => {
    const response = await new TestClient().request("/api/demo", { method: "POST", body: {} });
    expect(response.status).toBe(404);
  });

  it("makes an account with its own copy of the sample, translations included", async () => {
    // A finished translation in the sample, as Bedrock would leave it.
    const sample = await env.DB.prepare(
      `select m."id" from "message" m join "demoAccount" d on d."userId" = m."senderId"
       where m."roomId" = ? and d."kind" = 'persona' order by m."createdAt" limit 1`,
    )
      .bind(sampleRoomId)
      .first<{ id: string }>();
    await env.DB.prepare(
      `update "messageTranslation" set "status" = 'done', "sealedText" = ?
       where "messageId" = ? and "targetLanguage" = 'de'`,
    )
      .bind(
        await seal(env.MESSAGE_KEY, "Hallo zusammen!", translationAad(sample!.id, "de")),
        sample!.id,
      )
      .run();

    const response = await new TestClient({ env: demoOn }).request("/api/demo", {
      method: "POST",
      body: { language: "de" },
    });
    expect(response.status).toBe(201);
    expect(response.data.email).toMatch(/^guest-.+@demo\.baleh\.invalid$/);

    const visitor = await signedInAs(response.data.email, demoOn);
    const me = await visitor.client.request("/api/me");
    expect(me.data).toMatchObject({ demo: "visitor", preferredLanguage: "de" });
    const rooms = await visitor.client.request("/api/rooms");
    expect(rooms.data.rooms).toHaveLength(1);
    const roomId: string = rooms.data.rooms[0].id;
    expect(roomId).not.toBe(sampleRoomId);

    const history = await visitor.client.request(`/api/rooms/${roomId}/messages`);
    const messages: {
      id: string;
      senderId: string;
      text: string;
      transcription: string | null;
      translations: { language: string; status: string; text: string | null }[];
    }[] = history.data.messages;
    expect(messages).toHaveLength(demoConversation.length);
    // The visitor stands in for the showcase account.
    const ownLines = demoConversation.filter((line) => line.from === "you").length;
    expect(messages.filter((m) => m.senderId === visitor.id)).toHaveLength(ownLines);
    const greeting = messages.find((m) => m.text === demoConversation[0]!.text);
    expect(greeting?.translations).toContainEqual(
      expect.objectContaining({ language: "de", status: "done", text: "Hallo zusammen!" }),
    );
    // The recording was copied, and plays.
    const voice = messages.find((m) => m.transcription === "done");
    expect(voice).toBeDefined();
    const audio = await visitor.client.fetch(`/api/rooms/${roomId}/messages/${voice!.id}/voice`);
    expect(audio.status).toBe(200);

    // It can talk in its room, and nothing more.
    expect((await visitor.client.sendMessage(roomId, "Hallo!")).status).toBe(201);
    expect(
      (await visitor.client.request("/api/rooms", { method: "POST", body: { name: "x" } })).status,
    ).toBe(403);
    expect(
      (
        await visitor.client.request(`/api/rooms/${roomId}/invitations`, {
          method: "POST",
          body: { email: "friend@example.com" },
        })
      ).status,
    ).toBe(403);
    // The sample itself stays out of reach.
    expect((await visitor.client.request(`/api/rooms/${sampleRoomId}`)).status).toBe(404);
  });

  it("has a small daily budget", async () => {
    const created = await new TestClient({ env: demoOn }).request("/api/demo", {
      method: "POST",
      body: {},
    });
    const visitor = await signedInAs(created.data.email, demoOn);
    const roomId = (await visitor.client.request("/api/rooms")).data.rooms[0].id;
    const long = "a".repeat(MESSAGE_MAX_LENGTH);
    const allowed = Math.floor(DEMO_DAILY_CHARACTER_BUDGET / MESSAGE_MAX_LENGTH);
    for (let i = 0; i < allowed; i += 1) {
      expect((await visitor.client.sendMessage(roomId, long)).status).toBe(201);
    }
    expect((await visitor.client.sendMessage(roomId, long)).status).toBe(429);
  });

  it("can send only a few messages", async () => {
    const created = await new TestClient({ env: demoOn }).request("/api/demo", {
      method: "POST",
      body: {},
    });
    const visitor = await signedInAs(created.data.email, demoOn);
    const roomId = (await visitor.client.request("/api/rooms")).data.rooms[0].id;
    for (let i = 0; i < DEMO_DAILY_MESSAGE_LIMIT; i += 1) {
      expect((await visitor.client.sendMessage(roomId, `Hi ${i}`)).status).toBe(201);
    }
    expect((await visitor.client.sendMessage(roomId, "One more")).status).toBe(429);
  });

  it("expires an hour after it's made", async () => {
    const created = await new TestClient({ env: demoOn }).request("/api/demo", {
      method: "POST",
      body: {},
    });
    const row = await env.DB.prepare(
      `select d."expiresAt", d."createdAt" from "demoAccount" d
       join "user" u on u."id" = d."userId" where u."email" = ?`,
    )
      .bind(created.data.email)
      .first<{ expiresAt: string; createdAt: string }>();
    const lifetime = Date.parse(row!.expiresAt) - Date.parse(row!.createdAt);
    expect(lifetime).toBeGreaterThan(59 * 60_000);
    expect(lifetime).toBeLessThan(61 * 60_000);
  });

  it("signs out at expiry and is deleted, with its room, by the sweep", async () => {
    const created = await new TestClient({ env: demoOn }).request("/api/demo", {
      method: "POST",
      body: {},
    });
    const visitor = await signedInAs(created.data.email, demoOn);
    const roomId = (await visitor.client.request("/api/rooms")).data.rooms[0].id;
    await env.DB.prepare(`update "demoAccount" set "expiresAt" = ? where "userId" = ?`)
      .bind(new Date(Date.now() - 1000).toISOString(), visitor.id)
      .run();
    expect((await visitor.client.request("/api/me")).status).toBe(401);

    expect((await sweep()).status).toBe(200);
    const left = await env.DB.prepare(
      `select (select count(*)::int from "user" where "id" = ?1) as "users",
         (select count(*)::int from "room" where "id" = ?2) as "rooms"`,
    )
      .bind(visitor.id, roomId)
      .first();
    expect(left).toEqual({ users: 0, rooms: 0 });
    // The personas and the sample are untouched.
    const personas = await env.DB.prepare(
      `select count(*)::int as "count" from "demoAccount" where "kind" = 'persona'`,
    ).first<{ count: number }>();
    expect(personas?.count).toBe(demoPersonas.length);
    expect(
      await env.DB.prepare(`select 1 from "room" where "id" = ?`).bind(sampleRoomId).first(),
    ).not.toBeNull();
  });
});

describe("persona replies", () => {
  const bedrockOn: Partial<Env> = {
    ...demoOn,
    BEDROCK_REGION: "us-east-1",
    TRANSLATION_MODEL_ID: "test-model",
  };

  /** Bedrock stand-in: translations come back tagged, replies say `reply`. */
  function fakeModel(reply: { text: string; finishReason?: string }) {
    generate.mockImplementation((async ({ prompt }: { prompt: string }) => {
      const translation = /^Translate from .+ to (.+):\n\n([\s\S]*)$/.exec(prompt);
      if (translation)
        return { text: `[${translation[1]}] ${translation[2]}`, finishReason: "stop" };
      return { finishReason: "stop", ...reply };
    }) as unknown as typeof generateText);
  }

  beforeEach(() => {
    generate.mockReset();
  });

  async function visitorInRoom() {
    const created = await new TestClient({ env: demoOn }).request("/api/demo", {
      method: "POST",
      body: { language: "en" },
    });
    const visitor = await signedInAs(created.data.email, bedrockOn);
    const roomId: string = (await visitor.client.request("/api/rooms")).data.rooms[0].id;
    return { ...visitor, roomId };
  }

  it("a persona answers in its own language, and the visitor sees it translated", async () => {
    fakeModel({ text: "¡Qué bien, nos vemos el sábado!" });
    const { id, client, roomId } = await visitorInRoom();
    const feed = roomFeed(id, roomId);

    const sent = await client.sendMessage(roomId, "Can't wait for Saturday!");
    expect(sent.status).toBe(201);
    // Nobody but bots would read it in their languages.
    expect(sent.data.translations).toEqual([]);

    const typing = await feed.next("typing");
    expect(typing.typing).toBe(true);
    const reply = feed.ofType("message").find((event) => event.message.senderId !== id)!.message;
    expect(reply.senderId).toBe(typing.userId);
    expect(reply.text).toBe("¡Qué bien, nos vemos el sábado!");
    expect(reply.language).not.toBe("en");
    expect(reply.translations).toEqual([{ language: "en", status: "pending", text: null }]);
    expect(await feed.next("translation")).toMatchObject({
      messageId: reply.id,
      translation: {
        language: "en",
        status: "done",
        text: "[English] ¡Qué bien, nos vemos el sábado!",
      },
    });
    // It saw the conversation, the visitor's line last.
    const call = generate.mock.calls.find(([options]) =>
      String(options.prompt).startsWith("The chat so far"),
    );
    expect(String(call?.[0].prompt)).toMatch(/Guest: Can't wait for Saturday!$/);
  });

  it("stays quiet when the guardrail stops it", async () => {
    fakeModel({ text: "Blocked by the translation guardrail.", finishReason: "content-filter" });
    const { id, client, roomId } = await visitorInRoom();
    const feed = roomFeed(id, roomId);
    expect((await client.sendMessage(roomId, "Something rude")).status).toBe(201);
    expect(feed.ofType("message").every((event) => event.message.senderId === id)).toBe(true);
    expect(feed.ofType("typing").map((event) => event.typing)).toEqual([true, false]);
  });

  it("shows every persona online", async () => {
    const { client, roomId } = await visitorInRoom();
    const response = await client.roomEvent(roomId, { type: "visibility", visible: true });
    expect(response.status).toBe(200);
    const names = response.data.online.map((person: { displayName: string }) => person.displayName);
    expect(names).toEqual(expect.arrayContaining(demoPersonas.map((persona) => persona.name)));
    expect(names).toContain("Guest");
  });

  it("needs Bedrock", async () => {
    const created = await new TestClient({ env: demoOn }).request("/api/demo", {
      method: "POST",
      body: {},
    });
    const visitor = await signedInAs(created.data.email, demoOn);
    const roomId: string = (await visitor.client.request("/api/rooms")).data.rooms[0].id;
    const feed = roomFeed(visitor.id, roomId);
    expect((await visitor.client.sendMessage(roomId, "Hi")).status).toBe(201);
    expect(generate).not.toHaveBeenCalled();
    expect(feed.ofType("typing")).toEqual([]);
  });
});
