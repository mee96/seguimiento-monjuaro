# frontend/

Angular 22 standalone app with a lazy-loaded, static **Hoy** screen at `/`.
It uses fictional text and requires no configuration. PWA support is planned in #6.

## Development

Use Node.js 22.22.3 or later in the 22.x line and npm. Run from `frontend/`:

```sh
npm ci
npm start
```

Open `http://localhost:4200/`. Run checks in a second terminal:

```sh
npm run lint
npm test -- --watch=false
npm run build
```

Tests use Vitest with jsdom. The production build is in `dist/seguimiento/browser/`.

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
