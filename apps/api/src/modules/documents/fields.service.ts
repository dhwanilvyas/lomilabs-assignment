import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { APP_CONFIG, logContext, PrismaService, type AppConfig } from "@lomi/nest-common";
import { isTypeMismatch, fieldNameFromLabel, type TypeCheckDto, fieldSpecsSchema, lineAnchor, normalizeValue, type AddFieldRequest, type DocumentDetailDto, type FieldSpec } from "@lomi/core";
import { Prisma } from "@lomi/db";
import { DocumentsService } from "./documents.service.js";

const MAX_VALUE_CHARS = 500;

/**
 * Reviewer-defined fields: the reviewer selects text on the PDF and names it.
 * The value is created on the current version already approved (a human
 * chose it, so there's nothing left to review), with the selection as its
 * value and the surrounding line as evidence — verbatim by construction.
 *
 * The field spec is also saved for the future: on the document only, or on
 * the document type (every document of that type extracts it from its next
 * extraction). Existing versions keep their own field snapshot.
 */
@Injectable()
export class FieldsService {
  private readonly logger = new Logger(FieldsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly documents: DocumentsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async addFromSelection(documentId: string, body: AddFieldRequest, reviewer = this.config.REVIEWER_NAME): Promise<DocumentDetailDto> {
    const version = await this.prisma.documentVersion.findFirst({
      where: { documentId },
      orderBy: { versionNumber: "desc" },
      select: { id: true, status: true, parsedText: true, fieldSpecs: true, typeName: true, typeCheck: true, document: { select: { extraFields: true } } },
    });
    if (!version) throw new NotFoundException(`Document ${documentId} not found.`);
    logContext.assign({ versionId: version.id });
    if (version.status !== "extracted" || version.parsedText === null) {
      throw new ConflictException("Fields can be added once the current version has been extracted.");
    }
    if (isTypeMismatch(version.typeCheck as TypeCheckDto | null)) {
      throw new ConflictException("This document doesn't look like its type. Change the type, or confirm the type, before adding fields.");
    }

    const text = version.parsedText;
    if (body.end > text.length || body.start >= body.end) throw new BadRequestException("The selection is outside the document text.");
    // trim whitespace off the selection, keeping offsets exact
    let start = body.start;
    let end = body.end;
    while (start < end && /\s/.test(text[start]!)) start++;
    while (end > start && /\s/.test(text[end - 1]!)) end--;
    if (start === end) throw new BadRequestException("Select some text in the document.");
    if (end - start > MAX_VALUE_CHARS) throw new BadRequestException(`Select at most ${MAX_VALUE_CHARS} characters.`);

    const field = fieldNameFromLabel(body.label);
    if (!field) throw new BadRequestException("Give the field a name with letters or numbers.");
    const specs = fieldSpecsSchema.parse(version.fieldSpecs ?? []);
    if (specs.some((s) => s.field === field)) throw new ConflictException(`This document already has a field named "${field}".`);

    const value = text.slice(start, end);
    const normalizedValue = normalizeValue(body.type, value);
    if (normalizedValue === null) throw new BadRequestException(`"${value}" can't be read as a ${body.type}. Pick another type or adjust the selection.`);

    const lineStart = text.lastIndexOf("\n", start - 1) + 1;
    const nl = text.indexOf("\n", end - 1);
    const lineEnd = nl < 0 ? text.length : nl;
    const spec: FieldSpec = { field, type: body.type, ...(body.description ? { description: body.description } : {}) };

    try {
      await this.prisma.$transaction(async (tx) => {
        const created = await tx.extractedValue.create({
          data: {
            versionId: version.id,
            field,
            fieldType: body.type,
            source: "reviewer",
            value,
            normalizedValue,
            evidence: text.slice(lineStart, lineEnd),
            evidenceStart: lineStart,
            evidenceEnd: lineEnd,
            valueStart: start,
            valueEnd: end,
            anchor: lineAnchor(text, start, end),
            changeKind: "new",
          },
        });
        await tx.review.create({ data: { valueId: created.id, action: "approve", reviewer } });
        await tx.documentVersion.update({ where: { id: version.id }, data: { fieldSpecs: [...specs, spec] as unknown as Prisma.InputJsonValue } });

        if (body.scope === "type") {
          // lock the type row: concurrent additions to the same type must not lose each other
          await tx.$queryRaw`SELECT name FROM document_types WHERE name = ${version.typeName} FOR UPDATE`;
          const type = await tx.documentType.findUniqueOrThrow({ where: { name: version.typeName } });
          const typeFields = fieldSpecsSchema.parse(type.fields);
          if (!typeFields.some((s) => s.field === field)) {
            await tx.documentType.update({ where: { name: type.name }, data: { fields: [...typeFields, spec] as unknown as Prisma.InputJsonValue } });
          }
        } else {
          await tx.$queryRaw`SELECT id FROM documents WHERE id = ${documentId} FOR UPDATE`;
          const doc = await tx.document.findUniqueOrThrow({ where: { id: documentId }, select: { extraFields: true } });
          const extra = fieldSpecsSchema.safeParse(doc.extraFields).data ?? [];
          if (!extra.some((s) => s.field === field)) {
            await tx.document.update({ where: { id: documentId }, data: { extraFields: [...extra, spec] as unknown as Prisma.InputJsonValue } });
          }
        }
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new ConflictException(`This document already has a field named "${field}".`);
      }
      throw err;
    }
    this.logger.log({ msg: "field.added", field, fieldType: body.type, scope: body.scope });
    return this.documents.get(documentId);
  }
}
