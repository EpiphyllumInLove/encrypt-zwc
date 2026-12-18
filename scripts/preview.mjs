/**
 * 本地预览：直接起一个静态服务托管 web/。
 * 仅用于开发自查，Cloudflare 上不需要它。
 */
import { fileURLToPath } from 'node:url';
import { serveStatic } from './serve-static.mjs';

const ROOT = fileURLToPath(new URL('../web/', import.meta.url));
const PORT = Number(process.env.PORT || 8787);

await serveStatic(ROOT, PORT);
console.log(`preview: http://127.0.0.1:${PORT}`);
