import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { normalizeForSearch } from "../shared/search.ts";
import { seal, translationAad } from "../worker/sealed.ts";
import { signedInUser } from "./client.ts";

/** An English owner and a Persian member sharing a room. */
async function sharedRoom() {
  const owner = await signedInUser("Owner");
  const member = await signedInUser("Maman");
  await member.client.request("/api/me/language", {
    method: "PUT",
    body: { preferredLanguage: "fa" },
  });
  const room = (
    await owner.client.request("/api/rooms", { method: "POST", body: { name: "Family" } })
  ).data;
  const invite = await owner.client.request(`/api/rooms/${room.id}/invitations`, {
    method: "POST",
    body: { email: member.email },
  });
  await member.client.request(`/api/invitations/${invite.data.id}/accept`, { method: "POST" });
  return { owner, member, roomId: room.id as string };
}

/** Stores a finished translation the way the translator does. */
async function translate(messageId: string, language: string, text: string) {
  await env.DB.prepare(
    `insert into "messageTranslation" ("id", "messageId", "targetLanguage", "status", "sealedText")
     values (?, ?, ?, 'done', ?)
     on conflict ("messageId", "targetLanguage")
       do update set "status" = 'done', "sealedText" = excluded."sealedText"`,
  )
    .bind(
      crypto.randomUUID(),
      messageId,
      language,
      await seal(env.MESSAGE_KEY, text, translationAad(messageId, language)),
    )
    .run();
}

const search = (
  client: Awaited<ReturnType<typeof signedInUser>>["client"],
  roomId: string,
  q: string,
  before?: string,
) =>
  client.request(
    `/api/rooms/${roomId}/messages/search?${new URLSearchParams(before ? { q, before } : { q })}`,
  );

describe("normalizeForSearch", () => {
  it("treats spelling variants readers see as the same letter alike", () => {
    expect(normalizeForSearch("علي كتاب", "ar")).toBe(normalizeForSearch("علی کتاب", "fa"));
    expect(normalizeForSearch("مِی‌خواهم", "fa")).toBe("میخواهم");
    expect(normalizeForSearch("İSTANBUL", "tr")).toBe("istanbul");
    expect(normalizeForSearch("Grüße  Café", "de")).toBe("gruße cafe");
  });
});

describe("message search", () => {
  it("finds a message by the viewer's translation and by its original words", async () => {
    const { owner, member, roomId } = await sharedRoom();
    const sent = (await owner.client.sendMessage(roomId, "Dinner on Friday?")).data;
    await owner.client.sendMessage(roomId, "Unrelated");
    await translate(sent.id, "fa", "شام جمعه؟");

    const inPersian = await search(member.client, roomId, "جمعه");
    expect(inPersian.status).toBe(200);
    expect(inPersian.data.messages.map((m: { id: string }) => m.id)).toEqual([sent.id]);
    expect(inPersian.data.nextBefore).toBeNull();

    const inEnglish = await search(member.client, roomId, "friday");
    expect(inEnglish.data.messages.map((m: { id: string }) => m.id)).toEqual([sent.id]);

    // The English owner doesn't read the fa translation.
    expect((await search(owner.client, roomId, "جمعه")).data.messages).toEqual([]);
  });

  it("skips deleted messages", async () => {
    const { owner, roomId } = await sharedRoom();
    const sent = (await owner.client.sendMessage(roomId, "secret plan")).data;
    await owner.client.request(`/api/rooms/${roomId}/messages/${sent.id}`, { method: "DELETE" });
    expect((await search(owner.client, roomId, "plan")).data.messages).toEqual([]);
  });

  it("hides the room from non-members", async () => {
    const { roomId } = await sharedRoom();
    const stranger = await signedInUser("Stranger");
    expect((await search(stranger.client, roomId, "hi")).status).toBe(404);
  });

  it("returns a cursor when it stops early, and continues from it", async () => {
    const { owner, roomId } = await sharedRoom();
    const now = Date.now();
    const statements = Array.from({ length: 1001 }, (_, index) =>
      env.DB.prepare(
        `insert into "message" ("id", "roomId", "senderId", "originalText", "originalLanguage", "createdAt")
         values (?, ?, ?, ?, 'en', ?)`,
      ).bind(
        `m${String(index).padStart(4, "0")}`,
        roomId,
        owner.id,
        index === 0 ? "needle" : "hay",
        new Date(now - 1_000_000 + index).toISOString(),
      ),
    );
    await env.DB.batch(statements);

    const first = await search(owner.client, roomId, "needle");
    expect(first.data.messages).toEqual([]);
    expect(first.data.nextBefore).toBe("m0001");

    const second = await search(owner.client, roomId, "needle", first.data.nextBefore);
    expect(second.data.messages.map((m: { id: string }) => m.id)).toEqual(["m0000"]);
    expect(second.data.nextBefore).toBeNull();
  });
});
