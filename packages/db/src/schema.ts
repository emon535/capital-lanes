import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// Capital Lane booking database (phase 1).
// Conventions: money in integer pence; times are timestamptz (UTC), shown in Europe/London;
// phones E.164; emails lower case; ids are UUIDs except the customer-facing booking reference.
// Typed columns for everything we query or report on; jsonb `extra` for fields still settling.

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

export const bookingStatus = pgEnum("booking_status", [
  "requested",
  "confirmed",
  "assigned",
  "completed",
  "no_show",
  "cancelled",
]);

export const paymentStatus = pgEnum("payment_status", [
  "created", // row made, nothing sent yet
  "link_sent", // hosted payment page link sent to the customer
  "authorised",
  "captured", // money taken
  "failed",
  "cancelled",
  "refunded",
]);

/** Car classes. Seeded from @capitallanes/pricing; capacity drives the passenger filter. */
export const vehicleClasses = pgTable("vehicle_classes", {
  code: text("code").primaryKey(), // standard | business-comfort | executive | luxury | mpv
  label: text("label").notNull(),
  passengers: smallint("passengers").notNull(),
  suitcases: smallint("suitcases").notNull(),
  handLuggage: smallint("hand_luggage").notNull(),
  sortOrder: smallint("sort_order").notNull().default(0),
  active: boolean("active").notNull().default(true),
  ...timestamps,
});

export const customers = pgTable(
  "customers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    phone: text("phone").notNull(),
    /** Corporate account name, for invoicing later. */
    company: text("company"),
    notes: text("notes"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("customers_email_key").on(t.email),
    index("customers_phone_idx").on(t.phone),
    check("customers_email_lower", sql`${t.email} = lower(${t.email})`),
  ],
);

/** Every priced journey we stored, so a booking can show exactly where its price came from. */
export const quotes = pgTable(
  "quotes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pickup: jsonb("pickup").notNull(), // {text, placeId?, postcode?, types?}
    dropoff: jsonb("dropoff").notNull(),
    pickupTime: text("pickup_time"), // HH:MM London, affects night tariff
    distanceMeters: integer("distance_meters"),
    durationSeconds: integer("duration_seconds"),
    /** [{vehicleClass, kind: "fixed"|"distance", pricePence, ...}] */
    options: jsonb("options").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("quotes_created_idx").on(t.createdAt)],
);

/**
 * Chauffeurs. Phase 1: profiles staff keep in the dashboard (no driver logins yet). Licence
 * dates drive the expiry warnings; a driver with an expired licence can't be assigned.
 */
export const drivers = pgTable(
  "drivers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /** E.164 */
    phone: text("phone").notNull(),
    email: text("email"),
    /** TfL private hire driver licence */
    phvLicenceNumber: text("phv_licence_number"),
    phvLicenceExpires: date("phv_licence_expires", { mode: "string" }),
    drivingLicenceExpires: date("driving_licence_expires", { mode: "string" }),
    vehicleReg: text("vehicle_reg"),
    /** "Mercedes E-Class, black" */
    vehicleDescription: text("vehicle_description"),
    /** The car class this driver's car normally covers. */
    vehicleClass: text("vehicle_class").references(() => vehicleClasses.code, { onUpdate: "cascade" }),
    /** TfL private hire vehicle licence for the car */
    vehicleLicenceExpires: date("vehicle_licence_expires", { mode: "string" }),
    notes: text("notes"),
    active: boolean("active").notNull().default(true),
    ...timestamps,
  },
  (t) => [index("drivers_active_name_idx").on(t.active, t.name), uniqueIndex("drivers_phone_key").on(t.phone)],
);

