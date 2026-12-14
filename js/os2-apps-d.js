/* WhiskyBoss Everything — os2-apps-d.js
   Ten OS 2.0 apps: photos, video, podcast, maps, weather, stocks,
   news, ebook, vault, whiteboard. Simulated data is labelled 示意.
   Plain script, no modules, no external dependencies.
   Safe to load in Node without a DOM (registrations are guarded).
   Pure logic is exposed as KOS.os2.appsD for headless tests. */
var KOS = globalThis.KOS || (globalThis.KOS = {});

(function () {
  'use strict';

  /* ================= shared helpers ================= */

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
      .replace(/"/g, '&quot;');
  }
  function trim(s) { return String(s == null ? '' : s).replace(/^\s+|\s+$/g, ''); }
  function round1(v) { return Math.round(v * 10) / 10; }
  function round2(v) { return Math.round(v * 100) / 100; }
  function fmtInt(n) {
    n = Math.round(Number(n) || 0);
    var neg = n < 0;
    var s = String(Math.abs(n));
    var out = '';
    while (s.length > 3) { out = ',' + s.slice(-3) + out; s = s.slice(0, -3); }
    return (neg ? '-' : '') + s + out;
  }
  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var hh = Math.floor(sec / 3600);
    var mm = Math.floor((sec % 3600) / 60);
    var ss = sec % 60;
    if (hh > 0) return hh + ':' + pad2(mm) + ':' + pad2(ss);
    return mm + ':' + pad2(ss);
  }
  function fmtDate(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    return d.getFullYear() + '/' + pad2(d.getMonth() + 1) + '/' + pad2(d.getDate());
  }
  function todayKey(offsetDays) {
    var d = new Date();
    d.setDate(d.getDate() + (offsetDays || 0));
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function weekdayZh(dateKey) {
    var parts = String(dateKey).split('-');
    if (parts.length !== 3) return '';
    var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    return '日一二三四五六'.charAt(d.getDay());
  }

  /* Deterministic string hash (FNV-1a) + mulberry32 PRNG. Every seeded
     generator in this file funnels through these two functions so the
     same seed always yields the same 示意 data. */
  function hashStr(str) {
    var hsh = 0x811c9dc5;
    var s = String(str == null ? '' : str);
    for (var i = 0; i < s.length; i++) {
      hsh ^= s.charCodeAt(i);
      hsh = Math.imul(hsh, 0x01000193);
    }
    return hsh >>> 0;
  }
  function rngFrom(seed) {
    var a = (typeof seed === 'number' ? seed >>> 0 : hashStr(seed)) || 1;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function rngRange(rng, lo, hi) { return lo + rng() * (hi - lo); }
  function rngInt(rng, lo, hi) { return lo + Math.floor(rng() * (hi - lo + 1)); }
  function rngPick(rng, arr) { return arr[Math.floor(rng() * arr.length) % arr.length]; }
  function rngGauss(rng) {
    var u = Math.max(1e-9, rng());
    var v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  function shuffleSeeded(arr, seed) {
    var rng = rngFrom(seed);
    var out = arr.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  }

  /* Defensive wrappers around contracts owned by other teams. */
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
  function emit(name, data) {
    try { if (KOS.bus && KOS.bus.emit) KOS.bus.emit(name, data); } catch (e) { /* ignore */ }
  }
  function openApp(id, args) {
    try { if (KOS.openApp) return KOS.openApp(id, args || {}); } catch (e) { /* ignore */ }
    return null;
  }
  function inBrowser() {
    return typeof document !== 'undefined' && !!document && !!document.createElement;
  }
  function fsExists(path) {
    try { return !!(KOS.fs && KOS.fs.exists && KOS.fs.exists(path)); }
    catch (e) { return false; }
  }
  function fsRead(path) {
    try { if (KOS.fs && KOS.fs.read) return KOS.fs.read(path); } catch (e) { /* ignore */ }
    return null;
  }
  function fsWrite(path, content) {
    try {
      if (KOS.fs && KOS.fs.write) { KOS.fs.write(path, content); return true; }
    } catch (e) { /* ignore */ }
    return false;
  }
  function fsList(path) {
    try { return (KOS.fs && KOS.fs.list && KOS.fs.list(path)) || []; }
    catch (e) { return []; }
  }
  function ensureDir(path) {
    if (!KOS.fs || !KOS.fs.mkdir) return;
    var parts = String(path).split('/').filter(Boolean);
    var cur = '';
    for (var i = 0; i < parts.length; i++) {
      cur += '/' + parts[i];
      if (!fsExists(cur)) { try { KOS.fs.mkdir(cur); } catch (e) { /* race */ } }
    }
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
      setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } }, 800);
      return true;
    } catch (e) { return false; }
  }
  function downloadCanvasPng(canvas, filename) {
    if (!canvas || !canvas.toBlob) return false;
    try {
      canvas.toBlob(function (blob) {
        if (!blob) return;
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } }, 800);
      }, 'image/png');
      return true;
    } catch (e) { return false; }
  }
  function copyText(text, onDone) {
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        if (onDone) onDone(true);
      } catch (e) { if (onDone) onDone(false); }
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () {
          if (onDone) onDone(true);
        }, fallback);
        return;
      }
    } catch (e) { /* fall through */ }
    fallback();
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
  var BANNER = 'padding:6px 10px;font-size:12px;background:rgba(240,180,40,.16);' +
    'border-bottom:1px solid rgba(240,180,40,.45);flex:0 0 auto;';

  function btn(label, parent, onClick, title) {
    var b = h('button', BTN, label, parent);
    b.type = 'button';
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function sep(parent) {
    return h('span', 'width:1px;height:20px;background:rgba(128,128,128,.4);margin:0 2px;', null, parent);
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
  function searchBox(parent, placeholder, onInput, width) {
    var inp = h('input', INPUT + 'width:' + (width || 170) + 'px;', null, parent);
    inp.type = 'search';
    inp.placeholder = placeholder || '搜尋…';
    inp.addEventListener('input', function () { onInput(inp.value); });
    return inp;
  }
  function selectBox(parent, options, value, onChange) {
    var sel = h('select', INPUT, null, parent);
    options.forEach(function (o) {
      var opt = h('option', null, o.label, sel);
      opt.value = o.value;
      if (String(o.value) === String(value)) opt.selected = true;
    });
    sel.addEventListener('change', function () { onChange(sel.value); });
    return sel;
  }
  function sliderRow(parent, label, min, max, value, onInput, fmt) {
    var row = h('div', 'display:flex;align-items:center;gap:6px;font-size:12px;margin:3px 0;', null, parent);
    h('span', 'width:64px;flex:0 0 auto;opacity:.85;', label, row);
    var inp = h('input', 'flex:1;min-width:60px;', null, row);
    inp.type = 'range';
    inp.min = min; inp.max = max; inp.value = value;
    var val = h('span', 'width:44px;text-align:right;flex:0 0 auto;', fmt ? fmt(value) : String(value), row);
    inp.addEventListener('input', function () {
      var v = Number(inp.value);
      val.textContent = fmt ? fmt(v) : String(v);
      onInput(v);
    });
    return { input: inp, valueEl: val,
      set: function (v) { inp.value = v; val.textContent = fmt ? fmt(v) : String(v); } };
  }
  function checkRow(parent, label, checked, onChange) {
    var lab = h('label', 'display:flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;margin:3px 0;', null, parent);
    var inp = h('input', null, null, lab);
    inp.type = 'checkbox';
    inp.checked = !!checked;
    h('span', null, label, lab);
    inp.addEventListener('change', function () { onChange(inp.checked); });
    return inp;
  }
  function emptyNote(parent, text) {
    return h('div', 'padding:22px;text-align:center;opacity:.65;font-size:13px;', text, parent);
  }
  function canvasEl(parent, w, hh, style) {
    var c = h('canvas', style || 'display:block;max-width:100%;', null, parent);
    c.width = w; c.height = hh;
    return c;
  }
  function fitCanvasToParent(canvas, parent, maxH) {
    var w = Math.max(280, (parent && parent.clientWidth) || 640);
    var hh = Math.max(200, Math.min(maxH || 480, Math.round(w * 0.62)));
    if (canvas.width !== w || canvas.height !== hh) {
      canvas.width = w;
      canvas.height = hh;
    }
    return { w: w, h: hh };
  }

  /* ================= 1. photos: pixel logic ================= */
  /* Images are plain {data:Uint8ClampedArray-like, width, height} so the
     filters run headlessly; the UI wraps them in ImageData. */

  function makeImage(w, hh, fill) {
    var data = new Uint8ClampedArray(w * hh * 4);
    var f = fill || [0, 0, 0, 255];
    for (var i = 0; i < data.length; i += 4) {
      data[i] = f[0]; data[i + 1] = f[1]; data[i + 2] = f[2]; data[i + 3] = f[3];
    }
    return { data: data, width: w, height: hh };
  }
  function cloneImage(img) {
    return { data: new Uint8ClampedArray(img.data), width: img.width, height: img.height };
  }
  function eachPixel(img, fn) {
    var out = cloneImage(img);
    var d = out.data;
    for (var i = 0; i < d.length; i += 4) {
      var px = fn(d[i], d[i + 1], d[i + 2], d[i + 3], (i / 4) % img.width, Math.floor(i / 4 / img.width));
      d[i] = px[0]; d[i + 1] = px[1]; d[i + 2] = px[2];
      if (px.length > 3) d[i + 3] = px[3];
    }
    return out;
  }
  function filterBrightness(img, amount) {
    var a = clamp(amount, -255, 255);
    return eachPixel(img, function (r, g, b) { return [r + a, g + a, b + a]; });
  }
  function filterContrast(img, factor) {
    var f = clamp(factor, 0, 4);
    return eachPixel(img, function (r, g, b) {
      return [(r - 128) * f + 128, (g - 128) * f + 128, (b - 128) * f + 128];
    });
  }
  function filterSaturation(img, factor) {
    var f = clamp(factor, 0, 4);
    return eachPixel(img, function (r, g, b) {
      var gray = 0.299 * r + 0.587 * g + 0.114 * b;
      return [gray + (r - gray) * f, gray + (g - gray) * f, gray + (b - gray) * f];
    });
  }
  function filterGrayscale(img) {
    return eachPixel(img, function (r, g, b) {
      var gray = 0.299 * r + 0.587 * g + 0.114 * b;
      return [gray, gray, gray];
    });
  }
  function filterSepia(img) {
    return eachPixel(img, function (r, g, b) {
      return [
        0.393 * r + 0.769 * g + 0.189 * b,
        0.349 * r + 0.686 * g + 0.168 * b,
        0.272 * r + 0.534 * g + 0.131 * b
      ];
    });
  }
  function filterInvert(img) {
    return eachPixel(img, function (r, g, b) { return [255 - r, 255 - g, 255 - b]; });
  }
  function filterTemperature(img, amount) {
    var a = clamp(amount, -100, 100);
    return eachPixel(img, function (r, g, b) {
      return [r + a * 0.6, g + a * 0.15, b - a * 0.6];
    });
  }
  function filterGamma(img, gamma) {
    var g = clamp(gamma, 0.2, 3);
    var lut = new Uint8ClampedArray(256);
    for (var i = 0; i < 256; i++) lut[i] = 255 * Math.pow(i / 255, g);
    return eachPixel(img, function (r, gg, b) { return [lut[r], lut[gg], lut[b]]; });
  }
  function filterPosterize(img, levels) {
    var lv = Math.max(2, Math.min(16, Math.floor(levels) || 4));
    var step = 255 / (lv - 1);
    return eachPixel(img, function (r, g, b) {
      return [Math.round(r / step) * step, Math.round(g / step) * step, Math.round(b / step) * step];
    });
  }
  function filterThreshold(img, level) {
    var t = clamp(level == null ? 128 : level, 0, 255);
    return eachPixel(img, function (r, g, b) {
      var gray = 0.299 * r + 0.587 * g + 0.114 * b;
      var v = gray >= t ? 255 : 0;
      return [v, v, v];
    });
  }
  function convolve(img, kernel, divisor, offset) {
    var w = img.width, hh = img.height;
    var src = img.data;
    var out = makeImage(w, hh);
    var dst = out.data;
    var div = divisor || kernel.reduce(function (a, b) { return a + b; }, 0) || 1;
    var off = offset || 0;
    for (var y = 0; y < hh; y++) {
      for (var x = 0; x < w; x++) {
        var r = 0, g = 0, b = 0;
        for (var ky = -1; ky <= 1; ky++) {
          for (var kx = -1; kx <= 1; kx++) {
            var sx = clamp(x + kx, 0, w - 1);
            var sy = clamp(y + ky, 0, hh - 1);
            var si = (sy * w + sx) * 4;
            var kv = kernel[(ky + 1) * 3 + (kx + 1)];
            r += src[si] * kv;
            g += src[si + 1] * kv;
            b += src[si + 2] * kv;
          }
        }
        var di = (y * w + x) * 4;
        dst[di] = r / div + off;
        dst[di + 1] = g / div + off;
        dst[di + 2] = b / div + off;
        dst[di + 3] = src[di + 3];
      }
    }
    return out;
  }
  function filterSharpen(img, amount) {
    var a = clamp(amount == null ? 1 : amount, 0, 3);
    return convolve(img, [0, -a, 0, -a, 1 + 4 * a, -a, 0, -a, 0], 1, 0);
  }
  function filterEdge(img) {
    return convolve(img, [-1, -1, -1, -1, 8, -1, -1, -1, -1], 1, 0);
  }
  function filterEmboss(img) {
    return convolve(img, [-2, -1, 0, -1, 1, 1, 0, 1, 2], 1, 128);
  }
  function filterBlurBox(img, radius) {
    var rad = Math.max(1, Math.min(8, Math.floor(radius) || 1));
    var w = img.width, hh = img.height;
    var tmp = makeImage(w, hh);
    var out = makeImage(w, hh);
    var x, y, k, c, sum, count, idx;
    for (y = 0; y < hh; y++) {
      for (x = 0; x < w; x++) {
        for (c = 0; c < 3; c++) {
          sum = 0; count = 0;
          for (k = -rad; k <= rad; k++) {
            idx = (y * w + clamp(x + k, 0, w - 1)) * 4 + c;
            sum += img.data[idx]; count++;
          }
          tmp.data[(y * w + x) * 4 + c] = sum / count;
        }
        tmp.data[(y * w + x) * 4 + 3] = img.data[(y * w + x) * 4 + 3];
      }
    }
    for (y = 0; y < hh; y++) {
      for (x = 0; x < w; x++) {
        for (c = 0; c < 3; c++) {
          sum = 0; count = 0;
          for (k = -rad; k <= rad; k++) {
            idx = (clamp(y + k, 0, hh - 1) * w + x) * 4 + c;
            sum += tmp.data[idx]; count++;
          }
          out.data[(y * w + x) * 4 + c] = sum / count;
        }
        out.data[(y * w + x) * 4 + 3] = tmp.data[(y * w + x) * 4 + 3];
      }
    }
    return out;
  }
  function filterVignette(img, strength) {
    var s = clamp(strength == null ? 0.55 : strength, 0, 1);
    var cx = img.width / 2, cy = img.height / 2;
    var maxD = Math.sqrt(cx * cx + cy * cy) || 1;
    return eachPixel(img, function (r, g, b, a, x, y) {
      var d = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy)) / maxD;
      var f = 1 - s * d * d;
      return [r * f, g * f, b * f];
    });
  }
  var PHOTO_FILTERS = {
    brightness: { label: '亮度', apply: function (img, v) { return filterBrightness(img, v); } },
    contrast: { label: '對比', apply: function (img, v) { return filterContrast(img, v); } },
    saturation: { label: '飽和度', apply: function (img, v) { return filterSaturation(img, v); } },
    temperature: { label: '色溫', apply: function (img, v) { return filterTemperature(img, v); } },
    gamma: { label: 'Gamma', apply: function (img, v) { return filterGamma(img, v); } },
    grayscale: { label: '黑白', apply: function (img) { return filterGrayscale(img); } },
    sepia: { label: '復古棕褐', apply: function (img) { return filterSepia(img); } },
    invert: { label: '負片', apply: function (img) { return filterInvert(img); } },
    blur: { label: '模糊', apply: function (img, v) { return filterBlurBox(img, v || 2); } },
    sharpen: { label: '銳化', apply: function (img, v) { return filterSharpen(img, v == null ? 1 : v); } },
    edge: { label: '邊緣偵測', apply: function (img) { return filterEdge(img); } },
    emboss: { label: '浮雕', apply: function (img) { return filterEmboss(img); } },
    posterize: { label: '色調分離', apply: function (img, v) { return filterPosterize(img, v || 4); } },
    vignette: { label: '暗角', apply: function (img, v) { return filterVignette(img, v); } }
  };
  function defaultEditParams() {
    return { brightness: 0, contrast: 1, saturation: 1, temperature: 0,
      gamma: 1, preset: 'none', rotate: 0, flipH: false, flipV: false };
  }
  function applyEditParams(img, params) {
    var p = Object.assign(defaultEditParams(), params || {});
    var out = cloneImage(img);
    if (p.preset && PHOTO_FILTERS[p.preset] &&
        ['grayscale', 'sepia', 'invert', 'edge', 'emboss'].indexOf(p.preset) >= 0) {
      out = PHOTO_FILTERS[p.preset].apply(out);
    }
    if (p.brightness) out = filterBrightness(out, p.brightness);
    if (p.contrast !== 1) out = filterContrast(out, p.contrast);
    if (p.saturation !== 1) out = filterSaturation(out, p.saturation);
    if (p.temperature) out = filterTemperature(out, p.temperature);
    if (p.gamma !== 1) out = filterGamma(out, p.gamma);
    if (p.flipH) out = flipImage(out, true, false);
    if (p.flipV) out = flipImage(out, false, true);
    var rot = ((p.rotate % 360) + 360) % 360;
    while (rot >= 90) { out = rotate90(out); rot -= 90; }
    return out;
  }
  function flipImage(img, flipH, flipV) {
    var w = img.width, hh = img.height;
    var out = makeImage(w, hh);
    for (var y = 0; y < hh; y++) {
      for (var x = 0; x < w; x++) {
        var sx = flipH ? w - 1 - x : x;
        var sy = flipV ? hh - 1 - y : y;
        var si = (sy * w + sx) * 4;
        var di = (y * w + x) * 4;
        out.data[di] = img.data[si];
        out.data[di + 1] = img.data[si + 1];
        out.data[di + 2] = img.data[si + 2];
        out.data[di + 3] = img.data[si + 3];
      }
    }
    return out;
  }
  function rotate90(img) {
    var w = img.width, hh = img.height;
    var out = makeImage(hh, w);
    for (var y = 0; y < hh; y++) {
      for (var x = 0; x < w; x++) {
        var si = (y * w + x) * 4;
        var dx = hh - 1 - y;
        var dy = x;
        var di = (dy * hh + dx) * 4;
        out.data[di] = img.data[si];
        out.data[di + 1] = img.data[si + 1];
        out.data[di + 2] = img.data[si + 2];
        out.data[di + 3] = img.data[si + 3];
      }
    }
    return out;
  }
  function histogram(img) {
    var r = new Array(256).fill(0);
    var g = new Array(256).fill(0);
    var b = new Array(256).fill(0);
    var lum = new Array(256).fill(0);
    var d = img.data;
    for (var i = 0; i < d.length; i += 4) {
      r[d[i]]++; g[d[i + 1]]++; b[d[i + 2]]++;
      lum[Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2])]++;
    }
    var total = img.width * img.height;
    var sum = 0;
    for (var k = 0; k < 256; k++) sum += lum[k] * k;
    return { r: r, g: g, b: b, lum: lum, total: total,
      meanLum: total ? sum / total : 0,
      maxBin: Math.max.apply(null, lum) };
  }
  function imageStats(img) {
    var hist = histogram(img);
    var clippedLow = 0, clippedHigh = 0;
    for (var i = 0; i < 6; i++) clippedLow += hist.lum[i];
    for (var j = 250; j < 256; j++) clippedHigh += hist.lum[j];
    return {
      meanLum: round1(hist.meanLum),
      shadowClipPct: hist.total ? round1(clippedLow / hist.total * 100) : 0,
      highlightClipPct: hist.total ? round1(clippedHigh / hist.total * 100) : 0,
      exposureHint: hist.meanLum < 70 ? '偏暗，可提高亮度' :
        (hist.meanLum > 190 ? '偏亮，可降低亮度' : '曝光大致均衡')
    };
  }

  /* Procedural photo scenes: seeded parameters, drawn on canvas in UI. */
  var SCENE_TYPES = [
    { id: 'mountain', label: '山景', album: '風景' },
    { id: 'beach', label: '海邊', album: '風景' },
    { id: 'city', label: '城市', album: '城市' },
    { id: 'flowers', label: '花田', album: '自然' },
    { id: 'stars', label: '星空', album: '夜空' },
    { id: 'forest', label: '森林', album: '自然' }
  ];
  var SCENE_PLACES = ['合歡山', '墾丁', '淡水', '阿里山', '太魯閣', '日月潭', '蘭嶼',
    '九份', '陽明山', '清境', '台東海岸', '高雄港', '台南老街', '花蓮溪谷', '澎湖', '雪山'];
  var SCENE_MOODS = ['清晨', '黃昏', '雨後', '薄霧', '晴空', '晚霞', '月夜', '微風'];
  function sceneParams(seed) {
    var rng = rngFrom('scene:' + seed);
    var type = SCENE_TYPES[Math.floor(rng() * SCENE_TYPES.length) % SCENE_TYPES.length];
    return {
      seed: seed,
      type: type.id,
      typeLabel: type.label,
      album: type.album,
      place: rngPick(rng, SCENE_PLACES),
      mood: rngPick(rng, SCENE_MOODS),
      hue: Math.floor(rngRange(rng, 0, 360)),
      sunX: round2(rngRange(rng, 0.15, 0.85)),
      sunY: round2(rngRange(rng, 0.12, 0.45)),
      ridgeSeed: Math.floor(rng() * 1e9),
      density: round2(rngRange(rng, 0.4, 1)),
      warmth: round2(rngRange(rng, -1, 1))
    };
  }
  function photoLibrary(count) {
    var n = count || 36;
    var photos = [];
    for (var i = 0; i < n; i++) {
      var p = sceneParams(i * 17 + 3);
      photos.push({
        id: 'photo-' + i,
        title: p.place + ' · ' + p.mood + p.typeLabel,
        album: p.album,
        scene: p,
        takenAt: Date.now() - i * 86400000 * 3 - (i % 7) * 3600000,
        favorite: i % 9 === 0,
        imported: false
      });
    }
    return photos;
  }
  function photoAlbums(photos) {
    var map = {};
    photos.forEach(function (p) {
      if (!map[p.album]) map[p.album] = [];
      map[p.album].push(p);
    });
    return Object.keys(map).sort().map(function (name) {
      return { name: name, count: map[name].length, cover: map[name][0] };
    });
  }
  function drawScene(ctx, w, hh, scene, t) {
    if (!ctx) return;
    var rng = rngFrom('draw:' + scene.seed + ':' + scene.type);
    var time = t || 0;
    var skyTop, skyBot;
    if (scene.type === 'stars') { skyTop = '#060a24'; skyBot = '#1b2a52'; }
    else if (scene.mood === '黃昏' || scene.mood === '晚霞') { skyTop = '#3a4a8a'; skyBot = '#f2a65a'; }
    else if (scene.mood === '清晨') { skyTop = '#7fb2e5'; skyBot = '#f7e3b0'; }
    else { skyTop = '#4a90d9'; skyBot = '#cfe8f7'; }
    var grad = ctx.createLinearGradient(0, 0, 0, hh);
    grad.addColorStop(0, skyTop);
    grad.addColorStop(1, skyBot);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, hh);
    var sunX = scene.sunX * w;
    var sunY = (scene.sunY + (scene.type === 'beach' ? Math.sin(time * 0.2) * 0.01 : 0)) * hh;
    if (scene.type !== 'stars' && scene.type !== 'forest') {
      var sg = ctx.createRadialGradient(sunX, sunY, 2, sunX, sunY, hh * 0.28);
      sg.addColorStop(0, 'rgba(255,240,190,.95)');
      sg.addColorStop(0.25, 'rgba(255,214,120,.55)');
      sg.addColorStop(1, 'rgba(255,214,120,0)');
      ctx.fillStyle = sg;
      ctx.fillRect(0, 0, w, hh);
      ctx.fillStyle = '#fff3c4';
      ctx.beginPath(); ctx.arc(sunX, sunY, hh * 0.045, 0, Math.PI * 2); ctx.fill();
    }
    function ridge(baseY, amp, color, seedOff) {
      var r2 = rngFrom(scene.ridgeSeed + seedOff);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, hh);
      var steps = 24;
      for (var i = 0; i <= steps; i++) {
        var x = w * i / steps;
        var y = baseY - Math.abs(Math.sin(i * 0.7 + seedOff) * amp) - r2() * amp * 0.5;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, hh);
      ctx.closePath();
      ctx.fill();
    }
    if (scene.type === 'mountain') {
      ridge(hh * 0.72, hh * 0.34, 'rgba(90,110,150,.75)', 1);
      ridge(hh * 0.86, hh * 0.3, 'rgba(52,78,110,.9)', 7);
      ridge(hh * 1.02, hh * 0.22, '#2c4a3a', 13);
      ctx.fillStyle = 'rgba(255,255,255,.85)';
      for (var ci = 0; ci < 6; ci++) {
        var cx = rng() * w, cy = rng() * hh * 0.3 + 8;
        ctx.beginPath();
        ctx.ellipse(cx, cy, 26 + rng() * 30, 8 + rng() * 6, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (scene.type === 'beach') {
      var sea = ctx.createLinearGradient(0, hh * 0.48, 0, hh * 0.82);
      sea.addColorStop(0, '#2e7fb8');
      sea.addColorStop(1, '#57b8c9');
      ctx.fillStyle = sea;
      ctx.fillRect(0, hh * 0.48, w, hh * 0.34);
      ctx.strokeStyle = 'rgba(255,255,255,.75)';
      ctx.lineWidth = 2;
      for (var wi = 0; wi < 5; wi++) {
        ctx.beginPath();
        var wy = hh * (0.55 + wi * 0.06);
        for (var wx = 0; wx <= w; wx += 8) {
          var yy = wy + Math.sin(wx * 0.03 + time * 2 + wi) * 3;
          if (wx === 0) ctx.moveTo(wx, yy); else ctx.lineTo(wx, yy);
        }
        ctx.stroke();
      }
      ctx.fillStyle = '#ecd9a0';
      ctx.beginPath();
      ctx.moveTo(0, hh * 0.82);
      ctx.quadraticCurveTo(w * 0.5, hh * 0.76, w, hh * 0.84);
      ctx.lineTo(w, hh); ctx.lineTo(0, hh);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.9)';
      ctx.fillRect(0, hh * 0.805, w, 3);
    } else if (scene.type === 'city') {
      ridge(hh * 0.62, hh * 0.1, 'rgba(70,80,120,.5)', 3);
      var bx = 0;
      while (bx < w) {
        var bw = 22 + rng() * 46;
        var bh = hh * (0.28 + rng() * 0.42);
        var shade = 38 + Math.floor(rng() * 40);
        ctx.fillStyle = 'rgb(' + shade + ',' + (shade + 8) + ',' + (shade + 26) + ')';
        ctx.fillRect(bx, hh - bh, bw - 3, bh);
        ctx.fillStyle = scene.mood === '月夜' || scene.mood === '晚霞' ?
          'rgba(255,214,120,.95)' : 'rgba(200,225,255,.8)';
        for (var wy2 = hh - bh + 8; wy2 < hh - 10; wy2 += 13) {
          for (var wx2 = bx + 5; wx2 < bx + bw - 9; wx2 += 11) {
            if (rng() > 0.45) ctx.fillRect(wx2, wy2, 5, 7);
          }
        }
        bx += bw;
      }
      ctx.fillStyle = '#23262e';
      ctx.fillRect(0, hh - 12, w, 12);
    } else if (scene.type === 'flowers') {
      ridge(hh * 0.55, hh * 0.16, 'rgba(110,160,110,.8)', 5);
      var field = ctx.createLinearGradient(0, hh * 0.5, 0, hh);
      field.addColorStop(0, '#7dbb5e');
      field.addColorStop(1, '#4a8a3f');
      ctx.fillStyle = field;
      ctx.fillRect(0, hh * 0.5, w, hh * 0.5);
      var petalColors = ['#ff8fb3', '#ffd166', '#ffffff', '#c39bd3', '#ff6b6b', '#f7a8d8'];
      var count = Math.floor(260 * scene.density);
      for (var fi = 0; fi < count; fi++) {
        var fx = rng() * w;
        var fy = hh * 0.52 + Math.pow(rng(), 0.7) * hh * 0.46;
        var fr = 1.5 + (fy / hh) * 4.5;
        ctx.fillStyle = petalColors[Math.floor(rng() * petalColors.length) % petalColors.length];
        ctx.beginPath(); ctx.arc(fx, fy, fr, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#fff3b0';
        ctx.beginPath(); ctx.arc(fx, fy, fr * 0.4, 0, Math.PI * 2); ctx.fill();
      }
    } else if (scene.type === 'stars') {
      for (var si = 0; si < 320; si++) {
        var sx = rng() * w, sy = rng() * hh * 0.85;
        var tw = 0.5 + 0.5 * Math.sin(time * 2 + si * 1.7);
        ctx.fillStyle = 'rgba(255,255,255,' + (0.35 + 0.65 * tw * rng()).toFixed(2) + ')';
        var sr = rng() < 0.06 ? 2.2 : 1.1;
        ctx.beginPath(); ctx.arc(sx, sy, sr, 0, Math.PI * 2); ctx.fill();
      }
      ctx.strokeStyle = 'rgba(180,200,255,.16)';
      ctx.lineWidth = hh * 0.16;
      ctx.beginPath();
      ctx.moveTo(w * 0.1, hh * 0.85);
      ctx.quadraticCurveTo(w * 0.5, hh * 0.25, w * 0.95, hh * 0.05);
      ctx.stroke();
      ctx.fillStyle = '#f4f1de';
      ctx.beginPath(); ctx.arc(w * 0.82, hh * 0.18, hh * 0.055, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = skyTop;
      ctx.beginPath(); ctx.arc(w * 0.845, hh * 0.165, hh * 0.05, 0, Math.PI * 2); ctx.fill();
      ridge(hh * 1.0, hh * 0.2, '#0d1526', 21);
    } else if (scene.type === 'forest') {
      ridge(hh * 0.6, hh * 0.2, 'rgba(70,120,90,.7)', 9);
      ctx.fillStyle = '#2e5d3a';
      ctx.fillRect(0, hh * 0.62, w, hh * 0.38);
      var trees = Math.floor(46 * scene.density) + 14;
      for (var ti = 0; ti < trees; ti++) {
        var tx = rng() * w;
        var depth = rng();
        var th = hh * (0.22 + depth * 0.5);
        var ty = hh * 0.6 + depth * hh * 0.4;
        ctx.fillStyle = '#4a3520';
        ctx.fillRect(tx - 2, ty - th * 0.22, 4, th * 0.22);
        var greens = ['#1e4d2e', '#27633c', '#2f7a47', '#3d9155'];
        ctx.fillStyle = greens[Math.floor(rng() * greens.length) % greens.length];
        for (var layer = 0; layer < 3; layer++) {
          var lw = th * (0.34 - layer * 0.08);
          var ly = ty - th * (0.18 + layer * 0.26);
          ctx.beginPath();
          ctx.moveTo(tx - lw / 2, ly);
          ctx.lineTo(tx + lw / 2, ly);
          ctx.lineTo(tx, ly - th * 0.34);
          ctx.closePath(); ctx.fill();
        }
      }
      ctx.fillStyle = 'rgba(255,244,190,.16)';
      for (var ri = 0; ri < 4; ri++) {
        ctx.beginPath();
        var rx = w * (0.15 + ri * 0.22);
        ctx.moveTo(rx, 0); ctx.lineTo(rx + 26, 0);
        ctx.lineTo(rx + 90, hh); ctx.lineTo(rx + 30, hh);
        ctx.closePath(); ctx.fill();
      }
    }
  }

  /* ================= 2. video: procedural clips ================= */

  var VIDEO_CLIPS = [
    { id: 'sunrise', title: '日出 · 山稜線', scene: 'mountain', duration: 64, desc: '程序化日出動畫（示意影片）' },
    { id: 'rain-city', title: '雨夜城市', scene: 'city', duration: 78, desc: '霓虹與雨絲的城市夜景（示意影片）' },
    { id: 'waves', title: '海浪 · 潮汐', scene: 'beach', duration: 56, desc: '浪花節奏與光影（示意影片）' },
    { id: 'galaxy', title: '粒子星系', scene: 'stars', duration: 92, desc: '粒子繞行與星雲（示意影片）' },
    { id: 'geometry', title: '幾何律動', scene: 'geometry', duration: 48, desc: '幾何圖形隨節拍變形（示意影片）' },
    { id: 'forest-walk', title: '森林漫步', scene: 'forest', duration: 70, desc: '林間光影緩慢移動（示意影片）' },
    { id: 'flower-field', title: '花田微風', scene: 'flowers', duration: 52, desc: '花浪與雲影（示意影片）' }
  ];
  var SUBTITLE_LINES = {
    sunrise: ['天色未明，山稜還在沉睡。', '第一道光落在雲海邊緣。', '霧氣沿著稜線緩緩流動。',
      '鳥鳴從谷底傳上來。', '陽光把岩壁染成金色。', '新的一天，從高處開始。'],
    'rain-city': ['雨落在霓虹燈上，碎成光點。', '街道反射著城市的顏色。', '末班車緩緩駛過路口。',
      '便利商店的燈還亮著。', '雨聲蓋過了遠處的喇叭。', '夜深了，城市還醒著。'],
    waves: ['浪來了，又退回去。', '泡沫在沙灘上畫出白邊。', '海的節奏從不趕時間。',
      '遠方有船的影子。', '風把浪尖吹成霧。', '潮汐記得月亮的約定。'],
    galaxy: ['十萬顆星，繞著同一個中心。', '旋臂是密度波，不是實體。', '光走了很久才到這裡。',
      '塵埃與氣體孕育新的恆星。', '我們住在其中一條旋臂上。', '宇宙安靜，但從不靜止。'],
    geometry: ['圓變成方，方變成星。', '節拍推動形狀的呼吸。', '對稱是一種暫時的平衡。',
      '顏色沿著邊界流動。', '律動裡藏著數學。', '最後回到一個點。'],
    'forest-walk': ['光從樹冠的縫隙漏下來。', '腳步踩在落葉上，沙沙作響。', '空氣裡有泥土與樹脂的味道。',
      '遠處傳來溪水的聲音。', '蕨類在陰影裡舒展。', '森林的時間走得比較慢。'],
    'flower-field': ['風過花田，浪一波波。', '蜜蜂在花心之間忙碌。', '雲影緩緩滑過山坡。',
      '顏色多到數不清。', '春天把調色盤打翻了。', '花期短暫，所以燦爛。']
  };
  function subtitleAt(clipId, timeSec, duration) {
    var lines = SUBTITLE_LINES[clipId] || [];
    if (!lines.length || !duration) return '';
    var idx = Math.floor(clamp(timeSec / duration, 0, 0.999) * lines.length);
    return lines[idx];
  }
  function subtitleCues(clip) {
    var lines = SUBTITLE_LINES[clip.id] || [];
    var span = clip.duration / Math.max(1, lines.length);
    return lines.map(function (text, i) {
      return { start: round1(i * span), end: round1((i + 1) * span), text: text };
    });
  }
  function drawVideoFrame(ctx, w, hh, clip, timeSec) {
    if (!ctx) return;
    var progress = clip.duration ? clamp(timeSec / clip.duration, 0, 1) : 0;
    if (clip.scene === 'geometry') {
      ctx.fillStyle = '#10131f';
      ctx.fillRect(0, 0, w, hh);
      var cx = w / 2, cy = hh / 2;
      var beat = 1 + Math.sin(timeSec * Math.PI * 2) * 0.08;
      for (var ring = 5; ring >= 1; ring--) {
        var sides = 3 + ring;
        var radius = (hh * 0.09 * ring) * beat;
        var rot = timeSec * (ring % 2 ? 0.35 : -0.28) + ring;
        ctx.strokeStyle = 'hsl(' + ((ring * 52 + timeSec * 24) % 360) + ',80%,66%)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        for (var s = 0; s <= sides; s++) {
          var ang = rot + s / sides * Math.PI * 2;
          var px = cx + Math.cos(ang) * radius;
          var py = cy + Math.sin(ang) * radius;
          if (s === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(cx, cy, 5 * beat, 0, Math.PI * 2); ctx.fill();
      return;
    }
    if (clip.id === 'galaxy') {
      ctx.fillStyle = '#05071a';
      ctx.fillRect(0, 0, w, hh);
      var rng = rngFrom('galaxy-particles');
      var gcx = w / 2, gcy = hh / 2;
      for (var i = 0; i < 900; i++) {
        var arm = i % 3;
        var dist = Math.pow(rng(), 0.6) * Math.min(w, hh) * 0.48;
        var ang2 = arm * (Math.PI * 2 / 3) + dist * 0.012 - timeSec * (0.25 - dist * 0.00035);
        var jitter = (rng() - 0.5) * dist * 0.22;
        var gx = gcx + Math.cos(ang2) * (dist + jitter);
        var gy = gcy + Math.sin(ang2) * (dist + jitter) * 0.62;
        var hue = 210 + rng() * 90;
        ctx.fillStyle = 'hsla(' + hue + ',85%,' + (55 + rng() * 35) + '%,.9)';
        var pr = dist < 20 ? 2 : 1.2;
        ctx.beginPath(); ctx.arc(gx, gy, pr, 0, Math.PI * 2); ctx.fill();
      }
      var core = ctx.createRadialGradient(gcx, gcy, 1, gcx, gcy, 60);
      core.addColorStop(0, 'rgba(255,240,200,.95)');
      core.addColorStop(1, 'rgba(255,240,200,0)');
      ctx.fillStyle = core;
      ctx.fillRect(0, 0, w, hh);
      return;
    }
    var scene = sceneParams(hashStr(clip.id) % 997);
    scene.type = clip.scene;
    scene.seed = hashStr(clip.id) % 997;
    if (clip.id === 'sunrise') {
      scene.mood = progress < 0.4 ? '清晨' : '晴空';
      scene.sunY = 0.5 - progress * 0.34;
    }
    if (clip.id === 'rain-city') scene.mood = '月夜';
    drawScene(ctx, w, hh, scene, timeSec);
    if (clip.id === 'rain-city') {
      ctx.strokeStyle = 'rgba(180,210,255,.5)';
      ctx.lineWidth = 1;
      var rr = rngFrom('rain:' + Math.floor(timeSec * 12));
      ctx.beginPath();
      for (var d = 0; d < 170; d++) {
        var dx = rr() * w;
        var dy = rr() * hh;
        ctx.moveTo(dx, dy);
        ctx.lineTo(dx - 3, dy + 13);
      }
      ctx.stroke();
      ctx.fillStyle = 'rgba(10,14,30,.28)';
      ctx.fillRect(0, 0, w, hh);
    }
    if (clip.id === 'forest-walk') {
      var shift = Math.sin(timeSec * 0.16) * 14;
      ctx.fillStyle = 'rgba(255,244,190,.07)';
      ctx.fillRect(shift, 0, w * 0.3, hh);
    }
  }

  /* ================= 3. podcast catalog logic ================= */

  var PODCAST_SHOWS = [
    { id: 'island-stories', title: '島嶼故事', host: '林小岑', cat: '文化', color: '#e07a5f' },
    { id: 'tech-tea', title: '科技下午茶', host: '阿哲', cat: '科技', color: '#3d8bfd' },
    { id: 'money-notes', title: '理財筆記本', host: '陳以安', cat: '財經示意', color: '#2a9d8f' },
    { id: 'night-radio', title: '深夜電台', host: 'Momo', cat: '生活', color: '#7b6fd6' },
    { id: 'history-walk', title: '歷史散步', host: '周老師', cat: '文化', color: '#bc6c25' },
    { id: 'science-daily', title: '科學小日常', host: 'Dr. Wu', cat: '科學', color: '#118ab2' },
    { id: 'food-map', title: '美食地圖', host: '阿凱', cat: '生活', color: '#ef476f' },
    { id: 'career-lab', title: '職涯實驗室', host: 'Sandy', cat: '工作', color: '#606c38' }
  ];
  var EPISODE_TOPICS = {
    '文化': ['老街的記憶', '廟會與社區', '方言的聲音', '傳統工藝的新生', '節慶背後的故事'],
    '科技': ['AI 走進日常', '晶片是怎麼做的', '開源社群的力量', '手機的下一個十年', '資安小常識'],
    '財經示意': ['預算怎麼編（示意）', '複利的概念（示意）', '看懂財報三表（示意）', '風險與報酬（示意）', '存錢習慣養成（示意）'],
    '生活': ['睡個好覺的方法', '整理房間整理心情', '一個人的旅行', '慢生活的練習', '與鄰居相處之道'],
    '科學': ['為什麼天空是藍的', '地震是怎麼來的', '植物也會溝通', '黑洞的邊界', '睡眠的大腦'],
    '工作': ['遠端協作的心法', '如何開一場好會', '履歷的重點', '學習新技能的節奏', '工作與生活的邊界']
  };
  function podcastCatalog() {
    var episodes = [];
    PODCAST_SHOWS.forEach(function (show, si) {
      var topics = EPISODE_TOPICS[show.cat] || EPISODE_TOPICS['生活'];
      for (var i = 0; i < 3; i++) {
        var rng = rngFrom('pod:' + show.id + ':' + i);
        var topic = topics[(si + i * 2) % topics.length];
        var duration = rngInt(rng, 720, 2700);
        episodes.push({
          id: show.id + '-ep' + (i + 1),
          showId: show.id,
          showTitle: show.title,
          host: show.host,
          cat: show.cat,
          color: show.color,
          title: 'EP' + (12 - i) + ' ' + topic,
          topic: topic,
          duration: duration,
          publishedAt: Date.now() - (i * 7 + si) * 86400000,
          desc: '本集聊「' + topic + '」，由' + show.host + '主持。（虛構示意節目）',
          chapters: podcastChapters(topic, duration, rng)
        });
      }
    });
    return episodes.sort(function (a, b) { return b.publishedAt - a.publishedAt; });
  }
  function podcastChapters(topic, duration, rng) {
    var names = ['開場', '背景故事', '深入聊聊', '聽眾提問', '結尾與預告'];
    var cuts = [0, 0.14, 0.42, 0.74, 0.92];
    return names.map(function (name, i) {
      return { title: name + (i === 2 ? '：' + topic : ''), start: Math.floor(duration * cuts[i]) };
    });
  }
  function chapterAt(episode, timeSec) {
    var current = episode.chapters[0] || null;
    episode.chapters.forEach(function (ch) {
      if (timeSec >= ch.start) current = ch;
    });
    return current;
  }
  function episodeTranscript(episode) {
    var lines = [
      '大家好，歡迎收聽「' + episode.showTitle + '」，我是' + episode.host + '。',
      '今天的主題是「' + episode.topic + '」。',
      '先從一個小故事說起，這件事發生在不久之前。',
      '很多人第一次聽到這個主題，都會有類似的疑問。',
      '我們把問題拆開來看，其實有三個層次。',
      '第一個層次，是我們每天都能觀察到的現象。',
      '第二個層次，藏在習慣與制度裡面。',
      '第三個層次，回到我們想要的生活方式。',
      '舉個例子，情況往往比想像中更貼近日常。',
      '有聽眾留言分享了自己的經驗，非常有共鳴。',
      '這裡也要提醒，不同人的條件不一樣，方法要調整。',
      '如果只能記住一件事，我希望是保持好奇心。',
      '謝謝你聽到這裡，我們下一集見。'
    ];
    var span = episode.duration / lines.length;
    return lines.map(function (text, i) {
      return { start: Math.floor(i * span), text: text };
    });
  }
  function transcriptAt(episode, timeSec) {
    var lines = episodeTranscript(episode);
    var current = lines[0];
    lines.forEach(function (line) { if (timeSec >= line.start) current = line; });
    return current;
  }
  function searchEpisodes(episodes, query, cat) {
    var q = trim(query).toLowerCase();
    return episodes.filter(function (ep) {
      if (cat && cat !== '全部' && ep.cat !== cat) return false;
      if (!q) return true;
      var hay = (ep.title + ' ' + ep.showTitle + ' ' + ep.host + ' ' + ep.desc).toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }

  /* ================= 4. maps logic （示意地圖，非導航） ================= */

  /* Simplified Taiwan outline as [lng, lat] pairs, clockwise from north.
     Deliberately coarse — this is a stylized 示意 map, not navigation. */
  var TAIWAN_OUTLINE = [
    [121.55, 25.30], [121.95, 25.12], [122.00, 24.98], [121.90, 24.85],
    [121.82, 24.62], [121.75, 24.25], [121.62, 23.98], [121.45, 23.65],
    [121.30, 23.10], [121.20, 22.75], [121.05, 22.35], [120.85, 21.95],
    [120.75, 21.90], [120.55, 22.05], [120.30, 22.45], [120.15, 22.95],
    [120.05, 23.35], [120.10, 23.75], [120.15, 24.15], [120.45, 24.55],
    [120.85, 24.85], [121.10, 25.05], [121.35, 25.20]
  ];
  var MAP_CITIES = [
    { name: '台北', lat: 25.033, lng: 121.565, pop: 260 },
    { name: '新北', lat: 25.011, lng: 121.465, pop: 400 },
    { name: '桃園', lat: 24.993, lng: 121.301, pop: 230 },
    { name: '新竹', lat: 24.804, lng: 120.968, pop: 100 },
    { name: '苗栗', lat: 24.560, lng: 120.821, pop: 54 },
    { name: '台中', lat: 24.138, lng: 120.687, pop: 280 },
    { name: '彰化', lat: 24.077, lng: 120.541, pop: 125 },
    { name: '南投', lat: 23.961, lng: 120.972, pop: 48 },
    { name: '雲林', lat: 23.709, lng: 120.431, pop: 67 },
    { name: '嘉義', lat: 23.480, lng: 120.449, pop: 57 },
    { name: '台南', lat: 22.999, lng: 120.227, pop: 187 },
    { name: '高雄', lat: 22.620, lng: 120.312, pop: 277 },
    { name: '屏東', lat: 22.677, lng: 120.488, pop: 81 },
    { name: '宜蘭', lat: 24.702, lng: 121.738, pop: 45 },
    { name: '花蓮', lat: 23.987, lng: 121.601, pop: 32 },
    { name: '台東', lat: 22.758, lng: 121.144, pop: 21 },
    { name: '基隆', lat: 25.128, lng: 121.742, pop: 36 },
    { name: '澎湖', lat: 23.571, lng: 119.579, pop: 10 },
    { name: '金門', lat: 24.449, lng: 118.377, pop: 14 },
    { name: '馬祖', lat: 26.160, lng: 119.950, pop: 1 }
  ];
  var POI_CATEGORIES = [
    { id: 'food', label: '美食', icon: '🍜', color: '#e07a5f' },
    { id: 'nature', label: '自然', icon: '🌿', color: '#2a9d8f' },
    { id: 'culture', label: '文化', icon: '🏛️', color: '#bc6c25' },
    { id: 'shop', label: '購物', icon: '🛍️', color: '#7b6fd6' },
    { id: 'stay', label: '住宿', icon: '🏨', color: '#3d8bfd' }
  ];
  var POI_NAMES = {
    food: ['老街小吃', '夜市攤位', '牛肉麵館', '海鮮餐廳', '咖啡小店', '傳統市場'],
    nature: ['步道入口', '瀑布觀景台', '海濱公園', '森林遊樂區', '湖畔涼亭', '濕地保護區'],
    culture: ['歷史博物館', '老廟', '文創園區', '古蹟宅邸', '圖書館', '藝文中心'],
    shop: ['百貨商場', '文創市集', '伴手禮店', '書店', '農產直銷站', '手作工坊'],
    stay: ['溫泉旅館', '民宿', '青年旅舍', '海景飯店', '山間小屋', '商務旅館']
  };
  function haversineKm(a, b) {
    var R = 6371;
    var dLat = (b.lat - a.lat) * Math.PI / 180;
    var dLng = (b.lng - a.lng) * Math.PI / 180;
    var la1 = a.lat * Math.PI / 180;
    var la2 = b.lat * Math.PI / 180;
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  function bearingDeg(a, b) {
    var la1 = a.lat * Math.PI / 180;
    var la2 = b.lat * Math.PI / 180;
    var dLng = (b.lng - a.lng) * Math.PI / 180;
    var y = Math.sin(dLng) * Math.cos(la2);
    var x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dLng);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }
  function compassZh(deg) {
    var dirs = ['北', '東北', '東', '東南', '南', '西南', '西', '西北'];
    return dirs[Math.round(deg / 45) % 8];
  }
  function routeEstimate(from, to) {
    var straight = haversineKm(from, to);
    /* Road factor 示意： roads wind, east coast winds more. */
    var eastSide = (from.lng > 121.2 && to.lng > 121.2);
    var crossIsland = Math.abs(from.lng - to.lng) > 0.7 &&
      ((from.lng < 121) !== (to.lng < 121));
    var factor = eastSide ? 1.45 : (crossIsland ? 1.55 : 1.28);
    var roadKm = straight * factor;
    var avgSpeed = crossIsland ? 48 : (eastSide ? 55 : 72);
    var driveMin = roadKm / avgSpeed * 60;
    var railMin = straight * 1.18 / 82 * 60 + 18;
    return {
      straightKm: round1(straight),
      roadKm: round1(roadKm),
      driveMin: Math.round(driveMin),
      railMin: Math.round(railMin),
      bearing: Math.round(bearingDeg(from, to)),
      direction: compassZh(bearingDeg(from, to)),
      fuelLiters: round1(roadKm / 13.5),
      tollTwd: Math.round(roadKm * 1.1)
    };
  }
  function routeWaypoints(from, to, count) {
    var n = count || 7;
    var rng = rngFrom('route:' + from.name + '>' + to.name);
    var points = [];
    var midLat = (from.lat + to.lat) / 2;
    var midLng = (from.lng + to.lng) / 2;
    var bend = (rng() - 0.5) * 0.35;
    for (var i = 0; i <= n; i++) {
      var t = i / n;
      var curve = Math.sin(t * Math.PI) * bend;
      points.push({
        lat: from.lat + (to.lat - from.lat) * t + curve * 0.4,
        lng: from.lng + (to.lng - from.lng) * t + curve
      });
    }
    void midLat; void midLng;
    return points;
  }
  function nearestCities(point, count) {
    return MAP_CITIES.map(function (c) {
      return { city: c, km: round1(haversineKm(point, c)) };
    }).sort(function (a, b) { return a.km - b.km; }).slice(0, count || 5);
  }
  function generatePois(seed) {
    var pois = [];
    MAP_CITIES.slice(0, 17).forEach(function (city) {
      POI_CATEGORIES.forEach(function (cat) {
        var rng = rngFrom('poi:' + seed + ':' + city.name + ':' + cat.id);
        var n = rngInt(rng, 1, 3);
        for (var i = 0; i < n; i++) {
          pois.push({
            id: city.name + '-' + cat.id + '-' + i,
            name: city.name + rngPick(rng, POI_NAMES[cat.id]),
            cat: cat.id,
            icon: cat.icon,
            color: cat.color,
            city: city.name,
            lat: round2(city.lat + rngRange(rng, -0.09, 0.09)) ,
            lng: round2(city.lng + rngRange(rng, -0.09, 0.09)),
            rating: round1(rngRange(rng, 3.4, 5))
          });
        }
      });
    });
    return pois;
  }
  function searchPlaces(query, pois) {
    var q = trim(query);
    if (!q) return { cities: [], pois: [] };
    return {
      cities: MAP_CITIES.filter(function (c) { return c.name.indexOf(q) >= 0; }),
      pois: (pois || []).filter(function (p) {
        return p.name.indexOf(q) >= 0 || p.city.indexOf(q) >= 0;
      }).slice(0, 24)
    };
  }
  /* Equirectangular projection into a view {cx, cy, scale} in degrees. */
  function projectPoint(lat, lng, view, w, hh) {
    var x = w / 2 + (lng - view.cx) * view.scale;
    var y = hh / 2 - (lat - view.cy) * view.scale * 1.12;
    return { x: x, y: y };
  }
  function unprojectPoint(x, y, view, w, hh) {
    return {
      lng: view.cx + (x - w / 2) / view.scale,
      lat: view.cy - (y - hh / 2) / (view.scale * 1.12)
    };
  }

  /* ================= 5. weather logic （示意） ================= */

  var WEATHER_CITIES = [
    { name: '台北市', lat: 25.03, base: 24.5 }, { name: '新北市', lat: 25.01, base: 24.2 },
    { name: '桃園市', lat: 24.99, base: 23.8 }, { name: '台中市', lat: 24.14, base: 24.6 },
    { name: '台南市', lat: 23.00, base: 26.0 }, { name: '高雄市', lat: 22.62, base: 26.4 },
    { name: '基隆市', lat: 25.13, base: 23.6 }, { name: '新竹市', lat: 24.80, base: 24.0 },
    { name: '新竹縣', lat: 24.70, base: 23.4 }, { name: '苗栗縣', lat: 24.56, base: 23.9 },
    { name: '彰化縣', lat: 24.08, base: 24.8 }, { name: '南投縣', lat: 23.96, base: 23.2 },
    { name: '雲林縣', lat: 23.71, base: 25.2 }, { name: '嘉義市', lat: 23.48, base: 25.4 },
    { name: '嘉義縣', lat: 23.45, base: 25.0 }, { name: '屏東縣', lat: 22.68, base: 26.6 },
    { name: '宜蘭縣', lat: 24.70, base: 23.8 }, { name: '花蓮縣', lat: 23.99, base: 24.4 },
    { name: '台東縣', lat: 22.76, base: 25.6 }, { name: '澎湖縣', lat: 23.57, base: 25.2 },
    { name: '金門縣', lat: 24.45, base: 23.9 }, { name: '連江縣', lat: 26.16, base: 22.4 }
  ];
  var WEATHER_CONDITIONS = [
    { id: 'sunny', label: '晴', icon: '☀️' },
    { id: 'partly', label: '多雲時晴', icon: '🌤️' },
    { id: 'cloudy', label: '多雲', icon: '☁️' },
    { id: 'rain', label: '陣雨', icon: '🌦️' },
    { id: 'storm', label: '雷陣雨', icon: '⛈️' },
    { id: 'fog', label: '霧', icon: '🌫️' }
  ];
  function seasonBaseTemp(city, dateKey) {
    var month = Number(String(dateKey).split('-')[1]) || 1;
    var seasonal = Math.cos((month - 7.5) / 12 * Math.PI * 2) * 6.5;
    return city.base + seasonal;
  }
  function forecastFor(cityName, dateKey) {
    var city = WEATHER_CITIES.filter(function (c) { return c.name === cityName; })[0] ||
      WEATHER_CITIES[0];
    var key = dateKey || todayKey(0);
    var rng = rngFrom('weather:' + city.name + ':' + key);
    var base = seasonBaseTemp(city, key);
    var wetness = rng();
    var front = rngRange(rng, -3.5, 3.5);
    var daily = [];
    var d;
    for (d = 0; d < 7; d++) {
      var dayKey = todayKeyFrom(key, d);
      var drng = rngFrom('weather:' + city.name + ':' + dayKey);
      var dayBase = seasonBaseTemp(city, dayKey) + front * Math.pow(0.72, d) +
        rngRange(drng, -1.8, 1.8);
      var rainChance = clamp(Math.round((wetness * 0.55 + drng() * 0.55 - 0.12) * 100), 0, 98);
      var condIdx = rainChance > 72 ? (drng() > 0.55 ? 4 : 3) :
        rainChance > 45 ? 3 : rainChance > 28 ? 2 : rainChance > 12 ? 1 : 0;
      if (drng() < 0.05 && condIdx < 2) condIdx = 5;
      var spread = rngRange(drng, 4.5, 8.5) * (1 - rainChance / 220);
      daily.push({
        date: dayKey,
        weekday: weekdayZh(dayKey),
        high: round1(dayBase + spread / 2),
        low: round1(dayBase - spread / 2),
        rainChance: rainChance,
        rainMm: rainChance > 40 ? round1((rainChance - 35) * rngRange(drng, 0.12, 0.65)) : 0,
        windKmh: Math.round(rngRange(drng, 6, 34) + (rainChance > 70 ? 14 : 0)),
        humidity: Math.round(clamp(58 + rainChance * 0.38 + rngRange(drng, -6, 6), 35, 98)),
        uv: Math.round(clamp(9 - rainChance * 0.07 + rngRange(drng, -1, 2), 1, 11)),
        aqi: Math.round(clamp(rngRange(drng, 28, 118) - rainChance * 0.35, 12, 168)),
        condition: WEATHER_CONDITIONS[condIdx]
      });
    }
    var hourly = [];
    var today = daily[0];
    for (var hour = 0; hour < 24; hour++) {
      var diurnal = Math.sin((hour - 9) / 24 * Math.PI * 2);
      var temp = (today.high + today.low) / 2 + diurnal * (today.high - today.low) / 2;
      var hrng = rngFrom('weather-h:' + city.name + ':' + key + ':' + hour);
      hourly.push({
        hour: hour,
        temp: round1(temp + rngRange(hrng, -0.5, 0.5)),
        rainChance: clamp(Math.round(today.rainChance +
          (hour >= 13 && hour <= 17 ? 14 : -4) + rngRange(hrng, -9, 9)), 0, 99),
        windKmh: Math.max(2, Math.round(today.windKmh + rngRange(hrng, -6, 8))),
        humidity: clamp(Math.round(today.humidity - diurnal * 11), 32, 99)
      });
    }
    return { city: city.name, date: key, hourly: hourly, daily: daily,
      alerts: weatherAlerts(daily[0], city.name) };
  }
  function todayKeyFrom(baseKey, offsetDays) {
    var parts = String(baseKey).split('-');
    var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]) + offsetDays);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function weatherAlerts(day, cityName) {
    var alerts = [];
    if (!day) return alerts;
    if (day.rainMm >= 40) {
      alerts.push({ level: '警戒', icon: '🌧️',
        text: cityName + '示意豪雨：預估雨量 ' + day.rainMm + ' mm（示意，非官方警報）' });
    } else if (day.rainChance >= 80) {
      alerts.push({ level: '注意', icon: '☔',
        text: cityName + '降雨機率 ' + day.rainChance + '%，出門記得帶傘（示意）' });
    }
    if (day.high >= 36) {
      alerts.push({ level: '警戒', icon: '🥵',
        text: cityName + '示意高溫 ' + day.high + '°C，注意防曬補水（示意）' });
    } else if (day.high >= 33) {
      alerts.push({ level: '注意', icon: '🌡️',
        text: cityName + '午後偏熱 ' + day.high + '°C（示意）' });
    }
    if (day.windKmh >= 48) {
      alerts.push({ level: '注意', icon: '💨',
        text: cityName + '示意強風 ' + day.windKmh + ' km/h，沿海留意（示意）' });
    }
    if (day.aqi >= 130) {
      alerts.push({ level: '注意', icon: '😷',
        text: cityName + '示意 AQI ' + day.aqi + '，敏感族群減少戶外活動（示意）' });
    }
    if (day.low <= 10) {
      alerts.push({ level: '注意', icon: '🧥',
        text: cityName + '清晨低溫 ' + day.low + '°C，注意保暖（示意）' });
    }
    return alerts;
  }
  function clothingAdvice(day) {
    if (!day) return [];
    var tips = [];
    var avg = (day.high + day.low) / 2;
    if (avg >= 29) tips.push('短袖短褲，透氣材質優先');
    else if (avg >= 25) tips.push('短袖加薄外套，早晚備用');
    else if (avg >= 20) tips.push('長袖或薄針織，洋蔥式穿法');
    else if (avg >= 15) tips.push('外套加長褲，圍巾可備');
    else if (avg >= 10) tips.push('厚外套與保暖層，手套帽子');
    else tips.push('羽絨衣等級保暖，減少久站戶外');
    if (day.high - day.low >= 8) tips.push('日夜溫差 ' + round1(day.high - day.low) + '°C，建議可穿脫分層');
    if (day.rainChance >= 50) tips.push('降雨機率 ' + day.rainChance + '%，帶傘與防水鞋');
    else if (day.rainChance >= 30) tips.push('可能有陣雨，折傘放包包');
    if (day.uv >= 8) tips.push('UV 指數 ' + day.uv + '，防曬乳與帽子不可少');
    else if (day.uv >= 5) tips.push('UV 中等，戶外活動記得防曬');
    if (day.windKmh >= 32) tips.push('風勢較強，騎車注意側風');
    if (day.humidity >= 85) tips.push('濕度高，衣物選快乾材質');
    if (day.aqi >= 110) tips.push('空氣品質示意不佳，口罩備用');
    return tips;
  }
  function aqiLabel(aqi) {
    if (aqi <= 50) return { label: '良好', color: '#2a9d8f' };
    if (aqi <= 100) return { label: '普通', color: '#e9c46a' };
    if (aqi <= 150) return { label: '敏感不佳', color: '#f4a261' };
    return { label: '不健康', color: '#e63946' };
  }
  function uvLabel(uv) {
    if (uv <= 2) return '低';
    if (uv <= 5) return '中';
    if (uv <= 7) return '高';
    if (uv <= 10) return '過量';
    return '危險';
  }

  /* ================= 6. stocks logic （示意數據，非投資建議） ================= */

  var STOCK_DEFS = [
    ['2330', '晶圓代工龍頭', '半導體', 985, 0.0007, 0.017],
    ['2317', '電子組裝大廠', '電子製造', 205, 0.0004, 0.015],
    ['2454', '手機晶片設計', '半導體', 1280, 0.0005, 0.021],
    ['2382', 'AI 伺服器廠', '電子製造', 315, 0.0008, 0.024],
    ['2881', '金控甲', '金融', 92, 0.0003, 0.011],
    ['2882', '金控乙', '金融', 68, 0.0003, 0.010],
    ['2891', '金控丙', '金融', 41, 0.0002, 0.010],
    ['1301', '塑化龍頭', '傳產', 72, 0.0001, 0.012],
    ['1303', '塑化二哥', '傳產', 66, 0.0001, 0.012],
    ['2002', '鋼鐵龍頭', '傳產', 26, 0.0001, 0.013],
    ['1216', '食品龍頭', '食品', 84, 0.0002, 0.008],
    ['2912', '零售通路', '零售', 268, 0.0003, 0.012],
    ['3008', '光學鏡頭', '光電', 2520, 0.0006, 0.022],
    ['2308', '電源供應器', '電子零組件', 385, 0.0005, 0.016],
    ['3711', '封測大廠', '半導體', 168, 0.0004, 0.018],
    ['2412', '電信龍頭', '電信', 128, 0.0002, 0.007],
    ['3045', '電信二哥', '電信', 108, 0.0001, 0.007],
    ['2603', '航運龍頭', '航運', 172, 0.0002, 0.026],
    ['2615', '航運二哥', '航運', 82, 0.0002, 0.025],
    ['2618', '航空公司', '航運', 24, 0.0003, 0.019],
    ['2207', '汽車龍頭', '汽車', 640, 0.0002, 0.014],
    ['6505', '石化能源', '能源', 118, 0.0001, 0.011],
    ['9910', '鞋業代工', '傳產', 42, 0.0003, 0.015],
    ['0050', '市值型 ETF（示意）', 'ETF', 198, 0.0004, 0.010]
  ];
  function stockSeries(def, days, endKey) {
    var code = def[0], startPrice = def[3], drift = def[4], vol = def[5];
    var n = days || 90;
    var rng = rngFrom('stock:' + code + ':' + (endKey || todayKey(0)));
    var price = startPrice * Math.exp(-drift * n + rngGauss(rng) * vol * 2);
    var series = [];
    for (var i = 0; i < n; i++) {
      var open = price;
      var shock = rngGauss(rng) * vol;
      var close = open * Math.exp(drift + shock);
      var high = Math.max(open, close) * (1 + Math.abs(rngGauss(rng)) * vol * 0.45);
      var low = Math.min(open, close) * (1 - Math.abs(rngGauss(rng)) * vol * 0.45);
      var volume = Math.round((9000 + Math.abs(shock) / vol * 14000) *
        (0.55 + rng() * 1.1) * (startPrice > 500 ? 0.35 : 1));
      series.push({
        date: todayKeyFrom(endKey || todayKey(0), i - n + 1),
        open: round2(open), high: round2(high), low: round2(low),
        close: round2(close), volume: volume
      });
      price = close;
    }
    return series;
  }
  function movingAverage(series, period) {
    var out = [];
    var sum = 0;
    for (var i = 0; i < series.length; i++) {
      sum += series[i].close;
      if (i >= period) sum -= series[i - period].close;
      out.push(i >= period - 1 ? round2(sum / period) : null);
    }
    return out;
  }
  function stockQuote(def, endKey) {
    var series = stockSeries(def, 90, endKey);
    var last = series[series.length - 1];
    var prev = series[series.length - 2] || last;
    var change = round2(last.close - prev.close);
    var changePct = prev.close ? round2(change / prev.close * 100) : 0;
    var ma5 = movingAverage(series, 5);
    var ma20 = movingAverage(series, 20);
    var high90 = Math.max.apply(null, series.map(function (d) { return d.high; }));
    var low90 = Math.min.apply(null, series.map(function (d) { return d.low; }));
    return {
      code: def[0], name: def[1], sector: def[2],
      price: last.close, open: last.open, high: last.high, low: last.low,
      volume: last.volume, change: change, changePct: changePct,
      ma5: ma5[ma5.length - 1], ma20: ma20[ma20.length - 1],
      high90: high90, low90: low90, series: series
    };
  }
  function allQuotes(endKey) {
    return STOCK_DEFS.map(function (def) { return stockQuote(def, endKey); });
  }
  function marketIndex(endKey) {
    var quotes = allQuotes(endKey);
    var avgPct = quotes.reduce(function (a, q) { return a + q.changePct; }, 0) / quotes.length;
    var rng = rngFrom('index:' + (endKey || todayKey(0)));
    var base = 22850 + rngRange(rng, -240, 240);
    var value = round1(base * (1 + avgPct / 100));
    var up = quotes.filter(function (q) { return q.change > 0; }).length;
    var down = quotes.filter(function (q) { return q.change < 0; }).length;
    return {
      name: '加權指數（示意）', value: value,
      change: round1(value - base), changePct: round2(avgPct),
      up: up, down: down, flat: quotes.length - up - down,
      turnoverYi: Math.round(rngRange(rng, 2600, 4800))
    };
  }
  function screenStocks(quotes, filters) {
    var f = filters || {};
    return quotes.filter(function (q) {
      if (f.sector && f.sector !== '全部' && q.sector !== f.sector) return false;
      if (f.minChangePct != null && q.changePct < f.minChangePct) return false;
      if (f.maxChangePct != null && q.changePct > f.maxChangePct) return false;
      if (f.minVolume != null && q.volume < f.minVolume) return false;
      if (f.aboveMa20 && !(q.ma20 && q.price > q.ma20)) return false;
      if (f.query) {
        var hay = q.code + ' ' + q.name;
        if (hay.indexOf(f.query) < 0) return false;
      }
      return true;
    }).sort(function (a, b) {
      var key = f.sortBy || 'changePct';
      return (b[key] || 0) - (a[key] || 0);
    });
  }
  /* Portfolio simulator: virtual cash, positions, trade log. */
  function newPortfolio(cash) {
    return { cash: cash == null ? 1000000 : cash, positions: {}, trades: [] };
  }
  function portfolioTrade(pf, quote, side, shares, ts) {
    shares = Math.floor(Number(shares));
    if (!quote || !isFinite(shares) || shares <= 0) {
      return { ok: false, error: '股數需為正整數' };
    }
    var price = quote.price;
    var feeRate = 0.001425;
    var taxRate = 0.003;
    var gross = price * shares;
    if (side === 'buy') {
      var fee = Math.max(20, Math.round(gross * feeRate));
      var cost = gross + fee;
      if (cost > pf.cash) return { ok: false, error: '虛擬資金不足，需要 ' + fmtInt(cost) + ' 元' };
      pf.cash -= cost;
      var pos = pf.positions[quote.code] || { code: quote.code, name: quote.name, shares: 0, avgCost: 0 };
      pos.avgCost = (pos.avgCost * pos.shares + cost) / (pos.shares + shares);
      pos.shares += shares;
      pf.positions[quote.code] = pos;
      pf.trades.unshift({ ts: ts || Date.now(), side: 'buy', code: quote.code,
        name: quote.name, price: price, shares: shares, fee: fee, tax: 0, amount: -cost });
      return { ok: true, fee: fee, amount: cost };
    }
    if (side === 'sell') {
      var held = pf.positions[quote.code];
      if (!held || held.shares < shares) {
        return { ok: false, error: '持有股數不足（目前 ' + (held ? held.shares : 0) + ' 股）' };
      }
      var fee2 = Math.max(20, Math.round(gross * feeRate));
      var tax = Math.round(gross * taxRate);
      var proceeds = gross - fee2 - tax;
      var realized = proceeds - held.avgCost * shares;
      pf.cash += proceeds;
      held.shares -= shares;
      if (held.shares <= 0) delete pf.positions[quote.code];
      pf.trades.unshift({ ts: ts || Date.now(), side: 'sell', code: quote.code,
        name: quote.name, price: price, shares: shares, fee: fee2, tax: tax,
        amount: proceeds, realized: round2(realized) });
      return { ok: true, fee: fee2, tax: tax, amount: proceeds, realized: round2(realized) };
    }
    return { ok: false, error: '未知交易方向' };
  }
  function portfolioSummary(pf, quotesByCode) {
    var holdingsValue = 0;
    var costBasis = 0;
    var rows = Object.keys(pf.positions).map(function (code) {
      var pos = pf.positions[code];
      var q = quotesByCode[code];
      var price = q ? q.price : pos.avgCost;
      var value = price * pos.shares;
      var cost = pos.avgCost * pos.shares;
      holdingsValue += value;
      costBasis += cost;
      return {
        code: code, name: pos.name, shares: pos.shares,
        avgCost: round2(pos.avgCost), price: price,
        value: Math.round(value), pnl: Math.round(value - cost),
        pnlPct: cost ? round2((value - cost) / cost * 100) : 0
      };
    }).sort(function (a, b) { return b.value - a.value; });
    var total = pf.cash + holdingsValue;
    return {
      cash: Math.round(pf.cash),
      holdingsValue: Math.round(holdingsValue),
      total: Math.round(total),
      unrealized: Math.round(holdingsValue - costBasis),
      unrealizedPct: costBasis ? round2((holdingsValue - costBasis) / costBasis * 100) : 0,
      rows: rows
    };
  }

  /* ================= 7. news logic （虛構示意新聞） ================= */

  var NEWS_CATEGORIES = ['科技', '生活', '文化', '運動', '財經示意', '地方'];
  var NEWS_SEEDS = [
    ['科技', '本地團隊發表離線翻譯小工具', '可在無網路環境即時翻譯路標與菜單', ['AI', '工具', '離線']],
    ['科技', '校園機器人競賽落幕', '學生以回收零件打造送餐機器人', ['機器人', '教育', '競賽']],
    ['科技', '開源地圖社群更新步道資料', '志工逐段校正山區步道座標', ['開源', '地圖', '社群']],
    ['科技', '新型電池材料實驗有進展', '研究團隊公布循環壽命測試結果', ['電池', '研究', '能源']],
    ['科技', '圖書館推出數位借閱新制', '電子書借閱期限彈性調整', ['圖書館', '電子書', '數位']],
    ['科技', '農民用感測器照顧茶園', '土壤濕度資料協助灌溉決策', ['農業', '感測器', '茶']],
    ['生活', '社區共餐計畫擴大辦理', '長者與志工一起下廚共食', ['社區', '長者', '共餐']],
    ['生活', '城市綠廊新增休憩節點', '樹蔭下增設座椅與飲水機', ['公園', '城市', '休閒']],
    ['生活', '手作市集週末登場', '在地職人帶來陶器與編織作品', ['市集', '手作', '週末']],
    ['生活', '睡眠衛生講座開放報名', '醫師分享作息調整原則（一般資訊）', ['睡眠', '健康', '講座']],
    ['生活', '舊衣回收再製工作坊', '把牛仔褲改成實用提袋', ['回收', '環保', '手作']],
    ['生活', '社區圖書角徵求志工', '每週兩小時陪孩子閱讀', ['閱讀', '志工', '社區']],
    ['文化', '老戲院修復後重新開放', '首場放映經典修復影片', ['電影', '古蹟', '修復']],
    ['文化', '地方文史展揭幕', '展出百年前的生活器物', ['展覽', '歷史', '地方']],
    ['文化', '傳統樂器走進校園', '藝師親自示範演奏技巧', ['音樂', '教育', '傳統']],
    ['文化', '詩歌朗讀夜吸引年輕族群', '開放麥克風時段報名踴躍', ['詩歌', '活動', '青年']],
    ['文化', '廟宇彩繪修復完成', '修復師分享顏料考證過程', ['廟宇', '修復', '工藝']],
    ['文化', '方言故事採集計畫啟動', '邀請耆老錄製口述歷史', ['方言', '口述', '保存']],
    ['運動', '城市路跑開放報名', '今年新增親子組與夜跑組', ['路跑', '活動', '城市']],
    ['運動', '校際籃球聯賽開打', '首戰由地主隊險勝作收', ['籃球', '校園', '聯賽']],
    ['運動', '登山步道維護完成', '危險路段增設扶手與指標', ['登山', '步道', '安全']],
    ['運動', '社區羽球場夜間開放', '照明升級後使用率提升', ['羽球', '社區', '場地']],
    ['運動', '青少年游泳訓練營招生', '強調水域安全與自救技能', ['游泳', '青少年', '安全']],
    ['運動', '自行車環島分享會', '騎士暢談補給與路線規劃', ['自行車', '環島', '分享']],
    ['財經示意', '示意市場今日震盪整理', '虛擬指數小幅波動（示意數據）', ['市場', '示意', '指數']],
    ['財經示意', '小店家數位支付普及', '行動支付使用率持續上升（示意）', ['支付', '店家', '數位']],
    ['財經示意', '青年創業貸款說明會', '介紹申請流程與文件準備', ['創業', '貸款', '青年']],
    ['財經示意', '農產品產地直送平台上線', '縮短產地到餐桌的距離', ['農業', '平台', '直送']],
    ['財經示意', '觀光旅宿訂房熱度回升', '假日住房率優於去年同期（示意）', ['觀光', '旅宿', '假日']],
    ['財經示意', '節能家電補助開放申請', '汰舊換新最高補助金額公布', ['節能', '補助', '家電']],
    ['地方', '漁港清晨拍賣熱鬧', '當季魚獲量穩定供應市場', ['漁港', '市場', '清晨']],
    ['地方', '老街招牌統一整修', '保留手寫字體與歷史風貌', ['老街', '整修', '風貌']],
    ['地方', '溪流生態調查公布', '記錄到多種原生魚類', ['溪流', '生態', '調查']],
    ['地方', '偏鄉巡迴醫療車出發', '提供基礎檢查與衛教諮詢', ['醫療', '偏鄉', '巡迴']],
    ['地方', '梯田灌溉水圳修復', '農民合力清淤與補強堤岸', ['梯田', '水圳', '農業']],
    ['地方', '小鎮車站彩繪完成', '以在地風景為主題創作', ['車站', '彩繪', '小鎮']]
  ];
  var NEWS_BODY_PARTS = [
    '活動現場氣氛熱絡，參與者表示收穫豐富。主辦單位指出，這項計畫籌備多時，結合了在地團體與志工的力量，希望讓更多人認識這個主題。',
    '受訪者提到，過去這類資源相對有限，如今有了新的管道，使用上方便許多。也有人建議，未來可以擴大辦理，讓偏遠地區的居民也能參與。',
    '相關單位表示，後續將持續追蹤成效，並蒐集民眾意見作為調整依據。若反應良好，不排除加開場次或延長辦理時間。',
    '專家認為，這樣的嘗試值得肯定，但也提醒要留意長期維護與人力安排，才能讓好事持續下去，而不是曇花一現。',
    '現場也安排了互動體驗區，大人小孩都玩得不亦樂乎。工作人員說，看到大家的笑容，就是最好的回報。',
    '據了解，下一階段將與學校合作，把內容帶進課堂，讓學生從小建立相關觀念。詳細資訊將公布於官方網站（虛構示意）。'
  ];
  function newsArticles() {
    return NEWS_SEEDS.map(function (seed, i) {
      var rng = rngFrom('news:' + i);
      var bodyParts = [];
      var partCount = rngInt(rng, 3, 5);
      var used = {};
      for (var k = 0; k < partCount; k++) {
        var idx = Math.floor(rng() * NEWS_BODY_PARTS.length) % NEWS_BODY_PARTS.length;
        if (used[idx]) idx = (idx + 1) % NEWS_BODY_PARTS.length;
        used[idx] = true;
        bodyParts.push(NEWS_BODY_PARTS[idx]);
      }
      var body = seed[1] + '。' + seed[2] + '，引起各界關注。\n\n' + bodyParts.join('\n\n');
      return {
        id: 'news-' + i,
        cat: seed[0],
        title: seed[1],
        summary: seed[2],
        tags: seed[3].slice(),
        body: body,
        author: rngPick(rng, ['王小明', '李佳穎', '陳志豪', '林美玉', '張家瑋', '編輯部']),
        publishedAt: Date.now() - Math.floor(rng() * 6 * 86400000) - i * 3600000,
        views: rngInt(rng, 320, 48000)
      };
    }).sort(function (a, b) { return b.publishedAt - a.publishedAt; });
  }
  function readingMinutes(text) {
    var chars = String(text || '').replace(/\s/g, '').length;
    return Math.max(1, Math.round(chars / 420));
  }
  function relatedArticles(article, all, count) {
    return all.filter(function (a) { return a.id !== article.id; })
      .map(function (a) {
        var overlap = a.tags.filter(function (t) {
          return article.tags.indexOf(t) >= 0;
        }).length;
        var score = overlap * 3 + (a.cat === article.cat ? 2 : 0);
        return { article: a, score: score };
      })
      .filter(function (r) { return r.score > 0; })
      .sort(function (a, b) { return b.score - a.score; })
      .slice(0, count || 4)
      .map(function (r) { return r.article; });
  }
  function dailyEdition(articles, dateKey) {
    var shuffled = shuffleSeeded(articles, 'edition:' + (dateKey || todayKey(0)));
    var picks = [];
    var seenCats = {};
    shuffled.forEach(function (a) {
      if (picks.length < 6 && !seenCats[a.cat]) {
        picks.push(a);
        seenCats[a.cat] = true;
      }
    });
    shuffled.forEach(function (a) {
      if (picks.length < 8 && picks.indexOf(a) < 0) picks.push(a);
    });
    return picks;
  }
  function searchNews(articles, query, cat) {
    var q = trim(query);
    return articles.filter(function (a) {
      if (cat && cat !== '全部' && a.cat !== cat) return false;
      if (!q) return true;
      var hay = a.title + ' ' + a.summary + ' ' + a.tags.join(' ') + ' ' + a.body;
      return hay.indexOf(q) >= 0;
    });
  }

  /* ================= 8. ebook logic ================= */
  /* Eight original short books. Chapter prose is assembled from authored
     sentence pools per theme with a seeded order, keeping text a minority
     of the file while every chapter reads as continuous zh prose. */

  var BOOK_DEFS = [
    { id: 'lighthouse', title: '燈塔守望者', author: '沈海音', cat: '小說', theme: 'sea',
      chapters: ['霧起的夜晚', '燈與信', '退潮之後'] },
    { id: 'tea-mountain', title: '茶山四季', author: '高山青', cat: '散文', theme: 'mountain',
      chapters: ['春茶', '夏日的雲', '冬藏'] },
    { id: 'old-street', title: '老街的下午', author: '周文彬', cat: '散文', theme: 'street',
      chapters: ['騎樓下', '老店的招牌', '黃昏市場'] },
    { id: 'star-mail', title: '星郵局', author: '藍小宇', cat: '童話', theme: 'star',
      chapters: ['不會寄到的信', '郵差阿星', '最亮的那顆'] },
    { id: 'river-notes', title: '溪流筆記', author: '林水清', cat: '自然', theme: 'river',
      chapters: ['源頭', '石頭與魚', '出海口'] },
    { id: 'night-market', title: '夜市人生味', author: '阿珍', cat: '生活', theme: 'market',
      chapters: ['開攤之前', '人情味', '收攤的燈'] },
    { id: 'train-window', title: '火車窗外', author: '陳行遠', cat: '小說', theme: 'train',
      chapters: ['出發', '過橋', '終點站'] },
    { id: 'garden-letter', title: '給花園的信', author: '葉小滿', cat: '散文', theme: 'garden',
      chapters: ['播種', '等待發芽', '花開的時候'] }
  ];
  var THEME_SENTENCES = {
    sea: ['海浪拍打礁石的聲音，像一封永遠寫不完的信。', '守塔人把燈擦得雪亮，彷彿那是他對遠方船隻的承諾。',
      '霧從海面升起時，整個世界只剩下燈塔的光圈。', '他想起年輕時出海的日子，鹽味還留在記憶裡。',
      '退潮後，潮間帶露出小小的宇宙，螃蟹與貝殼各忙各的。', '夜裡的海不是黑的，它是深藍色，藏著星星的倒影。',
      '一艘漁船鳴了笛，像是向燈塔道謝。', '他把今天的海況寫進日誌，字跡工整得像刻在石頭上。',
      '風轉了向，明天大概是個晴天。', '燈塔的光轉了一圈，又一圈，時間在這裡走得很慢。'],
    mountain: ['清晨的茶園還帶著露水，葉尖閃著微光。', '採茶的手要輕，嫩芽怕疼，也怕熱。',
      '雲從山谷升起，把整座山包進柔軟的白裡。', '阿嬤說，茶的好壞，三分在山，七分在心。',
      '夏日的午後雷陣雨來得急，去得也快。', '製茶廠裡瀰漫著青草與陽光混合的香氣。',
      '冬天茶樹休眠，山也跟著安靜下來。', '老茶樹的根扎得很深，像記得每一年的雨。',
      '一杯茶端上來，熱氣裡有整座山的四季。', '山路彎彎，每個轉角都有新的風景。'],
    street: ['騎樓下躲雨的人們，彼此交換著微笑。', '老店的招牌是手寫的，筆畫裡有歲月的力道。',
      '下午三點，陽光斜斜地切進巷子。', '賣豆花的阿伯記得每個老客人的口味。',
      '磚牆上的藤蔓爬了幾十年，爬成了街的記憶。', '黃昏市場的人聲，像一首熱鬧的合唱。',
      '小孩在騎樓下追逐，笑聲撞在柱子上彈回來。', '老街不急著變新，它有自己的步調。',
      '一家店關了，又一家店開了，街道繼續呼吸。', '走在老街上，腳步會不自覺地放慢。'],
    star: ['星郵局只在夜裡開門，郵筒是銀色的。', '阿星背著郵袋，沿著銀河慢慢走。',
      '有些信寫給很遠的人，有些信寫給過去的自己。', '月亮是郵局的老闆娘，她總是笑瞇瞇的。',
      '一顆流星劃過，那是加急件，必須趕快送達。', '小女孩把願望折成紙鶴，放進郵筒裡。',
      '星星們收到信，會眨眨眼睛表示感謝。', '阿星說，最亮的那顆星，住著最想念的人。',
      '雲朵是郵局的窗簾，拉開就能看見人間。', '天亮之前，阿星把最後一封信送到夢裡。'],
    river: ['溪水從高山出發，帶著石頭的涼意。', '魚兒逆流而上，像在讀一首倒著的詩。',
      '石頭被水磨圓了脾氣，變得溫潤。', '岸邊的蕨類把影子投進水裡，搖搖晃晃。',
      '雨後的溪流聲音變大，像在講述山上的消息。', '蜻蜓停在水面上，翅膀閃著金屬的光。',
      '老漁夫說，看水色就知道明天的天氣。', '溪流經過村莊，帶走故事，也留下故事。',
      '出海口的風帶著鹹味，水與海在此相遇。', '每一條溪，最後都成為海的一部分。'],
    market: ['開攤之前，夜市還在打哈欠。', '油鍋熱起來，香氣就是最好的招牌。',
      '老闆記得客人不要香菜，也記得誰剛失戀。', '人情味是夜市最不缺的調味料。',
      '小孩踮著腳看糖葫蘆，眼睛比糖還亮。', '下雨天生意淡，老闆就多聊幾句天。',
      '收攤的燈一盞盞熄滅，街道恢復安靜。', '夜市的人生，酸甜苦辣都在一條街上。',
      '一碗熱湯下肚，疲憊就退了一半。', '明天同一時間，攤子還會在這裡等你。'],
    train: ['火車出發時，月台上的人揮著手。', '窗外的田野一格一格往後退。',
      '她把額頭貼在玻璃上，看雲追著火車跑。', '過橋的時候，河水在腳下閃閃發亮。',
      '車廂裡有人睡著，有人在讀一本舊書。', '便當的香氣飄過走道，喚醒了午後的胃。',
      '隧道裡短暫的黑暗，讓人想起心事。', '遠方的山越來越近，又越來越遠。',
      '終點站到了，故事卻好像才剛開始。', '旅行教會人的，是告別與期待。'],
    garden: ['播種那天，她把願望也一起埋進土裡。', '等待發芽的日子，每天都要去看一眼。',
      '第一片嫩葉探出頭時，她高興得像中了獎。', '澆水要慢，讓土有時間喝飽。',
      '蝴蝶來了又走，留下花粉的信。', '雜草也是生命，只是長錯了地方。',
      '花開的時候，整個院子都亮了起來。', '她寫信給花園，謝謝它陪自己走過低潮。',
      '秋天收種子，把明年的希望裝進紙袋。', '園藝教人耐心，也教人放手。']
  };
  function bookChapterText(book, chapterIdx) {
    var sentences = THEME_SENTENCES[book.theme] || THEME_SENTENCES.sea;
    var rng = rngFrom('book:' + book.id + ':' + chapterIdx);
    var order = shuffleSeeded(sentences.map(function (_, i) { return i; }),
      'book-order:' + book.id + ':' + chapterIdx);
    var paragraphs = [];
    var perPara = 4;
    for (var p = 0; p < 4; p++) {
      var para = '';
      for (var s = 0; s < perPara; s++) {
        para += sentences[order[(p * perPara + s) % order.length]];
      }
      paragraphs.push(para);
    }
    void rng;
    return paragraphs.join('\n\n');
  }
  function ebookLibrary() {
    return BOOK_DEFS.map(function (def) {
      var chapters = def.chapters.map(function (title, i) {
        return { title: title, text: bookChapterText(def, i) };
      });
      var totalChars = chapters.reduce(function (a, c) { return a + c.text.length; }, 0);
      return { id: def.id, title: def.title, author: def.author, cat: def.cat,
        theme: def.theme, chapters: chapters, totalChars: totalChars };
    });
  }
  function paginateText(text, charsPerPage) {
    var size = Math.max(60, charsPerPage || 520);
    var clean = String(text || '');
    if (!clean) return [''];
    var pages = [];
    var i = 0;
    while (i < clean.length) {
      var end = Math.min(clean.length, i + size);
      if (end < clean.length) {
        var windowText = clean.slice(i, end);
        var breakAt = Math.max(windowText.lastIndexOf('\n'),
          windowText.lastIndexOf('。'), windowText.lastIndexOf('！'),
          windowText.lastIndexOf('？'));
        if (breakAt > size * 0.55) end = i + breakAt + 1;
      }
      pages.push(clean.slice(i, end));
      i = end;
    }
    return pages;
  }
  function bookPages(book, charsPerPage) {
    var pages = [];
    book.chapters.forEach(function (chapter, ci) {
      paginateText(chapter.text, charsPerPage).forEach(function (text, pi) {
        pages.push({ chapter: ci, chapterTitle: chapter.title,
          pageInChapter: pi, text: text });
      });
    });
    return pages;
  }
  function readingProgress(book, pageIndex, totalPages) {
    if (!totalPages) return 0;
    return clamp(Math.round((pageIndex + 1) / totalPages * 100), 0, 100);
  }
  function searchInBook(book, query) {
    var q = trim(query);
    if (!q) return [];
    var hits = [];
    book.chapters.forEach(function (chapter, ci) {
      var idx = chapter.text.indexOf(q);
      var guard = 0;
      while (idx >= 0 && guard < 20) {
        hits.push({
          chapter: ci,
          chapterTitle: chapter.title,
          index: idx,
          snippet: chapter.text.slice(Math.max(0, idx - 18), idx + q.length + 18)
        });
        idx = chapter.text.indexOf(q, idx + q.length);
        guard++;
      }
    });
    return hits;
  }
  function dictionaryStub(word) {
    var w = trim(word);
    if (!w) return null;
    var isCjk = /[\u4e00-\u9fff]/.test(w);
    return {
      word: w,
      length: w.length,
      kind: isCjk ? '中文詞彙' : '英文單字',
      note: '字典為示意功能：目前僅顯示詞長與類型，完整釋義尚未收錄。',
      strokesHint: isCjk ? '約 ' + (w.length * 9) + ' 畫（示意估計）' : '音節約 ' +
        Math.max(1, Math.round(w.length / 3)) + ' 個（示意估計）'
    };
  }

  /* ================= 9. vault logic （本機示意，非真正加密保管） ================= */

  var COMMON_PASSWORDS = ['123456', 'password', '12345678', 'qwerty', 'abc123',
    '111111', '123123', 'admin', 'letmein', 'iloveyou', 'monkey', 'dragon',
    'football', 'sunshine', 'master', 'shadow', 'superman', 'trustno1',
    '123456789', '12345', '1234567', 'password1', 'qwerty123', '000000',
    '1q2w3e4r', 'zxcvbnm', 'asdfgh', '123qwe', 'a123456', '88888888'];
  function simpleHash(str) {
    var h1 = hashStr('kos-vault-a:' + str);
    var h2 = hashStr('kos-vault-b:' + str + ':' + h1);
    return ('0000000' + h1.toString(16)).slice(-8) +
      ('0000000' + h2.toString(16)).slice(-8);
  }
  function keystreamBytes(key, length, nonce) {
    var bytes = [];
    var counter = 0;
    while (bytes.length < length) {
      var block = simpleHash(key + '|' + nonce + '|' + counter);
      for (var i = 0; i < block.length && bytes.length < length; i += 2) {
        bytes.push(parseInt(block.substr(i, 2), 16));
      }
      counter++;
    }
    return bytes;
  }
  function utf8Encode(str) {
    var out = [];
    var s = unescape(encodeURIComponent(String(str)));
    for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 0xff);
    return out;
  }
  function utf8Decode(bytes) {
    var s = '';
    bytes.forEach(function (b) { s += String.fromCharCode(b); });
    try { return decodeURIComponent(escape(s)); } catch (e) { return s; }
  }
  var B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function bytesToBase64(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var a = bytes[i];
      var b = i + 1 < bytes.length ? bytes[i + 1] : 0;
      var c = i + 2 < bytes.length ? bytes[i + 2] : 0;
      out += B64_CHARS.charAt(a >> 2);
      out += B64_CHARS.charAt(((a & 3) << 4) | (b >> 4));
      out += i + 1 < bytes.length ? B64_CHARS.charAt(((b & 15) << 2) | (c >> 6)) : '=';
      out += i + 2 < bytes.length ? B64_CHARS.charAt(c & 63) : '=';
    }
    return out;
  }
  function base64ToBytes(b64) {
    var clean = String(b64 || '').replace(/[^A-Za-z0-9+/=]/g, '');
    var out = [];
    for (var i = 0; i < clean.length; i += 4) {
      var a = B64_CHARS.indexOf(clean.charAt(i));
      var b = B64_CHARS.indexOf(clean.charAt(i + 1));
      var c = clean.charAt(i + 2) === '=' ? -1 : B64_CHARS.indexOf(clean.charAt(i + 2));
      var d = clean.charAt(i + 3) === '=' ? -1 : B64_CHARS.indexOf(clean.charAt(i + 3));
      if (a < 0 || b < 0) break;
      out.push(((a << 2) | (b >> 4)) & 0xff);
      if (c >= 0) out.push((((b & 15) << 4) | (c >> 2)) & 0xff);
      if (d >= 0) out.push((((c & 3) << 6) | d) & 0xff);
    }
    return out;
  }
  /* XOR + keystream obfuscation. 示意 only — NOT real encryption. */
  function vaultEncrypt(plain, masterKey, nonce) {
    var n = nonce || simpleHash(String(Date.now()) + ':' + Math.random()).slice(0, 8);
    var bytes = utf8Encode(plain);
    var stream = keystreamBytes(masterKey, bytes.length, n);
    var cipher = bytes.map(function (b, i) { return b ^ stream[i]; });
    return 'kv1.' + n + '.' + bytesToBase64(cipher);
  }
  function vaultDecrypt(payload, masterKey) {
    var parts = String(payload || '').split('.');
    if (parts.length !== 3 || parts[0] !== 'kv1') {
      throw new Error('格式不符（非 kv1 示意密文）');
    }
    var cipher = base64ToBytes(parts[2]);
    var stream = keystreamBytes(masterKey, cipher.length, parts[1]);
    var plain = cipher.map(function (b, i) { return b ^ stream[i]; });
    return utf8Decode(plain);
  }
  function passwordEntropy(pw) {
    var s = String(pw || '');
    if (!s) return 0;
    var pool = 0;
    if (/[a-z]/.test(s)) pool += 26;
    if (/[A-Z]/.test(s)) pool += 26;
    if (/[0-9]/.test(s)) pool += 10;
    if (/[^a-zA-Z0-9]/.test(s)) pool += 33;
    if (/[\u4e00-\u9fff]/.test(s)) pool += 3000;
    var bits = s.length * Math.log2(Math.max(2, pool));
    if (COMMON_PASSWORDS.indexOf(s.toLowerCase()) >= 0) bits = Math.min(bits, 8);
    if (/^(.)\1+$/.test(s)) bits = Math.min(bits, 10);
    if (/^(012|123|234|345|456|567|678|789|abc|qwe)/i.test(s)) bits *= 0.72;
    return Math.round(bits);
  }
  function passwordStrength(pw) {
    var bits = passwordEntropy(pw);
    var common = COMMON_PASSWORDS.indexOf(String(pw || '').toLowerCase()) >= 0;
    var level, label;
    if (bits < 28) { level = 0; label = '非常弱'; }
    else if (bits < 45) { level = 1; label = '弱'; }
    else if (bits < 65) { level = 2; label = '普通'; }
    else if (bits < 90) { level = 3; label = '強'; }
    else { level = 4; label = '非常強'; }
    var tips = [];
    if (common) tips.push('這是常見密碼清單中的密碼，極易被猜中');
    if (String(pw).length < 12) tips.push('長度至少 12 字元較安全');
    if (!/[A-Z]/.test(pw) || !/[a-z]/.test(pw)) tips.push('混用大小寫字母');
    if (!/[0-9]/.test(pw)) tips.push('加入數字');
    if (!/[^a-zA-Z0-9]/.test(pw)) tips.push('加入符號');
    return { bits: bits, level: level, label: label, common: common, tips: tips };
  }
  function generatePassword(opts, rng) {
    var o = Object.assign({ length: 16, lower: true, upper: true,
      digits: true, symbols: true, avoidAmbiguous: true }, opts || {});
    var sets = [];
    if (o.lower) sets.push(o.avoidAmbiguous ? 'abcdefghjkmnpqrstuvwxyz' : 'abcdefghijklmnopqrstuvwxyz');
    if (o.upper) sets.push(o.avoidAmbiguous ? 'ABCDEFGHJKMNPQRSTUVWXYZ' : 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    if (o.digits) sets.push(o.avoidAmbiguous ? '23456789' : '0123456789');
    if (o.symbols) sets.push('!@#$%^&*()-_=+[]{}<>?');
    if (!sets.length) sets.push('abcdefghijklmnopqrstuvwxyz');
    var rand = rng || function () {
      try {
        var arr = new Uint32Array(1);
        (globalThis.crypto || {}).getRandomValues(arr);
        return arr[0] / 4294967296;
      } catch (e) { return Math.random(); }
    };
    var length = clamp(Math.floor(o.length) || 16, 4, 64);
    var chars = [];
    sets.forEach(function (set) {
      chars.push(set[Math.floor(rand() * set.length) % set.length]);
    });
    var all = sets.join('');
    while (chars.length < length) {
      chars.push(all[Math.floor(rand() * all.length) % all.length]);
    }
    for (var i = chars.length - 1; i > 0; i--) {
      var j = Math.floor(rand() * (i + 1));
      var tmp = chars[i]; chars[i] = chars[j]; chars[j] = tmp;
    }
    return chars.join('').slice(0, length);
  }
  function breachCheckDemo(pw) {
    var s = String(pw || '');
    var common = COMMON_PASSWORDS.indexOf(s.toLowerCase()) >= 0;
    var rng = rngFrom('breach:' + simpleHash(s));
    return {
      found: common,
      count: common ? rngInt(rng, 12000, 2400000) : 0,
      note: '示意檢查：僅比對本機常見密碼清單，未連線任何外洩資料庫。'
    };
  }
  function vaultEntryId() {
    return 'v' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
  }

  /* ================= 10. whiteboard logic ================= */

  var BOARD_TOOLS = [
    { id: 'pen', label: '筆', icon: '✏️' },
    { id: 'marker', label: '螢光筆', icon: '🖍️' },
    { id: 'eraser', label: '橡皮擦', icon: '🧽' },
    { id: 'line', label: '直線', icon: '／' },
    { id: 'rect', label: '矩形', icon: '▭' },
    { id: 'circle', label: '圓形', icon: '○' },
    { id: 'arrow', label: '箭頭', icon: '➜' },
    { id: 'text', label: '文字', icon: 'T' },
    { id: 'sticky', label: '便利貼', icon: '🗒️' }
  ];
  var BOARD_COLORS = ['#222222', '#e63946', '#f4842c', '#e9c46a', '#2a9d8f',
    '#3d8bfd', '#7b6fd6', '#ef476f', '#ffffff'];
  function newBoard(name) {
    return { id: 'board-' + Date.now().toString(36), name: name || '未命名白板',
      strokes: [], createdAt: Date.now(), updatedAt: Date.now() };
  }
  function boardTemplate(kind) {
    var board = newBoard(kind === 'brainstorm' ? '腦力激盪範本' :
      kind === 'flowchart' ? '流程圖範本' : '九宮格範本');
    function text(x, y, content, size, color) {
      board.strokes.push({ tool: 'text', color: color || '#222222',
        width: 2, points: [{ x: x, y: y }], text: content, fontSize: size || 18 });
    }
    function rect(x, y, w, hh, color) {
      board.strokes.push({ tool: 'rect', color: color || '#3d8bfd', width: 2,
        points: [{ x: x, y: y }, { x: x + w, y: y + hh }] });
    }
    function line(x1, y1, x2, y2, color) {
      board.strokes.push({ tool: 'line', color: color || '#888888', width: 2,
        points: [{ x: x1, y: y1 }, { x: x2, y: y2 }] });
    }
    if (kind === 'brainstorm') {
      text(330, 190, '核心主題', 26, '#e63946');
      board.strokes.push({ tool: 'circle', color: '#e63946', width: 3,
        points: [{ x: 300, y: 140 }, { x: 500, y: 240 }] });
      var branches = [[120, 70, '想法 A'], [560, 70, '想法 B'], [110, 330, '想法 C'],
        [570, 330, '想法 D'], [330, 400, '想法 E']];
      branches.forEach(function (b) {
        line(400, 190, b[0] + 45, b[1] + 18, '#999999');
        rect(b[0], b[1], 110, 44, '#2a9d8f');
        text(b[0] + 16, b[1] + 28, b[2], 17, '#222222');
      });
    } else if (kind === 'flowchart') {
      var steps = ['開始', '輸入資料', '判斷條件', '處理', '輸出結果', '結束'];
      steps.forEach(function (label, i) {
        var y = 36 + i * 74;
        rect(320, y, 170, 48, i === 2 ? '#f4842c' : '#3d8bfd');
        text(352, y + 30, label, 17, '#222222');
        if (i < steps.length - 1) {
          board.strokes.push({ tool: 'arrow', color: '#555555', width: 2,
            points: [{ x: 405, y: y + 48 }, { x: 405, y: y + 74 }] });
        }
      });
      text(520, 214, '否 → 回到輸入', 14, '#e63946');
    } else {
      for (var r = 0; r < 3; r++) {
        for (var c = 0; c < 3; c++) {
          rect(190 + c * 150, 40 + r * 150, 140, 140,
            r === 1 && c === 1 ? '#e63946' : '#3d8bfd');
        }
      }
      text(352, 268, '核心目標', 20, '#e63946');
      text(205, 70, '面向 1', 15); text(355, 70, '面向 2', 15); text(505, 70, '面向 3', 15);
      text(205, 220, '面向 4', 15); text(505, 220, '面向 6', 15);
      text(205, 370, '面向 7', 15); text(355, 370, '面向 8', 15); text(505, 370, '面向 9', 15);
    }
    return board;
  }
  function drawStroke(ctx, stroke) {
    if (!ctx || !stroke || !stroke.points || !stroke.points.length) return;
    ctx.save();
    ctx.strokeStyle = stroke.color || '#222';
    ctx.fillStyle = stroke.color || '#222';
    ctx.lineWidth = stroke.width || 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    var pts = stroke.points;
    if (stroke.tool === 'marker') ctx.globalAlpha = 0.38;
    if (stroke.tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
    }
    if (stroke.tool === 'pen' || stroke.tool === 'marker' || stroke.tool === 'eraser') {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      if (pts.length === 1) ctx.lineTo(pts[0].x + 0.1, pts[0].y + 0.1);
      for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();
    } else if (stroke.tool === 'line' && pts.length >= 2) {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[1].x, pts[1].y);
      ctx.stroke();
    } else if (stroke.tool === 'arrow' && pts.length >= 2) {
      var a = pts[0], b = pts[1];
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      var ang = Math.atan2(b.y - a.y, b.x - a.x);
      var head = 12 + (stroke.width || 2) * 2;
      ctx.beginPath();
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x - head * Math.cos(ang - 0.45), b.y - head * Math.sin(ang - 0.45));
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x - head * Math.cos(ang + 0.45), b.y - head * Math.sin(ang + 0.45));
      ctx.stroke();
    } else if (stroke.tool === 'rect' && pts.length >= 2) {
      var x = Math.min(pts[0].x, pts[1].x);
      var y = Math.min(pts[0].y, pts[1].y);
      var w = Math.abs(pts[1].x - pts[0].x);
      var hh = Math.abs(pts[1].y - pts[0].y);
      ctx.strokeRect(x, y, w, hh);
    } else if (stroke.tool === 'circle' && pts.length >= 2) {
      var cx = (pts[0].x + pts[1].x) / 2;
      var cy = (pts[0].y + pts[1].y) / 2;
      var rx = Math.abs(pts[1].x - pts[0].x) / 2;
      var ry = Math.abs(pts[1].y - pts[0].y) / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (stroke.tool === 'text') {
      ctx.font = '600 ' + (stroke.fontSize || 18) + 'px sans-serif';
      ctx.fillText(stroke.text || '', pts[0].x, pts[0].y);
    } else if (stroke.tool === 'sticky') {
      ctx.fillStyle = stroke.noteColor || '#fff3a6';
      ctx.shadowColor = 'rgba(0,0,0,.25)';
      ctx.shadowBlur = 6;
      ctx.shadowOffsetY = 3;
      ctx.fillRect(pts[0].x, pts[0].y, 150, 110);
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#333';
      ctx.font = '14px sans-serif';
      wrapCanvasText(ctx, stroke.text || '', pts[0].x + 10, pts[0].y + 24, 130, 19, 5);
    }
    ctx.restore();
  }
  function wrapCanvasText(ctx, text, x, y, maxWidth, lineHeight, maxLines) {
    var chars = String(text || '').split('');
    var line = '';
    var lines = 0;
    for (var i = 0; i < chars.length; i++) {
      var test = line + chars[i];
      if (ctx.measureText(test).width > maxWidth && line) {
        ctx.fillText(line, x, y + lines * lineHeight);
        lines++;
        if (lines >= maxLines) return;
        line = chars[i];
      } else {
        line = test;
      }
    }
    if (line && lines < maxLines) ctx.fillText(line, x, y + lines * lineHeight);
  }
  function boardStats(board) {
    var byTool = {};
    (board.strokes || []).forEach(function (s) {
      byTool[s.tool] = (byTool[s.tool] || 0) + 1;
    });
    return { total: (board.strokes || []).length, byTool: byTool };
  }

  /* ================= UI: 1. photos ================= */

  function openPhotos(args, win) {
    var body = rootBox(win);
    var photos = photoLibrary(36);
    var imported = sGet('os2d.photos.imported', []);
    if (Array.isArray(imported)) {
      imported.forEach(function (p) { photos.unshift(p); });
    }
    var edits = sGet('os2d.photos.edits', {}) || {};
    var favorites = sGet('os2d.photos.favorites', {}) || {};
    photos.forEach(function (p) { if (favorites[p.id]) p.favorite = true; });
    var state = { album: '全部', query: '', selected: null, zoom: 1,
      panX: 0, panY: 0, params: defaultEditParams(), mode: 'grid' };

    var bar = h('div', TOOLBAR, null, body);
    h('strong', 'font-size:14px;', '🖼️ 相片', bar);
    var albumSel = selectBox(bar, [{ value: '全部', label: '全部相簿' }], '全部', function (v) {
      state.album = v; renderGrid();
    });
    searchBox(bar, '搜尋相片…', function (q) { state.query = q; renderGrid(); }, 150);
    var favBtn = btn('★ 我的最愛', bar, function () {
      state.album = state.album === '__fav' ? '全部' : '__fav';
      favBtn.setAttribute('style', state.album === '__fav' ? BTN_ON : BTN);
      renderGrid();
    });
    var fileInput = h('input', 'display:none;', null, bar);
    fileInput.type = 'file';
    fileInput.accept = 'image/*';
    btn('匯入圖片', bar, function () { fileInput.click(); });
    h('span', MUTED + 'margin-left:auto;', '程序化生成場景（示意相片庫）', bar);

    var main = h('div', 'flex:1;display:flex;min-height:0;', null, body);
    var gridWrap = h('div', 'flex:1;overflow:auto;padding:10px;min-width:0;', null, main);
    var side = h('div', 'width:248px;flex:0 0 auto;border-left:1px solid rgba(128,128,128,.3);' +
      'overflow:auto;padding:10px;display:none;box-sizing:border-box;', null, main);
    var status = h('div', STATUSBAR, null, body);

    function refreshAlbums() {
      var albums = photoAlbums(photos);
      albumSel.innerHTML = '';
      [{ value: '全部', label: '全部相簿（' + photos.length + '）' }].concat(
        albums.map(function (a) { return { value: a.name, label: a.name + '（' + a.count + '）' }; })
      ).forEach(function (o) {
        var opt = h('option', null, o.label, albumSel);
        opt.value = o.value;
        if (o.value === state.album) opt.selected = true;
      });
    }
    function visiblePhotos() {
      return photos.filter(function (p) {
        if (state.album === '__fav' && !p.favorite) return false;
        if (state.album !== '全部' && state.album !== '__fav' && p.album !== state.album) return false;
        if (state.query && p.title.indexOf(state.query) < 0) return false;
        return true;
      });
    }
    function paintPhoto(canvas, photo, w, hh) {
      var ctx = canvas.getContext('2d');
      if (!ctx) return;
      if (photo.imported && photo.dataUrl) {
        var img = new Image();
        img.onload = function () {
          ctx.fillStyle = '#111';
          ctx.fillRect(0, 0, w, hh);
          var scale = Math.max(w / img.width, hh / img.height);
          var dw = img.width * scale, dh = img.height * scale;
          ctx.drawImage(img, (w - dw) / 2, (hh - dh) / 2, dw, dh);
        };
        img.src = photo.dataUrl;
        return;
      }
      drawScene(ctx, w, hh, photo.scene, 0);
    }
    function renderGrid() {
      state.mode = 'grid';
      side.style.display = 'none';
      gridWrap.innerHTML = '';
      var list = visiblePhotos();
      status.textContent = '共 ' + list.length + ' 張相片 · 點按開啟檢視與編輯';
      if (!list.length) { emptyNote(gridWrap, '沒有符合的相片'); return; }
      var grid = h('div', 'display:grid;grid-template-columns:repeat(auto-fill,minmax(138px,1fr));gap:10px;', null, gridWrap);
      list.forEach(function (photo) {
        var card = h('div', CARD + 'padding:6px;cursor:pointer;', null, grid);
        var thumb = canvasEl(card, 240, 160, 'width:100%;border-radius:6px;display:block;');
        paintPhoto(thumb, photo, 240, 160);
        var titleRow = h('div', 'display:flex;gap:4px;align-items:center;margin-top:5px;', null, card);
        h('span', 'font-size:12px;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
          photo.title, titleRow);
        var star = btn(photo.favorite ? '★' : '☆', titleRow, function (ev) {
          ev.stopPropagation();
          photo.favorite = !photo.favorite;
          favorites[photo.id] = photo.favorite;
          sSet('os2d.photos.favorites', favorites);
          renderGrid();
        });
        star.style.padding = '1px 6px';
        h('div', MUTED, photo.album + ' · ' + fmtDate(photo.takenAt), card);
        card.addEventListener('click', function () { openViewer(photo); });
      });
    }
    function openViewer(photo) {
      state.selected = photo;
      state.mode = 'view';
      state.zoom = 1; state.panX = 0; state.panY = 0;
      state.params = Object.assign(defaultEditParams(), clone(edits[photo.id] || {}));
      side.style.display = 'block';
      gridWrap.innerHTML = '';
      var top = h('div', 'display:flex;gap:6px;align-items:center;margin-bottom:8px;flex-wrap:wrap;', null, gridWrap);
      btn('← 返回相簿', top, renderGrid);
      h('strong', 'font-size:14px;', photo.title, top);
      h('span', MUTED, photo.album + ' · ' + fmtDate(photo.takenAt), top);
      var stage = h('div', 'position:relative;overflow:hidden;border-radius:10px;' +
        'background:#0c0e13;min-height:300px;cursor:grab;', null, gridWrap);
      var viewCanvas = canvasEl(stage, 760, 500, 'width:100%;display:block;');
      var histCanvas = canvasEl(gridWrap, 760, 110,
        'width:100%;margin-top:8px;border:1px solid rgba(128,128,128,.3);border-radius:8px;');
      var statsLine = h('div', MUTED + 'margin-top:5px;', '', gridWrap);

      var baseImage = null;
      function captureBase(cb) {
        var off = document.createElement('canvas');
        off.width = 760; off.height = 500;
        var ctx = off.getContext('2d');
        if (photo.imported && photo.dataUrl) {
          var img = new Image();
          img.onload = function () {
            ctx.fillStyle = '#111';
            ctx.fillRect(0, 0, 760, 500);
            var scale = Math.max(760 / img.width, 500 / img.height);
            ctx.drawImage(img, (760 - img.width * scale) / 2,
              (500 - img.height * scale) / 2, img.width * scale, img.height * scale);
            finish();
          };
          img.onerror = finish;
          img.src = photo.dataUrl;
        } else {
          drawScene(ctx, 760, 500, photo.scene, 0);
          finish();
        }
        function finish() {
          try {
            var idata = ctx.getImageData(0, 0, 760, 500);
            baseImage = { data: idata.data, width: 760, height: 500 };
          } catch (e) { baseImage = makeImage(760, 500, [40, 40, 48, 255]); }
          cb();
        }
      }
      function renderEdited() {
        if (!baseImage) return;
        var edited = applyEditParams(baseImage, state.params);
        var ctx = viewCanvas.getContext('2d');
        if (viewCanvas.width !== edited.width) {
          viewCanvas.width = edited.width;
          viewCanvas.height = edited.height;
        }
        var tmp = document.createElement('canvas');
        tmp.width = edited.width; tmp.height = edited.height;
        tmp.getContext('2d').putImageData(
          new ImageData(new Uint8ClampedArray(edited.data), edited.width, edited.height), 0, 0);
        ctx.save();
        ctx.fillStyle = '#0c0e13';
        ctx.fillRect(0, 0, viewCanvas.width, viewCanvas.height);
        ctx.translate(viewCanvas.width / 2 + state.panX, viewCanvas.height / 2 + state.panY);
        ctx.scale(state.zoom, state.zoom);
        ctx.drawImage(tmp, -edited.width / 2, -edited.height / 2);
        ctx.restore();
        drawHistogram(edited);
        var st = imageStats(edited);
        statsLine.textContent = '平均亮度 ' + st.meanLum + ' · 暗部裁切 ' + st.shadowClipPct +
          '% · 亮部裁切 ' + st.highlightClipPct + '% · ' + st.exposureHint;
        status.textContent = photo.title + ' · 縮放 ' + Math.round(state.zoom * 100) +
          '%（滾輪縮放、拖曳平移）';
      }
      function drawHistogram(img) {
        var ctx = histCanvas.getContext('2d');
        var hist = histogram(img);
        var w = histCanvas.width, hh = histCanvas.height;
        ctx.clearRect(0, 0, w, hh);
        ctx.fillStyle = 'rgba(128,128,128,.12)';
        ctx.fillRect(0, 0, w, hh);
        [['r', 'rgba(230,70,70,.55)'], ['g', 'rgba(70,190,90,.55)'],
         ['b', 'rgba(80,130,240,.55)']].forEach(function (pair) {
          ctx.fillStyle = pair[1];
          var maxBin = Math.max.apply(null, hist[pair[0]]) || 1;
          for (var i = 0; i < 256; i++) {
            var bh = hist[pair[0]][i] / maxBin * (hh - 14);
            ctx.fillRect(i / 256 * w, hh - bh, Math.max(1, w / 256), bh);
          }
        });
        ctx.fillStyle = 'rgba(160,160,160,.9)';
        ctx.font = '11px sans-serif';
        ctx.fillText('直方圖 RGB', 8, 14);
      }
      var dragging = null;
      stage.addEventListener('pointerdown', function (ev) {
        dragging = { x: ev.clientX, y: ev.clientY, panX: state.panX, panY: state.panY };
        stage.setPointerCapture(ev.pointerId);
      });
      stage.addEventListener('pointermove', function (ev) {
        if (!dragging) return;
        state.panX = dragging.panX + (ev.clientX - dragging.x);
        state.panY = dragging.panY + (ev.clientY - dragging.y);
        renderEdited();
      });
      stage.addEventListener('pointerup', function () { dragging = null; });
      stage.addEventListener('wheel', function (ev) {
        ev.preventDefault();
        state.zoom = clamp(state.zoom * (ev.deltaY < 0 ? 1.12 : 0.89), 0.4, 4);
        renderEdited();
      }, { passive: false });

      /* Editor panel */
      side.innerHTML = '';
      h('strong', 'font-size:13px;', '編輯（像素運算）', side);
      var sliders = {};
      function addSlider(key, label, min, max, step, fmt) {
        var row = sliderRow(side, label, min, max, state.params[key], function (v) {
          state.params[key] = v;
          renderEdited();
        }, fmt);
        row.input.step = step;
        sliders[key] = row;
      }
      addSlider('brightness', '亮度', -90, 90, 1, function (v) { return (v > 0 ? '+' : '') + v; });
      addSlider('contrast', '對比', 40, 180, 1, function (v) { return Math.round(v) + '%'; });
      sliders.contrast.input.value = state.params.contrast * 100;
      sliders.contrast.input.addEventListener('input', function () {
        state.params.contrast = Number(sliders.contrast.input.value) / 100;
      });
      addSlider('saturation', '飽和度', 0, 220, 1, function (v) { return Math.round(v) + '%'; });
      sliders.saturation.input.value = state.params.saturation * 100;
      sliders.saturation.input.addEventListener('input', function () {
        state.params.saturation = Number(sliders.saturation.input.value) / 100;
      });
      addSlider('temperature', '色溫', -60, 60, 1, function (v) { return (v > 0 ? '+' : '') + v; });
      addSlider('gamma', 'Gamma', 40, 220, 1, function (v) { return (v / 100).toFixed(2); });
      sliders.gamma.input.value = state.params.gamma * 100;
      sliders.gamma.input.addEventListener('input', function () {
        state.params.gamma = Number(sliders.gamma.input.value) / 100;
      });
      h('div', 'font-size:12px;margin:9px 0 4px;opacity:.85;', '濾鏡預設', side);
      var presetWrap = h('div', 'display:flex;flex-wrap:wrap;gap:5px;', null, side);
      [['none', '原圖'], ['grayscale', '黑白'], ['sepia', '復古'], ['invert', '負片'],
       ['edge', '邊緣'], ['emboss', '浮雕']].forEach(function (pair) {
        var b = btn(pair[1], presetWrap, function () {
          state.params.preset = pair[0];
          renderEdited();
          refreshPresetButtons();
        });
        b.dataset.preset = pair[0];
      });
      function refreshPresetButtons() {
        Array.prototype.forEach.call(presetWrap.children, function (b) {
          b.setAttribute('style', b.dataset.preset === state.params.preset ? BTN_ON : BTN);
        });
      }
      refreshPresetButtons();
      h('div', 'font-size:12px;margin:9px 0 4px;opacity:.85;', '變形', side);
      var transformWrap = h('div', 'display:flex;flex-wrap:wrap;gap:5px;', null, side);
      btn('旋轉 90°', transformWrap, function () {
        state.params.rotate = (state.params.rotate + 90) % 360;
        renderEdited();
      });
      btn('水平翻轉', transformWrap, function () {
        state.params.flipH = !state.params.flipH; renderEdited();
      });
      btn('垂直翻轉', transformWrap, function () {
        state.params.flipV = !state.params.flipV; renderEdited();
      });
      btn('模糊', transformWrap, function () {
        if (baseImage) { baseImage = filterBlurBox(baseImage, 2); renderEdited(); }
      });
      btn('銳化', transformWrap, function () {
        if (baseImage) { baseImage = filterSharpen(baseImage, 1); renderEdited(); }
      });
      btn('暗角', transformWrap, function () {
        if (baseImage) { baseImage = filterVignette(baseImage, 0.55); renderEdited(); }
      });
      var zoomRow = h('div', 'display:flex;gap:5px;margin-top:10px;', null, side);
      btn('縮放 +', zoomRow, function () { state.zoom = clamp(state.zoom * 1.25, 0.4, 4); renderEdited(); });
      btn('縮放 −', zoomRow, function () { state.zoom = clamp(state.zoom / 1.25, 0.4, 4); renderEdited(); });
      btn('重置檢視', zoomRow, function () {
        state.zoom = 1; state.panX = 0; state.panY = 0; renderEdited();
      });
      var actRow = h('div', 'display:flex;flex-wrap:wrap;gap:5px;margin-top:12px;', null, side);
      btn('💾 儲存編輯參數', actRow, function () {
        edits[photo.id] = clone(state.params);
        sSet('os2d.photos.edits', edits);
        notify('相片', '已儲存「' + photo.title + '」的編輯參數', '🖼️');
      });
      btn('↩ 還原', actRow, function () {
        state.params = defaultEditParams();
        captureBase(renderEdited);
      });
      btn('⬇ 匯出 PNG', actRow, function () {
        var edited = applyEditParams(baseImage, state.params);
        var off = document.createElement('canvas');
        off.width = edited.width; off.height = edited.height;
        off.getContext('2d').putImageData(
          new ImageData(new Uint8ClampedArray(edited.data), edited.width, edited.height), 0, 0);
        downloadCanvasPng(off, photo.id + '.png');
        ensureDir('/home/user/Pictures');
        fsWrite('/home/user/Pictures/' + photo.id + '-edit.json',
          JSON.stringify({ photo: photo.title, params: state.params }, null, 2));
      });
      h('p', MUTED + 'margin-top:10px;line-height:1.6;',
        '濾鏡以 ImageData 像素運算即時套用；匯出 PNG 同時把參數寫入 ~/Pictures。', side);
      captureBase(renderEdited);
    }
    fileInput.addEventListener('change', function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        var photo = { id: 'import-' + Date.now().toString(36),
          title: file.name.replace(/\.[^.]+$/, ''), album: '匯入',
          scene: sceneParams(1), takenAt: Date.now(), favorite: false,
          imported: true, dataUrl: String(reader.result) };
        photos.unshift(photo);
        var stored = sGet('os2d.photos.imported', []);
        if (!Array.isArray(stored)) stored = [];
        if (photo.dataUrl.length < 900000) {
          stored.unshift(photo);
          sSet('os2d.photos.imported', stored.slice(0, 8));
        }
        refreshAlbums();
        renderGrid();
        notify('相片', '已匯入 ' + file.name, '🖼️');
      };
      reader.readAsDataURL(file);
      fileInput.value = '';
    });
    refreshAlbums();
    renderGrid();
    if (args && args.photoId) {
      var target = photos.filter(function (p) { return p.id === args.photoId; })[0];
      if (target) openViewer(target);
    }
  }

  /* ================= UI: 2. video ================= */

  function openVideo(args, win) {
    var body = rootBox(win);
    var progress = sGet('os2d.video.progress', {}) || {};
    var state = { clip: VIDEO_CLIPS[0], time: 0, playing: false, speed: 1,
      volume: 70, muted: false, subtitles: true, raf: 0, lastTs: 0 };
    if (args && args.clipId) {
      var found = VIDEO_CLIPS.filter(function (c) { return c.id === args.clipId; })[0];
      if (found) state.clip = found;
    }
    state.time = clamp(progress[state.clip.id] || 0, 0, state.clip.duration - 1);

    var bar = h('div', TOOLBAR, null, body);
    h('strong', 'font-size:14px;', '🎬 影片播放器', bar);
    h('span', MUTED, '程序化動畫示意影片，非真實影音檔', bar);
    var main = h('div', 'flex:1;display:flex;min-height:0;', null, body);
    var stageWrap = h('div', 'flex:1;display:flex;flex-direction:column;min-width:0;padding:10px;gap:8px;', null, main);
    var stage = h('div', 'position:relative;background:#000;border-radius:10px;overflow:hidden;flex:1;min-height:220px;', null, stageWrap);
    var canvas = canvasEl(stage, 854, 480, 'width:100%;height:100%;display:block;object-fit:contain;');
    var subEl = h('div', 'position:absolute;left:0;right:0;bottom:14px;text-align:center;' +
      'color:#fff;font-size:17px;text-shadow:0 1px 4px #000,0 0 8px #000;pointer-events:none;padding:0 16px;', '', stage);
    var titleEl = h('div', 'font-size:15px;font-weight:600;', '', stageWrap);
    var descEl = h('div', MUTED, '', stageWrap);

    var controls = h('div', 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;', null, stageWrap);
    var playBtn = btn('▶ 播放', controls, togglePlay);
    btn('⏮ 上一支', controls, function () { stepClip(-1); });
    btn('⏭ 下一支', controls, function () { stepClip(1); });
    var seek = h('input', 'flex:1;min-width:120px;', null, controls);
    seek.type = 'range'; seek.min = 0; seek.max = 1000; seek.value = 0;
    var timeEl = h('span', 'font-size:12px;white-space:nowrap;', '0:00 / 0:00', controls);
    selectBox(controls, [0.5, 0.75, 1, 1.25, 1.5, 2].map(function (s) {
      return { value: s, label: s + '×' };
    }), 1, function (v) { state.speed = Number(v); });
    var subBtn = btn('字幕開', controls, function () {
      state.subtitles = !state.subtitles;
      subBtn.textContent = state.subtitles ? '字幕開' : '字幕關';
      subBtn.setAttribute('style', state.subtitles ? BTN_ON : BTN);
      drawFrame();
    });
    subBtn.setAttribute('style', BTN_ON);
    btn('📸 截圖到相片', controls, captureFrame);
    btn('⛶ 全螢幕', controls, function () {
      try {
        if (stage.requestFullscreen) stage.requestFullscreen();
        else notify('影片', '此環境不支援全螢幕請求', '🎬');
      } catch (e) { notify('影片', '全螢幕請求被拒絕', '🎬'); }
    });
    var volRow = h('div', 'display:flex;align-items:center;gap:6px;font-size:12px;', null, stageWrap);
    var muteBtn = btn('🔊', volRow, function () {
      state.muted = !state.muted;
      muteBtn.textContent = state.muted ? '🔇' : '🔊';
      updateStatus();
    });
    h('span', null, '音量（示意）', volRow);
    var vol = h('input', 'width:130px;', null, volRow);
    vol.type = 'range'; vol.min = 0; vol.max = 100; vol.value = state.volume;
    var volLabel = h('span', null, state.volume + '%', volRow);
    vol.addEventListener('input', function () {
      state.volume = Number(vol.value);
      volLabel.textContent = state.volume + '%';
      if (state.volume > 0) { state.muted = false; muteBtn.textContent = '🔊'; }
      updateStatus();
    });
    var status = h('div', STATUSBAR, null, body);

    var side = h('div', 'width:238px;flex:0 0 auto;border-left:1px solid rgba(128,128,128,.3);' +
      'overflow:auto;padding:10px;box-sizing:border-box;', null, main);
    h('strong', 'font-size:13px;', '播放清單', side);
    var listWrap = h('div', 'margin-top:8px;display:flex;flex-direction:column;gap:7px;', null, side);
    h('strong', 'font-size:13px;display:block;margin-top:14px;', '字幕軌', side);
    var cueWrap = h('div', 'margin-top:6px;font-size:12px;line-height:1.7;', null, side);

    function renderPlaylist() {
      listWrap.innerHTML = '';
      VIDEO_CLIPS.forEach(function (clip) {
        var active = clip.id === state.clip.id;
        var card = h('div', CARD + 'padding:7px;cursor:pointer;' +
          (active ? 'border-color:#2f6fed;background:rgba(47,111,237,.14);' : ''), null, listWrap);
        var thumb = canvasEl(card, 320, 150, 'width:100%;border-radius:6px;display:block;');
        var tctx = thumb.getContext('2d');
        if (tctx) drawVideoFrame(tctx, 320, 150, clip, clip.duration * 0.45);
        h('div', 'font-size:13px;font-weight:600;margin-top:5px;', clip.title, card);
        var saved = progress[clip.id] || 0;
        h('div', MUTED, fmtClock(clip.duration) +
          (saved > 2 ? ' · 已看 ' + fmtClock(saved) : ''), card);
        if (saved > 2) {
          var track = h('div', 'height:4px;background:rgba(128,128,128,.35);border-radius:2px;margin-top:4px;', null, card);
          h('div', 'height:100%;border-radius:2px;background:#2f6fed;width:' +
            clamp(saved / clip.duration * 100, 0, 100) + '%;', null, track);
        }
        card.addEventListener('click', function () { selectClip(clip, true); });
      });
      cueWrap.innerHTML = '';
      subtitleCues(state.clip).forEach(function (cue) {
        var row = h('div', 'cursor:pointer;padding:2px 4px;border-radius:4px;', null, cueWrap);
        h('span', 'opacity:.6;margin-right:6px;', fmtClock(cue.start), row);
        h('span', null, cue.text, row);
        row.addEventListener('click', function () {
          state.time = cue.start + 0.01;
          drawFrame();
          updateControls();
        });
      });
    }
    function drawFrame() {
      var ctx = canvas.getContext('2d');
      if (ctx) drawVideoFrame(ctx, canvas.width, canvas.height, state.clip, state.time);
      subEl.textContent = state.subtitles ?
        subtitleAt(state.clip.id, state.time, state.clip.duration) : '';
      subEl.style.display = state.subtitles ? 'block' : 'none';
    }
    function updateControls() {
      seek.value = state.clip.duration ? Math.round(state.time / state.clip.duration * 1000) : 0;
      timeEl.textContent = fmtClock(state.time) + ' / ' + fmtClock(state.clip.duration);
      playBtn.textContent = state.playing ? '⏸ 暫停' : '▶ 播放';
    }
    function updateStatus() {
      status.textContent = state.clip.title + ' · ' + state.speed + '× · 音量 ' +
        (state.muted ? '靜音' : state.volume + '%') + '（示意）· 進度自動保存';
    }
    function saveProgress() {
      progress[state.clip.id] = Math.floor(state.time);
      sSet('os2d.video.progress', progress);
    }
    function selectClip(clip, autoplay) {
      saveProgress();
      state.clip = clip;
      state.time = clamp(progress[clip.id] || 0, 0, clip.duration - 1);
      titleEl.textContent = clip.title;
      descEl.textContent = clip.desc + ' · 片長 ' + fmtClock(clip.duration);
      renderPlaylist();
      drawFrame();
      updateControls();
      updateStatus();
      if (autoplay && !state.playing) togglePlay();
    }
    function stepClip(delta) {
      var idx = VIDEO_CLIPS.indexOf(state.clip);
      var next = VIDEO_CLIPS[(idx + delta + VIDEO_CLIPS.length) % VIDEO_CLIPS.length];
      selectClip(next, state.playing);
    }
    function loop(ts) {
      if (!state.playing) return;
      if (!state.lastTs) state.lastTs = ts;
      var dt = Math.min(0.1, (ts - state.lastTs) / 1000) * state.speed;
      state.lastTs = ts;
      state.time += dt;
      if (state.time >= state.clip.duration) {
        state.time = state.clip.duration;
        drawFrame();
        updateControls();
        saveProgress();
        var idx = VIDEO_CLIPS.indexOf(state.clip);
        if (idx < VIDEO_CLIPS.length - 1) {
          selectClip(VIDEO_CLIPS[idx + 1], false);
          state.time = 0;
          state.playing = true;
          state.lastTs = 0;
          state.raf = requestAnimationFrame(loop);
          updateControls();
          return;
        }
        state.playing = false;
        updateControls();
        return;
      }
      drawFrame();
      updateControls();
      if (Math.floor(state.time) % 5 === 0) saveProgress();
      state.raf = requestAnimationFrame(loop);
    }
    function togglePlay() {
      state.playing = !state.playing;
      state.lastTs = 0;
      if (state.playing && state.time >= state.clip.duration - 0.05) state.time = 0;
      updateControls();
      if (state.playing) state.raf = requestAnimationFrame(loop);
      else { cancelAnimationFrame(state.raf); saveProgress(); renderPlaylist(); }
    }
    function captureFrame() {
      var off = document.createElement('canvas');
      off.width = 854; off.height = 480;
      drawVideoFrame(off.getContext('2d'), 854, 480, state.clip, state.time);
      var dataUrl = '';
      try { dataUrl = off.toDataURL('image/png'); } catch (e) { /* ignore */ }
      var stored = sGet('os2d.photos.imported', []);
      if (!Array.isArray(stored)) stored = [];
      stored.unshift({
        id: 'frame-' + Date.now().toString(36),
        title: state.clip.title + ' ' + fmtClock(state.time) + ' 截圖',
        album: '影片截圖', scene: sceneParams(2), takenAt: Date.now(),
        favorite: false, imported: true, dataUrl: dataUrl
      });
      if (dataUrl.length < 900000) sSet('os2d.photos.imported', stored.slice(0, 8));
      ensureDir('/home/user/Pictures');
      fsWrite('/home/user/Pictures/frame-' + state.clip.id + '-' +
        Math.floor(state.time) + 's.json', JSON.stringify({
          clip: state.clip.id, title: state.clip.title,
          atSecond: round1(state.time), note: '截圖參數（示意影片）'
        }, null, 2));
      notify('影片', '已截圖並存入相片庫（匯入相簿）', '📸');
      btnOpenPhotos();
    }
    function btnOpenPhotos() {
      var row = h('div', 'display:flex;gap:6px;', null, stageWrap);
      btn('在相片 App 查看截圖', row, function () { openApp('os2-photos', {}); });
      setTimeout(function () { row.remove(); }, 9000);
    }
    seek.addEventListener('input', function () {
      state.time = Number(seek.value) / 1000 * state.clip.duration;
      drawFrame();
      updateControls();
      saveProgress();
    });
    canvas.addEventListener('click', togglePlay);
    if (win.onClose) win.onClose(function () {
      state.playing = false;
      cancelAnimationFrame(state.raf);
      saveProgress();
    });
    selectClip(state.clip, false);
  }

/* ================= UI: 3. podcast ================= */

function openPodcast(args, win) {
var body = rootBox(win);
var episodes = podcastCatalog();
var subs = sGet('os2d.podcast.subs', {}) || {};
var bookmarks = sGet('os2d.podcast.bookmarks', []) || [];
var savedProgress = sGet('os2d.podcast.progress', {}) || {};
var downloads = sGet('os2d.podcast.downloads', {}) || {};
var state = { query: '', cat: '全部', current: episodes[0], time: 0,
playing: false, speed: 1, queue: [], timer: 0, audio: null,
gain: null, tts: false, tab: 'episodes'};
state.time = savedProgress[state.current.id] || 0;

var bar = h('div', TOOLBAR, null, body);
h('strong', 'font-size:14px;', '🎙️ Podcast', bar);
searchBox(bar, '搜尋節目 / 主持人…', function (q) {
state.query = q; renderList();
}, 180);
var cats = ['全部'].concat(PODCAST_SHOWS.map(function (s) { return s.cat;})
.filter(function (c, i, arr) { return arr.indexOf(c) === i;}));
selectBox(bar, cats.map(function (c) { return { value: c, label: c};}), '全部',
function (v) { state.cat = v; renderList();});
h('span', MUTED + 'margin-left:auto;', '虛構示意節目 · 環境音合成 + TTS 朗讀（視瀏覽器支援）', bar);

var main = h('div', 'flex:1;display:flex;min-height:0;', null, body);
var left = h('div', 'flex:1;overflow:auto;padding:10px;min-width:0;', null, main);
var tabs = h('div', 'display:flex;gap:5px;margin-bottom:9px;', null, left);
var listWrap = h('div', 'display:flex;flex-direction:column;gap:8px;', null, left);
var right = h('div', 'width:302px;flex:0 0 auto;border-left:1px solid rgba(128,128,128,.3);' +
'overflow:auto;padding:12px;box-sizing:border-box;', null, main);
var status = h('div', STATUSBAR, null, body);

[['episodes', '節目列表'], ['subs', '我的訂閱'], ['bookmarks', '書籤'],
['queue', '播放佇列']].forEach(function (pair) {
var b = btn(pair[1], tabs, function () {
state.tab = pair[0];
refreshTabs();
renderList();
});
b.dataset.tab = pair[0];
});
function refreshTabs() {
Array.prototype.forEach.call(tabs.children, function (b) {
b.setAttribute('style', b.dataset.tab === state.tab? BTN_ON: BTN);
});
}
refreshTabs();

function episodeCard(ep) {
var active = state.current && ep.id === state.current.id;
var card = h('div', CARD + 'display:flex;gap:10px;align-items:flex-start;' +
(active? 'border-color:#2f6fed;': ''), null, listWrap);
var cover = h('div', 'width:54px;height:54px;border-radius:10px;flex:0 0 auto;' +
'display:flex;align-items:center;justify-content:center;color:#fff;' +
'font-size:22px;background:' + ep.color + ';', '🎙️', card);
void cover;
var info = h('div', 'flex:1;min-width:0;', null, card);
h('div', 'font-weight:600;font-size:14px;', ep.title, info);
h('div', MUTED, ep.showTitle + ' · ' + ep.host + ' · ' + ep.cat + ' · ' +
fmtDate(ep.publishedAt) + ' · ' + fmtClock(ep.duration), info);
h('div', 'font-size:12px;opacity:.85;margin-top:3px;line-height:1.5;', ep.desc, info);
var saved = savedProgress[ep.id] || 0;
if (saved > 5 && saved < ep.duration - 5) {
h('div', MUTED + 'margin-top:3px;', '聽到 ' + fmtClock(saved) + ' / ' + fmtClock(ep.duration), info);
}
var actions = h('div', 'display:flex;flex-direction:column;gap:5px;flex:0 0 auto;', null, card);
btn(active && state.playing? '⏸ 暫停': '▶ 播放', actions, function () {
if (active) togglePlay();
else selectEpisode(ep, true);
});
btn('＋ 佇列', actions, function () {
if (state.queue.indexOf(ep.id) < 0) state.queue.push(ep.id);
notify('Podcast', '已加入佇列：' + ep.title, '🎙️');
if (state.tab === 'queue') renderList();
});
var subBtn = btn(subs[ep.showId]? '已訂閱': '訂閱節目', actions, function () {
subs[ep.showId] =!subs[ep.showId];
sSet('os2d.podcast.subs', subs);
renderList();
});
if (subs[ep.showId]) subBtn.setAttribute('style', BTN_ON);
var dl = downloads[ep.id];
btn(dl && dl.done? '⬇ 已下載（示意）': '⬇ 下載（示意）', actions, function () {
startDownload(ep);
});
}
function startDownload(ep) {
if (downloads[ep.id] && downloads[ep.id].done) return;
downloads[ep.id] = { pct: 0, done: false};
var iv = setInterval(function () {
downloads[ep.id].pct += Math.round(6 + Math.random() * 14);
if (downloads[ep.id].pct >= 100) {
downloads[ep.id] = { pct: 100, done: true};
clearInterval(iv);
sSet('os2d.podcast.downloads', downloads);
notify('Podcast', '下載完成（示意）：' + ep.title, '⬇');
renderList();
} else {
status.textContent = '下載中（示意）' + ep.title + '：' + downloads[ep.id].pct + '%';
}
}, 260);
}
function renderList() {
listWrap.innerHTML = '';
var list;
if (state.tab === 'subs') {
list = episodes.filter(function (ep) { return subs[ep.showId];});
if (!list.length) { emptyNote(listWrap, '尚未訂閱任何節目，點「訂閱節目」加入'); return;}
} else if (state.tab === 'queue') {
list = state.queue.map(function (id) {
return episodes.filter(function (e) { return e.id === id;})[0];
}).filter(Boolean);
if (!list.length) { emptyNote(listWrap, '佇列是空的，從節目列表加入'); return;}
} else if (state.tab === 'bookmarks') {
if (!bookmarks.length) { emptyNote(listWrap, '尚無書籤，播放時點「加入書籤」'); return;}
bookmarks.forEach(function (bm, i) {
var card = h('div', CARD + 'display:flex;gap:8px;align-items:center;', null, listWrap);
var info = h('div', 'flex:1;', null, card);
h('div', 'font-weight:600;font-size:13px;', bm.title, info);
h('div', MUTED, '位置 ' + fmtClock(bm.time) + (bm.note? ' · ' + bm.note: ''), info);
btn('▶ 從此播放', card, function () {
var ep = episodes.filter(function (e) { return e.id === bm.episodeId;})[0];
if (ep) { selectEpisode(ep, false); state.time = bm.time; togglePlay(true);}
});
btn('刪除', card, function () {
bookmarks.splice(i, 1);
sSet('os2d.podcast.bookmarks', bookmarks);
renderList();
});
});
return;
} else {
list = searchEpisodes(episodes, state.query, state.cat);
}
if (!list.length) { emptyNote(listWrap, '沒有符合的節目'); return;}
list.forEach(episodeCard);
}

/* Player panel */
h('strong', 'font-size:13px;', '正在播放', right);
var coverBig = h('div', 'height:130px;border-radius:12px;margin:9px 0;display:flex;' +
'align-items:center;justify-content:center;font-size:52px;color:#fff;', '🎙️', right);
var nowTitle = h('div', 'font-size:16px;font-weight:700;line-height:1.4;', '', right);
var nowMeta = h('div', MUTED + 'margin:3px 0 8px;', '', right);
var seek = h('input', 'width:100%;', null, right);
seek.type = 'range'; seek.min = 0; seek.max = 1000; seek.value = 0;
var timeRow = h('div', 'display:flex;justify-content:space-between;font-size:12px;opacity:.8;', null, right);
var timeNow = h('span', null, '0:00', timeRow);
var timeTotal = h('span', null, '0:00', timeRow);
var transport = h('div', 'display:flex;gap:6px;justify-content:center;margin:10px 0;flex-wrap:wrap;', null, right);
btn('⏪ 15秒', transport, function () { seekBy(-15);});
var playBtn = btn('▶ 播放', transport, function () { togglePlay();});
playBtn.style.fontSize = '15px';
playBtn.style.padding = '8px 18px';
btn('15秒 ⏩', transport, function () { seekBy(15);});
var optRow = h('div', 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-size:12px;', null, right);
h('span', null, '速度', optRow);
selectBox(optRow, [0.75, 1, 1.25, 1.5, 2].map(function (s) {
return { value: s, label: s + '×'};
}), 1, function (v) {
state.speed = Number(v);
restartTts();
});
var ttsBtn = btn('TTS 朗讀：關', optRow, function () {
state.tts =!state.tts;
ttsBtn.textContent = 'TTS 朗讀：' + (state.tts? '開': '關');
ttsBtn.setAttribute('style', state.tts? BTN_ON: BTN);
restartTts();
});
btn('🔖 加入書籤', optRow, function () {
bookmarks.unshift({ episodeId: state.current.id, title: state.current.title,
time: Math.floor(state.time), note: chapterAt(state.current, state.time).title});
sSet('os2d.podcast.bookmarks', bookmarks);
notify('Podcast', '已加入書籤 ' + fmtClock(state.time), '🔖');
if (state.tab === 'bookmarks') renderList();
});
h('strong', 'font-size:13px;display:block;margin:14px 0 5px;', '章節', right);
var chapterWrap = h('div', 'display:flex;flex-direction:column;gap:4px;', null, right);
h('strong', 'font-size:13px;display:block;margin:14px 0 5px;', '逐字稿（節錄）', right);
var transcriptEl = h('div', 'font-size:13px;line-height:1.75;' + CARD, '', right);

function ensureAudio() {
if (state.audio) return true;
try {
var AC = globalThis.AudioContext || globalThis.webkitAudioContext;
if (!AC) return false;
var ctx = new AC();
var gain = ctx.createGain();
gain.gain.value = 0;
gain.connect(ctx.destination);
[110, 164.8, 220].forEach(function (freq, i) {
var osc = ctx.createOscillator();
osc.type = i === 2? 'triangle': 'sine';
osc.frequency.value = freq;
var og = ctx.createGain();
og.gain.value = 0.33;
var lfo = ctx.createOscillator();
lfo.frequency.value = 0.07 + i * 0.05;
var lfoGain = ctx.createGain();
lfoGain.gain.value = 0.12;
lfo.connect(lfoGain);
lfoGain.connect(og.gain);
osc.connect(og);
og.connect(gain);
osc.start();
lfo.start();
});
state.audio = ctx;
state.gain = gain;
return true;
} catch (e) { return false;}
}
function setBed(on) {
if (!ensureAudio()) return;
try {
if (state.audio.state === 'suspended') state.audio.resume();
state.gain.gain.linearRampToValueAtTime(on? 0.05: 0,
state.audio.currentTime + 0.6);
} catch (e) { /* ignore */}
}
function speakCurrent() {
if (!state.tts ||!state.playing) return;
try {
if (!globalThis.speechSynthesis) {
status.textContent = '此瀏覽器不支援 speechSynthesis，TTS 已停用';
return;
}
globalThis.speechSynthesis.cancel();
var line = transcriptAt(state.current, state.time);
var utter = new SpeechSynthesisUtterance(line.text);
utter.lang = 'zh-TW';
utter.rate = clamp(state.speed, 0.6, 2);
globalThis.speechSynthesis.speak(utter);
} catch (e) { /* ignore */}
}
function restartTts() {
try { if (globalThis.speechSynthesis) globalThis.speechSynthesis.cancel();}
catch (e) { /* ignore */}
speakCurrent();
}
function renderPlayer() {
var ep = state.current;
coverBig.style.background = 'linear-gradient(135deg,' + ep.color + ',#2b2f3a)';
nowTitle.textContent = ep.title;
nowMeta.textContent = ep.showTitle + ' · ' + ep.host + ' · ' + fmtDate(ep.publishedAt);
seek.value = ep.duration? Math.round(state.time / ep.duration * 1000): 0;
timeNow.textContent = fmtClock(state.time);
timeTotal.textContent = fmtClock(ep.duration);
playBtn.textContent = state.playing? '⏸ 暫停': '▶ 播放';
chapterWrap.innerHTML = '';
var currentChapter = chapterAt(ep, state.time);
ep.chapters.forEach(function (ch) {
var row = btn(fmtClock(ch.start) + '　' + ch.title, chapterWrap, function () {
state.time = ch.start;
renderPlayer();
restartTts();
});
row.style.textAlign = 'left';
if (currentChapter && ch.start === currentChapter.start) {
row.setAttribute('style', BTN_ON + 'text-align:left;');
}
});
var line = transcriptAt(ep, state.time);
transcriptEl.textContent = '' + line.text;
status.textContent = ep.showTitle + ' · ' + state.speed + '× · 佇列 ' +
state.queue.length + ' 集 · 訂閱 ' +
Object.keys(subs).filter(function (k) { return subs[k];}).length + ' 個節目';
}
function selectEpisode(ep, autoplay) {
saveProgress();
state.current = ep;
state.time = clamp(savedProgress[ep.id] || 0, 0, ep.duration - 1);
renderPlayer();
renderList();
if (autoplay &&!state.playing) togglePlay(true);
else restartTts();
}
function saveProgress() {
savedProgress[state.current.id] = Math.floor(state.time);
sSet('os2d.podcast.progress', savedProgress);
}
function seekBy(delta) {
state.time = clamp(state.time + delta, 0, state.current.duration);
renderPlayer();
restartTts();
}
function tick() {
state.time += state.speed;
if (state.time >= state.current.duration) {
saveProgress();
var nextId = state.queue.shift();
if (nextId) {
var next = episodes.filter(function (e) { return e.id === nextId;})[0];
if (next) { selectEpisode(next, false); state.time = 0; renderPlayer(); restartTts(); return;}
}
togglePlay(false);
state.time = state.current.duration;
renderPlayer();
renderList();
return;
}
if (Math.floor(state.time) % 5 === 0) saveProgress();
var before = transcriptAt(state.current, state.time - state.speed);
var after = transcriptAt(state.current, state.time);
renderPlayer();
if (state.tts && before.start!== after.start) speakCurrent();
}
function togglePlay(force) {
var target = force == null?!state.playing:!!force;
if (target === state.playing) { renderPlayer(); return;}
state.playing = target;
if (state.playing) {
if (state.time >= state.current.duration - 1) state.time = 0;
setBed(true);
state.timer = setInterval(tick, 1000);
speakCurrent();
} else {
setBed(false);
clearInterval(state.timer);
saveProgress();
try { if (globalThis.speechSynthesis) globalThis.speechSynthesis.cancel();}
catch (e) { /* ignore */}
renderList();
}
renderPlayer();
}
seek.addEventListener('input', function () {
state.time = Number(seek.value) / 1000 * state.current.duration;
renderPlayer();
});
seek.addEventListener('change', restartTts);
if (win.onClose) win.onClose(function () {
clearInterval(state.timer);
setBed(false);
saveProgress();
try { if (globalThis.speechSynthesis) globalThis.speechSynthesis.cancel();}
catch (e) { /* ignore */}
});
renderList();
renderPlayer();
}

/* ================= UI: 4. maps ================= */

function openMaps(args, win) {
var body = rootBox(win);
var pois = generatePois('v1');
var state = { view: { cx: 120.95, cy: 23.75, scale: 300},
from: MAP_CITIES[0], to: MAP_CITIES[11], layers: { roads: true,
terrain: true, labels: true, pois: true}, poiCat: '全部',
selected: null, dragging: null};
var savedView = sGet('os2d.maps.view', null);
if (savedView && savedView.scale) state.view = savedView;

var banner = h('div', BANNER, '🗺️ 示意地圖：簡化輪廓與估算距離，非導航用途，請勿用於實際行車規劃。', body);
void banner;
var bar = h('div', TOOLBAR, null, body);
h('strong', 'font-size:14px;', '地圖（示意）', bar);
searchBox(bar, '搜尋城市 / 地點…', function (q) { renderSearch(q);}, 170);
btn('＋ 放大', bar, function () { zoomBy(1.3);});
btn('− 縮小', bar, function () { zoomBy(1 / 1.3);});
btn('重置視角', bar, function () {
state.view = { cx: 120.95, cy: 23.75, scale: 300};
draw();
});
var layerWrap = h('span', 'display:flex;gap:8px;align-items:center;margin-left:6px;', null, bar);
[['roads', '道路示意'], ['terrain', '地形陰影'], ['labels', '標籤'], ['pois', '地點']]
.forEach(function (pair) {
checkRow(layerWrap, pair[1], state.layers[pair[0]], function (on) {
state.layers[pair[0]] = on;
draw();
});
});

var main = h('div', 'flex:1;display:flex;min-height:0;', null, body);
var mapWrap = h('div', 'flex:1;position:relative;min-width:0;background:#b9d6e8;', null, main);
var canvas = canvasEl(mapWrap, 760, 560,
'position:absolute;inset:0;width:100%;height:100%;cursor:grab;touch-action:none;');
var side = h('div', 'width:278px;flex:0 0 auto;border-left:1px solid rgba(128,128,128,.3);' +
'overflow:auto;padding:11px;box-sizing:border-box;', null, main);
var status = h('div', STATUSBAR, null, body);

h('strong', 'font-size:13px;', '路線估算（示意）', side);
var fromSel = h('div', 'margin-top:7px;display:flex;flex-direction:column;gap:6px;', null, side);
function citySelect(parent, label, value, onChange) {
var row = h('label', 'display:flex;gap:6px;align-items:center;font-size:12px;', null, parent);
h('span', 'width:34px;flex:0 0 auto;', label, row);
var sel = selectBox(row, MAP_CITIES.map(function (c) {
return { value: c.name, label: c.name};
}), value, onChange);
sel.style.flex = '1';
return sel;
}
citySelect(fromSel, '起點', state.from.name, function (name) {
state.from = MAP_CITIES.filter(function (c) { return c.name === name;})[0];
renderRoute(); draw();
});
citySelect(fromSel, '終點', state.to.name, function (name) {
state.to = MAP_CITIES.filter(function (c) { return c.name === name;})[0];
renderRoute(); draw();
});
btn('⇅ 交換起訖', fromSel, function () {
var tmp = state.from; state.from = state.to; state.to = tmp;
renderSide(); draw();
});
var routeEl = h('div', CARD + 'margin-top:8px;font-size:13px;line-height:1.75;', '', side);
h('strong', 'font-size:13px;display:block;margin:14px 0 6px;', '搜尋結果 / 附近城市', side);
var searchEl = h('div', 'display:flex;flex-direction:column;gap:5px;', null, side);
h('strong', 'font-size:13px;display:block;margin:14px 0 6px;', '地點分類（示意 POI）', side);
var poiTabs = h('div', 'display:flex;flex-wrap:wrap;gap:5px;', null, side);
[{ id: '全部', label: '全部'}].concat(POI_CATEGORIES).forEach(function (cat) {
var b = btn(cat.label, poiTabs, function () {
state.poiCat = cat.id;
refreshPoiTabs();
draw();
renderPoiList();
});
b.dataset.cat = cat.id;
});
function refreshPoiTabs() {
Array.prototype.forEach.call(poiTabs.children, function (b) {
b.setAttribute('style', b.dataset.cat === state.poiCat? BTN_ON: BTN);
});
}
refreshPoiTabs();
var poiEl = h('div', 'margin-top:7px;display:flex;flex-direction:column;gap:5px;', null, side);

function renderRoute() {
var est = routeEstimate(state.from, state.to);
routeEl.innerHTML = '';
h('div', 'font-weight:700;', state.from.name + ' → ' + state.to.name +
'（向' + est.direction + ' ' + est.bearing + '°）', routeEl);
[['直線距離', est.straightKm + ' km'],
['道路距離（示意）', est.roadKm + ' km'],
['開車約', fmtClock(est.driveMin * 60)],
['鐵路約（示意）', fmtClock(est.railMin * 60)],
['油耗估計', est.fuelLiters + ' 公升'],
['通行費估計', '約 ' + est.tollTwd + ' 元（示意）']].forEach(function (row) {
var r = h('div', 'display:flex;justify-content:space-between;', null, routeEl);
h('span', 'opacity:.75;', row[0], r);
h('strong', null, row[1], r);
});
status.textContent = '拖曳平移、滾輪縮放、點城市標記查看 · 示意地圖非導航';
}
function renderSearch(query) {
searchEl.innerHTML = '';
var result = searchPlaces(query || '', pois);
if (!trim(query)) {
h('div', MUTED, '輸入關鍵字搜尋，或點地圖上的城市。', searchEl);
return;
}
if (!result.cities.length &&!result.pois.length) {
emptyNote(searchEl, '找不到「' + query + '」');
return;
}
result.cities.forEach(function (city) {
var b = btn('🏙️ ' + city.name + '（人口約 ' + city.pop + ' 萬）', searchEl, function () {
focusCity(city);
});
b.style.textAlign = 'left';
});
result.pois.slice(0, 10).forEach(function (poi) {
var b = btn(poi.icon + ' ' + poi.name + ' ★' + poi.rating, searchEl, function () {
state.view.cx = poi.lng; state.view.cy = poi.lat;
state.view.scale = Math.max(state.view.scale, 900);
state.selected = poi;
draw();
showSelected();
});
b.style.textAlign = 'left';
});
}
function focusCity(city) {
state.view.cx = city.lng;
state.view.cy = city.lat;
state.view.scale = Math.max(state.view.scale, 700);
state.selected = city;
draw();
showSelected();
renderNearby(city);
}
function renderNearby(city) {
searchEl.innerHTML = '';
h('div', 'font-weight:600;font-size:13px;', city.name + '附近城市', searchEl);
nearestCities(city, 6).forEach(function (item) {
if (item.city.name === city.name) return;
var b = btn(item.city.name + ' · ' + item.km + ' km', searchEl, function () {
focusCity(item.city);
});
b.style.textAlign = 'left';
});
var useRow = h('div', 'display:flex;gap:5px;margin-top:4px;', null, searchEl);
btn('設為起點', useRow, function () { state.from = city; renderSide(); draw();});
btn('設為終點', useRow, function () { state.to = city; renderSide(); draw();});
}
function showSelected() {
if (!state.selected) return;
var s = state.selected;
status.textContent = (s.icon? s.icon + ' ': '🏙️ ') + s.name +
(s.rating? ' ★' + s.rating: '') + ' · ' +
round2(s.lat) + ', ' + round2(s.lng) + '（示意位置）';
}
function renderPoiList() {
poiEl.innerHTML = '';
var visible = pois.filter(function (p) {
return state.poiCat === '全部' || p.cat === state.poiCat;
});
h('div', MUTED, '共 ' + visible.length + ' 個示意地點（地圖上顯示）', poiEl);
visible.slice(0, 8).forEach(function (poi) {
var b = btn(poi.icon + ' ' + poi.name + ' ★' + poi.rating, poiEl, function () {
state.view.cx = poi.lng; state.view.cy = poi.lat;
state.view.scale = Math.max(state.view.scale, 900);
state.selected = poi;
draw(); showSelected();
});
b.style.textAlign = 'left';
});
}
function renderSide() {
var selects = fromSel.querySelectorAll('select');
if (selects[0]) selects[0].value = state.from.name;
if (selects[1]) selects[1].value = state.to.name;
renderRoute();
}
function zoomBy(factor) {
state.view.scale = clamp(state.view.scale * factor, 140, 4200);
sSet('os2d.maps.view', state.view);
draw();
}
function draw() {
var w = mapWrap.clientWidth || 760;
var hh = mapWrap.clientHeight || 560;
if (canvas.width!== w || canvas.height!== hh) {
canvas.width = w; canvas.height = hh;
}
var ctx = canvas.getContext('2d');
if (!ctx) return;
var view = state.view;
var sea = ctx.createLinearGradient(0, 0, 0, hh);
sea.addColorStop(0, '#a8cde6');
sea.addColorStop(1, '#7fb3d9');
ctx.fillStyle = sea;
ctx.fillRect(0, 0, w, hh);
ctx.strokeStyle = 'rgba(255,255,255,.28)';
ctx.lineWidth = 1;
for (var gx = 0; gx < w; gx += 56) {
ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, hh); ctx.stroke();
}
for (var gy = 0; gy < hh; gy += 56) {
ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke();
}
function pathOf(points) {
ctx.beginPath();
points.forEach(function (p, i) {
var xy = projectPoint(p[1], p[0], view, w, hh);
if (i === 0) ctx.moveTo(xy.x, xy.y); else ctx.lineTo(xy.x, xy.y);
});
ctx.closePath();
}
pathOf(TAIWAN_OUTLINE);
ctx.fillStyle = '#e8e3c8';
ctx.fill();
ctx.strokeStyle = '#8a9a6a';
ctx.lineWidth = 2;
ctx.stroke();
if (state.layers.terrain) {
ctx.save();
pathOf(TAIWAN_OUTLINE);
ctx.clip();
var rng = rngFrom('terrain-shade');
for (var i = 0; i < 90; i++) {
var lng = 120.05 + rng() * 1.75;
var lat = 21.9 + rng() * 3.35;
var centerDist = Math.abs(lng - 120.95);
if (centerDist > 0.62) continue;
var xy = projectPoint(lat, lng, view, w, hh);
var r = (0.55 - centerDist) * view.scale * 0.34 * (0.5 + rng());
var g = ctx.createRadialGradient(xy.x, xy.y, 1, xy.x, xy.y, Math.max(4, r));
g.addColorStop(0, 'rgba(120,140,90,.42)');
g.addColorStop(1, 'rgba(120,140,90,0)');
ctx.fillStyle = g;
ctx.beginPath(); ctx.arc(xy.x, xy.y, Math.max(4, r), 0, Math.PI * 2); ctx.fill();
}
ctx.restore();
}
if (state.layers.roads) {
ctx.strokeStyle = 'rgba(240,180,90,.95)';
ctx.lineWidth = Math.max(1.5, view.scale / 260);
var westCoast = MAP_CITIES.filter(function (c) {
return ['基隆', '台北', '桃園', '新竹', '台中', '彰化', '雲林', '嘉義', '台南', '高雄', '屏東']
.indexOf(c.name) >= 0;
});
ctx.beginPath();
westCoast.forEach(function (c, i) {
var xy = projectPoint(c.lat, c.lng, view, w, hh);
if (i === 0) ctx.moveTo(xy.x, xy.y); else ctx.lineTo(xy.x, xy.y);
});
ctx.stroke();
ctx.strokeStyle = 'rgba(120,170,220,.9)';
var eastCoast = MAP_CITIES.filter(function (c) {
return ['宜蘭', '花蓮', '台東', '屏東'].indexOf(c.name) >= 0;
});
ctx.beginPath();
eastCoast.forEach(function (c, i) {
var xy = projectPoint(c.lat, c.lng, view, w, hh);
if (i === 0) ctx.moveTo(xy.x, xy.y); else ctx.lineTo(xy.x, xy.y);
});
ctx.stroke();
}
var waypoints = routeWaypoints(state.from, state.to, 16);
ctx.strokeStyle = '#e63946';
ctx.lineWidth = 3;
ctx.setLineDash([8, 5]);
ctx.beginPath();
waypoints.forEach(function (p, i) {
var xy = projectPoint(p.lat, p.lng, view, w, hh);
if (i === 0) ctx.moveTo(xy.x, xy.y); else ctx.lineTo(xy.x, xy.y);
});
ctx.stroke();
ctx.setLineDash([]);
if (state.layers.pois && view.scale > 430) {
pois.forEach(function (poi) {
if (state.poiCat!== '全部' && poi.cat!== state.poiCat) return;
var xy = projectPoint(poi.lat, poi.lng, view, w, hh);
if (xy.x < -10 || xy.y < -10 || xy.x > w + 10 || xy.y > hh + 10) return;
ctx.fillStyle = poi.color;
ctx.beginPath(); ctx.arc(xy.x, xy.y, 4, 0, Math.PI * 2); ctx.fill();
ctx.strokeStyle = '#fff';
ctx.lineWidth = 1.4;
ctx.stroke();
});
}
MAP_CITIES.forEach(function (city) {
var xy = projectPoint(city.lat, city.lng, view, w, hh);
if (xy.x < -30 || xy.y < -30 || xy.x > w + 30 || xy.y > hh + 30) return;
var isEndpoint = city.name === state.from.name || city.name === state.to.name;
var radius = clamp(3 + Math.sqrt(city.pop) * 0.55, 4, 11) *
clamp(view.scale / 300, 0.8, 1.7);
ctx.fillStyle = isEndpoint? '#e63946': '#2f6fed';
ctx.beginPath(); ctx.arc(xy.x, xy.y, radius, 0, Math.PI * 2); ctx.fill();
ctx.strokeStyle = '#fff';
ctx.lineWidth = 2;
ctx.stroke();
if (state.layers.labels && (view.scale > 230 || city.pop > 90)) {
ctx.font = '600 ' + clamp(view.scale / 26, 11, 16) + 'px sans-serif';
ctx.fillStyle = 'rgba(255,255,255,.85)';
var label = city.name;
var tw = ctx.measureText(label).width;
ctx.fillRect(xy.x + radius + 2, xy.y - 9, tw + 6, 17);
ctx.fillStyle = '#22304a';
ctx.fillText(label, xy.x + radius + 5, xy.y + 4);
}
});
ctx.fillStyle = 'rgba(255,255,255,.88)';
ctx.fillRect(10, hh - 34, 168, 24);
ctx.fillStyle = '#33415c';
ctx.font = '12px sans-serif';
var kmPer100px = 100 / view.scale * 96;
ctx.fillText('比例尺約 100px ≈ ' + Math.round(kmPer100px) + ' km（示意）', 16, hh - 18);
ctx.font = '700 15px sans-serif';
ctx.fillText('N ↑', w - 44, 26);
}
canvas.addEventListener('pointerdown', function (ev) {
state.dragging = { x: ev.clientX, y: ev.clientY,
cx: state.view.cx, cy: state.view.cy, moved: false};
canvas.setPointerCapture(ev.pointerId);
canvas.style.cursor = 'grabbing';
});
canvas.addEventListener('pointermove', function (ev) {
if (!state.dragging) return;
var dx = ev.clientX - state.dragging.x;
var dy = ev.clientY - state.dragging.y;
if (Math.abs(dx) + Math.abs(dy) > 4) state.dragging.moved = true;
state.view.cx = state.dragging.cx - dx / state.view.scale;
state.view.cy = state.dragging.cy + dy / (state.view.scale * 1.12);
draw();
});
canvas.addEventListener('pointerup', function (ev) {
canvas.style.cursor = 'grab';
var wasDrag = state.dragging && state.dragging.moved;
state.dragging = null;
sSet('os2d.maps.view', state.view);
if (wasDrag) return;
var rect = canvas.getBoundingClientRect();
var x = ev.clientX - rect.left;
var y = ev.clientY - rect.top;
var best = null, bestDist = 26;
MAP_CITIES.forEach(function (city) {
var xy = projectPoint(city.lat, city.lng, state.view, canvas.width, canvas.height);
var d = Math.hypot(xy.x - x, xy.y - y);
if (d < bestDist) { bestDist = d; best = city;}
});
if (best) { state.selected = best; showSelected(); renderNearby(best); draw(); return;}
var geo = unprojectPoint(x, y, state.view, canvas.width, canvas.height);
var near = nearestCities(geo, 1)[0];
status.textContent = '點選位置 ' + round2(geo.lat) + ', ' + round2(geo.lng) +
' · 最近城市 ' + near.city.name + '（' + near.km + ' km，示意）';
});
canvas.addEventListener('wheel', function (ev) {
ev.preventDefault();
zoomBy(ev.deltaY < 0? 1.16: 1 / 1.16);
}, { passive: false});
if (win.onResize) win.onResize(draw);
renderSide();
renderSearch('');
renderPoiList();
requestAnimationFrame(draw);
}

/* ================= UI: 5. weather ================= */

function openWeather(args, win) {
var body = rootBox(win);
var favorites = sGet('os2d.weather.favorites', ['台北市', '台中市', '高雄市']) || [];
var state = { city: (args && args.city) || favorites[0] || '台北市',
compare: false};
var banner = h('div', BANNER, '🌤️ 示意天氣：以種子亂數生成的確定性預報，非氣象署資料，請勿用於防災決策。', body);
void banner;
var bar = h('div', TOOLBAR, null, body);
h('strong', 'font-size:14px;', '天氣（示意）', bar);
var citySel = selectBox(bar, WEATHER_CITIES.map(function (c) {
return { value: c.name, label: c.name};
}), state.city, function (v) { state.city = v; render();});
var favBtn = btn('☆ 加入最愛', bar, function () {
var idx = favorites.indexOf(state.city);
if (idx >= 0) favorites.splice(idx, 1);
else favorites.push(state.city);
sSet('os2d.weather.favorites', favorites);
render();
});
var compareBtn = btn('城市比較表', bar, function () {
state.compare =!state.compare;
compareBtn.setAttribute('style', state.compare? BTN_ON: BTN);
render();
});
h('span', MUTED + 'margin-left:auto;', '22 縣市 · 24 小時 + 7 日示意預報', bar);
var favRow = h('div', 'display:flex;gap:5px;flex-wrap:wrap;padding:7px 10px 0;', null, body);
var content = h('div', 'flex:1;overflow:auto;padding:10px;min-height:0;', null, body);
var status = h('div', STATUSBAR, null, body);

function renderFavorites() {
favRow.innerHTML = '';
h('span', MUTED + 'align-self:center;', '最愛：', favRow);
if (!favorites.length) h('span', MUTED, '（尚無）', favRow);
favorites.forEach(function (name) {
var fc = forecastFor(name, todayKey(0));
var b = btn(name + ' ' + fc.daily[0].condition.icon + ' ' +
Math.round(fc.daily[0].low) + '–' + Math.round(fc.daily[0].high) + '°', favRow,
function () { state.city = name; citySel.value = name; render();});
if (name === state.city) b.setAttribute('style', BTN_ON);
});
favBtn.textContent = favorites.indexOf(state.city) >= 0? '★ 已是最愛': '☆ 加入最愛';
}
function drawHourlyChart(canvas, hourly) {
var ctx = canvas.getContext('2d');
if (!ctx) return;
var w = canvas.width, hh = canvas.height;
ctx.clearRect(0, 0, w, hh);
var temps = hourly.map(function (x) { return x.temp;});
var minT = Math.min.apply(null, temps) - 1.5;
var maxT = Math.max.apply(null, temps) + 1.5;
var padL = 34, padR = 10, padT = 16, padB = 24;
function xAt(i) { return padL + i / 23 * (w - padL - padR);}
function yAt(t) { return padT + (1 - (t - minT) / (maxT - minT)) * (hh - padT - padB);}
ctx.strokeStyle = 'rgba(128,128,128,.35)';
ctx.fillStyle = 'rgba(150,150,150,.95)';
ctx.font = '11px sans-serif';
for (var g = 0; g <= 3; g++) {
var t = minT + (maxT - minT) * g / 3;
var y = yAt(t);
ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
ctx.fillText(Math.round(t) + '°', 6, y + 4);
}
hourly.forEach(function (pt, i) {
var bh = pt.rainChance / 100 * (hh - padT - padB) * 0.72;
ctx.fillStyle = 'rgba(70,140,240,.5)';
ctx.fillRect(xAt(i) - 5, hh - padB - bh, 10, bh);
if (i % 3 === 0) {
ctx.fillStyle = 'rgba(150,150,150,.95)';
ctx.fillText(pt.hour + '時', xAt(i) - 10, hh - 7);
}
});
var grad = ctx.createLinearGradient(0, padT, 0, hh - padB);
grad.addColorStop(0, 'rgba(244,132,44,.38)');
grad.addColorStop(1, 'rgba(244,132,44,0)');
ctx.beginPath();
hourly.forEach(function (pt, i) {
if (i === 0) ctx.moveTo(xAt(i), yAt(pt.temp));
else ctx.lineTo(xAt(i), yAt(pt.temp));
});
ctx.lineTo(xAt(23), hh - padB);
ctx.lineTo(xAt(0), hh - padB);
ctx.closePath();
ctx.fillStyle = grad;
ctx.fill();
ctx.beginPath();
hourly.forEach(function (pt, i) {
if (i === 0) ctx.moveTo(xAt(i), yAt(pt.temp));
else ctx.lineTo(xAt(i), yAt(pt.temp));
});
ctx.strokeStyle = '#f4842c';
ctx.lineWidth = 2.5;
ctx.stroke();
hourly.forEach(function (pt, i) {
if (i % 3!== 0) return;
ctx.fillStyle = '#f4842c';
ctx.beginPath(); ctx.arc(xAt(i), yAt(pt.temp), 3, 0, Math.PI * 2); ctx.fill();
ctx.fillStyle = 'rgba(220,220,220,.95)';
ctx.fillText(Math.round(pt.temp) + '°', xAt(i) - 8, yAt(pt.temp) - 8);
});
ctx.fillStyle = 'rgba(150,150,150,.95)';
ctx.fillText('溫度曲線（橘）／降雨機率（藍柱）', padL, 12);
}
function metricCard(parent, icon, label, value, sub) {
var card = h('div', CARD + 'flex:1;min-width:118px;text-align:center;', null, parent);
h('div', 'font-size:20px;', icon, card);
h('div', MUTED, label, card);
h('div', 'font-size:17px;font-weight:700;margin:2px 0;', value, card);
if (sub) h('div', MUTED, sub, card);
return card;
}
function render() {
renderFavorites();
content.innerHTML = '';
var fc = forecastFor(state.city, todayKey(0));
var today = fc.daily[0];
if (state.compare) { renderCompare(); return;}
fc.alerts.forEach(function (alert) {
h('div', 'padding:8px 11px;border-radius:8px;margin-bottom:7px;font-size:13px;' +
'background:' + (alert.level === '警戒'? 'rgba(230,57,70,.16)': 'rgba(240,180,40,.16)') +
';border:1px solid rgba(128,128,128,.35);',
alert.icon + ' ' + alert.text, content);
});
var hero = h('div', CARD + 'display:flex;gap:16px;align-items:center;flex-wrap:wrap;' +
'background:linear-gradient(120deg,rgba(61,139,253,.20),rgba(42,157,143,.14));', null, content);
h('div', 'font-size:56px;line-height:1;', today.condition.icon, hero);
var heroInfo = h('div', 'flex:1;min-width:190px;', null, hero);
h('div', 'font-size:22px;font-weight:800;', state.city + ' · ' + today.condition.label, heroInfo);
h('div', 'font-size:15px;margin-top:3px;',
Math.round(today.low) + '°C – ' + Math.round(today.high) + '°C', heroInfo);
h('div', MUTED + 'margin-top:3px;', today.date + '（週' + today.weekday +
'）· 示意預報，同一天結果固定不變', heroInfo);
var advice = h('div', 'min-width:210px;flex:1;', null, hero);
h('div', 'font-weight:700;font-size:13px;margin-bottom:4px;', '👕 穿著建議', advice);
clothingAdvice(today).forEach(function (tip) {
h('div', 'font-size:12.5px;line-height:1.65;', '• ' + tip, advice);
});
var metrics = h('div', 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;', null, content);
metricCard(metrics, '☔', '降雨機率', today.rainChance + '%',
today.rainMm? '雨量約 ' + today.rainMm + ' mm（示意）': '大致無雨');
metricCard(metrics, '💨', '風速', today.windKmh + ' km/h',
today.windKmh >= 32? '風勢偏強': '微風至和風');
metricCard(metrics, '💧', '濕度', today.humidity + '%',
today.humidity >= 85? '潮濕悶熱': '舒適範圍');
metricCard(metrics, '☀️', 'UV 指數', String(today.uv), uvLabel(today.uv) + '（示意）');
var aqi = aqiLabel(today.aqi);
var aqiCard = metricCard(metrics, '🌫️', 'AQI（示意）', String(today.aqi), aqi.label);
aqiCard.style.borderColor = aqi.color;
h('strong', 'font-size:13px;display:block;margin:14px 0 6px;', '24 小時預報（示意）', content);
var chart = canvasEl(content, 820, 230,
'width:100%;border:1px solid rgba(128,128,128,.3);border-radius:10px;');
drawHourlyChart(chart, fc.hourly);
h('strong', 'font-size:13px;display:block;margin:14px 0 6px;', '7 日預報（示意）', content);
var week = h('div', 'display:grid;grid-template-columns:repeat(auto-fit,minmax(104px,1fr));gap:8px;', null, content);
var weekMin = Math.min.apply(null, fc.daily.map(function (d) { return d.low;}));
var weekMax = Math.max.apply(null, fc.daily.map(function (d) { return d.high;}));
fc.daily.forEach(function (day, i) {
var card = h('div', CARD + 'text-align:center;padding:9px 6px;' +
(i === 0? 'border-color:#2f6fed;': ''), null, week);
h('div', 'font-size:12px;opacity:.8;', i === 0? '今天': '週' + day.weekday, card);
h('div', MUTED, day.date.slice(5), card);
h('div', 'font-size:30px;margin:4px 0;', day.condition.icon, card);
h('div', 'font-size:12px;', day.condition.label, card);
h('div', 'font-weight:700;margin-top:3px;',
Math.round(day.low) + '° / ' + Math.round(day.high) + '°', card);
var track = h('div', 'position:relative;height:6px;border-radius:3px;' +
'background:rgba(128,128,128,.3);margin:6px 2px;', null, card);
var leftPct = (day.low - weekMin) / Math.max(1, weekMax - weekMin) * 100;
var widthPct = (day.high - day.low) / Math.max(1, weekMax - weekMin) * 100;
h('div', 'position:absolute;top:0;height:100%;border-radius:3px;' +
'background:linear-gradient(90deg,#3d8bfd,#f4842c);left:' + leftPct +
'%;width:' + Math.max(8, widthPct) + '%;', null, track);
h('div', 'font-size:12px;color:#5b9bd5;', '☔ ' + day.rainChance + '%', card);
h('div', MUTED, '💨 ' + day.windKmh + ' · UV ' + day.uv, card);
});
status.textContent = state.city + '示意預報 · 種子由城市與日期決定，重新開啟結果相同';
}
function renderCompare() {
h('strong', 'font-size:14px;display:block;margin-bottom:8px;',
'22 縣市今日比較（示意）', content);
var table = h('table', 'width:100%;border-collapse:collapse;font-size:13px;', null, content);
var thead = h('thead', null, null, table);
var headRow = h('tr', 'text-align:left;opacity:.75;', null, thead);
['縣市', '天氣', '低溫', '高溫', '降雨%', '風速', 'UV', 'AQI', ''].forEach(function (t) {
h('th', 'padding:6px 8px;border-bottom:1px solid rgba(128,128,128,.4);', t, headRow);
});
var tbody = h('tbody', null, null, table);
WEATHER_CITIES.map(function (c) {
return { name: c.name, day: forecastFor(c.name, todayKey(0)).daily[0]};
}).sort(function (a, b) { return b.day.high - a.day.high;})
.forEach(function (row) {
var tr = h('tr', row.name === state.city? 'background:rgba(47,111,237,.13);': '', null, tbody);
[row.name, row.day.condition.icon + ' ' + row.day.condition.label,
Math.round(row.day.low) + '°', Math.round(row.day.high) + '°',
row.day.rainChance + '%', row.day.windKmh + ' km/h',
String(row.day.uv), String(row.day.aqi)].forEach(function (cell) {
h('td', 'padding:6px 8px;border-bottom:1px solid rgba(128,128,128,.2);', cell, tr);
});
var td = h('td', 'padding:4px 8px;border-bottom:1px solid rgba(128,128,128,.2);', null, tr);
var b = btn('查看', td, function () {
state.city = row.name;
citySel.value = row.name;
state.compare = false;
compareBtn.setAttribute('style', BTN);
render();
});
b.style.padding = '2px 9px';
});
status.textContent = '依今日高溫排序 · 全部為示意數據';
}
render();
}

/* ================= UI: 6. stocks ================= */

function openStocks(args, win) {
var body = rootBox(win);
var quotes = allQuotes(todayKey(0));
var byCode = {};
quotes.forEach(function (q) { byCode[q.code] = q;});
var watchlist = sGet('os2d.stocks.watchlist', ['2330', '0050', '2881']) || [];
var portfolio = sGet('os2d.stocks.portfolio', null) || newPortfolio(1000000);
if (!isObj(portfolio.positions)) portfolio = newPortfolio(1000000);
var state = { selected: quotes[0], tab: 'market', query: '',
sector: '全部', minChange: '', sortBy: 'changePct', onlyWatch: false};

var banner = h('div', BANNER + 'font-weight:600;',
'📈 示意數據：所有股價為種子亂數生成的虛構行情，非即時報價、非投資建議，投資請自行評估風險。', body);
void banner;
var indexEl = h('div', 'display:flex;gap:14px;flex-wrap:wrap;padding:8px 12px;' +
'border-bottom:1px solid rgba(128,128,128,.3);font-size:13px;flex:0 0 auto;', null, body);
var idx = marketIndex(todayKey(0));
h('strong', null, idx.name + ' ' + fmtInt(idx.value), indexEl);
h('span', 'color:' + (idx.change >= 0? '#e63946': '#2a9d8f') + ';font-weight:700;',
(idx.change >= 0? '▲ +': '▼ ') + idx.change + '（' +
(idx.changePct >= 0? '+': '') + idx.changePct + '%）', indexEl);
h('span', MUTED, '上漲 ' + idx.up + ' · 下跌 ' + idx.down + ' · 平盤 ' + idx.flat +
' · 成交金額約 ' + fmtInt(idx.turnoverYi) + ' 億（示意）', indexEl);

var bar = h('div', TOOLBAR, null, body);
var tabs = h('span', 'display:flex;gap:5px;', null, bar);
[['market', '行情'], ['watch', '自選股'], ['portfolio', '虛擬投資組合'],
['screener', '選股器']].forEach(function (pair) {
var b = btn(pair[1], tabs, function () {
state.tab = pair[0];
refreshTabs();
render();
});
b.dataset.tab = pair[0];
});
searchBox(bar, '搜尋代號 / 名稱…', function (q) { state.query = q; render();}, 160);
function refreshTabs() {
Array.prototype.forEach.call(tabs.children, function (b) {
b.setAttribute('style', b.dataset.tab === state.tab? BTN_ON: BTN);
});
}
refreshTabs();
var main = h('div', 'flex:1;display:flex;min-height:0;', null, body);
var left = h('div', 'flex:1;overflow:auto;padding:10px;min-width:0;', null, main);
var right = h('div', 'width:340px;flex:0 0 auto;border-left:1px solid rgba(128,128,128,.3);' +
'overflow:auto;padding:11px;box-sizing:border-box;', null, main);
var status = h('div', STATUSBAR, null, body);

function changeColor(v) { return v > 0? '#e63946': (v < 0? '#1f9d74': 'inherit');}
function quoteRow(q, parent) {
var active = state.selected && q.code === state.selected.code;
var row = h('div', 'display:grid;grid-template-columns:52px 1fr 74px 92px 76px;' +
'gap:6px;align-items:center;padding:7px 8px;border-radius:8px;cursor:pointer;' +
'font-size:13px;' + (active? 'background:rgba(47,111,237,.14);': ''), null, parent);
h('span', 'font-weight:700;', q.code, row);
var nameCell = h('span', 'min-width:0;', null, row);
h('div', 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', q.name, nameCell);
h('div', MUTED, q.sector, nameCell);
h('span', 'text-align:right;font-weight:700;', q.price.toFixed(2), row);
h('span', 'text-align:right;color:' + changeColor(q.change) + ';font-weight:600;',
(q.change > 0? '▲': q.change < 0? '▼': '—') + ' ' +
Math.abs(q.change).toFixed(2) + ' (' + (q.changePct > 0? '+': '') +
q.changePct + '%)', row);
h('span', 'text-align:right;opacity:.75;', fmtInt(q.volume) + ' 張', row);
row.addEventListener('click', function () {
state.selected = q;
render();
});
return row;
}
function renderMarketList(list, title) {
h('strong', 'font-size:13px;display:block;margin-bottom:6px;', title, left);
var head = h('div', 'display:grid;grid-template-columns:52px 1fr 74px 92px 76px;' +
'gap:6px;padding:0 8px 5px;font-size:11.5px;opacity:.65;', null, left);
['代號', '名稱', '股價（示意）', '漲跌', '成交量'].forEach(function (t, i) {
h('span', i >= 2? 'text-align:right;': '', t, head);
});
if (!list.length) { emptyNote(left, '沒有符合的股票'); return;}
list.forEach(function (q) { quoteRow(q, left);});
}
function drawCandleChart(canvas, quote) {
var ctx = canvas.getContext('2d');
if (!ctx) return;
var w = canvas.width, hh = canvas.height;
var series = quote.series.slice(-60);
var ma5 = movingAverage(quote.series, 5).slice(-60);
var ma20 = movingAverage(quote.series, 20).slice(-60);
ctx.clearRect(0, 0, w, hh);
var padL = 6, padR = 52, padT = 14;
var priceH = hh * 0.72;
var volTop = padT + priceH + 8;
var volH = hh - volTop - 18;
var maxP = Math.max.apply(null, series.map(function (d) { return d.high;}));
var minP = Math.min.apply(null, series.map(function (d) { return d.low;}));
var range = Math.max(0.01, maxP - minP);
maxP += range * 0.06; minP -= range * 0.06;
var maxV = Math.max.apply(null, series.map(function (d) { return d.volume;}));
function xAt(i) { return padL + (i + 0.5) / series.length * (w - padL - padR);}
function yAt(p) { return padT + (1 - (p - minP) / (maxP - minP)) * priceH;}
ctx.font = '10.5px sans-serif';
for (var g = 0; g <= 4; g++) {
var p = minP + (maxP - minP) * g / 4;
var y = yAt(p);
ctx.strokeStyle = 'rgba(128,128,128,.28)';
ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
ctx.fillStyle = 'rgba(160,160,160,.95)';
ctx.fillText(p.toFixed(p > 200? 0: 1), w - padR + 5, y + 3);
}
var candleW = Math.max(2, (w - padL - padR) / series.length * 0.62);
series.forEach(function (d, i) {
var up = d.close >= d.open;
var color = up? '#e63946': '#1f9d74';
ctx.strokeStyle = color;
ctx.fillStyle = color;
ctx.beginPath();
ctx.moveTo(xAt(i), yAt(d.high));
ctx.lineTo(xAt(i), yAt(d.low));
ctx.stroke();
var top = yAt(Math.max(d.open, d.close));
var bottom = yAt(Math.min(d.open, d.close));
ctx.fillRect(xAt(i) - candleW / 2, top, candleW, Math.max(1.4, bottom - top));
var vh = d.volume / maxV * volH;
ctx.globalAlpha = 0.55;
ctx.fillRect(xAt(i) - candleW / 2, volTop + volH - vh, candleW, vh);
ctx.globalAlpha = 1;
if (i % 12 === 0) {
ctx.fillStyle = 'rgba(160,160,160,.95)';
ctx.fillText(d.date.slice(5), xAt(i) - 14, hh - 4);
}
});
function drawMa(values, color, label, labelY) {
ctx.strokeStyle = color;
ctx.lineWidth = 1.6;
ctx.beginPath();
var started = false;
values.forEach(function (v, i) {
if (v == null) return;
if (!started) { ctx.moveTo(xAt(i), yAt(v)); started = true;}
else ctx.lineTo(xAt(i), yAt(v));
});
ctx.stroke();
ctx.lineWidth = 1;
ctx.fillStyle = color;
ctx.fillText(label, padL + 4, labelY);
}
drawMa(ma5, '#f4a261', 'MA5', 12);
drawMa(ma20, '#7b6fd6', 'MA20', 24);
ctx.fillStyle = 'rgba(160,160,160,.95)';
ctx.fillText('量', padL + 4, volTop + 10);
}
function renderDetail() {
right.innerHTML = '';
var q = state.selected;
if (!q) { emptyNote(right, '選擇一檔股票'); return;}
var head = h('div', 'display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;', null, right);
h('span', 'font-size:19px;font-weight:800;', q.code + ' ' + q.name, head);
h('span', MUTED, q.sector + '（示意）', head);
var priceRow = h('div', 'display:flex;align-items:baseline;gap:10px;margin:5px 0;', null, right);
h('span', 'font-size:30px;font-weight:800;color:' + changeColor(q.change) + ';',
q.price.toFixed(2), priceRow);
h('span', 'font-weight:700;color:' + changeColor(q.change) + ';',
(q.change > 0? '▲ +': q.change < 0? '▼ ': '') + q.change.toFixed(2) +
'（' + (q.changePct > 0? '+': '') + q.changePct + '%）', priceRow);
var watched = watchlist.indexOf(q.code) >= 0;
var watchBtn = btn(watched? '★ 自選中': '☆ 加入自選', priceRow, function () {
if (watched) watchlist = watchlist.filter(function (c) { return c!== q.code;});
else watchlist.push(q.code);
sSet('os2d.stocks.watchlist', watchlist);
render();
});
if (watched) watchBtn.setAttribute('style', BTN_ON);
var chart = canvasEl(right, 640, 380,
'width:100%;border:1px solid rgba(128,128,128,.3);border-radius:10px;');
drawCandleChart(chart, q);
var stats = h('div', 'display:grid;grid-template-columns:1fr 1fr;gap:5px 14px;' +
'font-size:12.5px;margin-top:9px;', null, right);
[['開盤', q.open.toFixed(2)], ['最高', q.high.toFixed(2)],
['最低', q.low.toFixed(2)], ['成交量', fmtInt(q.volume) + ' 張'],
['MA5', q.ma5? q.ma5.toFixed(2): '—'], ['MA20', q.ma20? q.ma20.toFixed(2): '—'],
['90日高', q.high90.toFixed(2)], ['90日低', q.low90.toFixed(2)]]
.forEach(function (row) {
var cell = h('div', 'display:flex;justify-content:space-between;', null, stats);
h('span', 'opacity:.7;', row[0], cell);
h('strong', null, row[1], cell);
});
h('strong', 'font-size:13px;display:block;margin:13px 0 6px;',
'虛擬交易（模擬，非投資建議）', right);
var tradeRow = h('div', 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;', null, right);
var sharesInput = h('input', INPUT + 'width:104px;', null, tradeRow);
sharesInput.type = 'number';
sharesInput.value = 1000;
sharesInput.min = 1;
h('span', 'font-size:12px;', '股', tradeRow);
var estimate = h('div', MUTED + 'margin-top:5px;', '', right);
function refreshEstimate() {
var shares = Math.max(0, Math.floor(Number(sharesInput.value) || 0));
estimate.textContent = '預估金額約 ' + fmtInt(q.price * shares) +
' 元（未含手續費/稅，示意）· 虛擬現金 ' + fmtInt(portfolio.cash) + ' 元';
}
sharesInput.addEventListener('input', refreshEstimate);
refreshEstimate();
btn('買進（虛擬）', tradeRow, function () { doTrade('buy', sharesInput.value);})
.style.background = 'rgba(230,57,70,.18)';
btn('賣出（虛擬）', tradeRow, function () { doTrade('sell', sharesInput.value);})
.style.background = 'rgba(31,157,116,.18)';
var held = portfolio.positions[q.code];
if (held) {
h('div', 'font-size:12.5px;margin-top:7px;',
'持有 ' + fmtInt(held.shares) + ' 股 · 平均成本 ' + held.avgCost.toFixed(2), right);
}
}
function doTrade(side, shares) {
var result = portfolioTrade(portfolio, state.selected, side, shares);
if (!result.ok) {
notify('股市示意', result.error, '📈');
status.textContent = '⚠️ ' + result.error;
return;
}
sSet('os2d.stocks.portfolio', portfolio);
notify('股市示意', (side === 'buy'? '虛擬買進 ': '虛擬賣出 ') +
state.selected.code + ' ' + fmtInt(shares) + ' 股', '📈');
render();
}
function renderPortfolio() {
var summary = portfolioSummary(portfolio, byCode);
h('strong', 'font-size:14px;display:block;margin-bottom:8px;',
'虛擬投資組合（模擬資金，非投資建議）', left);
var cards = h('div', 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;', null, left);
[['總資產', fmtInt(summary.total) + ' 元'],
['虛擬現金', fmtInt(summary.cash) + ' 元'],
['持股市值', fmtInt(summary.holdingsValue) + ' 元'],
['未實現損益', (summary.unrealized >= 0? '+': '') + fmtInt(summary.unrealized) +
'（' + summary.unrealizedPct + '%）']].forEach(function (pair) {
var card = h('div', CARD + 'flex:1;min-width:128px;', null, cards);
h('div', MUTED, pair[0], card);
h('div', 'font-size:16px;font-weight:700;margin-top:2px;', pair[1], card);
});
if (!summary.rows.length) {
emptyNote(left, '尚無持股，到行情頁選擇股票進行虛擬買進');
} else {
var table = h('table', 'width:100%;border-collapse:collapse;font-size:13px;', null, left);
var headRow = h('tr', 'text-align:left;opacity:.7;', null, h('thead', null, null, table));
['代號', '名稱', '股數', '均價', '現價（示意）', '市值', '損益'].forEach(function (t) {
h('th', 'padding:6px;border-bottom:1px solid rgba(128,128,128,.4);', t, headRow);
});
var tbody = h('tbody', null, null, table);
summary.rows.forEach(function (row) {
var tr = h('tr', 'cursor:pointer;', null, tbody);
[row.code, row.name, fmtInt(row.shares), row.avgCost.toFixed(2),
row.price.toFixed(2), fmtInt(row.value),
(row.pnl >= 0? '+': '') + fmtInt(row.pnl) + '（' + row.pnlPct + '%）']
.forEach(function (cell, i) {
var td = h('td', 'padding:6px;border-bottom:1px solid rgba(128,128,128,.2);' +
(i === 6? 'color:' + changeColor(row.pnl) + ';font-weight:600;': ''), cell, tr);
void td;
});
tr.addEventListener('click', function () {
state.selected = byCode[row.code];
render();
});
});
}
h('strong', 'font-size:13px;display:block;margin:14px 0 6px;', '交易紀錄', left);
if (!portfolio.trades.length) emptyNote(left, '尚無交易紀錄');
portfolio.trades.slice(0, 24).forEach(function (trade) {
var row = h('div', 'display:flex;gap:9px;font-size:12.5px;padding:5px 6px;' +
'border-bottom:1px solid rgba(128,128,128,.18);flex-wrap:wrap;', null, left);
h('span', 'font-weight:700;color:' + (trade.side === 'buy'? '#e63946': '#1f9d74') + ';',
trade.side === 'buy'? '買進': '賣出', row);
h('span', null, trade.code + ' ' + trade.name, row);
h('span', null, fmtInt(trade.shares) + ' 股 @ ' + trade.price.toFixed(2), row);
h('span', MUTED, '手續費 ' + trade.fee + (trade.tax? ' · 稅 ' + trade.tax: ''), row);
if (trade.realized!= null) {
h('span', 'color:' + changeColor(trade.realized) + ';',
'已實現 ' + (trade.realized >= 0? '+': '') + fmtInt(trade.realized), row);
}
h('span', MUTED + 'margin-left:auto;', fmtDate(trade.ts), row);
});
var resetRow = h('div', 'margin-top:12px;', null, left);
btn('重置虛擬資金（100 萬）', resetRow, function () {
portfolio = newPortfolio(1000000);
sSet('os2d.stocks.portfolio', portfolio);
render();
notify('股市示意', '虛擬投資組合已重置', '📈');
});
}
function renderScreener() {
h('strong', 'font-size:14px;display:block;margin-bottom:8px;', '選股器（示意數據）', left);
var form = h('div', CARD + 'display:flex;gap:12px;flex-wrap:wrap;align-items:end;margin-bottom:10px;', null, left);
var sectors = ['全部'].concat(quotes.map(function (q) { return q.sector;})
.filter(function (s, i, arr) { return arr.indexOf(s) === i;}));
var sectorWrap = h('label', 'font-size:12px;display:flex;flex-direction:column;gap:4px;', null, form);
h('span', null, '產業', sectorWrap);
selectBox(sectorWrap, sectors.map(function (s) { return { value: s, label: s};}),
state.sector, function (v) { state.sector = v; render();});
var changeWrap = h('label', 'font-size:12px;display:flex;flex-direction:column;gap:4px;', null, form);
h('span', null, '漲跌幅下限 %', changeWrap);
var changeInput = h('input', INPUT + 'width:96px;', null, changeWrap);
changeInput.type = 'number';
changeInput.step = '0.5';
changeInput.value = state.minChange;
changeInput.placeholder = '不限';
changeInput.addEventListener('change', function () {
state.minChange = changeInput.value;
render();
});
var sortWrap = h('label', 'font-size:12px;display:flex;flex-direction:column;gap:4px;', null, form);
h('span', null, '排序', sortWrap);
selectBox(sortWrap, [
{ value: 'changePct', label: '漲跌幅'},
{ value: 'volume', label: '成交量'},
{ value: 'price', label: '股價'}
], state.sortBy, function (v) { state.sortBy = v; render();});
var maCheck = checkRow(form, '站上 MA20', state.aboveMa20, function (on) {
state.aboveMa20 = on;
render();
});
void maCheck;
var results = screenStocks(quotes, {
sector: state.sector,
minChangePct: state.minChange === ''? null: Number(state.minChange),
sortBy: state.sortBy,
aboveMa20: state.aboveMa20,
query: state.query
});
h('div', MUTED + 'margin-bottom:5px;', '符合條件 ' + results.length + ' 檔（示意）', left);
results.forEach(function (q) { quoteRow(q, left);});
if (!results.length) emptyNote(left, '沒有符合條件的股票，試著放寬篩選');
}
function render() {
left.innerHTML = '';
if (state.tab === 'portfolio') renderPortfolio();
else if (state.tab === 'screener') renderScreener();
else if (state.tab === 'watch') {
var list = watchlist.map(function (code) { return byCode[code];})
.filter(Boolean)
.filter(function (q) {
return!state.query || (q.code + q.name).indexOf(state.query) >= 0;
});
renderMarketList(list, '自選股（' + list.length + ' 檔，示意行情）');
if (!list.length) {
h('div', MUTED + 'padding:8px;', '到行情頁點 ☆ 加入自選股。', left);
}
} else {
var sorted = quotes.slice().sort(function (a, b) { return b.changePct - a.changePct;})
.filter(function (q) {
return!state.query || (q.code + ' ' + q.name).indexOf(state.query) >= 0;
});
renderMarketList(sorted, '全部股票（依漲跌幅排序，示意）');
}
renderDetail();
status.textContent = '示意數據 · 非投資建議 · 虛擬現金 ' + fmtInt(portfolio.cash) + ' 元';
}
render();
}

  /* ================= UI: 7. news ================= */

  function openNews(args, win) {
    var body = rootBox(win);
    var articles = newsArticles();
    var bookmarks = sGet('os2d.news.bookmarks', {}) || {};
    var readSet = sGet('os2d.news.read', {}) || {};
    var state = { cat: '全部', query: '', view: 'list', current: null,
      fontSize: sGet('os2d.news.fontSize', 16) || 16, feed: false };
    var banner = h('div', BANNER, '📰 虛構示意新聞：所有報導皆為原創虛構內容，非真實新聞事件。', body);
    void banner;
    var bar = h('div', TOOLBAR, null, body);
    h('strong', 'font-size:14px;', '新聞閱讀', bar);
    searchBox(bar, '搜尋新聞 / 標籤…', function (q) {
      state.query = q; state.view = 'list'; render();
    }, 170);
    var editionBtn = btn('📅 今日精選', bar, function () {
      state.view = 'edition'; render();
    });
    var feedBtn = btn('RSS 摘要檢視', bar, function () {
      state.feed = !state.feed;
      feedBtn.setAttribute('style', state.feed ? BTN_ON : BTN);
      render();
    });
    var bookmarkBtn = btn('🔖 我的收藏', bar, function () {
      state.view = 'bookmarks'; render();
    });
    void editionBtn; void bookmarkBtn;
    var catRow = h('div', 'display:flex;gap:5px;flex-wrap:wrap;padding:7px 10px 0;', null, body);
    ['全部'].concat(NEWS_CATEGORIES).forEach(function (cat) {
      var b = btn(cat, catRow, function () {
        state.cat = cat;
        state.view = 'list';
        refreshCats();
        render();
      });
      b.dataset.cat = cat;
    });
    function refreshCats() {
      Array.prototype.forEach.call(catRow.children, function (b) {
        b.setAttribute('style', b.dataset.cat === state.cat ? BTN_ON : BTN);
      });
    }
    refreshCats();
    var content = h('div', 'flex:1;overflow:auto;padding:12px;min-height:0;', null, body);
    var status = h('div', STATUSBAR, null, body);

    function articleCard(article, parent, featured) {
      var card = h('article', CARD + 'cursor:pointer;margin-bottom:9px;' +
        (featured ? 'border-color:#2f6fed;background:rgba(47,111,237,.09);' : ''), null, parent);
      var meta = h('div', 'display:flex;gap:8px;align-items:center;font-size:12px;', null, card);
      h('span', 'background:rgba(47,111,237,.18);padding:1px 8px;border-radius:9px;font-weight:600;',
        article.cat, meta);
      h('span', MUTED, fmtDate(article.publishedAt) + ' · ' + article.author, meta);
      if (readSet[article.id]) h('span', MUTED, '已讀', meta);
      if (bookmarks[article.id]) h('span', null, '🔖', meta);
      h('h3', 'margin:7px 0 4px;font-size:' + (featured ? 20 : 16.5) + 'px;line-height:1.4;',
        article.title, card);
      h('p', 'margin:0;font-size:13px;opacity:.85;line-height:1.65;', article.summary, card);
      var foot = h('div', 'display:flex;gap:10px;margin-top:7px;font-size:12px;opacity:.72;', null, card);
      h('span', null, '閱讀約 ' + readingMinutes(article.body) + ' 分鐘', foot);
      h('span', null, '👁 ' + fmtInt(article.views), foot);
      h('span', null, article.tags.map(function (t) { return '#' + t; }).join(' '), foot);
      card.addEventListener('click', function () { openArticle(article); });
      return card;
    }
    function renderList(list, title) {
      content.innerHTML = '';
      if (title) h('h2', 'font-size:17px;margin:2px 0 11px;', title, content);
      if (!list.length) { emptyNote(content, '沒有符合的新聞'); return; }
      if (state.feed) {
        var feedBox = h('div', 'font-family:ui-monospace,monospace;font-size:12.5px;' +
          'line-height:1.8;white-space:pre-wrap;' + CARD, null, content);
        var lines = ['<?xml version="1.0" encoding="UTF-8"?>',
          '<rss version="2.0"><channel>',
          '  <title>WhiskyBoss 示意新聞</title>',
          '  <description>虛構示意新聞摘要</description>'];
        list.slice(0, 20).forEach(function (a) {
          lines.push('  <item>');
          lines.push('    <title>' + esc(a.title) + '</title>');
          lines.push('    <category>' + esc(a.cat) + '</category>');
          lines.push('    <description>' + esc(a.summary) + '</description>');
          lines.push('    <pubDate>' + new Date(a.publishedAt).toUTCString() + '</pubDate>');
          lines.push('  </item>');
        });
        lines.push('</channel></rss>');
        feedBox.textContent = lines.join('\n');
        status.textContent = 'RSS-like 摘要檢視（示意）· ' + list.length + ' 則';
        return;
      }
      list.forEach(function (a, i) { articleCard(a, content, i === 0 && state.view === 'edition'); });
      status.textContent = '共 ' + list.length + ' 則虛構示意新聞';
    }
    function openArticle(article) {
      state.current = article;
      state.view = 'article';
      readSet[article.id] = true;
      sSet('os2d.news.read', readSet);
      render();
    }
    function renderArticle() {
      var a = state.current;
      content.innerHTML = '';
      var top = h('div', 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:10px;', null, content);
      btn('← 返回列表', top, function () { state.view = 'list'; render(); });
      var bmBtn = btn(bookmarks[a.id] ? '🔖 已收藏' : '☆ 收藏', top, function () {
        bookmarks[a.id] = !bookmarks[a.id];
        if (!bookmarks[a.id]) delete bookmarks[a.id];
        sSet('os2d.news.bookmarks', bookmarks);
        renderArticle();
      });
      if (bookmarks[a.id]) bmBtn.setAttribute('style', BTN_ON);
      btn('A−', top, function () {
        state.fontSize = clamp(state.fontSize - 1, 13, 22);
        sSet('os2d.news.fontSize', state.fontSize);
        renderArticle();
      });
      h('span', 'font-size:12px;', '字體 ' + state.fontSize, top);
      btn('A+', top, function () {
        state.fontSize = clamp(state.fontSize + 1, 13, 22);
        sSet('os2d.news.fontSize', state.fontSize);
        renderArticle();
      });
      btn('⬇ 儲存到文件', top, function () {
        ensureDir('/home/user/Documents');
        var path = '/home/user/Documents/' + a.id + '.txt';
        if (fsWrite(path, a.title + '\n' + a.cat + ' · ' + a.author + ' · ' +
            fmtDate(a.publishedAt) + '\n（虛構示意新聞）\n\n' + a.body)) {
          notify('新聞', '已儲存到 ' + path, '📰');
        } else {
          downloadText(a.id + '.txt', a.title + '\n\n' + a.body);
        }
      });
      var wrap = h('article', 'max-width:720px;margin:0 auto;', null, content);
      h('span', 'background:rgba(47,111,237,.18);padding:2px 10px;border-radius:10px;' +
        'font-size:12px;font-weight:600;', a.cat, wrap);
      h('h1', 'font-size:26px;line-height:1.4;margin:11px 0 7px;', a.title, wrap);
      h('div', MUTED + 'margin-bottom:14px;',
        a.author + ' · ' + fmtDate(a.publishedAt) + ' · 閱讀約 ' +
        readingMinutes(a.body) + ' 分鐘 · 👁 ' + fmtInt(a.views) + ' · 虛構示意', wrap);
      h('p', 'font-size:' + (state.fontSize + 1) + 'px;line-height:1.8;font-weight:600;',
        a.summary, wrap);
      a.body.split('\n\n').forEach(function (para) {
        h('p', 'font-size:' + state.fontSize + 'px;line-height:1.9;margin:0 0 13px;', para, wrap);
      });
      var tagRow = h('div', 'display:flex;gap:6px;flex-wrap:wrap;margin:14px 0;', null, wrap);
      a.tags.forEach(function (tag) {
        btn('#' + tag, tagRow, function () {
          state.query = tag;
          state.view = 'list';
          render();
        });
      });
      h('strong', 'font-size:15px;display:block;margin:18px 0 9px;', '相關新聞（標籤相似）', wrap);
      var related = relatedArticles(a, articles, 4);
      if (!related.length) emptyNote(wrap, '尚無相關新聞');
      related.forEach(function (rel) { articleCard(rel, wrap, false); });
      status.textContent = a.title + ' · 虛構示意新聞';
      content.scrollTop = 0;
    }
    function render() {
      if (state.view === 'article' && state.current) { renderArticle(); return; }
      if (state.view === 'edition') {
        renderList(dailyEdition(articles, todayKey(0)),
          '📅 今日精選（' + todayKey(0) + '，每日固定）');
        return;
      }
      if (state.view === 'bookmarks') {
        var saved = articles.filter(function (a) { return bookmarks[a.id]; });
        renderList(saved, '🔖 我的收藏（' + saved.length + '）');
        return;
      }
      renderList(searchNews(articles, state.query, state.cat),
        state.query ? '搜尋「' + state.query + '」' : null);
    }
    render();
  }

  /* ================= UI: 8. ebook ================= */

  function openEbook(args, win) {
    var body = rootBox(win);
    var books = ebookLibrary();
    var progress = sGet('os2d.ebook.progress', {}) || {};
    var bookmarks = sGet('os2d.ebook.bookmarks', []) || [];
    var highlights = sGet('os2d.ebook.highlights', []) || [];
    var settings = Object.assign({ fontSize: 17, theme: 'paper', charsPerPage: 520 },
      sGet('os2d.ebook.settings', {}) || {});
    var state = { book: null, pages: [], page: 0, query: '' };
    var THEMES = {
      paper: { label: '紙色', bg: '#f7f1e3', fg: '#33302a' },
      white: { label: '純白', bg: '#ffffff', fg: '#222222' },
      dark: { label: '夜間', bg: '#1c1f26', fg: '#e6e2d8' },
      green: { label: '護眼綠', bg: '#dcead2', fg: '#2c3a2a' }
    };

    var bar = h('div', TOOLBAR, null, body);
    h('strong', 'font-size:14px;', '📚 電子書', bar);
    var backBtn = btn('← 書庫', bar, function () { showLibrary(); });
    backBtn.style.display = 'none';
    h('span', MUTED + 'margin-left:auto;', '8 本原創短篇 · 進度/書籤自動保存', bar);
    var content = h('div', 'flex:1;overflow:auto;padding:12px;min-height:0;', null, body);
    var status = h('div', STATUSBAR, null, body);

    function bookCover(book, parent, big) {
      var hues = { sea: '#2e7fb8', mountain: '#4a8a3f', street: '#bc6c25',
        star: '#3a3f8a', river: '#2a9d8f', market: '#e07a5f',
        train: '#606c38', garden: '#7fb069' };
      var cover = h('div', 'border-radius:8px;color:#fff;display:flex;' +
        'flex-direction:column;justify-content:space-between;padding:12px;' +
        'box-sizing:border-box;background:linear-gradient(150deg,' +
        (hues[book.theme] || '#555') + ',#23262e);height:' + (big ? 190 : 128) + 'px;', null, parent);
      h('div', 'font-size:11px;opacity:.85;', book.cat, cover);
      h('div', 'font-size:' + (big ? 23 : 18) + 'px;font-weight:800;line-height:1.35;',
        book.title, cover);
      h('div', 'font-size:12px;opacity:.9;', book.author, cover);
      return cover;
    }
    function showLibrary() {
      state.book = null;
      backBtn.style.display = 'none';
      content.innerHTML = '';
      h('h2', 'font-size:17px;margin:2px 0 11px;', '我的書庫（原創短篇）', content);
      var grid = h('div', 'display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:13px;', null, content);
      books.forEach(function (book) {
        var card = h('div', CARD + 'padding:9px;cursor:pointer;', null, grid);
        bookCover(book, card, false);
        h('div', 'font-weight:700;margin-top:8px;', book.title, card);
        h('div', MUTED, book.author + ' · ' + book.cat + ' · ' +
          book.chapters.length + ' 章 · 約 ' + fmtInt(book.totalChars) + ' 字', card);
        var saved = progress[book.id];
        if (saved && saved.pct > 0) {
          var track = h('div', 'height:5px;background:rgba(128,128,128,.3);border-radius:3px;margin-top:7px;', null, card);
          h('div', 'height:100%;border-radius:3px;background:#2f6fed;width:' + saved.pct + '%;', null, track);
          h('div', MUTED + 'margin-top:3px;', '已讀 ' + saved.pct + '%', card);
        }
        card.addEventListener('click', function () { openBook(book); });
      });
      if (bookmarks.length || highlights.length) {
        h('strong', 'font-size:14px;display:block;margin:18px 0 8px;', '書籤與劃線', content);
        bookmarks.forEach(function (bm, i) {
          var row = h('div', CARD + 'display:flex;gap:8px;align-items:center;margin-bottom:6px;', null, content);
          h('span', 'flex:1;font-size:13px;', '🔖 ' + bm.bookTitle + ' · 第 ' +
            (bm.page + 1) + ' 頁', row);
          btn('前往', row, function () {
            var book = books.filter(function (b) { return b.id === bm.bookId; })[0];
            if (book) openBook(book, bm.page);
          });
          btn('刪除', row, function () {
            bookmarks.splice(i, 1);
            sSet('os2d.ebook.bookmarks', bookmarks);
            showLibrary();
          });
        });
        highlights.slice(0, 10).forEach(function (hl) {
          h('div', CARD + 'margin-bottom:6px;font-size:13px;',
            '🖍️ ' + hl.bookTitle + '：「' + hl.text + '」', content);
        });
        btn('⬇ 匯出筆記（書籤+劃線）', content, exportNotes);
      }
      status.textContent = '共 ' + books.length + ' 本原創短篇 · 點封面開始閱讀';
    }
    function exportNotes() {
      var lines = ['WhiskyBoss 電子書筆記匯出', ''];
      lines.push('== 書籤 ==');
      bookmarks.forEach(function (bm) {
        lines.push('- ' + bm.bookTitle + ' 第 ' + (bm.page + 1) + ' 頁');
      });
      lines.push('', '== 劃線 ==');
      highlights.forEach(function (hl) {
        lines.push('- ' + hl.bookTitle + '：「' + hl.text + '」');
      });
      var text = lines.join('\n');
      ensureDir('/home/user/Documents');
      if (fsWrite('/home/user/Documents/ebook-notes.txt', text)) {
        notify('電子書', '筆記已儲存到 ~/Documents/ebook-notes.txt', '📚');
      } else {
        downloadText('ebook-notes.txt', text);
      }
    }
    function openBook(book, startPage) {
      state.book = book;
      state.pages = bookPages(book, settings.charsPerPage);
      var saved = progress[book.id];
      state.page = startPage != null ? startPage :
        clamp(saved ? saved.page : 0, 0, state.pages.length - 1);
      backBtn.style.display = '';
      renderReader();
    }
    function saveProgress() {
      if (!state.book) return;
      progress[state.book.id] = {
        page: state.page,
        pct: readingProgress(state.book, state.page, state.pages.length)
      };
      sSet('os2d.ebook.progress', progress);
    }
    function renderReader() {
      var book = state.book;
      content.innerHTML = '';
      var layout = h('div', 'display:flex;gap:12px;align-items:flex-start;', null, content);
      var toc = h('div', 'width:196px;flex:0 0 auto;' + CARD + 'position:sticky;top:0;', null, layout);
      bookCover(book, toc, false);
      h('strong', 'font-size:13px;display:block;margin:11px 0 6px;', '目錄', toc);
      book.chapters.forEach(function (chapter, ci) {
        var firstPage = state.pages.findIndex(function (p) { return p.chapter === ci; });
        var b = btn((ci + 1) + '. ' + chapter.title, toc, function () {
          state.page = firstPage;
          saveProgress();
          renderReader();
        });
        b.style.display = 'block';
        b.style.width = '100%';
        b.style.textAlign = 'left';
        b.style.marginBottom = '4px';
        if (state.pages[state.page] && state.pages[state.page].chapter === ci) {
          b.setAttribute('style', BTN_ON + 'display:block;width:100%;text-align:left;margin-bottom:4px;');
        }
      });
      h('strong', 'font-size:13px;display:block;margin:12px 0 6px;', '閱讀設定', toc);
      var fontRow = h('div', 'display:flex;gap:5px;align-items:center;', null, toc);
      btn('A−', fontRow, function () {
        settings.fontSize = clamp(settings.fontSize - 1, 14, 24);
        sSet('os2d.ebook.settings', settings);
        renderReader();
      });
      h('span', 'font-size:12px;', '字體 ' + settings.fontSize, fontRow);
      btn('A+', fontRow, function () {
        settings.fontSize = clamp(settings.fontSize + 1, 14, 24);
        sSet('os2d.ebook.settings', settings);
        renderReader();
      });
      var themeRow = h('div', 'display:flex;gap:5px;flex-wrap:wrap;margin-top:7px;', null, toc);
      Object.keys(THEMES).forEach(function (key) {
        var b = btn(THEMES[key].label, themeRow, function () {
          settings.theme = key;
          sSet('os2d.ebook.settings', settings);
          renderReader();
        });
        if (settings.theme === key) b.setAttribute('style', BTN_ON);
      });
      h('div', 'font-size:12px;margin:10px 0 4px;opacity:.85;', '每頁字數（重新分頁）', toc);
      selectBox(toc, [360, 520, 720, 960].map(function (n) {
        return { value: n, label: n + ' 字/頁' };
      }), settings.charsPerPage, function (v) {
        var ratio = state.pages.length ? state.page / state.pages.length : 0;
        settings.charsPerPage = Number(v);
        sSet('os2d.ebook.settings', settings);
        state.pages = bookPages(book, settings.charsPerPage);
        state.page = clamp(Math.floor(ratio * state.pages.length), 0, state.pages.length - 1);
        saveProgress();
        renderReader();
      });
      h('strong', 'font-size:13px;display:block;margin:12px 0 6px;', '書內搜尋', toc);
      searchBox(toc, '關鍵字…', function (q) {
        state.query = q;
        renderSearchResults(q);
      }, 150);
      var searchResults = h('div', 'margin-top:6px;display:flex;flex-direction:column;gap:4px;', null, toc);
      function renderSearchResults(q) {
        searchResults.innerHTML = '';
        if (!trim(q)) return;
        var hits = searchInBook(book, q);
        if (!hits.length) { h('div', MUTED, '找不到「' + q + '」', searchResults); return; }
        hits.slice(0, 8).forEach(function (hit) {
          var b = btn(hit.chapterTitle + '：…' + hit.snippet + '…', searchResults, function () {
            var pageIdx = state.pages.findIndex(function (p) {
              return p.chapter === hit.chapter && p.text.indexOf(q) >= 0;
            });
            if (pageIdx >= 0) {
              state.page = pageIdx;
              saveProgress();
              renderReader();
            }
          });
          b.style.textAlign = 'left';
          b.style.fontSize = '11.5px';
          b.style.whiteSpace = 'normal';
        });
      }

      var readerWrap = h('div', 'flex:1;min-width:0;', null, layout);
      var theme = THEMES[settings.theme] || THEMES.paper;
      var page = state.pages[state.page];
      var pageEl = h('div', 'border-radius:12px;padding:26px 30px;min-height:430px;' +
        'box-shadow:0 8px 26px rgba(0,0,0,.18);background:' + theme.bg +
        ';color:' + theme.fg + ';', null, readerWrap);
      h('div', 'font-size:12px;opacity:.65;margin-bottom:4px;',
        book.title + ' · ' + book.author, pageEl);
      h('h2', 'font-size:21px;margin:0 0 16px;',
        '第' + (page.chapter + 1) + '章　' + page.chapterTitle, pageEl);
      page.text.split('\n\n').forEach(function (para) {
        h('p', 'font-size:' + settings.fontSize + 'px;line-height:1.95;margin:0 0 14px;' +
          'text-indent:2em;', para, pageEl);
      });
      var nav = h('div', 'display:flex;gap:7px;align-items:center;margin-top:12px;flex-wrap:wrap;', null, readerWrap);
      var prevBtn = btn('← 上一頁', nav, function () {
        if (state.page > 0) { state.page--; saveProgress(); renderReader(); }
      });
      prevBtn.disabled = state.page === 0;
      var pct = readingProgress(book, state.page, state.pages.length);
      h('span', 'font-size:13px;', '第 ' + (state.page + 1) + ' / ' +
        state.pages.length + ' 頁（' + pct + '%）', nav);
      var nextBtn = btn('下一頁 →', nav, function () {
        if (state.page < state.pages.length - 1) {
          state.page++; saveProgress(); renderReader();
        } else {
          notify('電子書', '已讀完《' + book.title + '》🎉', '📚');
        }
      });
      nextBtn.disabled = state.page >= state.pages.length - 1;
      btn('🔖 加入書籤', nav, function () {
        bookmarks.unshift({ bookId: book.id, bookTitle: book.title, page: state.page });
        sSet('os2d.ebook.bookmarks', bookmarks);
        notify('電子書', '已加入書籤：第 ' + (state.page + 1) + ' 頁', '🔖');
      });
      btn('🖍️ 劃線選取文字', nav, function () {
        var selected = '';
        try { selected = String(globalThis.getSelection() || ''); } catch (e) { /* ignore */ }
        if (!trim(selected)) {
          notify('電子書', '請先用滑鼠選取要劃線的文字', '🖍️');
          return;
        }
        highlights.unshift({ bookId: book.id, bookTitle: book.title,
          text: trim(selected).slice(0, 120), page: state.page });
        sSet('os2d.ebook.highlights', highlights);
        notify('電子書', '已劃線：「' + trim(selected).slice(0, 24) + '…」', '🖍️');
      });
      btn('📖 查字典（示意）', nav, function () {
        var selected = '';
        try { selected = String(globalThis.getSelection() || ''); } catch (e) { /* ignore */ }
        var info = dictionaryStub(trim(selected) || '閱讀');
        notify('字典（示意）', info.word + ' · ' + info.kind + ' · ' +
          info.length + ' 字 · ' + info.strokesHint, '📖');
        status.textContent = info.note;
      });
      var track = h('div', 'height:6px;background:rgba(128,128,128,.3);border-radius:3px;margin-top:10px;', null, readerWrap);
      h('div', 'height:100%;border-radius:3px;background:#2f6fed;width:' + pct + '%;', null, track);
      status.textContent = '《' + book.title + '》' + page.chapterTitle +
        ' · 進度 ' + pct + '% · 選取文字可劃線/查字典（示意）';
      content.scrollTop = 0;
    }
    showLibrary();
    if (args && args.bookId) {
      var target = books.filter(function (b) { return b.id === args.bookId; })[0];
      if (target) openBook(target);
    }
  }

  /* ================= UI: 9. vault ================= */

  function openVault(args, win) {
    var body = rootBox(win);
    var meta = sGet('os2d.vault.meta', null);
    var state = { unlocked: false, master: '', entries: [], query: '',
      category: '全部', editing: null, lockTimer: 0, autoLockMin: 5,
      showPasswords: {} };
    var CATEGORIES = ['全部', '網站', '金融', '郵件', '工作', '社群', '其他'];
    var banner = h('div', BANNER + 'font-weight:600;',
      '🔑 本機示意密碼管理員：以 XOR 混淆存於本機，非真正加密保管，請勿存放真實重要密碼。', body);
    void banner;
    var content = h('div', 'flex:1;overflow:auto;padding:14px;min-height:0;', null, body);
    var status = h('div', STATUSBAR, null, body);

    function persist() {
      var payload = vaultEncrypt(JSON.stringify(state.entries), state.master);
      sSet('os2d.vault.data', payload);
    }
    function loadEntries() {
      var payload = sGet('os2d.vault.data', null);
      if (!payload) { state.entries = []; return true; }
      try {
        state.entries = JSON.parse(vaultDecrypt(payload, state.master));
        if (!Array.isArray(state.entries)) state.entries = [];
        return true;
      } catch (e) { return false; }
    }
    function armAutoLock() {
      clearTimeout(state.lockTimer);
      if (!state.unlocked || !state.autoLockMin) return;
      state.lockTimer = setTimeout(function () {
        lock('已因閒置自動鎖定');
      }, state.autoLockMin * 60000);
    }
    function lock(message) {
      state.unlocked = false;
      state.master = '';
      state.entries = [];
      state.showPasswords = {};
      clearTimeout(state.lockTimer);
      renderLock(message);
    }
    function renderLock(message) {
      content.innerHTML = '';
      var card = h('div', CARD + 'max-width:420px;margin:36px auto;padding:22px;', null, content);
      h('div', 'font-size:44px;text-align:center;', '🔐', card);
      h('h2', 'text-align:center;margin:8px 0 4px;font-size:19px;',
        meta ? '解鎖密碼庫' : '建立密碼庫', card);
      h('p', MUTED + 'text-align:center;line-height:1.7;',
        meta ? '輸入主密碼解鎖（示意混淆，非真正加密）' :
          '設定一組主密碼。資料以 XOR 混淆存在本機，僅供示意，請勿用真實密碼。', card);
      if (message) {
        h('div', 'text-align:center;font-size:13px;margin:8px 0;color:#e0a23c;', message, card);
      }
      var pwInput = h('input', INPUT + 'width:100%;margin-top:10px;font-size:15px;padding:9px;', null, card);
      pwInput.type = 'password';
      pwInput.placeholder = meta ? '主密碼' : '設定主密碼（至少 8 字元）';
      var meterWrap = h('div', 'margin-top:8px;', null, card);
      var meterTrack = h('div', 'height:7px;background:rgba(128,128,128,.3);border-radius:4px;overflow:hidden;', null, meterWrap);
      var meterFill = h('div', 'height:100%;width:0%;background:#e63946;transition:width .25s;', null, meterTrack);
      var meterLabel = h('div', MUTED + 'margin-top:4px;', '', meterWrap);
      pwInput.addEventListener('input', function () {
        var s = passwordStrength(pwInput.value);
        var colors = ['#e63946', '#f4842c', '#e9c46a', '#7fb069', '#2a9d8f'];
        meterFill.style.width = (s.level + 1) * 20 + '%';
        meterFill.style.background = colors[s.level];
        meterLabel.textContent = pwInput.value ?
          '強度：' + s.label + '（約 ' + s.bits + ' bits）' +
          (s.tips.length ? ' · ' + s.tips[0] : '') : '';
      });
      var confirmInput = null;
      if (!meta) {
        confirmInput = h('input', INPUT + 'width:100%;margin-top:8px;font-size:15px;padding:9px;', null, card);
        confirmInput.type = 'password';
        confirmInput.placeholder = '再次輸入主密碼';
      }
      var errorEl = h('div', 'color:#e63946;font-size:13px;margin-top:8px;min-height:18px;', '', card);
      var submit = btn(meta ? '🔓 解鎖' : '建立密碼庫', card, function () {
        var pw = pwInput.value;
        if (!meta) {
          if (pw.length < 8) { errorEl.textContent = '主密碼至少需要 8 個字元'; return; }
          if (confirmInput && confirmInput.value !== pw) {
            errorEl.textContent = '兩次輸入的主密碼不一致';
            return;
          }
          meta = { hash: simpleHash('master:' + pw), createdAt: Date.now() };
          sSet('os2d.vault.meta', meta);
          state.master = pw;
          state.entries = seedEntries();
          state.unlocked = true;
          persist();
          armAutoLock();
          renderMain();
          notify('密碼管理員', '密碼庫已建立（示意），已加入範例項目', '🔑');
          return;
        }
        if (simpleHash('master:' + pw) !== meta.hash) {
          errorEl.textContent = '主密碼錯誤，請再試一次';
          pwInput.value = '';
          return;
        }
        state.master = pw;
        if (!loadEntries()) {
          errorEl.textContent = '資料解碼失敗（示意混淆）';
          return;
        }
        state.unlocked = true;
        armAutoLock();
        renderMain();
      });
      submit.style.width = '100%';
      submit.style.padding = '10px';
      submit.style.marginTop = '8px';
      submit.style.fontSize = '15px';
      pwInput.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') submit.click();
      });
      if (meta) {
        var resetBtn = btn('忘記主密碼？重置密碼庫（清除全部示意資料）', card, function () {
          meta = null;
          sSet('os2d.vault.meta', null);
          sSet('os2d.vault.data', null);
          renderLock('已重置，請重新建立密碼庫');
        });
        resetBtn.style.width = '100%';
        resetBtn.style.marginTop = '9px';
        resetBtn.setAttribute('style', BTN_DANGER + 'width:100%;margin-top:9px;');
      }
      status.textContent = '本機示意 · 非真正加密保管 · 請勿存放真實重要密碼';
      setTimeout(function () { pwInput.focus(); }, 60);
    }
    function seedEntries() {
      return [
        { id: vaultEntryId(), site: '範例郵件', username: 'demo@example.com',
          password: 'Demo-Pass-2026!', url: 'https://example.com',
          notes: '示意範例，可刪除', category: '郵件', updatedAt: Date.now() },
        { id: vaultEntryId(), site: '範例論壇', username: 'kavalan_demo',
          password: 'Forum#Demo88', url: 'https://example.org',
          notes: '', category: '社群', updatedAt: Date.now() },
        { id: vaultEntryId(), site: '範例雲端硬碟', username: 'demo.user',
          password: 'Cloud-Demo-123', url: 'https://example.net',
          notes: '示意範例', category: '工作', updatedAt: Date.now() }
      ];
    }
    function strengthBadge(pw, parent) {
      var s = passwordStrength(pw);
      var colors = ['#e63946', '#f4842c', '#c9a227', '#7fb069', '#2a9d8f'];
      var badge = h('span', 'font-size:11px;padding:1px 7px;border-radius:8px;color:#fff;' +
        'background:' + colors[s.level] + ';', s.label + ' ' + s.bits + 'b', parent);
      return badge;
    }
    function renderMain() {
      content.innerHTML = '';
      var bar = h('div', 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:11px;', null, content);
      h('strong', 'font-size:15px;', '🔑 密碼庫（' + state.entries.length + ' 項）', bar);
      searchBox(bar, '搜尋網站 / 帳號…', function (q) {
        state.query = q; renderEntries();
      }, 170);
      selectBox(bar, CATEGORIES.map(function (c) { return { value: c, label: c }; }),
        state.category, function (v) { state.category = v; renderEntries(); });
      btn('＋ 新增項目', bar, function () { renderEditor(null); });
      btn('🎲 密碼產生器', bar, renderGenerator);
      btn('⬇ 匯出（示意密文）', bar, exportVault);
      var importInput = h('input', 'display:none;', null, bar);
      importInput.type = 'file';
      importInput.accept = '.json,application/json';
      btn('⬆ 匯入', bar, function () { importInput.click(); });
      importInput.addEventListener('change', function () {
        var file = importInput.files && importInput.files[0];
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function () { importVault(String(reader.result)); };
        reader.readAsText(file);
        importInput.value = '';
      });
      var lockSelect = selectBox(bar, [
        { value: 0, label: '自動鎖定：關' },
        { value: 1, label: '自動鎖定：1 分鐘' },
        { value: 5, label: '自動鎖定：5 分鐘' },
        { value: 15, label: '自動鎖定：15 分鐘' }
      ], state.autoLockMin, function (v) {
        state.autoLockMin = Number(v);
        armAutoLock();
      });
      void lockSelect;
      btn('🔒 立即鎖定', bar, function () { lock('已手動鎖定'); });
      var panel = h('div', null, null, content);
      var listWrap = h('div', 'display:flex;flex-direction:column;gap:8px;', null, content);
      state._panel = panel;
      state._listWrap = listWrap;
      renderEntries();
      status.textContent = '已解鎖 · 自動鎖定 ' +
        (state.autoLockMin ? state.autoLockMin + ' 分鐘' : '關閉') +
        ' · 本機示意混淆，非真正加密';
      armAutoLock();
    }
    function visibleEntries() {
      var q = trim(state.query).toLowerCase();
      return state.entries.filter(function (e) {
        if (state.category !== '全部' && e.category !== state.category) return false;
        if (!q) return true;
        return (e.site + ' ' + e.username + ' ' + e.url).toLowerCase().indexOf(q) >= 0;
      }).sort(function (a, b) { return a.site.localeCompare(b.site); });
    }
    function renderEntries() {
      var listWrap = state._listWrap;
      if (!listWrap) return;
      listWrap.innerHTML = '';
      var list = visibleEntries();
      if (!list.length) { emptyNote(listWrap, '沒有符合的項目，點「新增項目」建立'); return; }
      list.forEach(function (entry) {
        var card = h('div', CARD + 'display:flex;gap:11px;align-items:flex-start;', null, listWrap);
        h('div', 'width:42px;height:42px;border-radius:10px;flex:0 0 auto;display:flex;' +
          'align-items:center;justify-content:center;font-size:19px;' +
          'background:rgba(47,111,237,.16);', '🔑', card);
        var info = h('div', 'flex:1;min-width:0;', null, card);
        var titleRow = h('div', 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;', null, info);
        h('strong', 'font-size:14.5px;', entry.site, titleRow);
        h('span', MUTED, entry.category, titleRow);
        strengthBadge(entry.password, titleRow);
        h('div', 'font-size:13px;margin-top:3px;', '帳號：' + entry.username, info);
        var pwRow = h('div', 'display:flex;gap:6px;align-items:center;margin-top:3px;flex-wrap:wrap;', null, info);
        var shown = state.showPasswords[entry.id];
        h('code', 'font-size:13px;background:rgba(128,128,128,.14);padding:2px 8px;border-radius:5px;',
          shown ? entry.password : '••••••••••', pwRow);
        var toggle = btn(shown ? '隱藏' : '顯示', pwRow, function () {
          state.showPasswords[entry.id] = !state.showPasswords[entry.id];
          renderEntries();
          armAutoLock();
        });
        toggle.style.padding = '2px 8px';
        var copyBtn = btn('複製密碼', pwRow, function () {
          copyText(entry.password, function (ok) {
            notify('密碼管理員', ok ? '已複製，30 秒後自動清除剪貼簿（示意）' : '複製失敗', '🔑');
            if (ok) {
              setTimeout(function () {
                copyText('', function () { /* cleared */ });
                status.textContent = '剪貼簿已自動清除（示意）';
              }, 30000);
            }
          });
          armAutoLock();
        });
        copyBtn.style.padding = '2px 8px';
        if (entry.url) h('div', MUTED + 'margin-top:3px;', entry.url, info);
        if (entry.notes) h('div', 'font-size:12.5px;opacity:.85;margin-top:2px;', entry.notes, info);
        var actions = h('div', 'display:flex;flex-direction:column;gap:5px;flex:0 0 auto;', null, card);
        btn('編輯', actions, function () { renderEditor(entry); });
        btn('外洩檢查（示意）', actions, function () {
          var result = breachCheckDemo(entry.password);
          notify('外洩檢查（示意）', result.found ?
            '⚠️ 此密碼在常見清單中，示意出現 ' + fmtInt(result.count) + ' 次' :
            '未在常見密碼清單中（示意檢查）', '🔍');
          status.textContent = result.note;
        });
        var del = btn('刪除', actions, function () {
          state.entries = state.entries.filter(function (e) { return e.id !== entry.id; });
          persist();
          renderMain();
        });
        del.setAttribute('style', BTN_DANGER);
      });
    }
    function fieldRow(parent, label, value, type, placeholder) {
      var row = h('label', 'display:flex;flex-direction:column;gap:4px;font-size:12.5px;flex:1;min-width:180px;', null, parent);
      h('span', 'opacity:.85;', label, row);
      var input = h('input', INPUT + 'width:100%;', null, row);
      input.type = type || 'text';
      input.value = value || '';
      if (placeholder) input.placeholder = placeholder;
      return input;
    }
    function renderEditor(entry) {
      var panel = state._panel;
      panel.innerHTML = '';
      var card = h('div', CARD + 'margin-bottom:11px;border-color:#2f6fed;', null, panel);
      h('strong', 'font-size:14px;', entry ? '編輯項目' : '新增項目', card);
      var form = h('div', 'display:flex;gap:10px;flex-wrap:wrap;margin-top:9px;', null, card);
      var site = fieldRow(form, '網站 / 服務名稱', entry && entry.site, 'text', '例如：範例郵件');
      var username = fieldRow(form, '帳號', entry && entry.username, 'text', 'user@example.com');
      var password = fieldRow(form, '密碼', entry && entry.password, 'text', '輸入或產生密碼');
      var url = fieldRow(form, '網址', entry && entry.url, 'url', 'https://…');
      var notes = fieldRow(form, '備註', entry && entry.notes, 'text', '選填');
      var catWrap = h('label', 'display:flex;flex-direction:column;gap:4px;font-size:12.5px;', null, form);
      h('span', 'opacity:.85;', '分類', catWrap);
      var catSel = selectBox(catWrap, CATEGORIES.slice(1).map(function (c) {
        return { value: c, label: c };
      }), entry ? entry.category : '網站', function () { /* read on save */ });
      var meter = h('div', MUTED + 'margin-top:8px;', '', card);
      function refreshMeter() {
        var s = passwordStrength(password.value);
        meter.textContent = password.value ?
          '密碼強度：' + s.label + '（約 ' + s.bits + ' bits）' +
          (s.tips.length ? ' · 建議：' + s.tips.join('、') : '') : '';
      }
      password.addEventListener('input', refreshMeter);
      refreshMeter();
      var actions = h('div', 'display:flex;gap:6px;margin-top:11px;flex-wrap:wrap;', null, card);
      btn('🎲 產生強密碼', actions, function () {
        password.value = generatePassword({ length: 18 });
        refreshMeter();
      });
      btn('💾 儲存', actions, function () {
        if (!trim(site.value) || !trim(username.value) || !password.value) {
          notify('密碼管理員', '網站、帳號與密碼為必填', '🔑');
          return;
        }
        var data = { site: trim(site.value), username: trim(username.value),
          password: password.value, url: trim(url.value), notes: trim(notes.value),
          category: catSel.value, updatedAt: Date.now() };
        if (entry) Object.assign(entry, data);
        else state.entries.push(Object.assign({ id: vaultEntryId() }, data));
        persist();
        panel.innerHTML = '';
        renderMain();
        notify('密碼管理員', '已儲存「' + data.site + '」（示意混淆）', '🔑');
      });
      btn('取消', actions, function () { panel.innerHTML = ''; });
      site.focus();
      armAutoLock();
    }
    function renderGenerator() {
      var panel = state._panel;
      panel.innerHTML = '';
      var card = h('div', CARD + 'margin-bottom:11px;border-color:#2a9d8f;', null, panel);
      h('strong', 'font-size:14px;', '🎲 密碼產生器', card);
      var opts = { length: 18, lower: true, upper: true, digits: true,
        symbols: true, avoidAmbiguous: true };
      var output = h('code', 'display:block;font-size:17px;padding:11px;margin:10px 0;' +
        'background:rgba(128,128,128,.14);border-radius:8px;word-break:break-all;', '', card);
      var entropyEl = h('div', MUTED, '', card);
      function regenerate() {
        var pw = generatePassword(opts);
        output.textContent = pw;
        var s = passwordStrength(pw);
        entropyEl.textContent = '強度：' + s.label + ' · 約 ' + s.bits + ' bits 熵';
      }
      sliderRow(card, '長度', 8, 40, opts.length, function (v) {
        opts.length = v;
        regenerate();
      }, function (v) { return v + ' 字'; });
      var checks = h('div', 'display:flex;gap:14px;flex-wrap:wrap;margin-top:6px;', null, card);
      [['lower', '小寫 a-z'], ['upper', '大寫 A-Z'], ['digits', '數字 0-9'],
       ['symbols', '符號 !@#'], ['avoidAmbiguous', '避免易混淆字元']].forEach(function (pair) {
        checkRow(checks, pair[1], opts[pair[0]], function (on) {
          opts[pair[0]] = on;
          regenerate();
        });
      });
      var actions = h('div', 'display:flex;gap:6px;margin-top:11px;', null, card);
      btn('🔄 重新產生', actions, regenerate);
      btn('複製', actions, function () {
        copyText(output.textContent, function (ok) {
          notify('密碼產生器', ok ? '已複製產生的密碼' : '複製失敗', '🎲');
        });
      });
      btn('關閉', actions, function () { panel.innerHTML = ''; });
      regenerate();
    }
    function exportVault() {
      var payload = {
        app: 'os2-vault', version: 1, exportedAt: new Date().toISOString(),
        note: '示意混淆（XOR keystream），非真正加密；匯入需相同主密碼',
        data: vaultEncrypt(JSON.stringify(state.entries), state.master)
      };
      var text = JSON.stringify(payload, null, 2);
      ensureDir('/home/user/Documents');
      fsWrite('/home/user/Documents/vault-export.json', text);
      downloadText('vault-export.json', text, 'application/json');
      notify('密碼管理員', '已匯出示意密文 JSON', '🔑');
    }
    function importVault(text) {
      try {
        var payload = JSON.parse(text);
        var entries = JSON.parse(vaultDecrypt(payload.data, state.master));
        if (!Array.isArray(entries)) throw new Error('格式錯誤');
        var existing = {};
        state.entries.forEach(function (e) { existing[e.id] = true; });
        var added = 0;
        entries.forEach(function (e) {
          if (e && e.site && !existing[e.id]) {
            state.entries.push(e);
            added++;
          }
        });
        persist();
        renderMain();
        notify('密碼管理員', '匯入完成，新增 ' + added + ' 項', '🔑');
      } catch (e) {
        notify('密碼管理員', '匯入失敗：主密碼不符或檔案格式錯誤', '⚠️');
      }
    }
    content.addEventListener('pointerdown', armAutoLock);
    if (win.onClose) win.onClose(function () { clearTimeout(state.lockTimer); });
    renderLock();
  }

  /* ================= UI: 10. whiteboard ================= */

  function openWhiteboard(args, win) {
    var body = rootBox(win);
    var state = { board: newBoard('我的白板'), tool: 'pen', color: '#222222',
      width: 3, undoStack: [], redoStack: [], drawing: null, grid: true,
      layer: '前景', layers: { '背景': true, '前景': true, '標註': true } };
    var savedBoards = sGet('os2d.whiteboard.index', []) || [];

    var bar = h('div', TOOLBAR, null, body);
    h('strong', 'font-size:14px;', '🧑‍🏫 白板', bar);
    var nameInput = h('input', INPUT + 'width:150px;', null, bar);
    nameInput.value = state.board.name;
    nameInput.addEventListener('change', function () {
      state.board.name = trim(nameInput.value) || '未命名白板';
      state.board.updatedAt = Date.now();
    });
    btn('🆕 新白板', bar, function () {
      state.board = newBoard('我的白板');
      nameInput.value = state.board.name;
      state.undoStack = []; state.redoStack = [];
      draw(); updateStatus();
    });
    var templateSel = selectBox(bar, [
      { value: '', label: '範本…' },
      { value: 'brainstorm', label: '腦力激盪' },
      { value: 'flowchart', label: '流程圖' },
      { value: 'grid9', label: '九宮格' }
    ], '', function (v) {
      if (!v) return;
      state.board = boardTemplate(v);
      nameInput.value = state.board.name;
      state.undoStack = []; state.redoStack = [];
      templateSel.value = '';
      draw(); updateStatus();
    });
    btn('💾 儲存到檔案', bar, saveBoard);
    var loadSel = selectBox(bar, [{ value: '', label: '開啟已存白板…' }], '', function (v) {
      if (v) loadBoard(v);
      loadSel.value = '';
    });
    btn('⬇ 匯出 PNG', bar, exportPng);
    btn('↩ 復原', bar, undo);
    btn('↪ 重做', bar, redo);
    btn('🗑 清除', bar, function () {
      pushUndo();
      state.board.strokes = [];
      draw(); updateStatus();
    });

    var main = h('div', 'flex:1;display:flex;min-height:0;', null, body);
    var tools = h('div', 'width:158px;flex:0 0 auto;border-right:1px solid rgba(128,128,128,.3);' +
      'padding:10px;overflow:auto;box-sizing:border-box;', null, main);
    h('strong', 'font-size:13px;', '工具', tools);
    var toolGrid = h('div', 'display:grid;grid-template-columns:1fr 1fr;gap:5px;margin:7px 0 12px;', null, tools);
    BOARD_TOOLS.forEach(function (tool) {
      var b = btn(tool.icon + ' ' + tool.label, toolGrid, function () {
        state.tool = tool.id;
        refreshTools();
        updateStatus();
      });
      b.dataset.tool = tool.id;
      b.style.fontSize = '12px';
      b.style.padding = '6px 3px';
    });
    function refreshTools() {
      Array.prototype.forEach.call(toolGrid.children, function (b) {
        b.setAttribute('style', (b.dataset.tool === state.tool ? BTN_ON : BTN) +
          'font-size:12px;padding:6px 3px;');
      });
    }
    refreshTools();
    h('strong', 'font-size:13px;', '顏色', tools);
    var colorGrid = h('div', 'display:flex;flex-wrap:wrap;gap:6px;margin:7px 0 12px;', null, tools);
    BOARD_COLORS.forEach(function (color) {
      var swatch = btn('', colorGrid, function () {
        state.color = color;
        refreshColors();
      });
      swatch.dataset.color = color;
      swatch.style.width = '26px';
      swatch.style.height = '26px';
      swatch.style.borderRadius = '50%';
      swatch.style.background = color;
      swatch.style.padding = '0';
    });
    var customColor = h('input', 'width:44px;height:28px;border:none;background:none;cursor:pointer;', null, colorGrid);
    customColor.type = 'color';
    customColor.value = '#2f6fed';
    customColor.addEventListener('input', function () {
      state.color = customColor.value;
      refreshColors();
    });
    function refreshColors() {
      Array.prototype.forEach.call(colorGrid.children, function (b) {
        if (!b.dataset || !b.dataset.color) return;
        b.style.outline = b.dataset.color === state.color ? '3px solid #2f6fed' : 'none';
        b.style.border = '1px solid rgba(128,128,128,.5)';
      });
    }
    refreshColors();
    sliderRow(tools, '筆寬', 1, 24, state.width, function (v) {
      state.width = v;
    }, function (v) { return v + 'px'; });
    checkRow(tools, '顯示格線', state.grid, function (on) {
      state.grid = on;
      draw();
    });
    h('strong', 'font-size:13px;display:block;margin:12px 0 6px;', '圖層（示意）', tools);
    Object.keys(state.layers).forEach(function (layerName) {
      var row = h('div', 'display:flex;gap:6px;align-items:center;margin:3px 0;', null, tools);
      var radio = h('input', null, null, row);
      radio.type = 'radio';
      radio.name = 'wb-layer-' + Math.random().toString(36).slice(2, 7);
      radio.checked = state.layer === layerName;
      radio.addEventListener('change', function () {
        state.layer = layerName;
        updateStatus();
      });
      h('span', 'flex:1;font-size:12.5px;', layerName, row);
      checkRow(row, '顯示', state.layers[layerName], function (on) {
        state.layers[layerName] = on;
        draw();
      });
    });
    h('p', MUTED + 'line-height:1.65;margin-top:11px;',
      '文字/便利貼工具：點畫布後輸入內容。筆畫存為 JSON，可重新開啟編輯。', tools);

    var stageWrap = h('div', 'flex:1;position:relative;min-width:0;background:#e8e8e8;', null, main);
    var canvas = canvasEl(stageWrap, 900, 620,
      'position:absolute;inset:0;width:100%;height:100%;cursor:crosshair;touch-action:none;background:#fff;');
    var status = h('div', STATUSBAR, null, body);

    function refreshLoadList() {
      loadSel.innerHTML = '';
      var first = h('option', null, '開啟已存白板…', loadSel);
      first.value = '';
      savedBoards.forEach(function (item) {
        var opt = h('option', null, item.name, loadSel);
        opt.value = item.path;
      });
    }
    refreshLoadList();
    function pushUndo() {
      state.undoStack.push(clone(state.board.strokes));
      if (state.undoStack.length > 60) state.undoStack.shift();
      state.redoStack = [];
    }
    function undo() {
      if (!state.undoStack.length) return;
      state.redoStack.push(clone(state.board.strokes));
      state.board.strokes = state.undoStack.pop();
      draw(); updateStatus();
    }
    function redo() {
      if (!state.redoStack.length) return;
      state.undoStack.push(clone(state.board.strokes));
      state.board.strokes = state.redoStack.pop();
      draw(); updateStatus();
    }
    function draw(preview) {
      var w = stageWrap.clientWidth || 900;
      var hh = stageWrap.clientHeight || 620;
      if (canvas.width !== w || canvas.height !== hh) {
        canvas.width = w; canvas.height = hh;
      }
      var ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, hh);
      if (state.grid) {
        ctx.strokeStyle = 'rgba(90,130,190,.16)';
        ctx.lineWidth = 1;
        for (var x = 0; x <= w; x += 28) {
          ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, hh); ctx.stroke();
        }
        for (var y = 0; y <= hh; y += 28) {
          ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
        }
        ctx.strokeStyle = 'rgba(90,130,190,.3)';
        for (var mx = 0; mx <= w; mx += 140) {
          ctx.beginPath(); ctx.moveTo(mx, 0); ctx.lineTo(mx, hh); ctx.stroke();
        }
        for (var my = 0; my <= hh; my += 140) {
          ctx.beginPath(); ctx.moveTo(0, my); ctx.lineTo(w, my); ctx.stroke();
        }
      }
      ['背景', '前景', '標註'].forEach(function (layerName) {
        if (!state.layers[layerName]) return;
        state.board.strokes.forEach(function (stroke) {
          if ((stroke.layer || '前景') === layerName) drawStroke(ctx, stroke);
        });
      });
      if (preview) drawStroke(ctx, preview);
    }
    function updateStatus() {
      var stats = boardStats(state.board);
      var tool = BOARD_TOOLS.filter(function (t) { return t.id === state.tool; })[0];
      status.textContent = state.board.name + ' · ' + stats.total + ' 個筆畫/物件 · 工具：' +
        (tool ? tool.label : state.tool) + ' · 圖層：' + state.layer +
        ' · 可復原 ' + state.undoStack.length + ' 步';
    }
    function canvasPoint(ev) {
      var rect = canvas.getBoundingClientRect();
      return {
        x: (ev.clientX - rect.left) * canvas.width / rect.width,
        y: (ev.clientY - rect.top) * canvas.height / rect.height
      };
    }
    canvas.addEventListener('pointerdown', function (ev) {
      var point = canvasPoint(ev);
      canvas.setPointerCapture(ev.pointerId);
      if (state.tool === 'text' || state.tool === 'sticky') {
        promptText(point);
        return;
      }
      pushUndo();
      state.drawing = {
        tool: state.tool,
        color: state.color,
        width: state.tool === 'marker' ? Math.max(10, state.width * 3) :
          state.tool === 'eraser' ? Math.max(14, state.width * 4) : state.width,
        points: [point],
        layer: state.layer
      };
      draw(state.drawing);
    });
    canvas.addEventListener('pointermove', function (ev) {
      if (!state.drawing) return;
      var point = canvasPoint(ev);
      if (state.tool === 'pen' || state.tool === 'marker' || state.tool === 'eraser') {
        var last = state.drawing.points[state.drawing.points.length - 1];
        if (Math.hypot(point.x - last.x, point.y - last.y) < 1.6) return;
        state.drawing.points.push(point);
      } else {
        state.drawing.points[1] = point;
      }
      draw(state.drawing);
    });
    function finishDrawing() {
      if (!state.drawing) return;
      var stroke = state.drawing;
      state.drawing = null;
      var valid = stroke.points.length >= 1 &&
        (['pen', 'marker', 'eraser'].indexOf(stroke.tool) >= 0 ||
         stroke.points.length >= 2);
      if (valid) {
        state.board.strokes.push(stroke);
        state.board.updatedAt = Date.now();
      } else {
        state.undoStack.pop();
      }
      draw();
      updateStatus();
    }
    canvas.addEventListener('pointerup', finishDrawing);
    canvas.addEventListener('pointercancel', finishDrawing);
    function promptText(point) {
      var overlay = h('div', 'position:absolute;inset:0;background:rgba(0,0,0,.4);' +
        'display:flex;align-items:center;justify-content:center;z-index:30;', null, body);
      var card = h('div', CARD + 'width:min(380px,90%);background:var(--kos-window-bg,#262a33);', null, overlay);
      h('strong', 'font-size:14px;', state.tool === 'sticky' ? '便利貼內容' : '文字內容', card);
      var input = h('textarea', INPUT + 'width:100%;margin-top:9px;min-height:74px;resize:vertical;', null, card);
      input.placeholder = '輸入文字…';
      var row = h('div', 'display:flex;gap:6px;margin-top:10px;justify-content:flex-end;', null, card);
      btn('取消', row, function () { overlay.remove(); });
      btn('加入白板', row, function () {
        var text = trim(input.value);
        overlay.remove();
        if (!text) return;
        pushUndo();
        state.board.strokes.push({
          tool: state.tool,
          color: state.color,
          width: state.width,
          points: [point],
          text: text,
          fontSize: 15 + state.width * 2,
          noteColor: ['#fff3a6', '#ffd6e0', '#c8f2dc', '#cfe4ff'][
            state.board.strokes.length % 4],
          layer: state.layer
        });
        state.board.updatedAt = Date.now();
        draw();
        updateStatus();
      });
      setTimeout(function () { input.focus(); }, 50);
    }
    function saveBoard() {
      state.board.name = trim(nameInput.value) || state.board.name;
      state.board.updatedAt = Date.now();
      ensureDir('/home/user/Documents/Whiteboards');
      var safe = state.board.name.replace(/[\\/:*?"<>|]/g, '-');
      var path = '/home/user/Documents/Whiteboards/' + safe + '.board.json';
      var text = JSON.stringify(state.board, null, 2);
      if (fsWrite(path, text)) {
        savedBoards = savedBoards.filter(function (item) { return item.path !== path; });
        savedBoards.unshift({ name: state.board.name, path: path, updatedAt: Date.now() });
        sSet('os2d.whiteboard.index', savedBoards.slice(0, 30));
        refreshLoadList();
        notify('白板', '已儲存到 ' + path, '🧑‍🏫');
      } else {
        downloadText(safe + '.board.json', text, 'application/json');
        notify('白板', '檔案系統不可用，已改為下載 JSON', '🧑‍🏫');
      }
      updateStatus();
    }
    function loadBoard(path) {
      var text = fsRead(path);
      if (!text) {
        notify('白板', '讀不到白板檔案：' + path, '⚠️');
        return;
      }
      try {
        var board = JSON.parse(text);
        if (!board || !Array.isArray(board.strokes)) throw new Error('格式錯誤');
        state.board = board;
        nameInput.value = board.name || '未命名白板';
        state.undoStack = []; state.redoStack = [];
        draw();
        updateStatus();
        notify('白板', '已開啟「' + state.board.name + '」', '🧑‍🏫');
      } catch (e) {
        notify('白板', '白板檔案格式錯誤', '⚠️');
      }
    }
    function exportPng() {
      var off = document.createElement('canvas');
      off.width = canvas.width;
      off.height = canvas.height;
      var ctx = off.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, off.width, off.height);
      ['背景', '前景', '標註'].forEach(function (layerName) {
        if (!state.layers[layerName]) return;
        state.board.strokes.forEach(function (stroke) {
          if ((stroke.layer || '前景') === layerName) drawStroke(ctx, stroke);
        });
      });
      downloadCanvasPng(off, (state.board.name || 'whiteboard') + '.png');
      notify('白板', '已匯出 PNG', '🧑‍🏫');
    }
    body.addEventListener('keydown', function (ev) {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') {
        ev.preventDefault();
        if (ev.shiftKey) redo(); else undo();
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'y') {
        ev.preventDefault();
        redo();
      }
    });
    if (win.onResize) win.onResize(function () { draw(); });
    requestAnimationFrame(function () { draw(); updateStatus(); });
    if (args && args.template) {
      state.board = boardTemplate(args.template);
      nameInput.value = state.board.name;
      requestAnimationFrame(function () { draw(); updateStatus(); });
    }
  }

  /* ================= exports + registration ================= */

  var api = {
    version: '1.0.0',
    hashStr: hashStr,
    rngFrom: rngFrom,
    shuffleSeeded: shuffleSeeded,
    photos: {
      makeImage: makeImage, cloneImage: cloneImage,
      filters: PHOTO_FILTERS,
      brightness: filterBrightness, contrast: filterContrast,
      saturation: filterSaturation, grayscale: filterGrayscale,
      sepia: filterSepia, invert: filterInvert,
      temperature: filterTemperature, gamma: filterGamma,
      posterize: filterPosterize, threshold: filterThreshold,
      blur: filterBlurBox, sharpen: filterSharpen,
      edge: filterEdge, emboss: filterEmboss, vignette: filterVignette,
      convolve: convolve, flip: flipImage, rotate90: rotate90,
      histogram: histogram, imageStats: imageStats,
      defaultEditParams: defaultEditParams, applyEditParams: applyEditParams,
      sceneParams: sceneParams, library: photoLibrary, albums: photoAlbums,
      drawScene: drawScene, sceneTypes: SCENE_TYPES
    },
    video: {
      clips: VIDEO_CLIPS, subtitleAt: subtitleAt,
      subtitleCues: subtitleCues, drawFrame: drawVideoFrame
    },
    podcast: {
      shows: PODCAST_SHOWS, catalog: podcastCatalog,
      chapters: podcastChapters, chapterAt: chapterAt,
      transcript: episodeTranscript, transcriptAt: transcriptAt,
      search: searchEpisodes
    },
    maps: {
      outline: TAIWAN_OUTLINE, cities: MAP_CITIES,
      poiCategories: POI_CATEGORIES, haversineKm: haversineKm,
      bearingDeg: bearingDeg, compassZh: compassZh,
      routeEstimate: routeEstimate, routeWaypoints: routeWaypoints,
      nearestCities: nearestCities, generatePois: generatePois,
      searchPlaces: searchPlaces, projectPoint: projectPoint,
      unprojectPoint: unprojectPoint
    },
    weather: {
      cities: WEATHER_CITIES, conditions: WEATHER_CONDITIONS,
      forecastFor: forecastFor, alerts: weatherAlerts,
      clothingAdvice: clothingAdvice, aqiLabel: aqiLabel, uvLabel: uvLabel
    },
    stocks: {
      defs: STOCK_DEFS, series: stockSeries, quote: stockQuote,
      allQuotes: allQuotes, index: marketIndex,
      movingAverage: movingAverage, screen: screenStocks,
      newPortfolio: newPortfolio, trade: portfolioTrade,
      summary: portfolioSummary
    },
    news: {
      categories: NEWS_CATEGORIES, articles: newsArticles,
      readingMinutes: readingMinutes, related: relatedArticles,
      dailyEdition: dailyEdition, search: searchNews
    },
    ebook: {
      library: ebookLibrary, paginate: paginateText,
      bookPages: bookPages, progress: readingProgress,
      searchInBook: searchInBook, dictionary: dictionaryStub
    },
    vault: {
      encrypt: vaultEncrypt, decrypt: vaultDecrypt,
      hash: simpleHash, entropy: passwordEntropy,
      strength: passwordStrength, generate: generatePassword,
      breachCheck: breachCheckDemo, commonPasswords: COMMON_PASSWORDS
    },
    whiteboard: {
      tools: BOARD_TOOLS, colors: BOARD_COLORS,
      newBoard: newBoard, template: boardTemplate,
      drawStroke: drawStroke, stats: boardStats
    },
    apps: [
      { id: 'os2-photos', name: '相片', icon: '🖼️', category: '影音',
        width: 980, height: 640, open: openPhotos },
      { id: 'os2-video', name: '影片播放器', icon: '🎬', category: '影音',
        width: 1020, height: 640, open: openVideo },
      { id: 'os2-podcast', name: 'Podcast', icon: '🎙️', category: '影音',
        width: 1000, height: 640, open: openPodcast },
      { id: 'os2-maps', name: '地圖（示意）', icon: '🗺️', category: '生活',
        width: 1020, height: 650, open: openMaps },
      { id: 'os2-weather', name: '天氣（示意）', icon: '🌤️', category: '生活',
        width: 940, height: 660, open: openWeather },
      { id: 'os2-stocks', name: '股市（示意）', icon: '📈', category: '財經',
        width: 1080, height: 680, open: openStocks },
      { id: 'os2-news', name: '新聞閱讀', icon: '📰', category: '生活',
        width: 900, height: 660, open: openNews },
      { id: 'os2-ebook', name: '電子書', icon: '📚', category: '教育',
        width: 1020, height: 680, open: openEbook },
      { id: 'os2-vault', name: '密碼管理員', icon: '🔑', category: '工具',
        width: 880, height: 620, single: true, open: openVault },
      { id: 'os2-whiteboard', name: '白板', icon: '🧑‍🏫', category: '生產力',
        width: 1040, height: 680, open: openWhiteboard }
    ]
  };

  KOS.os2 = KOS.os2 || {};
  KOS.os2.appsD = api;

  if (inBrowser() && KOS.registerApp) {
    api.apps.forEach(function (app) {
      try { KOS.registerApp(app); } catch (e) { /* duplicate or registry issue */ }
    });
  }
})();
