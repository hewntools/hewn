#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Start Hewn's Docker image as the docs' compose file does, and check what docs/docker.md promises:
#   - without the three security options, or without the key, or with a key file others can read, it doesn't start,
#     and says what's missing; under a seccomp.json older than the image, it names the command that fetches it again;
#   - with them, Hewn runs as uid 10001 with no capabilities and its sandbox on (hewn doctor says so), and nothing in
#     the container runs as root, its health check included;
#   - the optional tunnel stays off until its profile is on: Hewn starts alone, with no error; turned on without its
#     token, only the tunnel's container fails, and Hewn runs on;
#   - the browser for the visual check renders, with its own sandbox;
#   - /proc/sys and /proc/sysrq-trigger stay unwritable (for root too, where Hewn's AppArmor profile applies);
#   - a builder Hewn downloads lands in the builders' volume, runs, and outlives a container made again, and a build
#     can't write it, nor the hewn user's home beside it;
#   - after a start, a backup and a restart, no file on any volume holds the key;
#   - a second Hewn on the same home is refused;
#   - a backup restored into a new container starts there, and its backups land on its own volume.
# Run: scripts/docker-check.sh <image>   (CI's docker job, after building it; a Mac with Docker too). On a host with
# AppArmor, Hewn's profile is loaded first (docs/docker.md; CI's job does it).
# It leaves nothing behind: its containers, volumes and networks go at the end, failed or not.
set -euo pipefail
IMAGE=${1:?usage: scripts/docker-check.sh <image>}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d)
P=hewncheck$$
fail() {
  echo "✖ $*" >&2
  for p in "$P" "${P}b" "${P}r"; do docker compose -p "$p" -f "$WORK/$p/compose.yaml" logs --no-log-prefix 2>/dev/null | tail -40 >&2 || true; done
  exit 1
}
cleanup() {
  for p in "$P" "${P}b" "${P}r"; do [ -f "$WORK/$p/compose.yaml" ] && docker compose -p "$p" -f "$WORK/$p/compose.yaml" down -v --remove-orphans >/dev/null 2>&1 || true; done
  rm -rf "$WORK"
}
trap cleanup EXIT
ok() { echo "✔ $*"; }

