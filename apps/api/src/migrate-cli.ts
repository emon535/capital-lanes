import { fileURLToPath } from "node:url";
import { migrateAndSeed } from "@capitallanes/db";

// Run on every deploy before the new API starts (see infra/deploy.sh). Safe to run repeatedly:
// drizzle applies only migrations it has not recorded in drizzle.__drizzle_migrations.
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
// Bundled (dist/migrate.mjs): the SQL files sit beside it in dist/drizzle.
const bundled = import.meta.url.endsWith(".mjs");
await migrateAndSeed(url, process.env.MIGRATIONS_DIR ?? (bundled ? fileURLToPath(new URL("./drizzle", import.meta.url)) : undefined));
console.log("Database is up to date.");
