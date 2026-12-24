# Changelog

All notable changes to this project are documented here.
Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [SemVer](https://semver.org/).

## [Unreleased]

### Security
- `.gitignore` blocks files that may hold personal data (spreadsheets, CSV/TSV, backups, dumps, photos) and Supabase CLI state; images only in `docs/screenshots/`, `frontend/src/assets/demo/` and `frontend/public/icons/`.
- *Privacy guard* workflow on every push and pull request: file-type guard with its own tests, and gitleaks with Supabase-specific rules over the full history. Scope and limits in `docs/PRIVACY_GUARD.md`.

### Fixed
- Audit of PRs 29 and 31 (issue #36): deleting a diary day with an old version no longer removes sections or symptoms changed by another device; a deleted id cannot be reused by an old pending change; retries are recognised through a ledger of operations and a reused operation id is rejected; a dose reason made only of white space is rejected; the diary time zone test no longer depends on the hour (#35). Second check of those fixes: two deadlocks between concurrent writes are gone (the day is always locked before the row, and a deleted id is retired without a lock that a delete had to wait for), and the privilege tests include MAINTAIN. Limited check of those fixes: a section or symptom whose day is still being created is refused with the foreign key error instead of risking a third deadlock. Local test schema only.
- Independent audit of the sync engine (findings S-01 to S-15): `save_change` and `delete_row` now refuse a session without a recent TOTP with 42501 instead of answering as if the row did not exist (new migration, not yet applied to the real project). In the app, a change is only taken as confirmed, and later changes only moved to the new version, when the answer proves that this change made it; every tab of a user shares one queue order and one sender, and a late answer from another tab can no longer bring back or undo an entry; a day is not deleted before earlier changes to its sections; signing out waits for what was being stored or sent and refuses new changes; nothing is sent once another user is signed in; server error messages and health values are no longer kept or put in request URLs. One regression test per finding. After the limited check: every request carries the token of the session checked to be the owner's; a choice on a conflict is refused if the conflict changed since she saw it; sign-out is shared by every tab and freezes the outbox until she signs out or cancels; a refresh after a 401 is recorded on the entry; a manual retry gets new tries for a missing day; reads go page by page.

### Added
- Sync engine (`frontend/src/app/core/sync/`, #59): every change is stored in a per-user IndexedDB outbox before it is shown as saved on the device, then sent one at a time through `save_change` and `delete_row` with its operation id. Retries keep the same id. Stale, deleted and duplicate rows become conflicts with both versions, and nothing is overwritten or dropped without her choice. Sending pauses without an aal2 session and a TOTP under 30 days. Unit tests, plus an integration test against the local stack in the Database job. No screen is connected yet.
- `RecordsService` (`core/sync/`): the screens read a table from the server with this device's pending changes on top, and get each row's status (synced, on this device, failed or in conflict) and the version to save on. Offline, without a recent TOTP or signed out, it says the server could not be read instead of showing an empty list. What it read stays in memory only, and is dropped when the session ends or another user signs in (`sessionEnded$`).
- HTTP tests can run against the real Supabase project with two synthetic users created beforehand, only when asked for with `SUPABASE_TARGET=real-project`; they check that public sign-up is closed and remove the TOTP factors they enrol. Migration headers no longer call the schema an unapproved evidence schema; applying it to the real project still needs the Product Owner's yes (#54).
- `docs/MVP_SCOPE.md`: MVP scope in two deliveries (1 and 20 January 2027), including the first version of the wellbeing diary, record states and what stays out of scope.
- Project scaffold from `mee96/project-template`.
- Frontend visual base (#32): design tokens, self-hosted Bricolage Grotesque, shared components and responsive navigation with placeholder screens. It replaces the static *Today* screen.
- Sign-in screens (#44): password, TOTP code and set-up of two codes. Every route except `/acceso` and `/estilos` is protected. Tested against a simulated server, not against the real project.
- Session logic (#33): Supabase client, session states, 30-day TOTP limit and route guards. The session is kept in memory on a computer and on the device only in the installed phone app.
- Diary screen (#41) with example data: seven sections and a rolling week. Nothing is saved yet.
- Injection screens (#45) with example data: Registrar menu, injection form, and treatment calendar and history. Real and planned dates are kept apart. Nothing is saved yet.
- Offline session (#48): the app keeps a valid session when there is no network, within the 30-day limit, and loads the Supabase client on demand.
- Frontend environment file (#28): `set-env.mjs` accepts only public values and runs before each start, build and watch.
- Versioned writes (decision P8): users can no longer update or delete rows directly; `save_change` and `delete_row` require the base version, report conflicts with the server row and recognise retries. Local test schema only; the app must use them.
- Delivery 1 constraints in the local test schema (proposal revision 3, 3.2 and 3.5): an administration can only cover a planned date of its own prescription, the prescribed dose is copied by the server, a different dose needs a non-blank reason, no administration more than 5 minutes ahead, valid time zone, one active programme, no diary date in the future. Tested with a full account deletion that leaves a second user intact. Not applied to the real project.
- Local Supabase stack for evidence only (`supabase/config.jsonc`, test migrations, pgTAP and HTTP tests) with synthetic data, and a *Database (Supabase local)* CI job. Gives partial evidence for checks 2a, 4, 5, 6, decisions P1, P2, D4 and D8 and the integrity checks of proposal v2 (what is still missing is listed in `supabase/README.md`); the schema is not approved and nothing is applied to the real project.

### Changed
- READMEs: the Delivery 1 schema is now marked as applied to the real project (23 Dec 2026); still no real data until the remaining security checks pass.
- Supabase region is West EU (Ireland, `eu-west-1`), chosen by the owner instead of Frankfurt; READMEs updated.
- Template adapted to the real stack: Angular PWA, Supabase (Frankfurt), Cloudflare Pages and Python jobs; `backend/` replaced by `supabase/` and `jobs/`; CI checks `jobs/` instead of `backend/`; READMEs in EN/ES/CA rewritten for the project, with a *Status* table separating what is done from what is planned.
- CI marks skipped build/test steps with a notice and a run-summary line. It now lints, builds and tests the frontend; the jobs check stays structural until `jobs/requirements.txt` exists.
- Frontend configuration documented: Angular CLI does not read `.env`; `frontend/scripts/set-env.mjs` generates a git-ignored environment file.
