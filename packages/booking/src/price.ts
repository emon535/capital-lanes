import { FIRST_RIDE_DISCOUNT_PERCENT, firstRidePrice } from "@capitallanes/pricing";

export interface BookingDiscount {
  kind: "first_ride";
  percent: number;
  /** Amount taken off, in pence. */
  pence: number;
}

export interface BookingPrice {
  currency: "GBP";
  /** Calculator fare for the chosen class, before any discount. */
  quotedPence: number;
  discount: BookingDiscount | null;
  /** What the customer pays. */
  finalPence: number;
}

/**
 * Price for a booking. The fare always comes from the server-side calculator, never from the form.
 * Promo codes are recorded but not applied yet.
 */
export function bookingPrice(
  quotedPence: number,
  firstRide: boolean,
  percent: number = FIRST_RIDE_DISCOUNT_PERCENT,
): BookingPrice {
  if (!Number.isInteger(quotedPence) || quotedPence <= 0) throw new RangeError("quotedPence must be a positive integer");
  const finalPence = firstRide ? firstRidePrice(quotedPence, percent) : quotedPence;
  return {
    currency: "GBP",
    quotedPence,
    discount: finalPence < quotedPence ? { kind: "first_ride", percent, pence: quotedPence - finalPence } : null,
    finalPence,
  };
}
