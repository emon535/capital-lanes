import { migrateAndSeed } from "./migrate";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
await migrateAndSeed(url);
console.log("Database is up to date.");
