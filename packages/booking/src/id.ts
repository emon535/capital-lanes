import { londonParts } from "./london";

// Booking reference: CL-<London date of booking>-<4 random characters>, e.g. CL-20261128-7K3Q.
// Crockford-style alphabet: no 0/O, 1/I/L or U, so it reads well over the phone.
// 30^4 = 810k per day, so a clash is very unlikely at our volumes; once bookings live in
// Postgres the unique index on `reference` catches the rare one and we draw again.

export const BOOKING_ID_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const SUFFIX_LENGTH = 4;

export const BOOKING_ID_RE = new RegExp(`^CL-\\d{8}-[${BOOKING_ID_ALPHABET}]{${SUFFIX_LENGTH}}$`);

/** Uniform enough for 30 symbols: the modulo bias on 2^32 is below one in 100 million. */
const secureRandom = (max: number) => globalThis.crypto.getRandomValues(new Uint32Array(1))[0]! % max;

export function newBookingId(now: Date = new Date(), rand: (max: number) => number = secureRandom): string {
  const day = londonParts(now).date.replaceAll("-", "");
  let suffix = "";
  for (let i = 0; i < SUFFIX_LENGTH; i++) suffix += BOOKING_ID_ALPHABET[rand(BOOKING_ID_ALPHABET.length)];
  return `CL-${day}-${suffix}`;
}

export const isBookingId = (s: string) => BOOKING_ID_RE.test(s);
