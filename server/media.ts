import {
  mediaProblem,
  type ImageType,
  type MediaPurpose,
  type UploadTarget,
} from "../shared/media.ts";
import { voiceDuration, VOICE_MAX_BYTES } from "../shared/voice.ts";
import { HttpError } from "./http.ts";
import type { Env } from "./platform/env.ts";

/*
 * S3 media: upload authorization, verification and authenticated serving.
 *
 * Uploads never pass through the server in production. The server signs a short-lived S3
 * URL for one object key, content type and size; the browser PUTs straight to S3; then the
 * API checks the object before recording it. The bucket stays private: everything is read
 * back through member-checked routes.
 *
 * Object keys:
 *   avatars/{userId}/{imageId}
 *   rooms/{roomId}/avatar/{version}
 *   attachments/{roomId}/{messageId}/{attachmentId}
 *   voice/{roomId}/{messageId}/{attachmentId}
 *
 * Clients only ever write to a staging copy, uploads/{key}. The presigned URL stays usable
 * until it expires, so verification reads the staged bytes once, checks them, and writes a
 * re-encoded copy (no EXIF) to the published key, which no client can write. Overwriting
 * the staged copy afterwards changes nothing.
 */

const UPLOAD_TTL_SECONDS = 5 * 60;

/** Where the client uploads an object before it's verified and published. */
export const stagingKey = (key: string) => `uploads/${key}`;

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

