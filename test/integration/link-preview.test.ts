import type * as Undici from "undici";
import { fetch as undiciFetch } from "undici";
import { describe, expect, it, vi } from "vitest";

import type { Env } from "../../server/platform/env.ts";
import { extractPreview, isFetchable, isPrivateAddress } from "../../server/routes/link-preview.ts";
import { signedInUser } from "./harness.ts";

// Outbound page fetches go through undici (with the public-address-only agent); answer them here.
vi.mock("undici", async (importOriginal) => ({
  ...(await importOriginal<typeof Undici>()),
  fetch: vi.fn(),
}));
const fetchSpy = vi.mocked(undiciFetch);

const html = (head: string) => new TextEncoder().encode(`<html><head>${head}</head></html>`);

async function setup() {
  const owner = await signedInUser("Owner");
  const room = (await owner.client.request("/api/rooms", { method: "POST", body: { name: "L" } }))
    .data;
  return { owner, roomId: room.id as string };
}

async function send(
  client: Awaited<ReturnType<typeof setup>>["owner"]["client"],
  roomId: string,
  text: string,
) {
  return (await client.sendMessage(roomId, text)).data.id as string;
}

describe("link previews", () => {
  it("only fetches public http(s) hosts on default ports", () => {
    const env = { APP_URL: "https://baleh.dev" } as Env;
    const ok = (url: string) => isFetchable(new URL(url), env);
    expect(ok("https://example.com/a?b")).toBe(true);
    for (const url of [
      "http://127.0.0.1/",
      "http://2130706433/",
      "http://0x7f.1/",
      "http://[::1]/",
      "http://localhost/",
      "http://metadata.internal/",
      "http://printer.local/",
      "https://example.com:8443/",
      "https://user:pw@example.com/",
      "https://baleh.dev/invite",
      "https://www.baleh.dev/",
      "ftp://example.com/",
    ]) {
      expect(ok(url), url).toBe(false);
    }
  });

  it("treats loopback, private, link-local and reserved addresses as private", () => {
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "::1",
      "::",
      "fd00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "64:ff9b::7f00:1",
    ]) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
    for (const address of ["93.184.215.14", "8.8.8.8", "2606:4700::1111", "::ffff:8.8.8.8"]) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
  });

  it("prefers Open Graph, decodes entities, strips bidi controls and truncates", async () => {
    expect(
      await extractPreview(
        html(
          `<title>Fallback</title><meta property="og:title" content="Tom &amp; Jerry&#x202E;">` +
            `<meta name="description" content="${"x".repeat(400)}">`,
        ),
      ),
    ).toEqual({ title: "Tom & Jerry", description: `${"x".repeat(299)}…` });
    expect(await extractPreview(html("<title> Just a  title </title>"))).toEqual({
      title: "Just a title",
      description: null,
    });
    expect(await extractPreview(html(""))).toBeNull();
  });

  it("fetches the message's own link for members, rechecks redirects, and hides it from others", async () => {
    const { owner, roomId } = await setup();
    const id = await send(owner.client, roomId, "look https://example.com/page.");
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(`<title>Hello</title>`, {
          headers: { "Content-Type": "text/html" },
        }) as unknown as Awaited<ReturnType<typeof undiciFetch>>,
    );
    const preview = await owner.client.request(`/api/rooms/${roomId}/messages/${id}/link-preview`);
    expect(preview.status).toBe(200);
    expect(preview.data).toEqual({
      url: "https://example.com/page",
      title: "Hello",
      description: null,
    });
    const [target, init] = fetchSpy.mock.lastCall!;
    expect(String(target)).toBe("https://example.com/page");
    expect(init?.redirect).toBe("manual");
    expect(init?.dispatcher).toBeDefined();

    // A redirect to an internal address is never followed.
    const redirected = await send(owner.client, roomId, "https://example.com/r");
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(null, {
          status: 302,
          headers: { Location: "http://127.0.0.1/" },
        }) as unknown as Awaited<ReturnType<typeof undiciFetch>>,
    );
    const calls = fetchSpy.mock.calls.length;
    const blocked = await owner.client.request(
      `/api/rooms/${roomId}/messages/${redirected}/link-preview`,
    );
    expect(blocked.data).toBeNull();
    expect(fetchSpy.mock.calls.length).toBe(calls + 1);

    const outsider = await signedInUser("Outsider");
    const denied = await outsider.client.request(
      `/api/rooms/${roomId}/messages/${id}/link-preview`,
    );
    expect(denied.status).toBe(404);
  });
});
