-- Reviewer-defined fields, type mismatch detection, and per-version document type.

CREATE TYPE "ValueSource" AS ENUM ('llm', 'reviewer');

-- Each version records the type it was extracted as (changing a document's
-- type creates a new version). Backfill existing rows from their document.
ALTER TABLE "document_versions" ADD COLUMN "type_check" JSONB,
ADD COLUMN "type_name" TEXT;
UPDATE "document_versions" v SET "type_name" = d."type_name" FROM "documents" d WHERE d."id" = v."document_id";
ALTER TABLE "document_versions" ALTER COLUMN "type_name" SET NOT NULL;

ALTER TABLE "documents" ADD COLUMN "extra_fields" JSONB NOT NULL DEFAULT '[]';

ALTER TABLE "extracted_values" ADD COLUMN "source" "ValueSource" NOT NULL DEFAULT 'llm';
