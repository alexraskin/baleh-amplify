import type { Env } from "./platform/env.ts";
import pkg from "../package.json" with { type: "json" };
import { getAdminAccess, getAdminUsage, getAdminAudit } from "./routes/admin.ts";
import { getLive, postRoomEvent } from "./routes/live.ts";
import { createVisitor, seedShowcase, showcaseSignIn } from "./demo.ts";
import { runSweep } from "./sweep.ts";
import { withDeferred } from "./platform/background.ts";
import { createAuth, mediaCookie, signOut, type Auth, type DemoAccountKind } from "./session.ts";
import { errorResponse, HttpError, json } from "./http.ts";
import {
  acceptInvitation,
  acceptInvitationByToken,
  createInvitation,
  declineInvitation,
  listMyInvitations,
  listRoomInvitations,
  previewInvitation,
  revokeInvitation,
} from "./routes/invitations.ts";
import { localUpload } from "./media.ts";
import {
  getAttachment,
  getVoice,
  getAvatar,
  getRoomAvatar,
  removeAvatar,
  removeRoomAvatar,
  requestAttachmentUpload,
  requestAvatarUpload,
  requestRoomAvatarUpload,
  setAvatar,
  setRoomAvatar,
} from "./routes/media.ts";
import {
  createMessage,
  deleteMessage,
  listMessages,
  searchMessages,
  setReaction,
} from "./routes/messages.ts";
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "./routes/notifications.ts";
import { getLanguages, getMe, patchMe, putLanguage } from "./routes/profile.ts";
import {
  getNotificationPreferences,
  putNotificationPreferences,
  registerPushSubscription,
  removePushSubscription,
} from "./routes/push.ts";
import { getLinkPreview } from "./routes/link-preview.ts";
import { acknowledge, messageInfo } from "./routes/receipts.ts";
import {
  createRoom,
  deleteRoom,
  getRoom,
  leaveRoom,
  listRooms,
  removeMember,
  updateMember,
  updateRoom,
} from "./routes/rooms.ts";

type Params = Record<string, string>;
type Handler = (
  request: Request,
  env: Env,
  auth: Auth,
  params: Params,
) => Response | Promise<Response>;

/**
 * Routes keyed by "METHOD /path", where `:name` segments become params.
 */
