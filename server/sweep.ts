import { sweepDemoAccounts } from "./demo.ts";
import { HttpError, json } from "./http.ts";
import { sweepOrphanedUploads } from "./media.ts";
import type { Env } from "./platform/env.ts";
import { sweepAuthorized } from "./sweep-auth.ts";
import { sweepTranscriptions } from "./transcription.ts";
import { sweepTranslations } from "./translation.ts";

/*
 * Scheduled maintenance. Amplify runs nothing on a timer, so EventBridge Scheduler calls
 * POST /api/internal/sweep every few minutes with a shared secret
 * (infrastructure/terraform/modules/sweep). Each job is bounded so a run ends well inside the
 * 60-second request limit; what's left waits for the next run.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export async function runSweep(request: Request, env: Env) {
  if (!sweepAuthorized(request, env)) throw new HttpError(404, "Not found");
  const now = Date.now();
  const translations = await sweepTranslations(env, now);
  await sweepTranscriptions(env, now);
  const demoAccounts = await sweepDemoAccounts(env, now);

  // Housekeeping, once every half hour or so.
  let orphans = 0;
  if (new Date(now).getUTCMinutes() % 30 < 5) {
    orphans = await sweepOrphanedUploads(env, now);
    await env.DB.batch([
      env.DB.prepare(`delete from "rateLimit" where "window" < ?`).bind(
        new Date(now - 10 * 60_000).toISOString().slice(0, 16),
      ),
      env.DB.prepare(`delete from "pushDelivery" where "sentAt" < ?`).bind(
        new Date(now - 2 * DAY_MS).toISOString(),
      ),
      env.DB.prepare(`delete from "roomPresence" where "lastSeenAt" < ?`).bind(
        new Date(now - DAY_MS).toISOString(),
      ),
    ]);
  }
  return json({ translations, orphans, demoAccounts });
}
