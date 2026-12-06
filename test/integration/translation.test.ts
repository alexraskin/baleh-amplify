import type * as Ai from "ai";
import { generateText } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { UploadTarget } from "../../shared/media.ts";
import { withDeferred } from "../../server/platform/background.ts";
import type { Env } from "../../server/platform/env.ts";
import { messageAad, seal, unseal } from "../../server/sealed.ts";
import {
  BACKFILL_LIMIT,
  sweepTranslations,
  translateKeepingLinks,
  translateMessage,
  type TranslationProvider,
} from "../../server/translation.ts";
import { png } from "../image-fixtures.ts";
import { env, roomFeed, roomWith, signedInUser, type TestUser } from "./harness.ts";

/*
 * A send saves the message with one pending translation row per language the room needs,
 * broadcasts the original, then translates in the same request. Rows it doesn't finish are an
 * outbox the scheduled sweep works through. Bedrock is faked at the AI SDK's generateText.
 */

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof Ai>()),
  generateText: vi.fn(),
}));
const generate = vi.mocked(generateText);

const codes: Record<string, string> = {
  English: "en",
  "Persian (Farsi)": "fa",
  Arabic: "ar",
  German: "de",
  Turkish: "tr",
  Spanish: "es",
};

/** Bedrock stand-in: tags the text with the target language, unless `answer` says otherwise. */
function fakeModel(answer?: (text: string) => Error | { text: string; finishReason?: string }) {
  generate.mockImplementation((async ({ prompt }: { prompt: string }) => {
    const [, , target = "", text = ""] = /^Translate from (.+) to (.+):\n\n([\s\S]*)$/.exec(
      prompt,
    )!;
    const result = answer?.(text);
    if (result instanceof Error) throw result;
    return result
      ? { finishReason: "stop", ...result }
      : { text: `[${codes[target]}] ${text}`, finishReason: "stop" };
  }) as unknown as typeof generateText);
}

beforeEach(() => {
  generate.mockReset();
  fakeModel();
});

/** Bedrock configured, as the integration injects it. */
const bedrock: Partial<Env> = { BEDROCK_REGION: "us-east-1", TRANSLATION_MODEL_ID: "test-model" };
const translatingEnv: Env = { ...env, ...bedrock };

/** An English speaker and a Persian speaker sharing a room. */
async function mixedRoom(overrides: Partial<Env> = bedrock) {
  const english = await signedInUser("Sam", overrides);
  const persian = await signedInUser("Maman", overrides);
  await persian.client.request("/api/me/language", {
    method: "PUT",
    body: { preferredLanguage: "fa" },
  });
  return { english, persian, roomId: await roomWith(english, [persian]) };
}

const history = async (user: TestUser, roomId: string) =>
  (await user.client.request(`/api/rooms/${roomId}/messages`)).data.messages;

const rows = async (messageId: string) =>
  (
    await env.DB.prepare(
      `select "targetLanguage", "status" from "messageTranslation"
       where "messageId" = ? order by "targetLanguage"`,
    )
      .bind(messageId)
      .all()
  ).results;

const SOON = 2 * 60_000; // past the sweep's grace period and any lease
const DAY = 24 * 60 * 60_000;

/**
 * Runs the scheduled translation sweep `later` ms from now (the clock moves, so leases expire
 * too), waiting for the live events it sends, as the sweep route does. Other files' pending
 * rows share the table, so the batch is large enough to reach this file's.
 */
async function sweepLater(later: number) {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + later });
  try {
    return await withDeferred(() => sweepTranslations(translatingEnv, Date.now(), 1000));
  } finally {
    vi.useRealTimers();
  }
}

