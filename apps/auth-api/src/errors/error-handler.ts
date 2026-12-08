import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";

import {
  DatabaseConnectionError,
  DatabaseError,
  DuplicateKeyError,
  InvalidObjectIdError,
} from "../db/database.errors.js";
import { AppError } from "./app-error.js";
import { ERROR_CODES, ERROR_DEFINITIONS } from "./error-codes.js";

export function globalErrorHandler(
  error: Error,
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (res.headersSent) {
    next(error);
    return;
  }
  const requestId = req.requestId;

  if (error instanceof AppError) {
    return res.status(error.statusCode).json({
      success: false,
      error: {
        code: error.code,
        message: error.message,
        requestId,
        ...(error.details !== undefined && {
          details: error.details,
        }),
      },
    });
  }
  if (error instanceof ZodError) {
    return res.status(400).json({
      success: false,
      error: {
        code: ERROR_CODES.VALIDATION_FAILED,
        message: ERROR_DEFINITIONS.VALIDATION_FAILED.message,
        requestId,
        details: error.issues.map(issue => ({
          path: issue.path,
          message: issue.message,
          code: issue.code,
        })),
      },
    });
  }

  if (error instanceof InvalidObjectIdError) {
    return res.status(400).json({
      success: false,
      error: {
        code: ERROR_CODES.VALIDATION_FAILED,
        message: error.message,
        requestId,
      },
    });
  }

  if (error instanceof DuplicateKeyError) {
    return res.status(409).json({
      success: false,
      error: {
        code: error.code,
        message: error.message,
        requestId,
      },
    });
  }

  if (error instanceof DatabaseConnectionError) {
    return res.status(503).json({
      success: false,
      error: {
        code: error.code,
        message: error.message,
        requestId,
      },
    });
  }

  if (error instanceof DatabaseError) {
    console.error(error);
    return res.status(500).json({
      success: false,
      error: {
        code: ERROR_CODES.INTERNAL_SERVER_ERROR,
        message: ERROR_DEFINITIONS.INTERNAL_SERVER_ERROR.message,
        requestId,
      },
    });
  }

  console.error(error);
  return res.status(500).json({
    success: false,
    error: {
      code: ERROR_CODES.INTERNAL_SERVER_ERROR,
      message: ERROR_DEFINITIONS.INTERNAL_SERVER_ERROR.message,
      requestId,
    },
  });
}
