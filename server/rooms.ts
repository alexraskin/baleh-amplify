import type { ServerEvent } from "../shared/messages.ts";
import type { RoomRole } from "../shared/rooms.ts";
import { defer } from "./platform/background.ts";
import type { Database } from "./platform/db.ts";
import type { Env } from "./platform/env.ts";
import { publishToUsers } from "./platform/realtime.ts";
import { HttpError } from "./http.ts";

/*
 * Membership checks shared by every room and invitation route. Each room
 * operation starts here so authorization never depends on what the client shows.
 */

export function toRole(value: string): RoomRole {
  return value === "owner" || value === "admin" ? value : "member";
}

/**
 * The caller's role in a room. Non-members get the same 404 as a missing room,
 * so room ids can't be probed.
 */
export async function requireMembership(
  db: Database,
  roomId: string,
  userId: string,
): Promise<RoomRole> {
  const row = await db
    .prepare(`select "role" from "roomMember" where "roomId" = ? and "userId" = ?`)
    .bind(roomId, userId)
    .first<{ role: string }>();
  if (!row) throw new HttpError(404, "Room not found");
  return toRole(row.role);
}

export async function requireOwner(db: Database, roomId: string, userId: string) {
  const role = await requireMembership(db, roomId, userId);
  if (role !== "owner") throw new HttpError(403, "Only the room owner can do that");
}

/** Owners and admins moderate: they promote members and delete messages. */
export async function requireModerator(db: Database, roomId: string, userId: string) {
  const role = await requireMembership(db, roomId, userId);
  if (role === "member") throw new HttpError(403, "Only room owners and admins can do that");
  return role;
}

export async function isMember(db: Database, roomId: string, userId: string) {
  const row = await db
    .prepare(`select 1 from "roomMember" where "roomId" = ? and "userId" = ?`)
    .bind(roomId, userId)
    .first();
  return row !== null;
}

/** Pushes an event to each user's open tabs, before the response goes out. Best effort. */
export function notifyUsers(env: Env, userIds: Iterable<string>, event: ServerEvent) {
  const ids = [...userIds];
  defer(() => publishToUsers(env, ids, event), "User notification");
}

export async function memberIds(db: Database, roomId: string) {
  const { results } = await db
    .prepare(`select "userId" from "roomMember" where "roomId" = ?`)
    .bind(roomId)
    .all<{ userId: string }>();
  return results.map((row) => row.userId);
}

/**
 * Pushes an event to every member of a room (plus `alsoNotify`, e.g. someone who
 * just left), on whatever page they're on.
 */
// ponytail: one publish per member per event. Past a few hundred members, publish to a room
// channel instead (its authorizer would need membership, which the token doesn't carry).
export function notifyMembers(
  env: Env,
  roomId: string,
  event: ServerEvent,
  alsoNotify: string[] = [],
) {
  defer(
    async () => publishToUsers(env, [...(await memberIds(env.DB, roomId)), ...alsoNotify], event),
    "Room notification",
  );
}

/**
 * After a name or picture change: the user's other tabs refetch their profile,
 * and everyone sharing a room with them refetches member lists.
 */
export function notifyProfileChanged(env: Env, userId: string) {
  notifyUsers(env, [userId], { type: "profile-changed" });
  defer(async () => {
    const { results } = await env.DB.prepare(
      `select distinct b."userId" from "roomMember" a join "roomMember" b on b."roomId" = a."roomId"
       where a."userId" = ?`,
    )
      .bind(userId)
      .all<{ userId: string }>();
    await publishToUsers(
      env,
      results.map((row) => row.userId),
      { type: "room-changed" },
    );
  }, "Profile notification");
}

/** Sends a room event to every member's channel; room views pick it out by roomId. */
export function broadcastToRoom(env: Env, roomId: string, event: ServerEvent) {
  notifyMembers(env, roomId, { type: "room", roomId, event });
}
