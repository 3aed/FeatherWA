import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@featherwa/shared';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, '..', 'public');

const HOST = process.env['DASHBOARD_HOST'] ?? '127.0.0.1';
const PORT = Number(process.env['DASHBOARD_PORT'] ?? '3001');
const API_URL = (process.env['FEATHERWA_API_URL'] ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');

const logger = createLogger({ name: 'featherwa-dashboard', level: 'info' });

const STATIC_FILES: Readonly<Record<string, { file: string; contentType: string }>> = {
  '/': { file: 'index.html', contentType: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', contentType: 'text/html; charset=utf-8' },
  '/styles.css': { file: 'styles.css', contentType: 'text/css; charset=utf-8' },
  '/app.js': { file: 'app.js', contentType: 'application/javascript; charset=utf-8' },
};

async function proxyApi(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const targetPath = (req.url ?? '/').replace(/^\/api/, '');
  const targetUrl = `${API_URL}${targetPath}`;

  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;

  const headers: Record<string, string> = {};
  const apiKey = req.headers['x-api-key'];
  const auth = req.headers['authorization'];
  const contentType = req.headers['content-type'];
  if (typeof apiKey === 'string') headers['x-api-key'] = apiKey;
  if (typeof auth === 'string') headers['authorization'] = auth;
  if (typeof contentType === 'string') headers['content-type'] = contentType;

  const upstream = await fetch(targetUrl, {
    method: req.method ?? 'GET',
    headers,
    ...(body !== undefined && req.method !== 'GET' && req.method !== 'HEAD' ? { body } : {}),
  });

  const respBuf = Buffer.from(await upstream.arrayBuffer());
  res.writeHead(upstream.status, {
    'content-type': upstream.headers.get('content-type') ?? 'application/json',
  });
  res.end(respBuf);
}

export function createDashboardServer() {
  return createServer((req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0] ?? '/';

    if (urlPath.startsWith('/api/')) {
      void proxyApi(req, res).catch((err: unknown) => {
        logger.warn({ err }, 'Dashboard API proxy error');
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({ error: { code: 'PROXY_ERROR', message: 'Upstream unreachable' } }),
        );
      });
      return;
    }

    const asset = STATIC_FILES[urlPath];
    if (asset === undefined) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    const content = readFileSync(join(PUBLIC_DIR, asset.file), 'utf8');
    res.writeHead(200, {
      'content-type': asset.contentType,
      'content-security-policy':
        "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none';",
    });
    res.end(content);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = createDashboardServer();
  server.listen(PORT, HOST, () => {
    logger.info({ host: HOST, port: PORT, apiUrl: API_URL }, 'FeatherWA Dashboard listening');
  });
}
