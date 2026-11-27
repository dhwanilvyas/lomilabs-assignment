import type { RedisOptions } from "bullmq";

/** Accepts redis://[user:password@]host:port[/db] and rediss:// (TLS), as managed Redis hosts provide. */
export function redisConnectionOptions(url: string): RedisOptions {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: u.pathname.length > 1 ? Number(u.pathname.slice(1)) : 0,
    tls: u.protocol === "rediss:" ? {} : undefined,
    // required by BullMQ workers (blocking commands)
    maxRetriesPerRequest: null,
  };
}
