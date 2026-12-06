import {
  GetTranscriptionJobCommand,
  StartTranscriptionJobCommand,
  TranscribeClient,
} from "@aws-sdk/client-transcribe";
import type { LanguageCode as TranscribeLanguage } from "@aws-sdk/client-transcribe";

import { isLanguageCode, type LanguageCode } from "../shared/languages.ts";
import { messageTextSchema } from "../shared/messages.ts";
import type { Env } from "./platform/env.ts";
import { broadcastToRoom } from "./rooms.ts";
import { messageAad, seal } from "./sealed.ts";
import { translateMessage } from "./translation.ts";

/*
 * Voice messages become text with Amazon Transcribe. Sending a voice message starts a batch
 * job on the published recording (the job reads it from the media bucket with the
 * environment role); the scheduled sweep collects finished jobs, stores the text sealed like
 * any message, and queues translations. Until then members can play the original.
 */

const RETENTION_MS = 24 * 60 * 60_000;

const transcribeLanguages: Record<LanguageCode, TranscribeLanguage> = {
  en: "en-US",
  fa: "fa-IR",
  ar: "ar-SA",
  de: "de-DE",
  tr: "tr-TR",
  es: "es-ES",
};

const fromTranscribe = new Map<string, LanguageCode>(
  Object.entries(transcribeLanguages).map(([code, tag]) => [tag, code as LanguageCode]),
);

let client: TranscribeClient | undefined;
function transcribe(env: Env) {
  client ??= new TranscribeClient({ region: env.TRANSCRIBE_REGION });
  return client;
}

/**
 * Job names are unique per account and Region; the message id makes retries idempotent, and the
 * environment's prefix keeps preview and production jobs apart.
 */
const jobName = (env: Env, messageId: string) => `${env.TRANSCRIBE_PREFIX}-${messageId}`;

/** Starts the Transcribe job for a voice message. Safe to repeat. */
export async function transcribeMessage(env: Env, messageId: string) {
  if (!env.MEDIA_BUCKET || !env.TRANSCRIBE_REGION) return; // local dev: stays pending
  const row = await env.DB.prepare(
    `select "objectKey" from "messageTranscription" where "messageId" = ? and "status" = 'pending'`,
  )
    .bind(messageId)
    .first<{ objectKey: string }>();
  if (!row) return;
  try {
    await transcribe(env).send(
      new StartTranscriptionJobCommand({
        TranscriptionJobName: jobName(env, messageId),
        Media: { MediaFileUri: `s3://${env.MEDIA_BUCKET}/${row.objectKey}` },
        MediaFormat: "wav",
        IdentifyLanguage: true,
        LanguageOptions: Object.values(transcribeLanguages),
      }),
    );
  } catch (error) {
    // ConflictException: already started. Anything else: the sweep starts it again.
    if ((error as { name?: string }).name !== "ConflictException") {
      console.error("Transcription start failed", { messageId, error: String(error) });
    }
  }
}

/** Collects one job's result, if it's done. */
async function collect(env: Env, messageId: string, roomId: string) {
  const { TranscriptionJob: job } = await transcribe(env).send(
    new GetTranscriptionJobCommand({ TranscriptionJobName: jobName(env, messageId) }),
  );
  if (!job) return;
  if (job.TranscriptionJobStatus === "FAILED") return fail(env, messageId, roomId);
  if (job.TranscriptionJobStatus !== "COMPLETED") return;

  const transcript = (await (await fetch(job.Transcript!.TranscriptFileUri!)).json()) as {
    results?: { transcripts?: { transcript?: string }[] };
  };
  const text = messageTextSchema.safeParse(
    transcript.results?.transcripts?.[0]?.transcript?.trim(),
  );
  const language = fromTranscribe.get(job.LanguageCode ?? "");
  if (!text.success || !language || !isLanguageCode(language)) return fail(env, messageId, roomId);

  const sealed = await seal(env.MESSAGE_KEY, text.data, messageAad(messageId));
  const stamp = new Date().toISOString();
  const [saved] = await env.DB.batch([
    env.DB.prepare(
      `update "message" set "sealedText" = ?1, "originalLanguage" = ?2, "updatedAt" = ?3
       where "id" = ?4 and "deletedAt" is null and exists
         (select 1 from "messageTranscription" where "messageId" = ?4 and "status" = 'pending')`,
    ).bind(sealed, language, stamp, messageId),
    env.DB.prepare(
      `insert into "messageTranslation" ("id", "messageId", "targetLanguage", "createdAt", "updatedAt")
       select replace(gen_random_uuid()::text, '-', ''), m."id", u."preferredLanguage", ?1, ?1
       from "message" m join "roomMember" rm on rm."roomId" = m."roomId" join "user" u on u."id" = rm."userId"
       where m."id" = ?2 and m."deletedAt" is null and m."sealedText" = ?3
         and u."preferredLanguage" != m."originalLanguage"
       group by m."id", u."preferredLanguage" on conflict do nothing`,
    ).bind(stamp, messageId, sealed),
    env.DB.prepare(
      `update "messageTranscription" set "status" = 'done', "updatedAt" = ?
       where "messageId" = ? and "status" = 'pending'`,
    ).bind(stamp, messageId),
  ]);
  if (saved?.meta.changes) {
    broadcastToRoom(env, roomId, { type: "message-updated", messageId });
    await translateMessage(env, messageId);
  }
}

async function fail(env: Env, messageId: string, roomId: string) {
  const { meta } = await env.DB.prepare(
    `update "messageTranscription" set "status" = 'failed', "updatedAt" = ?
     where "messageId" = ? and "status" = 'pending'`,
  )
    .bind(new Date().toISOString(), messageId)
    .run();
  // The audio stays: members can still play the original.
  if (meta.changes) broadcastToRoom(env, roomId, { type: "message-updated", messageId });
}

/** Scheduled: collects finished jobs, restarts lost ones, gives up on old ones. */
export async function sweepTranscriptions(env: Env, now = Date.now()) {
  if (!env.TRANSCRIBE_REGION) return;
  const { results } = await env.DB.prepare(
    `select t."messageId", t."createdAt", m."roomId" from "messageTranscription" t
     join "message" m on m."id" = t."messageId"
     where t."status" = 'pending' order by t."createdAt" limit 50`,
  ).all<{ messageId: string; createdAt: string; roomId: string }>();
  for (const row of results) {
    if (Date.parse(row.createdAt) < now - RETENTION_MS) {
      await fail(env, row.messageId, row.roomId);
      continue;
    }
    try {
      await collect(env, row.messageId, row.roomId);
    } catch (error) {
      if ((error as { name?: string }).name === "BadRequestException") {
        await transcribeMessage(env, row.messageId); // never started
      } else {
        console.error("Transcription check failed", { messageId: row.messageId });
      }
    }
  }
}
