import { afterEach, describe, expect, it, vi } from "vitest";

import type { UploadTarget } from "../../shared/media.ts";
import { handleRequest } from "../../server/index.ts";
import { sweepOrphanedUploads } from "../../server/media.ts";
import { s3Store } from "../../server/platform/storage.ts";
import { env, ORIGIN, roomWith, signedInUser, TestClient } from "./harness.ts";
import { gif, jpeg, png, webp } from "../image-fixtures.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

/** True if the fixtures' EXIF, text chunk or comment survived. */
function hasMetadata(bytes: Uint8Array) {
  const text = new TextDecoder("latin1").decode(bytes);
  return ["Exif", "PhoneMaker", "secret-location"].some((marker) => text.includes(marker));
}

/** An owner and a member sharing a room. */
async function sharedRoom() {
  const owner = await signedInUser("Owner");
  const member = await signedInUser("Member");
  return { owner, member, roomId: await roomWith(owner, [member]) };
}

/** PUTs bytes to an upload URL the way the browser would. */
async function put(target: UploadTarget, bytes: Uint8Array<ArrayBuffer>, headers = target.headers) {
  const response = await handleRequest(
    new Request(new URL(target.url, ORIGIN), { method: "PUT", headers, body: bytes }),
    env,
  );
  return response.status;
}

async function requestUpload(
  client: TestClient,
  path: string,
  bytes: Uint8Array = png,
  type = "image/png",
) {
  return client.request(path, {
    method: "POST",
    body: { contentType: type, size: bytes.byteLength },
  });
}

/** Uploads an image and sends it as a message. */
async function sendImage(
  client: TestClient,
  roomId: string,
  text?: string,
  bytes: Uint8Array<ArrayBuffer> = png,
  type = "image/png",
) {
  const target = (await requestUpload(client, `/api/rooms/${roomId}/uploads`, bytes, type))
    .data as UploadTarget;
  expect(await put(target, bytes)).toBe(200);
  return client.request(`/api/rooms/${roomId}/messages`, {
    method: "POST",
    body: {
      clientId: crypto.randomUUID(),
      ...(text && { text }),
      attachment: { token: target.token, width: 640, height: 480 },
    },
  });
}

/** Loads media the way <img> and <audio> do: the media cookie, no Bearer header. */
async function fetchBytes(client: TestClient, path: string) {
  const response = await client.fetch(path, { bearer: false });
  return { status: response.status, headers: response.headers, body: await response.bytes() };
}

