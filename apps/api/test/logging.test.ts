import { describe, expect, it } from "vitest";
import { JsonLogger, logContext, requestIdFrom } from "@lomi/nest-common";

function capture(level = "info") {
  const lines: Record<string, unknown>[] = [];
  const logger = new JsonLogger({ service: "test", level, write: (l) => lines.push(JSON.parse(l)) });
  return { logger, lines };
}

describe("JsonLogger", () => {
  it("writes one JSON object per line with the ambient context merged in", async () => {
    const { logger, lines } = capture();
    await logContext.run({ requestId: "req-12345678", documentId: "doc-1" }, async () => {
      await Promise.resolve();
      logContext.assign({ versionId: "ver-1" });
      logger.log({ msg: "llm.completed", ms: 12 }, "ExtractionService");
    });
    expect(lines).toEqual([
      expect.objectContaining({
        level: "info",
        service: "test",
        context: "ExtractionService",
        msg: "llm.completed",
        ms: 12,
        requestId: "req-12345678",
        documentId: "doc-1",
        versionId: "ver-1",
      }),
    ]);
  });

  it("lets explicit fields override the context, and nests contexts", () => {
    const { logger, lines } = capture();
    logContext.run({ requestId: "outer-123456", versionId: "a" }, () =>
      logContext.run({ versionId: "b" }, () => logger.log({ msg: "x", requestId: "explicit-123" })),
    );
    expect(lines[0]).toMatchObject({ requestId: "explicit-123", versionId: "b" });
  });

  it("handles Nest's error(message, stack, context) and filters by level", () => {
    const { logger, lines } = capture("warn");
    logger.log("dropped", "Ctx");
    logger.debug("dropped", "Ctx");
    logger.error("boom", "Error: boom\n    at x", "Ctx");
    logger.warn("careful", undefined, "Ctx");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ level: "error", msg: "boom", stack: "Error: boom\n    at x", context: "Ctx" });
    expect(lines[1]).toMatchObject({ level: "warn", msg: "careful", context: "Ctx" });
  });

  it("is a no-op to assign outside a context", () => {
    const { logger, lines } = capture();
    logContext.assign({ requestId: "leak-1234567" });
    logger.log("plain");
    expect(lines[0]).not.toHaveProperty("requestId");
  });
});

describe("requestIdFrom", () => {
  it("keeps sane client ids and replaces anything else", () => {
    expect(requestIdFrom("web-0123456789abcdef")).toBe("web-0123456789abcdef");
    for (const bad of [undefined, "", "short", "has space in it", "x".repeat(200), "line\nbreak-12345", ["web-0123456789abcdef"]]) {
      const id = requestIdFrom(bad);
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
    }
  });
});
