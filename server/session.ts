import type { Auth } from "./auth.ts";
import { HttpError } from "./http.ts";
import { isTrustedOrigin } from "./origins.ts";

/**
 * Resolves the signed-in user from the session cookie. The user id always comes
 * from here, never from the request body or URL.
 */
export async function requireUser(auth: Auth, request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) throw new HttpError(401, "Not signed in");
  return session.user;
}

/**
 * For writes to the user row: the session cookie cache still holds the old values, so
 * re-read the session from D1 and send the refreshed cache cookie with the response.
 */
export async function withFreshSession(auth: Auth, request: Request, response: Response) {
  const { headers } = await auth.api.getSession({
    headers: request.headers,
    query: { disableCookieCache: true },
    returnHeaders: true,
  });
  for (const cookie of headers.getSetCookie()) response.headers.append("Set-Cookie", cookie);
  return response;
}

/** Rejects state-changing requests whose Origin isn't ours (defence in depth over SameSite). */
export function assertSameOrigin(request: Request, env: Env): void {
  const origin = request.headers.get("Origin");
  if (origin && !isTrustedOrigin(origin, env)) {
    throw new HttpError(403, "Cross-origin request rejected");
  }
}

/**
 * Per-user write cap (WRITE_LIMITER, 60/min per bucket). Every authenticated write calls this.
 * "costly" (messages, reactions, uploads, rooms, invitations) and "other" (everything else)
 * are counted apart, so receipts and settings can't starve sending. "preview" counts outbound
 * link-preview fetches (reads, but each one hits a third-party site).
 */
export async function assertWithinRateLimit(
  env: Env,
  userId: string,
  bucket: "costly" | "other" | "preview" = "costly",
): Promise<void> {
  const key = bucket === "costly" ? userId : `${userId}:${bucket}`;
  const { success } = await env.WRITE_LIMITER.limit({ key });
  if (!success) throw new HttpError(429, "Too many requests. Wait a moment and try again.");
}

/** Characters a user may send per UTC day. Caps translation spend (~$0.04/user/day worst case). */
export const DAILY_CHARACTER_BUDGET = 50_000;

/** Messages (text or image) a user may send per UTC day. */
export const DAILY_MESSAGE_LIMIT = 1_000;

/**
 * Counts one message of `characters` against today's usage, or throws 429 if that would pass
 * either daily limit. Atomic.
 */
export async function chargeDailyBudget(
  env: Env,
  userId: string,
  characters: number,
): Promise<void> {
  const day = new Date().toISOString().slice(0, 10);
  const row = await env.DB.prepare(
    `insert into "dailyUsage" ("userId", "day", "characters", "messages")
     select ?1, ?2, ?3, 1 where ?3 <= ?4 and 1 <= ?5
     on conflict ("userId", "day") do update
       set "characters" = "characters" + excluded."characters", "messages" = "messages" + 1
       where "characters" + excluded."characters" <= ?4 and "messages" + 1 <= ?5
     returning "characters"`,
  )
    .bind(userId, day, characters, DAILY_CHARACTER_BUDGET, DAILY_MESSAGE_LIMIT)
    .first();
  if (!row) throw new HttpError(429, "Daily message limit reached. Try again tomorrow.");
}
