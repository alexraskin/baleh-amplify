# AGENTS.md

Notes for anyone (human or agent) changing Baleh: a chat app that translates messages between
languages. AWS Amplify Gen 3 (React SPA + Node.js API on Lambda + managed Postgres and sign-in),
with the rest of AWS in Terraform. Live at https://baleh-u2uj8a.amplify.app.

## Commands

- `mise install` once, then `npm ci`. AWS calls need `aws sso login` first (`AWS_PROFILE=baleh`).
- `mise run check` (typecheck + oxlint + oxfmt check) and `mise run test` must pass;
  `mise run format` fixes formatting.
- `mise run dev`: local backend in Docker plus API (:8787) and Vite (:3000).
- `mise run test:integration`: needs `mise run dev` running.
- `mise run db:migration "<description>"`, write the SQL, then `mise run db:migrate`.
- `mise run tf:plan|tf:apply` for anything AWS outside Amplify.

## Deploys

`mise run deploy:preview` (alias `deploy`) is fine. Production needs the owner's go-ahead, and that
covers **both** `mise run deploy:prod` **and pushing to `main`** (`main` is the production branch).

## Rules that apply to every change

- The user id comes from the verified JWT (`server/session.ts`), never the request.
- Every body is Zod-validated; unknown fields rejected. Every authenticated write calls
  `assertWithinRateLimit`. A new write route is refused to demo accounts unless added to
  `demoWrites` in `server/index.ts`.
- Work that must finish after a request goes through `defer()`; Lambda freezes after responding.
- Message text is only ever stored encrypted (`server/sealed.ts`); no SQL on it.
- Never edit an applied migration; add one, and keep it additive.
- No user-facing English in components: keys go in `src/locales/en.ts`.
- Logs never contain email addresses, links, tokens, push endpoints or keys.

## Detailed guides

Read the one that matches the area you're touching:

- [Architecture](docs/agents/architecture.md): stack, layout, request lifecycle, messages and
  translation, live events, renaming.
- [Security](docs/agents/security.md): auth, writes, rooms, encryption, media, outbound fetches,
  push, demo accounts. Read before changing anything in `server/`.
- [Database](docs/agents/database.md): table and SQL conventions, migrations, RLS.
- [Code style](docs/agents/code-style.md): imports, exports, Tailwind, RTL, i18n, UI primitives.
- [Testing](docs/agents/testing.md): unit and integration tests, local accounts.
- [Operations](docs/agents/operations.md): AWS account, Terraform, deploys, environment
  variables, demo seeding.
