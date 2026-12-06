import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Env } from "../../server/platform/env.ts";
import { renderPush, retryAfterSeconds } from "../../server/push.ts";
import { env, roomWith, signedInUser, TestClient } from "./harness.ts";

/*
 * Pushes go out while the request that caused them finishes (no queue): one encrypted POST
 * per recipient browser, straight to its push service. A push that fails is dropped.
 */

const toBase64Url = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("base64url");

/** VAPID keys in the format scripts/generate-vapid-keys.ts prints. */
const vapid = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
  "sign",
  "verify",
]);
const pushEnv: Partial<Env> = {
  VAPID_PUBLIC_KEY: toBase64Url(await crypto.subtle.exportKey("raw", vapid.publicKey)),
  VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey("jwk", vapid.privateKey)).d,
  VAPID_SUBJECT: "mailto:push@baleh-test.invalid",
};

const PUSH_HOST = "fcm.googleapis.com";
let endpointCounter = 0;

/** A subscription like PushSubscription.toJSON() gives, with real keys. */
async function browserSubscription(host = PUSH_HOST) {
  const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]);
  endpointCounter += 1;
  return {
    endpoint: `https://${host}/fcm/send/device-${Date.now()}-${endpointCounter}`,
    keys: {
      p256dh: toBase64Url(await crypto.subtle.exportKey("raw", keys.publicKey)),
      auth: toBase64Url(crypto.getRandomValues(new Uint8Array(16))),
    },
  };
}

async function subscribe(client: TestClient) {
  const subscription = await browserSubscription();
  const response = await client.request("/api/push/subscriptions", {
    method: "POST",
    body: subscription,
  });
  expect(response.status).toBe(204);
  return subscription.endpoint;
}

const subscriptionCount = async (userId: string) =>
  (
    await env.DB.prepare(`select count(*) as "n" from "pushSubscription" where "userId" = ?`)
      .bind(userId)
      .first<{ n: number }>()
  )?.n;

const user = (name: string) => signedInUser(name, pushEnv);

/** Owner and member share a room; both have a browser subscribed. */
async function sharedRoom() {
  const owner = await user("Owner");
  const member = await user("Member");
  const roomId = await roomWith(owner, [member], "Family Chat");
  const ownerEndpoint = await subscribe(owner.client);
  const memberEndpoint = await subscribe(member.client);
  return { owner, member, roomId, ownerEndpoint, memberEndpoint };
}

/** Stands in for every push service: records each request and answers with `respond`. */
let respond: () => Response | Promise<Response>;
const pushed: { url: string; init: RequestInit }[] = [];
const to = (endpoint: string) => pushed.filter((request) => request.url === endpoint);