# A project: the docs' compose file on this image, with a key of its own.
project() {
  mkdir -p "$WORK/$1"
  sed "s|image: ghcr.io/hewntools/hewn:latest|image: $IMAGE|" "$ROOT/docker/compose.yaml" >"$WORK/$1/compose.yaml"
  grep -q "image: $IMAGE" "$WORK/$1/compose.yaml" || fail "the compose file names no image to replace"
  (umask 077 && head -c 32 /dev/urandom | base64 >"$WORK/$1/hewn.key")
  cp "$WORK/seccomp.json" "$WORK/$1/seccomp.json"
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

# The seccomp profile, as the docs fetch it from the image: the one in the repository.
docker run --rm --entrypoint cat "$IMAGE" /usr/local/share/hewn/seccomp.json >"$WORK/seccomp.json" || fail "the image carries no seccomp.json"
cmp -s "$WORK/seccomp.json" "$ROOT/docker/seccomp.json" || fail "the image's seccomp.json isn't docker/seccomp.json"

# Refused: no security options; then Hewn's seccomp profile alone; then the options but no key.
out=$(docker run --rm "$IMAGE" 2>&1) && fail "it started without the security options: $out"
grep -q "missing security_opt: seccomp=./seccomp.json, systempaths=unconfined" <<<"$out" || fail "without the options it said: $out"
# Each step on lines of its own: its sentence, then the command alone, so copying the line copies nothing more.
grep -qxF "Hewn's seccomp profile goes beside the compose file:" <<<"$out" && grep -qxF "  docker run --rm --entrypoint cat ghcr.io/hewntools/hewn /usr/local/share/hewn/seccomp.json > seccomp.json.new && mv seccomp.json.new seccomp.json" <<<"$out" || fail "without the options it named no way to the seccomp profile, or not on a line of its own: $out"
ok "without the security options: refused, naming both and the command that fetches the seccomp profile"
# A host whose Docker confines containers with AppArmor (Ubuntu, Debian): without apparmor=hewn, refused, naming the
# one step that loads Hewn's profile.
if grep -q "missing security_opt: [^;]*apparmor=hewn" <<<"$out"; then
  grep -qxF "  docker run --rm --entrypoint cat ghcr.io/hewntools/hewn /usr/local/share/hewn/apparmor | sudo tee /etc/apparmor.d/hewn >/dev/null && sudo apparmor_parser -r -W /etc/apparmor.d/hewn" <<<"$out" || fail "under Docker's AppArmor profile it said: $out"
  ok "under Docker's own AppArmor profile: refused, naming the step that loads Hewn's"
  apparmor=1
fi
# Under Hewn's seccomp profile, Docker's filter isn't named: only what's still missing.
out=$(docker run --rm --security-opt seccomp="$WORK/seccomp.json" ${apparmor:+--security-opt apparmor=hewn} "$IMAGE" 2>&1) && fail "it started without systempaths=unconfined: $out"
grep -q "missing security_opt: systempaths=unconfined;" <<<"$out" || fail "under Hewn's seccomp profile, without systempaths=unconfined, it said: $out"
! grep -q "fetch seccomp.json again" <<<"$out" || fail "with only systempaths missing, it sent the reader to fetch seccomp.json again: $out"
ok "under Hewn's seccomp profile: its filter passes, only what's missing is named"
# A seccomp.json older than the image (an upgrade that didn't fetch it again): one without pivot_root, which the
# sandbox makes, is refused, sending the reader to fetch it again, and nothing is named as missing.
node -e 'const fs = require("node:fs"); const p = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); const r = p.syscalls.at(-1); if (!r.names.includes("pivot_root")) process.exit(1); r.names = r.names.filter((n) => n !== "pivot_root"); fs.writeFileSync(process.argv[2], JSON.stringify(p));' "$WORK/seccomp.json" "$WORK/seccomp-stale.json" || fail "the profile's last rule has no pivot_root to take out: read docker/seccomp.json before changing this step"
out=$(docker run --rm --security-opt seccomp="$WORK/seccomp-stale.json" --security-opt systempaths=unconfined ${apparmor:+--security-opt apparmor=hewn} "$IMAGE" 2>&1) && fail "it started under a profile without pivot_root: $out"
grep -qxF "If the image was upgraded, fetch seccomp.json again beside the compose file:" <<<"$out" && grep -qxF "  docker run --rm --entrypoint cat ghcr.io/hewntools/hewn /usr/local/share/hewn/seccomp.json > seccomp.json.new && mv seccomp.json.new seccomp.json" <<<"$out" || fail "under a profile without pivot_root it said: $out"
! grep -q "missing security_opt" <<<"$out" || fail "under a profile without pivot_root it named something missing: $out"
ok "a seccomp.json older than the image (no pivot_root): refused, naming the command that fetches it again"
out=$(docker run --rm --security-opt seccomp="$WORK/seccomp.json" --security-opt systempaths=unconfined ${apparmor:+--security-opt apparmor=hewn} "$IMAGE" 2>&1) && fail "it started without the key: $out"
grep -qF "no secrets key is handed in: make one next to the compose file with (umask 077; head -c 32 /dev/urandom | base64 > hewn.key)" <<<"$out" || fail "without the key it said: $out"
ok "without the key: refused, naming the command that makes one"

# Started as the docs say; first, with a key file others can read: refused. In a project of its own: a file sharing
# that caches a file's mode by its path (OrbStack's) would still show the next start this key as others' to read.
project "${P}r"
chmod 644 "$WORK/${P}r/hewn.key"
out=$(dc "${P}r" run --rm -T hewn 2>&1) && fail "it started with a key file others can read"
grep -q "others can read the secrets key's file on the host: chmod 600 hewn.key" <<<"$out" || fail "with a key file others can read it said: $out"
ok "a key file others can read: refused, naming chmod 600"
project "$P"
dc "$P" up -d --quiet-pull >/dev/null 2>&1 || fail "docker compose up failed"
healthy "$P"
doctor=$(dc "$P" exec -T hewn hewn doctor 2>&1 || true)
for line in "✔ Docker        Hewn runs as uid 10001, with no capabilities" "✔ Sandbox       bubblewrap: workerd and builders are confined" "✔ Secrets key   handed in at start" "✔ Secret files  kept in /run/hewn"; do
  grep -qF "$line" <<<"$doctor" || fail "hewn doctor doesn't say \"$line\":
$doctor"
done
grep -Eq '^Seccomp:[[:space:]]*2' <<<"$(dc "$P" exec -T hewn cat /proc/1/status)" || fail "no seccomp filter on Hewn's processes"
ok "started: hewn doctor says uid 10001, no capabilities, the sandbox on (under Hewn's seccomp profile), the key handed in"
# The optional tunnel (its own profile, its token in tunnel.token): with neither, nothing but Hewn started.
services=$(dc "$P" ps --format '{{.Service}}' 2>&1)
[ "$services" = hewn ] || fail "with the tunnel's profile off, these started: $services"
[ "$(dc "$P" --profile tunnel config --services 2>&1 | sort | tr '\n' ' ')" = "hewn tunnel " ] || fail "the compose file has no tunnel service"
# Turned on without its token: only the tunnel's container fails, and Hewn runs on, the same container, never restarted.
started=$(docker inspect -f '{{.Id}} {{.State.StartedAt}}' "$(dc "$P" ps -q hewn)")
out=$(dc "$P" --profile tunnel up -d 2>&1) && fail "the tunnel started without its token: $out"
grep -q "tunnel.token" <<<"$out" || fail "turned on without its token, Docker said: $out"
dc "$P" --profile tunnel rm -sf tunnel >/dev/null 2>&1 || true
healthy "$P"
[ "$(dc "$P" ps --format '{{.Service}}' 2>&1)" = hewn ] || fail "after the tunnel failed, Hewn isn't running alone"
[ "$(docker inspect -f '{{.Id}} {{.State.StartedAt}}' "$(dc "$P" ps -q hewn)")" = "$started" ] || fail "turning the tunnel on made Hewn's container again, or restarted it"
ok "the optional tunnel: off until its profile is on; on without its token, it alone fails and Hewn runs on"
# The visual check's browser renders in the container, as the hewn user, with its own sandbox on (no --no-sandbox).
page=$(dc "$P" exec -T -u 10001 hewn sh -c 'd=$(mktemp -d) && HOME=$d timeout 90 hewn-browser --headless=new --disable-gpu --no-first-run --user-data-dir="$d/p" --dump-dom "data:text/html,<p>rendered-here</p>" 2>&1; rm -rf "$d"' || true)
grep -q "<p>rendered-here</p>" <<<"$page" || fail "the browser didn't render: $(grep -E "FATAL|denied|not permitted" <<<"$page" | head -3)"
ok "the browser for the visual check renders, with its own sandbox"
# Every process in the container, by its real and effective uid (read as the hewn user, which adds none of root's).
root=$(dc "$P" exec -T -u 10001 hewn sh -c 'for s in /proc/[0-9]*/status; do awk -v f="$s" '"'"'/^Name:/ { n = $2 } /^Uid:/ { if ($2 == 0 || $3 == 0) print f, n }'"'"' "$s" 2>/dev/null; done; echo looked' 2>&1 || true)
[ "$root" = looked ] || fail "something runs as root: $root"
[ "$(dc "$P" exec -T -u 10001 hewn awk '/^Name:/ { n = $2 } /^Uid:/ { print n, $2 }' /proc/1/status)" = "tini 10001" ] || fail "the container's first process isn't tini as the hewn user"
# The health check, as Docker runs it (as root): it asks as the hewn user, with no capabilities.
[[ "$(docker inspect -f '{{json .Config.Healthcheck.Test}}' "$(dc "$P" ps -q hewn)")" == *'"/usr/local/sbin/hewn-health"'* ]] || fail "the health check isn't hewn-health"
# Its node replaced by one that says who runs it: in a copy whose own PATH starts with it (the script sets root's).
asked=$(dc "$P" exec -T -u 0 hewn sh -c 'mkdir -p /tmp/hc && printf "#!/bin/sh\nid -u; grep ^CapEff /proc/self/status\n" >/tmp/hc/node && chmod 755 /tmp/hc/node && sed "s|^PATH=|PATH=/tmp/hc:|" /usr/local/sbin/hewn-health >/tmp/hc/health && sh /tmp/hc/health; rm -rf /tmp/hc' 2>&1 | tr -s ' \t\n' ' ')
[ "$asked" = "10001 CapEff: 0000000000000000 " ] || fail "the health check asks as: $asked"
ok "nothing runs as root: tini and the health check are the hewn user's"

# The kernel's switches stay unwritable, whatever systempaths=unconfined shows: for Hewn's user always, and for root in
# the container too where Hewn's AppArmor profile applies (where AppArmor is off, root there could: nothing runs as
# root, above; docs/docker.md). Each write puts back what's there.
profile=$(dc "$P" exec -T hewn cat /proc/1/attr/current 2>/dev/null || true)
for who in 10001 0; do
  for f in /proc/sys/vm/swappiness /proc/sys/kernel/sysrq /proc/sys/kernel/shmmax /proc/sysrq-trigger; do
    w="cat $f > $f"
    [ "$f" != /proc/sysrq-trigger ] || w="printf '' > $f"
    if dc "$P" exec -T -u "$who" hewn sh -c "$w" 2>/dev/null; then
      if [ "$who" = 10001 ] || [[ "$profile" == hewn* ]]; then fail "uid $who wrote $f (profile: ${profile:-none})"; fi
      echo "! uid 0 in the container can write $f: AppArmor is off here" >&2
    fi
  done
done
ok "/proc/sys and /proc/sysrq-trigger: not writable${profile:+ (profile: $profile)}"

# The builder Hewn downloads (Codex: the smallest risk, no install script): into the builders' volume, on PATH for the
# hewn user, and still there in a container made again.
fetched=$(dc "$P" exec -T hewn hewn builder fetch codex 2>&1) || fail "hewn builder fetch codex failed: $fetched"
grep -qF "Sign it in: docker compose exec -u hewn hewn /hewn/builders/cli/bin/codex login --device-auth" <<<"$fetched" || fail "the fetch said: $fetched"
# Hewn's own process (hewn serve, as the hewn user) has the builders' folder first on its PATH.
hewnpath=$(dc "$P" exec -T -u 10001 hewn sh -c 'for p in /proc/[0-9]*; do case "$(tr "\0" " " <"$p/cmdline" 2>/dev/null)" in *"/usr/local/bin/hewn serve"*) tr "\0" "\n" <"$p/environ" | grep "^PATH=" && break ;; esac; done; :' | tr -d '\r' || true)
case "$hewnpath" in PATH=/hewn/builders/cli/bin:*) ;; *) fail "Hewn's PATH doesn't start with the builders' folder: $hewnpath" ;; esac
# Its bin folder, first on Hewn's PATH, holds the builder's own command and nothing else of the package's.
bins=$(dc "$P" exec -T -u 10001 hewn ls /hewn/builders/cli/bin | tr -d '\r' | tr '\n' ' ')
[ "$bins" = "codex " ] || fail "the builders' bin folder holds more than codex: $bins"
ran=$(dc "$P" exec -T -u 10001 hewn /hewn/builders/cli/bin/codex --version 2>&1) || fail "the downloaded codex doesn't run: $(tail -5 <<<"$ran")"
dc "$P" up -d --force-recreate >/dev/null 2>&1 || fail "the container wasn't made again"
healthy "$P"
dc "$P" exec -T -u 10001 hewn /hewn/builders/cli/bin/codex --version >/dev/null 2>&1 || fail "the downloaded codex is gone in a container made again"
ok "a builder Hewn downloads: on Hewn's PATH from the builders' volume, and still there in a container made again"

