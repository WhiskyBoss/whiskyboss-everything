// lang2-crypto.js — WhiskyBoss Lang 2.0 密碼學 / 編碼 / 壓縮標準函式庫
// 全部從零實作（不使用 crypto.subtle 做核心雜湊），零外部相依、headless 安全。
// ⚠️ 示意／教學用途：本檔為教育與示範而寫，未經密碼學稽核、未做常數時間
//    （constant-time）防護、隨機數預設亦非密碼學安全，**不可用於生產環境
//    的安全需求**。正式用途請使用平台提供的 Web Crypto API 與受稽核函式庫。
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';

  // ------------------------------------------------------------------
  // 小工具：型別檢查與位元運算
  // ------------------------------------------------------------------
  function isBytes(v) { return v instanceof Uint8Array; }
  function rotl32(x, n) { return ((x << n) | (x >>> (32 - n))) >>> 0; }
  function rotr32(x, n) { return ((x >>> n) | (x << (32 - n))) >>> 0; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  // 把各種輸入正規化成 Uint8Array：字串走 UTF-8、陣列視為位元組、
  // ArrayBuffer / 其他 TypedArray 取其位元組檢視、數字視為單一位元組。
  function toBytes(input) {
    if (input === null || input === undefined) return new Uint8Array(0);
    if (isBytes(input)) return new Uint8Array(input); // 複製，避免外部竄改
    if (typeof input === 'string') return utf8Encode(input);
    if (input instanceof ArrayBuffer) return new Uint8Array(new Uint8Array(input));
    if (ArrayBuffer.isView(input)) {
      return new Uint8Array(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
    }
    if (Array.isArray(input)) {
      var out = new Uint8Array(input.length);
      for (var i = 0; i < input.length; i++) out[i] = input[i] & 0xff;
      return out;
    }
    if (typeof input === 'number') return new Uint8Array([input & 0xff]);
    throw new TypeError('無法轉換為位元組陣列：' + typeof input);
  }

  function concatBytes() {
    var parts = [];
    var total = 0;
    for (var i = 0; i < arguments.length; i++) {
      var b = toBytes(arguments[i]);
      parts.push(b);
      total += b.length;
    }
    var out = new Uint8Array(total);
    var off = 0;
    for (var j = 0; j < parts.length; j++) {
      out.set(parts[j], off);
      off += parts[j].length;
    }
    return out;
  }

  // 逐位元組相等比較（教學示意，非嚴格常數時間）。
  function bytesEqual(a, b) {
    var x = toBytes(a), y = toBytes(b);
    if (x.length !== y.length) return false;
    var diff = 0;
    for (var i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
    return diff === 0;
  }

  function xorBytes(a, b) {
    var x = toBytes(a), y = toBytes(b);
    var n = Math.min(x.length, y.length);
    var out = new Uint8Array(n);
    for (var i = 0; i < n; i++) out[i] = x[i] ^ y[i];
    return out;
  }

  // 以 keystream 循環 XOR（RC4 / ChaCha20 / 串流模式共用概念的示意工具）。
  function xorWithKey(data, key) {
    var d = toBytes(data), k = toBytes(key);
    if (k.length === 0) throw new Error('XOR 金鑰不可為空');
    var out = new Uint8Array(d.length);
    for (var i = 0; i < d.length; i++) out[i] = d[i] ^ k[i % k.length];
    return out;
  }

  function readU32BE(b, off) {
    return ((b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3]) >>> 0;
  }
  function readU32LE(b, off) {
    return (b[off] | (b[off + 1] << 8) | (b[off + 2] << 16) | (b[off + 3] << 24)) >>> 0;
  }
  function writeU32BE(out, off, v) {
    out[off] = (v >>> 24) & 0xff;
    out[off + 1] = (v >>> 16) & 0xff;
    out[off + 2] = (v >>> 8) & 0xff;
    out[off + 3] = v & 0xff;
  }
  function writeU32LE(out, off, v) {
    out[off] = v & 0xff;
    out[off + 1] = (v >>> 8) & 0xff;
    out[off + 2] = (v >>> 16) & 0xff;
    out[off + 3] = (v >>> 24) & 0xff;
  }
  function u32beBytes(v) { var o = new Uint8Array(4); writeU32BE(o, 0, v >>> 0); return o; }
  function u32leBytes(v) { var o = new Uint8Array(4); writeU32LE(o, 0, v >>> 0); return o; }

  // ------------------------------------------------------------------
  // UTF-8 編解碼（從零實作，處理代理對與非法序列）
  // ------------------------------------------------------------------
  function utf8Encode(str) {
    str = String(str);
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var cp = str.codePointAt(i);
      if (cp > 0xffff) i++; // 跳過低代理字元
      if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd; // 孤立代理字元 → 替換字元
      if (cp < 0x80) {
        out.push(cp);
      } else if (cp < 0x800) {
        out.push(0xc0 | (cp >> 6));
        out.push(0x80 | (cp & 0x3f));
      } else if (cp < 0x10000) {
        out.push(0xe0 | (cp >> 12));
        out.push(0x80 | ((cp >> 6) & 0x3f));
        out.push(0x80 | (cp & 0x3f));
      } else {
        out.push(0xf0 | (cp >> 18));
        out.push(0x80 | ((cp >> 12) & 0x3f));
        out.push(0x80 | ((cp >> 6) & 0x3f));
        out.push(0x80 | (cp & 0x3f));
      }
    }
    return new Uint8Array(out);
  }

  // options.strict=true 時非法序列丟出錯誤，否則以 U+FFFD 取代。
  function utf8Decode(bytes, options) {
    var b = toBytes(bytes);
    var strict = !!(options && options.strict);
    var out = [];
    var i = 0;
    function fail(msg) {
      if (strict) throw new Error('UTF-8 解碼失敗：' + msg);
      out.push('\uFFFD');
    }
    while (i < b.length) {
      var c = b[i];
      if (c < 0x80) {
        out.push(String.fromCharCode(c));
        i += 1;
        continue;
      }
      var need, cp, min;
      if ((c & 0xe0) === 0xc0) { need = 1; cp = c & 0x1f; min = 0x80; }
      else if ((c & 0xf0) === 0xe0) { need = 2; cp = c & 0x0f; min = 0x800; }
      else if ((c & 0xf8) === 0xf0) { need = 3; cp = c & 0x07; min = 0x10000; }
      else { fail('非法起始位元組 0x' + c.toString(16)); i += 1; continue; }
      if (i + need >= b.length + 0 && i + need > b.length - 1) {
        fail('序列截斷');
        break;
      }
      var ok = true;
      for (var j = 1; j <= need; j++) {
        var cc = b[i + j];
        if ((cc & 0xc0) !== 0x80) { ok = false; break; }
        cp = (cp << 6) | (cc & 0x3f);
      }
      if (!ok) { fail('續接位元組非法'); i += 1; continue; }
      if (cp < min) { fail('過長編碼（overlong）'); i += need + 1; continue; }
      if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        fail('碼點超出範圍');
        i += need + 1;
        continue;
      }
      out.push(String.fromCodePoint(cp));
      i += need + 1;
    }
    return out.join('');
  }

  function utf8ByteLength(str) { return utf8Encode(str).length; }

  // ------------------------------------------------------------------
  // Hex 編解碼
  // ------------------------------------------------------------------
  var HEX_DIGITS = '0123456789abcdef';
  function hexEncode(data, options) {
    var b = toBytes(data);
    var upper = !!(options && options.upper);
    var sep = (options && options.separator) || '';
    var parts = [];
    for (var i = 0; i < b.length; i++) {
      var s = HEX_DIGITS[(b[i] >> 4) & 0xf] + HEX_DIGITS[b[i] & 0xf];
      parts.push(upper ? s.toUpperCase() : s);
    }
    return parts.join(sep);
  }

  function hexDecode(str) {
    if (typeof str !== 'string') throw new TypeError('hexDecode 需要字串');
    var s = str.replace(/[\s:_-]/g, '');
    if (s.slice(0, 2).toLowerCase() === '0x') s = s.slice(2);
    if (s.length % 2 !== 0) throw new Error('Hex 字串長度必須為偶數');
    if (!/^[0-9a-fA-F]*$/.test(s)) throw new Error('Hex 字串含有非法字元');
    var out = new Uint8Array(s.length / 2);
    for (var i = 0; i < out.length; i++) {
      out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }

  function isHex(str) {
    if (typeof str !== 'string') return false;
    var s = str.replace(/\s/g, '');
    if (s.slice(0, 2).toLowerCase() === '0x') s = s.slice(2);
    return s.length % 2 === 0 && /^[0-9a-fA-F]*$/.test(s);
  }

  // ------------------------------------------------------------------
  // Base64（標準與 URL 安全變體，RFC 4648）
  // ------------------------------------------------------------------
  var B64_STD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var B64_URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

  function base64Encode(data, options) {
    var b = toBytes(data);
    var url = !!(options && options.url);
    var pad = !(options && options.pad === false);
    var alpha = url ? B64_URL : B64_STD;
    var out = '';
    var i = 0;
    for (; i + 3 <= b.length; i += 3) {
      var n = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
      out += alpha[(n >> 18) & 63] + alpha[(n >> 12) & 63] +
             alpha[(n >> 6) & 63] + alpha[n & 63];
    }
    var rem = b.length - i;
    if (rem === 1) {
      var n1 = b[i] << 16;
      out += alpha[(n1 >> 18) & 63] + alpha[(n1 >> 12) & 63];
      if (pad) out += '==';
    } else if (rem === 2) {
      var n2 = (b[i] << 16) | (b[i + 1] << 8);
      out += alpha[(n2 >> 18) & 63] + alpha[(n2 >> 12) & 63] + alpha[(n2 >> 6) & 63];
      if (pad) out += '=';
    }
    return out;
  }

  function base64Decode(str, options) {
    if (typeof str !== 'string') throw new TypeError('base64Decode 需要字串');
    var s = str.replace(/\s/g, '');
    // 同時接受標準與 URL 安全字母表
    var rev = {};
    var i, ch;
    for (i = 0; i < 64; i++) { rev[B64_STD[i]] = i; rev[B64_URL[i]] = i; }
    var padCount = 0;
    while (s.length && s[s.length - 1] === '=') { s = s.slice(0, -1); padCount++; }
    if (padCount > 2) throw new Error('Base64 padding 過多');
    if (s.length % 4 === 1) throw new Error('Base64 長度非法');
    var out = [];
    var buf = 0, bits = 0;
    for (i = 0; i < s.length; i++) {
      ch = s[i];
      if (!(ch in rev)) throw new Error('Base64 含有非法字元：' + ch);
      buf = (buf << 6) | rev[ch];
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out.push((buf >> bits) & 0xff);
      }
    }
    if (options && options.strict && bits > 0 && ((buf & ((1 << bits) - 1)) !== 0)) {
      throw new Error('Base64 尾端位元非零（非正規編碼）');
    }
    return new Uint8Array(out);
  }

  function base64UrlEncode(data) { return base64Encode(data, { url: true, pad: false }); }
  function base64UrlDecode(str) { return base64Decode(str); }

  // 文字版便利函式（UTF-8 ↔ Base64）
  function base64EncodeText(text, options) { return base64Encode(utf8Encode(text), options); }
  function base64DecodeText(str) { return utf8Decode(base64Decode(str)); }

  // ------------------------------------------------------------------
  // Base32（RFC 4648，含 base32hex 變體）
  // ------------------------------------------------------------------
  var B32_STD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  var B32_HEX = '0123456789ABCDEFGHIJKLMNOPQRSTUV';

  function base32Encode(data, options) {
    var b = toBytes(data);
    var alpha = (options && options.hex) ? B32_HEX : B32_STD;
    var pad = !(options && options.pad === false);
    var out = '';
    var buf = 0, bits = 0;
    for (var i = 0; i < b.length; i++) {
      buf = (buf << 8) | b[i];
      bits += 8;
      while (bits >= 5) {
        bits -= 5;
        out += alpha[(buf >> bits) & 31];
      }
    }
    if (bits > 0) out += alpha[(buf << (5 - bits)) & 31];
    if (pad) {
      while (out.length % 8 !== 0) out += '=';
    }
    return out;
  }

  function base32Decode(str, options) {
    if (typeof str !== 'string') throw new TypeError('base32Decode 需要字串');
    var alpha = (options && options.hex) ? B32_HEX : B32_STD;
    var s = str.replace(/[\s=-]/g, '').toUpperCase();
    var rev = {};
    for (var i = 0; i < 32; i++) rev[alpha[i]] = i;
    var out = [];
    var buf = 0, bits = 0;
    for (var j = 0; j < s.length; j++) {
      var ch = s[j];
      if (!(ch in rev)) throw new Error('Base32 含有非法字元：' + ch);
      buf = (buf << 5) | rev[ch];
      bits += 5;
      if (bits >= 8) {
        bits -= 8;
        out.push((buf >> bits) & 0xff);
      }
    }
    return new Uint8Array(out);
  }

  // ------------------------------------------------------------------
  // Base58（Bitcoin 字母表，排除易混淆字元 0 O I l）
  // ------------------------------------------------------------------
  var B58_ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

  function base58Encode(data) {
    var b = toBytes(data);
    if (b.length === 0) return '';
    var zeros = 0;
    while (zeros < b.length && b[zeros] === 0) zeros++;
    // 以大數除法逐位轉換（教學示意，O(n^2) 對小資料足夠）
    var digits = [0];
    for (var i = zeros; i < b.length; i++) {
      var carry = b[i];
      for (var j = 0; j < digits.length; j++) {
        carry += digits[j] << 8;
        digits[j] = carry % 58;
        carry = (carry / 58) | 0;
      }
      while (carry > 0) {
        digits.push(carry % 58);
        carry = (carry / 58) | 0;
      }
    }
    var out = '';
    for (var z = 0; z < zeros; z++) out += '1';
    if (!(digits.length === 1 && digits[0] === 0)) {
      for (var k = digits.length - 1; k >= 0; k--) out += B58_ALPHA[digits[k]];
    }
    return out;
  }

  function base58Decode(str) {
    if (typeof str !== 'string') throw new TypeError('base58Decode 需要字串');
    if (str === '') return new Uint8Array(0);
    var rev = {};
    for (var i = 0; i < 58; i++) rev[B58_ALPHA[i]] = i;
    var zeros = 0;
    while (zeros < str.length && str[zeros] === '1') zeros++;
    var bytes = [0];
    for (var j = zeros; j < str.length; j++) {
      var ch = str[j];
      if (!(ch in rev)) throw new Error('Base58 含有非法字元：' + ch);
      var carry = rev[ch];
      for (var k = 0; k < bytes.length; k++) {
        carry += bytes[k] * 58;
        bytes[k] = carry & 0xff;
        carry >>= 8;
      }
      while (carry > 0) {
        bytes.push(carry & 0xff);
        carry >>= 8;
      }
    }
    var body = (bytes.length === 1 && bytes[0] === 0) ? [] : bytes.reverse();
    var out = new Uint8Array(zeros + body.length);
    out.set(body, zeros);
    return out;
  }

  // Base58Check：payload + 前 4 位元組 double-SHA256 校驗碼（示意）
  function base58CheckEncode(data) {
    var payload = toBytes(data);
    var check = sha256(sha256(payload)).slice(0, 4);
    return base58Encode(concatBytes(payload, check));
  }
  function base58CheckDecode(str) {
    var raw = base58Decode(str);
    if (raw.length < 4) throw new Error('Base58Check 資料過短');
    var payload = raw.slice(0, raw.length - 4);
    var check = raw.slice(raw.length - 4);
    var expect = sha256(sha256(payload)).slice(0, 4);
    if (!bytesEqual(check, expect)) throw new Error('Base58Check 校驗碼不符');
    return payload;
  }

  // ------------------------------------------------------------------
  // 質數與雜湊常數推導：SHA-2 的常數來自質數平方根/立方根的小數部分，
  // 這裡以 BigInt 整數開根號現場推導，不抄表（示意「從零實作」）。
  // ------------------------------------------------------------------
  function firstPrimes(n) {
    var primes = [];
    var cand = 2;
    while (primes.length < n) {
      var isP = true;
      for (var i = 0; i < primes.length && primes[i] * primes[i] <= cand; i++) {
        if (cand % primes[i] === 0) { isP = false; break; }
      }
      if (isP) primes.push(cand);
      cand += (cand === 2 ? 1 : 2);
    }
    return primes;
  }

  // BigInt 整數平方根（牛頓法）：回傳 floor(sqrt(n))
  function isqrtBig(n) {
    if (n < 0n) throw new Error('負數不可開平方根');
    if (n < 2n) return n;
    var bits = n.toString(2).length;
    var x = 1n << BigInt((bits + 1) >> 1);
    var y = (x + n / x) >> 1n;
    while (y < x) {
      x = y;
      y = (x + n / x) >> 1n;
    }
    return x;
  }

  // BigInt 整數立方根（牛頓法）：回傳 floor(cbrt(n))
  function icbrtBig(n) {
    if (n < 0n) throw new Error('負數不可開立方根');
    if (n < 2n) return n;
    var bits = n.toString(2).length;
    var x = 1n << BigInt(Math.ceil(bits / 3) + 1);
    var y = (2n * x + n / (x * x)) / 3n;
    while (y < x) {
      x = y;
      y = (2n * x + n / (x * x)) / 3n;
    }
    while (x * x * x > n) x -= 1n;
    while ((x + 1n) * (x + 1n) * (x + 1n) <= n) x += 1n;
    return x;
  }

  // frac(sqrt(p)) 的前 `bits` 位元
  function sqrtFracBits(p, bits) {
    var scaled = isqrtBig(BigInt(p) << BigInt(2 * bits));
    return scaled & ((1n << BigInt(bits)) - 1n);
  }
  // frac(cbrt(p)) 的前 `bits` 位元
  function cbrtFracBits(p, bits) {
    var scaled = icbrtBig(BigInt(p) << BigInt(3 * bits));
    return scaled & ((1n << BigInt(bits)) - 1n);
  }

  var PRIMES_80 = firstPrimes(80);
  var SHA256_H0 = PRIMES_80.slice(0, 8).map(function (p) { return Number(sqrtFracBits(p, 32)); });
  var SHA256_K = PRIMES_80.slice(0, 64).map(function (p) { return Number(cbrtFracBits(p, 32)); });
  var SHA512_H0 = PRIMES_80.slice(0, 8).map(function (p) { return sqrtFracBits(p, 64); });
  var SHA512_K = PRIMES_80.map(function (p) { return cbrtFracBits(p, 64); });
  // SHA-384 初始值：質數 23..53 平方根小數部分（FIPS 180-4 規定）
  var SHA384_H0 = firstPrimes(16).slice(8, 16).map(function (p) { return sqrtFracBits(p, 64); });

  // Merkle–Damgård padding（大端長度，SHA-1/256 用）
  function padBE64(msg, blockSize) {
    var len = msg.length;
    var total = len + 1 + 8;
    total += (blockSize - (total % blockSize)) % blockSize;
    var out = new Uint8Array(total);
    out.set(msg, 0);
    out[len] = 0x80;
    var bitLenHi = Math.floor(len / 0x20000000);
    var bitLenLo = (len << 3) >>> 0;
    writeU32BE(out, total - 8, bitLenHi);
    writeU32BE(out, total - 4, bitLenLo);
    return out;
  }

  // ------------------------------------------------------------------
  // MD5（RFC 1321）— 已被破解，僅供教學與相容性示意，勿用於安全用途
  // ------------------------------------------------------------------
  var MD5_S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
  ];
  var MD5_K = [];
  for (var md5i = 0; md5i < 64; md5i++) {
    MD5_K.push(Math.floor(Math.abs(Math.sin(md5i + 1)) * 4294967296) >>> 0);
  }

  function md5(data) {
    var msg = toBytes(data);
    var len = msg.length;
    var total = len + 1 + 8;
    total += (64 - (total % 64)) % 64;
    var padded = new Uint8Array(total);
    padded.set(msg, 0);
    padded[len] = 0x80;
    writeU32LE(padded, total - 8, (len << 3) >>> 0);
    writeU32LE(padded, total - 4, Math.floor(len / 0x20000000));

    var a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    var M = new Array(16);
    for (var block = 0; block < total; block += 64) {
      for (var t = 0; t < 16; t++) M[t] = readU32LE(padded, block + t * 4);
      var A = a0, B = b0, C = c0, D = d0;
      for (var i = 0; i < 64; i++) {
        var F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
        else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * i) % 16; }
        F = (F + A + MD5_K[i] + M[g]) >>> 0;
        A = D; D = C; C = B;
        B = (B + rotl32(F, MD5_S[i])) >>> 0;
      }
      a0 = (a0 + A) >>> 0;
      b0 = (b0 + B) >>> 0;
      c0 = (c0 + C) >>> 0;
      d0 = (d0 + D) >>> 0;
    }
    var out = new Uint8Array(16);
    writeU32LE(out, 0, a0);
    writeU32LE(out, 4, b0);
    writeU32LE(out, 8, c0);
    writeU32LE(out, 12, d0);
    return out;
  }

  // ------------------------------------------------------------------
  // SHA-1（FIPS 180-4）— 已有實用碰撞攻擊，僅供教學示意
  // ------------------------------------------------------------------
  function sha1(data) {
    var padded = padBE64(toBytes(data), 64);
    var h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
    var w = new Array(80);
    for (var block = 0; block < padded.length; block += 64) {
      var t;
      for (t = 0; t < 16; t++) w[t] = readU32BE(padded, block + t * 4);
      for (t = 16; t < 80; t++) {
        w[t] = rotl32(w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16], 1);
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
      for (t = 0; t < 80; t++) {
        var f, k;
        if (t < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
        else if (t < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
        else if (t < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
        else { f = b ^ c ^ d; k = 0xca62c1d6; }
        var temp = (rotl32(a, 5) + f + e + k + w[t]) >>> 0;
        e = d; d = c; c = rotl32(b, 30); b = a; a = temp;
      }
      h[0] = (h[0] + a) >>> 0;
      h[1] = (h[1] + b) >>> 0;
      h[2] = (h[2] + c) >>> 0;
      h[3] = (h[3] + d) >>> 0;
      h[4] = (h[4] + e) >>> 0;
    }
    var out = new Uint8Array(20);
    for (var i = 0; i < 5; i++) writeU32BE(out, i * 4, h[i]);
    return out;
  }

  // ------------------------------------------------------------------
  // SHA-256 / SHA-224（FIPS 180-4）
  // ------------------------------------------------------------------
  function sha256Core(data, hInit, outLen) {
    var padded = padBE64(toBytes(data), 64);
    var h = hInit.slice();
    var w = new Array(64);
    for (var block = 0; block < padded.length; block += 64) {
      var t;
      for (t = 0; t < 16; t++) w[t] = readU32BE(padded, block + t * 4);
      for (t = 16; t < 64; t++) {
        var s0 = rotr32(w[t - 15], 7) ^ rotr32(w[t - 15], 18) ^ (w[t - 15] >>> 3);
        var s1 = rotr32(w[t - 2], 17) ^ rotr32(w[t - 2], 19) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3];
      var e = h[4], f = h[5], g = h[6], hh = h[7];
      for (t = 0; t < 64; t++) {
        var S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
        var ch = (e & f) ^ (~e & g);
        var temp1 = (hh + S1 + ch + SHA256_K[t] + w[t]) >>> 0;
        var S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) >>> 0;
        hh = g; g = f; f = e;
        e = (d + temp1) >>> 0;
        d = c; c = b; b = a;
        a = (temp1 + temp2) >>> 0;
      }
      h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0;
      h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
      h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0;
      h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
    }
    var out = new Uint8Array(outLen);
    for (var i = 0; i < outLen / 4; i++) writeU32BE(out, i * 4, h[i]);
    return out;
  }

  function sha256(data) { return sha256Core(data, SHA256_H0, 32); }
  // SHA-224 初始值為質數平方根小數部分的「第二個」32 位元（FIPS 180-4）
  var SHA224_H0 = PRIMES_80.slice(8, 16).map(function (p) {
    return Number(isqrtBig(BigInt(p) << 128n) & 0xffffffffn);
  });
  function sha224(data) { return sha256Core(data, SHA224_H0, 28); }

  // ------------------------------------------------------------------
  // SHA-512 / SHA-384（FIPS 180-4，64 位元運算以 BigInt 實作）
  // ------------------------------------------------------------------
  var MASK64 = (1n << 64n) - 1n;
  function rotr64(x, n) {
    var bn = BigInt(n);
    return ((x >> bn) | (x << (64n - bn))) & MASK64;
  }

  function sha512Core(data, hInit, outLen) {
    var msg = toBytes(data);
    var len = msg.length;
    var total = len + 1 + 16;
    total += (128 - (total % 128)) % 128;
    var padded = new Uint8Array(total);
    padded.set(msg, 0);
    padded[len] = 0x80;
    var bitLen = BigInt(len) * 8n;
    for (var i = 0; i < 8; i++) {
      padded[total - 1 - i] = Number((bitLen >> BigInt(i * 8)) & 0xffn);
    }
    var h = hInit.slice();
    var w = new Array(80);
    for (var block = 0; block < total; block += 128) {
      var t;
      for (t = 0; t < 16; t++) {
        var word = 0n;
        for (var j = 0; j < 8; j++) word = (word << 8n) | BigInt(padded[block + t * 8 + j]);
        w[t] = word;
      }
      for (t = 16; t < 80; t++) {
        var s0 = rotr64(w[t - 15], 1) ^ rotr64(w[t - 15], 8) ^ (w[t - 15] >> 7n);
        var s1 = rotr64(w[t - 2], 19) ^ rotr64(w[t - 2], 61) ^ (w[t - 2] >> 6n);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) & MASK64;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3];
      var e = h[4], f = h[5], g = h[6], hh = h[7];
      for (t = 0; t < 80; t++) {
        var S1 = rotr64(e, 14) ^ rotr64(e, 18) ^ rotr64(e, 41);
        var ch = (e & f) ^ ((~e & MASK64) & g);
        var temp1 = (hh + S1 + ch + SHA512_K[t] + w[t]) & MASK64;
        var S0 = rotr64(a, 28) ^ rotr64(a, 34) ^ rotr64(a, 39);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) & MASK64;
        hh = g; g = f; f = e;
        e = (d + temp1) & MASK64;
        d = c; c = b; b = a;
        a = (temp1 + temp2) & MASK64;
      }
      h[0] = (h[0] + a) & MASK64; h[1] = (h[1] + b) & MASK64;
      h[2] = (h[2] + c) & MASK64; h[3] = (h[3] + d) & MASK64;
      h[4] = (h[4] + e) & MASK64; h[5] = (h[5] + f) & MASK64;
      h[6] = (h[6] + g) & MASK64; h[7] = (h[7] + hh) & MASK64;
    }
    var out = new Uint8Array(outLen);
    for (var k = 0; k < outLen; k++) {
      out[k] = Number((h[(k / 8) | 0] >> BigInt(56 - (k % 8) * 8)) & 0xffn);
    }
    return out;
  }

  function sha512(data) { return sha512Core(data, SHA512_H0, 64); }
  function sha384(data) { return sha512Core(data, SHA384_H0, 48); }

  // ------------------------------------------------------------------
  // 統一雜湊介面 + HMAC（RFC 2104）+ PBKDF2（RFC 8018）
  // ------------------------------------------------------------------
  var HASH_INFO = {
    'md5':    { fn: md5,    blockSize: 64,  digestSize: 16, secure: false },
    'sha1':   { fn: sha1,   blockSize: 64,  digestSize: 20, secure: false },
    'sha-1':  { fn: sha1,   blockSize: 64,  digestSize: 20, secure: false },
    'sha224': { fn: sha224, blockSize: 64,  digestSize: 28, secure: true },
    'sha256': { fn: sha256, blockSize: 64,  digestSize: 32, secure: true },
    'sha-256': { fn: sha256, blockSize: 64, digestSize: 32, secure: true },
    'sha384': { fn: sha384, blockSize: 128, digestSize: 48, secure: true },
    'sha512': { fn: sha512, blockSize: 128, digestSize: 64, secure: true },
    'sha-512': { fn: sha512, blockSize: 128, digestSize: 64, secure: true }
  };

  function hashInfo(name) {
    var info = HASH_INFO[String(name).toLowerCase()];
    if (!info) throw new Error('不支援的雜湊演算法：' + name);
    return info;
  }

  function digest(name, data) { return hashInfo(name).fn(data); }
  function digestHex(name, data) { return hexEncode(digest(name, data)); }
  function md5Hex(data) { return hexEncode(md5(data)); }
  function sha1Hex(data) { return hexEncode(sha1(data)); }
  function sha256Hex(data) { return hexEncode(sha256(data)); }
  function sha512Hex(data) { return hexEncode(sha512(data)); }

  function hmac(name, key, data) {
    var info = hashInfo(name);
    var k = toBytes(key);
    if (k.length > info.blockSize) k = info.fn(k);
    var ipad = new Uint8Array(info.blockSize);
    var opad = new Uint8Array(info.blockSize);
    for (var i = 0; i < info.blockSize; i++) {
      var kb = i < k.length ? k[i] : 0;
      ipad[i] = kb ^ 0x36;
      opad[i] = kb ^ 0x5c;
    }
    var inner = info.fn(concatBytes(ipad, toBytes(data)));
    return info.fn(concatBytes(opad, inner));
  }
  function hmacHex(name, key, data) { return hexEncode(hmac(name, key, data)); }

  function hmacVerify(name, key, data, expected) {
    var actual = hmac(name, key, data);
    var exp = (typeof expected === 'string' && isHex(expected) && expected.length === actual.length * 2)
      ? hexDecode(expected) : toBytes(expected);
    return bytesEqual(actual, exp);
  }

  // PBKDF2：options {hash='sha256', iterations=10000, dkLen=32}
  // 示意：迭代次數請依硬體調整；正式密碼儲存請用專用 KDF（bcrypt/argon2）。
  function pbkdf2(password, salt, options) {
    var opts = options || {};
    var name = opts.hash || 'sha256';
    var iterations = opts.iterations || 10000;
    var dkLen = opts.dkLen || 32;
    if (iterations < 1) throw new Error('PBKDF2 迭代次數必須 ≥ 1');
    if (dkLen < 1 || dkLen > 1024) throw new Error('PBKDF2 dkLen 超出合理範圍');
    var info = hashInfo(name);
    var pw = toBytes(password);
    var saltBytes = toBytes(salt);
    var blocks = Math.ceil(dkLen / info.digestSize);
    var out = new Uint8Array(blocks * info.digestSize);
    for (var block = 1; block <= blocks; block++) {
      var u = hmac(name, pw, concatBytes(saltBytes, u32beBytes(block)));
      var t = new Uint8Array(u);
      for (var i = 1; i < iterations; i++) {
        u = hmac(name, pw, u);
        for (var j = 0; j < t.length; j++) t[j] ^= u[j];
      }
      out.set(t, (block - 1) * info.digestSize);
    }
    return out.slice(0, dkLen);
  }
  function pbkdf2Hex(password, salt, options) {
    return hexEncode(pbkdf2(password, salt, options));
  }

  // 簡易 HKDF（RFC 5869，extract + expand，示意）
  function hkdf(name, ikm, salt, info, length) {
    var hash = hashInfo(name);
    var saltBytes = (salt === undefined || salt === null || toBytes(salt).length === 0)
      ? new Uint8Array(hash.digestSize) : toBytes(salt);
    var prk = hmac(name, saltBytes, toBytes(ikm));
    var infoBytes = toBytes(info || '');
    var out = new Uint8Array(0);
    var t = new Uint8Array(0);
    var counter = 1;
    while (out.length < length) {
      t = hmac(name, prk, concatBytes(t, infoBytes, new Uint8Array([counter])));
      out = concatBytes(out, t);
      counter++;
      if (counter > 255) throw new Error('HKDF 輸出長度過長');
    }
    return out.slice(0, length);
  }

  // ------------------------------------------------------------------
  // 校驗碼：CRC32 / CRC32C / Adler32 / FNV-1a / MurmurHash3
  // （非密碼學雜湊，僅供完整性檢查與雜湊表示意）
  // ------------------------------------------------------------------
  function makeCrcTable(poly) {
    var table = new Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (poly ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    return table;
  }
  var CRC32_TABLE = makeCrcTable(0xedb88320);   // IEEE 802.3
  var CRC32C_TABLE = makeCrcTable(0x82f63b78);  // Castagnoli

  function crc32With(table, data, seed) {
    var b = toBytes(data);
    var crc = ((seed || 0) ^ 0xffffffff) >>> 0;
    for (var i = 0; i < b.length; i++) {
      crc = (table[(crc ^ b[i]) & 0xff] ^ (crc >>> 8)) >>> 0;
    }
    return (crc ^ 0xffffffff) >>> 0;
  }
  function crc32(data, seed) { return crc32With(CRC32_TABLE, data, seed); }
  function crc32c(data, seed) { return crc32With(CRC32C_TABLE, data, seed); }
  function crc32Hex(data) {
    return ('0000000' + crc32(data).toString(16)).slice(-8);
  }

  function adler32(data, seed) {
    var b = toBytes(data);
    var MOD = 65521;
    var a = (seed === undefined ? 1 : seed) & 0xffff;
    var bb = ((seed || 0) >>> 16) & 0xffff;
    if (seed === undefined) { a = 1; bb = 0; }
    var i = 0;
    while (i < b.length) {
      // 分段取模避免溢位（5552 為 NMAX）
      var end = Math.min(i + 5552, b.length);
      for (; i < end; i++) {
        a += b[i];
        bb += a;
      }
      a %= MOD;
      bb %= MOD;
    }
    return (((bb << 16) | a) >>> 0);
  }

  function fnv1a32(data, seed) {
    var b = toBytes(data);
    var h = (seed === undefined ? 0x811c9dc5 : seed) >>> 0;
    for (var i = 0; i < b.length; i++) {
      h ^= b[i];
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }
  function fnv132(data, seed) {
    var b = toBytes(data);
    var h = (seed === undefined ? 0x811c9dc5 : seed) >>> 0;
    for (var i = 0; i < b.length; i++) {
      h = Math.imul(h, 0x01000193) >>> 0;
      h ^= b[i];
    }
    return h >>> 0;
  }
  // 64 位元版回傳 BigInt
  function fnv1a64(data, seed) {
    var b = toBytes(data);
    var h = (seed === undefined ? 0xcbf29ce484222325n : BigInt(seed)) & MASK64;
    var prime = 0x100000001b3n;
    for (var i = 0; i < b.length; i++) {
      h ^= BigInt(b[i]);
      h = (h * prime) & MASK64;
    }
    return h;
  }

  // MurmurHash3 x86 32-bit（Austin Appleby，公開領域演算法的教學重寫）
  function murmur3(data, seed) {
    var b = toBytes(data);
    var h = (seed || 0) >>> 0;
    var c1 = 0xcc9e2d51, c2 = 0x1b873593;
    var len = b.length;
    var blocks = Math.floor(len / 4);
    for (var i = 0; i < blocks; i++) {
      var k = readU32LE(b, i * 4);
      k = Math.imul(k, c1);
      k = rotl32(k, 15);
      k = Math.imul(k, c2);
      h ^= k;
      h = rotl32(h, 13);
      h = (Math.imul(h, 5) + 0xe6546b64) >>> 0;
    }
    var tail = b.slice(blocks * 4);
    var k1 = 0;
    if (tail.length >= 3) k1 ^= tail[2] << 16;
    if (tail.length >= 2) k1 ^= tail[1] << 8;
    if (tail.length >= 1) {
      k1 ^= tail[0];
      k1 = Math.imul(k1, c1);
      k1 = rotl32(k1, 15);
      k1 = Math.imul(k1, c2);
      h ^= k1;
    }
    h ^= len;
    // fmix32 最終混攪
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h >>> 0;
  }

  // 雪崩品質小工具：輸入差 1 bit 時輸出平均翻轉比例（示意統計）
  function avalancheScore(hashFn, samples) {
    var n = samples || 64;
    var totalBits = 0, flipped = 0;
    for (var i = 0; i < n; i++) {
      var base = 'avalanche-' + i;
      var h1 = hashFn(base) >>> 0;
      var h2 = hashFn(base + 'X') >>> 0;
      var x = (h1 ^ h2) >>> 0;
      while (x) { flipped += x & 1; x >>>= 1; }
      totalBits += 32;
    }
    return flipped / totalBits;
  }

  // ------------------------------------------------------------------
  // AES（FIPS-197）128/192/256，ECB/CBC + PKCS#7
  // S-box 不抄表：以 GF(2^8) 乘法反元素 + 仿射變換現場生成。
  // 示意／教學：ECB 會洩漏明文圖樣、CBC 無完整性保護，勿用於生產安全。
  // ------------------------------------------------------------------
  function gfMul(a, b) {
    var p = 0;
    for (var i = 0; i < 8; i++) {
      if (b & 1) p ^= a;
      var hi = a & 0x80;
      a = (a << 1) & 0xff;
      if (hi) a ^= 0x1b; // 約化多項式 x^8+x^4+x^3+x+1
      b >>= 1;
    }
    return p;
  }
  function gfPow(a, e) {
    var r = 1;
    while (e > 0) {
      if (e & 1) r = gfMul(r, a);
      a = gfMul(a, a);
      e >>= 1;
    }
    return r;
  }
  function gfInv(a) { return a === 0 ? 0 : gfPow(a, 254); }

  var AES_SBOX = new Array(256);
  var AES_INV_SBOX = new Array(256);
  (function buildSbox() {
    function rotl8(x, n) { return ((x << n) | (x >> (8 - n))) & 0xff; }
    for (var i = 0; i < 256; i++) {
      var inv = gfInv(i);
      var s = inv ^ rotl8(inv, 1) ^ rotl8(inv, 2) ^ rotl8(inv, 3) ^ rotl8(inv, 4) ^ 0x63;
      s &= 0xff;
      AES_SBOX[i] = s;
      AES_INV_SBOX[s] = i;
    }
  })();

  // 金鑰擴展：回傳 {roundKeys: Uint8Array, rounds}
  function aesExpandKey(key) {
    var k = toBytes(key);
    if ([16, 24, 32].indexOf(k.length) < 0) {
      throw new Error('AES 金鑰長度必須為 16/24/32 位元組，收到 ' + k.length);
    }
    var Nk = k.length / 4;
    var Nr = Nk + 6;
    var totalWords = 4 * (Nr + 1);
    var w = new Uint8Array(totalWords * 4);
    w.set(k, 0);
    var rcon = 1;
    for (var i = Nk; i < totalWords; i++) {
      var t0 = w[(i - 1) * 4], t1 = w[(i - 1) * 4 + 1];
      var t2 = w[(i - 1) * 4 + 2], t3 = w[(i - 1) * 4 + 3];
      if (i % Nk === 0) {
        // RotWord + SubWord + Rcon
        var tmp = t0;
        t0 = AES_SBOX[t1] ^ rcon;
        t1 = AES_SBOX[t2];
        t2 = AES_SBOX[t3];
        t3 = AES_SBOX[tmp];
        rcon = gfMul(rcon, 2);
      } else if (Nk > 6 && i % Nk === 4) {
        t0 = AES_SBOX[t0]; t1 = AES_SBOX[t1];
        t2 = AES_SBOX[t2]; t3 = AES_SBOX[t3];
      }
      w[i * 4] = w[(i - Nk) * 4] ^ t0;
      w[i * 4 + 1] = w[(i - Nk) * 4 + 1] ^ t1;
      w[i * 4 + 2] = w[(i - Nk) * 4 + 2] ^ t2;
      w[i * 4 + 3] = w[(i - Nk) * 4 + 3] ^ t3;
    }
    return { roundKeys: w, rounds: Nr, keyBits: k.length * 8 };
  }

  function aesAddRoundKey(state, roundKeys, round) {
    for (var i = 0; i < 16; i++) state[i] ^= roundKeys[round * 16 + i];
  }
  function aesSubBytes(state, box) {
    for (var i = 0; i < 16; i++) state[i] = box[state[i]];
  }
  // state 以 column-major 排列：state[row + 4*col]
  function aesShiftRows(state) {
    var t = new Uint8Array(state);
    for (var r = 0; r < 4; r++) {
      for (var c = 0; c < 4; c++) {
        state[r + 4 * c] = t[r + 4 * ((c + r) % 4)];
      }
    }
  }
  function aesInvShiftRows(state) {
    var t = new Uint8Array(state);
    for (var r = 0; r < 4; r++) {
      for (var c = 0; c < 4; c++) {
        state[r + 4 * c] = t[r + 4 * ((c - r + 4) % 4)];
      }
    }
  }
  function aesMixColumns(state) {
    for (var c = 0; c < 4; c++) {
      var i = 4 * c;
      var a0 = state[i], a1 = state[i + 1], a2 = state[i + 2], a3 = state[i + 3];
      state[i]     = gfMul(a0, 2) ^ gfMul(a1, 3) ^ a2 ^ a3;
      state[i + 1] = a0 ^ gfMul(a1, 2) ^ gfMul(a2, 3) ^ a3;
      state[i + 2] = a0 ^ a1 ^ gfMul(a2, 2) ^ gfMul(a3, 3);
      state[i + 3] = gfMul(a0, 3) ^ a1 ^ a2 ^ gfMul(a3, 2);
    }
  }
  function aesInvMixColumns(state) {
    for (var c = 0; c < 4; c++) {
      var i = 4 * c;
      var a0 = state[i], a1 = state[i + 1], a2 = state[i + 2], a3 = state[i + 3];
      state[i]     = gfMul(a0, 14) ^ gfMul(a1, 11) ^ gfMul(a2, 13) ^ gfMul(a3, 9);
      state[i + 1] = gfMul(a0, 9) ^ gfMul(a1, 14) ^ gfMul(a2, 11) ^ gfMul(a3, 13);
      state[i + 2] = gfMul(a0, 13) ^ gfMul(a1, 9) ^ gfMul(a2, 14) ^ gfMul(a3, 11);
      state[i + 3] = gfMul(a0, 11) ^ gfMul(a1, 13) ^ gfMul(a2, 9) ^ gfMul(a3, 14);
    }
  }

  function aesEncryptBlock(key, block) {
    var expanded = (key && key.roundKeys) ? key : aesExpandKey(key);
    var b = toBytes(block);
    if (b.length !== 16) throw new Error('AES 區塊必須為 16 位元組');
    var state = new Uint8Array(b);
    aesAddRoundKey(state, expanded.roundKeys, 0);
    for (var round = 1; round < expanded.rounds; round++) {
      aesSubBytes(state, AES_SBOX);
      aesShiftRows(state);
      aesMixColumns(state);
      aesAddRoundKey(state, expanded.roundKeys, round);
    }
    aesSubBytes(state, AES_SBOX);
    aesShiftRows(state);
    aesAddRoundKey(state, expanded.roundKeys, expanded.rounds);
    return state;
  }

  function aesDecryptBlock(key, block) {
    var expanded = (key && key.roundKeys) ? key : aesExpandKey(key);
    var b = toBytes(block);
    if (b.length !== 16) throw new Error('AES 區塊必須為 16 位元組');
    var state = new Uint8Array(b);
    aesAddRoundKey(state, expanded.roundKeys, expanded.rounds);
    for (var round = expanded.rounds - 1; round >= 1; round--) {
      aesInvShiftRows(state);
      aesSubBytes(state, AES_INV_SBOX);
      aesAddRoundKey(state, expanded.roundKeys, round);
      aesInvMixColumns(state);
    }
    aesInvShiftRows(state);
    aesSubBytes(state, AES_INV_SBOX);
    aesAddRoundKey(state, expanded.roundKeys, 0);
    return state;
  }

  // PKCS#7 padding（blockSize 預設 16）
  function pkcs7Pad(data, blockSize) {
    var bs = blockSize || 16;
    if (bs < 1 || bs > 255) throw new Error('PKCS#7 blockSize 必須介於 1..255');
    var b = toBytes(data);
    var padLen = bs - (b.length % bs);
    var out = new Uint8Array(b.length + padLen);
    out.set(b, 0);
    for (var i = b.length; i < out.length; i++) out[i] = padLen;
    return out;
  }
  function pkcs7Unpad(data, blockSize) {
    var bs = blockSize || 16;
    var b = toBytes(data);
    if (b.length === 0 || b.length % bs !== 0) throw new Error('PKCS#7 資料長度非法');
    var padLen = b[b.length - 1];
    if (padLen < 1 || padLen > bs || padLen > b.length) throw new Error('PKCS#7 padding 非法');
    for (var i = b.length - padLen; i < b.length; i++) {
      if (b[i] !== padLen) throw new Error('PKCS#7 padding 內容不一致');
    }
    return b.slice(0, b.length - padLen);
  }

  // ECB：options.pad=false 時輸入長度必須為 16 的倍數（示意：ECB 不安全）
  function aesEcbEncrypt(key, data, options) {
    var expanded = aesExpandKey(key);
    var b = toBytes(data);
    if (!(options && options.pad === false)) b = pkcs7Pad(b, 16);
    if (b.length % 16 !== 0) throw new Error('ECB 明文長度必須為 16 的倍數');
    var out = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i += 16) {
      out.set(aesEncryptBlock(expanded, b.slice(i, i + 16)), i);
    }
    return out;
  }
  function aesEcbDecrypt(key, data, options) {
    var expanded = aesExpandKey(key);
    var b = toBytes(data);
    if (b.length % 16 !== 0) throw new Error('ECB 密文長度必須為 16 的倍數');
    var out = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i += 16) {
      out.set(aesDecryptBlock(expanded, b.slice(i, i + 16)), i);
    }
    if (options && options.pad === false) return out;
    return pkcs7Unpad(out, 16);
  }

  // CBC：iv 必須 16 位元組（未給則用全零，僅供教學重現性示意）
  function aesCbcEncrypt(key, data, iv, options) {
    var expanded = aesExpandKey(key);
    var ivBytes = iv === undefined ? new Uint8Array(16) : toBytes(iv);
    if (ivBytes.length !== 16) throw new Error('CBC IV 必須為 16 位元組');
    var b = toBytes(data);
    if (!(options && options.pad === false)) b = pkcs7Pad(b, 16);
    if (b.length % 16 !== 0) throw new Error('CBC 明文長度必須為 16 的倍數');
    var out = new Uint8Array(b.length);
    var prev = ivBytes;
    for (var i = 0; i < b.length; i += 16) {
      var block = xorBytes(b.slice(i, i + 16), prev);
      var enc = aesEncryptBlock(expanded, block);
      out.set(enc, i);
      prev = enc;
    }
    return out;
  }
  function aesCbcDecrypt(key, data, iv, options) {
    var expanded = aesExpandKey(key);
    var ivBytes = iv === undefined ? new Uint8Array(16) : toBytes(iv);
    if (ivBytes.length !== 16) throw new Error('CBC IV 必須為 16 位元組');
    var b = toBytes(data);
    if (b.length % 16 !== 0) throw new Error('CBC 密文長度必須為 16 的倍數');
    var out = new Uint8Array(b.length);
    var prev = ivBytes;
    for (var i = 0; i < b.length; i += 16) {
      var block = b.slice(i, i + 16);
      var dec = aesDecryptBlock(expanded, block);
      out.set(xorBytes(dec, prev), i);
      prev = block;
    }
    if (options && options.pad === false) return out;
    return pkcs7Unpad(out, 16);
  }

  // CTR 模式（示意）：計數器為 128 位元大端整數遞增
  function aesCtrCrypt(key, data, iv) {
    var expanded = aesExpandKey(key);
    var counter = iv === undefined ? new Uint8Array(16) : toBytes(iv);
    if (counter.length !== 16) throw new Error('CTR IV/計數器必須為 16 位元組');
    counter = new Uint8Array(counter);
    var b = toBytes(data);
    var out = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i += 16) {
      var keystream = aesEncryptBlock(expanded, counter);
      var n = Math.min(16, b.length - i);
      for (var j = 0; j < n; j++) out[i + j] = b[i + j] ^ keystream[j];
      for (var k = 15; k >= 0; k--) {
        counter[k] = (counter[k] + 1) & 0xff;
        if (counter[k] !== 0) break;
      }
    }
    return out;
  }

  // ------------------------------------------------------------------
  // RC4（示意：已知弱點，勿用於生產；drop 可丟棄前段 keystream）
  // ------------------------------------------------------------------
  function rc4(key, data, options) {
    var k = toBytes(key);
    if (k.length === 0 || k.length > 256) throw new Error('RC4 金鑰長度必須介於 1..256 位元組');
    var S = new Array(256);
    var i, j = 0, tmp;
    for (i = 0; i < 256; i++) S[i] = i;
    for (i = 0; i < 256; i++) {
      j = (j + S[i] + k[i % k.length]) & 0xff;
      tmp = S[i]; S[i] = S[j]; S[j] = tmp;
    }
    var drop = (options && options.drop) || 0;
    var a = 0, bIdx = 0;
    function nextByte() {
      a = (a + 1) & 0xff;
      bIdx = (bIdx + S[a]) & 0xff;
      tmp = S[a]; S[a] = S[bIdx]; S[bIdx] = tmp;
      return S[(S[a] + S[bIdx]) & 0xff];
    }
    for (i = 0; i < drop; i++) nextByte();
    var d = toBytes(data);
    var out = new Uint8Array(d.length);
    for (i = 0; i < d.length; i++) out[i] = d[i] ^ nextByte();
    return out;
  }

  // ------------------------------------------------------------------
  // ChaCha20（RFC 8439）：32 位元組金鑰 + 12 位元組 nonce + 32 位元計數器
  // 示意／教學實作，未做常數時間防護。
  // ------------------------------------------------------------------
  function chachaQuarterRound(x, a, b, c, d) {
    x[a] = (x[a] + x[b]) >>> 0; x[d] = rotl32(x[d] ^ x[a], 16);
    x[c] = (x[c] + x[d]) >>> 0; x[b] = rotl32(x[b] ^ x[c], 12);
    x[a] = (x[a] + x[b]) >>> 0; x[d] = rotl32(x[d] ^ x[a], 8);
    x[c] = (x[c] + x[d]) >>> 0; x[b] = rotl32(x[b] ^ x[c], 7);
  }

  function chacha20Block(key, nonce, counter) {
    var k = toBytes(key), n = toBytes(nonce);
    if (k.length !== 32) throw new Error('ChaCha20 金鑰必須為 32 位元組');
    if (n.length !== 12) throw new Error('ChaCha20 nonce 必須為 12 位元組');
    var constants = utf8Encode('expand 32-byte k');
    var state = new Array(16);
    var i;
    for (i = 0; i < 4; i++) state[i] = readU32LE(constants, i * 4);
    for (i = 0; i < 8; i++) state[4 + i] = readU32LE(k, i * 4);
    state[12] = (counter || 0) >>> 0;
    for (i = 0; i < 3; i++) state[13 + i] = readU32LE(n, i * 4);
    var work = state.slice();
    for (var round = 0; round < 10; round++) {
      // column rounds
      chachaQuarterRound(work, 0, 4, 8, 12);
      chachaQuarterRound(work, 1, 5, 9, 13);
      chachaQuarterRound(work, 2, 6, 10, 14);
      chachaQuarterRound(work, 3, 7, 11, 15);
      // diagonal rounds
      chachaQuarterRound(work, 0, 5, 10, 15);
      chachaQuarterRound(work, 1, 6, 11, 12);
      chachaQuarterRound(work, 2, 7, 8, 13);
      chachaQuarterRound(work, 3, 4, 9, 14);
    }
    var out = new Uint8Array(64);
    for (i = 0; i < 16; i++) {
      writeU32LE(out, i * 4, (work[i] + state[i]) >>> 0);
    }
    return out;
  }

  function chacha20(key, nonce, data, counter) {
    var d = toBytes(data);
    var out = new Uint8Array(d.length);
    var ctr = (counter || 0) >>> 0;
    for (var i = 0; i < d.length; i += 64) {
      var keystream = chacha20Block(key, nonce, ctr);
      ctr = (ctr + 1) >>> 0;
      var n = Math.min(64, d.length - i);
      for (var j = 0; j < n; j++) out[i + j] = d[i + j] ^ keystream[j];
    }
    return out;
  }
  // 加密與解密相同（XOR keystream）
  function chacha20Encrypt(key, nonce, data, counter) {
    return chacha20(key, nonce, data, counter);
  }
  function chacha20Decrypt(key, nonce, data, counter) {
    return chacha20(key, nonce, data, counter);
  }

  // ------------------------------------------------------------------
  // 位元串流工具（Huffman / LZW 共用，MSB-first）
  // ------------------------------------------------------------------
  function BitWriter() {
    this.bytes = [];
    this.current = 0;
    this.filled = 0;
    this.bitLength = 0;
  }
  BitWriter.prototype.writeBit = function (bit) {
    this.current = (this.current << 1) | (bit & 1);
    this.filled++;
    this.bitLength++;
    if (this.filled === 8) {
      this.bytes.push(this.current & 0xff);
      this.current = 0;
      this.filled = 0;
    }
  };
  BitWriter.prototype.writeBits = function (value, count) {
    for (var i = count - 1; i >= 0; i--) this.writeBit((value >> i) & 1);
  };
  BitWriter.prototype.writeCodeString = function (code) {
    for (var i = 0; i < code.length; i++) this.writeBit(code[i] === '1' ? 1 : 0);
  };
  BitWriter.prototype.finish = function () {
    if (this.filled > 0) {
      this.bytes.push((this.current << (8 - this.filled)) & 0xff);
      this.current = 0;
      this.filled = 0;
    }
    return new Uint8Array(this.bytes);
  };

  function BitReader(bytes, bitLength) {
    this.bytes = toBytes(bytes);
    this.bitLength = (bitLength === undefined) ? this.bytes.length * 8 : bitLength;
    this.pos = 0;
  }
  BitReader.prototype.readBit = function () {
    if (this.pos >= this.bitLength) throw new Error('位元串流已結束');
    var byte = this.bytes[(this.pos / 8) | 0];
    var bit = (byte >> (7 - (this.pos % 8))) & 1;
    this.pos++;
    return bit;
  };
  BitReader.prototype.readBits = function (count) {
    var v = 0;
    for (var i = 0; i < count; i++) v = (v << 1) | this.readBit();
    return v;
  };
  BitReader.prototype.remaining = function () { return this.bitLength - this.pos; };

  function compressionStats(originalSize, compressedSize) {
    var ratio = originalSize === 0 ? 1 : compressedSize / originalSize;
    return {
      originalSize: originalSize,
      compressedSize: compressedSize,
      ratio: ratio,
      savingsPercent: originalSize === 0 ? 0 : (1 - ratio) * 100,
      spaceSaving: originalSize - compressedSize
    };
  }

  // 二元堆積（Huffman 建樹用，以 freq 排序、同頻以序號穩定排序）
  function MinHeap(compare) {
    this.items = [];
    this.compare = compare;
  }
  MinHeap.prototype.size = function () { return this.items.length; };
  MinHeap.prototype.push = function (item) {
    var items = this.items;
    items.push(item);
    var i = items.length - 1;
    while (i > 0) {
      var parent = (i - 1) >> 1;
      if (this.compare(items[i], items[parent]) < 0) {
        var tmp = items[i]; items[i] = items[parent]; items[parent] = tmp;
        i = parent;
      } else break;
    }
  };
  MinHeap.prototype.pop = function () {
    var items = this.items;
    if (items.length === 0) return undefined;
    var top = items[0];
    var last = items.pop();
    if (items.length > 0) {
      items[0] = last;
      var i = 0;
      for (;;) {
        var left = i * 2 + 1, right = left + 1, smallest = i;
        if (left < items.length && this.compare(items[left], items[smallest]) < 0) smallest = left;
        if (right < items.length && this.compare(items[right], items[smallest]) < 0) smallest = right;
        if (smallest === i) break;
        var tmp = items[i]; items[i] = items[smallest]; items[smallest] = tmp;
        i = smallest;
      }
    }
    return top;
  };

  // ------------------------------------------------------------------
  // Huffman 編碼：頻率統計 → 建樹 → 編碼表 → 位元打包 + 樹序列化
  // 序列化格式：magic "HUF1" | u32 原始長度 | u32 樹長度 | 樹 | u32 位元數 | payload
  // 樹格式（前序）：0x01 + symbol 表示葉節點，0x00 表示內部節點
  // ------------------------------------------------------------------
  function huffmanFrequencies(data) {
    var b = toBytes(data);
    var freq = new Array(256).fill(0);
    for (var i = 0; i < b.length; i++) freq[b[i]]++;
    return freq;
  }

  function huffmanBuildTree(freq) {
    var heap = new MinHeap(function (x, y) {
      if (x.freq !== y.freq) return x.freq - y.freq;
      return x.order - y.order;
    });
    var order = 0;
    var symbols = 0;
    for (var i = 0; i < 256; i++) {
      if (freq[i] > 0) {
        heap.push({ symbol: i, freq: freq[i], left: null, right: null, order: order++ });
        symbols++;
      }
    }
    if (symbols === 0) return null;
    if (symbols === 1) {
      var only = heap.pop();
      return { symbol: -1, freq: only.freq, left: only, right: null, order: order++ };
    }
    while (heap.size() > 1) {
      var left = heap.pop();
      var right = heap.pop();
      heap.push({
        symbol: -1,
        freq: left.freq + right.freq,
        left: left,
        right: right,
        order: order++
      });
    }
    return heap.pop();
  }

  function huffmanCodes(tree) {
    var codes = {};
    if (!tree) return codes;
    (function walk(node, prefix) {
      if (node.symbol >= 0) {
        codes[node.symbol] = prefix === '' ? '0' : prefix;
        return;
      }
      if (node.left) walk(node.left, prefix + '0');
      if (node.right) walk(node.right, prefix + '1');
    })(tree, '');
    return codes;
  }

  function huffmanSerializeTree(tree) {
    var out = [];
    (function walk(node) {
      if (!node) return;
      if (node.symbol >= 0) {
        out.push(1, node.symbol);
      } else {
        out.push(0);
        walk(node.left);
        walk(node.right);
      }
    })(tree);
    return new Uint8Array(out);
  }

  function huffmanDeserializeTree(bytes, offset) {
    var pos = offset || 0;
    function readNode() {
      if (pos >= bytes.length) throw new Error('Huffman 樹資料截斷');
      var tag = bytes[pos++];
      if (tag === 1) {
        if (pos >= bytes.length) throw new Error('Huffman 葉節點缺 symbol');
        return { symbol: bytes[pos++], freq: 0, left: null, right: null };
      }
      if (tag === 0) {
        var left = readNode();
        // 單一 symbol 的樹右子樹可能不存在（序列化時只寫左邊）
        var right = null;
        try { right = readNode(); } catch (e) { right = null; }
        return { symbol: -1, freq: 0, left: left, right: right };
      }
      throw new Error('Huffman 樹標記非法：' + tag);
    }
    var tree = readNode();
    return { tree: tree, nextOffset: pos };
  }

  function huffmanEncode(data) {
    var b = toBytes(data);
    var freq = huffmanFrequencies(b);
    var tree = huffmanBuildTree(freq);
    var codes = huffmanCodes(tree);
    var writer = new BitWriter();
    for (var i = 0; i < b.length; i++) writer.writeCodeString(codes[b[i]]);
    var bitLength = writer.bitLength;
    var payload = writer.finish();
    var treeBytes = tree ? huffmanSerializeTree(tree) : new Uint8Array(0);
    var header = new Uint8Array(4 + 4 + 4 + treeBytes.length + 4);
    header.set(utf8Encode('HUF1'), 0);
    writeU32BE(header, 4, b.length);
    writeU32BE(header, 8, treeBytes.length);
    header.set(treeBytes, 12);
    writeU32BE(header, 12 + treeBytes.length, bitLength);
    var packed = concatBytes(header, payload);
    return {
      data: packed,
      codes: codes,
      tree: tree,
      frequencies: freq,
      bitLength: bitLength,
      stats: compressionStats(b.length, packed.length)
    };
  }

  function huffmanDecode(packed) {
    var b = toBytes(packed);
    if (b.length < 16 || utf8Decode(b.slice(0, 4)) !== 'HUF1') {
      throw new Error('不是有效的 HUF1 資料');
    }
    var originalLength = readU32BE(b, 4);
    var treeLength = readU32BE(b, 8);
    if (b.length < 12 + treeLength + 4) throw new Error('HUF1 資料截斷');
    var bitLength = readU32BE(b, 12 + treeLength);
    var payload = b.slice(16 + treeLength);
    if (originalLength === 0) return new Uint8Array(0);
    var treeBytes = b.slice(12, 12 + treeLength);
    var parsed = huffmanDeserializeTree(treeBytes, 0);
    var tree = parsed.tree;
    var reader = new BitReader(payload, bitLength);
    var out = new Uint8Array(originalLength);
    for (var i = 0; i < originalLength; i++) {
      var node = tree;
      if (node.symbol >= 0) {
        out[i] = node.symbol;
        continue;
      }
      while (node.symbol < 0) {
        var bit = reader.readBit();
        node = bit === 0 ? node.left : node.right;
        if (!node) throw new Error('Huffman 解碼遇到不存在的路徑');
      }
      out[i] = node.symbol;
    }
    return out;
  }

  // Huffman 分析：熵、平均碼長、理論下限（示意統計）
  function huffmanAnalyze(data) {
    var b = toBytes(data);
    var freq = huffmanFrequencies(b);
    var tree = huffmanBuildTree(freq);
    var codes = huffmanCodes(tree);
    var entropy = 0, avgLen = 0, distinct = 0;
    for (var i = 0; i < 256; i++) {
      if (freq[i] === 0) continue;
      distinct++;
      var p = freq[i] / b.length;
      entropy -= p * Math.log2(p);
      avgLen += p * codes[i].length;
    }
    var encoded = huffmanEncode(b);
    return {
      size: b.length,
      distinctSymbols: distinct,
      entropyBitsPerSymbol: entropy,
      averageCodeLength: avgLen,
      codes: codes,
      compressedSize: encoded.data.length,
      stats: encoded.stats
    };
  }

  // ------------------------------------------------------------------
  // LZ77：滑動視窗 + 雜湊鏈搜尋最長匹配
  // 格式：magic "LZ77" | u32 原始長度 | token 串流
  // token：0x00 + 1 byte literal；0x01 + u16be offset + u8 (length-3)
  // ------------------------------------------------------------------
  function lz77Compress(data, options) {
    var b = toBytes(data);
    var windowSize = (options && options.windowSize) || 4096;
    var maxMatch = Math.min((options && options.maxMatch) || 258, 258);
    var minMatch = 3;
    var out = [];
    var header = new Uint8Array(8);
    header.set(utf8Encode('LZ77'), 0);
    writeU32BE(header, 4, b.length);
    for (var h = 0; h < 8; h++) out.push(header[h]);

    // 3-byte 雜湊 → 位置清單（由舊到新），搜尋時由新往舊試
    var table = new Map();
    function hash3(pos) {
      return ((b[pos] << 10) ^ (b[pos + 1] << 5) ^ b[pos + 2]) & 0x7fff;
    }
    function insertPos(pos) {
      if (pos + 2 >= b.length) return;
      var key = hash3(pos);
      var list = table.get(key);
      if (!list) { list = []; table.set(key, list); }
      list.push(pos);
      if (list.length > 64) list.shift(); // 限制候選數，控制搜尋成本
    }

    var literals = 0, matches = 0, matchedBytes = 0;
    var i = 0;
    while (i < b.length) {
      var bestLen = 0, bestOff = 0;
      if (i + minMatch <= b.length) {
        var candidates = table.get(hash3(i)) || [];
        var tried = 0;
        for (var ci = candidates.length - 1; ci >= 0 && tried < 32; ci--, tried++) {
          var cand = candidates[ci];
          var off = i - cand;
          if (off <= 0 || off > windowSize || off > 65535) continue;
          var len = 0;
          var maxLen = Math.min(maxMatch, b.length - i);
          while (len < maxLen && b[cand + len] === b[i + len]) len++;
          if (len > bestLen) {
            bestLen = len;
            bestOff = off;
            if (len >= maxLen) break;
          }
        }
      }
      if (bestLen >= minMatch) {
        out.push(1, (bestOff >> 8) & 0xff, bestOff & 0xff, bestLen - minMatch);
        matches++;
        matchedBytes += bestLen;
        for (var p = i; p < i + bestLen; p++) insertPos(p);
        i += bestLen;
      } else {
        out.push(0, b[i]);
        literals++;
        insertPos(i);
        i += 1;
      }
    }
    var packed = new Uint8Array(out);
    return {
      data: packed,
      stats: compressionStats(b.length, packed.length),
      tokens: { literals: literals, matches: matches, matchedBytes: matchedBytes }
    };
  }

  function lz77Decompress(packed) {
    var b = toBytes(packed);
    if (b.length < 8 || utf8Decode(b.slice(0, 4)) !== 'LZ77') {
      throw new Error('不是有效的 LZ77 資料');
    }
    var originalLength = readU32BE(b, 4);
    var out = [];
    var i = 8;
    while (i < b.length) {
      var tag = b[i++];
      if (tag === 0) {
        if (i >= b.length) throw new Error('LZ77 literal 截斷');
        out.push(b[i++]);
      } else if (tag === 1) {
        if (i + 2 >= b.length + 0 && i + 3 > b.length) throw new Error('LZ77 match 截斷');
        var offset = (b[i] << 8) | b[i + 1];
        var length = b[i + 2] + 3;
        i += 3;
        if (offset === 0 || offset > out.length) {
          throw new Error('LZ77 offset 非法：' + offset);
        }
        var start = out.length - offset;
        for (var j = 0; j < length; j++) out.push(out[start + j]);
      } else {
        throw new Error('LZ77 token 標記非法：' + tag);
      }
    }
    if (out.length !== originalLength) {
      throw new Error('LZ77 解壓長度不符：預期 ' + originalLength + '，實際 ' + out.length);
    }
    return new Uint8Array(out);
  }

  // ------------------------------------------------------------------
  // LZW：字典式壓縮，碼寬 9→12 bit 動態成長，字典滿時發 clear code 重置
  // 格式：magic "LZW1" | u32 原始長度 | 位元打包碼串流
  // 保留碼：256=clear、257=EOI，字典由 258 起
  // ------------------------------------------------------------------
  var LZW_CLEAR = 256, LZW_EOI = 257, LZW_FIRST = 258, LZW_MAX_CODE = 4095;

  function lzwCompress(data) {
    var b = toBytes(data);
    var writer = new BitWriter();
    var dict = new Map();
    var nextCode = LZW_FIRST;
    var width = 9;
    function resetDict() {
      dict = new Map();
      nextCode = LZW_FIRST;
      width = 9;
    }
    function emit(code) { writer.writeBits(code, width); }

    emit(LZW_CLEAR);
    if (b.length === 0) {
      emit(LZW_EOI);
    } else {
      var w = [b[0]];
      var wKey = String(b[0]);
      for (var i = 1; i < b.length; i++) {
        var k = b[i];
        var wkKey = wKey + ',' + k;
        if (dict.has(wkKey)) {
          w.push(k);
          wKey = wkKey;
        } else {
          emit(w.length === 1 ? w[0] : dict.get(wKey));
          if (nextCode <= LZW_MAX_CODE) {
            dict.set(wkKey, nextCode);
            nextCode++;
            if (nextCode - 1 === (1 << width) && width < 12) width++;
          } else {
            emit(LZW_CLEAR);
            resetDict();
          }
          w = [k];
          wKey = String(k);
        }
      }
      emit(w.length === 1 ? w[0] : dict.get(wKey));
      emit(LZW_EOI);
    }
    var payload = writer.finish();
    var header = new Uint8Array(8);
    header.set(utf8Encode('LZW1'), 0);
    writeU32BE(header, 4, b.length);
    var packed = concatBytes(header, payload);
    return {
      data: packed,
      stats: compressionStats(b.length, packed.length),
      dictionarySize: nextCode
    };
  }

  function lzwDecompress(packed) {
    var b = toBytes(packed);
    if (b.length < 8 || utf8Decode(b.slice(0, 4)) !== 'LZW1') {
      throw new Error('不是有效的 LZW1 資料');
    }
    var originalLength = readU32BE(b, 4);
    var reader = new BitReader(b.slice(8));
    var dict;
    var nextCode, width;
    function resetDict() {
      dict = new Array(LZW_FIRST);
      for (var i = 0; i < 256; i++) dict[i] = [i];
      nextCode = LZW_FIRST;
      width = 9;
    }
    resetDict();
    var out = [];
    var prev = null;
    // 以原始長度為停止條件，避免尾端 EOI 的碼寬邊界歧義
    while (out.length < originalLength && reader.remaining() >= width) {
      var code = reader.readBits(width);
      if (code === LZW_EOI) break;
      if (code === LZW_CLEAR) {
        resetDict();
        prev = null;
        continue;
      }
      var entry;
      if (dict[code]) {
        entry = dict[code];
      } else if (code === nextCode && prev) {
        entry = prev.concat(prev[0]); // KwKwK 情況
      } else {
        throw new Error('LZW 碼非法：' + code);
      }
      for (var j = 0; j < entry.length; j++) out.push(entry[j]);
      if (prev) {
        if (nextCode <= LZW_MAX_CODE) {
          dict[nextCode] = prev.concat(entry[0]);
          nextCode++;
          // 解碼端字典比編碼端落後一個條目，故提早一碼加寬
          if (nextCode === (1 << width) && width < 12) width++;
        }
      }
      prev = entry;
    }
    if (out.length !== originalLength) {
      throw new Error('LZW 解壓長度不符：預期 ' + originalLength + '，實際 ' + out.length);
    }
    return new Uint8Array(out);
  }

  // ------------------------------------------------------------------
  // RLE（PackBits 風格）：header 0..127 複製後續 n+1 個 literal；
  // header 129..255（即 -127..-1）重複下一個位元組 257-n 次
  // ------------------------------------------------------------------
  function rleCompress(data) {
    var b = toBytes(data);
    var out = [];
    var header = new Uint8Array(8);
    header.set(utf8Encode('RLE1'), 0);
    writeU32BE(header, 4, b.length);
    for (var h = 0; h < 8; h++) out.push(header[h]);
    var i = 0;
    while (i < b.length) {
      // 量測目前 run 長度
      var run = 1;
      while (i + run < b.length && b[i + run] === b[i] && run < 128) run++;
      if (run >= 3) {
        out.push(257 - run, b[i]);
        i += run;
      } else {
        // 收集 literal，直到出現長 run 或達 128 個
        var start = i;
        i += run;
        while (i < b.length && i - start < 128) {
          var r = 1;
          while (i + r < b.length && b[i + r] === b[i] && r < 3) r++;
          if (r >= 3) break;
          i += r;
          if (i - start > 128) { i = start + 128; break; }
        }
        var count = Math.min(i - start, 128);
        out.push(count - 1);
        for (var j = 0; j < count; j++) out.push(b[start + j]);
        i = start + count;
      }
    }
    var packed = new Uint8Array(out);
    return { data: packed, stats: compressionStats(b.length, packed.length) };
  }

  function rleDecompress(packed) {
    var b = toBytes(packed);
    if (b.length < 8 || utf8Decode(b.slice(0, 4)) !== 'RLE1') {
      throw new Error('不是有效的 RLE1 資料');
    }
    var originalLength = readU32BE(b, 4);
    var out = [];
    var i = 8;
    while (i < b.length) {
      var head = b[i++];
      if (head <= 127) {
        var count = head + 1;
        if (i + count > b.length) throw new Error('RLE literal 截斷');
        for (var j = 0; j < count; j++) out.push(b[i++]);
      } else if (head === 128) {
        // PackBits no-op，略過
      } else {
        if (i >= b.length) throw new Error('RLE run 截斷');
        var byte = b[i++];
        var reps = 257 - head;
        for (var k = 0; k < reps; k++) out.push(byte);
      }
    }
    if (out.length !== originalLength) {
      throw new Error('RLE 解壓長度不符：預期 ' + originalLength + '，實際 ' + out.length);
    }
    return new Uint8Array(out);
  }

  // 一次比較所有壓縮法（教學展示用）
  function compareCompression(data) {
    var b = toBytes(data);
    var methods = [
      ['huffman', huffmanEncode(b)],
      ['lz77', lz77Compress(b)],
      ['lzw', lzwCompress(b)],
      ['rle', rleCompress(b)]
    ];
    return methods.map(function (pair) {
      return {
        method: pair[0],
        compressedSize: pair[1].data.length,
        ratio: pair[1].stats.ratio,
        savingsPercent: pair[1].stats.savingsPercent
      };
    }).sort(function (x, y) { return x.compressedSize - y.compressedSize; });
  }

  // ------------------------------------------------------------------
  // 種子化 PRNG（示意／教學：皆非密碼學安全，勿用於金鑰產生）
  // mulberry32 / splitmix64 / xoshiro256** / PCG32-lite
  // ------------------------------------------------------------------
  // 把任意種子（數字/字串/位元組）雜湊成 uint32
  function seedToU32(seed) {
    if (seed === undefined || seed === null) {
      return (Math.random() * 4294967296) >>> 0;
    }
    if (typeof seed === 'number') return seed >>> 0;
    if (typeof seed === 'bigint') return Number(seed & 0xffffffffn);
    return fnv1a32(toBytes(seed));
  }
  function seedToU64(seed) {
    if (typeof seed === 'bigint') return seed & MASK64;
    if (typeof seed === 'number') return BigInt(seed >>> 0);
    if (seed === undefined || seed === null) {
      return (BigInt((Math.random() * 4294967296) >>> 0) << 32n) |
             BigInt((Math.random() * 4294967296) >>> 0);
    }
    return fnv1a64(toBytes(seed));
  }

  // mulberry32：32 位元狀態，週期 2^32，速度快、品質尚可（示意）
  function mulberry32(seed) {
    var state = seedToU32(seed);
    function nextUint32() {
      state = (state + 0x6d2b79f5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return (t ^ (t >>> 14)) >>> 0;
    }
    function rng() { return nextUint32() / 4294967296; }
    rng.nextUint32 = nextUint32;
    rng.nextFloat = rng;
    rng.getState = function () { return state; };
    rng.setState = function (s) { state = s >>> 0; };
    return rng;
  }

  // splitmix64：常用來由單一種子展開 xoshiro 等演算法的初始狀態
  function splitmix64(seed) {
    var state = seedToU64(seed) & MASK64;
    function nextUint64() {
      state = (state + 0x9e3779b97f4a7c15n) & MASK64;
      var z = state;
      z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
      z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
      return (z ^ (z >> 31n)) & MASK64;
    }
    function rng() { return Number(nextUint64() >> 11n) / 9007199254740992; }
    rng.nextUint64 = nextUint64;
    rng.nextUint32 = function () { return Number(nextUint64() >> 32n); };
    rng.nextFloat = rng;
    return rng;
  }

  function rotl64(x, k) {
    var bk = BigInt(k);
    return ((x << bk) | (x >> (64n - bk))) & MASK64;
  }

  // xoshiro256**：256 位元狀態（BigInt），週期 2^256-1
  function xoshiro256ss(seed) {
    var sm = splitmix64(seedToU64(seed));
    var s = [sm.nextUint64(), sm.nextUint64(), sm.nextUint64(), sm.nextUint64()];
    if (s.every(function (v) { return v === 0n; })) s[0] = 1n;
    function nextUint64() {
      var result = (rotl64((s[1] * 5n) & MASK64, 7) * 9n) & MASK64;
      var t = (s[1] << 17n) & MASK64;
      s[2] ^= s[0];
      s[3] ^= s[1];
      s[1] ^= s[2];
      s[0] ^= s[3];
      s[2] ^= t;
      s[3] = rotl64(s[3], 45);
      return result;
    }
    function rng() { return Number(nextUint64() >> 11n) / 9007199254740992; }
    rng.nextUint64 = nextUint64;
    rng.nextUint32 = function () { return Number(nextUint64() >> 32n); };
    rng.nextFloat = rng;
    rng.getState = function () { return s.slice(); };
    return rng;
  }

  // PCG32-lite：64 位元 LCG 狀態 + XSL RR 輸出置換（示意簡化版）
  function pcg32(seed, sequence) {
    var state = 0n;
    var inc = ((seedToU64(sequence === undefined ? 54 : sequence) << 1n) | 1n) & MASK64;
    function nextUint32() {
      var old = state;
      state = (old * 6364136223846793005n + inc) & MASK64;
      var xorshifted = Number(((old >> 18n) ^ old) >> 27n) & 0xffffffff;
      var rot = Number(old >> 59n);
      return ((xorshifted >>> rot) | (xorshifted << ((-rot) & 31))) >>> 0;
    }
    // 標準 PCG 初始化：先空轉一次、加種子、再空轉一次
    nextUint32();
    state = (state + seedToU64(seed)) & MASK64;
    nextUint32();
    function rng() { return nextUint32() / 4294967296; }
    rng.nextUint32 = nextUint32;
    rng.nextFloat = rng;
    rng.getState = function () { return state; };
    return rng;
  }

  // 統一 RNG 包裝：分布、洗牌、抽樣等便利方法
  function createRng(kind, seed) {
    var base;
    switch (String(kind || 'mulberry32').toLowerCase()) {
      case 'mulberry32': base = mulberry32(seed); break;
      case 'xoshiro256**':
      case 'xoshiro256ss':
      case 'xoshiro': base = xoshiro256ss(seed); break;
      case 'pcg32':
      case 'pcg': base = pcg32(seed); break;
      case 'splitmix64': base = splitmix64(seed); break;
      default: throw new Error('不支援的 PRNG：' + kind);
    }
    var spareNormal = null;
    var rng = {
      kind: String(kind || 'mulberry32'),
      nextFloat: function () { return base(); },
      nextUint32: function () {
        return base.nextUint32 ? base.nextUint32() : Math.floor(base() * 4294967296);
      },
      // [min, max) 浮點
      float: function (min, max) {
        if (min === undefined) return base();
        if (max === undefined) { max = min; min = 0; }
        return min + base() * (max - min);
      },
      // [min, max] 整數（含兩端），以拒絕取樣避免模數偏差
      int: function (min, max) {
        if (max === undefined) { max = min - 1; min = 0; }
        if (max < min) throw new Error('int 範圍非法');
        var range = max - min + 1;
        if (range <= 0x100000000) {
          var limit = Math.floor(0x100000000 / range) * range;
          var x;
          do { x = rng.nextUint32(); } while (x >= limit);
          return min + (x % range);
        }
        return min + Math.floor(base() * range);
      },
      bool: function (p) { return base() < (p === undefined ? 0.5 : p); },
      bytes: function (n) {
        var out = new Uint8Array(n);
        for (var i = 0; i < n; i += 4) {
          var v = rng.nextUint32();
          for (var j = 0; j < 4 && i + j < n; j++) out[i + j] = (v >> (j * 8)) & 0xff;
        }
        return out;
      },
      pick: function (arr) {
        if (!arr.length) throw new Error('pick 空陣列');
        return arr[rng.int(0, arr.length - 1)];
      },
      // Fisher–Yates 洗牌（預設複製，不動原陣列）
      shuffle: function (arr, inPlace) {
        var a = inPlace ? arr : arr.slice();
        for (var i = a.length - 1; i > 0; i--) {
          var j = rng.int(0, i);
          var tmp = a[i]; a[i] = a[j]; a[j] = tmp;
        }
        return a;
      },
      // 不放回抽樣 k 個
      sample: function (arr, k) {
        if (k > arr.length) throw new Error('sample 數量超過陣列長度');
        return rng.shuffle(arr).slice(0, k);
      },
      // 加權選擇：weights 與 items 等長
      weighted: function (items, weights) {
        if (items.length !== weights.length || items.length === 0) {
          throw new Error('weighted 參數長度不符');
        }
        var total = 0;
        for (var i = 0; i < weights.length; i++) {
          if (weights[i] < 0) throw new Error('權重不可為負');
          total += weights[i];
        }
        if (total <= 0) throw new Error('權重總和必須為正');
        var r = base() * total;
        for (var j = 0; j < items.length; j++) {
          r -= weights[j];
          if (r < 0) return items[j];
        }
        return items[items.length - 1];
      },
      // 常態分布（Box–Muller，保留 spare 值）
      normal: function (mean, stddev) {
        var mu = mean || 0;
        var sigma = stddev === undefined ? 1 : stddev;
        if (spareNormal !== null) {
          var v = spareNormal;
          spareNormal = null;
          return mu + sigma * v;
        }
        var u, v2, s;
        do {
          u = base() * 2 - 1;
          v2 = base() * 2 - 1;
          s = u * u + v2 * v2;
        } while (s >= 1 || s === 0);
        var mul = Math.sqrt(-2 * Math.log(s) / s);
        spareNormal = v2 * mul;
        return mu + sigma * (u * mul);
      },
      exponential: function (lambda) {
        var lam = lambda === undefined ? 1 : lambda;
        if (lam <= 0) throw new Error('exponential lambda 必須為正');
        return -Math.log(1 - base()) / lam;
      },
      // Poisson：小 lambda 用 Knuth 法，大 lambda 用常態近似（示意）
      poisson: function (lambda) {
        if (lambda < 0) throw new Error('poisson lambda 不可為負');
        if (lambda === 0) return 0;
        if (lambda > 60) {
          return Math.max(0, Math.round(rng.normal(lambda, Math.sqrt(lambda))));
        }
        var L = Math.exp(-lambda);
        var k = 0, p = 1;
        do {
          k++;
          p *= base();
        } while (p > L);
        return k - 1;
      },
      binomial: function (n, p) {
        var count = 0;
        for (var i = 0; i < n; i++) if (base() < p) count++;
        return count;
      },
      geometric: function (p) {
        if (p <= 0 || p > 1) throw new Error('geometric p 必須介於 (0,1]');
        return Math.floor(Math.log(1 - base()) / Math.log(1 - p)) + 1;
      },
      // 三角分布
      triangular: function (min, max, mode) {
        var u = base();
        var c = (mode - min) / (max - min);
        if (u < c) return min + Math.sqrt(u * (max - min) * (mode - min));
        return max - Math.sqrt((1 - u) * (max - min) * (max - mode));
      }
    };
    return rng;
  }

  // 隨機位元組（示意：seed 給定時可重現；未給定時用 Math.random，非密碼學安全）
  function randomBytes(n, seed) {
    if (seed !== undefined) return createRng('xoshiro256ss', seed).bytes(n);
    var out = new Uint8Array(n);
    for (var i = 0; i < n; i++) out[i] = Math.floor(Math.random() * 256);
    return out;
  }

  function randomHex(byteCount, seed) { return hexEncode(randomBytes(byteCount, seed)); }

  // ------------------------------------------------------------------
  // UUID v4（可種子化以便重現；示意，非密碼學安全隨機）
  // ------------------------------------------------------------------
  function uuidV4(seedOrRng) {
    var bytes;
    if (seedOrRng && typeof seedOrRng === 'object' && typeof seedOrRng.bytes === 'function') {
      bytes = seedOrRng.bytes(16);
    } else if (typeof seedOrRng === 'function') {
      bytes = new Uint8Array(16);
      for (var i = 0; i < 16; i++) bytes[i] = Math.floor(seedOrRng() * 256);
    } else {
      bytes = randomBytes(16, seedOrRng);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10xx
    return uuidFormat(bytes);
  }

  function uuidFormat(bytes) {
    var b = toBytes(bytes);
    if (b.length !== 16) throw new Error('UUID 必須為 16 位元組');
    var hex = hexEncode(b);
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) +
           '-' + hex.slice(16, 20) + '-' + hex.slice(20);
  }

  function uuidParse(str) {
    if (typeof str !== 'string') throw new TypeError('uuidParse 需要字串');
    var s = str.trim().toLowerCase();
    if (s[0] === '{' && s[s.length - 1] === '}') s = s.slice(1, -1);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s)) {
      throw new Error('UUID 格式非法：' + str);
    }
    return hexDecode(s.replace(/-/g, ''));
  }

  function uuidValidate(str) {
    try {
      var b = uuidParse(str);
      return {
        valid: true,
        version: (b[6] >> 4) & 0x0f,
        variant: (b[8] & 0x80) === 0 ? 'NCS'
          : (b[8] & 0xc0) === 0x80 ? 'RFC4122'
          : (b[8] & 0xe0) === 0xc0 ? 'Microsoft' : 'reserved',
        isNil: b.every(function (x) { return x === 0; })
      };
    } catch (e) {
      return { valid: false, error: e.message };
    }
  }

  var UUID_NIL = '00000000-0000-0000-0000-000000000000';

  // ------------------------------------------------------------------
  // 密碼強度估計（示意模型：字元池熵 − 常見弱點扣分）
  // ------------------------------------------------------------------
  var COMMON_PASSWORDS = [
    'password', '123456', '12345678', '123456789', 'qwerty', 'abc123',
    '111111', '123123', 'admin', 'letmein', 'welcome', 'monkey',
    'dragon', 'football', 'iloveyou', 'sunshine', 'princess', 'login',
    'passw0rd', 'shadow', 'master', 'superman', 'michael', 'ninja',
    'mustang', 'charlie', 'jordan', 'taylor', 'computer', 'michelle',
    'jessica', 'pepper', '1111', 'zxcvbn', '1234', '0000', 'love',
    'kavalan', 'taiwan', 'taipei', 'whisky', 'hello', 'secret',
    'default', 'root', 'guest', 'test', 'demo', 'user', 'abcd',
    'qazwsx', '1q2w3e', 'qwe123', 'a123456', 'aa123456', 'p@ssw0rd'
  ];
  var KEYBOARD_ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'];

  function leetNormalize(s) {
    return s.toLowerCase()
      .replace(/0/g, 'o').replace(/1/g, 'l').replace(/3/g, 'e')
      .replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't')
      .replace(/@/g, 'a').replace(/\$/g, 's').replace(/!/g, 'i');
  }

  function passwordStrength(password) {
    var pw = String(password === undefined || password === null ? '' : password);
    var suggestions = [];
    var warnings = [];
    if (pw.length === 0) {
      return {
        score: 0, label: '空密碼', entropyBits: 0, poolSize: 0,
        crackTimeSeconds: 0, crackTimeDisplay: '立即',
        warnings: ['密碼為空'], suggestions: ['請設定密碼']
      };
    }
    var classes = {
      lower: /[a-z]/.test(pw),
      upper: /[A-Z]/.test(pw),
      digit: /[0-9]/.test(pw),
      symbol: /[^A-Za-z0-9\s]/.test(pw),
      space: /\s/.test(pw),
      other: /[^\x00-\x7f]/.test(pw)
    };
    var pool = 0;
    if (classes.lower) pool += 26;
    if (classes.upper) pool += 26;
    if (classes.digit) pool += 10;
    if (classes.symbol) pool += 33;
    if (classes.space) pool += 1;
    if (classes.other) pool += 100; // 非 ASCII 字元池粗估（示意）
    var classCount = Object.keys(classes).filter(function (k) { return classes[k]; }).length;

    var entropy = pw.length * Math.log2(Math.max(pool, 2));
    var penalty = 0;

    // 常見密碼 / 字典字（leet 正規化後比對）
    var normalized = leetNormalize(pw);
    for (var i = 0; i < COMMON_PASSWORDS.length; i++) {
      var word = COMMON_PASSWORDS[i];
      if (normalized === word) {
        penalty += entropy * 0.9;
        warnings.push('這是常見密碼，幾乎立即被破解');
        break;
      }
      if (word.length >= 4 && normalized.indexOf(word) >= 0) {
        penalty += 12;
        warnings.push('含有常見字典字「' + word + '」');
        break;
      }
    }

    // 連續重複字元（aaa、111）
    var repeatRuns = pw.match(/(.)\1{2,}/g);
    if (repeatRuns) {
      penalty += repeatRuns.length * 6;
      warnings.push('含有連續重複字元');
    }
    // 全同字元
    if (/^(.)\1+$/.test(pw)) {
      penalty += entropy * 0.8;
      warnings.push('全部由同一個字元組成');
    }
    // 重複圖樣（abcabc、1212）
    for (var patLen = 1; patLen <= pw.length / 2; patLen++) {
      if (pw.length % patLen === 0) {
        var pat = pw.slice(0, patLen);
        if (pat.repeat(pw.length / patLen) === pw) {
          penalty += entropy * 0.5;
          warnings.push('由重複圖樣「' + pat + '」組成');
          break;
        }
      }
    }
    // 遞增/遞減序列（abcd、4321）
    var seqLen = 1, maxSeq = 1;
    for (var s = 1; s < pw.length; s++) {
      var diff = pw.charCodeAt(s) - pw.charCodeAt(s - 1);
      if (diff === 1 || diff === -1) { seqLen++; maxSeq = Math.max(maxSeq, seqLen); }
      else seqLen = 1;
    }
    if (maxSeq >= 4) {
      penalty += (maxSeq - 3) * 5;
      warnings.push('含有連續序列（如 abcd / 1234）');
    }
    // 鍵盤走位（qwerty、asdf）
    var lower = pw.toLowerCase();
    for (var r = 0; r < KEYBOARD_ROWS.length; r++) {
      var row = KEYBOARD_ROWS[r];
      for (var start = 0; start + 4 <= row.length; start++) {
        if (lower.indexOf(row.slice(start, start + 4)) >= 0) {
          penalty += 10;
          warnings.push('含有鍵盤連續走位');
          r = KEYBOARD_ROWS.length;
          break;
        }
      }
    }
    // 年份 / 日期樣式
    if (/(19|20)\d{2}/.test(pw)) {
      penalty += 6;
      warnings.push('含有年份，容易被猜到');
    }
    if (pw.length < 8) {
      warnings.push('長度少於 8 個字元');
      suggestions.push('使用至少 12 個字元的密碼片語');
    }
    if (classCount < 3) suggestions.push('混合大小寫、數字與符號');
    if (pw.length < 12) suggestions.push('加長密碼比加複雜符號更有效');
    if (suggestions.length === 0) suggestions.push('強度良好，請勿在其他網站重複使用');

    var effective = Math.max(0, entropy - penalty);
    var score;
    if (effective < 28) score = 0;
    else if (effective < 40) score = 1;
    else if (effective < 60) score = 2;
    else if (effective < 80) score = 3;
    else score = 4;
    var labels = ['非常弱', '弱', '中等', '強', '非常強'];
    // 假設離線攻擊 1e10 次/秒（示意估計）
    var crackSeconds = Math.pow(2, effective - 1) / 1e10;
    return {
      score: score,
      label: labels[score],
      entropyBits: Math.round(effective * 10) / 10,
      rawEntropyBits: Math.round(entropy * 10) / 10,
      poolSize: pool,
      length: pw.length,
      classes: classes,
      crackTimeSeconds: crackSeconds,
      crackTimeDisplay: formatDuration(crackSeconds),
      warnings: warnings,
      suggestions: suggestions
    };
  }

  function formatDuration(seconds) {
    if (!isFinite(seconds)) return '近乎永遠';
    if (seconds < 1) return '不到 1 秒';
    var units = [
      ['年', 365.25 * 24 * 3600], ['天', 24 * 3600], ['小時', 3600],
      ['分鐘', 60], ['秒', 1]
    ];
    for (var i = 0; i < units.length; i++) {
      if (seconds >= units[i][1]) {
        var v = seconds / units[i][1];
        if (v >= 1e6) return '超過百萬年（示意估計）';
        return (v >= 100 ? Math.round(v) : Math.round(v * 10) / 10) + ' ' + units[i][0];
      }
    }
    return '不到 1 秒';
  }

  // 產生隨機密碼（可種子化重現；示意，非密碼學安全）
  function generatePassword(length, options) {
    var opts = options || {};
    var len = length || 16;
    var rng = createRng('xoshiro256ss', opts.seed);
    var sets = [];
    if (opts.lower !== false) sets.push('abcdefghijkmnopqrstuvwxyz');
    if (opts.upper !== false) sets.push('ABCDEFGHJKLMNPQRSTUVWXYZ');
    if (opts.digits !== false) sets.push('23456789');
    if (opts.symbols) sets.push('!@#$%^&*()-_=+[]{}<>?');
    if (sets.length === 0) throw new Error('至少啟用一種字元集');
    var all = sets.join('');
    var chars = [];
    // 先保證每種字元集至少出現一次
    for (var i = 0; i < sets.length && chars.length < len; i++) {
      chars.push(sets[i][rng.int(0, sets[i].length - 1)]);
    }
    while (chars.length < len) chars.push(all[rng.int(0, all.length - 1)]);
    return rng.shuffle(chars).join('');
  }

  // ------------------------------------------------------------------
  // Merkle Tree：葉節點 H(0x00||data)、內部節點 H(0x01||L||R) 領域分離；
  // 奇數個節點時複製最後一個（Bitcoin 風格，示意）
  // ------------------------------------------------------------------
  function merkleLeafHash(data, hashName) {
    return digest(hashName || 'sha256', concatBytes(new Uint8Array([0]), toBytes(data)));
  }
  function merkleNodeHash(left, right, hashName) {
    return digest(hashName || 'sha256',
      concatBytes(new Uint8Array([1]), toBytes(left), toBytes(right)));
  }

  function merkleBuild(leaves, options) {
    var opts = options || {};
    var hashName = opts.hash || 'sha256';
    var prehashed = !!opts.prehashed;
    var items = leaves || [];
    var level = items.map(function (item) {
      return prehashed ? toBytes(item) : merkleLeafHash(item, hashName);
    });
    var levels = [level];
    if (level.length === 0) {
      return {
        root: hexEncode(digest(hashName, new Uint8Array(0))),
        rootBytes: digest(hashName, new Uint8Array(0)),
        levels: levels, leafCount: 0, hash: hashName, height: 0
      };
    }
    while (level.length > 1) {
      var next = [];
      for (var i = 0; i < level.length; i += 2) {
        var left = level[i];
        var right = (i + 1 < level.length) ? level[i + 1] : level[i];
        next.push(merkleNodeHash(left, right, hashName));
      }
      levels.push(next);
      level = next;
    }
    return {
      root: hexEncode(level[0]),
      rootBytes: level[0],
      levels: levels,
      leafCount: items.length,
      hash: hashName,
      height: levels.length - 1
    };
  }

  function merkleRoot(leaves, options) { return merkleBuild(leaves, options).root; }

  // 產生包含證明：由葉到根的兄弟節點清單
  function merkleProof(leaves, index, options) {
    var opts = options || {};
    var tree = merkleBuild(leaves, opts);
    if (index < 0 || index >= tree.leafCount) throw new Error('Merkle 索引超出範圍');
    var proof = [];
    var idx = index;
    for (var lvl = 0; lvl < tree.levels.length - 1; lvl++) {
      var nodes = tree.levels[lvl];
      var isRight = idx % 2 === 1;
      var siblingIdx = isRight ? idx - 1 : idx + 1;
      var sibling = siblingIdx < nodes.length ? nodes[siblingIdx] : nodes[idx];
      proof.push({
        position: isRight ? 'left' : 'right',
        hash: hexEncode(sibling)
      });
      idx = Math.floor(idx / 2);
    }
    return {
      index: index,
      leafHash: hexEncode(tree.levels[0][index]),
      proof: proof,
      root: tree.root,
      hash: tree.hash
    };
  }

  function merkleVerify(leafData, proofObj, rootHex, options) {
    var opts = options || {};
    var hashName = opts.hash || (proofObj && proofObj.hash) || 'sha256';
    var steps = Array.isArray(proofObj) ? proofObj : proofObj.proof;
    var current = opts.prehashed ? toBytes(leafData) : merkleLeafHash(leafData, hashName);
    for (var i = 0; i < steps.length; i++) {
      var sibling = hexDecode(steps[i].hash);
      current = steps[i].position === 'left'
        ? merkleNodeHash(sibling, current, hashName)
        : merkleNodeHash(current, sibling, hashName);
    }
    var expectedRoot = rootHex || proofObj.root;
    return hexEncode(current) === String(expectedRoot).toLowerCase();
  }

  // ------------------------------------------------------------------
  // Bloom Filter：double hashing（h1 + i*h2），可序列化
  // 示意：有偽陽性、無偽陰性；不支援刪除（counting 版見下方）
  // ------------------------------------------------------------------
  function bloomOptimalParams(expectedItems, falsePositiveRate) {
    var n = Math.max(1, expectedItems);
    var p = clamp(falsePositiveRate || 0.01, 1e-9, 0.5);
    var m = Math.ceil(-n * Math.log(p) / (Math.LN2 * Math.LN2));
    var k = Math.max(1, Math.round((m / n) * Math.LN2));
    return { bitSize: m, hashCount: k };
  }

  function BloomFilter(options) {
    var opts = options || {};
    if (opts.bitSize) {
      this.bitSize = opts.bitSize;
      this.hashCount = opts.hashCount || 7;
    } else {
      var params = bloomOptimalParams(opts.expectedItems || 1000, opts.falsePositiveRate);
      this.bitSize = params.bitSize;
      this.hashCount = params.hashCount;
    }
    this.bits = new Uint8Array(Math.ceil(this.bitSize / 8));
    this.count = 0;
    if (opts.bits) {
      var raw = typeof opts.bits === 'string' ? base64Decode(opts.bits) : toBytes(opts.bits);
      this.bits.set(raw.slice(0, this.bits.length));
      this.count = opts.count || 0;
    }
  }
  BloomFilter.prototype._positions = function (item) {
    var d = sha256(toBytes(item));
    var h1 = readU32BE(d, 0);
    var h2 = readU32BE(d, 4) | 1; // 奇數步長，減少週期重疊
    var positions = [];
    for (var i = 0; i < this.hashCount; i++) {
      positions.push(((h1 + i * h2) >>> 0) % this.bitSize);
    }
    return positions;
  };
  BloomFilter.prototype.add = function (item) {
    var positions = this._positions(item);
    for (var i = 0; i < positions.length; i++) {
      this.bits[(positions[i] / 8) | 0] |= (1 << (positions[i] % 8));
    }
    this.count++;
    return this;
  };
  BloomFilter.prototype.has = function (item) {
    var positions = this._positions(item);
    for (var i = 0; i < positions.length; i++) {
      if ((this.bits[(positions[i] / 8) | 0] & (1 << (positions[i] % 8))) === 0) return false;
    }
    return true;
  };
  BloomFilter.prototype.addAll = function (items) {
    for (var i = 0; i < items.length; i++) this.add(items[i]);
    return this;
  };
  BloomFilter.prototype.setBitCount = function () {
    var n = 0;
    for (var i = 0; i < this.bits.length; i++) {
      var b = this.bits[i];
      while (b) { n += b & 1; b >>= 1; }
    }
    return n;
  };
  BloomFilter.prototype.fillRatio = function () {
    return this.setBitCount() / this.bitSize;
  };
  // 估計已插入元素數：-(m/k) * ln(1 - X/m)
  BloomFilter.prototype.estimatedCount = function () {
    var x = this.setBitCount();
    if (x >= this.bitSize) return Infinity;
    return Math.round(-(this.bitSize / this.hashCount) * Math.log(1 - x / this.bitSize));
  };
  BloomFilter.prototype.estimatedFalsePositiveRate = function () {
    return Math.pow(this.fillRatio(), this.hashCount);
  };
  BloomFilter.prototype.clear = function () {
    this.bits.fill(0);
    this.count = 0;
    return this;
  };
  BloomFilter.prototype.serialize = function () {
    return {
      bitSize: this.bitSize,
      hashCount: this.hashCount,
      count: this.count,
      bits: base64Encode(this.bits)
    };
  };
  BloomFilter.deserialize = function (obj) {
    return new BloomFilter(obj);
  };
  BloomFilter.prototype.union = function (other) {
    if (other.bitSize !== this.bitSize || other.hashCount !== this.hashCount) {
      throw new Error('Bloom filter 參數不一致，無法聯集');
    }
    var result = new BloomFilter({ bitSize: this.bitSize, hashCount: this.hashCount });
    for (var i = 0; i < this.bits.length; i++) result.bits[i] = this.bits[i] | other.bits[i];
    result.count = result.estimatedCount();
    return result;
  };

  // Counting Bloom Filter：計數器支援刪除（示意）
  function CountingBloomFilter(options) {
    var opts = options || {};
    var params = opts.bitSize
      ? { bitSize: opts.bitSize, hashCount: opts.hashCount || 7 }
      : bloomOptimalParams(opts.expectedItems || 1000, opts.falsePositiveRate);
    this.bitSize = params.bitSize;
    this.hashCount = params.hashCount;
    this.counters = new Uint8Array(this.bitSize);
    this.count = 0;
  }
  CountingBloomFilter.prototype._positions = BloomFilter.prototype._positions;
  CountingBloomFilter.prototype.add = function (item) {
    var positions = this._positions(item);
    for (var i = 0; i < positions.length; i++) {
      if (this.counters[positions[i]] < 255) this.counters[positions[i]]++;
    }
    this.count++;
    return this;
  };
  CountingBloomFilter.prototype.remove = function (item) {
    if (!this.has(item)) return false;
    var positions = this._positions(item);
    for (var i = 0; i < positions.length; i++) {
      if (this.counters[positions[i]] > 0) this.counters[positions[i]]--;
    }
    this.count--;
    return true;
  };
  CountingBloomFilter.prototype.has = function (item) {
    var positions = this._positions(item);
    for (var i = 0; i < positions.length; i++) {
      if (this.counters[positions[i]] === 0) return false;
    }
    return true;
  };

  // ------------------------------------------------------------------
  // 一致性雜湊環（Consistent Hashing）：虛擬節點降低分布不均（示意）
  // ------------------------------------------------------------------
  function ringHash(key) {
    return readU32BE(sha256(toBytes(key)), 0);
  }

  function ConsistentHashRing(options) {
    var opts = options || {};
    this.virtualNodes = opts.virtualNodes || 128;
    this.ring = []; // [{hash, node}] 依 hash 排序
    this.nodes = new Map(); // node -> weight
  }
  ConsistentHashRing.prototype.addNode = function (node, weight) {
    var w = weight || 1;
    if (this.nodes.has(node)) this.removeNode(node);
    this.nodes.set(node, w);
    var vnodes = Math.max(1, Math.round(this.virtualNodes * w));
    for (var i = 0; i < vnodes; i++) {
      this.ring.push({ hash: ringHash(String(node) + '#' + i), node: node });
    }
    this.ring.sort(function (a, b) { return a.hash - b.hash; });
    return this;
  };
  ConsistentHashRing.prototype.removeNode = function (node) {
    this.nodes.delete(node);
    this.ring = this.ring.filter(function (entry) { return entry.node !== node; });
    return this;
  };
  ConsistentHashRing.prototype._indexFor = function (key) {
    var h = ringHash(key);
    var lo = 0, hi = this.ring.length - 1, ans = 0;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (this.ring[mid].hash >= h) {
        ans = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
        if (lo >= this.ring.length) ans = 0;
      }
    }
    return ans;
  };
  ConsistentHashRing.prototype.getNode = function (key) {
    if (this.ring.length === 0) return null;
    return this.ring[this._indexFor(key)].node;
  };
  // 順時針取 count 個不重複節點（副本放置用）
  ConsistentHashRing.prototype.getNodes = function (key, count) {
    if (this.ring.length === 0) return [];
    var result = [];
    var seen = new Set();
    var idx = this._indexFor(key);
    for (var i = 0; i < this.ring.length && result.length < count; i++) {
      var node = this.ring[(idx + i) % this.ring.length].node;
      if (!seen.has(node)) {
        seen.add(node);
        result.push(node);
      }
    }
    return result;
  };
  ConsistentHashRing.prototype.nodeList = function () {
    return Array.from(this.nodes.keys());
  };
  // 分布統計：給定 key 集合，各節點承載比例（示意）
  ConsistentHashRing.prototype.distribution = function (keys) {
    var counts = {};
    this.nodes.forEach(function (_, node) { counts[node] = 0; });
    for (var i = 0; i < keys.length; i++) {
      var node = this.getNode(keys[i]);
      if (node !== null) counts[node]++;
    }
    var total = keys.length || 1;
    var result = {};
    Object.keys(counts).forEach(function (node) {
      result[node] = { count: counts[node], percent: counts[node] / total * 100 };
    });
    return result;
  };
  // 與另一個環比較：有多少 key 換了節點（rebalance 影響估計）
  ConsistentHashRing.prototype.diffKeys = function (other, keys) {
    var moved = [];
    for (var i = 0; i < keys.length; i++) {
      if (this.getNode(keys[i]) !== other.getNode(keys[i])) moved.push(keys[i]);
    }
    return {
      moved: moved,
      movedCount: moved.length,
      movedPercent: keys.length ? moved.length / keys.length * 100 : 0
    };
  };

  // ------------------------------------------------------------------
  // 自我測試：已知向量（供 UI / REPL 快速驗證，示意）
  // ------------------------------------------------------------------
  function selfTest() {
    var checks = [];
    function check(name, actual, expected) {
      checks.push({ name: name, pass: actual === expected, actual: actual, expected: expected });
    }
    check('md5("abc")', md5Hex('abc'), '900150983cd24fb0d6963f7d28e17f72');
    check('sha1("abc")', sha1Hex('abc'), 'a9993e364706816aba3e25717850c26c9cd0d89d');
    check('sha256("abc")', sha256Hex('abc'),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    check('sha512("abc")', sha512Hex('abc'),
      'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a' +
      '2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f');
    check('crc32("123456789")', crc32Hex('123456789'), 'cbf43926');
    check('adler32("Wikipedia")', adler32('Wikipedia').toString(16), '11e60398');
    check('base64("foobar")', base64EncodeText('foobar'), 'Zm9vYmFy');
    check('base32("foobar")', base32Encode('foobar'), 'MZXW6YTBOI======');
    check('base58("hello world")', base58Encode('hello world'), 'StV1DL6CwTryKyV');
    check('hmac-sha256 RFC4231#1',
      hmacHex('sha256', new Uint8Array(20).fill(0x0b), 'Hi There'),
      'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7');
    var aesKey = hexDecode('000102030405060708090a0b0c0d0e0f');
    var aesPlain = hexDecode('00112233445566778899aabbccddeeff');
    check('AES-128 FIPS-197', hexEncode(aesEncryptBlock(aesKey, aesPlain)),
      '69c4e0d86a7b0430d8cdb78070b4c55a');
    check('RC4("Key","Plaintext")', hexEncode(rc4('Key', 'Plaintext')), 'bbf316e8d940af0ad3');
    var sample = 'WhiskyBoss 威士忌 WhiskyBoss 威士忌 WhiskyBoss!';
    check('huffman roundtrip', utf8Decode(huffmanDecode(huffmanEncode(sample).data)), sample);
    check('lz77 roundtrip', utf8Decode(lz77Decompress(lz77Compress(sample).data)), sample);
    check('lzw roundtrip', utf8Decode(lzwDecompress(lzwCompress(sample).data)), sample);
    check('rle roundtrip', utf8Decode(rleDecompress(rleCompress(sample).data)), sample);
    var passed = checks.filter(function (c) { return c.pass; }).length;
    return { passed: passed, total: checks.length, checks: checks, allPass: passed === checks.length };
  }

  // ------------------------------------------------------------------
  // 對外 API
  // ------------------------------------------------------------------
  KOS.lang2 = KOS.lang2 || {};
  KOS.lang2.crypto = {
    version: '1.0.0',
    disclaimer: '示意／教學用途，未經稽核，勿用於生產環境安全需求。',

    // 位元組與 UTF-8
    toBytes: toBytes,
    concatBytes: concatBytes,
    bytesEqual: bytesEqual,
    xorBytes: xorBytes,
    xorWithKey: xorWithKey,
    utf8Encode: utf8Encode,
    utf8Decode: utf8Decode,
    utf8ByteLength: utf8ByteLength,

    // 編碼
    hexEncode: hexEncode,
    hexDecode: hexDecode,
    isHex: isHex,
    base64Encode: base64Encode,
    base64Decode: base64Decode,
    base64UrlEncode: base64UrlEncode,
    base64UrlDecode: base64UrlDecode,
    base64EncodeText: base64EncodeText,
    base64DecodeText: base64DecodeText,
    base32Encode: base32Encode,
    base32Decode: base32Decode,
    base58Encode: base58Encode,
    base58Decode: base58Decode,
    base58CheckEncode: base58CheckEncode,
    base58CheckDecode: base58CheckDecode,

    // 雜湊
    md5: md5,
    sha1: sha1,
    sha224: sha224,
    sha256: sha256,
    sha384: sha384,
    sha512: sha512,
    md5Hex: md5Hex,
    sha1Hex: sha1Hex,
    sha256Hex: sha256Hex,
    sha512Hex: sha512Hex,
    digest: digest,
    digestHex: digestHex,
    hashInfo: hashInfo,
    hmac: hmac,
    hmacHex: hmacHex,
    hmacVerify: hmacVerify,
    pbkdf2: pbkdf2,
    pbkdf2Hex: pbkdf2Hex,
    hkdf: hkdf,

    // 校驗碼 / 非密碼學雜湊
    crc32: crc32,
    crc32c: crc32c,
    crc32Hex: crc32Hex,
    adler32: adler32,
    fnv1a32: fnv1a32,
    fnv132: fnv132,
    fnv1a64: fnv1a64,
    murmur3: murmur3,
    avalancheScore: avalancheScore,

    // 對稱加密（示意）
    aes: {
      expandKey: aesExpandKey,
      encryptBlock: aesEncryptBlock,
      decryptBlock: aesDecryptBlock,
      ecbEncrypt: aesEcbEncrypt,
      ecbDecrypt: aesEcbDecrypt,
      cbcEncrypt: aesCbcEncrypt,
      cbcDecrypt: aesCbcDecrypt,
      ctrCrypt: aesCtrCrypt,
      sbox: AES_SBOX,
      invSbox: AES_INV_SBOX
    },
    pkcs7Pad: pkcs7Pad,
    pkcs7Unpad: pkcs7Unpad,
    rc4: rc4,
    chacha20: chacha20,
    chacha20Block: chacha20Block,
    chacha20Encrypt: chacha20Encrypt,
    chacha20Decrypt: chacha20Decrypt,

    // 壓縮
    huffman: {
      encode: huffmanEncode,
      decode: huffmanDecode,
      analyze: huffmanAnalyze,
      frequencies: huffmanFrequencies,
      buildTree: huffmanBuildTree,
      codes: huffmanCodes,
      serializeTree: huffmanSerializeTree,
      deserializeTree: huffmanDeserializeTree
    },
    lz77: { compress: lz77Compress, decompress: lz77Decompress },
    lzw: { compress: lzwCompress, decompress: lzwDecompress },
    rle: { compress: rleCompress, decompress: rleDecompress },
    compareCompression: compareCompression,
    compressionStats: compressionStats,
    BitWriter: BitWriter,
    BitReader: BitReader,

    // PRNG 與分布（示意，非密碼學安全）
    prng: {
      mulberry32: mulberry32,
      splitmix64: splitmix64,
      xoshiro256ss: xoshiro256ss,
      pcg32: pcg32,
      createRng: createRng,
      seedToU32: seedToU32,
      seedToU64: seedToU64
    },
    createRng: createRng,
    randomBytes: randomBytes,
    randomHex: randomHex,

    // UUID 與密碼
    uuidV4: uuidV4,
    uuidFormat: uuidFormat,
    uuidParse: uuidParse,
    uuidValidate: uuidValidate,
    UUID_NIL: UUID_NIL,
    passwordStrength: passwordStrength,
    generatePassword: generatePassword,

    // 資料結構
    merkle: {
      build: merkleBuild,
      root: merkleRoot,
      proof: merkleProof,
      verify: merkleVerify,
      leafHash: merkleLeafHash,
      nodeHash: merkleNodeHash
    },
    BloomFilter: BloomFilter,
    CountingBloomFilter: CountingBloomFilter,
    bloomOptimalParams: bloomOptimalParams,
    ConsistentHashRing: ConsistentHashRing,

    selfTest: selfTest
  };
})();