function hmacKey(env: Env) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(`media-upload:${env.SIGNING_SECRET}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function signClaim(env: Env, claim: UploadClaim) {
  const payload = Buffer.from(JSON.stringify(claim)).toString("base64url");
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(env), encoder.encode(payload));
  return `${payload}.${Buffer.from(signature).toString("base64url")}`;
}

/** The claim inside a token, if it's ours, recent and (when given) for this purpose. */
export async function readClaim(env: Env, token: string, purpose?: MediaPurpose) {
  const [payload = "", signature = ""] = token.split(".");
  let claim: UploadClaim;
  try {
    const valid = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(env),
      Buffer.from(signature, "base64url"),
      encoder.encode(payload),
    );
    if (!valid) throw new Error("Bad signature");
    claim = JSON.parse(Buffer.from(payload, "base64url").toString()) as UploadClaim;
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
  env: Env,
  fields: Omit<UploadClaim, "expiresAt">,
): Promise<UploadTarget> {
  const problem = mediaProblem(fields.purpose, fields.contentType, fields.size);
  if (problem) throw new HttpError(400, problem);

  const claim: UploadClaim = { ...fields, expiresAt: Date.now() + UPLOAD_TTL_SECONDS * 1000 };
  const token = await signClaim(env, claim);
  const headers = { "Content-Type": claim.contentType };
  const expiresAt = new Date(claim.expiresAt).toISOString();

  if (env.MEDIA.presigns) {
    const url = await env.MEDIA.presignPut(
      stagingKey(claim.key),
      claim.contentType,
      claim.size,
      UPLOAD_TTL_SECONDS,
    );
    return { token, url, headers, expiresAt };
  }
  // Without a bucket (local dev, tests) the server stands in for S3, guarded by the token.
  if (env.ENVIRONMENT !== "development") throw new HttpError(503, "Uploads aren't configured");
  return { token, url: `/api/uploads/${encodeURIComponent(token)}`, headers, expiresAt };
}

/** Local stand-in for a presigned PUT. Deployed environments never route uploads here. */
export async function localUpload(request: Request, env: Env, token: string) {
  if (env.MEDIA.presigns) throw new HttpError(404, "Not found");
  const claim = await readClaim(env, token);
  if (claim.expiresAt < Date.now()) throw new HttpError(403, "Upload expired");
  if (request.headers.get("Content-Type") !== claim.contentType) {
    throw new HttpError(403, "Content type doesn't match the upload");
  }
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength !== claim.size) throw new HttpError(403, "Size doesn't match the upload");
  await env.MEDIA.put(stagingKey(claim.key), body, { contentType: claim.contentType });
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
 * Checks the staged upload is what was authorized: present, the signed size and type, and
 * really that kind of file. Then publishes a re-encoded copy of the bytes checked, so
 * nothing written to the staging key later can reach the published one. Once published, an
 * object is never replaced, so retries are no-ops.
 */
export async function verifyUpload(env: Env, claim: UploadClaim): Promise<PublishedImage> {
  const published = await env.MEDIA.head(claim.key);
  if (published?.metadata.verified === "1") {
    return { contentType: published.contentType ?? claim.contentType, size: published.size };
  }
  const staged = stagingKey(claim.key);
  const object = await env.MEDIA.get(staged);
  if (!object) throw new HttpError(400, "Upload not found. Try again.");
  const bytes = await object.bytes();
  const valid =
    bytes.byteLength === claim.size &&
    object.contentType === claim.contentType &&
    signatures[claim.contentType]?.(bytes) === true;
  if (!valid) {
    await env.MEDIA.delete(staged);
    throw new HttpError(400, "That file isn't a valid image.");
  }
  let clean: PublishedImage & { bytes: Uint8Array };
  try {
    clean = await reencode(bytes, claim.contentType as ImageType);
  } catch (error) {
    // Keep the staged copy: a retry can still succeed, and the sweep removes it otherwise.
    console.error("Image re-encode failed", claim.key, error);
    throw new HttpError(400, "That file isn't a valid image.");
  }
  await env.MEDIA.put(claim.key, clean.bytes, {
    contentType: clean.contentType,
    metadata: { verified: "1" },
  });
  await deleteObject(env, staged);
  return { contentType: clean.contentType, size: clean.size };
}

/** What each type is re-encoded as: JPEG becomes WebP, the rest keep their format. */
const cleanType: Record<ImageType, ImageType> = {
  "image/jpeg": "image/webp",
  "image/png": "image/png",
  "image/webp": "image/webp",
  "image/gif": "image/gif",
};

/**
 * Decodes and re-encodes an image, applying EXIF rotation and dropping metadata: EXIF (GPS,
 * camera, times), XMP and comments. Animations are kept for GIF and WebP.
 */
async function reencode(bytes: Uint8Array, contentType: ImageType) {
  const format = cleanType[contentType];
  const animated = format === "image/gif" || format === "image/webp";
  // Loaded on first use, so a missing native build only affects image uploads.
  const { default: sharp } = await import("sharp");
  // sharp drops all metadata unless asked to keep it; rotate() applies the EXIF orientation.
  let image = sharp(bytes, { animated, limitInputPixels: 50_000_000 }).rotate();
  if (format === "image/webp") image = image.webp({ quality: 85 });
  else if (format === "image/png") image = image.png();
  else image = image.gif();
  const clean = new Uint8Array(await image.toBuffer());
  return { bytes: clean, contentType: format, size: clean.byteLength };
}

/**
 * Streams a private object to an already-authorized caller. Without `cacheSeconds` (attachments,
 * voice) nothing is cached, so a signed-out or removed member's browser keeps no copy.
 */
export async function serveObject(env: Env, key: string, cacheSeconds?: number) {
  const object = await env.MEDIA.get(key);
  if (!object) throw new HttpError(404, "Not found");
  const contentType = object.contentType ?? "";
  const playable = signatures[contentType] || contentType === "audio/wav";
  return new Response(object.body, {
    headers: {
      // Only types we accept are served as themselves; nothing here can run script.
      "Content-Type": playable ? contentType : "application/octet-stream",
      "Content-Length": String(object.size),
      "Content-Disposition": "inline",
      "Cache-Control": cacheSeconds ? `private, max-age=${cacheSeconds}` : "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      ETag: object.etag,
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
      const page = await env.MEDIA.list(prefix, cursor);
      if (page.objects.length > 0) await env.MEDIA.delete(page.objects.map((o) => o.key));
      cursor = page.cursor;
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
 * avatar never set (or since replaced). Runs from the scheduled sweep.
 */
// ponytail: lists the whole prefixes every run. Fine for thousands of objects; past that,
// record issued uploads in the database and sweep that table instead.
export async function sweepOrphanedUploads(env: Env, now = Date.now()) {
  const cutoff = now - ORPHAN_AFTER_MS;
  let deleted = 0;
  // Nothing in the database points at uploads/, so every old staged object there goes.
  for (const prefix of ["attachments/", "avatars/", "rooms/", "uploads/", "voice/"]) {
    let cursor: string | undefined;
    do {
      const page = await env.MEDIA.list(prefix, cursor);
      cursor = page.cursor;
      const old = page.objects.filter((o) => o.uploaded.getTime() < cutoff).map((o) => o.key);
      if (old.length === 0) continue;
      const { results } = await env.DB.prepare(
        `select value as "key" from jsonb_array_elements_text(?1::jsonb) as j(value)
         where value in (select "objectKey" from "attachment")
            or value in (select "objectKey" from "messageTranscription")
            or value in (select "avatarKey" from "user" where "avatarKey" is not null)
            or value in (select 'rooms/' || "id" || '/avatar/' || "avatarVersion" from "room"
                         where "avatarVersion" is not null)
            -- A picture from before versioned keys, still served (routes/media.ts).
            or value in (select 'rooms/' || "id" || '/avatar' from "room"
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

/** Every object a room owns: its avatar and its attachments, staged or published. */
export async function deleteRoomMedia(env: Env, roomId: string) {
  for (const prefix of [`rooms/${roomId}/`, `attachments/${roomId}/`, `voice/${roomId}/`]) {
    await deletePrefix(env, prefix);
    await deletePrefix(env, stagingKey(prefix));
  }
}

/** Validate the actual samples before anything reads them. Published keys are immutable. */
export async function verifyVoiceUpload(env: Env, claim: UploadClaim) {
  if (claim.purpose !== "voice") throw new HttpError(400, "Invalid upload");
  if ((await env.MEDIA.head(claim.key))?.metadata.verified === "voice") return;
  const staged = stagingKey(claim.key);
  const object = await env.MEDIA.get(staged);
  if (!object) throw new HttpError(400, "Upload not found. Try again.");
  if (
    object.size !== claim.size ||
    object.size > VOICE_MAX_BYTES ||
    object.contentType !== "audio/wav"
  ) {
    await env.MEDIA.delete(staged);
    throw new HttpError(400, "Use a valid recording of at most 60 seconds.");
  }
  const bytes = await object.bytes();
  try {
    voiceDuration(bytes);
  } catch {
    await env.MEDIA.delete(staged);
    throw new HttpError(400, "Use a valid recording of at most 60 seconds.");
  }
  await env.MEDIA.put(claim.key, bytes, {
    ifNoneMatch: true,
    contentType: "audio/wav",
    metadata: { verified: "voice" },
  });
  await env.MEDIA.delete(staged);
}
