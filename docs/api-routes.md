# API Routes & Working Status

All API routes are mounted under `/api` ([app.ts](../apps/auth-api/src/app/app.ts)).

## Response & Error Envelopes

- **Success (`200` / `201`)**:
  ```json
  { "success": true, "message": "...", "data": {} }
  ```
- **No Content (`204`)**: Empty response body.
- **Paginated (`200`)** (`?limit=20&cursor=<objectId>`, `limit` clamped to `1..100`):
  ```json
  {
    "success": true,
    "message": "...",
    "data": {
      "items": [],
      "nextCursor": null,
      "pagination": { "nextCursor": null, "hasNextPage": false }
    }
  }
  ```
- **Error (`4xx` / `5xx`)**:
  ```json
  {
    "success": false,
    "error": { "code": "ERROR_CODE", "message": "...", "requestId": "req_...", "details": [] }
  }
  ```

### Status Legend

- **Implemented & Type-Checked**: Route, controller, and service compile cleanly and follow current interfaces.
- **Partial / Caveat**: Implemented and compiling, with validation or integration caveats noted.
- **Unmounted**: Implemented in code or stubbed, not currently registered on the Express router.

---

## 1. Health (`/api/health`)

| Method | Path | Auth | Validation | Status | Notes |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/api/health/live` | Public | — | Implemented & Type-Checked | Returns `{ status: "ok", timestamp, uptime }` |

---

## 2. Authentication (`/api/v1/auth`)

| Method | Path | Auth | Validation | Status | Notes |
| --- | --- | --- | --- | --- | --- |
| `POST` | `/api/v1/auth/register` | Public | `registerSchema` | Implemented & Type-Checked | Supports `organization` onboarding or `InvitationToken` onboarding |
| `POST` | `/api/v1/auth/login` | Public | `loginSchema` | Implemented & Type-Checked | `loginSchema` requires `organizationId`, `email`, `password`; sets refresh cookie and returns `{ user, accessToken }` |
| `POST` | `/api/v1/auth/refresh-token` | Refresh Cookie | Cookie presence | Implemented & Type-Checked | Rotates refresh cookie and returns new `accessToken` string in `data` |
| `POST` | `/api/v1/auth/logout` | Bearer JWT | — | Implemented & Type-Checked | Revokes current session (`sid`) + refresh tokens, clears cookie, returns revoked `Session` |
| `POST` | `/api/v1/auth/verify-email` | Public | None on route | Partial / Caveat | Body expects `{ token }`; returns `204`. Missing `validateBody(verifyEmailSchema)` on route |
| `POST` | `/api/v1/auth/resend-verification` | Public | None on route | Partial / Caveat | Body expects `{ email }`; returns `204`. Missing `validateBody` middleware on route |
| `POST` | `/api/v1/auth/forgot-password` | Public | `forgotPasswordSchema` | Implemented & Type-Checked | Sends password reset email; returns `204` |
| `POST` | `/api/v1/auth/reset-password` | Public | `resetPasswordSchema` | Implemented & Type-Checked | Updates password, revokes all sessions & refresh tokens; returns `204` |
| `POST` | `/api/v1/auth/change-password` | Bearer JWT | `changePasswordSchema` | Implemented & Type-Checked | Verifies current password, updates hash, revokes all sessions & refresh tokens; returns `204` |
| `GET` | `/api/v1/auth/sessions` | Bearer JWT | Query pagination | Implemented & Type-Checked | Lists active sessions for `(orgId, sub)` |
| `DELETE` | `/api/v1/auth/sessions/others` | Bearer JWT | — | Implemented & Type-Checked | Revokes all active sessions in `orgId` except current `sid`; returns count |
| `DELETE` | `/api/v1/auth/sessions/:sessionId` | Bearer JWT | — | Implemented & Type-Checked | Revokes single owned session + its refresh tokens; returns `Session` |
| `DELETE` | `/api/v1/auth/sessions` | Bearer JWT | — | Implemented & Type-Checked | Revokes all active sessions in `orgId`; returns count |

---

## 3. Users (`/api/v1/users`)

All routes require `validateAccessToken` (Bearer JWT).

| Method | Path | Auth | Validation | Status | Notes |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/api/v1/users/me` | Bearer JWT | — | Implemented & Type-Checked | Returns authenticated `User` |
| `PATCH` | `/api/v1/users/profile` | Bearer JWT | `updateUserProfile` | Implemented & Type-Checked | Updates `displayName` |
| `GET` | `/api/v1/users/invitation` | Bearer JWT | Query pagination | Implemented & Type-Checked | Lists active `targetUserId` invitations (email-only invites without `targetUserId` are not matched) |
| `POST` | `/api/v1/users/:organizationId/invitation/:invitationId/accept` | Bearer JWT | — | Implemented & Type-Checked | Accepts invite and adds active member; returns `204` |
| `POST` | `/api/v1/users/:organizationId/invitation/:invitationId/reject` | Bearer JWT | — | Implemented & Type-Checked | Rejects invite; returns `204` |

