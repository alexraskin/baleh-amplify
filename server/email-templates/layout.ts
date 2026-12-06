/*
 * Account email templates. One responsive layout, Baleh's tokens inlined because
 * email clients ignore stylesheets: warm background, white card, green button.
 */
// ponytail: English only. Add a Persian copy keyed by the user's preferredLanguage when needed.

const colors = {
  bg: "#F7F6F2",
  surface: "#FFFFFF",
  text: "#252620",
  muted: "#85857D",
  border: "#E8E6DF",
  accent: "#477B65",
};

const font =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, 'Helvetica Neue', Arial, sans-serif";

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export interface Content {
  subject: string;
  heading: string;
  paragraphs: string[];
  button: string;
  /** Small print under the button, e.g. expiry. */
  note: string;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function layout(c: Content, url: string): string {
  const href = escapeHtml(url);
  const paragraphs = c.paragraphs
    .map(
      (paragraph) =>
        `<p style="margin:0 0 16px;font-size:15px;line-height:24px;color:${colors.text};">${escapeHtml(paragraph)}</p>`,
    )
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(c.subject)}</title>
</head>
<body style="margin:0;padding:0;background:${colors.bg};font-family:${font};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${colors.bg};">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;">
<tr><td style="padding:0 4px 20px;font-size:20px;font-weight:700;letter-spacing:-0.02em;color:${colors.accent};">Baleh</td></tr>
<tr><td style="background:${colors.surface};border:1px solid ${colors.border};border-radius:16px;padding:32px 28px;">
<h1 style="margin:0 0 20px;font-size:20px;line-height:28px;font-weight:600;color:${colors.text};">${escapeHtml(c.heading)}</h1>
${paragraphs}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;">
<tr><td style="border-radius:12px;background:${colors.accent};">
<a href="${href}" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#FFFFFF;text-decoration:none;border-radius:12px;">${escapeHtml(c.button)}</a>
</td></tr>
</table>
<p style="margin:0 0 16px;font-size:13px;line-height:20px;color:${colors.muted};">${escapeHtml(c.note)}</p>
<p style="margin:0;font-size:13px;line-height:20px;color:${colors.muted};">If the button doesn't work, copy this link into your browser:<br><a href="${href}" style="color:${colors.accent};word-break:break-all;">${href}</a></p>
</td></tr>
<tr><td style="padding:20px 4px 0;font-size:12px;line-height:18px;color:${colors.muted};">Baleh · Conversations across languages</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

export function plainText(c: Content, url: string): string {
  return [c.heading, "", ...c.paragraphs.flatMap((p) => [p, ""]), `${c.button}: ${url}`, "", c.note]
    .join("\n")
    .trim();
}
