#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Hewn in Docker in two steps, served as https://hewn.tools/docker.sh:
#   curl -fsSL https://hewn.tools/docker.sh | sh
#   cd hewn && docker compose up -d
# Makes Hewn's folder (hewn/ here, or this folder when it already is one) and puts in it what docs/docker.md's setup
# does by hand: compose.yaml of the image's own release, seccomp.json from the image, and hewn.key, the secrets key,
# made once. On a host with AppArmor (Ubuntu, Debian) it loads Hewn's profile with sudo when this runs in a terminal,
# and says the two commands when it can't. It starts nothing: `docker compose up -d` does.
#   HEWN_DOCKER_DIR  the folder to make instead of hewn/
#   HEWN_IMAGE       the image instead of ghcr.io/hewntools/hewn:latest
#   HEWN_NO_SUDO=1   never run sudo; only say what to run
set -eu

# Everything runs from main, so a download cut short runs nothing.
main() {
  image="${HEWN_IMAGE:-ghcr.io/hewntools/hewn:latest}"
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
    mkdir -p "$dir"
  fi
  cd "$dir"
  where=$(pwd)

  echo "Pulling $image…"
  docker pull -q "$image" >/dev/null || fail "Couldn't pull $image."
  version=$(docker run --rm --entrypoint hewn "$image" version) || fail "Couldn't read the version of $image."
  echo "✔ Hewn $version"

  # The compose file of that release. One changed here stays: the release's goes beside it, to compare.
  curl -fsSL "https://raw.githubusercontent.com/hewntools/hewn/v$version/docker/compose.yaml" -o compose.yaml.new \
    || fail "Couldn't download the compose file of Hewn $version."
  if [ ! -f compose.yaml ] || cmp -s compose.yaml compose.yaml.new; then
    mv compose.yaml.new compose.yaml
    echo "✔ compose.yaml"
  else
    echo "! compose.yaml was changed here, so it stays. Hewn $version's is compose.yaml.new beside it: compare them, and replace it when the changes are in."
  fi

  # The seccomp profile the compose file names, from the image it runs (again after each update).
  docker run --rm --entrypoint cat "$image" /usr/local/share/hewn/seccomp.json >seccomp.json.new || fail "Couldn't read the seccomp profile from $image."
  mv seccomp.json.new seccomp.json
  echo "✔ seccomp.json"

  # The secrets key, made once. Hewn keeps no copy, and no volume holds it.
  made_key=
  if [ ! -f hewn.key ]; then
    (umask 077 && head -c 32 /dev/urandom | base64 >hewn.key)
    made_key=1
    echo "✔ hewn.key, the secrets key"
  fi

  apparmor

  if [ "$dir" = . ]; then start="docker compose up -d"; else start="cd $dir && docker compose up -d"; fi
  echo
  echo "Hewn $version is ready in $where."
  [ -n "$made_key" ] && echo "Keep a copy of hewn.key somewhere else, such as a password manager: without it, the secrets in your backups can't be read."
  cat <<NEXT

Start it:
  $start
Then give it its public URL and sign in: $docs#setup
NEXT
}

# Ubuntu and Debian: Docker's own AppArmor profile stops Hewn's sandbox, and Hewn's profile lets it run in this
# container only. Loaded once; it loads again at each boot.
apparmor() {
  [ "$(cat /sys/module/apparmor/parameters/enabled 2>/dev/null)" = Y ] || return 0
  docker run --rm --entrypoint cat "$image" /usr/local/share/hewn/apparmor >apparmor.new || fail "Couldn't read the AppArmor profile from $image."
  if cmp -s apparmor.new /etc/apparmor.d/hewn; then
    rm -f apparmor.new
    return 0
  fi
  if [ "${HEWN_NO_SUDO:-}" != 1 ] && [ -t 1 ] && [ -r /dev/tty ]; then
    echo "This machine has AppArmor: loading Hewn's profile for its container (sudo)."
    if sudo cp apparmor.new /etc/apparmor.d/hewn </dev/tty && sudo apparmor_parser -r -W /etc/apparmor.d/hewn </dev/tty; then
      rm -f apparmor.new
      echo "✔ AppArmor profile"
      return 0
    fi
  fi
  rm -f apparmor.new
  cat <<AA
! This machine has AppArmor. Load Hewn's profile for its container once, before you start it:
    docker run --rm --entrypoint cat $image /usr/local/share/hewn/apparmor | sudo tee /etc/apparmor.d/hewn >/dev/null
    sudo apparmor_parser -r -W /etc/apparmor.d/hewn
AA
}

main "$@"
