#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Hewn in Docker in two steps, served as https://hewn.tools/docker.sh:
#   curl -fsSL https://hewn.tools/docker.sh | sh
#   cd hewn && docker compose up -d
# Makes Hewn's folder (hewn/ here, or this folder when it already is one) and puts in it what docs/docker.md's setup
# does by hand: compose.yaml of the image's own release, seccomp.json from the image, and hewn.key, the secrets key,
# made once. On a host with AppArmor (Ubuntu, Debian) it loads Hewn's profile with sudo when this runs in a terminal,
# and says the two commands when it can't. It starts nothing: `docker compose up -d` does.
# It only works in a folder this user owns and no one else can write to, so it never takes on files someone else left.
#   HEWN_DOCKER_DIR  the folder to make instead of hewn/
#   HEWN_IMAGE       the image instead of the one compose.yaml names (or ghcr.io/hewntools/hewn:latest), written into it
#   HEWN_NO_SUDO=1   never run sudo; only say what to run
set -eu

# This user's, not a link, and no one else may write to it.
private() {
  [ -O "$1" ] && [ ! -L "$1" ] || return 1
  case $(ls -ld "$1") in ?????w* | ????????w*) return 1 ;; esac
}

# Everything runs from main, so a download cut short runs nothing.
main() {
  # Files it writes are this user's alone to change, whatever the umask, so the next run takes them.
  umask 022
  default=ghcr.io/hewntools/hewn:latest
  docs="https://docs.hewn.tools/docker/"
  fail() {
    printf '✖ %s\n' "$1" >&2
    exit 1
  }
  command -v docker >/dev/null 2>&1 || fail "Hewn in Docker needs Docker: https://docs.docker.com/engine/install/"
  docker compose version >/dev/null 2>&1 || fail "Hewn in Docker needs Docker Compose v2 (docker compose). Debian's own docker.io has v1 only: install Docker's packages, https://docs.docker.com/engine/install/"
  docker info >/dev/null 2>&1 || fail "Docker isn't reachable. Is it running, and may this user use it? (sudo usermod -aG docker \$USER, then log in again)"
  command -v curl >/dev/null 2>&1 || fail "This needs curl."

  # This folder when it is Hewn's already (run again to update), else a new one.
  if [ -f compose.yaml ] && [ -f hewn.key ]; then
    dir=.
  else
    dir="${HEWN_DOCKER_DIR:-hewn}"
    [ -e "$dir" ] || (umask 022 && mkdir "$dir") || fail "Couldn't make $dir."
  fi
  [ -d "$dir" ] && [ ! -L "$dir" ] && cd "$dir" || fail "$dir isn't a folder."
  # Checked from inside, so it is the folder this works in, whatever happens to its name.
  private . || fail "$dir isn't a folder of this user, or others may write to it: chmod go-w $dir, or run this in a folder of your own."
  where=$(pwd)
  for f in compose.yaml compose.yaml.new .compose.release.yaml seccomp.json hewn.key; do
    if [ -e "$f" ] || [ -L "$f" ]; then private "$f" || fail "$where/$f isn't a file of this user, or others may change it: chmod go-w $where/$f, or move it away."; fi
  done

  # Downloads wait in a folder only this user can read until they are checked.
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 1' INT TERM HUP

  # The image compose.yaml runs, so the version and the profiles come from the image that starts.
  image="${HEWN_IMAGE:-}"
  if [ -z "$image" ] && [ -f compose.yaml ]; then
    image=$(awk '/^  hewn:/ { s = 1; next } s && /^  [^ ]/ { exit } s && $1 == "image:" { print $2; exit }' compose.yaml | tr -d "\"'")
  fi
  image="${image:-$default}"

  echo "Pulling $image…"
  docker pull -q "$image" >/dev/null || fail "Couldn't pull $image."
  version=$(docker run --rm --entrypoint hewn "$image" version) || fail "Couldn't read the version of $image."
  echo "✔ Hewn $version"

  # The compose file of that release, with the image this runs. .compose.release.yaml keeps what was last written, so
  # a compose.yaml no one changed is replaced, and one changed here stays, with the release's beside it to compare.
  # The image line is this script's to write: a version moved there by hand (docs/docker.md), or another image given in
  # HEWN_IMAGE, isn't a change. So both sides are compared with the image this runs.
  curl -fsSL "https://raw.githubusercontent.com/hewntools/hewn/v$version/docker/compose.yaml" -o "$tmp/compose.yaml" \
    || fail "Couldn't download the compose file of Hewn $version."
  with_image "$tmp/compose.yaml" "$tmp/compose.image.yaml" || fail "The compose file of Hewn $version has no image line for hewn."
  mv "$tmp/compose.image.yaml" "$tmp/compose.yaml"
  cp "$tmp/compose.yaml" "$tmp/release.yaml"
  if [ ! -f compose.yaml ] || { with_image compose.yaml "$tmp/here.yaml" && { cmp -s "$tmp/here.yaml" "$tmp/compose.yaml" || { [ -f .compose.release.yaml ] && with_image .compose.release.yaml "$tmp/last.yaml" && cmp -s "$tmp/here.yaml" "$tmp/last.yaml"; }; }; }; then
    mv "$tmp/compose.yaml" compose.yaml
    rm -f compose.yaml.new
    echo "✔ compose.yaml"
  else
    mv "$tmp/compose.yaml" compose.yaml.new
    echo "! compose.yaml was changed here, so it stays. Hewn $version's is compose.yaml.new beside it: compare them, and replace it when the changes are in."
  fi
  mv "$tmp/release.yaml" .compose.release.yaml

  # The seccomp profile the compose file names, from the image it runs (again after each update).
  docker run --rm --entrypoint cat "$image" /usr/local/share/hewn/seccomp.json >"$tmp/seccomp.json" || fail "Couldn't read the seccomp profile from $image."
  mv "$tmp/seccomp.json" seccomp.json
  echo "✔ seccomp.json"

  # The secrets key, made once. Hewn keeps no copy, and no volume holds it.
  made_key=
  if [ ! -f hewn.key ]; then
    (umask 077 && head -c 32 /dev/urandom | base64 >hewn.key)
    made_key=1
    echo "✔ hewn.key, the secrets key"
  fi

  apparmor

  if [ "$dir" = . ]; then start="docker compose up -d"; else
    case "$dir" in *[!A-Za-z0-9._/~-]*) q="'$dir'" ;; *) q=$dir ;; esac
    start="cd $q && docker compose up -d"
  fi
  echo
  echo "Hewn $version is ready in $where."
  [ -n "$made_key" ] && echo "Keep a copy of hewn.key somewhere else, such as a password manager: without it, the secrets in your backups can't be read."
  cat <<NEXT

