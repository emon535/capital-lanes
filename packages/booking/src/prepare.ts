import type { JourneyInput, JourneyQuote } from "@capitallanes/maps";
import type { CreateBooking } from "./contract";
import { newBookingId } from "./id";
import { londonIso } from "./london";
import { bookingPrice } from "./price";
import type { BookingRecord } from "./record";
import { checkPickup, phoneE164 } from "./schema";

// Turns a validated booking request into a priced BookingRecord. Pure apart from the injected
// quote function, so the API (with Postgres) and the website's no-database fallback share it.

export type PrepareError =
  | { code: "TOO_SOON" | "INVALID_TIME" }
  | { code: "UNPRICEABLE" }
  | { code: "PRICE_CHANGED"; newQuotedPence: number };

export type Prepared = {
  ok: true;
  record: BookingRecord;
  /** The quote the price came from, to store with the booking. */
  quote: Extract<JourneyQuote, { ok: true }>;
};

export interface PrepareDeps {
  quote: (input: JourneyInput) => Promise<JourneyQuote>;
  now?: Date;
  /** Whether the first-ride discount may be given (no earlier booking by this customer). */
  firstRideEligible: boolean;
  source?: BookingRecord["source"];
  newReference?: (now: Date) => string;
}

export async function prepareBooking(b: CreateBooking, deps: PrepareDeps): Promise<Prepared | ({ ok: false } & PrepareError)> {
  const now = deps.now ?? new Date();
  const pickup = checkPickup(b.journey.date, b.journey.time, now);
  if (!pickup.ok) return { ok: false, code: pickup.reason === "TOO_SOON" ? "TOO_SOON" : "INVALID_TIME" };

  const car = b.journey.vehicleClass;
  const q = await deps.quote({
    from: b.journey.pickup.text,
    fromId: b.journey.pickup.placeId,
    to: b.journey.dropoff.text,
    toId: b.journey.dropoff.placeId,
    vehicles: [car],
    time: b.journey.time,
    sessionToken: b.placesSession,
  });
  const quote = q.ok ? q.quotes[car] : undefined;
  if (!q.ok || !quote) return { ok: false, code: "UNPRICEABLE" };
  if (b.shownPence !== undefined && b.shownPence !== quote.pricePence) {
    return { ok: false, code: "PRICE_CHANGED", newQuotedPence: quote.pricePence };
  }

  const applyFirstRide = b.firstRide && deps.firstRideEligible;
  const record: BookingRecord = {
    reference: (deps.newReference ?? newBookingId)(now),
    version: 1,
    source: deps.source ?? "web",
    status: "requested",
    createdAt: londonIso(now),
    customer: { name: b.customer.name, email: b.customer.email, phone: phoneE164(b.customer.phone)! },
    journey: {
      pickup: { text: b.journey.pickup.text, placeId: b.journey.pickup.placeId, postcode: q.pickup.postcode },
      dropoff: { text: b.journey.dropoff.text, placeId: b.journey.dropoff.placeId, postcode: q.dropoff.postcode },
      pickupAt: londonIso(pickup.at),
      passengers: b.journey.passengers,
      vehicleClass: car,
      distanceMeters: q.route?.distanceMeters,
      durationSeconds: q.route?.durationSeconds,
      priceKind: quote.kind,
    },
    price: {
      ...bookingPrice(quote.pricePence, applyFirstRide),
      firstRideClaimed: b.firstRide,
      firstRideApplied: applyFirstRide,
    },
    promoCode: b.promoCode,
    payment: { method: b.payment, status: "pending" },
    extra: { bags: b.journey.bags, quoteNote: b.notes.quote, driverNotes: b.notes.driver },
  };
  return { ok: true, record, quote: q };
}
