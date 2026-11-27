import type { LayoutItem, LayoutPage, TextLayout } from "@lomi/core";
import type * as PdfJsModule from "pdfjs-dist/legacy/build/pdf.mjs";

export interface ParsedPdf {
  /** Plain text the LLM sees and evidence offsets index into. */
  text: string;
  /** Geometry of every text run, keyed by offsets into `text`. */
  layout: TextLayout;
  pageCount: number;
}

export class PdfParseError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PdfParseError";
  }
}

type PdfJs = typeof PdfJsModule;
let pdfjsPromise: Promise<PdfJs> | undefined;
function loadPdfJs(): Promise<PdfJs> {
  // pdfjs-dist is ESM-only. In the CJS build this becomes require(), which
  // Node >= 22.12 supports for ESM without top-level await.
  pdfjsPromise ??= import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjsPromise;
}

interface RawItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
}

/**
 * Extracts text + per-run geometry with pdf.js. Runs are joined in content
 * order: a new line when pdf.js marks end-of-line or the baseline moves, a
 * single space when there's a horizontal gap. Pages are separated by a blank
 * line. Deterministic for a given PDF, which carry-over relies on.
 */
export async function parsePdf(data: Uint8Array): Promise<ParsedPdf> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({
      // pdf.js takes ownership of the buffer; copy so callers can keep theirs.
      data: new Uint8Array(data),
      useSystemFonts: false,
      disableFontFace: true,
      verbosity: 0,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    await task.destroy();
    throw new PdfParseError(`Could not open PDF: ${(err as Error).message}`, { cause: err });
  }

  let text = "";
  const pages: LayoutPage[] = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: LayoutItem[] = [];
      if (p > 1) text += "\n\n";

      let prev: { baseline: number; right: number; size: number; eol: boolean } | null = null;
      for (const raw of content.items as RawItem[]) {
        if (!("str" in raw)) continue;
        const tx = pdfjs.Util.transform(viewport.transform, raw.transform);
        const size = Math.hypot(tx[2]!, tx[3]!) || raw.height || 10;
        const x = tx[4]!;
        const baseline = tx[5]!;
        const width = raw.width;

        if (raw.str.length > 0) {
          if (prev) {
            const newLine = prev.eol || Math.abs(baseline - prev.baseline) > size * 0.5;
            if (newLine) {
              text += "\n";
            } else if (x - prev.right > size * 0.15 && !text.endsWith(" ") && !raw.str.startsWith(" ")) {
              text += " ";
            }
          }
          const s = text.length;
          text += raw.str;
          items.push({ s, e: text.length, x, y: baseline - size, w: width, h: size * 1.15 });
          prev = { baseline, right: x + width, size, eol: raw.hasEOL };
        } else if (raw.hasEOL && prev) {
          prev.eol = true;
        }
      }
      pages.push({ width: viewport.width, height: viewport.height, items });
      page.cleanup();
    }
  } catch (err) {
    throw new PdfParseError(`Could not read PDF text: ${(err as Error).message}`, { cause: err });
  } finally {
    await task.destroy();
  }

  if (!text.trim()) {
    throw new PdfParseError("The PDF has no extractable text (scanned documents need OCR, which isn't supported).");
  }
  return { text, layout: { pages }, pageCount: pages.length };
}
