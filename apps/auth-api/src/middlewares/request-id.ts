import type { NextFunction, Request, Response } from "express";
import { randomUUID } from "node:crypto";

import { requestContext } from "@authcore/logger";

export function requestId(req: Request, res: Response, next: NextFunction): void {
  const incomingRequestId = req.headers["x-request-id"];

  const id =
    typeof incomingRequestId === "string" && incomingRequestId.trim().length > 0
      ? incomingRequestId
      : `req_${randomUUID()}`;

  req.requestId = id;

  res.setHeader("X-Request-Id", id);

  requestContext.run({ requestId: id }, () => {
    next();
  });
}
