import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createDb, migrateAndSeed } from "@capitallanes/db";
import type { JourneyQuote } from "@capitallanes/maps";
import path from "node:path";
import { buildApp } from "../src/app";
import { stubProvider } from "../src/payments/provider";
import { importRecords } from "../src/services/import";

// Runs against a real Postgres. Set TEST_DATABASE_URL to an empty database you don't mind
// being wiped, e.g. postgres://capitallanes:devpass@localhost/capitallanes_test
const url = process.env.TEST_DATABASE_URL;
const SERVICE = "s".repeat(40);
const ADMIN = "a".repeat(40);
const HOOK = "h".repeat(40);

const fakeQuote = async (): Promise<JourneyQuote> => ({
  ok: true,
  quotes: { standard: { ok: true, kind: "fixed", airport: "LHR", pricePence: 9000 }, mpv: { ok: true, kind: "fixed", airport: "LHR", pricePence: 12000 } } as never,
  pickup: { text: "E14 5AB", postcode: "E14 5AB" },
  dropoff: { text: "Heathrow Terminal 5" },
  route: { distanceMeters: 40000, durationSeconds: 3600 } as never,
});

function tomorrow() {
  const d = new Date(Date.now() + 36 * 3600_000);
  return d.toISOString().slice(0, 10);
}

const body = (over: Record<string, unknown> = {}) => ({
  customer: { name: "Ada Lovelace", email: "Ada@Example.com", phone: "07700 900123" },
  journey: {
    pickup: { text: "E14 5AB" },
    dropoff: { text: "Heathrow Terminal 5" },
    date: tomorrow(),
    time: "09:30",
    passengers: 2,
    vehicleClass: "standard",
  },
  firstRide: true,
  payment: "worldpay_online",
  ...over,
});

