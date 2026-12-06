import { DurableObject } from "cloudflare:workers";

import {
  clientEventSchema,
  PING,
  PONG,
  TYPING_TIMEOUT_MS,
  type PresenceUser,
  type ServerEvent,
} from "../shared/messages.ts";

/** Set by the Worker after it has checked the session and membership. Never from clients. */
export const SESSION_ID_HEADER = "X-Baleh-Session-Id";
export const USER_ID_HEADER = "X-Baleh-User-Id";
/** Set for room sockets only; a user's own hub has no room. */
export const ROOM_ID_HEADER = "X-Baleh-Room-Id";
/** URI-encoded, since header values must be ASCII. */
export const USER_NAME_HEADER = "X-Baleh-User-Name";

/** Close codes the client acts on. */
export const CloseCode = {
  /** The user was removed from the room or left it. Don't reconnect. */
  removed: 4403,
  /** The authenticating session expired or was revoked. */
  unauthorized: 4401,
  /** The room was deleted. Don't reconnect. */
  deleted: 4404,
} as const;

/** Client frames are tiny; anything bigger is ignored. */
const MAX_CLIENT_FRAME = 1024;

/**
 * A user's "typing" is relayed at most this often, across all their sockets, and a
 * "stopped" only after a relayed "typing". So any mix of frames costs the room at most
 * two events per interval per user. Clients refresh every TYPING_TIMEOUT_MS / 2, so a
 * normal refresh is never throttled; a start right after a stop may wait for the next one.
 */
const TYPING_RELAY_INTERVAL_MS = TYPING_TIMEOUT_MS / 4;

interface Connection {
  sessionId: string;
  userId: string;
  /** The room this socket is a member connection to; absent on a user's hub. */
  roomId?: string;
  displayName: string;
  /** Whether the tab shows the room. Hidden tabs still get push notifications. */
  visible?: boolean;
}

/**
 * One instance per room. Holds the room's live WebSocket connections and fans
 * out events. Uses the hibernation API, so idle rooms are evicted from memory
 * while sockets stay open; everything it needs survives in socket attachments.
 * It stores nothing: messages live in D1.
 */
export class ChatRoom extends DurableObject<Env> {
  /** Per user: the last typing state relayed, and when "typing" was last relayed. */
  // ponytail: in memory, so hibernation (only when idle) resets it, allowing one extra
  // event per user afterwards. Fine; move it to socket attachments if that ever matters.
  private typists = new Map<string, { typing: boolean; at: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keepalive pings are answered by the runtime without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  /** Accepts a WebSocket the Worker has already authorized. */
  override async fetch(request: Request): Promise<Response> {
    const sessionId = request.headers.get(SESSION_ID_HEADER);
    const userId = request.headers.get(USER_ID_HEADER);
    const roomId = request.headers.get(ROOM_ID_HEADER) ?? undefined;
    const encodedName = request.headers.get(USER_NAME_HEADER);
    const displayName = encodedName && decodeURIComponent(encodedName);
    if (!sessionId || !userId || !displayName)
      return new Response("Missing identity", { status: 400 });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }

    const access = await this.access({ sessionId, userId, roomId });
    if (access === "signed-out") return new Response("Not signed in", { status: 401 });
    if (access === "removed") return new Response("Room not found", { status: 404 });

    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [userId]);
    server.serializeAttachment({ sessionId, userId, roomId, displayName } satisfies Connection);

    const online = await this.online();
    await this.send(server, { type: "ready", online });
    await this.publish({ type: "presence", online }, server);

    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    // Keep frames and departure events ordered across the authorization read.
    await this.ctx.blockConcurrencyWhile(async () => {
      if (!(await this.authorized(ws))) return;
      if (typeof data !== "string" || data.length > MAX_CLIENT_FRAME) return;

      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      const event = clientEventSchema.safeParse(parsed);
      if (!event.success) return;

      const connection = connectionOf(ws);
      if (event.data.type === "visibility") {
        ws.serializeAttachment({ ...connection, visible: event.data.visible } satisfies Connection);
        return;
      }
      const { userId, displayName } = connection;
      const { typing } = event.data;
      const now = Date.now();
      const last = this.typists.get(userId) ?? { typing: false, at: 0 };
      if (typing ? now - last.at < TYPING_RELAY_INTERVAL_MS : !last.typing) return;
      this.typists.set(userId, { typing, at: typing ? now : last.at });
      // Messages are sent over HTTP so they're validated and saved before anyone sees them;
      // the socket only carries ephemeral signals.
      await this.publish({ type: "typing", userId, displayName, typing }, ws);
    });
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
    await this.handleDeparture(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleDeparture(ws);
  }

