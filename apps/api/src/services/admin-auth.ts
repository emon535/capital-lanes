import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { adminSessions, adminUsers, type AdminUserRow, type Db } from "@capitallanes/db";

// Dashboard logins. The website's server calls /v1/admin/auth/login with the service token,
// gets back an opaque session token and keeps it in an httpOnly cookie; every admin request
// then carries `Authorization: Bearer cls_...`. Only the SHA-256 of the token is stored, so a
// database dump can't be replayed as a login.

const scrypt = (pw: string, salt: Buffer, len: number, opts: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) => scryptCb(pw, salt, len, opts, (err, key) => (err ? reject(err) : resolve(key))));

// N=2^15, r=8: ~32 MB and ~50 ms per hash on the VPS. Parameters live in the hash so they can rise later.
const SCRYPT = { N: 32768, r: 8, p: 1 } as const;
const KEY_LEN = 32;
const b64 = (b: Buffer) => b.toString("base64url");

export const MIN_PASSWORD_LENGTH = 12;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEY_LEN, { ...SCRYPT, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${b64(salt)}$${b64(key)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64url");
  const key = await scrypt(password, Buffer.from(salt, "base64url"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: 64 * 1024 * 1024,
  });
  return timingSafeEqual(key, expected);
}

/** A real hash of a random password, so unknown emails take as long as wrong passwords. */
let dummyHash: Promise<string> | null = null;
const dummy = () => (dummyHash ??= hashPassword(randomBytes(16).toString("hex")));

export const SESSION_PREFIX = "cls_";
/** Signed out after this long regardless of activity (a working day). */
export const SESSION_ABSOLUTE_MS = 12 * 3600_000;
/** ...or after this long without a request. */
export const SESSION_IDLE_MS = 2 * 3600_000;
const TOUCH_EVERY_MS = 60_000;

export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_MS = 15 * 60_000;

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export interface AdminPrincipal {
  userId: string;
  email: string;
  name: string;
  role: string;
  /** What goes into booking_events.actor */
  actor: string;
}

const principal = (u: Pick<AdminUserRow, "id" | "email" | "name" | "role">): AdminPrincipal => ({
  userId: u.id,
  email: u.email,
  name: u.name,
  role: u.role,
  actor: `admin:${u.email}`,
});

export type LoginResult =
  | { ok: true; token: string; expiresAt: Date; user: AdminPrincipal }
  | { ok: false; code: "INVALID" | "LOCKED"; retryAfterSeconds?: number };

export async function login(
  db: Db,
  input: { email: string; password: string; ip?: string; userAgent?: string },
  now = new Date(),
): Promise<LoginResult> {
  const email = input.email.trim().toLowerCase();
  const user = await db.query.adminUsers.findFirst({ where: eq(adminUsers.email, email) });

  if (!user || !user.active) {
    await verifyPassword(input.password, await dummy());
    return { ok: false, code: "INVALID" };
  }
  if (user.lockedUntil && user.lockedUntil > now) {
    // Don't even check the password while locked, so guessing gains nothing.
    return { ok: false, code: "LOCKED", retryAfterSeconds: Math.ceil((user.lockedUntil.getTime() - now.getTime()) / 1000) };
  }

  if (!(await verifyPassword(input.password, user.passwordHash))) {
    const failed = user.failedLogins + 1;
    const lock = failed >= MAX_FAILED_LOGINS;
    await db
      .update(adminUsers)
      .set({ failedLogins: lock ? 0 : failed, lockedUntil: lock ? new Date(now.getTime() + LOCKOUT_MS) : user.lockedUntil })
      .where(eq(adminUsers.id, user.id));
    return lock ? { ok: false, code: "LOCKED", retryAfterSeconds: LOCKOUT_MS / 1000 } : { ok: false, code: "INVALID" };
  }

  const token = SESSION_PREFIX + randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + SESSION_ABSOLUTE_MS);
  await db.transaction(async (tx) => {
    await tx.update(adminUsers).set({ failedLogins: 0, lockedUntil: null, lastLoginAt: now }).where(eq(adminUsers.id, user.id));
    await tx.insert(adminSessions).values({
      tokenHash: tokenHash(token),
      userId: user.id,
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
      ip: input.ip?.slice(0, 64) ?? null,
      userAgent: input.userAgent?.slice(0, 300) ?? null,
    });
    // Housekeeping: drop sessions that ended more than a week ago.
    await tx.delete(adminSessions).where(lt(adminSessions.expiresAt, new Date(now.getTime() - 7 * 86400_000)));
  });
  return { ok: true, token, expiresAt, user: principal(user) };
}

