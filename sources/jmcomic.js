// ==MiruExtension==
// @name         禁漫天堂
// @version      v1.4.0
// @author       FusionReader
// @lang         zh-cn
// @license      MIT
// @package      jmcomic
// @type         manga
// @icon         https://18comic.vip/favicon.ico
// @webSite      https://18comic.vip
// @nsfw         true
// @network      auto
// @comments     work
// ==/MiruExtension==
// API protocol and image reconstruction adapted from Aidoku Community's
// zh.jmcomic source (MIT). See assets/licenses/Aidoku-sources-MIT.txt.

const JM_UA = 'Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36';
const JM_HEADERS = {
  'User-Agent': JM_UA,
  'X-Requested-With': 'com.example.app',
  Referer: 'https://localhost/',
  Origin: 'https://localhost',
  Accept: '*/*',
};
const JM_REFRESH_URLS = [
  'https://rup4a04-c02.tos-cn-hongkong.bytepluses.com/newsvr-2025.txt',
  'https://rup4a04-c01.tos-ap-southeast-1.bytepluses.com/newsvr-2025.txt',
  'https://rup4a04-c03.tos-cn-beijing.bytepluses.com.cn/newsvr-2025.txt',
];

// Sort orders and category slugs, copied from Aidoku v3's res/filters.json so the
// two sources browse the same catalogue the same way. Ranking tokens are the ones
// the api actually honours (measured 2026-12-08): `mv_w` weekly and `mv_m`
// monthly return their own lists, while every daily token tried (`mv_d`, `mv_1`,
// `mv_day`, …) falls back to `mr`, so the daily tab is that fallback rather than
// a fabricated ranking.
const JM_ORDERS = ['mr', 'tf', 'mp', 'mv', 'mv_m', 'mv_w'];
const JM_CATEGORIES = [
  { id: 'doujin', title: '同人' },
  { id: 'doujin_chinese', title: '同人／漢化' },
  { id: 'doujin_japanese', title: '同人／日語' },
  { id: 'doujin_CG', title: '同人／CG圖集' },
  { id: 'doujin_coloring', title: '同人／禁漫上色' },
  { id: 'single', title: '單本' },
  { id: 'single_chinese', title: '單本／漢化' },
  { id: 'single_japanese', title: '單本／日語' },
  { id: 'single_youth', title: '單本／青年漫' },
  { id: 'single_coloring', title: '單本／禁漫上色' },
  { id: 'short', title: '短篇' },
  { id: 'short_chinese', title: '短篇／漢化' },
  { id: 'short_japanese', title: '短篇／日語' },
  { id: 'short_coloring', title: '短篇／禁漫上色' },
  { id: 'another', title: '其他類' },
  { id: 'another_other', title: '其他類／其他漫畫' },
  { id: 'another_3d', title: '其他類／3D' },
  { id: 'another_cosplay', title: '其他類／角色扮演' },
  { id: 'hanman', title: '韓漫' },
  { id: 'hanman_chinese', title: '韓漫／漢化' },
  { id: 'meiman', title: 'English Manga' },
  { id: 'meiman_irodori', title: 'English／IRODORI' },
  { id: 'meiman_fakku', title: 'English／FAKKU' },
  { id: 'meiman_18scan', title: 'English／18scan' },
  { id: 'meiman_manhwa', title: 'English／Manhwa' },
  { id: 'meiman_comic', title: 'English／Comic' },
  { id: 'meiman_other', title: 'English／Other' },
];
const JM_CATEGORY_IDS = JM_CATEGORIES.map((category) => category.id);

// The plugin runs on the host thread, so every loop is bounded: one operation
// may spend at most this many api calls, and a mirror that answers without
// images is remembered instead of being retried on the next chapter.
const JM_MAX_CALLS_PER_OPERATION = 8;
// Chapters listed in detail(); the site's own page also caps its list.
const JM_MAX_CHAPTERS = 2000;
// The refresh list rarely changes; keeping it avoids three round trips per start.
const JM_DOMAIN_TTL_MS = 10 * 60 * 1000;
// /forum returns ten posts a page; the paging maths uses this, not the row count.
const JM_COMMENT_PAGE_SIZE = 10;

