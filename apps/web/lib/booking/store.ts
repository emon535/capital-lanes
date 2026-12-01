import "server-only";

import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { BookingRecord } from "@capitallanes/booking";

// Until Postgres arrives, every booking is also appended to a JSON Lines file, so nothing is
// lost if an email bounces. Set BOOKINGS_FILE on the server (outside the release folder, which
// is replaced on every deploy). In development it defaults to apps/web/.data/bookings.jsonl.

function bookingsFile() {
  const f = process.env.BOOKINGS_FILE?.trim();
  if (f) return f;
  return process.env.NODE_ENV === "production" ? null : path.join(process.cwd(), ".data", "bookings.jsonl");
}

/** True if the booking was written (or no file is configured). */
export async function saveBooking(b: BookingRecord): Promise<{ saved: boolean; configured: boolean }> {
  const file = bookingsFile();
  if (!file) return { saved: false, configured: false };
  try {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await appendFile(file, JSON.stringify(b) + "\n", { encoding: "utf8", mode: 0o600 });
    return { saved: true, configured: true };
  } catch (err) {
    console.error(`[booking] could not save ${b.reference}`, err);
    return { saved: false, configured: true };
  }
}
