/**
 * Opt-in end-to-end check against the real LLM (costs < $0.01):
 *   LIVE_LLM=1 OPEN_AI_API_KEY=... pnpm --filter @lomi/extraction test
 * Verifies the brief's acceptance criterion on the real fixtures: after
 * re-extracting the revised invoice, exactly the two changed fields need review.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decideCarryOver, documentTypeCatalogSchema, fieldTypeOf, type ValidatedField } from "@lomi/core";
import { buildExtractionPrompt, OpenAiLlmClient, parseExtractionResponse, parsePdf, validateAll } from "../src";

const live = process.env.LIVE_LLM === "1" && !!process.env.OPEN_AI_API_KEY;
const fixtures = new URL("../../../fixtures/", import.meta.url);
const catalog = documentTypeCatalogSchema.parse(JSON.parse(readFileSync(new URL("expected-fields.json", fixtures), "utf8")));
const llm = new OpenAiLlmClient(process.env.OPEN_AI_API_KEY ?? "", process.env.OPENAI_MODEL ?? "gpt-4.1-mini");

async function run(url: URL, type: string) {
  const { text } = await parsePdf(new Uint8Array(readFileSync(url)));
  const specs = catalog[type]!;
  const response = parseExtractionResponse(await llm.complete(buildExtractionPrompt(type, specs, text)), specs);
  return { values: validateAll(text, specs, response.fields), typeCheck: response.typeCheck };
}

async function extract(file: string, type: string): Promise<ValidatedField[]> {
  return (await run(new URL(`documents/${file}`, fixtures), type)).values;
}

describe.skipIf(!live)("live extraction", () => {
  it("invoice v1 → v2: exactly due_date and total_amount change", async () => {
    const [v1, v2] = await Promise.all([extract("invoice-001.pdf", "invoice"), extract("invoice-001.v2.pdf", "invoice")]);
    console.table(v2.map((v) => ({ field: v.field, value: v.value, anchor: v.anchor, gap: v.gapReason })));
    expect(v1.every((v) => v.gapReason === null)).toBe(true);
    const specs = catalog.invoice!;
    const changed = v2
      .filter((n) => {
        const p = v1.find((x) => x.field === n.field)!;
        const d = decideCarryOver(fieldTypeOf(specs, n.field), n, {
          id: p.field,
          normalizedValue: p.normalizedValue,
          anchor: p.anchor,
          review: { id: "r", action: "approve", correctedValue: null, note: null },
        });
        return d.carryReview === null;
      })
      .map((v) => v.field);
    expect(changed.sort()).toEqual(["due_date", "total_amount"]);
  }, 120_000);

  it("market report: missing median income is a gap with a reason", async () => {
    const values = await extract("market-report-excerpt-001.pdf", "market_report");
    console.table(values.map((v) => ({ field: v.field, value: v.value, gap: v.gapReason })));
    const income = values.find((v) => v.field === "median_household_income")!;
    expect(income.value).toBeNull();
    expect(income.gapReason).toBeTruthy();
    expect(values.find((v) => v.field === "vacancy_rate")!.normalizedValue).toBe("4.2");
  }, 120_000);

  it("flags a lab report uploaded as an invoice, but not a real invoice", async () => {
    const [lab, invoice] = await Promise.all([
      run(new URL("documents/lab-report-001.pdf", fixtures), "invoice"),
      run(new URL("documents/invoice-001.pdf", fixtures), "invoice"),
    ]);
    console.log(lab.typeCheck, invoice.typeCheck);
    expect(lab.typeCheck?.matches).toBe(false);
    expect(invoice.typeCheck?.matches).toBe(true);
  }, 120_000);

  it("lease: term in months is extracted from 'twenty-four (24)'", async () => {
    const values = await extract("lease-excerpt-001.pdf", "lease");
    console.table(values.map((v) => ({ field: v.field, value: v.value, norm: v.normalizedValue, gap: v.gapReason })));
    expect(values.find((v) => v.field === "term_months")!.normalizedValue).toBe("24");
    expect(values.find((v) => v.field === "lease_start")!.normalizedValue).toBe("2025-03-01");
  }, 120_000);
});
