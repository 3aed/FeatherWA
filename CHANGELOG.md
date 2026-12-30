# Changelog

All notable changes to FeatherWA are documented in this file.

## [0.1.0-beta.1] - 2026-12-29 (Pre-Release Hardening Audit)

### Added

- Baileys `getMessage` implementation backed by AES-256-GCM encrypted `message_retry_cache` (lossless protobuf serialization, bounded retention, strict session isolation).
- Durable SQLite `idempotency_records` with canonical request fingerprinting, synchronous in-flight deduplication, `409 IDEMPOTENCY_CONFLICT`, and ambiguous network failure protection (`409 AMBIGUOUS_SEND_STATE`).
- Administrator-only `FEATHERWA_WEBHOOK_ALLOWED_ORIGINS` opt-in allowlist for local webhook destinations (exact scheme/host/port, metadata still blocked, never applied to media downloads).
- Server-enforced single-use `POST /v1/human-approvals` interface (`FEATHERWA_HUMAN_APPROVAL_SECRET`) binding MCP outbound messages to exact `(ownerId, sessionId, recipient, sha256(text))`.
- Opt-in bounded `InboundMessageBuffer` (`FEATHERWA_INBOUND_BUFFER_ENABLED`) and `GET /v1/sessions/:id/inbound-messages` endpoint with explicit `untrusted_external_data` isolation.
- Optional MCP tools `get_recent_inbound_messages`, `create_session`, `connect_session`, and `disconnect_session` (all disabled by default).

### Changed

- Made `@featherwa/mcp` read-only by default, removed model-controlled `confirm`/`consentConfirmed` booleans from `send_message`, and required `approvalToken` plus manual client approval.
- Updated `examples/mcp-config.json` and `docs/GETTING_STARTED.md` with portable absolute-path examples (Windows, Linux, macOS) and post-publish npm execution instructions.

- Added hourly periodic storage maintenance (`pruneIdempotencyRecords`, `pruneRetryMessages`, `pruneWebhookDeliveries`) with startup execution, `unref()` timer, safe error handling, and graceful shutdown cancellation while protecting active `in_flight` idempotency operations.
- Updated `SqliteStorageAdapter.clearAuthState(sessionId)` to atomically delete `message_retry_cache` records for the logged-out session while preserving other sessions and disconnect state.
- Aligned all workspace packages to `0.1.0-beta.1` (`0.1.0b1` for Python SDK).
- Emptied secrets in `.env.example` and rejected known placeholder keys at startup.
- Bound `docker-compose.yml` host port to `127.0.0.1:3000:3000` by default.

## [0.5.0] - 2026-12-29 (Phase 5 — Dashboard, SDKs & MCP Server)

### Added

- TypeScript SDK (`@featherwa/sdk`) with typed client, retries, SSE event subscription, and webhook signature verification.
- Python 3.11+ SDK (`sdks/python`, `featherwa`) with synchronous `FeatherWaClient`, asynchronous `AsyncFeatherWaClient`, SSE streaming, and `pyproject.toml`.
- MCP STDIO Server (`@featherwa/mcp`) with `list_sessions`, `get_session_status`, `get_webhook_stats`, and confirmation/consent-gated `send_message`.
- Optional lightweight Web Dashboard (`apps/dashboard`) with dark/light theme, session management, QR/pairing UI, message console, webhook viewer, and resource monitor.
- Unified [GETTING_STARTED.md](docs/GETTING_STARTED.md), [sdk-typescript.ts](examples/sdk-typescript.ts), and [mcp-config.json](examples/mcp-config.json).

## [0.4.0] - 2026-12-29 (Phase 4 — Security & Production Hardening)

### Added

- Atomic SQLite webhook delivery claims (`claimDueWebhookDeliveries` with lease expiration) and bounded periodic recovery (`startPeriodicRecovery()`).
- AES-256-GCM encryption at rest for `webhooks.secret` and `webhook_deliveries` (`payload_json` and `secret`) using session/delivery-bound AAD.
- Configurable webhook delivery retention pruning (`FEATHERWA_RETENTION_DAYS`, default `7`).
- Per-owner concurrent SSE connection limit (`maxSsePerOwner = 10`) and write backpressure guard on `GET /v1/sessions/:id/events`.
- Self-hosted `/docs` API explorer with strict CSP and zero external CDN scripts (disabled by default).
- Phase 4 Security Audit Report ([SECURITY_AUDIT.md](docs/SECURITY_AUDIT.md)) and adversarial security tests (`tests/unit/security-adversarial.test.ts`).
- CI dependency audit (`pnpm audit --prod`) and Docker Compose resource/privilege limits.

## [0.3.0] - 2026-12-29 (Phase 3 — Developer API & Webhooks)

### Added

- Audio (`ptt` optional) and video messaging schemas and `BaileysProvider` dispatch using bounded SSRF-safe media downloads.
- OpenAPI 3.1.0 specification at `GET /v1/openapi.json` and optional Swagger UI at `GET /docs` (`FEATHERWA_ENABLE_DOCS_UI=true`).
- Durable SQLite-backed `webhook_deliveries` queue (Migration v2) with versioned event envelopes (`version: "1.0"`), unique `eventId`, exponential retry backoff, restart recovery (`recoverPending()`), and `dead_letter` handling.
- `verifyWebhookSignature` with timestamp replay-protection window in `@featherwa/shared`.
- Owner-scoped `GET /v1/sessions/:id/webhook/stats` and `GET /v1/sessions/:id/webhook/dead-letters`.
- Developer experience assets: `docker-compose.yml`, `docs/API.md`, `examples/javascript-webhook.mjs`, `examples/python-client.py`, and `examples/FeatherWA.postman_collection.json`.

## [0.2.0] - 2026-12-29 (Phase 2 — Multi-Session Engine & Performance Optimization)

### Added

- Controlled startup recovery concurrency (`recoverPersistedSessions(concurrency = 3)`) in `@featherwa/core`.
- Bounded `BoundedBaileysCache` (`msgRetryCounterCache`, 256 entries, 5m TTL) with deterministic `flushAll()` on socket cleanup.
- Prometheus-compatible `GET /metrics` endpoint in `@featherwa/api` (RSS, heap, external memory, event-loop lag, active/connected sessions, `featherwa_reconnects_total`, webhook queue pending/dropped counters).
- Multi-session benchmark (`tests/benchmark/multi-session-bench.ts`) covering 0, 1, 5, 10, 25, and 50 simulated sessions.
- Reliability & backpressure regression tests (`tests/unit/reliability.test.ts`).

### Changed

- Tuned SQLite WAL storage (`cache_size = -4000`, `mmap_size = 0`, `wal_autocheckpoint = 1000`) for bounded, predictable memory usage.

## [0.1.0] - 2026-12-29 (Phase 0 – Phase 1)

### Added

- Initial pnpm monorepo (`@featherwa/shared`, `@featherwa/storage`, `@featherwa/core`, `@featherwa/api`, `@featherwa/server`).
- Baileys `7.3.1` provider with encrypted SQLite WAL auth store (`AES-256-GCM` with session-bound AAD).
- 8-state session lifecycle, QR & pairing code endpoints, SSE `/events`, recipient JID normalization, SSRF-safe webhook & media client, and local interactive test console.
