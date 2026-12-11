import type { QueryFilter, Types } from "mongoose";

import { config } from "@authcore/config";

import { mapDatabaseError } from "../../db/database-error.utils.js";
import SessionModel, { type SessionDoc } from "../../db/models/session.model.js";
import { toObjectId } from "../../db/object-id.utils.js";
import { buildPaginatedResult, clampPaginationLimit } from "../../db/pagination.utils.js";
import { AppError } from "../../errors/app-error.js";
import { ERROR_CODES } from "../../errors/error-codes.js";
import {
  asMemberId,
  asOrganizationId,
  asSessionId,
  asUserId,
  type Device,
  type FindManyOptions,
  type MemberId,
  type OrganizationId,
  type PaginatedResult,
  type Session,
  type SessionId,
  type UserId,
} from "../../types/index.js";
import { getDurationMs, getExpiryTime } from "../../utils/time.utils.js";
import type { FindUserAllSessionType } from "./auth.types.js";

type SessionIdProjection = {
  _id: Types.ObjectId;
};

export type CreateSessionRecordInput = {
  userId: UserId;
  memberId: MemberId;
  organizationId: OrganizationId;
  device: Device;
  expiresAt?: Date;
};

export type SessionValidationSnapshot = Pick<
  Session,
  "id" | "userId" | "memberId" | "organizationId" | "lastUsedAt" | "expiresAt"
>;

export type ExtendSessionInput = {
  expiresAt: Date;
};

export type ListSessionsOptions = FindManyOptions & {
  sortOrder?: "asc" | "desc";
};

export type RevokedSessionsResult = {
  count: number;
  sessionIds: SessionId[];
};

const DEFAULT_TOUCH_THROTTLE_MS = 60_000;

