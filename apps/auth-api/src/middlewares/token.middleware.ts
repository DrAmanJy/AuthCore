import type { NextFunction, Request, Response } from "express";

import { logger } from "@authcore/logger";

import {
  accessTokenService,
  authorizationService,
  sessionService,
  userService,
} from "../container.js";
import { AppError } from "../errors/app-error.js";
import { ERROR_CODES } from "../errors/error-codes.js";

export async function validateAccessToken(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authorization = req.headers.authorization;

    if (!authorization) {
      throw new AppError(ERROR_CODES.AUTH_HEADER_MISSING);
    }

    const [scheme, token, ...extra] = authorization.trim().split(/\s+/);

    if (scheme !== "Bearer" || !token || extra.length > 0) {
      throw new AppError(ERROR_CODES.AUTH_HEADER_INVALID);
    }

    const accessToken = accessTokenService.verifyBearer(token);

    const [session, isUserActive, isMembershipActive] = await Promise.all([
      sessionService.getActiveSnapshot(accessToken.sid),
      userService.isActive(accessToken.sub),
      authorizationService.isMembershipActive({
        memberId: accessToken.memberId,
        userId: accessToken.sub,
        organizationId: accessToken.orgId,
      }),
    ]);

    if (!session) {
      throw new AppError(ERROR_CODES.AUTH_SESSION_NOT_FOUND);
    }

    if (
      session.userId !== accessToken.sub ||
      session.organizationId !== accessToken.orgId ||
      session.memberId !== accessToken.memberId
    ) {
      throw new AppError(ERROR_CODES.AUTH_INVALID_TOKEN);
    }

    if (!isUserActive) {
      throw new AppError(ERROR_CODES.USER_ACCOUNT_INACTIVE);
    }

    if (!isMembershipActive) {
      throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_ACCESS_DENIED);
    }

    req.token = accessToken;

    next();
  } catch (error) {
    logger.error(error, "unknown error in validate access token");
    next(error);
  }
}

export async function validateApiToken(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authorization = req.get("authorization");

    if (!authorization) {
      throw new AppError(ERROR_CODES.AUTH_HEADER_MISSING);
    }

    const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());

    if (!match?.[1]) {
      throw new AppError(ERROR_CODES.AUTH_HEADER_INVALID);
    }

    const apiKey = await authorizationService.getByKey(match[1]);

    if (apiKey.status !== "active") {
      throw new AppError(ERROR_CODES.API_KEY_REVOKED);
    }

    req.apiKey = apiKey;

    next();
  } catch (error: unknown) {
    next(error);
  }
}
