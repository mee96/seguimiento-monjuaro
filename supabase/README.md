# supabase/

Database and security for the app, managed with the [Supabase CLI](https://supabase.com/docs/guides/local-development).

> **Delivery 1 schema, applied.** The migrations here are the Delivery 1 schema. They were tested on a **local** stack with **synthetic data** and applied to the real project on 23 December 2026 with the Product Owner's yes. Seeds and tests use synthetic data only: real personal data never goes in this repository.

- `config.jsonc` — local stack settings. `auto_expose_new_tables` is `false` (evidence for P1), TOTP is enabled, sign-up stays enabled **locally only** so the tests can create synthetic users.
- `migrations/` — test migrations: default privileges revoked, private history (`change_log`), and the Delivery 1 tables with RLS, `FORCE`, restrictive access policies (a Google sign-in under 30 days, or aal2 and a TOTP under 30 days) and composite foreign keys.
- `tests/database/` — pgTAP tests run with `supabase test db` (`setup.inc` holds the shared synthetic users and helpers).
- `tests/api/` — HTTP tests against the local Auth server and Data API (Node built-in test runner, no extra libraries). They refuse to run against any host other than `127.0.0.1` or `localhost`.
- `seed.sql` — **fictitious data only**. Real personal data never goes in this repository.

## Run the tests locally

Requires Docker and the Supabase CLI.

```bash
supabase start -x studio,imgproxy,storage-api,realtime,edge-runtime,logflare,vector,supavisor,postgres-meta,mailpit
supabase test db
eval "$(supabase status -o env | grep -E '^(API_URL|ANON_KEY)=')"
SUPABASE_URL=$API_URL SUPABASE_ANON_KEY=$ANON_KEY node --test supabase/tests/api/*.test.mjs
supabase stop
```

The keys printed by `supabase status` belong to the local stack only. Never copy them into a file.

### HTTP tests against the real project

Only after the schema is applied there with the Product Owner's yes, and only with synthetic users. Public sign-up is closed on the real project, so create two users in the dashboard (Authentication, "Auto confirm", `@example.test` addresses, passwords from a password manager). The tests refuse any other URL than `*.supabase.co`, refuse addresses that are not `@example.test`, check that public sign-up is closed (check 1), and remove the TOTP factors they enrol at the end. Deleting the two users afterwards removes their rows and history.

```bash
SUPABASE_TARGET=real-project SUPABASE_URL=https://<ref>.supabase.co SUPABASE_ANON_KEY=<publishable key> \
TEST_USER_A_EMAIL=... TEST_USER_A_PASSWORD=... TEST_USER_B_EMAIL=... TEST_USER_B_PASSWORD=... \
node --test supabase/tests/api/*.test.mjs
```

Type the passwords in your own terminal only. Never put them in a file, a chat or the repository.

## Sign in with Google

Since 30 December 2026 the app signs in with Google only (Product Owner decision; it replaces the TOTP part of P2 and P3). The database looks at the `amr` claim: `oauth` under 30 days old, or aal2 with a TOTP under 30 days old. It cannot tell which provider was used or whether the Google account has two-step verification, so these project settings are part of the protection:

| Setting (Authentication) | Value | Why |
| :--- | :--- | :--- |
| Allow new users to sign up | Off | Any other Google account is refused (`signup_disabled`) and no user is created |
| Confirm email | On | When off, a provider account with an **unverified** address equal to hers is linked to her user |
| Allow manual linking | Off | A password session could otherwise add another Google account to her user |
| Providers | Google only; Email off once her Google sign-in works | Every provider enabled gives the `oauth` method |
| Site URL and redirect URLs | The exact `/acceso` address of the app, no wildcards | The one-time code is only sent there |
| Google Auth Platform, user type | Personal, a web application client | Google itself refuses every account except the one that created the client ([Google's documentation](https://support.google.com/cloud/answer/15549945)). It cannot be changed later |
| Google account | Two-step verification on | It takes the place of the codes |

The user is created in the dashboard with her Google address ("Auto confirm"). The first Google sign-in links to it because the address is verified. The client secret goes only in the Supabase dashboard, never in this repository.

Checked by hand on 30 December 2026 with the real Auth server (v2.199.0) in the local stack and an invented OAuth provider in place of Google: the session is aal1 with `oauth` and reads and inserts; a refresh keeps the timestamp; the same user's password session reads nothing and its insert is refused; another account is refused and creates no user; an unverified equal address is refused with Confirm email on (and linked with it off); an address outside the list is not used; a code does not work with another browser's verifier. The real Google provider is still to be checked on the real project.

## What the tests cover

**Partial** means the tests prove what the second column says and nothing more. No check here is complete until the rest has been proven too, and none of it replaces the security gate before real data.

| Check or decision (proposal v2) | Proven here | Still missing | Status |
| :--- | :--- | :--- | :--- |
| 2a Password without TOTP reads and writes nothing | `02_rls`: aal1 reads, updates, deletes and inserts nothing in the 13 tables and the history, with existing rows as positive controls. `api/auth-session`: the same over HTTP on `diary_day` | HTTP matrix on all tables; the frontend's own behaviour | 🟠 Partial |
| 4 RLS, FORCE RLS and grants | `01_catalog`: RLS forced on every table, restrictive MFA policy on all 15 relations (13 tables, history, operation ledger), **effective** privileges of anon, authenticated, PUBLIC and history_writer against an allow-list, new tables, views, sequences and functions created in the test get no privileges | The real project's settings (check 4 on the Ireland project is run there, after approval); objects created by `supabase_admin` | 🟠 Partial |
| 5 Isolation between two users | `02_rls`: user B reads, updates, deletes and inserts none of A's rows in the 13 tables and the history; all 8 composite foreign keys reject a link to A's parent, with the exact constraint name. HTTP on `diary_day` | HTTP matrix on all tables; account deletion with both users' data in every table | 🟠 Partial |
| 6 Anonymous access denied | `02_rls`: select and insert denied on the 13 tables, the history view and the history table. HTTP: all 13 tables and the history view | Storage (photos, Delivery 2) | 🟠 Partial |
| P1 Data API permissions | Default privileges revoked and checked on new objects; explicit grants only (`01_catalog`) | Same as check 4 on the real project | 🟠 Partial |
| P2 TOTP under 30 days (approved, option A) | `04_p2_totp_age`: permanent policy on the 13 tables and the history; exact 30-day limit; no `amr`, malformed `amr`, no TOTP entry, timestamp as text, timestamp in the future, several entries, aal1 with a TOTP entry. `api/auth-session`: refresh keeps the TOTP timestamp, a new TOTP renews it | A real session aged 30 days; the remote session itself does not end at 30 days (the policy blocks the data, it does not revoke the session) | 🟠 Partial |
| Google sign-in under 30 days (replaces the codes) | `09_google_sign_in`: the same access matrix as P2 with `oauth` at aal1 on the 13 tables and the history, exact limit, malformed and future timestamps, password only, and the write functions. By hand: see "Sign in with Google" | The real Google provider and the project settings above; a real session aged 30 days | 🟠 Partial |
| D4 No silent overwrites (P8, approved) | `07_p8_writes` and `08_audit_fixes`: no direct update or delete for anyone; `save_change` and `delete_row` require a base version of 1 or more and an operation id, write atomically, return `conflict` with the server row on a stale version; a diary day and its sections and symptoms are one unit (a child change bumps the day, so a stale day delete is a conflict); a deleted id cannot be re-created; a ledger of operations (a hash of the changes, never their content) returns `applied` for the same operation even after later changes and rejects the same id for anything else; positive saves on all 13 tables and deletes on the 9 that allow them, and with the right version user B, aal1 and an old TOTP are still stopped. `api/auth-session`: concurrent saves and concurrent retries, deletes with conflict, retry and another user. `concurrency/lock-order`: with separate database sessions in a fixed order, editing and inserting a section or symptom in the same slot, and deleting a day while its id or a child's id is inserted again, end without a deadlock, also when the day is still being created as the insert starts (an insert whose day cannot be locked is refused with the foreign key error, 23503, and the app retries; the app's write paths lock the day first and then the row; deleting the account at the same moment as an insert of a section or symptom can still abort one of them with 40P01, a known and accepted risk with no silent loss) | The app's conflict screen and outbox (frontend) | 🟠 Partial |
| D8 History | `02_rls`: A sees her history, aal1, B and anon do not; `03_integrity`: history survives deletion and cascades, users cannot write or delete it; `06_constraints`: deleting A with every table and history filled removes all of A and leaves B's rows and history intact | Retention is for the life of the account (P4, decided); the warning in the app when deleting | 🟠 Partial |
| Integrity (proposal section 8) | `03_integrity`: retries, planned vs administered, no cascade between data tables. `06_constraints`: planned date and administration from the same prescription, prescribed dose copied by the server and kept, a reason with at least one visible character for a different dose (tabs and line breaks alone are rejected), administration at most 5 min ahead, valid time zone, one active programme, diary date not in the future in the profile's time zone | Tests against the real project after approval | 🟠 Partial |
| Test quality | `05_negative_controls`: breaking the MFA policy, the TOTP age, the history policy, an anon grant, a TRUNCATE or MAINTAIN grant, a default privilege, the diary day touch, the reuse guard, the operation ledger or the empty `search_path` of a write function is detected by the same probes. Every preparation step in `06_constraints` checks its result, and the account deletion compares B's rows and history by content | Not every protection has a negative control yet | 🟠 Partial |

Checks that need the real project (1, 3, 10, 11, 16), the frontend (17, 19–22) or photos (2b, 7, 8, 9, 18) are not covered here.
