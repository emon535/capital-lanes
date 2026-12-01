import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb } from "./client";
import { seedVehicleClasses } from "./seed";

/** Folder with the SQL migrations. Overridable because the deployed bundle ships them beside it. */
export const defaultMigrationsFolder = () =>
  process.env.MIGRATIONS_DIR ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "drizzle");

/** Applies pending migrations (in one transaction, under an advisory lock) and the reference data. */
export async function migrateAndSeed(url: string, migrationsFolder = defaultMigrationsFolder()) {
  const { db, close } = createDb(url, { max: 1, appName: "capitallanes-migrate" });
  try {
    await migrate(db, { migrationsFolder });
    await seedVehicleClasses(db);
  } finally {
    await close();
  }
}
