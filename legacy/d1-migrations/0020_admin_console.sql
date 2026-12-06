-- Separate from Better Auth and room roles; no public API grants administrative access.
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
create index "dailyUsage_day" on "dailyUsage" ("day", "characters" desc, "userId");
