import { and, asc, desc, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { londonLocalToInstant, londonParts } from "@capitallanes/booking";
import { bookingEvents, bookings, payments, type Db } from "@capitallanes/db";
import { adminItem, latestPayments } from "./bookings";

// What the dashboard's home screen shows: the queues someone at Capital Lane has to work
// through, plus today's run sheet. One request, a handful of indexed queries.

const HOUR = 3600_000;
/** Unassigned jobs inside this window are urgent. */
export const UNASSIGNED_URGENT_MS = 48 * HOUR;
/** An assigned job this long after pick-up should have been closed (completed / no-show). */
export const CLOSE_AFTER_MS = 3 * HOUR;
const LIST_LIMIT = 25;

/** London midnight that starts the day of `at`, and the next one. */
export function londonDay(at: Date) {
  const { date } = londonParts(at);
  const start = londonLocalToInstant(date, "00:00")!;
  // +26h then back to that day's midnight handles 23h/25h clock-change days.
  const next = londonLocalToInstant(londonParts(new Date(start.getTime() + 26 * HOUR)).date, "00:00")!;
  return { date, start, end: next };
}

export async function dashboardSummary(db: Db, now = new Date()) {
  const today = londonDay(now);
  const in7 = new Date(today.start.getTime() + 7 * 24 * HOUR + 2 * HOUR); // covers a 25h day
  const weekEnd = londonDay(in7).start;

  const live = ne(bookings.status, "cancelled");
  // Payment is still owed: confirmed/assigned and no captured/authorised payment.
  const paid = sql`exists (select 1 from ${payments} p where p.booking_id = ${bookings.id} and p.status in ('authorised','captured'))`;
  const unpaid = and(inArray(bookings.status, ["confirmed", "assigned"]), sql`not ${paid}`, gte(bookings.pickupAt, today.start));

  // Raw sql`` params skip drizzle's column mapping, so pass instants as ISO text.
  const at = (d: Date) => sql`${d.toISOString()}::timestamptz`;
  const [counts] = await db
    .select({
      needsConfirmation: sql<number>`count(*) filter (where ${bookings.status} = 'requested')::int`,
      unassigned: sql<number>`count(*) filter (where ${bookings.status} = 'confirmed' and ${bookings.pickupAt} >= ${at(now)})::int`,
      unassignedUrgent: sql<number>`count(*) filter (where ${bookings.status} = 'confirmed' and ${bookings.pickupAt} >= ${at(now)} and ${bookings.pickupAt} < ${at(new Date(now.getTime() + UNASSIGNED_URGENT_MS))})::int`,
      today: sql<number>`count(*) filter (where ${live} and ${bookings.pickupAt} >= ${at(today.start)} and ${bookings.pickupAt} < ${at(today.end)})::int`,
      next7Days: sql<number>`count(*) filter (where ${live} and ${bookings.pickupAt} >= ${at(today.start)} and ${bookings.pickupAt} < ${at(weekEnd)})::int`,
      awaitingPayment: sql<number>`count(*) filter (where ${unpaid})::int`,
      toClose: sql<number>`count(*) filter (where ${bookings.status} = 'assigned' and ${bookings.pickupAt} < ${at(new Date(now.getTime() - CLOSE_AFTER_MS))})::int`,
      bookedToday: sql<number>`count(*) filter (where ${bookings.createdAt} >= ${at(today.start)})::int`,
      revenueNext7DaysPence: sql<number>`coalesce(sum(${bookings.finalPence}) filter (where ${bookings.status} in ('confirmed','assigned') and ${bookings.pickupAt} >= ${at(today.start)} and ${bookings.pickupAt} < ${at(weekEnd)}), 0)::int`,
    })
    .from(bookings);

  const pick = (where: ReturnType<typeof and>, order = asc(bookings.pickupAt), limit = LIST_LIMIT) =>
    db.select().from(bookings).where(where).orderBy(order).limit(limit);

  const [needsConfirmation, unassigned, todays, toClose, awaitingPayment, activity] = await Promise.all([
    pick(eq(bookings.status, "requested")),
    pick(and(eq(bookings.status, "confirmed"), gte(bookings.pickupAt, now))),
    pick(and(live, gte(bookings.pickupAt, today.start), lt(bookings.pickupAt, today.end)), asc(bookings.pickupAt), 200),
    pick(and(eq(bookings.status, "assigned"), lt(bookings.pickupAt, new Date(now.getTime() - CLOSE_AFTER_MS)))),
    pick(unpaid),
    db
      .select({
        id: bookingEvents.id,
        type: bookingEvents.type,
        fromStatus: bookingEvents.fromStatus,
        toStatus: bookingEvents.toStatus,
        actor: bookingEvents.actor,
        data: bookingEvents.data,
        at: bookingEvents.at,
        reference: bookings.reference,
        leadName: bookings.leadName,
      })
      .from(bookingEvents)
      .innerJoin(bookings, eq(bookings.id, bookingEvents.bookingId))
      .orderBy(desc(bookingEvents.at), desc(bookingEvents.id))
      .limit(15),
  ]);

  const all = [...needsConfirmation, ...unassigned, ...todays, ...toClose, ...awaitingPayment];
  const pays = await latestPayments(db, [...new Set(all.map((r) => r.id))]);
  const items = (rows: typeof all) => rows.map((r) => adminItem(r, pays.get(r.id)));

  return {
    now: now.toISOString(),
    londonDate: today.date,
    counts: counts!,
    needsConfirmation: items(needsConfirmation),
    unassigned: items(unassigned),
    today: items(todays),
    toClose: items(toClose),
    awaitingPayment: items(awaitingPayment),
    activity: activity.map((a) => ({ ...a, at: a.at.toISOString() })),
  };
}
