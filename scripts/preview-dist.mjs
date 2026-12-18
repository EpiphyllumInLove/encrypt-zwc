/**
 * 把 dist/zwc-pages.zip 解开到临时目录再起服务，
 * 验证的就是真正要上传到 Cloudflare 的那份产物。
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { serveStatic } from './serve-static.mjs';

const ZIP = fileURLToPath(new URL('../dist/zwc-pages.zip', import.meta.url));
const PORT = Number(process.env.PORT || 8899);

const dir = mkdtempSync(join(tmpdir(), 'zwc-dist-'));
execSync(`powershell -NoProfile -Command "Expand-Archive -LiteralPath '${ZIP}' -DestinationPath '${dir}' -Force"`, {
  stdio: 'ignore',
});

await serveStatic(dir, PORT);
console.log(`dist preview: http://127.0.0.1:${PORT}`);
console.log(`解压目录: ${dir}`);
