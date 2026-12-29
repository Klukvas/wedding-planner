# Project guide

1. Read `docs/BRIEF.md` (product brief, source of truth) and `docs/plan/PROGRESS.md`.
2. Run `git log --oneline -30`, reconcile with branches, then continue from "Следующий шаг" in PROGRESS.md. Never restart finished work.
3. Architecture and decisions: `docs/plan/PLAN.md`. Environment: `docs/plan/ENV.md`. Questions for the owner: `docs/plan/OWNER-QUEUE.md`.

Conventions: code, comments and commits in English; owner communication in Russian.
Commits: `<type>(<scope>): <description>`, body says why, no tool or AI attribution. Changes reach `main` only through a PR with green checks, without `[skip ci]`: a commit with that mark makes no release.

## Deploy

**A merge into `main` does not reach the site.** It is checked, built and started as a whole stack on a GitHub runner (`.github/workflows/deploy.yml`, README "Автодеплой"): that makes a release. The site (environment `test`) changes only by a manual run. The first production launch, accounts and DNS need the owner's approval. There is no production yet.

- Release to the site: Actions → Check and deploy → Run workflow from `main`, `release` = full SHA of a merge whose `stack` job is green (its summary shows the SHA). Roll back: the same form, `rollback_to` = full SHA of an earlier release. Repeat by a new run, never by Re-run: a run made before this process would deploy at once.
- Live version: `cat /opt/wedding-planner/var/releases/current` on the server; the names of the manual runs in Actions show what was sent.
- Production: `.github/workflows/production.yml`, the same proof plus the approval of the `production` environment.
- Stack: `docker-compose.prod.yml` + `deploy/Caddyfile`; images from `Dockerfile` (targets web, api, worker, migrate). Settings: `.env.production` (or `ENV_FILE`), variables in `.env.example`.
- On the server: `scripts/deploy/deploy.sh [tag]` (build, backup, migrate, start, smoke; returns to the previous release on failure). Rollback: `scripts/deploy/rollback.sh [tag]`. Check: `scripts/smoke/smoke.sh`.
- Backups: `scripts/backup/backup.sh` daily; `scripts/backup/restore.sh <dump> [journal] --yes` (rehearse with `RESTORE_DB=name`). Restoring always replays the deletion journal.
- Migrations must stay additive: rollback does not revert the database.
- The Playwright version in `apps/api/package.json` and the worker image tag in `Dockerfile` move together.

