# FeatherWA REST API & Webhook Guide

## Authentication

All `/v1/*` endpoints (except `/v1/openapi.json`) and `/metrics` require an API key supplied via:

- `X-API-Key: <apiKey>`
- `Authorization: Bearer <apiKey>`

## OpenAPI 3.1 & Optional Swagger UI

- Machine-readable spec: `GET /v1/openapi.json`
- Interactive Swagger UI: `GET /docs` (disabled by default; enable with `FEATHERWA_ENABLE_DOCS_UI=true`)

## Messaging (`/v1/sessions/:id/messages`)

Supported message `type` values: `text`, `image`, `document`, `audio` (with optional `ptt: true`), and `video`.

- `to` accepts phone numbers (with or without `+`), `@s.whatsapp.net`, `@lid`, and `@g.us` JIDs.
- Optional `idempotencyKey` prevents duplicate sends within a 5-minute window.
- Media URLs are fetched via SSRF-safe pinned-DNS streaming with a `10 MB` cap and redirects blocked.

## Durable Webhooks & Replay Protection

Configure per-session webhooks via `PUT /v1/sessions/:id/webhook`.
Deliveries are persisted in SQLite (`webhook_deliveries`), retried with exponential backoff, and moved to `dead_letter` after `FEATHERWA_WEBHOOK_MAX_RETRIES`.

### Webhook Headers

- `X-FeatherWA-Event-Id`: Unique UUID per event
- `X-FeatherWA-Event-Version`: `1.0`
- `X-FeatherWA-Event`: Event type (e.g. `message.received`, `message.ack`, `session.status`)
- `X-FeatherWA-Timestamp`: Unix timestamp in milliseconds
- `X-FeatherWA-Signature-256`: `sha256=<hmac_sha256_hex>` computed over `<timestamp>.<raw_body>`

### Inspection Endpoints

- `GET /v1/sessions/:id/webhook/stats` — pending, delivered, and dead-letter counts
- `GET /v1/sessions/:id/webhook/dead-letters` — recent failed deliveries

Webhook delivery uses a durable SQLite backlog with bounded concurrency across sessions. Configure `FEATHERWA_WEBHOOK_MAX_CONCURRENCY` (default 4, range 1–64). Only one request per session is active at a time, and a failed event may be retried after a later event; strict ordering across retries is not guaranteed. Delivery remains at-least-once, so consumers must deduplicate event IDs.
