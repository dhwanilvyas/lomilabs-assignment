/**
 * Idempotent seed: upserts document types from fixtures/expected-fields.json
 * and creates version 1 of each manifest document if it doesn't exist yet.
 * Seeded versions start `queued`; the worker's reconciler enqueues them on
 * boot, so seeding never needs Redis.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { documentTypeCatalogSchema } from "@lomi/core";
import { createPrismaClient } from "./index";

interface ManifestEntry {
  id: string;
  type: string;
  title: string;
  versions: { version: number; file: string }[];
}

async function main() {
  const dir = path.resolve(process.env.FIXTURES_DIR ?? path.join(process.cwd(), "../../fixtures"));
  const prisma = createPrismaClient();
  try {
    const catalog = documentTypeCatalogSchema.parse(JSON.parse(await readFile(path.join(dir, "expected-fields.json"), "utf8")));
    for (const [name, fields] of Object.entries(catalog)) {
      await prisma.documentType.upsert({ where: { name }, create: { name, fields }, update: { fields } });
    }

    const manifest = JSON.parse(await readFile(path.join(dir, "documents.json"), "utf8")) as ManifestEntry[];
    for (const doc of manifest) {
      const v1 = doc.versions.find((v) => v.version === 1);
      if (!v1) continue;
      const exists = await prisma.document.findUnique({ where: { id: doc.id } });
      if (exists) {
        console.log(`seed: ${doc.id} exists, skipping`);
        continue;
      }
      const pdf = await readFile(path.join(dir, v1.file));
      await prisma.document.create({
        data: {
          id: doc.id,
          typeName: doc.type,
          title: doc.title,
          versions: {
            create: {
              versionNumber: 1,
              typeName: doc.type,
              fileName: path.basename(v1.file),
              pdf,
              sha256: createHash("sha256").update(pdf).digest("hex"),
            },
          },
        },
      });
      console.log(`seed: created ${doc.id} v1 (queued)`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
