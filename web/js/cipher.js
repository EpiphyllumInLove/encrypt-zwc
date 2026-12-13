/**
 * 妖精 ZWC — 隐形字符编解码
 *
 * 字母表取自 Unicode Tags 区（U+E0000–U+E007F），
 * 这里用其中四个已分配、且不参与 emoji 标志序列的码位，每个符号携带 2 bit：
 *   U+E0020 TAG SPACE
 *   U+E0021 TAG EXCLAMATION MARK
 *   U+E0022 TAG QUOTATION MARK
 *   U+E0023 TAG NUMBER SIGN
 *
 * 帧结构：[MAGIC][VERSION][LEN_HI][LEN_LO][UTF-8 数据...][CRC8]
 * 密文两侧各有一个普通空格，便于粘贴与检索。
 *
 * 注意：Tags 区在 UTF-16 里是代理对，所有遍历/截取都必须按码点进行。
 *
 * © 花林妖精 · CC BY-SA 4.0
 */

export const ALPHABET = ['\u{E0020}', '\u{E0021}', '\u{E0022}', '\u{E0023}'];
export const SYMBOL_SET = new Set(ALPHABET);
export const SPACE = ' ';
export const MAGIC = 0xa7;
export const VERSION = 2;

const MAX_BYTES = 0xffff;

/**
 * 把字符串拆成码点数组（Tags 字符是代理对，不能直接按下标取）。
 * @param {string} text
 * @returns {string[]}
 */
export function toCodePoints(text) {
  return Array.from(String(text ?? ''));
}

/**
 * @param {Uint8Array} bytes
 * @returns {number}
 */
function crc8(bytes) {
  let crc = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

/**
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function bytesToSymbols(bytes) {
  const out = new Array(bytes.length * 4);
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i];
    const at = i * 4;
    out[at] = ALPHABET[(byte >> 6) & 3];
    out[at + 1] = ALPHABET[(byte >> 4) & 3];
    out[at + 2] = ALPHABET[(byte >> 2) & 3];
    out[at + 3] = ALPHABET[byte & 3];
  }
  return out.join('');
}

/**
 * @param {string} symbols
 * @returns {Uint8Array}
 */
export function symbolsToBytes(symbols) {
  const chars = toCodePoints(symbols);
  if (chars.length % 4 !== 0) throw new Error('BAD_LENGTH');

  const bytes = new Uint8Array(chars.length / 4);
  for (let i = 0, j = 0; i < chars.length; i += 4, j += 1) {
    let value = 0;
    for (let k = 0; k < 4; k += 1) {
      const index = ALPHABET.indexOf(chars[i + k]);
      if (index < 0) throw new Error('BAD_SYMBOL');
      value = (value << 2) | index;
    }
    bytes[j] = value;
  }
  return bytes;
}

/**
 * 将明文帧化为带空格的隐形密文。
 * @param {string} text
 * @returns {string}
 */
export function encryptText(text) {
  const body = new TextEncoder().encode(text);
  if (body.length > MAX_BYTES) throw new Error('TOO_LONG');

  const frame = new Uint8Array(body.length + 5);
  frame[0] = MAGIC;
  frame[1] = VERSION;
  frame[2] = (body.length >> 8) & 0xff;
  frame[3] = body.length & 0xff;
  frame.set(body, 4);
  frame[frame.length - 1] = crc8(frame.subarray(0, frame.length - 1));

  return `${SPACE}${bytesToSymbols(frame)}${SPACE}`;
}

/**
 * 解析一段纯符号，失败时抛出错误。
 * @param {string} symbols
 * @returns {string}
 */
export function decryptSymbols(symbols) {
  const bytes = symbolsToBytes(symbols);
  if (bytes.length < 5) throw new Error('BAD_PAYLOAD');
  if (bytes[0] !== MAGIC) throw new Error('BAD_MAGIC');
  if (bytes[1] !== VERSION) throw new Error('BAD_VERSION');

  const length = (bytes[2] << 8) | bytes[3];
  if (bytes.length !== length + 5) throw new Error('BAD_LENGTH');
  if (crc8(bytes.subarray(0, bytes.length - 1)) !== bytes[bytes.length - 1]) throw new Error('BAD_CRC');

  return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(4, 4 + length));
}

