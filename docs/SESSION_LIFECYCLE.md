# Session Lifecycle

FeatherWA enforces an explicit 8-state finite state machine for every WhatsApp session.

## States

1. `created`: Session record exists in SQLite; no socket has been opened.
2. `connecting`: Socket initialization is in progress.
3. `awaiting_qr`: Socket is open and waiting for QR code scan.
4. `connected`: Authenticated and ready to send/receive messages.
5. `reconnecting`: Transient disconnect occurred; exponential backoff timer is active.
6. `disconnected`: Cleanly disconnected by user/API or shutdown; reconnect timers cancelled.
7. `logged_out`: WhatsApp invalidated the session (`DisconnectReason.loggedOut`); encrypted auth state is wiped.
8. `failed`: Terminal error or max reconnect attempts exceeded.

## Allowed Transitions

| From           | Allowed Next States                                                                |
| :------------- | :--------------------------------------------------------------------------------- |
| `created`      | `connecting`, `disconnected`, `failed`                                             |
| `connecting`   | `awaiting_qr`, `connected`, `reconnecting`, `disconnected`, `logged_out`, `failed` |
| `awaiting_qr`  | `connecting`, `connected`, `disconnected`, `logged_out`, `failed`                  |
| `connected`    | `reconnecting`, `disconnected`, `logged_out`, `failed`                             |
| `reconnecting` | `connecting`, `awaiting_qr`, `connected`, `disconnected`, `logged_out`, `failed`   |
| `disconnected` | `connecting`, `failed`                                                             |
| `logged_out`   | `connecting`, `disconnected`                                                       |
| `failed`       | `connecting`, `disconnected`                                                       |

## Concurrency & Backoff

- Every mutating operation (`connect`, `disconnect`, `delete`, internal `reconnect`) acquires a per-session lock in `ConnectionLifecycleManager`.
- Reconnects use exponential backoff: `min(maxDelayMs, baseDelayMs * 2^attempt) + jitter`, up to `maxAttempts` (default 5).
