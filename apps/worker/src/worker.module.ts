import { Module, type DynamicModule, type Provider } from "@nestjs/common";
import { APP_CONFIG, NestCommonModule, loadConfig, type AppConfig } from "@lomi/nest-common";
import { OpenAiLlmClient } from "@lomi/extraction";
import { ExtractionProcessor } from "./extraction/extraction.processor.js";
import { ExtractionService, LLM_CLIENT } from "./extraction/extraction.service.js";
import { ReconcileScheduler } from "./reconciler/reconcile.scheduler.js";

const openAiProvider: Provider = {
  provide: LLM_CLIENT,
  inject: [APP_CONFIG],
  useFactory: (config: AppConfig) => new OpenAiLlmClient(config.OPEN_AI_API_KEY, config.OPENAI_MODEL),
};

@Module({})
export class WorkerModule {
  /** `llm` lets tests swap in a fake; `processJobs: false` builds the service without a BullMQ consumer. */
  static forRoot(opts: { config?: AppConfig; llm?: Provider; processJobs?: boolean; schedule?: boolean } = {}): DynamicModule {
    const config = opts.config ?? loadConfig();
    return {
      module: WorkerModule,
      imports: [NestCommonModule.forRoot(config)],
      providers: [
        opts.llm ?? openAiProvider,
        ExtractionService,
        ...(opts.processJobs === false ? [] : [ExtractionProcessor]),
        ...(opts.schedule === false ? [] : [ReconcileScheduler]),
      ],
    };
  }
}