export class SessionService {
  async create(data: CreateSessionRecordInput): Promise<Session> {
    const expiresAt = data.expiresAt ?? getExpiryTime(config.auth.sessionExpiry);

    try {
      const created = await SessionModel.create({
        userId: toObjectId(data.userId),
        organizationId: toObjectId(data.organizationId),
        memberId: toObjectId(data.memberId),
        device: data.device,
        expiresAt,
      });

      return this.toSession(created.toObject());
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async getById(sessionId: SessionId): Promise<Session> {
    const session = await this.findById(sessionId);

    if (!session) {
      throw new AppError(ERROR_CODES.AUTH_SESSION_NOT_FOUND);
    }

    return session;
  }

  async findById(sessionId: SessionId): Promise<Session | null> {
    try {
      const record = await SessionModel.findOne({ _id: toObjectId(sessionId) })
        .lean<SessionDoc>()
        .exec();

      return record ? this.toSession(record) : null;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async getActiveSnapshot(
    sessionId: SessionId,
  ): Promise<SessionValidationSnapshot | null> {
    try {
      const now = new Date();
      const record = await SessionModel.findOne({
        _id: toObjectId(sessionId),
        revokedAt: { $exists: false },
        expiresAt: { $gt: now },
      })
        .select("_id userId memberId organizationId lastUsedAt expiresAt")
        .lean<
          Pick<
            SessionDoc,
            "_id" | "userId" | "memberId" | "organizationId" | "lastUsedAt" | "expiresAt"
          >
        >()
        .exec();

      if (!record) {
        return null;
      }

      return {
        id: asSessionId(record._id.toString()),
        userId: asUserId(record.userId.toString()),
        memberId: asMemberId(record.memberId.toString()),
        organizationId: asOrganizationId(record.organizationId.toString()),
        lastUsedAt: record.lastUsedAt,
        expiresAt: record.expiresAt,
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async listByUser(
    data: FindUserAllSessionType,
    options?: ListSessionsOptions,
  ): Promise<PaginatedResult<Session>> {
    try {
      const limit = clampPaginationLimit(options, 50);
      const sortDirection = options?.sortOrder === "desc" ? -1 : 1;

      const filter: QueryFilter<SessionDoc> = {
        userId: toObjectId(data.userId),
      };

      if (data.organizationId) {
        filter.organizationId = toObjectId(data.organizationId);
      }

      if (data.activeOnly) {
        filter.revokedAt = { $exists: false };
        filter.expiresAt = { $gt: new Date() };
      }

      if (options?.cursor) {
        filter._id =
          sortDirection === -1
            ? { $lt: toObjectId(options.cursor) }
            : { $gt: toObjectId(options.cursor) };
      }

      const records = await SessionModel.find(filter)
        .sort({ _id: sortDirection })
        .limit(limit + 1)
        .lean<SessionDoc[]>()
        .exec();

      return buildPaginatedResult(records, limit, record => this.toSession(record));
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async countActiveByUser(
    userId: UserId,
    organizationId?: OrganizationId,
  ): Promise<number> {
    try {
      const filter: QueryFilter<SessionDoc> = {
        userId: toObjectId(userId),
        revokedAt: { $exists: false },
        expiresAt: { $gt: new Date() },
      };

      if (organizationId) {
        filter.organizationId = toObjectId(organizationId);
      }

      return await SessionModel.countDocuments(filter).exec();
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async touch(
    sessionId: SessionId,
    throttleMs = DEFAULT_TOUCH_THROTTLE_MS,
  ): Promise<boolean> {
    try {
      const now = new Date();
      const filter: QueryFilter<SessionDoc> = {
        _id: toObjectId(sessionId),
        revokedAt: { $exists: false },
        expiresAt: { $gt: now },
      };

      if (throttleMs > 0) {
        const cutoff = new Date(now.getTime() - throttleMs);
        filter.$or = [
          { lastUsedAt: { $lte: cutoff } },
          { lastUsedAt: { $exists: false } },
        ];
      }

      const result = await SessionModel.updateOne(filter, {
        $set: { lastUsedAt: now },
      }).exec();

      return result.modifiedCount > 0;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async touchAndValidateForRefresh(
    sessionId: SessionId,
    now = new Date(),
  ): Promise<Session> {
    let activeRecord: SessionDoc | null;
    try {
      activeRecord = await SessionModel.findOneAndUpdate(
        {
          _id: toObjectId(sessionId),
          revokedAt: { $exists: false },
          expiresAt: { $gt: now },
        },
        {
          $set: { lastUsedAt: now },
        },
        {
          returnDocument: "after",
        },
      )
        .lean<SessionDoc>()
        .exec();
    } catch (error) {
      throw mapDatabaseError(error);
    }

    if (activeRecord) {
      return this.toSession(activeRecord);
    }

    const existing = await this.findById(sessionId);
    if (!existing) {
      throw new AppError(ERROR_CODES.AUTH_SESSION_NOT_FOUND);
    }

    if (existing.revokedAt) {
      throw new AppError(ERROR_CODES.AUTH_SESSION_REVOKED);
    }

    throw new AppError(ERROR_CODES.AUTH_SESSION_EXPIRED);
  }

  async updateDevice(
    sessionId: SessionId,
    userId: UserId,
    device: Device,
  ): Promise<Session> {
    try {
      const now = new Date();
      const session = await SessionModel.findOneAndUpdate(
        {
          _id: toObjectId(sessionId),
          userId: toObjectId(userId),
          revokedAt: { $exists: false },
          expiresAt: { $gt: now },
        },
        { $set: { device, lastUsedAt: now } },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .lean<SessionDoc>()
        .exec();

      if (!session) {
        throw new AppError(ERROR_CODES.AUTH_SESSION_NOT_FOUND);
      }

      return this.toSession(session);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async extend(
    sessionId: SessionId,
    userId: UserId,
    data: ExtendSessionInput,
  ): Promise<Session> {
    const now = new Date();
    const maxExpiresAt = new Date(
      now.getTime() + getDurationMs(config.auth.sessionExpiry),
    );

    if (data.expiresAt <= now || data.expiresAt > maxExpiresAt) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED);
    }

    try {
      const session = await SessionModel.findOneAndUpdate(
        {
          _id: toObjectId(sessionId),
          userId: toObjectId(userId),
          revokedAt: { $exists: false },
          expiresAt: { $gt: now },
        },
        { $set: { expiresAt: data.expiresAt } },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .lean<SessionDoc>()
        .exec();

      if (!session) {
        throw new AppError(ERROR_CODES.AUTH_SESSION_NOT_FOUND);
      }

      return this.toSession(session);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async revoke(sessionId: SessionId, userId: UserId, reason?: string): Promise<Session> {
    try {
      const now = new Date();
      const session = await SessionModel.findOneAndUpdate(
        {
          _id: toObjectId(sessionId),
          userId: toObjectId(userId),
          revokedAt: { $exists: false },
        },
        { $set: this.buildRevokeUpdate(reason, now) },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .lean<SessionDoc>()
        .exec();

      if (!session) {
        throw new AppError(ERROR_CODES.AUTH_SESSION_NOT_FOUND);
      }

      return this.toSession(session);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async revokeSystem(
    sessionId: SessionId,
    reason?: string,
    now = new Date(),
  ): Promise<boolean> {
    try {
      const result = await SessionModel.updateOne(
        {
          _id: toObjectId(sessionId),
          revokedAt: { $exists: false },
        },
        {
          $set: this.buildRevokeUpdate(reason, now),
        },
      ).exec();

      return result.modifiedCount > 0;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async revokeAllForUser(
    userId: UserId,
    organizationId?: OrganizationId,
    reason?: string,
  ): Promise<RevokedSessionsResult> {
    try {
      const filter: QueryFilter<SessionDoc> = {
        userId: toObjectId(userId),
        revokedAt: { $exists: false },
      };

      if (organizationId) {
        filter.organizationId = toObjectId(organizationId);
      }

      return await this.revokeMatchingSessions(filter, reason);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async revokeOthersForUser(
    sessionId: SessionId,
    userId: UserId,
    organizationId: OrganizationId,
    reason?: string,
  ): Promise<RevokedSessionsResult> {
    try {
      const now = new Date();
      const currentSessionExists = await SessionModel.exists({
        _id: toObjectId(sessionId),
        userId: toObjectId(userId),
        organizationId: toObjectId(organizationId),
        revokedAt: { $exists: false },
        expiresAt: { $gt: now },
      }).exec();

      if (!currentSessionExists) {
        throw new AppError(ERROR_CODES.AUTH_SESSION_NOT_FOUND);
      }

      return await this.revokeMatchingSessions(
        {
          userId: toObjectId(userId),
          organizationId: toObjectId(organizationId),
          _id: { $ne: toObjectId(sessionId) },
          revokedAt: { $exists: false },
        },
        reason,
        now,
      );
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async revokeForOrganization(
    organizationId: OrganizationId,
    reason?: string,
  ): Promise<RevokedSessionsResult> {
    try {
      return await this.revokeMatchingSessions(
        {
          organizationId: toObjectId(organizationId),
          revokedAt: { $exists: false },
        },
        reason,
      );
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async deleteSystem(sessionId: SessionId): Promise<void> {
    try {
      await SessionModel.deleteOne({ _id: toObjectId(sessionId) }).exec();
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  private async revokeMatchingSessions(
    filter: QueryFilter<SessionDoc>,
    reason?: string,
    now = new Date(),
  ): Promise<RevokedSessionsResult> {
    const matchingSessions = await SessionModel.find(filter)
      .select("_id")
      .lean<SessionIdProjection[]>()
      .exec();

    if (matchingSessions.length === 0) {
      return {
        count: 0,
        sessionIds: [],
      };
    }

    const objectIds = matchingSessions.map(session => session._id);
    const result = await SessionModel.updateMany(
      {
        _id: { $in: objectIds },
        revokedAt: { $exists: false },
      },
      {
        $set: this.buildRevokeUpdate(reason, now),
      },
    ).exec();

    return {
      count: result.modifiedCount,
      sessionIds: objectIds.map(id => asSessionId(id.toString())),
    };
  }

  private buildRevokeUpdate(reason?: string, revokedAt = new Date()) {
    return {
      revokedAt,
      ...(reason !== undefined && { revokedReason: reason }),
    };
  }

  private toSession(record: SessionDoc): Session {
    return {
      id: asSessionId(record._id.toString()),
      userId: asUserId(record.userId.toString()),
      memberId: asMemberId(record.memberId.toString()),
      organizationId: asOrganizationId(record.organizationId.toString()),
      device: record.device,
      lastUsedAt: record.lastUsedAt,
      expiresAt: record.expiresAt,
      ...(record.revokedAt && {
        revokedAt: record.revokedAt,
      }),
      ...(record.revokedReason && {
        revokedReason: record.revokedReason,
      }),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }
}
