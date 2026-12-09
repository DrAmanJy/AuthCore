import type { QueryFilter, Types } from "mongoose";

import { logger } from "@authcore/logger";

import { DuplicateKeyError } from "../../../db/database.errors.js";
import { mapDatabaseError } from "../../../db/database-error.utils.js";
import MemberModel from "../../../db/models/member.model.js";
import PermissionModel, {
  type IPermission,
} from "../../../db/models/permission.model.js";
import { RoleModel, type IRole } from "../../../db/models/role.model.js";
import { toObjectId } from "../../../db/object-id.utils.js";
import {
  buildPaginatedResult,
  clampPaginationLimit,
} from "../../../db/pagination.utils.js";
import { AppError } from "../../../errors/app-error.js";
import { ERROR_CODES } from "../../../errors/error-codes.js";
import {
  asOrganizationId,
  asRoleId,
  asUserId,
  type ActorId,
  type CreateRoleData,
  type FindManyOptions,
  type OrganizationId,
  type PaginatedResult,
  type PermissionId,
  type Role,
  type RoleId,
  type UpdateRoleData,
} from "../../../types/index.js";

type MongoRoleRecord = Omit<IRole, "createdBy" | "permissionIds"> & {
  createdBy: {
    _id: Types.ObjectId;
    displayName: string;
  };
  permissionIds: Pick<IPermission, "_id" | "key">[];
};

export class RoleService {
  async get(params: {
    organizationId: OrganizationId;
    roleId: RoleId;
    actorId?: ActorId;
  }): Promise<Role> {
    const role = await this.findRole({
      by: "id",
      roleId: params.roleId,
      organizationId: params.organizationId,
    });

    if (!role) {
      throw new AppError(ERROR_CODES.ROLE_NOT_FOUND);
    }

    return role;
  }

  async getById(roleId: RoleId): Promise<Role> {
    const role = await RoleModel.findOne({ _id: roleId, deletedAt: { $exists: false } })
      .populate({
        path: "createdBy",
        select: "_id displayName",
      })
      .populate({
        path: "permissionIds",
        select: "key",
      })
      .lean<MongoRoleRecord>()
      .exec();

    if (!role) {
      throw new AppError(ERROR_CODES.ROLE_NOT_FOUND);
    }

    return this.toRole(role);
  }

  async getByName(params: {
    organizationId: OrganizationId;
    name: string;
    actorId?: ActorId;
  }): Promise<Role> {
    const role = await this.findRole({
      by: "name",
      name: params.name,
      organizationId: params.organizationId,
    });

    if (!role) {
      throw new AppError(ERROR_CODES.ROLE_NOT_FOUND);
    }

    return role;
  }

