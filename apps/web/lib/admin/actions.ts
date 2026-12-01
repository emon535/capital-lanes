"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { BOOKING_STATUSES } from "@capitallanes/booking";
import { adminApi, apiLogin, ApiError, clearSessionCookie, sessionToken, setSessionCookie } from "./session";

// Every action re-checks the session through the API (adminApi), so a stale page can't act
// after sign-out. Next.js also rejects Server Action POSTs whose Origin doesn't match the host.

export type ActionState = { ok?: boolean; error?: string; at?: number; email?: string };

const REF = z.string().regex(/^CL-\d{8}-[0-9A-Z]{4}$/);
const fail = (error: string): ActionState => ({ error, at: Date.now() });

function messageFor(err: unknown): string {
  if (!(err instanceof ApiError)) throw err; // includes Next's redirect() signal
  switch (err.code) {
    case "CONFLICT":
      return "Someone else changed this booking a moment ago. The page has been refreshed; please check and try again.";
    case "NOT_ALLOWED":
      return err.message;
    case "DRIVER_REQUIRED":
      return "Enter the driver's name to assign this booking.";
    case "UNREACHABLE":
      return "The booking system is not answering. Try again in a minute.";
    default:
      return err.message || "Something went wrong.";
  }
}

// ---- sign in / out ----------------------------------------------------------------------------

export async function signIn(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const email = String(fd.get("email") ?? "").trim();
  const password = String(fd.get("password") ?? "");
  // React resets the form after an action; hand the email back so it isn't retyped.
  const fail = (error: string): ActionState => ({ error, at: Date.now(), email });
  if (!email || !password) return fail("Enter your email and password.");
  const h = await headers();
  // Nginx sets X-Real-IP to the connecting address; never trust a client-supplied X-Forwarded-For first hop.
  const ip = h.get("x-real-ip") ?? undefined;
  try {
    const r = await apiLogin(email, password, ip, h.get("user-agent") ?? undefined);
    await setSessionCookie(r.token, r.expiresAt);
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.code === "INVALID_LOGIN" || err.code === "VALIDATION") return fail("Wrong email or password.");
      if (err.code === "LOCKED") return fail("Too many wrong passwords. This account is locked for 15 minutes.");
      if (err.code === "RATE_LIMITED") return fail("Too many attempts from this network. Try again later.");
      if (err.code === "NOT_CONFIGURED" || err.code === "UNREACHABLE") return fail("The booking system is not available right now.");
      return fail("Could not sign in.");
    }
    throw err;
  }
  const next = String(fd.get("next") ?? "");
  redirect(next.startsWith("/admin") && !next.startsWith("//") ? next : "/admin");
}

export async function signOut() {
  const token = await sessionToken();
  if (token) await adminApi("/v1/admin/auth/logout", { method: "POST" }).catch(() => {});
  await clearSessionCookie();
  redirect("/admin/login");
}

// ---- bookings ---------------------------------------------------------------------------------

const StatusForm = z.object({
  ref: REF,
  to: z.enum(BOOKING_STATUSES),
  rowVersion: z.coerce.number().int().positive(),
  note: z.string().trim().max(1000).optional(),
});

const opt = (v: FormDataEntryValue | null) => (typeof v === "string" && v.trim() ? v : undefined);

/** "Who drives" from the assign / change-driver form: a profile id, or a typed one-off driver. */
function driverFrom(fd: FormData): { driverId: string } | { driver: { name: string; phone?: string; vehicleReg?: string } } | string {
  const id = opt(fd.get("driverId"));
  if (id && id !== "other") return /^[0-9a-f-]{36}$/i.test(id) ? { driverId: id } : "Pick a driver.";
  const name = opt(fd.get("driverName"))?.trim();
  if (!name || name.length < 2) return id === "other" ? "Enter the driver's name." : "Pick a driver.";
  return { driver: { name: name.slice(0, 80), phone: opt(fd.get("driverPhone"))?.slice(0, 30), vehicleReg: opt(fd.get("vehicleReg"))?.toUpperCase().slice(0, 12) } };
}

export type AssignState = ActionState & { clash?: boolean };

function assignFailure(err: unknown): AssignState {
  if (err instanceof ApiError && err.code === "DRIVER_BUSY") return { error: `${err.message}. Assign anyway?`, clash: true, at: Date.now() };
  if (err instanceof ApiError && ["LICENCE_EXPIRED", "DRIVER_INACTIVE", "DRIVER_NOT_FOUND"].includes(err.code)) return fail(err.message);
  return fail(messageFor(err));
}

