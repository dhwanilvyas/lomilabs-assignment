import type { ExtractedValueDto } from "@lomi/core";

export interface StatusTone {
  label: string;
  /** CSS custom property holding the colour (shared by cards and PDF highlights) */
  cssVar: string;
  /** `.tag` tone class (tinted background, readable ink) */
  tone: string;
  border: string;
}

const TONES = {
  pending: { label: "Needs review", cssVar: "--status-pending", tone: "tone-pending", border: "border-l-pending" },
  approved: { label: "Approved", cssVar: "--status-approved", tone: "tone-approved", border: "border-l-approved" },
  corrected: { label: "Corrected", cssVar: "--status-corrected", tone: "tone-corrected", border: "border-l-corrected" },
} satisfies Record<string, StatusTone>;

export function statusTone(v: Pick<ExtractedValueDto, "status">): StatusTone {
  return TONES[v.status];
}

/**
 * The panel's tabs. Every value is in exactly one, so the counts add up:
 * carried-over reviews get their own tab instead of mixing into Approved /
 * Corrected, because on a new version they're the ones you *don't* need to look at.
 */
export type Tab = "review" | "approved" | "corrected" | "carried";

export function tabOf(v: Pick<ExtractedValueDto, "status" | "carriedOver">): Tab {
  if (v.status === "pending") return "review";
  if (v.carriedOver) return "carried";
  return v.status;
}
