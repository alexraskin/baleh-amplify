import {
  BadRequestException,
  ConflictException,
  GetTranscriptionJobCommand,
  StartTranscriptionJobCommand,
  TranscribeClient,
  type TranscriptionJob,
} from "@aws-sdk/client-transcribe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MESSAGE_MAX_LENGTH } from "../../shared/messages.ts";
import type { UploadTarget } from "../../shared/media.ts";
import { encodeVoice, voiceDuration, VOICE_SAMPLE_RATE } from "../../shared/voice.ts";
import { readClaim, sweepOrphanedUploads } from "../../server/media.ts";
import { withDeferred } from "../../server/platform/background.ts";
import type { Env } from "../../server/platform/env.ts";
import { messageAad, unseal } from "../../server/sealed.ts";
import { sweepTranscriptions } from "../../server/transcription.ts";
import {
  env,
  roomFeed,
  roomWith,
  signedInUser,
  type TestClient,
  type TestUser,
} from "./harness.ts";

/*
 * Sending a voice message starts an Amazon Transcribe job on the published recording; the
 * scheduled sweep collects finished jobs, seals the text and queues translations. Transcribe
 * is faked at the SDK client, and its transcript files at fetch.
 */

const transcribing: Partial<Env> = {
  MEDIA_BUCKET: "baleh-media-test",
  TRANSCRIBE_REGION: "us-east-1",
  TRANSCRIBE_PREFIX: "baleh-test",
};
const transcribeEnv: Env = { ...env, ...transcribing };

/** Transcribe's jobs, by name, and how a test wants each one to end. */
const jobs = new Map<string, TranscriptionJob>();
const transcripts = new Map<string, string>();
const TRANSCRIPTS = "https://transcripts.test";
let started: StartTranscriptionJobCommand["input"][] = [];
let failStart: Error | null = null;
let transcriptFetches = 0;
let onTranscriptFetch: (() => Promise<void>) | null = null;

beforeEach(() => {
  jobs.clear();
  transcripts.clear();
  started = [];
  failStart = null;
  transcriptFetches = 0;
  onTranscriptFetch = null;
  vi.spyOn(TranscribeClient.prototype, "send").mockImplementation((async (command: unknown) => {
    if (command instanceof StartTranscriptionJobCommand) {
      if (failStart) throw failStart;
      const name = command.input.TranscriptionJobName!;
      if (jobs.has(name)) {
        throw new ConflictException({
          message: "The requested job name already exists.",
          $metadata: {},
        });
      }
      started.push(command.input);
      jobs.set(name, { TranscriptionJobName: name, TranscriptionJobStatus: "IN_PROGRESS" });
      return { TranscriptionJob: jobs.get(name) };
    }
    if (command instanceof GetTranscriptionJobCommand) {
      const job = jobs.get(command.input.TranscriptionJobName!);
      if (!job) {
        throw new BadRequestException({
          message: "The requested job couldn't be found.",
          $metadata: {},
        });
      }
      return { TranscriptionJob: job };
    }
    throw new Error(`Unexpected Transcribe command ${String(command)}`);
  }) as never);

  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith(TRANSCRIPTS)) return realFetch(input, init);
    transcriptFetches += 1;
    await onTranscriptFetch?.();
    const transcript = transcripts.get(url) ?? "";
    return Response.json({ results: { transcripts: [{ transcript }] } });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Transcribe finishes a message's job: with a transcript, or by failing. */
function finishJob(messageId: string, result: { text: string; language: string } | "FAILED") {
  const name = `${transcribing.TRANSCRIBE_PREFIX}-${messageId}`;
  if (result === "FAILED") {
    jobs.set(name, { TranscriptionJobName: name, TranscriptionJobStatus: "FAILED" });
    return;
  }
  const uri = `${TRANSCRIPTS}/${name}.json`;
  transcripts.set(uri, result.text);
  jobs.set(name, {
    TranscriptionJobName: name,
    TranscriptionJobStatus: "COMPLETED",
    LanguageCode: result.language as TranscriptionJob["LanguageCode"],
    Transcript: { TranscriptFileUri: uri },
  });
}

/** Runs the transcription sweep `later` ms from now, waiting for the events it sends. */
async function sweepLater(later = 0) {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + later });
  try {
    await withDeferred(() => sweepTranscriptions(transcribeEnv, Date.now()));
  } finally {
    vi.useRealTimers();
  }
}

