# Lomi Review — PDF extraction with human review

PDFs come in, an LLM extracts typed values with a verbatim evidence quote for each, and a reviewer approves or corrects every value next to its highlighted source in the document. When a revised PDF arrives, reviews whose evidence didn't change carry over. Only what actually changed comes back for review.

The brief is in [docs/ASSIGNMENT.md](docs/ASSIGNMENT.md). Diagrams of every moving part (system, data model, request flow, state machine, evidence validation, carry-over, recovery, logging) are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Run it

```sh
cp .env.example .env          # set OPEN_AI_API_KEY
docker compose up             # postgres, redis, migrate+seed, api, worker, web
```

When the app is reachable end to end, the `ready` service prints a box with the URLs below. With `docker compose up -d`, see it with `docker compose logs ready`.

| What | Where |
|---|---|
| Web app | http://localhost:8080 |
| API | http://localhost:3000 (also at `localhost:8080/api`) |
| DB browser (Adminer) | http://localhost:8081 (server `postgres`, user/password/db `lomi`) |
| Logs (Dozzle) | http://localhost:8082 (merged view; search a `requestId`, `documentId` or `versionId`) |

`migrate` applies migrations and seeds **version 1** of the three fixture documents; the worker extracts them within seconds.

**What to click first**

1. Open the invoice. Approve a value, correct another (with a note), and look at the gap on the market report.
2. Upload `fixtures/documents/invoice-001.v2.pdf` as a **New version**. Only due date and total amount come back to review; the rest are in **Carried over**.
3. Optional: upload `fixtures/documents/lab-report-001.pdf` as an invoice to see the wrong-type flow.

**Local development** (Node ≥ 22.12, pnpm 11)

```sh
pnpm i
pnpm infra                    # postgres + redis only
pnpm turbo build lint typecheck test   # the CI gate (tests need Docker: testcontainers)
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

**Postgres owns all state. Redis only holds pointers.** A job is `{ versionId, requestId }` with `jobId = versionId`, so enqueueing the same version twice while a job is waiting is a no-op.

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

## What was cut, and what's next

- **Creating new document types from the UI.** Planned flow: "New type…" in the upload dialog, the model *suggests* candidate fields from the first document, the reviewer keeps/renames/retypes them, and the result becomes a type. It also completes the mismatch flow ("create a *Lab report* type from this document"). Today types are added as rows in `document_types` (or via the seed); fields can already be added to existing types from the review screen.

- **Auth and real users.** The reviewer is a dummy (`REVIEWER_NAME`), and there are no permissions or audit UI beyond the append-only reviews.
- **Scanned PDFs.** These have no text layer; they fail with a clear error, and OCR is not supported.
- **Large documents.** The whole text goes into one prompt. Long PDFs need chunking and page-aware prompts.
- **Push updates.** SSE would replace polling.
- **Browser e2e tests.** The UI was verified manually and with scripted headless runs, but there's no Playwright suite in CI.
- **Per-field confidence or model disagreement signals.** A second model or a self-check pass could rank what to review first.
- **Rate limiting** is basic per-IP throttling.
- **Deployment.** Not deployed; `docker compose up` is the way to run it. The backend image already runs the API, worker and migrations as separate commands for a managed host.

## At 10,000 documents

- **PDFs** move to object storage (S3/GCS), keeping key + sha256 in Postgres. `parsed_text`/`text_layout` could follow.
- **List query.** Paginate it, and stop computing progress by loading values. Keep materialized counts per version (updated in the review transaction) or use one aggregated SQL query.
- **Indexes.** `(status, lease_until)` for the reconciler scan, `(document_id, version_number desc)`, `(value_id, created_at desc)` (exists). The reconciler should page through queued rows instead of loading them all.
- **Workers** scale horizontally. Claims are already safe across processes. Raise per-worker concurrency within LLM rate limits.
- **LLM.** Provider rate-limit-aware concurrency, backoff on 429s, cost and token tracking per run, and batching or cheaper models for easy types.
- **Data lifecycle.** Partition or expire `extraction_runs` (prompts and raw responses grow fastest) and set a retention policy for superseded versions' bytes.
- **Observability.** Logs are already structured and correlated; ship them to a log store (Loki/Datadog) instead of Dozzle, add OpenTelemetry traces with the same ids, and per-stage metrics (queue latency, LLM latency, gap rate per field, carry-over rate) to spot extraction regressions.
