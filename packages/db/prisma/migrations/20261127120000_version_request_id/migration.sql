-- Correlation id of the request that queued a version, so worker logs for its
-- extraction can be joined to the API request even when the job is re-enqueued
-- by the reconciler (e.g. after Redis lost it).
ALTER TABLE "document_versions" ADD COLUMN "request_id" TEXT;
