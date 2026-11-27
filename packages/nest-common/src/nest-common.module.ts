import { BullModule } from "@nestjs/bullmq";
import { Global, Module, type DynamicModule } from "@nestjs/common";
import { APP_CONFIG, loadConfig, type AppConfig } from "./config.js";
import { PrismaService } from "./prisma.service.js";
import { EXTRACTION_QUEUE, ExtractionQueue } from "./queue.js";
import { ReconcilerService } from "./reconciler.service.js";
import { redisConnectionOptions } from "./redis.js";

/** Config, Postgres, the extraction queue and the reconciler — shared by api and worker. */
@Global()
@Module({})
export class NestCommonModule {
  static forRoot(config: AppConfig = loadConfig()): DynamicModule {
    return {
      module: NestCommonModule,
      imports: [
        BullModule.forRoot({ connection: redisConnectionOptions(config.REDIS_URL) }),
        BullModule.registerQueue({ name: EXTRACTION_QUEUE }),
      ],
      providers: [{ provide: APP_CONFIG, useValue: config }, PrismaService, ExtractionQueue, ReconcilerService],
      exports: [APP_CONFIG, PrismaService, ExtractionQueue, ReconcilerService, BullModule],
    };
  }
}
