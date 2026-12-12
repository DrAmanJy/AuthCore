// ─────────────────────────────────────────────
// Status & Enum Constants
// ─────────────────────────────────────────────

import type { ApiClientStatus } from "../db/models/api-key.model.js";
import type { InvitationStatus, TargetType } from "../db/models/invitation.model.js";
import type { MemberStatus } from "../db/models/member.model.js";
import type { OrganizationStatus } from "../db/models/organization.model.js";
import type { UserStatus } from "../db/models/user.model.js";

export const VERIFICATION_TOKEN_TYPES = ["EMAIL_VERIFICATION", "PASSWORD_RESET"] as const;

export type VerificationTokenType = (typeof VERIFICATION_TOKEN_TYPES)[number];

export const PERMISSION_SCOPE = ["system", "organization"] as const;

export type PermissionScope = (typeof PERMISSION_SCOPE)[number];

// ─────────────────────────────────────────────
// Branded IDs & Helpers
// ─────────────────────────────────────────────

export type UserId = string & { readonly __brand: "UserId" };
export type ActorId = UserId;
export type OrganizationId = string & { readonly __brand: "OrganizationId" };
export type SessionId = string & { readonly __brand: "SessionId" };
export type RefreshToken = string & { readonly __brand: "RefreshToken" };
export type RefreshTokenHash = string & { readonly __brand: "RefreshTokenHash" };
export type RefreshTokenId = string & { readonly __brand: "RefreshTokenId" };
export type TokenFamilyId = string & { readonly __brand: "TokenFamilyId" };
export type VerificationTokenId = string & { readonly __brand: "VerificationTokenId" };
export type VerificationTokenHash = string & {
  readonly __brand: "VerificationTokenHash";
};
export type MemberId = string & { readonly __brand: "MemberId" };
export type PermissionId = string & { readonly __brand: "PermissionId" };
export type RoleId = string & { readonly __brand: "RoleId" };
export type ApiKeyId = string & { readonly __brand: "ApiKeyId" };
export type KeyHash = string & { readonly __brand: "KeyHash" };
export type InvitationId = string & { readonly __brand: "InvitationId" };

export const asUserId = (id: string): UserId => id as UserId;
export const asActorId = (id: string): ActorId => id as UserId;
export const asOrganizationId = (id: string): OrganizationId => id as OrganizationId;
export const asSessionId = (id: string): SessionId => id as SessionId;
export const asRefreshToken = (token: string): RefreshToken => token as RefreshToken;
export const asRefreshTokenHash = (hash: string): RefreshTokenHash =>
  hash as RefreshTokenHash;
export const asRefreshTokenId = (id: string): RefreshTokenId => id as RefreshTokenId;
export const asTokenFamilyId = (id: string): TokenFamilyId => id as TokenFamilyId;
export const asVerificationTokenId = (id: string): VerificationTokenId =>
  id as VerificationTokenId;
export const asVerificationTokenHash = (hash: string): VerificationTokenHash =>
  hash as VerificationTokenHash;
export const asMemberId = (id: string): MemberId => id as MemberId;
export const asPermissionId = (id: string): PermissionId => id as PermissionId;
export const asRoleId = (id: string): RoleId => id as RoleId;
export const asApiKeyId = (id: string): ApiKeyId => id as ApiKeyId;
export const asKeyHash = (hash: string): KeyHash => hash as KeyHash;
export const asInvitationId = (id: string): InvitationId => id as InvitationId;

// ─────────────────────────────────────────────
// Domain Entities & DTOs
// ─────────────────────────────────────────────

export type CreatedBy = {
  displayName: string;
  id: UserId;
};

export type User = {
  id: UserId;
  email: string;
  displayName: string;
  status: UserStatus;
  lastLoginAt?: Date;
  managedBy?: OrganizationId;
  deletedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
};

export type UserCredentials = User & {
  emailVerified: boolean;
  passwordHash: string;
};

