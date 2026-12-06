import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { Pool } from "pg";
import { afterAll, inject } from "vitest";

import type { ServerEvent } from "../../shared/messages.ts";
import { handleRequest } from "../../server/index.ts";
import { Database } from "../../server/platform/db.ts";
import { readEnv, type Env } from "../../server/platform/env.ts";
import { memoryStore } from "../../server/platform/storage.ts";
import {
  createSignInUser,
  LOCAL_BACKEND_URL,
  TEST_EMAIL_DOMAIN,
  TEST_SCHEMA,
} from "./local-backend.ts";

/*
 * Runs the API in-process against the local stack's Postgres, in the run's own schema
 * (global-setup.ts). A small HTTP server stands in
 * for the two services the API calls on every request: the auth backend's JWKS (tokens are
 * minted here) and AppSync Events (every publish is recorded per user channel). The rest of
 * the auth API (the admin console's user lookups) is passed through to the local stack.
 */

export const ORIGIN = "http://localhost:3000";
export const SWEEP_SECRET = "test-sweep-secret";

const { publicKey, privateKey } = await generateKeyPair("ES256");
const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "ES256" };

/** Every event published to each user's channel, oldest first. */
const published = new Map<string, ServerEvent[]>();

const fake: Server = createServer((request, response) => {
  if (request.url === "/auth/jwks") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ keys: [jwk] }));
    return;
  }
  if (request.url === "/event" && request.method === "POST") {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const { channel, events } = JSON.parse(body) as { channel: string; events: string[] };
      const userId = channel.replace(/^\/users\//, "");
      const list = published.get(userId) ?? [];
      list.push(...events.map((event) => JSON.parse(event) as ServerEvent));
      published.set(userId, list);
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end("{}");
    });
    return;
  }
  if (request.url?.startsWith("/auth/")) {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", async () => {
      const headers = Object.fromEntries(
        Object.entries(request.headers).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string" && entry[0] !== "host",
        ),
      );
      const upstream = await fetch(`${LOCAL_BACKEND_URL}${request.url}`, {
        method: request.method,
        headers,
        body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
      });
      response.writeHead(upstream.status, {
        "Content-Type": upstream.headers.get("Content-Type") ?? "application/json",
      });
      response.end(Buffer.from(await upstream.arrayBuffer()));
    });
    return;
  }
  response.writeHead(404).end();
});
await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
const fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
afterAll(() => new Promise<void>((resolve) => fake.close(() => resolve())));

const messageKey = inject("messageKey");

// The connector reads AMPLIFY_BACKEND_URL (vitest.config.ts) for the local stack's database.
const pool = new Pool({
  ...(await createDatabaseConnector().pgConfig()),
  max: 4,
  options: `-c search_path=${TEST_SCHEMA}`,
});
afterAll(() => pool.end());

/** The env every test request runs with; pass overrides for one client. */
export const baseEnv: Env = {
  ...readEnv({}),
  ENVIRONMENT: "development",
  APP_URL: ORIGIN,
  BACKEND_URL: fakeUrl,
  SIGNING_SECRET: "test-signing-secret",
  REALTIME_HTTP_URL: `${fakeUrl}/event`,
  REALTIME_WS_URL: "wss://realtime.test/event/realtime",
  REALTIME_REGION: "us-east-1",
  SWEEP_SECRET,
  DB: new Database(pool),
  MEDIA: memoryStore(),
  MESSAGE_KEY: { get: async () => messageKey },
};

let counter = 0;

/** A unique test address; the global teardown removes everyone at this domain. */
export function uniqueEmail(label = "user"): string {
  counter += 1;
  const slug = label.toLowerCase().replaceAll(/\W+/g, "-");
  return `${slug}-${Date.now()}-${counter}@${TEST_EMAIL_DOMAIN}`;
}

/** Creates a sign-in account the way the auth backend would, and returns a token for it. */
export async function createAccount(
  name: string,
  {
    email = uniqueEmail(name),
    emailVerified = true,
  }: { email?: string; emailVerified?: boolean } = {},
) {
  const id = await createSignInUser(email, name, emailVerified);
  return {
    id,
    email,
    token: await mintToken({ sub: id, email, name, email_verified: emailVerified }),
  };
}

/** A JWT the API accepts, signed with the fake backend's key. */
export function mintToken(
  claims: Record<string, unknown>,
  { expiresIn = "15m", issuer = fakeUrl }: { expiresIn?: string; issuer?: string } = {},
) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "ES256", kid: "test" })
    .setIssuer(issuer)
    .setAudience(fakeUrl)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(privateKey);
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  /** Send the Bearer token (default) or rely on cookies alone, as <img> and <audio> do. */
  bearer?: boolean;
  env?: Env;
}

export interface TestResponse {
  status: number;
  headers: Headers;
  data: Record<string, unknown> & any;
}

/** A browser stand-in: sends requests straight to the API handler and keeps its cookies. */
export class TestClient {
  private readonly cookies = new Map<string, string>();
  readonly env: Env;
  token: string | null;

  constructor({ token = null, env = {} }: { token?: string | null; env?: Partial<Env> } = {}) {
    this.token = token;
    this.env = { ...baseEnv, ...env };
  }

