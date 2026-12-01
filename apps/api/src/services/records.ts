import { londonIso, type BookingPlace, type BookingRecord, type BookingStatus, type PaymentMethod } from "@capitallanes/booking";
import type { BookingRow, PaymentRow } from "@capitallanes/db";
import type { VehicleClass } from "@capitallanes/pricing";

const PAYMENT_STATUS: Record<PaymentRow["status"], BookingRecord["payment"]["status"]> = {
  created: "pending",
  link_sent: "link_sent",
  authorised: "paid",
  captured: "paid",
  failed: "failed",
  cancelled: "pending",
  refunded: "refunded",
};

/** Database row -> the BookingRecord shape the website and emails already use. */
export function rowToRecord(b: BookingRow, latestPayment?: PaymentRow | null): BookingRecord {
  const extra = (b.extra ?? {}) as Record<string, unknown>;
  return {
    reference: b.reference,
    version: 1,
    source: b.source as BookingRecord["source"],
    status: b.status as BookingStatus,
    createdAt: londonIso(b.createdAt),
    customer: { name: b.leadName, email: b.leadEmail, phone: b.leadPhone },
    journey: {
      pickup: b.pickup as BookingPlace,
      dropoff: b.dropoff as BookingPlace,
      pickupAt: londonIso(b.pickupAt),
      passengers: b.passengers,
      vehicleClass: b.vehicleClass as VehicleClass,
      distanceMeters: b.distanceMeters ?? undefined,
      durationSeconds: b.durationSeconds ?? undefined,
      priceKind: b.priceKind as "fixed" | "distance",
    },
    price: {
      currency: "GBP",
      quotedPence: b.quotedPence,
      discount: b.discountPence > 0 ? { kind: "first_ride", percent: Number(extra.firstRidePercent ?? 0), pence: b.discountPence } : null,
      finalPence: b.finalPence,
      firstRideClaimed: b.firstRideClaimed,
      firstRideApplied: b.firstRideApplied,
    },
    promoCode: b.promoCode ?? undefined,
    payment: {
      method: b.paymentMethod as PaymentMethod,
      status: latestPayment ? PAYMENT_STATUS[latestPayment.status] : "pending",
    },
    extra: {
      bags: b.bags ?? undefined,
      quoteNote: b.quoteNote ?? undefined,
      driverNotes: b.driverNotes ?? undefined,
    },
  };
}
