-- Messages each user sent per UTC day (see DAILY_MESSAGE_LIMIT). Additive: old Workers ignore it.
alter table "dailyUsage" add column "messages" integer not null default 0;
