#!/usr/bin/env bash
# One-time: adds PostgreSQL 16 and the booking API to a server already set up with server-setup.sh.
# Run as root from a checkout of the repo (needs deploy.sh beside it):
#   git clone https://github.com/emon535/capital-lanes.git /root/capital-lanes   # or scp infra/
#   bash /root/capital-lanes/infra/setup-database.sh
# Safe to run again: it never replaces an existing password, token or database.
#
# What it does:
#   - installs PostgreSQL 16 (localhost only) tuned for the 2 GB server
#   - creates database + role "capitallanes" with a random password
#   - writes /etc/capitallanes/api.env (DATABASE_URL + random API tokens)
#   - adds API_URL + API_SERVICE_TOKEN to web.env, so the website saves bookings in the database
#   - installs the capitallanes-api systemd service (127.0.0.1:4000, not exposed by Nginx)
#   - installs the new deploy.sh (runs migrations, restarts web + api)
#   - nightly pg_dump to /var/backups/capitallanes (14 days kept)
set -euo pipefail

APP_DIR=/var/www/capitallanes
ENV_DIR=/etc/capitallanes
DB=capitallanes
HERE="$(cd "$(dirname "$0")" && pwd)"

[ "$(id -u)" -eq 0 ] || { echo "Run this as root." >&2; exit 1; }
[ -f "$HERE/deploy.sh" ] || { echo "deploy.sh not found next to this script." >&2; exit 1; }
[ -d "$ENV_DIR" ] || { echo "Run server-setup.sh first." >&2; exit 1; }
export DEBIAN_FRONTEND=noninteractive

echo "==> PostgreSQL 16"
apt-get update -y
apt-get install -y postgresql-16 postgresql-client-16
PGCONF=/etc/postgresql/16/main
cat > "$PGCONF/conf.d/capitallanes.conf" <<'CONF'
# Capital Lane: small VPS (2 GB RAM shared with Nginx, Next.js and the API).
listen_addresses = 'localhost'
max_connections = 30
shared_buffers = 256MB
effective_cache_size = 768MB
work_mem = 4MB
maintenance_work_mem = 64MB
wal_compression = on
log_min_duration_statement = 500ms
timezone = 'UTC'
CONF
systemctl enable postgresql
systemctl restart postgresql

echo "==> Database and role"
if [ ! -f "$ENV_DIR/api.env" ]; then
  DB_PASS="$(openssl rand -hex 24)"
  if sudo -u postgres psql -tAc "select 1 from pg_roles where rolname='$DB'" | grep -q 1; then
    sudo -u postgres psql -qc "alter role $DB with login password '$DB_PASS'"
  else
    sudo -u postgres psql -qc "create role $DB with login password '$DB_PASS'"
  fi
  sudo -u postgres psql -tAc "select 1 from pg_database where datname='$DB'" | grep -q 1 ||
    sudo -u postgres createdb -O "$DB" "$DB"

  cat > "$ENV_DIR/api.env" <<ENV
# Secrets for the booking API. Only root and the site can read this file.
# After editing: systemctl restart capitallanes-api
DATABASE_URL=postgres://$DB:$DB_PASS@127.0.0.1:5432/$DB
# The website's key for the API (also in web.env as API_SERVICE_TOKEN).
API_SERVICE_TOKEN=$(openssl rand -hex 32)
# Key for scripts calling /v1/admin/* directly (people use dashboard logins). Keep it in a password manager.
API_ADMIN_TOKEN=$(openssl rand -hex 32)
# Worldpay (Access, Hosted Payment Pages). Empty = payment links are recorded but not created.
WORLDPAY_BASE_URL=https://try.access.worldpay.com
WORLDPAY_USERNAME=
WORLDPAY_PASSWORD=
WORLDPAY_ENTITY=
WORLDPAY_RETURN_URL=https://capitallanes.co.uk/book/paid
WORLDPAY_WEBHOOK_TOKEN=
ENV
fi
chown root:deploy "$ENV_DIR/api.env"
chmod 640 "$ENV_DIR/api.env"

# The API re-prices every booking itself, so it needs the same Google key as the website.
# Copy it across (never printed) when api.env has none yet. Safe to re-run.
MAPS_KEY="$(grep '^GOOGLE_MAPS_API_KEY=' "$ENV_DIR/web.env" 2>/dev/null | cut -d= -f2- || true)"
if [ -n "$MAPS_KEY" ] && ! grep -q '^GOOGLE_MAPS_API_KEY=.' "$ENV_DIR/api.env"; then
  sed -i '/^GOOGLE_MAPS_API_KEY=/d' "$ENV_DIR/api.env"
  printf '# Google Places + Routes (same key as web.env), used to price bookings.\nGOOGLE_MAPS_API_KEY=%s\n' "$MAPS_KEY" >> "$ENV_DIR/api.env"
  echo "    copied GOOGLE_MAPS_API_KEY from web.env"
