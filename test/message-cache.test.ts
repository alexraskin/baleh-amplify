import { QueryClient, type InfiniteData } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import type { Message, MessagePage } from "../shared/messages.ts";

// Browser code, typed against the DOM; this project has Worker types, so load it untyped.
const browserQueries = "../src/features/chat/queries.ts";
const { mergeNewestPage, addMessages, messagesKey, markDeleted } = (await import(
  /* @vite-ignore */ browserQueries
)) as {
  markDeleted: (
    client: QueryClient,
    roomId: string,
    messageId: string,
    deletedAt: string,
    deletedBy: string,
  ) => void;
  addMessages: (client: QueryClient, roomId: string, messages: Message[]) => void;
  messagesKey: (roomId: string) => readonly string[];
  mergeNewestPage: (fetched: Message[], early: Message[], cached: Message[]) => Message[];
};

function message(id: string, minute: number, text = id): Message {
  return {
    id,
    roomId: "room",
    senderId: "user",
    senderName: "User",
    text,
    language: "en",
    clientId: null,
    createdAt: `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`,
    translations: [],
    attachments: [],
    deletedAt: null,
    deletedBy: null,
    replyTo: null,
    reactions: [],
  };
}

const ids = (messages: Message[]) => messages.map(({ id }) => id);

describe("refetching the newest page", () => {
  it("keeps messages that reached the cache while the request was in flight", () => {
    // The server read happened before c was saved; c arrived over the socket meanwhile.
    const fetched = [message("a", 1), message("b", 2)];
    const cached = [message("a", 1), message("b", 2), message("c", 3)];
    expect(ids(mergeNewestPage(fetched, [], cached))).toEqual(["a", "b", "c"]);
  });

  it("takes the server's copy of everything it returned", () => {
    const fetched = [message("a", 1, "deleted on the server")];
    const cached = [message("a", 1, "stale")];
    expect(mergeNewestPage(fetched, [], cached)[0]?.text).toBe("deleted on the server");
  });

  it("drops cached messages older than the page, which now belong to later pages", () => {
    const fetched = [message("b", 2), message("c", 3)];
    const cached = [message("a", 1), message("b", 2)];
    expect(ids(mergeNewestPage(fetched, [], cached))).toEqual(["b", "c"]);
  });

  it("adds live messages from before the first load, in order", () => {
    const fetched = [message("a", 1), message("c", 3)];
    expect(ids(mergeNewestPage(fetched, [message("b", 2)], []))).toEqual(["a", "b", "c"]);
  });
});

describe("duplicate message arrivals", () => {
  it("merges repeated early arrivals and overlapping cached arrivals only once", () => {
    const incoming = message("b", 2);
    expect(ids(mergeNewestPage([message("a", 1)], [incoming, incoming], [incoming]))).toEqual([
      "a",
      "b",
    ]);
  });

  it("deduplicates live batches without copying messages from older pages", () => {
    const client = new QueryClient();
    const key = messagesKey("room");
    client.setQueryData(key, {
      pages: [
        { messages: [message("b", 2)], hasMore: true },
        { messages: [message("a", 1)], hasMore: false },
      ],
      pageParams: [undefined, "b"],
    });
    const incoming = message("c", 3);
    addMessages(client, "room", [message("a", 1), incoming, incoming]);
    const data = client.getQueryData<InfiniteData<MessagePage>>(key)!;
    expect(data.pages.map((page) => ids(page.messages))).toEqual([["b", "c"], ["a"]]);
    client.clear();
  });
});

describe("message deletion", () => {
  it.each([true, false])("clears quotes across pages (original loaded: %s)", (loaded) => {
    const client = new QueryClient();
    const original = message("a", 1, "Remove this text");
    const reply: Message = {
      ...message("b", 2),
      replyTo: {
        id: original.id,
        senderId: original.senderId,
        senderName: original.senderName,
        text: original.text,
        language: "en",
        hasImage: true,
        deleted: false,
      },
    };
    const unrelated = message("c", 3);
    const key = messagesKey("room");
    client.setQueryData(key, {
      pages: [
        { messages: [reply, unrelated], hasMore: true },
        { messages: loaded ? [original] : [], hasMore: false },
      ],
      pageParams: [undefined, "b"],
    });
    const deletedAt = "2026-01-01T01:00:00.000Z";
    markDeleted(client, "room", "a", deletedAt, "user");
    const data = client.getQueryData<InfiniteData<MessagePage>>(key)!;
    expect(data.pages[0]!.messages[0]!.replyTo).toEqual({
      ...reply.replyTo,
      text: "",
      hasImage: false,
      deleted: true,
    });
    expect(data.pages[0]!.messages[1]).toEqual(unrelated);
    if (loaded) expect(data.pages[1]!.messages[0]).toMatchObject({ text: "", deletedAt });
    client.clear();
  });
});
