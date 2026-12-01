import "server-only";

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import nodemailer, { type Transporter } from "nodemailer";
import { apiEnabled } from "./api";

// Transactional email, in this order of preference:
//  1. SMTP (SMTP_HOST set): our own mailbox, e.g. bookings@capitallanes.co.uk on
//     Namecheap Private Email, Zoho Mail or Google Workspace. Sent copies land in its Sent folder.
//  2. Resend's HTTP API (RESEND_API_KEY set).
//  3. Development only: emails are written to apps/web/.data/outbox/ as .html files,
//     so the whole flow can be tried locally without sending anything.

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

function smtpSettings() {
  const host = env("SMTP_HOST");
  if (!host) return null;
  const port = Number(env("SMTP_PORT") ?? 465);
  return {
    host,
    port,
    // 465 = TLS from the start; 587 = STARTTLS, which we then insist on.
    secure: port === 465,
    // SMTP_REQUIRE_TLS=false only for a local test server, never in production.
    requireTLS: port !== 465 && env("SMTP_REQUIRE_TLS") !== "false",
    auth: env("SMTP_USER") ? { user: env("SMTP_USER")!, pass: env("SMTP_PASS") ?? "" } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  };
}

let smtp: Transporter | null = null;
function smtpTransport() {
  const settings = smtpSettings();
  if (!settings) return null;
  smtp ??= nodemailer.createTransport(settings);
  return smtp;
}

function transport() {
  if (smtpSettings()) return "smtp" as const;
  if (resendKey()) return "resend" as const;
  return process.env.NODE_ENV !== "production" ? ("outbox" as const) : null;
}

export const mailConfig = () => ({
  // With SMTP this must be the mailbox you log in as (or an alias of it).
  from: env("BOOKING_EMAIL_FROM") ?? "Capital Lane <bookings@capitallanes.co.uk>",
  /** Business inbox(es) that receive every booking. */
  businessTo: list(env("BOOKING_EMAIL_TO")),
  /** Where customer replies go. Defaults to the first business inbox. */
  replyTo: env("BOOKING_EMAIL_REPLY_TO") ?? list(env("BOOKING_EMAIL_TO"))[0],
  transport: transport(),
});

/** Online booking is on when emails can go out and someone will receive them. */
/**
 * Online booking is open when bookings have somewhere safe to go: the database (API configured;
 * staff see them in /admin even if email isn't set up) or an email sender + business inbox.
 */
export function bookingEnabled() {
  if (apiEnabled()) return true;
  const c = mailConfig();
  return c.transport === "outbox" || (c.transport !== null && c.businessTo.length > 0);
}

export async function sendEmail(email: Email): Promise<SendResult> {
  const c = mailConfig();
  if (c.transport === "outbox") return writeOutbox(c.from, email);
  if (c.transport === "smtp") return sendSmtp(c.from, email);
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

async function sendSmtp(from: string, email: Email): Promise<SendResult> {
  const t = smtpTransport();
  if (!t) return { ok: false, error: "smtp not configured" };
  try {
    const info = await t.sendMail({
      from,
      to: email.to,
      replyTo: email.replyTo,
      subject: email.subject,
      html: email.html,
      text: email.text,
      // Stable Message-ID per booking + recipient, so a retry threads with the first.
      ...(email.idempotencyKey ? { messageId: `<${email.idempotencyKey}@capitallanes.co.uk>` } : {}),
    });
    return { ok: true, id: info.messageId };
  } catch (err) {
    console.error("[mail] smtp send failed", err instanceof Error ? err.message : err);
    return { ok: false, error: "smtp" };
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
