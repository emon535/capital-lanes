# Deploying capitallanes.co.uk

```
git push (main) ──► GitHub Actions: wording check, tests, type check, build
                    └─► copies the built site to the VPS over SSH
                         └─► deploy.sh unpacks it, restarts the service,
                             checks it answers, rolls back if not
VPS (Ubuntu 24.04): Nginx (HTTPS, Let's Encrypt) ──► Node 22 on 127.0.0.1:3000 (systemd)
```

Nothing is built on the server. Each release lives in `/var/www/capitallanes/releases/<time>-<commit>`,
`current` points at the live one, and the last 5 are kept.

## Where the secrets live

| Secret | Where | Never in |
|---|---|---|
| Google Maps key, Anthropic key | `/etc/capitallanes/web.env` on the server (root + site only) | git, GitHub |
| Deploy SSH private key | GitHub repo secret `DEPLOY_SSH_KEY` | git |
| Server IP | GitHub repo secret `DEPLOY_HOST` | |

Local development keeps using `apps/web/.env.local`, which is gitignored.

## First-time server setup

1. As root on the server: `bash infra/server-setup.sh "<deploy public key>"`
2. Put the keys in `/etc/capitallanes/web.env`.
3. Add `DEPLOY_HOST` and `DEPLOY_SSH_KEY` to the GitHub repo secrets, then push to `main`
   (or run the workflow from the Actions tab).
4. DNS at Namecheap: A records `@` and `www` → server IP.
5. Once DNS works: `certbot --nginx -d capitallanes.co.uk -d www.capitallanes.co.uk --redirect`
   (renews by itself).

## Everyday

- Deploy: push to `main`. Watch it under the repo's **Actions** tab.
- Logs: `journalctl -u capitallanes-web -f`
- Restart: `systemctl restart capitallanes-web`
- Change a key: edit `/etc/capitallanes/web.env`, then restart.
- Roll back by hand: `ln -sfn /var/www/capitallanes/releases/<older> /var/www/capitallanes/current && systemctl restart capitallanes-web`

## Booking database and API

The booking API (`apps/api`, Fastify on `127.0.0.1:4000`) stores bookings in PostgreSQL 16 on the
same server. It ships in the same release tarball as the website.

One-time, as root (from a checkout of this repo on the server):

```bash
git clone https://github.com/emon535/capital-lanes.git /root/capital-lanes
bash /root/capital-lanes/infra/setup-database.sh
```

That installs Postgres (localhost only, tuned for 2 GB), creates the database with a random
password, writes `/etc/capitallanes/api.env` (database URL, API tokens, empty Worldpay settings, and the Google Maps key copied from `web.env`, which the API needs to price bookings),
adds `API_URL` + `API_SERVICE_TOKEN` to `web.env`, installs `capitallanes-api.service`, the new
`deploy.sh` (migrations, then restart web + api) and a nightly `pg_dump` to
`/var/backups/capitallanes` (14 days). The next deploy migrates the database and starts the API.

| Secret | Where |
|---|---|
| Database password, API tokens, Worldpay keys | `/etc/capitallanes/api.env` (root + site only) |
| `API_URL`, `API_SERVICE_TOKEN` for the website | `/etc/capitallanes/web.env` |

Until `setup-database.sh` has run, deploys work as before and the website keeps its email-only
booking flow. If the API is down, the website falls back to it too, saving a JSONL copy
(`BOOKINGS_FILE`); load those later with
`node --env-file=/etc/capitallanes/api.env /var/www/capitallanes/current/apps/api/dist/import.mjs <file>`.

Everyday:

- API logs: `journalctl -u capitallanes-api -f`
- Database shell: `sudo -u postgres psql capitallanes`
- Backups: `ls /var/backups/capitallanes`; restore with `pg_restore -d capitallanes --clean <file>`
- Admin API: `curl -H "Authorization: Bearer $API_ADMIN_TOKEN" http://127.0.0.1:4000/v1/admin/bookings`

### Admin dashboard (https://capitallanes.co.uk/admin)

The dashboard is part of the website and talks to the API from the server, so nothing new is
exposed: the API stays on 127.0.0.1. It needs `API_URL` + `API_SERVICE_TOKEN` in web.env (written by
`setup-database.sh`). Make a login for each person, as root:

```
cd /var/www/capitallanes/current/apps/api
node --env-file=/etc/capitallanes/api.env dist/admin-user.mjs create you@example.com "Your Name" --owner
```

It prints a generated password once (or pipe your own in with `--stdin`). Other commands:
`password <email>` (new password, signs them out everywhere), `disable <email>`, `enable <email>`, `delete <email>`,
`list`. Failed sign-ins are logged by the API (`journalctl -u capitallanes-api | grep "login failed"`).
