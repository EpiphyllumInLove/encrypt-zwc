/**
 * 打包网页版：把 web/ 压成可以直接在 Cloudflare 控制台拖拽上传的 zip。
 *
 *   node scripts/pack.mjs
 *
 * 产物：dist/zwc-pages.zip（含 index.html、_headers、assets、css、js、fonts、version.txt）
 */
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC = join(ROOT, 'web');
const OUT_DIR = join(ROOT, 'dist');
const OUT = join(OUT_DIR, 'zwc-pages.zip');

/** @param {string} dir @returns {Promise<string[]>} */
async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full)));
    else files.push(full);
  }
  return files;
}

/* ---------- 最小 zip 写入器（deflate，UTF-8 文件名） ---------- */

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosTime(date) {
  const time =
    (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

function buildZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const now = new Date();
  const { time, day } = dosTime(now);

  for (const file of files) {
    const nameBuffer = Buffer.from(file.name, 'utf8');
    const raw = file.data;
    const deflated = deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const data = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    local.writeUInt16LE(0, 28);

    locals.push(local, nameBuffer, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt32LE(offset, 42);

    centrals.push(central, nameBuffer);
    offset += local.length + nameBuffer.length + data.length;
  }

  const centralBuffer = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, centralBuffer, end]);
}

/* ---------- 主流程 ---------- */

/**
 * 生成构建号：时间戳，既做缓存击穿也做线上版本核对。
 * 例如 20261212T2216
 */
function buildStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `T${pad(date.getHours())}${pad(date.getMinutes())}`
  );
}

const BUILD = buildStamp();

/**
 * 给需要重新加载的文件打上版本号：
 * - index.html：meta + css/js 的 ?v=
 * - js/app.js：静态 import 也要带 ?v=，否则模块缓存会拖住更新
 * @param {string} name
 * @param {Buffer} data
 * @returns {Buffer}
 */
function stamp(name, data) {
  const text = data.toString('utf8');
  let next = text;

  if (name === 'index.html') {
    next = next.replaceAll('__BUILD__', BUILD);
  } else if (name === 'js/app.js') {
    next = next.replace(/(from\s+['"])(\.\/[^'"]+\.js)(['"])/g, `$1$2?v=${BUILD}$3`);
    next = next.replaceAll('__BUILD__', BUILD);
  }

  return next === text ? data : Buffer.from(next, 'utf8');
}

const absolute = await walk(SRC);
const files = [];
for (const file of absolute) {
  const name = relative(SRC, file).split(sep).join('/');
  if (name.startsWith('.')) continue;
  files.push({ name, data: stamp(name, await readFile(file)) });
}

// 构建号单独落一个 /version.txt，部署后可直接访问核对线上版本
files.push({ name: 'version.txt', data: Buffer.from(`${BUILD}\n`, 'utf8') });

files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
await mkdir(OUT_DIR, { recursive: true });
await writeFile(OUT, buildZip(files));

const total = files.reduce((sum, file) => sum + file.data.length, 0);
console.log(`打包完成 → ${relative(ROOT, OUT)}`);
console.log(`  构建号 ${BUILD}`);
console.log(`  文件 ${files.length} 个，原始 ${(total / 1024).toFixed(1)} KB，zip ${((await stat(OUT)).size / 1024).toFixed(1)} KB`);
for (const file of files) console.log(`  · ${file.name}`);