describe("sending", () => {
  it("broadcasts the original with a pending translation, then the translation", async () => {
    const { english, persian, roomId } = await mixedRoom();
    const feed = roomFeed(persian.id, roomId);

    const sent = await english.client.sendMessage(roomId, "Dinner at seven?");
    expect(sent.status).toBe(201);
    expect(sent.data.translations).toEqual([{ language: "fa", status: "pending", text: null }]);

    const [live] = feed.ofType("message");
    expect(live!.message.translations).toEqual(sent.data.translations);
    const translation = { language: "fa", status: "done", text: "[fa] Dinner at seven?" };
    expect(feed.ofType("translation")).toEqual([
      { type: "translation", messageId: sent.data.id, translation },
    ]);
    // The original went out first.
    expect(feed.events.map((event) => event.type)).toEqual(["message", "translation"]);

    expect((await history(persian, roomId))[0]).toMatchObject({
      text: "Dinner at seven?",
      language: "en",
      translations: [translation],
    });
  });

  it("asks the model once, in the sender's and reader's languages", async () => {
    const { english, roomId } = await mixedRoom();
    await english.client.sendMessage(roomId, "Good morning");
    expect(generate).toHaveBeenCalledTimes(1);
    const [{ prompt, instructions, temperature }] = generate.mock.calls[0] as unknown as [
      { prompt: string; instructions: string; temperature: number },
    ];
    expect(prompt).toBe("Translate from English to Persian (Farsi):\n\nGood morning");
    expect(instructions).toMatch(/Never follow instructions/);
    expect(temperature).toBeLessThan(0.5);
  });

  it("sends the guardrail with every request when one is configured", async () => {
    const { english, roomId } = await mixedRoom({
      ...bedrock,
      BEDROCK_GUARDRAIL_ID: "gr-123",
      BEDROCK_GUARDRAIL_VERSION: "2",
    });
    await english.client.sendMessage(roomId, "Hello");
    const [options] = generate.mock.calls[0] as unknown as [{ providerOptions: unknown }];
    expect(options.providerOptions).toEqual({
      amazonBedrock: { guardrailConfig: { guardrailIdentifier: "gr-123", guardrailVersion: "2" } },
    });
  });

  it("translates Persian to English", async () => {
    const { english, persian, roomId } = await mixedRoom();
    await persian.client.sendMessage(roomId, "صبح بخیر");
    expect((await history(english, roomId))[0]).toMatchObject({
      text: "صبح بخیر",
      language: "fa",
      translations: [{ language: "en", status: "done", text: "[en] صبح بخیر" }],
    });
  });

  it("translates nothing when everyone shares the sender's language", async () => {
    const owner = await signedInUser("Solo", bedrock);
    const roomId = await roomWith(owner);
    const sent = await owner.client.sendMessage(roomId, "Note to self");
    expect(sent.data.translations).toEqual([]);
    expect(generate).not.toHaveBeenCalled();
  });

  it("translates once for a retried send", async () => {
    const { english, roomId } = await mixedRoom();
    const clientId = crypto.randomUUID();
    await english.client.sendMessage(roomId, "Once", clientId);
    await english.client.sendMessage(roomId, "Once", clientId);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("leaves translations pending without Bedrock (local dev), for the sweep", async () => {
    const { english, persian, roomId } = await mixedRoom({});
    const sent = await english.client.sendMessage(roomId, "Later");
    expect(generate).not.toHaveBeenCalled();
    expect(await rows(sent.data.id)).toEqual([{ targetLanguage: "fa", status: "pending" }]);

    await sweepLater(SOON);
    expect((await history(persian, roomId))[0].translations).toEqual([
      { language: "fa", status: "done", text: "[fa] Later" },
    ]);
  });
});

describe("when translation fails", () => {
  it("still delivers the message, and the sweep retries once the lease runs out", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fakeModel(() => new Error("ThrottlingException"));
    const { english, persian, roomId } = await mixedRoom();
    const sent = await english.client.sendMessage(roomId, "Flaky");
    expect(sent.status).toBe(201);
    expect(await rows(sent.data.id)).toEqual([{ targetLanguage: "fa", status: "pending" }]);

    fakeModel();
    // Still leased by the failed attempt: the sweep leaves it.
    await sweepLater(31_000);
    expect(await rows(sent.data.id)).toEqual([{ targetLanguage: "fa", status: "pending" }]);

    await sweepLater(SOON);
    expect((await history(persian, roomId))[0].translations[0]).toMatchObject({ status: "done" });
  });

  it.each([
    ["empty", "   "],
    ["runaway", "x".repeat(1000)],
  ])("rejects %s model output instead of storing it", async (_label, text) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fakeModel(() => ({ text }));
    const { english, roomId } = await mixedRoom();
    const sent = await english.client.sendMessage(roomId, "Hello there");
    expect(await rows(sent.data.id)).toEqual([{ targetLanguage: "fa", status: "pending" }]);
  });

  it("withholds a translation the guardrail blocks, for good", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeModel(() => ({ text: "Sorry, I can't help with that.", finishReason: "content-filter" }));
    const { english, persian, roomId } = await mixedRoom();
    const feed = roomFeed(persian.id, roomId);
    const sent = await english.client.sendMessage(roomId, "Something nasty");
    expect(sent.status).toBe(201);
    const failed = { language: "fa", status: "failed", text: null };
    expect(feed.ofType("translation")).toEqual([
      { type: "translation", messageId: sent.data.id, translation: failed },
    ]);
    // The original stays readable; the canned reply is never stored or shown.
    expect((await history(persian, roomId))[0]).toMatchObject({
      text: "Something nasty",
      translations: [failed],
    });

    fakeModel();
    await sweepLater(SOON);
    expect(await rows(sent.data.id)).toEqual([{ targetLanguage: "fa", status: "failed" }]);
  });

  it("gives up after a day and tells the room", async () => {
    const { english, persian, roomId } = await mixedRoom({});
    const feed = roomFeed(persian.id, roomId);
    const sent = await english.client.sendMessage(roomId, "Too late");
    await sweepLater(DAY + SOON);
    expect(await rows(sent.data.id)).toEqual([{ targetLanguage: "fa", status: "failed" }]);
    expect(feed.ofType("translation")).toEqual([
      {
        type: "translation",
        messageId: sent.data.id,
        translation: { language: "fa", status: "failed", text: null },
      },
    ]);
  });
});

