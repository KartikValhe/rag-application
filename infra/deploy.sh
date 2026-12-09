#!/usr/bin/env bash
# infra/deploy.sh
# Pull the latest code from GitHub and apply it to the live server.
# Run on the VM:   cd ~/rag-application/infra && bash deploy.sh
#   bash deploy.sh --force   = rebuild everything even if nothing looks new
#
# What it does, in order:
#   1. git pull (fast-forward only, so it never makes a merge on the server)
#   2. rebuilds the frontend, but only if something under frontend/ changed since the LAST DEPLOY
#   3. rebuilds the backend image (cached: a code-only change takes seconds)
#   4. runs database migrations with the NEW image
#   5. restarts only the containers whose image or config changed
#   6. shows status and the last API log lines
# "Last deploy" is remembered in .git/last_deployed, so it works even if you ran a manual
# `git pull` first. A deploy that fails halfway is NOT remembered, so the next run redoes it.
# It never deletes volumes, so the database, documents and certificates are safe.
set -euo pipefail
cd "$(dirname "$0")"                                  # always run from infra/
COMPOSE="docker compose -f docker-compose.prod.yml"
FORCE="${1:-}"

# Stop early if .env is missing (make-env.sh was never run here)
[ -f .env ] || { echo "No .env here. Run make-env.sh first." >&2; exit 1; }

MARK="$(git rev-parse --git-dir)/last_deployed"       # the commit that is live right now
echo "== 1. Pulling latest code"
git pull --ff-only
NEW=$(git rev-parse HEAD)
OLD=$(cat "$MARK" 2>/dev/null || true)                # empty on the very first run

# No marker yet = we don't know what is live, so do a full deploy
[ -z "$OLD" ] && FORCE="--force"

if [ "$OLD" = "$NEW" ] && [ "$FORCE" != "--force" ]; then
  echo "Live site is already at $(git log -1 --oneline). Nothing to deploy."
  echo "Use 'bash deploy.sh --force' to rebuild anyway."
  exit 0
fi
echo "Deploying: $(git log -1 --oneline)"
[ -n "$OLD" ] && git --no-pager log --oneline "$OLD..$NEW" || true   # list the new commits

# Did files in these paths change since the last deploy?
changed() { [ "$FORCE" = "--force" ] || ! git diff --quiet "$OLD" "$NEW" -- "$@"; }

echo "== 2. Frontend"
if changed frontend/; then
  # Full npm ci only when dependencies changed; otherwise just build (faster)
  if changed frontend/package.json frontend/package-lock.json; then
    STEP="npm ci && npm run build"
  else
    STEP="npm run build"
  fi
  echo "Running: $STEP"
  docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
    -v "$PWD/../frontend:/app" -w /app node:22 sh -c "$STEP"
  [ -f ../frontend/dist/index.html ] || { echo "Frontend build failed: no dist/index.html" >&2; exit 1; }
else
  echo "No frontend changes, skipping build."
fi

echo "== 3. Building backend image"
$COMPOSE build api worker

echo "== 4. Database migrations"
$COMPOSE run --rm api alembic upgrade head

echo "== 5. Restarting changed services"
$COMPOSE up -d                                        # recreates only what changed

echo "$NEW" > "$MARK"                                 # remember: this commit is now live

echo "== 6. Status"
sleep 15                                              # give the API time to load the model
$COMPOSE ps
$COMPOSE logs --tail=8 api
echo "Done. Check https://$(grep '^PLATFORM_DOMAIN=' .env | cut -d= -f2)"
