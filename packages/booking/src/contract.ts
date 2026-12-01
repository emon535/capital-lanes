import { z } from "zod";
import { MAX_PASSENGERS, VEHICLE_CLASSES, VEHICLE_SPECS } from "@capitallanes/pricing";
import { PAYMENT_METHODS, phoneE164, type BookingForm } from "./schema";

// JSON contract for POST /v1/bookings. The website form (BookingFormSchema) is flat strings
// from FormData; apps and the API use this structured shape. toCreateBookingInput maps one to
// the other, so both paths run the same rules.

const PLACE_ID_RE = /^[\w-]{10,300}$/;

const place = z.object({
  text: z.string().trim().min(3).max(200),
  placeId: z.string().trim().regex(PLACE_ID_RE).optional(),
});

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => v || undefined);

export const CreateBookingSchema = z
  .object({
    customer: z.object({
      name: z.string().trim().min(2).max(80),
      email: z.string().trim().toLowerCase().pipe(z.email().max(200)),
      phone: z
        .string()
        .trim()
        .max(30)
        .refine((v) => phoneE164(v) !== null, "Invalid phone number"),
    }),
    journey: z.object({
      pickup: place,
      dropoff: place,
      /** London local date and time. */
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      passengers: z.number().int().min(1).max(MAX_PASSENGERS),
      vehicleClass: z.enum(VEHICLE_CLASSES),
      bags: z.number().int().min(0).max(20).optional(),
    }),
    firstRide: z.boolean().default(false),
    promoCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9-]{2,32}$/)
      .optional(),
    payment: z.enum(PAYMENT_METHODS),
    notes: z
      .object({
        quote: optional(200),
        driver: optional(500),
      })
      .default({ quote: undefined, driver: undefined }),
    /** Fare (pence, before discount) the customer was shown. If the server's differs, the booking is refused with PRICE_CHANGED. */
    shownPence: z.number().int().nonnegative().optional(),
    /** Google Places session token, so the place lookups bill as part of the autocomplete session. */
    placesSession: z.string().max(100).optional(),
  })
  .superRefine((v, ctx) => {
    if (VEHICLE_SPECS[v.journey.vehicleClass].passengers < v.journey.passengers) {
      ctx.addIssue({
        code: "custom",
        path: ["journey", "vehicleClass"],
        message: `${v.journey.vehicleClass} seats up to ${VEHICLE_SPECS[v.journey.vehicleClass].passengers}`,
      });
    }
  });

export type CreateBookingInput = z.input<typeof CreateBookingSchema>;
export type CreateBooking = z.output<typeof CreateBookingSchema>;

const placeId = (id?: string) => (id && PLACE_ID_RE.test(id) ? id : undefined);

/** Website form -> API contract. Unusable place ids are dropped (the text is enough to price). */
export function toCreateBookingInput(f: BookingForm, placesSession?: string): CreateBookingInput {
  return {
    customer: { name: f.name, email: f.email, phone: f.phone },
    journey: {
      pickup: { text: f.from, placeId: placeId(f.fromId) },
      dropoff: { text: f.to, placeId: placeId(f.toId) },
      date: f.date,
      time: f.time,
      passengers: f.pax,
      vehicleClass: f.car,
      bags: f.bags !== undefined && /^\d+$/.test(f.bags) ? Math.min(Number(f.bags), 20) : undefined,
    },
    firstRide: f.firstRide,
    promoCode: f.promoCode,
    payment: f.payment,
    notes: { quote: f.note, driver: f.driverNotes },
    shownPence: f.shownPence,
    placesSession: placesSession && placesSession.length <= 100 ? placesSession : undefined,
  };
}
