import { describe, expect, it } from "vitest";
import {
  BookingFormSchema,
  bookingPrice,
  checkPickup,
  isBookingId,
  londonIso,
  londonLocalToInstant,
  newBookingId,
  phoneE164,
} from "./index";

describe("newBookingId", () => {
  it("uses the London date of booking", () => {
    // 23:30 UTC on 30 June is already 1 July in London (BST).
    const id = newBookingId(new Date("2026-06-30T23:30:00Z"), () => 0);
    expect(id).toBe("CL-20260701-2222");
  });
  it("matches its own pattern and avoids look-alike characters", () => {
    for (let i = 0; i < 200; i++) {
      const id = newBookingId();
      expect(isBookingId(id)).toBe(true);
      expect(id.slice(12)).not.toMatch(/[01OILU]/);
    }
  });
});

describe("London time", () => {
  it("converts winter (GMT) and summer (BST) times", () => {
    expect(londonLocalToInstant("2026-01-15", "09:00")?.toISOString()).toBe("2026-01-15T09:00:00.000Z");
    expect(londonLocalToInstant("2026-07-15", "09:00")?.toISOString()).toBe("2026-07-15T08:00:00.000Z");
  });
  it("handles the days the clocks change", () => {
    // 29 March 2026: 01:00 GMT -> 02:00 BST.
    expect(londonLocalToInstant("2026-03-29", "00:30")?.toISOString()).toBe("2026-03-29T00:30:00.000Z");
    expect(londonLocalToInstant("2026-03-29", "03:00")?.toISOString()).toBe("2026-03-29T02:00:00.000Z");
    // 25 October 2026: 02:00 BST -> 01:00 GMT.
    expect(londonLocalToInstant("2026-10-25", "00:30")?.toISOString()).toBe("2026-10-24T23:30:00.000Z");
    expect(londonLocalToInstant("2026-10-25", "03:00")?.toISOString()).toBe("2026-10-25T03:00:00.000Z");
  });
  it("rejects impossible dates", () => {
    expect(londonLocalToInstant("2026-02-31", "10:00")).toBeNull();
    expect(londonLocalToInstant("2026-02-10", "25:00")).toBeNull();
  });
  it("writes ISO with the London offset", () => {
    expect(londonIso(new Date("2026-07-15T08:00:00Z"))).toBe("2026-07-15T09:00:00+01:00");
    expect(londonIso(new Date("2026-01-15T09:00:00Z"))).toBe("2026-01-15T09:00:00+00:00");
  });
});

describe("checkPickup", () => {
  const now = new Date("2026-11-28T21:00:00Z");
  it("needs at least an hour's notice", () => {
    expect(checkPickup("2026-11-28", "21:30", now)).toEqual({ ok: false, reason: "TOO_SOON" });
    expect(checkPickup("2026-11-28", "22:00", now).ok).toBe(true);
  });
  it("rejects the past", () => {
    expect(checkPickup("2026-11-27", "22:00", now)).toEqual({ ok: false, reason: "TOO_SOON" });
  });
});

describe("bookingPrice", () => {
  it("shows the calculated fare and the first-ride price", () => {
    expect(bookingPrice(9000, true)).toEqual({
      currency: "GBP",
      quotedPence: 9000,
      discount: { kind: "first_ride", percent: 20, pence: 1800 },
      finalPence: 7200,
    });
  });
  it("charges the full fare when it is not a first ride", () => {
    expect(bookingPrice(9000, false)).toMatchObject({ discount: null, finalPence: 9000 });
  });
  it("refuses a missing fare", () => {
    expect(() => bookingPrice(0, true)).toThrow();
  });
});

describe("phoneE164", () => {
  it("normalises UK and international numbers", () => {
    expect(phoneE164("07514 347772")).toBe("+447514347772");
    expect(phoneE164("+44 20 4509 9331")).toBe("+442045099331");
    expect(phoneE164("0033 1 23 45 67 89")).toBe("+33123456789");
    expect(phoneE164("12")).toBeNull();
  });
});

describe("BookingFormSchema", () => {
  const valid = {
    name: "Ada Lovelace",
    phone: "07514 347772",
    email: " Ada@Example.com ",
    from: "10 Downing Street, London SW1A 2AA",
    to: "Heathrow Airport, Hounslow TW6",
    date: "2026-12-01",
    time: "09:30",
    pax: "2",
    car: "executive",
    firstRide: "on",
    promoCode: " winter10 ",
    payment: "worldpay_online",
    shownPence: "13000",
  };
  it("accepts a complete booking and tidies it", () => {
    const r = BookingFormSchema.parse(valid);
    expect(r).toMatchObject({ email: "ada@example.com", pax: 2, firstRide: true, promoCode: "WINTER10", shownPence: 13000 });
    expect(r.fromId).toBeUndefined();
  });
  it("treats a missing checkbox as no first ride, and an empty promo code as none", () => {
    const r = BookingFormSchema.parse({ ...valid, firstRide: undefined, promoCode: "" });
    expect(r.firstRide).toBe(false);
    expect(r.promoCode).toBeUndefined();
  });
  it("rejects a car too small for the group", () => {
    const r = BookingFormSchema.safeParse({ ...valid, pax: "5", car: "standard" });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(["car"]);
  });
  it("rejects bad contact details and unknown payment methods", () => {
    expect(BookingFormSchema.safeParse({ ...valid, email: "nope" }).success).toBe(false);
    expect(BookingFormSchema.safeParse({ ...valid, phone: "abc" }).success).toBe(false);
    expect(BookingFormSchema.safeParse({ ...valid, payment: "cash" }).success).toBe(false);
    expect(BookingFormSchema.safeParse({ ...valid, promoCode: "<script>" }).success).toBe(false);
  });
});