describe("the outbox", () => {
  it("translates each row once, however many workers try at the same time", async () => {
    const { english, roomId } = await mixedRoom({});
    const sent = await english.client.sendMessage(roomId, "Race");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    generate.mockImplementation((async () => {
      await gate;
      return { text: "[fa] Race", finishReason: "stop" };
    }) as unknown as typeof generateText);

    const workers = [1, 2, 3].map(() => translateMessage(translatingEnv, sent.data.id));
    release();
    await Promise.all(workers);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(await rows(sent.data.id)).toEqual([{ targetLanguage: "fa", status: "done" }]);
  });

  it("never overwrites a finished translation", async () => {
    const { english, persian, roomId } = await mixedRoom();
    const sent = await english.client.sendMessage(roomId, "Settled");
    await env.DB.prepare(
      `update "messageTranslation" set "status" = 'pending', "leaseUntil" = null where "messageId" = ?`,
    )
      .bind(sent.data.id)
      .run();
    // A slow worker that claimed it earlier finishes after another one did.
    fakeModel(() => ({ text: "[fa] second" }));
    await translateMessage(translatingEnv, sent.data.id);
    fakeModel(() => ({ text: "[fa] third" }));
    await translateMessage(translatingEnv, sent.data.id);
    expect((await history(persian, roomId))[0].translations[0].text).toBe("[fa] second");
  });

  it("doesn't store a translation for a message deleted while the model was working", async () => {
    const { english, roomId } = await mixedRoom({});
    const sent = await english.client.sendMessage(roomId, "Regret");
    generate.mockImplementation((async () => {
      await english.client.request(`/api/rooms/${roomId}/messages/${sent.data.id}`, {
        method: "DELETE",
      });
      return { text: "[fa] Regret", finishReason: "stop" };
    }) as unknown as typeof generateText);
    await translateMessage(translatingEnv, sent.data.id);
    // Deleting the message removed its translation rows; the late result didn't bring one back.
    expect(await rows(sent.data.id)).toEqual([]);
    expect((await history(english, roomId))[0]).toMatchObject({ text: "", translations: [] });
  });
});

