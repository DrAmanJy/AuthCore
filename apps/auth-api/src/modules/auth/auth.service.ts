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

  async logoutUser(data: LogoutType): Promise<Session> {
    // Revoke session first so access tokens fail immediately even if token cleanup fails.
    const session = await this.sessionService.revoke(
      data.sessionId,
      data.userId,
      "User logout",
    );

    await this.refreshTokenService.revokeBySessionIds([session.id]);

    logger.info(
      {
        event: "auth.logout.success",
        userId: data.userId,
        sessionId: session.id,
        organizationId: data.organizationId,
      },
      "User logged out successfully",
    );

    return session;
  }

  async refreshAccessToken(refreshToken: RefreshToken): Promise<CreateSessionResult> {
    const now = new Date();
    const consumeResult = await this.refreshTokenService.consume(refreshToken, now);

    if (consumeResult.status === "reuse_detected") {
      return this.handleRefreshTokenReuse(consumeResult.token, now);
    }

    if (consumeResult.status !== "success") {
      throw new AppError(ERROR_CODES.AUTH_INVALID_REFRESH_TOKEN);
    }

    const consumedToken = consumeResult.token;
    let session: Session;

    try {
      session = await this.sessionService.touchAndValidateForRefresh(
        consumedToken.sessionId,
        now,
      );
    } catch (error) {
      await Promise.allSettled([
        this.refreshTokenService.revokeFamily(consumedToken.tokenFamilyId, now),
      ]);
      throw error;
    }

    try {
      const auth = await this.authorizationService.getMemberAuthorization({
        memberId: session.memberId,
        userId: session.userId,
        organizationId: session.organizationId,
      });

      const { refreshToken: newRefreshToken } =
        await this.refreshTokenService.issueReplacement({
          sessionId: session.id,
          parentTokenId: consumedToken.id,
          tokenFamilyId: consumedToken.tokenFamilyId,
          sessionExpiresAt: session.expiresAt,
        });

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
          event: "auth.token.refresh.success",
          sessionId: session.id,
          userId: session.userId,
        },
        "Access token refreshed successfully",
      );

      return {
        refreshToken: newRefreshToken,
        accessToken,
      };
    } catch (error) {
      // Fail closed: revoke session and token family so no half-rotated state persists.
      await Promise.allSettled([
        this.sessionService.revokeSystem(
          session.id,
          "Refresh token rotation failed",
          now,
        ),
        this.refreshTokenService.revokeFamily(consumedToken.tokenFamilyId, now),
      ]);
      throw error;
    }
  }

  async verifyEmail(token: string): Promise<void> {
    const verificationToken =
      await this.recoveryService.consumeEmailVerificationToken(token);

    try {
      await this.userService.verifyEmail(verificationToken.userId);
    } catch (error) {
      if (!(error instanceof AppError)) {
        await Promise.allSettled([
          this.recoveryService.releaseConsumedToken(verificationToken.id),
        ]);
      }
      throw error;
    }

    logger.info(
      { event: "auth.email.verify.success", userId: verificationToken.userId },
      "Email verified successfully",
    );
  }

  async resendVerification(email: string): Promise<void> {
    const user = await this.userService.getByEmail(email);

    if (user.status !== "pending") {
      throw new AppError(ERROR_CODES.USER_ALREADY_ACTIVE);
    }

    const { token, expiresAt } =
      await this.recoveryService.createEmailVerificationToken(user.id);

    const { html, subject, text } = resendVerificationEmailTemplate({
      displayName: user.displayName,
      expiresAt: expiresAt.toISOString(),
      verificationUrl: `${config.app.frontendUrl}/verify-email?token=${token}`,
    });

    await sendEmail({ html, subject, to: user.email, text });

    logger.info(
      {
        event: "auth.email.verification.resend.requested",
        userId: user.id,
      },
      "Verification email resend requested",
    );
  }

  async forgotPassword(email: string): Promise<void> {
    const user = await this.userService.getCredentialsByEmail(email);

    this.userService.assertAccountCanAuthenticate(user);

    const { token, expiresAt } =
      await this.recoveryService.createPasswordResetToken(user.id);

    const { html, subject, text } = passwordResetEmailTemplate({
      displayName: user.displayName,
      expiresAt: expiresAt.toISOString(),
      resetUrl: `${config.app.frontendUrl}/change-password?token=${token}`,
    });

    await sendEmail({ html, subject, to: user.email, text });

    logger.info(
      {
        event: "auth.password.reset.requested",
        userId: user.id,
      },
      "Password reset requested",
    );
  }

  async resetPassword(token: string, password: string): Promise<User> {
    await this.recoveryService.getTokenSubject(token, "PASSWORD_RESET");

    const passwordHash = await this.passwordService.hash(password);
    const consumedToken = await this.recoveryService.consumePasswordResetToken(token);

    let user: User;
    try {
      user = await this.userService.updatePasswordHash(
        consumedToken.userId,
        passwordHash,
      );
    } catch (error) {
      if (!(error instanceof AppError)) {
        await Promise.allSettled([
          this.recoveryService.releaseConsumedToken(consumedToken.id),
        ]);
      }
      throw error;
    }

    const revoked = await this.sessionService.revokeAllForUser(
      user.id,
      undefined,
      "Password reset",
    );
    await this.refreshTokenService.revokeBySessionIds(revoked.sessionIds);

    logger.info(
      { event: "auth.password.reset.success", userId: user.id },
      "Password reset successfully",
    );

    return user;
  }

  async changePassword(userId: UserId, data: ChangePassword): Promise<User> {
    if (data.currentPassword === data.newPassword) {
      throw new AppError(ERROR_CODES.AUTH_NEW_PASSWORD_SAME_AS_CURRENT);
    }

    const user = await this.userService.getCredentialsById(userId);

    this.userService.assertAccountCanAuthenticate(user);

    const isValidPassword = await this.passwordService.verify(
      data.currentPassword,
      user.passwordHash,
    );

    if (!isValidPassword) {
      throw new AppError(ERROR_CODES.AUTH_INVALID_CREDENTIALS);
    }

    const passwordHash = await this.passwordService.hash(data.newPassword);

    const [updatedUser, revoked] = await Promise.all([
      this.userService.updatePasswordHash(userId, passwordHash),
      this.sessionService.revokeAllForUser(userId, undefined, "Password changed"),
    ]);

    await this.refreshTokenService.revokeBySessionIds(revoked.sessionIds);

    logger.info(
      {
        event: "auth.password.change.success",
        userId: updatedUser.id,
      },
      "Password changed successfully",
    );

    return updatedUser;
  }

  async getSessions(
    organizationId: OrganizationId,
    userId: UserId,
    options?: FindManyOptions,
  ): Promise<PaginatedResult<Session>> {
    return this.sessionService.listByUser(
      {
        organizationId,
        userId,
        activeOnly: true,
      },
      options,
    );
  }

  async revokeSession(sessionId: SessionId, actorId: ActorId): Promise<Session> {
    const session = await this.sessionService.revoke(
      sessionId,
      actorId,
      "User revoked session",
    );
    await this.refreshTokenService.revokeBySessionIds([session.id]);

    logger.info(
      {
        event: "auth.session.revoked",
        organizationId: session.organizationId,
        sessionId: session.id,
        userId: session.userId,
      },
      "Session revoked successfully",
    );

    return session;
  }

  async revokeAllSessions(
    organizationId: OrganizationId,
    userId: UserId,
  ): Promise<number> {
    const revoked = await this.sessionService.revokeAllForUser(
      userId,
      organizationId,
      "User revoked all sessions",
    );
    await this.refreshTokenService.revokeBySessionIds(revoked.sessionIds);

    logger.info(
      {
        event: "auth.sessions.revoked_all",
        organizationId,
        userId,
        count: revoked.count,
      },
      "All user sessions revoked successfully",
    );

    return revoked.count;
  }

  async revokeOtherSessions(
    sessionId: SessionId,
    organizationId: OrganizationId,
    userId: UserId,
  ): Promise<number> {
    const revoked = await this.sessionService.revokeOthersForUser(
      sessionId,
      userId,
      organizationId,
      "User revoked other sessions",
    );
    await this.refreshTokenService.revokeBySessionIds(revoked.sessionIds);

    logger.info(
      {
        event: "auth.sessions.revoked_others",
        organizationId,
        userId,
        preservedSessionId: sessionId,
        count: revoked.count,
      },
      "Other user sessions revoked successfully",
    );

    return revoked.count;
  }

  private async handleRefreshTokenReuse(
    replayedToken: {
      id: Parameters<RefreshTokenService["markReuseDetected"]>[0];
      sessionId: SessionId;
      tokenFamilyId: Parameters<RefreshTokenService["revokeFamily"]>[0];
    },
    now: Date,
  ): Promise<never> {
    const session = await this.sessionService.findById(replayedToken.sessionId);

    if (!session) {
      await this.refreshTokenService.revokeFamily(replayedToken.tokenFamilyId, now);
      throw new AppError(ERROR_CODES.AUTH_SESSION_NOT_FOUND);
    }

    if (session.revokedAt) {
      await this.refreshTokenService.revokeFamily(replayedToken.tokenFamilyId, now);
      throw new AppError(ERROR_CODES.AUTH_INVALID_REFRESH_TOKEN);
    }

    if (session.expiresAt <= now) {
      await this.refreshTokenService.revokeFamily(replayedToken.tokenFamilyId, now);
      throw new AppError(ERROR_CODES.AUTH_SESSION_EXPIRED);
    }

    // Revoke session first so access tokens fail immediately.
    await this.sessionService.revokeSystem(
      session.id,
      "Refresh token reuse detected",
      now,
    );

    await Promise.all([
      this.refreshTokenService.markReuseDetected(replayedToken.id),
      this.refreshTokenService.revokeFamily(replayedToken.tokenFamilyId, now),
      this.refreshTokenService.revokeBySessionIds([session.id], now),
    ]);

    logger.warn(
      {
        event: "auth.refresh_token.reuse_detected",
        sessionId: session.id,
        userId: session.userId,
        organizationId: session.organizationId,
        tokenFamilyId: replayedToken.tokenFamilyId,
        replayedTokenId: replayedToken.id,
      },
      "Refresh token reuse detected; session and token family revoked",
    );

    throw new AppError(ERROR_CODES.AUTH_REFRESH_TOKEN_REUSE_DETECTED);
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