  async getByOrganizationId(
    organizationId: OrganizationId,
    options?: FindManyOptions,
    _actorId?: ActorId,
  ): Promise<PaginatedResult<Role>> {
    try {
      const filter: QueryFilter<IRole> = {
        organizationId: toObjectId(organizationId),
        deletedAt: { $exists: false },
      };

      const limit = clampPaginationLimit(options);

      if (options?.cursor) {
        filter._id = { $gt: toObjectId(options.cursor) };
      }

      const records = await RoleModel.find(filter)
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .populate({
          path: "permissionIds",
          select: "key",
        })
        .sort({ _id: 1 })
        .limit(limit + 1)
        .lean<MongoRoleRecord[]>()
        .exec();

      return buildPaginatedResult(records, limit, record => this.toRole(record));
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  async create(params: {
    organizationId: OrganizationId;
    actorId: ActorId;
    data: {
      name: string;
      permissionIds: CreateRoleData["permissionIds"];
    };
  }): Promise<Role> {
    const existingRole = await this.findRole({
      by: "name",
      name: params.data.name,
      organizationId: params.organizationId,
    });

    if (existingRole) {
      throw new AppError(ERROR_CODES.ROLE_ALREADY_EXISTS);
    }

    const permissionIds = await this.validateAndConvertPermissionIds(
      params.organizationId,
      params.data.permissionIds,
    );

    let role: Role;
    try {
      const created = await RoleModel.create({
        organizationId: toObjectId(params.organizationId),
        name: params.data.name,
        permissionIds,
        createdBy: toObjectId(params.actorId),
      });

      const populatedRole = await RoleModel.findById(created._id)
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .populate({
          path: "permissionIds",
          select: "key",
        })
        .lean<MongoRoleRecord>()
        .exec();

      if (!populatedRole) {
        throw new Error("Role was created but could not be retrieved.");
      }

      role = this.toRole(populatedRole);
    } catch (error) {
      const mapped = mapDatabaseError(error);
      if (mapped instanceof DuplicateKeyError) {
        throw new AppError(ERROR_CODES.ROLE_ALREADY_EXISTS, { cause: error });
      }
      throw mapped;
    }

    logger.info(
      { event: "role.create.success", roleId: role.id, actorId: params.actorId },
      "Role created successfully",
    );
    return role;
  }

  async update(params: {
    organizationId: OrganizationId;
    roleId: RoleId;
    actorId: ActorId;
    data: UpdateRoleData;
  }): Promise<Role> {
    try {
      const record = await RoleModel.findOneAndUpdate(
        {
          _id: toObjectId(params.roleId),
          organizationId: toObjectId(params.organizationId),
          deletedAt: { $exists: false },
        },
        { $set: params.data },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .populate({
          path: "permissionIds",
          select: "key",
        })
        .lean<MongoRoleRecord>()
        .exec();

      if (!record) {
        throw new AppError(ERROR_CODES.INTERNAL_SERVER_ERROR);
      }

      const updatedRole = this.toRole(record);

      logger.info(
        { event: "role.update.success", roleId: updatedRole.id, actorId: params.actorId },
        "Role updated successfully",
      );
      return updatedRole;
    } catch (error) {
      if (error instanceof AppError) throw error;
      const mapped = mapDatabaseError(error);
      if (mapped instanceof DuplicateKeyError) {
        throw new AppError(ERROR_CODES.ROLE_ALREADY_EXISTS, { cause: error });
      }
      throw mapped;
    }
  }

  async addPermissions(params: {
    organizationId: OrganizationId;
    actorId: ActorId;
    roleId: RoleId;
    permissionIds: PermissionId[];
  }): Promise<Role> {
    const permissionIds = await this.validateAndConvertPermissionIds(
      params.organizationId,
      params.permissionIds,
    );

    try {
      const record = await RoleModel.findOneAndUpdate(
        {
          _id: toObjectId(params.roleId),
          organizationId: toObjectId(params.organizationId),
          deletedAt: { $exists: false },
        },
        {
          $addToSet: {
            permissionIds: {
              $each: permissionIds,
            },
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
        .populate({
          path: "permissionIds",
          select: "key",
        })
        .lean<MongoRoleRecord>()
        .exec();

      if (!record) {
        throw new AppError(ERROR_CODES.ROLE_NOT_FOUND);
      }

      return this.toRole(record);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async removePermissions(params: {
    organizationId: OrganizationId;
    actorId: ActorId;
    roleId: RoleId;
    permissionIds: PermissionId[];
  }): Promise<Role> {
    try {
      const permissionIds = params.permissionIds.map(permission =>
        toObjectId(permission),
      );

      const record = await RoleModel.findOneAndUpdate(
        {
          _id: toObjectId(params.roleId),
          organizationId: toObjectId(params.organizationId),
          deletedAt: { $exists: false },
        },
        {
          $pull: {
            permissionIds: {
              $in: permissionIds,
            },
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
        .populate({
          path: "permissionIds",
          select: "key",
        })
        .lean<MongoRoleRecord>()
        .exec();

      if (!record) {
        throw new AppError(ERROR_CODES.ROLE_NOT_FOUND);
      }

      return this.toRole(record);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async softDelete(params: {
    organizationId: OrganizationId;
    roleId: RoleId;
    actorId: ActorId;
  }): Promise<Role> {
    try {
      const hasAssignedMembers = await MemberModel.exists({
        organizationId: toObjectId(params.organizationId),
        roleId: toObjectId(params.roleId),
        status: { $in: ["active", "invited"] },
        deletedAt: { $exists: false },
      })
        .lean()
        .exec();

      if (hasAssignedMembers) {
        throw new AppError(ERROR_CODES.ROLE_IN_USE);
      }

      const record = await RoleModel.findOneAndUpdate(
        {
          _id: toObjectId(params.roleId),
          organizationId: toObjectId(params.organizationId),
          deletedAt: { $exists: false },
          systemKey: { $exists: false },
        },
        {
          $set: {
            deletedAt: new Date(),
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
        .populate({
          path: "permissionIds",
          select: "key",
        })
        .lean<MongoRoleRecord>()
        .exec();

      if (!record) {
        throw new AppError(ERROR_CODES.ROLE_NOT_FOUND);
      }

      const deletedRole = this.toRole(record);

      logger.info(
        { event: "role.delete.success", roleId: deletedRole.id, actorId: params.actorId },
        "Role deleted successfully",
      );
      return deletedRole;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  private async findRole(
    criteria:
      | { by: "id"; roleId: RoleId; organizationId: OrganizationId }
      | { by: "name"; name: string; organizationId: OrganizationId },
  ): Promise<Role | null> {
    try {
      const filter: QueryFilter<IRole> = {
        organizationId: toObjectId(criteria.organizationId),
        deletedAt: { $exists: false },
        ...(criteria.by === "id"
          ? { _id: toObjectId(criteria.roleId) }
          : { name: criteria.name }),
      };

      const record = await RoleModel.findOne(filter)
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .populate({
          path: "permissionIds",
          select: "key",
        })
        .lean<MongoRoleRecord>()
        .exec();

      return record ? this.toRole(record) : null;
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  private async validateAndConvertPermissionIds(
    organizationId: OrganizationId,
    rawPermissionIds: PermissionId[],
  ): Promise<Types.ObjectId[]> {
    const permissionIds = [...new Set(rawPermissionIds.map(id => id.toString()))].map(
      toObjectId,
    );

    try {
      const validPermissions = await PermissionModel.countDocuments({
        _id: { $in: permissionIds },
        deletedAt: { $exists: false },
        $or: [{ scope: "system" }, { organizationId: toObjectId(organizationId) }],
      });

      if (validPermissions !== permissionIds.length) {
        throw new AppError(ERROR_CODES.PERMISSION_NOT_FOUND);
      }

      return permissionIds;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  private toRole(record: MongoRoleRecord): Role {
    return {
      id: asRoleId(record._id.toString()),
      organizationId: asOrganizationId(record.organizationId.toString()),
      name: record.name,
      permissions: record.permissionIds.map(({ key }) => key),
      createdBy: {
        id: asUserId(record.createdBy._id.toString()),
        displayName: record.createdBy.displayName,
      },
      ...(record.deletedAt !== undefined && {
        deletedAt: record.deletedAt,
      }),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }
}
