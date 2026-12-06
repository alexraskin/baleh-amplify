// Bundles the API server into one ES module for Amplify's Node.js adapter, which traces
// node_modules from it (packages stay external: sharp and pg load native or optional code).
import { build } from "esbuild";

await build({
  entryPoints: ["server/main.ts"],
  outfile: "dist-server/server.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  packages: "external",
  sourcemap: true,
  logLevel: "info",
});