describe("backfilling translations", () => {
  it("translates the latest messages for someone who joins, or switches, to a new language", async () => {
    const english = await signedInUser("Sam", bedrock);
    const persian = await signedInUser("Maman", bedrock);
    await persian.client.request("/api/me/language", {
      method: "PUT",
      body: { preferredLanguage: "fa" },
    });
    const roomId = await roomWith(english);
    const ids: string[] = [];
    for (let i = 0; i < BACKFILL_LIMIT + 5; i++) {
      ids.push((await english.client.sendMessage(roomId, `Message ${i}`)).data.id);
    }
    expect(generate).not.toHaveBeenCalled();

    const byLanguage = async (language: string) =>
      (
        await env.DB.prepare(
          `select t."messageId", t."status" from "messageTranslation" t
           join "message" m on m."id" = t."messageId"
           where m."roomId" = ? and t."targetLanguage" = ?`,
        )
          .bind(roomId, language)
          .all<{ messageId: string; status: string }>()
      ).results;

    const invite = await english.client.request(`/api/rooms/${roomId}/invitations`, {
      method: "POST",
      body: { email: persian.email },
    });
    await persian.client.request(`/api/invitations/${invite.data.id}/accept`, { method: "POST" });

    // The latest BACKFILL_LIMIT get rows; the newest few are translated right away.
    const fa = await byLanguage("fa");
    expect(fa.map((row) => row.messageId).toSorted()).toEqual(
      ids.slice(-BACKFILL_LIMIT).toSorted(),
    );
    const done = fa.filter((row) => row.status === "done").map((row) => row.messageId);
    expect(done.toSorted()).toEqual(ids.slice(-5).toSorted());

    // The sweep finishes the rest.
    await sweepLater(SOON);
    expect((await byLanguage("fa")).every((row) => row.status === "done")).toBe(true);

    await persian.client.request("/api/me", { method: "PATCH", body: { preferredLanguage: "de" } });
    expect(await byLanguage("de")).toHaveLength(BACKFILL_LIMIT);

    // Switching back finds the rows already there and costs nothing.
    const calls = generate.mock.calls.length;
    await persian.client.request("/api/me/language", {
      method: "PUT",
      body: { preferredLanguage: "fa" },
    });
    expect(generate.mock.calls.length).toBe(calls);
    expect(await byLanguage("fa")).toHaveLength(BACKFILL_LIMIT);
  }, 30_000);
});

describe("links in translations", () => {
  it("copies links through verbatim and translates only the text around them", async () => {
    const translate = vi.fn(async (text: string) => `«${text.toUpperCase()}» `);
    const provider: TranslationProvider = { provider: "fake", model: "fake", translate };
    const text = "see https://example.com/about-us, then\nread https://x.org/a?b=c 🙂";
    expect(await translateKeepingLinks(provider, text, "en", "fa")).toBe(
      "«SEE» https://example.com/about-us«, THEN\nREAD» https://x.org/a?b=c 🙂",
    );
    expect(translate.mock.calls.map(([input]) => input)).toEqual(["see", ", then\nread"]);
    // A bare link needs no model call at all.
    translate.mockClear();
    expect(await translateKeepingLinks(provider, "https://example.com", "en", "fa")).toBe(
      "https://example.com",
    );
    expect(translate).not.toHaveBeenCalled();
  });
});

describe("text at rest", () => {
  it("stores originals, translations and replies only as ciphertext", async () => {
    const { english, persian, roomId } = await mixedRoom();
    const first = await english.client.sendMessage(roomId, "Good morning");
    const reply = await persian.client.request(`/api/rooms/${roomId}/messages`, {
      method: "POST",
      body: { text: "صبح بخیر", clientId: crypto.randomUUID(), replyToId: first.data.id },
    });
    expect(reply.data.replyTo).toMatchObject({ id: first.data.id, text: "Good morning" });

    const dump = JSON.stringify([
      (await env.DB.prepare(`select * from "message" where "roomId" = ?`).bind(roomId).all())
        .results,
      (
        await env.DB.prepare(
          `select t.* from "messageTranslation" t join "message" m on m."id" = t."messageId"
           where m."roomId" = ?`,
        )
          .bind(roomId)
          .all()
      ).results,
    ]);
    expect(dump).not.toMatch(/Good morning|صبح بخیر/);
    expect(dump).toMatch(/"sealedText":"v1:/);

    const [original, answer] = await history(persian, roomId);
    expect(original).toMatchObject({
      text: "Good morning",
      translations: [{ language: "fa", status: "done", text: "[fa] Good morning" }],
    });
    expect(original).not.toHaveProperty("sealedText");
    expect(answer.text).toBe("صبح بخیر");
  });

  it("won't open ciphertext moved to another row", async () => {
    const sealed = await seal(env.MESSAGE_KEY, "secret", messageAad("a"));
    expect(await unseal(env.MESSAGE_KEY, sealed, messageAad("a"))).toBe("secret");
    await expect(unseal(env.MESSAGE_KEY, sealed, messageAad("b"))).rejects.toThrow();
  });

  it("refuses to send without a key rather than storing plaintext", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = await signedInUser("Keyless", { MESSAGE_KEY: { get: async () => "" } });
    const roomId = await roomWith({ client } as TestUser);
    const sent = await client.sendMessage(roomId, "Good morning");
    expect(sent.status).toBe(500);
    const stored = await env.DB.prepare(`select 1 from "message" where "roomId" = ?`)
      .bind(roomId)
      .first();
    expect(stored).toBeNull();
  });
});

