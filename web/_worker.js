/**
 * 妖精 ZWC — Cloudflare Pages 运行时
 *
 * Pages 项目（wrangler pages deploy / 控制台拖拽）与 Workers（wrangler deploy）
 * 共用同一份代码：
 *   · Pages   —— 作为 _worker.js 覆盖全部请求，静态资源走 env.ASSETS
 *   · Workers —— 由 wrangler.jsonc 的 assets 绑定接入静态资源
 *
 * 对外接口：
 *   GET /api/video?bvid=BVxxxx | ?aid=170001 | ?url=<bilibili/b23 链接>
 *   GET /api/cover?u=<i0.hdslb.com 图片地址>     （补 Referer 后回源）
 *
 * © 花林妖精 · CC BY-SA 4.0
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BILI_HEADERS = {
  'User-Agent': UA,
  Referer: 'https://www.bilibili.com/',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9',
};

const VIEW_API = 'https://api.bilibili.com/x/web-interface/view';
const NAV_API = 'https://api.bilibili.com/x/web-interface/nav';
const PAGE_API = 'https://www.bilibili.com/video';

const RE_BVID = /[Bb][Vv]1[0-9A-Za-z]{9}/;
const RE_AVID = /[Aa][Vv]\s*(\d{1,12})/;

/* ------------------------------------------------------------------ */
/* 通用工具                                                            */
/* ------------------------------------------------------------------ */

/**
 * @param {any} body
 * @param {number} status
 * @param {Record<string, string>} [headers]
 */
function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers,
    },
  });
}

/**
 * @param {string} message
 * @param {number} status
 */
function fail(message, status = 400) {
  return json({ ok: false, message }, status);
}

/**
 * 只允许回源到 B 站图床，避免被当成开放代理。
 * @param {string} raw
 */