/** The signed-in user for a session token, or null if it is unknown, revoked, expired or idle. */
export async function resolveSession(db: Db, token: string, now = new Date()): Promise<AdminPrincipal | null> {
  if (!token.startsWith(SESSION_PREFIX)) return null;
  const h = tokenHash(token);
  const [row] = await db
    .select({ user: adminUsers, lastSeenAt: adminSessions.lastSeenAt })
    .from(adminSessions)
    .innerJoin(adminUsers, eq(adminUsers.id, adminSessions.userId))
    .where(
      and(
        eq(adminSessions.tokenHash, h),
        isNull(adminSessions.revokedAt),
        gt(adminSessions.expiresAt, now),
        gt(adminSessions.lastSeenAt, new Date(now.getTime() - SESSION_IDLE_MS)),
        eq(adminUsers.active, true),
      ),
    );
  if (!row) return null;
  if (now.getTime() - row.lastSeenAt.getTime() > TOUCH_EVERY_MS) {
    await db.update(adminSessions).set({ lastSeenAt: now }).where(eq(adminSessions.tokenHash, h));
  }
  return principal(row.user);
}

export async function logout(db: Db, token: string, now = new Date()) {
  await db.update(adminSessions).set({ revokedAt: now }).where(eq(adminSessions.tokenHash, tokenHash(token)));
}

// ---- user management (CLI) ------------------------------------------------------------------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function createAdminUser(db: Db, u: { email: string; name: string; password: string; role?: "owner" | "staff" }) {
  if (!EMAIL_RE.test(u.email.trim())) throw new Error(`"${u.email}" is not an email address`);
  if (u.name.trim().length < 2) throw new Error("Give a name (at least 2 characters)");
  if (u.password.length < MIN_PASSWORD_LENGTH) throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  const [row] = await db
    .insert(adminUsers)
    .values({ email: u.email.trim().toLowerCase(), name: u.name.trim(), passwordHash: await hashPassword(u.password), role: u.role ?? "staff" })
    .returning();
  return row!;
}

/** New password; signs the user out everywhere and clears any lockout. */
export async function setAdminPassword(db: Db, email: string, password: string) {
  if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  const hash = await hashPassword(password);
  return db.transaction(async (tx) => {
    const [u] = await tx
      .update(adminUsers)
      .set({ passwordHash: hash, failedLogins: 0, lockedUntil: null })
      .where(eq(adminUsers.email, email.toLowerCase()))
      .returning({ id: adminUsers.id });
    if (!u) return false;
    await tx.update(adminSessions).set({ revokedAt: new Date() }).where(and(eq(adminSessions.userId, u.id), isNull(adminSessions.revokedAt)));
    return true;
  });
}

export async function setAdminActive(db: Db, email: string, active: boolean) {
  return db.transaction(async (tx) => {
    const [u] = await tx.update(adminUsers).set({ active }).where(eq(adminUsers.email, email.toLowerCase())).returning({ id: adminUsers.id });
    if (!u) return false;
    if (!active) await tx.update(adminSessions).set({ revokedAt: new Date() }).where(and(eq(adminSessions.userId, u.id), isNull(adminSessions.revokedAt)));
    return true;
  });
}

export async function listAdminUsers(db: Db, now = new Date()) {
  return db
    .select({
      email: adminUsers.email,
      name: adminUsers.name,
      role: adminUsers.role,
      active: adminUsers.active,
      lastLoginAt: adminUsers.lastLoginAt,
      openSessions: sql<number>`(select count(*)::int from ${adminSessions} s where s.user_id = "admin_users"."id" and s.revoked_at is null and s.expires_at > ${now.toISOString()}::timestamptz)`,
    })
    .from(adminUsers)
    .orderBy(adminUsers.email);
}

/** Removes a login and its sessions. Booking history keeps the email as plain text. */
export async function deleteAdminUser(db: Db, email: string) {
  const rows = await db.delete(adminUsers).where(eq(adminUsers.email, email.trim().toLowerCase())).returning({ id: adminUsers.id });
  return rows.length > 0;
}