  /** Sends an event to everyone connected. Used for new messages and translations. */
  async broadcast(event: ServerEvent): Promise<void> {
    await this.publish(event);
  }

  /**
   * Users with the room open in a visible tab, who see new messages live and so get
   * no push. Approximate: any visible tab or device counts.
   */
  async activeUserIds(): Promise<string[]> {
    const users = new Set<string>();
    for (const ws of await this.authorizedSockets()) {
      const { userId, visible } = connectionOf(ws);
      // Sockets from before visibility was reported count as visible.
      if (visible !== false) users.add(userId);
    }
    return [...users];
  }

  /** Closes a user's connections after they leave or are removed. */
  async disconnectUser(userId: string): Promise<void> {
    for (const ws of this.ctx.getWebSockets(userId)) {
      ws.close(CloseCode.removed, "No longer a member");
    }
    await this.publish({ type: "presence", online: await this.online() });
  }

  /** Closes every connection after the room is deleted. */
  async disconnectAll(): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) {
      ws.close(CloseCode.deleted, "Room deleted");
    }
  }

  private async handleDeparture(ws: WebSocket) {
    const { userId, displayName } = connectionOf(ws);
    const stillHere = (await this.authorizedSockets()).some(
      (other) => other !== ws && connectionOf(other).userId === userId,
    );
    if (!stillHere) {
      this.typists.delete(userId);
      await this.publish({ type: "typing", userId, displayName, typing: false }, ws);
    }
    await this.publish({ type: "presence", online: await this.online(ws) }, ws);
  }

  /**
   * Whether the socket's session is still live and, for room sockets, its user still a
   * member. Read from the primary, so removal ends delivery even if the Worker's
   * best-effort disconnect never arrives.
   */
  private async access(
    connection: Pick<Connection, "sessionId" | "userId" | "roomId">,
  ): Promise<"ok" | "signed-out" | "removed"> {
    if (!connection.sessionId) return "signed-out"; // Pre-upgrade socket attachments fail closed.
    const row = await this.env.DB.withSession("first-primary")
      .prepare(
        `select s."expiresAt",
           ?3 is null or exists (select 1 from "roomMember" where "roomId" = ?3 and "userId" = ?2)
             as "member"
         from "session" s where s."id" = ?1 and s."userId" = ?2`,
      )
      .bind(connection.sessionId, connection.userId, connection.roomId ?? null)
      .first<{ expiresAt: string; member: number }>();
    if (!row || new Date(row.expiresAt).getTime() <= Date.now()) return "signed-out";
    return row.member ? "ok" : "removed";
  }

  private async authorized(ws: WebSocket): Promise<boolean> {
    let access: "ok" | "signed-out" | "removed" = "signed-out";
    try {
      access = await this.access(connectionOf(ws));
    } catch {
      // A failed authorization read must never permit delivery.
    }
    if (access === "ok") return ws.readyState === WebSocket.OPEN;
    if (access === "removed") ws.close(CloseCode.removed, "No longer a member");
    else ws.close(CloseCode.unauthorized, "Session ended");
    return false;
  }

  private async authorizedSockets(): Promise<WebSocket[]> {
    const sockets = this.openSockets();
    const allowed = await Promise.all(sockets.map((ws) => this.authorized(ws)));
    return sockets.filter((_, index) => allowed[index]);
  }

  private openSockets(): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN);
  }

  /** Distinct users with an open connection, optionally ignoring one that's closing. */
  private async online(except?: WebSocket): Promise<PresenceUser[]> {
    const users = new Map<string, PresenceUser>();
    for (const ws of await this.authorizedSockets()) {
      if (ws === except) continue;
      const { userId, displayName } = connectionOf(ws);
      users.set(userId, { userId, displayName });
    }
    return [...users.values()];
  }

  private async publish(event: ServerEvent, except?: WebSocket) {
    const frame = JSON.stringify(event);
    for (const ws of this.openSockets()) {
      if (ws !== except && (await this.authorized(ws))) this.trySend(ws, frame);
    }
  }

  private async send(ws: WebSocket, event: ServerEvent) {
    if (await this.authorized(ws)) this.trySend(ws, JSON.stringify(event));
  }

  private trySend(ws: WebSocket, frame: string) {
    try {
      ws.send(frame);
    } catch {}
  }
}

function connectionOf(ws: WebSocket): Connection {
  return ws.deserializeAttachment() as Connection;
}
