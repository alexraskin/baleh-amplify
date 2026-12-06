import { voiceDuration, VOICE_MAX_BYTES } from "../shared/voice.ts";
import { AwsClient } from "aws4fetch";

import {
  mediaProblem,
  type ImageType,
  type MediaPurpose,
  type UploadTarget,
} from "../shared/media.ts";
import { HttpError } from "./http.ts";

/*
 * R2 media: upload authorization, verification and authenticated serving.
 *
 * Uploads never pass through the Worker in production. The Worker signs a
 * short-lived R2 URL for one object key, content type and size; the browser
 * PUTs straight to R2; then the API checks the object before recording it.
 * The bucket stays private: everything is read back through member-checked
 * routes.
 *
 * Object keys:
 *   avatars/{userId}/{imageId}
 *   rooms/{roomId}/avatar/{version}
 *   attachments/{roomId}/{messageId}/{attachmentId}
 *
 * Clients only ever write to a staging copy, uploads/{key}. The presigned URL
 * stays usable until it expires, so verification reads the staged bytes once,
 * checks them, and writes a re-encoded copy (no EXIF) to the published key, which
 * no client can write. Overwriting the staged copy afterwards changes nothing.
 */

export const MEDIA_BUCKET = "baleh-media";
const UPLOAD_TTL_SECONDS = 5 * 60;

/** Where the client uploads an object before it's verified and published. */
export const stagingKey = (key: string) => `uploads/${key}`;

/** S3 API credentials for presigning: keys are secrets, the account id a var. Keys are absent in dev and tests. */
type MediaEnv = Env & {
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
};

/** What an upload token authorizes. Everything here was decided by the server. */
export interface UploadClaim {
  purpose: MediaPurpose;
  key: string;
  userId: string;
  contentType: string;
  size: number;
  /** Epoch milliseconds. */
  expiresAt: number;
  roomId?: string;
  messageId?: string;
  /** The attachment id, avatar image id or room avatar version. */
  objectId: string;
}

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function fromBase64url(text: string) {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function hmacKey(env: Env) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(`media-upload:${env.BETTER_AUTH_SECRET}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function signClaim(env: Env, claim: UploadClaim) {
  const payload = base64url(encoder.encode(JSON.stringify(claim)));
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(env), encoder.encode(payload));
  return `${payload}.${base64url(new Uint8Array(signature))}`;
}

/** The claim inside a token, if it's ours, recent and (when given) for this purpose. */
export async function readClaim(env: Env, token: string, purpose?: MediaPurpose) {
  const [payload = "", signature = ""] = token.split(".");
  let claim: UploadClaim;
  try {
    const valid = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(env),
      fromBase64url(signature),
      encoder.encode(payload),
    );
    if (!valid) throw new Error("Bad signature");
    claim = JSON.parse(new TextDecoder().decode(fromBase64url(payload))) as UploadClaim;
  } catch {
    throw new HttpError(400, "Invalid upload");
  }
  if (purpose && claim.purpose !== purpose) throw new HttpError(400, "Invalid upload");
  if (claim.expiresAt < Date.now() - UPLOAD_TTL_SECONDS * 1000) {
    // Verification may come a little after the upload window closes, not long after.
    throw new HttpError(400, "Upload expired");
  }
  return claim;
}

/** Validates the file, then signs an upload for a server-chosen key. */
export async function createUpload(
  env: MediaEnv,
  fields: Omit<UploadClaim, "expiresAt">,
): Promise<UploadTarget> {
  const problem = mediaProblem(fields.purpose, fields.contentType, fields.size);
  if (problem) throw new HttpError(400, problem);

  const claim: UploadClaim = { ...fields, expiresAt: Date.now() + UPLOAD_TTL_SECONDS * 1000 };
  const token = await signClaim(env, claim);
  const headers = { "Content-Type": claim.contentType };
  const expiresAt = new Date(claim.expiresAt).toISOString();

  if (env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && env.R2_ACCOUNT_ID) {
    return { token, url: await presign(env, claim), headers, expiresAt };
  }
  // Without S3 credentials (dev, tests) the Worker stands in for R2, guarded by the token.
  if (env.ENVIRONMENT === "production") throw new HttpError(503, "Uploads aren't configured");
  return { token, url: `/api/uploads/${encodeURIComponent(token)}`, headers, expiresAt };
}

/** A presigned R2 PUT bound to the key, content type and size. */
export async function presign(env: MediaEnv, claim: UploadClaim) {
  const client = new AwsClient({
    accessKeyId: env.R2_ACCESS_KEY_ID!,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY!,
    service: "s3",
    region: "auto",
  });
  const url = new URL(
    `https://${env.R2_ACCOUNT_ID!}.r2.cloudflarestorage.com/${MEDIA_BUCKET}/${stagingKey(claim.key)}`,
  );
  url.searchParams.set("X-Amz-Expires", String(UPLOAD_TTL_SECONDS));
  const signed = await client.sign(
    new Request(url, {
      method: "PUT",
      headers: { "Content-Type": claim.contentType, "Content-Length": String(claim.size) },
    }),
    { aws: { signQuery: true, allHeaders: true } },
  );
  return signed.url;
}

