import { timingSafeEqual } from "node:crypto";

import type { Env } from "./platform/env.ts";

/** Whether a request carries the shared secret EventBridge sends to the internal routes. */
export function sweepAuthorized(request: Request, env: Env) {
  const sent = Buffer.from(request.headers.get("X-Sweep-Secret") ?? "");
  const expected = Buffer.from(env.SWEEP_SECRET ?? "");
  return expected.length > 0 && sent.length === expected.length && timingSafeEqual(sent, expected);
}
