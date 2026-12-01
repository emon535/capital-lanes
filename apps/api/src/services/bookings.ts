import { and, asc, desc, eq, gte, ilike, inArray, lt, ne, or, sql } from "drizzle-orm";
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
import { bookingEvents, bookings, customers, payments, quotes, type BookingRow, type Db, type PaymentRow } from "@capitallanes/db";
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
  payment?: "unpaid" | "paid";
  sort?: "pickup" | "-pickup" | "-created";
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
  if (f.payment) {
    const paid = sql`exists (select 1 from ${payments} p where p.booking_id = ${bookings.id} and p.status in ('authorised','captured'))`;
    where.push(f.payment === "paid" ? paid : and(inArray(bookings.status, ["confirmed", "assigned"]), sql`not ${paid}`)!);
  }
  const sort = f.sort ?? (f.from || f.status ? "pickup" : "-created");
  const rows = await db
    .select()
    .from(bookings)
    .where(where.length ? and(...where) : undefined)
    .orderBy(sort === "pickup" ? asc(bookings.pickupAt) : sort === "-pickup" ? desc(bookings.pickupAt) : desc(bookings.createdAt), desc(bookings.id))
    .limit(f.limit)
    .offset(f.offset);
  const latest = await latestPayments(db, rows.map((r) => r.id));
  return rows.map((r) => adminItem(r, latest.get(r.id)));
}

/** Driver details recorded when a booking is assigned (free text until the driver app exists). */
export interface Assignment {
  /** Set when picked from the drivers list (absent for older free-text assignments). */
  driverId?: string;
  name: string;
  phone?: string;
  vehicleReg?: string;
  assignedAt: string;
  by: string;
}

export const assignmentOf = (r: BookingRow): Assignment | null =>
  ((r.extra ?? {}) as { driver?: Assignment }).driver ?? null;

/** A booking as the dashboard lists it: the shared record plus admin-only fields. */
export function adminItem(r: BookingRow, latestPayment?: PaymentRow) {
  return {
    id: r.id,
    rowVersion: r.rowVersion,
    updatedAt: r.updatedAt.toISOString(),
    driver: assignmentOf(r),
    ...rowToRecord(r, latestPayment),
  };
}

/** Most recent payment attempt per booking. */
export async function latestPayments(db: Db, bookingIds: string[]) {
  const out = new Map<string, PaymentRow>();
  if (!bookingIds.length) return out;
  const rows = await db
    .selectDistinctOn([payments.bookingId])
    .from(payments)
    .where(inArray(payments.bookingId, bookingIds))
    .orderBy(payments.bookingId, desc(payments.createdAt));
  for (const p of rows) out.set(p.bookingId, p);
  return out;
}

export async function getBooking(db: Db, reference: string) {
  const row = await db.query.bookings.findFirst({ where: eq(bookings.reference, reference) });
  if (!row) return null;
  const [events, pays] = await Promise.all([
    db.select().from(bookingEvents).where(eq(bookingEvents.bookingId, row.id)).orderBy(bookingEvents.at, bookingEvents.id),
    db.select().from(payments).where(eq(payments.bookingId, row.id)).orderBy(desc(payments.createdAt)),
  ]);
  const [customer, history] = await Promise.all([
    db.query.customers.findFirst({ where: eq(customers.id, row.customerId) }),
    db
      .select({ reference: bookings.reference, status: bookings.status, pickupAt: bookings.pickupAt, finalPence: bookings.finalPence })
      .from(bookings)
      .where(and(eq(bookings.customerId, row.customerId), ne(bookings.id, row.id)))
      .orderBy(desc(bookings.pickupAt))
      .limit(20),
  ]);
  return {
    id: row.id,
    rowVersion: row.rowVersion,
    updatedAt: row.updatedAt.toISOString(),
    customerId: row.customerId,
    quoteId: row.quoteId,
    driver: assignmentOf(row),
    customer: customer
      ? { id: customer.id, name: customer.name, email: customer.email, phone: customer.phone, company: customer.company, notes: customer.notes, since: customer.createdAt.toISOString() }
      : null,
    otherBookings: history.map((h) => ({ ...h, pickupAt: h.pickupAt.toISOString() })),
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
  opts: { actorLabel?: string; note?: string; rowVersion?: number; driver?: Omit<Assignment, "assignedAt" | "by"> } = {},
): Promise<TransitionResult> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(bookings).where(eq(bookings.reference, reference)).for("update");
    if (!row) return { ok: false, code: "NOT_FOUND" };
    const from = row.status as BookingStatus;
    if (opts.rowVersion !== undefined && opts.rowVersion !== row.rowVersion) return { ok: false, code: "CONFLICT", from };
    if (!canTransition(from, to, actor)) return { ok: false, code: "NOT_ALLOWED", from };
    const by = opts.actorLabel ?? actor;
    // Assigning records who drives; leaving `assigned` (unassign, cancel) keeps the last driver
    // in the audit trail only. Re-assigning with a new driver replaces it.
    const extra = { ...((row.extra ?? {}) as Record<string, unknown>) };
    let driver: Assignment | undefined;
    let driverId = row.driverId;
    if (to === "assigned" && opts.driver) {
      driver = { ...opts.driver, assignedAt: new Date().toISOString(), by };
      extra.driver = driver;
      driverId = opts.driver.driverId ?? null;
    } else if (to === "confirmed" || to === "requested") {
      delete extra.driver;
      driverId = null;
    }
    const [updated] = await tx
      .update(bookings)
      .set({ status: to, extra, driverId, rowVersion: sql`${bookings.rowVersion} + 1` })
      .where(eq(bookings.id, row.id))
      .returning({ rowVersion: bookings.rowVersion });
    await tx.insert(bookingEvents).values({
      bookingId: row.id,
      type: "status_changed",
      fromStatus: from,
      toStatus: to,
      actor: by,
      data: opts.note || driver ? { ...(opts.note ? { note: opts.note } : {}), ...(driver ? { driver } : {}) } : null,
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

/** Swap the driver on an assigned booking without leaving `assigned`. */
export async function changeDriver(
  db: Db,
  reference: string,
  driver: Omit<Assignment, "assignedAt" | "by">,
  opts: { actorLabel: string; rowVersion?: number; note?: string },
): Promise<TransitionResult> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(bookings).where(eq(bookings.reference, reference)).for("update");
    if (!row) return { ok: false, code: "NOT_FOUND" };
    const from = row.status as BookingStatus;
    if (opts.rowVersion !== undefined && opts.rowVersion !== row.rowVersion) return { ok: false, code: "CONFLICT", from };
    if (from !== "assigned") return { ok: false, code: "NOT_ALLOWED", from };
    const previous = assignmentOf(row);
    const next: Assignment = { ...driver, assignedAt: new Date().toISOString(), by: opts.actorLabel };
    const [updated] = await tx
      .update(bookings)
      .set({ extra: { ...((row.extra ?? {}) as Record<string, unknown>), driver: next }, driverId: driver.driverId ?? null, rowVersion: sql`${bookings.rowVersion} + 1` })
      .where(eq(bookings.id, row.id))
      .returning({ rowVersion: bookings.rowVersion });
    await tx.insert(bookingEvents).values({
      bookingId: row.id,
      type: "driver_changed",
      actor: opts.actorLabel,
      data: { driver: next, previous, ...(opts.note ? { note: opts.note } : {}) },
    });
    return { ok: true, from, to: from, rowVersion: updated!.rowVersion };
  });
}
