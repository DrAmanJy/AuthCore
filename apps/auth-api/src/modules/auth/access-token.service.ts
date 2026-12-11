import jwt from "jsonwebtoken";

import { config } from "@authcore/config";
import { accessTokenClaimsSchema } from "@authcore/contracts";

import { AppError } from "../../errors/app-error.js";
import { ERROR_CODES } from "../../errors/error-codes.js";
import {
  asMemberId,
  asOrganizationId,
  asSessionId,
  asUserId,
  type OrganizationId,
} from "../../types/index.js";
import type { AccessTokenPayload } from "./auth.types.js";

export class AccessTokenService {
  sign(payload: AccessTokenPayload): string {
    return jwt.sign(payload, config.auth.jwtPrivateKey, {
      algorithm: "RS256",
      expiresIn: config.auth.accessTokenExpiry,
      keyid: config.auth.jwtKeyId,
      issuer: config.auth.jwtIssuer,
      audience: payload.orgId,
    });
  }

  verify(token: string, organizationId: OrganizationId): AccessTokenPayload {
    return this.verifyInternal(token, organizationId);
  }

  verifyBearer(token: string): AccessTokenPayload {
    return this.verifyInternal(token);
  }

  private verifyInternal(
    token: string,
    expectedOrganizationId?: OrganizationId,
  ): AccessTokenPayload {
    let decoded: jwt.Jwt;

    try {
      decoded = jwt.verify(token, config.auth.jwtPublicKey, {
        algorithms: ["RS256"],
        issuer: config.auth.jwtIssuer,
        ...(expectedOrganizationId !== undefined && { audience: expectedOrganizationId }),
        complete: true,
      });
    } catch (error) {
      if (error instanceof jwt.TokenExpiredError) {
        throw new AppError(ERROR_CODES.AUTH_TOKEN_EXPIRED, { cause: error });
      }

      throw new AppError(ERROR_CODES.AUTH_INVALID_TOKEN, { cause: error });
    }

    if (decoded.header.alg !== "RS256" || decoded.header.kid !== config.auth.jwtKeyId) {
      throw new AppError(ERROR_CODES.AUTH_INVALID_TOKEN);
    }

    const parsed = accessTokenClaimsSchema.safeParse(decoded.payload);
    if (!parsed.success) {
      throw new AppError(ERROR_CODES.AUTH_INVALID_TOKEN);
    }

    const claims = parsed.data;
    if (claims.aud !== claims.orgId) {
      throw new AppError(ERROR_CODES.AUTH_INVALID_TOKEN);
    }

    return {
      sub: asUserId(claims.sub),
      sid: asSessionId(claims.sid),
      orgId: asOrganizationId(claims.orgId),
      memberId: asMemberId(claims.memberId),
      jti: claims.jti,
      type: "access",
      permissions: claims.permissions,
      ...(claims.isOwner !== undefined && { isOwner: claims.isOwner }),
    };
  }
}
