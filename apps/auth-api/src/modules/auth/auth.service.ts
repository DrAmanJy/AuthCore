import { randomUUID } from "node:crypto";

import type { ChangePassword } from "@authcore/contracts";
import { config } from "@authcore/config";
import {
  passwordResetEmailTemplate,
  resendVerificationEmailTemplate,
  sendEmail,
  verificationEmailTemplate,
  welcomeEmailTemplate,
} from "@authcore/email";
import { logger } from "@authcore/logger";

import { AppError } from "../../errors/app-error.js";
import { ERROR_CODES } from "../../errors/error-codes.js";
import type {
  ActorId,
  FindManyOptions,
  OrganizationId,
  PaginatedResult,
  RefreshToken,
  Session,
  SessionId,
  User,
  UserId,
} from "../../types/index.js";
import { normalizeEmail } from "../../utils/email.js";
import type { AuthorizationService } from "../organization/authorization/authorization.service.js";
import type { InvitationService } from "../organization/invitations/invitation.service.js";
import type { MembersService } from "../organization/members/member.service.js";
import type { OrganizationService } from "../organization/organization.service.js";
import type { UserService } from "../users/users.service.js";
import type { AccessTokenService } from "./access-token.service.js";
import type {
  CreateSessionResult,
  LoginResult,
  LoginType,
  LogoutType,
  RegisterType,
} from "./auth.types.js";
import type { PasswordService } from "./password.service.js";
import type { RecoveryService } from "./recovery.service.js";
import type { RefreshTokenService } from "./refresh-token.service.js";
import type { SessionService } from "./session.service.js";

/**
 * Orchestrates authentication, recovery, and session workflows across domain services.
 *
 * Non-transactional multi-document workflows (registration, login session+token issuance,
 * refresh rotation, password reset) use ordered writes and explicit compensating cleanup
 * until MongoDB replica-set transactions are introduced.
 */
export class AuthService {
  constructor(
    private readonly userService: UserService,
    private readonly sessionService: SessionService,
    private readonly refreshTokenService: RefreshTokenService,
    private readonly accessTokenService: AccessTokenService,
    private readonly passwordService: PasswordService,
    private readonly recoveryService: RecoveryService,
    private readonly membersService: MembersService,
    private readonly invitationService: InvitationService,
    private readonly organizationService: OrganizationService,
    private readonly authorizationService: AuthorizationService,
  ) {}

  async registerUser(data: RegisterType): Promise<User> {
    const hasInvitation = Boolean(data.InvitationToken);
    const hasOrganization = Boolean(data.organization);

    if (hasInvitation === hasOrganization) {
      throw new AppError(ERROR_CODES.AUTH_ONBOARDING_CONTEXT_REQUIRED);
    }

    const email = normalizeEmail(data.email);

    // Check before expensive Argon2 hashing; DB unique partial index still guards races inside UserService.create().
    const emailExists = await this.userService.existsByEmail(email);
    if (emailExists) {
      throw new AppError(ERROR_CODES.USER_EMAIL_ALREADY_EXISTS);
    }

    const passwordHash = await this.passwordService.hash(data.password);

    const { user, organizationId } = hasInvitation
      ? await this.registerWithInvitation(data, email, passwordHash)
      : await this.registerWithOrganization(data, email, passwordHash);

    logger.info(
      {
        event: "auth.register.success",
        userId: user.id,
        onboardingType: hasInvitation ? "invitation" : "organization",
        organizationId,
      },
      "User registered successfully",
    );

    return user;
  }

  async loginUser(data: LoginType): Promise<LoginResult> {
    const user = await this.userService.getCredentialsByEmail(data.email);

    const isValidPassword = await this.passwordService.verify(
      data.password,
      user.passwordHash,
    );

    if (!isValidPassword) {
      throw new AppError(ERROR_CODES.AUTH_INVALID_CREDENTIALS);
    }

    this.userService.assertAccountCanAuthenticate(user);

    const member = await this.resolveLoginMembership(user.id, data.organizationId);
    this.validateMemberStatus(member);

    const [auth] = await Promise.all([
      this.authorizationService.getMemberAuthorization({
        memberId: member.id,
        userId: member.userId,
        organizationId: member.organizationId,
      }),
      this.userService.recordLogin(user.id),
    ]);

    const session = await this.sessionService.create({
      userId: member.userId,
      memberId: member.id,
      organizationId: member.organizationId,
      device: data.device,
    });

    let refreshToken: RefreshToken;
    try {
      const issued = await this.refreshTokenService.issueInitial({
        sessionId: session.id,
        sessionExpiresAt: session.expiresAt,
      });
      refreshToken = issued.refreshToken;
    } catch (error) {
      await Promise.allSettled([this.sessionService.deleteSystem(session.id)]);
      throw error;
    }

    const accessToken = this.accessTokenService.sign({
      sub: session.userId,
      sid: session.id,
      orgId: session.organizationId,
      memberId: session.memberId,
      jti: randomUUID(),
      type: "access",
      permissions: auth.permissions,
      isOwner: auth.isOwner,
    });

    logger.info(
      {
        event: "auth.login.success",
        userId: user.id,
        sessionId: session.id,
        organizationId: member.organizationId,
      },
      "User logged in successfully",
    );

    const { passwordHash: _passwordHash, ...safeUser } = user;

    return {
      user: safeUser,
      accessToken,
      refreshToken,
    };
  }

