# supabase/

Database and security for the app, managed with the [Supabase CLI](https://supabase.com/docs/guides/local-development).

> **Evidence only.** The migrations here are a test version of the schema in technical proposal v2 (issue #20), used to check permissions, RLS and integrity on a **local** stack with **synthetic data**. They are not an approved schema and are never applied to the real project until the Product Owner approves decisions P1–P7.

- `config.jsonc` — local stack settings. `auto_expose_new_tables` is `false` (evidence for P1), TOTP is enabled, sign-up stays enabled **locally only** so the tests can create synthetic users.
- `migrations/` — test migrations: default privileges revoked, private history (`change_log`), and the Delivery 1 tables with RLS, `FORCE`, restrictive MFA policies (aal2 and a TOTP under 30 days, decision P2) and composite foreign keys.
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

## What the tests cover

**Partial** means the tests prove what the second column says and nothing more. No check here is complete until the rest has been proven too, and none of it replaces the security gate before real data.

| Check or decision (proposal v2) | Proven here | Still missing | Status |
| :--- | :--- | :--- | :--- |
| 2a Password without TOTP reads and writes nothing | `02_rls`: aal1 reads, updates, deletes and inserts nothing in the 13 tables and the history, with existing rows as positive controls. `api/auth-session`: the same over HTTP on `diary_day` | HTTP matrix on all tables; the frontend's own behaviour | 🟠 Partial |
| 4 RLS, FORCE RLS and grants | `01_catalog`: RLS forced on every table, restrictive MFA policy on all 14 relations, **effective** privileges of anon, authenticated, PUBLIC and history_writer against an allow-list, new tables, views, sequences and functions created in the test get no privileges | The real project's settings (check 4 on the Ireland project is run there, after approval); objects created by `supabase_admin` | 🟠 Partial |
| 5 Isolation between two users | `02_rls`: user B reads, updates, deletes and inserts none of A's rows in the 13 tables and the history; all 8 composite foreign keys reject a link to A's parent, with the exact constraint name. HTTP on `diary_day` | HTTP matrix on all tables; account deletion with both users' data in every table | 🟠 Partial |
| 6 Anonymous access denied | `02_rls`: select and insert denied on the 13 tables, the history view and the history table. HTTP: all 13 tables and the history view | Storage (photos, Delivery 2) | 🟠 Partial |
| P1 Data API permissions | Default privileges revoked and checked on new objects; explicit grants only (`01_catalog`) | Same as check 4 on the real project | 🟠 Partial |
| P2 TOTP under 30 days (approved, option A) | `04_p2_totp_age`: permanent policy on the 13 tables and the history; exact 30-day limit; no `amr`, malformed `amr`, no TOTP entry, timestamp as text, timestamp in the future, several entries, aal1 with a TOTP entry. `api/auth-session`: refresh keeps the TOTP timestamp, a new TOTP renews it | A real session aged 30 days; the remote session itself does not end at 30 days (the policy blocks the data, it does not revoke the session) | 🟠 Partial |
| D4 No silent overwrites (P8, approved) | `07_p8_writes`: no direct update or delete for anyone; `save_change` and `delete_row` require the base version and an operation id, write atomically, return `conflict` with the server row on a stale version, `applied` on a retry of the same operation, and refuse unknown tables and protected columns; B, an old TOTP and anon cannot use them. `api/auth-session`: the same over HTTP | The app's conflict screen and outbox (frontend) | 🟠 Partial |
| D8 History | `02_rls`: A sees her history, aal1, B and anon do not; `03_integrity`: history survives deletion and cascades, users cannot write or delete it; `06_constraints`: deleting A with every table and history filled removes all of A and leaves B's rows and history intact | Retention is for the life of the account (P4, decided); the warning in the app when deleting | 🟠 Partial |
| Integrity (proposal section 8) | `03_integrity`: retries, planned vs administered, no cascade between data tables. `06_constraints`: planned date and administration from the same prescription, prescribed dose copied by the server and kept, non-blank reason for a different dose, administration at most 5 min ahead, valid time zone, one active programme, diary date not in the future in the profile's time zone | Tests against the real project after approval | 🟠 Partial |
| Test quality | `05_negative_controls`: breaking the MFA policy, the TOTP age, the history policy, an anon grant, a TRUNCATE grant or a default privilege is detected by the same probes | Not every protection has a negative control yet | 🟠 Partial |

Checks that need the real project (1, 3, 10, 11, 16), the frontend (17, 19–22) or photos (2b, 7, 8, 9, 18) are not covered here.
