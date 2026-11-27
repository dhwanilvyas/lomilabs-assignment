# Lomi Review — PDF extraction with human review

PDFs come in, an LLM extracts typed values with a verbatim evidence quote for each, and a reviewer approves or corrects every value next to its highlighted source in the document. When a revised PDF arrives, reviews whose evidence didn't change carry over. Only what actually changed comes back for review.

The original brief is in [docs/ASSIGNMENT.md](docs/ASSIGNMENT.md). Diagrams of every moving part (system, data model, sequences, state machine, carry-over, recovery, logging) are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Run it

```sh
cp .env.example .env          # set OPEN_AI_API_KEY
docker compose up             # postgres, redis, migrate+seed, api, worker, web
```

| What | Where |
|---|---|
| Web app | http://localhost:8080 |
| API | http://localhost:3000 (also proxied at `localhost:8080/api`) |
| Postgres / Redis | `localhost:5432` (lomi/lomi) / `localhost:6379` |
| DB browser (Adminer) | http://localhost:8081 — System: PostgreSQL, Server: postgres, User/Password/Database: lomi |
| Log viewer (Dozzle) | http://localhost:8082 — expand **lomi-review**, open the merged view, ⌘/Ctrl-F a `requestId` / `documentId` / `versionId` |

The `migrate` one-shot service applies migrations and seeds **version 1** of the three fixture documents. The worker extracts them within a few seconds.

**What to click first**

1. Open **Invoice — Meridian Office Supplies**. Values are on the left in tabs (**To review · Approved · Corrected · Carried over**) and the PDF is on the right, with every extracted value highlighted. Clicking anywhere on a card scrolls to its highlight, and clicking a highlight opens its tab and scrolls to its card. Keyboard: ↑/↓ move, ←/→ switch tabs, A approve, F fix. After each review the next field is selected.
2. Approve a few values and correct one (for example, the vendor name, with a note).
3. Click **New version** and upload `fixtures/documents/invoice-001.v2.pdf`.
4. Once v2 is extracted, only **due date** and **total amount** are in **To review**, each shown with its v1 value and review. Everything else is in **Carried over** (badge: *from v1*). The version dropdown still shows v1, read-only.

Also try the **market report**: *median household income* isn't in the document, so it's a **gap** with the model's reason, not a guess.

To see the wrong-type flow, upload `fixtures/documents/lab-report-001.pdf` (a synthetic blood-test report, not seeded) **as an invoice**. It's flagged as "looks like a lab report". Invoice fields don't apply to a lab report, so instead of approve/fix cards the panel asks to resolve the type: **Re-extract as another type**, or **It is an invoice, review it** to overrule the model. The API also refuses reviews until then (409). The type can only be changed from there, or from the "most fields weren't found" hint; a correctly identified document has no reason to change type.

