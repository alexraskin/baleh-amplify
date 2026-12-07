import { expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ getSession: vi.fn(), token: vi.fn() }));
vi.mock("@aws-amplifygen3/backend-client-js", () => ({ createClient: () => ({ auth }) }));

it("uses the SDK session token for the profile and subsequent API calls", async () => {
  const browserModule = "../src/lib/auth-client.ts";
  const { authClient, getAccessToken } = await import(/* @vite-ignore */ browserModule);
  const exp = Math.floor(Date.now() / 1000) + 30;
  const jwt = `header.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.signature`;
  auth.getSession.mockResolvedValue({
    data: { session: { user: {}, access_token: jwt } },
    error: null,
  });
  const fetch = vi.fn().mockResolvedValue(Response.json({ displayName: "Member" }));
  vi.stubGlobal("fetch", fetch);
  try {
    await authClient.refresh();
    expect(auth.getSession).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith("/api/me", {
      headers: { Accept: "application/json", Authorization: `Bearer ${jwt}` },
    });
    expect(await getAccessToken()).toBe(jwt);
    expect(auth.token).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
