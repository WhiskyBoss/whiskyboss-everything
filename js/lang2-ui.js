/* WhiskyBoss Everything — lang2-ui.js
   WhiskyBoss Lang 2.0 使用者介面：REPL、套件管理、Regex 遊樂場。
   Sibling modules (KOS.lang2.*) are optional: every use is feature-checked
   and falls back to a local implementation or a zh-TW notice.
   Safe to load headlessly (no document): nothing registers, nothing throws. */
var KOS = globalThis.KOS || (globalThis.KOS = {});

(function () {
  'use strict';

  /* ================================================================ */
  /* Shared helpers                                                    */
  /* ================================================================ */

  function L2() { return KOS.lang2 || null; }
  function sub(name) {
    var l = L2();
    return (l && l[name]) ? l[name] : null;
  }
  function fn(obj, names) {
    if (!obj) return null;
    for (var i = 0; i < names.length; i++) {
      if (typeof obj[names[i]] === 'function') return obj[names[i]].bind(obj);
    }
    return null;
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function nowTime() {
    var d = new Date();
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  function fmtBytes(n) {
    if (n == null || !isFinite(n)) return '—';
    if (n < 1024) return n + ' B';
    var u = ['KB', 'MB', 'GB'], v = n / 1024, i = 0;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' ' + u[i];
  }
  function fmtNum(n) {
    if (n == null || !isFinite(n)) return '—';
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function slug(s) {
    return String(s || 'untitled').toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-+|-+$/g, '') || 'untitled';
  }
  function debounce(f, ms) {
    var t = null;
    return function () {
      var a = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { f.apply(self, a); }, ms || 160);
    };
  }
  function notify(title, body) {
    try { if (KOS.notify) KOS.notify(title, body); } catch (e) { /* ignore */ }
  }
  function sGet(key, fallback) {
    try {
      if (KOS.storage && KOS.storage.get) {
        var v = KOS.storage.get(key, fallback);
        return v === undefined ? fallback : v;
      }
    } catch (e) { /* ignore */ }
    return fallback;
  }
  function sSet(key, value) {
    try { if (KOS.storage && KOS.storage.set) KOS.storage.set(key, value); }
    catch (e) { /* ignore */ }
  }

  /* ---- VFS (all guarded) ---- */
  var HOME = '/home/user';
  function fsExists(path) {
    try { return !!(KOS.fs && KOS.fs.exists && KOS.fs.exists(path)); }
    catch (e) { return false; }
  }
  function fsRead(path) {
    if (!KOS.fs || !KOS.fs.read) throw new Error('虛擬檔案系統尚未載入');
    var v = KOS.fs.read(path);
    if (v && typeof v === 'object' && typeof v.content === 'string') return v.content;
    return v == null ? '' : String(v);
  }
  function fsWrite(path, content) {
    if (!KOS.fs || !KOS.fs.write) throw new Error('虛擬檔案系統尚未載入');
    var dir = path.slice(0, path.lastIndexOf('/')) || '/';
    fsMkdir(dir);
    return KOS.fs.write(path, content);
  }
  function fsMkdir(path) {
    try {
      if (KOS.fs && KOS.fs.mkdir && !fsExists(path)) KOS.fs.mkdir(path, true);
    } catch (e) { /* parents may already exist */ }
  }
  function fsRemove(path) {
    if (!KOS.fs) return false;
    var names = ['remove', 'delete', 'unlink', 'rm'];
    for (var i = 0; i < names.length; i++) {
      if (typeof KOS.fs[names[i]] === 'function') {
        try { KOS.fs[names[i]](path); return true; } catch (e) { return false; }
      }
    }
    return false;
  }
  function fsList(path) {
    try {
      if (!KOS.fs || !KOS.fs.list) return [];
      var v = KOS.fs.list(path);
      return Array.isArray(v) ? v : [];
    } catch (e) { return []; }
  }

  /* ---- DOM builders (only called when document exists) ---- */
  function el(tag, cls, text, parent) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    if (parent) parent.appendChild(n);
    return n;
  }
  function btn(label, parent, onClick, title, cls) {
    var b = el('button', 'l2-btn' + (cls ? ' ' + cls : ''), label, parent);
    b.type = 'button';
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function textArea(parent, cls, placeholder, rows) {
    var t = el('textarea', 'l2-code ' + (cls || ''), null, parent);
    t.spellcheck = false;
    if (placeholder) t.placeholder = placeholder;
    if (rows) t.rows = rows;
    return t;
  }
  function textInput(parent, cls, placeholder, value) {
    var i = el('input', 'l2-input ' + (cls || ''), null, parent);
    i.type = 'text';
    i.spellcheck = false;
    if (placeholder) i.placeholder = placeholder;
    if (value != null) i.value = value;
    return i;
  }
  function selectBox(parent, options, value) {
    var s = el('select', 'l2-select', null, parent);
    options.forEach(function (o) {
      var opt = el('option', null, o.label, s);
      opt.value = o.value;
      if (o.value === value) opt.selected = true;
    });
    return s;
  }
  function badge(parent, text, cls) {
    return el('span', 'l2-badge' + (cls ? ' ' + cls : ''), text, parent);
  }
  function emptyNote(parent, text) {
    return el('div', 'l2-empty', text, parent);
  }
  function copyText(text, what) {
    var done = function () { notify('已複製', (what || '內容') + '已複製到剪貼簿'); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(String(text)).then(done, function () {
          notify('複製失敗', '瀏覽器拒絕剪貼簿存取，請手動選取複製');
        });
        return;
      }
    } catch (e) { /* fall through */ }
    notify('無法複製', '此環境不支援剪貼簿 API，請手動選取複製');
  }
  /* Tab strip: defs = [{id,label}], returns {show(id), current()} */
  function makeTabs(parent, defs, onShow) {
    var bar = el('div', 'l2-tabs', null, parent);
    var panes = {}, buttons = {}, current = defs[0].id;
    var host = el('div', 'l2-tabhost', null, parent);
    defs.forEach(function (d) {
      var b = el('button', 'l2-tab', d.label, bar);
      b.type = 'button';
      b.addEventListener('click', function () { show(d.id); });
      buttons[d.id] = b;
      panes[d.id] = el('div', 'l2-pane', null, host);
    });
    function show(id) {
      current = id;
      defs.forEach(function (d) {
        buttons[d.id].classList.toggle('l2-on', d.id === id);
        panes[d.id].style.display = d.id === id ? '' : 'none';
      });
      if (onShow) onShow(id, panes[id]);
    }
    show(current);
    return {
      panes: panes,
      show: show,
      current: function () { return current; }
    };
  }
  function rootOf(win, extraCls) {
    var body = win.body;
    body.innerHTML = '';
    var root = el('div', 'l2-root' + (extraCls ? ' ' + extraCls : ''), null, body);
    return root;
  }
  function header(root, icon, title, subtitle) {
    var h = el('div', 'l2-head', null, root);
    el('div', 'l2-head-icon', icon, h);
    var box = el('div', 'l2-head-box', null, h);
    el('div', 'l2-head-title', title, box);
    if (subtitle) el('div', 'l2-head-sub', subtitle, box);
    var right = el('div', 'l2-head-right', null, h);
    return right;
  }
  function statusBar(root) {
    var bar = el('div', 'l2-status', null, root);
    var left = el('span', 'l2-status-left', '就緒', bar);
    var right = el('span', 'l2-status-right', '', bar);
    return {
      set: function (msg, rightMsg) {
        left.textContent = msg;
        if (rightMsg != null) right.textContent = rightMsg;
      }
    };
  }
  function moduleNote(parent, what) {
    var n = el('div', 'l2-note', null, parent);
    n.textContent = '⚠️ ' + what + '模組尚未載入，已改用內建備援實作；' +
      '待 lang2 模組載入後重新開啟本視窗即可使用完整版本。';
    return n;
  }

  /* ================================================================ */
  /* Local fallback: hashes, base64, Huffman                           */
  /* ================================================================ */

  function utf8Bytes(str) {
    var out = [], s = String(str);
    for (var i = 0; i < s.length; i++) {
      var c = s.codePointAt(i);
      if (c > 0xffff) i++;
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }
  function bytesToHex(bytes) {
    return bytes.map(function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  var SHA_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
  function sha256Hex(str) {
    var bytes = utf8Bytes(str);
    var bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    for (var i = 7; i >= 0; i--) bytes.push(Math.floor(bitLen / Math.pow(2, i * 8)) & 0xff);
    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
             0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var w = new Array(64);
    for (var chunk = 0; chunk < bytes.length; chunk += 64) {
      var t;
      for (t = 0; t < 16; t++) {
        var o = chunk + t * 4;
        w[t] = (bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3];
      }
      for (t = 16; t < 64; t++) {
        var s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
        var s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3],
          e = h[4], f = h[5], g = h[6], hh = h[7];
      for (t = 0; t < 64; t++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var temp1 = (hh + S1 + ch + SHA_K[t] + w[t]) | 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) | 0;
        hh = g; g = f; f = e; e = (d + temp1) | 0;
        d = c; c = b; b = a; a = (temp1 + temp2) | 0;
      }
      h = [(h[0] + a) | 0, (h[1] + b) | 0, (h[2] + c) | 0, (h[3] + d) | 0,
           (h[4] + e) | 0, (h[5] + f) | 0, (h[6] + g) | 0, (h[7] + hh) | 0];
    }
    return h.map(function (x) {
      return ('00000000' + (x >>> 0).toString(16)).slice(-8);
    }).join('');
  }
  var MD5_S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
               5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
               4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
               6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
  var MD5_K = [];
  for (var mk = 0; mk < 64; mk++) {
    MD5_K.push(Math.floor(Math.abs(Math.sin(mk + 1)) * 4294967296));
  }
  function md5Hex(str) {
    var bytes = utf8Bytes(str);
    var bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    for (var i = 0; i < 8; i++) bytes.push(Math.floor(bitLen / Math.pow(2, i * 8)) & 0xff);
    var a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    for (var chunk = 0; chunk < bytes.length; chunk += 64) {
      var m = [];
      for (var t = 0; t < 16; t++) {
        var o = chunk + t * 4;
        m.push(bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24));
      }
      var A = a0, B = b0, C = c0, D = d0;
      for (var j = 0; j < 64; j++) {
        var F, g;
        if (j < 16) { F = (B & C) | (~B & D); g = j; }
        else if (j < 32) { F = (D & B) | (~D & C); g = (5 * j + 1) % 16; }
        else if (j < 48) { F = B ^ C ^ D; g = (3 * j + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * j) % 16; }
        F = (F + A + MD5_K[j] + m[g]) | 0;
        A = D; D = C; C = B;
        B = (B + ((F << MD5_S[j]) | (F >>> (32 - MD5_S[j])))) | 0;
      }
      a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
    }
    var out = [];
    [a0, b0, c0, d0].forEach(function (x) {
      for (var i2 = 0; i2 < 4; i2++) out.push((x >>> (i2 * 8)) & 0xff);
    });
    return bytesToHex(out);
  }
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function b64Encode(str) {
    var bytes = utf8Bytes(str), out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
      out += B64[a >> 2];
      out += B64[((a & 3) << 4) | ((b || 0) >> 4)];
      out += b === undefined ? '=' : B64[((b & 15) << 2) | ((c || 0) >> 6)];
      out += c === undefined ? '=' : B64[c & 63];
    }
    return out;
  }
  function b64Decode(str) {
    var clean = String(str).replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) {
      throw new Error('不是有效的 Base64 字串');
    }
    var bytes = [], buf = 0, bits = 0;
    for (var i = 0; i < clean.length; i++) {
      if (clean[i] === '=') break;
      buf = (buf << 6) | B64.indexOf(clean[i]);
      bits += 6;
      if (bits >= 8) { bits -= 8; bytes.push((buf >> bits) & 0xff); }
    }
    /* UTF-8 decode */
    var out = '', j = 0;
    while (j < bytes.length) {
      var b = bytes[j];
      if (b < 0x80) { out += String.fromCharCode(b); j += 1; }
      else if ((b & 0xe0) === 0xc0) {
        out += String.fromCharCode(((b & 31) << 6) | (bytes[j + 1] & 63)); j += 2;
      } else if ((b & 0xf0) === 0xe0) {
        out += String.fromCharCode(((b & 15) << 12) | ((bytes[j + 1] & 63) << 6) |
          (bytes[j + 2] & 63)); j += 3;
      } else {
        var cp = ((b & 7) << 18) | ((bytes[j + 1] & 63) << 12) |
          ((bytes[j + 2] & 63) << 6) | (bytes[j + 3] & 63);
        out += String.fromCodePoint(cp); j += 4;
      }
    }
    return out;
  }
  function huffmanStats(str) {
    var freq = {}, chars = Array.from(String(str)), i;
    chars.forEach(function (ch) { freq[ch] = (freq[ch] || 0) + 1; });
    var symbols = Object.keys(freq);
    if (!symbols.length) return null;
    var nodes = symbols.map(function (ch) {
      return { ch: ch, w: freq[ch], left: null, right: null };
    });
    if (nodes.length === 1) {
      return {
        total: chars.length, distinct: 1, entropy: 0,
        rows: [{ ch: symbols[0], count: freq[symbols[0]], code: '0' }],
        bits: chars.length, avgBits: 1, ratio: 0
      };
    }
    var pool = nodes.slice();
    while (pool.length > 1) {
      pool.sort(function (a, b) { return a.w - b.w; });
      var l = pool.shift(), r = pool.shift();
      pool.push({ ch: null, w: l.w + r.w, left: l, right: r });
    }
    var codes = {};
    (function walk(node, prefix) {
      if (node.ch !== null) { codes[node.ch] = prefix || '0'; return; }
      walk(node.left, prefix + '0');
      walk(node.right, prefix + '1');
    })(pool[0], '');
    var bits = 0, entropy = 0;
    var rows = symbols.map(function (ch) {
      var p = freq[ch] / chars.length;
      entropy -= p * Math.log2(p);
      bits += freq[ch] * codes[ch].length;
      return { ch: ch, count: freq[ch], code: codes[ch], p: p };
    }).sort(function (a, b) { return b.count - a.count; });
    var rawBits = utf8Bytes(str).length * 8;
    return {
      total: chars.length, distinct: symbols.length, entropy: entropy,
      rows: rows, bits: bits, avgBits: bits / chars.length,
      ratio: rawBits ? bits / rawBits : 0, rawBits: rawBits
    };
  }
  /* Crypto adapter: prefer sibling, fall back locally. May return Promise. */
  function cryptoCall(names, arg, localFn) {
    var c = sub('crypto');
    var f = fn(c, names);
    if (f) {
      try {
        var v = f(arg);
        if (v && typeof v.then === 'function') return v;
        if (typeof v === 'string') return Promise.resolve(v);
        if (v && typeof v.hex === 'string') return Promise.resolve(v.hex);
        if (v && typeof v.digest === 'string') return Promise.resolve(v.digest);
      } catch (e) { /* fall back */ }
    }
    return Promise.resolve(localFn(arg));
  }

  /* ================================================================ */
  /* Local fallback: data-format parsers (JSON / CSV / XML / YAML)     */
  /* ================================================================ */

  function posOf(text, index) {
    var upto = String(text).slice(0, index);
    var lines = upto.split('\n');
    return { line: lines.length, col: lines[lines.length - 1].length + 1, index: index };
  }
  function parseError(msg, text, index) {
    var p = posOf(text, index || 0);
    var err = new Error(msg + '（第 ' + p.line + ' 行，第 ' + p.col + ' 欄）');
    err.line = p.line; err.col = p.col; err.index = p.index;
    return err;
  }
  function parseJSONLocal(text) {
    try { return JSON.parse(text); }
    catch (e) {
      var m = /position (\d+)/.exec(e.message || '');
      throw parseError('JSON 語法錯誤：' + e.message, text, m ? +m[1] : 0);
    }
  }
  function parseCSVLocal(text) {
    var rows = [], row = [], field = '', inQ = false, i = 0, s = String(text);
    var lineStart = 0;
    while (i < s.length) {
      var ch = s[i];
      if (inQ) {
        if (ch === '"') {
          if (s[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQ = false; i++; continue;
        }
        field += ch; i++; continue;
      }
      if (ch === '"') { inQ = true; i++; continue; }
      if (ch === ',') { row.push(field); field = ''; i++; continue; }
      if (ch === '\r') { i++; continue; }
      if (ch === '\n') {
        row.push(field); field = '';
        rows.push(row); row = []; i++; lineStart = i; continue;
      }
      field += ch; i++;
    }
    if (inQ) throw parseError('CSV 引號未閉合', s, lineStart);
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    rows = rows.filter(function (r) {
      return !(r.length === 1 && r[0].trim() === '');
    });
    if (!rows.length) return [];
    var head = rows[0];
    return rows.slice(1).map(function (r) {
      var obj = {};
      head.forEach(function (h, idx) { obj[h] = coerceScalar(r[idx]); });
      return obj;
    });
  }
  function coerceScalar(v) {
    if (v === undefined) return null;
    var t = String(v).trim();
    if (t === '') return '';
    if (t === 'true') return true;
    if (t === 'false') return false;
    if (t === 'null' || t === '~') return null;
    if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(t)) return Number(t);
    return v;
  }
  function parseXMLLocal(text) {
    var s = String(text), i = 0, stack = [], root = null;
    function addText(txt) {
      if (!stack.length) return;
      var top = stack[stack.length - 1];
      top._text = (top._text || '') + txt;
    }
    while (i < s.length) {
      var lt = s.indexOf('<', i);
      if (lt === -1) { addText(s.slice(i)); break; }
      if (lt > i) addText(s.slice(i, lt));
      if (s.startsWith('<!--', lt)) {
        var ce = s.indexOf('-->', lt);
        if (ce === -1) throw parseError('XML 註解未閉合', s, lt);
        i = ce + 3; continue;
      }
      if (s.startsWith('<?', lt) || s.startsWith('<!', lt)) {
        var de = s.indexOf('>', lt);
        if (de === -1) throw parseError('XML 宣告未閉合', s, lt);
        i = de + 1; continue;
      }
      var gt = s.indexOf('>', lt);
      if (gt === -1) throw parseError('XML 標籤未閉合', s, lt);
      var inner = s.slice(lt + 1, gt).trim();
      if (inner[0] === '/') {
        var closeName = inner.slice(1).trim();
        if (!stack.length || stack[stack.length - 1]._tag !== closeName) {
          throw parseError('XML 結束標籤 </' + closeName + '> 與開啟標籤不符', s, lt);
        }
        var done = stack.pop();
        var value = xmlNodeValue(done);
        if (stack.length) {
          var parent = stack[stack.length - 1];
          if (parent[done._tag] === undefined) parent[done._tag] = value;
          else if (Array.isArray(parent[done._tag])) parent[done._tag].push(value);
          else parent[done._tag] = [parent[done._tag], value];
        } else {
          root = {};
          root[done._tag] = value;
        }
      } else {
        var selfClose = inner.endsWith('/');
        if (selfClose) inner = inner.slice(0, -1).trim();
        var sp = inner.search(/\s/);
        var tag = sp === -1 ? inner : inner.slice(0, sp);
        if (!/^[A-Za-z_][\w.-]*$/.test(tag)) {
          throw parseError('XML 標籤名稱不合法：' + tag, s, lt);
        }
        var node = { _tag: tag };
        var attrSrc = sp === -1 ? '' : inner.slice(sp);
        var attrRe = /([\w.-]+)\s*=\s*"([^"]*)"|([\w.-]+)\s*=\s*'([^']*)'/g, am;
        while ((am = attrRe.exec(attrSrc)) !== null) {
          node['@' + (am[1] || am[3])] = am[2] !== undefined ? am[2] : am[4];
        }
        if (selfClose) {
          var v2 = xmlNodeValue(node);
          if (stack.length) {
            var p2 = stack[stack.length - 1];
            if (p2[tag] === undefined) p2[tag] = v2;
            else if (Array.isArray(p2[tag])) p2[tag].push(v2);
            else p2[tag] = [p2[tag], v2];
          } else { root = {}; root[tag] = v2; }
        } else stack.push(node);
      }
      i = gt + 1;
    }
    if (stack.length) {
      throw parseError('XML 標籤 <' + stack[stack.length - 1]._tag + '> 未閉合', s, s.length);
    }
    if (!root) throw parseError('XML 沒有根元素', s, 0);
    return root;
  }
  function xmlNodeValue(node) {
    var keys = Object.keys(node).filter(function (k) { return k !== '_tag' && k !== '_text'; });
    var text = (node._text || '').trim();
    if (!keys.length) return coerceScalar(text);
    var out = {};
    keys.forEach(function (k) { out[k] = node[k]; });
    if (text) out['#text'] = coerceScalar(text);
    return out;
  }
  function parseYAMLLocal(text) {
    var rawLines = String(text).split('\n');
    var lines = [];
    rawLines.forEach(function (raw, idx) {
      var noComment = raw.replace(/\s+#.*$/, '');
      if (!noComment.trim() || noComment.trim() === '---') return;
      var indent = noComment.match(/^\s*/)[0].length;
      if (/\t/.test(noComment.slice(0, indent))) {
        throw parseError('YAML 縮排不可使用 Tab', text,
          rawLines.slice(0, idx).join('\n').length);
      }
      lines.push({ indent: indent, text: noComment.trim(), line: idx + 1 });
    });
    if (!lines.length) return null;
    var pos = 0;
    function parseBlock(indent) {
      if (pos >= lines.length) return null;
      if (lines[pos].text.indexOf('- ') === 0 || lines[pos].text === '-') {
        var arr = [];
        while (pos < lines.length && lines[pos].indent === indent &&
               (lines[pos].text.indexOf('- ') === 0 || lines[pos].text === '-')) {
          var rest = lines[pos].text.slice(1).trim();
          var curLine = lines[pos].line;
          pos++;
          if (!rest) {
            arr.push(pos < lines.length && lines[pos].indent > indent
              ? parseBlock(lines[pos].indent) : null);
          } else if (/^[^:\s][^:]*:(\s|$)/.test(rest)) {
            /* inline first key of a mapping item */
            var obj = {};
            var kv = splitYAMLKey(rest, curLine);
            obj[kv[0]] = kv[1] === '' && pos < lines.length && lines[pos].indent > indent
              ? parseBlock(lines[pos].indent) : yamlScalar(kv[1]);
            while (pos < lines.length && lines[pos].indent === indent + 2 &&
                   lines[pos].text.indexOf('- ') !== 0) {
              var kv2 = splitYAMLKey(lines[pos].text, lines[pos].line);
              pos++;
              obj[kv2[0]] = kv2[1] === '' && pos < lines.length && lines[pos].indent > indent + 2
                ? parseBlock(lines[pos].indent) : yamlScalar(kv2[1]);
            }
            arr.push(obj);
          } else arr.push(yamlScalar(rest));
        }
        return arr;
      }
      var map = {};
      while (pos < lines.length && lines[pos].indent === indent) {
        var kv3 = splitYAMLKey(lines[pos].text, lines[pos].line);
        pos++;
        if (kv3[1] === '') {
          map[kv3[0]] = pos < lines.length && lines[pos].indent > indent
            ? parseBlock(lines[pos].indent) : null;
        } else map[kv3[0]] = yamlScalar(kv3[1]);
      }
      return map;
    }
    function splitYAMLKey(t, lineNo) {
      var m = /^([^:]+):\s*(.*)$/.exec(t);
      if (!m) {
        var e = new Error('YAML 第 ' + lineNo + ' 行缺少冒號：' + t);
        e.line = lineNo; e.col = 1;
        throw e;
      }
      return [m[1].trim().replace(/^["']|["']$/g, ''), m[2].trim()];
    }
    function yamlScalar(v) {
      if (v === undefined || v === '') return null;
      if ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'"))) {
        return v.slice(1, -1);
      }
      if (v[0] === '[' && v.endsWith(']')) {
        var inner = v.slice(1, -1).trim();
        return inner ? inner.split(',').map(function (x) { return yamlScalar(x.trim()); }) : [];
      }
      if (v[0] === '{' && v.endsWith('}')) {
        var o = {}, inner2 = v.slice(1, -1).trim();
        if (inner2) inner2.split(',').forEach(function (pair) {
          var kv = splitYAMLKey(pair.trim(), 0);
          o[kv[0]] = yamlScalar(kv[1]);
        });
        return o;
      }
      return coerceScalar(v);
    }
    return parseBlock(lines[0].indent);
  }
  function toCSVLocal(data) {
    var rows = Array.isArray(data) ? data : [data];
    if (!rows.length) return '';
    if (rows.every(function (r) { return r === null || typeof r !== 'object'; })) {
      return 'value\n' + rows.map(csvCell).join('\n');
    }
    var heads = [];
    rows.forEach(function (r) {
      if (r && typeof r === 'object') {
        Object.keys(r).forEach(function (k) {
          if (heads.indexOf(k) === -1) heads.push(k);
        });
      }
    });
    var lines = [heads.map(csvCell).join(',')];
    rows.forEach(function (r) {
      lines.push(heads.map(function (h) {
        var v = r ? r[h] : '';
        return csvCell(v && typeof v === 'object' ? JSON.stringify(v) : v);
      }).join(','));
    });
    return lines.join('\n');
  }
  function csvCell(v) {
    var s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toXMLLocal(data) {
    function escX(s) {
      return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function render(tag, value, depth) {
      var pad = '  '.repeat(depth);
      if (Array.isArray(value)) {
        return value.map(function (v) { return render(tag, v, depth); }).join('\n');
      }
      if (value === null || typeof value !== 'object') {
        return pad + '<' + tag + '>' + escX(value == null ? '' : value) + '</' + tag + '>';
      }
      var attrs = '', children = [], text = '';
      Object.keys(value).forEach(function (k) {
        if (k[0] === '@') attrs += ' ' + k.slice(1) + '="' + escX(value[k]) + '"';
        else if (k === '#text') text = escX(value[k]);
        else children.push(render(k.replace(/[^\w.-]/g, '_'), value[k], depth + 1));
      });
      if (!children.length) {
        return pad + '<' + tag + attrs + '>' + text + '</' + tag + '>';
      }
      return pad + '<' + tag + attrs + '>\n' + children.join('\n') +
        (text ? '\n' + pad + '  ' + text : '') + '\n' + pad + '</' + tag + '>';
    }
    var keys = data && typeof data === 'object' && !Array.isArray(data)
      ? Object.keys(data) : [];
    if (keys.length === 1) return render(keys[0], data[keys[0]], 0);
    return render('root', data, 0);
  }
  function toYAMLLocal(data, depth) {
    depth = depth || 0;
    var pad = '  '.repeat(depth);
    function scalar(v) {
      if (v === null || v === undefined) return 'null';
      if (typeof v === 'string') {
        return /[:#\[\]{}'",]|^\s|\s$|^$/.test(v) ? JSON.stringify(v) : v;
      }
      return String(v);
    }
    if (Array.isArray(data)) {
      if (!data.length) return pad + '[]';
      return data.map(function (item) {
        if (item && typeof item === 'object') {
          var body = toYAMLLocal(item, depth + 1);
          return pad + '- ' + body.slice(pad.length + 2);
        }
        return pad + '- ' + scalar(item);
      }).join('\n');
    }
    if (data && typeof data === 'object') {
      var keys = Object.keys(data);
      if (!keys.length) return pad + '{}';
      return keys.map(function (k) {
        var v = data[k];
        if (v && typeof v === 'object') {
          return pad + k + ':\n' + toYAMLLocal(v, depth + 1);
        }
        return pad + k + ': ' + scalar(v);
      }).join('\n');
    }
    return pad + scalar(data);
  }
  var PARSERS_LOCAL = {
    json: { parse: parseJSONLocal, stringify: function (d) { return JSON.stringify(d, null, 2); } },
    csv: { parse: parseCSVLocal, stringify: toCSVLocal },
    xml: { parse: parseXMLLocal, stringify: toXMLLocal },
    yaml: { parse: parseYAMLLocal, stringify: function (d) { return toYAMLLocal(d, 0); } }
  };
  function parserParse(format, text) {
    var p = sub('parsers');
    var f = fn(p, ['parse' + format.toUpperCase(), 'parse_' + format]);
    if (!f && p && typeof p.parse === 'function') {
      f = function (t) { return p.parse(format, t); };
    }
    if (f) {
      var v = f(text);
      if (v && typeof v === 'object' && 'ok' in v) {
        if (!v.ok) throw new Error(v.error && v.error.message ? v.error.message : '解析失敗');
        return v.value !== undefined ? v.value : v.data;
      }
      return v;
    }
    return PARSERS_LOCAL[format].parse(text);
  }
  function parserStringify(format, data) {
    var p = sub('parsers');
    var f = fn(p, ['stringify' + format.toUpperCase(), 'to' + format.toUpperCase(),
                   'format' + format.toUpperCase()]);
    if (!f && p && typeof p.stringify === 'function') {
      f = function (d) { return p.stringify(format, d); };
    }
    if (f) {
      var v = f(data);
      if (typeof v === 'string') return v;
    }
    return PARSERS_LOCAL[format].stringify(data);
  }

  /* ================================================================ */
  /* Local fallback: formatter / linter / transpiler                   */
  /* ================================================================ */

  function formatCodeLocal(src) {
    var lines = String(src).replace(/\t/g, '  ').split('\n');
    var out = [], depth = 0;
    lines.forEach(function (raw) {
      var line = raw.trim();
      if (!line) {
        if (out.length && out[out.length - 1] !== '') out.push('');
        return;
      }
      var dedent = /^[}\])]/.test(line) ? 1 : 0;
      var level = Math.max(0, depth - dedent);
      var pretty = line
        .replace(/\s*([=+\-*/%<>!&|]+)\s*/g, function (m, op, off, whole) {
          /* keep strings roughly intact: skip if inside quotes (heuristic) */
          var before = whole.slice(0, off);
          var quotes = (before.match(/"/g) || []).length;
          return quotes % 2 ? m : ' ' + op + ' ';
        })
        .replace(/\s*,\s*/g, ', ')
        .replace(/\(\s+/g, '(').replace(/\s+\)/g, ')')
        .replace(/\s+\{/g, ' {')
        .replace(/\)\{/g, ') {')
        .replace(/^(if|for|while|fn|class|return|else)\(/, '$1 (');
      out.push('  '.repeat(level) + pretty);
      var opens = (line.match(/[{[(]/g) || []).length;
      var closes = (line.match(/[}\])]/g) || []).length;
      depth = Math.max(0, depth + opens - closes);
    });
    while (out.length && out[out.length - 1] === '') out.pop();
    return out.join('\n') + '\n';
  }
  function lintCodeLocal(src) {
    var issues = [], lines = String(src).split('\n');
    var declared = {}, used = {};
    lines.forEach(function (line, idx) {
      var n = idx + 1, t = line.trim();
      function add(sev, rule, msg) {
        issues.push({ line: n, col: 1, severity: sev, rule: rule, message: msg });
      }
      if (/[ \t]+$/.test(line)) add('warn', 'trailing-space', '行尾有多餘空白');
      if (line.indexOf('\t') !== -1) add('warn', 'tab', '使用 Tab 縮排，建議改為 2 空格');
      if (line.length > 100) add('warn', 'long-line', '行長 ' + line.length + ' 字元，超過 100');
      if (/TODO|FIXME/.test(line)) add('info', 'todo', '留有 TODO / FIXME 標記');
      if (/[^=!<>]==[^=]/.test(line)) add('warn', 'eqeq', '建議使用 === 嚴格比較');
      if (/\bvar\s+/.test(line)) add('warn', 'var', '建議以 let / const 取代 var');
      if (t && !/[;{}:,]$/.test(t) && !/^(if|for|while|fn|class|else|try|catch)\b/.test(t) &&
          !/^\/\//.test(t) && !/^[}\])]/.test(t) && !/=>\s*$/.test(t)) {
        add('info', 'semicolon', '此行可能缺少分號結尾');
      }
      var dm = /\b(?:let|const|var)\s+([A-Za-z_$][\w$]*)/.exec(line);
      if (dm) declared[dm[1]] = n;
      var fm = /\bfn\s+([A-Za-z_$][\w$]*)/.exec(line);
      if (fm) declared[fm[1]] = n;
      (line.match(/[A-Za-z_$][\w$]*/g) || []).forEach(function (w) {
        used[w] = (used[w] || 0) + 1;
      });
    });
    Object.keys(declared).forEach(function (name) {
      if ((used[name] || 0) <= 1 && name[0] !== '_') {
        issues.push({
          line: declared[name], col: 1, severity: 'warn', rule: 'unused',
          message: '「' + name + '」宣告後未被使用'
        });
      }
    });
    var balance = { '{': 0, '(': 0, '[': 0 };
    var pairs = { '}': '{', ')': '(', ']': '[' };
    String(src).split('').forEach(function (ch) {
      if (balance[ch] !== undefined) balance[ch]++;
      else if (pairs[ch]) balance[pairs[ch]]--;
    });
    Object.keys(balance).forEach(function (k) {
      if (balance[k] !== 0) {
        issues.push({
          line: lines.length, col: 1, severity: 'error', rule: 'balance',
          message: '括號 ' + k + ' 數量不平衡（差 ' + balance[k] + '）'
        });
      }
    });
    return issues.sort(function (a, b) { return a.line - b.line; });
  }
  function transpileLocal(src) {
    /* 示意轉譯：逐行對應常見 WhiskyBoss 語法到 JavaScript，非完整編譯器。 */
    return String(src).split('\n').map(function (line) {
      var out = line;
      out = out.replace(/^(\s*)fn\s+([A-Za-z_$][\w$]*)\s*\(/, '$1function $2(');
      out = out.replace(/\bprint\s*\(/g, 'console.log(');
      out = out.replace(/\bwrite\s*\(/g, 'process.stdout.write(');
      out = out.replace(/\blen\s*\(\s*([^()]+)\)/g, '($1).length');
      out = out.replace(/\bpush\s*\(\s*([^,()]+)\s*,\s*(.+)\)\s*;/g, '$1.push($2);');
      out = out.replace(/\bstr\s*\(/g, 'String(');
      out = out.replace(/\bint\s*\(/g, 'Math.trunc(');
      out = out.replace(/\btype\s*\(/g, 'typeof (');
      out = out.replace(/"([^"\n]*\$\{[^"\n]*)"/g, '`$1`');
      out = out.replace(/\bfor\s*\(\s*let\s+(\w+)\s+of\s+/g, 'for (const $1 of ');
      out = out.replace(/\bnil\b/g, 'null');
      return out;
    }).join('\n');
  }
  function toolsCall(names, arg, localFn) {
    var t = sub('tools');
    var f = fn(t, names);
    if (f) {
      try {
        var v = f(arg);
        if (v != null) return v;
      } catch (e) { /* fall back */ }
    }
    return localFn(arg);
  }
  function normalizeLint(v) {
    var list = Array.isArray(v) ? v : (v && (v.issues || v.warnings || v.results)) || [];
    return list.map(function (it) {
      if (typeof it === 'string') {
        return { line: 0, col: 0, severity: 'warn', rule: 'lint', message: it };
      }
      return {
        line: it.line || it.lineNumber || 0,
        col: it.col || it.column || 0,
        severity: it.severity || it.level || 'warn',
        rule: it.rule || it.code || 'lint',
        message: it.message || it.msg || String(it)
      };
    });
  }

  /* ================================================================ */
  /* Semver (local; sibling packages module may override satisfies)    */
  /* ================================================================ */

  function parseSemver(v) {
    var m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/
      .exec(String(v || '').trim());
    if (!m) return null;
    return {
      major: +m[1], minor: +m[2], patch: +m[3],
      pre: m[4] ? m[4].split('.') : []
    };
  }
  function cmpSemver(a, b) {
    var pa = typeof a === 'string' ? parseSemver(a) : a;
    var pb = typeof b === 'string' ? parseSemver(b) : b;
    if (!pa || !pb) return 0;
    if (pa.major !== pb.major) return pa.major - pb.major;
    if (pa.minor !== pb.minor) return pa.minor - pb.minor;
    if (pa.patch !== pb.patch) return pa.patch - pb.patch;
    if (!pa.pre.length && !pb.pre.length) return 0;
    if (!pa.pre.length) return 1;
    if (!pb.pre.length) return -1;
    for (var i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
      if (pa.pre[i] === undefined) return -1;
      if (pb.pre[i] === undefined) return 1;
      var na = /^\d+$/.test(pa.pre[i]), nb = /^\d+$/.test(pb.pre[i]);
      if (na && nb && +pa.pre[i] !== +pb.pre[i]) return +pa.pre[i] - +pb.pre[i];
      if (na !== nb) return na ? -1 : 1;
      if (pa.pre[i] !== pb.pre[i]) return pa.pre[i] < pb.pre[i] ? -1 : 1;
    }
    return 0;
  }
  function satisfiesLocal(version, range) {
    var v = parseSemver(version);
    if (!v) return false;
    var r = String(range || '*').trim();
    if (!r || r === '*' || r.toLowerCase() === 'x' || r === 'latest') return true;
    return r.split('||').some(function (part) {
      part = part.trim();
      var hy = /^(\S+)\s+-\s+(\S+)$/.exec(part);
      if (hy) {
        return cmpSemver(v, parseSemver(hy[1])) >= 0 &&
               cmpSemver(v, parseSemver(hy[2])) <= 0;
      }
      return part.split(/\s+/).every(function (term) {
        return satisfiesTerm(v, term);
      });
    });
  }
  function satisfiesTerm(v, term) {
    if (!term || term === '*' || /^[xX]$/.test(term)) return true;
    var m = /^(\^|~|>=|<=|>|<|=)?v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?$/
      .exec(term);
    if (!m) return false;
    var op = m[1] || '=';
    var wild = function (x) { return x === undefined || /^[xX*]$/.test(x); };
    if (wild(m[2])) return true;
    var base = {
      major: +m[2],
      minor: wild(m[3]) ? 0 : +m[3],
      patch: wild(m[4]) ? 0 : +m[4],
      pre: m[5] ? m[5].split('.') : []
    };
    if (op === '^') {
      var upper = base.major > 0
        ? { major: base.major + 1, minor: 0, patch: 0, pre: [] }
        : base.minor > 0
          ? { major: 0, minor: base.minor + 1, patch: 0, pre: [] }
          : { major: 0, minor: 0, patch: base.patch + 1, pre: [] };
      return cmpSemver(v, base) >= 0 && cmpSemver(v, upper) < 0;
    }
    if (op === '~') {
      var up2 = wild(m[3])
        ? { major: base.major + 1, minor: 0, patch: 0, pre: [] }
        : { major: base.major, minor: base.minor + 1, patch: 0, pre: [] };
      return cmpSemver(v, base) >= 0 && cmpSemver(v, up2) < 0;
    }
    if (op === '=' && (wild(m[3]) || wild(m[4]))) {
      if (v.major !== base.major) return false;
      return wild(m[3]) || v.minor === base.minor;
    }
    var c = cmpSemver(v, base);
    if (op === '=') return c === 0;
    if (op === '>') return c > 0;
    if (op === '>=') return c >= 0;
    if (op === '<') return c < 0;
    if (op === '<=') return c <= 0;
    return false;
  }
  function satisfies(version, range) {
    var p = sub('packages');
    var f = fn(p, ['satisfies', 'semverSatisfies']) ||
      (p && p.semver && fn(p.semver, ['satisfies']));
    if (f) {
      try { return !!f(version, range); } catch (e) { /* fall back */ }
    }
    return satisfiesLocal(version, range);
  }
  function bumpSemver(version, kind) {
    var v = parseSemver(version);
    if (!v) return null;
    if (kind === 'major') return (v.major + 1) + '.0.0';
    if (kind === 'minor') return v.major + '.' + (v.minor + 1) + '.0';
    if (kind === 'patch') return v.major + '.' + v.minor + '.' + (v.patch + 1);
    if (kind === 'prerelease') {
      return v.major + '.' + v.minor + '.' + v.patch + '-beta.1';
    }
    return null;
  }

  /* ================================================================ */
  /* Local fallback: mini Lisp evaluator                               */
  /* ================================================================ */

  function lispTokenize(src) {
    var out = [], i = 0, s = String(src);
    while (i < s.length) {
      var ch = s[i];
      if (/\s|,/.test(ch)) { i++; continue; }
      if (ch === ';') { while (i < s.length && s[i] !== '\n') i++; continue; }
      if (ch === '(' || ch === ')' || ch === "'" || ch === '`') {
        out.push(ch); i++; continue;
      }
      if (ch === '"') {
        var j = i + 1, str = '';
        while (j < s.length && s[j] !== '"') {
          if (s[j] === '\\' && j + 1 < s.length) { str += s[j + 1]; j += 2; }
          else { str += s[j]; j++; }
        }
        if (j >= s.length) throw new Error('字串未閉合');
        out.push({ str: str }); i = j + 1; continue;
      }
      var k = i;
      while (k < s.length && !/[\s(),;'"]/.test(s[k])) k++;
      out.push(s.slice(i, k)); i = k;
    }
    return out;
  }
  function lispParse(tokens) {
    var pos = 0;
    function parseOne() {
      if (pos >= tokens.length) throw new Error('括號不平衡：缺少 )');
      var t = tokens[pos++];
      if (t === '(') {
        var list = [];
        while (pos < tokens.length && tokens[pos] !== ')') list.push(parseOne());
        if (pos >= tokens.length) throw new Error('括號不平衡：缺少 )');
        pos++;
        return list;
      }
      if (t === ')') throw new Error('多餘的 )');
      if (t === "'" || t === '`') return ['quote', parseOne()];
      if (t && typeof t === 'object') return t;
      if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
      if (t === '#t' || t === 'true') return true;
      if (t === '#f' || t === 'false') return false;
      if (t === 'nil' || t === 'null') return null;
      return { sym: t };
    }
    var forms = [];
    while (pos < tokens.length) forms.push(parseOne());
    return forms;
  }
  function lispShow(v) {
    if (v === null || v === undefined) return 'nil';
    if (v === true) return '#t';
    if (v === false) return '#f';
    if (typeof v === 'string') return '"' + v + '"';
    if (Array.isArray(v)) return '(' + v.map(lispShow).join(' ') + ')';
    if (v && v.sym) return v.sym;
    if (v && v.__fn) return '#<procedure>';
    return String(v);
  }
  function makeLispEnv(parent) {
    return { vars: {}, parent: parent || null };
  }
  function lispLookup(env, name) {
    for (var e = env; e; e = e.parent) {
      if (Object.prototype.hasOwnProperty.call(e.vars, name)) return e.vars[name];
    }
    throw new Error('未定義的符號：' + name);
  }
  function lispEval(node, env, out, depth) {
    if ((depth || 0) > 400) throw new Error('遞迴太深（超過 400 層）');
    if (node === null || typeof node === 'number' || typeof node === 'boolean') return node;
    if (node && typeof node === 'object' && !Array.isArray(node)) {
      if (node.str !== undefined) return node.str;
      if (node.sym) return lispLookup(env, node.sym);
      return node;
    }
    if (!Array.isArray(node) || !node.length) return null;
    var head = node[0] && node[0].sym;
    var args = node.slice(1);
    function ev(x) { return lispEval(x, env, out, (depth || 0) + 1); }
    switch (head) {
      case 'quote': return quoteValue(args[0]);
      case 'if': return ev(args[0]) !== false && ev(args[0]) !== null
        ? ev(args[1]) : (args[2] !== undefined ? ev(args[2]) : null);
      case 'define': {
        if (Array.isArray(args[0])) {
          var fname = args[0][0].sym;
          env.vars[fname] = {
            __fn: true, params: args[0].slice(1).map(function (p) { return p.sym; }),
            body: args.slice(1), env: env
          };
          return fname;
        }
        env.vars[args[0].sym] = ev(args[1]);
        return args[0].sym;
      }
      case 'lambda': case 'fn':
        return {
          __fn: true,
          params: (args[0] || []).map(function (p) { return p.sym; }),
          body: args.slice(1), env: env
        };
      case 'let': case 'let*': {
        var child = makeLispEnv(env);
        (args[0] || []).forEach(function (pair) {
          child.vars[pair[0].sym] = lispEval(pair[1],
            head === 'let*' ? child : env, out, (depth || 0) + 1);
        });
        var r = null;
        args.slice(1).forEach(function (b) {
          r = lispEval(b, child, out, (depth || 0) + 1);
        });
        return r;
      }
      case 'begin': case 'progn': {
        var rb = null;
        args.forEach(function (b) { rb = ev(b); });
        return rb;
      }
      case 'set!': {
        var val = ev(args[1]);
        for (var e2 = env; e2; e2 = e2.parent) {
          if (Object.prototype.hasOwnProperty.call(e2.vars, args[0].sym)) {
            e2.vars[args[0].sym] = val; return val;
          }
        }
        env.vars[args[0].sym] = val;
        return val;
      }
      case 'and': {
        var ra = true;
        for (var i = 0; i < args.length; i++) {
          ra = ev(args[i]);
          if (ra === false || ra === null) return false;
        }
        return ra;
      }
      case 'or': {
        for (var i2 = 0; i2 < args.length; i2++) {
          var ro = ev(args[i2]);
          if (ro !== false && ro !== null) return ro;
        }
        return false;
      }
      case 'cond': {
        for (var i3 = 0; i3 < args.length; i3++) {
          var clause = args[i3];
          if ((clause[0].sym === 'else') || ev(clause[0])) {
            var rc = null;
            clause.slice(1).forEach(function (b) { rc = ev(b); });
            return rc;
          }
        }
        return null;
      }
      default: {
        var proc = ev(node[0]);
        var vals = args.map(ev);
        if (typeof proc === 'function') return proc.apply(null, vals);
        if (proc && proc.__fn) {
          var callEnv = makeLispEnv(proc.env);
          proc.params.forEach(function (p, idx) { callEnv.vars[p] = vals[idx]; });
          var rf = null;
          proc.body.forEach(function (b) {
            rf = lispEval(b, callEnv, out, (depth || 0) + 1);
          });
          return rf;
        }
        throw new Error('不是可呼叫的程序：' + lispShow(proc));
      }
    }
  }
  function quoteValue(node) {
    if (Array.isArray(node)) return node.map(quoteValue);
    if (node && node.str !== undefined) return node.str;
    return node;
  }
  function makeLocalLispSession() {
    var env = makeLispEnv(null);
    var out = [];
    function numArgs(name, vals) {
      vals.forEach(function (v) {
        if (typeof v !== 'number') throw new Error(name + ' 需要數字，收到 ' + lispShow(v));
      });
      return vals;
    }
    var builtins = {
      '+': function () { return numArgs('+', [].slice.call(arguments))
        .reduce(function (a, b) { return a + b; }, 0); },
      '-': function () {
        var a = numArgs('-', [].slice.call(arguments));
        return a.length === 1 ? -a[0] : a.reduce(function (x, y) { return x - y; });
      },
      '*': function () { return numArgs('*', [].slice.call(arguments))
        .reduce(function (a, b) { return a * b; }, 1); },
      '/': function () {
        var a = numArgs('/', [].slice.call(arguments));
        return a.reduce(function (x, y) {
          if (y === 0) throw new Error('除以零');
          return x / y;
        });
      },
      'mod': function (a, b) { return a % b; },
      'expt': function (a, b) { return Math.pow(a, b); },
      'sqrt': function (a) { return Math.sqrt(a); },
      'abs': function (a) { return Math.abs(a); },
      'floor': function (a) { return Math.floor(a); },
      'ceil': function (a) { return Math.ceil(a); },
      'round': function (a) { return Math.round(a); },
      'min': function () { return Math.min.apply(null, arguments); },
      'max': function () { return Math.max.apply(null, arguments); },
      '=': function (a, b) { return a === b; },
      '<': function (a, b) { return a < b; },
      '>': function (a, b) { return a > b; },
      '<=': function (a, b) { return a <= b; },
      '>=': function (a, b) { return a >= b; },
      'not': function (a) { return a === false || a === null; },
      'equal?': function (a, b) { return JSON.stringify(a) === JSON.stringify(b); },
      'list': function () { return [].slice.call(arguments); },
      'cons': function (a, b) { return [a].concat(Array.isArray(b) ? b : [b]); },
      'car': function (a) { return Array.isArray(a) ? a[0] : null; },
      'cdr': function (a) { return Array.isArray(a) ? a.slice(1) : null; },
      'length': function (a) { return a && a.length !== undefined ? a.length : 0; },
      'append': function () {
        return [].concat.apply([], [].slice.call(arguments).map(function (x) {
          return Array.isArray(x) ? x : [x];
        }));
      },
      'reverse': function (a) { return (a || []).slice().reverse(); },
      'map': function (f, xs) {
        return (xs || []).map(function (x) {
          return typeof f === 'function' ? f(x) : lispApply(f, [x], out);
        });
      },
      'filter': function (f, xs) {
        return (xs || []).filter(function (x) {
          var r = typeof f === 'function' ? f(x) : lispApply(f, [x], out);
          return r !== false && r !== null;
        });
      },
      'range': function (a, b) {
        var from = b === undefined ? 0 : a, to = b === undefined ? a : b, r = [];
        for (var i = from; i < to; i++) r.push(i);
        return r;
      },
      'string-append': function () {
        return [].slice.call(arguments).map(function (x) {
          return typeof x === 'string' ? x : lispShow(x);
        }).join('');
      },
      'number->string': function (a) { return String(a); },
      'display': function (a) { out.push(typeof a === 'string' ? a : lispShow(a)); return null; },
      'print': function (a) { out.push(lispShow(a)); return null; },
      'newline': function () { out.push(''); return null; }
    };
    Object.keys(builtins).forEach(function (k) { env.vars[k] = builtins[k]; });
    env.vars.pi = Math.PI;
    env.vars.e = Math.E;
    return {
      eval: function (src) {
        out = [];
        var forms = lispParse(lispTokenize(src));
        var last = null;
        forms.forEach(function (f) { last = lispEval(f, env, out, 0); });
        return { value: lispShow(last), output: out.slice() };
      },
      reset: function () { /* caller recreates session */ }
    };
  }
  function lispApply(proc, vals, out) {
    var callEnv = makeLispEnv(proc.env);
    proc.params.forEach(function (p, i) { callEnv.vars[p] = vals[i]; });
    var r = null;
    proc.body.forEach(function (b) { r = lispEval(b, callEnv, out, 0); });
    return r;
  }
  /* Lisp session adapter: sibling session if present, else local. */
  function makeLispSession() {
    var lisp = sub('lisp');
    if (lisp) {
      var factory = fn(lisp, ['createSession', 'newSession', 'makeSession', 'session']);
      if (factory) {
        try {
          var s = factory();
          var evalFn = s && fn(s, ['eval', 'run', 'evaluate', 'exec']);
          if (evalFn) {
            return {
              sibling: true,
              eval: function (src) {
                var v = evalFn(src);
                if (typeof v === 'string') return { value: v, output: [] };
                if (v && typeof v === 'object') {
                  if (v.ok === false) {
                    throw new Error(v.error && v.error.message ? v.error.message : 'Lisp 執行錯誤');
                  }
                  return {
                    value: v.value !== undefined ? String(v.value) : '',
                    output: (v.output || []).map(String)
                  };
                }
                return { value: v === undefined ? '' : String(v), output: [] };
              }
            };
          }
        } catch (e) { /* fall back */ }
      }
      var direct = fn(lisp, ['eval', 'run', 'evaluate']);
      if (direct) {
        return {
          sibling: true,
          eval: function (src) {
            var v = direct(src);
            if (v && typeof v === 'object' && v.ok === false) {
              throw new Error(v.error && v.error.message ? v.error.message : 'Lisp 執行錯誤');
            }
            if (v && typeof v === 'object') {
              return {
                value: v.value !== undefined ? String(v.value) : '',
                output: (v.output || []).map(String)
              };
            }
            return { value: v === undefined ? '' : String(v), output: [] };
          }
        };
      }
    }
    var local = makeLocalLispSession();
    return { sibling: false, eval: local.eval };
  }

  /* ================================================================ */
  /* Regex helpers: explain + catastrophic-pattern heuristics          */
  /* ================================================================ */

  function explainRegexLocal(pattern) {
    var rows = [], i = 0, s = String(pattern), groupNo = 0;
    function quantifierText(q) {
      if (q === '*') return '重複 0 次以上';
      if (q === '+') return '重複 1 次以上';
      if (q === '?') return '可有可無（0 或 1 次）';
      var m = /^\{(\d+)(,(\d*))?\}$/.exec(q);
      if (m) {
        if (m[2] === undefined) return '恰好重複 ' + m[1] + ' 次';
        return m[3] === '' ? '至少重複 ' + m[1] + ' 次'
          : '重複 ' + m[1] + ' 到 ' + m[3] + ' 次';
      }
      return q;
    }
    var escapes = {
      d: '數字 [0-9]', D: '非數字', w: '單字字元 [A-Za-z0-9_]', W: '非單字字元',
      s: '空白字元', S: '非空白字元', b: '單字邊界', B: '非單字邊界',
      n: '換行', t: 'Tab', r: '歸位字元', '.': '字面句點'
    };
    while (i < s.length) {
      var ch = s[i], token = ch, desc = '';
      if (ch === '\\' && i + 1 < s.length) {
        token = s.slice(i, i + 2);
        desc = escapes[s[i + 1]] || ('字面字元「' + s[i + 1] + '」');
        i += 2;
      } else if (ch === '[') {
        var j = i + 1;
        if (s[j] === '^') j++;
        if (s[j] === ']') j++;
        while (j < s.length && s[j] !== ']') { if (s[j] === '\\') j++; j++; }
        token = s.slice(i, Math.min(j + 1, s.length));
        desc = (s[i + 1] === '^' ? '排除字元集 ' : '字元集 ') + token;
        i = j + 1;
      } else if (ch === '(') {
        if (s.startsWith('(?:', i)) { token = '(?:'; desc = '非擷取群組開始'; i += 3; }
        else if (s.startsWith('(?=', i)) { token = '(?='; desc = '正向先行斷言（後面必須是…）'; i += 3; }
        else if (s.startsWith('(?!', i)) { token = '(?!'; desc = '負向先行斷言（後面不可是…）'; i += 3; }
        else if (s.startsWith('(?<=', i)) { token = '(?<='; desc = '正向後行斷言'; i += 4; }
        else if (s.startsWith('(?<!', i)) { token = '(?<!'; desc = '負向後行斷言'; i += 4; }
        else {
          var nm = /^\(\?<([A-Za-z_$][\w$]*)>/.exec(s.slice(i));
          if (nm) {
            groupNo++;
            token = nm[0];
            desc = '命名擷取群組 #' + groupNo + '「' + nm[1] + '」開始';
            i += nm[0].length;
          } else {
            groupNo++;
            token = '('; desc = '擷取群組 #' + groupNo + ' 開始'; i++;
          }
        }
      } else if (ch === ')') { desc = '群組結束'; i++; }
      else if (ch === '^') { desc = '字串（或行）開頭'; i++; }
      else if (ch === '$') { desc = '字串（或行）結尾'; i++; }
      else if (ch === '.') { desc = '任意字元（不含換行，除非 s 旗標）'; i++; }
      else if (ch === '|') { desc = '或（alternation）'; i++; }
      else if ('*+?'.indexOf(ch) !== -1) {
        desc = quantifierText(ch) + '（套用於前一元素）'; i++;
        if (s[i] === '?') { token += '?'; desc += '，懶惰模式'; i++; }
      } else if (ch === '{') {
        var qm = /^\{\d+(,\d*)?\}/.exec(s.slice(i));
        if (qm) {
          token = qm[0];
          desc = quantifierText(qm[0]) + '（套用於前一元素）';
          i += qm[0].length;
          if (s[i] === '?') { token += '?'; desc += '，懶惰模式'; i++; }
        } else { desc = '字面字元「{」'; i++; }
      } else { desc = '字面字元「' + ch + '」'; i++; }
      rows.push({ token: token, desc: desc });
    }
    return rows;
  }
  function explainRegex(pattern, flags) {
    var r = sub('regex');
    var f = fn(r, ['explain', 'describe', 'breakdown']);
    if (f) {
      try {
        var v = f(pattern, flags);
        if (Array.isArray(v) && v.length) {
          return v.map(function (it) {
            if (typeof it === 'string') return { token: '', desc: it };
            return {
              token: it.token || it.part || it.text || '',
              desc: it.desc || it.description || it.meaning || ''
            };
          });
        }
        if (typeof v === 'string' && v) {
          return v.split('\n').map(function (line) { return { token: '', desc: line }; });
        }
      } catch (e) { /* fall back */ }
    }
    return explainRegexLocal(pattern);
  }
  /* Heuristic catastrophic-backtracking detector (示意步數上限保護). */
  function catastrophicRisk(pattern) {
    var r = sub('regex');
    var f = fn(r, ['isCatastrophic', 'analyze', 'checkSafety', 'risk']);
    if (f) {
      try {
        var v = f(pattern);
        if (typeof v === 'boolean') return v ? ['巢狀量詞可能造成災難性回溯'] : [];
        if (v && Array.isArray(v.warnings)) return v.warnings.map(String);
        if (v && v.catastrophic) return [String(v.reason || '可能造成災難性回溯')];
      } catch (e) { /* fall back */ }
    }
    var warnings = [], s = String(pattern);
    if (/\([^)]*[+*][^)]*\)\s*[+*]/.test(s)) {
      warnings.push('群組內含 +/* 且群組本身又被 +/* 重複（巢狀量詞），長字串可能災難性回溯');
    }
    if (/\((?:[^)|]+\|)+[^)]*\)\s*[+*]/.test(s)) {
      warnings.push('重複群組內含交替分支（|），分支重疊時可能指數級回溯');
    }
    if (/(\.\*){2,}/.test(s)) warnings.push('連續多個 .* 可能造成大量回溯');
    if (/(\.\+){2,}/.test(s)) warnings.push('連續多個 .+ 可能造成大量回溯');
    return warnings;
  }

  /* ---- Syntax-ish highlighting for WhiskyBoss / Lisp ---- */
  var KAV_KEYWORDS = ('let const var fn class if else for while return break continue ' +
    'true false nil null try catch throw new import export from async await of in ' +
    'this super extends switch case default do yield static get set');
  function highlightCode(src, mode) {
    var s = String(src);
    if (mode === 'lisp') {
      return esc(s)
        .replace(/;.*$/gm, '<span class="l2-tok-com">$&</span>')
        .replace(/\b(define|lambda|let\*?|if|cond|begin|quote|set!|and|or)\b/g,
          '<span class="l2-tok-kw">$1</span>')
        .replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="l2-tok-num">$1</span>');
    }
    var out = '', i = 0;
    var kw = {};
    KAV_KEYWORDS.split(' ').forEach(function (k) { kw[k] = true; });
    while (i < s.length) {
      var rest = s.slice(i), m;
      if ((m = /^\/\/[^\n]*/.exec(rest)) || (m = /^\/\*[\s\S]*?\*\//.exec(rest))) {
        out += '<span class="l2-tok-com">' + esc(m[0]) + '</span>'; i += m[0].length;
      } else if ((m = /^"(?:\\.|[^"\\])*"?/.exec(rest)) ||
                 (m = /^'(?:\\.|[^'\\])*'?/.exec(rest))) {
        out += '<span class="l2-tok-str">' + esc(m[0]) + '</span>'; i += m[0].length;
      } else if ((m = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest))) {
        out += '<span class="l2-tok-num">' + esc(m[0]) + '</span>'; i += m[0].length;
      } else if ((m = /^[A-Za-z_$][\w$]*/.exec(rest))) {
        var cls = kw[m[0]] ? 'l2-tok-kw'
          : (/^\s*\(/.test(rest.slice(m[0].length)) ? 'l2-tok-fn' : '');
        out += cls ? '<span class="' + cls + '">' + esc(m[0]) + '</span>' : esc(m[0]);
        i += m[0].length;
      } else {
        out += esc(s[i]); i++;
      }
    }
    return out;
  }
  function balanced(src) {
    var depth = 0, inStr = null;
    for (var i = 0; i < src.length; i++) {
      var ch = src[i];
      if (inStr) {
        if (ch === '\\') i++;
        else if (ch === inStr) inStr = null;
        continue;
      }
      if (ch === '"' || ch === "'") inStr = ch;
      else if ('([{'.indexOf(ch) !== -1) depth++;
      else if (')]}'.indexOf(ch) !== -1) depth--;
    }
    return depth <= 0 && !inStr;
  }

  /* ================================================================ */
  /* Examples (sibling EXAMPLES, else KOS.lang.examples, else local)   */
  /* ================================================================ */

  var FALLBACK_EXAMPLES = [
    { title: '你好，Lang 2.0', mode: 'kavalan', desc: 'print 與字串插值',
      code: 'let name = "WhiskyBoss";\nprint("你好，${name}！");\nprint(6 * 7);' },
    { title: '費氏數列', mode: 'kavalan', desc: '遞迴函數',
      code: 'fn fib(n) {\n  if (n < 2) { return n; }\n  return fib(n - 1) + fib(n - 2);\n}\nfor (let i = 0; i < 10; i += 1) {\n  print(fib(i));\n}' },
    { title: '陣列處理', mode: 'kavalan', desc: '迴圈與累加',
      code: 'let xs = [3, 1, 4, 1, 5, 9, 2, 6];\nlet total = 0;\nfor (let x of xs) { total += x; }\nprint("總和 = " + str(total));\nprint("平均 = " + str(total / len(xs)));' },
    { title: 'Lisp：階乘', mode: 'lisp', desc: 'define + 遞迴',
      code: '(define (fact n)\n  (if (= n 0) 1 (* n (fact (- n 1)))))\n(fact 10)' },
    { title: 'Lisp：串列操作', mode: 'lisp', desc: 'map / filter / range',
      code: '(define xs (range 1 11))\n(map (lambda (x) (* x x)) xs)\n(filter (lambda (x) (> x 5)) xs)' },
    { title: 'Lisp：let 與 cond', mode: 'lisp', desc: '區域綁定與多分支',
      code: '(let ((a 3) (b 4))\n  (cond ((> a b) "a 較大")\n        ((< a b) "b 較大")\n        (else "相等")))' },
    { title: 'Regex：找數字', mode: 'regex', desc: '/樣式/旗標 :: 測試字串',
      code: '/\\d+/g :: 訂單 123 號，金額 4500 元' },
    { title: '工具：雜湊', mode: 'tools', desc: 'hash 指令',
      code: 'hash WhiskyBoss' }
  ];
  function normalizeExamples() {
    var raw = null, l = L2();
    if (l && l.EXAMPLES) raw = l.EXAMPLES;
    else if (l && l.examples) raw = l.examples;
    else if (KOS.lang && KOS.lang.examples) raw = KOS.lang.examples;
    var list = [];
    if (Array.isArray(raw)) {
      raw.forEach(function (it, idx) {
        if (!it) return;
        if (typeof it === 'string') {
          list.push({ title: '範例 ' + (idx + 1), mode: 'kavalan', desc: '', code: it });
          return;
        }
        list.push({
          title: it.title || it.name || ('範例 ' + (idx + 1)),
          mode: (it.mode || it.lang || it.language || 'kavalan').toLowerCase(),
          desc: it.desc || it.description || it.summary || '',
          code: it.code || it.src || it.source || it.body || ''
        });
      });
    } else if (raw && typeof raw === 'object') {
      Object.keys(raw).forEach(function (k) {
        var it = raw[k];
        list.push({
          title: k, mode: 'kavalan', desc: '',
          code: typeof it === 'string' ? it : (it.code || it.src || '')
        });
      });
    }
    list = list.filter(function (e) { return e.code; });
    if (!list.length) return { list: FALLBACK_EXAMPLES.slice(), sibling: false };
    /* Ensure every mode has at least the local examples for Lisp/Regex/Tools. */
    var modes = {};
    list.forEach(function (e) { modes[e.mode] = true; });
    FALLBACK_EXAMPLES.forEach(function (e) {
      if (!modes[e.mode]) list.push(e);
    });
    return { list: list, sibling: true };
  }

  /* ================================================================ */
  /* Packages: catalog / installed / lockfile adapters                 */
  /* ================================================================ */

  var FALLBACK_PACKAGES = [
    ['kavalan-http', '輕量 HTTP 用戶端（示意）', ['1.0.0', '1.1.0', '1.2.3', '2.0.0-beta.1'], { 'kavalan-json': '^1.0.0' }, 128400, ['網路']],
    ['kavalan-json', 'JSON 解析與串流（示意）', ['0.9.0', '1.0.0', '1.0.4'], {}, 98200, ['資料']],
    ['kavalan-date', '日期時間工具（示意）', ['1.0.0', '1.3.0', '2.1.0'], {}, 45200, ['工具']],
    ['kavalan-chart', '終端與畫布圖表（示意）', ['0.5.0', '1.0.0', '1.4.2'], { 'kavalan-date': '^1.0.0', 'kavalan-color': '~2.0.0' }, 23100, ['視覺化']],
    ['kavalan-color', '色彩空間轉換（示意）', ['2.0.0', '2.0.5', '2.1.0'], {}, 18700, ['視覺化']],
    ['kavalan-test', '單元測試框架（示意）', ['1.0.0', '1.1.0', '1.2.0'], { 'kavalan-assert': '^1.0.0' }, 67400, ['開發']],
    ['kavalan-assert', '斷言函式庫（示意）', ['1.0.0', '1.0.2'], {}, 54000, ['開發']],
    ['kavalan-csv', 'CSV 讀寫（示意）', ['0.3.0', '1.0.0'], {}, 12900, ['資料']],
    ['kavalan-crypto-lite', '雜湊與編碼工具（示意）', ['1.0.0', '1.1.1'], {}, 31000, ['安全']],
    ['kavalan-regex-tools', 'Regex 輔助工具（示意）', ['0.1.0', '0.2.0', '1.0.0'], {}, 8600, ['工具']],
    ['kavalan-lisp', 'Lisp 直譯器（示意）', ['1.0.0', '1.2.0'], {}, 15800, ['語言']],
    ['kavalan-markdown', 'Markdown 轉 HTML（示意）', ['1.0.0', '1.5.0', '2.0.0'], { 'kavalan-color': '^2.0.0' }, 42000, ['文件']],
    ['kavalan-queue', '工作佇列（示意）', ['0.8.0', '1.0.0'], { 'kavalan-date': '>=1.0.0 <3.0.0' }, 9700, ['工具']],
    ['kavalan-orm-lite', '輕量資料對映（示意）', ['0.2.0', '0.4.0'], { 'kavalan-json': '^1.0.0', 'kavalan-queue': '^1.0.0' }, 7300, ['資料']],
    ['whiskyboss-data', '威士忌酒廠資料集（示意）', ['1.0.0', '1.1.0'], { 'kavalan-csv': '^1.0.0' }, 26500, ['資料', '威士忌']],
    ['kavalan-tw-geo', '台灣地理資料（示意）', ['1.0.0', '2.0.0'], { 'kavalan-json': '^1.0.0' }, 19300, ['台灣', '資料']],
    ['kavalan-game-kit', '2D 遊戲工具包（示意）', ['0.9.0', '1.0.0', '1.3.0'], { 'kavalan-color': '~2.0.0', 'kavalan-queue': '^1.0.0' }, 35400, ['遊戲']],
    ['kavalan-ai-lite', '小型機器學習工具（示意）', ['0.1.0', '0.3.0'], { 'kavalan-chart': '^1.0.0' }, 11200, ['AI']]
  ].map(function (row) {
    return {
      name: row[0], description: row[1], versions: row[2],
      version: row[2][row[2].length - 1], dependencies: row[3],
      downloads: row[4], tags: row[5], author: 'WhiskyBoss 社群（示意）',
      license: 'MIT', size: 4096 + row[0].length * 731
    };
  });
  function normalizePackage(it) {
    if (!it || typeof it !== 'object') return null;
    var versions = it.versions || it.releases || [];
    if (versions && !Array.isArray(versions)) versions = Object.keys(versions);
    versions = versions.map(function (v) {
      return typeof v === 'string' ? v : (v.version || String(v));
    }).filter(function (v) { return parseSemver(v); });
    var latest = it.version || it.latest ||
      versions.slice().sort(cmpSemver).pop() || '0.1.0';
    if (versions.indexOf(latest) === -1) versions.push(latest);
    versions.sort(cmpSemver);
    var deps = it.dependencies || it.deps || it.requires || {};
    if (Array.isArray(deps)) {
      var o = {};
      deps.forEach(function (d) {
        if (typeof d === 'string') o[d] = '*';
        else if (d && d.name) o[d.name] = d.range || d.version || '*';
      });
      deps = o;
    }
    return {
      name: it.name || it.id || 'unknown',
      description: it.description || it.desc || it.summary || '',
      versions: versions,
      version: latest,
      dependencies: deps,
      downloads: it.downloads || it.downloadCount || 0,
      tags: it.tags || it.keywords || [],
      author: it.author || it.maintainer || '—',
      license: it.license || '—',
      size: it.size || it.sizeBytes || null
    };
  }
  function packageCatalog() {
    var l = L2(), raw = null;
    if (l && l.PACKAGES) raw = l.PACKAGES;
    else {
      var p = sub('packages');
      if (p) {
        if (Array.isArray(p.catalog)) raw = p.catalog;
        else if (Array.isArray(p.list)) raw = p.list;
        else if (Array.isArray(p.PACKAGES)) raw = p.PACKAGES;
        else {
          var f = fn(p, ['catalog', 'listCatalog', 'search']);
          if (f) { try { raw = f(''); } catch (e) { raw = null; } }
        }
      }
    }
    if (raw && !Array.isArray(raw) && typeof raw === 'object') {
      raw = Object.keys(raw).map(function (k) {
        var v = raw[k];
        return v && typeof v === 'object'
          ? Object.assign({ name: k }, v) : { name: k };
      });
    }
    var list = Array.isArray(raw)
      ? raw.map(normalizePackage).filter(Boolean) : [];
    if (!list.length) return { list: FALLBACK_PACKAGES.slice(), sibling: false };
    return { list: list, sibling: true };
  }
  var LOCK_PATH = HOME + '/.kavalan/packages.lock.json';
  var PKG_DIR = HOME + '/.kavalan/packages';
  function readLockfile() {
    var p = sub('packages');
    var f = fn(p, ['lockfile', 'readLockfile', 'getLockfile']);
    if (f) {
      try {
        var v = f();
        if (v && typeof v === 'object') return normalizeLock(v);
        if (typeof v === 'string') return normalizeLock(JSON.parse(v));
      } catch (e) { /* fall through */ }
    }
    try {
      if (fsExists(LOCK_PATH)) return normalizeLock(JSON.parse(fsRead(LOCK_PATH)));
    } catch (e) { /* corrupted lockfile treated as empty */ }
    var saved = sGet('lang2:lockfile', null);
    if (saved && typeof saved === 'object') return normalizeLock(saved);
    return { version: 1, generatedBy: 'WhiskyBoss Lang 2.0（示意 registry）', packages: {} };
  }
  function normalizeLock(v) {
    var pkgs = {};
    var src = v.packages || v.dependencies || v.installed || {};
    if (Array.isArray(src)) {
      src.forEach(function (it) {
        if (it && it.name) {
          pkgs[it.name] = {
            version: it.version || '0.1.0',
            resolved: it.resolved || ('registry://' + it.name),
            dependencies: it.dependencies || {}
          };
        }
      });
    } else {
      Object.keys(src).forEach(function (k) {
        var it = src[k];
        pkgs[k] = typeof it === 'string'
          ? { version: it, resolved: 'registry://' + k, dependencies: {} }
          : {
              version: it.version || '0.1.0',
              resolved: it.resolved || ('registry://' + k),
              dependencies: it.dependencies || {}
            };
      });
    }
    return {
      version: v.version || 1,
      generatedBy: v.generatedBy || 'WhiskyBoss Lang 2.0（示意 registry）',
      packages: pkgs
    };
  }
  function writeLockfile(lock) {
    sSet('lang2:lockfile', lock);
    try { fsWrite(LOCK_PATH, JSON.stringify(lock, null, 2) + '\n'); }
    catch (e) { /* storage copy still kept */ }
  }
  function installedMap() {
    var p = sub('packages');
    var f = fn(p, ['installed', 'listInstalled', 'getInstalled']);
    if (f) {
      try {
        var v = f();
        if (v) {
          var lock = normalizeLock(
            Array.isArray(v) ? { packages: v } : { packages: v });
          if (Object.keys(lock.packages).length) return lock.packages;
        }
      } catch (e) { /* fall through */ }
    }
    return readLockfile().packages;
  }
  /* Resolve dependency closure against catalog; returns ordered plan. */
  function installPlan(catalog, rootName, rootVersion) {
    var byName = {};
    catalog.forEach(function (p) { byName[p.name] = p; });
    var plan = [], seen = {}, problems = [];
    function visit(name, range, trail) {
      if (trail.indexOf(name) !== -1) {
        problems.push('相依循環：' + trail.concat(name).join(' → '));
        return;
      }
      var pkg = byName[name];
      if (!pkg) { problems.push('找不到套件：' + name); return; }
      var version = name === rootName && rootVersion
        ? rootVersion
        : pkg.versions.filter(function (v) { return satisfies(v, range || '*'); })
            .sort(cmpSemver).pop();
      if (!version) {
        problems.push(name + ' 沒有符合 ' + (range || '*') + ' 的版本');
        return;
      }
      if (seen[name]) {
        if (seen[name] !== version) {
          problems.push(name + ' 版本衝突：' + seen[name] + ' vs ' + version);
        }
        return;
      }
      seen[name] = version;
      Object.keys(pkg.dependencies || {}).forEach(function (dep) {
        visit(dep, pkg.dependencies[dep], trail.concat(name));
      });
      plan.push({ pkg: pkg, version: version });
    }
    visit(rootName, rootVersion ? '=' + rootVersion : '*', []);
    return { plan: plan, problems: problems };
  }
  function doInstall(catalog, name, version, onProgress) {
    var p = sub('packages');
    var f = fn(p, ['install', 'add']);
    var resolved = installPlan(catalog, name, version);
    if (resolved.problems.length) {
      return Promise.reject(new Error(resolved.problems.join('；')));
    }
    var steps = [];
    resolved.plan.forEach(function (item) {
      steps.push('解析 ' + item.pkg.name + '@' + item.version);
      steps.push('下載 ' + item.pkg.name + '（示意）');
      steps.push('驗證完整性 ' + item.pkg.name);
      steps.push('寫入 ' + PKG_DIR + '/' + item.pkg.name);
    });
    steps.push('更新鎖定檔 ' + LOCK_PATH);
    var i = 0;
    function tick() {
      if (i < steps.length) {
        if (onProgress) onProgress(steps[i], (i + 1) / (steps.length + 1));
        i++;
        return new Promise(function (res) { setTimeout(res, 90); }).then(tick);
      }
      return finish();
    }
    function finish() {
      var writeLocal = function () {
        var lock = readLockfile();
        resolved.plan.forEach(function (item) {
          lock.packages[item.pkg.name] = {
            version: item.version,
            resolved: 'registry://' + item.pkg.name + '@' + item.version,
            dependencies: item.pkg.dependencies || {}
          };
          try {
            fsWrite(PKG_DIR + '/' + item.pkg.name + '/package.json',
              JSON.stringify({
                name: item.pkg.name, version: item.version,
                description: item.pkg.description,
                dependencies: item.pkg.dependencies || {},
                main: 'index.kv'
              }, null, 2) + '\n');
            fsWrite(PKG_DIR + '/' + item.pkg.name + '/index.kv',
              '// ' + item.pkg.name + '@' + item.version + '（示意套件）\n' +
              'export fn version() { return "' + item.version + '"; }\n');
          } catch (e) { /* VFS unavailable; lockfile in storage still records it */ }
        });
        writeLockfile(lock);
        return lock;
      };
      if (f) {
        try {
          var v = f(name, version, { onProgress: onProgress });
          return Promise.resolve(v).then(function () {
            /* Mirror into local lockfile so UI stays consistent. */
            return writeLocal();
          });
        } catch (e) { return Promise.reject(e); }
      }
      return Promise.resolve(writeLocal());
    }
    return tick();
  }
  function doUninstall(name, onProgress) {
    var p = sub('packages');
    var f = fn(p, ['uninstall', 'remove']);
    var steps = ['檢查反向相依', '移除 ' + PKG_DIR + '/' + name, '更新鎖定檔'];
    var i = 0;
    function tick() {
      if (i < steps.length) {
        if (onProgress) onProgress(steps[i], (i + 1) / (steps.length + 1));
        i++;
        return new Promise(function (res) { setTimeout(res, 90); }).then(tick);
      }
      var finish = function () {
        var lock = readLockfile();
        delete lock.packages[name];
        writeLockfile(lock);
        fsRemove(PKG_DIR + '/' + name + '/package.json');
        fsRemove(PKG_DIR + '/' + name + '/index.kv');
        fsRemove(PKG_DIR + '/' + name);
        return lock;
      };
      if (f) {
        try { return Promise.resolve(f(name)).then(finish); }
        catch (e) { return Promise.reject(e); }
      }
      return Promise.resolve(finish());
    }
    return tick();
  }

  /* ---- Module graph: parse imports from VFS files ---- */
  function parseImports(src) {
    var out = [], s = String(src), m;
    var re1 = /\bimport\s+(?:[\w*{}\s,]+\s+from\s+)?["']([^"']+)["']/g;
    while ((m = re1.exec(s)) !== null) out.push(m[1]);
    var re2 = /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g;
    while ((m = re2.exec(s)) !== null) out.push(m[1]);
    var re3 = /\bfrom\s+["']([^"']+)["']\s+import\b/g;
    while ((m = re3.exec(s)) !== null) out.push(m[1]);
    return out;
  }
  function resolveModulePath(fromPath, spec) {
    if (spec[0] !== '.' && spec[0] !== '/') {
      return PKG_DIR + '/' + spec + '/index.kv';
    }
    var base = spec[0] === '/'
      ? spec
      : fromPath.slice(0, fromPath.lastIndexOf('/')) + '/' + spec;
    var parts = [];
    base.split('/').forEach(function (seg) {
      if (!seg || seg === '.') return;
      if (seg === '..') parts.pop();
      else parts.push(seg);
    });
    var path = '/' + parts.join('/');
    if (!/\.(kv|js|lisp|json)$/.test(path)) path += '.kv';
    return path;
  }
  function buildModuleGraph(entryPath) {
    var nodes = {}, edges = [], cycles = [];
    var state = {}; /* 1 = visiting, 2 = done */
    function visit(path, trail) {
      if (state[path] === 1) {
        cycles.push(trail.slice(trail.indexOf(path)).concat(path));
        return;
      }
      if (state[path] === 2) return;
      state[path] = 1;
      var exists = fsExists(path);
      nodes[path] = { path: path, exists: exists, deps: [] };
      if (exists) {
        var src = '';
        try { src = fsRead(path); } catch (e) { src = ''; }
        parseImports(src).forEach(function (spec) {
          var target = resolveModulePath(path, spec);
          nodes[path].deps.push(target);
          edges.push({ from: path, to: target, spec: spec });
          visit(target, trail.concat(path));
        });
      }
      state[path] = 2;
    }
    visit(entryPath, []);
    return { entry: entryPath, nodes: nodes, edges: edges, cycles: cycles };
  }
  var DEMO_GRAPH = {
    entry: 'main.kv（示意）',
    nodes: {
      'main.kv': { path: 'main.kv', exists: true, deps: ['ui.kv', 'data.kv', 'util.kv'] },
      'ui.kv': { path: 'ui.kv', exists: true, deps: ['util.kv', 'theme.kv'] },
      'data.kv': { path: 'data.kv', exists: true, deps: ['util.kv', 'cache.kv'] },
      'cache.kv': { path: 'cache.kv', exists: true, deps: ['data.kv'] },
      'theme.kv': { path: 'theme.kv', exists: true, deps: [] },
      'util.kv': { path: 'util.kv', exists: true, deps: [] }
    },
    edges: [
      { from: 'main.kv', to: 'ui.kv', spec: './ui' },
      { from: 'main.kv', to: 'data.kv', spec: './data' },
      { from: 'main.kv', to: 'util.kv', spec: './util' },
      { from: 'ui.kv', to: 'util.kv', spec: './util' },
      { from: 'ui.kv', to: 'theme.kv', spec: './theme' },
      { from: 'data.kv', to: 'util.kv', spec: './util' },
      { from: 'data.kv', to: 'cache.kv', spec: './cache' },
      { from: 'cache.kv', to: 'data.kv', spec: './data' }
    ],
    cycles: [['data.kv', 'cache.kv', 'data.kv']]
  };

  /* ================================================================ */
  /* App 1: WhiskyBoss Lang 2.0 REPL                                      */
  /* ================================================================ */

  var MODES = [
    { id: 'kavalan', label: 'WhiskyBoss', prompt: 'kv›',
      hint: '輸入 WhiskyBoss 程式碼，Enter 執行（Shift+Enter 換行，↑/↓ 歷史）' },
    { id: 'lisp', label: 'Lisp', prompt: 'λ›',
      hint: '輸入 S-表達式，例如 (+ 1 2) 或 (define (sq x) (* x x))' },
    { id: 'regex', label: 'Regex', prompt: 're›',
      hint: '格式：/樣式/旗標 :: 測試字串，例如 /\\d+/g :: abc123' },
    { id: 'tools', label: '工具', prompt: '›',
      hint: '指令：help、hash <文字>、b64 <文字>、unb64 <文字>、uuid、now、calc <算式>' }
  ];
  function modeInfo(id) {
    for (var i = 0; i < MODES.length; i++) if (MODES[i].id === id) return MODES[i];
    return MODES[0];
  }
  function runKavalan(src, sessionDefs) {
    if (!KOS.lang || typeof KOS.lang.run !== 'function') {
      return {
        ok: false, output: [],
        error: { message: 'WhiskyBoss Lang 執行環境尚未載入（KOS.lang.run 不存在）' }
      };
    }
    var full = sessionDefs.length
      ? sessionDefs.join('\n') + '\n' + src : src;
    try {
      var r = KOS.lang.run(full, {});
      if (!r || typeof r !== 'object') {
        return { ok: true, output: r == null ? [] : [String(r)], error: null };
      }
      return {
        ok: r.ok !== false && !r.error,
        output: (r.output || []).map(String),
        error: r.error || null,
        value: r.value,
        stats: r.stats
      };
    } catch (e) {
      return { ok: false, output: [], error: { message: e.message || String(e) } };
    }
  }
  function isDeclaration(src) {
    return /^\s*(let|const|var|fn|class)\s+[A-Za-z_$]/.test(src);
  }
  function safeCalc(expr) {
    /* Tiny arithmetic evaluator for tools mode (no eval). */
    var tokens = String(expr).match(/\d+(?:\.\d+)?|[+\-*/%()^]/g);
    if (!tokens || tokens.join('') !== String(expr).replace(/\s+/g, '')) {
      throw new Error('算式含不支援的字元');
    }
    var pos = 0;
    function peek() { return tokens[pos]; }
    function parseExpr() {
      var v = parseTerm();
      while (peek() === '+' || peek() === '-') {
        var op = tokens[pos++];
        var rhs = parseTerm();
        v = op === '+' ? v + rhs : v - rhs;
      }
      return v;
    }
    function parseTerm() {
      var v = parseFactor();
      while (peek() === '*' || peek() === '/' || peek() === '%') {
        var op = tokens[pos++];
        var rhs = parseFactor();
        if ((op === '/' || op === '%') && rhs === 0) throw new Error('除以零');
        v = op === '*' ? v * rhs : op === '/' ? v / rhs : v % rhs;
      }
      return v;
    }
    function parseFactor() {
      var v = parseUnary();
      if (peek() === '^') { pos++; v = Math.pow(v, parseFactor()); }
      return v;
    }
    function parseUnary() {
      if (peek() === '-') { pos++; return -parseUnary(); }
      if (peek() === '+') { pos++; return parseUnary(); }
      if (peek() === '(') {
        pos++;
        var v = parseExpr();
        if (tokens[pos++] !== ')') throw new Error('括號不平衡');
        return v;
      }
      var t = tokens[pos++];
      if (t === undefined || isNaN(Number(t))) throw new Error('預期數字，收到 ' + t);
      return Number(t);
    }
    var result = parseExpr();
    if (pos !== tokens.length) throw new Error('算式尾端有多餘內容');
    return result;
  }
  function makeUuid() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 3) | 8).toString(16);
    });
  }

  function openRepl(args, win) {
    var root = rootOf(win, 'l2-repl');
    var headRight = header(root, '💻', 'WhiskyBoss Lang 2.0 REPL',
      'WhiskyBoss / Lisp / Regex / 工具 多模式主控台 · 範例 · 格式化 · 加密 · 資料格式');
    var status = statusBar(root);
    var mode = (args && args.mode) || 'kavalan';
    var history = sGet('lang2:repl-history', []);
    if (!Array.isArray(history)) history = [];
    var histIdx = history.length;
    var sessionDefs = [];
    var lispSession = makeLispSession();

    var modeBar = el('div', 'l2-modebar', null, headRight);
    var modeBtns = {};
    MODES.forEach(function (m) {
      var b = btn(m.label, modeBar, function () { setMode(m.id); }, m.hint, 'l2-modebtn');
      modeBtns[m.id] = b;
    });

    var tabs = makeTabs(root, [
      { id: 'console', label: '🖥️ 主控台' },
      { id: 'examples', label: '📚 範例' },
      { id: 'tools', label: '✨ 格式化 / 檢查 / 轉譯' },
      { id: 'crypto', label: '🔐 加密遊樂場' },
      { id: 'parsers', label: '🔄 資料格式' }
    ], function (id) { status.set('分頁：' + id, nowTime()); });
    /* status bar should sit at bottom: move it after tabs */
    root.appendChild(statusBarEl(root));

    function statusBarEl(r) {
      return r.querySelector('.l2-status');
    }

    /* ---------- Console pane ---------- */
    var pane = tabs.panes.console;
    var log = el('div', 'l2-log', null, pane);
    var hint = el('div', 'l2-hint', '', pane);
    var inputRow = el('div', 'l2-inputrow', null, pane);
    var promptEl = el('span', 'l2-prompt', 'kv›', inputRow);
    var input = textArea(inputRow, 'l2-repl-input', '', 3);
    var inputBtns = el('div', 'l2-inputbtns', null, inputRow);
    var runBtn = btn('▶ 執行', inputBtns, function () { submit(); },
      '執行（Enter / Ctrl+Enter）', 'l2-primary');
    btn('🧹 清除', inputBtns, function () { log.innerHTML = ''; welcome(); },
      '清除輸出');
    btn('↺ 重置工作階段', inputBtns, function () {
      sessionDefs = [];
      lispSession = makeLispSession();
      printLine('sys', '工作階段已重置（宣告與 Lisp 環境已清除）');
      status.set('工作階段已重置');
    }, '清除已保留的宣告與 Lisp 環境');
    var previewWrap = el('div', 'l2-preview-wrap', null, pane);
    var previewHead = el('div', 'l2-preview-head', null, previewWrap);
    el('span', null, '語法預覽', previewHead);
    var previewToggle = btn('隱藏', previewHead, function () {
      var hidden = preview.style.display === 'none';
      preview.style.display = hidden ? '' : 'none';
      previewToggle.textContent = hidden ? '隱藏' : '顯示';
    });
    var preview = el('pre', 'l2-preview', null, previewWrap);

    function printLine(kind, text) {
      var line = el('div', 'l2-line l2-line-' + kind, null, log);
      if (kind === 'in') {
        var code = el('code', 'l2-line-code', null, line);
        code.innerHTML = highlightCode(text, mode);
      } else {
        line.textContent = text;
      }
      log.scrollTop = log.scrollHeight;
      return line;
    }
    function welcome() {
      printLine('sys', 'WhiskyBoss Lang 2.0 REPL — 輸入 :help 查看指令，:mode lisp 切換模式。');
      if (!KOS.lang || !KOS.lang.run) {
        printLine('warn', '⚠️ WhiskyBoss 執行環境尚未載入，WhiskyBoss 模式暫不可用；Lisp / Regex / 工具模式仍可使用。');
      }
      if (!lispSession.sibling) {
        printLine('sys', 'Lisp 使用內建備援直譯器（sibling 模組未載入）。');
      }
    }
    function setMode(next) {
      mode = next;
      MODES.forEach(function (m) {
        modeBtns[m.id].classList.toggle('l2-on', m.id === mode);
      });
      promptEl.textContent = modeInfo(mode).prompt;
      hint.textContent = modeInfo(mode).hint;
      input.placeholder = modeInfo(mode).hint;
      updatePreview();
      status.set('模式：' + modeInfo(mode).label);
      if (win.setTitle) win.setTitle('WhiskyBoss Lang 2.0 REPL — ' + modeInfo(mode).label);
    }
    function updatePreview() {
      preview.innerHTML = input.value
        ? highlightCode(input.value, mode) : '<span class="l2-dim">（尚無輸入）</span>';
    }
    input.addEventListener('input', updatePreview);
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        if (ev.ctrlKey || ev.metaKey || balanced(input.value)) {
          ev.preventDefault();
          submit();
        }
        return;
      }
      if (ev.key === 'ArrowUp' && (ev.ctrlKey || input.selectionStart === 0)) {
        if (histIdx > 0) {
          ev.preventDefault();
          histIdx--;
          input.value = history[histIdx] || '';
          updatePreview();
        }
      }
      if (ev.key === 'ArrowDown' &&
          (ev.ctrlKey || input.selectionStart === input.value.length)) {
        if (histIdx < history.length) {
          ev.preventDefault();
          histIdx++;
          input.value = history[histIdx] || '';
          updatePreview();
        }
      }
      if (ev.key === 'Tab') {
        ev.preventDefault();
        var s = input.selectionStart;
        input.setRangeText('  ', s, input.selectionEnd, 'end');
        updatePreview();
      }
    });

    function submit() {
      var src = input.value.trim();
      if (!src) return;
      history.push(src);
      if (history.length > 200) history = history.slice(-200);
      histIdx = history.length;
      sSet('lang2:repl-history', history);
      printLine('in', src);
      input.value = '';
      updatePreview();
      execute(src);
      input.focus();
    }
    function execute(src) {
      if (src[0] === ':') return metaCommand(src);
      var started = performance.now();
      try {
        if (mode === 'kavalan') execKavalan(src);
        else if (mode === 'lisp') execLisp(src);
        else if (mode === 'regex') execRegex(src);
        else execTools(src);
      } catch (e) {
        printLine('err', '✗ ' + (e.message || String(e)));
      }
      var ms = Math.max(0, Math.round(performance.now() - started));
      status.set('模式：' + modeInfo(mode).label, '耗時 ' + ms + ' ms · ' + nowTime());
    }
    function metaCommand(src) {
      var parts = src.slice(1).split(/\s+/);
      var cmd = parts[0].toLowerCase();
      if (cmd === 'help') {
        printLine('out', ':help 顯示說明 · :clear 清除輸出 · :mode <kavalan|lisp|regex|tools> 切換模式');
        printLine('out', ':examples 前往範例分頁 · :reset 重置工作階段 · :history 顯示歷史');
        printLine('out', 'Enter 執行、Shift+Enter 換行、↑/↓ 瀏覽歷史（多行時用 Ctrl+↑/↓）');
      } else if (cmd === 'clear') {
        log.innerHTML = ''; welcome();
      } else if (cmd === 'mode') {
        var target = (parts[1] || '').toLowerCase();
        if (MODES.some(function (m) { return m.id === target; })) {
          setMode(target);
          printLine('sys', '已切換到 ' + modeInfo(target).label + ' 模式');
        } else printLine('err', '未知模式：' + (parts[1] || '') + '（可用：kavalan、lisp、regex、tools）');
      } else if (cmd === 'examples') {
        tabs.show('examples');
      } else if (cmd === 'reset') {
        sessionDefs = [];
        lispSession = makeLispSession();
        printLine('sys', '工作階段已重置');
      } else if (cmd === 'history') {
        if (!history.length) printLine('sys', '（尚無歷史）');
        history.slice(-20).forEach(function (h, i) {
          printLine('out', (history.length - Math.min(20, history.length) + i + 1) + '  ' + h.split('\n')[0]);
        });
      } else {
        printLine('err', '未知指令 :' + cmd + '，輸入 :help 查看說明');
      }
    }
    function execKavalan(src) {
      var r = runKavalan(src, sessionDefs);
      r.output.forEach(function (line) { printLine('out', line); });
      if (!r.ok) {
        var msg = r.error && r.error.message ? r.error.message : '執行失敗';
        var where = r.error && r.error.line
          ? '（第 ' + r.error.line + ' 行' +
            (r.error.col || r.error.column ? '，第 ' + (r.error.col || r.error.column) + ' 欄' : '') + '）'
          : '';
        printLine('err', '✗ ' + msg + where);
        return;
      }
      if (r.value !== undefined && r.value !== null && r.value !== '') {
        printLine('val', '⇒ ' + r.value);
      }
      if (isDeclaration(src)) {
        sessionDefs.push(src);
        printLine('sys', '（宣告已保留於工作階段，共 ' + sessionDefs.length + ' 段）');
      }
      if (r.stats && (r.stats.steps || r.stats.heapObjects)) {
        printLine('dim', 'steps ' + (r.stats.steps || 0) +
          ' · heap ' + (r.stats.heapObjects || 0) +
          ' · gc ' + (r.stats.gcRuns || 0));
      }
    }
    function execLisp(src) {
      var r = lispSession.eval(src);
      (r.output || []).forEach(function (line) { printLine('out', line); });
      if (r.value !== undefined && r.value !== '') printLine('val', '⇒ ' + r.value);
    }
    function execRegex(src) {
      var m = /^\/(.+)\/([a-z]*)\s*::\s*([\s\S]*)$/.exec(src);
      var pattern, flags, text;
      if (m) { pattern = m[1]; flags = m[2]; text = m[3]; }
      else {
        var parts = src.split('::');
        pattern = parts[0].trim();
        flags = 'g';
        text = (parts[1] || '').trim();
      }
      var warnings = catastrophicRisk(pattern);
      warnings.forEach(function (w) { printLine('warn', '⚠️ ' + w); });
      if (warnings.length && text.length > 2000) {
        printLine('err', '✗ 已拒絕執行：高風險樣式 + 長測試字串（步數上限保護）');
        return;
      }
      var re;
      try { re = new RegExp(pattern, flags.indexOf('g') === -1 ? flags + 'g' : flags); }
      catch (e) { printLine('err', '✗ Regex 語法錯誤：' + e.message); return; }
      var found = [], match, guard = 0;
      while ((match = re.exec(text)) !== null && guard++ < 1000) {
        found.push(match);
        if (match[0] === '') re.lastIndex++;
      }
      if (!found.length) { printLine('out', '（無符合）'); return; }
      printLine('out', '共 ' + found.length + ' 處符合：');
      found.slice(0, 50).forEach(function (mm, i) {
        var groups = mm.slice(1).map(function (g, gi) {
          return '$' + (gi + 1) + '=' + (g === undefined ? '∅' : JSON.stringify(g));
        }).join(' ');
        printLine('val', '#' + (i + 1) + ' [' + mm.index + '..' +
          (mm.index + mm[0].length) + ') ' + JSON.stringify(mm[0]) +
          (groups ? '  ' + groups : ''));
      });
      if (found.length > 50) printLine('dim', '…其餘 ' + (found.length - 50) + ' 處省略');
    }
    function execTools(src) {
      var sp = src.indexOf(' ');
      var cmd = (sp === -1 ? src : src.slice(0, sp)).toLowerCase();
      var arg = sp === -1 ? '' : src.slice(sp + 1);
      if (cmd === 'help') {
        printLine('out', 'hash <文字> · md5 <文字> · b64 <文字> · unb64 <文字> · huffman <文字>');
        printLine('out', 'uuid · now · calc <算式> · len <文字> · upper/lower/reverse <文字>');
      } else if (cmd === 'hash') printLine('val', 'SHA-256  ' + sha256Hex(arg));
      else if (cmd === 'md5') printLine('val', 'MD5  ' + md5Hex(arg));
      else if (cmd === 'b64') printLine('val', b64Encode(arg));
      else if (cmd === 'unb64') printLine('val', b64Decode(arg));
      else if (cmd === 'huffman') {
        var st = huffmanStats(arg);
        if (!st) printLine('err', '請提供文字');
        else printLine('val', '符號 ' + st.distinct + ' 種 · 熵 ' +
          st.entropy.toFixed(3) + ' bits/字 · 編碼 ' + st.bits + ' bits' +
          '（原始 ' + st.rawBits + ' bits，比例 ' + (st.ratio * 100).toFixed(1) + '%）');
      }
      else if (cmd === 'uuid') printLine('val', makeUuid());
      else if (cmd === 'now') printLine('val', new Date().toLocaleString('zh-TW'));
      else if (cmd === 'calc') printLine('val', '= ' + safeCalc(arg));
      else if (cmd === 'len') printLine('val', Array.from(arg).length + ' 字元 / ' +
        utf8Bytes(arg).length + ' bytes');
      else if (cmd === 'upper') printLine('val', arg.toUpperCase());
      else if (cmd === 'lower') printLine('val', arg.toLowerCase());
      else if (cmd === 'reverse') printLine('val', Array.from(arg).reverse().join(''));
      else printLine('err', '未知工具指令：' + cmd + '（輸入 help 查看）');
    }

    /* ---------- Examples pane ---------- */
    buildExamplesPane(tabs.panes.examples, {
      loadAndRun: function (ex) {
        setMode(MODES.some(function (m) { return m.id === ex.mode; }) ? ex.mode : 'kavalan');
        tabs.show('console');
        input.value = ex.code;
        updatePreview();
        submit();
      },
      loadOnly: function (ex) {
        setMode(MODES.some(function (m) { return m.id === ex.mode; }) ? ex.mode : 'kavalan');
        tabs.show('console');
        input.value = ex.code;
        updatePreview();
        input.focus();
      }
    });

    /* ---------- Formatter / linter / transpiler pane ---------- */
    buildToolsPane(tabs.panes.tools, status);

    /* ---------- Crypto pane ---------- */
    buildCryptoPane(tabs.panes.crypto, status);

    /* ---------- Parsers pane ---------- */
    buildParsersPane(tabs.panes.parsers, status);

    setMode(mode);
    welcome();
    if (args && args.code) {
      input.value = String(args.code);
      updatePreview();
      if (args.run) submit();
    }
    setTimeout(function () { input.focus(); }, 0);
    void runBtn;
  }

  function buildExamplesPane(pane, hooks) {
    var data = normalizeExamples();
    if (!data.sibling) moduleNote(pane, '範例庫（KOS.lang2.EXAMPLES）');
    var bar = el('div', 'l2-toolbar', null, pane);
    var search = textInput(bar, 'l2-grow', '搜尋範例標題或說明…');
    var filter = selectBox(bar, [
      { value: 'all', label: '全部模式' },
      { value: 'kavalan', label: 'WhiskyBoss' },
      { value: 'lisp', label: 'Lisp' },
      { value: 'regex', label: 'Regex' },
      { value: 'tools', label: '工具' }
    ], 'all');
    var count = el('span', 'l2-dim', '', bar);
    var list = el('div', 'l2-cards', null, pane);
    function render() {
      list.innerHTML = '';
      var q = search.value.trim().toLowerCase();
      var shown = data.list.filter(function (ex) {
        if (filter.value !== 'all' && ex.mode !== filter.value) return false;
        if (!q) return true;
        return (ex.title + ' ' + ex.desc + ' ' + ex.code).toLowerCase().indexOf(q) !== -1;
      });
      count.textContent = shown.length + ' / ' + data.list.length + ' 個範例';
      if (!shown.length) { emptyNote(list, '沒有符合的範例，換個關鍵字試試。'); return; }
      shown.forEach(function (ex) {
        var card = el('div', 'l2-card', null, list);
        var head = el('div', 'l2-card-head', null, card);
        el('span', 'l2-card-title', ex.title, head);
        badge(head, modeInfo(ex.mode).label, 'l2-badge-mode');
        if (ex.desc) el('div', 'l2-card-desc', ex.desc, card);
        var pre = el('pre', 'l2-card-code', null, card);
        pre.innerHTML = highlightCode(ex.code, ex.mode);
        var actions = el('div', 'l2-card-actions', null, card);
        btn('▶ 載入並執行', actions, function () { hooks.loadAndRun(ex); }, '', 'l2-primary');
        btn('載入編輯', actions, function () { hooks.loadOnly(ex); });
        btn('⬇ 安裝到 VFS', actions, function () {
          var ext = ex.mode === 'lisp' ? '.lisp' : '.kv';
          var path = HOME + '/examples/' + slug(ex.title) + ext;
          try {
            fsWrite(path, ex.code + '\n');
            notify('範例已安裝', path);
          } catch (e) {
            notify('安裝失敗', e.message || String(e));
          }
        }, '寫入 ~/examples/');
        btn('複製', actions, function () { copyText(ex.code, '範例程式碼'); });
      });
    }
    search.addEventListener('input', debounce(render, 120));
    filter.addEventListener('change', render);
    render();
  }

  function buildToolsPane(pane, status) {
    if (!sub('tools')) moduleNote(pane, '格式化 / 檢查 / 轉譯工具（KOS.lang2.tools）');
    var bar = el('div', 'l2-toolbar', null, pane);
    btn('✨ 格式化', bar, doFormat, '', 'l2-primary');
    btn('🔎 靜態檢查', bar, doLint);
    btn('🔀 轉譯為 JS（示意）', bar, doTranspile);
    el('span', 'l2-sep', null, bar);
    btn('套用格式化結果', bar, function () {
      if (lastFormatted) { src.value = lastFormatted; status.set('已套用格式化結果'); }
    });
    btn('複製結果', bar, function () { copyText(out.textContent, '結果'); });
    btn('💾 存到 VFS', bar, function () {
      var path = HOME + '/lang2-output.js';
      try {
        fsWrite(path, out.textContent);
        notify('已儲存', path);
      } catch (e) { notify('儲存失敗', e.message || String(e)); }
    });
    var split = el('div', 'l2-split', null, pane);
    var left = el('div', 'l2-split-col', null, split);
    el('div', 'l2-col-label', 'WhiskyBoss 原始碼', left);
    var src = textArea(left, 'l2-tall',
      '貼上 WhiskyBoss 程式碼…\nfn greet( name ){print( "hi "+name )}', 14);
    src.value = 'fn greet( name ){\nprint( "你好，"+name )\nlet xs=[1,2,3]\nreturn xs\n}\n';
    var right = el('div', 'l2-split-col', null, split);
    el('div', 'l2-col-label', '結果', right);
    var out = el('pre', 'l2-output l2-tall', '按上方按鈕產生結果。', right);
    var report = el('div', 'l2-report', null, pane);
    var lastFormatted = '';
    function doFormat() {
      try {
        var v = toolsCall(['format', 'formatCode', 'pretty'], src.value, formatCodeLocal);
        lastFormatted = typeof v === 'string' ? v : (v.code || v.output || String(v));
        out.textContent = lastFormatted;
        report.innerHTML = '';
        status.set('格式化完成', src.value.split('\n').length + ' 行');
      } catch (e) {
        out.textContent = '✗ 格式化失敗：' + (e.message || e);
      }
    }
    function doLint() {
      var issues;
      try {
        issues = normalizeLint(
          toolsCall(['lint', 'lintCode', 'check'], src.value, lintCodeLocal));
      } catch (e) {
        out.textContent = '✗ 檢查失敗：' + (e.message || e);
        return;
      }
      report.innerHTML = '';
      var counts = { error: 0, warn: 0, info: 0 };
      issues.forEach(function (it) { counts[it.severity] = (counts[it.severity] || 0) + 1; });
      out.textContent = issues.length
        ? '共 ' + issues.length + ' 個問題（錯誤 ' + (counts.error || 0) +
          '、警告 ' + (counts.warn || 0) + '、提示 ' + (counts.info || 0) + '），詳見下方報告。'
        : '✓ 沒有發現問題，寫得不錯！';
      if (!issues.length) return;
      var table = el('table', 'l2-table', null, report);
      var thead = el('thead', null, null, table);
      var hr = el('tr', null, null, thead);
      ['嚴重度', '行', '規則', '訊息'].forEach(function (h) { el('th', null, h, hr); });
      var tbody = el('tbody', null, null, table);
      issues.forEach(function (it) {
        var tr = el('tr', 'l2-clickable', null, tbody);
        var sev = el('td', null, null, tr);
        badge(sev, it.severity === 'error' ? '錯誤'
          : it.severity === 'info' ? '提示' : '警告',
          'l2-sev-' + it.severity);
        el('td', null, it.line ? String(it.line) : '—', tr);
        el('td', 'l2-mono', it.rule, tr);
        el('td', null, it.message, tr);
        tr.title = '點按跳到該行';
        tr.addEventListener('click', function () {
          if (!it.line) return;
          var lines = src.value.split('\n');
          var start = lines.slice(0, it.line - 1).join('\n').length +
            (it.line > 1 ? 1 : 0);
          src.focus();
          src.setSelectionRange(start, start + (lines[it.line - 1] || '').length);
        });
      });
      status.set('靜態檢查完成：' + issues.length + ' 個問題');
    }
    function doTranspile() {
      try {
        var v = toolsCall(['transpile', 'toJS', 'compileToJS'], src.value, transpileLocal);
        out.textContent = '// WhiskyBoss → JavaScript（示意轉譯，非完整編譯器）\n' +
          (typeof v === 'string' ? v : (v.code || v.output || String(v)));
        report.innerHTML = '';
        status.set('轉譯完成（示意）');
      } catch (e) {
        out.textContent = '✗ 轉譯失敗：' + (e.message || e);
      }
    }
  }

  function buildCryptoPane(pane, status) {
    if (!sub('crypto')) moduleNote(pane, '加密模組（KOS.lang2.crypto）');
    el('div', 'l2-col-label', '輸入文字', pane);
    var input = textArea(pane, '', '輸入要雜湊 / 編碼的文字…', 4);
    input.value = 'WhiskyBoss 威士忌';
    var bar = el('div', 'l2-toolbar', null, pane);
    btn('SHA-256', bar, function () { runHash('SHA-256', ['sha256', 'sha256Hex'], sha256Hex); }, '', 'l2-primary');
    btn('MD5', bar, function () { runHash('MD5', ['md5', 'md5Hex'], md5Hex); });
    btn('Base64 編碼', bar, function () {
      show('Base64', b64Encode(input.value));
    });
    btn('Base64 解碼', bar, function () {
      try { show('Base64 解碼', b64Decode(input.value.trim())); }
      catch (e) { show('錯誤', '✗ ' + e.message); }
    });
    btn('Hex 編碼', bar, function () {
      show('Hex', bytesToHex(utf8Bytes(input.value)));
    });
    btn('URL 編碼', bar, function () {
      show('URL', encodeURIComponent(input.value));
    });
    btn('Huffman 統計', bar, runHuffman);
    btn('全部計算', bar, runAll);
    var outWrap = el('div', 'l2-kv-list', null, pane);
    var tableWrap = el('div', 'l2-report', null, pane);
    function show(label, value) {
      outWrap.innerHTML = '';
      addRow(label, value);
      tableWrap.innerHTML = '';
      status.set(label + ' 完成', Array.from(input.value).length + ' 字元');
    }
    function addRow(label, value) {
      var row = el('div', 'l2-kv', null, outWrap);
      el('span', 'l2-kv-key', label, row);
      var val = el('code', 'l2-kv-val', value, row);
      btn('複製', row, function () { copyText(val.textContent, label); }, '', 'l2-small');
    }
    function runHash(label, names, localFn) {
      cryptoCall(names, input.value, localFn).then(function (hex) {
        show(label, hex);
      }, function (e) { show('錯誤', '✗ ' + (e.message || e)); });
    }
    function runAll() {
      outWrap.innerHTML = '';
      tableWrap.innerHTML = '';
      addRow('SHA-256', sha256Hex(input.value));
      addRow('MD5', md5Hex(input.value));
      addRow('Base64', b64Encode(input.value));
      addRow('Hex', bytesToHex(utf8Bytes(input.value)));
      addRow('位元組數', String(utf8Bytes(input.value).length) + ' bytes（UTF-8）');
      status.set('全部計算完成');
    }
    function runHuffman() {
      var st = null;
      var c = sub('crypto');
      var f = fn(c, ['huffman', 'huffmanStats']);
      if (f) {
        try {
          var v = f(input.value);
          if (v && v.rows) st = v;
        } catch (e) { st = null; }
      }
      if (!st) st = huffmanStats(input.value);
      outWrap.innerHTML = '';
      tableWrap.innerHTML = '';
      if (!st) { emptyNote(tableWrap, '請先輸入文字。'); return; }
      addRow('符號種類', String(st.distinct));
      addRow('總字元', String(st.total));
      addRow('熵（entropy）', st.entropy.toFixed(4) + ' bits / 字元');
      addRow('Huffman 編碼長度', st.bits + ' bits（平均 ' + st.avgBits.toFixed(3) + ' bits / 字元）');
      addRow('原始 UTF-8', st.rawBits + ' bits');
      addRow('壓縮比例', (st.ratio * 100).toFixed(1) + '%（不含碼表開銷，示意）');
      var table = el('table', 'l2-table', null, tableWrap);
      var hr = el('tr', null, null, el('thead', null, null, table));
      ['字元', '次數', '頻率', 'Huffman 碼', '碼長'].forEach(function (h) {
        el('th', null, h, hr);
      });
      var tbody = el('tbody', null, null, table);
      st.rows.slice(0, 60).forEach(function (r) {
        var tr = el('tr', null, null, tbody);
        el('td', 'l2-mono', r.ch === ' ' ? '␣（空白）'
          : r.ch === '\n' ? '↵（換行）' : r.ch, tr);
        el('td', null, String(r.count), tr);
        el('td', null, ((r.p != null ? r.p : r.count / st.total) * 100).toFixed(1) + '%', tr);
        el('td', 'l2-mono', r.code, tr);
        el('td', null, String(r.code.length), tr);
      });
      if (st.rows.length > 60) {
        emptyNote(tableWrap, '…其餘 ' + (st.rows.length - 60) + ' 種符號省略');
      }
      status.set('Huffman 統計完成');
    }
  }

  var FORMAT_SAMPLES = {
    json: '{\n  "name": "WhiskyBoss",\n  "year": 2026,\n  "tags": ["whisky", "taiwan"],\n  "open": true\n}',
    csv: 'name,year,score\nWhiskyBoss,2026,98\nTaipei,2025,87\nKaohsiung,2024,76',
    xml: '<site>\n  <name>WhiskyBoss</name>\n  <year>2026</year>\n  <tag>whisky</tag>\n  <tag>taiwan</tag>\n</site>',
    yaml: 'name: WhiskyBoss\nyear: 2026\nopen: true\ntags:\n  - whisky\n  - taiwan\nowner:\n  city: Taipei\n  level: 3'
  };
  function buildParsersPane(pane, status) {
    if (!sub('parsers')) moduleNote(pane, '資料格式模組（KOS.lang2.parsers）');
    var bar = el('div', 'l2-toolbar', null, pane);
    el('span', 'l2-dim', '從', bar);
    var fromSel = selectBox(bar, [
      { value: 'json', label: 'JSON' }, { value: 'csv', label: 'CSV' },
      { value: 'xml', label: 'XML' }, { value: 'yaml', label: 'YAML' }
    ], 'json');
    btn('⇄ 交換', bar, function () {
      var t = fromSel.value;
      fromSel.value = toSel.value;
      toSel.value = t;
      if (out.textContent && !out.textContent.startsWith('✗')) {
        input.value = out.textContent;
      }
    });
    el('span', 'l2-dim', '轉成', bar);
    var toSel = selectBox(bar, [
      { value: 'json', label: 'JSON' }, { value: 'csv', label: 'CSV' },
      { value: 'xml', label: 'XML' }, { value: 'yaml', label: 'YAML' }
    ], 'yaml');
    btn('▶ 轉換', bar, convert, '', 'l2-primary');
    btn('✓ 驗證', bar, validate);
    btn('範例', bar, function () {
      input.value = FORMAT_SAMPLES[fromSel.value];
      convert();
    });
    btn('複製結果', bar, function () { copyText(out.textContent, '轉換結果'); });
    btn('💾 存到 VFS', bar, function () {
      var ext = { json: 'json', csv: 'csv', xml: 'xml', yaml: 'yaml' }[toSel.value];
      var path = HOME + '/converted.' + ext;
      try {
        fsWrite(path, out.textContent);
        notify('已儲存', path);
      } catch (e) { notify('儲存失敗', e.message || String(e)); }
    });
    var split = el('div', 'l2-split', null, pane);
    var left = el('div', 'l2-split-col', null, split);
    el('div', 'l2-col-label', '輸入', left);
    var input = textArea(left, 'l2-tall', '貼上資料…', 14);
    input.value = FORMAT_SAMPLES.json;
    var right = el('div', 'l2-split-col', null, split);
    el('div', 'l2-col-label', '輸出', right);
    var out = el('pre', 'l2-output l2-tall', '按「轉換」產生結果。', right);
    var errBox = el('div', 'l2-report', null, pane);
    function showError(e) {
      out.textContent = '✗ ' + (e.message || String(e));
      errBox.innerHTML = '';
      if (e.line) {
        var lines = input.value.split('\n');
        var badLine = lines[e.line - 1] || '';
        var pre = el('pre', 'l2-error-snippet', null, errBox);
        pre.textContent = '第 ' + e.line + ' 行：' + badLine + '\n' +
          ' '.repeat(String(e.line).length + 4 + Math.max(0, (e.col || 1) - 1)) + '↑ 錯誤位置';
        var start = lines.slice(0, e.line - 1).join('\n').length +
          (e.line > 1 ? 1 : 0) + Math.max(0, (e.col || 1) - 1);
        input.focus();
        input.setSelectionRange(start, Math.min(start + 1, input.value.length));
      }
      status.set('解析失敗');
    }
    function convert() {
      errBox.innerHTML = '';
      try {
        var data = parserParse(fromSel.value, input.value);
        out.textContent = parserStringify(toSel.value, data);
        status.set(fromSel.value.toUpperCase() + ' → ' +
          toSel.value.toUpperCase() + ' 轉換完成', nowTime());
      } catch (e) { showError(e); }
    }
    function validate() {
      errBox.innerHTML = '';
      try {
        var data = parserParse(fromSel.value, input.value);
        var summary = Array.isArray(data)
          ? '陣列，共 ' + data.length + ' 筆'
          : data && typeof data === 'object'
            ? '物件，共 ' + Object.keys(data).length + ' 個鍵'
            : '純量值：' + String(data);
        out.textContent = '✓ ' + fromSel.value.toUpperCase() +
          ' 格式正確（' + summary + '）\n\n' +
          JSON.stringify(data, null, 2);
        status.set('驗證通過');
      } catch (e) { showError(e); }
    }
    fromSel.addEventListener('change', function () {
      if (!input.value.trim()) input.value = FORMAT_SAMPLES[fromSel.value];
    });
  }

  /* ================================================================ */
  /* App 2: 套件管理                                                    */
  /* ================================================================ */

  function openPackages(args, win) {
    var root = rootOf(win, 'l2-packages');
    header(root, '📦', '套件管理',
      'WhiskyBoss Lang 2.0 套件目錄（示意 registry）· 安裝至 VFS · 鎖定檔 · 模組圖 · Semver');
    var catalogData = packageCatalog();
    var catalog = catalogData.list;
    var byName = {};
    catalog.forEach(function (p) { byName[p.name] = p; });
    var selected = null;
    var busy = false;

    var tabs = makeTabs(root, [
      { id: 'catalog', label: '🗂️ 目錄' },
      { id: 'installed', label: '✅ 已安裝' },
      { id: 'lockfile', label: '🔒 鎖定檔' },
      { id: 'graph', label: '🕸️ 模組圖' },
      { id: 'semver', label: '🔢 Semver 遊樂場' }
    ]);
    var status = statusBar(root);
    if (!catalogData.sibling) {
      var noteHost = el('div', null, null, tabs.panes.catalog);
      moduleNote(noteHost, '套件 registry（KOS.lang2.PACKAGES）');
    }

    /* ---------- Catalog pane ---------- */
    var pane = tabs.panes.catalog;
    var bar = el('div', 'l2-toolbar', null, pane);
    var search = textInput(bar, 'l2-grow', '搜尋套件名稱、說明或標籤…');
    var sortSel = selectBox(bar, [
      { value: 'name', label: '依名稱' },
      { value: 'downloads', label: '依下載量' },
      { value: 'version', label: '依最新版本' }
    ], 'name');
    var tagSel = selectBox(bar, [{ value: 'all', label: '全部標籤' }], 'all');
    (function fillTags() {
      var tags = {};
      catalog.forEach(function (p) {
        (p.tags || []).forEach(function (t) { tags[t] = true; });
      });
      Object.keys(tags).sort().forEach(function (t) {
        var opt = el('option', null, t, tagSel);
        opt.value = t;
      });
    })();
    var split = el('div', 'l2-split l2-split-wide', null, pane);
    var listCol = el('div', 'l2-split-col', null, split);
    var listEl = el('div', 'l2-pkg-list', null, listCol);
    var detailCol = el('div', 'l2-split-col', null, split);
    var detailEl = el('div', 'l2-pkg-detail', null, detailCol);
    var progressWrap = el('div', 'l2-progress-wrap', null, pane);
    progressWrap.style.display = 'none';
    var progressLabel = el('div', 'l2-progress-label', '', progressWrap);
    var progressTrack = el('div', 'l2-progress-track', null, progressWrap);
    var progressFill = el('div', 'l2-progress-fill', null, progressTrack);

    function showProgress(label, frac) {
      progressWrap.style.display = '';
      progressLabel.textContent = label;
      progressFill.style.width = Math.round(clamp(frac, 0, 1) * 100) + '%';
    }
    function hideProgress() {
      setTimeout(function () { progressWrap.style.display = 'none'; }, 600);
    }
    function installed() { return installedMap(); }
    function isOutdated(pkg) {
      var inst = installed()[pkg.name];
      return inst && cmpSemver(inst.version, pkg.version) < 0;
    }
    function renderList() {
      var q = search.value.trim().toLowerCase();
      var inst = installed();
      var shown = catalog.filter(function (p) {
        if (tagSel.value !== 'all' && (p.tags || []).indexOf(tagSel.value) === -1) {
          return false;
        }
        if (!q) return true;
        return (p.name + ' ' + p.description + ' ' + (p.tags || []).join(' '))
          .toLowerCase().indexOf(q) !== -1;
      });
      shown.sort(function (a, b) {
        if (sortSel.value === 'downloads') return (b.downloads || 0) - (a.downloads || 0);
        if (sortSel.value === 'version') return cmpSemver(b.version, a.version);
        return a.name < b.name ? -1 : 1;
      });
      listEl.innerHTML = '';
      el('div', 'l2-dim l2-list-count',
        shown.length + ' / ' + catalog.length + ' 個套件（示意 registry）', listEl);
      if (!shown.length) { emptyNote(listEl, '沒有符合的套件。'); return; }
      shown.forEach(function (p) {
        var row = el('div', 'l2-pkg-row' +
          (selected && selected.name === p.name ? ' l2-on' : ''), null, listEl);
        var top = el('div', 'l2-pkg-row-top', null, row);
        el('span', 'l2-pkg-name', p.name, top);
        badge(top, 'v' + p.version);
        if (inst[p.name]) {
          badge(top, '已安裝 ' + inst[p.name].version, 'l2-badge-ok');
          if (isOutdated(p)) badge(top, '有新版', 'l2-badge-warn');
        }
        el('div', 'l2-pkg-desc', p.description || '（無說明）', row);
        var meta = el('div', 'l2-pkg-meta', null, row);
        meta.textContent = '⬇ ' + fmtNum(p.downloads) + '（示意）' +
          (p.tags && p.tags.length ? ' · ' + p.tags.join(' / ') : '') +
          ' · ' + p.license;
        row.addEventListener('click', function () {
          selected = p;
          renderList();
          renderDetail();
        });
      });
    }
    function depsTree(pkg, parent, trail) {
      var deps = Object.keys(pkg.dependencies || {});
      if (!deps.length) {
        el('div', 'l2-dim', '（無相依套件）', parent);
        return;
      }
      var ul = el('ul', 'l2-tree', null, parent);
      deps.forEach(function (dep) {
        var li = el('li', null, null, ul);
        var range = pkg.dependencies[dep];
        var depPkg = byName[dep];
        var resolved = depPkg
          ? depPkg.versions.filter(function (v) { return satisfies(v, range); })
              .sort(cmpSemver).pop()
          : null;
        var label = el('span', 'l2-mono', dep, li);
        el('span', 'l2-dim',
          ' ' + range + (resolved ? ' → ' + resolved : ' → ⚠️ 無法解析'), li);
        if (trail.indexOf(dep) !== -1) {
          badge(li, '循環相依', 'l2-badge-err');
          return;
        }
        if (depPkg) {
          label.classList.add('l2-clickable');
          label.title = '查看 ' + dep;
          label.addEventListener('click', function () {
            selected = depPkg;
            renderList();
            renderDetail();
          });
          depsTree(depPkg, li, trail.concat(dep));
        }
      });
    }
    function renderDetail() {
      detailEl.innerHTML = '';
      if (!selected) {
        emptyNote(detailEl, '從左側選擇一個套件查看詳情。');
        return;
      }
      var p = selected;
      var inst = installed()[p.name];
      var head = el('div', 'l2-detail-head', null, detailEl);
      el('span', 'l2-detail-name', p.name, head);
      badge(head, '最新 v' + p.version, 'l2-badge-mode');
      if (inst) badge(head, '已安裝 ' + inst.version, 'l2-badge-ok');
      if (isOutdated(p)) badge(head, '⚠️ 有新版可更新', 'l2-badge-warn');
      el('p', 'l2-detail-desc', p.description || '（無說明）', detailEl);
      var meta = el('div', 'l2-kv-list', null, detailEl);
      [['作者', p.author], ['授權', p.license],
       ['下載量（示意）', fmtNum(p.downloads)],
       ['大小（示意）', p.size ? fmtBytes(p.size) : '—'],
       ['標籤', (p.tags || []).join('、') || '—'],
       ['安裝位置', PKG_DIR + '/' + p.name]
      ].forEach(function (kv) {
        var row = el('div', 'l2-kv', null, meta);
        el('span', 'l2-kv-key', kv[0], row);
        el('span', 'l2-kv-val-plain', String(kv[1]), row);
      });
      el('div', 'l2-col-label', '版本', detailEl);
      var verRow = el('div', 'l2-toolbar', null, detailEl);
      var verSel = selectBox(verRow,
        p.versions.slice().reverse().map(function (v) {
          return { value: v, label: v + (v === p.version ? '（最新）' : '') };
        }), inst ? inst.version : p.version);
      var installBtn = btn(inst ? '🔄 安裝所選版本' : '⬇ 安裝', verRow,
        function () { doInstallUI(p, verSel.value); }, '', 'l2-primary');
      if (inst) {
        btn('🗑️ 解除安裝', verRow, function () { doUninstallUI(p); });
        if (isOutdated(p)) {
          btn('⬆ 更新至 ' + p.version, verRow, function () {
            doInstallUI(p, p.version);
          });
        }
      }
      installBtn.disabled = busy;
      el('div', 'l2-col-label', '相依樹', detailEl);
      depsTree(p, detailEl, [p.name]);
      el('div', 'l2-col-label', '使用方式（示意）', detailEl);
      var usage = el('pre', 'l2-output',
        'import { version } from "' + p.name + '";\nprint(version());', detailEl);
      void usage;
    }
    function doInstallUI(pkg, version) {
      if (busy) return;
      busy = true;
      status.set('安裝 ' + pkg.name + '@' + version + ' 中…');
      doInstall(catalog, pkg.name, version, showProgress).then(function () {
        showProgress('✓ ' + pkg.name + '@' + version + ' 安裝完成', 1);
        hideProgress();
        busy = false;
        notify('套件已安裝', pkg.name + '@' + version + '（含相依套件）');
        status.set('已安裝 ' + pkg.name + '@' + version, nowTime());
        renderList(); renderDetail(); renderInstalled(); renderLockfile();
      }, function (e) {
        showProgress('✗ 安裝失敗：' + (e.message || e), 1);
        hideProgress();
        busy = false;
        status.set('安裝失敗');
      });
    }
    function doUninstallUI(pkg) {
      if (busy) return;
      var inst = installed();
      var dependents = Object.keys(inst).filter(function (name) {
        return name !== pkg.name && inst[name].dependencies &&
          Object.prototype.hasOwnProperty.call(inst[name].dependencies, pkg.name);
      });
      if (dependents.length) {
        notify('無法解除安裝',
          dependents.join('、') + ' 仍相依於 ' + pkg.name);
        status.set('解除安裝被相依關係阻擋');
        return;
      }
      busy = true;
      doUninstall(pkg.name, showProgress).then(function () {
        showProgress('✓ ' + pkg.name + ' 已解除安裝', 1);
        hideProgress();
        busy = false;
        notify('套件已解除安裝', pkg.name);
        status.set('已解除安裝 ' + pkg.name, nowTime());
        renderList(); renderDetail(); renderInstalled(); renderLockfile();
      }, function (e) {
        showProgress('✗ 解除安裝失敗：' + (e.message || e), 1);
        hideProgress();
        busy = false;
      });
    }
    search.addEventListener('input', debounce(renderList, 120));
    sortSel.addEventListener('change', renderList);
    tagSel.addEventListener('change', renderList);

    /* ---------- Installed pane ---------- */
    var instPane = tabs.panes.installed;
    var instBar = el('div', 'l2-toolbar', null, instPane);
    btn('🔄 重新整理', instBar, function () { renderInstalled(); renderList(); });
    btn('⬆ 全部更新', instBar, function () {
      var inst = installed();
      var outdated = Object.keys(inst).filter(function (name) {
        return byName[name] && cmpSemver(inst[name].version, byName[name].version) < 0;
      });
      if (!outdated.length) {
        notify('無需更新', '所有已安裝套件皆為最新版');
        return;
      }
      var chain = Promise.resolve();
      outdated.forEach(function (name) {
        chain = chain.then(function () {
          return doInstall(catalog, name, byName[name].version, showProgress);
        });
      });
      chain.then(function () {
        showProgress('✓ 全部更新完成', 1);
        hideProgress();
        renderInstalled(); renderList(); renderDetail(); renderLockfile();
        status.set('已更新 ' + outdated.length + ' 個套件', nowTime());
      }, function (e) {
        showProgress('✗ 更新失敗：' + (e.message || e), 1);
        hideProgress();
      });
    });
    var instSummary = el('span', 'l2-dim', '', instBar);
    var instList = el('div', 'l2-pkg-list', null, instPane);
    function renderInstalled() {
      var inst = installed();
      var names = Object.keys(inst).sort();
      var outdatedCount = names.filter(function (name) {
        return byName[name] && cmpSemver(inst[name].version, byName[name].version) < 0;
      }).length;
      instSummary.textContent = '共 ' + names.length + ' 個已安裝' +
        (outdatedCount ? '，' + outdatedCount + ' 個有新版' : '');
      instList.innerHTML = '';
      if (!names.length) {
        emptyNote(instList, '尚未安裝任何套件。到「目錄」分頁挑一個安裝吧。');
        return;
      }
      names.forEach(function (name) {
        var pkg = byName[name];
        var row = el('div', 'l2-pkg-row', null, instList);
        var top = el('div', 'l2-pkg-row-top', null, row);
        el('span', 'l2-pkg-name', name, top);
        badge(top, inst[name].version, 'l2-badge-ok');
        if (pkg && cmpSemver(inst[name].version, pkg.version) < 0) {
          badge(top, '有新版 ' + pkg.version, 'l2-badge-warn');
        }
        if (!pkg) badge(top, '目錄中不存在', 'l2-badge-err');
        el('div', 'l2-pkg-desc',
          pkg ? pkg.description : '（此套件不在目前目錄中）', row);
        var actions = el('div', 'l2-card-actions', null, row);
        if (pkg) {
          btn('查看詳情', actions, function () {
            selected = pkg;
            tabs.show('catalog');
            renderList(); renderDetail();
          });
          if (cmpSemver(inst[name].version, pkg.version) < 0) {
            btn('⬆ 更新', actions, function () { doInstallUI(pkg, pkg.version); },
              '', 'l2-primary');
          }
          btn('🗑️ 解除安裝', actions, function () { doUninstallUI(pkg); });
        } else {
          btn('🗑️ 移除紀錄', actions, function () {
            doUninstall(name, showProgress).then(function () {
              hideProgress();
              renderInstalled(); renderLockfile();
            });
          });
        }
        el('div', 'l2-pkg-meta', '來源：' + (inst[name].resolved || '—') +
          ' · 位置：' + PKG_DIR + '/' + name, row);
      });
    }

    /* ---------- Lockfile pane ---------- */
    var lockPane = tabs.panes.lockfile;
    var lockBar = el('div', 'l2-toolbar', null, lockPane);
    btn('🔄 重新讀取', lockBar, renderLockfile);
    btn('複製鎖定檔', lockBar, function () {
      copyText(lockOut.textContent, '鎖定檔');
    });
    el('span', 'l2-dim', LOCK_PATH, lockBar);
    var lockOut = el('pre', 'l2-output l2-tall', '', lockPane);
    var lockSummary = el('div', 'l2-report', null, lockPane);
    function renderLockfile() {
      var lock = readLockfile();
      lockOut.textContent = JSON.stringify(lock, null, 2);
      var names = Object.keys(lock.packages);
      lockSummary.innerHTML = '';
      el('div', 'l2-dim',
        '鎖定 ' + names.length + ' 個套件 · 格式版本 ' + lock.version +
        ' · ' + lock.generatedBy, lockSummary);
      if (names.length) {
        var table = el('table', 'l2-table', null, lockSummary);
        var hr = el('tr', null, null, el('thead', null, null, table));
        ['套件', '鎖定版本', '解析來源', 'VFS 中存在'].forEach(function (h) {
          el('th', null, h, hr);
        });
        var tbody = el('tbody', null, null, table);
        names.sort().forEach(function (name) {
          var tr = el('tr', null, null, tbody);
          el('td', 'l2-mono', name, tr);
          el('td', null, lock.packages[name].version, tr);
          el('td', 'l2-mono l2-dim', lock.packages[name].resolved || '—', tr);
          el('td', null,
            fsExists(PKG_DIR + '/' + name + '/package.json') ? '✓' : '—', tr);
        });
      }
    }

    /* ---------- Module graph pane ---------- */
    buildGraphPane(tabs.panes.graph, status);

    /* ---------- Semver pane ---------- */
    buildSemverPane(tabs.panes.semver, status);

    renderList();
    if (args && args.package && byName[args.package]) {
      selected = byName[args.package];
      renderList();
    } else if (catalog.length) {
      selected = catalog[0];
      renderList();
    }
    renderDetail();
    renderInstalled();
    renderLockfile();
    status.set('目錄共 ' + catalog.length + ' 個套件（示意 registry）',
      '已安裝 ' + Object.keys(installed()).length + ' 個');
  }

  function buildGraphPane(pane, status) {
    el('p', 'l2-dim',
      '輸入 VFS 中的進入點檔案路徑，解析 import / require 關係並繪出相依樹；' +
      '或載入示意圖查看循環警告。', pane);
    var bar = el('div', 'l2-toolbar', null, pane);
    var entry = textInput(bar, 'l2-grow', '進入點路徑，例如 /home/user/main.kv',
      HOME + '/main.kv');
    btn('🕸️ 分析', bar, function () {
      var path = entry.value.trim();
      if (!path) return;
      if (!fsExists(path)) {
        renderGraph(buildModuleGraph(path), true);
        status.set('進入點不存在：' + path);
        return;
      }
      renderGraph(buildModuleGraph(path), false);
    }, '', 'l2-primary');
    btn('載入示意圖', bar, function () { renderGraph(DEMO_GRAPH, false); });
    btn('建立示意專案到 VFS', bar, function () {
      try {
        fsWrite(HOME + '/demo-app/main.kv',
          'import { render } from "./ui";\nimport { load } from "./data";\nprint("demo");\n');
        fsWrite(HOME + '/demo-app/ui.kv',
          'import { fmt } from "./util";\nexport fn render() { return fmt("ui"); }\n');
        fsWrite(HOME + '/demo-app/data.kv',
          'import { fmt } from "./util";\nimport { get } from "./cache";\nexport fn load() { return get(); }\n');
        fsWrite(HOME + '/demo-app/cache.kv',
          'import { load } from "./data";\nexport fn get() { return load; }\n');
        fsWrite(HOME + '/demo-app/util.kv',
          'export fn fmt(s) { return s; }\n');
        entry.value = HOME + '/demo-app/main.kv';
        notify('示意專案已建立', HOME + '/demo-app/');
        renderGraph(buildModuleGraph(entry.value), false);
      } catch (e) {
        notify('建立失敗', e.message || String(e));
      }
    });
    var out = el('div', 'l2-graph-out', null, pane);
    function renderGraph(graph, entryMissing) {
      out.innerHTML = '';
      var nodeNames = Object.keys(graph.nodes);
      var summary = el('div', 'l2-toolbar', null, out);
      badge(summary, '節點 ' + nodeNames.length);
      badge(summary, '邊 ' + graph.edges.length);
      if (graph.cycles.length) {
        badge(summary, '⚠️ 循環 ' + graph.cycles.length + ' 處', 'l2-badge-err');
      } else {
        badge(summary, '✓ 無循環', 'l2-badge-ok');
      }
      var missing = nodeNames.filter(function (n) { return !graph.nodes[n].exists; });
      if (missing.length) badge(summary, '缺失 ' + missing.length + ' 個', 'l2-badge-warn');
      if (entryMissing) {
        emptyNote(out, '進入點檔案不存在。可用「建立示意專案到 VFS」產生範例，或改用「載入示意圖」。');
      }
      graph.cycles.forEach(function (cycle) {
        var warn = el('div', 'l2-note l2-note-err', null, out);
        warn.textContent = '⚠️ 循環相依：' + cycle.join(' → ');
      });
      el('div', 'l2-col-label', '相依樹（自進入點展開）', out);
      var treeHost = el('div', 'l2-graph-tree', null, out);
      renderTreeNode(graph, graph.entry, treeHost, []);
      el('div', 'l2-col-label', '所有邊', out);
      if (!graph.edges.length) emptyNote(out, '（沒有 import / require 關係）');
      else {
        var table = el('table', 'l2-table', null, out);
        var hr = el('tr', null, null, el('thead', null, null, table));
        ['來源', '引用寫法', '解析目標'].forEach(function (h) { el('th', null, h, hr); });
        var tbody = el('tbody', null, null, table);
        graph.edges.forEach(function (e) {
          var tr = el('tr', null, null, tbody);
          el('td', 'l2-mono', e.from, tr);
          el('td', 'l2-mono', e.spec, tr);
          el('td', 'l2-mono', e.to, tr);
        });
      }
      status.set('模組圖：' + nodeNames.length + ' 節點、' + graph.edges.length +
        ' 邊' + (graph.cycles.length ? '、⚠️ 有循環' : ''));
    }
    function renderTreeNode(graph, path, parent, trail) {
      var node = graph.nodes[path];
      var row = el('div', 'l2-graph-node', null, parent);
      row.style.marginLeft = (trail.length * 18) + 'px';
      var label = el('span', 'l2-mono', path, row);
      if (node && !node.exists) badge(row, '不存在', 'l2-badge-warn');
      if (trail.indexOf(path) !== -1) {
        badge(row, '↩ 循環，停止展開', 'l2-badge-err');
        return;
      }
      if (!node) return;
      node.deps.forEach(function (dep) {
        renderTreeNode(graph, dep, parent, trail.concat(path));
      });
      void label;
    }
    renderGraph(DEMO_GRAPH, false);
  }

  function buildSemverPane(pane, status) {
    el('p', 'l2-dim',
      '輸入版本與範圍，即時判斷是否符合。支援 ^、~、比較運算子、x 萬用字元、' +
      '連字號範圍與 ||。', pane);
    var grid = el('div', 'l2-form-grid', null, pane);
    el('label', 'l2-form-label', '版本', grid);
    var verInput = textInput(grid, '', '例如 1.4.2', '1.4.2');
    el('label', 'l2-form-label', '範圍', grid);
    var rangeInput = textInput(grid, '', '例如 ^1.2.0', '^1.2.0');
    el('label', 'l2-form-label', '比較版本', grid);
    var cmpInput = textInput(grid, '', '例如 1.5.0', '1.5.0');
    var verdict = el('div', 'l2-verdict', '', pane);
    var detail = el('div', 'l2-kv-list', null, pane);
    el('div', 'l2-col-label', '版本遞增（bump）', pane);
    var bumpRow = el('div', 'l2-toolbar', null, pane);
    ['major', 'minor', 'patch', 'prerelease'].forEach(function (kind) {
      btn(kind, bumpRow, function () {
        var next = bumpSemver(verInput.value.trim(), kind);
        if (next) {
          verInput.value = next;
          update();
        }
      });
    });
    el('div', 'l2-col-label', '常見範圍速查（以目前版本即時判斷）', pane);
    var presetHost = el('div', null, pane);
    var PRESETS = ['*', '^1.0.0', '~1.4.0', '>=1.0.0 <2.0.0', '1.x', '1.4.x',
      '=1.4.2', '>1.4.2', '<=1.4.2', '1.2.0 - 1.6.0', '^0.2.0', '^2.0.0 || ^1.0.0'];
    function update() {
      var version = verInput.value.trim();
      var range = rangeInput.value.trim();
      var parsed = parseSemver(version);
      detail.innerHTML = '';
      if (!parsed) {
        verdict.className = 'l2-verdict l2-verdict-bad';
        verdict.textContent = '✗ 版本格式不合法（需為 major.minor.patch，例如 1.4.2）';
        presetHost.innerHTML = '';
        return;
      }
      var ok = satisfies(version, range);
      verdict.className = 'l2-verdict ' + (ok ? 'l2-verdict-ok' : 'l2-verdict-bad');
      verdict.textContent = ok
        ? '✓ ' + version + ' 符合範圍 ' + (range || '*')
        : '✗ ' + version + ' 不符合範圍 ' + (range || '*');
      [['major', parsed.major], ['minor', parsed.minor], ['patch', parsed.patch],
       ['prerelease', parsed.pre.length ? parsed.pre.join('.') : '（無）']
      ].forEach(function (kv) {
        var row = el('div', 'l2-kv', null, detail);
        el('span', 'l2-kv-key', kv[0], row);
        el('span', 'l2-kv-val-plain', String(kv[1]), row);
      });
      var other = cmpInput.value.trim();
      if (parseSemver(other)) {
        var c = cmpSemver(version, other);
        var row2 = el('div', 'l2-kv', null, detail);
        el('span', 'l2-kv-key', '與 ' + other + ' 比較', row2);
        el('span', 'l2-kv-val-plain',
          c === 0 ? '相等' : c > 0 ? version + ' 較新' : other + ' 較新', row2);
      }
      presetHost.innerHTML = '';
      var table = el('table', 'l2-table', null, presetHost);
      var hr = el('tr', null, null, el('thead', null, null, table));
      ['範圍', '意義', version + ' 是否符合'].forEach(function (h) {
        el('th', null, h, hr);
      });
      var meanings = {
        '*': '任意版本', '^1.0.0': '相容更新（<2.0.0）', '~1.4.0': '修訂更新（<1.5.0）',
        '>=1.0.0 <2.0.0': '區間', '1.x': '1 的任意次版', '1.4.x': '1.4 的任意修訂',
        '=1.4.2': '恰好此版', '>1.4.2': '比此版新', '<=1.4.2': '不比此版新',
        '1.2.0 - 1.6.0': '連字號區間', '^0.2.0': '0.x 相容（<0.3.0）',
        '^2.0.0 || ^1.0.0': '兩者擇一'
      };
      var tbody = el('tbody', null, null, table);
      PRESETS.forEach(function (preset) {
        var tr = el('tr', 'l2-clickable', null, tbody);
        el('td', 'l2-mono', preset, tr);
        el('td', null, meanings[preset] || '', tr);
        var cell = el('td', null, null, tr);
        var yes = satisfies(version, preset);
        badge(cell, yes ? '✓ 符合' : '✗ 不符', yes ? 'l2-badge-ok' : 'l2-badge-err');
        tr.title = '點按套用此範圍';
        tr.addEventListener('click', function () {
          rangeInput.value = preset;
          update();
        });
      });
      status.set('Semver：' + version + (ok ? ' ✓ 符合 ' : ' ✗ 不符 ') + range);
    }
    [verInput, rangeInput, cmpInput].forEach(function (input) {
      input.addEventListener('input', debounce(update, 80));
    });
    update();
  }

  /* ================================================================ */
  /* App 3: Regex 遊樂場                                                */
  /* ================================================================ */

  var PATTERN_LIBRARY = [
    { name: '電子郵件', pattern: '[\\w.+-]+@[\\w-]+\\.[\\w.]+', flags: 'gi',
      sample: '聯絡 alice@example.com 或 bob.smith+tag@mail.example.org',
      note: '示意格式，未涵蓋所有合法郵件規則' },
    { name: '台灣手機（示意）', pattern: '09\\d{2}-?\\d{3}-?\\d{3}', flags: 'g',
      sample: '電話 0912-345-678，備用 0987654321',
      note: '僅示意號碼格式，不驗證真實配號' },
    { name: '身分證字號格式（示意）', pattern: '[A-Z][12]\\d{8}', flags: 'g',
      sample: '範例 A123456789 與 B287654321（皆為虛構示意）',
      note: '僅示意格式，不做檢查碼驗證，請勿輸入真實證號' },
    { name: 'URL', pattern: 'https?://[^\\s/$.?#][^\\s]*', flags: 'gi',
      sample: '見 https://whiskyboss.github.io/whiskyboss-everything/ 與 http://example.com/a?b=1',
      note: '示意擷取，尾端標點可能被包含' },
    { name: '日期 YYYY-MM-DD', pattern: '(\\d{4})-(\\d{2})-(\\d{2})', flags: 'g',
      sample: '活動 2026-12-15 至 2026-12-20，報名截止 2026-12-01',
      note: '擷取年月日三個群組' },
    { name: '時間 HH:MM', pattern: '([01]\\d|2[0-3]):([0-5]\\d)', flags: 'g',
      sample: '會議 09:30 開始，午餐 12:00，結束 17:45',
      note: '24 小時制示意' },
    { name: 'IPv4 位址（示意）', pattern: '\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b', flags: 'g',
      sample: '伺服器 192.168.1.1 與 10.0.0.255，錯誤範例 999.1.1.1 也會被抓到',
      note: '未驗證每段 ≤255，示意用' },
    { name: 'Hex 色碼', pattern: '#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\\b', flags: 'g',
      sample: '主色 #9bc53d，背景 #1a1d23，強調 #f80',
      note: '3 或 6 位十六進位色碼' },
    { name: '中文詞彙（示意）', pattern: '[\\u4e00-\\u9fff]{2,}', flags: 'g',
      sample: 'WhiskyBoss 威士忌來自台灣宜蘭，風味豐富',
      note: '連續兩個以上漢字' },
    { name: '金額數字', pattern: '\\d{1,3}(?:,\\d{3})*(?:\\.\\d+)?', flags: 'g',
      sample: '售價 1,299 元，特價 999.5 元，總計 12,345,678',
      note: '含千分位逗號的數字' },
    { name: 'Hashtag', pattern: '#[\\w\\u4e00-\\u9fff]+', flags: 'g',
      sample: '今天喝 #威士忌 配 #kavalan 與 #taiwan_whisky',
      note: '支援中文標籤' },
    { name: '重複字（反向引用）', pattern: '(.)\\1+', flags: 'g',
      sample: '好好吃飯、慢慢來、aaabbbccc',
      note: '示範 \\1 反向引用' }
  ];
  var CHEAT_SHEET = [
    ['.', '任意字元（不含換行）'], ['\\d / \\D', '數字 / 非數字'],
    ['\\w / \\W', '單字字元 / 非單字字元'], ['\\s / \\S', '空白 / 非空白'],
    ['^ / $', '開頭 / 結尾（m 旗標時為行首行尾）'], ['\\b', '單字邊界'],
    ['* / + / ?', '0 次以上 / 1 次以上 / 0 或 1 次'],
    ['{n} / {n,} / {n,m}', '恰好 n / 至少 n / n 到 m 次'],
    ['*? / +?', '懶惰（盡量少）量詞'], ['[abc] / [^abc]', '字元集 / 排除字元集'],
    ['[a-z]', '字元範圍'], ['(abc)', '擷取群組'],
    ['(?:abc)', '非擷取群組'], ['(?<name>abc)', '命名群組'],
    ['a|b', 'a 或 b'], ['(?=...) / (?!...)', '正向 / 負向先行斷言'],
    ['(?<=...) / (?<!...)', '正向 / 負向後行斷言'],
    ['\\1 / \\k<name>', '反向引用'], ['$& / $1', '取代時引用整體 / 群組'],
    ['旗標 g i m s u y', '全域 / 忽略大小寫 / 多行 / dotAll / Unicode / sticky']
  ];

  function openRegex(args, win) {
    var root = rootOf(win, 'l2-regex');
    header(root, '🔍', 'Regex 遊樂場',
      '即時符合標示 · 群組表 · 樣式解說 · 取代預覽 · 常用樣式庫');
    if (!sub('regex')) {
      var noteHost = el('div', null, null, root);
      moduleNote(noteHost, 'Regex 模組（KOS.lang2.regex）');
    }
    var status = statusBar(root);
    root.appendChild(root.querySelector('.l2-status'));

    var patternRow = el('div', 'l2-regex-row', null, root);
    el('span', 'l2-regex-slash', '/', patternRow);
    var patternInput = textInput(patternRow, 'l2-grow l2-mono',
      '輸入正規表達式，例如 (\\d{4})-(\\d{2})-(\\d{2})',
      (args && args.pattern) || '(\\d{4})-(\\d{2})-(\\d{2})');
    el('span', 'l2-regex-slash', '/', patternRow);
    var flagBoxes = {};
    var flagWrap = el('div', 'l2-flags', null, patternRow);
    ['g', 'i', 'm', 's', 'u', 'y'].forEach(function (flag) {
      var label = el('label', 'l2-flag', null, flagWrap);
      var box = el('input', null, null, label);
      box.type = 'checkbox';
      box.checked = flag === 'g';
      label.appendChild(document.createTextNode(flag));
      label.title = {
        g: 'global：找全部符合', i: 'ignoreCase：忽略大小寫',
        m: 'multiline：^$ 對每行生效', s: 'dotAll：. 也符合換行',
        u: 'unicode：Unicode 模式', y: 'sticky：自 lastIndex 起黏著符合'
      }[flag];
      flagBoxes[flag] = box;
      box.addEventListener('change', update);
    });
    var warnBox = el('div', null, null, root);
    var errBox = el('div', null, null, root);

    var split = el('div', 'l2-split l2-split-wide', null, root);
    var left = el('div', 'l2-split-col', null, split);
    el('div', 'l2-col-label', '測試字串', left);
    var testInput = textArea(left, 'l2-tall', '輸入測試文字…', 8);
    testInput.value = (args && args.text) ||
      '活動日期 2026-12-15，截止 2026-12-01，慶功宴 2027-01-09。';
    el('div', 'l2-col-label', '符合標示', left);
    var highlight = el('div', 'l2-highlight', null, left);
    el('div', 'l2-col-label', '取代預覽', left);
    var replaceRow = el('div', 'l2-toolbar', null, left);
    var replaceInput = textInput(replaceRow, 'l2-grow l2-mono',
      '取代字串（可用 $1、$&）', '$1/$2/$3');
    btn('套用到測試字串', replaceRow, function () {
      var built = buildRegex();
      if (!built) return;
      testInput.value = testInput.value.replace(built.re, replaceInput.value);
      update();
    });
    var replaceOut = el('pre', 'l2-output', '', left);

    var right = el('div', 'l2-split-col', null, split);
    var tabs = makeTabs(right, [
      { id: 'matches', label: '符合與群組' },
      { id: 'explain', label: '樣式解說' },
      { id: 'library', label: '常用樣式庫' },
      { id: 'cheat', label: '速查表' }
    ]);
    var matchesHost = el('div', null, null, tabs.panes.matches);
    var explainHost = el('div', null, null, tabs.panes.explain);
    buildLibrary(tabs.panes.library);
    buildCheat(tabs.panes.cheat);

    var actionBar = el('div', 'l2-toolbar', null, root);
    btn('複製 JS 字面值', actionBar, function () {
      copyText('/' + patternInput.value + '/' + currentFlags(), 'Regex 字面值');
    });
    btn('💾 存樣式到 VFS', actionBar, function () {
      var path = HOME + '/regex-pattern.txt';
      try {
        fsWrite(path, '/' + patternInput.value + '/' + currentFlags() + '\n');
        notify('已儲存', path);
      } catch (e) { notify('儲存失敗', e.message || String(e)); }
    });
    btn('在 REPL 開啟', actionBar, function () {
      try {
        if (KOS.openApp) {
          KOS.openApp('lang2-repl', {
            mode: 'regex',
            code: '/' + patternInput.value + '/' + currentFlags() +
              ' :: ' + testInput.value.split('\n')[0],
            run: true
          });
        } else notify('無法開啟', 'KOS.openApp 尚未載入');
      } catch (e) { notify('開啟失敗', e.message || String(e)); }
    });
    root.appendChild(root.querySelector('.l2-status'));

    function currentFlags() {
      return Object.keys(flagBoxes).filter(function (f) {
        return flagBoxes[f].checked;
      }).join('');
    }
    function buildRegex() {
      var pattern = patternInput.value;
      var flags = currentFlags();
      errBox.innerHTML = '';
      if (!pattern) return null;
      var warnings = catastrophicRisk(pattern);
      warnBox.innerHTML = '';
      warnings.forEach(function (w) {
        var n = el('div', 'l2-note l2-note-warn', null, warnBox);
        n.textContent = '⚠️ 災難性回溯風險：' + w +
          '（步數上限保護：測試字串超過 2,000 字元時將拒絕執行）';
      });
      if (warnings.length && testInput.value.length > 2000) {
        var blocked = el('div', 'l2-note l2-note-err', null, errBox);
        blocked.textContent = '✗ 已拒絕執行：高風險樣式 + 長測試字串，請縮短文字或改寫樣式。';
        return null;
      }
      try {
        return { re: new RegExp(pattern, flags), pattern: pattern, flags: flags };
      } catch (e) {
        var err = el('div', 'l2-note l2-note-err', null, errBox);
        err.textContent = '✗ Regex 語法錯誤：' + e.message;
        return null;
      }
    }
    function collectMatches(re, text) {
      var found = [], guard = 0;
      if (!re.global && !re.sticky) {
        var single = re.exec(text);
        return single ? [single] : [];
      }
      var m;
      re.lastIndex = 0;
      while ((m = re.exec(text)) !== null && guard++ < 5000) {
        found.push(m);
        if (m[0] === '') re.lastIndex++;
        if (re.sticky && guard > 0 && m.index > text.length) break;
      }
      return found;
    }
    function renderHighlight(text, found) {
      if (!found.length) {
        highlight.textContent = text || '（尚無測試字串）';
        return;
      }
      var html = '', cursor = 0;
      found.forEach(function (m, i) {
        if (m.index < cursor) return;
        html += esc(text.slice(cursor, m.index));
        html += '<mark class="l2-mark l2-mark-' + (i % 2) + '" title="#' +
          (i + 1) + ' [' + m.index + '..' + (m.index + m[0].length) + ')">' +
          esc(m[0] === '' ? '∅' : m[0]) + '</mark>';
        cursor = m.index + m[0].length;
      });
      html += esc(text.slice(cursor));
      highlight.innerHTML = html || '（空字串）';
    }
    function renderMatches(found) {
      matchesHost.innerHTML = '';
      if (!found.length) {
        emptyNote(matchesHost, '沒有符合。調整樣式或測試字串試試。');
        return;
      }
      el('div', 'l2-dim', '共 ' + found.length + ' 處符合' +
        (found.length > 100 ? '（僅顯示前 100 處）' : ''), matchesHost);
      var table = el('table', 'l2-table', null, matchesHost);
      var hr = el('tr', null, null, el('thead', null, null, table));
      ['#', '符合內容', '範圍', '群組'].forEach(function (h) { el('th', null, h, hr); });
      var tbody = el('tbody', null, null, table);
      found.slice(0, 100).forEach(function (m, i) {
        var tr = el('tr', null, null, tbody);
        el('td', null, String(i + 1), tr);
        el('td', 'l2-mono', m[0] === '' ? '∅（空）' : m[0], tr);
        el('td', 'l2-dim', m.index + '..' + (m.index + m[0].length), tr);
        var cell = el('td', null, null, tr);
        var parts = [];
        for (var g = 1; g < m.length; g++) {
          parts.push('$' + g + '=' + (m[g] === undefined ? '∅' : JSON.stringify(m[g])));
        }
        if (m.groups) {
          Object.keys(m.groups).forEach(function (name) {
            parts.push(name + '=' +
              (m.groups[name] === undefined ? '∅' : JSON.stringify(m.groups[name])));
          });
        }
        cell.textContent = parts.length ? parts.join('  ') : '—';
        cell.className = 'l2-mono';
      });
    }
    function renderExplain(pattern, flags) {
      explainHost.innerHTML = '';
      if (!pattern) { emptyNote(explainHost, '輸入樣式後自動解說。'); return; }
      var rows = explainRegex(pattern, flags);
      var table = el('table', 'l2-table', null, explainHost);
      var hr = el('tr', null, null, el('thead', null, null, table));
      ['片段', '意義'].forEach(function (h) { el('th', null, h, hr); });
      var tbody = el('tbody', null, null, table);
      rows.forEach(function (r) {
        var tr = el('tr', null, null, tbody);
        el('td', 'l2-mono l2-token', r.token || '·', tr);
        el('td', null, r.desc, tr);
      });
      if (flags) {
        el('div', 'l2-dim', '旗標：' + flags.split('').map(function (f) {
          return f + '（' + {
            g: '全域', i: '忽略大小寫', m: '多行', s: 'dotAll',
            u: 'Unicode', y: 'sticky'
          }[f] + '）';
        }).join('、'), explainHost);
      }
    }
    function update() {
      var built = buildRegex();
      var text = testInput.value;
      if (!built) {
        highlight.textContent = text;
        matchesHost.innerHTML = '';
        emptyNote(matchesHost, patternInput.value ? '樣式有誤，修正後自動更新。' : '輸入樣式開始。');
        renderExplain(patternInput.value, currentFlags());
        replaceOut.textContent = '';
        status.set('等待有效樣式');
        return;
      }
      var started = performance.now();
      var found = collectMatches(built.re, text);
      var ms = performance.now() - started;
      renderHighlight(text, found);
      renderMatches(found);
      renderExplain(built.pattern, built.flags);
      try {
        var fresh = new RegExp(built.pattern, built.flags);
        replaceOut.textContent = text.replace(fresh, replaceInput.value);
      } catch (e) {
        replaceOut.textContent = '✗ 取代失敗：' + e.message;
      }
      status.set(found.length + ' 處符合',
        '執行 ' + ms.toFixed(2) + ' ms · 測試字串 ' + text.length + ' 字元');
      if (ms > 100) {
        var slow = el('div', 'l2-note l2-note-warn', null, warnBox);
        slow.textContent = '⚠️ 本次符合耗時 ' + ms.toFixed(0) +
          ' ms，樣式可能有效能問題（回溯過多）。';
      }
    }
    function buildLibrary(pane) {
      el('p', 'l2-dim', '點按載入樣式與範例文字。標示「示意」者僅示範格式，未做完整驗證。', pane);
      var list = el('div', 'l2-cards', null, pane);
      PATTERN_LIBRARY.forEach(function (item) {
        var card = el('div', 'l2-card', null, list);
        var head = el('div', 'l2-card-head', null, card);
        el('span', 'l2-card-title', item.name, head);
        badge(head, '/' + item.flags);
        var code = el('pre', 'l2-card-code', '/' + item.pattern + '/' + item.flags, card);
        void code;
        el('div', 'l2-card-desc', item.note, card);
        var actions = el('div', 'l2-card-actions', null, card);
        btn('載入', actions, function () {
          patternInput.value = item.pattern;
          Object.keys(flagBoxes).forEach(function (f) {
            flagBoxes[f].checked = item.flags.indexOf(f) !== -1;
          });
          testInput.value = item.sample;
          tabs.show('matches');
          update();
          status.set('已載入樣式庫：' + item.name);
        }, '', 'l2-primary');
        btn('複製樣式', actions, function () {
          copyText('/' + item.pattern + '/' + item.flags, item.name + ' 樣式');
        });
      });
    }
    function buildCheat(pane) {
      var table = el('table', 'l2-table', null, pane);
      var hr = el('tr', null, null, el('thead', null, null, table));
      ['寫法', '意義'].forEach(function (h) { el('th', null, h, hr); });
      var tbody = el('tbody', null, null, table);
      CHEAT_SHEET.forEach(function (row) {
        var tr = el('tr', null, null, tbody);
        el('td', 'l2-mono l2-token', row[0], tr);
        el('td', null, row[1], tr);
      });
    }
    var debounced = debounce(update, 120);
    patternInput.addEventListener('input', debounced);
    testInput.addEventListener('input', debounced);
    replaceInput.addEventListener('input', debounced);
    update();
    setTimeout(function () { patternInput.focus(); }, 0);
  }

  /* ================================================================ */
  /* Registration (guarded: headless load must not throw)              */
  /* ================================================================ */

  KOS.lang2UI = {
    version: '2.0.0',
    apps: ['lang2-repl', 'lang2-packages', 'lang2-regex'],
    /* exposed for tests / sibling integration */
    _internals: {
      sha256Hex: sha256Hex,
      md5Hex: md5Hex,
      b64Encode: b64Encode,
      b64Decode: b64Decode,
      huffmanStats: huffmanStats,
      parseSemver: parseSemver,
      cmpSemver: cmpSemver,
      satisfies: satisfiesLocal,
      bumpSemver: bumpSemver,
      explainRegex: explainRegexLocal,
      catastrophicRisk: catastrophicRisk,
      formatCode: formatCodeLocal,
      lintCode: lintCodeLocal,
      transpile: transpileLocal,
      parsers: PARSERS_LOCAL,
      parseImports: parseImports,
      buildModuleGraph: buildModuleGraph,
      normalizeExamples: normalizeExamples,
      packageCatalog: packageCatalog,
      installPlan: installPlan,
      makeLocalLispSession: makeLocalLispSession,
      safeCalc: safeCalc,
      highlightCode: highlightCode
    }
  };

  if (typeof document !== 'undefined' && KOS.registerApp) {
    KOS.registerApp({
      id: 'lang2-repl',
      name: 'WhiskyBoss Lang 2.0 REPL',
      icon: '💻',
      category: '開發工具',
      width: 920,
      height: 640,
      open: openRepl
    });
    KOS.registerApp({
      id: 'lang2-packages',
      name: '套件管理',
      icon: '📦',
      category: '開發工具',
      width: 960,
      height: 640,
      open: openPackages
    });
    KOS.registerApp({
      id: 'lang2-regex',
      name: 'Regex 遊樂場',
      icon: '🔍',
      category: '開發工具',
      width: 960,
      height: 640,
      open: openRegex
    });
  }
})();
