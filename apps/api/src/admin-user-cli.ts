import { randomBytes } from "node:crypto";
import { createDb } from "@capitallanes/db";
import { createAdminUser, deleteAdminUser, listAdminUsers, MIN_PASSWORD_LENGTH, setAdminActive, setAdminPassword } from "./services/admin-auth";

// Dashboard accounts are managed on the server only (no sign-up page):
//
//   node --env-file=/etc/capitallanes/api.env dist/admin-user.mjs create you@example.com "Your Name" [--owner]
//   node --env-file=... dist/admin-user.mjs password you@example.com     # new password, signs out everywhere
//   node --env-file=... dist/admin-user.mjs disable  you@example.com     # (or enable)
//   node --env-file=... dist/admin-user.mjs delete   you@example.com     # removes the login (history keeps the email)
//   node --env-file=... dist/admin-user.mjs list
//
// A new password is generated and printed once. To choose your own, pipe it in:
//   printf '%s' 'my long passphrase' | node ... dist/admin-user.mjs password you@example.com --stdin

const usage = () => {
  console.error("usage: admin-user create <email> <name> [--owner] [--stdin] | password <email> [--stdin] | disable <email> | enable <email> | delete <email> | list");
  process.exit(2);
};

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const [cmd, email, name] = args.filter((a) => !a.startsWith("--"));

async function readPassword(): Promise<{ password: string; generated: boolean }> {
  if (!flags.has("--stdin")) return { password: randomBytes(18).toString("base64url"), generated: true };
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  const password = Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
  if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  return { password, generated: false };
}

const { db, close } = createDb(url, { max: 1, appName: "capitallanes-admin-cli" });
try {
  if (cmd === "create" && email && name) {
    const { password, generated } = await readPassword();
    const u = await createAdminUser(db, { email, name, password, role: flags.has("--owner") ? "owner" : "staff" });
    console.log(`Created ${u.role} ${u.email}.`);
    if (generated) console.log(`Password (shown once): ${password}`);
  } else if (cmd === "password" && email) {
    const { password, generated } = await readPassword();
    if (!(await setAdminPassword(db, email, password))) throw new Error(`No user ${email}`);
    console.log(`Password changed for ${email}; their sessions were signed out.`);
    if (generated) console.log(`Password (shown once): ${password}`);
  } else if (cmd === "delete" && email) {
    if (!(await deleteAdminUser(db, email))) throw new Error(`No user ${email}`);
    console.log(`${email} deleted (and signed out).`);
  } else if ((cmd === "disable" || cmd === "enable") && email) {
    if (!(await setAdminActive(db, email, cmd === "enable"))) throw new Error(`No user ${email}`);
    console.log(`${email} ${cmd}d.`);
  } else if (cmd === "list") {
    console.table(await listAdminUsers(db));
  } else usage();
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await close();
}
