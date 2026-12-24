# Project guide

1. Read `docs/BRIEF.md` (product brief, source of truth) and `docs/plan/PROGRESS.md`.
2. Run `git log --oneline -30`, reconcile with branches, then continue from "Следующий шаг" in PROGRESS.md. Never restart finished work.
3. Architecture and decisions: `docs/plan/PLAN.md`. Environment: `docs/plan/ENV.md`. Questions for the owner: `docs/plan/OWNER-QUEUE.md`.

Conventions: code, comments and commits in English; owner communication in Russian.
Commits: `<type>(<scope>): <description>`, body says why, last line `[skip ci]`, no tool or AI attribution.

## Deploy

**A merge into `main` deploys the test stand (`.github/workflows/deploy.yml`, README "Автодеплой"), so merging needs the owner's approval, as do accounts and DNS.** There is no production yet.

- Stack: `docker-compose.prod.yml` + `deploy/Caddyfile`; images from `Dockerfile` (targets web, api, worker, migrate). Settings: `.env.production` (or `ENV_FILE`), variables in `.env.example`.
- Release: `scripts/deploy/deploy.sh [tag]` (build, backup, migrate, start, smoke; returns to the previous release on failure). Rollback: `scripts/deploy/rollback.sh [tag]`. Check: `scripts/smoke/smoke.sh`.
- Backups: `scripts/backup/backup.sh` daily; `scripts/backup/restore.sh <dump> [journal] --yes` (rehearse with `RESTORE_DB=name`). Restoring always replays the deletion journal.
- Migrations must stay additive: rollback does not revert the database.
- The Playwright version in `apps/api/package.json` and the worker image tag in `Dockerfile` move together.

