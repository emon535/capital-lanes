import "server-only";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { AdminUser } from "./types";

// The dashboard talks to the API from the server only. The browser holds an opaque session
// token in an httpOnly cookie; it never sees API_SERVICE_TOKEN or the API itself (which stays
// on 127.0.0.1). The API checks the session on every call, so the cookie alone grants nothing
// once a session is revoked or expires.

const PROD = process.env.NODE_ENV === "production";
/** __Host- pins the cookie to this exact host, HTTPS and path=/ (production only: needs HTTPS). */
export const SESSION_COOKIE = PROD ? "__Host-cl_admin" : "cl_admin";

const env = (k: string) => process.env[k]?.trim() || undefined;
const TIMEOUT_MS = 15_000;

export const adminConfigured = () => Boolean(env("API_URL") && env("API_SERVICE_TOKEN"));

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

async function call<T>(path: string, token: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const base = env("API_URL");
  if (!base) throw new ApiError(503, "NOT_CONFIGURED", "API_URL is not set on the website server");
  let res: Response;
  try {
    res = await fetch(`${base.replace(/\/+$/, "")}${path}`, {
      method: init.method ?? "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new ApiError(502, "UNREACHABLE", "The booking API is not answering");
  }
  const json = (await res.json().catch(() => null)) as { error?: { code: string; message: string; details?: unknown } } | null;
  if (!res.ok) {
    const e = json?.error;
    throw new ApiError(res.status, e?.code ?? "HTTP_" + res.status, e?.message ?? res.statusText, e?.details);
  }
  return json as T;
}

/** Login runs with the service token: only this server may exchange a password for a session. */
export async function apiLogin(email: string, password: string, ip?: string, userAgent?: string) {
  return call<{ token: string; expiresAt: string; user: AdminUser }>("/v1/admin/auth/login", env("API_SERVICE_TOKEN") ?? "", {
    method: "POST",
    body: { email, password, ip, userAgent },
  });
}

export async function sessionToken() {
  return (await cookies()).get(SESSION_COOKIE)?.value;
}

export async function setSessionCookie(token: string, expiresAt: string) {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: PROD,
    sameSite: "lax",
    path: "/",
    expires: new Date(expiresAt),
  });
}

export async function clearSessionCookie() {
  // Same attributes as when set: browsers ignore a __Host- cookie written without Secure.
  (await cookies()).set(SESSION_COOKIE, "", { httpOnly: true, secure: PROD, sameSite: "lax", path: "/", maxAge: 0 });
}

/**
 * Calls an admin endpoint as the signed-in user. Not signed in, or the session ended:
 * straight to the sign-in page (the cookie is cleared there).
 */
export async function adminApi<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = await sessionToken();
  if (!token) redirect("/admin/login");
  try {
    return await call<T>(path, token, init);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) redirect("/admin/login?expired=1");
    throw err;
  }
}

/** The signed-in user; redirects to sign-in otherwise. */
export async function requireAdmin(): Promise<AdminUser> {
  const { user } = await adminApi<{ user: AdminUser | null }>("/v1/admin/me");
  if (!user) redirect("/admin/login");
  return user;
}
