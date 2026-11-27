/**
 * HTTP-level tests against real Postgres + Redis (testcontainers). No worker
 * runs here: extraction results are written directly so the tests focus on
 * the API contract — instant uploads, validation, versioning and review rules.
 */
import "reflect-metadata";
import { readFileSync } from "node:fs";
import type { INestApplication } from "@nestjs/common";
import { getQueueToken } from "@nestjs/bullmq";
import { Test } from "@nestjs/testing";
import type { Queue } from "bullmq";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EXTRACTION_QUEUE, PrismaService } from "@lomi/nest-common";
import { startTestInfra, type TestInfra } from "@lomi/nest-common/testing";
import type { DocumentDetailDto } from "@lomi/core";
import { AppModule } from "../src/app.module.js";

const invoiceV1 = readFileSync(new URL("../../../fixtures/documents/invoice-001.pdf", import.meta.url));
const invoiceV2 = readFileSync(new URL("../../../fixtures/documents/invoice-001.v2.pdf", import.meta.url));

// the suite uploads more than the production per-minute limit
process.env.UPLOAD_RATE_LIMIT = "1000";

let infra: TestInfra;
let app: INestApplication;
let prisma: PrismaService;
let queue: Queue;

beforeAll(async () => {
  infra = await startTestInfra();
  const mod = await Test.createTestingModule({ imports: [AppModule.forRoot(infra.config, { reconcileOnBoot: false })] }).compile();
  app = mod.createNestApplication();
  await app.init();
  prisma = app.get(PrismaService);
  queue = app.get<Queue>(getQueueToken(EXTRACTION_QUEUE));
  await prisma.documentType.create({
    data: {
      name: "invoice",
      fields: [
        { field: "invoice_number", type: "string" },
        { field: "total_amount", type: "money" },
      ],
    },
  });
  await prisma.documentType.create({ data: { name: "receipt", fields: [{ field: "total_amount", type: "money" }] } });
});

afterAll(async () => {
  await app?.close();
  await infra?.stop();
});

beforeEach(async () => {
  await prisma.document.deleteMany();
  await queue.obliterate({ force: true });
});

const http = () => request(app.getHttpServer());

async function upload(type = "invoice", file = invoiceV1): Promise<DocumentDetailDto> {
  const res = await http().post("/documents").field("type", type).attach("file", file, "invoice.pdf").expect(201);
  return res.body;
}

/** Simulates the worker finishing a version, so review endpoints have values to act on. */
async function markExtracted(
  documentId: string,
  versionNumber: number,
  values: { field: string; value: string | null; type?: string }[],
  extra: { parsedText?: string; typeCheck?: object } = {},
) {
  const v = await prisma.documentVersion.findUniqueOrThrow({ where: { documentId_versionNumber: { documentId, versionNumber } } });
  await prisma.documentVersion.update({
    where: { id: v.id },
    data: {
      status: "extracted",
      parsedText: extra.parsedText ?? "x",
      typeCheck: extra.typeCheck,
      fieldSpecs: values.map((x) => ({ field: x.field, type: x.type ?? "string" })),
      values: {
        create: values.map((x) => ({
          field: x.field,
          fieldType: x.type ?? "string",
          value: x.value,
          normalizedValue: x.value,
          gapReason: x.value === null ? "Not in document." : null,
        })),
      },
    },
  });
  return prisma.extractedValue.findMany({ where: { versionId: v.id }, orderBy: { field: "asc" } });
}

describe("POST /documents", () => {
  it("responds immediately with a queued version and enqueues the extraction", async () => {
    const started = Date.now();
    const doc = await upload();
    expect(Date.now() - started).toBeLessThan(2000);
    expect(doc).toMatchObject({ type: "invoice", title: "invoice", status: "queued", currentVersion: 1 });
    expect(doc.version.values).toEqual([]);
    expect(await queue.getJob(doc.version.id)).toBeTruthy();
  });

  it("rejects non-PDFs, missing files and unknown types", async () => {
    await http().post("/documents").field("type", "invoice").attach("file", Buffer.from("hello"), "a.pdf").expect(400);
    await http().post("/documents").field("type", "invoice").expect(400);
    const res = await http().post("/documents").field("type", "pay_stub").attach("file", invoiceV1, "a.pdf").expect(400);
    expect(res.body.message).toMatch(/Unknown document type "pay_stub"/);
  });

  it("still accepts the upload when Redis is unavailable (the reconciler enqueues it later)", async () => {
    const original = queue.add.bind(queue);
    queue.add = (() => Promise.reject(new Error("redis down"))) as typeof queue.add;
    try {
      const doc = await upload();
      expect(doc.status).toBe("queued");
    } finally {
      queue.add = original;
    }
  });
});

