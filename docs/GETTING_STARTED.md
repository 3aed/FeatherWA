# Getting Started with FeatherWA

## 1. Docker Compose Quickstart

```bash
cp .env.example .env
# Edit FEATHERWA_ENCRYPTION_KEY and FEATHERWA_API_KEYS in .env
docker compose up -d --build
curl http://127.0.0.1:3000/health
```

## 2. TypeScript SDK (`@featherwa/sdk`)

```ts
import { FeatherWaClient } from '@featherwa/sdk';

const client = new FeatherWaClient({
  baseUrl: 'http://127.0.0.1:3000',
  apiKey: process.env.FEATHERWA_API_KEY!,
});

await client.createSession('support-1');
await client.connectSession('support-1');
```

## 3. Python SDK (`featherwa`)

```python
from featherwa import FeatherWaClient

client = FeatherWaClient(base_url="http://127.0.0.1:3000", api_key="your-api-key")
print(client.list_sessions())
```

## 4. MCP Server (`@featherwa/mcp`)

The MCP server is **read-only by default** (`list_sessions`, `get_session_status`, `get_webhook_stats`). Write-capable tools and inbound message reading are disabled unless explicitly enabled by an administrator.

Use an **absolute path** to `packages/mcp/dist/cli.js` in your MCP client configuration (see [mcp-config.json](../examples/mcp-config.json)):

- **Linux**: `"/opt/featherwa/packages/mcp/dist/cli.js"`
- **macOS**: `"/Users/<your-user>/FeatherWA/packages/mcp/dist/cli.js"`
- **Windows**: `"C:\\FeatherWA\\packages\\mcp\\dist\\cli.js"`

```json
{
  "mcpServers": {
    "featherwa": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/FeatherWA/packages/mcp/dist/cli.js"],
      "env": {
        "FEATHERWA_URL": "http://127.0.0.1:3000",
        "FEATHERWA_API_KEY": "your-api-key",
        "FEATHERWA_MCP_ENABLE_SEND": "false",
        "FEATHERWA_MCP_ENABLE_INBOUND": "false",
        "FEATHERWA_MCP_ENABLE_SESSION_MANAGEMENT": "false"
      }
    }
  }
}
```

Once `@featherwa/mcp` is published to npm, you can also run it directly as a package:

```json
{
  "mcpServers": {
    "featherwa": {
      "command": "npx",
      "args": ["-y", "@featherwa/mcp"],
      "env": {
        "FEATHERWA_URL": "http://127.0.0.1:3000",
        "FEATHERWA_API_KEY": "your-api-key"
      }
    }
  }
}
```

### Mandatory Manual Approval & Human Approval Tokens

On the server, configure a dedicated API key for your AI agent in `FEATHERWA_API_KEYS` and include that exact key in the comma-separated `FEATHERWA_APPROVAL_REQUIRED_API_KEYS` setting. Set a separate random `FEATHERWA_HUMAN_APPROVAL_SECRET` of at least 32 characters. Docker Compose forwards both settings. Never share the approval secret or an unrestricted API key with an agent.

The server rejects outbound REST requests made with a restricted key without a valid approval token, even if the client omits the approval header or sets it to false. Restricted keys currently support approved text sends only; media sends are denied. Restricted keys also cannot configure/delete webhooks, disconnect, log out, or delete sessions; use a separate trusted operator key. Existing keys not listed remain unrestricted for trusted automation.

- Always keep **manual tool approval** enabled in your MCP client for `send_message`, `create_session`, `connect_session`, and `disconnect_session` (restricted keys cannot disconnect). **Never** configure `send_message` for auto-approval.
- When `FEATHERWA_MCP_ENABLE_SEND=true` is enabled, `send_message` also requires a short-lived, single-use `approvalToken` issued by a human operator via `POST /v1/human-approvals` using `X-FeatherWA-Human-Approval-Secret` (`FEATHERWA_HUMAN_APPROVAL_SECRET` on the server, never shared with the MCP client).
- Account pairing must be completed in the trusted Dashboard or local console (`pnpm console`); QR codes are never exposed to MCP tools.

## 5. Optional Web Dashboard (`@featherwa/dashboard`)

```bash
pnpm --filter @featherwa/dashboard start
# Open http://127.0.0.1:3001
```
