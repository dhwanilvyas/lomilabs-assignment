import { Controller, Get, Module } from "@nestjs/common";
import { PrismaService } from "@lomi/nest-common";
import { documentTypeLabel, fieldLabel, fieldSpecsSchema, type DocumentTypeDto } from "@lomi/core";

@Controller("document-types")
export class DocumentTypesController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(): Promise<DocumentTypeDto[]> {
    const types = await this.prisma.documentType.findMany({ orderBy: { name: "asc" } });
    return types.map((t) => ({
      name: t.name,
      label: documentTypeLabel(t.name),
      fields: fieldSpecsSchema.parse(t.fields).map((f) => ({ field: f.field, type: f.type, label: fieldLabel(f.field) })),
    }));
  }
}

@Module({ controllers: [DocumentTypesController] })
export class DocumentTypesModule {}
