import { z } from "zod";

import { clientEventSchema } from "../../shared/messages.ts";
import { json, parseJson } from "../http.ts";
import type { Env } from "../platform/env.ts";
import { realtimeToken, REALTIME_TOKEN_TTL_SECONDS, userChannel } from "../platform/realtime.ts";
import { PRESENCE_HEARTBEAT_MS, reportPresence } from "../presence.ts";
import { requireMembership } from "../rooms.ts";
import { assertSameOrigin, assertWithinRateLimit, requireUser, type Auth } from "../session.ts";

/**
 * How the browser reaches live updates: the AppSync Events WebSocket, the user's channel and
 * a token for it. Null `url` means live updates aren't configured (local dev): poll instead.
 */
export async function getLive(request: Request, env: Env, auth: Auth) {
  const user = await requireUser(auth, request);
  const url = env.REALTIME_WS_URL ?? null;
  return json(
    {
      url,
      httpHost: env.REALTIME_HTTP_URL ? new URL(env.REALTIME_HTTP_URL).host : null,
      channel: userChannel(user.id),
      token: url ? await realtimeToken(env, user.id) : null,
      expiresAt: new Date(Date.now() + REALTIME_TOKEN_TTL_SECONDS * 1000).toISOString(),
      heartbeatMs: PRESENCE_HEARTBEAT_MS,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

const roomEventSchema = z.union([
  clientEventSchema,
  z.object({ type: z.literal("leave") }).strict(),
]);

/** A member's typing, visibility or heartbeat for a room. Answers with who's online. */
export async function postRoomEvent(request: Request, env: Env, auth: Auth, roomId: string) {
  assertSameOrigin(request, env);
  const user = await requireUser(auth, request);
  await assertWithinRateLimit(env, user.id, "typing");
  await requireMembership(env.DB, roomId, user.id);
  const event = await parseJson(request, roomEventSchema);
  const online = await reportPresence(env, roomId, user, event);
  return json({ online });
}

