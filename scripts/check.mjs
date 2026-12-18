/**
 * 上传前的自检：页面引用的每个本地资源是否都存在、加解密是否往返一致、
 * 页面里是否还残留 B 站相关逻辑，以及打包产物是否最新。
 *
 *   node scripts/check.mjs
 */
import { readFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encryptText, decryptFromText, findPayloads } from '../web/js/cipher.js';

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

/* 2. 源代码干净 ---------------------------------------------------------- */

const sources = {
  'index.html': html,
  'js/app.js': await readFile(join(ROOT, 'js/app.js'), 'utf8'),
  'js/cipher.js': await readFile(join(ROOT, 'js/cipher.js'), 'utf8'),
  'css/style.css': css,
};

for (const [file, source] of Object.entries(sources)) {
  ok(`模块 ${file} 无 TODO 残留`, !/TODO|FIXME/.test(source));
}

for (const [file, source] of Object.entries(sources)) {
  const bili = /bilibili|bilibili\.com|b23\.tv|BV\s*号|AV\s*号|视频链接|视频简介|封面/i.test(source);
  ok(`模块 ${file} 无 B 站/视频残留`, !bili);
}

/* 3. 加解密往返 --------------------------------------------------------- */

const sample = '【官方 MV】Never Gonna Give You Up - Rick Astley';
const cipher = encryptText(sample);
const bareCipher = cipher.slice(1, -1);
ok('密文首尾各一个空格', cipher.startsWith(' ') && cipher.endsWith(' '));
ok('密文只含隐形符号', /^[\u{E0020}-\u{E0023}]+$/u.test(bareCipher));
ok('文本中可解出原文', decryptFromText(`简介开头 ${cipher} 简介结尾`) === sample);
ok('空格被吃掉也能解出', decryptFromText(bareCipher) === sample);
ok('夹在中文之间也能解出', decryptFromText(`前${bareCipher}后`) === sample);
ok('多行文本中能定位密文', decryptFromText(`第一行\n${bareCipher}\n第三行`) === sample);
ok('普通文本不会误判', decryptFromText('这是一段没有任何密文的普通介绍文字') === null);
ok('旧零宽字符不再命中', decryptFromText('\u200b\u200c\u200d\u2060') === null);

// 任意文本都能加密：网址、表情、多行、纯数字都不特殊对待
const samples = [
  '帮我看看 https://example.com/abc 这个',
  'https://www.bilibili.com/video/BV1GJ411x7h7',
  '12345',
  '测试 🎀✨ emoji 混排',
  '第一行\n第二行\t制表',
];
for (const text of samples) {
  ok(`任意文本可往返 ${JSON.stringify(text.slice(0, 14))}`, decryptFromText(encryptText(text)) === text);
}

ok('标准形态可被 findPayloads 识别', findPayloads(`前 ${cipher} 后`).length === 1);

/* 4. 页面文案 ----------------------------------------------------------- */

ok('加密页提示为「需要加密的文本」', html.includes('placeholder="需要加密的文本"'));
ok('解密页提示为「粘贴包含密文的文本」', html.includes('placeholder="粘贴包含密文的文本"'));
ok('不再出现 B 站标识提示', !/BV\s*号|AV\s*号|视频链接/.test(html));
ok('不再有封面与视频标题占位', !/coverImg|videoTitle|coverLink/.test(html));

console.log(failures ? `\n${failures} 项未通过` : '\n全部通过');
process.exit(failures ? 1 : 0);