export type CreateUserData = Pick<
  UserCredentials,
  "email" | "passwordHash" | "displayName" | "emailVerified" | "lastLoginAt" | "managedBy"
> &
  Partial<Pick<UserCredentials, "status">>;

export type UpdateUserData = Partial<Omit<CreateUserData, "passwordHash" | "managedBy">>;

export type Device = {
  name: string;
  userAgent: string;
  ip: string;
};

export type Session = {
  id: SessionId;
  userId: UserId;
  memberId:MemberId;
  organizationId: OrganizationId;
  device: Device;
  lastUsedAt: Date;
  expiresAt: Date;
  revokedAt?: Date;
  revokedReason?: string;
  createdAt: Date;
  updatedAt: Date;
};

export type UpdateSessionData = {
  expiresAt?: Date;
  lastUsedAt?: Date;
};

export type RefreshTokenRecord = {
  id: RefreshTokenId;
  sessionId: SessionId;
  tokenHash: RefreshTokenHash;
  tokenFamilyId: TokenFamilyId;
  parentTokenId?: RefreshTokenId;
  expiresAt: Date;
  usedAt?: Date;
  revokedAt?: Date;
  reuseDetected: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type VerificationToken = {
  id: VerificationTokenId;
  userId: UserId;
  type: VerificationTokenType;
  tokenHash: VerificationTokenHash;
  expiresAt: Date;
  usedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
};

export type Organization = {
  id: OrganizationId;
  name: string;
  slug: string;
  status: OrganizationStatus;
  frontendUrl: string;
  deletedAt?: Date;
  createdBy: CreatedBy;
  createdAt: Date;
  updatedAt: Date;
};

export type CreateOrganizationData = Pick<
  Organization,
  "name" | "slug" | "frontendUrl"
> & {
  actorId: ActorId;
};

export type UpdateOrganizationData = Partial<
  Pick<Organization, "name" | "slug" | "status" | "frontendUrl">
>;

export type FindOrganizationCriteria =
  | { by: "id"; organizationId: OrganizationId }
  | { by: "slug"; slug: string }
  | { by: "actor"; actorId: ActorId };

export type Member = {
  id: MemberId;
  organizationId: OrganizationId;
  userId: UserId;
  roleId: RoleId;
  status: MemberStatus;
  invitedBy: CreatedBy;
  joinedAt?: Date;
  isOwner: boolean;
  deletedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
};

export type CreateMemberData = Pick<
  Member,
  "organizationId" | "userId" | "roleId" | "status" | "joinedAt"
> & {
  actorId: ActorId;
  isOwner?: boolean;
};

export type Permission = {
  id: PermissionId;
  scope: PermissionScope;
  organizationId?: OrganizationId;
  key: string;
  description: string;
  createdBy?: CreatedBy;
  deletedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
};

export type CreatePermissionData = Pick<
  Permission,
  "organizationId" | "key" | "description"
> & {
  scope?: PermissionScope;
  createdBy?: ActorId;
};

export type Role = {
  id: RoleId;
  organizationId: OrganizationId;
  name: string;
  permissions: Permission["key"][];
  createdBy: CreatedBy;
  deletedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
};

export type CreateRoleData = Pick<Role, "name" | "organizationId"> & {
  permissionIds: PermissionId[];
  createdBy: ActorId;
};

export type UpdateRoleData = {
  name?: string;
};

export type ApiKey = {
  id: ApiKeyId;
  organizationId: OrganizationId;
  name: string;
  status: ApiClientStatus;
  createdBy: CreatedBy;
  lastUsedAt?: Date;
  revokedAt?: Date;
  deletedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
};

export type ApiKeyCredentials = ApiKey & {
  keyHash: KeyHash;
};

export type Invitation = {
  id: InvitationId;
  organizationId: OrganizationId;
  roleId: RoleId;
  targetType: TargetType;
  targetUserId?: UserId;
  targetEmail?: string;
  invitedBy: UserId;
  tokenHash: string;
  status: InvitationStatus;
  actionAt?: Date;
  actionBy?: ActorId;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
};
