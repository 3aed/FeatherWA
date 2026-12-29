# Changelog

All notable changes to FeatherWA are documented in this file.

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