---

## 4. Organizations (`/api/v1/organizations`)

All routes require `validateAccessToken` (Bearer JWT). Routes inside `/:organizationId/*` (except the two unscoped invitation action routes) also run `resolveOrgContext` + `requirePermission`.

### Organization & Unscoped Invitations

| Method | Path | Permission | Validation | Status | Notes |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/api/v1/organizations/` | Authenticated | Query pagination | Implemented & Type-Checked | Lists organizations created by current user |
| `POST` | `/api/v1/organizations/` | Authenticated | None on route | Partial / Caveat | Creates org, default role, and owner member; missing `validateBody` middleware |
| `POST` | `/api/v1/organizations/:organizationId/invitations/:invitationId/accept` | Authenticated | — | Implemented & Type-Checked | Unscoped invite acceptance for non-members; returns `204` |
| `POST` | `/api/v1/organizations/:organizationId/invitations/:invitationId/reject` | Authenticated | — | Implemented & Type-Checked | Unscoped invite rejection for non-members; returns `204` |
| `PATCH` | `/api/v1/organizations/:organizationId/` | `org:update` | None on route | Partial / Caveat | Updates `name` / `frontendUrl`; missing `validateBody` middleware |
| `DELETE` | `/api/v1/organizations/:organizationId/` | `org:delete` | — | Implemented & Type-Checked | Soft-deletes organization |

### Invitations (`/api/v1/organizations/:organizationId/invitations`)

| Method | Path | Permission | Validation | Status | Notes |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/api/v1/organizations/:organizationId/invitations/` | `members:read` | Query pagination | Implemented & Type-Checked | Lists pending invitations for the organization |
| `POST` | `/api/v1/organizations/:organizationId/invitations/` | `members:invite` | None on route | Partial / Caveat | Missing `validateBody(sendInvitationSchema)`; `targetType: "email"` looks up an existing user by email |
| `DELETE` | `/api/v1/organizations/:organizationId/invitations/:invitationId` | `members:invite` | — | Implemented & Type-Checked | Revokes pending invitation; returns `204` |

### Roles (`/api/v1/organizations/:organizationId/roles`)

