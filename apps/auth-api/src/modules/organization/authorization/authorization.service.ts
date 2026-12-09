import type { QueryFilter, Types } from "mongoose";

import { SYSTEM_PERMISSIONS, type PermissionKey } from "@authcore/contracts";

import { mapDatabaseError } from "../../../db/database-error.utils.js";
import { ApiKeyModel } from "../../../db/models/api-key.model.js";
import type { MemberStatus } from "../../../db/models/member.model.js";
import MemberModel from "../../../db/models/member.model.js";

import type { IPermission } from "../../../db/models/permission.model.js";
import { RoleModel, type IRole } from "../../../db/models/role.model.js";
import { toObjectId } from "../../../db/object-id.utils.js";
import { AppError } from "../../../errors/app-error.js";
import { ERROR_CODES } from "../../../errors/error-codes.js";
import type { MemberId } from "../../../types/index.js";
import {
  asApiKeyId,
  asKeyHash,
  asMemberId,
  asOrganizationId,
  asRoleId,
  asUserId,
  type ApiKey,
  type FindOrganizationCriteria,
  type Member,
  type Organization,
  type OrganizationId,
  type Role,
  type UserId,
} from "../../../types/index.js";
import { hashString } from "../../../utils/hashString.js";
import type { OrganizationDocWithCreateBy } from "../organization.service.js";
import type { MemberDocWithInvitedBy } from "../members/member.service.js";
import type { ApiKeyDocWithCreatedBy } from "../api-keys/api-key.service.js";
import {
  OrganizationModel,
  type OrganizationDoc,
} from "../../../db/models/organization.model.js";

export interface OrgContext {
  organization: Organization;
  member: Member;
  role: Role;
  isOwner: boolean;
  permissions: Set<string>;
}

type MongoRoleRecord = Omit<IRole, "createdBy" | "permissionIds"> & {
  createdBy: {
    _id: Types.ObjectId;
    displayName: string;
  };
  permissionIds: Pick<IPermission, "_id" | "key">[];
};

type MemberAuthorizationRecord = {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  organizationId: Types.ObjectId;
  status: MemberStatus;
  isOwner: boolean;
  role: Array<{
    permissions: string[];
  }>;
};

export class AuthorizationService {
  async getMemberContext(
    organizationId: OrganizationId,
    userId: UserId,
  ): Promise<OrgContext> {
    const [organization, memberRecord] = await Promise.all([
      this.getValidOrganization({ by: "id", organizationId }),
      this.findMemberByUser(organizationId, userId),
    ]);

    if (!memberRecord) {
      throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_NOT_FOUND);
    }

    const member = this.toMember(memberRecord);

