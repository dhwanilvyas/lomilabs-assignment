import OpenAI from "openai";
import { z } from "zod";
import { fieldLabel, type FieldSpec, type RawFieldResult } from "@lomi/core";

export interface ExtractionPrompt {
  system: string;
  user: string;
  /** JSON schema for structured output */
  schema: Record<string, unknown>;
}

/** Anything that turns a prompt into the model's raw JSON text. Swapped for a fake in tests. */
export interface LlmClient {
  readonly model: string;
  complete(prompt: ExtractionPrompt): Promise<string>;
}

export class LlmError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "LlmError";
  }
}

const TYPE_HINTS: Record<FieldSpec["type"], string> = {
  string: "text",
  date: "a date",
  money: "a monetary amount",
  number: "a number",
  percent: "a percentage",
};

const SYSTEM = `You extract field values from a business document for a human reviewer.

Rules:
- Use ONLY the document text. Never guess, infer, compute, or use outside knowledge.
- "value" must be copied exactly as it is written in the document (same characters, formatting, currency symbols), not reformatted.
- For date, money, number and percent fields, "value" is only that date, amount or number as written (e.g. "24" from "twenty-four (24) months", "$2,350.00" from "$2,350.00 per month"), still copied exactly.
- "evidence" must be an exact, contiguous quote copied character-for-character from the document that contains the value. Prefer the full line the value is on, including its label (e.g. "Total Due: $1,234.00"). Do not paraphrase, fix typos, or join text from different places.
- If the document does not state a field, set found=false, value=null, evidence=null, and give a short reason. A missing field is a correct answer; a guessed one is not.
- If several candidates exist, choose the one the field name most directly describes (e.g. the final total, not a subtotal) and mention the ambiguity in "reason".
- Return exactly one entry per requested field.
- Also judge whether the document really is the requested document type. Set document_check.matches_type=false only if it is clearly a different kind of document (e.g. a lab report uploaded as an invoice); give detected_type as a short lowercase name of what it actually is and a one-sentence reason. Field extraction rules above still apply either way.`;

export function buildExtractionPrompt(documentType: string, fields: readonly FieldSpec[], text: string): ExtractionPrompt {
  const fieldList = fields
    .map((f) => `- ${f.field} (${TYPE_HINTS[f.type]}): ${f.description ?? fieldLabel(f.field)}`)
    .join("\n");
  const user = `Document type: ${documentType}

Fields to extract:
${fieldList}

Document text (between the markers):
<<<DOCUMENT
${text}
DOCUMENT>>>`;

  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["document_check", "fields"],
    properties: {
      document_check: {
        type: "object",
        additionalProperties: false,
        required: ["matches_type", "detected_type", "reason"],
        properties: {
          matches_type: { type: "boolean" },
          detected_type: { type: "string" },
          reason: { type: "string" },
        },
      },
      fields: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["field", "found", "value", "evidence", "reason"],
          properties: {
            field: { type: "string", enum: fields.map((f) => f.field) },
            found: { type: "boolean" },
            value: { type: ["string", "null"] },
            evidence: { type: ["string", "null"] },
            reason: { type: ["string", "null"] },
          },
        },
      },
    },
  };
  return { system: SYSTEM, user, schema };
}

/** Human-readable form stored with each run for debugging. */
export function renderPrompt(prompt: ExtractionPrompt): string {
  return `[system]\n${prompt.system}\n\n[user]\n${prompt.user}`;
}

const responseSchema = z.object({
  // optional so a response without it (older prompt, fake client) still parses
  document_check: z.object({ matches_type: z.boolean(), detected_type: z.string(), reason: z.string() }).optional(),
  fields: z.array(
    z.object({
      field: z.string(),
      found: z.boolean(),
      value: z.string().nullable(),
      evidence: z.string().nullable(),
      reason: z.string().nullable(),
    }),
  ),
});

export interface TypeCheck {
  matches: boolean;
  detectedType: string | null;
  reason: string | null;
}

export interface ParsedExtraction {
  fields: RawFieldResult[];
  /** null when the model didn't return a verdict */
  typeCheck: TypeCheck | null;
}

/**
 * Parses the model's JSON into exactly one result per expected field. Missing
 * fields become not-found; unknown or duplicate entries are ignored (first
 * wins). Malformed JSON is an LlmError — the run fails visibly.
 */
export function parseExtractionResponse(raw: string, fields: readonly FieldSpec[]): ParsedExtraction {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    throw new LlmError("The model returned invalid JSON.", { cause: err });
  }
  const parsed = responseSchema.safeParse(json);
  if (!parsed.success) throw new LlmError(`The model's response didn't match the schema: ${parsed.error.message}`);

  const byField = new Map<string, RawFieldResult>();
  for (const r of parsed.data.fields) if (!byField.has(r.field)) byField.set(r.field, r);
  const check = parsed.data.document_check;
  return {
    fields: fields.map(
      (f) =>
        byField.get(f.field) ?? { field: f.field, found: false, value: null, evidence: null, reason: "The model did not return this field." },
    ),
    typeCheck: check ? { matches: check.matches_type, detectedType: check.detected_type.trim() || null, reason: check.reason.trim() || null } : null,
  };
}

export class OpenAiLlmClient implements LlmClient {
  private client?: OpenAI;

  constructor(
    private readonly apiKey: string,
    readonly model: string,
    private readonly timeoutMs = 60_000,
  ) {}

  async complete(prompt: ExtractionPrompt): Promise<string> {
    // Created lazily: a missing key must fail the extraction visibly, not crash the worker at boot.
    if (!this.apiKey) throw new LlmError("OPEN_AI_API_KEY is not configured.");
    this.client ??= new OpenAI({ apiKey: this.apiKey, timeout: this.timeoutMs, maxRetries: 2 });
    try {
      const res = await this.client.chat.completions.create({
        model: this.model,
        temperature: 0,
        messages: [
          { role: "system", content: prompt.system },
          { role: "user", content: prompt.user },
        ],
        response_format: { type: "json_schema", json_schema: { name: "extraction", strict: true, schema: prompt.schema } },
      });
      const choice = res.choices[0];
      if (choice?.message.refusal) throw new LlmError(`The model refused: ${choice.message.refusal}`);
      const content = choice?.message.content;
      if (!content) throw new LlmError(`The model returned no content (finish_reason: ${choice?.finish_reason ?? "unknown"}).`);
      return content;
    } catch (err) {
      if (err instanceof LlmError) throw err;
      throw new LlmError(`LLM request failed: ${(err as Error).message}`, { cause: err });
    }
  }
}
