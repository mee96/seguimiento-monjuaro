# frontend/

Angular PWA. Not scaffolded yet: it is created in issue #6.

## Configuration (planned in #6)

Angular CLI does not load `.env` files the way Vite does, so `import.meta.env` and
`process.env` are **not** available in the app. The mechanism will be:

1. `frontend/scripts/set-env.mjs` reads `SUPABASE_URL` and `SUPABASE_ANON_KEY` from the
   process environment and fails if one is missing.
2. It writes `src/environments/environment.generated.ts` (git-ignored), which
   `environment.ts` re-exports.
3. `package.json` runs it before every start and build:
   `"prestart": "node --env-file-if-exists=.env scripts/set-env.mjs"`,
   `"prebuild": "node scripts/set-env.mjs"`.
4. Locally the values come from `frontend/.env` (Node's `--env-file` flag, no extra
   dependency). On Cloudflare Pages they are build environment variables.

Only public values go through this path. The `service_role` key never reaches the frontend.
