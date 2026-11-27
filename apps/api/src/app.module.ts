import { Injectable, Logger, Module, type DynamicModule, type MiddlewareConsumer, type NestModule, type OnApplicationBootstrap } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { NestCommonModule, loadConfig, ReconcilerService, type AppConfig } from "@lomi/nest-common";
import { DocumentTypesModule } from "./modules/document-types/document-types.controller.js";
import { DocumentsModule } from "./modules/documents/documents.module.js";
import { HealthModule } from "./modules/health/health.controller.js";
import { ReviewsModule } from "./modules/reviews/reviews.module.js";
import { RequestContextMiddleware } from "./shared/request-context.middleware.js";

/** Reconcile once on boot so uploads accepted while Redis was down get enqueued. Never blocks startup. */
@Injectable()
class BootReconcile implements OnApplicationBootstrap {
  constructor(private readonly reconciler: ReconcilerService) {}
  onApplicationBootstrap() {
    this.reconciler.reconcile().catch((err: Error) => new Logger("BootReconcile").warn(err.message));
  }
}

@Module({})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestContextMiddleware).forRoutes("{*splat}");
  }

  static forRoot(config: AppConfig = loadConfig(), opts: { reconcileOnBoot?: boolean } = {}): DynamicModule {
    return {
      module: AppModule,
      imports: [
        NestCommonModule.forRoot(config),
        ThrottlerModule.forRoot([{ name: "default", ttl: 60_000, limit: 600 }]),
        DocumentsModule,
        ReviewsModule,
        DocumentTypesModule,
        HealthModule,
      ],
      providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }, ...(opts.reconcileOnBoot === false ? [] : [BootReconcile])],
    };
  }
}
