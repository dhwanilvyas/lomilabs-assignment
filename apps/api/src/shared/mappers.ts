import {
  computeProgress,
  fieldLabel,
  rectsForRange,
  reviewStatus,
  type ExtractedValueDto,
  type FieldType,
  type Progress,
  type ReviewDto,
  type TextLayout,
} from "@lomi/core";
import type { ExtractedValue, Review } from "@lomi/db";

/** Latest-first ordering for "the current review of a value". */
export const LATEST_REVIEW = { orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }], take: 1 };

type ReviewWithOrigin = Review & { carriedFrom?: (Review & { value: { version: { versionNumber: number } } }) | null };

export function toReviewDto(r: ReviewWithOrigin | null | undefined): ReviewDto | null {
  if (!r) return null;
  return {
    id: r.id,
    action: r.action,
    correctedValue: r.correctedValue,
    note: r.note,
    reviewer: r.reviewer,
    createdAt: r.createdAt.toISOString(),
    carriedFromVersion: r.carriedFrom?.value.version.versionNumber ?? null,
  };
}

export type ValueWithRelations = ExtractedValue & {
  reviews: ReviewWithOrigin[];
  previousValue: (ExtractedValue & { reviews: ReviewWithOrigin[]; version: { versionNumber: number } }) | null;
};

export function toValueDto(v: ValueWithRelations, layout: TextLayout | null): ExtractedValueDto {
  const review = v.reviews[0] ?? null;
  const prev = v.previousValue;
  const prevReview = prev?.reviews[0] ?? null;
  return {
    id: v.id,
    field: v.field,
    label: fieldLabel(v.field),
    fieldType: v.fieldType as FieldType,
    value: v.value,
    normalizedValue: v.normalizedValue,
    evidence: v.evidence,
    isGap: v.value === null,
    gapReason: v.gapReason,
    rejectedValue: v.rejectedValue,
    rejectedEvidence: v.rejectedEvidence,
    status: reviewStatus(review),
    source: v.source,
    carriedOver: !!review?.carriedFromReviewId,
    matchesPrevious: v.matchesPrevious,
    changeKind: v.changeKind,
    review: toReviewDto(review),
    previous: prev
      ? {
          versionNumber: prev.version.versionNumber,
          value: prev.value,
          normalizedValue: prev.normalizedValue,
          evidence: prev.evidence,
          gapReason: prev.gapReason,
          status: reviewStatus(prevReview),
          review: toReviewDto(prevReview),
        }
      : null,
    evidenceRects: layout && v.evidenceStart !== null && v.evidenceEnd !== null ? rectsForRange(layout, v.evidenceStart, v.evidenceEnd) : [],
    valueRects: layout && v.valueStart !== null && v.valueEnd !== null ? rectsForRange(layout, v.valueStart, v.valueEnd) : [],
  };
}

export function progressOf(values: { value: string | null; matchesPrevious: boolean; reviews: Pick<Review, "action" | "carriedFromReviewId">[] }[]): Progress {
  return computeProgress(
    values.map((v) => ({
      isGap: v.value === null,
      matchesPrevious: v.matchesPrevious,
      carriedOver: !!v.reviews[0]?.carriedFromReviewId,
      review: v.reviews[0] ?? null,
    })),
  );
}
