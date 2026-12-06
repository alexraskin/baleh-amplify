import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { AwsClient } from "aws4fetch";

import type { ServerEvent } from "../../shared/messages.ts";
import type { Env } from "./env.ts";

/*
 * Live updates through AWS AppSync Events. Each user listens on their own channel,
 * /users/{userId}; the Lambda authorizer (infrastructure/terraform/modules/realtime) lets a
 * socket subscribe only to the channel its token names. The server publishes over HTTP,
 * signed with the environment role. Events carry ids and flags, never message text: clients
 * refetch over the API, which checks membership.
 */

export const userChannel = (userId: string) => `/users/${userId}`;

const credentials = fromNodeProviderChain();
let client: Promise<AwsClient> | undefined;

async function signer(region: string) {
  client ??= credentials().then(
    (creds) =>
      new AwsClient({
        accessKeyId: creds.accessKeyId,
        secretAccessKey: creds.secretAccessKey,
        sessionToken: creds.sessionToken,
        service: "appsync",
        region,
      }),
  );
  return client;
}

/** Publishes one event to each user's channel. Best effort: logs and moves on. */
export async function publishToUsers(env: Env, userIds: Iterable<string>, event: ServerEvent) {
  if (!env.REALTIME_HTTP_URL || !env.REALTIME_REGION) return;
  const aws = await signer(env.REALTIME_REGION);
  const payload = JSON.stringify(event);
  const results = await Promise.allSettled(
    [...new Set(userIds)].map(async (userId) => {
      const response = await aws.fetch(env.REALTIME_HTTP_URL!, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel: userChannel(userId), events: [payload] }),
      });
      if (!response.ok) throw new Error(`AppSync Events publish failed: ${response.status}`);
    }),
  );
  for (const result of results) {
    if (result.status === "rejected") {
      // Temporary credentials expire; build a fresh signer next time.
      client = undefined;
      console.error("Realtime publish failed", result.reason);
    }
  }
}

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array) {
  return Buffer.from(bytes).toString("base64url");
}

/** How long a realtime token is good for. The client asks for a new one before then. */
export const REALTIME_TOKEN_TTL_SECONDS = 60 * 60;

/**
 * A token the AppSync Events authorizer accepts: `<base64url payload>.<base64url HMAC>`,
 * the payload `{ sub, exp }`. The authorizer shares SIGNING_SECRET through SSM.
 */
export async function realtimeToken(env: Env, userId: string) {
  const payload = base64url(
    encoder.encode(
      JSON.stringify({
        sub: userId,
        exp: Math.floor(Date.now() / 1000) + REALTIME_TOKEN_TTL_SECONDS,
      }),
    ),
  );
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(`realtime:${env.SIGNING_SECRET}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return `${payload}.${base64url(new Uint8Array(signature))}`;
}
