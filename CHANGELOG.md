# Changelog

All notable changes to this project are documented here.
Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [SemVer](https://semver.org/).

## [Unreleased]

### Security
- `.gitignore` blocks files that may hold personal data (spreadsheets, CSV, backups, photos, dumps) and Supabase CLI state.
- *Privacy guard* workflow fails on those files, a committed `.env` or a Supabase service key.

### Added
- Project scaffold from `mee96/project-template`.
