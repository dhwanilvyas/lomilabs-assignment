import type { FieldType } from "./fields";

/**
 * Character folds that are 1:1 (one char in, one char out), so offsets
 * computed on folded text map straight back to the original text.
 */
const FOLDS: Record<string, string> = {
  "‘": "'", "’": "'", "‚": "'", "′": "'",
  "“": '"', "”": '"', "„": '"', "″": '"',
  "‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "-", "−": "-",
  " ": " ", " ": " ", " ": " ", "\t": " ", "\r": " ", "\n": " ", "\f": " ", "\v": " ",
};

function foldChar(ch: string): string {
  return FOLDS[ch] ?? ch;
}

export interface FoldedText {
  /** Folded text with whitespace runs collapsed to a single space. */
  text: string;
  /** map[i] = index in the original string of folded char i. map has text.length + 1 entries. */
  map: number[];
}

/**
 * Folds typographic quotes/dashes and collapses whitespace while keeping a
 * position map back to the original. Used for "verbatim modulo whitespace"
 * evidence matching: PDF text extraction decides line breaks and spacing, the
 * characters themselves must still match exactly (case-sensitive).
 */
export function foldWithMap(original: string): FoldedText {
  let text = "";
  const map: number[] = [];
  let prevSpace = true; // trims leading whitespace
  for (let i = 0; i < original.length; i++) {
    const ch = foldChar(original[i]!);
    if (ch === " ") {
      if (prevSpace) continue;
      prevSpace = true;
    } else {
      prevSpace = false;
    }
    text += ch;
    map.push(i);
  }
  if (text.endsWith(" ")) {
    text = text.slice(0, -1);
    map.pop();
  }
  map.push(original.length);
  return { text, map };
}

/** Comparison form of free text: NFKC, folded, whitespace collapsed, trimmed. */
export function normalizeText(s: string): string {
  return foldWithMap(s.normalize("NFKC")).text;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const pad = (n: number) => String(n).padStart(2, "0");

function isoDate(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

export function parseDate(raw: string): string | null {
  const s = normalizeText(raw).replace(/,/g, " ").replace(/\s+/g, " ").trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return isoDate(+m[1]!, +m[2]!, +m[3]!);
  // US style MM/DD/YYYY
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return isoDate(+m[3]!, +m[1]!, +m[2]!);
  // March 1 2025
  m = s.match(/^([A-Za-z]+)\.? (\d{1,2})(?:st|nd|rd|th)? (\d{4})$/);
  if (m) {
    const mon = MONTHS[m[1]!.slice(0, 4).toLowerCase()] ?? MONTHS[m[1]!.slice(0, 3).toLowerCase()];
    return mon ? isoDate(+m[3]!, mon, +m[2]!) : null;
  }
  // 1 March 2025
  m = s.match(/^(\d{1,2})(?:st|nd|rd|th)? ([A-Za-z]+)\.? (\d{4})$/);
  if (m) {
    const mon = MONTHS[m[2]!.slice(0, 4).toLowerCase()] ?? MONTHS[m[2]!.slice(0, 3).toLowerCase()];
    return mon ? isoDate(+m[3]!, mon, +m[1]!) : null;
  }
  return null;
}

/** First decimal number in the string, ignoring thousands separators. */
export function parseNumber(raw: string): number | null {
  const s = normalizeText(raw);
  const m = s.match(/-?\d[\d,]*(?:\.\d+)?|-?\.\d+/);
  if (!m) return null;
  const n = Number(m[0].replace(/,/g, ""));
  if (!Number.isFinite(n)) return null;
  const negative = /^\(.*\)$/.test(s.trim()) && n > 0;
  return negative ? -n : n;
}

function trimNumber(n: number): string {
  return String(Number(n.toFixed(6)));
}

/**
 * Canonical, comparable representation of a value of the given type, or null
 * if the raw text can't be read as that type. Used for (a) showing a typed
 * value next to the verbatim one and (b) deciding whether two versions'
 * values (or a correction and a new extraction) are the same.
 */
export function normalizeValue(type: FieldType, raw: string): string | null {
  const text = normalizeText(raw);
  if (!text) return null;
  switch (type) {
    case "string":
      return text.toLowerCase();
    case "date":
      return parseDate(text);
    case "money": {
      // only currency markers and number formatting may surround the amount
      if (!/^\(?-?\s*(?:[$€£¥₹]|USD|EUR|GBP|INR|CAD|AUD)?\s*-?[\d.,]*\d[\d.,]*\s*(?:USD|EUR|GBP|INR|CAD|AUD)?\)?$/i.test(text)) return null;
      const n = parseNumber(text);
      return n === null ? null : n.toFixed(2);
    }
    case "percent": {
      if (!/^-?[\d.,]*\d[\d.,]*\s*(?:%|percent)?$/i.test(text)) return null;
      const n = parseNumber(text);
      return n === null ? null : trimNumber(n);
    }
    case "number": {
      // a number, optionally followed by a unit word ("24", "24 months")
      if (!/^-?[\d.,]*\d[\d.,]*(?:\s+[A-Za-z]+)?$/.test(text)) return null;
      const n = parseNumber(text);
      return n === null ? null : trimNumber(n);
    }
  }
}

export function sameValue(type: FieldType, a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  const na = normalizeValue(type, a);
  const nb = normalizeValue(type, b);
  if (na === null || nb === null) return normalizeText(a).toLowerCase() === normalizeText(b).toLowerCase();
  return na === nb;
}

/** Best-guess field type for a piece of document text (used to pre-fill "add field"). */
export function guessFieldType(raw: string): FieldType {
  const text = normalizeText(raw);
  if (/%\s*$/.test(text) && parseNumber(text) !== null) return "percent";
  if (/^[-(]?\s*(?:[$€£¥₹]|USD|EUR|GBP|INR)\s*[\d.,]+\)?$|^[\d.,]+\s*(?:USD|EUR|GBP|INR)$/i.test(text)) return "money";
  if (parseDate(text) !== null) return "date";
  if (/^-?[\d,]+(?:\.\d+)?$/.test(text)) return "number";
  return "string";
}
