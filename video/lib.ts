// Shared helpers for the demo scripts: the cast, sign-in against the production backend, and
// calls to the app's API as one of them.
import { readFileSync } from "node:fs";

export const SITE = "https://baleh-u2uj8a.amplify.app";

export interface Person {
  id: string;
  name: string;
  lang: string;
  email: string;
  password: string;
}

export const cast: Person[] = JSON.parse(readFileSync(".secrets/cast.json", "utf8"));
const backend = JSON.parse(readFileSync(".secrets/backend.json", "utf8")) as {
  BackendUrl: string;
  PublishableKey: string;
};

export const person = (id: string) => cast.find((p) => p.id === id)!;

/** Signs in through the Gen 3 auth service and returns a JWT for the API. */
export async function tokenFor(p: Person): Promise<string> {
  const headers = { apikey: backend.PublishableKey, Origin: SITE };
  const signIn = await fetch(`${backend.BackendUrl}/auth/sign-in/email`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ email: p.email, password: p.password }),
  });
  if (!signIn.ok) throw new Error(`Sign-in failed for ${p.id}: ${signIn.status}`);
  const cookie = signIn.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const token = await fetch(`${backend.BackendUrl}/auth/token`, {
    headers: { ...headers, Cookie: cookie },
  });
  return ((await token.json()) as { token: string }).token;
}

export async function api<T = any>(
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(`${SITE}/api${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Origin: SITE,
      ...(body !== undefined && { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
