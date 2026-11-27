# syntax=docker/dockerfile:1.7
#
# One Dockerfile for the monorepo. Targets:
#   web      → static SPA served by nginx, proxying /api to the API (docker compose)
#   backend  → API, worker and the migrate/seed job: same image, different command
#
# `backend` is deliberately the LAST stage: hosts that can't pass --target
# (e.g. Sevalla's Dockerfile builds) build the last stage, which is the one
# they need. BuildKit only builds the stages a target depends on.

ARG NODE_IMAGE=node:24-alpine

# ---- toolchain --------------------------------------------------------------
FROM ${NODE_IMAGE} AS base
RUN apk add --no-cache openssl && npm install -g pnpm@11.25.0
WORKDIR /app

# ---- full install + build (dev dependencies available) ----------------------
FROM base AS build
COPY . .
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
RUN pnpm turbo run build --filter=@lomi/api --filter=@lomi/worker --filter=@lomi/db

# ---- web: static build served by nginx --------------------------------------
FROM build AS web-build
RUN pnpm turbo run build --filter=@lomi/web

FROM nginx:1.29-alpine AS web
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /app/apps/web/dist /usr/share/nginx/html

# ---- backend: production dependencies only -----------------------------------
# Re-install with --prod, filtered to the backend projects and their workspace
# dependencies: drops TypeScript, Vite, SWC, testcontainers, the web app's
# React/Tailwind tree, etc. The Prisma client is generated again because the
# prod install lays out node_modules afresh.
FROM build AS backend-deps
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    rm -rf node_modules apps/*/node_modules packages/*/node_modules \
 && pnpm install --prod --frozen-lockfile --offline \
      --filter "@lomi/api..." --filter "@lomi/worker..." --filter "@lomi/db..." \
 && (cd packages/db && ./node_modules/.bin/prisma generate) \
 && sh scripts/slim-node-modules.sh \
 && rm -rf apps/web packages/*/src packages/*/test apps/*/src apps/*/test \
      packages/*/tsconfig*.json packages/*/tsup.config.ts apps/*/tsconfig*.json apps/*/vitest.config.ts

FROM ${NODE_IMAGE} AS backend
RUN apk add --no-cache openssl
ENV NODE_ENV=production
WORKDIR /app
COPY --from=backend-deps /app /app
# Default: the API. Other processes override the command:
#   worker:  node apps/worker/dist/main.js
#   migrate: sh scripts/migrate-and-seed.sh
CMD ["node", "apps/api/dist/main.js"]
