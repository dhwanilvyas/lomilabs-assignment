import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { createLogger, loadConfig } from "@lomi/nest-common";
import { AppModule } from "./app.module.js";

async function bootstrap() {
  const config = loadConfig();
  const logger = createLogger("api");
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config), { logger });
  app.set("trust proxy", config.TRUST_PROXY); // rate-limit by the real client IP behind nginx / the platform's proxies
  const origins = config.CORS_ORIGIN.split(",").map((s) => s.trim()).filter(Boolean);
  // the SPA sends x-request-id (non-simple header → preflight; cache it) and may read it back
  if (origins.length) app.enableCors({ origin: origins, exposedHeaders: ["x-request-id"], maxAge: 600 });
  app.enableShutdownHooks();
  await app.listen(config.PORT, "0.0.0.0");
  new Logger("Api").log({ msg: "api.listening", port: config.PORT });
}

void bootstrap();
