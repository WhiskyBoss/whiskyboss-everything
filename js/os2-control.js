/* WhiskyBoss Everything — os2-control.js
   Control panel + system utilities: preferences (display / sound /
   network示意 / accessibility / privacy / power), keyboard shortcuts,
   notification center, clipboard manager, screenshot tool, task
   manager, backup/restore and storage analyzer.
   Logic lives on KOS.os2.control and is testable headlessly; DOM and
   app registration are guarded so the file loads in Node with a stub
   KOS. Simulated figures (network, CPU, battery) are labelled 示意. */
var KOS = globalThis.KOS || (globalThis.KOS = {});

(function () {
  'use strict';

  /* ---------------------------------------------------------------- */
  /* Small shared helpers                                              */
  /* ---------------------------------------------------------------- */

  function clamp(v, lo, hi) {
    v = Number(v);
    if (!isFinite(v)) v = lo;
    return v < lo ? lo : (v > hi ? hi : v);
  }
  function pad2(n) { n = Math.floor(Math.abs(n)); return (n < 10 ? '0' : '') + n; }
  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function isArr(v) { return Array.isArray(v); }
  function clone(v) {
    if (v == null) return v;
    try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
  }
  function trim(s) { return String(s == null ? '' : s).replace(/^\s+|\s+$/g, ''); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function fmtBytes(n) {
    if (n == null || !isFinite(n)) return '—';
    n = Math.max(0, n);
    if (n < 1024) return Math.round(n) + ' B';
    var units = ['KB', 'MB', 'GB', 'TB'];
    var v = n / 1024, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' ' + units[i];
  }
  function fmtNum(n) {
    n = Number(n) || 0;
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function fmtDateTime(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    return d.getFullYear() + '/' + pad2(d.getMonth() + 1) + '/' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function fmtTime(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  function dayKey(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function relTime(ts, now) {
    now = now || Date.now();
    var diff = Math.max(0, now - ts);
    var sec = Math.floor(diff / 1000);
    if (sec < 5) return '剛剛';
    if (sec < 60) return sec + ' 秒前';
    var min = Math.floor(sec / 60);
    if (min < 60) return min + ' 分鐘前';
    var hr = Math.floor(min / 60);
    if (hr < 24) return hr + ' 小時前';
    var day = Math.floor(hr / 24);
    if (day < 30) return day + ' 天前';
    return fmtDateTime(ts);
  }
  function hashStr(s) {
    var h = 5381;
    s = String(s == null ? '' : s);
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h;
  }
  function checksum(str) {
    var h1 = 0x811c9dc5, h2 = 5381;
    str = String(str == null ? '' : str);
    for (var i = 0; i < str.length; i++) {
      h1 ^= str.charCodeAt(i);
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 = ((h2 << 5) + h2 + str.charCodeAt(i)) >>> 0;
    }
    return ('0000000' + h1.toString(16)).slice(-8) +
      ('0000000' + h2.toString(16)).slice(-8);
  }
  function uid(prefix) {
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' +
      Math.floor(Math.random() * 0xffffff).toString(36);
  }
  function byteLen(s) {
    s = String(s == null ? '' : s);
    var n = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      n += c < 0x80 ? 1 : (c < 0x800 ? 2 : 3);
    }
    return n;
  }

  /* Storage with an in-memory fallback so pure logic works headless. */
  var memStore = {};
  function sGet(key, fallback) {
    try {
      if (KOS.storage && KOS.storage.get) {
        var v = KOS.storage.get(key, fallback);
        return v === undefined ? fallback : v;
      }
    } catch (e) { /* fall through */ }
    if (Object.prototype.hasOwnProperty.call(memStore, key)) {
      return clone(memStore[key]);
    }
    return fallback;
  }
  function sSet(key, value) {
    memStore[key] = clone(value);
    try {
      if (KOS.storage && KOS.storage.set) return KOS.storage.set(key, value);
    } catch (e) { /* ignore */ }
    return true;
  }
  function sRemove(key) {
    delete memStore[key];
    try {
      if (KOS.storage && KOS.storage.remove) KOS.storage.remove(key);
    } catch (e) { /* ignore */ }
  }
  function sKeys() {
    try {
      if (KOS.storage && KOS.storage.keys) return KOS.storage.keys() || [];
    } catch (e) { /* ignore */ }
    return Object.keys(memStore);
  }
  function notify(title, body, icon) {
    try { if (KOS.notify) return KOS.notify(title, body, icon); } catch (e) { /* ignore */ }
    return null;
  }
  function emit(name, data) {
    try { if (KOS.bus && KOS.bus.emit) KOS.bus.emit(name, data); } catch (e) { /* ignore */ }
  }
  function busOn(name, fn) {
    try {
      if (KOS.bus && KOS.bus.on) return KOS.bus.on(name, fn);
    } catch (e) { /* ignore */ }
    return null;
  }
  function openApp(id, args) {
    try { if (KOS.openApp) return KOS.openApp(id, args || {}); } catch (e) { /* ignore */ }
    return null;
  }
  function appExists(id) {
    return !!(KOS.apps && KOS.apps[id]);
  }
  function inBrowser() {
    return typeof document !== 'undefined' && !!document && !!document.createElement;
  }
  function fs() { return KOS.fs || null; }
  function fsExists(path) {
    try { return !!(fs() && fs().exists && fs().exists(path)); } catch (e) { return false; }
  }
  function ensureDir(f, path) {
    if (!f || !path || path === '/') return true;
    var parts = String(path).split('/').filter(Boolean);
    var cur = '';
    for (var i = 0; i < parts.length; i++) {
      cur += '/' + parts[i];
      var exists = false;
      try { exists = f.exists ? !!f.exists(cur) : false; } catch (e) { exists = false; }
      if (!exists) {
        try { f.mkdir(cur); } catch (e2) {
          try { f.mkdir(cur, true); } catch (e3) { return false; }
        }
      }
    }
    return true;
  }
  function dirName(path) {
    var p = String(path || '').replace(/\/+$/, '');
    var i = p.lastIndexOf('/');
    return i <= 0 ? '/' : p.slice(0, i);
  }
  function baseName(path) {
    var p = String(path || '').replace(/\/+$/, '');
    var i = p.lastIndexOf('/');
    return i >= 0 ? p.slice(i + 1) : p;
  }

  /* DOM helpers (browser only, called inside open()). */
  function h(tag, style, text, parent) {
    var el = document.createElement(tag);
    if (style) el.setAttribute('style', style);
    if (text != null) el.textContent = text;
    if (parent) parent.appendChild(el);
    return el;
  }
  var BTN = 'padding:5px 10px;border:1px solid rgba(128,128,128,.45);' +
    'border-radius:6px;background:rgba(128,128,128,.12);color:inherit;' +
    'cursor:pointer;font-size:13px;line-height:1.2;white-space:nowrap;';
  var BTN_ON = BTN + 'background:#2f6fed;color:#fff;border-color:#2f6fed;';
  var BTN_DANGER = BTN + 'background:rgba(220,60,60,.14);border-color:rgba(220,60,60,.55);';
  var INPUT = 'padding:5px 8px;border:1px solid rgba(128,128,128,.45);' +
    'border-radius:6px;background:rgba(128,128,128,.08);color:inherit;' +
    'font-size:13px;box-sizing:border-box;';
  var TOOLBAR = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' +
    'padding:7px 9px;border-bottom:1px solid rgba(128,128,128,.3);flex:0 0 auto;';
  var STATUSBAR = 'display:flex;align-items:center;gap:14px;flex-wrap:wrap;' +
    'padding:5px 10px;border-top:1px solid rgba(128,128,128,.3);' +
    'font-size:12px;opacity:.85;flex:0 0 auto;';
  var CARD = 'border:1px solid rgba(128,128,128,.35);border-radius:10px;' +
    'padding:10px;background:rgba(128,128,128,.07);box-sizing:border-box;';
  var MUTED = 'opacity:.72;font-size:12px;';

  function btn(label, parent, onClick, title, style) {
    var b = h('button', style || BTN, label, parent);
    b.type = 'button';
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', function (ev) {
      playUiSound('click');
      onClick(ev);
    });
    return b;
  }
  function rootBox(win) {
    var body = win.body;
    body.innerHTML = '';
    body.style.display = 'flex';
    body.style.flexDirection = 'column';
    body.style.height = '100%';
    body.style.overflow = 'hidden';
    if (!body.style.position) body.style.position = 'relative';
    return body;
  }
  function confirmBox(win, message, onYes) {
    var overlay = h('div',
      'position:absolute;inset:0;background:rgba(0,0,0,.45);z-index:80;' +
      'display:flex;align-items:center;justify-content:center;padding:16px;' +
      'box-sizing:border-box;', null, win.body);
    var card = h('div', CARD +
      'width:min(400px,100%);background:var(--kos-window-bg,#23262d);' +
      'color:var(--kos-text,#eee);box-shadow:0 18px 50px rgba(0,0,0,.5);', null, overlay);
    h('div', 'font-size:14px;line-height:1.6;margin-bottom:12px;', message, card);
    var row = h('div', 'display:flex;gap:8px;justify-content:flex-end;', null, card);
    btn('取消', row, function () { overlay.remove(); });
    btn('確定', row, function () { overlay.remove(); onYes(); }, null, BTN_DANGER);
    return overlay;
  }
  function downloadText(filename, text, mime) {
    if (!inBrowser()) return false;
    try {
      var blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      return true;
    } catch (e) { return false; }
  }
  function downloadDataUrl(filename, dataUrl) {
    if (!inBrowser()) return false;
    try {
      var a = document.createElement('a');
      a.href = dataUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      return true;
    } catch (e) { return false; }
  }

  /* ---------------------------------------------------------------- */
  /* Preferences: schema, defaults, validation                          */
  /* ---------------------------------------------------------------- */

  var PREFS_KEY = 'os2:prefs';

  var PREF_SCHEMA = {
    display: {
      brightness: { type: 'number', min: 20, max: 100, def: 100, label: '亮度（示意）' },
      nightLight: { type: 'boolean', def: false, label: '夜間模式' },
      nightLightStrength: { type: 'number', min: 0, max: 100, def: 45, label: '夜間模式強度' },
      fontScale: { type: 'number', min: 0.8, max: 1.6, def: 1, label: '字體縮放' },
      animations: { type: 'boolean', def: true, label: '動畫效果' },
      transparency: { type: 'boolean', def: true, label: '透明效果' },
      wallpaperDim: { type: 'number', min: 0, max: 80, def: 0, label: '桌布變暗' }
    },
    sound: {
      volume: { type: 'number', min: 0, max: 100, def: 70, label: '音量' },
      mute: { type: 'boolean', def: false, label: '靜音' },
      uiSounds: { type: 'boolean', def: true, label: '介面音效' },
      startupSound: { type: 'boolean', def: false, label: '開機音效' },
      notifySound: { type: 'boolean', def: true, label: '通知音效' }
    },
    network: {
      wifiOn: { type: 'boolean', def: true, label: 'Wi-Fi（示意）' },
      airplaneMode: { type: 'boolean', def: false, label: '飛航模式（示意）' },
      autoConnect: { type: 'boolean', def: true, label: '自動連接已知網路' },
      metered: { type: 'boolean', def: false, label: '計量連線' },
      hotspot: { type: 'boolean', def: false, label: '行動熱點（示意）' }
    },
    accessibility: {
      highContrast: { type: 'boolean', def: false, label: '高對比' },
      largeText: { type: 'boolean', def: false, label: '大字體' },
      reduceMotion: { type: 'boolean', def: false, label: '減少動態效果' },
      focusHighlight: { type: 'boolean', def: true, label: '焦點醒目標示' },
      screenReaderHints: { type: 'boolean', def: false, label: '螢幕閱讀器提示' },
      colorBlindFilter: {
        type: 'enum', def: 'none', label: '色盲濾鏡',
        values: ['none', 'protanopia', 'deuteranopia', 'tritanopia',
          'achromatopsia', 'grayscale', 'invert']
      },
      stickyKeys: { type: 'boolean', def: false, label: '相黏鍵（示意）' },
      slowKeys: { type: 'boolean', def: false, label: '慢速鍵（示意）' }
    },
    privacy: {
      telemetry: { type: 'boolean', def: false, label: '傳送使用統計' },
      crashReports: { type: 'boolean', def: false, label: '傳送當機報告' },
      locationServices: { type: 'boolean', def: false, label: '定位服務（示意）' },
      clipboardHistory: { type: 'boolean', def: true, label: '剪貼簿歷史記錄' },
      notificationArchive: { type: 'boolean', def: true, label: '通知封存' }
    },
    power: {
      autoLockMinutes: { type: 'number', min: 0, max: 240, def: 0, label: '自動鎖定（分鐘，0=永不）' },
      batterySaver: { type: 'boolean', def: false, label: '省電模式（示意）' },
      sleepMinutes: { type: 'number', min: 0, max: 480, def: 0, label: '自動睡眠（分鐘，0=永不）' },
      batteryLevel: { type: 'number', min: 0, max: 100, def: 86, label: '電池電量（示意）' },
      charging: { type: 'boolean', def: false, label: '充電中（示意）' }
    }
  };

  function defaultPrefs() {
    var out = {};
    Object.keys(PREF_SCHEMA).forEach(function (section) {
      out[section] = {};
      Object.keys(PREF_SCHEMA[section]).forEach(function (key) {
        out[section][key] = PREF_SCHEMA[section][key].def;
      });
    });
    return out;
  }

  function validatePrefValue(spec, value) {
    if (!spec) return { ok: false, error: '未知設定' };
    if (spec.type === 'boolean') {
      if (typeof value === 'boolean') return { ok: true, value: value };
      if (value === 'true' || value === 1) return { ok: true, value: true };
      if (value === 'false' || value === 0) return { ok: true, value: false };
      return { ok: false, error: '需要布林值', value: spec.def };
    }
    if (spec.type === 'number') {
      var n = Number(value);
      if (!isFinite(n)) return { ok: false, error: '需要數字', value: spec.def };
      var clamped = clamp(n, spec.min, spec.max);
      return {
        ok: clamped === n, value: clamped,
        error: clamped === n ? null : '超出範圍 ' + spec.min + '–' + spec.max + '，已夾限'
      };
    }
    if (spec.type === 'enum') {
      if (spec.values.indexOf(value) >= 0) return { ok: true, value: value };
      return {
        ok: false, value: spec.def,
        error: '允許值：' + spec.values.join('、')
      };
    }
    return { ok: false, error: '未知類型', value: spec.def };
  }

  function validatePrefs(input) {
    var prefs = defaultPrefs();
    var errors = [];
    var warnings = [];
    if (input == null) return { prefs: prefs, errors: errors, warnings: warnings, ok: true };
    if (!isObj(input)) {
      errors.push('偏好設定必須是物件');
      return { prefs: prefs, errors: errors, warnings: warnings, ok: false };
    }
    Object.keys(input).forEach(function (section) {
      if (!PREF_SCHEMA[section]) {
        warnings.push('忽略未知區段：' + section);
        return;
      }
      if (!isObj(input[section])) {
        errors.push(section + ' 必須是物件');
        return;
      }
      Object.keys(input[section]).forEach(function (key) {
        var spec = PREF_SCHEMA[section][key];
        if (!spec) {
          warnings.push('忽略未知設定：' + section + '.' + key);
          return;
        }
        var res = validatePrefValue(spec, input[section][key]);
        prefs[section][key] = res.value;
        if (!res.ok) errors.push(section + '.' + key + '：' + res.error);
      });
    });
    return { prefs: prefs, errors: errors, warnings: warnings, ok: errors.length === 0 };
  }

  var prefsCache = null;
  function getPrefs() {
    if (prefsCache) return clone(prefsCache);
    var raw = sGet(PREFS_KEY, null);
    prefsCache = validatePrefs(raw).prefs;
    return clone(prefsCache);
  }
  function savePrefs(prefs, opts) {
    opts = opts || {};
    var checked = validatePrefs(prefs);
    prefsCache = checked.prefs;
    sSet(PREFS_KEY, prefsCache);
    if (!opts.silent) {
      applyPrefs(prefsCache);
      emit('os2:prefs', clone(prefsCache));
    }
    return { prefs: clone(prefsCache), errors: checked.errors, warnings: checked.warnings };
  }
  function setPref(path, value) {
    var parts = String(path || '').split('.');
    if (parts.length !== 2 || !PREF_SCHEMA[parts[0]] ||
        !PREF_SCHEMA[parts[0]][parts[1]]) {
      return { ok: false, error: '未知設定路徑：' + path };
    }
    var spec = PREF_SCHEMA[parts[0]][parts[1]];
    var res = validatePrefValue(spec, value);
    var prefs = getPrefs();
    var previous = prefs[parts[0]][parts[1]];
    prefs[parts[0]][parts[1]] = res.value;
    savePrefs(prefs);
    emit('os2:pref', { path: path, value: res.value, previous: previous });
    return { ok: res.ok, value: res.value, previous: previous, error: res.error || null };
  }
  function getPref(path, fallback) {
    var parts = String(path || '').split('.');
    var prefs = getPrefs();
    if (parts.length === 2 && prefs[parts[0]] &&
        Object.prototype.hasOwnProperty.call(prefs[parts[0]], parts[1])) {
      return prefs[parts[0]][parts[1]];
    }
    return fallback;
  }
  function resetPrefs(section) {
    var prefs = getPrefs();
    var defaults = defaultPrefs();
    if (section && PREF_SCHEMA[section]) {
      prefs[section] = defaults[section];
    } else {
      prefs = defaults;
    }
    savePrefs(prefs);
    return clone(prefs);
  }

  /* Colour-blind filters: SVG colour matrices + CSS approximations. */
  var COLORBLIND_FILTERS = {
    none: { label: '無', css: 'none', matrix: null },
    protanopia: {
      label: '紅色盲（Protanopia）',
      css: 'sepia(0.35) hue-rotate(-18deg) saturate(0.85)',
      matrix: '0.567 0.433 0 0 0  0.558 0.442 0 0 0  0 0.242 0.758 0 0  0 0 0 1 0'
    },
    deuteranopia: {
      label: '綠色盲（Deuteranopia）',
      css: 'sepia(0.3) hue-rotate(12deg) saturate(0.85)',
      matrix: '0.625 0.375 0 0 0  0.7 0.3 0 0 0  0 0.3 0.7 0 0  0 0 0 1 0'
    },
    tritanopia: {
      label: '藍色盲（Tritanopia）',
      css: 'sepia(0.25) hue-rotate(38deg) saturate(0.9)',
      matrix: '0.95 0.05 0 0 0  0 0.433 0.567 0 0  0 0.475 0.525 0 0  0 0 0 1 0'
    },
    achromatopsia: {
      label: '全色盲（Achromatopsia）',
      css: 'grayscale(1)',
      matrix: '0.299 0.587 0.114 0 0  0.299 0.587 0.114 0 0  0.299 0.587 0.114 0 0  0 0 0 1 0'
    },
    grayscale: { label: '灰階', css: 'grayscale(1)', matrix: null },
    invert: { label: '反轉色彩', css: 'invert(1) hue-rotate(180deg)', matrix: null }
  };
  function colorBlindCss(type) {
    var f = COLORBLIND_FILTERS[type] || COLORBLIND_FILTERS.none;
    return f.css;
  }
  function brightnessOverlayAlpha(brightness) {
    return clamp((100 - clamp(brightness, 20, 100)) / 100, 0, 0.8) * 0.72;
  }
  function effectiveFontScale(prefs) {
    prefs = validatePrefs(prefs || getPrefs()).prefs;
    var scale = prefs.display.fontScale;
    if (prefs.accessibility.largeText) scale *= 1.22;
    return Math.round(clamp(scale, 0.7, 2) * 1000) / 1000;
  }
  function effectiveAnimations(prefs) {
    prefs = validatePrefs(prefs || getPrefs()).prefs;
    return prefs.display.animations &&
      !prefs.accessibility.reduceMotion &&
      !prefs.power.batterySaver;
  }

  var ariaLiveEl = null;
  function announce(text) {
    if (!inBrowser()) return;
    var prefs = getPrefs();
    if (!prefs.accessibility.screenReaderHints) return;
    if (!ariaLiveEl) {
      ariaLiveEl = document.createElement('div');
      ariaLiveEl.setAttribute('aria-live', 'polite');
      ariaLiveEl.setAttribute('style',
        'position:fixed;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden;');
      document.body.appendChild(ariaLiveEl);
    }
    ariaLiveEl.textContent = '';
    setTimeout(function () { ariaLiveEl.textContent = String(text || ''); }, 30);
  }

  function ensureOverlay(id, zIndex) {
    var el = document.getElementById(id);
    if (!el) {
      el = document.createElement('div');
      el.id = id;
      el.setAttribute('aria-hidden', 'true');
      document.body.appendChild(el);
    }
    el.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:' +
      zIndex + ';transition:background .35s;';
    return el;
  }
  function ensureStyleEl(id) {
    var el = document.getElementById(id);
    if (!el) {
      el = document.createElement('style');
      el.id = id;
      document.head.appendChild(el);
    }
    return el;
  }
  function ensureSvgFilters() {
    if (document.getElementById('os2-cb-filters')) return;
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.id = 'os2-cb-filters';
    svg.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden;');
    svg.setAttribute('aria-hidden', 'true');
    var defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    Object.keys(COLORBLIND_FILTERS).forEach(function (type) {
      var f = COLORBLIND_FILTERS[type];
      if (!f.matrix) return;
      var filter = document.createElementNS('http://www.w3.org/2000/svg', 'filter');
      filter.id = 'os2-cb-' + type;
      var matrix = document.createElementNS('http://www.w3.org/2000/svg', 'feColorMatrix');
      matrix.setAttribute('type', 'matrix');
      matrix.setAttribute('values', f.matrix);
      filter.appendChild(matrix);
      defs.appendChild(filter);
    });
    svg.appendChild(defs);
    document.body.appendChild(svg);
  }

  function applyPrefs(prefsIn) {
    var prefs = validatePrefs(prefsIn || getPrefs()).prefs;
    if (!inBrowser() || !document.body) return prefs;
    try {
      var bright = ensureOverlay('os2-brightness-overlay', 2147483000);
      var alpha = brightnessOverlayAlpha(prefs.display.brightness) +
        clamp(prefs.display.wallpaperDim, 0, 80) / 100 * 0.35;
      bright.style.background = 'rgba(0,0,0,' + clamp(alpha, 0, 0.85).toFixed(3) + ')';
      var night = ensureOverlay('os2-nightlight-overlay', 2147483001);
      if (prefs.display.nightLight) {
        var strength = clamp(prefs.display.nightLightStrength, 0, 100) / 100;
        night.style.background = 'rgba(255,140,40,' + (strength * 0.22).toFixed(3) + ')';
        night.style.mixBlendMode = 'multiply';
      } else {
        night.style.background = 'transparent';
        night.style.mixBlendMode = 'normal';
      }
      var root = document.documentElement;
      var scale = effectiveFontScale(prefs);
      root.style.setProperty('--os2-font-scale', String(scale));
      root.style.setProperty('--os2-transparency',
        prefs.display.transparency && !prefs.power.batterySaver ? '1' : '0');
      root.style.fontSize = Math.round(16 * scale * 10) / 10 + 'px';
      root.classList.toggle('os2-high-contrast', !!prefs.accessibility.highContrast);
      root.classList.toggle('os2-reduce-motion', !effectiveAnimations(prefs));
      root.classList.toggle('os2-large-text', !!prefs.accessibility.largeText);
      var css = '';
      if (!effectiveAnimations(prefs)) {
        css += '*{transition:none!important;animation:none!important;' +
          'scroll-behavior:auto!important;}\n';
      }
      if (!prefs.display.transparency || prefs.power.batterySaver) {
        css += '.kos-window,.kos-taskbar{backdrop-filter:none!important;' +
          '-webkit-backdrop-filter:none!important;}\n';
      }
      if (prefs.accessibility.highContrast) {
        css += '.kos-window{border:2px solid currentColor!important;}' +
          'button,input,select,textarea{border-width:2px!important;}' +
          'a{text-decoration:underline!important;}\n';
      }
      if (prefs.accessibility.focusHighlight) {
        css += ':focus-visible{outline:3px solid #ffb020!important;' +
          'outline-offset:2px!important;}\n';
      }
      ensureStyleEl('os2-control-style').textContent = css;
      var cbType = prefs.accessibility.colorBlindFilter;
      var target = document.getElementById('kos-desktop') ||
        document.getElementById('kos-windows') || document.body;
      var filters = [];
      if (prefs.accessibility.highContrast) filters.push('contrast(1.35) saturate(1.1)');
      if (cbType !== 'none') {
        var def = COLORBLIND_FILTERS[cbType];
        if (def && def.matrix) {
          ensureSvgFilters();
          filters.push('url(#os2-cb-' + cbType + ')');
        } else if (def) {
          filters.push(def.css);
        }
      }
      if (target && target !== document.body) {
        target.style.filter = filters.join(' ');
      } else if (document.body) {
        document.body.style.filter = filters.join(' ');
      }
    } catch (e) { /* applying prefs must never break boot */ }
    return prefs;
  }

  /* UI sounds (WebAudio, respects volume/mute). */
  var audioCtx = null;
  function playUiSound(kind) {
    if (!inBrowser()) return false;
    var prefs = getPrefs();
    if (prefs.sound.mute || prefs.sound.volume <= 0) return false;
    if (kind === 'notify' && !prefs.sound.notifySound) return false;
    if (kind !== 'notify' && kind !== 'startup' && !prefs.sound.uiSounds) return false;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      var notes = kind === 'startup' ? [523.25, 659.25, 783.99] :
        kind === 'notify' ? [880, 1174.66] :
        kind === 'error' ? [220, 174.61] : [660];
      var gainValue = clamp(prefs.sound.volume, 0, 100) / 100 * 0.08;
      notes.forEach(function (freq, i) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        var t0 = audioCtx.currentTime + i * 0.11;
        gain.gain.setValueAtTime(gainValue, t0);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(t0);
        osc.stop(t0 + 0.18);
      });
      return true;
    } catch (e) { return false; }
  }

  /* ---------------------------------------------------------------- */
  /* Network (示意): seeded networks + connection state machine         */
  /* ---------------------------------------------------------------- */

  var NET_KEY = 'os2:network';
  var SEEDED_NETWORKS = [
    { ssid: 'WhiskyBoss-Home-5G', signal: 92, security: 'WPA3', band: '5 GHz', channel: 44 },
    { ssid: 'WhiskyBoss-Home-2.4G', signal: 85, security: 'WPA2', band: '2.4 GHz', channel: 6 },
    { ssid: 'Taipei-Free-WiFi', signal: 64, security: '開放', band: '2.4 GHz', channel: 1 },
    { ssid: 'WhiskyLab-Guest', signal: 71, security: 'WPA2', band: '5 GHz', channel: 149 },
    { ssid: 'NTUB-Campus', signal: 58, security: 'WPA2-Enterprise', band: '5 GHz', channel: 36 },
    { ssid: 'CoffeeShop_5F', signal: 47, security: 'WPA2', band: '2.4 GHz', channel: 11 },
    { ssid: 'xfinitywifi', signal: 33, security: '開放', band: '2.4 GHz', channel: 3 },
    { ssid: 'WhiskyBoss-Office', signal: 78, security: 'WPA3', band: '5 GHz', channel: 157 }
  ];
  function signalBars(signal) {
    signal = clamp(signal, 0, 100);
    if (signal >= 80) return 4;
    if (signal >= 60) return 3;
    if (signal >= 40) return 2;
    if (signal >= 20) return 1;
    return 0;
  }
  function signalLabel(signal) {
    var bars = signalBars(signal);
    return ['無訊號', '微弱', '普通', '良好', '極佳'][bars];
  }
  function defaultNetworkState() {
    return {
      wifiOn: true,
      airplaneMode: false,
      status: 'connected',
      currentSsid: 'WhiskyBoss-Home-5G',
      pendingSsid: null,
      known: { 'WhiskyBoss-Home-5G': { autoConnect: true, lastConnected: 0 } },
      usage: { down: 0, up: 0, sessionDown: 0, sessionUp: 0, resets: 0 },
      ip: '192.168.1.42',
      lastError: null,
      history: []
    };
  }
  function validateNetworkState(input) {
    var state = defaultNetworkState();
    if (!isObj(input)) return state;
    state.wifiOn = input.wifiOn !== false;
    state.airplaneMode = !!input.airplaneMode;
    var statuses = ['off', 'idle', 'connecting', 'connected', 'disconnecting', 'error'];
    state.status = statuses.indexOf(input.status) >= 0 ? input.status : 'idle';
    state.currentSsid = typeof input.currentSsid === 'string' ? input.currentSsid : null;
    state.pendingSsid = typeof input.pendingSsid === 'string' ? input.pendingSsid : null;
    if (isObj(input.known)) state.known = clone(input.known);
    if (isObj(input.usage)) {
      ['down', 'up', 'sessionDown', 'sessionUp', 'resets'].forEach(function (k) {
        state.usage[k] = Math.max(0, Number(input.usage[k]) || 0);
      });
    }
    state.ip = typeof input.ip === 'string' ? input.ip : null;
    state.lastError = typeof input.lastError === 'string' ? input.lastError : null;
    state.history = isArr(input.history) ? clone(input.history).slice(-50) : [];
    if (state.airplaneMode || !state.wifiOn) {
      state.status = 'off';
      state.currentSsid = null;
      state.pendingSsid = null;
    }
    if (state.status === 'connected' && !state.currentSsid) state.status = 'idle';
    return state;
  }
  function findNetwork(ssid, networks) {
    var list = networks || SEEDED_NETWORKS;
    for (var i = 0; i < list.length; i++) {
      if (list[i].ssid === ssid) return list[i];
    }
    return null;
  }
  function fakeIpFor(ssid) {
    var hsh = hashStr(ssid || 'none');
    return '192.168.' + (hsh % 8) + '.' + (20 + (hsh % 200));
  }
  function netLog(state, event, detail, now) {
    state.history.push({ time: now || Date.now(), event: event, detail: detail || '' });
    if (state.history.length > 50) state.history = state.history.slice(-50);
  }
  /* Pure-ish transition: takes a state, returns {state, ok, error}.
     The input state is not mutated. */
  function netTransition(inputState, action, opts) {
    opts = opts || {};
    var now = opts.now || Date.now();
    var state = validateNetworkState(clone(inputState || defaultNetworkState()));
    var type = isObj(action) ? action.type : action;
    var ssid = isObj(action) ? action.ssid : opts.ssid;
    function fail(error) {
      state.lastError = error;
      return { state: state, ok: false, error: error };
    }
    function ok() {
      state.lastError = null;
      return { state: state, ok: true, error: null };
    }
    switch (type) {
      case 'wifi-on':
        if (state.airplaneMode) return fail('飛航模式開啟中，無法開啟 Wi-Fi');
        state.wifiOn = true;
        if (state.status === 'off') state.status = 'idle';
        netLog(state, 'wifi-on', '', now);
        return ok();
      case 'wifi-off':
        state.wifiOn = false;
        state.status = 'off';
        state.currentSsid = null;
        state.pendingSsid = null;
        state.ip = null;
        netLog(state, 'wifi-off', '', now);
        return ok();
      case 'airplane-on':
        state.airplaneMode = true;
        state.status = 'off';
        state.currentSsid = null;
        state.pendingSsid = null;
        state.ip = null;
        netLog(state, 'airplane-on', '', now);
        return ok();
      case 'airplane-off':
        state.airplaneMode = false;
        state.status = state.wifiOn ? 'idle' : 'off';
        netLog(state, 'airplane-off', '', now);
        return ok();
      case 'connect': {
        if (state.airplaneMode) return fail('飛航模式開啟中');
        if (!state.wifiOn) return fail('Wi-Fi 已關閉');
        if (!ssid) return fail('未指定網路');
        var net = findNetwork(ssid, opts.networks);
        if (!net && !opts.allowUnknown) return fail('找不到網路：' + ssid);
        var security = net ? net.security : 'WPA2';
        var known = !!state.known[ssid];
        var password = isObj(action) ? action.password : opts.password;
        if (security !== '開放' && !known) {
          if (!password) return fail('此網路需要密碼');
          if (String(password).length < 8) return fail('密碼至少需要 8 個字元');
        }
        if (state.currentSsid === ssid && state.status === 'connected') {
          return fail('已連接到 ' + ssid);
        }
        state.status = 'connecting';
        state.pendingSsid = ssid;
        netLog(state, 'connecting', ssid, now);
        return ok();
      }
      case 'connect-success': {
        var target = ssid || state.pendingSsid;
        if (state.status !== 'connecting' || !target) {
          return fail('目前沒有進行中的連線');
        }
        state.status = 'connected';
        state.currentSsid = target;
        state.pendingSsid = null;
        state.ip = fakeIpFor(target);
        state.usage.sessionDown = 0;
        state.usage.sessionUp = 0;
        state.known[target] = {
          autoConnect: state.known[target] ? state.known[target].autoConnect !== false : true,
          lastConnected: now
        };
        netLog(state, 'connected', target, now);
        return ok();
      }
      case 'connect-fail':
        state.status = state.currentSsid ? 'connected' : 'error';
        netLog(state, 'connect-failed', state.pendingSsid || '', now);
        state.pendingSsid = null;
        return fail((isObj(action) && action.reason) || '連線失敗（示意）');
      case 'disconnect':
        if (state.status !== 'connected' && state.status !== 'connecting') {
          return fail('目前未連接到任何網路');
        }
        netLog(state, 'disconnected', state.currentSsid || state.pendingSsid || '', now);
        state.status = 'idle';
        state.currentSsid = null;
        state.pendingSsid = null;
        state.ip = null;
        return ok();
      case 'forget':
        if (!ssid || !state.known[ssid]) return fail('不是已知網路：' + ssid);
        delete state.known[ssid];
        if (state.currentSsid === ssid) {
          state.currentSsid = null;
          state.status = 'idle';
          state.ip = null;
        }
        netLog(state, 'forgot', ssid, now);
        return ok();
      case 'set-auto-connect':
        if (!ssid) return fail('未指定網路');
        if (!state.known[ssid]) state.known[ssid] = { lastConnected: 0 };
        state.known[ssid].autoConnect = !!(isObj(action) && action.value);
        return ok();
      case 'tick-usage': {
        if (state.status !== 'connected') return ok();
        var down = Math.max(0, Number(isObj(action) && action.down) || 0);
        var up = Math.max(0, Number(isObj(action) && action.up) || 0);
        state.usage.down += down;
        state.usage.up += up;
        state.usage.sessionDown += down;
        state.usage.sessionUp += up;
        return ok();
      }
      case 'reset-usage':
        state.usage = { down: 0, up: 0, sessionDown: 0, sessionUp: 0,
          resets: state.usage.resets + 1 };
        netLog(state, 'usage-reset', '', now);
        return ok();
      default:
        return fail('未知網路動作：' + type);
    }
  }
  var netCache = null;
  function getNetworkState() {
    if (netCache) return clone(netCache);
    netCache = validateNetworkState(sGet(NET_KEY, null));
    return clone(netCache);
  }
  function saveNetworkState(state) {
    netCache = validateNetworkState(state);
    sSet(NET_KEY, netCache);
    emit('os2:network', clone(netCache));
    return clone(netCache);
  }
  function netDo(action, opts) {
    var result = netTransition(getNetworkState(), action, opts);
    saveNetworkState(result.state);
    return result;
  }
  function scanNetworks(state, tick) {
    state = state || getNetworkState();
    if (!state.wifiOn || state.airplaneMode) return [];
    tick = tick || 0;
    return SEEDED_NETWORKS.map(function (net) {
      var wobble = Math.round(Math.sin((hashStr(net.ssid) % 360 + tick * 37) *
        Math.PI / 180) * 5);
      return {
        ssid: net.ssid,
        signal: clamp(net.signal + wobble, 5, 100),
        security: net.security,
        band: net.band,
        channel: net.channel,
        known: !!state.known[net.ssid],
        connected: state.currentSsid === net.ssid && state.status === 'connected'
      };
    }).sort(function (a, b) { return b.signal - a.signal; });
  }
  function networkSummary(state) {
    state = state || getNetworkState();
    if (state.airplaneMode) return '✈️ 飛航模式（示意）';
    if (!state.wifiOn) return 'Wi-Fi 已關閉';
    if (state.status === 'connected') return '已連接 ' + state.currentSsid + '（示意）';
    if (state.status === 'connecting') return '連接 ' + state.pendingSsid + ' 中…';
    if (state.status === 'error') return '連線錯誤：' + (state.lastError || '未知');
    return '未連接';
  }

  /* ---------------------------------------------------------------- */
  /* Keyboard shortcuts                                                 */
  /* ---------------------------------------------------------------- */

  var SHORTCUTS_KEY = 'os2:shortcuts';
  var SHORTCUT_ACTIONS = [
    { id: 'open-terminal', label: '開啟終端機', icon: '⌨️', def: 'Ctrl+Alt+T', apps: ['terminal'] },
    { id: 'open-files', label: '開啟檔案管理員', icon: '📁', def: 'Ctrl+Alt+F', apps: ['files'] },
    { id: 'open-control', label: '開啟控制台', icon: '🎛️', def: 'Ctrl+Alt+C', apps: ['os2-control', 'settings'] },
    { id: 'open-settings', label: '開啟設定', icon: '⚙️', def: 'Ctrl+Alt+S', apps: ['settings', 'os2-control'] },
    { id: 'lock-screen', label: '鎖定畫面', icon: '🔒', def: 'Ctrl+Alt+L', apps: [] },
    { id: 'open-widgets', label: '開啟小工具', icon: '🧩', def: 'Ctrl+Alt+W', apps: ['os2-widgets', 'widgets'] },
    { id: 'open-notifications', label: '開啟通知中心', icon: '🔔', def: 'Ctrl+Alt+N', apps: ['os2-notifications'] },
    { id: 'open-taskmgr', label: '開啟工作管理員', icon: '📊', def: 'Ctrl+Shift+Escape', apps: ['os2-taskmgr', 'sysmon'] },
    { id: 'open-screenshot', label: '開啟截圖工具', icon: '📸', def: 'Ctrl+Alt+P', apps: ['os2-screenshot'] },
    { id: 'open-clipboard', label: '開啟剪貼簿管理員', icon: '📋', def: 'Ctrl+Alt+V', apps: ['os2-clipboard'] },
    { id: 'open-backup', label: '開啟備份與還原', icon: '💾', def: 'Ctrl+Alt+B', apps: ['os2-backup'] },
    { id: 'open-calculator', label: '開啟計算機', icon: '🧮', def: 'Ctrl+Alt+K', apps: ['calculator'] },
    { id: 'open-editor', label: '開啟編輯器', icon: '📝', def: 'Ctrl+Alt+E', apps: ['editor'] },
    { id: 'open-paint', label: '開啟小畫家', icon: '🎨', def: 'Ctrl+Alt+D', apps: ['paint'] },
    { id: 'open-music', label: '開啟音樂', icon: '🎵', def: 'Ctrl+Alt+M', apps: ['music'] },
    { id: 'open-sysmon', label: '開啟系統監視器', icon: '📈', def: 'Ctrl+Alt+Y', apps: ['sysmon', 'os2-taskmgr'] },
    { id: 'open-about', label: '關於本機', icon: 'ℹ️', def: 'Ctrl+Alt+A', apps: ['about'] },
    { id: 'close-window', label: '關閉目前視窗', icon: '✕', def: 'Alt+F4', apps: [] },
    { id: 'focus-next', label: '切換到下一個視窗', icon: '🔀', def: 'Alt+Tab', apps: [] },
    { id: 'minimize-all', label: '最小化全部視窗', icon: '🗕', def: 'Ctrl+Alt+H', apps: [] },
    { id: 'show-desktop', label: '顯示桌面', icon: '🖥️', def: 'Meta+D', apps: [] },
    { id: 'toggle-dnd', label: '切換勿擾模式', icon: '🌙', def: 'Ctrl+Alt+Q', apps: [] },
    { id: 'toggle-mute', label: '切換靜音', icon: '🔇', def: 'Ctrl+Alt+U', apps: [] },
    { id: 'sleep-now', label: '立即睡眠（示意）', icon: '💤', def: 'Ctrl+Alt+Z', apps: [] }
  ];
  var ACTION_BY_ID = {};
  SHORTCUT_ACTIONS.forEach(function (a) { ACTION_BY_ID[a.id] = a; });
  var RESERVED_COMBOS = {
    'Ctrl+W': '瀏覽器關閉分頁', 'Ctrl+T': '瀏覽器新分頁', 'Ctrl+N': '瀏覽器新視窗',
    'Ctrl+R': '瀏覽器重新整理', 'Ctrl+Tab': '瀏覽器切換分頁',
    'Meta+L': '作業系統鎖定', 'Ctrl+Shift+Delete': '瀏覽器清除資料'
  };
  var KEY_ALIASES = {
    esc: 'Escape', escape: 'Escape', space: 'Space', ' ': 'Space',
    spacebar: 'Space', enter: 'Enter', return: 'Enter', tab: 'Tab',
    backspace: 'Backspace', delete: 'Delete', del: 'Delete',
    insert: 'Insert', ins: 'Insert', home: 'Home', end: 'End',
    pageup: 'PageUp', pagedown: 'PageDown', pgup: 'PageUp', pgdn: 'PageDown',
    arrowup: 'ArrowUp', up: 'ArrowUp', arrowdown: 'ArrowDown', down: 'ArrowDown',
    arrowleft: 'ArrowLeft', left: 'ArrowLeft', arrowright: 'ArrowRight',
    right: 'ArrowRight', plus: '+', minus: '-', comma: ',', period: '.',
    slash: '/', backslash: '\\', semicolon: ';', quote: "'",
    bracketleft: '[', bracketright: ']', backquote: '`'
  };
  function normalizeKeyName(key) {
    if (key == null) return null;
    var raw = String(key);
    if (raw === ' ') return 'Space';
    var lower = raw.toLowerCase();
    if (KEY_ALIASES[lower]) return KEY_ALIASES[lower];
    if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return lower.toUpperCase();
    if (raw.length === 1) return raw.toUpperCase();
    if (/^[a-z][a-z0-9]*$/i.test(raw)) {
      return raw.charAt(0).toUpperCase() + raw.slice(1);
    }
    return raw;
  }
  function isModifierKey(key) {
    var k = String(key || '').toLowerCase();
    return ['control', 'ctrl', 'alt', 'shift', 'meta', 'cmd', 'command',
      'win', 'super', 'option'].indexOf(k) >= 0;
  }
  function parseComboDetailed(str) {
    if (typeof str !== 'string' || !trim(str)) {
      return { ok: false, error: '組合鍵不可為空', combo: null };
    }
    var parts = str.split('+').map(trim).filter(function (p) { return p.length > 0; });
    if (str.indexOf('++') >= 0) parts.push('+');
    if (!parts.length) return { ok: false, error: '組合鍵不可為空', combo: null };
    var combo = { ctrl: false, alt: false, shift: false, meta: false, key: null };
    for (var i = 0; i < parts.length; i++) {
      var lower = parts[i].toLowerCase();
      if (lower === 'ctrl' || lower === 'control') combo.ctrl = true;
      else if (lower === 'alt' || lower === 'option') combo.alt = true;
      else if (lower === 'shift') combo.shift = true;
      else if (['meta', 'cmd', 'command', 'win', 'super'].indexOf(lower) >= 0) combo.meta = true;
      else if (combo.key) {
        return { ok: false, error: '只能有一個主鍵：' + combo.key + ' 與 ' + parts[i], combo: null };
      } else {
        combo.key = normalizeKeyName(parts[i]);
      }
    }
    if (!combo.key) return { ok: false, error: '缺少主鍵（只有修飾鍵）', combo: null };
    combo.combo = formatCombo(combo);
    return { ok: true, error: null, combo: combo };
  }
  function parseCombo(str) {
    var res = parseComboDetailed(str);
    return res.ok ? res.combo : null;
  }
  function formatCombo(combo) {
    if (!combo || !combo.key) return '';
    var parts = [];
    if (combo.ctrl) parts.push('Ctrl');
    if (combo.alt) parts.push('Alt');
    if (combo.shift) parts.push('Shift');
    if (combo.meta) parts.push('Meta');
    parts.push(normalizeKeyName(combo.key));
    return parts.join('+');
  }
  function comboFromEvent(ev) {
    if (!ev || isModifierKey(ev.key)) return null;
    var key = normalizeKeyName(ev.key);
    if (!key) return null;
    var combo = {
      ctrl: !!ev.ctrlKey, alt: !!ev.altKey,
      shift: !!ev.shiftKey, meta: !!ev.metaKey, key: key
    };
    combo.combo = formatCombo(combo);
    return combo;
  }
  function combosEqual(a, b) {
    var ca = typeof a === 'string' ? parseCombo(a) : a;
    var cb = typeof b === 'string' ? parseCombo(b) : b;
    if (!ca || !cb) return false;
    return formatCombo(ca) === formatCombo(cb);
  }
  function defaultBindings() {
    var out = {};
    SHORTCUT_ACTIONS.forEach(function (a) { out[a.id] = a.def; });
    return out;
  }
  function validateBindings(bindings) {
    var errors = [];
    var warnings = [];
    var normalized = {};
    if (!isObj(bindings)) {
      return { ok: false, bindings: defaultBindings(),
        errors: ['快捷鍵設定必須是物件'], warnings: warnings, conflicts: [] };
    }
    Object.keys(bindings).forEach(function (actionId) {
      if (!ACTION_BY_ID[actionId]) {
        warnings.push('忽略未知動作：' + actionId);
        return;
      }
      var value = bindings[actionId];
      if (value === null || value === '') { normalized[actionId] = null; return; }
      var parsed = parseComboDetailed(value);
      if (!parsed.ok) {
        errors.push(ACTION_BY_ID[actionId].label + '：' + parsed.error);
        normalized[actionId] = ACTION_BY_ID[actionId].def;
        return;
      }
      normalized[actionId] = parsed.combo.combo;
      if (RESERVED_COMBOS[parsed.combo.combo]) {
        warnings.push(parsed.combo.combo + ' 可能與「' +
          RESERVED_COMBOS[parsed.combo.combo] + '」衝突');
      }
      if (!parsed.combo.ctrl && !parsed.combo.alt && !parsed.combo.meta &&
          parsed.combo.key.length === 1) {
        warnings.push(parsed.combo.combo + ' 是單一字元鍵，輸入文字時容易誤觸');
      }
    });
    SHORTCUT_ACTIONS.forEach(function (a) {
      if (!Object.prototype.hasOwnProperty.call(normalized, a.id)) {
        normalized[a.id] = a.def;
      }
    });
    var conflicts = findConflicts(normalized);
    conflicts.forEach(function (c) {
      errors.push('衝突：' + c.combo + ' 同時綁定 ' +
        c.actions.map(function (id) { return ACTION_BY_ID[id].label; }).join('、'));
    });
    return {
      ok: errors.length === 0, bindings: normalized,
      errors: errors, warnings: warnings, conflicts: conflicts
    };
  }
  function findConflicts(bindings) {
    var byCombo = {};
    Object.keys(bindings || {}).forEach(function (actionId) {
      var value = bindings[actionId];
      if (!value) return;
      var parsed = parseCombo(value);
      if (!parsed) return;
      var key = parsed.combo;
      if (!byCombo[key]) byCombo[key] = [];
      byCombo[key].push(actionId);
    });
    return Object.keys(byCombo)
      .filter(function (combo) { return byCombo[combo].length > 1; })
      .map(function (combo) { return { combo: combo, actions: byCombo[combo] }; })
      .sort(function (a, b) { return a.combo < b.combo ? -1 : 1; });
  }
  var bindingsCache = null;
  function getBindings() {
    if (bindingsCache) return clone(bindingsCache);
    bindingsCache = validateBindings(sGet(SHORTCUTS_KEY, null) || {}).bindings;
    return clone(bindingsCache);
  }
  function saveBindings(bindings) {
    var checked = validateBindings(bindings);
    bindingsCache = checked.bindings;
    sSet(SHORTCUTS_KEY, bindingsCache);
    emit('os2:shortcuts', clone(bindingsCache));
    return checked;
  }
  function setBinding(actionId, comboStr) {
    if (!ACTION_BY_ID[actionId]) return { ok: false, error: '未知動作：' + actionId };
    var bindings = getBindings();
    if (comboStr === null || comboStr === '') {
      bindings[actionId] = null;
      var cleared = saveBindings(bindings);
      return { ok: true, bindings: cleared.bindings, conflicts: cleared.conflicts };
    }
    var parsed = parseComboDetailed(comboStr);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    var conflicts = [];
    Object.keys(bindings).forEach(function (id) {
      if (id !== actionId && bindings[id] === parsed.combo.combo) conflicts.push(id);
    });
    bindings[actionId] = parsed.combo.combo;
    var saved = saveBindings(bindings);
    return {
      ok: conflicts.length === 0, combo: parsed.combo.combo,
      conflicts: conflicts, bindings: saved.bindings,
      error: conflicts.length ? '與「' +
        conflicts.map(function (id) { return ACTION_BY_ID[id].label; }).join('、') +
        '」衝突' : null
    };
  }
  function resetBindings() {
    bindingsCache = defaultBindings();
    sSet(SHORTCUTS_KEY, bindingsCache);
    emit('os2:shortcuts', clone(bindingsCache));
    return clone(bindingsCache);
  }
  function matchEvent(ev, bindings) {
    var combo = comboFromEvent(ev);
    if (!combo) return null;
    var map = bindings || getBindings();
    var ids = Object.keys(map);
    for (var i = 0; i < ids.length; i++) {
      if (map[ids[i]] && combosEqual(map[ids[i]], combo)) return ids[i];
    }
    return null;
  }
  function searchActions(query) {
    var q = trim(query).toLowerCase();
    if (!q) return SHORTCUT_ACTIONS.slice();
    return SHORTCUT_ACTIONS.filter(function (a) {
      return a.label.toLowerCase().indexOf(q) >= 0 ||
        a.id.indexOf(q) >= 0 || a.def.toLowerCase().indexOf(q) >= 0;
    });
  }

  /* ---------------------------------------------------------------- */
  /* Window tracking (bus + defensive wm probing)                       */
  /* ---------------------------------------------------------------- */

  var trackedWindows = [];
  var focusedWinId = null;
  function winTitle(win) {
    if (!win) return '視窗';
    if (win.title) return String(win.title);
    try {
      if (win.titleEl && win.titleEl.textContent) return win.titleEl.textContent;
    } catch (e) { /* ignore */ }
    var app = win.appId && KOS.apps ? KOS.apps[win.appId] : null;
    return app ? app.name : (win.appId || '視窗');
  }
  function winIcon(win) {
    if (!win) return '🪟';
    if (win.icon) return String(win.icon);
    try {
      if (win.iconEl && win.iconEl.textContent) return win.iconEl.textContent;
    } catch (e) { /* ignore */ }
    var app = win.appId && KOS.apps ? KOS.apps[win.appId] : null;
    return app && app.icon ? app.icon : '🪟';
  }
  function winRect(win) {
    try {
      if (win && typeof win.rect === 'function') {
        var r = win.rect();
        if (r && isFinite(r.w)) return { x: r.x || 0, y: r.y || 0, w: r.w, h: r.h };
      }
    } catch (e) { /* ignore */ }
    try {
      if (win && win.el && win.el.getBoundingClientRect) {
        var b = win.el.getBoundingClientRect();
        return { x: b.left, y: b.top, w: b.width, h: b.height };
      }
    } catch (e2) { /* ignore */ }
    return { x: 80, y: 60, w: 640, h: 420 };
  }
  function trackWindow(win) {
    if (!win || trackedWindows.indexOf(win) >= 0) return;
    trackedWindows.push(win);
  }
  function untrackWindow(win) {
    var i = trackedWindows.indexOf(win);
    if (i >= 0) trackedWindows.splice(i, 1);
  }
  function listWindows() {
    var wins = null;
    try {
      if (KOS.wm) {
        if (typeof KOS.wm.windows === 'function') wins = KOS.wm.windows();
        else if (isArr(KOS.wm.windows)) wins = KOS.wm.windows.slice();
        else if (typeof KOS.wm.list === 'function') wins = KOS.wm.list();
      }
    } catch (e) { wins = null; }
    if (!isArr(wins)) wins = trackedWindows.slice();
    return wins.filter(function (w) { return w && !w._closed; });
  }
  function focusedWindow() {
    try {
      if (KOS.wm && typeof KOS.wm.focused === 'function') {
        var w = KOS.wm.focused();
        if (w) return w;
      }
    } catch (e) { /* ignore */ }
    var wins = listWindows();
    for (var i = 0; i < wins.length; i++) {
      if (wins[i].id === focusedWinId) return wins[i];
    }
    return wins.length ? wins[wins.length - 1] : null;
  }

  /* ---------------------------------------------------------------- */
  /* Shortcut action dispatch + lock / sleep                            */
  /* ---------------------------------------------------------------- */

  var sleepOverlay = null;
  function showSleepScreen() {
    if (!inBrowser()) return false;
    if (sleepOverlay) return true;
    sleepOverlay = h('div',
      'position:fixed;inset:0;background:#000;color:#9db4d8;z-index:2147483500;' +
      'display:flex;flex-direction:column;align-items:center;justify-content:center;' +
      'gap:10px;cursor:pointer;font-size:15px;', null, document.body);
    h('div', 'font-size:54px;', '💤', sleepOverlay);
    h('div', '', 'WhiskyBoss OS 睡眠中（示意）', sleepOverlay);
    h('div', MUTED, '點按任意處或按任意鍵喚醒', sleepOverlay);
    function wake() {
      if (sleepOverlay) { sleepOverlay.remove(); sleepOverlay = null; }
      document.removeEventListener('keydown', wake, true);
      emit('os2:wake', {});
      announce('系統已喚醒');
    }
    sleepOverlay.addEventListener('click', wake);
    setTimeout(function () {
      document.addEventListener('keydown', wake, true);
    }, 350);
    emit('os2:sleep', {});
    return true;
  }
  function lockScreen() {
    var locked = false;
    try {
      if (KOS.os2 && KOS.os2.users && typeof KOS.os2.users.lock === 'function') {
        KOS.os2.users.lock();
        locked = true;
      } else if (typeof KOS.lock === 'function') {
        KOS.lock();
        locked = true;
      }
    } catch (e) { /* ignore */ }
    emit('os2:lock', {});
    if (!locked) {
      notify('畫面已鎖定（示意）', '使用者模組未提供鎖定畫面，這是示意通知。', '🔒');
      showSleepScreen();
    }
    return locked;
  }
  function dispatchAction(actionId) {
    var action = ACTION_BY_ID[actionId];
    if (!action) return { ok: false, error: '未知動作：' + actionId };
    emit('os2:shortcut', { action: actionId });
    if (action.apps && action.apps.length) {
      var target = null;
      for (var i = 0; i < action.apps.length; i++) {
        if (appExists(action.apps[i])) { target = action.apps[i]; break; }
      }
      target = target || action.apps[0];
      openApp(target);
      return { ok: true, action: actionId, app: target };
    }
    switch (actionId) {
      case 'lock-screen':
        lockScreen();
        return { ok: true, action: actionId };
      case 'close-window': {
        var win = focusedWindow();
        if (win && win.close) win.close();
        return { ok: !!win, action: actionId };
      }
      case 'focus-next':
        try {
          if (KOS.wm && KOS.wm.focusNext) KOS.wm.focusNext();
        } catch (e) { /* ignore */ }
        return { ok: true, action: actionId };
      case 'minimize-all':
      case 'show-desktop':
        listWindows().forEach(function (w) {
          try { if (w.minimize) w.minimize(); } catch (e) { /* ignore */ }
        });
        return { ok: true, action: actionId };
      case 'toggle-dnd': {
        var dnd = getDnd();
        dnd.enabled = !dnd.enabled;
        saveDnd(dnd);
        notify('勿擾模式' + (dnd.enabled ? '已開啟' : '已關閉'),
          dnd.enabled ? '通知將靜默封存，不彈出提示。' : '通知恢復彈出提示。', '🌙');
        return { ok: true, action: actionId, dnd: dnd.enabled };
      }
      case 'toggle-mute': {
        var prefs = getPrefs();
        setPref('sound.mute', !prefs.sound.mute);
        return { ok: true, action: actionId, mute: !prefs.sound.mute };
      }
      case 'sleep-now':
        showSleepScreen();
        return { ok: true, action: actionId };
      default:
        return { ok: false, error: '動作未實作：' + actionId };
    }
  }
  function isEditableTarget(target) {
    if (!target) return false;
    var tag = String(target.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' ||
      target.isContentEditable === true;
  }
  function handleGlobalKeydown(ev) {
    if (!ev || ev.defaultPrevented) return null;
    if (sleepOverlay) return null;
    var actionId = matchEvent(ev);
    if (!actionId) return null;
    var combo = comboFromEvent(ev);
    if (isEditableTarget(ev.target) && combo &&
        !combo.ctrl && !combo.alt && !combo.meta) {
      return null;
    }
    if (ev.preventDefault) ev.preventDefault();
    dispatchAction(actionId);
    return actionId;
  }

  /* ---------------------------------------------------------------- */
  /* Notification center: archive, grouping, search, stats, DND         */
  /* ---------------------------------------------------------------- */

  var NOTIF_KEY = 'os2:notifArchive';
  var DND_KEY = 'os2:dnd';
  var APP_GUESS_RULES = [
    { app: '終端機', icon: '⌨️', words: ['terminal', '終端', 'shell', '指令'] },
    { app: '檔案管理員', icon: '📁', words: ['檔案', 'file', '資料夾', '下載'] },
    { app: '備份與還原', icon: '💾', words: ['備份', '還原', 'backup', 'restore'] },
    { app: '截圖工具', icon: '📸', words: ['截圖', 'screenshot'] },
    { app: '剪貼簿', icon: '📋', words: ['剪貼簿', 'clipboard', '複製'] },
    { app: '工作管理員', icon: '📊', words: ['工作管理員', '程序', 'task'] },
    { app: '控制台', icon: '🎛️', words: ['控制台', '設定', '偏好', '網路', 'wi-fi', 'wifi'] },
    { app: '鎖定畫面', icon: '🔒', words: ['鎖定', '登入', 'lock', 'login'] },
    { app: '音樂', icon: '🎵', words: ['音樂', 'music', '播放'] },
    { app: '系統', icon: '🖥️', words: ['系統', 'kavalan', '更新', '開機'] }
  ];
  function guessApp(note) {
    if (!note) return '系統';
    if (note.app) return String(note.app);
    var text = ((note.title || '') + ' ' + (note.body || '')).toLowerCase();
    for (var i = 0; i < APP_GUESS_RULES.length; i++) {
      var rule = APP_GUESS_RULES[i];
      if (note.icon && note.icon === rule.icon) return rule.app;
      for (var j = 0; j < rule.words.length; j++) {
        if (text.indexOf(rule.words[j]) >= 0) return rule.app;
      }
    }
    return '其他';
  }
  function normalizeNotification(note, now) {
    if (!isObj(note)) return null;
    var time = Number(note.time);
    if (!isFinite(time) || time <= 0) time = now || Date.now();
    var out = {
      id: note.id != null ? note.id : uid('notif'),
      title: String(note.title == null ? '' : note.title),
      body: String(note.body == null ? '' : note.body),
      icon: String(note.icon || '🔔'),
      time: time,
      read: !!note.read
    };
    out.app = guessApp({ app: note.app, title: out.title, body: out.body, icon: out.icon });
    return out;
  }
  function mergeNotifications(live, archive) {
    var byId = {};
    var out = [];
    (archive || []).concat(live || []).forEach(function (raw) {
      var note = normalizeNotification(raw);
      if (!note) return;
      var key = String(note.id);
      if (byId[key]) {
        byId[key].read = byId[key].read || note.read;
        return;
      }
      byId[key] = note;
      out.push(note);
    });
    out.sort(function (a, b) { return b.time - a.time; });
    return out;
  }
  var notifCache = null;
  function getArchive() {
    if (notifCache) return clone(notifCache);
    var raw = sGet(NOTIF_KEY, []);
    notifCache = mergeNotifications([], isArr(raw) ? raw : []);
    return clone(notifCache);
  }
  function saveArchive(list) {
    notifCache = mergeNotifications([], list).slice(0, 500);
    sSet(NOTIF_KEY, notifCache);
    emit('os2:notifications', { count: notifCache.length });
    return clone(notifCache);
  }
  function archiveNotification(note) {
    var normalized = normalizeNotification(note);
    if (!normalized) return null;
    if (!getPrefs().privacy.notificationArchive) return normalized;
    var list = getArchive();
    var exists = list.some(function (n) { return String(n.id) === String(normalized.id); });
    if (!exists) {
      list.unshift(normalized);
      saveArchive(list);
    }
    return normalized;
  }
  function allNotifications() {
    var live = isArr(KOS.notifications) ? KOS.notifications : [];
    return mergeNotifications(live, getArchive());
  }
  function markNotifRead(id) {
    var changed = 0;
    var list = getArchive().map(function (n) {
      if ((id == null || String(n.id) === String(id)) && !n.read) {
        n.read = true;
        changed++;
      }
      return n;
    });
    if (changed) saveArchive(list);
    try {
      if (KOS.markNotificationsRead) KOS.markNotificationsRead(id);
    } catch (e) { /* ignore */ }
    return changed;
  }
  function clearNotifications(onlyRead) {
    var before = getArchive();
    var kept = onlyRead ? before.filter(function (n) { return !n.read; }) : [];
    saveArchive(kept);
    if (!onlyRead) {
      try { if (KOS.clearNotifications) KOS.clearNotifications(); } catch (e) { /* ignore */ }
    }
    return before.length - kept.length;
  }
  function removeNotification(id) {
    var before = getArchive();
    var kept = before.filter(function (n) { return String(n.id) !== String(id); });
    saveArchive(kept);
    try { if (KOS.removeNotification) KOS.removeNotification(id); } catch (e) { /* ignore */ }
    return before.length - kept.length;
  }
  function searchNotifications(list, query, opts) {
    opts = opts || {};
    var q = trim(query).toLowerCase();
    return (list || []).filter(function (n) {
      if (opts.unreadOnly && n.read) return false;
      if (opts.app && n.app !== opts.app) return false;
      if (!q) return true;
      return (n.title + ' ' + n.body + ' ' + n.app).toLowerCase().indexOf(q) >= 0;
    });
  }
  function dayLabel(ts, now) {
    now = now || Date.now();
    var key = dayKey(ts);
    if (key === dayKey(now)) return '今天';
    if (key === dayKey(now - 86400000)) return '昨天';
    var d = new Date(ts);
    var weekdays = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
    return (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日（' +
      weekdays[d.getDay()] + '）';
  }
  function groupNotificationsByDay(list, now) {
    var groups = [];
    var byKey = {};
    mergeNotifications(list, []).forEach(function (n) {
      var key = dayKey(n.time);
      if (!byKey[key]) {
        byKey[key] = { key: key, label: dayLabel(n.time, now), items: [], unread: 0 };
        groups.push(byKey[key]);
      }
      byKey[key].items.push(n);
      if (!n.read) byKey[key].unread++;
    });
    groups.sort(function (a, b) { return a.key < b.key ? 1 : -1; });
    return groups;
  }
  function groupNotificationsByApp(list) {
    var byApp = {};
    (list || []).forEach(function (n) {
      var app = n.app || guessApp(n);
      if (!byApp[app]) byApp[app] = { app: app, items: [], unread: 0, latest: 0 };
      byApp[app].items.push(n);
      if (!n.read) byApp[app].unread++;
      if (n.time > byApp[app].latest) byApp[app].latest = n.time;
    });
    return Object.keys(byApp).map(function (k) { return byApp[k]; })
      .sort(function (a, b) { return b.latest - a.latest; });
  }
  function notificationStats(list, now) {
    now = now || Date.now();
    var items = mergeNotifications(list, []);
    var byHour = [];
    var byDay = [];
    var i;
    for (i = 0; i < 24; i++) byHour.push(0);
    for (i = 6; i >= 0; i--) {
      byDay.push({ key: dayKey(now - i * 86400000), label: dayLabel(now - i * 86400000, now), count: 0 });
    }
    var today = 0, unread = 0;
    items.forEach(function (n) {
      var d = new Date(n.time);
      byHour[d.getHours()]++;
      if (dayKey(n.time) === dayKey(now)) today++;
      if (!n.read) unread++;
      byDay.forEach(function (bucket) {
        if (bucket.key === dayKey(n.time)) bucket.count++;
      });
    });
    var busiestHour = 0;
    for (i = 1; i < 24; i++) if (byHour[i] > byHour[busiestHour]) busiestHour = i;
    return {
      total: items.length, today: today, unread: unread,
      byHour: byHour, byDay: byDay,
      byApp: groupNotificationsByApp(items).map(function (g) {
        return { app: g.app, count: g.items.length, unread: g.unread };
      }),
      busiestHour: items.length ? busiestHour : null
    };
  }

  /* Do-not-disturb. */
  function defaultDnd() {
    return {
      enabled: false, scheduleEnabled: false,
      start: '22:00', end: '07:00',
      days: [0, 1, 2, 3, 4, 5, 6],
      allowPriority: true
    };
  }
  function parseTimeOfDay(str) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(trim(str));
    if (!m) return null;
    var hh = Number(m[1]), mm = Number(m[2]);
    if (hh > 23 || mm > 59) return null;
    return hh * 60 + mm;
  }
  function validateDnd(input) {
    var dnd = defaultDnd();
    if (!isObj(input)) return dnd;
    dnd.enabled = !!input.enabled;
    dnd.scheduleEnabled = !!input.scheduleEnabled;
    if (parseTimeOfDay(input.start) != null) dnd.start = input.start;
    if (parseTimeOfDay(input.end) != null) dnd.end = input.end;
    if (isArr(input.days)) {
      dnd.days = input.days.filter(function (d) {
        return Number.isInteger(d) && d >= 0 && d <= 6;
      });
    }
    dnd.allowPriority = input.allowPriority !== false;
    return dnd;
  }
  var dndCache = null;
  function getDnd() {
    if (dndCache) return clone(dndCache);
    dndCache = validateDnd(sGet(DND_KEY, null));
    return clone(dndCache);
  }
  function saveDnd(dnd) {
    dndCache = validateDnd(dnd);
    sSet(DND_KEY, dndCache);
    emit('os2:dnd', clone(dndCache));
    return clone(dndCache);
  }
  function evaluateDnd(dndIn, dateIn) {
    var dnd = validateDnd(dndIn || getDnd());
    var date = dateIn ? new Date(dateIn) : new Date();
    if (dnd.enabled) return { active: true, reason: 'manual', dnd: dnd };
    if (!dnd.scheduleEnabled) return { active: false, reason: 'off', dnd: dnd };
    var start = parseTimeOfDay(dnd.start);
    var end = parseTimeOfDay(dnd.end);
    if (start == null || end == null || start === end) {
      return { active: false, reason: 'invalid-schedule', dnd: dnd };
    }
    var minutes = date.getHours() * 60 + date.getMinutes();
    var day = date.getDay();
    var active = false;
    if (start < end) {
      active = minutes >= start && minutes < end && dnd.days.indexOf(day) >= 0;
    } else {
      /* Overnight window: evening part belongs to today, early-morning
         part belongs to yesterday's schedule entry. */
      var prevDay = (day + 6) % 7;
      active = (minutes >= start && dnd.days.indexOf(day) >= 0) ||
        (minutes < end && dnd.days.indexOf(prevDay) >= 0);
    }
    return { active: active, reason: active ? 'schedule' : 'outside-schedule', dnd: dnd };
  }
  function isDndActive(date) {
    return evaluateDnd(getDnd(), date).active;
  }
  function shouldSuppressToast(note, date) {
    var result = evaluateDnd(getDnd(), date);
    if (!result.active) return false;
    if (result.dnd.allowPriority && note &&
        (note.priority === 'high' || note.icon === '🚨')) return false;
    return true;
  }

/* ---------------------------------------------------------------- */
/* Clipboard manager + snippets */
/* ---------------------------------------------------------------- */

var CLIP_KEY = 'os2:clipboard';
var SNIPPET_KEY = 'os2:snippets';
var CLIP_MAX = 100;
var CLIP_TYPES = {
text: { label: '文字', icon: '📝'},
url: { label: '連結', icon: '🔗'},
color: { label: '顏色', icon: '🎨'},
code: { label: '程式碼', icon: '💻'},
email: { label: '電子郵件', icon: '✉️'},
path: { label: '路徑', icon: '📁'},
number: { label: '數字', icon: '🔢'}
};
function detectClipType(text) {
var t = trim(text);
if (!t) return 'text';
if (/^https?:\/\/[^\s]+$/i.test(t) || /^www\.[^\s]+\.[a-z]{2,}/i.test(t)) return 'url';
if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(t)) return 'email';
if (/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(t)) return 'color';
if (/^(?:rgb|rgba|hsl|hsla)\([^)]+\)$/i.test(t)) return 'color';
if (/^-?\d+(?:\.\d+)?$/.test(t)) return 'number';
if (/^(?:\/|~\/|[a-z]:\\)[^\s]*$/i.test(t) && t.indexOf('/') >= 0) return 'path';
var codeSignals = 0;
if (/[{};]/.test(t)) codeSignals++;
if (/\b(?:function|const|let|var|return|import|export|class|def|if|for|while)\b/.test(t)) codeSignals++;
if (/=>|===|!==|&&|\|\||::|->/.test(t)) codeSignals++;
if (/^\s*(?:\/\/|#include|<\/?[a-z]+>)/m.test(t)) codeSignals++;
if (/\n\s{2,}\S/.test(t)) codeSignals++;
if (/[a-zA-Z_$][\w$]*\([^)]*\)\s*[{;]/.test(t)) codeSignals++;
if (codeSignals >= 2) return 'code';
return 'text';
}
function clipPreview(text, maxLen) {
var flat = String(text == null? '': text).replace(/\s+/g, ' ').trim();
maxLen = maxLen || 120;
return flat.length > maxLen? flat.slice(0, maxLen - 1) + '…': flat;
}
function textStats(text) {
var t = String(text == null? '': text);
return {
chars: t.length,
bytes: byteLen(t),
lines: t? t.split('\n').length: 0,
words: trim(t)? trim(t).split(/\s+/).length: 0
};
}
function normalizeClipEntry(entry, now) {
if (typeof entry === 'string') entry = { text: entry};
if (!isObj(entry) || typeof entry.text!== 'string' ||!trim(entry.text)) return null;
var time = Number(entry.time);
return {
id: entry.id!= null? entry.id: uid('clip'),
text: entry.text,
type: CLIP_TYPES[entry.type]? entry.type: detectClipType(entry.text),
pinned:!!entry.pinned,
time: isFinite(time) && time > 0? time: (now || Date.now()),
source: entry.source? String(entry.source): '手動',
uses: Math.max(0, Number(entry.uses) || 0)
};
}
function addToClipHistory(list, entry, opts) {
opts = opts || {};
var max = opts.max || CLIP_MAX;
var normalized = normalizeClipEntry(entry, opts.now);
var items = (list || []).map(function (e) { return normalizeClipEntry(e);})
.filter(Boolean);
if (!normalized) return { list: items, added: false, entry: null, deduped: false};
var existing = null;
items = items.filter(function (e) {
if (e.text === normalized.text) { existing = e; return false;}
return true;
});
if (existing) {
normalized.id = existing.id;
normalized.pinned = existing.pinned || normalized.pinned;
normalized.uses = existing.uses;
}
items.unshift(normalized);
/* Pinned entries survive the cap; unpinned are trimmed oldest-first. */
var pinned = items.filter(function (e) { return e.pinned;});
var unpinned = items.filter(function (e) { return!e.pinned;});
var room = Math.max(0, max - pinned.length);
var kept = pinned.concat(unpinned.slice(0, room));
kept.sort(function (a, b) {
if (a.pinned!== b.pinned) return a.pinned? -1: 1;
return b.time - a.time;
});
return { list: kept, added: true, entry: normalized, deduped:!!existing};
}
var clipCache = null;
function getClipboard() {
if (clipCache) return clone(clipCache);
var raw = sGet(CLIP_KEY, []);
clipCache = (isArr(raw)? raw: []).map(function (e) {
return normalizeClipEntry(e);
}).filter(Boolean);
return clone(clipCache);
}
function saveClipboard(list) {
clipCache = (list || []).map(function (e) { return normalizeClipEntry(e);})
.filter(Boolean).slice(0, CLIP_MAX + 50);
sSet(CLIP_KEY, clipCache);
emit('os2:clipboard', { count: clipCache.length});
return clone(clipCache);
}
function addClip(text, source) {
if (!getPrefs().privacy.clipboardHistory && source!== '手動') {
return { added: false, reason: 'disabled'};
}
var result = addToClipHistory(getClipboard(),
{ text: text, source: source || '手動'});
if (result.added) saveClipboard(result.list);
return result;
}
function toggleClipPin(id) {
var list = getClipboard();
var found = null;
list.forEach(function (e) {
if (String(e.id) === String(id)) { e.pinned =!e.pinned; found = e;}
});
if (found) saveClipboard(list);
return found;
}
function removeClip(id) {
var before = getClipboard();
var kept = before.filter(function (e) { return String(e.id)!== String(id);});
saveClipboard(kept);
return before.length - kept.length;
}
function clearClipboard(keepPinned) {
var before = getClipboard();
var kept = keepPinned? before.filter(function (e) { return e.pinned;}): [];
saveClipboard(kept);
return before.length - kept.length;
}
function searchClipboard(list, query, type) {
var q = trim(query).toLowerCase();
return (list || []).filter(function (e) {
if (type && type!== 'all' && e.type!== type) return false;
if (!q) return true;
return e.text.toLowerCase().indexOf(q) >= 0 ||
(CLIP_TYPES[e.type] && CLIP_TYPES[e.type].label.indexOf(q) >= 0);
});
}
function clipboardStats(list) {
var items = list || getClipboard();
var byType = {};
Object.keys(CLIP_TYPES).forEach(function (t) { byType[t] = 0;});
var pinned = 0, bytes = 0;
items.forEach(function (e) {
if (byType[e.type]!= null) byType[e.type]++;
if (e.pinned) pinned++;
bytes += byteLen(e.text);
});
return { total: items.length, pinned: pinned, bytes: bytes, byType: byType};
}
function copyText(text) {
if (!inBrowser()) return Promise.resolve(false);
try {
if (navigator && navigator.clipboard && navigator.clipboard.writeText) {
return navigator.clipboard.writeText(String(text)).then(
function () { return true;},
function () { return copyTextFallback(text);});
}
} catch (e) { /* fall through */}
return Promise.resolve(copyTextFallback(text));
}
function copyTextFallback(text) {
try {
var ta = document.createElement('textarea');
ta.value = String(text);
ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
document.body.appendChild(ta);
ta.select();
var ok = document.execCommand && document.execCommand('copy');
ta.remove();
return!!ok;
} catch (e) { return false;}
}

/* Snippets library. */
var DEFAULT_SNIPPETS = [
{ title: '電子郵件簽名', text: '敬祝 安好\nBozo\nWhiskyBoss Everything', tags: ['信件']},
{ title: '會議紀錄範本', text: '\n日期：\n與會者：\n決議：\n待辦：', tags: ['工作']},
{ title: 'Markdown 表格', text: '| 項目 | 說明 |\n| --- | --- |\n| | |', tags: ['markdown']},
{ title: 'Git 提交訊息', text: 'feat: \n\n- ', tags: ['git', '程式']}
];
function normalizeSnippet(snippet, now) {
if (!isObj(snippet) ||!trim(snippet.title) ||
typeof snippet.text!== 'string') return null;
var created = Number(snippet.created);
var updated = Number(snippet.updated);
return {
id: snippet.id!= null? snippet.id: uid('snip'),
title: trim(snippet.title),
text: snippet.text,
tags: isArr(snippet.tags)? snippet.tags.map(function (t) {
return trim(t);
}).filter(Boolean).slice(0, 8): [],
created: isFinite(created) && created > 0? created: (now || Date.now()),
updated: isFinite(updated) && updated > 0? updated: (now || Date.now()),
uses: Math.max(0, Number(snippet.uses) || 0)
};
}
var snippetCache = null;
function getSnippets() {
if (snippetCache) return clone(snippetCache);
var raw = sGet(SNIPPET_KEY, null);
if (!isArr(raw)) {
snippetCache = DEFAULT_SNIPPETS.map(function (s) { return normalizeSnippet(s);});
sSet(SNIPPET_KEY, snippetCache);
} else {
snippetCache = raw.map(function (s) { return normalizeSnippet(s);}).filter(Boolean);
}
return clone(snippetCache);
}
function saveSnippets(list) {
snippetCache = (list || []).map(function (s) { return normalizeSnippet(s);})
.filter(Boolean);
sSet(SNIPPET_KEY, snippetCache);
emit('os2:snippets', { count: snippetCache.length});
return clone(snippetCache);
}
function upsertSnippet(snippet) {
var normalized = normalizeSnippet(snippet);
if (!normalized) return { ok: false, error: '片段需要標題與內容'};
var list = getSnippets();
var idx = -1;
list.forEach(function (s, i) {
if (String(s.id) === String(normalized.id)) idx = i;
});
if (idx >= 0) {
normalized.created = list[idx].created;
normalized.uses = list[idx].uses;
normalized.updated = Date.now();
list[idx] = normalized;
} else {
list.unshift(normalized);
}
saveSnippets(list);
return { ok: true, snippet: normalized};
}
function removeSnippet(id) {
var before = getSnippets();
var kept = before.filter(function (s) { return String(s.id)!== String(id);});
saveSnippets(kept);
return before.length - kept.length;
}
function searchSnippets(list, query) {
var q = trim(query).toLowerCase();
if (!q) return (list || []).slice();
return (list || []).filter(function (s) {
return s.title.toLowerCase().indexOf(q) >= 0 ||
s.text.toLowerCase().indexOf(q) >= 0 ||
s.tags.join(' ').toLowerCase().indexOf(q) >= 0;
});
}
function useSnippet(id) {
var list = getSnippets();
var found = null;
list.forEach(function (s) {
if (String(s.id) === String(id)) { s.uses++; found = s;}
});
if (found) {
saveSnippets(list);
addClip(found.text, '片段：' + found.title);
}
return found;
}

/* ---------------------------------------------------------------- */
/* Screenshot: stylised snapshot plan + annotations + gallery */
/* ---------------------------------------------------------------- */

var SHOT_KEY = 'os2:screenshots';
var WALLPAPER_GRADIENTS = {
aurora: ['#0f2027', '#203a43', '#2c5364'],
sunset: ['#2b1055', '#7597de', '#ff9a8b'],
forest: ['#0b3d2e', '#14532d', '#65a30d'],
ocean: ['#082f49', '#0369a1', '#38bdf8'],
plum: ['#3b0764', '#7e22ce', '#db2777'],
slate: ['#111827', '#374151', '#6b7280']
};
function wallpaperColors(name) {
return WALLPAPER_GRADIENTS[name] || WALLPAPER_GRADIENTS.aurora;
}
function currentWallpaper() {
try {
if (KOS.settings && KOS.settings.get) {
return KOS.settings.get('wallpaper') || 'aurora';
}
} catch (e) { /* ignore */}
return 'aurora';
}
/* Pure layout plan: returns draw commands a canvas renderer executes.
Windows are plain {title, icon, appId, x, y, w, h, minimized}. */
function planSnapshot(windows, opts) {
opts = opts || {};
var width = Math.round(clamp(opts.width || 1280, 320, 3840));
var height = Math.round(clamp(opts.height || 800, 240, 2160));
var mode = ['fullscreen', 'window', 'region'].indexOf(opts.mode) >= 0?
opts.mode: 'fullscreen';
var colors = wallpaperColors(opts.wallpaper || currentWallpaper());
var commands = [];
commands.push({ type: 'gradient', x: 0, y: 0, w: width, h: height, colors: colors});
commands.push({ type: 'text', text: 'WhiskyBoss Everything', x: 28, y: 44,
size: 26, color: 'rgba(255,255,255,.92)', bold: true});
commands.push({ type: 'text', text: '桌面快照（示意繪製）', x: 28, y: 70,
size: 14, color: 'rgba(255,255,255,.72)'});
var visible = (windows || []).filter(function (w) { return w &&!w.minimized;});
if (mode === 'window' && visible.length) visible = [visible[visible.length - 1]];
var scaleX = width / Math.max(1, opts.viewportWidth || width);
var scaleY = height / Math.max(1, opts.viewportHeight || height);
visible.forEach(function (win, i) {
var x = clamp((win.x || 60 + i * 36) * scaleX, 8, width - 120);
var y = clamp((win.y || 50 + i * 30) * scaleY, 8, height - 120);
var w = clamp((win.w || 640) * scaleX, 180, width - x - 8);
var hh = clamp((win.h || 420) * scaleY, 120, height - y - 56);
commands.push({ type: 'shadow-rect', x: x, y: y, w: w, h: hh, radius: 12});
commands.push({ type: 'rect', x: x, y: y, w: w, h: hh, radius: 12,
fill: 'rgba(24,28,38,.94)', stroke: 'rgba(255,255,255,.35)'});
commands.push({ type: 'rect', x: x, y: y, w: w, h: 36, radius: 12,
fill: 'rgba(255,255,255,.10)'});
commands.push({ type: 'text', text: (win.icon || '🪟') + ' ' + (win.title || '視窗'),
x: x + 14, y: y + 24, size: 15, color: '#f2f4f8'});
['#ff5f57', '#febc2e', '#28c840'].forEach(function (color, j) {
commands.push({ type: 'circle', x: x + w - 18 - j * 22, y: y + 18,
r: 6, fill: color});
});
var lines = 4 + (hashStr(win.title || win.appId || '') % 5);
for (var li = 0; li < lines; li++) {
var lw = (w - 40) * (0.45 + ((hashStr((win.title || '') + li) % 50) / 100));
commands.push({ type: 'rect', x: x + 16, y: y + 56 + li * 24,
w: Math.min(lw, w - 32), h: 10, radius: 5,
fill: 'rgba(255,255,255,.16)'});
}
});
if (mode === 'region' && isObj(opts.region)) {
var r = opts.region;
commands.push({ type: 'rect', x: r.x, y: r.y, w: r.w, h: r.h,
fill: 'rgba(47,111,237,.14)', stroke: '#2f6fed', dashed: true});
}
var taskbarH = 48;
commands.push({ type: 'rect', x: 0, y: height - taskbarH, w: width, h: taskbarH,
fill: 'rgba(10,12,18,.88)'});
commands.push({ type: 'text', text: '🟢 WhiskyBoss', x: 16, y: height - 18,
size: 15, color: '#fff', bold: true});
(windows || []).slice(0, 10).forEach(function (win, i) {
commands.push({ type: 'rect', x: 130 + i * 118, y: height - taskbarH + 8,
w: 108, h: 32, radius: 7,
fill: win.minimized? 'rgba(255,255,255,.08)': 'rgba(255,255,255,.20)'});
commands.push({ type: 'text',
text: clipPreview((win.icon || '🪟') + ' ' + (win.title || '視窗'), 12),
x: 138 + i * 118, y: height - 18, size: 12, color: '#e8ecf4'});
});
var ts = opts.now || Date.now();
commands.push({ type: 'text', text: fmtDateTime(ts), x: width - 168,
y: height - 18, size: 14, color: '#fff'});
return {
width: width, height: height, mode: mode, commands: commands,
windowCount: visible.length, time: ts
};
}
function roundedRectPath(ctx, x, y, w, hgt, radius) {
var r = Math.min(radius || 0, w / 2, hgt / 2);
ctx.beginPath();
ctx.moveTo(x + r, y);
ctx.arcTo(x + w, y, x + w, y + hgt, r);
ctx.arcTo(x + w, y + hgt, x, y + hgt, r);
ctx.arcTo(x, y + hgt, x, y, r);
ctx.arcTo(x, y, x + w, y, r);
ctx.closePath();
}
function renderSnapshot(canvas, plan) {
if (!canvas ||!canvas.getContext ||!plan) return false;
canvas.width = plan.width;
canvas.height = plan.height;
var ctx = canvas.getContext('2d');
plan.commands.forEach(function (cmd) {
ctx.save();
if (cmd.type === 'gradient') {
var grad = ctx.createLinearGradient(cmd.x, cmd.y, cmd.x + cmd.w, cmd.y + cmd.h);
cmd.colors.forEach(function (color, i) {
grad.addColorStop(cmd.colors.length === 1? 0: i / (cmd.colors.length - 1), color);
});
ctx.fillStyle = grad;
ctx.fillRect(cmd.x, cmd.y, cmd.w, cmd.h);
} else if (cmd.type === 'shadow-rect') {
ctx.shadowColor = 'rgba(0,0,0,.5)';
ctx.shadowBlur = 28;
ctx.shadowOffsetY = 10;
ctx.fillStyle = 'rgba(0,0,0,.35)';
roundedRectPath(ctx, cmd.x, cmd.y, cmd.w, cmd.h, cmd.radius);
ctx.fill();
} else if (cmd.type === 'rect') {
roundedRectPath(ctx, cmd.x, cmd.y, cmd.w, cmd.h, cmd.radius || 0);
if (cmd.fill) { ctx.fillStyle = cmd.fill; ctx.fill();}
if (cmd.stroke) {
ctx.strokeStyle = cmd.stroke;
ctx.lineWidth = 1.5;
if (cmd.dashed && ctx.setLineDash) ctx.setLineDash([7, 5]);
ctx.stroke();
}
} else if (cmd.type === 'circle') {
ctx.beginPath();
ctx.arc(cmd.x, cmd.y, cmd.r, 0, Math.PI * 2);
ctx.fillStyle = cmd.fill;
ctx.fill();
} else if (cmd.type === 'text') {
ctx.fillStyle = cmd.color || '#fff';
ctx.font = (cmd.bold? '700 ': '') + (cmd.size || 14) +
'px system-ui, "Noto Sans TC", sans-serif';
ctx.textBaseline = 'alphabetic';
ctx.fillText(cmd.text, cmd.x, cmd.y);
}
ctx.restore();
});
return true;
}
function snapshotWindowsInput() {
return listWindows().map(function (win) {
var rect = winRect(win);
return {
title: winTitle(win), icon: winIcon(win), appId: win.appId || null,
x: rect.x, y: rect.y, w: rect.w, h: rect.h,
minimized: typeof win.isMinimized === 'function'? win.isMinimized():!!win._minimized
};
});
}
/* Annotation model (pure) + canvas application. */
function createAnnotation(tool, data) {
var tools = ['pen', 'rect', 'text', 'blur', 'arrow'];
if (tools.indexOf(tool) < 0) return null;
data = data || {};
return {
id: uid('anno'), tool: tool,
color: data.color || '#ff3b30',
width: clamp(data.width || 3, 1, 24),
points: isArr(data.points)? clone(data.points): [],
x: Number(data.x) || 0, y: Number(data.y) || 0,
w: Number(data.w) || 0, h: Number(data.h) || 0,
text: data.text? String(data.text): '',
time: Date.now()
};
}
function annotationBounds(anno) {
if (!anno) return null;
if (anno.tool === 'pen' && anno.points.length) {
var xs = anno.points.map(function (p) { return p.x;});
var ys = anno.points.map(function (p) { return p.y;});
var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
return { x: minX, y: minY, w: maxX - minX, h: maxY - minY};
}
return {
x: Math.min(anno.x, anno.x + anno.w), y: Math.min(anno.y, anno.y + anno.h),
w: Math.abs(anno.w), h: Math.abs(anno.h)
};
}
function drawAnnotation(ctx, anno, canvas) {
if (!ctx ||!anno) return;
ctx.save();
ctx.strokeStyle = anno.color;
ctx.fillStyle = anno.color;
ctx.lineWidth = anno.width;
ctx.lineCap = 'round';
ctx.lineJoin = 'round';
if (anno.tool === 'pen' && anno.points.length) {
ctx.beginPath();
ctx.moveTo(anno.points[0].x, anno.points[0].y);
anno.points.forEach(function (p) { ctx.lineTo(p.x, p.y);});
ctx.stroke();
} else if (anno.tool === 'rect') {
var b = annotationBounds(anno);
ctx.strokeRect(b.x, b.y, b.w, b.h);
} else if (anno.tool === 'arrow') {
var x2 = anno.x + anno.w, y2 = anno.y + anno.h;
var angle = Math.atan2(y2 - anno.y, x2 - anno.x);
ctx.beginPath();
ctx.moveTo(anno.x, anno.y);
ctx.lineTo(x2, y2);
ctx.stroke();
ctx.beginPath();
ctx.moveTo(x2, y2);
ctx.lineTo(x2 - 16 * Math.cos(angle - 0.45), y2 - 16 * Math.sin(angle - 0.45));
ctx.lineTo(x2 - 16 * Math.cos(angle + 0.45), y2 - 16 * Math.sin(angle + 0.45));
ctx.closePath();
ctx.fill();
} else if (anno.tool === 'text') {
ctx.font = '700 ' + Math.max(16, anno.width * 7) +
'px system-ui, "Noto Sans TC", sans-serif';
ctx.fillText(anno.text, anno.x, anno.y);
} else if (anno.tool === 'blur' && canvas) {
var bb = annotationBounds(anno);
if (bb.w > 4 && bb.h > 4) {
var tmp = document.createElement('canvas');
var factor = 12;
tmp.width = Math.max(1, Math.round(bb.w / factor));
tmp.height = Math.max(1, Math.round(bb.h / factor));
var tctx = tmp.getContext('2d');
tctx.drawImage(canvas, bb.x, bb.y, bb.w, bb.h, 0, 0, tmp.width, tmp.height);
ctx.imageSmoothingEnabled = false;
ctx.drawImage(tmp, bb.x, bb.y, bb.w, bb.h);
ctx.imageSmoothingEnabled = true;
}
}
ctx.restore();
}
function getScreenshotGallery() {
var raw = sGet(SHOT_KEY, []);
return isArr(raw)? clone(raw): [];
}
function recordScreenshot(meta) {
var gallery = getScreenshotGallery();
var entry = {
id: meta.id || uid('shot'),
time: meta.time || Date.now(),
mode: meta.mode || 'fullscreen',
width: meta.width || 0,
height: meta.height || 0,
windowCount: meta.windowCount || 0,
annotations: meta.annotations || 0,
path: meta.path || null,
bytes: meta.bytes || 0
};
gallery.unshift(entry);
sSet(SHOT_KEY, gallery.slice(0, 30));
emit('os2:screenshot', entry);
return entry;
}
function saveScreenshotToVfs(dataUrl, meta) {
var f = fs();
if (!f) return { ok: false, error: '虛擬檔案系統未就緒'};
meta = meta || {};
var ts = meta.time || Date.now();
var stamp = new Date(ts).toISOString().replace(/[:.]/g, '-').slice(0, 19);
var dir = '/home/user/Pictures';
ensureDir(f, dir);
var path = dir + '/screenshot-' + stamp + '.json';
var payload = {
format: 'kavalan-screenshot', version: 1, time: ts,
mode: meta.mode || 'fullscreen',
width: meta.width || 0, height: meta.height || 0,
windowCount: meta.windowCount || 0,
annotations: meta.annotations || [],
note: '示意繪製的桌面快照，非真實螢幕擷取。',
dataUrl: dataUrl && dataUrl.length < 240000? dataUrl: null,
dataUrlOmitted:!!(dataUrl && dataUrl.length >= 240000)
};
try {
f.write(path, JSON.stringify(payload, null, 2));
} catch (e) {
return { ok: false, error: String(e && e.message || e)};
}
return { ok: true, path: path, bytes: byteLen(JSON.stringify(payload))};
}

  /* ---------------------------------------------------------------- */
  /* Task manager: processes (示意 metrics), perf series, services,      */
  /* startup apps                                                       */
  /* ---------------------------------------------------------------- */

  var STARTUP_KEY = 'os2:startupApps';
  var SERVICES_KEY = 'os2:services';
  var HEAVY_APPS = {
    city: 3.2, sheet: 2.4, 'lang-ide': 2.6, sysmon: 1.2, music: 1.6,
    paint: 1.8, editor: 1.1, terminal: 0.7, files: 0.9
  };
  function processBase(appId, title) {
    var seed = hashStr(appId || title || 'app');
    var weight = HEAVY_APPS[appId] || 1;
    return {
      seed: seed,
      cpuBase: (2 + (seed % 900) / 100) * weight,
      memBase: (28 + (seed % 140)) * weight,
      threads: 2 + (seed % 14),
      pid: 1000 + (seed % 8000)
    };
  }
  function evolveMetrics(base, tick) {
    tick = tick || 0;
    var phase = (base.seed % 628) / 100;
    var wave = Math.sin(tick / 3.1 + phase) * 0.45 +
      Math.sin(tick / 7.7 + phase * 2) * 0.3;
    var spike = (hashStr(base.seed + ':' + Math.floor(tick / 6)) % 100) > 92 ? 14 : 0;
    var cpu = clamp(base.cpuBase * (1 + wave) + spike, 0.1, 96);
    var mem = Math.max(8, base.memBase * (1 + Math.sin(tick / 11 + phase) * 0.12));
    return {
      cpu: Math.round(cpu * 10) / 10,
      mem: Math.round(mem),
      disk: Math.round(clamp(cpu * 0.22 + (base.seed % 7), 0, 60) * 10) / 10,
      net: Math.round(clamp(cpu * 0.35 + (base.seed % 11), 0, 90) * 10) / 10
    };
  }
  function buildProcessList(windows, tick, now) {
    now = now || Date.now();
    var procs = (windows || []).map(function (win, i) {
      var appId = win.appId || 'unknown';
      var title = win.title || winTitle(win);
      var base = processBase(appId, title);
      var metrics = evolveMetrics(base, tick);
      return {
        pid: base.pid + i,
        appId: appId,
        title: title,
        icon: win.icon || winIcon(win),
        cpu: metrics.cpu, mem: metrics.mem,
        disk: metrics.disk, net: metrics.net,
        threads: base.threads,
        status: win.minimized ? '已最小化' : '執行中',
        minimized: !!win.minimized,
        win: win._win || win,
        startedAt: win.startedAt || now - (base.seed % 3600) * 1000
      };
    });
    var kernelBase = processBase('kernel', 'WhiskyBoss Kernel');
    var kernelMetrics = evolveMetrics(kernelBase, tick);
    procs.push({
      pid: 1, appId: 'kernel', title: 'WhiskyBoss 核心（示意）', icon: '🖥️',
      cpu: Math.round(kernelMetrics.cpu * 0.4 * 10) / 10,
      mem: 186, disk: 1.2, net: 0.4, threads: 24,
      status: '系統', minimized: false, win: null, startedAt: now - 86400000
    });
    return procs;
  }
  function currentProcesses(tick) {
    var wins = listWindows().map(function (win) {
      return {
        appId: win.appId, title: winTitle(win), icon: winIcon(win),
        minimized: typeof win.isMinimized === 'function' ? win.isMinimized() : !!win._minimized,
        _win: win
      };
    });
    return buildProcessList(wins, tick || 0);
  }
  function sortProcesses(procs, key, dir) {
    var factor = dir === 'asc' ? 1 : -1;
    return (procs || []).slice().sort(function (a, b) {
      if (key === 'title' || key === 'appId' || key === 'status') {
        return String(a[key]).localeCompare(String(b[key]), 'zh-Hant') * factor;
      }
      return ((Number(a[key]) || 0) - (Number(b[key]) || 0)) * factor;
    });
  }
  function processTotals(procs) {
    var totals = { cpu: 0, mem: 0, disk: 0, net: 0, count: (procs || []).length };
    (procs || []).forEach(function (p) {
      totals.cpu += p.cpu || 0;
      totals.mem += p.mem || 0;
      totals.disk += p.disk || 0;
      totals.net += p.net || 0;
    });
    totals.cpu = Math.round(clamp(totals.cpu, 0, 100) * 10) / 10;
    totals.mem = Math.round(totals.mem);
    totals.disk = Math.round(totals.disk * 10) / 10;
    totals.net = Math.round(totals.net * 10) / 10;
    totals.memTotal = 8192;
    totals.memPct = Math.round(clamp(totals.mem / totals.memTotal * 100, 0, 100) * 10) / 10;
    return totals;
  }
  function createPerfSeries(capacity) {
    return { capacity: capacity || 60, cpu: [], mem: [], net: [], disk: [], times: [] };
  }
  function pushPerfSample(series, sample, now) {
    if (!series) series = createPerfSeries();
    ['cpu', 'mem', 'net', 'disk'].forEach(function (key) {
      series[key].push(clamp(Number(sample[key]) || 0, 0, 100));
      while (series[key].length > series.capacity) series[key].shift();
    });
    series.times.push(now || Date.now());
    while (series.times.length > series.capacity) series.times.shift();
    return series;
  }
  function perfSampleFromProcesses(procs, tick) {
    var totals = processTotals(procs);
    var netState = getNetworkState();
    var netPct = netState.status === 'connected' ?
      clamp(totals.net + Math.sin((tick || 0) / 4) * 4, 0, 100) : 0;
    return {
      cpu: totals.cpu, mem: totals.memPct,
      net: Math.round(netPct * 10) / 10, disk: totals.disk
    };
  }
  function seriesStats(values) {
    if (!values || !values.length) return { min: 0, max: 0, avg: 0, last: 0 };
    var sum = 0, min = values[0], max = values[0];
    values.forEach(function (v) {
      sum += v;
      if (v < min) min = v;
      if (v > max) max = v;
    });
    return {
      min: Math.round(min * 10) / 10, max: Math.round(max * 10) / 10,
      avg: Math.round(sum / values.length * 10) / 10,
      last: values[values.length - 1]
    };
  }
  function drawPerfGraph(canvas, series, key, color, label) {
    if (!canvas || !canvas.getContext) return;
    var dpr = 1;
    var w = canvas.clientWidth || 560;
    var hgt = canvas.clientHeight || 120;
    canvas.width = w * dpr;
    canvas.height = hgt * dpr;
    var ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, w, hgt);
    ctx.strokeStyle = 'rgba(128,128,128,.3)';
    ctx.lineWidth = 1;
    [0.25, 0.5, 0.75].forEach(function (f) {
      ctx.beginPath();
      ctx.moveTo(0, hgt * f);
      ctx.lineTo(w, hgt * f);
      ctx.stroke();
    });
    var values = (series && series[key]) || [];
    if (values.length > 1) {
      ctx.beginPath();
      values.forEach(function (v, i) {
        var x = i / (series.capacity - 1) * w;
        var y = hgt - clamp(v, 0, 100) / 100 * (hgt - 8) - 4;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.lineTo((values.length - 1) / (series.capacity - 1) * w, hgt);
      ctx.lineTo(0, hgt);
      ctx.closePath();
      ctx.fillStyle = color + '33';
      ctx.fill();
    }
    var stats = seriesStats(values);
    ctx.fillStyle = 'rgba(160,170,190,.95)';
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillText(label + '（示意） 目前 ' + stats.last + '% · 平均 ' +
      stats.avg + '% · 最高 ' + stats.max + '%', 8, 16);
  }

  var SEEDED_SERVICES = [
    { id: 'window-manager', name: '視窗管理員', desc: '管理視窗堆疊、拖曳與焦點', critical: true },
    { id: 'vfs', name: '虛擬檔案系統', desc: '持久化 /home/user 檔案樹', critical: true },
    { id: 'notifications', name: '通知服務', desc: '接收並封存系統通知', critical: false },
    { id: 'clipboard-watch', name: '剪貼簿監看', desc: '記錄複製與剪下內容到歷史', critical: false },
    { id: 'shortcut-daemon', name: '快捷鍵服務', desc: '全域鍵盤快捷鍵分派', critical: false },
    { id: 'network-sim', name: '網路模擬（示意）', desc: 'Wi-Fi 狀態與流量計數', critical: false },
    { id: 'backup-reminder', name: '備份提醒', desc: '依排程提醒建立備份', critical: false },
    { id: 'power-monitor', name: '電源監看（示意）', desc: '自動鎖定與睡眠計時', critical: false },
    { id: 'telemetry', name: '使用統計', desc: '預設關閉；開啟後才傳送（示意）', critical: false }
  ];
  function getServices() {
    var saved = sGet(SERVICES_KEY, {});
    if (!isObj(saved)) saved = {};
    var prefs = getPrefs();
    return SEEDED_SERVICES.map(function (svc) {
      var def = svc.id === 'telemetry' ? prefs.privacy.telemetry : true;
      return {
        id: svc.id, name: svc.name, desc: svc.desc, critical: svc.critical,
        running: Object.prototype.hasOwnProperty.call(saved, svc.id) ?
          !!saved[svc.id] : def
      };
    });
  }
  function setService(id, running) {
    var svc = null;
    SEEDED_SERVICES.forEach(function (s) { if (s.id === id) svc = s; });
    if (!svc) return { ok: false, error: '未知服務：' + id };
    if (svc.critical && !running) {
      return { ok: false, error: '「' + svc.name + '」是關鍵服務，不能停止' };
    }
    var saved = sGet(SERVICES_KEY, {});
    if (!isObj(saved)) saved = {};
    saved[id] = !!running;
    sSet(SERVICES_KEY, saved);
    if (id === 'telemetry') setPref('privacy.telemetry', !!running);
    emit('os2:service', { id: id, running: !!running });
    return { ok: true, id: id, running: !!running };
  }
  function serviceRunning(id) {
    var found = getServices().filter(function (s) { return s.id === id; })[0];
    return found ? found.running : false;
  }

  function validateStartupApps(list, knownApps) {
    var seen = {};
    var out = [];
    (isArr(list) ? list : []).forEach(function (id) {
      if (typeof id !== 'string' || !id || seen[id]) return;
      if (knownApps && !knownApps[id]) return;
      seen[id] = true;
      out.push(id);
    });
    return out;
  }
  function getStartupApps() {
    var known = KOS.apps && Object.keys(KOS.apps).length ? KOS.apps : null;
    return validateStartupApps(sGet(STARTUP_KEY, []), known);
  }
  function setStartupApps(list) {
    var known = KOS.apps && Object.keys(KOS.apps).length ? KOS.apps : null;
    var cleaned = validateStartupApps(list, known);
    sSet(STARTUP_KEY, cleaned);
    emit('os2:startupApps', cleaned.slice());
    return cleaned;
  }
  function toggleStartupApp(appId, enabled) {
    var list = getStartupApps();
    var has = list.indexOf(appId) >= 0;
    if (enabled && !has) list.push(appId);
    if (!enabled && has) list = list.filter(function (id) { return id !== appId; });
    return setStartupApps(list);
  }
  var startupRan = false;
  function runStartupApps() {
    if (startupRan) return [];
    startupRan = true;
    var opened = [];
    getStartupApps().forEach(function (id) {
      if (appExists(id)) {
        openApp(id);
        opened.push(id);
      }
    });
    if (opened.length) {
      notify('開機啟動完成', '已自動開啟 ' + opened.length + ' 個應用程式。', '🚀');
    }
    return opened;
  }

  /* ---------------------------------------------------------------- */
  /* Backup / restore                                                   */
  /* ---------------------------------------------------------------- */

  var BACKUP_HISTORY_KEY = 'os2:backupHistory';
  var BACKUP_SETTINGS_KEY = 'os2:backupSettings';
  var BACKUP_SCOPES = {
    full: { label: '完整備份（全部檔案 + os2 設定）', roots: ['/'], storage: 'os2' },
    documents: {
      label: '只備份 Documents / Pictures / Desktop',
      roots: ['/home/user/Documents', '/home/user/Pictures', '/home/user/Desktop'],
      storage: 'none'
    },
    settings: { label: '只備份設定（偏好、快捷鍵、勿擾）', roots: [], storage: 'settings' },
    appdata: { label: '只備份應用程式資料（os2:* 儲存）', roots: [], storage: 'os2' }
  };
  function walkFs(f, root, opts) {
    opts = opts || {};
    var files = {};
    var dirs = [];
    var errors = [];
    var maxFiles = opts.maxFiles || 5000;
    var queue = [root || '/'];
    var visited = {};
    while (queue.length) {
      var path = queue.shift();
      if (visited[path]) continue;
      visited[path] = true;
      var entries;
      try {
        entries = f.list(path);
      } catch (e) {
        if (path !== '/') errors.push(path + '：' + (e && e.message || e));
        continue;
      }
      if (path !== '/') dirs.push(path);
      (entries || []).forEach(function (entry) {
        var name = typeof entry === 'string' ? entry : entry.name;
        if (!name) return;
        var childPath = (typeof entry === 'object' && entry.path) ||
          (path === '/' ? '/' + name : path + '/' + name);
        var type = typeof entry === 'object' ? entry.type : null;
        if (!type && f.stat) {
          try {
            var st = f.stat(childPath);
            type = st && st.type;
          } catch (e) { type = null; }
        }
        if (type === 'dir') {
          queue.push(childPath);
        } else {
          if (Object.keys(files).length >= maxFiles) {
            errors.push('檔案數量超過上限 ' + maxFiles + '，已截斷');
            return;
          }
          try {
            files[childPath] = String(f.read(childPath));
          } catch (e2) {
            errors.push(childPath + '：' + (e2 && e2.message || e2));
          }
        }
      });
    }
    dirs.sort();
    return { files: files, dirs: dirs, errors: errors };
  }
  function collectStorage(scope, storageSource) {
    var out = {};
    var source = storageSource;
    if (!source) {
      source = {};
      sKeys().forEach(function (key) { source[key] = sGet(key, null); });
    }
    Object.keys(source).forEach(function (key) {
      if (scope === 'os2' && key.indexOf('os2:') !== 0) return;
      if (scope === 'settings' &&
          ['os2:prefs', 'os2:shortcuts', 'os2:dnd', 'settings'].indexOf(key) < 0) return;
      if (scope === 'none') return;
      out[key] = clone(source[key]);
    });
    return out;
  }
  function backupChecksum(files, storage) {
    var parts = [];
    Object.keys(files || {}).sort().forEach(function (path) {
      parts.push(path + '\n' + files[path]);
    });
    Object.keys(storage || {}).sort().forEach(function (key) {
      parts.push('storage:' + key + '\n' + JSON.stringify(storage[key]));
    });
    return checksum(parts.join('\n---\n'));
  }
  function serializeBackup(opts) {
    opts = opts || {};
    var scopeName = BACKUP_SCOPES[opts.scope] ? opts.scope : 'full';
    var scope = BACKUP_SCOPES[scopeName];
    var f = opts.fs || fs();
    var files = {};
    var dirs = [];
    var errors = [];
    if (f && scope.roots.length) {
      scope.roots.forEach(function (root) {
        var exists = true;
        try { exists = f.exists ? !!f.exists(root) : true; } catch (e) { exists = false; }
        if (!exists) return;
        var walked = walkFs(f, root, opts);
        Object.keys(walked.files).forEach(function (path) {
          files[path] = walked.files[path];
        });
        walked.dirs.forEach(function (d) {
          if (dirs.indexOf(d) < 0) dirs.push(d);
        });
        errors = errors.concat(walked.errors);
      });
    }
    if (isObj(opts.files)) {
      Object.keys(opts.files).forEach(function (path) {
        files[path] = String(opts.files[path]);
      });
    }
    var storage = collectStorage(scope.storage, opts.storage);
    var totalBytes = 0;
    Object.keys(files).forEach(function (path) { totalBytes += byteLen(files[path]); });
    var backup = {
      format: 'kavalan-backup',
      version: 1,
      exportedAt: new Date(opts.now || Date.now()).toISOString(),
      scope: scopeName,
      files: files,
      dirs: dirs.sort(),
      storage: storage,
      meta: {
        fileCount: Object.keys(files).length,
        dirCount: dirs.length,
        storageKeys: Object.keys(storage).length,
        totalBytes: totalBytes,
        checksum: backupChecksum(files, storage),
        errors: errors
      }
    };
    return backup;
  }
  function validateBackup(backup) {
    var errors = [];
    var warnings = [];
    if (!isObj(backup)) {
      return { ok: false, errors: ['備份內容必須是 JSON 物件'], warnings: warnings, stats: null };
    }
    if (backup.format !== 'kavalan-backup') {
      errors.push('format 必須是 kavalan-backup（收到：' + backup.format + '）');
    }
    if (backup.version !== 1) {
      errors.push('不支援的備份版本：' + backup.version);
    }
    if (!isObj(backup.files)) errors.push('files 必須是物件');
    if (backup.dirs != null && !isArr(backup.dirs)) errors.push('dirs 必須是陣列');
    if (backup.storage != null && !isObj(backup.storage)) errors.push('storage 必須是物件');
    var totalBytes = 0;
    var fileCount = 0;
    if (isObj(backup.files)) {
      Object.keys(backup.files).forEach(function (path) {
        fileCount++;
        if (path.charAt(0) !== '/') errors.push('檔案路徑必須是絕對路徑：' + path);
        if (path.indexOf('..') >= 0) errors.push('檔案路徑不可包含 ..：' + path);
        if (typeof backup.files[path] !== 'string') {
          errors.push('檔案內容必須是字串：' + path);
        } else {
          totalBytes += byteLen(backup.files[path]);
        }
      });
    }
    if (isArr(backup.dirs)) {
      backup.dirs.forEach(function (d) {
        if (typeof d !== 'string' || d.charAt(0) !== '/') {
          errors.push('目錄路徑不合法：' + d);
        }
      });
    }
    if (backup.meta && backup.meta.checksum && isObj(backup.files)) {
      var actual = backupChecksum(backup.files, backup.storage || {});
      if (actual !== backup.meta.checksum) {
        warnings.push('校驗碼不符，備份可能已被修改或損壞');
      }
    }
    if (!backup.exportedAt) warnings.push('缺少 exportedAt 時間戳記');
    return {
      ok: errors.length === 0,
      errors: errors,
      warnings: warnings,
      stats: {
        fileCount: fileCount,
        dirCount: isArr(backup.dirs) ? backup.dirs.length : 0,
        storageKeys: isObj(backup.storage) ? Object.keys(backup.storage).length : 0,
        totalBytes: totalBytes,
        scope: backup.scope || 'full',
        exportedAt: backup.exportedAt || null
      }
    };
  }
  function diffBackup(backup, currentFiles) {
    currentFiles = currentFiles || {};
    var added = [], changed = [], unchanged = [], onlyCurrent = [];
    var files = isObj(backup && backup.files) ? backup.files : {};
    Object.keys(files).sort().forEach(function (path) {
      if (!Object.prototype.hasOwnProperty.call(currentFiles, path)) added.push(path);
      else if (currentFiles[path] !== files[path]) changed.push(path);
      else unchanged.push(path);
    });
    Object.keys(currentFiles).sort().forEach(function (path) {
      if (!Object.prototype.hasOwnProperty.call(files, path)) onlyCurrent.push(path);
    });
    return {
      added: added, changed: changed, unchanged: unchanged,
      onlyCurrent: onlyCurrent, conflicts: changed.slice(),
      summary: {
        added: added.length, changed: changed.length,
        unchanged: unchanged.length, onlyCurrent: onlyCurrent.length
      }
    };
  }
  function previewBackup(backup, f) {
    var checked = validateBackup(backup);
    var current = {};
    var targetFs = f || fs();
    if (targetFs && checked.ok) {
      var walked = walkFs(targetFs, '/');
      current = walked.files;
    }
    return {
      validation: checked,
      diff: diffBackup(backup, current),
      stats: checked.stats
    };
  }
  function restoreBackup(backup, opts) {
    opts = opts || {};
    var checked = validateBackup(backup);
    if (!checked.ok) {
      return { ok: false, errors: checked.errors, written: 0, skipped: 0, dirsCreated: 0 };
    }
    var f = opts.fs || fs();
    var report = {
      ok: true, errors: [], written: 0, skipped: 0,
      dirsCreated: 0, storageRestored: 0, dryRun: !!opts.dryRun
    };
    var dirs = (backup.dirs || []).slice().sort(function (a, b) {
      return a.split('/').length - b.split('/').length;
    });
    if (f) {
      dirs.forEach(function (dir) {
        var exists = false;
        try { exists = f.exists ? !!f.exists(dir) : false; } catch (e) { exists = false; }
        if (!exists) {
          if (!opts.dryRun) ensureDir(f, dir);
          report.dirsCreated++;
        }
      });
      Object.keys(backup.files).sort().forEach(function (path) {
        var exists = false;
        var current = null;
        try {
          exists = f.exists ? !!f.exists(path) : false;
          if (exists) current = String(f.read(path));
        } catch (e) { exists = false; }
        if (exists && current === backup.files[path]) { report.skipped++; return; }
        if (exists && opts.skipExisting) { report.skipped++; return; }
        if (!opts.dryRun) {
          try {
            ensureDir(f, dirName(path));
            f.write(path, backup.files[path]);
          } catch (e2) {
            report.errors.push(path + '：' + (e2 && e2.message || e2));
            return;
          }
        }
        report.written++;
      });
    } else if (Object.keys(backup.files).length) {
      report.errors.push('虛擬檔案系統未就緒，無法還原檔案');
      report.ok = false;
    }
    if (opts.restoreStorage !== false && isObj(backup.storage)) {
      Object.keys(backup.storage).forEach(function (key) {
        if (!opts.allowAllStorage && key.indexOf('os2:') !== 0 && key !== 'settings') {
          report.skipped++;
          return;
        }
        if (!opts.dryRun) {
          if (opts.storageSet) opts.storageSet(key, clone(backup.storage[key]));
          else sSet(key, backup.storage[key]);
        }
        report.storageRestored++;
      });
      if (!opts.dryRun) {
        prefsCache = null;
        bindingsCache = null;
        dndCache = null;
        applyPrefs(getPrefs());
      }
    }
    report.ok = report.ok && report.errors.length === 0;
    if (!opts.dryRun) {
      logBackupHistory({
        action: 'restore', scope: backup.scope || 'full',
        fileCount: report.written, ok: report.ok
      });
      emit('os2:backup-restored', report);
    }
    return report;
  }
  function getBackupHistory() {
    var raw = sGet(BACKUP_HISTORY_KEY, []);
    return isArr(raw) ? clone(raw) : [];
  }
  function logBackupHistory(entry) {
    var history = getBackupHistory();
    history.unshift({
      time: Date.now(),
      action: entry.action || 'export',
      scope: entry.scope || 'full',
      fileCount: entry.fileCount || 0,
      totalBytes: entry.totalBytes || 0,
      ok: entry.ok !== false
    });
    sSet(BACKUP_HISTORY_KEY, history.slice(0, 50));
    return history;
  }
  function getBackupSettings() {
    var raw = sGet(BACKUP_SETTINGS_KEY, null);
    var settings = { reminderEnabled: false, intervalDays: 7, lastBackupAt: 0 };
    if (isObj(raw)) {
      settings.reminderEnabled = !!raw.reminderEnabled;
      settings.intervalDays = clamp(Number(raw.intervalDays) || 7, 1, 90);
      settings.lastBackupAt = Math.max(0, Number(raw.lastBackupAt) || 0);
    }
    return settings;
  }
  function saveBackupSettings(settings) {
    var merged = getBackupSettings();
    if (isObj(settings)) {
      if (settings.reminderEnabled != null) merged.reminderEnabled = !!settings.reminderEnabled;
      if (settings.intervalDays != null) {
        merged.intervalDays = clamp(Number(settings.intervalDays) || 7, 1, 90);
      }
      if (settings.lastBackupAt != null) {
        merged.lastBackupAt = Math.max(0, Number(settings.lastBackupAt) || 0);
      }
    }
    sSet(BACKUP_SETTINGS_KEY, merged);
    return merged;
  }
  function evaluateBackupDue(settings, now) {
    settings = settings || getBackupSettings();
    now = now || Date.now();
    if (!settings.reminderEnabled) return { due: false, reason: 'disabled' };
    if (!settings.lastBackupAt) return { due: true, reason: 'never', daysSince: null };
    var daysSince = (now - settings.lastBackupAt) / 86400000;
    return {
      due: daysSince >= settings.intervalDays,
      reason: daysSince >= settings.intervalDays ? 'interval' : 'recent',
      daysSince: Math.round(daysSince * 10) / 10,
      nextDueAt: settings.lastBackupAt + settings.intervalDays * 86400000
    };
  }

  /* ---------------------------------------------------------------- */
  /* Storage analyzer + cleanup                                         */
  /* ---------------------------------------------------------------- */

  var TYPE_CATEGORIES = [
    { id: 'documents', label: '文件', exts: ['txt', 'md', 'doc', 'docx', 'pdf', 'odt', 'rtf'] },
    { id: 'images', label: '圖片', exts: ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'json'] },
    { id: 'audio', label: '音訊', exts: ['mp3', 'wav', 'ogg', 'flac', 'm4a'] },
    { id: 'code', label: '程式碼', exts: ['js', 'ts', 'py', 'html', 'css', 'kv', 'c', 'cpp', 'java', 'sh'] },
    { id: 'data', label: '資料', exts: ['csv', 'sheet', 'xml', 'yaml', 'yml', 'toml', 'db'] },
    { id: 'archives', label: '壓縮檔', exts: ['zip', 'tar', 'gz', 'rar', '7z'] },
    { id: 'other', label: '其他', exts: [] }
  ];
  function fileExtension(path) {
    var name = baseName(path);
    var i = name.lastIndexOf('.');
    return i > 0 ? name.slice(i + 1).toLowerCase() : '';
  }
  function categoryForPath(path) {
    var ext = fileExtension(path);
    if (baseName(path).indexOf('screenshot-') === 0 && ext === 'json') return 'images';
    for (var i = 0; i < TYPE_CATEGORIES.length; i++) {
      if (TYPE_CATEGORIES[i].exts.indexOf(ext) >= 0) return TYPE_CATEGORIES[i].id;
    }
    return 'other';
  }
  function analyzeFiles(files) {
    files = files || {};
    var totalBytes = 0;
    var byFolder = {};
    var byType = {};
    TYPE_CATEGORIES.forEach(function (c) {
      byType[c.id] = { id: c.id, label: c.label, bytes: 0, count: 0 };
    });
    var entries = Object.keys(files).map(function (path) {
      var bytes = byteLen(files[path]);
      totalBytes += bytes;
      var parts = path.split('/').filter(Boolean);
      var folder = parts.length > 2 ? '/' + parts.slice(0, 3).join('/') :
        '/' + parts.slice(0, Math.max(1, parts.length - 1)).join('/');
      if (!byFolder[folder]) byFolder[folder] = { folder: folder, bytes: 0, count: 0 };
      byFolder[folder].bytes += bytes;
      byFolder[folder].count++;
      var cat = categoryForPath(path);
      byType[cat].bytes += bytes;
      byType[cat].count++;
      return { path: path, bytes: bytes, category: cat, ext: fileExtension(path) };
    });
    entries.sort(function (a, b) { return b.bytes - a.bytes; });
    function withPct(list) {
      return list.map(function (item) {
        item.pct = totalBytes ? Math.round(item.bytes / totalBytes * 1000) / 10 : 0;
        return item;
      });
    }
    return {
      totalBytes: totalBytes,
      fileCount: entries.length,
      byFolder: withPct(Object.keys(byFolder).map(function (k) { return byFolder[k]; })
        .sort(function (a, b) { return b.bytes - a.bytes; })),
      byType: withPct(Object.keys(byType).map(function (k) { return byType[k]; })
        .filter(function (t) { return t.count > 0; })
        .sort(function (a, b) { return b.bytes - a.bytes; })),
      largest: entries.slice(0, 20)
    };
  }
  function analyzeStorage(f, root) {
    var targetFs = f || fs();
    if (!targetFs) return analyzeFiles({});
    var walked = walkFs(targetFs, root || '/');
    var result = analyzeFiles(walked.files);
    result.errors = walked.errors;
    result.dirCount = walked.dirs.length;
    try {
      if (KOS.storage && KOS.storage.usage) result.storageUsage = KOS.storage.usage();
    } catch (e) { /* ignore */ }
    return result;
  }
  var TRASH_CANDIDATES = [
    '/home/user/.Trash', '/home/user/Trash', '/home/user/.local/share/Trash',
    '/home/user/.cache', '/tmp'
  ];
  function cleanupPlan(f, storageKeys) {
    var targetFs = f || fs();
    var keys = storageKeys || sKeys();
    var cacheKeys = keys.filter(function (key) {
      return /cache|tmp|temp/i.test(key);
    });
    var trash = [];
    if (targetFs) {
      TRASH_CANDIDATES.forEach(function (path) {
        var exists = false;
        try { exists = targetFs.exists ? !!targetFs.exists(path) : false; } catch (e) { exists = false; }
        if (exists) {
          var walked = walkFs(targetFs, path);
          var bytes = 0;
          Object.keys(walked.files).forEach(function (p) { bytes += byteLen(walked.files[p]); });
          trash.push({
            path: path, fileCount: Object.keys(walked.files).length, bytes: bytes
          });
        }
      });
    }
    var oldShots = getScreenshotGallery().slice(10);
    return {
      cacheKeys: cacheKeys,
      trash: trash,
      oldScreenshotMeta: oldShots.length,
      reclaimableBytes: trash.reduce(function (sum, t) { return sum + t.bytes; }, 0)
    };
  }
  function runCleanup(plan, opts) {
    opts = opts || {};
    plan = plan || cleanupPlan();
    var report = { cacheKeysRemoved: 0, trashFilesRemoved: 0, errors: [] };
    (plan.cacheKeys || []).forEach(function (key) {
      if (!opts.dryRun) sRemove(key);
      report.cacheKeysRemoved++;
    });
    var f = opts.fs || fs();
    if (f) {
      (plan.trash || []).forEach(function (item) {
        var walked = walkFs(f, item.path);
        Object.keys(walked.files).forEach(function (path) {
          if (!opts.dryRun) {
            try {
              if (f.rm) f.rm(path);
              else if (f.remove) f.remove(path);
            } catch (e) {
              report.errors.push(path + '：' + (e && e.message || e));
              return;
            }
          }
          report.trashFilesRemoved++;
        });
      });
    }
    if (!opts.dryRun && plan.oldScreenshotMeta > 0) {
      sSet(SHOT_KEY, getScreenshotGallery().slice(0, 10));
    }
    emit('os2:cleanup', report);
    return report;
  }
  function clearOs2Data() {
    var keys = sKeys().filter(function (key) { return key.indexOf('os2:') === 0; });
    keys.forEach(function (key) { sRemove(key); });
    prefsCache = null;
    bindingsCache = null;
    netCache = null;
    notifCache = null;
    dndCache = null;
    clipCache = null;
    snippetCache = null;
    applyPrefs(getPrefs());
    emit('os2:data-cleared', { keys: keys });
    return keys;
  }

  /* ---------------------------------------------------------------- */
  /* Shared UI controls                                                 */
  /* ---------------------------------------------------------------- */

  function settingRow(parent, label, desc) {
    var row = h('div',
      'display:flex;align-items:center;gap:12px;padding:9px 2px;' +
      'border-bottom:1px solid rgba(128,128,128,.18);', null, parent);
    var text = h('div', 'flex:1;min-width:0;', null, row);
    h('div', 'font-size:14px;', label, text);
    if (desc) h('div', MUTED + 'margin-top:2px;line-height:1.45;', desc, text);
    var control = h('div',
      'flex:0 0 auto;display:flex;align-items:center;gap:8px;', null, row);
    return { row: row, control: control };
  }
  function toggleControl(parent, value, onChange) {
    var b = h('button', '', value ? '開啟' : '關閉', parent);
    b.type = 'button';
    function paint() {
      b.textContent = value ? '● 開啟' : '○ 關閉';
      b.setAttribute('style', value ? BTN_ON : BTN);
      b.setAttribute('aria-pressed', value ? 'true' : 'false');
    }
    paint();
    b.addEventListener('click', function () {
      value = !value;
      paint();
      playUiSound('click');
      onChange(value);
    });
    return {
      set: function (v) { value = !!v; paint(); },
      get: function () { return value; }
    };
  }
  function sliderControl(parent, opts) {
    var wrap = h('div', 'display:flex;align-items:center;gap:8px;', null, parent);
    var input = h('input', 'width:150px;accent-color:#2f6fed;', null, wrap);
    input.type = 'range';
    input.min = opts.min;
    input.max = opts.max;
    input.step = opts.step || 1;
    input.value = opts.value;
    var label = h('span', 'min-width:52px;text-align:right;font-size:13px;',
      opts.format ? opts.format(opts.value) : String(opts.value), wrap);
    input.addEventListener('input', function () {
      var v = Number(input.value);
      label.textContent = opts.format ? opts.format(v) : String(v);
      opts.onInput(v);
    });
    return input;
  }
  function selectControl(parent, options, value, onChange) {
    var sel = h('select', INPUT, null, parent);
    options.forEach(function (opt) {
      var o = h('option', '', opt.label, sel);
      o.value = opt.value;
      if (String(opt.value) === String(value)) o.selected = true;
    });
    sel.addEventListener('change', function () { onChange(sel.value); });
    return sel;
  }
  function sectionTitle(parent, title, desc) {
    h('h3', 'margin:4px 0 2px;font-size:17px;', title, parent);
    if (desc) h('div', MUTED + 'margin-bottom:8px;line-height:1.5;', desc, parent);
  }
  function emptyState(parent, icon, text) {
    var box = h('div',
      'text-align:center;padding:34px 16px;opacity:.75;', null, parent);
    h('div', 'font-size:38px;margin-bottom:8px;', icon, box);
    h('div', 'font-size:14px;line-height:1.6;', text, box);
    return box;
  }
  function barMeter(parent, label, pct, color, valueText) {
    var row = h('div',
      'display:flex;align-items:center;gap:8px;margin:5px 0;font-size:12px;',
      null, parent);
    h('span', 'width:130px;flex:0 0 auto;overflow:hidden;text-overflow:ellipsis;' +
      'white-space:nowrap;', label, row);
    var track = h('div',
      'flex:1;height:10px;border-radius:5px;background:rgba(128,128,128,.28);' +
      'overflow:hidden;', null, row);
    h('div', 'height:100%;width:' + clamp(pct, 0, 100) + '%;background:' +
      (color || '#2f6fed') + ';border-radius:5px;transition:width .35s;', null, track);
    h('span', 'width:110px;text-align:right;flex:0 0 auto;', valueText || '', row);
    return row;
  }
  function tabBar(parent, tabs, activeId, onPick) {
    var bar = h('div', TOOLBAR, null, parent);
    tabs.forEach(function (tab) {
      var b = btn(tab.label, bar, function () { onPick(tab.id); });
      if (tab.id === activeId) b.setAttribute('style', BTN_ON);
    });
    return bar;
  }
  var CHART_COLORS = ['#2f6fed', '#28c840', '#ffb020', '#db2777', '#7e22ce',
    '#0ea5e9', '#f97316', '#14b8a6'];

  /* ---------------------------------------------------------------- */
  /* App 1: 控制台                                                       */
  /* ---------------------------------------------------------------- */

  function openControlApp(args, win) {
    var root = rootBox(win);
    var layout = h('div', 'display:flex;flex:1;min-height:0;', null, root);
    var sidebar = h('div',
      'width:172px;flex:0 0 auto;border-right:1px solid rgba(128,128,128,.3);' +
      'padding:10px 8px;overflow:auto;box-sizing:border-box;', null, layout);
    var content = h('div',
      'flex:1;min-width:0;overflow:auto;padding:14px 18px;box-sizing:border-box;',
      null, layout);
    var status = h('div', STATUSBAR, '', root);
    var sections = [
      { id: 'display', label: '🖥️ 顯示' },
      { id: 'sound', label: '🔊 聲音' },
      { id: 'network', label: '📶 網路（示意）' },
      { id: 'accessibility', label: '♿ 無障礙' },
      { id: 'privacy', label: '🔐 隱私' },
      { id: 'power', label: '🔋 電源' },
      { id: 'shortcuts', label: '⌨️ 快捷鍵' },
      { id: 'storage', label: '💽 儲存空間' }
    ];
    var active = (args && args.section) || 'display';
    if (!sections.some(function (s) { return s.id === active; })) active = 'display';
    var sideButtons = {};
    var netTimer = null;
    var scanTick = 0;

    function refreshStatus() {
      var prefs = getPrefs();
      status.textContent = networkSummary() + '　·　音量 ' +
        (prefs.sound.mute ? '靜音' : prefs.sound.volume + '%') +
        '　·　電池（示意）' + prefs.power.batteryLevel + '%' +
        (prefs.power.charging ? '（充電中）' : '') +
        (isDndActive() ? '　·　🌙 勿擾模式' : '');
    }
    function renderSidebar() {
      sidebar.innerHTML = '';
      h('div', 'font-size:15px;font-weight:700;padding:2px 8px 10px;',
        '🎛️ 控制台', sidebar);
      sections.forEach(function (section) {
        var b = btn(section.label, sidebar, function () {
          active = section.id;
          render();
        });
        b.style.display = 'block';
        b.style.width = '100%';
        b.style.textAlign = 'left';
        b.style.marginBottom = '4px';
        if (section.id === active) b.setAttribute('style',
          BTN_ON + 'display:block;width:100%;text-align:left;margin-bottom:4px;');
        sideButtons[section.id] = b;
      });
      h('div', MUTED + 'padding:10px 8px;line-height:1.55;',
        '標示「示意」的項目為模擬狀態，不會改變真實裝置。', sidebar);
      var resetAll = btn('↺ 全部還原預設', sidebar, function () {
        confirmBox(win, '確定要把所有控制台偏好還原為預設值嗎？', function () {
          resetPrefs();
          resetBindings();
          notify('偏好已還原', '控制台設定已回到預設值。', '🎛️');
          render();
        });
      });
      resetAll.style.display = 'block';
      resetAll.style.width = '100%';
    }
    function prefToggle(parent, path, label, desc) {
      var row = settingRow(parent, label, desc);
      toggleControl(row.control, !!getPref(path), function (value) {
        setPref(path, value);
        refreshStatus();
      });
      return row;
    }
    function renderDisplay() {
      sectionTitle(content, '顯示', '亮度與夜間模式以覆蓋層示意，不改變真實螢幕。');
      var prefs = getPrefs();
      var brightRow = settingRow(content, '亮度（示意）', '降低亮度會在畫面上加一層半透明黑幕。');
      sliderControl(brightRow.control, {
        min: 20, max: 100, value: prefs.display.brightness,
        format: function (v) { return v + '%'; },
        onInput: function (v) { setPref('display.brightness', v); }
      });
      prefToggle(content, 'display.nightLight', '夜間模式', '暖色覆蓋層，減少藍光感（示意）。');
      var nightRow = settingRow(content, '夜間模式強度', '');
      sliderControl(nightRow.control, {
        min: 0, max: 100, value: prefs.display.nightLightStrength,
        format: function (v) { return v + '%'; },
        onInput: function (v) { setPref('display.nightLightStrength', v); }
      });
      var fontRow = settingRow(content, '字體縮放', '調整根字體大小與 --os2-font-scale 變數。');
      sliderControl(fontRow.control, {
        min: 80, max: 160, value: Math.round(prefs.display.fontScale * 100),
        format: function (v) { return v + '%'; },
        onInput: function (v) { setPref('display.fontScale', v / 100); }
      });
      var dimRow = settingRow(content, '桌布變暗', '額外壓暗整個畫面。');
      sliderControl(dimRow.control, {
        min: 0, max: 80, value: prefs.display.wallpaperDim,
        format: function (v) { return v + '%'; },
        onInput: function (v) { setPref('display.wallpaperDim', v); }
      });
      prefToggle(content, 'display.animations', '動畫效果', '關閉後停用所有 CSS 轉場與動畫。');
      prefToggle(content, 'display.transparency', '透明效果', '關閉後移除視窗毛玻璃模糊。');
      var preview = h('div', CARD + 'margin-top:14px;', null, content);
      h('div', 'font-weight:700;margin-bottom:6px;', '即時預覽', preview);
      h('div', 'line-height:1.7;',
        'WhiskyBoss Everything 控制台 — 這段文字會即時反映字體縮放、' +
        '高對比與色盲濾鏡設定。The quick brown fox jumps over the lazy dog 0123456789。',
        preview);
      var swatches = h('div', 'display:flex;gap:6px;margin-top:10px;', null, preview);
      ['#ff3b30', '#ff9500', '#ffcc00', '#28c840', '#0ea5e9', '#2f6fed', '#7e22ce']
        .forEach(function (color) {
          h('div', 'flex:1;height:26px;border-radius:6px;background:' + color + ';',
            null, swatches);
        });
    }
    function renderSound() {
      sectionTitle(content, '聲音', '音量影響本模組的介面音效（WebAudio 合成）。');
      var prefs = getPrefs();
      var volRow = settingRow(content, '音量', '');
      sliderControl(volRow.control, {
        min: 0, max: 100, value: prefs.sound.volume,
        format: function (v) { return v + '%'; },
        onInput: function (v) {
          setPref('sound.volume', v);
          if (v > 0) setPref('sound.mute', false);
          refreshStatus();
        }
      });
      prefToggle(content, 'sound.mute', '靜音', '');
      prefToggle(content, 'sound.uiSounds', '介面音效', '按鈕點按等操作音。');
      prefToggle(content, 'sound.notifySound', '通知音效', '新通知到達時播放提示音。');
      prefToggle(content, 'sound.startupSound', '開機音效', '下次載入時播放開機旋律。');
      var testRow = settingRow(content, '測試音效', '依目前音量播放。');
      btn('🔔 通知音', testRow.control, function () { playUiSound('notify'); });
      btn('🎵 開機音', testRow.control, function () { playUiSound('startup'); });
      btn('⚠️ 錯誤音', testRow.control, function () { playUiSound('error'); });
    }
    function renderNetwork() {
      sectionTitle(content, '網路（示意）',
        'Wi-Fi 掃描、連線與流量皆為模擬資料，不影響真實網路。');
      var state = getNetworkState();
      var wifiRow = settingRow(content, 'Wi-Fi', networkSummary(state));
      toggleControl(wifiRow.control, state.wifiOn && !state.airplaneMode,
        function (value) {
          var result = netDo(value ? 'wifi-on' : 'wifi-off');
          setPref('network.wifiOn', value);
          if (!result.ok) notify('Wi-Fi', result.error, '📶');
          render();
        });
      var airRow = settingRow(content, '飛航模式', '開啟後中斷所有（示意）無線連線。');
      toggleControl(airRow.control, state.airplaneMode, function (value) {
        netDo(value ? 'airplane-on' : 'airplane-off');
        setPref('network.airplaneMode', value);
        render();
      });
      prefToggle(content, 'network.autoConnect', '自動連接已知網路', '');
      prefToggle(content, 'network.metered', '計量連線', '標記此連線為計量，應用程式應節省流量。');
      prefToggle(content, 'network.hotspot', '行動熱點（示意）', '分享此裝置的（示意）連線。');

      var info = h('div', CARD + 'margin:14px 0;', null, content);
      h('div', 'font-weight:700;margin-bottom:6px;', '目前連線', info);
      if (state.status === 'connected') {
        var net = findNetwork(state.currentSsid);
        h('div', 'line-height:1.8;font-size:13px;',
          state.currentSsid + '　·　IP ' + (state.ip || '—') + '（示意）' +
          (net ? '　·　' + net.band + '　·　頻道 ' + net.channel +
            '　·　' + net.security : ''), info);
        btn('中斷連線', info, function () {
          netDo('disconnect');
          render();
        });
      } else {
        h('div', MUTED, networkSummary(state), info);
      }
      var usage = state.usage;
      h('div', 'font-weight:700;margin:12px 0 4px;', '數據用量（示意）', info);
      barMeter(info, '下載（累計）', clamp(usage.down / (512 * 1024 * 1024) * 100, 0, 100),
        '#2f6fed', fmtBytes(usage.down));
      barMeter(info, '上傳（累計）', clamp(usage.up / (512 * 1024 * 1024) * 100, 0, 100),
        '#28c840', fmtBytes(usage.up));
      h('div', MUTED, '本次連線：↓ ' + fmtBytes(usage.sessionDown) +
        '　↑ ' + fmtBytes(usage.sessionUp), info);
      btn('↺ 重設用量計數', info, function () {
        netDo('reset-usage');
        render();
      });

      h('div', 'font-weight:700;margin:14px 0 6px;', '可用網路', content);
      var networks = scanNetworks(state, scanTick);
      if (!networks.length) {
        emptyState(content, '📴', state.airplaneMode ?
          '飛航模式開啟中，沒有可用網路。' : 'Wi-Fi 已關閉。');
      }
      networks.forEach(function (net) {
        var row = h('div', CARD + 'margin-bottom:8px;display:flex;' +
          'align-items:center;gap:10px;', null, content);
        var bars = signalBars(net.signal);
        h('div', 'font-size:18px;width:34px;text-align:center;',
          ['▁', '▂', '▄', '▆', '█'][bars], row);
        var text = h('div', 'flex:1;min-width:0;', null, row);
        h('div', 'font-size:14px;font-weight:' + (net.connected ? '700' : '400') + ';',
          net.ssid + (net.connected ? '（已連接）' : '') +
          (net.known && !net.connected ? '（已知）' : ''), text);
        h('div', MUTED, net.security + '　·　' + net.band + '　·　訊號 ' +
          net.signal + '%（' + signalLabel(net.signal) + '）', text);
        if (net.connected) {
          btn('中斷', row, function () { netDo('disconnect'); render(); });
        } else {
          var passwordInput = null;
          if (net.security !== '開放' && !net.known) {
            passwordInput = h('input', INPUT + 'width:130px;', null, row);
            passwordInput.type = 'password';
            passwordInput.placeholder = '密碼（≥8 字元）';
          }
          btn('連接', row, function () {
            var result = netDo({ type: 'connect', ssid: net.ssid,
              password: passwordInput ? passwordInput.value : '' });
            if (!result.ok) {
              notify('連線失敗', result.error, '📶');
              return;
            }
            render();
            setTimeout(function () {
              var done = netDo('connect-success');
              if (done.ok) {
                notify('已連接到 ' + net.ssid, 'IP ' + done.state.ip + '（示意）', '📶');
              }
              if (active === 'network') render();
              refreshStatus();
            }, 900);
          });
        }
        if (net.known) {
          btn('忘記', row, function () {
            netDo({ type: 'forget', ssid: net.ssid });
            render();
          }, '忘記此網路', BTN_DANGER);
        }
      });
      if (state.history.length) {
        h('div', 'font-weight:700;margin:14px 0 6px;', '連線紀錄', content);
        state.history.slice(-8).reverse().forEach(function (entry) {
          h('div', MUTED + 'padding:2px 0;',
            fmtTime(entry.time) + '　' + entry.event +
            (entry.detail ? '　' + entry.detail : ''), content);
        });
      }
    }
    function renderAccessibility() {
      sectionTitle(content, '無障礙', '讓介面更容易看、更容易操作。');
      prefToggle(content, 'accessibility.highContrast', '高對比',
        '提高對比並加粗邊框。');
      prefToggle(content, 'accessibility.largeText', '大字體',
        '在字體縮放之上再放大 22%。');
      prefToggle(content, 'accessibility.reduceMotion', '減少動態效果',
        '停用轉場與動畫。');
      prefToggle(content, 'accessibility.focusHighlight', '焦點醒目標示',
        '鍵盤焦點以橘色外框標示。');
      prefToggle(content, 'accessibility.screenReaderHints', '螢幕閱讀器提示',
        '以 aria-live 區域播報重要事件。');
      prefToggle(content, 'accessibility.stickyKeys', '相黏鍵（示意）',
        '逐一按下修飾鍵即可組合（示意開關）。');
      prefToggle(content, 'accessibility.slowKeys', '慢速鍵（示意）',
        '按鍵需按住一小段時間才生效（示意開關）。');
      var cbRow = settingRow(content, '色盲濾鏡',
        '以 SVG 色彩矩陣模擬不同色覺，協助檢查介面可辨識度。');
      var options = Object.keys(COLORBLIND_FILTERS).map(function (key) {
        return { value: key, label: COLORBLIND_FILTERS[key].label };
      });
      selectControl(cbRow.control, options,
        getPref('accessibility.colorBlindFilter'), function (value) {
          setPref('accessibility.colorBlindFilter', value);
        });
      var preview = h('div', CARD + 'margin-top:14px;', null, content);
      h('div', 'font-weight:700;margin-bottom:8px;', '色彩預覽', preview);
      var grid = h('div', 'display:grid;grid-template-columns:repeat(7,1fr);gap:6px;',
        null, preview);
      ['#ff3b30', '#ff9500', '#ffcc00', '#28c840', '#0ea5e9', '#2f6fed', '#7e22ce',
        '#db2777', '#14b8a6', '#84cc16', '#f97316', '#6366f1', '#78716c', '#111827']
        .forEach(function (color) {
          var cell = h('div',
            'height:34px;border-radius:6px;background:' + color + ';' +
            'color:#fff;font-size:10px;display:flex;align-items:flex-end;padding:3px;',
            color, grid);
          cell.title = color;
        });
      h('div', MUTED + 'margin-top:8px;line-height:1.55;',
        '提示：狀態不要只靠顏色區分，同時加上圖示或文字，色覺不同的人也看得懂。',
        preview);
    }
    function renderPrivacy() {
      sectionTitle(content, '隱私', '所有資料都只存在這台裝置的瀏覽器儲存空間。');
      prefToggle(content, 'privacy.telemetry', '傳送使用統計',
        '預設關閉。本站為示意，開啟也不會真的傳送。');
      prefToggle(content, 'privacy.crashReports', '傳送當機報告', '預設關閉（示意）。');
      prefToggle(content, 'privacy.locationServices', '定位服務（示意）',
        '允許應用程式取得（示意）位置。');
      prefToggle(content, 'privacy.clipboardHistory', '剪貼簿歷史記錄',
        '關閉後不再自動記錄複製內容（手動新增仍可）。');
      prefToggle(content, 'privacy.notificationArchive', '通知封存',
        '關閉後通知中心只顯示目前工作階段的通知。');
      var usageCard = h('div', CARD + 'margin-top:14px;', null, content);
      h('div', 'font-weight:700;margin-bottom:6px;', '本機資料', usageCard);
      var os2Keys = sKeys().filter(function (k) { return k.indexOf('os2:') === 0; });
      var usageText = 'os2:* 儲存鍵 ' + os2Keys.length + ' 個';
      try {
        if (KOS.storage && KOS.storage.usage) {
          var usage = KOS.storage.usage();
          usageText += '　·　全部儲存約 ' + fmtBytes(usage.bytes) +
            '（' + usage.keys + ' 鍵' + (usage.persistent ? '，持久化' : '，僅記憶體') + '）';
        }
      } catch (e) { /* ignore */ }
      h('div', 'font-size:13px;line-height:1.7;margin-bottom:10px;', usageText, usageCard);
      var actions = h('div', 'display:flex;gap:8px;flex-wrap:wrap;', null, usageCard);
      btn('清除剪貼簿歷史', actions, function () {
        confirmBox(win, '確定清除全部剪貼簿歷史（保留釘選）嗎？', function () {
          var removed = clearClipboard(true);
          notify('剪貼簿已清除', '移除了 ' + removed + ' 筆記錄。', '📋');
          render();
        });
      });
      btn('清除通知封存', actions, function () {
        confirmBox(win, '確定清除全部通知封存嗎？', function () {
          var removed = clearNotifications(false);
          notify('通知已清除', '移除了 ' + removed + ' 筆封存。', '🔔');
          render();
        });
      });
      btn('清除全部 os2 資料', actions, function () {
        confirmBox(win,
          '確定清除全部 os2:* 資料嗎？偏好、快捷鍵、剪貼簿、通知封存都會回到預設。',
          function () {
            var keys = clearOs2Data();
            notify('資料已清除', '移除了 ' + keys.length + ' 個儲存鍵。', '🔐');
            render();
          });
      }, null, BTN_DANGER);
    }
    function renderPower() {
      sectionTitle(content, '電源', '電池與睡眠皆為示意狀態。');
      var prefs = getPrefs();
      var batteryCard = h('div', CARD + 'margin-bottom:12px;', null, content);
      h('div', 'font-size:30px;font-weight:700;',
        (prefs.power.charging ? '⚡ ' : '🔋 ') + prefs.power.batteryLevel + '%',
        batteryCard);
      barMeter(batteryCard, '電量（示意）', prefs.power.batteryLevel,
        prefs.power.batteryLevel < 20 ? '#ff3b30' : '#28c840',
        prefs.power.charging ? '充電中' : '使用電池');
      var levelRow = settingRow(batteryCard, '調整示意電量', '');
      sliderControl(levelRow.control, {
        min: 0, max: 100, value: prefs.power.batteryLevel,
        format: function (v) { return v + '%'; },
        onInput: function (v) {
          setPref('power.batteryLevel', v);
          refreshStatus();
        }
      });
      prefToggle(content, 'power.charging', '充電中（示意）', '');
      prefToggle(content, 'power.batterySaver', '省電模式（示意）',
        '開啟後停用動畫與透明效果。');
      var lockRow = settingRow(content, '自動鎖定',
        '閒置超過此時間自動鎖定（示意）。0 = 永不。');
      selectControl(lockRow.control, [
        { value: 0, label: '永不' }, { value: 1, label: '1 分鐘' },
        { value: 5, label: '5 分鐘' }, { value: 10, label: '10 分鐘' },
        { value: 15, label: '15 分鐘' }, { value: 30, label: '30 分鐘' },
        { value: 60, label: '1 小時' }
      ], prefs.power.autoLockMinutes, function (value) {
        setPref('power.autoLockMinutes', Number(value));
        resetIdleTimers();
      });
      var sleepRow = settingRow(content, '自動睡眠',
        '閒置超過此時間進入睡眠畫面（示意）。0 = 永不。');
      selectControl(sleepRow.control, [
        { value: 0, label: '永不' }, { value: 5, label: '5 分鐘' },
        { value: 15, label: '15 分鐘' }, { value: 30, label: '30 分鐘' },
        { value: 60, label: '1 小時' }, { value: 120, label: '2 小時' }
      ], prefs.power.sleepMinutes, function (value) {
        setPref('power.sleepMinutes', Number(value));
        resetIdleTimers();
      });
      var actions = h('div', 'display:flex;gap:8px;margin-top:14px;flex-wrap:wrap;',
        null, content);
      btn('🔒 立即鎖定', actions, function () { lockScreen(); });
      btn('💤 立即睡眠（示意）', actions, function () { showSleepScreen(); });
      btn('🌙 切換勿擾模式', actions, function () {
        dispatchAction('toggle-dnd');
        refreshStatus();
      });
    }
    function renderShortcuts() {
      sectionTitle(content, '鍵盤快捷鍵',
        '點「變更」後按下想要的組合鍵。衝突會即時標示。');
      var searchRow = h('div', 'display:flex;gap:8px;margin-bottom:10px;', null, content);
      var search = h('input', INPUT + 'flex:1;', null, searchRow);
      search.type = 'search';
      search.placeholder = '搜尋動作或組合鍵…';
      btn('↺ 還原預設', searchRow, function () {
        confirmBox(win, '確定還原全部快捷鍵為預設嗎？', function () {
          resetBindings();
          render();
        });
      });
      var listBox = h('div', '', null, content);
      var feedback = h('div', 'min-height:20px;font-size:13px;margin:6px 0;',
        '', content);
      function renderList() {
        listBox.innerHTML = '';
        var bindings = getBindings();
        var conflicts = findConflicts(bindings);
        var conflictCombos = {};
        conflicts.forEach(function (c) { conflictCombos[c.combo] = c.actions; });
        var actions = searchActions(search.value);
        if (!actions.length) emptyState(listBox, '⌨️', '找不到符合的動作。');
        actions.forEach(function (action) {
          var combo = bindings[action.id];
          var row = h('div',
            'display:flex;align-items:center;gap:10px;padding:7px 2px;' +
            'border-bottom:1px solid rgba(128,128,128,.18);', null, listBox);
          h('span', 'font-size:17px;width:26px;text-align:center;', action.icon, row);
          var text = h('div', 'flex:1;min-width:0;', null, row);
          h('div', 'font-size:14px;', action.label, text);
          h('div', MUTED, '預設 ' + action.def +
            (combo && conflictCombos[combo] ? '　·　⚠️ 與其他動作衝突' : ''), text);
          var kbd = h('kbd',
            'font-family:ui-monospace,monospace;font-size:12px;padding:4px 8px;' +
            'border:1px solid rgba(128,128,128,.55);border-bottom-width:3px;' +
            'border-radius:6px;background:rgba(128,128,128,.14);min-width:104px;' +
            'text-align:center;' +
            (combo && conflictCombos[combo] ? 'color:#ff6b60;border-color:#ff6b60;' : ''),
            combo || '（未綁定）', row);
          var captureBtn = btn('變更', row, function () {
            kbd.textContent = '請按下組合鍵…（Esc 取消）';
            feedback.textContent = '正在擷取「' + action.label + '」的新組合鍵…';
            function onKey(ev) {
              ev.preventDefault();
              ev.stopPropagation();
              if (ev.key === 'Escape' && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
                document.removeEventListener('keydown', onKey, true);
                feedback.textContent = '已取消變更。';
                renderList();
                return;
              }
              var captured = comboFromEvent(ev);
              if (!captured) return;
              document.removeEventListener('keydown', onKey, true);
              var result = setBinding(action.id, captured.combo);
              feedback.textContent = result.ok ?
                '✅ ' + action.label + ' 已改為 ' + captured.combo :
                '⚠️ ' + (result.error || '設定失敗');
              feedback.style.color = result.ok ? '#28c840' : '#ff9500';
              renderList();
            }
            document.addEventListener('keydown', onKey, true);
          });
          captureBtn.title = '擷取新的組合鍵';
          if (combo) {
            btn('清除', row, function () {
              setBinding(action.id, null);
              feedback.textContent = '已清除「' + action.label + '」的綁定。';
              renderList();
            });
          }
          btn('執行', row, function () { dispatchAction(action.id); },
            '立即執行此動作');
        });
        var checked = validateBindings(bindings);
        checked.warnings.forEach(function (warning) {
          h('div', 'font-size:12px;color:#ff9500;padding:2px 0;',
            '⚠️ ' + warning, listBox);
        });
      }
      search.addEventListener('input', renderList);
      renderList();
    }
    function renderStorage() {
      sectionTitle(content, '儲存空間',
        '虛擬檔案系統用量分析（依資料夾與類型）。');
      var analysis = analyzeStorage();
      var summary = h('div', CARD + 'margin-bottom:12px;', null, content);
      h('div', 'font-size:22px;font-weight:700;',
        fmtBytes(analysis.totalBytes) + '　·　' + analysis.fileCount + ' 個檔案',
        summary);
      if (analysis.storageUsage) {
        h('div', MUTED + 'margin-top:4px;',
          '瀏覽器儲存約 ' + fmtBytes(analysis.storageUsage.bytes) + '（' +
          analysis.storageUsage.keys + ' 鍵）', summary);
      }
      h('div', 'font-weight:700;margin:12px 0 4px;', '依資料夾', content);
      if (!analysis.byFolder.length) emptyState(content, '💽', '檔案系統是空的。');
      analysis.byFolder.slice(0, 12).forEach(function (folder, i) {
        barMeter(content, folder.folder, folder.pct,
          CHART_COLORS[i % CHART_COLORS.length],
          fmtBytes(folder.bytes) + ' · ' + folder.pct + '%');
      });
      h('div', 'font-weight:700;margin:14px 0 4px;', '依類型', content);
      analysis.byType.forEach(function (type, i) {
        barMeter(content, type.label + '（' + type.count + '）', type.pct,
          CHART_COLORS[(i + 2) % CHART_COLORS.length],
          fmtBytes(type.bytes) + ' · ' + type.pct + '%');
      });
      h('div', 'font-weight:700;margin:14px 0 6px;', '最大的檔案', content);
      analysis.largest.slice(0, 10).forEach(function (file) {
        var row = h('div',
          'display:flex;gap:10px;padding:5px 2px;font-size:13px;' +
          'border-bottom:1px solid rgba(128,128,128,.15);', null, content);
        h('span', 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;' +
          'white-space:nowrap;', file.path, row);
        h('span', MUTED, fmtBytes(file.bytes), row);
      });
      var plan = cleanupPlan();
      var cleanupCard = h('div', CARD + 'margin-top:16px;', null, content);
      h('div', 'font-weight:700;margin-bottom:6px;', '清理建議', cleanupCard);
      h('div', 'font-size:13px;line-height:1.8;',
        '快取儲存鍵：' + plan.cacheKeys.length + ' 個' +
        '　·　垃圾桶/快取資料夾：' + plan.trash.length + ' 個' +
        '　·　可回收約 ' + fmtBytes(plan.reclaimableBytes) +
        '　·　舊截圖紀錄：' + plan.oldScreenshotMeta + ' 筆', cleanupCard);
      btn('🧹 執行清理', cleanupCard, function () {
        confirmBox(win, '確定執行清理嗎？將移除快取鍵、垃圾桶內容與舊截圖紀錄。',
          function () {
            var report = runCleanup(plan);
            notify('清理完成',
              '快取鍵 ' + report.cacheKeysRemoved + ' 個、檔案 ' +
              report.trashFilesRemoved + ' 個。', '🧹');
            render();
          });
      });
      btn('🔄 重新分析', cleanupCard, function () { render(); });
    }
    function render() {
      renderSidebar();
      content.innerHTML = '';
      if (netTimer) { clearInterval(netTimer); netTimer = null; }
      if (active === 'display') renderDisplay();
      else if (active === 'sound') renderSound();
      else if (active === 'network') {
        renderNetwork();
        netTimer = setInterval(function () {
          var state = getNetworkState();
          if (state.status === 'connected') {
            netDo({ type: 'tick-usage',
              down: 40000 + Math.random() * 900000,
              up: 8000 + Math.random() * 180000 });
          }
          scanTick++;
          if (active === 'network') renderNetworkInto();
          refreshStatus();
        }, 4000);
      }
      else if (active === 'accessibility') renderAccessibility();
      else if (active === 'privacy') renderPrivacy();
      else if (active === 'power') renderPower();
      else if (active === 'shortcuts') renderShortcuts();
      else if (active === 'storage') renderStorage();
      refreshStatus();
    }
    function renderNetworkInto() {
      content.innerHTML = '';
      renderNetwork();
    }
    if (win.onClose) win.onClose(function () {
      if (netTimer) clearInterval(netTimer);
    });
    render();
  }

  /* ---------------------------------------------------------------- */
  /* App 2: 通知中心                                                     */
  /* ---------------------------------------------------------------- */

  function openNotificationsApp(args, win) {
    var root = rootBox(win);
    var toolbar = h('div', TOOLBAR, null, root);
    h('strong', 'font-size:15px;', '🔔 通知中心', toolbar);
    var search = h('input', INPUT + 'flex:1;min-width:130px;', null, toolbar);
    search.type = 'search';
    search.placeholder = '搜尋通知…';
    var filterSel = selectControl(toolbar, [
      { value: 'all', label: '全部' },
      { value: 'unread', label: '未讀' },
      { value: 'byApp', label: '依應用程式分組' }
    ], 'all', function () { render(); });
    btn('全部標為已讀', toolbar, function () {
      var changed = markNotifRead(null);
      notify('通知中心', '已將 ' + changed + ' 則通知標為已讀。', '🔔');
      render();
    });
    btn('清除已讀', toolbar, function () {
      var removed = clearNotifications(true);
      notify('通知中心', '清除了 ' + removed + ' 則已讀通知。', '🔔');
      render();
    });
    btn('全部清除', toolbar, function () {
      confirmBox(win, '確定清除全部通知（包含封存）嗎？', function () {
        clearNotifications(false);
        render();
      });
    }, null, BTN_DANGER);
    var body = h('div', 'flex:1;overflow:auto;padding:12px 16px;box-sizing:border-box;',
      null, root);
    var status = h('div', STATUSBAR, '', root);

    function renderDndCard(parent) {
      var dnd = getDnd();
      var evaluation = evaluateDnd(dnd);
      var card = h('div', CARD + 'margin-bottom:14px;', null, parent);
      var head = h('div', 'display:flex;align-items:center;gap:10px;', null, card);
      h('div', 'font-weight:700;flex:1;',
        '🌙 勿擾模式' + (evaluation.active ? '（作用中）' : ''), head);
      toggleControl(head, dnd.enabled, function (value) {
        var next = getDnd();
        next.enabled = value;
        saveDnd(next);
        render();
      });
      h('div', MUTED + 'margin:6px 0;line-height:1.55;',
        '開啟後通知仍會封存，但不彈出提示（suppressToasts 旗標）。' +
        '目前狀態：' + (evaluation.active ?
          '作用中（' + (evaluation.reason === 'manual' ? '手動開啟' : '排程') + '）' :
          '未作用'), card);
      var scheduleRow = settingRow(card, '排程', '在指定時段自動開啟，可跨夜。');
      toggleControl(scheduleRow.control, dnd.scheduleEnabled, function (value) {
        var next = getDnd();
        next.scheduleEnabled = value;
        saveDnd(next);
        render();
      });
      var timeRow = settingRow(card, '時段', '例如 22:00 到 07:00（跨夜）。');
      var startInput = h('input', INPUT + 'width:96px;', null, timeRow.control);
      startInput.type = 'time';
      startInput.value = dnd.start;
      h('span', '', '到', timeRow.control);
      var endInput = h('input', INPUT + 'width:96px;', null, timeRow.control);
      endInput.type = 'time';
      endInput.value = dnd.end;
      function saveTimes() {
        var next = getDnd();
        if (parseTimeOfDay(startInput.value) != null) next.start = startInput.value;
        if (parseTimeOfDay(endInput.value) != null) next.end = endInput.value;
        saveDnd(next);
        render();
      }
      startInput.addEventListener('change', saveTimes);
      endInput.addEventListener('change', saveTimes);
      var dayRow = settingRow(card, '星期', '排程適用的日子。');
      var dayLabels = ['日', '一', '二', '三', '四', '五', '六'];
      dayLabels.forEach(function (label, day) {
        var b = btn(label, dayRow.control, function () {
          var next = getDnd();
          var idx = next.days.indexOf(day);
          if (idx >= 0) next.days.splice(idx, 1);
          else next.days.push(day);
          saveDnd(next);
          render();
        });
        if (dnd.days.indexOf(day) >= 0) b.setAttribute('style', BTN_ON);
        b.style.padding = '4px 8px';
      });
      var priorityRow = settingRow(card, '允許重要通知',
        '勿擾期間仍彈出 🚨 高優先通知。');
      toggleControl(priorityRow.control, dnd.allowPriority, function (value) {
        var next = getDnd();
        next.allowPriority = value;
        saveDnd(next);
      });
      btn('📨 傳送測試通知', card, function () {
        notify('測試通知', '這是一則來自通知中心的測試訊息。', '🔔');
        setTimeout(render, 60);
      });
    }
    function renderStats(parent, stats) {
      var card = h('div', CARD + 'margin-bottom:14px;', null, parent);
      h('div', 'font-weight:700;margin-bottom:8px;', '📈 統計', card);
      var grid = h('div',
        'display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px;',
        null, card);
      [
        ['今天', stats.today], ['未讀', stats.unread], ['總封存', stats.total],
        ['最忙時段', stats.busiestHour == null ? '—' : stats.busiestHour + ':00']
      ].forEach(function (pair) {
        var cell = h('div', CARD + 'text-align:center;padding:8px;', null, grid);
        h('div', 'font-size:21px;font-weight:700;', String(pair[1]), cell);
        h('div', MUTED, pair[0], cell);
      });
      var canvas = h('canvas', 'width:100%;height:110px;display:block;margin-top:10px;',
        null, card);
      requestAnimationFrame(function () { drawHourChart(canvas, stats.byHour); });
      if (stats.byApp.length) {
        h('div', 'font-weight:700;margin:10px 0 4px;', '依應用程式', card);
        var max = Math.max.apply(null, stats.byApp.map(function (a) { return a.count; }));
        stats.byApp.slice(0, 8).forEach(function (app, i) {
          barMeter(card, app.app, max ? app.count / max * 100 : 0,
            CHART_COLORS[i % CHART_COLORS.length],
            app.count + ' 則' + (app.unread ? '（未讀 ' + app.unread + '）' : ''));
        });
      }
    }
    function drawHourChart(canvas, byHour) {
      var w = canvas.clientWidth || 640;
      var hgt = 110;
      canvas.width = w;
      canvas.height = hgt;
      var ctx = canvas.getContext('2d');
      var max = Math.max(1, Math.max.apply(null, byHour));
      var barW = w / 24;
      byHour.forEach(function (count, hour) {
        var bh = count / max * (hgt - 34);
        ctx.fillStyle = hour === new Date().getHours() ? '#ffb020' : '#2f6fed';
        ctx.fillRect(hour * barW + 2, hgt - 20 - bh, barW - 4, bh);
        if (hour % 3 === 0) {
          ctx.fillStyle = 'rgba(160,170,190,.95)';
          ctx.font = '10px system-ui, sans-serif';
          ctx.fillText(String(hour), hour * barW + 3, hgt - 6);
        }
        if (count > 0) {
          ctx.fillStyle = 'rgba(220,228,240,.95)';
          ctx.font = '10px system-ui, sans-serif';
          ctx.fillText(String(count), hour * barW + 3, hgt - 24 - bh);
        }
      });
      ctx.fillStyle = 'rgba(160,170,190,.95)';
      ctx.font = '11px system-ui, sans-serif';
      ctx.fillText('依小時分佈（全部封存）', 4, 13);
    }
    function noteRow(parent, note) {
      var row = h('div', CARD + 'margin-bottom:8px;display:flex;gap:10px;' +
        (note.read ? 'opacity:.72;' : 'border-color:rgba(47,111,237,.65);'),
        null, parent);
      h('div', 'font-size:22px;width:34px;text-align:center;', note.icon, row);
      var text = h('div', 'flex:1;min-width:0;', null, row);
      var titleRow = h('div', 'display:flex;gap:8px;align-items:baseline;', null, text);
      h('strong', 'font-size:14px;flex:1;min-width:0;', note.title || '（無標題）',
        titleRow);
      if (!note.read) {
        h('span', 'color:#2f6fed;font-size:11px;font-weight:700;', '● 未讀', titleRow);
      }
      if (note.body) {
        h('div', 'font-size:13px;line-height:1.55;margin-top:2px;', note.body, text);
      }
      h('div', MUTED + 'margin-top:4px;',
        note.app + '　·　' + relTime(note.time) + '　·　' + fmtDateTime(note.time), text);
      var actions = h('div', 'display:flex;flex-direction:column;gap:5px;', null, row);
      if (!note.read) {
        btn('已讀', actions, function () { markNotifRead(note.id); render(); });
      }
      btn('刪除', actions, function () { removeNotification(note.id); render(); },
        null, BTN_DANGER);
    }
    function render() {
      body.innerHTML = '';
      renderDndCard(body);
      var all = allNotifications();
      renderStats(body, notificationStats(all));
      var filtered = searchNotifications(all, search.value, {
        unreadOnly: filterSel.value === 'unread'
      });
      if (!filtered.length) {
        emptyState(body, '🔕', search.value ?
          '找不到符合「' + search.value + '」的通知。' : '目前沒有通知。');
      } else if (filterSel.value === 'byApp') {
        groupNotificationsByApp(filtered).forEach(function (group) {
          h('div', 'font-weight:700;margin:14px 0 8px;',
            group.app + '（' + group.items.length +
            (group.unread ? '，未讀 ' + group.unread : '') + '）', body);
          group.items.forEach(function (note) { noteRow(body, note); });
        });
      } else {
        groupNotificationsByDay(filtered).forEach(function (group) {
          h('div', 'font-weight:700;margin:14px 0 8px;',
            group.label + '（' + group.items.length +
            (group.unread ? '，未讀 ' + group.unread : '') + '）', body);
          group.items.forEach(function (note) { noteRow(body, note); });
        });
      }
      var stats = notificationStats(all);
      status.textContent = '共 ' + stats.total + ' 則 · 今天 ' + stats.today +
        ' 則 · 未讀 ' + stats.unread + ' 則' +
        (isDndActive() ? ' · 🌙 勿擾作用中（提示已靜默）' : '');
    }
    search.addEventListener('input', render);
    var offNotify = busOn('notify', function () { setTimeout(render, 30); });
    if (win.onClose) win.onClose(function () {
      if (typeof offNotify === 'function') offNotify();
    });
    render();
  }

  /* ---------------------------------------------------------------- */
  /* App 3: 剪貼簿管理員                                                 */
  /* ---------------------------------------------------------------- */

  function openClipboardApp(args, win) {
    var root = rootBox(win);
    var activeTab = 'history';
    var toolbarHost = h('div', '', null, root);
    var body = h('div', 'flex:1;overflow:auto;padding:12px 16px;box-sizing:border-box;',
      null, root);
    var status = h('div', STATUSBAR, '', root);
    var searchText = '';
    var typeFilter = 'all';
    var editingSnippet = null;

    function renderToolbar() {
      toolbarHost.innerHTML = '';
      tabBar(toolbarHost, [
        { id: 'history', label: '📋 歷史記錄' },
        { id: 'snippets', label: '⭐ 常用片段' }
      ], activeTab, function (id) { activeTab = id; render(); });
    }
    function copyAndReport(text, label) {
      copyText(text).then(function (ok) {
        notify(ok ? '已複製' : '複製失敗',
          ok ? (label || clipPreview(text, 60)) : '瀏覽器拒絕存取剪貼簿。',
          ok ? '📋' : '⚠️');
        if (ok) addClip(text, '剪貼簿管理員');
        render();
      });
    }
    function renderHistory() {
      var addCard = h('div', CARD + 'margin-bottom:12px;', null, body);
      h('div', 'font-weight:700;margin-bottom:8px;', '手動新增', addCard);
      var textarea = h('textarea', INPUT + 'width:100%;min-height:64px;resize:vertical;',
        null, addCard);
      textarea.placeholder = '貼上或輸入要保存的文字、連結、顏色或程式碼…';
      var addRow = h('div', 'display:flex;gap:8px;margin-top:8px;flex-wrap:wrap;',
        null, addCard);
      btn('＋ 加入歷史', addRow, function () {
        if (!trim(textarea.value)) {
          notify('剪貼簿', '內容不可為空。', '📋');
          return;
        }
        var result = addClip(textarea.value, '手動');
        notify('已加入剪貼簿歷史',
          '類型：' + CLIP_TYPES[result.entry.type].label +
          (result.deduped ? '（已存在，移到最上方）' : ''), '📋');
        textarea.value = '';
        render();
      });
      btn('📥 從系統剪貼簿讀取', addRow, function () {
        try {
          if (navigator.clipboard && navigator.clipboard.readText) {
            navigator.clipboard.readText().then(function (text) {
              if (text) { addClip(text, '系統剪貼簿'); render(); }
              else notify('剪貼簿', '系統剪貼簿是空的。', '📋');
            }, function () {
              notify('讀取失敗', '瀏覽器需要授權才能讀取剪貼簿。', '⚠️');
            });
            return;
          }
        } catch (e) { /* ignore */ }
        notify('不支援', '此瀏覽器不支援讀取系統剪貼簿。', '⚠️');
      });
      btn('清除未釘選', addRow, function () {
        confirmBox(win, '確定清除全部未釘選的剪貼簿歷史嗎？', function () {
          var removed = clearClipboard(true);
          notify('剪貼簿', '移除了 ' + removed + ' 筆。', '📋');
          render();
        });
      }, null, BTN_DANGER);

      var filterRow = h('div', 'display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap;',
        null, body);
      var search = h('input', INPUT + 'flex:1;min-width:140px;', null, filterRow);
      search.type = 'search';
      search.placeholder = '搜尋歷史記錄…';
      search.value = searchText;
      search.addEventListener('input', function () {
        searchText = search.value;
        renderList();
      });
      var typeOptions = [{ value: 'all', label: '全部類型' }].concat(
        Object.keys(CLIP_TYPES).map(function (key) {
          return { value: key, label: CLIP_TYPES[key].icon + ' ' + CLIP_TYPES[key].label };
        }));
      selectControl(filterRow, typeOptions, typeFilter, function (value) {
        typeFilter = value;
        renderList();
      });
      var listBox = h('div', '', null, body);
      function renderList() {
        listBox.innerHTML = '';
        var items = searchClipboard(getClipboard(), searchText, typeFilter);
        if (!items.length) {
          emptyState(listBox, '📋',
            '尚無記錄。複製任何文字後會自動出現在這裡（需開啟隱私設定中的剪貼簿歷史）。');
        }
        items.forEach(function (entry) {
          var type = CLIP_TYPES[entry.type] || CLIP_TYPES.text;
          var row = h('div', CARD + 'margin-bottom:8px;display:flex;gap:10px;' +
            (entry.pinned ? 'border-color:rgba(255,176,32,.75);' : ''), null, listBox);
          if (entry.type === 'color') {
            var swatch = h('div',
              'width:38px;height:38px;border-radius:8px;flex:0 0 auto;' +
              'border:1px solid rgba(128,128,128,.5);', null, row);
            swatch.style.background = trim(entry.text);
          } else {
            h('div', 'font-size:21px;width:38px;text-align:center;', type.icon, row);
          }
          var text = h('div', 'flex:1;min-width:0;', null, row);
          var preview = h('div',
            'font-size:13px;line-height:1.55;word-break:break-word;' +
            (entry.type === 'code' ?
              'font-family:ui-monospace,monospace;white-space:pre-wrap;' : ''),
            clipPreview(entry.text, entry.type === 'code' ? 320 : 220), text);
          preview.title = entry.text;
          var stats = textStats(entry.text);
          h('div', MUTED + 'margin-top:4px;',
            type.label + '　·　' + relTime(entry.time) + '　·　' +
            stats.chars + ' 字元 / ' + stats.lines + ' 行　·　來源：' +
            entry.source + (entry.pinned ? '　·　📌 已釘選' : ''), text);
          var actions = h('div',
            'display:flex;flex-direction:column;gap:5px;flex:0 0 auto;', null, row);
          btn('複製', actions, function () { copyAndReport(entry.text); });
          btn(entry.pinned ? '取消釘選' : '📌 釘選', actions, function () {
            toggleClipPin(entry.id);
            render();
          });
          if (entry.type === 'url') {
            btn('開啟連結', actions, function () {
              var url = trim(entry.text);
              if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
              try { window.open(url, '_blank', 'noopener'); } catch (e) { /* ignore */ }
            });
          }
          btn('存為片段', actions, function () {
            editingSnippet = {
              id: null, title: clipPreview(entry.text, 28),
              text: entry.text, tags: []
            };
            activeTab = 'snippets';
            render();
          });
          btn('刪除', actions, function () {
            removeClip(entry.id);
            render();
          }, null, BTN_DANGER);
        });
        var stats = clipboardStats(getClipboard());
        status.textContent = '共 ' + stats.total + ' 筆（釘選 ' + stats.pinned +
          '）· 約 ' + fmtBytes(stats.bytes) + ' · 上限 ' + CLIP_MAX + ' 筆';
      }
      renderList();
    }
    function renderSnippets() {
      var form = h('div', CARD + 'margin-bottom:12px;', null, body);
      h('div', 'font-weight:700;margin-bottom:8px;',
        editingSnippet && editingSnippet.id ? '✏️ 編輯片段' : '＋ 新增片段', form);
      var titleInput = h('input', INPUT + 'width:100%;margin-bottom:8px;', null, form);
      titleInput.placeholder = '片段標題';
      titleInput.value = editingSnippet ? editingSnippet.title : '';
      var textInput = h('textarea', INPUT + 'width:100%;min-height:80px;resize:vertical;',
        null, form);
      textInput.placeholder = '片段內容…';
      textInput.value = editingSnippet ? editingSnippet.text : '';
      var tagsInput = h('input', INPUT + 'width:100%;margin-top:8px;', null, form);
      tagsInput.placeholder = '標籤（逗號分隔）';
      tagsInput.value = editingSnippet ? editingSnippet.tags.join(', ') : '';
      var formRow = h('div', 'display:flex;gap:8px;margin-top:10px;', null, form);
      btn('💾 儲存片段', formRow, function () {
        var result = upsertSnippet({
          id: editingSnippet ? editingSnippet.id : null,
          title: titleInput.value,
          text: textInput.value,
          tags: tagsInput.value.split(/[,，]/)
        });
        if (!result.ok) {
          notify('片段', result.error, '⚠️');
          return;
        }
        editingSnippet = null;
        notify('片段已儲存', result.snippet.title, '⭐');
        render();
      });
      if (editingSnippet) {
        btn('取消編輯', formRow, function () {
          editingSnippet = null;
          render();
        });
      }
      var searchRow = h('div', 'margin-bottom:12px;', null, body);
      var search = h('input', INPUT + 'width:100%;', null, searchRow);
      search.type = 'search';
      search.placeholder = '搜尋片段標題、內容或標籤…';
      var listBox = h('div', '', null, body);
      function renderList() {
        listBox.innerHTML = '';
        var items = searchSnippets(getSnippets(), search.value);
        if (!items.length) emptyState(listBox, '⭐', '尚無片段，先在上方新增一個吧。');
        items.forEach(function (snippet) {
          var row = h('div', CARD + 'margin-bottom:8px;', null, listBox);
          var head = h('div', 'display:flex;align-items:center;gap:8px;', null, row);
          h('strong', 'flex:1;font-size:14px;', snippet.title, head);
          snippet.tags.forEach(function (tag) {
            h('span',
              'font-size:11px;padding:2px 7px;border-radius:99px;' +
              'background:rgba(47,111,237,.2);', tag, head);
          });
          h('div',
            'font-size:13px;line-height:1.6;margin:7px 0;white-space:pre-wrap;' +
            'word-break:break-word;', clipPreview(snippet.text, 420), row);
          h('div', MUTED, '使用 ' + snippet.uses + ' 次　·　更新於 ' +
            relTime(snippet.updated), row);
          var actions = h('div', 'display:flex;gap:7px;margin-top:9px;flex-wrap:wrap;',
            null, row);
          btn('📋 複製使用', actions, function () {
            var used = useSnippet(snippet.id);
            if (used) copyAndReport(used.text, used.title);
          });
          btn('✏️ 編輯', actions, function () {
            editingSnippet = clone(snippet);
            render();
          });
          btn('刪除', actions, function () {
            confirmBox(win, '確定刪除片段「' + snippet.title + '」嗎？', function () {
              removeSnippet(snippet.id);
              render();
            });
          }, null, BTN_DANGER);
        });
        status.textContent = '共 ' + getSnippets().length + ' 個常用片段';
      }
      search.addEventListener('input', renderList);
      renderList();
    }
    function render() {
      renderToolbar();
      body.innerHTML = '';
      if (activeTab === 'history') renderHistory();
      else renderSnippets();
    }
    render();
  }

  /* ---------------------------------------------------------------- */
  /* App 4: 截圖工具                                                     */
  /* ---------------------------------------------------------------- */

  function openScreenshotApp(args, win) {
    var root = rootBox(win);
    var toolbar = h('div', TOOLBAR, null, root);
    h('strong', 'font-size:15px;', '📸 截圖工具', toolbar);
    var modeSel = selectControl(toolbar, [
      { value: 'fullscreen', label: '全螢幕（示意）' },
      { value: 'window', label: '最上層視窗' },
      { value: 'region', label: '區域標示' }
    ], 'fullscreen', function () { capture(); });
    var delaySel = selectControl(toolbar, [
      { value: 0, label: '立即' }, { value: 3, label: '延遲 3 秒' },
      { value: 5, label: '延遲 5 秒' }
    ], 0, function () {});
    btn('📸 擷取', toolbar, function () {
      var delay = Number(delaySel.value) || 0;
      if (!delay) { capture(); return; }
      status.textContent = '將在 ' + delay + ' 秒後擷取…';
      setTimeout(capture, delay * 1000);
    });
    btn('⬇️ 下載 PNG', toolbar, downloadPng);
    btn('💾 存到 Pictures', toolbar, saveToVfs);
    btn('📋 複製圖片', toolbar, copyImage);
    var toolBar2 = h('div', TOOLBAR, null, root);
    h('span', MUTED, '標註：', toolBar2);
    var tool = 'pen';
    var toolButtons = {};
    [['pen', '✏️ 畫筆'], ['rect', '▭ 矩形'], ['arrow', '↗ 箭頭'],
      ['text', 'T 文字'], ['blur', '🌫️ 模糊區域']].forEach(function (pair) {
      var b = btn(pair[1], toolBar2, function () {
        tool = pair[0];
        paintTools();
      });
      toolButtons[pair[0]] = b;
    });
    function paintTools() {
      Object.keys(toolButtons).forEach(function (key) {
        toolButtons[key].setAttribute('style', key === tool ? BTN_ON : BTN);
      });
    }
    paintTools();
    var colorInput = h('input', 'width:38px;height:30px;padding:0;border:none;' +
      'background:transparent;cursor:pointer;', null, toolBar2);
    colorInput.type = 'color';
    colorInput.value = '#ff3b30';
    var widthSel = selectControl(toolBar2, [
      { value: 2, label: '細' }, { value: 4, label: '中' },
      { value: 8, label: '粗' }, { value: 14, label: '特粗' }
    ], 4, function () {});
    var textInput = h('input', INPUT + 'width:150px;', null, toolBar2);
    textInput.placeholder = '文字標註內容';
    btn('↩️ 復原標註', toolBar2, undo);
    btn('清除標註', toolBar2, function () {
      annotations = [];
      redraw();
    });
    var body = h('div', 'flex:1;overflow:auto;padding:12px;box-sizing:border-box;',
      null, root);
    var canvasWrap = h('div', CARD + 'padding:8px;text-align:center;', null, body);
    var canvas = h('canvas',
      'max-width:100%;height:auto;border-radius:8px;cursor:crosshair;' +
      'touch-action:none;background:#111;', null, canvasWrap);
    h('div', MUTED + 'margin-top:8px;line-height:1.55;',
      '這是依目前視窗清單「示意繪製」的桌面快照（桌布漸層 + 視窗方框 + 工作列），' +
      '不是真實螢幕像素擷取。標註後可下載 PNG 或存入虛擬檔案系統。', canvasWrap);
    var galleryBox = h('div', 'margin-top:14px;', null, body);
    var status = h('div', STATUSBAR, '', root);
    var annotations = [];
    var undoStack = [];
    var currentPlan = null;
    var drawing = null;

    function capture() {
      var viewportW = window.innerWidth || 1280;
      var viewportH = window.innerHeight || 800;
      currentPlan = planSnapshot(snapshotWindowsInput(), {
        mode: modeSel.value,
        width: Math.min(1600, Math.max(960, viewportW)),
        height: Math.min(1000, Math.max(600, viewportH)),
        viewportWidth: viewportW,
        viewportHeight: viewportH,
        region: { x: 160, y: 120, w: 560, h: 340 }
      });
      annotations = [];
      undoStack = [];
      redraw();
      status.textContent = '已擷取（示意）· ' + currentPlan.width + '×' +
        currentPlan.height + ' · ' + currentPlan.windowCount + ' 個視窗 · ' +
        fmtTime(currentPlan.time);
      renderGallery();
    }
    function redraw() {
      if (!currentPlan) return;
      renderSnapshot(canvas, currentPlan);
      var ctx = canvas.getContext('2d');
      annotations.forEach(function (anno) { drawAnnotation(ctx, anno, canvas); });
    }
    function pushUndo() {
      undoStack.push(clone(annotations));
      if (undoStack.length > 30) undoStack.shift();
    }
    function undo() {
      if (!undoStack.length) {
        status.textContent = '沒有可復原的標註。';
        return;
      }
      annotations = undoStack.pop();
      redraw();
      status.textContent = '已復原，目前 ' + annotations.length + ' 個標註。';
    }
    function canvasPoint(ev) {
      var rect = canvas.getBoundingClientRect();
      return {
        x: (ev.clientX - rect.left) * canvas.width / rect.width,
        y: (ev.clientY - rect.top) * canvas.height / rect.height
      };
    }
    canvas.addEventListener('pointerdown', function (ev) {
      if (!currentPlan) return;
      var point = canvasPoint(ev);
      pushUndo();
      if (tool === 'text') {
        var text = trim(textInput.value);
        if (!text) {
          undoStack.pop();
          status.textContent = '請先在上方輸入文字標註內容。';
          textInput.focus();
          return;
        }
        annotations.push(createAnnotation('text', {
          x: point.x, y: point.y, text: text,
          color: colorInput.value, width: Number(widthSel.value)
        }));
        redraw();
        return;
      }
      drawing = createAnnotation(tool, {
        x: point.x, y: point.y, color: colorInput.value,
        width: Number(widthSel.value),
        points: tool === 'pen' ? [point] : []
      });
      annotations.push(drawing);
      try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      redraw();
    });
    canvas.addEventListener('pointermove', function (ev) {
      if (!drawing) return;
      var point = canvasPoint(ev);
      if (drawing.tool === 'pen') drawing.points.push(point);
      else {
        drawing.w = point.x - drawing.x;
        drawing.h = point.y - drawing.y;
      }
      redraw();
    });
    function finishDrawing() {
      if (!drawing) return;
      var bounds = annotationBounds(drawing);
      if (drawing.tool !== 'pen' && bounds && bounds.w < 4 && bounds.h < 4) {
        annotations = annotations.filter(function (a) { return a !== drawing; });
        redraw();
      }
      drawing = null;
      status.textContent = '目前 ' + annotations.length + ' 個標註。';
    }
    canvas.addEventListener('pointerup', finishDrawing);
    canvas.addEventListener('pointercancel', finishDrawing);
    function pngDataUrl() {
      try { return canvas.toDataURL('image/png'); } catch (e) { return null; }
    }
    function downloadPng() {
      var url = pngDataUrl();
      if (!url) { notify('截圖', '無法產生 PNG。', '⚠️'); return; }
      var name = 'kavalan-screenshot-' +
        new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.png';
      if (downloadDataUrl(name, url)) {
        recordScreenshot({
          time: currentPlan ? currentPlan.time : Date.now(),
          mode: modeSel.value, width: canvas.width, height: canvas.height,
          windowCount: currentPlan ? currentPlan.windowCount : 0,
          annotations: annotations.length, bytes: url.length
        });
        notify('截圖已下載', name, '📸');
        renderGallery();
      }
    }
    function saveToVfs() {
      var url = pngDataUrl();
      var result = saveScreenshotToVfs(url, {
        time: currentPlan ? currentPlan.time : Date.now(),
        mode: modeSel.value, width: canvas.width, height: canvas.height,
        windowCount: currentPlan ? currentPlan.windowCount : 0,
        annotations: annotations
      });
      if (result.ok) {
        recordScreenshot({
          time: currentPlan ? currentPlan.time : Date.now(),
          mode: modeSel.value, width: canvas.width, height: canvas.height,
          windowCount: currentPlan ? currentPlan.windowCount : 0,
          annotations: annotations.length, path: result.path,
          bytes: result.bytes
        });
        notify('截圖已儲存', result.path, '📸');
        renderGallery();
      } else {
        notify('儲存失敗', result.error, '⚠️');
      }
    }
    function copyImage() {
      try {
        if (navigator.clipboard && window.ClipboardItem && canvas.toBlob) {
          canvas.toBlob(function (blob) {
            if (!blob) { notify('複製失敗', '無法產生圖片。', '⚠️'); return; }
            navigator.clipboard.write([
              new ClipboardItem({ 'image/png': blob })
            ]).then(function () {
              notify('已複製圖片', '截圖已複製到系統剪貼簿。', '📸');
            }, function () {
              notify('複製失敗', '瀏覽器拒絕寫入圖片。', '⚠️');
            });
          }, 'image/png');
          return;
        }
      } catch (e) { /* ignore */ }
      notify('不支援', '此瀏覽器不支援複製圖片，請改用下載 PNG。', '⚠️');
    }
    function renderGallery() {
      galleryBox.innerHTML = '';
      var gallery = getScreenshotGallery();
      h('div', 'font-weight:700;margin-bottom:8px;',
        '🖼️ 過去的截圖（' + gallery.length + '）', galleryBox);
      if (!gallery.length) {
        h('div', MUTED, '下載或儲存截圖後，紀錄會出現在這裡。', galleryBox);
        return;
      }
      gallery.forEach(function (shot) {
        var row = h('div', CARD + 'margin-bottom:7px;display:flex;gap:10px;' +
          'align-items:center;', null, galleryBox);
        h('div', 'font-size:20px;', '📸', row);
        var text = h('div', 'flex:1;min-width:0;', null, row);
        h('div', 'font-size:13px;',
          fmtDateTime(shot.time) + '　·　' + shot.width + '×' + shot.height +
          '　·　' + shot.windowCount + ' 個視窗　·　標註 ' + shot.annotations, text);
        h('div', MUTED, (shot.path || '已下載 PNG') +
          (shot.bytes ? '　·　' + fmtBytes(shot.bytes) : ''), text);
        if (shot.path && appExists('files')) {
          btn('在檔案管理員開啟', row, function () {
            openApp('files', { path: '/home/user/Pictures' });
          });
        }
      });
    }
    capture();
  }

  /* ---------------------------------------------------------------- */
  /* App 5: 工作管理員                                                   */
  /* ---------------------------------------------------------------- */

  function openTaskManagerApp(args, win) {
    var root = rootBox(win);
    var activeTab = 'processes';
    var toolbarHost = h('div', '', null, root);
    var body = h('div', 'flex:1;overflow:auto;padding:12px 16px;box-sizing:border-box;',
      null, root);
    var status = h('div', STATUSBAR, '', root);
    var tick = 0;
    var sortKey = 'cpu';
    var sortDir = 'desc';
    var perf = createPerfSeries(60);
    var timer = null;
    var searchText = '';

    function renderToolbar() {
      toolbarHost.innerHTML = '';
      var bar = tabBar(toolbarHost, [
        { id: 'processes', label: '📊 程序' },
        { id: 'performance', label: '📈 效能（示意）' },
        { id: 'startup', label: '🚀 開機啟動' },
        { id: 'services', label: '🧩 服務' }
      ], activeTab, function (id) { activeTab = id; render(); });
      btn('🔄 立即更新', bar, function () { tick++; render(); });
    }
    function renderProcesses() {
      var controls = h('div', 'display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap;',
        null, body);
      var search = h('input', INPUT + 'flex:1;min-width:140px;', null, controls);
      search.type = 'search';
      search.placeholder = '搜尋程序…';
      search.value = searchText;
      search.addEventListener('input', function () {
        searchText = search.value;
        renderTable();
      });
      btn('結束全部視窗', controls, function () {
        var wins = listWindows().filter(function (w) { return w !== win; });
        if (!wins.length) {
          notify('工作管理員', '沒有其他視窗可結束。', '📊');
          return;
        }
        confirmBox(win, '確定結束其他 ' + wins.length + ' 個視窗嗎？未儲存的內容可能遺失。',
          function () {
            wins.forEach(function (w) {
              try { w.close(); } catch (e) { /* ignore */ }
            });
            notify('工作管理員', '已結束 ' + wins.length + ' 個視窗。', '📊');
            setTimeout(render, 80);
          });
      }, null, BTN_DANGER);
      var tableBox = h('div', '', null, body);
      function renderTable() {
        tableBox.innerHTML = '';
        var procs = currentProcesses(tick);
        var totals = processTotals(procs);
        var summary = h('div', CARD + 'margin-bottom:12px;', null, tableBox);
        h('div', 'font-weight:700;margin-bottom:6px;',
          '系統總覽（示意）— ' + totals.count + ' 個程序', summary);
        barMeter(summary, 'CPU', totals.cpu, '#2f6fed', totals.cpu + '%');
        barMeter(summary, '記憶體', totals.memPct, '#28c840',
          fmtNum(totals.mem) + ' / ' + fmtNum(totals.memTotal) + ' MB');
        barMeter(summary, '磁碟', totals.disk, '#ffb020', totals.disk + '%');
        barMeter(summary, '網路', totals.net, '#db2777', totals.net + '%');
        var filtered = procs.filter(function (p) {
          if (!searchText) return true;
          return (p.title + ' ' + p.appId).toLowerCase()
            .indexOf(searchText.toLowerCase()) >= 0;
        });
        var sorted = sortProcesses(filtered, sortKey, sortDir);
        var table = h('table',
          'width:100%;border-collapse:collapse;font-size:13px;', null, tableBox);
        var thead = h('thead', '', null, table);
        var headRow = h('tr', 'border-bottom:2px solid rgba(128,128,128,.4);',
          null, thead);
        [['title', '名稱'], ['pid', 'PID'], ['status', '狀態'], ['cpu', 'CPU %'],
          ['mem', '記憶體 MB'], ['disk', '磁碟 %'], ['net', '網路 %'],
          ['threads', '執行緒'], [null, '操作']].forEach(function (col) {
          var th = h('th',
            'text-align:left;padding:7px 6px;white-space:nowrap;' +
            (col[0] ? 'cursor:pointer;' : ''),
            col[1] + (sortKey === col[0] ? (sortDir === 'desc' ? ' ▼' : ' ▲') : ''),
            headRow);
          if (col[0]) {
            th.title = '依此欄排序';
            th.addEventListener('click', function () {
              if (sortKey === col[0]) sortDir = sortDir === 'desc' ? 'asc' : 'desc';
              else { sortKey = col[0]; sortDir = 'desc'; }
              renderTable();
            });
          }
        });
        var tbody = h('tbody', '', null, table);
        sorted.forEach(function (proc) {
          var tr = h('tr', 'border-bottom:1px solid rgba(128,128,128,.16);', null, tbody);
          var nameCell = h('td', 'padding:7px 6px;', null, tr);
          h('span', 'margin-right:6px;', proc.icon, nameCell);
          h('span', '', proc.title, nameCell);
          h('div', MUTED, proc.appId, nameCell);
          h('td', 'padding:7px 6px;', String(proc.pid), tr);
          h('td', 'padding:7px 6px;', proc.status, tr);
          var cpuCell = h('td', 'padding:7px 6px;font-weight:' +
            (proc.cpu > 25 ? '700' : '400') + ';' +
            (proc.cpu > 25 ? 'color:#ff9500;' : ''), String(proc.cpu), tr);
          cpuCell.title = '示意 CPU 使用率';
          h('td', 'padding:7px 6px;', fmtNum(proc.mem), tr);
          h('td', 'padding:7px 6px;', String(proc.disk), tr);
          h('td', 'padding:7px 6px;', String(proc.net), tr);
          h('td', 'padding:7px 6px;', String(proc.threads), tr);
          var actionCell = h('td', 'padding:7px 6px;white-space:nowrap;', null, tr);
          if (proc.win && proc.appId !== 'kernel') {
            btn('切換', actionCell, function () {
              try {
                if (proc.win.restore) proc.win.restore();
                if (proc.win.focus) proc.win.focus();
              } catch (e) { /* ignore */ }
            });
            var kill = btn('結束工作', actionCell, function () {
              confirmBox(win, '確定結束「' + proc.title + '」嗎？未儲存的內容可能遺失。',
                function () {
                  try { proc.win.close(); } catch (e) { /* ignore */ }
                  setTimeout(render, 80);
                });
            }, null, BTN_DANGER);
            kill.style.marginLeft = '5px';
          } else {
            h('span', MUTED, '系統', actionCell);
          }
        });
        if (!sorted.length) {
          var emptyRow = h('tr', '', null, tbody);
          var cell = h('td', 'padding:18px;text-align:center;opacity:.75;',
            '找不到符合的程序。', emptyRow);
          cell.colSpan = 9;
        }
        status.textContent = '程序 ' + totals.count + ' 個 · CPU（示意）' +
          totals.cpu + '% · 記憶體 ' + fmtNum(totals.mem) + ' MB · 每 2 秒更新';
      }
      renderTable();
    }
    function renderPerformance() {
      var procs = currentProcesses(tick);
      var totals = processTotals(procs);
      sectionTitle(body, '效能（示意）',
        'CPU / 記憶體 / 網路 / 磁碟為依開啟視窗推估的模擬曲線，每 2 秒取樣。');
      var cards = h('div',
        'display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;' +
        'margin-bottom:14px;', null, body);
      [['CPU', totals.cpu + '%', '#2f6fed'],
        ['記憶體', totals.memPct + '%', '#28c840'],
        ['網路', totals.net + '%', '#db2777'],
        ['磁碟', totals.disk + '%', '#ffb020'],
        ['程序', totals.count, '#7e22ce'],
        ['電池（示意）', getPrefs().power.batteryLevel + '%', '#14b8a6']
      ].forEach(function (item) {
        var cell = h('div', CARD + 'text-align:center;', null, cards);
        h('div', 'font-size:22px;font-weight:700;color:' + item[2] + ';',
          String(item[1]), cell);
        h('div', MUTED, item[0], cell);
      });
      [['cpu', 'CPU', '#2f6fed'], ['mem', '記憶體', '#28c840'],
        ['net', '網路', '#db2777'], ['disk', '磁碟', '#ffb020']]
        .forEach(function (graph) {
          var card = h('div', CARD + 'margin-bottom:12px;', null, body);
          var canvas = h('canvas', 'width:100%;height:120px;display:block;',
            null, card);
          requestAnimationFrame(function () {
            drawPerfGraph(canvas, perf, graph[0], graph[2], graph[1]);
          });
        });
      var netState = getNetworkState();
      var netCard = h('div', CARD, null, body);
      h('div', 'font-weight:700;margin-bottom:6px;', '網路（示意）', netCard);
      h('div', 'font-size:13px;line-height:1.8;',
        networkSummary(netState) + '<br>累計下載 ' + fmtBytes(netState.usage.down) +
        '　·　累計上傳 ' + fmtBytes(netState.usage.up), netCard);
      status.textContent = '效能取樣 ' + perf.cpu.length + ' / ' + perf.capacity +
        ' 點 · 每 2 秒更新';
    }
    function renderStartup() {
      sectionTitle(body, '開機啟動',
        '勾選的應用程式會在下次載入 WhiskyBoss Everything 時自動開啟。');
      var startup = getStartupApps();
      var apps = KOS.apps ? Object.keys(KOS.apps).map(function (id) {
        return KOS.apps[id];
      }).filter(function (app) { return app && app.id; }) : [];
      apps.sort(function (a, b) {
        return String(a.name).localeCompare(String(b.name), 'zh-Hant');
      });
      if (!apps.length) {
        emptyState(body, '🚀', '目前沒有已註冊的應用程式。');
        return;
      }
      var searchRow = h('div', 'margin-bottom:12px;', null, body);
      var search = h('input', INPUT + 'width:100%;', null, searchRow);
      search.type = 'search';
      search.placeholder = '搜尋應用程式…';
      var listBox = h('div', '', null, body);
      function renderList() {
        listBox.innerHTML = '';
        var q = trim(search.value).toLowerCase();
        var filtered = apps.filter(function (app) {
          return !q || String(app.name).toLowerCase().indexOf(q) >= 0 ||
            app.id.indexOf(q) >= 0;
        });
        if (!filtered.length) emptyState(listBox, '🚀', '找不到符合的應用程式。');
        filtered.forEach(function (app) {
          var enabled = startup.indexOf(app.id) >= 0;
          var row = h('div', CARD + 'margin-bottom:7px;display:flex;gap:10px;' +
            'align-items:center;' +
            (enabled ? 'border-color:rgba(40,200,64,.7);' : ''), null, listBox);
          h('div', 'font-size:21px;width:34px;text-align:center;',
            app.icon || '🪟', row);
          var text = h('div', 'flex:1;min-width:0;', null, row);
          h('div', 'font-size:14px;', app.name || app.id, text);
          h('div', MUTED, app.id + (app.category ? '　·　' + app.category : ''), text);
          toggleControl(row, enabled, function (value) {
            startup = toggleStartupApp(app.id, value);
            status.textContent = '開機啟動清單：' + startup.length + ' 個應用程式';
            renderList();
          });
        });
      }
      search.addEventListener('input', renderList);
      renderList();
      btn('▶️ 立即執行開機啟動清單', body, function () {
        startupRan = false;
        var opened = runStartupApps();
        if (!opened.length) notify('開機啟動', '清單是空的，或應用程式尚未註冊。', '🚀');
      });
      status.textContent = '開機啟動清單：' + startup.length + ' 個應用程式';
    }
    function renderServices() {
      sectionTitle(body, '服務',
        '背景服務開關。關鍵服務不可停止；其餘開關會影響對應功能。');
      getServices().forEach(function (svc) {
        var row = h('div', CARD + 'margin-bottom:8px;display:flex;gap:10px;' +
          'align-items:center;', null, body);
        h('div', 'font-size:20px;width:32px;text-align:center;',
          svc.running ? '🟢' : '⚪', row);
        var text = h('div', 'flex:1;min-width:0;', null, row);
        h('div', 'font-size:14px;font-weight:600;',
          svc.name + (svc.critical ? '（關鍵）' : ''), text);
        h('div', MUTED, svc.desc + '　·　' + (svc.running ? '執行中' : '已停止'), text);
        var toggle = toggleControl(row, svc.running, function (value) {
          var result = setService(svc.id, value);
          if (!result.ok) {
            notify('服務', result.error, '⚠️');
            toggle.set(svc.running);
            return;
          }
          notify('服務', svc.name + (value ? ' 已啟動。' : ' 已停止。'), '🧩');
          render();
        });
      });
      status.textContent = '服務 ' + getServices().filter(function (s) {
        return s.running;
      }).length + ' / ' + SEEDED_SERVICES.length + ' 執行中';
    }
    function render() {
      renderToolbar();
      body.innerHTML = '';
      if (activeTab === 'processes') renderProcesses();
      else if (activeTab === 'performance') renderPerformance();
      else if (activeTab === 'startup') renderStartup();
      else renderServices();
    }
    timer = setInterval(function () {
      tick++;
      pushPerfSample(perf, perfSampleFromProcesses(currentProcesses(tick), tick));
      if (activeTab === 'processes' || activeTab === 'performance') render();
    }, 2000);
    pushPerfSample(perf, perfSampleFromProcesses(currentProcesses(0), 0));
    if (win.onClose) win.onClose(function () { clearInterval(timer); });
    render();
  }

  /* ---------------------------------------------------------------- */
  /* App 6: 備份與還原                                                   */
  /* ---------------------------------------------------------------- */

  function openBackupApp(args, win) {
    var root = rootBox(win);
    var activeTab = 'backup';
    var toolbarHost = h('div', '', null, root);
    var body = h('div', 'flex:1;overflow:auto;padding:12px 16px;box-sizing:border-box;',
      null, root);
    var status = h('div', STATUSBAR, '', root);
    var pendingBackup = null;

    function renderToolbar() {
      toolbarHost.innerHTML = '';
      tabBar(toolbarHost, [
        { id: 'backup', label: '💾 備份' },
        { id: 'restore', label: '♻️ 還原' },
        { id: 'storage', label: '💽 儲存分析' },
        { id: 'history', label: '🕘 紀錄與排程' }
      ], activeTab, function (id) { activeTab = id; render(); });
    }
    function scopeOptions() {
      return Object.keys(BACKUP_SCOPES).map(function (key) {
        return { value: key, label: BACKUP_SCOPES[key].label };
      });
    }
    function renderBackup() {
      sectionTitle(body, '建立備份',
        '把虛擬檔案系統與 os2 設定打包成一個 JSON 檔，可下載保存。');
      var card = h('div', CARD + 'margin-bottom:12px;', null, body);
      var scopeRow = settingRow(card, '備份範圍', '');
      var scopeSel = selectControl(scopeRow.control, scopeOptions(), 'full',
        function () { updatePreview(); });
      var previewBox = h('div', 'font-size:13px;line-height:1.8;margin:10px 0;',
        '', card);
      var actions = h('div', 'display:flex;gap:8px;flex-wrap:wrap;', null, card);
      function buildBackup() {
        return serializeBackup({ scope: scopeSel.value });
      }
      function updatePreview() {
        var backup = buildBackup();
        previewBox.innerHTML =
          '檔案 <strong>' + backup.meta.fileCount + '</strong> 個　·　目錄 ' +
          backup.meta.dirCount + ' 個　·　儲存鍵 ' + backup.meta.storageKeys +
          ' 個<br>總大小約 ' + fmtBytes(backup.meta.totalBytes) +
          '　·　校驗碼 <code>' + backup.meta.checksum + '</code>' +
          (backup.meta.errors.length ?
            '<br><span style="color:#ff9500;">⚠️ ' +
            esc(backup.meta.errors.slice(0, 3).join('；')) + '</span>' : '');
        status.textContent = '範圍：' + BACKUP_SCOPES[scopeSel.value].label;
        return backup;
      }
      btn('⬇️ 下載備份 JSON', actions, function () {
        var backup = buildBackup();
        var name = 'kavalan-backup-' + backup.scope + '-' +
          new Date().toISOString().slice(0, 10) + '.json';
        if (downloadText(name, JSON.stringify(backup, null, 2),
            'application/json;charset=utf-8')) {
          logBackupHistory({
            action: 'export', scope: backup.scope,
            fileCount: backup.meta.fileCount,
            totalBytes: backup.meta.totalBytes, ok: true
          });
          saveBackupSettings({ lastBackupAt: Date.now() });
          notify('備份完成', name + '（' + backup.meta.fileCount + ' 個檔案）', '💾');
        } else {
          notify('備份失敗', '瀏覽器拒絕下載。', '⚠️');
        }
      });
      btn('💾 存到 Documents', actions, function () {
        var backup = buildBackup();
        var f = fs();
        if (!f) { notify('備份失敗', '虛擬檔案系統未就緒。', '⚠️'); return; }
        var dir = '/home/user/Documents';
        ensureDir(f, dir);
        var path = dir + '/kavalan-backup-' + backup.scope + '-' +
          new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.json';
        try {
          f.write(path, JSON.stringify(backup, null, 2));
          logBackupHistory({
            action: 'export-vfs', scope: backup.scope,
            fileCount: backup.meta.fileCount,
            totalBytes: backup.meta.totalBytes, ok: true
          });
          saveBackupSettings({ lastBackupAt: Date.now() });
          notify('備份完成', path, '💾');
        } catch (e) {
          notify('備份失敗', String(e && e.message || e), '⚠️');
        }
      });
      btn('📋 複製備份 JSON', actions, function () {
        copyText(JSON.stringify(buildBackup())).then(function (ok) {
          notify(ok ? '已複製' : '複製失敗',
            ok ? '備份 JSON 已複製到剪貼簿。' : '瀏覽器拒絕存取剪貼簿。',
            ok ? '💾' : '⚠️');
        });
      });
      btn('🔄 重新計算', actions, updatePreview);
      updatePreview();
      var note = h('div', CARD, null, body);
      h('div', 'font-weight:700;margin-bottom:6px;', '備份包含什麼？', note);
      h('div', 'font-size:13px;line-height:1.75;',
        '完整備份：全部虛擬檔案 + os2:* 設定（偏好、快捷鍵、通知封存、' +
        '剪貼簿、片段、開機啟動清單等）。還原時預設只寫回 os2:* 與 settings ' +
        '儲存鍵，避免覆寫其他模組的資料。備份檔是純 JSON，可自行檢視。', note);
    }
    function renderRestore() {
      sectionTitle(body, '還原備份',
        '選擇備份 JSON 檔或貼上內容，先預覽差異再還原。');
      var card = h('div', CARD + 'margin-bottom:12px;', null, body);
      var fileRow = h('div', 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;',
        null, card);
      var fileInput = h('input', INPUT, null, fileRow);
      fileInput.type = 'file';
      fileInput.accept = '.json,application/json';
      btn('從 Documents 找備份', fileRow, function () {
        var f = fs();
        var found = [];
        if (f) {
          try {
            found = (f.list('/home/user/Documents') || []).filter(function (entry) {
              return entry.type === 'file' &&
                /^kavalan-backup-.*\.json$/.test(entry.name);
            });
          } catch (e) { found = []; }
        }
        if (!found.length) {
          notify('還原', 'Documents 裡找不到 kavalan-backup-*.json。', '💾');
          return;
        }
        found.sort(function (a, b) { return b.mtime - a.mtime; });
        try {
          loadBackupText(f.read(found[0].path), found[0].path);
        } catch (e) {
          notify('讀取失敗', String(e && e.message || e), '⚠️');
        }
      });
      var paste = h('textarea', INPUT + 'width:100%;min-height:90px;margin-top:10px;' +
        'resize:vertical;font-family:ui-monospace,monospace;font-size:11px;',
        null, card);
      paste.placeholder = '或把備份 JSON 貼在這裡…';
      btn('解析貼上的 JSON', card, function () {
        loadBackupText(paste.value, '貼上的內容');
      });
      var previewBox = h('div', '', null, body);
      fileInput.addEventListener('change', function () {
        var file = fileInput.files && fileInput.files[0];
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function () { loadBackupText(String(reader.result), file.name); };
        reader.onerror = function () { notify('讀取失敗', '無法讀取檔案。', '⚠️'); };
        reader.readAsText(file);
      });
      function loadBackupText(text, sourceName) {
        previewBox.innerHTML = '';
        var parsed;
        try {
          parsed = JSON.parse(text);
        } catch (e) {
          pendingBackup = null;
          var errCard = h('div', CARD, null, previewBox);
          h('div', 'color:#ff6b60;font-weight:700;', '❌ JSON 解析失敗', errCard);
          h('div', 'font-size:13px;margin-top:6px;', String(e.message || e), errCard);
          return;
        }
        pendingBackup = parsed;
        var preview = previewBackup(parsed);
        var checked = preview.validation;
        var resultCard = h('div', CARD + 'margin-bottom:12px;', null, previewBox);
        h('div', 'font-weight:700;font-size:15px;margin-bottom:8px;',
          (checked.ok ? '✅ 備份有效' : '❌ 備份無效') + ' — ' + sourceName, resultCard);
        if (checked.stats) {
          h('div', 'font-size:13px;line-height:1.8;',
            '範圍：' + (BACKUP_SCOPES[checked.stats.scope] ?
              BACKUP_SCOPES[checked.stats.scope].label : checked.stats.scope) +
            '<br>匯出時間：' + (checked.stats.exportedAt || '—') +
            '<br>檔案 ' + checked.stats.fileCount + ' 個　·　目錄 ' +
            checked.stats.dirCount + ' 個　·　儲存鍵 ' + checked.stats.storageKeys +
            ' 個　·　約 ' + fmtBytes(checked.stats.totalBytes), resultCard);
        }
        checked.errors.forEach(function (error) {
          h('div', 'color:#ff6b60;font-size:13px;padding:2px 0;', '❌ ' + error,
            resultCard);
        });
        checked.warnings.forEach(function (warning) {
          h('div', 'color:#ff9500;font-size:13px;padding:2px 0;', '⚠️ ' + warning,
            resultCard);
        });
        if (!checked.ok) return;
        var diff = preview.diff;
        h('div', 'font-weight:700;margin:12px 0 6px;', '與目前檔案的差異', resultCard);
        barMeter(resultCard, '新增', diff.summary.added ? 100 : 0, '#28c840',
          diff.summary.added + ' 個');
        barMeter(resultCard, '內容不同（將覆寫）', diff.summary.changed ? 100 : 0,
          '#ffb020', diff.summary.changed + ' 個');
        barMeter(resultCard, '相同（略過）', diff.summary.unchanged ? 100 : 0,
          '#6b7280', diff.summary.unchanged + ' 個');
        h('div', MUTED + 'margin-top:6px;line-height:1.6;',
          '目前有、備份沒有的檔案 ' + diff.summary.onlyCurrent +
          ' 個，還原不會刪除它們。', resultCard);
        function pathList(title, paths, color) {
          if (!paths.length) return;
          var details = h('details', 'margin-top:8px;', null, resultCard);
          h('summary', 'cursor:pointer;font-size:13px;color:' + color + ';',
            title + '（' + paths.length + '）', details);
          paths.slice(0, 40).forEach(function (path) {
            h('div', 'font-size:12px;font-family:ui-monospace,monospace;' +
              'padding:1px 0 1px 14px;', path, details);
          });
          if (paths.length > 40) {
            h('div', MUTED + 'padding-left:14px;',
              '…還有 ' + (paths.length - 40) + ' 個', details);
          }
        }
        pathList('新增檔案', diff.added, '#28c840');
        pathList('將覆寫的檔案', diff.changed, '#ffb020');
        var options = h('div', 'margin-top:14px;', null, resultCard);
        var skipRow = settingRow(options, '略過已存在的檔案',
          '開啟後只還原不存在的檔案，不覆寫。');
        var skipToggle = toggleControl(skipRow.control, false, function () {});
        var storageRow = settingRow(options, '同時還原設定',
          '寫回 os2:* 與 settings 儲存鍵。');
        var storageToggle = toggleControl(storageRow.control, true, function () {});
        var restoreActions = h('div',
          'display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;', null, resultCard);
        btn('🔍 模擬還原（不寫入）', restoreActions, function () {
          var report = restoreBackup(pendingBackup, {
            dryRun: true, skipExisting: skipToggle.get(),
            restoreStorage: storageToggle.get()
          });
          notify('模擬還原',
            '將寫入 ' + report.written + ' 個檔案、建立 ' + report.dirsCreated +
            ' 個目錄、還原 ' + report.storageRestored + ' 個儲存鍵。', '♻️');
        });
        btn('♻️ 立即還原', restoreActions, function () {
          confirmBox(win,
            '確定還原嗎？' + diff.summary.changed +
            ' 個現有檔案的內容將被備份版本覆寫。', function () {
              var report = restoreBackup(pendingBackup, {
                skipExisting: skipToggle.get(),
                restoreStorage: storageToggle.get()
              });
              notify(report.ok ? '還原完成' : '還原部分失敗',
                '寫入 ' + report.written + ' 個檔案、略過 ' + report.skipped +
                ' 個、還原 ' + report.storageRestored + ' 個儲存鍵' +
                (report.errors.length ? '；錯誤：' + report.errors[0] : '') + '。',
                report.ok ? '♻️' : '⚠️');
              loadBackupText(JSON.stringify(pendingBackup), sourceName);
            });
        }, null, BTN_ON);
      }
      status.textContent = '還原前會先驗證格式與校驗碼，並顯示差異預覽。';
    }
    function renderStorageTab() {
      sectionTitle(body, '儲存分析', '虛擬檔案系統用量與清理建議。');
      var analysis = analyzeStorage();
      var summary = h('div', CARD + 'margin-bottom:12px;', null, body);
      h('div', 'font-size:22px;font-weight:700;',
        fmtBytes(analysis.totalBytes) + '　·　' + analysis.fileCount +
        ' 個檔案　·　' + (analysis.dirCount || 0) + ' 個目錄', summary);
      if (analysis.storageUsage) {
        h('div', MUTED + 'margin-top:4px;',
          '瀏覽器儲存約 ' + fmtBytes(analysis.storageUsage.bytes) + '（' +
          analysis.storageUsage.keys + ' 鍵，' +
          (analysis.storageUsage.persistent ? '持久化' : '僅記憶體') + '）', summary);
      }
      var treemap = h('div',
        'display:flex;height:54px;border-radius:9px;overflow:hidden;margin:12px 0;' +
        'border:1px solid rgba(128,128,128,.4);', null, body);
      if (!analysis.byFolder.length) {
        h('div', 'flex:1;display:flex;align-items:center;justify-content:center;' +
          'opacity:.7;font-size:13px;', '（空）', treemap);
      }
      analysis.byFolder.slice(0, 8).forEach(function (folder, i) {
        var cell = h('div',
          'background:' + CHART_COLORS[i % CHART_COLORS.length] + ';color:#fff;' +
          'font-size:10px;padding:4px;overflow:hidden;box-sizing:border-box;' +
          'flex:' + Math.max(1, folder.pct) + ' 1 0;',
          folder.pct >= 7 ? baseName(folder.folder) + ' ' + folder.pct + '%' : '',
          treemap);
        cell.title = folder.folder + ' · ' + fmtBytes(folder.bytes) +
          ' · ' + folder.count + ' 個檔案';
      });
      h('div', 'font-weight:700;margin:12px 0 4px;', '依資料夾', body);
      analysis.byFolder.slice(0, 12).forEach(function (folder, i) {
        barMeter(body, folder.folder, folder.pct,
          CHART_COLORS[i % CHART_COLORS.length],
          fmtBytes(folder.bytes) + ' · ' + folder.pct + '%');
      });
      h('div', 'font-weight:700;margin:14px 0 4px;', '依類型', body);
      analysis.byType.forEach(function (type, i) {
        barMeter(body, type.label + '（' + type.count + '）', type.pct,
          CHART_COLORS[(i + 3) % CHART_COLORS.length],
          fmtBytes(type.bytes) + ' · ' + type.pct + '%');
      });
      h('div', 'font-weight:700;margin:14px 0 6px;', '最大的檔案', body);
      analysis.largest.slice(0, 12).forEach(function (file) {
        var row = h('div',
          'display:flex;gap:10px;padding:5px 2px;font-size:13px;' +
          'border-bottom:1px solid rgba(128,128,128,.15);', null, body);
        h('span', 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;' +
          'white-space:nowrap;', file.path, row);
        h('span', MUTED, fmtBytes(file.bytes), row);
      });
      var plan = cleanupPlan();
      var cleanupCard = h('div', CARD + 'margin-top:16px;', null, body);
      h('div', 'font-weight:700;margin-bottom:6px;', '🧹 清理', cleanupCard);
      h('div', 'font-size:13px;line-height:1.8;',
        '快取儲存鍵 ' + plan.cacheKeys.length + ' 個' +
        (plan.cacheKeys.length ? '（' + plan.cacheKeys.join('、') + '）' : '') +
        '<br>垃圾桶/快取資料夾 ' + plan.trash.length + ' 個，可回收約 ' +
        fmtBytes(plan.reclaimableBytes) +
        '<br>舊截圖紀錄 ' + plan.oldScreenshotMeta + ' 筆', cleanupCard);
      var actions = h('div', 'display:flex;gap:8px;margin-top:10px;', null, cleanupCard);
      btn('🧹 執行清理', actions, function () {
        confirmBox(win, '確定執行清理嗎？', function () {
          var report = runCleanup(plan);
          notify('清理完成', '快取鍵 ' + report.cacheKeysRemoved +
            ' 個、檔案 ' + report.trashFilesRemoved + ' 個。', '🧹');
          render();
        });
      });
      btn('🔄 重新分析', actions, function () { render(); });
      status.textContent = '分析完成 · ' + analysis.fileCount + ' 個檔案';
    }
    function renderHistory() {
      sectionTitle(body, '紀錄與排程', '備份/還原歷史與定期提醒。');
      var settings = getBackupSettings();
      var due = evaluateBackupDue(settings);
      var card = h('div', CARD + 'margin-bottom:12px;', null, body);
      var reminderRow = settingRow(card, '備份提醒',
        '超過間隔天數未備份時，在載入時提醒。');
      toggleControl(reminderRow.control, settings.reminderEnabled, function (value) {
        saveBackupSettings({ reminderEnabled: value });
        render();
      });
      var intervalRow = settingRow(card, '提醒間隔', '');
      selectControl(intervalRow.control, [
        { value: 1, label: '每天' }, { value: 3, label: '每 3 天' },
        { value: 7, label: '每週' }, { value: 14, label: '每 2 週' },
        { value: 30, label: '每月' }
      ], settings.intervalDays, function (value) {
        saveBackupSettings({ intervalDays: Number(value) });
        render();
      });
      h('div', 'font-size:13px;line-height:1.8;margin-top:8px;',
        '上次備份：' + (settings.lastBackupAt ?
          fmtDateTime(settings.lastBackupAt) + '（' + relTime(settings.lastBackupAt) + '）' :
          '從未') +
        '<br>狀態：' + (!settings.reminderEnabled ? '提醒已關閉' :
          due.due ? '⚠️ 已到期，建議立即備份' :
          '✅ 尚未到期' + (due.nextDueAt ?
            '（下次 ' + fmtDateTime(due.nextDueAt) + '）' : '')), card);
      var history = getBackupHistory();
      h('div', 'font-weight:700;margin:14px 0 8px;',
        '🕘 歷史紀錄（' + history.length + '）', body);
      if (!history.length) emptyState(body, '💾', '尚無備份或還原紀錄。');
      var actionLabels = {
        export: '⬇️ 下載備份', 'export-vfs': '💾 存到 Documents', restore: '♻️ 還原'
      };
      history.forEach(function (entry) {
        var row = h('div', CARD + 'margin-bottom:7px;display:flex;gap:10px;' +
          'align-items:center;', null, body);
        h('div', 'flex:1;min-width:0;font-size:13px;line-height:1.6;',
          (actionLabels[entry.action] || entry.action) + '　·　' +
          (BACKUP_SCOPES[entry.scope] ? BACKUP_SCOPES[entry.scope].label : entry.scope) +
          '<br><span style="opacity:.72;">' + fmtDateTime(entry.time) +
          '　·　' + entry.fileCount + ' 個檔案' +
          (entry.totalBytes ? '　·　' + fmtBytes(entry.totalBytes) : '') + '</span>', row);
        h('span', 'font-size:13px;color:' + (entry.ok ? '#28c840' : '#ff6b60') + ';',
          entry.ok ? '✅ 成功' : '❌ 失敗', row);
      });
      if (history.length) {
        btn('清除歷史紀錄', body, function () {
          sRemove(BACKUP_HISTORY_KEY);
          render();
        }, null, BTN_DANGER);
      }
      status.textContent = '備份提醒' + (settings.reminderEnabled ?
        '每 ' + settings.intervalDays + ' 天' : '已關閉');
    }
    function render() {
      renderToolbar();
      body.innerHTML = '';
      if (activeTab === 'backup') renderBackup();
      else if (activeTab === 'restore') renderRestore();
      else if (activeTab === 'storage') renderStorageTab();
      else renderHistory();
    }
    render();
  }

  /* ---------------------------------------------------------------- */
  /* Browser integration: listeners, idle timers, startup               */
  /* ---------------------------------------------------------------- */

  var lastActivityAt = Date.now();
  var idleTimer = null;
  function resetIdleTimers() {
    lastActivityAt = Date.now();
  }
  function checkIdle() {
    var prefs = getPrefs();
    var idleMinutes = (Date.now() - lastActivityAt) / 60000;
    if (prefs.power.sleepMinutes > 0 && idleMinutes >= prefs.power.sleepMinutes) {
      resetIdleTimers();
      showSleepScreen();
      return;
    }
    if (prefs.power.autoLockMinutes > 0 &&
        idleMinutes >= prefs.power.autoLockMinutes) {
      resetIdleTimers();
      lockScreen();
    }
  }
  var browserInitDone = false;
  function initBrowser() {
    if (browserInitDone || !inBrowser()) return;
    browserInitDone = true;
    applyPrefs(getPrefs());
    busOn('wm:open', function (win) { trackWindow(win); });
    busOn('wm:close', function (win) { untrackWindow(win); });
    busOn('wm:focus', function (win) {
      focusedWinId = win ? win.id : null;
      if (win) trackWindow(win);
    });
    busOn('wm:minimize', function (win) { trackWindow(win); });
    listWindows().forEach(trackWindow);
    busOn('notify', function (note) {
      archiveNotification(note);
      if (!shouldSuppressToast(note)) playUiSound('notify');
      announce((note && note.title) + '。' + (note && note.body));
    });
    if (serviceRunning('shortcut-daemon')) {
      document.addEventListener('keydown', handleGlobalKeydown);
    }
    ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(function (name) {
      document.addEventListener(name, resetIdleTimers, { passive: true });
    });
    idleTimer = setInterval(checkIdle, 20000);
    if (idleTimer && typeof idleTimer.unref === 'function') idleTimer.unref();
    function captureSelection(source) {
      return function () {
        if (!serviceRunning('clipboard-watch')) return;
        setTimeout(function () {
          try {
            var text = window.getSelection ? String(window.getSelection()) : '';
            if (trim(text)) addClip(text, source);
          } catch (e) { /* ignore */ }
        }, 30);
      };
    }
    document.addEventListener('copy', captureSelection('複製'));
    document.addEventListener('cut', captureSelection('剪下'));
    document.addEventListener('paste', function (ev) {
      if (!serviceRunning('clipboard-watch')) return;
      try {
        var text = ev.clipboardData && ev.clipboardData.getData('text');
        if (text && trim(text)) addClip(text, '貼上');
      } catch (e) { /* ignore */ }
    });
    var prefs = getPrefs();
    if (prefs.sound.startupSound) {
      setTimeout(function () { playUiSound('startup'); }, 600);
    }
    if (serviceRunning('backup-reminder')) {
      var due = evaluateBackupDue(getBackupSettings());
      if (due.due) {
        setTimeout(function () {
          notify('備份提醒',
            due.reason === 'never' ? '你還沒有建立過備份，建議現在備份一次。' :
              '距離上次備份已 ' + due.daysSince + ' 天，建議建立新備份。', '💾');
        }, 2500);
      }
    }
    setTimeout(runStartupApps, 900);
    emit('os2:control-ready', {});
  }

  /* ---------------------------------------------------------------- */
  /* Public API + app registration                                      */
  /* ---------------------------------------------------------------- */

  KOS.os2 = KOS.os2 || {};
  KOS.os2.control = {
    version: '1.0.0',
    prefs: {
      schema: PREF_SCHEMA, defaults: defaultPrefs, validate: validatePrefs,
      validateValue: validatePrefValue, get: getPrefs, save: savePrefs,
      getPref: getPref, setPref: setPref, reset: resetPrefs,
      apply: applyPrefs, effectiveFontScale: effectiveFontScale,
      effectiveAnimations: effectiveAnimations,
      brightnessOverlayAlpha: brightnessOverlayAlpha
    },
    colorBlind: { filters: COLORBLIND_FILTERS, css: colorBlindCss },
    sound: { play: playUiSound },
    network: {
      seeded: SEEDED_NETWORKS, defaultState: defaultNetworkState,
      validateState: validateNetworkState, transition: netTransition,
      getState: getNetworkState, saveState: saveNetworkState, do: netDo,
      scan: scanNetworks, summary: networkSummary, find: findNetwork,
      signalBars: signalBars, signalLabel: signalLabel, fakeIpFor: fakeIpFor
    },
    shortcuts: {
      actions: SHORTCUT_ACTIONS, defaults: defaultBindings,
      parse: parseCombo, parseDetailed: parseComboDetailed,
      format: formatCombo, fromEvent: comboFromEvent, equal: combosEqual,
      normalizeKey: normalizeKeyName, validate: validateBindings,
      conflicts: findConflicts, get: getBindings, save: saveBindings,
      set: setBinding, reset: resetBindings, match: matchEvent,
      dispatch: dispatchAction, search: searchActions,
      reserved: RESERVED_COMBOS
    },
    windows: {
      list: listWindows, focused: focusedWindow, track: trackWindow,
      title: winTitle, icon: winIcon, rect: winRect
    },
    notifications: {
      guessApp: guessApp, normalize: normalizeNotification,
      merge: mergeNotifications, archive: archiveNotification,
      getArchive: getArchive, all: allNotifications,
      markRead: markNotifRead, clear: clearNotifications,
      remove: removeNotification, search: searchNotifications,
      groupByDay: groupNotificationsByDay, groupByApp: groupNotificationsByApp,
      stats: notificationStats, dayLabel: dayLabel
    },
    dnd: {
      defaults: defaultDnd, validate: validateDnd, get: getDnd, save: saveDnd,
      evaluate: evaluateDnd, isActive: isDndActive,
      shouldSuppressToast: shouldSuppressToast, parseTime: parseTimeOfDay,
      get suppressToasts() { return isDndActive(); }
    },
    clipboard: {
      types: CLIP_TYPES, detectType: detectClipType, preview: clipPreview,
      textStats: textStats, normalize: normalizeClipEntry,
      addToHistory: addToClipHistory, get: getClipboard, save: saveClipboard,
      add: addClip, togglePin: toggleClipPin, remove: removeClip,
      clear: clearClipboard, search: searchClipboard, stats: clipboardStats,
      copyText: copyText, max: CLIP_MAX
    },
    snippets: {
      normalize: normalizeSnippet, get: getSnippets, save: saveSnippets,
      upsert: upsertSnippet, remove: removeSnippet,
      search: searchSnippets, use: useSnippet
    },
    screenshot: {
      plan: planSnapshot, render: renderSnapshot,
      windowsInput: snapshotWindowsInput,
      createAnnotation: createAnnotation, bounds: annotationBounds,
      drawAnnotation: drawAnnotation, gallery: getScreenshotGallery,
      record: recordScreenshot, saveToVfs: saveScreenshotToVfs,
      wallpaperColors: wallpaperColors
    },
    taskmgr: {
      base: processBase, evolve: evolveMetrics,
      buildList: buildProcessList, current: currentProcesses,
      sort: sortProcesses, totals: processTotals,
      createPerfSeries: createPerfSeries, pushPerf: pushPerfSample,
      perfSample: perfSampleFromProcesses, seriesStats: seriesStats,
      services: getServices, setService: setService,
      serviceRunning: serviceRunning,
      startupApps: getStartupApps, setStartupApps: setStartupApps,
      toggleStartupApp: toggleStartupApp,
      validateStartupApps: validateStartupApps,
      runStartupApps: runStartupApps
    },
    backup: {
      scopes: BACKUP_SCOPES, walkFs: walkFs, serialize: serializeBackup,
      validate: validateBackup, diff: diffBackup, preview: previewBackup,
      restore: restoreBackup, checksum: backupChecksum,
      collectStorage: collectStorage, history: getBackupHistory,
      logHistory: logBackupHistory, settings: getBackupSettings,
      saveSettings: saveBackupSettings, evaluateDue: evaluateBackupDue
    },
    storage: {
      analyzeFiles: analyzeFiles, analyze: analyzeStorage,
      categoryForPath: categoryForPath, cleanupPlan: cleanupPlan,
      runCleanup: runCleanup, clearOs2Data: clearOs2Data
    },
    lock: lockScreen,
    sleep: showSleepScreen,
    announce: announce,
    get suppressToasts() { return isDndActive(); },
    _internals: {
      fmtBytes: fmtBytes, relTime: relTime, dayKey: dayKey,
      hashStr: hashStr, checksum: checksum, byteLen: byteLen
    }
  };

  if (inBrowser() && KOS.registerApp) {
    KOS.registerApp({
      id: 'os2-control', name: '控制台', icon: '🎛️', category: '系統',
      width: 860, height: 600, single: true, open: openControlApp
    });
    KOS.registerApp({
      id: 'os2-notifications', name: '通知中心', icon: '🔔', category: '系統',
      width: 760, height: 620, single: true, open: openNotificationsApp
    });
    KOS.registerApp({
      id: 'os2-clipboard', name: '剪貼簿管理員', icon: '📋', category: '系統',
      width: 720, height: 600, single: true, open: openClipboardApp
    });
    KOS.registerApp({
      id: 'os2-screenshot', name: '截圖工具', icon: '📸', category: '系統',
      width: 920, height: 680, single: false, open: openScreenshotApp
    });
    KOS.registerApp({
      id: 'os2-taskmgr', name: '工作管理員', icon: '📊', category: '系統',
      width: 900, height: 620, single: true, open: openTaskManagerApp
    });
    KOS.registerApp({
      id: 'os2-backup', name: '備份與還原', icon: '💾', category: '系統',
      width: 820, height: 620, single: true, open: openBackupApp
    });
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initBrowser);
    } else {
      initBrowser();
    }
  }
})();
