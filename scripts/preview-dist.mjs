/**
 * 把 dist/zwc-pages.zip 解开到临时目录并起服务，验证“实际要部署的东西”能用。
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execSync } from 'node:child_process';

const ZIP = fileURLToPath(new URL('../dist/zwc-pages.zip', import.meta.url));
const ROOT = mkdtempSync(join(tmpdir(), 'zwc-dist-')) + '\\';
execSync(
  `powershell -NoProfile -Command "Expand-Archive -LiteralPath '${ZIP}' -DestinationPath '${ROOT}' -Force"`,
  { stdio: 'ignore' }
);

const { default: worker } = await import('file://' + join(ROOT, '_worker.js').replace(/\\/g, '/'));

const PORT = Number(process.env.PORT || 8899);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const ASSETS = {
  async fetch(request) {
    const url = new URL(request.url);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname.endsWith('/')) pathname += 'index.html';
    const safe = normalize(pathname).replace(/^(\.\.[/\\])+/, '');
    const file = join(ROOT, safe);
    if (!file.startsWith(ROOT)) return new Response('Forbidden', { status: 403 });
    try {
      const body = await readFile(file);
      return new Response(body, {
        status: 200,
        headers: { 'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream' },
      });
    } catch {
      return new Response('Not Found', { status: 404 });
    }
  },
};

http
  .createServer(async (req, res) => {
    const request = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method,
      headers: req.headers,
    });
    try {
      const response = await worker.fetch(request, { ASSETS });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(String(error?.stack || error));
    }
  })
  .listen(PORT, '127.0.0.1', () => console.log(`dist preview: http://127.0.0.1:${PORT}`));
