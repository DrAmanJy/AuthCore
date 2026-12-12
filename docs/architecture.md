# Architecture Guide

## Monorepo Layout

```text
AuthCore/
├── apps/
│   └── auth-api/                 # Express 5 REST API (auth, users, organizations, RBAC)
└── packages/
    ├── config/                   # @authcore/config — Zod-validated environment configuration
    ├── contracts/                # @authcore/contracts — Shared Zod schemas, types, permissions
    ├── email/                    # @authcore/email — Resend transport & HTML/text templates
    └── logger/                   # @authcore/logger — Pino logger & AsyncLocalStorage requestContext
```

All shared Zod schemas, environment validation, email templates/transport, and logging configuration live inside `packages/*`; `apps/auth-api` consumes them via workspace imports.

---

## `apps/auth-api` Service Ownership

Each domain service in `apps/auth-api` owns a single persistence model or stateless responsibility, wired through constructor dependency injection in [container.ts](../apps/auth-api/src/container.ts):

| Service | Owns | Key Responsibilities |
| --- | --- | --- |
| `UserService` | `UserModel` | User CRUD, credential lookup (`+passwordHash`), email existence/active checks, profile updates, login timestamp, email verification, soft/hard delete, account status assertions |
| `SessionService` | `SessionModel` | Session creation, active snapshot projection, paginated user listing, active session counting, throttled `lastUsedAt` updates, expiry extension, device updates, single/bulk revocation returning `{ count, sessionIds }` |
| `RefreshTokenService` | `RefreshTokenModel` | 64-byte token generation, HMAC-SHA-256 hashing (with legacy SHA-256 lookup fallback), initial/replacement issuance, atomic token consumption, family/session revocation, reuse flagging, paginated history |
| `AccessTokenService` | Stateless | RS256 JWT signing and verification (issuer, audience, `kid`, expiry, and `@authcore/contracts` Zod claims validation) |
| `RecoveryService` | `VerificationTokenModel` | Creation, prior-token invalidation, subject lookup, atomic consumption, and compensating release for email verification and password reset tokens |
| `PasswordService` | Stateless | Argon2 password hashing and verification |
| `AuthorizationService` | `OrganizationModel`, `MemberModel`, `RoleModel`, `ApiKeyModel` | `OrgContext` resolution, `getMemberAuthorization({ memberId, userId, organizationId })`, active membership check, API key lookup |
| `AuthService` | Orchestrator | Coordinates registration, login, current-session logout, refresh rotation, email verification, password recovery/change, and session management |
| `OrganizationService` | `OrganizationModel` | Organization creation (including initial owner member & role), lookup, update, soft delete |
| `MembersService` | `MemberModel` | Membership CRUD, role changes, suspend/activate/leave, ownership transfer, last-owner protection |
| `RoleService` | `RoleModel` | Role CRUD, permission attachment/removal, in-use deletion protection |
| `PermissionService` | `PermissionModel` | Organization/system permission CRUD and role-scoped permission listing |
| `InvitationService` | `InvitationModel` | Invitation creation + email dispatch, state-machine transitions (`pending` -> `accepted` / `rejected` / `revoked` / `expired`) |
| `ApiKeyService` | `ApiKeyModel` | Server-generated 64-byte API keys, HMAC-SHA-256 hashing, revocation, soft deletion |

---

## Request Lifecycle & Middleware Pipeline

1. **Request Context & Security** ([app.ts](../apps/auth-api/src/app/app.ts)):
   - `requestId` assigns `req.requestId` / `X-Request-Id` and binds `requestContext.run({ requestId }, next)` from `@authcore/logger`.
   - `helmet()`, `cors({ origin, credentials: true })`, `express.json()`, and `cookieParser()`.
2. **Authentication (`validateAccessToken`)** ([token.middleware.ts](../apps/auth-api/src/middlewares/token.middleware.ts)):
   - Extracts `Bearer <token>` and verifies signature + claims via `AccessTokenService.verifyBearer()`.
   - Executes three concurrent indexed lookups (`Promise.all`):
     - `SessionService.getActiveSnapshot(sid)` (`revokedAt` absent and `expiresAt > now`)
     - `UserService.isActive(sub)` (`active`, `emailVerified: true`, not deleted)
     - `AuthorizationService.isMembershipActive({ memberId, userId: sub, organizationId: orgId })`
   - Verifies `sub`, `orgId`, and `memberId` match the active session snapshot.
3. **Organization Context & RBAC** ([permission.ts](../apps/auth-api/src/middlewares/permission.ts)):
   - `resolveOrgContext` verifies `req.params.organizationId` matches the token's `orgId` and loads `{ organization, member, role, isOwner, permissions }`.
   - `requirePermission(...)` and `requireAnyPermission(...)` enforce permissions (organization owners bypass granular checks via `isOwner`).
4. **Error Handling** ([error-handler.ts](../apps/auth-api/src/errors/error-handler.ts)):
   - Maps `AppError`, `ZodError`, `InvalidObjectIdError`, `DuplicateKeyError`, `DatabaseConnectionError`, and unexpected errors into a consistent JSON `ErrorResponse` containing `requestId`.

---

## Database Models & Indexing Highlights

- **`UserModel`**: Unique partial index on `email` where `deletedAt` does not exist; compound `{ deletedAt: 1, _id: 1 }`.
- **`SessionModel`**: TTL index on `expiresAt` (`expireAfterSeconds: 0`); partial active-session indexes on `{ userId, organizationId, expiresAt, _id }`, `{ userId, expiresAt, _id }`, and `{ organizationId }` where `revokedAt` does not exist.
- **`RefreshTokenModel`**: Unique index on `tokenHash`; TTL index on `expiresAt` (`expireAfterSeconds: 0`); `{ sessionId: 1, _id: -1 }`; partial `{ sessionId: 1 }` where `revokedAt: null`; `{ tokenFamilyId: 1, revokedAt: 1 }`.
- **`VerificationTokenModel`**: Unique index on `tokenHash`; `{ userId: 1, type: 1 }`; TTL index on `expiresAt` (`expireAfterSeconds: 0`).

---

## Non-Transactional Workflows (Transaction Roadmap)

MongoDB multi-document transactions are not yet enabled (standalone MongoDB compatibility). Multi-write workflows currently use ordered writes and explicit compensating cleanup:

- **Registration**: Creates `User`, then `Organization` + default `Role` + owner `Member` (or accepts invitation), then recovery token.
- **Login**: Creates `Session` then initial `RefreshToken` (`deleteSystem` cleans up the session if initial token issuance fails).
- **Refresh Rotation**: Atomically consumes old `RefreshToken`, validates/touches `Session`, resolves `AuthorizationService`, and issues replacement `RefreshToken` (fail-closed recovery revokes the session and token family on post-consumption failure).
- **Email Verification & Password Reset**: Atomically consumes `VerificationToken` then updates `User` (`releaseConsumedToken` restores the token on transient non-application DB errors).
- **Organization Creation**: Creates `Organization`, `Role`, and owner `Member` in separate writes.
