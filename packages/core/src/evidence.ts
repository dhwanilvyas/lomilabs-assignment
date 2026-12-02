import type { FieldType } from "./fields";
import { foldWithMap, normalizeText, normalizeValue } from "./normalize";

export interface Span {
  start: number;
  end: number;
}

/**
 * Finds `needle` in `haystack`, character-exact except that whitespace runs
 * (spaces, line breaks) compare equal and typographic quotes/dashes fold to
 * ASCII. Returns offsets into the ORIGINAL haystack, or null.
 *
 * Why not strict indexOf: the PDF parser decides where line breaks go, so an
 * honest quote that spans a line break ("twenty-four (24) months") would fail
 * a byte-exact check. Every non-whitespace character must still match.
 */
export function locate(haystack: string, needle: string, from = 0): Span | null {
  if (!needle.trim()) return null;
  const exact = haystack.indexOf(needle, from);
  if (exact >= 0) return { start: exact, end: exact + needle.length };

  const h = foldWithMap(haystack);
  const n = foldWithMap(needle).text;
  if (!n) return null;
  let fromFolded = 0;
  while (fromFolded < h.map.length - 1 && h.map[fromFolded]! < from) fromFolded++;
  const idx = h.text.indexOf(n, fromFolded);
  if (idx < 0) return null;
  const start = h.map[idx]!;
  const end = h.map[idx + n.length - 1]! + 1;
  return { start, end };
}

/** What the LLM returned for one field (already schema-validated). */
export interface RawFieldResult {
  field: string;
  found: boolean;
  value: string | null;
  evidence: string | null;
  reason: string | null;
}

export interface ValidatedField {
  field: string;
  /** Verbatim value as it appears in the document text (sliced from parsedText), null for gaps. */
  value: string | null;
  normalizedValue: string | null;
  evidence: string | null;
  evidenceStart: number | null;
  evidenceEnd: number | null;
  valueStart: number | null;
  valueEnd: number | null;
  /** Comparison anchor for carry-over: the normalized line(s) of text containing the value. */
  anchor: string | null;
  gapReason: string | null;
  /** What the LLM claimed when we rejected it — kept for debugging, never shown as a value. */
  rejectedValue: string | null;
  rejectedEvidence: string | null;
}

function gap(field: string, reason: string, raw?: RawFieldResult): ValidatedField {
  return {
    field,
    value: null,
    normalizedValue: null,
    evidence: null,
    evidenceStart: null,
    evidenceEnd: null,
    valueStart: null,
    valueEnd: null,
    anchor: null,
    gapReason: reason,
    rejectedValue: raw?.value ?? null,
    rejectedEvidence: raw?.evidence ?? null,
  };
}

/**
 * Candidate tokens of each type inside a longer value. Money needs a currency
 * marker and percent a % sign, so a bare number ("Net 60") never becomes an
 * amount; dates are left strict.
 */
const TYPED_TOKENS: Partial<Record<FieldType, RegExp>> = {
  number: /-?\d(?:[\d,]*\d)?(?:\.\d+)?/g,
  percent: /-?\d(?:[\d,]*\d)?(?:\.\d+)?\s*%/g,
  money: /(?:[$€£¥₹]\s*-?\d(?:[\d,]*\d)?(?:\.\d+)?|-?\d(?:[\d,]*\d)?(?:\.\d+)?\s*(?:USD|EUR|GBP|INR|CAD|AUD)\b)/g,
};

/**
 * A typed value the model returned with surrounding words ("twenty-four (24)",
 * "$2,350.00 per month") is narrowed to the single token of that type inside
 * it. Still verbatim: the token is a slice of the same document text. If the
 * value holds no such token, or several different ones, nothing is guessed.
 */
export function narrowToTypedToken(type: FieldType, value: string): { start: number; text: string; normalized: string } | null {
  const re = TYPED_TOKENS[type];
  if (!re) return null;
  const hits = [...value.matchAll(re)]
    .map((m) => ({ start: m.index!, text: m[0], normalized: normalizeValue(type, m[0]) }))
    .filter((h): h is { start: number; text: string; normalized: string } => h.normalized !== null);
  if (hits.length === 0 || new Set(hits.map((h) => h.normalized)).size !== 1) return null;
  return hits[0]!;
}

/** Normalized text of the full line(s) covering [start, end). */
export function lineAnchor(text: string, start: number, end: number): string {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  let lineEnd = text.indexOf("\n", Math.max(start, end - 1));
  if (lineEnd < 0) lineEnd = text.length;
  return normalizeText(text.slice(lineStart, lineEnd));
}

/**
 * The hallucination defense. A value survives only if:
 *  1. the LLM says it found it and gave a value + evidence quote,
 *  2. the quote appears in this version's parsed text (see `locate`),
 *  3. the value appears inside that quote, and
 *  4. the value parses as the field's type (for typed fields).
 * Anything else becomes a gap with a reason. The stored value is sliced from
 * the document text, never taken from the LLM's string.
 */
export function validateField(parsedText: string, type: FieldType, raw: RawFieldResult): ValidatedField {
  const field = raw.field;
  if (!raw.found || raw.value === null || !raw.value.trim()) {
    return gap(field, raw.reason?.trim() || "Not found in the document.", raw.found ? raw : undefined);
  }
  if (raw.evidence === null || !raw.evidence.trim()) {
    return gap(field, "The model returned a value without an evidence quote.", raw);
  }
  const ev = locate(parsedText, raw.evidence);
  if (!ev) {
    return gap(field, "The evidence quote does not appear verbatim in the document text.", raw);
  }
  const val = locate(parsedText.slice(0, ev.end), raw.value, ev.start);
  if (!val) {
    return gap(field, "The value does not appear inside its evidence quote.", raw);
  }
  let value = parsedText.slice(val.start, val.end);
  let normalizedValue = normalizeValue(type, value);
  if (normalizedValue === null) {
    // e.g. "twenty-four (24)" for a number: keep the one typed token inside it
    const narrowed = narrowToTypedToken(type, value);
    if (!narrowed) return gap(field, `"${normalizeText(value)}" can't be read as a ${type}.`, raw);
    val.start += narrowed.start;
    val.end = val.start + narrowed.text.length;
    value = narrowed.text;
    normalizedValue = narrowed.normalized;
  }
  return {
    field,
    value,
    normalizedValue,
    evidence: parsedText.slice(ev.start, ev.end),
    evidenceStart: ev.start,
    evidenceEnd: ev.end,
    valueStart: val.start,
    valueEnd: val.end,
    anchor: lineAnchor(parsedText, val.start, val.end),
    gapReason: null,
    rejectedValue: null,
    rejectedEvidence: null,
  };
}
