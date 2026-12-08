import type {
  Device,
  OrganizationId,
  SessionId,
  User,
  UserId,
} from "../../types/index.js";

export type RegisterType = {
  displayName: string;
  email: string;
  password: string;
  organization?: { frontendUrl: string; name: string; slug: string };
  InvitationToken?: string;
};

export type LoginType = {
  email: string;
  password: string;
  organizationId?: OrganizationId;
  device: Device;
};

export type LoginResult = {
  user: User;
  accessToken: string;
  refreshToken: RefreshToken;
};

export type RefreshToken = string;

export type CreateSessionResult = {
  accessToken: string;
  refreshToken: RefreshToken;
};

export type CreateSessionType = {
  userId: UserId;
  organizationId: OrganizationId;
  device: Device;
  permissions?: string[];
  isOwner?: boolean;
};

export type RevokeSessionType = {
  userId: UserId;
  organizationId: OrganizationId;
  reason?: string;
};

export type FindUserAllSessionType = {
  userId: UserId;
  organizationId: OrganizationId;
  activeOnly?: boolean;
};

export type AccessTokenPayload = {
  sub: UserId;
  sid: SessionId;
  orgId: OrganizationId;
  jti: string;
  permissions: string[];
  isOwner?: boolean;
  type: "access";
};

export type LogoutType = {
  userId: UserId;
  organizationId: OrganizationId;
};

export type RecoveryTokenType = "EMAIL_VERIFICATION" | "PASSWORD_RESET";

export type CreateRecoveryTokenData = {
  userId: UserId;
  type: RecoveryTokenType;
  expiresAt: Date;
};

export type RecoveryTokenResult = {
  token: string;
  expiresAt: Date;
};

export type verifyEmailType = {
  token: string;
  email: string;
};
