<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=b8e8d4&height=180&section=header&text=✦%20Seguimiento%20Mounjaro%20✦&fontColor=2d1b6e&fontSize=34&desc=Seguiment%20privat%20mobile-first%20de%20tractament%2C%20benestar%20i%20recomposici%C3%B3&descSize=16&descColor=2d1b6e&descAlignY=65&fontAlignY=42" width="100%" alt="Seguimiento Mounjaro" />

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

## <img src="https://api.iconify.design/ph/question-fill.svg?color=%23FF6FA8&height=24" height="22"> &nbsp;Què és això?

**Seguimiento Mounjaro** és una PWA personal i privada per registrar un tractament de cinc mesos amb Mounjaro (tirzepatida) juntament amb el benestar diari, les mesures corporals, les pesades del gimnàs i les fotos de progrés. És **només una eina de seguiment**: mai recomana dosis, no canvia pautes ni substitueix el metge.

Dissenyada com a PWA en **Angular** sobre **Supabase** (Postgres i Storage privat a Irlanda) i comptes a **Firebase Authentication**, amb cada taula protegida per **Row Level Security**, allotjament estàtic a **Cloudflare Pages** i petits jobs en **Python** per a còpies xifrades i importacions.

<br/>

---

## <img src="https://api.iconify.design/ph/traffic-signal-fill.svg?color=%23E0A63B&height=24" height="22"> &nbsp;Estat

