-- Demo accounts (server/demo.ts). "showcase": the one shared account that opens the sample
-- conversation, read-only. "persona": the sample's other speakers, never signed in to.
-- "visitor": a throwaway account per "Try the demo" click, deleted at "expiresAt".
create table "demoAccount" (
  "userId" text primary key references "user" ("id") on delete cascade,
  "kind" text not null check ("kind" in ('showcase', 'persona', 'visitor')),
  "expiresAt" text,
  "createdAt" text not null default private.iso_now()
);
create index "demoAccount_expiresAt_idx" on "demoAccount" ("expiresAt") where "kind" = 'visitor';

-- Totals across every visitor account per UTC day: the ceiling on what the demo can spend.
create table "demoUsage" (
  "day" text primary key,
  "accounts" integer not null default 0,
  "characters" integer not null default 0,
  "messages" integer not null default 0
);

alter table "demoAccount" enable row level security;
revoke all on "demoAccount" from anon, authenticated;
alter table "demoUsage" enable row level security;
revoke all on "demoUsage" from anon, authenticated;
