import { TYPING_TIMEOUT_MS, type ClientEvent, type PresenceUser } from "../shared/messages.ts";
import type { Env } from "./platform/env.ts";
import { broadcastToRoom } from "./rooms.ts";

/*
 * Who has a room open, and who's typing. Clients report it over HTTP while the room is on
 * screen (POST /api/rooms/:roomId/events): a heartbeat every PRESENCE_HEARTBEAT_MS, and
 * typing changes as they happen. Rows past PRESENCE_TIMEOUT_MS are stale, i.e. offline.
 */

export const PRESENCE_HEARTBEAT_MS = 25_000;
const PRESENCE_TIMEOUT_MS = 2 * PRESENCE_HEARTBEAT_MS + 10_000;

/**
 * A user's "typing" is relayed at most this often, and a "stopped" only after a relayed
 * "typing", so any mix of reports costs the room at most two events per interval per user.
 */
const TYPING_RELAY_INTERVAL_MS = TYPING_TIMEOUT_MS / 4;

const cutoff = (ms: number) => new Date(Date.now() - ms).toISOString();

export async function onlineUsers(env: Env, roomId: string): Promise<PresenceUser[]> {
  const { results } = await env.DB.prepare(
    `select u."id" as "userId", u."displayName" from "user" u
     where u."id" in (
       select "userId" from "roomPresence" where "roomId" = ?1 and "lastSeenAt" > ?2
       -- Demo personas are bots, always there to answer (server/demo-reply.ts).
       union
       select rm."userId" from "roomMember" rm
       join "demoAccount" d on d."userId" = rm."userId" and d."kind" = 'persona'
       where rm."roomId" = ?1)
     order by u."displayName"`,
  )
    .bind(roomId, cutoff(PRESENCE_TIMEOUT_MS))
    .all<PresenceUser>();
  return results;
}

/** Members looking at the room right now; they don't need a push for it. */
export async function activeUserIds(env: Env, roomId: string): Promise<Set<string>> {
  const { results } = await env.DB.prepare(
    `select "userId" from "roomPresence" where "roomId" = ? and "visible" = 1 and "lastSeenAt" > ?`,
  )
    .bind(roomId, cutoff(PRESENCE_TIMEOUT_MS))
    .all<{ userId: string }>();
  return new Set(results.map((row) => row.userId));
}

/**
 * Records a heartbeat, visibility change or typing change from a member (already checked),
 * tells the room what changed, and returns who's online.
 */
export async function reportPresence(
  env: Env,
  roomId: string,
  user: { id: string; displayName: string },
  event: ClientEvent | { type: "leave" },
): Promise<PresenceUser[]> {
  const now = new Date().toISOString();
  const before = await onlineUsers(env, roomId);
  const wasOnline = before.some((online) => online.userId === user.id);

  if (event.type === "leave") {
    await env.DB.prepare(`delete from "roomPresence" where "roomId" = ? and "userId" = ?`)
      .bind(roomId, user.id)
      .run();
    if (wasOnline) {
      const online = before.filter((entry) => entry.userId !== user.id);
      broadcastToRoom(env, roomId, { type: "presence", online });
      return online;
    }
    return before;
  }

  const visible = event.type === "visibility" ? (event.visible ? 1 : 0) : null;
  await env.DB.prepare(
    `insert into "roomPresence" ("roomId", "userId", "visible", "lastSeenAt")
     values (?1, ?2, coalesce(?3::int, 1), ?4)
     on conflict ("roomId", "userId") do update
       set "visible" = coalesce(?3::int, "roomPresence"."visible"), "lastSeenAt" = ?4`,
  )
    .bind(roomId, user.id, visible, now)
    .run();

  if (event.type === "typing") {
    // Claims the relay atomically: a start at most once per interval (typingAt is the last
    // relayed start, kept through stops), and a stop only after a relayed start.
    const claimed = await (
      event.typing
        ? env.DB.prepare(
            `update "roomPresence" set "typingAt" = ?3, "typing" = 1
             where "roomId" = ?1 and "userId" = ?2
               and ("typingAt" is null or "typingAt" <= ?4)`,
          ).bind(roomId, user.id, now, cutoff(TYPING_RELAY_INTERVAL_MS))
        : env.DB.prepare(
            `update "roomPresence" set "typing" = 0
             where "roomId" = ?1 and "userId" = ?2 and "typing" = 1`,
          ).bind(roomId, user.id)
    ).run();
    if (claimed.meta.changes > 0) {
      broadcastToRoom(env, roomId, {
        type: "typing",
        userId: user.id,
        displayName: user.displayName,
        typing: event.typing,
      });
    }
  }

  if (wasOnline) return before;
  const online = [...before, { userId: user.id, displayName: user.displayName }];
  broadcastToRoom(env, roomId, { type: "presence", online });
  return online;
}
