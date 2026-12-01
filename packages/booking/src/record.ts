import type { VehicleClass } from "@capitallanes/pricing";
import type { BookingPrice } from "./price";
import type { PaymentMethod } from "./schema";

// Shape of a booking as the website sends and stores it. It mirrors the planned Postgres
// `booking` table (typed core + `extra` jsonb) so these records can be imported later.

export type BookingStatus = "requested" | "confirmed" | "assigned" | "completed" | "no_show" | "cancelled";

export interface BookingPlace {
  /** What the customer typed or picked. */
  text: string;
  /** Google place id, when they picked a suggestion. */
  placeId?: string;
  postcode?: string;
}

export interface BookingRecord {
  /** Customer-facing reference, e.g. CL-20261128-7K3Q. */
  reference: string;
  version: 1;
  source: "web" | "admin" | "api";
  status: BookingStatus;
  /** When the booking was made (ISO, London offset). */
  createdAt: string;
  customer: {
    name: string;
    email: string;
    /** E.164 */
    phone: string;
  };
  journey: {
    pickup: BookingPlace;
    dropoff: BookingPlace;
    /** Pick-up time (ISO, London offset). */
    pickupAt: string;
    passengers: number;
    vehicleClass: VehicleClass;
    distanceMeters?: number;
    durationSeconds?: number;
    /** "fixed" airport fare or "distance" tariff. */
    priceKind: "fixed" | "distance";
  };
  price: BookingPrice & {
    /** The customer ticked "first ride". */
    firstRideClaimed: boolean;
    /**
     * Whether the discount was given. With the database, only when no earlier booking matches the
     * customer's email or phone; without it, always (staff check by hand).
     */
    firstRideApplied?: boolean;
  };
  /** Recorded only. Not validated or applied yet. */
  promoCode?: string;
  payment: {
    method: PaymentMethod;
    /** Phase 1: the business sends a Worldpay payment link by hand after confirming. */
    status: "pending" | "link_sent" | "paid" | "failed" | "refunded";
  };
  extra: {
    bags?: number;
    /** Note from the quote form ("Just ask me"). */
    quoteNote?: string;
    /** Notes for the driver: flight number, flat number, child seats. */
    driverNotes?: string;
  };
}
