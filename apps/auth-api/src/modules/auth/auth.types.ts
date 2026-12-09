import type { Login, Register } from "@authcore/contracts";

import type {
  Device,
  MemberId,
  OrganizationId,
  SessionId,
  User,
  UserId,
} from "../../types/index.js";

export type RegisterType = Register;

export type LoginType = Omit<Login, "organizationId"> & {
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
  memberId: MemberId;
  organizationId: OrganizationId;
  device: Device;
};

export type RevokeSessionType = {
  userId: UserId;
  organizationId: OrganizationId;
  reason?: string;
};

export type FindUserAllSessionType = {
  userId: UserId;
  organizationId?: OrganizationId;
  activeOnly?: boolean;
};

export type AccessTokenPayload = {
  sub: UserId;
  sid: SessionId;

  orgId: OrganizationId;
  memberId: MemberId;

  jti: string;
  type: "access";

  permissions: string[];
  isOwner?: boolean;
};

export type LogoutType = {
  userId: UserId;
  organizationId: OrganizationId;
  sessionId: SessionId;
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
