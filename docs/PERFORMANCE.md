# Performance & Benchmark Strategy

## 1. Runtime Efficiency Principles

- **No browser runtime**: Eliminates Chromium's ~150–400 MB baseline per instance.
- **No full history sync**: `BaileysProvider` sets `syncFullHistory: false` and `shouldSyncHistoryMessage: () => false`.
- **On-demand media**: Media is only referenced/streamed when explicitly sent; incoming media is not eagerly buffered.
- **Bounded structures**: `BoundedQueue` and `BoundedLruCache` prevent unbounded memory growth in webhook delivery and caches.
- **Deterministic cleanup**: Sockets remove all event listeners (`removeAllListeners`) and reconnect timers are cleared on disconnect/delete.

## 2. Reproducible Benchmark Methodology

Benchmarks are strictly separated into:

1. **Simulated Micro-Benchmarks (`tests/benchmark/`)**: Measure idle server RSS, SQLite encrypted auth read/write latency, and `EventBus` dispatch throughput without real WhatsApp credentials.
2. **Real-Session Benchmarks (Future Phase)**: Measure incremental RAM per connected Baileys session, CPU utilization under live message traffic, startup time, and 24h soak-test memory stability, compared against a minimal standalone Baileys baseline.

_Note: Phase 0 contains only the reproducible simulated harness; no real-session numbers are fabricated or claimed._
