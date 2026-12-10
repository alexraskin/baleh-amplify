# Testing

## Required before finishing

- `mise run check` (typecheck + oxlint + oxfmt check) and `mise run test` must pass.

## Integration tests

- `mise run test:integration` runs the API in-process against the running local stack
  (`mise run dev`).
- It uses its own `baleh_test` schema, rebuilt from `migrations/` each run; local data is
  untouched.
- Test accounts go through the local auth admin API (`test/integration/local-backend.ts`).
- JWTs are minted by the harness, and AppSync is a fake that records every publish
  (`test/integration/harness.ts`).

## Local accounts for manual testing

- `aws amplifygen3 local backend user create --email <e> --email-verified` (sign-up is off).
- `mise run demo:seed -- local` seeds the sample conversation locally (needs `SWEEP_SECRET` in
  `.env.local`).
