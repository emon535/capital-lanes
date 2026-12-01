// All settings come from the environment (on the VPS: /etc/capitallanes/api.env, chmod 640).
// Nothing secret has a default.

export interface Config {
  databaseUrl: string;
  host: string;
  port: number;
  /** Bearer token the website's server uses for /v1/bookings and /v1/quotes. */
  serviceToken: string | null;
  /** Bearer token for /v1/admin/* until the dashboard has real user logins. */
  adminToken: string | null;
  worldpay: WorldpayConfig | null;
  /** Shared secret in the Worldpay webhook URL (?token=...). */
  worldpayWebhookToken: string | null;
  logLevel: string;
}

export interface WorldpayConfig {
  /** https://try.access.worldpay.com (test) or https://access.worldpay.com (live). */
  baseUrl: string;
  username: string;
  password: string;
  entity: string;
  /** Where Worldpay sends the customer back to (the website's /book/paid page). */
  returnUrl: string;
}

const env = (k: string) => process.env[k]?.trim() || null;

/** Tokens must be long random strings; refuse obviously weak ones so a typo can't open the API. */
function token(k: string): string | null {
  const v = env(k);
  if (v === null) return null;
  if (v.length < 32) throw new Error(`${k} must be at least 32 characters (use: openssl rand -hex 32)`);
  return v;
}

export function loadConfig(): Config {
  const databaseUrl = env("DATABASE_URL");
  if (!databaseUrl) throw new Error("DATABASE_URL is not set");

  const wpUser = env("WORLDPAY_USERNAME");
  const wpPass = env("WORLDPAY_PASSWORD");
  const wpEntity = env("WORLDPAY_ENTITY");
  const worldpay =
    wpUser && wpPass && wpEntity
      ? {
          baseUrl: env("WORLDPAY_BASE_URL") ?? "https://try.access.worldpay.com",
          username: wpUser,
          password: wpPass,
          entity: wpEntity,
          returnUrl: env("WORLDPAY_RETURN_URL") ?? "https://capitallanes.co.uk/book/paid",
        }
      : null;

  return {
    databaseUrl,
    // Localhost only: in phase 1 only the website (same server) talks to the API.
    host: env("HOST") ?? "127.0.0.1",
    port: Number(env("PORT") ?? 4000),
    serviceToken: token("API_SERVICE_TOKEN"),
    adminToken: token("API_ADMIN_TOKEN"),
    worldpay,
    worldpayWebhookToken: token("WORLDPAY_WEBHOOK_TOKEN"),
    logLevel: env("LOG_LEVEL") ?? "info",
  };
}
