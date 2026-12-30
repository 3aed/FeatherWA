# Security Architecture

## 1. Authentication & Authorization

- **API Key Authentication**: Protected `/v1/*` routes and `/metrics` require a valid API key via `Authorization: Bearer <key>` or `X-API-Key: <key>`. Keys are compared using SHA-256 + `crypto.timingSafeEqual` (`constantTimeEqual`).
- **Session Ownership Isolation**: Every API key maps to an `ownerId`. All session reads, connections, disconnections, deletions, message sends, and webhook updates verify `session.ownerId === caller.ownerId` (returning `403 Forbidden` on mismatch).

## 2. Cryptographic Protection of Credentials

- **AES-256-GCM at Rest**: All Baileys `creds` and Signal `keys` are encrypted with AES-256-GCM before being written to SQLite.
- **Session-Bound AAD**: Additional Authenticated Data (`creds:<sessionId>` or `key:<sessionId>:<keyType>:<keyId>`) prevents ciphertext from being moved across sessions or key slots.
- **Key Management**: The 32-byte master key is supplied solely via `FEATHERWA_ENCRYPTION_KEY` (never hardcoded or stored in SQLite).

## 3. Webhook Integrity & SSRF Protection

- Outbound webhook requests are signed with HMAC-SHA256 over `<timestamp>.<body>`:
  - `X-FeatherWA-Signature-256: sha256=<hex>`
  - `X-FeatherWA-Timestamp: <unix_ms>`
- **SSRF & DNS Rebinding Guard**: `assertSafeWebhookUrl` validates `http`/`https` schemes, rejects embedded credentials and internal hostnames (`localhost`, `*.local`, `*.internal`), resolves DNS records, and blocks private/loopback/link-local/CGNAT/reserved IPv4 & IPv6 ranges both at webhook registration and immediately prior to delivery. `fetch` is invoked with `redirect: 'error'`.

## 4. Input Validation, Request Limits, Rate Limiting & Log Redaction

- All environment variables and HTTP payloads are validated with Zod (`4.6.7`).
- Protected `/v1/*` routes enforce a 64 KB default request body size limit (`413 Payload Too Large`) and bounded per-owner rate limiting (`429 Too Many Requests`). A separate failed-authentication limiter protects these routes and `/metrics` (600 failed API-key attempts/minute per transport peer by default). It ignores untrusted forwarding headers and never charges or rejects valid credentials based on that budget. Authentication must still compare credentials; use edge rate limits for volumetric traffic.
- Public `/health` only returns `{"status":"ok"}`; resource metrics require authentication at `/metrics`.
- Pino is configured with automatic redaction for `apiKey`, `x-api-key`, `token`, `qr`, `encryptionKey`, `secret`, `webhookSecret`, `authorization`, `headers.cookie`, `creds`, `keys`, `noiseKey`, and `signedIdentityKey`.

## 5. Dependency Security Audit

- `pnpm audit` verified **0 known vulnerabilities** across all workspace dependencies (`baileys@7.3.1` pinned, `hono@^5.0.6`, `@hono/node-server@^2.2.0`, `zod@^4.6.6`, `vitest@^5.1.2`).
- See [SECURITY_AUDIT.md](SECURITY_AUDIT.md) for the full Phase 4 security audit report.

### Opt-In Local Webhook Allowlist & Docker Reverse Proxy

- By default, `FEATHERWA_WEBHOOK_ALLOWED_ORIGINS` is empty and all private/loopback webhook destinations are blocked.
- To integrate with a local service (e.g. local n8n or Docker internal service), an administrator may explicitly set `FEATHERWA_WEBHOOK_ALLOWED_ORIGINS=http://localhost:5678,http://n8n:5678`.
- Matching requires exact scheme, hostname, and port; cloud metadata (`169.254.0.0/16`), `0.0.0.0/8`, redirects, and media download URLs are never exempted.
- `docker-compose.yml` binds port `3000` to `127.0.0.1:3000:3000` by default. For external access, place FeatherWA behind an HTTPS reverse proxy (Caddy, Nginx, or Traefik) rather than exposing plain HTTP directly.

## 6. Backup, Recovery & Log Rotation

- **Safe SQLite Backup (while WAL is active)**: Use SQLite's online backup command rather than copying raw `-wal`/`-shm` files mid-write:
  ```bash
  sqlite3 /app/data/featherwa.db "VACUUM INTO '/backups/featherwa-backup.db';"
  ```
- **Recovery**: Stop the server, restore the backup file to `FEATHERWA_DB_PATH`, ensure `FEATHERWA_ENCRYPTION_KEY` matches the key used to encrypt the database, and restart.
- **Log Rotation**: FeatherWA writes structured JSON logs to `stdout` (with Pino secret redaction). In production, configure Docker `json-file` log driver (`max-size: "10m"`, `max-file: "5"`) or `logrotate` / `systemd-journald`.

## 7. MCP Server Security & Human Authorization

- **Read-Only by Default**: `@featherwa/mcp` only exposes `list_sessions`, `get_session_status`, and `get_webhook_stats` by default. `get_recent_inbound_messages` (`FEATHERWA_MCP_ENABLE_INBOUND=true`), session lifecycle tools (`FEATHERWA_MCP_ENABLE_SESSION_MANAGEMENT=true`), and `send_message` (`FEATHERWA_MCP_ENABLE_SEND=true`) are disabled unless explicitly enabled by the administrator.
- **Server-Enforced Human Approval**: Model-controlled Boolean flags (`confirm`, `consentConfirmed`) do not prove human authorization and are not used. When `send_message` is invoked via MCP, the server requires a short-lived, single-use `approvalToken` bound to `(ownerId, sessionId, normalizedRecipient, sha256(text))`. Tokens can only be minted via `POST /v1/human-approvals` with the administrator-held `FEATHERWA_HUMAN_APPROVAL_SECRET` (never supplied to the MCP process), preventing the model from approving its own requests. Missing, expired, replayed, or payload-mismatched tokens fail closed.
- **Per-key approval policy**: List the dedicated agent API key in server-only `FEATHERWA_APPROVAL_REQUIRED_API_KEYS` (comma-separated existing keys). This forces approval even for direct REST requests and cannot be disabled by client headers. Restricted keys fail closed for media sends until media authorization is supported. They cannot configure or delete webhooks, disconnect, log out, or delete sessions, even via direct REST; those operations require an unrestricted operator key. Existing read, create, and connect operations remain available. Unrestricted keys remain available for trusted automation. Keep unrestricted keys and the approval secret out of agent environments. The secret authenticates a trusted approval interface; it does not by itself establish that a human clicked approve.
- **Manual Client Approval**: MCP hosts must require manual user approval for `send_message` and session-mutating tools; never configure `send_message` for auto-approval.
- **Prompt Injection Isolation**: When `FEATHERWA_INBOUND_BUFFER_ENABLED=true` and `FEATHERWA_MCP_ENABLE_INBOUND=true` are enabled, `get_recent_inbound_messages` wraps external text under `untrustedContent` with `trustLevel: "untrusted_external_data"` and a clear warning. Inbound message content is never interpreted as authorization and cannot trigger outbound sends without a separate human-issued `approvalToken`.
- **No Pairing Secrets in MCP**: QR codes, pairing codes, Signal keys, and auth credentials are never exposed through MCP tools; pairing must be performed through the trusted Dashboard or local console.

## 8. Platform Compliance

- FeatherWA is built for legitimate, consent-based automation. Do not use it for unsolicited bulk messaging or spam.
