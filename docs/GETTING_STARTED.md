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

Add to your MCP host configuration (see [mcp-config.json](../examples/mcp-config.json)):

```json
{
  "mcpServers": {
    "featherwa": {
      "command": "node",
      "args": ["packages/mcp/dist/cli.js"],
      "env": {
        "FEATHERWA_URL": "http://127.0.0.1:3000",
        "FEATHERWA_API_KEY": "your-api-key"
      }
    }
  }
}
```

## 5. Optional Web Dashboard (`@featherwa/dashboard`)

```bash
pnpm --filter @featherwa/dashboard start
# Open http://127.0.0.1:3001
```
