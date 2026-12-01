import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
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