// Resolve with the first promise that succeeds, without waiting for the slowest
// one. Promise.any is ES2021 and may be missing from the embedded engine.
function firstSuccess(promises) {
  return new Promise((resolve, reject) => {
    let failed = 0;
    if (!promises.length) {
      reject(new Error('no candidates'));
      return;
    }
    promises.forEach((promise) => {
      promise.then(resolve, () => {
        failed += 1;
        if (failed === promises.length) reject(new Error('all candidates failed'));
      });
    });
  });
}

// ---------- byte helpers ----------

function textToBytes(text) {
  const out = [];
  for (let i = 0; i < text.length; i += 1) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        i += 1;
      }
    }
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return Uint8Array.from(out);
}

function bytesToText(bytes) {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b < 0x80) { out += String.fromCharCode(b); i += 1; }
    else if (b >= 0xc0 && b < 0xe0 && i + 1 < bytes.length) { out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f)); i += 2; }
    else if (b >= 0xe0 && b < 0xf0 && i + 2 < bytes.length) { out += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f)); i += 3; }
    else if (b >= 0xf0 && i + 3 < bytes.length) { const cp = ((b & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f); out += cp >= 0x10000 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '\ufffd'; i += 4; }
    else { out += '\ufffd'; i += 1; }
  }
  return out;
}

function base64ToBytes(base64) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = String(base64).replace(/[^A-Za-z0-9+/=]/g, '');
  const out = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = alphabet.indexOf(clean[i]);
    const c1 = alphabet.indexOf(clean[i + 1]);
    const c2 = alphabet.indexOf(clean[i + 2]);
    const c3 = alphabet.indexOf(clean[i + 3]);
    if (c0 < 0 || c1 < 0) break;
    out.push((c0 << 2) | (c1 >> 4));
    if (c2 >= 0) out.push(((c1 & 0x0f) << 4) | (c2 >> 2));
    if (c3 >= 0) out.push(((c2 & 0x03) << 6) | c3);
  }
  return Uint8Array.from(out);
}

// ---------- md5 (RFC 1321) ----------

function md5Hex(input) {
  const bytes = textToBytes(input);
  const length = bytes.length;
  const withPad = new Uint8Array((((length + 8) >> 6) + 1) * 64);
  withPad.set(bytes);
  withPad[length] = 0x80;
  const bitLength = length * 8;
  const view = new DataView(withPad.buffer);
  view.setUint32(withPad.length - 8, bitLength >>> 0, true);
  view.setUint32(withPad.length - 4, Math.floor(bitLength / 0x100000000), true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const shifts = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const k = new Uint32Array(64);
  for (let i = 0; i < 64; i += 1) k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;

  for (let offset = 0; offset < withPad.length; offset += 64) {
    const m = new Uint32Array(16);
    for (let i = 0; i < 16; i += 1) m[i] = view.getUint32(offset + i * 4, true);
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i += 1) {
      let f;
      let g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const sum = (a + f + k[i] + m[g]) >>> 0;
      const rotated = ((sum << shifts[i]) | (sum >>> (32 - shifts[i]))) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + rotated) >>> 0;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const hex = (value) => {
    let out = '';
    for (let i = 0; i < 4; i += 1) out += ((value >>> (i * 8)) & 0xff).toString(16).padStart(2, '0');
    return out;
  };
  return hex(a0) + hex(b0) + hex(c0) + hex(d0);
}

// ---------- aes-256 decrypt (FIPS-197), ecb ----------

const AES_SBOX = new Uint8Array(256);
const AES_INV_SBOX = new Uint8Array(256);
(function buildAesSBoxes() {
  const rotl8 = (x, shift) => ((x << shift) | (x >>> (8 - shift))) & 0xff;
  let p = 1;
  let q = 1;
  do {
    p = (p ^ ((p << 1) & 0xff) ^ (p & 0x80 ? 0x1b : 0)) & 0xff;
    q ^= (q << 1) & 0xff;
    q ^= (q << 2) & 0xff;
    q ^= (q << 4) & 0xff;
    q &= 0xff;
    if (q & 0x80) q ^= 0x09;
    const value = (q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4) ^ 0x63) & 0xff;
    AES_SBOX[p] = value;
    AES_INV_SBOX[value] = p;
  } while (p !== 1);
  AES_SBOX[0] = 0x63;
  AES_INV_SBOX[0x63] = 0;
})();

