import { and, eq, sql } from "drizzle-orm";
import { formatPence, VEHICLE_LABELS } from "@capitallanes/pricing";
import { bookingEvents, bookings, paymentEvents, payments, type Db } from "@capitallanes/db";
import type { PaymentProvider } from "../payments/provider";
import { WORLDPAY_EVENT_STATUS } from "../payments/worldpay";
import type { VehicleClass } from "@capitallanes/pricing";

export type LinkResult =
  | { ok: true; paymentId: string; provider: string; checkoutUrl: string | null; transactionRef: string; amountPence: number }
  | { ok: false; code: "NOT_FOUND" | "NOT_PAYABLE" | "PROVIDER_ERROR"; message: string };

/** Creates a payment attempt for the booking's full price and asks the provider for a link. */
export async function createPaymentLink(db: Db, provider: PaymentProvider, reference: string, actor: string): Promise<LinkResult> {
  const b = await db.query.bookings.findFirst({ where: eq(bookings.reference, reference) });
  if (!b) return { ok: false, code: "NOT_FOUND", message: "No such booking" };
  if (b.status === "cancelled" || b.status === "requested" || b.finalPence <= 0) {
    return { ok: false, code: "NOT_PAYABLE", message: `Booking is ${b.status}; confirm it before asking for payment` };
  }
  const [{ n }] = (await db
    .select({ n: sql<number>`count(*)::int` })
    .from(payments)
    .where(eq(payments.bookingId, b.id))) as [{ n: number }];
  const transactionRef = `${b.reference}-P${n + 1}`;

  const [p] = await db
    .insert(payments)
    .values({ bookingId: b.id, provider: provider.name, transactionRef, amountPence: b.finalPence })
    .returning({ id: payments.id });

  const res = await provider.createPaymentLink({
    transactionRef,
    bookingReference: b.reference,
    amountPence: b.finalPence,
    currency: "GBP",
    description: `${VEHICLE_LABELS[b.vehicleClass as VehicleClass] ?? b.vehicleClass} transfer ${b.reference}`,
    customer: { name: b.leadName, email: b.leadEmail },
  });
  if (!res.ok) {
    await db.update(payments).set({ status: "failed", lastEvent: { error: res.error } }).where(eq(payments.id, p!.id));
    return { ok: false, code: "PROVIDER_ERROR", message: res.error };
  }
  await db
    .update(payments)
    .set({ status: res.checkoutUrl ? "link_sent" : "created", checkoutUrl: res.checkoutUrl, providerRef: res.providerRef })
    .where(eq(payments.id, p!.id));
  await db.insert(bookingEvents).values({
    bookingId: b.id,
    type: "payment",
    actor,
    data: { action: "link_created", provider: provider.name, transactionRef, amount: formatPence(b.finalPence) },
  });
  return { ok: true, paymentId: p!.id, provider: provider.name, checkoutUrl: res.checkoutUrl, transactionRef, amountPence: b.finalPence };
}

export interface WorldpayEvent {
  eventId: string;
  eventDetails: { transactionReference: string; type: string; [k: string]: unknown };
  [k: string]: unknown;
}

/** Stores the event once (redeliveries are no-ops) and moves the payment's status. */
export async function recordWorldpayEvent(db: Db, ev: WorldpayEvent): Promise<"stored" | "duplicate"> {
  return db.transaction(async (tx) => {
    const type = ev.eventDetails.type;
    const pay = await tx.query.payments.findFirst({
      where: and(eq(payments.transactionRef, ev.eventDetails.transactionReference), eq(payments.provider, "worldpay")),
    });
    const inserted = await tx
      .insert(paymentEvents)
      .values({ provider: "worldpay", eventId: ev.eventId, type, paymentId: pay?.id ?? null, payload: ev })
      .onConflictDoNothing()
      .returning({ id: paymentEvents.id });
    if (inserted.length === 0) return "duplicate";

    const status = WORLDPAY_EVENT_STATUS[type.toLowerCase()];
    if (pay && status) {
      await tx.update(payments).set({ status, lastEvent: ev }).where(eq(payments.id, pay.id));
      await tx.insert(bookingEvents).values({
        bookingId: pay.bookingId,
        type: "payment",
        actor: "system",
        data: { provider: "worldpay", event: type, status, transactionRef: pay.transactionRef },
      });
    }
    await tx.update(paymentEvents).set({ processedAt: new Date() }).where(eq(paymentEvents.id, inserted[0]!.id));
    return "stored";
  });
}
