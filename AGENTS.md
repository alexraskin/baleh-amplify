# AGENTS.md

Notes for anyone (human or agent) changing Baleh.

## Stack

AWS Amplify Gen 3: a static React SPA plus a Node.js API (`/api/*`, on Lambda via
`@aws-amplifygen3/adapter-nodejs`), with Amplify's managed Postgres backend and its sign-in.
Around it, all in Terraform: an S3 media bucket, Amazon Bedrock (translation), Amazon Transcribe
(voice), AWS AppSync Events (live updates) with a Lambda authorizer, and an EventBridge schedule
that calls the API's sweep route. Live at https://baleh-u2uj8a.amplify.app.

It runs in its own AWS account, `baleh` (509144673443), a member of the organization managed in
`~/coding/infrastructure` (`00-global/organization.tf`), reached through IAM Identity Center:
`mise.toml` sets `AWS_PROFILE=baleh` (the profile is in nix-config); `aws sso login` first.

## Commands

- `mise install` once (pins Node, the AWS CLI with `aws amplifygen3`, Terraform tools); then `npm ci`.
- `mise run check` (typecheck + oxlint + oxfmt check) and `mise run test` must pass.
- `mise run test:integration`: the API in-process against the running local stack (`mise run dev`),
  in its own `baleh_test` schema rebuilt from `migrations/` each run; your local data is untouched.
  Test accounts go through the local auth admin API (`test/integration/local-backend.ts`); JWTs
  are minted by the harness, AppSync is a fake that records every publish
  (`test/integration/harness.ts`).
- `mise run format` to fix formatting.
- `mise run demo:seed -- [production|preview|local] [--reset]`: the sample conversation for the
  showcase and visitor demos (`scripts/seed-showcase.ts`; local needs `SWEEP_SECRET` in `.env.local`).
- `mise run dev`: `aws amplifygen3 local run`, i.e. the local backend in Docker (Postgres, auth,
  Mailpit) plus `npm run dev` (API server on :8787, Vite on :3000 proxying `/api`).
  Local users: `aws amplifygen3 local backend user create --email <e> --email-verified`.
- `mise run db:migration "<description>"`, then write the SQL, then `mise run db:migrate`.
- `mise run tf:init|tf:plan|tf:apply` (Terraform in `infrastructure/terraform/`, `TF_ENV=prod`).
  State is in the account's own bucket, `baleh-tfstate-509144673443`, which
  `infrastructure/terraform/bootstrap/` creates (applied by hand; its state is in that bucket too).
- Deploys: a push to `main` (when the repo is connected), `mise run deploy:preview` (alias
  `deploy`) or `mise run deploy:prod` (asks to confirm). Production deploys only with the
  owner's go-ahead.

## Layout

- `src/` React SPA (`features/<domain>/`, `components/ui/` primitives, `locales/`).
  `src/lib/auth-client.ts` wraps the Gen 3 auth client; `src/lib/live.ts` is the AppSync socket.
- `server/` the API: `index.ts` router, `main.ts` Node entry, `routes/`, `platform/` (Postgres,
  S3, AppSync publish, request-scoped background work, env), `translation.ts` (Bedrock),
  `transcription.ts` (Transcribe), `presence.ts`, `sweep.ts`.
- `shared/` Zod schemas, languages, media rules, live-event protocol (`shared/messages.ts`).
- `migrations/` Postgres SQL, `<timestamp>_<name>.sql`, applied by `deploy` and `local run`.
- `infrastructure/terraform/` everything AWS, Amplify app included (`awscc` provider).
  `modules/app` also owns the account-wide `AmplifyGen3ServiceRole`.

## Invariants (don't break these)

- The user id always comes from the verified JWT (`server/session.ts`), never the request.
  Unknown body fields are rejected; every body is Zod-validated.
- Auth: Bearer JWT from the Gen 3 backend, verified against `<backend>/auth/jwks`. The API also
  keeps it in an HttpOnly media cookie, accepted **only on GET/HEAD** (images, audio).
- Writes need `application/json` and a trusted `Origin` (`server/origins.ts`).
- Every authenticated write calls `assertWithinRateLimit` (Postgres counter): bucket `"costly"`
  (messages, reactions, uploads, rooms, invitations) or `"other"` (everything else).
- Room routes check membership in Postgres (`server/rooms.ts`). Non-members get **404** (same as
  a missing room); members hitting owner routes get 403. Server code connects as the table owner
  (db-js), so RLS doesn't filter it: tables have RLS on and no grants, so the Data API can't
  reach them, and all checks live in route code.
- Lambda freezes once the response is sent: work that must finish goes through `defer()`
  (`server/platform/background.ts`), which the handler awaits before responding. Nothing runs on
  a timer except the EventBridge sweep (`POST /api/internal/sweep`, shared secret).
