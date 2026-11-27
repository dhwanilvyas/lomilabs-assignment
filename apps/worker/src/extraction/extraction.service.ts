import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { APP_CONFIG, ExtractionQueue, logContext, PrismaService, type AppConfig } from "@lomi/nest-common";
import { decideCarryOver, fieldSpecsSchema, mergeFieldSpecs, type FieldSpec, type TextLayout, type ValidatedField } from "@lomi/core";
import type { Prisma } from "@lomi/db";
import {
  buildExtractionPrompt,
  LlmError,
  parseExtractionResponse,
  parsePdf,
  PdfParseError,
  renderPrompt,
  validateAll,
  type LlmClient,
  type TypeCheck,
} from "@lomi/extraction";

export const LLM_CLIENT = Symbol("LLM_CLIENT");

export type ProcessOutcome =
  | "extracted"
  | "failed"
  | "requeued"
  | "skipped:not-found"
  | "skipped:done"
  | "skipped:waiting"
  | "skipped:claimed"
  | "lost-claim";

/** Another worker (or the reconciler) took the version over; our results must be discarded. */
class LostClaimError extends Error {}

/**
 * Runs one extraction for one version. Every step is safe to repeat:
 *
 *  - claim: a conditional UPDATE moves `queued` (or `extracting` with an
 *    expired lease) to `extracting` with a fresh fencing token. Only one
 *    worker can win; everyone else skips.
 *  - heartbeat: extends the lease while the LLM call runs, so a slow call
 *    isn't mistaken for a dead worker. A killed worker stops heartbeating and
 *    the reconciler re-queues the version after the lease expires.
 *  - persist: one transaction re-checks the fencing token under a row lock,
 *    writes values + carried-over reviews, and flips status to `extracted`.
 *    unique(version_id, field) backstops any path that slips past the token.
 *  - failure: a problem with the *document or the model* (unparseable PDF,
 *    LLM error, malformed output) flips the version to `failed` — visible
 *    and retryable — with the error stored; the run row keeps prompt + raw
 *    output for debugging. An *infrastructure* error (database blip, restart
 *    mid-run) is transient: the version goes back to `queued` and the
 *    reconciler retries it, until EXTRACTION_MAX_ATTEMPTS turns it `failed`.
 */
@Injectable()
export class ExtractionService {
  private readonly logger = new Logger(ExtractionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: ExtractionQueue,
    @Inject(LLM_CLIENT) private readonly llm: LlmClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async process(versionId: string): Promise<ProcessOutcome> {
    return logContext.run({ versionId }, async () => {
      const started = Date.now();
      const outcome = await this.processInContext(versionId);
      const line = { msg: "extraction.outcome", outcome, durationMs: Date.now() - started };
      if (outcome.startsWith("skipped")) this.logger.debug(line);
      else if (outcome === "extracted") this.logger.log(line);
      else this.logger.warn(line);
      return outcome;
    });
  }

  private async processInContext(versionId: string): Promise<ProcessOutcome> {
    const version = await this.prisma.documentVersion.findUnique({
      where: { id: versionId },
      select: { id: true, documentId: true, versionNumber: true, status: true, requestId: true },
    });
    if (!version) return "skipped:not-found";
    // jobs re-enqueued without a request id (reconciler) still get the one stored on the row
    logContext.assign({ documentId: version.documentId, versionNumber: version.versionNumber, requestId: logContext.get().requestId ?? version.requestId ?? undefined });
    if (version.status === "extracted" || version.status === "failed") return "skipped:done";

    // Per-document serialization: carry-over compares against the previous
    // version's final state, so wait until earlier versions settle. Nothing
    // is lost by returning: the version stays `queued` in Postgres and is
    // enqueued again when its predecessor finishes (or by the reconciler).
    const blocking = await this.prisma.documentVersion.count({
      where: { documentId: version.documentId, versionNumber: { lt: version.versionNumber }, status: { in: ["queued", "extracting"] } },
    });
    if (blocking > 0) return "skipped:waiting";

    const token = randomUUID();
    const now = new Date();
    const claimed = await this.prisma.documentVersion.updateMany({
      where: {
        id: versionId,
        OR: [{ status: "queued" }, { status: "extracting", OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] }],
      },
      data: {
        status: "extracting",
        claimToken: token,
        leaseUntil: new Date(now.getTime() + this.config.EXTRACTION_LEASE_MS),
        attempts: { increment: 1 },
        error: null,
      },
    });
    if (claimed.count === 0) return "skipped:claimed";
    this.logger.log({ msg: "extraction.claimed", leaseMs: this.config.EXTRACTION_LEASE_MS });

    const stopHeartbeat = this.startHeartbeat(versionId, token);
    let outcome: ProcessOutcome;
    try {
      outcome = await this.run(versionId, token);
    } finally {
      stopHeartbeat();
    }
    await this.enqueueSuccessor(version.documentId, version.versionNumber);
    return outcome;
  }

