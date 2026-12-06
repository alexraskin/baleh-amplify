import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";

import { encodeVoice, voiceDuration, VOICE_SAMPLE_RATE } from "../shared/voice.ts";
import type { UploadTarget } from "../shared/media.ts";
import translator, { DEAD_LETTER_QUEUE, sweep, type TranslatorEnv } from "../translator/index.ts";
import { transcribe, WHISPER } from "../translator/transcription.ts";
import worker from "../worker/index.ts";
import { readClaim, sweepOrphanedUploads } from "../worker/media.ts";
import { messageAad, unseal } from "../worker/sealed.ts";
import { signedInUser, ORIGIN, type TestClient } from "./client.ts";

function wav(seconds = 1) {
  return encodeVoice(new Float32Array(VOICE_SAMPLE_RATE * seconds).fill(0.1));
}

async function setup() {
  const send = vi.fn(async (_job: unknown) => {});
  const queue = { send, sendBatch: vi.fn(async (_jobs: unknown[]) => {}) } as unknown as Queue;
  const owner = await signedInUser("Voice", { TRANSLATIONS: queue });
  const room = (
    await owner.client.request("/api/rooms", { method: "POST", body: { name: "Voice" } })
  ).data;
  const run = vi.fn(async (_model: string, _input: unknown) => ({
    text: "سلام",
    transcription_info: { language: "fa" },
  }));
  const workerEnv: TranslatorEnv = {
    DB: env.DB,
    MEDIA: env.MEDIA,
    MESSAGE_KEY: env.MESSAGE_KEY,
    CHAT_ROOM: env.CHAT_ROOM,
    TRANSLATIONS: queue,
    AI: { run } as unknown as Ai,
  };
  return { owner, roomId: room.id as string, workerEnv, run, send };
}

async function upload(client: TestClient, roomId: string, bytes = wav()) {
  const response = await client.request(`/api/rooms/${roomId}/voice/uploads`, {
    method: "POST",
    body: { contentType: "audio/wav", size: bytes.length },
  });
  expect(response.status).toBe(200);
  const target = response.data as UploadTarget;
  const put = await worker.fetch(
    new Request(new URL(target.url, ORIGIN), {
      method: "PUT",
      headers: target.headers,
      body: bytes,
    }) as Request<unknown, IncomingRequestCfProperties>,
    client.env,
  );
  expect(put.status).toBe(200);
  return { target, claim: await readClaim(client.env, target.token, "voice") };
}

async function sendVoice(client: TestClient, roomId: string, bytes = wav()) {
  const { target, claim } = await upload(client, roomId, bytes);
  const body = { clientId: crypto.randomUUID(), voice: { token: target.token } };
  const response = await client.request(`/api/rooms/${roomId}/messages`, { method: "POST", body });
  return { ...response, body, claim };
}

async function deliver(workerEnv: TranslatorEnv, body: unknown, queue = "message-translations") {
  const ack = vi.fn();
  const retry = vi.fn();
  await translator.queue(
    { queue, messages: [{ id: "job", body, attempts: 1, ack, retry }] } as unknown as MessageBatch,
    workerEnv,
  );
  return { ack, retry };
}

