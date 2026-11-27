import { Inject, Injectable, Logger } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "./config.js";
import { PrismaService } from "./prisma.service.js";
import { ExtractionQueue } from "./queue.js";

export interface ReconcileResult {
  requeued: number;
  failed: number;
  enqueued: number;
}

/**
 * Makes Redis consistent with Postgres. Safe to run any time, from any
 * process, concurrently:
 *  1. A version stuck in `extracting` whose lease expired (worker killed,
 *     container restarted) goes back to `queued` — or to `failed` once it
 *     has used up its attempts, so it never loops forever.
 *  2. Every `queued` version is (re-)enqueued. The job id dedupes, so this
 *     is a no-op for jobs Redis still has, and recovers ones it lost
 *     (FLUSHALL, enqueue failure after commit).
 */
@Injectable()
export class ReconcilerService {
  private readonly logger = new Logger(ReconcilerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: ExtractionQueue,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async reconcile(now = new Date()): Promise<ReconcileResult> {
    const result: ReconcileResult = { requeued: 0, failed: 0, enqueued: 0 };

    const stale = await this.prisma.documentVersion.findMany({
      where: { status: "extracting", OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
      select: { id: true, documentId: true, attempts: true, claimToken: true, requestId: true },
    });
    for (const v of stale) {
      const exhausted = v.attempts >= this.config.EXTRACTION_MAX_ATTEMPTS;
      // Conditional on the same claim token: if a worker heartbeated or
      // finished in the meantime, this update matches nothing.
      const { count } = await this.prisma.documentVersion.updateMany({
        where: { id: v.id, status: "extracting", claimToken: v.claimToken, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
        data: exhausted
          ? { status: "failed", claimToken: null, leaseUntil: null, error: `Extraction was interrupted ${v.attempts} times. Retry to try again.` }
          : { status: "queued", claimToken: null, leaseUntil: null },
      });
      if (count) {
        if (exhausted) result.failed++;
        else result.requeued++;
        this.logger.warn({
          msg: exhausted ? "reconcile.lease_expired_failed" : "reconcile.lease_expired_requeued",
          versionId: v.id,
          documentId: v.documentId,
          requestId: v.requestId ?? undefined,
          attempts: v.attempts,
        });
      }
    }

    const queued = await this.prisma.documentVersion.findMany({ where: { status: "queued" }, select: { id: true, requestId: true }, orderBy: { createdAt: "asc" } });
    for (const v of queued) if (await this.queue.enqueue(v.id, v.requestId, "reconciler")) result.enqueued++;

    if (result.requeued || result.failed) this.logger.log({ msg: "reconcile.done", ...result });
    else this.logger.debug({ msg: "reconcile.done", ...result });
    return result;
  }
}