describe("versions", () => {
  it("adds a new version, and treats re-uploading the same bytes as a no-op", async () => {
    const doc = await upload();
    const v2 = await http().post(`/documents/${doc.id}/versions`).attach("file", invoiceV2, "v2.pdf").expect(201);
    expect(v2.body).toMatchObject({ currentVersion: 2, status: "queued" });
    expect(v2.body.versions.map((v: { versionNumber: number }) => v.versionNumber)).toEqual([2, 1]);

    const again = await http().post(`/documents/${doc.id}/versions`).attach("file", invoiceV2, "v2.pdf").expect(200);
    expect(again.body.currentVersion).toBe(2);
  });

  it("serves each version's own PDF and detail", async () => {
    const doc = await upload();
    await http().post(`/documents/${doc.id}/versions`).attach("file", invoiceV2, "v2.pdf").expect(201);
    const f1 = await http().get(`/documents/${doc.id}/versions/1/file`).expect(200).expect("content-type", "application/pdf");
    expect(Buffer.compare(f1.body as Buffer, invoiceV1)).toBe(0);
    const old = await http().get(`/documents/${doc.id}?version=1`).expect(200);
    expect(old.body.version).toMatchObject({ versionNumber: 1, isCurrent: false });
    await http().get(`/documents/${doc.id}?version=9`).expect(404);
  });

  it("404s for an unknown document", async () => {
    await http().get("/documents/nope").expect(404);
    await http().post("/documents/nope/versions").attach("file", invoiceV1, "a.pdf").expect(404);
  });
});

