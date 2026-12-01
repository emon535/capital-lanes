import type { BookingRecord, BookingStatus } from "@capitallanes/booking";

// Shapes returned by the API's /v1/admin endpoints (apps/api).

export interface AdminUser {
  userId: string;
  email: string;
  name: string;
  role: string;
  actor: string;
}

export interface Assignment {
  driverId?: string;
  name: string;
  phone?: string;
  vehicleReg?: string;
  assignedAt: string;
  by: string;
}

export type AdminBooking = BookingRecord & {
  id: string;
  rowVersion: number;
  updatedAt: string;
  driver: Assignment | null;
};

export interface BookingEvent {
  id: number;
  type: "created" | "status_changed" | "note" | "payment" | string;
  fromStatus: BookingStatus | null;
  toStatus: BookingStatus | null;
  actor: string;
  data: { note?: string; driver?: Assignment; action?: string; amount?: string; [k: string]: unknown } | null;
  at: string;
}

export interface PaymentAttempt {
  id: string;
  provider: string;
  transactionRef: string;
  providerRef: string | null;
  amountPence: number;
  status: "created" | "link_sent" | "authorised" | "captured" | "failed" | "cancelled" | "refunded";
  checkoutUrl: string | null;
  createdAt: string;
}

export interface BookingDetail {
  id: string;
  rowVersion: number;
  updatedAt: string;
  driver: Assignment | null;
  customer: { id: string; name: string; email: string; phone: string; company: string | null; notes: string | null; since: string } | null;
  otherBookings: { reference: string; status: BookingStatus; pickupAt: string; finalPence: number }[];
  booking: BookingRecord;
  events: BookingEvent[];
  payments: PaymentAttempt[];
  allowedNext: BookingStatus[];
}

export interface Summary {
  now: string;
  londonDate: string;
  counts: {
    needsConfirmation: number;
    unassigned: number;
    unassignedUrgent: number;
    today: number;
    next7Days: number;
    awaitingPayment: number;
    toClose: number;
    bookedToday: number;
    revenueNext7DaysPence: number;
  };
  needsConfirmation: AdminBooking[];
  unassigned: AdminBooking[];
  today: AdminBooking[];
  toClose: AdminBooking[];
  awaitingPayment: AdminBooking[];
  activity: (BookingEvent & { reference: string; leadName: string })[];
}

export interface Driver {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  phvLicenceNumber: string | null;
  phvLicenceExpires: string | null;
  drivingLicenceExpires: string | null;
  vehicleReg: string | null;
  vehicleDescription: string | null;
  vehicleClass: string | null;
  vehicleLicenceExpires: string | null;
  notes: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LicenceStatus {
  expired: string[];
  expiring: { label: string; date: string }[];
}

export type DriverListItem = Driver & {
  upcomingJobs: number;
  completedJobs: number;
  nextPickupAt: string | null;
  licences: LicenceStatus;
};

export interface DriverJob {
  reference: string;
  status: import("@capitallanes/booking").BookingStatus;
  pickupAt: string;
  pickup: { text: string };
  dropoff: { text: string };
  vehicleClass: string;
  leadName: string;
  finalPence: number;
}

export interface DriverDetail {
  driver: Driver;
  licences: LicenceStatus;
  upcoming: DriverJob[];
  recent: DriverJob[];
}
