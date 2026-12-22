#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Start Hewn's Docker image as the docs' compose file does, and check what docs/docker.md promises:
#   - without the two security options, or without the key, or with a key file others can read, it doesn't start,
#     and says what's missing;
#   - with them, Hewn runs as uid 10001 with no capabilities and its sandbox on (hewn doctor says so);
#   - after a start, a backup and a restart, no file on any volume holds the key;
#   - a second Hewn on the same home is refused;
#   - a backup restored into a new container starts there, and its backups land on its own volume.
# Run: scripts/docker-check.sh <image>   (CI's docker job, after building it; a Mac with Docker too)
# HEWN_CHECK_SECURITY_OPT adds one security option to every container it starts, beyond the compose file's (CI's
# Ubuntu runner, until #505 is ruled).
# It leaves nothing behind: its containers, volumes and networks go at the end, failed or not.
set -euo pipefail
IMAGE=${1:?usage: scripts/docker-check.sh <image>}
EXTRA=${HEWN_CHECK_SECURITY_OPT:-}
extra=()
[ -z "$EXTRA" ] || extra=(--security-opt "$EXTRA")
ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d)
P=hewncheck$$
fail() {
  echo "✖ $*" >&2
  for p in "$P" "${P}b"; do docker compose -p "$p" -f "$WORK/$p/compose.yaml" logs --no-log-prefix 2>/dev/null | tail -40 >&2 || true; done
  exit 1
}
cleanup() {
  for p in "$P" "${P}b"; do [ -f "$WORK/$p/compose.yaml" ] && docker compose -p "$p" -f "$WORK/$p/compose.yaml" down -v --remove-orphans >/dev/null 2>&1 || true; done
  rm -rf "$WORK"
}
trap cleanup EXIT
ok() { echo "✔ $*"; }

# A project: the docs' compose file on this image, with a key of its own.
project() {
  mkdir -p "$WORK/$1"
  sed "s|image: ghcr.io/hewntools/hewn:latest|image: $IMAGE|" "$ROOT/docker/compose.yaml" >"$WORK/$1/compose.yaml"
  grep -q "image: $IMAGE" "$WORK/$1/compose.yaml" || fail "the compose file names no image to replace"
  if [ -n "$EXTRA" ]; then
    sed -i.bak "s|      - systempaths=unconfined|      - systempaths=unconfined\n      - $EXTRA|" "$WORK/$1/compose.yaml" && rm -f "$WORK/$1/compose.yaml.bak"
    grep -q -- "- $EXTRA" "$WORK/$1/compose.yaml" || fail "can't add $EXTRA to the compose file"
  fi
  (umask 077 && head -c 32 /dev/urandom | base64 >"$WORK/$1/hewn.key")
}
dc() {
  local p=$1
  shift
  docker compose -p "$p" -f "$WORK/$p/compose.yaml" "$@"
}
healthy() {
  for _ in $(seq 60); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$(dc "$1" ps -q hewn)" 2>/dev/null)" = healthy ] && return 0
    sleep 3
  done
  fail "$1: Hewn isn't healthy after 3 minutes"
}

# Refused: no security options; then the options but no key.
out=$(docker run --rm ${extra[@]+"${extra[@]}"} "$IMAGE" 2>&1) && fail "it started without the security options: $out"
grep -q "missing security_opt: seccomp=unconfined, systempaths=unconfined" <<<"$out" || fail "without the options it said: $out"
ok "without the security options: refused, naming both"
out=$(docker run --rm --security-opt seccomp=unconfined --security-opt systempaths=unconfined ${extra[@]+"${extra[@]}"} "$IMAGE" 2>&1) && fail "it started without the key: $out"
# A host whose Docker confines containers with AppArmor (Ubuntu, Debian): whether the sandbox runs with it unconfined too.
# Said only, for the record: the compose file doesn't carry that option (docs/docker.md).
if grep -q "apparmor=unconfined" <<<"$out"; then
  echo "! AppArmor: $out" >&2
  probe=$(docker run --rm --security-opt seccomp=unconfined --security-opt systempaths=unconfined --security-opt apparmor=unconfined --entrypoint setpriv "$IMAGE" \
    --reuid=10001 --regid=10001 --init-groups -- bwrap --ro-bind / / --dev /dev --proc /proc --unshare-user-try --unshare-pid true 2>&1) && probe="bubblewrap runs" || true
  echo "! AppArmor: with apparmor=unconfined as well: ${probe:-no output}" >&2
