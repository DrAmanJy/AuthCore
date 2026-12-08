import { randomBytes } from "node:crypto";
import type { QueryFilter } from "mongoose";

import { config } from "@authcore/config";
import { invitationEmailTemplate, sendEmail } from "@authcore/email";

import { mapDatabaseError } from "../../../db/database-error.utils.js";
import InvitationModel, {
  type InvitationDoc,
} from "../../../db/models/invitation.model.js";
import { toObjectId } from "../../../db/object-id.utils.js";
import {
  buildPaginatedResult,
  clampPaginationLimit,
} from "../../../db/pagination.utils.js";
import { AppError } from "../../../errors/app-error.js";
import { ERROR_CODES } from "../../../errors/error-codes.js";
import {
  asActorId,
  asInvitationId,
  asOrganizationId,
  asRoleId,
  asUserId,
  type ActorId,
  type FindManyOptions,
  type Invitation,
  type InvitationId,
  type Member,
  type Organization,
  type OrganizationId,
  type PaginatedResult,
  type RoleId,
  type UserId,
} from "../../../types/index.js";
import { hashString } from "../../../utils/hashString.js";
import { getExpiryTime } from "../../../utils/time.utils.js";
import type { UserService } from "../../users/users.service.js";
import type { AuthorizationService } from "../authorization/authorization.service.js";
import type { MembersService } from "../members/member.service.js";
import type { RoleService } from "../roles/role.service.js";

type InvitationAction = "accepted" | "rejected" | "revoked";

type InvitationStatus = Invitation["status"];

type SendInvitationParams = {
  organization: Organization;
  roleId: RoleId;
  targetType: "user" | "email";
  actorId: ActorId;
  targetEmail?: string;
  targetUserId?: UserId;
};

type FindInvitationCriteria =
  | { by: "id"; invitationId: InvitationId; organizationId?: OrganizationId }
  | { by: "tokenHash"; tokenHash: string }
  | { by: "user"; userId: UserId; organizationId: OrganizationId }
  | { by: "email"; email: string; organizationId?: OrganizationId };

type FindManyInvitationsCriteria = {
  organizationId?: OrganizationId;
  userId?: UserId;
  email?: string;
  status?: InvitationStatus;
  activeOnly?: boolean;
};

const INVITATION_TRANSITIONS: Record<InvitationStatus, readonly InvitationAction[]> = {
  pending: ["accepted", "rejected", "revoked"],
  accepted: [],
  rejected: [],
  revoked: [],
  expired: [],
};

export class InvitationService {
  constructor(
    private readonly userService: UserService,
    private readonly memberService: MembersService,
    private readonly roleService: RoleService,
    private readonly authorizationService: AuthorizationService,
  ) {}

  async getInvitesByActorId(
    actorId: ActorId,
    options?: FindManyOptions,
  ): Promise<PaginatedResult<Invitation>> {
    return this.findManyInvitations(
      {
        userId: actorId,
        activeOnly: true,
      },
      options,
    );
  }

  async getInvitesByUserId(
    userId: UserId,
    options?: FindManyOptions,
  ): Promise<PaginatedResult<Invitation>> {
    return this.findManyInvitations(
      {
        userId,
        activeOnly: true,
      },
      options,
    );
  }

  async getInviteByToken(token: string): Promise<Invitation> {
    const tokenHash = hashString(token);
    const invitation = await this.findInvitation({
      by: "tokenHash",
      tokenHash,
    });
    if (!invitation) throw new AppError("INVITATION_NOT_FOUND");

    return invitation;
  }

  /**
   * Do not expose this method without verifying email ownership.
   */
  async getInviteByEmail(email: string): Promise<Invitation> {
    const invitation = await this.findInvitation({
      by: "email",
      email,
    });

    if (!invitation) throw new AppError("INVITATION_NOT_FOUND");

    return invitation;
  }

  async getOrganizationInvitesByUserId(
    userId: UserId,
    organizationId: OrganizationId,
  ): Promise<Invitation> {
    await this.validateOrganization(organizationId);

    const invitation = await this.findInvitation({
      by: "user",
      userId,
      organizationId,
    });

    if (!invitation) {
      throw new AppError(ERROR_CODES.INVITATION_NOT_FOUND);
    }

    return invitation;
  }

