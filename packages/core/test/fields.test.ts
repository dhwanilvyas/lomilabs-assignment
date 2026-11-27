import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { documentTypeCatalogSchema, fieldLabel, parseFieldSpecs } from "../src/fields";

describe("field specs", () => {
  it("accepts the fixture catalog", () => {
    const json = JSON.parse(readFileSync(new URL("../../../fixtures/expected-fields.json", import.meta.url), "utf8"));
    const catalog = documentTypeCatalogSchema.parse(json);
    expect(Object.keys(catalog)).toEqual(["invoice", "lease", "market_report"]);
  });

  it("rejects unknown field types and duplicates", () => {
    expect(() => parseFieldSpecs([{ field: "a", type: "colour" }])).toThrow();
    expect(() => parseFieldSpecs([{ field: "a", type: "string" }, { field: "a", type: "date" }])).toThrow();
  });

  it("labels fields", () => expect(fieldLabel("total_amount")).toBe("Total amount"));
});

import { fieldNameFromLabel, mergeFieldSpecs } from "../src/fields";

describe("fieldNameFromLabel", () => {
  it.each([
    ["Payment terms", "payment_terms"],
    ["  Net-30 Terms! ", "net_30_terms"],
    ["Café owner", "cafe_owner"],
    ["2nd address", "f_2nd_address"],
    ["!!!", ""],
  ])("%j -> %j", (label, name) => expect(fieldNameFromLabel(label)).toBe(name));
});

describe("mergeFieldSpecs", () => {
  it("appends document-only fields without shadowing type fields", () => {
    const merged = mergeFieldSpecs(
      [{ field: "total", type: "money" }],
      [
        { field: "total", type: "string" },
        { field: "terms", type: "string" },
      ],
    );
    expect(merged).toEqual([
      { field: "total", type: "money" },
      { field: "terms", type: "string" },
    ]);
  });
});
