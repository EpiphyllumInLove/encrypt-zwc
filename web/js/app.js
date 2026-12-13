/**
 * 妖精 ZWC — 交互层
 * © 花林妖精 · CC BY-SA 4.0
 */

import { encryptText, decryptFromText, ALPHABET } from './cipher.js';
import { resolveVideo, coverSrc, coverProxySrc, isVideoRef } from './bilibili.js';

const $ = (id) => document.getElementById(id);

const els = {
  panelEnc: $('panelEnc'),
  panelDec: $('panelDec'),
  encForm: $('encForm'),
  encInput: $('encInput'),
  encSubmit: $('encSubmit'),
  encNotice: $('encNotice'),
  encOutput: $('encOutput'),
  cover: $('cover'),
  coverImg: $('coverImg'),
  coverLink: $('coverLink'),
  videoTitle: $('videoTitle'),
  cipherCanvas: $('cipherCanvas'),
  cipherMeta: $('cipherMeta'),
  copyBtn: $('copyBtn'),
  decForm: $('decForm'),
  decInput: $('decInput'),
  decSubmit: $('decSubmit'),
  decNotice: $('decNotice'),
  decOutput: $('decOutput'),
  plainText: $('plainText'),
  plainLink: $('plainLink'),
  toEncrypt: $('toEncrypt'),
  toDecrypt: $('toDecrypt'),
  toast: $('toast'),
};

const state = {
  cipher: '',
  busy: false,
  source: '',
};

const DOT_STYLES = [
  { color: '#fc5889', radius: 2.1 },
  { color: '#f79ab9', radius: 1.9 },
  { color: '#b892e0', radius: 1.7 },
  { color: '#7fa8e0', radius: 1.5 },
];

/**
 * 加密页结果区：文本模式只留密文，视频模式连封面标题一起显示。
 * @param {'text' | 'video'} kind
 */
function applyOutputKind(kind) {
  els.encOutput.dataset.kind = kind;
  const isVideo = kind === 'video';
  els.cover.hidden = !isVideo;
  els.videoTitle.hidden = !isVideo;
}

/* ------------------------------------------------------------------ */
/* 反馈                                                                */
/* ------------------------------------------------------------------ */

let toastTimer;
function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.add('is-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('is-show'), 1800);
}

function notice(el, message, tone = 'error') {
  if (!message) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.hidden = false;
  el.textContent = message;
  el.dataset.tone = tone;
}

function setBusy(button, busy) {
  button.disabled = busy;
  button.classList.toggle('is-loading', busy);
  button.setAttribute('aria-busy', busy ? 'true' : 'false');
}

/**
 * 把内部错误码翻译成给人看的话。
 * @param {unknown} error
 */
