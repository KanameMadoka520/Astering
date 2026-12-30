#!/bin/sh
# Generate a fresh configuration without printing or overwriting secrets.
set -eu
cd "$(dirname "$0")"
umask 077
if [ -e .env ] || [ -L .env ]; then
    echo 'Found an existing .env. Keep its credentials and service secret.' >&2
    exit 1
fi
# The bootstrap SQL contains no secrets. PostgreSQL reads it as its own UID
# even if an administrator extracted the archive with umask 077.
test -f 01-astering.sql && test ! -L 01-astering.sql || exit 1
chmod 644 01-astering.sql
tmp=$(mktemp .env.XXXXXXXX)
trap 'rm -f "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
{
    for name in DB_BOOTSTRAP_PASSWORD APP_DB_PASSWORD SERVICE_SECRET; do
        value=$(openssl rand -hex 32)
        test "${#value}" -eq 64
        printf '%s=%s\n' "$name" "$value"
    done
    cat <<'SETTINGS'
PUBLIC_URL=http://127.0.0.1:13458/
HTTP_PORT=13458
ASTERING_SUPERADMIN_IDS=
ASTERING_USAGE_ADMIN_IDS=
ASTERING_SETTINGS_ADMIN_IDS=
SETTINGS
} >"$tmp"
ln -T "$tmp" .env
echo 'Created .env. Keep it private and back it up with the volumes.'
