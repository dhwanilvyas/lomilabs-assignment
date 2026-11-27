/** One end of a DOM selection, resolved to a text run (`s` = its start offset in parsed text). */
export interface SelectionPoint {
  s: number;
  offset: number;
}

/** Orders two selection ends into a [start, end) range of parsed-text offsets. */
export function selectionToOffsets(a: SelectionPoint, b: SelectionPoint): { start: number; end: number } {
  const x = a.s + a.offset;
  const y = b.s + b.offset;
  return { start: Math.min(x, y), end: Math.max(x, y) };
}

function runOf(el: Element | null): HTMLElement | null {
  return (el?.closest("[data-s]") as HTMLElement | null) ?? null;
}

function runStart(el: HTMLElement): number {
  return Number(el.dataset.s);
}

function runLength(el: HTMLElement): number {
  return el.textContent?.length ?? 0;
}

/**
 * Resolves a DOM (node, offset) selection end inside the text layer to a
 * point on a text run. Handles text nodes (the common case) and element
 * boundaries (selection ending between runs or on the layer itself).
 */
export function resolvePoint(node: Node, offset: number, root: Element): SelectionPoint | null {
  if (node.nodeType === Node.TEXT_NODE) {
    const run = runOf(node.parentElement);
    if (!run || !root.contains(run)) return null;
    return { s: runStart(run), offset: Math.min(offset, runLength(run)) };
  }
  const el = node as Element;
  const own = el.matches?.("[data-s]") ? (el as HTMLElement) : null;
  if (own) return { s: runStart(own), offset: offset === 0 ? 0 : runLength(own) };
  // boundary between children: prefer the run starting at `offset`, else the end of the previous run
  const after = el.childNodes[offset] as Element | undefined;
  const afterRun = after && (after.nodeType === Node.ELEMENT_NODE ? ((after.matches("[data-s]") ? after : after.querySelector("[data-s]")) as HTMLElement | null) : null);
  if (afterRun && root.contains(afterRun)) return { s: runStart(afterRun), offset: 0 };
  const before = el.childNodes[offset - 1] as Element | undefined;
  if (before && before.nodeType === Node.ELEMENT_NODE) {
    const runs = before.matches("[data-s]") ? [before] : Array.from(before.querySelectorAll("[data-s]"));
    const last = runs[runs.length - 1] as HTMLElement | undefined;
    if (last && root.contains(last)) return { s: runStart(last), offset: runLength(last) };
  }
  return null;
}

/** The current window selection as parsed-text offsets, if it lies inside `root`. */
export function offsetsFromSelection(sel: Selection | null, root: Element): { start: number; end: number; text: string } | null {
  if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !sel.anchorNode || !sel.focusNode) return null;
  if (!root.contains(sel.anchorNode) || !root.contains(sel.focusNode)) return null;
  const a = resolvePoint(sel.anchorNode, sel.anchorOffset, root);
  const b = resolvePoint(sel.focusNode, sel.focusOffset, root);
  if (!a || !b) return null;
  const range = selectionToOffsets(a, b);
  if (range.end <= range.start) return null;
  const text = sel.toString();
  if (!text.trim()) return null;
  return { ...range, text };
}
