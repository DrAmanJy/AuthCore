import { randomBytes } from "node:crypto";
import type { QueryFilter, Types } from "mongoose";

import { mapDatabaseError } from "../../../db/database-error.utils.js";
import { ApiKeyModel, type ApiKeyDoc } from "../../../db/models/api-key.model.js";
import { toObjectId } from "../../../db/object-id.utils.js";
import {
  buildPaginatedResult,
  clampPaginationLimit,
} from "../../../db/pagination.utils.js";
import { AppError } from "../../../errors/app-error.js";
import { ERROR_CODES } from "../../../errors/error-codes.js";
import {
  asApiKeyId,
  asKeyHash,
  asOrganizationId,
  asUserId,
  type ActorId,
  type ApiKey,
  type ApiKeyId,
  type FindManyOptions,
  type KeyHash,
  type OrganizationId,
  type PaginatedResult,
} from "../../../types/index.js";
import { hashString } from "../../../utils/hashString.js";

export type ApiKeyDocWithCreatedBy = ApiKeyDoc & {
  _id: Types.ObjectId;
  createdBy: { displayName: string };
};

export class ApiKeyService {
  async getById(params: {
    organizationId: OrganizationId;
    apiKeyId: ApiKeyId;
    actorId?: ActorId;
  }): Promise<ApiKey> {
    const apiKey = await this.findApiKey({
      by: "id",
      apiKeyId: params.apiKeyId,
      organizationId: params.organizationId,
    });

    if (!apiKey) {
      throw new AppError(ERROR_CODES.API_KEY_NOT_FOUND);
    }

    return apiKey;
  }

  async getByKey(params: {
    organizationId: OrganizationId;
    rawKey: string;
    actorId?: ActorId;
  }): Promise<ApiKey> {
    const keyHash = asKeyHash(hashString(params.rawKey));

    const apiKey = await this.findApiKey({
      by: "keyHash",
      keyHash,
      organizationId: params.organizationId,
    });

    if (!apiKey) {
      throw new AppError(ERROR_CODES.API_KEY_NOT_FOUND);
    }

    return apiKey;
  }

