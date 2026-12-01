import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { z } from "zod";
import { BOOKING_STATUSES, CreateBookingSchema, nextStatuses, type BookingStatus } from "@capitallanes/booking";
import { bookings, vehicleClasses, type Db } from "@capitallanes/db";
import { VEHICLE_CLASSES } from "@capitallanes/pricing";
import { asc, eq, sql } from "drizzle-orm";
import { requireAdmin, requireToken, sameSecret, type AdminRequest, loginLimiter } from "./auth";
import type { Config } from "./config";
import { sendError, sendValidation } from "./errors";
import type { PaymentProvider } from "./payments/provider";
import { login, logout } from "./services/admin-auth";
import { addNote, changeDriver, createBooking, getBooking, listBookings, transitionBooking, type QuoteFn } from "./services/bookings";
import { dashboardSummary } from "./services/dashboard";
import { checkDriverFor, createDriver, DriverInput, getDriver, listDrivers, updateDriver } from "./services/drivers";
import { createPaymentLink, recordWorldpayEvent } from "./services/payments";

export interface AppDeps {
  db: Db;
  config: Pick<Config, "serviceToken" | "adminToken" | "worldpayWebhookToken" | "logLevel">;
  quote: QuoteFn;
  payments: PaymentProvider;
  logger?: boolean;
}

const REF = z.string().regex(/^CL-\d{8}-[0-9A-Z]{4}$/);

