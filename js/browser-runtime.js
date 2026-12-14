/* WhiskyBoss Everything — browser-runtime.js
 * 迷你瀏覽器引擎的執行期（runtime）：分頁、導航、頁面載入管線、
 * window/document 全域環境、事件派送、表單、尋找、縮放、捲動、
 * 下載、書籤/歷史/設定儲存。
 *
 * 設計原則：
 *  - 純 script、無模組、無外部相依，ES2019，可在 Node vm 中 headless 載入
 *    （計時器走宿主 setTimeout；KOS.fs / KOS.storage 用前先探測）。
 *  - 對其他子系統（B.html / B.css / B.layout / B.paint / B.js / B.pages）
 *    一律防禦式呼叫：缺任何一塊都退化成繁中錯誤頁或內建近似實作，
 *    絕不讓整個瀏覽器掛掉。
 *  - 所有近似行為（選取、caret、XHR、fetch、cookie…）都刻意保持
 *    deterministic，方便測試與除錯。
 *
 * 對外 API（B.runtime）：
 *  parseURL / normalizeURL / isURLLike / resolveRelative / searchURL
 *  createTab / tabs / getTab / closeTab
 *  download / downloads
 *  store（書籤、歷史、設定）
 *  errorPageHTML / formatBytes / guessMime / VERSION / USER_AGENT
 */
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  var B = KOS.browser = KOS.browser || {};

  var VERSION = '1.0.0';
  var USER_AGENT = 'WhiskyBossBrowser/1.0 (WhiskyBoss OS; zh-TW) WhiskyBossEngine/1.0';
  var HOME_URL = 'kavalan://home/';
  var SEARCH_HOST = 'search';
  var DEFAULT_HOST = 'home';

  /* ================================================================
   * 一、通用小工具
   * ================================================================ */

  function isFn(v) { return typeof v === 'function'; }
  function isObj(v) { return v !== null && typeof v === 'object'; }
  function str(v) { return v === undefined || v === null ? '' : String(v); }
  function trim(s) { return str(s).replace(/^\s+|\s+$/g, ''); }
  function nowMs() { return Date.now(); }

  function clamp(v, lo, hi) {
    v = Number(v);
    if (!isFinite(v)) v = lo;
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  var uidCounter = 0;
  function uid(prefix) {
    uidCounter += 1;
    return (prefix || 'id') + '-' + uidCounter.toString(36) + '-' +
      Math.floor(Math.random() * 0xffffff).toString(36);
  }

  // UTF-8 位元組長度（不依賴 TextEncoder，headless 也能跑）。
  function byteLength(s) {
    s = str(s);
    var n = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i += 1; }
      else n += 3;
    }
    return n;
  }

  function formatBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1048576).toFixed(2) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  }

  function escapeHTML(s) {
    return str(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function decodeEntitiesLite(s) {
    return str(s)
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&#(\d+);/g, function (m, d) {
        var cp = parseInt(d, 10);
        return cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : m;
      })
      .replace(/&#x([0-9a-fA-F]+);/g, function (m, h) {
        var cp = parseInt(h, 16);
        return cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : m;
      })
      .replace(/&amp;/g, '&');
  }

  function safeDecode(s) {
    try { return decodeURIComponent(str(s)); } catch (e) { return str(s); }
  }
  function safeEncode(s) {
    try { return encodeURIComponent(str(s)); } catch (e) { return str(s); }
  }
  // query string 用 + 代表空白（application/x-www-form-urlencoded）。
  function formEncode(s) { return safeEncode(s).replace(/%20/g, '+'); }
  function formDecode(s) { return safeDecode(str(s).replace(/\+/g, ' ')); }

  function extOf(path) {
    var p = str(path).split(/[?#]/)[0];
    var seg = p.slice(p.lastIndexOf('/') + 1);
    var dot = seg.lastIndexOf('.');
    return dot > 0 ? seg.slice(dot + 1).toLowerCase() : '';
  }

  var MIME_BY_EXT = {
    html: 'text/html', htm: 'text/html', css: 'text/css',
    js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
    txt: 'text/plain', md: 'text/markdown', xml: 'application/xml',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp',
    ico: 'image/x-icon', bmp: 'image/bmp', avif: 'image/avif',
    mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
    mp4: 'video/mp4', webm: 'video/webm',
    pdf: 'application/pdf', zip: 'application/zip',
    woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf'
  };
  function guessMime(pathOrUrl, fallback) {
    return MIME_BY_EXT[extOf(pathOrUrl)] || fallback || 'application/octet-stream';
  }

  function mimeKind(mime) {
    mime = str(mime).toLowerCase().split(';')[0].trim();
    if (!mime) return 'unknown';
    if (mime === 'text/html' || mime === 'application/xhtml+xml') return 'document';
    if (mime === 'text/css') return 'stylesheet';
    if (mime.indexOf('javascript') >= 0 || mime.indexOf('ecmascript') >= 0) return 'script';
    if (mime.indexOf('image/') === 0) return 'image';
    if (mime.indexOf('audio/') === 0) return 'audio';
    if (mime.indexOf('video/') === 0) return 'video';
    if (mime === 'application/json' || mime.slice(-5) === '+json') return 'json';
    if (mime.indexOf('text/') === 0) return 'text';
    return 'other';
  }

  function hostTimer(fn, ms) {
    if (isFn(globalThis.setTimeout)) return globalThis.setTimeout(fn, ms);
    return 0;
  }
  function hostClearTimer(id) {
    if (isFn(globalThis.clearTimeout)) globalThis.clearTimeout(id);
  }
  function hostInterval(fn, ms) {
    if (isFn(globalThis.setInterval)) return globalThis.setInterval(fn, ms);
    return 0;
  }
  function hostClearInterval(id) {
    if (isFn(globalThis.clearInterval)) globalThis.clearInterval(id);
  }

  function errText(err) {
    if (!err) return '未知錯誤';
    if (err.message) return str(err.name ? err.name + ': ' : '') + err.message;
    return str(err);
  }

  // 把任意值格式化成 devtools console 看得懂的字串。
  function formatValue(v, depth) {
    depth = depth || 0;
    if (v === undefined) return 'undefined';
    if (v === null) return 'null';
    var t = typeof v;
    if (t === 'string') return depth > 0 ? JSON.stringify(v) : v;
    if (t === 'number' || t === 'boolean' || t === 'bigint') return String(v);
    if (t === 'function') return 'ƒ ' + (v.name || 'anonymous') + '()';
    if (t === 'symbol') return String(v);
    if (v instanceof Error) return errText(v);
    if (isElement(v)) return '<' + tagOf(v).toLowerCase() + describeAttrs(v) + '>';
    if (Array.isArray(v)) {
      if (depth > 2) return '[…]';
      var items = [];
      for (var i = 0; i < Math.min(v.length, 20); i++) {
        items.push(formatValue(v[i], depth + 1));
      }
      if (v.length > 20) items.push('… 共 ' + v.length + ' 項');
      return '[' + items.join(', ') + ']';
    }
    if (depth > 2) return '{…}';
    try {
      var keys = Object.keys(v);
      var parts = [];
      for (var k = 0; k < Math.min(keys.length, 12); k++) {
        parts.push(keys[k] + ': ' + formatValue(v[keys[k]], depth + 1));
      }
      if (keys.length > 12) parts.push('…');
      return '{' + parts.join(', ') + '}';
    } catch (e) {
      return String(v);
    }
  }

  function describeAttrs(el) {
    var out = '';
    var id = attr(el, 'id');
    var cls = attr(el, 'class');
    if (id) out += ' id="' + id + '"';
    if (cls) out += ' class="' + cls + '"';
    return out;
  }

  function formatConsoleArgs(args) {
    var parts = [];
    for (var i = 0; i < args.length; i++) parts.push(formatValue(args[i]));
    return parts.join(' ');
  }

  /* ================================================================
   * 二、URL 處理
   *
   * 支援：kavalan://host/path?query#hash、about:blank、view-source: 前綴、
   * http(s)://（交給 B.pages 語料庫解析）、data:、javascript:、mailto:、
   * 相對路徑對 base 解析、預設 scheme kavalan://、
   * 非 URL 輸入 → kavalan://search?q=... 搜尋。
   * ================================================================ */

  var KNOWN_SCHEMES = {
    kavalan: 1, about: 1, http: 1, https: 1, file: 1, data: 1,
    javascript: 1, mailto: 1, tel: 1, blob: 1, ws: 1, wss: 1, ftp: 1
  };
  // 常見 kavalan 主機名：裸字輸入時視為主機而非搜尋字串。
  var KNOWN_HOSTS = {
    home: 1, start: 1, search: 1, news: 1, wiki: 1, mail: 1,
    maps: 1, video: 1, music: 1, shop: 1, docs: 1, dev: 1
  };

  function SearchParams(query) {
    this._pairs = [];
    if (query) {
      var parts = str(query).replace(/^\?/, '').split('&');
      for (var i = 0; i < parts.length; i++) {
        if (!parts[i]) continue;
        var eq = parts[i].indexOf('=');
        if (eq < 0) this._pairs.push([formDecode(parts[i]), '']);
        else this._pairs.push([
          formDecode(parts[i].slice(0, eq)),
          formDecode(parts[i].slice(eq + 1))
        ]);
      }
    }
  }
  SearchParams.prototype.get = function (name) {
    for (var i = 0; i < this._pairs.length; i++) {
      if (this._pairs[i][0] === name) return this._pairs[i][1];
    }
    return null;
  };
  SearchParams.prototype.getAll = function (name) {
    var out = [];
    for (var i = 0; i < this._pairs.length; i++) {
      if (this._pairs[i][0] === name) out.push(this._pairs[i][1]);
    }
    return out;
  };
  SearchParams.prototype.has = function (name) { return this.get(name) !== null; };
  SearchParams.prototype.set = function (name, value) {
    var done = false;
    var next = [];
    for (var i = 0; i < this._pairs.length; i++) {
      if (this._pairs[i][0] === name) {
        if (!done) { next.push([name, str(value)]); done = true; }
      } else next.push(this._pairs[i]);
    }
    if (!done) next.push([name, str(value)]);
    this._pairs = next;
  };
  SearchParams.prototype.append = function (name, value) {
    this._pairs.push([str(name), str(value)]);
  };
  SearchParams.prototype.delete = function (name) {
    this._pairs = this._pairs.filter(function (p) { return p[0] !== name; });
  };
  SearchParams.prototype.keys = function () {
    return this._pairs.map(function (p) { return p[0]; });
  };
  SearchParams.prototype.values = function () {
    return this._pairs.map(function (p) { return p[1]; });
  };
  SearchParams.prototype.entries = function () {
    return this._pairs.map(function (p) { return [p[0], p[1]]; });
  };
  SearchParams.prototype.forEach = function (cb) {
    var self = this;
    this._pairs.forEach(function (p) { cb(p[1], p[0], self); });
  };
  SearchParams.prototype.toString = function () {
    return this._pairs.map(function (p) {
      return formEncode(p[0]) + '=' + formEncode(p[1]);
    }).join('&');
  };
  Object.defineProperty(SearchParams.prototype, 'size', {
    get: function () { return this._pairs.length; }
  });

  function buildQuery(pairs) {
    var sp = new SearchParams('');
    (pairs || []).forEach(function (p) { sp.append(p[0], p[1]); });
    return sp.toString();
  }

  // 去掉 . 與 .. 段（RFC 3986 remove_dot_segments 的簡化版）。
  function removeDotSegments(path) {
    var isAbs = path.charAt(0) === '/';
    var trailing = /\/(?:\.|\.\.)?$/.test(path) || path.slice(-1) === '/';
    var segs = path.split('/');
    var out = [];
    for (var i = 0; i < segs.length; i++) {
      var seg = segs[i];
      if (seg === '' || seg === '.') continue;
      if (seg === '..') { out.pop(); continue; }
      out.push(seg);
    }
    var result = (isAbs ? '/' : '') + out.join('/');
    if (trailing && result.slice(-1) !== '/') result += '/';
    if (!result) result = isAbs ? '/' : '';
    return result;
  }

  function splitAuthority(authority) {
    var userinfo = '';
    var hostport = authority;
    var at = authority.lastIndexOf('@');
    if (at >= 0) {
      userinfo = authority.slice(0, at);
      hostport = authority.slice(at + 1);
    }
    var hostname = hostport;
    var port = '';
    var colon = hostport.lastIndexOf(':');
    if (colon > 0 && /^\d+$/.test(hostport.slice(colon + 1))) {
      hostname = hostport.slice(0, colon);
      port = hostport.slice(colon + 1);
    }
    return {
      userinfo: userinfo,
      hostname: hostname.toLowerCase(),
      port: port,
      host: hostname.toLowerCase() + (port ? ':' + port : '')
    };
  }

  // 純解析：不做搜尋 fallback、不補預設 scheme。失敗回傳 null。
  function parseAbsolute(s) {
    var m = /^([a-zA-Z][a-zA-Z0-9+.-]*):([\s\S]*)$/.exec(s);
    if (!m) return null;
    var scheme = m[1].toLowerCase();
    var rest = m[2];

    if (scheme === 'view-source') {
      var inner = parseURL(rest);
      return {
        href: 'view-source:' + inner.href,
        protocol: 'view-source:',
        scheme: 'view-source',
        host: inner.host, hostname: inner.hostname, port: inner.port,
        path: inner.path, pathname: inner.pathname,
        query: inner.query, search: inner.search,
        hash: inner.hash, origin: inner.origin,
        searchParams: inner.searchParams,
        inner: inner, isViewSource: true
      };
    }

    if (scheme === 'about') {
      var name = rest.replace(/^\/+/, '') || 'blank';
      var q = '';
      var h = '';
      var hashAt = name.indexOf('#');
      if (hashAt >= 0) { h = name.slice(hashAt); name = name.slice(0, hashAt); }
      var qAt = name.indexOf('?');
      if (qAt >= 0) { q = name.slice(qAt); name = name.slice(0, qAt); }
      return {
        href: 'about:' + name + q + h,
        protocol: 'about:', scheme: 'about',
        host: '', hostname: '', port: '',
        path: name, pathname: name,
        query: q.replace(/^\?/, ''), search: q, hash: h,
        origin: 'about:',
        searchParams: new SearchParams(q)
      };
    }

    if (scheme === 'data' || scheme === 'javascript' ||
        scheme === 'mailto' || scheme === 'tel' || scheme === 'blob') {
      return {
        href: scheme + ':' + rest,
        protocol: scheme + ':', scheme: scheme,
        host: '', hostname: '', port: '',
        path: rest, pathname: rest,
        query: '', search: '', hash: '',
        origin: 'null',
        searchParams: new SearchParams('')
      };
    }

    // 階層式 URL：scheme://authority/path?query#hash
    var hash = '';
    var hashAt2 = rest.indexOf('#');
    if (hashAt2 >= 0) { hash = rest.slice(hashAt2); rest = rest.slice(0, hashAt2); }
    var search = '';
    var qAt2 = rest.indexOf('?');
    if (qAt2 >= 0) { search = rest.slice(qAt2); rest = rest.slice(0, qAt2); }

    var authority = '';
    var path = rest;
    if (rest.slice(0, 2) === '//') {
      var after = rest.slice(2);
      var slash = after.indexOf('/');
      if (slash < 0) { authority = after; path = '/'; }
      else { authority = after.slice(0, slash); path = after.slice(slash); }
    } else if (scheme === 'file') {
      path = rest.charAt(0) === '/' ? rest : '/' + rest;
    } else {
      // kavalan:home/page 這種寫法：把第一段當 host。
      var seg = rest.replace(/^\/+/, '');
      var slash2 = seg.indexOf('/');
      if (slash2 < 0) { authority = seg; path = '/'; }
      else { authority = seg.slice(0, slash2); path = seg.slice(slash2); }
    }
    var auth = splitAuthority(authority);
    if (!path) path = '/';
    path = removeDotSegments(path);
    if (path.charAt(0) !== '/') path = '/' + path;

    var href = scheme + '://' + auth.host + path + search + hash;
    return {
      href: href,
      protocol: scheme + ':', scheme: scheme,
      host: auth.host, hostname: auth.hostname, port: auth.port,
      userinfo: auth.userinfo,
      path: path, pathname: path,
      query: search.replace(/^\?/, ''), search: search, hash: hash,
      origin: scheme + '://' + auth.host,
      searchParams: new SearchParams(search)
    };
  }

  function searchURL(query) {
    var settings = store.getSettings();
    var host = settings.searchHost || SEARCH_HOST;
    return 'kavalan://' + host + '/?q=' + formEncode(trim(query));
  }

  // 判斷使用者在網址列輸入的東西「像不像 URL」。
  function isURLLike(input) {
    var s = trim(input);
    if (!s) return false;
    if (/\s/.test(s)) return false;                 // 有空白 → 搜尋字串
    if (/^(view-source:|about:|data:|javascript:|mailto:|tel:)/i.test(s)) return true;
    var schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(s);
    if (schemeMatch) return true;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:[^/]/.test(s) &&
        KNOWN_SCHEMES[s.split(':')[0].toLowerCase()]) return true;
    if (s.charAt(0) === '/' || s.slice(0, 2) === './' ||
        s.slice(0, 3) === '../' || s.charAt(0) === '#' || s.charAt(0) === '?') {
      return true;
    }
    if (/^www\./i.test(s)) return true;
    if (/^localhost(:\d+)?(\/|$)/i.test(s)) return true;
    if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(s)) return true;
    var firstSeg = s.split(/[/?#]/)[0];
    // host.tld 或 host.tld/path
    if (/^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+(:\d+)?$/.test(firstSeg)) return true;
    // host/path 且 host 是已知 kavalan 主機
    if (s.indexOf('/') > 0 && KNOWN_HOSTS[firstSeg.toLowerCase()]) return true;
    if (KNOWN_HOSTS[s.toLowerCase()]) return true;
    return false;
  }

  function resolveRelative(base, rel) {
    var r = trim(rel);
    if (!base) return parseURL(r).href;
    var b = typeof base === 'string' ? parseURL(base) : base;
    if (!r) return b.href;
    if (r.charAt(0) === '#') {
      return b.href.split('#')[0] + r;
    }
    if (r.charAt(0) === '?') {
      return b.scheme + '://' + b.host + b.path + r;
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(r)) {
      var abs = parseAbsolute(r);
      if (abs) return abs.href;
    }
    if (r.slice(0, 2) === '//') {
      var protoRel = parseAbsolute(b.scheme + ':' + r);
      if (protoRel) return protoRel.href;
    }
    if (b.scheme === 'about' || b.scheme === 'data') {
      return parseURL(r).href;
    }
    // 切出 rel 的 query/hash
    var hash = '';
    var hashAt = r.indexOf('#');
    if (hashAt >= 0) { hash = r.slice(hashAt); r = r.slice(0, hashAt); }
    var search = '';
    var qAt = r.indexOf('?');
    if (qAt >= 0) { search = r.slice(qAt); r = r.slice(0, qAt); }
    var path;
    if (r.charAt(0) === '/') {
      path = removeDotSegments(r);
    } else if (r === '') {
      path = b.path;
    } else {
      var baseDir = b.path.slice(0, b.path.lastIndexOf('/') + 1) || '/';
      path = removeDotSegments(baseDir + r);
    }
    return b.scheme + '://' + b.host + path + search + hash;
  }

  // 主入口：parseURL(str[, base]) → URL 物件（永遠不 throw）。
  function parseURL(input, base) {
    var s = trim(input);
    if (!s) {
      if (base) return parseURL(base);
      return parseAbsolute('about:blank');
    }
    // 有 base 且是相對參照 → 對 base 解析（連結點擊走這條）。
    if (base && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) {
      return parseAbsolute(resolveRelative(base, s)) || parseAbsolute('about:blank');
    }
    var abs = parseAbsolute(s);
    if (abs && (KNOWN_SCHEMES[abs.scheme] || s.indexOf('://') > 0)) {
      return abs;
    }
    if (!isURLLike(s)) {
      return parseAbsolute(searchURL(s));
    }
    // 補預設 scheme：example.com/path、www.x.tw、home/page、/path…
    if (s.charAt(0) === '/' || s.charAt(0) === '#' || s.charAt(0) === '?' ||
        s.slice(0, 2) === './' || s.slice(0, 3) === '../') {
      var host = base ? parseURL(base).host : DEFAULT_HOST;
      return parseAbsolute(resolveRelative('kavalan://' + host + '/', s));
    }
    return parseAbsolute('kavalan://' + s.replace(/^\/+/, ''));
  }

  function normalizeURL(input, base) {
    return parseURL(input, base).href;
  }

  function sameDocument(a, b) {
    return str(a).split('#')[0] === str(b).split('#')[0];
  }
  function originOf(url) {
    return parseURL(url).origin;
  }
  function displayURL(url) {
    var u = parseURL(url);
    if (u.scheme === 'kavalan') return u.host + (u.path === '/' ? '' : u.path) + u.search;
    return u.href;
  }

  /* ================================================================
   * 三、持久化儲存（書籤 / 歷史 / 設定）
   * 經 KOS.storage（key 前綴 browser:），無則記憶體 fallback。
   * ================================================================ */

  var memoryKV = {};
  function kvGet(key, fallback) {
    try {
      if (KOS.storage && isFn(KOS.storage.get)) {
        var v = KOS.storage.get('browser:' + key, undefined);
        if (v !== undefined) return v;
      }
    } catch (e) { /* 落入記憶體 */ }
    if (Object.prototype.hasOwnProperty.call(memoryKV, key)) {
      try { return JSON.parse(memoryKV[key]); } catch (e2) { return fallback; }
    }
    return fallback;
  }
  function kvSet(key, value) {
    try { memoryKV[key] = JSON.stringify(value); } catch (e) { /* 忽略 */ }
    try {
      if (KOS.storage && isFn(KOS.storage.set)) {
        return KOS.storage.set('browser:' + key, value) !== false;
      }
    } catch (e2) { /* 記憶體已存 */ }
    return true;
  }
  function kvRemove(key) {
    delete memoryKV[key];
    try {
      if (KOS.storage && isFn(KOS.storage.remove)) {
        KOS.storage.remove('browser:' + key);
      }
    } catch (e) { /* 忽略 */ }
  }

  var DEFAULT_SETTINGS = {
    homepage: HOME_URL,
    newTabPage: HOME_URL,
    searchHost: SEARCH_HOST,
    defaultZoom: 1,
    javascriptEnabled: true,
    imagesEnabled: true,
    restoreTabs: false,
    downloadDir: '/home/user/Downloads',
    userAgent: USER_AGENT,
    language: 'zh-TW',
    showBookmarksBar: true,
    blockPopups: true
  };

  var store = {
    getBookmarks: function () {
      var list = kvGet('bookmarks', []);
      return Array.isArray(list) ? list.slice() : [];
    },
    addBookmark: function (url, title) {
      var href = normalizeURL(url);
      var list = store.getBookmarks();
      for (var i = 0; i < list.length; i++) {
        if (list[i].url === href) {
          if (title) list[i].title = title;
          kvSet('bookmarks', list);
          return list[i];
        }
      }
      var entry = {
        url: href,
        title: title || displayURL(href),
        addedAt: nowMs()
      };
      list.push(entry);
      kvSet('bookmarks', list);
      return entry;
    },
    removeBookmark: function (url) {
      var href = normalizeURL(url);
      var list = store.getBookmarks().filter(function (b) { return b.url !== href; });
      kvSet('bookmarks', list);
      return list;
    },
    isBookmarked: function (url) {
      var href = normalizeURL(url);
      return store.getBookmarks().some(function (b) { return b.url === href; });
    },
    toggleBookmark: function (url, title) {
      if (store.isBookmarked(url)) {
        store.removeBookmark(url);
        return false;
      }
      store.addBookmark(url, title);
      return true;
    },
    getHistory: function () {
      var list = kvGet('history', []);
      return Array.isArray(list) ? list.slice() : [];
    },
    addHistory: function (url, title) {
      var href = normalizeURL(url);
      if (href === 'about:blank' || href.indexOf('view-source:') === 0) return null;
      var list = store.getHistory();
      // 連續造訪同一頁只更新時間與標題，不重複堆疊。
      if (list.length && list[0].url === href) {
        list[0].title = title || list[0].title;
        list[0].visitedAt = nowMs();
        list[0].visits = (list[0].visits || 1) + 1;
      } else {
        list.unshift({
          url: href,
          title: title || displayURL(href),
          visitedAt: nowMs(),
          visits: 1
        });
      }
      if (list.length > 500) list = list.slice(0, 500);
      kvSet('history', list);
      return list[0];
    },
    searchHistory: function (query) {
      var q = trim(query).toLowerCase();
      if (!q) return store.getHistory();
      return store.getHistory().filter(function (h) {
        return h.url.toLowerCase().indexOf(q) >= 0 ||
          str(h.title).toLowerCase().indexOf(q) >= 0;
      });
    },
    removeHistory: function (url) {
      var href = normalizeURL(url);
      var list = store.getHistory().filter(function (h) { return h.url !== href; });
      kvSet('history', list);
      return list;
    },
    clearHistory: function () {
      kvRemove('history');
      kvSet('history', []);
    },
    visitedSet: function () {
      var set = new Set();
      store.getHistory().forEach(function (h) { set.add(h.url); });
      return set;
    },
    getSettings: function () {
      var saved = kvGet('settings', {});
      var out = {};
      Object.keys(DEFAULT_SETTINGS).forEach(function (k) { out[k] = DEFAULT_SETTINGS[k]; });
      if (isObj(saved)) {
        Object.keys(saved).forEach(function (k) { out[k] = saved[k]; });
      }
      return out;
    },
    saveSettings: function (patch) {
      var current = store.getSettings();
      if (isObj(patch)) {
        Object.keys(patch).forEach(function (k) { current[k] = patch[k]; });
      }
      kvSet('settings', current);
      return current;
    },
    resetSettings: function () {
      kvSet('settings', {});
      return store.getSettings();
    },
    // 給網址列自動完成用：書籤優先，其次歷史，依造訪次數排序。
    suggest: function (query, limit) {
      var q = trim(query).toLowerCase();
      limit = limit || 8;
      var seen = {};
      var out = [];
      function consider(entry, kind) {
        if (!entry || seen[entry.url]) return;
        if (q && entry.url.toLowerCase().indexOf(q) < 0 &&
            str(entry.title).toLowerCase().indexOf(q) < 0) return;
        seen[entry.url] = 1;
        out.push({
          url: entry.url, title: entry.title, kind: kind,
          visits: entry.visits || 0
        });
      }
      store.getBookmarks().forEach(function (b) { consider(b, 'bookmark'); });
      store.getHistory()
        .slice()
        .sort(function (a, b) { return (b.visits || 0) - (a.visits || 0); })
        .forEach(function (h) { consider(h, 'history'); });
      return out.slice(0, limit);
    },
    exportData: function () {
      return JSON.stringify({
        bookmarks: store.getBookmarks(),
        history: store.getHistory(),
        settings: store.getSettings()
      }, null, 2);
    },
    importData: function (json) {
      var data = typeof json === 'string' ? JSON.parse(json) : json;
      if (!isObj(data)) throw new Error('匯入格式錯誤');
      if (Array.isArray(data.bookmarks)) kvSet('bookmarks', data.bookmarks);
      if (Array.isArray(data.history)) kvSet('history', data.history);
      if (isObj(data.settings)) kvSet('settings', data.settings);
      return true;
    }
  };

  /* ================================================================
   * 四、DOM 防禦式存取工具
   * 不假設 B.dom 的節點形狀：childNodes/children、tagName/nodeName、
   * getAttribute/attributes 都試一遍。
   * ================================================================ */

  function tagOf(node) {
    if (!node) return '';
    return str(node.tagName || node.nodeName || '').toUpperCase();
  }
  function isElement(node) {
    return !!node && (node.nodeType === 1 || (!!tagOf(node) && node.nodeType !== 3 &&
      node.nodeType !== 8 && node.nodeType !== 9));
  }
  function isTextNode(node) {
    return !!node && (node.nodeType === 3 ||
      (node.nodeType === undefined && typeof node.text === 'string' && !tagOf(node)));
  }
  function childrenOf(node) {
    if (!node) return [];
    var list = node.childNodes || node.children || [];
    var out = [];
    for (var i = 0; i < list.length; i++) out.push(list[i]);
    return out;
  }
  function parentOf(node) {
    return node ? (node.parentNode || node.parent || null) : null;
  }
  function attr(el, name) {
    if (!el) return null;
    try {
      if (isFn(el.getAttribute)) {
        var v = el.getAttribute(name);
        if (v !== null && v !== undefined) return str(v);
      }
    } catch (e) { /* 繼續試其他形狀 */ }
    var attrs = el.attributes;
    if (attrs) {
      if (typeof attrs[name] === 'string') return attrs[name];
      if (isObj(attrs[name]) && attrs[name].value !== undefined) {
        return str(attrs[name].value);
      }
      if (typeof attrs.length === 'number') {
        for (var i = 0; i < attrs.length; i++) {
          if (attrs[i] && attrs[i].name === name) return str(attrs[i].value);
        }
      }
    }
    if (name === 'id' && el.id) return str(el.id);
    if (name === 'class' && el.className) return str(el.className);
    return null;
  }
  function hasAttr(el, name) {
    if (!el) return false;
    try {
      if (isFn(el.hasAttribute)) return !!el.hasAttribute(name);
    } catch (e) { /* 繼續 */ }
    return attr(el, name) !== null;
  }
  function setAttr(el, name, value) {
    if (!el) return;
    try {
      if (isFn(el.setAttribute)) { el.setAttribute(name, str(value)); return; }
    } catch (e) { /* 繼續 */ }
    if (!isObj(el.attributes)) el.attributes = {};
    el.attributes[name] = str(value);
  }
  function removeAttr(el, name) {
    if (!el) return;
    try {
      if (isFn(el.removeAttribute)) { el.removeAttribute(name); return; }
    } catch (e) { /* 繼續 */ }
    if (isObj(el.attributes)) delete el.attributes[name];
  }
  function textOf(node) {
    if (!node) return '';
    if (isTextNode(node)) return str(node.textContent !== undefined ? node.textContent : node.text);
    if (typeof node.textContent === 'string' && childrenOf(node).length === 0) {
      return node.textContent;
    }
    var out = '';
    var kids = childrenOf(node);
    for (var i = 0; i < kids.length; i++) out += textOf(kids[i]);
    return out;
  }
  function walkNodes(root, cb) {
    if (!root) return;
    if (cb(root) === false) return;
    var kids = childrenOf(root);
    for (var i = 0; i < kids.length; i++) walkNodes(kids[i], cb);
  }
  function findAll(root, pred) {
    var out = [];
    walkNodes(root, function (n) { if (pred(n)) out.push(n); });
    return out;
  }
  function findFirst(root, pred) {
    var found = null;
    walkNodes(root, function (n) {
      if (found) return false;
      if (pred(n)) { found = n; return false; }
      return true;
    });
    return found;
  }
  function byTag(root, tag) {
    var t = tag.toUpperCase();
    return findAll(root, function (n) { return tagOf(n) === t; });
  }
  function firstByTag(root, tag) {
    var t = tag.toUpperCase();
    return findFirst(root, function (n) { return tagOf(n) === t; });
  }
  function byId(root, id) {
    if (!id) return null;
    if (root && isFn(root.getElementById)) {
      try {
        var el = root.getElementById(id);
        if (el) return el;
      } catch (e) { /* 繼續手動找 */ }
    }
    return findFirst(root, function (n) {
      return isElement(n) && (attr(n, 'id') === id || attr(n, 'name') === id);
    });
  }
  function closest(el, pred) {
    var node = el;
    while (node) {
      if (isElement(node) && pred(node)) return node;
      node = parentOf(node);
    }
    return null;
  }
  function ancestors(el) {
    var out = [];
    var node = parentOf(el);
    while (node) { out.push(node); node = parentOf(node); }
    return out;
  }
  function isDescendant(node, ancestor) {
    var n = node;
    while (n) {
      if (n === ancestor) return true;
      n = parentOf(n);
    }
    return false;
  }
  function documentElementOf(doc) {
    if (!doc) return null;
    return doc.documentElement || firstByTag(doc, 'html') || doc;
  }
  function bodyOf(doc) {
    if (!doc) return null;
    return doc.body || firstByTag(doc, 'body') || documentElementOf(doc);
  }
  function headOf(doc) {
    if (!doc) return null;
    return doc.head || firstByTag(doc, 'head') || null;
  }
  function isDisabled(el) {
    return !!el && (el.disabled === true || hasAttr(el, 'disabled'));
  }
  function inputType(el) {
    return str(attr(el, 'type') || (el && el.type) || 'text').toLowerCase();
  }
  function elementValue(el) {
    if (!el) return '';
    if (el.value !== undefined && el.value !== null) return str(el.value);
    var tag = tagOf(el);
    if (tag === 'TEXTAREA') return textOf(el);
    if (tag === 'SELECT') {
      var opt = selectedOption(el);
      return opt ? optionValue(opt) : '';
    }
    var v = attr(el, 'value');
    return v === null ? '' : v;
  }
  function setElementValue(el, value) {
    if (!el) return;
    try { el.value = str(value); } catch (e) { /* 唯讀屬性就跳過 */ }
    if (tagOf(el) === 'TEXTAREA' && el.value === undefined) {
      setTextContent(el, value);
    }
  }
  function setTextContent(el, text) {
    if (!el) return;
    try { el.textContent = str(text); return; } catch (e) { /* 繼續 */ }
    var kids = childrenOf(el);
    if (kids.length === 1 && isTextNode(kids[0])) {
      kids[0].text = str(text);
      if ('textContent' in kids[0]) kids[0].textContent = str(text);
    }
  }
  function optionValue(opt) {
    var v = attr(opt, 'value');
    return v === null ? trim(textOf(opt)) : v;
  }
  function selectOptions(sel) {
    return byTag(sel, 'option');
  }
  function selectedOption(sel) {
    var opts = selectOptions(sel);
    for (var i = 0; i < opts.length; i++) {
      if (opts[i].selected || hasAttr(opts[i], 'selected')) return opts[i];
    }
    if (typeof sel.selectedIndex === 'number' && opts[sel.selectedIndex]) {
      return opts[sel.selectedIndex];
    }
    return opts[0] || null;
  }
  function isChecked(el) {
    if (!el) return false;
    if (typeof el.checked === 'boolean') return el.checked;
    return hasAttr(el, 'checked');
  }
  function setChecked(el, on) {
    if (!el) return;
    try { el.checked = !!on; } catch (e) { /* 繼續 */ }
    if (on) setAttr(el, 'checked', '');
    else removeAttr(el, 'checked');
  }

  /* ================================================================
   * 五、事件物件與派送
   * ================================================================ */

  function makeEvent(type, props) {
    var ev = {
      type: type,
      bubbles: true,
      cancelable: true,
      defaultPrevented: false,
      target: null,
      currentTarget: null,
      eventPhase: 0,
      timeStamp: nowMs(),
      isTrusted: true,
      _stop: false,
      _stopImmediate: false
    };
    if (isObj(props)) {
      Object.keys(props).forEach(function (k) { ev[k] = props[k]; });
    }
    ev.preventDefault = function () {
      if (ev.cancelable) ev.defaultPrevented = true;
    };
    ev.stopPropagation = function () { ev._stop = true; };
    ev.stopImmediatePropagation = function () {
      ev._stop = true;
      ev._stopImmediate = true;
    };
    ev.composedPath = function () {
      var path = [];
      var node = ev.target;
      while (node) { path.push(node); node = parentOf(node); }
      return path;
    };
    return ev;
  }

  function mouseEventProps(tab, x, y, opts) {
    opts = opts || {};
    var px = x / tab.zoom + tab.scrollX;
    var py = y / tab.zoom + tab.scrollY;
    return {
      clientX: x, clientY: y,
      pageX: px, pageY: py,
      screenX: x, screenY: y,
      offsetX: px, offsetY: py,
      button: opts.button || 0,
      buttons: opts.buttons !== undefined ? opts.buttons : 1,
      ctrlKey: !!opts.ctrlKey, shiftKey: !!opts.shiftKey,
      altKey: !!opts.altKey, metaKey: !!opts.metaKey,
      detail: opts.detail || 1,
      relatedTarget: opts.relatedTarget || null
    };
  }

  // 派送事件：優先用節點自己的 dispatchEvent（B.dom 實作冒泡），
  // 失敗或不存在時手動沿 parentNode 冒泡，並通知 window 監聽者。
  function dispatchTo(tab, target, ev) {
    if (!target) target = tab.doc;
    ev.target = ev.target || target;
    var usedNative = false;
    if (isFn(target.dispatchEvent)) {
      try {
        var ret = target.dispatchEvent(ev);
        usedNative = true;
        if (ret === false) ev.defaultPrevented = true;
      } catch (e) {
        usedNative = false;
      }
    }
    if (!usedNative) {
      var node = target;
      while (node && !ev._stop) {
        ev.currentTarget = node;
        var listeners = node._listeners && node._listeners[ev.type];
        if (listeners) {
          var copy = listeners.slice();
          for (var i = 0; i < copy.length; i++) {
            if (ev._stopImmediate) break;
            try { copy[i].call(node, ev); }
            catch (err) { logPageError(tab, err, ev.type + ' 事件處理器'); }
          }
        }
        var handler = node['on' + ev.type];
        if (isFn(handler) && !ev._stopImmediate) {
          try { handler.call(node, ev); }
          catch (err2) { logPageError(tab, err2, 'on' + ev.type); }
        }
        if (!ev.bubbles) break;
        node = parentOf(node);
      }
      ev.currentTarget = null;
    }
    // window 層級監聽者（load/resize/scroll/click/keydown…）
    if (tab._windowListeners && !ev._stop) {
      var wl = tab._windowListeners[ev.type];
      if (wl) {
        ev.currentTarget = tab._global || null;
        wl.slice().forEach(function (fn) {
          if (ev._stopImmediate) return;
          try { fn.call(tab._global, ev); }
          catch (err) { logPageError(tab, err, 'window ' + ev.type); }
        });
        ev.currentTarget = null;
      }
      var wh = tab._global && tab._global['on' + ev.type];
      if (isFn(wh) && !ev._stopImmediate) {
        try { wh.call(tab._global, ev); }
        catch (err3) { logPageError(tab, err3, 'window.on' + ev.type); }
      }
    }
    return !ev.defaultPrevented;
  }

  function logPageError(tab, err, where) {
    pushConsole(tab, 'error', ['[' + (where || '頁面') + '] ' + errText(err)]);
    if (tab && isFn(tab.onPageError)) {
      try { tab.onPageError(err, where); } catch (e) { /* 忽略 */ }
    }
  }

  function pushConsole(tab, level, args) {
    if (!tab) return;
    var entry = {
      level: level,
      args: args.slice(),
      text: formatConsoleArgs(args),
      time: nowMs()
    };
    tab.consoleLog.push(entry);
    if (tab.consoleLog.length > 1000) tab.consoleLog.splice(0, tab.consoleLog.length - 1000);
    if (isFn(tab.onConsole)) {
      try { tab.onConsole(entry); } catch (e) { /* 忽略 */ }
    }
    return entry;
  }

  /* ================================================================
   * 六、內建最小 DOM（B.html 缺席時的退化路徑）
   * 只夠呈現錯誤頁/純文字頁，並讓 runtime 的遍歷邏輯照常運作。
   * ================================================================ */

  function MiniNode(nodeType, nodeName) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.tagName = nodeType === 1 ? nodeName : undefined;
    this.childNodes = [];
    this.parentNode = null;
    this.attributes = {};
    this._listeners = {};
    this._computed = null;
    if (nodeType === 3) this.text = '';
  }
  MiniNode.prototype.appendChild = function (child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    this._mutate();
    return child;
  };
  MiniNode.prototype.removeChild = function (child) {
    var i = this.childNodes.indexOf(child);
    if (i >= 0) this.childNodes.splice(i, 1);
    child.parentNode = null;
    this._mutate();
    return child;
  };
  MiniNode.prototype.setAttribute = function (name, value) {
    this.attributes[str(name).toLowerCase()] = str(value);
    if (name === 'id') this.id = str(value);
    if (name === 'class') this.className = str(value);
    this._mutate();
  };
  MiniNode.prototype.getAttribute = function (name) {
    var v = this.attributes[str(name).toLowerCase()];
    return v === undefined ? null : v;
  };
  MiniNode.prototype.hasAttribute = function (name) {
    return this.getAttribute(name) !== null;
  };
  MiniNode.prototype.removeAttribute = function (name) {
    delete this.attributes[str(name).toLowerCase()];
    this._mutate();
  };
  MiniNode.prototype.addEventListener = function (type, fn) {
    (this._listeners[type] = this._listeners[type] || []).push(fn);
  };
  MiniNode.prototype.removeEventListener = function (type, fn) {
    var list = this._listeners[type] || [];
    var i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  };
  MiniNode.prototype.dispatchEvent = function (ev) {
    ev.target = ev.target || this;
    var node = this;
    while (node && !ev._stop) {
      ev.currentTarget = node;
      var list = (node._listeners[ev.type] || []).slice();
      for (var i = 0; i < list.length; i++) {
        if (ev._stopImmediate) break;
        list[i].call(node, ev);
      }
      if (!ev.bubbles) break;
      node = node.parentNode;
    }
    ev.currentTarget = null;
    return !ev.defaultPrevented;
  };
  MiniNode.prototype._mutate = function () {
    var node = this;
    while (node && node.nodeType !== 9) node = node.parentNode;
    if (node && isFn(node._onMutate)) node._onMutate(this);
  };
  Object.defineProperty(MiniNode.prototype, 'textContent', {
    get: function () {
      if (this.nodeType === 3) return this.text;
      return this.childNodes.map(function (c) { return c.textContent; }).join('');
    },
    set: function (v) {
      if (this.nodeType === 3) { this.text = str(v); return; }
      this.childNodes = [];
      if (v) {
        var t = new MiniNode(3, '#text');
        t.text = str(v);
        this.appendChild(t);
      }
      this._mutate();
    }
  });
  Object.defineProperty(MiniNode.prototype, 'children', {
    get: function () {
      return this.childNodes.filter(function (c) { return c.nodeType === 1; });
    }
  });
  Object.defineProperty(MiniNode.prototype, 'firstChild', {
    get: function () { return this.childNodes[0] || null; }
  });
  Object.defineProperty(MiniNode.prototype, 'lastChild', {
    get: function () { return this.childNodes[this.childNodes.length - 1] || null; }
  });

  function miniElement(tag, attrs, text) {
    var el = new MiniNode(1, tag.toUpperCase());
    if (attrs) {
      Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    }
    if (text !== undefined && text !== null) {
      var t = new MiniNode(3, '#text');
      t.text = str(text);
      el.appendChild(t);
    }
    return el;
  }

  // 用最小 DOM 建一份文件（錯誤頁、about:blank、純文字）。
  function buildMiniDocument(title, bodyChildren) {
    var doc = new MiniNode(9, '#document');
    var html = miniElement('html', { lang: 'zh-TW' });
    var head = miniElement('head');
    var titleEl = miniElement('title', null, title || '');
    var body = miniElement('body');
    head.appendChild(titleEl);
    html.appendChild(head);
    html.appendChild(body);
    doc.appendChild(html);
    (bodyChildren || []).forEach(function (c) { body.appendChild(c); });
    doc.documentElement = html;
    doc.head = head;
    doc.body = body;
    doc.activeElement = body;
    doc.readyState = 'complete';
    doc.title = title || '';
    doc.createElement = function (tag) { return miniElement(tag); };
    doc.createTextNode = function (text) {
      var t = new MiniNode(3, '#text');
      t.text = str(text);
      return t;
    };
    doc.getElementById = function (id) { return byId(doc, id); };
    doc.querySelectorAll = function (sel) { return queryAllLite(doc, sel); };
    doc.querySelector = function (sel) { return queryAllLite(doc, sel)[0] || null; };
    return doc;
  }

  // 極簡 selector：tag、#id、.class、tag.class、[attr]、後代（空白分隔）。
  function matchSimpleSelector(el, sel) {
    if (!isElement(el)) return false;
    var rest = sel;
    var attrMatch = /\[([a-zA-Z-]+)(?:=["']?([^"'\]]*)["']?)?\]/.exec(rest);
    if (attrMatch) {
      var v = attr(el, attrMatch[1]);
      if (v === null) return false;
      if (attrMatch[2] !== undefined && v !== attrMatch[2]) return false;
      rest = rest.replace(attrMatch[0], '');
    }
    var idMatch = /#([a-zA-Z0-9_-]+)/.exec(rest);
    if (idMatch) {
      if (attr(el, 'id') !== idMatch[1]) return false;
      rest = rest.replace(idMatch[0], '');
    }
    var classMatches = rest.match(/\.([a-zA-Z0-9_-]+)/g) || [];
    var classes = str(attr(el, 'class') || '').split(/\s+/);
    for (var i = 0; i < classMatches.length; i++) {
      if (classes.indexOf(classMatches[i].slice(1)) < 0) return false;
    }
    rest = rest.replace(/\.([a-zA-Z0-9_-]+)/g, '');
    rest = trim(rest);
    if (rest && rest !== '*' && tagOf(el) !== rest.toUpperCase()) return false;
    return true;
  }
  function queryAllLite(root, selector) {
    var groups = str(selector).split(',').map(trim).filter(Boolean);
    var out = [];
    groups.forEach(function (group) {
      var parts = group.split(/\s+/).filter(Boolean);
      var current = [root];
      parts.forEach(function (part) {
        var next = [];
        current.forEach(function (base) {
          findAll(base, function (n) {
            return n !== base && matchSimpleSelector(n, part);
          }).forEach(function (n) {
            if (next.indexOf(n) < 0) next.push(n);
          });
        });
        current = next;
      });
      current.forEach(function (n) {
        if (out.indexOf(n) < 0) out.push(n);
      });
    });
    return out;
  }

  /* ================================================================
   * 七、錯誤頁與特殊頁面（繁中 UI）
   * ================================================================ */

  var STATUS_TEXT = {
    200: 'OK', 201: '已建立', 204: '無內容',
    301: '永久移動', 302: '暫時移動', 303: '請見其他位置',
    307: '暫時重新導向', 308: '永久重新導向',
    400: '錯誤的請求', 401: '未授權', 403: '禁止存取',
    404: '找不到頁面', 405: '不允許的方法', 408: '請求逾時',
    410: '頁面已移除', 418: '我是茶壺', 429: '請求過多',
    500: '伺服器錯誤', 502: '閘道錯誤', 503: '服務暫時無法使用'
  };
  function statusText(code) {
    return STATUS_TEXT[code] || ('狀態碼 ' + code);
  }

  var ERROR_PAGE_CSS = [
    'body{font-family:sans-serif;background:#f4f6f8;color:#1c2733;margin:0;padding:48px 24px}',
    '.card{max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #d8e0e8;',
    'border-radius:12px;padding:36px 40px}',
    'h1{font-size:28px;margin:0 0 8px;color:#0b3d66}',
    '.code{font-size:64px;font-weight:700;color:#c0392b;margin:0}',
    'p{line-height:1.7;color:#44566a}',
    '.url{background:#eef3f7;border-radius:6px;padding:10px 14px;word-break:break-all;',
    'font-family:monospace;font-size:14px}',
    'a{color:#0b6bcb;text-decoration:none}',
    '.actions{margin-top:24px}',
    '.btn{display:inline-block;background:#0b6bcb;color:#ffffff;padding:10px 20px;',
    'border-radius:8px;margin-right:10px}',
    '.btn.secondary{background:#e3eaf1;color:#1c2733}'
  ].join('');

  function errorPageHTML(status, url, message) {
    var title = status === 404 ? '找不到頁面' : '無法載入頁面';
    var detail = message || defaultErrorDetail(status);
    return '<!DOCTYPE html>\n<html lang="zh-TW"><head><meta charset="utf-8">' +
      '<title>' + escapeHTML(title) + ' — WhiskyBoss 瀏覽器</title>' +
      '<style>' + ERROR_PAGE_CSS + '</style></head><body>' +
      '<div class="card">' +
      '<p class="code">' + escapeHTML(status) + '</p>' +
      '<h1>' + escapeHTML(title) + '</h1>' +
      '<p>' + escapeHTML(detail) + '</p>' +
      '<p class="url">' + escapeHTML(url) + '</p>' +
      '<div class="actions">' +
      '<a class="btn" href="' + escapeHTML(url) + '">重新載入</a>' +
      '<a class="btn secondary" href="' + HOME_URL + '">回到首頁</a>' +
      '</div>' +
      '<p>錯誤代碼：' + escapeHTML(status) + ' ' +
      escapeHTML(statusText(status)) + ' · WhiskyBoss 瀏覽器</p>' +
      '</div></body></html>';
  }

  function defaultErrorDetail(status) {
    if (status === 404) {
      return '您要找的頁面不存在。請檢查網址是否輸入正確，' +
        '或是這個網站還沒有被收錄進 WhiskyBoss 網路。';
    }
    if (status === 403) return '這個頁面不允許存取，可能需要登入或權限不足。';
    if (status === 500) return '網站伺服器發生錯誤，請稍後再試一次。';
    if (status === 0) return '無法連線到這個網站，請檢查網路或稍後再試。';
    return '載入這個頁面時發生問題，請稍後再試一次。';
  }

  function subsystemMissingHTML(name, url) {
    return errorPageHTML(503, url,
      '瀏覽器子系統「' + name + '」尚未載入，無法顯示這個頁面。' +
      '這通常代表引擎檔案不完整，請重新整理 WhiskyBoss OS。');
  }

  function plainTextPageHTML(title, text) {
    return '<!DOCTYPE html>\n<html lang="zh-TW"><head><meta charset="utf-8">' +
      '<title>' + escapeHTML(title) + '</title>' +
      '<style>body{font-family:monospace;background:#ffffff;color:#222;' +
      'margin:0;padding:20px}pre{white-space:pre-wrap;word-break:break-word;' +
      'line-height:1.6}</style></head><body><pre>' +
      escapeHTML(text) + '</pre></body></html>';
  }

  function viewSourceHTML(sourceUrl, source) {
    var lines = str(source).split('\n');
    var numbered = lines.map(function (line, i) {
      var n = String(i + 1);
      while (n.length < 4) n = ' ' + n;
      return n + ' │ ' + line;
    }).join('\n');
    return '<!DOCTYPE html>\n<html lang="zh-TW"><head><meta charset="utf-8">' +
      '<title>檢視原始碼：' + escapeHTML(sourceUrl) + '</title>' +
      '<style>body{font-family:monospace;background:#1e2430;color:#d6deeb;' +
      'margin:0;padding:20px}h1{font-size:16px;color:#82aaff}' +
      'pre{white-space:pre-wrap;word-break:break-word;line-height:1.55}' +
      '</style></head><body>' +
      '<h1>原始碼：' + escapeHTML(sourceUrl) + '（共 ' + lines.length + ' 行）</h1>' +
      '<pre>' + escapeHTML(numbered) + '</pre></body></html>';
  }

  function aboutBlankHTML() {
    return '<!DOCTYPE html><html lang="zh-TW"><head><meta charset="utf-8">' +
      '<title>空白頁</title></head><body></body></html>';
  }

  function dataURLContent(href) {
    // data:[mime][;base64],data
    var rest = href.slice(5);
    var comma = rest.indexOf(',');
    if (comma < 0) return { contentType: 'text/plain', body: '' };
    var meta = rest.slice(0, comma);
    var data = rest.slice(comma + 1);
    var isBase64 = /;base64$/i.test(meta);
    var mime = meta.replace(/;base64$/i, '') || 'text/plain';
    var body;
    if (isBase64) {
      body = base64Decode(data);
    } else {
      body = safeDecode(data);
    }
    return { contentType: mime, body: body };
  }

  function base64Decode(b64) {
    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    var clean = str(b64).replace(/[^A-Za-z0-9+/=]/g, '');
    var out = '';
    var buffer = 0;
    var bits = 0;
    for (var i = 0; i < clean.length; i++) {
      if (clean[i] === '=') break;
      var val = chars.indexOf(clean[i]);
      if (val < 0) continue;
      buffer = (buffer << 6) | val;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out += String.fromCharCode((buffer >> bits) & 0xff);
      }
    }
    // 嘗試把 UTF-8 位元組還原成字串
    try { return decodeURIComponent(escape(out)); } catch (e) { return out; }
  }
  function base64Encode(text) {
    try {
      if (isFn(globalThis.btoa)) {
        return globalThis.btoa(unescape(encodeURIComponent(str(text))));
      }
    } catch (e) { /* 落入手寫版 */ }
    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    var bytes = unescape(encodeURIComponent(str(text)));
    var out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var a = bytes.charCodeAt(i);
      var b = i + 1 < bytes.length ? bytes.charCodeAt(i + 1) : 0;
      var c = i + 2 < bytes.length ? bytes.charCodeAt(i + 2) : 0;
      out += chars[a >> 2];
      out += chars[((a & 3) << 4) | (b >> 4)];
      out += i + 1 < bytes.length ? chars[((b & 15) << 2) | (c >> 6)] : '=';
      out += i + 2 < bytes.length ? chars[c & 63] : '=';
    }
    return out;
  }

  /* ================================================================
   * 八、資源解析（B.pages 語料庫）與網路紀錄
   * ================================================================ */

  function pagesAvailable() {
    return !!(B.pages && isFn(B.pages.resolve));
  }

  // 回傳正規化後的 {status,title,html,body,redirect,contentType,headers}
  function resolveResource(url, opts) {
    opts = opts || {};
    var u = parseURL(url);
    if (u.scheme === 'about') {
      if (u.path === 'blank' || u.path === '') {
        return {
          status: 200, title: '空白頁', html: aboutBlankHTML(),
          body: aboutBlankHTML(), contentType: 'text/html'
        };
      }
      // about:home 等交給語料庫，找不到就 404
    }
    if (u.scheme === 'data') {
      var d = dataURLContent(u.href);
      return {
        status: 200, title: '', html: d.body, body: d.body,
        contentType: d.contentType
      };
    }
    if (!pagesAvailable()) {
      return {
        status: 503, title: '子系統缺失',
        html: subsystemMissingHTML('B.pages（網站語料庫）', u.href),
        body: '', contentType: 'text/html', missingSubsystem: 'pages'
      };
    }
    var result;
    try {
      result = B.pages.resolve(u.href, opts);
    } catch (err) {
      return {
        status: 500, title: '伺服器錯誤',
        html: errorPageHTML(500, u.href, '網站處理請求時發生錯誤：' + errText(err)),
        body: '', contentType: 'text/html'
      };
    }
    if (!result) {
      return {
        status: 404, title: '找不到頁面',
        html: errorPageHTML(404, u.href), body: '',
        contentType: 'text/html'
      };
    }
    var body = result.html !== undefined ? result.html
      : (result.body !== undefined ? result.body
        : (result.content !== undefined ? result.content : ''));
    return {
      status: typeof result.status === 'number' ? result.status : 200,
      title: result.title || '',
      html: str(body),
      body: str(body),
      redirect: result.redirect || null,
      contentType: result.contentType || result.mime ||
        guessMime(u.path, 'text/html'),
      favicon: result.favicon || null,
      headers: result.headers || {}
    };
  }

  function recordNetwork(tab, entry) {
    entry.time = entry.time || nowMs();
    tab.networkLog.push(entry);
    if (tab.networkLog.length > 500) {
      tab.networkLog.splice(0, tab.networkLog.length - 500);
    }
    if (isFn(tab.onNetwork)) {
      try { tab.onNetwork(entry); } catch (e) { /* 忽略 */ }
    }
    return entry;
  }

  // 抓一個子資源（CSS/JS/圖片/fetch），記錄網路 log，回傳 resolve 結果。
  function fetchResource(tab, url, type, opts) {
    opts = opts || {};
    var started = nowMs();
    var abs = resolveRelative(tab.url || HOME_URL, url);
    var result = resolveResource(abs, opts);
    var redirects = 0;
    while (result.redirect && redirects < 10) {
      recordNetwork(tab, {
        url: abs, method: opts.method || 'GET', status: result.status,
        type: type, size: 0, timeMs: Math.max(0, nowMs() - started),
        redirect: resolveRelative(abs, result.redirect)
      });
      abs = resolveRelative(abs, result.redirect);
      result = resolveResource(abs, opts);
      redirects += 1;
    }
    recordNetwork(tab, {
      url: abs,
      method: opts.method || 'GET',
      status: result.status,
      type: type,
      size: byteLength(result.body || ''),
      timeMs: Math.max(0, nowMs() - started),
      contentType: result.contentType,
      requestBody: opts.body || undefined
    });
    result.finalURL = abs;
    return result;
  }

  /* ================================================================
   * 九、每 origin 的 localStorage / sessionStorage / cookie
   * ================================================================ */

  var localStores = {};    // origin -> {key: string}
  var sessionStores = {};  // origin -> {key: string}
  var cookieJars = {};     // origin -> {name: {value, expires, path}}

  function loadLocalStore(origin) {
    if (localStores[origin]) return localStores[origin];
    var saved = kvGet('ls:' + origin, {});
    localStores[origin] = isObj(saved) ? saved : {};
    return localStores[origin];
  }
  function persistLocalStore(origin) {
    kvSet('ls:' + origin, localStores[origin] || {});
  }

  function makeWebStorage(backing, onChange) {
    var storage = {
      getItem: function (key) {
        key = str(key);
        return Object.prototype.hasOwnProperty.call(backing, key)
          ? backing[key] : null;
      },
      setItem: function (key, value) {
        backing[str(key)] = str(value);
        if (onChange) onChange();
      },
      removeItem: function (key) {
        delete backing[str(key)];
        if (onChange) onChange();
      },
      clear: function () {
        Object.keys(backing).forEach(function (k) { delete backing[k]; });
        if (onChange) onChange();
      },
      key: function (index) {
        var keys = Object.keys(backing);
        return index >= 0 && index < keys.length ? keys[index] : null;
      }
    };
    Object.defineProperty(storage, 'length', {
      get: function () { return Object.keys(backing).length; }
    });
    return storage;
  }

  function localStorageFor(origin) {
    var backing = loadLocalStore(origin);
    return makeWebStorage(backing, function () { persistLocalStore(origin); });
  }
  function sessionStorageFor(origin) {
    if (!sessionStores[origin]) sessionStores[origin] = {};
    return makeWebStorage(sessionStores[origin], null);
  }

  function cookieJarFor(origin) {
    if (!cookieJars[origin]) {
      var saved = kvGet('cookies:' + origin, {});
      cookieJars[origin] = isObj(saved) ? saved : {};
    }
    return cookieJars[origin];
  }
  function readCookies(origin, path) {
    var jar = cookieJarFor(origin);
    var now = nowMs();
    var pairs = [];
    Object.keys(jar).forEach(function (name) {
      var c = jar[name];
      if (c.expires && c.expires < now) { delete jar[name]; return; }
      if (c.path && path && path.indexOf(c.path) !== 0) return;
      pairs.push(name + '=' + c.value);
    });
    return pairs.join('; ');
  }
  function writeCookie(origin, cookieString, currentPath) {
    var parts = str(cookieString).split(';');
    var first = trim(parts[0]);
    var eq = first.indexOf('=');
    if (eq < 0) return;
    var name = trim(first.slice(0, eq));
    var value = trim(first.slice(eq + 1));
    var jar = cookieJarFor(origin);
    var entry = { value: value, path: '/', expires: 0 };
    for (var i = 1; i < parts.length; i++) {
      var p = trim(parts[i]);
      var peq = p.indexOf('=');
      var pk = (peq < 0 ? p : p.slice(0, peq)).toLowerCase();
      var pv = peq < 0 ? '' : p.slice(peq + 1);
      if (pk === 'path') entry.path = pv || '/';
      else if (pk === 'max-age') {
        var secs = parseInt(pv, 10);
        if (!isNaN(secs)) entry.expires = nowMs() + secs * 1000;
      } else if (pk === 'expires') {
        var t = Date.parse(pv);
        if (!isNaN(t)) entry.expires = t;
      }
    }
    if (entry.expires && entry.expires < nowMs()) delete jar[name];
    else jar[name] = entry;
    kvSet('cookies:' + origin, jar);
    void currentPath;
  }
  function clearCookies(origin) {
    if (origin) {
      cookieJars[origin] = {};
      kvSet('cookies:' + origin, {});
    } else {
      cookieJars = {};
    }
  }

  /* ================================================================
   * 十、fetch / XMLHttpRequest / Image / FormData / URL 類別
   * 全部從 B.pages 語料庫回應，不真的連外網。
   * ================================================================ */

  function Headers(init) {
    this._map = {};
    var self = this;
    if (isObj(init)) {
      Object.keys(init).forEach(function (k) { self.set(k, init[k]); });
    }
  }
  Headers.prototype.get = function (name) {
    var v = this._map[str(name).toLowerCase()];
    return v === undefined ? null : v;
  };
  Headers.prototype.set = function (name, value) {
    this._map[str(name).toLowerCase()] = str(value);
  };
  Headers.prototype.append = function (name, value) {
    var k = str(name).toLowerCase();
    this._map[k] = this._map[k] ? this._map[k] + ', ' + str(value) : str(value);
  };
  Headers.prototype.has = function (name) {
    return this.get(name) !== null;
  };
  Headers.prototype.delete = function (name) {
    delete this._map[str(name).toLowerCase()];
  };
  Headers.prototype.forEach = function (cb) {
    var self = this;
    Object.keys(this._map).forEach(function (k) { cb(self._map[k], k, self); });
  };

  function makeResponse(tab, result, requestURL) {
    var body = result.body || '';
    var headers = new Headers(result.headers || {});
    if (!headers.has('content-type')) headers.set('content-type', result.contentType);
    var consumed = false;
    var response = {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      statusText: statusText(result.status),
      url: result.finalURL || requestURL,
      redirected: !!(result.finalURL && result.finalURL !== requestURL),
      headers: headers,
      bodyUsed: false,
      text: function () {
        consumed = true;
        response.bodyUsed = true;
        return Promise.resolve(body);
      },
      json: function () {
        consumed = true;
        response.bodyUsed = true;
        try { return Promise.resolve(JSON.parse(body)); }
        catch (e) { return Promise.reject(new SyntaxError('回應不是有效的 JSON：' + e.message)); }
      },
      arrayBuffer: function () {
        consumed = true;
        var buf = new ArrayBuffer(byteLength(body));
        var view = new Uint8Array(buf);
        for (var i = 0; i < body.length && i < view.length; i++) {
          view[i] = body.charCodeAt(i) & 0xff;
        }
        return Promise.resolve(buf);
      },
      blob: function () {
        return Promise.resolve(new BlobLite([body], { type: result.contentType }));
      },
      clone: function () {
        if (consumed) throw new TypeError('回應內容已被讀取，無法複製');
        return makeResponse(tab, result, requestURL);
      }
    };
    return response;
  }

  function pageFetch(tab, input, init) {
    init = init || {};
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var method = str(init.method || (input && input.method) || 'GET').toUpperCase();
    var body = init.body !== undefined ? str(init.body) : undefined;
    return new Promise(function (resolve, reject) {
      // 讓 fetch 保持非同步語意，頁面程式的 .then 順序才正確。
      hostTimer(function () {
        if (tab._destroyed) {
          reject(new TypeError('分頁已關閉，請求取消'));
          return;
        }
        try {
          var result = fetchResource(tab, url, 'fetch', {
            method: method, body: body, headers: init.headers
          });
          resolve(makeResponse(tab, result, resolveRelative(tab.url, url)));
        } catch (err) {
          reject(new TypeError('網路請求失敗：' + errText(err)));
        }
      }, 0);
    });
  }

  function makeXHRClass(tab) {
    function XMLHttpRequest() {
      this.readyState = 0;
      this.status = 0;
      this.statusText = '';
      this.responseText = '';
      this.response = '';
      this.responseType = '';
      this.responseURL = '';
      this.timeout = 0;
      this.withCredentials = false;
      this._method = 'GET';
      this._url = '';
      this._async = true;
      this._headers = {};
      this._responseHeaders = {};
      this._aborted = false;
      this.onreadystatechange = null;
      this.onload = null;
      this.onerror = null;
      this.onabort = null;
      this.ontimeout = null;
      this.onprogress = null;
      this._listeners = {};
    }
    XMLHttpRequest.UNSENT = 0;
    XMLHttpRequest.OPENED = 1;
    XMLHttpRequest.HEADERS_RECEIVED = 2;
    XMLHttpRequest.LOADING = 3;
    XMLHttpRequest.DONE = 4;
    XMLHttpRequest.prototype.addEventListener = function (type, fn) {
      (this._listeners[type] = this._listeners[type] || []).push(fn);
    };
    XMLHttpRequest.prototype.removeEventListener = function (type, fn) {
      var list = this._listeners[type] || [];
      var i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    };
    XMLHttpRequest.prototype._fire = function (type) {
      var ev = makeEvent(type, { target: this });
      ev.target = this;
      var handler = this['on' + type];
      if (isFn(handler)) {
        try { handler.call(this, ev); }
        catch (err) { logPageError(tab, err, 'XHR on' + type); }
      }
      (this._listeners[type] || []).slice().forEach(function (fn) {
        try { fn.call(this, ev); }
        catch (err) { logPageError(tab, err, 'XHR ' + type); }
      }, this);
    };
    XMLHttpRequest.prototype.open = function (method, url, async) {
      this._method = str(method || 'GET').toUpperCase();
      this._url = str(url);
      this._async = async !== false;
      this.readyState = 1;
      this._fire('readystatechange');
    };
    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      this._headers[str(name)] = str(value);
    };
    XMLHttpRequest.prototype.getResponseHeader = function (name) {
      var v = this._responseHeaders[str(name).toLowerCase()];
      return v === undefined ? null : v;
    };
    XMLHttpRequest.prototype.getAllResponseHeaders = function () {
      var self = this;
      return Object.keys(this._responseHeaders).map(function (k) {
        return k + ': ' + self._responseHeaders[k];
      }).join('\r\n');
    };
    XMLHttpRequest.prototype.abort = function () {
      this._aborted = true;
      this.readyState = 4;
      this._fire('abort');
      this._fire('readystatechange');
    };
    XMLHttpRequest.prototype.send = function (body) {
      var self = this;
      var run = function () {
        if (self._aborted) return;
        var result;
        try {
          result = fetchResource(tab, self._url, 'xhr', {
            method: self._method,
            body: body === undefined || body === null ? undefined : str(body),
            headers: self._headers
          });
        } catch (err) {
          self.status = 0;
          self.readyState = 4;
          self._fire('error');
          self._fire('readystatechange');
          return;
        }
        self.status = result.status;
        self.statusText = statusText(result.status);
        self.responseURL = result.finalURL || self._url;
        self._responseHeaders = { 'content-type': result.contentType };
        Object.keys(result.headers || {}).forEach(function (k) {
          self._responseHeaders[k.toLowerCase()] = result.headers[k];
        });
        self.readyState = 2;
        self._fire('readystatechange');
        self.readyState = 3;
        self._fire('readystatechange');
        if (isFn(self.onprogress)) {
          self._fire('progress');
        }
        self.responseText = result.body || '';
        if (self.responseType === 'json') {
          try { self.response = JSON.parse(self.responseText); }
          catch (e) { self.response = null; }
        } else {
          self.response = self.responseText;
        }
        self.readyState = 4;
        self._fire('readystatechange');
        self._fire('load');
        self._fire('loadend');
      };
      if (this._async) hostTimer(run, 0);
      else run();
    };
    return XMLHttpRequest;
  }

  function BlobLite(parts, opts) {
    this._parts = (parts || []).map(str);
    this.type = (opts && opts.type) || '';
    this.size = byteLength(this._parts.join(''));
  }
  BlobLite.prototype.text = function () {
    return Promise.resolve(this._parts.join(''));
  };
  BlobLite.prototype.arrayBuffer = function () {
    var body = this._parts.join('');
    var buf = new ArrayBuffer(byteLength(body));
    var view = new Uint8Array(buf);
    for (var i = 0; i < body.length && i < view.length; i++) {
      view[i] = body.charCodeAt(i) & 0xff;
    }
    return Promise.resolve(buf);
  };
  BlobLite.prototype.slice = function (start, end, type) {
    return new BlobLite([this._parts.join('').slice(start, end)], { type: type || this.type });
  };

  function FormDataLite(form) {
    this._pairs = [];
    if (form) {
      var self = this;
      collectFormPairs(form, null).forEach(function (p) {
        self.append(p[0], p[1]);
      });
    }
  }
  FormDataLite.prototype.append = function (name, value) {
    this._pairs.push([str(name), str(value)]);
  };
  FormDataLite.prototype.set = function (name, value) {
    this.delete(name);
    this.append(name, value);
  };
  FormDataLite.prototype.get = function (name) {
    for (var i = 0; i < this._pairs.length; i++) {
      if (this._pairs[i][0] === name) return this._pairs[i][1];
    }
    return null;
  };
  FormDataLite.prototype.getAll = function (name) {
    return this._pairs.filter(function (p) { return p[0] === name; })
      .map(function (p) { return p[1]; });
  };
  FormDataLite.prototype.has = function (name) { return this.get(name) !== null; };
  FormDataLite.prototype.delete = function (name) {
    this._pairs = this._pairs.filter(function (p) { return p[0] !== name; });
  };
  FormDataLite.prototype.entries = function () { return this._pairs.slice(); };
  FormDataLite.prototype.keys = function () {
    return this._pairs.map(function (p) { return p[0]; });
  };
  FormDataLite.prototype.values = function () {
    return this._pairs.map(function (p) { return p[1]; });
  };
  FormDataLite.prototype.forEach = function (cb) {
    this._pairs.forEach(function (p) { cb(p[1], p[0]); });
  };
  FormDataLite.prototype.toString = function () {
    return buildQuery(this._pairs);
  };

  // 頁面裡的 URL 建構子（近似 WHATWG URL）。
  function URLLite(input, base) {
    var parsed = parseURL(str(input), base ? str(base) : undefined);
    this.href = parsed.href;
    this.protocol = parsed.protocol;
    this.host = parsed.host;
    this.hostname = parsed.hostname;
    this.port = parsed.port;
    this.pathname = parsed.pathname;
    this.search = parsed.search;
    this.hash = parsed.hash;
    this.origin = parsed.origin;
    this.searchParams = parsed.searchParams;
  }
  URLLite.prototype.toString = function () { return this.href; };
  URLLite.prototype.toJSON = function () { return this.href; };

  function makeImageClass(tab) {
    function Image(width, height) {
      this.width = width || 0;
      this.height = height || 0;
      this.naturalWidth = 0;
      this.naturalHeight = 0;
      this.complete = false;
      this.onload = null;
      this.onerror = null;
      this.alt = '';
      this._src = '';
      this._listeners = {};
    }
    Image.prototype.addEventListener = function (type, fn) {
      (this._listeners[type] = this._listeners[type] || []).push(fn);
    };
    Object.defineProperty(Image.prototype, 'src', {
      get: function () { return this._src; },
      set: function (value) {
        var self = this;
        this._src = str(value);
        this.complete = false;
        hostTimer(function () {
          var result = fetchResource(tab, self._src, 'image', {});
          self.complete = true;
          if (result.status >= 200 && result.status < 300) {
            // 語料庫圖片多半是 SVG/佔位圖，給一個合理預設尺寸。
            self.naturalWidth = self.width || 320;
            self.naturalHeight = self.height || 240;
            if (!self.width) self.width = self.naturalWidth;
            if (!self.height) self.height = self.naturalHeight;
            fireImageEvent(self, 'load');
          } else {
            fireImageEvent(self, 'error');
          }
        }, 0);
      }
    });
    function fireImageEvent(img, type) {
      var ev = makeEvent(type, { target: img });
      ev.target = img;
      var handler = img['on' + type];
      if (isFn(handler)) {
        try { handler.call(img, ev); }
        catch (err) { logPageError(tab, err, 'Image on' + type); }
      }
      (img._listeners[type] || []).slice().forEach(function (fn) {
        try { fn.call(img, ev); }
        catch (err) { logPageError(tab, err, 'Image ' + type); }
      });
    }
    return Image;
  }

  /* ================================================================
   * 十一、頁面 script 執行
   * 優先 B.js.run；缺席時用 with+eval 的近似 runner（語料庫頁面可信）。
   * ================================================================ */

  var fallbackRunner = null;
  function runScriptCode(tab, code, globalObj, filename) {
    if (B.js && isFn(B.js.run)) {
      var result = B.js.run(code, globalObj, { filename: filename || tab.url });
      if (result && typeof result === 'object' && 'ok' in result) {
        if (result.ok) return result.value;
        throw result.error || new Error('頁面 script 執行失敗');
      }
      return result;
    }
    if (!fallbackRunner) {
      // 非 strict 的 Function 才能用 with；這是刻意的近似實作。
      fallbackRunner = new Function('g', 'code',
        'with (g) { return eval(code); }');
    }
    return fallbackRunner(globalObj, code);
  }

  function createPageGlobal(tab, doc, url) {
    var parsed = parseURL(url);
    var origin = parsed.origin;
    var extras = {};
    var globalObj;
    if (B.js && isFn(B.js.createGlobal)) {
      try { globalObj = B.js.createGlobal(extras); } catch (e) { globalObj = null; }
    }
    if (!isObj(globalObj)) globalObj = {};

    var g = globalObj;
    g.window = g;
    g.self = g;
    g.top = g;
    g.parent = g;
    g.frames = g;
    g.document = doc;
    g.name = tab._windowName || '';
    g.closed = false;
    g.isSecureContext = parsed.scheme === 'kavalan' || parsed.scheme === 'https';
    g.origin = origin;

    /* ---- location ---- */
    var location = {
      get href() { return tab.url; },
      set href(value) { tab.navigate(str(value)); },
      get protocol() { return parseURL(tab.url).protocol; },
      get host() { return parseURL(tab.url).host; },
      get hostname() { return parseURL(tab.url).hostname; },
      get port() { return parseURL(tab.url).port; },
      get pathname() { return parseURL(tab.url).pathname; },
      get search() { return parseURL(tab.url).search; },
      get hash() { return parseURL(tab.url).hash; },
      set hash(value) {
        var v = str(value);
        if (v && v.charAt(0) !== '#') v = '#' + v;
        tab.navigate(tab.url.split('#')[0] + v);
      },
      get origin() { return parseURL(tab.url).origin; },
      assign: function (value) { tab.navigate(str(value)); },
      replace: function (value) { tab.navigate(str(value), { replace: true }); },
      reload: function () { tab.reload(); },
      toString: function () { return tab.url; }
    };
    g.location = location;

    /* ---- history ---- */
    g.history = {
      get length() { return tab.history.length; },
      state: null,
      back: function () { tab.back(); },
      forward: function () { tab.forward(); },
      go: function (delta) {
        delta = Number(delta) || 0;
        if (delta === 0) { tab.reload(); return; }
        var target = tab.historyIndex + delta;
        if (target >= 0 && target < tab.history.length) {
          tab._goToHistoryIndex(target);
        }
      },
      pushState: function (state, title, stateUrl) {
        g.history.state = state;
        if (stateUrl) {
          var abs = resolveRelative(tab.url, str(stateUrl));
          tab.url = abs;
          tab.history = tab.history.slice(0, tab.historyIndex + 1);
          tab.history.push({ url: abs, title: tab.title, scrollY: tab.scrollY, state: state });
          tab.historyIndex = tab.history.length - 1;
          notify(tab, 'pushstate');
        }
        void title;
      },
      replaceState: function (state, title, stateUrl) {
        g.history.state = state;
        if (stateUrl) {
          var abs = resolveRelative(tab.url, str(stateUrl));
          tab.url = abs;
          if (tab.history[tab.historyIndex]) {
            tab.history[tab.historyIndex].url = abs;
            tab.history[tab.historyIndex].state = state;
          }
          notify(tab, 'replacestate');
        }
        void title;
      }
    };

    /* ---- navigator / screen ---- */
    var settings = store.getSettings();
    g.navigator = {
      userAgent: settings.userAgent || USER_AGENT,
      appName: 'WhiskyBoss Browser',
      appVersion: VERSION,
      language: settings.language || 'zh-TW',
      languages: [settings.language || 'zh-TW', 'zh', 'en'],
      platform: 'WhiskyBoss OS',
      vendor: 'WhiskyBoss',
      onLine: true,
      cookieEnabled: true,
      hardwareConcurrency: 4,
      maxTouchPoints: 0,
      doNotTrack: '1',
      clipboard: {
        writeText: function (text) {
          tab._clipboard = str(text);
          if (isFn(tab.onClipboardWrite)) tab.onClipboardWrite(tab._clipboard);
          return Promise.resolve();
        },
        readText: function () {
          return Promise.resolve(tab._clipboard || '');
        }
      },
      geolocation: {
        getCurrentPosition: function (success, error) {
          // 固定回報台北 101 附近，教學用近似值。
          if (isFn(success)) {
            hostTimer(function () {
              success({
                coords: {
                  latitude: 25.0339, longitude: 121.5645,
                  accuracy: 50, altitude: null, heading: null, speed: null
                },
                timestamp: nowMs()
              });
            }, 0);
          } else if (isFn(error)) {
            error({ code: 2, message: '定位不可用' });
          }
        },
        watchPosition: function (success) {
          g.navigator.geolocation.getCurrentPosition(success);
          return 1;
        },
        clearWatch: function () {}
      },
      vibrate: function () { return false; },
      sendBeacon: function (beaconUrl, data) {
        fetchResource(tab, str(beaconUrl), 'beacon', {
          method: 'POST', body: data === undefined ? undefined : str(data)
        });
        return true;
      }
    };
    g.screen = {
      width: 1920, height: 1080,
      availWidth: 1920, availHeight: 1040,
      colorDepth: 24, pixelDepth: 24,
      orientation: { type: 'landscape-primary', angle: 0 }
    };

    Object.defineProperty(g, 'innerWidth', {
      get: function () { return Math.round(tab.width / tab.zoom); },
      configurable: true
    });
    Object.defineProperty(g, 'innerHeight', {
      get: function () { return Math.round(tab.height / tab.zoom); },
      configurable: true
    });
    Object.defineProperty(g, 'outerWidth', {
      get: function () { return tab.width; }, configurable: true
    });
    Object.defineProperty(g, 'outerHeight', {
      get: function () { return tab.height; }, configurable: true
    });
    Object.defineProperty(g, 'devicePixelRatio', {
      get: function () { return tab.zoom; }, configurable: true
    });
    Object.defineProperty(g, 'scrollX', {
      get: function () { return tab.scrollX; }, configurable: true
    });
    Object.defineProperty(g, 'scrollY', {
      get: function () { return tab.scrollY; }, configurable: true
    });
    g.pageXOffset = 0;
    g.pageYOffset = 0;

    /* ---- 儲存 ---- */
    g.localStorage = localStorageFor(origin);
    g.sessionStorage = sessionStorageFor(origin);

    /* ---- console ---- */
    var consoleObj = {};
    ['log', 'info', 'warn', 'error', 'debug', 'trace'].forEach(function (level) {
      consoleObj[level] = function () {
        pushConsole(tab, level, Array.prototype.slice.call(arguments));
      };
    });
    consoleObj.clear = function () {
      tab.consoleLog.length = 0;
      notify(tab, 'console-clear');
    };
    consoleObj.assert = function (cond) {
      if (!cond) {
        pushConsole(tab, 'error',
          ['Assertion failed'].concat(Array.prototype.slice.call(arguments, 1)));
      }
    };
    consoleObj.count = function (label) {
      tab._consoleCounts = tab._consoleCounts || {};
      var key = str(label || 'default');
      tab._consoleCounts[key] = (tab._consoleCounts[key] || 0) + 1;
      pushConsole(tab, 'log', [key + ': ' + tab._consoleCounts[key]]);
    };
    consoleObj.time = function (label) {
      tab._consoleTimes = tab._consoleTimes || {};
      tab._consoleTimes[str(label || 'default')] = nowMs();
    };
    consoleObj.timeEnd = function (label) {
      var key = str(label || 'default');
      var started = tab._consoleTimes && tab._consoleTimes[key];
      pushConsole(tab, 'log',
        [key + ': ' + (started ? (nowMs() - started) : 0) + ' ms']);
    };
    consoleObj.table = function (data) {
      pushConsole(tab, 'log', [formatValue(data)]);
    };
    consoleObj.group = function () {
      pushConsole(tab, 'log', Array.prototype.slice.call(arguments));
    };
    consoleObj.groupEnd = function () {};
    g.console = consoleObj;

    /* ---- 計時器（per-tab 追蹤，導航時清除） ---- */
    g.setTimeout = function (fn, ms) {
      var args = Array.prototype.slice.call(arguments, 2);
      var id = hostTimer(function () {
        delete tab._timers[id];
        runTimerCallback(tab, fn, args, 'setTimeout');
      }, clamp(ms || 0, 0, 2147483647));
      tab._timers[id] = 'timeout';
      return id;
    };
    g.clearTimeout = function (id) {
      hostClearTimer(id);
      delete tab._timers[id];
    };
    g.setInterval = function (fn, ms) {
      var args = Array.prototype.slice.call(arguments, 2);
      var id = hostInterval(function () {
        runTimerCallback(tab, fn, args, 'setInterval');
      }, clamp(ms || 0, 1, 2147483647));
      tab._intervals[id] = 'interval';
      return id;
    };
    g.clearInterval = function (id) {
      hostClearInterval(id);
      delete tab._intervals[id];
    };
    g.requestAnimationFrame = function (cb) {
      var id = hostTimer(function () {
        delete tab._rafs[id];
        try { cb(nowMs() - tab._loadStartedAt); }
        catch (err) { logPageError(tab, err, 'requestAnimationFrame'); }
        notify(tab, 'raf');
      }, 16);
      tab._rafs[id] = 1;
      return id;
    };
    g.cancelAnimationFrame = function (id) {
      hostClearTimer(id);
      delete tab._rafs[id];
    };
    g.requestIdleCallback = function (cb) {
      return g.setTimeout(function () {
        cb({ didTimeout: false, timeRemaining: function () { return 10; } });
      }, 1);
    };
    g.cancelIdleCallback = function (id) { g.clearTimeout(id); };

    /* ---- 對話框 ---- */
    g.alert = function (message) {
      var text = str(message);
      pushConsole(tab, 'log', ['[alert] ' + text]);
      tab._dialogs.push({ kind: 'alert', message: text, time: nowMs() });
      if (isFn(tab.onAlert)) {
        try { tab.onAlert(text, tab); } catch (e) { /* 忽略 */ }
      }
    };
    g.confirm = function (message) {
      var text = str(message);
      tab._dialogs.push({ kind: 'confirm', message: text, time: nowMs() });
      if (isFn(tab.onConfirm)) {
        try { return !!tab.onConfirm(text, tab); } catch (e) { return true; }
      }
      return true;
    };
    g.prompt = function (message, defaultValue) {
      var text = str(message);
      tab._dialogs.push({ kind: 'prompt', message: text, time: nowMs() });
      if (isFn(tab.onPrompt)) {
        try {
          var v = tab.onPrompt(text, str(defaultValue || ''), tab);
          return v === null || v === undefined ? null : str(v);
        } catch (e) { return str(defaultValue || ''); }
      }
      return str(defaultValue || '');
    };

    /* ---- 網路與資源 ---- */
    g.fetch = function (input, init) { return pageFetch(tab, input, init); };
    g.XMLHttpRequest = makeXHRClass(tab);
    g.Image = makeImageClass(tab);
    g.FormData = FormDataLite;
    g.Headers = Headers;
    g.Blob = BlobLite;
    g.URL = URLLite;
    g.URLSearchParams = SearchParams;
    g.FileReader = function () {
      this.result = null;
      this.onload = null;
      this.onerror = null;
      this.readAsText = function (blob) {
        var self = this;
        hostTimer(function () {
          self.result = blob && blob._parts ? blob._parts.join('') : '';
          if (isFn(self.onload)) self.onload({ target: self });
        }, 0);
      };
      this.readAsDataURL = function (blob) {
        var self = this;
        hostTimer(function () {
          var text = blob && blob._parts ? blob._parts.join('') : '';
          self.result = 'data:' + ((blob && blob.type) || 'text/plain') +
            ';base64,' + base64Encode(text);
          if (isFn(self.onload)) self.onload({ target: self });
        }, 0);
      };
    };

    /* ---- 事件類別 ---- */
    function EventCtor(type, opts) {
      var ev = makeEvent(str(type), opts || {});
      Object.keys(ev).forEach(function (k) { this[k] = ev[k]; }, this);
    }
    g.Event = EventCtor;
    g.CustomEvent = function (type, opts) {
      EventCtor.call(this, type, opts);
      this.detail = opts && opts.detail !== undefined ? opts.detail : null;
    };
    g.MouseEvent = function (type, opts) {
      EventCtor.call(this, type, opts);
      opts = opts || {};
      this.clientX = opts.clientX || 0;
      this.clientY = opts.clientY || 0;
      this.button = opts.button || 0;
    };
    g.KeyboardEvent = function (type, opts) {
      EventCtor.call(this, type, opts);
      opts = opts || {};
      this.key = opts.key || '';
      this.code = opts.code || '';
      this.ctrlKey = !!opts.ctrlKey;
      this.shiftKey = !!opts.shiftKey;
      this.altKey = !!opts.altKey;
      this.metaKey = !!opts.metaKey;
    };
    g.InputEvent = g.Event;
    g.FocusEvent = g.Event;

    /* ---- 樣式與媒體查詢 ---- */
    g.getComputedStyle = function (el) {
      var computed = (el && el._computed) || {};
      var style = {};
      Object.keys(computed).forEach(function (k) { style[k] = computed[k]; });
      style.getPropertyValue = function (name) {
        var camel = str(name).replace(/-([a-z])/g, function (m, c) {
          return c.toUpperCase();
        });
        return str(computed[camel] !== undefined ? computed[camel]
          : (computed[name] !== undefined ? computed[name] : ''));
      };
      return style;
    };
    g.matchMedia = function (query) {
      var q = str(query);
      var matches = false;
      var vw = tab.width / tab.zoom;
      var minW = /min-width:\s*(\d+)px/.exec(q);
      var maxW = /max-width:\s*(\d+)px/.exec(q);
      if (minW) matches = vw >= Number(minW[1]);
      else if (maxW) matches = vw <= Number(maxW[1]);
      else if (/prefers-color-scheme:\s*dark/.test(q)) matches = false;
      else if (/prefers-reduced-motion/.test(q)) matches = false;
      else if (/orientation:\s*landscape/.test(q)) matches = tab.width >= tab.height;
      else if (/orientation:\s*portrait/.test(q)) matches = tab.height > tab.width;
      return {
        matches: matches, media: q,
        addEventListener: function () {}, removeEventListener: function () {},
        addListener: function () {}, removeListener: function () {}
      };
    };

    /* ---- 捲動 ---- */
    g.scrollTo = function (x, y) {
      if (isObj(x)) tab.scrollTo(x.left || 0, x.top || 0);
      else tab.scrollTo(x || 0, y || 0);
    };
    g.scrollBy = function (x, y) {
      if (isObj(x)) tab.scrollBy(x.left || 0, x.top || 0);
      else tab.scrollBy(x || 0, y || 0);
    };
    g.scroll = g.scrollTo;

    /* ---- window 事件 ---- */
    g.addEventListener = function (type, fn) {
      if (!isFn(fn)) return;
      (tab._windowListeners[type] = tab._windowListeners[type] || []).push(fn);
    };
    g.removeEventListener = function (type, fn) {
      var list = tab._windowListeners[type] || [];
      var i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    };
    g.dispatchEvent = function (ev) {
      if (!ev || !ev.type) return true;
      if (!isFn(ev.preventDefault)) {
        var wrapped = makeEvent(ev.type, ev);
        ev = wrapped;
      }
      return dispatchTo(tab, doc, ev);
    };

    /* ---- 其他常用全域 ---- */
    g.open = function (openUrl, target, features) {
      void features;
      var abs = openUrl ? resolveRelative(tab.url, str(openUrl)) : 'about:blank';
      if (target && target !== '_self' && isFn(tab.onOpenTab)) {
        tab.onOpenTab(abs, { from: tab, target: str(target) });
        return null;
      }
      tab.navigate(abs);
      return g;
    };
    g.close = function () {
      if (isFn(tab.onCloseRequest)) tab.onCloseRequest(tab);
    };
    g.print = function () {
      pushConsole(tab, 'log', ['[列印] 已送出列印請求（模擬）']);
      if (isFn(tab.onPrint)) tab.onPrint(tab);
    };
    g.postMessage = function (message) {
      hostTimer(function () {
        dispatchTo(tab, doc, makeEvent('message', {
          data: message, origin: origin, source: g
        }));
      }, 0);
    };
    g.btoa = function (s) { return base64Encode(s); };
    g.atob = function (s) { return base64Decode(s); };
    g.encodeURIComponent = encodeURIComponent;
    g.decodeURIComponent = decodeURIComponent;
    g.encodeURI = encodeURI;
    g.decodeURI = decodeURI;
    g.performance = {
      timeOrigin: tab._loadStartedAt,
      now: function () { return nowMs() - tab._loadStartedAt; },
      mark: function () {}, measure: function () {},
      getEntriesByType: function () { return []; }
    };
    g.crypto = {
      getRandomValues: function (arr) {
        for (var i = 0; i < arr.length; i++) {
          arr[i] = Math.floor(Math.random() * 256);
        }
        return arr;
      },
      randomUUID: function () {
        return uid('uuid') + '-' + uid('x');
      }
    };
    g.getSelection = function () { return selectionObject(tab); };
    g.MutationObserver = function (cb) {
      this._cb = cb;
      this.observe = function () {};
      this.disconnect = function () {};
      this.takeRecords = function () { return []; };
    };
    g.IntersectionObserver = function (cb) {
      this._cb = cb;
      this.observe = function (el) {
        hostTimer(function () {
          cb([{ target: el, isIntersecting: true, intersectionRatio: 1 }]);
        }, 0);
      };
      this.unobserve = function () {};
      this.disconnect = function () {};
    };
    g.ResizeObserver = function (cb) {
      this._cb = cb;
      this.observe = function () {};
      this.unobserve = function () {};
      this.disconnect = function () {};
    };
    g.CustomElementRegistry = undefined;
    g.customElements = {
      define: function () {}, get: function () { return undefined; },
      whenDefined: function () { return Promise.resolve(); }
    };
    g.HTMLElement = function () {};
    g.Element = function () {};
    g.Node = {
      ELEMENT_NODE: 1, TEXT_NODE: 3, COMMENT_NODE: 8, DOCUMENT_NODE: 9
    };
    g.queueMicrotask = function (cb) {
      Promise.resolve().then(function () {
        try { cb(); } catch (err) { logPageError(tab, err, 'queueMicrotask'); }
      });
    };

    // 文件層級補強：cookie / location / readyState / title 同步
    augmentDocument(tab, doc, g, location, origin);
    return g;
  }

  function runTimerCallback(tab, fn, args, where) {
    if (tab._destroyed) return;
    try {
      if (typeof fn === 'string') runScriptCode(tab, fn, tab._global, where);
      else if (isFn(fn)) fn.apply(tab._global, args);
    } catch (err) {
      logPageError(tab, err, where);
    }
    scheduleRelayout(tab, 'timer');
  }

  function augmentDocument(tab, doc, g, location, origin) {
    if (!doc) return;
    try { doc.location = location; } catch (e) { /* 唯讀就跳過 */ }
    try { doc.URL = tab.url; } catch (e) { /* 跳過 */ }
    try { doc.documentURI = tab.url; } catch (e) { /* 跳過 */ }
    try { doc.referrer = tab._referrer || ''; } catch (e) { /* 跳過 */ }
    try { doc.domain = parseURL(tab.url).hostname; } catch (e) { /* 跳過 */ }
    try { doc.hidden = false; doc.visibilityState = 'visible'; } catch (e) { /* 跳過 */ }
    try { doc.defaultView = g; } catch (e) { /* 跳過 */ }
    try {
      Object.defineProperty(doc, 'cookie', {
        get: function () {
          return readCookies(origin, parseURL(tab.url).path);
        },
        set: function (value) {
          writeCookie(origin, value, parseURL(tab.url).path);
        },
        configurable: true
      });
    } catch (e) { /* 已有 cookie 實作就沿用 */ }
    // document.title 與分頁標題雙向同步（若可定義）。
    try {
      var titleEl = firstByTag(doc, 'title');
      var current = titleEl ? trim(textOf(titleEl)) : (doc.title || '');
      Object.defineProperty(doc, 'title', {
        get: function () {
          var el = firstByTag(doc, 'title');
          return el ? trim(textOf(el)) : current;
        },
        set: function (value) {
          current = str(value);
          var el = firstByTag(doc, 'title');
          if (el) setTextContent(el, current);
          tab.title = current || tab.title;
          notify(tab, 'title');
        },
        configurable: true
      });
    } catch (e) { /* 沿用既有 title */ }
    if (!doc.activeElement) {
      try { doc.activeElement = bodyOf(doc); } catch (e) { /* 跳過 */ }
    }
    // 常用查詢方法的補強（B.dom 若已提供就不覆蓋）。
    if (!isFn(doc.getElementById)) {
      doc.getElementById = function (id) { return byId(doc, id); };
    }
    if (!isFn(doc.querySelectorAll)) {
      doc.querySelectorAll = function (sel) { return queryAllLite(doc, sel); };
    }
    if (!isFn(doc.querySelector)) {
      doc.querySelector = function (sel) {
        return queryAllLite(doc, sel)[0] || null;
      };
    }
    if (!isFn(doc.getElementsByTagName)) {
      doc.getElementsByTagName = function (tag) { return byTag(doc, tag); };
    }
    if (!isFn(doc.getElementsByClassName)) {
      doc.getElementsByClassName = function (cls) {
        var wanted = str(cls).split(/\s+/).filter(Boolean);
        return findAll(doc, function (n) {
          if (!isElement(n)) return false;
          var classes = str(attr(n, 'class') || '').split(/\s+/);
          return wanted.every(function (c) { return classes.indexOf(c) >= 0; });
        });
      };
    }
    if (!isFn(doc.createElement) && B.dom && isFn(B.dom.createElement)) {
      doc.createElement = function (tag) { return B.dom.createElement(tag, doc); };
    }
  }

  function selectionObject(tab) {
    var sel = tab._selection || {};
    return {
      anchorNode: sel.anchorNode || null,
      anchorOffset: sel.anchorOffset || 0,
      focusNode: sel.focusNode || null,
      focusOffset: sel.focusOffset || 0,
      isCollapsed: !sel.text,
      rangeCount: sel.text ? 1 : 0,
      toString: function () { return sel.text || ''; },
      removeAllRanges: function () { tab.clearSelection(); },
      selectAllChildren: function (node) {
        tab._selection = {
          anchorNode: node, anchorOffset: 0,
          focusNode: node, focusOffset: textOf(node).length,
          text: textOf(node)
        };
      }
    };
  }

  /* ================================================================
   * 十二、樣式計算、版面配置與重新排版
   * ================================================================ */

  function collectStyleSheets(tab, doc) {
    var sheets = [];
    var nodes = findAll(doc, function (n) {
      var t = tagOf(n);
      return t === 'STYLE' || t === 'LINK';
    });
    nodes.forEach(function (node) {
      if (tagOf(node) === 'STYLE') {
        var css = textOf(node);
        if (trim(css)) sheets.push({ css: css, href: null, node: node });
        return;
      }
      var rel = str(attr(node, 'rel') || '').toLowerCase();
      if (rel.indexOf('stylesheet') < 0) return;
      var href = attr(node, 'href');
      if (!href) return;
      var result = fetchResource(tab, href, 'stylesheet', {});
      if (result.status >= 200 && result.status < 400) {
        sheets.push({ css: result.body, href: result.finalURL, node: node });
      } else {
        pushConsole(tab, 'warn',
          ['樣式表載入失敗（' + result.status + '）：' + href]);
      }
    });
    return sheets;
  }

  // :visited 比對的是 href 原文；把歷史網址的常見寫法都放進集合。
  function visitedHrefSet(tab) {
    var set = new Set();
    store.getHistory().forEach(function (h) {
      set.add(h.url);
      var u = parseURL(h.url);
      set.add(u.path + u.search);
      set.add(u.host + u.path + u.search);
      if (u.path.slice(-1) === '/') set.add(u.path.slice(0, -1));
    });
    void tab;
    return set;
  }

  function computeStyles(tab) {
    if (!tab.doc) return;
    if (!(B.css && isFn(B.css.computeStyles))) return;
    var state = {
      hover: tab._hoverEl || null,
      focus: tab.doc.activeElement || null,
      active: tab._activeEl || null,
      visited: visitedHrefSet(tab),
      targetId: parseURL(tab.url).hash
        ? safeDecode(parseURL(tab.url).hash.slice(1)) : null,
      isVisited: function (href) {
        return store.getHistory().some(function (h) {
          return h.url === resolveRelative(tab.url, href);
        });
      }
    };
    var opts = {
      viewportWidth: tab.width / tab.zoom,
      viewportHeight: tab.height / tab.zoom,
      state: state,
      // B.css 會自行蒐集文件內的 <style>；extraSheets 只補外部 <link>。
      extraSheets: tab._styleSheets
        .filter(function (s) { return !!s.href; })
        .map(function (s) { return s.css; })
    };
    try {
      B.css.computeStyles(tab.doc, opts);
    } catch (err) {
      // 形狀不合時退而求其次：extraSheets 改傳物件陣列再試一次。
      try {
        opts.extraSheets = tab._styleSheets
          .filter(function (s) { return !!s.href; });
        B.css.computeStyles(tab.doc, opts);
      } catch (err2) {
        logPageError(tab, err2, 'CSS 樣式計算');
      }
    }
  }

  function layoutDocument(tab) {
    if (!tab.doc) { tab.rootBox = null; return; }
    if (B.layout && isFn(B.layout.layout)) {
      try {
        tab.rootBox = B.layout.layout(tab.doc, tab.width / tab.zoom, {
          viewportHeight: tab.height / tab.zoom,
          zoom: tab.zoom
        });
      } catch (err) {
        logPageError(tab, err, '版面配置');
        tab.rootBox = null;
      }
    } else {
      tab.rootBox = buildFallbackBoxes(tab);
    }
    clampScroll(tab);
  }

  // B.layout 缺席時：把文件攤平成一串文字行盒子，至少能讀、能點連結。
  function buildFallbackBoxes(tab) {
    var width = tab.width / tab.zoom;
    var y = 0;
    var boxes = [];
    var body = bodyOf(tab.doc);
    var blocks = [];
    collectTextBlocks(body, blocks);
    blocks.forEach(function (block) {
      var lineHeight = block.heading ? 34 : 22;
      var lines = wrapText(block.text, Math.max(20, Math.floor(width / 9)));
      lines.forEach(function (line, i) {
        boxes.push({
          x: 16, y: y, width: width - 32, height: lineHeight,
          node: block.node, element: block.node,
          text: line, fontSize: block.heading ? 24 : 16,
          heading: block.heading, firstLine: i === 0
        });
        y += lineHeight;
      });
      y += 8;
    });
    if (tab.doc) tab.doc._layoutHeight = y + 24;
    return {
      x: 0, y: 0, width: width, height: y + 24,
      node: body, element: body, children: boxes, fallback: true
    };
  }

  function collectTextBlocks(node, out) {
    if (!node) return;
    var tag = tagOf(node);
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'HEAD' ||
        tag === 'TITLE' || tag === 'META' || tag === 'LINK') return;
    var blockTags = {
      P: 1, DIV: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1,
      LI: 1, TR: 1, BLOCKQUOTE: 1, PRE: 1, SECTION: 1, ARTICLE: 1,
      HEADER: 1, FOOTER: 1, MAIN: 1, TD: 1, TH: 1, BUTTON: 1,
      LABEL: 1, FIGCAPTION: 1, SUMMARY: 1
    };
    var kids = childrenOf(node);
    var hasBlockChild = kids.some(function (k) { return blockTags[tagOf(k)]; });
    if (blockTags[tag] && !hasBlockChild) {
      var text = trim(textOf(node).replace(/\s+/g, ' '));
      if (text) {
        out.push({
          node: node, text: text,
          heading: /^H[1-3]$/.test(tag)
        });
      }
      return;
    }
    if (tag === 'IMG') {
      out.push({
        node: node,
        text: '🖼 ' + (attr(node, 'alt') || attr(node, 'src') || '圖片'),
        heading: false
      });
      return;
    }
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      out.push({
        node: node,
        text: '[' + (elementValue(node) || attr(node, 'placeholder') || tag.toLowerCase()) + ']',
        heading: false
      });
      return;
    }
    kids.forEach(function (k) { collectTextBlocks(k, out); });
    if (isTextNode(node)) {
      var t = trim(textOf(node));
      if (t) out.push({ node: parentOf(node) || node, text: t, heading: false });
    }
  }

  function wrapText(text, maxChars) {
    var lines = [];
    var rest = str(text);
    while (rest.length > maxChars) {
      var cut = rest.lastIndexOf(' ', maxChars);
      if (cut < maxChars * 0.4) cut = maxChars;
      lines.push(rest.slice(0, cut));
      rest = trim(rest.slice(cut));
    }
    if (rest) lines.push(rest);
    return lines.length ? lines : [''];
  }

  function documentHeight(tab) {
    if (tab.doc && typeof tab.doc._layoutHeight === 'number') {
      return tab.doc._layoutHeight;
    }
    if (tab.rootBox && typeof tab.rootBox.height === 'number') {
      return tab.rootBox.height;
    }
    return tab.height / tab.zoom;
  }
  function documentWidth(tab) {
    if (tab.rootBox && typeof tab.rootBox.width === 'number') {
      return Math.max(tab.rootBox.width, tab.width / tab.zoom);
    }
    return tab.width / tab.zoom;
  }

  function clampScroll(tab) {
    var maxY = Math.max(0, documentHeight(tab) - tab.height / tab.zoom);
    var maxX = Math.max(0, documentWidth(tab) - tab.width / tab.zoom);
    tab.scrollY = clamp(tab.scrollY, 0, maxY);
    tab.scrollX = clamp(tab.scrollX, 0, maxX);
  }

  function relayoutNow(tab, reason) {
    if (!tab.doc || tab._destroyed) return;
    // 樣式/版面層寫入 _computed/_box 時可能觸發 _onMutate，
    // 排版期間抑制之，避免無限重新排版迴圈。
    tab._suppressMutate = (tab._suppressMutate || 0) + 1;
    try {
      computeStyles(tab);
      layoutDocument(tab);
    } finally {
      tab._suppressMutate -= 1;
    }
    notify(tab, reason || 'relayout');
  }

  function scheduleRelayout(tab, reason) {
    if (!tab.doc || tab._destroyed || tab._loadingScripts) return;
    if (tab._relayoutTimer) return;
    tab._relayoutTimer = hostTimer(function () {
      tab._relayoutTimer = 0;
      relayoutNow(tab, reason || 'mutate');
    }, 16);
  }

  function notify(tab, what) {
    if (isFn(tab.onUpdate)) {
      try { tab.onUpdate(tab, what); } catch (e) { /* chrome 端錯誤不拖垮引擎 */ }
    }
  }

  /* ================================================================
   * 十三、標題與 favicon
   * ================================================================ */

  var HOST_FAVICONS = {
    home: '🏠', search: '🔍', news: '📰', wiki: '📚', mail: '✉️',
    maps: '🗺️', video: '🎬', music: '🎵', shop: '🛒', docs: '📄',
    dev: '💻', weather: '🌦️', bank: '🏦', travel: '✈️', food: '🍜',
    games: '🎮', social: '💬', photos: '📷', calendar: '📅'
  };

  function extractTitle(tab, fallback) {
    var doc = tab.doc;
    if (doc) {
      var titleEl = firstByTag(doc, 'title');
      if (titleEl) {
        var t = trim(textOf(titleEl).replace(/\s+/g, ' '));
        if (t) return t;
      }
      var h1 = firstByTag(doc, 'h1');
      if (h1) {
        var h = trim(textOf(h1).replace(/\s+/g, ' '));
        if (h) return h.slice(0, 80);
      }
    }
    if (fallback) return fallback;
    var u = parseURL(tab.url);
    if (u.scheme === 'about') return '空白頁';
    return displayURL(tab.url);
  }

  function extractFavicon(tab) {
    if (tab._pageFavicon) return tab._pageFavicon;
    var doc = tab.doc;
    if (doc) {
      var links = byTag(doc, 'link');
      for (var i = 0; i < links.length; i++) {
        var rel = str(attr(links[i], 'rel') || '').toLowerCase();
        if (rel.indexOf('icon') < 0) continue;
        var emoji = attr(links[i], 'data-emoji') || attr(links[i], 'emoji');
        if (emoji) return emoji;
        var href = attr(links[i], 'href') || '';
        // data:image/svg+xml 裡常嵌 emoji 文字，撈出來當 favicon。
        var decoded = safeDecode(href);
        var emojiMatch = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.exec(decoded);
        if (emojiMatch) return emojiMatch[0];
        if (href) return '🌐';
      }
    }
    var host = parseURL(tab.url).hostname;
    if (HOST_FAVICONS[host]) return HOST_FAVICONS[host];
    if (tab.url.indexOf('view-source:') === 0) return '📜';
    if (tab.url === 'about:blank') return '📄';
    return '🌐';
  }

  /* ================================================================
   * 十四、頁面載入管線
   * resolve → parse → 樣式 → 版面 → script → DOMContentLoaded → load
   * ================================================================ */

  function clearTabTimers(tab) {
    Object.keys(tab._timers).forEach(function (id) { hostClearTimer(Number(id)); });
    Object.keys(tab._intervals).forEach(function (id) { hostClearInterval(Number(id)); });
    Object.keys(tab._rafs).forEach(function (id) { hostClearTimer(Number(id)); });
    tab._timers = {};
    tab._intervals = {};
    tab._rafs = {};
    if (tab._relayoutTimer) {
      hostClearTimer(tab._relayoutTimer);
      tab._relayoutTimer = 0;
    }
  }

  function parseDocument(tab, html, url) {
    if (B.html && isFn(B.html.parse)) {
      try {
        var doc = B.html.parse(html);
        if (doc) return doc;
      } catch (err) {
        logPageError(tab, err, 'HTML 解析');
      }
    }
    // B.html 缺席：退化成純文字文件（標題先用 regex 撈）。
    var titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
    var title = titleMatch ? trim(decodeEntitiesLite(titleMatch[1])) : '';
    var text = html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, '\n')
      .replace(/\n{3,}/g, '\n\n');
    text = trim(decodeEntitiesLite(text));
    var children = [
      miniElement('h1', null, title || '無法解析的頁面'),
      miniElement('p', null,
        'HTML 解析子系統（B.html）尚未載入，以下為純文字內容：'),
      miniElement('pre', null, text)
    ];
    void url;
    return buildMiniDocument(title, children);
  }

  function collectScripts(doc) {
    return byTag(doc, 'script').filter(function (script) {
      var type = str(attr(script, 'type') || '').toLowerCase();
      if (!type) return true;
      return type === 'text/javascript' || type === 'application/javascript' ||
        type === 'module' || type === 'text/ecmascript';
    });
  }

  function runPageScripts(tab, doc, loadId) {
    var settings = store.getSettings();
    if (settings.javascriptEnabled === false) {
      pushConsole(tab, 'warn', ['JavaScript 已在設定中停用，略過頁面 script']);
      return;
    }
    var scripts = collectScripts(doc);
    tab._loadingScripts = true;
    for (var i = 0; i < scripts.length; i++) {
      if (tab._loadId !== loadId || tab._stopRequested) break;
      var script = scripts[i];
      if (hasAttr(script, 'async') || hasAttr(script, 'defer')) {
        // 近似：async/defer 一律延到 DOMContentLoaded 之後。
        tab._deferredScripts.push(script);
        continue;
      }
      runOneScript(tab, script);
    }
    tab._loadingScripts = false;
  }

  function runOneScript(tab, script) {
    var src = attr(script, 'src');
    var code;
    var filename;
    if (src) {
      var result = fetchResource(tab, src, 'script', {});
      if (result.status < 200 || result.status >= 400) {
        pushConsole(tab, 'error',
          ['script 載入失敗（' + result.status + '）：' + src]);
        return;
      }
      code = result.body;
      filename = result.finalURL;
    } else {
      code = textOf(script);
      filename = tab.url + '（內嵌 script）';
    }
    if (!trim(code)) return;
    try {
      runScriptCode(tab, code, tab._global, filename);
    } catch (err) {
      logPageError(tab, err, filename);
    }
  }

  function fireLifecycle(tab, doc) {
    try { doc.readyState = 'interactive'; } catch (e) { /* 跳過 */ }
    dispatchTo(tab, doc, makeEvent('DOMContentLoaded', { bubbles: true }));
    tab._deferredScripts.forEach(function (script) {
      runOneScript(tab, script);
    });
    tab._deferredScripts = [];
    try { doc.readyState = 'complete'; } catch (e) { /* 跳過 */ }
    dispatchTo(tab, doc, makeEvent('load', { bubbles: false }));
    if (bodyOf(doc) && bodyOf(doc).onload && isFn(bodyOf(doc).onload)) {
      try { bodyOf(doc).onload.call(bodyOf(doc), makeEvent('load')); }
      catch (err) { logPageError(tab, err, 'body onload'); }
    }
  }

  function scrollToHash(tab, hash) {
    if (!hash || hash === '#') return false;
    var id = safeDecode(hash.slice(1));
    var el = byId(tab.doc, id);
    if (!el) return false;
    var box = findBoxForNode(tab.rootBox, el);
    if (box) {
      tab.scrollY = clamp(box.y, 0,
        Math.max(0, documentHeight(tab) - tab.height / tab.zoom));
      tab.scrollX = clamp(box.x, 0,
        Math.max(0, documentWidth(tab) - tab.width / tab.zoom));
    }
    tab._highlightEl = el;
    return true;
  }

  function findBoxForNode(box, node) {
    if (!box || !node) return null;
    if (box.node === node || box.element === node || box.el === node) return box;
    var kids = box.children || box.childBoxes || [];
    for (var i = 0; i < kids.length; i++) {
      var found = findBoxForNode(kids[i], node);
      if (found) return found;
    }
    return null;
  }
  function findBoxesForNode(box, node, out) {
    out = out || [];
    if (!box || !node) return out;
    if (box.node === node || box.element === node || box.el === node) out.push(box);
    var kids = box.children || box.childBoxes || [];
    for (var i = 0; i < kids.length; i++) findBoxesForNode(kids[i], node, out);
    return out;
  }

  // 核心載入：url 已正規化。opts: {replace, push, method, body, fromHistory, scrollY}
  function loadPage(tab, url, opts) {
    opts = opts || {};
    var parsed = parseURL(url);
    tab._loadId += 1;
    var loadId = tab._loadId;
    tab._stopRequested = false;
    tab.loading = true;
    tab._loadStartedAt = nowMs();
    tab._referrer = opts.referrer !== undefined ? opts.referrer : tab.url;
    notify(tab, 'loading');

    clearTabTimers(tab);
    tab._windowListeners = {};
    tab._hoverEl = null;
    tab._activeEl = null;
    tab._selection = null;
    tab.findState = freshFindState();
    tab.statusText = '';

    var finalURL = parsed.href;
    var result;
    var isViewSource = parsed.isViewSource;
    var targetURL = isViewSource ? parsed.inner.href : parsed.href;

    if (isViewSource) {
      var inner = fetchResource(tab, targetURL, 'document', {});
      finalURL = 'view-source:' + (inner.finalURL || targetURL);
      result = {
        status: inner.status,
        title: '檢視原始碼',
        html: viewSourceHTML(targetURL, inner.html || inner.body || ''),
        body: inner.body || '',
        contentType: 'text/html'
      };
      tab._source = inner.html || inner.body || '';
    } else {
      result = fetchResource(tab, targetURL, 'document', {
        method: opts.method || 'GET',
        body: opts.body,
        headers: opts.headers
      });
      finalURL = result.finalURL || targetURL;
      tab._source = result.html || '';
    }

    if (tab._loadId !== loadId || tab._stopRequested) {
      tab.loading = false;
      notify(tab, 'stopped');
      return false;
    }

    // 非 HTML 內容：包成可讀頁面。
    var kind = mimeKind(result.contentType);
    var html = result.html || '';
    if (result.status >= 400 && !trim(html)) {
      html = errorPageHTML(result.status, finalURL);
    } else if (kind === 'image') {
      html = '<!DOCTYPE html><html lang="zh-TW"><head><meta charset="utf-8">' +
        '<title>' + escapeHTML(displayURL(finalURL)) + '</title></head>' +
        '<body style="background:#222;text-align:center;padding:24px">' +
        '<img src="' + escapeHTML(finalURL) + '" alt="' +
        escapeHTML(displayURL(finalURL)) + '"></body></html>';
    } else if (kind === 'text' || kind === 'json' || kind === 'stylesheet' ||
               kind === 'script') {
      html = plainTextPageHTML(displayURL(finalURL), result.body || '');
    } else if (!trim(html)) {
      html = result.status === 200 ? aboutBlankHTML()
        : errorPageHTML(result.status || 404, finalURL);
    }

    tab.url = finalURL;
    tab._pageFavicon = result.favicon || null;
    tab.statusCode = result.status;
    tab.contentType = result.contentType;
    tab.doc = parseDocument(tab, html, finalURL);
    tab._styleSheets = collectStyleSheets(tab, tab.doc);
    tab._global = createPageGlobal(tab, tab.doc, finalURL);
    try { tab.doc.readyState = 'loading'; } catch (e) { /* 跳過 */ }

    // DOM 變動 → debounce 重新排版（串接既有 _onMutate，不覆蓋別人）。
    var previousMutate = tab.doc._onMutate;
    tab._mutationCount = 0;
    tab.doc._onMutate = function (node) {
      if (tab._suppressMutate > 0) return;
      tab._mutationCount += 1;
      if (isFn(previousMutate)) {
        try { previousMutate(node); } catch (e) { /* 忽略 */ }
      }
      scheduleRelayout(tab, 'mutate');
    };

    relayoutNow(tab, 'initial-layout');
    tab.title = extractTitle(tab, result.title);
    tab.favicon = extractFavicon(tab);

    if (!opts.fromHistory && opts.push !== false) {
      pushHistoryEntry(tab, finalURL, opts.replace);
    } else if (opts.replace && tab.history[tab.historyIndex]) {
      tab.history[tab.historyIndex].url = finalURL;
      tab.history[tab.historyIndex].title = tab.title;
    }
    if (tab.history[tab.historyIndex]) {
      tab.history[tab.historyIndex].title = tab.title;
    }
    store.addHistory(finalURL, tab.title);

    tab.scrollX = 0;
    tab.scrollY = typeof opts.scrollY === 'number' ? opts.scrollY : 0;
    clampScroll(tab);
    notify(tab, 'parsed');

    var mutationsBeforeScripts = tab._mutationCount;
    runPageScripts(tab, tab.doc, loadId);
    if (tab._loadId !== loadId) return false;
    // script 有改 DOM 才重新排版（樣式/版面計算不便宜）。
    if (tab._mutationCount !== mutationsBeforeScripts) {
      relayoutNow(tab, 'scripts-done');
    }
    tab.title = extractTitle(tab, result.title);
    tab.favicon = extractFavicon(tab);
    if (tab.history[tab.historyIndex]) {
      tab.history[tab.historyIndex].title = tab.title;
    }

    var mutationsBeforeLifecycle = tab._mutationCount;
    fireLifecycle(tab, tab.doc);
    if (tab._mutationCount !== mutationsBeforeLifecycle) {
      relayoutNow(tab, 'loaded');
    }

    var finalParsed = parseURL(finalURL);
    if (finalParsed.hash) scrollToHash(tab, finalParsed.hash);
    else if (typeof opts.scrollY === 'number') {
      tab.scrollY = opts.scrollY;
      clampScroll(tab);
    }

    tab.loading = false;
    tab._loadedAt = nowMs();
    notify(tab, 'load');
    if (isFn(tab.onLoad)) {
      try { tab.onLoad(tab); } catch (e) { /* 忽略 */ }
    }
    return true;
  }

  function pushHistoryEntry(tab, url, replace) {
    // 先把目前捲動位置存回舊條目。
    if (tab.history[tab.historyIndex]) {
      tab.history[tab.historyIndex].scrollY = tab.scrollY;
    }
    if (replace && tab.historyIndex >= 0) {
      tab.history[tab.historyIndex] = { url: url, title: tab.title, scrollY: 0 };
      return;
    }
    tab.history = tab.history.slice(0, tab.historyIndex + 1);
    tab.history.push({ url: url, title: tab.title, scrollY: 0 });
    tab.historyIndex = tab.history.length - 1;
  }

  function freshFindState() {
    return { query: '', count: 0, index: -1, matches: [], caseSensitive: false };
  }

  /* ================================================================
   * 十五、表單
   * ================================================================ */

  function formFields(form) {
    return findAll(form, function (n) {
      var t = tagOf(n);
      return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || t === 'BUTTON';
    });
  }

  // 收集 successful controls（近似 HTML 標準）。
  function collectFormPairs(form, submitter) {
    var pairs = [];
    formFields(form).forEach(function (field) {
      var name = attr(field, 'name');
      if (!name || isDisabled(field)) return;
      var tag = tagOf(field);
      if (tag === 'BUTTON') {
        if (field === submitter) pairs.push([name, elementValue(field)]);
        return;
      }
      if (tag === 'SELECT') {
        var opts = selectOptions(field);
        var multiple = hasAttr(field, 'multiple');
        var any = false;
        opts.forEach(function (opt) {
          if (opt.selected || hasAttr(opt, 'selected')) {
            pairs.push([name, optionValue(opt)]);
            any = true;
          }
        });
        if (!any && !multiple && opts.length) {
          pairs.push([name, optionValue(selectedOption(field))]);
        }
        return;
      }
      if (tag === 'TEXTAREA') {
        pairs.push([name, elementValue(field)]);
        return;
      }
      var type = inputType(field);
      if (type === 'checkbox' || type === 'radio') {
        if (isChecked(field)) {
          pairs.push([name, attr(field, 'value') === null ? 'on' : attr(field, 'value')]);
        }
        return;
      }
      if (type === 'submit' || type === 'image') {
        if (field === submitter) pairs.push([name, elementValue(field)]);
        return;
      }
      if (type === 'button' || type === 'reset' || type === 'file') return;
      pairs.push([name, elementValue(field)]);
    });
    return pairs;
  }

  function validateForm(tab, form) {
    var fields = formFields(form);
    for (var i = 0; i < fields.length; i++) {
      var field = fields[i];
      if (isDisabled(field)) continue;
      var tag = tagOf(field);
      if (tag === 'BUTTON') continue;
      var type = tag === 'INPUT' ? inputType(field) : tag.toLowerCase();
      var value = elementValue(field);
      var label = fieldLabel(tab, field);
      if (hasAttr(field, 'required')) {
        if ((type === 'checkbox' || type === 'radio') && !isChecked(field)) {
          return { field: field, message: '請勾選「' + label + '」' };
        }
        if (type !== 'checkbox' && type !== 'radio' && !trim(value)) {
          return { field: field, message: '請填寫「' + label + '」' };
        }
      }
      if (value && type === 'email' &&
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        return { field: field, message: '「' + label + '」不是有效的電子郵件格式' };
      }
      if (value && type === 'number' && isNaN(Number(value))) {
        return { field: field, message: '「' + label + '」必須是數字' };
      }
      if (value && type === 'url' && !isURLLike(value)) {
        return { field: field, message: '「' + label + '」不是有效的網址' };
      }
      var pattern = attr(field, 'pattern');
      if (value && pattern) {
        try {
          if (!new RegExp('^(?:' + pattern + ')$').test(value)) {
            return { field: field, message: '「' + label + '」格式不正確' };
          }
        } catch (e) { /* pattern 本身壞掉就放行 */ }
      }
      var minLength = parseInt(attr(field, 'minlength') || '', 10);
      if (value && !isNaN(minLength) && value.length < minLength) {
        return {
          field: field,
          message: '「' + label + '」至少需要 ' + minLength + ' 個字元'
        };
      }
      var maxLength = parseInt(attr(field, 'maxlength') || '', 10);
      if (value && !isNaN(maxLength) && value.length > maxLength) {
        return {
          field: field,
          message: '「' + label + '」最多 ' + maxLength + ' 個字元'
        };
      }
    }
    return null;
  }

  function fieldLabel(tab, field) {
    var id = attr(field, 'id');
    if (id && tab.doc) {
      var label = findFirst(tab.doc, function (n) {
        return tagOf(n) === 'LABEL' && attr(n, 'for') === id;
      });
      if (label) return trim(textOf(label)) || id;
    }
    var wrap = closest(field, function (n) { return tagOf(n) === 'LABEL'; });
    if (wrap) {
      var t = trim(textOf(wrap));
      if (t) return t;
    }
    return attr(field, 'placeholder') || attr(field, 'name') || '此欄位';
  }

  function submitForm(tab, form, submitter) {
    var ev = makeEvent('submit', { submitter: submitter || null });
    dispatchTo(tab, form, ev);
    if (ev.defaultPrevented) return false;
    if (!hasAttr(form, 'novalidate')) {
      var problem = validateForm(tab, form);
      if (problem) {
        if (tab._global && isFn(tab._global.alert)) {
          tab._global.alert(problem.message);
        }
        focusElement(tab, problem.field);
        return false;
      }
    }
    var method = str(attr(form, 'method') || 'get').toLowerCase();
    var action = attr(form, 'action') || tab.url;
    var actionURL = resolveRelative(tab.url, action);
    var pairs = collectFormPairs(form, submitter);
    var target = attr(form, 'target') ||
      (submitter ? attr(submitter, 'formtarget') : null);
    if (method === 'post') {
      var enctype = str(attr(form, 'enctype') || '').toLowerCase();
      var body;
      if (enctype.indexOf('multipart') >= 0) {
        var boundary = '----KavalanBoundary' + uid('b');
        body = pairs.map(function (p) {
          return '--' + boundary + '\r\nContent-Disposition: form-data; name="' +
            p[0] + '"\r\n\r\n' + p[1] + '\r\n';
        }).join('') + '--' + boundary + '--\r\n';
      } else if (enctype.indexOf('text/plain') >= 0) {
        body = pairs.map(function (p) { return p[0] + '=' + p[1]; }).join('\r\n');
      } else {
        body = buildQuery(pairs);
      }
      if (target === '_blank' && isFn(tab.onOpenTab)) {
        tab.onOpenTab(actionURL, { from: tab, method: 'POST', body: body });
        return true;
      }
      tab.navigate(actionURL, { method: 'POST', body: body });
      return true;
    }
    // GET：query 取代 action 原有的 query。
    var base = actionURL.split('#')[0].split('?')[0];
    var query = buildQuery(pairs);
    var getURL = base + (query ? '?' + query : '');
    if (target === '_blank' && isFn(tab.onOpenTab)) {
      tab.onOpenTab(getURL, { from: tab });
      return true;
    }
    tab.navigate(getURL);
    return true;
  }

  function resetForm(tab, form) {
    var ev = makeEvent('reset');
    dispatchTo(tab, form, ev);
    if (ev.defaultPrevented) return false;
    formFields(form).forEach(function (field) {
      var tag = tagOf(field);
      if (tag === 'TEXTAREA') {
        setElementValue(field, textOf(field));
      } else if (tag === 'SELECT') {
        selectOptions(field).forEach(function (opt) {
          opt.selected = hasAttr(opt, 'selected');
        });
      } else if (tag === 'INPUT') {
        var type = inputType(field);
        if (type === 'checkbox' || type === 'radio') {
          setChecked(field, hasAttr(field, 'checked'));
        } else {
          setElementValue(field, attr(field, 'value') || '');
        }
      }
    });
    scheduleRelayout(tab, 'form-reset');
    return true;
  }

  /* ================================================================
   * 十六、焦點管理
   * ================================================================ */

  function isFocusable(el) {
    if (!isElement(el) || isDisabled(el)) return false;
    var tag = tagOf(el);
    var tabindex = attr(el, 'tabindex');
    if (tabindex !== null && parseInt(tabindex, 10) >= 0) return true;
    if (attr(el, 'contenteditable') === 'true' ||
        attr(el, 'contenteditable') === '') return true;
    if (tag === 'A' || tag === 'AREA') return hasAttr(el, 'href');
    if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') return inputType(el) !== 'hidden';
    if (tag === 'SUMMARY') return true;
    return false;
  }

  function isVisible(el) {
    var node = el;
    while (node && isElement(node)) {
      if (hasAttr(node, 'hidden')) return false;
      var style = str(attr(node, 'style') || '').toLowerCase();
      if (/display\s*:\s*none/.test(style)) return false;
      if (/visibility\s*:\s*hidden/.test(style)) return false;
      if (node._computed && node._computed.display === 'none') return false;
      node = parentOf(node);
    }
    return true;
  }

  function focusableElements(tab) {
    if (!tab.doc) return [];
    return findAll(tab.doc, function (n) {
      return isFocusable(n) && isVisible(n);
    });
  }

  function focusElement(tab, el, opts) {
    opts = opts || {};
    if (!el) return false;
    var doc = tab.doc;
    var previous = doc ? doc.activeElement : null;
    if (previous && previous !== el && isElement(previous)) {
      dispatchTo(tab, previous, makeEvent('blur', { bubbles: false, relatedTarget: el }));
      dispatchTo(tab, previous, makeEvent('focusout', { relatedTarget: el }));
      if (isFn(previous.blur)) {
        try { previous.blur(); } catch (e) { /* 忽略 */ }
      }
    }
    if (doc) {
      try { doc.activeElement = el; } catch (e) { /* 跳過 */ }
    }
    tab._focusedEl = el;
    if (isFn(el.focus)) {
      try { el.focus(); } catch (e) { /* 忽略 */ }
    }
    dispatchTo(tab, el, makeEvent('focus', { bubbles: false, relatedTarget: previous }));
    dispatchTo(tab, el, makeEvent('focusin', { relatedTarget: previous }));
    // 文字欄位：caret 移到結尾（或點擊位置指定的 offset）。
    var tag = tagOf(el);
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      var value = elementValue(el);
      var pos = typeof opts.caret === 'number'
        ? clamp(opts.caret, 0, value.length) : value.length;
      tab._caret = { el: el, pos: pos, anchor: pos, lastBlink: nowMs() };
      setSelectionRange(el, pos, pos);
    } else {
      tab._caret = null;
    }
    if (!opts.noScroll) scrollElementIntoView(tab, el);
    scheduleRelayout(tab, 'focus');
    notify(tab, 'focus');
    return true;
  }

  function blurElement(tab) {
    var doc = tab.doc;
    var previous = doc ? doc.activeElement : null;
    if (previous && isElement(previous)) {
      dispatchTo(tab, previous, makeEvent('blur', { bubbles: false }));
      dispatchTo(tab, previous, makeEvent('focusout'));
    }
    if (doc) {
      try { doc.activeElement = bodyOf(doc); } catch (e) { /* 跳過 */ }
    }
    tab._focusedEl = null;
    tab._caret = null;
    notify(tab, 'blur');
  }

  function setSelectionRange(el, start, end) {
    try {
      el.selectionStart = start;
      el.selectionEnd = end;
    } catch (e) { /* 某些節點實作唯讀 */ }
  }

  function moveFocus(tab, direction) {
    var list = focusableElements(tab);
    if (!list.length) return false;
    var current = tab.doc ? tab.doc.activeElement : null;
    var index = list.indexOf(current);
    var next;
    if (index < 0) next = direction > 0 ? list[0] : list[list.length - 1];
    else next = list[(index + direction + list.length) % list.length];
    return focusElement(tab, next);
  }

  function scrollElementIntoView(tab, el) {
    var box = findBoxForNode(tab.rootBox, el);
    if (!box) return;
    var viewTop = tab.scrollY;
    var viewBottom = tab.scrollY + tab.height / tab.zoom;
    if (box.y < viewTop) tab.scrollY = box.y - 8;
    else if (box.y + box.height > viewBottom) {
      tab.scrollY = box.y + box.height - tab.height / tab.zoom + 8;
    }
    clampScroll(tab);
  }

  /* ================================================================
   * 十七、Hit testing
   * ================================================================ */

  function boxNode(box) {
    if (!box) return null;
    return box.node || box.element || box.el || null;
  }

  function ownHitTest(box, x, y) {
    if (!box) return null;
    var bx = box.x || 0;
    var by = box.y || 0;
    var bw = box.width || 0;
    var bh = box.height || 0;
    if (x < bx || x > bx + bw || y < by || y > by + bh) return null;
    var kids = box.children || box.childBoxes || [];
    // 後畫的在上層：由後往前找。
    for (var i = kids.length - 1; i >= 0; i--) {
      var hit = ownHitTest(kids[i], x, y);
      if (hit) return hit;
    }
    return box;
  }

  // 回傳 {box, node}；node 提升到最近的元素節點。
  function hitTestPage(tab, pageX, pageY) {
    var box = null;
    if (B.paint && isFn(B.paint.hitTest) && tab.rootBox) {
      try {
        var result = B.paint.hitTest(tab.rootBox, pageX, pageY);
        if (result) {
          if (isElement(result) || isTextNode(result)) {
            return { box: findBoxForNode(tab.rootBox, result), node: liftToElement(result) };
          }
          if (result.box || result.node) {
            return {
              box: result.box || findBoxForNode(tab.rootBox, result.node),
              node: liftToElement(result.node) || bodyOf(tab.doc),
              textNode: isTextNode(result.node) ? result.node : null,
              offset: typeof result.offset === 'number' ? result.offset : null
            };
          }
          box = result;
        }
      } catch (err) {
        box = null;
      }
    }
    if (!box) box = ownHitTest(tab.rootBox, pageX, pageY);
    if (!box) return { box: null, node: bodyOf(tab.doc) };
    var node = boxNode(box);
    return { box: box, node: liftToElement(node) || bodyOf(tab.doc) };
  }

  function liftToElement(node) {
    var n = node;
    while (n && !isElement(n)) n = parentOf(n);
    return n;
  }

  function cursorForNode(node) {
    if (!node) return 'default';
    var interactive = closest(node, function (n) {
      var tag = tagOf(n);
      if (tag === 'A' && hasAttr(n, 'href')) return true;
      if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'SUMMARY') return true;
      if (tag === 'INPUT') {
        var t = inputType(n);
        return t === 'checkbox' || t === 'radio' || t === 'submit' ||
          t === 'button' || t === 'range' || t === 'file';
      }
      if (tag === 'LABEL') return true;
      var style = str(attr(n, 'style') || '');
      if (/cursor\s*:\s*pointer/.test(style)) return true;
      return false;
    });
    if (interactive) return 'pointer';
    var textField = closest(node, function (n) {
      var tag = tagOf(n);
      if (tag === 'TEXTAREA') return true;
      if (tag === 'INPUT') {
        var t = inputType(n);
        return t === 'text' || t === 'search' || t === 'email' ||
          t === 'password' || t === 'url' || t === 'tel' || t === 'number';
      }
      return attr(n, 'contenteditable') !== null;
    });
    if (textField) return 'text';
    return 'default';
  }

  function linkHrefOf(node) {
    var link = closest(node, function (n) {
      return (tagOf(n) === 'A' || tagOf(n) === 'AREA') && hasAttr(n, 'href');
    });
    return link ? attr(link, 'href') : null;
  }

  /* ================================================================
   * 十八、滑鼠互動與預設行為（連結、表單、checkbox、select…）
   * ================================================================ */

  function handleClick(tab, x, y, opts) {
    opts = opts || {};
    var button = opts.button || 0;
    var pageX = x / tab.zoom + tab.scrollX;
    var pageY = y / tab.zoom + tab.scrollY;
    var hit = hitTestPage(tab, pageX, pageY);
    var node = hit.node;
    tab._mouseDownPos = { x: x, y: y, node: node };

    if (button === 2) {
      var ctxEv = makeEvent('contextmenu',
        mouseEventProps(tab, x, y, { button: 2, buttons: 2 }));
      dispatchTo(tab, node, ctxEv);
      if (!ctxEv.defaultPrevented && isFn(tab.onContextMenu)) {
        tab.onContextMenu(tab, node, x, y);
      }
      return { node: node, prevented: ctxEv.defaultPrevented };
    }
    if (button === 1) {
      // 中鍵點連結 → 新分頁開啟。
      var midHref = linkHrefOf(node);
      if (midHref && isFn(tab.onOpenTab)) {
        tab.onOpenTab(resolveRelative(tab.url, midHref), { from: tab, background: true });
      }
      return { node: node };
    }

    var downEv = makeEvent('mousedown', mouseEventProps(tab, x, y, opts));
    dispatchTo(tab, node, downEv);
    tab._activeEl = node;

    // 焦點：點到可聚焦元素就聚焦，點空白處失焦。
    var focusTarget = closest(node, isFocusable);
    if (focusTarget) {
      var caret = caretOffsetFromClick(tab, focusTarget, hit.box, pageX);
      focusElement(tab, focusTarget, { caret: caret, noScroll: true });
    } else if (!downEv.defaultPrevented) {
      blurElement(tab);
    }

    var upEv = makeEvent('mouseup', mouseEventProps(tab, x, y, opts));
    dispatchTo(tab, node, upEv);

    // checkbox/radio 在 click 前切換，handler 才看得到新狀態。
    var toggle = closest(node, function (n) {
      return tagOf(n) === 'INPUT' &&
        (inputType(n) === 'checkbox' || inputType(n) === 'radio');
    });
    var toggled = null;
    if (toggle && !isDisabled(toggle) && !downEv.defaultPrevented) {
      toggled = applyToggle(tab, toggle);
    }

    var clickEv = makeEvent('click', mouseEventProps(tab, x, y, opts));
    dispatchTo(tab, node, clickEv);
    if (isFn(node && node.click) && node !== toggle && !clickEv.defaultPrevented) {
      // 節點自帶 click() 多半會再派送一次事件，避免重複；僅在無事件系統時用。
      if (!isFn(node.dispatchEvent)) {
        try { node.click(); } catch (e) { /* 忽略 */ }
      }
    }

    // 雙擊偵測
    var now = nowMs();
    if (tab._lastClick && now - tab._lastClick.time < 400 &&
        Math.abs(x - tab._lastClick.x) < 6 && Math.abs(y - tab._lastClick.y) < 6) {
      dispatchTo(tab, node, makeEvent('dblclick',
        mouseEventProps(tab, x, y, { detail: 2 })));
      tab._lastClick = null;
    } else {
      tab._lastClick = { time: now, x: x, y: y };
    }

    tab._activeEl = null;
    if (clickEv.defaultPrevented || downEv.defaultPrevented) {
      if (toggled) revertToggle(tab, toggle, toggled);
      return { node: node, prevented: true };
    }

    if (toggled) {
      dispatchTo(tab, toggle, makeEvent('input'));
      dispatchTo(tab, toggle, makeEvent('change'));
      scheduleRelayout(tab, 'toggle');
    }

    var acted = activateNode(tab, node, hit, opts);
    notify(tab, 'click');
    return { node: node, acted: acted };
  }

  function applyToggle(tab, input) {
    var type = inputType(input);
    var previous = isChecked(input);
    if (type === 'checkbox') {
      setChecked(input, !previous);
      return { previous: previous, group: [] };
    }
    // radio：同 name 群組互斥。
    var name = attr(input, 'name');
    var form = closest(input, function (n) { return tagOf(n) === 'FORM'; });
    var scope = form || tab.doc;
    var group = findAll(scope, function (n) {
      return tagOf(n) === 'INPUT' && inputType(n) === 'radio' &&
        attr(n, 'name') === name && n !== input;
    });
    var groupState = group.map(function (r) {
      return { el: r, checked: isChecked(r) };
    });
    group.forEach(function (r) { setChecked(r, false); });
    setChecked(input, true);
    return { previous: previous, group: groupState };
  }

  function revertToggle(tab, input, toggled) {
    setChecked(input, toggled.previous);
    (toggled.group || []).forEach(function (g) { setChecked(g.el, g.checked); });
    void tab;
  }

  function caretOffsetFromClick(tab, el, box, pageX) {
    var tag = tagOf(el);
    if (tag !== 'INPUT' && tag !== 'TEXTAREA') return undefined;
    var value = elementValue(el);
    if (!box || !box.width) return value.length;
    var ratio = clamp((pageX - (box.x || 0)) / box.width, 0, 1);
    return Math.round(ratio * value.length);
  }

  // click 的預設行為。回傳是否已處理。
  function activateNode(tab, node, hit, opts) {
    opts = opts || {};
    if (!node) return false;

    // label → 轉交給關聯控制項
    var label = closest(node, function (n) { return tagOf(n) === 'LABEL'; });
    if (label && node !== label) {
      // 點到 label 內的控制項本身就走一般流程
    } else if (label) {
      var control = labelControl(tab, label);
      if (control) {
        focusElement(tab, control);
        var ctag = tagOf(control);
        if (ctag === 'INPUT' &&
            (inputType(control) === 'checkbox' || inputType(control) === 'radio')) {
          applyToggle(tab, control);
          dispatchTo(tab, control, makeEvent('click'));
          dispatchTo(tab, control, makeEvent('input'));
          dispatchTo(tab, control, makeEvent('change'));
          scheduleRelayout(tab, 'label-toggle');
        }
        return true;
      }
    }

    // 連結
    var link = closest(node, function (n) {
      return (tagOf(n) === 'A' || tagOf(n) === 'AREA') && hasAttr(n, 'href');
    });
    if (link) {
      return followLink(tab, link, opts);
    }

    // summary → 切換 details
    var summary = closest(node, function (n) { return tagOf(n) === 'SUMMARY'; });
    if (summary) {
      var details = closest(summary, function (n) { return tagOf(n) === 'DETAILS'; });
      if (details) {
        if (hasAttr(details, 'open')) removeAttr(details, 'open');
        else setAttr(details, 'open', '');
        dispatchTo(tab, details, makeEvent('toggle', { bubbles: false }));
        scheduleRelayout(tab, 'details');
        return true;
      }
    }

    // select → 請 chrome 開選單，或直接循環下一個選項
    var select = closest(node, function (n) { return tagOf(n) === 'SELECT'; });
    if (select && !isDisabled(select)) {
      return openSelect(tab, select);
    }

    // 按鈕 / submit / reset / image
    var button = closest(node, function (n) {
      var t = tagOf(n);
      return t === 'BUTTON' ||
        (t === 'INPUT' && ['submit', 'reset', 'image', 'button']
          .indexOf(inputType(n)) >= 0);
    });
    if (button && !isDisabled(button)) {
      var btype = tagOf(button) === 'BUTTON'
        ? str(attr(button, 'type') || 'submit').toLowerCase()
        : inputType(button);
      var form = closest(button, function (n) { return tagOf(n) === 'FORM'; });
      if (btype === 'submit' || btype === 'image') {
        if (form) return submitForm(tab, form, button);
        return false;
      }
      if (btype === 'reset') {
        if (form) return resetForm(tab, form);
        return false;
      }
      return false; // type=button：只派送 click，交給頁面 script
    }

    // range 輸入：依點擊位置設值
    var range = closest(node, function (n) {
      return tagOf(n) === 'INPUT' && inputType(n) === 'range';
    });
    if (range && hit && hit.box && hit.box.width) {
      var min = Number(attr(range, 'min') || 0);
      var max = Number(attr(range, 'max') || 100);
      var step = Number(attr(range, 'step') || 1);
      var pageX = (opts.x || 0) / tab.zoom + tab.scrollX;
      var ratio = clamp((pageX - (hit.box.x || 0)) / hit.box.width, 0, 1);
      var value = min + ratio * (max - min);
      if (step > 0) value = Math.round(value / step) * step;
      setElementValue(range, String(clamp(value, min, max)));
      dispatchTo(tab, range, makeEvent('input'));
      dispatchTo(tab, range, makeEvent('change'));
      scheduleRelayout(tab, 'range');
      return true;
    }
    return false;
  }

  function labelControl(tab, label) {
    var forId = attr(label, 'for');
    if (forId && tab.doc) {
      var el = byId(tab.doc, forId);
      if (el) return el;
    }
    return findFirst(label, function (n) {
      var t = tagOf(n);
      return t === 'INPUT' || t === 'SELECT' || t === 'TEXTAREA' || t === 'BUTTON';
    });
  }

  function followLink(tab, link, opts) {
    opts = opts || {};
    var href = attr(link, 'href');
    if (href === null || href === undefined) return false;
    var trimmed = trim(href);
    if (/^javascript:/i.test(trimmed)) {
      var code = trimmed.slice('javascript:'.length);
      try {
        runScriptCode(tab, safeDecode(code), tab._global, 'javascript: 連結');
      } catch (err) {
        logPageError(tab, err, 'javascript: 連結');
      }
      scheduleRelayout(tab, 'javascript-link');
      return true;
    }
    if (/^(mailto:|tel:|sms:)/i.test(trimmed)) {
      if (isFn(tab.onExternalLink)) tab.onExternalLink(trimmed, tab);
      else if (tab._global) {
        tab._global.alert('這是外部連結（' + trimmed + '），WhiskyBoss 瀏覽器無法直接開啟。');
      }
      return true;
    }
    var abs = resolveRelative(tab.url, trimmed);
    var target = str(attr(link, 'target') || '').toLowerCase();
    if (hasAttr(link, 'download')) {
      var filename = attr(link, 'download') || filenameFromURL(abs);
      download(tab, abs, filename);
      return true;
    }
    if (target === '_blank' || opts.ctrlKey || opts.metaKey) {
      if (isFn(tab.onOpenTab)) {
        tab.onOpenTab(abs, { from: tab, background: !!(opts.ctrlKey || opts.metaKey) });
        return true;
      }
      // 沒有 chrome 接手時退化成同分頁導航。
    }
    if (sameDocument(tab.url, abs) && abs.indexOf('#') >= 0) {
      tab.navigate(abs);
      return true;
    }
    tab.navigate(abs, { referrer: tab.url });
    return true;
  }

  function filenameFromURL(url) {
    var path = parseURL(url).path;
    var seg = path.slice(path.lastIndexOf('/') + 1);
    return safeDecode(seg) || 'download';
  }

  function openSelect(tab, select) {
    var options = selectOptions(select).map(function (opt, i) {
      return {
        index: i,
        value: optionValue(opt),
        label: trim(textOf(opt)),
        selected: opt === selectedOption(select),
        disabled: isDisabled(opt)
      };
    });
    if (isFn(tab.onSelectRequest)) {
      tab.onSelectRequest(tab, select, options, function (chosenIndex) {
        applySelectChoice(tab, select, chosenIndex);
      });
      return true;
    }
    // 無 chrome 選單：循環切換到下一個可用選項。
    var current = options.findIndex(function (o) { return o.selected; });
    for (var step = 1; step <= options.length; step++) {
      var next = options[(current + step) % options.length];
      if (!next.disabled) {
        applySelectChoice(tab, select, next.index);
        break;
      }
    }
    return true;
  }

  function applySelectChoice(tab, select, index) {
    var opts = selectOptions(select);
    if (index < 0 || index >= opts.length) return false;
    opts.forEach(function (opt, i) {
      opt.selected = i === index;
      if (i === index) setAttr(opt, 'selected', '');
      else removeAttr(opt, 'selected');
    });
    try { select.selectedIndex = index; } catch (e) { /* 跳過 */ }
    setElementValue(select, optionValue(opts[index]));
    dispatchTo(tab, select, makeEvent('input'));
    dispatchTo(tab, select, makeEvent('change'));
    scheduleRelayout(tab, 'select');
    notify(tab, 'select');
    return true;
  }

  function handleMouseMove(tab, x, y, opts) {
    opts = opts || {};
    var pageX = x / tab.zoom + tab.scrollX;
    var pageY = y / tab.zoom + tab.scrollY;
    var hit = hitTestPage(tab, pageX, pageY);
    var node = hit.node;
    var previous = tab._hoverEl;
    if (previous !== node) {
      if (previous) {
        dispatchTo(tab, previous, makeEvent('mouseout',
          mouseEventProps(tab, x, y, { relatedTarget: node, buttons: 0 })));
        dispatchTo(tab, previous, makeEvent('mouseleave',
          mouseEventProps(tab, x, y, { relatedTarget: node, bubbles: false, buttons: 0 })));
      }
      tab._hoverEl = node;
      if (node) {
        dispatchTo(tab, node, makeEvent('mouseover',
          mouseEventProps(tab, x, y, { relatedTarget: previous, buttons: 0 })));
        dispatchTo(tab, node, makeEvent('mouseenter',
          mouseEventProps(tab, x, y, { relatedTarget: previous, bubbles: false, buttons: 0 })));
      }
      scheduleRelayout(tab, 'hover');
    }
    dispatchTo(tab, node, makeEvent('mousemove',
      mouseEventProps(tab, x, y, { buttons: opts.buttons || 0 })));

    var href = linkHrefOf(node);
    tab.statusText = href ? resolveRelative(tab.url, href) : '';
    var titled = closest(node, function (n) { return hasAttr(n, 'title'); });
    tab.hoverTitle = titled ? attr(titled, 'title') : '';
    tab._cursor = cursorForNode(node);

    // 按住拖曳 → 文字選取（近似：以節點文字為單位）
    if (opts.buttons && tab._mouseDownPos && tab._mouseDownPos.node) {
      updateSelectionDrag(tab, tab._mouseDownPos.node, node);
    }
    notify(tab, 'mousemove');
    return tab._cursor;
  }

  function updateSelectionDrag(tab, anchorNode, focusNode) {
    if (!anchorNode || !focusNode) return;
    var text;
    if (anchorNode === focusNode) {
      text = trim(textOf(anchorNode));
    } else {
      // 取兩節點之間在文件順序中的文字（粗略近似）。
      var all = [];
      var collecting = false;
      walkNodes(tab.doc, function (n) {
        if (n === anchorNode || n === focusNode) {
          collecting = !collecting;
          if (isElement(n)) all.push(textOf(n));
          return;
        }
        if (collecting && isTextNode(n)) all.push(textOf(n));
      });
      text = trim(all.join(' ').replace(/\s+/g, ' '));
      if (!text) text = trim(textOf(focusNode));
    }
    tab._selection = {
      anchorNode: anchorNode, anchorOffset: 0,
      focusNode: focusNode, focusOffset: textOf(focusNode).length,
      text: text
    };
  }

  function handleWheel(tab, dx, dy, opts) {
    opts = opts || {};
    if (opts.ctrlKey || opts.metaKey) {
      var factor = dy < 0 ? 1.1 : 1 / 1.1;
      tab.setZoom(tab.zoom * factor);
      return true;
    }
    var node = tab._hoverEl || bodyOf(tab.doc);
    var ev = makeEvent('wheel', {
      deltaX: dx, deltaY: dy, deltaMode: 0,
      clientX: opts.x || 0, clientY: opts.y || 0,
      ctrlKey: !!opts.ctrlKey
    });
    dispatchTo(tab, node, ev);
    if (ev.defaultPrevented) return false;
    tab.scrollBy(dx / tab.zoom, dy / tab.zoom);
    return true;
  }

  /* ================================================================
   * 十九、鍵盤互動
   * ================================================================ */

  var KEY_CODES = {
    Enter: 'Enter', Escape: 'Escape', Tab: 'Tab', Backspace: 'Backspace',
    Delete: 'Delete', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight',
    ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', Home: 'Home', End: 'End',
    PageUp: 'PageUp', PageDown: 'PageDown', ' ': 'Space'
  };

  function normalizeKeyEvent(input) {
    if (typeof input === 'string') {
      return {
        key: input, code: KEY_CODES[input] || '',
        ctrlKey: false, shiftKey: false, altKey: false, metaKey: false
      };
    }
    input = input || {};
    return {
      key: str(input.key || ''),
      code: str(input.code || KEY_CODES[input.key] || ''),
      ctrlKey: !!input.ctrlKey, shiftKey: !!input.shiftKey,
      altKey: !!input.altKey, metaKey: !!input.metaKey,
      repeat: !!input.repeat
    };
  }

  function editableElement(tab) {
    var el = tab.doc ? tab.doc.activeElement : null;
    if (!el || !isElement(el) || isDisabled(el)) return null;
    var tag = tagOf(el);
    if (tag === 'TEXTAREA') return el;
    if (tag === 'INPUT') {
      var t = inputType(el);
      if (['text', 'search', 'email', 'password', 'url', 'tel', 'number',
           'date', 'time'].indexOf(t) >= 0) return el;
      return null;
    }
    if (attr(el, 'contenteditable') !== null) return el;
    return null;
  }

  function handleKey(tab, input) {
    var k = normalizeKeyEvent(input);
    var focused = tab.doc ? tab.doc.activeElement : null;
    var target = (focused && isElement(focused)) ? focused : bodyOf(tab.doc);
    var editable = editableElement(tab);

    // 瀏覽器層級快捷鍵（chrome 可用 onShortcut 攔截）。
    if (handleShortcut(tab, k, editable)) return true;

    var downEv = makeEvent('keydown', k);
    dispatchTo(tab, target, downEv);
    var handled = downEv.defaultPrevented;

    if (!handled) {
      if (k.key === 'Tab') {
        moveFocus(tab, k.shiftKey ? -1 : 1);
        handled = true;
      } else if (editable) {
        handled = editWithKey(tab, editable, k);
      } else if (focused && (tagOf(focused) === 'BUTTON' ||
                 tagOf(focused) === 'A' || tagOf(focused) === 'SUMMARY') &&
                 (k.key === 'Enter' || k.key === ' ')) {
        dispatchTo(tab, focused, makeEvent('click'));
        activateNode(tab, focused, { box: findBoxForNode(tab.rootBox, focused) }, {});
        handled = true;
      } else if (focused && tagOf(focused) === 'SELECT' &&
                 (k.key === 'ArrowDown' || k.key === 'ArrowUp')) {
        var opts = selectOptions(focused);
        var current = opts.indexOf(selectedOption(focused));
        var nextIndex = clamp(current + (k.key === 'ArrowDown' ? 1 : -1),
          0, opts.length - 1);
        applySelectChoice(tab, focused, nextIndex);
        handled = true;
      } else if (!editable) {
        handled = scrollWithKey(tab, k);
      }
    }

    if (k.key.length === 1 && !k.ctrlKey && !k.metaKey) {
      var pressEv = makeEvent('keypress', k);
      dispatchTo(tab, target, pressEv);
    }
    var upEv = makeEvent('keyup', k);
    dispatchTo(tab, target, upEv);
    if (tab._caret) tab._caret.lastBlink = nowMs();
    notify(tab, 'key');
    return handled;
  }

  function handleShortcut(tab, k, editable) {
    var mod = k.ctrlKey || k.metaKey;
    if (k.key === 'F5' || (mod && (k.key === 'r' || k.key === 'R'))) {
      tab.reload();
      return true;
    }
    if (k.altKey && k.key === 'ArrowLeft') { tab.back(); return true; }
    if (k.altKey && k.key === 'ArrowRight') { tab.forward(); return true; }
    if (mod && (k.key === '+' || k.key === '=')) {
      tab.setZoom(tab.zoom * 1.1);
      return true;
    }
    if (mod && k.key === '-') {
      tab.setZoom(tab.zoom / 1.1);
      return true;
    }
    if (mod && k.key === '0') {
      tab.setZoom(1);
      return true;
    }
    if (mod && (k.key === 'l' || k.key === 'L')) {
      if (isFn(tab.onShortcut)) tab.onShortcut('focus-address-bar', tab);
      return true;
    }
    if (mod && (k.key === 'f' || k.key === 'F')) {
      if (isFn(tab.onShortcut)) tab.onShortcut('find', tab);
      return true;
    }
    if (mod && (k.key === 't' || k.key === 'T')) {
      if (isFn(tab.onShortcut)) tab.onShortcut('new-tab', tab);
      return true;
    }
    if (mod && (k.key === 'w' || k.key === 'W')) {
      if (isFn(tab.onShortcut)) tab.onShortcut('close-tab', tab);
      return true;
    }
    if (mod && (k.key === 'd' || k.key === 'D')) {
      store.addBookmark(tab.url, tab.title);
      notify(tab, 'bookmark');
      return true;
    }
    if (mod && (k.key === 's' || k.key === 'S')) {
      download(tab, tab.viewSource(), filenameFromURL(tab.url) || 'page.html');
      return true;
    }
    if (k.key === 'Escape') {
      if (tab.findState.query) { tab.clearFind(); return true; }
      if (editable) { blurElement(tab); return true; }
      if (tab.loading) { tab.stop(); return true; }
    }
    return false;
  }

  function scrollWithKey(tab, k) {
    var page = tab.height / tab.zoom * 0.9;
    switch (k.key) {
      case 'ArrowDown': tab.scrollBy(0, 40); return true;
      case 'ArrowUp': tab.scrollBy(0, -40); return true;
      case 'ArrowRight': tab.scrollBy(40, 0); return true;
      case 'ArrowLeft': tab.scrollBy(-40, 0); return true;
      case 'PageDown': tab.scrollBy(0, page); return true;
      case 'PageUp': tab.scrollBy(0, -page); return true;
      case 'Home': tab.scrollTo(tab.scrollX, 0); return true;
      case 'End':
        tab.scrollTo(tab.scrollX, documentHeight(tab));
        return true;
      case ' ':
        tab.scrollBy(0, k.shiftKey ? -page : page);
        return true;
      default: return false;
    }
  }

  function editWithKey(tab, el, k) {
    var isTextarea = tagOf(el) === 'TEXTAREA';
    var isContentEditable = attr(el, 'contenteditable') !== null &&
      tagOf(el) !== 'INPUT' && !isTextarea;
    var value = isContentEditable ? textOf(el) : elementValue(el);
    var caret = tab._caret && tab._caret.el === el
      ? tab._caret : { el: el, pos: value.length, anchor: value.length };
    var pos = clamp(caret.pos, 0, value.length);
    var anchor = clamp(caret.anchor !== undefined ? caret.anchor : pos, 0, value.length);
    var selStart = Math.min(pos, anchor);
    var selEnd = Math.max(pos, anchor);
    var mod = k.ctrlKey || k.metaKey;

    function commit(newValue, newPos, newAnchor) {
      if (isContentEditable) setTextContent(el, newValue);
      else setElementValue(el, newValue);
      tab._caret = {
        el: el, pos: newPos,
        anchor: newAnchor === undefined ? newPos : newAnchor,
        lastBlink: nowMs()
      };
      setSelectionRange(el, Math.min(newPos, tab._caret.anchor),
        Math.max(newPos, tab._caret.anchor));
      dispatchTo(tab, el, makeEvent('input', { data: null, inputType: 'insertText' }));
      scheduleRelayout(tab, 'input');
    }

    if (mod) {
      var lower = k.key.toLowerCase();
      if (lower === 'a') {
        tab._caret = { el: el, pos: value.length, anchor: 0, lastBlink: nowMs() };
        setSelectionRange(el, 0, value.length);
        notify(tab, 'select-all');
        return true;
      }
      if (lower === 'c' || lower === 'x') {
        var selected = value.slice(selStart, selEnd);
        tab._clipboard = selected;
        if (isFn(tab.onClipboardWrite)) tab.onClipboardWrite(selected);
        if (lower === 'x' && selStart !== selEnd && !hasAttr(el, 'readonly')) {
          commit(value.slice(0, selStart) + value.slice(selEnd), selStart);
        }
        return true;
      }
      if (lower === 'v') {
        var paste = tab._clipboard || '';
        if (isFn(tab.onClipboardRead)) {
          try { paste = str(tab.onClipboardRead() || paste); } catch (e) { /* 用內部剪貼簿 */ }
        }
        if (paste && !hasAttr(el, 'readonly')) {
          var singleLine = isTextarea ? paste : paste.replace(/[\r\n]+/g, ' ');
          commit(value.slice(0, selStart) + singleLine + value.slice(selEnd),
            selStart + singleLine.length);
        }
        return true;
      }
      if (k.key === 'ArrowLeft' || k.key === 'ArrowRight') {
        var wordPos = moveByWord(value, pos, k.key === 'ArrowRight' ? 1 : -1);
        tab._caret = { el: el, pos: wordPos, anchor: k.shiftKey ? anchor : wordPos, lastBlink: nowMs() };
        notify(tab, 'caret');
        return true;
      }
      return false;
    }

    switch (k.key) {
      case 'Backspace':
        if (hasAttr(el, 'readonly')) return true;
        if (selStart !== selEnd) {
          commit(value.slice(0, selStart) + value.slice(selEnd), selStart);
        } else if (pos > 0) {
          commit(value.slice(0, pos - 1) + value.slice(pos), pos - 1);
        }
        return true;
      case 'Delete':
        if (hasAttr(el, 'readonly')) return true;
        if (selStart !== selEnd) {
          commit(value.slice(0, selStart) + value.slice(selEnd), selStart);
        } else if (pos < value.length) {
          commit(value.slice(0, pos) + value.slice(pos + 1), pos);
        }
        return true;
      case 'ArrowLeft':
        moveCaret(tab, el, k.shiftKey ? pos - 1 : (selStart !== selEnd ? selStart : pos - 1),
          k.shiftKey ? anchor : undefined, value);
        return true;
      case 'ArrowRight':
        moveCaret(tab, el, k.shiftKey ? pos + 1 : (selStart !== selEnd ? selEnd : pos + 1),
          k.shiftKey ? anchor : undefined, value);
        return true;
      case 'ArrowUp':
        if (isTextarea) {
          moveCaret(tab, el, lineOffset(value, pos, -1),
            k.shiftKey ? anchor : undefined, value);
        } else {
          moveCaret(tab, el, 0, k.shiftKey ? anchor : undefined, value);
        }
        return true;
      case 'ArrowDown':
        if (isTextarea) {
          moveCaret(tab, el, lineOffset(value, pos, 1),
            k.shiftKey ? anchor : undefined, value);
        } else {
          moveCaret(tab, el, value.length, k.shiftKey ? anchor : undefined, value);
        }
        return true;
      case 'Home':
        moveCaret(tab, el, isTextarea ? lineStart(value, pos) : 0,
          k.shiftKey ? anchor : undefined, value);
        return true;
      case 'End':
        moveCaret(tab, el, isTextarea ? lineEnd(value, pos) : value.length,
          k.shiftKey ? anchor : undefined, value);
        return true;
      case 'Enter':
        if (isTextarea || isContentEditable) {
          if (!hasAttr(el, 'readonly')) {
            commit(value.slice(0, selStart) + '\n' + value.slice(selEnd), selStart + 1);
          }
          return true;
        }
        var form = closest(el, function (n) { return tagOf(n) === 'FORM'; });
        dispatchTo(tab, el, makeEvent('change'));
        if (form) {
          var submitter = findFirst(form, function (n) {
            var t = tagOf(n);
            return (t === 'BUTTON' &&
              str(attr(n, 'type') || 'submit').toLowerCase() === 'submit') ||
              (t === 'INPUT' && inputType(n) === 'submit');
          });
          submitForm(tab, form, submitter);
        }
        return true;
      default:
        break;
    }

    if (k.key.length === 1 && !k.altKey) {
      if (hasAttr(el, 'readonly')) return true;
      var maxLength = parseInt(attr(el, 'maxlength') || '', 10);
      var next = value.slice(0, selStart) + k.key + value.slice(selEnd);
      if (!isNaN(maxLength) && next.length > maxLength) return true;
      if (tagOf(el) === 'INPUT' && inputType(el) === 'number' &&
          !/^[0-9.+\-eE]$/.test(k.key)) {
        return true;
      }
      commit(next, selStart + 1);
      return true;
    }
    return false;
  }

  function moveCaret(tab, el, pos, anchor, value) {
    var clamped = clamp(pos, 0, value.length);
    tab._caret = {
      el: el, pos: clamped,
      anchor: anchor === undefined ? clamped : anchor,
      lastBlink: nowMs()
    };
    setSelectionRange(el, Math.min(clamped, tab._caret.anchor),
      Math.max(clamped, tab._caret.anchor));
    notify(tab, 'caret');
  }

  function moveByWord(value, pos, direction) {
    var i = pos;
    if (direction > 0) {
      while (i < value.length && /\s/.test(value[i])) i++;
      while (i < value.length && !/\s/.test(value[i])) i++;
    } else {
      i = Math.max(0, i - 1);
      while (i > 0 && /\s/.test(value[i])) i--;
      while (i > 0 && !/\s/.test(value[i - 1])) i--;
    }
    return i;
  }
  function lineStart(value, pos) {
    return value.lastIndexOf('\n', Math.max(0, pos - 1)) + 1;
  }
  function lineEnd(value, pos) {
    var idx = value.indexOf('\n', pos);
    return idx < 0 ? value.length : idx;
  }
  function lineOffset(value, pos, direction) {
    var start = lineStart(value, pos);
    var column = pos - start;
    if (direction < 0) {
      if (start === 0) return 0;
      var prevEnd = start - 1;
      var prevStart = lineStart(value, prevEnd);
      return Math.min(prevStart + column, prevEnd);
    }
    var end = lineEnd(value, pos);
    if (end >= value.length) return value.length;
    var nextStart = end + 1;
    var nextEnd = lineEnd(value, nextStart);
    return Math.min(nextStart + column, nextEnd);
  }

  /* ================================================================
   * 二十、頁內尋找（find in page）
   * ================================================================ */

  function findInPage(tab, query, opts) {
    opts = opts || {};
    var q = str(query);
    if (!q || !tab.doc) {
      tab.findState = freshFindState();
      notify(tab, 'find');
      return 0;
    }
    var caseSensitive = !!opts.caseSensitive;
    var needle = caseSensitive ? q : q.toLowerCase();
    var matches = [];
    walkNodes(tab.doc, function (node) {
      if (!isTextNode(node)) return;
      var parent = liftToElement(parentOf(node));
      var ptag = tagOf(parent);
      if (ptag === 'SCRIPT' || ptag === 'STYLE' || ptag === 'TITLE') return;
      var text = textOf(node);
      var haystack = caseSensitive ? text : text.toLowerCase();
      var from = 0;
      while (true) {
        var idx = haystack.indexOf(needle, from);
        if (idx < 0) break;
        matches.push({
          node: node,
          element: parent,
          index: idx,
          length: q.length,
          text: text.slice(idx, idx + q.length),
          context: text.slice(Math.max(0, idx - 20), idx + q.length + 20)
        });
        from = idx + Math.max(1, q.length);
        if (matches.length >= 1000) break;
      }
    });
    tab.findState = {
      query: q,
      count: matches.length,
      index: matches.length ? 0 : -1,
      matches: matches,
      caseSensitive: caseSensitive
    };
    if (matches.length) scrollToMatch(tab, 0);
    notify(tab, 'find');
    return matches.length;
  }

  function scrollToMatch(tab, index) {
    var match = tab.findState.matches[index];
    if (!match) return false;
    tab.findState.index = index;
    var box = findBoxForNode(tab.rootBox, match.node) ||
      findBoxForNode(tab.rootBox, match.element);
    if (box) {
      tab.scrollY = clamp(box.y - tab.height / tab.zoom / 3, 0,
        Math.max(0, documentHeight(tab) - tab.height / tab.zoom));
      tab.scrollX = clamp(box.x - 40, 0,
        Math.max(0, documentWidth(tab) - tab.width / tab.zoom));
    }
    notify(tab, 'find-next');
    return true;
  }

  function findStep(tab, direction) {
    var state = tab.findState;
    if (!state.count) return -1;
    var next = (state.index + direction + state.count) % state.count;
    scrollToMatch(tab, next);
    return next;
  }

  /* ================================================================
   * 二十一、繪製（render）
   * 優先 B.paint.paint；缺席時用內建文字渲染器。
   * ================================================================ */

  function renderTab(tab, ctx) {
    if (!ctx) return;
    var width = tab.width;
    var height = tab.height;
    ctxSave(ctx);
    try {
      // 背景
      setFill(ctx, pageBackground(tab));
      fillRect(ctx, 0, 0, width, height);

      if (tab.doc && B.paint && isFn(B.paint.paint) && tab.rootBox) {
        ctxSave(ctx);
        if (isFn(ctx.scale)) ctx.scale(tab.zoom, tab.zoom);
        if (isFn(ctx.translate)) ctx.translate(-tab.scrollX, -tab.scrollY);
        try {
          B.paint.paint(ctx, tab.rootBox, {
            scrollX: tab.scrollX,
            scrollY: tab.scrollY,
            zoom: tab.zoom,
            viewportWidth: width / tab.zoom,
            viewportHeight: height / tab.zoom,
            hover: tab._hoverEl,
            focus: tab.doc.activeElement,
            active: tab._activeEl,
            findMatches: tab.findState.matches,
            findIndex: tab.findState.index,
            selection: tab._selection,
            caret: tab._caret,
            document: tab.doc
          });
        } catch (err) {
          // paint 簽名不合時退回最簡呼叫，再不行就內建渲染。
          try { B.paint.paint(ctx, tab.rootBox); }
          catch (err2) {
            logPageError(tab, err2, '繪製');
            renderFallback(tab, ctx);
          }
        }
        ctxRestore(ctx);
        drawOverlays(tab, ctx);
      } else if (tab.doc) {
        ctxSave(ctx);
        if (isFn(ctx.scale)) ctx.scale(tab.zoom, tab.zoom);
        if (isFn(ctx.translate)) ctx.translate(-tab.scrollX, -tab.scrollY);
        renderFallback(tab, ctx);
        ctxRestore(ctx);
        drawOverlays(tab, ctx);
      } else {
        drawCenteredMessage(ctx, width, height, '尚未載入任何頁面');
      }

      if (tab.loading) drawLoadingBar(tab, ctx, width);
    } finally {
      ctxRestore(ctx);
    }
  }

  function pageBackground(tab) {
    var body = tab.doc ? bodyOf(tab.doc) : null;
    if (body && body._computed) {
      var bg = body._computed.backgroundColor || body._computed.background;
      if (bg && bg !== 'transparent') return bg;
    }
    var html = tab.doc ? documentElementOf(tab.doc) : null;
    if (html && html._computed && html._computed.backgroundColor &&
        html._computed.backgroundColor !== 'transparent') {
      return html._computed.backgroundColor;
    }
    return '#ffffff';
  }

  function renderFallback(tab, ctx) {
    var boxes = tab.rootBox && tab.rootBox.children
      ? tab.rootBox.children : [];
    if (!boxes.length) {
      // 連 fallback boxes 都沒有：直接畫文件文字。
      var text = trim(textOf(bodyOf(tab.doc)).replace(/\s+/g, ' '));
      var lines = wrapText(text, Math.max(20, Math.floor(tab.width / tab.zoom / 9)));
      setFill(ctx, '#1c2733');
      setFont(ctx, '16px sans-serif');
      lines.forEach(function (line, i) {
        fillText(ctx, line, 16, 32 + i * 24);
      });
      return;
    }
    boxes.forEach(function (box) {
      if (box.y + box.height < tab.scrollY ||
          box.y > tab.scrollY + tab.height / tab.zoom) return;
      var isLink = box.node && closest(box.node, function (n) {
        return tagOf(n) === 'A' && hasAttr(n, 'href');
      });
      setFill(ctx, isLink ? '#0b6bcb' : (box.heading ? '#0b3d66' : '#1c2733'));
      setFont(ctx, (box.heading ? 'bold ' : '') + (box.fontSize || 16) + 'px sans-serif');
      fillText(ctx, box.text || '', box.x, box.y + (box.fontSize || 16));
      if (isLink && isFn(ctx.fillRect)) {
        var w = measureText(ctx, box.text || '');
        fillRect(ctx, box.x, box.y + (box.fontSize || 16) + 3, w, 1);
      }
    });
  }

  function drawOverlays(tab, ctx) {
    ctxSave(ctx);
    if (isFn(ctx.scale)) ctx.scale(tab.zoom, tab.zoom);
    if (isFn(ctx.translate)) ctx.translate(-tab.scrollX, -tab.scrollY);

    // find 高亮
    if (tab.findState.count) {
      tab.findState.matches.forEach(function (match, i) {
        var box = findBoxForNode(tab.rootBox, match.node) ||
          findBoxForNode(tab.rootBox, match.element);
        if (!box) return;
        setFill(ctx, i === tab.findState.index
          ? 'rgba(255,150,0,0.55)' : 'rgba(255,230,0,0.45)');
        fillRect(ctx, box.x, box.y, box.width, box.height);
      });
    }

    // 焦點框
    var focused = tab.doc ? tab.doc.activeElement : null;
    if (focused && isElement(focused) && tagOf(focused) !== 'BODY') {
      var fbox = findBoxForNode(tab.rootBox, focused);
      if (fbox) {
        setStroke(ctx, '#0b6bcb');
        setLineWidth(ctx, 2 / tab.zoom);
        strokeRect(ctx, fbox.x - 1, fbox.y - 1, fbox.width + 2, fbox.height + 2);
      }
    }

    // 文字 caret（500ms 閃爍）
    if (tab._caret && tab._caret.el) {
      var blinkOn = Math.floor((nowMs() - tab._caret.lastBlink) / 530) % 2 === 0;
      tab._caret.blinkOn = blinkOn;
      if (blinkOn) {
        var cbox = findBoxForNode(tab.rootBox, tab._caret.el);
        if (cbox) {
          var value = elementValue(tab._caret.el);
          var ratio = value.length ? tab._caret.pos / value.length : 0;
          var cx = cbox.x + 6 + ratio * Math.max(0, cbox.width - 12);
          setStroke(ctx, '#1c2733');
          setLineWidth(ctx, 1.5 / tab.zoom);
          drawLine(ctx, cx, cbox.y + 4, cx, cbox.y + cbox.height - 4);
        }
      }
    }

    // 選取高亮（近似：框住 focus 節點）
    if (tab._selection && tab._selection.text && tab._selection.focusNode) {
      var sbox = findBoxForNode(tab.rootBox, tab._selection.focusNode);
      if (sbox) {
        setFill(ctx, 'rgba(11,107,203,0.25)');
        fillRect(ctx, sbox.x, sbox.y, sbox.width, sbox.height);
      }
    }
    ctxRestore(ctx);
  }

  function drawLoadingBar(tab, ctx, width) {
    var progress = tab._loadProgress !== undefined
      ? tab._loadProgress
      : Math.min(0.9, (nowMs() - tab._loadStartedAt) / 800);
    setFill(ctx, '#0b6bcb');
    fillRect(ctx, 0, 0, width * clamp(progress, 0, 1), 3);
  }

  function drawCenteredMessage(ctx, width, height, message) {
    setFill(ctx, '#5a6b7c');
    setFont(ctx, '16px sans-serif');
    if ('textAlign' in ctx) ctx.textAlign = 'center';
    fillText(ctx, message, width / 2, height / 2);
    if ('textAlign' in ctx) ctx.textAlign = 'left';
  }

  /* ---- ctx 防禦式包裝（headless stub 也能跑） ---- */
  function ctxSave(ctx) { if (isFn(ctx.save)) ctx.save(); }
  function ctxRestore(ctx) { if (isFn(ctx.restore)) ctx.restore(); }
  function setFill(ctx, color) { try { ctx.fillStyle = color; } catch (e) { /* 跳過 */ } }
  function setStroke(ctx, color) { try { ctx.strokeStyle = color; } catch (e) { /* 跳過 */ } }
  function setFont(ctx, font) { try { ctx.font = font; } catch (e) { /* 跳過 */ } }
  function setLineWidth(ctx, w) { try { ctx.lineWidth = w; } catch (e) { /* 跳過 */ } }
  function fillRect(ctx, x, y, w, h) {
    if (isFn(ctx.fillRect)) ctx.fillRect(x, y, w, h);
  }
  function strokeRect(ctx, x, y, w, h) {
    if (isFn(ctx.strokeRect)) ctx.strokeRect(x, y, w, h);
  }
  function fillText(ctx, text, x, y) {
    if (isFn(ctx.fillText)) ctx.fillText(str(text), x, y);
  }
  function measureText(ctx, text) {
    if (isFn(ctx.measureText)) {
      var m = ctx.measureText(str(text));
      if (m && typeof m.width === 'number') return m.width;
    }
    return str(text).length * 8;
  }
  function drawLine(ctx, x1, y1, x2, y2) {
    if (isFn(ctx.beginPath) && isFn(ctx.moveTo) &&
        isFn(ctx.lineTo) && isFn(ctx.stroke)) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    } else {
      fillRect(ctx, x1, y1, Math.max(1, x2 - x1), Math.max(1, y2 - y1));
    }
  }

  /* ================================================================
   * 二十二、下載
   * ================================================================ */

  var downloads = [];

  function download(tab, urlOrContent, filename) {
    var settings = store.getSettings();
    var dir = settings.downloadDir || '/home/user/Downloads';
    var name = sanitizeFilename(filename || 'download');
    var content;
    var sourceURL = null;
    var looksLikeURL = typeof urlOrContent === 'string' &&
      (isURLLike(urlOrContent) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(urlOrContent)) &&
      urlOrContent.indexOf('\n') < 0 && urlOrContent.length < 2048;
    if (looksLikeURL && tab) {
      sourceURL = resolveRelative(tab.url, urlOrContent);
      var result = fetchResource(tab, sourceURL, 'download', {});
      if (result.status >= 400) {
        var failed = {
          ok: false, filename: name, url: sourceURL,
          error: '下載失敗（' + result.status + '）', time: nowMs()
        };
        recordDownload(tab, failed);
        return failed;
      }
      content = result.body || '';
      if (!filename) name = sanitizeFilename(filenameFromURL(sourceURL));
    } else {
      content = str(urlOrContent);
    }
    var path = dir.replace(/\/$/, '') + '/' + name;
    var record = {
      ok: false,
      filename: name,
      path: path,
      url: sourceURL,
      size: byteLength(content),
      time: nowMs()
    };
    if (KOS.fs && isFn(KOS.fs.write)) {
      try {
        if (isFn(KOS.fs.mkdir)) {
          try { KOS.fs.mkdir(dir, true); } catch (e) { /* 已存在 */ }
        }
        // 同名檔案自動加序號，避免覆蓋。
        var finalPath = path;
        var counter = 1;
        while (isFn(KOS.fs.exists) && KOS.fs.exists(finalPath)) {
          var dot = name.lastIndexOf('.');
          var stem = dot > 0 ? name.slice(0, dot) : name;
          var ext = dot > 0 ? name.slice(dot) : '';
          finalPath = dir.replace(/\/$/, '') + '/' + stem +
            ' (' + counter + ')' + ext;
          counter += 1;
        }
        KOS.fs.write(finalPath, content);
        record.ok = true;
        record.path = finalPath;
        record.filename = finalPath.slice(finalPath.lastIndexOf('/') + 1);
      } catch (err) {
        record.error = '寫入檔案失敗：' + errText(err);
      }
    } else {
      record.error = '檔案系統（KOS.fs）不可用，無法儲存下載';
    }
    recordDownload(tab, record);
    if (tab && isFn(tab.onDownload)) {
      try { tab.onDownload(record); } catch (e) { /* 忽略 */ }
    }
    return record;
  }

  function recordDownload(tab, record) {
    downloads.unshift(record);
    if (downloads.length > 100) downloads.length = 100;
    if (tab) {
      tab.downloads.unshift(record);
      notify(tab, 'download');
    }
  }

  function sanitizeFilename(name) {
    var clean = str(name).replace(/[\\/:*?"<>|]/g, '_').trim();
    if (!clean || clean === '.' || clean === '..') clean = 'download';
    if (clean.length > 120) clean = clean.slice(0, 120);
    return clean;
  }

  /* ================================================================
   * 二十三、分頁（createTab）
   * ================================================================ */

  var tabRegistry = [];
  var tabCounter = 0;

  function createTab(opts) {
    opts = opts || {};
    var settings = store.getSettings();
    tabCounter += 1;
    var tab = {
      id: opts.id || ('tab-' + tabCounter),
      url: 'about:blank',
      title: '新分頁',
      favicon: '📄',
      loading: false,
      doc: null,
      rootBox: null,
      scrollX: 0,
      scrollY: 0,
      zoom: clamp(opts.zoom || settings.defaultZoom || 1, 0.25, 5),
      width: opts.width || 1024,
      height: opts.height || 768,
      history: [],
      historyIndex: -1,
      networkLog: [],
      consoleLog: [],
      downloads: [],
      findState: freshFindState(),
      statusText: '',
      hoverTitle: '',
      statusCode: 0,
      contentType: '',
      // chrome 端回呼（皆可選）
      onUpdate: opts.onUpdate || null,
      onOpenTab: opts.onOpenTab || null,
      onSelectRequest: opts.onSelectRequest || null,
      onAlert: opts.onAlert || null,
      onConfirm: opts.onConfirm || null,
      onPrompt: opts.onPrompt || null,
      onConsole: opts.onConsole || null,
      onNetwork: opts.onNetwork || null,
      onLoad: opts.onLoad || null,
      onDownload: opts.onDownload || null,
      onShortcut: opts.onShortcut || null,
      onContextMenu: opts.onContextMenu || null,
      onExternalLink: opts.onExternalLink || null,
      onCloseRequest: opts.onCloseRequest || null,
      onClipboardWrite: opts.onClipboardWrite || null,
      onClipboardRead: opts.onClipboardRead || null,
      onPageError: opts.onPageError || null,
      onPrint: opts.onPrint || null,
      // 內部狀態
      _global: null,
      _styleSheets: [],
      _timers: {},
      _intervals: {},
      _rafs: {},
      _windowListeners: {},
      _deferredScripts: [],
      _dialogs: [],
      _hoverEl: null,
      _activeEl: null,
      _focusedEl: null,
      _caret: null,
      _selection: null,
      _clipboard: '',
      _cursor: 'default',
      _loadId: 0,
      _stopRequested: false,
      _loadingScripts: false,
      _relayoutTimer: 0,
      _loadStartedAt: nowMs(),
      _loadedAt: 0,
      _source: '',
      _referrer: '',
      _windowName: opts.name || '',
      _destroyed: false,
      _lastClick: null,
      _mouseDownPos: null,
      _highlightEl: null,
      _consoleCounts: {},
      _consoleTimes: {}
    };

    /* ---- 導航 ---- */
    tab.navigate = function (input, navOpts) {
      navOpts = navOpts || {};
      if (tab._destroyed) return false;
      var raw = trim(input);
      if (!raw) return false;
      // javascript: 網址直接執行，不換頁。
      if (/^javascript:/i.test(raw)) {
        try {
          runScriptCode(tab, safeDecode(raw.slice('javascript:'.length)),
            tab._global, 'javascript: 網址');
        } catch (err) {
          logPageError(tab, err, 'javascript: 網址');
        }
        scheduleRelayout(tab, 'javascript-url');
        return true;
      }
      if (/^(mailto:|tel:|sms:)/i.test(raw)) {
        if (isFn(tab.onExternalLink)) tab.onExternalLink(raw, tab);
        return true;
      }
      var hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw);
      var parsed = hasScheme || isURLLike(raw) || navOpts.fromHistory
        ? parseURL(raw, navOpts.base)
        : parseURL(searchURL(raw));
      // 同文件 hash 變更：不重新載入，只捲動並推歷史。
      if (tab.doc && sameDocument(tab.url, parsed.href) &&
          parsed.hash && !navOpts.reload && !navOpts.method) {
        if (tab.history[tab.historyIndex]) {
          tab.history[tab.historyIndex].scrollY = tab.scrollY;
        }
        tab.url = parsed.href;
        if (!navOpts.fromHistory && navOpts.push !== false) {
          pushHistoryEntry(tab, parsed.href, navOpts.replace);
        }
        scrollToHash(tab, parsed.hash);
        dispatchTo(tab, tab.doc, makeEvent('hashchange', {
          oldURL: tab._referrer, newURL: parsed.href
        }));
        notify(tab, 'hashchange');
        return true;
      }
      return loadPage(tab, parsed.href, navOpts);
    };

    tab.back = function () {
      if (!tab.canGoBack()) return false;
      return tab._goToHistoryIndex(tab.historyIndex - 1);
    };
    tab.forward = function () {
      if (!tab.canGoForward()) return false;
      return tab._goToHistoryIndex(tab.historyIndex + 1);
    };
    tab.canGoBack = function () { return tab.historyIndex > 0; };
    tab.canGoForward = function () {
      return tab.historyIndex >= 0 && tab.historyIndex < tab.history.length - 1;
    };
    tab._goToHistoryIndex = function (index) {
      if (index < 0 || index >= tab.history.length) return false;
      if (tab.history[tab.historyIndex]) {
        tab.history[tab.historyIndex].scrollY = tab.scrollY;
      }
      var entry = tab.history[index];
      tab.historyIndex = index;
      // 同文件 hash 條目不用整頁重載。
      if (tab.doc && sameDocument(tab.url, entry.url)) {
        tab.url = entry.url;
        var hash = parseURL(entry.url).hash;
        if (hash) scrollToHash(tab, hash);
        else {
          tab.scrollY = entry.scrollY || 0;
          clampScroll(tab);
        }
        notify(tab, 'history');
        return true;
      }
      return loadPage(tab, entry.url, {
        fromHistory: true,
        push: false,
        scrollY: entry.scrollY || 0
      });
    };
    tab.reload = function () {
      if (!tab.url || tab.url === 'about:blank') {
        return loadPage(tab, tab.url || 'about:blank', { replace: true });
      }
      return loadPage(tab, tab.url, {
        replace: true, reload: true, scrollY: tab.scrollY
      });
    };
    tab.stop = function () {
      tab._stopRequested = true;
      tab._loadId += 1;
      tab.loading = false;
      notify(tab, 'stopped');
    };

    /* ---- 尺寸 / 縮放 / 捲動 ---- */
    tab.resize = function (w, h) {
      var changed = tab.width !== w || tab.height !== h;
      tab.width = Math.max(50, w || tab.width);
      tab.height = Math.max(50, h || tab.height);
      if (changed && tab.doc) {
        relayoutNow(tab, 'resize');
        dispatchTo(tab, tab.doc, makeEvent('resize', { bubbles: false }));
      }
      notify(tab, 'resize');
    };
    tab.setZoom = function (z) {
      var next = clamp(z, 0.25, 5);
      // 保持視窗中心對應的文件位置不變。
      var centerY = tab.scrollY + tab.height / tab.zoom / 2;
      tab.zoom = next;
      if (tab.doc) {
        relayoutNow(tab, 'zoom');
        tab.scrollY = centerY - tab.height / tab.zoom / 2;
        clampScroll(tab);
      }
      notify(tab, 'zoom');
      return tab.zoom;
    };
    tab.zoomIn = function () { return tab.setZoom(tab.zoom * 1.1); };
    tab.zoomOut = function () { return tab.setZoom(tab.zoom / 1.1); };
    tab.zoomReset = function () { return tab.setZoom(1); };
    tab.scrollTo = function (x, y) {
      var prevX = tab.scrollX;
      var prevY = tab.scrollY;
      tab.scrollX = Number(x) || 0;
      tab.scrollY = Number(y) || 0;
      clampScroll(tab);
      if (tab._global) {
        tab._global.pageXOffset = tab.scrollX;
        tab._global.pageYOffset = tab.scrollY;
      }
      if (tab.scrollX !== prevX || tab.scrollY !== prevY) {
        if (tab.doc) {
          dispatchTo(tab, tab.doc, makeEvent('scroll', { bubbles: true }));
        }
        notify(tab, 'scroll');
      }
    };
    tab.scrollBy = function (dx, dy) {
      tab.scrollTo(tab.scrollX + (Number(dx) || 0), tab.scrollY + (Number(dy) || 0));
    };
    tab.scrollToTop = function () { tab.scrollTo(tab.scrollX, 0); };
    tab.scrollToBottom = function () {
      tab.scrollTo(tab.scrollX, documentHeight(tab));
    };
    tab.documentHeight = function () { return documentHeight(tab); };
    tab.documentWidth = function () { return documentWidth(tab); };

    /* ---- 互動 ---- */
    tab.render = function (ctx) { renderTab(tab, ctx); };
    tab.handleClick = function (x, y, clickOpts) {
      return handleClick(tab, x, y, clickOpts || {});
    };
    tab.handleMouseMove = function (x, y, moveOpts) {
      return handleMouseMove(tab, x, y, moveOpts || {});
    };
    tab.handleMouseDown = function (x, y, downOpts) {
      downOpts = downOpts || {};
      tab._mouseDownPos = { x: x, y: y, node: tab._hoverEl };
      var pageX = x / tab.zoom + tab.scrollX;
      var pageY = y / tab.zoom + tab.scrollY;
      var hit = hitTestPage(tab, pageX, pageY);
      tab._mouseDownPos.node = hit.node;
      tab._activeEl = hit.node;
      dispatchTo(tab, hit.node, makeEvent('mousedown',
        mouseEventProps(tab, x, y, downOpts)));
      return hit.node;
    };
    tab.handleMouseUp = function (x, y, upOpts) {
      upOpts = upOpts || {};
      var pageX = x / tab.zoom + tab.scrollX;
      var pageY = y / tab.zoom + tab.scrollY;
      var hit = hitTestPage(tab, pageX, pageY);
      dispatchTo(tab, hit.node, makeEvent('mouseup',
        mouseEventProps(tab, x, y, upOpts)));
      tab._activeEl = null;
      notify(tab, 'mouseup');
      return hit.node;
    };
    tab.handleWheel = function (dx, dy, wheelOpts) {
      return handleWheel(tab, dx, dy, wheelOpts || {});
    };
    tab.handleKey = function (keyEvent) {
      return handleKey(tab, keyEvent);
    };
    tab.focusElement = function (el) { return focusElement(tab, el); };
    tab.blur = function () { blurElement(tab); };
    tab.hitTest = function (x, y) {
      return hitTestPage(tab, x / tab.zoom + tab.scrollX,
        y / tab.zoom + tab.scrollY);
    };

    /* ---- 尋找 ---- */
    tab.find = function (query, findOpts) {
      return findInPage(tab, query, findOpts || {});
    };
    tab.findNext = function () { return findStep(tab, 1); };
    tab.findPrev = function () { return findStep(tab, -1); };
    tab.clearFind = function () {
      tab.findState = freshFindState();
      notify(tab, 'find-clear');
    };

    /* ---- 內容存取 ---- */
    tab.viewSource = function () {
      if (tab._source) return tab._source;
      if (tab.doc && B.html && isFn(B.html.serialize)) {
        try { return B.html.serialize(tab.doc); } catch (e) { /* 落入文字版 */ }
      }
      return tab.doc ? textOf(tab.doc) : '';
    };
    tab.getHTML = function () {
      if (tab.doc && B.html && isFn(B.html.serialize)) {
        try { return B.html.serialize(tab.doc); } catch (e) { /* 用原始碼 */ }
      }
      return tab._source || '';
    };
    tab.getText = function () {
      return tab.doc ? trim(textOf(bodyOf(tab.doc)).replace(/[ \t]+/g, ' ')) : '';
    };
    tab.getSelectionText = function () {
      if (tab._selection && tab._selection.text) return tab._selection.text;
      var editable = editableElement(tab);
      if (editable && tab._caret) {
        var value = elementValue(editable);
        var start = Math.min(tab._caret.pos, tab._caret.anchor);
        var end = Math.max(tab._caret.pos, tab._caret.anchor);
        return value.slice(start, end);
      }
      return '';
    };
    tab.clearSelection = function () {
      tab._selection = null;
      notify(tab, 'selection-clear');
    };
    tab.selectAll = function () {
      var body = bodyOf(tab.doc);
      if (body) {
        tab._selection = {
          anchorNode: body, anchorOffset: 0,
          focusNode: body, focusOffset: textOf(body).length,
          text: trim(textOf(body))
        };
      }
      notify(tab, 'select-all');
    };

    /* ---- devtools ---- */
    tab.evaluate = function (code) {
      if (!tab._global) {
        return { ok: false, value: undefined, text: '頁面尚未載入', error: 'no-page' };
      }
      try {
        var value = runScriptCode(tab, str(code), tab._global, '主控台');
        scheduleRelayout(tab, 'evaluate');
        return { ok: true, value: value, text: formatValue(value) };
      } catch (err) {
        pushConsole(tab, 'error', [errText(err)]);
        return { ok: false, value: undefined, text: errText(err), error: err };
      }
    };
    tab.clearConsole = function () {
      tab.consoleLog.length = 0;
      notify(tab, 'console-clear');
    };
    tab.clearNetwork = function () {
      tab.networkLog.length = 0;
      notify(tab, 'network-clear');
    };
    tab.networkSummary = function () {
      var totalSize = 0;
      var totalTime = 0;
      var byType = {};
      tab.networkLog.forEach(function (entry) {
        totalSize += entry.size || 0;
        totalTime += entry.timeMs || 0;
        byType[entry.type] = (byType[entry.type] || 0) + 1;
      });
      return {
        requests: tab.networkLog.length,
        totalSize: totalSize,
        totalSizeText: formatBytes(totalSize),
        totalTimeMs: totalTime,
        byType: byType
      };
    };

    /* ---- 書籤 / 下載捷徑 ---- */
    tab.toggleBookmark = function () {
      var added = store.toggleBookmark(tab.url, tab.title);
      notify(tab, 'bookmark');
      return added;
    };
    tab.isBookmarked = function () { return store.isBookmarked(tab.url); };
    tab.download = function (urlOrContent, filename) {
      return download(tab, urlOrContent, filename);
    };
    tab.savePage = function () {
      return download(tab, tab.viewSource(),
        sanitizeFilename(tab.title || 'page') + '.html');
    };
    tab.print = function () {
      if (tab._global && isFn(tab._global.print)) tab._global.print();
    };

    tab.relayout = function () { relayoutNow(tab, 'manual'); };
    tab.destroy = function () {
      tab._destroyed = true;
      clearTabTimers(tab);
      tab._windowListeners = {};
      var index = tabRegistry.indexOf(tab);
      if (index >= 0) tabRegistry.splice(index, 1);
      notify(tab, 'destroy');
    };

    tabRegistry.push(tab);
    if (opts.url) {
      tab.navigate(opts.url);
    } else if (opts.loadHome) {
      tab.navigate(settings.homepage || HOME_URL);
    }
    return tab;
  }

  /* ================================================================
   * 二十四、對外 API
   * ================================================================ */

  B.runtime = {
    VERSION: VERSION,
    USER_AGENT: USER_AGENT,
    HOME_URL: HOME_URL,
    parseURL: parseURL,
    normalizeURL: normalizeURL,
    isURLLike: isURLLike,
    resolveRelative: resolveRelative,
    searchURL: searchURL,
    displayURL: displayURL,
    originOf: originOf,
    createTab: createTab,
    tabs: tabRegistry,
    getTab: function (id) {
      for (var i = 0; i < tabRegistry.length; i++) {
        if (tabRegistry[i].id === id) return tabRegistry[i];
      }
      return null;
    },
    closeTab: function (tabOrId) {
      var tab = typeof tabOrId === 'string'
        ? B.runtime.getTab(tabOrId) : tabOrId;
      if (tab && isFn(tab.destroy)) {
        tab.destroy();
        return true;
      }
      return false;
    },
    download: download,
    downloads: downloads,
    clearDownloads: function () { downloads.length = 0; },
    store: store,
    errorPageHTML: errorPageHTML,
    statusText: statusText,
    formatBytes: formatBytes,
    guessMime: guessMime,
    clearCookies: clearCookies,
    // 子系統就緒狀態，方便 chrome 顯示診斷資訊。
    subsystemStatus: function () {
      return {
        html: !!(B.html && isFn(B.html.parse)),
        css: !!(B.css && isFn(B.css.computeStyles)),
        layout: !!(B.layout && isFn(B.layout.layout)),
        paint: !!(B.paint && isFn(B.paint.paint)),
        js: !!(B.js && isFn(B.js.run)),
        pages: pagesAvailable()
      };
    }
  };
})();