  private async registerWithInvitation(
    data: RegisterType,
    email: string,
    passwordHash: string,
  ): Promise<{ user: User; organizationId: OrganizationId }> {
    if (!data.InvitationToken) {
      throw new AppError(ERROR_CODES.AUTH_ONBOARDING_CONTEXT_REQUIRED);
    }

    const invitation = await this.invitationService.getInviteByToken(
      data.InvitationToken,
    );
    if (invitation.expiresAt < new Date()) throw new AppError(ERROR_CODES.INVITATION_EXPIRED);
    if (invitation.status === "accepted") {
      throw new AppError(ERROR_CODES.INVITATION_ALREADY_ACCEPTED);
    }
    if (invitation.status === "rejected") throw new AppError(ERROR_CODES.INVITATION_REJECTED);
    if (invitation.status === "revoked") throw new AppError(ERROR_CODES.INVITATION_REVOKED);
    if (invitation.status === "expired") throw new AppError(ERROR_CODES.INVITATION_EXPIRED);
    if (invitation.targetEmail && invitation.targetEmail !== email) {
      throw new AppError(ERROR_CODES.INVITATION_INVALID);
    }

    const user = await this.userService.create({
      displayName: data.displayName,
      email,
      passwordHash,
      emailVerified: true,
      status: "active",
    });

    const { organization } = await this.invitationService.acceptInvite(
      invitation.id,
      invitation.organizationId,
      user.id,
    );

    const { html, subject, text } = welcomeEmailTemplate({
      displayName: user.displayName,
      occurredAt: new Date().toISOString(),
      signInUrl: `${organization.frontendUrl}/login`,
    });

    await sendEmail({
      html,
      subject,
      to: user.email,
      text,
    });

    return { user, organizationId: organization.id };
  }

  private async registerWithOrganization(
    data: RegisterType,
    email: string,
    passwordHash: string,
  ): Promise<{ user: User; organizationId: OrganizationId }> {
    if (!data.organization) {
      throw new AppError(ERROR_CODES.AUTH_ONBOARDING_CONTEXT_REQUIRED);
    }

    const user = await this.userService.create({
      displayName: data.displayName,
      email,
      passwordHash,
      emailVerified: false,
    });

    const organization = await this.organizationService.create(user.id, {
      frontendUrl: data.organization.frontendUrl,
      name: data.organization.name,
      slug: data.organization.slug,
    });

    const { token, expiresAt } =
      await this.recoveryService.createEmailVerificationToken(user.id);

    const { html, subject, text } = verificationEmailTemplate({
      displayName: user.displayName,
      expiresAt: expiresAt.toISOString(),
      verificationUrl: `${config.app.frontendUrl}/verify-email?token=${token}`,
    });

    await sendEmail({
      html,
      subject,
      to: user.email,
      text,
    });

    return { user, organizationId: organization.id };
  }

  private async resolveLoginMembership(
    userId: UserId,
    organizationId?: OrganizationId,
  ): Promise<Awaited<ReturnType<MembersService["getMemberByUser"]>>> {
    if (organizationId) {
      return this.membersService.getMemberByUser(organizationId, userId);
    }

    const organizations = await this.membersService.getUserOrganizations(userId);

    if (organizations.length === 0) {
      throw new AppError(ERROR_CODES.ORGANIZATION_NOT_FOUND);
    }

    if (organizations.length > 1) {
      throw new AppError(ERROR_CODES.AUTH_ORGANIZATION_SELECTION_REQUIRED, {
        details: {
          organizations: organizations.map(organization => ({
            id: organization.id,
            name: organization.name,
            slug: organization.slug,
          })),
        },
      });
    }

    const organization = organizations[0];

    if (!organization) {
      throw new AppError(ERROR_CODES.ORGANIZATION_NOT_FOUND);
    }

    return this.membersService.getMemberByUser(organization.id, userId);
  }

  private validateMemberStatus(
    member: Awaited<ReturnType<MembersService["getMemberByUser"]>>,
  ): void {
    switch (member.status) {
      case "active":
        return;
      case "removed":
        throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_REMOVED);
      case "suspended":
        throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_SUSPENDED);
      case "invited":
        throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_INVITATION_PENDING);
      case "left":
        throw new AppError(ERROR_CODES.ORGANIZATION_MEMBER_LEFT);
    }
  }
}
