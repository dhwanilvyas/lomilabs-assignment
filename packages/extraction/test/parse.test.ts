import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { rectsForRange } from "@lomi/core";
import { parsePdf, PdfParseError } from "../src/parse";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../../../fixtures/documents/${name}`, import.meta.url)));

describe("parsePdf", () => {
  it("extracts line-structured text with geometry", async () => {
    const { text, layout, pageCount } = await parsePdf(fixture("invoice-001.pdf"));
    expect(pageCount).toBe(1);
    expect(text).toContain("Invoice Number: INV-2025-0847");
    expect(text).toMatch(/Due Date: 2025-10-14\n/);
    expect(text).toMatch(/Total Due:\s+\$5,230\.29/);
    const items = layout.pages[0]!.items;
    expect(items.length).toBeGreaterThan(10);
    for (const it of items) expect(text.slice(it.s, it.e).length).toBe(it.e - it.s);
  });

  it("maps an evidence span to a rectangle on the page", async () => {
    const { text, layout } = await parsePdf(fixture("invoice-001.pdf"));
    const start = text.indexOf("2025-10-14");
    const [rect] = rectsForRange(layout, start, start + "2025-10-14".length);
    expect(rect).toBeDefined();
    const page = layout.pages[0]!;
    expect(rect!.x).toBeGreaterThan(0);
    expect(rect!.x + rect!.w).toBeLessThan(page.width);
    // "Due Date" is near the top of the page
    expect(rect!.y).toBeGreaterThan(0);
    expect(rect!.y).toBeLessThan(page.height / 2);
  });

  it("is deterministic", async () => {
    const a = await parsePdf(fixture("lease-excerpt-001.pdf"));
    const b = await parsePdf(fixture("lease-excerpt-001.pdf"));
    expect(a.text).toBe(b.text);
  });

  it("rejects non-PDF bytes as a parse error", async () => {
    await expect(parsePdf(new TextEncoder().encode("not a pdf"))).rejects.toBeInstanceOf(PdfParseError);
  });
});
