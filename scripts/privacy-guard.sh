#!/usr/bin/env bash
# Privacy guard: fails if tracked files may contain personal data.
# Usage: scripts/privacy-guard.sh [repo-dir]   (defaults to the current directory)
# Runs in CI on every push and pull request, and can be run locally before a push.
# It is a safety net for file types, not a full data-loss-prevention tool.
set -euo pipefail
cd "${1:-.}"

# Folders where images are allowed: screenshots for the README, fictitious demo
# assets and the PWA icons. Nothing else.
ALLOWED_IMAGES='^(docs/screenshots/|frontend/src/assets/demo/|frontend/public/icons/)'

files=$(git ls-files)
fail=0
report() { echo "::error::$1"; printf '%s\n' "$2" | sed 's/^/  /'; fail=1; }

bad=$(printf '%s\n' "$files" | grep -Ei '\.(xlsx|xlsm|xls|ods|numbers|age|dump|bak|heic|heif)$|\.sql\.gz$|(^|/)(backups|exports)/' || true)
[ -n "$bad" ] && report "Spreadsheets, backups or exports must not be committed:" "$bad"

csv=$(printf '%s\n' "$files" | grep -Ei '\.(csv|tsv)$' | grep -Ev '(^|/)fixtures/' || true)
[ -n "$csv" ] && report "CSV/TSV files are only allowed inside a fixtures/ folder (fictitious data):" "$csv"

img=$(printf '%s\n' "$files" | grep -Ei '\.(jpe?g|png|gif|webp|bmp|tiff?)$' | grep -Ev "$ALLOWED_IMAGES" || true)
[ -n "$img" ] && report "Images are only allowed in docs/screenshots/, frontend/src/assets/demo/ and frontend/public/icons/:" "$img"

envs=$(printf '%s\n' "$files" | grep -E '(^|/)\.env(\..+)?$' | grep -Ev '\.env\.example$' || true)
[ -n "$envs" ] && report "Real .env files must not be committed:" "$envs"

if [ "$fail" -ne 0 ]; then exit 1; fi
echo "Privacy guard: no forbidden files."
