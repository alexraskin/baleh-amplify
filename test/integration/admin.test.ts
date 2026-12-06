import { base32 } from "@better-auth/utils/base32";
import { createOTP } from "@better-auth/utils/otp";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { signedInUser, TestClient } from "./client.ts";

async function administrator() {
  const user = await signedInUser("Administrator");
  const enabled = await user.client.request("/api/auth/two-factor/enable", {
    method: "POST",
    body: { password: "correct-horse-battery" },
  });
  expect(enabled.status).toBe(200);
  const otp = createOTP(base32.decode(new URL(enabled.data.totpURI).searchParams.get("secret")!));
  expect(
    (
      await user.client.request("/api/auth/two-factor/verify-totp", {
        method: "POST",
        body: { code: await otp.totp() },
      })
    ).status,
  ).toBe(200);
  await env.DB.prepare(`insert into "adminAccount" ("userId", "createdAt") values (?, ?)`)
    .bind(user.id, new Date().toISOString())
    .run();
  await user.client.signOut();
  expect((await user.client.signIn(user.email)).data.twoFactorRedirect).toBe(true);
  expect(
    (
      await user.client.request("/api/auth/two-factor/verify-totp", {
        method: "POST",
        body: { code: await otp.totp() },
      })
    ).status,
  ).toBe(200);
  return user;
}

const endpoints = ["/api/admin/access", "/api/admin/usage", "/api/admin/audit"];

describe("admin console", () => {
  it("requires a real session on every endpoint", async () => {
    const client = new TestClient();
    for (const endpoint of endpoints) expect((await client.request(endpoint)).status).toBe(401);
    client.setCookieHeader("better-auth.session_token=forged.value");
    for (const endpoint of endpoints) expect((await client.request(endpoint)).status).toBe(401);
  });

  it("denies ordinary users and does not let profile updates grant access", async () => {
    const { client, id } = await signedInUser();
    expect((await client.request("/api/admin/access")).data).toEqual({ allowed: false });
    for (const endpoint of endpoints.slice(1))
      expect((await client.request(endpoint)).status).toBe(403);
    expect(
      (await client.request("/api/me", { method: "PATCH", body: { admin: true } })).status,
    ).toBe(400);
    // Even an explicit grant cannot bypass two-factor authentication.
    await env.DB.prepare(`insert into "adminAccount" values (?, '2000-01-01T00:00:00.000Z')`)
      .bind(id)
      .run();
    expect((await client.request("/api/admin/usage")).status).toBe(403);
  });

  it("returns only counters, isolates the UTC day, paginates, and audits the viewer", async () => {
    const { client, id } = await administrator();
    const day = "2025-03-02";
    const statements = [];
    for (let i = 0; i < 51; i++) {
      const userId = `usage-fixture-${String(i).padStart(2, "0")}`;
      statements.push(
        env.DB.prepare(`insert into "user"
        ("id", "name", "email", "emailVerified", "createdAt", "updatedAt", "displayName")
        values (?, 'Private name', ?, 1, ?, ?, 'Private display name')`).bind(
          userId,
          `${userId}@example.com`,
          day,
          day,
        ),
      );
      statements.push(
        env.DB.prepare(
          `insert into "dailyUsage" ("userId", "day", "characters", "messages") values (?, ?, ?, 1)`,
        ).bind(userId, day, i),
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
    expect(first.data.users[0]).toEqual({
      userId: "usage-fixture-50",
      characters: 50,
      messages: 1,
    });
    expect(Object.keys(first.data.users[0]).sort()).toEqual(["characters", "messages", "userId"]);
    expect(JSON.stringify(first.data)).not.toContain("Private");
    expect(JSON.stringify(first.data)).not.toContain("@example.com");
    const second = await client.request(`/api/admin/usage?day=${day}&page=2`);
    expect(second.data.users).toEqual([{ userId: "usage-fixture-00", characters: 0, messages: 1 }]);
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

  it("checks grants, two-factor state, email verification, and session revocation without trusting cached cookies", async () => {
    const { client, id } = await administrator();
    expect((await client.request("/api/admin/usage")).status).toBe(200);
    await env.DB.prepare(
      `update "adminAccount" set "createdAt" = '2999-01-01T00:00:00.000Z' where "userId" = ?`,
    )
      .bind(id)
      .run();
    expect((await client.request("/api/admin/usage")).status).toBe(403);
    await env.DB.prepare(
      `update "adminAccount" set "createdAt" = '2000-01-01T00:00:00.000Z' where "userId" = ?`,
    )
      .bind(id)
      .run();
    await env.DB.prepare(`update "user" set "twoFactorEnabled" = 0 where "id" = ?`).bind(id).run();
    expect((await client.request("/api/admin/usage")).status).toBe(403);
    await env.DB.prepare(
      `update "user" set "twoFactorEnabled" = 1, "emailVerified" = 0 where "id" = ?`,
    )
      .bind(id)
      .run();
    expect((await client.request("/api/admin/usage")).status).toBe(403);
    await env.DB.prepare(`update "user" set "emailVerified" = 1 where "id" = ?`).bind(id).run();
    expect((await client.request("/api/admin/usage")).status).toBe(200);
    await env.DB.prepare(`delete from "adminAccount" where "userId" = ?`).bind(id).run();
    expect((await client.request("/api/admin/access")).data.allowed).toBe(false);
    expect((await client.request("/api/admin/audit")).status).toBe(403);
    await env.DB.prepare(`delete from "session" where "userId" = ?`).bind(id).run();
    expect((await client.request("/api/admin/access")).status).toBe(401);
  });
});
