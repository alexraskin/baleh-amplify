import type { Content } from "./layout.ts";

export const verifyEmail = (hi: string): Content => ({
  subject: "Verify your Baleh email address",
  heading: "Verify your email address",
  paragraphs: [hi, "Confirm this is your email address to use it with your Baleh account."],
  button: "Verify email address",
  note: "This link expires in 24 hours and works once. If you didn't ask for this, you can ignore this email.",
});
