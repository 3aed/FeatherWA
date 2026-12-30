# FeatherWA Architecture

## 1. Design Philosophy

FeatherWA is designed as a single-process, modular monorepo prioritizing low RSS memory, predictable CPU usage, and zero browser overhead. It intentionally avoids premature distributed infrastructure (Redis, Kubernetes, microservices) while maintaining clean internal boundaries.

## 2. Package Dependency Graph

```text
apps/server
  ├── @featherwa/api
  │     ├── @featherwa/core
  │     │     ├── @featherwa/storage
  │     │     │     └── @featherwa/shared
  │     │     └── @featherwa/shared
  │     └── @featherwa/shared
  └── @featherwa/storage
```

## 3. Core Components

- **`WhatsAppProvider`** (`packages/core/src/provider.ts`): Protocol-agnostic interface decoupling session orchestration from Baileys internals.
- **`BaileysProvider`** (`packages/core/src/baileys-provider.ts`): Adapter for Baileys v7+ (`makeWASocket`), configured with `syncFullHistory: false`, `shouldSyncHistoryMessage: () => false`, native `@lid` / `@s.whatsapp.net` JID support, and deterministic socket/listener cleanup.
- **`ConnectionLifecycleManager`** (`packages/core/src/lifecycle.ts`): Enforces the 8-state FSM, per-session operation locks, and exponential reconnect backoff with jitter.
- **`SessionManager`** (`packages/core/src/session-manager.ts`): Owns multi-session orchestration, tenant ownership enforcement (`ownerId`), `maxSessions` bounds, and graceful shutdown.
- **`StorageAdapter` & `SqliteStorageAdapter`** (`packages/storage`): Built-in `node:sqlite` (`DatabaseSync`) with WAL mode, prepared statements, explicit migrations, atomic transactions, and **no message history table**.
- **`EncryptedAuthStore`** (`packages/storage/src/encrypted-auth-store.ts`): Encrypts Baileys `creds` and Signal `keys` (including v7 `message-secret` and `lid-mapping` keys) using AES-256-GCM with session-bound AAD.
- **`EventBus`** (`packages/core/src/event-bus.ts`): Error-isolated typed pub/sub for internal and webhook consumers.
- **`WebhookDispatcher`** (`packages/core/src/webhook-dispatcher.ts`): Durable SQLite queue, bounded parallel delivery across sessions (default 4 active sessions, at most 1 request per session), HMAC-SHA256 signatures, bounded HTTP timeouts, and exponential retry backoff.
- **`MessageService`** (`packages/core/src/message-service.ts`): Validates outbound payloads with Zod, checks ownership and `connected` state, and dispatches via `WhatsAppProvider`.
- **`ResourceMonitor`** (`packages/core/src/resource-monitor.ts`): Tracks RSS, heap, CPU deltas, event loop lag, and session counts.

## 4. Key Architectural Decisions

1. **Built-in `node:sqlite` over native C++ SQLite bindings**: Eliminates native addon compilation (`node-gyp`) across Windows, Linux, and Alpine Docker images while retaining synchronous prepared statements and WAL mode.
2. **ESM-native workspace (`"type": "module"` + `NodeNext`)**: Matches Baileys v7+ native ESM distribution cleanly without CJS/ESM interop hacks.
3. **No message history persistence**: Storing chat history bloats disk and RAM; FeatherWA persists only session metadata, encrypted auth state, and webhook configs.
