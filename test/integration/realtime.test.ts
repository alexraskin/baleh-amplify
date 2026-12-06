import { afterEach, describe, expect, it, vi } from "vitest";

import { handler as authorize } from "../../infrastructure/terraform/modules/realtime/authorizer/index.mjs";
import {
  env,
  eventsFor,
  eventsOfType,
  roomFeed,
  roomWith,
  signedInUser,
  TestClient,
} from "./harness.ts";

/*
 * Live updates: the API publishes to each member's AppSync Events channel, /users/<id>
 * (recorded by the harness's fake AppSync). Browsers subscribe with a token from /api/live,
 * which the authorizer Lambda checks; they report presence and typing over HTTP.
 */

async function sharedRoom() {
  const owner = await signedInUser("Owner");
  const member = await signedInUser("Sara");
  return { owner, member, roomId: await roomWith(owner, [member]) };
}

afterEach(() => vi.unstubAllEnvs());

describe("/api/live", () => {
  it("requires a token", async () => {
    expect((await new TestClient().request("/api/live")).status).toBe(401);
  });

  it("hands out the user's own channel and a token for it, never cached", async () => {
    const { client, id } = await signedInUser("Listener");
    const live = await client.request("/api/live");
    expect(live.status).toBe(200);
    expect(live.headers.get("Cache-Control")).toBe("no-store");
    expect(live.data).toMatchObject({
      url: env.REALTIME_WS_URL,
      httpHost: new URL(env.REALTIME_HTTP_URL!).host,
      channel: `/users/${id}`,
      token: expect.stringMatching(/^[\w-]+\.[\w-]+$/),
      heartbeatMs: 25_000,
    });
    expect(Date.parse(live.data.expiresAt)).toBeGreaterThan(Date.now());
  });

  it("tells the browser to poll when live updates aren't configured", async () => {
    const { client } = await signedInUser("Poller", { REALTIME_WS_URL: undefined });
    expect((await client.request("/api/live")).data).toMatchObject({ url: null, token: null });
  });
});

