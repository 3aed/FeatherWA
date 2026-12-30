![FeatherWA — Lightweight. Browserless. Developer-first.](docs/assets/featherwa-banner.svg)

> Lightweight, browserless, multi-session WhatsApp automation engine built on Baileys.

FeatherWA is an independent, open-source, headless-by-design WhatsApp automation engine focused on **extremely low memory and CPU consumption**, **strict multi-session isolation**, and **production-oriented TypeScript engineering**.

## Architecture

```mermaid
flowchart LR
  Client["REST / SDK / MCP / Dashboard"] --> API["@featherwa/api (Hono)"]
  API --> Core["@featherwa/core (SessionManager, MessageService, WebhookDispatcher)"]
  Core --> Baileys["BaileysProvider (Baileys 7.3.1, no browser)"]
  Core --> Storage["@featherwa/storage (node:sqlite WAL + AES-256-GCM)"]
  Core --> Webhooks["SSRF-Safe Pinned-DNS Webhook Delivery"]
```

## Key Principles

- **No browser runtime**: Zero Chromium, Chrome, Puppeteer, or Playwright.
- **Minimal footprint**: Built on Node.js 24 LTS, Baileys `7.3.1`, Hono, and built-in SQLite (`node:sqlite`) in WAL mode.
- **Secure by default**: AES-256-GCM encrypted auth state and webhook secrets/payloads, API key auth, session ownership isolation, HMAC-SHA256 replay-protected webhooks, and Pino secret redaction.
- **Deterministic lifecycle**: Explicit 8-state FSM, exponential reconnect backoff, bounded queues/caches, and clean resource disposal.

## Quick Start

```bash
pnpm install
cp .env.example .env
pnpm build
pnpm test
```

Or with Docker Compose:

```bash
docker compose up -d --build
```

## Packages & SDKs

- `apps/server`: Headless HTTP API server
- `apps/dashboard`: Optional standalone developer dashboard
- `packages/core`, `packages/storage`, `packages/api`, `packages/shared`: Core engine monorepo
- `packages/sdk`: TypeScript SDK (`@featherwa/sdk`)
- `packages/mcp`: MCP STDIO server (`@featherwa/mcp`)
- `sdks/python`: Python 3.11+ SDK (`featherwa`)

## Documentation

- [Getting Started](docs/GETTING_STARTED.md)
- [REST API & Webhooks](docs/API.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Session Lifecycle](docs/SESSION_LIFECYCLE.md)
- [Security](docs/SECURITY.md)
- [Security Audit Report](docs/SECURITY_AUDIT.md)
- [Performance & Benchmarks](docs/PERFORMANCE.md)
- [Roadmap](docs/ROADMAP.md)
- [Release Notes (v0.1.0-beta.1)](docs/RELEASE_NOTES_v0.1.0-beta.1.md)
- [Changelog](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Third-Party Notices](THIRD_PARTY_NOTICES.md)

## Contributors

Thanks to everyone who has contributed to FeatherWA!

[![Contributors](https://contrib.rocks/image?repo=3aed/FeatherWA)](https://github.com/3aed/FeatherWA/graphs/contributors)


## License

[MIT](LICENSE)
