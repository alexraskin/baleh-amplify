# Operations

AWS account, local stack, Terraform, deploys and configuration.

## AWS account

Baleh runs in its own AWS account, `baleh` (509144673443), a member of the organization managed in
`~/coding/infrastructure` (`00-global/organization.tf`), reached through IAM Identity Center.
`mise.toml` sets `AWS_PROFILE=baleh` (the profile is in nix-config); run `aws sso login` first.

## Setup and local stack

- `mise install` once (pins Node, the AWS CLI with `aws amplifygen3`, Terraform tools); then
  `npm ci`.
- `mise run dev` is `aws amplifygen3 local run`: the local backend in Docker (Postgres, auth,
  Mailpit) plus `npm run dev` (API server on :8787, Vite on :3000 proxying `/api`).
- Local dev reads `.env.local` (`MESSAGE_KEY`, gitignored).

## Terraform

- `mise run tf:init|tf:plan|tf:apply` (Terraform in `infrastructure/terraform/`, `TF_ENV=prod`).
- State is in the account's own bucket, `baleh-tfstate-509144673443`, which
  `infrastructure/terraform/bootstrap/` creates (applied by hand; its state is in that bucket
  too).

## Deploys

- `mise run deploy:preview` (alias `deploy`): the preview environment.
- `mise run deploy:prod` (asks to confirm): production, https://baleh-u2uj8a.amplify.app.
- `main` is the production branch, so pushing to `main` (when the repo is connected) is also a
  production deploy.
- **Production deploys, by either route, only with the owner's go-ahead.**

## Environment variables

Terraform sets every environment variable on both Amplify environments (`modules/app`):

- `APP_URL`, `REALTIME_*`, `SIGNING_SECRET`, `SWEEP_SECRET`, optional `VAPID_*` (from SSM).
- `MESSAGE_KEY`, per environment. Back it up outside AWS:
  `terraform output -raw message_key_production`.

Integrations inject `BUCKET_NAME`/`BUCKET_REGION` (S3) and `BEDROCK_REGION`/`BEDROCK_MODEL_ID`
(Bedrock). Amplify injects `AMPLIFY_BACKEND_URL`, `AMPLIFY_BACKEND_PUBLISHABLE_KEY` and the
database connection.

## Demo data

- `mise run demo:seed -- [production|preview|local] [--reset]` seeds the sample conversation for
  the showcase and visitor demos (`scripts/seed-showcase.ts`; Polly records the voice lines).
- Seed once per environment. Local needs `SWEEP_SECRET` in `.env.local`.
- The demos are off unless `showcase_enabled` / `demo_enabled` are set in Terraform (see
  [security.md](security.md#demo-accounts)).