export function buildApp(deps: AppDeps): FastifyInstance {
  const { db, config } = deps;
  const app = Fastify({
    logger: deps.logger === false ? false : { level: config.logLevel, redact: ["req.headers.authorization"] },
    bodyLimit: 64 * 1024,
    trustProxy: "127.0.0.1",
  });

  const service = requireToken(config.serviceToken, config.adminToken);
  const admin = requireAdmin(db, config.adminToken);
  const limiter = loginLimiter();
  /** Audit label: the signed-in user, or "admin[:by]" for scripts using the admin token. */
  const actorOf = (req: unknown, by?: string) => (req as AdminRequest).admin?.actor ?? (by ? `admin:${by}` : "admin");

  app.setErrorHandler((err, req, reply) => {
    req.log.error({ err }, "request failed");
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return sendError(reply, status, "BAD_REQUEST", err instanceof Error ? err.message : "Bad request");
    return sendError(reply, 500, "INTERNAL", "Something went wrong");
  });
  app.setNotFoundHandler((_req, reply) => sendError(reply, 404, "NOT_FOUND", "No such endpoint"));

  // ---- public ---------------------------------------------------------------------------------

  app.get("/v1/health", async (_req, reply) => {
    try {
      await db.execute(sql`select 1`);
      return { ok: true, db: "up" };
    } catch {
      return reply.code(503).send({ ok: false, db: "down" });
    }
  });

  app.get("/v1/vehicle-classes", async () => {
    const rows = await db.select().from(vehicleClasses).orderBy(asc(vehicleClasses.sortOrder));
    return {
      data: rows
        .filter((r) => r.active)
        .map((r) => ({ code: r.code, label: r.label, passengers: r.passengers, suitcases: r.suitcases, handLuggage: r.handLuggage })),
    };
  });

  // ---- website / apps (service token) -----------------------------------------------------------

  const QuoteBody = z.object({
    pickup: z.object({ text: z.string().trim().min(3).max(200), placeId: z.string().max(300).optional() }),
    dropoff: z.object({ text: z.string().trim().min(3).max(200), placeId: z.string().max(300).optional() }),
    time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .optional(),
    vehicleClasses: z.array(z.enum(VEHICLE_CLASSES)).min(1).default([...VEHICLE_CLASSES]),
  });

  app.post("/v1/quotes", { preHandler: service }, async (req, reply) => {
    const p = QuoteBody.safeParse(req.body);
    if (!p.success) return sendValidation(reply, p.error);
    const q = await deps.quote({
      from: p.data.pickup.text,
      fromId: p.data.pickup.placeId,
      to: p.data.dropoff.text,
      toId: p.data.dropoff.placeId,
      vehicles: p.data.vehicleClasses,
      time: p.data.time,
    });
    if (!q.ok) return sendError(reply, 422, "UNPRICEABLE", q.reason === "NO_ROUTE" ? "No driving route found" : "Pricing unavailable");
    return {
      pickup: q.pickup,
      dropoff: q.dropoff,
      distanceMeters: q.route?.distanceMeters ?? null,
      durationSeconds: q.route?.durationSeconds ?? null,
      options: Object.entries(q.quotes).map(([vehicleClass, o]) => ({ vehicleClass, kind: o.kind, pricePence: o.pricePence })),
    };
  });

  app.post("/v1/bookings", { preHandler: service }, async (req, reply) => {
    const p = CreateBookingSchema.safeParse(req.body);
    if (!p.success) return sendValidation(reply, p.error);
    const key = req.headers["idempotency-key"];
    const idempotencyKey = typeof key === "string" && /^[\w-]{8,100}$/.test(key) ? key : undefined;
    const r = await createBooking(db, deps.quote, p.data, { idempotencyKey });
    if (!r.ok) {
      const messages = {
        TOO_SOON: "Pick-up is too soon for an online booking",
        INVALID_TIME: "Pick-up date or time is not valid",
        UNPRICEABLE: "This journey cannot be priced online",
        PRICE_CHANGED: "The fare changed since it was shown",
      } as const;
      return sendError(reply, 422, r.code, messages[r.code], r.code === "PRICE_CHANGED" ? { newQuotedPence: r.newQuotedPence } : undefined);
    }
    if (r.replayed) reply.header("Idempotent-Replayed", "true");
    return reply.code(r.replayed ? 200 : 201).send({ id: r.id, booking: r.record });
  });

  // ---- admin sign-in (called by the website's server, never by a browser directly) ---------------

  const LoginBody = z.object({
    email: z.string().trim().email().max(200),
    password: z.string().min(1).max(200),
    /** The browser's IP and user agent, as the website saw them (for limits + session list). */
    ip: z.string().max(64).optional(),
    userAgent: z.string().max(300).optional(),
  });

  app.post("/v1/admin/auth/login", { preHandler: service }, async (req, reply) => {
    const p = LoginBody.safeParse(req.body);
    if (!p.success) return sendValidation(reply, p.error);
    const ip = p.data.ip ?? req.ip;
    const wait = limiter.check(ip);
    if (wait > 0) {
      reply.header("Retry-After", String(wait));
      return sendError(reply, 429, "RATE_LIMITED", "Too many sign-in attempts; try again later", { retryAfterSeconds: wait });
    }
    const r = await login(db, { ...p.data, ip });
    if (!r.ok) {
      limiter.fail(ip);
      req.log.warn({ email: p.data.email.toLowerCase(), ip, code: r.code }, "admin login failed");
      if (r.code === "LOCKED") return sendError(reply, 423, "LOCKED", "Account locked after too many attempts", { retryAfterSeconds: r.retryAfterSeconds });
      return sendError(reply, 401, "INVALID_LOGIN", "Wrong email or password");
    }
    req.log.info({ user: r.user.email, ip }, "admin login");
    return { token: r.token, expiresAt: r.expiresAt.toISOString(), user: r.user };
  });

  app.post("/v1/admin/auth/logout", { preHandler: admin }, async (req) => {
    const h = req.headers.authorization ?? "";
    await logout(db, h.slice(7).trim());
    return { ok: true };
  });

  app.get("/v1/admin/me", { preHandler: admin }, async (req) => ({ user: (req as AdminRequest).admin ?? null }));

  // ---- admin (signed-in staff, or the admin token for scripts) ---------------------------------

  app.get("/v1/admin/summary", { preHandler: admin }, async () => dashboardSummary(db));

  const ListQuery = z.object({
    status: z
      .string()
      .optional()
      .transform((s) => (s ? s.split(",") : undefined))
      .pipe(z.array(z.enum(BOOKING_STATUSES)).optional()),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    q: z.string().trim().min(2).max(100).optional(),
    /** unpaid: confirmed/assigned with no authorised or captured payment. */
    payment: z.enum(["unpaid", "paid"]).optional(),
    /** pickup (soonest first), -pickup (latest first), -created (newest booking first). */
    sort: z.enum(["pickup", "-pickup", "-created"]).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  });

  app.get("/v1/admin/bookings", { preHandler: admin }, async (req, reply) => {
    const p = ListQuery.safeParse(req.query);
    if (!p.success) return sendValidation(reply, p.error);
    return { data: await listBookings(db, p.data) };
  });

  app.get("/v1/admin/bookings/:ref", { preHandler: admin }, async (req, reply) => {
    const ref = REF.safeParse((req.params as { ref: string }).ref);
    if (!ref.success) return sendError(reply, 404, "NOT_FOUND", "No such booking");
    const b = await getBooking(db, ref.data);
    if (!b) return sendError(reply, 404, "NOT_FOUND", "No such booking");
    return { ...b, allowedNext: nextStatuses(b.booking.status, "admin") };
  });

  const DriverText = z.object({
    name: z.string().trim().min(2).max(80),
    phone: z.string().trim().max(30).optional(),
    vehicleReg: z.string().trim().max(12).optional(),
  });

  const StatusBody = z.object({
    to: z.enum(BOOKING_STATUSES),
    note: z.string().trim().max(1000).optional(),
    rowVersion: z.number().int().positive().optional(),
    /** Who did it, for the audit trail, when calling with the admin token (sessions know already). */
    by: z.string().trim().max(80).optional(),
    /** Moving to `assigned` needs driverId (from the drivers list) or a free-text driver. */
    driverId: z.uuid().optional(),
    driver: DriverText.optional(),
    /** Assign even if the driver has another job within 2 hours. */
    allowClash: z.boolean().optional(),
  });

  /** Resolves who drives: a driver profile (checked) or a one-off free-text driver. */
  async function resolveDriver(reference: string, body: { driverId?: string; driver?: z.infer<typeof DriverText>; allowClash?: boolean }) {
    if (body.driverId) {
      const b = await db.query.bookings.findFirst({ where: eq(bookings.reference, reference), columns: { id: true, pickupAt: true } });
      if (!b) return { ok: false as const, status: 404, code: "NOT_FOUND", message: "No such booking" };
      const c = await checkDriverFor(db, body.driverId, b.pickupAt, b.id, body.allowClash);
      return c.ok ? c : { ...c, status: c.code === "DRIVER_NOT_FOUND" ? 404 : 409 };
    }
    if (body.driver) return { ok: true as const, snapshot: body.driver };
    return { ok: false as const, status: 400, code: "DRIVER_REQUIRED", message: "Say who is driving when assigning a booking" };
  }

  const sendTransition = (reply: FastifyReply, r: Awaited<ReturnType<typeof transitionBooking>>, to: string) => {
    if (r.ok) return r;
    if (r.code === "NOT_FOUND") return sendError(reply, 404, r.code, "No such booking");
    if (r.code === "CONFLICT") return sendError(reply, 409, r.code, "Booking changed since you loaded it; reload and try again");
    return sendError(reply, 409, r.code, `Cannot go from ${r.from} to ${to}`, { from: r.from, allowed: nextStatuses(r.from!, "admin") });
  };

  app.post("/v1/admin/bookings/:ref/status", { preHandler: admin }, async (req, reply) => {
    const ref = REF.safeParse((req.params as { ref: string }).ref);
    if (!ref.success) return sendError(reply, 404, "NOT_FOUND", "No such booking");
    const p = StatusBody.safeParse(req.body);
    if (!p.success) return sendValidation(reply, p.error);
    let driver;
    if (p.data.to === "assigned") {
      const d = await resolveDriver(ref.data, p.data);
      if (!d.ok) return sendError(reply, d.status, d.code, d.message, "details" in d ? d.details : undefined);
      driver = d.snapshot;
    }
    const r = await transitionBooking(db, ref.data, p.data.to as BookingStatus, "admin", {
      note: p.data.note,
      rowVersion: p.data.rowVersion,
      actorLabel: actorOf(req, p.data.by),
      driver,
    });
    return sendTransition(reply, r, p.data.to);
  });

  const DriverBody = z.object({
    rowVersion: z.number().int().positive().optional(),
    note: z.string().trim().max(1000).optional(),
    by: z.string().trim().max(80).optional(),
    driverId: z.uuid().optional(),
    driver: DriverText.optional(),
    allowClash: z.boolean().optional(),
  });

  app.post("/v1/admin/bookings/:ref/driver", { preHandler: admin }, async (req, reply) => {
    const ref = REF.safeParse((req.params as { ref: string }).ref);
    if (!ref.success) return sendError(reply, 404, "NOT_FOUND", "No such booking");
    const p = DriverBody.safeParse(req.body);
    if (!p.success) return sendValidation(reply, p.error);
    const d = await resolveDriver(ref.data, p.data);
    if (!d.ok) return sendError(reply, d.status, d.code, d.message, "details" in d ? d.details : undefined);
    const r = await changeDriver(db, ref.data, d.snapshot, { actorLabel: actorOf(req, p.data.by), rowVersion: p.data.rowVersion, note: p.data.note });
    return sendTransition(reply, r, "assigned");
  });

  // ---- drivers -----------------------------------------------------------------------------------

  const ID = z.uuid();

  app.get("/v1/admin/drivers", { preHandler: admin }, async (req) => {
    const all = (req.query as { all?: string }).all === "1";
    return { data: await listDrivers(db, { includeInactive: all }) };
  });

  app.post("/v1/admin/drivers", { preHandler: admin }, async (req, reply) => {
    const p = DriverInput.safeParse(req.body);
    if (!p.success) return sendValidation(reply, p.error);
    const r = await createDriver(db, p.data);
    if (!r.ok) return sendError(reply, 409, r.code, "Another driver already has this phone number");
    req.log.info({ driver: r.driver.id, by: actorOf(req) }, "driver created");
    return reply.code(201).send({ driver: r.driver });
  });

  app.get("/v1/admin/drivers/:id", { preHandler: admin }, async (req, reply) => {
    const id = ID.safeParse((req.params as { id: string }).id);
    const d = id.success ? await getDriver(db, id.data) : null;
    if (!d) return sendError(reply, 404, "NOT_FOUND", "No such driver");
    return d;
  });

  app.patch("/v1/admin/drivers/:id", { preHandler: admin }, async (req, reply) => {
    const id = ID.safeParse((req.params as { id: string }).id);
    if (!id.success) return sendError(reply, 404, "NOT_FOUND", "No such driver");
    const p = DriverInput.partial().safeParse(req.body);
    if (!p.success) return sendValidation(reply, p.error);
    const r = await updateDriver(db, id.data, p.data);
    if (!r.ok) return r.code === "NOT_FOUND" ? sendError(reply, 404, r.code, "No such driver") : sendError(reply, 409, r.code, "Another driver already has this phone number");
    req.log.info({ driver: id.data, by: actorOf(req) }, "driver updated");
    return { driver: r.driver };
  });

  const NoteBody = z.object({ text: z.string().trim().min(1).max(2000), by: z.string().trim().max(80).optional() });
  app.post("/v1/admin/bookings/:ref/notes", { preHandler: admin }, async (req, reply) => {
    const ref = REF.safeParse((req.params as { ref: string }).ref);
    const p = NoteBody.safeParse(req.body);
    if (!p.success) return sendValidation(reply, p.error);
    if (!ref.success || !(await addNote(db, ref.data, p.data.text, actorOf(req, p.data.by)))) {
      return sendError(reply, 404, "NOT_FOUND", "No such booking");
    }
    return reply.code(201).send({ ok: true });
  });

  app.post("/v1/admin/bookings/:ref/payment-link", { preHandler: admin }, async (req, reply) => {
    const ref = REF.safeParse((req.params as { ref: string }).ref);
    if (!ref.success) return sendError(reply, 404, "NOT_FOUND", "No such booking");
    const r = await createPaymentLink(db, deps.payments, ref.data, actorOf(req));
    if (r.ok) return reply.code(201).send(r);
    return sendError(reply, r.code === "NOT_FOUND" ? 404 : r.code === "NOT_PAYABLE" ? 409 : 502, r.code, r.message);
  });

  // ---- webhooks ---------------------------------------------------------------------------------

  const WorldpayEventBody = z
    .object({
      eventId: z.string().min(1).max(200),
      eventDetails: z.looseObject({ transactionReference: z.string().min(1).max(100), type: z.string().min(1).max(60) }),
    })
    .loose();

  app.post("/v1/webhooks/worldpay", async (req, reply) => {
    const token = (req.query as { token?: string }).token;
    if (!config.worldpayWebhookToken) return sendError(reply, 503, "NOT_CONFIGURED", "Webhook not configured");
    if (!token || !sameSecret(token, config.worldpayWebhookToken)) return sendError(reply, 401, "UNAUTHORIZED", "Bad token");
    const p = WorldpayEventBody.safeParse(req.body);
    if (!p.success) return sendValidation(reply, p.error);
    const r = await recordWorldpayEvent(db, p.data);
    // Worldpay retries anything but a 2xx, so a duplicate is still a success.
    return { ok: true, result: r };
  });

  return app;
}