async function history(client: TestClient, roomId: string) {
  return (await client.request(`/api/rooms/${roomId}/messages`)).data.messages[0];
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

  it("rejects invalid audio before enqueueing and never accepts an excessive upload size", async () => {
    const { owner, roomId, send } = await setup();
    const bytes = wav();
    bytes[0] = 0;
    expect((await sendVoice(owner.client, roomId, bytes)).status).toBe(400);
    expect(send).not.toHaveBeenCalled();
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
    const stranger = await signedInUser("Other");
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
    const otherRoom = (
      await stranger.client.request("/api/rooms", { method: "POST", body: { name: "Other" } })
    ).data;
    const { target } = await upload(stranger.client, otherRoom.id);
    expect(
      (
        await owner.client.request(`/api/rooms/${roomId}/messages`, {
          method: "POST",
          body: { clientId: crypto.randomUUID(), voice: { token: target.token } },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await owner.client.request(`/api/rooms/${roomId}/messages`, {
          method: "POST",
          body: { clientId: crypto.randomUUID(), text: "extra", voice: { token: target.token } },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await owner.client.request(`/api/rooms/${roomId}/messages`, {
          method: "POST",
          body: { clientId: crypto.randomUUID(), voice: { token: target.token, duration: 1 } },
        })
      ).status,
    ).toBe(400);
  });
});

describe("queued transcription", () => {
  it("saves a placeholder, transcribes once, encrypts text, queues the detected language's translation and keeps audio for playback", async () => {
    const { owner, roomId, workerEnv, run, send } = await setup();
    const sent = await sendVoice(owner.client, roomId);
    expect(sent.status).toBe(201);
    expect(sent.data).toMatchObject({ text: "", transcription: "pending", translations: [] });
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: "transcribe", messageId: sent.data.id });
    const job = { type: "transcribe" as const, messageId: sent.data.id };
    expect((await deliver(workerEnv, job)).ack).toHaveBeenCalled();
    expect(run).toHaveBeenCalledWith(
      WHISPER,
      expect.objectContaining({ task: "transcribe", vad_filter: true }),
    );
    expect(await history(owner.client, roomId)).toMatchObject({
      text: "سلام",
      language: "fa",
      transcription: "done",
      translations: [{ language: "en", status: "pending" }],
    });
    expect(send).toHaveBeenLastCalledWith({
      messageId: sent.data.id,
      roomId,
      sourceLanguage: "fa",
      targetLanguages: ["en"],
    });
    const row = await env.DB.prepare(
      'select "originalText", "sealedText" from "message" where "id" = ?',
    )
      .bind(sent.data.id)
      .first<{ originalText: string; sealedText: string }>();
    expect(row!.originalText).toBe("");
    expect(await unseal(env.MESSAGE_KEY, row!.sealedText, messageAad(sent.data.id))).toBe("سلام");
    expect(await env.MEDIA.head(sent.claim.key)).not.toBeNull();
    await transcribe(job, workerEnv);
    expect(run).toHaveBeenCalledTimes(1);
    workerEnv.AI = { run: vi.fn(async () => ({ translated_text: "Hello" })) } as unknown as Ai;
    await deliver(workerEnv, send.mock.calls.at(-1)![0]);
    expect(await history(owner.client, roomId)).toMatchObject({
      translations: [{ language: "en", status: "done", text: "Hello" }],
    });
    const retried = await owner.client.request(`/api/rooms/${roomId}/messages`, {
      method: "POST",
      body: sent.body,
    });
    expect(retried.status).toBe(200);
    expect(retried.data.id).toBe(sent.data.id);
    expect(
      await env.DB.prepare('select "characters", "messages" from "dailyUsage" where "userId" = ?')
        .bind(sent.data.senderId)
        .first(),
    ).toMatchObject({ characters: 4000, messages: 1 });
  });

  it("serves the original recording to members only, until the message is deleted", async () => {
    const { owner, roomId, workerEnv } = await setup();
    const bytes = wav();
    const sent = await sendVoice(owner.client, roomId, bytes);
    await transcribe({ type: "transcribe", messageId: sent.data.id }, workerEnv);
    await sweepOrphanedUploads(owner.client.env, Date.now() + 2 * 60 * 60_000);
    const path = `/api/rooms/${roomId}/messages/${sent.data.id}/voice`;
    const played = await worker.fetch(
      new Request(new URL(path, ORIGIN), {
        headers: { Cookie: owner.client.cookieHeader },
      }) as Request<unknown, IncomingRequestCfProperties>,
      owner.client.env,
    );
    expect(played.status).toBe(200);
    expect(new Uint8Array(await played.arrayBuffer())).toEqual(bytes);
    const stranger = await signedInUser("Stranger");
    expect((await stranger.client.request(path)).status).toBe(404);
    await owner.client.request(`/api/rooms/${roomId}/messages/${sent.data.id}`, {
      method: "DELETE",
    });
    expect((await owner.client.request(path)).status).toBe(404);
    expect(await env.MEDIA.head(sent.claim.key)).toBeNull();
  });

  it("requeues a lost submission and preserves pending audio during orphan cleanup", async () => {
    const { owner, roomId, workerEnv, send } = await setup();
    send.mockRejectedValueOnce(new Error("Unavailable"));
    const sent = await sendVoice(owner.client, roomId);
    expect(sent.status).toBe(201);
    await sweepOrphanedUploads(owner.client.env, Date.now() + 2 * 60 * 60_000);
    expect(await env.MEDIA.head(sent.claim.key)).not.toBeNull();
    send.mockClear();
    await sweep(workerEnv, Date.now() + 16 * 60_000);
    expect(send).toHaveBeenCalledWith({ type: "transcribe", messageId: sent.data.id });
  });

  it("retries transient failures with backoff and releases its lease", async () => {
    const { owner, roomId, workerEnv, run } = await setup();
    const sent = await sendVoice(owner.client, roomId);
    const job = { type: "transcribe", messageId: sent.data.id };
    run.mockRejectedValueOnce(new Error("429 capacity"));
    expect((await deliver(workerEnv, job)).retry).toHaveBeenCalledWith({ delaySeconds: 30 });
    expect((await deliver(workerEnv, job)).ack).toHaveBeenCalled();
    expect((await history(owner.client, roomId)).transcription).toBe("done");
  });

  it.each(["", "a".repeat(4001)])(
    "fails invalid transcripts without storing them",
    async (text) => {
      const { owner, roomId, workerEnv, run } = await setup();
      run.mockResolvedValue({ text, transcription_info: { language: "en" } });
      const sent = await sendVoice(owner.client, roomId);
      await transcribe({ type: "transcribe", messageId: sent.data.id }, workerEnv);
      expect(await history(owner.client, roomId)).toMatchObject({
        text: "",
        transcription: "failed",
      });
      expect(await env.MEDIA.head(sent.claim.key)).not.toBeNull();
    },
  );

  it("expires recordings after 24 hours and handles dead letters", async () => {
    const { owner, roomId, workerEnv, run } = await setup();
    const sent = await sendVoice(owner.client, roomId);
    await sweep(workerEnv, Date.now() + 25 * 60 * 60_000);
    expect((await history(owner.client, roomId)).transcription).toBe("failed");
    expect(await env.MEDIA.head(sent.claim.key)).not.toBeNull();
    const next = await sendVoice(owner.client, roomId);
    await deliver(workerEnv, { type: "transcribe", messageId: next.data.id }, DEAD_LETTER_QUEUE);
    expect((await history(owner.client, roomId)).transcription).toBe("failed");
    expect(run).not.toHaveBeenCalled();
  });

  it("doesn't revive a message deleted during inference", async () => {
    const { owner, roomId, workerEnv, run } = await setup();
    const sent = await sendVoice(owner.client, roomId);
    run.mockImplementationOnce(async () => {
      expect(
        (
          await owner.client.request(`/api/rooms/${roomId}/messages/${sent.data.id}`, {
            method: "DELETE",
          })
        ).status,
      ).toBe(204);
      return { text: "secret", transcription_info: { language: "fa" } };
    });
    await transcribe({ type: "transcribe", messageId: sent.data.id }, workerEnv);
    expect(await history(owner.client, roomId)).toMatchObject({
      text: "",
      transcription: null,
      translations: [],
    });
    expect(await env.MEDIA.head(sent.claim.key)).toBeNull();
  });

  it("leases overlapping deliveries so only one calls Whisper", async () => {
    const { owner, roomId, workerEnv, run } = await setup();
    const sent = await sendVoice(owner.client, roomId);
    const job = { type: "transcribe" as const, messageId: sent.data.id };
    run.mockImplementationOnce(async () => {
      await expect(transcribe(job, workerEnv)).rejects.toThrow("already processing");
      return { text: "Hello", transcription_info: { language: "en" } };
    });
    await transcribe(job, workerEnv);
    expect(run).toHaveBeenCalledTimes(1);
    expect((await history(owner.client, roomId)).transcription).toBe("done");
  });
});