| Àrea | Estat |
| :--- | :--- |
| Estructura del repositori, labels, milestones | ✅ Fet |
| CI | ✅ Frontend: lint, compilació, proves unitàries, i proves en navegador i d'accessibilitat a Chromium i WebKit amb un accés simulat. Base de dades: proves de Supabase local. ⚠️ Jobs: només estructural, els seus passos s'ometen fins que existeixi `jobs/requirements.txt` |
| Base del frontend | 🧪 App Angular amb la base visual, navegació adaptable, pantalles d'accés, i les pantalles d'Inici, del diari (setmana i mes), del tractament, de pes i de mesures. Les injeccions, la pauta, les dates previstes, les pesades, les mesures i el diari es desen amb el motor de sincronització, provat només amb dades inventades; quan un d'aquests registres té dues versions, una pantalla les compara i permet triar. Cada apartat del diari es desa sol. Es pot instal·lar i s'obre sense connexió. En tancar la sessió intenta enviar el que hi ha pendent, mostra el que queda i només ho esborra després d'una confirmació explícita. Cuerpo mostra gràfiques de pes i de mesures. Publicada des de `develop`, encara sense versió estable ([#6](../../issues/6)) |
| Privacy guard (fitxers + secrets) | ✅ Fet |
| Base de dades i polítiques RLS | ✅ Esquema del lliurament 1 aplicat al projecte real (23 des 2026), provat a `supabase/` amb dades sintètiques. Encara sense dades reals: abans van la resta de proves de seguretat ([#3](../../issues/3), [#5](../../issues/5)) |
| Comptes | 🧪 Entrar i registrar-se amb contrasenya o Google, contrasenya oblidada i esborrat del compte, amb Firebase Authentication. Provat només amb dades sintètiques; el canvi de la base de dades encara no està aplicat al projecte real ([#4](../../issues/4)) |
| Porta de seguretat | 📋 Planificat ([#5](../../issues/5)) |
| Funcionalitats del MVP en dos lliuraments (1 i 20 de gener) | 📋 Planificat ([abast](docs/MVP_SCOPE.md), [#7](../../issues/7)–[#10](../../issues/10), [#18](../../issues/18)) |

<br/>

---

## <img src="https://api.iconify.design/ph/sparkle-fill.svg?color=%235B9BD5&height=24" height="22"> &nbsp;Característiques principals

> 🚧 **En desenvolupament.** Res del que segueix està implementat encara: és el pla de l'MVP ([abast](docs/MVP_SCOPE.md)). Vegeu *Estat* a dalt.

* <img src="https://api.iconify.design/ph/syringe-fill.svg?color=%23FF6FA8&height=18" height="16"> **Registre d'injeccions:** data i hora reals i previstes, dosi, zona i costat, amb calendari i historial.
* <img src="https://api.iconify.design/ph/notebook-fill.svg?color=%23B372CF&height=18" height="16"> **Diari de benestar:** vuit apartats plegables, dies parcials, desament automàtic i cua sense connexió.
* <img src="https://api.iconify.design/ph/ruler-fill.svg?color=%235B9BD5&height=18" height="16"> **Seguiment corporal:** mesures independents per zona i lectures de bioimpedància del gimnàs mostrades com a estimacions.
* <img src="https://api.iconify.design/ph/camera-fill.svg?color=%232FB5AE&height=18" height="16"> **Fotos de progrés privades:** bucket privat, URLs signades de curta durada, mai en memòria cau.
* <img src="https://api.iconify.design/ph/shield-check-fill.svg?color=%23E0A63B&height=18" height="16"> **Seguretat primer:** cada compte veu només els seus registres, RLS a totes les taules i porta de seguretat automatitzada abans de qualsevol dada real.

<br/>

---

## <img src="https://api.iconify.design/ph/image-fill.svg?color=%23B372CF&height=24" height="22"> &nbsp;Captures

*Properament.*

<br/>

---

## <img src="https://api.iconify.design/ph/stack-fill.svg?color=%23B372CF&height=24" height="22"> &nbsp;Stack tecnològic

| Capa | Tecnologia |
| :--- | :--- |
| <img src="https://api.iconify.design/ph/desktop-tower-fill.svg?color=%23FF6FA8&height=18" height="16"> **Frontend** | Angular · standalone components · signals · PWA |
| <img src="https://api.iconify.design/ph/database-fill.svg?color=%235B9BD5&height=18" height="16"> **Base de dades** | Supabase Postgres (Irlanda, eu-west-1) · RLS |
| <img src="https://api.iconify.design/ph/key-fill.svg?color=%232FB5AE&height=18" height="16"> **Auth** | Firebase Authentication · correu + contrasenya o Google |
| <img src="https://api.iconify.design/ph/image-fill.svg?color=%23B372CF&height=18" height="16"> **Emmagatzematge** | Supabase Storage · bucket privat · URLs signades |
| <img src="https://api.iconify.design/ph/cpu-fill.svg?color=%23E0A63B&height=18" height="16"> **Jobs** | Python · GitHub Actions (còpies xifrades, importacions) |
| <img src="https://api.iconify.design/ph/rocket-launch-fill.svg?color=%23FF6FA8&height=18" height="16"> **Deploy** | Cloudflare Pages |

<br/>

---

## <img src="https://api.iconify.design/ph/folder-fill.svg?color=%232FB5AE&height=24" height="22"> &nbsp;Estructura del projecte

<pre><code>seguimiento-monjuaro/
├── 🅰️ frontend/          Angular PWA
│   └── src/app/
│       ├── features/
│       └── shared/
├── 🗄️ supabase/          migrations · RLS policies · security tests
└── 🐍 jobs/              Python: encrypted backups · imports</code></pre>

<br/>

---

## <img src="https://api.iconify.design/ph/play-fill.svg?color=%23B372CF&height=24" height="22"> &nbsp;Com executar-ho en local

### Frontend

```bash
cd frontend
npm ci
cp .env.example .env    # Omple els dos valors públics
npm start
```

> Obre `http://localhost:4200` ✨ Sense `frontend/.env` l'app no arrenca. La pantalla d'accés es connecta al projecte que hi posis: fes-ne servir un de local o de proves, sense dades reals.

### Supabase

```bash
supabase start          # Docker
supabase db reset       # migrations + seed.sql
```

### Jobs (planificat)

Encara no hi ha cap job. Quan existeixi `jobs/requirements.txt`:

```bash
cd jobs
pip install -r requirements.txt
cp .env.example .env    # Omple els valors
```

<br/>

---

## <img src="https://api.iconify.design/ph/sliders-horizontal-fill.svg?color=%23FF6FA8&height=24" height="22"> &nbsp;Variables d'entorn

**Frontend:** Angular CLI no llegeix fitxers `.env`. Abans de cada arrencada, compilació o mode watch, `frontend/scripts/set-env.mjs` comprova aquestes variables i escriu un fitxer d'entorn generat i ignorat per git; vegeu `frontend/README.md`. Només accepta valors públics. **Jobs:** planificat, encara sense ús. Aquí només hi van els noms, mai els valors.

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

## <img src="https://api.iconify.design/ph/git-branch-fill.svg?color=%232FB5AE&height=24" height="22"> &nbsp;Flux de treball

* <img src="https://api.iconify.design/ph/git-branch-bold.svg?color=%232FB5AE&height=16" height="14"> **Gitflow:** `main` (producció) · `develop` (integració) · branques `feature/*`, `fix/*`, `chore/*` que entren mitjançant pull requests.
* <img src="https://api.iconify.design/ph/git-commit-bold.svg?color=%232FB5AE&height=16" height="14"> **Conventional Commits:** `feat:`, `fix:`, `refactor:`, `chore:`, `docs:`…
* <img src="https://api.iconify.design/ph/kanban-bold.svg?color=%232FB5AE&height=16" height="14"> **Planificació:** issues amb labels i milestones, seguides al [tauler del projecte](../../projects).
* <img src="https://api.iconify.design/ph/check-circle-bold.svg?color=%232FB5AE&height=16" height="14"> **CI:** a cada pull request GitHub Actions passa el lint, compila i prova el frontend, i executa les proves de base de dades en un Supabase local amb dades sintètiques. El pas dels jobs de Python s'omet fins que existeixi `jobs/requirements.txt`, així que el seu check en verd només indica que l'estructura és vàlida.
* <img src="https://api.iconify.design/ph/lock-bold.svg?color=%232FB5AE&height=16" height="14"> **Repositori públic, dades privades:** aquí només hi ha codi i dades de prova fictícies. Secret scanning i push protection activats.

<br/>

---

<div align="center">

<!-- ✏️ One personal line: why you built it. -->
*Built because …* 🌸

<br/><br/>

Desenvolupat per **Carme Medina Canalda**<br/>
*Full Stack Developer · Barcelona*

<br/>

[![Portfolio](https://img.shields.io/badge/Portfolio-c5b9f0?style=flat-square&logoColor=2d1b6e)](https://carme-portfoli.onrender.com/)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-a8c4f0?style=flat-square&logo=linkedin&logoColor=2d1b6e)](https://www.linkedin.com/in/carme-medina-canalda-250457132/)
[![GitHub](https://img.shields.io/badge/GitHub-f4b8d4?style=flat-square&logo=github&logoColor=2d1b6e)](https://github.com/mee96)

<br/>

<img src="https://capsule-render.vercel.app/api?type=waving&color=b8e8d4&height=110&section=footer" width="100%" alt="footer" />

</div>