const routes: Record<string, Handler> = {
  "GET /api/admin/access": (request, env, auth) => getAdminAccess(request, env, auth),
  "GET /api/admin/usage": (request, env, auth) => getAdminUsage(request, env, auth),
  "GET /api/admin/audit": (request, env, auth) => getAdminAudit(request, env, auth),
  "GET /api/health": () => json({ ok: true }),
  "POST /api/session/sign-out": (request, env) => signOut(request, env),
  "GET /api/config": (_request, env) =>
    json({
      version: pkg.version,
      signUpEnabled: false,
      demoEnabled: env.DEMO_ENABLED,
      showcaseEnabled: env.SHOWCASE_ENABLED,
      vapidPublicKey: env.VAPID_PUBLIC_KEY ?? null,
    }),
  "GET /api/languages": () => getLanguages(),
  "GET /api/me": (request, _env, auth) => getMe(request, auth),
  "PATCH /api/me": (request, env, auth) => patchMe(request, env, auth),
  "PUT /api/me/language": (request, env, auth) => putLanguage(request, env, auth),
  "POST /api/me/avatar/uploads": (request, env, auth) => requestAvatarUpload(request, env, auth),
  "PUT /api/me/avatar": (request, env, auth) => setAvatar(request, env, auth),
  "DELETE /api/me/avatar": (request, env, auth) => removeAvatar(request, env, auth),
  "GET /api/me/notification-preferences": (request, env, auth) =>
    getNotificationPreferences(request, env, auth),
  "PUT /api/me/notification-preferences": (request, env, auth) =>
    putNotificationPreferences(request, env, auth),
  "POST /api/push/subscriptions": (request, env, auth) =>
    registerPushSubscription(request, env, auth),
  "DELETE /api/push/subscriptions": (request, env, auth) =>
    removePushSubscription(request, env, auth),
  "GET /api/users/:userId/avatar/:imageId": (request, env, auth, { userId, imageId }) =>
    getAvatar(request, env, auth, userId!, imageId!),

  "GET /api/rooms": (request, env, auth) => listRooms(request, env, auth),
  "POST /api/rooms": (request, env, auth) => createRoom(request, env, auth),
  "GET /api/rooms/:roomId": (request, env, auth, { roomId }) =>
    getRoom(request, env, auth, roomId!),
  "PATCH /api/rooms/:roomId": (request, env, auth, { roomId }) =>
    updateRoom(request, env, auth, roomId!),
  "DELETE /api/rooms/:roomId": (request, env, auth, { roomId }) =>
    deleteRoom(request, env, auth, roomId!),
  "POST /api/rooms/:roomId/leave": (request, env, auth, { roomId }) =>
    leaveRoom(request, env, auth, roomId!),
  "DELETE /api/rooms/:roomId/members/:userId": (request, env, auth, { roomId, userId }) =>
    removeMember(request, env, auth, roomId!, userId!),
  "PATCH /api/rooms/:roomId/members/:userId": (request, env, auth, { roomId, userId }) =>
    updateMember(request, env, auth, roomId!, userId!),
  "POST /api/rooms/:roomId/avatar/uploads": (request, env, auth, { roomId }) =>
    requestRoomAvatarUpload(request, env, auth, roomId!),
  "PUT /api/rooms/:roomId/avatar": (request, env, auth, { roomId }) =>
    setRoomAvatar(request, env, auth, roomId!),
  "DELETE /api/rooms/:roomId/avatar": (request, env, auth, { roomId }) =>
    removeRoomAvatar(request, env, auth, roomId!),
  "GET /api/rooms/:roomId/avatar": (request, env, auth, { roomId }) =>
    getRoomAvatar(request, env, auth, roomId!),
  "GET /api/rooms/:roomId/invitations": (request, env, auth, { roomId }) =>
    listRoomInvitations(request, env, auth, roomId!),
  "POST /api/rooms/:roomId/invitations": (request, env, auth, { roomId }) =>
    createInvitation(request, env, auth, roomId!),
  "DELETE /api/rooms/:roomId/invitations/:invitationId": (request, env, auth, params) =>
    revokeInvitation(request, env, auth, params.roomId!, params.invitationId!),

  "GET /api/rooms/:roomId/messages": (request, env, auth, { roomId }) =>
    listMessages(request, env, auth, roomId!),
  "GET /api/rooms/:roomId/messages/search": (request, env, auth, { roomId }) =>
    searchMessages(request, env, auth, roomId!),
  "POST /api/rooms/:roomId/messages": (request, env, auth, { roomId }) =>
    createMessage(request, env, auth, roomId!),
  "DELETE /api/rooms/:roomId/messages/:messageId": (request, env, auth, params) =>
    deleteMessage(request, env, auth, params.roomId!, params.messageId!),
  "PUT /api/rooms/:roomId/messages/:messageId/reaction": (request, env, auth, params) =>
    setReaction(request, env, auth, params.roomId!, params.messageId!),
  "POST /api/rooms/:roomId/receipts": (request, env, auth, { roomId }) =>
    acknowledge(request, env, auth, roomId!),
  "GET /api/rooms/:roomId/messages/:messageId/receipts": (request, env, auth, params) =>
    messageInfo(request, env, auth, params.roomId!, params.messageId!),
  "GET /api/rooms/:roomId/messages/:messageId/voice": (request, env, auth, params) =>
    getVoice(request, env, auth, params.roomId!, params.messageId!),
  "GET /api/rooms/:roomId/messages/:messageId/link-preview": (request, env, auth, params) =>
    getLinkPreview(request, env, auth, params.roomId!, params.messageId!),
  "POST /api/rooms/:roomId/voice/uploads": (request, env, auth, { roomId }) =>
    requestAttachmentUpload(request, env, auth, roomId!, "voice"),
  "POST /api/rooms/:roomId/uploads": (request, env, auth, { roomId }) =>
    requestAttachmentUpload(request, env, auth, roomId!),
  "GET /api/attachments/:attachmentId": (request, env, auth, { attachmentId }) =>
    getAttachment(request, env, auth, attachmentId!),
  "PUT /api/uploads/:token": (request, env, _auth, { token }) => localUpload(request, env, token!),
  "GET /api/live": (request, env, auth) => getLive(request, env, auth),
  "POST /api/rooms/:roomId/events": (request, env, auth, { roomId }) =>
    postRoomEvent(request, env, auth, roomId!),
  "POST /api/internal/sweep": (request, env) => runSweep(request, env),
  "POST /api/internal/demo/seed": (request, env) => seedShowcase(request, env),
  "POST /api/demo": (request, env) => createVisitor(request, env),
  "POST /api/demo/showcase": (request, env) => showcaseSignIn(request, env),

  "GET /api/invitations": (request, env, auth) => listMyInvitations(request, env, auth),
  "POST /api/invitations/:id/accept": (request, env, auth, { id }) =>
    acceptInvitation(request, env, auth, id!),
  "POST /api/invitations/:id/decline": (request, env, auth, { id }) =>
    declineInvitation(request, env, auth, id!),
  "GET /api/notifications": (request, env, auth) => listNotifications(request, env, auth),
  "POST /api/notifications/read": (request, env, auth) =>
    markAllNotificationsRead(request, env, auth),
  "POST /api/notifications/:id/read": (request, env, auth, { id }) =>
    markNotificationRead(request, env, auth, id!),
  "POST /api/invite/preview": (request, env, auth) => previewInvitation(request, env, auth),
  "POST /api/invite/accept": (request, env, auth) => acceptInvitationByToken(request, env, auth),
};

