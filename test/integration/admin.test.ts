import { describe, expect, it } from "vitest";

import { createAccount, env, mintToken, signedInUser, TestClient } from "./harness.ts";
import { updateSignInUser } from "./local-backend.ts";

/** A signed-in user with an admin grant, two-step sign-in on and a verified email. */
async function administrator() {
  const user = await signedInUser("Administrator");
  await updateSignInUser(user.id, { twoFactorEnabled: true });
  await env.DB.prepare(`insert into "adminAccount" ("userId", "createdAt") values (?, ?)`)
    .bind(user.id, new Date().toISOString())
    .run();
  return user;
}

const endpoints = ["/api/admin/access", "/api/admin/usage", "/api/admin/audit"];

describe("admin console", () => {
  it("requires a valid token on every endpoint", async () => {
    for (const client of [new TestClient(), new TestClient({ token: "forged.token.value" })]) {
      for (const endpoint of endpoints) expect((await client.request(endpoint)).status).toBe(401);
    }
  });

  it("denies ordinary users and does not let profile updates grant access", async () => {
    const { client, id } = await signedInUser();
    expect((await client.request("/api/admin/access")).data).toEqual({ allowed: false });
    for (const endpoint of endpoints.slice(1))
      expect((await client.request(endpoint)).status).toBe(403);
    expect(
      (await client.request("/api/me", { method: "PATCH", body: { admin: true } })).status,
    ).toBe(400);
    // Even an explicit grant cannot bypass two-step sign-in.
    await env.DB.prepare(`insert into "adminAccount" values (?, '2000-01-01T00:00:00.000Z')`)
      .bind(id)
      .run();
    expect((await client.request("/api/admin/usage")).status).toBe(403);
  });

  it("returns only counters, isolates the UTC day, paginates, and audits the viewer", async () => {
    const { client, id } = await administrator();
    const day = "2025-03-02";
    // dailyUsage rows need real accounts behind them.
    const fixtures = await Promise.all(
      Array.from({ length: 51 }, (_, i) => createAccount(`Private name ${i}`)),
    );
    const statements = [];
    for (const [i, fixture] of fixtures.entries()) {
      statements.push(
        env.DB.prepare(`insert into "user" ("id", "name", "email", "displayName")
          values (?, 'Private name', ?, 'Private display name')`).bind(fixture.id, fixture.email),
        env.DB.prepare(
          `insert into "dailyUsage" ("userId", "day", "characters", "messages") values (?, ?, ?, 1)`,
        ).bind(fixture.id, day, i),
      );
    }
    statements.push(
      env.DB.prepare(
        `insert into "dailyUsage" ("userId", "day", "characters", "messages") values (?, '2025-03-01', 50000, 1000)`,
      ).bind(id),
    );
    await env.DB.batch(statements);
    const access = await client.request("/api/admin/access");
    expect(access.data).toEqual({ allowed: true });
    const first = await client.request(`/api/admin/usage?day=${day}`);
    expect(first.status).toBe(200);
    expect(first.headers.get("Cache-Control")).toBe("no-store");
    expect(first.data.totals).toEqual({ users: 51, characters: 1275, messages: 51 });
    expect(first.data.limits).toEqual({ characters: 50000, messages: 1000 });
    expect(first.data.users).toHaveLength(50);
    expect(first.data.users[0]).toEqual({ userId: fixtures[50]!.id, characters: 50, messages: 1 });
    expect(Object.keys(first.data.users[0]).sort()).toEqual(["characters", "messages", "userId"]);
    expect(JSON.stringify(first.data)).not.toContain("Private");
    expect(JSON.stringify(first.data)).not.toContain("@");
    const second = await client.request(`/api/admin/usage?day=${day}&page=2`);
    expect(second.data.users).toEqual([{ userId: fixtures[0]!.id, characters: 0, messages: 1 }]);
    const empty = await client.request("/api/admin/usage?day=2000-01-01");
    expect(empty.data.totals).toEqual({ users: 0, characters: 0, messages: 0 });
    expect(empty.data.users).toEqual([]);
    const audit = await client.request("/api/admin/audit");
    expect(audit.status).toBe(200);
    expect(audit.data.entries).toEqual(
      expect.arrayContaining([expect.objectContaining({ actorId: id, action: "usage.view", day })]),
    );
    expect(audit.headers.get("Cache-Control")).toBe("no-store");
    for (const query of [
      "day=2025-02-30",
      "page=0",
      "page=1.5",
      "page=100001",
      "userId=other",
      "day=not-a-date",
    ]) {
      expect((await client.request(`/api/admin/usage?${query}`)).status).toBe(400);
    }
  });

  it("checks the grant, two-step sign-in and email verification on every request", async () => {
    const { client, id, email } = await administrator();
    expect((await client.request("/api/admin/usage")).status).toBe(200);

    await updateSignInUser(id, { twoFactorEnabled: false });
    expect((await client.request("/api/admin/usage")).status).toBe(403);
    await updateSignInUser(id, { twoFactorEnabled: true, emailVerified: false });
    expect((await client.request("/api/admin/usage")).status).toBe(403);
    await updateSignInUser(id, { emailVerified: true });
    expect((await client.request("/api/admin/usage")).status).toBe(200);

    await env.DB.prepare(`delete from "adminAccount" where "userId" = ?`).bind(id).run();
    expect((await client.request("/api/admin/access")).data.allowed).toBe(false);
    expect((await client.request("/api/admin/audit")).status).toBe(403);

    // A signed-out session's token stops working when it expires.
    client.token = await mintToken({ sub: id, email }, { expiresIn: "-1m" });
    expect((await client.request("/api/admin/access")).status).toBe(401);
  });
});
