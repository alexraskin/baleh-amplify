# Architecture

How Baleh is put together and how a request flows through it.

## Stack

AWS Amplify Gen 3: a static React SPA plus a Node.js API (`/api/*`, on Lambda via
`@aws-amplifygen3/adapter-nodejs`), with Amplify's managed Postgres backend and its sign-in.
Around it, all in Terraform: an S3 media bucket, Amazon Bedrock (translation), Amazon Transcribe
(voice), AWS AppSync Events (live updates) with a Lambda authorizer, and an EventBridge schedule
that calls the API's sweep route.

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

## Request lifecycle

- Lambda freezes once the response is sent: work that must finish goes through `defer()`
  (`server/platform/background.ts`), which the handler awaits before responding.
- Nothing runs on a timer except the EventBridge sweep (`POST /api/internal/sweep`, shared
  secret `SWEEP_SECRET`).

## Messages and translation

- Messages are saved, then broadcast, then translated in the same request (bounded).
- Pending translation rows are an outbox the sweep finishes. `(messageId, targetLanguage)` is
  unique and finished rows are never overwritten; workers lease rows (`leaseUntil`).
- Sends carry a `clientId`; same-`clientId` retries are no-ops.

## Live events

- Events go to `/users/<id>` channels only; the AppSync authorizer lets a socket subscribe to its
  own channel.
- Events never carry more than a member could fetch; membership is checked at publish.

## Renaming

"Baleh" is a working name. It lives in `src/config/brand.ts`, `src/locales/*.ts`
(`brand.tagline`), `index.html`, `amplify.jsonc`, `package.json`, `public/icons/favicon.svg`,
`src/components/brand/logo.tsx`, and `app_name` in `infrastructure/terraform/envs/*.tfvars`.