describe("the AppSync authorizer", () => {
  const request = (token: string, operation: string, channel?: string) =>
    authorize({ authorizationToken: token, requestContext: { operation, channel } });

  it("lets a token connect and subscribe to its own channel only", async () => {
    vi.stubEnv("SIGNING_SECRET", env.SIGNING_SECRET);
    const { client, id } = await signedInUser("Subscriber");
    const other = await signedInUser("Someone Else");
    const { token } = (await client.request("/api/live")).data;

    expect(await request(token, "EVENT_CONNECT")).toMatchObject({ isAuthorized: true });
    expect(await request(token, "EVENT_SUBSCRIBE", `/users/${id}`)).toMatchObject({
      isAuthorized: true,
    });
    for (const channel of [`/users/${other.id}`, "/users/*", `/users/${id}/x`, "/rooms/x"]) {
      expect(await request(token, "EVENT_SUBSCRIBE", channel), channel).toEqual({
        isAuthorized: false,
      });
    }
    // Browsers never publish.
    expect(await request(token, "EVENT_PUBLISH", `/users/${id}`)).toEqual({ isAuthorized: false });
  });

  it("rejects tampered, foreign and expired tokens", async () => {
    vi.stubEnv("SIGNING_SECRET", env.SIGNING_SECRET);
    const { client, id } = await signedInUser("Forger");
    const other = await signedInUser("Target");
    const { token } = (await client.request("/api/live")).data as { token: string };
    const [payload, signature] = token.split(".") as [string, string];
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    const swapped = Buffer.from(JSON.stringify({ ...claims, sub: other.id })).toString("base64url");
    const { token: foreign } = (
      await new TestClient({
        token: client.token,
        env: { SIGNING_SECRET: "other-secret" },
      }).request("/api/live")
    ).data as { token: string };

    for (const [label, bad] of [
      ["swapped subject", `${swapped}.${signature}`],
      ["no signature", `${payload}.`],
      ["another environment's secret", foreign],
      ["garbage", "garbage"],
      ["empty", ""],
    ]) {
      expect(await request(bad!, "EVENT_CONNECT"), label).toEqual({ isAuthorized: false });
    }

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * 60 * 60 * 1000 });
    try {
      expect(await request(token, "EVENT_SUBSCRIBE", `/users/${id}`)).toEqual({
        isAuthorized: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("room events (presence and typing)", () => {
  it("require a token, membership, a trusted origin and a strict body", async () => {
    const { owner, roomId } = await sharedRoom();
    const outsider = await signedInUser("Outsider");
    const heartbeat = { type: "visibility", visible: true };
    const path = `/api/rooms/${roomId}/events`;

    expect((await new TestClient().roomEvent(roomId, heartbeat)).status).toBe(401);
    expect((await outsider.client.roomEvent(roomId, heartbeat)).status).toBe(404);
    expect(
      (
        await owner.client.request(path, {
          method: "POST",
          body: heartbeat,
          headers: { Origin: "https://evil.example" },
        })
      ).status,
    ).toBe(403);
    for (const body of [
      { type: "message", text: "sneaky" },
      { type: "typing", typing: true, userId: outsider.id },
      { type: "typing", typing: "yes" },
      {},
    ]) {
      expect((await owner.client.roomEvent(roomId, body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it("track who's online and who left", async () => {
    const { owner, member, roomId } = await sharedRoom();
    const feed = roomFeed(owner.id, roomId);

    const alone = await owner.client.roomEvent(roomId, { type: "visibility", visible: true });
    expect(alone.data.online).toEqual([{ userId: owner.id, displayName: "Owner" }]);

    const both = await member.client.roomEvent(roomId, { type: "visibility", visible: true });
    expect(both.data.online.map((u: { userId: string }) => u.userId).sort()).toEqual(
      [owner.id, member.id].sort(),
    );
    const joined = feed.ofType("presence").at(-1)!;
    expect(joined.online).toHaveLength(2);

    // A heartbeat from someone already online changes nothing.
    const mark = feed.events.length;
    await member.client.roomEvent(roomId, { type: "visibility", visible: true });
    expect(feed.ofType("presence", mark)).toEqual([]);

    await member.client.roomEvent(roomId, { type: "leave" });
    expect(feed.ofType("presence", mark).at(-1)!.online).toEqual([
      { userId: owner.id, displayName: "Owner" },
    ]);
  });

  it("relay typing to the room, as the signed-in user", async () => {
    const { owner, member, roomId } = await sharedRoom();
    const feed = roomFeed(owner.id, roomId);
    await member.client.roomEvent(roomId, { type: "typing", typing: true });
    expect(feed.ofType("typing")).toEqual([
      { type: "typing", userId: member.id, displayName: "Sara", typing: true },
    ]);
    await member.client.roomEvent(roomId, { type: "typing", typing: false });
    expect(feed.ofType("typing").map((event) => event.typing)).toEqual([true, false]);
  });

  it("relay a flood of typing reports once, and a stop only after a start", async () => {
    const { owner, member, roomId } = await sharedRoom();
    const feed = roomFeed(owner.id, roomId);
    await member.client.roomEvent(roomId, { type: "typing", typing: false });
    for (let i = 0; i < 10; i++) {
      await member.client.roomEvent(roomId, { type: "typing", typing: true });
    }
    await member.client.roomEvent(roomId, { type: "typing", typing: false });
    await member.client.roomEvent(roomId, { type: "typing", typing: false });
    expect(feed.ofType("typing").map((event) => event.typing)).toEqual([true, false]);
  });

  it("cap alternating typing reports per user", async () => {
    const { owner, member, roomId } = await sharedRoom();
    const feed = roomFeed(owner.id, roomId);
    for (let i = 0; i < 10; i++) {
      await member.client.roomEvent(roomId, { type: "typing", typing: true });
      await member.client.roomEvent(roomId, { type: "typing", typing: false });
    }
    // One start and one stop from twenty reports.
    expect(feed.ofType("typing").map((event) => event.typing)).toEqual([true, false]);
  });
});

describe("live events", () => {
  it("deliver a saved message to every member's channel, and only theirs", async () => {
    const { owner, member, roomId } = await sharedRoom();
    const outsider = await signedInUser("Outsider");
    const ownerFeed = roomFeed(owner.id, roomId);
    const memberFeed = roomFeed(member.id, roomId);
    const outsiderBefore = eventsFor(outsider.id).length;

    const sent = await owner.client.sendMessage(roomId, "Dinner at seven?");
    expect((await memberFeed.next("message")).message).toEqual(sent.data);
    // The sender's other tabs hear about it too.
    expect((await ownerFeed.next("message")).message.id).toBe(sent.data.id);
    expect(eventsFor(outsider.id, outsiderBefore)).toEqual([]);

    // Events never carry what a member couldn't fetch: no emails.
    expect(JSON.stringify(memberFeed.events)).not.toContain(owner.email);

    const history = await member.client.request(`/api/rooms/${roomId}/messages`);
    expect(history.data.messages).toEqual([sent.data]);
  });

  it("don't broadcast a retried send twice", async () => {
    const { owner, member, roomId } = await sharedRoom();
    const feed = roomFeed(member.id, roomId);
    const clientId = crypto.randomUUID();
    await owner.client.sendMessage(roomId, "Once", clientId);
    await owner.client.sendMessage(roomId, "Once", clientId);
    await owner.client.sendMessage(roomId, "Marker");
    expect(feed.ofType("message").map((event) => event.message.text)).toEqual(["Once", "Marker"]);
  });

  it("stop reaching a member once they're removed, and tell them", async () => {
    const { owner, member, roomId } = await sharedRoom();
    const feed = roomFeed(member.id, roomId);
    const before = eventsFor(member.id).length;
    await owner.client.request(`/api/rooms/${roomId}/members/${member.id}`, { method: "DELETE" });
    expect(eventsOfType(member.id, "room-changed", before)).not.toEqual([]);

    const mark = feed.events.length;
    await owner.client.sendMessage(roomId, "After you left");
    expect(feed.events.slice(mark)).toEqual([]);
  });

  it("tell every member when the room is deleted", async () => {
    const { owner, member, roomId } = await sharedRoom();
    const before = eventsFor(member.id).length;
    await owner.client.request(`/api/rooms/${roomId}`, { method: "DELETE" });
    expect(eventsOfType(member.id, "room-changed", before)).not.toEqual([]);
  });
});

describe("catching up", () => {
  it("returns messages after the last one seen, for a client that missed events", async () => {
    const { owner, member, roomId } = await sharedRoom();
    const seen = await owner.client.sendMessage(roomId, "Seen live");
    const missed = [
      (await owner.client.sendMessage(roomId, "Missed one")).data,
      (await owner.client.sendMessage(roomId, "Missed two")).data,
    ];
    const catchUp = await member.client.request(
      `/api/rooms/${roomId}/messages?after=${seen.data.id}`,
    );
    expect(catchUp.data.messages).toEqual(missed);
  });
});

describe("updates on the user's own channel", () => {
  it("tell the invitee they're invited, the owner when they join, and everyone about activity", async () => {
    const owner = await signedInUser("Owner");
    const guest = await signedInUser("Guest");
    const roomId = await roomWith(owner);
    let guestFrom = eventsFor(guest.id).length;

    const invite = await owner.client.request(`/api/rooms/${roomId}/invitations`, {
      method: "POST",
      body: { email: guest.email },
    });
    expect(eventsOfType(guest.id, "invitations-changed", guestFrom)).not.toEqual([]);

    const ownerFrom = eventsFor(owner.id).length;
    await guest.client.request(`/api/invitations/${invite.data.id}/accept`, { method: "POST" });
    expect(eventsOfType(owner.id, "room-changed", ownerFrom)).toContainEqual({
      type: "room-changed",
      roomId,
    });

    guestFrom = eventsFor(owner.id).length;
    const sent = await guest.client.sendMessage(roomId, "hi");
    expect(eventsOfType(owner.id, "room-activity", guestFrom)).toEqual([
      { type: "room-activity", roomId, updatedAt: sent.data.createdAt },
    ]);
  });

  it("tell the user's other tabs about profile changes", async () => {
    const { client, id } = await signedInUser("Tabs");
    const before = eventsFor(id).length;
    await client.request("/api/me", { method: "PATCH", body: { displayName: "Renamed" } });
    expect(eventsOfType(id, "profile-changed", before)).toHaveLength(1);
  });
});
