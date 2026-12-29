# FeatherWA

> Lightweight, browserless, multi-session WhatsApp automation engine built on Baileys.

FeatherWA is an independent, open-source, headless-by-design WhatsApp automation engine focused on **extremely low memory and CPU consumption**, **strict multi-session isolation**, and **production-oriented TypeScript engineering**.

## Key Principles

- **No browser runtime**: Zero Chromium, Chrome, Puppeteer, or Playwright.
- **Minimal footprint**: Built on Node.js LTS, Baileys v7+, Hono, and built-in SQLite (`node:sqlite`) in WAL mode.
- **Secure by default**: AES-256-GCM encrypted auth state, API key auth, session ownership isolation, HMAC-SHA256 webhooks, and Pino secret redaction.
- **Deterministic lifecycle**: Explicit state machine, exponential reconnect backoff, bounded queues/caches, and clean resource disposal.

## Repository Structure

```text
featherwa/
  packages/
    shared/     # Types, Zod schemas, errors, crypto, bounded collections, logger
    storage/    # SQLite WAL adapter, migrations, AES-256-GCM EncryptedAuthStore
    core/       # WhatsAppProvider, BaileysProvider, SessionManager, EventBus, Webhooks
    api/        # Hono REST API, auth middleware, health/readiness endpoints
  apps/
    server/     # Composition root, env validation, graceful shutdown
  tests/
    unit/       # Pure unit tests (crypto, lifecycle, bounded structures, storage)
    integration/# API + SessionManager tests using SimulatedWhatsAppProvider
    benchmark/  # Reproducible micro-benchmark harness
  docs/         # Architecture, Security, Performance, Session Lifecycle, Roadmap
  examples/     # Usage examples
```

## Quick Start (Development)

```bash
pnpm install
cp .env.example .env
pnpm build
pnpm test
```

## Documentation

- [Getting Started](docs/GETTING_STARTED.md)
- [REST API & Webhooks](docs/API.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Session Lifecycle](docs/SESSION_LIFECYCLE.md)
- [Security](docs/SECURITY.md)
- [Security Audit Report](docs/SECURITY_AUDIT.md)
- [Performance & Benchmarks](docs/PERFORMANCE.md)
- [Roadmap](docs/ROADMAP.md)
- [Changelog](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md)

## License

[MIT](LICENSE)
