import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { createLogger, loadConfig } from "@lomi/nest-common";
import { WorkerModule } from "./worker.module.js";

async function bootstrap() {
  const config = loadConfig();
  // No HTTP server: an application context hosting the BullMQ consumer and the reconciler.
  const app = await NestFactory.createApplicationContext(WorkerModule.forRoot({ config }), { logger: createLogger("worker") });
  app.enableShutdownHooks();
  const logger = new Logger("Worker");
  // Not fatal: extractions will fail visibly (and be retryable) instead of the worker crash-looping.
  if (!config.OPEN_AI_API_KEY) logger.warn("OPEN_AI_API_KEY is not set — extractions will fail until it is.");
  logger.log({ msg: "worker.started", model: config.OPENAI_MODEL, concurrency: config.WORKER_CONCURRENCY });
}

void bootstrap();
