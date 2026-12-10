import { AwsClient } from "aws4fetch";

/*
 * The local Amplify stack (`mise run dev`): its auth admin API (SigV4-signed, any keys, as
 * `aws amplifygen3 local backend user create` does) and its database connection. The app's
 * database role can't write the auth schema, so test accounts are made and removed here.
 */

export const LOCAL_BACKEND_URL = process.env.AMPLIFY_BACKEND_URL ?? "http://localhost:3001";

/** The app tables tests run against, rebuilt from migrations/ each run. */
export const TEST_SCHEMA = "baleh_test";

/** Every test account's email ends with this; teardown removes them all. */
export const TEST_EMAIL_DOMAIN = "baleh-test.invalid";

const admin = new AwsClient({
  accessKeyId: "local",
  secretAccessKey: "local",
  service: "amplify",
  region: "us-east-1",
});

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await admin.fetch(`${LOCAL_BACKEND_URL}/auth/admin/${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", Accept: "application/json" },
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Local auth ${path} failed: ${response.status} ${text}`);
  return JSON.parse(text) as T;
}

/** Creates a sign-in account; returns its id. */
export async function createSignInUser(email: string, name: string, emailVerified: boolean) {
  const { user } = await call<{ user: { id: string } }>("create-user", {
    method: "POST",
    body: JSON.stringify({
      email,
      name,
      password: crypto.randomUUID(),
      data: { emailVerified },
    }),
  });
  return user.id;
}

/** Changes what the auth service holds about an account (two-step sign-in, verification). */
export async function updateSignInUser(
  userId: string,
  data: { twoFactorEnabled?: boolean; emailVerified?: boolean },
) {
  await call("update-user", { method: "POST", body: JSON.stringify({ userId, data }) });
}

/** Visitor demo accounts (server/demo.ts) the tests make; the sweep usually removes them. */
const DEMO_VISITOR = /^guest-.+@demo\.baleh\.invalid$/;

/** Removes every test account (the app's rows go with them, by cascade). */
export async function removeTestUsers() {
  await removeUsers(`@${TEST_EMAIL_DOMAIN}`, (email) => email.endsWith(`@${TEST_EMAIL_DOMAIN}`));
  await removeUsers("guest-", (email) => DEMO_VISITOR.test(email));
}

async function removeUsers(search: string, ours: (email: string) => boolean) {
  for (;;) {
    const { users } = await call<{ users: { id: string; email: string }[] }>(
      `list-users?searchField=email&searchOperator=contains&searchValue=${encodeURIComponent(
        search,
      )}&limit=100`,
    );
    const matched = users.filter((user) => ours(user.email));
    if (matched.length === 0) return;
    await Promise.all(
      matched.map((user) =>
        call("remove-user", { method: "POST", body: JSON.stringify({ userId: user.id }) }),
      ),
    );
  }
}

export interface DatabaseConnection {
  port: number;
  user: string;
  database: string;
  password: string;
}

/** The stack's Postgres connection, or a clear error when the stack isn't running. */
export async function databaseConnection(): Promise<DatabaseConnection> {
  try {
    const response = await fetch(`${LOCAL_BACKEND_URL}/mgmt/database-connection`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as DatabaseConnection;
  } catch (error) {
    throw new Error(
      `The local Amplify stack isn't reachable at ${LOCAL_BACKEND_URL} (${String(error)}). ` +
        "Start it with `mise run dev` (or `aws amplifygen3 local run`) first.",
      { cause: error },
    );
  }
}
