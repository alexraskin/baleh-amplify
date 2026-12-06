import type { Content } from "./layout.ts";

export const changeEmail = (hi: string): Content => ({
  subject: "Approve your new Baleh email address",
  heading: "Change your email address",
  paragraphs: [
    hi,
    "Someone asked to change the email address for your Baleh account.",
    "If this was you, approve the change and we'll send a verification link to the new address. Your email won't change until that link is opened too.",
  ],
  button: "Approve change",
  note: "This link expires in 24 hours. If you didn't ask for this, ignore this email and change your password.",
});
