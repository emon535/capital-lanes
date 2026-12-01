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
| `GET /v1/admin/bookings?status=&from=&to=&q=&limit=&offset=` | admin | List / search |
| `GET /v1/admin/bookings/:ref` | admin | Booking + events + payments + `allowedNext` |
| `POST /v1/admin/bookings/:ref/status` | admin | `{ to, note?, rowVersion?, by? }` along the state machine (409 if not allowed or stale) |
| `POST /v1/admin/bookings/:ref/notes` | admin | `{ text, by? }` |
| `POST /v1/admin/bookings/:ref/payment-link` | admin | Worldpay payment page for the final price (stub without credentials) |
| `POST /v1/webhooks/worldpay?token=` | token in URL | Worldpay payment events, stored once by `eventId` |

Auth is `Authorization: Bearer <token>`: `API_SERVICE_TOKEN` (website) or `API_ADMIN_TOKEN` (staff,
until the dashboard has logins). Errors are `{ error: { code, message, details? } }`.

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