Start it:
  $start
Then give it its public URL and sign in: $docs#setup
NEXT
}

# A compose file ($1) with $image on the image line of its hewn service, into $2. Fails when it has no such line.
with_image() {
  awk -v image="$image" '
    /^  hewn:/ { s = 1; print; next }
    s && /^  [^ ]/ { s = 0 }
    s && !done && /^    image:/ { print "    image: " image; done = 1; next }
    { print }
    END { exit !done }
  ' "$1" >"$2"
}

# Ubuntu and Debian: Docker's own AppArmor profile stops Hewn's sandbox, and Hewn's profile lets it run in this
# container only. Loaded once; it loads again at each boot. (_HEWN_APPARMOR is for the tests.)
apparmor() {
  [ "$(cat "${_HEWN_APPARMOR:-/sys/module/apparmor/parameters/enabled}" 2>/dev/null)" = Y ] || return 0
  docker run --rm --entrypoint cat "$image" /usr/local/share/hewn/apparmor >"$tmp/apparmor" || fail "Couldn't read the AppArmor profile from $image."
  cmp -s "$tmp/apparmor" /etc/apparmor.d/hewn && return 0
  if [ "${HEWN_NO_SUDO:-}" != 1 ] && [ -t 1 ] && [ -r /dev/tty ]; then
    echo "This machine has AppArmor: loading Hewn's profile for its container (sudo)."
    if sudo cp "$tmp/apparmor" /etc/apparmor.d/hewn </dev/tty && sudo apparmor_parser -r -W /etc/apparmor.d/hewn </dev/tty; then
      echo "✔ AppArmor profile"
      return 0
    fi
  fi
  cat <<AA
! This machine has AppArmor. Load Hewn's profile for its container once, before you start it:
    docker run --rm --entrypoint cat $image /usr/local/share/hewn/apparmor | sudo tee /etc/apparmor.d/hewn >/dev/null
    sudo apparmor_parser -r -W /etc/apparmor.d/hewn
AA
}

main "$@"
