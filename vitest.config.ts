import path from "node:path";

import { defineConfig } from "vitest/config";

export default defineConfig({
  // Same as vite.config.ts, for tests that load browser modules.
  resolve: {
    alias: {
      "@": path.join(import.meta.dirname, "src"),
      "@shared": path.join(import.meta.dirname, "shared"),
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    // Integration tests against the local Amplify stack are being ported from the Workers
    // runtime; until then only the pure unit tests run.
    exclude: ["test/integration/**"],
  },
});
