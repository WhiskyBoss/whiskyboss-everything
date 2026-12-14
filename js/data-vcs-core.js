/* WhiskyBoss Everything — data-vcs-core.js
 * 從零實作的 git-like 版本控制核心：內容定址物件庫（blob/tree/commit）、
 * 分支/標籤/HEAD、index 暫存區、工作樹、三方合併、blame、stash、
 * reset/revert/cherry-pick、遠端模擬（push/pull/clone）、gc/fsck、
 * 與 KOS.fs (VFS) 同步。純 JS SHA-256，零相依。
 * 差異演算法優先使用 KOS.data.diff（執行期查詢），不存在時用內建備援。
 */
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  KOS.data = KOS.data || {};

  var VERSION = '1.0.0';
  var FORMAT = 'kavalan-vcs';
  var DEFAULT_BRANCH = 'main';
  var DEFAULT_AUTHOR = { name: 'WhiskyBoss User', email: 'user@kavalan.local' };

  /* ================================================================
   * 錯誤與通用工具
   * ================================================================ */

  function vcsError(code, message) {
    var err = new Error(message);
    err.code = code;
    err.isVcsError = true;
    return err;
  }
  function einval(message) { return vcsError('EINVAL', message); }
  function enoent(message) { return vcsError('ENOENT', message); }
  function eexist(message) { return vcsError('EEXIST', message); }
  function econfl(message) { return vcsError('ECONFLICT', message); }

  function has(obj, key) {
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  }
  function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }
  function clone(v) {
    if (v === null || v === undefined) return v;
    return JSON.parse(JSON.stringify(v));
  }
  function sortedKeys(obj) {
    return Object.keys(obj || {}).sort();
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function shortHash(hash, len) {
    if (!hash) return '';
    return String(hash).slice(0, len || 7);
  }
  function isHashLike(s) {
    return typeof s === 'string' && /^[0-9a-f]{4,64}$/i.test(s);
  }
  function clampInt(v, lo, hi, fallback) {
    var n = Math.floor(Number(v));
    if (!isFinite(n)) return fallback;
    if (n < lo) return lo;
    if (n > hi) return hi;
    return n;
  }
  function formatTime(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return String(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  function formatAuthor(author) {
    if (!author) return '';
    if (typeof author === 'string') return author;
    return (author.name || '') + ' <' + (author.email || '') + '>';
  }
  // 解析 "Name <email>" / {name,email} / undefined（用預設）為作者物件。
  function parseAuthor(author, fallback) {
    var base = fallback || DEFAULT_AUTHOR;
    if (!author) return { name: base.name, email: base.email };
    if (typeof author === 'string') {
      var m = /^\s*(.*?)\s*<\s*([^<>]*)\s*>\s*$/.exec(author);
      if (m) return { name: m[1] || base.name, email: m[2] || base.email };
      if (author.indexOf('@') >= 0 && author.indexOf(' ') < 0) {
        return { name: base.name, email: author };
      }
      return { name: author, email: base.email };
    }
    if (isPlainObject(author)) {
      return {
        name: String(author.name || base.name),
        email: String(author.email || base.email)
      };
    }
    throw einval('作者格式不正確，應為 {name, email} 或 "Name <email>"');
  }
  function firstLine(text) {
    var s = String(text || '');
    var idx = s.indexOf('\n');
    return idx < 0 ? s : s.slice(0, idx);
  }
  function byteLengthUtf8(str) {
    return utf8Bytes(String(str)).length;
  }

  /* ================================================================
   * UTF-8 編碼（SHA-256 與位元組長度共用，含 surrogate pair 處理）
   * ================================================================ */

  function utf8Bytes(str) {
    var bytes = [];
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        var next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
          i++;
        } else {
          code = 0xfffd; // 孤立高位代理 -> replacement char
        }
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        code = 0xfffd; // 孤立低位代理
      }
      if (code < 0x80) {
        bytes.push(code);
      } else if (code < 0x800) {
        bytes.push(0xc0 | (code >> 6));
        bytes.push(0x80 | (code & 0x3f));
      } else if (code < 0x10000) {
        bytes.push(0xe0 | (code >> 12));
        bytes.push(0x80 | ((code >> 6) & 0x3f));
        bytes.push(0x80 | (code & 0x3f));
      } else {
        bytes.push(0xf0 | (code >> 18));
        bytes.push(0x80 | ((code >> 12) & 0x3f));
        bytes.push(0x80 | ((code >> 6) & 0x3f));
        bytes.push(0x80 | (code & 0x3f));
      }
    }
    return bytes;
  }

  /* ================================================================
   * SHA-256（純 JS，FIPS 180-4）
   * ================================================================ */

  var SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  var SHA256_H0 = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ];

  function rotr(x, n) {
    return ((x >>> n) | (x << (32 - n))) >>> 0;
  }

  // 輸入字串（以 UTF-8 編碼）或位元組陣列，回傳 64 字元小寫 hex。
  function sha256(input) {
    var bytes = Array.isArray(input) ? input.slice() : utf8Bytes(String(input));
    var bitLenHi = Math.floor(bytes.length / 0x20000000); // length*8 / 2^32
    var bitLenLo = (bytes.length << 3) >>> 0;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    bytes.push((bitLenHi >>> 24) & 0xff, (bitLenHi >>> 16) & 0xff,
      (bitLenHi >>> 8) & 0xff, bitLenHi & 0xff);
    bytes.push((bitLenLo >>> 24) & 0xff, (bitLenLo >>> 16) & 0xff,
      (bitLenLo >>> 8) & 0xff, bitLenLo & 0xff);

    var h = SHA256_H0.slice();
    var w = new Array(64);
    for (var block = 0; block < bytes.length; block += 64) {
      var t;
      for (t = 0; t < 16; t++) {
        var o = block + t * 4;
        w[t] = ((bytes[o] << 24) | (bytes[o + 1] << 16) |
          (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
      }
      for (t = 16; t < 64; t++) {
        var s0 = (rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3)) >>> 0;
        var s1 = (rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10)) >>> 0;
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3];
      var e = h[4], f = h[5], g = h[6], hh = h[7];
      for (t = 0; t < 64; t++) {
        var sum1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
        var ch = ((e & f) ^ (~e & g)) >>> 0;
        var temp1 = (hh + sum1 + ch + SHA256_K[t] + w[t]) >>> 0;
        var sum0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
        var maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        var temp2 = (sum0 + maj) >>> 0;
        hh = g; g = f; f = e;
        e = (d + temp1) >>> 0;
        d = c; c = b; b = a;
        a = (temp1 + temp2) >>> 0;
      }
      h[0] = (h[0] + a) >>> 0;
      h[1] = (h[1] + b) >>> 0;
      h[2] = (h[2] + c) >>> 0;
      h[3] = (h[3] + d) >>> 0;
      h[4] = (h[4] + e) >>> 0;
      h[5] = (h[5] + f) >>> 0;
      h[6] = (h[6] + g) >>> 0;
      h[7] = (h[7] + hh) >>> 0;
    }
    var hex = '';
    for (var i = 0; i < 8; i++) {
      var part = h[i].toString(16);
      while (part.length < 8) part = '0' + part;
      hex += part;
    }
    return hex;
  }

  /* ================================================================
   * 路徑正規化與驗證
   * ================================================================ */

  // 正規化為相對路徑：正斜線、無開頭 ./ 或 /、解析 . 與 ..（不可逃出根目錄）。
  function normalizePath(path) {
    if (path === null || path === undefined) throw einval('路徑不可為空');
    var raw = String(path).replace(/\\/g, '/');
    if (raw.indexOf('\0') >= 0) throw einval('路徑含有非法字元：' + path);
    var parts = raw.split('/');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      if (part === '' || part === '.') continue;
      if (part === '..') {
        if (out.length === 0) throw einval('路徑超出儲存庫根目錄：' + path);
        out.pop();
        continue;
      }
      if (part === '.git' || part === '.kavalan-vcs') {
        throw einval('路徑不可包含保留目錄 ' + part + '：' + path);
      }
      out.push(part);
    }
    if (out.length === 0) throw einval('路徑不可為空：' + path);
    return out.join('/');
  }
  // 寬鬆版：空字串/根目錄回傳 ''（給目錄前綴查詢用）。
  function normalizeDirPrefix(path) {
    if (path === null || path === undefined || path === '' || path === '.' || path === '/') {
      return '';
    }
    return normalizePath(path);
  }
  function pathDirname(path) {
    var idx = path.lastIndexOf('/');
    return idx < 0 ? '' : path.slice(0, idx);
  }
  function pathBasename(path) {
    var idx = path.lastIndexOf('/');
    return idx < 0 ? path : path.slice(idx + 1);
  }
  function pathExtname(path) {
    var base = pathBasename(path);
    var idx = base.lastIndexOf('.');
    return idx <= 0 ? '' : base.slice(idx);
  }
  function isUnderDir(path, dir) {
    if (!dir) return true;
    return path === dir || path.indexOf(dir + '/') === 0;
  }

  // 分支/標籤名稱驗證（仿 git check-ref-format 簡化版）。
  function validateRefName(name, kind) {
    var label = kind || '名稱';
    if (typeof name !== 'string' || name.trim() === '') {
      throw einval(label + '不可為空');
    }
    var n = name.trim();
    if (n !== name) throw einval(label + '前後不可有空白：' + name);
    if (n === 'HEAD') throw einval(label + '不可為 HEAD');
    if (/[\s~^:?*\[\\\x00-\x1f\x7f]/.test(n)) {
      throw einval(label + '含有非法字元：' + name);
    }
    if (n.indexOf('..') >= 0 || n.indexOf('//') >= 0 || n.indexOf('@{') >= 0) {
      throw einval(label + '格式不正確：' + name);
    }
    if (n.charAt(0) === '/' || n.charAt(n.length - 1) === '/' ||
        n.charAt(0) === '.' || n.charAt(n.length - 1) === '.') {
      throw einval(label + '不可由 / 或 . 開頭/結尾：' + name);
    }
    if (/\.lock$/.test(n)) throw einval(label + '不可由 .lock 結尾：' + name);
    var parts = n.split('/');
    for (var i = 0; i < parts.length; i++) {
      if (parts[i] === '' || parts[i].charAt(0) === '.') {
        throw einval(label + '格式不正確：' + name);
      }
    }
    return n;
  }

  /* ================================================================
   * .gitignore 風格比對（glob：* ? **、目錄規則、否定、錨定）
   * ================================================================ */

  function globToRegExp(pattern) {
    var re = '';
    var i = 0;
    while (i < pattern.length) {
      var ch = pattern.charAt(i);
      if (ch === '*') {
        if (pattern.charAt(i + 1) === '*') {
          // ** 跨目錄；**/ 亦可比對零層目錄
          if (pattern.charAt(i + 2) === '/') {
            re += '(?:.*/)?';
            i += 3;
          } else {
            re += '.*';
            i += 2;
          }
        } else {
          re += '[^/]*';
          i++;
        }
      } else if (ch === '?') {
        re += '[^/]';
        i++;
      } else if (ch === '[') {
        var close = pattern.indexOf(']', i + 1);
        if (close < 0) {
          re += '\\[';
          i++;
        } else {
          var cls = pattern.slice(i + 1, close);
          if (cls.charAt(0) === '!') cls = '^' + cls.slice(1);
          re += '[' + cls.replace(/\\/g, '\\\\') + ']';
          i = close + 1;
        }
      } else if ('.+^${}()|\\'.indexOf(ch) >= 0) {
        re += '\\' + ch;
        i++;
      } else {
        re += ch;
        i++;
      }
    }
    return new RegExp('^' + re + '$');
  }

  function parseIgnore(text) {
    var rules = [];
    if (!text) return rules;
    var lines = String(text).split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].replace(/\s+$/, '');
      if (line === '' || line.charAt(0) === '#') continue;
      var negate = false;
      if (line.charAt(0) === '!') {
        negate = true;
        line = line.slice(1);
      } else if (line.indexOf('\\!') === 0 || line.indexOf('\\#') === 0) {
        line = line.slice(1);
      }
      if (line === '') continue;
      var dirOnly = false;
      if (line.charAt(line.length - 1) === '/') {
        dirOnly = true;
        line = line.slice(0, -1);
      }
      var anchored = false;
      if (line.charAt(0) === '/') {
        anchored = true;
        line = line.slice(1);
      } else if (line.indexOf('/') >= 0) {
        anchored = true;
      }
      if (line === '') continue;
      rules.push({
        pattern: line,
        negate: negate,
        dirOnly: dirOnly,
        anchored: anchored,
        regex: globToRegExp(line)
      });
    }
    return rules;
  }

  function matchIgnoreRule(rule, path) {
    // 目錄規則：路徑任一上層目錄符合即忽略其下所有檔案。
    var candidates = [path];
    var dir = pathDirname(path);
    while (dir) {
      candidates.push(dir);
      dir = pathDirname(dir);
    }
    for (var i = 0; i < candidates.length; i++) {
      var cand = candidates[i];
      var isDirCand = cand !== path;
      if (rule.dirOnly && !isDirCand && cand === path) {
        // 檔案本身不符合 dirOnly，但其上層目錄仍可能符合
        continue;
      }
      if (rule.anchored) {
        if (rule.regex.test(cand)) return true;
      } else {
        if (rule.regex.test(pathBasename(cand))) return true;
        if (rule.regex.test(cand)) return true;
      }
    }
    return false;
  }

  function isIgnoredBy(rules, path) {
    var ignored = false;
    for (var i = 0; i < rules.length; i++) {
      if (matchIgnoreRule(rules[i], path)) ignored = !rules[i].negate;
    }
    return ignored;
  }

  /* ================================================================
   * 內建備援 diff（KOS.data.diff 不存在時使用）
   * Myers O(ND) 行差異 + unified diff + diff3 三方合併。
   * ================================================================ */

  // 切行：回傳不含換行符的行陣列；空字串 -> []；結尾換行不產生空行。
  function splitLines(text) {
    if (text === null || text === undefined) return [];
    var s = String(text);
    if (s === '') return [];
    var lines = s.split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    for (var i = 0; i < lines.length; i++) {
      if (lines[i].charAt(lines[i].length - 1) === '\r') {
        lines[i] = lines[i].slice(0, -1);
      }
    }
    return lines;
  }
  function joinLines(lines) {
    if (!lines.length) return '';
    return lines.join('\n') + '\n';
  }
  function hasTrailingNewline(text) {
    return typeof text === 'string' && text.length > 0 &&
      text.charAt(text.length - 1) === '\n';
  }

  // Myers 演算法：回傳編輯操作 [{type:'context'|'add'|'remove', text, oldLine, newLine}]
  // oldLine/newLine 為 1-based 行號（不適用時為 null）。
  function myersDiff(aLines, bLines) {
    var n = aLines.length;
    var m = bLines.length;
    // 先剝除共同前綴/後綴，縮小問題規模。
    var prefix = 0;
    while (prefix < n && prefix < m && aLines[prefix] === bLines[prefix]) prefix++;
    var suffix = 0;
    while (suffix < n - prefix && suffix < m - prefix &&
           aLines[n - 1 - suffix] === bLines[m - 1 - suffix]) suffix++;
    var aMid = aLines.slice(prefix, n - suffix);
    var bMid = bLines.slice(prefix, m - suffix);
    var ops = [];
    var i;
    for (i = 0; i < prefix; i++) {
      ops.push({ type: 'context', text: aLines[i], oldLine: i + 1, newLine: i + 1 });
    }
    var midOps = myersCore(aMid, bMid);
    for (i = 0; i < midOps.length; i++) {
      var op = midOps[i];
      ops.push({
        type: op.type,
        text: op.text,
        oldLine: op.oldLine === null ? null : op.oldLine + prefix,
        newLine: op.newLine === null ? null : op.newLine + prefix
      });
    }
    for (i = 0; i < suffix; i++) {
      var ai = n - suffix + i;
      var bi = m - suffix + i;
      ops.push({ type: 'context', text: aLines[ai], oldLine: ai + 1, newLine: bi + 1 });
    }
    return ops;
  }

  function myersCore(a, b) {
    var n = a.length;
    var m = b.length;
    if (n === 0 && m === 0) return [];
    if (n === 0) {
      return b.map(function (text, idx) {
        return { type: 'add', text: text, oldLine: null, newLine: idx + 1 };
      });
    }
    if (m === 0) {
      return a.map(function (text, idx) {
        return { type: 'remove', text: text, oldLine: idx + 1, newLine: null };
      });
    }
    var max = n + m;
    var offset = max;
    var v = new Array(2 * max + 1).fill(0);
    var trace = [];
    var foundD = -1;
    outer:
    for (var d = 0; d <= max; d++) {
      trace.push(v.slice());
      for (var k = -d; k <= d; k += 2) {
        var x;
        if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
          x = v[offset + k + 1]; // 向下（新增 b 行）
        } else {
          x = v[offset + k - 1] + 1; // 向右（刪除 a 行）
        }
        var y = x - k;
        while (x < n && y < m && a[x] === b[y]) { x++; y++; }
        v[offset + k] = x;
        if (x >= n && y >= m) { foundD = d; break outer; }
      }
    }
    // 回溯 trace 還原路徑
    var ops = [];
    var x2 = n;
    var y2 = m;
    for (var dd = foundD; dd > 0; dd--) {
      var vPrev = trace[dd];
      var k2 = x2 - y2;
      var prevK;
      if (k2 === -dd || (k2 !== dd && vPrev[offset + k2 - 1] < vPrev[offset + k2 + 1])) {
        prevK = k2 + 1;
      } else {
        prevK = k2 - 1;
      }
      var prevX = vPrev[offset + prevK];
      var prevY = prevX - prevK;
      while (x2 > prevX && y2 > prevY) {
        ops.push({ type: 'context', text: a[x2 - 1], oldLine: x2, newLine: y2 });
        x2--; y2--;
      }
      if (x2 === prevX) {
        ops.push({ type: 'add', text: b[y2 - 1], oldLine: null, newLine: y2 });
        y2--;
      } else {
        ops.push({ type: 'remove', text: a[x2 - 1], oldLine: x2, newLine: null });
        x2--;
      }
    }
    while (x2 > 0 && y2 > 0) {
      ops.push({ type: 'context', text: a[x2 - 1], oldLine: x2, newLine: y2 });
      x2--; y2--;
    }
    ops.reverse();
    return ops;
  }

  function fallbackDiffLines(aText, bText) {
    return myersDiff(splitLines(aText), splitLines(bText));
  }

  // 將 ops 分組成 hunks（context 行數由 opts.context 控制，預設 3）。
  function buildHunks(ops, contextSize) {
    var ctx = contextSize === undefined ? 3 : Math.max(0, contextSize);
    var changeIdx = [];
    for (var i = 0; i < ops.length; i++) {
      if (ops[i].type !== 'context') changeIdx.push(i);
    }
    if (!changeIdx.length) return [];
    var hunks = [];
    var start = Math.max(0, changeIdx[0] - ctx);
    var end = Math.min(ops.length - 1, changeIdx[0] + ctx);
    for (var c = 1; c < changeIdx.length; c++) {
      var idx = changeIdx[c];
      if (idx - ctx <= end + 1) {
        end = Math.min(ops.length - 1, idx + ctx);
      } else {
        hunks.push({ start: start, end: end });
        start = Math.max(0, idx - ctx);
        end = Math.min(ops.length - 1, idx + ctx);
      }
    }
    hunks.push({ start: start, end: end });
    return hunks.map(function (h) {
      var slice = ops.slice(h.start, h.end + 1);
      var oldStart = null;
      var newStart = null;
      var oldCount = 0;
      var newCount = 0;
      // hunk 起始行號：取 slice 前的累計行數
      var oldBefore = 0;
      var newBefore = 0;
      for (var j = 0; j < h.start; j++) {
        if (ops[j].type !== 'add') oldBefore++;
        if (ops[j].type !== 'remove') newBefore++;
      }
      slice.forEach(function (op) {
        if (op.type !== 'add') {
          if (oldStart === null) oldStart = op.oldLine;
          oldCount++;
        }
        if (op.type !== 'remove') {
          if (newStart === null) newStart = op.newLine;
          newCount++;
        }
      });
      if (oldStart === null) oldStart = oldBefore;
      if (newStart === null) newStart = newBefore;
      return {
        oldStart: oldStart,
        oldCount: oldCount,
        newStart: newStart,
        newCount: newCount,
        ops: slice
      };
    });
  }

  function fallbackUnifiedDiff(aText, bText, opts) {
    opts = opts || {};
    var oldName = opts.oldName || opts.aName || 'a';
    var newName = opts.newName || opts.bName || 'b';
    var ops = fallbackDiffLines(aText, bText);
    var hunks = buildHunks(ops, opts.context);
    if (!hunks.length) return '';
    var out = [];
    out.push('--- ' + oldName);
    out.push('+++ ' + newName);
    hunks.forEach(function (h) {
      out.push('@@ -' + h.oldStart + (h.oldCount === 1 ? '' : ',' + h.oldCount) +
        ' +' + h.newStart + (h.newCount === 1 ? '' : ',' + h.newCount) + ' @@');
      h.ops.forEach(function (op) {
        var sign = op.type === 'add' ? '+' : (op.type === 'remove' ? '-' : ' ');
        out.push(sign + op.text);
      });
    });
    return out.join('\n') + '\n';
  }

  function fallbackStats(aText, bText) {
    var ops = fallbackDiffLines(aText, bText);
    var additions = 0;
    var deletions = 0;
    var unchanged = 0;
    ops.forEach(function (op) {
      if (op.type === 'add') additions++;
      else if (op.type === 'remove') deletions++;
      else unchanged++;
    });
    return {
      additions: additions,
      deletions: deletions,
      unchanged: unchanged,
      changed: additions + deletions
    };
  }

  // 由 base->side 的 ops 導出「base 行索引 -> side 對應行索引」與插入區塊。
  // 回傳 { match: {baseIdx: sideIdx}, inserts: {basePos: [lines]} }
  // inserts 的 key 為插入點之前的 base 行數（0..baseLen）。
  function alignmentMap(baseLines, sideLines) {
    var ops = myersDiff(baseLines, sideLines);
    var match = {};
    var inserts = {};
    var basePos = 0;
    ops.forEach(function (op) {
      if (op.type === 'context') {
        match[op.oldLine - 1] = op.newLine - 1;
        basePos = op.oldLine;
      } else if (op.type === 'remove') {
        basePos = op.oldLine;
      } else if (op.type === 'add') {
        if (!inserts[basePos]) inserts[basePos] = [];
        inserts[basePos].push(op.text);
      }
    });
    return { match: match, inserts: inserts };
  }

  function linesEqual(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  // diff3 三方合併：base / ours / theirs 皆為文字。
  // 回傳 { text, ok, conflicts: [{baseStart, base, ours, theirs}] }
  function fallbackMerge3(baseText, oursText, theirsText, opts) {
    opts = opts || {};
    var oursLabel = opts.oursLabel || opts.labelOurs || 'ours';
    var theirsLabel = opts.theirsLabel || opts.labelTheirs || 'theirs';
    var baseLabel = opts.baseLabel || 'base';
    var showBase = !!opts.showBase;
    var base = splitLines(baseText);
    var ours = splitLines(oursText);
    var theirs = splitLines(theirsText);
    var mapO = alignmentMap(base, ours);
    var mapT = alignmentMap(base, theirs);
    var out = [];
    var conflicts = [];
    var i = 0;

    function emitInsertConflict(pos) {
      var oIns = mapO.inserts[pos] || [];
      var tIns = mapT.inserts[pos] || [];
      if (!oIns.length && !tIns.length) return;
      if (linesEqual(oIns, tIns)) {
        oIns.forEach(function (l) { out.push(l); });
      } else if (!oIns.length) {
        tIns.forEach(function (l) { out.push(l); });
      } else if (!tIns.length) {
        oIns.forEach(function (l) { out.push(l); });
      } else {
        conflicts.push({
          baseStart: pos + 1, base: [], ours: oIns.slice(), theirs: tIns.slice()
        });
        out.push('<<<<<<< ' + oursLabel);
        oIns.forEach(function (l) { out.push(l); });
        if (showBase) out.push('||||||| ' + baseLabel);
        out.push('=======');
        tIns.forEach(function (l) { out.push(l); });
        out.push('>>>>>>> ' + theirsLabel);
      }
    }

    while (i < base.length) {
      emitInsertConflict(i);
      var oHas = has(mapO.match, i);
      var tHas = has(mapT.match, i);
      if (oHas && tHas) {
        // 雙方皆保留此行（內容與 base 相同，因 match 即相等）
        out.push(base[i]);
        i++;
        continue;
      }
      // 進入變更區塊：延伸到下一個雙方皆 match 的 base 行為止。
      var j = i;
      while (j < base.length && !(has(mapO.match, j) && has(mapT.match, j))) j++;
      var baseChunk = base.slice(i, j);
      var oursChunk = collectSideChunk(mapO, ours, i, j);
      var theirsChunk = collectSideChunk(mapT, theirs, i, j);
      if (linesEqual(oursChunk, theirsChunk)) {
        oursChunk.forEach(function (l) { out.push(l); });
      } else if (linesEqual(oursChunk, baseChunk)) {
        theirsChunk.forEach(function (l) { out.push(l); });
      } else if (linesEqual(theirsChunk, baseChunk)) {
        oursChunk.forEach(function (l) { out.push(l); });
      } else {
        conflicts.push({
          baseStart: i + 1,
          base: baseChunk.slice(),
          ours: oursChunk.slice(),
          theirs: theirsChunk.slice()
        });
        out.push('<<<<<<< ' + oursLabel);
        oursChunk.forEach(function (l) { out.push(l); });
        if (showBase) {
          out.push('||||||| ' + baseLabel);
          baseChunk.forEach(function (l) { out.push(l); });
        }
        out.push('=======');
        theirsChunk.forEach(function (l) { out.push(l); });
        out.push('>>>>>>> ' + theirsLabel);
      }
      // 區塊內部的插入點已由 collectSideChunk 納入；跳過其 emit。
      i = j;
    }
    emitInsertConflict(base.length);
    return {
      text: joinLines(out),
      ok: conflicts.length === 0,
      conflicts: conflicts
    };
  }

  // 收集 side 在 base 區間 [start, end) 對應的內容（含區間內插入行，
  // 但不含 end 位置的插入，那屬於下一個穩定點）。
  function collectSideChunk(map, sideLines, start, end) {
    var chunk = [];
    for (var p = start; p < end; p++) {
      var ins = map.inserts[p];
      if (ins) ins.forEach(function (l) { chunk.push(l); });
      if (has(map.match, p)) chunk.push(sideLines[map.match[p]]);
    }
    return chunk;
  }

  var fallbackDiff = {
    diffLines: fallbackDiffLines,
    unifiedDiff: fallbackUnifiedDiff,
    merge3: fallbackMerge3,
    stats: fallbackStats,
    splitLines: splitLines
  };

  // 執行期查詢外部 diff 模組；形狀不符或拋錯時退回備援實作。
  function getDiff() {
    var d = KOS.data && KOS.data.diff;
    if (d && typeof d === 'object') return d;
    return null;
  }
  function diffLines(aText, bText) {
    var d = getDiff();
    if (d && typeof d.diffLines === 'function') {
      try {
        var r = d.diffLines(aText, bText);
        var ops = normalizeOps(r);
        if (ops) return ops;
      } catch (err) { /* 退回備援 */ }
    }
    return fallbackDiffLines(aText, bText);
  }
  // 正規化外部 diffLines 的多種可能回傳形狀為本模組 ops 形狀。
  function normalizeOps(r) {
    var list = null;
    if (Array.isArray(r)) list = r;
    else if (r && Array.isArray(r.ops)) list = r.ops;
    else if (r && Array.isArray(r.lines)) list = r.lines;
    else if (r && Array.isArray(r.changes)) list = r.changes;
    if (!list) return null;
    var ops = [];
    var oldLine = 0;
    var newLine = 0;
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (!item || typeof item !== 'object') return null;
      var type = item.type || item.kind || item.op;
      if (type === 'equal' || type === 'same' || type === 'unchanged' || type === ' ') {
        type = 'context';
      } else if (type === 'insert' || type === 'added' || type === '+') {
        type = 'add';
      } else if (type === 'delete' || type === 'deleted' || type === 'del' || type === '-') {
        type = 'remove';
      }
      if (type !== 'context' && type !== 'add' && type !== 'remove') return null;
      var text = item.text !== undefined ? item.text :
        (item.line !== undefined ? item.line : item.content);
      if (typeof text !== 'string') return null;
      if (type !== 'add') oldLine++;
      if (type !== 'remove') newLine++;
      ops.push({
        type: type,
        text: text,
        oldLine: type === 'add' ? null : (item.oldLine || item.oldIndex + 1 || oldLine),
        newLine: type === 'remove' ? null : (item.newLine || item.newIndex + 1 || newLine)
      });
    }
    return ops;
  }
  function unifiedDiff(aText, bText, opts) {
    var d = getDiff();
    if (d && typeof d.unifiedDiff === 'function') {
      try {
        var r = d.unifiedDiff(aText, bText, opts || {});
        if (typeof r === 'string') return r;
        if (r && typeof r.patch === 'string') return r.patch;
        if (r && typeof r.text === 'string') return r.text;
        if (r && typeof r.diff === 'string') return r.diff;
      } catch (err) { /* 退回備援 */ }
    }
    return fallbackUnifiedDiff(aText, bText, opts);
  }
  // 回傳正規化 {text, ok, conflicts:[...]}。
  function merge3(baseText, oursText, theirsText, opts) {
    var d = getDiff();
    if (d && typeof d.merge3 === 'function') {
      try {
        var r = d.merge3(baseText, oursText, theirsText, opts || {});
        var norm = normalizeMerge3(r);
        if (norm) return norm;
      } catch (err) { /* 退回備援 */ }
    }
    return fallbackMerge3(baseText, oursText, theirsText, opts);
  }
  function normalizeMerge3(r) {
    if (typeof r === 'string') {
      return {
        text: r,
        ok: r.indexOf('<<<<<<<') < 0,
        conflicts: r.indexOf('<<<<<<<') < 0 ? [] : [{ base: [], ours: [], theirs: [] }]
      };
    }
    if (!r || typeof r !== 'object') return null;
    var text = null;
    if (typeof r.text === 'string') text = r.text;
    else if (typeof r.content === 'string') text = r.content;
    else if (typeof r.result === 'string') text = r.result;
    else if (typeof r.merged === 'string') text = r.merged;
    else if (Array.isArray(r.lines)) text = joinLines(r.lines.map(String));
    if (text === null) return null;
    var conflicts = [];
    if (Array.isArray(r.conflicts)) conflicts = r.conflicts;
    var hasMarkers = text.indexOf('<<<<<<<') >= 0;
    var ok;
    if (typeof r.ok === 'boolean') ok = r.ok && !hasMarkers;
    else if (typeof r.hasConflicts === 'boolean') ok = !r.hasConflicts && !hasMarkers;
    else if (typeof r.conflictCount === 'number') ok = r.conflictCount === 0 && !hasMarkers;
    else ok = conflicts.length === 0 && !hasMarkers;
    if (!ok && conflicts.length === 0) {
      conflicts = [{ base: [], ours: [], theirs: [] }];
    }
    return { text: text, ok: ok, conflicts: conflicts };
  }
  function diffStats(aText, bText) {
    var d = getDiff();
    if (d && typeof d.stats === 'function') {
      try {
        var r = d.stats(aText, bText);
        if (r && typeof r.additions === 'number' && typeof r.deletions === 'number') {
          return {
            additions: r.additions,
            deletions: r.deletions,
            unchanged: typeof r.unchanged === 'number' ? r.unchanged : 0,
            changed: r.additions + r.deletions
          };
        }
      } catch (err) { /* 退回備援 */ }
    }
    return fallbackStats(aText, bText);
  }
  function hasConflictMarkers(text) {
    return typeof text === 'string' &&
      /^<{7}( |$)/m.test(text) && /^={7}$/m.test(text) && /^>{7}( |$)/m.test(text);
  }

  /* ================================================================
   * 物件模型與內容定址
   * blob:   {type:'blob', content}
   * tree:   {type:'tree', entries:{name:{type:'blob'|'tree', hash}}}
   * commit: {type:'commit', tree, parents:[], author:{name,email}, time, message}
   * 雜湊 = sha256("<type> <byteLength>\0<canonical serialization>")
   * ================================================================ */

  function serializeObject(type, obj) {
    if (type === 'blob') {
      if (typeof obj === 'string') return obj;
      if (obj && typeof obj.content === 'string') return obj.content;
      throw einval('blob 內容必須是字串');
    }
    if (type === 'tree') {
      var entries = (obj && obj.entries) || obj || {};
      if (!isPlainObject(entries)) throw einval('tree entries 必須是物件');
      var lines = sortedKeys(entries).map(function (name) {
        var e = entries[name];
        if (!e || (e.type !== 'blob' && e.type !== 'tree') || !isHashLike(e.hash)) {
          throw einval('tree entry 格式不正確：' + name);
        }
        return e.type + ' ' + e.hash + ' ' + name;
      });
      return lines.join('\n') + (lines.length ? '\n' : '');
    }
    if (type === 'commit') {
      if (!obj || !isHashLike(obj.tree)) throw einval('commit 缺少有效的 tree 雜湊');
      var parents = Array.isArray(obj.parents) ? obj.parents : [];
      var author = parseAuthor(obj.author);
      var time = typeof obj.time === 'number' ? obj.time : 0;
      var out = ['tree ' + obj.tree];
      parents.forEach(function (p) {
        if (!isHashLike(p)) throw einval('commit parent 雜湊不正確：' + p);
        out.push('parent ' + p);
      });
      out.push('author ' + author.name + ' <' + author.email + '> ' + time);
      out.push('');
      out.push(String(obj.message || ''));
      return out.join('\n');
    }
    throw einval('未知的物件類型：' + type);
  }

  function hashObject(type, content) {
    var serialized = serializeObject(type, content);
    return sha256(type + ' ' + byteLengthUtf8(serialized) + '\0' + serialized);
  }

  function makeBlob(content) {
    return { type: 'blob', content: String(content) };
  }
  function makeTree(entries) {
    var copy = {};
    sortedKeys(entries).forEach(function (name) {
      copy[name] = { type: entries[name].type, hash: entries[name].hash };
    });
    return { type: 'tree', entries: copy };
  }
  function makeCommit(tree, parents, author, time, message) {
    return {
      type: 'commit',
      tree: tree,
      parents: parents.slice(),
      author: parseAuthor(author),
      time: time,
      message: String(message || '')
    };
  }

  // 將物件寫入 store（已存在則不覆寫，回傳雜湊）。
  function storeObject(objects, obj) {
    var hash = hashObject(obj.type, obj);
    if (!has(objects, hash)) objects[hash] = clone(obj);
    return hash;
  }
  function storeBlob(objects, content) {
    return storeObject(objects, makeBlob(content));
  }

  // 由扁平 {path: blobHash} 建構巢狀 tree 物件，寫入 store，回傳根 tree 雜湊。
  function buildTree(objects, flatIndex) {
    var rootNode = { dirs: {}, files: {} };
    sortedKeys(flatIndex).forEach(function (path) {
      var parts = path.split('/');
      var node = rootNode;
      for (var i = 0; i < parts.length - 1; i++) {
        if (!node.dirs[parts[i]]) node.dirs[parts[i]] = { dirs: {}, files: {} };
        if (has(node.files, parts[i])) {
          throw einval('路徑衝突：' + parts[i] + ' 同時是檔案與目錄（' + path + '）');
        }
        node = node.dirs[parts[i]];
      }
      var leaf = parts[parts.length - 1];
      if (has(node.dirs, leaf)) {
        throw einval('路徑衝突：' + path + ' 與同名目錄衝突');
      }
      node.files[leaf] = flatIndex[path];
    });
    function emit(node) {
      var entries = {};
      sortedKeys(node.files).forEach(function (name) {
        entries[name] = { type: 'blob', hash: node.files[name] };
      });
      sortedKeys(node.dirs).forEach(function (name) {
        entries[name] = { type: 'tree', hash: emit(node.dirs[name]) };
      });
      return storeObject(objects, makeTree(entries));
    }
    return emit(rootNode);
  }

  // 攤平 tree 為 {path: blobHash}；tree 不存在/損壞時拋錯（fsck 另有寬鬆版）。
  function flattenTree(objects, treeHash, prefix, out, seen) {
    out = out || {};
    prefix = prefix || '';
    seen = seen || {};
    if (!treeHash) return out;
    if (seen[treeHash]) throw einval('tree 物件出現循環參照：' + treeHash);
    seen[treeHash] = true;
    var tree = objects[treeHash];
    if (!tree || tree.type !== 'tree') {
      throw enoent('找不到 tree 物件：' + treeHash);
    }
    sortedKeys(tree.entries).forEach(function (name) {
      var entry = tree.entries[name];
      var path = prefix ? prefix + '/' + name : name;
      if (entry.type === 'blob') out[path] = entry.hash;
      else flattenTree(objects, entry.hash, path, out, seen);
    });
    delete seen[treeHash];
    return out;
  }

  // commit 雜湊 -> {path: blobHash}；null commit -> {}。
  function commitFileMap(objects, commitHash) {
    if (!commitHash) return {};
    var commit = objects[commitHash];
    if (!commit || commit.type !== 'commit') {
      throw enoent('找不到 commit 物件：' + commitHash);
    }
    return flattenTree(objects, commit.tree);
  }
  // commit 雜湊 -> {path: content}。
  function commitContentMap(objects, commitHash) {
    var map = commitFileMap(objects, commitHash);
    var out = {};
    sortedKeys(map).forEach(function (path) {
      var blob = objects[map[path]];
      out[path] = blob && blob.type === 'blob' ? blob.content : '';
    });
    return out;
  }
  function blobContent(objects, hash) {
    if (!hash) return null;
    var blob = objects[hash];
    if (!blob || blob.type !== 'blob') return null;
    return blob.content;
  }

  // 祖先集合（含自身），BFS 沿 parents。
  function ancestorSet(objects, startHash) {
    var seen = {};
    var queue = [];
    if (startHash) queue.push(startHash);
    while (queue.length) {
      var hash = queue.shift();
      if (!hash || seen[hash]) continue;
      var commit = objects[hash];
      if (!commit || commit.type !== 'commit') continue;
      seen[hash] = true;
      (commit.parents || []).forEach(function (p) { queue.push(p); });
    }
    return seen;
  }
  function isAncestorIn(objects, maybeAncestor, descendant) {
    if (!maybeAncestor || !descendant) return false;
    if (maybeAncestor === descendant) return true;
    return !!ancestorSet(objects, descendant)[maybeAncestor];
  }
  // 合併基底：共同祖先中「不是其他共同祖先之祖先」者；多個時取時間最新。
  function mergeBaseIn(objects, aHash, bHash) {
    if (!aHash || !bHash) return null;
    if (aHash === bHash) return aHash;
    var ancA = ancestorSet(objects, aHash);
    var ancB = ancestorSet(objects, bHash);
    var common = Object.keys(ancA).filter(function (h) { return ancB[h]; });
    if (!common.length) return null;
    var best = common.filter(function (cand) {
      return !common.some(function (other) {
        return other !== cand && isAncestorIn(objects, cand, other);
      });
    });
    best.sort(function (x, y) {
      var tx = objects[x] ? objects[x].time || 0 : 0;
      var ty = objects[y] ? objects[y].time || 0 : 0;
      return ty - tx;
    });
    return best[0] || null;
  }
  // 拓撲/日期序走訪：frontier 中永遠先取 time 最大者（同分取雜湊序穩定）。
  function walkCommits(objects, startHashes, limit) {
    var result = [];
    var seen = {};
    var frontier = [];
    (startHashes || []).forEach(function (h) {
      if (h && objects[h] && objects[h].type === 'commit' && !seen[h]) {
        frontier.push(h);
        seen[h] = true;
      }
    });
    while (frontier.length) {
      frontier.sort(function (x, y) {
        var tx = objects[x].time || 0;
        var ty = objects[y].time || 0;
        if (ty !== tx) return ty - tx;
        return x < y ? -1 : 1;
      });
      var hash = frontier.shift();
      result.push(hash);
      if (limit && result.length >= limit) break;
      (objects[hash].parents || []).forEach(function (p) {
        if (p && objects[p] && objects[p].type === 'commit' && !seen[p]) {
          seen[p] = true;
          frontier.push(p);
        }
      });
    }
    return result;
  }
  // 從 commit 可達的全部物件（commit/tree/blob）雜湊集合。
  function reachableObjects(objects, rootHashes) {
    var seen = {};
    var stack = (rootHashes || []).filter(Boolean).slice();
    while (stack.length) {
      var hash = stack.pop();
      if (!hash || seen[hash]) continue;
      var obj = objects[hash];
      if (!obj) continue;
      seen[hash] = true;
      if (obj.type === 'commit') {
        stack.push(obj.tree);
        (obj.parents || []).forEach(function (p) { stack.push(p); });
      } else if (obj.type === 'tree') {
        Object.keys(obj.entries || {}).forEach(function (name) {
          stack.push(obj.entries[name].hash);
        });
      }
    }
    return seen;
  }

  // 比較兩個 {path: hashOrContent} 對照表，回傳變更清單（已排序）。
  function compareMaps(before, after) {
    var paths = {};
    Object.keys(before || {}).forEach(function (p) { paths[p] = true; });
    Object.keys(after || {}).forEach(function (p) { paths[p] = true; });
    var changes = [];
    sortedKeys(paths).forEach(function (path) {
      var b = has(before, path) ? before[path] : undefined;
      var a = has(after, path) ? after[path] : undefined;
      if (b === a) return;
      if (b === undefined) changes.push({ path: path, status: 'added' });
      else if (a === undefined) changes.push({ path: path, status: 'deleted' });
      else changes.push({ path: path, status: 'modified' });
    });
    return changes;
  }
  function mapsEqual(a, b) {
    return compareMaps(a, b).length === 0;
  }
  // branches/tags 同時是 ref 對照表與方法（branches() / tags()）：
  // 以「帶有 ref 屬性的函式物件」實作，序列化時轉回純物件。
  function plainMapOf(obj) {
    var out = {};
    Object.keys(obj || {}).forEach(function (k) { out[k] = obj[k]; });
    return out;
  }
  function syncRefMap(target, source) {
    Object.keys(target).forEach(function (k) { delete target[k]; });
    Object.keys(source || {}).forEach(function (k) { target[k] = source[k]; });
    return target;
  }
  function callableRefMap(existing, fn) {
    Object.keys(existing || {}).forEach(function (k) { fn[k] = existing[k]; });
    return fn;
  }

  /* ================================================================
   * Repository 工廠
   * repo 物件本身即狀態：objects / branches / tags / HEAD（分支名，
   * detached 時為 null）/ detachedHead / index / workingTree 皆公開。
   * ================================================================ */

  function createRepo(name, opts) {
    opts = opts || {};
    var repo = {
      name: String(name || opts.name || 'repo'),
      objects: {},
      branches: {},
      tags: {},
      tagMeta: {},
      HEAD: validateRefName(opts.defaultBranch || opts.initialBranch || DEFAULT_BRANCH, '預設分支名稱'),
      detachedHead: null,
      index: {},
      workingTree: {},
      stashes: [],
      reflogEntries: [],
      configData: {},
      merging: null,
      cherryPicking: null,
      createdAt: typeof opts.createdAt === 'number' ? opts.createdAt : Date.now(),
      _remote: null,
      _remoteName: null,
      _lastTime: 0
    };
    if (opts.author) {
      var a0 = parseAuthor(opts.author);
      repo.configData['user.name'] = a0.name;
      repo.configData['user.email'] = a0.email;
    }
    if (isPlainObject(opts.config)) {
      Object.keys(opts.config).forEach(function (k) {
        repo.configData[k] = String(opts.config[k]);
      });
    }

    /* ---------- 內部輔助 ---------- */

    // 單調遞增時間戳：確保 log 日期序與建立序一致（同毫秒連續 commit）。
    function now() {
      var t = Date.now();
      if (t <= repo._lastTime) t = repo._lastTime + 1;
      repo._lastTime = t;
      return t;
    }
    function defaultAuthor() {
      return parseAuthor(null, {
        name: repo.configData['user.name'] || DEFAULT_AUTHOR.name,
        email: repo.configData['user.email'] || DEFAULT_AUTHOR.email
      });
    }
    function headHash() {
      if (repo.HEAD && has(repo.branches, repo.HEAD)) return repo.branches[repo.HEAD];
      if (repo.detachedHead) return repo.detachedHead;
      return null;
    }
    function headFileMap() {
      return commitFileMap(repo.objects, headHash());
    }
    function headContentMap() {
      return commitContentMap(repo.objects, headHash());
    }
    function indexContentMap() {
      var out = {};
      sortedKeys(repo.index).forEach(function (path) {
        var content = blobContent(repo.objects, repo.index[path]);
        out[path] = content === null ? '' : content;
      });
      return out;
    }
    function recordReflog(action, from, to, message) {
      repo.reflogEntries.push({
        action: action,
        from: from || null,
        to: to || null,
        branch: repo.HEAD,
        message: message || '',
        time: now()
      });
      if (repo.reflogEntries.length > 500) {
        repo.reflogEntries.splice(0, repo.reflogEntries.length - 500);
      }
    }
    function ignoreRules() {
      var text = repo.workingTree['.gitignore'];
      if (text === undefined) {
        var headMap = headContentMap();
        text = headMap['.gitignore'];
      }
      return parseIgnore(text || '');
    }
    function setHeadTo(hash, action, message) {
      var from = headHash();
      if (repo.HEAD) repo.branches[repo.HEAD] = hash;
      else repo.detachedHead = hash;
      recordReflog(action, from, hash, message);
      return hash;
    }
    // 將內容對照表套用到工作樹與 index（index 存 blob 雜湊）。
    function applyContentMap(contentMap) {
      repo.workingTree = {};
      repo.index = {};
      sortedKeys(contentMap).forEach(function (path) {
        repo.workingTree[path] = contentMap[path];
        repo.index[path] = storeBlob(repo.objects, contentMap[path]);
      });
    }
    function requireCommit(hash, what) {
      var obj = repo.objects[hash];
      if (!obj || obj.type !== 'commit') {
        throw enoent('找不到 commit' + (what ? '（' + what + '）' : '') + '：' + hash);
      }
      return obj;
    }

    repo._now = now;
    repo._headHash = headHash;
    repo._headContentMap = headContentMap;
    repo._indexContentMap = indexContentMap;
    repo._recordReflog = recordReflog;
    repo._applyContentMap = applyContentMap;
    repo._defaultAuthor = defaultAuthor;

    /* ---------- 設定 ---------- */

    repo.config = function (key, value) {
      if (key === undefined) return clone(repo.configData);
      if (value === undefined) {
        return has(repo.configData, key) ? repo.configData[key] : null;
      }
      if (value === null) {
        delete repo.configData[key];
        return null;
      }
      repo.configData[String(key)] = String(value);
      return repo.configData[key];
    };
    repo.setAuthor = function (author) {
      var a = parseAuthor(author);
      repo.configData['user.name'] = a.name;
      repo.configData['user.email'] = a.email;
      return a;
    };
    repo.author = function () { return defaultAuthor(); };

    /* ---------- 工作樹檔案操作 ---------- */

    function assertNoPathCollision(path) {
      var existing = Object.keys(repo.workingTree);
      for (var i = 0; i < existing.length; i++) {
        var p = existing[i];
        if (p === path) continue;
        if (p.indexOf(path + '/') === 0) {
          throw einval('路徑衝突：' + path + ' 之下已有檔案 ' + p + '，不可同時作為檔案');
        }
        if (path.indexOf(p + '/') === 0) {
          throw einval('路徑衝突：' + p + ' 已是檔案，' + path + ' 不可位於其下');
        }
      }
    }

    repo.writeFile = function (path, content) {
      var p = normalizePath(path);
      assertNoPathCollision(p);
      repo.workingTree[p] = content === null || content === undefined ? '' : String(content);
      return p;
    };
    repo.readFile = function (path) {
      var p = normalizePath(path);
      if (!has(repo.workingTree, p)) throw enoent('工作樹中找不到檔案：' + p);
      return repo.workingTree[p];
    };
    repo.hasFile = function (path) {
      try {
        return has(repo.workingTree, normalizePath(path));
      } catch (err) {
        return false;
      }
    };
    repo.deleteFile = function (path) {
      var p = normalizePath(path);
      if (!has(repo.workingTree, p)) throw enoent('工作樹中找不到檔案：' + p);
      delete repo.workingTree[p];
      return true;
    };
    repo.renameFile = function (from, to) {
      var a = normalizePath(from);
      var b = normalizePath(to);
      if (a === b) throw einval('來源與目標路徑相同：' + a);
      if (!has(repo.workingTree, a)) throw enoent('工作樹中找不到檔案：' + a);
      if (has(repo.workingTree, b)) throw eexist('目標檔案已存在：' + b);
      assertNoPathCollision(b);
      repo.workingTree[b] = repo.workingTree[a];
      delete repo.workingTree[a];
      // 已暫存的檔案改名時同步搬移 index 項目（相當於 git mv 的暫存效果，
      // 但內容若已修改，index 保留舊 blob，status 會顯示 modified）。
      if (has(repo.index, a)) {
        repo.index[b] = repo.index[a];
        delete repo.index[a];
      }
      return b;
    };
    repo.mv = repo.renameFile;
    repo.rm = function (path, opts2) {
      opts2 = opts2 || {};
      var p = normalizePath(path);
      var removed = [];
      if (has(repo.workingTree, p)) {
        delete repo.workingTree[p];
        removed.push(p);
      }
      if (opts2.cached) {
        if (has(repo.index, p)) {
          delete repo.index[p];
          if (removed.indexOf(p) < 0) removed.push(p);
        }
      } else if (has(repo.index, p)) {
        delete repo.index[p];
      }
      if (!removed.length) throw enoent('找不到檔案：' + p);
      return removed;
    };
    repo.listFiles = function (dir) {
      var prefix = normalizeDirPrefix(dir);
      return sortedKeys(repo.workingTree).filter(function (p) {
        return !prefix || isUnderDir(p, prefix);
      });
    };
    // 目錄樹狀檢視：{name, type:'dir'|'file', path, children?}
    repo.fileTree = function () {
      var rootNode = { name: '', type: 'dir', path: '', children: [] };
      var dirMap = { '': rootNode };
      function ensureDir(dirPath) {
        if (dirMap[dirPath]) return dirMap[dirPath];
        var parent = ensureDir(pathDirname(dirPath));
        var node = {
          name: pathBasename(dirPath), type: 'dir', path: dirPath, children: []
        };
        parent.children.push(node);
        dirMap[dirPath] = node;
        return node;
      }
      sortedKeys(repo.workingTree).forEach(function (p) {
        var parent = ensureDir(pathDirname(p));
        parent.children.push({
          name: pathBasename(p),
          type: 'file',
          path: p,
          size: byteLengthUtf8(repo.workingTree[p]),
          lines: splitLines(repo.workingTree[p]).length
        });
      });
      (function sortNodes(node) {
        node.children.sort(function (x, y) {
          if (x.type !== y.type) return x.type === 'dir' ? -1 : 1;
          return x.name < y.name ? -1 : 1;
        });
        node.children.forEach(function (c) {
          if (c.type === 'dir') sortNodes(c);
        });
      })(rootNode);
      return rootNode;
    };
    repo.checkIgnore = function (path) {
      return isIgnoredBy(ignoreRules(), normalizePath(path));
    };

    /* ---------- status ---------- */

    repo.status = function () {
      var headMap = headFileMap();
      var staged = compareMaps(headMap, repo.index);
      var indexContent = indexContentMap();
      var modified = [];
      var deleted = [];
      sortedKeys(repo.index).forEach(function (path) {
        if (!has(repo.workingTree, path)) {
          deleted.push({ path: path, status: 'deleted' });
        } else if (repo.workingTree[path] !== indexContent[path]) {
          modified.push({ path: path, status: 'modified' });
        }
      });
      var rules = ignoreRules();
      var untracked = [];
      var ignored = [];
      sortedKeys(repo.workingTree).forEach(function (path) {
        if (has(repo.index, path)) return;
        if (isIgnoredBy(rules, path)) ignored.push({ path: path, status: 'ignored' });
        else untracked.push({ path: path, status: 'untracked' });
      });
      var conflicts = [];
      if (repo.merging && Array.isArray(repo.merging.conflicts)) {
        conflicts = repo.merging.conflicts.slice();
      }
      if (repo.cherryPicking && Array.isArray(repo.cherryPicking.conflicts)) {
        conflicts = conflicts.concat(repo.cherryPicking.conflicts);
      }
      var clean = staged.length === 0 && modified.length === 0 &&
        deleted.length === 0 && untracked.length === 0 &&
        conflicts.length === 0 && !repo.merging && !repo.cherryPicking;
      return {
        branch: repo.HEAD,
        detached: !repo.HEAD,
        head: headHash(),
        staged: staged,
        modified: modified,
        untracked: untracked,
        deleted: deleted,
        ignored: ignored,
        conflicts: conflicts,
        merging: !!repo.merging,
        cherryPicking: !!repo.cherryPicking,
        clean: clean
      };
    };
    repo.isClean = function () { return repo.status().clean; };

    /* ---------- 暫存 ---------- */

    function stageOne(path) {
      if (has(repo.workingTree, path)) {
        repo.index[path] = storeBlob(repo.objects, repo.workingTree[path]);
        return true;
      }
      if (has(repo.index, path)) {
        delete repo.index[path]; // 暫存刪除
        return true;
      }
      return false;
    }

    repo.stage = function (path) {
      if (path === 'all' || path === '.' || path === undefined || path === null) {
        return repo.stageAll();
      }
      if (Array.isArray(path)) {
        var stagedList = [];
        path.forEach(function (p) {
          stagedList = stagedList.concat(repo.stage(p));
        });
        return stagedList;
      }
      var p = normalizePath(path);
      if (stageOne(p)) return [p];
      // 目錄前綴：暫存其下所有工作樹檔案與已刪除的 index 項目。
      var prefix = p + '/';
      var targets = {};
      Object.keys(repo.workingTree).forEach(function (f) {
        if (f.indexOf(prefix) === 0) targets[f] = true;
      });
      Object.keys(repo.index).forEach(function (f) {
        if (f.indexOf(prefix) === 0) targets[f] = true;
      });
      var list = sortedKeys(targets);
      if (!list.length) {
        throw enoent('找不到要暫存的檔案：' + p);
      }
      list.forEach(stageOne);
      return list;
    };
    repo.add = repo.stage;

    repo.stageAll = function () {
      var rules = ignoreRules();
      var staged = [];
      // 已追蹤（index 中）檔案：更新或暫存刪除，不受 ignore 影響。
      sortedKeys(repo.index).forEach(function (path) {
        stageOne(path);
        staged.push(path);
      });
      // 未追蹤檔案：加入（略過被忽略者）。
      sortedKeys(repo.workingTree).forEach(function (path) {
        if (has(repo.index, path)) return;
        if (isIgnoredBy(rules, path)) return;
        stageOne(path);
        staged.push(path);
      });
      return staged.sort();
    };

    repo.unstage = function (path) {
      var headMap = headFileMap();
      function unstageOne(p) {
        if (has(headMap, p)) repo.index[p] = headMap[p];
        else delete repo.index[p];
      }
      if (path === 'all' || path === '.' || path === undefined || path === null) {
        repo.index = clone(headMap);
        return sortedKeys(repo.index);
      }
      if (Array.isArray(path)) {
        var out = [];
        path.forEach(function (p) { out = out.concat(repo.unstage(p)); });
        return out;
      }
      var p = normalizePath(path);
      var prefix = p + '/';
      var targets = {};
      Object.keys(repo.index).forEach(function (f) {
        if (f === p || f.indexOf(prefix) === 0) targets[f] = true;
      });
      Object.keys(headMap).forEach(function (f) {
        if (f === p || f.indexOf(prefix) === 0) targets[f] = true;
      });
      var list = sortedKeys(targets);
      if (!list.length) throw enoent('找不到要取消暫存的檔案：' + p);
      list.forEach(unstageOne);
      return list;
    };

    // 還原工作樹檔案（預設從 index；opts.staged 同時還原 index 至 HEAD；
    // opts.source 可指定 ref，從該 commit 取內容）。
    repo.restore = function (path, opts2) {
      opts2 = opts2 || {};
      var paths = Array.isArray(path) ? path : [path];
      var restored = [];
      paths.forEach(function (raw) {
        if (raw === 'all' || raw === '.') {
          var all = {};
          Object.keys(repo.index).forEach(function (p) { all[p] = true; });
          Object.keys(repo.workingTree).forEach(function (p) { all[p] = true; });
          sortedKeys(all).forEach(function (p) {
            restored = restored.concat(repo.restore(p, opts2));
          });
          return;
        }
        var p = normalizePath(raw);
        if (opts2.source) {
          var srcMap = commitContentMap(repo.objects, repo.revParse(opts2.source));
          if (!has(srcMap, p)) throw enoent('來源版本中找不到檔案：' + p);
          repo.workingTree[p] = srcMap[p];
          if (opts2.staged) repo.index[p] = storeBlob(repo.objects, srcMap[p]);
        } else if (opts2.staged) {
          var headMap = headFileMap();
          if (has(headMap, p)) repo.index[p] = headMap[p];
          else delete repo.index[p];
          if (!opts2.worktreeOnly) {
            var content = blobContent(repo.objects, repo.index[p]);
            if (content === null) delete repo.workingTree[p];
            else repo.workingTree[p] = content;
          }
        } else {
          if (!has(repo.index, p)) {
            throw enoent('檔案未被追蹤，無法還原：' + p);
          }
          repo.workingTree[p] = blobContent(repo.objects, repo.index[p]);
        }
        restored.push(p);
      });
      return restored;
    };

    // 刪除未追蹤檔案（opts.dryRun 只列出；opts.includeIgnored 連忽略檔一起）。
    repo.clean = function (opts2) {
      opts2 = opts2 || {};
      var st = repo.status();
      var targets = st.untracked.map(function (e) { return e.path; });
      if (opts2.includeIgnored) {
        targets = targets.concat(st.ignored.map(function (e) { return e.path; }));
      }
      targets.sort();
      if (!opts2.dryRun) {
        targets.forEach(function (p) { delete repo.workingTree[p]; });
      }
      return targets;
    };

    /* ---------- commit ---------- */

    function createCommitFromIndex(message, author, parents) {
      var treeHash = buildTree(repo.objects, repo.index);
      var commit = makeCommit(treeHash, parents, author, now(), message);
      return storeObject(repo.objects, commit);
    }
    repo._createCommitFromIndex = createCommitFromIndex;

    repo.commit = function (message, author, opts2) {
      opts2 = opts2 || {};
      if (typeof message !== 'string' || message.trim() === '') {
        throw einval('commit 訊息不可為空');
      }
      var headMap = headFileMap();
      var stagedChanges = compareMaps(headMap, repo.index);
      var merging = repo.merging;
      var picking = repo.cherryPicking;
      if (!stagedChanges.length && !merging && !picking && !opts2.allowEmpty) {
        throw einval('沒有已暫存的變更可提交（請先 stage 檔案）');
      }
      if (merging && merging.conflicts && merging.conflicts.length && !opts2.force) {
        var unresolved = merging.conflicts.filter(function (p) {
          return hasConflictMarkers(repo.workingTree[p] || '');
        });
        if (unresolved.length) {
          throw econfl('合併衝突尚未解決：' + unresolved.join(', ') +
            '（請編輯檔案移除衝突標記後 stage）');
        }
      }
      var parents = [];
      var head = headHash();
      if (head) parents.push(head);
      if (merging && merging.target && parents.indexOf(merging.target) < 0) {
        parents.push(merging.target);
      }
      var commitAuthor = parseAuthor(author || opts2.author, defaultAuthor());
      var hash = createCommitFromIndex(message.trim(), commitAuthor, parents);
      setHeadTo(hash, merging ? 'merge-commit' : 'commit',
        firstLine(message.trim()));
      repo.merging = null;
      repo.cherryPicking = null;
      return hash;
    };
    // amend：以目前 index 取代 HEAD commit（保留 parents 與原訊息/作者可覆寫）。
    repo.amend = function (message, author) {
      var head = headHash();
      if (!head) throw einval('尚無 commit，無法 amend');
      var old = requireCommit(head, 'HEAD');
      var hash = createCommitFromIndex(
        (message && message.trim()) || old.message,
        parseAuthor(author, old.author),
        old.parents || []
      );
      setHeadTo(hash, 'amend', firstLine((message || old.message)));
      return hash;
    };

    repo.head = function () { return headHash(); };
    repo.currentBranch = function () { return repo.HEAD; };
    repo.isDetached = function () { return !repo.HEAD && !!repo.detachedHead; };

    /* ---------- ref 解析 ---------- */

    function resolveShortHash(prefix) {
      var lower = String(prefix).toLowerCase();
      var matches = Object.keys(repo.objects).filter(function (h) {
        return h.indexOf(lower) === 0;
      });
      if (!matches.length) return null;
      if (matches.length > 1) {
        throw einval('短雜湊不唯一（符合 ' + matches.length + ' 個物件）：' + prefix);
      }
      return matches[0];
    }
    repo._resolveShortHash = resolveShortHash;

    // revParse(ref)：分支 / 標籤 / HEAD / HEAD~n / ref^n / 短雜湊 / 全雜湊 /
    // branch@{n}（reflog）。回傳 commit 雜湊（短雜湊可指向任意物件）。
    repo.revParse = function (ref) {
      if (ref === null || ref === undefined || ref === '') {
        throw einval('ref 不可為空');
      }
      var s = String(ref).trim();
      // 尾綴 ~n / ^n / ^ / ~ 可連續出現，先拆出主體。
      var suffixes = [];
      var m;
      while ((m = /([~^])(\d*)$/.exec(s)) !== null && s.length > m[0].length) {
        suffixes.unshift({ op: m[1], n: m[2] === '' ? 1 : parseInt(m[2], 10) });
        s = s.slice(0, s.length - m[0].length);
      }
      var hash = null;
      var reflogMatch = /^(.+)@\{(\d+)\}$/.exec(s);
      if (reflogMatch) {
        var idx = parseInt(reflogMatch[2], 10);
        var entries = repo.reflogEntries.slice().reverse();
        if (reflogMatch[1] !== 'HEAD') {
          entries = entries.filter(function (e) { return e.branch === reflogMatch[1]; });
        }
        if (!entries[idx] || !entries[idx].to) {
          throw enoent('reflog 中找不到：' + ref);
        }
        hash = entries[idx].to;
      } else if (s === 'HEAD' || s === '@') {
        hash = headHash();
        if (!hash) throw enoent('HEAD 尚無 commit（儲存庫為空）');
      } else if (has(repo.branches, s)) {
        hash = repo.branches[s];
      } else if (has(repo.tags, s)) {
        hash = repo.tags[s];
      } else if (s.indexOf('refs/heads/') === 0 && has(repo.branches, s.slice(11))) {
        hash = repo.branches[s.slice(11)];
      } else if (s.indexOf('refs/tags/') === 0 && has(repo.tags, s.slice(10))) {
        hash = repo.tags[s.slice(10)];
      } else if (has(repo.objects, s.toLowerCase())) {
        hash = s.toLowerCase();
      } else if (isHashLike(s)) {
        hash = resolveShortHash(s);
        if (!hash) throw enoent('找不到物件：' + ref);
      } else {
        throw enoent('無法解析 ref：' + ref);
      }
      // 套用 ~ / ^ 後綴（需要 commit 物件）。
      suffixes.forEach(function (suffix) {
        if (suffix.op === '~') {
          for (var i = 0; i < suffix.n; i++) {
            var commit = requireCommit(hash, ref);
            if (!commit.parents || !commit.parents.length) {
              throw enoent(ref + ' 超出歷史起點（無 parent）');
            }
            hash = commit.parents[0];
          }
        } else {
          if (suffix.n === 0) return; // ^0 = 自身
          var c2 = requireCommit(hash, ref);
          if (!c2.parents || !c2.parents[suffix.n - 1]) {
            throw enoent(ref + ' 沒有第 ' + suffix.n + ' 個 parent');
          }
          hash = c2.parents[suffix.n - 1];
        }
      });
      return hash;
    };
    repo.resolveRef = repo.revParse;

    repo.catFile = function (hashOrRef) {
      var hash;
      if (typeof hashOrRef === 'string' && has(repo.objects, hashOrRef)) {
        hash = hashOrRef;
      } else {
        hash = repo.revParse(hashOrRef);
      }
      var obj = repo.objects[hash];
      if (!obj) throw enoent('找不到物件：' + hashOrRef);
      var copy = clone(obj);
      copy.hash = hash;
      copy.short = shortHash(hash);
      return copy;
    };
    repo.objectType = function (hashOrRef) {
      return repo.catFile(hashOrRef).type;
    };
    repo.hasObject = function (hash) {
      return has(repo.objects, hash);
    };

    repo.listTree = function (ref, opts2) {
      opts2 = opts2 || {};
      var hash = ref ? repo.revParse(ref) : headHash();
      if (!hash) return [];
      var obj = repo.objects[hash];
      var map;
      if (obj && obj.type === 'tree') map = flattenTree(repo.objects, hash);
      else map = commitFileMap(repo.objects, hash);
      var prefix = normalizeDirPrefix(opts2.path);
      return sortedKeys(map)
        .filter(function (p) { return !prefix || isUnderDir(p, prefix); })
        .map(function (p) {
          var blob = repo.objects[map[p]];
          return {
            path: p,
            hash: map[p],
            short: shortHash(map[p]),
            type: 'blob',
            size: blob ? byteLengthUtf8(blob.content) : 0,
            lines: blob ? splitLines(blob.content).length : 0
          };
        });
    };
    repo.lsTree = repo.listTree;
    // 讀取某個 ref 版本中的檔案內容。
    repo.readFileAt = function (ref, path) {
      var map = commitContentMap(repo.objects, repo.revParse(ref));
      var p = normalizePath(path);
      if (!has(map, p)) throw enoent('該版本中找不到檔案：' + p + ' @ ' + ref);
      return map[p];
    };

    repo.show = function (ref) {
      var hash = ref ? repo.revParse(ref) : headHash();
      if (!hash) throw enoent('尚無 commit 可顯示');
      var obj = repo.objects[hash];
      if (!obj) throw enoent('找不到物件：' + ref);
      if (obj.type === 'blob') {
        return {
          hash: hash, short: shortHash(hash), type: 'blob',
          content: obj.content, size: byteLengthUtf8(obj.content)
        };
      }
      if (obj.type === 'tree') {
        return {
          hash: hash, short: shortHash(hash), type: 'tree',
          entries: clone(obj.entries),
          files: repo.listTree(hash)
        };
      }
      var files = repo.listTree(hash);
      var parentHash = obj.parents && obj.parents.length ? obj.parents[0] : null;
      var changes = repo.diffCommits(parentHash, hash);
      return {
        hash: hash,
        short: shortHash(hash),
        type: 'commit',
        tree: obj.tree,
        parents: (obj.parents || []).slice(),
        parentShorts: (obj.parents || []).map(function (p) { return shortHash(p); }),
        author: clone(obj.author),
        authorText: formatAuthor(obj.author),
        time: obj.time,
        timeText: formatTime(obj.time),
        message: obj.message,
        subject: firstLine(obj.message),
        files: files,
        changes: changes,
        patch: changes.map(function (c) { return c.patch; }).join('')
      };
    };

    /* ---------- log ---------- */

    function logEntry(hash) {
      var commit = repo.objects[hash];
      var labels = [];
      sortedKeys(repo.branches).forEach(function (name) {
        if (repo.branches[name] === hash) labels.push(name);
      });
      sortedKeys(repo.tags).forEach(function (name) {
        if (repo.tags[name] === hash) labels.push('tag: ' + name);
      });
      if (headHash() === hash && repo.HEAD) labels.unshift('HEAD -> ' + repo.HEAD);
      else if (headHash() === hash) labels.unshift('HEAD');
      return {
        hash: hash,
        short: shortHash(hash),
        message: commit.message,
        subject: firstLine(commit.message),
        author: clone(commit.author),
        authorText: formatAuthor(commit.author),
        time: commit.time,
        timeText: formatTime(commit.time),
        parents: (commit.parents || []).slice(),
        parentShorts: (commit.parents || []).map(function (p) { return shortHash(p); }),
        tree: commit.tree,
        labels: labels,
        isMerge: (commit.parents || []).length > 1
      };
    }
    repo._logEntry = logEntry;

    // log(opts{branch|ref, limit, all, path, author, grep, since, until, firstParent})
    repo.log = function (opts2) {
      opts2 = opts2 || {};
      var starts = [];
      if (opts2.all) {
        Object.keys(repo.branches).forEach(function (n) { starts.push(repo.branches[n]); });
        Object.keys(repo.tags).forEach(function (n) { starts.push(repo.tags[n]); });
        if (repo.detachedHead) starts.push(repo.detachedHead);
      } else if (opts2.branch || opts2.ref) {
        starts.push(repo.revParse(opts2.branch || opts2.ref));
      } else {
        var head = headHash();
        if (head) starts.push(head);
      }
      if (!starts.length) return [];
      var hashes;
      if (opts2.firstParent) {
        hashes = [];
        var seenFp = {};
        var queue = starts.slice();
        while (queue.length) {
          var cur = queue.shift();
          while (cur && !seenFp[cur] && repo.objects[cur]) {
            seenFp[cur] = true;
            hashes.push(cur);
            var parents = repo.objects[cur].parents || [];
            cur = parents.length ? parents[0] : null;
          }
        }
        hashes.sort(function (x, y) {
          return (repo.objects[y].time || 0) - (repo.objects[x].time || 0);
        });
      } else {
        hashes = walkCommits(repo.objects, starts, 0);
      }
      var entries = hashes.map(logEntry);
      if (opts2.path) {
        var p = normalizePath(opts2.path);
        entries = entries.filter(function (entry) {
          var curMap = commitFileMap(repo.objects, entry.hash);
          var parents = entry.parents;
          if (!parents.length) return has(curMap, p);
          return parents.some(function (parent) {
            var parentMap = commitFileMap(repo.objects, parent);
            return curMap[p] !== parentMap[p];
          });
        });
      }
      if (opts2.author) {
        var needle = String(opts2.author).toLowerCase();
        entries = entries.filter(function (entry) {
          return entry.authorText.toLowerCase().indexOf(needle) >= 0;
        });
      }
      if (opts2.grep) {
        var grepNeedle = String(opts2.grep).toLowerCase();
        entries = entries.filter(function (entry) {
          return entry.message.toLowerCase().indexOf(grepNeedle) >= 0;
        });
      }
      if (opts2.since !== undefined) {
        entries = entries.filter(function (e) { return e.time >= opts2.since; });
      }
      if (opts2.until !== undefined) {
        entries = entries.filter(function (e) { return e.time <= opts2.until; });
      }
      if (opts2.mergesOnly) entries = entries.filter(function (e) { return e.isMerge; });
      if (opts2.noMerges) entries = entries.filter(function (e) { return !e.isMerge; });
      var limit = opts2.limit === undefined ? 0 : clampInt(opts2.limit, 0, 100000, 0);
      if (limit > 0) entries = entries.slice(0, limit);
      return entries;
    };

    repo.formatLog = function (opts2) {
      opts2 = opts2 || {};
      var entries = repo.log(opts2);
      if (opts2.oneline) {
        return entries.map(function (e) {
          var label = e.labels.length ? ' (' + e.labels.join(', ') + ')' : '';
          return e.short + label + ' ' + e.subject;
        }).join('\n');
      }
      return entries.map(function (e) {
        var lines = ['commit ' + e.hash];
        if (e.labels.length) lines[0] += ' (' + e.labels.join(', ') + ')';
        if (e.parents.length > 1) {
          lines.push('Merge: ' + e.parentShorts.join(' '));
        }
        lines.push('Author: ' + e.authorText);
        lines.push('Date:   ' + e.timeText);
        lines.push('');
        e.message.split('\n').forEach(function (l) { lines.push('    ' + l); });
        return lines.join('\n');
      }).join('\n\n');
    };

    repo.shortlog = function (opts2) {
      var byAuthor = {};
      repo.log(opts2 || {}).forEach(function (e) {
        var key = e.authorText;
        if (!byAuthor[key]) byAuthor[key] = { author: e.author, authorText: key, count: 0, subjects: [] };
        byAuthor[key].count++;
        byAuthor[key].subjects.push(e.subject);
      });
      return Object.keys(byAuthor).map(function (k) { return byAuthor[k]; })
        .sort(function (x, y) { return y.count - x.count; });
    };

    // describe：最近標籤 + 距離 + 短雜湊，如 v1.0-3-gabc1234。
    repo.describe = function (ref) {
      var hash = ref ? repo.revParse(ref) : headHash();
      if (!hash) throw enoent('尚無 commit，無法 describe');
      var ancestors = ancestorSet(repo.objects, hash);
      var best = null;
      sortedKeys(repo.tags).forEach(function (name) {
        var tagHash = repo.tags[name];
        if (!ancestors[tagHash]) return;
        var tagAncestors = ancestorSet(repo.objects, tagHash);
        var distance = Object.keys(ancestors).filter(function (h) {
          return !tagAncestors[h];
        }).length;
        if (!best || distance < best.distance) {
          best = { name: name, hash: tagHash, distance: distance };
        }
      });
      if (!best) return shortHash(hash);
      if (best.distance === 0) return best.name;
      return best.name + '-' + best.distance + '-g' + shortHash(hash);
    };

    repo.reflog = function (limit) {
      var entries = repo.reflogEntries.slice().reverse().map(function (e, idx) {
        return {
          index: idx,
          action: e.action,
          from: e.from,
          to: e.to,
          short: e.to ? shortHash(e.to) : '',
          branch: e.branch,
          message: e.message,
          time: e.time,
          timeText: formatTime(e.time)
        };
      });
      if (limit) entries = entries.slice(0, clampInt(limit, 0, 10000, 0));
      return entries;
    };

    /* ---------- 分支與 checkout ---------- */

    repo.branch = function (name, fromRef, opts2) {
      opts2 = opts2 || {};
      var branchName = validateRefName(name, '分支名稱');
      if (has(repo.branches, branchName) && !opts2.force) {
        throw eexist('分支已存在：' + branchName);
      }
      if (has(repo.tags, branchName) && !opts2.force) {
        throw eexist('同名標籤已存在：' + branchName);
      }
      var hash;
      if (fromRef) hash = repo.revParse(fromRef);
      else {
        hash = headHash();
        if (!hash) throw einval('尚無 commit，無法建立分支（請先完成第一次 commit）');
      }
      requireCommit(hash, fromRef || 'HEAD');
      repo.branches[branchName] = hash;
      recordReflog('branch', null, hash, '建立分支 ' + branchName);
      return { name: branchName, hash: hash, short: shortHash(hash) };
    };

    repo.branches = callableRefMap(repo.branches, function () {
      return sortedKeys(repo.branches).map(function (name) {
        var hash = repo.branches[name];
        var commit = repo.objects[hash];
        return {
          name: name,
          hash: hash,
          short: shortHash(hash),
          current: repo.HEAD === name,
          subject: commit ? firstLine(commit.message) : '',
          time: commit ? commit.time : null,
          author: commit ? clone(commit.author) : null
        };
      });
    });
    repo.hasBranch = function (name) { return has(repo.branches, name); };

    repo.deleteBranch = function (name, opts2) {
      opts2 = opts2 || {};
      if (!has(repo.branches, name)) throw enoent('找不到分支：' + name);
      if (repo.HEAD === name) throw einval('不可刪除目前所在的分支：' + name);
      var hash = repo.branches[name];
      var head = headHash();
      if (!opts2.force && head && !isAncestorIn(repo.objects, hash, head)) {
        throw einval('分支 ' + name + ' 尚未合併到目前分支（使用 force 可強制刪除）');
      }
      delete repo.branches[name];
      recordReflog('delete-branch', hash, null, '刪除分支 ' + name);
      return { name: name, hash: hash, short: shortHash(hash) };
    };
    repo.renameBranch = function (oldName, newName) {
      if (!has(repo.branches, oldName)) throw enoent('找不到分支：' + oldName);
      var target = validateRefName(newName, '分支名稱');
      if (has(repo.branches, target)) throw eexist('分支已存在：' + target);
      repo.branches[target] = repo.branches[oldName];
      delete repo.branches[oldName];
      if (repo.HEAD === oldName) repo.HEAD = target;
      recordReflog('rename-branch', repo.branches[target], repo.branches[target],
        oldName + ' -> ' + target);
      return { name: target, hash: repo.branches[target] };
    };

    // checkout(nameOrHash, opts{force, create})：
    // 切換分支或 detached 到某 commit。髒檔案若在目標版本內容與目前 HEAD
    // 相同則保留變更；若會被覆寫則拒絕（force 可強制捨棄）。
    repo.checkout = function (nameOrHash, opts2) {
      opts2 = opts2 || {};
      var targetBranch = null;
      var targetHash = null;
      if (opts2.create || opts2.b) {
        var created = repo.branch(nameOrHash, opts2.from || undefined);
        targetBranch = created.name;
        targetHash = created.hash;
      } else if (has(repo.branches, nameOrHash)) {
        targetBranch = nameOrHash;
        targetHash = repo.branches[nameOrHash];
      } else {
        targetHash = repo.revParse(nameOrHash);
        requireCommit(targetHash, nameOrHash);
      }
      if (targetBranch && targetBranch === repo.HEAD && !opts2.force) {
        return {
          branch: targetBranch, hash: targetHash, detached: false,
          alreadyOn: true, message: '已在分支 ' + targetBranch + ' 上'
        };
      }
      var currentMap = headContentMap();
      var targetMap = commitContentMap(repo.objects, targetHash);
      var indexMap = indexContentMap();
      var carried = {}; // path -> {worktree, indexHash|null}
      if (!opts2.force) {
        var blockers = [];
        var allPaths = {};
        Object.keys(currentMap).forEach(function (p) { allPaths[p] = true; });
        Object.keys(targetMap).forEach(function (p) { allPaths[p] = true; });
        Object.keys(repo.workingTree).forEach(function (p) { allPaths[p] = true; });
        Object.keys(repo.index).forEach(function (p) { allPaths[p] = true; });
        sortedKeys(allPaths).forEach(function (path) {
          var inWorktree = has(repo.workingTree, path);
          var worktreeContent = inWorktree ? repo.workingTree[path] : undefined;
          var indexContent = has(indexMap, path) ? indexMap[path] : undefined;
          var headContent = has(currentMap, path) ? currentMap[path] : undefined;
          var targetContent = has(targetMap, path) ? targetMap[path] : undefined;
          var dirtyWorktree = worktreeContent !== indexContent;
          var dirtyIndex = indexContent !== headContent;
          var untracked = inWorktree && !has(repo.index, path) &&
            !has(currentMap, path);
          if (untracked) {
            if (targetContent !== undefined && targetContent !== worktreeContent) {
              blockers.push(path + '（未追蹤檔案會被覆寫）');
            } else if (targetContent === undefined) {
              carried[path] = { worktree: worktreeContent, indexHash: null };
            }
            return;
          }
          if (!dirtyWorktree && !dirtyIndex) return;
          if (targetContent === headContent) {
            // 目標未改此檔：保留本地變更。
            carried[path] = {
              worktree: worktreeContent,
              indexHash: has(repo.index, path) ? repo.index[path] : null,
              deleted: !inWorktree
            };
          } else if (worktreeContent === targetContent &&
                     indexContent === targetContent) {
            // 本地變更恰好等於目標：無衝突。
            return;
          } else {
            blockers.push(path + '（本地變更會被覆寫）');
          }
        });
        if (blockers.length) {
          throw econfl('checkout 會覆寫本地變更，請先 commit/stash 或使用 force：' +
            blockers.join(', '));
        }
      }
      var fromHash = headHash();
      applyContentMap(targetMap);
      Object.keys(carried).forEach(function (path) {
        var c = carried[path];
        if (c.deleted) delete repo.workingTree[path];
        else if (c.worktree !== undefined) repo.workingTree[path] = c.worktree;
        if (c.indexHash) repo.index[path] = c.indexHash;
        else if (c.indexHash === null && !has(targetMap, path)) {
          delete repo.index[path];
        }
      });
      if (targetBranch) {
        repo.HEAD = targetBranch;
        repo.detachedHead = null;
      } else {
        repo.HEAD = null;
        repo.detachedHead = targetHash;
      }
      repo.merging = null;
      repo.cherryPicking = null;
      recordReflog('checkout', fromHash, targetHash,
        targetBranch ? '切換到分支 ' + targetBranch : 'detached HEAD ' + shortHash(targetHash));
      return {
        branch: targetBranch,
        hash: targetHash,
        short: shortHash(targetHash),
        detached: !targetBranch,
        message: targetBranch ? '已切換到分支 ' + targetBranch
          : '已切換到 detached HEAD ' + shortHash(targetHash)
      };
    };
    repo.switchBranch = repo.checkout;

    repo.isAncestor = function (maybeAncestor, descendant) {
      return isAncestorIn(
        repo.objects,
        repo.revParse(maybeAncestor),
        descendant ? repo.revParse(descendant) : headHash()
      );
    };
    repo.mergeBase = function (a, b) {
      return mergeBaseIn(repo.objects, repo.revParse(a), repo.revParse(b));
    };

    /* ---------- diff ---------- */

    function isBinaryContent(text) {
      return typeof text === 'string' && text.indexOf('\0') >= 0;
    }
    function patchFor(path, oldContent, newContent) {
      if (oldContent === newContent) return '';
      var lines = ['diff --git a/' + path + ' b/' + path];
      if (oldContent === null || oldContent === undefined) {
        lines.push('new file');
      } else if (newContent === null || newContent === undefined) {
        lines.push('deleted file');
      }
      if (isBinaryContent(oldContent || '') || isBinaryContent(newContent || '')) {
        lines.push('Binary files a/' + path + ' and b/' + path + ' differ');
        return lines.join('\n') + '\n';
      }
      var body = unifiedDiff(oldContent || '', newContent || '', {
        oldName: oldContent === null || oldContent === undefined ? '/dev/null' : 'a/' + path,
        newName: newContent === null || newContent === undefined ? '/dev/null' : 'b/' + path,
        context: 3
      });
      if (!body) {
        // 僅結尾換行差異等 splitLines 無法呈現的情況。
        body = '--- ' + (oldContent == null ? '/dev/null' : 'a/' + path) + '\n' +
          '+++ ' + (newContent == null ? '/dev/null' : 'b/' + path) + '\n' +
          '@@ 內容僅結尾換行不同 @@\n';
      }
      return lines.join('\n') + '\n' + body;
    }
    repo._patchFor = patchFor;

    function diffMaps(before, after, onlyPath) {
      var changes = compareMaps(before, after).filter(function (c) {
        return !onlyPath || c.path === onlyPath || isUnderDir(c.path, onlyPath);
      });
      return changes.map(function (c) {
        var oldContent = has(before, c.path) ? before[c.path] : null;
        var newContent = has(after, c.path) ? after[c.path] : null;
        var st = diffStats(oldContent || '', newContent || '');
        return {
          path: c.path,
          status: c.status,
          patch: patchFor(c.path, oldContent, newContent),
          additions: st.additions,
          deletions: st.deletions,
          oldHash: oldContent === null ? null : hashObject('blob', oldContent),
          newHash: newContent === null ? null : hashObject('blob', newContent)
        };
      });
    }
    repo._diffMaps = diffMaps;

    // diffWorking(path?)：index -> 工作樹（已追蹤檔案）；指定未追蹤路徑時視為新增。
    repo.diffWorking = function (path) {
      var onlyPath = path ? normalizeDirPrefix(path) : null;
      var before = indexContentMap();
      var after = {};
      Object.keys(before).forEach(function (p) {
        if (has(repo.workingTree, p)) after[p] = repo.workingTree[p];
      });
      if (onlyPath && has(repo.workingTree, onlyPath) && !has(before, onlyPath)) {
        after[onlyPath] = repo.workingTree[onlyPath];
      }
      return diffMaps(before, after, onlyPath)
        .map(function (c) { return c.patch; }).join('');
    };
    // diffStaged(path?)：HEAD -> index。
    repo.diffStaged = function (path) {
      var onlyPath = path ? normalizeDirPrefix(path) : null;
      return diffMaps(headContentMap(), indexContentMap(), onlyPath)
        .map(function (c) { return c.patch; }).join('');
    };
    repo.diffCached = repo.diffStaged;

    // diffCommits(a, b)：a 可為 null（空樹）。回傳 [{path,status,patch,...}]。
    repo.diffCommits = function (a, b) {
      var before = a ? commitContentMap(repo.objects, repo.revParse(a)) : {};
      var after = b ? commitContentMap(repo.objects, repo.revParse(b)) : {};
      return diffMaps(before, after, null);
    };
    repo.diffRefs = repo.diffCommits;

    // 通用 diff：diff() 工作樹、diff({staged:true})、diff({from,to})、diff(path)
    repo.diff = function (arg) {
      if (typeof arg === 'string') return repo.diffWorking(arg);
      var opts2 = arg || {};
      if (opts2.from || opts2.to) {
        return repo.diffCommits(opts2.from || null, opts2.to || 'HEAD')
          .map(function (c) { return c.patch; }).join('');
      }
      if (opts2.staged || opts2.cached) return repo.diffStaged(opts2.path);
      return repo.diffWorking(opts2.path);
    };
    repo.diffStat = function (a, b) {
      var changes;
      if (a === 'staged' || (a && a.staged)) {
        changes = diffMaps(headContentMap(), indexContentMap(), null);
      } else if (a === 'working' || a === undefined || (a && a.working)) {
        var before = indexContentMap();
        var after = {};
        Object.keys(before).forEach(function (p) {
          if (has(repo.workingTree, p)) after[p] = repo.workingTree[p];
        });
        changes = diffMaps(before, after, null);
      } else {
        changes = repo.diffCommits(a, b || 'HEAD');
      }
      var totalAdd = 0;
      var totalDel = 0;
      var files = changes.map(function (c) {
        totalAdd += c.additions;
        totalDel += c.deletions;
        return {
          path: c.path, status: c.status,
          additions: c.additions, deletions: c.deletions
        };
      });
      return {
        files: files,
        filesChanged: files.length,
        additions: totalAdd,
        deletions: totalDel
      };
    };
    repo.formatDiffStat = function (a, b) {
      var stat = repo.diffStat(a, b);
      if (!stat.filesChanged) return '';
      var maxPath = 0;
      stat.files.forEach(function (f) {
        maxPath = Math.max(maxPath, f.path.length);
      });
      var lines = stat.files.map(function (f) {
        var name = f.path;
        while (name.length < maxPath) name += ' ';
        var bar = '';
        var total = f.additions + f.deletions;
        var scale = total > 40 ? 40 / total : 1;
        var i;
        for (i = 0; i < Math.round(f.additions * scale); i++) bar += '+';
        for (i = 0; i < Math.round(f.deletions * scale); i++) bar += '-';
        return ' ' + name + ' | ' + total + ' ' + bar;
      });
      lines.push(' ' + stat.filesChanged + ' 個檔案變更，新增 ' +
        stat.additions + ' 行，刪除 ' + stat.deletions + ' 行');
      return lines.join('\n');
    };
    // format-patch 風格匯出（供分享/套用）。
    repo.exportPatch = function (a, b) {
      var fromHash = a ? repo.revParse(a) : null;
      var toHash = b ? repo.revParse(b) : headHash();
      if (!toHash) throw enoent('尚無 commit 可匯出');
      var commit = requireCommit(toHash, b || 'HEAD');
      var changes = repo.diffCommits(fromHash, toHash);
      var lines = [
        'From ' + toHash + ' Mon Sep 17 00:00:00 2001',
        'From: ' + formatAuthor(commit.author),
        'Date: ' + formatTime(commit.time),
        'Subject: [PATCH] ' + firstLine(commit.message),
        '',
        '---'
      ];
      changes.forEach(function (c) { lines.push(c.patch.replace(/\n$/, '')); });
      return lines.join('\n') + '\n';
    };

    /* ---------- 三方合併引擎（內容對照表層級） ---------- */

    // base/ours/theirs 為 {path: content}。回傳 {merged, conflicts, details}。
    function mergeContentMaps(base, ours, theirs, labels) {
      labels = labels || {};
      var oursLabel = labels.ours || 'HEAD';
      var theirsLabel = labels.theirs || 'incoming';
      var paths = {};
      [base, ours, theirs].forEach(function (map) {
        Object.keys(map).forEach(function (p) { paths[p] = true; });
      });
      var merged = {};
      var conflicts = [];
      var details = [];
      sortedKeys(paths).forEach(function (path) {
        var b = has(base, path) ? base[path] : undefined;
        var o = has(ours, path) ? ours[path] : undefined;
        var t = has(theirs, path) ? theirs[path] : undefined;
        if (o === t) {
          if (o !== undefined) merged[path] = o;
          return;
        }
        if (b === o) {
          if (t !== undefined) merged[path] = t;
          return;
        }
        if (b === t) {
          if (o !== undefined) merged[path] = o;
          return;
        }
        if (o === undefined || t === undefined) {
          // 一方刪除、另一方修改 -> 衝突，保留修改方內容並加上標記。
          var kept = o === undefined ? t : o;
          var deletedBy = o === undefined ? oursLabel : theirsLabel;
          conflicts.push(path);
          details.push({
            path: path, kind: 'delete/modify', deletedBy: deletedBy
          });
          merged[path] =
            '<<<<<<< ' + oursLabel + '\n' +
            (o === undefined ? '' : ensureTrailingNewline(o)) +
            '=======\n' +
            (t === undefined ? '' : ensureTrailingNewline(t)) +
            '>>>>>>> ' + theirsLabel + '\n';
          if (kept === '') merged[path] = merged[path];
          return;
        }
        var result = merge3(b || '', o, t, {
          oursLabel: oursLabel,
          theirsLabel: theirsLabel,
          baseLabel: 'base'
        });
        merged[path] = result.text;
        if (!result.ok) {
          conflicts.push(path);
          details.push({
            path: path,
            kind: b === undefined ? 'add/add' : 'content',
            hunks: result.conflicts.length
          });
        }
      });
      return { merged: merged, conflicts: conflicts, details: details };
    }
    function ensureTrailingNewline(text) {
      if (text === '') return '';
      return text.charAt(text.length - 1) === '\n' ? text : text + '\n';
    }
    repo._mergeContentMaps = mergeContentMaps;

    function assertNoPendingOperation(action) {
      if (repo.merging) {
        throw econfl('已有合併進行中，請先完成 commit 或 abortMerge()，再' + action);
      }
      if (repo.cherryPicking) {
        throw econfl('已有 cherry-pick/revert 進行中，請先完成 commit 或 abortMerge()，再' + action);
      }
    }
    function assertCleanFor(action, allowUntracked) {
      var st = repo.status();
      var dirty = st.staged.concat(st.modified).concat(st.deleted);
      if (!allowUntracked) dirty = dirty.concat(st.untracked);
      if (dirty.length) {
        throw econfl(action + ' 前工作樹必須乾淨，尚有變更：' +
          dirty.map(function (e) { return e.path; }).join(', '));
      }
      return st;
    }
    repo._assertCleanFor = assertCleanFor;

    /* ---------- merge ---------- */

    // merge(name, opts{message, author, noCommit, force})
    // -> {ok, fastForward, commit, conflicts:[paths], message, alreadyUpToDate?}
    repo.merge = function (name, opts2) {
      opts2 = opts2 || {};
      if (!name) throw einval('merge 需要指定分支或 ref');
      assertNoPendingOperation('合併');
      var targetHash = repo.revParse(name);
      requireCommit(targetHash, name);
      var head = headHash();
      var label = has(repo.branches, name) ? name : shortHash(targetHash);

      if (head && isAncestorIn(repo.objects, targetHash, head)) {
        return {
          ok: true, fastForward: false, alreadyUpToDate: true,
          commit: head, conflicts: [], message: '已是最新（already up to date）'
        };
      }
      if (!opts2.force) assertCleanFor('合併', true);

      if (!head || isAncestorIn(repo.objects, head, targetHash)) {
        // Fast-forward（或空儲存庫直接採用目標）。
        var targetMap = commitContentMap(repo.objects, targetHash);
        var untrackedBlockers = sortedKeys(repo.workingTree).filter(function (p) {
          return !has(repo.index, p) && has(targetMap, p) &&
            repo.workingTree[p] !== targetMap[p];
        });
        if (untrackedBlockers.length && !opts2.force) {
          throw econfl('合併會覆寫未追蹤檔案：' + untrackedBlockers.join(', '));
        }
        var preservedUntracked = {};
        sortedKeys(repo.workingTree).forEach(function (p) {
          if (!has(repo.index, p) && !has(targetMap, p)) {
            preservedUntracked[p] = repo.workingTree[p];
          }
        });
        applyContentMap(targetMap);
        Object.keys(preservedUntracked).forEach(function (p) {
          repo.workingTree[p] = preservedUntracked[p];
        });
        setHeadTo(targetHash, 'merge-ff', 'Fast-forward 到 ' + label);
        return {
          ok: true, fastForward: true, commit: targetHash, conflicts: [],
          message: 'Fast-forward 到 ' + shortHash(targetHash)
        };
      }

      var baseHash = mergeBaseIn(repo.objects, head, targetHash);
      var baseMap = baseHash ? commitContentMap(repo.objects, baseHash) : {};
      var oursMap = commitContentMap(repo.objects, head);
      var theirsMap = commitContentMap(repo.objects, targetHash);
      var result = mergeContentMaps(baseMap, oursMap, theirsMap, {
        ours: repo.HEAD || 'HEAD',
        theirs: label
      });
      var preserved = {};
      sortedKeys(repo.workingTree).forEach(function (p) {
        if (!has(repo.index, p) && !has(result.merged, p)) {
          preserved[p] = repo.workingTree[p];
        }
      });
      var mergeMessage = opts2.message ||
        ("Merge branch '" + label + "'" +
          (repo.HEAD && repo.HEAD !== 'main' ? ' into ' + repo.HEAD : ''));

      if (result.conflicts.length) {
        repo.workingTree = clone(result.merged);
        Object.keys(preserved).forEach(function (p) {
          repo.workingTree[p] = preserved[p];
        });
        // index 保留 ours 版本，使用者解決後 stage 即完成。
        repo.index = commitFileMap(repo.objects, head);
        repo.merging = {
          target: targetHash,
          name: label,
          base: baseHash,
          conflicts: result.conflicts.slice(),
          details: result.details,
          message: mergeMessage,
          startedAt: now()
        };
        recordReflog('merge-conflict', head, head,
          '合併 ' + label + ' 發生衝突：' + result.conflicts.join(', '));
        return {
          ok: false, fastForward: false, commit: null,
          conflicts: result.conflicts.slice(),
          details: result.details,
          base: baseHash,
          message: '合併衝突：' + result.conflicts.join(', ') +
            '（解決後 stage 並 commit，或 abortMerge()）'
        };
      }

      applyContentMap(result.merged);
      Object.keys(preserved).forEach(function (p) {
        repo.workingTree[p] = preserved[p];
      });
      repo.merging = {
        target: targetHash, name: label, base: baseHash,
        conflicts: [], details: [], message: mergeMessage, startedAt: now()
      };
      if (opts2.noCommit) {
        return {
          ok: true, fastForward: false, commit: null, conflicts: [],
          base: baseHash, message: '合併完成但尚未 commit（noCommit）'
        };
      }
      var commitHash = repo.commit(mergeMessage, opts2.author, { force: true });
      return {
        ok: true, fastForward: false, commit: commitHash, conflicts: [],
        base: baseHash, message: mergeMessage
      };
    };

    repo.abortMerge = function () {
      if (!repo.merging && !repo.cherryPicking) {
        throw einval('目前沒有進行中的合併/cherry-pick 可中止');
      }
      var head = headHash();
      var preserved = {};
      var headMap = headContentMap();
      sortedKeys(repo.workingTree).forEach(function (p) {
        if (!has(repo.index, p) && !has(headMap, p) &&
            !(repo.merging && repo.merging.conflicts.indexOf(p) >= 0) &&
            !(repo.cherryPicking && repo.cherryPicking.conflicts.indexOf(p) >= 0)) {
          preserved[p] = repo.workingTree[p];
        }
      });
      applyContentMap(headMap);
      Object.keys(preserved).forEach(function (p) {
        repo.workingTree[p] = preserved[p];
      });
      var what = repo.merging ? '合併' : 'cherry-pick/revert';
      repo.merging = null;
      repo.cherryPicking = null;
      recordReflog('abort', head, head, '中止' + what);
      return { ok: true, message: '已中止' + what + '，工作樹還原至 HEAD' };
    };
    repo.mergeState = function () {
      if (repo.merging) return clone(repo.merging);
      if (repo.cherryPicking) return clone(repo.cherryPicking);
      return null;
    };

    /* ---------- revert / cherry-pick ---------- */

    function applyThreeWayToHead(baseMap, theirsMap, labels) {
      var oursMap = headContentMap();
      var result = mergeContentMaps(baseMap, oursMap, theirsMap, labels);
      var preserved = {};
      sortedKeys(repo.workingTree).forEach(function (p) {
        if (!has(repo.index, p) && !has(result.merged, p)) {
          preserved[p] = repo.workingTree[p];
        }
      });
      if (result.conflicts.length) {
        repo.workingTree = clone(result.merged);
        Object.keys(preserved).forEach(function (p) {
          repo.workingTree[p] = preserved[p];
        });
        repo.index = headFileMap();
      } else {
        applyContentMap(result.merged);
        Object.keys(preserved).forEach(function (p) {
          repo.workingTree[p] = preserved[p];
        });
      }
      return result;
    }

    // cherryPick(hash, opts) -> {ok, conflicts, commit?, empty?}
    repo.cherryPick = function (ref, opts2) {
      opts2 = opts2 || {};
      assertNoPendingOperation('cherry-pick');
      var hash = repo.revParse(ref);
      var commit = requireCommit(hash, ref);
      if (!headHash()) throw einval('尚無 commit，無法 cherry-pick');
      if (!opts2.force) assertCleanFor('cherry-pick', true);
      var parentHash = commit.parents && commit.parents.length
        ? commit.parents[0] : null;
      var baseMap = parentHash ? commitContentMap(repo.objects, parentHash) : {};
      var theirsMap = commitContentMap(repo.objects, hash);
      var result = applyThreeWayToHead(baseMap, theirsMap, {
        ours: repo.HEAD || 'HEAD',
        theirs: shortHash(hash)
      });
      if (result.conflicts.length) {
        repo.cherryPicking = {
          kind: 'cherry-pick', target: hash,
          conflicts: result.conflicts.slice(), details: result.details,
          message: commit.message, startedAt: now()
        };
        return {
          ok: false, commit: null, conflicts: result.conflicts.slice(),
          details: result.details,
          message: 'cherry-pick 衝突：' + result.conflicts.join(', ')
        };
      }
      if (mapsEqual(headContentMap(), result.merged)) {
        applyContentMap(headContentMap());
        return {
          ok: true, commit: headHash(), conflicts: [], empty: true,
          message: 'cherry-pick 無變更（可能已套用）'
        };
      }
      repo.cherryPicking = {
        kind: 'cherry-pick', target: hash, conflicts: [],
        message: commit.message, startedAt: now()
      };
      var newHash = repo.commit(
        opts2.message || commit.message,
        opts2.author || commit.author,
        { force: true }
      );
      return {
        ok: true, commit: newHash, conflicts: [],
        message: firstLine(commit.message)
      };
    };

    // revert(hash, opts) -> 新 commit 雜湊（衝突時拋錯並留下衝突標記）。
    repo.revert = function (ref, opts2) {
      opts2 = opts2 || {};
      assertNoPendingOperation('revert');
      var hash = repo.revParse(ref);
      var commit = requireCommit(hash, ref);
      if (!headHash()) throw einval('尚無 commit，無法 revert');
      if (!opts2.force) assertCleanFor('revert', true);
      var parentHash = commit.parents && commit.parents.length
        ? commit.parents[0] : null;
      var baseMap = commitContentMap(repo.objects, hash);
      var theirsMap = parentHash ? commitContentMap(repo.objects, parentHash) : {};
      var result = applyThreeWayToHead(baseMap, theirsMap, {
        ours: repo.HEAD || 'HEAD',
        theirs: 'revert ' + shortHash(hash)
      });
      var message = opts2.message ||
        ('Revert "' + firstLine(commit.message) + '"\n\nThis reverts commit ' + hash + '.');
      if (result.conflicts.length) {
        repo.cherryPicking = {
          kind: 'revert', target: hash,
          conflicts: result.conflicts.slice(), details: result.details,
          message: message, startedAt: now()
        };
        throw econfl('revert 衝突：' + result.conflicts.join(', ') +
          '（解決後 stage 並 commit，或 abortMerge()）');
      }
      if (mapsEqual(headContentMap(), result.merged)) {
        applyContentMap(headContentMap());
        throw einval('revert 無變更：該 commit 的變更已不存在於目前版本');
      }
      repo.cherryPicking = {
        kind: 'revert', target: hash, conflicts: [],
        message: message, startedAt: now()
      };
      return repo.commit(message, opts2.author, { force: true });
    };

    /* ---------- blame ---------- */

    // blame(path, ref?) -> [{line, text, hash, short, author, time, subject}]
    // 沿歷史回溯：每行歸屬到「首次引入該行內容」的 commit。
    repo.blame = function (path, ref) {
      var p = normalizePath(path);
      var startHash = ref ? repo.revParse(ref) : headHash();
      if (!startHash) throw enoent('尚無 commit，無法 blame');
      var startMap = commitContentMap(repo.objects, startHash);
      if (!has(startMap, p)) throw enoent('該版本中找不到檔案：' + p);
      var startLines = splitLines(startMap[p]);
      var result = startLines.map(function (text, idx) {
        return { line: idx + 1, text: text, hash: null };
      });
      // 工作佇列：{commit, items:[{resultIdx, text}]}
      var stack = [{
        commit: startHash,
        items: result.map(function (r, idx) {
          return { resultIdx: idx, text: r.text };
        })
      }];
      var guard = 0;
      while (stack.length) {
        if (++guard > 100000) throw einval('blame 歷史過深，中止');
        var job = stack.pop();
        if (!job.items.length) continue;
        var commit = repo.objects[job.commit];
        if (!commit || commit.type !== 'commit') {
          job.items.forEach(function (item) {
            result[item.resultIdx].hash = job.commit;
          });
          continue;
        }
        var parents = commit.parents || [];
        if (!parents.length) {
          job.items.forEach(function (item) {
            result[item.resultIdx].hash = job.commit;
          });
          continue;
        }
        // 選與目前檔案行對齊最多的 parent 繼續追溯。
        var currentLines = job.items.map(function (item) { return item.text; });
        var best = null;
        parents.forEach(function (parentHash) {
          var parentMap = commitContentMap(repo.objects, parentHash);
          if (!has(parentMap, p)) return;
          var parentLines = splitLines(parentMap[p]);
          var ops = diffLines(parentLines.join('\n'), currentLines.join('\n'));
          var matched = {};
          var matchCount = 0;
          ops.forEach(function (op) {
            if (op.type === 'context' && op.newLine !== null) {
              matched[op.newLine - 1] = true;
              matchCount++;
            }
          });
          if (!best || matchCount > best.matchCount) {
            best = { parentHash: parentHash, matched: matched, matchCount: matchCount };
          }
        });
        if (!best) {
          job.items.forEach(function (item) {
            result[item.resultIdx].hash = job.commit;
          });
          continue;
        }
        var carried = [];
        job.items.forEach(function (item, idx) {
          if (best.matched[idx]) carried.push(item);
          else result[item.resultIdx].hash = job.commit;
        });
        if (carried.length) {
          stack.push({ commit: best.parentHash, items: carried });
        }
      }
      return result.map(function (r) {
        var commit = repo.objects[r.hash];
        return {
          line: r.line,
          text: r.text,
          hash: r.hash,
          short: r.hash ? shortHash(r.hash) : '',
          author: commit ? clone(commit.author) : null,
          authorText: commit ? formatAuthor(commit.author) : '',
          time: commit ? commit.time : null,
          timeText: commit ? formatTime(commit.time) : '',
          subject: commit ? firstLine(commit.message) : ''
        };
      });
    };
    repo.annotate = repo.blame;

    /* ---------- stash ---------- */

    // stash(message?, opts{includeUntracked})：保存 index+工作樹後還原至 HEAD。
    repo.stash = function (message, opts2) {
      if (isPlainObject(message)) {
        opts2 = message;
        message = opts2.message;
      }
      opts2 = opts2 || {};
      var st = repo.status();
      var hasChanges = st.staged.length || st.modified.length || st.deleted.length ||
        (opts2.includeUntracked && st.untracked.length);
      if (!hasChanges) throw einval('沒有本地變更可 stash');
      var headMap = headContentMap();
      var entry = {
        message: message || ('WIP on ' + (repo.HEAD || 'detached HEAD') +
          ': ' + (headHash() ? shortHash(headHash()) : '（無 commit）')),
        branch: repo.HEAD,
        head: headHash(),
        time: now(),
        index: clone(repo.index),
        workingTree: {},
        untracked: []
      };
      // 只保存與 HEAD 不同的已追蹤檔案，以及（選擇性）未追蹤檔案。
      var tracked = {};
      Object.keys(headMap).forEach(function (p) { tracked[p] = true; });
      Object.keys(repo.index).forEach(function (p) { tracked[p] = true; });
      sortedKeys(tracked).forEach(function (p) {
        if (has(repo.workingTree, p)) entry.workingTree[p] = repo.workingTree[p];
        else entry.workingTree[p] = null; // null = 已刪除
      });
      if (opts2.includeUntracked) {
        st.untracked.forEach(function (e) {
          entry.workingTree[e.path] = repo.workingTree[e.path];
          entry.untracked.push(e.path);
        });
      }
      // 確保 stash 內容的 blob 都進物件庫（gc 可達性）。
      Object.keys(entry.workingTree).forEach(function (p) {
        if (entry.workingTree[p] !== null) {
          storeBlob(repo.objects, entry.workingTree[p]);
        }
      });
      repo.stashes.unshift(entry);
      var preservedUntracked = {};
      if (!opts2.includeUntracked) {
        st.untracked.forEach(function (e) {
          preservedUntracked[e.path] = repo.workingTree[e.path];
        });
      }
      applyContentMap(headMap);
      Object.keys(preservedUntracked).forEach(function (p) {
        repo.workingTree[p] = preservedUntracked[p];
      });
      recordReflog('stash', entry.head, entry.head, entry.message);
      return {
        index: 0,
        message: entry.message,
        branch: entry.branch,
        head: entry.head,
        time: entry.time,
        files: sortedKeys(entry.workingTree)
      };
    };
    repo.stashPush = repo.stash;

    repo.stashList = function () {
      return repo.stashes.map(function (entry, idx) {
        return {
          index: idx,
          ref: 'stash@{' + idx + '}',
          message: entry.message,
          branch: entry.branch,
          head: entry.head,
          short: entry.head ? shortHash(entry.head) : '',
          time: entry.time,
          timeText: formatTime(entry.time),
          files: sortedKeys(entry.workingTree),
          untracked: (entry.untracked || []).slice()
        };
      });
    };

    function applyStashEntry(entry, opts2) {
      opts2 = opts2 || {};
      var conflicts = [];
      if (!opts2.force) {
        Object.keys(entry.workingTree).forEach(function (p) {
          var current = has(repo.workingTree, p) ? repo.workingTree[p] : undefined;
          var stashed = entry.workingTree[p] === null ? undefined : entry.workingTree[p];
          var indexContent = has(repo.index, p)
            ? blobContent(repo.objects, repo.index[p]) : undefined;
          var dirty = current !== indexContent;
          if (dirty && current !== stashed) conflicts.push(p);
          if (!has(repo.index, p) && current !== undefined &&
              stashed !== undefined && current !== stashed &&
              (entry.untracked || []).indexOf(p) >= 0) {
            if (conflicts.indexOf(p) < 0) conflicts.push(p);
          }
        });
      }
      if (conflicts.length) {
        throw econfl('套用 stash 會覆寫本地變更：' + conflicts.join(', ') +
          '（使用 force 可強制套用）');
      }
      Object.keys(entry.workingTree).forEach(function (p) {
        if (entry.workingTree[p] === null) delete repo.workingTree[p];
        else repo.workingTree[p] = entry.workingTree[p];
      });
      if (opts2.restoreIndex !== false && entry.index) {
        // 還原 index：stash 當時的暫存狀態（未追蹤檔不進 index）。
        var untrackedSet = {};
        (entry.untracked || []).forEach(function (p) { untrackedSet[p] = true; });
        Object.keys(entry.index).forEach(function (p) {
          if (!untrackedSet[p]) repo.index[p] = entry.index[p];
        });
        // stash 時已暫存刪除的檔案：從 index 移除。
        var headMap = headFileMap();
        Object.keys(headMap).forEach(function (p) {
          if (has(entry.workingTree, p) && !has(entry.index, p)) {
            delete repo.index[p];
          }
        });
      }
      return sortedKeys(entry.workingTree);
    }

    repo.stashApply = function (index, opts2) {
      var idx = index === undefined ? 0 : clampInt(index, 0, 100000, 0);
      var entry = repo.stashes[idx];
      if (!entry) throw enoent('找不到 stash@{' + idx + '}');
      var files = applyStashEntry(entry, opts2);
      return { ok: true, index: idx, message: entry.message, files: files };
    };
    repo.stashPop = function (index, opts2) {
      if (isPlainObject(index)) {
        opts2 = index;
        index = undefined;
      }
      var idx = index === undefined ? 0 : clampInt(index, 0, 100000, 0);
      var entry = repo.stashes[idx];
      if (!entry) throw enoent('找不到 stash@{' + idx + '}');
      var files = applyStashEntry(entry, opts2);
      repo.stashes.splice(idx, 1);
      recordReflog('stash-pop', entry.head, headHash(), entry.message);
      return { ok: true, index: idx, message: entry.message, files: files };
    };
    repo.stashDrop = function (index) {
      var idx = index === undefined ? 0 : clampInt(index, 0, 100000, 0);
      var entry = repo.stashes[idx];
      if (!entry) throw enoent('找不到 stash@{' + idx + '}');
      repo.stashes.splice(idx, 1);
      return { ok: true, index: idx, message: entry.message };
    };
    repo.stashClear = function () {
      var count = repo.stashes.length;
      repo.stashes = [];
      return { ok: true, cleared: count };
    };
    repo.stashShow = function (index) {
      var idx = index === undefined ? 0 : clampInt(index, 0, 100000, 0);
      var entry = repo.stashes[idx];
      if (!entry) throw enoent('找不到 stash@{' + idx + '}');
      var baseMap = entry.head ? commitContentMap(repo.objects, entry.head) : {};
      var after = clone(baseMap);
      Object.keys(entry.workingTree).forEach(function (p) {
        if (entry.workingTree[p] === null) delete after[p];
        else after[p] = entry.workingTree[p];
      });
      var changes = diffMaps(baseMap, after, null);
      return {
        index: idx,
        message: entry.message,
        branch: entry.branch,
        head: entry.head,
        time: entry.time,
        files: changes.map(function (c) {
          return {
            path: c.path, status: c.status,
            additions: c.additions, deletions: c.deletions
          };
        }),
        patch: changes.map(function (c) { return c.patch; }).join('')
      };
    };

    /* ---------- 標籤 ---------- */

    // tag(name, ref?, opts{message, author, force})：輕量標籤；
    // 帶 message 時記錄 annotated metadata（tags 仍對應 commit 雜湊）。
    repo.tag = function (name, ref, opts2) {
      if (isPlainObject(ref)) {
        opts2 = ref;
        ref = undefined;
      }
      opts2 = opts2 || {};
      var tagName = validateRefName(name, '標籤名稱');
      if (has(repo.tags, tagName) && !opts2.force) {
        throw eexist('標籤已存在：' + tagName);
      }
      var hash = ref ? repo.revParse(ref) : headHash();
      if (!hash) throw einval('尚無 commit，無法建立標籤');
      requireCommit(hash, ref || 'HEAD');
      repo.tags[tagName] = hash;
      if (opts2.message) {
        repo.tagMeta[tagName] = {
          message: String(opts2.message),
          author: parseAuthor(opts2.author, defaultAuthor()),
          time: now(),
          annotated: true
        };
      } else if (has(repo.tagMeta, tagName) && opts2.force) {
        delete repo.tagMeta[tagName];
      }
      recordReflog('tag', null, hash, '建立標籤 ' + tagName);
      return { name: tagName, hash: hash, short: shortHash(hash) };
    };
    repo.tags = callableRefMap(repo.tags, function () {
      return sortedKeys(repo.tags).map(function (name) {
        var hash = repo.tags[name];
        var commit = repo.objects[hash];
        var meta = repo.tagMeta[name] || null;
        return {
          name: name,
          hash: hash,
          short: shortHash(hash),
          annotated: !!meta,
          message: meta ? meta.message : (commit ? firstLine(commit.message) : ''),
          subject: commit ? firstLine(commit.message) : '',
          time: meta ? meta.time : (commit ? commit.time : null),
          author: meta ? clone(meta.author) : (commit ? clone(commit.author) : null)
        };
      });
    });
    repo.hasTag = function (name) { return has(repo.tags, name); };
    repo.deleteTag = function (name) {
      if (!has(repo.tags, name)) throw enoent('找不到標籤：' + name);
      var hash = repo.tags[name];
      delete repo.tags[name];
      delete repo.tagMeta[name];
      recordReflog('delete-tag', hash, null, '刪除標籤 ' + name);
      return { name: name, hash: hash, short: shortHash(hash) };
    };

    /* ---------- reset ---------- */

    // reset(ref?, mode='mixed')：soft 只移 HEAD；mixed 連 index；
    // hard 連工作樹（未追蹤檔案保留）。
    repo.reset = function (ref, mode) {
      if (ref === 'soft' || ref === 'mixed' || ref === 'hard') {
        mode = ref;
        ref = undefined;
      }
      mode = mode || 'mixed';
      if (['soft', 'mixed', 'hard'].indexOf(mode) < 0) {
        throw einval('reset 模式必須是 soft / mixed / hard，收到：' + mode);
      }
      var hash = ref ? repo.revParse(ref) : headHash();
      if (!hash) throw einval('尚無 commit，無法 reset');
      requireCommit(hash, ref || 'HEAD');
      var from = headHash();
      var preservedUntracked = {};
      if (mode === 'hard') {
        var targetMap = commitContentMap(repo.objects, hash);
        sortedKeys(repo.workingTree).forEach(function (p) {
          if (!has(repo.index, p) && !has(targetMap, p)) {
            preservedUntracked[p] = repo.workingTree[p];
          }
        });
      }
      setHeadTo(hash, 'reset-' + mode, 'reset --' + mode + ' 到 ' + shortHash(hash));
      if (mode === 'mixed' || mode === 'hard') {
        repo.index = commitFileMap(repo.objects, hash);
      }
      if (mode === 'hard') {
        applyContentMap(commitContentMap(repo.objects, hash));
        Object.keys(preservedUntracked).forEach(function (p) {
          repo.workingTree[p] = preservedUntracked[p];
        });
        repo.merging = null;
        repo.cherryPicking = null;
      }
      return {
        ok: true, mode: mode, from: from, to: hash, short: shortHash(hash),
        message: 'HEAD 已 reset --' + mode + ' 到 ' + shortHash(hash)
      };
    };

    /* ---------- log 圖（lane 指派） ---------- */

    // graph(opts{limit, all}) -> {nodes, edges, lanes}
    // node: {hash, short, parents, branchLabels, tagLabels, labels,
    //        message, subject, author, time, lane, row}
    // edge: {from, to, fromLane, toLane}
    repo.graph = function (opts2) {
      opts2 = opts2 || {};
      var entries = repo.log({
        all: opts2.all !== false,
        limit: opts2.limit || 0
      });
      var inGraph = {};
      entries.forEach(function (e) { inGraph[e.hash] = true; });
      var branchLabels = {};
      var tagLabels = {};
      sortedKeys(repo.branches).forEach(function (name) {
        var h = repo.branches[name];
        if (!branchLabels[h]) branchLabels[h] = [];
        branchLabels[h].push(name);
      });
      sortedKeys(repo.tags).forEach(function (name) {
        var h = repo.tags[name];
        if (!tagLabels[h]) tagLabels[h] = [];
        tagLabels[h].push(name);
      });
      // Lane 指派：lanes[i] 為「該 lane 正在等待出現的 commit 雜湊」或 null。
      var lanes = [];
      var nodes = [];
      var edges = [];
      function findLane(hash) {
        for (var i = 0; i < lanes.length; i++) {
          if (lanes[i] === hash) return i;
        }
        return -1;
      }
      function freeLane() {
        for (var i = 0; i < lanes.length; i++) {
          if (lanes[i] === null) return i;
        }
        lanes.push(null);
        return lanes.length - 1;
      }
      entries.forEach(function (entry, row) {
        var lane = findLane(entry.hash);
        if (lane < 0) lane = freeLane();
        // 其他等待同一 commit 的 lane 併入本 lane 後釋放。
        for (var i = 0; i < lanes.length; i++) {
          if (i !== lane && lanes[i] === entry.hash) lanes[i] = null;
        }
        var parents = entry.parents.filter(function (p) { return inGraph[p]; });
        var parentLanes = [];
        if (!parents.length) {
          lanes[lane] = null;
        } else {
          // 第一 parent 沿用本 lane；其餘 parent 找既有 lane 或開新 lane。
          lanes[lane] = parents[0];
          parentLanes.push(lane);
          for (var pi = 1; pi < parents.length; pi++) {
            var existing = findLane(parents[pi]);
            if (existing >= 0) {
              parentLanes.push(existing);
            } else {
              var nl = freeLane();
              lanes[nl] = parents[pi];
              parentLanes.push(nl);
            }
          }
        }
        parents.forEach(function (parent, pi2) {
          edges.push({
            from: entry.hash,
            to: parent,
            fromLane: lane,
            toLane: parentLanes[pi2]
          });
        });
        var labels = [];
        if (headHash() === entry.hash) {
          labels.push(repo.HEAD ? 'HEAD -> ' + repo.HEAD : 'HEAD');
        }
        (branchLabels[entry.hash] || []).forEach(function (n) { labels.push(n); });
        (tagLabels[entry.hash] || []).forEach(function (n) { labels.push('tag: ' + n); });
        nodes.push({
          hash: entry.hash,
          short: entry.short,
          parents: entry.parents.slice(),
          parentLanes: parentLanes,
          branchLabels: (branchLabels[entry.hash] || []).slice(),
          tagLabels: (tagLabels[entry.hash] || []).slice(),
          labels: labels,
          message: entry.message,
          subject: entry.subject,
          author: entry.author,
          time: entry.time,
          lane: lane,
          row: row,
          isMerge: entry.isMerge,
          isHead: headHash() === entry.hash
        });
      });
      var laneCount = 0;
      nodes.forEach(function (n) { laneCount = Math.max(laneCount, n.lane + 1); });
      edges.forEach(function (e) {
        laneCount = Math.max(laneCount, e.fromLane + 1, e.toLane + 1);
      });
      return { nodes: nodes, edges: edges, lanes: laneCount };
    };

    // ASCII 版 log 圖（終端機/UI 快速呈現）。
    repo.graphText = function (opts2) {
      var g = repo.graph(opts2);
      var lines = g.nodes.map(function (node) {
        var cells = [];
        for (var i = 0; i < g.lanes; i++) {
          cells.push(i === node.lane ? '*' : '|');
        }
        var label = node.labels.length ? ' (' + node.labels.join(', ') + ')' : '';
        return cells.join(' ') + ' ' + node.short + label + ' ' + node.subject;
      });
      return lines.join('\n');
    };

    /* ---------- 遠端模擬 ---------- */

    function assertRepoLike(other, what) {
      if (!other || typeof other !== 'object' ||
          !isPlainObject(other.objects) ||
          !(isPlainObject(other.branches) || typeof other.branches === 'function')) {
        throw einval((what || '遠端') + '不是有效的儲存庫物件');
      }
    }
    // 將 fromRepo 中自 rootHash 可達、toRepo 尚缺的物件複製過去，回傳數量。
    function transferObjects(fromRepo, toRepo, rootHashes) {
      var reachable = reachableObjects(fromRepo.objects, rootHashes);
      var copied = 0;
      Object.keys(reachable).forEach(function (hash) {
        if (!has(toRepo.objects, hash)) {
          toRepo.objects[hash] = clone(fromRepo.objects[hash]);
          copied++;
        }
      });
      return copied;
    }
    function combinedObjects(a, b) {
      var merged = {};
      Object.keys(a.objects).forEach(function (h) { merged[h] = a.objects[h]; });
      Object.keys(b.objects).forEach(function (h) { merged[h] = b.objects[h]; });
      return merged;
    }

    repo.setRemote = function (otherRepo, name) {
      assertRepoLike(otherRepo, '遠端儲存庫');
      if (otherRepo === repo) throw einval('遠端不可為儲存庫本身');
      repo._remote = otherRepo;
      repo._remoteName = name || 'origin';
      repo.configData['remote.' + repo._remoteName + '.url'] =
        'kavalan://' + (otherRepo.name || 'repo');
      return { name: repo._remoteName, repo: otherRepo.name || null };
    };
    repo.getRemote = function () { return repo._remote; };
    repo.remoteName = function () { return repo._remoteName; };
    repo.removeRemote = function () {
      var name = repo._remoteName;
      repo._remote = null;
      repo._remoteName = null;
      return { ok: true, removed: name };
    };
    function requireRemote(action) {
      if (!repo._remote) {
        throw einval('尚未設定遠端，無法' + action + '（請先 setRemote(otherRepo)）');
      }
      return repo._remote;
    }

    // aheadBehind(branch?, otherRef?) -> {ahead, behind, branch, remoteBranch}
    // 預設與遠端同名分支比較；給 otherRef 時與該 ref 比較。
    repo.aheadBehind = function (branch, otherRef) {
      var branchName = branch || repo.HEAD;
      if (!branchName || !has(repo.branches, branchName)) {
        throw enoent('找不到本地分支：' + branchName);
      }
      var localHash = repo.branches[branchName];
      var otherHash;
      var objects = repo.objects;
      if (otherRef) {
        otherHash = repo.revParse(otherRef);
      } else {
        var remote = requireRemote('比較 ahead/behind');
        if (!has(remote.branches, branchName)) {
          var localOnly = ancestorSet(repo.objects, localHash);
          return {
            ahead: Object.keys(localOnly).length, behind: 0,
            branch: branchName, remoteBranch: null
          };
        }
        otherHash = remote.branches[branchName];
        objects = combinedObjects(repo, remote);
      }
      var localSet = ancestorSet(objects, localHash);
      var otherSet = ancestorSet(objects, otherHash);
      var ahead = Object.keys(localSet).filter(function (h) {
        return !otherSet[h];
      }).length;
      var behind = Object.keys(otherSet).filter(function (h) {
        return !localSet[h];
      }).length;
      return {
        ahead: ahead, behind: behind,
        branch: branchName,
        remoteBranch: otherRef ? otherRef : branchName,
        local: localHash, remote: otherHash
      };
    };

    // push(branch?, opts{force, tags}) -> {ok, updated, reason?, transferred, from, to}
    repo.push = function (branch, opts2) {
      if (isPlainObject(branch)) {
        opts2 = branch;
        branch = undefined;
      }
      opts2 = opts2 || {};
      var remote = requireRemote('push');
      var branchName = branch || repo.HEAD;
      if (!branchName) throw einval('detached HEAD 狀態下 push 需指定分支名稱');
      if (!has(repo.branches, branchName)) {
        throw enoent('找不到本地分支：' + branchName);
      }
      var localHash = repo.branches[branchName];
      var remoteHash = has(remote.branches, branchName)
        ? remote.branches[branchName] : null;
      if (remoteHash === localHash) {
        return {
          ok: true, updated: [], upToDate: true, transferred: 0,
          from: remoteHash, to: localHash,
          message: '已是最新（everything up to date）'
        };
      }
      if (remoteHash && !opts2.force) {
        var combined = combinedObjects(repo, remote);
        if (!isAncestorIn(combined, remoteHash, localHash)) {
          return {
            ok: false, updated: [], transferred: 0,
            from: remoteHash, to: localHash,
            reason: 'non-fast-forward',
            message: 'push 被拒絕：遠端分支 ' + branchName +
              ' 已有本地沒有的 commit（non-fast-forward），請先 pull'
          };
        }
      }
      // 推送到遠端目前 checkout 的分支時，遠端工作樹必須乾淨。
      var remoteIsCurrent = remote.HEAD === branchName;
      var preservedUntracked = {};
      if (remoteIsCurrent && typeof remote.status === 'function') {
        var remoteStatus = remote.status();
        var remoteDirty = remoteStatus.staged.concat(remoteStatus.modified)
          .concat(remoteStatus.deleted);
        if (remoteDirty.length && !opts2.force) {
          return {
            ok: false, updated: [], transferred: 0,
            from: remoteHash, to: localHash,
            reason: 'remote-dirty',
            message: 'push 被拒絕：遠端工作樹有未提交變更（' +
              remoteDirty.map(function (e) { return e.path; }).join(', ') + '）'
          };
        }
        var incomingMap = commitContentMap(repo.objects, localHash);
        var blockers = remoteStatus.untracked.filter(function (e) {
          return has(incomingMap, e.path) &&
            remote.workingTree[e.path] !== incomingMap[e.path];
        });
        if (blockers.length && !opts2.force) {
          return {
            ok: false, updated: [], transferred: 0,
            from: remoteHash, to: localHash,
            reason: 'remote-untracked',
            message: 'push 被拒絕：遠端未追蹤檔案會被覆寫（' +
              blockers.map(function (e) { return e.path; }).join(', ') + '）'
          };
        }
        remoteStatus.untracked.forEach(function (e) {
          if (!has(incomingMap, e.path)) {
            preservedUntracked[e.path] = remote.workingTree[e.path];
          }
        });
      }
      var transferred = transferObjects(repo, remote, [localHash]);
      remote.branches[branchName] = localHash;
      if (typeof remote._recordReflog === 'function') {
        remote._recordReflog('push', remoteHash, localHash,
          '接收 push：' + branchName + ' ' + shortHash(localHash));
      }
      if (remoteIsCurrent && typeof remote._applyContentMap === 'function') {
        remote._applyContentMap(commitContentMap(remote.objects, localHash));
        Object.keys(preservedUntracked).forEach(function (p) {
          remote.workingTree[p] = preservedUntracked[p];
        });
      }
      var updated = [branchName];
      if (opts2.tags) {
        sortedKeys(repo.tags).forEach(function (tagName) {
          transferred += transferObjects(repo, remote, [repo.tags[tagName]]);
          if (remote.tags[tagName] !== repo.tags[tagName]) {
            remote.tags[tagName] = repo.tags[tagName];
            if (repo.tagMeta[tagName]) {
              remote.tagMeta[tagName] = clone(repo.tagMeta[tagName]);
            }
            updated.push('tag: ' + tagName);
          }
        });
      }
      recordReflog('push', remoteHash, localHash,
        'push ' + branchName + ' 到 ' + (repo._remoteName || 'origin'));
      return {
        ok: true, updated: updated, transferred: transferred,
        from: remoteHash, to: localHash,
        message: '已 push ' + branchName + '：' +
          (remoteHash ? shortHash(remoteHash) : '（新分支）') +
          ' -> ' + shortHash(localHash)
      };
    };

    // fetch()：複製遠端所有分支可達物件，更新 remoteBranches 追蹤表。
    repo.fetch = function () {
      var remote = requireRemote('fetch');
      var roots = Object.keys(remote.branches).map(function (n) {
        return remote.branches[n];
      });
      var transferred = transferObjects(remote, repo, roots);
      repo.remoteBranches = {};
      sortedKeys(remote.branches).forEach(function (name) {
        repo.remoteBranches[name] = remote.branches[name];
      });
      return {
        ok: true,
        transferred: transferred,
        branches: clone(repo.remoteBranches),
        message: '已 fetch ' + roots.length + ' 個遠端分支'
      };
    };

    // pull(branch?, opts)：fetch 後合併遠端同名分支，回傳 merge 結果。
    repo.pull = function (branch, opts2) {
      if (isPlainObject(branch)) {
        opts2 = branch;
        branch = undefined;
      }
      opts2 = opts2 || {};
      var remote = requireRemote('pull');
      var branchName = branch || repo.HEAD;
      if (!branchName) throw einval('detached HEAD 狀態下 pull 需指定分支名稱');
      if (!has(remote.branches, branchName)) {
        return {
          ok: false, fastForward: false, commit: headHash(), conflicts: [],
          reason: 'no-remote-branch',
          message: '遠端沒有分支：' + branchName
        };
      }
      var remoteHash = remote.branches[branchName];
      var transferred = transferObjects(remote, repo, [remoteHash]);
      if (!repo.remoteBranches) repo.remoteBranches = {};
      repo.remoteBranches[branchName] = remoteHash;
      // 本地尚無此分支：直接建立並切換過去（工作樹需乾淨）。
      if (!has(repo.branches, branchName)) {
        if (!opts2.force) assertCleanFor('pull', true);
        repo.branches[branchName] = remoteHash;
        var preserved = {};
        var targetMap = commitContentMap(repo.objects, remoteHash);
        sortedKeys(repo.workingTree).forEach(function (p) {
          if (!has(repo.index, p) && !has(targetMap, p)) {
            preserved[p] = repo.workingTree[p];
          }
        });
        applyContentMap(targetMap);
        Object.keys(preserved).forEach(function (p) {
          repo.workingTree[p] = preserved[p];
        });
        repo.HEAD = branchName;
        repo.detachedHead = null;
        recordReflog('pull', null, remoteHash, 'pull 建立分支 ' + branchName);
        return {
          ok: true, fastForward: true, commit: remoteHash, conflicts: [],
          transferred: transferred,
          message: '已 pull 並建立分支 ' + branchName
        };
      }
      if (repo.HEAD !== branchName && !opts2.intoCurrent) {
        // pull 指定非目前分支：僅在可 fast-forward 時更新該分支指標。
        var localBranchHash = repo.branches[branchName];
        if (localBranchHash === remoteHash) {
          return {
            ok: true, fastForward: false, alreadyUpToDate: true,
            commit: localBranchHash, conflicts: [], transferred: transferred,
            message: '已是最新（already up to date）'
          };
        }
        if (isAncestorIn(repo.objects, localBranchHash, remoteHash) || opts2.force) {
          repo.branches[branchName] = remoteHash;
          recordReflog('pull', localBranchHash, remoteHash,
            'pull 更新分支 ' + branchName);
          return {
            ok: true, fastForward: true, commit: remoteHash, conflicts: [],
            transferred: transferred,
            message: '已 fast-forward 分支 ' + branchName
          };
        }
        return {
          ok: false, fastForward: false, commit: localBranchHash, conflicts: [],
          transferred: transferred, reason: 'non-fast-forward',
          message: '分支 ' + branchName + ' 與遠端分歧，請 checkout 後 pull 合併'
        };
      }
      var result = repo.merge(remoteHash, {
        message: opts2.message ||
          ("Merge branch '" + branchName + "' of " +
            (repo._remoteName || 'origin')),
        author: opts2.author,
        force: opts2.force
      });
      result.transferred = transferred;
      return result;
    };

    // clone(opts{name})：深複製物件庫與 refs，工作樹/index 還原至 HEAD，
    // 並把本儲存庫設為新儲存庫的遠端。
    repo.clone = function (opts2) {
      opts2 = opts2 || {};
      var copy = createRepo(opts2.name || (repo.name + '-clone'), {
        defaultBranch: repo.HEAD || DEFAULT_BRANCH,
        config: clone(repo.configData)
      });
      copy.objects = clone(repo.objects);
      syncRefMap(copy.branches, plainMapOf(repo.branches));
      syncRefMap(copy.tags, plainMapOf(repo.tags));
      copy.tagMeta = clone(repo.tagMeta);
      copy.HEAD = repo.HEAD;
      copy.detachedHead = repo.detachedHead;
      copy.createdAt = now();
      copy._lastTime = repo._lastTime;
      var head = headHash();
      if (head) copy._applyContentMap(commitContentMap(copy.objects, head));
      copy.remoteBranches = plainMapOf(repo.branches);
      copy.setRemote(repo, opts2.remoteName || 'origin');
      copy._recordReflog('clone', null, head, '自 ' + repo.name + ' clone');
      return copy;
    };

    /* ---------- 序列化 ---------- */

    repo.serialize = function () {
      return JSON.stringify({
        format: FORMAT,
        version: VERSION,
        name: repo.name,
        createdAt: repo.createdAt,
        HEAD: repo.HEAD,
        detachedHead: repo.detachedHead,
        branches: plainMapOf(repo.branches),
        tags: plainMapOf(repo.tags),
        tagMeta: repo.tagMeta,
        index: repo.index,
        workingTree: repo.workingTree,
        objects: repo.objects,
        stashes: repo.stashes,
        reflogEntries: repo.reflogEntries,
        configData: repo.configData,
        merging: repo.merging,
        cherryPicking: repo.cherryPicking,
        remoteBranches: repo.remoteBranches || {},
        lastTime: repo._lastTime
      });
    };
    repo.toJSON = function () {
      return JSON.parse(repo.serialize());
    };
    // 以序列化資料覆寫本儲存庫狀態（保留方法與遠端設定清除）。
    repo.loadFromData = function (data) {
      var fresh = deserializeRepo(data);
      repo.name = fresh.name;
      repo.objects = fresh.objects;
      syncRefMap(repo.branches, fresh.branches);
      syncRefMap(repo.tags, fresh.tags);
      repo.tagMeta = fresh.tagMeta;
      repo.HEAD = fresh.HEAD;
      repo.detachedHead = fresh.detachedHead;
      repo.index = fresh.index;
      repo.workingTree = fresh.workingTree;
      repo.stashes = fresh.stashes;
      repo.reflogEntries = fresh.reflogEntries;
      repo.configData = fresh.configData;
      repo.merging = fresh.merging;
      repo.cherryPicking = fresh.cherryPicking;
      repo.createdAt = fresh.createdAt;
      repo.remoteBranches = fresh.remoteBranches || {};
      repo._lastTime = fresh._lastTime;
      repo._remote = null;
      repo._remoteName = null;
      return repo;
    };

    /* ---------- VFS (KOS.fs) 同步 ---------- */

    function requireFs(action) {
      var fs = KOS.fs;
      if (!fs || typeof fs.read !== 'function' || typeof fs.write !== 'function' ||
          typeof fs.list !== 'function') {
        throw einval('KOS.fs 不可用，無法' + action);
      }
      return fs;
    }
    function fsJoin(dir, rel) {
      var base = String(dir).replace(/\/+$/, '');
      if (base === '') base = '/';
      return base === '/' ? '/' + rel : base + '/' + rel;
    }
    function fsEnsureDir(fs, dir) {
      if (typeof fs.mkdir !== 'function') return;
      try {
        fs.mkdir(dir, true);
      } catch (err) {
        // 已存在等情況忽略；後續 write 會再報錯。
        if (typeof fs.exists === 'function' && !fs.exists(dir)) throw err;
      }
    }

    repo.saveToVFS = function (path) {
      var fs = requireFs('儲存儲存庫到 VFS');
      var parent = String(path).replace(/\/[^/]*$/, '');
      if (parent && parent !== path) fsEnsureDir(fs, parent);
      fs.write(path, repo.serialize());
      return { ok: true, path: path, bytes: byteLengthUtf8(repo.serialize()) };
    };
    repo.loadFromVFS = function (path) {
      var fs = requireFs('自 VFS 載入儲存庫');
      var text = fs.read(path);
      repo.loadFromData(text);
      return repo;
    };

    // syncFromVFS(dir, opts{merge, includeHidden})：遞迴讀入 VFS 目錄為工作樹。
    repo.syncFromVFS = function (dir, opts2) {
      opts2 = opts2 || {};
      var fs = requireFs('自 VFS 同步');
      var collected = {};
      var skipped = [];
      function walk(currentDir, relPrefix) {
        var entries = fs.list(currentDir);
        entries.forEach(function (entry) {
          var name = entry.name;
          var rel = relPrefix ? relPrefix + '/' + name : name;
          if (name === '.git' || name === '.kavalan-vcs') {
            skipped.push(rel);
            return;
          }
          if (!opts2.includeHidden && name.charAt(0) === '.' && name !== '.gitignore') {
            skipped.push(rel);
            return;
          }
          var entryPath = entry.path || fsJoin(currentDir, name);
          if (entry.type === 'dir') {
            walk(entryPath, rel);
          } else if (entry.type === 'file') {
            collected[normalizePath(rel)] = String(fs.read(entryPath));
          }
        });
      }
      walk(dir, '');
      if (!opts2.merge) repo.workingTree = {};
      sortedKeys(collected).forEach(function (p) {
        repo.workingTree[p] = collected[p];
      });
      return {
        ok: true, dir: dir, files: sortedKeys(collected),
        count: Object.keys(collected).length, skipped: skipped
      };
    };

    // syncToVFS(dir, opts{prune})：將工作樹遞迴寫出到 VFS 目錄。
    repo.syncToVFS = function (dir, opts2) {
      opts2 = opts2 || {};
      var fs = requireFs('同步到 VFS');
      fsEnsureDir(fs, dir);
      var written = [];
      sortedKeys(repo.workingTree).forEach(function (p) {
        var target = fsJoin(dir, p);
        var parent = target.replace(/\/[^/]*$/, '');
        if (parent) fsEnsureDir(fs, parent);
        fs.write(target, repo.workingTree[p]);
        written.push(p);
      });
      var pruned = [];
      if (opts2.prune && typeof fs.rm === 'function') {
        var existing = [];
        (function walk(currentDir, relPrefix) {
          var entries;
          try { entries = fs.list(currentDir); } catch (err) { return; }
          entries.forEach(function (entry) {
            var rel = relPrefix ? relPrefix + '/' + entry.name : entry.name;
            var entryPath = entry.path || fsJoin(currentDir, entry.name);
            if (entry.type === 'dir') walk(entryPath, rel);
            else if (entry.type === 'file') {
              existing.push({ rel: rel, path: entryPath });
            }
          });
        })(dir, '');
        existing.forEach(function (item) {
          if (!has(repo.workingTree, item.rel)) {
            fs.rm(item.path);
            pruned.push(item.rel);
          }
        });
      }
      return {
        ok: true, dir: dir, written: written, count: written.length,
        pruned: pruned
      };
    };

    /* ---------- gc / fsck / stats ---------- */

    // gc()：刪除不可達物件，回傳刪除數量。reflog 不作為保留根。
    repo.gc = function () {
      var roots = [];
      Object.keys(repo.branches).forEach(function (n) { roots.push(repo.branches[n]); });
      Object.keys(repo.tags).forEach(function (n) { roots.push(repo.tags[n]); });
      if (repo.detachedHead) roots.push(repo.detachedHead);
      Object.keys(repo.index).forEach(function (p) { roots.push(repo.index[p]); });
      if (repo.merging && repo.merging.target) roots.push(repo.merging.target);
      if (repo.cherryPicking && repo.cherryPicking.target) {
        roots.push(repo.cherryPicking.target);
      }
      repo.stashes.forEach(function (entry) {
        if (entry.head) roots.push(entry.head);
        Object.keys(entry.index || {}).forEach(function (p) {
          roots.push(entry.index[p]);
        });
        Object.keys(entry.workingTree || {}).forEach(function (p) {
          if (entry.workingTree[p] !== null) {
            roots.push(hashObject('blob', entry.workingTree[p]));
          }
        });
      });
      var reachable = reachableObjects(repo.objects, roots);
      var removed = 0;
      Object.keys(repo.objects).forEach(function (hash) {
        if (!reachable[hash]) {
          delete repo.objects[hash];
          removed++;
        }
      });
      repo.reflogEntries = repo.reflogEntries.filter(function (e) {
        return (!e.to || has(repo.objects, e.to)) &&
          (!e.from || has(repo.objects, e.from));
      });
      return removed;
    };

    // fsck() -> {ok, problems:[{code,message,hash?,path?}], checked:{...}}
    repo.fsck = function () {
      var problems = [];
      var checked = { objects: 0, commits: 0, trees: 0, blobs: 0, refs: 0 };
      function problem(code, message, hash, path) {
        var entry = { code: code, message: message };
        if (hash) entry.hash = hash;
        if (path) entry.path = path;
        problems.push(entry);
      }
      Object.keys(repo.objects).forEach(function (hash) {
        var obj = repo.objects[hash];
        checked.objects++;
        if (!obj || typeof obj !== 'object' ||
            ['blob', 'tree', 'commit'].indexOf(obj.type) < 0) {
          problem('bad-object', '物件類型不正確：' + hash, hash);
          return;
        }
        var recomputed = null;
        try {
          recomputed = hashObject(obj.type, obj);
        } catch (err) {
          problem('bad-object', '物件無法序列化（' + err.message + '）：' + hash, hash);
          return;
        }
        if (recomputed !== hash) {
          problem('hash-mismatch',
            '物件雜湊不符（內容可能損壞）：' + hash + '，重算為 ' + recomputed, hash);
        }
        if (obj.type === 'blob') {
          checked.blobs++;
          if (typeof obj.content !== 'string') {
            problem('bad-blob', 'blob 內容不是字串：' + hash, hash);
          }
        } else if (obj.type === 'tree') {
          checked.trees++;
          if (!isPlainObject(obj.entries)) {
            problem('bad-tree', 'tree entries 不是物件：' + hash, hash);
            return;
          }
          Object.keys(obj.entries).forEach(function (name) {
            var entry = obj.entries[name];
            if (name.indexOf('/') >= 0 || name === '' || name === '.' || name === '..') {
              problem('bad-tree-entry', 'tree entry 名稱不合法：' + name, hash, name);
            }
            if (!entry || (entry.type !== 'blob' && entry.type !== 'tree')) {
              problem('bad-tree-entry', 'tree entry 類型不正確：' + name, hash, name);
              return;
            }
            var target = repo.objects[entry.hash];
            if (!target) {
              problem('missing-object',
                'tree 參照不存在的物件：' + name + ' -> ' + entry.hash, entry.hash, name);
            } else if (target.type !== entry.type) {
              problem('type-mismatch',
                'tree entry 類型與目標物件不符：' + name, entry.hash, name);
            }
          });
        } else if (obj.type === 'commit') {
          checked.commits++;
          var tree = repo.objects[obj.tree];
          if (!tree) {
            problem('missing-object', 'commit 參照不存在的 tree：' + obj.tree, obj.tree);
          } else if (tree.type !== 'tree') {
            problem('type-mismatch', 'commit 的 tree 不是 tree 物件：' + hash, hash);
          }
          (obj.parents || []).forEach(function (parent) {
            var p = repo.objects[parent];
            if (!p) {
              problem('missing-object', 'commit parent 不存在：' + parent, parent);
            } else if (p.type !== 'commit') {
              problem('type-mismatch', 'commit parent 不是 commit：' + parent, parent);
            }
          });
          if (!obj.author || typeof obj.author.name !== 'string' ||
              typeof obj.author.email !== 'string') {
            problem('bad-commit', 'commit 作者格式不正確：' + hash, hash);
          }
          if (typeof obj.time !== 'number' || !isFinite(obj.time)) {
            problem('bad-commit', 'commit 時間不正確：' + hash, hash);
          }
          if (typeof obj.message !== 'string') {
            problem('bad-commit', 'commit 訊息不是字串：' + hash, hash);
          }
        }
      });
      function checkRef(kind, name, hash) {
        checked.refs++;
        var target = repo.objects[hash];
        if (!target) {
          problem('dangling-ref', kind + ' ' + name + ' 指向不存在的物件：' + hash, hash);
        } else if (target.type !== 'commit') {
          problem('dangling-ref', kind + ' ' + name + ' 未指向 commit：' + hash, hash);
        }
      }
      Object.keys(repo.branches).forEach(function (name) {
        checkRef('分支', name, repo.branches[name]);
      });
      Object.keys(repo.tags).forEach(function (name) {
        checkRef('標籤', name, repo.tags[name]);
      });
      if (repo.HEAD && !has(repo.branches, repo.HEAD) && headHash() !== null) {
        problem('bad-head', 'HEAD 指向不存在的分支：' + repo.HEAD);
      }
      if (repo.detachedHead) checkRef('detached HEAD', 'HEAD', repo.detachedHead);
      Object.keys(repo.index).forEach(function (path) {
        var blob = repo.objects[repo.index[path]];
        if (!blob) {
          problem('missing-object', 'index 參照不存在的 blob：' + path,
            repo.index[path], path);
        } else if (blob.type !== 'blob') {
          problem('type-mismatch', 'index 項目不是 blob：' + path,
            repo.index[path], path);
        }
        try {
          if (normalizePath(path) !== path) {
            problem('bad-path', 'index 路徑未正規化：' + path, null, path);
          }
        } catch (err) {
          problem('bad-path', 'index 路徑不合法：' + path, null, path);
        }
      });
      Object.keys(repo.workingTree).forEach(function (path) {
        if (typeof repo.workingTree[path] !== 'string') {
          problem('bad-worktree', '工作樹檔案內容不是字串：' + path, null, path);
        }
      });
      return { ok: problems.length === 0, problems: problems, checked: checked };
    };

    repo.stats = function () {
      var counts = { blob: 0, tree: 0, commit: 0 };
      var objectBytes = 0;
      var authors = {};
      var firstCommit = null;
      var lastCommit = null;
      Object.keys(repo.objects).forEach(function (hash) {
        var obj = repo.objects[hash];
        if (counts[obj.type] !== undefined) counts[obj.type]++;
        try {
          objectBytes += byteLengthUtf8(serializeObject(obj.type, obj));
        } catch (err) { /* 損壞物件略過 */ }
        if (obj.type === 'commit') {
          var key = formatAuthor(obj.author);
          authors[key] = (authors[key] || 0) + 1;
          if (firstCommit === null || obj.time < firstCommit) firstCommit = obj.time;
          if (lastCommit === null || obj.time > lastCommit) lastCommit = obj.time;
        }
      });
      var worktreeLines = 0;
      var worktreeBytes = 0;
      Object.keys(repo.workingTree).forEach(function (p) {
        worktreeLines += splitLines(repo.workingTree[p]).length;
        worktreeBytes += byteLengthUtf8(repo.workingTree[p]);
      });
      var head = headHash();
      return {
        name: repo.name,
        branch: repo.HEAD,
        head: head,
        headShort: head ? shortHash(head) : null,
        objects: counts.blob + counts.tree + counts.commit,
        blobs: counts.blob,
        trees: counts.tree,
        commits: counts.commit,
        branches: Object.keys(repo.branches).length,
        tags: Object.keys(repo.tags).length,
        stashes: repo.stashes.length,
        files: Object.keys(repo.workingTree).length,
        stagedFiles: Object.keys(repo.index).length,
        worktreeLines: worktreeLines,
        worktreeBytes: worktreeBytes,
        objectBytes: objectBytes,
        authors: Object.keys(authors).map(function (name) {
          return { author: name, commits: authors[name] };
        }).sort(function (x, y) { return y.commits - x.commits; }),
        firstCommitTime: firstCommit,
        lastCommitTime: lastCommit,
        clean: repo.status().clean
      };
    };

    /* ---------- patch 套用 / 匯出樹 ---------- */

    // applyPatch(patchText, opts{stage})：套用 unified diff 到工作樹，
    // 逐 hunk 驗證 context/remove 行（允許行號偏移搜尋）。
    repo.applyPatch = function (patchText, opts2) {
      opts2 = opts2 || {};
      if (typeof patchText !== 'string' || patchText.trim() === '') {
        throw einval('patch 內容不可為空');
      }
      var sections = parsePatch(patchText);
      if (!sections.length) throw einval('patch 中找不到任何檔案變更');
      var applied = [];
      sections.forEach(function (section) {
        var path = section.newPath === '/dev/null' ? section.oldPath : section.newPath;
        path = normalizePath(path.replace(/^[ab]\//, ''));
        var current = has(repo.workingTree, path)
          ? splitLines(repo.workingTree[path]) : [];
        var result = applyHunks(current, section.hunks, path);
        if (section.newPath === '/dev/null') {
          if (has(repo.workingTree, path)) delete repo.workingTree[path];
          if (opts2.stage) delete repo.index[path];
        } else {
          repo.workingTree[path] = joinLines(result);
          if (opts2.stage) {
            repo.index[path] = storeBlob(repo.objects, repo.workingTree[path]);
          }
        }
        applied.push(path);
      });
      return { ok: true, files: applied };
    };

    function parsePatch(text) {
      var lines = text.split('\n');
      var sections = [];
      var current = null;
      var currentHunk = null;
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (line.indexOf('diff --git ') === 0) {
          current = { oldPath: null, newPath: null, hunks: [] };
          sections.push(current);
          currentHunk = null;
          var m = /^diff --git a\/(.*) b\/(.*)$/.exec(line);
          if (m) {
            current.oldPath = 'a/' + m[1];
            current.newPath = 'b/' + m[2];
          }
        } else if (line.indexOf('--- ') === 0) {
          if (!current) {
            current = { oldPath: null, newPath: null, hunks: [] };
            sections.push(current);
          }
          current.oldPath = line.slice(4).trim();
          currentHunk = null;
        } else if (line.indexOf('+++ ') === 0 && current) {
          current.newPath = line.slice(4).trim();
        } else if (line.indexOf('@@ ') === 0 && current) {
          var hm = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
          if (!hm) throw einval('patch hunk 標頭格式不正確：' + line);
          currentHunk = {
            oldStart: parseInt(hm[1], 10),
            oldCount: hm[2] === undefined ? 1 : parseInt(hm[2], 10),
            newStart: parseInt(hm[3], 10),
            newCount: hm[4] === undefined ? 1 : parseInt(hm[4], 10),
            lines: []
          };
          current.hunks.push(currentHunk);
        } else if (currentHunk &&
                   (line.charAt(0) === ' ' || line.charAt(0) === '+' ||
                    line.charAt(0) === '-' || line.charAt(0) === '\\')) {
          if (line.charAt(0) !== '\\') {
            currentHunk.lines.push({ sign: line.charAt(0), text: line.slice(1) });
          }
        }
      }
      return sections.filter(function (s) {
        return s.oldPath || s.newPath;
      });
    }
    function applyHunks(currentLines, hunks, path) {
      var result = currentLines.slice();
      var offset = 0;
      hunks.forEach(function (hunk) {
        var expectedOld = hunk.lines
          .filter(function (l) { return l.sign !== '+'; })
          .map(function (l) { return l.text; });
        var replacement = hunk.lines
          .filter(function (l) { return l.sign !== '-'; })
          .map(function (l) { return l.text; });
        var start = (hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1) + offset;
        function matchesAt(pos) {
          if (pos < 0 || pos + expectedOld.length > result.length) return false;
          for (var i = 0; i < expectedOld.length; i++) {
            if (result[pos + i] !== expectedOld[i]) return false;
          }
          return true;
        }
        var found = -1;
        if (matchesAt(start)) found = start;
        else {
          for (var delta = 1; delta <= result.length && found < 0; delta++) {
            if (matchesAt(start + delta)) found = start + delta;
            else if (matchesAt(start - delta)) found = start - delta;
          }
        }
        if (found < 0) {
          throw econfl('patch 無法套用於 ' + path +
            '（hunk @@ -' + hunk.oldStart + ' 的 context 不符）');
        }
        result.splice.apply(result, [found, expectedOld.length].concat(replacement));
        offset += replacement.length - expectedOld.length;
      });
      return result;
    }

    // exportTree(ref?)：匯出某版本全部檔案內容（供打包/下載）。
    repo.exportTree = function (ref) {
      var hash = ref ? repo.revParse(ref) : headHash();
      var files = hash ? commitContentMap(repo.objects, hash) : clone(repo.workingTree);
      return {
        name: repo.name,
        ref: ref || repo.HEAD,
        hash: hash,
        files: files,
        fileCount: Object.keys(files).length
      };
    };
    // importFiles({path: content}, opts{stage, replace})：批次匯入工作樹。
    repo.importFiles = function (files, opts2) {
      opts2 = opts2 || {};
      if (!isPlainObject(files)) throw einval('importFiles 需要 {path: content} 物件');
      if (opts2.replace) repo.workingTree = {};
      var imported = [];
      sortedKeys(files).forEach(function (path) {
        imported.push(repo.writeFile(path, files[path]));
      });
      if (opts2.stage) repo.stageAll();
      return imported;
    };
    repo.revList = function (ref, opts2) {
      return repo.log(Object.assign({ ref: ref }, opts2 || {}))
        .map(function (e) { return e.hash; });
    };
    repo.countCommits = function (ref) {
      var hash = ref ? repo.revParse(ref) : headHash();
      if (!hash) return 0;
      return Object.keys(ancestorSet(repo.objects, hash)).length;
    };

    return repo;
  }

  /* ================================================================
   * 反序列化（驗證後重建 repo）
   * ================================================================ */

  function deserializeRepo(json) {
    var data = json;
    if (typeof json === 'string') {
      try {
        data = JSON.parse(json);
      } catch (err) {
        throw einval('儲存庫 JSON 解析失敗：' + err.message);
      }
    }
    if (!isPlainObject(data)) throw einval('儲存庫資料格式不正確');
    if (data.format !== undefined && data.format !== FORMAT) {
      throw einval('不支援的儲存庫格式：' + data.format);
    }
    var repo = createRepo(data.name || 'repo', {
      defaultBranch: typeof data.HEAD === 'string' ? data.HEAD : DEFAULT_BRANCH,
      createdAt: typeof data.createdAt === 'number' ? data.createdAt : Date.now()
    });
    function requireMap(value, field) {
      if (value === undefined || value === null) return {};
      if (!isPlainObject(value)) throw einval('儲存庫欄位 ' + field + ' 格式不正確');
      return clone(value);
    }
    repo.objects = requireMap(data.objects, 'objects');
    syncRefMap(repo.branches, requireMap(data.branches, 'branches'));
    syncRefMap(repo.tags, requireMap(data.tags, 'tags'));
    repo.tagMeta = requireMap(data.tagMeta, 'tagMeta');
    repo.index = requireMap(data.index, 'index');
    repo.workingTree = requireMap(data.workingTree, 'workingTree');
    repo.configData = requireMap(data.configData, 'configData');
    repo.remoteBranches = requireMap(data.remoteBranches, 'remoteBranches');
    repo.HEAD = typeof data.HEAD === 'string' ? data.HEAD : null;
    repo.detachedHead = typeof data.detachedHead === 'string'
      ? data.detachedHead : null;
    if (!repo.HEAD && !repo.detachedHead && !Object.keys(repo.branches).length) {
      repo.HEAD = DEFAULT_BRANCH;
    }
    repo.stashes = Array.isArray(data.stashes) ? clone(data.stashes) : [];
    repo.reflogEntries = Array.isArray(data.reflogEntries)
      ? clone(data.reflogEntries) : [];
    repo.merging = isPlainObject(data.merging) ? clone(data.merging) : null;
    repo.cherryPicking = isPlainObject(data.cherryPicking)
      ? clone(data.cherryPicking) : null;
    repo._lastTime = typeof data.lastTime === 'number' ? data.lastTime : 0;
    // 基本健全性驗證：物件類型、refs/index 雜湊形狀、工作樹內容型別。
    Object.keys(repo.objects).forEach(function (hash) {
      var obj = repo.objects[hash];
      if (!obj || ['blob', 'tree', 'commit'].indexOf(obj.type) < 0) {
        throw einval('儲存庫含有類型不正確的物件：' + hash);
      }
    });
    ['branches', 'tags'].forEach(function (field) {
      Object.keys(repo[field]).forEach(function (name) {
        if (!isHashLike(repo[field][name])) {
          throw einval('儲存庫 ' + field + '「' + name + '」的雜湊不正確');
        }
      });
    });
    Object.keys(repo.index).forEach(function (path) {
      if (!isHashLike(repo.index[path])) {
        throw einval('儲存庫 index「' + path + '」的雜湊不正確');
      }
      if (normalizePath(path) !== path) {
        throw einval('儲存庫 index 路徑未正規化：' + path);
      }
    });
    Object.keys(repo.workingTree).forEach(function (path) {
      if (typeof repo.workingTree[path] !== 'string') {
        throw einval('儲存庫工作樹檔案內容不是字串：' + path);
      }
      if (normalizePath(path) !== path) {
        throw einval('儲存庫工作樹路徑未正規化：' + path);
      }
    });
    if (repo.HEAD) validateRefName(repo.HEAD, 'HEAD 分支名稱');
    return repo;
  }

  /* ================================================================
   * 公開 API
   * ================================================================ */

  KOS.data.vcs = {
    version: VERSION,
    format: FORMAT,
    init: function (name, opts) {
      if (isPlainObject(name)) {
        opts = name;
        name = opts.name;
      }
      return createRepo(name || 'repo', opts || {});
    },
    create: function (name, opts) {
      return KOS.data.vcs.init(name, opts);
    },
    deserialize: deserializeRepo,
    loadFromVFS: function (path) {
      var fs = KOS.fs;
      if (!fs || typeof fs.read !== 'function') {
        throw einval('KOS.fs 不可用，無法自 VFS 載入儲存庫');
      }
      return deserializeRepo(fs.read(path));
    },
    hashObject: hashObject,
    sha256: sha256,
    serializeObject: serializeObject,
    normalizePath: normalizePath,
    shortHash: shortHash,
    // 內建備援 diff（外部 KOS.data.diff 不存在時核心自動使用）。
    fallbackDiff: fallbackDiff,
    _internals: {
      splitLines: splitLines,
      joinLines: joinLines,
      parseIgnore: parseIgnore,
      isIgnoredBy: isIgnoredBy,
      mergeBaseIn: mergeBaseIn,
      ancestorSet: ancestorSet,
      formatTime: formatTime,
      formatAuthor: formatAuthor,
      parseAuthor: parseAuthor
    }
  };
})();
