#!/usr/bin/env bash
# Optional cross-review by ChatGPT and Gemini before pushing a PR.
# Requires OPENAI_API_KEY and/or GEMINI_API_KEY: stored in the vault and read over its HTTP API with the caller's OWN token (the vault decides per
# agent and secret id, P0-1), or already in the process's environment when an OUTSIDE launcher put them there (the fleet's agents do not).
# If a key is NOT STORED (the vault answers 404) the reviewer is skipped, and the line says so. Any other answer of the vault (a 403: it refused
# this caller; an error; no answer) is a loud error line ("a vault megtagadta: <id>, HTTP <kod>") and the run ends with exit code 3: a refusal
# is never "not set" (the second opinion used to vanish unnoticed). A key an agent should be able to read is a list line to ask for, per key.
#
# Usage: ./scripts/pre-pr-review.sh [base-ref]
#   base-ref defaults to upstream/main

set -euo pipefail

BASE="${1:-upstream/main}"
INSTALL_DIR="$(cd "$(dirname "$0")/.." && pwd)"
# the calling user's own token if handed out, else the shared one, loudly (P0-1, plan 5.2)
if [ -r "$INSTALL_DIR/scripts/lib/dashboard-token.sh" ]; then
  . "$INSTALL_DIR/scripts/lib/dashboard-token.sh"
  TOKEN_FILE="$(dashboard_token_file "$INSTALL_DIR")"
else
  echo "dashboard-token: scripts/lib/dashboard-token.sh missing, using the shared token" >&2
  TOKEN_FILE="$INSTALL_DIR/store/.dashboard-token"
fi

if [ ! -f "$TOKEN_FILE" ]; then
  echo "[pre-pr-review] Dashboard token not found, skipping cross-review." >&2
  exit 0
fi

DASHBOARD_TOKEN="$(cat "$TOKEN_FILE")"
# Dashboard port: env WEB_PORT, else the install .env, else 3420.
WEB_PORT="${WEB_PORT:-$(grep -E '^WEB_PORT=' "$(dirname "$0")/../.env" 2>/dev/null | head -1 | cut -d= -f2- | tr -d ' "')}"
WEB_PORT="${WEB_PORT:-3420}"
API="http://localhost:${WEB_PORT}/api/vault"

# the ids the vault did not give (anything but 200 or 404): one per line; a file, because get_secret runs in a command substitution
REFUSED_FILE="$(mktemp)"
trap 'rm -f "$REFUSED_FILE"' EXIT

get_secret() {
  local id="$1" env_value out code body
  # the process's own environment first: nothing to ask the vault
  env_value="${!id:-}"
  if [ -n "$env_value" ]; then
    printf '%s' "$env_value"
    return 0
  fi
  # the answer and its status in ONE string, in memory: the body is a secret and must not touch the disk
  out="$(curl -s -w $'\n%{http_code}' -H @<(printf 'Authorization: Bearer %s\n' "$DASHBOARD_TOKEN") "$API/$id" 2>/dev/null)" || out=$'\n000'
  code="${out##*$'\n'}"
  body="${out%$'\n'*}"
  case "$code" in
    200)
      printf '%s' "$body" | python3 -c "import json,sys; d=json.load(sys.stdin); print(d.get('value',''))" 2>/dev/null || true
      ;;
    404)
      echo "[pre-pr-review] $id is not stored in the vault (HTTP 404)." >&2
      ;;
    000)
      echo "[pre-pr-review] a vault nem valaszolt: $id, HTTP 000 (the dashboard is not reachable at $API)" >&2
      echo "$id" >> "$REFUSED_FILE"
      ;;
    *)
      echo "[pre-pr-review] a vault megtagadta: $id, HTTP $code" >&2
      echo "$id" >> "$REFUSED_FILE"
      ;;
  esac
}

# was this id one the vault would not give? (then "not set" would be a lie)
refused() { grep -qxF "$1" "$REFUSED_FILE" 2>/dev/null; }

DIFF="$(git diff "$BASE"...HEAD)"
if [ -z "$DIFF" ]; then
  echo "[pre-pr-review] No diff found against $BASE, nothing to review."
  exit 0
fi

PROMPT="You are a senior software engineer reviewing a pull request. Review the following git diff for correctness, security, and code quality. Be concise and specific. List any real issues found.\n\nDiff:\n\`\`\`\n$DIFF\n\`\`\`"

# --- ChatGPT ---
OPENAI_KEY="$(get_secret OPENAI_API_KEY)"
if [ -n "$OPENAI_KEY" ]; then
  echo ""
  echo "=== ChatGPT Review ==="
  PAYLOAD="$(python3 -c "
import json, sys
prompt = sys.stdin.read()
print(json.dumps({'model': 'gpt-4o', 'messages': [{'role': 'user', 'content': prompt}], 'max_tokens': 1000}))
" <<< "$PROMPT")"
  curl -sf https://api.openai.com/v1/chat/completions \
    -H @<(printf 'Authorization: Bearer %s\n' "$OPENAI_KEY") \
    -H "Content-Type: application/json" \
    -d "$PAYLOAD" \
  | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['choices'][0]['message']['content'])"
elif refused OPENAI_API_KEY; then
  echo "[pre-pr-review] ChatGPT review NOT RUN: the vault would not give OPENAI_API_KEY (see the error above)." >&2
else
  echo "[pre-pr-review] OPENAI_API_KEY is not stored — ChatGPT review skipped."
fi

# --- Gemini ---
GEMINI_KEY="$(get_secret GEMINI_API_KEY)"
if [ -n "$GEMINI_KEY" ]; then
  echo ""
  echo "=== Gemini Review ==="
  PAYLOAD="$(python3 -c "
import json, sys
prompt = sys.stdin.read()
print(json.dumps({'contents': [{'parts': [{'text': prompt}]}]}))
" <<< "$PROMPT")"
  curl -sf "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=$GEMINI_KEY" \
    -H "Content-Type: application/json" \
    -d "$PAYLOAD" \
  | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['candidates'][0]['content']['parts'][0]['text'])"
elif refused GEMINI_API_KEY; then
  echo "[pre-pr-review] Gemini review NOT RUN: the vault would not give GEMINI_API_KEY (see the error above)." >&2
else
  echo "[pre-pr-review] GEMINI_API_KEY is not stored — Gemini review skipped."
fi

# a refusal ends the run non-zero: whoever reads only the exit code sees that a review did not happen
if [ -s "$REFUSED_FILE" ]; then
  echo "[pre-pr-review] $(sort -u "$REFUSED_FILE" | wc -l | tr -d ' ') key(s) the vault would not give: $(sort -u "$REFUSED_FILE" | paste -sd, -). Exit 3." >&2
  exit 3
fi