export async function changeStatus(_prev: AssignState, fd: FormData): Promise<AssignState> {
  const p = StatusForm.safeParse({ ref: fd.get("ref"), to: fd.get("to"), rowVersion: fd.get("rowVersion"), note: opt(fd.get("note")) });
  if (!p.success) return fail("Please check the form.");
  const { ref, to, rowVersion, note } = p.data;
  if ((to === "cancelled" || to === "no_show") && !note) return fail("Add a short reason; it goes in the history.");
  let who = {};
  if (to === "assigned") {
    const d = driverFrom(fd);
    if (typeof d === "string") return fail(d);
    who = { ...d, allowClash: fd.get("allowClash") === "1" };
  }
  try {
    await adminApi(`/v1/admin/bookings/${ref}/status`, { method: "POST", body: { to, rowVersion, note, ...who } });
  } catch (err) {
    revalidatePath("/admin", "layout");
    return assignFailure(err);
  }
  revalidatePath("/admin", "layout");
  return { ok: true, at: Date.now() };
}

export async function changeDriver(_prev: AssignState, fd: FormData): Promise<AssignState> {
  const ref = REF.safeParse(fd.get("ref"));
  const rowVersion = Number(fd.get("rowVersion"));
  if (!ref.success || !rowVersion) return fail("Unknown booking.");
  const d = driverFrom(fd);
  if (typeof d === "string") return fail(d);
  try {
    await adminApi(`/v1/admin/bookings/${ref.data}/driver`, {
      method: "POST",
      body: { rowVersion, ...d, allowClash: fd.get("allowClash") === "1", note: opt(fd.get("note")) },
    });
  } catch (err) {
    revalidatePath("/admin", "layout");
    return assignFailure(err);
  }
  revalidatePath("/admin", "layout");
  return { ok: true, at: Date.now() };
}

// ---- drivers ----------------------------------------------------------------------------------

export type DriverFormState = ActionState & { fieldErrors?: Record<string, string>; values?: Record<string, string> };

const DRIVER_FIELDS = [
  "name",
  "phone",
  "email",
  "phvLicenceNumber",
  "phvLicenceExpires",
  "drivingLicenceExpires",
  "vehicleReg",
  "vehicleDescription",
  "vehicleClass",
  "vehicleLicenceExpires",
  "notes",
] as const;

export async function saveDriver(_prev: DriverFormState, fd: FormData): Promise<DriverFormState> {
  const id = opt(fd.get("id"));
  const values: Record<string, string> = {};
  for (const k of DRIVER_FIELDS) values[k] = String(fd.get(k) ?? "").slice(0, 2000);
  const body: Record<string, unknown> = { ...values, active: fd.get("active") !== null ? fd.get("active") === "1" : undefined };
  let savedId = id;
  try {
    const r = await adminApi<{ driver: { id: string } }>(id ? `/v1/admin/drivers/${id}` : "/v1/admin/drivers", { method: id ? "PATCH" : "POST", body });
    savedId = r.driver.id;
  } catch (err) {
    if (err instanceof ApiError && err.code === "VALIDATION") {
      const fieldErrors: Record<string, string> = {};
      for (const i of (err.details as { path: string; message: string }[] | undefined) ?? []) fieldErrors[i.path.split(".")[0]!] ??= i.message;
      return { error: "Please check the highlighted fields.", fieldErrors, values, at: Date.now() };
    }
    if (err instanceof ApiError && err.code === "PHONE_TAKEN") return { error: err.message, fieldErrors: { phone: "Already used by another driver" }, values, at: Date.now() };
    return { ...fail(messageFor(err)), values };
  }
  revalidatePath("/admin", "layout");
  redirect(`/admin/drivers/${savedId}?saved=1`);
}

export async function setDriverActive(fd: FormData) {
  const id = String(fd.get("id") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return;
  await adminApi(`/v1/admin/drivers/${id}`, { method: "PATCH", body: { active: fd.get("active") === "1" } });
  revalidatePath("/admin", "layout");
}

export async function addNote(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ref = REF.safeParse(fd.get("ref"));
  const text = String(fd.get("text") ?? "").trim();
  if (!ref.success) return fail("Unknown booking.");
  if (!text) return fail("Write a note first.");
  if (text.length > 2000) return fail("Keep notes under 2000 characters.");
  try {
    await adminApi(`/v1/admin/bookings/${ref.data}/notes`, { method: "POST", body: { text } });
  } catch (err) {
    return fail(messageFor(err));
  }
  revalidatePath(`/admin/bookings/${ref.data}`);
  return { ok: true, at: Date.now() };
}

export async function createPaymentLink(_prev: ActionState, fd: FormData): Promise<ActionState & { url?: string | null }> {
  const ref = REF.safeParse(fd.get("ref"));
  if (!ref.success) return fail("Unknown booking.");
  try {
    const r = await adminApi<{ checkoutUrl: string | null }>(`/v1/admin/bookings/${ref.data}/payment-link`, { method: "POST" });
    revalidatePath(`/admin/bookings/${ref.data}`);
    return { ok: true, at: Date.now(), url: r.checkoutUrl };
  } catch (err) {
    return fail(messageFor(err));
  }
}