  get cookieHeader(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  async request(
    path: string,
    { method = "GET", body, headers = {}, bearer = true, env = this.env }: RequestOptions = {},
  ): Promise<TestResponse> {
    const response = await handleRequest(
      new Request(`${ORIGIN}${path}`, {
        method,
        headers: {
          Origin: ORIGIN,
          ...(body !== undefined && { "Content-Type": "application/json" }),
          ...(bearer && this.token && { Authorization: `Bearer ${this.token}` }),
          ...(this.cookies.size > 0 && { Cookie: this.cookieHeader }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env,
    );

    for (const cookie of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = cookie.split(";");
      const [name = "", ...rest] = pair.split("=");
      const value = rest.join("=");
      const expired = attributes.some((attribute) => /max-age=0/i.test(attribute.trim()));
      if (expired || value === "") this.cookies.delete(name.trim());
      else this.cookies.set(name.trim(), value);
    }

    const text = await response.text();
    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch {
      // Non-JSON bodies are returned as text.
    }
    return { status: response.status, headers: response.headers, data: data as any };
  }

  /** Raw bytes of a response, e.g. an image or a recording. */
  async fetch(path: string, init: RequestInit & { bearer?: boolean } = {}): Promise<Response> {
    const { bearer = true, ...rest } = init;
    return handleRequest(
      new Request(`${ORIGIN}${path}`, {
        ...rest,
        headers: {
          Origin: ORIGIN,
          ...(bearer && this.token && { Authorization: `Bearer ${this.token}` }),
          ...(this.cookies.size > 0 && { Cookie: this.cookieHeader }),
          ...(rest.headers as Record<string, string> | undefined),
        },
      }),
      this.env,
    );
  }

  sendMessage(roomId: string, text: string, clientId: string = crypto.randomUUID()) {
    return this.request(`/api/rooms/${roomId}/messages`, {
      method: "POST",
      body: { text, clientId },
    });
  }

  /** Reports this client's presence in a room (heartbeat, visibility, typing or leave). */
  roomEvent(roomId: string, event: Record<string, unknown>) {
    return this.request(`/api/rooms/${roomId}/events`, { method: "POST", body: event });
  }
}

export interface TestUser {
  client: TestClient;
  id: string;
  email: string;
}

/** A fresh account, signed in, with its app profile created (as on a first request). */
export async function signedInUser(
  displayName = "Test Person",
  envOverrides: Partial<Env> = {},
  { email }: { email?: string } = {},
): Promise<TestUser> {
  const account = await createAccount(displayName, { email });
  const client = new TestClient({ token: account.token, env: envOverrides });
  const me = await client.request("/api/me");
  if (me.status !== 200) throw new Error(`Profile failed: ${me.status} ${JSON.stringify(me.data)}`);
  return { client, id: account.id, email: account.email };
}

/** Creates a room owned by `owner`, with each of `members` invited and accepted. */
export async function roomWith(owner: TestUser, members: TestUser[] = [], name = "Family") {
  const room = await owner.client.request("/api/rooms", { method: "POST", body: { name } });
  if (room.status !== 201) throw new Error(`Room failed: ${room.status}`);
  for (const member of members) await joinRoom(owner, member, room.data.id);
  return room.data.id as string;
}

/** Invites `member` to the room and accepts in the app, by id. */
export async function joinRoom(owner: TestUser, member: TestUser, roomId: string) {
  const invite = await owner.client.request(`/api/rooms/${roomId}/invitations`, {
    method: "POST",
    body: { email: member.email },
  });
  if (invite.status !== 201) throw new Error(`Invite failed: ${invite.status}`);
  const accepted = await member.client.request(`/api/invitations/${invite.data.id}/accept`, {
    method: "POST",
  });
  if (accepted.status !== 200) throw new Error(`Accept failed: ${accepted.status}`);
}

/** Live events published to a user's channel so far (all of them, or since `from`). */
export function eventsFor(userId: string, from = 0): ServerEvent[] {
  return (published.get(userId) ?? []).slice(from);
}

/** Events of one type a user has received, since `from`. */
export function eventsOfType<Type extends ServerEvent["type"]>(
  userId: string,
  type: Type,
  from = 0,
) {
  return eventsFor(userId, from).filter(
    (event): event is Extract<ServerEvent, { type: Type }> => event.type === type,
  );
}

/** Runs the scheduled sweep as EventBridge would. */
export function sweep(env: Env = baseEnv) {
  return new TestClient({ env }).request("/api/internal/sweep", {
    method: "POST",
    headers: { "X-Sweep-Secret": SWEEP_SECRET },
  });
}

/** The shared env, for SQL and storage the API doesn't expose. */
export const env = baseEnv;

type RoomEvent = Extract<ServerEvent, { type: "room" }>["event"];

/**
 * What a member's open room sees: the room's events on their channel from now on, unwrapped.
 * Publishing finishes before a request responds, so events are already here when it returns.
 */
export function roomFeed(userId: string, roomId: string) {
  const start = eventsFor(userId).length;
  return {
    get events(): RoomEvent[] {
      return eventsFor(userId, start).flatMap((event) =>
        event.type === "room" && event.roomId === roomId ? [event.event] : [],
      );
    },
    /** The first event of this type at or after index `from`; throws if there's none. */
    async next<Type extends RoomEvent["type"]>(type: Type, from = 0) {
      const found = this.events.slice(from).find((event) => event.type === type);
      if (!found) throw new Error(`No ${type} event; got ${JSON.stringify(this.events)}`);
      return found as Extract<RoomEvent, { type: Type }>;
    },
    ofType<Type extends RoomEvent["type"]>(type: Type, from = 0) {
      return this.events
        .slice(from)
        .filter((event): event is Extract<RoomEvent, { type: Type }> => event.type === type);
    },
  };
}
