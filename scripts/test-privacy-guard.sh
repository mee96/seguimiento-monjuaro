#!/usr/bin/env bash
# Proves the privacy guard catches what it should: each case builds a throwaway
# git repository with one file and checks the guard's verdict.
set -uo pipefail
GUARD="$(cd "$(dirname "$0")" && pwd)/privacy-guard.sh"
pass=0; fail=0
check() { # expected(block|allow) path
  local dir; dir=$(mktemp -d)
  git -C "$dir" init -q
  mkdir -p "$dir/$(dirname "$2")"; echo "fictitious" > "$dir/$2"
  git -C "$dir" add -A
  if bash "$GUARD" "$dir" >/dev/null 2>&1; then got=allow; else got=block; fi
  if [ "$got" = "$1" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "FAIL: $2 expected $1, got $got"; fi
  rm -rf "$dir"
}
check block registro.xlsx
check block data/diario.ods
check block jobs/hevy_export.csv
check block backups/2027-01-03.age
check block dump.sql.gz
check block exports/medidas.tsv
check block docs/progress-front.jpg
check block docs/img/foto.png
check block frontend/public/foto.png
check block frontend/src/assets/foto.webp
check block IMG_0412.HEIC
check block frontend/.env
check block jobs/.env.local
check allow docs/screenshots/home.png
check allow frontend/src/assets/demo/avatar.png
check allow frontend/public/icons/icon-192.png
check allow jobs/tests/fixtures/hevy_sample.csv
check allow frontend/.env.example
check allow README.md
echo "privacy guard tests: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