/** Dev and test stand-in for a presigned PUT. Production never routes uploads here. */
export async function localUpload(request: Request, env: MediaEnv, token: string) {
  if (env.ENVIRONMENT === "production") throw new HttpError(404, "Not found");
  const claim = await readClaim(env, token);
  if (claim.expiresAt < Date.now()) throw new HttpError(403, "Upload expired");
  if (request.headers.get("Content-Type") !== claim.contentType) {
    throw new HttpError(403, "Content type doesn't match the upload");
  }
  const body = await request.arrayBuffer();
  if (body.byteLength !== claim.size) throw new HttpError(403, "Size doesn't match the upload");
  await env.MEDIA.put(stagingKey(claim.key), body, {
    httpMetadata: { contentType: claim.contentType },
  });
  return new Response(null, { status: 200 });
}

const signatures: Record<string, (bytes: Uint8Array) => boolean> = {
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/png": (b) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v),
  "image/gif": (b) => ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a",
  "image/webp": (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP",
};

function ascii(bytes: Uint8Array, start: number, end: number) {
  return String.fromCharCode(...bytes.subarray(start, end));
}

/** What a verified upload was published as. Re-encoding changes the size, and JPEG to WebP. */
export interface PublishedImage {
  contentType: string;
  size: number;
}

/**
 * Checks the staged upload is what was authorized: present, the signed size and
 * type, and really that kind of file. Then publishes a re-encoded copy of the bytes
 * checked, so nothing written to the staging key later can reach the published one.
 * Once published, an object is never replaced, so retries are no-ops.
 */
// ponytail: two finalizations racing before either publishes can each write their own
// verified bytes, last one wins. Both are valid images from the same uploader; an R2
// conditional put would close it if that ever matters.
export async function verifyUpload(env: Env, claim: UploadClaim): Promise<PublishedImage> {
  // The marker, not mere existence: before staging, clients wrote published keys directly.
  const published = await env.MEDIA.head(claim.key);
  if (published?.customMetadata?.verified === "1") {
    return {
      contentType: published.httpMetadata?.contentType ?? claim.contentType,
      size: published.size,
    };
  }
  const staged = stagingKey(claim.key);
  const object = await env.MEDIA.get(staged);
  if (!object) throw new HttpError(400, "Upload not found. Try again.");
  const bytes = new Uint8Array(await object.arrayBuffer());
  const valid =
    bytes.byteLength === claim.size &&
    object.httpMetadata?.contentType === claim.contentType &&
    signatures[claim.contentType]?.(bytes) === true;
  if (!valid) {
    await env.MEDIA.delete(staged);
    throw new HttpError(400, "That file isn't a valid image.");
  }
  let clean: PublishedImage & { bytes: Uint8Array };
  try {
    clean = await reencode(env, bytes, claim.contentType as ImageType);
  } catch (error) {
    // A file Images can't decode and an Images outage look alike, so keep the staged
    // copy: a retry can still succeed, and the sweeper removes it otherwise.
    console.error("Image re-encode failed", claim.key, error);
    throw new HttpError(400, "That file isn't a valid image.");
  }
  await env.MEDIA.put(claim.key, clean.bytes, {
    httpMetadata: { contentType: clean.contentType },
    customMetadata: { verified: "1", clean: CLEANED },
  });
  await deleteObject(env, staged);
  return { contentType: clean.contentType, size: clean.size };
}

/** Marks objects re-encoded the current way. "1" was JPEG to JPEG, which kept EXIF. */
const CLEANED = "2";

/**
 * What each type is re-encoded as. Images keeps EXIF, GPS included, when it writes JPEG
 * (its `metadata` option is ignored), so JPEG becomes WebP; the rest keep their format.
 */
const cleanType: Record<ImageType, ImageType> = {
  "image/jpeg": "image/webp",
  "image/png": "image/png",
  "image/webp": "image/webp",
  "image/gif": "image/gif",
};

/**
 * Decodes and re-encodes an image, applying EXIF rotation and dropping metadata: EXIF
 * (GPS, camera, times), XMP and comments. Animations are kept; Images flattens them
 * unless `anim` is set, whatever its docs say the default is, and rejects `anim` for
 * anything but GIF and WebP output.
 */
async function reencode(env: Env, bytes: Uint8Array, contentType: ImageType) {
  const format = cleanType[contentType];
  const result = await env.IMAGES.input(new Blob([bytes]).stream()).output({
    format,
    ...(format !== "image/png" && { anim: true }),
  });
  const clean = new Uint8Array(await new Response(result.image()).arrayBuffer());
  return { bytes: clean, contentType: format, size: clean.byteLength };
}

/**
 * Re-encodes images published before uploads were, a few per cron run, so their EXIF
 * stops being served. Bytes Images can't handle are marked and left as they are.
 */
// ponytail: delete once a run finds nothing left to clean; it lists every object each run.
export async function cleanPublishedMedia(env: Env, limit = 50) {
  let cleaned = 0;
  for (const prefix of ["attachments/", "avatars/", "rooms/"]) {
    let cursor: string | undefined;
    do {
      const page = await env.MEDIA.list({
        prefix,
        cursor,
        include: ["httpMetadata", "customMetadata"],
      });
      cursor = page.truncated ? page.cursor : undefined;
      for (const listed of page.objects) {
        const marker = listed.customMetadata?.clean;
        if (marker === CLEANED || marker === "failed") continue;
        if (cleaned >= limit) return cleaned;
        cleaned++;
        await cleanObject(env, listed);
      }
    } while (cursor);
  }
  return cleaned;
}

async function cleanObject(env: Env, listed: R2Object) {
  const object = await env.MEDIA.get(listed.key);
  if (!object) return;
  const bytes = new Uint8Array(await object.arrayBuffer());
  const contentType = object.httpMetadata?.contentType ?? "";
  let clean: Awaited<ReturnType<typeof reencode>> | null = null;
  if (signatures[contentType]?.(bytes)) {
    try {
      clean = await reencode(env, bytes, contentType as ImageType);
    } catch (error) {
      console.error("Image re-encode failed", listed.key, error);
    }
  }
  // Only if unchanged since read; keeps "verified" as it was, so this never vouches for a file.
  const written = await env.MEDIA.put(listed.key, clean?.bytes ?? bytes, {
    onlyIf: { etagMatches: object.etag },
    httpMetadata: { ...object.httpMetadata, ...(clean && { contentType: clean.contentType }) },
    customMetadata: { ...object.customMetadata, clean: clean ? CLEANED : "failed" },
  });
  if (written && clean && listed.key.startsWith("attachments/")) {
    await env.DB.prepare(
      `update "attachment" set "contentType" = ?, "fileSize" = ? where "objectKey" = ?`,
    )
      .bind(clean.contentType, clean.size, listed.key)
      .run();
  }
}

/** Streams a private object to an already-authorized caller. */
export async function serveObject(env: Env, key: string, cacheSeconds = 86_400) {
  const object = await env.MEDIA.get(key);
  if (!object) throw new HttpError(404, "Not found");
  const contentType = object.httpMetadata?.contentType ?? "";
  return new Response(object.body, {
    headers: {
      // Only types we accept are served as themselves; nothing here can run script.
      "Content-Type": signatures[contentType] ? contentType : "application/octet-stream",
      "Content-Length": String(object.size),
      "Content-Disposition": "inline",
      "Cache-Control": `private, max-age=${cacheSeconds}`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      ETag: object.httpEtag,
    },
  });
}

export async function deleteObject(env: Env, key: string | null | undefined) {
  if (!key) return;
  try {
    await env.MEDIA.delete(key);
  } catch (error) {
    console.error("Media delete failed", key, error);
  }
}

/** Removes everything under a prefix, e.g. a deleted room's files. Best effort. */
export async function deletePrefix(env: Env, prefix: string) {
  try {
    let cursor: string | undefined;
    do {
      const page = await env.MEDIA.list({ prefix, cursor });
      if (page.objects.length > 0) await env.MEDIA.delete(page.objects.map((o) => o.key));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  } catch (error) {
    console.error("Media cleanup failed", prefix, error);
  }
}

/**
 * Upload tokens are dead 10 minutes after issue (readClaim), so an object this old that
 * nothing points at can never be claimed.
 */
const ORPHAN_AFTER_MS = 60 * 60 * 1000;

/**
 * Deletes uploads that were never used: an attachment whose message was never sent, or an
 * avatar never set (or since replaced). Runs from the cron trigger.
 */
// ponytail: lists the whole attachments/, avatars/ and rooms/ prefixes every run. Fine for thousands
// of objects; past that, record issued uploads in D1 and sweep that table instead.
export async function sweepOrphanedUploads(env: Env, now = Date.now()) {
  const cutoff = now - ORPHAN_AFTER_MS;
  let deleted = 0;
  // Nothing in D1 points at uploads/, so every old staged object there goes.
  for (const prefix of ["attachments/", "avatars/", "rooms/", "uploads/", "voice/"]) {
    let cursor: string | undefined;
    do {
      const page = await env.MEDIA.list({ prefix, cursor });
      cursor = page.truncated ? page.cursor : undefined;
      const old = page.objects
        .filter((o) => o.uploaded.getTime() < cutoff)
        .map((o) => o.key)
        // Legacy rooms/{roomId}/avatar keys predate versioning; their room owns them.
        .filter((key) => !/^rooms\/[^/]+\/avatar$/.test(key));
      if (old.length === 0) continue;
      const { results } = await env.DB.prepare(
        `select value as "key" from json_each(?1)
         where value in (select "objectKey" from "attachment")
            or value in (select "objectKey" from "messageTranscription")
            or value in (select "avatarKey" from "user" where "avatarKey" is not null)
            or value in (select 'rooms/' || "id" || '/avatar/' || "avatarVersion" from "room"
                         where "avatarVersion" is not null)`,
      )
        .bind(JSON.stringify(old))
        .all<{ key: string }>();
      const used = new Set(results.map((row) => row.key));
      const orphans = old.filter((key) => !used.has(key));
      if (orphans.length > 0) {
        await env.MEDIA.delete(orphans);
        deleted += orphans.length;
      }
    } while (cursor);
  }
  return deleted;
}

/** Every R2 object a room owns: its avatar and its attachments, staged or published. */
export async function deleteRoomMedia(env: Env, roomId: string) {
  for (const prefix of [`rooms/${roomId}/`, `attachments/${roomId}/`, `voice/${roomId}/`]) {
    await deletePrefix(env, prefix);
    await deletePrefix(env, stagingKey(prefix));
  }
}

/** Validate the actual samples before AI can read them. Published keys are immutable. */
export async function verifyVoiceUpload(env: Env, claim: UploadClaim) {
  if (claim.purpose !== "voice") throw new HttpError(400, "Invalid upload");
  if ((await env.MEDIA.head(claim.key))?.customMetadata?.verified === "voice") return;
  const staged = stagingKey(claim.key);
  const object = await env.MEDIA.get(staged);
  if (!object) throw new HttpError(400, "Upload not found. Try again.");
  if (
    object.size !== claim.size ||
    object.size > VOICE_MAX_BYTES ||
    object.httpMetadata?.contentType !== "audio/wav"
  ) {
    await env.MEDIA.delete(staged);
    throw new HttpError(400, "Use a valid recording of at most 60 seconds.");
  }
  const bytes = new Uint8Array(await object.arrayBuffer());
  try {
    voiceDuration(bytes);
  } catch {
    await env.MEDIA.delete(staged);
    throw new HttpError(400, "Use a valid recording of at most 60 seconds.");
  }
  await env.MEDIA.put(claim.key, bytes, {
    onlyIf: { etagDoesNotMatch: "*" },
    httpMetadata: { contentType: "audio/wav" },
    customMetadata: { verified: "voice" },
  });
  await env.MEDIA.delete(staged);
}
