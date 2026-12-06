-- Emoji reactions, WhatsApp style: one per person per message, picked from a
-- fixed set (shared/messages.ts). Changing it replaces the row.
create table "messageReaction" (
  "messageId" text not null references "message" ("id") on delete cascade,
  "userId" text not null references "user" ("id") on delete cascade,
  "emoji" text not null,
  "createdAt" text not null,
  primary key ("messageId", "userId")
) without rowid;

create index "messageReaction_userId_idx" on "messageReaction" ("userId");
