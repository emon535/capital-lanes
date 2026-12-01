import { describe, expect, it } from "vitest";
import type { JourneyQuote } from "@capitallanes/maps";
import { CreateBookingSchema, toCreateBookingInput } from "./contract";
import { prepareBooking } from "./prepare";
import { BookingFormSchema } from "./schema";
import { BOOKING_STATUSES, canTransition, nextStatuses } from "./state";

describe("booking state machine", () => {
  it("lets staff confirm, assign and complete", () => {
    expect(canTransition("requested", "confirmed", "admin")).toBe(true);
    expect(canTransition("confirmed", "assigned", "admin")).toBe(true);
    expect(canTransition("assigned", "completed", "driver")).toBe(true);
  });
  it("never leaves a final state", () => {
    for (const s of ["completed", "no_show", "cancelled"] as const) {
      for (const to of BOOKING_STATUSES) expect(canTransition(s, to, "admin")).toBe(false);
    }
  });
  it("does not let customers or drivers confirm", () => {
    expect(canTransition("requested", "confirmed", "customer")).toBe(false);
    expect(canTransition("requested", "confirmed", "driver")).toBe(false);
    expect(nextStatuses("requested", "customer")).toEqual(["cancelled"]);
  });
});

const NOW = new Date("2026-12-01T12:00:00Z");
const form = {
  name: "Ada Lovelace",
  phone: "07700 900123",
  email: "ada@example.com",
  from: "E14 5AB",
  fromId: "bad id!",
  to: "Heathrow T5",
  date: "2026-12-02",
  time: "09:30",
  pax: "2",
  car: "standard",
  firstRide: "on",
  payment: "worldpay_online",
};
const quote = async (): Promise<JourneyQuote> => ({
  ok: true,
  quotes: { standard: { ok: true, kind: "fixed", airport: "LHR", pricePence: 9000 } } as never,
  pickup: { text: "E14 5AB", postcode: "E14 5AB" },
  dropoff: { text: "Heathrow T5" },
  route: null,
});

describe("website form -> API contract -> priced record", () => {
  const input = CreateBookingSchema.parse(toCreateBookingInput(BookingFormSchema.parse(form)));

  it("drops unusable place ids and keeps the rest", () => {
    expect(input.journey.pickup).toEqual({ text: "E14 5AB", placeId: undefined });
    expect(input.firstRide).toBe(true);
  });

  it("applies the first-ride discount only when eligible", async () => {
    const yes = await prepareBooking(input, { quote, now: NOW, firstRideEligible: true });
    const no = await prepareBooking(input, { quote, now: NOW, firstRideEligible: false });
    expect(yes.ok && yes.record.price).toMatchObject({ finalPence: 7200, firstRideApplied: true });
    expect(no.ok && no.record.price).toMatchObject({ finalPence: 9000, firstRideClaimed: true, firstRideApplied: false });
  });

  it("refuses a changed price and a too-soon pick-up", async () => {
    expect(await prepareBooking({ ...input, shownPence: 8000 }, { quote, now: NOW, firstRideEligible: true })).toEqual({
      ok: false,
      code: "PRICE_CHANGED",
      newQuotedPence: 9000,
    });
    const soon = { ...input, journey: { ...input.journey, date: "2026-12-01", time: "12:30" } };
    expect(await prepareBooking(soon, { quote, now: NOW, firstRideEligible: true })).toEqual({ ok: false, code: "TOO_SOON" });
  });
});
