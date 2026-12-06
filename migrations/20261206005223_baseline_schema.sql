-- Baseline: the D1 schema (legacy/d1-migrations 0002-0020) ported to Postgres.
--
-- Conventions kept from D1 so route SQL ports unchanged: singular table names, camelCase
-- columns, text ids, timestamps as fixed-width ISO 8601 UTC text (cursors compare them as
-- strings), booleans as 0/1 integers.
--
-- Access: only the app's server code reads and writes these tables, through db-js as the
-- owner role, and checks membership itself (server/rooms.ts). The Data API must not reach
-- them, so every table has RLS on, no policies and no grants to anon or authenticated.
--
-- Deletion policy:
--   * Deleting a room removes everything that belongs to it.
--   * Deleting a user never deletes messages others have seen: authorship is nulled
--     (shown as a former member) so conversation history survives.

create schema private;

create function private.iso_now() returns text
  language sql stable
  as $$ select to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') $$;

-- App profile for each sign-in user. Identity (password, sessions, 2FA) lives in auth."user";
-- the server creates this row on a user's first request and keeps email in step with it.
create table "user" (
  "id" text not null primary key references auth."user" ("id") on delete cascade,
  "name" text not null,
  "email" text not null unique check ("email" = lower("email")),
  "displayName" text not null,
  "preferredLanguage" text not null default 'en',
  "avatarUrl" text,
  "avatarKey" text,
  "createdAt" text not null default private.iso_now(),
  "updatedAt" text not null default private.iso_now()
);

create table "room" (
  "id" text not null primary key,
  "name" text not null check (length("name") between 1 and 80),
  "createdBy" text references "user" ("id") on delete set null,
  "avatarVersion" text,
  "createdAt" text not null default private.iso_now(),
  "updatedAt" text not null default private.iso_now()
);
create index "room_createdBy_idx" on "room" ("createdBy");

create table "roomMember" (
  "roomId" text not null references "room" ("id") on delete cascade,
  "userId" text not null references "user" ("id") on delete cascade,
  "role" text not null default 'member' check ("role" in ('owner', 'admin', 'member')),
  "joinedAt" text not null default private.iso_now(),
  -- Receipt watermarks: message cursors, `createdAt || ' ' || id`.
  "deliveredThrough" text,
  "readThrough" text,
  primary key ("roomId", "userId")
);
create index "roomMember_userId_idx" on "roomMember" ("userId");

create table "invitation" (
  "id" text not null primary key,
  "roomId" text not null references "room" ("id") on delete cascade,
  "invitedBy" text references "user" ("id") on delete set null,
  "email" text not null check ("email" = lower("email")),
  -- Only a hash of the token is stored; the raw token lives in the invite link.
  "tokenHash" text not null unique,
  "expiresAt" text not null,
  "acceptedAt" text,
  "createdAt" text not null default private.iso_now()
);
create index "invitation_roomId_idx" on "invitation" ("roomId");
create index "invitation_email_idx" on "invitation" ("email");
create index "invitation_invitedBy_idx" on "invitation" ("invitedBy");
create unique index "invitation_pending_roomId_email_idx"
  on "invitation" ("roomId", "email") where "acceptedAt" is null;

create table "message" (
  "id" text not null primary key,
  "roomId" text not null references "room" ("id") on delete cascade,
  "senderId" text references "user" ("id") on delete set null,
  -- Always '' for new rows: text is stored sealed (server/sealed.ts).
  "originalText" text not null default '',
  "sealedText" text,
  "originalLanguage" text not null,
  "clientId" text,
  "replyToId" text references "message" ("id") on delete set null,
  "deletedAt" text,
  "deletedBy" text references "user" ("id") on delete set null,
  "createdAt" text not null default private.iso_now(),
  "updatedAt" text not null default private.iso_now()
);
create index "message_roomId_createdAt_idx" on "message" ("roomId", "createdAt", "id");
create index "message_senderId_idx" on "message" ("senderId");
create unique index "message_senderId_clientId_idx"
  on "message" ("senderId", "clientId") where "clientId" is not null;
create index "message_replyToId_idx" on "message" ("replyToId") where "replyToId" is not null;
create index "message_deletedBy_idx" on "message" ("deletedBy") where "deletedBy" is not null;

-- One row per message and target language, created 'pending' with the message. Pending rows
-- are a transactional outbox: readers and the scheduled sweep translate them.
create table "messageTranslation" (
  "id" text not null primary key,
  "messageId" text not null references "message" ("id") on delete cascade,
  "targetLanguage" text not null,
  "status" text not null default 'pending' check ("status" in ('pending', 'done', 'failed')),
  "translatedText" text,
  "sealedText" text,
  "provider" text,
  "model" text,
  -- Claimed by a translator until this time, so concurrent readers don't translate twice.
  "leaseUntil" text,
  "createdAt" text not null default private.iso_now(),
  "updatedAt" text not null default private.iso_now(),
  unique ("messageId", "targetLanguage")
);
create index "messageTranslation_pending_idx"
  on "messageTranslation" ("updatedAt") where "status" = 'pending';

