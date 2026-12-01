#!/usr/bin/env bash
# Installed on the server as /var/www/capitallanes/deploy.sh (by server-setup.sh and
# setup-database.sh). GitHub Actions calls it after uploading a release tarball:
#   unpack -> run database migrations -> switch `current` -> restart web (+ api) -> health check
#   -> roll back the code if the new version does not answer. Keeps the last 5 releases.
#
# Migrations are never rolled back automatically, so every migration must be backward
# compatible with the previous release (add columns/tables; drop things a release later).
set -euo pipefail
RELEASE="$1"
APP_DIR=/var/www/capitallanes
API_ENV=/etc/capitallanes/api.env
TGZ="/tmp/site-$RELEASE.tgz"
DEST="$APP_DIR/releases/$RELEASE"

mkdir -p "$DEST"
tar -xzf "$TGZ" -C "$DEST"
rm -f "$TGZ"

# The API (and its database) are optional until setup-database.sh has been run.
HAS_API=0
if [ -f "$DEST/apps/api/dist/server.mjs" ] && [ -f "$API_ENV" ] && systemctl cat capitallanes-api >/dev/null 2>&1; then
  HAS_API=1
  echo "Migrating database"
  if ! node --env-file="$API_ENV" "$DEST/apps/api/dist/migrate.mjs"; then
    echo "Migration failed; the live site was not changed." >&2
    rm -rf "$DEST"
    exit 1
  fi
fi

PREVIOUS="$(readlink -f "$APP_DIR/current" || true)"
ln -sfn "$DEST" "$APP_DIR/current.new" && mv -Tf "$APP_DIR/current.new" "$APP_DIR/current"

restart() {
  sudo /usr/bin/systemctl restart capitallanes-web
  if [ "$HAS_API" = 1 ]; then sudo /usr/bin/systemctl restart capitallanes-api; fi
}

healthy() {
  curl -fsS -o /dev/null http://127.0.0.1:3000/ || return 1
  if [ "$HAS_API" = 1 ]; then curl -fsS -o /dev/null http://127.0.0.1:4000/v1/health || return 1; fi
}

restart
for i in $(seq 1 30); do
  if healthy; then
    echo "Live: $RELEASE (api: $([ "$HAS_API" = 1 ] && echo yes || echo not set up))"
    ls -1dt "$APP_DIR"/releases/* | tail -n +6 | xargs -r rm -rf
    exit 0
  fi
  sleep 1
done

echo "New version did not start; rolling back." >&2
if [ -n "$PREVIOUS" ] && [ -d "$PREVIOUS" ]; then
  ln -sfn "$PREVIOUS" "$APP_DIR/current.new" && mv -Tf "$APP_DIR/current.new" "$APP_DIR/current"
  restart || true
fi
exit 1