/**
 * Media the browser loads by itself (<img>, <audio>) can't send a Bearer header, so these GET
 * routes alone also accept the media cookie (server/session.ts). Everything else needs the header.
 */
const mediaRoutes = new Set([
  "GET /api/users/:userId/avatar/:imageId",
  "GET /api/rooms/:roomId/avatar",
  "GET /api/rooms/:roomId/messages/:messageId/voice",
  "GET /api/attachments/:attachmentId",
]);

/**
 * The only writes demo accounts (server/demo.ts) may make. The showcase is shared by everyone
 * who opens it, so it can't post or change anything others would see; a visitor can talk in
 * their own copy of the sample but can't make rooms, invite anyone or set up push.
 * Password and two-step changes go to the auth service, not here: showcaseSignIn undoes them.
 */
const showcaseWrites = new Set([
  "POST /api/session/sign-out",
  "PUT /api/me/language",
  "POST /api/rooms/:roomId/receipts",
  "POST /api/rooms/:roomId/events",
  "POST /api/notifications/read",
  "POST /api/notifications/:id/read",
]);
const demoWrites: Record<DemoAccountKind, Set<string>> = {
  showcase: showcaseWrites,
  persona: new Set(),
  visitor: new Set([
    ...showcaseWrites,
    "PATCH /api/me",
    "POST /api/rooms/:roomId/messages",
    "DELETE /api/rooms/:roomId/messages/:messageId",
    "PUT /api/rooms/:roomId/messages/:messageId/reaction",
    "POST /api/rooms/:roomId/voice/uploads",
    "POST /api/rooms/:roomId/uploads",
    "PUT /api/uploads/:token",
  ]),
};

interface CompiledRoute {
  key: string;
  method: string;
  segments: string[];
  handler: Handler;
  media: boolean;
}

const compiled: CompiledRoute[] = Object.entries(routes).map(([key, handler]) => {
  const [method = "", path = ""] = key.split(" ");
  return { key, method, segments: path.split("/"), handler, media: mediaRoutes.has(key) };
});

function matchPath(segments: string[], parts: string[]): Params | null {
  if (segments.length !== parts.length) return null;
  const params: Params = {};
  for (const [index, segment] of segments.entries()) {
    const part = parts[index]!;
    if (segment.startsWith(":")) {
      if (!part) return null;
      try {
        params[segment.slice(1)] = decodeURIComponent(part);
      } catch {
        return null;
      }
    } else if (segment !== part) {
      return null;
    }
  }
  return params;
}

function findRoute(request: Request) {
  const parts = new URL(request.url).pathname.split("/");
  let pathMatched = false;
  for (const compiledRoute of compiled) {
    const params = matchPath(compiledRoute.segments, parts);
    if (!params) continue;
    if (compiledRoute.method === request.method) return { route: compiledRoute, params };
    pathMatched = true;
  }
  return { route: null, pathMatched };
}

async function route(request: Request, env: Env, found: ReturnType<typeof findRoute>, auth: Auth) {
  if (found.route) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      const demo = (await auth.user())?.demo;
      if (demo && !demoWrites[demo].has(found.route.key)) {
        throw new HttpError(403, "Not available in the demo.");
      }
    }
    return found.route.handler(request, env, auth, found.params!);
  }
  if (found.pathMatched) throw new HttpError(405, "Method not allowed");
  throw new HttpError(404, "Not found");
}

// The static site has no response headers of its own (Amplify serves it), but the API does.
// Ones already set win, e.g. the sandbox CSP on served media.
const securityHeaders: Record<string, string> = {
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
};

function withSecurityHeaders(response: Response): Response {
  // Copy first: headers on redirects and some upstream responses are immutable.
  const secured = new Response(response.body, response);
  for (const [name, value] of Object.entries(securityHeaders)) {
    if (!secured.headers.has(name)) secured.headers.set(name, value);
  }
  return secured;
}

/** Answers one API request, after any work it deferred (Lambda freezes once it responds). */
export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const found = findRoute(request);
  const auth = createAuth(env, request, { acceptMediaCookie: found.route?.media === true });
  let response: Response;
  try {
    response = await withDeferred(() => route(request, env, found, auth));
  } catch (error) {
    response = errorResponse(error);
  }
  // Someone opened an API URL in the browser (e.g. an attachment in a new tab):
  // send them to a page instead of raw JSON. fetch() calls are never "navigate".
  if (!response.ok && request.headers.get("Sec-Fetch-Mode") === "navigate") {
    const page = response.status === 401 ? "/login" : "/not-found";
    return withSecurityHeaders(Response.redirect(new URL(page, request.url).href, 302));
  }
  const secured = withSecurityHeaders(response);
  // Sign-out sets its own (expiring) cookie; never refresh over it.
  if (
    auth.bearer &&
    !secured.headers.has("Set-Cookie") &&
    response.status !== 401 &&
    (await auth.user())
  ) {
    secured.headers.append("Set-Cookie", mediaCookie(env, auth.bearer));
  }
  return secured;
}
