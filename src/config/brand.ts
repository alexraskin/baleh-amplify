/**
 * Product branding. Everything user-facing that names the product reads from
 * here so a rename touches one file (plus `index.html` and `amplify.jsonc`).
 */
export const brand = {
  name: "Baleh",
  supportEmail: "hi@alexraskin.com",
  sourceUrl: "https://github.com/alexraskin/baleh-amplify",
} as const;

export function pageTitle(title?: string): string {
  return title ? `${title} · ${brand.name}` : brand.name;
}
