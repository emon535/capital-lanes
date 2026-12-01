import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "@capitallanes/db";
import { resolveSession, SESSION_PREFIX, type AdminPrincipal } from "./services/admin-auth";
import { sendError } from "./errors";

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time compare (hashing first makes the lengths equal). */
export function sameSecret(given: string, expected: string): boolean {
  return timingSafeEqual(digest(given), digest(expected));
}

function bearer(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  if (!h || !h.startsWith("Bearer ")) return null;
  return h.slice(7).trim() || null;
}

/** preHandler that accepts any of the given tokens. A null token is "not configured" and never matches. */
export function requireToken(...tokens: (string | null)[]) {
  const configured = tokens.filter((t): t is string => t !== null);
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (configured.length === 0) return sendError(reply, 503, "NOT_CONFIGURED", "This endpoint has no token configured");
    const given = bearer(req);
    if (!given || !configured.some((t) => sameSecret(given, t))) {
      return sendError(reply, 401, "UNAUTHORIZED", "Missing or invalid bearer token");
    }
  };
}

export type AdminRequest = FastifyRequest & { admin?: AdminPrincipal };

/**
 * preHandler for /v1/admin/*: a dashboard session token (cls_...) or the static admin token
 * (scripts, until it is retired). Sets req.admin for sessions so the audit trail names the person.
 */
export function requireAdmin(db: Db, adminToken: string | null) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const given = bearer(req);
    if (given?.startsWith(SESSION_PREFIX)) {
      const who = await resolveSession(db, given);
      if (!who) return sendError(reply, 401, "SESSION_EXPIRED", "Signed out; please sign in again");
      (req as AdminRequest).admin = who;
      return;
    }
    if (!adminToken) return sendError(reply, 401, "UNAUTHORIZED", "Sign in required");
    if (!given || !sameSecret(given, adminToken)) return sendError(reply, 401, "UNAUTHORIZED", "Missing or invalid bearer token");
  };
}

/**
 * Per-IP brake on sign-in attempts, on top of the per-account lockout: 10 failures in
 * 15 minutes blocks that IP for the rest of the window. In memory: one API process.
 */
export function loginLimiter(maxFailures = 10, windowMs = 15 * 60_000) {
  const hits = new Map<string, { n: number; resetAt: number }>();
  return {
    /** Seconds to wait, or 0 if allowed. */
    check(ip: string, now = Date.now()) {
      const h = hits.get(ip);
      if (!h || h.resetAt <= now) return 0;
      return h.n >= maxFailures ? Math.ceil((h.resetAt - now) / 1000) : 0;
    },
    fail(ip: string, now = Date.now()) {
      const h = hits.get(ip);
      if (!h || h.resetAt <= now) hits.set(ip, { n: 1, resetAt: now + windowMs });
      else h.n++;
      if (hits.size > 10_000) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
    },
  };
}
