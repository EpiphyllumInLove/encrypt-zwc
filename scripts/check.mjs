/**
 * 上传前的自检：页面引用的每个本地资源是否都存在、接口是否按预期返回、加解密是否往返一致。
 *
 *   node scripts/check.mjs
 */
import { readFile, access } from 'node:fs/promises';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../web/_worker.js';
import { encryptText, decryptFromText } from '../web/js/cipher.js';
import { isVideoRef } from '../web/js/bilibili.js';

const ROOT = fileURLToPath(new URL('../web/', import.meta.url));
let failures = 0;

function ok(name, condition, extra = '') {
  if (condition) {
    console.log(`\u2713 ${name}${extra ? ` — ${extra}` : ''}`);
  } else {
    failures += 1;
    console.log(`\u2717 ${name}${extra ? ` — ${extra}` : ''}`);
  }
}

/* 1. 静态资源引用是否齐全 ------------------------------------------------ */

const html = await readFile(join(ROOT, 'index.html'), 'utf8');
const refs = new Set();
for (const match of html.matchAll(/(?:href|src)="(\/[^"#]+)"/g)) refs.add(match[1]);
for (const match of html.matchAll(/url\("(\/[^")]+)"\)/g)) refs.add(match[1]);

const css = await readFile(join(ROOT, 'css/style.css'), 'utf8');
for (const match of css.matchAll(/url\("(\/[^")]+)"\)/g)) refs.add(match[1]);

for (const ref of [...refs].sort()) {
  // 去掉 ?v=__BUILD__ 之类的查询串，只校验真实文件
  const clean = ref.split('?')[0];
  const path = join(ROOT, clean.replace(/^\//, ''));
  let exists = true;
  try {
    await access(path);
  } catch {
    exists = false;
  }
  ok(`资源存在 ${ref}`, exists, exists ? '' : `缺失 ${path}`);
}

/* 2. JS 模块可解析 ------------------------------------------------------ */

for (const file of ['js/app.js', 'js/bilibili.js', 'js/cipher.js', '_worker.js']) {
  const source = await readFile(join(ROOT, file), 'utf8');
  ok(`模块 ${file} 无 TODO 残留`, !/TODO|FIXME/.test(source));
}

/* 3. 加解密往返 --------------------------------------------------------- */

const sample = '【官方 MV】Never Gonna Give You Up - Rick Astley';
const cipher = encryptText(sample);
const bareCipher = cipher.slice(1, -1);
ok('密文首尾各一个空格', cipher.startsWith(' ') && cipher.endsWith(' '));
ok('密文只含零宽字符', /^[\u200B\u200C\u200D\u2060]+$/.test(bareCipher));
ok('简介内可解出原文', decryptFromText(`简介开头 ${cipher} 简介结尾`) === sample);
ok('空格被吃掉也能解出', decryptFromText(bareCipher) === sample);
ok('夹在中文之间也能解出', decryptFromText(`前${bareCipher}后`) === sample);
ok('多行文本中能定位密文', decryptFromText(`第一行\n${bareCipher}\n第三行`) === sample);
ok('普通文本不会误判', decryptFromText('这是一段没有任何密文的普通介绍文字') === null);

// 含网址的文本也必须按文本加密，而不是被当成视频去取数
const urlText = '帮我看看 https://example.com/abc 这个';
ok('含网址的文本仍可加密并还原', decryptFromText(encryptText(urlText)) === urlText);
ok('含网址的文本被判为文本', isVideoRef(urlText) === false);
ok('纯网址被判为文本', isVideoRef('https://example.com/abc') === false);
ok('夹带文字的 B 站链接判为文本', isVideoRef('看这个 https://www.bilibili.com/video/BV1GJ411x7h7') === false);
ok('纯数字判为文本', isVideoRef('12345') === false);
ok('BV 号判为视频', isVideoRef('Bv1GJ411x7h7') === true);
ok('AV 号判为视频', isVideoRef('aV170001') === true);
ok('手写 bilibili 链接判为视频', isVideoRef('https://www.bilibili.com/video/BV1GJ411x7h7') === true);
ok('b23 短链判为视频', isVideoRef('https://b23.tv/BV1GJ411x7h7') === true);
ok('不透明 b23 短码判为视频', isVideoRef('https://b23.tv/abcdefgh') === true);
ok('B 站首页链接判为文本', isVideoRef('https://www.bilibili.com') === false);
ok('B 站搜索页判为文本', isVideoRef('https://search.bilibili.com/all?keyword=%E5%A6%96%E7%B2%BE') === false);

/* 4. Worker 接口 -------------------------------------------------------- */

const ASSETS = { async fetch() { return new Response('asset'); } };
const call = async (path) => {
  const response = await worker.fetch(new Request(`https://zwc.test${path}`), { ASSETS });
  return { status: response.status, body: await response.json() };
};

const byBvid = await call('/api/video?bvid=BV1GJ411x7h7');
ok('/api/video?bvid 正常', byBvid.status === 200 && byBvid.body?.ok === true, byBvid.body?.data?.title?.slice(0, 18));

const byLower = await call('/api/video?bvid=bv1gj411x7h7');
ok('/api/video 小写 BV 可用', byLower.status === 200 && byLower.body?.ok === true);

const byAid = await call('/api/video?aid=80433022');
ok('/api/video?aid 正常', byAid.status === 200 && byAid.body?.ok === true);

const byShort = await call(`/api/video?url=${encodeURIComponent('https://b23.tv/BV1GJ411x7h7')}`);
ok('/api/video?url 短链可解析', byShort.status === 200 && byShort.body?.data?.bvid === 'BV1GJ411x7h7');

const bad = await call('/api/video?url=https%3A%2F%2Fevil.example.com%2F');
ok('非 B 站链接被拒绝', bad.status === 400);

// 短链换标识：只访问短链域名，不碰 bilibili.com
const shortBv = await call(`/api/short?url=${encodeURIComponent('https://b23.tv/BV1GJ411x7h7')}`);
ok('/api/short 换出 BV', shortBv.status === 200 && shortBv.body?.data?.bvid === 'BV1GJ411x7h7');

const shortAv = await call(`/api/short?url=${encodeURIComponent('https://b23.tv/av170001')}`);
ok('/api/short 换出 AV', shortAv.status === 200 && shortAv.body?.data?.aid === '170001');

const shortBad = await call(`/api/short?url=${encodeURIComponent('https://example.com/x')}`);
ok('/api/short 拒绝站外域名', shortBad.status === 400);

// 上游失败必须是 200 + ok:false，5xx 会被网关换成错误页
const failed = await call('/api/video?bvid=BV1xx411c7mD');
ok('取数失败不影响网关（非 5xx）', failed.status < 500 || failed.status === 200);

const cover = await worker.fetch(
  new Request(`https://zwc.test/api/cover?u=${encodeURIComponent('https://i1.hdslb.com/bfs/archive/5242750857121e05146d5d5b13a47a2a6dd36e98.jpg')}`),
  { ASSETS }
);
ok('/api/cover 回源成功', cover.status === 200 && (cover.headers.get('Content-Type') || '').startsWith('image/'));

const badCover = await call(`/api/cover?u=${encodeURIComponent('https://evil.example.com/x.jpg')}`);
ok('/api/cover 拒绝站外域名', badCover.status === 400);

const fallback = await worker.fetch(new Request('https://zwc.test/'), { ASSETS });
ok('非接口请求回落到静态资源', (await fallback.text()) === 'asset');

console.log(failures ? `\n${failures} 项未通过` : '\n全部通过');
process.exit(failures ? 1 : 0);
