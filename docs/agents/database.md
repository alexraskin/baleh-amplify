# Database

Conventions for Postgres tables, SQL and migrations.

## Schema conventions

- Tables in `public`; the `amplify` and `auth` schemas are the platform's.
- Singular table names, camelCase columns, text ids, ISO 8601 text timestamps
  (`private.iso_now()`), 0/1 integer flags.
- Every table: `enable row level security`, no grants. The Data API can't reach the tables;
  server code connects as the table owner (db-js), so RLS doesn't filter it and all access checks
  live in route code.

## Writing SQL

- Use `?1`/`?` placeholders (rewritten to `$n`).
- Cast parameters whose type Postgres can't infer: `?3::int`, `?2::text is null`.
- Qualify columns in `on conflict ... do update ... where` (`"table"."col"`).
- Never filter or search on message text in SQL; it's ciphertext (see [security.md](security.md)).

## Migrations

- `mise run db:migration "<description>"`, then write the SQL, then `mise run db:migrate`.
- Files are `migrations/<timestamp>_<name>.sql`.
- Never edit an applied migration; add one.
- `deploy` applies migrations before the new code serves, so keep them additive.
