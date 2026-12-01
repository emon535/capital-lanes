import { and, desc, eq, gte, ilike, inArray, lt, ne, or, sql } from "drizzle-orm";
import {
  bookingPrice,
  canTransition,
  newBookingId,
  phoneE164,
  prepareBooking,
  type Actor,
  type BookingRecord,
  type BookingStatus,
  type CreateBooking,
  type PrepareError,
} from "@capitallanes/booking";
import { bookingEvents, bookings, customers, payments, quotes, type Db } from "@capitallanes/db";
import type { JourneyInput, JourneyQuote } from "@capitallanes/maps";
import { rowToRecord } from "./records";

export type QuoteFn = (input: JourneyInput) => Promise<JourneyQuote>;

const QUOTE_TTL_MS = 30 * 60_000;
const PG_UNIQUE = "23505";

const isUniqueViolation = (err: unknown, constraint: string) => {
  // drizzle wraps driver errors; the postgres error is on .cause
  const e = (err as { cause?: { code?: string; constraint_name?: string } })?.cause ?? (err as { code?: string; constraint_name?: string });
  return e?.code === PG_UNIQUE && e?.constraint_name === constraint;
};

/** No earlier (not cancelled) booking by this email or phone. */
async function firstRideEligible(db: Db | Parameters<Parameters<Db["transaction"]>[0]>[0], email: string, phone: string) {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(bookings)
    .where(and(or(eq(bookings.leadEmail, email), eq(bookings.leadPhone, phone)), ne(bookings.status, "cancelled")));
  return (row?.n ?? 0) === 0;
}

export type CreateResult =
  | { ok: true; replayed: boolean; id: string; record: BookingRecord }
  | ({ ok: false } & PrepareError);

export async function createBooking(
  db: Db,
  quote: QuoteFn,
  input: CreateBooking,
  opts: { idempotencyKey?: string; source?: BookingRecord["source"]; actor?: string; now?: Date } = {},
): Promise<CreateResult> {
  if (opts.idempotencyKey) {
    const existing = await db.query.bookings.findFirst({ where: eq(bookings.idempotencyKey, opts.idempotencyKey) });
    if (existing) return { ok: true, replayed: true, id: existing.id, record: rowToRecord(existing) };
  }

  const phone = phoneE164(input.customer.phone)!;
  const eligible = input.firstRide ? await firstRideEligible(db, input.customer.email, phone) : false;

  // Pricing calls Google, so it happens before the transaction opens.
  const prepared = await prepareBooking(input, { quote, firstRideEligible: eligible, source: opts.source, now: opts.now });
  if (!prepared.ok) return prepared;
  let record = prepared.record;
  const q = prepared.quote;

  try {
    return await db.transaction(async (tx) => {
      // Serialise bookings per customer so two first rides can't both get the discount.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"first-ride:" + record.customer.email}))`);
      if (record.price.firstRideApplied && !(await firstRideEligible(tx, record.customer.email, phone))) {
        record = {
          ...record,
          price: { ...bookingPrice(record.price.quotedPence, false), firstRideClaimed: true, firstRideApplied: false },
        };
      }

      const [customer] = await tx
        .insert(customers)
        .values({ name: record.customer.name, email: record.customer.email, phone })
        .onConflictDoUpdate({ target: customers.email, set: { name: record.customer.name, phone, updatedAt: new Date() } })
        .returning({ id: customers.id });

      const now = opts.now ?? new Date();
      const [quoteRow] = await tx
        .insert(quotes)
        .values({
          pickup: q.pickup,
          dropoff: q.dropoff,
          pickupTime: input.journey.time,
          distanceMeters: q.route?.distanceMeters ?? null,
          durationSeconds: q.route?.durationSeconds ?? null,
          options: Object.entries(q.quotes).map(([vehicleClass, o]) => ({ vehicleClass, ...o })),
          createdAt: now,
          expiresAt: new Date(now.getTime() + QUOTE_TTL_MS),
        })
        .returning({ id: quotes.id });

      const values = {
        status: "requested" as const,
        source: record.source,
        customerId: customer!.id,
        quoteId: quoteRow!.id,
        vehicleClass: record.journey.vehicleClass,
        pickupAt: new Date(record.journey.pickupAt),
        pickup: record.journey.pickup,
        dropoff: record.journey.dropoff,
        passengers: record.journey.passengers,
        bags: record.extra.bags ?? null,
        leadName: record.customer.name,
        leadEmail: record.customer.email,
        leadPhone: record.customer.phone,
        distanceMeters: record.journey.distanceMeters ?? null,
        durationSeconds: record.journey.durationSeconds ?? null,
        priceKind: record.journey.priceKind,
        quotedPence: record.price.quotedPence,
        discountPence: record.price.discount?.pence ?? 0,
        finalPence: record.price.finalPence,
        firstRideClaimed: record.price.firstRideClaimed,
        firstRideApplied: record.price.firstRideApplied ?? false,
        promoCode: record.promoCode ?? null,
        paymentMethod: record.payment.method,
        driverNotes: record.extra.driverNotes ?? null,
        quoteNote: record.extra.quoteNote ?? null,
        extra: record.price.discount ? { firstRidePercent: record.price.discount.percent } : {},
        idempotencyKey: opts.idempotencyKey ?? null,
        createdAt: now,
      };

      // The 4-character suffix can clash (1 in 810k per day); draw again inside a savepoint.
      let row: typeof bookings.$inferSelect | undefined;
      for (let attempt = 0; !row; attempt++) {
        const reference = attempt === 0 ? record.reference : newBookingId(now);
        try {
          [row] = await tx.transaction(async (sp) => sp.insert(bookings).values({ ...values, reference }).returning());
        } catch (err) {
          if (attempt < 5 && isUniqueViolation(err, "bookings_reference_key")) continue;
          throw err;
        }
      }

      await tx.insert(bookingEvents).values({
        bookingId: row.id,
        type: "created",
        toStatus: "requested",
        actor: opts.actor ?? "web",
        data: { firstRide: { claimed: record.price.firstRideClaimed, applied: record.price.firstRideApplied } },
      });
      return { ok: true as const, replayed: false, id: row.id, record: rowToRecord(row) };
    });
  } catch (err) {
    // Same Idempotency-Key raced in: return the winner.
    if (opts.idempotencyKey && isUniqueViolation(err, "bookings_idempotency_key")) {
      const existing = await db.query.bookings.findFirst({ where: eq(bookings.idempotencyKey, opts.idempotencyKey) });
      if (existing) return { ok: true, replayed: true, id: existing.id, record: rowToRecord(existing) };
    }
    throw err;
  }
}

