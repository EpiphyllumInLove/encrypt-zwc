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
const SHORT_HOST = /(^|\.)(b23\.tv|bili2233\.cn|bili22\.cn|bili33\.cn)$/i;

/**
 * 整段输入是否“就是一个 B 站视频标识”。
 *
 * 强调“整段”：文本里只要还夹着别的内容，就按普通文本处理。
 * 否则“帮我看看 https://example.com”这类内容会被误当成视频去取数。
 *
 * 链接还必须是真正的视频链接：
 * - 短链域名（b23.tv 等）路径是不透明码，直接认
 * - 其余 bilibili.com 链接必须能看出 BV / av 号，
 *   像 `https://www.bilibili.com` 这种首页链接仍按文本加密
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

  let host;
  try {
    host = new URL(link).hostname;
  } catch {
    return false;
  }

  if (SHORT_HOST.test(host)) return true;
  if (!BILI_HOST.test(host)) return false;
  return RE_BVID.test(link) || RE_AVID.test(link);
}

/**
 * @param {string} value
 * @returns {boolean}
 */
export function isShortLink(value) {
  try {
    return SHORT_HOST.test(new URL(String(value).trim()).hostname);
  } catch {
    return RE_B23.test(String(value ?? ''));
  }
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

/* ------------------------------------------------------------------ */
/* 浏览器直连（JSONP）                                                  */
/* ------------------------------------------------------------------ */

let jsonpSeq = 0;
const JSONP_TIMEOUT = 12000;

/**
 * 用 <script> 拉 B 站 view 接口的 JSONP 版本。
 *
 * 关键点：api.bilibili.com 对 Cloudflare Workers 的机房 IP 整段封禁，
 * 但借用户自己浏览器的网络去请求就正常；<script> 不触发 CORS，
 * 也天然带住宅 IP，是这里最稳的一条路。
 *
 * @param {{ bvid?: string, aid?: string | number }} ref
 * @returns {Promise<any>}
 */
export function fetchVideoByJsonp(ref) {
  return new Promise((resolve, reject) => {
    if (typeof document === 'undefined') {
      reject(new Error('NO_DOM'));
      return;
    }

    jsonpSeq += 1;
    const callback = `__zwc_jsonp_${Date.now()}_${jsonpSeq}`;
    const script = document.createElement('script');
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      delete window[callback];
      script.remove();
    };

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };

    const timer = setTimeout(() => finish(reject, new Error('JSONP_TIMEOUT')), JSONP_TIMEOUT);

    window[callback] = (payload) => {
      if (!payload || payload.code !== 0 || !payload.data) {
        finish(reject, new Error(`API_${payload?.code ?? 'UNKNOWN'}`));
        return;
      }
      finish(resolve, payload.data);
    };

    const params = new URLSearchParams({ jsonp: 'jsonp', callback });
    if (ref.bvid) params.set('bvid', ref.bvid);
    else if (ref.aid) params.set('aid', String(ref.aid));
    else {
      finish(reject, new Error('BAD_REF'));
      return;
    }

    script.src = `https://api.bilibili.com/x/web-interface/view?${params.toString()}`;
    script.async = true;
    script.onerror = () => finish(reject, new Error('JSONP_ERROR'));
    document.head.appendChild(script);
  });
}

/**
 * 短链（b23.tv 等）交给服务端换出视频标识。
 * Worker 只访问短链域名，不碰 bilibili.com，避开机房 IP 封禁。
 * @param {string} link
 * @returns {Promise<{ bvid?: string, aid?: string }>}
 */
export async function fetchShortToken(link) {
  let response;
  try {
    response = await fetch(`/api/short?url=${encodeURIComponent(link)}`, {
      headers: { Accept: 'application/json' },
    });
  } catch {
    throw new Error('网络异常，请稍后重试');
  }

  const type = response.headers.get('content-type') || '';
  if (!type.includes('json')) throw new Error('接口未启用');

  const payload = await response.json();
  if (!payload?.ok || !payload.data) throw new Error(payload?.message || '短链解析失败');
  return payload.data;
}

/**
 * 完整解析流程：任意输入 → 视频信息。
 *
 * 顺序：优先浏览器直连（JSONP，住宅 IP 不会被封）；
 * 不行再退到本站 /api/video（本地开发、非 Cloudflare 环境可用）。
 *
 * @param {string} raw
 * @returns {Promise<{ bvid: string, aid: number, title: string, desc: string, cover: string, owner: string, url: string }>}
 */
export async function resolveVideo(raw) {
  const parsed = parseInput(raw);
  const link = extractLink(raw);

  if (!parsed && !link) throw new Error('请输入视频链接、AV 号或 BV 号');

  // 1. 输入里直接能认出 BV / AV 号（含完整 bilibili 链接）
  if (parsed) {
    const ref = parsed.kind === 'aid' ? { aid: parsed.value } : { bvid: parsed.value };
    try {
      return normalizeVideo(await fetchVideoByJsonp(ref));
    } catch {
      /* 落到服务端 */
    }
    const query = parsed.kind === 'aid' ? `aid=${parsed.value}` : `bvid=${parsed.value}`;
    try {
      return normalizeVideo(await fetchVideoFromApi(query));
    } catch (error) {
      if (parsed.kind === 'bvid') return fetchVideoFromPage(parsed.value).catch(() => {
        throw error;
      });
      throw error;
    }
  }

  // 2. 短链：先换出标识，再用浏览器直连取数
  if (isShortLink(link)) {
    try {
      const token = await fetchShortToken(link);
      return normalizeVideo(await fetchVideoByJsonp(token));
    } catch {
      /* 落到服务端整条链路 */
    }
  }

  return normalizeVideo(await fetchVideoFromApi(`url=${encodeURIComponent(link)}`));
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
 * 封面直连地址。配合 referrerpolicy="no-referrer"，图床不会拦。
 * @param {string} cover
 * @param {number} width
 */
export function coverSrc(cover, width = 960) {
  return coverUrl(cover, width);
}

/**
 * 直连失败时的本站代理地址。
 * @param {string} cover
 * @param {number} width
 */
export function coverProxySrc(cover, width = 960) {
  const target = coverUrl(cover, width);
  if (!target) return '';
  return `/api/cover?u=${encodeURIComponent(target)}`;
}