/**
 * 在密文两端做最多 3 个符号的对齐容错后再解析。
 * 每 4 个符号对齐 1 个字节，所以首尾各丢 1–3 个符号时可试着重排。
 * @param {string} symbols
 * @returns {string}
 */
export function decryptLoose(symbols) {
  const chars = toCodePoints(symbols);
  const errors = [];

  for (const [head, tail] of [[0, 0], [1, 0], [0, 1], [2, 0], [0, 2], [3, 0], [0, 3]]) {
    const end = chars.length - tail;
    if (end - head <= 0) continue;
    const slice = chars.slice(head, end).join('');
    if (toCodePoints(slice).length % 4 !== 0) continue;
    try {
      return decryptSymbols(slice);
    } catch (error) {
      errors.push(error);
    }
  }
  throw errors.length ? errors[errors.length - 1] : new Error('BAD_PAYLOAD');
}

/**
 * 找出文本中所有“连续符号”片段，以及它两侧是否各有一个空格。
 *
 * 空格包围是标准形态，优先尝试；但很多编辑器会吃掉行首行尾的空格，
 * 所以没有空格包围的片段也要收进来，靠帧校验（MAGIC + 长度 + CRC）兜底。
 *
 * @param {string} text
 * @returns {Array<{ symbols: string, spaced: boolean }>}
 */
export function scanPayloads(text) {
  if (typeof text !== 'string' || !text) return [];
  const chars = toCodePoints(text);
  const isSpace = (ch) => ch === ' ' || ch === '\u00a0' || ch === '\u3000';
  const found = [];

  for (let i = 0; i < chars.length; i += 1) {
    if (!SYMBOL_SET.has(chars[i])) continue;
    let end = i;
    while (end < chars.length && SYMBOL_SET.has(chars[end])) end += 1;
    const symbols = chars.slice(i, end).join('');
    const spaced = i > 0 && isSpace(chars[i - 1]) && end < chars.length && isSpace(chars[end]);
    found.push({ symbols, spaced });
    i = end - 1;
  }

  // 有空格包围的排前面，同组的长的排前面（更可能是完整帧）
  return found.sort((a, b) => {
    if (a.spaced !== b.spaced) return a.spaced ? -1 : 1;
    return toCodePoints(b.symbols).length - toCodePoints(a.symbols).length;
  });
}

/**
 * 查找“中间有且仅有符号的两个空格”，返回其中的符号串。
 * @param {string} text
 * @returns {string[]}
 */
export function findPayloads(text) {
  return scanPayloads(text)
    .filter((item) => item.spaced)
    .map((item) => item.symbols);
}

/**
 * 从任意文本中提取并解密。
 *
 * 无论是完整的视频简介、随手粘贴的一句话，还是只剩一段孤立符号的文本，
 * 只要里面藏着帧且校验通过，就能还原。
 *
 * @param {string} text
 * @returns {string | null}
 */
export function decryptFromText(text) {
  if (typeof text !== 'string' || !text) return null;

  // 先看用户是不是直接粘了带空格的密文
  const trimmed = text.trim();
  if (trimmed) {
    const chars = toCodePoints(trimmed);
    if (chars.every((ch) => SYMBOL_SET.has(ch)) && chars.length % 4 === 0) {
      try {
        return decryptSymbols(trimmed);
      } catch {
        /* 继续尝试其他形态 */
      }
    }
  }

  for (const { symbols } of scanPayloads(text)) {
    try {
      return decryptLoose(symbols);
    } catch {
      /* 尝试下一个候选串 */
    }
  }
  return null;
}
