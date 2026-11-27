import { describe, expect, it } from "vitest";
import { rectsForRange, type TextLayout } from "../src/layout";

const layout: TextLayout = {
  pages: [
    {
      width: 612,
      height: 792,
      items: [
        { s: 0, e: 10, x: 50, y: 100, w: 60, h: 10 }, // "Due Date: "
        { s: 10, e: 20, x: 110, y: 100, w: 60, h: 10 }, // "2025-10-14"
        { s: 21, e: 30, x: 50, y: 112, w: 54, h: 10 }, // next line
      ],
    },
  ],
};

describe("rectsForRange", () => {
  it("covers a partial run by character ratio", () => {
    expect(rectsForRange(layout, 12, 16)).toEqual([{ page: 0, x: 122, y: 100, w: 24, h: 10 }]);
  });

  it("merges adjacent runs on the same line and splits across lines", () => {
    const rects = rectsForRange(layout, 0, 25);
    expect(rects).toHaveLength(2);
    expect(rects[0]).toMatchObject({ x: 50, w: 120, y: 100 });
    expect(rects[1]).toMatchObject({ x: 50, y: 112, w: 24 });
  });

  it("returns nothing for an empty range", () => expect(rectsForRange(layout, 5, 5)).toEqual([]));
});
