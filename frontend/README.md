# frontend/

Angular 22 standalone app. The lazy route `/diario` shows seven editable sections and a rolling week in `src/app/features/diary/`. Example entries and incomplete symptoms stay in memory across navigation and reset on reload. The other three destinations share a placeholder in `features/placeholder.ts`. The app shell provides bottom navigation
on phones and tablets and a side rail from 1024 px. Diary examples stay local.

- `/acceso` (lazy password, TOTP verification and two-device setup) and
  `/estilos` are public. The session guard protects `/`, `/diario`, `/registrar`,
  `/cuerpo` and `/tratamiento`. Unknown paths resolve through the guarded home route.
- Inicio offers local sign-out and links back to setup when one verified code
  remains. The app refreshes the session on return to the foreground and leaves
  protected screens when the session is no longer ready.

PWA support is planned in #6.

- `src/styles.scss` defines the C2 colour, spacing, radius and shadow tokens,
  typography, card variants and native button styles. Bricolage Grotesque is
  served locally with its licence in `public/licenses/`.
- `src/app/shared/` contains Icon, ScreenHeader and RecordStatus. Pending delivery
  is an extra indicator displayed alongside a record status.
- Visit `/estilos` directly to review the components, textures and typography
  with sample labels. This temporary page lives in `src/app/features/styles/`
  and should be removed before real use.

## Development

Use Node.js 22.22.3 or later in the 22.x line and npm. Run from `frontend/`:

```sh
npm ci
cp .env.example .env
# Fill in both public values in .env before starting.
npm start
```

Open `http://localhost:4200/`. Run checks in a second terminal:

```sh
npm run lint
npm test -- --watch=false
npm run build
```

Tests run the Node test suite first, then Angular tests with Vitest and jsdom. The production build is in `dist/seguimiento/browser/`.

## Configuration

For local development, `npm start` needs `frontend/.env` unless both variables are
already set in the process environment. On Cloudflare Pages, set them in the build
environment. Process variables take precedence over the file.

- `SUPABASE_URL` must use HTTPS, or HTTP on `localhost` or `127.0.0.1` only.
  Credentials, query strings and fragments are rejected.
- `SUPABASE_ANON_KEY` must be a publishable key or a JWT with the `anon` role.
  The script checks the role without verifying the signature. Never use a secret
  key or a `service_role` JWT. These values can be bundled into the browser app.

Before `npm start`, `npm run build` and `npm run watch`, `npm run set-env` loads
`.env` if present and runs `scripts/set-env.mjs`. It generates the ignored file
`src/environments/environment.generated.ts`. Import `environment` from
`src/environments/environment.ts` to access `supabaseUrl` and `supabaseAnonKey`.
Restart the command after changing the values.

Missing or invalid values stop the command and remove any previous generated file.
Blank values count as missing. Only when `GITHUB_ACTIONS=true` and **both** values
are missing does the script announce and use placeholders (`https://example.invalid`
and `ci-placeholder`) for the build check. Setting `CI=true` alone does not enable them.
