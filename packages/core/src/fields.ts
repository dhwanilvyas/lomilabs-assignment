/**
 * Field specs are DATA: each document type and its fields live in the
 * `document_types` table (seeded from fixtures/expected-fields.json). This
 * module only defines their shape and validates it, so new types can be added
 * without a code change.
 */
import { z } from "zod";

export const FIELD_TYPES = ["string", "date", "money", "number", "percent"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const fieldSpecSchema = z.object({
  field: z.string().regex(/^[a-z][a-z0-9_]*$/, "field names are snake_case"),
  type: z.enum(FIELD_TYPES),
  /** optional hint passed to the LLM */
  description: z.string().optional(),
});
export type FieldSpec = z.infer<typeof fieldSpecSchema>;

export const fieldSpecsSchema = z
  .array(fieldSpecSchema)
  .min(1)
  .refine((specs) => new Set(specs.map((s) => s.field)).size === specs.length, "duplicate field names");

/** Shape of fixtures/expected-fields.json: { [documentType]: FieldSpec[] } */
export const documentTypeCatalogSchema = z.record(z.string().regex(/^[a-z][a-z0-9_]*$/), fieldSpecsSchema);
export type DocumentTypeCatalog = z.infer<typeof documentTypeCatalogSchema>;

export function parseFieldSpecs(json: unknown): FieldSpec[] {
  return fieldSpecsSchema.parse(json);
}

export function fieldTypeOf(specs: readonly FieldSpec[], field: string): FieldType {
  return specs.find((f) => f.field === field)?.type ?? "string";
}

/** "total_amount" -> "Total amount" */
export function fieldLabel(field: string): string {
  const s = field.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** "market_report" -> "Market report" */
export const documentTypeLabel = fieldLabel;

/** "Payment terms" -> "payment_terms". Returns "" if nothing usable remains. */
export function fieldNameFromLabel(label: string): string {
  return label
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^(\d)/, "f_$1")
    .slice(0, 60);
}

/** Type fields plus document-only fields; a document field never shadows a type field of the same name. */
export function mergeFieldSpecs(typeFields: readonly FieldSpec[], extraFields: readonly FieldSpec[]): FieldSpec[] {
  const names = new Set(typeFields.map((f) => f.field));
  return [...typeFields, ...extraFields.filter((f) => !names.has(f.field))];
}
