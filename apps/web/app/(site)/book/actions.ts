"use server";

import { headers } from "next/headers";
import {
  BookingFormSchema,
  CreateBookingSchema,
  prepareBooking,
  toCreateBookingInput,
  type BookingRecord,
} from "@capitallanes/booking";
import { CONTACT } from "@/content/site";
import { businessEmail, customerEmail } from "@/lib/booking/emails";
import { apiEnabled, createBookingViaApi } from "@/lib/booking/api";
import { bookingLimited, recordBooking } from "@/lib/booking/limit";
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
      /** Ticked first ride, but an earlier booking matched their email or phone. */
      firstRideRefused?: boolean;
    };

const CALL_US = `Please call ${CONTACT.phoneDisplay} or message us on WhatsApp and we will book it for you.`;

/** API / pricing error code -> what the customer sees. */
function apiFailure(code: string, details?: unknown): [string, Partial<Extract<BookingState, { status: "error" }>>] {
  switch (code) {
    case "TOO_SOON":
      return [
        `Online bookings need at least an hour's notice. For a sooner pick-up, call ${CONTACT.phoneDisplay}.`,
        { fieldErrors: { time: "Please choose a later time" } },
      ];
    case "INVALID_TIME":
      return ["Please check the journey date and time.", { fieldErrors: { time: "Please choose a later time" } }];
    case "PRICE_CHANGED": {
      const n = (details as { newQuotedPence?: unknown } | undefined)?.newQuotedPence;
      return [
        "The price changed for the time you picked. Please check the new price and send again.",
        typeof n === "number" ? { newQuotedPence: n } : {},
      ];
    }
    case "UNPRICEABLE":
      return [`We could not price this journey online just now. ${CALL_US}`, {}];
    default:
      return [`Sorry, we could not take your booking online just now. ${CALL_US}`, {}];
  }
}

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

  // Price again on the server (the form's price is display only) and store the booking.
  // With the API configured it goes into Postgres; otherwise the email-only flow below.
  const input = toCreateBookingInput(f, values.s);
  const submissionId = /^[\w-]{8,100}$/.test(values.submissionId ?? "") ? values.submissionId : undefined;
  let record: BookingRecord;
  let stored: { saved: boolean; where: "database" | "file" | "none" };

  const viaApi = apiEnabled() ? await createBookingViaApi(input, submissionId) : null;
  if (viaApi?.ok) {
    record = viaApi.booking;
    stored = { saved: true, where: "database" };
    if (viaApi.replayed) {
      // Double submit: already booked and emailed the first time.
      return {
        status: "done",
        reference: record.reference,
        email: record.customer.email,
        finalPence: record.price.finalPence,
        customerEmailSent: true,
        firstRideRefused: record.price.firstRideClaimed && record.price.firstRideApplied === false,
      };
    }
  } else if (viaApi && viaApi.code !== "UNREACHABLE" && viaApi.status < 500) {
    return fail(...apiFailure(viaApi.code, viaApi.details));
  } else {
    // No API, or it is down: never lose the booking. Price locally, keep a JSONL copy, email it.
    if (viaApi) console.error(`[booking] API unavailable (${viaApi.code} ${viaApi.status}); using email-only fallback`);
    const parsedInput = CreateBookingSchema.safeParse(input);
    if (!parsedInput.success) return fail("Please check the highlighted details.");
    const prepared = await prepareBooking(parsedInput.data, { quote: quoteForJourney, firstRideEligible: true });
    if (!prepared.ok) return fail(...apiFailure(prepared.code, "newQuotedPence" in prepared ? { newQuotedPence: prepared.newQuotedPence } : undefined));
    record = prepared.record;
    const file = await saveBooking(record);
    stored = { saved: file.saved, where: file.configured ? "file" : "none" };
  }
  recordBooking(ip);

  const cfg = mailConfig();
  const biz = businessEmail(record);
  const toBusiness = await sendEmail({
    to: cfg.businessTo.length ? cfg.businessTo : ["bookings@localhost"],
    replyTo: record.customer.email,
    idempotencyKey: `${record.reference}-business`,
    ...biz,
  });
  if (!toBusiness.ok && stored.where === "database") {
    // The booking is safe in the database; staff see it there. Log loudly and carry on.
    console.error(`[booking] ${record.reference} business email failed; booking is in the database`);
  } else if (!toBusiness.ok) {
    // Without the business email nobody would see the booking, so ask the customer to call.
    // The record (if stored) and this log line keep the details for follow-up.
    console.error(`[booking] ${record.reference} business email failed (stored=${stored.where}:${stored.saved})`, JSON.stringify(record));
    return fail(`Sorry, we could not send your booking just now (reference ${record.reference}). ${CALL_US}`);
  }

  const cust = customerEmail(record);
  const toCustomer = await sendEmail({
    to: [record.customer.email],
    replyTo: cfg.replyTo,
    idempotencyKey: `${record.reference}-customer`,
    ...cust,
  });

  console.log(`[booking] ${record.reference} ${record.journey.vehicleClass} ${record.journey.pickupAt} stored=${stored.where}:${stored.saved}`);
  return {
    status: "done",
    reference: record.reference,
    email: record.customer.email,
    finalPence: record.price.finalPence,
    customerEmailSent: toCustomer.ok,
    firstRideRefused: record.price.firstRideClaimed && record.price.firstRideApplied === false,
  };
}