function wav(seconds = 1) {
  return encodeVoice(new Float32Array(VOICE_SAMPLE_RATE * seconds).fill(0.1));
}

async function setup(): Promise<{ owner: TestUser; roomId: string }> {
  const owner = await signedInUser("Voice", transcribing);
  return { owner, roomId: await roomWith(owner, [], "Voice") };
}

async function upload(client: TestClient, roomId: string, bytes = wav()) {
  const response = await client.request(`/api/rooms/${roomId}/voice/uploads`, {
    method: "POST",
    body: { contentType: "audio/wav", size: bytes.length },
  });
  expect(response.status).toBe(200);
  const target = response.data as UploadTarget;
  const put = await client.fetch(target.url, {
    method: "PUT",
    headers: target.headers,
    body: bytes,
  });
  expect(put.status).toBe(200);
  return { target, claim: await readClaim(client.env, target.token, "voice") };
}

async function sendVoice(client: TestClient, roomId: string, bytes = wav()) {
  const { target, claim } = await upload(client, roomId, bytes);
  const body = { clientId: crypto.randomUUID(), voice: { token: target.token } };
  const response = await client.request(`/api/rooms/${roomId}/messages`, { method: "POST", body });
  return { ...response, body, claim };
}

async function latest(client: TestClient, roomId: string) {
  return (await client.request(`/api/rooms/${roomId}/messages`)).data.messages.at(-1);
}

