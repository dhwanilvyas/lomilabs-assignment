import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { LoggerService, LogLevel } from "@nestjs/common";

/**
 * Correlation fields attached to every log line written while they're in
 * scope. One upload can be followed end to end by any of them:
 *
 *   requestId  — HTTP request that queued the version (browser → nginx → api),
 *                carried in the job and on the version row, so the worker's
 *                lines for that extraction share it (even after a FLUSHALL)
 *   documentId — every request, extraction and review of one document
 *   versionId  — one version's extraction (also the BullMQ job id)
 *   runId      — one extraction attempt (extraction_runs row: prompt + raw output)
 */
export interface LogContext {
  requestId?: string;
  documentId?: string;
  versionId?: string;
  versionNumber?: number;
  valueId?: string;
  jobId?: string;
  runId?: string;
  attempt?: number;
}

const storage = new AsyncLocalStorage<LogContext>();

export const logContext = {
  /** Runs `fn` with `ctx` merged over the current context. */
  run<T>(ctx: LogContext, fn: () => T): T {
    return storage.run({ ...storage.getStore(), ...stripUndefined(ctx) }, fn);
  },
  get(): LogContext {
    return storage.getStore() ?? {};
  },
  /** Adds fields to the current context (visible to the rest of this request / job). */
  assign(ctx: LogContext): void {
    const store = storage.getStore();
    if (store) Object.assign(store, stripUndefined(ctx));
  },
};

function stripUndefined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as T;
}

const REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/;

/** A client-supplied id is reused if it looks like one (bounded, no spaces or control chars); otherwise a new one is minted. */
export function requestIdFrom(header: unknown): string {
  return typeof header === "string" && REQUEST_ID.test(header) ? header : randomUUID();
}

const LEVELS: Record<string, number> = { fatal: 60, error: 50, warn: 40, info: 30, log: 30, debug: 20, verbose: 10 };

export interface JsonLoggerOptions {
  /** "api" | "worker" — lets one search span both containers */
  service: string;
  level?: string;
  /** human-readable lines instead of JSON (local terminals) */
  pretty?: boolean;
  write?: (line: string) => void;
}

/**
 * Nest LoggerService writing one JSON object per line to stdout, with the
 * active LogContext merged in. Every existing `new Logger(Ctx).log(...)` call
 * goes through it once installed with `app.useLogger`. Pass an object as the
 * message for structured events: `logger.log({ msg: "llm.completed", ms })`.
 */
export class JsonLogger implements LoggerService {
  private readonly min: number;
  private readonly write: (line: string) => void;

  constructor(private readonly opts: JsonLoggerOptions) {
    this.min = LEVELS[opts.level ?? "info"] ?? 30;
    this.write = opts.write ?? ((line) => process.stdout.write(line + "\n"));
  }

  log(message: unknown, ...rest: unknown[]) {
    this.emit("info", message, rest);
  }
  warn(message: unknown, ...rest: unknown[]) {
    this.emit("warn", message, rest);
  }
  debug(message: unknown, ...rest: unknown[]) {
    this.emit("debug", message, rest);
  }
  verbose(message: unknown, ...rest: unknown[]) {
    this.emit("verbose", message, rest);
  }
  fatal(message: unknown, ...rest: unknown[]) {
    this.emit("fatal", message, rest);
  }
  /** Nest calls error(message, stack?, context?) */
  error(message: unknown, ...rest: unknown[]) {
    this.emit("error", message, rest);
  }

  setLogLevels(_levels: LogLevel[]) {}

  private emit(level: string, message: unknown, rest: unknown[]) {
    if ((LEVELS[level] ?? 30) < this.min) return;
    const params = [...rest];
    // Nest's Logger appends its context name last.
    const context = params.length && typeof params.at(-1) === "string" ? (params.pop() as string) : undefined;

    const line: Record<string, unknown> = { time: new Date().toISOString(), level, service: this.opts.service };
    if (context) line.context = context;
    Object.assign(line, logContext.get());

    if (message instanceof Error) {
      line.msg = message.message;
      line.stack = message.stack;
    } else if (message && typeof message === "object") {
      Object.assign(line, message); // explicit fields win over the ambient context
    } else {
      line.msg = String(message);
    }
    for (const p of params) {
      if (p === undefined) continue;
      if (typeof p === "string") line.stack = p; // error(message, stack)
      else if (p instanceof Error) line.stack = p.stack;
      else if (typeof p === "object") Object.assign(line, p);
    }
    this.write(this.opts.pretty ? pretty(line) : safeJson(line));
  }
}

function safeJson(line: Record<string, unknown>): string {
  try {
    return JSON.stringify(line);
  } catch {
    return JSON.stringify({ time: line.time, level: line.level, service: line.service, msg: String(line.msg) });
  }
}

function pretty(line: Record<string, unknown>): string {
  const { time, level, service, context, msg, stack, ...fields } = line;
  const kv = Object.entries(fields)
    .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
    .join(" ");
  const head = `${String(time).slice(11, 23)} ${String(level).toUpperCase().padEnd(5)} ${service}${context ? ` [${context}]` : ""} ${String(msg ?? "")}`;
  return [head, kv && `  ${kv}`, stack && `\n${String(stack)}`].filter(Boolean).join("");
}

/** Logger for an app's process, from LOG_LEVEL / LOG_FORMAT. */
export function createLogger(service: string, env: NodeJS.ProcessEnv = process.env): JsonLogger {
  return new JsonLogger({ service, level: env.LOG_LEVEL ?? "info", pretty: env.LOG_FORMAT === "pretty" });
}
