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
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["test/**/*.test.ts"],
          exclude: ["test/integration/**"],
        },
      },
      {
        // The API in-process against the local Amplify stack's Postgres (`mise run dev`).
        extends: true,
        test: {
          name: "integration",
          include: ["test/integration/**/*.test.ts"],
          // One database, and sweeps that work on every row in it: one file at a time.
          fileParallelism: false,
          globalSetup: ["test/integration/global-setup.ts"],
          setupFiles: ["test/integration/setup.ts"],
          testTimeout: 15_000,
          env: {
            AMPLIFY_BACKEND_URL: "http://localhost:3001",
            // Realtime publishes are signed, then land on the harness's fake AppSync.
            AWS_ACCESS_KEY_ID: "test",
            AWS_SECRET_ACCESS_KEY: "test",
            AWS_REGION: "us-east-1",
          },
        },
      },
    ],
  },
});
