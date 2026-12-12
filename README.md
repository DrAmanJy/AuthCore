# AuthCore (v1.1.0)

A centralized multi-tenant authentication, authorization, and organization management platform built with Express 5, TypeScript, MongoDB (Mongoose), and Zod.

## Key Capabilities

- **Multi-Tenant Organization RBAC**: Organizations, memberships, state-machine invitations, roles, custom/system permissions, and owner guards.
- **Cryptographic Token Lifecycle**: RS256 JWT access tokens with Zod claim validation, Argon2 password hashing, and 64-byte HMAC-SHA-256 refresh tokens and recovery tokens.
- **Atomic Refresh Token Rotation**: Optimistic single-use token consumption with session-aware replay detection, token-family revocation, and fail-closed error recovery.
- **Session Management**: Active session listing, current-session logout, single-session revocation, and revoke-other-sessions support.
- **Structured Logging & Shared Contracts**: Workspace packages for environment validation, Zod schemas/types, Resend email templates, and Pino request-correlated logging.
- **Health Probe**: `/api/health/live` liveness endpoint.

## Workspace Architecture

```text
├── apps/
│   └── auth-api        # Express 5 REST API (auth, users, organizations, RBAC)
└── packages/
    ├── config          # Environment validation and duration parsing (@authcore/config)
    ├── contracts       # Shared Zod schemas, DTO types, and permissions (@authcore/contracts)
    ├── email           # Resend transport and typed email templates (@authcore/email)
    └── logger          # Pino logger with AsyncLocalStorage request context (@authcore/logger)
```

## Documentation

Full technical and API documentation lives in [`docs/`](./docs/README.md):

- [Documentation Index & Project Progress](./docs/README.md)
- [Architecture Guide](./docs/architecture.md)
- [Security & Authentication](./docs/security-and-auth.md)
- [API Routes & Working Status](./docs/api-routes.md)
- [Getting Started & Testing](./docs/getting-started.md)
