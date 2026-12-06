import type { Content } from "./layout.ts";

export const passwordChanged = (hi: string): Content => ({
  subject: "Security notification from Baleh",
  heading: "Your password was changed",
  paragraphs: [
    hi,
    "The password for your Baleh account was just changed, and you were signed out everywhere else.",
    "If this was you, there's nothing else to do. If it wasn't, reset your password now.",
  ],
  button: "Reset password",
  note: "We send this email for important changes to your account's security.",
});
