import { describe, expect, it } from "vitest";
import { normalizeValue, parseDate, sameValue } from "../src/normalize";

describe("normalizeValue", () => {
  it.each([
    ["money", "$5,230.29", "5230.29"],
    ["money", "$1,985", "1985.00"],
    ["money", "USD 2,350.00", "2350.00"],
    ["percent", "4.2%", "4.2"],
    ["percent", "3.80 %", "3.8"],
    ["number", "24", "24"],
    ["date", "2025-09-14", "2025-09-14"],
    ["date", "March 1, 2025", "2025-03-01"],
    ["date", "1 Sept 2025", "2025-09-01"],
    ["date", "09/14/2025", "2025-09-14"],
    ["string", "  Dana   Okafor ", "dana okafor"],
  ] as const)("%s %j -> %j", (type, raw, expected) => {
    expect(normalizeValue(type, raw)).toBe(expected);
  });

  it("returns null for unparseable typed values", () => {
    expect(normalizeValue("money", "n/a")).toBeNull();
    expect(normalizeValue("money", "Net 60")).toBeNull();
    expect(normalizeValue("percent", "Q3 2025")).toBeNull();
    expect(normalizeValue("number", "twenty-four (24)")).toBeNull();
    expect(normalizeValue("number", "24 months")).toBe("24");
    expect(normalizeValue("money", "($1,200.00)")).toBe("-1200.00");
    expect(normalizeValue("date", "2025-02-30")).toBeNull();
    expect(normalizeValue("date", "soon")).toBeNull();
  });

  it("is idempotent", () => {
    for (const [t, v] of [["money", "$5,230.29"], ["date", "March 1, 2025"], ["percent", "4.2%"]] as const) {
      const once = normalizeValue(t, v)!;
      expect(normalizeValue(t, once)).toBe(once);
    }
  });
});

describe("parseDate", () => {
  it("rejects garbage", () => expect(parseDate("Q3 2025")).toBeNull());
});

describe("sameValue", () => {
  it("compares by type", () => {
    expect(sameValue("money", "$5,230.29", "5230.29")).toBe(true);
    expect(sameValue("date", "March 1, 2025", "2025-03-01")).toBe(true);
    expect(sameValue("money", "$5,230.29", "$6,126.45")).toBe(false);
  });
});

import { guessFieldType } from "../src/normalize";

describe("guessFieldType", () => {
  it.each([
    ["$486.45", "money"],
    ["USD 2,350.00", "money"],
    ["8.625%", "percent"],
    ["2025-11-13", "date"],
    ["March 1, 2025", "date"],
    ["24", "number"],
    ["Net 60", "string"],
    ["INV-2025-0847", "string"],
  ] as const)("%j -> %s", (raw, type) => expect(guessFieldType(raw)).toBe(type));
});
