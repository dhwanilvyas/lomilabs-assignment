import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { APP_CONFIG, ReconcilerService, type AppConfig } from "@lomi/nest-common";

/** Runs the reconciler on boot (recovers after restart / FLUSHALL) and then periodically. */
@Injectable()
export class ReconcileScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ReconcileScheduler.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly reconciler: ReconcilerService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async onApplicationBootstrap() {
    await this.tick();
    this.timer = setInterval(() => void this.tick(), this.config.RECONCILE_INTERVAL_MS);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.reconciler.reconcile();
    } catch (err) {
      this.logger.error(`reconcile failed: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
  }
}
