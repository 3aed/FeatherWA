# FeatherWA Python SDK

Lightweight, zero-dependency Python 3.11+ client for [FeatherWA](https://github.com/3aed/FeatherWA).

```python
from featherwa import FeatherWaClient, verify_webhook_signature

client = FeatherWaClient(base_url="http://127.0.0.1:3000", api_key="your-api-key")
sessions = client.list_sessions()
```
