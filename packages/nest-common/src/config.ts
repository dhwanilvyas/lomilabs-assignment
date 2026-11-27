import { z } from "zod";

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1).default("redis://localhost:6379"),
  OPEN_AI_API_KEY: z.string().default(""),
  OPENAI_MODEL: z.string().default("gpt-4.1-mini"),
  /** how long a worker's claim on a version is valid without a heartbeat */
  EXTRACTION_LEASE_MS: z.coerce.number().int().positive().default(20_000),
  /** claims allowed before an interrupted extraction is marked failed */
  EXTRACTION_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
  RECONCILE_INTERVAL_MS: z.coerce.number().int().positive().default(10_000),
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(2),
  PORT: z.coerce.number().int().positive().default(3000),
  /** comma-separated allowed browser origins; empty = same-origin only */
  CORS_ORIGIN: z.string().default(""),
  REVIEWER_NAME: z.string().default("Alex Morgan"),
  /** proxy hops in front of the API (nginx = 1; CDN + platform router = 2), so rate limits see the real client IP */
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),
});

export type AppConfig = z.infer<typeof schema>;
export const APP_CONFIG = Symbol("APP_CONFIG");

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n${parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  }
  return parsed.data;
}
