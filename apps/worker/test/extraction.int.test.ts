/**
 * Integration tests for the extraction pipeline against real Postgres and
 * Redis (testcontainers) with a fake LLM. These cover the brief's required
 * behaviours: idempotency, failure-as-state, restart/lease recovery, Redis
 * flush recovery, per-document serialization and review carry-over.
 */
import "reflect-metadata";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { getQueueToken } from "@nestjs/bullmq";
import { Test, type TestingModule } from "@nestjs/testing";
import type { Queue } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EXTRACTION_QUEUE, PrismaService, ReconcilerService } from "@lomi/nest-common";
import { startTestInfra, type TestInfra } from "@lomi/nest-common/testing";
import { ExtractionService, LLM_CLIENT } from "../src/extraction/extraction.service.js";
import { WorkerModule } from "../src/worker.module.js";
import { FakeLlm } from "./fake-llm.js";
import { LlmError } from "@lomi/extraction";

const fixture = (name: string) => readFileSync(new URL(`../../../fixtures/documents/${name}`, import.meta.url));
const INVOICE_FIELDS = [
  { field: "invoice_number", type: "string" },
  { field: "issue_date", type: "date" },
  { field: "due_date", type: "date" },
  { field: "vendor_name", type: "string" },
  { field: "total_amount", type: "money" },
];

let infra: TestInfra;
let mod: TestingModule;
let prisma: PrismaService;
let service: ExtractionService;
let reconciler: ReconcilerService;
let queue: Queue;
const llm = new FakeLlm();

beforeAll(async () => {
  infra = await startTestInfra();
  mod = await Test.createTestingModule({
    imports: [WorkerModule.forRoot({ config: infra.config, llm: { provide: LLM_CLIENT, useValue: llm }, processJobs: false, schedule: false })],
  }).compile();
  await mod.init();
  prisma = mod.get(PrismaService);
  service = mod.get(ExtractionService);
  reconciler = mod.get(ReconcilerService);
  queue = mod.get<Queue>(getQueueToken(EXTRACTION_QUEUE));
  await prisma.documentType.create({ data: { name: "invoice", fields: INVOICE_FIELDS } });
});

afterAll(async () => {
  await mod?.close();
  await infra?.stop();
});

beforeEach(async () => {
  llm.respond = (_p, text) => FakeLlm.answer(text);
  llm.calls = 0;
  await prisma.document.deleteMany();
  await queue.obliterate({ force: true });
});

let docSeq = 0;
async function createDocument(file = "invoice-001.pdf") {
  const pdf = fixture(file);
  return prisma.document.create({
    data: {
      typeName: "invoice",
      title: `Invoice ${++docSeq}`,
      versions: { create: { versionNumber: 1, typeName: "invoice", fileName: file, pdf, sha256: createHash("sha256").update(pdf).digest("hex") } },
    },
    include: { versions: true },
  });
}

async function addVersion(documentId: string, versionNumber: number, file = "invoice-001.v2.pdf") {
  const pdf = fixture(file);
  return prisma.documentVersion.create({
    data: { documentId, versionNumber, typeName: "invoice", fileName: file, pdf, sha256: createHash("sha256").update(pdf).digest("hex") },
  });
}

const valuesOf = (versionId: string) =>
  prisma.extractedValue.findMany({
    where: { versionId },
    include: { reviews: { orderBy: { createdAt: "desc" } }, previousValue: true },
    orderBy: { field: "asc" },
  });

