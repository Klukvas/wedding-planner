# Environment probe (2026-12-23)

| Item | Result |
|---|---|
| node / pnpm | v22.24.0 / 10.28.0 |
| Docker | 29.10.1 + compose v5.8.1. Daemon is not running at boot; start it with `dockerd &`. Image pulls from Docker Hub work |
| Postgres / Redis native | PostgreSQL 16.16, Redis 7.0.15 are installed as a fallback (`scripts/dev-services.sh --native`) |
| Chromium | `/opt/pw-browsers/chromium` (build 1243) matches Playwright **1.63.0**: pin that version, do not run `playwright install` |
| WebKit | not on the host; try the `mcr.microsoft.com/playwright:v1.63.0-noble` image for e2e |
| npm registry | 200 |
| binaries.prisma.sh | reachable |
| cdn.playwright.dev | reachable |
| CPU / RAM / disk | 4 cores / 15 GB / 60 GB free |
| Git remote | `origin` = github.com/Klukvas/wedding-planner (public); `main` holds the first commit only |

## Local Creem checkout (2026-12-30, test mode)

Use `WEB_ORIGIN=http://localhost:3000` with the actual web port. Creem accepted
`localhost` and rejected `127.0.0.1` in the checkout `success_url` with HTTP 400.
