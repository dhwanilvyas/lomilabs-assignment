import { fieldTypeOf, validateField, type FieldSpec, type RawFieldResult, type ValidatedField } from "@lomi/core";

export * from "./parse";
export * from "./llm";

/** Applies the evidence/hallucination checks to every field of an LLM response. */
export function validateAll(text: string, specs: readonly FieldSpec[], results: RawFieldResult[]): ValidatedField[] {
  return results.map((r) => validateField(text, fieldTypeOf(specs, r.field), r));
}
