# Privacy guard

This repository is public. It holds code and **fictitious** test data only. Real personal data
(health records, measurements, photos, backups, exports) lives in Supabase and never here.

## What protects the repository

| Layer | What it does | Runs on |
|---|---|---|
| GitHub secret scanning + push protection | Blocks pushes that contain secrets from known providers | GitHub, every push |
| `.gitignore` | Keeps spreadsheets, CSV/TSV, backups, dumps and photos out of `git add` | Local |
| `scripts/privacy-guard.sh` | Fails if a tracked file is a spreadsheet, backup, export, real `.env`, CSV outside `fixtures/` or an image outside the allowed folders | CI, every push to any branch and every PR |
| `scripts/test-privacy-guard.sh` | 19 cases proving the guard blocks and allows what it should | CI, before the guard |
| gitleaks (`.gitleaks.toml`) | Default rules for hundreds of key formats + Supabase rules: `service_role` JWT, `sb_secret_` keys, `sbp_` tokens, Postgres URLs with a password, values for `SUPABASE_SERVICE_ROLE_KEY`, `age` private keys. Scans the full history | CI, every push to any branch and every PR |

Reviewed false alarms of gitleaks are listed one by one in `.gitleaksignore`, by commit, file and line.

Images are allowed only in `docs/screenshots/`, `frontend/src/assets/demo/` (fictitious) and
`frontend/public/icons/` (PWA icons).

## What it does not cover

- **It is pattern matching, not a guarantee.** A secret or a personal value written inside an
  allowed file type (for example a real weight in a `.ts` file) is not detected. Reviews still matter.
- The Supabase **anon key** is public by design; the data is protected by Row Level Security and the
  the check of the Firebase token, not by hiding that key.
- Once something is pushed to a public repository it must be treated as leaked, even if the commit is
  removed: rotate the key and, for personal data, rewrite history and contact GitHub support.

Run it locally before pushing:

```bash
bash scripts/test-privacy-guard.sh && bash scripts/privacy-guard.sh
```