describe("chat image attachments", () => {
  it("uploads, sends and shows an image to room members only", async () => {
    const { owner, member, roomId } = await sharedRoom();
    const sent = await sendImage(owner.client, roomId, "Look!");
    expect(sent.status).toBe(201);
    expect(sent.data).toMatchObject({ text: "Look!" });
    const [attachment] = sent.data.attachments;
    const seen = await fetchBytes(member.client, attachment.url);
    expect(attachment).toMatchObject({
      kind: "image",
      contentType: "image/png",
      size: seen.body.byteLength,
      width: 640,
      height: 480,
    });
    expect(attachment.url).toBe(`/api/attachments/${attachment.id}`);

    expect(seen.status).toBe(200);
    expect(seen.body.subarray(0, 8)).toEqual(png.subarray(0, 8));
    expect(seen.headers.get("Content-Type")).toBe("image/png");
    expect(seen.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(seen.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox");
    expect(seen.headers.get("Cache-Control")).toMatch(/^private/);

    const history = await member.client.request(`/api/rooms/${roomId}/messages`);
    expect(history.data.messages[0].attachments).toEqual(sent.data.attachments);

    const outsider = await signedInUser("Outsider");
    expect((await fetchBytes(outsider.client, attachment.url)).status).toBe(404);
    expect((await fetchBytes(new TestClient(), attachment.url)).status).toBe(401);
  });

  it("keys objects by room, message and attachment", async () => {
    const { owner, roomId } = await sharedRoom();
    const sent = await sendImage(owner.client, roomId);
    const key = `attachments/${roomId}/${sent.data.id}/${sent.data.attachments[0].id}`;
    expect(await env.MEDIA.head(key)).not.toBeNull();
  });

  it("sends an image without a caption, and doesn't translate it", async () => {
    const { owner, member, roomId } = await sharedRoom();
    await member.client.request("/api/me/language", {
      method: "PUT",
      body: { preferredLanguage: "fa" },
    });
    const sent = await sendImage(owner.client, roomId);
    expect(sent.status).toBe(201);
    expect(sent.data.text).toBe("");
    expect(sent.data.translations).toEqual([]);
  });

  it("treats a retried send as one message with one attachment", async () => {
    const { owner, roomId } = await sharedRoom();
    const target = (await requestUpload(owner.client, `/api/rooms/${roomId}/uploads`))
      .data as UploadTarget;
    await put(target, png);
    const body = { clientId: crypto.randomUUID(), attachment: { token: target.token } };
    const first = await owner.client.request(`/api/rooms/${roomId}/messages`, {
      method: "POST",
      body,
    });
    const retry = await owner.client.request(`/api/rooms/${roomId}/messages`, {
      method: "POST",
      body,
    });
    expect(first.status).toBe(201);
    expect(retry.status).toBe(200);
    expect(retry.data).toEqual(first.data);

    // The same upload can't be attached to a second message.
    const reuse = await owner.client.request(`/api/rooms/${roomId}/messages`, {
      method: "POST",
      body: { ...body, clientId: crypto.randomUUID() },
    });
    expect(reuse.status).toBe(409);
  });

  it.each([
    ["an SVG", "image/svg+xml", 100],
    ["a PDF", "application/pdf", 100],
    ["an empty file", "image/png", 0],
    ["a file over 15 MB", "image/jpeg", 15 * 1024 * 1024 + 1],
  ])("refuses to authorize %s", async (_label, contentType, size) => {
    const { owner, roomId } = await sharedRoom();
    const response = await owner.client.request(`/api/rooms/${roomId}/uploads`, {
      method: "POST",
      body: { contentType, size },
    });
    expect(response.status).toBe(400);
  });

  it("only lets members upload", async () => {
    const { roomId } = await sharedRoom();
    const outsider = await signedInUser("Outsider");
    expect((await requestUpload(outsider.client, `/api/rooms/${roomId}/uploads`)).status).toBe(404);
  });

  it("rejects and deletes an upload that isn't really an image", async () => {
    const { owner, roomId } = await sharedRoom();
    const fake = new Uint8Array(new TextEncoder().encode("<script>alert(1)</script>"));
    const target = (await requestUpload(owner.client, `/api/rooms/${roomId}/uploads`, fake))
      .data as UploadTarget;
    expect(await put(target, fake)).toBe(200);

    const sent = await owner.client.request(`/api/rooms/${roomId}/messages`, {
      method: "POST",
      body: { clientId: crypto.randomUUID(), attachment: { token: target.token } },
    });
    expect(sent.status).toBe(400);
    const listed = await env.MEDIA.list(`attachments/${roomId}/`);
    expect(listed.objects).toEqual([]);
    expect((await env.MEDIA.list(`uploads/attachments/${roomId}/`)).objects).toEqual([]);
  });

  it("keeps a sent image as verified, whatever is uploaded after", async () => {
    const { owner, member, roomId } = await sharedRoom();
    const target = (await requestUpload(owner.client, `/api/rooms/${roomId}/uploads`))
      .data as UploadTarget;
    expect(await put(target, png)).toBe(200);
    const body = { clientId: crypto.randomUUID(), attachment: { token: target.token } };
    const sent = await owner.client.request(`/api/rooms/${roomId}/messages`, {
      method: "POST",
      body,
    });
    expect(sent.status).toBe(201);
    const url = sent.data.attachments[0].url as string;
    const original = (await fetchBytes(member.client, url)).body;

    // The upload URL is still live: overwrite it with same-size bytes, valid or not.
    const other = new Uint8Array([...png.subarray(0, 8), ...Array(png.byteLength - 8).fill(0xab)]);
    for (const bytes of [new Uint8Array(png.byteLength).fill(0x3c), other]) {
      expect(await put(target, bytes)).toBe(200);
      // A retried send re-verifies the token; it must not republish the new bytes.
      const retry = await owner.client.request(`/api/rooms/${roomId}/messages`, {
        method: "POST",
        body,
      });
      expect(retry.status).toBe(200);
      const seen = await fetchBytes(member.client, url);
      expect(seen.status).toBe(200);
      expect(seen.body).toEqual(original);
    }
  });

  it("won't treat an unverified object at the published key as verified", async () => {
    const { owner, roomId } = await sharedRoom();
    const target = (await requestUpload(owner.client, `/api/rooms/${roomId}/uploads`))
      .data as UploadTarget;
    // What a client could leave behind with a presigned URL from before staging keys.
    const [payload] = target.token.split(".");
    const claim = JSON.parse(atob(payload!.replaceAll("-", "+").replaceAll("_", "/")));
    await env.MEDIA.put(claim.key, new Uint8Array(png.byteLength), { contentType: "image/png" });
    const sent = await owner.client.request(`/api/rooms/${roomId}/messages`, {
      method: "POST",
      body: { clientId: crypto.randomUUID(), attachment: { token: target.token } },
    });
    expect(sent.status).toBe(400);
  });

  it("rejects a send whose upload never happened", async () => {
    const { owner, roomId } = await sharedRoom();
    const target = (await requestUpload(owner.client, `/api/rooms/${roomId}/uploads`))
      .data as UploadTarget;
    const sent = await owner.client.request(`/api/rooms/${roomId}/messages`, {
      method: "POST",
      body: { clientId: crypto.randomUUID(), attachment: { token: target.token } },
    });
    expect(sent.status).toBe(400);
  });

  it("won't attach someone else's upload, or one from another room", async () => {
    const { owner, member, roomId } = await sharedRoom();
    const target = (await requestUpload(owner.client, `/api/rooms/${roomId}/uploads`))
      .data as UploadTarget;
    await put(target, png);
    const body = { clientId: crypto.randomUUID(), attachment: { token: target.token } };

    const stolen = await member.client.request(`/api/rooms/${roomId}/messages`, {
      method: "POST",
      body,
    });
    expect(stolen.status).toBe(403);

    const other = (
      await owner.client.request("/api/rooms", { method: "POST", body: { name: "Other" } })
    ).data;
    const moved = await owner.client.request(`/api/rooms/${other.id}/messages`, {
      method: "POST",
      body,
    });
    expect(moved.status).toBe(403);
  });

  it("rejects tampered tokens", async () => {
    const { owner, roomId } = await sharedRoom();
    const target = (await requestUpload(owner.client, `/api/rooms/${roomId}/uploads`))
      .data as UploadTarget;
    const [payload, signature] = target.token.split(".");
    const claim = JSON.parse(atob(payload!.replaceAll("-", "+").replaceAll("_", "/")));
    const forged = btoa(JSON.stringify({ ...claim, size: 10 ** 9 }))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "");
    const tampered = { ...target, url: `/api/uploads/${forged}.${signature}` };
    expect(await put(tampered, png)).toBe(400);
  });

  it("holds uploads to the authorized type and size", async () => {
    const { owner, roomId } = await sharedRoom();
    const target = (await requestUpload(owner.client, `/api/rooms/${roomId}/uploads`))
      .data as UploadTarget;
    expect(await put(target, png, { "Content-Type": "text/html" })).toBe(403);
    expect(await put(target, new Uint8Array([...png, 0]))).toBe(403);
  });

  // Images keeps EXIF when it writes JPEG, so JPEG is published as WebP.
  it.each([
    ["a JPEG", jpeg, "image/jpeg", "image/webp"],
    ["a PNG", png, "image/png", "image/png"],
    ["a WebP", webp, "image/webp", "image/webp"],
  ])("re-encodes %s without its metadata", async (_label, bytes, type, publishedType) => {
    expect(hasMetadata(bytes)).toBe(true);
    const { owner, member, roomId } = await sharedRoom();
    const sent = await sendImage(owner.client, roomId, undefined, bytes, type);
    expect(sent.status).toBe(201);
    const [attachment] = sent.data.attachments;
    const seen = await fetchBytes(member.client, attachment.url);
    expect(seen.headers.get("Content-Type")).toBe(publishedType);
    expect(hasMetadata(seen.body)).toBe(false);
    expect(attachment).toMatchObject({ contentType: publishedType, size: seen.body.byteLength });
  });

  it("keeps GIFs as GIFs", async () => {
    const { owner, member, roomId } = await sharedRoom();
    const sent = await sendImage(owner.client, roomId, undefined, gif, "image/gif");
    expect(sent.status).toBe(201);
    const seen = await fetchBytes(member.client, sent.data.attachments[0].url);
    expect(seen.headers.get("Content-Type")).toBe("image/gif");
    expect(new TextDecoder().decode(seen.body.subarray(0, 3))).toBe("GIF");
  });

  it("keeps the upload when it can't be decoded, so a fixed retry can still send it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { owner, roomId } = await sharedRoom();
    const target = (await requestUpload(owner.client, `/api/rooms/${roomId}/uploads`))
      .data as UploadTarget;
    // Passes the magic-byte check, then fails to decode.
    const broken = new Uint8Array(png.byteLength);
    broken.set(png.subarray(0, 8));
    expect(await put(target, broken)).toBe(200);
    const body = { clientId: crypto.randomUUID(), attachment: { token: target.token } };
    const failed = await owner.client.request(`/api/rooms/${roomId}/messages`, {
      method: "POST",
      body,
    });
    expect(failed.status).toBe(400);
    expect((await env.MEDIA.list(`attachments/${roomId}/`)).objects).toEqual([]);
    expect((await env.MEDIA.list(`uploads/attachments/${roomId}/`)).objects).toHaveLength(1);

    // The upload URL is still good: the browser uploads again, and the same send goes through.
    expect(await put(target, png)).toBe(200);
    const retry = await owner.client.request(`/api/rooms/${roomId}/messages`, {
      method: "POST",
      body,
    });
    expect(retry.status).toBe(201);
  });

  it("removes a deleted room's files from storage", async () => {
    const { owner, roomId } = await sharedRoom();
    await sendImage(owner.client, roomId);
    await owner.client.request(`/api/rooms/${roomId}`, { method: "DELETE" });
    expect((await env.MEDIA.list(`attachments/${roomId}/`)).objects).toEqual([]);
  });
});

