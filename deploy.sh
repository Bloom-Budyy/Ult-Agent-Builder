#!/usr/bin/env bash
# One-paste deploy for Path A (Docker Compose): clones your repo, writes .env, brings up server+client,
# generates a JWT for the protected API, and prints your deployment URL and test commands.

set -euo pipefail

# --- Preconditions -------------------------------------------------------------
need() { command -v "$1" >/dev/null 2>&1 || { echo "Missing dependency: $1" >&2; exit 1; }; }
for bin in git docker openssl curl; do need "$bin"; done

# --- Inputs -------------------------------------------------------------------
read -rp "Git repo URL (e.g., https://github.com/OWNER/REPO.git): " GIT_REPO
: "${GIT_REPO:?repo URL is required}"

read -rp "Branch [main]: " BRANCH; BRANCH="${BRANCH:-main}"

read -rp "Install directory [/opt/ai-app]: " TARGET_DIR; TARGET_DIR="${TARGET_DIR:-/opt/ai-app}"

read -rp "Public domain (e.g., app.example.com) [blank = local only]: " DOMAIN
if [[ -n "${DOMAIN}" ]]; then CORS_ORIGIN="https://${DOMAIN}"; else CORS_ORIGIN="http://localhost:8080"; fi

read -srp "OpenAI Project API key (sk-proj-...): " OPENAI_API_KEY; echo
[[ "$OPENAI_API_KEY" =~ ^sk-proj- ]] || { echo "ERROR: Use a Project API key starting with sk-proj-"; exit 1; }

read -rp "OpenAI webhook signing secret (whsec_..., optional): " OPENAI_WEBHOOK_SECRET || true

# --- Prepare host dir ---------------------------------------------------------
sudo mkdir -p "$TARGET_DIR"
sudo chown "$USER":"$USER" "$TARGET_DIR"
if [[ -d "$TARGET_DIR/.git" ]]; then
  git -C "$TARGET_DIR" fetch origin "$BRANCH"
  git -C "$TARGET_DIR" checkout "$BRANCH"
  git -C "$TARGET_DIR" reset --hard "origin/$BRANCH"
else
  git clone --branch "$BRANCH" "$GIT_REPO" "$TARGET_DIR"
fi
cd "$TARGET_DIR"

# Sanity check
[[ -f docker-compose.yml || -f docker-compose.yaml ]] || { echo "ERROR: docker-compose.yml not found in repo root"; exit 1; }

# --- Secrets and env ----------------------------------------------------------
APP_JWT_SECRET="$(openssl rand -hex 32)"
PORT="8787"
REDIS_URL="redis://redis:6379"

cat > .env <<ENVVARS
# --- server ---
OPENAI_API_KEY=${OPENAI_API_KEY}
OPENAI_WEBHOOK_SECRET=${OPENAI_WEBHOOK_SECRET}
APP_JWT_SECRET=${APP_JWT_SECRET}
PORT=${PORT}
CORS_ORIGIN=${CORS_ORIGIN}
REDIS_URL=${REDIS_URL}

# --- client ---
VITE_API_BASE=/
VITE_REQUIRE_JWT=false
ENVVARS

# --- Compose up ---------------------------------------------------------------
docker compose up --build -d

# --- Wait for server health ---------------------------------------------------
HEALTH_URL="http://localhost:${PORT}/healthz"
printf "Waiting for server health at %s" "$HEALTH_URL"
for i in {1..30}; do
  if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then echo " — OK"; break; fi
  printf "."; sleep 2
  [[ "$i" -eq 30 ]] && { echo " — timeout"; exit 1; }
done

# --- Generate a JWT for testing (HS256) ---------------------------------------
b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
HEADER='{"alg":"HS256","typ":"JWT"}'
EXP=$(( $(date +%s) + 12*60*60 ))
PAYLOAD=$(printf '{"sub":"deploy-user","scope":["read","write"],"exp":%d}' "$EXP")
H64=$(printf '%s' "$HEADER" | b64url)
P64=$(printf '%s' "$PAYLOAD" | b64url)
SIG=$(printf '%s.%s' "$H64" "$P64" | openssl dgst -binary -sha256 -hmac "$APP_JWT_SECRET" | b64url)
JWT="${H64}.${P64}.${SIG}"

# --- Output summary -----------------------------------------------------------
if [[ -n "${DOMAIN}" ]]; then
  APP_URL="http://${DOMAIN}"
  API_BASE="http://${DOMAIN}/api"
else
  APP_URL="http://localhost:8080"
  API_BASE="http://localhost:${PORT}/api"
fi

cat <<SUMMARY

Deployment ready.

App URL:
  ${APP_URL}

Server health:
  curl -fsS ${API_BASE/\/api/}/healthz

JWT for protected API (valid ~12h):
  ${JWT}

Smoke test (create a thread):
  curl -fsS ${API_BASE}/assistants/threads \
    -H 'Content-Type: application/json' \
    -H 'Authorization: Bearer ${JWT}' \
    -d '{"messages":[{"role":"user","content":"hi"}]}' | jq .

Webhook (optional, set in OpenAI dashboard):
  ${APP_URL}/api/webhooks/openai
  Then put the whsec in .env (OPENAI_WEBHOOK_SECRET) and:
    docker compose restart server

Rotate key:
  Edit .env → update OPENAI_API_KEY, then:
    docker compose restart server

Notes:
- Do NOT commit .env to Git.
- For HTTPS, terminate TLS in front of the client container and set CORS_ORIGIN=https://YOUR_DOMAIN, then:
    docker compose restart

SUMMARY
