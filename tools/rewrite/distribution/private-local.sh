#!/usr/bin/env bash
# Private operator kit, Linux x86-64. The kit supplies the three build identifiers.
set -euo pipefail
umask 077

fail() { printf '%s\n' "$*" >&2; exit 1; }
usage() {
  fail "Usage: bash start-local.sh verify | init PORT DB ROLE PASSWORD_FILE | open STATE"
}

[[ $# -ge 4 ]] || usage
archive=$1
revision=$2
digest=$3
mode=$4
shift 4
here=$(cd -- "$(dirname -- "$0")" && pwd -P)
[[ "$archive" = /* && -f "$archive" ]] || fail 'Expected an absolute archive path.'
case "$mode" in
  verify) [[ $# == 0 ]] || usage ;;
  init) [[ $# == 4 ]] || usage ;;
  open) [[ $# == 1 ]] || usage ;;
  *) usage ;;
esac
python3 -IB "$here/package.py" "$archive" --commit "$revision" --sha256 "$digest"
if [[ $mode == verify ]]; then exit 0; fi

[[ $EUID -ne 0 ]] || fail 'Run as an ordinary Linux user.'
[[ -t 0 && -t 1 ]] || fail 'Use an interactive terminal.'
[[ -d $HOME && $HOME == /* ]] || fail 'Expected a private home directory.'
if [[ $mode == init ]]; then
  port=$1 db=$2 role=$3 password_file=$4
else
  state=$1
  [[ $state == /* && -d $state && -O $state && ! -L $state ]] || fail 'Select your own absolute STATE directory.'
  [[ -f $state/instance && -s $state/service-secret && -d $state/files ]] || fail 'Missing private state.'
  mapfile -d '' -t conf < "$state/instance"
  [[ ${#conf[@]} == 5 ]] || fail 'Incomplete private state.'
  [[ ${conf[0]} == "$digest" ]] || fail 'Wrong release. Reopen this STATE with its original kit. Do not initialize the existing database.'
  port=${conf[1]} db=${conf[2]} role=${conf[3]} password_file=${conf[4]}
fi
[[ "$port" =~ ^[1-9][0-9]{0,4}$ && $port -le 65535 ]] || fail 'Invalid local PostgreSQL port.'
[[ -n $db && -n $role && $password_file == /* && -f $password_file && -r $password_file ]] ||
  fail 'Expected a local database, role and readable absolute password file.'

if [[ $mode == init ]]; then
  state=$(mktemp -d "$HOME/astering-lab.XXXXXXXX")
  # Discard only the brand new, unconnected copy on a failed preflight.
  # Keep the state even on error once a database migration may have begun.
  discard_unconnected_copy() {
    if [[ -d $state && -O $state && ! -L $state && ! -e $state/instance ]]; then
      rm -rf -- "${state:?}"
    fi
  }
  trap discard_unconnected_copy EXIT
  printf 'STATE=%s\n' "$state"
  mkdir "$state/runtime" "$state/files"
  tar --no-same-owner -xzf "$archive" -C "$state/runtime"
  openssl rand -hex 32 > "$state/service-secret"
fi
cd -- "$state"
exec 9< .
flock -n 9 || fail 'This private instance is already in use.'
# Check the installed files as well as the original archive. Ownership and
# permissions can legitimately differ from the archive after rootless unpacking.
tar -xOzf "$archive" RECORD.json | cmp - runtime/RECORD.json
python3 -IB - <<'PY'
import hashlib
import json
import socket
from pathlib import Path

root = Path("runtime")
expected = json.loads((root / "RECORD.json").read_bytes())["files"]
if root.is_symlink() or any(p.is_symlink() for p in root.rglob("*")):
    raise SystemExit("Unexpected link under runtime")
installed = {str(p.relative_to(root)) for p in root.rglob("*") if not p.is_dir()}
if installed != set(expected) | {"RECORD.json"}:
    raise SystemExit("Installed file list differs from package")
for name, details in expected.items():
    path = root / name
    if not path.is_file() or path.stat().st_size != details["size"]:
        raise SystemExit("Unexpected installed file size")
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != details["sha256"]:
            raise SystemExit("Installed file differs from package")

# Fail before touching PostgreSQL if another local service owns this port.
# This is a preflight only. The actual listener must still succeed at startup.
with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        listener.bind(("127.0.0.1", 13458))
        listener.listen(1)
    except OSError as error:
        raise SystemExit(f"Cannot use local web port 13458 ({error.strerror}). No database changes were made.")
PY
app=(
  env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME="$state"
  ASTERING_SERVICE_ROOTPATH="$state" ASTERING_FILES_BASEPATH="$state/files" ASTERING_WEB_ROOT="$state/runtime/site"
  ASTERING_DATABASE_TYPE=postgres ASTERING_DATABASE_SCHEMA=public ASTERING_DATABASE_HOST="127.0.0.1:$port"
  ASTERING_DATABASE_DATABASE="$db" ASTERING_DATABASE_USER="$role" ASTERING_DATABASE_PASSWORD_FILE="$password_file"
  ASTERING_SERVICE_SECRET_FILE="$state/service-secret" ASTERING_SERVICE_ENABLEREGISTRATION=false
  ASTERING_SERVICE_PUBLICURL=http://127.0.0.1:13458/ ASTERING_SERVICE_INTERFACE=127.0.0.1:13458
  ASTERING_SERVICE_TIMEZONE=Etc/UTC ASTERING_MAILER_ENABLED=false ASTERING_WEBHOOKS_ENABLED=false
  ASTERING_JOBS_AUTOMATIONS=0 ASTERING_JOBS_REMINDERS=0 ASTERING_JOBS_MAIL=0
  ASTERING_JOBS_NOTIFICATION_MAIL=0 ASTERING_JOBS_BARK=0
  "$state/runtime/astering"
)
if [[ $mode == init ]]; then
  status=$("${app[@]}" migrate status)
  [[ $status == empty ]] || fail 'Expected a dedicated empty PostgreSQL database.'
  printf '%s\0' "$digest" "$port" "$db" "$role" "$password_file" >instance
  trap - EXIT
  "${app[@]}" migrate init
fi
"${app[@]}" doctor
for user in lab-operator lab-peer; do
  if [[ ! -e $user.created ]]; then
    printf 'Create local account %s\n' "$user"
    (
      before=$(stty -g)
      trap 'stty "$before"' EXIT
      stty -echo
      "${app[@]}" user create -u "$user" -e "$user@example.test" --language zh-CN
    )
    touch "$user.created"
  fi
done
printf 'http://127.0.0.1:13458/\n'
printf 'Next time, in the kit directory run   bash start-local.sh open %q\n' "$state"
exec "${app[@]}" web