describe("profile pictures", () => {
  async function setAvatar(client: TestClient) {
    const target = (await requestUpload(client, "/api/me/avatar/uploads")).data as UploadTarget;
    expect(await put(target, png)).toBe(200);
    return client.request("/api/me/avatar", { method: "PUT", body: { token: target.token } });
  }

  it("sets a picture that roommates can see and strangers can't", async () => {
    const { owner, member } = await sharedRoom();
    const set = await setAvatar(member.client);
    expect(set.status).toBe(200);
    const { avatarUrl } = set.data;
    expect(avatarUrl).toMatch(new RegExp(`^/api/users/${member.id}/avatar/[0-9a-f-]{36}$`));
    expect((await member.client.request("/api/me")).data.avatarUrl).toBe(avatarUrl);

    expect((await fetchBytes(owner.client, avatarUrl)).status).toBe(200);
    expect((await fetchBytes(member.client, avatarUrl)).status).toBe(200);
    const stranger = await signedInUser("Stranger");
    expect((await fetchBytes(stranger.client, avatarUrl)).status).toBe(404);
  });

  it("replaces and removes the picture, deleting old files", async () => {
    const { client, id } = await signedInUser("Changer");
    await setAvatar(client);
    await setAvatar(client);
    expect((await env.MEDIA.list(`avatars/${id}/`)).objects).toHaveLength(1);

    expect((await client.request("/api/me/avatar", { method: "DELETE" })).status).toBe(204);
    expect((await client.request("/api/me")).data.avatarUrl).toBeNull();
    expect((await env.MEDIA.list(`avatars/${id}/`)).objects).toEqual([]);
  });

  it("won't use an attachment upload as a profile picture", async () => {
    const { owner, roomId } = await sharedRoom();
    const target = (await requestUpload(owner.client, `/api/rooms/${roomId}/uploads`))
      .data as UploadTarget;
    await put(target, png);
    const response = await owner.client.request("/api/me/avatar", {
      method: "PUT",
      body: { token: target.token },
    });
    expect(response.status).toBe(400);
  });
});

