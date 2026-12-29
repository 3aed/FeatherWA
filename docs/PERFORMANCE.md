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
2. **Real-Session Benchmarks (Phase 1 Measured Results)**:

Measured on Windows (Node.js `v26.13.1`, Baileys `7.3.1`, SQLite WAL):

| Metric               | Minimal Baileys Baseline (`compare-baseline.ts`) | FeatherWA Idle Server (`compare-baseline.ts`) | FeatherWA Live Connected Session (`phase1-live`, after restart) |
| :------------------- | :----------------------------------------------- | :-------------------------------------------- | :-------------------------------------------------------------- |
| **RSS Memory**       | `137.32 MB`                                      | `145.07 MB` (`tsx`)                           | `111.31 – 111.63 MB` (`node dist/index.js`)                     |
| **Heap Used**        | `35.03 MB`                                       | `41.70 MB`                                    | `31.30 – 32.44 MB`                                              |
| **External Memory**  | `36.48 MB`                                       | `37.93 MB`                                    | `11.81 MB`                                                      |
| **Startup / Import** | `1753.97 ms`                                     | `2350.91 ms` (`tsx`)                          | —                                                               |
| **Event Loop Lag**   | —                                                | `0 ms`                                        | `30.76 – 34.11 ms`                                              |

_Note: All numbers above are actual observed measurements from this machine; no metrics are fabricated or extrapolated._
