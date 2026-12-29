# FeatherWA Roadmap

## Phase 0 — Architecture & Foundation (Current)

- Clean pnpm monorepo (`shared`, `storage`, `core`, `api`, `server`)
- Baileys v7+ provider interface & adapter
- SQLite WAL storage + AES-256-GCM `EncryptedAuthStore`
- 8-state session lifecycle + exponential reconnect backoff
- Hono REST API, API key auth, ownership isolation, health/readiness endpoints
- Unit, simulated integration, and simulated benchmark test suites
- CI, Docker, and core documentation

## Phase 1 — Live Session Verification & Hardening

- Interactive QR / pairing-code flow verification against real WhatsApp test accounts
- Controlled media upload/download streaming with strict size limits
- Inbound message normalization & delivery/read receipt events
- Real-session vs minimal Baileys baseline benchmark suite

## Phase 2 — Operational Maturity

- SSE / WebSocket event stream endpoint for real-time QR and message events
- Per-session outbound rate limiting & token bucket
- Prometheus-compatible `/metrics` endpoint
- Optional CLI tool for local session management
