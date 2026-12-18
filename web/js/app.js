/**
 * 妖精 ZWC — 交互层
 * © 花林妖精 · CC BY-SA 4.0
 */

import { encryptText, decryptFromText, scanPayloads, ALPHABET } from './cipher.js';

const $ = (id) => document.getElementById(id);

const els = {
  panelEnc: $('panelEnc'),
  panelDec: $('panelDec'),
  encForm: $('encForm'),
  encInput: $('encInput'),
  encSubmit: $('encSubmit'),
  encNotice: $('encNotice'),
  encOutput: $('encOutput'),
  cipherCanvas: $('cipherCanvas'),
  cipherMeta: $('cipherMeta'),
  copyBtn: $('copyBtn'),
  decForm: $('decForm'),
  decInput: $('decInput'),
  decSubmit: $('decSubmit'),
  decNotice: $('decNotice'),
  decOutput: $('decOutput'),
  plainText: $('plainText'),
  toEncrypt: $('toEncrypt'),
  toDecrypt: $('toDecrypt'),
  toast: $('toast'),
};

const state = {
  cipher: '',
};

const DOT_STYLES = [
  { color: '#fc5889', radius: 2.1 },
  { color: '#f79ab9', radius: 1.9 },
  { color: '#b892e0', radius: 1.7 },
  { color: '#7fa8e0', radius: 1.5 },
];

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

function onEncrypt(event) {
  event.preventDefault();

  const raw = els.encInput.value;
  notice(els.encNotice, '');

  if (!raw.trim()) {
    notice(els.encNotice, '请输入需要加密的文本');
    els.encInput.focus();
    return;
  }

  state.cipher = encryptText(raw);
  const symbols = Array.from(state.cipher).length - 2;
  els.cipherMeta.textContent = `${Array.from(raw).length} 字 · ${symbols} 字符`;
  els.encOutput.hidden = false;
  requestAnimationFrame(paintCipher);
}

/* ------------------------------------------------------------------ */
/* 解密                                                                */
/* ------------------------------------------------------------------ */

function showPlain(text) {
  els.plainText.textContent = text;
  els.decOutput.hidden = false;
}

function onDecrypt(event) {
  event?.preventDefault?.();

  const raw = els.decInput.value;
  notice(els.decNotice, '');
  els.decOutput.hidden = true;

  if (!raw.trim()) {
    notice(els.decNotice, '请粘贴包含密文的文本');
    els.decInput.focus();
    return;
  }

  const decoded = decryptFromText(raw);
  if (decoded !== null) {
    showPlain(decoded);
    return;
  }

  notice(els.decNotice, scanPayloads(raw).length ? '密文已损坏' : '未找到密文');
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
  toast(ok ? '已复制' : '复制失败，请手动选择');
});

// 粘贴后顺手解出来，省得再点确认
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
