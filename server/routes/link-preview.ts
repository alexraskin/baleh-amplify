import type { LinkPreview } from "../../shared/messages.ts";
import { splitLinks } from "../../shared/text.ts";
import type { Auth } from "../auth.ts";
import { HttpError, json } from "../http.ts";
import { appOrigins } from "../origins.ts";
import { requireMembership } from "../rooms.ts";
import { messageAad, readText } from "../sealed.ts";
import { assertWithinRateLimit, requireUser } from "../session.ts";

/*
 * Title and description of the first link in a message, fetched by the Worker so the
 * viewer's IP never reaches the linked site. The URL always comes from the stored
 * message, never the request, so this isn't an open proxy. Text only: images would
 * either leak viewers' IPs or need proxying and re-encoding. Nothing is stored.
 */

const MAX_BYTES = 256 * 1024;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 5000;
const TITLE_LENGTH = 200;
const DESCRIPTION_LENGTH = 300;

/** Public http(s) on the default port, no credentials, not an IP or internal name, not us. */
export function isFetchable(url: URL, env: Env): boolean {
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.port || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  // WHATWG URL normalizes every IPv4 spelling (0x7f.1, 2130706433) to dotted decimal.
  if (host.startsWith("[") || /^[\d.]+$/.test(host)) return false;
  if (!host.includes(".") || /\.(localhost|local|internal|arpa|home|lan)\.?$/.test(host)) {
    return false;
  }
  return !appOrigins(env).some((origin) => new URL(origin).hostname === host);
}

/** Follows redirects by hand so every hop is checked. */
async function fetchPage(start: URL, env: Env): Promise<Response | null> {
  let url = start;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isFetchable(url, env)) return null;
    const response = await fetch(url, {
      redirect: "manual",
      signal,
      headers: { Accept: "text/html", "User-Agent": "Mozilla/5.0 (compatible; LinkPreview)" },
    });
    const location = response.headers.get("Location");
    if (response.status < 300 || response.status >= 400 || !location) return response;
    await response.body?.cancel();
    url = new URL(location, url);
  }
  return null;
}

async function readCapped(body: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  await reader.cancel();
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes.subarray(0, MAX_BYTES);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Entity-decodes, collapses whitespace, strips control characters, truncates. */
function clean(value: string | undefined, length: number): string | null {
  if (!value) return null;
  const text = value
    .replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (entity, name: string) => {
      if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? entity;
      const code =
        name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : +name.slice(1);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    // oxlint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  const chars = Array.from(text);
  return chars.length > length ? `${chars.slice(0, length - 1).join("")}…` : text;
}

export async function extractPreview(html: Uint8Array): Promise<Omit<LinkPreview, "url"> | null> {
  const meta: Record<string, string> = {};
  let title = "";
  const rewriter = new HTMLRewriter()
    .on("meta", {
      element(element) {
        const key = (
          element.getAttribute("property") ?? element.getAttribute("name")
        )?.toLowerCase();
        const content = element.getAttribute("content");
        if (key && content && !(key in meta)) meta[key] = content;
      },
    })
    .on("title", {
      text(chunk) {
        title += chunk.text;
      },
    });
  await rewriter
    .transform(new Response(html, { headers: { "Content-Type": "text/html" } }))
    .arrayBuffer();
  const preview = {
    title: clean(meta["og:title"] ?? meta["twitter:title"] ?? title, TITLE_LENGTH),
    description: clean(
      meta["og:description"] ?? meta["twitter:description"] ?? meta.description,
      DESCRIPTION_LENGTH,
    ),
  };
  return preview.title || preview.description ? preview : null;
}

/** Preview of the first link in a message. Members only; anyone else gets 404. */
export async function getLinkPreview(
  request: Request,
  env: Env,
  auth: Auth,
  roomId: string,
  messageId: string,
) {
  const user = await requireUser(auth, request);
  await requireMembership(env.DB, roomId, user.id);
  const row = await env.DB.prepare(
    `select "originalText", "sealedText" from "message"
     where "id" = ? and "roomId" = ? and "deletedAt" is null`,
  )
    .bind(messageId, roomId)
    .first<{ originalText: string | null; sealedText: string | null }>();
  if (!row) throw new HttpError(404, "Not found");
  // Outbound fetches cost us and hit third parties; cap them per user like writes.
  await assertWithinRateLimit(env, user.id, "preview");

  const text = await readText(
    env.MESSAGE_KEY,
    row.sealedText,
    row.originalText,
    messageAad(messageId),
  );
  const href = splitLinks(text ?? "").find((part) => part.href)?.href;
  let preview: LinkPreview | null = null;
  if (href) {
    try {
      const response = await fetchPage(new URL(href), env);
      if (response?.ok && response.body) {
        if (response.headers.get("Content-Type")?.includes("text/html")) {
          const found = await extractPreview(await readCapped(response.body));
          if (found) preview = { url: href, ...found };
        } else {
          await response.body.cancel();
        }
      }
    } catch {
      // Unreachable, slow or malformed: no preview. Never log the URL.
    }
  }
  return json(preview, { headers: { "Cache-Control": "private, max-age=86400" } });
}
