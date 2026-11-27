import { createHash } from "node:crypto";
import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { APP_CONFIG, ExtractionQueue, logContext, PrismaService, type AppConfig } from "@lomi/nest-common";
import { isTypeMismatch } from "@lomi/core";
import type {
  DocumentDetailDto,
  DocumentListItemDto,
  ExtractionRunDto,
  ProgressDto,
  TextLayout,
  TypeCheckDto,
  VersionDetailDto,
} from "@lomi/core";
import type { Prisma } from "@lomi/db";
import { LATEST_REVIEW, progressOf, toValueDto } from "../../shared/mappers.js";

export interface UploadedPdf {
  buffer: Buffer;
  originalname: string;
}

const MAX_TITLE = 200;

const REVIEW_INCLUDE = {
  ...LATEST_REVIEW,
  include: { carriedFrom: { include: { value: { select: { version: { select: { versionNumber: true } } } } } } },
} satisfies Prisma.ExtractedValue$reviewsArgs;

function assertPdf(file: UploadedPdf | undefined): asserts file is UploadedPdf {
  if (!file?.buffer?.length) throw new BadRequestException("A PDF file is required (multipart field `file`).");
  if (file.buffer.subarray(0, 5).toString("latin1") !== "%PDF-") throw new BadRequestException("The uploaded file is not a PDF.");
}