describe("extraction", () => {
  it("extracts a version, keeping evidence and the prompt/raw response", async () => {
    const doc = await createDocument();
    const v1 = doc.versions[0]!;
    expect(await service.process(v1.id)).toBe("extracted");

    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: v1.id }, include: { runs: true } });
    expect(version.status).toBe("extracted");
    expect(version.parsedText).toContain("Total Due:");
    expect(version.claimToken).toBeNull();
    expect(version.runs).toHaveLength(1);
    expect(version.runs[0]!.prompt).toContain("invoice_number");
    expect(version.runs[0]!.rawResponse).toContain("INV-2025-0847");

    const values = await valuesOf(v1.id);
    expect(values).toHaveLength(5);
    const total = values.find((v) => v.field === "total_amount")!;
    expect(total).toMatchObject({ value: "$5,230.29", normalizedValue: "5230.29", changeKind: "new", gapReason: null });
    expect(version.parsedText!.slice(total.valueStart!, total.valueEnd!)).toBe("$5,230.29");
  });

  it("does not duplicate values when the same version is processed again or concurrently", async () => {
    const doc = await createDocument();
    const id = doc.versions[0]!.id;
    const outcomes = await Promise.all([service.process(id), service.process(id), service.process(id)]);
    expect(outcomes.filter((o) => o === "extracted")).toHaveLength(1);
    expect(await service.process(id)).toBe("skipped:done");
    expect(await prisma.extractedValue.count({ where: { versionId: id } })).toBe(5);
    expect(llm.calls).toBe(1);
  });

  it("stores a hallucinated value as a gap with a reason", async () => {
    llm.respond = (_p, text) =>
      FakeLlm.answer(text, { total_amount: { value: "$9,999.00", evidence: "Total Due: $9,999.00" }, issue_date: { found: false, value: null, evidence: null, reason: "No issue date." } });
    const doc = await createDocument();
    await service.process(doc.versions[0]!.id);
    const values = await valuesOf(doc.versions[0]!.id);
    const total = values.find((v) => v.field === "total_amount")!;
    expect(total.value).toBeNull();
    expect(total.gapReason).toMatch(/verbatim/);
    expect(total.rejectedValue).toBe("$9,999.00");
    expect(values.find((v) => v.field === "issue_date")!.gapReason).toBe("No issue date.");
  });

  it("turns an LLM failure into a visible, retryable failed state", async () => {
    llm.respond = () => {
      throw new LlmError("LLM request failed: upstream 503");
    };
    const doc = await createDocument();
    const id = doc.versions[0]!.id;
    expect(await service.process(id)).toBe("failed");
    const failed = await prisma.documentVersion.findUniqueOrThrow({ where: { id }, include: { runs: true } });
    expect(failed.status).toBe("failed");
    expect(failed.error).toMatch(/upstream 503/);
    expect(failed.runs[0]!.error).toMatch(/upstream 503/);

    // retry = back to queued (what POST .../retry does)
    llm.respond = (_p, text) => FakeLlm.answer(text);
    await prisma.documentVersion.update({ where: { id }, data: { status: "queued", error: null } });
    expect(await service.process(id)).toBe("extracted");
  });

  it("re-queues (not fails) on an unexpected infrastructure error, until attempts run out", async () => {
    llm.respond = () => {
      throw new Error("connection reset");
    };
    const doc = await createDocument();
    const id = doc.versions[0]!.id;
    expect(await service.process(id)).toBe("requeued");
    let v = await prisma.documentVersion.findUniqueOrThrow({ where: { id } });
    expect(v).toMatchObject({ status: "queued", attempts: 1 });
    expect(v.error).toMatch(/Retrying after an interruption/);

    for (let i = 1; i < infra.config.EXTRACTION_MAX_ATTEMPTS; i++) await service.process(id);
    v = await prisma.documentVersion.findUniqueOrThrow({ where: { id } });
    expect(v.status).toBe("failed");
    expect(v.attempts).toBe(infra.config.EXTRACTION_MAX_ATTEMPTS);
  });

  it("treats malformed model output as a failure, not a crash", async () => {
    llm.respond = () => "{nope";
    const doc = await createDocument();
    expect(await service.process(doc.versions[0]!.id)).toBe("failed");
  });

  it("discards results if the claim was taken over mid-extraction", async () => {
    const doc = await createDocument();
    const id = doc.versions[0]!.id;
    llm.respond = async (_p, text) => {
      // simulate the lease expiring and another worker claiming the version
      await prisma.documentVersion.update({ where: { id }, data: { claimToken: "someone-else" } });
      return FakeLlm.answer(text);
    };
    expect(await service.process(id)).toBe("lost-claim");
    expect(await prisma.extractedValue.count({ where: { versionId: id } })).toBe(0);
    expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id } })).status).toBe("extracting");
  });
});

