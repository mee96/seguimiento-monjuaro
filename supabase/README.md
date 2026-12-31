# supabase/

Database and security for the app, managed with the [Supabase CLI](https://supabase.com/docs/guides/local-development).

> **Delivery 1 schema, applied.** The migrations here are the Delivery 1 schema. They were tested on a **local** stack with **synthetic data** and applied to the real project on 23 December 2026 with the Product Owner's yes. Seeds and tests use synthetic data only: real personal data never goes in this repository.
>
> `20261230160000_firebase_accounts` is **not applied** to the real project yet.

Accounts live in Firebase Authentication, not here (30 December 2026; it replaces decisions P2 and P3, with their TOTP codes). `request.prepare()` runs before every request of the Data API: it accepts only a token of this Firebase project, from a password or Google sign-in, and puts the id of its account where `auth.uid()` reads it. Storage and Realtime do not run it: they need their own rule before they are used (photos, Delivery 2).

- `config.jsonc` — local stack settings. `auto_expose_new_tables` is `false` (evidence for P1).
- `migrations/` — test migrations: default privileges revoked, private history (`change_log`), and the Delivery 1 tables with RLS, `FORCE`, restrictive policies that ask for a Firebase account (their names still say `mfa`) and composite foreign keys.
- `tests/database/` — pgTAP tests run with `supabase test db` (`setup.inc` holds the shared synthetic users and helpers).
- `tests/api/` — HTTP tests against the local Data API, with tokens shaped like Firebase's and signed with the local key (Node built-in test runner, no extra libraries). They refuse to run against any host other than `127.0.0.1` or `localhost`.
- `seed.sql` — **fictitious data only**. Real personal data never goes in this repository.

## Run the tests locally

Requires Docker and the Supabase CLI.

```bash
supabase start -x studio,imgproxy,storage-api,realtime,edge-runtime,logflare,vector,supavisor,postgres-meta,mailpit
supabase test db
eval "$(supabase status -o env | grep -E '^(API_URL|ANON_KEY|JWT_SECRET)=')"
SUPABASE_URL=$API_URL SUPABASE_ANON_KEY=$ANON_KEY SUPABASE_JWT_SECRET=$JWT_SECRET node --test supabase/tests/api/*.test.mjs
supabase stop
```

The keys printed by `supabase status` belong to the local stack only. Never copy them into a file.

### HTTP tests against the real project

Only after the migrations are applied there with the Product Owner's yes. The tests register two `@example.test` users in Firebase with random passwords and delete both, with their rows, at the end. They refuse any other URL than `*.supabase.co`. The three values are public.

```bash
SUPABASE_TARGET=real-project SUPABASE_URL=https://<ref>.supabase.co SUPABASE_ANON_KEY=<publishable key> \
FIREBASE_API_KEY=<apiKey of firebase-config.ts> node --test supabase/tests/api/*.test.mjs
```

## What the tests cover

**Partial** means the tests prove what the second column says and nothing more. No check here is complete until the rest has been proven too, and none of it replaces the security gate before real data.

| Check or decision (proposal v2) | Proven here | Still missing | Status |
| :--- | :--- | :--- | :--- |
| 2a Only a Firebase account reads and writes | `02_rls` and `09_firebase_accounts`: a session of Supabase Auth, a token of another Firebase project, another sign-in method or a token without its claims reads and writes nothing, with existing rows as positive controls. `api/auth-session`: the same over HTTP | Tokens signed by the real Firebase; the real project | 🟠 Partial |
| 4 RLS, FORCE RLS and grants | `01_catalog`: RLS forced on every table, restrictive access policy on all 15 relations (13 tables, history, operation ledger), **effective** privileges of anon, authenticated, PUBLIC and history_writer against an allow-list, new tables, views, sequences and functions created in the test get no privileges | The real project's settings (check 4 on the Ireland project is run there, after approval); objects created by `supabase_admin` | 🟠 Partial |
| 5 Isolation between two users | `02_rls`: user B reads, updates, deletes and inserts none of A's rows in the 13 tables and the history; all 8 composite foreign keys reject a link to A's parent, with the exact constraint name. HTTP on `diary_day` | HTTP matrix on all tables; account deletion with both users' data in every table | 🟠 Partial |
| 6 Anonymous access denied | `02_rls`: select and insert denied on the 13 tables, the history view and the history table. HTTP: all 13 tables and the history view | Storage (photos, Delivery 2) | 🟠 Partial |
| P1 Data API permissions | Default privileges revoked and checked on new objects; explicit grants only (`01_catalog`) | Same as check 4 on the real project | 🟠 Partial |
| P2 TOTP under 30 days | Replaced on 30 December 2026: the codes were dropped and the session has no time limit. `09_firebase_accounts` covers what took its place, and that sessions opened before the owner of an address came in with Google stop working | The same on the real project | 🟠 Partial |
| D4 No silent overwrites (P8, approved) | `07_p8_writes` and `08_audit_fixes`: no direct update or delete for anyone; `save_change` and `delete_row` require a base version of 1 or more and an operation id, write atomically, return `conflict` with the server row on a stale version; a diary day and its sections and symptoms are one unit (a child change bumps the day, so a stale day delete is a conflict); a deleted id cannot be re-created; a ledger of operations (a hash of the changes, never their content) returns `applied` for the same operation even after later changes and rejects the same id for anything else; positive saves on all 13 tables and deletes on the 9 that allow them, and with the right version user B and a session without an account are still stopped. `api/auth-session`: concurrent saves and concurrent retries, deletes with conflict, retry and another user. `concurrency/lock-order`: with separate database sessions in a fixed order, editing and inserting a section or symptom in the same slot, and deleting a day while its id or a child's id is inserted again, end without a deadlock, also when the day is still being created as the insert starts (an insert whose day cannot be locked is refused with the foreign key error, 23503, and the app retries; the app's write paths lock the day first and then the row; deleting the account at the same moment as an insert of a section or symptom can still abort one of them with 40P01, a known and accepted risk with no silent loss) | The app's conflict screen and outbox (frontend) | 🟠 Partial |
| D8 History | `02_rls`: A sees her history; B, anon and a session without an account do not; `03_integrity`: history survives deletion and cascades, users cannot write or delete it; `06_constraints`: deleting A with every table and history filled removes all of A and leaves B's rows and history intact | Retention is for the life of the account (P4, decided); the warning in the app when deleting | 🟠 Partial |
| Integrity (proposal section 8) | `03_integrity`: retries, planned vs administered, no cascade between data tables. `06_constraints`: planned date and administration from the same prescription, prescribed dose copied by the server and kept, a reason with at least one visible character for a different dose (tabs and line breaks alone are rejected), administration at most 5 min ahead, valid time zone, one active programme, diary date not in the future in the profile's time zone | Tests against the real project after approval | 🟠 Partial |
| Test quality | `05_negative_controls`: breaking the access policy, the history policy, an anon grant, a TRUNCATE or MAINTAIN grant, a default privilege, the diary day touch, the reuse guard, the operation ledger or the empty `search_path` of a write function is detected by the same probes. Every preparation step in `06_constraints` checks its result, and the account deletion compares B's rows and history by content | Not every protection has a negative control yet | 🟠 Partial |

Checks that need the real project (1, 3, 10, 11, 16), the frontend (17, 19–22) or photos (2b, 7, 8, 9, 18) are not covered here.