| Method | Path | Permission | Validation | Status | Notes |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/api/v1/organizations/:organizationId/roles/` | `roles:read` | Query pagination | Implemented & Type-Checked | Lists roles for organization |
| `POST` | `/api/v1/organizations/:organizationId/roles/` | `roles:create` | None on route | Partial / Caveat | Missing `validateBody(createRoleSchema)` |
| `GET` | `/api/v1/organizations/:organizationId/roles/:roleId` | `roles:read` | — | Implemented & Type-Checked | Returns organization-scoped role |
| `PATCH` | `/api/v1/organizations/:organizationId/roles/:roleId` | `roles:update` | None on route | Partial / Caveat | Updates role `name`; missing `validateBody(updateRoleSchema)` |
| `DELETE` | `/api/v1/organizations/:organizationId/roles/:roleId` | `roles:delete` | — | Implemented & Type-Checked | Soft-deletes role (guards against roles in active/invited use) |
| `POST` | `/api/v1/organizations/:organizationId/roles/:roleId/add` | `roles:update` | None on route | Partial / Caveat | Adds `permissionIds` to role; missing `validateBody` |
| `POST` | `/api/v1/organizations/:organizationId/roles/:roleId/remove` | `roles:update` | None on route | Partial / Caveat | Removes `permissionIds` from role; missing `validateBody` |

### Members (`/api/v1/organizations/:organizationId/members`)

| Method | Path | Permission | Validation | Status | Notes |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/api/v1/organizations/:organizationId/members/` | `members:read` | Query pagination | Implemented & Type-Checked | Lists organization members |
| `GET` | `/api/v1/organizations/:organizationId/members/:memberId` | `members:read` | — | Implemented & Type-Checked | Returns single member |
| `PATCH` | `/api/v1/organizations/:organizationId/members/:memberId/role` | `members:update` | None on route | Partial / Caveat | Changes member role; missing `validateBody` |
| `POST` | `/api/v1/organizations/:organizationId/members/transfer-ownership` | `org:transfer` | None on route | Partial / Caveat | Transfers org ownership; missing `validateBody` |
| `POST` | `/api/v1/organizations/:organizationId/members/:memberId/activate` | `members:update` | — | Implemented & Type-Checked | Reactivates suspended member |
| `POST` | `/api/v1/organizations/:organizationId/members/:memberId/suspend` | `members:update` | — | Implemented & Type-Checked | Suspends member (guards last owner) |
| `DELETE` | `/api/v1/organizations/:organizationId/members/:memberId` | `members:remove` | — | Implemented & Type-Checked | Removes member (guards last owner) |

### API Keys (`/api/v1/organizations/:organizationId/api-keys`)

| Method | Path | Permission | Validation | Status | Notes |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/api/v1/organizations/:organizationId/api-keys/` | `api_keys:read` | Query pagination | Implemented & Type-Checked | Lists organization API keys (hashes omitted) |
| `POST` | `/api/v1/organizations/:organizationId/api-keys/` | `api_keys:create` | None on route | Partial / Caveat | Creates server-generated key; missing `validateBody` |
| `GET` | `/api/v1/organizations/:organizationId/api-keys/:apiKeyId` | `api_keys:read` | — | Implemented & Type-Checked | Returns API key metadata |
| `PATCH` | `/api/v1/organizations/:organizationId/api-keys/:key/revoke` | `api_keys:revoke` | — | Implemented & Type-Checked | Revokes API key using raw `:key` param |
| `DELETE` | `/api/v1/organizations/:organizationId/api-keys/:apiKeyId` | `api_keys:delete` | — | Implemented & Type-Checked | Soft-deletes API key |

### Permissions (`/api/v1/organizations/:organizationId/permissions`)

| Method | Path | Permission | Validation | Status | Notes |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/api/v1/organizations/:organizationId/permissions/` | `perm:read` | Query pagination | Implemented & Type-Checked | Lists organization permissions |
| `GET` | `/api/v1/organizations/:organizationId/permissions/role/:roleId` | `perm:read` | Query pagination | Implemented & Type-Checked | Lists permissions assigned to a role |
| `GET` | `/api/v1/organizations/:organizationId/permissions/:permissionId` | `perm:read` | — | Implemented & Type-Checked | Returns single permission |
| `POST` | `/api/v1/organizations/:organizationId/permissions/` | `perm:create` | None on route | Partial / Caveat | Creates custom permission; missing `validateBody` |
| `PATCH` | `/api/v1/organizations/:organizationId/permissions/:permissionId` | `perm:update` | None on route | Partial / Caveat | Updates permission; missing `validateBody` |
| `DELETE` | `/api/v1/organizations/:organizationId/permissions/:permissionId` | `perm:delete` | — | Implemented & Type-Checked | Soft-deletes permission |

---

## 5. Unmounted / Disabled Code Paths

- **Service-to-Service API-Key Routes** (`organization.service.routes.ts`): Commented out in [routes.ts](../apps/auth-api/src/app/routes.ts#L16-L17).
- **Admin User Controller Methods**: `UserController.getById` and `UserController.listUsers` are implemented in [users.controller.ts](../apps/auth-api/src/modules/users/users.controller.ts), but not mounted in [users.routes.ts](../apps/auth-api/src/modules/users/users.routes.ts).
- **Unused Controller Methods**: `OrganizationController.getOrganizationBySlug`, `OrganizationController.getOrganization`, and `MemberController.createMember` exist on controllers without mounted routes.
