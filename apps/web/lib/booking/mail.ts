import "server-only";

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

// Transactional email. Production sends through Resend's HTTP API (no SDK needed).
// In development, with no RESEND_API_KEY, emails are written to apps/web/.data/outbox/
// as .html files so the whole flow can be tried locally without sending anything.

export interface Email {
  to: string[];
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  /** Stops a retried request sending the same email twice (Resend keeps it 24 h). */
  idempotencyKey?: string;
}

export type SendResult = { ok: true; id: string } | { ok: false; error: string };

const RESEND_URL = "https://api.resend.com/emails";
const TIMEOUT_MS = 8000;

const env = (k: string) => process.env[k]?.trim() || undefined;
const list = (v?: string) =>
  (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

function resendKey() {
  const k = env("RESEND_API_KEY");
  return k && k.startsWith("re_") ? k : undefined;
}

const devOutbox = () => !resendKey() && process.env.NODE_ENV !== "production";

export const mailConfig = () => ({
  from: env("BOOKING_EMAIL_FROM") ?? "Capital Lane <bookings@capitallanes.co.uk>",
  /** Business inbox(es) that receive every booking. */
  businessTo: list(env("BOOKING_EMAIL_TO")),
  /** Where customer replies go. Defaults to the first business inbox. */
  replyTo: env("BOOKING_EMAIL_REPLY_TO") ?? list(env("BOOKING_EMAIL_TO"))[0],
  transport: resendKey() ? ("resend" as const) : devOutbox() ? ("outbox" as const) : null,
});

/** Online booking is on when emails can go out and someone will receive them. */
export function bookingEnabled() {
  const c = mailConfig();
  return c.transport === "outbox" || (c.transport === "resend" && c.businessTo.length > 0);
}

export async function sendEmail(email: Email): Promise<SendResult> {
  const c = mailConfig();
  if (c.transport === "outbox") return writeOutbox(c.from, email);
  const key = resendKey();
  if (!key) return { ok: false, error: "email not configured" };
  try {
    const res = await fetch(RESEND_URL, {
      method: "POST",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        ...(email.idempotencyKey ? { "Idempotency-Key": email.idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from: c.from,
        to: email.to,
        subject: email.subject,
        html: email.html,
        text: email.text,
        ...(email.replyTo ? { reply_to: email.replyTo } : {}),
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!res.ok || !body.id) {
      const error = `resend ${res.status}: ${body.message ?? "no id"}`;
      console.error(`[mail] ${error}`);
      return { ok: false, error };
    }
    return { ok: true, id: body.id };
  } catch (err) {
    console.error("[mail] send failed", err);
    return { ok: false, error: "network" };
  }
}

async function writeOutbox(from: string, email: Email): Promise<SendResult> {
  const dir = path.join(process.cwd(), ".data", "outbox");
  await mkdir(dir, { recursive: true });
  const name = `${(email.idempotencyKey ?? String(Date.now())).replace(/[^\w-]/g, "_")}.html`;
  const header = `<!-- From: ${from}\n     To: ${email.to.join(", ")}\n     Reply-To: ${email.replyTo ?? ""}\n     Subject: ${email.subject} -->\n`;
  await writeFile(path.join(dir, name), header + email.html, "utf8");
  console.log(`[mail] dev outbox: "${email.subject}" to ${email.to.join(", ")} -> .data/outbox/${name}`);
  return { ok: true, id: `outbox:${name}` };
}
