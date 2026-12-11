# Security

Invariants for the API in `server/`. Don't break these; check this list before adding or changing
a route.

## Identity and auth

- The user id always comes from the verified JWT (`server/session.ts`), never the request.
- Auth is a Bearer JWT from the Gen 3 backend, verified against `<backend>/auth/jwks`.
- The API also keeps the JWT in an HttpOnly media cookie, accepted **only on GET/HEAD**
  (images, audio).
- Sign-up is off (`backend.auth.emailAndPassword.disableSignUp`); accounts are created in the
  Amplify console or with `aws amplifygen3 backend user create`. No app email yet.

## Writes

- Unknown body fields are rejected; every body is Zod-validated.
- Writes need `application/json` and a trusted `Origin` (`server/origins.ts`).
- Every authenticated write calls `assertWithinRateLimit` (Postgres counter), bucket `"costly"`
  (messages, reactions, uploads, rooms, invitations) or `"other"` (everything else).

## Rooms

- Room routes check membership in Postgres (`server/rooms.ts`).
- Non-members get **404** (same as a missing room); members hitting owner routes get **403**.
- All access checks live in route code: the server connects as the table owner, so RLS doesn't
  filter it (see [database.md](database.md)).

## Message encryption

- Message and translation text is stored only as AES-GCM ciphertext in `sealedText`
  (`server/sealed.ts`, key `MESSAGE_KEY`, AAD = the row it belongs to).
- No SQL on message text: decrypt in code. A missing key fails closed.

## Media

- Media is never public. Uploads are presigned S3 PUTs + HMAC token, verified (size, type, magic
  bytes) before recording, then re-encoded with `sharp` (no EXIF); only the re-encoded copy is
  served.
- S3 objects are **not** removed by database cascades; delete them in code.

## Outbound requests, push and logs

- Outbound fetches (link previews) go through the public-address-only agent: no private,
  loopback or link-local targets (Lambda has local endpoints).
- Push never includes message text. Only a 404/410 response deletes a subscription.
- Logs never contain email addresses, links, tokens, push endpoints or keys.

## Demo accounts

`server/demo.ts`, table `demoAccount`. Both kinds are off unless their flag is set (Terraform
`showcase_enabled` / `demo_enabled` → `SHOWCASE_ENABLED` / `DEMO_ENABLED`).

- The shared **showcase** account reads the sample conversation and is read-only.
- A **visitor** gets a throwaway account with its own copy, signed out after an hour and deleted
  by the next sweep.
- Their writes are an allowlist in `server/index.ts` (`demoWrites`): a new write route is refused
  to them unless added there.
- Visitors share one daily ceiling (`demoUsage`, `chargeDailyBudget`).
- In a visitor's room a persona answers each text message the visitor sends
  (`server/demo-reply.ts`): one Bedrock call through the translation guardrail, then one
  translation into the visitor's language. Nothing is translated for personas.
