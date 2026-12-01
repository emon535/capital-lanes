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
  driverName: z.string().trim().max(80).optional(),
  driverPhone: z.string().trim().max(30).optional(),
  vehicleReg: z.string().trim().max(12).optional(),
});

const opt = (v: FormDataEntryValue | null) => (typeof v === "string" && v.trim() ? v : undefined);

export async function changeStatus(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const p = StatusForm.safeParse({
    ref: fd.get("ref"),
    to: fd.get("to"),
    rowVersion: fd.get("rowVersion"),
    note: opt(fd.get("note")),
    driverName: opt(fd.get("driverName")),
    driverPhone: opt(fd.get("driverPhone")),
    vehicleReg: opt(fd.get("vehicleReg")),
  });
  if (!p.success) return fail("Please check the form.");
  const { ref, to, rowVersion, note, driverName, driverPhone, vehicleReg } = p.data;
  if (to === "assigned" && (!driverName || driverName.length < 2)) return fail("Enter the driver's name.");
  if ((to === "cancelled" || to === "no_show") && !note) return fail("Add a short reason; it goes in the history.");
  try {
    await adminApi(`/v1/admin/bookings/${ref}/status`, {
      method: "POST",
      body: {
        to,
        rowVersion,
        note,
        driver: to === "assigned" ? { name: driverName, phone: driverPhone, vehicleReg: vehicleReg?.toUpperCase() } : undefined,
      },
    });
  } catch (err) {
    revalidatePath("/admin", "layout");
    return fail(messageFor(err));
  }
  revalidatePath("/admin", "layout");
  return { ok: true, at: Date.now() };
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
