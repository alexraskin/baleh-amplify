import type { Content } from "./layout.ts";

export const twoFactorEnabled = (hi: string): Content => ({
  subject: "Security notification from Baleh",
  heading: "Two-step verification was turned on",
  paragraphs: [
    hi,
    "Two-step verification was just turned on for your Baleh account. Signing in now needs a code from an authenticator app.",
    "If this was you, there's nothing else to do. If it wasn't, someone has your password: reset it now.",
  ],
  button: "Reset password",
  note: "We send this email for important changes to your account's security.",
});
