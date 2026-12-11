# iDroid Cloud

iDroid Cloud is a complete, independently operated ecosystem for iDroid accounts, activation, cloud storage, backups, synchronization, devices, push notifications and app distribution. It does not integrate with or claim compatibility with Apple services.

## Services

| Module | Implementation |
|---|---|
| iDroid ID | Registration, bcrypt password hashing, JWT access tokens, refresh sessions, email verification, password reset, account profile |
| iDroid Activation | Independent activation keys, device registration and activation state |
| iDroid Cloud | PostgreSQL metadata, persistent disk storage, folders, upload, download, soft deletion and recovery |
| iDroid Backup | Remote backup manifests and stored file objects, SHA-256 integrity, history, download and restore |
| iDroid Sync | Revisioned key/value synchronization, conflict detection and change history |
| iDroid Devices | Device inventory, session state, activity history and removal |
| iDroid Push | Web Push subscriptions and VAPID delivery; providers are optional |
| iDroid Store | App catalog, publishing, package upload/download and package SHA-256 |
| Web panel | Responsive React interface for all services |
| SDK | Typed JavaScript/TypeScript client in `packages/sdk` |

## Architecture

- API: Node.js 20, Express, Zod, Helmet, CORS and rate limiting
- Database: PostgreSQL 16 with Prisma migrations
- Storage: Docker volume or `STORAGE_DIR` filesystem
- Web: React 19, TypeScript and Vite
- Container orchestration: Docker Compose
- CI: GitHub Actions

## Quick start

Requirements: Docker with Compose and Node.js 20+.

```bash
cp .env.example .env
docker compose up --build
```

Open:

- Web panel: http://localhost:8080
- API: http://localhost:4000
- Health: http://localhost:4000/health

For local development without the web container:

```bash
npm install
docker compose up postgres -d
cp apps/api/.env.example apps/api/.env
npx prisma generate --schema=apps/api/prisma/schema.prisma
npx prisma migrate deploy --schema=apps/api/prisma/schema.prisma
npm run dev
npm run web:dev
```

The API uses `DATABASE_URL`, `JWT_SECRET`, `STORAGE_DIR` and `CORS_ORIGIN`. A JWT secret must be replaced in every real deployment.

## Database migrations

```bash
npm run db:migrate
npm run db:deploy
npm run db:seed
```

## External integrations

### SMTP email

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `EMAIL_FROM` in the API environment. The `forgot-password` and `verify-email` flows send real messages when SMTP is configured. Without SMTP, the API logs the message and verification/reset URL in server logs for development.

### Web Push

Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT`. Generate keys with:

```bash
npx web-push generate-vapid-keys
```

The public key is exposed through `GET /api/push/public-key`. Notification delivery is not simulated: if VAPID credentials and a registered subscription exist, `sendPush` delivers real Web Push messages.

### Object storage

The default implementation is persistent local filesystem storage. For a hosted deployment, mount `STORAGE_DIR` to durable storage or replace the storage service layer. No S3 credentials are required for local/Docker operation.

## API documentation

OpenAPI description: [`apps/api/openapi.yaml`](apps/api/openapi.yaml).

Core routes:

- `POST /api/auth/register`
- `POST /api/auth/login`
- `POST /api/auth/refresh`
- `POST /api/auth/logout`
- `POST /api/auth/verify-email`
- `POST /api/auth/forgot-password`
- `POST /api/auth/reset-password`
- `GET/PATCH /api/account`
- `GET /api/sessions`
- `POST /api/activation/register`
- `GET /api/devices`
- `GET/POST /api/files`
- `POST /api/files/upload`
- `GET /api/files/:id/download`
- `DELETE /api/files/:id`
- `POST /api/files/:id/recover`
- `GET/POST /api/backups`
- `POST /api/backups/:id/restore`
- `GET/PUT/DELETE /api/sync/:key`
- `GET /api/sync/:key/history`
- `GET/POST /api/push/subscriptions`
- `GET/POST /api/notifications`
- `GET/POST /api/store/apps`

All protected routes require `Authorization: Bearer <accessToken>`. Downloads also accept `token` as a query parameter for direct browser downloads.

## SDK

```ts
import { IDroidCloudClient } from "@idroid-cloud/sdk";

const client = new IDroidCloudClient({ baseUrl: "https://your-api.example.com" });
const auth = await client.login({ email: "user@example.com", password: "long-password" });
client.setAccessToken(auth.accessToken);
const devices = await client.devices();
```

Build the SDK with `npm run build --workspace=packages/sdk`.

## Tests and builds

```bash
npm test
npm run build
```

GitHub Actions runs Prisma generation/migrations, tests and production builds.