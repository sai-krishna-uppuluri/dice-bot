#!/usr/bin/env bash
set -euo pipefail

LOG_DIR="/home/sai/n8n-local/dice-bot/outputs"
mkdir -p "$LOG_DIR" "outputs/submissions"
STAMP_HMS="$(date +%Y-%m-%dT%H:%M:%S%z)"
RUNLOG="$LOG_DIR/run-$(date +%Y%m%d).log"

# Single-run lock
LOCK="/tmp/dice-bot.daily.lock"
exec 9>"$LOCK"
if ! flock -n 9; then
  echo "[$STAMP_HMS] another run is in progress; exiting." | tee -a "$RUNLOG"
  exit 0
fi

# Ensure node present under systemd (nvm or system install)
if ! command -v node >/dev/null 2>&1; then
  [[ -s "$HOME/.nvm/nvm.sh" ]] && source "$HOME/.nvm/nvm.sh"
fi
if ! command -v node >/dev/null 2>&1; then
  echo "[$STAMP_HMS] ERROR: node not on PATH." | tee -a "$RUNLOG"; exit 1
fi

echo "[$STAMP_HMS] kickoff daily run" | tee -a "$RUNLOG"

# Optional: ensure Docker stack up (n8n/ollama). Safe if not used.
echo "[$STAMP_HMS] docker compose up n8n/ollama" | tee -a "$RUNLOG"
docker compose -f "$HOME/slack/docker-compose.yml" up -d >>"$RUNLOG" 2>&1 || true

cd /home/sai/n8n-local/dice-bot

# -------- Config --------
export OLLAMA_URL="http://localhost:11434"
export LLM_MODEL="llama3:8b"

# Applicant info
export APPLICANT_EMAIL="saikrish9680@gmail.com"
export APPLICANT_PHONE="618-873-5898"
export APPLICANT_NAME="Sai Krishna"     

# Apply behavior
export SKIP_CAPTCHA=1
export APPLY=1
# Flip this to 0 when you want to actually submit:
export SKIP_SUBMIT="${SKIP_SUBMIT:-1}"

PROFILE_DIR="/home/sai/n8n-local/dice-profile-B"
TODAY="$(date +%Y%m%d)"

# 1) Scrape (parallel, headless, with EasyApply + filters already baked in)
echo "[$(date -Is)] scraping (parallel)" | tee -a "$RUNLOG"
bash scripts/scrape-many.sh "$PROFILE_DIR" --fast >>"$RUNLOG" 2>&1

# 2) Apply to each job using the latest Excel (DRY if SKIP_SUBMIT=1)
echo "[$(date -Is)] batch apply (SKIP_SUBMIT=${SKIP_SUBMIT})" | tee -a "$RUNLOG"
# Choose stack label OR a fixed resume path:
export STACK_LABEL="Java Full Stack (React + Spring Boot)"
xvfb-run -a node scripts/apply-from-excel-llm.js outputs/jobs_latest.xlsx "$PROFILE_DIR" "$STACK_LABEL" >>"$RUNLOG" 2>&1

echo "[$(date -Is)] all done" | tee -a "$RUNLOG"