export const bookings = pgTable(
  "bookings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reference: text("reference").notNull(), // CL-20261128-7K3Q
    status: bookingStatus("status").notNull().default("requested"),
    source: text("source").notNull().default("web"),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "restrict" }),
    quoteId: uuid("quote_id").references(() => quotes.id, { onDelete: "set null" }),
    /** Who drives it (set while assigned and kept after completion). extra.driver holds the snapshot. */
    driverId: uuid("driver_id").references(() => drivers.id, { onDelete: "set null" }),
    vehicleClass: text("vehicle_class")
      .notNull()
      .references(() => vehicleClasses.code, { onUpdate: "cascade" }),
    pickupAt: timestamp("pickup_at", { withTimezone: true }).notNull(),
    pickup: jsonb("pickup").notNull(), // {text, placeId?, postcode?}
    dropoff: jsonb("dropoff").notNull(),
    passengers: smallint("passengers").notNull(),
    bags: smallint("bags"),
    // Lead passenger as entered on this booking (the customer row may change later).
    leadName: text("lead_name").notNull(),
    leadEmail: text("lead_email").notNull(),
    leadPhone: text("lead_phone").notNull(),
    distanceMeters: integer("distance_meters"),
    durationSeconds: integer("duration_seconds"),
    priceKind: text("price_kind").notNull(), // fixed | distance
    currency: text("currency").notNull().default("GBP"),
    quotedPence: integer("quoted_pence").notNull(),
    discountPence: integer("discount_pence").notNull().default(0),
    finalPence: integer("final_pence").notNull(),
    firstRideClaimed: boolean("first_ride_claimed").notNull().default(false),
    firstRideApplied: boolean("first_ride_applied").notNull().default(false),
    promoCode: text("promo_code"),
    paymentMethod: text("payment_method").notNull(),
    driverNotes: text("driver_notes"),
    quoteNote: text("quote_note"),
    /** Fields still settling (flight number, child seats, ...). */
    extra: jsonb("extra").notNull().default({}),
    /** Idempotency-Key header of the request that created it. */
    idempotencyKey: text("idempotency_key"),
    /** Bumped on every update; clients send it back to avoid lost updates. */
    rowVersion: integer("row_version").notNull().default(1),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("bookings_reference_key").on(t.reference),
    uniqueIndex("bookings_idempotency_key").on(t.idempotencyKey),
    index("bookings_status_pickup_idx").on(t.status, t.pickupAt),
    index("bookings_pickup_idx").on(t.pickupAt),
    index("bookings_customer_idx").on(t.customerId),
    index("bookings_driver_pickup_idx").on(t.driverId, t.pickupAt),
    index("bookings_lead_phone_idx").on(t.leadPhone),
    check("bookings_passengers_range", sql`${t.passengers} between 1 and 16`),
    check("bookings_money_sane", sql`${t.quotedPence} > 0 and ${t.finalPence} >= 0 and ${t.discountPence} >= 0`),
    check("bookings_price_adds_up", sql`${t.finalPence} = ${t.quotedPence} - ${t.discountPence}`),
  ],
);

/** Audit trail: status changes, notes, payment events. Append only. */
export const bookingEvents = pgTable(
  "booking_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => bookings.id, { onDelete: "cascade" }),
    type: text("type").notNull(), // created | status_changed | note | payment
    fromStatus: bookingStatus("from_status"),
    toStatus: bookingStatus("to_status"),
    actor: text("actor").notNull(), // system | admin | customer | web
    data: jsonb("data"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("booking_events_booking_idx").on(t.bookingId, t.at)],
);

export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => bookings.id, { onDelete: "restrict" }),
    provider: text("provider").notNull(), // worldpay | stub
    /** Our transaction reference sent to the provider (unique per attempt). */
    transactionRef: text("transaction_ref").notNull(),
    /** Provider's id for the payment, once known. */
    providerRef: text("provider_ref"),
    amountPence: integer("amount_pence").notNull(),
    currency: text("currency").notNull().default("GBP"),
    status: paymentStatus("status").notNull().default("created"),
    checkoutUrl: text("checkout_url"),
    lastEvent: jsonb("last_event"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("payments_transaction_ref_key").on(t.transactionRef),
    uniqueIndex("payments_provider_ref_key").on(t.provider, t.providerRef),
    index("payments_booking_idx").on(t.bookingId),
    check("payments_amount_positive", sql`${t.amountPence} > 0`),
  ],
);

/** Raw provider webhooks, stored before processing; event_id makes redelivery harmless. */
export const paymentEvents = pgTable(
  "payment_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    provider: text("provider").notNull(),
    eventId: text("event_id").notNull(),
    type: text("type").notNull(),
    paymentId: uuid("payment_id").references(() => payments.id, { onDelete: "set null" }),
    payload: jsonb("payload").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("payment_events_provider_event_key").on(t.provider, t.eventId)],
);

/**
 * Staff who can sign in to the admin dashboard. Created on the server with
 * `node dist/admin-user.mjs create` (never from the website). Passwords are scrypt hashes.
 */
export const adminUsers = pgTable(
  "admin_users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    /** scrypt$N$r$p$salt$hash (base64url) */
    passwordHash: text("password_hash").notNull(),
    /** owner can manage other staff later; staff run bookings. Both see everything today. */
    role: text("role").notNull().default("staff"),
    active: boolean("active").notNull().default(true),
    failedLogins: smallint("failed_logins").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("admin_users_email_key").on(t.email),
    check("admin_users_email_lower", sql`${t.email} = lower(${t.email})`),
    check("admin_users_role", sql`${t.role} in ('owner', 'staff')`),
  ],
);

/** Dashboard sign-ins. The browser holds the token; we store only its SHA-256. */
export const adminSessions = pgTable(
  "admin_sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => adminUsers.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    ip: text("ip"),
    userAgent: text("user_agent"),
  },
  (t) => [index("admin_sessions_user_idx").on(t.userId), index("admin_sessions_expires_idx").on(t.expiresAt)],
);

export type DriverRow = typeof drivers.$inferSelect;
export type AdminUserRow = typeof adminUsers.$inferSelect;

export type BookingRow = typeof bookings.$inferSelect;
export type CustomerRow = typeof customers.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;
export type BookingEventRow = typeof bookingEvents.$inferSelect;
