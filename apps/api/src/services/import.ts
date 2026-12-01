import { eq } from "drizzle-orm";
import { isBookingId, type BookingRecord } from "@capitallanes/booking";
import { bookingEvents, bookings, customers, type Db } from "@capitallanes/db";

/**
 * Loads bookings the website saved to its JSON Lines file (email-only period, or while the API
 * was down) into the database. Skips references that are already there, so it can be re-run.
 */
export async function importRecords(db: Db, records: BookingRecord[]) {
  let imported = 0;
  let skipped = 0;
  for (const r of records) {
    if (!isBookingId(r.reference)) {
      skipped++;
      continue;
    }
    const done = await db.transaction(async (tx) => {
      const exists = await tx.query.bookings.findFirst({ where: eq(bookings.reference, r.reference), columns: { id: true } });
      if (exists) return false;
      const [c] = await tx
        .insert(customers)
        .values({ name: r.customer.name, email: r.customer.email.toLowerCase(), phone: r.customer.phone })
        .onConflictDoUpdate({ target: customers.email, set: { updatedAt: new Date() } })
        .returning({ id: customers.id });
      const [b] = await tx
        .insert(bookings)
        .values({
          reference: r.reference,
          status: r.status,
          source: r.source,
          customerId: c!.id,
          vehicleClass: r.journey.vehicleClass,
          pickupAt: new Date(r.journey.pickupAt),
          pickup: r.journey.pickup,
          dropoff: r.journey.dropoff,
          passengers: r.journey.passengers,
          bags: r.extra.bags ?? null,
          leadName: r.customer.name,
          leadEmail: r.customer.email.toLowerCase(),
          leadPhone: r.customer.phone,
          distanceMeters: r.journey.distanceMeters ?? null,
          durationSeconds: r.journey.durationSeconds ?? null,
          priceKind: r.journey.priceKind,
          quotedPence: r.price.quotedPence,
          discountPence: r.price.discount?.pence ?? 0,
          finalPence: r.price.finalPence,
          firstRideClaimed: r.price.firstRideClaimed,
          firstRideApplied: r.price.discount !== null,
          promoCode: r.promoCode ?? null,
          paymentMethod: r.payment.method,
          driverNotes: r.extra.driverNotes ?? null,
          quoteNote: r.extra.quoteNote ?? null,
          extra: r.price.discount ? { firstRidePercent: r.price.discount.percent } : {},
          createdAt: new Date(r.createdAt),
        })
        .returning({ id: bookings.id });
      await tx.insert(bookingEvents).values({ bookingId: b!.id, type: "created", toStatus: r.status, actor: "import", data: { from: "jsonl" } });
      return true;
    });
    if (done) imported++;
    else skipped++;
  }
  return { imported, skipped };
}
