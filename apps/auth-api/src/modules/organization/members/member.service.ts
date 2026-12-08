import type { QueryFilter, Types } from "mongoose";

import { logger } from "@authcore/logger";

import { DuplicateKeyError } from "../../../db/database.errors.js";
import { mapDatabaseError } from "../../../db/database-error.utils.js";
import type { MemberStatus } from "../../../db/models/member.model.js";
import MemberModel, { type MemberDoc } from "../../../db/models/member.model.js";
import { toObjectId } from "../../../db/object-id.utils.js";
import {
  buildPaginatedResult,
  clampPaginationLimit,
} from "../../../db/pagination.utils.js";
import { AppError } from "../../../errors/app-error.js";
import { ERROR_CODES } from "../../../errors/error-codes.js";
import {
  asMemberId,
  asOrganizationId,
  asRoleId,
  asUserId,
  type ActorId,
  type FindManyOptions,
  type Member,
  type MemberId,
  type Organization,
  type OrganizationId,
  type PaginatedResult,
  type RoleId,
  type UserId,
} from "../../../types/index.js";
import type { OrganizationStatus } from "../../../db/models/organization.model.js";

export type MemberDocWithInvitedBy = Omit<MemberDoc, "invitedBy"> & {
  invitedBy: { _id: Types.ObjectId; displayName: string };
};

type MongoOrganizationRecord = {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  status: OrganizationStatus;
  frontendUrl: string;
  createdBy: {
    _id: Types.ObjectId;
    displayName: string;
  };
  deletedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
};