beforeEach(() => {
  respond = () => new Response(null, { status: 201 });
  pushed.length = 0;
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (new URL(url).host !== PUSH_HOST) return realFetch(input, init);
    pushed.push({ url, init: init ?? {} });
    return respond();
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("push subscriptions", () => {
  it("registers, updates and removes a browser subscription", async () => {
    const pusher = await user("Pusher");
    const first = await browserSubscription();
    const post = (body: unknown) =>
      pusher.client.request("/api/push/subscriptions", { method: "POST", body });
    await post(first);
    expect(await subscriptionCount(pusher.id)).toBe(1);

    // Registering again is an update, not a second row.
    await post(first);
    expect(await subscriptionCount(pusher.id)).toBe(1);

    // The browser replaced its subscription (pushsubscriptionchange).
    const replacement = await browserSubscription();
    await post({ ...replacement, oldEndpoint: first.endpoint });
    const rows = await env.DB.prepare(
      `select "endpoint" from "pushSubscription" where "userId" = ?`,
    )
      .bind(pusher.id)
      .all<{ endpoint: string }>();
    expect(rows.results.map((row) => row.endpoint)).toEqual([replacement.endpoint]);

    const removed = await pusher.client.request("/api/push/subscriptions", {
      method: "DELETE",
      body: { endpoint: replacement.endpoint },
    });
    expect(removed.status).toBe(204);
    expect(await subscriptionCount(pusher.id)).toBe(0);
  });

  it("supports several devices per user", async () => {
    const phones = await user("Two Phones");
    await subscribe(phones.client);
    await subscribe(phones.client);
    expect(await subscriptionCount(phones.id)).toBe(2);
  });

  it("refuses signed-out, cross-site, non-push-service and malformed subscriptions", async () => {
    const careful = await user("Careful");
    const valid = await browserSubscription();
    const post = (body: unknown, client = careful.client, headers = {}) =>
      client.request("/api/push/subscriptions", { method: "POST", body, headers });

    expect((await post(valid, new TestClient())).status).toBe(401);
    expect((await post(valid, careful.client, { Origin: "https://evil.example" })).status).toBe(
      403,
    );
    expect((await post({ ...valid, endpoint: "https://evil.example/hook" })).status).toBe(400);
    expect((await post({ ...valid, endpoint: "http://fcm.googleapis.com/x" })).status).toBe(400);
    expect((await post({ ...valid, keys: { ...valid.keys, p256dh: "A".repeat(87) } })).status).toBe(
      400,
    );
    expect((await post({ ...valid, keys: { ...valid.keys, auth: "short" } })).status).toBe(400);
    expect(await subscriptionCount(careful.id)).toBe(0);
  });

  it("never lets one user remove another's subscription", async () => {
    const owner = await user("Owner");
    const other = await user("Other");
    const endpoint = await subscribe(owner.client);
    const response = await other.client.request("/api/push/subscriptions", {
      method: "DELETE",
      body: { endpoint },
    });
    expect(response.status).toBe(204); // same answer either way
    expect(await subscriptionCount(owner.id)).toBe(1);
  });
});

describe("notification preferences", () => {
  it("defaults to everything on and saves changes per user", async () => {
    const prefs = await user("Prefs");
    const path = "/api/me/notification-preferences";
    expect((await prefs.client.request(path)).data).toEqual({
      messages: true,
      invitations: true,
      roomActivity: true,
    });
    const update = { messages: false, invitations: true, roomActivity: false };
    expect((await prefs.client.request(path, { method: "PUT", body: update })).status).toBe(200);
    expect((await prefs.client.request(path)).data).toEqual(update);

    const other = await user("Other Prefs");
    expect((await other.client.request(path)).data.messages).toBe(true);
    expect(
      (await prefs.client.request(path, { method: "PUT", body: { messages: "yes" } })).status,
    ).toBe(400);
  });
});

describe("push on new messages", () => {
  it("sends an encrypted, VAPID-signed push to each other member's browsers, never the sender's", async () => {
    const { owner, member, roomId, ownerEndpoint, memberEndpoint } = await sharedRoom();
    const secondDevice = await subscribe(member.client);
    const sent = await owner.client.sendMessage(roomId, "Private words");
    expect(sent.status).toBe(201);

    expect(to(memberEndpoint)).toHaveLength(1);
    expect(to(secondDevice)).toHaveLength(1);
    expect(to(ownerEndpoint)).toEqual([]);

    const { init } = to(memberEndpoint)[0]!;
    const headers = new Headers(init.headers);
    expect(init.method?.toUpperCase()).toBe("POST");
    expect(headers.get("content-encoding")).toBe("aes128gcm");
    expect(headers.get("authorization")).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);
    expect(headers.get("urgency")).toBe("high");
    expect(headers.get("topic")).toMatch(/^[0-9a-f]{32}$/);
    // The body is ciphertext: the message text never appears in it.
    const body = Buffer.from(init.body as Uint8Array).toString("latin1");
    expect(body).not.toContain("Private words");
    expect(body).not.toContain(member.email);

    const delivered = await env.DB.prepare(`select "id" from "pushDelivery" where "id" like ?`)
      .bind(`message:${sent.data.id}:${member.id}:%`)
      .all();
    expect(delivered.results).toHaveLength(2);
  });

  it("skips members who turned message notifications off or have no browser subscribed", async () => {
    const owner = await user("Owner");
    const quiet = await user("Quiet");
    const unsubscribed = await user("No Browser");
    const roomId = await roomWith(owner, [quiet, unsubscribed]);
    const quietEndpoint = await subscribe(quiet.client);
    await quiet.client.request("/api/me/notification-preferences", {
      method: "PUT",
      body: { messages: false, invitations: true, roomActivity: true },
    });
    await owner.client.sendMessage(roomId, "Anyone?");
    expect(to(quietEndpoint)).toEqual([]);
    expect(pushed).toEqual([]);
  });

  it("doesn't push to someone watching the room, but does once the tab is hidden", async () => {
    const { owner, member, roomId, memberEndpoint } = await sharedRoom();
    expect(
      (await member.client.roomEvent(roomId, { type: "visibility", visible: true })).status,
    ).toBe(200);
    await owner.client.sendMessage(roomId, "You're here");
    expect(to(memberEndpoint)).toEqual([]);

    await member.client.roomEvent(roomId, { type: "visibility", visible: false });
    await owner.client.sendMessage(roomId, "You stepped away");
    expect(to(memberEndpoint)).toHaveLength(1);

    // Leaving the room counts as not watching it, too.
    await member.client.roomEvent(roomId, { type: "visibility", visible: true });
    await member.client.roomEvent(roomId, { type: "leave" });
    await owner.client.sendMessage(roomId, "Gone already?");
    expect(to(memberEndpoint)).toHaveLength(2);
  });

  it("caps pushes per recipient per room", async () => {
    const { owner, roomId, memberEndpoint } = await sharedRoom();
    // The limit counts per clock minute; keep the sends inside one.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    for (let i = 0; i < 8; i++) await owner.client.sendMessage(roomId, `Spam ${i}`);
    expect(to(memberEndpoint)).toHaveLength(6);
  });
});

describe("push on invitations and room activity", () => {
  it("pushes room invitations to an invitee with an account", async () => {
    const owner = await user("Inviter");
    const guest = await user("Invitee");
    const endpoint = await subscribe(guest.client);
    const roomId = await roomWith(owner, [], "Cousins");
    await owner.client.request(`/api/rooms/${roomId}/invitations`, {
      method: "POST",
      body: { email: guest.email },
    });
    expect(to(endpoint)).toHaveLength(1);
    expect(new Headers(to(endpoint)[0]!.init.headers).get("urgency")).toBe("normal");
  });

  it("pushes member-joined to existing members, unless they turned room activity off", async () => {
    const owner = await user("Host");
    const endpoint = await subscribe(owner.client);
    await roomWith(owner, [await user("Joiner")], "Book Club");
    expect(to(endpoint)).toHaveLength(1);

    await owner.client.request("/api/me/notification-preferences", {
      method: "PUT",
      body: { messages: true, invitations: true, roomActivity: false },
    });
    await roomWith(owner, [await user("Second Joiner")], "Book Club 2");
    expect(to(endpoint)).toHaveLength(1);
  });
});

describe("push service answers", () => {
  it("removes subscriptions the push service says are gone", async () => {
    const { owner, member, roomId } = await sharedRoom();
    respond = () => new Response(null, { status: 410 });
    await owner.client.sendMessage(roomId, "Hello?");
    expect(await subscriptionCount(member.id)).toBe(0);
  });

  it.each([
    ["busy", () => new Response(null, { status: 429, headers: { "Retry-After": "120" } })],
    ["down", () => new Response(null, { status: 503 })],
    ["rejecting the request", () => new Response(null, { status: 400 })],
    [
      "unreachable",
      () => {
        throw new Error("timed out");
      },
    ],
  ])("drops the push but keeps the subscription when the service is %s", async (_label, answer) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { owner, member, roomId, memberEndpoint } = await sharedRoom();
    respond = answer;
    const sent = await owner.client.sendMessage(roomId, "Still here");
    expect(sent.status).toBe(201);
    expect(to(memberEndpoint)).toHaveLength(1);
    expect(await subscriptionCount(member.id)).toBe(1);
  });

  it("never logs endpoints or keys", async () => {
    const logged: unknown[] = [];
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => void logged.push(...args));
    }
    const { owner, roomId, memberEndpoint } = await sharedRoom();
    respond = () => new Response(null, { status: 400 });
    await owner.client.sendMessage(roomId, "Log check");
    expect(logged).not.toHaveLength(0);
    expect(JSON.stringify(logged)).not.toContain(memberEndpoint);
  });
});