  async getOrganizationInvitesByEmail(
    email: string,
    organizationId: OrganizationId,
  ): Promise<Invitation> {
    await this.validateOrganization(organizationId);

    const invitation = await this.findInvitation({
      by: "email",
      email: this.normalizeEmail(email),
      organizationId,
    });

    if (!invitation) {
      throw new AppError(ERROR_CODES.INVITATION_NOT_FOUND);
    }

    return invitation;
  }

  async getOrganizationInvites(
    organizationId: OrganizationId,
    options?: FindManyOptions,
  ): Promise<PaginatedResult<Invitation>> {
    return this.findManyInvitations(
      {
        organizationId,
        activeOnly: true,
      },
      options,
    );
  }

  async sendInvite(params: SendInvitationParams): Promise<Invitation> {
    let targetUser;

    let targetEmail = params.targetEmail
      ? this.normalizeEmail(params.targetEmail)
      : undefined;

    if (params.targetType === "user") {
      if (!params.targetUserId) {
        throw new AppError(ERROR_CODES.VALIDATION_FAILED);
      }

      targetUser = await this.userService.getById(params.targetUserId);
      this.userService.validateAccountStatus(targetUser);

      targetEmail = this.normalizeEmail(targetUser.email);
    } else {
      if (!targetEmail) throw new AppError(ERROR_CODES.VALIDATION_FAILED);
      targetUser = await this.userService.getByEmail(targetEmail);
      this.userService.validateAccountStatus(targetUser);
    }

    const role = await this.roleService.get({
      organizationId: params.organization.id,
      roleId: params.roleId,
      actorId: params.actorId,
    });

    const token = randomBytes(32).toString("base64url");
    const tokenHash = hashString(token);
    const expiresAt = getExpiryTime(config.auth.invitationExpiry);

    let invitation: Invitation;
    try {
      const created = await InvitationModel.create({
        organizationId: toObjectId(params.organization.id),
        roleId: toObjectId(params.roleId),
        targetType: params.targetType,
        ...(targetEmail && {
          targetEmail: this.normalizeEmail(targetEmail),
        }),
        ...(params.targetUserId && {
          targetUserId: toObjectId(params.targetUserId),
        }),
        invitedBy: toObjectId(params.actorId),
        tokenHash,
        expiresAt,
      });

      invitation = this.toInvitation(created.toObject());
    } catch (error) {
      throw mapDatabaseError(error);
    }

    const { html, subject, text } = invitationEmailTemplate({
      expiresAt: invitation.expiresAt.toISOString(),
      inviterName: invitation.invitedBy,
      inviteUrl: `${params.organization.frontendUrl}/accept-invitation/${token}`,
      organizationName: params.organization.name,
      roleName: role.name,
      displayName: targetUser.displayName || "Not available",
    });

    await sendEmail({ html, subject, to: targetEmail, text });

    return invitation;
  }

  async acceptInvite(
    invitationId: InvitationId,
    organizationId: OrganizationId,
    actorId: ActorId,
  ): Promise<{ member: Member; organization: Organization }> {
    const [invitation, organization] = await Promise.all([
      this.findInvitationById(invitationId),
      this.authorizationService.getValidOrganization({
        by: "id",
        organizationId,
      }),
    ]);

    await this.validateInvitationAction(invitation, organizationId, actorId, "accepted");

    const member = await this.memberService.addMember({
      organizationId,
      actorId,
      roleId: invitation.roleId,
      userId: actorId,
      status: "active",
    });

    const updated = await this.updateInvitationStatus(invitationId, organizationId, {
      status: "accepted",
      actionBy: actorId,
    });

    if (!updated) {
      throw new AppError(ERROR_CODES.INTERNAL_SERVER_ERROR);
    }

    return { member, organization };
  }

