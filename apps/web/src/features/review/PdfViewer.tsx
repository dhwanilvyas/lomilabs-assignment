import type { ExtractedValueDto, HighlightRect, VersionDetailDto } from "@lomi/core";
import { TextSelect, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { AddFieldPopover, POPOVER_WIDTH } from "./AddFieldPopover";
import { useSelection } from "./selection";
import { offsetsFromSelection } from "./selectionOffsets";
import { statusTone } from "./status";
import { TextSelectionLayer } from "./TextSelectionLayer";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();

const PAD = 2; // px around each highlight
const MAX_WIDTH = 920;

interface Props {
  url: string;
  values: ExtractedValueDto[];
  /** page sizes (PDF points) and text runs, from the extraction's layout (empty until extracted) */
  pages: VersionDetailDto["pages"];
  /** needed to add fields; omit to disable "Add field" */
  documentId?: string;
  /** current + extracted version: reviewers may define new fields from the text */
  canAddFields?: boolean;
  /** human label of the document type, e.g. "Invoice" */
  typeLabel?: string;
}

interface PendingSelection {
  start: number;
  end: number;
  text: string;
  position: { top: number; left: number };
}

/**
 * Renders the version's PDF and overlays a highlight on every extracted
 * value. Geometry comes from the API (computed from the same text the LLM
 * saw), so highlights line up with the evidence exactly rather than relying
 * on re-searching text in the browser.
 */
export function PdfViewer({ url, values, pages, documentId, canAddFields = false, typeLabel = "document" }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [numPages, setNumPages] = useState(0);
  const { selectedId, source, nonce, select } = useSelection();
  const addEnabled = canAddFields && !!documentId && pages.some((p) => p.items?.length);
  const [adding, setAdding] = useState(false);
  const [pending, setPending] = useState<PendingSelection | null>(null);
  const addMode = adding && addEnabled;

  const stopAdding = useCallback(() => {
    setAdding(false);
    setPending(null);
    window.getSelection()?.removeAllRanges();
  }, []);

  // Esc: first closes the popover, then leaves add-field mode
  useEffect(() => {
    if (!addMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (pending) {
        setPending(null);
        window.getSelection()?.removeAllRanges();
      } else stopAdding();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [addMode, pending, stopAdding]);

  const onMouseUp = () => {
    if (!addMode || !content.current) return;
    const sel = window.getSelection();
    const root = content.current;
    const layerHit = sel?.anchorNode && (sel.anchorNode.parentElement ?? (sel.anchorNode as Element))?.closest?.("[data-text-layer]");
    const range = layerHit ? offsetsFromSelection(sel, root) : null;
    if (!range || !sel) return;
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    const box = root.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left - box.left, box.width - POPOVER_WIDTH - 8));
    setPending({ ...range, position: { top: rect.bottom - box.top + 8, left } });
  };

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.min(MAX_WIDTH, Math.floor(entry!.contentRect.width) - 48)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Scroll to the highlight when the selection came from the field panel.
  useEffect(() => {
    if (!selectedId || source !== "panel") return;
    const el = scroller.current?.querySelector<HTMLElement>(`[data-hl="${selectedId}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [selectedId, source, nonce]);

  const byPage = useMemo(() => {
    const map = new Map<number, { value: ExtractedValueDto; rect: HighlightRect; kind: "value" | "evidence"; anchor: boolean }[]>();
    const anchored = new Set<string>();
    const add = (value: ExtractedValueDto, rect: HighlightRect, kind: "value" | "evidence") => {
      // the first value rect of each field is the scroll target for that field
      const anchor = kind === "value" && !anchored.has(value.id);
      if (anchor) anchored.add(value.id);
      const list = map.get(rect.page) ?? [];
      list.push({ value, rect, kind, anchor });
      map.set(rect.page, list);
    };
    for (const v of values) {
      if (v.id === selectedId) v.evidenceRects.forEach((r) => add(v, r, "evidence"));
      v.valueRects.forEach((r) => add(v, r, "value"));
    }
    return map;
  }, [values, selectedId]);

  return (
    <div ref={scroller} className="h-full overflow-auto bg-muted/40" onClick={() => !addMode && select(null, "pdf")}>
      {addEnabled && (
        <div className="pointer-events-none sticky top-3 z-20 flex h-0 items-start justify-end gap-2 pr-4">
          {addMode && (
            <span className="pointer-events-auto rounded-full border bg-background/95 px-3 py-1.5 text-xs text-muted-foreground shadow-sm">
              Select text in the document to define a new field · <kbd className="font-mono">Esc</kbd> to cancel
            </span>
          )}
          <Button
            size="sm"
            variant={addMode ? "default" : "outline"}
            className="pointer-events-auto shadow-sm"
            aria-pressed={addMode}
            onClick={(e) => {
              e.stopPropagation();
              if (addMode) stopAdding();
              else {
                setAdding(true);
                select(null, "pdf");
              }
            }}
          >
            {addMode ? <X /> : <TextSelect />} {addMode ? "Done" : "Add field"}
          </Button>
        </div>
      )}
      <div ref={content} className="relative" onMouseUp={onMouseUp}>
      <Document
        file={url}
        onLoadSuccess={(doc) => setNumPages(doc.numPages)}
        loading={<PageSkeleton width={width} />}
        error={<p className="p-8 text-center text-sm text-destructive">Couldn't load the PDF.</p>}
        className="flex flex-col items-center gap-6 py-6"
      >
        {width > 0 &&
          Array.from({ length: numPages }, (_, i) => {
            const size = pages[i];
            const scale = size ? width / size.width : 1;
            const marks = byPage.get(i) ?? [];
            return (
              <div key={i} className="relative overflow-hidden rounded-md bg-white shadow-md ring-1 ring-black/5">
                <Page pageNumber={i + 1} width={width} renderTextLayer={false} renderAnnotationLayer={false} loading={<PageSkeleton width={width} />} />
                {size && (
                  <div className={cn("absolute inset-0", addMode && "pointer-events-none opacity-50")}>
                    {marks.map(({ value, rect, kind, anchor }, j) => (
                        <Highlight
                          key={`${value.id}-${kind}-${j}`}
                          value={value}
                          rect={rect}
                          scale={scale}
                          kind={kind}
                          selected={value.id === selectedId}
                          anchor={anchor}
                          onSelect={() => select(value.id, "pdf")}
                        />
                    ))}
                  </div>
                )}
                {size && addMode && <TextSelectionLayer items={size.items ?? []} scale={scale} />}
              </div>
            );
          })}
      </Document>
      {addMode && pending && documentId && (
        <AddFieldPopover
          documentId={documentId}
          typeLabel={typeLabel}
          selection={pending}
          position={pending.position}
          onClose={() => {
            setPending(null);
            window.getSelection()?.removeAllRanges();
          }}
          onAdded={stopAdding}
        />
      )}
      </div>
    </div>
  );
}

function Highlight({
  value,
  rect,
  scale,
  kind,
  selected,
  anchor,
  onSelect,
}: {
  value: ExtractedValueDto;
  rect: HighlightRect;
  scale: number;
  kind: "value" | "evidence";
  selected: boolean;
  anchor: boolean;
  onSelect: () => void;
}) {
  const tone = statusTone(value);
  const style = {
    left: rect.x * scale - PAD,
    top: rect.y * scale - PAD,
    width: rect.w * scale + PAD * 2,
    height: rect.h * scale + PAD * 2,
    "--hl": `var(${tone.cssVar})`,
  } as React.CSSProperties;

  if (kind === "evidence") {
    // the surrounding quote of the selected value: a quiet outline
    return <div className="pointer-events-none absolute rounded-[3px] bg-[color-mix(in_oklch,var(--hl)_8%,transparent)]" style={style} />;
  }
  return (
    <button
      type="button"
      data-hl={anchor ? value.id : undefined}
      aria-label={`${value.label}: ${value.value}`}
      title={`${value.label} · ${tone.label}`}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      className={cn(
        "absolute cursor-pointer rounded-[3px] border-b-2 transition-[background-color,box-shadow] duration-150",
        "border-[var(--hl)] bg-[color-mix(in_oklch,var(--hl)_22%,transparent)] hover:bg-[color-mix(in_oklch,var(--hl)_36%,transparent)]",
        selected && "animate-highlight-pulse bg-[color-mix(in_oklch,var(--hl)_38%,transparent)] ring-2 ring-[var(--hl)] ring-offset-1",
      )}
      style={style}
    />
  );
}

function PageSkeleton({ width }: { width: number }) {
  const w = width || 600;
  return <Skeleton className="rounded-md" style={{ width: w, height: w * 1.294 }} />;
}
