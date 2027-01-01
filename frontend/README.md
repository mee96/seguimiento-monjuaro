# frontend/

Angular 22 standalone app. The lazy route `/diario` shows seven editable sections with a rolling week (Hoy) and a monthly view (Mes) in `src/app/features/diary/`. Mes shows section counts, actual injection times and a summary that opens the selected day in Hoy. The lazy screens in `src/app/features/body/` show grouped weigh-ins, scale estimates and the calculated baseline at `/cuerpo`. Add or edit weigh-ins at `/registrar/peso`. The same body screen shows nine tape measurement zones with independent histories and calculated baselines. At `/registrar/medidas` you can enter or correct measurements for one or more zones on a local calendar day. The app shell provides bottom navigation
on phones and tablets and a side rail from 1024 px.

- Diario reads `diary_day`, `diary_section` and `diary_symptom` independently
  of the other screens. It retries the three reads once if a child has no day.
  The editor, week, month and Inicio counts require a complete session read.
  Calendar dates stay local. Once loaded, the diary also works offline.
- Each section stores changes in the outbox after two idle seconds, on leaving
  the editor or when the app goes into the background. Hecho closes the editor.
  Changes for a day run in order. Only changed fields and rows are queued.
  Removing a section leaves its day and other sections intact.
- Incomplete symptoms stay in memory. Leaving asks for confirmation. A failed
  device write keeps the draft for retry. The section shows its worst sync
  status. Rejected changes and conflicts block editing until resolved.
  Elegir versión compares diary days, sections and symptoms, including duplicates.

- Cuerpo renders two SVG charts once each respective store has completed a read.
  They share a temporary calendar range ending today in the app time zone.
  Weight uses actual instants and excludes repeats. Measurements use calendar
  days for one zone at a time. If same-day records disagree, the history keeps
  both and the chart omits that day with an explanation. Hollow markers show
  historical entries. Above 60 points only the selected and historical markers
  remain. Use Anterior and Siguiente to read each point with the keyboard.

- Medidas loads `measurement_zone` and `measurement_value` independently of weight
  and treatment. The form, monthly count, latest values and baselines require
  a complete read in this session. You can then save offline. The outbox
  creates a missing zone before its first value and reuses pending zones.
  Only the nine supported name and side pairs appear. Calendar days stay
  unchanged across time zones. Corrections send only `value_cm` after you
  choose Corregir. Cuerpo shows pending changes and links to version selection.

- The weight card in Inicio, Cuerpo and Peso read `body_reading` and `device`
  together, independently of treatment. With a ready session you can add a
  weigh-in even after starting offline. A repeat needs a known earlier first
  reading on that local day. The baseline, latest weight, comparisons and
  empty history wait for a complete read in the current session.
- The oldest active gym scale is reused. If none is known, the outbox queues
  the scale before the reading. Separate scales created offline keep their
  identities. Editing sends only changed columns and keeps the original instant
  when its displayed date and time are unchanged.
- Open forms keep the version they started from. Only consecutive confirmations
  proved to belong to this device advance it. This applies to every row in
  a replacement, including the planned dates selected for cancellation.
- Inicio and conflicting rows link to `/sincronizacion/conflictos`. The protected
  screen compares the local patch over the server snapshot with that snapshot.
  Choosing the local change queues it for sending. Discarding a local change
  requires confirmation and uses the revision shown. Rejected changes can
  also be discarded from their row unless other changes depend on them.
  Tabs notify each other without transferring record values. The screen also handles duplicate zones and duplicate measurements for the same day.

- The lazy screens in `src/app/features/treatment/` provide the Registrar menu,
  injection form, Tratamiento calendar and history. At `/tratamiento/pauta` you
  can create, correct or replace prescriptions. At `/tratamiento/fechas`
  you can review dates before adding them, add individual dates, cancel or
  restore them. The injection form keeps the
  actual instant and its IANA time zone separate from the planned calendar
  date. Adding or editing an injection never moves a planned date.
- Treatment, the Inicio header and the Mes injection badges use one session-only
  snapshot of prescriptions, planned dates and administrations. A complete
  server read is required before entering data. After that, saving works offline
  until the app closes. Reopening offline cannot recover the previous server
  snapshot. Only the sync outbox persists local changes.
- Guardar confirms storage on this device. Pending, failed and conflicting rows
  remain visible. Retry rejected changes from the row. When local storage fails,
  keep the form open and retry to resume at the first unfinished operation.
  Replacing a prescription queues any selected cancellations, shortens the
  previous range if needed and makes the insert depend on that change.
- Without upcoming planned dates, Inicio, Inyección and Tratamiento point to
  `/tratamiento/fechas`, which opens with twelve dates counted from the start of
  the prescription. They never follow the last injection and nothing is stored
  until she saves them.
