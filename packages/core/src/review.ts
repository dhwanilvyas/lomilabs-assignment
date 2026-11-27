import type { FieldType } from "./fields";
import { normalizeValue } from "./normalize";

export type ReviewAction = "approve" | "correct";
export type ReviewStatus = "pending" | "approved" | "corrected";
/** How a value relates to the same field on the previous extracted version. */
export type ChangeKind = "new" | "unchanged" | "changed";

export interface ReviewLike {
  id: string;
  action: ReviewAction;
  correctedValue: string | null;
  note: string | null;
}

export function reviewStatus(review: Pick<ReviewLike, "action"> | null | undefined): ReviewStatus {
  if (!review) return "pending";
  return review.action === "approve" ? "approved" : "corrected";
}

/**
 * The value a reviewer has signed off on: the correction if there is one,
 * else the extracted value. Normalized for comparison. null = "confirmed
 * missing" (approved gap) or not reviewed.
 */
export function effectiveNormalizedValue(
  type: FieldType,
  normalizedValue: string | null,
  review: Pick<ReviewLike, "action" | "correctedValue"> | null,
): string | null {
  if (!review) return null;
  if (review.action === "correct") {
    return review.correctedValue === null ? null : (normalizeValue(type, review.correctedValue) ?? review.correctedValue.trim().toLowerCase());
  }
  return normalizedValue;
}

export interface PreviousValue {
  id: string;
  normalizedValue: string | null;
  anchor: string | null;
  /** current (latest) review of the previous value, if any */
  review: ReviewLike | null;
}

export interface NextValue {
  normalizedValue: string | null;
  anchor: string | null;
}

export interface CarryOverDecision {
  previousValueId: string | null;
  changeKind: ChangeKind;
  /** Review to copy onto the new value (marks it carried over), or null → pending. */
  carryReview: ReviewLike | null;
  /**
   * Pending, but the new value equals what the reviewer signed off on last
   * time (e.g. the client fixed the document to match a correction). The UI
   * groups these for one-click bulk approval; a human still confirms.
   */
  matchesPrevious: boolean;
}

/**
 * "Unchanged" = the field was found in both versions, the normalized line(s)
 * of text containing the value are identical, and the normalized value is
 * identical. We compare the value's line rather than the LLM's quote because
 * the quote's boundaries vary from run to run; the line is a property of the
 * document. Position is ignored, so text shifting up/down doesn't matter.
 * False "changed" only costs a re-review; false "unchanged" would silently
 * carry a stale approval, so ties go to "changed".
 */
export function decideCarryOver(type: FieldType, next: NextValue, prev: PreviousValue | undefined): CarryOverDecision {
  if (!prev) return { previousValueId: null, changeKind: "new", carryReview: null, matchesPrevious: false };

  const nextIsGap = next.normalizedValue === null;
  const prevIsGap = prev.normalizedValue === null;
  const unchanged =
    !nextIsGap && !prevIsGap && next.anchor !== null && next.anchor === prev.anchor && next.normalizedValue === prev.normalizedValue;

  if (unchanged) {
    return { previousValueId: prev.id, changeKind: "unchanged", carryReview: prev.review, matchesPrevious: false };
  }

  const changeKind: ChangeKind = nextIsGap && prevIsGap ? "unchanged" : "changed";
  const matchesPrevious =
    prev.review !== null && effectiveNormalizedValue(type, prev.normalizedValue, prev.review) === next.normalizedValue;
  return { previousValueId: prev.id, changeKind, carryReview: null, matchesPrevious };
}

export interface ProgressInput {
  isGap: boolean;
  carriedOver: boolean;
  matchesPrevious: boolean;
  review: Pick<ReviewLike, "action"> | null;
}

export interface Progress {
  total: number;
  pending: number;
  approved: number;
  corrected: number;
  /** values whose current review was carried over from the previous version (subset of approved + corrected) */
  carriedOver: number;
  /** pending values that match the previous review (subset of pending) */
  matchesPrevious: number;
  gaps: number;
  /** (approved + corrected) / total, 0–100 */
  percentReviewed: number;
}

export function computeProgress(values: ProgressInput[]): Progress {
  const p: Progress = { total: values.length, pending: 0, approved: 0, corrected: 0, carriedOver: 0, matchesPrevious: 0, gaps: 0, percentReviewed: 0 };
  for (const v of values) {
    const status = reviewStatus(v.review);
    p[status]++;
    if (v.isGap) p.gaps++;
    if (status !== "pending" && v.carriedOver) p.carriedOver++;
    if (status === "pending" && v.matchesPrevious) p.matchesPrevious++;
  }
  p.percentReviewed = p.total === 0 ? 0 : Math.floor(((p.approved + p.corrected) / p.total) * 100);
  return p;
}