describe("room pictures", () => {
  it("lets the owner set the picture and members view it", async () => {
    const { owner, member, roomId } = await sharedRoom();
    expect((await requestUpload(member.client, `/api/rooms/${roomId}/avatar/uploads`)).status).toBe(
      403,
    );

    const target = (await requestUpload(owner.client, `/api/rooms/${roomId}/avatar/uploads`))
      .data as UploadTarget;
    await put(target, png);
    const set = await owner.client.request(`/api/rooms/${roomId}/avatar`, {
      method: "PUT",
      body: { token: target.token },
    });
    expect(set.status).toBe(200);
    expect(
      await env.MEDIA.head(`rooms/${roomId}/avatar/${set.data.avatarUrl.split("=").pop()}`),
    ).not.toBeNull();

    const room = (await member.client.request(`/api/rooms/${roomId}`)).data;
    expect(room.avatarUrl).toBe(set.data.avatarUrl);
    expect((await fetchBytes(member.client, room.avatarUrl)).status).toBe(200);
    const outsider = await signedInUser("Outsider");
    expect((await fetchBytes(outsider.client, room.avatarUrl)).status).toBe(404);

    // Only the owner can remove it.
    expect(
      (await member.client.request(`/api/rooms/${roomId}/avatar`, { method: "DELETE" })).status,
    ).toBe(403);
    expect(
      (await owner.client.request(`/api/rooms/${roomId}/avatar`, { method: "DELETE" })).status,
    ).toBe(204);
    expect((await member.client.request(`/api/rooms/${roomId}`)).data.avatarUrl).toBeNull();
    expect((await env.MEDIA.list(`rooms/${roomId}/`)).objects).toEqual([]);
  });

  it("never lets an unverified upload replace the current picture", async () => {
    const { owner, member, roomId } = await sharedRoom();
    const path = `/api/rooms/${roomId}/avatar`;
    const first = (await requestUpload(owner.client, `${path}/uploads`)).data as UploadTarget;
    await put(first, png);
    const { avatarUrl } = (
      await owner.client.request(path, { method: "PUT", body: { token: first.token } })
    ).data;
    const before = await fetchBytes(member.client, avatarUrl);

    // An upload that is never confirmed, and one that fails verification.
    const skipped = (await requestUpload(owner.client, `${path}/uploads`)).data as UploadTarget;
    await put(skipped, new Uint8Array(png.byteLength));
    const bad = (await requestUpload(owner.client, `${path}/uploads`)).data as UploadTarget;
    await put(bad, new Uint8Array(png.byteLength));
    expect(
      (await owner.client.request(path, { method: "PUT", body: { token: bad.token } })).status,
    ).toBe(400);

    expect((await member.client.request(`/api/rooms/${roomId}`)).data.avatarUrl).toBe(avatarUrl);
    const after = await fetchBytes(member.client, avatarUrl);
    expect(after.status).toBe(200);
    expect(after.body).toEqual(before.body);

    // The skipped upload is swept; the current picture stays.
    await sweepOrphanedUploads(env, Date.now() + 2 * 60 * 60 * 1000);
    const keys = (await env.MEDIA.list(`rooms/${roomId}/`)).objects.map((o) => o.key);
    expect(keys).toEqual([`rooms/${roomId}/avatar/${avatarUrl.split("=").pop()}`]);
  });

  it("still serves a picture stored before keys were versioned", async () => {
    const { owner, member, roomId } = await sharedRoom();
    await env.MEDIA.put(`rooms/${roomId}/avatar`, png, { contentType: "image/png" });
    await env.DB.prepare(`update "room" set "avatarVersion" = 'legacy' where "id" = ?`)
      .bind(roomId)
      .run();
    const { avatarUrl } = (await member.client.request(`/api/rooms/${roomId}`)).data;
    expect((await fetchBytes(member.client, avatarUrl)).status).toBe(200);
    await sweepOrphanedUploads(env, Date.now() + 2 * 60 * 60 * 1000);
    expect(await env.MEDIA.head(`rooms/${roomId}/avatar`)).not.toBeNull();

    expect(
      (await owner.client.request(`/api/rooms/${roomId}/avatar`, { method: "DELETE" })).status,
    ).toBe(204);
    expect(await env.MEDIA.head(`rooms/${roomId}/avatar`)).toBeNull();
  });
});