describe("reviews", () => {
  it("approves and corrects (as an annotation) and reports progress", async () => {
    const doc = await upload();
    const [inv, total] = await markExtracted(doc.id, 1, [
      { field: "invoice_number", value: "INV-1" },
      { field: "total_amount", value: "$10.00", type: "money" },
    ]);

    const a = await http().post(`/values/${inv!.id}/review`).send({ action: "approve" }).expect(201);
    expect(a.body).toMatchObject({ status: "approved", progress: { approved: 1, pending: 1 } });

    const c = await http().post(`/values/${total!.id}/review`).send({ action: "correct", value: "$12.00", note: "typo" }).expect(201);
    expect(c.body).toMatchObject({ status: "corrected", review: { correctedValue: "$12.00", note: "typo" } });

    const detail = await http().get(`/documents/${doc.id}`).expect(200);
    const t = detail.body.version.values.find((v: { field: string }) => v.field === "total_amount");
    expect(t).toMatchObject({ value: "$10.00", status: "corrected", review: { correctedValue: "$12.00" } });

    const progress = await http().get(`/documents/${doc.id}/progress`).expect(200);
    expect(progress.body).toMatchObject({ total: 2, approved: 1, corrected: 1, pending: 0, percentReviewed: 100 });
  });

  it("validates review bodies and corrected values against the field type", async () => {
    const doc = await upload();
    const [, total] = await markExtracted(doc.id, 1, [
      { field: "invoice_number", value: "INV-1" },
      { field: "total_amount", value: "$10.00", type: "money" },
    ]);
    await http().post(`/values/${total!.id}/review`).send({ action: "correct" }).expect(400);
    await http().post(`/values/${total!.id}/review`).send({ action: "nope" }).expect(400);
    const res = await http().post(`/values/${total!.id}/review`).send({ action: "correct", value: "ten" }).expect(400);
    expect(res.body.message).toMatch(/can't be read as a money/);
  });

  it("lets a reviewer confirm a gap or fill it in", async () => {
    const doc = await upload();
    const [inv] = await markExtracted(doc.id, 1, [{ field: "invoice_number", value: null }]);
    await http().post(`/values/${inv!.id}/review`).send({ action: "correct", value: "INV-9" }).expect(201);
  });

  it("refuses reviews on a version that isn't extracted yet, or has been superseded", async () => {
    const doc = await upload();
    const [inv] = await markExtracted(doc.id, 1, [{ field: "invoice_number", value: "INV-1" }]);
    await http().post(`/documents/${doc.id}/versions`).attach("file", invoiceV2, "v2.pdf").expect(201);
    const res = await http().post(`/values/${inv!.id}/review`).send({ action: "approve" }).expect(409);
    expect(res.body.message).toMatch(/superseded by version 2/);
  });

  it("bulk-approves pending values of the current version only", async () => {
    const doc = await upload();
    const [a, b] = await markExtracted(doc.id, 1, [
      { field: "invoice_number", value: "INV-1" },
      { field: "total_amount", value: "$1.00", type: "money" },
    ]);
    await http().post(`/values/${a!.id}/review`).send({ action: "correct", value: "INV-2" }).expect(201);
    const res = await http().post(`/documents/${doc.id}/reviews/bulk-approve`).send({ valueIds: [a!.id, b!.id] }).expect(200);
    expect(res.body).toMatchObject({ approved: 1, skipped: 1, progress: { approved: 1, corrected: 1 } });

    const other = await upload();
    const [x] = await markExtracted(other.id, 1, [{ field: "invoice_number", value: "INV-3" }]);
    await http().post(`/documents/${doc.id}/reviews/bulk-approve`).send({ valueIds: [x!.id] }).expect(400);
  });
});

describe("type mismatch and retype", () => {
  it("flags a type mismatch in the list and detail", async () => {
    const doc = await upload();
    await markExtracted(doc.id, 1, [{ field: "invoice_number", value: null }], {
      typeCheck: { matches: false, detectedType: "lab report", reason: "It is a blood test report." },
    });
    const list = await http().get("/documents").expect(200);
    expect(list.body[0].typeMismatch).toBe(true);
    const detail = await http().get(`/documents/${doc.id}`).expect(200);
    expect(detail.body.version).toMatchObject({ typeName: "invoice", typeCheck: { matches: false, detectedType: "lab report" } });
  });

  it("blocks review of a mismatched version until the reviewer confirms the type", async () => {
    const doc = await upload();
    await markExtracted(doc.id, 1, [{ field: "invoice_number", value: "INV-1" }], {
      typeCheck: { matches: false, detectedType: "lab report", reason: "It is a blood test report." },
    });
    const detail = await http().get(`/documents/${doc.id}`).expect(200);
    const valueId = detail.body.version.values[0].id;
    await http().post(`/values/${valueId}/review`).send({ action: "approve" }).expect(409);
    await http().post(`/documents/${doc.id}/reviews/bulk-approve`).send({ valueIds: [valueId] }).expect(409);

    const confirmed = await http().post(`/documents/${doc.id}/confirm-type`).expect(200);
    expect(confirmed.body.version.typeCheck).toMatchObject({ matches: false, confirmedBy: expect.any(String) });
    expect((await http().get("/documents").expect(200)).body[0].typeMismatch).toBe(false);
    await http().post(`/values/${valueId}/review`).send({ action: "approve" }).expect(201);
    await http().post(`/documents/${doc.id}/confirm-type`).expect(409); // nothing left to confirm
  });

  it("re-extracts the same PDF as another type in a new version, keeping the old one", async () => {
    const doc = await upload();
    await markExtracted(doc.id, 1, [{ field: "invoice_number", value: "INV-1" }]);
    const res = await http().post(`/documents/${doc.id}/retype`).send({ type: "receipt" }).expect(201);
    expect(res.body).toMatchObject({ type: "receipt", currentVersion: 2, status: "queued", version: { typeName: "receipt" } });
    const old = await http().get(`/documents/${doc.id}?version=1`).expect(200);
    expect(old.body.version).toMatchObject({ typeName: "invoice", isCurrent: false });
    expect(await queue.getJob(res.body.version.id)).toBeTruthy();
    const f2 = await http().get(`/documents/${doc.id}/versions/2/file`).expect(200);
    expect(Buffer.compare(f2.body as Buffer, invoiceV1)).toBe(0);

    await http().post(`/documents/${doc.id}/retype`).send({ type: "receipt" }).expect(409);
    await http().post(`/documents/${doc.id}/retype`).send({ type: "nope" }).expect(400);
  });
});

describe("reviewer-defined fields", () => {
  const TEXT = "Invoice Number: INV-1\nPayment Terms: Net 60\nLate fee: 1.5% per month";
  const span = (needle: string) => ({ start: TEXT.indexOf(needle), end: TEXT.indexOf(needle) + needle.length });

  it("adds an approved value from a selection and saves the field on the type", async () => {
    const doc = await upload();
    await markExtracted(doc.id, 1, [{ field: "invoice_number", value: "INV-1" }], { parsedText: TEXT });
    const res = await http()
      .post(`/documents/${doc.id}/fields`)
      .send({ label: "Payment terms", type: "string", ...span(" Net 60\n"), scope: "type" })
      .expect(201);
    const added = res.body.version.values.find((v: { field: string }) => v.field === "payment_terms");
    expect(added).toMatchObject({ value: "Net 60", source: "reviewer", status: "approved", evidence: "Payment Terms: Net 60" });

    const types = await http().get("/document-types").expect(200);
    expect(types.body.find((t: { name: string }) => t.name === "invoice").fields.map((f: { field: string }) => f.field)).toContain("payment_terms");

    await http()
      .post(`/documents/${doc.id}/fields`)
      .send({ label: "Payment terms", type: "string", ...span("Net 60"), scope: "type" })
      .expect(409);
  });

  it("saves document-only fields on the document, and validates the type", async () => {
    const doc = await upload();
    await markExtracted(doc.id, 1, [{ field: "invoice_number", value: "INV-1" }], { parsedText: TEXT });
    await http()
      .post(`/documents/${doc.id}/fields`)
      .send({ label: "Late fee", type: "money", ...span("Net 60"), scope: "document" })
      .expect(400);
    await http()
      .post(`/documents/${doc.id}/fields`)
      .send({ label: "Late fee", type: "percent", ...span("1.5%"), scope: "document" })
      .expect(201);
    const stored = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
    expect(stored.extraFields).toEqual([{ field: "late_fee", type: "percent" }]);
  });

  it("rejects selections before extraction or outside the text", async () => {
    const doc = await upload();
    await http().post(`/documents/${doc.id}/fields`).send({ label: "X", type: "string", start: 0, end: 3, scope: "document" }).expect(409);
    await markExtracted(doc.id, 1, [], { parsedText: TEXT });
    await http().post(`/documents/${doc.id}/fields`).send({ label: "X", type: "string", start: 0, end: 9999, scope: "document" }).expect(400);
  });
});

describe("retry", () => {
  it("re-queues a failed current version and rejects anything else", async () => {
    const doc = await upload();
    await http().post(`/documents/${doc.id}/versions/1/retry`).expect(409); // queued, not failed
    await prisma.documentVersion.updateMany({ where: { documentId: doc.id }, data: { status: "failed", error: "LLM down" } });
    await queue.obliterate({ force: true });

    const res = await http().post(`/documents/${doc.id}/versions/1/retry`).expect(200);
    expect(res.body).toMatchObject({ status: "queued" });
    expect(res.body.version.error).toBeNull();
    expect(await queue.getJob(res.body.version.id)).toBeTruthy();
  });
});

describe("request correlation", () => {
  it("echoes a client x-request-id, stamps it on the version and carries it in the job", async () => {
    const requestId = "web-test0123456789";
    const res = await http().post("/documents").set("x-request-id", requestId).field("type", "invoice").attach("file", invoiceV1, "invoice.pdf").expect(201);
    expect(res.headers["x-request-id"]).toBe(requestId);
    const version = await prisma.documentVersion.findFirstOrThrow({ where: { documentId: res.body.id } });
    expect(version.requestId).toBe(requestId);
    const job = await queue.getJob(version.id);
    expect(job?.data).toEqual({ versionId: version.id, requestId });
  });

  it("mints an id when the client sends none or a malformed one", async () => {
    const a = await http().get("/documents").expect(200);
    const b = await http().get("/documents").set("x-request-id", "bad id").expect(200);
    expect(a.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(b.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.headers["x-request-id"]).not.toBe(b.headers["x-request-id"]);
  });
});

describe("misc", () => {
  it("lists documents with status and progress, and document types from the DB", async () => {
    await upload();
    const list = await http().get("/documents").expect(200);
    expect(list.body[0]).toMatchObject({ type: "invoice", status: "queued", currentVersion: 1, progress: { total: 0 } });
    const types = await http().get("/document-types").expect(200);
    const invoice = types.body.find((t: { name: string }) => t.name === "invoice");
    expect(invoice).toMatchObject({ label: "Invoice" });
    expect(invoice.fields.map((f: { field: string }) => f.field)).toEqual(expect.arrayContaining(["invoice_number", "total_amount"]));
  });

  it("reports health", async () => {
    const res = await http().get("/health").expect(200);
    expect(res.body).toMatchObject({ db: "ok", redis: "ok" });
  });
});
