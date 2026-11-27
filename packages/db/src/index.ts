import { PrismaClient } from "@prisma/client";

export { Prisma, PrismaClient } from "@prisma/client";
export type {
  ChangeKind,
  Document,
  DocumentType,
  DocumentVersion,
  ExtractedValue,
  ExtractionRun,
  Review,
  ReviewAction,
  VersionStatus,
} from "@prisma/client";

export function createPrismaClient(url = process.env.DATABASE_URL): PrismaClient {
  return new PrismaClient(url ? { datasources: { db: { url } } } : undefined);
}