  private async run(versionId: string, token: string): Promise<ProcessOutcome> {
    const version = await this.prisma.documentVersion.findUniqueOrThrow({
      where: { id: versionId },
      include: { document: { select: { extraFields: true } } },
    });
    // The version's own type (a type change creates a new version), plus any
    // fields reviewers added to this document only.
    const docType = await this.prisma.documentType.findUniqueOrThrow({ where: { name: version.typeName } });
    const specs = version.fieldSpecs
      ? fieldSpecsSchema.parse(version.fieldSpecs)
      : mergeFieldSpecs(fieldSpecsSchema.parse(docType.fields), fieldSpecsSchema.safeParse(version.document.extraFields).data ?? []);
    let runId: string | null = null;
    logContext.assign({ attempt: version.attempts });

    try {
      let t = Date.now();
      const parsed = await parsePdf(new Uint8Array(version.pdf));
      this.logger.log({ msg: "pdf.parsed", pages: parsed.layout.pages.length, chars: parsed.text.length, bytes: version.pdf.length, ms: Date.now() - t });

      const prompt = buildExtractionPrompt(version.typeName, specs, parsed.text);
      const run = await this.prisma.extractionRun.create({
        data: { versionId, attempt: version.attempts, model: this.llm.model, prompt: renderPrompt(prompt) },
      });
      runId = run.id;
      logContext.assign({ runId });

      t = Date.now();
      this.logger.log({ msg: "llm.requested", model: this.llm.model, type: version.typeName, fields: specs.length });
      const raw = await this.llm.complete(prompt);
      this.logger.log({ msg: "llm.completed", model: this.llm.model, responseChars: raw.length, ms: Date.now() - t });
      await this.prisma.extractionRun.update({ where: { id: run.id }, data: { rawResponse: raw } });
      const response = parseExtractionResponse(raw, specs);
      const validated = validateAll(parsed.text, specs, response.fields);
      const gaps = validated.filter((v) => v.value === null);
      this.logger.log({
        msg: "fields.validated",
        found: validated.length - gaps.length,
        gaps: gaps.length,
        // the model answered but its quote/value didn't check out against the PDF text
        rejected: gaps.filter((v) => v.rejectedValue !== null || v.rejectedEvidence !== null).map((v) => v.field),
        typeMatches: response.typeCheck?.matches ?? null,
        detectedType: response.typeCheck?.matches === false ? response.typeCheck.detectedType : undefined,
      });

      t = Date.now();
      const summary = await this.persist(versionId, token, specs, parsed.text, parsed.layout, validated, response.typeCheck);
      await this.prisma.extractionRun.update({ where: { id: run.id }, data: { finishedAt: new Date() } });
      this.logger.log({ msg: "extraction.persisted", ...summary, ms: Date.now() - t });
      return "extracted";
    } catch (err) {
      if (err instanceof LostClaimError) {
        this.logger.warn({ msg: "extraction.lost_claim", note: "lease expired and another attempt took over; results discarded" });
        if (runId) await this.prisma.extractionRun.update({ where: { id: runId }, data: { error: "Claim lost (lease expired); superseded by another attempt.", finishedAt: new Date() } });
        return "lost-claim";
      }
      const terminal = err instanceof PdfParseError || err instanceof LlmError;
      const message = terminal ? (err as Error).message : `Unexpected extraction error: ${(err as Error).message}`;
      this.logger.error({ msg: terminal ? "extraction.failed" : "extraction.interrupted", error: message, errorType: (err as Error).name }, terminal ? undefined : (err as Error).stack);
      try {
        if (runId) await this.prisma.extractionRun.update({ where: { id: runId }, data: { error: message, finishedAt: new Date() } });
        const exhausted = version.attempts >= this.config.EXTRACTION_MAX_ATTEMPTS;
        const toFailed = terminal || exhausted;
        const { count } = await this.prisma.documentVersion.updateMany({
          where: { id: versionId, claimToken: token, status: "extracting" },
          data: toFailed
            ? { status: "failed", error: message, claimToken: null, leaseUntil: null }
            : { status: "queued", error: `Retrying after an interruption: ${message}`, claimToken: null, leaseUntil: null },
        });
        if (!count) return "lost-claim";
        return toFailed ? "failed" : "requeued";
      } catch (recordErr) {
        // Can't even record the outcome (database down). The lease will
        // expire and the reconciler will re-queue the version.
        this.logger.error({ msg: "extraction.outcome_not_recorded", error: (recordErr as Error).message, note: "lease will expire; reconciler re-queues" });
        return "lost-claim";
      }
    }
  }

