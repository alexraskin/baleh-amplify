import type { Content } from "./layout.ts";

export const welcome = (hi: string): Content => ({
  subject: "Welcome to Baleh",
  heading: "Welcome to Baleh",
  paragraphs: [
    hi,
    "Baleh lets people who speak different languages talk naturally. Write in your own language, and everyone in the room reads your messages in theirs.",
    "Create a room, invite the people you talk to, and start a conversation.",
  ],
  button: "Open Baleh",
  note: "You're receiving this because you just verified your email address.",
});
