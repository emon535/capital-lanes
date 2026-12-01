// Bundles the API into two self-contained files (no node_modules needed on the server):
//   dist/server.mjs   the HTTP API
//   dist/migrate.mjs  applies database migrations; dist/drizzle holds the SQL
//   dist/import.mjs   loads the website's bookings.jsonl into the database
//   dist/admin-user.mjs  creates / resets dashboard logins
import { build } from "esbuild";
import { cp, rm } from "node:fs/promises";

await rm("dist", { recursive: true, force: true });
await build({
  entryPoints: {
    server: "src/server.ts",
    migrate: "src/migrate-cli.ts",
    import: "src/import-cli.ts",
    "admin-user": "src/admin-user-cli.ts",
  },
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: true,
  legalComments: "none",
  // Some CommonJS dependencies call require(); give ESM output a working one.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: "info",
});
await cp("../../packages/db/drizzle", "dist/drizzle", { recursive: true });
