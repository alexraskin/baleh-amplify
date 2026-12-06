import type { ServerEvent } from "@shared/messages.ts";

import { apiFetch } from "@/lib/api";

/*
 * Live updates over AWS AppSync Events: one WebSocket per tab, subscribed to the signed-in
 * user's own channel. The API mints a short-lived token for it (GET /api/live); the
 * connection is renewed before the token expires. Without live updates configured (local dev)
 * listeners are told to resync every few seconds instead.
 */

interface LiveConfig {
  url: string | null;
  httpHost: string | null;
  channel: string;
  token: string | null;
  expiresAt: string;
  heartbeatMs: number;
}

type EventListener = (event: ServerEvent) => void;
/** Called when the connection (re)opens: anything could have changed while it was down. */
type ResyncListener = () => void;

const eventListeners = new Set<EventListener>();
const resyncListeners = new Set<ResyncListener>();

const MAX_BACKOFF_MS = 30_000;
/** Reconnect with a fresh token this long before the current one expires. */
const RENEW_BEFORE_MS = 60_000;
const POLL_MS = 5_000;

let heartbeatMs = 25_000;
let socket: WebSocket | null = null;
let started = false;
let attempt = 0;
let connectedBefore = false;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let renewTimer: ReturnType<typeof setTimeout> | undefined;
let pollTimer: ReturnType<typeof setInterval> | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function base64url(text: string) {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function emit(event: ServerEvent) {
  for (const listener of eventListeners) listener(event);
}

function resync() {
  for (const listener of resyncListeners) listener();
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  if (!started) return;
  const backoff = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt);
  attempt += 1;
  reconnectTimer = setTimeout(connect, backoff / 2 + Math.random() * (backoff / 2));
}

async function connect() {
  clearTimeout(reconnectTimer);
  clearTimeout(renewTimer);
  if (!started) return;
  let config: LiveConfig;
  try {
    config = await apiFetch<LiveConfig>("/live");
  } catch {
    scheduleReconnect();
    return;
  }
  heartbeatMs = config.heartbeatMs;

  if (!config.url || !config.token || !config.httpHost) {
    // No live service: poll.
    clearInterval(pollTimer);
    pollTimer = setInterval(resync, POLL_MS);
    return;
  }

  const authorization = { host: config.httpHost, Authorization: config.token };
  const ws = new WebSocket(config.url, [
    "aws-appsync-event-ws",
    `header-${base64url(JSON.stringify(authorization))}`,
  ]);
  socket = ws;
  const subscriptionId = crypto.randomUUID();

  const resetIdle = (timeoutMs: number) => {
    clearTimeout(idleTimer);
    // The service sends "ka" well inside connectionTimeoutMs; silence past it means dead.
    idleTimer = setTimeout(() => ws.close(), timeoutMs);
  };

  ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "connection_init" })));

  ws.addEventListener("message", (message) => {
    if (typeof message.data !== "string") return;
    let frame: { type: string; id?: string; event?: string; connectionTimeoutMs?: number };
    try {
      frame = JSON.parse(message.data);
    } catch {
      return;
    }
    switch (frame.type) {
      case "connection_ack":
        resetIdle(frame.connectionTimeoutMs ?? 300_000);
        ws.send(
          JSON.stringify({
            type: "subscribe",
            id: subscriptionId,
            channel: config.channel,
            authorization,
          }),
        );
        break;
      case "ka":
        resetIdle(300_000);
        break;
      case "subscribe_success":
        attempt = 0;
        if (connectedBefore) resync();
        connectedBefore = true;
        renewTimer = setTimeout(
          () => ws.close(1000, "Renewing"),
          Math.max(10_000, Date.parse(config.expiresAt) - Date.now() - RENEW_BEFORE_MS),
        );
        break;
      case "data":
        if (frame.id !== subscriptionId || typeof frame.event !== "string") return;
        try {
          emit(JSON.parse(frame.event) as ServerEvent);
        } catch {
          // Ignore malformed events.
        }
        break;
      case "subscribe_error":
      case "connection_error":
      case "error":
        ws.close();
        break;
    }
  });

  ws.addEventListener("close", (event) => {
    clearTimeout(idleTimer);
    clearTimeout(renewTimer);
    if (socket === ws) socket = null;
    if (!started) return;
    // A planned renewal reconnects at once; anything else backs off.
    if (event.code === 1000 && event.reason === "Renewing") {
      attempt = 0;
      void connect();
    } else {
      scheduleReconnect();
    }
  });
}

/** Skip the backoff when the network or tab comes back. */
function reconnectNow() {
  if (started && !socket && !pollTimer && document.visibilityState === "visible") {
    attempt = 0;
    void connect();
  }
}

function start() {
  if (started) return;
  started = true;
  connectedBefore = false;
  window.addEventListener("online", reconnectNow);
  document.addEventListener("visibilitychange", reconnectNow);
  void connect();
}

function stop() {
  started = false;
  clearTimeout(reconnectTimer);
  clearTimeout(renewTimer);
  clearTimeout(idleTimer);
  clearInterval(pollTimer);
  pollTimer = undefined;
  window.removeEventListener("online", reconnectNow);
  document.removeEventListener("visibilitychange", reconnectNow);
  socket?.close(1000, "Signed out");
  socket = null;
}

/**
 * Listens for live events (and resync cues) while signed in. The connection opens with the
 * first listener and closes with the last.
 */
export function subscribeLive(onEvent: EventListener, onResync: ResyncListener) {
  eventListeners.add(onEvent);
  resyncListeners.add(onResync);
  start();
  return () => {
    eventListeners.delete(onEvent);
    resyncListeners.delete(onResync);
    if (eventListeners.size === 0) stop();
  };
}

/** How often a room view reports it's still open (see server/presence.ts). */
export function presenceHeartbeatMs() {
  return heartbeatMs;
}
