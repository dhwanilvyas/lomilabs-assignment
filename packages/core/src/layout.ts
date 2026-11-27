/**
 * Geometry of the parsed text, captured at parse time so the UI can highlight
 * an evidence span (character offsets into parsedText) on the rendered PDF
 * without re-deriving text from the PDF in the browser.
 *
 * Coordinates are PDF points with a TOP-LEFT origin (already flipped from
 * PDF's bottom-left), so the UI only multiplies by its render scale.
 */
export interface LayoutItem {
  /** [s, e) offsets of this text run within parsedText */
  s: number;
  e: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LayoutPage {
  width: number;
  height: number;
  items: LayoutItem[];
}

export interface TextLayout {
  pages: LayoutPage[];
}

export interface HighlightRect {
  /** 0-based page index */
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Rectangles covering parsedText[start, end). Partial overlap with a run is
 * approximated by character ratio — exact for monospace text, close enough
 * for proportional fonts. Adjacent rects on the same line are merged.
 */
export function rectsForRange(layout: TextLayout, start: number, end: number): HighlightRect[] {
  const rects: HighlightRect[] = [];
  if (end <= start) return rects;
  layout.pages.forEach((page, pageIndex) => {
    for (const it of page.items) {
      const len = it.e - it.s;
      if (len <= 0 || it.e <= start || it.s >= end) continue;
      const from = Math.max(start, it.s) - it.s;
      const to = Math.min(end, it.e) - it.s;
      const cw = it.w / len;
      const rect = { page: pageIndex, x: it.x + from * cw, y: it.y, w: (to - from) * cw, h: it.h };
      const last = rects[rects.length - 1];
      if (
        last &&
        last.page === rect.page &&
        Math.abs(last.y - rect.y) < 0.5 &&
        Math.abs(last.h - rect.h) < 0.5 &&
        rect.x - (last.x + last.w) < cw * 1.5 &&
        rect.x >= last.x
      ) {
        last.w = rect.x + rect.w - last.x;
      } else {
        rects.push(rect);
      }
    }
  });
  return rects;
}
