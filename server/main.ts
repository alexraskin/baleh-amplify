import { serve } from "@hono/node-server";

import { handleRequest } from "./index.ts";
import { getDatabase } from "./platform/db.ts";
import { readEnv, type Env } from "./platform/env.ts";
import { memoryStore, s3Store } from "./platform/storage.ts";

/*
 * The API server. Amplify's Node.js adapter runs it on Lambda behind /api (see amplify.jsonc);
 * locally, `mise run dev` runs it beside Vite, which proxies /api here.
 */

const vars = readEnv();
if (vars.ENVIRONMENT !== "development" && !vars.SIGNING_SECRET) {
  throw new Error("SIGNING_SECRET is not set");
}

const messageKey = process.env.MESSAGE_KEY;
const env: Env = {
  ...vars,
  DB: await getDatabase(),
  MEDIA: process.env.BUCKET_NAME
    ? s3Store(process.env.BUCKET_NAME, process.env.BUCKET_REGION ?? "us-east-1")
    : memoryStore(),
  // Fail closed: without a key nothing is sealed, so nothing is written in the clear.
  MESSAGE_KEY: { get: async () => messageKey },
};

const port = Number(process.env.PORT ?? 8787);
serve({ fetch: (request) => handleRequest(request, env), port, hostname: process.env.HOST }, () => {
  console.log(`API listening on ${process.env.HOST ?? "localhost"}:${port}`);
});
