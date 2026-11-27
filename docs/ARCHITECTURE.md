# Architecture

This document shows how the system is put together and how a document moves through it, from upload, through extraction and review, to a re-uploaded version. The [README](../README.md) explains the decisions behind it. Every diagram here matches the code. File paths point to where each part lives.

**Contents**

1. [System overview](#1-system-overview)
2. [Deployed topology](#2-deployed-topology)
3. [Monorepo packages](#3-monorepo-packages)
4. [Data model](#4-data-model)
5. [Upload → extraction → review](#5-upload--extraction--review)
6. [Version lifecycle](#6-version-lifecycle)
7. [Inside one extraction](#7-inside-one-extraction)
8. [Carry-over decision](#8-carry-over-decision)
9. [Failure recovery](#9-failure-recovery)
10. [Review UI](#10-review-ui)
11. [Observability: following one request](#11-observability-following-one-request)

---

## 1. System overview

`docker compose up` runs everything below. Postgres is the system of record. Redis holds only pointers to work (`{versionId, requestId}`) that Postgres already describes, so if Redis is wiped nothing is lost: the reconciler rebuilds the queue from Postgres.

```mermaid
flowchart LR
  user([Reviewer's browser])

  subgraph web["web · nginx :8080"]
    spa["Vite + React SPA<br/>(static files)"]
    proxy["/api/* reverse proxy<br/>adds x-request-id"]
  end

  subgraph api["api · NestJS :3000"]
    mw["RequestContext middleware<br/>requestId → log context"]
    ctrl["Documents / Reviews /<br/>DocumentTypes / Health"]
    svc["DocumentsService · FieldsService<br/>ReviewsService"]
    q1["ExtractionQueue<br/>(enqueue after commit)"]
    boot["Reconciler<br/>(once on boot)"]
  end

  subgraph worker["worker · NestJS app context (no HTTP)"]
    proc["ExtractionProcessor<br/>BullMQ consumer"]
    ext["ExtractionService<br/>claim → parse → LLM → validate → persist"]
    rec["ReconcileScheduler<br/>every 10 s"]
  end

  pg[("Postgres 17<br/>system of record")]
  redis[("Redis 7<br/>BullMQ 'extraction' queue")]
  openai{{"OpenAI API<br/>gpt-4.1-mini"}}
  migrate["migrate (one-shot)<br/>prisma migrate deploy + seed v1"]

  subgraph tools["local tooling"]
    adminer["Adminer :8081<br/>DB browser"]
    dozzle["Dozzle :8082<br/>log viewer"]
  end

  user -->|HTTP| spa
  user -->|"fetch /api/* (x-request-id)"| proxy
  proxy --> mw --> ctrl --> svc
  svc -->|"Prisma (tx)"| pg
  svc --> q1 -->|"add job id=versionId"| redis
  boot --> pg
  boot --> q1

  redis -->|job| proc --> ext
  ext -->|"claim / heartbeat / persist"| pg
  ext -->|"one structured-output call"| openai
  ext -->|"enqueue successor version"| redis
  rec -->|"expired leases, queued rows"| pg
  rec -->|re-enqueue| redis

  migrate --> pg
  adminer --> pg
  dozzle -.->|"docker.sock (read-only)"| api & worker & web
```

| Component | Code | Responsibility |
|---|---|---|
| web | `apps/web`, `apps/web/nginx.conf` | The SPA. nginx serves the static build, proxies `/api` to the API with the same origin, and writes JSON access logs. |
| api | `apps/api` | HTTP contract: uploads, versions, reviews, retype, reviewer-defined fields. Responds as soon as a row is committed as `queued` and never waits for extraction. |
| worker | `apps/worker` | Runs extractions from the queue, and runs the reconciler on boot and every 10 s. |
| nest-common | `packages/nest-common` | Shared by api and worker: config, Prisma, the queue, the reconciler, and the JSON logger with its log context. |
| Postgres | `packages/db/prisma/schema.prisma` | All state: documents, versions (including PDF bytes), runs, values, reviews, types. |
| Redis | — | The BullMQ queue only. Jobs are removed on completion or failure. |
| migrate | `scripts/migrate-and-seed.sh`, `packages/db/src/seed.ts` | Runs migrations and seeds the fixtures' v1 PDFs. Idempotent. |

---

## 2. Deployed topology

The reference deploy runs the same images on a managed platform. The live URL isn't recorded anywhere in the repo. Step-by-step instructions are in [DEPLOYMENT.md](DEPLOYMENT.md).

```mermaid
flowchart LR
  b([Browser]) -->|"HTTPS"| site["Static site<br/>apps/web/dist<br/>(built with VITE_API_URL)"]
  b -->|"HTTPS + CORS<br/>x-request-id"| apiP

  subgraph app["Backend application (one image, target 'backend')"]
    pre["pre-deploy job<br/>migrate-and-seed.sh"]
    apiP["web process<br/>node apps/api/dist/main.js"]
    wP["background worker<br/>node apps/worker/dist/main.js"]
  end

  pg[("Managed Postgres")]
  rd[("Managed Redis")]
  oa{{"OpenAI"}}
  logs["Platform log viewer<br/>(stdout JSON lines)"]

  pre --> pg
  apiP --> pg
  apiP --> rd
  wP --> pg
  wP --> rd
  wP --> oa
  apiP -.-> logs
  wP -.-> logs
```

Without nginx in front, the browser calls the API cross-origin:
- `CORS_ORIGIN` allows the site's origin.
- `x-request-id` is exposed to the browser, and preflight responses are cached for 10 minutes.
- `TRUST_PROXY=2` lets rate limits see the real client IP behind the CDN and the platform router.

---

## 3. Monorepo packages

This is a Turborepo + pnpm workspace. Arrows point from a package to the packages it depends on. Turbo builds dependencies first (`^build`).

```mermaid
flowchart TD
  web["apps/web<br/>Vite · React 19 · TanStack Query<br/>react-pdf · shadcn"]
  api["apps/api<br/>NestJS HTTP"]
  worker["apps/worker<br/>NestJS + BullMQ consumer"]
  nc["packages/nest-common<br/>config · Prisma · queue · reconciler · logging"]
  ex["packages/extraction<br/>pdf.js parse · prompt · OpenAI client"]
  db["packages/db<br/>Prisma schema · migrations · seed"]
  core["packages/core<br/>pure domain: field specs, normalization,<br/>evidence validation, carry-over, progress, DTOs"]

  web --> core
  api --> nc
  api --> core
  api --> db
  worker --> nc
  worker --> ex
  worker --> core
  worker --> db
  nc --> db
  nc --> core
  ex --> core
```

`core` has no I/O. Everything that decides an outcome is pure and unit-tested there:
- whether a quote is verbatim;
- what a value normalizes to;
- whether a review carries over;
- what percentage of a version is done.

The web app imports the same DTO types and zod schemas that the API validates against.

---

## 4. Data model

```mermaid
erDiagram
  document_types ||--o{ documents : "type_name"
  documents ||--|{ document_versions : "has versions"
  document_versions ||--o{ extraction_runs : "attempts"
  document_versions ||--o{ extracted_values : "one per field"
  document_versions |o--o{ document_versions : "compared_to_version_id"
  extracted_values |o--o{ extracted_values : "previous_value_id"
  extracted_values ||--o{ reviews : "append-only"
  reviews |o--o{ reviews : "carried_from_review_id"

  document_types {
    text name PK
    jsonb fields "FieldSpec[] (data, not code)"
  }
  documents {
    text id PK
    text type_name FK
    text title
    jsonb extra_fields "document-only FieldSpec[]"
  }
  document_versions {
    text id PK "= BullMQ job id"
    text document_id FK
    int version_number "unique per document"
    text type_name "type this version was extracted as"
    bytea pdf
    text sha256
    enum status "queued | extracting | extracted | failed"
    int attempts
    text claim_token "fencing token"
    timestamptz lease_until "heartbeat-extended"
    text request_id "request that queued it"
    text parsed_text "exactly what the LLM saw"
    jsonb text_layout "pdf.js item boxes keyed by offsets"
    jsonb field_specs "snapshot used for this extraction"
    jsonb type_check "matches, detectedType, reason"
    text compared_to_version_id FK
  }
  extraction_runs {
    text id PK
    text version_id FK
    int attempt
    text model
    text prompt
    text raw_response
    text error
  }
  extracted_values {
    text id PK
    text version_id FK "unique(version_id, field)"
    text field
    text field_type
    text value "sliced from parsed_text, null = gap"
    text normalized_value
    text evidence
    int evidence_start
    int value_start
    text anchor "normalized line(s): carry-over key"
    text gap_reason
    text rejected_value
    enum change_kind "new | unchanged | changed"
    bool matches_previous
    enum source "llm | reviewer"
    text previous_value_id FK
  }
  reviews {
    text id PK
    text value_id FK
    enum action "approve | correct"
    text corrected_value
    text note
    text reviewer
    text carried_from_review_id FK
  }
```

The key invariants:
- `unique(version_id, field)` blocks duplicate values, however many times an extraction runs.
- Reviews are append-only. The latest review is the current state. A correction is an annotation, so the extracted value is never overwritten.
- `field_specs` is snapshotted per version, so editing a type never rewrites history.
- A type change, a re-upload and a retry all keep the old versions as read-only history.

---

## 5. Upload → extraction → review

This is the happy path for a first upload, including how the correlation id travels. A later version follows the same path; section 8 shows what changes for it.

```mermaid
sequenceDiagram
  autonumber
  actor R as Reviewer
  participant W as web (SPA + nginx)
  participant A as api
  participant P as Postgres
  participant Q as Redis (BullMQ)
  participant K as worker
  participant L as OpenAI

  R->>W: Upload PDF (type, title)
  W->>A: POST /api/documents<br/>x-request-id: web-3f9c…
  Note over A: middleware puts requestId in the log context,<br/>echoes it back in the response header
  A->>A: %PDF- magic check, known type?
  A->>P: INSERT document + version v1<br/>(status queued, request_id)
  A->>Q: add job {versionId, requestId}<br/>jobId = versionId (dedupe)
  A-->>W: 201 detail (status queued)
  Note over W: polls GET /documents/:id every 1.5 s<br/>only while a version is queued/extracting

  Q->>K: job
  K->>P: SELECT version, any earlier version still queued/extracting?
  K->>P: UPDATE … SET status=extracting, claim_token, lease_until, attempts+1<br/>WHERE queued OR lease expired
  loop every lease/3 while running
    K->>P: heartbeat: extend lease_until WHERE claim_token matches
  end
  K->>K: pdf.js → parsed_text + text_layout
  K->>P: INSERT extraction_run (prompt)
  K->>L: one call: fields + document_check (strict JSON schema)
  L-->>K: {fields:[{value, evidence, reason}], document_check}
  K->>P: UPDATE run.raw_response
  K->>K: validate every field against parsed_text
  K->>P: TX: SELECT … FOR UPDATE, re-check claim_token<br/>insert values (+ carried reviews), status=extracted
  K->>Q: enqueue next queued version of this document, if any

  W->>A: GET /documents/:id
  A-->>W: values + highlight rects + PDF text layer
  R->>W: Approve / Fix / bulk-approve / add field
  W->>A: POST /values/:id/review
  A->>P: INSERT review (only on the current, extracted version)
  A-->>W: status + progress
```

---

## 6. Version lifecycle

The status column is the only source of truth for where a version is. Every transition is a conditional `UPDATE`, so concurrent workers and the reconciler can't both win.

```mermaid
stateDiagram-v2
  [*] --> queued: upload / new version / retype
  queued --> queued: earlier version of same doc unfinished<br/>(job skipped, re-enqueued when it settles)
  queued --> extracting: claim (fencing token, lease, attempts+1)
  extracting --> extracting: heartbeat extends lease
  extracting --> extracted: persist TX, token still ours
  extracting --> failed: PdfParseError / LlmError (terminal)
  extracting --> queued: transient error (DB blip, crash)<br/>attempts < max
  extracting --> queued: reconciler: lease expired, attempts < max
  extracting --> failed: attempts ≥ EXTRACTION_MAX_ATTEMPTS
  failed --> queued: POST …/retry (current version only, attempts reset)
  extracted --> [*]
  note right of extracted
    Read-only once a newer version exists.
    Reviews only on the current version.
  end note
```

---

## 7. Inside one extraction

What `ExtractionService.run` does once it holds the claim. The LLM makes only two judgement calls: which text answers each field, and whether the PDF is the requested type. Everything else is deterministic and checks what the model said against the text pdf.js produced.

```mermaid
flowchart TD
  start([claimed version]) --> specs["Field specs<br/>version snapshot, else type fields + document extra_fields"]
  specs --> parse["parsePdf (pdf.js)<br/>parsed_text + item boxes {s,e,x,y,w,h}"]
  parse -->|no text layer / corrupt| fail1["PdfParseError → failed"]
  parse --> prompt["buildExtractionPrompt<br/>document text between delimiters + field list"]
  prompt --> run["INSERT extraction_run (prompt)"]
  run --> llm["OpenAI · temperature 0 · strict json_schema"]
  llm -->|"HTTP error / no key / bad JSON"| fail2["LlmError → failed<br/>(run keeps raw output)"]
  llm --> resp["per field: found, value, evidence, reason<br/>+ document_check"]
  resp --> each{{"for each field"}}

  each --> found{found?}
  found -- no --> gap1["gap · model's reason"]
  found -- yes --> locate{"evidence occurs verbatim in parsed_text?<br/>(modulo whitespace, quote/dash folding)"}
  locate -- no --> gap2["gap · 'evidence not found'<br/>keeps rejected value + quote"]
  locate -- yes --> inside{"value occurs inside that evidence?"}
  inside -- no --> gap3["gap · rejected"]
  inside -- yes --> slice["value := slice of parsed_text<br/>(never the model's own string)"]
  slice --> norm{"normalizeValue(type)<br/>date · money · number · percent · string"}
  norm -- unreadable --> gap4["gap · can't be read as type"]
  norm -- ok --> ok["value + offsets + anchor line"]

  gap1 & gap2 & gap3 & gap4 & ok --> carry["decideCarryOver vs previous extracted version"]
  carry --> tx["persist TX (fenced by claim_token)"]
  tx -->|token changed| lost["LostClaimError → discard results"]
  tx --> done([extracted])
```

---

## 8. Carry-over decision

When v(N) is extracted, each field is compared with the same field on the most recent earlier **extracted** version (`decideCarryOver` in `packages/core/src/review.ts`). Position in the document is ignored. The comparison uses the normalized line(s) containing the value plus the normalized value, so inserted paragraphs or reflowed text don't make a value count as changed.

```mermaid
flowchart TD
  s([field on v N]) --> p{same field on<br/>previous version?}
  p -- no --> new["change_kind = new<br/>→ Needs review"]
  p -- yes --> both{both found, same anchor line<br/>and same normalized value?}
  both -- yes --> unch["unchanged<br/>copy latest review (carried_from_review_id)<br/>→ Approved / Corrected, badge 'from vN-1'"]
  both -- no --> gaps{gap on both?}
  gaps -- yes --> ug["unchanged gap<br/>→ Needs review (gaps always need a human)"]
  gaps -- no --> chg["changed<br/>→ pending, shows previous value + review"]
  chg --> mp{"new value = what the reviewer<br/>signed off last time?<br/>(correction if corrected, else approved value)"}
  mp -- yes --> bucket["matches_previous = true<br/>→ 'Matches your previous review'<br/>one-click Approve all"]
  mp -- no --> pend["→ Needs review<br/>'was X → now Y'"]
```

Ties go to "changed". A false "changed" costs a reviewer one click, while a false "unchanged" would silently carry a stale approval.

---

## 9. Failure recovery

Correctness never depends on Redis or on BullMQ's own locks. Postgres leases and fencing tokens decide who is allowed to write. Redis and BullMQ only make recovery faster.

```mermaid
sequenceDiagram
  autonumber
  participant A as api
  participant P as Postgres
  participant Q as Redis
  participant K1 as worker (killed)
  participant K2 as worker (restarted)
  participant RC as reconciler (every 10 s + on boot)

  Note over A,Q: Case 1 — worker dies mid-extraction
  K1->>P: claim v (token T1, lease 20 s)
  K1--xK1: SIGKILL (no more heartbeats)
  RC->>P: status=extracting AND lease_until < now()
  RC->>P: UPDATE → queued WHERE claim_token = T1 (or failed if attempts exhausted)
  RC->>Q: add job (jobId = versionId, requestId from row)
  Q->>K2: job
  K2->>P: claim v (token T2) … persist
  Note over K1,K2: if K1 somehow wakes up, its persist TX sees token ≠ T1 → LostClaimError, results discarded

  Note over A,Q: Case 2 — Redis loses everything (FLUSHALL / restart without persistence)
  A->>P: version committed as queued
  A--xQ: enqueue fails or job is wiped
  RC->>P: SELECT status = queued
  RC->>Q: re-add every queued version (dedupe by jobId)

  Note over A,Q: Case 3 — re-upload while previous version is extracting
  A->>P: v2 queued
  Q->>K2: job v2
  K2->>P: v1 still extracting → skip (v2 stays queued)
  K2->>Q: when v1 finishes: enqueue successor v2
```

| Failure | Outcome | Proven by |
|---|---|---|
| Same job delivered twice / three workers race | One claim wins, others skip; `unique(version_id, field)` backstop | `apps/worker/test/extraction.int.test.ts` |
| LLM error, malformed JSON, unparseable PDF | `failed` with error + run row (prompt, raw output); retry button | same |
| DB blip / crash mid-run | back to `queued`, retried, `failed` after `EXTRACTION_MAX_ATTEMPTS` | same |
| Worker killed | lease expires → reconciler requeues (~25 s end to end) | same + manual `docker compose kill worker` |
| `redis-cli FLUSHALL` | reconciler re-enqueues from Postgres | same + manual |
| Upload while Redis is down | API still returns 201; reconciler enqueues later | `apps/api/test/api.int.test.ts` |

---

## 10. Review UI

```mermaid
flowchart LR
  subgraph app["src/app"]
    router["router.tsx<br/>/documents · /documents/:id?version=N"]
    shell["AppShell<br/>sidebar: Documents · dummy user"]
    list["DocumentsPage<br/>status · version · % reviewed · type? chip"]
    detail["DocumentDetailPage"]
  end

  subgraph review["src/features/review"]
    header["VersionHeader<br/>version dropdown · New version · ChangeTypeDialog"]
    panel["FieldPanel (tabs)<br/>To review (+ Matches previous) · Approved · Corrected · Carried over<br/>↑↓ ←→ A F shortcuts · auto-advance"]
    mism["TypeMismatchPanel<br/>replaces the fields when the PDF isn't its type:<br/>re-extract as another type · confirm type"]
    card["FieldCard<br/>Approve · Fix (extracted → corrected) · was X"]
    pdf["PdfViewer (react-pdf)<br/>HighlightLayer · TextSelectionLayer"]
    add["AddFieldPopover<br/>select text → name + type"]
    sel[("selection store (zustand)<br/>selectedValueId")]
  end

  subgraph data["data layer"]
    rq["TanStack Query hooks<br/>useDocument · useReview · useBulkApprove<br/>useRetype · useAddField · useUploadVersion"]
    client["shared/api/client.ts<br/>fetch + x-request-id"]
  end

  router --> shell --> list & detail
  detail --> header & panel & pdf
  detail --> mism
  panel --> card
  pdf --> add
  card <-->|"select / scroll into view"| sel
  pdf <-->|"click highlight / pulse rect"| sel
  list & detail & card & add & header --> rq --> client
```

- Highlight rectangles are computed on the server (`rectsForRange` over the pdf.js item boxes) and scaled to the rendered page. The browser never re-runs text extraction.
- Selecting text to add a field maps the DOM selection back to `parsed_text` offsets (`selectionOffsets.ts`), and the API slices the value from the text it stored. So a field the reviewer adds is verbatim by construction.
- Each value sits in exactly one tab, so the counts add up. Clicking a highlight opens the field's tab. After a review moves a card out of the open tab, the next card is selected.
- If the model says the PDF isn't its type, the field list (and the PDF highlights) is replaced by the mismatch panel. The API enforces the same rule: reviews and new fields get 409 until the type is changed or confirmed (`POST /documents/:id/confirm-type`).
- Polling only runs while something is `queued` or `extracting`. Error toasts show `Ref: <requestId>`, which can be searched in the logs.

---

## 11. Observability: following one request

Every log line from api, worker and nginx is a single JSON object on stdout. All three share the same correlation fields, so one search follows a document end to end.

```mermaid
flowchart LR
  spa["SPA<br/>newRequestId()"] -->|"x-request-id: web-…"| ngx["nginx<br/>keeps it, or mints $request_id<br/>JSON access log"]
  ngx -->|x-request-id| mw["api middleware<br/>validates (else new UUID)<br/>AsyncLocalStorage context<br/>echoes response header"]
  mw --> svcs["services assign<br/>documentId · versionId · valueId"]
  svcs -->|"version.request_id"| pg[("Postgres")]
  svcs -->|"job {versionId, requestId}"| rq[("Redis")]
  rq --> proc["worker processor<br/>context: jobId · requestId · versionId"]
  pg -->|"requestId from row when the job lacks it<br/>(reconciler re-enqueue, FLUSHALL)"| proc
  proc --> steps["ExtractionService adds<br/>documentId · versionNumber · attempt · runId"]
  ngx & mw & steps --> out["stdout JSON lines"] --> dz["Dozzle (local)<br/>or platform log viewer"]
```

**Correlation fields**

| Field | Meaning | Where it appears |
|---|---|---|
| `requestId` | the HTTP request that queued a version (or any API call) | nginx, api, worker — and `document_versions.request_id` |
| `documentId` | one document's whole history | api (from the URL or the service), worker |
| `versionId` | one version's extraction; also the BullMQ job id | api, worker |
| `runId` | one extraction attempt (`extraction_runs` row holds prompt + raw output) | worker |
| `valueId` | one reviewed value | api (reviews) |

**Events** (`msg`)

| Service | Events |
|---|---|
| web (nginx) | `http` (method, path, status, durationS, upstreamS) |
| api | `http` (method, path, status, durationMs) · `document.created` · `version.created` · `version.duplicate_ignored` · `document.retyped` · `type.confirmed` · `version.retry_requested` · `review.recorded` · `review.bulk_approved` · `field.added` · `job.enqueue_failed` |
| worker | `extraction.claimed` · `pdf.parsed` (pages, chars, ms) · `llm.requested` · `llm.completed` (ms) · `fields.validated` (found, gaps, rejected fields, typeMatches) · `extraction.persisted` (carriedOver, changed, matchesPrevious, new) · `extraction.outcome` (outcome, durationMs) · `extraction.failed` / `.interrupted` / `.lost_claim` · `successor.enqueued` · `lease.heartbeat_failed` |
| worker (reconciler) | `reconcile.lease_expired_requeued` / `_failed` · `reconcile.done` |
| debug only | health checks, `job.enqueued`, `job.received` (queue wait), skipped jobs, idle reconcile ticks |

**Tracing locally**

1. Open Dozzle at http://localhost:8082, expand **lomi-review** in the sidebar and choose the merged view for all containers.
2. Search (⌘/Ctrl-F) for any of the following:
   - a `requestId`: the `Ref:` on an error toast, or the `x-request-id` response header in DevTools;
   - a `documentId`: it's in the page URL (`/documents/<id>`);
   - a `versionId`.
3. Lines from nginx, api and worker interleave in time order, so an upload reads top to bottom as `http` (nginx) → `document.created` → `http` (api) → `extraction.claimed` → `pdf.parsed` → `llm.requested` → `llm.completed` → `fields.validated` → `extraction.persisted` → `extraction.outcome`.

Set `LOG_LEVEL=debug` to include queue waits and skips, or `LOG_FORMAT=pretty` for readable lines when running the apps directly in a terminal (`pnpm dev`).
