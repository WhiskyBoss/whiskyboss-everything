/* WhiskyBoss Everything — data-slides.js
   簡報編輯器 (presentation editor), app id: data-slides.
   Plain script, zero dependencies, inline styles only, zh-TW UI.
   Depends (defensively) on KOS.data.office for deck creation,
   serialization, HTML/Markdown export, themes, layouts, templates
   and slide operations; every dependency has a local fallback so the
   app still works if the office module has not loaded yet.
   Also uses KOS.fs (.kslides files in the VFS), KOS.notify and
   KOS.storage (autosaved draft), all guarded.
   Safe to load headlessly: DOM/app registration is guarded and the
   pure helpers are exposed as KOS.data.slides for tests. */
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.data = KOS.data || {};

  /* ================================================================ */
  /* Constants                                                         */
  /* ================================================================ */

  var SLIDE_W = 1280;
  var SLIDE_H = 720;
  var DRAFT_KEY = 'data-slides:draft';
  var PREF_KEY = 'data-slides:prefs';
  var MAX_HISTORY = 80;
  var MAX_BULLET_LEVEL = 4;

  var TRANSITIONS = [
    { id: 'none', name: '無', icon: '—' },
    { id: 'fade', name: '淡入淡出', icon: '🌫️' },
    { id: 'slide', name: '滑入', icon: '➡️' },
    { id: 'zoom', name: '縮放', icon: '🔍' },
    { id: 'flip', name: '翻轉', icon: '🔄' }
  ];

  var SHAPE_TYPES = [
    { id: 'rect', name: '矩形', icon: '▭' },
    { id: 'ellipse', name: '橢圓', icon: '⬭' },
    { id: 'triangle', name: '三角形', icon: '△' },
    { id: 'arrow', name: '箭頭', icon: '➔' },
    { id: 'diamond', name: '菱形', icon: '◇' },
    { id: 'star', name: '星形', icon: '☆' },
    { id: 'line', name: '直線', icon: '╱' }
  ];

  var CHART_TYPES = [
    { id: 'bar', name: '長條圖', icon: '📊' },
    { id: 'line', name: '折線圖', icon: '📈' },
    { id: 'pie', name: '圓餅圖', icon: '🥧' },
    { id: 'doughnut', name: '環圈圖', icon: '🍩' }
  ];

  var CHART_PALETTE = [
    '#2f6fed', '#e4572e', '#17a398', '#f2b705', '#7c4dff',
    '#e91e63', '#00acc1', '#8bc34a', '#ff7043', '#5c6bc0',
    '#26a69a', '#ab47bc'
  ];

  var FONT_STACKS = [
    { id: 'sans', name: '無襯線', css: '"Noto Sans TC","PingFang TC","Microsoft JhengHei",system-ui,sans-serif' },
    { id: 'serif', name: '襯線', css: '"Noto Serif TC","Songti TC","PMingLiU",Georgia,serif' },
    { id: 'mono', name: '等寬', css: 'ui-monospace,Menlo,Consolas,"Noto Sans Mono TC",monospace' },
    { id: 'rounded', name: '圓體', css: '"Yuanti TC","PingFang TC","Microsoft JhengHei",system-ui,sans-serif' }
  ];

  /* Fallback themes (used when KOS.data.office.themes is absent). */
  var FALLBACK_THEMES = [
    { id: 'midnight', name: '午夜藍', bg: '#101623', surface: '#1a2236', text: '#eef2ff', muted: '#9fb0d0', accent: '#4f8cff', accent2: '#ffb454', font: 'sans' },
    { id: 'paper', name: '紙白', bg: '#f7f4ec', surface: '#ffffff', text: '#22242a', muted: '#6b6f7a', accent: '#c0392b', accent2: '#2f6fed', font: 'serif' },
    { id: 'forest', name: '森林', bg: '#0e241b', surface: '#163527', text: '#e8f5ec', muted: '#9fc4ae', accent: '#3ecf8e', accent2: '#ffd166', font: 'sans' },
    { id: 'sunset', name: '夕陽', bg: '#2b1220', surface: '#3d1a2e', text: '#ffeef4', muted: '#d8a7bd', accent: '#ff7a59', accent2: '#ffc53d', font: 'rounded' },
    { id: 'mono', name: '黑白極簡', bg: '#ffffff', surface: '#f2f2f2', text: '#111111', muted: '#666666', accent: '#111111', accent2: '#999999', font: 'sans' },
    { id: 'ocean', name: '海洋', bg: '#062a3a', surface: '#0b3d54', text: '#e6f7ff', muted: '#93c4d8', accent: '#22c3e6', accent2: '#7ef0c1', font: 'sans' },
    { id: 'grape', name: '葡萄紫', bg: '#1d1033', surface: '#2a1850', text: '#f2eaff', muted: '#b7a3e0', accent: '#a06bff', accent2: '#ff6bcb', font: 'sans' },
    { id: 'sand', name: '沙丘', bg: '#f3e9d7', surface: '#fffaf0', text: '#3d2c1e', muted: '#8a7458', accent: '#b5651d', accent2: '#52796f', font: 'serif' },
    { id: 'terminal', name: '終端機', bg: '#0a0f0a', surface: '#122112', text: '#b6ffb6', muted: '#6fae6f', accent: '#33ff66', accent2: '#ffe14d', font: 'mono' },
    { id: 'sakura', name: '櫻花', bg: '#fff0f3', surface: '#ffffff', text: '#4a2432', muted: '#a06a7a', accent: '#e75480', accent2: '#7fb069', font: 'rounded' }
  ];

  /* Fallback layouts. Each layout only changes where the standard
     fields (title / subtitle / bullets / body) are placed. */
  var FALLBACK_LAYOUTS = [
    { id: 'title', name: '標題頁', icon: '🖼️', desc: '大標題＋副標題，置中' },
    { id: 'section', name: '章節頁', icon: '🔖', desc: '章節標題靠左，色塊襯底' },
    { id: 'title-content', name: '標題＋條列', icon: '📋', desc: '最常用的條列版型' },
    { id: 'title-body', name: '標題＋內文', icon: '📄', desc: '標題加一段內文' },
    { id: 'two-column', name: '雙欄條列', icon: '📰', desc: '條列自動分成左右兩欄' },
    { id: 'quote', name: '引言', icon: '❝', desc: '大字引言＋出處' },
    { id: 'big-number', name: '大數字', icon: '🔢', desc: '一個醒目的數字或關鍵字' },
    { id: 'image-right', name: '左文右圖', icon: '🖼️', desc: '左側條列，右側留給圖片元素' },
    { id: 'blank', name: '空白', icon: '⬜', desc: '只有元素圖層' }
  ];

  /* ================================================================ */
  /* Small pure helpers                                                */
  /* ================================================================ */

  function clamp(v, lo, hi) {
    v = Number(v);
    if (!isFinite(v)) v = lo;
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }

  function clone(v) {
    if (v === undefined) return undefined;
    return JSON.parse(JSON.stringify(v));
  }

  var uidCounter = 0;
  function uid(prefix) {
    uidCounter += 1;
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' +
      uidCounter.toString(36) + '-' +
      Math.floor(Math.random() * 0xffffff).toString(36);
  }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    if (h > 0) return h + ':' + pad2(m) + ':' + pad2(s);
    return pad2(m) + ':' + pad2(s);
  }

  function fmtTimeOfDay(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  function basename(path) {
    var parts = String(path || '').split('/').filter(function (p) { return p !== ''; });
    return parts.length ? parts[parts.length - 1] : '';
  }

  function dirname(path) {
    var p = String(path || '/');
    var idx = p.lastIndexOf('/');
    if (idx <= 0) return '/';
    return p.slice(0, idx);
  }

  function joinPath(dir, name) {
    if (!dir || dir === '/') return '/' + name;
    return dir.replace(/\/+$/, '') + '/' + name;
  }

  function ensureExt(name, ext) {
    name = String(name || '').trim();
    if (!name) name = '未命名簡報';
    if (name.toLowerCase().slice(-ext.length) !== ext) name += ext;
    return name;
  }

  function wordCount(text) {
    var s = String(text || '');
    var cjk = (s.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
    var words = (s.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, ' ')
      .match(/[A-Za-z0-9]+(?:['-][A-Za-z0-9]+)*/g) || []).length;
    return cjk + words;
  }

  function debounce(fn, ms) {
    var timer = null;
    var wrapped = function () {
      var args = arguments;
      var self = this;
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () { timer = null; fn.apply(self, args); }, ms);
    };
    wrapped.cancel = function () { if (timer) { clearTimeout(timer); timer = null; } };
    wrapped.flush = function () {
      if (timer) { clearTimeout(timer); timer = null; fn(); }
    };
    return wrapped;
  }

  /* ---------------- colour helpers ---------------- */

  function parseHex(color) {
    if (typeof color !== 'string') return null;
    var m = color.trim().match(/^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
    if (!m) return null;
    var hex = m[1];
    if (hex.length === 3) {
      hex = hex.charAt(0) + hex.charAt(0) + hex.charAt(1) + hex.charAt(1) +
        hex.charAt(2) + hex.charAt(2);
    }
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16)
    };
  }

  function toHex(rgb) {
    function part(v) {
      var s = Math.round(clamp(v, 0, 255)).toString(16);
      return s.length < 2 ? '0' + s : s;
    }
    return '#' + part(rgb.r) + part(rgb.g) + part(rgb.b);
  }

  function shade(color, amount) {
    var rgb = parseHex(color);
    if (!rgb) return color;
    var target = amount >= 0 ? 255 : 0;
    var t = Math.abs(clamp(amount, -1, 1));
    return toHex({
      r: rgb.r + (target - rgb.r) * t,
      g: rgb.g + (target - rgb.g) * t,
      b: rgb.b + (target - rgb.b) * t
    });
  }

  function withAlpha(color, alpha) {
    var rgb = parseHex(color);
    if (!rgb) return color;
    return 'rgba(' + rgb.r + ',' + rgb.g + ',' + rgb.b + ',' +
      clamp(alpha, 0, 1).toFixed(3) + ')';
  }

  function luminance(color) {
    var rgb = parseHex(color);
    if (!rgb) return 0.5;
    function chan(v) {
      v = v / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * chan(rgb.r) + 0.7152 * chan(rgb.g) + 0.0722 * chan(rgb.b);
  }

  function readableOn(bg) {
    return luminance(bg) > 0.42 ? '#14161c' : '#ffffff';
  }

  function isValidColor(v) {
    return typeof v === 'string' &&
      (/^#[0-9a-fA-F]{3,8}$/.test(v.trim()) ||
        /^rgba?\([\d\s.,%]+\)$/.test(v.trim()) ||
        /^[a-zA-Z]+$/.test(v.trim()));
  }

  function fontCss(fontId) {
    for (var i = 0; i < FONT_STACKS.length; i++) {
      if (FONT_STACKS[i].id === fontId) return FONT_STACKS[i].css;
    }
    if (typeof fontId === 'string' && fontId.indexOf(',') !== -1) return fontId;
    return FONT_STACKS[0].css;
  }

  /* ================================================================ */
  /* Guarded platform access                                           */
  /* ================================================================ */

  function notify(title, body, icon) {
    try { if (KOS.notify) KOS.notify(title, body, icon || '📊'); } catch (e) { /* ignore */ }
  }

  function storageGet(key, fallback) {
    try {
      if (KOS.storage && typeof KOS.storage.get === 'function') {
        var v = KOS.storage.get(key, fallback);
        return v === undefined ? fallback : v;
      }
    } catch (e) { /* storage unavailable */ }
    return fallback;
  }

  function storageSet(key, value) {
    try {
      if (KOS.storage && typeof KOS.storage.set === 'function') {
        return KOS.storage.set(key, value) !== false;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function storageRemove(key) {
    try {
      if (KOS.storage && typeof KOS.storage.remove === 'function') {
        KOS.storage.remove(key);
      }
    } catch (e) { /* ignore */ }
  }

  function fs() { return KOS.fs || null; }

  function fsList(path) {
    try {
      var f = fs();
      if (!f || typeof f.list !== 'function') return [];
      var entries = f.list(path) || [];
      return entries.map(function (entry) {
        if (typeof entry === 'string') {
          return { name: entry, type: 'file', path: joinPath(path, entry) };
        }
        return {
          name: entry.name || basename(entry.path || ''),
          type: entry.type || (entry.isDir ? 'dir' : 'file'),
          size: entry.size || 0,
          mtime: entry.mtime || 0,
          path: entry.path || joinPath(path, entry.name || '')
        };
      });
    } catch (e) { return []; }
  }

  function fsExists(path) {
    try { return !!(fs() && fs().exists && fs().exists(path)); }
    catch (e) { return false; }
  }

  function fsRead(path) {
    var f = fs();
    if (!f || typeof f.read !== 'function') throw new Error('檔案系統尚未就緒');
    return f.read(path);
  }

  function fsWrite(path, content) {
    var f = fs();
    if (!f || typeof f.write !== 'function') throw new Error('檔案系統尚未就緒');
    return f.write(path, content);
  }

  function fsEnsureDir(path) {
    var f = fs();
    if (!f || !path || path === '/' || fsExists(path)) return;
    try {
      if (typeof f.mkdir === 'function') f.mkdir(path, true);
    } catch (e) { /* parent may already exist */ }
  }

  function downloadText(filename, text, mime) {
    if (typeof document === 'undefined') return false;
    try {
      var blob = new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      return true;
    } catch (e) {
      notify('下載失敗', String(e && e.message || e), '⚠️');
      return false;
    }
  }

  function copyText(text, doneLabel) {
    function fallback() {
      if (typeof document === 'undefined') return;
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (e) { /* ignore */ }
      ta.remove();
      notify('已複製', doneLabel || '內容已複製到剪貼簿。', '📋');
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard &&
          navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () {
          notify('已複製', doneLabel || '內容已複製到剪貼簿。', '📋');
        }, fallback);
        return;
      }
    } catch (e) { /* fall through */ }
    fallback();
  }

  /* ================================================================ */
  /* Deck model + normalisation                                        */
  /* Deck:  { title, theme, author, createdAt, updatedAt, slides[] }   */
  /* Slide: { id, layout, title, subtitle, bullets[{text,level}],      */
  /*          body, notes, transition, bg, bgImage, elements[] }       */
  /* Element: { id, type, x, y, w, h, rotation, opacity, locked,       */
  /*            text, fill, color, fontSize, bold, italic, align,      */
  /*            src, chartType, chartTitle, data[{label,value,color}] } */
  /* Coordinates live in a fixed 1280x720 slide space.                 */
  /* ================================================================ */

  function normalizeBullet(raw) {
    if (typeof raw === 'string') return { text: raw, level: 0 };
    if (isObj(raw)) {
      return {
        text: String(raw.text !== undefined ? raw.text : (raw.label || '')),
        level: Math.round(clamp(raw.level || raw.indent || 0, 0, MAX_BULLET_LEVEL))
      };
    }
    return { text: String(raw === null || raw === undefined ? '' : raw), level: 0 };
  }

  function normalizeChartData(raw) {
    var rows = [];
    if (Array.isArray(raw)) {
      raw.forEach(function (row, i) {
        if (isObj(row)) {
          rows.push({
            label: String(row.label !== undefined ? row.label :
              (row.name !== undefined ? row.name : '項目 ' + (i + 1))),
            value: Number(row.value !== undefined ? row.value : row.y) || 0,
            color: isValidColor(row.color) ? row.color :
              CHART_PALETTE[i % CHART_PALETTE.length]
          });
        } else if (typeof row === 'number') {
          rows.push({
            label: '項目 ' + (i + 1), value: row,
            color: CHART_PALETTE[i % CHART_PALETTE.length]
          });
        }
      });
    } else if (isObj(raw)) {
      Object.keys(raw).forEach(function (key, i) {
        rows.push({
          label: key, value: Number(raw[key]) || 0,
          color: CHART_PALETTE[i % CHART_PALETTE.length]
        });
      });
    }
    if (!rows.length) {
      rows = [
        { label: '第一季', value: 32, color: CHART_PALETTE[0] },
        { label: '第二季', value: 48, color: CHART_PALETTE[1] },
        { label: '第三季', value: 41, color: CHART_PALETTE[2] },
        { label: '第四季', value: 63, color: CHART_PALETTE[3] }
      ];
    }
    return rows.slice(0, 24);
  }

  var ELEMENT_TYPES = ['text', 'rect', 'ellipse', 'triangle', 'arrow',
    'diamond', 'star', 'line', 'image', 'chart'];

  function normalizeElement(raw, index) {
    raw = isObj(raw) ? raw : {};
    var type = ELEMENT_TYPES.indexOf(raw.type) !== -1 ? raw.type : 'text';
    var el = {
      id: typeof raw.id === 'string' && raw.id ? raw.id : uid('el'),
      type: type,
      x: clamp(raw.x !== undefined ? raw.x : 120 + (index || 0) * 36, -400, SLIDE_W),
      y: clamp(raw.y !== undefined ? raw.y : 160 + (index || 0) * 36, -300, SLIDE_H),
      w: clamp(raw.w !== undefined ? raw.w : (raw.width || 360), 24, SLIDE_W * 1.5),
      h: clamp(raw.h !== undefined ? raw.h : (raw.height || 140), 18, SLIDE_H * 1.5),
      rotation: clamp(raw.rotation || 0, -360, 360),
      opacity: clamp(raw.opacity === undefined ? 1 : raw.opacity, 0.05, 1),
      locked: !!raw.locked,
      text: String(raw.text !== undefined ? raw.text :
        (type === 'text' ? '文字方塊' : '')),
      fill: isValidColor(raw.fill) ? raw.fill :
        (isValidColor(raw.background) ? raw.background : '#2f6fed'),
      color: isValidColor(raw.color) ? raw.color : '#ffffff',
      fontSize: clamp(raw.fontSize || 32, 8, 160),
      bold: !!raw.bold,
      italic: !!raw.italic,
      align: ['left', 'center', 'right'].indexOf(raw.align) !== -1 ? raw.align : 'center',
      src: String(raw.src || raw.url || ''),
      chartType: ['bar', 'line', 'pie', 'doughnut'].indexOf(raw.chartType) !== -1
        ? raw.chartType : 'bar',
      chartTitle: String(raw.chartTitle || raw.title || '圖表'),
      data: normalizeChartData(raw.data)
    };
    if (type === 'image' && raw.w === undefined) { el.w = 480; el.h = 320; }
    if (type === 'chart' && raw.w === undefined) { el.w = 620; el.h = 400; }
    if (type === 'line' && raw.h === undefined) { el.h = 8; }
    return el;
  }

  function makeElement(type, theme) {
    var accent = theme && theme.accent ? theme.accent : '#2f6fed';
    var base = {
      id: uid('el'), type: type, x: 460, y: 280, w: 360, h: 160,
      rotation: 0, opacity: 1, locked: false, text: '', fill: accent,
      color: readableOn(accent), fontSize: 32, bold: false, italic: false,
      align: 'center', src: '', chartType: 'bar', chartTitle: '圖表',
      data: normalizeChartData(null)
    };
    if (type === 'text') {
      base.text = '點兩下編輯文字';
      base.fill = 'transparent';
      base.color = theme && theme.text ? theme.text : '#ffffff';
      base.h = 90;
    } else if (type === 'image') {
      base.w = 520; base.h = 340; base.x = 380; base.y = 190;
    } else if (type === 'chart') {
      base.w = 680; base.h = 430; base.x = 300; base.y = 150;
      base.fill = theme && theme.surface ? theme.surface : '#1a2236';
      base.color = theme && theme.text ? theme.text : '#ffffff';
    } else if (type === 'arrow') {
      base.w = 320; base.h = 110;
    } else if (type === 'line') {
      base.w = 420; base.h = 8;
    } else if (type === 'ellipse' || type === 'star') {
      base.w = 240; base.h = 240; base.x = 520; base.y = 240;
    }
    return base;
  }

  function normalizeSlide(raw, index) {
    raw = isObj(raw) ? raw : {};
    var bullets = [];
    if (Array.isArray(raw.bullets)) bullets = raw.bullets.map(normalizeBullet);
    else if (Array.isArray(raw.points)) bullets = raw.points.map(normalizeBullet);
    else if (Array.isArray(raw.items)) bullets = raw.items.map(normalizeBullet);
    else if (typeof raw.bullets === 'string') {
      bullets = raw.bullets.split('\n').map(normalizeBullet);
    }
    var elements = Array.isArray(raw.elements)
      ? raw.elements.map(function (el, i) { return normalizeElement(el, i); })
      : [];
    var transition = TRANSITIONS.some(function (t) { return t.id === raw.transition; })
      ? raw.transition : 'fade';
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : uid('slide'),
      layout: typeof raw.layout === 'string' && raw.layout ? raw.layout : 'title-content',
      title: String(raw.title !== undefined ? raw.title : '投影片 ' + ((index || 0) + 1)),
      subtitle: String(raw.subtitle || ''),
      bullets: bullets,
      body: String(raw.body !== undefined ? raw.body : (raw.text || '')),
      notes: String(raw.notes !== undefined ? raw.notes : (raw.speakerNotes || '')),
      transition: transition,
      bg: isValidColor(raw.bg) ? raw.bg :
        (isValidColor(raw.background) ? raw.background : ''),
      bgImage: String(raw.bgImage || raw.backgroundImage || ''),
      elements: elements
    };
  }

  function makeSlide(layout, title) {
    var slide = normalizeSlide({ layout: layout || 'title-content', title: title || '' }, 0);
    if (slide.layout === 'title') {
      slide.title = title || '簡報標題';
      slide.subtitle = '副標題・報告人・日期';
    } else if (slide.layout === 'section') {
      slide.title = title || '新章節';
      slide.subtitle = '章節說明';
    } else if (slide.layout === 'quote') {
      slide.title = '';
      slide.body = '在這裡放一句值得記住的話。';
      slide.subtitle = '— 出處';
    } else if (slide.layout === 'big-number') {
      slide.title = title || '42%';
      slide.subtitle = '這個數字代表什麼';
      slide.body = '補充說明這個關鍵指標的意義。';
    } else if (slide.layout === 'blank') {
      slide.title = title || '';
    } else {
      slide.title = title || '新投影片';
      slide.bullets = [
        { text: '第一個重點', level: 0 },
        { text: '第二個重點', level: 0 },
        { text: '補充細節', level: 1 }
      ];
      if (slide.layout === 'title-body') {
        slide.body = '在這裡輸入內文，點一下即可編輯。';
        slide.bullets = [];
      }
    }
    return slide;
  }

  function normalizeDeck(raw) {
    raw = isObj(raw) ? raw : {};
    var rawSlides = Array.isArray(raw.slides) ? raw.slides :
      (Array.isArray(raw.pages) ? raw.pages : []);
    var slides = rawSlides.map(function (s, i) { return normalizeSlide(s, i); });
    if (!slides.length) slides = [makeSlide('title', '未命名簡報')];
    var theme = raw.theme;
    if (isObj(theme)) theme = theme.id || theme.name || 'midnight';
    return {
      title: String(raw.title || raw.name || '未命名簡報'),
      theme: typeof theme === 'string' && theme ? theme : 'midnight',
      author: String(raw.author || ''),
      createdAt: Number(raw.createdAt) || Date.now(),
      updatedAt: Number(raw.updatedAt) || Date.now(),
      slides: slides
    };
  }

  function deckWordCount(deck) {
    var total = 0;
    deck.slides.forEach(function (slide) {
      total += wordCount(slide.title) + wordCount(slide.subtitle) +
        wordCount(slide.body);
      slide.bullets.forEach(function (b) { total += wordCount(b.text); });
      slide.elements.forEach(function (el) { total += wordCount(el.text); });
    });
    return total;
  }

  function slidePlainText(slide) {
    var parts = [slide.title, slide.subtitle, slide.body];
    slide.bullets.forEach(function (b) { parts.push(b.text); });
    slide.elements.forEach(function (el) {
      if (el.text) parts.push(el.text);
      if (el.type === 'chart') parts.push(el.chartTitle);
    });
    return parts.filter(Boolean).join('\n');
  }

  /* ================================================================ */
  /* Fallback office implementation                                    */
  /* ================================================================ */

  function fallbackCreateSlides(title) {
    var deck = normalizeDeck({ title: title || '未命名簡報', theme: 'midnight' });
    deck.slides = [
      makeSlide('title', title || '未命名簡報'),
      (function () {
        var s = makeSlide('title-content', '今天要談什麼');
        s.bullets = [
          { text: '背景與問題', level: 0 },
          { text: '我們的做法', level: 0 },
          { text: '關鍵數據', level: 1 },
          { text: '下一步行動', level: 0 }
        ];
        s.notes = '開場先用一句話說明這場簡報的目的。';
        return s;
      })(),
      makeSlide('title-content', '重點一'),
      makeSlide('title-content', '結論')
    ];
    deck.slides[3].bullets = [
      { text: '總結最重要的訊息', level: 0 },
      { text: '需要大家配合的事項', level: 0 },
      { text: '謝謝聆聽，歡迎提問', level: 0 }
    ];
    return deck;
  }

  function templateSlide(layout, title, bullets, extra) {
    var s = makeSlide(layout, title);
    if (bullets) {
      s.bullets = bullets.map(function (b) {
        return typeof b === 'string'
          ? { text: b, level: b.indexOf('  ') === 0 ? 1 : 0 }
          : normalizeBullet(b);
      });
      s.bullets.forEach(function (b) { b.text = b.text.replace(/^\s+/, ''); });
    }
    if (extra) {
      Object.keys(extra).forEach(function (k) { s[k] = extra[k]; });
    }
    return s;
  }

  var FALLBACK_TEMPLATES = [
    {
      id: 'blank-deck', name: '空白簡報', icon: '⬜', theme: 'midnight',
      desc: '只有標題頁與一張內容頁，從零開始。',
      build: function () {
        var d = normalizeDeck({ title: '未命名簡報' });
        d.slides = [makeSlide('title', '簡報標題'), makeSlide('title-content', '第一頁')];
        return d;
      }
    },
    {
      id: 'project-report', name: '專案進度報告', icon: '📈', theme: 'ocean',
      desc: '目標、進度、風險與下一步，適合週會。',
      build: function () {
        var d = normalizeDeck({ title: '專案進度報告', theme: 'ocean' });
        d.slides = [
          templateSlide('title', '專案進度報告', null, { subtitle: '第 X 週・報告人' }),
          templateSlide('title-content', '本週目標', ['完成核心功能開發', '  通過內部測試', '上線前檢查清單']),
          templateSlide('title-content', '目前進度', ['已完成：主要流程', '進行中：效能優化', '待處理：文件補齊']),
          templateSlide('big-number', '78%', null, { subtitle: '整體完成度', body: '較上週提升 12 個百分點。' }),
          templateSlide('title-content', '風險與對策', ['外部服務不穩定', '  已準備備援方案', '人力吃緊，優先序已重排']),
          templateSlide('title-content', '下一步', ['下週完成驗收', '安排上線窗口', '需要協助：請主管確認預算'])
        ];
        return d;
      }
    },
    {
      id: 'product-pitch', name: '產品提案', icon: '🚀', theme: 'grape',
      desc: '問題、解法、市場與行動呼籲。',
      build: function () {
        var d = normalizeDeck({ title: '產品提案', theme: 'grape' });
        d.slides = [
          templateSlide('title', '產品名稱', null, { subtitle: '一句話說清價值主張' }),
          templateSlide('title-content', '使用者遇到的問題', ['現在的做法又慢又貴', '  每週浪費數小時', '現有工具無法整合']),
          templateSlide('title-content', '我們的解法', ['自動化核心流程', '即時儀表板', '與既有工具無縫整合']),
          templateSlide('big-number', '3 倍', null, { subtitle: '效率提升', body: '試用客戶平均數據（示意）。' }),
          templateSlide('quote', '', null, { body: '這是我們用過最順手的工具。', subtitle: '— 試用客戶（示意）' }),
          templateSlide('title-content', '下一步', ['本月開放試用', '歡迎預約示範', '聯絡我們取得報價'])
        ];
        return d;
      }
    },
    {
      id: 'lesson', name: '教學課程', icon: '🎓', theme: 'paper',
      desc: '學習目標、講解、練習與回顧。',
      build: function () {
        var d = normalizeDeck({ title: '課程名稱', theme: 'paper' });
        d.slides = [
          templateSlide('title', '課程名稱', null, { subtitle: '第 1 單元' }),
          templateSlide('title-content', '學習目標', ['理解核心概念', '能獨立完成練習', '知道常見錯誤']),
          templateSlide('section', '概念講解', null, { subtitle: '先看全貌，再拆細節' }),
          templateSlide('title-body', '核心概念', null, { body: '用一句話定義這個概念，再舉一個生活中的例子幫助理解。' }),
          templateSlide('title-content', '隨堂練習', ['題目一：先自己想 2 分鐘', '題目二：與鄰座討論', '一起看參考解法']),
          templateSlide('title-content', '本課回顧', ['今天學到了什麼', '回家作業', '下次預告'])
        ];
        return d;
      }
    },
    {
      id: 'research', name: '研究發表', icon: '🔬', theme: 'forest',
      desc: '背景、方法、結果、討論與結論。',
      build: function () {
        var d = normalizeDeck({ title: '研究題目', theme: 'forest' });
        d.slides = [
          templateSlide('title', '研究題目', null, { subtitle: '作者・單位・日期' }),
          templateSlide('title-content', '研究背景', ['已知什麼', '還不知道什麼', '本研究要回答的問題']),
          templateSlide('title-content', '研究方法', ['樣本與資料來源', '分析方法', '限制與假設']),
          templateSlide('title-content', '主要結果', ['結果一', '結果二', '  與預期不同的發現']),
          templateSlide('title-content', '討論', ['結果代表什麼', '與既有文獻的關係', '未來工作']),
          templateSlide('title-content', '結論', ['一句話總結', '謝謝聆聽', '歡迎提問'])
        ];
        return d;
      }
    },
    {
      id: 'travel', name: '旅遊分享', icon: '✈️', theme: 'sunset',
      desc: '行程、亮點、美食與心得。',
      build: function () {
        var d = normalizeDeck({ title: '旅遊分享', theme: 'sunset' });
        d.slides = [
          templateSlide('title', '我們的旅程', null, { subtitle: '地點・日期' }),
          templateSlide('title-content', '行程總覽', ['第 1 天：抵達與市區散步', '第 2 天：近郊一日遊', '第 3 天：市場與返程']),
          templateSlide('image-right', '最喜歡的景點', ['為什麼喜歡', '最佳造訪時間', '小提醒']),
          templateSlide('title-content', '必吃美食', ['招牌料理', '在地小吃', '伴手禮推薦']),
          templateSlide('quote', '', null, { body: '旅行是為了遇見不同的自己。', subtitle: '— 旅途心得' })
        ];
        return d;
      }
    },
    {
      id: 'quarterly', name: '季度回顧', icon: '🗓️', theme: 'sand',
      desc: '成果、數據、學習與下季計畫。',
      build: function () {
        var d = normalizeDeck({ title: '季度回顧', theme: 'sand' });
        d.slides = [
          templateSlide('title', '季度回顧', null, { subtitle: '團隊・季度' }),
          templateSlide('big-number', '+24%', null, { subtitle: '關鍵指標成長（示意）', body: '與上一季相比。' }),
          templateSlide('two-column', '做得好／待改進', ['準時交付主要功能', '文件品質提升', '跨組溝通順暢', '測試覆蓋不足', '會議偏多', '需求變更頻繁']),
          templateSlide('title-content', '學到的事', ['提早驗證假設', '小步快跑勝過大爆炸', '記錄決策的理由']),
          templateSlide('title-content', '下季計畫', ['三大優先事項', '需要的資源', '里程碑日期'])
        ];
        return d;
      }
    }
  ];

  /* ================================================================ */
  /* Office adapter: prefer KOS.data.office, fall back locally         */
  /* ================================================================ */

  function office() {
    var o = KOS.data && KOS.data.office;
    return isObj(o) ? o : null;
  }

  function normalizeTheme(raw, fallbackId) {
    raw = isObj(raw) ? raw : {};
    var base = FALLBACK_THEMES[0];
    return {
      id: String(raw.id || raw.name || fallbackId || base.id),
      name: String(raw.name || raw.id || fallbackId || base.name),
      bg: isValidColor(raw.bg) ? raw.bg :
        (isValidColor(raw.background) ? raw.background : base.bg),
      surface: isValidColor(raw.surface) ? raw.surface :
        (isValidColor(raw.panel) ? raw.panel : shade(
          isValidColor(raw.bg) ? raw.bg : base.bg,
          luminance(isValidColor(raw.bg) ? raw.bg : base.bg) > 0.4 ? -0.06 : 0.08)),
      text: isValidColor(raw.text) ? raw.text :
        (isValidColor(raw.foreground) ? raw.foreground : base.text),
      muted: isValidColor(raw.muted) ? raw.muted :
        (isValidColor(raw.secondary) ? raw.secondary : base.muted),
      accent: isValidColor(raw.accent) ? raw.accent :
        (isValidColor(raw.primary) ? raw.primary : base.accent),
      accent2: isValidColor(raw.accent2) ? raw.accent2 :
        (isValidColor(raw.secondaryAccent) ? raw.secondaryAccent :
          (isValidColor(raw.accent) ? shade(raw.accent, 0.35) : base.accent2)),
      font: typeof raw.font === 'string' && raw.font ? raw.font : base.font
    };
  }

  function getThemes() {
    var o = office();
    var raw = o && o.themes;
    var list = [];
    try {
      if (Array.isArray(raw)) {
        list = raw.map(function (t, i) { return normalizeTheme(t, 'theme-' + i); });
      } else if (isObj(raw)) {
        list = Object.keys(raw).map(function (key) {
          var t = isObj(raw[key]) ? clone(raw[key]) : {};
          if (!t.id) t.id = key;
          return normalizeTheme(t, key);
        });
      }
    } catch (e) { list = []; }
    if (!list.length) list = FALLBACK_THEMES.map(function (t) { return normalizeTheme(t); });
    /* Always keep fallbacks available after office themes. */
    var seen = {};
    list.forEach(function (t) { seen[t.id] = true; });
    FALLBACK_THEMES.forEach(function (t) {
      if (!seen[t.id]) list.push(normalizeTheme(t));
    });
    return list;
  }

  function themeById(id) {
    var themes = getThemes();
    for (var i = 0; i < themes.length; i++) {
      if (themes[i].id === id) return themes[i];
    }
    return themes[0];
  }

  function getLayouts() {
    var o = office();
    var raw = o && o.layouts;
    var list = [];
    try {
      if (Array.isArray(raw)) {
        list = raw.map(function (l) {
          if (typeof l === 'string') return { id: l, name: l, icon: '▦', desc: '' };
          return {
            id: String(l.id || l.name || 'title-content'),
            name: String(l.name || l.id || '版型'),
            icon: String(l.icon || '▦'),
            desc: String(l.desc || l.description || '')
          };
        });
      } else if (isObj(raw)) {
        list = Object.keys(raw).map(function (key) {
          var l = isObj(raw[key]) ? raw[key] : {};
          return {
            id: key, name: String(l.name || key),
            icon: String(l.icon || '▦'), desc: String(l.desc || '')
          };
        });
      }
    } catch (e) { list = []; }
    var seen = {};
    list.forEach(function (l) { seen[l.id] = true; });
    FALLBACK_LAYOUTS.forEach(function (l) {
      if (!seen[l.id]) list.push(clone(l));
    });
    return list;
  }

  function layoutById(id) {
    var layouts = getLayouts();
    for (var i = 0; i < layouts.length; i++) {
      if (layouts[i].id === id) return layouts[i];
    }
    return { id: id || 'title-content', name: id || '標題＋條列', icon: '▦', desc: '' };
  }

  function getTemplates() {
    var o = office();
    var raw = o && o.slideTemplates;
    var list = [];
    try {
      var items = Array.isArray(raw) ? raw :
        (isObj(raw) ? Object.keys(raw).map(function (k) {
          var v = raw[k];
          if (isObj(v) && !v.id) v = Object.assign({ id: k }, v);
          return v;
        }) : []);
      items.forEach(function (t, i) {
        if (!isObj(t)) return;
        list.push({
          id: String(t.id || 'office-template-' + i),
          name: String(t.name || t.title || '範本 ' + (i + 1)),
          icon: String(t.icon || '🧩'),
          desc: String(t.desc || t.description || ''),
          theme: t.theme || '',
          build: function () {
            if (typeof t.build === 'function') return normalizeDeck(t.build());
            if (typeof t.create === 'function') return normalizeDeck(t.create());
            if (t.deck) return normalizeDeck(clone(t.deck));
            if (Array.isArray(t.slides)) {
              return normalizeDeck({
                title: t.title || t.name, theme: t.theme,
                slides: clone(t.slides)
              });
            }
            return fallbackCreateSlides(t.name || '未命名簡報');
          }
        });
      });
    } catch (e) { list = []; }
    var seen = {};
    list.forEach(function (t) { seen[t.id] = true; });
    FALLBACK_TEMPLATES.forEach(function (t) {
      if (!seen[t.id]) list.push(t);
    });
    return list;
  }

  function createDeck(title) {
    var o = office();
    if (o && typeof o.createSlides === 'function') {
      try {
        var made = o.createSlides(title);
        if (isObj(made)) {
          var deck = normalizeDeck(made);
          if (title) deck.title = title;
          return deck;
        }
      } catch (e) { /* fall back below */ }
    }
    return fallbackCreateSlides(title);
  }

  function serializeDeck(deck) {
    var o = office();
    var payload = clone(deck);
    payload.updatedAt = Date.now();
    if (o && typeof o.serializeSlides === 'function') {
      try {
        var out = o.serializeSlides(clone(payload));
        if (typeof out === 'string' && out.length > 2) return out;
        if (isObj(out)) return JSON.stringify(out, null, 2);
      } catch (e) { /* fall back below */ }
    }
    return JSON.stringify({
      format: 'kslides', version: 1, app: 'data-slides', deck: payload
    }, null, 2);
  }

  function deserializeDeck(text) {
    var o = office();
    if (o && typeof o.deserializeSlides === 'function') {
      try {
        var made = o.deserializeSlides(text);
        if (isObj(made)) return normalizeDeck(made.deck || made);
      } catch (e) { /* fall back below */ }
    }
    var parsed = JSON.parse(text);
    if (isObj(parsed) && isObj(parsed.deck)) return normalizeDeck(parsed.deck);
    return normalizeDeck(parsed);
  }

  /* Try an office slideOps function on a clone; accept the result
     only if it still looks like a deck with slides. Returns the new
     deck or null when the op is unavailable / unsafe. */
  function trySlideOp(opName, deck, arg) {
    var o = office();
    var ops = o && o.slideOps;
    if (!isObj(ops) || typeof ops[opName] !== 'function') return null;
    try {
      var candidate = clone(deck);
      var result = ops[opName](candidate, arg);
      var next = isObj(result) && Array.isArray(result.slides) ? result : candidate;
      if (Array.isArray(next.slides) && next.slides.length) {
        return normalizeDeck(next);
      }
    } catch (e) { /* caller uses local op */ }
    return null;
  }

  /* ================================================================ */
  /* Chart + shape SVG builders (pure string functions)                */
  /* ================================================================ */

  function chartMax(data) {
    var max = 0;
    data.forEach(function (d) { if (d.value > max) max = d.value; });
    return max > 0 ? max : 1;
  }

  function niceCeil(v) {
    if (v <= 0) return 1;
    var pow = Math.pow(10, Math.floor(Math.log10(v)));
    var n = v / pow;
    var nice = n <= 1 ? 1 : (n <= 2 ? 2 : (n <= 2.5 ? 2.5 : (n <= 5 ? 5 : 10)));
    return nice * pow;
  }

  function fmtNum(v) {
    if (!isFinite(v)) return '0';
    if (Math.abs(v) >= 1000) return String(Math.round(v));
    var s = (Math.round(v * 10) / 10).toString();
    return s;
  }

  function buildChartSVG(el, theme) {
    var w = Math.max(80, el.w);
    var h = Math.max(60, el.h);
    var data = el.data && el.data.length ? el.data : normalizeChartData(null);
    var ink = isValidColor(el.color) && el.color !== 'transparent'
      ? el.color : (theme ? theme.text : '#ffffff');
    var muted = theme ? theme.muted : '#9fb0d0';
    var grid = withAlpha(muted, 0.35);
    var titleH = el.chartTitle ? 44 : 12;
    var parts = [];
    parts.push('<svg width="100%" height="100%" viewBox="0 0 ' + w + ' ' + h +
      '" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" ' +
      'style="display:block;">');
    if (el.chartTitle) {
      parts.push('<text x="' + (w / 2) + '" y="30" text-anchor="middle" ' +
        'font-size="26" font-weight="700" fill="' + esc(ink) + '">' +
        esc(el.chartTitle) + '</text>');
    }

    if (el.chartType === 'pie' || el.chartType === 'doughnut') {
      var total = 0;
      data.forEach(function (d) { total += Math.max(0, d.value); });
      if (total <= 0) total = 1;
      var legendW = Math.min(220, w * 0.36);
      var cx = (w - legendW) / 2;
      var cy = titleH + (h - titleH) / 2;
      var r = Math.max(30, Math.min(cx, (h - titleH) / 2) - 14);
      var inner = el.chartType === 'doughnut' ? r * 0.55 : 0;
      var angle = -Math.PI / 2;
      data.forEach(function (d) {
        var frac = Math.max(0, d.value) / total;
        var sweep = frac * Math.PI * 2;
        if (sweep > 0.0001) {
          var a0 = angle;
          var a1 = angle + sweep;
          var large = sweep > Math.PI ? 1 : 0;
          var x0 = cx + r * Math.cos(a0), y0 = cy + r * Math.sin(a0);
          var x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
          var path;
          if (inner > 0) {
            var ix0 = cx + inner * Math.cos(a0), iy0 = cy + inner * Math.sin(a0);
            var ix1 = cx + inner * Math.cos(a1), iy1 = cy + inner * Math.sin(a1);
            path = 'M' + x0.toFixed(1) + ' ' + y0.toFixed(1) +
              ' A' + r + ' ' + r + ' 0 ' + large + ' 1 ' +
              x1.toFixed(1) + ' ' + y1.toFixed(1) +
              ' L' + ix1.toFixed(1) + ' ' + iy1.toFixed(1) +
              ' A' + inner + ' ' + inner + ' 0 ' + large + ' 0 ' +
              ix0.toFixed(1) + ' ' + iy0.toFixed(1) + ' Z';
          } else if (frac >= 0.9999) {
            path = 'M' + (cx - r) + ' ' + cy + ' A' + r + ' ' + r +
              ' 0 1 1 ' + (cx + r) + ' ' + cy + ' A' + r + ' ' + r +
              ' 0 1 1 ' + (cx - r) + ' ' + cy + ' Z';
          } else {
            path = 'M' + cx + ' ' + cy + ' L' + x0.toFixed(1) + ' ' +
              y0.toFixed(1) + ' A' + r + ' ' + r + ' 0 ' + large + ' 1 ' +
              x1.toFixed(1) + ' ' + y1.toFixed(1) + ' Z';
          }
          parts.push('<path d="' + path + '" fill="' + esc(d.color) +
            '" stroke="' + esc(theme ? theme.surface : '#222') +
            '" stroke-width="2"/>');
          if (frac >= 0.045) {
            var mid = angle + sweep / 2;
            var lr = inner > 0 ? (r + inner) / 2 : r * 0.66;
            parts.push('<text x="' + (cx + lr * Math.cos(mid)).toFixed(1) +
              '" y="' + (cy + lr * Math.sin(mid) + 7).toFixed(1) +
              '" text-anchor="middle" font-size="20" font-weight="700" ' +
              'fill="' + esc(readableOn(d.color)) + '">' +
              Math.round(frac * 100) + '%</text>');
          }
        }
        angle += sweep;
      });
      var ly = titleH + 26;
      data.forEach(function (d, i) {
        var yy = ly + i * 34;
        if (yy > h - 8) return;
        parts.push('<rect x="' + (w - legendW + 8) + '" y="' + (yy - 16) +
          '" width="18" height="18" rx="4" fill="' + esc(d.color) + '"/>');
        parts.push('<text x="' + (w - legendW + 36) + '" y="' + yy +
          '" font-size="20" fill="' + esc(ink) + '">' + esc(d.label) +
          '（' + fmtNum(d.value) + '）</text>');
      });
      parts.push('</svg>');
      return parts.join('');
    }

    /* Cartesian charts (bar / line). */
    var padL = 64, padR = 24, padB = 52;
    var plotX = padL, plotY = titleH + 10;
    var plotW = Math.max(40, w - padL - padR);
    var plotH = Math.max(40, h - plotY - padB);
    var maxV = niceCeil(chartMax(data) * 1.12);
    var ticks = 4;
    for (var t = 0; t <= ticks; t++) {
      var tv = maxV * t / ticks;
      var ty = plotY + plotH - plotH * t / ticks;
      parts.push('<line x1="' + plotX + '" y1="' + ty.toFixed(1) +
        '" x2="' + (plotX + plotW) + '" y2="' + ty.toFixed(1) +
        '" stroke="' + esc(grid) + '" stroke-width="1"/>');
      parts.push('<text x="' + (plotX - 10) + '" y="' + (ty + 6).toFixed(1) +
        '" text-anchor="end" font-size="17" fill="' + esc(muted) + '">' +
        fmtNum(tv) + '</text>');
    }
    parts.push('<line x1="' + plotX + '" y1="' + (plotY + plotH) +
      '" x2="' + (plotX + plotW) + '" y2="' + (plotY + plotH) +
      '" stroke="' + esc(muted) + '" stroke-width="2"/>');

    var slot = plotW / Math.max(1, data.length);
    if (el.chartType === 'line') {
      var pts = data.map(function (d, i) {
        var x = plotX + slot * (i + 0.5);
        var y = plotY + plotH - plotH * clamp(d.value, 0, maxV) / maxV;
        return { x: x, y: y, d: d };
      });
      var area = 'M' + pts[0].x.toFixed(1) + ' ' + (plotY + plotH);
      pts.forEach(function (p) { area += ' L' + p.x.toFixed(1) + ' ' + p.y.toFixed(1); });
      area += ' L' + pts[pts.length - 1].x.toFixed(1) + ' ' + (plotY + plotH) + ' Z';
      var lineColor = data[0] ? data[0].color : '#2f6fed';
      parts.push('<path d="' + area + '" fill="' + esc(withAlpha(lineColor, 0.22)) + '"/>');
      var poly = pts.map(function (p) {
        return p.x.toFixed(1) + ',' + p.y.toFixed(1);
      }).join(' ');
      parts.push('<polyline points="' + poly + '" fill="none" stroke="' +
        esc(lineColor) + '" stroke-width="4" stroke-linejoin="round" ' +
        'stroke-linecap="round"/>');
      pts.forEach(function (p) {
        parts.push('<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) +
          '" r="7" fill="' + esc(p.d.color) + '" stroke="#fff" stroke-width="2"/>');
        parts.push('<text x="' + p.x.toFixed(1) + '" y="' + (p.y - 16).toFixed(1) +
          '" text-anchor="middle" font-size="19" font-weight="700" fill="' +
          esc(ink) + '">' + fmtNum(p.d.value) + '</text>');
      });
    } else {
      var barW = Math.min(96, slot * 0.62);
      data.forEach(function (d, i) {
        var bh = plotH * clamp(d.value, 0, maxV) / maxV;
        var bx = plotX + slot * i + (slot - barW) / 2;
        var by = plotY + plotH - bh;
        parts.push('<rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) +
          '" width="' + barW.toFixed(1) + '" height="' + Math.max(0, bh).toFixed(1) +
          '" rx="6" fill="' + esc(d.color) + '"/>');
        parts.push('<text x="' + (bx + barW / 2).toFixed(1) + '" y="' +
          (by - 10).toFixed(1) + '" text-anchor="middle" font-size="19" ' +
          'font-weight="700" fill="' + esc(ink) + '">' + fmtNum(d.value) + '</text>');
      });
    }
    data.forEach(function (d, i) {
      var lx = plotX + slot * (i + 0.5);
      parts.push('<text x="' + lx.toFixed(1) + '" y="' + (plotY + plotH + 34) +
        '" text-anchor="middle" font-size="19" fill="' + esc(muted) + '">' +
        esc(d.label) + '</text>');
    });
    parts.push('</svg>');
    return parts.join('');
  }

  function buildShapeSVG(el) {
    var fill = el.fill === 'transparent' ? 'none' : el.fill;
    var stroke = shade(isValidColor(el.fill) ? el.fill : '#2f6fed', -0.25);
    var inner = '';
    if (el.type === 'rect') {
      inner = '<rect x="2" y="2" width="96" height="96" rx="6" fill="' +
        esc(fill) + '" stroke="' + esc(stroke) + '" stroke-width="2"/>';
    } else if (el.type === 'ellipse') {
      inner = '<ellipse cx="50" cy="50" rx="48" ry="48" fill="' + esc(fill) +
        '" stroke="' + esc(stroke) + '" stroke-width="2"/>';
    } else if (el.type === 'triangle') {
      inner = '<polygon points="50,3 97,97 3,97" fill="' + esc(fill) +
        '" stroke="' + esc(stroke) + '" stroke-width="2" stroke-linejoin="round"/>';
    } else if (el.type === 'diamond') {
      inner = '<polygon points="50,2 98,50 50,98 2,50" fill="' + esc(fill) +
        '" stroke="' + esc(stroke) + '" stroke-width="2" stroke-linejoin="round"/>';
    } else if (el.type === 'arrow') {
      inner = '<polygon points="2,32 58,32 58,8 98,50 58,92 58,68 2,68" fill="' +
        esc(fill) + '" stroke="' + esc(stroke) +
        '" stroke-width="2" stroke-linejoin="round"/>';
    } else if (el.type === 'star') {
      var pts = [];
      for (var i = 0; i < 10; i++) {
        var r = i % 2 === 0 ? 48 : 20;
        var a = -Math.PI / 2 + i * Math.PI / 5;
        pts.push((50 + r * Math.cos(a)).toFixed(1) + ',' +
          (50 + r * Math.sin(a)).toFixed(1));
      }
      inner = '<polygon points="' + pts.join(' ') + '" fill="' + esc(fill) +
        '" stroke="' + esc(stroke) + '" stroke-width="2" stroke-linejoin="round"/>';
    } else if (el.type === 'line') {
      inner = '<line x1="0" y1="50" x2="100" y2="50" stroke="' + esc(fill) +
        '" stroke-width="10" stroke-linecap="round"/>';
    }
    return '<svg width="100%" height="100%" viewBox="0 0 100 100" ' +
      'preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" ' +
      'style="display:block;overflow:visible;">' + inner + '</svg>';
  }

  /* ================================================================ */
  /* Slide HTML rendering (shared by editor, thumbnails, presenter,   */
  /* slideshow, handouts and standalone export)                        */
  /* ================================================================ */

  function fieldBoxes(layout) {
    switch (layout) {
      case 'title':
        return {
          title: { x: 110, y: 218, w: 1060, size: 76, align: 'center', weight: 800 },
          subtitle: { x: 210, y: 420, w: 860, size: 34, align: 'center' },
          bullets: null, body: null, accentBar: 'center'
        };
      case 'section':
        return {
          title: { x: 96, y: 252, w: 1000, size: 68, align: 'left', weight: 800 },
          subtitle: { x: 100, y: 372, w: 900, size: 32, align: 'left' },
          bullets: null, body: null, accentBar: 'left'
        };
      case 'quote':
        return {
          title: null,
          subtitle: { x: 240, y: 520, w: 800, size: 30, align: 'center' },
          bullets: null,
          body: { x: 180, y: 210, w: 920, size: 52, align: 'center', italic: true },
          accentBar: 'quote'
        };
      case 'big-number':
        return {
          title: { x: 190, y: 130, w: 900, size: 170, align: 'center', weight: 900 },
          subtitle: { x: 240, y: 380, w: 800, size: 40, align: 'center', weight: 700 },
          bullets: null,
          body: { x: 290, y: 470, w: 700, size: 28, align: 'center' },
          accentBar: 'center'
        };
      case 'two-column':
        return {
          title: { x: 84, y: 52, w: 1112, size: 52, align: 'left', weight: 800 },
          subtitle: null,
          bullets: { x: 84, y: 168, w: 1112, size: 34, columns: 2 },
          body: null, accentBar: 'top'
        };
      case 'image-right':
        return {
          title: { x: 84, y: 52, w: 620, size: 50, align: 'left', weight: 800 },
          subtitle: null,
          bullets: { x: 84, y: 172, w: 560, size: 32 },
          body: null, accentBar: 'top', imageHint: true
        };
      case 'title-body':
        return {
          title: { x: 84, y: 52, w: 1112, size: 52, align: 'left', weight: 800 },
          subtitle: null, bullets: null,
          body: { x: 92, y: 180, w: 1096, size: 34, align: 'left', lineHeight: 1.65 },
          accentBar: 'top'
        };
      case 'blank':
        return { title: null, subtitle: null, bullets: null, body: null, accentBar: null };
      case 'title-content':
      default:
        return {
          title: { x: 84, y: 52, w: 1112, size: 52, align: 'left', weight: 800 },
          subtitle: { x: 88, y: 128, w: 1100, size: 26, align: 'left' },
          bullets: { x: 92, y: 188, w: 1096, size: 36 },
          body: null, accentBar: 'top'
        };
    }
  }

  function textToHTML(text) {
    return esc(text).replace(/\n/g, '<br>');
  }

  function bulletMarker(level, theme) {
    var markers = ['●', '○', '▪', '–', '·'];
    var colors = [theme.accent, theme.accent2, theme.muted, theme.muted, theme.muted];
    return '<span style="flex:0 0 auto;color:' + esc(colors[level] || theme.accent) +
      ';font-size:0.55em;line-height:1.9;margin-right:0.45em;">' +
      markers[level] + '</span>';
  }

  function buildBulletsHTML(slide, theme, box, editable) {
    if (!box) return '';
    var bullets = slide.bullets.length ? slide.bullets : [{ text: '', level: 0 }];
    function rowHTML(b, i) {
      var size = box.size - b.level * 4;
      return '<div data-bullet-row="' + i + '" style="display:flex;align-items:flex-start;' +
        'margin:0 0 0.42em ' + (b.level * 1.15) + 'em;font-size:' + size + 'px;' +
        'line-height:1.42;color:' + esc(theme.text) + ';">' +
        bulletMarker(b.level, theme) +
        '<span data-bullet-text="' + i + '"' +
        (editable ? ' contenteditable="true" spellcheck="false"' : '') +
        ' style="flex:1;min-width:0;outline:none;word-break:break-word;' +
        (editable ? 'cursor:text;' : '') + '">' +
        (b.text ? textToHTML(b.text) : (editable
          ? '<span style="opacity:.35;">輸入重點…</span>' : '')) +
        '</span></div>';
    }
    var inner;
    if (box.columns === 2 && bullets.length > 1) {
      var half = Math.ceil(bullets.length / 2);
      var left = bullets.slice(0, half).map(function (b, i) { return rowHTML(b, i); }).join('');
      var right = bullets.slice(half).map(function (b, i) {
        return rowHTML(b, half + i);
      }).join('');
      inner = '<div style="display:flex;gap:56px;">' +
        '<div style="flex:1;min-width:0;">' + left + '</div>' +
        '<div style="flex:1;min-width:0;">' + right + '</div></div>';
    } else {
      inner = bullets.map(rowHTML).join('');
    }
    return '<div data-field-box="bullets" style="position:absolute;left:' + box.x +
      'px;top:' + box.y + 'px;width:' + box.w + 'px;">' + inner + '</div>';
  }

  function buildFieldHTML(slide, theme, field, box, editable, placeholder) {
    if (!box) return '';
    var value = slide[field] || '';
    var color = field === 'subtitle' ? theme.muted : theme.text;
    if (field === 'title' && slide.layout === 'big-number') color = theme.accent;
    var style = 'position:absolute;left:' + box.x + 'px;top:' + box.y + 'px;' +
      'width:' + box.w + 'px;font-size:' + box.size + 'px;' +
      'font-weight:' + (box.weight || 400) + ';text-align:' + (box.align || 'left') +
      ';line-height:' + (box.lineHeight || 1.22) + ';color:' + esc(color) + ';' +
      (box.italic ? 'font-style:italic;' : '') +
      'outline:none;word-break:break-word;' + (editable ? 'cursor:text;' : '');
    var content = value ? textToHTML(value)
      : (editable ? '<span style="opacity:.35;">' + esc(placeholder) + '</span>' : '');
    return '<div data-field="' + field + '"' +
      (editable ? ' contenteditable="true" spellcheck="false"' : '') +
      ' style="' + style + '">' + content + '</div>';
  }

  function buildElementHTML(el, theme, opts) {
    opts = opts || {};
    var selected = opts.selectedId === el.id;
    var style = 'position:absolute;left:' + el.x + 'px;top:' + el.y + 'px;' +
      'width:' + el.w + 'px;height:' + el.h + 'px;' +
      'transform:rotate(' + (el.rotation || 0) + 'deg);' +
      'opacity:' + el.opacity + ';box-sizing:border-box;' +
      (opts.interactive ? 'cursor:' + (el.locked ? 'not-allowed' : 'move') + ';' : '') +
      (selected
        ? 'outline:3px solid #2f6fed;outline-offset:2px;'
        : '');
    var inner = '';
    if (el.type === 'text') {
      var bg = el.fill && el.fill !== 'transparent' ? el.fill : 'transparent';
      inner = '<div data-element-text="' + esc(el.id) + '"' +
        (opts.editable ? ' contenteditable="true" spellcheck="false"' : '') +
        ' style="width:100%;height:100%;box-sizing:border-box;padding:14px 18px;' +
        'background:' + esc(bg) + ';color:' + esc(el.color) + ';' +
        'font-size:' + el.fontSize + 'px;font-weight:' + (el.bold ? 800 : 400) +
        ';font-style:' + (el.italic ? 'italic' : 'normal') + ';text-align:' +
        el.align + ';line-height:1.35;outline:none;word-break:break-word;' +
        'border-radius:10px;display:flex;align-items:center;' +
        (el.align === 'center' ? 'justify-content:center;' :
          (el.align === 'right' ? 'justify-content:flex-end;' : '')) + '">' +
        '<span style="min-width:0;">' + textToHTML(el.text) + '</span></div>';
    } else if (el.type === 'image') {
      inner = el.src
        ? '<img src="' + esc(el.src) + '" alt="" draggable="false" ' +
          'style="width:100%;height:100%;object-fit:cover;display:block;' +
          'border-radius:12px;pointer-events:none;">'
        : '<div style="width:100%;height:100%;display:flex;align-items:center;' +
          'justify-content:center;background:' + esc(withAlpha(theme.muted, 0.25)) +
          ';color:' + esc(theme.muted) + ';font-size:28px;border-radius:12px;' +
          'border:3px dashed ' + esc(withAlpha(theme.muted, 0.6)) + ';">🖼️ 圖片</div>';
    } else if (el.type === 'chart') {
      inner = '<div style="width:100%;height:100%;box-sizing:border-box;' +
        'background:' + esc(el.fill === 'transparent' ? theme.surface : el.fill) +
        ';border-radius:14px;padding:10px;">' + buildChartSVG(el, theme) + '</div>';
    } else {
      inner = '<div style="position:relative;width:100%;height:100%;">' +
        buildShapeSVG(el) +
        (el.text
          ? '<div style="position:absolute;inset:0;display:flex;align-items:center;' +
            'justify-content:center;text-align:center;padding:10px;color:' +
            esc(el.color) + ';font-size:' + el.fontSize + 'px;font-weight:' +
            (el.bold ? 800 : 400) + ';pointer-events:none;">' +
            textToHTML(el.text) + '</div>'
          : '') +
        '</div>';
    }
    var handle = '';
    if (selected && opts.interactive && !el.locked) {
      handle = '<div data-resize-handle="' + esc(el.id) + '" title="拖曳調整大小" ' +
        'style="position:absolute;right:-13px;bottom:-13px;width:26px;height:26px;' +
        'background:#2f6fed;border:3px solid #fff;border-radius:50%;' +
        'cursor:nwse-resize;z-index:5;box-shadow:0 2px 8px rgba(0,0,0,.4);"></div>' +
        '<div data-rotate-handle="' + esc(el.id) + '" title="拖曳旋轉" ' +
        'style="position:absolute;left:50%;top:-42px;width:24px;height:24px;' +
        'margin-left:-12px;background:#ffb454;border:3px solid #fff;' +
        'border-radius:50%;cursor:grab;z-index:5;display:flex;align-items:center;' +
        'justify-content:center;font-size:13px;color:#222;">↻</div>';
    }
    return '<div data-element-id="' + esc(el.id) + '" style="' + style + '">' +
      inner + handle + '</div>';
  }

  function buildSlideHTML(slide, theme, opts) {
    opts = opts || {};
    var boxes = fieldBoxes(slide.layout);
    var bg = slide.bg || theme.bg;
    var parts = [];
    parts.push('<div data-slide-root="1" style="position:relative;width:' + SLIDE_W +
      'px;height:' + SLIDE_H + 'px;overflow:hidden;background:' + esc(bg) + ';' +
      'font-family:' + esc(fontCss(theme.font)) + ';color:' + esc(theme.text) + ';' +
      'flex:0 0 auto;">');
    if (slide.bgImage) {
      parts.push('<img src="' + esc(slide.bgImage) + '" alt="" draggable="false" ' +
        'style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;' +
        'pointer-events:none;">' +
        '<div style="position:absolute;inset:0;background:' +
        esc(withAlpha(bg, 0.45)) + ';pointer-events:none;"></div>');
    }
    /* Decorative accent geometry per layout family. */
    if (boxes.accentBar === 'top') {
      parts.push('<div style="position:absolute;left:0;top:0;width:' + SLIDE_W +
        'px;height:14px;background:linear-gradient(90deg,' + esc(theme.accent) +
        ',' + esc(theme.accent2) + ');pointer-events:none;"></div>');
    } else if (boxes.accentBar === 'center') {
      parts.push('<div style="position:absolute;left:590px;top:178px;width:100px;' +
        'height:10px;border-radius:5px;background:' + esc(theme.accent) +
        ';pointer-events:none;"></div>' +
        '<div style="position:absolute;right:-140px;top:-140px;width:380px;' +
        'height:380px;border-radius:50%;background:' +
        esc(withAlpha(theme.accent, 0.16)) + ';pointer-events:none;"></div>' +
        '<div style="position:absolute;left:-110px;bottom:-150px;width:320px;' +
        'height:320px;border-radius:50%;background:' +
        esc(withAlpha(theme.accent2, 0.14)) + ';pointer-events:none;"></div>');
    } else if (boxes.accentBar === 'left') {
      parts.push('<div style="position:absolute;left:0;top:0;width:26px;height:' +
        SLIDE_H + 'px;background:linear-gradient(180deg,' + esc(theme.accent) +
        ',' + esc(theme.accent2) + ');pointer-events:none;"></div>');
    } else if (boxes.accentBar === 'quote') {
      parts.push('<div style="position:absolute;left:96px;top:84px;font-size:190px;' +
        'line-height:1;color:' + esc(withAlpha(theme.accent, 0.5)) +
        ';pointer-events:none;font-family:Georgia,serif;">“</div>');
    }
    if (boxes.imageHint && !slide.elements.some(function (e) { return e.type === 'image'; })) {
      parts.push('<div style="position:absolute;left:720px;top:120px;width:476px;' +
        'height:480px;border:3px dashed ' + esc(withAlpha(theme.muted, 0.55)) +
        ';border-radius:16px;display:flex;align-items:center;justify-content:center;' +
        'color:' + esc(theme.muted) + ';font-size:28px;pointer-events:none;">' +
        '🖼️ 從上方插入圖片</div>');
    }
    parts.push(buildFieldHTML(slide, theme, 'title', boxes.title,
      opts.editable, '點此輸入標題'));
    if (boxes.subtitle && (slide.subtitle || opts.editable)) {
      parts.push(buildFieldHTML(slide, theme, 'subtitle', boxes.subtitle,
        opts.editable, '副標題'));
    }
    parts.push(buildBulletsHTML(slide, theme, boxes.bullets, opts.editable));
    if (boxes.body) {
      parts.push(buildFieldHTML(slide, theme, 'body', boxes.body,
        opts.editable, '點此輸入內文'));
    }
    slide.elements.forEach(function (el) {
      parts.push(buildElementHTML(el, theme, opts));
    });
    if (opts.showNumber) {
      parts.push('<div style="position:absolute;right:34px;bottom:22px;font-size:20px;' +
        'color:' + esc(theme.muted) + ';pointer-events:none;">' +
        esc(opts.showNumber) + '</div>');
    }
    parts.push('</div>');
    return parts.join('');
  }

  /* ================================================================ */
  /* Export builders                                                   */
  /* ================================================================ */

  function deckToMarkdown(deck) {
    var o = office();
    if (o && typeof o.slidesToMarkdown === 'function') {
      try {
        var out = o.slidesToMarkdown(clone(deck));
        if (typeof out === 'string' && out.trim().length > 10) return out;
      } catch (e) { /* local builder below */ }
    }
    var lines = ['# ' + (deck.title || '未命名簡報'), ''];
    if (deck.author) lines.push('> 作者：' + deck.author, '');
    deck.slides.forEach(function (slide, i) {
      lines.push('---', '');
      if (slide.title) lines.push('## ' + slide.title, '');
      else lines.push('## 投影片 ' + (i + 1), '');
      if (slide.subtitle) lines.push('*' + slide.subtitle + '*', '');
      slide.bullets.forEach(function (b) {
        if (b.text.trim()) {
          lines.push(new Array(b.level + 1).join('  ') + '- ' + b.text);
        }
      });
      if (slide.bullets.some(function (b) { return b.text.trim(); })) lines.push('');
      if (slide.body) lines.push(slide.body, '');
      slide.elements.forEach(function (el) {
        if (el.type === 'text' && el.text.trim()) lines.push(el.text, '');
        if (el.type === 'image' && el.src) lines.push('![](' + el.src + ')', '');
        if (el.type === 'chart') {
          lines.push('**' + (el.chartTitle || '圖表') + '**', '');
          lines.push('| 項目 | 數值 |', '| --- | ---: |');
          el.data.forEach(function (d) {
            lines.push('| ' + d.label.replace(/\|/g, '\\|') + ' | ' + d.value + ' |');
          });
          lines.push('');
        }
      });
      if (slide.notes.trim()) {
        lines.push('> 講者備註：' + slide.notes.replace(/\n/g, '\n> '), '');
      }
    });
    return lines.join('\n');
  }

  function deckToOutline(deck) {
    var lines = [deck.title || '未命名簡報', ''];
    deck.slides.forEach(function (slide, i) {
      lines.push((i + 1) + '. ' + (slide.title || '（無標題）') +
        (slide.subtitle ? ' — ' + slide.subtitle : ''));
      slide.bullets.forEach(function (b) {
        if (b.text.trim()) {
          lines.push('   ' + new Array(b.level + 1).join('  ') + '- ' + b.text);
        }
      });
      if (slide.body.trim()) {
        slide.body.split('\n').forEach(function (line) {
          if (line.trim()) lines.push('   ' + line.trim());
        });
      }
      slide.elements.forEach(function (el) {
        if (el.type === 'text' && el.text.trim()) lines.push('   [文字] ' + el.text);
        if (el.type === 'chart') lines.push('   [圖表] ' + (el.chartTitle || '圖表'));
        if (el.type === 'image') lines.push('   [圖片] ' + (el.src || ''));
      });
      lines.push('');
    });
    return lines.join('\n');
  }

  function standaloneDeckHTML(deck) {
    var o = office();
    if (o && typeof o.slidesToHTML === 'function') {
      try {
        var out = o.slidesToHTML(clone(deck));
        if (typeof out === 'string' && out.indexOf('<') !== -1 &&
            out.length > 400) return out;
      } catch (e) { /* local builder below */ }
    }
    var theme = themeById(deck.theme);
    var slidesHTML = deck.slides.map(function (slide, i) {
      return '<section data-slide="' + i + '" data-transition="' +
        esc(slide.transition) + '" style="position:absolute;inset:0;display:' +
        (i === 0 ? 'flex' : 'none') + ';align-items:center;justify-content:center;">' +
        '<div data-scale style="transform-origin:center center;">' +
        buildSlideHTML(slide, theme, { showNumber: (i + 1) + ' / ' + deck.slides.length }) +
        '</div></section>';
    }).join('\n');
    var script = [
      'var idx=0,total=' + deck.slides.length + ';',
      'var secs=[].slice.call(document.querySelectorAll("[data-slide]"));',
      'function fit(){var s=Math.min(innerWidth/1280,innerHeight/720);',
      'document.querySelectorAll("[data-scale]").forEach(function(el){',
      'el.style.transform="scale("+s+")";});}',
      'function anim(el,kind){if(!el.animate||kind==="none")return;',
      'var k={fade:[{opacity:0},{opacity:1}],',
      'slide:[{transform:"translateX(70px)",opacity:0},{transform:"none",opacity:1}],',
      'zoom:[{transform:"scale(.88)",opacity:0},{transform:"scale(1)",opacity:1}],',
      'flip:[{transform:"perspective(1200px) rotateY(38deg)",opacity:0},',
      '{transform:"none",opacity:1}]}[kind]||[{opacity:0},{opacity:1}];',
      'el.animate(k,{duration:450,easing:"ease-out"});}',
      'function show(n){idx=Math.max(0,Math.min(total-1,n));',
      'secs.forEach(function(s,i){s.style.display=i===idx?"flex":"none";});',
      'anim(secs[idx],secs[idx].getAttribute("data-transition"));',
      'document.getElementById("counter").textContent=(idx+1)+" / "+total;',
      'document.getElementById("bar").style.width=((idx+1)/total*100)+"%";}',
      'addEventListener("resize",fit);fit();show(0);',
      'addEventListener("keydown",function(e){',
      'if(e.key==="ArrowRight"||e.key===" "||e.key==="PageDown")show(idx+1);',
      'else if(e.key==="ArrowLeft"||e.key==="PageUp")show(idx-1);',
      'else if(e.key==="Home")show(0);else if(e.key==="End")show(total-1);});',
      'document.getElementById("prev").onclick=function(){show(idx-1)};',
      'document.getElementById("next").onclick=function(){show(idx+1)};',
      'document.getElementById("stage").addEventListener("click",function(e){',
      'if(e.clientX>innerWidth/2)show(idx+1);else show(idx-1);});'
    ].join('\n');
    return '<!DOCTYPE html>\n<html lang="zh-Hant">\n<head>\n<meta charset="utf-8">\n' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">\n' +
      '<title>' + esc(deck.title || '未命名簡報') + '</title>\n</head>\n' +
      '<body style="margin:0;background:#0b0e14;color:#eee;' +
      'font-family:\'Noto Sans TC\',\'PingFang TC\',\'Microsoft JhengHei\',sans-serif;' +
      'overflow:hidden;">\n' +
      '<div id="stage" style="position:fixed;inset:0;">' + slidesHTML + '</div>\n' +
      '<div style="position:fixed;left:0;top:0;height:5px;background:rgba(255,255,255,.18);' +
      'width:100%;z-index:9;"><div id="bar" style="height:100%;width:0;background:' +
      esc(theme.accent) + ';transition:width .3s;"></div></div>\n' +
      '<div style="position:fixed;right:16px;bottom:14px;z-index:9;display:flex;' +
      'gap:8px;align-items:center;">' +
      '<span id="counter" style="font-size:14px;opacity:.85;"></span>' +
      '<button id="prev" style="padding:7px 14px;border-radius:8px;border:1px solid ' +
      'rgba(255,255,255,.35);background:rgba(20,24,34,.8);color:#eee;cursor:pointer;">' +
      '← 上一頁</button>' +
      '<button id="next" style="padding:7px 14px;border-radius:8px;border:1px solid ' +
      'rgba(255,255,255,.35);background:rgba(20,24,34,.8);color:#eee;cursor:pointer;">' +
      '下一頁 →</button></div>\n' +
      '<scr' + 'ipt>\n' + script + '\n</scr' + 'ipt>\n</body>\n</html>\n';
  }

  function handoutsHTML(deck, perPage) {
    var theme = themeById(deck.theme);
    var scale = perPage === 2 ? 0.52 : 0.42;
    var w = Math.round(SLIDE_W * scale);
    var hgt = Math.round(SLIDE_H * scale);
    var blocks = deck.slides.map(function (slide, i) {
      var notes = slide.notes.trim()
        ? '<div style="white-space:pre-wrap;font-size:14px;line-height:1.7;' +
          'color:#333;">' + esc(slide.notes) + '</div>'
        : '<div style="font-size:13px;color:#999;">（無講者備註）</div>' +
          '<div style="border-bottom:1px solid #ddd;height:26px;"></div>' +
          '<div style="border-bottom:1px solid #ddd;height:26px;"></div>' +
          '<div style="border-bottom:1px solid #ddd;height:26px;"></div>';
      return '<div style="display:flex;gap:22px;padding:20px 4px;' +
        'border-bottom:1px solid #e3e3e3;page-break-inside:avoid;">' +
        '<div style="flex:0 0 auto;">' +
        '<div style="width:' + w + 'px;height:' + hgt + 'px;overflow:hidden;' +
        'border:1px solid #ccc;border-radius:6px;">' +
        '<div style="transform:scale(' + scale + ');transform-origin:top left;">' +
        buildSlideHTML(slide, theme, { showNumber: String(i + 1) }) +
        '</div></div>' +
        '<div style="font-size:12px;color:#888;margin-top:6px;">投影片 ' +
        (i + 1) + ' / ' + deck.slides.length + '・' +
        esc(slide.title || '（無標題）') + '</div></div>' +
        '<div style="flex:1;min-width:0;">' +
        '<div style="font-size:13px;font-weight:700;color:#555;margin-bottom:8px;">' +
        '講者備註</div>' + notes + '</div></div>';
    }).join('\n');
    return '<!DOCTYPE html>\n<html lang="zh-Hant">\n<head>\n<meta charset="utf-8">\n' +
      '<title>' + esc(deck.title || '未命名簡報') + ' — 講義</title>\n</head>\n' +
      '<body style="margin:0;background:#fff;color:#222;' +
      'font-family:\'Noto Sans TC\',\'PingFang TC\',\'Microsoft JhengHei\',sans-serif;">\n' +
      '<div style="max-width:1060px;margin:0 auto;padding:28px 30px 48px;">' +
      '<h1 style="font-size:26px;margin:0 0 4px;">' + esc(deck.title || '未命名簡報') +
      '</h1><div style="font-size:13px;color:#888;margin-bottom:10px;">講義（投影片＋備註）・共 ' +
      deck.slides.length + ' 頁</div>' + blocks + '</div>\n</body>\n</html>\n';
  }

  /* ================================================================ */
  /* DOM helpers (browser only; guarded by registration below)         */
  /* ================================================================ */

  var UI = {
    toolbar: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' +
      'padding:7px 10px;border-bottom:1px solid rgba(128,128,128,.3);' +
      'background:rgba(128,128,128,.07);',
    statusbar: 'display:flex;align-items:center;gap:14px;flex-wrap:wrap;' +
      'padding:5px 12px;border-top:1px solid rgba(128,128,128,.3);' +
      'font-size:12px;background:rgba(128,128,128,.07);',
    input: 'padding:5px 8px;border:1px solid rgba(128,128,128,.45);' +
      'border-radius:7px;background:rgba(128,128,128,.12);color:inherit;' +
      'font-size:13px;box-sizing:border-box;',
    select: 'padding:5px 6px;border:1px solid rgba(128,128,128,.45);' +
      'border-radius:7px;background:rgba(128,128,128,.12);color:inherit;' +
      'font-size:13px;box-sizing:border-box;',
    label: 'font-size:12px;opacity:.75;display:block;margin:0 0 4px;',
    sectionTitle: 'font-size:12px;font-weight:700;letter-spacing:.06em;' +
      'opacity:.65;margin:14px 0 7px;',
    chip: 'display:inline-flex;align-items:center;gap:5px;padding:3px 9px;' +
      'border:1px solid rgba(128,128,128,.4);border-radius:999px;font-size:12px;'
  };

  function h(tag, style, text, parent) {
    var el = document.createElement(tag);
    if (style) el.style.cssText = style;
    if (text !== null && text !== undefined) el.textContent = text;
    if (parent) parent.appendChild(el);
    return el;
  }

  function btn(label, parent, onClick, title) {
    var b = h('button',
      'padding:5px 10px;border:1px solid rgba(128,128,128,.45);border-radius:8px;' +
      'background:rgba(128,128,128,.14);color:inherit;font-size:13px;cursor:pointer;' +
      'white-space:nowrap;line-height:1.35;', label, parent);
    if (title) b.title = title;
    b.addEventListener('mouseenter', function () {
      if (!b.disabled) b.style.background = 'rgba(128,128,128,.3)';
    });
    b.addEventListener('mouseleave', function () {
      b.style.background = b.dataset.active === '1'
        ? 'rgba(47,111,237,.4)' : 'rgba(128,128,128,.14)';
    });
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  function setBtnActive(b, active) {
    if (!b) return;
    b.dataset.active = active ? '1' : '';
    b.style.background = active ? 'rgba(47,111,237,.4)' : 'rgba(128,128,128,.14)';
    b.style.borderColor = active ? '#2f6fed' : 'rgba(128,128,128,.45)';
  }

  function setBtnEnabled(b, enabled) {
    if (!b) return;
    b.disabled = !enabled;
    b.style.opacity = enabled ? '1' : '.4';
    b.style.cursor = enabled ? 'pointer' : 'default';
  }

  function sep(parent) {
    return h('span',
      'width:1px;align-self:stretch;background:rgba(128,128,128,.35);margin:2px 2px;',
      null, parent);
  }

  function labeled(parent, labelText, control) {
    var wrap = h('div', 'margin-bottom:9px;', null, parent);
    h('label', UI.label, labelText, wrap);
    if (control) wrap.appendChild(control);
    return wrap;
  }

  function textInput(parent, value, placeholder, onInput) {
    var input = h('input', UI.input + 'width:100%;', null, parent);
    input.type = 'text';
    input.value = value || '';
    if (placeholder) input.placeholder = placeholder;
    if (onInput) input.addEventListener('input', function () { onInput(input.value); });
    input.addEventListener('keydown', function (e) { e.stopPropagation(); });
    return input;
  }

  function numberInput(parent, value, min, max, step, onChange) {
    var input = h('input', UI.input + 'width:100%;', null, parent);
    input.type = 'number';
    input.value = value;
    input.min = min;
    input.max = max;
    input.step = step || 1;
    input.addEventListener('change', function () {
      onChange(clamp(Number(input.value) || 0, min, max));
    });
    input.addEventListener('keydown', function (e) { e.stopPropagation(); });
    return input;
  }

  function rangeInput(parent, value, min, max, step, onInput) {
    var row = h('div', 'display:flex;align-items:center;gap:8px;', null, parent);
    var input = h('input', 'flex:1;min-width:0;', null, row);
    input.type = 'range';
    input.min = min; input.max = max; input.step = step || 1; input.value = value;
    var out = h('span', 'font-size:12px;min-width:44px;text-align:right;',
      String(value), row);
    input.addEventListener('input', function () {
      out.textContent = input.value;
      onInput(Number(input.value));
    });
    return input;
  }

  function colorInput(parent, value, onInput) {
    var row = h('div', 'display:flex;align-items:center;gap:7px;', null, parent);
    var picker = h('input',
      'width:42px;height:30px;padding:0;border:1px solid rgba(128,128,128,.5);' +
      'border-radius:7px;background:none;cursor:pointer;', null, row);
    picker.type = 'color';
    picker.value = parseHex(value) ? toHex(parseHex(value)) : '#2f6fed';
    var text = h('input', UI.input + 'flex:1;min-width:0;', null, row);
    text.type = 'text';
    text.value = value || '';
    text.placeholder = '#rrggbb 或 transparent';
    picker.addEventListener('input', function () {
      text.value = picker.value;
      onInput(picker.value);
    });
    text.addEventListener('change', function () {
      var v = text.value.trim();
      if (v === 'transparent' || isValidColor(v)) {
        if (parseHex(v)) picker.value = toHex(parseHex(v));
        onInput(v);
      } else {
        text.value = value || '';
        notify('顏色格式不正確', '請輸入 #rrggbb 或 transparent。', '🎨');
      }
    });
    text.addEventListener('keydown', function (e) { e.stopPropagation(); });
    return row;
  }

  function selectInput(parent, options, value, onChange) {
    var sel = h('select', UI.select + 'width:100%;', null, parent);
    options.forEach(function (opt) {
      var o = h('option', null, opt.name, sel);
      o.value = opt.id;
    });
    sel.value = value;
    sel.addEventListener('change', function () { onChange(sel.value); });
    return sel;
  }

  function checkboxRow(parent, labelText, checked, onChange) {
    var row = h('label',
      'display:flex;align-items:center;gap:7px;font-size:13px;cursor:pointer;' +
      'padding:3px 0;', null, parent);
    var box = h('input', null, null, row);
    box.type = 'checkbox';
    box.checked = !!checked;
    h('span', null, labelText, row);
    box.addEventListener('change', function () { onChange(box.checked); });
    return box;
  }

  /* Mount a non-editable scaled slide preview into a container.
     Returns the scale used. Container gets exact scaled size. */
  function mountPreview(container, slide, theme, targetW, opts) {
    opts = opts || {};
    var scale = targetW / SLIDE_W;
    container.innerHTML = '';
    container.style.width = targetW + 'px';
    container.style.height = Math.round(SLIDE_H * scale) + 'px';
    container.style.overflow = 'hidden';
    container.style.position = 'relative';
    container.style.flex = '0 0 auto';
    var inner = h('div',
      'transform:scale(' + scale + ');transform-origin:top left;' +
      'pointer-events:none;', null, container);
    inner.innerHTML = buildSlideHTML(slide, theme, opts);
    return scale;
  }

  function animateTransition(el, kind, direction) {
    if (!el || typeof el.animate !== 'function' || kind === 'none') return;
    var dir = direction === -1 ? -1 : 1;
    var frames = {
      fade: [{ opacity: 0 }, { opacity: 1 }],
      slide: [
        { transform: 'translateX(' + (90 * dir) + 'px)', opacity: 0 },
        { transform: 'translateX(0)', opacity: 1 }
      ],
      zoom: [
        { transform: 'scale(0.86)', opacity: 0 },
        { transform: 'scale(1)', opacity: 1 }
      ],
      flip: [
        { transform: 'perspective(1400px) rotateY(' + (42 * dir) + 'deg)', opacity: 0 },
        { transform: 'perspective(1400px) rotateY(0deg)', opacity: 1 }
      ]
    }[kind] || [{ opacity: 0 }, { opacity: 1 }];
    try {
      el.animate(frames, { duration: 420, easing: 'cubic-bezier(.22,.8,.3,1)' });
    } catch (e) { /* animation unsupported */ }
  }

  function requestFullscreen(el) {
    try {
      if (el && el.requestFullscreen) {
        var p = el.requestFullscreen();
        if (p && p.catch) p.catch(function () { /* overlay still works */ });
      }
    } catch (e) { /* ignore */ }
  }

  function exitFullscreen() {
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        var p = document.exitFullscreen();
        if (p && p.catch) p.catch(function () { /* ignore */ });
      }
    } catch (e) { /* ignore */ }
  }

  /* ================================================================ */
  /* App registration (guarded for headless load)                      */
  /* ================================================================ */

  if (typeof document === 'undefined' || !KOS.registerApp) {
    KOS.data.slides = {
      createDeck: createDeck,
      normalizeDeck: normalizeDeck,
      normalizeSlide: normalizeSlide,
      normalizeElement: normalizeElement,
      serializeDeck: serializeDeck,
      deserializeDeck: deserializeDeck,
      deckToMarkdown: deckToMarkdown,
      deckToOutline: deckToOutline,
      standaloneDeckHTML: standaloneDeckHTML,
      handoutsHTML: handoutsHTML,
      buildSlideHTML: buildSlideHTML,
      buildChartSVG: buildChartSVG,
      getThemes: getThemes,
      getLayouts: getLayouts,
      getTemplates: getTemplates,
      transitions: TRANSITIONS
    };
    return;
  }

  KOS.registerApp({
    id: 'data-slides',
    name: '簡報編輯器',
    icon: '📊',
    category: '辦公',
    width: 1120,
    height: 740,
    open: function (args, win) {
      args = args || {};
      var root = win && win.body ? win.body : document.createElement('div');
      root.innerHTML = '';
      root.style.cssText = 'position:relative;display:flex;flex-direction:column;' +
        'height:100%;min-height:0;overflow:hidden;box-sizing:border-box;';

      var prefs = storageGet(PREF_KEY, {}) || {};
      var S = {
        deck: createDeck('未命名簡報'),
        index: 0,
        selectedId: null,
        editingId: null,
        path: null,
        dirty: false,
        lastAutosave: 0,
        history: [],
        hIndex: -1,
        zoomFactor: 1,
        zoomFit: true,
        scale: 0.5,
        notesOpen: prefs.notesOpen !== false,
        inspectorOpen: prefs.inspectorOpen !== false,
        snap: prefs.snap !== false,
        showNumbers: prefs.showNumbers !== false,
        railOpen: true,
        findMatches: [],
        findPos: -1,
        closed: false
      };

      function slide() { return S.deck.slides[S.index]; }
      function theme() { return themeById(S.deck.theme); }
      function selectedElement() {
        if (!S.selectedId) return null;
        var found = null;
        slide().elements.forEach(function (el) {
          if (el.id === S.selectedId) found = el;
        });
        return found;
      }
      function savePrefs() {
        storageSet(PREF_KEY, {
          notesOpen: S.notesOpen, inspectorOpen: S.inspectorOpen,
          snap: S.snap, showNumbers: S.showNumbers
        });
      }

      /* ---------------- history / dirty / autosave ---------------- */

      var autosaveSoon = debounce(function () { autosaveDraft(); }, 900);
      var commitSoon = debounce(function () { commit(); }, 650);
      var railSoon = debounce(function () { renderRail(); renderStatus(); }, 500);

      function snapshot() { return JSON.stringify(S.deck); }

      function commit() {
        var snap = snapshot();
        if (S.history[S.hIndex] === snap) { updateUndoButtons(); return; }
        S.history = S.history.slice(0, S.hIndex + 1);
        S.history.push(snap);
        if (S.history.length > MAX_HISTORY) S.history.shift();
        S.hIndex = S.history.length - 1;
        S.deck.updatedAt = Date.now();
        markDirty();
        updateUndoButtons();
      }

      function resetHistory() {
        S.history = [snapshot()];
        S.hIndex = 0;
        updateUndoButtons();
      }

      function restoreSnapshot(json) {
        try {
          S.deck = normalizeDeck(JSON.parse(json));
        } catch (e) { return; }
        S.index = clamp(S.index, 0, S.deck.slides.length - 1);
        S.selectedId = null;
        S.editingId = null;
        markDirty();
        renderAll();
      }

      function undo() {
        commitSoon.flush();
        if (S.hIndex <= 0) return;
        S.hIndex -= 1;
        restoreSnapshot(S.history[S.hIndex]);
        updateUndoButtons();
      }

      function redo() {
        if (S.hIndex >= S.history.length - 1) return;
        S.hIndex += 1;
        restoreSnapshot(S.history[S.hIndex]);
        updateUndoButtons();
      }

      function markDirty() {
        S.dirty = true;
        autosaveSoon();
        renderStatus();
        updateWindowTitle();
      }

      function autosaveDraft() {
        var ok = storageSet(DRAFT_KEY, {
          deck: S.deck, path: S.path, index: S.index, savedAt: Date.now()
        });
        if (ok) S.lastAutosave = Date.now();
        renderStatus();
      }

      function updateWindowTitle() {
        if (win && typeof win.setTitle === 'function') {
          win.setTitle('📊 ' + (S.deck.title || '未命名簡報') +
            (S.dirty ? ' •' : '') + ' — 簡報編輯器');
        }
      }

      /* ---------------- skeleton ---------------- */

      var toolbar1 = h('div', UI.toolbar, null, root);
      var toolbar2 = h('div', UI.toolbar + 'padding-top:5px;padding-bottom:5px;', null, root);
      var findBar = h('div', UI.toolbar + 'display:none;background:rgba(47,111,237,.12);',
        null, root);
      var draftBar = h('div',
        'display:none;align-items:center;gap:8px;flex-wrap:wrap;padding:7px 12px;' +
        'background:rgba(255,180,84,.18);border-bottom:1px solid rgba(255,180,84,.5);' +
        'font-size:13px;', null, root);
      var mainRow = h('div',
        'flex:1;display:flex;min-height:0;min-width:0;', null, root);
      var rail = h('div',
        'flex:0 0 214px;display:flex;flex-direction:column;min-height:0;' +
        'border-right:1px solid rgba(128,128,128,.3);background:rgba(128,128,128,.05);',
        null, mainRow);
      var centerCol = h('div',
        'flex:1;display:flex;flex-direction:column;min-width:0;min-height:0;',
        null, mainRow);
      var stageViewport = h('div',
        'flex:1;overflow:auto;min-height:0;position:relative;' +
        'background:radial-gradient(circle at 50% 38%,rgba(128,128,128,.16),' +
        'rgba(128,128,128,.05) 70%);', null, centerCol);
      var stagePad = h('div',
        'min-width:100%;min-height:100%;display:flex;align-items:center;' +
        'justify-content:center;padding:22px;box-sizing:border-box;', null, stageViewport);
      var notesPane = h('div',
        'flex:0 0 auto;border-top:1px solid rgba(128,128,128,.3);' +
        'background:rgba(128,128,128,.05);padding:7px 12px 9px;', null, centerCol);
      var inspector = h('div',
        'flex:0 0 258px;overflow:auto;min-height:0;padding:4px 14px 18px;' +
        'border-left:1px solid rgba(128,128,128,.3);background:rgba(128,128,128,.04);' +
        'box-sizing:border-box;', null, mainRow);
      var statusBar = h('div', UI.statusbar, null, root);

      /* ---------------- toolbar 1: file / edit / play ---------------- */

      var fileBtn = btn('📁 檔案 ▾', toolbar1, function () {
        openMenu(fileBtn, [
          { label: '新增簡報', icon: '🆕', action: newDeck },
          { label: '從範本新增…', icon: '🧩', action: openTemplates },
          { label: '開啟 .kslides…', icon: '📂', action: openFileDialog },
          { sep: true },
          { label: '儲存', icon: '💾', hint: 'Ctrl+S', action: function () { saveDeck(false); } },
          { label: '另存新檔…', icon: '🗂️', action: function () { saveDeck(true); } },
          { sep: true },
          { label: '匯出 HTML 簡報…', icon: '🌐', action: function () { exportDeck('html'); } },
          { label: '匯出 Markdown…', icon: '📝', action: function () { exportDeck('md'); } },
          { label: '匯出大綱文字…', icon: '🧾', action: function () { exportDeck('outline'); } },
          { label: '列印講義（投影片＋備註）…', icon: '🖨️', action: openHandouts },
          { sep: true },
          { label: '清除自動儲存草稿', icon: '🧹', action: function () {
            storageRemove(DRAFT_KEY);
            notify('草稿已清除', '自動儲存的草稿已刪除。', '🧹');
          } }
        ]);
      }, '檔案選單');
      var undoBtn = btn('↩', toolbar1, undo, '復原 (Ctrl+Z)');
      var redoBtn = btn('↪', toolbar1, redo, '重做 (Ctrl+Y)');
      sep(toolbar1);
      var deckTitleInput = h('input',
        UI.input + 'width:210px;font-weight:700;', null, toolbar1);
      deckTitleInput.type = 'text';
      deckTitleInput.placeholder = '簡報標題';
      deckTitleInput.title = '簡報標題';
      deckTitleInput.addEventListener('input', function () {
        S.deck.title = deckTitleInput.value;
        if (S.index === 0 && slide().layout === 'title') {
          /* keep title slide in sync only while it still matches old flow */
        }
        commitSoon();
        railSoon();
        updateWindowTitle();
      });
      deckTitleInput.addEventListener('keydown', function (e) { e.stopPropagation(); });
      h('span', 'flex:1;', null, toolbar1);
      var findBtn = btn('🔍 尋找', toolbar1, toggleFind, '在整份簡報中尋找/取代 (Ctrl+F)');
      btn('🧾 大綱', toolbar1, openOutline, '檢視大綱');
      btn('🗂️ 排序', toolbar1, openSorter, '投影片排序檢視');
      btn('❔ 快捷鍵', toolbar1, openShortcuts, '鍵盤快捷鍵說明');
      sep(toolbar1);
      var presenterBtn = btn('🎤 演講者', toolbar1, function () { openPresenter(); },
        '演講者模式：目前頁、下一頁、備註與計時器');
      presenterBtn.style.background = 'rgba(23,163,152,.35)';
      var playBtn = btn('▶ 放映', toolbar1, function () { openSlideshow(S.index); },
        '全螢幕放映 (F5)');
      playBtn.style.background = '#2f6fed';
      playBtn.style.color = '#fff';
      playBtn.style.borderColor = '#2f6fed';
      playBtn.style.fontWeight = '700';

      /* ---------------- toolbar 2: insert / design / view ---------------- */

      btn('＋ 投影片', toolbar2, function () { addSlide(); }, '在目前頁之後新增 (Ctrl+M)');
      var layoutBtn = btn('▦ 版型 ▾', toolbar2, function () {
        openMenu(layoutBtn, getLayouts().map(function (layout) {
          return {
            label: layout.name, icon: layout.icon,
            checked: slide().layout === layout.id,
            action: function () { applyLayout(layout.id); }
          };
        }));
      }, '套用版型到目前投影片');
      var themeBtn = btn('🎨 主題', toolbar2, openThemes, '主題藝廊');
      var templateBtn = btn('🧩 範本', toolbar2, openTemplates, '範本藝廊');
      sep(toolbar2);
      var insertBtn = btn('➕ 插入 ▾', toolbar2, function () {
        var items = [
          { label: '文字方塊', icon: '🔤', action: function () { insertElement('text'); } }
        ];
        SHAPE_TYPES.forEach(function (shape) {
          items.push({
            label: shape.name, icon: shape.icon,
            action: function () { insertElement(shape.id); }
          });
        });
        items.push({ sep: true });
        items.push({ label: '圖片（網址）…', icon: '🖼️', action: insertImagePrompt });
        CHART_TYPES.forEach(function (chart) {
          items.push({
            label: chart.name, icon: chart.icon,
            action: function () { insertChart(chart.id); }
          });
        });
        openMenu(insertBtn, items);
      }, '插入文字、圖形、圖片或圖表');
      btn('🖼️ 背景', toolbar2, openBackground, '目前投影片背景顏色/圖片');
      var transitionSelect = h('select', UI.select, null, toolbar2);
      transitionSelect.title = '目前投影片的轉場效果';
      TRANSITIONS.forEach(function (t) {
        var o = h('option', null, t.icon + ' 轉場：' + t.name, transitionSelect);
        o.value = t.id;
      });
      transitionSelect.addEventListener('change', function () {
        slide().transition = transitionSelect.value;
        commit();
        renderRail();
        renderStatus();
        previewTransition();
      });
      btn('👁️ 預覽轉場', toolbar2, previewTransition, '在編輯區預覽轉場');
      sep(toolbar2);
      var notesBtn = btn('🗒️ 備註', toolbar2, function () {
        S.notesOpen = !S.notesOpen;
        savePrefs();
        applyPaneVisibility();
      }, '顯示/隱藏講者備註');
      var inspectorBtn = btn('🎛️ 屬性', toolbar2, function () {
        S.inspectorOpen = !S.inspectorOpen;
        savePrefs();
        applyPaneVisibility();
      }, '顯示/隱藏屬性面板');
      var snapBtn = btn('🧲 吸附', toolbar2, function () {
        S.snap = !S.snap;
        savePrefs();
        setBtnActive(snapBtn, S.snap);
      }, '拖曳元素時吸附格線與中心線');
      var numbersBtn = btn('🔢 頁碼', toolbar2, function () {
        S.showNumbers = !S.showNumbers;
        savePrefs();
        setBtnActive(numbersBtn, S.showNumbers);
        renderStage();
      }, '在投影片上顯示頁碼');
      h('span', 'flex:1;', null, toolbar2);
      btn('－', toolbar2, function () { setZoom(S.zoomFactor / 1.2); }, '縮小');
      var zoomLabel = h('span',
        'font-size:12px;min-width:74px;text-align:center;', '符合視窗', toolbar2);
      btn('＋', toolbar2, function () { setZoom(S.zoomFactor * 1.2); }, '放大');
      btn('⛶ 符合', toolbar2, function () {
        S.zoomFit = true;
        S.zoomFactor = 1;
        renderStage();
      }, '縮放至符合視窗');

      function updateUndoButtons() {
        setBtnEnabled(undoBtn, S.hIndex > 0);
        setBtnEnabled(redoBtn, S.hIndex < S.history.length - 1);
      }

      function applyPaneVisibility() {
        notesPane.style.display = S.notesOpen ? '' : 'none';
        inspector.style.display = S.inspectorOpen ? '' : 'none';
        rail.style.display = S.railOpen ? 'flex' : 'none';
        setBtnActive(notesBtn, S.notesOpen);
        setBtnActive(inspectorBtn, S.inspectorOpen);
        setBtnActive(snapBtn, S.snap);
        setBtnActive(numbersBtn, S.showNumbers);
        renderStage();
      }

      function setZoom(factor) {
        S.zoomFit = false;
        S.zoomFactor = clamp(factor, 0.25, 4);
        renderStage();
      }

      /* ---------------- find bar ---------------- */

      h('span', 'font-size:13px;font-weight:700;', '🔍 尋找', findBar);
      var findInput = h('input', UI.input + 'width:190px;', null, findBar);
      findInput.placeholder = '輸入關鍵字…';
      var findCount = h('span', 'font-size:12px;min-width:86px;opacity:.8;', '', findBar);
      btn('⬆ 上一個', findBar, function () { jumpFind(-1); });
      btn('⬇ 下一個', findBar, function () { jumpFind(1); });
      sep(findBar);
      var replaceInput = h('input', UI.input + 'width:170px;', null, findBar);
      replaceInput.placeholder = '取代為…';
      btn('全部取代', findBar, replaceAll);
      h('span', 'flex:1;', null, findBar);
      btn('✕', findBar, toggleFind, '關閉尋找列');
      [findInput, replaceInput].forEach(function (input) {
        input.addEventListener('keydown', function (e) {
          e.stopPropagation();
          if (e.key === 'Enter' && input === findInput) jumpFind(1);
          if (e.key === 'Escape') toggleFind();
        });
      });
      findInput.addEventListener('input', function () { runFind(false); });

      function toggleFind() {
        var open = findBar.style.display === 'none';
        findBar.style.display = open ? 'flex' : 'none';
        setBtnActive(findBtn, open);
        if (open) {
          setTimeout(function () { findInput.focus(); findInput.select(); }, 0);
          runFind(false);
        }
      }

      function runFind(jump) {
        var q = findInput.value.trim().toLowerCase();
        S.findMatches = [];
        S.findPos = -1;
        if (q) {
          S.deck.slides.forEach(function (s, i) {
            var fields = [s.title, s.subtitle, s.body, s.notes];
            s.bullets.forEach(function (b) { fields.push(b.text); });
            var hit = fields.some(function (f) {
              return f && f.toLowerCase().indexOf(q) !== -1;
            });
            var elHit = null;
            s.elements.forEach(function (el) {
              if ((el.text && el.text.toLowerCase().indexOf(q) !== -1) ||
                  (el.chartTitle && el.chartTitle.toLowerCase().indexOf(q) !== -1)) {
                elHit = el.id;
              }
            });
            if (hit || elHit) S.findMatches.push({ index: i, elementId: elHit });
          });
        }
        findCount.textContent = q
          ? (S.findMatches.length
            ? '共 ' + S.findMatches.length + ' 頁符合'
            : '找不到符合內容')
          : '';
        if (jump && S.findMatches.length) jumpFind(1);
      }

      function jumpFind(dir) {
        if (!S.findMatches.length) { runFind(false); }
        if (!S.findMatches.length) return;
        S.findPos = (S.findPos + dir + S.findMatches.length) % S.findMatches.length;
        var match = S.findMatches[S.findPos];
        selectSlide(match.index, match.elementId);
        findCount.textContent = '第 ' + (S.findPos + 1) + ' / ' +
          S.findMatches.length + ' 頁（投影片 ' + (match.index + 1) + '）';
      }

      function replaceAll() {
        var q = findInput.value;
        if (!q) return;
        var replacement = replaceInput.value;
        var count = 0;
        function sub(text) {
          if (!text) return text;
          var parts = text.split(q);
          count += parts.length - 1;
          return parts.join(replacement);
        }
        S.deck.slides.forEach(function (s) {
          s.title = sub(s.title);
          s.subtitle = sub(s.subtitle);
          s.body = sub(s.body);
          s.notes = sub(s.notes);
          s.bullets.forEach(function (b) { b.text = sub(b.text); });
          s.elements.forEach(function (el) {
            el.text = sub(el.text);
            el.chartTitle = sub(el.chartTitle);
          });
        });
        if (count) {
          commit();
          renderAll();
          runFind(false);
          notify('取代完成', '共取代 ' + count + ' 處。', '🔍');
        } else {
          notify('沒有可取代的內容', '找不到「' + q + '」。', '🔍');
        }
      }

      /* ---------------- notes pane ---------------- */

      var notesHead = h('div',
        'display:flex;align-items:center;gap:8px;margin-bottom:5px;', null, notesPane);
      h('strong', 'font-size:12px;letter-spacing:.05em;opacity:.75;',
        '🗒️ 講者備註', notesHead);
      var notesStats = h('span', 'font-size:12px;opacity:.65;', '', notesHead);
      h('span', 'flex:1;', null, notesHead);
      btn('插入時間戳記', notesHead, function () {
        var stamp = '[' + fmtClock(0) + ' 預計講到這裡] ';
        notesArea.value = stamp + notesArea.value;
        slide().notes = notesArea.value;
        commitSoon();
        renderNotesStats();
      }, '在備註開頭加上時間提示');
      var notesArea = h('textarea',
        UI.input + 'width:100%;height:62px;resize:vertical;line-height:1.55;',
        null, notesPane);
      notesArea.placeholder = '寫下這一頁要講的重點、提醒或備用資料…（演講者模式會顯示）';
      notesArea.addEventListener('input', function () {
        slide().notes = notesArea.value;
        commitSoon();
        renderNotesStats();
      });
      notesArea.addEventListener('keydown', function (e) { e.stopPropagation(); });

      function renderNotesStats() {
        var words = wordCount(notesArea.value);
        var minutes = words / 220;
        notesStats.textContent = words + ' 字・預估講述 ' +
          (words === 0 ? '0 秒' : (minutes < 1
            ? Math.max(5, Math.round(minutes * 60)) + ' 秒'
            : minutes.toFixed(1) + ' 分鐘'));
      }

      function syncNotes() {
        if (document.activeElement !== notesArea) {
          notesArea.value = slide().notes || '';
        }
        renderNotesStats();
      }

      /* ---------------- thumbnail rail ---------------- */

      var railHead = h('div',
        'display:flex;align-items:center;gap:6px;padding:8px 10px;' +
        'border-bottom:1px solid rgba(128,128,128,.25);', null, rail);
      var railTitle = h('strong', 'font-size:12px;letter-spacing:.05em;opacity:.75;',
        '投影片', railHead);
      h('span', 'flex:1;', null, railHead);
      btn('＋', railHead, function () { addSlide(); }, '新增投影片');
      var railList = h('div',
        'flex:1;overflow:auto;padding:10px;min-height:0;', null, rail);
      var railFoot = h('div',
        'padding:8px 10px;border-top:1px solid rgba(128,128,128,.25);' +
        'display:flex;gap:6px;', null, rail);
      btn('＋ 新增', railFoot, function () { addSlide(); });
      var railLayoutBtn = btn('▦ 選版型新增', railFoot, function () {
        openMenu(railLayoutBtn, getLayouts().map(function (layout) {
          return {
            label: layout.name, icon: layout.icon,
            action: function () { addSlide(layout.id); }
          };
        }));
      });

      function transitionName(id) {
        var found = TRANSITIONS.filter(function (t) { return t.id === id; })[0];
        return found ? found.name : id;
      }

      function renderRail() {
        railTitle.textContent = '投影片（' + S.deck.slides.length + '）';
        railList.innerHTML = '';
        var th = theme();
        S.deck.slides.forEach(function (s, i) {
          var card = h('div',
            'margin-bottom:12px;padding:7px;border-radius:10px;cursor:pointer;' +
            'border:2px solid ' + (i === S.index ? '#2f6fed' : 'rgba(128,128,128,.3)') +
            ';background:' + (i === S.index
              ? 'rgba(47,111,237,.14)' : 'rgba(128,128,128,.06)') + ';',
            null, railList);
          card.draggable = true;
          card.title = '點選切換・拖曳排序・右鍵選單';
          var topRow = h('div',
            'display:flex;align-items:center;gap:6px;margin-bottom:5px;' +
            'font-size:11px;opacity:.85;', null, card);
          h('strong', null, String(i + 1), topRow);
          h('span', 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;' +
            'white-space:nowrap;', s.title || '（無標題）', topRow);
          if (s.transition && s.transition !== 'none') {
            h('span', null, '✨', topRow).title = '轉場：' + transitionName(s.transition);
          }
          if (s.notes.trim()) h('span', null, '🗒️', topRow).title = '有講者備註';
          var preview = h('div',
            'border-radius:6px;box-shadow:0 3px 10px rgba(0,0,0,.3);', null, card);
          mountPreview(preview, s, th, 172, {});
          var actions = h('div',
            'display:flex;gap:3px;margin-top:6px;justify-content:flex-end;',
            null, card);
          function mini(label, title, fn) {
            var b = btn(label, actions, function (e) {
              e.stopPropagation();
              fn();
            }, title);
            b.style.padding = '1px 6px';
            b.style.fontSize = '11px';
            return b;
          }
          mini('⬆', '上移', function () { moveSlide(i, i - 1); });
          mini('⬇', '下移', function () { moveSlide(i, i + 1); });
          mini('⧉', '複製投影片', function () { duplicateSlide(i); });
          mini('🗑️', '刪除投影片', function () { deleteSlide(i); });

          card.addEventListener('click', function () { selectSlide(i); });
          card.addEventListener('contextmenu', function (e) {
            e.preventDefault();
            selectSlide(i);
            openMenuAt(e.clientX, e.clientY, slideMenuItems(i));
          });
          card.addEventListener('dragstart', function (e) {
            try {
              e.dataTransfer.setData('text/plain', String(i));
              e.dataTransfer.effectAllowed = 'move';
            } catch (err) { /* ignore */ }
            card.style.opacity = '.45';
          });
          card.addEventListener('dragend', function () { card.style.opacity = '1'; });
          card.addEventListener('dragover', function (e) {
            e.preventDefault();
            card.style.borderColor = '#ffb454';
          });
          card.addEventListener('dragleave', function () {
            card.style.borderColor = i === S.index ? '#2f6fed' : 'rgba(128,128,128,.3)';
          });
          card.addEventListener('drop', function (e) {
            e.preventDefault();
            var from = NaN;
            try { from = parseInt(e.dataTransfer.getData('text/plain'), 10); }
            catch (err) { /* ignore */ }
            if (isFinite(from) && from !== i) moveSlide(from, i);
          });
          if (i === S.index) {
            setTimeout(function () {
              try { card.scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ }
            }, 0);
          }
        });
      }

      function slideMenuItems(i) {
        return [
          { label: '新增投影片（在此之後）', icon: '＋', action: function () {
            S.index = i; addSlide();
          } },
          { label: '複製投影片', icon: '⧉', action: function () { duplicateSlide(i); } },
          { label: '上移', icon: '⬆', action: function () { moveSlide(i, i - 1); } },
          { label: '下移', icon: '⬇', action: function () { moveSlide(i, i + 1); } },
          { sep: true },
          { label: '從此頁放映', icon: '▶', action: function () { openSlideshow(i); } },
          { label: '演講者模式（此頁）', icon: '🎤', action: function () {
            S.index = i; renderAll(); openPresenter();
          } },
          { sep: true },
          { label: '刪除投影片', icon: '🗑️', danger: true,
            action: function () { deleteSlide(i); } }
        ];
      }

      /* ---------------- slide operations ---------------- */

      function selectSlide(i, elementId) {
        S.index = clamp(i, 0, S.deck.slides.length - 1);
        S.selectedId = elementId || null;
        S.editingId = null;
        renderAll();
      }

      function addSlide(layoutId) {
        var viaOffice = trySlideOp('addSlide', S.deck, S.index);
        if (viaOffice && viaOffice.slides.length === S.deck.slides.length + 1 &&
            !layoutId) {
          S.deck = viaOffice;
          S.index += 1;
        } else {
          var s = makeSlide(layoutId || 'title-content');
          s.transition = slide() ? slide().transition : 'fade';
          S.deck.slides.splice(S.index + 1, 0, s);
          S.index += 1;
        }
        S.selectedId = null;
        commit();
        renderAll();
        focusField('title');
      }

      function duplicateSlide(i) {
        var copy = clone(S.deck.slides[i]);
        copy.id = uid('slide');
        copy.elements.forEach(function (el) { el.id = uid('el'); });
        if (copy.title) copy.title += '（副本）';
        S.deck.slides.splice(i + 1, 0, copy);
        S.index = i + 1;
        S.selectedId = null;
        commit();
        renderAll();
      }

      function deleteSlide(i) {
        if (S.deck.slides.length <= 1) {
          notify('無法刪除', '簡報至少需要保留一張投影片。', '⚠️');
          return;
        }
        var removed = S.deck.slides.splice(i, 1)[0];
        S.index = clamp(S.index, 0, S.deck.slides.length - 1);
        S.selectedId = null;
        commit();
        renderAll();
        notify('已刪除投影片', '「' + (removed.title || '無標題') +
          '」已刪除，可用 Ctrl+Z 復原。', '🗑️');
      }

      function moveSlide(from, to) {
        to = clamp(to, 0, S.deck.slides.length - 1);
        if (from === to || from < 0 || from >= S.deck.slides.length) return;
        var moved = S.deck.slides.splice(from, 1)[0];
        S.deck.slides.splice(to, 0, moved);
        S.index = to;
        commit();
        renderAll();
      }

      function applyLayout(layoutId) {
        var s = slide();
        s.layout = layoutId;
        if (layoutId === 'title-body' && !s.body && s.bullets.length) {
          s.body = s.bullets.map(function (b) { return b.text; }).join('\n');
        }
        if ((layoutId === 'title-content' || layoutId === 'two-column' ||
             layoutId === 'image-right') && !s.bullets.length && s.body) {
          s.bullets = s.body.split('\n').filter(Boolean).map(function (line) {
            return { text: line, level: 0 };
          });
        }
        if (!s.bullets.length && layoutId !== 'blank' && layoutId !== 'title' &&
            layoutId !== 'section' && layoutId !== 'quote' &&
            layoutId !== 'big-number' && layoutId !== 'title-body') {
          s.bullets = [{ text: '第一個重點', level: 0 }];
        }
        commit();
        renderAll();
      }

      function applyTheme(themeId) {
        S.deck.theme = themeId;
        commit();
        renderAll();
        notify('主題已套用', themeById(themeId).name, '🎨');
      }

      /* ---------------- stage rendering + editing ---------------- */

      var stageWrap = null;
      var stageInner = null;
      var guideV = null;
      var guideH = null;

      function computeScale() {
        var vw = stageViewport.clientWidth || 760;
        var vh = stageViewport.clientHeight || 460;
        var fit = Math.min((vw - 48) / SLIDE_W, (vh - 48) / SLIDE_H);
        fit = clamp(fit, 0.08, 2.5);
        S.scale = S.zoomFit ? fit : fit * S.zoomFactor;
        zoomLabel.textContent = S.zoomFit
          ? '符合視窗 ' + Math.round(S.scale * 100) + '%'
          : Math.round(S.scale * 100) + '%';
        return S.scale;
      }

      function renderStage() {
        var scale = computeScale();
        stagePad.innerHTML = '';
        stageWrap = h('div',
          'position:relative;flex:0 0 auto;width:' + Math.round(SLIDE_W * scale) +
          'px;height:' + Math.round(SLIDE_H * scale) + 'px;' +
          'box-shadow:0 18px 50px rgba(0,0,0,.45);border-radius:6px;overflow:hidden;' +
          'background:#000;', null, stagePad);
        stageInner = h('div',
          'transform:scale(' + scale + ');transform-origin:top left;' +
          'width:' + SLIDE_W + 'px;height:' + SLIDE_H + 'px;', null, stageWrap);
        stageInner.innerHTML = buildSlideHTML(slide(), theme(), {
          editable: true,
          interactive: true,
          selectedId: S.selectedId,
          showNumber: S.showNumbers
            ? (S.index + 1) + ' / ' + S.deck.slides.length : ''
        });
        guideV = h('div',
          'position:absolute;top:0;bottom:0;width:1px;background:#ff4d8d;' +
          'display:none;pointer-events:none;z-index:8;', null, stageWrap);
        guideH = h('div',
          'position:absolute;left:0;right:0;height:1px;background:#ff4d8d;' +
          'display:none;pointer-events:none;z-index:8;', null, stageWrap);
        wireStageEditing();
      }

      function plainPaste(el) {
        el.addEventListener('paste', function (e) {
          e.preventDefault();
          var text = '';
          try {
            text = (e.clipboardData || window.clipboardData).getData('text/plain');
          } catch (err) { /* ignore */ }
          if (text) {
            try { document.execCommand('insertText', false, text); }
            catch (err2) { el.textContent += text; }
          }
        });
      }

      function caretToEnd(el) {
        try {
          el.focus();
          var range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
          var sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        } catch (e) { try { el.focus(); } catch (e2) { /* ignore */ } }
      }

      function focusField(field) {
        setTimeout(function () {
          var el = stageInner &&
            stageInner.querySelector('[data-field="' + field + '"]');
          if (el) {
            if (!slide()[field]) el.textContent = '';
            caretToEnd(el);
          }
        }, 30);
      }

      function focusBullet(i) {
        setTimeout(function () {
          var el = stageInner &&
            stageInner.querySelector('[data-bullet-text="' + i + '"]');
          if (el) {
            if (!slide().bullets[i] || !slide().bullets[i].text) el.textContent = '';
            caretToEnd(el);
          }
        }, 30);
      }

      function wireStageEditing() {
        var s = slide();
        /* Standard fields. */
        stageInner.querySelectorAll('[data-field]').forEach(function (el) {
          var field = el.getAttribute('data-field');
          plainPaste(el);
          el.addEventListener('focus', function () {
            if (!s[field]) el.textContent = '';
            S.selectedId = null;
            renderInspector();
          });
          el.addEventListener('input', function () {
            s[field] = el.innerText.replace(/\u00a0/g, ' ').replace(/\n+$/, '');
            if (field === 'title' && S.index === 0) {
              S.deck.title = s[field] || S.deck.title;
              if (document.activeElement !== deckTitleInput) {
                deckTitleInput.value = S.deck.title;
              }
            }
            commitSoon();
            railSoon();
          });
          el.addEventListener('keydown', function (e) {
            e.stopPropagation();
            if (e.key === 'Enter' && field !== 'body') {
              e.preventDefault();
              el.blur();
            }
            if (e.key === 'Escape') el.blur();
          });
          el.addEventListener('blur', function () {
            commitSoon.flush();
            renderStage();
            renderRail();
          });
        });

        /* Bullets. */
        stageInner.querySelectorAll('[data-bullet-text]').forEach(function (el) {
          var i = parseInt(el.getAttribute('data-bullet-text'), 10);
          plainPaste(el);
          el.addEventListener('focus', function () {
            if (s.bullets[i] && !s.bullets[i].text) el.textContent = '';
          });
          el.addEventListener('input', function () {
            if (!s.bullets[i]) s.bullets[i] = { text: '', level: 0 };
            s.bullets[i].text = el.innerText.replace(/\u00a0/g, ' ')
              .replace(/\n/g, ' ');
            commitSoon();
            railSoon();
          });
          el.addEventListener('keydown', function (e) {
            e.stopPropagation();
            if (e.key === 'Tab') {
              e.preventDefault();
              if (!s.bullets[i]) return;
              s.bullets[i].level = clamp(
                s.bullets[i].level + (e.shiftKey ? -1 : 1), 0, MAX_BULLET_LEVEL);
              commit();
              renderStage();
              renderRail();
              focusBullet(i);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              var level = s.bullets[i] ? s.bullets[i].level : 0;
              s.bullets.splice(i + 1, 0, { text: '', level: level });
              commit();
              renderStage();
              renderRail();
              focusBullet(i + 1);
            } else if (e.key === 'Backspace' &&
                (!s.bullets[i] || !s.bullets[i].text) && s.bullets.length > 1) {
              e.preventDefault();
              s.bullets.splice(i, 1);
              commit();
              renderStage();
              renderRail();
              focusBullet(Math.max(0, i - 1));
            } else if (e.key === 'ArrowDown' && i < s.bullets.length - 1) {
              e.preventDefault();
              focusBullet(i + 1);
            } else if (e.key === 'ArrowUp' && i > 0) {
              e.preventDefault();
              focusBullet(i - 1);
            } else if (e.key === 'Escape') {
              el.blur();
            }
          });
          el.addEventListener('blur', function () {
            commitSoon.flush();
          });
        });

        /* Elements: select / drag / resize / rotate / inline text. */
        stageInner.querySelectorAll('[data-element-id]').forEach(function (node) {
          var id = node.getAttribute('data-element-id');
          var el = null;
          s.elements.forEach(function (item) { if (item.id === id) el = item; });
          if (!el) return;
          var textNode = node.querySelector('[data-element-text]');
          if (textNode) {
            plainPaste(textNode);
            textNode.addEventListener('input', function () {
              el.text = textNode.innerText.replace(/\u00a0/g, ' ');
              commitSoon();
              railSoon();
            });
            textNode.addEventListener('keydown', function (e) {
              e.stopPropagation();
              if (e.key === 'Escape') textNode.blur();
            });
            textNode.addEventListener('blur', function () {
              S.editingId = null;
              commitSoon.flush();
              renderStage();
              renderRail();
              renderInspector();
            });
          }
          node.addEventListener('dblclick', function (e) {
            e.preventDefault();
            if (el.type === 'chart') { openChartEditor(el); return; }
            if (el.type === 'image') { changeImagePrompt(el); return; }
            if (el.type === 'text') {
              S.editingId = el.id;
              S.selectedId = el.id;
              renderStage();
              setTimeout(function () {
                var t = stageInner.querySelector(
                  '[data-element-text="' + el.id + '"]');
                if (t) caretToEnd(t);
              }, 30);
            }
          });
          node.addEventListener('pointerdown', function (e) {
            if (S.editingId === el.id) return;
            var resize = e.target.closest &&
              e.target.closest('[data-resize-handle]');
            var rotate = e.target.closest &&
              e.target.closest('[data-rotate-handle]');
            e.preventDefault();
            e.stopPropagation();
            if (S.selectedId !== el.id) {
              S.selectedId = el.id;
              renderStage();
              renderInspector();
              node = stageInner.querySelector(
                '[data-element-id="' + el.id + '"]') || node;
            }
            if (el.locked) {
              notify('元素已鎖定', '在右側屬性面板取消鎖定後才能移動。', '🔒');
              return;
            }
            startElementDrag(e, el, node,
              resize ? 'resize' : (rotate ? 'rotate' : 'move'));
          });
        });

        /* Click empty slide area: deselect. */
        stageWrap.addEventListener('pointerdown', function (e) {
          if (e.target === stageWrap || e.target === stageInner ||
              (e.target.getAttribute &&
               e.target.getAttribute('data-slide-root'))) {
            if (S.selectedId) {
              S.selectedId = null;
              S.editingId = null;
              renderStage();
              renderInspector();
            }
          }
        });
      }

      function startElementDrag(e, el, node, mode) {
        var scale = S.scale || 0.5;
        var startX = e.clientX;
        var startY = e.clientY;
        var orig = { x: el.x, y: el.y, w: el.w, h: el.h, rotation: el.rotation };
        var centerClient = null;
        if (mode === 'rotate' && stageWrap) {
          var rect = stageWrap.getBoundingClientRect();
          centerClient = {
            x: rect.left + (el.x + el.w / 2) * scale,
            y: rect.top + (el.y + el.h / 2) * scale
          };
        }
        var moved = false;
        function onMove(ev) {
          var dx = (ev.clientX - startX) / scale;
          var dy = (ev.clientY - startY) / scale;
          if (Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) > 2) {
            moved = true;
          }
          if (mode === 'move') {
            el.x = orig.x + dx;
            el.y = orig.y + dy;
            if (S.snap) {
              el.x = Math.round(el.x / 10) * 10;
              el.y = Math.round(el.y / 10) * 10;
              var cx = el.x + el.w / 2;
              var cy = el.y + el.h / 2;
              var showV = Math.abs(cx - SLIDE_W / 2) < 9;
              var showH = Math.abs(cy - SLIDE_H / 2) < 9;
              if (showV) el.x = SLIDE_W / 2 - el.w / 2;
              if (showH) el.y = SLIDE_H / 2 - el.h / 2;
              if (guideV) {
                guideV.style.display = showV ? '' : 'none';
                guideV.style.left = (SLIDE_W / 2 * scale) + 'px';
              }
              if (guideH) {
                guideH.style.display = showH ? '' : 'none';
                guideH.style.top = (SLIDE_H / 2 * scale) + 'px';
              }
            }
            el.x = clamp(el.x, -el.w + 40, SLIDE_W - 40);
            el.y = clamp(el.y, -el.h + 30, SLIDE_H - 30);
          } else if (mode === 'resize') {
            el.w = clamp(orig.w + dx, 30, SLIDE_W);
            el.h = clamp(orig.h + dy, 20, SLIDE_H);
            if (ev.shiftKey) {
              var ratio = orig.h / Math.max(1, orig.w);
              el.h = clamp(el.w * ratio, 20, SLIDE_H);
            }
            if (S.snap) {
              el.w = Math.round(el.w / 10) * 10;
              el.h = Math.round(el.h / 10) * 10;
            }
          } else if (mode === 'rotate' && centerClient) {
            var angle = Math.atan2(ev.clientY - centerClient.y,
              ev.clientX - centerClient.x) * 180 / Math.PI + 90;
            if (S.snap) angle = Math.round(angle / 15) * 15;
            el.rotation = Math.round(((angle + 540) % 360) - 180);
          }
          if (node) {
            node.style.left = el.x + 'px';
            node.style.top = el.y + 'px';
            node.style.width = el.w + 'px';
            node.style.height = el.h + 'px';
            node.style.transform = 'rotate(' + el.rotation + 'deg)';
            if (el.type === 'chart') {
              var chartBox = node.querySelector('div');
              if (chartBox) chartBox.innerHTML = buildChartSVG(el, theme());
            }
          }
        }
        function onUp() {
          document.removeEventListener('pointermove', onMove);
          document.removeEventListener('pointerup', onUp);
          if (guideV) guideV.style.display = 'none';
          if (guideH) guideH.style.display = 'none';
          if (moved) {
            commit();
            renderStage();
            renderRail();
            renderInspector();
            renderStatus();
          }
        }
        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', onUp);
      }

      function previewTransition() {
        if (!stageWrap) return;
        animateTransition(stageWrap, slide().transition, 1);
        if (slide().transition === 'none') {
          notify('轉場預覽', '目前投影片沒有轉場效果。', '✨');
        }
      }

      /* ---------------- element operations ---------------- */

      function insertElement(type, extra) {
        var el = makeElement(type, theme());
        if (extra) Object.keys(extra).forEach(function (k) { el[k] = extra[k]; });
        /* Cascade so repeated inserts do not stack exactly. */
        var n = slide().elements.length % 5;
        el.x = clamp(el.x + n * 28, 0, SLIDE_W - 80);
        el.y = clamp(el.y + n * 22, 0, SLIDE_H - 60);
        slide().elements.push(el);
        S.selectedId = el.id;
        commit();
        renderAll();
        return el;
      }

      function insertChart(chartType) {
        var el = insertElement('chart', { chartType: chartType || 'bar' });
        openChartEditor(el);
      }

      function insertImagePrompt() {
        promptModal('插入圖片', '圖片網址（https://…）', '', function (url) {
          if (!url.trim()) return;
          insertElement('image', { src: url.trim() });
        }, '貼上圖片 URL；圖片會即時載入顯示');
      }

      function changeImagePrompt(el) {
        promptModal('更換圖片', '圖片網址（https://…）', el.src, function (url) {
          el.src = url.trim();
          commit();
          renderAll();
        }, '留空可移除圖片內容');
      }

      function deleteSelectedElement() {
        var el = selectedElement();
        if (!el) return;
        slide().elements = slide().elements.filter(function (item) {
          return item.id !== el.id;
        });
        S.selectedId = null;
        S.editingId = null;
        commit();
        renderAll();
      }

      function duplicateSelectedElement() {
        var el = selectedElement();
        if (!el) return;
        var copy = clone(el);
        copy.id = uid('el');
        copy.x = clamp(copy.x + 36, 0, SLIDE_W - 60);
        copy.y = clamp(copy.y + 30, 0, SLIDE_H - 40);
        slide().elements.push(copy);
        S.selectedId = copy.id;
        commit();
        renderAll();
      }

      function reorderElement(dir) {
        var el = selectedElement();
        if (!el) return;
        var list = slide().elements;
        var i = list.indexOf(el);
        var j = dir === 'front' ? list.length - 1 :
          (dir === 'back' ? 0 : clamp(i + dir, 0, list.length - 1));
        if (i === j) return;
        list.splice(i, 1);
        list.splice(j, 0, el);
        commit();
        renderStage();
        renderRail();
        renderInspector();
      }

      function alignElement(where) {
        var el = selectedElement();
        if (!el) return;
        if (where === 'left') el.x = 48;
        if (where === 'centerX') el.x = (SLIDE_W - el.w) / 2;
        if (where === 'right') el.x = SLIDE_W - el.w - 48;
        if (where === 'top') el.y = 42;
        if (where === 'centerY') el.y = (SLIDE_H - el.h) / 2;
        if (where === 'bottom') el.y = SLIDE_H - el.h - 42;
        commit();
        renderStage();
        renderRail();
        renderInspector();
      }

      function elementTypeName(el) {
        if (el.type === 'text') return '🔤 文字方塊';
        if (el.type === 'image') return '🖼️ 圖片';
        if (el.type === 'chart') return '📊 圖表';
        var shape = SHAPE_TYPES.filter(function (s) { return s.id === el.type; })[0];
        return shape ? shape.icon + ' ' + shape.name : el.type;
      }

      /* ---------------- inspector ---------------- */

      function renderInspector() {
        inspector.innerHTML = '';
        var s = slide();
        var el = selectedElement();

        h('div', UI.sectionTitle, '簡報', inspector);
        var deckTitleBox = h('div', null, null, inspector);
        labeled(deckTitleBox, '簡報標題',
          textInput(deckTitleBox, S.deck.title, '未命名簡報', function (v) {
            S.deck.title = v;
            deckTitleInput.value = v;
            commitSoon();
            updateWindowTitle();
          }));
        var authorBox = h('div', null, null, inspector);
        labeled(authorBox, '作者',
          textInput(authorBox, S.deck.author, '報告人姓名', function (v) {
            S.deck.author = v;
            commitSoon();
          }));
        var themeRow = h('div',
          'display:flex;align-items:center;gap:8px;margin-bottom:4px;',
          null, inspector);
        var th = theme();
        var swatches = h('span', 'display:inline-flex;gap:3px;', null, themeRow);
        [th.bg, th.accent, th.accent2, th.text].forEach(function (c) {
          h('span',
            'width:16px;height:16px;border-radius:5px;background:' + c +
            ';border:1px solid rgba(128,128,128,.5);display:inline-block;',
            null, swatches);
        });
        h('span', 'font-size:13px;flex:1;', th.name, themeRow);
        btn('更換主題', themeRow, openThemes);

        h('div', UI.sectionTitle, '目前投影片（' + (S.index + 1) + ' / ' +
          S.deck.slides.length + '）', inspector);
        var layoutBox = h('div', null, null, inspector);
        labeled(layoutBox, '版型',
          selectInput(layoutBox,
            getLayouts().map(function (l) {
              return { id: l.id, name: l.icon + ' ' + l.name };
            }), s.layout, function (v) { applyLayout(v); }));
        var transBox = h('div', null, null, inspector);
        labeled(transBox, '轉場效果',
          selectInput(transBox,
            TRANSITIONS.map(function (t) {
              return { id: t.id, name: t.icon + ' ' + t.name };
            }), s.transition, function (v) {
              s.transition = v;
              transitionSelect.value = v;
              commit();
              renderRail();
              renderStatus();
              previewTransition();
            }));
        var transBtns = h('div', 'display:flex;gap:6px;margin-bottom:6px;', null, inspector);
        btn('👁️ 預覽轉場', transBtns, previewTransition);
        btn('套用到全部', transBtns, function () {
          S.deck.slides.forEach(function (item) { item.transition = s.transition; });
          commit();
          renderRail();
          notify('已套用', '全部投影片轉場設為「' + transitionName(s.transition) + '」。', '✨');
        });
        var bgBox = h('div', null, null, inspector);
        h('label', UI.label, '背景顏色（留空跟隨主題）', bgBox);
        colorInput(bgBox, s.bg || th.bg, function (v) {
          s.bg = v;
          commitSoon();
          renderStage();
          railSoon();
        });
        var bgBtns = h('div', 'display:flex;gap:6px;margin:6px 0;', null, inspector);
        btn('跟隨主題', bgBtns, function () {
          s.bg = '';
          commit();
          renderAll();
        });
        btn('背景圖片…', bgBtns, openBackground);
        if (s.bgImage) {
          btn('移除背景圖', bgBtns, function () {
            s.bgImage = '';
            commit();
            renderAll();
          });
        }
        var bulletBtns = h('div', 'display:flex;gap:6px;flex-wrap:wrap;', null, inspector);
        btn('＋ 條列', bulletBtns, function () {
          s.bullets.push({ text: '', level: 0 });
          if (!fieldBoxes(s.layout).bullets) s.layout = 'title-content';
          commit();
          renderAll();
          focusBullet(s.bullets.length - 1);
        });
        btn('－ 條列', bulletBtns, function () {
          if (s.bullets.length) s.bullets.pop();
          commit();
          renderAll();
        });
        btn('⧉ 複製此頁', bulletBtns, function () { duplicateSlide(S.index); });
        btn('🗑️ 刪除此頁', bulletBtns, function () { deleteSlide(S.index); });

        if (!el) {
          h('div', UI.sectionTitle, '元素', inspector);
          h('div',
            'font-size:13px;opacity:.7;line-height:1.65;',
            '點選投影片上的文字、圖形、圖片或圖表元素，' +
            '即可在這裡調整填色、字體大小、位置與圖層順序。' +
            '也可以從上方「➕ 插入」新增元素。', inspector);
          var quick = h('div',
            'display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;', null, inspector);
          btn('🔤 文字', quick, function () { insertElement('text'); });
          btn('▭ 矩形', quick, function () { insertElement('rect'); });
          btn('🖼️ 圖片', quick, insertImagePrompt);
          btn('📊 圖表', quick, function () { insertChart('bar'); });
          if (s.elements.length) {
            h('div', UI.sectionTitle, '本頁元素（' + s.elements.length + '）', inspector);
            s.elements.slice().reverse().forEach(function (item) {
              var row = btn(elementTypeName(item) +
                (item.text ? '：' + item.text.slice(0, 14) : ''),
                inspector, function () {
                  S.selectedId = item.id;
                  renderStage();
                  renderInspector();
                });
              row.style.display = 'block';
              row.style.width = '100%';
              row.style.textAlign = 'left';
              row.style.marginBottom = '5px';
            });
          }
          return;
        }

        h('div', UI.sectionTitle, '已選元素・' + elementTypeName(el), inspector);
        if (el.type === 'text' || SHAPE_TYPES.some(function (sh) {
          return sh.id === el.type;
        })) {
          var textBox = h('div', null, null, inspector);
          h('label', UI.label, el.type === 'text' ? '文字內容' : '圖形內文字（可留空）',
            textBox);
          var area = h('textarea',
            UI.input + 'width:100%;height:64px;resize:vertical;line-height:1.5;',
            null, textBox);
          area.value = el.text || '';
          area.addEventListener('input', function () {
            el.text = area.value;
            commitSoon();
            renderStage();
            railSoon();
          });
          area.addEventListener('keydown', function (e) { e.stopPropagation(); });
        }
        if (el.type === 'image') {
          var srcBox = h('div', null, null, inspector);
          labeled(srcBox, '圖片網址',
            textInput(srcBox, el.src, 'https://…', function (v) {
              el.src = v.trim();
              commitSoon();
              renderStage();
              railSoon();
            }));
        }
        if (el.type === 'chart') {
          var chartBox = h('div', null, null, inspector);
          labeled(chartBox, '圖表類型',
            selectInput(chartBox, CHART_TYPES, el.chartType, function (v) {
              el.chartType = v;
              commit();
              renderStage();
              renderRail();
            }));
          btn('✏️ 編輯圖表資料…', inspector, function () { openChartEditor(el); })
            .style.marginBottom = '8px';
        }

        var fillBox = h('div', null, null, inspector);
        h('label', UI.label,
          el.type === 'chart' ? '圖表底色' :
            (el.type === 'text' ? '底色（transparent 為透明）' : '填滿顏色'), fillBox);
        colorInput(fillBox, el.fill, function (v) {
          el.fill = v;
          commitSoon();
          renderStage();
          railSoon();
        });
        var colorBox = h('div', null, null, inspector);
        h('label', UI.label, '文字顏色', colorBox);
        colorInput(colorBox, el.color, function (v) {
          el.color = v;
          commitSoon();
          renderStage();
          railSoon();
        });

        var sizeBox = h('div', null, null, inspector);
        h('label', UI.label, '字體大小（px）', sizeBox);
        rangeInput(sizeBox, el.fontSize, 10, 120, 1, function (v) {
          el.fontSize = v;
          commitSoon();
          renderStage();
          railSoon();
        });
        var styleRow = h('div', 'display:flex;gap:6px;margin:4px 0 8px;', null, inspector);
        var boldBtn = btn('B 粗體', styleRow, function () {
          el.bold = !el.bold;
          commit();
          renderStage();
          renderRail();
          renderInspector();
        });
        boldBtn.style.fontWeight = '800';
        setBtnActive(boldBtn, el.bold);
        var italicBtn = btn('I 斜體', styleRow, function () {
          el.italic = !el.italic;
          commit();
          renderStage();
          renderRail();
          renderInspector();
        });
        italicBtn.style.fontStyle = 'italic';
        setBtnActive(italicBtn, el.italic);
        [['left', '⬅'], ['center', '↔'], ['right', '➡']].forEach(function (pair) {
          var b = btn(pair[1], styleRow, function () {
            el.align = pair[0];
            commit();
            renderStage();
            renderRail();
            renderInspector();
          }, '對齊：' + pair[0]);
          setBtnActive(b, el.align === pair[0]);
        });

        h('div', UI.sectionTitle, '位置與大小（1280×720 座標）', inspector);
        var grid = h('div',
          'display:grid;grid-template-columns:1fr 1fr;gap:7px;', null, inspector);
        [['X', 'x', -400, SLIDE_W], ['Y', 'y', -300, SLIDE_H],
         ['寬度', 'w', 24, SLIDE_W], ['高度', 'h', 18, SLIDE_H]
        ].forEach(function (spec) {
          var cell = h('div', null, null, grid);
          h('label', UI.label, spec[0], cell);
          numberInput(cell, Math.round(el[spec[1]]), spec[2], spec[3], 1,
            function (v) {
              el[spec[1]] = v;
              commit();
              renderStage();
              renderRail();
            });
        });
        var rotBox = h('div', null, null, inspector);
        h('label', UI.label, '旋轉角度（°）', rotBox);
        rangeInput(rotBox, el.rotation, -180, 180, 1, function (v) {
          el.rotation = v;
          commitSoon();
          renderStage();
          railSoon();
        });
        var opBox = h('div', null, null, inspector);
        h('label', UI.label, '不透明度（%）', opBox);
        rangeInput(opBox, Math.round(el.opacity * 100), 5, 100, 1, function (v) {
          el.opacity = v / 100;
          commitSoon();
          renderStage();
          railSoon();
        });

        h('div', UI.sectionTitle, '對齊投影片', inspector);
        var alignRow = h('div', 'display:flex;gap:5px;flex-wrap:wrap;', null, inspector);
        [['靠左', 'left'], ['水平置中', 'centerX'], ['靠右', 'right'],
         ['靠上', 'top'], ['垂直置中', 'centerY'], ['靠下', 'bottom']
        ].forEach(function (pair) {
          btn(pair[0], alignRow, function () { alignElement(pair[1]); });
        });

        h('div', UI.sectionTitle, '圖層與操作', inspector);
        var layerRow = h('div', 'display:flex;gap:5px;flex-wrap:wrap;', null, inspector);
        btn('⬆ 上移一層', layerRow, function () { reorderElement(1); });
        btn('⬇ 下移一層', layerRow, function () { reorderElement(-1); });
        btn('⏫ 移到最前', layerRow, function () { reorderElement('front'); });
        btn('⏬ 移到最後', layerRow, function () { reorderElement('back'); });
        var opRow = h('div',
          'display:flex;gap:5px;flex-wrap:wrap;margin-top:7px;', null, inspector);
        btn('⧉ 複製元素', opRow, duplicateSelectedElement);
        var lockBtn = btn(el.locked ? '🔓 取消鎖定' : '🔒 鎖定', opRow, function () {
          el.locked = !el.locked;
          commit();
          renderStage();
          renderInspector();
        });
        setBtnActive(lockBtn, el.locked);
        var delBtn = btn('🗑️ 刪除元素', opRow, deleteSelectedElement);
        delBtn.style.color = '#ff7a7a';
        delBtn.style.borderColor = 'rgba(255,90,90,.6)';
      }

      /* ---------------- status bar ---------------- */

      var statusLeft = h('span', null, '', statusBar);
      var statusMid = h('span', 'opacity:.8;', '', statusBar);
      h('span', 'flex:1;', null, statusBar);
      var statusRight = h('span', 'opacity:.8;', '', statusBar);

      function renderStatus() {
        if (!statusLeft) return;
        var s = slide();
        statusLeft.textContent = '投影片 ' + (S.index + 1) + ' / ' +
          S.deck.slides.length;
        statusMid.textContent = '主題：' + theme().name +
          '・版型：' + layoutById(s.layout).name +
          '・轉場：' + transitionName(s.transition) +
          '・元素 ' + s.elements.length +
          '・全簡報 ' + deckWordCount(S.deck) + ' 字';
        var saveText = S.path
          ? basename(S.path) + (S.dirty ? '（未儲存）' : '（已儲存）')
          : (S.dirty ? '未儲存' : '新簡報');
        if (S.lastAutosave) {
          saveText += '・草稿自動儲存 ' + fmtTimeOfDay(S.lastAutosave);
        }
        statusRight.textContent = saveText;
      }

      function renderAll() {
        deckTitleInput.value = S.deck.title || '';
        transitionSelect.value = slide().transition;
        renderRail();
        renderStage();
        renderInspector();
        syncNotes();
        renderStatus();
        updateUndoButtons();
        updateWindowTitle();
      }

      /* ---------------- menus + modals ---------------- */

      var openMenuEl = null;
      function closeMenu() {
        if (openMenuEl) { openMenuEl.remove(); openMenuEl = null; }
      }

      function openMenuAt(clientX, clientY, items) {
        closeMenu();
        var rootRect = root.getBoundingClientRect();
        var menu = h('div',
          'position:absolute;z-index:90;min-width:230px;max-height:78%;overflow:auto;' +
          'background:var(--kos-window-bg,#23262d);color:var(--kos-text,#eee);' +
          'border:1px solid rgba(128,128,128,.55);border-radius:11px;' +
          'box-shadow:0 16px 44px rgba(0,0,0,.5);padding:5px;', null, root);
        menu.style.left = clamp(clientX - rootRect.left, 4,
          Math.max(4, rootRect.width - 250)) + 'px';
        menu.style.top = clamp(clientY - rootRect.top, 4,
          Math.max(4, rootRect.height - 80)) + 'px';
        items.forEach(function (item) {
          if (item.sep) {
            h('div', 'height:1px;background:rgba(128,128,128,.3);margin:5px 4px;',
              null, menu);
            return;
          }
          var row = h('div',
            'display:flex;align-items:center;gap:8px;padding:7px 9px;border-radius:8px;' +
            'cursor:pointer;font-size:13px;' +
            (item.danger ? 'color:#ff8a8a;' : '') +
            (item.disabled ? 'opacity:.4;cursor:default;' : ''), null, menu);
          h('span', 'width:20px;text-align:center;flex:0 0 auto;',
            item.icon || '', row);
          h('span', 'flex:1;', item.label, row);
          if (item.checked) h('span', null, '✓', row);
          if (item.hint) h('span', 'opacity:.55;font-size:11px;', item.hint, row);
          row.addEventListener('mouseenter', function () {
            if (!item.disabled) row.style.background = 'rgba(47,111,237,.3)';
          });
          row.addEventListener('mouseleave', function () {
            row.style.background = 'transparent';
          });
          row.addEventListener('click', function () {
            if (item.disabled) return;
            closeMenu();
            if (item.action) item.action();
          });
        });
        openMenuEl = menu;
        setTimeout(function () {
          document.addEventListener('pointerdown', function onDoc(e) {
            if (openMenuEl && !openMenuEl.contains(e.target)) {
              closeMenu();
              document.removeEventListener('pointerdown', onDoc);
            }
          });
        }, 0);
        return menu;
      }

      function openMenu(anchor, items) {
        var rect = anchor.getBoundingClientRect();
        return openMenuAt(rect.left, rect.bottom + 4, items);
      }

      function openModal(title, build, opts) {
        opts = opts || {};
        closeMenu();
        var overlay = h('div',
          'position:absolute;inset:0;z-index:80;background:rgba(0,0,0,.5);' +
          'display:flex;align-items:center;justify-content:center;padding:16px;' +
          'box-sizing:border-box;', null, root);
        var card = h('div',
          'width:min(' + (opts.width || 560) + 'px,100%);max-height:100%;' +
          'display:flex;flex-direction:column;' +
          'background:var(--kos-window-bg,#23262d);color:var(--kos-text,#eee);' +
          'border:1px solid rgba(128,128,128,.55);border-radius:13px;' +
          'box-shadow:0 22px 60px rgba(0,0,0,.55);overflow:hidden;', null, overlay);
        var head = h('div', UI.toolbar, null, card);
        h('strong', 'font-size:15px;margin-right:auto;', title, head);
        var body = h('div',
          'overflow:auto;padding:14px 16px;min-height:0;', null, card);
        var foot = h('div',
          'display:none;gap:8px;justify-content:flex-end;padding:10px 16px;' +
          'border-top:1px solid rgba(128,128,128,.3);', null, card);
        var closed = false;
        function close() {
          if (closed) return;
          closed = true;
          overlay.remove();
          document.removeEventListener('keydown', onKey, true);
        }
        function onKey(e) {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
        }
        document.addEventListener('keydown', onKey, true);
        btn('✕', head, close, '關閉').style.padding = '3px 9px';
        overlay.addEventListener('pointerdown', function (e) {
          if (e.target === overlay && !opts.sticky) close();
        });
        build(body, close, foot);
        return { close: close, body: body, foot: foot, overlay: overlay };
      }

      function modalFooter(foot, buttons) {
        foot.style.display = 'flex';
        buttons.forEach(function (spec) {
          var b = btn(spec.label, foot, spec.action);
          if (spec.primary) {
            b.style.background = '#2f6fed';
            b.style.color = '#fff';
            b.style.borderColor = '#2f6fed';
            b.style.fontWeight = '700';
          }
          if (spec.danger) b.style.color = '#ff8a8a';
        });
      }

      function promptModal(title, label, initial, onOk, hint) {
        openModal(title, function (body, close, foot) {
          h('label', UI.label, label, body);
          var input = textInput(body, initial || '', '', null);
          if (hint) {
            h('div', 'font-size:12px;opacity:.65;margin-top:7px;line-height:1.6;',
              hint, body);
          }
          function ok() { close(); onOk(input.value); }
          input.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') ok();
          });
          modalFooter(foot, [
            { label: '取消', action: close },
            { label: '確定', primary: true, action: ok }
          ]);
          setTimeout(function () { input.focus(); input.select(); }, 30);
        }, { width: 460 });
      }

      function confirmModal(title, message, okLabel, onOk) {
        openModal(title, function (body, close, foot) {
          h('div', 'font-size:14px;line-height:1.75;white-space:pre-wrap;',
            message, body);
          modalFooter(foot, [
            { label: '取消', action: close },
            { label: okLabel || '確定', primary: true, action: function () {
              close();
              onOk();
            } }
          ]);
        }, { width: 460 });
      }

      /* ---------------- galleries ---------------- */

      function galleryCard(grid, title, desc, previewBuilder, onPick, active) {
        var card = h('div',
          'border:2px solid ' + (active ? '#2f6fed' : 'rgba(128,128,128,.35)') +
          ';border-radius:12px;padding:9px;cursor:pointer;' +
          'background:rgba(128,128,128,.06);', null, grid);
        var preview = h('div',
          'border-radius:7px;overflow:hidden;margin-bottom:8px;' +
          'box-shadow:0 4px 14px rgba(0,0,0,.3);', null, card);
        previewBuilder(preview);
        h('div', 'font-size:13px;font-weight:700;',
          title + (active ? ' ✓' : ''), card);
        if (desc) {
          h('div', 'font-size:12px;opacity:.68;line-height:1.55;margin-top:2px;',
            desc, card);
        }
        card.addEventListener('mouseenter', function () {
          card.style.borderColor = '#2f6fed';
        });
        card.addEventListener('mouseleave', function () {
          card.style.borderColor = active ? '#2f6fed' : 'rgba(128,128,128,.35)';
        });
        card.addEventListener('click', onPick);
        return card;
      }

      function openThemes() {
        openModal('🎨 主題藝廊', function (body, close) {
          h('div', 'font-size:13px;opacity:.75;margin-bottom:12px;line-height:1.65;',
            '主題會套用到整份簡報（背景、文字、強調色與字體）。' +
            '單張投影片仍可在屬性面板覆寫背景色。', body);
          var grid = h('div',
            'display:grid;grid-template-columns:repeat(auto-fill,minmax(196px,1fr));' +
            'gap:12px;', null, body);
          var demo = clone(slide());
          getThemes().forEach(function (th) {
            galleryCard(grid, th.name,
              '背景 ' + th.bg + '・強調 ' + th.accent,
              function (preview) {
                mountPreview(preview, demo, th, 196, {});
              },
              function () { close(); applyTheme(th.id); },
              S.deck.theme === th.id);
          });
        }, { width: 760 });
      }

      function openTemplates() {
        openModal('🧩 範本藝廊', function (body, close) {
          h('div', 'font-size:13px;opacity:.75;margin-bottom:12px;line-height:1.65;',
            '點選範本後可選擇「取代目前簡報」或「附加到目前簡報後面」。', body);
          var grid = h('div',
            'display:grid;grid-template-columns:repeat(auto-fill,minmax(206px,1fr));' +
            'gap:12px;', null, body);
          getTemplates().forEach(function (tpl) {
            var built = null;
            try { built = tpl.build(); } catch (e) { built = null; }
            galleryCard(grid, (tpl.icon || '🧩') + ' ' + tpl.name, tpl.desc,
              function (preview) {
                if (built && built.slides.length) {
                  mountPreview(preview, built.slides[0],
                    themeById(built.theme), 206, {});
                } else {
                  preview.style.height = '116px';
                  preview.textContent = '（無預覽）';
                }
              },
              function () {
                close();
                openModal('套用範本：' + tpl.name, function (b2, close2, foot2) {
                  h('div', 'font-size:14px;line-height:1.75;',
                    '「' + tpl.name + '」共 ' +
                    (built ? built.slides.length : 0) + ' 張投影片。\n' +
                    '要取代目前簡報，還是附加在後面？', b2);
                  modalFooter(foot2, [
                    { label: '取消', action: close2 },
                    { label: '附加到後面', action: function () {
                      close2();
                      if (!built) return;
                      built.slides.forEach(function (s) {
                        var copy = clone(s);
                        copy.id = uid('slide');
                        S.deck.slides.push(copy);
                      });
                      S.index = S.deck.slides.length - built.slides.length;
                      commit();
                      renderAll();
                      notify('範本已附加', tpl.name, '🧩');
                    } },
                    { label: '取代目前簡報', primary: true, action: function () {
                      close2();
                      if (!built) return;
                      loadDeck(built, null);
                      notify('範本已套用', tpl.name, '🧩');
                    } }
                  ]);
                }, { width: 460 });
              }, false);
          });
        }, { width: 800 });
      }

      function openBackground() {
        var s = slide();
        openModal('🖼️ 投影片背景', function (body, close, foot) {
          h('label', UI.label, '背景顏色（留空跟隨主題）', body);
          var colorRow = h('div', null, null, body);
          var chosen = s.bg || '';
          colorInput(colorRow, chosen || theme().bg, function (v) { chosen = v; });
          var follow = checkboxRow(body, '跟隨主題背景（忽略上方顏色）',
            !s.bg, function () { /* read on confirm */ });
          h('div', UI.sectionTitle, '背景圖片', body);
          h('label', UI.label, '圖片網址（留空表示不用背景圖）', body);
          var urlInput = textInput(body, s.bgImage, 'https://…', null);
          h('div', 'font-size:12px;opacity:.65;margin-top:7px;line-height:1.65;',
            '背景圖會鋪滿整張投影片，並自動疊上半透明底色讓文字可讀。', body);
          var applyAll = checkboxRow(body, '同時套用到全部投影片', false,
            function () { /* read on confirm */ });
          modalFooter(foot, [
            { label: '取消', action: close },
            { label: '套用', primary: true, action: function () {
              var targets = applyAll.checked ? S.deck.slides : [s];
              targets.forEach(function (target) {
                target.bg = follow.checked ? '' : chosen;
                target.bgImage = urlInput.value.trim();
              });
              close();
              commit();
              renderAll();
            } }
          ]);
        }, { width: 500 });
      }

      /* ---------------- chart data editor ---------------- */

      function openChartEditor(el) {
        S.selectedId = el.id;
        var working = clone(el);
        openModal('📊 編輯圖表資料', function (body, close, foot) {
          var typeBox = h('div', null, null, body);
          labeled(typeBox, '圖表類型',
            selectInput(typeBox, CHART_TYPES, working.chartType, function (v) {
              working.chartType = v;
              refreshPreview();
            }));
          var titleBox = h('div', null, null, body);
          labeled(titleBox, '圖表標題',
            textInput(titleBox, working.chartTitle, '圖表標題', function (v) {
              working.chartTitle = v;
              refreshPreview();
            }));
          var preview = h('div',
            'border:1px solid rgba(128,128,128,.35);border-radius:11px;' +
            'padding:8px;margin:6px 0 12px;background:' + theme().surface + ';',
            null, body);
          function refreshPreview() {
            var demo = clone(working);
            demo.w = 560;
            demo.h = 300;
            demo.color = theme().text;
            preview.innerHTML = buildChartSVG(demo, theme());
          }
          h('div', UI.sectionTitle, '資料表（標籤／數值／顏色）', body);
          var table = h('div', null, null, body);
          function renderRows() {
            table.innerHTML = '';
            var head = h('div',
              'display:grid;grid-template-columns:1fr 110px 52px 34px;gap:7px;' +
              'font-size:12px;opacity:.7;margin-bottom:5px;', null, table);
            h('span', null, '標籤', head);
            h('span', null, '數值', head);
            h('span', null, '顏色', head);
            h('span', null, '', head);
            working.data.forEach(function (row, i) {
              var line = h('div',
                'display:grid;grid-template-columns:1fr 110px 52px 34px;gap:7px;' +
                'margin-bottom:6px;align-items:center;', null, table);
              var label = h('input', UI.input, null, line);
              label.value = row.label;
              label.addEventListener('input', function () {
                row.label = label.value;
                refreshPreview();
              });
              label.addEventListener('keydown', function (e) { e.stopPropagation(); });
              var value = h('input', UI.input, null, line);
              value.type = 'number';
              value.step = 'any';
              value.value = row.value;
              value.addEventListener('input', function () {
                row.value = Number(value.value) || 0;
                refreshPreview();
              });
              value.addEventListener('keydown', function (e) { e.stopPropagation(); });
              var color = h('input',
                'width:46px;height:32px;padding:0;border:1px solid ' +
                'rgba(128,128,128,.5);border-radius:7px;background:none;cursor:pointer;',
                null, line);
              color.type = 'color';
              color.value = parseHex(row.color)
                ? toHex(parseHex(row.color)) : '#2f6fed';
              color.addEventListener('input', function () {
                row.color = color.value;
                refreshPreview();
              });
              var del = btn('🗑️', line, function () {
                if (working.data.length <= 1) {
                  notify('至少保留一列', '圖表需要至少一筆資料。', '📊');
                  return;
                }
                working.data.splice(i, 1);
                renderRows();
                refreshPreview();
              }, '刪除這一列');
              del.style.padding = '3px 6px';
            });
          }
          renderRows();
          refreshPreview();
          var tools = h('div',
            'display:flex;gap:7px;flex-wrap:wrap;margin-top:4px;', null, body);
          btn('＋ 新增一列', tools, function () {
            working.data.push({
              label: '項目 ' + (working.data.length + 1),
              value: 10,
              color: CHART_PALETTE[working.data.length % CHART_PALETTE.length]
            });
            renderRows();
            refreshPreview();
          });
          btn('🎲 隨機示意數據', tools, function () {
            working.data.forEach(function (row) {
              row.value = 8 + Math.round(Math.random() * 72);
            });
            renderRows();
            refreshPreview();
          });
          btn('🔀 依數值排序', tools, function () {
            working.data.sort(function (a, b) { return b.value - a.value; });
            renderRows();
            refreshPreview();
          });
          btn('📋 從文字貼上…', tools, function () {
            promptModal('從文字匯入資料', '每行「標籤,數值」或「標籤 數值」',
              '', function (text) {
                var rows = [];
                String(text).split(/[\n;]+/).forEach(function (line, i) {
                  var m = line.trim().match(/^(.*?)[,\t ]+(-?[\d.]+)$/);
                  if (m) {
                    rows.push({
                      label: m[1].trim(),
                      value: Number(m[2]) || 0,
                      color: CHART_PALETTE[i % CHART_PALETTE.length]
                    });
                  }
                });
                if (rows.length) {
                  working.data = rows;
                  renderRows();
                  refreshPreview();
                } else {
                  notify('無法解析', '請用「標籤,數值」一行一筆的格式。', '⚠️');
                }
              }, '例如：第一季,32（多行請用分號分隔）');
          });
          modalFooter(foot, [
            { label: '取消', action: close },
            { label: '套用圖表', primary: true, action: function () {
              el.chartType = working.chartType;
              el.chartTitle = working.chartTitle;
              el.data = normalizeChartData(working.data);
              close();
              commit();
              renderAll();
            } }
          ]);
        }, { width: 640 });
      }

      /* ---------------- deck load / new / save / open ---------------- */

      function loadDeck(deck, path) {
        S.deck = normalizeDeck(deck);
        S.path = path || null;
        S.index = 0;
        S.selectedId = null;
        S.editingId = null;
        S.dirty = false;
        resetHistory();
        renderAll();
      }

      function newDeck() {
        function doNew() {
          loadDeck(createDeck('未命名簡報'), null);
          storageRemove(DRAFT_KEY);
          S.lastAutosave = 0;
          renderStatus();
          focusField('title');
        }
        if (S.dirty) {
          confirmModal('新增簡報',
            '目前簡報有未儲存的變更，新增後將被取代。\n' +
            '（自動儲存草稿仍會保留到下一次編輯為止）',
            '捨棄並新增', doNew);
        } else {
          doNew();
        }
      }

      function saveDeck(saveAs) {
        if (!fs()) {
          notify('無法儲存', '檔案系統尚未就緒，請改用匯出功能下載。', '⚠️');
          return;
        }
        if (S.path && !saveAs) {
          writeDeckTo(S.path);
          return;
        }
        fileDialog('save', function (path) { writeDeckTo(path); });
      }

      function writeDeckTo(path) {
        path = ensureExt(path, '.kslides');
        try {
          fsEnsureDir(dirname(path));
          fsWrite(path, serializeDeck(S.deck));
          S.path = path;
          S.dirty = false;
          autosaveDraft();
          renderStatus();
          updateWindowTitle();
          notify('已儲存', path, '💾');
        } catch (e) {
          notify('儲存失敗', String(e && e.message || e), '⚠️');
        }
      }

      function openDeckFrom(path) {
        try {
          var text = fsRead(path);
          var deck = deserializeDeck(text);
          loadDeck(deck, path);
          notify('已開啟簡報', basename(path) + '・共 ' +
            deck.slides.length + ' 張投影片', '📂');
        } catch (e) {
          notify('開啟失敗', path + '：' + String(e && e.message || e), '⚠️');
        }
      }

      function openFileDialog() {
        if (!fs()) {
          notify('無法開啟', '檔案系統尚未就緒。', '⚠️');
          return;
        }
        if (S.dirty) {
          confirmModal('開啟其他簡報',
            '目前簡報有未儲存的變更，開啟其他檔案後將被取代。',
            '繼續開啟', function () {
              fileDialog('open', openDeckFrom);
            });
        } else {
          fileDialog('open', openDeckFrom);
        }
      }

      function fileDialog(mode, onPick) {
        var folder = S.path ? dirname(S.path) : '/home/user/Documents';
        if (!fsExists(folder)) folder = '/home/user';
        if (!fsExists(folder)) folder = '/';
        openModal(mode === 'save' ? '💾 另存新檔（.kslides）' : '📂 開啟簡報（.kslides）',
          function (body, close, foot) {
            var pathRow = h('div', 'display:flex;gap:7px;margin-bottom:9px;', null, body);
            var upBtn = btn('⬆ 上層', pathRow, function () {
              folder = dirname(folder);
              renderList();
            });
            var pathInput = h('input', UI.input + 'flex:1;min-width:0;', null, pathRow);
            pathInput.placeholder = '輸入完整路徑，或在下方點選';
            pathInput.addEventListener('keydown', function (e) {
              e.stopPropagation();
              if (e.key === 'Enter') confirmPick();
            });
            var list = h('div',
              'border:1px solid rgba(128,128,128,.35);border-radius:10px;' +
              'max-height:300px;overflow:auto;', null, body);
            var selected = null;
            function renderList() {
              list.innerHTML = '';
              pathInput.value = mode === 'save' && selected
                ? selected
                : (selected || (folder === '/' ? '/' : folder + '/') +
                  (mode === 'save'
                    ? ensureExt(S.deck.title || '未命名簡報', '.kslides')
                    : ''));
              var entries = fsList(folder);
              if (!entries.length) {
                h('div', 'padding:16px;opacity:.65;font-size:13px;',
                  '（此資料夾是空的）', list);
              }
              entries.forEach(function (entry) {
                var isDir = entry.type === 'dir';
                var isSlides = /\.kslides$/i.test(entry.name);
                if (!isDir && mode === 'open' && !isSlides) return;
                var row = h('div',
                  'display:flex;align-items:center;gap:8px;padding:8px 11px;' +
                  'cursor:pointer;font-size:13px;' +
                  'border-bottom:1px solid rgba(128,128,128,.14);' +
                  (selected === entry.path
                    ? 'background:rgba(47,111,237,.28);' : '') +
                  (!isDir && !isSlides ? 'opacity:.5;' : ''), null, list);
                h('span', null, isDir ? '📁' : (isSlides ? '📊' : '📄'), row);
                h('span',
                  'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;' +
                  'white-space:nowrap;', entry.name, row);
                if (!isDir && entry.mtime) {
                  h('span', 'opacity:.55;font-size:11px;',
                    fmtTimeOfDay(entry.mtime), row);
                }
                row.addEventListener('click', function () {
                  if (isDir) {
                    folder = entry.path;
                    selected = null;
                    renderList();
                  } else {
                    selected = entry.path;
                    renderList();
                  }
                });
                row.addEventListener('dblclick', function () {
                  if (!isDir) { selected = entry.path; confirmPick(); }
                });
              });
              upBtn.disabled = folder === '/';
              upBtn.style.opacity = folder === '/' ? '.45' : '1';
            }
            function confirmPick() {
              var path = pathInput.value.trim();
              if (!path || path.slice(-1) === '/') {
                notify('請選擇檔案', '請點選檔案，或輸入完整路徑。', '📁');
                return;
              }
              if (path.charAt(0) === '~') path = '/home/user' + path.slice(1);
              if (path.charAt(0) !== '/') path = joinPath(folder, path);
              if (mode === 'open' && !fsExists(path)) {
                notify('找不到檔案', path + ' 不存在。', '⚠️');
                return;
              }
              if (mode === 'save') path = ensureExt(path, '.kslides');
              if (mode === 'save' && fsExists(path) && path !== S.path) {
                confirmModal('覆寫檔案？', path + '\n已存在，要覆寫嗎？',
                  '覆寫', function () { close(); onPick(path); });
                return;
              }
              close();
              onPick(path);
            }
            renderList();
            modalFooter(foot, [
              { label: '取消', action: close },
              { label: mode === 'save' ? '儲存' : '開啟', primary: true,
                action: confirmPick }
            ]);
          }, { width: 560 });
      }

      /* ---------------- export ---------------- */

      function exportDeck(kind) {
        var base = (S.deck.title || '未命名簡報').replace(/[\\/:*?"<>|]/g, '_');
        var text, filename, mime, label;
        if (kind === 'html') {
          text = standaloneDeckHTML(S.deck);
          filename = base + '.html';
          mime = 'text/html';
          label = 'HTML 簡報（可用瀏覽器開啟放映）';
        } else if (kind === 'md') {
          text = deckToMarkdown(S.deck);
          filename = base + '.md';
          mime = 'text/markdown';
          label = 'Markdown';
        } else {
          text = deckToOutline(S.deck);
          filename = base + '-大綱.txt';
          mime = 'text/plain';
          label = '大綱文字';
        }
        openModal('匯出 ' + label, function (body, close, foot) {
          h('div', 'font-size:13px;opacity:.78;margin-bottom:9px;line-height:1.65;',
            '可以下載成檔案、複製內容，或存到虛擬檔案系統（VFS）供其他應用程式開啟。',
            body);
          var preview = h('textarea',
            UI.input + 'width:100%;height:240px;resize:vertical;' +
            'font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;' +
            'line-height:1.55;white-space:pre;', null, body);
          preview.value = text;
          preview.readOnly = true;
          modalFooter(foot, [
            { label: '關閉', action: close },
            { label: '📋 複製', action: function () { copyText(text, label); } },
            { label: '🗂️ 存到 VFS', action: function () {
              if (!fs()) {
                notify('檔案系統尚未就緒', '無法存到 VFS。', '⚠️');
                return;
              }
              var dir = '/home/user/Documents';
              if (!fsExists(dir)) dir = '/home/user';
              var path = joinPath(dir, filename);
              try {
                fsEnsureDir(dir);
                fsWrite(path, text);
                notify('已存到 VFS', path, '🗂️');
                close();
              } catch (e) {
                notify('儲存失敗', String(e && e.message || e), '⚠️');
              }
            } },
            { label: '⬇️ 下載 ' + filename, primary: true, action: function () {
              if (downloadText(filename, text, mime)) close();
            } }
          ]);
        }, { width: 680 });
      }

      function openOutline() {
        openModal('🧾 簡報大綱', function (body, close, foot) {
          var list = h('div', null, null, body);
          S.deck.slides.forEach(function (s, i) {
            var block = h('div',
              'padding:9px 11px;border:1px solid rgba(128,128,128,.3);' +
              'border-radius:10px;margin-bottom:8px;cursor:pointer;' +
              (i === S.index ? 'background:rgba(47,111,237,.14);' : ''),
              null, list);
            h('div', 'font-weight:700;font-size:14px;',
              (i + 1) + '. ' + (s.title || '（無標題）') +
              (s.subtitle ? ' — ' + s.subtitle : ''), block);
            s.bullets.forEach(function (b) {
              if (!b.text.trim()) return;
              h('div',
                'font-size:13px;opacity:.85;margin:3px 0 0 ' +
                (14 + b.level * 18) + 'px;', '• ' + b.text, block);
            });
            if (s.body.trim()) {
              h('div', 'font-size:13px;opacity:.8;margin:4px 0 0 14px;' +
                'white-space:pre-wrap;', s.body, block);
            }
            block.addEventListener('click', function () {
              close();
              selectSlide(i);
            });
          });
          modalFooter(foot, [
            { label: '關閉', action: close },
            { label: '📋 複製大綱', action: function () {
              copyText(deckToOutline(S.deck), '大綱文字');
            } },
            { label: '⬇️ 下載大綱', primary: true, action: function () {
              exportDeck('outline');
            } }
          ]);
        }, { width: 640 });
      }

      function openHandouts() {
        openModal('🖨️ 列印講義（投影片＋備註）', function (body, close, foot) {
          h('div', 'font-size:13px;opacity:.78;margin-bottom:11px;line-height:1.65;',
            '每張投影片旁附講者備註；沒有備註的頁面會留書寫橫線。' +
            '可直接列印，或下載 HTML 講義。', body);
          var perPage = 3;
          var sizeBox = h('div', null, null, body);
          labeled(sizeBox, '預覽縮圖大小',
            selectInput(sizeBox, [
              { id: '3', name: '標準' },
              { id: '2', name: '較大' }
            ], '3', function (v) {
              perPage = Number(v);
              renderPreview();
            }));
          var previewWrap = h('div',
            'border:1px solid rgba(128,128,128,.35);border-radius:11px;' +
            'background:#fff;color:#222;max-height:420px;overflow:auto;padding:6px 16px;',
            null, body);
          function renderPreview() {
            var doc = handoutsHTML(S.deck, perPage);
            var start = doc.indexOf('<div style="max-width:1060px');
            var end = doc.lastIndexOf('</body>');
            previewWrap.innerHTML = start !== -1
              ? doc.slice(start, end).replace(/<\/div>\s*$/, '')
              : esc(doc);
          }
          renderPreview();
          modalFooter(foot, [
            { label: '關閉', action: close },
            { label: '⬇️ 下載講義 HTML', action: function () {
              var base = (S.deck.title || '未命名簡報')
                .replace(/[\\/:*?"<>|]/g, '_');
              downloadText(base + '-講義.html', handoutsHTML(S.deck, perPage),
                'text/html');
            } },
            { label: '🖨️ 列印', primary: true, action: function () {
              printHandouts(perPage);
            } }
          ]);
        }, { width: 820 });
      }

      function printHandouts(perPage) {
        try {
          var frame = document.createElement('iframe');
          frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;' +
            'height:0;border:0;visibility:hidden;';
          document.body.appendChild(frame);
          var doc = frame.contentWindow.document;
          doc.open();
          doc.write(handoutsHTML(S.deck, perPage));
          doc.close();
          setTimeout(function () {
            try {
              frame.contentWindow.focus();
              frame.contentWindow.print();
            } catch (e) {
              notify('列印失敗', '瀏覽器阻擋列印，請改下載講義 HTML。', '⚠️');
            }
            setTimeout(function () { frame.remove(); }, 1500);
          }, 350);
        } catch (e) {
          notify('列印失敗', String(e && e.message || e), '⚠️');
        }
      }

      function openSorter() {
        openModal('🗂️ 投影片排序檢視', function (body, close) {
          h('div', 'font-size:13px;opacity:.75;margin-bottom:12px;',
            '點選跳到該頁；拖曳縮圖可重新排序。', body);
          var grid = h('div',
            'display:grid;grid-template-columns:repeat(auto-fill,minmax(218px,1fr));' +
            'gap:13px;', null, body);
          var th = theme();
          S.deck.slides.forEach(function (s, i) {
            var card = galleryCard(grid,
              (i + 1) + '. ' + (s.title || '（無標題）'),
              layoutById(s.layout).name + '・轉場 ' + transitionName(s.transition) +
              (s.notes.trim() ? '・有備註' : ''),
              function (preview) { mountPreview(preview, s, th, 218, {}); },
              function () { close(); selectSlide(i); },
              i === S.index);
            card.draggable = true;
            card.addEventListener('dragstart', function (e) {
              try { e.dataTransfer.setData('text/plain', String(i)); }
              catch (err) { /* ignore */ }
            });
            card.addEventListener('dragover', function (e) { e.preventDefault(); });
            card.addEventListener('drop', function (e) {
              e.preventDefault();
              var from = NaN;
              try { from = parseInt(e.dataTransfer.getData('text/plain'), 10); }
              catch (err) { /* ignore */ }
              if (isFinite(from) && from !== i) {
                moveSlide(from, i);
                close();
                openSorter();
              }
            });
          });
        }, { width: 880 });
      }

      function openShortcuts() {
        var rows = [
          ['Ctrl+S', '儲存 .kslides'],
          ['Ctrl+Z / Ctrl+Y', '復原 / 重做'],
          ['Ctrl+M', '新增投影片'],
          ['Ctrl+D', '複製選取元素（無選取時複製投影片）'],
          ['Ctrl+F', '尋找 / 取代'],
          ['F5 / Shift+F5', '從第一頁 / 目前頁放映'],
          ['PageUp / PageDown、← / →', '上一張 / 下一張投影片（編輯文字時除外）'],
          ['Delete / Backspace', '刪除選取元素'],
          ['方向鍵', '微移選取元素（Shift 加速）'],
          ['Tab / Shift+Tab（條列中）', '條列縮排 / 取消縮排'],
          ['Enter（條列中）', '新增下一條條列'],
          ['點兩下元素', '編輯文字 / 圖表資料 / 更換圖片'],
          ['Esc', '取消選取、關閉對話框、離開放映']
        ];
        openModal('❔ 鍵盤快捷鍵', function (body, close, foot) {
          var table = h('div', null, null, body);
          rows.forEach(function (row) {
            var line = h('div',
              'display:flex;gap:14px;padding:7px 4px;' +
              'border-bottom:1px solid rgba(128,128,128,.2);font-size:13px;',
              null, table);
            h('span',
              'flex:0 0 210px;font-family:ui-monospace,Menlo,Consolas,monospace;' +
              'font-weight:700;', row[0], line);
            h('span', 'flex:1;opacity:.88;', row[1], line);
          });
          h('div', 'font-size:12px;opacity:.65;margin-top:11px;line-height:1.65;',
            '放映中：空白鍵 / 點擊右半邊下一頁，點擊左半邊上一頁，' +
            'Home / End 跳到首尾頁，Esc 離開。演講者模式另有計時器與下一頁預覽。',
            body);
          modalFooter(foot, [{ label: '關閉', primary: true, action: close }]);
        }, { width: 580 });
      }

      /* ---------------- slideshow + presenter overlays ---------------- */

      var presentation = null;

      function closePresentation() {
        if (!presentation) return;
        var p = presentation;
        presentation = null;
        if (p.timer) clearInterval(p.timer);
        if (p.autoTimer) clearInterval(p.autoTimer);
        document.removeEventListener('keydown', p.onKey, true);
        document.removeEventListener('fullscreenchange', p.onFsChange);
        p.overlay.remove();
        exitFullscreen();
        selectSlide(p.index);
      }

      function presentationShell(bg) {
        closePresentation();
        closeMenu();
        var overlay = h('div',
          'position:fixed;inset:0;z-index:9999;background:' + (bg || '#05070c') +
          ';color:#eef2ff;display:flex;flex-direction:column;overflow:hidden;' +
          'font-family:"Noto Sans TC","PingFang TC","Microsoft JhengHei",system-ui,sans-serif;',
          null, document.body);
        overlay.tabIndex = -1;
        var p = {
          overlay: overlay, index: S.index, timer: null, autoTimer: null,
          startedAt: Date.now(), slideStartedAt: Date.now(),
          wasFullscreen: false, onKey: null, onFsChange: null
        };
        p.onFsChange = function () {
          if (document.fullscreenElement === overlay) p.wasFullscreen = true;
          else if (p.wasFullscreen && presentation === p) closePresentation();
        };
        document.addEventListener('fullscreenchange', p.onFsChange);
        presentation = p;
        requestFullscreen(overlay);
        setTimeout(function () { overlay.focus(); }, 30);
        return p;
      }

      function fitSlideInto(container, slideObj, maxW, maxH, opts) {
        container.innerHTML = '';
        var scale = Math.min(maxW / SLIDE_W, maxH / SLIDE_H);
        scale = clamp(scale, 0.05, 3);
        var wrap = h('div',
          'width:' + Math.round(SLIDE_W * scale) + 'px;height:' +
          Math.round(SLIDE_H * scale) + 'px;overflow:hidden;position:relative;' +
          'flex:0 0 auto;margin:auto;border-radius:4px;' +
          'box-shadow:0 20px 60px rgba(0,0,0,.55);', null, container);
        var inner = h('div',
          'transform:scale(' + scale + ');transform-origin:top left;', null, wrap);
        inner.innerHTML = buildSlideHTML(slideObj, theme(), opts || {});
        return wrap;
      }

      function openSlideshow(startIndex) {
        var p = presentationShell('#05070c');
        p.index = clamp(startIndex === undefined ? S.index : startIndex,
          0, S.deck.slides.length - 1);
        var progressWrap = h('div',
          'height:5px;background:rgba(255,255,255,.16);flex:0 0 auto;',
          null, p.overlay);
        var progress = h('div',
          'height:100%;background:' + theme().accent +
          ';transition:width .35s ease;width:0;', null, progressWrap);
        var stage = h('div',
          'flex:1;display:flex;align-items:center;justify-content:center;' +
          'min-height:0;padding:18px;box-sizing:border-box;cursor:pointer;',
          null, p.overlay);
        var bar = h('div',
          'flex:0 0 auto;display:flex;align-items:center;gap:9px;' +
          'padding:9px 16px;background:rgba(10,13,20,.88);font-size:13px;',
          null, p.overlay);
        var counter = h('span', 'min-width:76px;', '', bar);
        var titleLabel = h('span',
          'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;' +
          'white-space:nowrap;opacity:.85;', '', bar);
        var clock = h('span', 'opacity:.75;', '', bar);
        var autoBtn = btn('⏵ 自動播放', bar, toggleAuto, '每 5 秒自動下一頁（A）');
        btn('← 上一頁', bar, function () { go(p.index - 1); });
        btn('下一頁 →', bar, function () { go(p.index + 1); });
        btn('🎤 演講者', bar, function () {
          var at = p.index;
          closePresentation();
          S.index = at;
          openPresenter();
        });
        btn('✕ 離開 (Esc)', bar, closePresentation);

        function toggleAuto() {
          if (p.autoTimer) {
            clearInterval(p.autoTimer);
            p.autoTimer = null;
            autoBtn.textContent = '⏵ 自動播放';
            setBtnActive(autoBtn, false);
          } else {
            autoBtn.textContent = '⏸ 停止自動';
            setBtnActive(autoBtn, true);
            p.autoTimer = setInterval(function () {
              if (p.index >= S.deck.slides.length - 1) toggleAuto();
              else go(p.index + 1);
            }, 5000);
          }
        }

        function go(next) {
          var dir = next >= p.index ? 1 : -1;
          p.index = clamp(next, 0, S.deck.slides.length - 1);
          p.slideStartedAt = Date.now();
          var current = S.deck.slides[p.index];
          var wrap = fitSlideInto(stage, current,
            p.overlay.clientWidth - 36, p.overlay.clientHeight - 110,
            { showNumber: S.showNumbers
              ? (p.index + 1) + ' / ' + S.deck.slides.length : '' });
          animateTransition(wrap, current.transition, dir);
          progress.style.width =
            ((p.index + 1) / S.deck.slides.length * 100) + '%';
          counter.textContent = (p.index + 1) + ' / ' + S.deck.slides.length;
          titleLabel.textContent = current.title || '';
        }

        var touchX = null;
        stage.addEventListener('click', function (e) {
          if (e.clientX > window.innerWidth / 2) go(p.index + 1);
          else go(p.index - 1);
        });
        stage.addEventListener('touchstart', function (e) {
          touchX = e.touches[0].clientX;
        }, { passive: true });
        stage.addEventListener('touchend', function (e) {
          if (touchX === null) return;
          var dx = e.changedTouches[0].clientX - touchX;
          touchX = null;
          if (dx < -42) go(p.index + 1);
          else if (dx > 42) go(p.index - 1);
        }, { passive: true });
        p.onKey = function (e) {
          if (presentation !== p) return;
          var k = e.key;
          if (k === 'Escape') { e.preventDefault(); closePresentation(); }
          else if (k === 'ArrowRight' || k === ' ' || k === 'PageDown' ||
                   k === 'Enter') { e.preventDefault(); go(p.index + 1); }
          else if (k === 'ArrowLeft' || k === 'PageUp' || k === 'Backspace') {
            e.preventDefault(); go(p.index - 1);
          } else if (k === 'Home') { e.preventDefault(); go(0); }
          else if (k === 'End') { e.preventDefault(); go(S.deck.slides.length - 1); }
          else if (k === 'a' || k === 'A') toggleAuto();
          else if (/^[1-9]$/.test(k)) go(Number(k) - 1);
        };
        document.addEventListener('keydown', p.onKey, true);
        p.timer = setInterval(function () {
          clock.textContent = '⏱ ' + fmtClock((Date.now() - p.startedAt) / 1000) +
            '・本頁 ' + fmtClock((Date.now() - p.slideStartedAt) / 1000);
        }, 500);
        window.addEventListener('resize', function onResize() {
          if (presentation !== p) {
            window.removeEventListener('resize', onResize);
            return;
          }
          go(p.index);
        });
        go(p.index);
      }

      function openPresenter() {
        var p = presentationShell('#0b0f16');
        p.index = S.index;
        var blackout = h('div',
          'position:absolute;inset:0;background:#000;z-index:5;display:none;' +
          'align-items:center;justify-content:center;color:#555;font-size:15px;',
          '黑畫面（按 B 或點一下恢復）', p.overlay);
        blackout.addEventListener('click', function () {
          blackout.style.display = 'none';
        });
        var head = h('div',
          'flex:0 0 auto;display:flex;align-items:center;gap:12px;' +
          'padding:10px 18px;background:rgba(255,255,255,.05);' +
          'border-bottom:1px solid rgba(255,255,255,.12);', null, p.overlay);
        h('strong', 'font-size:15px;', '🎤 演講者模式', head);
        var counter = h('span', 'font-size:13px;opacity:.85;', '', head);
        h('span', 'flex:1;', null, head);
        var timers = h('span',
          'font-size:15px;font-variant-numeric:tabular-nums;', '', head);
        var wallClock = h('span', 'font-size:13px;opacity:.75;', '', head);
        btn('↺ 重設計時', head, function () {
          p.startedAt = Date.now();
          p.slideStartedAt = Date.now();
        });
        btn('⬛ 黑畫面 (B)', head, toggleBlackout);
        btn('▶ 放映畫面', head, function () {
          var at = p.index;
          closePresentation();
          openSlideshow(at);
        });
        btn('✕ 離開 (Esc)', head, closePresentation);

        var bodyRow = h('div',
          'flex:1;display:flex;gap:16px;padding:16px;min-height:0;' +
          'box-sizing:border-box;', null, p.overlay);
        var leftCol = h('div',
          'flex:1.65;display:flex;flex-direction:column;min-width:0;min-height:0;',
          null, bodyRow);
        h('div', 'font-size:12px;letter-spacing:.06em;opacity:.65;margin-bottom:7px;',
          '目前投影片（點右半邊下一頁、左半邊上一頁）', leftCol);
        var currentStage = h('div',
          'flex:1;display:flex;align-items:center;justify-content:center;' +
          'min-height:0;position:relative;cursor:pointer;', null, leftCol);
        var laser = h('div',
          'position:absolute;width:16px;height:16px;border-radius:50%;' +
          'background:radial-gradient(circle,#ff5a5a,#c40000);' +
          'box-shadow:0 0 14px 5px rgba(255,40,40,.75);pointer-events:none;' +
          'display:none;z-index:4;transform:translate(-50%,-50%);',
          null, currentStage);
        var navRow = h('div',
          'flex:0 0 auto;display:flex;gap:9px;justify-content:center;' +
          'padding-top:12px;', null, leftCol);
        btn('← 上一頁', navRow, function () { go(p.index - 1); });
        var progressLabel = h('span',
          'align-self:center;font-size:13px;opacity:.8;min-width:110px;' +
          'text-align:center;', '', navRow);
        btn('下一頁 →', navRow, function () { go(p.index + 1); });

        var rightCol = h('div',
          'flex:1;display:flex;flex-direction:column;min-width:280px;min-height:0;',
          null, bodyRow);
        h('div', 'font-size:12px;letter-spacing:.06em;opacity:.65;margin-bottom:7px;',
          '下一張投影片', rightCol);
        var nextStage = h('div',
          'flex:0 0 auto;display:flex;align-items:center;justify-content:center;' +
          'background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.12);' +
          'border-radius:12px;padding:10px;min-height:170px;', null, rightCol);
        h('div',
          'font-size:12px;letter-spacing:.06em;opacity:.65;margin:14px 0 7px;',
          '講者備註', rightCol);
        var notesBox = h('div',
          'flex:1;overflow:auto;min-height:90px;background:rgba(255,255,255,.05);' +
          'border:1px solid rgba(255,255,255,.12);border-radius:12px;' +
          'padding:14px 16px;font-size:19px;line-height:1.75;white-space:pre-wrap;',
          '', rightCol);
        var notesMeta = h('div',
          'flex:0 0 auto;font-size:12px;opacity:.65;padding-top:8px;', '', rightCol);

        function toggleBlackout() {
          blackout.style.display =
            blackout.style.display === 'none' ? 'flex' : 'none';
        }

        function go(next) {
          var dir = next >= p.index ? 1 : -1;
          p.index = clamp(next, 0, S.deck.slides.length - 1);
          p.slideStartedAt = Date.now();
          var current = S.deck.slides[p.index];
          var nextSlide = S.deck.slides[p.index + 1] || null;
          var wrap = fitSlideInto(currentStage, current,
            Math.max(320, currentStage.clientWidth - 8),
            Math.max(200, currentStage.clientHeight - 8),
            { showNumber: (p.index + 1) + ' / ' + S.deck.slides.length });
          currentStage.appendChild(laser);
          animateTransition(wrap, current.transition, dir);
          if (nextSlide) {
            fitSlideInto(nextStage, nextSlide,
              Math.max(260, nextStage.clientWidth - 24), 250, {});
          } else {
            nextStage.innerHTML = '';
            h('div', 'opacity:.6;font-size:15px;padding:34px 0;',
              '🏁 這是最後一張', nextStage);
          }
          notesBox.textContent = current.notes.trim()
            ? current.notes
            : '（這一頁沒有講者備註）';
          notesBox.style.opacity = current.notes.trim() ? '1' : '.55';
          var words = wordCount(current.notes);
          notesMeta.textContent = '備註 ' + words + ' 字・預估講述 ' +
            (words ? Math.max(5, Math.round(words / 220 * 60)) + ' 秒' : '—') +
            '・轉場：' + transitionName(current.transition);
          counter.textContent = '投影片 ' + (p.index + 1) + ' / ' +
            S.deck.slides.length + (current.title ? '・' + current.title : '');
          progressLabel.textContent = '進度 ' +
            Math.round((p.index + 1) / S.deck.slides.length * 100) + '%';
        }

        currentStage.addEventListener('click', function (e) {
          var rect = currentStage.getBoundingClientRect();
          if (e.clientX - rect.left > rect.width / 2) go(p.index + 1);
          else go(p.index - 1);
        });
        currentStage.addEventListener('pointermove', function (e) {
          var rect = currentStage.getBoundingClientRect();
          laser.style.left = (e.clientX - rect.left) + 'px';
          laser.style.top = (e.clientY - rect.top) + 'px';
        });
        p.onKey = function (e) {
          if (presentation !== p) return;
          var k = e.key;
          if (k === 'Escape') { e.preventDefault(); closePresentation(); }
          else if (k === 'ArrowRight' || k === ' ' || k === 'PageDown' ||
                   k === 'Enter') { e.preventDefault(); go(p.index + 1); }
          else if (k === 'ArrowLeft' || k === 'PageUp') {
            e.preventDefault(); go(p.index - 1);
          } else if (k === 'Home') { e.preventDefault(); go(0); }
          else if (k === 'End') { e.preventDefault(); go(S.deck.slides.length - 1); }
          else if (k === 'b' || k === 'B') toggleBlackout();
          else if (k === 'l' || k === 'L') {
            laser.style.display = laser.style.display === 'none' ? '' : 'none';
          } else if (k === 'r' || k === 'R') {
            p.startedAt = Date.now();
            p.slideStartedAt = Date.now();
          }
        };
        document.addEventListener('keydown', p.onKey, true);
        p.timer = setInterval(function () {
          timers.textContent = '⏱ 總計 ' +
            fmtClock((Date.now() - p.startedAt) / 1000) + '・本頁 ' +
            fmtClock((Date.now() - p.slideStartedAt) / 1000);
          wallClock.textContent = '🕐 ' + fmtTimeOfDay(Date.now());
        }, 400);
        window.addEventListener('resize', function onResize() {
          if (presentation !== p) {
            window.removeEventListener('resize', onResize);
            return;
          }
          go(p.index);
        });
        go(p.index);
        notify('演講者模式', '方向鍵/空白鍵換頁，B 黑畫面，L 雷射筆，Esc 離開。', '🎤');
      }

      /* ---------------- keyboard + resize + lifecycle ---------------- */

      function isEditingTarget(e) {
        var t = e.target;
        if (!t) return false;
        return t.isContentEditable ||
          t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' ||
          t.tagName === 'SELECT';
      }

      function onKeydown(e) {
        if (S.closed || presentation) return;
        if (!root.isConnected) return;
        var active = document.activeElement;
        if (active && active !== document.body && !root.contains(active)) return;
        var mod = e.ctrlKey || e.metaKey;
        var key = e.key;
        if (mod && (key === 's' || key === 'S')) {
          e.preventDefault();
          saveDeck(e.shiftKey);
          return;
        }
        if (mod && (key === 'z' || key === 'Z') && !e.shiftKey) {
          if (!isEditingTarget(e)) { e.preventDefault(); undo(); }
          return;
        }
        if ((mod && (key === 'y' || key === 'Y')) ||
            (mod && e.shiftKey && (key === 'z' || key === 'Z'))) {
          if (!isEditingTarget(e)) { e.preventDefault(); redo(); }
          return;
        }
        if (mod && (key === 'm' || key === 'M')) {
          e.preventDefault();
          addSlide();
          return;
        }
        if (mod && (key === 'f' || key === 'F')) {
          e.preventDefault();
          if (findBar.style.display === 'none') toggleFind();
          else { findInput.focus(); findInput.select(); }
          return;
        }
        if (mod && (key === 'd' || key === 'D')) {
          e.preventDefault();
          if (selectedElement()) duplicateSelectedElement();
          else duplicateSlide(S.index);
          return;
        }
        if (key === 'F5') {
          e.preventDefault();
          openSlideshow(e.shiftKey ? S.index : 0);
          return;
        }
        if (isEditingTarget(e)) return;
        if (key === 'Escape') {
          closeMenu();
          if (S.selectedId) {
            S.selectedId = null;
            renderStage();
            renderInspector();
          }
        } else if (key === 'Delete' || key === 'Backspace') {
          if (selectedElement()) {
            e.preventDefault();
            deleteSelectedElement();
          }
        } else if (key === 'PageDown') {
          e.preventDefault();
          selectSlide(S.index + 1);
        } else if (key === 'PageUp') {
          e.preventDefault();
          selectSlide(S.index - 1);
        } else if (key.indexOf('Arrow') === 0) {
          var el = selectedElement();
          if (el && !el.locked) {
            e.preventDefault();
            var step = e.shiftKey ? 10 : 1;
            if (key === 'ArrowLeft') el.x -= step;
            if (key === 'ArrowRight') el.x += step;
            if (key === 'ArrowUp') el.y -= step;
            if (key === 'ArrowDown') el.y += step;
            commitSoon();
            renderStage();
            railSoon();
          } else if (key === 'ArrowRight') {
            selectSlide(S.index + 1);
          } else if (key === 'ArrowLeft') {
            selectSlide(S.index - 1);
          }
        }
      }
      document.addEventListener('keydown', onKeydown);

      var resizeSoon = debounce(function () {
        if (!S.closed && root.isConnected) renderStage();
      }, 120);
      var resizeObserver = null;
      try {
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(resizeSoon);
          resizeObserver.observe(stageViewport);
        }
      } catch (e) { resizeObserver = null; }
      if (win && typeof win.onResize === 'function') {
        try { win.onResize(resizeSoon); } catch (e) { /* ignore */ }
      }
      if (win && typeof win.onClose === 'function') {
        try {
          win.onClose(function () {
            S.closed = true;
            autosaveDraft();
            closePresentation();
            closeMenu();
            document.removeEventListener('keydown', onKeydown);
            if (resizeObserver) resizeObserver.disconnect();
          });
        } catch (e) { /* ignore */ }
      }

      /* ---------------- draft restore banner ---------------- */

      function offerDraft(draft) {
        if (!draft || !isObj(draft.deck)) return;
        var deck = normalizeDeck(draft.deck);
        var when = draft.savedAt ? fmtTimeOfDay(draft.savedAt) : '';
        draftBar.innerHTML = '';
        draftBar.style.display = 'flex';
        h('span', 'flex:1;min-width:220px;',
          '💾 找到自動儲存草稿：「' + deck.title + '」（' + deck.slides.length +
          ' 張' + (when ? '・' + when : '') + '），要還原嗎？', draftBar);
        btn('還原草稿', draftBar, function () {
          draftBar.style.display = 'none';
          loadDeck(deck, draft.path || null);
          S.index = clamp(draft.index || 0, 0, S.deck.slides.length - 1);
          S.dirty = true;
          renderAll();
          notify('草稿已還原', deck.title, '💾');
        });
        btn('捨棄草稿', draftBar, function () {
          draftBar.style.display = 'none';
          storageRemove(DRAFT_KEY);
        });
        btn('稍後再說', draftBar, function () {
          draftBar.style.display = 'none';
        });
      }

      /* ---------------- init ---------------- */

      resetHistory();
      applyPaneVisibility();
      renderAll();
      if (args.path && typeof args.path === 'string') {
        openDeckFrom(args.path);
      } else if (args.deck && isObj(args.deck)) {
        loadDeck(args.deck, null);
      } else if (args.template) {
        var tpl = getTemplates().filter(function (t) {
          return t.id === args.template;
        })[0];
        if (tpl) {
          try { loadDeck(tpl.build(), null); } catch (e) { /* keep default */ }
        }
      } else {
        if (args.title) {
          S.deck.title = String(args.title);
          if (slide().layout === 'title') slide().title = String(args.title);
          resetHistory();
          renderAll();
        }
        offerDraft(storageGet(DRAFT_KEY, null));
      }
      if (typeof args.slide === 'number') {
        selectSlide(args.slide);
      }
      setTimeout(function () { renderStage(); }, 60);
    }
  });

  KOS.data.slides = {
    createDeck: createDeck,
    normalizeDeck: normalizeDeck,
    normalizeSlide: normalizeSlide,
    normalizeElement: normalizeElement,
    serializeDeck: serializeDeck,
    deserializeDeck: deserializeDeck,
    deckToMarkdown: deckToMarkdown,
    deckToOutline: deckToOutline,
    standaloneDeckHTML: standaloneDeckHTML,
    handoutsHTML: handoutsHTML,
    buildSlideHTML: buildSlideHTML,
    buildChartSVG: buildChartSVG,
    getThemes: getThemes,
    getLayouts: getLayouts,
    getTemplates: getTemplates,
    transitions: TRANSITIONS
  };
})();
