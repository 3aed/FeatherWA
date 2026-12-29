# Contributing to FeatherWA

Thank you for your interest in contributing to FeatherWA!

## Prerequisites

- Node.js `24 LTS` (`>=24.0.0 <25.0.0`, see `.nvmrc`)
- `pnpm 12.31.0`

## Development Workflow

```bash
pnpm install
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm build
```

## Guidelines

1. Keep dependencies minimal and justify any new runtime dependency.
2. Maintain TypeScript `strict` mode with zero `any` leaks.
3. Never commit real WhatsApp credentials, `.env` files, or SQLite databases.
4. Keep simulated tests clearly separated from real WhatsApp session tests.
5. Document architectural decisions in `docs/ARCHITECTURE.md`.