export interface ListFilter {
  status?: BookingStatus[];
  /** Pick-up from (inclusive) / to (exclusive). */
  from?: Date;
  to?: Date;
  /** Reference, name, email or phone fragment. */
  q?: string;
  limit: number;
  offset: number;
}

export async function listBookings(db: Db, f: ListFilter) {
  const where = [];
  if (f.status?.length) where.push(inArray(bookings.status, f.status));
  if (f.from) where.push(gte(bookings.pickupAt, f.from));
  if (f.to) where.push(lt(bookings.pickupAt, f.to));
  if (f.q) {
    const like = `%${f.q.replace(/[%_\\]/g, "\\$&")}%`;
    where.push(
      or(ilike(bookings.reference, like), ilike(bookings.leadName, like), ilike(bookings.leadEmail, like), ilike(bookings.leadPhone, like)),
    );
  }
  const rows = await db
    .select()
    .from(bookings)
    .where(where.length ? and(...where) : undefined)
    .orderBy(f.from || f.status ? bookings.pickupAt : desc(bookings.createdAt))
    .limit(f.limit)
    .offset(f.offset);
  return rows.map((r) => ({ id: r.id, rowVersion: r.rowVersion, ...rowToRecord(r) }));
}

export async function getBooking(db: Db, reference: string) {
  const row = await db.query.bookings.findFirst({ where: eq(bookings.reference, reference) });
  if (!row) return null;
  const [events, pays] = await Promise.all([
    db.select().from(bookingEvents).where(eq(bookingEvents.bookingId, row.id)).orderBy(bookingEvents.at, bookingEvents.id),
    db.select().from(payments).where(eq(payments.bookingId, row.id)).orderBy(desc(payments.createdAt)),
  ]);
  return {
    id: row.id,
    rowVersion: row.rowVersion,
    customerId: row.customerId,
    quoteId: row.quoteId,
    booking: rowToRecord(row, pays[0]),
    events: events.map(({ bookingId: _b, ...e }) => e),
    payments: pays.map(({ lastEvent: _l, ...p }) => p),
  };
}

export type TransitionResult =
  | { ok: true; from: BookingStatus; to: BookingStatus; rowVersion: number }
  | { ok: false; code: "NOT_FOUND" | "NOT_ALLOWED" | "CONFLICT"; from?: BookingStatus };

/** Moves a booking along the state machine, with optimistic locking when rowVersion is given. */
export async function transitionBooking(
  db: Db,
  reference: string,
  to: BookingStatus,
  actor: Actor,
  opts: { actorLabel?: string; note?: string; rowVersion?: number } = {},
): Promise<TransitionResult> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(bookings).where(eq(bookings.reference, reference)).for("update");
    if (!row) return { ok: false, code: "NOT_FOUND" };
    const from = row.status as BookingStatus;
    if (opts.rowVersion !== undefined && opts.rowVersion !== row.rowVersion) return { ok: false, code: "CONFLICT", from };
    if (!canTransition(from, to, actor)) return { ok: false, code: "NOT_ALLOWED", from };
    const [updated] = await tx
      .update(bookings)
      .set({ status: to, rowVersion: sql`${bookings.rowVersion} + 1` })
      .where(eq(bookings.id, row.id))
      .returning({ rowVersion: bookings.rowVersion });
    await tx.insert(bookingEvents).values({
      bookingId: row.id,
      type: "status_changed",
      fromStatus: from,
      toStatus: to,
      actor: opts.actorLabel ?? actor,
      data: opts.note ? { note: opts.note } : null,
    });
    return { ok: true, from, to, rowVersion: updated!.rowVersion };
  });
}

export async function addNote(db: Db, reference: string, text: string, actor: string) {
  const row = await db.query.bookings.findFirst({ where: eq(bookings.reference, reference), columns: { id: true } });
  if (!row) return false;
  await db.insert(bookingEvents).values({ bookingId: row.id, type: "note", actor, data: { note: text } });
  return true;
}