const sha256 = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: ExtractionQueue,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Responds as soon as the version row is committed as `queued`; extraction
   * happens in the worker. Enqueue happens after commit, so a job can never
   * point at a row that doesn't exist; if enqueue fails, the reconciler
   * enqueues the row later.
   */
  async create(type: string | undefined, title: string | undefined, file: UploadedPdf | undefined): Promise<DocumentDetailDto> {
    assertPdf(file);
    if (!type) throw new BadRequestException("`type` is required.");
    const docType = await this.prisma.documentType.findUnique({ where: { name: type } });
    if (!docType) {
      const known = (await this.prisma.documentType.findMany({ select: { name: true } })).map((t) => t.name);
      throw new BadRequestException(`Unknown document type "${type}". Known types: ${known.join(", ")}.`);
    }
    const doc = await this.prisma.document.create({
      data: {
        typeName: type,
        title: (title?.trim() || file.originalname.replace(/\.pdf$/i, "")).slice(0, MAX_TITLE),
        versions: {
          create: {
            versionNumber: 1,
            typeName: type,
            fileName: file.originalname,
            pdf: new Uint8Array(file.buffer),
            sha256: sha256(file.buffer),
            requestId: logContext.get().requestId,
          },
        },
      },
      include: { versions: { select: { id: true } } },
    });
    const versionId = doc.versions[0]!.id;
    logContext.assign({ documentId: doc.id, versionId, versionNumber: 1 });
    this.logger.log({ msg: "document.created", type, fileName: file.originalname, bytes: file.buffer.length });
    await this.queue.enqueue(versionId);
    return this.get(doc.id);
  }

  /**
   * New version of an existing document. Accepted immediately even if the
   * previous version is still extracting: it's stored `queued`, and the
   * worker extracts versions of one document in order. Re-uploading the
   * current version's exact bytes is a no-op (returns `created: false`).
   */
  async addVersion(documentId: string, file: UploadedPdf | undefined): Promise<{ created: boolean; document: DocumentDetailDto }> {
    assertPdf(file);
    const hash = sha256(file.buffer);
    const result = await this.prisma.$transaction(async (tx) => {
      // Row lock serializes concurrent uploads to the same document.
      const locked = await tx.$queryRaw<{ id: string; type_name: string }[]>`SELECT id, type_name FROM documents WHERE id = ${documentId} FOR UPDATE`;
      if (!locked.length) throw new NotFoundException(`Document ${documentId} not found.`);
      const latest = await tx.documentVersion.findFirst({ where: { documentId }, orderBy: { versionNumber: "desc" }, select: { versionNumber: true, sha256: true } });
      if (latest?.sha256 === hash) return null;
      const version = await tx.documentVersion.create({
        data: {
          documentId,
          versionNumber: (latest?.versionNumber ?? 0) + 1,
          typeName: locked[0]!.type_name,
          fileName: file.originalname,
          pdf: new Uint8Array(file.buffer),
          sha256: hash,
          requestId: logContext.get().requestId,
        },
        select: { id: true, versionNumber: true },
      });
      await tx.document.update({ where: { id: documentId }, data: { updatedAt: new Date() } });
      return version;
    });
    if (result) {
      logContext.assign({ versionId: result.id, versionNumber: result.versionNumber });
      this.logger.log({ msg: "version.created", fileName: file.originalname, bytes: file.buffer.length });
      await this.queue.enqueue(result.id);
    } else {
      this.logger.log({ msg: "version.duplicate_ignored", sha256: hash });
    }
    return { created: !!result, document: await this.get(documentId) };
  }

  async list(): Promise<DocumentListItemDto[]> {
    const docs = await this.prisma.document.findMany({
      orderBy: { updatedAt: "desc" },
      include: {
        versions: {
          orderBy: { versionNumber: "desc" },
          take: 1,
          select: {
            versionNumber: true,
            status: true,
            typeCheck: true,
            values: { select: { value: true, matchesPrevious: true, reviews: { ...LATEST_REVIEW, select: { action: true, carriedFromReviewId: true } } } },
          },
        },
      },
    });
    return docs.map((d) => {
      const current = d.versions[0]!;
      return {
        id: d.id,
        type: d.typeName,
        title: d.title,
        createdAt: d.createdAt.toISOString(),
        updatedAt: d.updatedAt.toISOString(),
        currentVersion: current.versionNumber,
        status: current.status,
        progress: progressOf(current.values),
        typeMismatch: isTypeMismatch(current.typeCheck as TypeCheckDto | null),
      };
    });
  }

  async get(documentId: string, versionNumber?: number): Promise<DocumentDetailDto> {
    const doc = await this.prisma.document.findUnique({
      where: { id: documentId },
      include: { versions: { orderBy: { versionNumber: "desc" }, select: { versionNumber: true, status: true, createdAt: true } } },
    });
    if (!doc) throw new NotFoundException(`Document ${documentId} not found.`);
    const current = doc.versions[0]!;
    const selected = versionNumber ?? current.versionNumber;
    const version = await this.versionDetail(documentId, selected, current.versionNumber);
    return {
      id: doc.id,
      type: doc.typeName,
      title: doc.title,
      createdAt: doc.createdAt.toISOString(),
      status: current.status,
      currentVersion: current.versionNumber,
      versions: doc.versions.map((v) => ({ versionNumber: v.versionNumber, status: v.status, createdAt: v.createdAt.toISOString() })),
      version,
    };
  }

  private async versionDetail(documentId: string, versionNumber: number, currentVersion: number): Promise<VersionDetailDto> {
    const v = await this.prisma.documentVersion.findUnique({
      where: { documentId_versionNumber: { documentId, versionNumber } },
      select: {
        id: true,
        versionNumber: true,
        status: true,
        error: true,
        attempts: true,
        createdAt: true,
        textLayout: true,
        parsedText: true,
        fieldSpecs: true,
        typeName: true,
        typeCheck: true,
        comparedToVersion: { select: { versionNumber: true } },
        values: {
          include: {
            reviews: REVIEW_INCLUDE,
            previousValue: { include: { reviews: REVIEW_INCLUDE, version: { select: { versionNumber: true } } } },
          },
        },
      },
    });
    if (!v) throw new NotFoundException(`Version ${versionNumber} of document ${documentId} not found.`);
    const layout = (v.textLayout as TextLayout | null) ?? null;
    // keep the field order of the type's spec
    const order = new Map(((v.fieldSpecs as { field: string }[] | null) ?? []).map((s, i) => [s.field, i]));
    const values = [...v.values].sort((a, b) => (order.get(a.field) ?? 99) - (order.get(b.field) ?? 99));
    return {
      id: v.id,
      versionNumber: v.versionNumber,
      status: v.status,
      createdAt: v.createdAt.toISOString(),
      isCurrent: v.versionNumber === currentVersion,
      error: v.error,
      attempts: v.attempts,
      pages:
        layout?.pages.map((p) => ({
          width: p.width,
          height: p.height,
          items: p.items.map((it) => ({ ...it, t: v.parsedText?.slice(it.s, it.e) ?? "" })),
        })) ?? [],
      typeName: v.typeName,
      typeCheck: (v.typeCheck as TypeCheckDto | null) ?? null,
      values: values.map((val) => toValueDto(val, layout)),
      progress: progressOf(values),
      comparedToVersion: v.comparedToVersion?.versionNumber ?? null,
    };
  }

  async progress(documentId: string): Promise<ProgressDto> {
    const current = await this.prisma.documentVersion.findFirst({
      where: { documentId },
      orderBy: { versionNumber: "desc" },
      select: {
        versionNumber: true,
        status: true,
        values: { select: { value: true, matchesPrevious: true, reviews: { ...LATEST_REVIEW, select: { action: true, carriedFromReviewId: true } } } },
      },
    });
    if (!current) throw new NotFoundException(`Document ${documentId} not found.`);
    return { documentId, versionNumber: current.versionNumber, status: current.status, ...progressOf(current.values) };
  }

  async file(documentId: string, versionNumber: number): Promise<{ pdf: Uint8Array; fileName: string; sha256: string }> {
    const v = await this.prisma.documentVersion.findUnique({
      where: { documentId_versionNumber: { documentId, versionNumber } },
      select: { pdf: true, fileName: true, sha256: true },
    });
    if (!v) throw new NotFoundException(`Version ${versionNumber} of document ${documentId} not found.`);
    return v;
  }

  /**
   * Re-extract the current PDF as a different document type. Implemented as a
   * new version (same bytes, new type) so nothing is lost: the old version and
   * its reviews stay as history, and values of same-named fields carry over.
   */
  async retype(documentId: string, type: string): Promise<DocumentDetailDto> {
    const docType = await this.prisma.documentType.findUnique({ where: { name: type } });
    if (!docType) throw new BadRequestException(`Unknown document type "${type}".`);
    const created = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ type_name: string }[]>`SELECT type_name FROM documents WHERE id = ${documentId} FOR UPDATE`;
      if (!locked.length) throw new NotFoundException(`Document ${documentId} not found.`);
      if (locked[0]!.type_name === type) throw new ConflictException(`The document is already a ${type}.`);
      const latest = await tx.documentVersion.findFirstOrThrow({
        where: { documentId },
        orderBy: { versionNumber: "desc" },
        select: { versionNumber: true, fileName: true, pdf: true, sha256: true },
      });
      await tx.document.update({ where: { id: documentId }, data: { typeName: type } });
      return tx.documentVersion.create({
        data: {
          documentId,
          versionNumber: latest.versionNumber + 1,
          typeName: type,
          fileName: latest.fileName,
          pdf: latest.pdf,
          sha256: latest.sha256,
          requestId: logContext.get().requestId,
        },
        select: { id: true, versionNumber: true },
      });
    });
    logContext.assign({ versionId: created.id, versionNumber: created.versionNumber });
    this.logger.log({ msg: "document.retyped", type });
    await this.queue.enqueue(created.id);
    return this.get(documentId);
  }

  /**
   * The reviewer overrules the model's "this isn't a <type>" verdict on the
   * current version, which unlocks its values for review. The verdict itself
   * is kept, with who overruled it.
   */
  async confirmType(documentId: string, reviewer = this.config.REVIEWER_NAME): Promise<DocumentDetailDto> {
    const latest = await this.prisma.documentVersion.findFirst({
      where: { documentId },
      orderBy: { versionNumber: "desc" },
      select: { id: true, versionNumber: true, status: true, typeCheck: true },
    });
    if (!latest) throw new NotFoundException(`Document ${documentId} not found.`);
    logContext.assign({ versionId: latest.id, versionNumber: latest.versionNumber });
    const tc = latest.typeCheck as TypeCheckDto | null;
    if (latest.status !== "extracted" || !isTypeMismatch(tc)) throw new ConflictException("There is no type mismatch to confirm.");
    await this.prisma.documentVersion.update({
      where: { id: latest.id },
      data: { typeCheck: { ...tc!, confirmedBy: reviewer } as unknown as Prisma.InputJsonValue },
    });
    this.logger.log({ msg: "type.confirmed", detectedType: tc!.detectedType });
    return this.get(documentId);
  }

  /** Only a failed *current* version can be retried; older versions are history. */
  async retry(documentId: string, versionNumber: number): Promise<DocumentDetailDto> {
    const latest = await this.prisma.documentVersion.findFirst({ where: { documentId }, orderBy: { versionNumber: "desc" }, select: { versionNumber: true } });
    if (!latest) throw new NotFoundException(`Document ${documentId} not found.`);
    if (latest.versionNumber !== versionNumber) throw new ConflictException(`Version ${versionNumber} has been superseded by version ${latest.versionNumber}.`);
    const v = await this.prisma.documentVersion.findUniqueOrThrow({ where: { documentId_versionNumber: { documentId, versionNumber } }, select: { id: true } });
    logContext.assign({ versionId: v.id, versionNumber });
    const { count } = await this.prisma.documentVersion.updateMany({
      where: { id: v.id, status: "failed" },
      data: { status: "queued", error: null, attempts: 0, claimToken: null, leaseUntil: null, requestId: logContext.get().requestId },
    });
    if (!count) throw new ConflictException("Only a failed extraction can be retried.");
    this.logger.log({ msg: "version.retry_requested" });
    await this.queue.enqueue(v.id);
    return this.get(documentId, versionNumber);
  }

  async runs(documentId: string, versionNumber: number): Promise<ExtractionRunDto[]> {
    const v = await this.prisma.documentVersion.findUnique({
      where: { documentId_versionNumber: { documentId, versionNumber } },
      select: { runs: { orderBy: { startedAt: "desc" } } },
    });
    if (!v) throw new NotFoundException(`Version ${versionNumber} of document ${documentId} not found.`);
    return v.runs.map((r) => ({
      id: r.id,
      attempt: r.attempt,
      model: r.model,
      prompt: r.prompt,
      rawResponse: r.rawResponse,
      error: r.error,
      startedAt: r.startedAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
    }));
  }
}