describe("types and fields", () => {
  it("stores the model's document type check", async () => {
    llm.respond = (_p, text) => {
      const body = JSON.parse(FakeLlm.answer(text));
      return JSON.stringify({ ...body, document_check: { matches_type: false, detected_type: "lab report", reason: "Blood test results." } });
    };
    const doc = await createDocument();
    await service.process(doc.versions[0]!.id);
    const v = await prisma.documentVersion.findUniqueOrThrow({ where: { id: doc.versions[0]!.id } });
    expect(v.typeCheck).toEqual({ matches: false, detectedType: "lab report", reason: "Blood test results." });
  });

  it("extracts the document's reviewer-added fields too, and carries their approval to the next version", async () => {
    const doc = await createDocument();
    await prisma.document.update({ where: { id: doc.id }, data: { extraFields: [{ field: "payment_terms", type: "string" }] } });
    const v1 = doc.versions[0]!;
    await service.process(v1.id);
    const run = await prisma.extractionRun.findFirstOrThrow({ where: { versionId: v1.id } });
    expect(run.prompt).toContain("payment_terms");
    const terms = (await valuesOf(v1.id)).find((v) => v.field === "payment_terms")!;
    expect(terms.value).toBe("Net 30");

    // v2 changes the terms (Net 30 -> Net 60), so it must come back for review
    await prisma.review.create({ data: { valueId: terms.id, action: "approve", reviewer: "r" } });
    const v2 = await addVersion(doc.id, 2);
    await service.process(v2.id);
    const terms2 = (await valuesOf(v2.id)).find((v) => v.field === "payment_terms")!;
    expect(terms2).toMatchObject({ value: "Net 60", changeKind: "changed" });
    expect(terms2.reviews).toHaveLength(0);
  });
});

describe("recovery", () => {
  it("re-queues a version whose worker died mid-extraction, then completes it", async () => {
    const doc = await createDocument();
    const id = doc.versions[0]!.id;
    // a worker claimed it and was killed: lease expired, nobody heartbeating
    await prisma.documentVersion.update({
      where: { id },
      data: { status: "extracting", claimToken: "dead-worker", leaseUntil: new Date(Date.now() - 1000), attempts: 1 },
    });
    const result = await reconciler.reconcile();
    expect(result.requeued).toBe(1);
    expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id } })).status).toBe("queued");
    expect(await queue.getJob(id)).toBeTruthy();
    expect(await service.process(id)).toBe("extracted");
  });

  it("marks a version failed (retryable) after too many interrupted attempts", async () => {
    const doc = await createDocument();
    const id = doc.versions[0]!.id;
    await prisma.documentVersion.update({
      where: { id },
      data: { status: "extracting", claimToken: "dead", leaseUntil: new Date(Date.now() - 1000), attempts: infra.config.EXTRACTION_MAX_ATTEMPTS },
    });
    expect((await reconciler.reconcile()).failed).toBe(1);
    const v = await prisma.documentVersion.findUniqueOrThrow({ where: { id } });
    expect(v.status).toBe("failed");
    expect(v.error).toMatch(/interrupted/);
  });

  it("leaves a live claim alone", async () => {
    const doc = await createDocument();
    const id = doc.versions[0]!.id;
    await prisma.documentVersion.update({
      where: { id },
      data: { status: "extracting", claimToken: "alive", leaseUntil: new Date(Date.now() + 60_000) },
    });
    expect((await reconciler.reconcile()).requeued).toBe(0);
    expect(await service.process(id)).toBe("skipped:claimed");
  });

  it("recovers queued work after Redis is flushed", async () => {
    const doc = await createDocument();
    const id = doc.versions[0]!.id;
    await queue.add("extract", { versionId: id }, { jobId: id });
    const redis = new Redis(infra.config.REDIS_URL);
    await redis.flushall();
    await redis.quit();
    expect(await queue.getJob(id)).toBeUndefined();

    await reconciler.reconcile();
    expect(await queue.getJob(id)).toBeTruthy();
    expect(await service.process(id)).toBe("extracted");
  });
});

