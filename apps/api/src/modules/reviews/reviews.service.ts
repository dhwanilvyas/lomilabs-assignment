import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { APP_CONFIG, logContext, PrismaService, type AppConfig } from "@lomi/nest-common";
import { isTypeMismatch, normalizeValue, reviewStatus, type TypeCheckDto, type FieldType, type Progress, type ReviewDto, type ReviewRequest, type ReviewStatus } from "@lomi/core";
import { LATEST_REVIEW, progressOf, toReviewDto } from "../../shared/mappers.js";

export interface ReviewResultDto {
  valueId: string;
  status: ReviewStatus;
  review: ReviewDto;
  progress: Progress;
}

@Injectable()
export class ReviewsService {
  private readonly logger = new Logger(ReviewsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Appends a review. Corrections are annotations: the extracted value stays
   * as extracted and the review carries the corrected value + note. Only the
   * current, extracted version is reviewable — older versions are history.
   */
  async review(valueId: string, body: ReviewRequest, reviewer = this.config.REVIEWER_NAME): Promise<ReviewResultDto> {
    const value = await this.prisma.extractedValue.findUnique({
      where: { id: valueId },
      select: { id: true, fieldType: true, value: true, versionId: true, version: { select: { documentId: true, versionNumber: true, status: true } } },
    });
    if (!value) throw new NotFoundException(`Value ${valueId} not found.`);
    logContext.assign({ valueId, versionId: value.versionId, documentId: value.version.documentId, versionNumber: value.version.versionNumber });
    await this.assertReviewable(value.version.documentId, value.version.versionNumber, value.version.status);

    if (body.action === "correct" && normalizeValue(value.fieldType as FieldType, body.value) === null) {
      throw new BadRequestException(`"${body.value}" can't be read as a ${value.fieldType}.`);
    }
    const review = await this.prisma.review.create({
      data: {
        valueId,
        action: body.action,
        correctedValue: body.action === "correct" ? body.value : null,
        note: body.note?.trim() || null,
        reviewer,
      },
    });
    this.logger.log({ msg: "review.recorded", action: body.action, reviewId: review.id });
    return { valueId, status: reviewStatus(review), review: toReviewDto(review)!, progress: await this.versionProgress(value.versionId) };
  }

  /** Approves many pending values of the current version at once (the "matches your previous review" bucket). */
  async bulkApprove(documentId: string, valueIds: string[], reviewer = this.config.REVIEWER_NAME): Promise<{ approved: number; skipped: number; progress: Progress }> {
    const current = await this.prisma.documentVersion.findFirst({
      where: { documentId },
      orderBy: { versionNumber: "desc" },
      select: { id: true, versionNumber: true, status: true },
    });
    if (!current) throw new NotFoundException(`Document ${documentId} not found.`);
    logContext.assign({ versionId: current.id, versionNumber: current.versionNumber });
    await this.assertReviewable(documentId, current.versionNumber, current.status);

    const ids = [...new Set(valueIds)];
    const approved = await this.prisma.$transaction(async (tx) => {
      const values = await tx.extractedValue.findMany({
        where: { id: { in: ids }, versionId: current.id },
        select: { id: true, reviews: { ...LATEST_REVIEW, select: { id: true } } },
      });
      if (values.length !== ids.length) throw new BadRequestException("Some values don't belong to this document's current version.");
      const pending = values.filter((v) => v.reviews.length === 0);
      await tx.review.createMany({ data: pending.map((v) => ({ valueId: v.id, action: "approve" as const, reviewer })) });
      return pending.length;
    });
    this.logger.log({ msg: "review.bulk_approved", approved, skipped: ids.length - approved });
    return { approved, skipped: ids.length - approved, progress: await this.versionProgress(current.id) };
  }

  private async assertReviewable(documentId: string, versionNumber: number, status: string) {
    const latest = await this.prisma.documentVersion.findFirst({
      where: { documentId },
      orderBy: { versionNumber: "desc" },
      select: { versionNumber: true, typeCheck: true },
    });
    if (latest && latest.versionNumber !== versionNumber) {
      throw new ConflictException(`Version ${versionNumber} has been superseded by version ${latest.versionNumber}; its reviews are read-only.`);
    }
    if (status !== "extracted") throw new ConflictException(`Version ${versionNumber} is ${status}; only extracted values can be reviewed.`);
    if (isTypeMismatch(latest?.typeCheck as TypeCheckDto | null)) {
      throw new ConflictException("This document doesn't look like its type. Change the type, or confirm the type, before reviewing.");
    }
  }

  private async versionProgress(versionId: string): Promise<Progress> {
    const values = await this.prisma.extractedValue.findMany({
      where: { versionId },
      select: { value: true, matchesPrevious: true, reviews: { ...LATEST_REVIEW, select: { action: true, carriedFromReviewId: true } } },
    });
    return progressOf(values);
  }
}
