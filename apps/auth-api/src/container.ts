import { AccessTokenService } from "./modules/auth/access-token.service.js";
import { AuthController } from "./modules/auth/auth.controller.js";
import { AuthService } from "./modules/auth/auth.service.js";
import { PasswordService } from "./modules/auth/password.service.js";
import { RecoveryService } from "./modules/auth/recovery.service.js";
import { RefreshTokenService } from "./modules/auth/refresh-token.service.js";
import { SessionService } from "./modules/auth/session.service.js";
import { ApiKeyController } from "./modules/organization/api-keys/api-key.controller.js";
import { ApiKeyService } from "./modules/organization/api-keys/api-key.service.js";
import { AuthorizationService } from "./modules/organization/authorization/authorization.service.js";
import { InvitationController } from "./modules/organization/invitations/invitation.controller.js";
import { InvitationService } from "./modules/organization/invitations/invitation.service.js";
import { MemberController } from "./modules/organization/members/member.controller.js";
import { MembersService } from "./modules/organization/members/member.service.js";
import { OrganizationController } from "./modules/organization/organization.controller.js";
import { OrganizationService } from "./modules/organization/organization.service.js";
import { PermissionController } from "./modules/organization/permission/permission.controller.js";
import { PermissionService } from "./modules/organization/permission/permission.service.js";
import { RoleController } from "./modules/organization/roles/role.controller.js";
import { RoleService } from "./modules/organization/roles/role.service.js";
import { UserController } from "./modules/users/users.controller.js";
import { UserService } from "./modules/users/users.service.js";

const authorizationService = new AuthorizationService();
const sessionService = new SessionService();
const refreshTokenService = new RefreshTokenService();
const accessTokenService = new AccessTokenService();
const passwordService = new PasswordService();
const recoveryService = new RecoveryService();
const organizationService = new OrganizationService(authorizationService);
const apiKeyService = new ApiKeyService();
const memberService = new MembersService();
const roleService = new RoleService();
const permissionService = new PermissionService();

const userService = new UserService();

const invitationService = new InvitationService(
  userService,
  memberService,
  roleService,
  authorizationService,
);
const authService = new AuthService(
  userService,
  sessionService,
  refreshTokenService,
  accessTokenService,
  passwordService,
  recoveryService,
  memberService,
  invitationService,
  organizationService,
  authorizationService,
);

const userController = new UserController(userService);
const authController = new AuthController(authService);
const organizationController = new OrganizationController(organizationService);
const apiKeyController = new ApiKeyController(apiKeyService);
const invitationController = new InvitationController(invitationService);
const memberController = new MemberController(memberService);
const roleController = new RoleController(roleService);
const permissionController = new PermissionController(permissionService);

export {
  userController,
  authController,
  userService,
  sessionService,
  refreshTokenService,
  accessTokenService,
  organizationController,
  apiKeyController,
  authorizationService,
  invitationController,
  memberController,
  roleController,
  permissionController,
};