**Following a request through the logs.** api, worker and nginx all write one JSON object per line, sharing `requestId`, `documentId`, `versionId` and `runId`. The SPA sends an `x-request-id` with every call, the API stores it on the version it queues and passes it in the job, and the worker logs each step under it: `pdf.parsed`, `llm.completed` (latency), `fields.validated` (gaps, rejected quotes), `extraction.persisted` (carried over / changed). Even a job the reconciler re-creates after a `FLUSHALL` keeps it. Error toasts show it as `Ref: …`. Search for it in Dozzle and the whole upload reads top to bottom across containers. The event list is in [docs/ARCHITECTURE.md §11](docs/ARCHITECTURE.md#11-observability-following-one-request).

**Local development** (Node ≥ 22.12, pnpm 11)

```sh
pnpm i
pnpm infra                    # postgres + redis only
pnpm turbo build test         # builds everything, runs all tests
pnpm --filter @lomi/db migrate:deploy && pnpm db:seed   # needs DATABASE_URL (packages/db/.env)
pnpm dev                      # api :3000, worker, web :5173 (Vite proxies /api)
```

---

## Monorepo layout

```
apps/
  api/          NestJS HTTP API (feature modules: documents, reviews, document-types, health)
  worker/       NestJS application context (no HTTP): BullMQ consumer + reconciler
  web/          Vite + React SPA (React Router, TanStack Query, shadcn/ui, react-pdf)
packages/
  core/         Pure domain, no I/O: field specs, normalization, evidence validation,
                carry-over decision, progress, highlight geometry, API DTOs + zod schemas
  db/           Prisma schema, migrations, client factory, idempotent seed
  extraction/   PDF → text + layout (pdf.js), prompt, OpenAI structured-output client
  nest-common/  Shared Nest modules: config, PrismaService, ExtractionQueue, ReconcilerService, JSON logger + log context
fixtures/       Sample PDFs + expected fields (seed source)
```

**Why these boundaries**
- **`core` is pure** and is imported by both the browser and Node. The API validates request bodies with the same zod schemas the web app types against, and the rules that matter (what counts as verbatim, what counts as unchanged) are unit-tested without a database.
- **API and worker are separate processes.** Uploads never wait on the LLM, and either process can be killed or scaled independently. They share `@lomi/nest-common`, so both run the same reconciler and enqueue logic.
- **`extraction` holds no state.** It does parse + prompt + parse response, and the worker owns persistence. The LLM sits behind an `LlmClient` interface, which tests swap for a deterministic fake.

**Turbo pipeline** (`turbo.json`): `build` depends on upstream `^build` and `db:generate`. `typecheck`, `lint` and `test` depend on upstream builds. `pnpm turbo build lint typecheck test` is the full CI gate.

**Two non-obvious build choices**
- Nest code (`api`, `worker`, `nest-common`) compiles with **`tsc`** (and SWC in vitest), not esbuild/tsup. Nest's dependency injection reads `emitDecoratorMetadata`, which esbuild doesn't emit. The pure packages are bundled with tsup.
- The `@typescript-eslint/consistent-type-imports` rule is **off for Nest code**. Its autofix rewrites injected classes to `import type`, which erases them from the decorator metadata and silently breaks dependency injection at runtime.

---

## Schema

```mermaid
erDiagram
  document_types ||--o{ documents : "typed by"
  documents ||--o{ document_versions : has
  document_versions ||--o{ extraction_runs : "attempts"
  document_versions ||--o{ extracted_values : has
  document_versions |o--o{ document_versions : "compared_to"
  extracted_values |o--o{ extracted_values : "previous_value"
  extracted_values ||--o{ reviews : "append-only"
  reviews |o--o{ reviews : "carried_from"
```

| Table | Key points |
|---|---|
| `document_types` | `name` + `fields` (jsonb `FieldSpec[]`). **Types are data**, seeded from `fixtures/expected-fields.json`, so a new type is a new row, not a deploy. |
| `documents` | id, type, title, `extra_fields` (fields reviewers added to this document only). The current version is the highest `version_number`. |
| `document_versions` | One per uploaded PDF, `unique(document_id, version_number)`. Holds its own `type_name` (changing type = new version), the model's `type_check`, the **PDF bytes** (`bytea`), `sha256`, `status` (`queued/extracting/extracted/failed`), `error`, `attempts`, and the **claim** (`claim_token`, `lease_until`). After extraction it also stores what the LLM saw: `parsed_text`, `text_layout` (glyph-run boxes keyed by text offset, used for highlights), a `field_specs` snapshot (so editing a type never rewrites history), and `compared_to_version_id`. |
| `extraction_runs` | One row per attempt: model, full prompt, raw response, error. Used for debugging (`GET /documents/:id/versions/:n/runs`). |
| `extracted_values` | One row per field per version, **`unique(version_id, field)`**, which backstops idempotency. Stores the verbatim `value` (or null + `gap_reason` for a gap), `normalized_value`, `evidence` + offsets into `parsed_text`, the carry-over `anchor`, `previous_value_id` (same field on the compared version), `change_kind` (`new/unchanged/changed`), `matches_previous`, `source` (`llm` or `reviewer`), and `rejected_value/rejected_evidence` (what the model claimed when we refused it). |
| `reviews` | **Append-only**. The latest row is the value's current state. `approve` or `correct` (+ `corrected_value`, optional `note`). A correction is an **annotation**: the extracted value is never overwritten. `carried_from_review_id` marks a review copied from the previous version. |

Nothing is ever deleted when a new version arrives: every version, its values and its reviews stay queryable (`GET /documents/:id?version=N`).

---

## Extraction coordination: Redis vs Postgres

**Postgres owns all state. Redis only holds pointers.** A job is `{ versionId }` with `jobId = versionId`, so enqueueing the same version twice while a job is waiting is a no-op.

| Step | What happens |
|---|---|
| Upload | The version row is committed as `queued`, **then** enqueued, and the API responds right away (~15 ms locally). If the enqueue fails (Redis down), the upload still succeeds and the reconciler enqueues it later. |
| Ordering | The worker skips a version while an **earlier version of the same document** is still `queued`/`extracting`. When a version finishes, the worker enqueues its successor, so carry-over always compares against a settled predecessor. |
| Claim | A conditional `UPDATE … WHERE status='queued' OR (status='extracting' AND lease expired)` sets `extracting`, a fresh **fencing token** (`claim_token`), a **20 s lease**, and `attempts+1`. Only one worker can win. A heartbeat extends the lease while the LLM call runs. |
| Persist | One transaction locks the version row with `SELECT … FOR UPDATE`, re-checks the token, writes values + carried-over reviews, and sets `extracted`. A worker whose lease was taken over discards its results. |
| Terminal failure | Unparseable PDF, LLM error or malformed output → `failed` with the error shown in the UI. `POST /documents/:id/versions/:n/retry` re-queues it. |
| Transient failure | An unexpected infrastructure error (database blip, restart mid-run) → back to `queued`, retried automatically until `EXTRACTION_MAX_ATTEMPTS` (3), then `failed`. |
| Reconciler | Runs on API and worker boot, then every 10 s in the worker. It returns `extracting` rows with an expired lease to `queued` (or `failed` once attempts run out), then enqueues **every `queued` row**. That single mechanism covers a killed worker, a lost enqueue, and `FLUSHALL`. |

BullMQ's own lock (15 s) and stalled check (10 s) are kept short only to speed up recovery. Correctness never depends on them: the Postgres lease + fencing token decide who may write.

**Measured against the real stack** (`docker compose`, real LLM):

| Scenario | Result |
|---|---|
| `docker compose kill worker` mid-extraction, then start | Recovered and extracted in **~25 s** |
| `redis-cli FLUSHALL` + `docker compose restart` mid-extraction | Completed in **~24 s**, **no duplicate values**, no reviews lost |
| New version uploaded while the previous version is extracting | Accepted instantly (`queued`), extracted after the predecessor, compared against it |
| Same version processed 3× concurrently (test) | One extraction, one LLM call, 5 values |

---

## Hallucination defense

The LLM (OpenAI structured outputs, `temperature: 0`, strict JSON schema) returns `{ field, found, value, evidence, reason }` per field. `validateField` in `packages/core/src/evidence.ts` keeps a value only if **all** of these hold:

1. The model says it found the field and gave both a value and an evidence quote.
2. The **quote appears verbatim in this version's parsed text**. Matching is character-exact and case-sensitive. Whitespace runs compare equal (the PDF parser decides where line breaks go), and typographic quotes and dashes fold to ASCII. Nothing else is fuzzy.
3. The **value appears inside its quote**, not elsewhere in the document.
4. The value **parses as the field type** (date, money, number, percent).

The stored value is **sliced from the parsed text** at the matched offsets and is never the model's own string. Anything that fails these checks becomes a **gap** (`value = null`) with a reason. For transparency, the model's rejected value and quote are stored and shown on the card. A field the model can't find is also a gap, with the model's reason.

---

## Carry-over: what "unchanged" means

For each field on version N against the latest **extracted** earlier version:

> **Unchanged** = found in both, **and** the normalized text of the line(s) containing the value is identical, **and** the normalized value is identical.

- **The line, not the LLM's quote.** The quote's boundaries vary from run to run ("$5,230.29" vs "Total Due: $5,230.29"), while the line containing the value is a property of the document. Position is ignored, so text shifting up or down doesn't matter (v2 of the invoice inserts lines).
- **Ties go to "changed".** A false "changed" costs one extra click. A false "unchanged" would silently carry a stale approval.

| Field on N vs N‑1 | Result |
|---|---|
| Unchanged | Review copied (approval or correction + note) and marked *carried over* |
| Changed, new, or a gap on either side | **Pending**, shown with the previous value and its review |
| Changed, but the new value equals what the reviewer signed off on (approved value, or their correction) | Still **pending**, but grouped under **"Matches your previous review"** with **Approve all**. A human still confirms against the new evidence. |

---

## Decisions the brief left open

| Decision | Choice | Why |
|---|---|---|
| Correction model | **Annotation**: a review holds `corrected_value` + note; the extracted value stays | Keeps provenance. The UI shows `extracted → corrected`. |
| New version while previous is extracting | **Accept + serialize per document** | Uploads stay instant, and carry-over always compares against a finished version. Once a newer version exists, older ones are **read-only** (reviews return 409). |
| Identical re-upload | No-op, returns `200` with the current document | Covers impatient double-clicks. New bytes return `201`. |
| Polling vs push | **Polling**, only while something is `queued`/`extracting` (1.5–2 s) | Extraction takes seconds and viewers are few. Polling survives API restarts with no reconnect logic. SSE would be the next step. |
| PDF storage | Postgres `bytea` | Fixtures are ~2 KB. One store means no orphaned files after a flush or restart. Object storage at scale. |
| Field specs | Data in `document_types`, snapshotted per version | Adding a type needs no code change, and history stays stable. |
| Gaps | Reviewable: **Confirm missing** (approve) or **Enter value** (correct) | A gap needs a human as much as a value does. |
| Retry | Only the **current** version, only when `failed` | Older versions are history. |
| Done % | `(approved + corrected) / total` on the current version, gaps included | "100%" means a human looked at every field. |
| Wrong document type | The model also returns `document_check` (matches type? what it looks like + why) **in the same call**. A mismatch flags the list and **replaces the field list** with two choices: re-extract the same PDF as another type (a new version), or confirm the type (`confirmedBy` is recorded) to unlock review. ≥60% gaps without a flag shows a softer "is this the right type?" hint | The evidence checks can't catch a lab report uploaded as an invoice (its quotes are real). A human decides; nothing is deleted. |
| Missing fields | Reviewer **selects text on the PDF → "Add field"** (name, type pre-guessed, scope **this document** or **all documents of the type**). The value is created already approved with the selection as verbatim evidence | Reviewers notice missing fields while reading the document. Type scope applies from each document's next extraction; existing versions keep their field snapshot. |

---

## API

| Method | Path | Notes |
|---|---|---|
| `POST` | `/documents` | multipart `file`, `type`, `title?` → `201`, status `queued` |
| `POST` | `/documents/:id/versions` | multipart `file` → `201` new / `200` identical |
| `GET` | `/documents` | list with current version, status, progress |
| `GET` | `/documents/:id[?version=N]` | current (or given) version, status, values with review, previous value, highlight rects |
| `GET` | `/documents/:id/progress` | pending / approved / corrected / carriedOver (+ gaps, matchesPrevious) |
| `POST` | `/values/:id/review` | `{action:"approve", note?}` or `{action:"correct", value, note?}` |
| `POST` | `/documents/:id/reviews/bulk-approve` | `{valueIds}`, pending values of the current version only |
| `POST` | `/documents/:id/versions/:n/retry` | failed current version only |
| `POST` | `/documents/:id/retype` | `{type}`: re-extract the current PDF as another type (new version) |
| `POST` | `/documents/:id/confirm-type` | overrule a type-mismatch verdict on the current version, unlocking review |
| `POST` | `/documents/:id/fields` | `{label, type, start, end, scope}`: define a field from a text selection (offsets into the current version's parsed text) |
| `GET` | `/documents/:id/versions/:n/file` · `/runs` | the PDF; the prompts + raw LLM responses |
| `GET` | `/document-types` · `/health` | |

---

## Tests

`pnpm turbo test` runs everything. Integration tests start throwaway Postgres + Redis with **testcontainers**, so Docker must be running.

| Package | Count | Covers |
|---|---|---|
| `core` | 61 unit | verbatim matching (line breaks, folding, case), hallucinated or misplaced values → gaps, typed normalization, carry-over decisions, progress, highlight geometry |
| `extraction` | 8 + 4 live | PDF parse + geometry on real fixtures, prompt/schema, response parsing. **Live** (`LIVE_LLM=1 OPEN_AI_API_KEY=… pnpm --filter @lomi/extraction test`): v1 → v2 invoice yields exactly `due_date` + `total_amount` changed, the market report's missing income is a gap, the lease term reads as 24, and a lab report uploaded as an invoice is flagged (a real invoice isn't) |
| `worker` | 16 integration | idempotency (repeat + 3× concurrent), hallucination → gap, LLM failure → `failed` → retry, transient error → re-queued → `failed` after max attempts, lost claim discards results, expired lease recovery, live lease untouched, `FLUSHALL` recovery, per-document ordering, carry-over incl. corrections and matches-previous, type check stored, document-only fields extracted and compared |
| `api` | 27 (integration + logging unit) | request-id echo / minting and its propagation to the version row and job, JSON logger context and levels, instant `queued` upload, validation (non-PDF, unknown type), upload survives Redis down, versions + identical re-upload, per-version file/detail, approve/correct/typed validation, gaps, 409 on superseded versions, bulk approve scoping, retry rules, type-mismatch flag, review blocked until a mismatch is resolved + confirm-type, retype (new version, same PDF), adding fields from a selection (type/document scope, typed validation, duplicates), health |
| `web` | 7 unit | tab grouping (carried-over separate), status colours, text-selection → offsets |

---

## Environment

| Variable | Default | Used by |
|---|---|---|
| `DATABASE_URL` | — (required) | api, worker, migrate |
| `REDIS_URL` | `redis://localhost:6379` | api, worker (`redis://user:pass@host:port/db` and `rediss://` supported) |
| `OPEN_AI_API_KEY` | empty → extractions fail visibly | worker |
| `OPENAI_MODEL` | `gpt-4.1-mini` | worker |
| `EXTRACTION_LEASE_MS` | `20000` | worker |
| `EXTRACTION_MAX_ATTEMPTS` | `3` | worker, reconciler |
| `RECONCILE_INTERVAL_MS` | `10000` | worker |
| `WORKER_CONCURRENCY` | `2` | worker |
| `PORT` | `3000` | api |
| `CORS_ORIGIN` | empty (same-origin only) | api (comma-separated origins) |
| `TRUST_PROXY` | `1` | api (proxy hops, so rate limits see the client IP; `2` behind a CDN + router) |
| `REVIEWER_NAME` | `Alex Morgan` | api (dummy user; no auth) |
| `UPLOAD_RATE_LIMIT` | `20` | api (uploads per client IP per minute) |
| `LOG_FORMAT` | `json` | api, worker (`pretty` for a terminal) |
| `LOG_LEVEL` | `info` | api, worker (`debug` adds health checks, queue waits, skipped jobs) |
| `FIXTURES_DIR` | `../../fixtures` (`/app/fixtures` in Docker) | seed |
| `VITE_API_URL` | `/api` (same-origin) | web, at **build** time |

---

## Deployment

Not deployed for this submission: `docker compose up` is the way to run it. The images are production-ready, and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) walks through a managed-platform setup (Sevalla as the worked example):

