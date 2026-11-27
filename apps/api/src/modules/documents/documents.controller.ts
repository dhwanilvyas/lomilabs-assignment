import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { Throttle } from "@nestjs/throttler";
import type { Response } from "express";
import {
  addFieldRequestSchema,
  retypeRequestSchema,
  type AddFieldRequest,
  type DocumentDetailDto,
  type DocumentListItemDto,
  type ExtractionRunDto,
  type ProgressDto,
  type RetypeRequest,
} from "@lomi/core";
import { ZodValidationPipe } from "../../shared/zod.pipe.js";
import { DocumentsService, type UploadedPdf } from "./documents.service.js";
import { FieldsService } from "./fields.service.js";

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const upload = FileInterceptor("file", { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
/** per client IP per minute; UPLOAD_RATE_LIMIT overrides (read per request, so tests can raise it) */
const uploadThrottle = Throttle({ default: { limit: () => Number(process.env.UPLOAD_RATE_LIMIT) || 20, ttl: 60_000 } });

@Controller("documents")
export class DocumentsController {
  constructor(
    private readonly documents: DocumentsService,
    private readonly fields: FieldsService,
  ) {}

  @Get()
  list(): Promise<DocumentListItemDto[]> {
    return this.documents.list();
  }

  /** multipart/form-data: file (PDF), type, title? */
  @Post()
  @uploadThrottle
  @UseInterceptors(upload)
  create(@UploadedFile() file: UploadedPdf | undefined, @Body() body: { type?: string; title?: string }): Promise<DocumentDetailDto> {
    return this.documents.create(body?.type, body?.title, file);
  }

  /** multipart/form-data: file (PDF). 201 for a new version, 200 if identical to the current one. */
  @Post(":id/versions")
  @uploadThrottle
  @UseInterceptors(upload)
  async addVersion(
    @Param("id") id: string,
    @UploadedFile() file: UploadedPdf | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DocumentDetailDto> {
    const { created, document } = await this.documents.addVersion(id, file);
    res.status(created ? 201 : 200);
    return document;
  }

  /** Current version by default; `?version=N` for history. */
  @Get(":id")
  get(@Param("id") id: string, @Query("version", new ParseIntPipe({ optional: true })) version?: number): Promise<DocumentDetailDto> {
    return this.documents.get(id, version);
  }

  @Get(":id/progress")
  progress(@Param("id") id: string): Promise<ProgressDto> {
    return this.documents.progress(id);
  }

  @Get(":id/versions/:version/file")
  async file(@Param("id") id: string, @Param("version", ParseIntPipe) version: number, @Res({ passthrough: true }) res: Response) {
    const f = await this.documents.file(id, version);
    // a version's bytes never change
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.setHeader("ETag", `"${f.sha256}"`);
    return new StreamableFile(Buffer.from(f.pdf), { type: "application/pdf", disposition: `inline; filename="${encodeURIComponent(f.fileName)}"` });
  }

  @Post(":id/versions/:version/retry")
  @HttpCode(200)
  retry(@Param("id") id: string, @Param("version", ParseIntPipe) version: number): Promise<DocumentDetailDto> {
    return this.documents.retry(id, version);
  }

  /** Re-extract the current PDF as another type (creates a new version). */
  @Post(":id/retype")
  @HttpCode(201)
  retype(@Param("id") id: string, @Body(new ZodValidationPipe(retypeRequestSchema)) body: RetypeRequest): Promise<DocumentDetailDto> {
    return this.documents.retype(id, body.type);
  }

  /** Overrule a type-mismatch verdict on the current version ("it is this type"), unlocking review. */
  @Post(":id/confirm-type")
  @HttpCode(200)
  confirmType(@Param("id") id: string): Promise<DocumentDetailDto> {
    return this.documents.confirmType(id);
  }

  /** Define a new field from a text selection on the current version. */
  @Post(":id/fields")
  @HttpCode(201)
  addField(@Param("id") id: string, @Body(new ZodValidationPipe(addFieldRequestSchema)) body: AddFieldRequest): Promise<DocumentDetailDto> {
    return this.fields.addFromSelection(id, body);
  }

  /** Prompt + raw LLM response of every extraction attempt (debugging). */
  @Get(":id/versions/:version/runs")
  runs(@Param("id") id: string, @Param("version", ParseIntPipe) version: number): Promise<ExtractionRunDto[]> {
    return this.documents.runs(id, version);
  }
}
