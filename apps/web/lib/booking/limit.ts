import "server-only";

// Per-IP limit for booking requests, kept in memory (resets on restart). Nginx limits too.
const hits = new Map<string, number[]>();
const LIMIT = 5;
const WINDOW_MS = 30 * 60_000;

export function bookingLimited(ip: string) {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > LIMIT;
}
