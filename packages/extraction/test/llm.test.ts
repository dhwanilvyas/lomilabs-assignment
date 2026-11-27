import { describe, expect, it } from "vitest";
import type { FieldSpec } from "@lomi/core";
import { buildExtractionPrompt, LlmError, parseExtractionResponse } from "../src/llm";

const specs: FieldSpec[] = [
  { field: "invoice_number", type: "string" },
  { field: "total_amount", type: "money" },
];

describe("buildExtractionPrompt", () => {
  it("lists every field and restricts the schema to them", () => {
    const p = buildExtractionPrompt("invoice", specs, "TEXT");
    expect(p.user).toContain("invoice_number");
    expect(p.user).toContain("total_amount (a monetary amount)");
    expect(p.user).toContain("<<<DOCUMENT\nTEXT\nDOCUMENT>>>");
    expect(JSON.stringify(p.schema)).toContain('"enum":["invoice_number","total_amount"]');
  });
});

describe("parseExtractionResponse", () => {
  it("returns one result per expected field, filling in missing ones", () => {
    const raw = JSON.stringify({
      fields: [
        { field: "invoice_number", found: true, value: "INV-1", evidence: "Invoice Number: INV-1", reason: null },
        { field: "invoice_number", found: true, value: "DUPE", evidence: "x", reason: null },
        { field: "bogus", found: true, value: "x", evidence: "x", reason: null },
      ],
    });
    const out = parseExtractionResponse(raw, specs).fields;
    expect(out.map((r) => r.field)).toEqual(["invoice_number", "total_amount"]);
    expect(out[0]!.value).toBe("INV-1");
    expect(out[1]).toMatchObject({ found: false, reason: "The model did not return this field." });
  });

  it("returns the document type check when present", () => {
    const raw = JSON.stringify({
      document_check: { matches_type: false, detected_type: "lab report", reason: "It is a blood test report." },
      fields: [],
    });
    expect(parseExtractionResponse(raw, specs).typeCheck).toEqual({ matches: false, detectedType: "lab report", reason: "It is a blood test report." });
    expect(parseExtractionResponse(JSON.stringify({ fields: [] }), specs).typeCheck).toBeNull();
  });

  it("throws LlmError on malformed output", () => {
    expect(() => parseExtractionResponse("{not json", specs)).toThrow(LlmError);
    expect(() => parseExtractionResponse('{"fields":[{"field":1}]}', specs)).toThrow(LlmError);
  });
});
