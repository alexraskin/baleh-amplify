import type { Database } from "./db.ts";
import type { MediaStore } from "./storage.ts";

/**
 * Everything server code reaches outside itself. Built once per process from environment
 * variables (Amplify env vars, integration vars, secrets); tests build their own.
 */
export interface Env {
  /** "production", "preview" or "development" (local dev and tests). */
  ENVIRONMENT: string;
  /** The site's public origin, e.g. https://baleh.example.com (links in emails). */
  APP_URL: string;
  /** The branch's backend URL (`<backend>/auth` serves sign-in and its JWKS). */
  BACKEND_URL: string;
  DB: Database;
  MEDIA: MediaStore;
  /** Base64 AES-256 key for message text at rest. */
  MESSAGE_KEY: { get(): Promise<string | undefined> };
  /** HMAC key for upload tokens and realtime tokens. */
  SIGNING_SECRET: string;
  /** Bedrock: region and the model (inference profile id) translations use. */
  BEDROCK_REGION: string | undefined;
  /** Bedrock guardrail translations run through (both set, or translations go unfiltered). */
  BEDROCK_GUARDRAIL_ID: string | undefined;
  BEDROCK_GUARDRAIL_VERSION: string | undefined;
  TRANSLATION_MODEL_ID: string | undefined;
  /** The media bucket (s3 integration), for Transcribe job input. Absent in local dev. */
  MEDIA_BUCKET: string | undefined;
  TRANSCRIBE_REGION: string | undefined;
  /** Transcribe job-name prefix, unique per environment (its IAM grant is scoped to it). */
  TRANSCRIBE_PREFIX: string;
  /** AppSync Events HTTP endpoint (https://<id>.appsync-api.<region>.amazonaws.com/event). */
  REALTIME_HTTP_URL: string | undefined;
  REALTIME_WS_URL: string | undefined;
  REALTIME_REGION: string | undefined;
  /** Shared secret EventBridge Scheduler sends to /api/internal/sweep. */
  SWEEP_SECRET: string | undefined;
  VAPID_PUBLIC_KEY: string | undefined;
  VAPID_PRIVATE_KEY: string | undefined;
  VAPID_SUBJECT: string | undefined;
  /** "Try the demo": a throwaway account per visitor (server/demo.ts). Off unless "true". */
  DEMO_ENABLED: boolean;
  /** "See a sample conversation": the shared read-only showcase account. Off unless "true". */
  SHOWCASE_ENABLED: boolean;
}

export function readEnv(source: NodeJS.ProcessEnv = process.env) {
  const optional = (name: string) => source[name] || undefined;
  return {
    // Fail safe: a deployed server is never "development" (that trusts localhost origins).
    ENVIRONMENT:
      source.AMPLIFY_ENVIRONMENT_NAME ??
      source.ENVIRONMENT ??
      (isDev(source) ? "development" : "production"),
    APP_URL: source.APP_URL ?? "http://localhost:3000",
    BACKEND_URL: source.AMPLIFY_BACKEND_URL ?? "http://localhost:3001",
    SIGNING_SECRET: source.SIGNING_SECRET ?? (isDev(source) ? "dev-signing-secret" : ""),
    BEDROCK_REGION: optional("BEDROCK_REGION"),
    TRANSLATION_MODEL_ID: optional("BEDROCK_MODEL_ID") ?? optional("TRANSLATION_MODEL_ID"),
    BEDROCK_GUARDRAIL_ID: optional("BEDROCK_GUARDRAIL_ID"),
    BEDROCK_GUARDRAIL_VERSION: optional("BEDROCK_GUARDRAIL_VERSION"),
    REALTIME_HTTP_URL: optional("REALTIME_HTTP_URL"),
    REALTIME_WS_URL: optional("REALTIME_WS_URL"),
    REALTIME_REGION: optional("REALTIME_REGION"),
    MEDIA_BUCKET: optional("BUCKET_NAME"),
    TRANSCRIBE_REGION: optional("BUCKET_REGION"),
    TRANSCRIBE_PREFIX: source.TRANSCRIBE_PREFIX ?? "baleh-dev",
    SWEEP_SECRET: optional("SWEEP_SECRET"),
    VAPID_PUBLIC_KEY: optional("VAPID_PUBLIC_KEY"),
    VAPID_PRIVATE_KEY: optional("VAPID_PRIVATE_KEY"),
    VAPID_SUBJECT: optional("VAPID_SUBJECT"),
    DEMO_ENABLED: source.DEMO_ENABLED === "true",
    SHOWCASE_ENABLED: source.SHOWCASE_ENABLED === "true",
  };
}

function isDev(source: NodeJS.ProcessEnv) {
  return !source.AMPLIFY_BACKEND_BRANCH_ARN;
}
