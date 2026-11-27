#!/bin/sh
# Applies pending migrations, then seeds v1 of the fixture documents.
# Idempotent: safe to run on every deploy / every `docker compose up`.
# Uses the local prisma binary so the runtime image doesn't need pnpm.
set -e
cd "$(dirname "$0")/../packages/db"
./node_modules/.bin/prisma migrate deploy
FIXTURES_DIR="${FIXTURES_DIR:-$(cd ../../fixtures && pwd)}" node dist/seed.js
