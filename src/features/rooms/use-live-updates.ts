import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import type { ServerEvent } from "@shared/messages.ts";
import type { RoomSummary } from "@shared/rooms.ts";

import { notificationsKey } from "@/features/notifications/queries";
import { profileQueryKey } from "@/features/profile/queries";
import { subscribeLive } from "@/lib/live";

import { myInvitationsKey, roomKeys } from "./queries";

/**
 * Refetches the room list, and a room's details and pending invitations (or every
 * room's, without an id). Leaves messages alone: the room socket keeps those live.
 */
function invalidateRooms(queryClient: QueryClient, roomId?: string) {
  return queryClient.invalidateQueries({
    queryKey: roomKeys.all,
    predicate: ({ queryKey: [, id, part] }) =>
      (id === undefined || roomId === undefined || id === roomId) &&
      (part === undefined || part === "invitations"),
  });
}

/** Moves a room to its new place in the list, as the server orders it, without a refetch. */
function bumpRoom(queryClient: QueryClient, roomId: string, updatedAt: string) {
  const rooms = queryClient.getQueryData<RoomSummary[]>(roomKeys.all);
  if (!rooms?.some((room) => room.id === roomId)) {
    // Not loaded yet, or a room this tab hasn't seen: let the server fill it in.
    void queryClient.invalidateQueries({ queryKey: roomKeys.all, exact: true });
    return;
  }
  queryClient.setQueryData<RoomSummary[]>(roomKeys.all, (list = []) =>
    list
      .map((room) =>
        room.id === roomId && room.updatedAt < updatedAt ? { ...room, updatedAt } : room,
      )
      // Same order as the server's `order by "updatedAt" desc, "id"` (byte-wise, like SQLite).
      .sort((a, b) =>
        a.updatedAt !== b.updatedAt ? (a.updatedAt < b.updatedAt ? 1 : -1) : a.id < b.id ? -1 : 1,
      ),
  );
}

function refetchAll(queryClient: QueryClient) {
  void invalidateRooms(queryClient);
  void queryClient.invalidateQueries({ queryKey: myInvitationsKey });
  void queryClient.invalidateQueries({ queryKey: notificationsKey });
  void queryClient.invalidateQueries({ queryKey: profileQueryKey });
}

/**
 * Live updates for the signed-in user, on every page. The server says what changed (rooms,
 * memberships, invitations, profile) and this refetches it. Room events are the room view's.
 */
export function useLiveUpdates() {
  const queryClient = useQueryClient();

  useEffect(() => {
    function handle(event: ServerEvent) {
      switch (event.type) {
        case "room-changed":
          void invalidateRooms(queryClient, event.roomId);
          break;
        case "room-activity":
          bumpRoom(queryClient, event.roomId, event.updatedAt);
          break;
        case "invitations-changed":
          void queryClient.invalidateQueries({ queryKey: myInvitationsKey });
          void queryClient.invalidateQueries({ queryKey: notificationsKey });
          break;
        case "notifications-changed":
          void queryClient.invalidateQueries({ queryKey: notificationsKey });
          break;
        case "profile-changed":
          void queryClient.invalidateQueries({ queryKey: profileQueryKey });
          break;
      }
    }

    return subscribeLive(handle, () => refetchAll(queryClient));
  }, [queryClient]);
}