export class MembersService {
  async transferOwnership(
    organization: Organization,
    actorId: ActorId,
    newOwnerUserId: UserId,
  ): Promise<{ organization: Organization; previousOwner: Member; newOwner: Member }> {
    const currentOwner = await this.getMemberByUser(organization.id, actorId, actorId);
    if (!currentOwner.isOwner) {
      throw new AppError(ERROR_CODES.ORGANIZATION_ACCESS_DENIED);
    }

    if (currentOwner.status !== "active") {
      throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_NOT_ACTIVE);
    }
    if (currentOwner.userId === newOwnerUserId) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED);
    }

    const targetMember = await this.getMemberByUser(
      organization.id,
      newOwnerUserId,
      actorId,
    );
    if (targetMember.status !== "active") {
      throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_NOT_ACTIVE);
    }
    if (targetMember.isOwner) {
      throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_ALREADY_EXISTS);
    }

    const promotedMember = await this.updateMember(organization.id, targetMember.id, {
      isOwner: true,
    });

    const demotedMember = await this.updateMember(organization.id, currentOwner.id, {
      isOwner: false,
    });

    if (!promotedMember || !demotedMember) {
      throw new AppError(ERROR_CODES.INTERNAL_SERVER_ERROR);
    }

    logger.info(
      {
        event: "organization.ownership.transfer.success",
        organizationId: organization.id,
        actorId,
        previousOwnerMemberId: currentOwner.id,
        newOwnerMemberId: targetMember.id,
        newOwnerUserId,
      },
      "Organization ownership transferred successfully",
    );

    return {
      organization,
      previousOwner: demotedMember,
      newOwner: promotedMember,
    };
  }

  async getMember(
    organizationId: OrganizationId,
    memberId: MemberId,
    _actorId?: ActorId,
  ): Promise<Member> {
    const member = await this.findMember({
      by: "id",
      memberId,
      organizationId,
    });

    if (!member) {
      throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_NOT_FOUND);
    }

    return member;
  }

  async getMemberByUser(
    organizationId: OrganizationId,
    userId: UserId,
    _actorId?: ActorId,
  ): Promise<Member> {
    const member = await this.findMember({
      by: "user",
      userId,
      organizationId,
    });

    if (!member) {
      throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_NOT_FOUND);
    }

    return member;
  }

  async getMembers(
    organizationId: OrganizationId,
    options?: FindManyOptions,
    _actorId?: ActorId,
  ): Promise<PaginatedResult<Member>> {
    try {
      const filter: QueryFilter<MemberDoc> = {
        organizationId: toObjectId(organizationId),
        deletedAt: { $exists: false },
      };

      const limit = clampPaginationLimit(options);

      if (options?.cursor) {
        filter._id = { $gt: toObjectId(options.cursor) };
      }

      const records = await MemberModel.find(filter)
        .populate({
          path: "invitedBy",
          select: "_id displayName",
        })
        .sort({ _id: 1 })
        .limit(limit + 1)
        .lean<MemberDocWithInvitedBy[]>()
        .exec();

      return buildPaginatedResult(records, limit, record => this.toMember(record));
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  async getUserOrganizations(userId: UserId): Promise<Organization[]> {
    try {
      const organizations = await MemberModel.aggregate<MongoOrganizationRecord>([
        {
          $match: {
            userId: toObjectId(userId),
            status: "active",
            deletedAt: { $exists: false },
          },
        },
        {
          $lookup: {
            from: "organizations",
            localField: "organizationId",
            foreignField: "_id",
            pipeline: [
              {
                $match: {
                  status: "active",
                  deletedAt: null,
                },
              },
              {
                $lookup: {
                  from: "users",
                  localField: "createdBy",
                  foreignField: "_id",
                  pipeline: [
                    {
                      $project: {
                        _id: 1,
                        displayName: 1,
                      },
                    },
                  ],
                  as: "createdBy",
                },
              },
              {
                $unwind: {
                  path: "$createdBy",
                  preserveNullAndEmptyArrays: true,
                },
              },
              {
                $project: {
                  _id: 1,
                  name: 1,
                  slug: 1,
                  status: 1,
                  frontendUrl: 1,
                  createdBy: 1,
                  createdAt: 1,
                  updatedAt: 1,
                },
              },
            ],
            as: "organization",
          },
        },
        {
          $unwind: "$organization",
        },
        {
          $replaceRoot: {
            newRoot: "$organization",
          },
        },
      ]);

      return organizations.map(organization => this.toOrganization(organization));
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  async addMember(params: {
    organizationId: OrganizationId;
    userId: UserId;
    actorId: ActorId;
    roleId: RoleId;
    status: "invited" | "active";
  }): Promise<Member> {
    const existingMember = await this.findMember({
      by: "user",
      userId: params.userId,
      organizationId: params.organizationId,
    });

    if (existingMember) {
      logger.warn(
        {
          event: "organization.member.create.failed",
          reason: "organization_already_exists",
          actorId: params.actorId,
          organizationId: params.organizationId,
        },
        "Failed to create member: already exists",
      );
      throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_ALREADY_EXISTS);
    }

    let member: Member;
    try {
      const created = await MemberModel.create({
        organizationId: toObjectId(params.organizationId),
        userId: toObjectId(params.userId),
        roleId: toObjectId(params.roleId),
        invitedBy: toObjectId(params.actorId),
        status: params.status,
        ...(params.status === "active" && { joinedAt: new Date() }),
      });

      const populatedOrganizationMember = await MemberModel.findById(created._id)
        .populate({
          path: "invitedBy",
          select: "_id displayName",
        })
        .lean<MemberDocWithInvitedBy>()
        .exec();

      if (!populatedOrganizationMember) {
        throw new Error("Organization member was created but could not be retrieved.");
      }

      member = this.toMember(populatedOrganizationMember);
    } catch (error) {
      const mapped = mapDatabaseError(error);
      if (mapped instanceof DuplicateKeyError) {
        throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_ALREADY_EXISTS, {
          cause: error,
        });
      }
      throw mapped;
    }

    logger.info(
      {
        event: "organization.member.create.success",
        actorId: params.actorId,
        memberId: member.id,
      },
      "Organization member created successfully",
    );

    return member;
  }

  async changeRole(
    organizationId: OrganizationId,
    memberId: MemberId,
    actorId: ActorId,
    roleId: RoleId,
  ): Promise<Member> {
    const member = await this.getMember(organizationId, memberId, actorId);

    if (member.status !== "active") {
      throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_NOT_ACTIVE);
    }

    const updatedMember = await this.updateMember(organizationId, memberId, { roleId });

    if (!updatedMember) {
      throw new AppError(ERROR_CODES.INTERNAL_SERVER_ERROR);
    }

    logger.info(
      {
        event: "organization.member.update.success",
        actorId,
        memberId: updatedMember.id,
      },
      "Organization member updated successfully",
    );
    return updatedMember;
  }

  async removeMember(
    organizationId: OrganizationId,
    memberId: MemberId,
    actorId: ActorId,
  ): Promise<Member> {
    const member = await this.getMember(organizationId, memberId, actorId);

    if (member.status !== "active") {
      throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_NOT_ACTIVE);
    }

    await this.assertNotLastActiveOwner(organizationId, member);

    const updatedMember = await this.updateMember(organizationId, memberId, {
      status: "removed",
    });

    if (!updatedMember) {
      throw new AppError(ERROR_CODES.INTERNAL_SERVER_ERROR);
    }

    logger.info(
      {
        event: "organization.member.remove.success",
        actorId,
        memberId: updatedMember.id,
      },
      "Organization member updated successfully",
    );
    return updatedMember;
  }

  async suspendMember(
    organizationId: OrganizationId,
    memberId: MemberId,
    actorId: ActorId,
  ): Promise<Member> {
    const member = await this.getMember(organizationId, memberId, actorId);

    if (member.status !== "active") {
      throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_NOT_ACTIVE);
    }

    await this.assertNotLastActiveOwner(organizationId, member);

    const updatedMember = await this.updateMember(organizationId, memberId, {
      status: "suspended",
    });

    if (!updatedMember) {
      throw new AppError(ERROR_CODES.INTERNAL_SERVER_ERROR);
    }

    logger.info(
      {
        event: "organization.member.update.success",
        actorId,
        memberId: updatedMember.id,
      },
      "Organization member updated successfully",
    );
    return updatedMember;
  }

  async activateMember(
    organizationId: OrganizationId,
    memberId: MemberId,
    actorId: ActorId,
  ): Promise<Member> {
    const member = await this.getMember(organizationId, memberId, actorId);

    if (member.status !== "suspended") {
      throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_NOT_SUSPENDED);
    }

    const updatedMember = await this.updateMember(organizationId, memberId, {
      status: "active",
    });

    if (!updatedMember) {
      throw new AppError(ERROR_CODES.INTERNAL_SERVER_ERROR);
    }

    logger.info(
      {
        event: "organization.member.update.success",
        actorId,
        memberId: updatedMember.id,
      },
      "Organization member updated successfully",
    );
    return updatedMember;
  }

  async leave(organizationId: OrganizationId, actorId: ActorId): Promise<Member> {
    const member = await this.getMemberByUser(organizationId, actorId, actorId);

    if (member.status !== "active") {
      throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_NOT_ACTIVE);
    }

    await this.assertNotLastActiveOwner(organizationId, member);

    const updatedMember = await this.updateMember(organizationId, member.id, {
      status: "left",
    });
    if (!updatedMember) {
      throw new AppError(ERROR_CODES.INTERNAL_SERVER_ERROR);
    }

    logger.info(
      {
        event: "organization.member.update.success",
        actorId,
        memberId: updatedMember.id,
      },
      "Organization member updated successfully",
    );
    return updatedMember;
  }

  private async findMember(
    criteria:
      | { by: "id"; memberId: MemberId; organizationId: OrganizationId }
      | { by: "user"; userId: UserId; organizationId: OrganizationId },
  ): Promise<Member | null> {
    try {
      const filter: QueryFilter<MemberDoc> = {
        organizationId: toObjectId(criteria.organizationId),
        deletedAt: { $exists: false },
        ...(criteria.by === "id"
          ? { _id: toObjectId(criteria.memberId) }
          : { userId: toObjectId(criteria.userId) }),
      };

      const record = await MemberModel.findOne(filter)
        .populate({
          path: "invitedBy",
          select: "_id displayName",
        })
        .lean<MemberDocWithInvitedBy>()
        .exec();

      return record ? this.toMember(record) : null;
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  private async updateMember(
    organizationId: OrganizationId,
    memberId: MemberId,
    data: {
      roleId?: RoleId;
      status?: MemberStatus;
      isOwner?: boolean;
      joinedAt?: Date;
    },
  ): Promise<Member | null> {
    try {
      const record = await MemberModel.findOneAndUpdate(
        {
          _id: toObjectId(memberId),
          organizationId: toObjectId(organizationId),
          deletedAt: { $exists: false },
        },
        {
          $set: {
            ...(data.roleId && { roleId: toObjectId(data.roleId) }),
            ...(data.status && { status: data.status }),
            ...(typeof data.isOwner === "boolean" && { isOwner: data.isOwner }),
            ...(data.joinedAt && { joinedAt: data.joinedAt }),
          },
        },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .populate({
          path: "invitedBy",
          select: "_id displayName",
        })
        .lean<MemberDocWithInvitedBy>()
        .exec();

      return record ? this.toMember(record) : null;
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  private async assertNotLastActiveOwner(
    organizationId: OrganizationId,
    member: Member,
  ): Promise<void> {
    if (!member.isOwner) {
      return;
    }

    try {
      const activeOwnersCount = await MemberModel.countDocuments({
        organizationId: toObjectId(organizationId),
        deletedAt: { $exists: false },
        isOwner: true,
        status: "active",
      });

      if (activeOwnersCount <= 1) {
        throw new AppError("ORGANIZATION_LAST_OWNER_PROTECTION");
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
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

  private toOrganization(record: MongoOrganizationRecord): Organization {
    return {
      id: asOrganizationId(record._id.toString()),
      name: record.name,
      slug: record.slug,
      status: record.status,
      frontendUrl: record.frontendUrl,
      ...(record.deletedAt !== undefined && {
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
}
