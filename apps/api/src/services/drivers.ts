import { and, asc, desc, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { londonParts, phoneE164 } from "@capitallanes/booking";
import { bookings, drivers, type Db, type DriverRow } from "@capitallanes/db";
import { z } from "zod";
import type { Assignment } from "./bookings";

// Driver profiles kept by staff. Assigning a booking picks one of these; the booking keeps a
// snapshot (name, phone, reg) in extra.driver so its history reads right after a profile changes.

/** Two jobs for one driver closer than this (pick-up to pick-up) count as a clash. */
export const CLASH_WINDOW_MS = 2 * 3600_000;
/** Licences expiring within this many days show a warning. */
export const EXPIRY_WARN_DAYS = 30;

const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const blankToNull = <T extends z.ZodType>(t: T) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), t.nullable());

export const DriverInput = z.object({
  name: z.string().trim().min(2).max(80),
  phone: z
    .string()
    .trim()
    .transform((p, ctx) => {
      const e = phoneE164(p);
      if (!e) ctx.addIssue({ code: "custom", message: "Enter a UK mobile or landline" });
      return e ?? p;
    }),
  email: blankToNull(z.string().trim().toLowerCase().email().max(200)).optional(),
  phvLicenceNumber: blankToNull(z.string().trim().max(30)).optional(),
  phvLicenceExpires: blankToNull(ISO_DATE).optional(),
  drivingLicenceExpires: blankToNull(ISO_DATE).optional(),
  vehicleReg: blankToNull(z.string().trim().toUpperCase().max(12)).optional(),
  vehicleDescription: blankToNull(z.string().trim().max(80)).optional(),
  vehicleClass: blankToNull(z.string().max(40)).optional(),
  vehicleLicenceExpires: blankToNull(ISO_DATE).optional(),
  notes: blankToNull(z.string().trim().max(2000)).optional(),
  active: z.boolean().optional(),
});
export type DriverInput = z.infer<typeof DriverInput>;

const LICENCES = [
  ["phvLicenceExpires", "Private hire driver licence"],
  ["drivingLicenceExpires", "Driving licence"],
  ["vehicleLicenceExpires", "Vehicle licence"],
] as const;

/** Licences expired (as of `onDate`, London) or expiring within EXPIRY_WARN_DAYS of today. */
export function licenceStatus(d: Pick<DriverRow, (typeof LICENCES)[number][0]>, onDate: string, today = londonParts(new Date()).date) {
  const soon = londonParts(new Date(Date.parse(`${today}T12:00:00Z`) + EXPIRY_WARN_DAYS * 86400_000)).date;
  const expired: string[] = [];
  const expiring: { label: string; date: string }[] = [];
  for (const [k, label] of LICENCES) {
    const v = d[k];
    if (!v) continue;
    if (v < onDate) expired.push(label);
    else if (v <= soon) expiring.push({ label, date: v });
  }
  return { expired, expiring };
}

const PG_UNIQUE = "23505";
const uniqueViolation = (err: unknown) => {
  const e = (err as { cause?: { code?: string } })?.cause ?? (err as { code?: string });
  return e?.code === PG_UNIQUE;
};

export async function createDriver(db: Db, input: DriverInput) {
  try {
    const [row] = await db.insert(drivers).values(input).returning();
    return { ok: true as const, driver: row! };
  } catch (err) {
    if (uniqueViolation(err)) return { ok: false as const, code: "PHONE_TAKEN" as const };
    throw err;
  }
}

export async function updateDriver(db: Db, id: string, input: Partial<DriverInput>) {
  try {
    const [row] = await db.update(drivers).set(input).where(eq(drivers.id, id)).returning();
    return row ? { ok: true as const, driver: row } : { ok: false as const, code: "NOT_FOUND" as const };
  } catch (err) {
    if (uniqueViolation(err)) return { ok: false as const, code: "PHONE_TAKEN" as const };
    throw err;
  }
}

const OPEN = ["confirmed", "assigned"] as const;