  private async persist(
    versionId: string,
    token: string,
    specs: FieldSpec[],
    text: string,
    layout: TextLayout,
    validated: ValidatedField[],
    typeCheck: TypeCheck | null,
  ): Promise<{ comparedToVersion: number | null; carriedOver: number; matchesPrevious: number; changed: number; new: number }> {
    return this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ claim_token: string | null; status: string; document_id: string; version_number: number }[]>`
        SELECT claim_token, status::text AS status, document_id, version_number FROM document_versions WHERE id = ${versionId} FOR UPDATE`;
      if (!row || row.claim_token !== token || row.status !== "extracting") throw new LostClaimError();

      // Carry-over baseline: the most recent earlier version that was extracted.
      const previous = await tx.documentVersion.findFirst({
        where: { documentId: row.document_id, versionNumber: { lt: row.version_number }, status: "extracted" },
        orderBy: { versionNumber: "desc" },
        include: { values: { include: { reviews: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 } } } },
      });
      const prevByField = new Map((previous?.values ?? []).map((v) => [v.field, v]));
      const summary = { comparedToVersion: previous?.versionNumber ?? null, carriedOver: 0, matchesPrevious: 0, changed: 0, new: 0 };

      // Defensive: no values can exist for a version that never reached `extracted`.
      await tx.extractedValue.deleteMany({ where: { versionId } });

      for (const v of validated) {
        const spec = specs.find((s) => s.field === v.field)!;
        const prev = prevByField.get(v.field);
        const prevReview = prev?.reviews[0] ?? null;
        const decision = decideCarryOver(
          spec.type,
          { normalizedValue: v.normalizedValue, anchor: v.anchor },
          prev && { id: prev.id, normalizedValue: prev.normalizedValue, anchor: prev.anchor, review: prevReview },
        );
        const created = await tx.extractedValue.create({
          data: {
            versionId,
            field: v.field,
            fieldType: spec.type,
            value: v.value,
            normalizedValue: v.normalizedValue,
            evidence: v.evidence,
            evidenceStart: v.evidenceStart,
            evidenceEnd: v.evidenceEnd,
            valueStart: v.valueStart,
            valueEnd: v.valueEnd,
            anchor: v.anchor,
            gapReason: v.gapReason,
            rejectedValue: v.rejectedValue,
            rejectedEvidence: v.rejectedEvidence,
            previousValueId: decision.previousValueId,
            changeKind: decision.changeKind,
            matchesPrevious: decision.matchesPrevious,
          },
        });
        if (decision.changeKind === "changed") summary.changed++;
        else if (decision.changeKind === "new") summary.new++;
        if (decision.matchesPrevious) summary.matchesPrevious++;
        if (decision.carryReview && prevReview) {
          summary.carriedOver++;
          await tx.review.create({
            data: {
              valueId: created.id,
              action: prevReview.action,
              correctedValue: prevReview.correctedValue,
              note: prevReview.note,
              reviewer: prevReview.reviewer,
              carriedFromReviewId: prevReview.id,
            },
          });
        }
      }

      await tx.documentVersion.update({
        where: { id: versionId },
        data: {
          status: "extracted",
          parsedText: text,
          textLayout: layout as unknown as Prisma.InputJsonValue,
          fieldSpecs: specs as unknown as Prisma.InputJsonValue,
          typeCheck: (typeCheck ?? undefined) as Prisma.InputJsonValue | undefined,
          comparedToVersionId: previous?.id ?? null,
          extractedAt: new Date(),
          claimToken: null,
          leaseUntil: null,
          error: null,
        },
      });
      return summary;
    });
  }

  private startHeartbeat(versionId: string, token: string): () => void {
    const every = Math.max(250, Math.floor(this.config.EXTRACTION_LEASE_MS / 3));
    const timer = setInterval(() => {
      this.prisma.documentVersion
        .updateMany({
          where: { id: versionId, claimToken: token, status: "extracting" },
          data: { leaseUntil: new Date(Date.now() + this.config.EXTRACTION_LEASE_MS) },
        })
        .catch((err: Error) => this.logger.warn({ msg: "lease.heartbeat_failed", error: err.message }));
    }, every);
    timer.unref();
    return () => clearInterval(timer);
  }

  /** A newer version may have been waiting on this one. */
  private async enqueueSuccessor(documentId: string, versionNumber: number): Promise<void> {
    const next = await this.prisma.documentVersion.findFirst({
      where: { documentId, versionNumber: { gt: versionNumber }, status: "queued" },
      orderBy: { versionNumber: "asc" },
      select: { id: true, requestId: true },
    });
    if (next) {
      this.logger.log({ msg: "successor.enqueued", nextVersionId: next.id });
      await this.queue.enqueue(next.id, next.requestId, "worker");
    }
  }
}
