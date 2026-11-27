# Deployment

The system is four pieces: **Postgres**, **Redis**, one **backend image** that runs as three processes (API, worker, migrate job), and the **web app**, which is plain static files. Any container host works. The submission isn't deployed; this guide is how it would be, using [Sevalla](https://sevalla.com) as the worked example because it hosts all four for about $15–20/month. All hostnames below are placeholders.

```
                 ┌──────────────────────── backend image (Dockerfile, last stage) ───┐
browser ──HTTPS──▶ static site (apps/web/dist)                                       │
   │                                                                                  │
   └──HTTPS /…──▶ web process     exec node apps/api/dist/main.js   ──┐              │
                  worker process  exec node apps/worker/dist/main.js ─┼─▶ Postgres   │
                  job (pre-deploy) sh scripts/migrate-and-seed.sh   ──┘   Redis      │
                 └────────────────────────────────────────────────────────────────────┘
```

## The backend image

`Dockerfile` (repo root) has two targets:

| Target | Used by | Contents |
| - | - | - |
| `web` | `docker compose` | nginx serving the Vite build and proxying `/api` to the API |
| `backend` (the **last** stage) | `docker compose`, Sevalla, any container host | Node 24 on Alpine with **production** dependencies only (≈600 MB uncompressed). API, worker and migrate all run from this image with different commands. |

`backend` comes last on purpose. Sevalla, like some other hosts, builds a Dockerfile's last stage and can't pass `--target`.

How the backend image is slimmed (`scripts/slim-node-modules.sh`):

- Dependencies are reinstalled with `pnpm install --prod`, filtered to the backend projects. This drops TypeScript tooling, Vite, SWC, testcontainers and the web app's React tree.
- Prisma engines for other CPUs are deleted. Prisma's WASM runtimes for other databases are deleted.
- Source maps are deleted.
- pdf.js's optional native canvas is deleted. The worker only extracts text, and the parsed text and geometry are byte-identical without it. pdf.js logs a one-time `Cannot polyfill DOMMatrix` warning at startup, which is expected.

Measured on `docker compose`, idle and during 4 concurrent extractions:

| Process | Memory (RSS) |
| - | - |
| API | ~85–90 MB |
| Worker | ~100–105 MB (peak while extracting) |

Both fit Sevalla's smallest **H1** size (0.3 CPU / 300 MB). If you ever see out-of-memory restarts, set `NODE_OPTIONS=--max-old-space-size=200` on the process. That makes V8 collect garbage earlier instead of letting the container be killed. Alternatively, move the worker to S1.

## Environment variables

| Variable | Process | Notes |
| - | - | - |
| `DATABASE_URL` | all | `postgresql://user:pass@host:5432/db` |
| `REDIS_URL` | api, worker | `redis://host:6379`, `redis://:password@host:6379/0`, or `rediss://…` (TLS) |
| `OPEN_AI_API_KEY` | worker | Required for extraction. If it's missing, extractions fail visibly and can be retried. |
| `OPENAI_MODEL` | worker | Default `gpt-4.1-mini` |
| `PORT` | api | Default `3000`. Sevalla sets it to `8080`, and the API listens on whatever `PORT` says. |
| `CORS_ORIGIN` | api | The web app's origin, when it's served from a different origin than the API (comma-separated for several) |
| `TRUST_PROXY` | api | Proxy hops in front of the API, so per-IP upload limits see the real client. `1` behind nginx (default); `2` on Sevalla (Cloudflare + router) |
| `VITE_API_URL` | web **build** | The API's public URL, baked into the static build. Leave it empty when `/api` is proxied on the same origin (as with docker compose / nginx). |

Tuning knobs (`EXTRACTION_LEASE_MS`, `EXTRACTION_MAX_ATTEMPTS`, `RECONCILE_INTERVAL_MS`, `WORKER_CONCURRENCY`) are listed in `.env.example`.

Logs: api and worker write one JSON object per line to stdout (`LOG_FORMAT=json`, the default), so the platform's log viewer can search them by `requestId`, `documentId` or `versionId`. The static site has no nginx, so the browser's own `x-request-id` reaches the API directly (CORS allows and exposes it).

## Sevalla, step by step

Create everything in the **same location**, so the databases can use private networking.

### 1. Databases

- **PostgreSQL**, size **DB1**.
- **Redis**, size **DB1**.

Leave external connections off. The applications reach both databases over internal connections.

### 2. Backend application

