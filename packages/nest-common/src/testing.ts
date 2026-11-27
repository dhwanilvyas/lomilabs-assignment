/** Test helpers: real Postgres + Redis in throwaway containers, migrated. */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import { loadConfig, type AppConfig } from "./config.js";

export interface TestInfra {
  config: AppConfig;
  stop(): Promise<void>;
}

export async function startTestInfra(overrides: Partial<NodeJS.ProcessEnv> = {}): Promise<TestInfra> {
  const [pg, redis]: [StartedPostgreSqlContainer, StartedRedisContainer] = await Promise.all([
    new PostgreSqlContainer("postgres:17-alpine").start(),
    new RedisContainer("redis:7-alpine").start(),
  ]);
  const databaseUrl = pg.getConnectionUri();
  const require = createRequire(import.meta.url);
  const dbPkgDir = path.dirname(require.resolve("@lomi/db/package.json"));
  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    cwd: dbPkgDir,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: "pipe",
  });
  const config = loadConfig({
    DATABASE_URL: databaseUrl,
    REDIS_URL: redis.getConnectionUrl(),
    EXTRACTION_LEASE_MS: "2000",
    RECONCILE_INTERVAL_MS: "600000",
    ...overrides,
  });
  return {
    config,
    async stop() {
      await Promise.all([pg.stop(), redis.stop()]);
    },
  };
}
