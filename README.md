<div align="center">

<img src=".github/assets/logo.png" alt="Baleh logo" width="112" height="112" />

# Baleh

**Chat with anyone, in any language.**

A private group chat where everyone writes in their own language and reads in theirs.
Messages are translated as they arrive, with Amazon Bedrock, on AWS Amplify Gen 3.

[**baleh-u2uj8a.amplify.app**](https://baleh-u2uj8a.amplify.app)

<sub>Made for the **AWS Amplify your Ideas Competition** · #AWSAmplifyCompetition</sub>

<br />

<a href="https://www.youtube.com/watch?v=2ED2G8ubTnY"><img src="./.github/assets/cover.png" alt="Demo video: Romina writes Persian, Alex reads English" width="720" /></a>

<sub><a href="https://www.youtube.com/watch?v=2ED2G8ubTnY">▶ Watch the demo (1:44)</a></sub>

<br />

<img src=".github/assets/aws-icons/Arch_AWS-Amplify_48.svg" alt="AWS Amplify" width="56" height="56" title="AWS Amplify Gen 3" />

**Built on AWS Amplify Gen 3**

![Amplify Gen 3](https://img.shields.io/badge/AWS%20Amplify-Gen%203-FF9900?style=flat-square)
![Amazon Bedrock](https://img.shields.io/badge/Amazon%20Bedrock-Claude%20Haiku-01A88D?style=flat-square)
![AppSync Events](https://img.shields.io/badge/AWS%20AppSync-Events-E7157B?style=flat-square)
![PostgreSQL](https://img.shields.io/badge/Postgres-17-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Terraform](https://img.shields.io/badge/Terraform-everything-844FBA?style=flat-square&logo=terraform&logoColor=white)
![License](https://img.shields.io/badge/license-AGPL--3.0-lightgrey?style=flat-square)

</div>

---

## Why Baleh

_Baleh_ (بله) is Persian for "yes".

People who matter to each other don't always share a language: families spread across
countries, friends who met abroad, neighbors who moved from elsewhere, volunteers and the
newcomers they help, teams split across offices. Someone writes in Persian, someone answers in
English or German, someone reads best in Turkish. The chat turns into screenshots pasted into
a translator, or into people who quietly stop joining in.

In Baleh everyone writes in their own language. Each member sees every message in the
language they picked, with the original one tap away. Nobody has to translate, and nobody is
left out.

## Features

- **Live translation** between English, Persian, Arabic, German, Turkish and Spanish, written
  for casual conversation with its tone, emoji and slang. Links pass through untouched.
- **Voice messages** up to 60 seconds, transcribed and then translated like text. The
  original recording stays playable.
- **Rooms and invitations**: owners, admins and members; invitations bound to an email address.
- **Real-time**: new messages, translations, reactions, read receipts, typing and presence,
  all live.
- **Replies, reactions, read receipts** with per-person "message info", plus in-room search.
- **Photos**, checked and re-encoded on upload so location and camera data never leave your
  phone's file.
- **Right-to-left** first: Persian and Arabic interfaces, mixed-direction text, light and dark
  themes, installable as an app.
- **Private by design**: message text is encrypted at rest, media is never public, and
  sign-in supports two-step verification.

## Architecture

<p align="center">
  <img src=".github/assets/aws-icons/Arch_AWS-Amplify_48.svg" alt="AWS Amplify" width="48" height="48" title="AWS Amplify Gen 3: hosting, API compute, sign-in" />
  &nbsp;
  <img src=".github/assets/aws-icons/Arch_Amazon-Aurora_48.svg" alt="Amazon Aurora" width="48" height="48" title="Amplify Gen 3 managed Postgres (Aurora PostgreSQL)" />
  &nbsp;
  <img src=".github/assets/aws-icons/Arch_Amazon-Bedrock_48.svg" alt="Amazon Bedrock" width="48" height="48" title="Amazon Bedrock: translation" />
  &nbsp;
  <img src=".github/assets/aws-icons/Arch_Amazon-Transcribe_48.svg" alt="Amazon Transcribe" width="48" height="48" title="Amazon Transcribe: voice messages" />
  &nbsp;
  <img src=".github/assets/aws-icons/Arch_AWS-AppSync_48.svg" alt="AWS AppSync" width="48" height="48" title="AWS AppSync Events: live updates" />
  &nbsp;
  <img src=".github/assets/aws-icons/Arch_AWS-Lambda_48.svg" alt="AWS Lambda" width="48" height="48" title="AWS Lambda: AppSync authorizer" />
  &nbsp;
  <img src=".github/assets/aws-icons/Arch_Amazon-Simple-Storage-Service_48.svg" alt="Amazon S3" width="48" height="48" title="Amazon S3: private media" />
  &nbsp;
  <img src=".github/assets/aws-icons/Arch_Amazon-EventBridge_48.svg" alt="Amazon EventBridge" width="48" height="48" title="Amazon EventBridge: scheduled maintenance" />
  &nbsp;
  <img src=".github/assets/aws-icons/Arch_AWS-WAF_48.svg" alt="AWS WAF" width="48" height="48" title="AWS WAF: Amplify's managed firewall" />
</p>

```mermaid
flowchart LR
  browser["Browser<br/>React SPA"]

  subgraph amplify["AWS Amplify Gen 3"]
    direction TB
    static["Static site + CDN<br/>(managed firewall)"]
    api["Node.js API<br/>/api/* on Lambda"]
    auth["Sign-in<br/>JWT + JWKS, 2-step"]
    db[("Managed Postgres<br/>per environment")]
  end

  bedrock["Amazon Bedrock<br/>Claude Haiku"]
  transcribe["Amazon Transcribe"]
  s3[("Amazon S3<br/>private media")]
  appsync["AWS AppSync Events<br/>/users/&lt;id&gt; channels"]
  authorizer["Lambda authorizer"]
  scheduler["Amazon EventBridge<br/>every 5 min"]

  browser -- "pages" --> static
  browser -- "sign in" --> auth
  browser -- "REST + Bearer JWT" --> api
  browser -- "presigned PUT" --> s3
  browser <-- "WebSocket" --> appsync
  appsync -. "authorize" .-> authorizer

  api --> db
  api -- "verify JWT" --> auth
  api -- "translate" --> bedrock
  api -- "transcribe" --> transcribe
  api -- "verify + re-encode" --> s3
  api -- "publish (IAM)" --> appsync
  scheduler -- "POST /api/internal/sweep" --> api
```

**How a message travels.** The API saves the message (sealed with AES-GCM) together with one
pending translation row per language the room needs, in a single transaction. It publishes
the original to every member's AppSync channel, then asks Bedrock for the translations and
publishes each one as it lands. Anything that doesn't finish in that request stays pending,
and an EventBridge schedule calls the API every five minutes to complete it.

### What Amplify Gen 3 does here

|                  |                                                                                                                                                                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hosting**      | The Vite build is served statically; `/api/*` runs on Amplify's Node.js compute via `@aws-amplifygen3/adapter-nodejs`.                                                                                                             |
| **Database**     | Managed Postgres per environment and per branch, with migrations in `migrations/` applied on every deploy. Row-level security is on for every table; only server code, connected through `@aws-amplifygen3/db-js`, can reach them. |
| **Sign-in**      | Amplify's managed auth with two-step verification (TOTP and backup codes). The API verifies the user's JWT against the backend's JWKS, with no extra round trip. Sign-up is invite-only.                                           |
| **Integrations** | An S3 integration per environment and a Bedrock integration inject `BUCKET_*` and `BEDROCK_*` into the runtime, scoped by the environment's IAM role.                                                                              |
| **Environments** | `preview` and `production` each get their own database, bucket, live-update API, secrets and grants, so a preview build can never touch production data.                                                                           |
| **Local stack**  | `aws amplifygen3 local run` runs Postgres, auth and a mail catcher in Docker, next to the API and Vite.                                                                                                                            |

### AWS services

| Service            | Role                                                               |
| ------------------ | ------------------------------------------------------------------ |
| AWS Amplify Gen 3  | Hosting, API compute, managed Postgres, sign-in, managed firewall  |
| Amazon Bedrock     | Translation (Claude Haiku via a cross-Region inference profile)    |
| Amazon Transcribe  | Voice message transcription with automatic language detection      |
| AWS AppSync Events | Real-time WebSocket channels, one per user                         |
| AWS Lambda         | AppSync authorizer: a socket may subscribe only to its own channel |
| Amazon S3          | Private media, one bucket per environment; presigned uploads       |
| Amazon EventBridge | Scheduled maintenance (outbox sweep, orphaned uploads)             |
| AWS IAM            | One least-privilege role per Amplify environment                   |

## Security and privacy

- **Encrypted text.** Messages and translations are stored only as AES-256-GCM ciphertext, each
  bound to the row it belongs to. Database exports and backups contain no conversations.
- **Server-side authorization everywhere.** The user id comes from the verified token, never the
  request. Room membership is checked on every call; non-members get the same 404 as a missing
  room. Every request body is validated with Zod, and unknown fields are rejected.
- **Least privilege.** Each Amplify environment runs with its own IAM role, scoped to its own
  bucket, AppSync API and Transcribe jobs. Terraform checks that preview and production share
  nothing.
- **Media.** Uploads go straight to S3 under server-chosen keys, then are verified (size, type,
  magic bytes) and re-encoded before anyone can see them. Files are served only to room members,
  never cached after sign-out.
- **Live events.** The authorizer allows a socket onto its own channel only, and membership is
  checked whenever something is published.
- **Outbound fetches.** Link previews refuse private, loopback and link-local addresses at the
  moment of connection, so a hostile link can't reach anything internal.
- **Limits.** Per-user rate limits on writes and a daily translation budget.

## Run it locally

Requirements: [mise](https://mise.jdx.dev) and Docker.

```sh
mise install          # Node, the AWS CLI with `aws amplifygen3`, Terraform tools
npm ci
printf 'MESSAGE_KEY=%s\n' "$(node -e 'console.log(require("crypto").randomBytes(32).toString("base64"))')" > .env.local
mise run dev          # local Amplify backend in Docker + API on :8787 + Vite on :3000
```

Create a user for the local stack:

```sh
aws amplifygen3 local backend user create --email you@example.com --email-verified
```

Locally there is no AppSync socket, so the app refreshes every few seconds instead.
Translations run when `BEDROCK_REGION` and `TRANSLATION_MODEL_ID` are set in `.env.local`
and you have AWS credentials.

| Command                              |                                     |
| ------------------------------------ | ----------------------------------- |
| `mise run check`                     | Typecheck, lint, format check       |
| `mise run test`                      | Tests                               |
| `mise run db:migration "add things"` | New migration file                  |
| `mise run db:migrate`                | Apply migrations to the local stack |

## Deploy

All infrastructure, including the Amplify app itself (via the `awscc` provider), is Terraform in
[`infrastructure/terraform`](infrastructure/terraform):

```sh
mise run tf:init
mise run tf:plan
mise run tf:apply
```

Then deploy the code:

```sh
aws amplifygen3 deploy                  # preview
aws amplifygen3 deploy -e production    # https://baleh-u2uj8a.amplify.app
```

Create accounts in the Amplify console or with
`aws amplifygen3 backend user create --env production --email … --email-verified`.

## What it costs to run

The app runs on the Amplify Gen 3 free (Basic) plan: hosting, API compute, the managed
Postgres backends and sign-in. Everything else is pay-per-use, and idle costs next to nothing:

| Service            | What drives cost                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------- |
| Amazon Bedrock     | Tokens per translated message, times the languages a room needs. Each user has a daily character budget. |
| Amazon Transcribe  | Seconds of voice audio (60 s maximum per message).                                                       |
| AWS AppSync Events | Connection minutes and published events.                                                                 |
| Amazon S3          | Stored photos and voice notes, plus requests.                                                            |
| AWS Lambda         | One short authorizer call per socket connect and subscribe.                                              |
| Amazon EventBridge | One scheduled call every five minutes.                                                                   |

## Gaps and what changes at scale

Baleh is built for small groups on the cheapest setup that works. Here is what it leaves out,
and what a larger deployment would do differently.

**Compute**

- **The API runs on Lambda.** That keeps idle cost at zero, but every request pays for a cold
  start, a 60-second limit, and a process that freezes after it responds (hence `defer()` and the
  sweep). At scale the API would run as long-lived containers on Amazon ECS (Fargate) or EKS
  behind an Application Load Balancer, with background work moved to a queue and workers.
- **Background work is an outbox polled every five minutes.** Translations that miss the request
  and every voice transcription wait for the next EventBridge sweep. A larger deployment would
  put jobs on Amazon SQS with dedicated workers, and react to Transcribe completion through
  EventBridge instead of polling.

**Data**

- **Postgres does everything.** Rate limits, presence heartbeats and typing indicators are rows
  in the same database as messages. At scale those belong in a cache (ElastiCache / Valkey), and
  the database would sit behind RDS Proxy, since each Lambda instance opens its own small pool.
- **Search scans and decrypts.** Message text is encrypted, so search decrypts a bounded number
  of recent rows in code. It can't search a room's full history. A real search index would need
  its own encryption and access design.
- **One key, no rotation.** All message text is sealed with a single `MESSAGE_KEY` per
  environment, held in environment variables. A larger deployment would use AWS KMS (envelope
  encryption, per-room or per-tenant data keys) with key versioning and rotation.
- **Not end-to-end encrypted.** The server decrypts text to translate it, so the operator can
  read conversations. That's inherent to server-side translation.

**Operations**

- **Little observability.** Logs go to CloudWatch, but there are no dashboards, alarms, traces
  or error tracking. Production would add metrics and alarms on errors, latency, translation
  backlog and Bedrock throttling, plus tracing (X-Ray / OpenTelemetry).
- **One Region.** Everything runs in a single AWS Region, with no cross-Region failover or
  tested restore of the database and media bucket.
- **No CI.** Checks and tests run locally with mise; nothing gates a deploy, and the
  integration tests need the local Docker stack.

**Product**

- **No self-service accounts.** Sign-up is off and there is no app email yet: accounts are
  created by hand and invitations aren't sent by email.
- **Six languages**, fixed in code. Bedrock quotas and the per-user daily budget cap how much a
  busy room can translate.
- **Moderation is basic.** A Bedrock guardrail filters what gets translated, owners can remove
  members, and admins see usage and an audit log, but members can't report messages or people.
- **Web only.** It installs as a PWA with web push; there are no native apps.

## Built with

- **AWS Amplify Gen 3**: the `aws amplifygen3` CLI, its local stack, the Node.js adapter, the
  managed Postgres backend and auth.
- **The Amplify skill from the AWS Agent Toolkit**, used with an AI coding agent throughout the
  build.

  <img src=".github/assets/skill.png" alt="Claude Code loading the aws-amplify skill and reporting the production deployment's status" width="720" />

- React 19, React Router, TanStack Query, Tailwind CSS, Zod, `sharp`, `jose`, the AI SDK with
  the Amazon Bedrock provider.
- Terraform with the `aws` and `awscc` providers, and mise for tools and tasks.

## Project layout

```
src/                     React SPA (features/, components/, locales/)
server/                  The API: router, routes, Postgres, S3, AppSync, Bedrock, Transcribe
shared/                  Schemas and protocol shared by browser and server
migrations/              Postgres migrations, applied by Amplify on deploy
infrastructure/terraform Everything on AWS, Amplify app included
.github/assets/           README images: logo, cover, skill screenshot, AWS Architecture Icons
```

## License

[AGPL-3.0](LICENSE). The AWS service icons in `.github/assets/aws-icons/` are from
[AWS Architecture Icons](https://aws.amazon.com/architecture/icons/) and are used under AWS's
terms for architecture diagrams. AWS, Amplify and the other service names are trademarks of
Amazon.com, Inc. or its affiliates; Baleh is not affiliated with or endorsed by AWS.
