# jobs/

Python scripts run by GitHub Actions or locally: weekly encrypted backup, backup-spreadsheet import and, later, the Hevy CSV import.

Secrets (`SUPABASE_SERVICE_ROLE_KEY`, backup keys) live only in GitHub Actions secrets or a local `.env`, never in the repository. See `.env.example`.