    if (member.status !== "active") {
      if (member.status === "suspended")
        throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_SUSPENDED);
      if (member.status === "invited")
        throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_INVITATION_PENDING);
      throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_ACCESS_DENIED);
    }

    const roleRecord = await this.findRoleById(organizationId, member.roleId);

    if (!roleRecord) {
      throw new AppError(ERROR_CODES.ROLE_NOT_FOUND);
    }

    const role = this.toRole(roleRecord);

    return {
      organization,
      member,
      role,
      isOwner: member.isOwner,
      permissions: new Set(role.permissions),
    };
  }

  hasPermission(context: OrgContext, requiredPermission: PermissionKey): boolean {
    if (context.isOwner) return true;
    return context.permissions.has(requiredPermission);
  }

  async getValidOrganization(criteria: FindOrganizationCriteria): Promise<Organization> {
    try {
      const filter: QueryFilter<OrganizationDoc> = {
        deletedAt: { $exists: false },
      };

      if (criteria.by === "id") {
        filter._id = toObjectId(criteria.organizationId);
      } else if (criteria.by === "slug") {
        filter.slug = criteria.slug;
      } else {
        filter.createdBy = toObjectId(criteria.actorId);
      }

      const record = await OrganizationModel.findOne(filter)
        .populate({ path: "createdBy", select: "displayName _id" })
        .lean<OrganizationDocWithCreateBy>()
        .exec();

      if (!record) {
        throw new AppError(ERROR_CODES.ORGANIZATION_NOT_FOUND);
      }

      const organization = this.toOrganization(record);

      if (organization.status !== "active") {
        throw new AppError(ERROR_CODES.ORGANIZATION_INACTIVE);
      }

      return organization;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async getByKey(key: string): Promise<ApiKey> {
    const keyHash = asKeyHash(hashString(key));

    let record: ApiKeyDocWithCreatedBy | null;
    try {
      record = await ApiKeyModel.findOne({
        keyHash,
        deletedAt: { $exists: false },
      })
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .lean<ApiKeyDocWithCreatedBy>()
        .exec();
    } catch (error) {
      throw mapDatabaseError(error);
    }

    if (!record) {
      throw new AppError(ERROR_CODES.API_KEY_NOT_FOUND);
    }

    const apiKey = this.toApiKey(record);

    await this.getValidOrganization({
      by: "id",
      organizationId: apiKey.organizationId,
    });

    return apiKey;
  }

  async getMemberAuthorization(params: {
    memberId: MemberId;
    userId: UserId;
    organizationId: OrganizationId;
  }): Promise<{ permissions: string[]; isOwner: boolean }> {
    let member: MemberAuthorizationRecord | null;

    try {
      const [record] = await MemberModel.aggregate<MemberAuthorizationRecord>([
        {
          $match: {
            _id: toObjectId(params.memberId),
            userId: toObjectId(params.userId),
            organizationId: toObjectId(params.organizationId),
            deletedAt: { $exists: false },
          },
        },
        {
          $lookup: {
            from: "roles",
            let: {
              roleId: "$roleId",
              organizationId: "$organizationId",
            },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ["$_id", "$$roleId"] },
                      { $eq: ["$organizationId", "$$organizationId"] },
                    ],
                  },
                  deletedAt: { $exists: false },
                },
              },
              {
                $lookup: {
                  from: "permissions",
                  localField: "permissionIds",
                  foreignField: "_id",
                  as: "permissionRecords",
                },
              },
              {
                $project: {
                  _id: 0,
                  permissions: "$permissionRecords.key",
                },
              },
            ],
            as: "role",
          },
        },
      ]).exec();

      member = record ?? null;
    } catch (error) {
      throw mapDatabaseError(error);
    }

    if (!member) {
      throw new AppError("ORGANIZATION_MEMBER_NOT_FOUND");
    }

    if (member.status !== "active") {
      throw new AppError("ORGANIZATION_MEMBER_NOT_ACTIVE");
    }

    if (member.isOwner) {
      return {
        permissions: Object.values(SYSTEM_PERMISSIONS),
        isOwner: true,
      };
    }

    const role = member.role[0];

    if (!role) {
      throw new AppError("ROLE_NOT_FOUND");
    }

    return {
      permissions: role.permissions,
      isOwner: false,
    };
  }

  async isMembershipActive(params: {
    memberId: MemberId;
    userId: UserId;
    organizationId: OrganizationId;
  }): Promise<boolean> {
    try {
      const exists = await MemberModel.exists({
        _id: toObjectId(params.memberId),
        userId: toObjectId(params.userId),
        organizationId: toObjectId(params.organizationId),
        deletedAt: { $exists: false },
        status: "active",
      }).exec();

      return Boolean(exists);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  private async findMemberByUser(
    organizationId: OrganizationId,
    userId: UserId,
  ): Promise<MemberDocWithInvitedBy | null> {
    try {
      return await MemberModel.findOne({
        organizationId: toObjectId(organizationId),
        userId: toObjectId(userId),
        deletedAt: { $exists: false },
      })
        .populate({
          path: "invitedBy",
          select: "_id displayName",
        })
        .lean<MemberDocWithInvitedBy>()
        .exec();
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  private async findRoleById(
    organizationId: OrganizationId,
    roleId: string,
  ): Promise<MongoRoleRecord | null> {
    try {
      return await RoleModel.findOne({
        _id: toObjectId(roleId),
        organizationId: toObjectId(organizationId),
        deletedAt: { $exists: false },
      })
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
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  private toOrganization(record: OrganizationDocWithCreateBy): Organization {
    return {
      id: asOrganizationId(record._id.toString()),
      name: record.name,
      slug: record.slug,
      status: record.status,
      frontendUrl: record.frontendUrl,
      ...(record.deletedAt && {
        deletedAt: record.deletedAt,
      }),
      createdBy: {
        id: asUserId(record.createdBy._id.toString()),
        displayName: record.createdBy.displayName,
      },
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  private toMember(record: MemberDocWithInvitedBy): Member {
    return {
      id: asMemberId(record._id.toString()),
      organizationId: asOrganizationId(record.organizationId.toString()),
      userId: asUserId(record.userId.toString()),
      roleId: asRoleId(record.roleId.toString()),
      status: record.status,
      invitedBy: {
        id: asUserId(record.invitedBy._id.toString()),
        displayName: record.invitedBy.displayName,
      },
      ...(record.joinedAt && {
        joinedAt: record.joinedAt,
      }),
      isOwner: record.isOwner ?? false,
      ...(record.deletedAt && {
        deletedAt: record.deletedAt,
      }),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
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

  private toApiKey(record: ApiKeyDocWithCreatedBy): ApiKey {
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