elif ! grep -q '^GOOGLE_MAPS_API_KEY=.' "$ENV_DIR/api.env"; then
  echo "    WARNING: no GOOGLE_MAPS_API_KEY in web.env or api.env; online bookings will be refused as unpriceable"
fi

echo "==> Point the website at the API"
SERVICE_TOKEN="$(grep '^API_SERVICE_TOKEN=' "$ENV_DIR/api.env" | cut -d= -f2-)"
grep -q '^API_URL=' "$ENV_DIR/web.env" || printf '\n# Booking API (setup-database.sh)\nAPI_URL=http://127.0.0.1:4000\n' >> "$ENV_DIR/web.env"
if grep -q '^API_SERVICE_TOKEN=' "$ENV_DIR/web.env"; then
  sed -i "s|^API_SERVICE_TOKEN=.*|API_SERVICE_TOKEN=$SERVICE_TOKEN|" "$ENV_DIR/web.env"
else
  echo "API_SERVICE_TOKEN=$SERVICE_TOKEN" >> "$ENV_DIR/web.env"
fi

echo "==> API service"
cat > /etc/systemd/system/capitallanes-api.service <<UNIT
[Unit]
Description=Capital Lane booking API (Fastify)
After=network.target postgresql.service
Wants=postgresql.service

[Service]
Type=simple
User=deploy
Group=deploy
WorkingDirectory=$APP_DIR/current/apps/api
ExecStart=/usr/bin/node --enable-source-maps --max-old-space-size=256 dist/server.mjs
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=4000
EnvironmentFile=$ENV_DIR/api.env
Restart=always
RestartSec=3
MemoryMax=320M
NoNewPrivileges=true
ProtectSystem=full
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable capitallanes-api
# Starts on the next deploy (the current release may not contain the API yet).

cat > /etc/sudoers.d/capitallanes <<'SUDO'
deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart capitallanes-web, /usr/bin/systemctl is-active capitallanes-web, /usr/bin/systemctl restart capitallanes-api, /usr/bin/systemctl is-active capitallanes-api
SUDO
chmod 440 /etc/sudoers.d/capitallanes
visudo -cf /etc/sudoers.d/capitallanes

echo "==> deploy.sh"
install -m 755 -o deploy -g deploy "$HERE/deploy.sh" "$APP_DIR/deploy.sh"

echo "==> Nightly backup"
install -d -m 700 -o postgres -g postgres /var/backups/capitallanes
cat > /usr/local/bin/capitallanes-backup <<'SH'
#!/usr/bin/env bash
# Nightly logical backup. Copy these off the server too (phase 2: encrypted upload to B2/S3).
set -euo pipefail
OUT=/var/backups/capitallanes/capitallanes-$(date -u +%Y%m%d-%H%M%S).dump
pg_dump -Fc -d capitallanes -f "$OUT"
find /var/backups/capitallanes -name 'capitallanes-*.dump' -mtime +14 -delete
SH
chmod 755 /usr/local/bin/capitallanes-backup
cat > /etc/systemd/system/capitallanes-backup.service <<'UNIT'
[Unit]
Description=Capital Lane database backup
[Service]
Type=oneshot
User=postgres
ExecStart=/usr/local/bin/capitallanes-backup
UNIT
cat > /etc/systemd/system/capitallanes-backup.timer <<'UNIT'
[Unit]
Description=Nightly Capital Lane database backup
[Timer]
OnCalendar=*-*-* 03:15:00 UTC
Persistent=true
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now capitallanes-backup.timer

echo
echo "Done. Next:"
echo "  1. Merge the booking-platform PR (or re-run the deploy workflow). The deploy migrates the"
echo "     database and starts capitallanes-api; check: curl -s http://127.0.0.1:4000/v1/health"
echo "  2. systemctl restart capitallanes-web is done by the deploy; bookings then go to the database."
echo "  3. Admin token for /v1/admin/*: grep API_ADMIN_TOKEN $ENV_DIR/api.env"
echo "  4. Dashboard login (after the deploy): cd /var/www/capitallanes/current/apps/api &&"
echo "     node --env-file=$ENV_DIR/api.env dist/admin-user.mjs create you@example.com \"Your Name\" --owner"
echo "     then sign in at https://capitallanes.co.uk/admin"
