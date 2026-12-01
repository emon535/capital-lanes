import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { BOOKING_STATUSES, CreateBookingSchema, nextStatuses, type BookingStatus } from "@capitallanes/booking";
import { vehicleClasses, type Db } from "@capitallanes/db";
import { VEHICLE_CLASSES } from "@capitallanes/pricing";
import { asc, sql } from "drizzle-orm";
import { requireToken, sameSecret } from "./auth";
import type { Config } from "./config";
import { sendError, sendValidation } from "./errors";
import type { PaymentProvider } from "./payments/provider";
import { addNote, createBooking, getBooking, listBookings, transitionBooking, type QuoteFn } from "./services/bookings";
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
  const admin = requireToken(config.adminToken);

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

  // ---- admin (admin token) ----------------------------------------------------------------------

  const ListQuery = z.object({
    status: z
      .string()
      .optional()
      .transform((s) => (s ? s.split(",") : undefined))
      .pipe(z.array(z.enum(BOOKING_STATUSES)).optional()),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    q: z.string().trim().min(2).max(100).optional(),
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

  const StatusBody = z.object({
    to: z.enum(BOOKING_STATUSES),
    note: z.string().trim().max(1000).optional(),
    rowVersion: z.number().int().positive().optional(),
    /** Who did it, for the audit trail (until admin logins exist). */
    by: z.string().trim().max(80).optional(),
  });

  app.post("/v1/admin/bookings/:ref/status", { preHandler: admin }, async (req, reply) => {
    const ref = REF.safeParse((req.params as { ref: string }).ref);
    if (!ref.success) return sendError(reply, 404, "NOT_FOUND", "No such booking");
    const p = StatusBody.safeParse(req.body);
    if (!p.success) return sendValidation(reply, p.error);
    const r = await transitionBooking(db, ref.data, p.data.to as BookingStatus, "admin", {
      note: p.data.note,
      rowVersion: p.data.rowVersion,
      actorLabel: p.data.by ? `admin:${p.data.by}` : "admin",
    });
    if (r.ok) return r;
    if (r.code === "NOT_FOUND") return sendError(reply, 404, r.code, "No such booking");
    if (r.code === "CONFLICT") return sendError(reply, 409, r.code, "Booking changed since you loaded it; reload and try again");
    return sendError(reply, 409, r.code, `Cannot go from ${r.from} to ${p.data.to}`, { from: r.from, allowed: nextStatuses(r.from!, "admin") });
  });

  const NoteBody = z.object({ text: z.string().trim().min(1).max(2000), by: z.string().trim().max(80).optional() });
  app.post("/v1/admin/bookings/:ref/notes", { preHandler: admin }, async (req, reply) => {
    const ref = REF.safeParse((req.params as { ref: string }).ref);
    const p = NoteBody.safeParse(req.body);
    if (!p.success) return sendValidation(reply, p.error);
    if (!ref.success || !(await addNote(db, ref.data, p.data.text, p.data.by ? `admin:${p.data.by}` : "admin"))) {
      return sendError(reply, 404, "NOT_FOUND", "No such booking");
    }
    return reply.code(201).send({ ok: true });
  });

  app.post("/v1/admin/bookings/:ref/payment-link", { preHandler: admin }, async (req, reply) => {
    const ref = REF.safeParse((req.params as { ref: string }).ref);
    if (!ref.success) return sendError(reply, 404, "NOT_FOUND", "No such booking");
    const r = await createPaymentLink(db, deps.payments, ref.data, "admin");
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