1. **Create application** from the Git repository.
2. **Settings → Build strategy → Dockerfile**: set **Dockerfile path** to `Dockerfile` and **Docker context** to `.`. No target is needed because `backend` is the last stage.
3. **Networking → Internal connections**: add both databases with **Add environment variables to the application** turned on.
   - Postgres adds `DB_URL`. Rename the key to **`DATABASE_URL`**.
   - Redis adds `REDIS_URL`, which is already the name the app expects. Its `redis://:password@host:6379/0` format is supported.
4. **Environment variables** (runtime):
   - `OPEN_AI_API_KEY`
   - `OPENAI_MODEL` (optional)
   - `CORS_ORIGIN=https://<your-static-site-domain>`
   - `TRUST_PROXY=2`
5. **Processes**:

   | Process | Type | Custom start command | Size |
   | - | - | - | - |
   | web | Web process | `exec node apps/api/dist/main.js` | H1 |
   | worker | Background worker | `exec node apps/worker/dist/main.js` | H1 |
   | migrate | Job, start policy **Before deployment** | `sh scripts/migrate-and-seed.sh` | H1 |

   - **Why `exec`:** Sevalla runs start commands through `/bin/sh -l -c`, and that shell doesn't forward `SIGTERM`. With `exec`, Node receives it. The API then shuts down gracefully, and the worker closes BullMQ cleanly.
   - **The migrate job** is idempotent: `prisma migrate deploy`, then seeding v1 of the fixtures only if they're missing. A failed migration stops the deployment before new code serves traffic.
6. **Web process → Health checks**: set the path to `/health`. It returns `200` while Postgres is reachable, and reports Redis as `degraded`, not down, because reads and reviews keep working without Redis.
7. Deploy. The API is served at `https://<backend-app>.sevalla.app`. An H1 web process can't have custom domains, which is fine for a demo.

### 3. Web app (static site, free)

1. **Create static site** from the same repository.
2. **Build settings**:

   | Field | Value |
   | - | - |
   | Node version | **Node 22** or **Latest LTS** |
   | Root directory | *(empty: repo root, because the build needs the pnpm workspace)* |
   | Build command | `pnpm turbo run build --filter=@lomi/web` |
   | Publish directory | `apps/web/dist` |
   | Index file | `index.html` |
   | Error file | `index.html` (SPA fallback, so deep links like `/documents/abc` load the app) |

   - **Install:** Sevalla sees `pnpm-lock.yaml` and runs `pnpm install` before the build command. pnpm switches itself to the version pinned in `package.json` (`packageManager`). If the build log shows an older pnpm rejecting the lockfile, set the site's `install_command` to `npx pnpm@11.25.0 install --frozen-lockfile` through the Sevalla API.
   - **Worker file:** the pdf.js worker is emitted as `.js`, not `.mjs`, so any static host serves it with a JavaScript MIME type.
3. **Environment variables** (build time): `VITE_API_URL=https://<backend-app>.sevalla.app`.
4. Deploy, then put the site's origin into the backend's `CORS_ORIGIN` and redeploy the backend.

*Alternative to CORS:* a `_redirects` rule in `apps/web/public/` of the form `/api/*  https://<backend-app>.sevalla.app/:splat  200` makes Sevalla proxy the API on the site's own origin. Then `VITE_API_URL` and `CORS_ORIGIN` aren't needed. We don't commit that file because it would put the deployment's URL in the repository.

### Cost

| Resource | Size | $/month |
| - | - | - |
| PostgreSQL | DB1 | 5 |
| Redis | DB1 | 5 |
| Backend web process (API) | H1 | 5 |
| Backend background worker | H1 | 5 |
| Migrate job | H1, billed per second while it runs | ~0 |
| Static site | free allowance | 0 |
| Builds and bandwidth | | ~1 |
| **Total** | | **≈ $21** |

## Before sharing a public link

Uploads cost LLM money, so the API is guarded:

- **10 MB** upload limit, and uploads must start with the `%PDF-` magic bytes.
- **20 uploads per minute per client** (`@nestjs/throttler`) on `POST /documents` and `POST /documents/:id/versions`, and 600 requests per minute for everything else.
- **Set a monthly spend limit on the OpenAI key** (OpenAI dashboard → Limits). The extraction prompt is about 1–2k tokens per document version on `gpt-4.1-mini`, so a small cap is plenty.

## Running the same image elsewhere

Any platform that runs containers works: Cloud Run, ECS/Fargate, Fly, Railway, Kubernetes, or a VM with Docker. You need:

- `docker build --target backend .` for the image, and `pnpm turbo run build --filter=@lomi/web` for the static site (or `--target web` to serve it from nginx).
- Three processes from the backend image, with the commands above. The migrate step runs before the API and worker roll out.
- Postgres 14+ and Redis 6.2+. Redis needs no persistence: Postgres is the system of record, and the worker's reconciler re-enqueues anything Redis lost.
