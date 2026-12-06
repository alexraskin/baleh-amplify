import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  TYPING_TIMEOUT_MS,
  type ClientEvent,
  type PresenceUser,
  type ServerEvent,
} from "@shared/messages.ts";
import type { RoomDetail } from "@shared/rooms.ts";

import { roomKeys } from "@/features/rooms/queries";
import { apiFetch, ApiError } from "@/lib/api";
import { presenceHeartbeatMs, subscribeLive } from "@/lib/live";

import {
  addMessages,
  catchUp,
  markDeleted,
  messageInfoKey,
  setReaction,
  setTranslation,
} from "./queries";

export type ConnectionStatus = "connecting" | "open" | "reconnecting";

/** Re-announce typing this often while it continues, well inside the timeout. */
const TYPING_REFRESH_MS = TYPING_TIMEOUT_MS / 2;
/** Stop announcing typing after this long without a keystroke. */
const TYPING_IDLE_MS = 3000;

export interface TypingUser {
  userId: string;
  displayName: string;
}

/**
 * Keeps a room live: merges incoming messages into the cache, tracks presence and typing.
 * Events arrive on the user's live connection (src/lib/live.ts); this view reports its own
 * presence, visibility and typing over HTTP. Every resync catches up from the API, so
 * nothing sent while offline is lost.
 */
export function useRoomSocket(roomId: string, currentUserId: string) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [online, setOnline] = useState<PresenceUser[]>([]);
  const [typing, setTyping] = useState<TypingUser[]>([]);
  const sendRef = useRef<(event: ClientEvent) => void>(() => {});

  useEffect(() => {
    let disposed = false;
    const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const path = `/rooms/${encodeURIComponent(roomId)}/events`;

    function clearTyping(userId: string) {
      clearTimeout(typingTimers.get(userId));
      typingTimers.delete(userId);
      setTyping((users) => users.filter((user) => user.userId !== userId));
    }

    function handleRoom(event: ServerEvent) {
      switch (event.type) {
        case "presence":
          setOnline(event.online);
          break;
        case "message-updated":
          void catchUp(queryClient, roomId);
          break;
        case "message":
          addMessages(queryClient, roomId, [event.message]);
          if (event.message.senderId) clearTyping(event.message.senderId);
          break;
        case "message-deleted":
          markDeleted(queryClient, roomId, event.messageId, event.deletedAt, event.deletedBy);
          break;
        case "reaction":
          setReaction(queryClient, roomId, event.messageId, event.userId, event.emoji);
          break;
        case "translation":
          setTranslation(queryClient, roomId, event.messageId, event.translation);
          break;
        case "receipts":
          queryClient.setQueryData<RoomDetail>(
            roomKeys.detail(roomId),
            (room) =>
              room && {
                ...room,
                members: room.members.map((member) =>
                  member.userId === event.userId
                    ? {
                        ...member,
                        deliveredThrough: event.deliveredThrough,
                        readThrough: event.readThrough,
                      }
                    : member,
                ),
              },
          );
          void queryClient.invalidateQueries({ queryKey: messageInfoKey(roomId) });
          break;
        case "typing":
          if (event.userId === currentUserId) break;
          if (!event.typing) {
            clearTyping(event.userId);
            break;
          }
          clearTimeout(typingTimers.get(event.userId));
          typingTimers.set(
            event.userId,
            setTimeout(() => clearTyping(event.userId), TYPING_TIMEOUT_MS),
          );
          setTyping((users) =>
            users.some((user) => user.userId === event.userId)
              ? users
              : [...users, { userId: event.userId, displayName: event.displayName }],
          );
          break;
      }
    }

    async function report(event: ClientEvent | { type: "leave" }) {
      try {
        const result = await apiFetch<{ online: PresenceUser[] }>(path, {
          method: "POST",
          json: event,
          keepalive: event.type === "leave",
        });
        if (disposed) return;
        setOnline(result.online);
        setStatus("open");
      } catch (error) {
        if (disposed) return;
        // Removed from the room, or it's gone: the room page shows that and unmounts this.
        if (error instanceof ApiError && error.status === 404) {
          void queryClient.invalidateQueries({ queryKey: roomKeys.detail(roomId), exact: true });
          void queryClient.invalidateQueries({ queryKey: roomKeys.all, exact: true });
        } else {
          setStatus("reconnecting");
        }
      }
    }
    sendRef.current = (event) => void report(event);

    /** Tells the room whether it's on screen; hidden tabs still get push notifications. */
    function sendVisibility() {
      void report({ type: "visibility", visible: document.visibilityState === "visible" });
    }

    function resync() {
      sendVisibility();
      catchUp(queryClient, roomId).catch(() => {
        // The next resync tries again; live events still flow meanwhile.
      });
    }

    const unsubscribe = subscribeLive((event) => {
      if (event.type === "room" && event.roomId === roomId) handleRoom(event.event);
    }, resync);
    resync();
    const heartbeat = setInterval(sendVisibility, presenceHeartbeatMs());
    document.addEventListener("visibilitychange", sendVisibility);

    return () => {
      disposed = true;
      unsubscribe();
      clearInterval(heartbeat);
      for (const timer of typingTimers.values()) clearTimeout(timer);
      document.removeEventListener("visibilitychange", sendVisibility);
      void report({ type: "leave" });
      sendRef.current = () => {};
      setStatus("connecting");
      setOnline([]);
      setTyping([]);
    };
  }, [roomId, currentUserId, queryClient]);

  const send = useCallback((event: ClientEvent) => sendRef.current(event), []);

  return { status, online, typing, send };
}

/**
 * Turns keystrokes into throttled typing signals: announces on the first
 * keystroke, refreshes while typing continues, and stops after a pause.
 */
export function useTypingSignal(send: (event: ClientEvent) => void) {
  const lastSent = useRef(0);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const stop = useCallback(() => {
    clearTimeout(idleTimer.current);
    if (lastSent.current !== 0) {
      lastSent.current = 0;
      send({ type: "typing", typing: false });
    }
  }, [send]);

  const keystroke = useCallback(() => {
    const now = Date.now();
    if (now - lastSent.current > TYPING_REFRESH_MS) {
      lastSent.current = now;
      send({ type: "typing", typing: true });
    }
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(stop, TYPING_IDLE_MS);
  }, [send, stop]);

  useEffect(() => () => clearTimeout(idleTimer.current), []);

  return { keystroke, stop };
}
