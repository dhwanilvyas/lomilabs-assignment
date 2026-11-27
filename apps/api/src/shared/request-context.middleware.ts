import { Injectable, Logger, type NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { logContext, requestIdFrom } from "@lomi/nest-common";

const DOCUMENT_PATH = /^\/documents\/([^/?#]+)/;

/**
 * Gives every request a correlation id (the browser's / nginx's
 * `x-request-id` if valid, else a new one), echoes it back in the response,
 * and runs the rest of the request inside a log context carrying it. Logs one
 * `http` line per request when the response finishes.
 */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  private readonly logger = new Logger("Http");

  use(req: Request, res: Response, next: NextFunction) {
    const requestId = requestIdFrom(req.headers["x-request-id"]);
    res.setHeader("x-request-id", requestId);
    const path = req.originalUrl.split("?")[0] ?? req.originalUrl;
    const documentId = path.match(DOCUMENT_PATH)?.[1];
    const started = process.hrtime.bigint();

    logContext.run({ requestId, documentId: documentId && decodeURIComponent(documentId) }, () => {
      // the store object is shared with everything below, so ids assigned by services show up here too
      const ctx = logContext.get();
      res.on("finish", () => {
        const line = {
          msg: "http",
          method: req.method,
          path,
          status: res.statusCode,
          durationMs: Number((process.hrtime.bigint() - started) / 1000n) / 1000,
        };
        logContext.run(ctx, () => {
          if (path === "/health") this.logger.debug(line); // compose healthchecks every 5 s
          else if (res.statusCode >= 500) this.logger.error(line);
          else if (res.statusCode >= 400) this.logger.warn(line);
          else this.logger.log(line);
        });
      });
      next();
    });
  }
}
