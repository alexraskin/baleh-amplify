import type { Env } from "./platform/env.ts";

/** Hosts trusted on any port in development, since Vite moves ports when one is taken. */
const devHosts = ["localhost", "127.0.0.1"];

/**
 * Whether a browser Origin is this site: the configured APP_URL, or the host the request was
 * made to (preview deployments get their own URLs). Anything else is cross-site.
 */
export function isTrustedOrigin(origin: string, env: Env, request?: Request): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin === new URL(env.APP_URL).origin) return true;
  const host = request?.headers.get("X-Forwarded-Host") ?? request?.headers.get("Host");
  if (host && url.host === host && url.protocol === "https:") return true;
  return env.ENVIRONMENT === "development" && devHosts.includes(url.hostname);
}
