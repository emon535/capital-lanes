import { z } from "zod";
import { MAX_PASSENGERS, VEHICLE_CLASSES, VEHICLE_SPECS } from "@capitallanes/pricing";
import { londonLocalToInstant } from "./london";

/** Payment methods the form can offer. Only online payment for now; the provider is Worldpay. */
export const PAYMENT_METHODS = ["worldpay_online"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  worldpay_online: "Pay in full online (Worldpay)",
};

/** Bookings must start at least this far ahead, so someone can confirm them. */
export const MIN_LEAD_MINUTES = 60;

const text = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => v || undefined);

/** Keeps a leading + and the digits. "07514 347 772" -> "07514347772". */
export function normalisePhone(raw: string): string {
  const t = raw.trim();
  return (t.startsWith("+") ? "+" : "") + t.replace(/\D/g, "");
}

/** UK numbers to E.164 (+44...), others kept with their country code. */
export function phoneE164(raw: string): string | null {
  let p = normalisePhone(raw);
  if (p.startsWith("00")) p = `+${p.slice(2)}`;
  if (p.startsWith("0")) p = `+44${p.slice(1)}`;
  if (!p.startsWith("+")) p = `+${p}`;
  return /^\+[1-9]\d{6,14}$/.test(p) ? p : null;
}

/**
 * What the booking form posts. Field names match the quote page's query string so a
 * quote link carries straight into the form.
 */
export const BookingFormSchema = z
  .object({
    name: text(80).min(2, "Please enter your full name"),
    phone: text(30).refine((v) => phoneE164(v) !== null, "Please enter a valid phone number"),
    email: z.string().trim().toLowerCase().pipe(z.email("Please enter a valid email address").max(200)),
    from: text(200).min(3, "Please enter the pick-up address"),
    fromId: optionalText(300),
    to: text(200).min(3, "Please enter the drop-off address"),
    toId: optionalText(300),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Please choose the journey date"),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Please choose the pick-up time"),
    pax: z.coerce.number().int().min(1).max(MAX_PASSENGERS),
    car: z.enum(VEHICLE_CLASSES, "Please choose a car"),
    bags: optionalText(3),
    note: optionalText(200),
    driverNotes: optionalText(500),
    firstRide: z
      .union([z.literal("on"), z.literal("true"), z.literal("")])
      .optional()
      .transform((v) => v === "on" || v === "true"),
    promoCode: z
      .string()
      .trim()
      .toUpperCase()
      .optional()
      .transform((v) => v || undefined)
      .pipe(
        z
          .string()
          .regex(/^[A-Z0-9-]{2,32}$/, "Promo codes are letters and numbers only")
          .optional(),
      ),
    payment: z.enum(PAYMENT_METHODS, "Please choose how to pay"),
    /** Price the customer was shown, in pence. Only used to spot a change; never charged. */
    shownPence: z.coerce.number().int().nonnegative().optional(),
  })
  .superRefine((v, ctx) => {
    if (VEHICLE_SPECS[v.car].passengers < v.pax) {
      ctx.addIssue({
        code: "custom",
        path: ["car"],
        message: `The car you chose seats up to ${VEHICLE_SPECS[v.car].passengers}. Please pick a larger car.`,
      });
    }
  });

export type BookingForm = z.output<typeof BookingFormSchema>;

export type PickupCheck =
  | { ok: true; at: Date }
  | { ok: false; reason: "INVALID" | "TOO_SOON" };

/** Pick-up instant from the form's London date and time, at least MIN_LEAD_MINUTES ahead. */
export function checkPickup(date: string, time: string, now: Date = new Date(), leadMinutes = MIN_LEAD_MINUTES): PickupCheck {
  const at = londonLocalToInstant(date, time);
  if (!at) return { ok: false, reason: "INVALID" };
  if (at.getTime() < now.getTime() + leadMinutes * 60000) return { ok: false, reason: "TOO_SOON" };
  return { ok: true, at };
}
