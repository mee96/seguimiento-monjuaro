# supabase/

Database and security for the app, managed with the [Supabase CLI](https://supabase.com/docs/guides/local-development).

> **Evidence only.** The migrations here are a test version of the schema in technical proposal v2 (issue #20), used to check permissions, RLS and integrity on a **local** stack with **synthetic data**. They are not an approved schema and are never applied to the real project until the Product Owner approves decisions P1–P7.

- `config.jsonc` — local stack settings. `auto_expose_new_tables` is `false` (evidence for P1), TOTP is enabled, sign-up stays enabled **locally only** so the tests can create synthetic users.
- `migrations/` — test migrations: default privileges revoked, private history (`change_log`), and the Delivery 1 tables with RLS, `FORCE`, restrictive `aal2` policies and composite foreign keys.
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

| Gate check (proposal v2) | Where |
| :--- | :--- |
| 2a Password without TOTP reads and writes nothing | `02_rls`, `api/auth-session` |
| 4 RLS, FORCE RLS and grants | `01_catalog` |
| 5 Isolation between two users, composite foreign keys | `02_rls`, `api/auth-session` |
| 6 Anonymous access denied | `02_rls`, `api/auth-session` |
| Integrity: retries, stale versions, planned vs administered, history, account deletion | `03_integrity` |
| P2 option A: TOTP age in the token | `04_p2_totp_age`, `api/auth-session` |

Checks that need the real project (1, 3, 10, 11, 16), the frontend (17, 19–22) or photos (2b, 7, 8, 9, 18) are not covered here.