create table "messageReceipt" (
  "messageId" text not null references "message" ("id") on delete cascade,
  "userId" text not null references "user" ("id") on delete cascade,
  "deliveredAt" text not null,
  "readAt" text,
  primary key ("messageId", "userId")
);
create index "messageReceipt_userId_idx" on "messageReceipt" ("userId");

create table "messageReaction" (
  "messageId" text not null references "message" ("id") on delete cascade,
  "userId" text not null references "user" ("id") on delete cascade,
  "emoji" text not null,
  "createdAt" text not null,
  primary key ("messageId", "userId")
);
create index "messageReaction_userId_idx" on "messageReaction" ("userId");

create table "messageTranscription" (
  "messageId" text primary key references "message" ("id") on delete cascade,
  "objectKey" text not null unique,
  "status" text not null default 'pending' check ("status" in ('pending', 'done', 'failed')),
  "leaseId" text,
  "leaseUntil" text,
  "createdAt" text not null,
  "updatedAt" text not null
);
create index "messageTranscription_pending" on "messageTranscription" ("status", "updatedAt");

create table "attachment" (
  "id" text not null primary key,
  "messageId" text not null references "message" ("id") on delete cascade,
  "roomId" text not null references "room" ("id") on delete cascade,
  "uploadedBy" text references "user" ("id") on delete set null,
  -- S3 key. Objects are not removed by cascades; clean them up in application code.
  "objectKey" text not null unique,
  "contentType" text not null,
  "fileSize" integer not null check ("fileSize" >= 0),
  "width" integer check ("width" > 0),
  "height" integer check ("height" > 0),
  "createdAt" text not null default private.iso_now()
);
create index "attachment_messageId_idx" on "attachment" ("messageId");
create index "attachment_roomId_idx" on "attachment" ("roomId");
create index "attachment_uploadedBy_idx" on "attachment" ("uploadedBy");

create table "notification" (
  "id" text not null primary key,
  "userId" text not null references "user" ("id") on delete cascade,
  "type" text not null check ("type" in ('room-invitation', 'member-joined', 'removed-from-room')),
  "roomId" text references "room" ("id") on delete cascade,
  "actorId" text references "user" ("id") on delete set null,
  "invitationId" text references "invitation" ("id") on delete cascade,
  "readAt" text,
  "createdAt" text not null default private.iso_now()
);
create index "notification_userId_createdAt_idx" on "notification" ("userId", "createdAt");
create index "notification_roomId_idx" on "notification" ("roomId");
create index "notification_actorId_idx" on "notification" ("actorId");
create index "notification_invitationId_idx" on "notification" ("invitationId");
create index "notification_userId_unread_idx" on "notification" ("userId") where "readAt" is null;

-- Account emails already sent, keyed by job id (a hash), so a retried send isn't doubled.
create table "emailDelivery" (
  "id" text not null primary key,
  "sentAt" text not null default private.iso_now()
);

create table "pushSubscription" (
  "id" text not null primary key,
  "userId" text not null references "user" ("id") on delete cascade,
  "endpoint" text not null unique,
  "p256dh" text not null,
  "auth" text not null,
  "createdAt" text not null default private.iso_now(),
  "updatedAt" text not null default private.iso_now(),
  "lastUsedAt" text
);
create index "pushSubscription_userId_idx" on "pushSubscription" ("userId");

create table "notificationPreference" (
  "userId" text not null primary key references "user" ("id") on delete cascade,
  "messages" integer not null default 1 check ("messages" in (0, 1)),
  "invitations" integer not null default 1 check ("invitations" in (0, 1)),
  "roomActivity" integer not null default 1 check ("roomActivity" in (0, 1)),
  "updatedAt" text not null default private.iso_now()
);

create table "pushDelivery" (
  "id" text not null primary key,
  "sentAt" text not null default private.iso_now()
);
create index "pushDelivery_sentAt_idx" on "pushDelivery" ("sentAt");

create table "dailyUsage" (
  "userId" text not null references "user" ("id") on delete cascade,
  "day" text not null,
  "characters" integer not null default 0,
  "messages" integer not null default 0,
  primary key ("userId", "day")
);
create index "dailyUsage_day" on "dailyUsage" ("day", "characters" desc, "userId");

-- Fixed-window write limiter (replaces Workers rate-limit bindings): one row per key per minute.
create table "rateLimit" (
  "key" text not null,
  "window" text not null,
  "count" integer not null default 0,
  primary key ("key", "window")
);
create index "rateLimit_window_idx" on "rateLimit" ("window");

create table "adminAccount" (
  "userId" text primary key references "user" ("id") on delete cascade,
  "createdAt" text not null
);

create table "adminAudit" (
  "id" text primary key,
  "actorId" text references "user" ("id") on delete set null,
  "action" text not null check ("action" in ('usage.view')),
  "day" text not null,
  "createdAt" text not null
);
create index "adminAudit_createdAt" on "adminAudit" ("createdAt" desc, "id" desc);

do $$
declare t text;
begin
  foreach t in array array[
    'user', 'room', 'roomMember', 'invitation', 'message', 'messageTranslation',
    'messageReceipt', 'messageReaction', 'messageTranscription', 'attachment', 'notification',
    'emailDelivery', 'pushSubscription', 'notificationPreference', 'pushDelivery', 'dailyUsage',
    'rateLimit', 'adminAccount', 'adminAudit'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;
