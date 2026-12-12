# Security & Authentication Design

## Access Tokens (Stateless RS256 JWTs)

- **Signing**: [AccessTokenService](../apps/auth-api/src/modules/auth/access-token.service.ts) signs tokens exclusively with `RS256`, setting `issuer`, `audience: payload.orgId`, `keyid`, and `expiresIn` from `@authcore/config`.
- **Verification**:
  - `verify(token, organizationId)` enforces `algorithms: ["RS256"]`, `issuer`, `audience`, `exp`, and `header.kid === config.auth.jwtKeyId`.
  - `verifyBearer(token)` enforces the same checks plus `claims.aud === claims.orgId` for non-org-parameterized routes.
  - Decoded payloads are validated at runtime against `accessTokenClaimsSchema` from `@authcore/contracts` (never trusted via TypeScript type assertions alone).
- **Middleware Binding**: Every authenticated route confirms the token's `sub`, `orgId`, and `memberId` match an active `Session`, an active/verified `User`, and an active `Member`.

---

## Refresh Tokens & Replay Detection

- **Entropy & Hashing**:
  - Tokens are generated with `crypto.randomBytes(64).toString("base64url")`.
  - Stored hashes use HMAC-SHA-256 keyed with `HASH_PEPPER` (`hashString()`), with temporary dual-hash `$in` lookup supporting legacy unpeppered SHA-256 tokens during migration.
  - Token hashes are excluded from public listing responses (`select("-tokenHash")`).
- **Token Family Invariant**: One `tokenFamilyId` belongs to exactly one `sessionId`.
- **Atomic Rotation & Concurrent Refresh Safety**:
  1. `RefreshTokenService.consume()` atomically sets `usedAt = now` only when `usedAt: null`, `revokedAt: null`, and `expiresAt > now`.
  2. On miss, `consume()` checks `revokedAt` **before** `usedAt` so previously revoked tokens (e.g., from normal logout) return `"revoked"` and are rejected without triggering false theft alerts.
  3. If an unrevoked token already has `usedAt` set, `consume()` returns `"reuse_detected"`.
- **Replay Attack Response**:
  - `AuthService` verifies the associated session is still active.
  - If active: revokes the session first, marks `reuseDetected: true` on the replayed token, revokes the entire `tokenFamilyId`, revokes all tokens for the session, logs `auth.refresh_token.reuse_detected`, and throws `AUTH_REFRESH_TOKEN_REUSE_DETECTED` (`401`).
- **Fail-Closed Rotation**:
  - `AuthorizationService.getMemberAuthorization({ memberId, userId, organizationId })` runs **before** creating a replacement refresh token, preventing suspended/removed members from receiving unusable tokens.
  - Any error after consuming the old token triggers fail-closed revocation of both the session and token family.

---

## Sessions & Ownership Controls

- **Cookie Configuration**: Refresh tokens are stored in `httpOnly` cookies (`__Host-refresh_token` in production with `secure: true, sameSite: "none"`, `refresh_token` in development with `sameSite: "lax"`).
- **Ownership Enforcement**:
  - `revokeSession` and `updateDevice` atomically require matching `userId` and active/non-revoked state.
  - `revokeAllExceptCurrent` (`DELETE /api/v1/auth/sessions/others`) verifies the preserved `sessionId` exists, is active, and belongs to `(userId, organizationId)` before revoking other sessions.
  - Bulk revocations update `SessionModel` first, then revoke all unrevoked `RefreshTokenModel` records for the returned `sessionIds`.

---

## Passwords & Recovery Tokens

- **Password Storage**: Argon2id via `PasswordService` (`argon2`). `UserModel` sets `passwordHash: { select: false }`, and `UserService` never includes `passwordHash` in `User` DTOs.
- **Login Enumeration Mitigation**: `AuthService.loginUser` verifies the password before running `assertAccountCanAuthenticate`, preventing wrong-password guesses from revealing pending/suspended account states.
- **Recovery Tokens (`EMAIL_VERIFICATION`, `PASSWORD_RESET`)**:
  - Issuing a new token invalidates prior unused tokens for that `(userId, type)`.
  - Consumption uses atomic `findOneAndUpdate` (`usedAt` absent, `expiresAt > now`).
  - `resetPassword` validates the token subject before Argon2 hashing, atomically consumes the token after hashing, updates `passwordHash`, and revokes all user sessions + refresh tokens.

---

## API Keys

- Server-generated `crypto.randomBytes(64).toString("base64url")` keys; only HMAC-SHA-256 `keyHash` is persisted. Raw keys are returned only at creation time.