/** Drivers with their next job and how many open jobs they have from now on. */
export async function listDrivers(db: Db, opts: { includeInactive?: boolean } = {}, now = new Date()) {
  const rows = await db
    .select()
    .from(drivers)
    .where(opts.includeInactive ? undefined : eq(drivers.active, true))
    .orderBy(desc(drivers.active), asc(drivers.name));
  const nowIso = now.toISOString();
  const stats = rows.length
    ? await db
        .select({
          driverId: bookings.driverId,
          upcoming: sql<number>`count(*) filter (where ${bookings.status} = 'assigned' and ${bookings.pickupAt} >= ${nowIso}::timestamptz)::int`,
          completed: sql<number>`count(*) filter (where ${bookings.status} = 'completed')::int`,
          nextPickup: sql<string | null>`min(${bookings.pickupAt}) filter (where ${bookings.status} = 'assigned' and ${bookings.pickupAt} >= ${nowIso}::timestamptz)`,
        })
        .from(bookings)
        .where(inArray(bookings.driverId, rows.map((r) => r.id)))
        .groupBy(bookings.driverId)
    : [];
  const by = new Map(stats.map((s) => [s.driverId, s]));
  const today = londonParts(now).date;
  return rows.map((d) => {
    const s = by.get(d.id);
    return {
      ...d,
      upcomingJobs: s?.upcoming ?? 0,
      completedJobs: s?.completed ?? 0,
      nextPickupAt: s?.nextPickup ? new Date(s.nextPickup).toISOString() : null,
      licences: licenceStatus(d, today, today),
    };
  });
}

export async function getDriver(db: Db, id: string, now = new Date()) {
  const d = await db.query.drivers.findFirst({ where: eq(drivers.id, id) });
  if (!d) return null;
  const cols = {
    reference: bookings.reference,
    status: bookings.status,
    pickupAt: bookings.pickupAt,
    pickup: bookings.pickup,
    dropoff: bookings.dropoff,
    vehicleClass: bookings.vehicleClass,
    leadName: bookings.leadName,
    finalPence: bookings.finalPence,
  };
  const [upcoming, recent] = await Promise.all([
    db.select(cols).from(bookings).where(and(eq(bookings.driverId, id), inArray(bookings.status, [...OPEN]), gte(bookings.pickupAt, new Date(now.getTime() - 6 * 3600_000)))).orderBy(asc(bookings.pickupAt)).limit(50),
    db.select(cols).from(bookings).where(and(eq(bookings.driverId, id), lt(bookings.pickupAt, now), ne(bookings.status, "assigned"))).orderBy(desc(bookings.pickupAt)).limit(20),
  ]);
  const iso = <T extends { pickupAt: Date }>(r: T) => ({ ...r, pickupAt: r.pickupAt.toISOString() });
  const today = londonParts(now).date;
  return { driver: d, licences: licenceStatus(d, today, today), upcoming: upcoming.map(iso), recent: recent.map(iso) };
}

export type DriverCheck =
  | { ok: true; snapshot: Omit<Assignment, "assignedAt" | "by"> }
  | { ok: false; code: "DRIVER_NOT_FOUND" | "DRIVER_INACTIVE" | "LICENCE_EXPIRED" | "DRIVER_BUSY"; message: string; details?: unknown };

/**
 * Can this driver take a job at `pickupAt`? Refuses inactive drivers and expired licences
 * (always), and other jobs within CLASH_WINDOW_MS unless `allowClash`.
 */
export async function checkDriverFor(db: Db, driverId: string, pickupAt: Date, excludeBookingId: string, allowClash = false): Promise<DriverCheck> {
  const d = await db.query.drivers.findFirst({ where: eq(drivers.id, driverId) });
  if (!d) return { ok: false, code: "DRIVER_NOT_FOUND", message: "No such driver" };
  if (!d.active) return { ok: false, code: "DRIVER_INACTIVE", message: `${d.name} is marked inactive` };
  const { expired } = licenceStatus(d, londonParts(pickupAt).date);
  if (expired.length) return { ok: false, code: "LICENCE_EXPIRED", message: `${d.name}: ${expired.join(", ")} expired before this pick-up`, details: { expired } };
  if (!allowClash) {
    const clashes = await db
      .select({ reference: bookings.reference, pickupAt: bookings.pickupAt })
      .from(bookings)
      .where(
        and(
          eq(bookings.driverId, driverId),
          eq(bookings.status, "assigned"),
          ne(bookings.id, excludeBookingId),
          gte(bookings.pickupAt, new Date(pickupAt.getTime() - CLASH_WINDOW_MS)),
          lt(bookings.pickupAt, new Date(pickupAt.getTime() + CLASH_WINDOW_MS)),
        ),
      )
      .orderBy(asc(bookings.pickupAt));
    if (clashes.length) {
      return {
        ok: false,
        code: "DRIVER_BUSY",
        message: `${d.name} already has ${clashes.map((c) => `${c.reference} at ${londonParts(c.pickupAt).time}`).join(", ")} within 2 hours`,
        details: { clashes: clashes.map((c) => ({ reference: c.reference, pickupAt: c.pickupAt.toISOString() })) },
      };
    }
  }
  return { ok: true, snapshot: { driverId: d.id, name: d.name, phone: d.phone, vehicleReg: d.vehicleReg ?? undefined } };
}