describe("upload signing", () => {
  it("presigns a direct S3 upload to the staging key when there's a bucket", async () => {
    const { client, id } = await signedInUser("Signer", {
      MEDIA: s3Store("baleh-media-test", "us-east-1"),
    });
    const target = (await requestUpload(client, "/api/me/avatar/uploads")).data as UploadTarget;
    const url = new URL(target.url);
    expect(url.host).toMatch(/^baleh-media-test\.s3\.(us-east-1\.)?amazonaws\.com$/);
    expect(url.pathname).toMatch(new RegExp(`^/uploads/avatars/${id}/[0-9a-f-]{36}$`));
    expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toContain("content-type");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(target.headers).toEqual({ "Content-Type": "image/png" });

    // With a bucket, the local upload route is closed.
    const local = await client.request(`/api/uploads/${encodeURIComponent(target.token)}`, {
      method: "PUT",
      headers: { "Content-Type": "image/png" },
    });
    expect(local.status).toBe(404);
  });

  it("never falls back to proxying uploads in production", async () => {
    const { client } = await signedInUser("Prod");
    client.env.ENVIRONMENT = "production";
    expect((await requestUpload(client, "/api/me/avatar/uploads")).status).toBe(503);
  });
});

describe("orphaned upload sweep", () => {
  it("deletes old uploads nothing points at, and keeps used ones", async () => {
    const { owner, roomId } = await sharedRoom();
    const sent = await sendImage(owner.client, roomId);
    const unsent = (await requestUpload(owner.client, `/api/rooms/${roomId}/uploads`))
      .data as UploadTarget;
    expect(await put(unsent, png)).toBe(200);

    const avatar = (await requestUpload(owner.client, "/api/me/avatar/uploads"))
      .data as UploadTarget;
    expect(await put(avatar, png)).toBe(200);
    await owner.client.request("/api/me/avatar", { method: "PUT", body: { token: avatar.token } });
    const unsetAvatar = (await requestUpload(owner.client, "/api/me/avatar/uploads"))
      .data as UploadTarget;
    expect(await put(unsetAvatar, png)).toBe(200);

    const keys = async (prefix: string) =>
      (await env.MEDIA.list(prefix)).objects.map((object) => object.key);
    const ownerId = (await owner.client.request("/api/me")).data.id as string;

    // Fresh uploads might still be claimed.
    await sweepOrphanedUploads(env);
    expect(await keys(`attachments/${roomId}/`)).toHaveLength(1);
    expect(await keys(`uploads/attachments/${roomId}/`)).toHaveLength(1);
    expect(await keys(`avatars/${ownerId}/`)).toHaveLength(1);
    expect(await keys(`uploads/avatars/${ownerId}/`)).toHaveLength(1);

    await sweepOrphanedUploads(env, Date.now() + 2 * 60 * 60 * 1000);
    expect(await keys(`attachments/${roomId}/`)).toEqual([
      `attachments/${roomId}/${sent.data.id}/${sent.data.attachments[0].id}`,
    ]);
    const profile = await owner.client.request("/api/me");
    const [kept] = await keys(`avatars/${ownerId}/`);
    expect(profile.data.avatarUrl).toBe(`/api/users/${ownerId}/avatar/${kept!.split("/").pop()}`);
    expect(await keys(`avatars/${ownerId}/`)).toHaveLength(1);
    expect(await keys("uploads/")).toEqual([]);
  });
});