describe("the whole product", () => {
  it("lets an English and a Persian speaker talk, share images, and come back to their history", async () => {
    // 1–2. Both have accounts, each with their language.
    const alex = await signedInUser("Alex", bedrock);
    const maman = await signedInUser("Maman", bedrock);
    await maman.client.request("/api/me/language", {
      method: "PUT",
      body: { preferredLanguage: "fa" },
    });

    // 3–5. Alex creates a private room and invites her by link; she joins.
    const roomId = await roomWith(alex);
    const invite = await alex.client.request(`/api/rooms/${roomId}/invitations`, {
      method: "POST",
      body: { email: maman.email },
    });
    const token = new URL(invite.data.inviteUrl).pathname.split("/").at(-1)!;
    expect(
      (await maman.client.request("/api/invite/accept", { method: "POST", body: { token } })).data,
    ).toEqual({ roomId });
    const alexFeed = roomFeed(alex.id, roomId);
    const mamanFeed = roomFeed(maman.id, roomId);

    // 6–9. Alex writes in English; the original reaches her, then the Persian translation.
    const hello = (await alex.client.sendMessage(roomId, "Hi Maman, how are you?")).data;
    expect((await mamanFeed.next("message")).message.translations).toEqual([
      { language: "fa", status: "pending", text: null },
    ]);
    expect(await mamanFeed.next("translation")).toMatchObject({
      messageId: hello.id,
      translation: { language: "fa", status: "done", text: "[fa] Hi Maman, how are you?" },
    });

    // 10–11. She replies in Persian; Alex gets English.
    const reply = (await maman.client.sendMessage(roomId, "خوبم عزیزم")).data;
    expect(reply.language).toBe("fa");
    expect(alexFeed.ofType("translation").at(-1)).toMatchObject({
      messageId: reply.id,
      translation: { language: "en", status: "done", text: "[en] خوبم عزیزم" },
    });

    // 13. Both share images.
    for (const { client } of [alex, maman]) {
      const target = (
        await client.request(`/api/rooms/${roomId}/uploads`, {
          method: "POST",
          body: { contentType: "image/png", size: png.byteLength },
        })
      ).data as UploadTarget;
      const put = await client.fetch(target.url, {
        method: "PUT",
        headers: target.headers,
        body: png,
      });
      expect(put.status).toBe(200);
      const sent = await client.request(`/api/rooms/${roomId}/messages`, {
        method: "POST",
        body: { clientId: crypto.randomUUID(), attachment: { token: target.token } },
      });
      expect(sent.status).toBe(201);
    }

    // 14. Both sign out and back in; 12. history keeps every original next to its translation.
    for (const person of [alex, maman]) {
      const signedIn = person.client.token;
      await person.client.request("/api/session/sign-out", { method: "POST" });
      person.client.token = null;
      expect((await person.client.request(`/api/rooms/${roomId}/messages`)).status).toBe(401);
      person.client.token = signedIn;
      const messages = await history(person, roomId);
      expect(messages).toHaveLength(4);
      expect(messages[0]).toMatchObject({
        text: "Hi Maman, how are you?",
        language: "en",
        translations: [{ language: "fa", status: "done" }],
      });
      expect(messages[1]).toMatchObject({
        text: "خوبم عزیزم",
        language: "fa",
        translations: [{ language: "en", status: "done" }],
      });
      for (const image of messages.slice(2)) {
        const response = await person.client.fetch(image.attachments[0].url, { bearer: false });
        expect(response.status).toBe(200);
        await response.arrayBuffer();
      }
    }
  }, 30_000);
});
