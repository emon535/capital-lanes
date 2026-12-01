import "server-only";

// Per-IP limits for booking requests, kept in memory (resets on restart). Nginx limits too.
// Only bookings that went through count towards LIMIT, so someone retrying after an error
// (a refused price, a typo, the API being down) is not locked out. Every attempt counts
// towards the looser ATTEMPT_LIMIT, which stops a script from hammering the form.
const WINDOW_MS = 30 * 60_000;
const LIMIT = 5;
const ATTEMPT_LIMIT = 20;
const booked = new Map<string, number[]>();
const attempts = new Map<string, number[]>();

function recent(map: Map<string, number[]>, ip: string, now: number) {
  const r = (map.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  map.set(ip, r);
  if (map.size > 5000) map.clear();
  return r;
}

/** Call once per submission, before doing any work. True means refuse it. */
export function bookingLimited(ip: string, now = Date.now()) {
  const a = recent(attempts, ip, now);
  a.push(now);
  return a.length > ATTEMPT_LIMIT || recent(booked, ip, now).length >= LIMIT;
}

/** Call after a booking has been stored. */
export function recordBooking(ip: string, now = Date.now()) {
  recent(booked, ip, now).push(now);
}
