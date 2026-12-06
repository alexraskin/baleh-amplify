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
export default defineConfig({
  plugins: [react(), tailwindcss(), contentSecurityPolicy()],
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
