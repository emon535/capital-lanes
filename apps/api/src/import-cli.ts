import { readFile } from "node:fs/promises";
import type { BookingRecord } from "@capitallanes/booking";
import { createDb } from "@capitallanes/db";
import { importRecords } from "./services/import";

// node --env-file=/etc/capitallanes/api.env dist/import.mjs /var/lib/capitallanes/bookings.jsonl
const file = process.argv[2];
const url = process.env.DATABASE_URL;
if (!file || !url) {
  console.error("Usage: DATABASE_URL=... node import.mjs <bookings.jsonl>");
  process.exit(1);
}
const lines = (await readFile(file, "utf8")).split("\n").filter((l) => l.trim());
const records = lines.map((l) => JSON.parse(l) as BookingRecord);
const { db, close } = createDb(url, { max: 1, appName: "capitallanes-import" });
try {
  const r = await importRecords(db, records);
  console.log(`Imported ${r.imported}, skipped ${r.skipped} (already in the database or invalid).`);
} finally {
  await close();
}