  async getAllOrganizationKey(
    params: {
      organizationId: OrganizationId;
      actorId?: ActorId;
    },
    options?: FindManyOptions,
  ): Promise<PaginatedResult<ApiKey>> {
    try {
      const filter: QueryFilter<ApiKeyDoc> = {
        organizationId: toObjectId(params.organizationId),
        deletedAt: { $exists: false },
      };

      const limit = clampPaginationLimit(options);

      if (options?.cursor) {
        filter._id = { $gt: toObjectId(options.cursor) };
      }

      const records = await ApiKeyModel.find(filter)
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .sort({ _id: 1 })
        .limit(limit + 1)
        .lean<ApiKeyDocWithCreatedBy[]>()
        .exec();

      return buildPaginatedResult(records, limit, record => this.toApiKey(record));
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  async create(params: {
    name: string;
    organizationId: OrganizationId;
    actorId: ActorId;
  }): Promise<{ apiKey: ApiKey; key: string }> {
    const key = randomBytes(64).toString("base64url");
    const keyHash = asKeyHash(hashString(key));

    try {
      const created = await ApiKeyModel.create({
        organizationId: toObjectId(params.organizationId),
        name: params.name,
        keyHash,
        createdBy: toObjectId(params.actorId),
        status: "active",
      });

      const populated = await ApiKeyModel.findById(created._id)
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .lean<ApiKeyDocWithCreatedBy>()
        .exec();

      if (!populated) {
        throw new Error("API key was created but could not be retrieved");
      }

      return { apiKey: this.toApiKey(populated), key };
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  async revokeByKey(params: {
    key: string;
    organizationId: OrganizationId;
    actorId?: ActorId;
  }): Promise<ApiKey> {
    const keyHash = asKeyHash(hashString(params.key));

    try {
      const record = await ApiKeyModel.findOneAndUpdate(
        {
          keyHash,
          organizationId: toObjectId(params.organizationId),
          status: "active",
          deletedAt: { $exists: false },
        },
        {
          $set: {
            status: "revoked",
            revokedAt: new Date(),
          },
        },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .lean<ApiKeyDocWithCreatedBy>()
        .exec();

      if (!record) {
        throw new AppError(ERROR_CODES.API_KEY_NOT_FOUND);
      }

      return this.toApiKey(record);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async revokeById(params: {
    apiKeyId: ApiKeyId;
    organizationId: OrganizationId;
    actorId?: ActorId;
  }): Promise<ApiKey> {
    try {
      const record = await ApiKeyModel.findOneAndUpdate(
        {
          _id: toObjectId(params.apiKeyId),
          organizationId: toObjectId(params.organizationId),
          status: "active",
          deletedAt: { $exists: false },
        },
        {
          $set: {
            status: "revoked",
            revokedAt: new Date(),
          },
        },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .lean<ApiKeyDocWithCreatedBy>()
        .exec();

      if (!record) {
        throw new AppError(ERROR_CODES.API_KEY_NOT_FOUND);
      }

      return this.toApiKey(record);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async markUsedById(params: {
    apiKeyId: ApiKeyId;
    organizationId: OrganizationId;
  }): Promise<ApiKey> {
    try {
      const record = await ApiKeyModel.findOneAndUpdate(
        {
          _id: toObjectId(params.apiKeyId),
          organizationId: toObjectId(params.organizationId),
          deletedAt: { $exists: false },
        },
        {
          $set: { lastUsedAt: new Date() },
        },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .lean<ApiKeyDocWithCreatedBy>()
        .exec();

      if (!record) {
        throw new AppError(ERROR_CODES.API_KEY_NOT_FOUND);
      }

      return this.toApiKey(record);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async markUsedByKey(params: {
    key: string;
    organizationId: OrganizationId;
  }): Promise<ApiKey> {
    const keyHash = asKeyHash(hashString(params.key));

    try {
      const record = await ApiKeyModel.findOneAndUpdate(
        {
          keyHash,
          organizationId: toObjectId(params.organizationId),
          deletedAt: { $exists: false },
        },
        {
          $set: { lastUsedAt: new Date() },
        },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .lean<ApiKeyDocWithCreatedBy>()
        .exec();

      if (!record) {
        throw new AppError(ERROR_CODES.API_KEY_NOT_FOUND);
      }

      return this.toApiKey(record);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async softDeleteById(params: {
    organizationId: OrganizationId;
    apiKeyId: ApiKeyId;
    actorId?: ActorId;
  }): Promise<ApiKey> {
    try {
      const record = await ApiKeyModel.findOneAndUpdate(
        {
          _id: toObjectId(params.apiKeyId),
          organizationId: toObjectId(params.organizationId),
          deletedAt: { $exists: false },
        },
        {
          $set: { deletedAt: new Date() },
        },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .lean<ApiKeyDocWithCreatedBy>()
        .exec();

      if (!record) {
        throw new AppError(ERROR_CODES.API_KEY_NOT_FOUND);
      }

      return this.toApiKey(record);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async softDeleteByKey(params: {
    organizationId: OrganizationId;
    key: string;
    actorId?: ActorId;
  }): Promise<ApiKey> {
    const keyHash = asKeyHash(hashString(params.key));

    try {
      const record = await ApiKeyModel.findOneAndUpdate(
        {
          keyHash,
          organizationId: toObjectId(params.organizationId),
          deletedAt: { $exists: false },
        },
        {
          $set: { deletedAt: new Date() },
        },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .lean<ApiKeyDocWithCreatedBy>()
        .exec();

      if (!record) {
        throw new AppError(ERROR_CODES.API_KEY_NOT_FOUND);
      }

      return this.toApiKey(record);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  private async findApiKey(
    criteria:
      | { by: "id"; apiKeyId: ApiKeyId; organizationId: OrganizationId }
      | { by: "keyHash"; keyHash: KeyHash; organizationId?: OrganizationId },
  ): Promise<ApiKey | null> {
    try {
      const filter: QueryFilter<ApiKeyDoc> = {
        deletedAt: { $exists: false },
      };

      if (criteria.by === "id") {
        filter._id = toObjectId(criteria.apiKeyId);
        filter.organizationId = toObjectId(criteria.organizationId);
      } else {
        filter.keyHash = criteria.keyHash;
        if (criteria.organizationId) {
          filter.organizationId = toObjectId(criteria.organizationId);
        }
      }

      const record = await ApiKeyModel.findOne(filter)
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .lean<ApiKeyDocWithCreatedBy>()
        .exec();

      return record ? this.toApiKey(record) : null;
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  private toApiKey(record: ApiKeyDoc & { createdBy: { displayName: string } }): ApiKey {
    return {
      id: asApiKeyId(record._id.toString()),
      organizationId: asOrganizationId(record.organizationId.toString()),
      name: record.name,
      status: record.status,
      createdBy: {
        id: asUserId(record.createdBy._id.toString()),
        displayName: record.createdBy.displayName,
      },
      ...(record.lastUsedAt && { lastUsedAt: record.lastUsedAt }),
      ...(record.deletedAt && { deletedAt: record.deletedAt }),
      ...(record.revokedAt && { revokedAt: record.revokedAt }),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }
}
