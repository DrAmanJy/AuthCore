# AuthCore Documentation

Welcome to the AuthCore technical documentation. AuthCore is a multi-tenant authentication, authorization, and organization management REST API built with Express 5, TypeScript, MongoDB (Mongoose), and Zod contracts.

---

## Documentation Index

| Document | Description |
| --- | --- |
| [Architecture Guide](./architecture.md) | Monorepo layout, domain service boundaries, DI wiring, middleware pipeline, MongoDB schemas/indexes, and transaction roadmap |
| [Security & Authentication](./security-and-auth.md) | RS256 JWTs, refresh-token rotation and replay detection, Argon2 hashing, recovery token security, and middleware enforcement |
| [API Routes & Status](./api-routes.md) | Complete endpoint catalog, auth/permission requirements, payload contracts, response envelopes, and current working status |
| [Getting Started & Testing](./getting-started.md) | Environment setup, workspace scripts, and step-by-step HTTP testing flows |

---

## Project Progress & Current Status

### Completed & Verified

- **Monorepo Packages**:
  - `@authcore/config`: Strict Zod environment validation and duration parsing.
  - `@authcore/contracts`: Shared Zod request/claim schemas, inferred DTO types, and `SYSTEM_PERMISSIONS`.
  - `@authcore/email`: Resend email provider and typed templates for verification, password reset, invitations, and account lifecycle notifications.
  - `@authcore/logger`: Pino structured logger with `AsyncLocalStorage` request-ID correlation and automatic secret redaction.
- **Auth & Users Refactor (Single-Responsibility Services)**:
  - `UserService` (`UserModel` only), `SessionService` (`SessionModel` only), `RefreshTokenService` (`RefreshTokenModel` only), `AccessTokenService` (stateless RS256 + Zod claims), `RecoveryService` (`VerificationTokenModel` only), `PasswordService` (Argon2), and `AuthService` orchestration.
  - Resolved all TypeScript and ESLint errors across `apps/auth-api` and `packages/contracts`.
- **Multi-Tenant Organization RBAC**:
  - Organization CRUD, member management (list, role change, suspend, activate, remove, ownership transfer with last-owner protection), role CRUD + permission assignment, custom/system permissions, ID-based invitations with state-machine transitions, and HMAC-hashed API keys.

### Current Engineering & Production Readiness Gaps

| Area | Current State | Impact / Next Step |
| --- | --- | --- |
| **Route Input Validation** | `validateBody()` is wired on core `auth` and `users/profile` routes; `verify-email`, `resend-verification`, and `organizations/*` routes do not attach `validateBody` / `validateParams`. | Add contract schemas and validation middleware to remaining routes. |
| **MongoDB Transactions** | Multi-document flows (registration, login session + token issuance, refresh rotation, password reset, org creation) use ordered writes and compensating cleanup. | Wrap multi-document workflows in Mongoose sessions once deployed on a MongoDB replica set. |
| **Rate Limiting** | `ERROR_CODES.RATE_LIMIT_EXCEEDED` is defined, but no rate-limiter middleware is mounted. | Wire sliding-window / Redis-backed rate limiting on auth and public endpoints. |
| **Session Caching** | `validateAccessToken` queries MongoDB on each authenticated request (`Session`, `User`, `Member` in parallel). | Add optional read-through caching (e.g., Redis) if lower per-request DB load is required. |
| **Unmounted / Future Routes** | Service-to-service API-key routes (`organization.service.routes.ts`), admin user routes (`getById`, `listUsers`), `getOrganizationBySlug`, and `createMember` exist in code but are not mounted. | Wire routes and super-admin authorization guards when ready. |
| **Automated Test Suite** | `apps/auth-api/tests/` currently contains no test files. | Add Vitest unit and integration tests for services, middlewares, and route handlers. |
