# FeatherWA Roadmap

## Completed Phases

- **Phase 0 – 0.2**: Monorepo architecture, Baileys `7.3.1` provider, SQLite WAL + AES-256-GCM auth store, SSRF/DNS-rebinding protection, CI & Docker.
- **Phase 1**: Real WhatsApp pairing (QR + pairing code), encrypted persistence, restart recovery, recipient normalization, local test console, live ACK verification.
- **Phase 2 – 2.1**: Multi-session startup concurrency, bounded Baileys retry caches, SQLite tuning, authenticated `/metrics`, isolated multi-session benchmarks, soak runner.
- **Phase 3**: Complete `/v1` API (`text`, `image`, `document`, `audio`, `video`), OpenAPI 3.1, durable SQLite webhooks, examples & Postman collection.
- **Phase 4**: Atomic webhook claims, periodic recovery, encrypted webhook secrets/payloads at rest, retention pruning, SSE caps, self-hosted `/docs`, security audit.
- **Phase 5**: TypeScript SDK (`@featherwa/sdk`), Python SDK (`featherwa`), MCP STDIO Server (`@featherwa/mcp`), optional Web Dashboard (`apps/dashboard`), unified quickstart.

## Mandatory Release Qualification (Pending)

- Full 24-hour continuous soak test (`tests/benchmark/soak-runner.ts`).
- Multi-account live WhatsApp concurrent session scaling verification.
- Public npm / PyPI / Docker Hub release (deferred until qualification passes).
