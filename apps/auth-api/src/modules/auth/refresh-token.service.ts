import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Types } from "mongoose";

import { config } from "@authcore/config";

import { mapDatabaseError } from "../../db/database-error.utils.js";
import { RefreshTokenModel } from "../../db/models/refresh-token.model.js";
import { toObjectId } from "../../db/object-id.utils.js";
import { buildPaginatedResult, clampPaginationLimit } from "../../db/pagination.utils.js";
import { AppError } from "../../errors/app-error.js";
import {
  asRefreshToken,
  asRefreshTokenHash,
  asRefreshTokenId,
  asSessionId,
  asTokenFamilyId,
  type FindManyOptions,
  type PaginatedResult,
  type RefreshToken,
  type RefreshTokenHash,
  type RefreshTokenId,
  type RefreshTokenRecord,
  type SessionId,
  type TokenFamilyId,
} from "../../types/index.js";
import { hashString } from "../../utils/hashString.js";
import { getExpiryTime } from "../../utils/time.utils.js";

type MongoRefreshTokenRecord = {
  _id: Types.ObjectId;
  sessionId: Types.ObjectId;
  tokenHash: string;
  tokenFamilyId: string;
  parentTokenId?: Types.ObjectId | null;
  expiresAt: Date;
  usedAt?: Date | null;
  revokedAt?: Date | null;
  reuseDetected: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type SessionRefreshTokenSummary = Omit<RefreshTokenRecord, "tokenHash">;

export type IssuedRefreshToken = {
  refreshToken: RefreshToken;
  record: RefreshTokenRecord;
};

export type ConsumeRefreshTokenResult =
  | {
      status: "success";
      token: RefreshTokenRecord;
    }
  | {
      status: "reuse_detected";
      token: RefreshTokenRecord;
    }
  | {
      status: "revoked" | "expired" | "invalid";
    };

export type ListRefreshTokensOptions = Partial<FindManyOptions> & {
  activeOnly?: boolean;
  sortOrder?: "asc" | "desc";
};

export class RefreshTokenService {
  async issueInitial(params: {
    sessionId: SessionId;
    sessionExpiresAt: Date;
  }): Promise<IssuedRefreshToken> {
    const { refreshToken, refreshTokenHash } = this.generateToken();
    const tokenFamilyId = asTokenFamilyId(randomUUID());
    const expiresAt = this.getRefreshTokenExpiry(params.sessionExpiresAt);

    try {
      const created = await RefreshTokenModel.create({
        sessionId: toObjectId(params.sessionId),
        tokenHash: refreshTokenHash,
        tokenFamilyId,
        expiresAt,
      });

      return {
        refreshToken,
        record: this.toRefreshTokenRecord(created.toObject()),
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async issueReplacement(params: {
    sessionId: SessionId;
    parentTokenId: RefreshTokenId;
    tokenFamilyId: TokenFamilyId;
    sessionExpiresAt: Date;
  }): Promise<IssuedRefreshToken> {
    const { refreshToken, refreshTokenHash } = this.generateToken();
    const expiresAt = this.getRefreshTokenExpiry(params.sessionExpiresAt);

    try {
      const created = await RefreshTokenModel.create({
        sessionId: toObjectId(params.sessionId),
        parentTokenId: toObjectId(params.parentTokenId),
        tokenFamilyId: params.tokenFamilyId,
        tokenHash: refreshTokenHash,
        expiresAt,
      });

      return {
        refreshToken,
        record: this.toRefreshTokenRecord(created.toObject()),
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async consume(
    refreshToken: RefreshToken,
    now = new Date(),
  ): Promise<ConsumeRefreshTokenResult> {
    const [primaryHash, legacyHash] = this.getLookupTokenHashes(refreshToken);
    const tokenHashFilter: string | { $in: string[] } = legacyHash
      ? { $in: [primaryHash, legacyHash] }
      : primaryHash;

    let consumed: MongoRefreshTokenRecord | null;
    try {
      consumed = await RefreshTokenModel.findOneAndUpdate(
        {
          tokenHash: tokenHashFilter,
          usedAt: null,
          revokedAt: null,
          expiresAt: { $gt: now },
        },
        {
          $set: { usedAt: now },
        },
        {
          returnDocument: "after",
        },
      )
        .lean<MongoRefreshTokenRecord>()
        .exec();
    } catch (error) {
      throw mapDatabaseError(error);
    }

    if (consumed) {
      return {
        status: "success",
        token: this.toRefreshTokenRecord(consumed),
      };
    }

    let existing: MongoRefreshTokenRecord | null;
    try {
      existing = await RefreshTokenModel.findOne({ tokenHash: tokenHashFilter })
        .lean<MongoRefreshTokenRecord>()
        .exec();
    } catch (error) {
      throw mapDatabaseError(error);
    }

    if (!existing) {
      return { status: "invalid" };
    }

    if (existing.revokedAt) {
      return { status: "revoked" };
    }

    if (existing.usedAt) {
      return {
        status: "reuse_detected",
        token: this.toRefreshTokenRecord(existing),
      };
    }

    if (existing.expiresAt <= now) {
      return { status: "expired" };
    }

    return { status: "invalid" };
  }

  async revokeBySessionIds(sessionIds: SessionId[], now = new Date()): Promise<number> {
    if (sessionIds.length === 0) {
      return 0;
    }

    try {
      const objectIds = sessionIds.map(toObjectId);
      const result = await RefreshTokenModel.updateMany(
        {
          sessionId: objectIds.length === 1 ? objectIds[0] : { $in: objectIds },
          revokedAt: null,
        },
        {
          $set: { revokedAt: now },
        },
      ).exec();

      return result.modifiedCount;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async revokeFamily(tokenFamilyId: TokenFamilyId, now = new Date()): Promise<number> {
    try {
      const result = await RefreshTokenModel.updateMany(
        {
          tokenFamilyId,
          revokedAt: null,
        },
        {
          $set: { revokedAt: now },
        },
      ).exec();

      return result.modifiedCount;
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  async markReuseDetected(tokenId: RefreshTokenId): Promise<void> {
    try {
      await RefreshTokenModel.updateOne(
        { _id: toObjectId(tokenId) },
        { $set: { reuseDetected: true } },
      ).exec();
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async listBySession(
    sessionId: SessionId,
    options?: ListRefreshTokensOptions,
  ): Promise<PaginatedResult<SessionRefreshTokenSummary>> {
    try {
      const limit = clampPaginationLimit(
        options?.limit !== undefined ? { limit: options.limit } : undefined,
        20,
      );
      const sortDirection = options?.sortOrder === "asc" ? 1 : -1;

      const filter: Record<string, unknown> = {
        sessionId: toObjectId(sessionId),
      };

      if (options?.activeOnly) {
        filter.revokedAt = null;
        filter.usedAt = null;
        filter.expiresAt = { $gt: new Date() };
      }

      if (options?.cursor) {
        filter._id =
          sortDirection === -1
            ? { $lt: toObjectId(options.cursor) }
            : { $gt: toObjectId(options.cursor) };
      }

      const records = await RefreshTokenModel.find(filter)
        .select("-tokenHash")
        .sort({ _id: sortDirection })
        .limit(limit + 1)
        .lean<Omit<MongoRefreshTokenRecord, "tokenHash">[]>()
        .exec();

      return buildPaginatedResult(records, limit, record => ({
        id: asRefreshTokenId(record._id.toString()),
        sessionId: asSessionId(record.sessionId.toString()),
        tokenFamilyId: asTokenFamilyId(record.tokenFamilyId),
        ...(record.parentTokenId && {
          parentTokenId: asRefreshTokenId(record.parentTokenId.toString()),
        }),
        ...(record.usedAt && { usedAt: record.usedAt }),
        ...(record.revokedAt && { revokedAt: record.revokedAt }),
        expiresAt: record.expiresAt,
        reuseDetected: record.reuseDetected,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      }));
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  private generateToken(): {
    refreshToken: RefreshToken;
    refreshTokenHash: RefreshTokenHash;
  } {
    const refreshToken = asRefreshToken(randomBytes(64).toString("base64url"));
    const refreshTokenHash = this.hashToken(refreshToken);

    return {
      refreshToken,
      refreshTokenHash,
    };
  }

  private hashToken(refreshToken: RefreshToken): RefreshTokenHash {
    return asRefreshTokenHash(hashString(refreshToken));
  }

  private getLookupTokenHashes(refreshToken: RefreshToken): [string] | [string, string] {
    const hmacHash = this.hashToken(refreshToken);
    const legacySha256Hash = createHash("sha256").update(refreshToken).digest("hex");

    return hmacHash === legacySha256Hash ? [hmacHash] : [hmacHash, legacySha256Hash];
  }

  private getRefreshTokenExpiry(sessionExpiresAt: Date): Date {
    return new Date(
      Math.min(
        getExpiryTime(config.auth.refreshTokenExpiry).getTime(),
        sessionExpiresAt.getTime(),
      ),
    );
  }

  private toRefreshTokenRecord(record: MongoRefreshTokenRecord): RefreshTokenRecord {
    return {
      id: asRefreshTokenId(record._id.toString()),
      sessionId: asSessionId(record.sessionId.toString()),
      tokenHash: asRefreshTokenHash(record.tokenHash),
      tokenFamilyId: asTokenFamilyId(record.tokenFamilyId),
      ...(record.parentTokenId && {
        parentTokenId: asRefreshTokenId(record.parentTokenId.toString()),
      }),
      ...(record.usedAt && { usedAt: record.usedAt }),
      ...(record.revokedAt && { revokedAt: record.revokedAt }),
      expiresAt: record.expiresAt,
      reuseDetected: record.reuseDetected,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }
}
