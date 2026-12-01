import type { FastifyReply } from "fastify";
import type { z } from "zod";

// Every error body is { error: { code, message, details? } } (docs/system-design.md §6).

export function sendError(reply: FastifyReply, status: number, code: string, message: string, details?: unknown) {
  return reply.code(status).send({ error: { code, message, ...(details === undefined ? {} : { details }) } });
}

export function sendValidation(reply: FastifyReply, err: z.ZodError) {
  return sendError(
    reply,
    400,
    "VALIDATION",
    "Request body is invalid",
    err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
  );
}
