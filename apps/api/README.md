# Capital Lane booking API

Fastify, `/v1`, Postgres 16 via Drizzle (`packages/db`). Listens on `127.0.0.1:4000`; in phase 1
only the website (same server) calls it, so Nginx does not expose it.

## Run locally

```bash
createdb capitallanes && createdb capitallanes_test      # Postgres 16
cp apps/api/.env.example apps/api/.env                     # fill in tokens: openssl rand -hex 32
pnpm db:migrate                                            # tables + car classes
pnpm dev:api                                               # http://127.0.0.1:4000/v1/health
TEST_DATABASE_URL=postgres://.../capitallanes_test pnpm --filter @capitallanes/api test
```

Point the website at it with `API_URL=http://127.0.0.1:4000` and the same `API_SERVICE_TOKEN`
in `apps/web/.env.local`.

## Endpoints

| Method & path | Auth | Purpose |
|---|---|---|
| `GET /v1/health` | none | `{ ok, db }`, 503 if Postgres is down |
| `GET /v1/vehicle-classes` | none | Car classes and capacities |
| `POST /v1/quotes` | service | Journey -> price per class (not stored) |
| `POST /v1/bookings` | service | Create a booking request. `Idempotency-Key` header replays instead of double booking. Errors: 400 `VALIDATION`, 422 `TOO_SOON` / `INVALID_TIME` / `UNPRICEABLE` / `PRICE_CHANGED` |
| `POST /v1/admin/auth/login` | service | `{ email, password, ip?, userAgent? }` -> `{ token, expiresAt, user }`. 401 `INVALID_LOGIN`, 423 `LOCKED`, 429 `RATE_LIMITED` |
| `POST /v1/admin/auth/logout` | admin | Revokes the session |
| `GET /v1/admin/me` | admin | The signed-in user (null for the static admin token) |
| `GET /v1/admin/summary` | admin | Dashboard home: counts + queues (to confirm, unassigned, today, to close, awaiting payment) + recent activity |
| `GET /v1/admin/bookings?status=&from=&to=&q=&payment=&sort=&limit=&offset=` | admin | List / search. `payment=unpaid\|paid`, `sort=pickup\|-pickup\|-created` |
| `GET /v1/admin/bookings/:ref` | admin | Booking + events + payments + `allowedNext` |
| `POST /v1/admin/bookings/:ref/status` | admin | `{ to, note?, rowVersion?, by?, driver? }` along the state machine (409 if not allowed or stale). `to: "assigned"` needs `driverId` (a profile) or `driver: { name, phone?, vehicleReg? }` (one-off). A profile is refused if inactive or a licence expires before the pick-up date (409 `DRIVER_INACTIVE` / `LICENCE_EXPIRED`), or if the driver has another assigned job within 2 h (409 `DRIVER_BUSY`, `details.clashes`; send `allowClash: true` to override) |
| `POST /v1/admin/bookings/:ref/driver` | admin | Swap the driver on an assigned booking: `{ driverId \| driver, allowClash?, note?, rowVersion? }` |
| `GET /v1/admin/drivers[?all=1]` | admin | Drivers (active only unless `all=1`) with next job, upcoming/completed counts, licence warnings |
| `POST /v1/admin/drivers` | admin | Create a driver. 409 `PHONE_TAKEN` |
| `GET /v1/admin/drivers/:id` | admin | Profile + licence status + upcoming and recent jobs |
| `PATCH /v1/admin/drivers/:id` | admin | Edit any field, or `{ active: false }` to deactivate |
| `POST /v1/admin/bookings/:ref/notes` | admin | `{ text, by? }` |
| `POST /v1/admin/bookings/:ref/payment-link` | admin | Worldpay payment page for the final price (stub without credentials) |
| `POST /v1/webhooks/worldpay?token=` | token in URL | Worldpay payment events, stored once by `eventId` |

Auth is `Authorization: Bearer <token>`: `API_SERVICE_TOKEN` (website), a dashboard session token
(`cls_...`, from login), or `API_ADMIN_TOKEN` (scripts; optional). Errors are `{ error: { code, message, details? } }`.

### Dashboard logins

Staff accounts live in `admin_users` (scrypt N=2^15 password hashes); sessions in `admin_sessions`
(only the SHA-256 of the token is stored). Sessions end after 12 h, or 2 h without a request.
5 wrong passwords lock an account for 15 minutes; 10 failures from one IP in 15 minutes block that
IP. With a session the audit trail records `admin:<email>`; `by` is only used with the static token.
There is no sign-up page: accounts are made on the server with `dist/admin-user.mjs`
(see infra/README.md).

## Booking lifecycle (packages/booking/src/state.ts)

`requested -> confirmed -> assigned -> completed | no_show`, and `cancelled` from any open state.
Every change writes a `booking_events` row. Online payment (phase 2) adds `pending_payment`.

## Database changes

Edit `packages/db/src/schema.ts`, then `pnpm db:generate` and commit the new SQL in
`packages/db/drizzle/`. Deploys run pending migrations before switching versions and never roll
them back, so keep each migration compatible with the previous release.

## Tools

- `node dist/migrate.mjs` migrations + reference data (run by deploy.sh)
- `node dist/import.mjs bookings.jsonl` loads bookings the website saved to its JSONL file
  (email-only period, or while the API was down). Re-runnable; skips known references.
