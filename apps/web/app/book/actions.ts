"use server";

import { headers } from "next/headers";
import {
  BookingFormSchema,
  bookingPrice,
  checkPickup,
  londonIso,
  newBookingId,
  phoneE164,
  type BookingRecord,
} from "@capitallanes/booking";
import { CONTACT } from "@/content/site";
import { businessEmail, customerEmail } from "@/lib/booking/emails";
import { bookingLimited } from "@/lib/booking/limit";
import { bookingEnabled, mailConfig, sendEmail } from "@/lib/booking/mail";
import { saveBooking } from "@/lib/booking/store";
import { quoteForJourney } from "@/lib/journey-quote";

export type BookingState =
  | { status: "idle" }
  | {
      status: "error";
      message: string;
      fieldErrors?: Record<string, string>;
      values: Record<string, string>;
      /** Set when the fare changed since it was shown (e.g. a later pick-up time). */
      newQuotedPence?: number;
    }
  | {
      status: "done";
      reference: string;
      email: string;
      finalPence: number;
      customerEmailSent: boolean;
    };

const CALL_US = `Please call ${CONTACT.phoneDisplay} or message us on WhatsApp and we will book it for you.`;

/** Plain string values from the form, to put back in the boxes if something is wrong. */
function formValues(fd: FormData) {
  const out: Record<string, string> = {};
  for (const [k, v] of fd.entries()) if (typeof v === "string" && !k.startsWith("$")) out[k] = v.slice(0, 600);
  return out;
}

export async function submitBooking(_prev: BookingState, fd: FormData): Promise<BookingState> {
  const values = formValues(fd);
  const fail = (message: string, extra: Partial<Extract<BookingState, { status: "error" }>> = {}): BookingState => ({
    status: "error",
    message,
    values,
    ...extra,
  });

  if (!bookingEnabled()) return fail(`Online booking is not available right now. ${CALL_US}`);

  // Honeypot: real people never see or fill this box. Pretend it worked.
  if (values.website) return { status: "done", reference: "CL-00000000-0000", email: "", finalPence: 0, customerEmailSent: false };

  const h = await headers();
  const ip = h.get("x-real-ip") || h.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  if (bookingLimited(ip)) return fail(`We have had several bookings from you in a short time. ${CALL_US}`);

  const parsed = BookingFormSchema.safeParse(values);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of parsed.error.issues) {
      const k = String(i.path[0] ?? "form");
      fieldErrors[k] ??= i.message;
    }
    return fail("Please check the highlighted details.", { fieldErrors });
  }
  const f = parsed.data;

  const pickup = checkPickup(f.date, f.time);
  if (!pickup.ok) {
    return fail(
      pickup.reason === "TOO_SOON"
        ? `Online bookings need at least an hour's notice. For a sooner pick-up, call ${CONTACT.phoneDisplay}.`
        : "Please check the journey date and time.",
      { fieldErrors: { time: "Please choose a later time" } },
    );
  }

  // Price again on the server. The form's price is display only.
  const q = await quoteForJourney({
    from: f.from,
    fromId: f.fromId,
    to: f.to,
    toId: f.toId,
    vehicles: [f.car],
    time: f.time,
    sessionToken: values.s,
  });
  const quote = q.ok ? q.quotes[f.car] : undefined;
  if (!q.ok || !quote) return fail(`We could not price this journey online just now. ${CALL_US}`);

  if (f.shownPence !== undefined && f.shownPence !== quote.pricePence) {
    return fail("The price changed for the time you picked. Please check the new price and send again.", {
      newQuotedPence: quote.pricePence,
    });
  }

  const now = new Date();
  const record: BookingRecord = {
    reference: newBookingId(now),
    version: 1,
    source: "web",
    status: "requested",
    createdAt: londonIso(now),
    customer: { name: f.name, email: f.email, phone: phoneE164(f.phone)! },
    journey: {
      pickup: { text: f.from, placeId: f.fromId, postcode: q.pickup.postcode },
      dropoff: { text: f.to, placeId: f.toId, postcode: q.dropoff.postcode },
      pickupAt: londonIso(pickup.at),
      passengers: f.pax,
      vehicleClass: f.car,
      distanceMeters: q.route?.distanceMeters,
      durationSeconds: q.route?.durationSeconds,
      priceKind: quote.kind,
    },
    price: { ...bookingPrice(quote.pricePence, f.firstRide), firstRideClaimed: f.firstRide },
    promoCode: f.promoCode,
    payment: { method: f.payment, status: "pending" },
    extra: {
      bags: f.bags !== undefined && /^\d+$/.test(f.bags) ? Number(f.bags) : undefined,
      quoteNote: f.note,
      driverNotes: f.driverNotes,
    },
  };

  const stored = await saveBooking(record);
  const cfg = mailConfig();
  const biz = businessEmail(record);
  const toBusiness = await sendEmail({
    to: cfg.businessTo.length ? cfg.businessTo : ["bookings@localhost"],
    replyTo: record.customer.email,
    idempotencyKey: `${record.reference}-business`,
    ...biz,
  });
  if (!toBusiness.ok) {
    // Without the business email nobody would see the booking, so ask the customer to call.
    // The record (if stored) and this log line keep the details for follow-up.
    console.error(`[booking] ${record.reference} business email failed (stored=${stored.saved})`, JSON.stringify(record));
    return fail(`Sorry, we could not send your booking just now (reference ${record.reference}). ${CALL_US}`);
  }

  const cust = customerEmail(record);
  const toCustomer = await sendEmail({
    to: [record.customer.email],
    replyTo: cfg.replyTo,
    idempotencyKey: `${record.reference}-customer`,
    ...cust,
  });

  console.log(`[booking] ${record.reference} ${record.journey.vehicleClass} ${record.journey.pickupAt} stored=${stored.saved}`);
  return {
    status: "done",
    reference: record.reference,
    email: record.customer.email,
    finalPence: record.price.finalPence,
    customerEmailSent: toCustomer.ok,
  };
}