- **Backend image** (`Dockerfile`, target `backend`), one image with three commands:
  - web process: `node apps/api/dist/main.js`
  - background worker: `node apps/worker/dist/main.js`
  - pre-deploy job: `sh scripts/migrate-and-seed.sh` (idempotent)
- **Managed Postgres + Redis**, reached over private networking.
- **Web** as a static site: `pnpm turbo build --filter @lomi/web`, publish `apps/web/dist` with SPA fallback to `index.html`. Build with `VITE_API_URL=<api origin>` and set the API's `CORS_ORIGIN=<site origin>`.
- **Abuse guard for a public link**: 10 MB upload cap, 20 uploads/min per IP (600 req/min overall), and a spend cap on the OpenAI key.

---

## What was cut, and what's next

- **Creating new document types from the UI.** Planned flow: "New type…" in the upload dialog, the model *suggests* candidate fields from the first document, the reviewer keeps/renames/retypes them, and the result becomes a type. It also completes the mismatch flow ("create a *Lab report* type from this document"). Today types are added as rows in `document_types` (or via the seed); fields can already be added to existing types from the review screen.

- **Auth and real users.** The reviewer is a dummy (`REVIEWER_NAME`), and there are no permissions or audit UI beyond the append-only reviews.
- **Scanned PDFs.** These have no text layer; they fail with a clear error, and OCR is not supported.
- **Large documents.** The whole text goes into one prompt. Long PDFs need chunking and page-aware prompts.
- **Push updates.** SSE would replace polling.
- **Browser e2e tests.** The UI was verified manually and with scripted headless runs, but there's no Playwright suite in CI.
- **Per-field confidence or model disagreement signals.** A second model or a self-check pass could rank what to review first.
- **Rate limiting** is basic per-IP throttling.

## At 10,000 documents

- **PDFs** move to object storage (S3/GCS), keeping key + sha256 in Postgres. `parsed_text`/`text_layout` could follow.
- **List query.** Paginate it, and stop computing progress by loading values. Keep materialized counts per version (updated in the review transaction) or use one aggregated SQL query.
- **Indexes.** `(status, lease_until)` for the reconciler scan, `(document_id, version_number desc)`, `(value_id, created_at desc)` (exists). The reconciler should page through queued rows instead of loading them all.
- **Workers** scale horizontally. Claims are already safe across processes. Raise per-worker concurrency within LLM rate limits.
- **LLM.** Provider rate-limit-aware concurrency, backoff on 429s, cost and token tracking per run, and batching or cheaper models for easy types.
- **Data lifecycle.** Partition or expire `extraction_runs` (prompts and raw responses grow fastest) and set a retention policy for superseded versions' bytes.
- **Observability.** Logs are already structured and correlated; ship them to a log store (Loki/Datadog) instead of Dozzle, add OpenTelemetry traces with the same ids, and per-stage metrics (queue latency, LLM latency, gap rate per field, carry-over rate) to spot extraction regressions.
