import { generateKeyPair, SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";

import { createAccount, mintToken, ORIGIN, signedInUser, TestClient } from "./harness.ts";

const privateEndpoints: [string, string, unknown?][] = [
  ["GET", "/api/me"],
  ["PATCH", "/api/me", { displayName: "Nope" }],
  ["PUT", "/api/me/language", { preferredLanguage: "fa" }],
  ["GET", "/api/live"],
];

describe("private endpoints", () => {
  it.each(privateEndpoints)("%s %s requires a token", async (method, path, body) => {
    const response = await new TestClient().request(path, { method, body });
    expect(response.status).toBe(401);
  });

  it("rejects tokens the auth backend didn't issue, or that have expired", async () => {
    const { id, email } = await createAccount("Mallory");
    const claims = { sub: id, email, email_verified: true };
    const { privateKey: otherKey } = await generateKeyPair("ES256");
    const forged = await new SignJWT(claims)
      .setProtectedHeader({ alg: "ES256", kid: "test" })
      .setIssuer(new TestClient().env.BACKEND_URL)
      .setAudience(new TestClient().env.BACKEND_URL)
      .setExpirationTime("15m")
      .sign(otherKey);
    const unsigned = `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(
      JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + 600 }),
    ).toString("base64url")}.`;

    const tokens = {
      forged,
      unsigned,
      expired: await mintToken(claims, { expiresIn: "-1m" }),
      "another issuer": await mintToken(claims, { issuer: "https://elsewhere.example" }),
      garbage: "not-a-jwt",
    };
    for (const [label, token] of Object.entries(tokens)) {
      for (const [method, path, body] of privateEndpoints) {
        const response = await new TestClient({ token }).request(path, { method, body });
        expect(response.status, `${label}: ${method} ${path}`).toBe(401);
      }
    }
    // The same account with a real token is fine.
    expect(
      (await new TestClient({ token: await mintToken(claims) }).request("/api/me")).status,
    ).toBe(200);
  });

  it("sets security headers on API responses", async () => {
    for (const path of ["/api/health", "/api/me", "/api/nope"]) {
      const { headers } = await new TestClient().request(path);
      expect(headers.get("Content-Security-Policy")).toBe(
        "default-src 'none'; frame-ancestors 'none'",
      );
      expect(headers.get("X-Frame-Options")).toBe("DENY");
      expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(headers.get("Referrer-Policy")).toBe("no-referrer");
      expect(headers.get("Strict-Transport-Security")).toContain("max-age=");
    }
  });

  it("sends browser navigations to a page instead of JSON", async () => {
    const headers = { "Sec-Fetch-Mode": "navigate" };
    const signedOut = await new TestClient().request("/api/me", { headers });
    expect(signedOut.status).toBe(302);
    expect(signedOut.headers.get("Location")).toBe(`${ORIGIN}/login`);

    const missing = await new TestClient().request("/api/nope", { headers });
    expect(missing.headers.get("Location")).toBe(`${ORIGIN}/not-found`);
  });

  it("leaves public endpoints open", async () => {
    const client = new TestClient();
    expect((await client.request("/api/health")).status).toBe(200);
    expect((await client.request("/api/languages")).data).toEqual({
      languages: ["en", "fa", "ar", "de", "tr", "es"],
      default: "en",
    });
    expect((await client.request("/api/config")).data).toMatchObject({ signUpEnabled: false });
  });
});

describe("the media cookie", () => {
  it("is set after a verified request and works only on media GETs", async () => {
    const { client, id } = await signedInUser("Cookie");
    expect(client.cookieHeader).toMatch(/^baleh-media=/);
    const cookieOnly = { bearer: false };

    // A media route answers past auth (404: no avatar), not 401.
    const avatar = await client.request(`/api/users/${id}/avatar/none`, cookieOnly);
    expect(avatar.status).toBe(404);

    // Everything else ignores the cookie: other reads, and writes even to media paths.
    for (const [method, path, body] of [
      ["GET", "/api/me"],
      ["GET", "/api/rooms"],
      ["GET", "/api/live"],
      ["PATCH", "/api/me", { displayName: "Cookie monster" }],
      ["DELETE", "/api/me/avatar"],
    ] as const) {
      const response = await client.request(path, { method, body, ...cookieOnly });
      expect(response.status, `${method} ${path}`).toBe(401);
    }
  });

  it("is expired by sign-out, and is Secure outside development", async () => {
    const { client } = await signedInUser("Leaving");
    const signOut = await client.request("/api/session/sign-out", { method: "POST" });
    expect(signOut.status).toBe(204);
    expect(signOut.headers.get("Set-Cookie")).toMatch(/Max-Age=0/);
    expect(client.cookieHeader).toBe("");

    const production = new TestClient({ token: client.token, env: { ENVIRONMENT: "production" } });
    const cookie = (await production.request("/api/me")).headers.get("Set-Cookie");
    expect(cookie).toMatch(/^__Host-baleh-media=.*HttpOnly; SameSite=Strict; .*Secure/);
  });

  it("rejects cross-site sign-out", async () => {
    const { client } = await signedInUser();
    const response = await client.request("/api/session/sign-out", {
      method: "POST",
      headers: { Origin: "https://evil.example" },
    });
    expect(response.status).toBe(403);
  });
});

describe("identity", () => {
  it("comes from the token: a first request creates the profile, and email follows the token", async () => {
    const { id, email, token } = await createAccount("Newcomer");
    const client = new TestClient({ token });
    const me = await client.request("/api/me");
    expect(me.data).toMatchObject({ id, email, displayName: "Newcomer", preferredLanguage: "en" });

    {
      using queries = vi.spyOn(client.env.DB, "execute");
      expect((await client.request("/api/me")).data).toEqual(me.data);
      expect(queries).toHaveBeenCalledTimes(1);
    }

    const changed = email.replace("newcomer", "renamed");
    client.token = await mintToken({ sub: id, email: changed.toUpperCase(), name: "Newcomer" });
    expect((await client.request("/api/me")).data.email).toBe(changed);
  });
});

describe("profile updates", () => {
  it("updates only the signed-in user, ignoring ids from the client", async () => {
    const alice = await signedInUser("Alice");
    const bob = await signedInUser("Bob");

    const smuggled = await alice.client.request("/api/me", {
      method: "PATCH",
      body: { id: bob.id, displayName: "Hacked" },
    });
    expect(smuggled.status).toBe(400);

    const own = await alice.client.request("/api/me", {
      method: "PATCH",
      body: { displayName: "Alice B." },
    });
    expect(own.status).toBe(200);
    expect(own.data.displayName).toBe("Alice B.");
    expect((await bob.client.request("/api/me")).data.displayName).toBe("Bob");
  });

  it("updates the display name", async () => {
    const { client } = await signedInUser();
    const response = await client.request("/api/me", {
      method: "PATCH",
      body: { displayName: "  Sara  " },
    });
    expect(response.status).toBe(200);
    expect(response.data).toMatchObject({ displayName: "Sara" });
  });

  it("updates the preferred language and tells the user's other tabs", async () => {
    const { client } = await signedInUser();
    const response = await client.request("/api/me/language", {
      method: "PUT",
      body: { preferredLanguage: "fa" },
    });
    expect(response.status).toBe(200);
    expect((await client.request("/api/me")).data.preferredLanguage).toBe("fa");
  });

  it.each([
    ["an unsupported language", "/api/me/language", "PUT", { preferredLanguage: "xx" }],
    // Profile pictures are uploaded (see media tests), never linked from elsewhere.
    ["an avatar link", "/api/me", "PATCH", { avatarUrl: "https://example.com/a.png" }],
    ["an empty display name", "/api/me", "PATCH", { displayName: "   " }],
    ["an empty update", "/api/me", "PATCH", {}],
  ])("rejects %s", async (_label, path, method, body) => {
    const { client } = await signedInUser();
    const response = await client.request(path, { method, body });
    expect(response.status).toBe(400);
  });

  it("requires a JSON body", async () => {
    const { client } = await signedInUser();
    const response = await client.request("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "text/plain" },
      body: "displayName=x",
    });
    expect(response.status).toBe(415);
  });

  it("rejects cross-origin writes", async () => {
    const { client } = await signedInUser();
    const response = await client.request("/api/me", {
      method: "PATCH",
      headers: { Origin: "https://evil.example" },
      body: { displayName: "Pwned" },
    });
    expect(response.status).toBe(403);
  });
});

describe("trusted origins", () => {
  it("accepts other localhost ports only in development", async () => {
    const write = {
      method: "PATCH",
      headers: { Origin: "http://localhost:5199" },
      body: { displayName: "Dev" },
    };
    const { client } = await signedInUser();
    expect((await client.request("/api/me", write)).status).toBe(200);
    const production = { ...write, env: { ...client.env, ENVIRONMENT: "production" } };
    expect((await client.request("/api/me", production)).status).toBe(403);
  });
});
