import "server-only";

import { cache } from "react";
import { adminApi } from "./session";
import type { AdminBooking, AdminUser, BookingDetail, DriverDetail, DriverListItem, Summary } from "./types";

// cache() dedupes within one render, so the layout (nav counts) and page share a request.
export const getMe = cache(async () => (await adminApi<{ user: AdminUser | null }>("/v1/admin/me")).user);
export const getSummary = cache(() => adminApi<Summary>("/v1/admin/summary"));
export const getBooking = cache((ref: string) => adminApi<BookingDetail>(`/v1/admin/bookings/${encodeURIComponent(ref)}`));

export async function listBookings(q: {
  status?: string;
  from?: string;
  to?: string;
  q?: string;
  payment?: "unpaid" | "paid";
  sort?: "pickup" | "-pickup" | "-created";
  limit?: number;
  offset?: number;
}) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "") p.set(k, String(v));
  return (await adminApi<{ data: AdminBooking[] }>(`/v1/admin/bookings?${p}`)).data;
}

export const listDrivers = cache(async (all = false) => (await adminApi<{ data: DriverListItem[] }>(`/v1/admin/drivers${all ? "?all=1" : ""}`)).data);
export const getDriver = cache((id: string) => adminApi<DriverDetail>(`/v1/admin/drivers/${encodeURIComponent(id)}`));
