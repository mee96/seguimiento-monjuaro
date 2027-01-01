<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=b8e8d4&height=180&section=header&text=✦%20Seguimiento%20Mounjaro%20✦&fontColor=2d1b6e&fontSize=34&desc=Seguimiento%20privado%20mobile-first%20de%20tratamiento%2C%20bienestar%20y%20recomposici%C3%B3n&descSize=16&descColor=2d1b6e&descAlignY=65&fontAlignY=42" width="100%" alt="Seguimiento Mounjaro" />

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

## <img src="https://api.iconify.design/ph/question-fill.svg?color=%23FF6FA8&height=24" height="22"> &nbsp;¿Qué es esto?

**Seguimiento Mounjaro** es una PWA personal y privada para registrar un tratamiento de cinco meses con Mounjaro (tirzepatida) junto con el bienestar diario, las medidas corporales, los pesajes del gimnasio y las fotos de progreso. Es **solo una herramienta de seguimiento**: nunca recomienda dosis, no cambia pautas ni sustituye al médico.

Diseñada como PWA en **Angular** sobre **Supabase** (Postgres y Storage privado en Irlanda) y cuentas en **Firebase Authentication**, con cada tabla protegida por **Row Level Security**, alojamiento estático en **Cloudflare Pages** y pequeños jobs en **Python** para copias cifradas e importaciones.

<br/>

---

## <img src="https://api.iconify.design/ph/traffic-signal-fill.svg?color=%23E0A63B&height=24" height="22"> &nbsp;Estado

