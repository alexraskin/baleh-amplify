-- Who has a room open, replacing the live socket list the room's server object kept.
-- Clients heartbeat while the room is on screen (POST /api/rooms/:roomId/events); a row
-- older than the heartbeat window means gone. Push notifications skip visible members.
create table "roomPresence" (
  "roomId" text not null references "room" ("id") on delete cascade,
  "userId" text not null references "user" ("id") on delete cascade,
  "visible" integer not null default 1 check ("visible" in (0, 1)),
  -- Last time a typing "true" was relayed, so typing events are throttled per user.
  "typingAt" text,
  "lastSeenAt" text not null default private.iso_now(),
  primary key ("roomId", "userId")
);
create index "roomPresence_userId_idx" on "roomPresence" ("userId");

alter table "roomPresence" enable row level security;
revoke all on "roomPresence" from anon, authenticated;