describe("push payloads", () => {
  it("names the sender and room in the recipient's language, never the message", () => {
    const context = { actorName: "Maman", roomName: "Family Chat" };
    expect(renderPush({ kind: "message", roomId: "r1" }, { ...context, language: "en" })).toEqual({
      title: "⁨Maman⁩",
      body: "New message in ⁨Family Chat⁩",
      url: "/rooms/r1",
      tag: "room:r1",
    });
    expect(renderPush({ kind: "message", roomId: "r1" }, { ...context, language: "fa" }).body).toBe(
      "پیام تازه در ⁨Family Chat⁩",
    );
    expect(
      renderPush({ kind: "room-invitation", roomId: "r1" }, { ...context, language: "en" }),
    ).toMatchObject({
      title: "⁨Family Chat⁩",
      body: "You have a new room invitation",
      url: "/rooms",
    });
    expect(
      renderPush({ kind: "removed-from-room", roomId: "r1" }, { ...context, language: "xx" }).url,
    ).toBe("/notifications");
    expect(
      renderPush({ kind: "message", roomId: "r1" }, { ...context, actorName: null, language: "en" })
        .title,
    ).toBe("⁨Someone⁩");
  });

  it("reads Retry-After as seconds or a date", () => {
    expect(retryAfterSeconds("30")).toBe(30);
    expect(retryAfterSeconds(new Date(Date.now() + 90_000).toUTCString())).toBeGreaterThan(80);
    expect(retryAfterSeconds("soon")).toBeNull();
    expect(retryAfterSeconds(null)).toBeNull();
  });
});