describe.skipIf(!url)("API against Postgres", () => {
  const { db, sql: client, close } = createDb(url ?? "postgres://x", { max: 4 });
  const app = buildApp({
    db,
    config: { serviceToken: SERVICE, adminToken: ADMIN, worldpayWebhookToken: HOOK, logLevel: "silent" },
    quote: fakeQuote,
    payments: stubProvider,
    logger: false,
  });
  const svc = { authorization: `Bearer ${SERVICE}` };
  const adm = { authorization: `Bearer ${ADMIN}` };

  beforeAll(async () => {
    await client.unsafe("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
    await migrateAndSeed(url!, path.join(__dirname, "../../../packages/db/drizzle"));
  });
  beforeEach(async () => {
    await db.execute(sql`truncate payment_events, payments, booking_events, bookings, quotes, customers restart identity cascade`);
  });
  afterAll(async () => {
    await app.close();
    await close();
  });

  it("reports health and lists the five classes", async () => {
    expect((await app.inject({ url: "/v1/health" })).json()).toEqual({ ok: true, db: "up" });
    const vc = (await app.inject({ url: "/v1/vehicle-classes" })).json();
    expect(vc.data.map((v: { code: string }) => v.code)).toEqual(["standard", "business-comfort", "executive", "luxury", "mpv"]);
  });

  it("rejects bookings without the service token", async () => {
    const r = await app.inject({ method: "POST", url: "/v1/bookings", payload: body() });
    expect(r.statusCode).toBe(401);
    const r2 = await app.inject({ method: "POST", url: "/v1/bookings", payload: body(), headers: { authorization: "Bearer nope" } });
    expect(r2.statusCode).toBe(401);
  });

  it("creates a booking, customer, quote and event, with the first-ride discount", async () => {
    const r = await app.inject({ method: "POST", url: "/v1/bookings", payload: body(), headers: svc });
    expect(r.statusCode).toBe(201);
    const { booking } = r.json();
    expect(booking.reference).toMatch(/^CL-\d{8}-[0-9A-Z]{4}$/);
    expect(booking.customer).toEqual({ name: "Ada Lovelace", email: "ada@example.com", phone: "+447700900123" });
    expect(booking.price).toMatchObject({ quotedPence: 9000, finalPence: 7200, firstRideApplied: true, discount: { pence: 1800, percent: 20 } });
    expect(booking.status).toBe("requested");

    const [counts] = await client`select (select count(*) from customers)::int c, (select count(*) from quotes)::int q, (select count(*) from booking_events)::int e`;
    expect(counts).toEqual({ c: 1, q: 1, e: 1 });
  });

  it("gives the first-ride discount only once per email or phone", async () => {
    await app.inject({ method: "POST", url: "/v1/bookings", payload: body(), headers: svc });
    const second = await app.inject({
      method: "POST",
      url: "/v1/bookings",
      payload: body({ customer: { name: "Ada L", email: "other@example.com", phone: "+447700900123" } }),
      headers: svc,
    });
    expect(second.json().booking.price).toMatchObject({ finalPence: 9000, firstRideClaimed: true, firstRideApplied: false, discount: null });
  });

  it("does not let two simultaneous first rides both take the discount", async () => {
    const [a, b] = await Promise.all([
      app.inject({ method: "POST", url: "/v1/bookings", payload: body(), headers: svc }),
      app.inject({ method: "POST", url: "/v1/bookings", payload: body(), headers: svc }),
    ]);
    const applied = [a.json(), b.json()].filter((x) => x.booking.price.firstRideApplied);
    expect(applied).toHaveLength(1);
  });

  it("replays the same Idempotency-Key instead of booking twice", async () => {
    const headers = { ...svc, "idempotency-key": "web-123456789" };
    const a = await app.inject({ method: "POST", url: "/v1/bookings", payload: body(), headers });
    const b = await app.inject({ method: "POST", url: "/v1/bookings", payload: body(), headers });
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(200);
    expect(b.headers["idempotent-replayed"]).toBe("true");
    expect(b.json().booking.reference).toBe(a.json().booking.reference);
    const [row] = await client`select count(*)::int n from bookings`;
    expect(row?.n).toBe(1);
  });

  it("refuses too-soon pick-ups, changed prices and too many passengers", async () => {
    const soon = await app.inject({
      method: "POST",
      url: "/v1/bookings",
      payload: body({ journey: { ...body().journey, date: new Date().toISOString().slice(0, 10), time: "00:00" } }),
      headers: svc,
    });
    expect(soon.json().error.code).toMatch(/TOO_SOON|INVALID_TIME/);
    const changed = await app.inject({ method: "POST", url: "/v1/bookings", payload: body({ shownPence: 8000 }), headers: svc });
    expect(changed.statusCode).toBe(422);
    expect(changed.json().error).toMatchObject({ code: "PRICE_CHANGED", details: { newQuotedPence: 9000 } });
    const crowded = await app.inject({
      method: "POST",
      url: "/v1/bookings",
      payload: body({ journey: { ...body().journey, passengers: 6 } }),
      headers: svc,
    });
    expect(crowded.statusCode).toBe(400);
  });

  it("moves a booking through the admin workflow with an audit trail", async () => {
    const ref = (await app.inject({ method: "POST", url: "/v1/bookings", payload: body(), headers: svc })).json().booking.reference;
    expect((await app.inject({ url: `/v1/admin/bookings/${ref}`, headers: svc })).statusCode).toBe(401);

    const bad = await app.inject({ method: "POST", url: `/v1/admin/bookings/${ref}/status`, payload: { to: "completed" }, headers: adm });
    expect(bad.statusCode).toBe(409);
    expect(bad.json().error.details.allowed).toEqual(["confirmed", "cancelled"]);

    const ok = await app.inject({ method: "POST", url: `/v1/admin/bookings/${ref}/status`, payload: { to: "confirmed", by: "emon", rowVersion: 1 }, headers: adm });
    expect(ok.json()).toMatchObject({ ok: true, from: "requested", to: "confirmed", rowVersion: 2 });
    const stale = await app.inject({ method: "POST", url: `/v1/admin/bookings/${ref}/status`, payload: { to: "assigned", rowVersion: 1 }, headers: adm });
    expect(stale.json().error.code).toBe("CONFLICT");

    await app.inject({ method: "POST", url: `/v1/admin/bookings/${ref}/notes`, payload: { text: "Flight BA123" }, headers: adm });
    const detail = (await app.inject({ url: `/v1/admin/bookings/${ref}`, headers: adm })).json();
    expect(detail.booking.status).toBe("confirmed");
    expect(detail.events.map((e: { type: string }) => e.type)).toEqual(["created", "status_changed", "note"]);
    expect(detail.allowedNext).toEqual(["assigned", "cancelled", "requested"]);

    const list = (await app.inject({ url: `/v1/admin/bookings?status=confirmed&q=ada`, headers: adm })).json();
    expect(list.data).toHaveLength(1);
  });

  it("creates a stub payment link once confirmed, and records Worldpay webhooks once", async () => {
    const ref = (await app.inject({ method: "POST", url: "/v1/bookings", payload: body(), headers: svc })).json().booking.reference;
    const early = await app.inject({ method: "POST", url: `/v1/admin/bookings/${ref}/payment-link`, headers: adm });
    expect(early.statusCode).toBe(409);
    await app.inject({ method: "POST", url: `/v1/admin/bookings/${ref}/status`, payload: { to: "confirmed" }, headers: adm });
    const link = await app.inject({ method: "POST", url: `/v1/admin/bookings/${ref}/payment-link`, headers: adm });
    expect(link.statusCode).toBe(201);
    expect(link.json()).toMatchObject({ provider: "stub", checkoutUrl: null, transactionRef: `${ref}-P1`, amountPence: 7200 });

    // pretend it was a Worldpay payment so the webhook can find it
    await client`update payments set provider = 'worldpay'`;
    const ev = { eventId: "ev-1", eventDetails: { transactionReference: `${ref}-P1`, type: "sentForSettlement" } };
    expect((await app.inject({ method: "POST", url: `/v1/webhooks/worldpay?token=wrong`, payload: ev })).statusCode).toBe(401);
    const first = await app.inject({ method: "POST", url: `/v1/webhooks/worldpay?token=${HOOK}`, payload: ev });
    const again = await app.inject({ method: "POST", url: `/v1/webhooks/worldpay?token=${HOOK}`, payload: ev });
    expect(first.json().result).toBe("stored");
    expect(again.json().result).toBe("duplicate");
    const detail = (await app.inject({ url: `/v1/admin/bookings/${ref}`, headers: adm })).json();
    expect(detail.payments[0].status).toBe("captured");
    expect(detail.booking.payment.status).toBe("paid");
  });

  it("imports website JSONL records once", async () => {
    const created = (await app.inject({ method: "POST", url: "/v1/bookings", payload: body(), headers: svc })).json().booking;
    await db.execute(sql`truncate payment_events, payments, booking_events, bookings, quotes, customers restart identity cascade`);
    expect(await importRecords(db, [created, created])).toEqual({ imported: 1, skipped: 1 });
    const detail = (await app.inject({ url: `/v1/admin/bookings/${created.reference}`, headers: adm })).json();
    expect(detail.booking.price).toEqual(created.price);
    expect(detail.events[0].actor).toBe("import");
  });
});
