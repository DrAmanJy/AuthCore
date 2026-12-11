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
