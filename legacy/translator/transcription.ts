import { isLanguageCode } from "../shared/languages.ts";
import { messageTextSchema } from "../shared/messages.ts";
import { voiceDuration, type TranscriptionJob } from "../shared/voice.ts";
import { messageAad, seal } from "../worker/sealed.ts";
import { RateLimitError } from "../worker/translation.ts";
import type { TranslatorEnv } from "./index.ts";

const RETENTION_MS = 24 * 60 * 60_000;
const STALE_MS = 15 * 60_000;
export const WHISPER = "@cf/openai/whisper-large-v3-turbo";

export async function transcribe(job: TranscriptionJob, env: TranslatorEnv) {
  const row =
    await env.DB.prepare(`select t.*, m."roomId", m."deletedAt" from "messageTranscription" t
    join "message" m on m."id" = t."messageId" where t."messageId" = ?`)
      .bind(job.messageId)
      .first<{
        objectKey: string;
        status: string;
        roomId: string;
        deletedAt: string | null;
        createdAt: string;
      }>();
  if (!row) return;
  if (row.deletedAt) {
    await env.MEDIA.delete(row.objectKey);
    return;
  }
  if (row.status !== "pending") return;
  if (Date.parse(row.createdAt) < Date.now() - RETENTION_MS) {
    await failTranscription(env, job.messageId);
    return;
  }
  // The lease bounds duplicate AI spend when queue deliveries overlap. Crashes expire it.
  const leaseId = crypto.randomUUID();
  const now = new Date().toISOString();
  const claimed =
    await env.DB.prepare(`update "messageTranscription" set "leaseId" = ?, "leaseUntil" = ?, "updatedAt" = ?
    where "messageId" = ? and "status" = 'pending' and ("leaseUntil" is null or "leaseUntil" < ?)
    returning "messageId"`)
      .bind(leaseId, new Date(Date.now() + 5 * 60_000).toISOString(), now, job.messageId, now)
      .first();
  if (!claimed) throw new RateLimitError("Transcription already processing");
  try {
    const audio = await env.MEDIA.get(row.objectKey);
    if (!audio) {
      await failTranscription(env, job.messageId, leaseId);
      return;
    }
    const bytes = new Uint8Array(await audio.arrayBuffer());
    voiceDuration(bytes);
    // Base64 avoids transport-specific stream serialization and never leaves the queue in logs.
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192)
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    const output = await env.AI.run(WHISPER, {
      audio: btoa(binary),
      task: "transcribe",
      vad_filter: true,
      condition_on_previous_text: false,
    });
    const text = messageTextSchema.safeParse(output.text);
    const language = output.transcription_info?.language;
    if (!text.success || !isLanguageCode(language)) {
      await failTranscription(env, job.messageId, leaseId);
      return;
    }
    const sealed = await seal(env.MESSAGE_KEY, text.data, messageAad(job.messageId));
    const stamp = new Date().toISOString();
    const [saved] = await env.DB.batch([
      env.DB.prepare(`update "message" set "sealedText" = ?1, "originalLanguage" = ?2, "updatedAt" = ?3
        where "id" = ?4 and "deletedAt" is null and exists
          (select 1 from "messageTranscription" where "messageId" = ?4 and "status" = 'pending' and "leaseId" = ?5)`).bind(
        sealed,
        language,
        stamp,
        job.messageId,
        leaseId,
      ),
      env.DB.prepare(`insert into "messageTranslation" ("id", "messageId", "targetLanguage", "createdAt", "updatedAt")
        select lower(hex(randomblob(16))), m."id", u."preferredLanguage", ?1, ?1
        from "message" m join "roomMember" rm on rm."roomId" = m."roomId" join "user" u on u."id" = rm."userId"
        where m."id" = ?2 and m."deletedAt" is null and m."sealedText" = ?3 and u."preferredLanguage" != m."originalLanguage"
        group by u."preferredLanguage" on conflict do nothing`).bind(stamp, job.messageId, sealed),
      env.DB.prepare(`update "messageTranscription" set "status" = 'done', "leaseId" = null, "leaseUntil" = null, "updatedAt" = ?
        where "messageId" = ? and "status" = 'pending' and "leaseId" = ?`).bind(
        stamp,
        job.messageId,
        leaseId,
      ),
    ]);
    if (saved?.meta.changes) {
      await notifyTranscription(env, row.roomId, job.messageId);
      const { results } = await env.DB.prepare(
        `select "targetLanguage" from "messageTranslation" where "messageId" = ? and "status" = 'pending'`,
      )
        .bind(job.messageId)
        .all<{ targetLanguage: string }>();
      if (results.length) {
        // Failure leaves the translation outbox intact for the sweeper.
        await env.TRANSLATIONS.send({
          messageId: job.messageId,
          roomId: row.roomId,
          sourceLanguage: language,
          targetLanguages: results.map((r) => r.targetLanguage),
        });
      }
    }
  } catch (error) {
    await env.DB.prepare(
      `update "messageTranscription" set "leaseId" = null, "leaseUntil" = null where "messageId" = ? and "leaseId" = ?`,
    )
      .bind(job.messageId, leaseId)
      .run();
    if (/\b(429|3040)\b|rate limit|capacity/i.test(String(error)))
      throw new RateLimitError("Speech service busy");
    // Provider errors can contain submitted audio. Never forward their detail to logs.
    // oxlint-disable-next-line preserve-caught-error -- the provider cause can contain audio
    throw new Error("Transcription processing failed");
  }
}

export async function failTranscription(
  env: TranslatorEnv,
  messageId: string,
  leaseId: string | null = null,
  now = Date.now(),
) {
  const row =
    await env.DB.prepare(`update "messageTranscription" set "status" = 'failed', "leaseId" = null, "leaseUntil" = null, "updatedAt" = ?
    where "messageId" = ? and "status" = 'pending' and ("leaseUntil" is null or "leaseUntil" < ? or "leaseId" = ?)
    returning (select "roomId" from "message" where "id" = "messageId") as "roomId"`)
      .bind(new Date(now).toISOString(), messageId, new Date(now).toISOString(), leaseId)
      .first<{ roomId: string }>();
  // The audio stays: members can still play the original. Message/room deletion removes it.
  if (!row) return;
  await notifyTranscription(env, row.roomId, messageId);
}

async function notifyTranscription(env: TranslatorEnv, roomId: string, messageId: string) {
  try {
    await env.CHAT_ROOM.getByName(roomId).broadcast({ type: "message-updated", messageId });
  } catch {
    console.error("Transcription broadcast failed");
  }
}

export async function sweepTranscriptions(env: TranslatorEnv, now: number) {
  const { results } =
    await env.DB.prepare(`select "messageId", "createdAt" from "messageTranscription"
    where "status" = 'pending' and "updatedAt" < ? order by "updatedAt" limit 100`)
      .bind(new Date(now - STALE_MS).toISOString())
      .all<{ messageId: string; createdAt: string }>();
  for (const row of results) {
    if (Date.parse(row.createdAt) < now - RETENTION_MS)
      await failTranscription(env, row.messageId, null, now);
    else {
      await env.TRANSLATIONS.send({ type: "transcribe", messageId: row.messageId });
      await env.DB.prepare(
        `update "messageTranscription" set "updatedAt" = ? where "messageId" = ? and "status" = 'pending'`,
      )
        .bind(new Date(now).toISOString(), row.messageId)
        .run();
    }
  }
}
