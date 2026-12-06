// Local development: the API server (restarting on change) beside Vite, which proxies /api
// to it. `aws amplifygen3 local run` starts this as the app's dev server, with the local
// backend's AMPLIFY_BACKEND_URL and publishable key in the environment.
import { spawn } from "node:child_process";

const children = [
  spawn("node", ["--watch", "--env-file-if-exists=.env.local", "server/main.ts"], {
    stdio: "inherit",
    env: { ...process.env, PORT: "8787", ENVIRONMENT: "development" },
  }),
  spawn("npx", ["vite", "--port", process.env.PORT ?? "3000", "--strictPort"], {
    stdio: "inherit",
  }),
];

const stop = () => {
  for (const child of children) child.kill("SIGTERM");
  process.exit();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
for (const child of children) child.on("exit", stop);
