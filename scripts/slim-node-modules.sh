#!/bin/sh
# Trims the production node_modules inside the backend image. Each step only
# removes files the runtime never loads on this platform:
#  1. Prisma engines for other CPUs/libcs. The schema lists several
#     binaryTargets so one checkout works on any dev machine/CI; only the
#     engine for the image's CPU is used (~15-19 MB each, duplicated across
#     @prisma/client, prisma and @prisma/engines).
#  2. Prisma's WASM query engines/compilers for other databases (edge/wasm
#     runtimes; we use the native library engine against Postgres).
#  3. Source maps.
#  4. @napi-rs/canvas: pdf.js's optional native canvas, used only to *render*
#     pages. We only extract text; output is byte-identical without it (pdf.js
#     logs a one-time "Cannot polyfill DOMMatrix/Path2D" warning at load), and
#     the worker no longer loads a native module (~27 MB on disk, lower RSS).
# Run from the image's /app after `pnpm install --prod`.
set -e
root="${1:-/app/node_modules/.pnpm}"

case "$(uname -m)" in
  x86_64) keep="linux-musl-openssl-3.0.x" ;;
  aarch64 | arm64) keep="linux-musl-arm64-openssl-3.0.x" ;;
  *) keep="" ;;
esac
if [ -n "$keep" ]; then
  find "$root" -type f \( -name 'libquery_engine-*.so.node' -o -name 'schema-engine-*' -o -name 'query-engine-*' \) \
    | grep -v -- "-${keep}" | while read -r f; do rm -f "$f"; done
  echo "slim: kept Prisma engines for ${keep}"
else
  echo "slim: unknown arch $(uname -m); keeping all Prisma engines"
fi

find "$root" -path '*/@prisma/client/runtime/*' -type f \
  \( -name 'query_*_bg.cockroachdb.*' -o -name 'query_*_bg.mysql.*' -o -name 'query_*_bg.sqlite.*' -o -name 'query_*_bg.sqlserver.*' \) -delete
find "$root" -type f -name '*.map' -delete
rm -rf "$root"/@napi-rs+canvas*
echo "slim: done ($(du -sh "$root" | cut -f1))"
