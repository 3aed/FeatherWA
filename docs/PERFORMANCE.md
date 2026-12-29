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

3. **Multi-Session Engine & Storage Scaling (Phase 2 Simulated Benchmark, `tests/benchmark/multi-session-bench.ts`)**:

Measured using compiled JavaScript (`packages/*/dist/index.js`) with `SimulatedBenchmarkProvider`, in-memory SQLite WAL, AES-256-GCM encrypted auth persistence, and 200 outbound `MessageService` dispatches per tier:

| Simulated Sessions | Total RSS (`MB`) | Delta RSS (`MB`) | Incremental RSS / Session | Heap Used (`MB`) | `p50` (`ms`) | `p95` (`ms`) | `p99` (`ms`) |
| :----------------- | :--------------- | :--------------- | :------------------------ | :--------------- | :----------- | :----------- | :----------- |
| `0`                | `138.71`         | `0.00`           | —                         | `39.22`          | —            | —            | —            |
| `1`                | `140.50`         | `1.20`           | `1224.0 KB`               | `40.56`          | `0.045`      | `0.331`      | `2.955`      |
| `5`                | `142.10`         | `1.10`           | `224.8 KB`                | `41.72`          | `0.038`      | `0.130`      | `0.341`      |
| `10`               | `144.18`         | `1.54`           | `157.2 KB`                | `33.79`          | `0.028`      | `0.186`      | `0.871`      |
| `25`               | `144.09`         | `0.19`           | `7.8 KB`                  | `35.33`          | `0.019`      | `0.099`      | `0.631`      |
| `50`               | `146.54`         | `2.04`           | `41.8 KB`                 | `38.04`          | `0.021`      | `0.065`      | `0.687`      |

_Note: All numbers above are actual observed measurements from this machine; simulated session metrics isolate FeatherWA engine + SQLite + crypto overhead and do not include live WhatsApp WebSocket/Signal traffic. A 24-hour continuous soak test has not been executed yet._
