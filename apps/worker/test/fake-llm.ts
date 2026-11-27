import type { ExtractionPrompt, LlmClient } from "@lomi/extraction";

/** Field → regex over the document text; group 1 is the value, the whole match is the evidence. */
const PATTERNS: Record<string, RegExp> = {
  invoice_number: /Invoice Number: (\S+)/,
  issue_date: /Issue Date: (\S+)/,
  due_date: /Due Date: (\S+)/,
  vendor_name: /^(MERIDIAN OFFICE SUPPLIES LLC)$/m,
  total_amount: /Total Due:\s+(\S+)/,
  payment_terms: /Payment Terms: (.+)/,
};

/**
 * Deterministic stand-in for the LLM: answers from the document text with
 * regexes, like a perfectly behaved model. Tests override `respond` to
 * simulate hallucinations, outages, slow calls and malformed output.
 */
export class FakeLlm implements LlmClient {
  readonly model = "fake-llm";
  calls = 0;
  respond: (prompt: ExtractionPrompt, text: string) => Promise<string> | string = (_p, text) => FakeLlm.answer(text);

  async complete(prompt: ExtractionPrompt): Promise<string> {
    this.calls++;
    const text = prompt.user.split("<<<DOCUMENT\n")[1]!.split("\nDOCUMENT>>>")[0]!;
    return this.respond(prompt, text);
  }

  static answer(text: string, overrides: Record<string, Partial<{ found: boolean; value: string | null; evidence: string | null; reason: string | null }>> = {}): string {
    const fields = Object.entries(PATTERNS).map(([field, re]) => {
      const m = text.match(re);
      const base = m
        ? { field, found: true, value: m[1]!, evidence: m[0], reason: null }
        : { field, found: false, value: null, evidence: null, reason: "Not present." };
      return { ...base, ...overrides[field] };
    });
    return JSON.stringify({ fields });
  }
}