fi
grep -qF "no secrets key is handed in: make one next to the compose file with (umask 077; head -c 32 /dev/urandom | base64 > hewn.key)" <<<"$out" || fail "without the key it said: $out"
ok "without the key: refused, naming the command that makes one"

# Started as the docs say; first, with a key file others can read: refused.
project "$P"
chmod 644 "$WORK/$P/hewn.key"
out=$(dc "$P" run --rm -T hewn 2>&1) && fail "it started with a key file others can read"
grep -q "others can read the secrets key's file on the host: chmod 600 hewn.key" <<<"$out" || fail "with a key file others can read it said: $out"
chmod 600 "$WORK/$P/hewn.key"
ok "a key file others can read: refused, naming chmod 600"
dc "$P" up -d --quiet-pull >/dev/null 2>&1 || fail "docker compose up failed"
healthy "$P"
doctor=$(dc "$P" exec -T hewn hewn doctor 2>&1 || true)
for line in "✔ Docker        Hewn runs as uid 10001, with no capabilities" "✔ Sandbox       bubblewrap: workerd and builders are confined" "✔ Secrets key   handed in at start" "✔ Secret files  kept in /run/hewn"; do
  grep -qF "$line" <<<"$doctor" || fail "hewn doctor doesn't say \"$line\":
$doctor"
done
ok "started: hewn doctor says uid 10001, no capabilities, the sandbox on, the key handed in"
root=$(dc "$P" top 2>/dev/null | awk 'NR > 1 && $4 == "root" && $0 !~ /tini/' || true)
[ -z "$root" ] || fail "something but tini runs as root: $root"
ok "nothing but tini runs as root"

# No file on any volume holds the key, after a backup and a restart.
dc "$P" exec -T hewn hewn backup now >/dev/null || fail "hewn backup now failed"
dc "$P" restart >/dev/null 2>&1
healthy "$P"
key=$(cat "$WORK/$P/hewn.key")
found=$(dc "$P" exec -T -u 0 hewn grep -rlF "$key" /hewn 2>/dev/null || true)
[ -z "$found" ] || fail "the key is in: $found"
ok "after a backup and a restart, no file on any volume holds the key"

# A link at the lock (uid 10001's doing) is removed at the next start, not followed by root or by Hewn.
dc "$P" exec -T -u 10001 hewn ln -sf /etc/hewn-check-planted /hewn/home/.serve-lock
dc "$P" restart >/dev/null 2>&1
healthy "$P"
planted=$(dc "$P" exec -T hewn sh -c 'ls -l /etc/hewn-check-planted 2>/dev/null; [ -L /hewn/home/.serve-lock ] && echo still a link' || true)
[ -z "$planted" ] || fail "a link at the lock was followed: $planted"
ok "a link planted at the lock: removed at the next start, never followed"

# One Hewn per home.
out=$(dc "$P" run --rm -T hewn 2>&1) && fail "a second Hewn started on the same home"
grep -q "another Hewn runs on this home" <<<"$out" || fail "a second Hewn said: $out"
ok "a second Hewn on the same home: refused"

# A backup tried in a new container, with the key of the Hewn that made it: it starts, and backs up to its own volume.
zip=$(dc "$P" exec -T hewn sh -c 'ls /hewn/home-backups/*.zip | head -1' | tr -d '\r')
dc "$P" cp "hewn:$zip" "$WORK/backup.zip" >/dev/null 2>&1 || fail "can't copy $zip out"
chmod 644 "$WORK/backup.zip"
dc "$P" stop >/dev/null 2>&1
project "${P}b"
cp "$WORK/$P/hewn.key" "$WORK/${P}b/hewn.key"
dc "${P}b" run --rm -T -v "$WORK/backup.zip:/in/backup.zip:ro" hewn backup restore /in/backup.zip >/dev/null 2>&1 || fail "the restore failed"
dc "${P}b" up -d >/dev/null 2>&1 || fail "the restored home didn't come up"
healthy "${P}b"
dc "${P}b" exec -T hewn hewn backup now | grep -q "/hewn/home-backups/" || fail "its backup didn't land on the backups volume"
ok "a backup restored into a new container starts, and backs up to its own volume"