  async rejectInvitation(
    invitationId: InvitationId,
    organizationId: OrganizationId,
    actorId: ActorId,
  ): Promise<void> {
    const invitation = await this.findInvitationById(invitationId);

    await this.validateInvitationAction(invitation, organizationId, actorId, "rejected");

    const updated = await this.updateInvitationStatus(invitationId, organizationId, {
      status: "rejected",
      actionBy: actorId,
    });

    if (!updated) {
      throw new AppError(ERROR_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async revokeInvitation(
    invitationId: InvitationId,
    organizationId: OrganizationId,
    actorId: ActorId,
  ): Promise<void> {
    const invitation = await this.findInvitationById(invitationId);

    await this.validateInvitationAction(
      invitation,
      organizationId,
      actorId,
      "revoked",
      false,
    );

    let revoked: Invitation | null;
    try {
      const record = await InvitationModel.findOneAndUpdate(
        {
          _id: toObjectId(invitation.id),
          organizationId: toObjectId(organizationId),
          status: "pending",
          expiresAt: { $gt: new Date() },
        },
        {
          $set: {
            status: "revoked",
            actionAt: new Date(),
            actionBy: toObjectId(actorId),
          },
        },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .select("+tokenHash")
        .lean<InvitationDoc>()
        .exec();

      revoked = record ? this.toInvitation(record) : null;
    } catch (error) {
      throw mapDatabaseError(error);
    }

    if (!revoked) {
      throw new AppError(ERROR_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  private async findInvitation(
    criteria: FindInvitationCriteria,
  ): Promise<Invitation | null> {
    try {
      const filter = this.buildFindFilter(criteria);

      const record = await InvitationModel.findOne(filter)
        .select("+tokenHash")
        .lean<InvitationDoc>()
        .exec();

      return record ? this.toInvitation(record) : null;
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  private async findManyInvitations(
    criteria: FindManyInvitationsCriteria,
    options?: FindManyOptions,
  ): Promise<PaginatedResult<Invitation>> {
    try {
      const limit = clampPaginationLimit(options, 50);

      const filter: QueryFilter<InvitationDoc> = {};

      if (criteria.organizationId) {
        filter.organizationId = toObjectId(criteria.organizationId);
      }

      if (criteria.userId) {
        filter.targetUserId = toObjectId(criteria.userId);
      }

      if (criteria.email) {
        filter.targetEmail = this.normalizeEmail(criteria.email);
      }

      if (criteria.status) {
        filter.status = criteria.status;
      }

      if (criteria.activeOnly) {
        filter.status = "pending";
        filter.expiresAt = { $gt: new Date() };
      }

      if (options?.cursor) {
        filter._id = { $gt: toObjectId(options.cursor) };
      }

      const records = await InvitationModel.find(filter)
        .select("+tokenHash")
        .sort({ _id: 1 })
        .limit(limit + 1)
        .lean<InvitationDoc[]>()
        .exec();

      return buildPaginatedResult(records, limit, record => this.toInvitation(record));
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  private async updateInvitationStatus(
    invitationId: InvitationId,
    organizationId: OrganizationId,
    data: {
      status: Exclude<InvitationStatus, "pending" | "revoked"> | "expired";
      actionBy?: ActorId;
    },
  ): Promise<Invitation | null> {
    try {
      const record = await InvitationModel.findOneAndUpdate(
        {
          _id: toObjectId(invitationId),
          organizationId: toObjectId(organizationId),
        },
        {
          $set: {
            status: data.status,
            actionAt: new Date(),
            ...(data.actionBy && { actionBy: toObjectId(data.actionBy) }),
          },
        },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .select("+tokenHash")
        .lean<InvitationDoc>()
        .exec();

      return record ? this.toInvitation(record) : null;
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  private buildFindFilter(criteria: FindInvitationCriteria): QueryFilter<InvitationDoc> {
    const filter: QueryFilter<InvitationDoc> = {};

    switch (criteria.by) {
      case "id":
        filter._id = toObjectId(criteria.invitationId);
        if (criteria.organizationId) {
          filter.organizationId = toObjectId(criteria.organizationId);
        }
        break;

      case "tokenHash":
        filter.tokenHash = criteria.tokenHash;
        break;

      case "user":
        filter.targetUserId = toObjectId(criteria.userId);
        filter.organizationId = toObjectId(criteria.organizationId);
        break;

      case "email":
        filter.targetEmail = this.normalizeEmail(criteria.email);
        if (criteria.organizationId) {
          filter.organizationId = toObjectId(criteria.organizationId);
        }
        break;
    }

    return filter;
  }

  private async validateOrganization(organizationId: OrganizationId): Promise<void> {
    await this.authorizationService.getValidOrganization({
      by: "id",
      organizationId,
    });
  }

  private assertOrganizationOwnership(
    invitation: Invitation,
    organizationId: OrganizationId,
  ): void {
    if (invitation.organizationId !== organizationId) {
      throw new AppError(ERROR_CODES.INVITATION_NOT_FOUND);
    }
  }

  private assertInvitationRecipient(invitation: Invitation, actorId: ActorId): void {
    if (invitation.targetType === "user" && invitation.targetUserId !== actorId) {
      throw new AppError(ERROR_CODES.AUTH_FORBIDDEN);
    }
  }

  private async assertInvitationNotExpired(
    invitation: Invitation,
    actorId: ActorId,
  ): Promise<void> {
    if (invitation.status === "expired") {
      throw new AppError(ERROR_CODES.INVITATION_EXPIRED);
    }

    if (invitation.expiresAt.getTime() > Date.now()) {
      return;
    }

    await this.updateInvitationStatus(invitation.id, invitation.organizationId, {
      status: "expired",
      actionBy: actorId,
    });

    throw new AppError(ERROR_CODES.INVITATION_EXPIRED);
  }

  private assertInvitationTransition(
    invitation: Invitation,
    action: InvitationAction,
  ): void {
    const allowedTransitions = INVITATION_TRANSITIONS[invitation.status];

    if (allowedTransitions.includes(action)) {
      return;
    }

    switch (invitation.status) {
      case "accepted":
        throw new AppError(ERROR_CODES.INVITATION_ALREADY_ACCEPTED);

      case "rejected":
        throw new AppError(ERROR_CODES.INVITATION_ALREADY_REJECTED);

      case "revoked":
        throw new AppError(ERROR_CODES.INVITATION_REVOKED);

      case "expired":
        throw new AppError(ERROR_CODES.INVITATION_EXPIRED);

      case "pending":
        throw new AppError(ERROR_CODES.VALIDATION_FAILED);
    }
  }

  private async validateInvitationAction(
    invitation: Invitation,
    organizationId: OrganizationId,
    actorId: ActorId,
    action: InvitationAction,
    validateRecipient = true,
  ): Promise<void> {
    this.assertOrganizationOwnership(invitation, organizationId);

    if (validateRecipient) {
      this.assertInvitationRecipient(invitation, actorId);
    }

    await this.assertInvitationNotExpired(invitation, actorId);

    this.assertInvitationTransition(invitation, action);
  }

  private async findInvitationById(invitationId: InvitationId): Promise<Invitation> {
    const invitation = await this.findInvitation({
      by: "id",
      invitationId,
    });

    if (!invitation) {
      throw new AppError(ERROR_CODES.INVITATION_NOT_FOUND);
    }

    return invitation;
  }

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  private toInvitation(record: InvitationDoc): Invitation {
    return {
      id: asInvitationId(record._id.toString()),
      organizationId: asOrganizationId(record.organizationId.toString()),
      roleId: asRoleId(record.roleId.toString()),
      targetType: record.targetType,
      ...(record.targetUserId && {
        targetUserId: asUserId(record.targetUserId.toString()),
      }),
      ...(record.targetEmail && { targetEmail: record.targetEmail }),
      invitedBy: asUserId(record.invitedBy.toString()),
      tokenHash: record.tokenHash,
      status: record.status,
      ...(record.actionAt && { actionAt: record.actionAt }),
      ...(record.actionBy && {
        actionBy: asActorId(record.actionBy.toString()),
      }),
      expiresAt: record.expiresAt,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }
}
