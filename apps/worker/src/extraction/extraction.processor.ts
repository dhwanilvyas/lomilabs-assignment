import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";
import type { Job } from "bullmq";
import { EXTRACTION_QUEUE, logContext, type ExtractionJobData } from "@lomi/nest-common";
import { ExtractionService } from "./extraction.service.js";

/**
 * Thin adapter from BullMQ to ExtractionService. Business failures are
 * recorded in Postgres by the service and never thrown, so BullMQ's own
 * retry/failed state is irrelevant: Postgres decides what happens next.
 */
// Short BullMQ lock + stalled check so a job held by a killed worker is
// released quickly; correctness never depends on it (Postgres lease + fencing
// token decide who may write), it only shortens recovery time.
@Processor(EXTRACTION_QUEUE, { concurrency: Number(process.env.WORKER_CONCURRENCY ?? 2), lockDuration: 15_000, stalledInterval: 10_000 })
export class ExtractionProcessor extends WorkerHost {
  private readonly logger = new Logger(ExtractionProcessor.name);

  constructor(private readonly extraction: ExtractionService) {
    super();
  }

  async process(job: Job<ExtractionJobData>): Promise<string> {
    // everything logged while this job runs carries the request that queued it
    return logContext.run({ jobId: job.id, requestId: job.data.requestId, versionId: job.data.versionId }, async () => {
      this.logger.debug({ msg: "job.received", queuedForMs: Date.now() - job.timestamp });
      return this.extraction.process(job.data.versionId);
    });
  }
}
