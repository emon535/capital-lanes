import type { BookingStatus } from "./record";

// Phase 1 booking lifecycle. A booking is a REQUEST until someone at Capital Lane confirms it;
// online payment (Worldpay) arrives in phase 2 and will add pending_payment before confirmed.
//
//   requested ──► confirmed ──► assigned ──► completed
//       │             │            │    └──► no_show
//       └─────────────┴────────────┴──► cancelled
//
// One table, used by the API, the admin dashboard and (later) the driver app, so every
// client agrees on what is allowed. Every change writes a booking_events row.

export const BOOKING_STATUSES = [
  "requested",
  "confirmed",
  "assigned",
  "completed",
  "no_show",
  "cancelled",
] as const satisfies readonly BookingStatus[];

export type Actor = "system" | "admin" | "driver" | "customer";

const TRANSITIONS: Record<BookingStatus, Partial<Record<BookingStatus, readonly Actor[]>>> = {
  requested: { confirmed: ["admin"], cancelled: ["admin", "customer"] },
  confirmed: { assigned: ["admin"], cancelled: ["admin", "customer"], requested: ["admin"] },
  assigned: {
    completed: ["admin", "driver"],
    no_show: ["admin", "driver"],
    cancelled: ["admin"],
    confirmed: ["admin"], // unassign
  },
  completed: {},
  no_show: {},
  cancelled: {},
};

export const TERMINAL_STATUSES: readonly BookingStatus[] = ["completed", "no_show", "cancelled"];

export function canTransition(from: BookingStatus, to: BookingStatus, actor: Actor): boolean {
  return TRANSITIONS[from]?.[to]?.includes(actor) ?? false;
}

/** Statuses an actor may move a booking to from where it is now. */
export function nextStatuses(from: BookingStatus, actor: Actor): BookingStatus[] {
  return (Object.entries(TRANSITIONS[from] ?? {}) as [BookingStatus, readonly Actor[]][])
    .filter(([, actors]) => actors.includes(actor))
    .map(([to]) => to);
}
