import { createHash, randomBytes, randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import type { QueryFilter, Types } from "mongoose";

import { config } from "@authcore/config";
import { SYSTEM_PERMISSIONS } from "@authcore/contracts";

import { mapDatabaseError } from "../../db/database-error.utils.js";
import type { MemberStatus } from "../../db/models/member.model.js";
import MemberModel from "../../db/models/member.model.js";
import { RefreshTokenModel } from "../../db/models/refresh-token.model.js";
import { RoleModel } from "../../db/models/role.model.js";
import SessionModel, { type ISession } from "../../db/models/session.model.js";
import { toObjectId } from "../../db/object-id.utils.js";
import { buildPaginatedResult, clampPaginationLimit } from "../../db/pagination.utils.js";
import { AppError } from "../../errors/app-error.js";
import { ERROR_CODES } from "../../errors/error-codes.js";
import {
  asOrganizationId,
  asRefreshToken,
  asRefreshTokenHash,
  asRefreshTokenId,
  asSessionId,
  asTokenFamilyId,
  asUserId,
  type ActorId,
  type FindManyOptions,
  type OrganizationId,
  type PaginatedResult,
  type RefreshToken,
  type RefreshTokenHash,
  type RefreshTokenId,
  type RefreshTokenRecord,
  type Session,
  type SessionId,
  type UpdateSessionData,
  type UserId,
} from "../../types/index.js";
import { getExpiryTime } from "../../utils/time.utils.js";
import type {
  AccessTokenPayload,
  CreateSessionResult,
  CreateSessionType,
  FindUserAllSessionType,
} from "./auth.types.js";

type MongoSessionRecord = {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  organizationId: Types.ObjectId;
  device: ISession["device"];
  lastUsedAt: Date;
  expiresAt: Date;
  revokedAt?: Date;
  revokedReason?: string;
  createdAt: Date;
  updatedAt: Date;
};

type MongoRefreshTokenRecord = {
  _id: Types.ObjectId;
  sessionId: Types.ObjectId;
  tokenHash: string;
  tokenFamilyId: string;
  parentTokenId?: Types.ObjectId;
  expiresAt: Date;
  usedAt?: Date;
  revokedAt?: Date;
  reuseDetected: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export class SessionService {
  async getUserPermissions(
    organizationId: OrganizationId,
    userId: UserId,
  ): Promise<{ permissions: string[]; isOwner: boolean }> {
    try {
      const member = await MemberModel.findOne({
        organizationId: toObjectId(organizationId),
        userId: toObjectId(userId),
        deletedAt: { $exists: false },
      })
        .select("status isOwner roleId")
        .lean<{
          status: MemberStatus;
          isOwner: boolean;
          roleId: Types.ObjectId;
        }>()
        .exec();

      if (member?.status !== "active") {
        return { permissions: [], isOwner: false };
      }

      if (member.isOwner) {
        return { permissions: Object.values(SYSTEM_PERMISSIONS), isOwner: true };
      }

      const role = await RoleModel.findOne({
        _id: member.roleId,
        organizationId: toObjectId(organizationId),
        deletedAt: { $exists: false },
      })
        .populate({ path: "permissionIds", select: "key" })
        .lean<{ permissionIds: Array<{ key: string }> }>()
        .exec();

      return {
        permissions: role?.permissionIds.map(({ key }) => key) ?? [],
        isOwner: false,
      };
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  async createSession(data: CreateSessionType): Promise<CreateSessionResult> {
    const { refreshToken, refreshTokenHash } = this.generateRefreshToken();
    const sessionExpiresAt = getExpiryTime(config.auth.sessionExpiry);

    let session: Session;
    try {
      const createdSession = await SessionModel.create({
        userId: toObjectId(data.userId),
        organizationId: toObjectId(data.organizationId),
        device: data.device,
        expiresAt: sessionExpiresAt,
      });

      session = this.toSessionType(createdSession.toObject());

      const tokenFamilyId = asTokenFamilyId(randomUUID());
      const refreshTokenExpiresAt = this.getRefreshTokenExpiry(session.expiresAt);

      await RefreshTokenModel.create({
        sessionId: toObjectId(session.id),
        tokenHash: refreshTokenHash,
        tokenFamilyId,
        expiresAt: refreshTokenExpiresAt,
      });
    } catch (error) {
      throw mapDatabaseError(error);
    }

    let permissions = data.permissions;
    let isOwner = data.isOwner;

    if (!permissions || isOwner === undefined) {
      const resolved = await this.getUserPermissions(data.organizationId, data.userId);
      permissions = permissions ?? resolved.permissions;
      isOwner = isOwner ?? resolved.isOwner;
    }

    const accessToken = this.generateAccessToken({
      sub: session.userId,
      sid: session.id,
      orgId: session.organizationId,
      jti: randomUUID(),
      type: "access",
      permissions,
      isOwner,
    });

    return {
      refreshToken,
      accessToken,
    };
  }

  async getSessionById(sessionId: SessionId): Promise<Session | null> {
    const session = await this.findSessionById(sessionId);

    return this.assertSession(session);
  }

  async getPaginatedUserSessions(params: {
    userId: UserId;
    organizationId: OrganizationId;
    limit?: number;
    skip?: number;
  }): Promise<PaginatedResult<Session>> {
    return this.getUserSessions(
      {
        userId: params.userId,
        organizationId: params.organizationId,
        activeOnly: true,
      },
      params.limit ? { limit: params.limit } : undefined,
    );
  }

  async getUserSessions(
    data: FindUserAllSessionType,
    options?: FindManyOptions,
  ): Promise<PaginatedResult<Session>> {
    try {
      const limit = clampPaginationLimit(options, 50);

      const filter: QueryFilter<ISession> = {
        userId: toObjectId(data.userId),
        organizationId: toObjectId(data.organizationId),
      };

      if (data.activeOnly) {
        filter.revokedAt = { $exists: false };
        filter.expiresAt = { $gt: new Date() };
      }

      if (options?.cursor) {
        filter._id = { $gt: toObjectId(options.cursor) };
      }

      const records = await SessionModel.find(filter)
        .sort({ _id: 1 })
        .limit(limit + 1)
        .lean<MongoSessionRecord[]>()
        .exec();

      return buildPaginatedResult(records, limit, record => this.toSessionType(record));
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  async updateSession(sessionId: SessionId, data: UpdateSessionData): Promise<Session> {
    try {
      const record = await SessionModel.findByIdAndUpdate(
        toObjectId(sessionId),
        { $set: data },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .lean<MongoSessionRecord>()
        .exec();

      return this.assertSession(record ? this.toSessionType(record) : null);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async revokeSession(sessionId: SessionId, actorId: ActorId): Promise<Session> {
    try {
      const record = await SessionModel.findOneAndUpdate(
        {
          _id: toObjectId(sessionId),
          userId: toObjectId(actorId),
          revokedAt: { $exists: false },
        },
        { $set: this.buildRevokeUpdate() },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .lean<MongoSessionRecord>()
        .exec();

      return this.assertSession(record ? this.toSessionType(record) : null);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async revokeAllUserSessions(
    userId: UserId,
    organizationId?: OrganizationId,
    reason?: string,
  ): Promise<number> {
    try {
      const filter: QueryFilter<ISession> = {
        userId: toObjectId(userId),
        revokedAt: { $exists: false },
      };

      if (organizationId) {
        filter.organizationId = toObjectId(organizationId);
      }

      const result = await SessionModel.updateMany(filter, {
        $set: this.buildRevokeUpdate(reason),
      }).exec();

      return result.modifiedCount;
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  async revokeAllExceptCurrent(
    sessionId: SessionId,
    userId: UserId,
    organizationId: OrganizationId,
    reason?: string,
  ): Promise<number> {
    try {
      const result = await SessionModel.updateMany(
        {
          userId: toObjectId(userId),
          organizationId: toObjectId(organizationId),
          _id: { $ne: toObjectId(sessionId) },
          revokedAt: { $exists: false },
        },
        {
          $set: this.buildRevokeUpdate(reason),
        },
      ).exec();

      return result.modifiedCount;
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  async rotateRefreshToken(refreshToken: RefreshToken): Promise<CreateSessionResult> {
    const refreshTokenHash = this.hashRefreshToken(refreshToken);

    let currentRefreshTokenRecord: MongoRefreshTokenRecord | null;
    try {
      currentRefreshTokenRecord = await RefreshTokenModel.findOne({
        tokenHash: refreshTokenHash,
      })
        .lean<MongoRefreshTokenRecord>()
        .exec();
    } catch (error) {
      throw mapDatabaseError(error);
    }

    if (!currentRefreshTokenRecord) {
      throw new AppError(ERROR_CODES.AUTH_INVALID_REFRESH_TOKEN);
    }

    const currentRefreshToken = this.toRefreshTokenRecord(currentRefreshTokenRecord);
    const now = new Date();

    if (currentRefreshToken.revokedAt || currentRefreshToken.expiresAt <= now) {
      throw new AppError(ERROR_CODES.AUTH_INVALID_REFRESH_TOKEN);
    }

    const session = await this.findSessionById(currentRefreshToken.sessionId);

    if (!session) {
      throw new AppError(ERROR_CODES.AUTH_SESSION_NOT_FOUND);
    }

    if (session.revokedAt) {
      throw new AppError(ERROR_CODES.AUTH_SESSION_REVOKED);
    }

    if (session.expiresAt <= now) {
      throw new AppError(ERROR_CODES.AUTH_SESSION_EXPIRED);
    }

    const consumedToken = await this.consumeRefreshTokenIfUnused(
      currentRefreshToken.id,
      now,
    );

    if (!consumedToken) {
      throw new AppError(ERROR_CODES.AUTH_INVALID_REFRESH_TOKEN);
    }

    const { refreshToken: newRefreshToken, refreshTokenHash: newRefreshTokenHash } =
      this.generateRefreshToken();

    const refreshTokenExpiresAt = this.getRefreshTokenExpiry(session.expiresAt);

    const { permissions, isOwner } = await this.getUserPermissions(
      session.organizationId,
      session.userId,
    );

    try {
      await RefreshTokenModel.create({
        sessionId: toObjectId(session.id),
        parentTokenId: toObjectId(consumedToken.id),
        tokenFamilyId: consumedToken.tokenFamilyId,
        tokenHash: newRefreshTokenHash,
        expiresAt: refreshTokenExpiresAt,
      });
    } catch (error) {
      throw mapDatabaseError(error);
    }

    const accessToken = this.generateAccessToken({
      sub: session.userId,
      sid: session.id,
      orgId: session.organizationId,
      jti: randomUUID(),
      type: "access",
      permissions,
      isOwner,
    });

    return {
      refreshToken: newRefreshToken,
      accessToken,
    };
  }

  async validateSession(sessionId: SessionId): Promise<boolean> {
    const session = await this.findSessionById(sessionId);

    if (!session) {
      return false;
    }

    return !session.revokedAt && session.expiresAt > new Date();
  }

  private async findSessionById(sessionId: SessionId): Promise<Session | null> {
    try {
      const record = await SessionModel.findOne({ _id: toObjectId(sessionId) })
        .lean<MongoSessionRecord>()
        .exec();

      return record ? this.toSessionType(record) : null;
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  private async consumeRefreshTokenIfUnused(
    refreshTokenId: RefreshTokenId,
    consumedAt: Date,
  ): Promise<RefreshTokenRecord | null> {
    try {
      const record = await RefreshTokenModel.findOneAndUpdate(
        {
          _id: toObjectId(refreshTokenId),
          usedAt: { $eq: null },
          revokedAt: { $eq: null },
          expiresAt: { $gt: consumedAt },
        },
        {
          $set: { usedAt: consumedAt },
        },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .lean<MongoRefreshTokenRecord>()
        .exec();

      return record ? this.toRefreshTokenRecord(record) : null;
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  private buildRevokeUpdate(reason?: string) {
    return {
      revokedAt: new Date(),
      ...(reason !== undefined && { revokedReason: reason }),
    };
  }

  private generateAccessToken(payload: AccessTokenPayload): string {
    return jwt.sign(payload, config.auth.jwtPrivateKey, {
      algorithm: "RS256",
      expiresIn: config.auth.accessTokenExpiry,
      keyid: config.auth.jwtKeyId,
      issuer: config.auth.jwtIssuer,
      audience: payload.orgId,
    });
  }

  private verifyAccessToken(
    accessToken: string,
    organizationId: OrganizationId,
  ): AccessTokenPayload {
    try {
      return jwt.verify(accessToken, config.auth.jwtPublicKey, {
        algorithms: ["RS256"],
        issuer: config.auth.jwtIssuer,
        audience: organizationId,
      }) as AccessTokenPayload;
    } catch (error) {
      if (error instanceof jwt.TokenExpiredError) {
        throw new AppError(ERROR_CODES.AUTH_TOKEN_EXPIRED, {
          cause: error,
        });
      }

      throw new AppError(ERROR_CODES.AUTH_INVALID_TOKEN, {
        cause: error,
      });
    }
  }

  private assertSession(session: Session | null): Session {
    if (!session) {
      throw new AppError(ERROR_CODES.AUTH_SESSION_NOT_FOUND);
    }

    return session;
  }

  private getRefreshTokenExpiry(sessionExpiresAt: Date): Date {
    return new Date(
      Math.min(
        getExpiryTime(config.auth.refreshTokenExpiry).getTime(),
        sessionExpiresAt.getTime(),
      ),
    );
  }

  private generateRefreshToken(): {
    refreshToken: RefreshToken;
    refreshTokenHash: RefreshTokenHash;
  } {
    const refreshToken = asRefreshToken(randomBytes(64).toString("base64url"));
    const refreshTokenHash = this.hashRefreshToken(refreshToken);

    return {
      refreshToken,
      refreshTokenHash,
    };
  }

  private hashRefreshToken(refreshToken: RefreshToken): RefreshTokenHash {
    return asRefreshTokenHash(createHash("sha256").update(refreshToken).digest("hex"));
  }

  private toSessionType(record: MongoSessionRecord): Session {
    return {
      id: asSessionId(record._id.toString()),
      userId: asUserId(record.userId.toString()),
      organizationId: asOrganizationId(record.organizationId.toString()),
      device: record.device,
      lastUsedAt: record.lastUsedAt,
      expiresAt: record.expiresAt,
      ...(record.revokedAt !== undefined && {
        revokedAt: record.revokedAt,
      }),
      ...(record.revokedReason !== undefined && {
        revokedReason: record.revokedReason,
      }),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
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