- Messages are saved, then broadcast, then translated in the same request (bounded); pending
  translation rows are an outbox the sweep finishes. `(messageId, targetLanguage)` is unique and
  finished rows are never overwritten; workers lease rows (`leaseUntil`).
- Sends carry a `clientId`; same-`clientId` retries are no-ops.
- Message and translation text is stored only as AES-GCM ciphertext in `sealedText`
  (`server/sealed.ts`, key `MESSAGE_KEY`, AAD = the row it belongs to). No SQL on message text:
  decrypt in code. Missing key fails closed.
- Live events go to `/users/<id>` channels only; the authorizer lets a socket subscribe to its
  own channel. Events never carry more than a member could fetch; membership is checked at publish.
- Media is never public. Uploads are presigned S3 PUTs + HMAC token, verified (size, type, magic
  bytes) before recording, then re-encoded with `sharp` (no EXIF); only the re-encoded copy is
  served. S3 objects are **not** removed by database cascades; delete in code.
- Outbound fetches (link previews) go through the public-address-only agent: no private,
  loopback or link-local targets (Lambda has local endpoints).
- Push never includes message text. Only 404/410 delete a subscription.
- Logs never contain email addresses, links, tokens, push endpoints or keys.
- Sign-up is off (`backend.auth.emailAndPassword.disableSignUp`); accounts are created in the
  Amplify console or with `aws amplifygen3 backend user create`. No app email yet.
- Demo accounts (`server/demo.ts`, table `demoAccount`), both off unless their flag is set
  (Terraform `showcase_enabled` / `demo_enabled` → `SHOWCASE_ENABLED` / `DEMO_ENABLED`):
  the shared **showcase** reads the sample conversation and is read-only; a **visitor** gets a
  throwaway account with its own copy, signed out after an hour and deleted by the next sweep. Their writes are an
  allowlist in `server/index.ts` (`demoWrites`): a new write route is refused to them unless
  added there. Visitors share one daily ceiling (`demoUsage`, `chargeDailyBudget`). Seed the
  sample once per environment: `mise run demo:seed` (Polly records the voice lines).

## Database

- Tables in `public`; `amplify` and `auth` are the platform's. Singular table names, camelCase
  columns, text ids, ISO 8601 text timestamps (`private.iso_now()`), 0/1 integer flags.
- SQL is written with `?1`/`?` placeholders (rewritten to `$n`); cast parameters whose type
  Postgres can't infer (`?3::int`, `?2::text is null`). Qualify columns in `on conflict ... do
  update ... where` (`"table"."col"`).
- Never edit an applied migration; add one. `deploy` applies migrations before the new code
  serves, so keep them additive. Every table: `enable row level security`, no grants.

## Code conventions

- Imports: `@/` for `src/`, `@shared/` for `shared/` (relative paths in `server/`); `import type`.
- Named exports only. Files `kebab-case.tsx`, one main PascalCase component each.
- Tailwind with tokens from `src/styles/index.css`. No hard-coded hex in components. `cn()`.
- RTL (Persian, Arabic): logical utilities only (`ms-`, `pe-`, `start-`, `text-start`). Mirror
  directional icons with `rtl:-scale-x-100`. `<bdi>` for user text in rows; inputs `dir="auto"`,
  emails `dir="ltr"`.
- No user-facing English in components: keys in `src/locales/en.ts` (TS forces the others).
- Icon-only buttons use `IconButton` (requires `label`). Touch targets ≥ 44px.
- Server state via TanStack Query + `apiFetch`. TS is `strict` + `noUncheckedIndexedAccess`.

## Config

Terraform sets every environment variable on both Amplify environments (`modules/app`):
`APP_URL`, `REALTIME_*`, `SIGNING_SECRET`, `MESSAGE_KEY` (per environment; back it up outside
AWS: `terraform output -raw message_key_production`), `SWEEP_SECRET`, optional `VAPID_*` (from
SSM). Integrations inject `BUCKET_NAME`/`BUCKET_REGION` (S3) and `BEDROCK_REGION`/
`BEDROCK_MODEL_ID` (Bedrock). Amplify injects `AMPLIFY_BACKEND_URL`, `AMPLIFY_BACKEND_PUBLISHABLE_KEY`
and the database connection. Local dev reads `.env.local` (`MESSAGE_KEY`, gitignored).

## Renaming

"Baleh" is a working name. It lives in `src/config/brand.ts`, `src/locales/*.ts`
(`brand.tagline`), `index.html`, `amplify.jsonc`, `package.json`, `public/icons/favicon.svg`,
`src/components/brand/logo.tsx`, and `app_name` in `infrastructure/terraform/envs/*.tfvars`.
