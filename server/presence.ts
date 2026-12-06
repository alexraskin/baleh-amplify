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
    `select p."userId", u."displayName" from "roomPresence" p join "user" u on u."id" = p."userId"
     where p."roomId" = ? and p."lastSeenAt" > ? order by u."displayName"`,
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
  const previous = await env.DB.prepare(
    `insert into "roomPresence" ("roomId", "userId", "visible", "lastSeenAt")
     values (?1, ?2, coalesce(?3::int, 1), ?4)
     on conflict ("roomId", "userId") do update
       set "visible" = coalesce(?3::int, "roomPresence"."visible"), "lastSeenAt" = ?4
     returning (select "typingAt" from "roomPresence" where "roomId" = ?1 and "userId" = ?2) as "typingAt"`,
  )
    .bind(roomId, user.id, visible, now)
    .first<{ typingAt: string | null }>();

  if (event.type === "typing") {
    const last = previous?.typingAt ? Date.parse(previous.typingAt) : 0;
    const relay = event.typing ? Date.now() - last >= TYPING_RELAY_INTERVAL_MS : last > 0;
    if (relay) {
      await env.DB.prepare(
        `update "roomPresence" set "typingAt" = ? where "roomId" = ? and "userId" = ?`,
      )
        .bind(event.typing ? now : null, roomId, user.id)
        .run();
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
