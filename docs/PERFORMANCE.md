# Performance & Benchmark Strategy

## 1. Runtime Efficiency Principles

- **No browser runtime**: Eliminates Chromium's ~150–400 MB baseline per instance.
- **No full history sync**: `BaileysProvider` sets `syncFullHistory: false` and `shouldSyncHistoryMessage: () => false`.
- **On-demand media**: Media is downloaded via bounded streaming (`10 MB` max) only when explicitly sent; incoming media is not eagerly buffered.
- **Bounded structures**: `BoundedQueue`, `BoundedLruCache`, and `BoundedBaileysCache` (`256` entries, `5m` TTL) prevent unbounded memory growth.
- **Tuned SQLite WAL**: `cache_size = -4000` (4 MB bounded cache), `mmap_size = 0`, `wal_autocheckpoint = 1000`.
- **Deterministic cleanup**: Sockets remove all event listeners (`removeAllListeners`), flush retry caches, and clear reconnect timers on disconnect/delete.

## 2. Reproducible Benchmark Methodology

Benchmarks are strictly separated into **Simulated Engine/Storage Benchmarks** and **Real WhatsApp Session Measurements**:

### A. Real WhatsApp Session Measurements (1 Live Session)

Measured on Windows (Node.js `v26.13.1`, Baileys `7.3.1`, file-backed SQLite WAL, compiled `apps/server/dist/index.js`):

| Metric              | Minimal Baileys Baseline (`compare-baseline.ts`) | FeatherWA Live Connected Session (`phase1-live`, post-restart) |
| :------------------ | :----------------------------------------------- | :------------------------------------------------------------- |
| **RSS Memory**      | `137.32 MB`                                      | `111.31 – 111.63 MB`                                           |
| **Heap Used**       | `35.03 MB`                                       | `31.30 – 32.44 MB`                                             |
| **External Memory** | `36.48 MB`                                       | `11.81 MB`                                                     |
| **Event Loop Lag**  | —                                                | `30.76 – 34.11 ms`                                             |

### B. Isolated Multi-Session Simulated Benchmarks (`tests/benchmark/multi-session-bench.ts`)

Each tier (`0, 1, 5, 10, 25, 50` simulated sessions) was executed in an independent `node` child process (`3` repetitions per tier, compiled JavaScript with zero `tsx` overhead) with AES-256-GCM encrypted auth persistence and `200` outbound `MessageService` dispatches per tier.

#### In-Memory SQLite (`journal_mode = memory`)

| Simulated Sessions | Median RSS (`MB`) | Peak RSS (`MB`) | Delta vs 0-Session (`MB`) | Incremental / Session | Median CPU (`ms`) | `p50` (`ms`) | `p95` (`ms`) | `p99` (`ms`) |
| :----------------- | :---------------- | :-------------- | :------------------------ | :-------------------- | :---------------- | :----------- | :----------- | :----------- |
| `0`                | `94.26`           | `94.64`         | `0.00`                    | —                     | `0`               | —            | —            | —            |
| `1`                | `95.00`           | `95.02`         | `+0.74`                   | `757.8 KB`            | `16`              | `0.037`      | `0.181`      | `0.617`      |
| `5`                | `95.19`           | `95.28`         | `+0.93`                   | `190.5 KB`            | `16`              | `0.027`      | `0.106`      | `0.174`      |
| `10`               | `95.40`           | `95.41`         | `+1.14`                   | `116.7 KB`            | `16`              | `0.035`      | `0.151`      | `0.766`      |
| `25`               | `95.73`           | `95.87`         | `+1.47`                   | `60.2 KB`             | `31`              | `0.033`      | `0.123`      | `0.190`      |
| `50`               | `97.23`           | `97.25`         | `+2.97`                   | `60.8 KB`             | `32`              | `0.027`      | `0.102`      | `0.257`      |

#### File-Backed SQLite (`journal_mode = wal`)

| Simulated Sessions | Median RSS (`MB`) | Peak RSS (`MB`) | Delta vs 0-Session (`MB`) | Incremental / Session | Median CPU (`ms`) | `p50` (`ms`) | `p95` (`ms`) | `p99` (`ms`) |
| :----------------- | :---------------- | :-------------- | :------------------------ | :-------------------- | :---------------- | :----------- | :----------- | :----------- |
| `0`                | `94.18`           | `94.37`         | `0.00`                    | —                     | `0`               | —            | —            | —            |
| `1`                | `95.17`           | `95.47`         | `+0.99`                   | `1013.8 KB`           | `16`              | `0.032`      | `0.117`      | `0.510`      |
| `5`                | `95.23`           | `95.26`         | `+1.05`                   | `215.0 KB`            | `31`              | `0.047`      | `0.147`      | `0.622`      |
| `10`               | `95.16`           | `95.62`         | `+0.98`                   | `100.4 KB`            | `16`              | `0.028`      | `0.103`      | `0.222`      |
| `25`               | `95.80`           | `95.86`         | `+1.62`                   | `66.4 KB`             | `32`              | `0.028`      | `0.100`      | `0.196`      |
| `50`               | `96.95`           | `97.08`         | `+2.77`                   | `56.7 KB`             | `93`              | `0.050`      | `0.268`      | `1.766`      |

### C. Soak Testing

- **CI-compatible short soak test**: `tests/unit/soak.test.ts` (5 simulated sessions, 100 dispatches).
- **24-hour soak runner**: `tests/benchmark/soak-runner.ts` (configurable `--duration-ms`, `--interval-ms`, `--sessions`, `--file`).

_Note: Simulated session benchmarks measure FeatherWA engine, SQLite WAL, and AES-256-GCM overhead only; they do not represent 50 concurrent live WhatsApp WebSocket/Signal connections. A 24-hour continuous soak test has not been executed yet._
