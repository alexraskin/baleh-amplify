import { describe, expect, it } from "vitest";

import { signedInUser } from "./client.ts";

async function room() {
  const owner = await signedInUser("Owner");
  const alice = await signedInUser("Alice");
  const roomId = (
    await owner.client.request("/api/rooms", { method: "POST", body: { name: "Family" } })
  ).data.id as string;
  const invite = await owner.client.request(`/api/rooms/${roomId}/invitations`, {
    method: "POST",
    body: { email: alice.email },
  });
  await alice.client.request(`/api/invitations/${invite.data.id}/accept`, { method: "POST" });
  return { owner, alice, roomId };
}

const react = (roomId: string, messageId: string, emoji: unknown) => ({
  path: `/api/rooms/${roomId}/messages/${messageId}/reaction`,
  init: { method: "PUT", body: { emoji } },
});

describe("reactions", () => {
  it("sets, changes and clears one reaction per person, live", async () => {
    const { owner, alice, roomId } = await room();
    const message = (await owner.client.sendMessage(roomId, "dinner at 8?")).data;
    const socket = (await owner.client.connect(roomId)).socket!;
    await socket.next("ready");
    const history = async () =>
      (await owner.client.request(`/api/rooms/${roomId}/messages`)).data.messages[0].reactions;

    let call = react(roomId, message.id, "👍");
    expect((await alice.client.request(call.path, call.init)).status).toBe(204);
    expect(await socket.next("reaction")).toEqual({
      type: "reaction",
      messageId: message.id,
      userId: alice.id,
      emoji: "👍",
    });
    const heart = react(roomId, message.id, "❤️");
    await owner.client.request(heart.path, heart.init);

    call = react(roomId, message.id, "😂");
    await alice.client.request(call.path, call.init);
    expect(await history()).toEqual([
      { userId: alice.id, emoji: "😂" },
      { userId: owner.id, emoji: "❤️" },
    ]);

    // Repeating a reaction changes nothing and broadcasts nothing.
    const before = socket.events.length;
    expect((await alice.client.request(call.path, call.init)).status).toBe(204);

    call = react(roomId, message.id, null);
    await alice.client.request(call.path, call.init);
    const cleared = await socket.next("reaction", before);
    expect(cleared.emoji).toBeNull();
    expect(socket.events.slice(before).filter((event) => event.type === "reaction")).toHaveLength(
      1,
    );
    expect(await history()).toEqual([{ userId: owner.id, emoji: "❤️" }]);
  });

  it("rejects emoji outside the set, deleted messages and other rooms", async () => {
    const { owner, alice, roomId } = await room();
    const message = (await owner.client.sendMessage(roomId, "hi")).data;

    let call = react(roomId, message.id, "🍕");
    expect((await alice.client.request(call.path, call.init)).status).toBe(400);

    const other = await room();
    call = react(other.roomId, message.id, "👍");
    expect((await other.owner.client.request(call.path, call.init)).status).toBe(404);
    call = react(roomId, message.id, "👍");
    expect((await other.owner.client.request(call.path, call.init)).status).toBe(404);

    await alice.client.request(call.path, call.init);
    await owner.client.request(`/api/rooms/${roomId}/messages/${message.id}`, { method: "DELETE" });
    expect((await alice.client.request(call.path, call.init)).status).toBe(400);
    const history = (await owner.client.request(`/api/rooms/${roomId}/messages`)).data.messages;
    expect(history[0].reactions).toEqual([]);
  });
});
