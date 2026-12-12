# Getting Started & Testing

## Prerequisites

- Node.js `>= 20` (tested on Node `24.x`)
- `pnpm` (`11.x`, configured in root `package.json`)
- MongoDB instance or Atlas cluster (`DATABASE_URL`)
- Resend API key (`RESEND_API_KEY`, must start with `re_`)

---

## Environment Variables

Validated at startup by `EnvironmentSchema` in [environment.schema.ts](../packages/config/src/schemas/environment.schema.ts):

| Variable | Required | Format / Notes |
| --- | --- | --- |
| `NODE_ENV` | Yes | `development` or `production` |
| `PORT` | Yes | Integer `1..65535` |
| `HOST` | Yes | Bind host (e.g., `127.0.0.1` or `0.0.0.0`) |
| `CORS_ORIGIN` | Yes | Valid URL |
| `FRONTEND_URL` | Yes | Valid URL (used in verification & password-reset links) |
| `DATABASE_URL` | Yes | `mongodb://...` or `mongodb+srv://...` |
| `REDIS_URL` | Yes | `redis://...` or `rediss://...` (validated by config schema; not currently queried by `auth-api`) |
| `SESSION_EXPIRY` | Yes | Duration string (e.g., `7d`) |
| `ACCESS_TOKEN_EXPIRY` | Yes | Duration string (e.g., `15m`) |
| `REFRESH_TOKEN_EXPIRY` | Yes | Duration string (e.g., `7d`) |
| `INVITATION_EXPIRY` | Yes | Duration string (e.g., `7d`) |
| `EMAIL_VERIFICATION_TOKEN_EXPIRY` | Yes | Duration string (e.g., `24h`) |
| `PASSWORD_RESET_TOKEN_EXPIRY` | Yes | Duration string (e.g., `1h`) |
| `JWT_ISSUER` | Yes | Non-empty issuer identifier |
| `JWT_PRIVATE_KEY` | Yes | RS256 private key (must include `-----BEGIN` in production) |
| `JWT_PUBLIC_KEY` | Yes | RS256 public key (must include `-----BEGIN` in production) |
| `JWT_KEY_ID` | Yes | Key ID (`kid`) validated on incoming JWTs |
| `AWS_REGION` | Yes | Non-empty AWS region |
| `AWS_ACCESS_KEY_ID` | Yes | Non-empty AWS access key |
| `AWS_SECRET_ACCESS_KEY` | Yes | Non-empty AWS secret |
| `AWS_EMAIL_QUEUE_URL` | Yes | Valid URL |
| `RESEND_API_KEY` | Yes | Starts with `re_` |
| `EMAIL_FROM` | Yes | `email@example.com` or `Name <email@example.com>` |
| `HASH_PEPPER` | Yes | String with minimum length `32` (HMAC key for refresh, recovery, and API-key hashes) |
| `INTERNAL_SERVICE_SECRET` | Optional | Minimum `16` chars (defaults in dev) |

---

## Workspace Commands

```bash
# Install dependencies
pnpm install

# Build all packages and apps
pnpm build

# Run auth-api in watch mode (loads ../../.env)
pnpm --filter @authcore/auth dev

# Typecheck and lint
pnpm typecheck
pnpm lint

# Run tests
pnpm test
```

---

## Smoke-Testing Core Flows

Assume the server is running on `http://localhost:4000` (replace `PORT` and IDs with your environment values).

### 1. Health Check
```bash
curl http://localhost:4000/api/health/live
```

### 2. Register with Organization
```bash
curl -X POST http://localhost:4000/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{
    "displayName": "Alice",
    "email": "alice@example.com",
    "password": "StrongPassword123!",
    "organization": {
      "name": "Acme Corp",
      "slug": "acme-corp",
      "frontendUrl": "http://localhost:3000"
    }
  }'
```

### 3. Verify Email & Login
```bash
# Verify email using token from verification email
curl -X POST http://localhost:4000/api/v1/auth/verify-email \
  -H "Content-Type: application/json" \
  -d '{ "token": "<EMAIL_VERIFICATION_TOKEN>" }'

# Login (saves refresh_token cookie in cookies.txt; organizationId is required by loginSchema)
curl -c cookies.txt -X POST http://localhost:4000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{
    "organizationId": "<ORGANIZATION_ID>",
    "email": "alice@example.com",
    "password": "StrongPassword123!"
  }'
```

### 4. Authenticated Calls, Refresh Rotation, and Logout
```bash
# Current user profile
curl -H "Authorization: Bearer <ACCESS_TOKEN>" \
  http://localhost:4000/api/v1/users/me

# List active sessions
curl -H "Authorization: Bearer <ACCESS_TOKEN>" \
  http://localhost:4000/api/v1/auth/sessions

# Rotate refresh token (reads & updates cookies.txt)
curl -b cookies.txt -c cookies.txt -X POST \
  http://localhost:4000/api/v1/auth/refresh-token

# Revoke all other sessions in this organization
curl -H "Authorization: Bearer <ACCESS_TOKEN>" -X DELETE \
  http://localhost:4000/api/v1/auth/sessions/others

# Logout current session
curl -b cookies.txt -c cookies.txt -H "Authorization: Bearer <ACCESS_TOKEN>" -X POST \
  http://localhost:4000/api/v1/auth/logout
```
