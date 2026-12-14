/* WhiskyBoss Everything — browser-ui.js
 * WhiskyBoss Browser 的瀏覽器外殼（chrome UI）：分頁列、工具列、網址列與建議、
 * 書籤列、主選單、尋找列、狀態列、canvas 檢視區與自訂捲軸、歷史／書籤／
 * 下載／設定／關於面板、alert/confirm/prompt/select 對話框、開發者工具
 * 容器、工作階段還原，以及多視窗支援。
 *
 * 引擎本體（HTML/CSS/layout/render/runtime/pages/devtools）由其他檔案提供，
 * 本檔只依賴約定好的契約並且處處防禦：子系統缺席時顯示繁中錯誤頁，
 * 書籤／歷史／設定退回 KOS.storage，devtools 退回內建簡易面板。
 *
 * 純 script、無模組、無外部相依，ES2019，可在 Node vm 中 headless 載入
 * （沒有 document 時只建立 B.ui 命名空間，不註冊 app、不碰 DOM）。
 */
var KOS = globalThis.KOS || (globalThis.KOS = {});

(function () {
  'use strict';

  var B = KOS.browser = KOS.browser || {};

  /* ================================================================
   * 一、常數
   * ================================================================ */

  var APP_ID = 'browser';
  var APP_NAME = 'WhiskyBoss Browser';
  var APP_ICON = '🌐';
  var APP_CATEGORY = '網路';
  var APP_WIDTH = 1100;
  var APP_HEIGHT = 720;

  var SESSION_KEY = 'browser:session';
  var FALLBACK_STORE_KEY = 'browser:fallback-store';
  var RECENT_SEARCH_KEY = 'browser:recent-searches';

  var DEFAULT_HOMEPAGE = 'kavalan://home';
  var NEW_TAB_URL = 'kavalan://newtab';
  var SEARCH_URL = 'kavalan://search?q=';
  var ABOUT_URL = 'kavalan://about';

  var ZOOM_LEVELS = [
    0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1,
    1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5
  ];
  var MIN_ZOOM = 0.25;
  var MAX_ZOOM = 5;

  var MAX_SUGGESTIONS = 8;
  var MAX_CLOSED_TABS = 25;
  var MAX_RECENT_SEARCHES = 12;
  var MAX_HISTORY_FALLBACK = 2000;

  var INTERNAL_SCHEMES = {
    'kavalan': true,
    'about': true,
    'view-source': true,
    'data': true,
    'blob': true,
    'file': true
  };

  var KNOWN_TLDS = {
    com: 1, net: 1, org: 1, edu: 1, gov: 1, io: 1, co: 1, tw: 1,
    jp: 1, cn: 1, hk: 1, uk: 1, de: 1, fr: 1, info: 1, biz: 1,
    me: 1, tv: 1, cc: 1, app: 1, dev: 1, site: 1, online: 1,
    xyz: 1, ai: 1, gg: 1, kr: 1, au: 1, ca: 1, us: 1
  };

  /* 內建頁面後備清單（B.pages 缺席時供建議與新分頁使用）。 */
  var FALLBACK_PAGES = [
    { url: 'kavalan://home', title: 'WhiskyBoss 首頁', icon: '🏠',
      description: '瀏覽器首頁與常用網站' },
    { url: 'kavalan://newtab', title: '新分頁', icon: '➕',
      description: '開啟新的空白分頁' },
    { url: 'kavalan://search', title: 'WhiskyBoss 搜尋', icon: '🔍',
      description: '搜尋內建網站與頁面' },
    { url: 'kavalan://whisky', title: '威士忌地圖', icon: '🥃',
      description: '世界威士忌酒廠地圖' },
    { url: 'kavalan://stocks', title: '股市資訊', icon: '📈',
      description: '台股即時看板' },
    { url: 'kavalan://flight', title: '飛行模擬器', icon: '✈️',
      description: '瀏覽器飛行模擬' },
    { url: 'kavalan://law', title: '法條查詢', icon: '⚖️',
      description: '中華民國法條文查詢' },
    { url: 'kavalan://games', title: '遊戲大廳', icon: '🎮',
      description: '內建小遊戲集合' },
    { url: 'kavalan://news', title: 'WhiskyBoss 新聞', icon: '📰',
      description: '示意新聞首頁' },
    { url: 'kavalan://weather', title: '天氣', icon: '🌤️',
      description: '台灣各地天氣' },
    { url: 'kavalan://about', title: '關於 WhiskyBoss Browser', icon: 'ℹ️',
      description: '引擎資訊與版本' },
    { url: 'kavalan://settings', title: '瀏覽器設定', icon: '⚙️',
      description: '首頁、縮放與瀏覽資料' },
    { url: 'kavalan://history', title: '歷史紀錄', icon: '🕘',
      description: '最近造訪的頁面' },
    { url: 'kavalan://bookmarks', title: '書籤', icon: '⭐',
      description: '已儲存的書籤' },
    { url: 'kavalan://downloads', title: '下載', icon: '⬇️',
      description: '下載檔案清單' }
  ];

  var SHORTCUTS = [
    ['Ctrl+T', '開啟新分頁'],
    ['Ctrl+W', '關閉目前分頁'],
    ['Ctrl+Shift+T', '重新開啟已關閉的分頁'],
    ['Ctrl+Tab / Ctrl+Shift+Tab', '切換到下一個／上一個分頁'],
    ['Ctrl+1 … Ctrl+8', '切換到第 1 … 8 個分頁'],
    ['Ctrl+9', '切換到最後一個分頁'],
    ['Ctrl+R / F5', '重新載入頁面'],
    ['Esc', '停止載入／關閉彈出視窗'],
    ['Ctrl+L / Alt+D', '聚焦網址列'],
    ['Ctrl+F', '在頁面中尋找'],
    ['Ctrl+G / Ctrl+Shift+G', '尋找下一個／上一個'],
    ['Ctrl+D', '加入書籤'],
    ['Ctrl+H', '歷史紀錄'],
    ['Ctrl+J', '下載'],
    ['Ctrl+Shift+O', '書籤管理員'],
    ['Ctrl+Shift+B', '顯示／隱藏書籤列'],
    ['Alt+← / Alt+→', '上一頁／下一頁'],
    ['Alt+Home', '回到首頁'],
    ['Ctrl+＋ / Ctrl+－ / Ctrl+0', '放大／縮小／重設縮放'],
    ['Ctrl+U', '檢視原始碼'],
    ['Ctrl+S', '儲存頁面到下載資料夾'],
    ['Ctrl+P', '列印（示意）'],
    ['Ctrl+N', '開啟新視窗'],
    ['F11', '全螢幕'],
    ['F12 / Ctrl+Shift+I', '開發者工具'],
    ['Ctrl+Shift+J', '開發者工具主控台'],
    ['Ctrl+/', '鍵盤快捷鍵說明'],
    ['空白鍵 / Shift+空白鍵', '向下／向上捲動一頁'],
    ['PageUp / PageDown', '向上／向下捲動一頁'],
    ['Home / End', '捲到頁面頂端／底端'],
    ['方向鍵', '捲動頁面']
  ];

  /* ================================================================
   * 二、小工具
   * ================================================================ */

  function clamp(v, lo, hi) {
    v = Number(v);
    if (!isFinite(v)) v = lo;
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function isFn(v) { return typeof v === 'function'; }

  function isObj(v) { return v !== null && typeof v === 'object'; }

  function str(v) { return v == null ? '' : String(v); }

  function trim(v) { return str(v).replace(/^\s+|\s+$/g, ''); }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  var uidCounter = 0;
  function uid(prefix) {
    uidCounter += 1;
    return (prefix || 'kb') + '-' + uidCounter + '-' +
      Math.floor(Math.random() * 1e6).toString(36);
  }

  function now() { return Date.now(); }

  function esc(s) {
    return str(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function debounce(fn, wait) {
    var timer = null;
    var lastArgs = null;
    var lastThis = null;
    function wrapped() {
      lastArgs = arguments;
      lastThis = this;
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () {
        timer = null;
        fn.apply(lastThis, lastArgs);
      }, wait || 120);
    }
    wrapped.cancel = function () {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    wrapped.flush = function () {
      if (!timer) return;
      clearTimeout(timer);
      timer = null;
      fn.apply(lastThis, lastArgs);
    };
    return wrapped;
  }

  function throttleFrame(fn) {
    var queued = false;
    return function () {
      if (queued) return;
      queued = true;
      var args = arguments;
      var self = this;
      requestFrame(function () {
        queued = false;
        fn.apply(self, args);
      });
    };
  }

  function requestFrame(fn) {
    if (typeof requestAnimationFrame === 'function') {
      return requestAnimationFrame(fn);
    }
    return setTimeout(function () { fn(now()); }, 16);
  }

  function cancelFrame(id) {
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(id);
    } else {
      clearTimeout(id);
    }
  }

  function safeCall(fn, thisArg, args) {
    if (!isFn(fn)) return undefined;
    try {
      return fn.apply(thisArg || null, args || []);
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[WhiskyBoss Browser]', e);
      }
      return undefined;
    }
  }

  function fmtBytes(n) {
    n = Number(n);
    if (!isFinite(n) || n < 0) return '—';
    if (n < 1024) return Math.round(n) + ' B';
    var units = ['KB', 'MB', 'GB', 'TB'];
    var v = n / 1024;
    var i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v = v / 1024;
      i += 1;
    }
    return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' ' + units[i];
  }

  function fmtDateTime(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    return d.getFullYear() + '/' + pad2(d.getMonth() + 1) + '/' +
      pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' +
      pad2(d.getMinutes());
  }

  function fmtTime(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function fmtRelative(ts) {
    var diff = now() - Number(ts || 0);
    if (!isFinite(diff) || diff < 0) return '剛剛';
    var sec = Math.floor(diff / 1000);
    if (sec < 45) return '剛剛';
    var min = Math.floor(sec / 60);
    if (min < 60) return min + ' 分鐘前';
    var hr = Math.floor(min / 60);
    if (hr < 24) return hr + ' 小時前';
    var day = Math.floor(hr / 24);
    if (day < 30) return day + ' 天前';
    var mon = Math.floor(day / 30);
    if (mon < 12) return mon + ' 個月前';
    return Math.floor(mon / 12) + ' 年前';
  }

  function dayLabel(ts) {
    var d = new Date(ts);
    var today = new Date();
    var yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);
    function sameDay(a, b) {
      return a.getFullYear() === b.getFullYear() &&
        a.getMonth() === b.getMonth() &&
        a.getDate() === b.getDate();
    }
    if (sameDay(d, today)) return '今天';
    if (sameDay(d, yesterday)) return '昨天';
    var week = ['日', '一', '二', '三', '四', '五', '六'];
    return d.getFullYear() + ' 年 ' + (d.getMonth() + 1) + ' 月 ' +
      d.getDate() + ' 日（週' + week[d.getDay()] + '）';
  }

  function dayKey(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' +
      pad2(d.getDate());
  }

  function truncate(s, max) {
    s = str(s);
    max = max || 60;
    if (s.length <= max) return s;
    return s.slice(0, max - 1) + '…';
  }

  function fileNameFromUrl(url, fallback) {
    var clean = str(url).split('#')[0].split('?')[0];
    clean = clean.replace(/\/+$/, '');
    var last = clean.slice(clean.lastIndexOf('/') + 1);
    try { last = decodeURIComponent(last); } catch (e) { /* keep raw */ }
    last = last.replace(/[\\/:*?"<>|]/g, '_');
    if (!last || last.indexOf('.') === -1) {
      return fallback || 'download';
    }
    return last;
  }

  function sanitizeFileName(name, fallback) {
    var out = trim(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
    out = out.replace(/^\.+/, '');
    if (!out) out = fallback || '未命名';
    if (out.length > 120) out = out.slice(0, 120);
    return out;
  }

  /* ================================================================
   * 三、KOS 契約防禦包裝
   * ================================================================ */

  function sGet(key, fallback) {
    try {
      if (KOS.storage && isFn(KOS.storage.get)) {
        var v = KOS.storage.get(key, fallback);
        return v === undefined ? fallback : v;
      }
    } catch (e) { /* storage 不可用 */ }
    return fallback;
  }

  function sSet(key, value) {
    try {
      if (KOS.storage && isFn(KOS.storage.set)) {
        KOS.storage.set(key, value);
        return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function sRemove(key) {
    try {
      if (KOS.storage && isFn(KOS.storage.remove)) {
        KOS.storage.remove(key);
        return true;
      }
      if (KOS.storage && isFn(KOS.storage.set)) {
        KOS.storage.set(key, null);
        return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function notify(title, body, icon) {
    try {
      if (isFn(KOS.notify)) KOS.notify(title, body, icon || APP_ICON);
    } catch (e) { /* ignore */ }
  }

  function emit(name, data) {
    try {
      if (KOS.bus && isFn(KOS.bus.emit)) KOS.bus.emit(name, data);
    } catch (e) { /* ignore */ }
  }

  function fs() { return KOS.fs || null; }

  function fsExists(path) {
    try {
      return !!(fs() && isFn(fs().exists) && fs().exists(path));
    } catch (e) {
      return false;
    }
  }

  function fsRead(path) {
    if (!fs() || !isFn(fs().read)) throw new Error('檔案系統尚未就緒');
    return fs().read(path);
  }

  function fsWrite(path, content) {
    if (!fs() || !isFn(fs().write)) throw new Error('檔案系統尚未就緒');
    return fs().write(path, content);
  }

  function ensureDir(path) {
    var f = fs();
    if (!f) return false;
    var parts = str(path).split('/').filter(Boolean);
    var cur = '';
    for (var i = 0; i < parts.length; i++) {
      cur += '/' + parts[i];
      if (!fsExists(cur)) {
        try {
          if (isFn(f.mkdir)) f.mkdir(cur);
        } catch (e) { /* 已存在或競態 */ }
      }
    }
    return fsExists(path);
  }

  function uniqueFsPath(dir, name) {
    var dot = name.lastIndexOf('.');
    var stem = dot > 0 ? name.slice(0, dot) : name;
    var ext = dot > 0 ? name.slice(dot) : '';
    var candidate = dir.replace(/\/+$/, '') + '/' + name;
    var n = 1;
    while (fsExists(candidate) && n < 1000) {
      candidate = dir.replace(/\/+$/, '') + '/' + stem +
        ' (' + n + ')' + ext;
      n += 1;
    }
    return candidate;
  }

  function openApp(id, args) {
    if (!isFn(KOS.openApp)) return null;
    try {
      return KOS.openApp(id, args || {});
    } catch (e) {
      return null;
    }
  }

  function openFile(path) {
    if (isFn(KOS.openFile)) {
      try {
        return KOS.openFile(path);
      } catch (e) { /* fall through */ }
    }
    return openApp('files', { path: path });
  }

  /* ================================================================
   * 四、URL 處理
   * ================================================================ */

  function parseUrlLoose(url) {
    var raw = trim(url);
    var out = {
      raw: raw,
      scheme: '',
      host: '',
      port: '',
      path: '',
      query: '',
      hash: '',
      rest: raw
    };
    var m = raw.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/);
    if (m) {
      out.scheme = m[1].toLowerCase();
      out.rest = m[2];
    }
    var rest = out.rest;
    var hashAt = rest.indexOf('#');
    if (hashAt >= 0) {
      out.hash = rest.slice(hashAt + 1);
      rest = rest.slice(0, hashAt);
    }
    var queryAt = rest.indexOf('?');
    if (queryAt >= 0) {
      out.query = rest.slice(queryAt + 1);
      rest = rest.slice(0, queryAt);
    }
    if (rest.slice(0, 2) === '//') {
      var after = rest.slice(2);
      var slash = after.indexOf('/');
      var authority = slash >= 0 ? after.slice(0, slash) : after;
      out.path = slash >= 0 ? after.slice(slash) : '/';
      var at = authority.lastIndexOf('@');
      if (at >= 0) authority = authority.slice(at + 1);
      var colon = authority.lastIndexOf(':');
      if (colon > 0 && /^\d+$/.test(authority.slice(colon + 1))) {
        out.host = authority.slice(0, colon).toLowerCase();
        out.port = authority.slice(colon + 1);
      } else {
        out.host = authority.toLowerCase();
      }
    } else {
      out.path = rest;
      if (out.scheme === 'kavalan' || out.scheme === 'about') {
        out.host = rest.replace(/^\/+/, '').split('/')[0].toLowerCase();
      }
    }
    return out;
  }

  function looksLikeHost(text) {
    var t = trim(text);
    if (!t || /\s/.test(t)) return false;
    var hostPart = t.split('/')[0].split('?')[0].split('#')[0];
    var colon = hostPart.lastIndexOf(':');
    if (colon > 0 && /^\d+$/.test(hostPart.slice(colon + 1))) {
      hostPart = hostPart.slice(0, colon);
    }
    if (hostPart === 'localhost') return true;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostPart)) return true;
    if (/^\[[0-9a-fA-F:]+\]$/.test(hostPart)) return true;
    var labels = hostPart.split('.');
    if (labels.length < 2) return false;
    for (var i = 0; i < labels.length; i++) {
      if (!/^[a-zA-Z0-9\u0080-\uffff]([a-zA-Z0-9\u0080-\uffff-]*[a-zA-Z0-9\u0080-\uffff])?$/.test(labels[i])) {
        return false;
      }
    }
    var tld = labels[labels.length - 1].toLowerCase();
    if (KNOWN_TLDS[tld]) return true;
    return /^[a-zA-Z]{2,}$/.test(tld) && labels.length >= 2 &&
      hostPart.indexOf('.') > 0 && tld.length <= 12;
  }

  function isSearchQuery(text) {
    var t = trim(text);
    if (!t) return false;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(t)) return false;
    if (t.charAt(0) === '/' || t.charAt(0) === '~') return false;
    return !looksLikeHost(t);
  }

  function normalizeUrl(input, opts) {
    opts = opts || {};
    var text = trim(input);
    if (!text) return opts.homepage || DEFAULT_HOMEPAGE;
    if (text === 'about:blank') return 'kavalan://newtab';
    if (text.slice(0, 2) === '//') return 'https:' + text;
    var schemeMatch = text.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
    if (schemeMatch) {
      var scheme = schemeMatch[1].toLowerCase();
      if (scheme === 'http' || scheme === 'https') return text;
      if (INTERNAL_SCHEMES[scheme]) return text;
      if (scheme === 'mailto' || scheme === 'tel') return text;
      /* 像 localhost:8080 這種 host:port 不是 scheme。 */
      if (/^\d+(\/|$)/.test(text.slice(schemeMatch[0].length))) {
        return 'http://' + text;
      }
      return text;
    }
    if (text.charAt(0) === '/' || text.slice(0, 2) === '~/') {
      return 'file://' + (text.charAt(0) === '~'
        ? '/home/user' + text.slice(1)
        : text);
    }
    if (looksLikeHost(text)) {
      var host = text.split('/')[0].split(':')[0];
      var local = host === 'localhost' ||
        /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
      return (local ? 'http://' : 'https://') + text;
    }
    return SEARCH_URL + encodeURIComponent(text);
  }

  function displayUrl(url) {
    var raw = str(url);
    if (!raw || raw === NEW_TAB_URL) return '';
    return raw;
  }

  function prettyUrl(url) {
    var p = parseUrlLoose(url);
    if (p.scheme === 'kavalan') {
      return 'kavalan://' + p.host + (p.path && p.path !== '/' + p.host
        ? '' : '');
    }
    if ((p.scheme === 'https' || p.scheme === 'http') && p.host) {
      var out = p.host + (p.port ? ':' + p.port : '');
      if (p.path && p.path !== '/') out += p.path;
      if (p.query) out += '?' + p.query;
      return out;
    }
    return str(url);
  }

  function hostOf(url) {
    var p = parseUrlLoose(url);
    if (p.host) return p.host;
    if (p.scheme) return p.scheme;
    return str(url);
  }

  function isSecureUrl(url) {
    var p = parseUrlLoose(url);
    return p.scheme === 'https' || p.scheme === 'kavalan' ||
      p.scheme === 'about' || p.scheme === 'file';
  }

  function securityInfo(url) {
    var p = parseUrlLoose(url);
    if (p.scheme === 'https') {
      return { icon: '🔒', label: '連線安全', level: 'secure',
        detail: '此頁面透過 HTTPS 載入（迷你引擎示意）。' };
    }
    if (p.scheme === 'kavalan' || p.scheme === 'about') {
      return { icon: '🌐', label: 'WhiskyBoss 內建頁面', level: 'internal',
        detail: '這是 WhiskyBoss Browser 內建的頁面，不經過網路。' };
    }
    if (p.scheme === 'file') {
      return { icon: '📄', label: '本機檔案', level: 'internal',
        detail: '這是虛擬檔案系統中的本機檔案。' };
    }
    if (p.scheme === 'http') {
      return { icon: '⚠️', label: '連線不安全', level: 'insecure',
        detail: '此頁面透過 HTTP 載入，傳輸內容未加密。' };
    }
    if (p.scheme === 'view-source') {
      return { icon: '🧾', label: '檢視原始碼', level: 'internal',
        detail: '正在檢視頁面原始碼。' };
    }
    return { icon: '🌐', label: '一般頁面', level: 'unknown',
      detail: '無法判斷此頁面的連線狀態。' };
  }

  function sameUrl(a, b) {
    return str(a).replace(/\/$/, '') === str(b).replace(/\/$/, '');
  }

  function searchQueryOf(url) {
    var p = parseUrlLoose(url);
    if (p.scheme !== 'kavalan' || p.host !== 'search') return null;
    var m = ('&' + p.query).match(/[?&]q=([^&]*)/);
    if (!m) return '';
    try {
      return decodeURIComponent(m[1].replace(/\+/g, ' '));
    } catch (e) {
      return m[1];
    }
  }

  /* ================================================================
   * 五、子系統存取（runtime / store / pages / devtools）
   * ================================================================ */

  function runtime() {
    return (B.runtime && isFn(B.runtime.createTab)) ? B.runtime : null;
  }

  function runtimeStore() {
    var rt = B.runtime;
    if (rt && rt.store && isObj(rt.store)) return rt.store;
    return null;
  }

  function devtoolsApi() {
    return (B.devtools && isFn(B.devtools.createPanel))
      ? B.devtools
      : null;
  }

  function normalizePageEntry(entry) {
    if (!entry) return null;
    if (typeof entry === 'string') {
      return { url: entry, title: entry, icon: '🌐', description: '' };
    }
    var url = entry.url || entry.href || entry.path || '';
    if (!url && entry.id) url = 'kavalan://' + entry.id;
    if (!url) return null;
    return {
      url: str(url),
      title: str(entry.title || entry.name || url),
      icon: str(entry.icon || entry.favicon || '🌐'),
      description: str(entry.description || entry.desc || '')
    };
  }

  function listPages() {
    var raw = null;
    try {
      if (B.pages && isFn(B.pages.list)) raw = B.pages.list();
      else if (Array.isArray(B.pages)) raw = B.pages;
      else if (Array.isArray(B.PAGES)) raw = B.PAGES;
    } catch (e) {
      raw = null;
    }
    var out = [];
    var seen = {};
    var source = (Array.isArray(raw) && raw.length) ? raw : FALLBACK_PAGES;
    for (var i = 0; i < source.length; i++) {
      var page = normalizePageEntry(source[i]);
      if (!page || seen[page.url]) continue;
      seen[page.url] = true;
      out.push(page);
    }
    return out;
  }

  function pageForUrl(url) {
    var pages = listPages();
    for (var i = 0; i < pages.length; i++) {
      if (sameUrl(pages[i].url, url)) return pages[i];
    }
    return null;
  }

  /* ---- 後備 store（runtime.store 缺席時用 KOS.storage） ---- */

  var fallbackStoreCache = null;

  function fallbackData() {
    if (fallbackStoreCache) return fallbackStoreCache;
    var saved = sGet(FALLBACK_STORE_KEY, null);
    if (!isObj(saved)) saved = {};
    fallbackStoreCache = {
      bookmarks: Array.isArray(saved.bookmarks) ? saved.bookmarks : [],
      history: Array.isArray(saved.history) ? saved.history : [],
      settings: isObj(saved.settings) ? saved.settings : {}
    };
    return fallbackStoreCache;
  }

  function persistFallback() {
    if (fallbackStoreCache) sSet(FALLBACK_STORE_KEY, fallbackStoreCache);
  }

  var fallbackStore = {
    getBookmarks: function () {
      return fallbackData().bookmarks.slice();
    },
    addBookmark: function (bm) {
      var data = fallbackData();
      var entry = normalizeBookmark(bm);
      if (!entry) return null;
      for (var i = 0; i < data.bookmarks.length; i++) {
        if (sameUrl(data.bookmarks[i].url, entry.url)) {
          data.bookmarks[i] = entry;
          persistFallback();
          return entry;
        }
      }
      data.bookmarks.push(entry);
      persistFallback();
      return entry;
    },
    removeBookmark: function (urlOrId) {
      var data = fallbackData();
      var before = data.bookmarks.length;
      data.bookmarks = data.bookmarks.filter(function (bm) {
        return bm.id !== urlOrId && !sameUrl(bm.url, urlOrId);
      });
      persistFallback();
      return data.bookmarks.length !== before;
    },
    isBookmarked: function (url) {
      var list = fallbackData().bookmarks;
      for (var i = 0; i < list.length; i++) {
        if (sameUrl(list[i].url, url)) return true;
      }
      return false;
    },
    getHistory: function () {
      return fallbackData().history.slice();
    },
    addHistory: function (entry) {
      var data = fallbackData();
      var item = normalizeHistoryEntry(entry);
      if (!item) return null;
      data.history.unshift(item);
      if (data.history.length > MAX_HISTORY_FALLBACK) {
        data.history.length = MAX_HISTORY_FALLBACK;
      }
      persistFallback();
      return item;
    },
    clearHistory: function () {
      fallbackData().history = [];
      persistFallback();
    },
    getSettings: function () {
      return Object.assign({}, fallbackData().settings);
    },
    saveSettings: function (settings) {
      fallbackData().settings = Object.assign({}, settings);
      persistFallback();
    }
  };

  function store() {
    return runtimeStore() || fallbackStore;
  }

  function normalizeBookmark(bm) {
    if (!bm) return null;
    if (typeof bm === 'string') bm = { url: bm };
    var url = str(bm.url || bm.href || '');
    if (!url) return null;
    return {
      id: str(bm.id || uid('bm')),
      url: url,
      title: str(bm.title || bm.name || url),
      icon: str(bm.icon || bm.favicon || ''),
      folder: str(bm.folder || ''),
      createdAt: Number(bm.createdAt || bm.time || bm.ts || now()),
      addedAt: Number(bm.addedAt || bm.createdAt || bm.time || now())
    };
  }

  function normalizeHistoryEntry(entry) {
    if (!entry) return null;
    if (typeof entry === 'string') entry = { url: entry };
    var url = str(entry.url || entry.href || '');
    if (!url) return null;
    var ts = Number(entry.time || entry.ts || entry.visitedAt ||
      entry.timestamp || entry.date || now());
    if (!isFinite(ts) || ts <= 0) ts = now();
    /* 有些實作用秒為單位。 */
    if (ts < 10000000000) ts = ts * 1000;
    return {
      id: str(entry.id || uid('hist')),
      url: url,
      title: str(entry.title || entry.name || url),
      icon: str(entry.icon || entry.favicon || ''),
      time: ts,
      ts: ts,
      visitCount: Number(entry.visitCount || entry.count || 1)
    };
  }

  function getBookmarks() {
    var list = safeCall(store().getBookmarks, store(), []);
    if (!Array.isArray(list)) return [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var bm = normalizeBookmark(list[i]);
      if (bm) out.push(bm);
    }
    return out;
  }

  function getHistory() {
    var list = safeCall(store().getHistory, store(), []);
    if (!Array.isArray(list)) return [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var item = normalizeHistoryEntry(list[i]);
      if (item) out.push(item);
    }
    out.sort(function (a, b) { return b.time - a.time; });
    return out;
  }

  function isBookmarked(url) {
    var st = store();
    if (isFn(st.isBookmarked)) {
      var v = safeCall(st.isBookmarked, st, [url]);
      if (typeof v === 'boolean') return v;
    }
    var list = getBookmarks();
    for (var i = 0; i < list.length; i++) {
      if (sameUrl(list[i].url, url)) return true;
    }
    return false;
  }

  function addBookmark(bm) {
    var entry = normalizeBookmark(bm);
    if (!entry) return null;
    var st = store();
    if (isFn(st.addBookmark)) {
      /* 不同實作可能收 (url,title) 或物件；先試物件。 */
      var result = safeCall(st.addBookmark, st, [entry]);
      if (result === undefined && runtimeStore() &&
          !isBookmarked(entry.url)) {
        /* 物件形式未生效才試 (url, title) 形式，避免重複加入。 */
        safeCall(st.addBookmark, st, [entry.url, entry.title]);
      }
    }
    emit('browser:bookmarks-changed', { added: entry });
    return entry;
  }

  function removeBookmark(urlOrId) {
    var st = store();
    var ok = false;
    if (isFn(st.removeBookmark)) {
      ok = safeCall(st.removeBookmark, st, [urlOrId]) !== false;
    }
    emit('browser:bookmarks-changed', { removed: urlOrId });
    return ok;
  }

  function addHistory(entry) {
    var item = normalizeHistoryEntry(entry);
    if (!item) return null;
    if (item.url === NEW_TAB_URL) return null;
    var st = store();
    if (isFn(st.addHistory)) {
      var result = safeCall(st.addHistory, st, [item]);
      if (result === undefined && runtimeStore()) {
        /* 可能是 addHistory(url, title) 形式；但物件形式若已成功
           也會回 undefined，重複呼叫會多一筆。先檢查是否已寫入。 */
        var hist = getHistory();
        var found = false;
        for (var i = 0; i < Math.min(hist.length, 5); i++) {
          if (sameUrl(hist[i].url, item.url) &&
              Math.abs(hist[i].time - item.time) < 3000) {
            found = true;
            break;
          }
        }
        if (!found) safeCall(st.addHistory, st, [item.url, item.title]);
      }
    }
    return item;
  }

  function clearHistory() {
    var st = store();
    if (isFn(st.clearHistory)) safeCall(st.clearHistory, st, []);
    emit('browser:history-changed', { cleared: true });
  }

  /* ---- 設定 ---- */

  var DEFAULT_SETTINGS = {
    homepage: DEFAULT_HOMEPAGE,
    searchEngine: 'kavalan',
    showBookmarksBar: true,
    showStatusBar: true,
    defaultZoom: 1,
    restoreSession: true,
    confirmCloseMultiple: true,
    smoothScrolling: true,
    downloadFolder: '/home/user/Downloads',
    devtoolsPosition: 'bottom',
    openLinksInNewTab: false,
    showHomeButton: true,
    tabWidth: 'normal'
  };

  function loadSettings() {
    var raw = null;
    var st = store();
    if (isFn(st.getSettings)) raw = safeCall(st.getSettings, st, []);
    if (!isObj(raw)) raw = {};
    var merged = Object.assign({}, DEFAULT_SETTINGS, raw);
    merged.homepage = trim(merged.homepage) || DEFAULT_HOMEPAGE;
    merged.searchEngine = 'kavalan';
    merged.defaultZoom = clamp(Number(merged.defaultZoom) || 1,
      MIN_ZOOM, MAX_ZOOM);
    merged.showBookmarksBar = merged.showBookmarksBar !== false;
    merged.showStatusBar = merged.showStatusBar !== false;
    merged.restoreSession = merged.restoreSession !== false;
    merged.confirmCloseMultiple =
      merged.confirmCloseMultiple !== false;
    merged.smoothScrolling = merged.smoothScrolling !== false;
    merged.showHomeButton = merged.showHomeButton !== false;
    merged.openLinksInNewTab = merged.openLinksInNewTab === true;
    merged.downloadFolder = trim(merged.downloadFolder) ||
      DEFAULT_SETTINGS.downloadFolder;
    if (['bottom', 'right', 'left'].indexOf(merged.devtoolsPosition) < 0) {
      merged.devtoolsPosition = 'bottom';
    }
    if (['compact', 'normal', 'wide'].indexOf(merged.tabWidth) < 0) {
      merged.tabWidth = 'normal';
    }
    return merged;
  }

  function saveSettings(settings) {
    var st = store();
    var payload = Object.assign({}, settings);
    if (isFn(st.saveSettings)) {
      var result = safeCall(st.saveSettings, st, [payload]);
      if (result === undefined && runtimeStore()) {
        /* 可能是 saveSettings(partial) 已成功；不重試，避免覆寫。 */
      }
    } else if (isFn(st.setSettings)) {
      safeCall(st.setSettings, st, [payload]);
    }
    emit('browser:settings-changed', { settings: payload });
    return payload;
  }

  /* ---- 下載 ---- */

  var fallbackDownloads = [];

  function normalizeDownload(item, index) {
    if (!item) return null;
    if (typeof item === 'string') item = { path: item };
    var path = str(item.path || item.filePath || item.savedTo || '');
    var url = str(item.url || item.href || '');
    var name = str(item.name || item.filename || item.fileName ||
      (path ? path.slice(path.lastIndexOf('/') + 1) : '') ||
      fileNameFromUrl(url, 'download'));
    var total = Number(item.total || item.size || item.totalBytes || 0);
    var received = Number(item.received || item.downloaded ||
      item.loaded || item.bytes || 0);
    var state = str(item.state || item.status || '');
    if (!state) {
      if (item.done || item.complete || item.completed) state = 'complete';
      else if (item.error) state = 'error';
      else if (total > 0 && received >= total) state = 'complete';
      else state = 'progressing';
    }
    if (state === 'completed' || state === 'done' || state === 'finished') {
      state = 'complete';
    }
    if (state === 'failed' || state === 'interrupted') state = 'error';
    if (state === 'in-progress' || state === 'downloading') {
      state = 'progressing';
    }
    var started = Number(item.startedAt || item.time || item.ts ||
      item.createdAt || 0);
    if (started > 0 && started < 10000000000) started = started * 1000;
    return {
      id: str(item.id || ('dl-' + index + '-' + name)),
      name: name,
      url: url,
      path: path,
      total: isFinite(total) ? total : 0,
      received: isFinite(received) ? received : 0,
      state: state,
      error: str(item.error || ''),
      startedAt: started || now(),
      raw: item
    };
  }

  function getDownloads() {
    var raw = null;
    var rt = B.runtime;
    try {
      if (rt && Array.isArray(rt.downloads)) raw = rt.downloads;
      else if (rt && rt.downloads && isFn(rt.downloads.list)) {
        raw = rt.downloads.list();
      } else if (rt && isFn(rt.getDownloads)) {
        raw = rt.getDownloads();
      }
    } catch (e) {
      raw = null;
    }
    var source = Array.isArray(raw) ? raw : fallbackDownloads;
    var out = [];
    for (var i = 0; i < source.length; i++) {
      var item = normalizeDownload(source[i], i);
      if (item) out.push(item);
    }
    out.sort(function (a, b) { return b.startedAt - a.startedAt; });
    return out;
  }

  function recordFallbackDownload(item) {
    fallbackDownloads.unshift(item);
    if (fallbackDownloads.length > 100) fallbackDownloads.length = 100;
    return item;
  }

  function clearCompletedDownloads() {
    var rt = B.runtime;
    var handled = false;
    try {
      if (rt && rt.downloads && isFn(rt.downloads.clearCompleted)) {
        rt.downloads.clearCompleted();
        handled = true;
      } else if (rt && rt.downloads && isFn(rt.downloads.clear)) {
        rt.downloads.clear();
        handled = true;
      } else if (rt && Array.isArray(rt.downloads)) {
        for (var i = rt.downloads.length - 1; i >= 0; i--) {
          var item = normalizeDownload(rt.downloads[i], i);
          if (item && item.state !== 'progressing') {
            rt.downloads.splice(i, 1);
          }
        }
        handled = true;
      }
    } catch (e) { /* ignore */ }
    if (!handled) {
      fallbackDownloads = fallbackDownloads.filter(function (item) {
        return item.state === 'progressing';
      });
    }
  }

  /* ================================================================
   * 六、公開 API 組裝
   * ================================================================ */

  function assemblePublicApi() {
    if (!isFn(B.createTab)) {
      B.createTab = function (opts) {
        var rt = runtime();
        if (!rt) {
          throw new Error('WhiskyBoss Browser runtime 尚未載入');
        }
        return rt.createTab(opts || {});
      };
    }
    if (!isFn(B.openBrowser)) {
      B.openBrowser = function (url, opts) {
        opts = opts || {};
        var args = Object.assign({}, opts, url ? { url: url } : {});
        var win = openApp(APP_ID, args);
        if (!win && typeof document !== 'undefined') {
          notify('無法開啟瀏覽器',
            'WhiskyBoss Browser 尚未註冊或視窗管理員未就緒。', '⚠️');
        }
        return win;
      };
    }
    if (B.parseHTML === undefined && B.html && isFn(B.html.parse)) {
      B.parseHTML = B.html.parse;
    }
    if (B.parseCSS === undefined && B.css && isFn(B.css.parse)) {
      B.parseCSS = B.css.parse;
    }
    if (B.layout === undefined && B.layoutEngine) {
      B.layout = B.layoutEngine;
    }
    /* layout / render 可能是命名空間物件或函式；只在缺席時補別名，
       絕不覆寫子系統自己的命名空間。 */
    if (B.render === undefined && B.renderer) {
      B.render = B.renderer;
    }
    if (B.PAGES === undefined) {
      var pages = listPages();
      if (pages.length) B.PAGES = pages;
    }
    return B;
  }

  function engineStatus() {
    return {
      html: !!(B.html && isFn(B.html.parse)),
      css: !!(B.css && (isFn(B.css.parse) || isObj(B.css))),
      dom: !!B.dom,
      layout: !!B.layout,
      render: !!B.render,
      runtime: !!runtime(),
      pages: !!(B.pages && isFn(B.pages.list)),
      devtools: !!devtoolsApi(),
      store: !!runtimeStore()
    };
  }

  function engineStatusLabel(ok) {
    return ok ? '已載入' : '未載入（使用後備）';
  }

  /* ================================================================
   * 七、DOM 小工具（只在 open() 之後呼叫）
   * ================================================================ */

  function el(tag, className, text, parent) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    if (parent) parent.appendChild(node);
    return node;
  }

  function setAttrs(node, attrs) {
    if (!attrs) return node;
    for (var key in attrs) {
      if (!Object.prototype.hasOwnProperty.call(attrs, key)) continue;
      var value = attrs[key];
      if (value === null || value === undefined || value === false) {
        node.removeAttribute(key);
      } else if (value === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(value));
      }
    }
    return node;
  }

  function on(node, event, handler, options) {
    if (!node || !isFn(node.addEventListener)) return function () {};
    node.addEventListener(event, handler, options || false);
    return function () {
      node.removeEventListener(event, handler, options || false);
    };
  }

  function iconButton(className, icon, title, parent, handler) {
    var btn = el('button', 'kb-icon-btn ' + (className || ''), null, parent);
    btn.type = 'button';
    btn.title = title || '';
    btn.setAttribute('aria-label', title || icon);
    var span = el('span', 'kb-icon-btn-glyph', icon, btn);
    span.setAttribute('aria-hidden', 'true');
    if (handler) on(btn, 'click', handler);
    return btn;
  }

  function textButton(className, label, parent, handler, title) {
    var btn = el('button', 'kb-btn ' + (className || ''), label, parent);
    btn.type = 'button';
    if (title) btn.title = title;
    if (handler) on(btn, 'click', handler);
    return btn;
  }

  function setDisabled(btn, disabled) {
    if (!btn) return;
    btn.disabled = !!disabled;
    btn.classList.toggle('kb-is-disabled', !!disabled);
    btn.setAttribute('aria-disabled', disabled ? 'true' : 'false');
  }

  function faviconNode(favicon, className) {
    var wrap = el('span', 'kb-favicon ' + (className || ''));
    wrap.setAttribute('aria-hidden', 'true');
    var value = trim(favicon);
    if (/^(https?:|data:|blob:)/i.test(value)) {
      var img = el('img', 'kb-favicon-img', null, wrap);
      img.alt = '';
      img.draggable = false;
      img.src = value;
      on(img, 'error', function () {
        wrap.innerHTML = '';
        el('span', 'kb-favicon-glyph', '🌐', wrap);
      });
    } else {
      el('span', 'kb-favicon-glyph', value || '🌐', wrap);
    }
    return wrap;
  }

  function clearNode(node) {
    if (node) node.innerHTML = '';
  }

  function isEditableTarget(node) {
    if (!node || !node.tagName) return false;
    var tag = String(node.tagName).toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      return true;
    }
    return node.isContentEditable === true;
  }

  function closestWithClass(node, className, boundary) {
    var cur = node;
    while (cur && cur !== boundary) {
      if (cur.classList && cur.classList.contains(className)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  /* ================================================================
   * 八、內部分頁（runtime 缺席 / 原始碼 / 閱讀模式）
   *     形狀與 runtime tab 契約相同，canvas 直接繪製。
   * ================================================================ */

  function wrapTextLines(ctx, text, maxWidth) {
    var lines = [];
    var paragraphs = str(text).split('\n');
    for (var p = 0; p < paragraphs.length; p++) {
      var para = paragraphs[p];
      if (!para) {
        lines.push('');
        continue;
      }
      var current = '';
      var tokens = para.split(/(\s+)/);
      for (var i = 0; i < tokens.length; i++) {
        var token = tokens[i];
        if (!token) continue;
        /* 超長 token（例如網址）逐字切。 */
        while (token.length > 1 &&
               ctx.measureText(token).width > maxWidth) {
          var cut = token.length - 1;
          while (cut > 1 &&
                 ctx.measureText(token.slice(0, cut)).width > maxWidth) {
            cut -= 1;
          }
          if (current) {
            lines.push(current);
            current = '';
          }
          lines.push(token.slice(0, cut));
          token = token.slice(cut);
        }
        var candidate = current + token;
        if (current && ctx.measureText(candidate).width > maxWidth) {
          lines.push(current.replace(/\s+$/, ''));
          current = token.replace(/^\s+/, '');
        } else {
          current = candidate;
        }
      }
      lines.push(current.replace(/\s+$/, ''));
    }
    return lines;
  }

  function createInternalTab(spec) {
    spec = spec || {};
    var historyStack = [];
    var historyIndex = -1;
    var destroyed = false;

    var tab = {
      url: spec.url || NEW_TAB_URL,
      title: spec.title || '新分頁',
      favicon: spec.favicon || '🌐',
      loading: false,
      scrollY: 0,
      scrollX: 0,
      zoom: spec.zoom || 1,
      width: spec.width || 900,
      height: spec.height || 600,
      doc: null,
      rootBox: null,
      networkLog: [],
      consoleLog: [],
      internal: true,
      kind: spec.kind || 'error',
      bodyText: spec.bodyText || '',
      sourceText: spec.sourceText || '',
      links: spec.links || [],
      onUpdate: spec.onUpdate || null,
      onOpenTab: spec.onOpenTab || null
    };

    function changed() {
      tab.rootBox = {
        x: 0,
        y: 0,
        width: tab.width,
        height: tab.contentHeight || tab.height
      };
      if (isFn(tab.onUpdate)) safeCall(tab.onUpdate, null, [tab]);
    }

    tab.navigate = function (url) {
      var target = normalizeUrl(url);
      if (historyIndex < historyStack.length - 1) {
        historyStack.length = historyIndex + 1;
      }
      historyStack.push(target);
      historyIndex = historyStack.length - 1;
      applyUrl(target);
    };

    function applyUrl(url) {
      tab.url = url;
      tab.scrollY = 0;
      tab.scrollX = 0;
      tab.loading = false;
      if (tab.kind === 'source' || tab.kind === 'reader') {
        /* 內容由建立者注入，導覽只更新網址。 */
        changed();
        return;
      }
      var page = pageForUrl(url);
      var query = searchQueryOf(url);
      if (query !== null) {
        tab.title = query ? query + ' - WhiskyBoss 搜尋' : 'WhiskyBoss 搜尋';
        tab.favicon = '🔍';
        tab.heading = query ? '「' + query + '」的搜尋結果' : 'WhiskyBoss 搜尋';
        tab.bodyText = runtime()
          ? ''
          : '瀏覽器引擎（runtime）尚未載入，無法顯示搜尋結果。\n' +
            '請確認 browser-runtime.js 已在 browser-ui.js 之前載入，' +
            '或從下方常用頁面開始。';
      } else if (page) {
        tab.title = page.title;
        tab.favicon = page.icon || '🌐';
        tab.heading = page.title;
        tab.bodyText =
          '瀏覽器引擎（runtime）尚未載入，無法渲染「' + page.title +
          '」。\n這是後備錯誤頁：外殼功能（分頁、書籤、歷史、設定）' +
          '仍可使用，頁面內容需等引擎就緒。';
      } else {
        tab.title = hostOf(url) || url;
        tab.favicon = '⚠️';
        tab.heading = '無法顯示這個網頁';
        tab.bodyText =
          '瀏覽器引擎（runtime）尚未載入，無法載入 ' + url + '。\n' +
          '請檢查 index.html 的 script 載入順序：browser-ui.js 應在 ' +
          'browser-runtime.js 與 browser-pages.js 之後載入。';
      }
      tab.links = listPages().slice(0, 10).map(function (p) {
        return { label: (p.icon || '🌐') + '  ' + p.title, url: p.url };
      });
      changed();
    }

    tab.back = function () {
      if (historyIndex <= 0) return false;
      historyIndex -= 1;
      applyUrl(historyStack[historyIndex]);
      return true;
    };

    tab.forward = function () {
      if (historyIndex >= historyStack.length - 1) return false;
      historyIndex += 1;
      applyUrl(historyStack[historyIndex]);
      return true;
    };

    tab.canGoBack = function () { return historyIndex > 0; };
    tab.canGoForward = function () {
      return historyIndex < historyStack.length - 1;
    };

    tab.reload = function () {
      tab.loading = true;
      changed();
      setTimeout(function () {
        if (destroyed) return;
        tab.loading = false;
        applyUrl(tab.url);
      }, 220);
    };

    tab.stop = function () {
      tab.loading = false;
      changed();
    };

    tab.resize = function (width, height) {
      tab.width = Math.max(120, Math.round(width || tab.width));
      tab.height = Math.max(120, Math.round(height || tab.height));
    };

    tab.setZoom = function (zoom) {
      tab.zoom = clamp(Number(zoom) || 1, MIN_ZOOM, MAX_ZOOM);
      changed();
      return tab.zoom;
    };

    tab.viewSource = function () {
      if (tab.sourceText) return tab.sourceText;
      return '<!DOCTYPE html>\n<html lang="zh-Hant">\n<head>\n' +
        '  <meta charset="utf-8">\n  <title>' + esc(tab.title) +
        '</title>\n</head>\n<body>\n  <h1>' + esc(tab.heading || tab.title) +
        '</h1>\n  <p>' + esc(tab.bodyText) + '</p>\n</body>\n</html>\n';
    };

    tab.evaluate = function () {
      return undefined;
    };

    tab.find = function (query) {
      var text = (tab.sourceText || tab.bodyText || '').toLowerCase();
      var q = trim(query).toLowerCase();
      if (!q) return { count: 0, index: -1 };
      var count = 0;
      var at = text.indexOf(q);
      while (at >= 0) {
        count += 1;
        at = text.indexOf(q, at + q.length);
      }
      return { count: count, index: count ? 0 : -1 };
    };

    tab.findNext = function () { return tab.find(''); };
    tab.findPrev = function () { return tab.find(''); };

    tab.handleWheel = function () { return false; };
    tab.handleKey = function () { return false; };

    tab.linkAt = function (x, y) {
      var boxes = tab._linkBoxes || [];
      for (var i = 0; i < boxes.length; i++) {
        var b = boxes[i];
        if (x >= b.x && x <= b.x + b.width &&
            y >= b.y && y <= b.y + b.height) {
          return b;
        }
      }
      return null;
    };

    tab.handleMouseMove = function (x, y) {
      var link = tab.linkAt(x, y);
      if (link) return { cursor: 'pointer', href: link.url };
      if (tab.kind === 'source' || tab.kind === 'reader') {
        return { cursor: 'text', href: '' };
      }
      return { cursor: 'default', href: '' };
    };

    tab.handleClick = function (x, y, opts) {
      var link = tab.linkAt(x, y);
      if (!link) return false;
      if (opts && (opts.ctrlKey || opts.metaKey || opts.button === 1)) {
        if (isFn(tab.onOpenTab)) tab.onOpenTab(link.url, { background: true });
        return true;
      }
      tab.navigate(link.url);
      return true;
    };

    tab.destroy = function () {
      destroyed = true;
      tab._linkBoxes = [];
    };

    tab.render = function (ctx) {
      if (!ctx) return;
      var w = tab.width;
      var h = tab.height;
      var zoom = tab.zoom || 1;
      ctx.save();
      ctx.scale(zoom, zoom);
      if (tab.kind === 'source') renderSource(ctx, w, h);
      else if (tab.kind === 'reader') renderReader(ctx, w, h);
      else renderErrorPage(ctx, w, h);
      ctx.restore();
    };

    function pageBackground(ctx, w, h, color) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, w / (tab.zoom || 1) + 2, h / (tab.zoom || 1) + 2);
    }

    function renderErrorPage(ctx, w, h) {
      var viewW = w / (tab.zoom || 1);
      pageBackground(ctx, w, h, '#0f172a');
      var margin = Math.max(24, Math.min(72, viewW * 0.08));
      var maxW = Math.min(720, viewW - margin * 2);
      var y = 56 - tab.scrollY;

      ctx.fillStyle = '#14b8a6';
      ctx.font = '44px sans-serif';
      ctx.textBaseline = 'top';
      ctx.fillText(tab.favicon || '🌐', margin, y);
      y += 64;

      ctx.fillStyle = '#e8eef4';
      ctx.font = '700 28px "Noto Sans TC", sans-serif';
      var headingLines = wrapTextLines(ctx, tab.heading || tab.title, maxW);
      headingLines.forEach(function (line) {
        ctx.fillText(line, margin, y);
        y += 38;
      });
      y += 8;

      ctx.fillStyle = '#a7b4c2';
      ctx.font = '15px "Noto Sans TC", sans-serif';
      var bodyLines = wrapTextLines(ctx, tab.bodyText || '', maxW);
      bodyLines.forEach(function (line) {
        ctx.fillText(line, margin, y);
        y += 25;
      });
      y += 14;

      ctx.fillStyle = '#71808f';
      ctx.font = '13px ui-monospace, monospace';
      ctx.fillText(truncate(tab.url, 90), margin, y);
      y += 34;

      ctx.fillStyle = '#e8eef4';
      ctx.font = '600 15px "Noto Sans TC", sans-serif';
      ctx.fillText('常用頁面', margin, y);
      y += 28;

      tab._linkBoxes = [];
      ctx.font = '15px "Noto Sans TC", sans-serif';
      (tab.links || []).forEach(function (link) {
        var label = link.label;
        var textW = ctx.measureText(label).width;
        var boxW = Math.min(maxW, textW + 24);
        ctx.fillStyle = 'rgba(255,255,255,.06)';
        roundRect(ctx, margin, y, boxW, 36, 8);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,.14)';
        ctx.stroke();
        ctx.fillStyle = '#5eead4';
        ctx.fillText(label, margin + 12, y + 9);
        tab._linkBoxes.push({
          x: margin,
          y: y + tab.scrollY,
          width: boxW,
          height: 36,
          url: link.url
        });
        y += 46;
      });

      tab.contentHeight = y + tab.scrollY + 48;
      tab.rootBox = { x: 0, y: 0, width: tab.width,
        height: tab.contentHeight };
    }

    function renderSource(ctx, w, h) {
      var viewW = w / (tab.zoom || 1);
      var viewH = h / (tab.zoom || 1);
      pageBackground(ctx, w, h, '#0b1220');
      var lines = str(tab.sourceText).split('\n');
      var lineH = 19;
      var gutterW = 58;
      var first = Math.max(0, Math.floor(tab.scrollY / lineH) - 2);
      var visible = Math.ceil(viewH / lineH) + 4;

      ctx.fillStyle = 'rgba(255,255,255,.04)';
      ctx.fillRect(0, 0, gutterW, viewH + 2);
      ctx.font = '13px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textBaseline = 'top';

      for (var i = first; i < Math.min(lines.length, first + visible); i++) {
        var y = i * lineH - tab.scrollY + 10;
        ctx.fillStyle = '#5b6b7c';
        var num = String(i + 1);
        ctx.fillText(num, gutterW - 10 - ctx.measureText(num).width, y);
        drawSourceLine(ctx, lines[i], gutterW + 14 - tab.scrollX, y);
      }

      var longest = 0;
      for (var j = 0; j < lines.length; j++) {
        if (lines[j].length > longest) longest = lines[j].length;
      }
      tab.contentHeight = lines.length * lineH + 32;
      tab.contentWidth = gutterW + 28 + longest * 7.8;
      tab.rootBox = { x: 0, y: 0, width: tab.contentWidth,
        height: tab.contentHeight };
      tab._linkBoxes = [];
      void viewW;
    }

    function drawSourceLine(ctx, line, x, y) {
      /* 簡易語法上色：標籤、屬性、字串、註解分段繪製。 */
      var rest = line;
      var cursor = x;
      var guard = 0;
      function paint(text, color) {
        if (!text) return;
        ctx.fillStyle = color;
        ctx.fillText(text, cursor, y);
        cursor += ctx.measureText(text).width;
      }
      while (rest.length && guard < 200) {
        guard += 1;
        var m;
        if ((m = rest.match(/^<!--[\s\S]*?-->/)) ||
            (m = rest.match(/^<!--.*$/))) {
          paint(m[0], '#64748b');
          rest = rest.slice(m[0].length);
        } else if ((m = rest.match(/^<!DOCTYPE[^>]*>/i))) {
          paint(m[0], '#f59e0b');
          rest = rest.slice(m[0].length);
        } else if ((m = rest.match(/^<\/?[a-zA-Z][\w-]*/))) {
          paint(m[0], '#5eead4');
          rest = rest.slice(m[0].length);
        } else if ((m = rest.match(/^\/?>/))) {
          paint(m[0], '#5eead4');
          rest = rest.slice(m[0].length);
        } else if ((m = rest.match(/^[a-zA-Z-]+(?==)/))) {
          paint(m[0], '#93c5fd');
          rest = rest.slice(m[0].length);
        } else if ((m = rest.match(/^"[^"]*"|^'[^']*'/))) {
          paint(m[0], '#fbbf24');
          rest = rest.slice(m[0].length);
        } else if ((m = rest.match(/^[^<>"'=]+/))) {
          paint(m[0], '#dbe7f3');
          rest = rest.slice(m[0].length);
        } else {
          paint(rest.charAt(0), '#dbe7f3');
          rest = rest.slice(1);
        }
      }
    }

    function renderReader(ctx, w, h) {
      var viewW = w / (tab.zoom || 1);
      pageBackground(ctx, w, h, '#f7f3ea');
      var colW = Math.min(680, viewW - 48);
      var x = Math.max(24, (viewW - colW) / 2);
      var y = 48 - tab.scrollY;
      ctx.textBaseline = 'top';

      ctx.fillStyle = '#8a7a5c';
      ctx.font = '13px "Noto Sans TC", sans-serif';
      ctx.fillText('閱讀模式 · ' + hostOf(tab.url), x, y);
      y += 30;

      ctx.fillStyle = '#26221a';
      ctx.font = '700 30px "Noto Serif TC", "Noto Sans TC", serif';
      wrapTextLines(ctx, tab.title, colW).forEach(function (line) {
        ctx.fillText(line, x, y);
        y += 42;
      });
      y += 10;

      ctx.strokeStyle = '#d8cdb4';
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + colW, y);
      ctx.stroke();
      y += 24;

      ctx.fillStyle = '#3a352b';
      ctx.font = '17px "Noto Serif TC", "Noto Sans TC", serif';
      var paragraphs = str(tab.bodyText).split(/\n{2,}/);
      paragraphs.forEach(function (para) {
        wrapTextLines(ctx, trim(para), colW).forEach(function (line) {
          ctx.fillText(line, x, y);
          y += 30;
        });
        y += 14;
      });

      tab.contentHeight = y + tab.scrollY + 64;
      tab.rootBox = { x: 0, y: 0, width: tab.width,
        height: tab.contentHeight };
      tab._linkBoxes = [];
      void h;
    }

    if (spec.url) {
      historyStack.push(spec.url);
      historyIndex = 0;
      if (tab.kind === 'error') applyUrl(spec.url);
      else changed();
    }
    return tab;
  }

  function roundRect(ctx, x, y, w, h, r) {
    var radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  /* ================================================================
   * 九、網址建議（歷史＋書籤＋內建頁面＋搜尋）
   * ================================================================ */

  function recentSearches() {
    var list = sGet(RECENT_SEARCH_KEY, []);
    return Array.isArray(list) ? list.filter(Boolean) : [];
  }

  function rememberSearch(query) {
    var q = trim(query);
    if (!q) return;
    var list = recentSearches().filter(function (item) {
      return item !== q;
    });
    list.unshift(q);
    if (list.length > MAX_RECENT_SEARCHES) {
      list.length = MAX_RECENT_SEARCHES;
    }
    sSet(RECENT_SEARCH_KEY, list);
  }

  function clearRecentSearches() {
    sRemove(RECENT_SEARCH_KEY);
  }

  function scoreSuggestion(query, title, url, weight) {
    var q = trim(query).toLowerCase();
    if (!q) return weight || 0;
    var t = str(title).toLowerCase();
    var u = str(url).toLowerCase();
    var score = weight || 0;
    if (u === q || t === q) score += 100;
    if (u.indexOf(q) === 0) score += 60;
    if (hostOf(url).indexOf(q) === 0) score += 55;
    if (t.indexOf(q) === 0) score += 50;
    if (t.indexOf(q) >= 0) score += 30;
    if (u.indexOf(q) >= 0) score += 25;
    /* 子序列比對（寬鬆模糊）。 */
    var qi = 0;
    var hay = t + ' ' + u;
    for (var i = 0; i < hay.length && qi < q.length; i++) {
      if (hay.charAt(i) === q.charAt(qi)) qi += 1;
    }
    if (qi === q.length) score += 8;
    return score;
  }

  function buildSuggestions(query, settings) {
    var q = trim(query);
    var out = [];
    var seen = {};

    function push(item) {
      if (!item || !item.url) return;
      var key = item.type + '|' + item.url;
      if (seen[key]) return;
      seen[key] = true;
      out.push(item);
    }

    if (q) {
      var normalized = normalizeUrl(q, settings);
      if (!isSearchQuery(q)) {
        push({
          type: 'navigate',
          icon: '➡️',
          title: prettyUrl(normalized),
          url: normalized,
          detail: '前往這個網址',
          score: 1000
        });
      }
      push({
        type: 'search',
        icon: '🔍',
        title: q,
        url: SEARCH_URL + encodeURIComponent(q),
        detail: '以 WhiskyBoss 搜尋',
        score: isSearchQuery(q) ? 900 : 120
      });
    } else {
      recentSearches().slice(0, 4).forEach(function (term, i) {
        push({
          type: 'search',
          icon: '🕘',
          title: term,
          url: SEARCH_URL + encodeURIComponent(term),
          detail: '最近搜尋',
          score: 500 - i
        });
      });
    }

    getBookmarks().forEach(function (bm) {
      var score = scoreSuggestion(q, bm.title, bm.url, 40);
      if (!q || score > 40) {
        push({
          type: 'bookmark',
          icon: bm.icon || '⭐',
          title: bm.title,
          url: bm.url,
          detail: '書籤 · ' + prettyUrl(bm.url),
          score: score + 20
        });
      }
    });

    var history = getHistory();
    var historySeen = {};
    history.forEach(function (item, index) {
      if (historySeen[item.url]) return;
      historySeen[item.url] = true;
      var recency = Math.max(0, 30 - index);
      var freq = Math.min(20, (item.visitCount || 1) * 2);
      var score = scoreSuggestion(q, item.title, item.url,
        recency + freq);
      if (!q || score > recency + freq) {
        push({
          type: 'history',
          icon: item.icon || '🕘',
          title: item.title,
          url: item.url,
          detail: '歷史 · ' + prettyUrl(item.url) + ' · ' +
            fmtRelative(item.time),
          score: score
        });
      }
    });

    listPages().forEach(function (page) {
      var score = scoreSuggestion(q, page.title, page.url, 15);
      if (!q || score > 15) {
        push({
          type: 'page',
          icon: page.icon || '🌐',
          title: page.title,
          url: page.url,
          detail: page.description || prettyUrl(page.url),
          score: score + 5
        });
      }
    });

    out.sort(function (a, b) { return b.score - a.score; });
    return out.slice(0, MAX_SUGGESTIONS);
  }

  /* ================================================================
   * 十、工作階段（session restore）
   * ================================================================ */

  function loadSession() {
    var saved = sGet(SESSION_KEY, null);
    if (!isObj(saved) || !Array.isArray(saved.tabs)) return null;
    var tabs = saved.tabs.filter(function (item) {
      return item && typeof item.url === 'string' && item.url;
    }).map(function (item) {
      return {
        url: item.url,
        title: str(item.title || ''),
        pinned: item.pinned === true,
        zoom: clamp(Number(item.zoom) || 1, MIN_ZOOM, MAX_ZOOM)
      };
    });
    if (!tabs.length) return null;
    return {
      tabs: tabs,
      activeIndex: clamp(Number(saved.activeIndex) || 0, 0, tabs.length - 1),
      savedAt: Number(saved.savedAt) || 0
    };
  }

  function saveSession(tabs, activeIndex) {
    var payload = {
      tabs: tabs.map(function (entry) {
        return {
          url: entry.tab.url,
          title: entry.tab.title || '',
          pinned: entry.pinned === true,
          zoom: entry.tab.zoom || 1
        };
      }).filter(function (item) { return !!item.url; }),
      activeIndex: activeIndex,
      savedAt: now()
    };
    sSet(SESSION_KEY, payload);
    return payload;
  }

  function clearSession() {
    sRemove(SESSION_KEY);
  }

  /* ================================================================
   * 十一、後備 devtools 面板（B.devtools 缺席時）
   * ================================================================ */

  function describeNode(node, depth) {
    if (!node) return '';
    if (node.nodeType === 3) {
      var text = trim(node.textContent || node.data || '');
      return text ? '"' + truncate(text, 60) + '"' : '';
    }
    var tag = str(node.tagName || node.nodeName || 'node').toLowerCase();
    var out = '<' + tag;
    var attrs = node.attributes || node.attrs || null;
    if (attrs) {
      var list = [];
      if (typeof attrs.length === 'number') {
        for (var i = 0; i < attrs.length; i++) {
          var attr = attrs[i];
          if (attr && attr.name) {
            list.push(attr.name + '="' + truncate(attr.value, 40) + '"');
          }
        }
      } else if (isObj(attrs)) {
        Object.keys(attrs).forEach(function (key) {
          list.push(key + '="' + truncate(attrs[key], 40) + '"');
        });
      }
      if (list.length) out += ' ' + list.join(' ');
    } else {
      if (node.id) out += ' id="' + node.id + '"';
      if (node.className && typeof node.className === 'string') {
        out += ' class="' + node.className + '"';
      }
    }
    out += '>';
    void depth;
    return out;
  }

  function nodeChildren(node) {
    if (!node) return [];
    var kids = node.childNodes || node.children || [];
    var out = [];
    for (var i = 0; i < kids.length; i++) out.push(kids[i]);
    return out;
  }

  function createFallbackDevtools(tab, opts) {
    opts = opts || {};
    var root = el('div', 'kb-dt-root');
    var currentTab = tab;
    var activePanel = opts.panel || 'elements';
    var selectedNode = null;
    var destroyed = false;

    var toolbar = el('div', 'kb-dt-toolbar', null, root);
    el('span', 'kb-dt-title', '開發者工具', toolbar);
    var tabBar = el('div', 'kb-dt-tabs', null, toolbar);
    var panels = [
      ['elements', 'Elements'],
      ['console', 'Console'],
      ['network', 'Network'],
      ['sources', 'Sources']
    ];
    var tabButtons = {};
    panels.forEach(function (pair) {
      var btn = el('button', 'kb-dt-tab', pair[1], tabBar);
      btn.type = 'button';
      tabButtons[pair[0]] = btn;
      on(btn, 'click', function () { showPanel(pair[0]); });
    });
    el('span', 'kb-dt-spacer', null, toolbar);
    var refreshBtn = el('button', 'kb-dt-btn', '↻ 重新整理', toolbar);
    refreshBtn.type = 'button';
    on(refreshBtn, 'click', refresh);
    var closeBtn = el('button', 'kb-dt-btn', '✕', toolbar);
    closeBtn.type = 'button';
    closeBtn.title = '關閉開發者工具';
    on(closeBtn, 'click', function () {
      if (isFn(opts.onClose)) opts.onClose();
    });

    var body = el('div', 'kb-dt-body', null, root);
    var note = el('div', 'kb-dt-note',
      '內建簡易開發者工具（devtools 子系統未載入時的後備面板）。', body);
    var content = el('div', 'kb-dt-content', null, body);

    function showPanel(name) {
      activePanel = name;
      panels.forEach(function (pair) {
        tabButtons[pair[0]].classList.toggle('kb-dt-tab-active',
          pair[0] === name);
      });
      refresh();
    }

    function emptyState(text) {
      el('div', 'kb-dt-empty', text, content);
    }

    function renderElements() {
      var doc = currentTab && currentTab.doc;
      if (!doc) {
        emptyState('目前頁面沒有可檢視的 DOM（引擎未載入或頁面未完成載入）。');
        return;
      }
      var tree = el('div', 'kb-dt-tree', null, content);
      var count = 0;
      function walk(node, depth) {
        if (count > 800) return;
        var label = describeNode(node, depth);
        if (!label) return;
        count += 1;
        var row = el('div', 'kb-dt-node', null, tree);
        row.style.paddingLeft = (8 + depth * 16) + 'px';
        var kids = nodeChildren(node);
        el('span', 'kb-dt-node-toggle', kids.length ? '▾' : '·', row);
        el('span', 'kb-dt-node-label', label, row);
        if (node === selectedNode) row.classList.add('kb-dt-node-selected');
        on(row, 'click', function () {
          selectedNode = node;
          if (isFn(opts.onHighlight)) {
            safeCall(opts.onHighlight, null, [node]);
          }
          refresh();
        });
        kids.forEach(function (kid) { walk(kid, depth + 1); });
      }
      walk(doc.documentElement || doc, 0);
      if (count > 800) {
        el('div', 'kb-dt-note', '節點過多，僅顯示前 800 個。', content);
      }
    }

    function renderConsole() {
      var log = (currentTab && currentTab.consoleLog) || [];
      var list = el('div', 'kb-dt-console', null, content);
      if (!log.length) {
        emptyState('主控台沒有訊息。');
      }
      log.forEach(function (entry) {
        var item = isObj(entry) ? entry : { level: 'log', message: entry };
        var row = el('div',
          'kb-dt-console-row kb-dt-console-' + str(item.level || 'log'),
          null, list);
        el('span', 'kb-dt-console-level',
          str(item.level || 'log').toUpperCase(), row);
        el('span', 'kb-dt-console-msg',
          str(item.message || item.text || item.args || ''), row);
        if (item.time || item.ts) {
          el('span', 'kb-dt-console-time',
            fmtTime(item.time || item.ts), row);
        }
      });
      var inputRow = el('div', 'kb-dt-console-input-row', null, content);
      el('span', 'kb-dt-console-prompt', '›', inputRow);
      var input = el('input', 'kb-dt-input', null, inputRow);
      input.placeholder = '輸入 JavaScript，按 Enter 執行';
      input.spellcheck = false;
      on(input, 'keydown', function (e) {
        e.stopPropagation();
        if (e.key !== 'Enter') return;
        var code = input.value;
        input.value = '';
        var result;
        var level = 'log';
        try {
          if (currentTab && isFn(currentTab.evaluate)) {
            result = currentTab.evaluate(code);
          } else {
            throw new Error('此分頁不支援 evaluate');
          }
        } catch (err) {
          result = err && err.message ? err.message : String(err);
          level = 'error';
        }
        if (currentTab && Array.isArray(currentTab.consoleLog)) {
          currentTab.consoleLog.push({
            level: level,
            message: '› ' + code + '\n' + str(result),
            time: now()
          });
        }
        refresh();
      });
    }

    function renderNetwork() {
      var log = (currentTab && currentTab.networkLog) || [];
      if (!log.length) {
        emptyState('沒有網路請求紀錄。');
        return;
      }
      var table = el('table', 'kb-dt-table', null, content);
      var head = el('tr', 'kb-dt-table-head', null,
        el('thead', null, null, table));
      ['名稱', '狀態', '類型', '大小', '時間'].forEach(function (label) {
        el('th', 'kb-dt-th', label, head);
      });
      var tbody = el('tbody', null, null, table);
      log.forEach(function (entry) {
        var item = isObj(entry) ? entry : { url: entry };
        var row = el('tr', 'kb-dt-row', null, tbody);
        el('td', 'kb-dt-td kb-dt-td-name',
          truncate(item.url || item.name || '', 64), row);
        el('td', 'kb-dt-td', str(item.status || item.statusCode || '—'), row);
        el('td', 'kb-dt-td', str(item.type || item.mime || '—'), row);
        el('td', 'kb-dt-td', fmtBytes(item.size || item.bytes), row);
        el('td', 'kb-dt-td',
          item.duration != null ? Math.round(item.duration) + ' ms' : '—',
          row);
      });
    }

    function renderSources() {
      var source = '';
      try {
        if (currentTab && isFn(currentTab.viewSource)) {
          source = str(currentTab.viewSource());
        }
      } catch (e) {
        source = '';
      }
      if (!source) {
        emptyState('無法取得頁面原始碼。');
        return;
      }
      var pre = el('pre', 'kb-dt-source', null, content);
      var lines = source.split('\n');
      lines.slice(0, 2000).forEach(function (line, i) {
        var row = el('div', 'kb-dt-source-line', null, pre);
        el('span', 'kb-dt-source-num', String(i + 1), row);
        el('span', 'kb-dt-source-text', line || ' ', row);
      });
    }

    function refresh() {
      if (destroyed) return;
      clearNode(content);
      note.textContent = currentTab
        ? '內建簡易開發者工具 · ' + truncate(currentTab.url || '', 72)
        : '內建簡易開發者工具';
      if (activePanel === 'console') renderConsole();
      else if (activePanel === 'network') renderNetwork();
      else if (activePanel === 'sources') renderSources();
      else renderElements();
    }

    showPanel(activePanel);

    return {
      element: root,
      refresh: refresh,
      setTab: function (next) {
        currentTab = next;
        selectedNode = null;
        refresh();
      },
      selectNode: function (node) {
        selectedNode = node;
        showPanel('elements');
      },
      destroy: function () {
        destroyed = true;
        if (root.parentNode) root.parentNode.removeChild(root);
      }
    };
  }

  /* ================================================================
   * 十二、瀏覽器視窗實例
   * ================================================================ */

  var openInstances = [];

  function createBrowser(win, args) {
    args = args || {};
    assemblePublicApi();

    var settings = loadSettings();
    var destroyed = false;
    var cleanups = [];

    var state = {
      win: win,
      settings: settings,
      tabs: [],
      activeId: null,
      closedTabs: [],
      panel: null,
      panelTab: null,
      menuOpen: false,
      suggestions: [],
      suggestionIndex: -1,
      addressEditing: false,
      addressBeforeEdit: '',
      findOpen: false,
      findQuery: '',
      findCount: 0,
      findIndex: -1,
      devtoolsOpen: false,
      devtoolsPanel: null,
      devtoolsSize: 280,
      hoverUrl: '',
      progress: 0,
      progressTimer: null,
      renderQueued: false,
      lastHistoryUrl: '',
      lastHistoryAt: 0,
      downloadSnapshot: {},
      dialogQueue: [],
      dialogOpen: false,
      contextMenuEl: null,
      popoverEl: null,
      zoomBubbleTimer: null,
      sessionTimer: null,
      pointer: null,
      pinch: null,
      lastClick: { time: 0, x: 0, y: 0, count: 0 },
      viewportWidth: 900,
      viewportHeight: 560,
      isFirstInstance: openInstances.length === 0
    };

    function listen(node, event, handler, options) {
      var off = on(node, event, handler, options);
      cleanups.push(off);
      return off;
    }

    /* ---------- DOM 骨架 ---------- */

    var body = win.body;
    body.innerHTML = '';
    body.classList.add('kb-window-body');

    var root = el('div', 'kb-root', null, body);
    root.setAttribute('role', 'application');
    root.setAttribute('aria-label', APP_NAME);
    root.tabIndex = -1;

    /* 分頁列 */
    var tabStrip = el('div', 'kb-tab-strip', null, root);
    var tabListBtn = iconButton('kb-tab-list-btn', '⌄',
      '搜尋分頁', tabStrip, function (e) {
        e.stopPropagation();
        toggleTabSearch();
      });
    var tabScroll = el('div', 'kb-tab-scroll', null, tabStrip);
    tabScroll.setAttribute('role', 'tablist');
    tabScroll.setAttribute('aria-label', '分頁');
    var newTabBtn = iconButton('kb-new-tab-btn', '＋',
      '開啟新分頁 (Ctrl+T)', tabStrip, function () {
        newTab(NEW_TAB_URL, { focusAddress: true });
      });

    /* 工具列 */
    var toolbar = el('div', 'kb-toolbar', null, root);
    var backBtn = iconButton('kb-nav-btn', '←', '上一頁 (Alt+←)',
      toolbar, function () { goBack(); });
    var forwardBtn = iconButton('kb-nav-btn', '→', '下一頁 (Alt+→)',
      toolbar, function () { goForward(); });
    var reloadBtn = iconButton('kb-nav-btn kb-reload-btn', '↻',
      '重新載入 (Ctrl+R)', toolbar, function () { reloadOrStop(); });
    var homeBtn = iconButton('kb-nav-btn kb-home-btn', '🏠',
      '首頁 (Alt+Home)', toolbar, function () { goHome(); });

    var addressWrap = el('div', 'kb-address-wrap', null, toolbar);
    var siteInfoBtn = el('button', 'kb-site-info-btn', '🌐', addressWrap);
    siteInfoBtn.type = 'button';
    siteInfoBtn.title = '檢視網站資訊';
    siteInfoBtn.setAttribute('aria-label', '檢視網站資訊');
    listen(siteInfoBtn, 'click', function (e) {
      e.stopPropagation();
      toggleSiteInfo();
    });

    var addressInput = el('input', 'kb-address-input', null, addressWrap);
    addressInput.type = 'text';
    addressInput.placeholder = '搜尋或輸入網址';
    addressInput.setAttribute('aria-label', '網址列');
    addressInput.setAttribute('role', 'combobox');
    addressInput.setAttribute('aria-expanded', 'false');
    addressInput.setAttribute('aria-autocomplete', 'list');
    addressInput.autocomplete = 'off';
    addressInput.autocapitalize = 'off';
    addressInput.spellcheck = false;

    var starBtn = iconButton('kb-star-btn', '☆',
      '加入書籤 (Ctrl+D)', addressWrap, function (e) {
        e.stopPropagation();
        toggleBookmark();
      });

    var suggestionsEl = el('div', 'kb-suggestions', null, addressWrap);
    suggestionsEl.setAttribute('role', 'listbox');
    suggestionsEl.hidden = true;

    var readerBtn = iconButton('kb-reader-btn', '📖',
      '閱讀模式', toolbar, function () { openReaderMode(); });
    var downloadsBtn = iconButton('kb-downloads-btn', '⬇',
      '下載 (Ctrl+J)', toolbar, function () { togglePanel('downloads'); });
    var downloadsBadge = el('span', 'kb-downloads-badge', '', downloadsBtn);
    downloadsBadge.hidden = true;
    var menuBtn = iconButton('kb-menu-btn', '⋮', '主選單', toolbar,
      function (e) {
        e.stopPropagation();
        toggleMainMenu();
      });
    menuBtn.setAttribute('aria-haspopup', 'menu');
    menuBtn.setAttribute('aria-expanded', 'false');

    /* 載入進度條 */
    var progressTrack = el('div', 'kb-progress', null, root);
    var progressBar = el('div', 'kb-progress-bar', null, progressTrack);
    progressTrack.hidden = true;

    /* 書籤列 */
    var bookmarksBar = el('div', 'kb-bookmarks-bar', null, root);
    bookmarksBar.setAttribute('aria-label', '書籤列');

    /* 尋找列 */
    var findBar = el('div', 'kb-find-bar', null, root);
    findBar.hidden = true;
    var findInput = el('input', 'kb-find-input', null, findBar);
    findInput.type = 'text';
    findInput.placeholder = '在頁面中尋找';
    findInput.setAttribute('aria-label', '在頁面中尋找');
    var findCountEl = el('span', 'kb-find-count', '', findBar);
    var findPrevBtn = iconButton('kb-find-btn', '↑',
      '上一個 (Shift+Enter)', findBar, function () { findStep(-1); });
    var findNextBtn = iconButton('kb-find-btn', '↓',
      '下一個 (Enter)', findBar, function () { findStep(1); });
    var findCaseBtn = el('button', 'kb-find-case-btn', 'Aa', findBar);
    findCaseBtn.type = 'button';
    findCaseBtn.title = '區分大小寫';
    findCaseBtn.setAttribute('aria-pressed', 'false');
    var findCaseSensitive = false;
    listen(findCaseBtn, 'click', function () {
      findCaseSensitive = !findCaseSensitive;
      findCaseBtn.classList.toggle('kb-is-on', findCaseSensitive);
      findCaseBtn.setAttribute('aria-pressed',
        findCaseSensitive ? 'true' : 'false');
      runFind(state.findQuery, true);
      findInput.focus();
    });
    iconButton('kb-find-btn', '✕', '關閉尋找列 (Esc)', findBar,
      function () { closeFind(); });

    /* 主區域：檢視區 + 面板 + devtools */
    var mainArea = el('div', 'kb-main', null, root);
    var viewportWrap = el('div', 'kb-viewport-wrap', null, mainArea);
    var canvas = el('canvas', 'kb-viewport', null, viewportWrap);
    canvas.setAttribute('aria-label', '網頁內容');
    canvas.tabIndex = 0;

    var vScroll = el('div', 'kb-scrollbar kb-scrollbar-v', null, viewportWrap);
    var vThumb = el('div', 'kb-scrollbar-thumb', null, vScroll);
    var hScroll = el('div', 'kb-scrollbar kb-scrollbar-h', null, viewportWrap);
    var hThumb = el('div', 'kb-scrollbar-thumb', null, hScroll);
    var scrollCorner = el('div', 'kb-scrollbar-corner', null, viewportWrap);

    var zoomBubble = el('div', 'kb-zoom-bubble', '', viewportWrap);
    zoomBubble.hidden = true;

    var panelEl = el('aside', 'kb-panel', null, mainArea);
    panelEl.hidden = true;
    panelEl.setAttribute('aria-label', '側邊面板');

    var devtoolsWrap = el('div', 'kb-devtools-wrap', null, root);
    devtoolsWrap.hidden = true;
    var devtoolsResizer = el('div', 'kb-devtools-resizer', null, devtoolsWrap);
    var devtoolsHost = el('div', 'kb-devtools-host', null, devtoolsWrap);

    /* 狀態列 */
    var statusBar = el('div', 'kb-status-bar', null, root);
    var statusLeft = el('span', 'kb-status-left', '', statusBar);
    var statusCenter = el('span', 'kb-status-center', '', statusBar);
    var statusRight = el('span', 'kb-status-right', null, statusBar);
    var zoomOutBtn = iconButton('kb-status-btn', '－', '縮小 (Ctrl+－)',
      statusRight, function () { zoomStep(-1); });
    var zoomLabel = el('button', 'kb-zoom-label', '100%', statusRight);
    zoomLabel.type = 'button';
    zoomLabel.title = '縮放比例（點按重設為 100%）';
    listen(zoomLabel, 'click', function () { setZoom(1); });
    var zoomInBtn = iconButton('kb-status-btn', '＋', '放大 (Ctrl+＋)',
      statusRight, function () { zoomStep(1); });
    void zoomOutBtn;
    void zoomInBtn;
    void tabListBtn;
    void newTabBtn;
    void readerBtn;
    void findPrevBtn;
    void findNextBtn;

    var els = {
      root: root,
      tabStrip: tabStrip,
      tabScroll: tabScroll,
      toolbar: toolbar,
      backBtn: backBtn,
      forwardBtn: forwardBtn,
      reloadBtn: reloadBtn,
      homeBtn: homeBtn,
      addressWrap: addressWrap,
      addressInput: addressInput,
      siteInfoBtn: siteInfoBtn,
      starBtn: starBtn,
      suggestionsEl: suggestionsEl,
      downloadsBtn: downloadsBtn,
      downloadsBadge: downloadsBadge,
      menuBtn: menuBtn,
      progressTrack: progressTrack,
      progressBar: progressBar,
      bookmarksBar: bookmarksBar,
      findBar: findBar,
      findInput: findInput,
      findCountEl: findCountEl,
      mainArea: mainArea,
      viewportWrap: viewportWrap,
      canvas: canvas,
      vScroll: vScroll,
      vThumb: vThumb,
      hScroll: hScroll,
      hThumb: hThumb,
      scrollCorner: scrollCorner,
      zoomBubble: zoomBubble,
      panelEl: panelEl,
      devtoolsWrap: devtoolsWrap,
      devtoolsResizer: devtoolsResizer,
      devtoolsHost: devtoolsHost,
      statusBar: statusBar,
      statusLeft: statusLeft,
      statusCenter: statusCenter,
      zoomLabel: zoomLabel
    };
    state.els = els;

    /* ---------- 分頁管理 ---------- */

    function activeEntry() {
      for (var i = 0; i < state.tabs.length; i++) {
        if (state.tabs[i].id === state.activeId) return state.tabs[i];
      }
      return state.tabs[0] || null;
    }

    function activeTab() {
      var entry = activeEntry();
      return entry ? entry.tab : null;
    }

    function entryById(id) {
      for (var i = 0; i < state.tabs.length; i++) {
        if (state.tabs[i].id === id) return state.tabs[i];
      }
      return null;
    }

    function entryForTab(tab) {
      for (var i = 0; i < state.tabs.length; i++) {
        if (state.tabs[i].tab === tab) return state.tabs[i];
      }
      return null;
    }

    function layoutSize() {
      var entry = activeEntry();
      var zoom = entry && entry.tab.zoom ? entry.tab.zoom : 1;
      return {
        width: Math.max(160, Math.round(state.viewportWidth / zoom)),
        height: Math.max(120, Math.round(state.viewportHeight / zoom))
      };
    }

    function createRuntimeTab(entry, url) {
      var rt = runtime();
      var size = layoutSize();
      var callbacks = {
        width: size.width,
        height: size.height,
        url: url,
        onUpdate: function (tab) { onTabUpdate(entry, tab); },
        onOpenTab: function (target, opts) {
          handleOpenTabRequest(entry, target, opts);
        },
        onAlert: function (message, cb) {
          return showAlertDialog(entry, message, cb);
        },
        onConfirm: function (message, cb) {
          return showConfirmDialog(entry, message, cb);
        },
        onPrompt: function (message, defaultValue, cb) {
          return showPromptDialog(entry, message, defaultValue, cb);
        },
        onSelectRequest: function (a, b, c) {
          return showSelectOverlay(entry, a, b, c);
        }
      };
      if (!rt) {
        return createInternalTab({
          url: url,
          width: size.width,
          height: size.height,
          zoom: settings.defaultZoom,
          onUpdate: callbacks.onUpdate,
          onOpenTab: callbacks.onOpenTab
        });
      }
      try {
        var tab = rt.createTab(callbacks);
        if (!tab || !isFn(tab.navigate)) {
          throw new Error('runtime.createTab 回傳了不完整的分頁物件');
        }
        return tab;
      } catch (err) {
        var fallback = createInternalTab({
          url: url,
          width: size.width,
          height: size.height,
          onUpdate: callbacks.onUpdate,
          onOpenTab: callbacks.onOpenTab
        });
        fallback.heading = '分頁建立失敗';
        fallback.bodyText = '瀏覽器引擎建立分頁時發生錯誤：' +
          (err && err.message ? err.message : String(err)) +
          '\n請重新載入，或檢查主控台訊息。';
        return fallback;
      }
    }

    function newTab(url, opts) {
      opts = opts || {};
      var entry = {
        id: uid('tab'),
        tab: null,
        pinned: opts.pinned === true,
        el: null,
        faviconEl: null,
        titleEl: null,
        closeEl: null,
        spinnerEl: null,
        lastUrl: '',
        lastTitle: '',
        loadingSince: 0,
        createdAt: now()
      };
      var target = url ? normalizeUrl(url, settings) : NEW_TAB_URL;
      entry.tab = createRuntimeTab(entry, target);
      if (opts.zoom) safeSetZoom(entry.tab, opts.zoom);
      else if (settings.defaultZoom !== 1) {
        safeSetZoom(entry.tab, settings.defaultZoom);
      }

      var insertAt = state.tabs.length;
      if (opts.afterActive) {
        var active = activeEntry();
        if (active) insertAt = state.tabs.indexOf(active) + 1;
      }
      if (entry.pinned) {
        insertAt = 0;
        while (insertAt < state.tabs.length && state.tabs[insertAt].pinned) {
          insertAt += 1;
        }
      }
      state.tabs.splice(insertAt, 0, entry);
      buildTabElement(entry);

      var currentUrl = entry.tab.url || '';
      if (!currentUrl || (url && !sameUrl(currentUrl, target))) {
        safeNavigate(entry, target);
      } else if (!url && !currentUrl) {
        safeNavigate(entry, NEW_TAB_URL);
      }

      if (!opts.background) activateTab(entry.id, opts);
      else syncChrome();
      scheduleSessionSave();
      return entry;
    }

    function safeNavigate(entry, url) {
      if (!entry || !entry.tab) return false;
      entry.lastUrl = url;
      try {
        entry.tab.navigate(url);
        return true;
      } catch (err) {
        notify('導覽失敗',
          '無法載入 ' + url + '：' +
          (err && err.message ? err.message : String(err)), '⚠️');
        return false;
      }
    }

    function safeSetZoom(tab, zoom) {
      var value = clamp(Number(zoom) || 1, MIN_ZOOM, MAX_ZOOM);
      try {
        if (isFn(tab.setZoom)) tab.setZoom(value);
        else tab.zoom = value;
      } catch (e) {
        tab.zoom = value;
      }
      return tab.zoom || value;
    }

    function buildTabElement(entry) {
      var tabEl = el('div', 'kb-tab');
      tabEl.setAttribute('role', 'tab');
      tabEl.draggable = true;
      tabEl.dataset.tabId = entry.id;

      var faviconSlot = el('span', 'kb-tab-favicon', null, tabEl);
      var spinner = el('span', 'kb-tab-spinner', null, faviconSlot);
      spinner.hidden = true;
      var titleEl = el('span', 'kb-tab-title', '新分頁', tabEl);
      var closeEl = el('button', 'kb-tab-close', '✕', tabEl);
      closeEl.type = 'button';
      closeEl.title = '關閉分頁 (Ctrl+W)';
      closeEl.setAttribute('aria-label', '關閉分頁');

      entry.el = tabEl;
      entry.faviconSlot = faviconSlot;
      entry.spinnerEl = spinner;
      entry.titleEl = titleEl;
      entry.closeEl = closeEl;

      listen(tabEl, 'click', function (e) {
        if (e.target === closeEl) return;
        activateTab(entry.id);
      });
      listen(closeEl, 'click', function (e) {
        e.stopPropagation();
        closeTab(entry.id);
      });
      listen(tabEl, 'mousedown', function (e) {
        if (e.button === 1) {
          e.preventDefault();
          closeTab(entry.id);
        }
      });
      listen(tabEl, 'auxclick', function (e) {
        if (e.button === 1) e.preventDefault();
      });
      listen(tabEl, 'contextmenu', function (e) {
        e.preventDefault();
        e.stopPropagation();
        showTabContextMenu(entry, e.clientX, e.clientY);
      });
      listen(tabEl, 'dragstart', function (e) {
        state.dragTabId = entry.id;
        tabEl.classList.add('kb-tab-dragging');
        try {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', entry.id);
        } catch (err) { /* jsdom */ }
      });
      listen(tabEl, 'dragend', function () {
        state.dragTabId = null;
        tabEl.classList.remove('kb-tab-dragging');
        clearDropIndicators();
      });
      listen(tabEl, 'dragover', function (e) {
        if (!state.dragTabId || state.dragTabId === entry.id) return;
        e.preventDefault();
        var rect = tabEl.getBoundingClientRect();
        var after = e.clientX > rect.left + rect.width / 2;
        clearDropIndicators();
        tabEl.classList.add(after ? 'kb-tab-drop-after' : 'kb-tab-drop-before');
        state.dropTarget = { id: entry.id, after: after };
      });
      listen(tabEl, 'drop', function (e) {
        e.preventDefault();
        if (state.dragTabId && state.dropTarget) {
          moveTab(state.dragTabId, state.dropTarget.id,
            state.dropTarget.after);
        }
        state.dragTabId = null;
        state.dropTarget = null;
        clearDropIndicators();
      });

      /* 依 state.tabs 順序插入 DOM。 */
      var index = state.tabs.indexOf(entry);
      var next = null;
      for (var i = index + 1; i < state.tabs.length; i++) {
        if (state.tabs[i].el && state.tabs[i].el.parentNode === tabScroll) {
          next = state.tabs[i].el;
          break;
        }
      }
      if (next) tabScroll.insertBefore(tabEl, next);
      else tabScroll.appendChild(tabEl);
      syncTabElement(entry);
    }

    function clearDropIndicators() {
      state.tabs.forEach(function (entry) {
        if (!entry.el) return;
        entry.el.classList.remove('kb-tab-drop-before');
        entry.el.classList.remove('kb-tab-drop-after');
      });
    }

    function moveTab(dragId, targetId, after) {
      var from = -1;
      var to = -1;
      state.tabs.forEach(function (entry, i) {
        if (entry.id === dragId) from = i;
        if (entry.id === targetId) to = i;
      });
      if (from < 0 || to < 0 || from === to) return;
      var moved = state.tabs.splice(from, 1)[0];
      to = state.tabs.indexOf(entryById(targetId));
      state.tabs.splice(after ? to + 1 : to, 0, moved);
      /* 釘選分頁保持在最前面。 */
      state.tabs.sort(function (a, b) {
        return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
      });
      state.tabs.forEach(function (entry) {
        if (entry.el) tabScroll.appendChild(entry.el);
      });
      scheduleSessionSave();
    }

    function syncTabElement(entry) {
      if (!entry.el) return;
      var tab = entry.tab;
      var isActive = entry.id === state.activeId;
      entry.el.classList.toggle('kb-tab-active', isActive);
      entry.el.classList.toggle('kb-tab-pinned', entry.pinned);
      entry.el.setAttribute('aria-selected', isActive ? 'true' : 'false');
      var title = trim(tab.title) || hostOf(tab.url) || '新分頁';
      if (entry.titleEl.textContent !== title) {
        entry.titleEl.textContent = title;
      }
      entry.el.title = title + (tab.url ? '\n' + tab.url : '');
      entry.closeEl.hidden = entry.pinned;
      var favicon = tab.favicon || '🌐';
      if (entry._faviconShown !== favicon) {
        entry._faviconShown = favicon;
        var old = entry.faviconSlot.querySelector('.kb-favicon');
        if (old) old.remove();
        entry.faviconSlot.appendChild(faviconNode(favicon));
      }
      entry.spinnerEl.hidden = !tab.loading;
      var fav = entry.faviconSlot.querySelector('.kb-favicon');
      if (fav) fav.style.visibility = tab.loading ? 'hidden' : 'visible';
    }

    function syncAllTabElements() {
      state.tabs.forEach(syncTabElement);
    }

    function activateTab(id, opts) {
      opts = opts || {};
      var entry = entryById(id);
      if (!entry) return;
      state.activeId = id;
      state.hoverUrl = '';
      hideSuggestions();
      syncAllTabElements();
      if (entry.el && isFn(entry.el.scrollIntoView)) {
        try {
          entry.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        } catch (e) { /* ignore */ }
      }
      resizeViewport();
      syncChrome();
      requestRender();
      if (state.devtoolsOpen && state.devtoolsPanel &&
          isFn(state.devtoolsPanel.setTab)) {
        safeCall(state.devtoolsPanel.setTab, state.devtoolsPanel,
          [entry.tab]);
      }
      if (opts.focusAddress) {
        setTimeout(function () {
          if (destroyed) return;
          addressInput.focus();
          addressInput.select();
        }, 0);
      } else if (opts.focusPage !== false && !state.addressEditing) {
        canvas.focus();
      }
      scheduleSessionSave();
    }

    function closeTab(id, opts) {
      opts = opts || {};
      var entry = entryById(id);
      if (!entry) return false;
      var index = state.tabs.indexOf(entry);
      var wasActive = entry.id === state.activeId;

      if (entry.tab.url) {
        state.closedTabs.unshift({
          url: entry.tab.url,
          title: entry.tab.title || '',
          pinned: entry.pinned,
          zoom: entry.tab.zoom || 1,
          closedAt: now()
        });
        if (state.closedTabs.length > MAX_CLOSED_TABS) {
          state.closedTabs.length = MAX_CLOSED_TABS;
        }
      }

      state.tabs.splice(index, 1);
      if (entry.el && entry.el.parentNode) {
        entry.el.parentNode.removeChild(entry.el);
      }
      if (isFn(entry.tab.destroy)) safeCall(entry.tab.destroy, entry.tab, []);

      if (!state.tabs.length) {
        if (opts.keepWindow) {
          newTab(NEW_TAB_URL, { focusAddress: true });
        } else if (win.close) {
          win.close();
        } else {
          newTab(NEW_TAB_URL, { focusAddress: true });
        }
        return true;
      }
      if (wasActive) {
        var next = state.tabs[Math.min(index, state.tabs.length - 1)];
        activateTab(next.id);
      } else {
        syncChrome();
      }
      scheduleSessionSave();
      return true;
    }

    function closeOtherTabs(keepId) {
      var ids = state.tabs.filter(function (entry) {
        return entry.id !== keepId && !entry.pinned;
      }).map(function (entry) { return entry.id; });
      ids.forEach(function (id) { closeTab(id, { keepWindow: true }); });
      activateTab(keepId);
    }

    function closeTabsToRight(id) {
      var index = state.tabs.indexOf(entryById(id));
      var ids = state.tabs.slice(index + 1).filter(function (entry) {
        return !entry.pinned;
      }).map(function (entry) { return entry.id; });
      ids.forEach(function (tabId) {
        closeTab(tabId, { keepWindow: true });
      });
      syncChrome();
    }

    function duplicateTab(id) {
      var entry = entryById(id);
      if (!entry) return null;
      return newTab(entry.tab.url || NEW_TAB_URL, {
        afterActive: true,
        zoom: entry.tab.zoom
      });
    }

    function togglePinTab(id) {
      var entry = entryById(id);
      if (!entry) return;
      entry.pinned = !entry.pinned;
      state.tabs.sort(function (a, b) {
        return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
      });
      state.tabs.forEach(function (item) {
        if (item.el) tabScroll.appendChild(item.el);
      });
      syncAllTabElements();
      scheduleSessionSave();
    }

    function reopenClosedTab() {
      var closed = state.closedTabs.shift();
      if (!closed) {
        setStatus('沒有可重新開啟的分頁');
        return null;
      }
      return newTab(closed.url, {
        pinned: closed.pinned,
        zoom: closed.zoom
      });
    }

    function cycleTab(delta) {
      if (state.tabs.length < 2) return;
      var index = state.tabs.indexOf(activeEntry());
      var next = (index + delta + state.tabs.length) % state.tabs.length;
      activateTab(state.tabs[next].id);
    }

    function activateTabAt(index) {
      var target = index === -1
        ? state.tabs[state.tabs.length - 1]
        : state.tabs[index];
      if (target) activateTab(target.id);
    }

    function handleOpenTabRequest(sourceEntry, target, opts) {
      opts = opts || {};
      var url = typeof target === 'string'
        ? target
        : (target && (target.url || target.href)) || NEW_TAB_URL;
      var background = opts.background === true ||
        opts.foreground === false;
      if (settings.openLinksInNewTab === false && opts.sameTab) {
        navigateActive(url);
        return activeEntry();
      }
      var entry = newTab(url, {
        background: background,
        afterActive: true
      });
      void sourceEntry;
      return entry;
    }

    /* ---------- 導覽 ---------- */

    function navigateActive(input, opts) {
      opts = opts || {};
      var entry = activeEntry();
      if (!entry) entry = newTab(NEW_TAB_URL);
      var text = trim(input);
      if (!text) return false;
      if (isSearchQuery(text)) rememberSearch(text);
      var url = normalizeUrl(text, settings);

      /* 內建面板網址直接開面板，不真的導覽。 */
      if (url === 'kavalan://history') { openPanel('history'); return true; }
      if (url === 'kavalan://bookmarks') {
        openPanel('bookmarks');
        return true;
      }
      if (url === 'kavalan://downloads') {
        openPanel('downloads');
        return true;
      }
      if (url === 'kavalan://settings') {
        openPanel('settings');
        return true;
      }
      if (url === ABOUT_URL) { openPanel('about'); return true; }
      if (url.slice(0, 12) === 'view-source:') {
        openViewSource(url.slice(12));
        return true;
      }

      hideSuggestions();
      state.addressEditing = false;
      addressInput.value = displayUrl(url);
      addressInput.blur();
      canvas.focus();
      var ok = safeNavigate(entry, url);
      syncChrome();
      requestRender();
      if (opts.focusPage !== false) canvas.focus();
      return ok;
    }

    function navigateEntry(entry, url) {
      if (!entry) return false;
      var ok = safeNavigate(entry, normalizeUrl(url, settings));
      if (entry.id === state.activeId) syncChrome();
      requestRender();
      return ok;
    }

    function goBack() {
      var tab = activeTab();
      if (!tab || !canGoBack(tab)) return;
      safeCall(tab.back, tab, []);
      afterHistoryNav();
    }

    function goForward() {
      var tab = activeTab();
      if (!tab || !canGoForward(tab)) return;
      safeCall(tab.forward, tab, []);
      afterHistoryNav();
    }

    function afterHistoryNav() {
      state.addressEditing = false;
      syncChrome();
      requestRender();
      canvas.focus();
    }

    function canGoBack(tab) {
      if (!tab) return false;
      if (isFn(tab.canGoBack)) return !!safeCall(tab.canGoBack, tab, []);
      return tab.canGoBack === true;
    }

    function canGoForward(tab) {
      if (!tab) return false;
      if (isFn(tab.canGoForward)) {
        return !!safeCall(tab.canGoForward, tab, []);
      }
      return tab.canGoForward === true;
    }

    function reloadOrStop() {
      var tab = activeTab();
      if (!tab) return;
      if (tab.loading) {
        if (isFn(tab.stop)) safeCall(tab.stop, tab, []);
        stopProgress();
      } else if (isFn(tab.reload)) {
        safeCall(tab.reload, tab, []);
      } else if (tab.url) {
        safeNavigate(activeEntry(), tab.url);
      }
      syncChrome();
      requestRender();
    }

    function hardReload() {
      var entry = activeEntry();
      if (!entry) return;
      if (isFn(entry.tab.reload)) {
        try {
          entry.tab.reload(true);
        } catch (e) {
          safeCall(entry.tab.reload, entry.tab, []);
        }
      } else if (entry.tab.url) {
        safeNavigate(entry, entry.tab.url);
      }
      syncChrome();
      requestRender();
    }

    function goHome() {
      navigateActive(settings.homepage || DEFAULT_HOMEPAGE);
    }

    function stopLoading() {
      var tab = activeTab();
      if (tab && tab.loading && isFn(tab.stop)) {
        safeCall(tab.stop, tab, []);
        stopProgress();
        syncChrome();
        requestRender();
        return true;
      }
      return false;
    }

    /* ---------- 外殼同步 ---------- */

    function setStatus(text) {
      statusCenter.textContent = text || '';
      if (text) {
        clearTimeout(state.statusTimer);
        state.statusTimer = setTimeout(function () {
          statusCenter.textContent = '';
        }, 3200);
      }
    }

    function syncChrome() {
      if (destroyed) return;
      var entry = activeEntry();
      var tab = entry ? entry.tab : null;
      syncAllTabElements();

      setDisabled(backBtn, !canGoBack(tab));
      setDisabled(forwardBtn, !canGoForward(tab));
      var loading = !!(tab && tab.loading);
      reloadBtn.querySelector('.kb-icon-btn-glyph').textContent =
        loading ? '✕' : '↻';
      reloadBtn.title = loading ? '停止載入 (Esc)' : '重新載入 (Ctrl+R)';
      reloadBtn.setAttribute('aria-label', reloadBtn.title);
      reloadBtn.classList.toggle('kb-is-loading', loading);
      homeBtn.hidden = !settings.showHomeButton;

      if (tab && !state.addressEditing) {
        var shown = displayUrl(tab.url || '');
        if (addressInput.value !== shown) addressInput.value = shown;
      }
      var info = securityInfo(tab ? tab.url : '');
      siteInfoBtn.textContent = info.icon;
      siteInfoBtn.title = info.label + ' — 檢視網站資訊';
      addressWrap.classList.toggle('kb-address-insecure',
        info.level === 'insecure');
      addressWrap.classList.toggle('kb-address-internal',
        info.level === 'internal');

      var bookmarked = tab ? isBookmarked(tab.url) : false;
      starBtn.querySelector('.kb-icon-btn-glyph').textContent =
        bookmarked ? '★' : '☆';
      starBtn.classList.toggle('kb-starred', bookmarked);
      starBtn.title = bookmarked
        ? '已加入書籤（點按編輯或移除）'
        : '加入書籤 (Ctrl+D)';

      var zoom = tab && tab.zoom ? tab.zoom : 1;
      zoomLabel.textContent = Math.round(zoom * 100) + '%';
      zoomLabel.classList.toggle('kb-zoom-nondefault', zoom !== 1);

      bookmarksBar.hidden = !settings.showBookmarksBar;
      statusBar.hidden = !settings.showStatusBar;
      root.classList.toggle('kb-tab-width-compact',
        settings.tabWidth === 'compact');
      root.classList.toggle('kb-tab-width-wide',
        settings.tabWidth === 'wide');

      if (loading) startProgress(entry);
      else stopProgress();

      updateStatusBar();
      updateDownloadsBadge();
      updateWindowTitle();

      if (state.devtoolsOpen && state.devtoolsPanel &&
          isFn(state.devtoolsPanel.refresh)) {
        safeCall(state.devtoolsPanel.refresh, state.devtoolsPanel, []);
      }
    }

    function updateWindowTitle() {
      var tab = activeTab();
      var title = tab && trim(tab.title)
        ? trim(tab.title) + ' - ' + APP_NAME
        : APP_NAME;
      if (isFn(win.setTitle)) safeCall(win.setTitle, win, [title]);
    }

    function updateStatusBar() {
      var tab = activeTab();
      if (state.hoverUrl) {
        statusLeft.textContent = state.hoverUrl;
        statusLeft.title = state.hoverUrl;
      } else if (tab && tab.loading) {
        statusLeft.textContent = '正在載入 ' + hostOf(tab.url) + '…';
        statusLeft.title = '';
      } else if (tab && tab.url) {
        statusLeft.textContent = prettyUrl(tab.url);
        statusLeft.title = tab.url;
      } else {
        statusLeft.textContent = '就緒';
        statusLeft.title = '';
      }
      statusLeft.classList.toggle('kb-status-link', !!state.hoverUrl);
    }

    function updateDownloadsBadge() {
      var active = getDownloads().filter(function (item) {
        return item.state === 'progressing';
      }).length;
      downloadsBadge.hidden = active === 0;
      downloadsBadge.textContent = active > 9 ? '9+' : String(active);
      downloadsBtn.classList.toggle('kb-has-downloads', active > 0);
    }

    /* ---------- 載入進度 ---------- */

    function startProgress(entry) {
      if (state.progressTimer) return;
      if (entry && !entry.loadingSince) entry.loadingSince = now();
      progressTrack.hidden = false;
      state.progress = Math.max(state.progress, 8);
      progressBar.style.width = state.progress + '%';
      progressBar.classList.add('kb-progress-animating');
      state.progressTimer = setInterval(function () {
        var tab = activeTab();
        if (!tab || !tab.loading) {
          stopProgress();
          return;
        }
        /* 漸近逼近 90%，完成時由 stopProgress 補滿。 */
        state.progress += (90 - state.progress) * 0.12 + 0.4;
        if (state.progress > 92) state.progress = 92;
        progressBar.style.width = state.progress + '%';
        requestRender();
      }, 120);
    }

    function stopProgress() {
      if (state.progressTimer) {
        clearInterval(state.progressTimer);
        state.progressTimer = null;
      }
      if (progressTrack.hidden) return;
      progressBar.style.width = '100%';
      progressBar.classList.remove('kb-progress-animating');
      setTimeout(function () {
        if (destroyed) return;
        var tab = activeTab();
        if (tab && tab.loading) return;
        progressTrack.hidden = true;
        progressBar.style.width = '0%';
        state.progress = 0;
      }, 240);
    }

    /* ---------- 分頁更新回呼 ---------- */

    function onTabUpdate(entry, tabArg) {
      if (destroyed) return;
      var tab = entry.tab || tabArg;
      if (!tab) return;
      var urlChanged = tab.url && !sameUrl(tab.url, entry.lastUrl || '');
      var wasLoading = entry._wasLoading === true;
      entry._wasLoading = !!tab.loading;
      if (urlChanged) entry.lastUrl = tab.url;
      if (!tab.loading) entry.loadingSince = 0;

      syncTabElement(entry);
      if (entry.id === state.activeId) {
        syncChrome();
        requestRender();
      }

      /* 載入完成且網址有變：寫入歷史（先檢查 runtime 是否已寫）。 */
      if (wasLoading && !tab.loading && tab.url &&
          tab.url !== NEW_TAB_URL) {
        maybeRecordHistory(entry);
        scheduleSessionSave();
      } else if (urlChanged && !tab.loading) {
        maybeRecordHistory(entry);
        scheduleSessionSave();
      }
      if (tab.title && tab.title !== entry.lastTitle) {
        entry.lastTitle = tab.title;
        scheduleSessionSave();
      }
    }

    function maybeRecordHistory(entry) {
      var tab = entry.tab;
      if (!tab) return;
      if (!tab.url || tab.url === NEW_TAB_URL) return;
      if (tab.internal) return;
      var t = now();
      if (sameUrl(state.lastHistoryUrl, tab.url) &&
          t - state.lastHistoryAt < 2500) {
        return;
      }
      var recent = getHistory().slice(0, 3);
      for (var i = 0; i < recent.length; i++) {
        if (sameUrl(recent[i].url, tab.url) &&
            Math.abs(recent[i].time - t) < 3000) {
          state.lastHistoryUrl = tab.url;
          state.lastHistoryAt = t;
          return;
        }
      }
      addHistory({
        url: tab.url,
        title: tab.title || hostOf(tab.url),
        icon: tab.favicon || '',
        time: t
      });
      state.lastHistoryUrl = tab.url;
      state.lastHistoryAt = t;
      if (state.panel === 'history') renderPanel();
    }

    /* ---------- 工作階段 ---------- */

    function scheduleSessionSave() {
      if (!settings.restoreSession) return;
      clearTimeout(state.sessionTimer);
      state.sessionTimer = setTimeout(function () {
        if (destroyed) return;
        var index = state.tabs.indexOf(activeEntry());
        saveSession(state.tabs, Math.max(0, index));
      }, 350);
    }

    function saveSessionNow() {
      if (!settings.restoreSession) return;
      var index = state.tabs.indexOf(activeEntry());
      saveSession(state.tabs, Math.max(0, index));
    }

    /* ---------- 檢視區尺寸與渲染 ---------- */

    function measureViewport() {
      var rect = viewportWrap.getBoundingClientRect();
      var w = Math.round(rect.width) || viewportWrap.clientWidth || 900;
      var h = Math.round(rect.height) || viewportWrap.clientHeight || 560;
      state.viewportWidth = Math.max(160, w);
      state.viewportHeight = Math.max(120, h);
      return { width: state.viewportWidth, height: state.viewportHeight };
    }

    function resizeViewport() {
      if (destroyed) return;
      var size = measureViewport();
      var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
      dpr = clamp(dpr, 1, 3);
      state.dpr = dpr;
      var pixelW = Math.round(size.width * dpr);
      var pixelH = Math.round(size.height * dpr);
      if (canvas.width !== pixelW) canvas.width = pixelW;
      if (canvas.height !== pixelH) canvas.height = pixelH;
      canvas.style.width = size.width + 'px';
      canvas.style.height = size.height + 'px';

      state.tabs.forEach(function (entry) {
        var zoom = entry.tab.zoom || 1;
        if (isFn(entry.tab.resize)) {
          safeCall(entry.tab.resize, entry.tab, [
            Math.round(size.width / zoom),
            Math.round(size.height / zoom)
          ]);
        }
      });
      clampScroll(activeEntry());
      updateScrollbars();
      requestRender();
    }

    function requestRender() {
      if (destroyed || state.renderQueued) return;
      state.renderQueued = true;
      requestFrame(function () {
        state.renderQueued = false;
        renderViewport();
      });
    }

    function renderViewport() {
      if (destroyed) return;
      var entry = activeEntry();
      var ctx = null;
      try {
        ctx = canvas.getContext && canvas.getContext('2d');
      } catch (e) {
        ctx = null;
      }
      if (!ctx) {
        updateScrollbars();
        return;
      }
      var dpr = state.dpr || 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, state.viewportWidth, state.viewportHeight);

      if (!entry) {
        drawEmptyViewport(ctx, '沒有開啟的分頁', '按 Ctrl+T 開啟新分頁。');
        updateScrollbars();
        return;
      }

      var tab = entry.tab;
      clampScroll(entry);
      if (isFn(tab.render)) {
        try {
          tab.render(ctx);
        } catch (err) {
          drawEmptyViewport(ctx, '頁面渲染發生錯誤',
            (err && err.message ? err.message : String(err)) +
            '\n請按 Ctrl+R 重新載入，或開啟開發者工具查看主控台。');
          if (typeof console !== 'undefined' && console.error) {
            console.error('[WhiskyBoss Browser] render', err);
          }
        }
      } else {
        drawEmptyViewport(ctx, '無法渲染這個頁面',
          '目前分頁沒有提供 render()，引擎可能尚未完整載入。');
      }
      updateScrollbars();
    }

    function drawEmptyViewport(ctx, heading, detail) {
      var w = state.viewportWidth;
      var h = state.viewportHeight;
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, w, h);
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#e8eef4';
      ctx.font = '700 24px "Noto Sans TC", sans-serif';
      ctx.fillText('🌐  ' + heading, 40, Math.max(40, h * 0.22));
      ctx.fillStyle = '#a7b4c2';
      ctx.font = '15px "Noto Sans TC", sans-serif';
      wrapTextLines(ctx, detail, Math.min(640, w - 80))
        .forEach(function (line, i) {
          ctx.fillText(line, 40, Math.max(40, h * 0.22) + 48 + i * 25);
        });
    }

    /* ---------- 捲動 ---------- */

    function contentSize(entry) {
      var tab = entry ? entry.tab : null;
      var size = layoutSize();
      var width = size.width;
      var height = size.height;
      if (!tab) return { width: width, height: height };
      var box = tab.rootBox;
      if (box) {
        var boxW = Number(box.width != null ? box.width : box.w);
        var boxH = Number(box.height != null ? box.height : box.h);
        if (isFinite(boxW) && boxW > 0) width = Math.max(width, boxW);
        if (isFinite(boxH) && boxH > 0) height = Math.max(height, boxH);
        if (isFinite(Number(box.x))) width += Math.max(0, Number(box.x));
        if (isFinite(Number(box.y))) height += Math.max(0, Number(box.y));
      }
      if (isFinite(Number(tab.contentWidth)) && tab.contentWidth > 0) {
        width = Math.max(width, Number(tab.contentWidth));
      }
      if (isFinite(Number(tab.contentHeight)) && tab.contentHeight > 0) {
        height = Math.max(height, Number(tab.contentHeight));
      }
      if (isFn(tab.contentSize)) {
        var cs = safeCall(tab.contentSize, tab, []);
        if (cs) {
          if (cs.width) width = Math.max(width, Number(cs.width));
          if (cs.height) height = Math.max(height, Number(cs.height));
        }
      }
      return { width: width, height: height };
    }

    function maxScroll(entry) {
      var size = layoutSize();
      var content = contentSize(entry);
      return {
        x: Math.max(0, content.width - size.width),
        y: Math.max(0, content.height - size.height)
      };
    }

    function hasKnownContent(entry) {
      var tab = entry ? entry.tab : null;
      if (!tab) return false;
      if (tab.rootBox &&
          (Number(tab.rootBox.height) > 0 ||
           Number(tab.rootBox.h) > 0)) return true;
      if (Number(tab.contentHeight) > 0) return true;
      return isFn(tab.contentSize);
    }

    function clampScroll(entry) {
      if (!entry) return;
      var tab = entry.tab;
      if (!hasKnownContent(entry)) {
        tab.scrollY = Math.max(0, Number(tab.scrollY) || 0);
        if (tab.scrollX !== undefined) {
          tab.scrollX = Math.max(0, Number(tab.scrollX) || 0);
        }
        return;
      }
      var max = maxScroll(entry);
      tab.scrollY = clamp(Number(tab.scrollY) || 0, 0, Math.max(max.y, 0));
      if (tab.scrollX !== undefined) {
        tab.scrollX = clamp(Number(tab.scrollX) || 0, 0, Math.max(max.x, 0));
      }
    }

    function scrollBy(dx, dy, opts) {
      opts = opts || {};
      var entry = activeEntry();
      if (!entry) return false;
      var tab = entry.tab;
      var beforeY = Number(tab.scrollY) || 0;
      var beforeX = Number(tab.scrollX) || 0;
      var max = maxScroll(entry);
      var known = hasKnownContent(entry);
      var targetY = known
        ? clamp(beforeY + dy, 0, max.y)
        : Math.max(0, beforeY + dy);
      var targetX = known
        ? clamp(beforeX + dx, 0, max.x)
        : Math.max(0, beforeX + dx);
      if (targetY === beforeY && targetX === beforeX) return false;

      if (settings.smoothScrolling && opts.smooth && !state.scrollAnim) {
        animateScroll(entry, targetX, targetY);
        return true;
      }
      tab.scrollY = targetY;
      if (tab.scrollX !== undefined || targetX) tab.scrollX = targetX;
      updateScrollbars();
      requestRender();
      return true;
    }

    function animateScroll(entry, targetX, targetY) {
      var tab = entry.tab;
      var startX = Number(tab.scrollX) || 0;
      var startY = Number(tab.scrollY) || 0;
      var startAt = now();
      var duration = 180;
      state.scrollAnim = true;
      function step() {
        if (destroyed || entry !== activeEntry()) {
          state.scrollAnim = false;
          return;
        }
        var t = clamp((now() - startAt) / duration, 0, 1);
        var ease = 1 - Math.pow(1 - t, 3);
        tab.scrollX = startX + (targetX - startX) * ease;
        tab.scrollY = startY + (targetY - startY) * ease;
        updateScrollbars();
        renderViewport();
        if (t < 1) requestFrame(step);
        else state.scrollAnim = false;
      }
      requestFrame(step);
    }

    function scrollToPosition(x, y) {
      var entry = activeEntry();
      if (!entry) return;
      var max = maxScroll(entry);
      entry.tab.scrollY = clamp(y, 0, max.y);
      if (entry.tab.scrollX !== undefined || x) {
        entry.tab.scrollX = clamp(x, 0, max.x);
      }
      updateScrollbars();
      requestRender();
    }

    function updateScrollbars() {
      var entry = activeEntry();
      var size = layoutSize();
      var content = contentSize(entry);
      var tab = entry ? entry.tab : null;
      var scrollY = tab ? Number(tab.scrollY) || 0 : 0;
      var scrollX = tab ? Number(tab.scrollX) || 0 : 0;
      var viewW = state.viewportWidth;
      var viewH = state.viewportHeight;
      var barSize = 12;

      var needV = content.height > size.height + 1;
      var needH = content.width > size.width + 1;
      vScroll.hidden = !needV;
      hScroll.hidden = !needH;
      scrollCorner.hidden = !(needV && needH);

      if (needV) {
        var trackH = viewH - (needH ? barSize : 0);
        var thumbH = Math.max(32, trackH * size.height / content.height);
        var maxY = Math.max(1, content.height - size.height);
        var top = (trackH - thumbH) * clamp(scrollY / maxY, 0, 1);
        vThumb.style.height = thumbH + 'px';
        vThumb.style.transform = 'translateY(' + top + 'px)';
        vScroll.style.height = trackH + 'px';
      }
      if (needH) {
        var trackW = viewW - (needV ? barSize : 0);
        var thumbW = Math.max(32, trackW * size.width / content.width);
        var maxX = Math.max(1, content.width - size.width);
        var left = (trackW - thumbW) * clamp(scrollX / maxX, 0, 1);
        hThumb.style.width = thumbW + 'px';
        hThumb.style.transform = 'translateX(' + left + 'px)';
        hScroll.style.width = trackW + 'px';
      }
    }

    function bindScrollbar(track, thumb, axis) {
      listen(track, 'mousedown', function (e) {
        e.preventDefault();
        e.stopPropagation();
        var entry = activeEntry();
        if (!entry) return;
        var size = layoutSize();
        var content = contentSize(entry);
        var rect = track.getBoundingClientRect();
        var thumbRect = thumb.getBoundingClientRect();
        var pos = axis === 'y' ? e.clientY : e.clientX;
        var thumbStart = axis === 'y' ? thumbRect.top : thumbRect.left;
        var thumbEnd = axis === 'y' ? thumbRect.bottom : thumbRect.right;
        var trackLen = axis === 'y' ? rect.height : rect.width;
        var thumbLen = axis === 'y' ? thumbRect.height : thumbRect.width;
        var maxScrollValue = axis === 'y'
          ? content.height - size.height
          : content.width - size.width;

        if (pos < thumbStart || pos > thumbEnd) {
          var page = (axis === 'y' ? size.height : size.width) * 0.9;
          var delta = pos < thumbStart ? -page : page;
          if (axis === 'y') scrollBy(0, delta, { smooth: true });
          else scrollBy(delta, 0, { smooth: true });
          return;
        }

        var startPos = pos;
        var startScroll = axis === 'y'
          ? Number(entry.tab.scrollY) || 0
          : Number(entry.tab.scrollX) || 0;
        thumb.classList.add('kb-scrollbar-thumb-active');
        function move(ev) {
          var current = axis === 'y' ? ev.clientY : ev.clientX;
          var travel = Math.max(1, trackLen - thumbLen);
          var ratio = (current - startPos) / travel;
          var value = clamp(startScroll + ratio * maxScrollValue,
            0, Math.max(0, maxScrollValue));
          if (axis === 'y') scrollToPosition(entry.tab.scrollX || 0, value);
          else scrollToPosition(value, entry.tab.scrollY || 0);
        }
        function up() {
          thumb.classList.remove('kb-scrollbar-thumb-active');
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
        }
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
        cleanups.push(up);
      });
    }

    /* ---------- 縮放 ---------- */

    function setZoom(zoom, opts) {
      opts = opts || {};
      var entry = activeEntry();
      if (!entry) return 1;
      var value = safeSetZoom(entry.tab, zoom);
      resizeViewport();
      syncChrome();
      if (!opts.quiet) showZoomBubble(value);
      scheduleSessionSave();
      return value;
    }

    function zoomStep(delta) {
      var tab = activeTab();
      var current = tab && tab.zoom ? tab.zoom : 1;
      var next = current;
      if (delta > 0) {
        for (var i = 0; i < ZOOM_LEVELS.length; i++) {
          if (ZOOM_LEVELS[i] > current + 0.001) {
            next = ZOOM_LEVELS[i];
            break;
          }
          next = MAX_ZOOM;
        }
      } else {
        for (var j = ZOOM_LEVELS.length - 1; j >= 0; j--) {
          if (ZOOM_LEVELS[j] < current - 0.001) {
            next = ZOOM_LEVELS[j];
            break;
          }
          next = MIN_ZOOM;
        }
      }
      return setZoom(next);
    }

    function showZoomBubble(zoom) {
      zoomBubble.textContent = Math.round(zoom * 100) + '%';
      zoomBubble.hidden = false;
      zoomBubble.classList.add('kb-zoom-bubble-show');
      clearTimeout(state.zoomBubbleTimer);
      state.zoomBubbleTimer = setTimeout(function () {
        zoomBubble.classList.remove('kb-zoom-bubble-show');
        setTimeout(function () { zoomBubble.hidden = true; }, 180);
      }, 1100);
    }

    /* ---------- 書籤 ---------- */

    function toggleBookmark() {
      var tab = activeTab();
      if (!tab || !tab.url || tab.url === NEW_TAB_URL) {
        setStatus('這個頁面無法加入書籤');
        return;
      }
      if (isBookmarked(tab.url)) {
        var existing = getBookmarks().filter(function (bm) {
          return sameUrl(bm.url, tab.url);
        })[0];
        showBookmarkDialog(existing || {
          url: tab.url,
          title: tab.title || tab.url
        }, true);
      } else {
        addBookmark({
          url: tab.url,
          title: tab.title || hostOf(tab.url),
          icon: tab.favicon || ''
        });
        setStatus('已加入書籤');
        renderBookmarksBar();
        syncChrome();
        if (state.panel === 'bookmarks') renderPanel();
      }
    }

    function bookmarkFolders() {
      var folders = {};
      getBookmarks().forEach(function (bm) {
        if (bm.folder) folders[bm.folder] = true;
      });
      return Object.keys(folders).sort(function (a, b) {
        return a.localeCompare(b, 'zh-Hant');
      });
    }

    function renderBookmarksBar() {
      clearNode(bookmarksBar);
      if (!settings.showBookmarksBar) {
        bookmarksBar.hidden = true;
        return;
      }
      bookmarksBar.hidden = false;
      var bookmarks = getBookmarks();
      if (!bookmarks.length) {
        el('span', 'kb-bookmarks-empty',
          '尚無書籤 — 按 Ctrl+D 或點網址列的 ☆ 加入', bookmarksBar);
        return;
      }

      var folders = {};
      var loose = [];
      bookmarks.forEach(function (bm) {
        if (bm.folder) {
          if (!folders[bm.folder]) folders[bm.folder] = [];
          folders[bm.folder].push(bm);
        } else {
          loose.push(bm);
        }
      });

      Object.keys(folders).sort(function (a, b) {
        return a.localeCompare(b, 'zh-Hant');
      }).forEach(function (folder) {
        var btn = el('button', 'kb-bookmark-item kb-bookmark-folder',
          null, bookmarksBar);
        btn.type = 'button';
        btn.title = '資料夾：' + folder;
        el('span', 'kb-bookmark-icon', '📁', btn);
        el('span', 'kb-bookmark-label', folder, btn);
        el('span', 'kb-bookmark-caret', '▾', btn);
        listen(btn, 'click', function (e) {
          e.stopPropagation();
          showBookmarkFolderMenu(folder, folders[folder], btn);
        });
      });

      loose.forEach(function (bm) {
        bookmarksBar.appendChild(bookmarkBarItem(bm));
      });

      var manageBtn = el('button', 'kb-bookmarks-manage', '管理…',
        bookmarksBar);
      manageBtn.type = 'button';
      manageBtn.title = '書籤管理員 (Ctrl+Shift+O)';
      listen(manageBtn, 'click', function () { openPanel('bookmarks'); });
    }

    function bookmarkBarItem(bm) {
      var btn = el('button', 'kb-bookmark-item', null);
      btn.type = 'button';
      btn.title = bm.title + '\n' + bm.url;
      var iconSlot = el('span', 'kb-bookmark-icon', null, btn);
      iconSlot.appendChild(faviconNode(bm.icon || '⭐'));
      el('span', 'kb-bookmark-label', bm.title, btn);
      listen(btn, 'click', function (e) {
        if (e.ctrlKey || e.metaKey) {
          newTab(bm.url, { background: true, afterActive: true });
        } else {
          navigateActive(bm.url);
        }
      });
      listen(btn, 'mousedown', function (e) {
        if (e.button === 1) {
          e.preventDefault();
          newTab(bm.url, { background: true, afterActive: true });
        }
      });
      listen(btn, 'contextmenu', function (e) {
        e.preventDefault();
        e.stopPropagation();
        showContextMenu(e.clientX, e.clientY, [
          { label: '開啟', icon: '➡️', action: function () {
            navigateActive(bm.url);
          } },
          { label: '在新分頁開啟', icon: '🗂️', action: function () {
            newTab(bm.url, { afterActive: true });
          } },
          { label: '編輯書籤…', icon: '✏️', action: function () {
            showBookmarkDialog(bm, true);
          } },
          { separator: true },
          { label: '複製網址', icon: '📋', action: function () {
            copyText(bm.url, '已複製書籤網址');
          } },
          { label: '移除書籤', icon: '🗑️', danger: true, action: function () {
            removeBookmark(bm.id || bm.url);
            renderBookmarksBar();
            syncChrome();
            setStatus('已移除書籤');
          } }
        ]);
      });
      return btn;
    }

    function showBookmarkFolderMenu(folder, items, anchor) {
      var rect = anchor.getBoundingClientRect();
      var menuItems = items.map(function (bm) {
        return {
          label: bm.title,
          icon: bm.icon || '⭐',
          hint: prettyUrl(bm.url),
          action: function () { navigateActive(bm.url); }
        };
      });
      menuItems.push({ separator: true });
      menuItems.push({
        label: '全部在新分頁開啟',
        icon: '🗂️',
        action: function () {
          items.forEach(function (bm, i) {
            newTab(bm.url, { background: i > 0, afterActive: true });
          });
        }
      });
      menuItems.push({
        label: '管理「' + folder + '」…',
        icon: '✏️',
        action: function () { openPanel('bookmarks'); }
      });
      showContextMenu(rect.left, rect.bottom + 4, menuItems,
        { anchorBelow: true });
    }

    function showBookmarkDialog(bookmark, isExisting) {
      var bm = normalizeBookmark(bookmark) || {
        url: '', title: '', folder: ''
      };
      var dialog = createDialog({
        title: isExisting ? '編輯書籤' : '加入書籤',
        icon: '⭐',
        width: 440
      });
      var form = el('div', 'kb-form', null, dialog.body);

      el('label', 'kb-form-label', '名稱', form);
      var titleInput = el('input', 'kb-form-input', null, form);
      titleInput.value = bm.title;
      titleInput.placeholder = '書籤名稱';

      el('label', 'kb-form-label', '網址', form);
      var urlInput = el('input', 'kb-form-input', null, form);
      urlInput.value = bm.url;
      urlInput.placeholder = 'kavalan://home';
      urlInput.spellcheck = false;

      el('label', 'kb-form-label', '資料夾（留空 = 書籤列）', form);
      var folderInput = el('input', 'kb-form-input', null, form);
      folderInput.value = bm.folder || '';
      folderInput.placeholder = '例如：工作、威士忌';
      var folderListId = uid('folders');
      folderInput.setAttribute('list', folderListId);
      var datalist = el('datalist', null, null, form);
      datalist.id = folderListId;
      bookmarkFolders().forEach(function (folder) {
        var opt = el('option', null, null, datalist);
        opt.value = folder;
      });

      var errorEl = el('div', 'kb-form-error', '', form);
      errorEl.hidden = true;

      if (isExisting) {
        textButton('kb-btn-danger', '移除書籤', dialog.footer,
          function () {
            removeBookmark(bm.id || bm.url);
            dialog.close();
            renderBookmarksBar();
            syncChrome();
            if (state.panel === 'bookmarks') renderPanel();
            setStatus('已移除書籤');
          });
        el('span', 'kb-form-spacer', null, dialog.footer);
      }
      textButton('', '取消', dialog.footer, function () {
        dialog.close();
      });
      var saveBtn = textButton('kb-btn-primary', '儲存', dialog.footer,
        function () {
          var url = trim(urlInput.value);
          var title = trim(titleInput.value) || url;
          if (!url) {
            errorEl.textContent = '網址不能空白。';
            errorEl.hidden = false;
            urlInput.focus();
            return;
          }
          if (isExisting && bm.id) removeBookmark(bm.id);
          else if (isExisting) removeBookmark(bm.url);
          addBookmark({
            id: bm.id,
            url: normalizeUrl(url, settings),
            title: title,
            icon: bm.icon || '',
            folder: trim(folderInput.value)
          });
          dialog.close();
          renderBookmarksBar();
          syncChrome();
          if (state.panel === 'bookmarks') renderPanel();
          setStatus('書籤已儲存');
        });
      [titleInput, urlInput, folderInput].forEach(function (input) {
        listen(input, 'keydown', function (e) {
          e.stopPropagation();
          if (e.key === 'Enter') saveBtn.click();
          if (e.key === 'Escape') dialog.close();
        });
      });
      setTimeout(function () {
        titleInput.focus();
        titleInput.select();
      }, 0);
      return dialog;
    }

    /* ---------- 網址列與建議 ---------- */

    function showSuggestions() {
      var query = addressInput.value;
      state.suggestions = buildSuggestions(query, settings);
      state.suggestionIndex = -1;
      renderSuggestions();
    }

    function renderSuggestions() {
      clearNode(suggestionsEl);
      if (!state.suggestions.length) {
        suggestionsEl.hidden = true;
        addressInput.setAttribute('aria-expanded', 'false');
        return;
      }
      suggestionsEl.hidden = false;
      addressInput.setAttribute('aria-expanded', 'true');
      state.suggestions.forEach(function (item, index) {
        var row = el('div', 'kb-suggestion', null, suggestionsEl);
        row.setAttribute('role', 'option');
        row.id = uid('suggestion');
        row.setAttribute('aria-selected',
          index === state.suggestionIndex ? 'true' : 'false');
        if (index === state.suggestionIndex) {
          row.classList.add('kb-suggestion-active');
          addressInput.setAttribute('aria-activedescendant', row.id);
        }
        var iconSlot = el('span', 'kb-suggestion-icon', null, row);
        iconSlot.appendChild(faviconNode(item.icon));
        var main = el('span', 'kb-suggestion-main', null, row);
        el('span', 'kb-suggestion-title', item.title, main);
        el('span', 'kb-suggestion-detail', item.detail, main);
        el('span', 'kb-suggestion-type kb-suggestion-type-' + item.type,
          suggestionTypeLabel(item.type), row);
        listen(row, 'mousedown', function (e) {
          e.preventDefault();
          chooseSuggestion(index, e);
        });
        listen(row, 'mouseenter', function () {
          state.suggestionIndex = index;
          renderSuggestions();
        });
      });
    }

    function suggestionTypeLabel(type) {
      var labels = {
        navigate: '前往',
        search: '搜尋',
        bookmark: '書籤',
        history: '歷史',
        page: '內建'
      };
      return labels[type] || type;
    }

    function hideSuggestions() {
      suggestionsEl.hidden = true;
      state.suggestions = [];
      state.suggestionIndex = -1;
      addressInput.setAttribute('aria-expanded', 'false');
      addressInput.removeAttribute('aria-activedescendant');
    }

    function moveSuggestion(delta) {
      if (suggestionsEl.hidden || !state.suggestions.length) {
        showSuggestions();
        return;
      }
      var count = state.suggestions.length;
      var next = state.suggestionIndex + delta;
      if (next < -1) next = count - 1;
      if (next >= count) next = -1;
      state.suggestionIndex = next;
      renderSuggestions();
      if (next >= 0) {
        addressInput.value = displayUrl(state.suggestions[next].url) ||
          state.suggestions[next].title;
      }
    }

    function chooseSuggestion(index, event) {
      var item = state.suggestions[index];
      if (!item) return;
      if (item.type === 'search') rememberSearch(item.title);
      if (event && (event.ctrlKey || event.metaKey)) {
        newTab(item.url, { background: true, afterActive: true });
        hideSuggestions();
        addressInput.blur();
        return;
      }
      navigateActive(item.url);
    }

    function focusAddressBar() {
      var tab = activeTab();
      state.addressBeforeEdit = tab ? displayUrl(tab.url || '') : '';
      state.addressEditing = true;
      addressInput.focus();
      addressInput.select();
      showSuggestions();
    }

    function revertAddressBar() {
      var tab = activeTab();
      addressInput.value = tab ? displayUrl(tab.url || '') : '';
      state.addressEditing = false;
      hideSuggestions();
      addressInput.blur();
      canvas.focus();
    }

    listen(addressInput, 'focus', function () {
      state.addressEditing = true;
      var tab = activeTab();
      state.addressBeforeEdit = tab ? displayUrl(tab.url || '') : '';
      setTimeout(function () { addressInput.select(); }, 0);
      showSuggestions();
    });
    listen(addressInput, 'blur', function () {
      setTimeout(function () {
        if (destroyed) return;
        if (document.activeElement === addressInput) return;
        hideSuggestions();
        if (state.addressEditing) {
          state.addressEditing = false;
          var tab = activeTab();
          addressInput.value = tab ? displayUrl(tab.url || '') : '';
        }
      }, 120);
    });
    listen(addressInput, 'input', function () {
      state.addressEditing = true;
      showSuggestions();
    });
    listen(addressInput, 'keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        if (state.suggestionIndex >= 0 &&
            state.suggestions[state.suggestionIndex]) {
          chooseSuggestion(state.suggestionIndex, e);
        } else {
          navigateActive(addressInput.value);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (!suggestionsEl.hidden) hideSuggestions();
        else revertAddressBar();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        moveSuggestion(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        moveSuggestion(-1);
      } else if (e.key === 'Tab' && !suggestionsEl.hidden &&
                 state.suggestions.length) {
        e.preventDefault();
        moveSuggestion(e.shiftKey ? -1 : 1);
      }
    });

    /* ---------- 尋找列 ---------- */

    function openFind() {
      findBar.hidden = false;
      state.findOpen = true;
      findInput.focus();
      findInput.select();
      if (state.findQuery) runFind(state.findQuery, true);
      resizeViewport();
    }

    function closeFind() {
      findBar.hidden = true;
      state.findOpen = false;
      state.findCount = 0;
      state.findIndex = -1;
      findCountEl.textContent = '';
      var tab = activeTab();
      if (tab && isFn(tab.find)) safeCall(tab.find, tab, ['']);
      canvas.focus();
      resizeViewport();
      requestRender();
    }

    function parseFindResult(result) {
      if (result == null) return { count: 0, index: -1 };
      if (typeof result === 'number') {
        return { count: result, index: result > 0 ? 0 : -1 };
      }
      if (Array.isArray(result)) {
        return { count: result.length, index: result.length ? 0 : -1 };
      }
      if (isObj(result)) {
        var count = Number(result.count != null ? result.count
          : (result.total != null ? result.total
            : (result.matches ? result.matches.length : 0)));
        var index = Number(result.index != null ? result.index
          : (result.current != null ? result.current : -1));
        if (!isFinite(count)) count = 0;
        if (!isFinite(index)) index = count > 0 ? 0 : -1;
        return { count: count, index: index };
      }
      return { count: 0, index: -1 };
    }

    function runFind(query, keepIndex) {
      state.findQuery = query;
      var tab = activeTab();
      if (!tab || !trim(query)) {
        state.findCount = 0;
        state.findIndex = -1;
        findCountEl.textContent = '';
        findBar.classList.remove('kb-find-no-results');
        if (tab && isFn(tab.find)) safeCall(tab.find, tab, ['']);
        requestRender();
        return;
      }
      var result = null;
      if (isFn(tab.find)) {
        result = safeCall(tab.find, tab,
          [query, { caseSensitive: findCaseSensitive }]);
        if (result === undefined) result = safeCall(tab.find, tab, [query]);
      }
      var parsed = parseFindResult(result);
      state.findCount = parsed.count;
      if (!keepIndex || state.findIndex < 0) {
        state.findIndex = parsed.index;
      }
      if (state.findCount > 0) {
        state.findIndex = clamp(state.findIndex, 0, state.findCount - 1);
        findCountEl.textContent =
          (state.findIndex + 1) + ' / ' + state.findCount;
      } else {
        state.findIndex = -1;
        findCountEl.textContent = '無結果';
      }
      findBar.classList.toggle('kb-find-no-results',
        state.findCount === 0);
      requestRender();
    }

    function findStep(delta) {
      var tab = activeTab();
      if (!tab) return;
      if (!state.findQuery) {
        openFind();
        return;
      }
      var result = null;
      if (delta > 0 && isFn(tab.findNext)) {
        result = safeCall(tab.findNext, tab, []);
      } else if (delta < 0 && isFn(tab.findPrev)) {
        result = safeCall(tab.findPrev, tab, []);
      }
      var parsed = parseFindResult(result);
      if (parsed.count > 0) state.findCount = parsed.count;
      if (parsed.index >= 0) {
        state.findIndex = parsed.index;
      } else if (state.findCount > 0) {
        state.findIndex =
          (state.findIndex + delta + state.findCount) % state.findCount;
      }
      if (state.findCount > 0) {
        findCountEl.textContent =
          (state.findIndex + 1) + ' / ' + state.findCount;
      }
      requestRender();
    }

    listen(findInput, 'input', function () {
      runFind(findInput.value, false);
    });
    listen(findInput, 'keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        findStep(e.shiftKey ? -1 : 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeFind();
      }
    });

    /* ---------- 浮動選單 / 彈出層 ---------- */

    function closeFloating() {
      if (state.contextMenuEl) {
        state.contextMenuEl.remove();
        state.contextMenuEl = null;
      }
      if (state.popoverEl) {
        state.popoverEl.remove();
        state.popoverEl = null;
      }
      state.menuOpen = false;
      menuBtn.setAttribute('aria-expanded', 'false');
    }

    function positionFloating(node, x, y) {
      root.appendChild(node);
      var rootRect = root.getBoundingClientRect();
      var rect = node.getBoundingClientRect();
      var left = x - rootRect.left;
      var top = y - rootRect.top;
      if (left + rect.width > rootRect.width - 6) {
        left = Math.max(6, rootRect.width - rect.width - 6);
      }
      if (top + rect.height > rootRect.height - 6) {
        top = Math.max(6, rootRect.height - rect.height - 6);
      }
      node.style.left = Math.max(4, left) + 'px';
      node.style.top = Math.max(4, top) + 'px';
    }

    function showContextMenu(x, y, items, opts) {
      opts = opts || {};
      closeFloating();
      var menu = el('div', 'kb-menu' + (opts.className
        ? ' ' + opts.className : ''));
      menu.setAttribute('role', 'menu');
      items.forEach(function (item) {
        if (!item) return;
        if (item.separator) {
          el('div', 'kb-menu-separator', null, menu);
          return;
        }
        if (item.heading) {
          el('div', 'kb-menu-heading', item.heading, menu);
          return;
        }
        var row = el('button', 'kb-menu-item', null, menu);
        row.type = 'button';
        row.setAttribute('role', 'menuitem');
        if (item.danger) row.classList.add('kb-menu-item-danger');
        if (item.disabled) {
          row.disabled = true;
          row.classList.add('kb-is-disabled');
        }
        if (item.checked !== undefined) {
          el('span', 'kb-menu-check', item.checked ? '✓' : '', row);
        }
        var iconSlot = el('span', 'kb-menu-icon', null, row);
        if (item.icon) iconSlot.appendChild(faviconNode(item.icon));
        var main = el('span', 'kb-menu-main', null, row);
        el('span', 'kb-menu-label', item.label, main);
        if (item.hint) el('span', 'kb-menu-hint', item.hint, main);
        if (item.shortcut) {
          el('span', 'kb-menu-shortcut', item.shortcut, row);
        }
        listen(row, 'click', function (e) {
          e.stopPropagation();
          if (item.disabled) return;
          if (!item.keepOpen) closeFloating();
          if (isFn(item.action)) item.action(e);
        });
      });
      state.contextMenuEl = menu;
      positionFloating(menu, x, y);
      return menu;
    }

    function showPopover(anchor, build, className) {
      closeFloating();
      var pop = el('div', 'kb-popover ' + (className || ''));
      build(pop);
      state.popoverEl = pop;
      var rect = anchor.getBoundingClientRect();
      positionFloating(pop, rect.left, rect.bottom + 6);
      return pop;
    }

    listen(root, 'mousedown', function (e) {
      if (state.contextMenuEl &&
          !state.contextMenuEl.contains(e.target)) {
        closeFloating();
      } else if (state.popoverEl && !state.popoverEl.contains(e.target) &&
                 e.target !== siteInfoBtn && e.target !== menuBtn) {
        closeFloating();
      }
    });

    function showTabContextMenu(entry, x, y) {
      var tab = entry.tab;
      var index = state.tabs.indexOf(entry);
      showContextMenu(x, y, [
        { label: '重新載入', icon: '↻', shortcut: 'Ctrl+R',
          action: function () {
            activateTab(entry.id);
            reloadOrStop();
          } },
        { label: '複製分頁', icon: '🗂️', action: function () {
          duplicateTab(entry.id);
        } },
        { label: entry.pinned ? '取消釘選分頁' : '釘選分頁',
          icon: '📌', action: function () { togglePinTab(entry.id); } },
        { label: isBookmarked(tab.url) ? '編輯書籤…' : '加入書籤',
          icon: '⭐', shortcut: 'Ctrl+D', action: function () {
            activateTab(entry.id);
            toggleBookmark();
          } },
        { separator: true },
        { label: '複製網址', icon: '📋', action: function () {
          copyText(tab.url || '', '已複製網址');
        } },
        { label: '檢視原始碼', icon: '🧾', shortcut: 'Ctrl+U',
          action: function () {
            activateTab(entry.id);
            openViewSource();
          } },
        { label: '檢查', icon: '🛠️', shortcut: 'F12', action: function () {
          activateTab(entry.id);
          toggleDevtools(true);
        } },
        { separator: true },
        { label: '關閉分頁', icon: '✕', shortcut: 'Ctrl+W',
          action: function () { closeTab(entry.id); } },
        { label: '關閉其他分頁', icon: '🧹',
          disabled: state.tabs.length < 2,
          action: function () { closeOtherTabs(entry.id); } },
        { label: '關閉右側分頁', icon: '➡️',
          disabled: index >= state.tabs.length - 1,
          action: function () { closeTabsToRight(entry.id); } }
      ]);
    }

    function showPageContextMenu(x, y, pagePoint) {
      var tab = activeTab();
      var items = [];
      if (state.hoverUrl) {
        items.push({ heading: truncate(state.hoverUrl, 64) });
        items.push({ label: '在新分頁開啟連結', icon: '🗂️',
          action: function () { newTab(state.hoverUrl); } });
        items.push({ label: '複製連結網址', icon: '📋',
          action: function () {
            copyText(state.hoverUrl, '已複製連結網址');
          } });
        items.push({ label: '將連結加入書籤', icon: '⭐',
          action: function () {
            addBookmark({ url: state.hoverUrl, title: state.hoverUrl });
            renderBookmarksBar();
            syncChrome();
            setStatus('已加入書籤');
          } });
        items.push({ separator: true });
      }
      items.push({ label: '上一頁', icon: '←', shortcut: 'Alt+←',
        disabled: !canGoBack(tab), action: goBack });
      items.push({ label: '下一頁', icon: '→', shortcut: 'Alt+→',
        disabled: !canGoForward(tab), action: goForward });
      items.push({ label: '重新載入', icon: '↻', shortcut: 'Ctrl+R',
        action: reloadOrStop });
      items.push({ separator: true });
      items.push({ label: '另存頁面…', icon: '💾', shortcut: 'Ctrl+S',
        action: savePage });
      items.push({ label: '列印…', icon: '🖨️', shortcut: 'Ctrl+P',
        action: printPage });
      items.push({ label: '閱讀模式', icon: '📖', action: openReaderMode });
      items.push({ separator: true });
      items.push({ label: '複製網址', icon: '📋', action: function () {
        copyText(tab ? tab.url : '', '已複製網址');
      } });
      items.push({ label: '全選', icon: '🔤', shortcut: 'Ctrl+A',
        action: function () { selectAllInPage(); } });
      items.push({ label: '檢視原始碼', icon: '🧾', shortcut: 'Ctrl+U',
        action: function () { openViewSource(); } });
      items.push({ label: '檢查', icon: '🛠️', shortcut: 'F12',
        action: function () { toggleDevtools(true); } });
      void pagePoint;
      showContextMenu(x, y, items);
    }

    function toggleMainMenu() {
      if (state.menuOpen) {
        closeFloating();
        return;
      }
      var rect = menuBtn.getBoundingClientRect();
      var tab = activeTab();
      var zoom = tab && tab.zoom ? tab.zoom : 1;
      var menu = showContextMenu(rect.right - 300, rect.bottom + 6, [
        { label: '新分頁', icon: '➕', shortcut: 'Ctrl+T',
          action: function () {
            newTab(NEW_TAB_URL, { focusAddress: true });
          } },
        { label: '新視窗', icon: '🪟', shortcut: 'Ctrl+N',
          action: function () { openNewWindow(); } },
        { label: '重新開啟已關閉的分頁', icon: '↩️',
          shortcut: 'Ctrl+Shift+T',
          disabled: !state.closedTabs.length,
          action: reopenClosedTab },
        { separator: true },
        { heading: '縮放' },
        { label: '縮小', icon: '－', shortcut: 'Ctrl+－',
          keepOpen: true, action: function () {
            zoomStep(-1);
            refreshMenuZoom(menu);
          } },
        { label: Math.round(zoom * 100) + '%', icon: '🔍',
          hint: '點按重設為 100%',
          keepOpen: true, action: function () {
            setZoom(1);
            refreshMenuZoom(menu);
          } },
        { label: '放大', icon: '＋', shortcut: 'Ctrl+＋',
          keepOpen: true, action: function () {
            zoomStep(1);
            refreshMenuZoom(menu);
          } },
        { separator: true },
        { label: '歷史紀錄', icon: '🕘', shortcut: 'Ctrl+H',
          action: function () { openPanel('history'); } },
        { label: '書籤管理員', icon: '⭐', shortcut: 'Ctrl+Shift+O',
          action: function () { openPanel('bookmarks'); } },
        { label: '下載', icon: '⬇️', shortcut: 'Ctrl+J',
          action: function () { openPanel('downloads'); } },
        { label: '在頁面中尋找', icon: '🔍', shortcut: 'Ctrl+F',
          action: openFind },
        { separator: true },
        { label: '顯示書籤列', icon: '🔖', shortcut: 'Ctrl+Shift+B',
          checked: settings.showBookmarksBar,
          action: function () {
            updateSettings({
              showBookmarksBar: !settings.showBookmarksBar
            });
          } },
        { label: '閱讀模式', icon: '📖', action: openReaderMode },
        { label: '另存頁面…', icon: '💾', shortcut: 'Ctrl+S',
          action: savePage },
        { label: '列印…', icon: '🖨️', shortcut: 'Ctrl+P',
          action: printPage },
        { separator: true },
        { label: '檢視原始碼', icon: '🧾', shortcut: 'Ctrl+U',
          action: function () { openViewSource(); } },
        { label: '開發者工具', icon: '🛠️', shortcut: 'F12',
          checked: state.devtoolsOpen,
          action: function () { toggleDevtools(); } },
        { separator: true },
        { label: '設定', icon: '⚙️',
          action: function () { openPanel('settings'); } },
        { label: '鍵盤快捷鍵', icon: '⌨️', shortcut: 'Ctrl+/',
          action: showShortcutsDialog },
        { label: '關於 WhiskyBoss Browser', icon: 'ℹ️',
          action: function () { openPanel('about'); } }
      ], { className: 'kb-main-menu' });
      state.menuOpen = true;
      menuBtn.setAttribute('aria-expanded', 'true');
    }

    function refreshMenuZoom(menu) {
      var tab = activeTab();
      var zoom = tab && tab.zoom ? tab.zoom : 1;
      var labels = menu.querySelectorAll('.kb-menu-label');
      labels.forEach(function (label) {
        if (/^\d+%$/.test(label.textContent)) {
          label.textContent = Math.round(zoom * 100) + '%';
        }
      });
    }

    function toggleTabSearch() {
      if (state.popoverEl) {
        closeFloating();
        return;
      }
      var anchor = tabStrip.querySelector('.kb-tab-list-btn');
      showPopover(anchor, function (pop) {
        pop.classList.add('kb-tab-search');
        var input = el('input', 'kb-tab-search-input', null, pop);
        input.placeholder = '搜尋分頁…';
        input.setAttribute('aria-label', '搜尋分頁');
        var list = el('div', 'kb-tab-search-list', null, pop);
        function renderList() {
          clearNode(list);
          var q = trim(input.value).toLowerCase();
          var matches = state.tabs.filter(function (entry) {
            if (!q) return true;
            return (entry.tab.title || '').toLowerCase().indexOf(q) >= 0 ||
              (entry.tab.url || '').toLowerCase().indexOf(q) >= 0;
          });
          if (!matches.length) {
            el('div', 'kb-panel-empty', '找不到符合的分頁。', list);
          }
          matches.forEach(function (entry) {
            var row = el('button', 'kb-tab-search-item', null, list);
            row.type = 'button';
            if (entry.id === state.activeId) {
              row.classList.add('kb-is-active');
            }
            var iconSlot = el('span', 'kb-tab-search-icon', null, row);
            iconSlot.appendChild(faviconNode(entry.tab.favicon));
            var main = el('span', 'kb-tab-search-main', null, row);
            el('span', 'kb-tab-search-title',
              entry.tab.title || '新分頁', main);
            el('span', 'kb-tab-search-url',
              prettyUrl(entry.tab.url || ''), main);
            listen(row, 'click', function () {
              closeFloating();
              activateTab(entry.id);
            });
          });
          if (state.closedTabs.length) {
            el('div', 'kb-menu-heading', '最近關閉', list);
            state.closedTabs.slice(0, 6).forEach(function (closed) {
              var row = el('button', 'kb-tab-search-item', null, list);
              row.type = 'button';
              el('span', 'kb-tab-search-icon', '↩️', row);
              var main = el('span', 'kb-tab-search-main', null, row);
              el('span', 'kb-tab-search-title',
                closed.title || closed.url, main);
              el('span', 'kb-tab-search-url', prettyUrl(closed.url), main);
              listen(row, 'click', function () {
                closeFloating();
                state.closedTabs.splice(
                  state.closedTabs.indexOf(closed), 1);
                newTab(closed.url, { pinned: closed.pinned });
              });
            });
          }
        }
        listen(input, 'input', renderList);
        listen(input, 'keydown', function (e) {
          e.stopPropagation();
          if (e.key === 'Escape') closeFloating();
        });
        renderList();
        setTimeout(function () { input.focus(); }, 0);
      });
    }

    function toggleSiteInfo() {
      if (state.popoverEl) {
        closeFloating();
        return;
      }
      var tab = activeTab();
      var info = securityInfo(tab ? tab.url : '');
      showPopover(siteInfoBtn, function (pop) {
        pop.classList.add('kb-site-info');
        var head = el('div', 'kb-site-info-head', null, pop);
        el('span', 'kb-site-info-icon', info.icon, head);
        var headMain = el('div', 'kb-site-info-head-main', null, head);
        el('div', 'kb-site-info-title', info.label, headMain);
        el('div', 'kb-site-info-host',
          tab ? hostOf(tab.url) : '—', headMain);
        el('p', 'kb-site-info-detail', info.detail, pop);
        var table = el('div', 'kb-site-info-table', null, pop);
        function row(label, value) {
          el('span', 'kb-site-info-key', label, table);
          el('span', 'kb-site-info-value', value, table);
        }
        row('網址', tab ? tab.url : '—');
        row('標題', tab && tab.title ? tab.title : '—');
        row('縮放', Math.round(((tab && tab.zoom) || 1) * 100) + '%');
        row('書籤', tab && isBookmarked(tab.url) ? '已加入' : '未加入');
        row('網路請求', String(
          tab && Array.isArray(tab.networkLog) ? tab.networkLog.length : 0));
        row('主控台訊息', String(
          tab && Array.isArray(tab.consoleLog) ? tab.consoleLog.length : 0));
        var actions = el('div', 'kb-site-info-actions', null, pop);
        textButton('', '複製網址', actions, function () {
          copyText(tab ? tab.url : '', '已複製網址');
          closeFloating();
        });
        textButton('', '檢視原始碼', actions, function () {
          closeFloating();
          openViewSource();
        });
      });
    }

    /* ---------- 對話框 ---------- */

    function createDialog(opts) {
      opts = opts || {};
      var overlay = el('div', 'kb-dialog-overlay', null, root);
      var card = el('div', 'kb-dialog', null, overlay);
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-modal', 'true');
      card.setAttribute('aria-label', opts.title || '對話框');
      if (opts.width) card.style.width = 'min(' + opts.width + 'px, 94%)';
      if (opts.className) card.classList.add(opts.className);

      var head = el('div', 'kb-dialog-head', null, card);
      if (opts.icon) el('span', 'kb-dialog-icon', opts.icon, head);
      el('span', 'kb-dialog-title', opts.title || '', head);
      var closeBtn = iconButton('kb-dialog-close', '✕', '關閉', head,
        function () { dialog.close(opts.dismissValue); });

      var dialogBody = el('div', 'kb-dialog-body', null, card);
      var footer = el('div', 'kb-dialog-footer', null, card);

      var settled = false;
      var dialog = {
        element: overlay,
        card: card,
        body: dialogBody,
        footer: footer,
        close: function (value) {
          if (settled) return;
          settled = true;
          overlay.remove();
          document.removeEventListener('keydown', keyHandler, true);
          if (isFn(opts.onClose)) opts.onClose(value);
        }
      };

      function keyHandler(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          dialog.close(opts.dismissValue);
        }
      }
      document.addEventListener('keydown', keyHandler, true);
      cleanups.push(function () {
        document.removeEventListener('keydown', keyHandler, true);
      });

      listen(overlay, 'mousedown', function (e) {
        if (e.target === overlay && opts.dismissOnBackdrop !== false) {
          dialog.close(opts.dismissValue);
        }
      });
      void closeBtn;
      return dialog;
    }

    function enqueueDialog(build) {
      return new Promise(function (resolve) {
        state.dialogQueue.push(function () {
          build(function (value) {
            state.dialogOpen = false;
            resolve(value);
            var next = state.dialogQueue.shift();
            if (next) {
              state.dialogOpen = true;
              next();
            }
          });
        });
        if (!state.dialogOpen) {
          state.dialogOpen = true;
          state.dialogQueue.shift()();
        }
      });
    }

    function pageDialogTitle(entry) {
      var host = entry && entry.tab ? hostOf(entry.tab.url) : '';
      return host ? host + ' 表示' : '這個頁面表示';
    }

    function showAlertDialog(entry, message, cb) {
      var promise = enqueueDialog(function (done) {
        var dialog = createDialog({
          title: pageDialogTitle(entry),
          icon: '💬',
          width: 420,
          onClose: function () { done(undefined); }
        });
        el('p', 'kb-dialog-message', str(message), dialog.body);
        var okBtn = textButton('kb-btn-primary', '確定', dialog.footer,
          function () { dialog.close(); });
        setTimeout(function () { okBtn.focus(); }, 0);
      });
      if (isFn(cb)) promise.then(function () { cb(); });
      return promise;
    }

    function showConfirmDialog(entry, message, cb) {
      var promise = enqueueDialog(function (done) {
        var dialog = createDialog({
          title: pageDialogTitle(entry),
          icon: '❓',
          width: 420,
          dismissValue: false,
          onClose: function (value) { done(value === true); }
        });
        el('p', 'kb-dialog-message', str(message), dialog.body);
        textButton('', '取消', dialog.footer, function () {
          dialog.close(false);
        });
        var okBtn = textButton('kb-btn-primary', '確定', dialog.footer,
          function () { dialog.close(true); });
        setTimeout(function () { okBtn.focus(); }, 0);
      });
      if (isFn(cb)) promise.then(function (value) { cb(value); });
      return promise;
    }

    function showPromptDialog(entry, message, defaultValue, cb) {
      /* 相容 onPrompt(message, cb) 的簽名。 */
      if (isFn(defaultValue) && !cb) {
        cb = defaultValue;
        defaultValue = '';
      }
      var promise = enqueueDialog(function (done) {
        var dialog = createDialog({
          title: pageDialogTitle(entry),
          icon: '✏️',
          width: 440,
          dismissValue: null,
          onClose: function (value) {
            done(value === undefined ? null : value);
          }
        });
        el('p', 'kb-dialog-message', str(message), dialog.body);
        var input = el('input', 'kb-form-input', null, dialog.body);
        input.value = str(defaultValue || '');
        textButton('', '取消', dialog.footer, function () {
          dialog.close(null);
        });
        var okBtn = textButton('kb-btn-primary', '確定', dialog.footer,
          function () { dialog.close(input.value); });
        listen(input, 'keydown', function (e) {
          e.stopPropagation();
          if (e.key === 'Enter') dialog.close(input.value);
        });
        void okBtn;
        setTimeout(function () {
          input.focus();
          input.select();
        }, 0);
      });
      if (isFn(cb)) promise.then(function (value) { cb(value); });
      return promise;
    }

    function normalizeSelectOptions(raw) {
      if (!Array.isArray(raw)) return [];
      return raw.map(function (item, index) {
        if (isObj(item)) {
          return {
            value: str(item.value != null ? item.value
              : (item.label != null ? item.label : index)),
            label: str(item.label != null ? item.label
              : (item.text != null ? item.text : item.value)),
            disabled: item.disabled === true,
            selected: item.selected === true,
            index: index
          };
        }
        return {
          value: str(item),
          label: str(item),
          disabled: false,
          selected: false,
          index: index
        };
      });
    }

    function showSelectOverlay(entry, a, b, c) {
      /* 彈性解析 onSelectRequest 的多種可能簽名：
         (options, currentValue, callback)
         ({options, value, x, y, resolve})                       */
      var options = [];
      var current = null;
      var callback = null;
      var point = null;
      if (Array.isArray(a)) {
        options = normalizeSelectOptions(a);
        if (isFn(b)) callback = b;
        else current = b;
        if (isFn(c)) callback = c;
      } else if (isObj(a)) {
        options = normalizeSelectOptions(a.options || a.items || []);
        current = a.value != null ? a.value
          : (a.currentValue != null ? a.currentValue : a.selectedIndex);
        if (isFn(a.resolve)) callback = a.resolve;
        else if (isFn(a.onSelect)) callback = a.onSelect;
        else if (isFn(a.callback)) callback = a.callback;
        if (a.x != null && a.y != null) point = { x: a.x, y: a.y };
        if (isFn(b)) callback = b;
      }

      var promise = enqueueDialog(function (done) {
        var dialog = createDialog({
          title: '選擇一個選項',
          icon: '🔽',
          width: 360,
          dismissValue: null,
          onClose: function (value) {
            done(value === undefined ? null : value);
          }
        });
        var list = el('div', 'kb-select-list', null, dialog.body);
        list.setAttribute('role', 'listbox');
        if (!options.length) {
          el('div', 'kb-panel-empty', '沒有可選的選項。', list);
        }
        options.forEach(function (option) {
          var row = el('button', 'kb-select-option', null, list);
          row.type = 'button';
          row.setAttribute('role', 'option');
          var isCurrent = option.selected ||
            (current != null && str(current) === option.value) ||
            (typeof current === 'number' && current === option.index);
          row.classList.toggle('kb-is-active', isCurrent);
          row.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
          el('span', 'kb-select-check', isCurrent ? '✓' : '', row);
          el('span', 'kb-select-label', option.label, row);
          if (option.disabled) {
            row.disabled = true;
            row.classList.add('kb-is-disabled');
          }
          listen(row, 'click', function () {
            dialog.close(option.value);
          });
        });
        textButton('', '取消', dialog.footer, function () {
          dialog.close(null);
        });
        void point;
        void entry;
      });
      if (isFn(callback)) {
        promise.then(function (value) { callback(value); });
      }
      return promise;
    }

    function confirmAction(title, message, confirmLabel) {
      return enqueueDialog(function (done) {
        var dialog = createDialog({
          title: title,
          icon: '⚠️',
          width: 440,
          dismissValue: false,
          onClose: function (value) { done(value === true); }
        });
        el('p', 'kb-dialog-message', message, dialog.body);
        textButton('', '取消', dialog.footer, function () {
          dialog.close(false);
        });
        var okBtn = textButton('kb-btn-danger',
          confirmLabel || '確定', dialog.footer, function () {
            dialog.close(true);
          });
        setTimeout(function () { okBtn.focus(); }, 0);
      });
    }

    function showShortcutsDialog() {
      var dialog = createDialog({
        title: '鍵盤快捷鍵',
        icon: '⌨️',
        width: 560,
        className: 'kb-dialog-wide'
      });
      var search = el('input', 'kb-form-input kb-shortcuts-search', null,
        dialog.body);
      search.placeholder = '搜尋快捷鍵…';
      var list = el('div', 'kb-shortcuts-list', null, dialog.body);
      function render() {
        clearNode(list);
        var q = trim(search.value).toLowerCase();
        SHORTCUTS.forEach(function (pair) {
          if (q && (pair[0] + ' ' + pair[1]).toLowerCase().indexOf(q) < 0) {
            return;
          }
          var row = el('div', 'kb-shortcut-row', null, list);
          el('kbd', 'kb-kbd', pair[0], row);
          el('span', 'kb-shortcut-label', pair[1], row);
        });
        if (!list.children.length) {
          el('div', 'kb-panel-empty', '找不到符合的快捷鍵。', list);
        }
      }
      listen(search, 'input', render);
      listen(search, 'keydown', function (e) { e.stopPropagation(); });
      render();
      textButton('kb-btn-primary', '關閉', dialog.footer, function () {
        dialog.close();
      });
      setTimeout(function () { search.focus(); }, 0);
    }

    function copyText(text, successMessage) {
      var value = str(text);
      function done() { setStatus(successMessage || '已複製'); }
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard &&
            isFn(navigator.clipboard.writeText)) {
          navigator.clipboard.writeText(value).then(done, function () {
            fallbackCopy();
          });
          return;
        }
      } catch (e) { /* fall through */ }
      fallbackCopy();
      function fallbackCopy() {
        try {
          var ta = el('textarea', 'kb-clipboard-helper', null, root);
          ta.value = value;
          ta.select();
          document.execCommand('copy');
          ta.remove();
          done();
        } catch (e) {
          notify('複製失敗', '無法存取剪貼簿。', '⚠️');
        }
      }
    }

    /* ---------- 側邊面板 ---------- */

    var PANEL_DEFS = [
      ['history', '🕘', '歷史紀錄'],
      ['bookmarks', '⭐', '書籤'],
      ['downloads', '⬇️', '下載'],
      ['settings', '⚙️', '設定'],
      ['about', 'ℹ️', '關於']
    ];

    function openPanel(name) {
      state.panel = name;
      panelEl.hidden = false;
      root.classList.add('kb-panel-open');
      renderPanel();
      resizeViewport();
    }

    function closePanel() {
      state.panel = null;
      panelEl.hidden = true;
      root.classList.remove('kb-panel-open');
      resizeViewport();
      canvas.focus();
    }

    function togglePanel(name) {
      if (state.panel === name) closePanel();
      else openPanel(name);
    }

    function renderPanel() {
      if (!state.panel || destroyed) return;
      clearNode(panelEl);

      var head = el('div', 'kb-panel-head', null, panelEl);
      var tabsRow = el('div', 'kb-panel-tabs', null, head);
      PANEL_DEFS.forEach(function (def) {
        var btn = el('button', 'kb-panel-tab', null, tabsRow);
        btn.type = 'button';
        btn.title = def[2];
        btn.setAttribute('aria-label', def[2]);
        el('span', 'kb-panel-tab-icon', def[1], btn);
        el('span', 'kb-panel-tab-label', def[2], btn);
        btn.classList.toggle('kb-is-active', state.panel === def[0]);
        listen(btn, 'click', function () { openPanel(def[0]); });
      });
      iconButton('kb-panel-close', '✕', '關閉面板', head, closePanel);

      var bodyEl = el('div', 'kb-panel-body', null, panelEl);
      if (state.panel === 'history') renderHistoryPanel(bodyEl);
      else if (state.panel === 'bookmarks') renderBookmarksPanel(bodyEl);
      else if (state.panel === 'downloads') renderDownloadsPanel(bodyEl);
      else if (state.panel === 'settings') renderSettingsPanel(bodyEl);
      else if (state.panel === 'about') renderAboutPanel(bodyEl);
    }

    function panelSearch(bodyEl, placeholder, onInput) {
      var wrap = el('div', 'kb-panel-search', null, bodyEl);
      el('span', 'kb-panel-search-icon', '🔍', wrap);
      var input = el('input', 'kb-panel-search-input', null, wrap);
      input.placeholder = placeholder;
      input.setAttribute('aria-label', placeholder);
      listen(input, 'input', function () { onInput(input.value); });
      listen(input, 'keydown', function (e) {
        e.stopPropagation();
        if (e.key === 'Escape') closePanel();
      });
      return input;
    }

    function panelEmpty(parent, icon, title, detail) {
      var box = el('div', 'kb-panel-empty-box', null, parent);
      el('div', 'kb-panel-empty-icon', icon, box);
      el('div', 'kb-panel-empty-title', title, box);
      if (detail) el('div', 'kb-panel-empty-detail', detail, box);
      return box;
    }

    /* ---- 歷史面板 ---- */

    function renderHistoryPanel(bodyEl) {
      var toolbarRow = el('div', 'kb-panel-toolbar', null, bodyEl);
      el('span', 'kb-panel-title', '歷史紀錄', toolbarRow);
      var clearBtn = textButton('kb-btn-small kb-btn-danger',
        '清除全部', toolbarRow, function () {
          confirmAction('清除瀏覽歷史',
            '確定要清除全部歷史紀錄嗎？這個動作無法復原。', '清除')
            .then(function (ok) {
              if (!ok) return;
              clearHistory();
              renderPanel();
              setStatus('歷史紀錄已清除');
            });
        });
      void clearBtn;

      var listEl = el('div', 'kb-panel-list', null, bodyEl);
      var query = '';

      function renderList() {
        clearNode(listEl);
        var history = getHistory();
        var q = trim(query).toLowerCase();
        var filtered = history.filter(function (item) {
          if (!q) return true;
          return item.title.toLowerCase().indexOf(q) >= 0 ||
            item.url.toLowerCase().indexOf(q) >= 0;
        });
        if (!history.length) {
          panelEmpty(listEl, '🕘', '尚無歷史紀錄',
            '造訪過的頁面會出現在這裡。');
          return;
        }
        if (!filtered.length) {
          panelEmpty(listEl, '🔍', '找不到符合的紀錄',
            '試試其他關鍵字。');
          return;
        }
        var groups = [];
        var groupMap = {};
        filtered.forEach(function (item) {
          var key = dayKey(item.time);
          if (!groupMap[key]) {
            groupMap[key] = { label: dayLabel(item.time), items: [] };
            groups.push(groupMap[key]);
          }
          groupMap[key].items.push(item);
        });
        groups.forEach(function (group) {
          el('div', 'kb-panel-group-label', group.label, listEl);
          group.items.forEach(function (item) {
            listEl.appendChild(historyRow(item));
          });
        });
        el('div', 'kb-panel-footnote',
          '共 ' + filtered.length + ' 筆紀錄', listEl);
      }

      function historyRow(item) {
        var row = el('div', 'kb-panel-row');
        var iconSlot = el('span', 'kb-panel-row-icon', null, row);
        iconSlot.appendChild(faviconNode(item.icon || '🌐'));
        var main = el('button', 'kb-panel-row-main', null, row);
        main.type = 'button';
        main.title = item.title + '\n' + item.url;
        el('span', 'kb-panel-row-title', item.title, main);
        el('span', 'kb-panel-row-detail',
          prettyUrl(item.url) + ' · ' + fmtTime(item.time) +
          (item.visitCount > 1 ? ' · 造訪 ' + item.visitCount + ' 次' : ''),
          main);
        listen(main, 'click', function () {
          navigateActive(item.url);
        });
        iconButton('kb-panel-row-action', '🗂️', '在新分頁開啟', row,
          function () {
            newTab(item.url, { background: true, afterActive: true });
          });
        iconButton('kb-panel-row-action', '✕', '移除這筆紀錄', row,
          function () {
            removeHistoryItem(item);
            renderList();
          });
        listen(row, 'contextmenu', function (e) {
          e.preventDefault();
          showContextMenu(e.clientX, e.clientY, [
            { label: '開啟', icon: '➡️', action: function () {
              navigateActive(item.url);
            } },
            { label: '在新分頁開啟', icon: '🗂️', action: function () {
              newTab(item.url);
            } },
            { label: '加入書籤', icon: '⭐', action: function () {
              addBookmark({
                url: item.url,
                title: item.title,
                icon: item.icon
              });
              renderBookmarksBar();
              syncChrome();
              setStatus('已加入書籤');
            } },
            { separator: true },
            { label: '複製網址', icon: '📋', action: function () {
              copyText(item.url, '已複製網址');
            } },
            { label: '移除這筆紀錄', icon: '🗑️', danger: true,
              action: function () {
                removeHistoryItem(item);
                renderList();
              } }
          ]);
        });
        return row;
      }

      panelSearch(bodyEl, '搜尋歷史紀錄', function (value) {
        query = value;
        renderList();
      });
      bodyEl.appendChild(listEl);
      renderList();
    }

    function removeHistoryItem(item) {
      var st = store();
      var handled = false;
      ['removeHistory', 'deleteHistory', 'removeHistoryItem'].forEach(
        function (name) {
          if (handled || !isFn(st[name])) return;
          var result = safeCall(st[name], st, [item.id || item.url]);
          if (result !== undefined) handled = true;
        });
      if (!handled && !runtimeStore()) {
        var data = fallbackData();
        data.history = data.history.filter(function (entry) {
          var normalized = normalizeHistoryEntry(entry);
          return normalized && normalized.id !== item.id &&
            !(sameUrl(normalized.url, item.url) &&
              normalized.time === item.time);
        });
        persistFallback();
        handled = true;
      }
      if (!handled) {
        setStatus('引擎不支援移除單筆歷史紀錄');
      }
      return handled;
    }

    /* ---- 書籤管理面板 ---- */

    function renderBookmarksPanel(bodyEl) {
      var toolbarRow = el('div', 'kb-panel-toolbar', null, bodyEl);
      el('span', 'kb-panel-title', '書籤管理員', toolbarRow);
      textButton('kb-btn-small', '＋ 新增書籤', toolbarRow, function () {
        var tab = activeTab();
        showBookmarkDialog({
          url: tab ? tab.url : '',
          title: tab ? tab.title : ''
        }, false);
      });

      var listEl = el('div', 'kb-panel-list', null, bodyEl);
      var query = '';

      function renderList() {
        clearNode(listEl);
        var bookmarks = getBookmarks();
        var q = trim(query).toLowerCase();
        var filtered = bookmarks.filter(function (bm) {
          if (!q) return true;
          return bm.title.toLowerCase().indexOf(q) >= 0 ||
            bm.url.toLowerCase().indexOf(q) >= 0 ||
            (bm.folder || '').toLowerCase().indexOf(q) >= 0;
        });
        if (!bookmarks.length) {
          panelEmpty(listEl, '⭐', '尚無書籤',
            '按 Ctrl+D 把目前頁面加入書籤。');
          return;
        }
        if (!filtered.length) {
          panelEmpty(listEl, '🔍', '找不到符合的書籤', '試試其他關鍵字。');
          return;
        }
        var folders = {};
        var loose = [];
        filtered.forEach(function (bm) {
          if (bm.folder) {
            if (!folders[bm.folder]) folders[bm.folder] = [];
            folders[bm.folder].push(bm);
          } else {
            loose.push(bm);
          }
        });
        loose.forEach(function (bm) {
          listEl.appendChild(bookmarkRow(bm, renderList));
        });
        Object.keys(folders).sort(function (a, b) {
          return a.localeCompare(b, 'zh-Hant');
        }).forEach(function (folder) {
          var headRow = el('div', 'kb-panel-group-label', null, listEl);
          el('span', null, '📁 ' + folder, headRow);
          el('span', 'kb-panel-group-count',
            folders[folder].length + ' 個', headRow);
          folders[folder].forEach(function (bm) {
            var row = bookmarkRow(bm, renderList);
            row.classList.add('kb-panel-row-indented');
            listEl.appendChild(row);
          });
        });
        el('div', 'kb-panel-footnote',
          '共 ' + bookmarks.length + ' 個書籤', listEl);
      }

      panelSearch(bodyEl, '搜尋書籤', function (value) {
        query = value;
        renderList();
      });
      bodyEl.appendChild(listEl);
      renderList();
    }

    function bookmarkRow(bm, refresh) {
      var row = el('div', 'kb-panel-row');
      var iconSlot = el('span', 'kb-panel-row-icon', null, row);
      iconSlot.appendChild(faviconNode(bm.icon || '⭐'));
      var main = el('button', 'kb-panel-row-main', null, row);
      main.type = 'button';
      main.title = bm.title + '\n' + bm.url;
      el('span', 'kb-panel-row-title', bm.title, main);
      el('span', 'kb-panel-row-detail', prettyUrl(bm.url), main);
      listen(main, 'click', function () { navigateActive(bm.url); });
      iconButton('kb-panel-row-action', '✏️', '編輯書籤', row, function () {
        showBookmarkDialog(bm, true);
      });
      iconButton('kb-panel-row-action', '✕', '移除書籤', row, function () {
        removeBookmark(bm.id || bm.url);
        renderBookmarksBar();
        syncChrome();
        refresh();
        setStatus('已移除書籤');
      });
      listen(row, 'contextmenu', function (e) {
        e.preventDefault();
        showContextMenu(e.clientX, e.clientY, [
          { label: '開啟', icon: '➡️', action: function () {
            navigateActive(bm.url);
          } },
          { label: '在新分頁開啟', icon: '🗂️', action: function () {
            newTab(bm.url);
          } },
          { label: '編輯書籤…', icon: '✏️', action: function () {
            showBookmarkDialog(bm, true);
          } },
          { separator: true },
          { label: '複製網址', icon: '📋', action: function () {
            copyText(bm.url, '已複製網址');
          } },
          { label: '移除書籤', icon: '🗑️', danger: true, action: function () {
            removeBookmark(bm.id || bm.url);
            renderBookmarksBar();
            syncChrome();
            refresh();
          } }
        ]);
      });
      return row;
    }

    /* ---- 下載面板 ---- */

    function renderDownloadsPanel(bodyEl) {
      var toolbarRow = el('div', 'kb-panel-toolbar', null, bodyEl);
      el('span', 'kb-panel-title', '下載', toolbarRow);
      textButton('kb-btn-small', '清除已完成', toolbarRow, function () {
        clearCompletedDownloads();
        renderPanel();
        updateDownloadsBadge();
      });
      textButton('kb-btn-small', '開啟下載資料夾', toolbarRow,
        function () {
          openApp('files', { path: settings.downloadFolder });
        });

      var listEl = el('div', 'kb-panel-list', null, bodyEl);
      var downloads = getDownloads();
      if (!downloads.length) {
        panelEmpty(listEl, '⬇️', '尚無下載',
          '下載的檔案會出現在這裡，預設存到 ' +
          settings.downloadFolder + '。');
        return;
      }
      downloads.forEach(function (item) {
        listEl.appendChild(downloadRow(item));
      });
    }

    function downloadRow(item) {
      var row = el('div', 'kb-download-row kb-download-' + item.state);
      var icon = item.state === 'complete' ? '✅'
        : item.state === 'error' ? '⚠️' : '⬇️';
      el('span', 'kb-download-icon', icon, row);
      var main = el('div', 'kb-download-main', null, row);
      el('div', 'kb-download-name', item.name, main);
      var detail = '';
      if (item.state === 'progressing') {
        detail = item.total > 0
          ? fmtBytes(item.received) + ' / ' + fmtBytes(item.total)
          : fmtBytes(item.received) + ' 已下載';
      } else if (item.state === 'complete') {
        detail = fmtBytes(item.total || item.received) + ' · ' +
          fmtRelative(item.startedAt);
      } else if (item.state === 'error') {
        detail = item.error || '下載失敗';
      } else {
        detail = fmtRelative(item.startedAt);
      }
      el('div', 'kb-download-detail', detail, main);
      if (item.url) {
        el('div', 'kb-download-url', truncate(item.url, 72), main);
      }
      if (item.state === 'progressing') {
        var track = el('div', 'kb-download-track', null, main);
        var bar = el('div', 'kb-download-bar', null, track);
        var pct = item.total > 0
          ? clamp(item.received / item.total * 100, 0, 100)
          : 30;
        bar.style.width = pct + '%';
        if (!item.total) bar.classList.add('kb-download-bar-indeterminate');
      }
      var actions = el('div', 'kb-download-actions', null, row);
      if (item.path) {
        textButton('kb-btn-small', '開啟', actions, function () {
          openFile(item.path);
        });
        textButton('kb-btn-small', '顯示位置', actions, function () {
          var dir = item.path.slice(0, item.path.lastIndexOf('/')) || '/';
          openApp('files', { path: dir });
        });
      }
      if (item.state === 'progressing' && item.raw &&
          isFn(item.raw.cancel)) {
        textButton('kb-btn-small kb-btn-danger', '取消', actions,
          function () {
            safeCall(item.raw.cancel, item.raw, []);
            renderPanel();
          });
      }
      if (item.url && item.state !== 'progressing') {
        textButton('kb-btn-small', '重新下載', actions, function () {
          navigateActive(item.url);
        });
      }
      return row;
    }

    /* ---- 設定面板 ---- */

    function updateSettings(patch) {
      settings = Object.assign({}, settings, patch);
      state.settings = settings;
      saveSettings(settings);
      renderBookmarksBar();
      syncChrome();
      resizeViewport();
      return settings;
    }

    function settingRow(parent, label, detail, control) {
      var row = el('div', 'kb-setting-row', null, parent);
      var main = el('div', 'kb-setting-main', null, row);
      el('div', 'kb-setting-label', label, main);
      if (detail) el('div', 'kb-setting-detail', detail, main);
      if (control) row.appendChild(control);
      return row;
    }

    function toggleControl(checked, onChange) {
      var btn = el('button', 'kb-toggle');
      btn.type = 'button';
      btn.setAttribute('role', 'switch');
      btn.setAttribute('aria-checked', checked ? 'true' : 'false');
      btn.classList.toggle('kb-toggle-on', !!checked);
      el('span', 'kb-toggle-knob', null, btn);
      listen(btn, 'click', function () {
        var next = btn.getAttribute('aria-checked') !== 'true';
        btn.setAttribute('aria-checked', next ? 'true' : 'false');
        btn.classList.toggle('kb-toggle-on', next);
        onChange(next);
      });
      return btn;
    }

    function selectControl(value, options, onChange) {
      var select = el('select', 'kb-setting-select');
      options.forEach(function (pair) {
        var opt = el('option', null, pair[1], select);
        opt.value = String(pair[0]);
        if (String(pair[0]) === String(value)) opt.selected = true;
      });
      listen(select, 'change', function () { onChange(select.value); });
      listen(select, 'keydown', function (e) { e.stopPropagation(); });
      return select;
    }

    function renderSettingsPanel(bodyEl) {
      el('div', 'kb-panel-title kb-panel-title-block', '設定', bodyEl);

      el('div', 'kb-panel-group-label', '一般', bodyEl);
      var homepageInput = el('input', 'kb-setting-input');
      homepageInput.value = settings.homepage;
      homepageInput.spellcheck = false;
      homepageInput.setAttribute('aria-label', '首頁網址');
      listen(homepageInput, 'change', function () {
        updateSettings({
          homepage: normalizeUrl(homepageInput.value, settings)
        });
        homepageInput.value = settings.homepage;
        setStatus('首頁已更新');
      });
      listen(homepageInput, 'keydown', function (e) {
        e.stopPropagation();
        if (e.key === 'Enter') homepageInput.blur();
      });
      settingRow(bodyEl, '首頁',
        '點按首頁按鈕或 Alt+Home 時開啟的頁面。', homepageInput);

      var engineSelect = selectControl('kavalan', [
        ['kavalan', 'WhiskyBoss 搜尋']
      ], function () { /* 固定引擎 */ });
      engineSelect.disabled = true;
      settingRow(bodyEl, '搜尋引擎',
        '網址列輸入關鍵字時使用的搜尋引擎（固定）。', engineSelect);

      var zoomSelect = selectControl(settings.defaultZoom,
        ZOOM_LEVELS.filter(function (z) { return z >= 0.5 && z <= 2; })
          .map(function (z) {
            return [z, Math.round(z * 100) + '%'];
          }),
        function (value) {
          updateSettings({ defaultZoom: Number(value) });
          setStatus('預設縮放已更新（新分頁生效）');
        });
      settingRow(bodyEl, '預設縮放', '新分頁開啟時的頁面縮放比例。',
        zoomSelect);

      var folderInput = el('input', 'kb-setting-input');
      folderInput.value = settings.downloadFolder;
      folderInput.spellcheck = false;
      listen(folderInput, 'change', function () {
        var value = trim(folderInput.value);
        if (value.charAt(0) !== '/') value = '/' + value;
        updateSettings({ downloadFolder: value });
        folderInput.value = settings.downloadFolder;
        setStatus('下載資料夾已更新');
      });
      listen(folderInput, 'keydown', function (e) {
        e.stopPropagation();
        if (e.key === 'Enter') folderInput.blur();
      });
      settingRow(bodyEl, '下載資料夾',
        '儲存頁面與下載檔案的位置。', folderInput);

      el('div', 'kb-panel-group-label', '外觀', bodyEl);
      settingRow(bodyEl, '顯示書籤列', '在工具列下方顯示書籤。',
        toggleControl(settings.showBookmarksBar, function (value) {
          updateSettings({ showBookmarksBar: value });
        }));
      settingRow(bodyEl, '顯示首頁按鈕', '在工具列顯示首頁按鈕。',
        toggleControl(settings.showHomeButton, function (value) {
          updateSettings({ showHomeButton: value });
        }));
      settingRow(bodyEl, '顯示狀態列',
        '在視窗底部顯示連結網址與縮放比例。',
        toggleControl(settings.showStatusBar, function (value) {
          updateSettings({ showStatusBar: value });
          resizeViewport();
        }));
      settingRow(bodyEl, '分頁寬度', '分頁標籤的寬度偏好。',
        selectControl(settings.tabWidth, [
          ['compact', '緊湊'],
          ['normal', '一般'],
          ['wide', '寬鬆']
        ], function (value) {
          updateSettings({ tabWidth: value });
        }));
      settingRow(bodyEl, '開發者工具位置', 'F12 面板停靠的位置。',
        selectControl(settings.devtoolsPosition, [
          ['bottom', '下方'],
          ['right', '右側'],
          ['left', '左側']
        ], function (value) {
          updateSettings({ devtoolsPosition: value });
          applyDevtoolsLayout();
        }));

      el('div', 'kb-panel-group-label', '行為', bodyEl);
      settingRow(bodyEl, '還原工作階段',
        '重新開啟瀏覽器時還原上次的分頁。',
        toggleControl(settings.restoreSession, function (value) {
          updateSettings({ restoreSession: value });
          if (!value) clearSession();
          else saveSessionNow();
        }));
      settingRow(bodyEl, '關閉多個分頁時確認',
        '關閉視窗且有多個分頁時先詢問。',
        toggleControl(settings.confirmCloseMultiple, function (value) {
          updateSettings({ confirmCloseMultiple: value });
        }));
      settingRow(bodyEl, '平滑捲動', '鍵盤與捲軸捲動時使用動畫。',
        toggleControl(settings.smoothScrolling, function (value) {
          updateSettings({ smoothScrolling: value });
        }));
      settingRow(bodyEl, '連結在新分頁開啟',
        '頁面要求新分頁時一律開啟新分頁。',
        toggleControl(settings.openLinksInNewTab, function (value) {
          updateSettings({ openLinksInNewTab: value });
        }));

      el('div', 'kb-panel-group-label', '瀏覽資料', bodyEl);
      var dataRow = el('div', 'kb-setting-actions', null, bodyEl);
      textButton('kb-btn-small', '清除歷史紀錄', dataRow, function () {
        confirmAction('清除歷史紀錄',
          '確定要清除全部歷史紀錄嗎？', '清除').then(function (ok) {
          if (!ok) return;
          clearHistory();
          setStatus('歷史紀錄已清除');
        });
      });
      textButton('kb-btn-small', '清除最近搜尋', dataRow, function () {
        clearRecentSearches();
        setStatus('最近搜尋已清除');
      });
      textButton('kb-btn-small', '清除下載紀錄', dataRow, function () {
        clearCompletedDownloads();
        updateDownloadsBadge();
        setStatus('下載紀錄已清除');
      });
      textButton('kb-btn-small kb-btn-danger', '清除全部瀏覽資料',
        dataRow, function () {
          confirmAction('清除全部瀏覽資料',
            '將清除歷史紀錄、最近搜尋、下載紀錄與工作階段。' +
            '書籤與設定會保留。確定嗎？', '全部清除')
            .then(function (ok) {
              if (!ok) return;
              clearHistory();
              clearRecentSearches();
              clearCompletedDownloads();
              clearSession();
              updateDownloadsBadge();
              setStatus('瀏覽資料已清除');
            });
        });

      el('div', 'kb-panel-footnote',
        '設定會透過瀏覽器引擎的 store 持久保存。', bodyEl);
    }

    /* ---- 關於面板 ---- */

    function renderAboutPanel(bodyEl) {
      var hero = el('div', 'kb-about-hero', null, bodyEl);
      el('div', 'kb-about-logo', APP_ICON, hero);
      el('div', 'kb-about-name', APP_NAME, hero);
      el('div', 'kb-about-version',
        'WhiskyBoss Everything · 迷你瀏覽器引擎', hero);
      el('p', 'kb-about-detail',
        '以自製 HTML/CSS 解析、版面配置與 canvas 渲染引擎顯示頁面，' +
        '不使用 iframe。內建頁面以 kavalan:// 網址提供。', hero);

      el('div', 'kb-panel-group-label', '引擎子系統', bodyEl);
      var status = engineStatus();
      var rows = [
        ['HTML 解析器', status.html],
        ['CSS 解析與級聯', status.css],
        ['DOM', status.dom],
        ['版面配置（layout）', status.layout],
        ['渲染器（render）', status.render],
        ['分頁 runtime', status.runtime],
        ['內建頁面（pages）', status.pages],
        ['開發者工具', status.devtools],
        ['書籤／歷史 store', status.store]
      ];
      rows.forEach(function (pair) {
        var row = el('div', 'kb-about-row', null, bodyEl);
        el('span', 'kb-about-row-label', pair[0], row);
        var badge = el('span', 'kb-about-badge', engineStatusLabel(pair[1]),
          row);
        badge.classList.toggle('kb-about-badge-ok', pair[1]);
        badge.classList.toggle('kb-about-badge-missing', !pair[1]);
      });

      el('div', 'kb-panel-group-label', '統計', bodyEl);
      var stats = el('div', 'kb-about-stats', null, bodyEl);
      function stat(value, label) {
        var box = el('div', 'kb-about-stat', null, stats);
        el('div', 'kb-about-stat-value', String(value), box);
        el('div', 'kb-about-stat-label', label, box);
      }
      stat(state.tabs.length, '開啟中分頁');
      stat(getBookmarks().length, '書籤');
      stat(getHistory().length, '歷史紀錄');
      stat(listPages().length, '內建頁面');
      stat(getDownloads().length, '下載');
      stat(openInstances.length, '瀏覽器視窗');

      el('div', 'kb-panel-group-label', '內建頁面', bodyEl);
      listPages().forEach(function (page) {
        var row = el('button', 'kb-panel-row kb-panel-row-button', null,
          bodyEl);
        row.type = 'button';
        var iconSlot = el('span', 'kb-panel-row-icon', null, row);
        iconSlot.appendChild(faviconNode(page.icon));
        var main = el('span', 'kb-panel-row-main', null, row);
        el('span', 'kb-panel-row-title', page.title, main);
        el('span', 'kb-panel-row-detail',
          page.url + (page.description ? ' · ' + page.description : ''),
          main);
        listen(row, 'click', function () { navigateActive(page.url); });
      });

      var actions = el('div', 'kb-setting-actions', null, bodyEl);
      textButton('kb-btn-small', '鍵盤快捷鍵', actions,
        showShortcutsDialog);
      textButton('kb-btn-small', '開啟開發者工具', actions, function () {
        toggleDevtools(true);
      });
    }

    /* ---------- 頁面動作 ---------- */

    function pageSource(tab) {
      if (!tab) return '';
      if (isFn(tab.viewSource)) {
        var result = safeCall(tab.viewSource, tab, []);
        if (typeof result === 'string' && result) return result;
        if (isObj(result) && typeof result.source === 'string') {
          return result.source;
        }
        if (isObj(result) && typeof result.html === 'string') {
          return result.html;
        }
      }
      if (tab.doc && B.html && isFn(B.html.serialize)) {
        var serialized = safeCall(B.html.serialize, B.html, [tab.doc]);
        if (typeof serialized === 'string' && serialized) {
          return '<!DOCTYPE html>\n' + serialized;
        }
      }
      if (tab.doc && tab.doc.documentElement &&
          typeof tab.doc.documentElement.outerHTML === 'string') {
        return '<!DOCTYPE html>\n' + tab.doc.documentElement.outerHTML;
      }
      return '<!DOCTYPE html>\n<html lang="zh-Hant">\n<head>\n' +
        '  <meta charset="utf-8">\n  <title>' + esc(tab.title || '') +
        '</title>\n</head>\n<body>\n  <!-- 無法取得原始碼 -->\n' +
        '</body>\n</html>\n';
    }

    function openViewSource(targetUrl) {
      var entry = activeEntry();
      var tab = entry ? entry.tab : null;
      if (targetUrl && tab && !sameUrl(tab.url, targetUrl)) {
        newTab(targetUrl);
        setTimeout(function () { openViewSource(); }, 60);
        return;
      }
      if (!tab) return;
      var source = pageSource(tab);
      var sourceEntry = {
        id: uid('tab'),
        tab: null,
        pinned: false,
        el: null,
        lastUrl: '',
        lastTitle: '',
        loadingSince: 0,
        createdAt: now()
      };
      var size = layoutSize();
      sourceEntry.tab = createInternalTab({
        kind: 'source',
        url: 'view-source:' + (tab.url || ''),
        title: 'view-source:' + hostOf(tab.url),
        favicon: '🧾',
        sourceText: source,
        width: size.width,
        height: size.height,
        onUpdate: function (t) { onTabUpdate(sourceEntry, t); },
        onOpenTab: function (url, opts) {
          handleOpenTabRequest(sourceEntry, url, opts);
        }
      });
      var index = state.tabs.indexOf(entry);
      state.tabs.splice(index + 1, 0, sourceEntry);
      buildTabElement(sourceEntry);
      activateTab(sourceEntry.id);
      setStatus('原始碼 · ' + source.split('\n').length + ' 行');
    }

    function openSourceInEditor() {
      var tab = activeTab();
      if (!tab) return;
      var source = pageSource(tab);
      var name = sanitizeFileName(hostOf(tab.url) || 'page', 'page') +
        '-source.html';
      try {
        ensureDir('/tmp');
        var path = '/tmp/' + name;
        fsWrite(path, source);
        var opened = openApp('editor', { path: path });
        if (!opened) throw new Error('編輯器尚未註冊');
        setStatus('已在編輯器開啟原始碼');
      } catch (err) {
        notify('無法開啟編輯器',
          (err && err.message ? err.message : String(err)) +
          '，改以原始碼分頁顯示。', '⚠️');
        openViewSource();
      }
    }

    function extractReadableText(tab) {
      if (!tab) return '';
      if (tab.bodyText) return tab.bodyText;
      var doc = tab.doc;
      if (!doc) return '';
      var rootNode = doc.body || doc.documentElement || doc;
      var blocks = [];
      var blockTags = {
        p: 1, h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1,
        li: 1, blockquote: 1, pre: 1, td: 1, div: 1, section: 1,
        article: 1
      };
      var skipTags = { script: 1, style: 1, noscript: 1, nav: 1,
        header: 1, footer: 1, form: 1, button: 1 };
      function textOf(node) {
        if (!node) return '';
        if (node.nodeType === 3) return node.textContent || node.data || '';
        var tag = str(node.tagName || '').toLowerCase();
        if (skipTags[tag]) return '';
        var out = '';
        nodeChildren(node).forEach(function (kid) {
          out += textOf(kid);
        });
        return out;
      }
      function walk(node) {
        if (!node || node.nodeType === 3) return;
        var tag = str(node.tagName || '').toLowerCase();
        if (skipTags[tag]) return;
        if (blockTags[tag]) {
          var text = trim(textOf(node).replace(/\s+/g, ' '));
          var hasBlockChild = nodeChildren(node).some(function (kid) {
            return blockTags[str(kid.tagName || '').toLowerCase()];
          });
          if (text && !hasBlockChild) {
            blocks.push(text);
            return;
          }
        }
        nodeChildren(node).forEach(walk);
      }
      walk(rootNode);
      if (!blocks.length) {
        var all = trim(textOf(rootNode).replace(/\s+/g, ' '));
        if (all) blocks.push(all);
      }
      return blocks.join('\n\n');
    }

    function openReaderMode() {
      var entry = activeEntry();
      var tab = entry ? entry.tab : null;
      if (!tab) return;
      if (tab.kind === 'reader') {
        setStatus('已經在閱讀模式');
        return;
      }
      var text = extractReadableText(tab);
      if (!trim(text)) {
        notify('閱讀模式', '這個頁面沒有可擷取的文章內容。', '📖');
        return;
      }
      var readerEntry = {
        id: uid('tab'),
        tab: null,
        pinned: false,
        el: null,
        lastUrl: '',
        lastTitle: '',
        loadingSince: 0,
        createdAt: now()
      };
      var size = layoutSize();
      readerEntry.tab = createInternalTab({
        kind: 'reader',
        url: tab.url || '',
        title: (tab.title || '閱讀模式') + '（閱讀模式）',
        favicon: '📖',
        bodyText: text,
        width: size.width,
        height: size.height,
        onUpdate: function (t) { onTabUpdate(readerEntry, t); },
        onOpenTab: function (url, opts) {
          handleOpenTabRequest(readerEntry, url, opts);
        }
      });
      var index = state.tabs.indexOf(entry);
      state.tabs.splice(index + 1, 0, readerEntry);
      buildTabElement(readerEntry);
      activateTab(readerEntry.id);
    }

    function savePage() {
      var tab = activeTab();
      if (!tab || !tab.url) {
        setStatus('沒有可儲存的頁面');
        return;
      }
      var source = pageSource(tab);
      var base = sanitizeFileName(
        trim(tab.title) || hostOf(tab.url) || 'page', 'page');
      var name = base.toLowerCase().slice(-5) === '.html'
        ? base
        : base + '.html';
      var folder = settings.downloadFolder || '/home/user/Downloads';
      try {
        ensureDir(folder);
        var path = uniqueFsPath(folder, name);
        fsWrite(path, source);
        var finalName = path.slice(path.lastIndexOf('/') + 1);
        recordFallbackDownload({
          id: uid('dl'),
          name: finalName,
          url: tab.url,
          path: path,
          total: source.length,
          received: source.length,
          state: 'complete',
          startedAt: now()
        });
        notify('下載完成', finalName + ' 已儲存到 ' + folder, '⬇️');
        setStatus('已儲存 ' + finalName);
        updateDownloadsBadge();
        if (state.panel === 'downloads') renderPanel();
      } catch (err) {
        notify('儲存失敗',
          '無法寫入 ' + folder + '：' +
          (err && err.message ? err.message : String(err)), '⚠️');
      }
    }

    function printPage() {
      var tab = activeTab();
      var dialog = createDialog({
        title: '列印',
        icon: '🖨️',
        width: 460
      });
      el('p', 'kb-dialog-message',
        '列印功能為示意：迷你引擎尚未實作分頁排版與印表機輸出。',
        dialog.body);
      var table = el('div', 'kb-site-info-table', null, dialog.body);
      el('span', 'kb-site-info-key', '頁面', table);
      el('span', 'kb-site-info-value',
        tab ? (tab.title || tab.url) : '—', table);
      el('span', 'kb-site-info-key', '網址', table);
      el('span', 'kb-site-info-value', tab ? tab.url : '—', table);
      el('span', 'kb-site-info-key', '縮放', table);
      el('span', 'kb-site-info-value',
        Math.round(((tab && tab.zoom) || 1) * 100) + '%', table);
      textButton('', '另存頁面…', dialog.footer, function () {
        dialog.close();
        savePage();
      });
      textButton('kb-btn-primary', '確定', dialog.footer, function () {
        dialog.close();
      });
    }

    function selectAllInPage() {
      var tab = activeTab();
      if (!tab) return;
      var handled = false;
      if (isFn(tab.evaluate)) {
        var result = safeCall(tab.evaluate, tab, [
          'document.execCommand && document.execCommand("selectAll")'
        ]);
        handled = result !== undefined;
      }
      if (!handled && isFn(tab.handleKey)) {
        handled = safeCall(tab.handleKey, tab, [{
          key: 'a', code: 'KeyA', ctrlKey: true, metaKey: false,
          altKey: false, shiftKey: false
        }]) === true;
      }
      setStatus(handled ? '已全選' : '此頁面不支援全選（示意）');
      requestRender();
    }

    function openNewWindow(url) {
      var win2 = openApp(APP_ID, url ? { url: url } : {});
      if (!win2) {
        notify('無法開啟新視窗', '視窗管理員尚未就緒。', '⚠️');
      }
      return win2;
    }

    function toggleFullscreen() {
      try {
        if (document.fullscreenElement) {
          document.exitFullscreen();
        } else if (root.requestFullscreen) {
          root.requestFullscreen();
        } else {
          setStatus('此環境不支援全螢幕');
        }
      } catch (e) {
        setStatus('全螢幕切換失敗');
      }
    }

    /* ---------- 開發者工具 ---------- */

    function applyDevtoolsLayout() {
      var position = settings.devtoolsPosition || 'bottom';
      root.classList.toggle('kb-devtools-right', position === 'right');
      root.classList.toggle('kb-devtools-left', position === 'left');
      root.classList.toggle('kb-devtools-bottom', position === 'bottom');
      if (position === 'bottom') {
        devtoolsWrap.style.height = state.devtoolsSize + 'px';
        devtoolsWrap.style.width = '';
        if (devtoolsWrap.parentNode !== root) {
          root.insertBefore(devtoolsWrap, statusBar);
        }
      } else {
        devtoolsWrap.style.width = state.devtoolsSize + 'px';
        devtoolsWrap.style.height = '';
        if (devtoolsWrap.parentNode !== mainArea) {
          if (position === 'left') {
            mainArea.insertBefore(devtoolsWrap, viewportWrap);
          } else {
            mainArea.appendChild(devtoolsWrap);
          }
        } else if (position === 'left' &&
                   mainArea.firstChild !== devtoolsWrap) {
          mainArea.insertBefore(devtoolsWrap, mainArea.firstChild);
        } else if (position === 'right' &&
                   mainArea.lastChild !== devtoolsWrap) {
          mainArea.appendChild(devtoolsWrap);
        }
      }
      resizeViewport();
    }

    function toggleDevtools(forceOpen, panelName) {
      var shouldOpen = forceOpen === true
        ? true
        : forceOpen === false ? false : !state.devtoolsOpen;
      if (shouldOpen === state.devtoolsOpen) {
        if (shouldOpen && state.devtoolsPanel &&
            isFn(state.devtoolsPanel.refresh)) {
          safeCall(state.devtoolsPanel.refresh, state.devtoolsPanel, []);
        }
        return state.devtoolsOpen;
      }
      state.devtoolsOpen = shouldOpen;
      devtoolsWrap.hidden = !shouldOpen;
      root.classList.toggle('kb-devtools-open', shouldOpen);

      if (shouldOpen && !state.devtoolsPanel) {
        var tab = activeTab();
        var panel = null;
        var api = devtoolsApi();
        if (api) {
          try {
            panel = api.createPanel(tab, {
              panel: panelName || 'elements',
              onHighlight: function () { requestRender(); },
              onClose: function () { toggleDevtools(false); }
            });
          } catch (err) {
            panel = null;
            if (typeof console !== 'undefined' && console.warn) {
              console.warn('[WhiskyBoss Browser] devtools', err);
            }
          }
        }
        if (!panel || !panel.element) {
          panel = createFallbackDevtools(tab, {
            panel: panelName || 'elements',
            onHighlight: function () { requestRender(); },
            onClose: function () { toggleDevtools(false); }
          });
        }
        state.devtoolsPanel = panel;
        clearNode(devtoolsHost);
        devtoolsHost.appendChild(panel.element);
      }
      if (shouldOpen && state.devtoolsPanel &&
          isFn(state.devtoolsPanel.setTab)) {
        safeCall(state.devtoolsPanel.setTab, state.devtoolsPanel,
          [activeTab()]);
      }
      applyDevtoolsLayout();
      requestRender();
      return state.devtoolsOpen;
    }

    listen(devtoolsResizer, 'mousedown', function (e) {
      e.preventDefault();
      var position = settings.devtoolsPosition || 'bottom';
      var startPos = position === 'bottom' ? e.clientY : e.clientX;
      var startSize = state.devtoolsSize;
      devtoolsResizer.classList.add('kb-devtools-resizer-active');
      function move(ev) {
        var current = position === 'bottom' ? ev.clientY : ev.clientX;
        var delta = current - startPos;
        if (position === 'bottom' || position === 'right') delta = -delta;
        state.devtoolsSize = clamp(startSize + delta, 140, 900);
        applyDevtoolsLayout();
      }
      function up() {
        devtoolsResizer.classList.remove('kb-devtools-resizer-active');
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
      }
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
      cleanups.push(up);
    });

    /* ---------- 下載監看 ---------- */

    function snapshotDownloads() {
      var snapshot = {};
      getDownloads().forEach(function (item) {
        snapshot[item.id + '|' + item.name] = item.state;
      });
      return snapshot;
    }

    function checkDownloads() {
      if (destroyed) return;
      var downloads = getDownloads();
      var changed = false;
      downloads.forEach(function (item) {
        var key = item.id + '|' + item.name;
        var before = state.downloadSnapshot[key];
        if (before === 'progressing' && item.state === 'complete') {
          notify('下載完成', item.name, '⬇️');
          changed = true;
        } else if (before === 'progressing' && item.state === 'error') {
          notify('下載失敗', item.name +
            (item.error ? '：' + item.error : ''), '⚠️');
          changed = true;
        } else if (before === undefined && item.state === 'progressing') {
          changed = true;
        }
      });
      state.downloadSnapshot = snapshotDownloads();
      updateDownloadsBadge();
      if (changed && state.panel === 'downloads') renderPanel();
    }

    /* ---------- 檢視區事件轉發 ---------- */

    function pagePoint(event) {
      var rect = canvas.getBoundingClientRect();
      var offsetX = event.clientX - rect.left;
      var offsetY = event.clientY - rect.top;
      var tab = activeTab();
      var zoom = tab && tab.zoom ? tab.zoom : 1;
      return {
        offsetX: offsetX,
        offsetY: offsetY,
        x: offsetX / zoom + (tab ? Number(tab.scrollX) || 0 : 0),
        y: offsetY / zoom + (tab ? Number(tab.scrollY) || 0 : 0),
        zoom: zoom
      };
    }

    function mouseOpts(event, extra) {
      return Object.assign({
        button: event.button || 0,
        buttons: event.buttons || 0,
        ctrlKey: !!event.ctrlKey,
        metaKey: !!event.metaKey,
        altKey: !!event.altKey,
        shiftKey: !!event.shiftKey,
        clientX: event.clientX,
        clientY: event.clientY
      }, extra || {});
    }

    function parseHoverResult(result) {
      var out = { cursor: '', href: '' };
      if (!result) return out;
      if (typeof result === 'string') {
        if (/^(https?:|kavalan:|about:|file:|view-source:)/.test(result)) {
          out.href = result;
          out.cursor = 'pointer';
        } else {
          out.cursor = result;
        }
        return out;
      }
      if (isObj(result)) {
        out.cursor = str(result.cursor || '');
        out.href = str(result.href || result.url || result.link || '');
        if (out.href && !out.cursor) out.cursor = 'pointer';
      }
      return out;
    }

    function updateHover(point, event) {
      var tab = activeTab();
      if (!tab || !isFn(tab.handleMouseMove)) {
        canvas.style.cursor = 'default';
        return;
      }
      var result = safeCall(tab.handleMouseMove, tab,
        [point.x, point.y, mouseOpts(event)]);
      var hover = parseHoverResult(result);
      canvas.style.cursor = hover.cursor || 'default';
      var nextUrl = hover.href || '';
      if (nextUrl !== state.hoverUrl) {
        state.hoverUrl = nextUrl;
        updateStatusBar();
      }
    }

    listen(canvas, 'mousemove', function (e) {
      var point = pagePoint(e);
      if (state.pointer) {
        var dx = e.clientX - state.pointer.startX;
        var dy = e.clientY - state.pointer.startY;
        if (Math.hypot(dx, dy) > 4) state.pointer.moved = true;
        state.pointer.lastX = e.clientX;
        state.pointer.lastY = e.clientY;
      }
      updateHover(point, e);
      if (state.pointer && state.pointer.moved) requestRender();
    });

    listen(canvas, 'mouseleave', function () {
      state.hoverUrl = '';
      canvas.style.cursor = 'default';
      updateStatusBar();
    });

    listen(canvas, 'mousedown', function (e) {
      canvas.focus();
      closeFloating();
      var point = pagePoint(e);
      state.pointer = {
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        button: e.button,
        moved: false,
        time: now()
      };
      var tab = activeTab();
      if (tab && isFn(tab.handleMouseDown)) {
        safeCall(tab.handleMouseDown, tab,
          [point.x, point.y, mouseOpts(e)]);
        requestRender();
      }
    });

    listen(canvas, 'mouseup', function (e) {
      var point = pagePoint(e);
      var tab = activeTab();
      var pointer = state.pointer;
      state.pointer = null;
      if (tab && isFn(tab.handleMouseUp)) {
        safeCall(tab.handleMouseUp, tab,
          [point.x, point.y, mouseOpts(e)]);
      }
      if (e.button === 2) return;
      if (pointer && pointer.moved && e.button === 0 &&
          tab && isFn(tab.handleMouseDown)) {
        requestRender();
        return;
      }
      var t = now();
      var near = Math.abs(e.clientX - state.lastClick.x) < 6 &&
        Math.abs(e.clientY - state.lastClick.y) < 6;
      state.lastClick = {
        time: t,
        x: e.clientX,
        y: e.clientY,
        count: near && t - state.lastClick.time < 450
          ? state.lastClick.count + 1
          : 1
      };
      if (tab && isFn(tab.handleClick)) {
        safeCall(tab.handleClick, tab, [point.x, point.y,
          mouseOpts(e, { clickCount: state.lastClick.count })]);
      }
      syncChrome();
      requestRender();
    });

    listen(canvas, 'dblclick', function (e) {
      var point = pagePoint(e);
      var tab = activeTab();
      if (tab && isFn(tab.handleDoubleClick)) {
        safeCall(tab.handleDoubleClick, tab,
          [point.x, point.y, mouseOpts(e, { clickCount: 2 })]);
      } else if (tab && isFn(tab.handleClick)) {
        safeCall(tab.handleClick, tab,
          [point.x, point.y, mouseOpts(e, { clickCount: 2 })]);
      }
      requestRender();
    });

    listen(canvas, 'contextmenu', function (e) {
      e.preventDefault();
      var point = pagePoint(e);
      updateHover(point, e);
      showPageContextMenu(e.clientX, e.clientY, point);
    });

    listen(canvas, 'wheel', function (e) {
      e.preventDefault();
      closeFloating();
      if (e.ctrlKey || e.metaKey) {
        zoomStep(e.deltaY < 0 ? 1 : -1);
        return;
      }
      var tab = activeTab();
      var zoom = tab && tab.zoom ? tab.zoom : 1;
      var factor = e.deltaMode === 1 ? 16 : e.deltaMode === 2
        ? state.viewportHeight
        : 1;
      var dx = (e.deltaX || 0) * factor / zoom;
      var dy = (e.deltaY || 0) * factor / zoom;
      if (e.shiftKey && !dx) {
        dx = dy;
        dy = 0;
      }
      var beforeY = tab ? Number(tab.scrollY) || 0 : 0;
      var beforeX = tab ? Number(tab.scrollX) || 0 : 0;
      var handled = false;
      if (tab && isFn(tab.handleWheel)) {
        var result = safeCall(tab.handleWheel, tab,
          [dx, dy, mouseOpts(e)]);
        if (result === true) handled = true;
        if ((Number(tab.scrollY) || 0) !== beforeY ||
            (Number(tab.scrollX) || 0) !== beforeX) {
          handled = true;
        }
      }
      if (!handled) scrollBy(dx, dy);
      else {
        clampScroll(activeEntry());
        updateScrollbars();
        requestRender();
      }
      updateHover(pagePoint(e), e);
    }, { passive: false });

    /* 觸控：單指拖曳捲動、雙指縮放、長按右鍵選單。 */
    var touchPoints = {};
    listen(canvas, 'touchstart', function (e) {
      canvas.focus();
      for (var i = 0; i < e.changedTouches.length; i++) {
        var touch = e.changedTouches[i];
        touchPoints[touch.identifier] = {
          x: touch.clientX, y: touch.clientY,
          startX: touch.clientX, startY: touch.clientY,
          time: now()
        };
      }
      var ids = Object.keys(touchPoints);
      if (ids.length === 2) {
        var a = touchPoints[ids[0]];
        var b = touchPoints[ids[1]];
        state.pinch = {
          distance: Math.hypot(a.x - b.x, a.y - b.y),
          zoom: (activeTab() && activeTab().zoom) || 1
        };
      }
      if (ids.length === 1) {
        var only = touchPoints[ids[0]];
        state.longPressTimer = setTimeout(function () {
          showPageContextMenu(only.x, only.y, null);
        }, 550);
      }
    }, { passive: true });

    listen(canvas, 'touchmove', function (e) {
      e.preventDefault();
      var ids = Object.keys(touchPoints);
      for (var i = 0; i < e.changedTouches.length; i++) {
        var touch = e.changedTouches[i];
        var record = touchPoints[touch.identifier];
        if (!record) continue;
        var dx = record.x - touch.clientX;
        var dy = record.y - touch.clientY;
        record.x = touch.clientX;
        record.y = touch.clientY;
        if (ids.length === 1 && (Math.abs(dx) > 2 || Math.abs(dy) > 2)) {
          clearTimeout(state.longPressTimer);
          var tab = activeTab();
          var zoom = tab && tab.zoom ? tab.zoom : 1;
          scrollBy(dx / zoom, dy / zoom);
        }
      }
      if (ids.length === 2 && state.pinch) {
        var a = touchPoints[ids[0]];
        var b = touchPoints[ids[1]];
        var distance = Math.hypot(a.x - b.x, a.y - b.y);
        if (state.pinch.distance > 0) {
          setZoom(state.pinch.zoom * distance / state.pinch.distance,
            { quiet: true });
        }
      }
    }, { passive: false });

    function endTouch(e) {
      clearTimeout(state.longPressTimer);
      for (var i = 0; i < e.changedTouches.length; i++) {
        var touch = e.changedTouches[i];
        var record = touchPoints[touch.identifier];
        if (record && now() - record.time < 300 &&
            Math.hypot(touch.clientX - record.startX,
              touch.clientY - record.startY) < 10) {
          var point = pagePoint(touch);
          var tab = activeTab();
          if (tab && isFn(tab.handleClick)) {
            safeCall(tab.handleClick, tab, [point.x, point.y,
              { button: 0, clickCount: 1 }]);
            syncChrome();
            requestRender();
          }
        }
        delete touchPoints[touch.identifier];
      }
      if (!Object.keys(touchPoints).length) state.pinch = null;
    }
    listen(canvas, 'touchend', endTouch);
    listen(canvas, 'touchcancel', endTouch);

    /* ---------- 分頁列事件 ---------- */

    listen(tabStrip, 'dblclick', function (e) {
      if (e.target === tabStrip || e.target === tabScroll) {
        newTab(NEW_TAB_URL, { focusAddress: true });
      }
    });
    listen(tabScroll, 'wheel', function (e) {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        tabScroll.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    }, { passive: false });
    listen(bookmarksBar, 'contextmenu', function (e) {
      if (e.target !== bookmarksBar) return;
      e.preventDefault();
      showContextMenu(e.clientX, e.clientY, [
        { label: '新增書籤…', icon: '⭐', action: function () {
          var tab = activeTab();
          showBookmarkDialog({
            url: tab ? tab.url : '',
            title: tab ? tab.title : ''
          }, false);
        } },
        { label: '書籤管理員', icon: '🗂️', action: function () {
          openPanel('bookmarks');
        } },
        { separator: true },
        { label: '隱藏書籤列', icon: '🔖', action: function () {
          updateSettings({ showBookmarksBar: false });
        } }
      ]);
    });

    /* ---------- 鍵盤 ---------- */

    function pageFocusedElementIsEditable(tab) {
      if (!tab || !tab.doc) return false;
      var active = tab.doc.activeElement || tab.doc.focusedElement || null;
      if (!active) return false;
      var tag = str(active.tagName || '').toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select' ||
        active.isContentEditable === true ||
        active.contentEditable === 'true';
    }

    function forwardKeyToPage(e) {
      var tab = activeTab();
      if (!tab || !isFn(tab.handleKey)) return false;
      var beforeY = Number(tab.scrollY) || 0;
      var result = safeCall(tab.handleKey, tab, [{
        key: e.key,
        code: e.code || '',
        keyCode: e.keyCode || 0,
        ctrlKey: !!e.ctrlKey,
        metaKey: !!e.metaKey,
        altKey: !!e.altKey,
        shiftKey: !!e.shiftKey,
        repeat: !!e.repeat
      }]);
      if (result === true) {
        syncChrome();
        requestRender();
        return true;
      }
      if ((Number(tab.scrollY) || 0) !== beforeY) {
        updateScrollbars();
        requestRender();
        return true;
      }
      requestRender();
      return false;
    }

    function scrollKeyAmount(e) {
      var size = layoutSize();
      var page = Math.max(80, size.height * 0.9);
      switch (e.key) {
        case 'ArrowDown': return { dx: 0, dy: 48 };
        case 'ArrowUp': return { dx: 0, dy: -48 };
        case 'ArrowRight': return { dx: 48, dy: 0 };
        case 'ArrowLeft': return { dx: -48, dy: 0 };
        case 'PageDown': return { dx: 0, dy: page };
        case 'PageUp': return { dx: 0, dy: -page };
        case ' ':
        case 'Spacebar':
          return { dx: 0, dy: e.shiftKey ? -page : page };
        default: return null;
      }
    }

    function handleKeydown(e) {
      if (destroyed) return;
      var targetEditable = isEditableTarget(e.target);
      var mod = e.ctrlKey || e.metaKey;
      var key = e.key || '';
      var lower = key.toLowerCase();

      /* 對話框開啟時只讓 Esc 通過（對話框自己處理）。 */
      if (root.querySelector('.kb-dialog-overlay')) return;

      if (mod && !e.altKey) {
        var handled = true;
        if (lower === 't' && e.shiftKey) reopenClosedTab();
        else if (lower === 't') {
          newTab(NEW_TAB_URL, { focusAddress: true });
        } else if (lower === 'w') {
          var entry = activeEntry();
          if (entry) closeTab(entry.id, { keepWindow: true });
        } else if (lower === 'n') openNewWindow();
        else if (lower === 'r' && e.shiftKey) hardReload();
        else if (lower === 'r') reloadOrStop();
        else if (lower === 'l') focusAddressBar();
        else if (lower === 'f') openFind();
        else if (lower === 'g' && e.shiftKey) findStep(-1);
        else if (lower === 'g') findStep(1);
        else if (lower === 'd' && e.shiftKey) {
          /* Ctrl+Shift+D：全部加入書籤（近似為目前分頁）。 */
          toggleBookmark();
        } else if (lower === 'd') toggleBookmark();
        else if (lower === 'h') togglePanel('history');
        else if (lower === 'j' && e.shiftKey) toggleDevtools(true, 'console');
        else if (lower === 'j') togglePanel('downloads');
        else if (lower === 'o' && e.shiftKey) togglePanel('bookmarks');
        else if (lower === 'b' && e.shiftKey) {
          updateSettings({
            showBookmarksBar: !settings.showBookmarksBar
          });
        } else if (lower === 'i' && e.shiftKey) toggleDevtools();
        else if (lower === 'u') openViewSource();
        else if (lower === 's') savePage();
        else if (lower === 'p') printPage();
        else if (lower === '/') showShortcutsDialog();
        else if (key === '+' || key === '=') zoomStep(1);
        else if (key === '-' || key === '_') zoomStep(-1);
        else if (key === '0') setZoom(1);
        else if (key === 'Tab') cycleTab(e.shiftKey ? -1 : 1);
        else if (/^[1-9]$/.test(key)) {
          activateTabAt(key === '9' ? -1 : Number(key) - 1);
        } else if (lower === 'a' && !targetEditable) selectAllInPage();
        else handled = false;
        if (handled) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }

      if (e.altKey && !mod) {
        if (key === 'ArrowLeft') {
          e.preventDefault();
          goBack();
          return;
        }
        if (key === 'ArrowRight') {
          e.preventDefault();
          goForward();
          return;
        }
        if (key === 'Home') {
          e.preventDefault();
          goHome();
          return;
        }
        if (lower === 'd') {
          e.preventDefault();
          focusAddressBar();
          return;
        }
      }

      if (key === 'F12') {
        e.preventDefault();
        toggleDevtools();
        return;
      }
      if (key === 'F11') {
        e.preventDefault();
        toggleFullscreen();
        return;
      }
      if (key === 'F5') {
        e.preventDefault();
        if (e.shiftKey) hardReload();
        else reloadOrStop();
        return;
      }
      if (key === 'F6') {
        e.preventDefault();
        focusAddressBar();
        return;
      }

      if (key === 'Escape') {
        if (state.contextMenuEl || state.popoverEl) {
          closeFloating();
          e.preventDefault();
          return;
        }
        if (!suggestionsEl.hidden) {
          hideSuggestions();
          e.preventDefault();
          return;
        }
        if (state.findOpen) {
          closeFind();
          e.preventDefault();
          return;
        }
        if (stopLoading()) {
          e.preventDefault();
          return;
        }
        if (state.panel) {
          closePanel();
          e.preventDefault();
          return;
        }
        return;
      }

      if (targetEditable) return;

      /* 先交給頁面（輸入框打字、按鈕空白鍵等），未處理再捲動。 */
      var tab = activeTab();
      var editableInPage = pageFocusedElementIsEditable(tab);
      if (forwardKeyToPage(e)) {
        if (key === ' ' || key.indexOf('Arrow') === 0 ||
            key === 'Tab') {
          e.preventDefault();
        }
        return;
      }
      if (editableInPage) return;

      if (key === 'Home') {
        e.preventDefault();
        scrollToPosition(activeTab() ? activeTab().scrollX || 0 : 0, 0);
        return;
      }
      if (key === 'End') {
        e.preventDefault();
        var max = maxScroll(activeEntry());
        scrollToPosition(activeTab() ? activeTab().scrollX || 0 : 0, max.y);
        return;
      }
      var amount = scrollKeyAmount(e);
      if (amount) {
        e.preventDefault();
        scrollBy(amount.dx, amount.dy, { smooth: true });
      }
    }

    listen(root, 'keydown', handleKeydown);

    /* ---------- 視窗尺寸 / 關閉 ---------- */

    var resizeObserver = null;
    if (typeof ResizeObserver === 'function') {
      try {
        resizeObserver = new ResizeObserver(debounce(function () {
          resizeViewport();
        }, 30));
        resizeObserver.observe(viewportWrap);
      } catch (e) {
        resizeObserver = null;
      }
    }
    if (isFn(win.onResize)) {
      safeCall(win.onResize, win, [function () { resizeViewport(); }]);
    }
    if (typeof window !== 'undefined') {
      listen(window, 'resize', throttleFrame(function () {
        resizeViewport();
      }));
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      saveSessionNow();
      clearInterval(state.downloadTimer);
      clearTimeout(state.sessionTimer);
      clearTimeout(state.statusTimer);
      clearTimeout(state.zoomBubbleTimer);
      clearTimeout(state.longPressTimer);
      if (state.progressTimer) clearInterval(state.progressTimer);
      if (resizeObserver) resizeObserver.disconnect();
      cleanups.forEach(function (off) {
        try { off(); } catch (e) { /* ignore */ }
      });
      state.tabs.forEach(function (entry) {
        if (isFn(entry.tab.destroy)) {
          safeCall(entry.tab.destroy, entry.tab, []);
        }
      });
      if (state.devtoolsPanel && isFn(state.devtoolsPanel.destroy)) {
        safeCall(state.devtoolsPanel.destroy, state.devtoolsPanel, []);
      }
      var index = openInstances.indexOf(instance);
      if (index >= 0) openInstances.splice(index, 1);
      closeFloating();
    }

    if (isFn(win.onClose)) {
      safeCall(win.onClose, win, [function () {
        if (!state.allowClose && settings.confirmCloseMultiple &&
            state.tabs.length > 1) {
          confirmAction('關閉瀏覽器視窗',
            '這個視窗有 ' + state.tabs.length +
            ' 個分頁，確定要全部關閉嗎？' +
            (settings.restoreSession
              ? '下次開啟時會還原這些分頁。'
              : ''),
            '關閉視窗').then(function (ok) {
            if (!ok) return;
            state.allowClose = true;
            if (isFn(win.close)) win.close();
            else destroy();
          });
          return false;
        }
        destroy();
        return true;
      }]);
    }

    /* ---------- 初始化 ---------- */

    var instance = {
      win: win,
      root: root,
      els: els,
      state: state,
      get tabs() { return state.tabs; },
      get activeTab() { return activeTab(); },
      get settings() { return settings; },
      newTab: function (url, opts) { return newTab(url, opts); },
      closeTab: function (id) { return closeTab(id); },
      activateTab: function (id) { activateTab(id); },
      navigate: function (url) { return navigateActive(url); },
      back: goBack,
      forward: goForward,
      reload: reloadOrStop,
      stop: stopLoading,
      home: goHome,
      setZoom: setZoom,
      zoomStep: zoomStep,
      openFind: openFind,
      closeFind: closeFind,
      openPanel: openPanel,
      closePanel: closePanel,
      toggleDevtools: toggleDevtools,
      openViewSource: openViewSource,
      openReaderMode: openReaderMode,
      savePage: savePage,
      printPage: printPage,
      focusAddressBar: focusAddressBar,
      updateSettings: updateSettings,
      renderBookmarksBar: renderBookmarksBar,
      syncChrome: syncChrome,
      requestRender: requestRender,
      resizeViewport: resizeViewport,
      destroy: destroy
    };
    openInstances.push(instance);

    bindScrollbar(vScroll, vThumb, 'y');
    bindScrollbar(hScroll, hThumb, 'x');
    renderBookmarksBar();
    applyDevtoolsLayout();

    state.downloadSnapshot = snapshotDownloads();
    state.downloadTimer = setInterval(checkDownloads, 1000);

    var initialUrl = args.url || args.href || args.path || '';
    if (initialUrl) {
      newTab(initialUrl);
    } else if (settings.restoreSession && state.isFirstInstance) {
      var session = loadSession();
      if (session && session.tabs.length) {
        var restored = session.tabs.map(function (saved, i) {
          return newTab(saved.url, {
            background: i !== session.activeIndex,
            pinned: saved.pinned,
            zoom: saved.zoom
          });
        });
        var activeSaved = restored[session.activeIndex] || restored[0];
        if (activeSaved) activateTab(activeSaved.id);
        if (session.tabs.length > 1) {
          setStatus('已還原 ' + session.tabs.length + ' 個分頁');
        }
      } else {
        newTab(settings.homepage || DEFAULT_HOMEPAGE);
      }
    } else {
      newTab(settings.homepage || DEFAULT_HOMEPAGE);
    }

    resizeViewport();
    syncChrome();
    requestRender();
    emit('browser:window-opened', { instance: instance });

    /* 引擎缺席時給一次明確提示（不重複轟炸）。 */
    if (!runtime()) {
      setTimeout(function () {
        if (!destroyed) {
          notify('瀏覽器引擎尚未載入',
            'browser-runtime.js 未就緒，目前顯示後備錯誤頁；' +
            '分頁、書籤與設定仍可使用。', '⚠️');
        }
      }, 400);
    }

    return instance;
  }

  /* ================================================================
   * 十三、B.ui 命名空間與 app 註冊
   * ================================================================ */

  var ui = {
    version: '1.0.0',
    appId: APP_ID,
    createBrowser: createBrowser,
    openBrowser: function (url, opts) {
      assemblePublicApi();
      return B.openBrowser(url, opts);
    },
    instances: openInstances,
    normalizeUrl: normalizeUrl,
    isSearchQuery: isSearchQuery,
    looksLikeHost: looksLikeHost,
    parseUrlLoose: parseUrlLoose,
    prettyUrl: prettyUrl,
    hostOf: hostOf,
    securityInfo: securityInfo,
    buildSuggestions: function (query) {
      return buildSuggestions(query, loadSettings());
    },
    listPages: listPages,
    getBookmarks: getBookmarks,
    getHistory: getHistory,
    getDownloads: getDownloads,
    loadSettings: loadSettings,
    saveSettings: saveSettings,
    defaultSettings: Object.assign({}, DEFAULT_SETTINGS),
    fallbackPages: FALLBACK_PAGES.slice(),
    shortcuts: SHORTCUTS.slice(),
    zoomLevels: ZOOM_LEVELS.slice(),
    engineStatus: engineStatus,
    createInternalTab: createInternalTab,
    createFallbackDevtools: function (tab, opts) {
      return createFallbackDevtools(tab, opts);
    },
    assemblePublicApi: assemblePublicApi,
    loadSession: loadSession,
    clearSession: clearSession
  };
  B.ui = ui;

  assemblePublicApi();

  if (typeof document !== 'undefined' && KOS.registerApp) {
    KOS.registerApp({
      id: APP_ID,
      name: APP_NAME,
      icon: APP_ICON,
      category: APP_CATEGORY,
      width: APP_WIDTH,
      height: APP_HEIGHT,
      single: false,
      description: 'WhiskyBoss 迷你瀏覽器：自製引擎渲染內建網站',
      open: function (args, win) {
        assemblePublicApi();
        return createBrowser(win, args || {});
      }
    });
  }
})();
