# Changelog

All notable changes to this project are documented here.
Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [SemVer](https://semver.org/).

## [Unreleased]

### Security
- `.gitignore` blocks files that may hold personal data (spreadsheets, CSV/TSV, backups, dumps, photos) and Supabase CLI state; images only in `docs/screenshots/`, `frontend/src/assets/demo/` and `frontend/public/icons/`.
- *Privacy guard* workflow on every push and pull request: file-type guard with its own tests, and gitleaks with Supabase-specific rules over the full history. Scope and limits in `docs/PRIVACY_GUARD.md`.

### Added
- Project scaffold from `mee96/project-template`.
