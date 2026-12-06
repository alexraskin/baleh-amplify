import { fileURLToPath, URL } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const origin = (url: string | undefined) => (url ? new URL(url).origin : "");

/**
 * The static site gets no response headers of its own on Amplify, so its CSP is a meta tag.
 * (frame-ancestors can't be set that way; the API sends its own headers.) connect-src names
 * the hosts the browser talks to: the auth backend, the media bucket (presigned uploads)
 * and the AppSync Events socket.
 */
function contentSecurityPolicy(): Plugin {
  const connect = [
    "'self'",
    origin(process.env.AMPLIFY_BACKEND_URL),
    origin(process.env.VITE_MEDIA_ORIGIN),
    process.env.VITE_REALTIME_URL
      ? new URL(process.env.VITE_REALTIME_URL).origin.replace(/^https/, "wss")
      : "",
  ].filter(Boolean);
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "media-src 'self' blob:",
    `connect-src ${connect.join(" ")}`,
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; ");
  return {
    name: "baleh-csp",
    transformIndexHtml: (html, context) =>
      // The dev server injects inline scripts (React refresh); only the build is locked down.
      context.server
        ? html.replace(/\s*<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
        : html.replace("%BALEH_CSP%", policy),
  };
}

// https://vite.dev/config/
/**
 * Preloads the fonts the first screen needs, so text doesn't wait for the CSS to discover them:
 * Inter's Latin subset (all UI text) and Vazirmatn's Arabic-script subset (Persian and Arabic
 * messages show up whatever the interface language). Other subsets load on demand. File names
 * carry content hashes, so they're read from the bundle.
 */
function preloadFonts(): Plugin {
  const wanted = [
    /^inter-latin-wght-normal-.*\.woff2$/,
    /^vazirmatn-arabic-wght-normal-.*\.woff2$/,
  ];
  return {
    name: "baleh-preload-fonts",
    apply: "build",
    transformIndexHtml: (_html, context) =>
      Object.values(context.bundle ?? {})
        .filter((asset) =>
          wanted.some((pattern) => pattern.test(asset.fileName.split("/").pop() ?? "")),
        )
        .map((asset) => ({
          tag: "link",
          attrs: {
            rel: "preload",
            as: "font",
            type: "font/woff2",
            href: `/${asset.fileName}`,
            // Fonts are fetched in CORS mode; without this the preload isn't reused.
            crossorigin: "",
          },
          injectTo: "head" as const,
        })),
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), contentSecurityPolicy(), preloadFonts()],
  // The backend's URL and publishable key (not a secret) are inlined at build time, from
  // the variables Amplify sets for each deployment and `local run` sets for the dev server.
  define: {
    "import.meta.env.AMPLIFY_BACKEND_URL": JSON.stringify(process.env.AMPLIFY_BACKEND_URL ?? ""),
    "import.meta.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY": JSON.stringify(
      process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY ?? "",
    ),
  },
  server: {
    proxy: { "/api": "http://localhost:8787" },
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@shared": fileURLToPath(new URL("./shared", import.meta.url)),
    },
  },
});