describe("versions", () => {
  it("waits for the previous version to finish, then hands off to the next one", async () => {
    const doc = await createDocument();
    const v1 = doc.versions[0]!;
    const v2 = await addVersion(doc.id, 2);
    expect(await service.process(v2.id)).toBe("skipped:waiting");
    expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: v2.id } })).status).toBe("queued");

    expect(await service.process(v1.id)).toBe("extracted");
    expect(await queue.getJob(v2.id)).toBeTruthy(); // successor enqueued
    expect(await service.process(v2.id)).toBe("extracted");
  });

  it("carries over reviews whose evidence is unchanged; changed values go back to pending", async () => {
    const doc = await createDocument();
    const v1 = doc.versions[0]!;
    await service.process(v1.id);
    const v1Values = await valuesOf(v1.id);
    for (const v of v1Values) {
      await prisma.review.create({
        data:
          v.field === "vendor_name"
            ? { valueId: v.id, action: "correct", correctedValue: "Meridian Office Supplies LLC", note: "casing", reviewer: "r" }
            : { valueId: v.id, action: "approve", reviewer: "r" },
      });
    }

    const v2 = await addVersion(doc.id, 2);
    expect(await service.process(v2.id)).toBe("extracted");
    const v2Values = await valuesOf(v2.id);
    const byField = Object.fromEntries(v2Values.map((v) => [v.field, v]));

    const pending = v2Values.filter((v) => v.reviews.length === 0).map((v) => v.field);
    expect(pending.sort()).toEqual(["due_date", "total_amount"]);

    for (const f of ["invoice_number", "issue_date"]) {
      expect(byField[f]!.changeKind).toBe("unchanged");
      expect(byField[f]!.reviews[0]).toMatchObject({ action: "approve" });
      expect(byField[f]!.reviews[0]!.carriedFromReviewId).toBeTruthy();
    }
    expect(byField.vendor_name!.reviews[0]).toMatchObject({ action: "correct", correctedValue: "Meridian Office Supplies LLC", note: "casing" });

    expect(byField.total_amount).toMatchObject({ changeKind: "changed", value: "$6,126.45", matchesPrevious: false });
    expect(byField.total_amount!.previousValue!.value).toBe("$5,230.29");
    expect(byField.due_date!.previousValue!.value).toBe("2025-10-14");

    // v1 and its reviews are untouched
    expect((await valuesOf(v1.id)).every((v) => v.reviews.length === 1)).toBe(true);
    expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: v2.id } })).comparedToVersionId).toBe(v1.id);
  });

  it("flags a changed value that equals the reviewer's earlier correction", async () => {
    const doc = await createDocument();
    const v1 = doc.versions[0]!;
    await service.process(v1.id);
    const total = (await valuesOf(v1.id)).find((v) => v.field === "total_amount")!;
    await prisma.review.create({ data: { valueId: total.id, action: "correct", correctedValue: "6126.45", reviewer: "r" } });

    const v2 = await addVersion(doc.id, 2);
    await service.process(v2.id);
    const newTotal = (await valuesOf(v2.id)).find((v) => v.field === "total_amount")!;
    expect(newTotal).toMatchObject({ changeKind: "changed", matchesPrevious: true });
    expect(newTotal.reviews).toHaveLength(0);
  });
});
