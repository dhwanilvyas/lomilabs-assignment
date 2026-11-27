import type { ExtractedValueDto } from "@lomi/core";
import { describe, expect, it } from "vitest";
import { statusTone, tabOf } from "../status";

const v = (over: Partial<ExtractedValueDto>) => ({ status: "pending", matchesPrevious: false, carriedOver: false, ...over }) as ExtractedValueDto;

describe("tabOf", () => {
  it("puts every pending value in To review, including ones matching the previous review", () => {
    expect(tabOf(v({}))).toBe("review");
    expect(tabOf(v({ matchesPrevious: true }))).toBe("review");
  });

  it("separates carried-over reviews from this version's own", () => {
    expect(tabOf(v({ status: "approved" }))).toBe("approved");
    expect(tabOf(v({ status: "corrected" }))).toBe("corrected");
    expect(tabOf(v({ status: "approved", carriedOver: true }))).toBe("carried");
    expect(tabOf(v({ status: "corrected", carriedOver: true }))).toBe("carried");
  });
});

describe("statusTone", () => {
  it("uses the same CSS variable for the card and the PDF highlight", () => {
    expect(statusTone(v({ status: "approved" })).cssVar).toBe("--status-approved");
    expect(statusTone(v({})).label).toBe("Needs review");
  });
});
