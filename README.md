<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=b8e8d4&height=180&section=header&text=✦%20Seguimiento%20Mounjaro%20✦&fontColor=2d1b6e&fontSize=34&desc=Private%20mobile-first%20tracker%20for%20treatment%2C%20wellbeing%20and%20body%20recomposition&descSize=16&descColor=2d1b6e&descAlignY=65&fontAlignY=42" width="100%" alt="Seguimiento Mounjaro" />

<br/>

<a href="README.md"><img src="https://img.shields.io/badge/English-1b2e4b?style=flat-square" alt="English"></a>
<a href="README.es.md"><img src="https://img.shields.io/badge/Espa%C3%B1ol-a8c4f0?style=flat-square&logoColor=1b2e4b" alt="Español"></a>
<a href="README.ca.md"><img src="https://img.shields.io/badge/Catal%C3%A0-f4b8d4?style=flat-square&logoColor=2d1b6e" alt="Català"></a>

<br/><br/>

![Angular](https://img.shields.io/badge/Angular-PWA-c5b9f0?style=for-the-badge&logo=angular&logoColor=2d1b6e)
![Supabase](https://img.shields.io/badge/Supabase-Ireland-a8c4f0?style=for-the-badge&logo=supabase&logoColor=2d1b6e)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-RLS-b8e8d4?style=for-the-badge&logo=postgresql&logoColor=2d1b6e)
![Cloudflare](https://img.shields.io/badge/Cloudflare-Pages-f0e4a0?style=for-the-badge&logo=cloudflare&logoColor=2d1b6e)
![Python](https://img.shields.io/badge/Python-Jobs-f4b8d4?style=for-the-badge&logo=python&logoColor=2d1b6e)

<br/>

[![Issues](https://img.shields.io/badge/🐛_Issues-a8c4f0?style=flat-square&logoColor=2d1b6e)](../../issues)
&nbsp;
[![Project board](https://img.shields.io/badge/📋_Project_board-c5b9f0?style=flat-square&logoColor=2d1b6e)](../../projects)

</div>

<br/>

---

## <img src="https://api.iconify.design/ph/question-fill.svg?color=%23FF6FA8&height=24" height="22"> &nbsp;What is this?

**Seguimiento Mounjaro** is a personal, private PWA to log a five-month treatment with Mounjaro (tirzepatide) together with daily wellbeing, body measurements, gym-scale readings and progress photos. It is a **tracking tool only**: it never recommends doses, changes schedules or replaces medical advice.

Designed as an **Angular** PWA on top of **Supabase** (Postgres and private Storage in Ireland) and accounts in **Firebase Authentication**, with every table protected by **Row Level Security**, static hosting on **Cloudflare Pages** and small **Python** jobs for encrypted backups and imports.

<br/>

---

## <img src="https://api.iconify.design/ph/traffic-signal-fill.svg?color=%23E0A63B&height=24" height="22"> &nbsp;Status

| Area | State |
| :--- | :--- |
| Repository structure, labels, milestones | ✅ Done |
| CI | ✅ Frontend: lint, build, unit tests, and browser and accessibility tests in Chromium and WebKit with a simulated sign-in. Database: local Supabase tests. ⚠️ Jobs: structural only, their steps skip until `jobs/requirements.txt` exists |
| Frontend base | 🧪 Angular app with the visual base, responsive navigation, sign-in screens, and the home, diary (week and month), treatment, weight and tape measurement screens. Injections, prescriptions, planned dates, weigh-ins, tape measurements and the diary are saved through the sync engine, tested only with invented data; when one of them has two versions, a screen compares both and lets the user choose. Each diary section saves itself. Installable, and opens without a connection. Signing out first tries to send what is pending, lists what is left, and deletes it only after an explicit confirmation. Cuerpo shows weight and tape measurement charts. Published from `develop`, without a stable release yet ([#6](../../issues/6)) |
| Privacy guard (files + secrets) | ✅ Done |
| Database and RLS policies | ✅ Delivery 1 schema applied to the real project (23 Dec 2026), tested in `supabase/` with synthetic data. No real data yet: the remaining security checks come first ([#3](../../issues/3), [#5](../../issues/5)) |
| Accounts | 🧪 Sign-in and registration with a password or Google, forgotten password and account deletion, with Firebase Authentication. Tested with synthetic data only; the database change is not applied to the real project yet ([#4](../../issues/4)) |
| Security gate | 📋 Planned ([#5](../../issues/5)) |
| MVP features in two deliveries (1 and 20 January) | 📋 Planned ([scope](docs/MVP_SCOPE.md), [#7](../../issues/7)–[#10](../../issues/10), [#18](../../issues/18)) |

<br/>

---

## <img src="https://api.iconify.design/ph/sparkle-fill.svg?color=%235B9BD5&height=24" height="22"> &nbsp;Key Features

> 🚧 **In development.** Nothing below is implemented yet: it is the plan for the MVP ([scope](docs/MVP_SCOPE.md)). See *Status* above.

* <img src="https://api.iconify.design/ph/syringe-fill.svg?color=%23FF6FA8&height=18" height="16"> **Injection log:** real and planned date and time, dose, site and side, with calendar and history.
* <img src="https://api.iconify.design/ph/notebook-fill.svg?color=%23B372CF&height=18" height="16"> **Daily wellbeing diary:** eight collapsible sections, partial days, autosave and offline queue.
* <img src="https://api.iconify.design/ph/ruler-fill.svg?color=%235B9BD5&height=18" height="16"> **Body tracking:** independent measurements per zone and gym bioimpedance readings shown as estimates.
* <img src="https://api.iconify.design/ph/camera-fill.svg?color=%232FB5AE&height=18" height="16"> **Private progress photos:** private bucket, short-lived signed URLs, never cached.
* <img src="https://api.iconify.design/ph/shield-check-fill.svg?color=%23E0A63B&height=18" height="16"> **Security first:** every account sees only its own rows, RLS on every table, automated security gate before any real data.

<br/>

---

## <img src="https://api.iconify.design/ph/image-fill.svg?color=%23B372CF&height=24" height="22"> &nbsp;Screenshots

*Coming soon.*

<br/>

---

## <img src="https://api.iconify.design/ph/stack-fill.svg?color=%23B372CF&height=24" height="22"> &nbsp;Technology Stack

| Layer | Technology |
| :--- | :--- |
| <img src="https://api.iconify.design/ph/desktop-tower-fill.svg?color=%23FF6FA8&height=18" height="16"> **Frontend** | Angular · standalone components · signals · PWA |
| <img src="https://api.iconify.design/ph/database-fill.svg?color=%235B9BD5&height=18" height="16"> **Database** | Supabase Postgres (Ireland, eu-west-1) · RLS |
| <img src="https://api.iconify.design/ph/key-fill.svg?color=%232FB5AE&height=18" height="16"> **Auth** | Firebase Authentication · email + password or Google |
| <img src="https://api.iconify.design/ph/image-fill.svg?color=%23B372CF&height=18" height="16"> **Storage** | Supabase Storage · private bucket · signed URLs |
| <img src="https://api.iconify.design/ph/cpu-fill.svg?color=%23E0A63B&height=18" height="16"> **Jobs** | Python · GitHub Actions (encrypted backups, imports) |
| <img src="https://api.iconify.design/ph/rocket-launch-fill.svg?color=%23FF6FA8&height=18" height="16"> **Deploy** | Cloudflare Pages |

<br/>

---

## <img src="https://api.iconify.design/ph/folder-fill.svg?color=%232FB5AE&height=24" height="22"> &nbsp;Project Structure

<pre><code>seguimiento-monjuaro/
├── 🅰️ frontend/          Angular PWA
│   └── src/app/
│       ├── features/
│       └── shared/
├── 🗄️ supabase/          migrations · RLS policies · security tests
└── 🐍 jobs/              Python: encrypted backups · imports</code></pre>

<br/>

---

## <img src="https://api.iconify.design/ph/play-fill.svg?color=%23B372CF&height=24" height="22"> &nbsp;Run Locally

### Frontend

```bash
cd frontend
npm ci
cp .env.example .env    # Fill in both public values
npm start
```

> Open `http://localhost:4200` ✨ Without `frontend/.env` the app does not start. The sign-in screen connects to the project set there: use a local or test one, not real data.

### Supabase

```bash
supabase start          # Docker
supabase db reset       # migrations + seed.sql
```

### Jobs (planned)

There are no jobs yet. Once `jobs/requirements.txt` exists:

```bash
cd jobs
pip install -r requirements.txt
cp .env.example .env    # Fill in the values
```

<br/>

---

## <img src="https://api.iconify.design/ph/sliders-horizontal-fill.svg?color=%23FF6FA8&height=24" height="22"> &nbsp;Environment Variables

**Frontend:** Angular CLI does not read `.env` files. Before each start, build and watch, `frontend/scripts/set-env.mjs` checks these variables and writes a generated, git-ignored environment file; see `frontend/README.md`. It only accepts public values. **Jobs:** planned, not used yet. Names only here, never values.

```env
# frontend/.env
SUPABASE_URL=...
SUPABASE_ANON_KEY=...

# jobs/.env
SUPABASE_URL=...
SUPABASE_SERVICE_ROLE_KEY=...
BACKUP_AGE_RECIPIENT=...
```

<br/>

---

## <img src="https://api.iconify.design/ph/git-branch-fill.svg?color=%232FB5AE&height=24" height="22"> &nbsp;Workflow

* <img src="https://api.iconify.design/ph/git-branch-bold.svg?color=%232FB5AE&height=16" height="14"> **Gitflow:** `main` (production) · `develop` (integration) · `feature/*`, `fix/*`, `chore/*` branches merged through pull requests.
* <img src="https://api.iconify.design/ph/git-commit-bold.svg?color=%232FB5AE&height=16" height="14"> **Conventional Commits:** `feat:`, `fix:`, `refactor:`, `chore:`, `docs:`…
* <img src="https://api.iconify.design/ph/kanban-bold.svg?color=%232FB5AE&height=16" height="14"> **Planning:** issues with labels and milestones, tracked on the [project board](../../projects).
* <img src="https://api.iconify.design/ph/check-circle-bold.svg?color=%232FB5AE&height=16" height="14"> **CI:** on every pull request GitHub Actions lints, builds and tests the frontend and runs the database tests on a local Supabase stack with synthetic data. The Python jobs step is skipped until `jobs/requirements.txt` exists, so its green check only means the structure is valid.
* <img src="https://api.iconify.design/ph/lock-bold.svg?color=%232FB5AE&height=16" height="14"> **Public repo, private data:** only code and fictitious seed data live here. Secret scanning and push protection are on.

<br/>

---

<div align="center">

<!-- ✏️ One personal line: why you built it. -->
*Built because …* 🌸

<br/><br/>

Developed by **Carme Medina Canalda**<br/>
*Full Stack Developer · Barcelona*

<br/>

[![Portfolio](https://img.shields.io/badge/Portfolio-c5b9f0?style=flat-square&logoColor=2d1b6e)](https://carme-portfoli.onrender.com/)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-a8c4f0?style=flat-square&logo=linkedin&logoColor=2d1b6e)](https://www.linkedin.com/in/carme-medina-canalda-250457132/)
[![GitHub](https://img.shields.io/badge/GitHub-f4b8d4?style=flat-square&logo=github&logoColor=2d1b6e)](https://github.com/mee96)

<br/>

<img src="https://capsule-render.vercel.app/api?type=waving&color=b8e8d4&height=110&section=footer" width="100%" alt="footer" />

</div>
