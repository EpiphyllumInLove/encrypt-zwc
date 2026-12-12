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

// 打包时由 scripts/pack.mjs 替换成具体时间戳，用于核对线上版本
const BUILD = '__BUILD__';

const BILI_HEADERS = {
  'User-Agent': UA,
  Referer: 'https://www.bilibili.com/',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

const HTML_HEADERS = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

const VIEW_API = 'https://api.bilibili.com/x/web-interface/view';
const WBI_API = 'https://api.bilibili.com/x/web-interface/wbi/view';
const NAV_API = 'https://api.bilibili.com/x/web-interface/nav';
const PAGE_API = 'https://www.bilibili.com/video';
const HOME = 'https://www.bilibili.com/';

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
 * 先在 B 站首页预热一份 cookie（buvid3 等）。
 * 机房 IP 直接打接口经常被判风控，带上这套 cookie 明显更容易过。
 * @returns {Promise<string>}
 */
let cookieState = { value: '', at: 0 };
async function primeCookie(force = false) {
  const fresh = Date.now() - cookieState.at < 8 * 60 * 1000;
  if (!force && fresh && cookieState.value) return cookieState.value;

  try {
    const response = await fetch(HOME, { headers: HTML_HEADERS });
    const list =
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : (response.headers.get('set-cookie') || '').split(/,(?=[^;]+=)/);
    const jar = list
      .map((item) => String(item).split(';')[0].trim())
      .filter((item) => item.includes('='))
      .join('; ');
    cookieState = { value: jar, at: Date.now() };
    return jar;
  } catch {
    cookieState = { value: cookieState.value, at: Date.now() };
    return cookieState.value;
  }
}

/**
 * @param {string} url
 * @param {{ accept?: string, cookie?: string }} [options]
 */
async function biliGet(url, options = {}) {
  const cookie = options.cookie ?? (await primeCookie());
  const headers = { ...BILI_HEADERS, ...(options.accept ? { Accept: options.accept } : {}) };
  if (cookie) headers.Cookie = cookie;

  const response = await fetch(url, {
    headers,
    cf: { cacheTtl: options.cacheTtl ?? 300 },
  });
  return response;
}

/**
 * @param {string} url
 */
async function fetchJson(url) {
  const response = await biliGet(url);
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
  return unwrapView(await fetchJson(`${WBI_API}?${encoded}&w_rid=${wRid}`));
}

/**
 * 直接读视频页里的 __INITIAL_STATE__，作为最后兜底。
 * @param {string} bvid
 */
async function fetchViewFromPage(bvid) {
  const cookie = await primeCookie();
  const headers = { ...HTML_HEADERS };
  if (cookie) headers.Cookie = cookie;

  const response = await fetch(`${PAGE_API}/${bvid}/`, { headers, cf: { cacheTtl: 300 } });
  if (!response.ok) throw new Error(`PAGE_${response.status}`);
  const html = await response.text();
  const match =
    html.match(/window\.__INITIAL_STATE__=(\{.*?\});\(function\(\)/s) ||
    html.match(/window\.__INITIAL_STATE__=(\{.*?\});/s);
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
 * 依次尝试多条取数路径，收集每一步的失败原因便于排查。
 * @param {Record<string, string>} query
 */
async function loadView(query) {
  const params = new URLSearchParams(query).toString();
  const attempts = [
    ['直接接口', () => fetchJson(`${VIEW_API}?${params}`).then(unwrapView)],
    ['wbi 签名', () => fetchViewWbi(query)],
    ['av 备用', () => (query.aid ? fetchJson(`${VIEW_API}?aid=${query.aid}`).then(unwrapView) : Promise.reject(new Error('SKIP')))],
    ['视频页', () => (query.bvid ? fetchViewFromPage(query.bvid) : Promise.reject(new Error('SKIP')))],
  ];

  const errors = {};
  for (const [name, attempt] of attempts) {
    try {
      const data = await attempt();
      if (data?.bvid) return { data, errors };
    } catch (error) {
      errors[name] = String(error?.message ?? error);
    }
  }
  throw Object.assign(new Error(`NOT_FOUND ${JSON.stringify(errors)}`), { details: errors });
}

const SHORT_HOST = /(^|\.)(b23\.tv|bili2233\.cn|bili22\.cn|bili33\.cn)$/i;
const BILI_HOST = /(^|\.)(bilibili\.com|b23\.tv|bili2233\.cn|bili22\.cn|bili33\.cn)$/i;

/**
 * 短链 → 视频标识。
 *
 * 只解析短链域名自身的跳转（redirect: 'manual'），
 * 一旦 Location 里出现 BV/AV 就立刻返回，绝不去访问 bilibili.com——
 * 那一步在 Cloudflare Workers 上会被机房 IP 封禁。
 *
 * @param {string} link
 */
async function resolveShortLink(link) {
  let url;
  try {
    url = new URL(link);
  } catch {
    throw new Error('BAD_URL');
  }
  if (!BILI_HOST.test(url.hostname)) throw new Error('BAD_URL');

  let current = url.toString();
  for (let hop = 0; hop < 5; hop += 1) {
    const direct = current.match(RE_BVID) || current.match(RE_AVID);
    if (direct) return direct[0];

    const response = await fetch(current, {
      headers: HTML_HEADERS,
      redirect: 'manual',
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('Location');
      if (!location) break;
      current = new URL(location, current).toString();
      continue;
    }

    // 短链服务偶尔会直接把目标地址写在响应体里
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
 * 短链换标识：前端拿去做 JSONP 直连用。
 *
 * 这一步只访问短链域名，不访问 bilibili.com，
 * 因此在 Cloudflare Workers 上也能用。
 *
 * @param {URL} url
 */
async function handleShort(url) {
  const link = url.searchParams.get('url');
  if (!link) return fail('缺少参数', 400);

  let parsed;
  try {
    parsed = new URL(link);
  } catch {
    return fail('链接无效', 400);
  }
  if (!SHORT_HOST.test(parsed.hostname)) return fail('链接无效', 400);

  try {
    const token = viewQuery(await resolveShortLink(link));
    return json({ ok: true, data: token }, 200, { 'Cache-Control': 'public, max-age=600' });
  } catch (error) {
    // 统一 200 + ok:false：Cloudflare 会用自己的错误页替换 5xx，反而看不到原因
    return json({ ok: false, message: '短链解析失败', detail: String(error?.message ?? error) });
  }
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
    else if (link) query = viewQuery(await resolveShortLink(link));
    else return fail('缺少参数', 400);
  } catch (error) {
    return fail(error.message === 'BAD_URL' ? '链接无效' : '视频标识无效', 400);
  }

  try {
    const { data } = await loadView(query);
    return json({ ok: true, data: shapeVideo({ ...data, bvid: data.bvid ?? query.bvid }) }, 200, {
      'Cache-Control': 'public, max-age=300',
    });
  } catch (error) {
    // 用 200 承载失败：Gateway 会把 5xx 换成一整页错误页，客户端反而拿不到原因
    return json({
      ok: false,
      message: '视频信息获取失败',
      detail: error?.details ?? String(error?.message ?? error),
    });
  }
}

/**
 * 自检：报告运行环境与 B 站可达性，方便部署后排查。
 */
async function handleHealth() {
  const steps = {};

  try {
    const started = Date.now();
    const home = await fetch(HOME, { headers: HTML_HEADERS });
    steps.home = { status: home.status, ms: Date.now() - started };
    await home.body?.cancel?.();
  } catch (error) {
    steps.home = { error: String(error?.message ?? error) };
  }

  for (const [name, url] of [
    ['view', `${VIEW_API}?bvid=BV1GJ411x7h7`],
    ['page', `${PAGE_API}/BV1GJ411x7h7/`],
  ]) {
    try {
      const started = Date.now();
      const response = await biliGet(url, { accept: name === 'page' ? HTML_HEADERS.Accept : undefined });
      const text = await response.text();
      let code;
      if (name !== 'page') {
        try {
          code = JSON.parse(text).code;
        } catch {
          code = 'unparsable';
        }
      }
      steps[name] = {
        status: response.status,
        code,
        ms: Date.now() - started,
        snippet: text.slice(0, 80).replace(/\s+/g, ' '),
      };
    } catch (error) {
      steps[name] = { error: String(error?.message ?? error) };
    }
  }

  return json({ ok: true, build: BUILD, cookie: Boolean(cookieState.value), steps });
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

    if (url.pathname === '/api/short') {
      if (request.method !== 'GET') return fail('方法不允许', 405);
      return handleShort(url);
    }

    if (url.pathname === '/api/video') {
      if (request.method !== 'GET') return fail('方法不允许', 405);
      return handleVideo(url);
    }

    if (url.pathname === '/api/cover') {
      if (request.method !== 'GET') return fail('方法不允许', 405);
      return handleCover(url);
    }

    if (url.pathname === '/api/health') return handleHealth();

    // 没匹配到接口，但带 /api/ 前缀：说明 Worker 没接管到这条路由
    if (url.pathname.startsWith('/api/')) {
      return json({ ok: false, message: '接口未启用' }, 404);
    }

    if (env?.ASSETS) return env.ASSETS.fetch(request);

    return new Response('Not Found', { status: 404 });
  },
};