- Inicio, Tu cuenta and Acceso share the sign-out flow. A ready session first gives
  pending sends up to ten seconds. The outbox then pauses and reads the final
  list, including rejected changes and conflicts. The dialog shows only
  record types, timestamps and status. Stay signed in, retry delivery, open
  the version chooser for conflicts or type BORRAR to discard the entire
  list. An unreadable queue keeps the session open. After deletion, retrying
  a failed local sign-out does not repeat the deletion.
- `src/app/shared/month-grid.ts` renders selectable days with caller-provided
  labels and marks. It switches to a list when space is limited.

- `/acceso`, `/registro`, `/privacidad` and
  `/estilos` are public. The session guard protects `/`, `/diario`, `/registrar`,
  `/registrar/inyeccion`, `/registrar/peso`, `/registrar/medidas`, `/cuerpo`, `/cuenta` and `/tratamiento` including
  its child screens. Unknown paths resolve through the guarded home route.
- The lazy home screen in `src/app/features/home/` summarises connected treatment, weight, measurement and diary data. Only its header moves, respecting reduced motion.
- A loading message is visible before the app starts and while the shell checks
  the session.
- Accounts live in Firebase Authentication (`src/app/core/auth/`), the data in
  Supabase. Every request to Supabase carries the Firebase token. After a sign-in the
  app calls `open_account`, which returns the id that owns the rows.
- Google sends the browser back to `/acceso` with a token. The app reads it before the
  router starts, removes it from the address, and refuses it unless this device
  asked for it (state and nonce). No Google script runs in the page.
- The session stays in the browser's storage until sign-out. `/cuenta` deletes the
  records and the account, only within a few minutes of signing in.
- The Firebase settings in `firebase-config.ts` are public by design: they name the
  project and give no access to data.
- Inicio offers local sign-out. The app refreshes the session on return to the
  foreground and leaves protected screens when the session is no longer ready.

The manifest and icons support installation. Only the production build includes a service worker. It caches the HTML, JavaScript, CSS, fonts, manifest, favicon and icons so the app can open offline. It never caches Supabase responses or user data. `public/sw.js` starts Angular's service worker and keeps requests to other sites out of it, because a service worker applies the security policy it was installed with, not the current one. Inicio offers a manual reload when an update is ready or the cached version cannot be recovered.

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

## Publishing on Cloudflare Pages

`npm run build` ends with `scripts/set-headers.mjs`, which writes `_headers` into the
build. Its content security policy only allows requests to this site and to the origin
of `SUPABASE_URL`, and blocks inline scripts and framing. It also asks search engines
not to index the site. The script stops the build if `index.html` contains inline
scripts, so critical CSS inlining is off in `angular.json`. Styles need
`'unsafe-inline'` because Angular adds component styles at runtime and static hosting
cannot issue a nonce per response.

| Setting | Value |
| :--- | :--- |
| Production branch | `develop` during the test period |
| Root directory | `frontend` |
| Build command | `npm run build` |
| Build output directory | `dist/seguimiento/browser` |
| Variables | `SUPABASE_URL` and `SUPABASE_ANON_KEY`, public values only |
| Preview branches | None: every branch would otherwise be published |

The project name becomes the public address, so it should not mention the treatment.
Unknown paths fall back to `index.html` because the build has no `404.html`.

## Browser and accessibility tests

From `frontend/` with Node 22, run:

```sh
npm ci
npx playwright install --with-deps chromium webkit
npm run e2e
```

The runner builds for production with fictional public values, without loading
`.env`, and serves the build at `http://localhost:4173` with the published headers,
except HSTS. As with a regular build,
the generated Angular environment is replaced. Run your usual build again before
using the output for anything else.

Chromium and WebKit run at 390 × 844 with touch and at 1280 × 900. The tests
exercise password and Google sign-in with simulated Firebase and Google pages, registration, account deletion, redirects, navigation and sign-out with
mocked Auth, treatment and weight responses. They also check a pending weigh-in in Cuerpo and Inicio, accessibility after a failed weight read and independent failures of the two stores. They register an injection offline, check the pending status and verify the updates in Inicio and Mes. They check horizontal overflow at 320, 360, 768, 1024 and 1280 px and at 360 px with 200% root text. They run axe on loading, offline and pending states, the
sign-in screen and each main screen. Only Chromium tests offline startup with
the service worker.

The mock also covers opening two conflicts from Inicio and confirming the
server versions, including accessibility and layout with a dialog open.
Component tests use the real sync service and FakeServer to check a remote
edit while the dialog is open, a missing duplicate and an offline recheck.
The local change remains available for review in each case.
These checks do not cover a live backend, the real
Google page, visual comparisons or Firefox. Automated checks cannot establish
full accessibility. WebKit does not replace testing Safari on a real iPhone.
