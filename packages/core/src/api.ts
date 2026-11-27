/**
 * HTTP contract shared by the API (validation + response typing) and the web
 * app (fetch typing). Request bodies are zod schemas; responses are types.
 */
import { z } from "zod";
import { FIELD_TYPES, type FieldType } from "./fields";
import type { HighlightRect } from "./layout";
import type { ChangeKind, Progress, ReviewAction, ReviewStatus } from "./review";

export const VERSION_STATUSES = ["queued", "extracting", "extracted", "failed"] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

export const reviewRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve"), note: z.string().trim().max(2000).optional() }),
  z.object({
    action: z.literal("correct"),
    value: z.string().trim().min(1, "A corrected value is required").max(2000),
    note: z.string().trim().max(2000).optional(),
  }),
]);
export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

export const bulkApproveRequestSchema = z.object({
  valueIds: z.array(z.string().min(1)).min(1).max(500),
});
export type BulkApproveRequest = z.infer<typeof bulkApproveRequestSchema>;

export const retypeRequestSchema = z.object({ type: z.string().min(1) });
export type RetypeRequest = z.infer<typeof retypeRequestSchema>;

export const addFieldRequestSchema = z.object({
  label: z.string().trim().min(1).max(80),
  type: z.enum(FIELD_TYPES),
  /** [start, end) offsets of the selected text in the current version's parsed text */
  start: z.number().int().min(0),
  end: z.number().int().positive(),
  /** "document": only this document · "type": every document of this type, from its next extraction */
  scope: z.enum(["document", "type"]),
  description: z.string().trim().max(300).optional(),
});
export type AddFieldRequest = z.infer<typeof addFieldRequestSchema>;

/** The model's verdict on whether a PDF is the requested document type. */
export interface TypeCheckDto {
  matches: boolean;
  detectedType: string | null;
  reason: string | null;
  /** a reviewer overruled a mismatch verdict ("it is this type, review anyway") */
  confirmedBy?: string | null;
}

/** The model says the PDF isn't the type it was extracted as, and no reviewer has overruled it. Its values aren't reviewable until resolved. */
export function isTypeMismatch(tc: TypeCheckDto | null | undefined): boolean {
  return tc?.matches === false && !tc.confirmedBy;
}

export interface ReviewDto {
  id: string;
  action: ReviewAction;
  correctedValue: string | null;
  note: string | null;
  reviewer: string;
  createdAt: string;
  /** set when this review was copied from the previous version */
  carriedFromVersion: number | null;
}

export interface PreviousValueDto {
  versionNumber: number;
  value: string | null;
  normalizedValue: string | null;
  evidence: string | null;
  gapReason: string | null;
  status: ReviewStatus;
  review: ReviewDto | null;
}

export interface ExtractedValueDto {
  id: string;
  field: string;
  label: string;
  fieldType: FieldType;
  value: string | null;
  normalizedValue: string | null;
  evidence: string | null;
  isGap: boolean;
  gapReason: string | null;
  rejectedValue: string | null;
  rejectedEvidence: string | null;
  status: ReviewStatus;
  /** `reviewer` = added by selecting text on the PDF */
  source: "llm" | "reviewer";
  carriedOver: boolean;
  matchesPrevious: boolean;
  changeKind: ChangeKind;
  review: ReviewDto | null;
  previous: PreviousValueDto | null;
  /** highlight of the whole evidence quote */
  evidenceRects: HighlightRect[];
  /** highlight of the value inside the quote */
  valueRects: HighlightRect[];
}

export interface VersionSummaryDto {
  versionNumber: number;
  status: VersionStatus;
  createdAt: string;
}

export interface VersionDetailDto extends VersionSummaryDto {
  id: string;
  isCurrent: boolean;
  error: string | null;
  attempts: number;
  /** page sizes in PDF points, and every text run with its offsets + text (for selection) */
  pages: { width: number; height: number; items: { s: number; e: number; x: number; y: number; w: number; h: number; t: string }[] }[];
  /** document type this version was extracted as */
  typeName: string;
  typeCheck: TypeCheckDto | null;
  values: ExtractedValueDto[];
  progress: Progress;
  /** number of the version carry-over compared against, if any */
  comparedToVersion: number | null;
}

export interface DocumentDetailDto {
  id: string;
  type: string;
  title: string;
  createdAt: string;
  /** status of the current (latest) version */
  status: VersionStatus;
  currentVersion: number;
  versions: VersionSummaryDto[];
  /** the version being viewed (current unless ?version= given) */
  version: VersionDetailDto;
}

export interface DocumentListItemDto {
  id: string;
  type: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  currentVersion: number;
  status: VersionStatus;
  progress: Progress;
  /** the model flagged the current version as not matching its type */
  typeMismatch: boolean;
}

export interface ProgressDto extends Progress {
  documentId: string;
  versionNumber: number;
  status: VersionStatus;
}

export interface ExtractionRunDto {
  id: string;
  attempt: number;
  model: string;
  prompt: string;
  rawResponse: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface DocumentTypeDto {
  name: string;
  label: string;
  fields: { field: string; type: FieldType; label: string }[];
}

export interface ApiErrorDto {
  error: string;
  message: string;
}
