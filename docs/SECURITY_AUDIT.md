# FeatherWA Phase 4 Security Audit Report

**Audit Date**: 2026-12-29  
**Scope**: `@featherwa/shared`, `@featherwa/storage`, `@featherwa/core`, `@featherwa/api`, `@featherwa/server`, Docker, and GitHub Actions CI.

## 1. Controls Verified

| Area                          | Control                                                                                                                                               | Verification                                                                                              |
| :---------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------- |
| **Credentials at Rest**       | AES-256-GCM with session-bound AAD for `auth_creds`, `auth_keys`, `webhooks.secret`, and `webhook_deliveries`                                         | Unit tests (`crypto.test.ts`, `storage.test.ts`, `security-adversarial.test.ts`) + live SQLite inspection |
| **Authentication & Rotation** | Constant-time SHA-256 + `timingSafeEqual` on `/v1/*` and `/metrics`; multiple keys per `ownerId` supported                                            | `api.test.ts`, `security-adversarial.test.ts`                                                             |
| **Tenant Isolation**          | `ownerId` checked on every session, QR, pair, SSE, message, webhook, and DLQ endpoint                                                                 | `security-adversarial.test.ts` (all 10 endpoints return `403` cross-tenant)                               |
| **SSRF & Media Bounds**       | Pinned-DNS `safeHttpRequest`, `redirect: 'error'`, private/loopback/IPv6-mapped IP blocking, `10 MB` streaming media cap                              | `ssrf.test.ts`, `security-adversarial.test.ts`                                                            |
| **Webhook Reliability**       | Atomic `claimDueWebhookDeliveries`, periodic recovery, stable `eventId`, replay-window `verifyWebhookSignature`, disablement & secret rotation checks | `webhook.test.ts`                                                                                         |
| **Docs UI Security**          | `/docs` disabled by default (`FEATHERWA_ENABLE_DOCS_UI=false`), self-hosted HTML with strict CSP, zero external CDN scripts                           | `api.test.ts`, `security-adversarial.test.ts`                                                             |
| **Container Hardening**       | Non-root `USER featherwa`, `no-new-privileges:true`, `256M` memory & `1.0` CPU limits in `docker-compose.yml`                                         | `Dockerfile`, `docker-compose.yml`, CI `docker` job                                                       |

## 2. Dependency & Secret Scan

- `pnpm audit --prod` / `pnpm audit`: **0 known vulnerabilities** (`baileys@7.3.1`, `hono@^5.0.6`, `@hono/node-server@^2.2.0`, `zod@^4.6.6`).
- Secret scan: Zero private keys, API tokens, or `.env` files committed.

## 3. Unofficial Protocol Risk & Release Qualification Status

- **Unofficial WhatsApp Protocol Risk**: FeatherWA relies on Baileys (`7.3.1`), an unofficial WhatsApp Web client library. Protocol changes, rate limits, or account enforcement by Meta/WhatsApp can disrupt connectivity. FeatherWA enforces consent-oriented safeguards and avoids unsolicited bulk messaging features.
- **24-hour continuous soak test**: Runner implemented (`tests/benchmark/soak-runner.ts`), **not yet executed** for a full 24-hour window (blocking GA/public release).
- **Multi-account live WhatsApp scaling**: Verified with 1 live account (`phase1-live`); multi-account live scaling remains **pending** (blocking GA/public release).
