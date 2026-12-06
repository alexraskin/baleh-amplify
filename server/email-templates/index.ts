import type { AccountEmailJob, AccountEmailKind } from "../email.ts";
import { changeEmail } from "./change-email.ts";
import { layout, plainText, type Content, type RenderedEmail } from "./layout.ts";
import { passwordChanged } from "./password-changed.ts";
import { resetPassword } from "./reset-password.ts";
import { twoFactorDisabled } from "./two-factor-disabled.ts";
import { twoFactorEnabled } from "./two-factor-enabled.ts";
import { verifyEmail } from "./verify-email.ts";
import { welcome } from "./welcome.ts";

export type { RenderedEmail } from "./layout.ts";

const templates: Record<AccountEmailKind, (hi: string) => Content> = {
  "verify-email": verifyEmail,
  "reset-password": resetPassword,
  welcome,
  "password-changed": passwordChanged,
  "two-factor-enabled": twoFactorEnabled,
  "two-factor-disabled": twoFactorDisabled,
  "change-email": changeEmail,
};

export function renderAccountEmail({ kind, name, url }: AccountEmailJob): RenderedEmail {
  const c = templates[kind](`Hi ${name},`);
  return { subject: c.subject, html: layout(c, url), text: plainText(c, url) };
}
