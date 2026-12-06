/**
 * 用本机 Edge 的 DevTools 协议截图，自查视觉效果。
 *
 * 先开一个 headless Edge：
 *   msedge --headless=new --remote-debugging-port=9444 --user-data-dir=%TEMP%\zwc-edge about:blank
 * 再：
 *   node scripts/shot.mjs <url> <out.png> [宽] [高] [fill|decrypt]
 */
import { writeFile } from 'node:fs/promises';
import http from 'node:http';
import { WebSocket } from 'ws';

const [, , url, out, w = '1440', h = '900', mode = 'encrypt'] = process.argv;
const port = Number(process.env.CDP_PORT || 9444);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getJson(path) {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (error) {
            reject(error);
          }
        });
      })
      .on('error', reject);
  });
}

const pages = await getJson('/json/list');
const page = pages.find((p) => p.type === 'page');
if (!page) throw new Error('没有可用的页面');

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.once('open', resolve);
  ws.once('error', reject);
});

let id = 0;
const pending = new Map();
ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString());
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
});

function send(method, params = {}) {
  id += 1;
  const current = id;
  ws.send(JSON.stringify({ id: current, method, params }));
  return new Promise((resolve) => pending.set(current, resolve));
}

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', {
  width: Number(w),
  height: Number(h),
  deviceScaleFactor: 2,
  mobile: Number(w) < 600,
});
await send('Page.navigate', { url });
await sleep(4500);

if (mode === 'fill') {
  const result = await send('Runtime.evaluate', {
    expression: `(async () => {
      const input = document.getElementById('encInput');
      input.value = 'BV1GJ411x7h7';
      document.getElementById('encForm').requestSubmit();
      await new Promise(r => setTimeout(r, 6000));
      return document.getElementById('encOutput').hidden ? 'hidden' : 'shown';
    })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  console.log('encrypt output:', result.result?.result?.value);
  await sleep(2500);
} else if (mode === 'decrypt') {
  await send('Runtime.evaluate', {
    expression: `(() => {
      const s = document.getElementById('modeSwitch');
      s.checked = true;
      s.dispatchEvent(new Event('change'));
    })()`,
  });
  await sleep(1500);
} else if (mode === 'decrypted') {
  await send('Runtime.evaluate', {
    expression: `(() => {
      const s = document.getElementById('modeSwitch');
      s.checked = true;
      s.dispatchEvent(new Event('change'));
      const t = document.getElementById('decInput');
      t.value = '这是一段视频简介～ \\u200b\\u200c\\u200d\\u2060\\u200b\\u200c\\u200d\\u2060 结尾';
      t.dispatchEvent(new Event('paste'));
    })()`,
  });
  await sleep(1500);
}

const shot = await send('Page.captureScreenshot', { format: 'png' });
await writeFile(out, Buffer.from(shot.result.data, 'base64'));
console.log('saved', out);
ws.close();
process.exit(0);
