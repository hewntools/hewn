#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# A GitHub release for every release tag on GitHub that has none yet, with the same notes and title CI gives a new tag
# (scripts/release-notes.ts, from this checkout's CHANGELOG.md). For tags from before CI made releases, or one whose
# release job failed. None is marked Latest: that stays with the newest release.
# Run from the repo root: sh scripts/backfill-releases.sh        lists what it would make, makes nothing
#                         sh scripts/backfill-releases.sh --go   makes them (needs gh, signed in with write access)
set -eu
REPO=hewntools/hewn
go=0
[ "${1:-}" = "--go" ] && go=1

have="$(gh release list -R "$REPO" --limit 1000 --json tagName --jq '.[].tagName')"
tags="$(git ls-remote --tags --refs "https://github.com/$REPO.git" 'v*' | sed 's|.*refs/tags/||' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.]+)?$' | sort -V)"
notes="$(mktemp)"
trap 'rm -f "$notes"' EXIT

for tag in $tags; do
  if printf '%s\n' "$have" | grep -qx "$tag"; then continue; fi
  node --disable-warning=ExperimentalWarning scripts/release-notes.ts "$tag" > "$notes"
  if [ "$go" = 1 ]; then
    pre=""
    case "$tag" in *-*) pre="--prerelease" ;; esac
    gh release create "$tag" -R "$REPO" --verify-tag --latest=false $pre --title "${tag#v}" --notes-file "$notes"
  else
    echo "would make $tag ($(wc -l < "$notes" | tr -d ' ') lines of notes)"
  fi
done
[ "$go" = 1 ] || echo "Nothing made. Run with --go to make them."
