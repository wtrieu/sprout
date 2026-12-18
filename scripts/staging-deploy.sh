#!/bin/sh
# Move the staging checkout to a git ref, build it and restart staging
# (docs/muse-tester.md section 5). Always works on the staging checkout,
# whichever checkout you run it from, so it never touches prod's files.
#
#   pnpm staging:deploy                      # latest main
#   pnpm staging:deploy origin/some-branch   # a pushed PR branch
set -eu

dir="${STAGING_DIR:-$HOME/repos/sprout-staging}"
ref="${1:-origin/main}"
db="$dir/data/staging/sprout.db"

cd "$dir"
if [ -n "$(git status --porcelain)" ]; then
  echo "$dir has local changes; leaving it alone" >&2
  exit 1
fi
if [ ! -f "$db" ]; then
  echo "no staging DB at $db; run the install steps first" >&2
  exit 1
fi

git fetch --quiet origin
git checkout --quiet --detach "$ref"
pnpm install --frozen-lockfile

# `next build` opens DATABASE_URL while collecting page data. Point it at the
# staging DB: it already exists in WAL mode, whereas a fresh file makes the
# parallel build workers fail with SQLITE_BUSY.
(cd apps/web && DATABASE_URL="$db" NODE_ENV=production pnpm exec next build)

# The service migrates its DB on start.
svc="gui/$(id -u)/com.sprout.web-staging"
if launchctl print "$svc" >/dev/null 2>&1; then
  launchctl kickstart -k "$svc"
  echo "staging now runs $(git log --oneline -1)"
else
  echo "built $(git log --oneline -1); the staging service isn't loaded yet"
fi