| Área | Estado |
| :--- | :--- |
| Estructura del repositorio, labels, milestones | ✅ Hecho |
| CI | ✅ Frontend: lint, compilación, pruebas unitarias, y pruebas en navegador y de accesibilidad en Chromium y WebKit con un acceso simulado. Base de datos: pruebas de Supabase local. ⚠️ Jobs: solo estructural, sus pasos se omiten hasta que exista `jobs/requirements.txt` |
| Base del frontend | 🧪 App Angular con la base visual, navegación adaptable, pantallas de acceso, y las pantallas de Inicio, del diario (semana y mes), del tratamiento, de peso y de medidas. Las inyecciones, la pauta, las fechas previstas, los pesajes, las medidas y el diario se guardan con el motor de sincronización, probado solo con datos inventados; cuando uno de ellos tiene dos versiones, una pantalla las compara y permite elegir. Cada apartado del diario se guarda solo. Se puede instalar y abre sin conexión. Al cerrar sesión intenta enviar lo pendiente, enseña lo que queda y solo lo borra tras una confirmación explícita. Cuerpo muestra gráficas de peso y de medidas. Publicada desde `develop`, todavía sin versión estable ([#6](../../issues/6)) |
| Privacy guard (archivos + secretos) | ✅ Hecho |
| Base de datos y políticas RLS | ✅ Esquema de la entrega 1 aplicado al proyecto real (23 dic 2026), probado en `supabase/` con datos sintéticos. Aún sin datos reales: antes van el resto de pruebas de seguridad ([#3](../../issues/3), [#5](../../issues/5)) |
| Cuentas | 🧪 Entrar y registrarse con contraseña o Google, contraseña olvidada y borrado de la cuenta, con Firebase Authentication. Probado solo con datos sintéticos; el cambio de la base de datos aún no está aplicado al proyecto real ([#4](../../issues/4)) |
| Puerta de seguridad | 📋 Planificado ([#5](../../issues/5)) |
| Funcionalidades del MVP en dos entregas (1 y 20 de enero) | 📋 Planificado ([alcance](docs/MVP_SCOPE.md), [#7](../../issues/7)–[#10](../../issues/10), [#18](../../issues/18)) |

<br/>

---

## <img src="https://api.iconify.design/ph/sparkle-fill.svg?color=%235B9BD5&height=24" height="22"> &nbsp;Características principales

> 🚧 **En desarrollo.** Nada de lo siguiente está implementado todavía: es el plan del MVP ([alcance](docs/MVP_SCOPE.md)). Ver *Estado* arriba.

* <img src="https://api.iconify.design/ph/syringe-fill.svg?color=%23FF6FA8&height=18" height="16"> **Registro de inyecciones:** fecha y hora reales y previstas, dosis, zona y lado, con calendario e historial.
* <img src="https://api.iconify.design/ph/notebook-fill.svg?color=%23B372CF&height=18" height="16"> **Diario de bienestar:** ocho apartados plegables, días parciales, guardado automático y cola sin conexión.
* <img src="https://api.iconify.design/ph/ruler-fill.svg?color=%235B9BD5&height=18" height="16"> **Seguimiento corporal:** medidas independientes por zona y lecturas de bioimpedancia del gimnasio mostradas como estimaciones.
* <img src="https://api.iconify.design/ph/camera-fill.svg?color=%232FB5AE&height=18" height="16"> **Fotos de progreso privadas:** bucket privado, URLs firmadas de corta duración, nunca en caché.
* <img src="https://api.iconify.design/ph/shield-check-fill.svg?color=%23E0A63B&height=18" height="16"> **Seguridad primero:** cada cuenta ve solo sus registros, RLS en todas las tablas y puerta de seguridad automatizada antes de cualquier dato real.

<br/>

---

## <img src="https://api.iconify.design/ph/image-fill.svg?color=%23B372CF&height=24" height="22"> &nbsp;Capturas

*Próximamente.*

<br/>

---

## <img src="https://api.iconify.design/ph/stack-fill.svg?color=%23B372CF&height=24" height="22"> &nbsp;Stack tecnológico

| Capa | Tecnología |
| :--- | :--- |
| <img src="https://api.iconify.design/ph/desktop-tower-fill.svg?color=%23FF6FA8&height=18" height="16"> **Frontend** | Angular · standalone components · signals · PWA |
| <img src="https://api.iconify.design/ph/database-fill.svg?color=%235B9BD5&height=18" height="16"> **Base de datos** | Supabase Postgres (Irlanda, eu-west-1) · RLS |
| <img src="https://api.iconify.design/ph/key-fill.svg?color=%232FB5AE&height=18" height="16"> **Auth** | Firebase Authentication · correo + contraseña o Google |
| <img src="https://api.iconify.design/ph/image-fill.svg?color=%23B372CF&height=18" height="16"> **Almacenamiento** | Supabase Storage · bucket privado · URLs firmadas |
| <img src="https://api.iconify.design/ph/cpu-fill.svg?color=%23E0A63B&height=18" height="16"> **Jobs** | Python · GitHub Actions (copias cifradas, importaciones) |
| <img src="https://api.iconify.design/ph/rocket-launch-fill.svg?color=%23FF6FA8&height=18" height="16"> **Deploy** | Cloudflare Pages |

<br/>

---

## <img src="https://api.iconify.design/ph/folder-fill.svg?color=%232FB5AE&height=24" height="22"> &nbsp;Estructura del proyecto

<pre><code>seguimiento-monjuaro/
├── 🅰️ frontend/          Angular PWA
│   └── src/app/
│       ├── features/
│       └── shared/
├── 🗄️ supabase/          migrations · RLS policies · security tests
└── 🐍 jobs/              Python: encrypted backups · imports</code></pre>

<br/>

---

## <img src="https://api.iconify.design/ph/play-fill.svg?color=%23B372CF&height=24" height="22"> &nbsp;Cómo ejecutar en local

### Frontend

```bash
cd frontend
npm ci
cp .env.example .env    # Rellena los dos valores públicos
npm start
```

> Abre `http://localhost:4200` ✨ Sin `frontend/.env` la app no arranca. La pantalla de acceso se conecta al proyecto que pongas ahí: usa uno local o de pruebas, sin datos reales.

### Supabase

```bash
supabase start          # Docker
supabase db reset       # migrations + seed.sql
```

### Jobs (planificado)

Todavía no hay ningún job. Cuando exista `jobs/requirements.txt`:

```bash
cd jobs
pip install -r requirements.txt
cp .env.example .env    # Rellena los valores
```

<br/>

---

## <img src="https://api.iconify.design/ph/sliders-horizontal-fill.svg?color=%23FF6FA8&height=24" height="22"> &nbsp;Variables de entorno

**Frontend:** Angular CLI no lee archivos `.env`. Antes de cada arranque, compilación o modo watch, `frontend/scripts/set-env.mjs` comprueba estas variables y escribe un archivo de entorno generado e ignorado por git; ver `frontend/README.md`. Solo acepta valores públicos. **Jobs:** planificado, todavía sin uso. Aquí solo van los nombres, nunca los valores.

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

## <img src="https://api.iconify.design/ph/git-branch-fill.svg?color=%232FB5AE&height=24" height="22"> &nbsp;Flujo de trabajo

* <img src="https://api.iconify.design/ph/git-branch-bold.svg?color=%232FB5AE&height=16" height="14"> **Gitflow:** `main` (producción) · `develop` (integración) · ramas `feature/*`, `fix/*`, `chore/*` que entran mediante pull requests.
* <img src="https://api.iconify.design/ph/git-commit-bold.svg?color=%232FB5AE&height=16" height="14"> **Conventional Commits:** `feat:`, `fix:`, `refactor:`, `chore:`, `docs:`…
* <img src="https://api.iconify.design/ph/kanban-bold.svg?color=%232FB5AE&height=16" height="14"> **Planificación:** issues con labels y milestones, seguidas en el [tablero del proyecto](../../projects).
* <img src="https://api.iconify.design/ph/check-circle-bold.svg?color=%232FB5AE&height=16" height="14"> **CI:** en cada pull request GitHub Actions pasa el lint, compila y prueba el frontend, y ejecuta las pruebas de base de datos en un Supabase local con datos sintéticos. El paso de los jobs de Python se omite hasta que exista `jobs/requirements.txt`, así que su check en verde solo indica que la estructura es válida.
* <img src="https://api.iconify.design/ph/lock-bold.svg?color=%232FB5AE&height=16" height="14"> **Repositorio público, datos privados:** aquí solo hay código y datos de prueba ficticios. Secret scanning y push protection activados.

<br/>

---

<div align="center">

<!-- ✏️ One personal line: why you built it. -->
*Built because …* 🌸

<br/><br/>

Desarrollado por **Carme Medina Canalda**<br/>
*Full Stack Developer · Barcelona*

<br/>

[![Portfolio](https://img.shields.io/badge/Portfolio-c5b9f0?style=flat-square&logoColor=2d1b6e)](https://carme-portfoli.onrender.com/)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-a8c4f0?style=flat-square&logo=linkedin&logoColor=2d1b6e)](https://www.linkedin.com/in/carme-medina-canalda-250457132/)
[![GitHub](https://img.shields.io/badge/GitHub-f4b8d4?style=flat-square&logo=github&logoColor=2d1b6e)](https://github.com/mee96)

<br/>

<img src="https://capsule-render.vercel.app/api?type=waving&color=b8e8d4&height=110&section=footer" width="100%" alt="footer" />

</div>