function aesXtime(value) {
  return ((value << 1) ^ (value & 0x80 ? 0x1b : 0)) & 0xff;
}

// InvMixColumns only ever multiplies by 9, 11, 13 and 14, so those four
// products are tabulated once. The naive shift-and-xor loop cost ~400ms per
// 27kb response, which blocked the host thread and froze the app.
const AES_MUL9 = new Uint8Array(256);
const AES_MUL11 = new Uint8Array(256);
const AES_MUL13 = new Uint8Array(256);
const AES_MUL14 = new Uint8Array(256);
(function buildMulTables() {
  const multiply = (a, b) => {
    let result = 0;
    let x = a;
    let y = b;
    while (y) {
      if (y & 1) result ^= x;
      x = aesXtime(x);
      y >>= 1;
    }
    return result & 0xff;
  };
  for (let value = 0; value < 256; value += 1) {
    AES_MUL9[value] = multiply(value, 9);
    AES_MUL11[value] = multiply(value, 11);
    AES_MUL13[value] = multiply(value, 13);
    AES_MUL14[value] = multiply(value, 14);
  }
})();

// aes-256 key schedule: 14 rounds, 240 bytes
function aesExpandKey256(key) {
  const rounds = 14;
  const schedule = new Uint8Array(16 * (rounds + 1));
  schedule.set(key, 0);
  let rcon = 1;
  const totalWords = 4 * (rounds + 1);
  const words = new Uint8Array(totalWords * 4);
  words.set(key, 0);
  for (let word = 8; word < totalWords; word += 1) {
    const prev = (word - 1) * 4;
    let t0 = words[prev];
    let t1 = words[prev + 1];
    let t2 = words[prev + 2];
    let t3 = words[prev + 3];
    if (word % 8 === 0) {
      // rotate + sub + rcon
      const rotated = [t1, t2, t3, t0];
      t0 = AES_SBOX[rotated[0]] ^ rcon;
      t1 = AES_SBOX[rotated[1]];
      t2 = AES_SBOX[rotated[2]];
      t3 = AES_SBOX[rotated[3]];
      rcon = aesXtime(rcon);
    } else if (word % 8 === 4) {
      t0 = AES_SBOX[t0];
      t1 = AES_SBOX[t1];
      t2 = AES_SBOX[t2];
      t3 = AES_SBOX[t3];
    }
    const back = (word - 8) * 4;
    words[word * 4] = words[back] ^ t0;
    words[word * 4 + 1] = words[back + 1] ^ t1;
    words[word * 4 + 2] = words[back + 2] ^ t2;
    words[word * 4 + 3] = words[back + 3] ^ t3;
  }
  schedule.set(words, 0);
  return schedule;
}

function aesAddRoundKey(state, schedule, round) {
  const offset = round * 16;
  for (let i = 0; i < 16; i += 1) state[i] ^= schedule[offset + i];
}

function aesInvShiftRows(state) {
  const copy = state.slice();
  for (let row = 1; row < 4; row += 1) {
    for (let col = 0; col < 4; col += 1) state[row + 4 * col] = copy[row + 4 * ((col - row + 4) % 4)];
  }
}

function aesInvSubBytes(state) {
  for (let i = 0; i < 16; i += 1) state[i] = AES_INV_SBOX[state[i]];
}

