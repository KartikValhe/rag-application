#!/usr/bin/env bash
# infra/deploy.sh
# Pull the latest code from GitHub and apply it to the live server.
# Run on the VM:   cd ~/rag-application/infra && bash deploy.sh
#
# What it does, in order:
#   1. git pull (fast-forward only, so it never makes a merge on the server)
#   2. rebuilds the frontend, but only if something under frontend/ changed
#   3. rebuilds the backend image (cached: a code-only change takes seconds)
#   4. runs database migrations with the NEW image
#   5. restarts only the containers whose image or config changed
#   6. shows status and the last API log lines
# It never deletes volumes, so the database, documents and certificates are safe.
set -euo pipefail
cd "$(dirname "$0")"                                  # always run from infra/
COMPOSE="docker compose -f docker-compose.prod.yml"

# Stop early if .env is missing (make-env.sh was never run here)
[ -f .env ] || { echo "No .env here. Run make-env.sh first." >&2; exit 1; }

echo "== 1. Pulling latest code"
OLD=$(git rev-parse HEAD)                             # commit before the pull
git pull --ff-only
NEW=$(git rev-parse HEAD)                             # commit after the pull

if [ "$OLD" = "$NEW" ] && [ "${1:-}" != "--force" ]; then
  echo "Already up to date ($(git log -1 --oneline)). Nothing to deploy."
  echo "Use 'bash deploy.sh --force' to rebuild anyway."
  exit 0
fi
echo "Deploying: $(git log -1 --oneline)"
git --no-pager log --oneline "$OLD..$NEW" || true     # list the new commits

echo "== 2. Frontend"
if [ "${1:-}" = "--force" ] || ! git diff --quiet "$OLD" "$NEW" -- frontend/; then
  # Full npm ci only when dependencies changed; otherwise just build (faster)
  if [ "${1:-}" = "--force" ] || ! git diff --quiet "$OLD" "$NEW" -- frontend/package.json frontend/package-lock.json; then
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

echo "== 6. Status"
sleep 15                                              # give the API time to load the model
$COMPOSE ps
$COMPOSE logs --tail=8 api
echo "Done. Check https://$(grep '^PLATFORM_DOMAIN=' .env | cut -d= -f2)"