function humanize(error) {
  const message = String(/** @type {any} */ (error)?.message ?? '');
  if (!message || /^[A-Z0-9_]+$/.test(message)) return '视频信息获取失败，请稍后重试';
  if (/Failed to fetch|NetworkError|Load failed/i.test(message)) return '网络异常，请稍后重试';
  return message;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:-1000px;opacity:0;';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

/* ------------------------------------------------------------------ */
/* 密文可视化                                                          */
/* ------------------------------------------------------------------ */

function paintCipher() {
  const canvas = els.cipherCanvas;
  const strip = canvas.parentElement;
  // Tags 字符是代理对，必须按码点切分
  const symbols = Array.from(state.cipher).filter((ch) => ch !== ' ');
  if (!symbols.length) return;

  const width = strip.getBoundingClientRect().width;
  if (!width) return;

  const total = symbols.length;
  const MAX_HEIGHT = 132;
  const MIN_HEIGHT = 58;

  // 每个符号一粒点：先按舒适间距排版，太长就压缩间距，始终不超过条带上限
  let gap = 11;
  let cols = Math.max(8, Math.floor((width - 12) / gap));
  let rows = Math.ceil(total / cols);
  if (rows * gap + 12 > MAX_HEIGHT) {
    gap = Math.max(2.8, (MAX_HEIGHT - 12) / rows);
    cols = Math.max(8, Math.floor((width - 12) / gap));
    rows = Math.ceil(total / cols);
  }

  const height = Math.round(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, rows * gap + 12)));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  strip.style.height = `${height}px`;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.height = `${height}px`;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const gridWidth = cols * gap;
  const left = (width - gridWidth) / 2 + gap / 2;
  const top = (height - rows * gap) / 2 + gap / 2;
  const scale = Math.min(1, gap / 11);

  for (let i = 0; i < total; i += 1) {
    const style = DOT_STYLES[ALPHABET.indexOf(symbols[i])];
    if (!style) continue;
    const x = left + (i % cols) * gap;
    const y = top + Math.floor(i / cols) * gap;
    ctx.beginPath();
    ctx.fillStyle = style.color;
    ctx.globalAlpha = 0.9;
    ctx.arc(x, y, Math.max(0.9, Math.min(style.radius * scale, gap * 0.44)), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/* ------------------------------------------------------------------ */
/* 加密                                                                */
/* ------------------------------------------------------------------ */

function renderVideo(video) {
  els.videoTitle.textContent = video.title || '未知标题';
  els.coverLink.href = video.url || 'https://www.bilibili.com/';
  els.coverImg.alt = video.title ? `${video.title} 封面` : '视频封面';
  els.coverImg.dataset.loaded = 'false';

  const direct = coverSrc(video.cover, 1120);
  const proxy = coverProxySrc(video.cover, 1120);
  let triedProxy = false;

  els.coverImg.onload = () => {
    els.coverImg.dataset.loaded = 'true';
  };
  // 图床直连失败（部分网络环境）时换本站代理再试一次
  els.coverImg.onerror = () => {
    if (!triedProxy && proxy) {
      triedProxy = true;
      els.coverImg.src = proxy;
      return;
    }
    els.coverImg.dataset.loaded = 'true';
    els.coverImg.src = '/assets/icon-512.png';
  };

  els.coverImg.src = direct || proxy || '/assets/icon-512.png';
  applyOutputKind('video');
}

/**
 * 把明文写进结果区并上屏。
 * @param {string} text
 * @param {string} meta
 */
function showCipher(text, meta) {
  state.cipher = encryptText(text);
  state.source = text;
  els.cipherMeta.textContent = `${meta} · ${text.length} 字 · ${Array.from(state.cipher).length - 2} 字符`;
  els.encOutput.hidden = false;
  requestAnimationFrame(paintCipher);
}

async function onEncrypt(event) {
  event.preventDefault();
  if (state.busy) return;

  const raw = els.encInput.value.trim();
  notice(els.encNotice, '');

  if (!raw) {
    notice(els.encNotice, '请输入视频链接、AV 号或 BV 号');
    els.encInput.focus();
    return;
  }

  // 纯文本：直接加密，不联网（保留此路径便于自测，界面上不作提示）
  if (!isVideoRef(raw)) {
    applyOutputKind('text');
    showCipher(raw, '文本');
    return;
  }

  // 指向视频：取回简介信息，加密标题
  state.busy = true;
  setBusy(els.encSubmit, true);
  els.encOutput.hidden = true;

  try {
    const video = await resolveVideo(raw);
    if (!video.title) throw new Error('未找到这个视频');
    renderVideo(video);
    showCipher(video.title, video.bvid || `av${video.aid}`);
  } catch (error) {
    notice(els.encNotice, humanize(error));
  } finally {
    state.busy = false;
    setBusy(els.encSubmit, false);
  }
}

/* ------------------------------------------------------------------ */
/* 解密                                                                */
/* ------------------------------------------------------------------ */

function showPlain(text, url = '') {
  els.plainText.textContent = text;
  if (url) {
    els.plainLink.href = url;
    els.plainLink.textContent = '查看视频';
    els.plainLink.hidden = false;
  } else {
    els.plainLink.hidden = true;
  }
  els.decOutput.hidden = false;
}

async function onDecrypt(event) {
  event?.preventDefault?.();
  if (state.busy) return;

  const raw = els.decInput.value;
  notice(els.decNotice, '');
  els.decOutput.hidden = true;

  if (!raw.trim()) {
    notice(els.decNotice, '请输入视频链接、AV 号或 BV 号');
    els.decInput.focus();
    return;
  }

  // 1. 直接粘了密文（便于测试，不对外提示）
  const local = decryptFromText(raw);
  if (local !== null) {
    showPlain(local);
    return;
  }

  // 2. 不是视频，文本里也没有可用密文
  if (!isVideoRef(raw)) {
    notice(els.decNotice, '请输入视频链接、AV 号或 BV 号');
    return;
  }

  // 3. 输入的是视频：拉回简介再找
  state.busy = true;
  setBusy(els.decSubmit, true);

  try {
    const video = await resolveVideo(raw);
    const decoded = decryptFromText(video.desc);
    if (decoded !== null) {
      showPlain(decoded, video.url);
      return;
    }
    notice(els.decNotice, '这个视频的简介里没有密文');
  } catch (error) {
    const message = humanize(error);
    notice(els.decNotice, /视频信息获取失败|网络异常/.test(message) ? '视频信息获取失败' : message);
  } finally {
    state.busy = false;
    setBusy(els.decSubmit, false);
  }
}

/* ------------------------------------------------------------------ */
/* 模式：#encrypt / #decrypt                                            */
/* ------------------------------------------------------------------ */

/**
 * 由地址栏 hash 决定当前模式。缺省、非法值都落到解密。
 * @returns {'encrypt' | 'decrypt'}
 */
function modeFromHash() {
  return location.hash === '#encrypt' ? 'encrypt' : 'decrypt';
}

/**
 * @param {'encrypt' | 'decrypt'} mode
 * @param {{ focus?: boolean }} [options]
 */
function applyMode(mode, { focus = true } = {}) {
  const decryptMode = mode === 'decrypt';

  els.panelEnc.hidden = decryptMode;
  els.panelDec.hidden = !decryptMode;
  document.body.dataset.mode = mode;
  document.title = decryptMode ? '妖精 ZWC · 解密' : '妖精 ZWC · 加密';

  els.toEncrypt.toggleAttribute('aria-current', !decryptMode);
  els.toDecrypt.toggleAttribute('aria-current', decryptMode);

  if (!focus) return;
  if (window.matchMedia('(pointer: coarse)').matches) return;
  if (document.activeElement && document.activeElement !== document.body) return;
  (decryptMode ? els.decInput : els.encInput).focus({ preventScroll: true });
}

// 点导航只切 hash，不整页刷新
function syncFromHash({ focus = true } = {}) {
  applyMode(modeFromHash(), { focus });
}

window.addEventListener('hashchange', () => syncFromHash());

/* ------------------------------------------------------------------ */
/* 绑定                                                                */
/* ------------------------------------------------------------------ */

els.encForm.addEventListener('submit', onEncrypt);
els.decForm.addEventListener('submit', onDecrypt);

els.copyBtn.addEventListener('click', async () => {
  if (!state.cipher) return;
  const ok = await copyText(state.cipher);
  toast(ok ? '已复制，粘贴到简介即可' : '复制失败，请手动选择');
});

// 直接粘贴密文时顺手解出来，省得再点确认
els.decInput.addEventListener('paste', () => {
  requestAnimationFrame(() => {
    const raw = els.decInput.value;
    if (!raw || !raw.trim()) return;
    const decoded = decryptFromText(raw);
    if (decoded !== null) {
      notice(els.decNotice, '');
      showPlain(decoded);
    }
  });
});

els.encInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') els.encForm.requestSubmit();
});

window.addEventListener('resize', () => {
  if (!els.encOutput.hidden) paintCipher();
});

// 字体子集按需补载后，密文条宽度可能变化，重画一次
document.fonts?.ready.then(() => {
  if (!els.encOutput.hidden) paintCipher();
});

// 首屏：按地址栏 hash 决定加密还是解密，缺省即解密
if (!location.hash) history.replaceState(null, '', '#decrypt');
syncFromHash();
