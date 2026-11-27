import { InjectQueue } from "@nestjs/bullmq";
import { Controller, Get, Module, ServiceUnavailableException } from "@nestjs/common";
import { SkipThrottle } from "@nestjs/throttler";
import type { Queue } from "bullmq";
import { EXTRACTION_QUEUE, PrismaService } from "@lomi/nest-common";

@Controller("health")
@SkipThrottle()
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(EXTRACTION_QUEUE) private readonly queue: Queue,
  ) {}

  @Get()
  async check() {
    const [db, redis] = await Promise.all([
      this.prisma.$queryRaw`SELECT 1`.then(() => "ok", (e: Error) => e.message),
      this.queue.getJobCounts("waiting").then(() => "ok", (e: Error) => e.message),
    ]);
    // Redis being down degrades extraction but not reads/reviews; only Postgres is fatal.
    if (db !== "ok") throw new ServiceUnavailableException({ db, redis });
    return { status: redis === "ok" ? "ok" : "degraded", db, redis };
  }
}

@Module({ controllers: [HealthController] })
export class HealthModule {}
