import "server-only";

import type { BookingRecord, CreateBookingInput } from "@capitallanes/booking";

// Client for the Capital Lane API (apps/api), called from the website's server only.
// API_URL + API_SERVICE_TOKEN in /etc/capitallanes/web.env switch bookings over to the database.
// Without them the site keeps its email-only flow (see app/book/actions.ts).

const TIMEOUT_MS = 20_000; // pricing inside the API may call Google Routes

const env = (k: string) => process.env[k]?.trim() || undefined;

export function apiEnabled(): boolean {
  return Boolean(env("API_URL") && env("API_SERVICE_TOKEN"));
}

export type ApiBookingResult =
  | { ok: true; id: string; booking: BookingRecord; replayed: boolean }
  | {
      ok: false;
      /** API error code (TOO_SOON, PRICE_CHANGED, VALIDATION, ...) or UNREACHABLE. */
      code: string;
      status: number;
      details?: unknown;
    };

export async function createBookingViaApi(input: CreateBookingInput, idempotencyKey?: string): Promise<ApiBookingResult> {
  const base = env("API_URL")!.replace(/\/+$/, "");
  try {
    const res = await fetch(`${base}/v1/bookings`, {
      method: "POST",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env("API_SERVICE_TOKEN")}`,
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: JSON.stringify(input),
    });
    const body = (await res.json().catch(() => null)) as
      | { id: string; booking: BookingRecord }
      | { error?: { code?: string; details?: unknown } }
      | null;
    if (res.ok && body && "booking" in body) {
      return { ok: true, id: body.id, booking: body.booking, replayed: res.headers.get("idempotent-replayed") === "true" };
    }
    const err = body && "error" in body ? body.error : undefined;
    return { ok: false, code: err?.code ?? "UNREACHABLE", status: res.status, details: err?.details };
  } catch (err) {
    console.error("[booking] API request failed", err);
    return { ok: false, code: "UNREACHABLE", status: 0 };
  }
}
