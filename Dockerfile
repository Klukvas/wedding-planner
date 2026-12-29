# syntax=docker/dockerfile:1.7
# Production images. Not agreed with the owner: nothing here has been deployed.
#   docker build --target web|api|worker|migrate .
# Behind a proxy with its own certificate authority add: --secret id=ca,src=<bundle.pem>
ARG NODE_IMAGE=node:22.22.0-bookworm-slim
# Keep in step with the playwright version in apps/api/package.json.
ARG PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright:v1.63.0-noble

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm COREPACK_HOME=/opt/corepack CI=true
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /app

FROM base AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY config/package.json config/

FROM manifests AS build
# Prisma picks its migration engine by the OpenSSL it finds; the slim image ships no CLI for it.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
RUN --mount=type=secret,id=ca \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    pnpm install --frozen-lockfile
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1 WP_SKIP_DOTENV=1
RUN pnpm -r run build && mkdir -p apps/web/public

# The API and the worker without build tools.
FROM manifests AS production-deps
RUN --mount=type=secret,id=ca \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    pnpm install --frozen-lockfile --prod --filter "@wp/api..."

# The workspace file marks the root: messages/ and relative paths are found from it.
FROM manifests AS server-files
COPY --from=production-deps /app/ ./
COPY --from=build /app/config/dist config/dist
COPY --from=build /app/packages/core/dist packages/core/dist
COPY --from=build /app/packages/db/dist packages/db/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY messages messages
# The PDF documents embed the fonts of the site.
COPY apps/web/src/fonts apps/web/src/fonts
# Volumes mounted here take this ownership and mode when first created. The error report cap
# refuses a state directory that others may write to.
RUN mkdir -p /data/storage /data/mail /data/reports && chown -R 1000:1000 /data \
    && chmod 700 /data/reports

FROM ${NODE_IMAGE} AS api
ENV NODE_ENV=production WP_SKIP_DOTENV=1
WORKDIR /app
COPY --from=server-files /app/ ./
COPY --from=server-files --chown=1000:1000 /data /data
USER 1000:1000
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||4000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "apps/api/dist/main.js"]

# Chromium for the PDF queue comes with the pinned Playwright image.
FROM ${PLAYWRIGHT_IMAGE} AS worker
ENV NODE_ENV=production WP_SKIP_DOTENV=1 HOME=/tmp
WORKDIR /app
COPY --from=server-files /app/ ./
COPY --from=server-files --chown=1000:1000 /data /data
USER 1000:1000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=4 \
  CMD node -e "process.exit(Date.now()-require('fs').statSync('/tmp/worker.alive').mtimeMs<60000?0:1)"
# Without its fonts the image would fail every PDF, and only when one is asked for.
RUN node --input-type=module -e "const { FONT_WHITELIST } = await import('/app/config/dist/fonts.js'); const { fontFaces } = await import('/app/apps/api/dist/print/fonts.js'); fontFaces(FONT_WHITELIST.map((font) => font.key))"
CMD ["node", "apps/api/dist/worker.js"]

# One-off: applies the database migrations, then exits.
FROM build AS migrate
ENV NODE_ENV=production
WORKDIR /app/packages/db
USER 1000:1000
CMD ["sh", "-c", "node dist/ensure-database.js && node_modules/.bin/prisma migrate deploy"]

FROM ${NODE_IMAGE} AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static apps/web/.next/static
COPY --from=build /app/apps/web/public apps/web/public
# Read at run time by path, which file tracing does not see.
COPY --from=build /app/apps/web/src/templates/og/fonts apps/web/src/templates/og/fonts
# /data/reports holds the error report counts, the only volume of the web server.
RUN mkdir -p apps/web/.next/cache /data/reports \
    && chown -R 1000:1000 apps/web/.next/cache /data/reports && chmod 700 /data/reports
USER 1000:1000
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/en',{redirect:'manual'}).then(r=>process.exit(r.status===200?0:1),()=>process.exit(1))"
CMD ["node", "apps/web/server.js"]
