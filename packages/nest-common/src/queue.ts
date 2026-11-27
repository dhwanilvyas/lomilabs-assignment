import { InjectQueue } from "@nestjs/bullmq";
import { Injectable, Logger } from "@nestjs/common";
import type { Queue } from "bullmq";
import { logContext } from "./logging.js";

export const EXTRACTION_QUEUE = "extraction";

export interface ExtractionJobData {
  versionId: string;
  /** correlation id of the request that queued the version (see LogContext) */
  requestId?: string;
}

/**
 * Redis holds only a pointer to work Postgres already describes. The job id
 * is the version id, so enqueueing the same version twice while a job is
 * waiting is a no-op. Completed/failed jobs are removed so the id can be
 * reused by a retry. Enqueue failures are logged, never thrown: the version
 * row is already `queued` in Postgres and the reconciler will enqueue it.
 */
@Injectable()
export class ExtractionQueue {
  private readonly logger = new Logger(ExtractionQueue.name);

  constructor(@InjectQueue(EXTRACTION_QUEUE) private readonly queue: Queue<ExtractionJobData>) {}

  /**
   * `requestId` defaults to the current request's; callers outside a request
   * (reconciler, worker) pass the one stored on the version row.
   */
  async enqueue(versionId: string, requestId: string | null | undefined = logContext.get().requestId, by = "api"): Promise<boolean> {
    try {
      const data: ExtractionJobData = requestId ? { versionId, requestId } : { versionId };
      await this.queue.add("extract", data, { jobId: versionId, removeOnComplete: true, removeOnFail: true, attempts: 1 });
      this.logger.debug({ msg: "job.enqueued", versionId, requestId: requestId ?? undefined, by });
      return true;
    } catch (err) {
      this.logger.warn({ msg: "job.enqueue_failed", versionId, requestId: requestId ?? undefined, by, error: (err as Error).message, note: "reconciler will retry" });
      return false;
    }
  }
}