# Root never runs a program from a folder the hewn user can write: programs planted in the builders' folder under the
# names root's scripts call (each notes who ran it, then runs the real one) are never run as root, by the health check,
# the entrypoint (docker compose exec hewn hewn …) or a root shell's PATH.
dc "$P" exec -T -u 10001 hewn sh -c 'for n in id awk stat chown setpriv bwrap mkdir env node cat flock perl od tr head rm sh realpath; do
  printf "%s\n" "#!/bin/sh" "echo \"\$(/usr/bin/id -u) $n\" >>/hewn/builders/ran" "for d in /usr/local/sbin /usr/local/bin /usr/sbin /usr/bin /sbin /bin; do [ -x \"\$d/$n\" ] && exec \"\$d/$n\" \"\$@\"; done" >"/hewn/builders/cli/bin/$n"
  chmod 755 "/hewn/builders/cli/bin/$n"; done'
docker exec -u 0 "$(dc "$P" ps -q hewn)" /usr/local/sbin/hewn-health >/dev/null 2>&1 || fail "the health check failed with the planted programs"
dc "$P" exec -T hewn hewn doctor >/dev/null 2>&1 || :
rootpath=$(dc "$P" exec -T -u 0 hewn sh -c 'echo "$PATH"' | tr -d '\r')
ran=$(dc "$P" exec -T -u 0 hewn sh -c 'cat /hewn/builders/ran 2>/dev/null; rm -f /hewn/builders/ran' | tr -d '\r')
grep -q '^0 ' <<<"$ran" && fail "root ran a planted program: $(grep '^0 ' <<<"$ran" | sort -u | tr '\n' ' ')"
case ":$rootpath:" in *:/hewn/*) fail "root's PATH holds a folder of the volumes: $rootpath" ;; esac
dc "$P" exec -T -u 10001 hewn sh -c 'cd /hewn/builders/cli/bin && /bin/rm -f id awk stat chown setpriv bwrap mkdir env node cat flock perl od tr head rm sh realpath'
ok "programs planted in the builders' folder: never run as root (health check, entrypoint, a root shell's PATH)"
# A build can't change what runs outside its sandbox later: the downloaded builders, the hewn user's home and npm's
# settings in that volume (scripts/docker-sandbox-probe.ts, in the builder sandbox as a build starts it).
probe=$(docker run --rm --security-opt seccomp="$WORK/seccomp.json" --security-opt systempaths=unconfined ${apparmor:+--security-opt apparmor=hewn} -u 10001:10001 -e HOME=/hewn/builders/home \
  -v "${P}_builders:/hewn/builders" -v "${P}_home:/hewn/home" -v "$ROOT/packages:/src/packages:ro" -v "$ROOT/scripts:/src/scripts:ro" \
  --entrypoint node "$IMAGE" /src/scripts/docker-sandbox-probe.ts 2>&1) || fail "a build could change what runs outside its sandbox: $probe"
ok "in the builder sandbox, a build can't write the downloaded builders, the hewn user's home or npm's settings"
# A builder's install script (Claude Code's, OpenCode's) can't read the key or Hewn's data, nor write outside its own
# package's folder (scripts/docker-jail-probe.ts: a package of its own, its script run as a download runs theirs).
probe=$(docker run --rm --security-opt seccomp="$WORK/seccomp.json" --security-opt systempaths=unconfined ${apparmor:+--security-opt apparmor=hewn} -u 10001:10001 -e HOME=/hewn/builders/home \
  --tmpfs /run/hewn:uid=10001,gid=10001 -v "${P}_builders:/hewn/builders" -v "${P}_home:/hewn/home" -v "$ROOT/packages:/src/packages:ro" -v "$ROOT/scripts:/src/scripts:ro" \
  --entrypoint node "$IMAGE" /src/scripts/docker-jail-probe.ts 2>&1) || fail "a builder's install script got out of its sandbox: $probe"
ok "a builder's install script: no key, no data of Hewn's, writes only its own package's folder"

# No file on any volume holds the key, after a backup and a restart.
dc "$P" exec -T hewn hewn backup now >/dev/null || fail "hewn backup now failed"
dc "$P" restart >/dev/null 2>&1
healthy "$P"
key=$(cat "$WORK/$P/hewn.key")
# grep: 1 is "none found"; anything else (an exec that failed) isn't an answer.
rc=0
found=$(dc "$P" exec -T -u 0 hewn grep -rlF "$key" /hewn 2>&1) || rc=$?
[ "$rc" = 1 ] || fail "the key is in: $found (grep: $rc)"
ok "after a backup and a restart, no file on any volume holds the key"

# A link at the lock (uid 10001's doing) is removed at the next start, not followed by root or by Hewn.
dc "$P" exec -T -u 10001 hewn ln -sf /etc/hewn-check-planted /hewn/home/.serve-lock
dc "$P" restart >/dev/null 2>&1
healthy "$P"
planted=$(dc "$P" exec -T hewn sh -c 'ls -l /etc/hewn-check-planted 2>/dev/null; [ ! -L /hewn/home/.serve-lock ] || echo still a link; echo looked' 2>&1 || true)
[ "$planted" = looked ] || fail "a link at the lock was followed: $planted"
ok "a link planted at the lock: removed at the next start, never followed"

# A backup to restore that Hewn's user can't read is read as root only when the host handed it in on its own: a link
# in the backups volume (the hewn user's doing) to a file only root may read is refused, and nothing is copied.
dc "$P" exec -T -u 10001 hewn ln -sf /etc/shadow /hewn/home-backups/planted.zip
rc=0
out=$(dc "$P" exec -T -u 0 hewn /usr/local/sbin/hewn backup restore /hewn/home-backups/planted.zip 2>&1) || rc=$?
[ "$rc" = 78 ] && grep -q "/hewn/home-backups/planted.zip can't be read by Hewn's user (uid 10001), and only a backup file handed in from the host" <<<"$out" || fail "a link to a root-only file, restored as root, said ($rc): $out"
copied=$(dc "$P" exec -T -u 0 hewn sh -c 'ls /tmp/hewn-restore.* 2>/dev/null; echo looked' 2>&1 || true)
[ "$copied" = looked ] || fail "a copy was made: $copied"
dc "$P" exec -T -u 10001 hewn rm -f /hewn/home-backups/planted.zip
ok "a link in the backups volume to a root-only file: refused, never read as root"

# One Hewn per home.
out=$(dc "$P" run --rm -T hewn 2>&1) && fail "a second Hewn started on the same home"
grep -q "another Hewn runs on this home" <<<"$out" || fail "a second Hewn said: $out"
ok "a second Hewn on the same home: refused"

# A backup tried in a new container, with the key of the Hewn that made it: it starts, and backs up to its own volume.
zip=$(dc "$P" exec -T hewn sh -c 'ls /hewn/home-backups/*.zip | head -1' | tr -d '\r')
dc "$P" cp "hewn:$zip" "$WORK/backup.zip" >/dev/null 2>&1 || fail "can't copy $zip out"
# As a backup brought from another machine is: the host user's alone. The image's script hands it to Hewn.
chmod 600 "$WORK/backup.zip"
# docker stop reaches Hewn: it exits on its own, not killed at the timeout (137), as when AppArmor denies runc's signal.
dc "$P" stop -t 30 >/dev/null 2>&1 || fail "docker compose stop failed"
code=$(docker inspect -f '{{.State.ExitCode}}' "$(dc "$P" ps -aq hewn)")
[ "$code" = 0 ] || fail "after docker stop, Hewn exited with $code, not 0"
ok "docker stop reaches Hewn: it exits 0"
project "${P}b"
cp "$WORK/$P/hewn.key" "$WORK/${P}b/hewn.key"
# A way to that handed-in file through a link of the hewn user's (as a parent folder renamed between a check and the
# open would make it): refused, and nothing copied. What was opened is checked, so the order of a race can't matter;
# this is the state such a rename leaves.
rc=0
# Where the hewn user can read the handed-in file anyway (OrbStack lets any uid read a shared file), nothing is read as
# root, so there's nothing to check: said, not failed. A Linux host keeps the file to its owner.
out=$(dc "${P}b" run --rm -T -v "$WORK/backup.zip:/in/backup.zip:ro" --entrypoint sh hewn -c 'if setpriv --reuid=10001 --regid=10001 --init-groups test -r /in/backup.zip; then echo READABLE; exit 0; fi; setpriv --reuid=10001 --regid=10001 --init-groups ln -s /in /hewn/home-backups/via && /usr/local/sbin/hewn backup restore /hewn/home-backups/via/backup.zip; rc=$?; ls /tmp/hewn-restore.* 2>/dev/null; rm -f /hewn/home-backups/via; exit $rc' 2>&1) || rc=$?
if grep -qx READABLE <<<"$(tr -d '\r' <<<"$out")"; then
  echo "! the hewn user can read a file handed in from this host (mode 600 not kept): the link step can't be checked here"
else
  [ "$rc" = 78 ] && grep -q "/hewn/home-backups/via/backup.zip can't be read by Hewn's user (uid 10001), and only a backup file handed in from the host" <<<"$out" && ! grep -q hewn-restore <<<"$out" || fail "the handed-in backup through a link said ($rc): $out"
  ok "a handed-in backup reached through a link: refused, nothing copied"
fi
dc "${P}b" run --rm -T -v "$WORK/backup.zip:/in/backup.zip:ro" hewn backup restore /in/backup.zip >/dev/null 2>&1 || fail "the restore failed"
dc "${P}b" up -d >/dev/null 2>&1 || fail "the restored home didn't come up"
healthy "${P}b"
dc "${P}b" exec -T hewn hewn backup now | grep -q "/hewn/home-backups/" || fail "its backup didn't land on the backups volume"
ok "a backup restored into a new container starts, and backs up to its own volume"
