# FeatherWA v0.1.0-beta.1 Release Notes

> Pre-release beta targeting Node.js 24 LTS. Do not use in production until 24-hour soak and multi-account live qualification are completed.

## Highlights

- **Browserless Core Engine**: Built on Baileys `7.3.1`, Hono, and built-in `node:sqlite` (WAL mode) with zero browser runtime.
- **Security & Isolation**: AES-256-GCM encrypted auth state, webhook secrets, and delivery payloads; SHA-256 constant-time API key auth; per-tenant session ownership; SSRF pinned-DNS outbound protection; Pino secret redaction.
- **Durable Webhooks**: SQLite-backed `webhook_deliveries` queue with atomic claims, periodic recovery, exponential retries, replay-protected HMAC-SHA256 signatures, and dead-letter inspection.
- **Developer Ecosystem**:
  - `@featherwa/sdk` (TypeScript SDK)
  - `featherwa` (Python 3.11+ sync & async SDK)
  - `@featherwa/mcp` (STDIO MCP server with explicit send confirmation)
  - `@featherwa/dashboard` (optional, standalone developer UI)
  - OpenAPI 3.1 spec, Postman collection, and Docker Compose quickstart.

## Known Pre-Release Qualification Gates

1. Full 24-hour continuous soak test (`tests/benchmark/soak-runner.ts`) pending.
2. Multi-account concurrent live WhatsApp session scaling verification pending.