function aesInvMixColumns(state) {
  for (let col = 0; col < 4; col += 1) {
    const i = 4 * col;
    const a0 = state[i];
    const a1 = state[i + 1];
    const a2 = state[i + 2];
    const a3 = state[i + 3];
    state[i] = AES_MUL14[a0] ^ AES_MUL11[a1] ^ AES_MUL13[a2] ^ AES_MUL9[a3];
    state[i + 1] = AES_MUL9[a0] ^ AES_MUL14[a1] ^ AES_MUL11[a2] ^ AES_MUL13[a3];
    state[i + 2] = AES_MUL13[a0] ^ AES_MUL9[a1] ^ AES_MUL14[a2] ^ AES_MUL11[a3];
    state[i + 3] = AES_MUL11[a0] ^ AES_MUL13[a1] ^ AES_MUL9[a2] ^ AES_MUL14[a3];
  }
}

function aesDecryptBlock256(block, schedule) {
  const state = Uint8Array.from(block);
  aesAddRoundKey(state, schedule, 14);
  for (let round = 13; round >= 1; round -= 1) {
    aesInvShiftRows(state);
    aesInvSubBytes(state);
    aesAddRoundKey(state, schedule, round);
    aesInvMixColumns(state);
  }
  aesInvShiftRows(state);
  aesInvSubBytes(state);
  aesAddRoundKey(state, schedule, 0);
  return state;
}

export default class extends Extension {
  // Session state. `emptyImageHosts` remembers mirrors that answer with no
  // images, and `budget` caps how many api calls one operation may spend: the
  // plugin runs on the host thread, so an unbounded retry loop freezes the app
  // instead of failing.
  state() {
    if (!this._state) {
      this._state = { emptyImageHosts: new Set(), budget: 0, pages: new Map() };
    }
    return this._state;
  }

  // Reset the per-operation call budget. Every public entry point starts with a
  // fresh allowance so one slow listing cannot starve the next read.
  beginOperation() {
    const state = this.state();
    state.budget = JM_MAX_CALLS_PER_OPERATION;
    return state;
  }

  spendCall() {
    const state = this.state();
    if (state.budget <= 0) throw new Error('请求次数超过本次操作上限，已停止以避免软件卡死。请稍后重试。');
    state.budget -= 1;
  }

  async load() {
    await this.registerSetting({
      key: 'apiDomain', title: '接口域名（可选）', type: 'input', defaultValue: '',
      description: '留空自动获取可用域名；可填写手机 App 接口域名',
    });
    await this.registerSetting({
      key: 'imageShunt', title: '图片线路', type: 'input', defaultValue: '3',
      description: '可选 1、2、3、4；图片加载失败时可尝试其他线路',
    });
    this._context = null;
    this._connecting = null;
    this.state();
  }

  object(value) {
    return typeof value === 'string' ? JSON.parse(value.replace(/^\uFEFF/, '').trim()) : value;
  }

  domain(value) {
    const host = String(value || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (!/^[a-z0-9.-]+(?::\d+)?$/i.test(host) || host.includes('..')) return '';
    return host;
  }

  async domains(manual) {
    if (manual) {
      const host = this.domain(manual);
      if (!host) throw new Error('接口域名格式不正确，请仅填写域名或 HTTPS 地址');
      return [host];
    }
    // The three refresh hosts are mirrors of the same list, so asking them one
    // after another stacked three round trips before the first request could even
    // start (measured: 1.7 s cold start). They are asked together now, and the
    // result is cached for the session.
    const state = this.state();
    if (state.domains && Date.now() - state.domainsAt < JM_DOMAIN_TTL_MS) return state.domains;

    const key = this.md5('diosfjckwpqpdfjkvnqQjsik');
    const attempts = JM_REFRESH_URLS.map(async (url) => {
      const encrypted = await this.request(url, {
        headers: { 'User-Agent': JM_UA }, timeoutMs: 6000, retry: false,
      });
      const data = this.object(await this.aesEcbDecrypt(String(encrypted).replace(/^\uFEFF/, '').trim(), key));
      const servers = Array.isArray(data.Server) ? data.Server : [];
      const hosts = [...new Set(servers.map(value => this.domain(value)).filter(Boolean))];
      if (!hosts.length) throw new Error('接口域名列表为空');
      return hosts.slice(0, 4);
    });

    // first success wins, without waiting for the slow mirrors. Promise.all would
    // wait for the slowest source (measured 646ms against 141ms), which is exactly
    // the stall that shows up as a freeze before the list appears.
    try {
      const hosts = await firstSuccess(attempts);
      state.domains = hosts;
      state.domainsAt = Date.now();
      return hosts;
    } catch (error) {
      const cached = this.domain(await this.getSetting('__lastDomain'));
      if (cached) return [cached];
      throw new Error('无法获取接口域名，请检查本源的网络线路。');
    }
  }

  async apiOn(host, path) {
    // The api occasionally answers an empty body under load; one retry with a
    // fresh timestamp turns that into a normal read instead of a failed chapter.
    let lastError;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      this.spendCall();
      try {
        return await this.apiOnce(host, path);
      } catch (error) {
        lastError = error;
        if (attempt === 0) await this.sleep(400);
      }
    }
    throw lastError;
  }