describe("voice validation", () => {
  it("accepts exactly 60 seconds and rejects excess samples, forged duration, metadata and malformed audio", () => {
    const bytes = wav(60);
    expect(voiceDuration(bytes)).toBe(60);
    const oversized = new Uint8Array(bytes.length + 2);
    oversized.set(bytes);
    const view = new DataView(oversized.buffer);
    view.setUint32(4, oversized.length - 8, true);
    view.setUint32(40, oversized.length - 44, true);
    expect(() => voiceDuration(oversized)).toThrow();
    for (const offset of [0, 4, 8, 12, 16, 20, 22, 24, 28, 32, 34, 36, 40]) {
      const forged = bytes.slice();
      forged[offset] = (forged[offset]! + 1) % 256;
      expect(() => voiceDuration(forged)).toThrow();
    }
    expect(() => voiceDuration(new Uint8Array(44))).toThrow();
  });

  it("rejects invalid audio before starting a job, and never accepts an excessive upload size", async () => {
    const { owner, roomId } = await setup();
    const bytes = wav();
    bytes[0] = 0;
    expect((await sendVoice(owner.client, roomId, bytes)).status).toBe(400);
    expect(started).toEqual([]);
    expect(
      (
        await owner.client.request(`/api/rooms/${roomId}/voice/uploads`, {
          method: "POST",
          body: { contentType: "audio/wav", size: 3 * 1024 * 1024 },
        })
      ).status,
    ).toBe(400);
  });

  it("checks membership, upload ownership, origin and strict bodies", async () => {
    const { owner, roomId } = await setup();
    const stranger = await signedInUser("Other", transcribing);
    expect(
      (
        await stranger.client.request(`/api/rooms/${roomId}/voice/uploads`, {
          method: "POST",
          body: { contentType: "audio/wav", size: 100 },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await owner.client.request(`/api/rooms/${roomId}/voice/uploads`, {
          method: "POST",
          body: { contentType: "audio/wav", size: 100 },
          headers: { Origin: "https://evil.example" },
        })
      ).status,
    ).toBe(403);
    const otherRoom = await roomWith(stranger, [], "Other");
    const { target } = await upload(stranger.client, otherRoom);
    const send = (body: Record<string, unknown>) =>
      owner.client.request(`/api/rooms/${roomId}/messages`, {
        method: "POST",
        body: { clientId: crypto.randomUUID(), ...body },
      });
    expect((await send({ voice: { token: target.token } })).status).toBe(403);
    expect((await send({ text: "extra", voice: { token: target.token } })).status).toBe(400);
    expect((await send({ voice: { token: target.token, duration: 1 } })).status).toBe(400);
    expect(started).toEqual([]);
  });
});

describe("transcription", () => {
  it("starts one job, collects it, seals the text, queues translations and keeps the audio", async () => {
    const { owner, roomId } = await setup();
    const feed = roomFeed(owner.id, roomId);
    const sent = await sendVoice(owner.client, roomId);
    expect(sent.status).toBe(201);
    expect(sent.data).toMatchObject({ text: "", transcription: "pending", translations: [] });
    expect(started).toEqual([
      expect.objectContaining({
        TranscriptionJobName: `baleh-test-${sent.data.id}`,
        Media: { MediaFileUri: `s3://baleh-media-test/${sent.claim.key}` },
        MediaFormat: "wav",
        IdentifyLanguage: true,
      }),
    ]);
    expect(started[0]!.LanguageOptions).toEqual(
      expect.arrayContaining(["en-US", "fa-IR", "ar-SA", "de-DE", "tr-TR", "es-ES"]),
    );

    // Not done yet: the sweep leaves it.
    await sweepLater();
    expect((await latest(owner.client, roomId)).transcription).toBe("pending");

    finishJob(sent.data.id, { text: " سلام ", language: "fa-IR" });
    await sweepLater();
    expect(await latest(owner.client, roomId)).toMatchObject({
      text: "سلام",
      language: "fa",
      transcription: "done",
      // The owner reads English; translation is pending (no Bedrock here).
      translations: [{ language: "en", status: "pending" }],
    });
    expect(feed.ofType("message-updated")).toEqual([
      { type: "message-updated", messageId: sent.data.id },
    ]);

    const row = await env.DB.prepare(
      `select "originalText", "sealedText" from "message" where "id" = ?`,
    )
      .bind(sent.data.id)
      .first<{ originalText: string; sealedText: string }>();
    expect(row!.originalText).toBe("");
    expect(await unseal(env.MESSAGE_KEY, row!.sealedText, messageAad(sent.data.id))).toBe("سلام");
    expect(await env.MEDIA.head(sent.claim.key)).not.toBeNull();

    // Collected once: a later sweep doesn't fetch the transcript again.
    await sweepLater();
    expect(transcriptFetches).toBe(1);

    // A retried send is the same message, charged once, with no second job.
    const retried = await owner.client.request(`/api/rooms/${roomId}/messages`, {
      method: "POST",
      body: sent.body,
    });
    expect(retried.status).toBe(200);
    expect(retried.data.id).toBe(sent.data.id);
    expect(started).toHaveLength(1);
    expect(
      await env.DB.prepare(`select "characters", "messages" from "dailyUsage" where "userId" = ?`)
        .bind(owner.id)
        .first(),
    ).toMatchObject({ characters: MESSAGE_MAX_LENGTH, messages: 1 });
  });

  it("serves the original recording to members only, until the message is deleted", async () => {
    const { owner, roomId } = await setup();
    const bytes = wav();
    const sent = await sendVoice(owner.client, roomId, bytes);
    await sweepOrphanedUploads(env, Date.now() + 2 * 60 * 60_000);
    const path = `/api/rooms/${roomId}/messages/${sent.data.id}/voice`;
    // As <audio> loads it: the media cookie only.
    const played = await owner.client.fetch(path, { bearer: false });
    expect(played.status).toBe(200);
    expect(played.headers.get("Content-Type")).toBe("audio/wav");
    expect(new Uint8Array(await played.arrayBuffer())).toEqual(bytes);
    const stranger = await signedInUser("Stranger");
    expect((await stranger.client.request(path)).status).toBe(404);
    await owner.client.request(`/api/rooms/${roomId}/messages/${sent.data.id}`, {
      method: "DELETE",
    });
    expect((await owner.client.request(path)).status).toBe(404);
    expect(await env.MEDIA.head(sent.claim.key)).toBeNull();
  });

  it("restarts a job that never started, and keeps pending audio through orphan cleanup", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { owner, roomId } = await setup();
    failStart = new Error("ServiceUnavailableException");
    const sent = await sendVoice(owner.client, roomId);
    expect(sent.status).toBe(201);
    expect(started).toEqual([]);

    await sweepOrphanedUploads(env, Date.now() + 2 * 60 * 60_000);
    expect(await env.MEDIA.head(sent.claim.key)).not.toBeNull();

    failStart = null;
    await sweepLater();
    expect(started.map((input) => input.TranscriptionJobName)).toEqual([
      `baleh-test-${sent.data.id}`,
    ]);
  });

  it("treats a job that already exists as started", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { owner, roomId } = await setup();
    failStart = new ConflictException({ message: "exists", $metadata: {} });
    expect((await sendVoice(owner.client, roomId)).status).toBe(201);
    expect(error).not.toHaveBeenCalled();
  });

  it("marks a failed job failed, keeps the audio and tells the room", async () => {
    const { owner, roomId } = await setup();
    const feed = roomFeed(owner.id, roomId);
    const sent = await sendVoice(owner.client, roomId);
    finishJob(sent.data.id, "FAILED");
    await sweepLater();
    expect(await latest(owner.client, roomId)).toMatchObject({ text: "", transcription: "failed" });
    expect(feed.ofType("message-updated")).toHaveLength(1);
    expect(await env.MEDIA.head(sent.claim.key)).not.toBeNull();
  });

  it.each([
    ["an empty transcript", { text: "   ", language: "en-US" }],
    ["an overlong transcript", { text: "a".repeat(4001), language: "en-US" }],
    ["a language we don't support", { text: "Bonjour", language: "fr-FR" }],
  ])("fails %s without storing it", async (_label, result) => {
    const { owner, roomId } = await setup();
    const sent = await sendVoice(owner.client, roomId);
    finishJob(sent.data.id, result);
    await sweepLater();
    expect(await latest(owner.client, roomId)).toMatchObject({ text: "", transcription: "failed" });
    const row = await env.DB.prepare(`select "sealedText" from "message" where "id" = ?`)
      .bind(sent.data.id)
      .first();
    expect(row).toEqual({ sealedText: null });
  });

  it("gives up on recordings after 24 hours, keeping them playable", async () => {
    const { owner, roomId } = await setup();
    const sent = await sendVoice(owner.client, roomId);
    await sweepLater(25 * 60 * 60_000);
    expect((await latest(owner.client, roomId)).transcription).toBe("failed");
    expect(await env.MEDIA.head(sent.claim.key)).not.toBeNull();
  });

  it("doesn't revive a message deleted while its transcript was being collected", async () => {
    const { owner, roomId } = await setup();
    const sent = await sendVoice(owner.client, roomId);
    finishJob(sent.data.id, { text: "secret", language: "fa-IR" });
    onTranscriptFetch = async () => {
      const deleted = await owner.client.request(`/api/rooms/${roomId}/messages/${sent.data.id}`, {
        method: "DELETE",
      });
      expect(deleted.status).toBe(204);
    };
    await sweepLater();
    expect(await latest(owner.client, roomId)).toMatchObject({
      text: "",
      transcription: null,
      translations: [],
    });
    const row = await env.DB.prepare(`select "sealedText" from "message" where "id" = ?`)
      .bind(sent.data.id)
      .first();
    expect(row).toEqual({ sealedText: null });
    expect(await env.MEDIA.head(sent.claim.key)).toBeNull();
  });
});
