import { useMemo } from "react";

export interface TextRun {
  s: number;
  e: number;
  x: number;
  y: number;
  w: number;
  h: number;
  t: string;
}

const FONT = "ui-monospace, SFMono-Regular, Menlo, monospace";
let ctx: CanvasRenderingContext2D | null | undefined;
function measure(text: string, fontSize: number): number {
  if (ctx === undefined) ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return text.length * fontSize * 0.6;
  ctx.font = `${fontSize}px ${FONT}`;
  return ctx.measureText(text).width;
}

/**
 * Invisible, selectable copy of the page's text, laid exactly over the
 * rendered PDF. Each run carries its parsed-text offset (data-s), so a
 * native browser selection maps straight back to offsets in the text the
 * LLM saw — no re-searching for the selected string.
 */
export function TextSelectionLayer({ items, scale }: { items: TextRun[]; scale: number }) {
  const runs = useMemo(
    () =>
      items
        .filter((it) => it.t.length > 0)
        .map((it) => {
          const height = it.h * scale;
          const fontSize = height * 0.87;
          const natural = measure(it.t, fontSize);
          const sx = natural > 0 ? (it.w * scale) / natural : 1;
          return { it, height, fontSize, sx };
        }),
    [items, scale],
  );
  return (
    <div className="absolute inset-0 z-10 cursor-text select-text selection:bg-primary/30 selection:text-transparent" data-text-layer>
      {runs.map(({ it, height, fontSize, sx }) => (
        <span
          key={it.s}
          data-s={it.s}
          className="absolute origin-left whitespace-pre text-transparent"
          style={{
            left: it.x * scale,
            top: it.y * scale,
            height,
            lineHeight: `${height}px`,
            fontSize,
            fontFamily: FONT,
            transform: `scaleX(${sx})`,
          }}
        >
          {it.t}
        </span>
      ))}
    </div>
  );
}
