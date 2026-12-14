/* WhiskyBoss Everything — os2-apps-c.js (site #1002)
   Seven tool apps: unit converter Pro, currency converter (示意匯率),
   dictionary + 成語詞典, translator toy (玩具示意), regex tester,
   a real QR encoder (byte mode, versions 1-10, EC L/M/Q/H,
   Reed-Solomon over GF(256), mask evaluation), and a colour studio
   (harmonies, median-cut extraction, CVD simulation, WCAG contrast).
   Plain script, no modules, no external dependencies, zh-TW UI.
   Safe to load in Node without a DOM (registration is guarded);
   all pure logic is exported on KOS.os2.appsC. */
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
  function clone(v) {
    if (v == null) return v;
    try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function trim(s) { return String(s == null ? '' : s).replace(/^\s+|\s+$/g, ''); }
  function roundTo(v, places) {
    var f = Math.pow(10, places == null ? 2 : places);
    return Math.round(v * f) / f;
  }
  function inBrowser() {
    return typeof document !== 'undefined' && !!document && !!document.createElement;
  }
  function sGet(key, fallback) {
    try {
      if (KOS.storage && KOS.storage.get) {
        var v = KOS.storage.get(key, fallback);
        return v === undefined ? fallback : v;
      }
    } catch (e) { /* storage unavailable */ }
    return fallback;
  }
  function sSet(key, value) {
    try { if (KOS.storage && KOS.storage.set) KOS.storage.set(key, value); }
    catch (e) { /* ignore */ }
  }
  function notify(title, body, icon) {
    try { if (KOS.notify) KOS.notify(title, body, icon); } catch (e) { /* ignore */ }
  }
  function fsWrite(path, content) {
    try {
      if (KOS.fs && KOS.fs.write) { KOS.fs.write(path, content); return true; }
    } catch (e) { /* ignore */ }
    return false;
  }
  function ensureDir(path) {
    try {
      if (!KOS.fs) return;
      var parts = path.split('/').filter(Boolean), cur = '';
      for (var i = 0; i < parts.length; i++) {
        cur += '/' + parts[i];
        if (KOS.fs.exists && !KOS.fs.exists(cur) && KOS.fs.mkdir) KOS.fs.mkdir(cur);
      }
    } catch (e) { /* ignore */ }
  }
  /* Deterministic PRNG (mulberry32) + string hash, for seeded 示意 data. */
  function hashStr(s) {
    var h = 2166136261;
    s = String(s);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function rngFrom(seed) {
    var a = (typeof seed === 'number' ? seed : hashStr(seed)) >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function shuffle(arr, rng) {
    var out = arr.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = out[i]; out[i] = out[j]; out[j] = t;
    }
    return out;
  }
  function dateKey(d) {
    d = d instanceof Date ? d : new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function levenshtein(a, b) {
    a = String(a); b = String(b);
    var m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= n; j++) prev[j] = j;
    for (i = 1; i <= m; i++) {
      cur[0] = i;
      for (j = 1; j <= n; j++) {
        var cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      var tmp = prev; prev = cur; cur = tmp;
    }
    return prev[n];
  }
  function copyText(text, done) {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard &&
          navigator.clipboard.writeText) {
        navigator.clipboard.writeText(String(text)).then(
          function () { if (done) done(true); },
          function () { if (done) done(false); });
        return true;
      }
    } catch (e) { /* ignore */ }
    if (done) done(false);
    return false;
  }
  function downloadBlob(name, blob) {
    if (!inBrowser()) return false;
    try {
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click();
      setTimeout(function () {
        try { document.body.removeChild(a); URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
      }, 400);
      return true;
    } catch (e) { return false; }
  }
  function downloadText(name, text, mime) {
    if (typeof Blob === 'undefined') return false;
    return downloadBlob(name, new Blob([text], { type: mime || 'text/plain;charset=utf-8' }));
  }

  /* DOM helpers (only called inside open(), i.e. in a browser). */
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
  var BTN_ON = BTN + 'background:#2f6fed;color:#fff;border-color:#2f6fed;font-weight:600;';
  var INPUT = 'padding:6px 8px;border:1px solid rgba(128,128,128,.45);' +
    'border-radius:6px;background:rgba(128,128,128,.08);color:inherit;' +
    'font-size:14px;box-sizing:border-box;';
  var CARD = 'border:1px solid rgba(128,128,128,.3);border-radius:10px;' +
    'padding:10px 12px;background:rgba(128,128,128,.06);';
  var MUTED = 'opacity:.72;font-size:12px;line-height:1.55;';
  var ROOT = 'display:flex;flex-direction:column;gap:10px;padding:12px;' +
    'height:100%;box-sizing:border-box;overflow:auto;font-size:14px;';
  function btn(parent, label, onClick, style) {
    var b = h('button', style || BTN, label, parent);
    b.type = 'button';
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function textInput(parent, placeholder, value, style) {
    var el = h('input', INPUT + (style || ''), null, parent);
    el.type = 'text';
    if (placeholder) el.placeholder = placeholder;
    if (value != null) el.value = value;
    return el;
  }
  function numInput(parent, value, style) {
    var el = h('input', INPUT + (style || ''), null, parent);
    el.type = 'number';
    el.step = 'any';
    if (value != null) el.value = value;
    return el;
  }
  function selectOf(parent, options, value, style) {
    var el = h('select', INPUT + (style || ''), null, parent);
    options.forEach(function (o) {
      var opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      el.appendChild(opt);
    });
    if (value != null) el.value = value;
    return el;
  }
  function row(parent, style) {
    return h('div', 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;' + (style || ''),
      null, parent);
  }
  function sectionTitle(parent, text) {
    return h('div', 'font-weight:700;font-size:15px;margin-top:4px;', text, parent);
  }
  function tabBar(parent, tabs, activeId, onPick) {
    var bar = row(parent, 'gap:6px;');
    var buttons = {};
    tabs.forEach(function (t) {
      buttons[t.id] = btn(bar, t.label, function () { onPick(t.id); },
        t.id === activeId ? BTN_ON : BTN);
    });
    return {
      setActive: function (id) {
        tabs.forEach(function (t) {
          buttons[t.id].setAttribute('style', t.id === id ? BTN_ON : BTN);
        });
      }
    };
  }

  /* ================================================================ */
  /* 1. 單位換算 Pro (os2-converter)                                   */
  /* Unit model: base = (value + offset) * factor, except reciprocal  */
  /* units (油耗 L/100km) where base = factor / value. Temperature    */
  /* and shoe sizes use the affine offset. 台灣常用單位 flagged tw.   */
  /* ================================================================ */

  function U(id, name, symbol, factor, extra) {
    var u = { id: id, name: name, symbol: symbol, factor: factor, offset: 0, tw: false };
    if (extra) for (var k in extra) u[k] = extra[k];
    return u;
  }
  var CONVERTER_CATEGORIES = [
    { id: 'length', label: '長度', icon: '📏', base: 'm', units: [
      U('mm', '毫米', 'mm', 0.001), U('cm', '公分', 'cm', 0.01),
      U('m', '公尺', 'm', 1), U('km', '公里', 'km', 1000),
      U('inch', '英吋', 'in', 0.0254, { aliases: ['"', '吋', '英寸'] }),
      U('foot', '英尺', 'ft', 0.3048, { aliases: ["'", '呎'] }),
      U('yard', '碼', 'yd', 0.9144), U('mile', '英里', 'mi', 1609.344),
      U('nmi', '海里', 'nmi', 1852),
      U('chi', '台尺', '台尺', 0.30303, { tw: true, aliases: ['尺'] }),
      U('cun', '台寸', '台寸', 0.030303, { tw: true, aliases: ['寸'] }),
      U('zhang', '台丈', '台丈', 3.0303, { tw: true, aliases: ['丈'] }),
      U('li', '華里', '里', 500), U('au', '天文單位', 'AU', 1.495978707e11),
      U('ly', '光年', 'ly', 9.4607304725808e15), U('pc', '秒差距', 'pc', 3.08567758149137e16)
    ] },
    { id: 'weight', label: '重量', icon: '⚖️', base: 'kg', units: [
      U('mg', '毫克', 'mg', 1e-6), U('g', '公克', 'g', 0.001),
      U('kg', '公斤', 'kg', 1), U('t', '公噸', 't', 1000),
      U('oz', '盎司', 'oz', 0.028349523125), U('lb', '磅', 'lb', 0.45359237),
      U('jin-tw', '台斤', '台斤', 0.6, { tw: true, aliases: ['斤'] }),
      U('liang-tw', '台兩', '台兩', 0.0375, { tw: true, aliases: ['兩'] }),
      U('qian-tw', '台錢', '錢', 0.00375, { tw: true }),
      U('jin-cn', '市斤', '市斤', 0.5),
      U('carat', '克拉', 'ct', 0.0002), U('ozt', '金衡盎司', 'ozt', 0.0311034768)
    ] },
    { id: 'area', label: '面積', icon: '🟦', base: 'm2', units: [
      U('cm2', '平方公分', 'cm²', 0.0001, { aliases: ['cm2'] }),
      U('m2', '平方公尺', 'm²', 1, { aliases: ['m2', '平方米'] }),
      U('km2', '平方公里', 'km²', 1e6, { aliases: ['km2'] }),
      U('ha', '公頃', 'ha', 10000), U('are', '公畝', 'a', 100),
      U('ping', '坪', '坪', 3.305785123966942, { tw: true }),
      U('jia', '甲', '甲', 9699.173553719008, { tw: true }),
      U('fen', '分（地）', '分', 969.9173553719008, { tw: true, aliases: ['分地'] }),
      U('mu', '畝', '畝', 666.6666667),
      U('ft2', '平方英尺', 'ft²', 0.09290304, { aliases: ['ft2', 'sqft'] }),
      U('acre', '英畝', 'acre', 4046.8564224), U('mi2', '平方英里', 'mi²', 2589988.110336)
    ] },
    { id: 'volume', label: '體積', icon: '🧪', base: 'l', units: [
      U('ml', '毫升', 'mL', 0.001, { aliases: ['cc', '毫升'] }),
      U('l', '公升', 'L', 1, { aliases: ['liter', 'litre'] }),
      U('m3', '立方公尺', 'm³', 1000, { aliases: ['m3'] }),
      U('cm3', '立方公分', 'cm³', 0.001, { aliases: ['cm3'] }),
      U('gal-us', '美制加侖', 'gal', 3.785411784),
      U('gal-uk', '英制加侖', 'gal(UK)', 4.54609),
      U('floz', '液體盎司', 'fl oz', 0.0295735295625),
      U('cup', '杯', 'cup', 0.2365882365), U('tbsp', '大匙', 'tbsp', 0.0147867648),
      U('tsp', '小匙', 'tsp', 0.00492892159),
      U('dou', '斗', '斗', 18.039, { tw: true }), U('sheng', '升（台）', '台升', 1.8039, { tw: true }),
      U('bbl', '桶（石油）', 'bbl', 158.987294928)
    ] },
    { id: 'temperature', label: '溫度', icon: '🌡️', base: 'c', units: [
      U('c', '攝氏', '°C', 1, { aliases: ['C', '攝氏度'] }),
      U('f', '華氏', '°F', 5 / 9, { offset: -32, aliases: ['F', '華氏度'] }),
      U('k', '克耳文', 'K', 1, { offset: -273.15, aliases: ['kelvin'] }),
      U('r', '蘭金', '°R', 5 / 9, { offset: -491.67 })
    ] },
    { id: 'speed', label: '速度', icon: '🏎️', base: 'kmh', units: [
      U('kmh', '公里/小時', 'km/h', 1, { aliases: ['kmh', 'kph'] }),
      U('ms', '公尺/秒', 'm/s', 3.6), U('mph', '英里/小時', 'mph', 1.609344),
      U('knot', '節', 'kn', 1.852, { aliases: ['節', 'knots'] }),
      U('mach', '馬赫（海平面）', 'Mach', 1225.044),
      U('cms', '公分/秒', 'cm/s', 0.036), U('fts', '英尺/秒', 'ft/s', 1.09728)
    ] },
    { id: 'time', label: '時間', icon: '⏱️', base: 's', units: [
      U('ms', '毫秒', 'ms', 0.001), U('s', '秒', 's', 1, { aliases: ['秒鐘'] }),
      U('min', '分鐘', 'min', 60, { aliases: ['分', '分鐘'] }),
      U('h', '小時', 'h', 3600, { aliases: ['hr', '小時', '鐘頭'] }),
      U('day', '天', '天', 86400, { aliases: ['日'] }),
      U('week', '週', '週', 604800, { aliases: ['星期'] }),
      U('month', '月（平均）', '月', 2629746), U('year', '年（平均）', '年', 31556952),
      U('us', '微秒', 'µs', 1e-6), U('ns', '奈秒', 'ns', 1e-9)
    ] },
    { id: 'data', label: '資料', icon: '💾', base: 'byte', units: [
      U('bit', '位元', 'bit', 0.125), U('byte', '位元組', 'B', 1),
      U('kb', 'KB（十進位）', 'KB', 1000), U('mb', 'MB', 'MB', 1e6),
      U('gb', 'GB', 'GB', 1e9), U('tb', 'TB', 'TB', 1e12), U('pb', 'PB', 'PB', 1e15),
      U('kib', 'KiB（二進位）', 'KiB', 1024), U('mib', 'MiB', 'MiB', 1048576),
      U('gib', 'GiB', 'GiB', 1073741824), U('tib', 'TiB', 'TiB', 1099511627776)
    ] },
    { id: 'pressure', label: '壓力', icon: '🎈', base: 'pa', units: [
      U('pa', '帕斯卡', 'Pa', 1), U('kpa', '千帕', 'kPa', 1000),
      U('mpa', '百萬帕', 'MPa', 1e6), U('bar', '巴', 'bar', 100000),
      U('atm', '大氣壓', 'atm', 101325), U('mmhg', '毫米汞柱', 'mmHg', 133.322387415),
      U('torr', '托', 'Torr', 133.322368421), U('psi', '磅/平方英吋', 'psi', 6894.757293168),
      U('inhg', '英吋汞柱', 'inHg', 3386.389)
    ] },
    { id: 'energy', label: '能量', icon: '⚡', base: 'j', units: [
      U('j', '焦耳', 'J', 1), U('kj', '千焦', 'kJ', 1000),
      U('cal', '卡', 'cal', 4.184), U('kcal', '大卡', 'kcal', 4184, { aliases: ['大卡', '千卡'] }),
      U('wh', '瓦時', 'Wh', 3600), U('kwh', '度（千瓦時）', 'kWh', 3600000, { tw: true, aliases: ['度'] }),
      U('ev', '電子伏特', 'eV', 1.602176634e-19), U('btu', '英熱單位', 'BTU', 1055.05585262),
      U('tce', '噸標準煤', 'tce', 2.93076e10)
    ] },
    { id: 'power', label: '功率', icon: '🔌', base: 'w', units: [
      U('w', '瓦', 'W', 1), U('kw', '千瓦', 'kW', 1000), U('mw', '百萬瓦', 'MW', 1e6),
      U('hp', '馬力（英制）', 'hp', 745.6998715822702),
      U('ps', '馬力（公制）', 'PS', 735.49875),
      U('btuh', 'BTU/小時', 'BTU/h', 0.29307107),
      U('calps', '卡/秒', 'cal/s', 4.184)
    ] },
    { id: 'angle', label: '角度', icon: '📐', base: 'deg', units: [
      U('deg', '度', '°', 1, { aliases: ['deg', '度'] }),
      U('rad', '弧度', 'rad', 180 / Math.PI),
      U('grad', '百分度', 'gon', 0.9),
      U('arcmin', '角分', '′', 1 / 60), U('arcsec', '角秒', '″', 1 / 3600),
      U('rev', '圈', 'rev', 360, { aliases: ['圈'] })
    ] },
    { id: 'fuel', label: '油耗', icon: '⛽', base: 'kml', units: [
      U('kml', '公里/公升', 'km/L', 1),
      U('l100', '公升/100公里', 'L/100km', 100, { reciprocal: true }),
      U('mpg-us', '英里/美加侖', 'mpg', 0.425143707),
      U('mpg-uk', '英里/英加侖', 'mpg(UK)', 0.35400619),
      U('lkm', '公升/公里', 'L/km', 1, { reciprocal: true })
    ] },
    { id: 'shoe', label: '鞋碼', icon: '👟', base: 'cm', units: [
      U('cm', '腳長公分', 'cm', 1),
      U('us-m', '美碼（男）', 'US♂', 0.8467, { offset: 23.0 }),
      U('us-w', '美碼（女）', 'US♀', 0.8467, { offset: 20.9 }),
      U('uk', '英碼', 'UK', 0.8467, { offset: 23.5 }),
      U('eu', '歐碼', 'EU', 0.6667, { offset: -2.0 }),
      U('jp', '日碼（cm）', 'JP', 1)
    ] },
    { id: 'paper', label: '紙張尺寸', icon: '📄', base: 'mm2', units: [
      U('mm2', '平方毫米', 'mm²', 1),
      U('a0', 'A0 (841×1189)', 'A0', 841 * 1189), U('a1', 'A1 (594×841)', 'A1', 594 * 841),
      U('a2', 'A2 (420×594)', 'A2', 420 * 594), U('a3', 'A3 (297×420)', 'A3', 297 * 420),
      U('a4', 'A4 (210×297)', 'A4', 210 * 297), U('a5', 'A5 (148×210)', 'A5', 148 * 210),
      U('a6', 'A6 (105×148)', 'A6', 105 * 148),
      U('b4', 'B4 (257×364)', 'B4', 257 * 364), U('b5', 'B5 (182×257)', 'B5', 182 * 257),
      U('letter', 'Letter (216×279)', 'Letter', 215.9 * 279.4),
      U('legal', 'Legal (216×356)', 'Legal', 215.9 * 355.6),
      U('k16', '16開 (185×260)', '16開', 185 * 260, { tw: true }),
      U('k8', '8開 (260×370)', '8開', 260 * 370, { tw: true })
    ] }
  ];
  var PAPER_DIMS = {
    a0: [841, 1189], a1: [594, 841], a2: [420, 594], a3: [297, 420],
    a4: [210, 297], a5: [148, 210], a6: [105, 148], b4: [257, 364],
    b5: [182, 257], letter: [215.9, 279.4], legal: [215.9, 355.6],
    k16: [185, 260], k8: [260, 370]
  };
  function converterCategory(id) {
    for (var i = 0; i < CONVERTER_CATEGORIES.length; i++) {
      if (CONVERTER_CATEGORIES[i].id === id) return CONVERTER_CATEGORIES[i];
    }
    return null;
  }
  function converterUnit(catId, unitId) {
    var cat = converterCategory(catId);
    if (!cat) return null;
    for (var i = 0; i < cat.units.length; i++) {
      if (cat.units[i].id === unitId) return cat.units[i];
    }
    return null;
  }
  function unitToBase(unit, value) {
    value = Number(value);
    if (unit.reciprocal) return value === 0 ? Infinity : unit.factor / value;
    return (value + (unit.offset || 0)) * unit.factor;
  }
  function unitFromBase(unit, base) {
    if (unit.reciprocal) return base === 0 ? Infinity : unit.factor / base;
    return base / unit.factor - (unit.offset || 0);
  }
  function convertUnit(catId, value, fromId, toId) {
    var from = converterUnit(catId, fromId), to = converterUnit(catId, toId);
    if (!from || !to || !isFinite(Number(value))) return NaN;
    return unitFromBase(to, unitToBase(from, Number(value)));
  }
  function convertAllUnits(catId, value, fromId) {
    var cat = converterCategory(catId);
    if (!cat) return [];
    return cat.units.map(function (u) {
      return { unit: u, value: convertUnit(catId, value, fromId, u.id) };
    });
  }
  function formatConverted(value, precision) {
    if (value == null || !isFinite(value)) return '—';
    var p = precision == null ? 6 : clamp(Math.round(precision), 0, 12);
    if (value !== 0 && (Math.abs(value) >= 1e15 || Math.abs(value) < 1e-6)) {
      return value.toExponential(Math.min(p, 8));
    }
    var s = Number(value.toFixed(p)).toString();
    var parts = s.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return parts.join('.');
  }
  /* Alias index for expression parsing: symbol/name/alias -> {cat, unit}.
     Longer aliases win, so 「台斤」 beats 「斤」 and 「km/h」 beats 「km」. */
  var ALIAS_INDEX = null;
  function aliasIndex() {
    if (ALIAS_INDEX) return ALIAS_INDEX;
    var list = [];
    CONVERTER_CATEGORIES.forEach(function (cat) {
      cat.units.forEach(function (u) {
        var names = [u.symbol, u.name, u.id].concat(u.aliases || []);
        names.forEach(function (n) {
          if (n) list.push({ alias: String(n).toLowerCase(), catId: cat.id, unitId: u.id });
        });
      });
    });
    list.sort(function (a, b) { return b.alias.length - a.alias.length; });
    ALIAS_INDEX = list;
    return list;
  }
  var ZH_DIGITS = { '零': 0, '一': 1, '二': 2, '兩': 2, '三': 3, '四': 4, '五': 5,
    '六': 6, '七': 7, '八': 8, '九': 9, '壹': 1, '貳': 2, '參': 3, '肆': 4, '伍': 5,
    '陸': 6, '柒': 7, '捌': 8, '玖': 9 };
  function parseZhNumber(s) {
    /* Handles 一百二十三 / 三點五 / 一萬二千 style inputs. */
    s = String(s);
    if (!/^[零一二兩三四五六七八九壹貳參肆伍陸柒捌玖十拾百佰千仟萬億點]+$/.test(s)) return NaN;
    var dot = s.indexOf('點');
    var intPart = dot >= 0 ? s.slice(0, dot) : s;
    var fracPart = dot >= 0 ? s.slice(dot + 1) : '';
    var small = { '十': 10, '拾': 10, '百': 100, '佰': 100, '千': 1000, '仟': 1000 };
    var big = { '萬': 1e4, '億': 1e8 };
    var total = 0, section = 0, num = null, i, ch;
    for (i = 0; i < intPart.length; i++) {
      ch = intPart.charAt(i);
      if (ch in ZH_DIGITS) { num = ZH_DIGITS[ch]; }
      else if (ch in small) {
        section += (num == null ? 1 : num) * small[ch];
        num = null;
      } else if (ch in big) {
        section += num || 0;
        total += (section || 1) * big[ch];
        section = 0; num = null;
      }
    }
    total += section + (num || 0);
    if (fracPart) {
      var frac = '';
      for (i = 0; i < fracPart.length; i++) {
        var d = ZH_DIGITS[fracPart.charAt(i)];
        if (d == null) return NaN;
        frac += d;
      }
      total += Number('0.' + frac);
    }
    return total;
  }
  function parseExpression(text) {
    /* "3.5 km" / "1坪" / "5台斤" / "三點五公里" / "1/2 inch" / "-40°F" */
    var s = trim(text).replace(/,/g, '');
    if (!s) return null;
    var value = NaN, rest = '';
    var m = s.match(/^([+-]?\d+)\s*\/\s*(\d+)\s*(.*)$/);
    if (m && Number(m[2]) !== 0) {
      value = Number(m[1]) / Number(m[2]); rest = trim(m[3]);
    } else {
      m = s.match(/^([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*(.*)$/);
      if (m) { value = Number(m[1]); rest = trim(m[2]); }
    }
    if (!isFinite(value)) {
      m = s.match(/^([零一二兩三四五六七八九壹貳參肆伍陸柒捌玖十拾百佰千仟萬億點]+)\s*(.*)$/);
      if (m) { value = parseZhNumber(m[1]); rest = trim(m[2]); }
    }
    if (!isFinite(value)) return null;
    if (!rest) return { value: value, catId: null, unitId: null, unitText: '' };
    var lower = rest.toLowerCase();
    var idx = aliasIndex();
    for (var i = 0; i < idx.length; i++) {
      if (lower === idx[i].alias) {
        return { value: value, catId: idx[i].catId, unitId: idx[i].unitId, unitText: rest };
      }
    }
    for (var j = 0; j < idx.length; j++) {
      if (lower.indexOf(idx[j].alias) === 0) {
        return { value: value, catId: idx[j].catId, unitId: idx[j].unitId, unitText: rest };
      }
    }
    return { value: value, catId: null, unitId: null, unitText: rest, unknownUnit: rest };
  }
  function parseConvertRequest(text) {
    /* "3.5 km to m" / "1坪 = 平方公尺" / "5台斤換公斤" */
    var s = trim(text);
    var parts = s.split(/\s+(?:to|in)\s+|\s*=\s*|換成|換|轉成|轉/i);
    if (parts.length < 2) return null;
    var left = parseExpression(parts[0]);
    if (!left || !left.catId) return null;
    var targetText = trim(parts.slice(1).join(' ')).toLowerCase();
    var idx = aliasIndex();
    for (var i = 0; i < idx.length; i++) {
      if (idx[i].catId === left.catId && targetText === idx[i].alias) {
        return { value: left.value, catId: left.catId, fromId: left.unitId, toId: idx[i].unitId };
      }
    }
    return null;
  }
  function paperInfo(unitId) {
    var d = PAPER_DIMS[unitId];
    if (!d) return null;
    return { widthMm: d[0], heightMm: d[1], areaMm2: d[0] * d[1],
      diagonalMm: Math.sqrt(d[0] * d[0] + d[1] * d[1]) };
  }
  var converter = {
    categories: CONVERTER_CATEGORIES,
    category: converterCategory,
    unit: converterUnit,
    convert: convertUnit,
    convertAll: convertAllUnits,
    format: formatConverted,
    parseExpression: parseExpression,
    parseConvertRequest: parseConvertRequest,
    parseZhNumber: parseZhNumber,
    paperInfo: paperInfo,
    taiwanUnits: function () {
      var out = [];
      CONVERTER_CATEGORIES.forEach(function (cat) {
        cat.units.forEach(function (u) {
          if (u.tw) out.push({ catId: cat.id, catLabel: cat.label, unit: u });
        });
      });
      return out;
    }
  };

  /* ================================================================ */
  /* 2. 匯率換算 (os2-currency) — 示意匯率，非即時、非投資建議        */
  /* Rates are illustrative TWD-per-unit constants, labelled 示意.    */
  /* ================================================================ */

  var CURRENCIES = [
    { code: 'TWD', name: '新台幣', symbol: 'NT$', twd: 1, digits: 0 },
    { code: 'USD', name: '美元', symbol: '$', twd: 31.5, digits: 2 },
    { code: 'JPY', name: '日圓', symbol: '¥', twd: 0.21, digits: 0 },
    { code: 'EUR', name: '歐元', symbol: '€', twd: 34.2, digits: 2 },
    { code: 'CNY', name: '人民幣', symbol: '¥', twd: 4.35, digits: 2 },
    { code: 'HKD', name: '港幣', symbol: 'HK$', twd: 4.03, digits: 2 },
    { code: 'KRW', name: '韓元', symbol: '₩', twd: 0.023, digits: 0 },
    { code: 'GBP', name: '英鎊', symbol: '£', twd: 40.1, digits: 2 },
    { code: 'AUD', name: '澳幣', symbol: 'A$', twd: 20.6, digits: 2 },
    { code: 'CAD', name: '加幣', symbol: 'C$', twd: 22.9, digits: 2 },
    { code: 'SGD', name: '新加坡幣', symbol: 'S$', twd: 23.6, digits: 2 },
    { code: 'THB', name: '泰銖', symbol: '฿', twd: 0.92, digits: 2 },
    { code: 'VND', name: '越南盾', symbol: '₫', twd: 0.00126, digits: 0 },
    { code: 'PHP', name: '菲律賓披索', symbol: '₱', twd: 0.54, digits: 2 },
    { code: 'MYR', name: '馬來西亞令吉', symbol: 'RM', twd: 7.1, digits: 2 },
    { code: 'IDR', name: '印尼盾', symbol: 'Rp', twd: 0.00195, digits: 0 },
    { code: 'CHF', name: '瑞士法郎', symbol: 'CHF', twd: 35.8, digits: 2 },
    { code: 'NZD', name: '紐西蘭幣', symbol: 'NZ$', twd: 19.0, digits: 2 },
    { code: 'INR', name: '印度盧比', symbol: '₹', twd: 0.38, digits: 2 },
    { code: 'MOP', name: '澳門幣', symbol: 'MOP$', twd: 3.91, digits: 2 }
  ];
  function currencyOf(code) {
    code = String(code || '').toUpperCase();
    for (var i = 0; i < CURRENCIES.length; i++) {
      if (CURRENCIES[i].code === code) return CURRENCIES[i];
    }
    return null;
  }
  function currencyRate(from, to) {
    var f = currencyOf(from), t = currencyOf(to);
    if (!f || !t) return NaN;
    return f.twd / t.twd;
  }
  function convertCurrency(amount, from, to) {
    var rate = currencyRate(from, to);
    if (!isFinite(rate) || !isFinite(Number(amount))) return NaN;
    return Number(amount) * rate;
  }
  function formatMoney(amount, code) {
    var c = currencyOf(code);
    if (!isFinite(amount)) return '—';
    var digits = c ? c.digits : 2;
    var s = Math.abs(amount).toFixed(digits);
    var parts = s.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (amount < 0 ? '-' : '') + (c ? c.symbol + ' ' : '') + parts.join('.') +
      (c ? ' ' + c.code : '');
  }
  function crossRateMatrix(codes) {
    var list = (codes && codes.length ? codes : CURRENCIES.map(function (c) { return c.code; }))
      .filter(function (c) { return !!currencyOf(c); });
    return {
      codes: list,
      matrix: list.map(function (from) {
        return list.map(function (to) { return currencyRate(from, to); });
      })
    };
  }
  function currencyHistory(code, days) {
    /* Seeded random walk ending exactly at today's 示意 rate. */
    var c = currencyOf(code);
    if (!c) return [];
    var n = Math.floor(clamp(days == null ? 90 : days, 2, 365));
    var rng = rngFrom('fx-history:' + c.code);
    var vol = c.code === 'TWD' ? 0 : 0.0045;
    var steps = [], i;
    for (i = 0; i < n; i++) steps.push((rng() - 0.5) * 2 * vol + Math.sin(i / 11) * vol * 0.35);
    var out = new Array(n);
    out[n - 1] = c.twd;
    for (i = n - 2; i >= 0; i--) out[i] = out[i + 1] / (1 + steps[i + 1]);
    var today = new Date();
    return out.map(function (rate, idx) {
      var d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (n - 1 - idx));
      return { date: dateKey(d), rate: rate };
    });
  }
  function currencyChange(code, days) {
    var hist = currencyHistory(code, days || 30);
    if (hist.length < 2) return null;
    var first = hist[0].rate, last = hist[hist.length - 1].rate;
    var hi = -Infinity, lo = Infinity;
    hist.forEach(function (p) { hi = Math.max(hi, p.rate); lo = Math.min(lo, p.rate); });
    return { from: first, to: last, changePct: first ? (last / first - 1) * 100 : 0,
      high: hi, low: lo, days: hist.length };
  }
  function currencyWithFees(amount, from, to, opts) {
    /* opts: {feePct, fixedFee (in source currency), spreadPct} */
    opts = opts || {};
    amount = Number(amount);
    var feePct = clamp(Number(opts.feePct) || 0, 0, 100);
    var spreadPct = clamp(Number(opts.spreadPct) || 0, 0, 100);
    var fixedFee = Math.max(0, Number(opts.fixedFee) || 0);
    var midRate = currencyRate(from, to);
    if (!isFinite(amount) || !isFinite(midRate)) return null;
    var afterFixed = Math.max(0, amount - fixedFee);
    var pctFee = afterFixed * feePct / 100;
    var netSource = afterFixed - pctFee;
    var effectiveRate = midRate * (1 - spreadPct / 100);
    var received = netSource * effectiveRate;
    var ideal = amount * midRate;
    return {
      amount: amount, from: from, to: to, midRate: midRate,
      effectiveRate: effectiveRate, fixedFee: fixedFee, pctFee: pctFee,
      totalFeeSource: amount - netSource, netSource: netSource,
      received: received, idealReceived: ideal,
      totalCostTarget: ideal - received,
      totalCostPct: ideal ? (ideal - received) / ideal * 100 : 0
    };
  }
  function travelBudget(opts) {
    /* {dailyBudget, days, currency, homeCurrency, travelers, bufferPct} */
    opts = opts || {};
    var daily = Math.max(0, Number(opts.dailyBudget) || 0);
    var days = Math.max(0, Math.floor(Number(opts.days) || 0));
    var travelers = Math.max(1, Math.floor(Number(opts.travelers) || 1));
    var bufferPct = clamp(Number(opts.bufferPct) || 0, 0, 200);
    var cur = opts.currency || 'JPY';
    var home = opts.homeCurrency || 'TWD';
    var subtotal = daily * days * travelers;
    var buffer = subtotal * bufferPct / 100;
    var total = subtotal + buffer;
    var categories = [
      { id: 'food', label: '餐飲', pct: 35 }, { id: 'stay', label: '住宿', pct: 35 },
      { id: 'transport', label: '交通', pct: 15 }, { id: 'fun', label: '門票娛樂', pct: 10 },
      { id: 'misc', label: '雜支購物', pct: 5 }
    ].map(function (c) {
      return { id: c.id, label: c.label, pct: c.pct,
        amount: total * c.pct / 100,
        homeAmount: convertCurrency(total * c.pct / 100, cur, home) };
    });
    return {
      dailyBudget: daily, days: days, travelers: travelers, currency: cur,
      homeCurrency: home, subtotal: subtotal, buffer: buffer, bufferPct: bufferPct,
      total: total, perPerson: travelers ? total / travelers : total,
      perDayAll: days ? total / days : total,
      homeTotal: convertCurrency(total, cur, home),
      homePerDay: convertCurrency(days ? total / days : total, cur, home),
      categories: categories
    };
  }
  var ZH_FORMAL_DIGITS = ['零', '壹', '貳', '參', '肆', '伍', '陸', '柒', '捌', '玖'];
  function zhSectionWords(n) {
    /* 0..9999 -> 壹仟貳佰參拾肆 with internal 零 collapsing. */
    var units = ['', '拾', '佰', '仟'];
    var s = '', zeroPending = false;
    for (var pos = 3; pos >= 0; pos--) {
      var d = Math.floor(n / Math.pow(10, pos)) % 10;
      if (d === 0) {
        if (s) zeroPending = true;
      } else {
        if (zeroPending) { s += '零'; zeroPending = false; }
        s += ZH_FORMAL_DIGITS[d] + units[pos];
      }
    }
    return s;
  }
  function amountInWordsZh(amount) {
    /* Formal financial 大寫: 1234.56 -> 壹仟貳佰參拾肆元伍角陸分 */
    amount = Number(amount);
    if (!isFinite(amount)) return '';
    var neg = amount < 0;
    amount = Math.abs(amount);
    var cents = Math.round(amount * 100);
    var intPart = Math.floor(cents / 100);
    var jiao = Math.floor(cents % 100 / 10);
    var fen = cents % 10;
    var intWords;
    if (intPart === 0) {
      intWords = '零';
    } else {
      var bigUnits = ['', '萬', '億', '兆'];
      var sections = [];
      var rest = intPart;
      while (rest > 0) { sections.push(rest % 10000); rest = Math.floor(rest / 10000); }
      intWords = '';
      var zeroSection = false;
      for (var i = sections.length - 1; i >= 0; i--) {
        var sec = sections[i];
        if (sec === 0) { zeroSection = true; continue; }
        if (zeroSection && intWords) intWords += '零';
        else if (i < sections.length - 1 && sec < 1000 && intWords &&
                 !/零$/.test(intWords)) intWords += '零';
        intWords += zhSectionWords(sec) + bigUnits[i];
        zeroSection = false;
      }
    }
    var out = intWords + '元';
    if (jiao === 0 && fen === 0) out += '整';
    else {
      if (jiao > 0) out += ZH_FORMAL_DIGITS[jiao] + '角';
      else if (fen > 0) out += '零';
      if (fen > 0) out += ZH_FORMAL_DIGITS[fen] + '分';
      else out += '整';
    }
    return (neg ? '負' : '') + out;
  }
  function numberInWordsZh(n) {
    /* Plain reading for integers: 2026 -> 二千零二十六 (not formal). */
    n = Math.floor(Math.abs(Number(n) || 0));
    if (n === 0) return '零';
    var digits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
    var units = ['', '十', '百', '千'];
    var big = ['', '萬', '億', '兆'];
    var sections = [];
    while (n > 0) { sections.push(n % 10000); n = Math.floor(n / 10000); }
    var out = '', zeroSec = false;
    for (var i = sections.length - 1; i >= 0; i--) {
      var sec = sections[i];
      if (!sec) { zeroSec = true; continue; }
      if ((zeroSec || (i < sections.length - 1 && sec < 1000)) && out) out += '零';
      var s = '', zp = false;
      for (var pos = 3; pos >= 0; pos--) {
        var d = Math.floor(sec / Math.pow(10, pos)) % 10;
        if (!d) { if (s) zp = true; }
        else {
          if (zp) { s += '零'; zp = false; }
          if (!(pos === 1 && d === 1 && !s && i === sections.length - 1)) s += digits[d];
          s += units[pos];
        }
      }
      out += s + big[i];
      zeroSec = false;
    }
    return out;
  }
  var currency = {
    currencies: CURRENCIES,
    of: currencyOf,
    rate: currencyRate,
    convert: convertCurrency,
    format: formatMoney,
    crossMatrix: crossRateMatrix,
    history: currencyHistory,
    change: currencyChange,
    withFees: currencyWithFees,
    travelBudget: travelBudget,
    amountInWordsZh: amountInWordsZh,
    numberInWordsZh: numberInWordsZh,
    disclaimer: '示意匯率，非即時匯率，不構成投資或換匯建議。'
  };

  /* ================================================================ */
  /* 3. 字典 (os2-dictionary) — EN→ZH ~300 詞 + 成語詞典 ~120 則      */
  /* Rows: [word, phonetic, pos, meanings(；分隔), example]            */
  /* ================================================================ */

  var DICT_ROWS = [
    ['apple', 'ˈæpəl', 'n.', '蘋果', 'An apple a day keeps the doctor away.'],
    ['banana', 'bəˈnɑːnə', 'n.', '香蕉', 'Monkeys love bananas.'],
    ['cat', 'kæt', 'n.', '貓', 'The cat is sleeping on the sofa.'],
    ['dog', 'dɔːɡ', 'n.', '狗', 'My dog likes to play in the park.'],
    ['elephant', 'ˈelɪfənt', 'n.', '大象', 'The elephant has a long trunk.'],
    ['family', 'ˈfæməli', 'n.', '家庭；家人', 'Family comes first.'],
    ['garden', 'ˈɡɑːrdən', 'n.', '花園', 'She grows tomatoes in the garden.'],
    ['happy', 'ˈhæpi', 'adj.', '快樂的', 'I am happy to see you.'],
    ['island', 'ˈaɪlənd', 'n.', '島嶼', 'Taiwan is a beautiful island.'],
    ['journey', 'ˈdʒɜːrni', 'n.', '旅程', 'Life is a long journey.'],
    ['kitchen', 'ˈkɪtʃɪn', 'n.', '廚房', 'Mom is cooking in the kitchen.'],
    ['language', 'ˈlæŋɡwɪdʒ', 'n.', '語言', 'English is a global language.'],
    ['mountain', 'ˈmaʊntən', 'n.', '山', 'We climbed the mountain yesterday.'],
    ['night', 'naɪt', 'n.', '夜晚', 'Good night, sleep well.'],
    ['ocean', 'ˈoʊʃən', 'n.', '海洋', 'The ocean is deep and blue.'],
    ['people', 'ˈpiːpəl', 'n.', '人們', 'Many people live in Taipei.'],
    ['question', 'ˈkwestʃən', 'n.', '問題；疑問', 'May I ask a question?'],
    ['river', 'ˈrɪvər', 'n.', '河流', 'The river flows to the sea.'],
    ['school', 'skuːl', 'n.', '學校', 'School starts at eight.'],
    ['teacher', 'ˈtiːtʃər', 'n.', '老師', 'Our teacher is very kind.'],
    ['umbrella', 'ʌmˈbrelə', 'n.', '雨傘', 'Take an umbrella; it may rain.'],
    ['village', 'ˈvɪlɪdʒ', 'n.', '村莊', 'He grew up in a small village.'],
    ['water', 'ˈwɔːtər', 'n.', '水', 'Please drink more water.'],
    ['window', 'ˈwɪndoʊ', 'n.', '窗戶', 'Open the window, please.'],
    ['yellow', 'ˈjeloʊ', 'adj.', '黃色的', 'The yellow bus is coming.'],
    ['animal', 'ˈænɪməl', 'n.', '動物', 'The zoo has many animals.'],
    ['beautiful', 'ˈbjuːtɪfəl', 'adj.', '美麗的', 'What a beautiful sunset!'],
    ['computer', 'kəmˈpjuːtər', 'n.', '電腦', 'My computer is very fast.'],
    ['delicious', 'dɪˈlɪʃəs', 'adj.', '美味的', 'This soup is delicious.'],
    ['enjoy', 'ɪnˈdʒɔɪ', 'v.', '享受；喜歡', 'Enjoy your meal!'],
    ['friend', 'frend', 'n.', '朋友', 'She is my best friend.'],
    ['guitar', 'ɡɪˈtɑːr', 'n.', '吉他', 'He plays the guitar well.'],
    ['hospital', 'ˈhɑːspɪtəl', 'n.', '醫院', 'The hospital is near the station.'],
    ['important', 'ɪmˈpɔːrtənt', 'adj.', '重要的', 'Health is important.'],
    ['juice', 'dʒuːs', 'n.', '果汁', 'I want orange juice.'],
    ['knowledge', 'ˈnɑːlɪdʒ', 'n.', '知識', 'Knowledge is power.'],
    ['library', 'ˈlaɪbreri', 'n.', '圖書館', 'Be quiet in the library.'],
    ['morning', 'ˈmɔːrnɪŋ', 'n.', '早晨', 'Good morning, everyone.'],
    ['notebook', 'ˈnoʊtbʊk', 'n.', '筆記本', 'Write it in your notebook.'],
    ['orange', 'ˈɔːrɪndʒ', 'n./adj.', '柳橙；橘色的', 'I eat an orange every day.'],
    ['picture', 'ˈpɪktʃər', 'n.', '圖片；照片', 'Look at this picture.'],
    ['quiet', 'ˈkwaɪət', 'adj.', '安靜的', 'Please be quiet.'],
    ['rainbow', 'ˈreɪnboʊ', 'n.', '彩虹', 'A rainbow appeared after the rain.'],
    ['student', 'ˈstuːdənt', 'n.', '學生', 'Every student has a book.'],
    ['travel', 'ˈtrævəl', 'v./n.', '旅行', 'I love to travel abroad.'],
    ['useful', 'ˈjuːsfəl', 'adj.', '有用的', 'This app is very useful.'],
    ['vegetable', 'ˈvedʒtəbəl', 'n.', '蔬菜', 'Eat more vegetables.'],
    ['weather', 'ˈweðər', 'n.', '天氣', 'The weather is fine today.'],
    ['young', 'jʌŋ', 'adj.', '年輕的', 'Young people learn fast.'],
    ['zebra', 'ˈziːbrə', 'n.', '斑馬', 'A zebra has black and white stripes.'],
    ['ability', 'əˈbɪləti', 'n.', '能力', 'She has the ability to lead.'],
    ['accept', 'əkˈsept', 'v.', '接受', 'Please accept my apology.'],
    ['achieve', 'əˈtʃiːv', 'v.', '達成', 'You can achieve your goals.'],
    ['advice', 'ədˈvaɪs', 'n.', '建議；忠告', 'Thank you for your advice.'],
    ['agree', 'əˈɡriː', 'v.', '同意', 'I agree with you.'],
    ['allow', 'əˈlaʊ', 'v.', '允許', 'Smoking is not allowed here.'],
    ['already', 'ɔːlˈredi', 'adv.', '已經', 'I have already finished.'],
    ['always', 'ˈɔːlweɪz', 'adv.', '總是', 'He always arrives early.'],
    ['amazing', 'əˈmeɪzɪŋ', 'adj.', '驚人的；了不起的', 'That was an amazing show.'],
    ['answer', 'ˈænsər', 'n./v.', '答案；回答', 'Please answer the question.'],
    ['arrive', 'əˈraɪv', 'v.', '抵達', 'The train arrives at noon.'],
    ['ask', 'æsk', 'v.', '問；請求', 'Ask me anything.'],
    ['attention', 'əˈtenʃən', 'n.', '注意；專注', 'Pay attention in class.'],
    ['available', 'əˈveɪləbəl', 'adj.', '可取得的；有空的', 'Are you available tomorrow?'],
    ['avoid', 'əˈvɔɪd', 'v.', '避免', 'Avoid making the same mistake.'],
    ['believe', 'bɪˈliːv', 'v.', '相信', 'I believe in you.'],
    ['belong', 'bɪˈlɔːŋ', 'v.', '屬於', 'This book belongs to me.'],
    ['benefit', 'ˈbenɪfɪt', 'n.', '好處；利益', 'Exercise has many benefits.'],
    ['besides', 'bɪˈsaɪdz', 'prep.', '除…之外', 'Besides English, she speaks Japanese.'],
    ['borrow', 'ˈbɑːroʊ', 'v.', '借入', 'May I borrow your pen?'],
    ['brave', 'breɪv', 'adj.', '勇敢的', 'The brave firefighter saved the child.'],
    ['breakfast', 'ˈbrekfəst', 'n.', '早餐', 'Breakfast is ready.'],
    ['bridge', 'brɪdʒ', 'n.', '橋', 'The bridge crosses the river.'],
    ['bright', 'braɪt', 'adj.', '明亮的；聰明的', 'She is a bright student.'],
    ['bring', 'brɪŋ', 'v.', '帶來', 'Bring your passport tomorrow.'],
    ['build', 'bɪld', 'v.', '建造', 'They build houses quickly.'],
    ['business', 'ˈbɪznəs', 'n.', '生意；商業', 'Business is doing well.'],
    ['busy', 'ˈbɪzi', 'adj.', '忙碌的', 'I am busy this week.'],
    ['careful', 'ˈkerfəl', 'adj.', '小心的', 'Be careful on the road.'],
    ['carry', 'ˈkæri', 'v.', '攜帶；搬運', 'Can you carry this bag?'],
    ['catch', 'kætʃ', 'v.', '抓住；趕上', 'Catch the ball!'],
    ['cause', 'kɔːz', 'n./v.', '原因；導致', 'What caused the delay?'],
    ['certain', 'ˈsɜːrtən', 'adj.', '確定的；某些', 'I am certain about it.'],
    ['challenge', 'ˈtʃælɪndʒ', 'n.', '挑戰', 'This is a big challenge.'],
    ['chance', 'tʃæns', 'n.', '機會', 'Give me a chance.'],
    ['change', 'tʃeɪndʒ', 'v./n.', '改變；零錢', 'People change over time.'],
    ['cheap', 'tʃiːp', 'adj.', '便宜的', 'This shirt is cheap.'],
    ['choose', 'tʃuːz', 'v.', '選擇', 'Choose one you like.'],
    ['city', 'ˈsɪti', 'n.', '城市', 'Taipei is a busy city.'],
    ['clean', 'kliːn', 'adj./v.', '乾淨的；打掃', 'Keep your room clean.'],
    ['clear', 'klɪr', 'adj.', '清楚的；晴朗的', 'The sky is clear today.'],
    ['close', 'kloʊz', 'v./adj.', '關閉；接近的', 'Close the door, please.'],
    ['clothes', 'kloʊðz', 'n.', '衣服', 'Wash your clothes.'],
    ['cloud', 'klaʊd', 'n.', '雲', 'Dark clouds are coming.'],
    ['coffee', 'ˈkɔːfi', 'n.', '咖啡', 'I drink coffee every morning.'],
    ['cold', 'koʊld', 'adj.', '冷的', 'It is cold in winter.'],
    ['collect', 'kəˈlekt', 'v.', '收集', 'He collects stamps.'],
    ['college', 'ˈkɑːlɪdʒ', 'n.', '學院；大學', 'She studies at college.'],
    ['color', 'ˈkʌlər', 'n.', '顏色', 'What color do you like?'],
    ['come', 'kʌm', 'v.', '來', 'Come here, please.'],
    ['comfortable', 'ˈkʌmftəbəl', 'adj.', '舒適的', 'This chair is comfortable.'],
    ['common', 'ˈkɑːmən', 'adj.', '常見的；共同的', 'It is a common mistake.'],
    ['company', 'ˈkʌmpəni', 'n.', '公司；陪伴', 'She works for a tech company.'],
    ['compare', 'kəmˈper', 'v.', '比較', 'Compare the two prices.'],
    ['complete', 'kəmˈpliːt', 'v./adj.', '完成；完整的', 'Complete the form first.'],
    ['concern', 'kənˈsɜːrn', 'n./v.', '擔憂；關心', 'Safety is our main concern.'],
    ['condition', 'kənˈdɪʃən', 'n.', '狀況；條件', 'The car is in good condition.'],
    ['consider', 'kənˈsɪdər', 'v.', '考慮', 'Consider all options.'],
    ['continue', 'kənˈtɪnjuː', 'v.', '繼續', 'Please continue your story.'],
    ['control', 'kənˈtroʊl', 'v./n.', '控制', 'Control your temper.'],
    ['cook', 'kʊk', 'v./n.', '烹飪；廚師', 'My father cooks well.'],
    ['correct', 'kəˈrekt', 'adj./v.', '正確的；改正', 'That answer is correct.'],
    ['country', 'ˈkʌntri', 'n.', '國家；鄉村', 'Taiwan is my country.'],
    ['course', 'kɔːrs', 'n.', '課程；過程', 'I took a cooking course.'],
    ['create', 'kriˈeɪt', 'v.', '創造', 'Artists create beauty.'],
    ['culture', 'ˈkʌltʃər', 'n.', '文化', 'Every culture is unique.'],
    ['customer', 'ˈkʌstəmər', 'n.', '顧客', 'The customer is always right.'],
    ['dangerous', 'ˈdeɪndʒərəs', 'adj.', '危險的', 'Driving fast is dangerous.'],
    ['decide', 'dɪˈsaɪd', 'v.', '決定', 'Decide before Friday.'],
    ['deliver', 'dɪˈlɪvər', 'v.', '遞送；發表', 'They deliver food quickly.'],
    ['depend', 'dɪˈpend', 'v.', '依賴；取決於', 'It depends on the weather.'],
    ['describe', 'dɪˈskraɪb', 'v.', '描述', 'Describe your hometown.'],
    ['design', 'dɪˈzaɪn', 'v./n.', '設計', 'She designs websites.'],
    ['develop', 'dɪˈveləp', 'v.', '發展；開發', 'Develop good habits.'],
    ['different', 'ˈdɪfərənt', 'adj.', '不同的', 'We have different tastes.'],
    ['difficult', 'ˈdɪfɪkəlt', 'adj.', '困難的', 'This math problem is difficult.'],
    ['dinner', 'ˈdɪnər', 'n.', '晚餐', 'Dinner is at seven.'],
    ['direction', 'dəˈrekʃən', 'n.', '方向；指示', 'Which direction is north?'],
    ['discover', 'dɪˈskʌvər', 'v.', '發現', 'Scientists discover new species.'],
    ['discuss', 'dɪˈskʌs', 'v.', '討論', 'Let us discuss the plan.'],
    ['distance', 'ˈdɪstəns', 'n.', '距離', 'What is the distance to Tainan?'],
    ['doctor', 'ˈdɑːktər', 'n.', '醫生', 'See a doctor if you feel ill.'],
    ['dream', 'driːm', 'n./v.', '夢想；作夢', 'Follow your dream.'],
    ['drive', 'draɪv', 'v.', '駕駛', 'Drive carefully.'],
    ['during', 'ˈdʊrɪŋ', 'prep.', '在…期間', 'During summer, it rains often.'],
    ['early', 'ˈɜːrli', 'adj./adv.', '早的；提早', 'Get up early tomorrow.'],
    ['earth', 'ɜːrθ', 'n.', '地球；土地', 'The earth is round.'],
    ['easy', 'ˈiːzi', 'adj.', '容易的', 'This test is easy.'],
    ['education', 'ˌedʒuˈkeɪʃən', 'n.', '教育', 'Education changes lives.'],
    ['effect', 'ɪˈfekt', 'n.', '影響；效果', 'The medicine had an effect.'],
    ['effort', 'ˈefərt', 'n.', '努力', 'Make an effort every day.'],
    ['either', 'ˈiːðər', 'adv.', '也（否定）；任一', 'I do not like it either.'],
    ['electric', 'ɪˈlektrɪk', 'adj.', '電的', 'An electric car is quiet.'],
    ['energy', 'ˈenərdʒi', 'n.', '能量；精力', 'Save energy at home.'],
    ['engineer', 'ˌendʒɪˈnɪr', 'n.', '工程師', 'She is a software engineer.'],
    ['enough', 'ɪˈnʌf', 'adj./adv.', '足夠的', 'We have enough time.'],
    ['enter', 'ˈentər', 'v.', '進入', 'Enter your password.'],
    ['environment', 'ɪnˈvaɪrənmənt', 'n.', '環境', 'Protect the environment.'],
    ['especially', 'ɪˈspeʃəli', 'adv.', '尤其', 'I love fruit, especially mangoes.'],
    ['even', 'ˈiːvən', 'adv.', '甚至', 'Even children can do it.'],
    ['event', 'ɪˈvent', 'n.', '事件；活動', 'The event starts tonight.'],
    ['every', 'ˈevri', 'adj.', '每個', 'Every day is a new chance.'],
    ['example', 'ɪɡˈzæmpəl', 'n.', '例子', 'For example, take this one.'],
    ['excellent', 'ˈeksələnt', 'adj.', '優秀的', 'Excellent work!'],
    ['except', 'ɪkˈsept', 'prep.', '除了', 'Everyone came except Tom.'],
    ['excited', 'ɪkˈsaɪtɪd', 'adj.', '興奮的', 'I am excited about the trip.'],
    ['exercise', 'ˈeksərsaɪz', 'n./v.', '運動；練習', 'Exercise keeps you healthy.'],
    ['expect', 'ɪkˈspekt', 'v.', '預期；期待', 'I expect good news.'],
    ['expensive', 'ɪkˈspensɪv', 'adj.', '昂貴的', 'That watch is expensive.'],
    ['experience', 'ɪkˈspɪriəns', 'n.', '經驗；經歷', 'Experience teaches us.'],
    ['explain', 'ɪkˈspleɪn', 'v.', '解釋', 'Please explain again.'],
    ['express', 'ɪkˈspres', 'v.', '表達', 'Express your feelings.'],
    ['factory', 'ˈfæktəri', 'n.', '工廠', 'The factory makes shoes.'],
    ['fail', 'feɪl', 'v.', '失敗', 'Do not be afraid to fail.'],
    ['famous', 'ˈfeɪməs', 'adj.', '著名的', 'Taipei 101 is famous.'],
    ['favorite', 'ˈfeɪvərɪt', 'adj.', '最喜歡的', 'Blue is my favorite color.'],
    ['fear', 'fɪr', 'n./v.', '恐懼；害怕', 'Fear not, I am here.'],
    ['feel', 'fiːl', 'v.', '感覺', 'I feel tired today.'],
    ['festival', 'ˈfestɪvəl', 'n.', '節日；慶典', 'The lantern festival is beautiful.'],
    ['field', 'fiːld', 'n.', '田野；領域', 'Rice grows in the field.'],
    ['fight', 'faɪt', 'v.', '戰鬥；打架', 'Fight for your rights.'],
    ['figure', 'ˈfɪɡjər', 'n.', '數字；身形；人物', 'Check the sales figures.'],
    ['finally', 'ˈfaɪnəli', 'adv.', '最後；終於', 'Finally, we arrived.'],
    ['find', 'faɪnd', 'v.', '找到；發現', 'Find your keys first.'],
    ['finish', 'ˈfɪnɪʃ', 'v.', '完成', 'Finish your homework.'],
    ['fire', 'faɪər', 'n.', '火', 'Do not play with fire.'],
    ['follow', 'ˈfɑːloʊ', 'v.', '跟隨；遵循', 'Follow the instructions.'],
    ['food', 'fuːd', 'n.', '食物', 'Taiwanese food is famous.'],
    ['foreign', 'ˈfɔːrən', 'adj.', '外國的', 'She speaks foreign languages.'],
    ['forget', 'fərˈɡet', 'v.', '忘記', 'Do not forget your umbrella.'],
    ['form', 'fɔːrm', 'n./v.', '表格；形成', 'Fill out the form.'],
    ['free', 'friː', 'adj.', '免費的；自由的', 'Admission is free.'],
    ['fresh', 'freʃ', 'adj.', '新鮮的', 'Fresh fish tastes better.'],
    ['friendly', 'ˈfrendli', 'adj.', '友善的', 'People here are friendly.'],
    ['front', 'frʌnt', 'n.', '前面', 'Sit in the front row.'],
    ['fruit', 'fruːt', 'n.', '水果', 'Fruit is good for health.'],
    ['funny', 'ˈfʌni', 'adj.', '有趣的；好笑的', 'That joke is funny.'],
    ['future', 'ˈfjuːtʃər', 'n.', '未來', 'Plan for the future.'],
    ['game', 'ɡeɪm', 'n.', '遊戲；比賽', 'Let us play a game.'],
    ['general', 'ˈdʒenərəl', 'adj.', '一般的；總體的', 'In general, it is safe.'],
    ['gentle', 'ˈdʒentəl', 'adj.', '溫柔的', 'Be gentle with the baby.'],
    ['gift', 'ɡɪft', 'n.', '禮物；天賦', 'Thank you for the gift.'],
    ['give', 'ɡɪv', 'v.', '給', 'Give me a hand.'],
    ['glad', 'ɡlæd', 'adj.', '高興的', 'I am glad to help.'],
    ['glass', 'ɡlæs', 'n.', '玻璃；杯子', 'A glass of water, please.'],
    ['goal', 'ɡoʊl', 'n.', '目標', 'Set a clear goal.'],
    ['government', 'ˈɡʌvərnmənt', 'n.', '政府', 'The government announced a policy.'],
    ['great', 'ɡreɪt', 'adj.', '偉大的；很棒的', 'Great job!'],
    ['green', 'ɡriːn', 'adj./n.', '綠色的；綠色', 'Green means go.'],
    ['ground', 'ɡraʊnd', 'n.', '地面', 'Sit on the ground.'],
    ['group', 'ɡruːp', 'n.', '群體；小組', 'Work in groups of four.'],
    ['grow', 'ɡroʊ', 'v.', '成長；種植', 'Plants grow in spring.'],
    ['guess', 'ɡes', 'v.', '猜測', 'Guess what happened!'],
    ['guest', 'ɡest', 'n.', '客人', 'Welcome, dear guest.'],
    ['guide', 'ɡaɪd', 'n./v.', '導遊；引導', 'The guide knows the city.'],
    ['habit', 'ˈhæbɪt', 'n.', '習慣', 'Reading is a good habit.'],
    ['happen', 'ˈhæpən', 'v.', '發生', 'What happened yesterday?'],
    ['hard', 'hɑːrd', 'adj./adv.', '困難的；努力地', 'Work hard, play hard.'],
    ['health', 'helθ', 'n.', '健康', 'Health is wealth.'],
    ['healthy', 'ˈhelθi', 'adj.', '健康的', 'Eat healthy food.'],
    ['hear', 'hɪr', 'v.', '聽見', 'Can you hear me?'],
    ['heart', 'hɑːrt', 'n.', '心臟；心', 'Follow your heart.'],
    ['heavy', 'ˈhevi', 'adj.', '重的', 'This box is heavy.'],
    ['help', 'help', 'v./n.', '幫助', 'Help yourself to tea.'],
    ['history', 'ˈhɪstəri', 'n.', '歷史', 'History repeats itself.'],
    ['hobby', 'ˈhɑːbi', 'n.', '嗜好', 'Painting is my hobby.'],
    ['holiday', 'ˈhɑːlədeɪ', 'n.', '假日', 'Enjoy your holiday.'],
    ['home', 'hoʊm', 'n.', '家', 'Home sweet home.'],
    ['honest', 'ˈɑːnɪst', 'adj.', '誠實的', 'Be honest with yourself.'],
    ['hope', 'hoʊp', 'v./n.', '希望', 'I hope you succeed.'],
    ['hot', 'hɑːt', 'adj.', '熱的；辣的', 'The soup is hot.'],
    ['hotel', 'hoʊˈtel', 'n.', '飯店', 'Book a hotel near the beach.'],
    ['hour', 'aʊər', 'n.', '小時', 'Wait for one hour.'],
    ['house', 'haʊs', 'n.', '房子', 'They bought a new house.'],
    ['however', 'haʊˈevər', 'adv.', '然而', 'However, it is not easy.'],
    ['huge', 'hjuːdʒ', 'adj.', '巨大的', 'A huge crowd gathered.'],
    ['human', 'ˈhjuːmən', 'n./adj.', '人類；人類的', 'To err is human.'],
    ['hungry', 'ˈhʌŋɡri', 'adj.', '餓的', 'I am hungry; let us eat.'],
    ['hurry', 'ˈhɜːri', 'v./n.', '趕快；匆忙', 'Hurry up, we are late.'],
    ['idea', 'aɪˈdiːə', 'n.', '想法；主意', 'That is a great idea.'],
    ['imagine', 'ɪˈmædʒɪn', 'v.', '想像', 'Imagine a world without war.'],
    ['improve', 'ɪmˈpruːv', 'v.', '改善；進步', 'Improve your English daily.'],
    ['include', 'ɪnˈkluːd', 'v.', '包括', 'Price includes tax.'],
    ['increase', 'ɪnˈkriːs', 'v.', '增加', 'Sales increase every year.'],
    ['industry', 'ˈɪndəstri', 'n.', '產業；工業', 'The chip industry is vital.'],
    ['information', 'ˌɪnfərˈmeɪʃən', 'n.', '資訊', 'For more information, visit us.'],
    ['inside', 'ɪnˈsaɪd', 'prep./adv.', '在裡面', 'Come inside, please.'],
    ['instead', 'ɪnˈsted', 'adv.', '反而；代替', 'Walk instead of driving.'],
    ['interest', 'ˈɪntrəst', 'n.', '興趣；利息', 'Music is my interest.'],
    ['international', 'ˌɪntərˈnæʃənəl', 'adj.', '國際的', 'An international airport.'],
    ['introduce', 'ˌɪntrəˈduːs', 'v.', '介紹', 'Let me introduce myself.'],
    ['invent', 'ɪnˈvent', 'v.', '發明', 'Edison invented the light bulb.'],
    ['invite', 'ɪnˈvaɪt', 'v.', '邀請', 'Invite your friends over.'],
    ['job', 'dʒɑːb', 'n.', '工作', 'She got a new job.'],
    ['join', 'dʒɔɪn', 'v.', '加入', 'Join our club!'],
    ['joy', 'dʒɔɪ', 'n.', '喜悅', 'Tears of joy.'],
    ['keep', 'kiːp', 'v.', '保持；保留', 'Keep smiling.'],
    ['key', 'kiː', 'n./adj.', '鑰匙；關鍵的', 'Practice is the key.'],
    ['kind', 'kaɪnd', 'adj./n.', '善良的；種類', 'Be kind to others.'],
    ['king', 'kɪŋ', 'n.', '國王', 'The king ruled wisely.'],
    ['knee', 'niː', 'n.', '膝蓋', 'He hurt his knee.'],
    ['knife', 'naɪf', 'n.', '刀子', 'Use a sharp knife.'],
    ['know', 'noʊ', 'v.', '知道；認識', 'I know the answer.'],
    ['labor', 'ˈleɪbər', 'n.', '勞力；勞工', 'Labor Day is a holiday.'],
    ['land', 'lænd', 'n./v.', '土地；降落', 'The plane will land soon.'],
    ['large', 'lɑːrdʒ', 'adj.', '大的', 'A large pizza, please.'],
    ['last', 'læst', 'adj./v.', '最後的；持續', 'Last night was fun.'],
    ['late', 'leɪt', 'adj./adv.', '遲到的；晚的', 'Do not be late.'],
    ['later', 'ˈleɪtər', 'adv.', '稍後', 'See you later.'],
    ['laugh', 'læf', 'v.', '笑', 'Laughter is good medicine.'],
    ['law', 'lɔː', 'n.', '法律', 'Obey the law.'],
    ['lazy', 'ˈleɪzi', 'adj.', '懶惰的', 'Do not be lazy.'],
    ['lead', 'liːd', 'v.', '領導；帶領', 'Lead by example.'],
    ['learn', 'lɜːrn', 'v.', '學習', 'Learn something new daily.'],
    ['leave', 'liːv', 'v.', '離開；留下', 'Leave a message.'],
    ['lend', 'lend', 'v.', '借出', 'Lend me your umbrella.'],
    ['lesson', 'ˈlesən', 'n.', '課程；教訓', 'Lesson one begins.'],
    ['letter', 'ˈletər', 'n.', '信；字母', 'Write a letter home.'],
    ['level', 'ˈlevəl', 'n.', '程度；等級', 'What is your level?'],
    ['life', 'laɪf', 'n.', '生活；生命', 'Life is beautiful.'],
    ['light', 'laɪt', 'n./adj.', '光；輕的', 'Turn on the light.'],
    ['like', 'laɪk', 'v./prep.', '喜歡；像', 'I like bubble tea.'],
    ['limit', 'ˈlɪmɪt', 'n./v.', '限制', 'Know your limits.'],
    ['line', 'laɪn', 'n.', '線；排隊', 'Stand in line.'],
    ['listen', 'ˈlɪsən', 'v.', '聽', 'Listen carefully.'],
    ['little', 'ˈlɪtəl', 'adj.', '小的；少許', 'A little sugar, please.'],
    ['live', 'lɪv', 'v.', '居住；活著', 'I live in Kaohsiung.'],
    ['local', 'ˈloʊkəl', 'adj.', '當地的', 'Try local snacks.'],
    ['long', 'lɔːŋ', 'adj.', '長的；久的', 'A long time ago.'],
    ['look', 'lʊk', 'v.', '看；看起來', 'Look at the sky.'],
    ['lose', 'luːz', 'v.', '失去；輸', 'Do not lose hope.'],
    ['loud', 'laʊd', 'adj.', '大聲的', 'The music is too loud.'],
    ['love', 'lʌv', 'v./n.', '愛', 'Love your family.'],
    ['luck', 'lʌk', 'n.', '運氣', 'Good luck!'],
    ['lunch', 'lʌntʃ', 'n.', '午餐', 'Lunch is at twelve.'],
    ['machine', 'məˈʃiːn', 'n.', '機器', 'The machine is broken.'],
    ['main', 'meɪn', 'adj.', '主要的', 'The main reason is cost.'],
    ['make', 'meɪk', 'v.', '做；製作', 'Make a wish.'],
    ['manage', 'ˈmænɪdʒ', 'v.', '管理；設法', 'Manage your time well.'],
    ['many', 'ˈmeni', 'adj.', '許多', 'Many thanks.'],
    ['market', 'ˈmɑːrkɪt', 'n.', '市場', 'Night markets are lively.'],
    ['marry', 'ˈmæri', 'v.', '結婚', 'They will marry in June.'],
    ['match', 'mætʃ', 'n./v.', '比賽；相配', 'Watch the match tonight.'],
    ['matter', 'ˈmætər', 'n./v.', '事情；要緊', 'It does not matter.'],
    ['maybe', 'ˈmeɪbi', 'adv.', '也許', 'Maybe tomorrow.'],
    ['meal', 'miːl', 'n.', '一餐', 'Enjoy your meal.'],
    ['mean', 'miːn', 'v.', '意思是；打算', 'What do you mean?'],
    ['measure', 'ˈmeʒər', 'v.', '測量', 'Measure twice, cut once.'],
    ['meet', 'miːt', 'v.', '遇見；開會', 'Nice to meet you.'],
    ['member', 'ˈmembər', 'n.', '成員；會員', 'Members get discounts.'],
    ['memory', 'ˈmeməri', 'n.', '記憶', 'Sweet memories.'],
    ['mention', 'ˈmenʃən', 'v.', '提及', 'Do not mention it.'],
    ['message', 'ˈmesɪdʒ', 'n.', '訊息', 'Send me a message.'],
    ['method', 'ˈmeθəd', 'n.', '方法', 'Try another method.'],
    ['middle', 'ˈmɪdəl', 'n./adj.', '中間', 'In the middle of the night.'],
    ['might', 'maɪt', 'modal', '可能', 'It might rain later.'],
    ['mind', 'maɪnd', 'n./v.', '心智；介意', 'Never mind.'],
    ['minute', 'ˈmɪnɪt', 'n.', '分鐘', 'Wait a minute.'],
    ['miss', 'mɪs', 'v.', '想念；錯過', 'I miss you.'],
    ['mistake', 'mɪˈsteɪk', 'n.', '錯誤', 'Everyone makes mistakes.'],
    ['modern', 'ˈmɑːdərn', 'adj.', '現代的', 'Modern art is diverse.'],
    ['moment', 'ˈmoʊmənt', 'n.', '時刻；片刻', 'Wait a moment.'],
    ['money', 'ˈmʌni', 'n.', '錢', 'Money cannot buy happiness.'],
    ['month', 'mʌnθ', 'n.', '月份', 'Next month is May.'],
    ['more', 'mɔːr', 'adj./adv.', '更多的', 'More tea, please.'],
    ['most', 'moʊst', 'adj./adv.', '最多的；最', 'Most people agree.'],
    ['mother', 'ˈmʌðər', 'n.', '母親', 'Mother knows best.'],
    ['move', 'muːv', 'v.', '移動；搬家', 'Move forward.'],
    ['movie', 'ˈmuːvi', 'n.', '電影', 'Watch a movie tonight.'],
    ['much', 'mʌtʃ', 'adj./adv.', '許多；很', 'Thank you very much.'],
    ['music', 'ˈmjuːzɪk', 'n.', '音樂', 'Music heals the soul.'],
    ['must', 'mʌst', 'modal', '必須', 'You must try this.'],
    ['name', 'neɪm', 'n.', '名字', 'What is your name?'],
    ['natural', 'ˈnætʃərəl', 'adj.', '自然的', 'Natural beauty.'],
    ['nature', 'ˈneɪtʃər', 'n.', '大自然；本性', 'Love nature.'],
    ['near', 'nɪr', 'prep./adj.', '靠近', 'Near the station.'],
    ['necessary', 'ˈnesəseri', 'adj.', '必要的', 'Sleep is necessary.'],
    ['need', 'niːd', 'v./n.', '需要', 'I need your help.'],
    ['neighbor', 'ˈneɪbər', 'n.', '鄰居', 'My neighbor is friendly.'],
    ['never', 'ˈnevər', 'adv.', '從不', 'Never give up.'],
    ['new', 'nuː', 'adj.', '新的', 'Happy new year!'],
    ['news', 'nuːz', 'n.', '新聞；消息', 'Good news travels fast.'],
    ['next', 'nekst', 'adj.', '下一個', 'Next stop, Taipei.'],
    ['nice', 'naɪs', 'adj.', '好的；友善的', 'Have a nice day.'],
    ['noise', 'nɔɪz', 'n.', '噪音', 'Too much noise.'],
    ['normal', 'ˈnɔːrməl', 'adj.', '正常的', 'That is normal.'],
    ['north', 'nɔːrθ', 'n./adj.', '北方', 'Head north.'],
    ['note', 'noʊt', 'n./v.', '筆記；注意', 'Take notes.'],
    ['nothing', 'ˈnʌθɪŋ', 'pron.', '沒有東西', 'Nothing is impossible.'],
    ['notice', 'ˈnoʊtɪs', 'v./n.', '注意到；通知', 'Did you notice?'],
    ['now', 'naʊ', 'adv.', '現在', 'Do it now.'],
    ['number', 'ˈnʌmbər', 'n.', '數字；號碼', 'What is your number?'],
    ['ocean', 'ˈoʊʃən', 'n.', '海洋；大洋', 'Cross the ocean.']
  ];
  /* Rows: [成語, 拼音, 釋義, 例句] */
  var IDIOM_ROWS = [
    ['一心一意', 'yī xīn yī yì', '專心致志，毫無雜念', '他一心一意準備考試。'],
    ['三心二意', 'sān xīn èr yì', '猶豫不決，意志不堅定', '做事不能三心二意。'],
    ['四面八方', 'sì miàn bā fāng', '各個方向、各地', '人們從四面八方趕來。'],
    ['五顏六色', 'wǔ yán liù sè', '色彩繽紛', '花園裡五顏六色的花開了。'],
    ['七上八下', 'qī shàng bā xià', '心神不安', '等放榜時他心裡七上八下。'],
    ['九牛一毛', 'jiǔ niú yī máo', '微不足道的一小部分', '這點錢只是九牛一毛。'],
    ['十全十美', 'shí quán shí měi', '完美無缺', '世上沒有十全十美的人。'],
    ['百發百中', 'bǎi fā bǎi zhòng', '射箭或做事每次都成功', '他的預測百發百中。'],
    ['千方百計', 'qiān fāng bǎi jì', '想盡各種辦法', '他千方百計想解決問題。'],
    ['萬眾一心', 'wàn zhòng yī xīn', '眾人團結一致', '萬眾一心，災後重建順利。'],
    ['守株待兔', 'shǒu zhū dài tù', '拘泥不知變通，坐等好運', '別守株待兔，要主動出擊。'],
    ['畫蛇添足', 'huà shé tiān zú', '多此一舉，反而壞事', '再加裝飾就是畫蛇添足。'],
    ['亡羊補牢', 'wáng yáng bǔ láo', '出錯後及時補救', '亡羊補牢，為時未晚。'],
    ['刻舟求劍', 'kè zhōu qiú jiàn', '不知變通，拘泥舊法', '時代變了，不能刻舟求劍。'],
    ['掩耳盜鈴', 'yǎn ěr dào líng', '自欺欺人', '逃避問題只是掩耳盜鈴。'],
    ['井底之蛙', 'jǐng dǐ zhī wā', '見識淺薄的人', '多旅行才不會成井底之蛙。'],
    ['狐假虎威', 'hú jiǎ hǔ wēi', '仗勢欺人', '他只是狐假虎威罷了。'],
    ['杯弓蛇影', 'bēi gōng shé yǐng', '疑神疑鬼，自相驚擾', '別杯弓蛇影，自己嚇自己。'],
    ['葉公好龍', 'yè gōng hào lóng', '表面愛好，實際害怕', '他說愛冒險，其實葉公好龍。'],
    ['愚公移山', 'yú gōng yí shān', '堅持不懈，終能成功', '愚公移山的精神值得學習。'],
    ['精衛填海', 'jīng wèi tián hǎi', '意志堅定，不畏艱難', '她有精衛填海的毅力。'],
    ['臥薪嘗膽', 'wò xīn cháng dǎn', '刻苦自勵，發憤圖強', '他臥薪嘗膽，終於考上理想學校。'],
    ['破釜沉舟', 'pò fǔ chén zhōu', '下定決心，不留退路', '這次他破釜沉舟，全力一搏。'],
    ['背水一戰', 'bèi shuǐ yī zhàn', '處於絕境，奮力求勝', '決賽時全隊背水一戰。'],
    ['胸有成竹', 'xiōng yǒu chéng zhú', '做事前已有完整計畫', '他胸有成竹地走上台。'],
    ['熟能生巧', 'shú néng shēng qiǎo', '熟練後自然靈巧', '多練習，熟能生巧。'],
    ['勤能補拙', 'qín néng bǔ zhuō', '勤奮可彌補天資不足', '勤能補拙是他的座右銘。'],
    ['學無止境', 'xué wú zhǐ jìng', '學習沒有盡頭', '學無止境，活到老學到老。'],
    ['溫故知新', 'wēn gù zhī xīn', '複習舊知而有新體會', '溫故知新，考試更穩。'],
    ['舉一反三', 'jǔ yī fǎn sān', '由一例推知其他', '聰明的學生能舉一反三。'],
    ['融會貫通', 'róng huì guàn tōng', '把知識融合成一體', '讀通原理才能融會貫通。'],
    ['循序漸進', 'xún xù jiàn jìn', '按步驟逐漸前進', '學習要循序漸進。'],
    ['持之以恆', 'chí zhī yǐ héng', '長期堅持不懈', '運動貴在持之以恆。'],
    ['鍥而不捨', 'qiè ér bù shě', '堅持到底不放棄', '鍥而不捨，金石可鏤。'],
    ['水滴石穿', 'shuǐ dī shí chuān', '恆心可克服困難', '水滴石穿，貴在堅持。'],
    ['鐵杵磨針', 'tiě chǔ mó zhēn', '只要有恆心，難事可成', '鐵杵磨針的故事勉勵他。'],
    ['自強不息', 'zì qiáng bù xī', '努力向上，永不懈怠', '天行健，君子以自強不息。'],
    ['厚德載物', 'hòu dé zài wù', '品德深厚，包容萬物', '厚德載物是為人之道。'],
    ['謙虛謹慎', 'qiān xū jǐn shèn', '謙遜而小心', '成功後更要謙虛謹慎。'],
    ['實事求是', 'shí shì qiú shì', '從實際出發探求真相', '做研究要實事求是。'],
    ['言行一致', 'yán xíng yī zhì', '說的和做的一致', '領導者應言行一致。'],
    ['光明磊落', 'guāng míng lěi luò', '坦蕩正直', '他做人光明磊落。'],
    ['大公無私', 'dà gōng wú sī', '完全為公，不徇私', '法官必須大公無私。'],
    ['見義勇為', 'jiàn yì yǒng wéi', '看到正義之事勇於去做', '他見義勇為救了落水者。'],
    ['助人為樂', 'zhù rén wéi lè', '以幫助他人為快樂', '助人為樂是她的信念。'],
    ['雪中送炭', 'xuě zhōng sòng tàn', '在困境中給予幫助', '這筆捐款真是雪中送炭。'],
    ['錦上添花', 'jǐn shàng tiān huā', '好上加好', '得獎後再獲表揚，錦上添花。'],
    ['同甘共苦', 'tóng gān gòng kǔ', '共同享受幸福、分擔苦難', '夫妻同甘共苦數十年。'],
    ['患難與共', 'huàn nàn yǔ gòng', '共同承擔危難', '真朋友患難與共。'],
    ['肝膽相照', 'gān dǎn xiāng zhào', '真心相待，坦誠相見', '他們肝膽相照，無話不談。'],
    ['情同手足', 'qíng tóng shǒu zú', '感情如兄弟般深厚', '兩人情同手足。'],
    ['一見如故', 'yī jiàn rú gù', '初次見面就像老朋友', '他們一見如故，聊了整晚。'],
    ['志同道合', 'zhì tóng dào hé', '志向相同，道路一致', '志同道合的人一起創業。'],
    ['齊心協力', 'qí xīn xié lì', '同心合力', '全班齊心協力完成佈置。'],
    ['眾志成城', 'zhòng zhì chéng chéng', '眾人一心，力量如城牆', '眾志成城，難關可過。'],
    ['同心同德', 'tóng xīn tóng dé', '思想行動一致', '團隊同心同德。'],
    ['和衷共濟', 'hé zhōng gòng jì', '同心協力渡過困難', '大家和衷共濟，共度危機。'],
    ['風雨同舟', 'fēng yǔ tóng zhōu', '共同經歷患難', '多年來他們風雨同舟。'],
    ['春風化雨', 'chūn fēng huà yǔ', '良好的教育感化', '老師春風化雨，桃李滿門。'],
    ['桃李滿門', 'táo lǐ mǎn mén', '學生眾多', '教授桃李滿門。'],
    ['誨人不倦', 'huì rén bù juàn', '教導別人不知疲倦', '他誨人不倦，深受愛戴。'],
    ['因材施教', 'yīn cái shī jiào', '依學生資質施教', '好的老師懂得因材施教。'],
    ['循循善誘', 'xún xún shàn yòu', '善於引導啟發', '她循循善誘，學生進步快。'],
    ['一絲不苟', 'yī sī bù gǒu', '做事認真仔細', '他工作一絲不苟。'],
    ['精益求精', 'jīng yì qiú jīng', '好了還要更好', '工匠精神就是精益求精。'],
    ['力爭上游', 'lì zhēng shàng yóu', '努力爭取進步', '他力爭上游，成績躍升。'],
    ['奮發圖強', 'fèn fā tú qiáng', '振作精神謀求強盛', '青年應奮發圖強。'],
    ['自力更生', 'zì lì gēng shēng', '靠自己力量生活發展', '他自力更生創業。'],
    ['艱苦奮鬥', 'jiān kǔ fèn dòu', '在困苦中努力', '前輩艱苦奮鬥的精神。'],
    ['披荊斬棘', 'pī jīng zhǎn jí', '克服重重困難', '創業者披荊斬棘。'],
    ['乘風破浪', 'chéng fēng pò làng', '不畏艱險，勇往直前', '祝你乘風破浪，前程似錦。'],
    ['勇往直前', 'yǒng wǎng zhí qián', '勇敢地一直向前', '面對挑戰，勇往直前。'],
    ['一往無前', 'yī wǎng wú qián', '毫無畏懼地前進', '全隊一往無前。'],
    ['勢如破竹', 'shì rú pò zhú', '氣勢銳不可當', '球隊連勝，勢如破竹。'],
    ['所向無敵', 'suǒ xiàng wú dí', '力量強大，無人能敵', '這支隊伍所向無敵。'],
    ['百戰百勝', 'bǎi zhàn bǎi shèng', '每次作戰都勝利', '知己知彼，百戰百勝。'],
    ['旗開得勝', 'qí kāi dé shèng', '一開始就勝利', '祝你旗開得勝。'],
    ['馬到成功', 'mǎ dào chéng gōng', '迅速成功', '祝你馬到成功。'],
    ['心想事成', 'xīn xiǎng shì chéng', '心裡想的都能實現', '新年快樂，心想事成。'],
    ['萬事如意', 'wàn shì rú yì', '一切順利如意', '祝您萬事如意。'],
    ['年年有餘', 'nián nián yǒu yú', '每年都有富餘', '年夜飯吃魚，年年有餘。'],
    ['龍馬精神', 'lóng mǎ jīng shén', '精力旺盛', '祝長輩龍馬精神。'],
    ['福星高照', 'fú xīng gāo zhào', '運氣好，福氣臨門', '他今年福星高照。'],
    ['吉祥如意', 'jí xiáng rú yì', '吉利順心', '吉祥如意，平安健康。'],
    ['花好月圓', 'huā hǎo yuè yuán', '美好圓滿', '中秋花好月圓。'],
    ['鳥語花香', 'niǎo yǔ huā xiāng', '春日美好景象', '春天鳥語花香。'],
    ['山清水秀', 'shān qīng shuǐ xiù', '風景優美', '這裡山清水秀。'],
    ['風和日麗', 'fēng hé rì lì', '天氣晴和美好', '今天風和日麗，適合郊遊。'],
    ['秋高氣爽', 'qiū gāo qì shuǎng', '秋天天氣清爽', '秋高氣爽，正好登山。'],
    ['冰天雪地', 'bīng tiān xuě dì', '冰雪覆蓋的寒冷景象', '北方冬天冰天雪地。'],
    ['烈日當空', 'liè rì dāng kōng', '太陽猛烈照射', '烈日當空，注意防曬。'],
    ['傾盆大雨', 'qīng pén dà yǔ', '雨下得非常大', '午後下起傾盆大雨。'],
    ['電閃雷鳴', 'diàn shǎn léi míng', '閃電打雷', '夜裡電閃雷鳴。'],
    ['雲開霧散', 'yún kāi wù sàn', '陰霾散去，真相大白', '誤會解開，雲開霧散。'],
    ['柳暗花明', 'liǔ àn huā míng', '絕境中出現轉機', '柳暗花明又一村。'],
    ['峰迴路轉', 'fēng huí lù zhuǎn', '事情出現轉機', '談判峰迴路轉，達成共識。'],
    ['柳暗花明又一村', 'liǔ àn huā míng yòu yī cūn', '困境中見希望', '別放棄，柳暗花明又一村。'],
    ['山重水複', 'shān zhòng shuǐ fù', '山水重疊，路途曲折', '山重水複疑無路。'],
    ['海闊天空', 'hǎi kuò tiān kōng', '心胸開闊或天地廣大', '退一步海闊天空。'],
    ['天高地厚', 'tiān gāo dì hòu', '恩情深厚或世事艱難', '不知天高地厚。'],
    ['日新月異', 'rì xīn yuè yì', '進步發展迅速', '科技日新月異。'],
    ['瞬息萬變', 'shùn xī wàn biàn', '變化極快', '市場瞬息萬變。'],
    ['今非昔比', 'jīn fēi xī bǐ', '現在與過去大不相同', '家鄉今非昔比。'],
    ['物是人非', 'wù shì rén fēi', '景物依舊人事已變', '重遊故地，物是人非。'],
    ['滄海桑田', 'cāng hǎi sāng tián', '世事變化巨大', '百年滄海桑田。'],
    ['光陰似箭', 'guāng yīn sì jiàn', '時間過得飛快', '光陰似箭，珍惜當下。'],
    ['歲月如梭', 'suì yuè rú suō', '時間流逝迅速', '歲月如梭，轉眼十年。'],
    ['分秒必爭', 'fēn miǎo bì zhēng', '珍惜每一分每一秒', '搶救病人分秒必爭。'],
    ['爭分奪秒', 'zhēng fēn duó miǎo', '盡量抓緊時間', '團隊爭分奪秒趕工。'],
    ['夜以繼日', 'yè yǐ jì rì', '日夜不停地工作', '工程師夜以繼日修復系統。'],
    ['廢寢忘食', 'fèi qǐn wàng shí', '專心到忘記睡覺吃飯', '他廢寢忘食做研究。'],
    ['專心致志', 'zhuān xīn zhì zhì', '全神貫注', '學生專心致志聽講。'],
    ['全神貫注', 'quán shén guàn zhù', '精神高度集中', '棋手全神貫注。'],
    ['聚精會神', 'jù jīng huì shén', '集中精神', '大家聚精會神看比賽。'],
    ['目不轉睛', 'mù bù zhuǎn jīng', '盯著看不轉眼', '孩子目不轉睛看魔術。'],
    ['耳目一新', 'ěr mù yī xīn', '感覺煥然一新', '改版後耳目一新。'],
    ['煥然一新', 'huàn rán yī xīn', '呈現全新面貌', '房間整理後煥然一新。'],
    ['面目全非', 'miàn mù quán fēi', '樣子完全改變', '老街已面目全非。'],
    ['脫胎換骨', 'tuō tāi huàn gǔ', '徹底改變', '訓練後他脫胎換骨。'],
    ['改頭換面', 'gǎi tóu huàn miàn', '改變外表或形式', '網站改頭換面。'],
    ['洗心革面', 'xǐ xīn gé miàn', '徹底悔改', '他洗心革面，重新做人。'],
    ['痛改前非', 'tòng gǎi qián fēi', '徹底改正錯誤', '他痛改前非。'],
    ['知錯能改', 'zhī cuò néng gǎi', '知道錯誤並改正', '知錯能改，善莫大焉。'],
    ['亡羊補牢猶未晚', 'wáng yáng bǔ láo yóu wèi wǎn', '補救還來得及', '亡羊補牢猶未晚，現在改還行。'],
    ['前車之鑑', 'qián chē zhī jiàn', '先前的失敗可作借鑑', '以他為前車之鑑。'],
    ['後事之師', 'hòu shì zhī shī', '可作為日後借鑑', '前事不忘，後事之師。'],
    ['未雨綢繆', 'wèi yǔ chóu móu', '事先做好準備', '未雨綢繆，備好雨具。'],
    ['有備無患', 'yǒu bèi wú huàn', '事先準備就不怕出事', '有備無患，多帶一份文件。'],
    ['防患未然', 'fáng huàn wèi rán', '在災禍發生前預防', '定期檢查，防患未然。'],
    ['居安思危', 'jū ān sī wēi', '安逸時想到危險', '居安思危是領導者的修養。'],
    ['高瞻遠矚', 'gāo zhān yuǎn zhǔ', '眼光遠大', '他高瞻遠矚，佈局十年。'],
    ['深謀遠慮', 'shēn móu yuǎn lǜ', '計畫周密，考慮長遠', '深謀遠慮才能走得遠。'],
    ['運籌帷幄', 'yùn chóu wéi wò', '在後方策劃指揮', '他運籌帷幄，決勝千里。'],
    ['決勝千里', 'jué shèng qiān lǐ', '在遠處決定勝負', '運籌帷幄，決勝千里。'],
    ['料事如神', 'liào shì rú shén', '預料事情非常準確', '他料事如神。'],
    ['洞若觀火', 'dòng ruò guān huǒ', '觀察清楚透徹', '他對局勢洞若觀火。'],
    ['明察秋毫', 'míng chá qiū háo', '眼力敏銳，細節必察', '法官明察秋毫。'],
    ['一目了然', 'yī mù liǎo rán', '一眼就看清楚', '圖表一目了然。'],
    ['心知肚明', 'xīn zhī dù míng', '心裡非常清楚', '他心知肚明，只是不說。'],
    ['心領神會', 'xīn lǐng shén huì', '心裡領會其意', '兩人相視一笑，心領神會。'],
    ['心照不宣', 'xīn zhào bù xuān', '彼此明白不說出', '他們心照不宣。'],
    ['不言而喻', 'bù yán ér yù', '不用說就明白', '努力的重要性不言而喻。'],
    ['言簡意賅', 'yán jiǎn yì gāi', '話少而意思完整', '他的報告言簡意賅。'],
    ['侃侃而談', 'kǎn kǎn ér tán', '從容不迫地談論', '她侃侃而談，毫不怯場。'],
    ['滔滔不絕', 'tāo tāo bù jué', '話多連續不斷', '他滔滔不絕講了三小時。'],
    ['口若懸河', 'kǒu ruò xuán hé', '口才好，說話流暢', '業務口若懸河。'],
    ['妙語如珠', 'miào yǔ rú zhū', '言談精彩動人', '主持人妙語如珠。'],
    ['出口成章', 'chū kǒu chéng zhāng', '說話就成文章，才思敏捷', '詩人出口成章。'],
    ['文思泉湧', 'wén sī quán yǒng', '寫作靈感豐富', '深夜他文思泉湧。'],
    ['下筆如神', 'xià bǐ rú shén', '寫作迅速而精彩', '作家下筆如神。'],
    ['字斟句酌', 'zì zhēn jù zhuó', '仔細推敲文字', '合約條文要字斟句酌。'],
    ['深思熟慮', 'shēn sī shú lǜ', '深入思考', '深思熟慮後再決定。'],
    ['三思而行', 'sān sī ér xíng', '反覆考慮後再行動', '投資要三思而行。'],
    ['集思廣益', 'jí sī guǎng yì', '集中眾人智慧', '開會集思廣益。'],
    ['群策群力', 'qún cè qún lì', '眾人出謀出力', '群策群力完成專案。'],
    ['博採眾長', 'bó cǎi zhòng cháng', '廣泛吸收各家長處', '博採眾長，精進技藝。'],
    ['取長補短', 'qǔ cháng bǔ duǎn', '吸取長處彌補短處', '隊員取長補短。'],
    ['揚長避短', 'yáng cháng bì duǎn', '發揮長處避開短處', '策略上揚長避短。'],
    ['錦囊妙計', 'jǐn náng miào jì', '巧妙的計策', '他獻上錦囊妙計。'],
    ['神機妙算', 'shén jī miào suàn', '謀略高明，預料準確', '軍師神機妙算。'],
    ['足智多謀', 'zú zhì duō móu', '智慧豐富，計謀多', '他足智多謀。'],
    ['老謀深算', 'lǎo móu shēn suàn', '謀劃周密老練', '談判桌上他老謀深算。'],
    ['見多識廣', 'jiàn duō shí guǎng', '見識廣博', '旅行讓人見多識廣。'],
    ['博學多才', 'bó xué duō cái', '學問廣博，才華多', '教授博學多才。'],
    ['才華洋溢', 'cái huá yáng yì', '才華充分流露', '年輕畫家才華洋溢。'],
    ['出類拔萃', 'chū lèi bá cuì', '超出同類，特別優秀', '她在班上出類拔萃。'],
    ['鶴立雞群', 'hè lì jī qún', '才能突出', '他在人群中鶴立雞群。'],
    ['獨一無二', 'dú yī wú èr', '唯一沒有第二個', '每個人都是獨一無二的。'],
    ['舉世無雙', 'jǔ shì wú shuāng', '全世界找不到第二個', '他的技藝舉世無雙。'],
    ['空前絕後', 'kōng qián jué hòu', '從前沒有以後也不會有', '這是空前絕後的壯舉。'],
    ['前所未有', 'qián suǒ wèi yǒu', '從來沒有過', '前所未有的挑戰。'],
    ['聞所未聞', 'wén suǒ wèi wén', '從來沒聽說過', '這真是聞所未聞。'],
    ['大開眼界', 'dà kāi yǎn jiè', '增廣見聞', '這趟旅行讓我大開眼界。'],
    ['耳濡目染', 'ěr rú mù rǎn', '長期受影響', '孩子耳濡目染學會禮貌。'],
    ['潛移默化', 'qián yí mò huà', '不知不覺受影響改變', '閱讀潛移默化改變氣質。'],
    ['春風得意', 'chūn fēng dé yì', '事業順利，心情愉快', '他升遷後春風得意。'],
    ['意氣風發', 'yì qì fēng fā', '精神振奮，氣概豪邁', '青年意氣風發。'],
    ['神采奕奕', 'shén cǎi yì yì', '精神飽滿有光彩', '她神采奕奕走進會場。'],
    ['容光煥發', 'róng guāng huàn fā', '臉色紅潤有光彩', '休息後容光煥發。'],
    ['精神抖擻', 'jīng shén dǒu sǒu', '精神振奮', '晨跑後精神抖擻。'],
    ['朝氣蓬勃', 'zhāo qì péng bó', '充滿生氣活力', '校園朝氣蓬勃。'],
    ['生機盎然', 'shēng jī àng rán', '充滿生命力', '春天生機盎然。'],
    ['欣欣向榮', 'xīn xīn xiàng róng', '蓬勃發展', '產業欣欣向榮。'],
    ['蒸蒸日上', 'zhēng zhēng rì shàng', '事業天天向上發展', '公司業績蒸蒸日上。'],
    ['如日中天', 'rú rì zhōng tiān', '發展到最興盛階段', '他的事業如日中天。'],
    ['名列前茅', 'míng liè qián máo', '名次排在前面', '她成績名列前茅。'],
    ['獨占鰲頭', 'dú zhàn áo tóu', '居首位', '他在比賽中獨占鰲頭。'],
    ['名副其實', 'míng fù qí shí', '名聲與實際相符', '他是名副其實的專家。'],
    ['實至名歸', 'shí zhì míng guī', '有了實績，名聲自然歸屬', '得獎實至名歸。'],
    ['眾望所歸', 'zhòng wàng suǒ guī', '眾人期望所向', '他當選是眾望所歸。'],
    ['當之無愧', 'dāng zhī wú kuì', '承受得起，毫不慚愧', '冠軍當之無愧。']
  ];
  var DICTIONARY = [];
  var DICT_BY_WORD = {};
  DICT_ROWS.forEach(function (r) {
    if (DICT_BY_WORD[r[0]]) return;
    var entry = { word: r[0], phonetic: r[1], pos: r[2],
      meanings: r[3].split('；'), example: r[4] };
    DICTIONARY.push(entry);
    DICT_BY_WORD[r[0]] = entry;
  });
  var IDIOMS = IDIOM_ROWS.map(function (r) {
    return { idiom: r[0], pinyin: r[1], meaning: r[2], example: r[3] };
  });
  function dictLookup(word) {
    return DICT_BY_WORD[String(word || '').toLowerCase().trim()] || null;
  }
  function dictSearch(query, limit) {
    var q = String(query || '').toLowerCase().trim();
    var max = limit == null ? 20 : limit;
    if (!q) return [];
    var exact = [], prefix = [], contains = [], fuzzy = [];
    DICTIONARY.forEach(function (e) {
      if (e.word === q) exact.push(e);
      else if (e.word.indexOf(q) === 0) prefix.push(e);
      else if (e.word.indexOf(q) >= 0) contains.push(e);
      else if (q.length >= 3) {
        var d = levenshtein(q, e.word);
        var threshold = q.length <= 4 ? 1 : 2;
        if (d <= threshold) fuzzy.push({ entry: e, distance: d });
      }
    });
    /* Also match by Chinese meaning substring. */
    var byMeaning = DICTIONARY.filter(function (e) {
      return e.meanings.join('').indexOf(q) >= 0 && exact.indexOf(e) < 0;
    });
    fuzzy.sort(function (a, b) {
      return a.distance - b.distance || a.entry.word.localeCompare(b.entry.word);
    });
    var seen = {}, out = [];
    exact.concat(prefix, contains, byMeaning,
      fuzzy.map(function (f) { return f.entry; })).forEach(function (e) {
      if (!seen[e.word] && out.length < max) { seen[e.word] = 1; out.push(e); }
    });
    return out;
  }
  function idiomSearch(query, limit) {
    var q = String(query || '').trim();
    var max = limit == null ? 20 : limit;
    if (!q) return [];
    var exact = [], partial = [], byMeaning = [];
    IDIOMS.forEach(function (e) {
      if (e.idiom === q) exact.push(e);
      else if (e.idiom.indexOf(q) >= 0) partial.push(e);
      else if (e.meaning.indexOf(q) >= 0 || e.pinyin.replace(/\s/g, '').indexOf(q.toLowerCase()) >= 0) {
        byMeaning.push(e);
      }
    });
    return exact.concat(partial, byMeaning).slice(0, max);
  }
  function wordOfDay(date) {
    var key = dateKey(date instanceof Date ? date : new Date());
    return DICTIONARY[hashStr('word:' + key) % DICTIONARY.length];
  }
  function idiomOfDay(date) {
    var key = dateKey(date instanceof Date ? date : new Date());
    return IDIOMS[hashStr('idiom:' + key) % IDIOMS.length];
  }
  function dictQuiz(seed, count) {
    /* Multiple-choice: pick word, correct meaning + 3 distractors. */
    var rng = rngFrom(seed == null ? 'quiz:' + dateKey() : seed);
    var n = Math.floor(clamp(count == null ? 10 : count, 1, 50));
    var pool = shuffle(DICTIONARY, rng);
    var questions = [];
    for (var i = 0; i < n && i < pool.length; i++) {
      var entry = pool[i];
      var distractors = [];
      var guard = 0;
      while (distractors.length < 3 && guard++ < 200) {
        var cand = DICTIONARY[Math.floor(rng() * DICTIONARY.length)];
        if (cand.word !== entry.word &&
            distractors.indexOf(cand.meanings[0]) < 0 &&
            cand.meanings[0] !== entry.meanings[0]) {
          distractors.push(cand.meanings[0]);
        }
      }
      var options = shuffle([entry.meanings[0]].concat(distractors), rng);
      questions.push({
        word: entry.word, phonetic: entry.phonetic, pos: entry.pos,
        example: entry.example, options: options,
        answerIndex: options.indexOf(entry.meanings[0]),
        meanings: entry.meanings.slice()
      });
    }
    return questions;
  }
  function idiomQuiz(seed, count) {
    var rng = rngFrom(seed == null ? 'idiom-quiz:' + dateKey() : seed);
    var n = Math.floor(clamp(count == null ? 10 : count, 1, 50));
    var pool = shuffle(IDIOMS, rng);
    var questions = [];
    for (var i = 0; i < n && i < pool.length; i++) {
      var entry = pool[i], distractors = [], guard = 0;
      while (distractors.length < 3 && guard++ < 200) {
        var cand = IDIOMS[Math.floor(rng() * IDIOMS.length)];
        if (cand.idiom !== entry.idiom && distractors.indexOf(cand.meaning) < 0) {
          distractors.push(cand.meaning);
        }
      }
      var options = shuffle([entry.meaning].concat(distractors), rng);
      questions.push({ idiom: entry.idiom, pinyin: entry.pinyin,
        example: entry.example, options: options,
        answerIndex: options.indexOf(entry.meaning) });
    }
    return questions;
  }
  function flashcardDeck(seed, count) {
    var rng = rngFrom(seed == null ? 'flash:' + dateKey() : seed);
    var n = Math.floor(clamp(count == null ? 20 : count, 1, DICTIONARY.length));
    return shuffle(DICTIONARY, rng).slice(0, n).map(function (e) {
      return { front: e.word, phonetic: e.phonetic, pos: e.pos,
        back: e.meanings.join('；'), example: e.example };
    });
  }
  var dictionary = {
    entries: DICTIONARY,
    idioms: IDIOMS,
    lookup: dictLookup,
    search: dictSearch,
    searchIdioms: idiomSearch,
    wordOfDay: wordOfDay,
    idiomOfDay: idiomOfDay,
    quiz: dictQuiz,
    idiomQuiz: idiomQuiz,
    flashcards: flashcardDeck,
    levenshtein: levenshtein
  };

  /* ================================================================ */
  /* 4. 翻譯玩具 (os2-translator) — 玩具示意，非專業翻譯              */
  /* Phrasebook rows: [category, zh, en, ja, ko]                       */
  /* ================================================================ */

  var PHRASE_CATEGORIES = [
    { id: 'greet', label: '問候' }, { id: 'travel', label: '旅遊' },
    { id: 'restaurant', label: '餐廳' }, { id: 'transport', label: '交通' },
    { id: 'shopping', label: '購物' }, { id: 'emergency', label: '緊急' }
  ];
  var PHRASE_ROWS = [
    ['greet', '你好', 'Hello', 'こんにちは', '안녕하세요'],
    ['greet', '早安', 'Good morning', 'おはようございます', '좋은 아침입니다'],
    ['greet', '晚安', 'Good night', 'おやすみなさい', '안녕히 주무세요'],
    ['greet', '謝謝', 'Thank you', 'ありがとうございます', '감사합니다'],
    ['greet', '不客氣', 'You are welcome', 'どういたしまして', '천만에요'],
    ['greet', '對不起', 'Sorry', 'ごめんなさい', '죄송합니다'],
    ['greet', '沒關係', 'It is okay', '大丈夫です', '괜찮아요'],
    ['greet', '再見', 'Goodbye', 'さようなら', '안녕히 가세요'],
    ['greet', '好久不見', 'Long time no see', 'お久しぶりです', '오랜만이에요'],
    ['greet', '你好嗎', 'How are you?', 'お元気ですか', '어떻게 지내세요'],
    ['greet', '我很好', 'I am fine', '元気です', '잘 지내요'],
    ['greet', '請問你的名字', 'What is your name?', 'お名前は何ですか', '이름이 뭐예요'],
    ['greet', '我叫小明', 'My name is Xiaoming', '私はシャオミンです', '제 이름은 샤오밍입니다'],
    ['greet', '很高興認識你', 'Nice to meet you', 'はじめまして', '만나서 반갑습니다'],
    ['greet', '請多多指教', 'Please take care of me', 'よろしくお願いします', '잘 부탁드립니다'],
    ['greet', '恭喜', 'Congratulations', 'おめでとうございます', '축하합니다'],
    ['greet', '生日快樂', 'Happy birthday', 'お誕生日おめでとう', '생일 축하합니다'],
    ['greet', '新年快樂', 'Happy new year', '明けましておめでとう', '새해 복 많이 받으세요'],
    ['greet', '祝你好運', 'Good luck', '頑張ってください', '행운을 빌어요'],
    ['greet', '辛苦了', 'Thank you for your hard work', 'お疲れ様でした', '수고하셨습니다'],
    ['greet', '歡迎光臨', 'Welcome', 'いらっしゃいませ', '어서 오세요'],
    ['greet', '請進', 'Please come in', 'どうぞお入りください', '들어오세요'],
    ['greet', '請坐', 'Please have a seat', 'どうぞお座りください', '앉으세요'],
    ['greet', '我愛你', 'I love you', '愛しています', '사랑해요'],
    ['greet', '保重', 'Take care', 'お大事に', '몸조심하세요'],
    ['travel', '我想去台北', 'I want to go to Taipei', '台北に行きたいです', '타이베이에 가고 싶어요'],
    ['travel', '這裡是哪裡', 'Where am I?', 'ここはどこですか', '여기가 어디예요'],
    ['travel', '廁所在哪裡', 'Where is the restroom?', 'トイレはどこですか', '화장실이 어디예요'],
    ['travel', '我想訂房', 'I would like to book a room', '部屋を予約したいです', '방을 예약하고 싶어요'],
    ['travel', '有空房嗎', 'Do you have a vacant room?', '空室はありますか', '빈 방이 있나요'],
    ['travel', '住兩晚', 'Two nights, please', '二泊お願いします', '2박 부탁합니다'],
    ['travel', '早餐幾點', 'What time is breakfast?', '朝食は何時ですか', '아침 식사는 몇 시예요'],
    ['travel', '可以寄放行李嗎', 'Can I leave my luggage?', '荷物を預けられますか', '짐을 맡길 수 있나요'],
    ['travel', '我想拍照', 'I want to take a photo', '写真を撮りたいです', '사진을 찍고 싶어요'],
    ['travel', '可以幫我拍照嗎', 'Could you take a photo for me?', '写真を撮ってもらえますか', '사진 좀 찍어 주세요'],
    ['travel', '這附近有景點嗎', 'Are there sights nearby?', '近くに観光地はありますか', '근처에 관광지가 있나요'],
    ['travel', '門票多少錢', 'How much is the ticket?', '入場料はいくらですか', '입장료가 얼마예요'],
    ['travel', '幾點開門', 'What time does it open?', '何時に開きますか', '몇 시에 열어요'],
    ['travel', '幾點關門', 'What time does it close?', '何時に閉まりますか', '몇 시에 닫아요'],
    ['travel', '我想買紀念品', 'I want to buy souvenirs', 'お土産を買いたいです', '기념품을 사고 싶어요'],
    ['travel', '有地圖嗎', 'Do you have a map?', '地図はありますか', '지도가 있나요'],
    ['travel', '有免費網路嗎', 'Is there free Wi-Fi?', '無料Wi-Fiはありますか', '무료 와이파이가 있나요'],
    ['travel', '密碼是多少', 'What is the password?', 'パスワードは何ですか', '비밀번호가 뭐예요'],
    ['travel', '我想換錢', 'I want to exchange money', '両替したいです', '환전하고 싶어요'],
    ['travel', '匯率是多少', 'What is the exchange rate?', 'レートはいくらですか', '환율이 얼마예요'],
    ['travel', '我的護照不見了', 'I lost my passport', 'パスポートをなくしました', '여권을 잃어버렸어요'],
    ['travel', '我迷路了', 'I am lost', '道に迷いました', '길을 잃었어요'],
    ['travel', '請說慢一點', 'Please speak slowly', 'ゆっくり話してください', '천천히 말해 주세요'],
    ['travel', '我聽不懂', 'I do not understand', 'わかりません', '이해가 안 돼요'],
    ['travel', '你會說中文嗎', 'Do you speak Chinese?', '中国語を話せますか', '중국어를 하실 수 있나요'],
    ['restaurant', '我想訂位', 'I would like a reservation', '予約したいです', '예약하고 싶어요'],
    ['restaurant', '兩位', 'Table for two', '二人です', '두 명입니다'],
    ['restaurant', '請給我菜單', 'Menu, please', 'メニューをください', '메뉴 주세요'],
    ['restaurant', '有什麼推薦', 'What do you recommend?', 'おすすめは何ですか', '추천 메뉴가 뭐예요'],
    ['restaurant', '我要這個', 'I will have this', 'これをください', '이걸로 주세요'],
    ['restaurant', '不要辣', 'Not spicy, please', '辛くしないでください', '맵지 않게 해 주세요'],
    ['restaurant', '少冰', 'Less ice, please', '氷少なめで', '얼음 적게 주세요'],
    ['restaurant', '去冰', 'No ice, please', '氷なしで', '얼음 빼 주세요'],
    ['restaurant', '半糖', 'Half sugar, please', '砂糖半分で', '당도 반으로 해 주세요'],
    ['restaurant', '我是素食者', 'I am a vegetarian', 'ベジタリアンです', '채식주의자입니다'],
    ['restaurant', '我不吃牛肉', 'I do not eat beef', '牛肉は食べられません', '소고기를 안 먹어요'],
    ['restaurant', '有花生嗎', 'Does it contain peanuts?', 'ピーナッツは入っていますか', '땅콩이 들어 있나요'],
    ['restaurant', '請給我水', 'Water, please', 'お水をください', '물 주세요'],
    ['restaurant', '再來一杯', 'One more cup, please', 'もう一杯ください', '한 잔 더 주세요'],
    ['restaurant', '很好吃', 'It is delicious', 'とても美味しいです', '정말 맛있어요'],
    ['restaurant', '吃飽了', 'I am full', 'お腹いっぱいです', '배불러요'],
    ['restaurant', '可以打包嗎', 'Can I take this to go?', '持ち帰りできますか', '포장할 수 있나요'],
    ['restaurant', '外帶', 'To go, please', '持ち帰りで', '포장해 주세요'],
    ['restaurant', '內用', 'For here, please', '店内で', '매장에서 먹을게요'],
    ['restaurant', '買單', 'Check, please', 'お会計お願いします', '계산해 주세요'],
    ['restaurant', '可以刷卡嗎', 'Can I pay by card?', 'カードは使えますか', '카드 결제 되나요'],
    ['restaurant', '有發票嗎', 'Can I have a receipt?', '領収書をください', '영수증 주세요'],
    ['restaurant', '等一下', 'One moment, please', '少々お待ちください', '잠시만요'],
    ['restaurant', '還沒好嗎', 'Is it ready yet?', 'まだですか', '아직 안 됐나요'],
    ['restaurant', '謝謝招待', 'Thank you for the meal', 'ごちそうさまでした', '잘 먹었습니다'],
    ['transport', '車站在哪裡', 'Where is the station?', '駅はどこですか', '역이 어디예요'],
    ['transport', '機場怎麼去', 'How do I get to the airport?', '空港へはどう行きますか', '공항에 어떻게 가요'],
    ['transport', '我要買票', 'I want to buy a ticket', '切符を買いたいです', '표를 사고 싶어요'],
    ['transport', '一張單程票', 'One one-way ticket', '片道一枚ください', '편도 한 장 주세요'],
    ['transport', '來回票', 'Round-trip ticket', '往復切符ください', '왕복표 주세요'],
    ['transport', '幾點出發', 'What time does it depart?', '何時に出発しますか', '몇 시에 출발해요'],
    ['transport', '幾點到達', 'What time does it arrive?', '何時に着きますか', '몇 시에 도착해요'],
    ['transport', '在哪個月台', 'Which platform?', '何番ホームですか', '몇 번 승강장이에요'],
    ['transport', '這班車去台北嗎', 'Does this train go to Taipei?', 'この電車は台北行きですか', '이 기차는 타이베이로 가나요'],
    ['transport', '下一站是哪裡', 'What is the next stop?', '次の駅はどこですか', '다음 역은 어디예요'],
    ['transport', '我要下車', 'I want to get off', '降ります', '내릴게요'],
    ['transport', '請在這裡停', 'Please stop here', 'ここで止めてください', '여기서 세워 주세요'],
    ['transport', '叫計程車', 'Please call a taxi', 'タクシーを呼んでください', '택시를 불러 주세요'],
    ['transport', '去這個地址', 'To this address, please', 'この住所までお願いします', '이 주소로 가 주세요'],
    ['transport', '多少錢', 'How much is it?', 'いくらですか', '얼마예요'],
    ['transport', '太貴了', 'That is too expensive', '高すぎます', '너무 비싸요'],
    ['transport', '可以便宜一點嗎', 'Can you make it cheaper?', 'もう少し安くできますか', '조금 깎아 주세요'],
    ['transport', '左轉', 'Turn left', '左に曲がってください', '왼쪽으로 도세요'],
    ['transport', '右轉', 'Turn right', '右に曲がってください', '오른쪽으로 도세요'],
    ['transport', '直走', 'Go straight', 'まっすぐ行ってください', '직진하세요'],
    ['transport', '在路口', 'At the intersection', '交差点で', '교차로에서요'],
    ['transport', '走路要多久', 'How long on foot?', '歩いてどのくらいですか', '걸어서 얼마나 걸려요'],
    ['transport', '遠嗎', 'Is it far?', '遠いですか', '먼가요'],
    ['transport', '我趕時間', 'I am in a hurry', '急いでいます', '급해요'],
    ['transport', '塞車了', 'There is a traffic jam', '渋滞しています', '차가 막혀요'],
    ['shopping', '這個多少錢', 'How much is this?', 'これはいくらですか', '이거 얼마예요'],
    ['shopping', '太貴了謝謝', 'Too expensive, thank you', '高すぎます、ありがとう', '너무 비싸요, 감사합니다'],
    ['shopping', '有便宜一點的嗎', 'Do you have a cheaper one?', 'もっと安いのはありますか', '더 싼 거 있나요'],
    ['shopping', '我想試穿', 'I want to try it on', '試着したいです', '입어 보고 싶어요'],
    ['shopping', '有大一點的嗎', 'Do you have a bigger size?', '大きいサイズはありますか', '더 큰 사이즈 있나요'],
    ['shopping', '有小一點的嗎', 'Do you have a smaller size?', '小さいサイズはありますか', '더 작은 사이즈 있나요'],
    ['shopping', '有其他顏色嗎', 'Do you have other colors?', '他の色はありますか', '다른 색상 있나요'],
    ['shopping', '我要買這個', 'I will buy this', 'これを買います', '이걸 살게요'],
    ['shopping', '可以退稅嗎', 'Can I get a tax refund?', '免税できますか', '면세가 되나요'],
    ['shopping', '有保固嗎', 'Does it have a warranty?', '保証はありますか', '보증이 있나요'],
    ['shopping', '可以退貨嗎', 'Can I return this?', '返品できますか', '반품할 수 있나요'],
    ['shopping', '只是看看', 'Just looking', '見ているだけです', '그냥 구경 중이에요'],
    ['shopping', '有特價嗎', 'Is it on sale?', 'セール中ですか', '세일 중인가요'],
    ['shopping', '買一送一', 'Buy one get one free', '一つ買うと一つ無料', '원플러스원'],
    ['shopping', '現金還是刷卡', 'Cash or card?', '現金ですかカードですか', '현금인가요 카드인가요'],
    ['shopping', '找我零錢', 'Please give me change', 'お釣りをください', '거스름돈 주세요'],
    ['shopping', '不用袋子', 'No bag, thanks', '袋は要りません', '봉투 필요 없어요'],
    ['shopping', '請包起來', 'Please wrap it', '包んでください', '포장해 주세요'],
    ['shopping', '這是禮物', 'This is a gift', 'プレゼントです', '선물이에요'],
    ['shopping', '營業到幾點', 'Until what time are you open?', '何時まで開いていますか', '몇 시까지 영업해요'],
    ['shopping', '有賣雨傘嗎', 'Do you sell umbrellas?', '傘は売っていますか', '우산을 파나요'],
    ['shopping', '在哪一層樓', 'Which floor is it on?', '何階ですか', '몇 층이에요'],
    ['shopping', '試衣間在哪裡', 'Where is the fitting room?', '試着室はどこですか', '탈의실이 어디예요'],
    ['shopping', '收銀台在哪裡', 'Where is the cashier?', 'レジはどこですか', '계산대가 어디예요'],
    ['shopping', '謝謝光臨', 'Thank you for coming', 'ご来店ありがとうございます', '방문해 주셔서 감사합니다'],
    ['emergency', '救命', 'Help!', '助けてください', '도와주세요'],
    ['emergency', '請叫救護車', 'Please call an ambulance', '救急車を呼んでください', '구급차를 불러 주세요'],
    ['emergency', '請叫警察', 'Please call the police', '警察を呼んでください', '경찰을 불러 주세요'],
    ['emergency', '我受傷了', 'I am injured', '怪我をしました', '다쳤어요'],
    ['emergency', '我不舒服', 'I feel sick', '気分が悪いです', '몸이 안 좋아요'],
    ['emergency', '我發燒了', 'I have a fever', '熱があります', '열이 나요'],
    ['emergency', '我頭痛', 'I have a headache', '頭が痛いです', '머리가 아파요'],
    ['emergency', '我肚子痛', 'I have a stomachache', 'お腹が痛いです', '배가 아파요'],
    ['emergency', '醫院在哪裡', 'Where is the hospital?', '病院はどこですか', '병원이 어디예요'],
    ['emergency', '藥局在哪裡', 'Where is the pharmacy?', '薬局はどこですか', '약국이 어디예요'],
    ['emergency', '我需要醫生', 'I need a doctor', '医者が必要です', '의사가 필요해요'],
    ['emergency', '我對花生過敏', 'I am allergic to peanuts', 'ピーナッツアレルギーです', '땅콩 알레르기가 있어요'],
    ['emergency', '我的錢包被偷了', 'My wallet was stolen', '財布を盗まれました', '지갑을 도둑맞았어요'],
    ['emergency', '我的手機不見了', 'I lost my phone', '携帯をなくしました', '휴대폰을 잃어버렸어요'],
    ['emergency', '發生車禍了', 'There was a car accident', '交通事故がありました', '교통사고가 났어요'],
    ['emergency', '失火了', 'There is a fire', '火事です', '불이 났어요'],
    ['emergency', '小心', 'Be careful', '気をつけてください', '조심하세요'],
    ['emergency', '不要碰我', 'Do not touch me', '触らないでください', '만지지 마세요'],
    ['emergency', '走開', 'Go away', 'あっちへ行ってください', '저리 가세요'],
    ['emergency', '這是緊急情況', 'This is an emergency', '緊急事態です', '긴급 상황입니다'],
    ['emergency', '請幫幫我', 'Please help me', '手伝ってください', '도와주세요'],
    ['emergency', '我的小孩不見了', 'My child is missing', '子供が行方不明です', '아이가 없어졌어요'],
    ['emergency', '我需要翻譯', 'I need an interpreter', '通訳が必要です', '통역이 필요해요'],
    ['emergency', '請聯絡大使館', 'Please contact the embassy', '大使館に連絡してください', '대사관에 연락해 주세요'],
    ['emergency', '我沒事', 'I am all right', '大丈夫です', '괜찮아요']
  ];
  var PHRASEBOOK = PHRASE_ROWS.map(function (r) {
    return { category: r[0], zh: r[1], en: r[2], ja: r[3], ko: r[4] };
  });
  var LANGS = [
    { id: 'zh', label: '中文', speech: 'zh-TW' },
    { id: 'en', label: 'English', speech: 'en-US' },
    { id: 'ja', label: '日本語', speech: 'ja-JP' },
    { id: 'ko', label: '한국어', speech: 'ko-KR' }
  ];
  function phrasesByCategory(catId) {
    return PHRASEBOOK.filter(function (p) { return !catId || p.category === catId; });
  }
  function phraseSearch(query) {
    var q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    return PHRASEBOOK.filter(function (p) {
      return p.zh.indexOf(q) >= 0 || p.en.toLowerCase().indexOf(q) >= 0 ||
        p.ja.indexOf(q) >= 0 || p.ko.indexOf(q) >= 0;
    });
  }
  function translatePhrase(text, from, to) {
    var q = trim(text);
    for (var i = 0; i < PHRASEBOOK.length; i++) {
      var p = PHRASEBOOK[i];
      if (p[from] === q || p[from].toLowerCase() === q.toLowerCase()) {
        return { text: p[to], matched: 'phrase', phrase: p };
      }
    }
    return null;
  }
  /* Word-by-word gloss. ZH→EN segments by longest known Chinese term
     (dictionary meanings + phrasebook words); EN→ZH tokenises words.
     Unknown pieces are marked [?piece] so the toy nature is explicit. */
  var ZH_GLOSS = null;
  function zhGlossIndex() {
    if (ZH_GLOSS) return ZH_GLOSS;
    var map = {};
    DICTIONARY.forEach(function (e) {
      e.meanings.forEach(function (m) {
        var clean = m.replace(/的$/, '');
        if (clean && !map[clean]) map[clean] = e.word;
        if (m && !map[m]) map[m] = e.word;
      });
    });
    var extra = { '我': 'I', '你': 'you', '他': 'he', '她': 'she', '我們': 'we',
      '想': 'want', '要': 'want', '去': 'go', '來': 'come', '是': 'is', '的': '',
      '了': '', '嗎': '?', '請': 'please', '謝謝': 'thank you', '好': 'good',
      '大': 'big', '小': 'small', '今天': 'today', '明天': 'tomorrow',
      '昨天': 'yesterday', '現在': 'now', '這裡': 'here', '那裡': 'there',
      '哪裡': 'where', '什麼': 'what', '為什麼': 'why', '怎麼': 'how',
      '多少': 'how much', '很': 'very', '不': 'not', '沒有': 'do not have',
      '有': 'have', '吃': 'eat', '喝': 'drink', '買': 'buy', '賣': 'sell',
      '看': 'look', '聽': 'listen', '說': 'speak', '愛': 'love', '喜歡': 'like',
      '台北': 'Taipei', '台灣': 'Taiwan', '高雄': 'Kaohsiung', '台南': 'Tainan',
      '台中': 'Taichung', '日本': 'Japan', '美國': 'America', '韓國': 'Korea',
      '珍珠奶茶': 'bubble tea', '夜市': 'night market', '捷運': 'MRT',
      '火車': 'train', '飛機': 'airplane', '公車': 'bus', '飯店': 'hotel',
      '餐廳': 'restaurant', '市場': 'market', '學校': 'school', '醫院': 'hospital' };
    for (var k in extra) map[k] = extra[k];
    ZH_GLOSS = map;
    return map;
  }
  function glossZhToEn(text) {
    var map = zhGlossIndex();
    var s = String(text || '');
    var out = [], unknown = [], i = 0;
    while (i < s.length) {
      var ch = s.charAt(i);
      if (/\s/.test(ch)) { i++; continue; }
      if ('，。！？、；：「」『』（）,.!?'.indexOf(ch) >= 0) {
        out.push(ch === '。' ? '.' : ch === '，' ? ',' : ch);
        i++; continue;
      }
      var matched = null;
      for (var len = Math.min(6, s.length - i); len >= 1; len--) {
        var piece = s.slice(i, i + len);
        if (piece in map) { matched = piece; break; }
      }
      if (matched) {
        if (map[matched]) out.push(map[matched]);
        i += matched.length;
      } else {
        unknown.push(ch);
        out.push('[?' + ch + ']');
        i++;
      }
    }
    return { text: out.join(' ').replace(/\s+([,.!?])/g, '$1'), unknown: unknown };
  }
  function glossEnToZh(text) {
    var tokens = String(text || '').match(/[A-Za-z']+|[^\sA-Za-z']/g) || [];
    var out = [], unknown = [];
    tokens.forEach(function (tok) {
      if (/^[A-Za-z']+$/.test(tok)) {
        var entry = dictLookup(tok.toLowerCase());
        if (entry) out.push(entry.meanings[0]);
        else { unknown.push(tok); out.push('[?' + tok + ']'); }
      } else if (tok !== ' ') {
        out.push(tok);
      }
    });
    return { text: out.join(' '), unknown: unknown };
  }
  var SENTENCE_PATTERNS = [
    { zh: '我想去{place}', en: 'I want to go to {place}',
      ja: '{place}に行きたいです', ko: '{place}에 가고 싶어요' },
    { zh: '{thing}在哪裡', en: 'Where is {thing}?',
      ja: '{thing}はどこですか', ko: '{thing}이 어디예요' },
    { zh: '我喜歡{thing}', en: 'I like {thing}',
      ja: '{thing}が好きです', ko: '{thing}을 좋아해요' },
    { zh: '我要{thing}', en: 'I want {thing}',
      ja: '{thing}をください', ko: '{thing} 주세요' },
    { zh: '{thing}多少錢', en: 'How much is {thing}?',
      ja: '{thing}はいくらですか', ko: '{thing} 얼마예요' },
    { zh: '我住在{place}', en: 'I live in {place}',
      ja: '{place}に住んでいます', ko: '{place}에 살아요' },
    { zh: '這是{thing}', en: 'This is {thing}',
      ja: 'これは{thing}です', ko: '이것은 {thing}입니다' },
    { zh: '我想要{thing}', en: 'I would like {thing}',
      ja: '{thing}が欲しいです', ko: '{thing}을 원해요' },
    { zh: '請給我{thing}', en: 'Please give me {thing}',
      ja: '{thing}をください', ko: '{thing} 주세요' },
    { zh: '我來自{place}', en: 'I come from {place}',
      ja: '{place}から来ました', ko: '{place}에서 왔어요' },
    { zh: '明天去{place}', en: 'I will go to {place} tomorrow',
      ja: '明日{place}に行きます', ko: '내일 {place}에 가요' },
    { zh: '我不喜歡{thing}', en: 'I do not like {thing}',
      ja: '{thing}は好きではありません', ko: '{thing}을 안 좋아해요' }
  ];
  function translateByPattern(text, to) {
    var s = trim(text);
    for (var i = 0; i < SENTENCE_PATTERNS.length; i++) {
      var pat = SENTENCE_PATTERNS[i];
      var parts = pat.zh.split(/\{(\w+)\}/);
      /* Build a regex from the zh template with one capture slot. */
      var slot = pat.zh.match(/\{(\w+)\}/);
      if (!slot) continue;
      var before = pat.zh.slice(0, slot.index);
      var after = pat.zh.slice(slot.index + slot[0].length);
      if (s.indexOf(before) === 0 && s.length > before.length + after.length &&
          (after === '' || s.slice(s.length - after.length) === after)) {
        var fill = s.slice(before.length, s.length - after.length);
        var glossed = glossZhToEn(fill);
        var fillText = (to === 'en' && !glossed.unknown.length) ? glossed.text : fill;
        return { text: pat[to].replace('{' + slot[1] + '}', fillText),
          matched: 'pattern', pattern: pat.zh, slotValue: fill };
      }
      void parts;
    }
    return null;
  }
  function translateToy(text, from, to) {
    /* Order: exact phrasebook -> sentence pattern (zh source) -> gloss. */
    var phrase = translatePhrase(text, from, to);
    if (phrase) return { text: phrase.text, matched: 'phrase', unknown: [] };
    if (from === 'zh' && to !== 'zh') {
      var pat = translateByPattern(text, to);
      if (pat) return { text: pat.text, matched: 'pattern', unknown: [] };
      if (to === 'en') {
        var g = glossZhToEn(text);
        return { text: g.text, matched: 'gloss', unknown: g.unknown };
      }
      return { text: '[玩具示意：無此句型] ' + text, matched: 'none', unknown: [text] };
    }
    if (from === 'en' && to === 'zh') {
      var g2 = glossEnToZh(text);
      return { text: g2.text, matched: 'gloss', unknown: g2.unknown };
    }
    if (from === to) return { text: text, matched: 'same', unknown: [] };
    return { text: '[玩具示意：僅支援片語庫] ' + text, matched: 'none', unknown: [text] };
  }
  function speakText(text, langId) {
    try {
      if (typeof speechSynthesis === 'undefined' ||
          typeof SpeechSynthesisUtterance === 'undefined') return false;
      var lang = LANGS.filter(function (l) { return l.id === langId; })[0];
      var utter = new SpeechSynthesisUtterance(String(text));
      utter.lang = lang ? lang.speech : 'zh-TW';
      speechSynthesis.cancel();
      speechSynthesis.speak(utter);
      return true;
    } catch (e) { return false; }
  }
  var translator = {
    phrasebook: PHRASEBOOK,
    categories: PHRASE_CATEGORIES,
    langs: LANGS,
    patterns: SENTENCE_PATTERNS,
    byCategory: phrasesByCategory,
    search: phraseSearch,
    translate: translateToy,
    translatePhrase: translatePhrase,
    glossZhToEn: glossZhToEn,
    glossEnToZh: glossEnToZh,
    speak: speakText,
    disclaimer: '翻譯玩具示意，逐字對譯僅供娛樂學習，非專業翻譯。'
  };

  /* ================================================================ */
  /* 5. Regex 測試器 (os2-regex)                                       */
  /* ================================================================ */

  var REGEX_LIBRARY = [
    { name: 'Email', pattern: '^[\\w.+-]+@[\\w-]+(\\.[\\w-]+)+$', flags: 'i',
      desc: '電子郵件基本格式', sample: 'user.name+tag@example.com.tw' },
    { name: '台灣手機', pattern: '^09\\d{2}-?\\d{3}-?\\d{3}$', flags: '',
      desc: '09 開頭 10 碼，可含連字號', sample: '0912-345-678' },
    { name: '身分證格式', pattern: '^[A-Z][12]\\d{8}$', flags: '',
      desc: '一英文字母＋1/2＋8 數字（僅格式，未驗檢查碼）', sample: 'A123456789' },
    { name: 'URL', pattern: '^https?://[^\\s/$.?#].[^\\s]*$', flags: 'i',
      desc: 'http/https 網址', sample: 'https://example.com/path?q=1' },
    { name: 'IPv4', pattern: '^(\\d{1,3}\\.){3}\\d{1,3}$', flags: '',
      desc: 'IPv4 位址（未驗 0-255 範圍）', sample: '192.168.1.1' },
    { name: '日期 YYYY-MM-DD', pattern: '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$', flags: '',
      desc: 'ISO 日期格式', sample: '2026-12-15' },
    { name: '時間 HH:MM', pattern: '^([01]\\d|2[0-3]):[0-5]\\d(:[0-5]\\d)?$', flags: '',
      desc: '24 小時制時間', sample: '23:59:58' },
    { name: '統一編號格式', pattern: '^\\d{8}$', flags: '',
      desc: '8 碼數字（僅格式）', sample: '12345678' },
    { name: '車牌（新式）', pattern: '^[A-Z]{3}-\\d{4}$', flags: '',
      desc: '三字母-四數字', sample: 'ABC-1234' },
    { name: '郵遞區號 3+2', pattern: '^\\d{3}(\\d{2})?$', flags: '',
      desc: '台灣 3 碼或 3+2 碼', sample: '10048' },
    { name: '整數', pattern: '^-?\\d+$', flags: '', desc: '可帶負號的整數', sample: '-42' },
    { name: '小數', pattern: '^-?\\d+(\\.\\d+)?$', flags: '', desc: '整數或小數', sample: '3.14159' },
    { name: '千分位數字', pattern: '^-?\\d{1,3}(,\\d{3})+(\\.\\d+)?$', flags: '',
      desc: '含千分位逗號', sample: '1,234,567.89' },
    { name: '十六進位色碼', pattern: '^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$', flags: '',
      desc: '#RGB 或 #RRGGBB', sample: '#2f6fed' },
    { name: '中文', pattern: '^[\\u4e00-\\u9fff]+$', flags: '', desc: '純中文字', sample: '繁體中文' },
    { name: '英文字母', pattern: '^[A-Za-z]+$', flags: '', desc: '純英文字母', sample: 'WhiskyBoss' },
    { name: '帳號（英數底線）', pattern: '^[A-Za-z][A-Za-z0-9_]{3,15}$', flags: '',
      desc: '字母開頭，4-16 字元', sample: 'user_2026' },
    { name: '強密碼', pattern: '^(?=.*[a-z])(?=.*[A-Z])(?=.*\\d).{8,}$', flags: '',
      desc: '至少 8 碼含大小寫與數字', sample: 'Passw0rd' },
    { name: 'HTML 標籤', pattern: '<([a-zA-Z][^\\s>]*)[^>]*>', flags: 'g',
      desc: '擷取標籤名稱', sample: '<div class="x">hi</div>' },
    { name: 'Hashtag', pattern: '#[\\w\\u4e00-\\u9fff]+', flags: 'g',
      desc: '井字標籤', sample: '喜歡 #台灣 #美食' },
    { name: '金額 NT$', pattern: 'NT\\$\\s?[\\d,]+', flags: 'g',
      desc: '新台幣金額', sample: '總計 NT$ 1,200 元' },
    { name: '重複字', pattern: '(.)\\1+', flags: 'g', desc: '連續重複字元', sample: '好好好好玩' },
    { name: '空白行', pattern: '^\\s*$', flags: 'm', desc: '空白或僅空白的行', sample: 'a\n\nb' },
    { name: '檔名副檔名', pattern: '\\.([A-Za-z0-9]+)$', flags: '',
      desc: '擷取副檔名', sample: 'photo.final.PNG' },
    { name: '經緯度', pattern: '^-?\\d{1,3}\\.\\d+,\\s*-?\\d{1,3}\\.\\d+$', flags: '',
      desc: '緯度,經度', sample: '25.0330, 121.5654' },
    { name: '版本號 semver', pattern: '^\\d+\\.\\d+\\.\\d+(-[0-9A-Za-z.-]+)?$', flags: '',
      desc: '語意化版本', sample: '1.2.3-beta.1' },
    { name: 'UUID', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
      flags: '', desc: 'UUID 格式', sample: '550e8400-e29b-41d4-a716-446655440000' }
  ];
  var REGEX_CHEATSHEET = [
    ['.', '任意字元（不含換行）'], ['\\d / \\D', '數字 / 非數字'],
    ['\\w / \\W', '英數底線 / 非英數底線'], ['\\s / \\S', '空白 / 非空白'],
    ['^ / $', '行首 / 行尾'], ['\\b / \\B', '字邊界 / 非字邊界'],
    ['* / + / ?', '0 次以上 / 1 次以上 / 0 或 1 次'],
    ['{n} {n,} {n,m}', '恰好 n 次 / 至少 n / n 到 m 次'],
    ['*? +? ??', '非貪婪（盡量少）'], ['[abc] [^abc]', '字元集 / 否定字元集'],
    ['[a-z]', '範圍'], ['(abc)', '擷取群組'], ['(?:abc)', '非擷取群組'],
    ['(?<name>abc)', '具名群組'], ['a|b', '擇一'], ['(?=x) (?!x)', '正/負向前瞻'],
    ['(?<=x) (?<!x)', '正/負向後顧'], ['\\1', '反向參照第一群組'],
    ['g i m s u y', '全域/不分大小寫/多行/dotAll/Unicode/黏著']
  ];
  function regexGuard(pattern, text) {
    /* Heuristic catastrophic-backtracking + size guard. */
    var warnings = [];
    var p = String(pattern || ''), t = String(text || '');
    if (p.length > 500) warnings.push('Pattern 過長（>500 字元），已拒絕執行。');
    if (t.length > 20000) warnings.push('測試文字過長（>20000 字元），將截斷。');
    if (/(\([^)]*[+*][^)]*\))[+*]/.test(p)) {
      warnings.push('偵測到巢狀量詞（如 (a+)+），可能造成災難性回溯。');
    }
    if (/(\.\*){2,}/.test(p) || /(\.\+){2,}/.test(p)) {
      warnings.push('多個 .* / .+ 連續出現，可能造成效能問題。');
    }
    if (/\\[1-9]/.test(p) && /[+*]/.test(p)) {
      warnings.push('反向參照搭配量詞，複雜度較高，請謹慎。');
    }
    return { ok: p.length <= 500, warnings: warnings,
      text: t.slice(0, 20000), truncated: t.length > 20000 };
  }
  function regexCompile(pattern, flags) {
    var cleanFlags = '';
    String(flags || '').split('').forEach(function (f) {
      if ('gimsuyd'.indexOf(f) >= 0 && cleanFlags.indexOf(f) < 0) cleanFlags += f;
    });
    return new RegExp(pattern, cleanFlags);
  }
  function regexMatches(pattern, flags, text, limit) {
    var guard = regexGuard(pattern, text);
    if (!guard.ok) return { error: guard.warnings.join(' '), matches: [], warnings: guard.warnings };
    var re;
    try {
      var f = String(flags || '');
      if (f.indexOf('g') < 0) f += 'g';
      re = regexCompile(pattern, f);
    } catch (e) {
      return { error: 'Pattern 錯誤：' + e.message, matches: [], warnings: guard.warnings };
    }
    var src = guard.text;
    var out = [], m, max = limit == null ? 500 : limit, guardCount = 0;
    while ((m = re.exec(src)) !== null && out.length < max && guardCount++ < 10000) {
      var groups = [];
      for (var i = 1; i < m.length; i++) groups.push(m[i] === undefined ? null : m[i]);
      var named = {};
      if (m.groups) {
        for (var k in m.groups) named[k] = m.groups[k] === undefined ? null : m.groups[k];
      }
      out.push({ match: m[0], index: m.index, end: m.index + m[0].length,
        groups: groups, named: named });
      if (m[0].length === 0) re.lastIndex++;
    }
    return { matches: out, warnings: guard.warnings, truncated: guard.truncated,
      count: out.length };
  }
  function regexHighlight(pattern, flags, text) {
    /* Returns HTML with <mark> around matches; all text escaped first
       by construction (segments escaped individually). */
    var result = regexMatches(pattern, flags, text);
    if (result.error) return { html: esc(text), error: result.error, count: 0 };
    var src = String(text || '').slice(0, 20000);
    var html = '', pos = 0;
    result.matches.forEach(function (m) {
      if (m.index < pos) return;
      html += esc(src.slice(pos, m.index));
      html += '<mark style="background:#ffe066;color:#111;border-radius:2px;padding:0 1px;">' +
        esc(m.match || '∅') + '</mark>';
      pos = m.end;
    });
    html += esc(src.slice(pos));
    return { html: html, count: result.count, matches: result.matches,
      warnings: result.warnings };
  }
  function regexReplace(pattern, flags, text, replacement) {
    var guard = regexGuard(pattern, text);
    if (!guard.ok) return { error: guard.warnings.join(' ') };
    try {
      var re = regexCompile(pattern, flags);
      return { text: guard.text.replace(re, String(replacement == null ? '' : replacement)),
        warnings: guard.warnings };
    } catch (e) {
      return { error: 'Pattern 錯誤：' + e.message };
    }
  }
  function regexTest(pattern, flags, text) {
    var guard = regexGuard(pattern, text);
    if (!guard.ok) return { error: guard.warnings.join(' '), ok: false };
    try {
      return { ok: regexCompile(pattern, flags).test(guard.text), warnings: guard.warnings };
    } catch (e) {
      return { error: 'Pattern 錯誤：' + e.message, ok: false };
    }
  }
  var ESCAPE_EXPLAIN = {
    d: '數字 [0-9]', D: '非數字', w: '英數字與底線 [A-Za-z0-9_]', W: '非英數字底線',
    s: '空白字元', S: '非空白字元', b: '字邊界', B: '非字邊界',
    n: '換行', r: '歸位', t: '定位字元 (tab)', f: '換頁', v: '垂直定位',
    '0': 'NUL 字元'
  };
  function explainRegex(pattern) {
    /* Basic token-by-token explainer: classes, quantifiers, groups,
       anchors, alternation, escapes, literals. */
    var p = String(pattern || '');
    var tokens = [];
    var i = 0;
    function push(type, text, desc) { tokens.push({ type: type, text: text, desc: desc }); }
    while (i < p.length) {
      var ch = p.charAt(i);
      if (ch === '\\') {
        var next = p.charAt(i + 1);
        if (!next) { push('錯誤', '\\', '結尾的反斜線不完整'); i++; continue; }
        if (next === 'u' && p.charAt(i + 2) === '{') {
          var closeB = p.indexOf('}', i + 2);
          if (closeB > 0) {
            push('字元', p.slice(i, closeB + 1), 'Unicode 碼點 U+' + p.slice(i + 3, closeB));
            i = closeB + 1; continue;
          }
        }
        if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(p.slice(i + 2, i + 6))) {
          push('字元', p.slice(i, i + 6), 'Unicode 字元 U+' + p.slice(i + 2, i + 6));
          i += 6; continue;
        }
        if (next === 'x' && /^[0-9a-fA-F]{2}$/.test(p.slice(i + 2, i + 4))) {
          push('字元', p.slice(i, i + 4), '十六進位字元');
          i += 4; continue;
        }
        if (/[1-9]/.test(next)) {
          push('反向參照', '\\' + next, '參照第 ' + next + ' 個擷取群組的內容');
          i += 2; continue;
        }
        if (next === 'k' && p.charAt(i + 2) === '<') {
          var closeK = p.indexOf('>', i + 2);
          if (closeK > 0) {
            push('反向參照', p.slice(i, closeK + 1),
              '參照具名群組「' + p.slice(i + 3, closeK) + '」');
            i = closeK + 1; continue;
          }
        }
        if (ESCAPE_EXPLAIN[next]) {
          push(next === 'b' || next === 'B' ? '錨點' : '字元類', '\\' + next,
            ESCAPE_EXPLAIN[next]);
        } else {
          push('字面字元', '\\' + next, '字面字元「' + next + '」（已跳脫）');
        }
        i += 2; continue;
      }
      if (ch === '[') {
        var j = i + 1;
        if (p.charAt(j) === '^') j++;
        if (p.charAt(j) === ']') j++;
        while (j < p.length && p.charAt(j) !== ']') {
          if (p.charAt(j) === '\\') j++;
          j++;
        }
        var cls = p.slice(i, Math.min(j + 1, p.length));
        var negated = cls.charAt(1) === '^';
        push('字元類', cls, (negated ? '不屬於' : '屬於') + '集合 ' + cls + ' 的任一字元');
        i = j + 1; continue;
      }
      if (ch === '(') {
        if (p.slice(i, i + 3) === '(?:') { push('群組', '(?:', '非擷取群組開始'); i += 3; continue; }
        if (p.slice(i, i + 3) === '(?=') { push('斷言', '(?=', '正向前瞻：後面必須符合'); i += 3; continue; }
        if (p.slice(i, i + 3) === '(?!') { push('斷言', '(?!', '負向前瞻：後面不可符合'); i += 3; continue; }
        if (p.slice(i, i + 4) === '(?<=') { push('斷言', '(?<=', '正向後顧：前面必須符合'); i += 4; continue; }
        if (p.slice(i, i + 4) === '(?<!') { push('斷言', '(?<!', '負向後顧：前面不可符合'); i += 4; continue; }
        if (p.slice(i, i + 3) === '(?<') {
          var closeG = p.indexOf('>', i + 3);
          if (closeG > 0) {
            push('群組', p.slice(i, closeG + 1),
              '具名擷取群組「' + p.slice(i + 3, closeG) + '」開始');
            i = closeG + 1; continue;
          }
        }
        push('群組', '(', '擷取群組開始');
        i++; continue;
      }
      if (ch === ')') { push('群組', ')', '群組結束'); i++; continue; }
      if (ch === '^') { push('錨點', '^', '行首（m 旗標下為每行開頭）'); i++; continue; }
      if (ch === '$') { push('錨點', '$', '行尾（m 旗標下為每行結尾）'); i++; continue; }
      if (ch === '.') { push('字元類', '.', '任意字元（s 旗標下含換行）'); i++; continue; }
      if (ch === '|') { push('擇一', '|', '或：左右任一符合'); i++; continue; }
      if (ch === '*' || ch === '+' || ch === '?') {
        var lazy = p.charAt(i + 1) === '?';
        var desc = ch === '*' ? '前一元素出現 0 次以上'
          : ch === '+' ? '前一元素出現 1 次以上' : '前一元素出現 0 或 1 次';
        push('量詞', ch + (lazy ? '?' : ''), desc + (lazy ? '（非貪婪）' : '（貪婪）'));
        i += lazy ? 2 : 1; continue;
      }
      if (ch === '{') {
        var m = p.slice(i).match(/^\{(\d+)(,(\d*))?\}(\?)?/);
        if (m) {
          var qDesc;
          if (m[2] === undefined) qDesc = '前一元素恰好出現 ' + m[1] + ' 次';
          else if (m[3] === '') qDesc = '前一元素至少出現 ' + m[1] + ' 次';
          else qDesc = '前一元素出現 ' + m[1] + ' 到 ' + m[3] + ' 次';
          push('量詞', m[0], qDesc + (m[4] ? '（非貪婪）' : ''));
          i += m[0].length; continue;
        }
        push('字面字元', '{', '字面字元「{」');
        i++; continue;
      }
      push('字面字元', ch, '字面字元「' + ch + '」');
      i++;
    }
    return tokens;
  }
  var regexTool = {
    library: REGEX_LIBRARY,
    cheatsheet: REGEX_CHEATSHEET,
    guard: regexGuard,
    compile: regexCompile,
    matches: regexMatches,
    highlight: regexHighlight,
    replace: regexReplace,
    test: regexTest,
    explain: explainRegex
  };

  /* ================================================================ */
  /* 6. QR 產生器 (os2-qr) — real QR encoder                          */
  /* Byte mode, versions 1-10, EC levels L/M/Q/H, Reed-Solomon over  */
  /* GF(256) with primitive polynomial 0x11D, mask evaluation with    */
  /* the four penalty rules. Structure follows ISO/IEC 18004.         */
  /* ================================================================ */

  var QR_EC_LEVELS = ['L', 'M', 'Q', 'H'];
  var QR_EC_FORMAT_BITS = { L: 1, M: 0, Q: 3, H: 2 };
  /* Indexed [level L,M,Q,H][version 0..10]; version 0 unused. */
  var QR_ECC_PER_BLOCK = [
    [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18],
    [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26],
    [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24],
    [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28]
  ];
  var QR_NUM_BLOCKS = [
    [-1, 1, 1, 1, 1, 1, 2, 2, 2, 4, 4],
    [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5],
    [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8],
    [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8]
  ];
  var QR_ALIGNMENT_POSITIONS = [
    [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
    [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]
  ];
  var QR_MIN_VERSION = 1, QR_MAX_VERSION = 10;

  /* --- GF(256) arithmetic --- */
  var GF_EXP = new Array(512), GF_LOG = new Array(256);
  (function initGf() {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11D;
    }
    for (var j = 255; j < 512; j++) GF_EXP[j] = GF_EXP[j - 255];
  })();
  function gfMul(x, y) {
    if (x === 0 || y === 0) return 0;
    return GF_EXP[GF_LOG[x] + GF_LOG[y]];
  }
  function gfDiv(x, y) {
    if (y === 0) throw new Error('GF division by zero');
    if (x === 0) return 0;
    return GF_EXP[GF_LOG[x] - GF_LOG[y] + 255];
  }
  function gfPow(x, power) {
    if (x === 0) return 0;
    return GF_EXP[(GF_LOG[x] * power) % 255];
  }
  function rsDivisor(degree) {
    var result = [];
    var i, j;
    for (i = 0; i < degree - 1; i++) result.push(0);
    result.push(1);
    var root = 1;
    for (i = 0; i < degree; i++) {
      for (j = 0; j < result.length; j++) {
        result[j] = gfMul(result[j], root);
        if (j + 1 < result.length) result[j] ^= result[j + 1];
      }
      root = gfMul(root, 0x02);
    }
    return result;
  }
  function rsRemainder(data, divisor) {
    var result = divisor.map(function () { return 0; });
    data.forEach(function (b) {
      var factor = b ^ result.shift();
      result.push(0);
      divisor.forEach(function (coef, i) {
        result[i] ^= gfMul(coef, factor);
      });
    });
    return result;
  }
  function rsSyndromes(codewords, eccLen) {
    /* Evaluate the codeword polynomial at alpha^0..alpha^(eccLen-1);
       a valid block yields all zeros. */
    var out = [];
    for (var i = 0; i < eccLen; i++) {
      var point = GF_EXP[i];
      var acc = 0;
      codewords.forEach(function (c) {
        acc = gfMul(acc, point) ^ c;
      });
      out.push(acc);
    }
    return out;
  }

  /* --- Capacity --- */
  function qrNumRawDataModules(version) {
    var result = (16 * version + 128) * version + 64;
    if (version >= 2) {
      var numAlign = Math.floor(version / 7) + 2;
      result -= (25 * numAlign - 10) * numAlign - 55;
      if (version >= 7) result -= 36;
    }
    return result;
  }
  function qrLevelIndex(ecLevel) {
    var idx = QR_EC_LEVELS.indexOf(String(ecLevel || 'M').toUpperCase());
    return idx < 0 ? 1 : idx;
  }
  function qrNumDataCodewords(version, ecLevel) {
    var li = qrLevelIndex(ecLevel);
    return Math.floor(qrNumRawDataModules(version) / 8) -
      QR_ECC_PER_BLOCK[li][version] * QR_NUM_BLOCKS[li][version];
  }
  function qrLengthBits(version) {
    return version <= 9 ? 8 : 16;
  }
  function qrByteCapacity(version, ecLevel) {
    var bits = qrNumDataCodewords(version, ecLevel) * 8;
    return Math.floor((bits - 4 - qrLengthBits(version)) / 8);
  }
  function utf8Bytes(str) {
    var bytes = [];
    var s = String(str == null ? '' : str);
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      if (code < 0x80) {
        bytes.push(code);
      } else if (code < 0x800) {
        bytes.push(0xC0 | (code >> 6), 0x80 | (code & 0x3F));
      } else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < s.length) {
        var low = s.charCodeAt(++i);
        var cp = 0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00);
        bytes.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3F),
          0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F));
      } else {
        bytes.push(0xE0 | (code >> 12), 0x80 | ((code >> 6) & 0x3F),
          0x80 | (code & 0x3F));
      }
    }
    return bytes;
  }
  function qrChooseVersion(byteLen, ecLevel, minVersion) {
    for (var v = Math.max(QR_MIN_VERSION, minVersion || 1); v <= QR_MAX_VERSION; v++) {
      if (byteLen <= qrByteCapacity(v, ecLevel)) return v;
    }
    return -1;
  }

  /* --- Data codewords + block interleaving --- */
  function qrDataCodewords(bytes, version, ecLevel) {
    var capacityBits = qrNumDataCodewords(version, ecLevel) * 8;
    var bits = [];
    function pushBits(val, len) {
      for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    }
    pushBits(0x4, 4); /* byte mode indicator 0100 */
    pushBits(bytes.length, qrLengthBits(version));
    bytes.forEach(function (b) { pushBits(b, 8); });
    var terminator = Math.min(4, capacityBits - bits.length);
    pushBits(0, terminator);
    while (bits.length % 8 !== 0) bits.push(0);
    var padBytes = [0xEC, 0x11], padIdx = 0;
    while (bits.length < capacityBits) {
      pushBits(padBytes[padIdx % 2], 8);
      padIdx++;
    }
    var codewords = [];
    for (var i = 0; i < bits.length; i += 8) {
      var byte = 0;
      for (var j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
      codewords.push(byte);
    }
    return codewords;
  }
  function qrInterleave(dataCodewords, version, ecLevel) {
    var li = qrLevelIndex(ecLevel);
    var numBlocks = QR_NUM_BLOCKS[li][version];
    var eccPerBlock = QR_ECC_PER_BLOCK[li][version];
    var rawCodewords = Math.floor(qrNumRawDataModules(version) / 8);
    var numShortBlocks = numBlocks - rawCodewords % numBlocks;
    var shortBlockLen = Math.floor(rawCodewords / numBlocks);
    var divisor = rsDivisor(eccPerBlock);
    var blocks = [], k = 0, i, j;
    for (i = 0; i < numBlocks; i++) {
      var datLen = shortBlockLen - eccPerBlock + (i >= numShortBlocks ? 1 : 0);
      var dat = dataCodewords.slice(k, k + datLen);
      k += datLen;
      var ecc = rsRemainder(dat, divisor);
      var block = dat.slice();
      if (i < numShortBlocks) block.push(-1); /* placeholder, skipped below */
      blocks.push({ data: dat, ecc: ecc, full: block.concat(ecc) });
    }
    var result = [];
    var maxLen = blocks[0].full.length;
    blocks.forEach(function (b) { maxLen = Math.max(maxLen, b.full.length); });
    for (i = 0; i < maxLen; i++) {
      for (j = 0; j < blocks.length; j++) {
        if (i !== shortBlockLen - eccPerBlock || j >= numShortBlocks) {
          if (i < blocks[j].full.length) result.push(blocks[j].full[i]);
        }
      }
    }
    return { blocks: blocks, interleaved: result, eccPerBlock: eccPerBlock,
      numBlocks: numBlocks };
  }

  /* --- Matrix construction --- */
  function qrGetBit(x, i) { return ((x >>> i) & 1) !== 0; }
  function qrFormatBitsValue(ecLevel, mask) {
    var data = (QR_EC_FORMAT_BITS[ecLevel] << 3) | mask;
    var rem = data;
    for (var i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    return ((data << 10) | rem) ^ 0x5412;
  }
  function qrVersionBitsValue(version) {
    var rem = version;
    for (var i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
    return (version << 12) | rem;
  }
  function qrBuildBase(version, ecLevel) {
    var size = version * 4 + 17;
    var modules = [], isFunction = [], y, x;
    for (y = 0; y < size; y++) {
      modules.push(new Array(size).fill(false));
      isFunction.push(new Array(size).fill(false));
    }
    function setFunction(px, py, dark) {
      if (px >= 0 && px < size && py >= 0 && py < size) {
        modules[py][px] = !!dark;
        isFunction[py][px] = true;
      }
    }
    /* Timing patterns */
    for (var i = 0; i < size; i++) {
      setFunction(6, i, i % 2 === 0);
      setFunction(i, 6, i % 2 === 0);
    }
    /* Finder patterns with separators */
    function finder(cx, cy) {
      for (var dy = -4; dy <= 4; dy++) {
        for (var dx = -4; dx <= 4; dx++) {
          var dist = Math.max(Math.abs(dx), Math.abs(dy));
          setFunction(cx + dx, cy + dy, dist !== 2 && dist !== 4);
        }
      }
    }
    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
    /* Alignment patterns */
    var align = QR_ALIGNMENT_POSITIONS[version];
    align.forEach(function (ay, ai) {
      align.forEach(function (ax, aj) {
        var corner = (ai === 0 && aj === 0) ||
          (ai === 0 && aj === align.length - 1) ||
          (ai === align.length - 1 && aj === 0);
        if (corner) return;
        for (var dy = -2; dy <= 2; dy++) {
          for (var dx = -2; dx <= 2; dx++) {
            var dist = Math.max(Math.abs(dx), Math.abs(dy));
            setFunction(ax + dx, ay + dy, dist !== 1);
          }
        }
      });
    });
    function drawFormat(mask) {
      var bits = qrFormatBitsValue(ecLevel, mask);
      var i2;
      for (i2 = 0; i2 <= 5; i2++) setFunction(8, i2, qrGetBit(bits, i2));
      setFunction(8, 7, qrGetBit(bits, 6));
      setFunction(8, 8, qrGetBit(bits, 7));
      setFunction(7, 8, qrGetBit(bits, 8));
      for (i2 = 9; i2 < 15; i2++) setFunction(14 - i2, 8, qrGetBit(bits, i2));
      for (i2 = 0; i2 < 8; i2++) setFunction(size - 1 - i2, 8, qrGetBit(bits, i2));
      for (i2 = 8; i2 < 15; i2++) setFunction(8, size - 15 + i2, qrGetBit(bits, i2));
      setFunction(8, size - 8, true); /* dark module */
    }
    function drawVersion() {
      if (version < 7) return;
      var bits = qrVersionBitsValue(version);
      for (var i2 = 0; i2 < 18; i2++) {
        var dark = qrGetBit(bits, i2);
        setFunction(size - 11 + i2 % 3, Math.floor(i2 / 3), dark);
        setFunction(Math.floor(i2 / 3), size - 11 + i2 % 3, dark);
      }
    }
    drawFormat(0); /* reserve format modules; real mask drawn later */
    drawVersion();
    return { size: size, modules: modules, isFunction: isFunction,
      setFunction: setFunction, drawFormat: drawFormat };
  }
  function qrPlaceData(base, interleaved) {
    var size = base.size;
    var totalBits = interleaved.length * 8;
    var i = 0;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (var j = 0; j < 2; j++) {
          var x = right - j;
          var upward = ((right + 1) & 2) === 0;
          var y = upward ? size - 1 - vert : vert;
          if (!base.isFunction[y][x]) {
            var bit = false;
            if (i < totalBits) {
              bit = qrGetBit(interleaved[Math.floor(i / 8)], 7 - (i % 8));
            }
            base.modules[y][x] = bit;
            i++;
          }
        }
      }
    }
    return i;
  }
  function qrMaskCondition(mask, x, y) {
    switch (mask) {
      case 0: return (x + y) % 2 === 0;
      case 1: return y % 2 === 0;
      case 2: return x % 3 === 0;
      case 3: return (x + y) % 3 === 0;
      case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
      case 5: return (x * y) % 2 + (x * y) % 3 === 0;
      case 6: return ((x * y) % 2 + (x * y) % 3) % 2 === 0;
      case 7: return ((x + y) % 2 + (x * y) % 3) % 2 === 0;
      default: throw new Error('mask out of range');
    }
  }
  function qrApplyMask(base, mask) {
    for (var y = 0; y < base.size; y++) {
      for (var x = 0; x < base.size; x++) {
        if (!base.isFunction[y][x] && qrMaskCondition(mask, x, y)) {
          base.modules[y][x] = !base.modules[y][x];
        }
      }
    }
  }
  function qrPenalty(modules) {
    var size = modules.length;
    var score = 0, x, y, i;
    /* Rule 1: runs of >=5 same-colour modules in rows/columns. */
    function runPenalty(line) {
      var s = 0, runColor = line[0], runLen = 1;
      for (var k = 1; k <= line.length; k++) {
        if (k < line.length && line[k] === runColor) { runLen++; }
        else {
          if (runLen >= 5) s += 3 + (runLen - 5);
          if (k < line.length) { runColor = line[k]; runLen = 1; }
        }
      }
      return s;
    }
    for (y = 0; y < size; y++) score += runPenalty(modules[y]);
    for (x = 0; x < size; x++) {
      var col = [];
      for (y = 0; y < size; y++) col.push(modules[y][x]);
      score += runPenalty(col);
    }
    /* Rule 2: 2x2 blocks of the same colour. */
    for (y = 0; y < size - 1; y++) {
      for (x = 0; x < size - 1; x++) {
        var c = modules[y][x];
        if (c === modules[y][x + 1] && c === modules[y + 1][x] &&
            c === modules[y + 1][x + 1]) score += 3;
      }
    }
    /* Rule 3: finder-like pattern with four-module light surround. */
    var patA = [true, false, true, true, true, false, true,
      false, false, false, false];
    var patB = [false, false, false, false, true, false, true,
      true, true, false, true];
    function patternPenalty(line) {
      var s = 0;
      for (var k = 0; k + 11 <= line.length; k++) {
        var matchA = true, matchB = true;
        for (var t = 0; t < 11; t++) {
          if (line[k + t] !== patA[t]) matchA = false;
          if (line[k + t] !== patB[t]) matchB = false;
        }
        if (matchA || matchB) s += 40;
      }
      return s;
    }
    for (y = 0; y < size; y++) score += patternPenalty(modules[y]);
    for (x = 0; x < size; x++) {
      var col2 = [];
      for (i = 0; i < size; i++) col2.push(modules[i][x]);
      score += patternPenalty(col2);
    }
    /* Rule 4: deviation of dark-module proportion from 50%. */
    var dark = 0;
    modules.forEach(function (rowArr) {
      rowArr.forEach(function (cell) { if (cell) dark++; });
    });
    var total = size * size;
    var k2 = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
    score += Math.max(0, k2) * 10;
    return score;
  }
  function qrEncode(text, opts) {
    opts = opts || {};
    var ecLevel = QR_EC_LEVELS[qrLevelIndex(opts.ecLevel || 'M')];
    var bytes = utf8Bytes(text);
    var version = opts.version
      ? Math.floor(clamp(opts.version, QR_MIN_VERSION, QR_MAX_VERSION))
      : qrChooseVersion(bytes.length, ecLevel, opts.minVersion);
    if (version < 0 || bytes.length > qrByteCapacity(version, ecLevel)) {
      return { error: '內容過長：版本 10-' + ecLevel + ' 最多 ' +
        qrByteCapacity(QR_MAX_VERSION, ecLevel) + ' bytes（目前 ' + bytes.length + '）。',
        byteLength: bytes.length };
    }
    var dataCodewords = qrDataCodewords(bytes, version, ecLevel);
    var packed = qrInterleave(dataCodewords, version, ecLevel);
    var forcedMask = (opts.mask == null || opts.mask < 0) ? -1
      : Math.floor(clamp(opts.mask, 0, 7));
    var best = null, penalties = [];
    for (var mask = 0; mask < 8; mask++) {
      if (forcedMask >= 0 && mask !== forcedMask) { penalties.push(null); continue; }
      var base = qrBuildBase(version, ecLevel);
      qrPlaceData(base, packed.interleaved);
      qrApplyMask(base, mask);
      base.drawFormat(mask);
      var penalty = qrPenalty(base.modules);
      penalties.push(penalty);
      if (!best || penalty < best.penalty) {
        best = { mask: mask, penalty: penalty, modules: base.modules,
          isFunction: base.isFunction, size: base.size };
      }
    }
    return {
      text: String(text == null ? '' : text),
      version: version, ecLevel: ecLevel, mask: best.mask,
      size: best.size, modules: best.modules, isFunction: best.isFunction,
      byteLength: bytes.length, bytes: bytes,
      dataCodewords: dataCodewords, blocks: packed.blocks,
      interleaved: packed.interleaved, eccPerBlock: packed.eccPerBlock,
      numBlocks: packed.numBlocks, penalties: penalties, penalty: best.penalty,
      capacity: qrByteCapacity(version, ecLevel)
    };
  }
  function qrReadFormat(modules) {
    /* Decode first format-information copy; verify BCH remainder. */
    var bits = 0, i;
    for (i = 0; i <= 5; i++) if (modules[i][8]) bits |= (1 << i);
    if (modules[7][8]) bits |= (1 << 6);
    if (modules[8][8]) bits |= (1 << 7);
    if (modules[8][7]) bits |= (1 << 8);
    for (i = 9; i < 15; i++) if (modules[8][14 - i]) bits |= (1 << i);
    var unmasked = bits ^ 0x5412;
    var data = unmasked >>> 10;
    var rem = data;
    for (i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    var ecBits = data >>> 3, mask = data & 7;
    var ecLevel = null;
    QR_EC_LEVELS.forEach(function (l) {
      if (QR_EC_FORMAT_BITS[l] === ecBits) ecLevel = l;
    });
    return { bits: bits, data: data, ecBits: ecBits, ecLevel: ecLevel, mask: mask,
      bchOk: ((data << 10) | rem) === unmasked };
  }
  function qrToSvg(qr, opts) {
    opts = opts || {};
    var margin = opts.margin == null ? 4 : Math.max(0, Math.floor(opts.margin));
    var dark = opts.dark || '#000000';
    var light = opts.light || '#ffffff';
    var dim = qr.size + margin * 2;
    var path = '';
    for (var y = 0; y < qr.size; y++) {
      for (var x = 0; x < qr.size; x++) {
        if (qr.modules[y][x]) {
          path += 'M' + (x + margin) + ' ' + (y + margin) + 'h1v1h-1z';
        }
      }
    }
    var logo = '';
    if (opts.logoText) {
      var cx = dim / 2;
      var box = Math.max(5, Math.floor(qr.size / 4));
      logo = '<rect x="' + (cx - box / 2) + '" y="' + (cx - box / 2) +
        '" width="' + box + '" height="' + box + '" fill="' + esc(light) + '"/>' +
        '<text x="' + cx + '" y="' + (cx + box / 6) + '" text-anchor="middle" ' +
        'font-size="' + (box / 2.2) + '" font-family="sans-serif" font-weight="bold" ' +
        'fill="' + esc(dark) + '">' + esc(opts.logoText) + '</text>';
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + dim + ' ' + dim +
      '" width="' + (opts.pixelSize || 512) + '" height="' + (opts.pixelSize || 512) +
      '" role="img" aria-label="QR code">' +
      '<rect width="' + dim + '" height="' + dim + '" fill="' + esc(light) + '"/>' +
      '<path d="' + path + '" fill="' + esc(dark) + '"/>' + logo + '</svg>';
  }
  function qrDrawCanvas(canvas, qr, opts) {
    opts = opts || {};
    var margin = opts.margin == null ? 4 : Math.max(0, Math.floor(opts.margin));
    var scale = opts.scale || 10;
    var dim = (qr.size + margin * 2) * scale;
    canvas.width = dim;
    canvas.height = dim;
    var ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) return canvas;
    ctx.fillStyle = opts.light || '#ffffff';
    ctx.fillRect(0, 0, dim, dim);
    ctx.fillStyle = opts.dark || '#000000';
    for (var y = 0; y < qr.size; y++) {
      for (var x = 0; x < qr.size; x++) {
        if (qr.modules[y][x]) {
          ctx.fillRect((x + margin) * scale, (y + margin) * scale, scale, scale);
        }
      }
    }
    if (opts.logoText) {
      var boxModules = Math.max(5, Math.floor(qr.size / 4));
      var box = boxModules * scale;
      var start = (dim - box) / 2;
      ctx.fillStyle = opts.light || '#ffffff';
      ctx.fillRect(start, start, box, box);
      ctx.fillStyle = opts.dark || '#000000';
      ctx.font = 'bold ' + Math.floor(box / 2.2) + 'px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(opts.logoText), dim / 2, dim / 2);
    }
    return canvas;
  }
  function qrEscapeWifi(s) {
    return String(s == null ? '' : s).replace(/([\\;,:"])/g, '\\$1');
  }
  var qrPayloads = {
    url: function (url) {
      var u = trim(url);
      if (u && !/^[a-z][a-z0-9+.-]*:/i.test(u)) u = 'https://' + u;
      return u;
    },
    wifi: function (ssid, password, security, hidden) {
      var sec = security || (password ? 'WPA' : 'nopass');
      var out = 'WIFI:T:' + sec + ';S:' + qrEscapeWifi(ssid) + ';';
      if (sec !== 'nopass') out += 'P:' + qrEscapeWifi(password) + ';';
      if (hidden) out += 'H:true;';
      return out + ';';
    },
    vcard: function (person) {
      person = person || {};
      var lines = ['BEGIN:VCARD', 'VERSION:3.0'];
      if (person.name) lines.push('FN:' + person.name);
      if (person.org) lines.push('ORG:' + person.org);
      if (person.title) lines.push('TITLE:' + person.title);
      if (person.phone) lines.push('TEL;TYPE=CELL:' + person.phone);
      if (person.email) lines.push('EMAIL:' + person.email);
      if (person.url) lines.push('URL:' + person.url);
      if (person.address) lines.push('ADR:;;' + person.address + ';;;;');
      lines.push('END:VCARD');
      return lines.join('\n');
    },
    sms: function (number, message) {
      return 'SMSTO:' + trim(number) + ':' + String(message || '');
    },
    email: function (address, subject, body) {
      var out = 'mailto:' + trim(address);
      var params = [];
      if (subject) params.push('subject=' + encodeURIComponent(subject));
      if (body) params.push('body=' + encodeURIComponent(body));
      if (params.length) out += '?' + params.join('&');
      return out;
    },
    tel: function (number) { return 'tel:' + trim(number).replace(/[\s-]/g, ''); },
    geo: function (lat, lng) { return 'geo:' + Number(lat) + ',' + Number(lng); }
  };
  var qr = {
    encode: qrEncode,
    toSvg: qrToSvg,
    drawCanvas: qrDrawCanvas,
    payloads: qrPayloads,
    byteCapacity: qrByteCapacity,
    chooseVersion: qrChooseVersion,
    utf8Bytes: utf8Bytes,
    readFormat: qrReadFormat,
    levels: QR_EC_LEVELS,
    internals: {
      gfExp: GF_EXP, gfLog: GF_LOG, gfMul: gfMul, gfDiv: gfDiv, gfPow: gfPow,
      rsDivisor: rsDivisor, rsRemainder: rsRemainder, rsSyndromes: rsSyndromes,
      numRawDataModules: qrNumRawDataModules,
      numDataCodewords: qrNumDataCodewords,
      dataCodewords: qrDataCodewords, interleave: qrInterleave,
      formatBitsValue: qrFormatBitsValue, versionBitsValue: qrVersionBitsValue,
      maskCondition: qrMaskCondition, penalty: qrPenalty,
      eccPerBlock: QR_ECC_PER_BLOCK, numBlocks: QR_NUM_BLOCKS,
      alignmentPositions: QR_ALIGNMENT_POSITIONS
    }
  };

  /* ================================================================ */
  /* 7. 色彩工作室 (os2-palette)                                       */
  /* ================================================================ */

  /* Rows: [english name, 中文名, hex] — nearest-name lookup table. */
  var NAMED_COLOR_ROWS = [
    ['black', '黑色', '#000000'], ['white', '白色', '#ffffff'],
    ['red', '紅色', '#ff0000'], ['crimson', '深紅', '#dc143c'],
    ['maroon', '栗色', '#800000'], ['coral', '珊瑚紅', '#ff7f50'],
    ['salmon', '鮭魚粉', '#fa8072'], ['tomato', '番茄紅', '#ff6347'],
    ['orange', '橘色', '#ffa500'], ['darkorange', '深橘', '#ff8c00'],
    ['gold', '金色', '#ffd700'], ['yellow', '黃色', '#ffff00'],
    ['khaki', '卡其', '#f0e68c'], ['olive', '橄欖綠', '#808000'],
    ['lime', '萊姆綠', '#00ff00'], ['green', '綠色', '#008000'],
    ['forestgreen', '森林綠', '#228b22'], ['seagreen', '海綠', '#2e8b57'],
    ['teal', '藍綠', '#008080'], ['turquoise', '土耳其玉', '#40e0d0'],
    ['cyan', '青色', '#00ffff'], ['skyblue', '天藍', '#87ceeb'],
    ['dodgerblue', '道奇藍', '#1e90ff'], ['blue', '藍色', '#0000ff'],
    ['navy', '海軍藍', '#000080'], ['midnightblue', '午夜藍', '#191970'],
    ['indigo', '靛藍', '#4b0082'], ['purple', '紫色', '#800080'],
    ['violet', '紫羅蘭', '#ee82ee'], ['magenta', '洋紅', '#ff00ff'],
    ['pink', '粉紅', '#ffc0cb'], ['hotpink', '艷粉紅', '#ff69b4'],
    ['deeppink', '深粉紅', '#ff1493'], ['brown', '棕色', '#a52a2a'],
    ['sienna', '赭石', '#a0522d'], ['chocolate', '巧克力', '#d2691e'],
    ['tan', '棕褐', '#d2b48c'], ['beige', '米色', '#f5f5dc'],
    ['ivory', '象牙白', '#fffff0'], ['gray', '灰色', '#808080'],
    ['silver', '銀色', '#c0c0c0'], ['slategray', '石板灰', '#708090'],
    ['dimgray', '暗灰', '#696969'], ['lavender', '薰衣草紫', '#e6e6fa'],
    ['plum', '李紫', '#dda0dd'], ['orchid', '蘭花紫', '#da70d6'],
    ['slateblue', '石板藍', '#6a5acd'], ['royalblue', '皇家藍', '#4169e1'],
    ['steelblue', '鋼藍', '#4682b4'], ['cadetblue', '軍校藍', '#5f9ea0'],
    ['aquamarine', '碧綠', '#7fffd4'], ['mintcream', '薄荷奶油', '#f5fffa'],
    ['honeydew', '蜜瓜綠', '#f0fff0'], ['palegreen', '淺綠', '#98fb98'],
    ['springgreen', '春綠', '#00ff7f'], ['chartreuse', '黃綠', '#7fff00'],
    ['greenyellow', '綠黃', '#adff2f'], ['goldenrod', '金菊', '#daa520'],
    ['peru', '秘魯棕', '#cd853f'], ['sandybrown', '沙棕', '#f4a460'],
    ['burlywood', '原木色', '#deb887'], ['wheat', '小麥色', '#f5deb3'],
    ['peachpuff', '桃粉', '#ffdab9'], ['mistyrose', '霧玫瑰', '#ffe4e1'],
    ['lavenderblush', '薰衣草粉', '#fff0f5'], ['aliceblue', '愛麗絲藍', '#f0f8ff'],
    ['ghostwhite', '幽靈白', '#f8f8ff'], ['whitesmoke', '煙白', '#f5f5f5'],
    ['gainsboro', '淺灰', '#dcdcdc'], ['lightgray', '亮灰', '#d3d3d3'],
    ['darkgray', '深灰', '#a9a9a9'], ['charcoal', '炭灰', '#36454f'],
    ['burgundy', '酒紅', '#800020'], ['ruby', '紅寶石', '#e0115f'],
    ['amber', '琥珀', '#ffbf00'], ['jade', '玉綠', '#00a86b'],
    ['emerald', '祖母綠', '#50c878'], ['sapphire', '藍寶石', '#0f52ba'],
    ['amethyst', '紫水晶', '#9966cc'], ['topaz', '黃玉', '#ffc87c'],
    ['pearl', '珍珠白', '#eae0c8'], ['copper', '銅色', '#b87333'],
    ['bronze', '青銅', '#cd7f32'], ['rose', '玫瑰紅', '#ff007f'],
    ['lilac', '丁香紫', '#c8a2c8'], ['mauve', '木槿紫', '#e0b0ff'],
    ['peacock', '孔雀藍', '#005f69'], ['ocean', '海洋藍', '#006994'],
    ['forest', '森林', '#014421'], ['moss', '苔綠', '#8a9a5b'],
    ['sage', '鼠尾草綠', '#b2ac88'], ['cream', '奶油色', '#fffdd0'],
    ['coffee', '咖啡色', '#6f4e37'], ['wine', '葡萄酒紅', '#722f37'],
    ['navyblue', '藏青', '#1b2a4a'], ['sky', '晴空藍', '#87b5d6'],
    ['sunset', '夕陽橘', '#fd5e53'], ['lavenderpurple', '薰衣草深紫', '#967bb6'],
    ['mint', '薄荷綠', '#3eb489'], ['blush', '腮紅粉', '#de5d83'],
    ['denim', '牛仔藍', '#1560bd'], ['mustard', '芥末黃', '#ffdb58']
  ];
  function hexToRgb(hex) {
    var s = String(hex || '').trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{3}$/.test(s)) {
      s = s.split('').map(function (c) { return c + c; }).join('');
    }
    if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
    return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16),
      b: parseInt(s.slice(4, 6), 16) };
  }
  function rgbToHex(rgb) {
    function part(v) {
      var s = clamp(Math.round(v), 0, 255).toString(16);
      return s.length === 1 ? '0' + s : s;
    }
    return '#' + part(rgb.r) + part(rgb.g) + part(rgb.b);
  }
  function normalizeHex(hex) {
    var rgb = hexToRgb(hex);
    return rgb ? rgbToHex(rgb) : null;
  }
  function rgbToHsl(rgb) {
    var r = rgb.r / 255, g = rgb.g / 255, b = rgb.b / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var h = 0, s = 0, l = (max + min) / 2;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return { h: h, s: s * 100, l: l * 100 };
  }
  function hslToRgb(hsl) {
    var h = ((hsl.h % 360) + 360) % 360 / 360;
    var s = clamp(hsl.s, 0, 100) / 100;
    var l = clamp(hsl.l, 0, 100) / 100;
    if (s === 0) {
      var gray = Math.round(l * 255);
      return { r: gray, g: gray, b: gray };
    }
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    function hue(t) {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    return { r: Math.round(hue(h + 1 / 3) * 255),
      g: Math.round(hue(h) * 255), b: Math.round(hue(h - 1 / 3) * 255) };
  }
  function rgbToHsv(rgb) {
    var r = rgb.r / 255, g = rgb.g / 255, b = rgb.b / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    var h = 0;
    if (d !== 0) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    return { h: h, s: max === 0 ? 0 : d / max * 100, v: max * 100 };
  }
  function rgbToLab(rgb) {
    function pivot(v) {
      v /= 255;
      return v > 0.04045 ? Math.pow((v + 0.055) / 1.055, 2.4) : v / 12.92;
    }
    var r = pivot(rgb.r), g = pivot(rgb.g), b = pivot(rgb.b);
    var x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
    var y = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 1.0;
    var z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
    function f(t) { return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116; }
    var fx = f(x), fy = f(y), fz = f(z);
    return { l: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
  }
  function colorInfo(hex) {
    var rgb = hexToRgb(hex);
    if (!rgb) return null;
    var hsl = rgbToHsl(rgb), hsv = rgbToHsv(rgb), lab = rgbToLab(rgb);
    return { hex: rgbToHex(rgb), rgb: rgb,
      hsl: { h: roundTo(hsl.h, 1), s: roundTo(hsl.s, 1), l: roundTo(hsl.l, 1) },
      hsv: { h: roundTo(hsv.h, 1), s: roundTo(hsv.s, 1), v: roundTo(hsv.v, 1) },
      lab: { l: roundTo(lab.l, 1), a: roundTo(lab.a, 1), b: roundTo(lab.b, 1) },
      cssRgb: 'rgb(' + rgb.r + ', ' + rgb.g + ', ' + rgb.b + ')',
      cssHsl: 'hsl(' + Math.round(hsl.h) + ', ' + Math.round(hsl.s) + '%, ' +
        Math.round(hsl.l) + '%)' };
  }
  function rotateHue(hex, degrees) {
    var rgb = hexToRgb(hex);
    if (!rgb) return null;
    var hsl = rgbToHsl(rgb);
    hsl.h = (hsl.h + degrees) % 360;
    return rgbToHex(hslToRgb(hsl));
  }
  function adjustLightness(hex, deltaPct) {
    var rgb = hexToRgb(hex);
    if (!rgb) return null;
    var hsl = rgbToHsl(rgb);
    hsl.l = clamp(hsl.l + deltaPct, 0, 100);
    return rgbToHex(hslToRgb(hsl));
  }
  function mixColors(hexA, hexB, t) {
    var a = hexToRgb(hexA), b = hexToRgb(hexB);
    if (!a || !b) return null;
    t = clamp(t, 0, 1);
    return rgbToHex({ r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t,
      b: a.b + (b.b - a.b) * t });
  }
  var HARMONY_TYPES = [
    { id: 'complementary', label: '互補色', offsets: [0, 180] },
    { id: 'analogous', label: '類似色', offsets: [-30, 0, 30, 60] },
    { id: 'triadic', label: '三角色', offsets: [0, 120, 240] },
    { id: 'split', label: '分裂互補', offsets: [0, 150, 210] },
    { id: 'tetradic', label: '四角色', offsets: [0, 90, 180, 270] },
    { id: 'square', label: '正方形', offsets: [0, 90, 180, 270] }
  ];
  function harmonyPalette(hex, typeId) {
    var base = normalizeHex(hex);
    if (!base) return [];
    if (typeId === 'monochromatic') {
      return [-30, -15, 0, 15, 30].map(function (d) {
        return adjustLightness(base, d);
      });
    }
    if (typeId === 'shades') {
      return [0, 0.2, 0.4, 0.6, 0.8].map(function (t) {
        return mixColors(base, '#000000', t);
      });
    }
    if (typeId === 'tints') {
      return [0.8, 0.6, 0.4, 0.2, 0].map(function (t) {
        return mixColors(base, '#ffffff', t);
      });
    }
    if (typeId === 'tones') {
      return [0.6, 0.3, 0, 0.3, 0.6].map(function (t, i) {
        return mixColors(base, i < 2 ? '#000000' : '#ffffff', i === 2 ? 0 : t * 0.7);
      });
    }
    var type = HARMONY_TYPES.filter(function (t) { return t.id === typeId; })[0] ||
      HARMONY_TYPES[2];
    var expanded = type.offsets.slice();
    while (expanded.length < 5) {
      expanded.push(expanded[expanded.length - type.offsets.length]);
    }
    return expanded.slice(0, 5).map(function (offset, i) {
      var c = rotateHue(base, offset);
      if (i >= type.offsets.length) c = adjustLightness(c, i % 2 ? 14 : -14);
      return c;
    });
  }
  function generatePalette(seed) {
    var rng = rngFrom(seed == null ? 'palette:' + dateKey() : seed);
    var hue = Math.floor(rng() * 360);
    var sat = 55 + Math.floor(rng() * 35);
    var types = ['analogous', 'triadic', 'split', 'complementary', 'monochromatic'];
    var type = types[Math.floor(rng() * types.length)];
    var base = rgbToHex(hslToRgb({ h: hue, s: sat, l: 45 + rng() * 15 }));
    return { seed: String(seed), type: type, base: base,
      colors: harmonyPalette(base, type) };
  }
  /* --- Median-cut quantization (pure function on pixel arrays) --- */
  function medianCut(pixels, count) {
    /* pixels: array of [r,g,b] (or flat RGBA array via pixelsFromRgba). */
    var target = Math.floor(clamp(count == null ? 5 : count, 1, 64));
    var clean = (pixels || []).filter(function (p) {
      return p && isFinite(p[0]) && isFinite(p[1]) && isFinite(p[2]);
    }).map(function (p) {
      return [clamp(p[0], 0, 255), clamp(p[1], 0, 255), clamp(p[2], 0, 255)];
    });
    if (!clean.length) return [];
    function boxStats(box) {
      var mins = [255, 255, 255], maxs = [0, 0, 0], sums = [0, 0, 0];
      box.forEach(function (p) {
        for (var c = 0; c < 3; c++) {
          mins[c] = Math.min(mins[c], p[c]);
          maxs[c] = Math.max(maxs[c], p[c]);
          sums[c] += p[c];
        }
      });
      var ranges = [maxs[0] - mins[0], maxs[1] - mins[1], maxs[2] - mins[2]];
      var channel = ranges.indexOf(Math.max(ranges[0], ranges[1], ranges[2]));
      return { mins: mins, maxs: maxs, ranges: ranges, channel: channel,
        range: ranges[channel],
        average: sums.map(function (s) { return s / box.length; }) };
    }
    var boxes = [clean];
    while (boxes.length < target) {
      var bestIdx = -1, bestScore = -1;
      boxes.forEach(function (box, idx) {
        if (box.length < 2) return;
        var stats = boxStats(box);
        var score = stats.range * Math.log2(box.length + 1);
        if (stats.range > 0 && score > bestScore) {
          bestScore = score; bestIdx = idx;
        }
      });
      if (bestIdx < 0) break;
      var box = boxes.splice(bestIdx, 1)[0];
      var channel = boxStats(box).channel;
      var sorted = box.slice().sort(function (a, b) { return a[channel] - b[channel]; });
      var mid = Math.floor(sorted.length / 2);
      boxes.push(sorted.slice(0, mid), sorted.slice(mid));
    }
    return boxes.map(function (box) {
      var stats = boxStats(box);
      var avg = stats.average;
      return { hex: rgbToHex({ r: avg[0], g: avg[1], b: avg[2] }),
        rgb: { r: Math.round(avg[0]), g: Math.round(avg[1]), b: Math.round(avg[2]) },
        count: box.length, proportion: box.length / clean.length };
    }).sort(function (a, b) { return b.count - a.count; });
  }
  function pixelsFromRgba(data, width, height, step) {
    var pixels = [];
    var stride = Math.max(1, Math.floor(step || 1));
    var total = width * height;
    for (var i = 0; i < total; i += stride) {
      var o = i * 4;
      if (data[o + 3] !== undefined && data[o + 3] < 16) continue;
      pixels.push([data[o], data[o + 1], data[o + 2]]);
    }
    return pixels;
  }
  function gradientPixels(colors, width, height) {
    /* Synthetic image: horizontal multi-stop gradient with slight
       vertical shading — input for extraction demos/tests. */
    var stops = (colors || ['#ff0000', '#00ff00', '#0000ff'])
      .map(hexToRgb).filter(Boolean);
    if (!stops.length) stops = [{ r: 0, g: 0, b: 0 }];
    var pixels = [];
    for (var y = 0; y < height; y++) {
      for (var x = 0; x < width; x++) {
        var t = width <= 1 ? 0 : x / (width - 1);
        var pos = t * (stops.length - 1);
        var idx = Math.min(stops.length - 2, Math.floor(pos));
        if (stops.length === 1) idx = 0;
        var local = stops.length === 1 ? 0 : pos - idx;
        var a = stops[idx], b = stops[Math.min(stops.length - 1, idx + 1)];
        var shade = 1 - (height <= 1 ? 0 : y / (height - 1)) * 0.25;
        pixels.push([
          Math.round((a.r + (b.r - a.r) * local) * shade),
          Math.round((a.g + (b.g - a.g) * local) * shade),
          Math.round((a.b + (b.b - a.b) * local) * shade)
        ]);
      }
    }
    return pixels;
  }
  /* --- Colour-vision-deficiency simulation matrices --- */
  var CVD_MATRICES = {
    protanopia: { label: '紅色盲 (Protanopia)',
      matrix: [0.567, 0.433, 0, 0.558, 0.442, 0, 0, 0.242, 0.758] },
    deuteranopia: { label: '綠色盲 (Deuteranopia)',
      matrix: [0.625, 0.375, 0, 0.7, 0.3, 0, 0, 0.3, 0.7] },
    tritanopia: { label: '藍色盲 (Tritanopia)',
      matrix: [0.95, 0.05, 0, 0, 0.433, 0.567, 0, 0.475, 0.525] },
    protanomaly: { label: '紅色弱 (Protanomaly)',
      matrix: [0.817, 0.183, 0, 0.333, 0.667, 0, 0, 0.125, 0.875] },
    deuteranomaly: { label: '綠色弱 (Deuteranomaly)',
      matrix: [0.8, 0.2, 0, 0.258, 0.742, 0, 0, 0.142, 0.858] },
    achromatopsia: { label: '全色盲 (Achromatopsia)',
      matrix: [0.299, 0.587, 0.114, 0.299, 0.587, 0.114, 0.299, 0.587, 0.114] }
  };
  function simulateCvd(hex, type) {
    var rgb = hexToRgb(hex);
    var entry = CVD_MATRICES[type];
    if (!rgb || !entry) return null;
    var m = entry.matrix;
    return rgbToHex({
      r: m[0] * rgb.r + m[1] * rgb.g + m[2] * rgb.b,
      g: m[3] * rgb.r + m[4] * rgb.g + m[5] * rgb.b,
      b: m[6] * rgb.r + m[7] * rgb.g + m[8] * rgb.b
    });
  }
  /* --- WCAG contrast --- */
  function relativeLuminance(hex) {
    var rgb = hexToRgb(hex);
    if (!rgb) return NaN;
    function channel(v) {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) +
      0.0722 * channel(rgb.b);
  }
  function contrastRatio(hexA, hexB) {
    var la = relativeLuminance(hexA), lb = relativeLuminance(hexB);
    if (!isFinite(la) || !isFinite(lb)) return NaN;
    var hi = Math.max(la, lb), lo = Math.min(la, lb);
    return (hi + 0.05) / (lo + 0.05);
  }
  function contrastGrade(ratio) {
    return {
      ratio: roundTo(ratio, 2),
      aaNormal: ratio >= 4.5, aaLarge: ratio >= 3,
      aaaNormal: ratio >= 7, aaaLarge: ratio >= 4.5,
      label: ratio >= 7 ? 'AAA' : ratio >= 4.5 ? 'AA' :
        ratio >= 3 ? 'AA 大字' : '不足'
    };
  }
  function bestTextOn(hex) {
    return contrastRatio(hex, '#ffffff') >= contrastRatio(hex, '#000000')
      ? '#ffffff' : '#000000';
  }
  /* --- Gradients --- */
  function gradientCss(stops, angle) {
    var clean = (stops || []).map(function (s, i, arr) {
      if (typeof s === 'string') {
        return { color: normalizeHex(s) || '#000000',
          pos: arr.length <= 1 ? 0 : Math.round(i / (arr.length - 1) * 100) };
      }
      return { color: normalizeHex(s.color) || '#000000',
        pos: clamp(s.pos == null ? 0 : s.pos, 0, 100) };
    }).sort(function (a, b) { return a.pos - b.pos; });
    if (!clean.length) clean = [{ color: '#000000', pos: 0 }, { color: '#ffffff', pos: 100 }];
    if (clean.length === 1) clean.push({ color: clean[0].color, pos: 100 });
    var deg = angle == null ? 90 : angle;
    return 'linear-gradient(' + deg + 'deg, ' + clean.map(function (s) {
      return s.color + ' ' + s.pos + '%';
    }).join(', ') + ')';
  }
  function interpolateStops(stops, count) {
    var colors = (stops || []).map(normalizeHex).filter(Boolean);
    if (!colors.length) return [];
    var n = Math.floor(clamp(count == null ? 9 : count, 2, 64));
    var out = [];
    for (var i = 0; i < n; i++) {
      var t = i / (n - 1) * (colors.length - 1);
      var idx = Math.min(colors.length - 2, Math.floor(t));
      if (colors.length === 1) { out.push(colors[0]); continue; }
      out.push(mixColors(colors[idx], colors[idx + 1], t - idx));
    }
    return out;
  }
  /* --- Named colour nearest match (CIE76 Lab distance) --- */
  var NAMED_COLORS = NAMED_COLOR_ROWS.map(function (r) {
    return { name: r[0], zh: r[1], hex: r[2] };
  });
  function nearestNamedColor(hex) {
    var rgb = hexToRgb(hex);
    if (!rgb) return null;
    var lab = rgbToLab(rgb);
    var best = null;
    NAMED_COLORS.forEach(function (c) {
      var other = rgbToLab(hexToRgb(c.hex));
      var d = Math.sqrt(Math.pow(lab.l - other.l, 2) +
        Math.pow(lab.a - other.a, 2) + Math.pow(lab.b - other.b, 2));
      if (!best || d < best.distance) {
        best = { name: c.name, zh: c.zh, hex: c.hex, distance: roundTo(d, 2) };
      }
    });
    return best;
  }
  function paletteToCssVars(colors, prefix) {
    var name = String(prefix || 'color').replace(/[^a-zA-Z0-9-]/g, '-');
    var lines = [':root {'];
    (colors || []).forEach(function (c, i) {
      lines.push('  --' + name + '-' + (i + 1) + ': ' + (normalizeHex(c) || c) + ';');
    });
    lines.push('}');
    return lines.join('\n');
  }
  function paletteToJson(colors, name) {
    return JSON.stringify({ name: name || 'WhiskyBoss Palette',
      colors: (colors || []).map(function (c) {
        var info = colorInfo(c);
        var named = nearestNamedColor(c);
        return { hex: normalizeHex(c), rgb: info ? info.rgb : null,
          hsl: info ? info.hsl : null,
          nearestName: named ? named.name : null,
          nearestZh: named ? named.zh : null };
      }) }, null, 2);
  }
  var palette = {
    namedColors: NAMED_COLORS,
    hexToRgb: hexToRgb, rgbToHex: rgbToHex, normalizeHex: normalizeHex,
    rgbToHsl: rgbToHsl, hslToRgb: hslToRgb, rgbToHsv: rgbToHsv, rgbToLab: rgbToLab,
    info: colorInfo, rotateHue: rotateHue, adjustLightness: adjustLightness,
    mix: mixColors, harmonies: HARMONY_TYPES, harmony: harmonyPalette,
    generate: generatePalette, medianCut: medianCut,
    pixelsFromRgba: pixelsFromRgba, gradientPixels: gradientPixels,
    cvdTypes: CVD_MATRICES, simulateCvd: simulateCvd,
    luminance: relativeLuminance, contrast: contrastRatio,
    contrastGrade: contrastGrade, bestTextOn: bestTextOn,
    gradientCss: gradientCss, interpolateStops: interpolateStops,
    nearestName: nearestNamedColor, toCssVars: paletteToCssVars, toJson: paletteToJson
  };

  /* ================================================================ */
  /* App UIs (browser only; logic above is headless-testable)         */
  /* ================================================================ */

  function openConverter(args, win) {
    var root = h('div', ROOT, null, win.body);
    var state = {
      catId: (args && args.catId) || sGet('os2-converter:cat', 'length'),
      fromId: null, toId: null, precision: sGet('os2-converter:precision', 6)
    };
    if (!converterCategory(state.catId)) state.catId = 'length';
    var favorites = sGet('os2-converter:favorites', []);
    var history = sGet('os2-converter:history', []);
    if (!Array.isArray(favorites)) favorites = [];
    if (!Array.isArray(history)) history = [];

    h('div', MUTED, '支援表達式輸入：「3.5 km」、「1坪」、「5台斤」、「三點五公里」、「1坪換平方公尺」。' +
      '⭐ 為台灣常用單位（坪／台斤／台兩／甲／分…）。', root);
    var exprRow = row(root);
    var exprInput = textInput(exprRow, '輸入如 1坪、5台斤、3.5 km…', '', 'flex:1;min-width:180px;');
    var catSelect = selectOf(root, CONVERTER_CATEGORIES.map(function (c) {
      return { value: c.id, label: c.icon + ' ' + c.label };
    }), state.catId, 'width:100%;');
    var mainRow = row(root, 'align-items:flex-end;');
    var fromWrap = h('div', 'flex:1;min-width:130px;', null, mainRow);
    h('div', MUTED, '來源單位', fromWrap);
    var fromSelect = h('select', INPUT + 'width:100%;', null, fromWrap);
    var swapBtn = btn(mainRow, '⇄ 交換', null);
    var toWrap = h('div', 'flex:1;min-width:130px;', null, mainRow);
    h('div', MUTED, '目標單位', toWrap);
    var toSelect = h('select', INPUT + 'width:100%;', null, toWrap);
    var valueRow = row(root);
    var valueInput = numInput(valueRow, 1, 'flex:1;min-width:120px;font-size:18px;');
    h('span', '', '小數位數', valueRow);
    var precisionInput = numInput(valueRow, state.precision, 'width:64px;');
    precisionInput.min = '0'; precisionInput.max = '12';
    var resultBox = h('div', CARD + 'font-size:20px;font-weight:700;text-align:center;', '', root);
    var favRow = row(root);
    var favBtn = btn(favRow, '☆ 加入最愛', null);
    var allTitle = sectionTitle(root, '全部單位對照');
    var allBox = h('div', 'display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:6px;', null, root);
    var favTitle = sectionTitle(root, '最愛組合');
    var favBox = h('div', '', null, root);
    var histTitle = sectionTitle(root, '歷史紀錄');
    var histBox = h('div', '', null, root);
    void allTitle; void favTitle; void histTitle;

    function unitOptions(cat) {
      return cat.units.map(function (u) {
        return { value: u.id, label: (u.tw ? '⭐ ' : '') + u.name + ' (' + u.symbol + ')' };
      });
    }
    function fillUnits(keep) {
      var cat = converterCategory(state.catId);
      [fromSelect, toSelect].forEach(function (sel) {
        sel.innerHTML = '';
        unitOptions(cat).forEach(function (o) {
          var opt = document.createElement('option');
          opt.value = o.value; opt.textContent = o.label;
          sel.appendChild(opt);
        });
      });
      if (!keep || !converterUnit(state.catId, state.fromId)) {
        state.fromId = cat.units[0].id;
      }
      if (!keep || !converterUnit(state.catId, state.toId)) {
        state.toId = cat.units.length > 1 ? cat.units[1].id : cat.units[0].id;
      }
      fromSelect.value = state.fromId;
      toSelect.value = state.toId;
    }
    function currentFavKey() {
      return state.catId + ':' + state.fromId + '>' + state.toId;
    }
    function renderFavorites() {
      favBox.innerHTML = '';
      if (!favorites.length) {
        h('div', MUTED, '尚無最愛，選好組合後按「加入最愛」。', favBox);
      }
      favorites.forEach(function (fav, idx) {
        var cat = converterCategory(fav.catId);
        var from = converterUnit(fav.catId, fav.fromId);
        var to = converterUnit(fav.catId, fav.toId);
        if (!cat || !from || !to) return;
        var r = row(favBox, 'justify-content:space-between;border-bottom:1px solid rgba(128,128,128,.2);padding:4px 0;');
        h('span', '', cat.icon + ' ' + cat.label + '：' + from.name + ' → ' + to.name, r);
        var actions = row(r);
        btn(actions, '套用', function () {
          state.catId = fav.catId; state.fromId = fav.fromId; state.toId = fav.toId;
          catSelect.value = state.catId;
          fillUnits(true); render();
        });
        btn(actions, '移除', function () {
          favorites.splice(idx, 1);
          sSet('os2-converter:favorites', favorites);
          renderFavorites(); render();
        });
      });
      favBtn.textContent = favorites.some(function (f) {
        return f.catId + ':' + f.fromId + '>' + f.toId === currentFavKey();
      }) ? '★ 已是最愛' : '☆ 加入最愛';
    }
    function renderHistory() {
      histBox.innerHTML = '';
      if (!history.length) h('div', MUTED, '尚無紀錄。', histBox);
      history.slice(0, 12).forEach(function (item) {
        h('div', 'padding:3px 0;border-bottom:1px solid rgba(128,128,128,.15);font-size:13px;',
          item, histBox);
      });
      if (history.length) {
        btn(histBox, '清除歷史', function () {
          history = [];
          sSet('os2-converter:history', history);
          renderHistory();
        });
      }
    }
    function render(record) {
      var value = Number(valueInput.value);
      var precision = clamp(Math.round(Number(precisionInput.value) || 0), 0, 12);
      state.precision = precision;
      sSet('os2-converter:precision', precision);
      sSet('os2-converter:cat', state.catId);
      var from = converterUnit(state.catId, state.fromId);
      var to = converterUnit(state.catId, state.toId);
      var result = convertUnit(state.catId, value, state.fromId, state.toId);
      resultBox.textContent = isFinite(value) && from && to
        ? formatConverted(value, precision) + ' ' + from.symbol + ' = ' +
          formatConverted(result, precision) + ' ' + to.symbol
        : '請輸入有效數字';
      allBox.innerHTML = '';
      convertAllUnits(state.catId, value, state.fromId).forEach(function (rowData) {
        var cell = h('div', CARD + 'padding:7px 9px;' +
          (rowData.unit.tw ? 'border-color:#e8a33d;' : ''), null, allBox);
        h('div', 'font-weight:600;', (rowData.unit.tw ? '⭐ ' : '') +
          rowData.unit.name + ' (' + rowData.unit.symbol + ')', cell);
        h('div', '', formatConverted(rowData.value, precision), cell);
        cell.style.cursor = 'pointer';
        cell.title = '點按設為目標單位';
        cell.addEventListener('click', function () {
          state.toId = rowData.unit.id;
          toSelect.value = state.toId;
          render();
        });
      });
      if (record && isFinite(value) && from && to) {
        var line = formatConverted(value, precision) + ' ' + from.name + ' = ' +
          formatConverted(result, precision) + ' ' + to.name;
        if (history[0] !== line) {
          history.unshift(line);
          history = history.slice(0, 30);
          sSet('os2-converter:history', history);
          renderHistory();
        }
      }
      renderFavorites();
    }
    function applyExpression() {
      var text = exprInput.value;
      var request = parseConvertRequest(text);
      if (request) {
        state.catId = request.catId;
        state.fromId = request.fromId;
        state.toId = request.toId;
        catSelect.value = state.catId;
        fillUnits(true);
        valueInput.value = request.value;
        render(true);
        return;
      }
      var parsed = parseExpression(text);
      if (parsed && parsed.catId) {
        state.catId = parsed.catId;
        state.fromId = parsed.unitId;
        var cat = converterCategory(state.catId);
        var base = cat.units.filter(function (u) { return u.id === cat.base; })[0];
        state.toId = base && base.id !== state.fromId ? base.id : cat.units[0].id;
        if (state.toId === state.fromId && cat.units.length > 1) {
          state.toId = cat.units[1].id;
        }
        catSelect.value = state.catId;
        fillUnits(true);
        valueInput.value = parsed.value;
        render(true);
      } else if (parsed && parsed.unknownUnit) {
        resultBox.textContent = '不認識的單位：「' + parsed.unknownUnit + '」';
      } else {
        resultBox.textContent = '無法解析，請輸入如「1坪」或「3.5 km」。';
      }
    }
    btn(exprRow, '解析換算', applyExpression, BTN_ON);
    exprInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') applyExpression();
    });
    catSelect.addEventListener('change', function () {
      state.catId = catSelect.value;
      state.fromId = null; state.toId = null;
      fillUnits(false); render();
    });
    fromSelect.addEventListener('change', function () {
      state.fromId = fromSelect.value; render();
    });
    toSelect.addEventListener('change', function () {
      state.toId = toSelect.value; render();
    });
    swapBtn.addEventListener('click', function () {
      var tmp = state.fromId;
      state.fromId = state.toId; state.toId = tmp;
      var result = convertUnit(state.catId, Number(valueInput.value),
        state.toId, state.fromId);
      if (isFinite(result)) valueInput.value = result;
      fromSelect.value = state.fromId;
      toSelect.value = state.toId;
      render();
    });
    valueInput.addEventListener('input', function () { render(); });
    valueInput.addEventListener('change', function () { render(true); });
    precisionInput.addEventListener('input', function () { render(); });
    favBtn.addEventListener('click', function () {
      var key = currentFavKey();
      var exists = favorites.some(function (f) {
        return f.catId + ':' + f.fromId + '>' + f.toId === key;
      });
      if (!exists) {
        favorites.push({ catId: state.catId, fromId: state.fromId, toId: state.toId });
        sSet('os2-converter:favorites', favorites);
        notify('單位換算 Pro', '已加入最愛組合', '📐');
      }
      renderFavorites();
    });
    fillUnits(false);
    renderHistory();
    render();
  }

  function openCurrency(args, win) {
    var root = h('div', ROOT, null, win.body);
    h('div', CARD + 'border-color:#e8a33d;',
      '⚠️ 示意匯率，非即時匯率，不構成投資或換匯建議。實際換匯請以銀行牌告為準。', root);
    var favorites = sGet('os2-currency:favorites', ['USD', 'JPY', 'EUR']);
    if (!Array.isArray(favorites)) favorites = [];
    var options = CURRENCIES.map(function (c) {
      return { value: c.code, label: c.code + ' ' + c.name };
    });
    var mainRow = row(root, 'align-items:flex-end;');
    var amountWrap = h('div', 'flex:1;min-width:120px;', null, mainRow);
    h('div', MUTED, '金額', amountWrap);
    var amountInput = numInput(amountWrap, 10000, 'width:100%;font-size:18px;');
    var fromWrap = h('div', 'flex:1;min-width:120px;', null, mainRow);
    h('div', MUTED, '從', fromWrap);
    var fromSelect = selectOf(fromWrap, options, 'TWD', 'width:100%;');
    btn(mainRow, '⇄', function () {
      var tmp = fromSelect.value;
      fromSelect.value = toSelect.value;
      toSelect.value = tmp;
      render();
    });
    var toWrap = h('div', 'flex:1;min-width:120px;', null, mainRow);
    h('div', MUTED, '換成', toWrap);
    var toSelect = selectOf(toWrap, options, 'JPY', 'width:100%;');
    var resultBox = h('div', CARD + 'font-size:20px;font-weight:700;text-align:center;', '', root);
    var wordsBox = h('div', MUTED + 'text-align:center;font-size:14px;', '', root);
    var favRow = row(root);
    h('span', MUTED, '最愛幣別：', favRow);
    var favBox = row(root);
    sectionTitle(root, '手續費／價差試算');
    var feeRow = row(root);
    h('span', '', '手續費 %', feeRow);
    var feePctInput = numInput(feeRow, 0.5, 'width:70px;');
    h('span', '', '固定費', feeRow);
    var fixedFeeInput = numInput(feeRow, 100, 'width:90px;');
    h('span', '', '價差 %', feeRow);
    var spreadInput = numInput(feeRow, 0.8, 'width:70px;');
    var feeBox = h('div', CARD, '', root);
    sectionTitle(root, '交叉匯率矩陣（示意）');
    var matrixBox = h('div', 'overflow:auto;', null, root);
    sectionTitle(root, '匯率走勢（示意，種子序列）');
    var chartCanvas = h('canvas', 'width:100%;height:160px;' + CARD, null, root);
    var changeBox = h('div', MUTED, '', root);
    sectionTitle(root, '旅遊預算助手');
    var travelRow = row(root);
    h('span', '', '每日預算', travelRow);
    var dailyInput = numInput(travelRow, 15000, 'width:100px;');
    var dailyCur = selectOf(travelRow, options, 'JPY', '');
    h('span', '', '天數', travelRow);
    var daysInput = numInput(travelRow, 5, 'width:64px;');
    h('span', '', '人數', travelRow);
    var travelersInput = numInput(travelRow, 2, 'width:64px;');
    h('span', '', '緩衝 %', travelRow);
    var bufferInput = numInput(travelRow, 10, 'width:64px;');
    var travelBox = h('div', CARD, '', root);

    function renderFavorites() {
      favBox.innerHTML = '';
      favorites.forEach(function (code) {
        var c = currencyOf(code);
        if (!c) return;
        btn(favBox, code + ' ' + c.name, function () {
          toSelect.value = code;
          render();
        });
      });
      btn(favBox, '＋ 加入目前目標', function () {
        if (favorites.indexOf(toSelect.value) < 0) {
          favorites.push(toSelect.value);
          sSet('os2-currency:favorites', favorites);
          renderFavorites();
        }
      });
    }
    function drawChart() {
      var code = toSelect.value === 'TWD' ? fromSelect.value : toSelect.value;
      var hist = currencyHistory(code, 90);
      var change = currencyChange(code, 90);
      var ctx = chartCanvas.getContext && chartCanvas.getContext('2d');
      if (!ctx) { return; }
      var w = chartCanvas.width = chartCanvas.clientWidth || 640;
      var hh = chartCanvas.height = 160;
      ctx.clearRect(0, 0, w, hh);
      if (hist.length < 2) return;
      var lo = Infinity, hi = -Infinity;
      hist.forEach(function (p) { lo = Math.min(lo, p.rate); hi = Math.max(hi, p.rate); });
      var pad = (hi - lo) * 0.15 || hi * 0.01 || 1;
      lo -= pad; hi += pad;
      ctx.strokeStyle = 'rgba(128,128,128,.4)';
      ctx.beginPath(); ctx.moveTo(0, hh - 24); ctx.lineTo(w, hh - 24); ctx.stroke();
      ctx.strokeStyle = '#2f6fed';
      ctx.lineWidth = 2;
      ctx.beginPath();
      hist.forEach(function (p, i) {
        var x = i / (hist.length - 1) * (w - 16) + 8;
        var y = 10 + (1 - (p.rate - lo) / (hi - lo)) * (hh - 44);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.fillStyle = 'rgba(128,128,128,.9)';
      ctx.font = '12px sans-serif';
      ctx.fillText(code + '/TWD 示意走勢', 8, 16);
      ctx.fillText(hist[0].date, 8, hh - 6);
      var lastDate = hist[hist.length - 1].date;
      ctx.fillText(lastDate, w - 8 - ctx.measureText(lastDate).width, hh - 6);
      if (change) {
        changeBox.textContent = code + ' 近 90 天（示意）：' +
          change.from.toFixed(4) + ' → ' + change.to.toFixed(4) + ' TWD，' +
          (change.changePct >= 0 ? '+' : '') + change.changePct.toFixed(2) +
          '%，高 ' + change.high.toFixed(4) + '，低 ' + change.low.toFixed(4);
      }
    }
    function renderMatrix() {
      var codes = ['TWD', 'USD', 'JPY', 'EUR', 'CNY', 'KRW', 'HKD'];
      var data = crossRateMatrix(codes);
      var html = '<table style="border-collapse:collapse;font-size:12px;">' +
        '<tr><th style="padding:4px 6px;border:1px solid rgba(128,128,128,.3);">從＼到</th>';
      codes.forEach(function (c) {
        html += '<th style="padding:4px 6px;border:1px solid rgba(128,128,128,.3);">' + c + '</th>';
      });
      html += '</tr>';
      data.matrix.forEach(function (rowData, i) {
        html += '<tr><th style="padding:4px 6px;border:1px solid rgba(128,128,128,.3);">' +
          codes[i] + '</th>';
        rowData.forEach(function (rate) {
          html += '<td style="padding:4px 6px;border:1px solid rgba(128,128,128,.3);text-align:right;">' +
            (rate >= 100 ? rate.toFixed(1) : rate >= 1 ? rate.toFixed(3) : rate.toFixed(5)) +
            '</td>';
        });
        html += '</tr>';
      });
      matrixBox.innerHTML = html + '</table>';
    }
    function render() {
      var amount = Number(amountInput.value);
      var from = fromSelect.value, to = toSelect.value;
      var converted = convertCurrency(amount, from, to);
      resultBox.textContent = formatMoney(amount, from) + ' ≈ ' + formatMoney(converted, to);
      var twdAmount = convertCurrency(amount, from, 'TWD');
      wordsBox.textContent = '新台幣金額大寫：' + amountInWordsZh(twdAmount) +
        '（匯率 1 ' + from + ' = ' + currencyRate(from, to).toFixed(6) + ' ' + to + '，示意）';
      var fee = currencyWithFees(amount, from, to, {
        feePct: Number(feePctInput.value),
        fixedFee: Number(fixedFeeInput.value),
        spreadPct: Number(spreadInput.value)
      });
      feeBox.innerHTML = fee
        ? '扣除費用後實得 <b>' + esc(formatMoney(fee.received, to)) + '</b>；' +
          '理想值 ' + esc(formatMoney(fee.idealReceived, to)) + '；總成本 ' +
          esc(formatMoney(fee.totalCostTarget, to)) + '（' +
          fee.totalCostPct.toFixed(2) + '%），有效匯率 ' + fee.effectiveRate.toFixed(6)
        : '請輸入有效金額';
      var budget = travelBudget({
        dailyBudget: Number(dailyInput.value), days: Number(daysInput.value),
        travelers: Number(travelersInput.value), currency: dailyCur.value,
        homeCurrency: 'TWD', bufferPct: Number(bufferInput.value)
      });
      travelBox.innerHTML = '總預算 <b>' + esc(formatMoney(budget.total, budget.currency)) +
        '</b> ≈ ' + esc(formatMoney(budget.homeTotal, 'TWD')) +
        '；每人 ' + esc(formatMoney(budget.perPerson, budget.currency)) +
        '；每日全體 ' + esc(formatMoney(budget.perDayAll, budget.currency)) +
        '<br>' + budget.categories.map(function (c) {
          return c.label + ' ' + c.pct + '%：' + esc(formatMoney(c.amount, budget.currency));
        }).join('　');
      drawChart();
    }
    [amountInput, feePctInput, fixedFeeInput, spreadInput, dailyInput, daysInput,
      travelersInput, bufferInput].forEach(function (el) {
      el.addEventListener('input', render);
    });
    [fromSelect, toSelect, dailyCur].forEach(function (el) {
      el.addEventListener('change', render);
    });
    renderFavorites();
    renderMatrix();
    render();
  }

  function openDictionary(args, win) {
    var root = h('div', ROOT, null, win.body);
    var favorites = sGet('os2-dictionary:favorites', []);
    var history = sGet('os2-dictionary:history', []);
    if (!Array.isArray(favorites)) favorites = [];
    if (!Array.isArray(history)) history = [];
    var wod = wordOfDay();
    var iod = idiomOfDay();
    var daily = h('div', CARD, null, root);
    h('div', 'font-weight:700;', '📅 每日一字：' + wod.word + ' /' + wod.phonetic + '/ ' +
      wod.pos + ' ' + wod.meanings.join('；'), daily);
    h('div', MUTED, wod.example, daily);
    h('div', 'font-weight:700;margin-top:6px;', '🏮 每日一成語：' + iod.idiom +
      '（' + iod.pinyin + '）' + iod.meaning, daily);
    h('div', MUTED, iod.example, daily);
    var mode = 'word';
    var tabs = tabBar(root, [
      { id: 'word', label: '英漢字典' }, { id: 'idiom', label: '成語詞典' },
      { id: 'quiz', label: '單字測驗' }, { id: 'flash', label: '閃卡' },
      { id: 'fav', label: '收藏／歷史' }
    ], mode, function (id) { mode = id; tabs.setActive(id); renderMode(); });
    var searchRow = row(root);
    var searchInput = textInput(searchRow, '輸入英文單字（支援模糊搜尋）或中文意思…',
      (args && args.query) || '', 'flex:1;min-width:180px;');
    var content = h('div', 'display:flex;flex-direction:column;gap:8px;', null, root);

    function entryCard(parent, entry) {
      var card = h('div', CARD, null, parent);
      var head = row(card, 'justify-content:space-between;');
      h('span', 'font-size:18px;font-weight:700;', entry.word, head);
      var isFav = favorites.indexOf(entry.word) >= 0;
      btn(head, isFav ? '★ 已收藏' : '☆ 收藏', function () {
        if (isFav) favorites = favorites.filter(function (w) { return w !== entry.word; });
        else favorites.push(entry.word);
        sSet('os2-dictionary:favorites', favorites);
        renderMode();
      });
      h('div', MUTED, '/' + entry.phonetic + '/　' + entry.pos, card);
      h('div', '', entry.meanings.join('；'), card);
      h('div', MUTED, entry.example, card);
      btn(card, '🔊 朗讀', function () {
        if (!speakText(entry.word, 'en')) notify('字典', '此裝置不支援語音合成', '📖');
      });
      return card;
    }
    function idiomCard(parent, entry) {
      var card = h('div', CARD, null, parent);
      h('div', 'font-size:18px;font-weight:700;', entry.idiom, card);
      h('div', MUTED, entry.pinyin, card);
      h('div', '', entry.meaning, card);
      h('div', MUTED, entry.example, card);
      return card;
    }
    function renderSearch() {
      content.innerHTML = '';
      var q = trim(searchInput.value);
      if (!q) {
        h('div', MUTED, mode === 'idiom'
          ? '輸入成語或關鍵字，例如「堅持」、「水滴」。'
          : '輸入單字查詢；拼錯也會用編輯距離找近似字，例如 appl、libary。', content);
        return;
      }
      if (mode === 'idiom') {
        var idioms = idiomSearch(q, 30);
        if (!idioms.length) h('div', '', '找不到符合「' + q + '」的成語。', content);
        idioms.forEach(function (e) { idiomCard(content, e); });
      } else {
        var results = dictSearch(q, 30);
        if (!results.length) h('div', '', '找不到符合「' + q + '」的單字。', content);
        results.forEach(function (e) { entryCard(content, e); });
        if (results.length && history[0] !== q) {
          history.unshift(q);
          history = history.slice(0, 30);
          sSet('os2-dictionary:history', history);
        }
      }
    }
    function renderQuiz() {
      content.innerHTML = '';
      var questions = dictQuiz('quiz:' + Date.now(), 10);
      var score = 0, answered = 0;
      var scoreBox = h('div', CARD + 'font-weight:700;', '得分 0 / 0', content);
      questions.forEach(function (q, qi) {
        var card = h('div', CARD, null, content);
        h('div', 'font-weight:700;font-size:16px;',
          (qi + 1) + '. ' + q.word + ' /' + q.phonetic + '/ ' + q.pos, card);
        h('div', MUTED, q.example, card);
        var optRow = row(card);
        q.options.forEach(function (opt, oi) {
          var b = btn(optRow, opt, function () {
            if (b.disabled) return;
            var correct = oi === q.answerIndex;
            answered++;
            if (correct) score++;
            Array.prototype.forEach.call(optRow.children, function (child, ci) {
              child.disabled = true;
              if (ci === q.answerIndex) child.setAttribute('style', BTN_ON);
              else if (ci === oi) child.setAttribute('style', BTN + 'background:#c0392b;color:#fff;');
            });
            scoreBox.textContent = '得分 ' + score + ' / ' + answered +
              (answered === questions.length
                ? '（完成！答對率 ' + Math.round(score / questions.length * 100) + '%）' : '');
          });
        });
      });
      btn(content, '🔄 新的一組測驗', renderQuiz, BTN_ON);
    }
    function renderFlash() {
      content.innerHTML = '';
      var deck = flashcardDeck('flash:' + Date.now(), 20);
      var idx = 0, flipped = false, known = 0;
      var card = h('div', CARD + 'min-height:150px;display:flex;flex-direction:column;' +
        'align-items:center;justify-content:center;gap:6px;cursor:pointer;text-align:center;',
        null, content);
      var progress = h('div', MUTED, '', content);
      function draw() {
        var item = deck[idx];
        card.innerHTML = '';
        if (!flipped) {
          h('div', 'font-size:30px;font-weight:800;', item.front, card);
          h('div', MUTED, '/' + item.phonetic + '/ ' + item.pos + '（點按翻面）', card);
        } else {
          h('div', 'font-size:24px;font-weight:700;', item.back, card);
          h('div', MUTED, item.example, card);
        }
        progress.textContent = '第 ' + (idx + 1) + ' / ' + deck.length +
          ' 張　已標記認識 ' + known + ' 張';
      }
      card.addEventListener('click', function () { flipped = !flipped; draw(); });
      var controls = row(content);
      btn(controls, '← 上一張', function () {
        idx = (idx - 1 + deck.length) % deck.length; flipped = false; draw();
      });
      btn(controls, '認識 ✓', function () {
        known++;
        idx = (idx + 1) % deck.length; flipped = false; draw();
      });
      btn(controls, '下一張 →', function () {
        idx = (idx + 1) % deck.length; flipped = false; draw();
      });
      draw();
    }
    function renderFav() {
      content.innerHTML = '';
      sectionTitle(content, '收藏單字');
      if (!favorites.length) h('div', MUTED, '尚無收藏。', content);
      favorites.forEach(function (word) {
        var entry = dictLookup(word);
        if (entry) entryCard(content, entry);
      });
      sectionTitle(content, '查詢歷史');
      if (!history.length) h('div', MUTED, '尚無歷史。', content);
      var histRow = row(content);
      history.forEach(function (q) {
        btn(histRow, q, function () {
          mode = 'word'; tabs.setActive(mode);
          searchInput.value = q;
          renderMode();
        });
      });
      if (history.length) {
        btn(content, '清除歷史', function () {
          history = [];
          sSet('os2-dictionary:history', history);
          renderMode();
        });
      }
    }
    function renderMode() {
      searchRow.style.display = (mode === 'word' || mode === 'idiom') ? 'flex' : 'none';
      searchInput.placeholder = mode === 'idiom'
        ? '輸入成語或關鍵字…' : '輸入英文單字（支援模糊搜尋）或中文意思…';
      if (mode === 'quiz') renderQuiz();
      else if (mode === 'flash') renderFlash();
      else if (mode === 'fav') renderFav();
      else renderSearch();
    }
    searchInput.addEventListener('input', renderSearch);
    renderMode();
  }

  function openTranslator(args, win) {
    var root = h('div', ROOT, null, win.body);
    h('div', CARD + 'border-color:#e8a33d;',
      '🌐 翻譯玩具示意：片語庫＋句型＋逐字對譯，僅供旅遊娛樂學習，非專業翻譯。' +
      '未知詞會以 [?詞] 標示。', root);
    var favorites = sGet('os2-translator:favorites', []);
    var history = sGet('os2-translator:history', []);
    if (!Array.isArray(favorites)) favorites = [];
    if (!Array.isArray(history)) history = [];
    var langOptions = LANGS.map(function (l) { return { value: l.id, label: l.label }; });
    var langRow = row(root);
    var fromSelect = selectOf(langRow, langOptions, 'zh', 'flex:1;');
    btn(langRow, '⇄', function () {
      var tmp = fromSelect.value;
      fromSelect.value = toSelect.value;
      toSelect.value = tmp;
      var old = input.value;
      input.value = output.value;
      output.value = old;
    });
    var toSelect = selectOf(langRow, langOptions, 'en', 'flex:1;');
    var input = h('textarea', INPUT + 'width:100%;min-height:70px;resize:vertical;',
      null, root);
    input.placeholder = '輸入中文或英文，例如：我想去台北、謝謝、I like apple';
    var actionRow = row(root);
    var output = h('textarea', INPUT + 'width:100%;min-height:70px;resize:vertical;' +
      'background:rgba(47,111,237,.08);', null, root);
    output.readOnly = true;
    output.placeholder = '翻譯結果';
    var metaBox = h('div', MUTED, '', root);
    function doTranslate() {
      var text = trim(input.value);
      if (!text) { output.value = ''; metaBox.textContent = ''; return; }
      var result = translateToy(text, fromSelect.value, toSelect.value);
      output.value = result.text;
      var how = { phrase: '片語庫命中', pattern: '句型模板', gloss: '逐字對譯',
        same: '同語言', none: '無對應（玩具限制）' }[result.matched] || result.matched;
      metaBox.textContent = '方式：' + how +
        (result.unknown && result.unknown.length
          ? '　未知詞：' + result.unknown.join('、') : '');
      var line = text + ' → ' + result.text;
      if (history[0] !== line) {
        history.unshift(line);
        history = history.slice(0, 30);
        sSet('os2-translator:history', history);
        renderHistory();
      }
    }
    btn(actionRow, '翻譯', doTranslate, BTN_ON);
    btn(actionRow, '🔊 朗讀結果', function () {
      if (!speakText(output.value, toSelect.value)) {
        notify('翻譯玩具', '此裝置不支援語音合成', '🌐');
      }
    });
    btn(actionRow, '📋 複製結果', function () {
      copyText(output.value, function (ok) {
        notify('翻譯玩具', ok ? '已複製到剪貼簿' : '複製失敗，請手動選取', '🌐');
      });
    });
    btn(actionRow, '☆ 收藏', function () {
      var line = trim(input.value) + ' → ' + output.value;
      if (trim(input.value) && favorites.indexOf(line) < 0) {
        favorites.unshift(line);
        favorites = favorites.slice(0, 50);
        sSet('os2-translator:favorites', favorites);
        renderFavorites();
        notify('翻譯玩具', '已加入收藏', '🌐');
      }
    });
    sectionTitle(root, '常用片語庫（點按填入）');
    var catRow = row(root);
    var phraseBox = h('div', 'display:flex;flex-direction:column;gap:4px;', null, root);
    function renderPhrases(catId) {
      phraseBox.innerHTML = '';
      phrasesByCategory(catId).forEach(function (p) {
        var r = row(phraseBox,
          'justify-content:space-between;border-bottom:1px solid rgba(128,128,128,.15);padding:3px 0;');
        h('span', '', p.zh, r);
        h('span', MUTED, p.en + '　' + p.ja + '　' + p.ko, r);
        r.style.cursor = 'pointer';
        r.addEventListener('click', function () {
          fromSelect.value = 'zh';
          input.value = p.zh;
          doTranslate();
        });
      });
    }
    PHRASE_CATEGORIES.forEach(function (cat, i) {
      btn(catRow, cat.label, function () { renderPhrases(cat.id); },
        i === 0 ? BTN_ON : BTN);
    });
    var searchRow = row(root);
    var phraseSearchInput = textInput(searchRow, '搜尋片語（中／英／日／韓）…', '',
      'flex:1;');
    btn(searchRow, '搜尋', function () {
      var found = phraseSearch(phraseSearchInput.value);
      phraseBox.innerHTML = '';
      if (!found.length) h('div', MUTED, '找不到片語。', phraseBox);
      found.slice(0, 40).forEach(function (p) {
        var r = row(phraseBox, 'justify-content:space-between;padding:3px 0;');
        h('span', '', p.zh, r);
        h('span', MUTED, p.en + '　' + p.ja + '　' + p.ko, r);
        r.style.cursor = 'pointer';
        r.addEventListener('click', function () {
          fromSelect.value = 'zh';
          input.value = p.zh;
          doTranslate();
        });
      });
    });
    sectionTitle(root, '收藏');
    var favBox = h('div', '', null, root);
    function renderFavorites() {
      favBox.innerHTML = '';
      if (!favorites.length) h('div', MUTED, '尚無收藏。', favBox);
      favorites.forEach(function (line) {
        h('div', 'padding:3px 0;border-bottom:1px solid rgba(128,128,128,.15);font-size:13px;',
          line, favBox);
      });
    }
    sectionTitle(root, '歷史');
    var histBox = h('div', '', null, root);
    function renderHistory() {
      histBox.innerHTML = '';
      if (!history.length) h('div', MUTED, '尚無歷史。', histBox);
      history.slice(0, 10).forEach(function (line) {
        h('div', 'padding:3px 0;border-bottom:1px solid rgba(128,128,128,.15);font-size:13px;',
          line, histBox);
      });
    }
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) doTranslate();
    });
    renderPhrases('greet');
    renderFavorites();
    renderHistory();
  }

  function openRegex(args, win) {
    var root = h('div', ROOT, null, win.body);
    var patternRow = row(root);
    h('span', 'font-family:monospace;font-size:18px;', '/', patternRow);
    var patternInput = textInput(patternRow, 'pattern，例如 ^09\\d{2}-?\\d{3}-?\\d{3}$',
      (args && args.pattern) || '\\b\\w+@\\w+\\.\\w+\\b',
      'flex:1;min-width:200px;font-family:monospace;');
    h('span', 'font-family:monospace;font-size:18px;', '/', patternRow);
    var flagsInput = textInput(patternRow, 'flags', 'g',
      'width:70px;font-family:monospace;');
    var flagRow = row(root);
    ['g', 'i', 'm', 's', 'u', 'y'].forEach(function (flag) {
      var label = { g: 'g 全域', i: 'i 不分大小寫', m: 'm 多行', s: 's dotAll',
        u: 'u Unicode', y: 'y 黏著' }[flag];
      btn(flagRow, label, function () {
        var flags = flagsInput.value;
        flagsInput.value = flags.indexOf(flag) >= 0
          ? flags.replace(flag, '') : flags + flag;
        render();
      });
    });
    var textInputEl = h('textarea', INPUT + 'width:100%;min-height:90px;resize:vertical;' +
      'font-family:monospace;', null, root);
    textInputEl.value = '聯絡我們：hello@example.com 或 support@kavalan.tw\n' +
      '手機 0912-345-678，日期 2026-12-15';
    var statusBox = h('div', CARD, '', root);
    sectionTitle(root, '比對高亮');
    var highlightBox = h('div', CARD + 'white-space:pre-wrap;word-break:break-all;' +
      'font-family:monospace;min-height:48px;', '', root);
    sectionTitle(root, '比對清單（含群組）');
    var matchBox = h('div', '', null, root);
    sectionTitle(root, '取代預覽（支援 $1、$<name>）');
    var replaceRow = row(root);
    var replaceInput = textInput(replaceRow, '取代字串，例如 [$&]', '[$&]',
      'flex:1;font-family:monospace;');
    var replaceBox = h('div', CARD + 'white-space:pre-wrap;word-break:break-all;' +
      'font-family:monospace;', '', root);
    sectionTitle(root, 'Pattern 解說（逐 token）');
    var explainBox = h('div', '', null, root);
    sectionTitle(root, '常用 Pattern 庫');
    var libraryBox = h('div', 'display:flex;flex-direction:column;gap:4px;', null, root);
    REGEX_LIBRARY.forEach(function (item) {
      var r = row(libraryBox,
        'justify-content:space-between;border-bottom:1px solid rgba(128,128,128,.15);padding:4px 0;');
      var left = h('span', '', null, r);
      h('b', '', item.name + '　', left);
      h('span', MUTED, item.desc, left);
      h('code', 'font-size:12px;word-break:break-all;', '/' + item.pattern + '/' +
        item.flags, r);
      btn(r, '套用', function () {
        patternInput.value = item.pattern;
        flagsInput.value = item.flags || 'g';
        textInputEl.value = item.sample;
        render();
      });
    });
    sectionTitle(root, '速查表');
    var cheatBox = h('div',
      'display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:6px;',
      null, root);
    REGEX_CHEATSHEET.forEach(function (pair) {
      var cell = h('div', CARD + 'padding:7px 9px;', null, cheatBox);
      h('code', 'font-weight:700;', pair[0], cell);
      h('div', MUTED, pair[1], cell);
    });

    function render() {
      var pattern = patternInput.value;
      var flags = flagsInput.value;
      var text = textInputEl.value;
      var result = regexMatches(pattern, flags, text);
      var highlighted = regexHighlight(pattern, flags, text);
      if (result.error) {
        statusBox.textContent = '❌ ' + result.error;
        highlightBox.textContent = text;
        matchBox.innerHTML = '';
        replaceBox.textContent = '';
      } else {
        statusBox.textContent = '✅ 共 ' + result.count + ' 處比對' +
          (result.warnings.length ? '　⚠️ ' + result.warnings.join(' ') : '') +
          (result.truncated ? '（文字已截斷至 20000 字元）' : '');
        highlightBox.innerHTML = highlighted.html;
        matchBox.innerHTML = '';
        if (!result.matches.length) h('div', MUTED, '無比對結果。', matchBox);
        result.matches.slice(0, 100).forEach(function (m, i) {
          var line = '#' + (i + 1) + ' @' + m.index + '「' + m.match + '」';
          if (m.groups.length) {
            line += '　群組：' + m.groups.map(function (g, gi) {
              return '$' + (gi + 1) + '=' + (g == null ? '(無)' : '「' + g + '」');
            }).join(' ');
          }
          var namedKeys = Object.keys(m.named || {});
          if (namedKeys.length) {
            line += '　具名：' + namedKeys.map(function (k) {
              return k + '=「' + m.named[k] + '」';
            }).join(' ');
          }
          h('div', 'padding:3px 0;border-bottom:1px solid rgba(128,128,128,.15);' +
            'font-family:monospace;font-size:13px;word-break:break-all;', line, matchBox);
        });
        var replaced = regexReplace(pattern,
          flags.indexOf('g') >= 0 ? flags : flags + 'g', text, replaceInput.value);
        replaceBox.textContent = replaced.error || replaced.text;
      }
      explainBox.innerHTML = '';
      explainRegex(pattern).forEach(function (tok) {
        var r = row(explainBox, 'padding:2px 0;border-bottom:1px solid rgba(128,128,128,.12);');
        h('code', 'min-width:90px;font-weight:700;', tok.text, r);
        h('span', 'min-width:64px;' + MUTED, tok.type, r);
        h('span', '', tok.desc, r);
      });
    }
    [patternInput, flagsInput, textInputEl, replaceInput].forEach(function (el) {
      el.addEventListener('input', render);
    });
    render();
  }

  function openQr(args, win) {
    var root = h('div', ROOT, null, win.body);
    h('div', MUTED, '真 QR 編碼器：byte 模式、版本 1-10 自動、糾錯 L/M/Q/H、' +
      'Reed-Solomon GF(256)、遮罩評估。中文以 UTF-8 編碼。', root);
    var mode = 'text';
    var tabs = tabBar(root, [
      { id: 'text', label: '文字／網址' }, { id: 'wifi', label: 'Wi-Fi' },
      { id: 'vcard', label: '名片' }, { id: 'sms', label: '簡訊／Email' }
    ], mode, function (id) { mode = id; tabs.setActive(id); renderForm(); });
    var formBox = h('div', 'display:flex;flex-direction:column;gap:8px;', null, root);
    var fields = {};
    function field(parent, label, placeholder, value) {
      var wrap = h('div', '', null, parent);
      h('div', MUTED, label, wrap);
      return textInput(wrap, placeholder, value || '', 'width:100%;');
    }
    function renderForm() {
      formBox.innerHTML = '';
      fields = {};
      if (mode === 'text') {
        fields.text = field(formBox, '內容（網址會自動補 https://）',
          'https://whiskyboss.github.io/', (args && args.text) || '');
        fields.text.addEventListener('input', render);
      } else if (mode === 'wifi') {
        fields.ssid = field(formBox, 'Wi-Fi 名稱 (SSID)', 'MyWiFi', '');
        fields.password = field(formBox, '密碼', 'password', '');
        var secWrap = h('div', '', null, formBox);
        h('div', MUTED, '加密方式', secWrap);
        fields.security = selectOf(secWrap, [
          { value: 'WPA', label: 'WPA/WPA2' }, { value: 'WEP', label: 'WEP' },
          { value: 'nopass', label: '無密碼' }
        ], 'WPA', 'width:100%;');
        [fields.ssid, fields.password].forEach(function (el) {
          el.addEventListener('input', render);
        });
        fields.security.addEventListener('change', render);
      } else if (mode === 'vcard') {
        fields.name = field(formBox, '姓名', '王小明', '');
        fields.org = field(formBox, '公司／組織', 'WhiskyBoss', '');
        fields.phone = field(formBox, '電話', '0912-345-678', '');
        fields.email = field(formBox, 'Email', 'hello@example.com', '');
        fields.url = field(formBox, '網站', 'https://example.com', '');
        Object.keys(fields).forEach(function (k) {
          fields[k].addEventListener('input', render);
        });
      } else {
        fields.number = field(formBox, '手機號碼（簡訊）', '0912345678', '');
        fields.message = field(formBox, '簡訊內容', '你好！', '');
        fields.email = field(formBox, 'Email 地址', 'hello@example.com', '');
        fields.subject = field(formBox, 'Email 主旨', '主旨', '');
        fields.body = field(formBox, 'Email 內容', '內容', '');
        Object.keys(fields).forEach(function (k) {
          fields[k].addEventListener('input', render);
        });
      }
      render();
    }
    function currentPayload() {
      if (mode === 'text') {
        var raw = trim(fields.text.value);
        return /^[\w.-]+\.[a-z]{2,}(\/\S*)?$/i.test(raw)
          ? qrPayloads.url(raw) : raw;
      }
      if (mode === 'wifi') {
        return qrPayloads.wifi(fields.ssid.value, fields.password.value,
          fields.security.value, false);
      }
      if (mode === 'vcard') {
        return qrPayloads.vcard({ name: fields.name.value, org: fields.org.value,
          phone: fields.phone.value, email: fields.email.value,
          url: fields.url.value });
      }
      if (trim(fields.email.value) && !trim(fields.number.value)) {
        return qrPayloads.email(fields.email.value, fields.subject.value,
          fields.body.value);
      }
      return qrPayloads.sms(fields.number.value, fields.message.value);
    }
    var optRow = row(root);
    h('span', '', '糾錯等級', optRow);
    var ecSelect = selectOf(optRow, QR_EC_LEVELS.map(function (l) {
      return { value: l, label: l + ({ L: '（約 7%）', M: '（約 15%）',
        Q: '（約 25%）', H: '（約 30%）' }[l]) };
    }), 'M', '');
    h('span', '', '邊距', optRow);
    var marginInput = numInput(optRow, 4, 'width:56px;');
    h('span', '', 'Logo 文字', optRow);
    var logoInput = textInput(optRow, '選填', '', 'width:80px;');
    var colorRow = row(root);
    h('span', '', '前景', colorRow);
    var darkInput = h('input', '', null, colorRow);
    darkInput.type = 'color'; darkInput.value = '#000000';
    h('span', '', '背景', colorRow);
    var lightInput = h('input', '', null, colorRow);
    lightInput.type = 'color'; lightInput.value = '#ffffff';
    var payloadBox = h('div', MUTED + 'word-break:break-all;font-family:monospace;', '', root);
    var canvasWrap = h('div', 'display:flex;justify-content:center;', null, root);
    var canvas = h('canvas', 'max-width:100%;height:auto;image-rendering:pixelated;' +
      'border:1px solid rgba(128,128,128,.3);border-radius:8px;', null, canvasWrap);
    var infoBox = h('div', CARD, '', root);
    var actionRow = row(root);
    var currentQr = null;
    function render() {
      var payload = currentPayload();
      payloadBox.textContent = '內容：' + (payload || '（空）');
      var encoded = qrEncode(payload || ' ', { ecLevel: ecSelect.value });
      if (encoded.error) {
        currentQr = null;
        infoBox.textContent = '❌ ' + encoded.error;
        var ctx = canvas.getContext && canvas.getContext('2d');
        canvas.width = 200; canvas.height = 200;
        if (ctx) ctx.clearRect(0, 0, 200, 200);
        return;
      }
      currentQr = encoded;
      qrDrawCanvas(canvas, encoded, {
        margin: clamp(Math.round(Number(marginInput.value) || 0), 0, 16),
        scale: 10, dark: darkInput.value, light: lightInput.value,
        logoText: trim(logoInput.value) || null
      });
      infoBox.textContent = '版本 ' + encoded.version + '（' + encoded.size + '×' +
        encoded.size + ' 模組）　糾錯 ' + encoded.ecLevel + '　遮罩 ' + encoded.mask +
        '　資料 ' + encoded.byteLength + ' / ' + encoded.capacity + ' bytes　' +
        '區塊 ' + encoded.numBlocks + '，每塊 ECC ' + encoded.eccPerBlock + ' 碼字' +
        (trim(logoInput.value) ? '　⚠️ Logo 會遮擋中央，建議用 Q/H 等級' : '');
    }
    btn(actionRow, '⬇ 下載 PNG', function () {
      if (!currentQr) return;
      if (canvas.toBlob) {
        canvas.toBlob(function (blob) {
          if (blob) downloadBlob('kavalan-qr.png', blob);
        });
      }
    }, BTN_ON);
    btn(actionRow, '⬇ 下載 SVG', function () {
      if (!currentQr) return;
      downloadText('kavalan-qr.svg', qrToSvg(currentQr, {
        margin: clamp(Math.round(Number(marginInput.value) || 0), 0, 16),
        dark: darkInput.value, light: lightInput.value,
        logoText: trim(logoInput.value) || null
      }), 'image/svg+xml');
    });
    btn(actionRow, '💾 存 SVG 到檔案系統', function () {
      if (!currentQr) return;
      ensureDir('/home/user/documents');
      var ok = fsWrite('/home/user/documents/kavalan-qr.svg', qrToSvg(currentQr, {
        margin: 4, dark: darkInput.value, light: lightInput.value
      }));
      notify('QR 產生器', ok ? '已存到 /home/user/documents/kavalan-qr.svg'
        : '檔案系統不可用', '🔳');
    });
    [ecSelect].forEach(function (el) { el.addEventListener('change', render); });
    [marginInput, logoInput].forEach(function (el) {
      el.addEventListener('input', render);
    });
    [darkInput, lightInput].forEach(function (el) {
      el.addEventListener('input', render);
    });
    renderForm();
  }

  function openPalette(args, win) {
    var root = h('div', ROOT, null, win.body);
    var saved = sGet('os2-palette:saved', []);
    if (!Array.isArray(saved)) saved = [];
    var state = {
      base: (args && normalizeHex(args.color)) || '#2f6fed',
      harmonyType: 'triadic',
      colors: []
    };
    state.colors = harmonyPalette(state.base, state.harmonyType);
    var baseRow = row(root);
    h('span', '', '主色', baseRow);
    var colorInput = h('input', '', null, baseRow);
    colorInput.type = 'color';
    colorInput.value = state.base;
    var hexInput = textInput(baseRow, '#rrggbb', state.base, 'width:110px;font-family:monospace;');
    var harmonySelect = selectOf(baseRow, HARMONY_TYPES.map(function (t) {
      return { value: t.id, label: t.label };
    }).concat([
      { value: 'monochromatic', label: '單色系' },
      { value: 'shades', label: '暗色階' },
      { value: 'tints', label: '亮色階' },
      { value: 'tones', label: '色調階' }
    ]), state.harmonyType, '');
    btn(baseRow, '🎲 隨機配色', function () {
      var generated = generatePalette('palette:' + Date.now() + ':' + Math.random());
      state.base = generated.base;
      state.harmonyType = generated.type;
      state.colors = generated.colors;
      colorInput.value = state.base;
      hexInput.value = state.base;
      harmonySelect.value = state.harmonyType;
      render();
    });
    var swatchBox = h('div',
      'display:grid;grid-template-columns:repeat(auto-fit,minmax(96px,1fr));gap:8px;',
      null, root);
    var infoBox = h('div', CARD, '', root);
    sectionTitle(root, '色覺模擬（色盲）');
    var cvdBox = h('div',
      'display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;',
      null, root);
    sectionTitle(root, '對比檢查（WCAG）');
    var contrastRow = row(root);
    h('span', '', '前景', contrastRow);
    var fgInput = h('input', '', null, contrastRow);
    fgInput.type = 'color'; fgInput.value = '#ffffff';
    h('span', '', '背景', contrastRow);
    var bgInput = h('input', '', null, contrastRow);
    bgInput.type = 'color'; bgInput.value = state.base;
    var contrastBox = h('div', CARD, '', root);
    sectionTitle(root, '漸層產生器');
    var gradientCanvas = h('canvas', 'width:100%;height:90px;border-radius:10px;' +
      'border:1px solid rgba(128,128,128,.3);', null, root);
    var gradientRow = row(root);
    h('span', '', '角度', gradientRow);
    var angleInput = numInput(gradientRow, 90, 'width:70px;');
    var gradientCssBox = h('div', MUTED + 'font-family:monospace;word-break:break-all;', '', root);
    btn(gradientRow, '📋 複製 CSS', function () {
      copyText('background: ' + gradientCss(state.colors, Number(angleInput.value)) + ';',
        function (ok) {
          notify('色彩工作室', ok ? '已複製漸層 CSS' : '複製失敗', '🌈');
        });
    });
    sectionTitle(root, '從圖片萃取（中位切分量化）');
    h('div', MUTED, '以目前配色產生漸層圖，再用 median-cut 萃取主色；' +
      '也可上傳圖片在本機分析（不上傳伺服器）。', root);
    var extractRow = row(root);
    var extractCount = numInput(extractRow, 5, 'width:60px;');
    var extractBox = h('div',
      'display:grid;grid-template-columns:repeat(auto-fit,minmax(96px,1fr));gap:8px;',
      null, root);
    var fileInput = h('input', '', null, extractRow);
    fileInput.type = 'file';
    fileInput.accept = 'image/*';
    sectionTitle(root, '儲存／匯出');
    var saveRow = row(root);
    var paletteName = textInput(saveRow, '配色名稱', '我的配色', 'flex:1;min-width:120px;');
    btn(saveRow, '💾 儲存配色', function () {
      saved.unshift({ name: trim(paletteName.value) || '未命名',
        colors: state.colors.slice(), base: state.base, type: state.harmonyType });
      saved = saved.slice(0, 30);
      sSet('os2-palette:saved', saved);
      renderSaved();
      notify('色彩工作室', '配色已儲存', '🌈');
    }, BTN_ON);
    btn(saveRow, '匯出 JSON', function () {
      downloadText('palette.json', paletteToJson(state.colors, paletteName.value),
        'application/json');
    });
    btn(saveRow, '匯出 CSS 變數', function () {
      downloadText('palette.css', paletteToCssVars(state.colors, 'color'), 'text/css');
    });
    btn(saveRow, '存到檔案系統', function () {
      ensureDir('/home/user/documents');
      var ok1 = fsWrite('/home/user/documents/palette.json',
        paletteToJson(state.colors, paletteName.value));
      var ok2 = fsWrite('/home/user/documents/palette.css',
        paletteToCssVars(state.colors, 'color'));
      notify('色彩工作室', ok1 && ok2
        ? '已存 palette.json / palette.css 到 /home/user/documents'
        : '檔案系統不可用', '🌈');
    });
    var savedBox = h('div', 'display:flex;flex-direction:column;gap:6px;', null, root);

    function swatch(parent, hex, sub) {
      var cell = h('div', 'border-radius:10px;padding:10px;min-height:74px;cursor:pointer;' +
        'background:' + hex + ';color:' + bestTextOn(hex) + ';', null, parent);
      h('div', 'font-weight:800;font-family:monospace;', hex, cell);
      var named = nearestNamedColor(hex);
      h('div', 'font-size:12px;opacity:.9;',
        (named ? named.zh + ' ' + named.name : '') + (sub ? '　' + sub : ''), cell);
      cell.title = '點按複製色碼';
      cell.addEventListener('click', function () {
        copyText(hex, function (ok) {
          notify('色彩工作室', ok ? '已複製 ' + hex : hex, '🌈');
        });
      });
      return cell;
    }
    function renderExtract(pixels) {
      extractBox.innerHTML = '';
      medianCut(pixels, Number(extractCount.value) || 5).forEach(function (item) {
        swatch(extractBox, item.hex, Math.round(item.proportion * 100) + '%');
      });
    }
    function renderSaved() {
      savedBox.innerHTML = '';
      if (!saved.length) h('div', MUTED, '尚無儲存的配色。', savedBox);
      saved.forEach(function (item, idx) {
        var r = row(savedBox, 'justify-content:space-between;');
        var strip = h('div', 'display:flex;gap:2px;flex:1;', null, r);
        h('span', 'min-width:90px;', item.name, strip);
        (item.colors || []).forEach(function (c) {
          h('span', 'display:inline-block;width:26px;height:22px;border-radius:4px;' +
            'background:' + c + ';', null, strip);
        });
        btn(r, '套用', function () {
          state.colors = item.colors.slice();
          state.base = item.base || item.colors[0];
          colorInput.value = state.base;
          hexInput.value = state.base;
          bgInput.value = state.base;
          render(false);
        });
        btn(r, '刪除', function () {
          saved.splice(idx, 1);
          sSet('os2-palette:saved', saved);
          renderSaved();
        });
      });
    }
    function render(regenerate) {
      if (regenerate !== false) {
        state.colors = harmonyPalette(state.base, state.harmonyType);
      }
      swatchBox.innerHTML = '';
      state.colors.forEach(function (hex) { swatch(swatchBox, hex); });
      var info = colorInfo(state.base);
      var named = nearestNamedColor(state.base);
      infoBox.innerHTML = info
        ? '主色 <b>' + esc(info.hex) + '</b>　' + esc(info.cssRgb) + '　' +
          esc(info.cssHsl) + '　Lab(' + info.lab.l + ', ' + info.lab.a + ', ' +
          info.lab.b + ')　最接近的顏色名：' +
          esc(named.zh + ' ' + named.name + ' ' + named.hex) +
          '（ΔE ' + named.distance + '）'
        : '顏色格式錯誤';
      cvdBox.innerHTML = '';
      Object.keys(CVD_MATRICES).forEach(function (type) {
        var wrap = h('div', '', null, cvdBox);
        h('div', MUTED, CVD_MATRICES[type].label, wrap);
        var strip = h('div', 'display:flex;height:34px;border-radius:8px;overflow:hidden;',
          null, wrap);
        state.colors.forEach(function (hex) {
          h('div', 'flex:1;background:' + simulateCvd(hex, type) + ';', null, strip);
        });
      });
      var ratio = contrastRatio(fgInput.value, bgInput.value);
      var grade = contrastGrade(ratio);
      contrastBox.innerHTML = '';
      var preview = h('div', 'border-radius:8px;padding:12px;background:' + bgInput.value +
        ';color:' + fgInput.value + ';', '範例文字 Aa 中文 123', contrastBox);
      void preview;
      h('div', 'margin-top:6px;', '對比度 ' + grade.ratio + ' : 1　等級 ' + grade.label +
        '　AA 一般文字 ' + (grade.aaNormal ? '✅' : '❌') +
        '　AA 大字 ' + (grade.aaLarge ? '✅' : '❌') +
        '　AAA 一般文字 ' + (grade.aaaNormal ? '✅' : '❌'), contrastBox);
      var css = gradientCss(state.colors, Number(angleInput.value) || 90);
      gradientCssBox.textContent = 'background: ' + css + ';';
      var ctx = gradientCanvas.getContext && gradientCanvas.getContext('2d');
      if (!ctx) { renderExtract(gradientPixels(state.colors, 120, 40)); return; }
      var w = gradientCanvas.width = gradientCanvas.clientWidth || 640;
      var hh = gradientCanvas.height = 90;
      var angle = (Number(angleInput.value) || 90) * Math.PI / 180;
      var grad = ctx.createLinearGradient(
        w / 2 - Math.cos(angle) * w / 2, hh / 2 - Math.sin(angle) * hh / 2,
        w / 2 + Math.cos(angle) * w / 2, hh / 2 + Math.sin(angle) * hh / 2);
      state.colors.forEach(function (hex, i) {
        grad.addColorStop(state.colors.length <= 1 ? 0 : i / (state.colors.length - 1), hex);
      });
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, hh);
      renderExtract(gradientPixels(state.colors, 120, 40));
    }
    colorInput.addEventListener('input', function () {
      state.base = colorInput.value;
      hexInput.value = state.base;
      bgInput.value = state.base;
      render();
    });
    hexInput.addEventListener('change', function () {
      var normalized = normalizeHex(hexInput.value);
      if (normalized) {
        state.base = normalized;
        colorInput.value = normalized;
        bgInput.value = normalized;
        render();
      } else {
        notify('色彩工作室', '色碼格式錯誤，請用 #rrggbb', '🌈');
      }
    });
    harmonySelect.addEventListener('change', function () {
      state.harmonyType = harmonySelect.value;
      render();
    });
    [fgInput, bgInput, angleInput].forEach(function (el) {
      el.addEventListener('input', function () { render(false); });
    });
    extractCount.addEventListener('input', function () { render(false); });
    fileInput.addEventListener('change', function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        try {
          var scale = Math.min(1, 160 / Math.max(img.width, img.height));
          var w = Math.max(1, Math.round(img.width * scale));
          var hh = Math.max(1, Math.round(img.height * scale));
          var off = document.createElement('canvas');
          off.width = w; off.height = hh;
          var ctx = off.getContext('2d');
          ctx.drawImage(img, 0, 0, w, hh);
          var data = ctx.getImageData(0, 0, w, hh);
          renderExtract(pixelsFromRgba(data.data, w, hh, 2));
        } catch (e) {
          notify('色彩工作室', '圖片讀取失敗', '🌈');
        }
        URL.revokeObjectURL(url);
      };
      img.src = url;
    });
    renderSaved();
    render();
  }

  /* ================================================================ */
  /* Export + app registration (guarded for headless loading)         */
  /* ================================================================ */

  KOS.os2 = KOS.os2 || {};
  KOS.os2.appsC = {
    version: '1.0.0',
    converter: converter,
    currency: currency,
    dictionary: dictionary,
    translator: translator,
    regexTool: regexTool,
    qr: qr,
    palette: palette,
    helpers: {
      clamp: clamp, esc: esc, hashStr: hashStr, rngFrom: rngFrom,
      levenshtein: levenshtein, dateKey: dateKey
    },
    apps: [
      { id: 'os2-converter', name: '單位換算 Pro', icon: '📐', category: '工具' },
      { id: 'os2-currency', name: '匯率換算', icon: '💱', category: '工具' },
      { id: 'os2-dictionary', name: '字典', icon: '📖', category: '教育' },
      { id: 'os2-translator', name: '翻譯玩具', icon: '🌐', category: '教育' },
      { id: 'os2-regex', name: 'Regex 測試器', icon: '🔤', category: '開發' },
      { id: 'os2-qr', name: 'QR 產生器', icon: '🔳', category: '工具' },
      { id: 'os2-palette', name: '色彩工作室', icon: '🌈', category: '設計' }
    ]
  };

  if (KOS.registerApp) {
    KOS.registerApp({ id: 'os2-converter', name: '單位換算 Pro', icon: '📐',
      category: '工具', width: 720, height: 640, open: openConverter });
    KOS.registerApp({ id: 'os2-currency', name: '匯率換算', icon: '💱',
      category: '工具', width: 760, height: 680, open: openCurrency });
    KOS.registerApp({ id: 'os2-dictionary', name: '字典', icon: '📖',
      category: '教育', width: 700, height: 640, open: openDictionary });
    KOS.registerApp({ id: 'os2-translator', name: '翻譯玩具', icon: '🌐',
      category: '教育', width: 720, height: 680, open: openTranslator });
    KOS.registerApp({ id: 'os2-regex', name: 'Regex 測試器', icon: '🔤',
      category: '開發', width: 760, height: 680, open: openRegex });
    KOS.registerApp({ id: 'os2-qr', name: 'QR 產生器', icon: '🔳',
      category: '工具', width: 640, height: 720, open: openQr });
    KOS.registerApp({ id: 'os2-palette', name: '色彩工作室', icon: '🌈',
      category: '設計', width: 780, height: 700, open: openPalette });
  }
})();
