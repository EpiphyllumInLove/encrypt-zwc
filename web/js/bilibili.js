/**
 * 妖精 ZWC — B 站视频定位与取数
 *
 * 支持：完整链接 / 短链 / 纯 AV 号 / 纯 BV 号，大小写任意。
 * 取数优先走本站 /api/video（服务端带 Referer，不易被风控）；
 * 服务端不可用时，BV 号退回直接读取 B 站页面内的 __INITIAL_STATE__。
 *
 * © 花林妖精 · CC BY-SA 4.0
 */

const BV_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BV_XOR = 23442827791579n;
const BV_MASK = 2251799813685247n;
const BV_MAX = 1n << 51n;

const RE_BVID = /[Bb][Vv]1[0-9A-Za-z]{9}/;
const RE_AVID = /[Aa][Vv]\s*(\d{1,12})/;
const RE_URL = /https?:\/\/[^\s"'<>，。！？、）)】]+/i;
const RE_B23 = /^https?:\/\/b23\.tv\//i;

/**
 * BV 号 → AV 号（官方 Bitwise 还原算法）。
 * @param {string} bvid
 * @returns {number}
 */
export function bvidToAid(bvid) {
  if (!/^[Bb][Vv]1[0-9A-Za-z]{9}$/.test(bvid)) throw new Error('BAD_BVID');
  const tail = bvid.slice(3).split('').reverse();
  let value = 0n;
  for (const ch of tail) {
    const digit = BV_ALPHABET.indexOf(ch);
    if (digit < 0) throw new Error('BAD_BVID');
    value = value * 58n + BigInt(digit);
  }
  return Number(((value & BV_MASK) | BV_MAX) ^ BV_XOR);
}

/**
 * 解析输入中的 BV 号 / AV 号（大小写不敏感）。
 * 纯数字按 AV 号处理。
 * @param {string} raw
 * @returns {{ kind: 'bvid' | 'aid', value: string } | null}
 */
export function parseInput(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;

  const bvid = text.match(RE_BVID);
  if (bvid) return { kind: 'bvid', value: `BV${bvid[0].slice(2)}` };

  const avid = text.match(RE_AVID);
  if (avid) return { kind: 'aid', value: avid[1] };

  const bare = text.match(/^(\d{1,12})$/);
  if (bare) return { kind: 'aid', value: bare[1] };

  return null;
}

/**
 * 取输入里的第一个链接（b23.tv 短链、手机端分享文案等）。
 * @param {string} raw
 * @returns {string | null}
 */
export function extractLink(raw) {
  const match = String(raw ?? '').match(RE_URL);
  if (!match) return null;
  return match[0].replace(/[，。！？、）)】"'<>]+$/, '');
}

const RE_PURE_BVID = /^[Bb][Vv]1[0-9A-Za-z]{9}$/;
const RE_PURE_AVID = /^[Aa][Vv]\s*\d{1,12}$/;
const BILI_HOST = /(^|\.)(bilibili\.com|b23\.tv|bili2233\.cn|bili22\.cn|bili33\.cn)$/i;

/**
 * 整段输入是否“就是一个 B 站视频标识”。
 *
 * 强调“整段”：文本里只要还夹着别的内容，就按普通文本处理。
 * 否则“帮我看看 https://example.com”这类内容会被误当成视频去取数。
 *
 * 纯数字不视为 AV 号——加密页是用来加密文本的，
 * 想按 AV 号取数请写 `av123456`，避免“加密 12345”变成查视频。
 *
 * @param {string} raw
 * @returns {boolean}
 */
export function isVideoRef(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return false;
  if (RE_PURE_BVID.test(text) || RE_PURE_AVID.test(text)) return true;

  const link = extractLink(text);
  if (!link || link !== text) return false;

  try {
    return BILI_HOST.test(new URL(link).hostname);
  } catch {
    return false;
  }
}

/**
 * @param {string} value
 * @returns {boolean}
 */
export function isShortLink(value) {
  return RE_B23.test(value);
}

/**
 * 统一视频信息结构。
 * @param {any} data
 */
export function normalizeVideo(data) {
  const raw = String(data.bvid ?? '');
  const bvid = raw ? `BV${raw.slice(2)}` : '';
  return {
    bvid,
    aid: Number(data.aid) || 0,
    title: String(data.title ?? '').trim(),
    desc: String(data.desc ?? ''),
    cover: String(data.pic ?? data.cover ?? '').replace(/^http:\/\//i, 'https://'),
    owner: data.owner?.name ? String(data.owner.name) : '',
    url: bvid ? `https://www.bilibili.com/video/${bvid}` : '',
  };
}

/**
 * 服务端取数。
 * @param {string} query  `bvid=BV1xxx` / `aid=170001` / `url=https%3A%2F%2Fb23.tv%2Fxxx`
 * @returns {Promise<any>}
 */
export async function fetchVideoFromApi(query) {
  let response;
  try {
    response = await fetch(`/api/video?${query}`, { headers: { Accept: 'application/json' } });
  } catch {
    throw new Error('网络异常，请稍后重试');
  }

  const type = response.headers.get('content-type') || '';
  if (!type.includes('json')) {
    // 拿到 HTML，说明静态资源在跑但接口没接上
    throw new Error('接口未启用');
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error('视频信息获取失败');
  }
  if (!response.ok || !payload?.ok) {
    throw new Error(payload?.message || '视频信息获取失败');
  }
  return payload.data;
}

/**
 * 浏览器端兜底：直接解析 B 站页面里的 __INITIAL_STATE__。
 * @param {string} bvid
 */
export async function fetchVideoFromPage(bvid) {
  const response = await fetch(`https://www.bilibili.com/video/${bvid}/`, { credentials: 'omit' });
  if (!response.ok) throw new Error('视频信息获取失败');
  const html = await response.text();
  const match = html.match(/window\.__INITIAL_STATE__=(\{.*?\});\(function\(\)/s);
  if (!match) throw new Error('视频信息获取失败');
  const state = JSON.parse(match[1].replace(/\bundefined\b/g, 'null'));
  const data = state?.videoData;
  if (!data?.bvid) throw new Error('视频信息获取失败');
  return normalizeVideo(data);
}

/**
 * 完整解析流程：任意输入 → 视频信息。
 * @param {string} raw
 * @returns {Promise<{ bvid: string, aid: number, title: string, desc: string, cover: string, owner: string, url: string }>}
 */
export async function resolveVideo(raw) {
  const parsed = parseInput(raw);
  let query;

  if (parsed) {
    query = parsed.kind === 'aid' ? `aid=${parsed.value}` : `bvid=${parsed.value}`;
  } else {
    const link = extractLink(raw);
    if (!link) throw new Error('请输入视频链接、BV 号或 AV 号');
    query = `url=${encodeURIComponent(link)}`;
  }

  try {
    return normalizeVideo(await fetchVideoFromApi(query));
  } catch (error) {
    if (parsed?.kind !== 'bvid') throw error;
    return fetchVideoFromPage(parsed.value);
  }
}

/**
 * 封面地址加裁切参数，控制体积。
 * @param {string} cover
 * @param {number} width
 */
export function coverUrl(cover, width = 960) {
  if (!cover) return '';
  const base = String(cover).split('@')[0];
  return `${base}@${width}w_${Math.round((width * 9) / 16)}h_1c.webp`;
}

/**
 * 走本站代理取封面：B 站图床会按 Referer 拦截站外直连。
 * @param {string} cover
 * @param {number} width
 */
export function coverSrc(cover, width = 960) {
  const target = coverUrl(cover, width);
  if (!target) return '';
  return `/api/cover?u=${encodeURIComponent(target)}`;
}
