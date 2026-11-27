import { describe, expect, it } from "vitest";
import { computeProgress, decideCarryOver, type PreviousValue } from "../src/review";

const approved = { id: "r1", action: "approve" as const, correctedValue: null, note: null };
const corrected = (v: string) => ({ id: "r2", action: "correct" as const, correctedValue: v, note: "fixed" });

const prev = (over: Partial<PreviousValue> = {}): PreviousValue => ({
  id: "p1",
  normalizedValue: "5230.29",
  anchor: "Total Due: $5,230.29",
  review: approved,
  ...over,
});

describe("decideCarryOver", () => {
  it("marks a field with no previous version as new", () => {
    expect(decideCarryOver("money", { normalizedValue: "1", anchor: "x" }, undefined)).toEqual({
      previousValueId: null,
      changeKind: "new",
      carryReview: null,
      matchesPrevious: false,
    });
  });

  it("carries the review when line and value are unchanged", () => {
    const d = decideCarryOver("money", { normalizedValue: "5230.29", anchor: "Total Due: $5,230.29" }, prev());
    expect(d).toMatchObject({ changeKind: "unchanged", carryReview: approved, previousValueId: "p1" });
  });

  it("carries a correction too", () => {
    const review = corrected("$5,000.00");
    const d = decideCarryOver("money", { normalizedValue: "5230.29", anchor: "Total Due: $5,230.29" }, prev({ review }));
    expect(d.carryReview).toBe(review);
  });

  it("does not carry when the value changed", () => {
    const d = decideCarryOver("money", { normalizedValue: "6126.45", anchor: "Total Due: $6,126.45" }, prev());
    expect(d).toMatchObject({ changeKind: "changed", carryReview: null, matchesPrevious: false });
  });

  it("does not carry when the surrounding line changed but the value did not", () => {
    const d = decideCarryOver("money", { normalizedValue: "5230.29", anchor: "Total Due (revised): $5,230.29" }, prev());
    expect(d).toMatchObject({ changeKind: "changed", carryReview: null, matchesPrevious: true });
  });

  it("flags a changed value that equals the reviewer's previous correction", () => {
    const d = decideCarryOver(
      "money",
      { normalizedValue: "6126.45", anchor: "Total Due: $6,126.45" },
      prev({ review: corrected("6,126.45") }),
    );
    expect(d).toMatchObject({ changeKind: "changed", carryReview: null, matchesPrevious: true });
  });

  it("keeps an unreviewed unchanged value pending", () => {
    const d = decideCarryOver("money", { normalizedValue: "5230.29", anchor: "Total Due: $5,230.29" }, prev({ review: null }));
    expect(d).toMatchObject({ changeKind: "unchanged", carryReview: null, matchesPrevious: false });
  });

  it("never carries a gap, but offers a previously confirmed gap for bulk approval", () => {
    const d = decideCarryOver("money", { normalizedValue: null, anchor: null }, prev({ normalizedValue: null, anchor: null }));
    expect(d).toMatchObject({ changeKind: "unchanged", carryReview: null, matchesPrevious: true });
  });

  it("does not match a gap against a previous real value", () => {
    const d = decideCarryOver("money", { normalizedValue: null, anchor: null }, prev());
    expect(d).toMatchObject({ changeKind: "changed", matchesPrevious: false });
  });
});

describe("computeProgress", () => {
  it("counts statuses, carry-overs and gaps", () => {
    const p = computeProgress([
      { isGap: false, carriedOver: true, matchesPrevious: false, review: { action: "approve" } },
      { isGap: false, carriedOver: true, matchesPrevious: false, review: { action: "correct" } },
      { isGap: false, carriedOver: false, matchesPrevious: true, review: null },
      { isGap: true, carriedOver: false, matchesPrevious: false, review: null },
    ]);
    expect(p).toEqual({ total: 4, pending: 2, approved: 1, corrected: 1, carriedOver: 2, matchesPrevious: 1, gaps: 1, percentReviewed: 50 });
  });

  it("handles empty", () => expect(computeProgress([]).percentReviewed).toBe(0));
});
