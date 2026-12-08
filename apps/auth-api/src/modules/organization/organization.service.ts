import type { QueryFilter, Types } from "mongoose";

import { logger } from "@authcore/logger";

import { mapDatabaseError } from "../../db/database-error.utils.js";
import MemberModel from "../../db/models/member.model.js";
import type { OrganizationStatus } from "../../db/models/organization.model.js";
import OrganizationModel, {
  type OrganizationDoc,
} from "../../db/models/organization.model.js";
import { RoleModel } from "../../db/models/role.model.js";
import { toObjectId } from "../../db/object-id.utils.js";
import { buildPaginatedResult, clampPaginationLimit } from "../../db/pagination.utils.js";
import { AppError } from "../../errors/app-error.js";
import { ERROR_CODES } from "../../errors/error-codes.js";
import {
  asOrganizationId,
  asUserId,
  type ActorId,
  type CreateOrganizationData,
  type FindManyOptions,
  type Organization,
  type OrganizationId,
  type PaginatedResult,
  type UpdateOrganizationData,
} from "../../types/index.js";
import type { AuthorizationService } from "./authorization/authorization.service.js";

export type OrganizationDocWithCreateBy = Omit<OrganizationDoc, "createdBy"> & {
  createdBy: {
    _id: Types.ObjectId;
    displayName: string;
  };
};

export class OrganizationService {
  constructor(private readonly authorizationService: AuthorizationService) {}

  async getById(
    organizationId: OrganizationId,
    _actorId?: ActorId,
  ): Promise<Organization> {
    return this.authorizationService.getValidOrganization({
      by: "id",
      organizationId,
    });
  }

  async getBySlug(slug: string, _actorId?: ActorId): Promise<Organization> {
    return this.authorizationService.getValidOrganization({
      by: "slug",
      slug,
    });
  }

  async getByActor(
    actorId: ActorId,
    options?: FindManyOptions,
  ): Promise<PaginatedResult<Organization>> {
    return this.findMany(
      {
        by: "actor",
        actorId,
        status: "active",
      },
      options,
    );
  }

  // no Security checks use securely
  async getAll(options?: FindManyOptions): Promise<PaginatedResult<Organization>> {
    return this.findMany(
      {
        by: "status",
        status: "active",
      },
      options,
    );
  }

  async create(
    actorId: ActorId,
    data: Omit<CreateOrganizationData, "actorId">,
  ): Promise<Organization> {
    let organization: Organization;
    try {
      const createdOrg = await OrganizationModel.create({
        name: data.name,
        slug: data.slug,
        frontendUrl: data.frontendUrl,
        createdBy: toObjectId(actorId),
      });

      const role = await RoleModel.create({
        organizationId: createdOrg._id,
        name: data.name,
        createdBy: toObjectId(actorId),
      });

      await MemberModel.create({
        organizationId: createdOrg._id,
        userId: toObjectId(actorId),
        roleId: role._id,
        invitedBy: toObjectId(actorId),
        status: "active",
        isOwner: true,
      });

      const populatedOrganization = await OrganizationModel.findById(createdOrg._id)
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .lean<OrganizationDocWithCreateBy>()
        .exec();

      if (!populatedOrganization) {
        throw new Error("Organization was created but could not be retrieved.");
      }

      organization = this.toOrganization(populatedOrganization);
    } catch (error) {
      throw mapDatabaseError(error);
    }

    logger.info(
      { event: "organization.create.success", actorId, orgId: organization.id },
      "Organization created and creator assigned as Owner",
    );
    return organization;
  }

  async update(
    organization: Organization,
    actorId: ActorId,
    data: Pick<UpdateOrganizationData, "name" | "frontendUrl">,
  ): Promise<Organization> {
    const updatedOrganization = await this.updateById(organization.id, data);

    if (!updatedOrganization) {
      throw new AppError(ERROR_CODES.INTERNAL_SERVER_ERROR);
    }

    logger.info(
      {
        event: "organization.update.success",
        actorId,
        organizationId: organization.id,
      },
      "Organization updated successfully",
    );

    return updatedOrganization;
  }

  async updateSlug(
    organizationId: OrganizationId,
    actorId: ActorId,
    slug: string,
  ): Promise<Organization> {
    const organization = await this.authorizationService.getValidOrganization({
      by: "id",
      organizationId,
    });

    const updatedOrganization = await this.updateById(organizationId, { slug });

    if (!updatedOrganization) {
      throw new AppError(ERROR_CODES.INTERNAL_SERVER_ERROR);
    }

    logger.info(
      {
        event: "organization.update.success",
        actorId,
        organizationId: organization.id,
      },
      "Organization slug updated successfully",
    );

    return updatedOrganization;
  }

  async deleteOrganization(
    organizationId: OrganizationId,
    actorId: ActorId,
  ): Promise<Organization> {
    let organizationDeleted: Organization | null;
    try {
      const record = await OrganizationModel.findOneAndUpdate(
        {
          _id: toObjectId(organizationId),
          deletedAt: { $exists: false },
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
        .lean<OrganizationDocWithCreateBy>()
        .exec();

      organizationDeleted = record ? this.toOrganization(record) : null;
    } catch (error) {
      throw mapDatabaseError(error);
    }

    if (!organizationDeleted) {
      throw new AppError(ERROR_CODES.ORGANIZATION_NOT_FOUND);
    }
    logger.info(
      { event: "organization.delete.success", actorId, orgId: organizationId },
      "Organization deleted successfully",
    );

    return organizationDeleted;
  }

  private async findMany(
    criteria:
      | { by: "actor"; actorId: ActorId; status: OrganizationStatus }
      | { by: "status"; status: OrganizationStatus }
      | { by: "all" },
    options?: FindManyOptions,
  ): Promise<PaginatedResult<Organization>> {
    try {
      const filter: QueryFilter<OrganizationDoc> = {
        deletedAt: { $exists: false },
        ...(criteria.by === "actor" && { createdBy: toObjectId(criteria.actorId) }),
        ...(criteria.by !== "all" && { status: criteria.status }),
      };

      const limit = clampPaginationLimit(options);

      if (options?.cursor) {
        filter._id = { $gt: toObjectId(options.cursor) };
      }

      const records = await OrganizationModel.find(filter)
        .populate({ path: "createdBy", select: "displayName _id" })
        .sort({ _id: 1 })
        .limit(limit + 1)
        .lean<OrganizationDocWithCreateBy[]>()
        .exec();

      return buildPaginatedResult(records, limit, record => this.toOrganization(record));
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  private async updateById(
    organizationId: OrganizationId,
    data: UpdateOrganizationData,
  ): Promise<Organization | null> {
    try {
      const record = await OrganizationModel.findOneAndUpdate(
        {
          _id: toObjectId(organizationId),
          deletedAt: { $exists: false },
        },
        { $set: data },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .populate({
          path: "createdBy",
          select: "_id displayName",
        })
        .lean<OrganizationDocWithCreateBy>()
        .exec();

      return record ? this.toOrganization(record) : null;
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
}