function isBiliImage(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    return /(^|\.)(hdslb\.com|bilibili\.com|bilivideo\.com|bilivideo\.cn)$/i.test(url.hostname);
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* BV / AV                                                             */
/* ------------------------------------------------------------------ */

const BV_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BV_XOR = 23442827791579n;
const BV_MASK = 2251799813685247n;
const BV_MAX = 1n << 51n;

/**
 * @param {string} bvid
 * @returns {number}
 */
function bvidToAid(bvid) {
  const tail = bvid.slice(3).split('').reverse();
  let value = 0n;
  for (const ch of tail) {
    const digit = BV_ALPHABET.indexOf(ch);
    if (digit < 0) throw new Error('BAD_BVID');
    value = value * 58n + BigInt(digit);
  }
  return Number(((value & BV_MASK) | BV_MAX) ^ BV_XOR);
}

/* ------------------------------------------------------------------ */
/* 视频信息                                                            */
/* ------------------------------------------------------------------ */

/**
 * @param {string} url
 */
async function fetchJson(url) {
  const response = await fetch(url, { headers: BILI_HEADERS, cf: { cacheTtl: 300 } });
  if (!response.ok) throw new Error(`UPSTREAM_${response.status}`);
  return response.json();
}

/**
 * @param {any} payload
 */
function unwrapView(payload) {
  if (!payload || payload.code !== 0 || !payload.data) {
    throw new Error(`API_${payload?.code ?? 'UNKNOWN'}`);
  }
  return payload.data;
}

/**
 * wbi 签名（官方 web 端同款），风控比裸接口宽松。
 * @param {Record<string, string>} params
 */
async function fetchViewWbi(params) {
  const nav = await fetchJson(NAV_API);
  const img = nav?.data?.wbi_img;
  if (!img?.img_url || !img?.sub_url) throw new Error('WBI_UNAVAILABLE');

  const pick = (url) => url.split('/').pop().split('.')[0];
  const source = (pick(img.img_url) + pick(img.sub_url)).split('');
  const mixin = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12,
    38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
    36, 20, 34, 44, 52,
  ];
  const key = mixin.map((index) => source[index] ?? '').join('').slice(0, 32);

  const query = new URLSearchParams(params);
  query.set('wts', String(Math.floor(Date.now() / 1000)));
  const sorted = [...query.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const encoded = sorted
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v).replace(/[!'()*]/g, ''))}`)
    .join('&');

  const digest = await crypto.subtle.digest('MD5', new TextEncoder().encode(encoded + key));
  const wRid = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return unwrapView(await fetchJson(`${VIEW_API}?${encoded}&w_rid=${wRid}`));
}

/**
 * 直接读视频页里的 __INITIAL_STATE__，作为最后兜底。
 * @param {string} bvid
 */
async function fetchViewFromPage(bvid) {
  const response = await fetch(`${PAGE_API}/${bvid}/`, {
    headers: {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'zh-CN,zh;q=0.9',
    },
    cf: { cacheTtl: 300 },
  });
  if (!response.ok) throw new Error(`PAGE_${response.status}`);
  const html = await response.text();
  const match = html.match(/window\.__INITIAL_STATE__=(\{.*?\});\(function\(\)/s);
  if (!match) throw new Error('PAGE_NO_STATE');
  const state = JSON.parse(match[1].replace(/\bundefined\b/g, 'null'));
  const data = state?.videoData;
  if (!data?.bvid) throw new Error('PAGE_NO_VIDEO');
  return {
    bvid: data.bvid,
    aid: data.aid,
    title: data.title,
    pic: data.pic,
    desc: data.desc,
    owner: data.owner,
  };
}

/**
 * @param {Record<string, string>} query
 */
async function loadView(query) {
  const attempts = [
    () => fetchJson(`${VIEW_API}?${new URLSearchParams(query)}`).then(unwrapView),
    () => fetchViewWbi(query),
    () => (query.bvid ? fetchViewFromPage(query.bvid) : Promise.reject(new Error('NO_BVID'))),
  ];

  let lastError;
  for (const attempt of attempts) {
    try {
      const data = await attempt();
      if (data?.bvid) return data;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('NOT_FOUND');
}

/**
 * 短链 / 分享链接 → BV 号或 AV 号。
 * @param {string} link
 */
async function resolveLink(link) {
  let url;
  try {
    url = new URL(link);
  } catch {
    throw new Error('BAD_URL');
  }
  if (!/(^|\.)(bilibili\.com|b23\.tv)$/i.test(url.hostname)) throw new Error('BAD_URL');

  let current = url.toString();
  for (let hop = 0; hop < 4; hop += 1) {
    const direct = current.match(RE_BVID) || current.match(RE_AVID);
    if (direct) return direct[0];

    const response = await fetch(current, {
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
      redirect: 'manual',
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('Location');
      if (!location) break;
      current = new URL(location, current).toString();
      continue;
    }

    const body = await response.text();
    const hit = body.match(RE_BVID) || body.match(RE_AVID);
    if (hit) return hit[0];
    break;
  }

  const fallback = current.match(RE_BVID) || current.match(RE_AVID);
  if (fallback) return fallback[0];
  throw new Error('LINK_UNRESOLVED');
}

/**
 * @param {string} token  BV 号或 AV 号
 */
function viewQuery(token) {
  const matchBv = token.match(/^[Bb][Vv]1[0-9A-Za-z]{9}$/);
  if (matchBv) return { bvid: `BV${token.slice(2)}` };
  const matchAv = token.match(/^[Aa][Vv](\d{1,12})$/);
  if (matchAv) return { aid: matchAv[1] };
  throw new Error('BAD_TOKEN');
}

/**
 * @param {any} data
 */
function shapeVideo(data) {
  const bvid = String(data.bvid ?? '');
  return {
    bvid,
    aid: Number(data.aid) || (bvid ? bvidToAid(bvid) : 0),
    title: String(data.title ?? '').replace(/\s+/g, ' ').trim(),
    desc: String(data.desc ?? ''),
    pic: String(data.pic ?? '').replace(/^http:\/\//i, 'https://'),
    owner: String(data.owner?.name ?? ''),
    duration: Number(data.duration) || 0,
  };
}

/**
 * @param {URL} url
 */
async function handleVideo(url) {
  const bvid = url.searchParams.get('bvid');
  const aid = url.searchParams.get('aid');
  const link = url.searchParams.get('url');

  let query;
  try {
    if (bvid) query = viewQuery(bvid);
    else if (aid) query = viewQuery(`av${aid.replace(/\D/g, '')}`);
    else if (link) query = viewQuery(await resolveLink(link));
    else return fail('缺少参数', 400);
  } catch (error) {
    return fail(error.message === 'BAD_URL' ? '链接无效' : '视频标识无效', 400);
  }

  try {
    const data = await loadView(query);
    return json({ ok: true, data: shapeVideo({ ...data, bvid: data.bvid ?? query.bvid }) }, 200, {
      'Cache-Control': 'public, max-age=300',
    });
  } catch {
    return fail('视频信息获取失败', 502);
  }
}

/**
 * @param {URL} url
 */
async function handleCover(url) {
  const target = url.searchParams.get('u');
  if (!target || !isBiliImage(target)) return fail('图片地址无效', 400);

  const source = target.replace(/^http:\/\//i, 'https://');
  const response = await fetch(source, {
    headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' },
    cf: { cacheTtl: 86400, cacheEverything: true },
  });
  if (!response.ok) return fail('图片加载失败', 502);

  return new Response(response.body, {
    status: 200,
    headers: {
      'Content-Type': response.headers.get('Content-Type') || 'image/jpeg',
      'Cache-Control': 'public, max-age=86400',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

/* ------------------------------------------------------------------ */
/* 入口                                                                */
/* ------------------------------------------------------------------ */

export default {
  /**
   * @param {Request} request
   * @param {{ ASSETS?: { fetch: (request: Request) => Promise<Response> } }} env
   */
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/video') {
      if (request.method !== 'GET') return fail('方法不允许', 405);
      return handleVideo(url);
    }

    if (url.pathname === '/api/cover') {
      if (request.method !== 'GET') return fail('方法不允许', 405);
      return handleCover(url);
    }

    if (env?.ASSETS) return env.ASSETS.fetch(request);

    return new Response('Not Found', { status: 404 });
  },
};
