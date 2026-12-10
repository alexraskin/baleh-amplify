import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

import { HttpError } from "./http.ts";
import { isTrustedOrigin } from "./origins.ts";
import type { Env } from "./platform/env.ts";

/*
 * Sign-in is the Amplify Gen 3 backend's (`<backend>/auth`). The browser sends the user's
 * short-lived JWT as `Authorization: Bearer`; it's verified here against the backend's JWKS,
 * so a request never waits on the auth service. The user id always comes from the token,
 * never from the request body or URL.
 */

/** The signed-in user as route code sees them: the token's identity plus the app profile. */
export interface SessionUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  createdAt: string;
  displayName: string;
  preferredLanguage: string;
  avatarUrl: string | null;
  /** A demo account's kind (server/demo.ts), or null for everyone else. */
  demo: DemoAccountKind | null;
}

export type DemoAccountKind = "showcase" | "persona" | "visitor";

/** Per request: who's calling, resolved once and only when a route asks. */
export interface Auth {
  user(): Promise<SessionUser | null>;
  /** The request's Bearer token when it differs from the media cookie, so it can be refreshed. */
  bearer: string | null;
}

const jwks = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function keySet(backendUrl: string) {
  let set = jwks.get(backendUrl);
  if (!set) {
    set = createRemoteJWKSet(new URL(`${backendUrl}/auth/jwks`), { cacheMaxAge: 10 * 60_000 });
    jwks.set(backendUrl, set);
  }
  return set;
}

interface Claims extends JWTPayload {
  sub: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
}

async function verify(env: Env, token: string): Promise<Claims | null> {
  try {
    const { payload } = await jwtVerify(token, keySet(env.BACKEND_URL), {
      issuer: env.BACKEND_URL,
      audience: env.BACKEND_URL,
      clockTolerance: 5,
    });
    return typeof payload.sub === "string" ? (payload as Claims) : null;
  } catch {
    return null;
  }
}

/**
 * The app's row for this user, created on their first request. Email follows the token:
 * an address change in the auth service reaches the profile on the next request.
 * A visitor demo account past its expiry is signed out here, before the sweep removes it.
 */
async function loadProfile(env: Env, claims: Claims): Promise<SessionUser | null> {
  const email = (claims.email ?? "").toLowerCase();
  const name = (claims.name ?? "").trim() || email.split("@")[0] || "Member";
  type ProfileRow = Pick<
    SessionUser,
    "email" | "displayName" | "preferredLanguage" | "avatarUrl" | "name" | "createdAt" | "demo"
  > & { demoExpiresAt: string | null };
  const columns = `"email", "displayName", "preferredLanguage", "avatarUrl", "name", "createdAt",
    (select "kind" from "demoAccount" d where d."userId" = "user"."id") as "demo",
    (select "expiresAt" from "demoAccount" d where d."userId" = "user"."id") as "demoExpiresAt"`;
  let profile = await env.DB.prepare(`select ${columns} from "user" where "id" = ?`)
    .bind(claims.sub)
    .first<ProfileRow>();
  if (profile?.email !== email) {
    profile = await env.DB.prepare(
      `insert into "user" ("id", "name", "email", "displayName") values (?1, ?2, ?3, ?2)
       on conflict ("id") do update set "email" = excluded."email", "updatedAt" = private.iso_now()
       returning ${columns}`,
    )
      .bind(claims.sub, name, email)
      .first<ProfileRow>();
  }
  if (!profile) throw new HttpError(401, "Not signed in");
  if (profile.demoExpiresAt && profile.demoExpiresAt < new Date().toISOString()) return null;
  return {
    id: claims.sub,
    name: profile.name,
    email: profile.email,
    emailVerified: claims.email_verified === true,
    createdAt: profile.createdAt,
    displayName: profile.displayName,
    preferredLanguage: profile.preferredLanguage,
    avatarUrl: profile.avatarUrl,
    demo: profile.demo,
  };
}

/**
 * Media the browser loads itself (images, audio) can't send a Bearer header, so the API also
 * keeps the latest verified JWT in an HttpOnly cookie. Only the media routes accept it, and only
 * on GET (server/index.ts): every other read and all writes need the header, so the cookie
 * can't read messages or mint live tokens, and a cross-site form can't borrow it.
 * POST /api/session/sign-out expires it.
 */
export function mediaCookieName(env: Env) {
  return env.ENVIRONMENT === "development" ? "baleh-media" : "__Host-baleh-media";
}

function readCookie(request: Request, name: string) {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return "";
}

export function createAuth(
  env: Env,
  request: Request,
  { acceptMediaCookie = false }: { acceptMediaCookie?: boolean } = {},
): Auth {
  let resolved: Promise<SessionUser | null> | undefined;
  const header = request.headers.get("Authorization") ?? "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const cookieAllowed =
    acceptMediaCookie && (request.method === "GET" || request.method === "HEAD");
  const token = bearer || (cookieAllowed ? readCookie(request, mediaCookieName(env)) : "");
  return {
    bearer: bearer && bearer !== readCookie(request, mediaCookieName(env)) ? bearer : null,
    user() {
      resolved ??= (async () => {
        if (!token) return null;
        const claims = await verify(env, token);
        return claims ? loadProfile(env, claims) : null;
      })();
      return resolved;
    },
  };
}