  async apiOnce(host, path) {
    const ts = String(Math.floor(Date.now() / 1000));
    const token = await this.md5(ts + '18comicAPPContent');
    const outer = this.object(await this.request('https://' + host + path, {
      headers: { ...JM_HEADERS, token, tokenparam: ts + ',2.0.16' },
      timeoutMs: 15000, retry: false,
    }));
    if (!outer || (outer.code != null && Number(outer.code) !== 200)) {
      throw new Error('接口请求失败：' + String(outer && (outer.errorMsg || outer.msg || outer.message || outer.code) || '响应为空'));
    }
    if (outer.data && typeof outer.data === 'object') return outer.data;
    if (typeof outer.data !== 'string' || !outer.data) throw new Error('接口未返回有效数据');
    const key = await this.md5(ts + '185Hcomic3PAPP7R');
    const text = await this.aesEcbDecrypt(outer.data, key);
    const start = text.search(/[\[{]/);
    const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
    if (start < 0 || end < start) throw new Error('接口解密后数据格式不正确');
    return this.object(text.slice(start, end + 1));
  }

  async context(exclude) {
    const manual = String(await this.getSetting('apiDomain') || '').trim();
    const shunt = String(await this.getSetting('imageShunt') || '3').trim();
    if (!/^[1-4]$/.test(shunt)) throw new Error('图片线路请填写 1、2、3 或 4');
    const config = manual + '|' + shunt;
    if (!exclude && this._context && this._context.config === config &&
        Date.now() - this._context.time < 15 * 60 * 1000) return this._context;
    if (this._connecting) {
      const result = await this._connecting;
      if (!exclude && result.config === config) return result;
    }
    const connecting = (async () => {
      const hosts = await this.domains(manual);
      // probe the mirrors together rather than one after another: a dead host
      // used to add its whole timeout before the next one was even tried
      const probes = hosts
        .filter(value => value !== exclude)
        .map(async (host) => {
          const setting = await this.apiOn(host, '/setting?app_img_shunt=' + shunt + '&express=');
          const cdn = String(setting.img_host || '').replace(/\/+$/, '');
          if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[^?#]*)?$/i.test(cdn)) {
            throw new Error('接口没有返回有效的图片服务器');
          }
          return { host, cdn, config, time: Date.now() };
        });
      // first mirror that answers wins; waiting for all of them would add the
      // slowest host's latency to every cold start
      try {
        const winner = await firstSuccess(probes);
        this._context = winner;
        await this.setSetting('__lastDomain', winner.host);
        return winner;
      } catch (error) {
        this._context = null;
        throw new Error('当前接口域名不可用，请检查网络或更换接口域名。');
      }
    })();
    this._connecting = connecting;
    try { return await connecting; }
    finally { if (this._connecting === connecting) this._connecting = null; }
  }

  async api(path) {
    let ctx = await this.context();
    try { return { data: await this.apiOn(ctx.host, path), ctx }; }
    catch (error) {
      if (String(await this.getSetting('apiDomain') || '').trim()) throw error;
      this._context = null;
      ctx = await this.context(ctx.host);
      return { data: await this.apiOn(ctx.host, path), ctx };
    }
  }

  cover(cdn, id) { return cdn + '/media/albums/' + id + '_3x4.jpg'; }

  // ---------- md5 (QuickJS has no crypto) ----------
  // The api signs every request with md5(ts + secret) and encrypts responses with
  // aes-256-ecb keyed by md5(ts + secret); both need md5, so it is implemented here.

  md5(text) {
    return md5Hex(String(text));
  }

  // aes-256-ecb, no padding handling beyond stripping pkcs7; input is base64
  aesEcbDecrypt(base64, key) {
    const cipher = base64ToBytes(String(base64));
    if (!cipher.length || cipher.length % 16 !== 0) throw new Error('接口数据长度异常');
    const keyBytes = textToBytes(String(key)).subarray(0, 32);
    if (keyBytes.length !== 32) throw new Error('解密密钥长度异常');
    const schedule = aesExpandKey256(keyBytes);
    const out = new Uint8Array(cipher.length);
    for (let offset = 0; offset < cipher.length; offset += 16) {
      const block = aesDecryptBlock256(cipher.subarray(offset, offset + 16), schedule);
      out.set(block, offset);
    }
    const pad = out[out.length - 1];
    const end = pad >= 1 && pad <= 16 ? out.length - pad : out.length;
    return bytesToText(out.subarray(0, end));
  }

  items(data, ctx) {
    const list = Array.isArray(data.content) ? data.content : (Array.isArray(data.list) ? data.list : []);
    return list.filter(item => /^\d+$/.test(String(item.id || ''))).map(item => ({
      title: String(item.name || item.title || item.id),
      url: '/album/' + item.id,
      cover: /^https?:\/\//.test(String(item.image || '')) ? item.image : this.cover(ctx.cdn, item.id),
      update: String(item.author || ''),
    }));
  }

  // Browsing channels, mirroring the Aidoku v3 listings (res/source.json):
  // four sort orders over the whole catalogue, then the same orders narrowed to
  // the site's own category slugs (res/filters.json). The key carries both parts
  // as "order|category" so latest() can rebuild the filter request.
  async channels() {
    const orders = [
      // Only weekly and monthly rankings have their own list on this api. Every
      // daily token (`mv_d`, `mv_1`, `mv_day`, …) and `mv_t` fall back to the
      // latest feed, so those two tabs are named after what they really show
      // instead of pretending to be a ranking.
      { id: 'mv_w', title: '本週排行' },
      { id: 'mv_m', title: '本月排行' },
      { id: 'mr', title: '最近更新（本日）' },
      { id: 'tf', title: '最多愛心' },
      { id: 'mp', title: '最多圖片' },
      { id: 'mv', title: '總排名' },
    ];
    const channels = orders.map((order) => ({ key: order.id + '|', title: order.title }));
    for (const category of JM_CATEGORIES) {
      channels.push({ key: 'mr|' + category.id, title: '分類：' + category.title });
    }
    return channels;
  }

  async latest(page, channel) {
    this.beginOperation();
    const key = String(channel === undefined || channel === null ? '' : channel).trim();
    const [rawOrder, rawCategory] = key.split('|');
    const order = JM_ORDERS.includes(rawOrder) ? rawOrder : 'mr';
    const category = JM_CATEGORY_IDS.includes(rawCategory) ? rawCategory : '';
    const number = Math.max(1, Number(page) || 1);
    const path = '/categories/filter?o=' + order
      + (category ? '&c=' + encodeURIComponent(category) : '')
      + '&page=' + number;
    const { data, ctx } = await this.api(path);
    return this.items(data, ctx);
  }

  id(url, kind) {
    const value = String(url || '').trim();
    if (/^\d+$/.test(value)) return value;
    const match = value.match(new RegExp('/' + kind + '/(\\d+)(?:[/?#]|$)'));
    if (!match) throw new Error('无效的作品或章节地址');
    return match[1];
  }

  async search(keyword, page) {
    this.beginOperation();
    const query = String(keyword || '').trim();
    if (!query) return [];
    if (Number(page) <= 1 && (/^\d+$/.test(query) || /\/album\/\d+/.test(query))) {
      const id = this.id(query, 'album');
      const { data, ctx } = await this.api('/album?id=' + id);
      return data.name ? [{ title: data.name, url: '/album/' + id, cover: this.cover(ctx.cdn, id) }] : [];
    }
    const { data, ctx } = await this.api('/search?search_query=' + encodeURIComponent(query) + '&o=mr&page=' + Math.max(1, Number(page) || 1));
    return this.items(data, ctx);
  }

  async searchAuthor(author, page) { return this.search(author.name, page); }

  async detail(url) {
    this.beginOperation();
    const id = this.id(url, 'album');
    const { data, ctx } = await this.api('/album?id=' + id);
    if (!String(data.name || '').trim()) throw new Error('作品不存在或暂时无法访问');
    const series = Array.isArray(data.series) ? data.series : [];
    const chapters = series.map((chapter, index) => ({ ...chapter, index }))
      .filter(chapter => /^\d+$/.test(String(chapter.id || '')))
      .sort((a, b) => {
        const left = Number(a.sort) > 0 ? Number(a.sort) : Infinity;
        const right = Number(b.sort) > 0 ? Number(b.sort) : Infinity;
        return left === right ? a.index - b.index : left - right;
      }).map((chapter, index) => ({
        name: String(chapter.name || '').trim() || '第 ' + (index + 1) + ' 话',
        url: '/photo/' + chapter.id,
      }))
      // a work with thousands of entries would build a list the app then has to
      // lay out; the newest slice is what a reader opens anyway
      .slice(-JM_MAX_CHAPTERS);
    const names = Array.isArray(data.author) ? data.author : [data.author];
    return {
      title: String(data.name), cover: this.cover(ctx.cdn, id),
      desc: [String(data.description || ''), Array.isArray(data.tags) ? data.tags.join(' · ') : ''].filter(Boolean).join('\n\n'),
      authors: [...new Set(names.map(name => String(name || '').trim()).filter(Boolean))].map(name => ({ name })),
      episodes: [{ title: '章节', urls: chapters.length ? chapters : [{ name: '第 1 话', url: '/photo/' + id }] }],
    };
  }

  async watch(url) {
    this.beginOperation();
    const id = this.id(url, 'photo');
    // Some mirrors answer the chapter call with a valid envelope but an empty
    // image list (measured: cdnutc.club returned 0 while cdnutc.cc and
    // cdngwc.net returned 92 for the same chapter). A mirror that does that is
    // remembered for the session and skipped from then on — retrying the whole
    // rotation on every chapter was what made the app stall.
    const state = this.state();
    let lastEmpty = null;
    let ctx = await this.context();

    // start from a mirror that is not known to be image-less
    if (state.emptyImageHosts.has(ctx.host)) {
      try {
        const preferred = await this.context(ctx.host);
        if (preferred.host !== ctx.host) ctx = preferred;
      } catch (error) {
        // keep the current one; the loop below will still try
      }
    }

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const { data } = await this.api('/chapter?id=' + id);
      const epId = /^\d+$/.test(String(data.id || '')) ? String(data.id) : id;
      const images = Array.isArray(data.images) ? data.images : [];
      const urls = images
        .filter(name => typeof name === 'string' && /^[A-Za-z0-9._-]+\.(?:jpe?g|png|webp|gif)$/i.test(name))
        .map(name => ctx.cdn + '/media/photos/' + epId + '/' + encodeURIComponent(name) + '#fusion-jmcomic=' + epId);
      if (urls.length) return { urls, headers: JM_HEADERS };

      // remember this mirror gives no images and move to the next one
      lastEmpty = data;
      state.emptyImageHosts.add(ctx.host);
      const next = await this.context(ctx.host);
      if (next.host === ctx.host || state.emptyImageHosts.has(next.host)) break;
      ctx = next;
    }
    throw new Error(await this.emptyChapterReason(id, lastEmpty));
  }

  // An empty chapter is usually a paid or withdrawn work rather than a broken
  // read, so the album is asked why: Aidoku's v3 source does the same and reports
  // the paywall instead of a generic failure.
  async emptyChapterReason(epId, chapter) {
    try {
      const albumId = String((chapter && chapter.series_id) || '').trim();
      if (/^\d+$/.test(albumId) && albumId !== '0') {
        const album = (await this.api('/album?id=' + albumId)).data || {};
        const price = Number(album.price) || 0;
        if (price > 0 && !album.purchased) return '该章节需要购买后才能阅读（售价 ' + price + '）。';
      }
    } catch (error) {
      // fall through to the plain message
    }
    return '该章节没有可读取的图片，可能已下架或需要登录购买。';
  }

  // ---------- comments ----------
  // The site keeps one comment thread per work (not per chapter), served by
  //   /forum?mode=manhua&aid=<albumId>&page=<n>   -> { list, total }
  // Each item carries nickname/username, an html `content`, a readable `addtime`,
  // a `photo` avatar and `parent_CID` (0 for a top level post). Ten items a page.

  async comments(workUrl, chapterUrl, page, parentId) {
    this.beginOperation();
    const id = this.id(workUrl || chapterUrl, 'album');
    const number = Number(page === undefined || page === null ? 1 : page);
    if (!Number.isSafeInteger(number) || number < 1) throw new Error('无效的评论页码。');

    // The api has no reply endpoint of its own; replies come back inline with a
    // parent_CID, so a nested request simply yields nothing more.
    if (parentId) return { comments: [], total: 0, hasMore: false };

    const data = (await this.api('/forum?mode=manhua&aid=' + id + '&page=' + number)).data || {};
    const list = Array.isArray(data.list) ? data.list : [];
    const total = Number(data.total) || 0;
    const comments = [];
    for (const item of list) {
      if (!item) continue;
      const parent = String(item.parent_CID || '0');
      comments.push({
        id: String(item.CID || ''),
        username: String(item.nickname || item.username || '').trim() || '匿名读者',
        time: String(item.addtime || '').trim(),
        text: this.commentText(item.content),
        images: this.commentImages(item.content),
        // a reply is shown by the app as a nested post
        replyCount: 0,
        liked: Number(item.likes) || 0,
      });
      // keep the parent id visible on the text side for replies, since the model
      // has no field for it
      if (parent !== '0') {
        const last = comments[comments.length - 1];
        last.text = '回复 #' + parent + (last.text ? '\n' + last.text : '');
      }
    }

    // The site pages ten at a time; the count comes from the page size rather than
    // the number of rows returned, so a short last page still reports no more.
    const pageSize = JM_COMMENT_PAGE_SIZE;
    return {
      comments,
      total,
      hasMore: number * pageSize < total,
    };
  }

  // `content` is html with inline styles and sometimes <img>/<br>; keep the words
  // and drop everything else.
  commentText(html) {
    const source = String(html || '');
    if (!source) return '';
    return this.decodeEntities(
      source
        .replace(/<\s*br\s*\/?\s*>/gi, '\n')
        .replace(/<\/\s*(?:p|div|li)\s*>/gi, '\n')
        .replace(/<[^>]*>/g, '')
    )
      .replace(/[ \t\u00a0]+/g, ' ')
      .replace(/\s*\n\s*/g, '\n')
      .replace(/\n{2,}/g, '\n')
      .trim();
  }

  commentImages(html) {
    const found = [];
    for (const match of String(html || '').matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
      const url = match[1].trim();
      if (/^https?:\/\//i.test(url)) found.push(url);
    }
    return [...new Set(found)];
  }
}
