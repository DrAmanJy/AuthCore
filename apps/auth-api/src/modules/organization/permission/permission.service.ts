import type { QueryFilter, Types } from "mongoose";

import { mapDatabaseError } from "../../../db/database-error.utils.js";
import PermissionModel, {
  type IPermission,
} from "../../../db/models/permission.model.js";
import { toObjectId } from "../../../db/object-id.utils.js";
import {
  buildPaginatedResult,
  clampPaginationLimit,
} from "../../../db/pagination.utils.js";
import { AppError } from "../../../errors/app-error.js";
import {
  asOrganizationId,
  asPermissionId,
  asUserId,
  type CreatePermissionData,
  type FindManyOptions,
  type OrganizationId,
  type PaginatedResult,
  type Permission,
  type PermissionId,
  type RoleId,
} from "../../../types/index.js";

type MongoPermissionRecord = Omit<IPermission, "createdBy"> & {
  createdBy?: {
    _id: Types.ObjectId;
    displayName: string;
  };
};

export class PermissionService {
  async get(
    permissionId: PermissionId,
    organizationId: OrganizationId,
  ): Promise<Permission> {
    try {
      const record = await PermissionModel.findOne({
        _id: toObjectId(permissionId),
        organizationId: toObjectId(organizationId),
        deletedAt: { $exists: false },
      })
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .lean<MongoPermissionRecord>()
        .exec();

      if (!record) {
        throw new AppError("PERMISSION_NOT_FOUND");
      }

      return this.toPermission(record);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async getRoles(
    roleId: RoleId,
    organizationId: OrganizationId,
    options?: FindManyOptions,
  ): Promise<PaginatedResult<Permission>> {
    try {
      const filter: QueryFilter<IPermission> = {
        organizationId: toObjectId(organizationId),
        deletedAt: { $exists: false },
        roleId: toObjectId(roleId),
      };

      const limit = clampPaginationLimit(options);

      if (options?.cursor) {
        filter._id = { $gt: toObjectId(options.cursor) };
      }

      const records = await PermissionModel.find(filter)
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .sort({ _id: 1 })
        .limit(limit + 1)
        .lean<MongoPermissionRecord[]>()
        .exec();

      return buildPaginatedResult(records, limit, record => this.toPermission(record));
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  async getOrganizations(
    organizationId: OrganizationId,
    options?: FindManyOptions,
  ): Promise<PaginatedResult<Permission>> {
    try {
      const filter: QueryFilter<IPermission> = {
        organizationId: toObjectId(organizationId),
        deletedAt: { $exists: false },
      };

      const limit = clampPaginationLimit(options);

      if (options?.cursor) {
        filter._id = { $gt: toObjectId(options.cursor) };
      }

      const [orgRecords, systemRecords] = await Promise.all([
        PermissionModel.find(filter)
          .populate({
            path: "createdBy",
            select: "_id displayName",
          })
          .sort({ _id: 1 })
          .limit(limit + 1)
          .lean<MongoPermissionRecord[]>()
          .exec(),
        PermissionModel.find({
          scope: "system",
          deletedAt: { $exists: false },
        })
          .populate({
            path: "createdBy",
            select: "_id displayName",
          })
          .lean<MongoPermissionRecord[]>()
          .exec(),
      ]);

      const permissions = buildPaginatedResult(orgRecords, limit, record =>
        this.toPermission(record),
      );
      systemRecords.forEach(record => permissions.items.push(this.toPermission(record)));
      return permissions;
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  async create(params: Omit<CreatePermissionData, "scope">): Promise<Permission> {
    try {
      const created = await PermissionModel.create({
        ...(params.organizationId && {
          organizationId: toObjectId(params.organizationId),
        }),
        key: params.key,
        description: params.description,
        scope: "organization",
        ...(params.createdBy && { createdBy: toObjectId(params.createdBy) }),
      });

      const permissionRecord = await PermissionModel.findById(created._id)
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .lean<MongoPermissionRecord>()
        .exec();

      if (!permissionRecord) {
        throw new Error("Permission was created but could not be retrieved.");
      }

      return this.toPermission(permissionRecord);
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  async update(
    permissionId: PermissionId,
    organizationId: OrganizationId,
    description?: string,
    key?: string,
  ): Promise<Permission> {
    try {
      const updateData: { description?: string; key?: string } = {
        ...(description !== undefined && { description }),
        ...(key !== undefined && { key }),
      };

      const record = await PermissionModel.findOneAndUpdate(
        {
          _id: toObjectId(permissionId),
          organizationId: toObjectId(organizationId),
          deletedAt: { $exists: false },
        },
        { $set: updateData },
        { returnDocument: "after", runValidators: true },
      )
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .lean<MongoPermissionRecord>()
        .exec();

      if (!record) {
        throw new AppError("PERMISSION_NOT_FOUND");
      }

      return this.toPermission(record);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async softDelete(
    permissionId: PermissionId,
    organizationId: OrganizationId,
  ): Promise<Permission> {
    try {
      const record = await PermissionModel.findOneAndUpdate(
        {
          _id: toObjectId(permissionId),
          organizationId: toObjectId(organizationId),
          deletedAt: { $exists: false },
        },
        { $set: { deletedAt: new Date() } },
        { returnDocument: "after", runValidators: true },
      )
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .lean<MongoPermissionRecord>()
        .exec();

      if (!record) {
        throw new AppError("PERMISSION_NOT_FOUND");
      }

      return this.toPermission(record);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async delete(
    permissionId: PermissionId,
    organizationId: OrganizationId,
  ): Promise<void> {
    try {
      const result = await PermissionModel.findOneAndDelete({
        _id: toObjectId(permissionId),
        organizationId: toObjectId(organizationId),
        deletedAt: { $exists: true },
      }).exec();

      if (!result) {
        throw new AppError("PERMISSION_NOT_FOUND");
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  private toPermission(record: MongoPermissionRecord): Permission {
    return {
      id: asPermissionId(record._id.toString()),
      scope: record.scope,
      ...(record.organizationId && {
        organizationId: asOrganizationId(record.organizationId.toString()),
      }),
      key: record.key,
      description: record.description,
      ...(record.deletedAt && { deletedAt: record.deletedAt }),
      ...(record.createdBy && {
        createdBy: {
          id: asUserId(record.createdBy._id.toString()),
          displayName: record.createdBy.displayName,
        },
      }),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }
}