/** The Set-Cookie that refreshes the media cookie, after a request proved its Bearer token. */
export function mediaCookie(env: Env, token: string) {
  const secure = env.ENVIRONMENT === "development" ? "" : "; Secure";
  return `${mediaCookieName(env)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=900${secure}`;
}

export async function requireUser(auth: Auth, _request?: Request): Promise<SessionUser> {
  const user = await auth.user();
  if (!user) throw new HttpError(401, "Not signed in");
  return user;
}

/** Rejects state-changing requests whose Origin isn't ours (defence in depth). */
export function assertSameOrigin(request: Request, env: Env): void {
  const origin = request.headers.get("Origin");
  if (origin && !isTrustedOrigin(origin, env, request)) {
    throw new HttpError(403, "Cross-origin request rejected");
  }
}

/** Writes per user per minute in each bucket. */
const WRITES_PER_MINUTE = 60;

/**
 * Per-user write cap, a fixed one-minute window counted in Postgres. Every authenticated
 * write calls this. "costly" (messages, reactions, uploads, rooms, invitations) and "other"
 * (everything else) are counted apart, so receipts and settings can't starve sending.
 * "preview" counts outbound link-preview fetches.
 */
export async function assertWithinRateLimit(
  env: Env,
  userId: string,
  bucket: "costly" | "other" | "preview" | "typing" = "costly",
): Promise<void> {
  const window = new Date().toISOString().slice(0, 16);
  const row = await env.DB.prepare(
    `insert into "rateLimit" ("key", "window", "count") values (?1, ?2, 1)
     on conflict ("key", "window") do update set "count" = "rateLimit"."count" + 1
     returning "count"`,
  )
    .bind(`${userId}:${bucket}`, window)
    .first<{ count: number }>();
  if ((row?.count ?? 0) > WRITES_PER_MINUTE) {
    throw new HttpError(429, "Too many requests. Wait a moment and try again.");
  }
}

/** Characters a user may send per UTC day. Caps translation spend. */
export const DAILY_CHARACTER_BUDGET = 50_000;

/** Messages (text or image) a user may send per UTC day. */
export const DAILY_MESSAGE_LIMIT = 1_000;

/**
 * Visitor demo accounts (server/demo.ts) get far less, and all of them together share one
 * daily ceiling: that ceiling, not the per-account one, bounds what the demo can cost.
 * A visitor lasts an hour (VISITOR_LIFETIME_MS), so these are in effect per account. A voice
 * message reserves MESSAGE_MAX_LENGTH (4,000), so a visitor can send two.
 */
export const DEMO_DAILY_CHARACTER_BUDGET = 10_000;
export const DEMO_DAILY_MESSAGE_LIMIT = 10;
export const DEMO_TOTAL_DAILY_CHARACTER_BUDGET = 100_000;
export const DEMO_TOTAL_DAILY_MESSAGE_LIMIT = 2_000;

const dailyLimitReached = "Daily message limit reached. Try again tomorrow.";

/**
 * Counts one message of `characters` against today's usage, or throws 429 if that would pass
 * either daily limit. Atomic per counter; a visitor demo account is also counted against the
 * demo's shared total, and when that is spent its own count keeps the message it didn't send.
 */
export async function chargeDailyBudget(
  env: Env,
  user: Pick<SessionUser, "id" | "demo">,
  characters: number,
): Promise<void> {
  const day = new Date().toISOString().slice(0, 10);
  const demo = user.demo !== null;
  const row = await env.DB.prepare(
    `insert into "dailyUsage" ("userId", "day", "characters", "messages")
     select ?1, ?2, ?3::int, 1 where ?3::int <= ?4::int and 1 <= ?5::int
     on conflict ("userId", "day") do update
       set "characters" = "dailyUsage"."characters" + excluded."characters",
           "messages" = "dailyUsage"."messages" + 1
       where "dailyUsage"."characters" + excluded."characters" <= ?4
         and "dailyUsage"."messages" + 1 <= ?5
     returning "characters"`,
  )
    .bind(
      user.id,
      day,
      characters,
      demo ? DEMO_DAILY_CHARACTER_BUDGET : DAILY_CHARACTER_BUDGET,
      demo ? DEMO_DAILY_MESSAGE_LIMIT : DAILY_MESSAGE_LIMIT,
    )
    .first();
  if (!row) throw new HttpError(429, dailyLimitReached);
  if (!demo) return;
  const total = await env.DB.prepare(
    `insert into "demoUsage" ("day", "characters", "messages")
     select ?1, ?2::int, 1 where ?2::int <= ?3::int
     on conflict ("day") do update
       set "characters" = "demoUsage"."characters" + excluded."characters",
           "messages" = "demoUsage"."messages" + 1
       where "demoUsage"."characters" + excluded."characters" <= ?3
         and "demoUsage"."messages" + 1 <= ?4
     returning "day"`,
  )
    .bind(day, characters, DEMO_TOTAL_DAILY_CHARACTER_BUDGET, DEMO_TOTAL_DAILY_MESSAGE_LIMIT)
    .first();
  if (!total) throw new HttpError(429, "The demo has reached today's limit. Try again tomorrow.");
}

/** Expires the media cookie. The browser calls this when signing out, before the auth service. */
export function signOut(request: Request, env: Env) {
  assertSameOrigin(request, env);
  const secure = env.ENVIRONMENT === "development" ? "" : "; Secure";
  return new Response(null, {
    status: 204,
    headers: {
      "Set-Cookie": `${mediaCookieName(env)}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,
      "Cache-Control": "no-store",
    },
  });
}
