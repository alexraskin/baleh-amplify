import type { Content } from "./layout.ts";

export const resetPassword = (hi: string): Content => ({
  subject: "Reset your Baleh password",
  heading: "Reset your password",
  paragraphs: [hi, "Someone asked to reset the password for your Baleh account."],
  button: "Choose a new password",
  note: "This link expires in 1 hour and works once. If you didn't ask for this, you can ignore this email; your password won't change.",
});
