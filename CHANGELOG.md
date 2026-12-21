# Changelog

All notable changes to this project are documented here.
Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [SemVer](https://semver.org/).

## [Unreleased]

### Added
- Project scaffold from `mee96/project-template`.

### Changed
- Template adapted to the real stack: Angular PWA, Supabase (Frankfurt), Cloudflare Pages and Python jobs; `backend/` replaced by `supabase/` and `jobs/`; CI checks `jobs/` instead of `backend/`; READMEs in EN/ES/CA rewritten for the project, with a *Status* table separating what is done from what is planned.
- CI marks skipped build/test steps with a notice and a run-summary line: it is structural only until the frontend and jobs exist.
- Frontend configuration documented: Angular CLI does not read `.env`; a `set-env.mjs` script (issue #6) will generate a git-ignored environment file.
