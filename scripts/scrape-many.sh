#!/usr/bin/env bash
# scripts/scrape-many.sh
# Usage:
#   bash scripts/scrape-many.sh "<PROFILE_DIR>"
#
# Env:
#   HEADLESS=0|1   (default 1)
#   FILTER_W2=0|1  (default 0)
#   MAX_PAGES=number (default 12)
# Outputs:
#   outputs/jobs_latest.jsonl (deduped)

set -euo pipefail

PROFILE_DIR="${1:-}"
OUTDIR="outputs"
mkdir -p "$OUTDIR"

# Queries (you can tweak)
QUERIES=(
  "React"
  "full stack developer"
  "java full stack developer"
  "Node.js developer"
  "TypeScript Developer"
  "frontend developer"
  "backend developer"
  "(react OR \"react developer\" OR \"full stack\" OR \"spring boot\") AND (java OR javascript)"
)

TMP_JSONL="$OUTDIR/jobs_tmp.jsonl"
: > "$TMP_JSONL"

# Helper: URL-encode with Node (avoids here-doc arg issues)
urlencode() {
  node -e 'console.log(encodeURIComponent(process.argv[1]))' "$1"
}

for q in "${QUERIES[@]}"; do
  Q_ENC="$(urlencode "$q")"
  URL="https://www.dice.com/jobs?filters.postedDate=ONE&filters.easyApply=true&filters.employmentType=PARTTIME%7CCONTRACTS%7CTHIRD_PARTY&q=$Q_ENC"
  echo "[scrape] → $URL"
  # Inherit HEADLESS/FILTER_W2/MAX_PAGES from the environment
  node scripts/scrape-dice.js "$URL" "$TMP_JSONL" "$PROFILE_DIR"
done

# Deduplicate into the canonical latest file
DEDUP_JSONL="$OUTDIR/jobs_latest.jsonl"
node scripts/dedupe-jsonl.js "$TMP_JSONL" "$DEDUP_JSONL"

echo "[dedupe-jsonl] wrote $DEDUP_JSONL ($(wc -l < "$DEDUP_JSONL") unique)"
