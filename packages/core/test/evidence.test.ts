import { describe, expect, it } from "vitest";
import { lineAnchor, locate, narrowToTypedToken, validateField } from "../src/evidence";

const TEXT = [
  "INVOICE",
  "Invoice Number: INV-2025-0847",
  "Due Date: 2025-10-14",
  " Total Due: $5,230.29",
  "2. TERM. The initial term of this Lease shall be twenty-four (24)",
  "months, commencing on March 1, 2025 and ending on February 28, 2027,",
].join("\n");

const raw = (over: Partial<Parameters<typeof validateField>[2]>) => ({
  field: "f",
  found: true,
  value: null,
  evidence: null,
  reason: null,
  ...over,
});

describe("locate", () => {
  it("finds exact substrings", () => {
    const s = locate(TEXT, "Due Date: 2025-10-14")!;
    expect(TEXT.slice(s.start, s.end)).toBe("Due Date: 2025-10-14");
  });

  it("treats a line break in the document as equal to a space in the quote", () => {
    const s = locate(TEXT, "twenty-four (24) months")!;
    expect(TEXT.slice(s.start, s.end)).toBe("twenty-four (24)\nmonths");
  });

  it("folds typographic dashes and quotes", () => {
    expect(locate(TEXT, "twenty–four (24)")).not.toBeNull();
  });

  it("is case sensitive and character exact", () => {
    expect(locate(TEXT, "due date: 2025-10-14")).toBeNull();
    expect(locate(TEXT, "Due Date: 2025-10-15")).toBeNull();
    expect(locate(TEXT, "Total Due: $5230.29")).toBeNull();
  });
});

describe("validateField", () => {
  it("keeps a value whose evidence and value appear verbatim, slicing both from the text", () => {
    const v = validateField(TEXT, "money", raw({ value: "$5,230.29", evidence: "Total Due: $5,230.29" }));
    expect(v.gapReason).toBeNull();
    expect(v.value).toBe("$5,230.29");
    expect(v.normalizedValue).toBe("5230.29");
    expect(TEXT.slice(v.valueStart!, v.valueEnd!)).toBe("$5,230.29");
    expect(TEXT.slice(v.evidenceStart!, v.evidenceEnd!)).toBe("Total Due: $5,230.29");
  });

  it("turns a hallucinated quote into a gap and records what was rejected", () => {
    const v = validateField(TEXT, "money", raw({ value: "$6,126.45", evidence: "Total Due: $6,126.45" }));
    expect(v.value).toBeNull();
    expect(v.gapReason).toMatch(/does not appear verbatim/);
    expect(v.rejectedValue).toBe("$6,126.45");
    expect(v.rejectedEvidence).toBe("Total Due: $6,126.45");
  });

  it("rejects a real quote paired with a value that is not in it", () => {
    const v = validateField(TEXT, "date", raw({ value: "2025-11-13", evidence: "Due Date: 2025-10-14" }));
    expect(v.value).toBeNull();
    expect(v.gapReason).toMatch(/inside its evidence/);
  });

  it("rejects a value that exists elsewhere in the document but not in the quote", () => {
    const v = validateField(TEXT, "string", raw({ value: "INVOICE", evidence: "Due Date: 2025-10-14" }));
    expect(v.value).toBeNull();
  });

  it("keeps the model's reason when a field is not found", () => {
    const v = validateField(TEXT, "money", raw({ found: false, reason: "No household income figure is given." }));
    expect(v.value).toBeNull();
    expect(v.gapReason).toBe("No household income figure is given.");
  });

  it("gives a default reason when the model gives none", () => {
    expect(validateField(TEXT, "money", raw({ found: false })).gapReason).toBeTruthy();
  });

  it("rejects a value with no evidence", () => {
    expect(validateField(TEXT, "string", raw({ value: "INV-2025-0847" })).gapReason).toMatch(/without an evidence/);
  });

  it("rejects values that can't be read as the field type", () => {
    const v = validateField(TEXT, "date", raw({ value: "INVOICE", evidence: "INVOICE" }));
    expect(v.value).toBeNull();
    expect(v.gapReason).toMatch(/can't be read as a date/);
  });

  it("accepts multi-line evidence", () => {
    const v = validateField(TEXT, "number", raw({ value: "24", evidence: "twenty-four (24) months" }));
    expect(v.value).toBe("24");
    expect(v.normalizedValue).toBe("24");
  });
});

describe("lineAnchor", () => {
  it("returns the normalized line containing the span", () => {
    const start = TEXT.indexOf("$5,230.29");
    expect(lineAnchor(TEXT, start, start + 9)).toBe("Total Due: $5,230.29");
  });

  it("covers every line a span touches", () => {
    const start = TEXT.indexOf("(24)");
    const end = TEXT.indexOf("months") + 6;
    expect(lineAnchor(TEXT, start, end)).toContain("twenty-four (24) months, commencing");
  });
});

describe("typed values returned with surrounding words", () => {
  it("narrows a number written out in words to the digits inside it", () => {
    const quote = "The initial term of this Lease shall be twenty-four (24) months";
    const v = validateField(TEXT, "number", raw({ value: "twenty-four (24)", evidence: quote }));
    expect(v.gapReason).toBeNull();
    expect(v.value).toBe("24");
    expect(v.normalizedValue).toBe("24");
    expect(TEXT.slice(v.valueStart!, v.valueEnd!)).toBe("24"); // offsets point at the narrowed token
  });

  it("narrows an amount with trailing words, and a percent", () => {
    expect(narrowToTypedToken("money", "$2,350.00 per month")).toMatchObject({ start: 0, text: "$2,350.00", normalized: "2350.00" });
    expect(narrowToTypedToken("percent", "about 4.2% this quarter")).toMatchObject({ text: "4.2%", normalized: "4.2" });
    expect(narrowToTypedToken("number", "24, renewable")).toMatchObject({ text: "24" });
  });

  it("refuses to guess: no token, several different tokens, or a bare number for money", () => {
    expect(narrowToTypedToken("number", "twenty-four")).toBeNull();
    expect(narrowToTypedToken("number", "between 12 and 24")).toBeNull();
    expect(narrowToTypedToken("money", "Net 60")).toBeNull();
    expect(narrowToTypedToken("percent", "4.2 points")).toBeNull();
    expect(narrowToTypedToken("date", "on March 1, 2025 sharp")).toBeNull();
  });

  it("still reports a value that can't be read as its type", () => {
    const v = validateField(TEXT, "number", raw({ value: "twenty-four", evidence: "shall be twenty-four (24)" }));
    expect(v.value).toBeNull();
    expect(v.gapReason).toBe('"twenty-four" can\'t be read as a number.');
  });
});
