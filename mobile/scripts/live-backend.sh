#!/usr/bin/env bash
# Starts a THROWAWAY FinMonitor backend for the live tests (__tests__/live-*.test.tsx).
# Everything it writes stays in one temp folder: the SQLite database, the JWT key, USER_MODELS_DIR and UPLOADS_DIR
# (per-user prediction models; the default would be the REAL backend/artifacts/budget_predictor).
#
#   bash scripts/live-backend.sh [folder] > live.env &   then: eval "$(grep '^export' live.env)"; npx jest live-
# Without [folder] a mktemp folder is used and deleted (server stopped) on exit / Ctrl+C / TERM.
set -euo pipefail

# A folder we create is ours to delete on exit; a folder passed in is the caller's (kept for inspection).
if [ -n "${1:-}" ]; then DIR="$1"; OWN_DIR=0; else DIR="$(mktemp -d)"; OWN_DIR=1; fi
PORT="${PORT:-8765}"
mkdir -p "$DIR/user_models" "$DIR/uploads"
# pwd -W gives a Windows path under Git Bash (Node and Python need it); plain pwd elsewhere.
DIR="$(cd "$DIR" && (pwd -W 2>/dev/null || pwd))"
BACKEND="$(cd "$(dirname "$0")/../../backend" && (pwd -W 2>/dev/null || pwd))"
PY="$BACKEND/.venv/Scripts/python"; [ -x "$PY" ] || [ -x "$PY.exe" ] || PY="$BACKEND/.venv/bin/python"
SECRET="$("$PY" -c 'import secrets; print(secrets.token_urlsafe(48))')"
DB="sqlite:///$DIR/e2e.db"

cat <<EOF
# Throwaway backend in $DIR (database, key and user models never touch backend/).
export LIVE_API_URL="http://127.0.0.1:$PORT"
export LIVE_JWT_SECRET="$SECRET"
export LIVE_USER_MODELS_DIR="$DIR/user_models"
export LIVE_UPLOADS_DIR="$DIR/uploads"
export LIVE_DATABASE_URL="$DB"
export LIVE_BACKEND_DIR="$BACKEND"
EOF

cd "$BACKEND"
# Scripted tests log in and generate far more often than a person: raise the per-minute limits for
# this disposable server only (production keeps its own settings).
DATABASE_URL="$DB" SECRET_KEY="$SECRET" USER_MODELS_DIR="$DIR/user_models" UPLOADS_DIR="$DIR/uploads" ENVIRONMENT=development EMAIL_VERIFICATION_REQUIRED=false \
CORS_ORIGINS="http://localhost:8081,http://localhost:5174" \
RATE_LIMIT_AUTH_PER_MINUTE=200 RATE_LIMIT_CLASSIFY_PER_MINUTE=300 RATE_LIMIT_FEEDBACK_PER_MINUTE=300 \
RATE_LIMIT_IMPORT_PER_MINUTE=200 RATE_LIMIT_IMPORT_PREVIEW_PER_MINUTE=200 RATE_LIMIT_GENERATE_PER_MINUTE=100 \
RATE_LIMIT_REVIEW_PER_MINUTE=300 \
"$PY" -m uvicorn app.main:app --host 127.0.0.1 --port "$PORT" &
SERVER=$!
cleanup() {
  kill "$SERVER" 2>/dev/null || true
  wait "$SERVER" 2>/dev/null || true
  if [ "$OWN_DIR" = 1 ]; then rm -rf "$DIR"; fi
}
trap cleanup EXIT INT TERM
wait "$SERVER"
