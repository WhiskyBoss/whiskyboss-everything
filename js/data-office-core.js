globalThis.KOS = globalThis.KOS || {};
/*
 * WhiskyBoss Everything — Office core（文件／簡報模型與轉換函式庫，純邏輯、無 DOM）
 * 文件格式 kdoc v1、簡報格式 kslides v1。所有公開 API 掛在 KOS.data.office，
 * 可在瀏覽器以一般 <script> 載入，也可在 Node vm 中 headless 測試。
 */
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.data = KOS.data || {};

  var VERSION = '1.0.0';
  var DOC_KIND = 'kdoc';
  var SLIDES_KIND = 'kslides';
  var FORMAT_VERSION = 1;

  var BLOCK_TYPES = ['heading', 'paragraph', 'list', 'table', 'image', 'quote',
    'code', 'divider', 'pagebreak', 'callout'];
  var ALIGNS = ['left', 'center', 'right', 'justify'];
  var PAGE_SIZES = ['A4', 'Letter', 'A5', 'Legal'];
  var ORIENTATIONS = ['portrait', 'landscape'];
  var TRANSITIONS = ['none', 'fade', 'slide', 'zoom', 'flip'];
  var ELEMENT_TYPES = ['text', 'shape', 'image', 'chart'];
  var SHAPES = ['rect', 'ellipse', 'triangle', 'line', 'arrow', 'diamond', 'star'];
  var CHART_KINDS = ['bar', 'line', 'pie'];
  var CALLOUT_KINDS = ['note', 'tip', 'warning', 'danger', 'info', 'success'];

  /* ---------------------------------------------------------- 基礎工具 */

  var uidCounter = 0;
  function uid(prefix) {
    uidCounter += 1;
    var rand = '';
    try {
      var buf = new Uint32Array(2);
      (globalThis.crypto || {}).getRandomValues &&
        globalThis.crypto.getRandomValues(buf);
      rand = buf[0].toString(36) + buf[1].toString(36);
    } catch (e) { rand = ''; }
    if (!rand || rand === '00') {
      rand = Math.floor(Math.random() * 0xffffffff).toString(36) +
        Math.floor(Math.random() * 0xffff).toString(36);
    }
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' +
      uidCounter.toString(36) + rand;
  }

  function nowISO() { return new Date().toISOString(); }
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isArr(v) { return Array.isArray(v); }
  function str(v, fallback) {
    if (v === null || v === undefined) return fallback || '';
    return String(v);
  }
  function num(v, fallback) {
    var n = Number(v);
    return isFinite(n) ? n : (fallback || 0);
  }
  function bool(v) { return v === true; }
  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function oneOf(v, list, fallback) {
    return list.indexOf(v) >= 0 ? v : fallback;
  }
  function clone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) {
      var a = new Array(v.length);
      for (var i = 0; i < v.length; i++) a[i] = clone(v[i]);
      return a;
    }
    var o = {};
    for (var k in v) {
      if (Object.prototype.hasOwnProperty.call(v, k)) o[k] = clone(v[k]);
    }
    return o;
  }
  function mergeDefaults(target, defaults) {
    var out = clone(defaults);
    if (!isObj(target)) return out;
    for (var k in target) {
      if (!Object.prototype.hasOwnProperty.call(target, k)) continue;
      if (isObj(out[k]) && isObj(target[k])) out[k] = mergeDefaults(target[k], out[k]);
      else if (target[k] !== undefined) out[k] = clone(target[k]);
    }
    return out;
  }

  function escapeHtml(s) {
    return str(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  function escapeAttr(s) { return escapeHtml(s); }

  // 只允許安全的連結協定，避免 javascript: 等注入匯出的 HTML。
  function safeUrl(url) {
    var u = str(url).trim();
    if (!u) return '';
    if (/^(https?:|mailto:|tel:|#|\/|\.\/|\.\.\/)/i.test(u)) return u;
    if (/^data:image\/(png|jpe?g|gif|webp|svg\+xml);/i.test(u)) return u;
    if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return '#';
    return u; // 相對路徑
  }
  // 顏色只接受 #hex、rgb()/rgba()/hsl() 與常用色名，其餘丟棄。
  function safeColor(c) {
    var v = str(c).trim();
    if (!v) return '';
    if (/^#[0-9a-f]{3,8}$/i.test(v)) return v;
    if (/^(rgb|rgba|hsl|hsla)\([\d\s.,%\/]+\)$/i.test(v)) return v;
    if (/^[a-z]{3,20}$/i.test(v)) return v.toLowerCase();
    return '';
  }
  function safeFontFamily(f) {
    var v = str(f).trim();
    if (!v) return '';
    // 移除會跳出 CSS 宣告的字元，保留字型名稱、逗號、引號與空白。
    return v.replace(/[<>{};()\\]/g, '').slice(0, 200);
  }
  function safeCssLength(v, fallback) {
    if (typeof v === 'number' && isFinite(v)) return v + 'px';
    var s = str(v).trim();
    if (/^-?\d+(\.\d+)?(px|pt|em|rem|%|mm|cm|in|vw|vh)$/.test(s)) return s;
    if (/^-?\d+(\.\d+)?$/.test(s)) return s + 'px';
    return fallback || '';
  }

  function formatDateTW(iso) {
    var d = iso ? new Date(iso) : new Date();
    if (isNaN(d.getTime())) return str(iso);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + ' 年 ' + (d.getMonth() + 1) + ' 月 ' + d.getDate() +
      ' 日 ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function fillPlaceholders(template, ctx) {
    return str(template).replace(/\{(title|author|date|page|pages)\}/g,
      function (m, key) {
        if (key === 'date') return formatDateTW(ctx.date);
        return str(ctx[key]);
      });
  }

  /* ---------------------------------------------------------- 文字量測 */

  var CJK_RE = /[㐀-鿿豈-﫿぀-ヿ가-힯]/;
  function isCJK(ch) { return CJK_RE.test(ch || ''); }

  // 中英混排字數：每個中日韓字算一字，拉丁文以空白切分的詞算一字，數字串算一字。
  function countWords(text) {
    var s = str(text);
    if (!s.trim()) return 0;
    var count = 0;
    var i = 0;
    while (i < s.length) {
      var ch = s[i];
      if (isCJK(ch)) { count += 1; i += 1; continue; }
      if (/[A-Za-z0-9]/.test(ch)) {
        count += 1;
        while (i < s.length && /[A-Za-z0-9'’._-]/.test(s[i])) i += 1;
        continue;
      }
      i += 1;
    }
    return count;
  }
  function countChars(text) { return Array.from(str(text)).length; }
  function countSentences(text) {
    var parts = str(text).split(/[。！？!?；;\n]+/).filter(function (p) {
      return p.trim().length > 0;
    });
    return parts.length;
  }

  /* ---------------------------------------------------------- Run 模型 */

  function createRun(text, style) {
    var s = isObj(style) ? style : {};
    return {
      text: str(text),
      bold: bool(s.bold),
      italic: bool(s.italic),
      underline: bool(s.underline),
      strike: bool(s.strike),
      code: bool(s.code),
      color: safeColor(s.color),
      bg: safeColor(s.bg),
      size: s.size ? clamp(num(s.size, 0), 6, 96) : 0,
      link: s.link ? safeUrl(s.link) : '',
      sup: bool(s.sup),
      sub: bool(s.sub)
    };
  }
  function normalizeRun(raw) {
    if (typeof raw === 'string') return createRun(raw);
    if (!isObj(raw)) return createRun('');
    return createRun(raw.text, raw);
  }
  function normalizeRuns(raw, fallbackText) {
    var runs = [];
    if (isArr(raw)) {
      for (var i = 0; i < raw.length; i++) {
        var r = normalizeRun(raw[i]);
        if (r.text) runs.push(r);
      }
    }
    if (!runs.length && fallbackText) runs.push(createRun(fallbackText));
    return mergeAdjacentRuns(runs);
  }
  function sameRunStyle(a, b) {
    return a.bold === b.bold && a.italic === b.italic &&
      a.underline === b.underline && a.strike === b.strike &&
      a.code === b.code && a.color === b.color && a.bg === b.bg &&
      a.size === b.size && a.link === b.link && a.sup === b.sup && a.sub === b.sub;
  }
  function mergeAdjacentRuns(runs) {
    var out = [];
    for (var i = 0; i < runs.length; i++) {
      var r = runs[i];
      if (!r.text) continue;
      var last = out[out.length - 1];
      if (last && sameRunStyle(last, r)) last.text += r.text;
      else out.push(clone(r));
    }
    return out;
  }
  function runsText(runs) {
    if (!isArr(runs)) return '';
    var s = '';
    for (var i = 0; i < runs.length; i++) s += str(runs[i] && runs[i].text);
    return s;
  }

  /* ---------------------------------------------------------- Block 模型 */

  function normalizeListItem(raw) {
    if (typeof raw === 'string') {
      return { text: raw, runs: normalizeRuns(null, raw), level: 0, checked: null };
    }
    var it = isObj(raw) ? raw : {};
    var runs = normalizeRuns(it.runs, it.text);
    return {
      text: runsText(runs) || str(it.text),
      runs: runs,
      level: clamp(Math.round(num(it.level, 0)), 0, 5),
      checked: (it.checked === true || it.checked === false) ? it.checked : null
    };
  }
  function normalizeTableRows(raw) {
    var rows = [];
    if (!isArr(raw)) return rows;
    var width = 0;
    for (var i = 0; i < raw.length; i++) {
      if (isArr(raw[i])) width = Math.max(width, raw[i].length);
    }
    for (var r = 0; r < raw.length; r++) {
      var row = [];
      var src = isArr(raw[r]) ? raw[r] : [raw[r]];
      for (var c = 0; c < width; c++) {
        var cell = src[c];
        if (isObj(cell)) row.push(str(cell.text));
        else row.push(str(cell));
      }
      rows.push(row);
    }
    return rows;
  }

  function createBlock(type, props) {
    var p = isObj(props) ? props : {};
    var t = oneOf(type || p.type, BLOCK_TYPES, 'paragraph');
    var block = {
      id: str(p.id) || uid('blk'),
      type: t,
      level: t === 'heading' ? clamp(Math.round(num(p.level, 1)), 1, 6) : 0,
      align: oneOf(p.align, ALIGNS, 'left'),
      runs: [],
      items: [],
      ordered: bool(p.ordered),
      rows: [],
      headerRow: p.headerRow !== false,
      src: '',
      alt: '',
      caption: '',
      width: 0,
      language: '',
      variant: oneOf(p.variant, CALLOUT_KINDS, 'note'),
      text: ''
    };
    if (t === 'list') {
      var items = isArr(p.items) ? p.items : [];
      if (!items.length && p.text) {
        items = str(p.text).split('\n').map(function (line) { return { text: line }; });
      }
      block.items = items.map(normalizeListItem);
      block.text = block.items.map(function (it) { return it.text; }).join('\n');
    } else if (t === 'table') {
      block.rows = normalizeTableRows(p.rows);
      if (!block.rows.length) block.rows = [['', ''], ['', '']];
      block.caption = str(p.caption);
      block.text = block.rows.map(function (r) { return r.join('\t'); }).join('\n');
    } else if (t === 'image') {
      block.src = safeUrl(p.src);
      block.alt = str(p.alt);
      block.caption = str(p.caption);
      block.width = clamp(num(p.width, 0), 0, 2000);
      block.text = block.alt;
    } else if (t === 'code') {
      block.language = str(p.language).replace(/[^a-zA-Z0-9+#.-]/g, '').slice(0, 30);
      block.text = str(p.text);
      block.runs = block.text ? [createRun(block.text, { code: true })] : [];
    } else if (t === 'divider' || t === 'pagebreak') {
      block.text = '';
    } else {
      block.runs = normalizeRuns(p.runs, p.text);
      block.text = runsText(block.runs);
      if (t === 'callout') block.caption = str(p.caption);
    }
    return block;
  }
  function normalizeBlock(raw) {
    if (typeof raw === 'string') return createBlock('paragraph', { text: raw });
    if (!isObj(raw)) return createBlock('paragraph', { text: '' });
    return createBlock(raw.type, raw);
  }
  function syncBlockText(block) {
    if (!isObj(block)) return block;
    if (block.type === 'list') {
      block.items = (block.items || []).map(normalizeListItem);
      block.text = block.items.map(function (it) { return it.text; }).join('\n');
    } else if (block.type === 'table') {
      block.rows = normalizeTableRows(block.rows);
      block.text = block.rows.map(function (r) { return r.join('\t'); }).join('\n');
    } else if (block.type === 'image') {
      block.text = str(block.alt);
    } else if (block.type === 'code') {
      if (block.runs && block.runs.length && !block.text) {
        block.text = runsText(block.runs);
      }
    } else if (block.type !== 'divider' && block.type !== 'pagebreak') {
      if (isArr(block.runs) && block.runs.length) block.text = runsText(block.runs);
      else if (block.text) block.runs = normalizeRuns(null, block.text);
    }
    return block;
  }
  function blockPlainText(block) {
    if (!isObj(block)) return '';
    switch (block.type) {
      case 'list':
        return (block.items || []).map(function (it) { return it.text; }).join('\n');
      case 'table':
        return (block.rows || []).map(function (r) { return r.join('\t'); }).join('\n');
      case 'image':
        return [block.alt, block.caption].filter(Boolean).join(' ');
      case 'divider': case 'pagebreak':
        return '';
      default:
        return block.runs && block.runs.length ? runsText(block.runs) : str(block.text);
    }
  }

  /* ---------------------------------------------------------- 文件模型 */

  var DOC_DEFAULTS = {
    kind: DOC_KIND,
    version: FORMAT_VERSION,
    title: '未命名文件',
    author: '',
    created: '',
    modified: '',
    header: '',
    footer: '',
    page: { size: 'A4', orientation: 'portrait', margin: 48 },
    styles: {
      fontFamily: '"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif',
      fontSize: 16,
      lineHeight: 1.7,
      color: '#1f2430',
      headingColor: '#111827',
      accent: '#2563eb'
    },
    blocks: []
  };

  function normalizeDoc(raw, opts) {
    var o = isObj(opts) ? opts : {};
    var doc = mergeDefaults(isObj(raw) ? raw : {}, DOC_DEFAULTS);
    doc.kind = DOC_KIND;
    doc.version = FORMAT_VERSION;
    doc.title = str(doc.title) || '未命名文件';
    doc.author = str(doc.author);
    doc.header = str(doc.header);
    doc.footer = str(doc.footer);
    if (!doc.created) doc.created = nowISO();
    if (!doc.modified || o.touch) doc.modified = nowISO();
    doc.page.size = oneOf(doc.page.size, PAGE_SIZES, 'A4');
    doc.page.orientation = oneOf(doc.page.orientation, ORIENTATIONS, 'portrait');
    doc.page.margin = clamp(num(doc.page.margin, 48), 0, 200);
    doc.styles.fontFamily = safeFontFamily(doc.styles.fontFamily) ||
      DOC_DEFAULTS.styles.fontFamily;
    doc.styles.fontSize = clamp(num(doc.styles.fontSize, 16), 8, 32);
    doc.styles.lineHeight = clamp(num(doc.styles.lineHeight, 1.7), 1, 3);
    doc.styles.color = safeColor(doc.styles.color) || DOC_DEFAULTS.styles.color;
    doc.styles.headingColor = safeColor(doc.styles.headingColor) ||
      DOC_DEFAULTS.styles.headingColor;
    doc.styles.accent = safeColor(doc.styles.accent) || DOC_DEFAULTS.styles.accent;
    var blocks = isArr(doc.blocks) ? doc.blocks : [];
    doc.blocks = blocks.map(normalizeBlock);
    // 保證 block id 唯一，TOC 與編輯操作才不會指錯對象。
    var seen = {};
    doc.blocks.forEach(function (b) {
      if (!b.id || seen[b.id]) b.id = uid('blk');
      seen[b.id] = true;
    });
    return doc;
  }

  function createDoc(opts) {
    if (typeof opts === 'string') opts = { title: opts };
    var o = isObj(opts) ? clone(opts) : {};
    if (o.template) {
      var tpl = findTemplate(o.template);
      if (tpl) {
        var fromTpl = tpl.create();
        if (o.title) fromTpl.title = o.title;
        if (o.author) fromTpl.author = o.author;
        return normalizeDoc(fromTpl, { touch: true });
      }
    }
    if (!o.blocks) {
      o.blocks = [
        createBlock('heading', { level: 1, text: o.title || '未命名文件' }),
        createBlock('paragraph', { text: '' })
      ];
    }
    var doc = normalizeDoc(o, { touch: true });
    doc.created = nowISO();
    doc.modified = doc.created;
    return doc;
  }

  /* ---------------------------------------------------------- 簡報模型 */

  function normalizeChart(raw) {
    var c = isObj(raw) ? raw : {};
    var data = [];
    if (isArr(c.data)) {
      for (var i = 0; i < c.data.length; i++) {
        var d = c.data[i];
        if (isObj(d)) data.push({ label: str(d.label), value: num(d.value, 0) });
        else if (typeof d === 'number') data.push({ label: String(i + 1), value: d });
      }
    }
    return { kind: oneOf(c.kind, CHART_KINDS, 'bar'), data: data };
  }
  function createElement(type, props) {
    var p = isObj(props) ? props : {};
    var t = oneOf(type || p.type, ELEMENT_TYPES, 'text');
    return {
      id: str(p.id) || uid('el'),
      type: t,
      x: clamp(num(p.x, 10), -50, 150),
      y: clamp(num(p.y, 10), -50, 150),
      w: clamp(num(p.w, 30), 1, 150),
      h: clamp(num(p.h, 12), 1, 150),
      text: str(p.text),
      fill: safeColor(p.fill),
      color: safeColor(p.color),
      fontSize: clamp(num(p.fontSize, 24), 8, 120),
      shape: oneOf(p.shape, SHAPES, 'rect'),
      src: safeUrl(p.src),
      alt: str(p.alt),
      chart: normalizeChart(p.chart),
      align: oneOf(p.align, ALIGNS, 'left'),
      bold: bool(p.bold),
      opacity: clamp(num(p.opacity === undefined ? 1 : p.opacity, 1), 0, 1),
      rotation: clamp(num(p.rotation, 0), -360, 360)
    };
  }
  function normalizeElement(raw) {
    if (!isObj(raw)) return createElement('text', { text: str(raw) });
    return createElement(raw.type, raw);
  }
  function normalizeBullet(raw) {
    if (typeof raw === 'string') return { text: raw, level: 0 };
    var b = isObj(raw) ? raw : {};
    return {
      text: str(b.text),
      level: clamp(Math.round(num(b.level, 0)), 0, 4),
      bold: bool(b.bold)
    };
  }
  function createSlide(props) {
    var p = isObj(props) ? props : {};
    var bullets = [];
    if (isArr(p.bullets)) bullets = p.bullets.map(normalizeBullet);
    else if (p.bullets) {
      bullets = str(p.bullets).split('\n').filter(Boolean).map(normalizeBullet);
    }
    var elements = isArr(p.elements) ? p.elements.map(normalizeElement) : [];
    var seen = {};
    elements.forEach(function (el) {
      if (!el.id || seen[el.id]) el.id = uid('el');
      seen[el.id] = true;
    });
    return {
      id: str(p.id) || uid('slide'),
      layout: str(p.layout) || 'title-content',
      title: str(p.title),
      subtitle: str(p.subtitle),
      bullets: bullets,
      body: str(p.body),
      notes: str(p.notes),
      background: safeColor(p.background),
      transition: oneOf(p.transition, TRANSITIONS, 'fade'),
      elements: elements
    };
  }
  function normalizeSlide(raw) {
    if (typeof raw === 'string') return createSlide({ title: raw });
    return createSlide(isObj(raw) ? raw : {});
  }

  var SLIDES_DEFAULTS = {
    kind: SLIDES_KIND,
    version: FORMAT_VERSION,
    title: '未命名簡報',
    author: '',
    created: '',
    modified: '',
    theme: 'midnight',
    slides: []
  };
  function normalizeSlides(raw, opts) {
    var o = isObj(opts) ? opts : {};
    var deck = mergeDefaults(isObj(raw) ? raw : {}, SLIDES_DEFAULTS);
    deck.kind = SLIDES_KIND;
    deck.version = FORMAT_VERSION;
    deck.title = str(deck.title) || '未命名簡報';
    deck.author = str(deck.author);
    if (!deck.created) deck.created = nowISO();
    if (!deck.modified || o.touch) deck.modified = nowISO();
    deck.theme = findTheme(deck.theme) ? deck.theme : 'midnight';
    var slides = isArr(deck.slides) ? deck.slides : [];
    deck.slides = slides.map(normalizeSlide);
    var seen = {};
    deck.slides.forEach(function (s) {
      if (!s.id || seen[s.id]) s.id = uid('slide');
      seen[s.id] = true;
      if (!findLayout(s.layout)) s.layout = 'title-content';
    });
    if (!deck.slides.length) {
      deck.slides = [createSlide({
        layout: 'title', title: deck.title, subtitle: deck.author || ''
      })];
    }
    return deck;
  }
  function createSlides(opts) {
    if (typeof opts === 'string') opts = { title: opts };
    var o = isObj(opts) ? clone(opts) : {};
    if (o.template) {
      var tpl = findSlideTemplate(o.template);
      if (tpl) {
        var fromTpl = tpl.create();
        if (o.title) fromTpl.title = o.title;
        if (o.author) fromTpl.author = o.author;
        if (o.theme) fromTpl.theme = o.theme;
        return normalizeSlides(fromTpl, { touch: true });
      }
    }
    if (!o.slides) {
      o.slides = [
        createSlide({
          layout: 'title', title: o.title || '未命名簡報',
          subtitle: o.author ? '報告人：' + o.author : ''
        }),
        createSlide({
          layout: 'title-content', title: '大綱',
          bullets: ['背景與目標', '主要內容', '結論與下一步']
        })
      ];
    }
    var deck = normalizeSlides(o, { touch: true });
    deck.created = nowISO();
    deck.modified = deck.created;
    return deck;
  }

  function touch(obj) {
    if (isObj(obj)) obj.modified = nowISO();
    return obj;
  }

  /* ---------------------------------------------------------- 序列化 */

  function parseSerialized(input, expectedKind, label) {
    var obj = input;
    if (typeof input === 'string') {
      var trimmed = input.trim();
      if (!trimmed) throw new Error(label + '內容為空，無法讀取。');
      try { obj = JSON.parse(trimmed); }
      catch (e) { throw new Error(label + '不是有效的 JSON 格式：' + e.message); }
    }
    if (!isObj(obj)) throw new Error(label + '格式錯誤：預期為物件。');
    if (obj.kind !== expectedKind) {
      throw new Error(label + '種類不符：預期 ' + expectedKind +
        '，實際為 ' + str(obj.kind || '（未標示）') + '。');
    }
    var v = obj.version === undefined ? 0 : num(obj.version, NaN);
    if (!isFinite(v) || v < 0) throw new Error(label + '版本標示無效。');
    if (v > FORMAT_VERSION) {
      throw new Error(label + '版本 ' + v + ' 高於目前支援的版本 ' +
        FORMAT_VERSION + '，請更新程式後再開啟。');
    }
    return { obj: clone(obj), fromVersion: v };
  }
  function serializeDoc(doc) {
    var clean = normalizeDoc(doc);
    return JSON.stringify(clean, null, 2);
  }
  function deserializeDoc(input) {
    var parsed = parseSerialized(input, DOC_KIND, '文件');
    var raw = parsed.obj;
    // v0 舊格式遷移：content 字串段落、fontSize 頂層欄位、無 page/styles。
    if (parsed.fromVersion === 0) {
      if (!isArr(raw.blocks) && typeof raw.content === 'string') {
        raw.blocks = raw.content.split(/\n{2,}/).map(function (para) {
          return { type: 'paragraph', text: para.replace(/\n/g, ' ') };
        });
      }
      if (raw.fontSize && !raw.styles) raw.styles = { fontSize: raw.fontSize };
      if (raw.pageSize && !raw.page) raw.page = { size: raw.pageSize };
      delete raw.content;
      delete raw.fontSize;
      delete raw.pageSize;
    }
    if (!isArr(raw.blocks)) throw new Error('文件缺少 blocks 陣列，格式損壞。');
    return normalizeDoc(raw);
  }
  function serializeSlides(deck) {
    var clean = normalizeSlides(deck);
    return JSON.stringify(clean, null, 2);
  }
  function deserializeSlides(input) {
    var parsed = parseSerialized(input, SLIDES_KIND, '簡報');
    var raw = parsed.obj;
    if (parsed.fromVersion === 0) {
      // v0：每張投影片只有 heading 與 points 字串陣列。
      if (isArr(raw.slides)) {
        raw.slides = raw.slides.map(function (s) {
          if (!isObj(s)) return s;
          return {
            layout: s.layout || 'title-content',
            title: s.title || s.heading || '',
            subtitle: s.subtitle || '',
            bullets: s.bullets || s.points || [],
            body: s.body || '',
            notes: s.notes || s.speakerNotes || '',
            transition: s.transition || 'fade',
            elements: s.elements || []
          };
        });
      }
      if (raw.themeName && !raw.theme) raw.theme = raw.themeName;
      delete raw.themeName;
    }
    if (!isArr(raw.slides)) throw new Error('簡報缺少 slides 陣列，格式損壞。');
    return normalizeSlides(raw);
  }
  function validateDoc(doc) {
    var errors = [];
    if (!isObj(doc)) return { ok: false, errors: ['文件不是物件。'] };
    if (doc.kind !== DOC_KIND) errors.push('kind 應為 kdoc。');
    if (!isArr(doc.blocks)) errors.push('blocks 應為陣列。');
    else doc.blocks.forEach(function (b, i) {
      if (!isObj(b) || BLOCK_TYPES.indexOf(b.type) < 0) {
        errors.push('第 ' + (i + 1) + ' 個區塊類型無效。');
      }
    });
    return { ok: errors.length === 0, errors: errors };
  }
  function validateSlides(deck) {
    var errors = [];
    if (!isObj(deck)) return { ok: false, errors: ['簡報不是物件。'] };
    if (deck.kind !== SLIDES_KIND) errors.push('kind 應為 kslides。');
    if (!isArr(deck.slides) || !deck.slides.length) errors.push('slides 至少需一張。');
    else deck.slides.forEach(function (s, i) {
      if (!isObj(s)) errors.push('第 ' + (i + 1) + ' 張投影片格式無效。');
      else if (TRANSITIONS.indexOf(s.transition || 'fade') < 0) {
        errors.push('第 ' + (i + 1) + ' 張投影片轉場效果無效。');
      }
    });
    return { ok: errors.length === 0, errors: errors };
  }

  /* ---------------------------------------------------------- 統計與目錄 */

  function docToPlainText(doc, opts) {
    var o = isObj(opts) ? opts : {};
    var d = normalizeDoc(doc);
    var lines = [];
    if (o.includeTitle !== false && d.title) lines.push(d.title, '');
    d.blocks.forEach(function (block) {
      if (block.type === 'divider') { lines.push('─'.repeat(24)); return; }
      if (block.type === 'pagebreak') { lines.push('\f'); return; }
      if (block.type === 'list') {
        block.items.forEach(function (it, i) {
          var marker = block.ordered ? (i + 1) + '. ' : '• ';
          if (it.checked !== null) marker = it.checked ? '☑ ' : '☐ ';
          lines.push('  '.repeat(it.level) + marker + it.text);
        });
        return;
      }
      if (block.type === 'table') {
        block.rows.forEach(function (row) { lines.push(row.join(' | ')); });
        return;
      }
      if (block.type === 'image') {
        lines.push('[圖片：' + (block.alt || block.src || '未命名') + ']' +
          (block.caption ? ' ' + block.caption : ''));
        return;
      }
      var text = blockPlainText(block);
      if (block.type === 'quote') {
        text.split('\n').forEach(function (l) { lines.push('│ ' + l); });
      } else if (text || block.type === 'paragraph') {
        lines.push(text);
      }
    });
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }

  function docStats(doc) {
    var d = normalizeDoc(doc);
    var stats = {
      blocks: d.blocks.length, paragraphs: 0, headings: 0, lists: 0,
      listItems: 0, tables: 0, tableRows: 0, images: 0, quotes: 0,
      codeBlocks: 0, callouts: 0, dividers: 0, pagebreaks: 0,
      words: 0, chars: 0, charsNoSpace: 0, sentences: 0,
      readingMinutes: 0, speakingMinutes: 0
    };
    var allText = [];
    d.blocks.forEach(function (block) {
      switch (block.type) {
        case 'paragraph': stats.paragraphs += 1; break;
        case 'heading': stats.headings += 1; break;
        case 'list':
          stats.lists += 1;
          stats.listItems += block.items.length;
          break;
        case 'table':
          stats.tables += 1;
          stats.tableRows += block.rows.length;
          break;
        case 'image': stats.images += 1; break;
        case 'quote': stats.quotes += 1; break;
        case 'code': stats.codeBlocks += 1; break;
        case 'callout': stats.callouts += 1; break;
        case 'divider': stats.dividers += 1; break;
        case 'pagebreak': stats.pagebreaks += 1; break;
      }
      var text = blockPlainText(block);
      if (text) allText.push(text);
    });
    var joined = allText.join('\n');
    stats.words = countWords(joined);
    stats.chars = countChars(joined);
    stats.charsNoSpace = countChars(joined.replace(/\s/g, ''));
    stats.sentences = countSentences(joined);
    // 中文閱讀約每分鐘 400–500 字；朗讀約每分鐘 240 字。
    stats.readingMinutes = stats.charsNoSpace === 0 ? 0 :
      Math.max(1, Math.ceil(stats.charsNoSpace / 450));
    stats.speakingMinutes = stats.charsNoSpace === 0 ? 0 :
      Math.max(1, Math.ceil(stats.charsNoSpace / 240));
    stats.avgSentenceChars = stats.sentences ?
      Math.round(stats.charsNoSpace / stats.sentences * 10) / 10 : 0;
    return stats;
  }

  function buildTOC(doc, opts) {
    var o = isObj(opts) ? opts : {};
    var maxLevel = clamp(Math.round(num(o.maxLevel, 6)), 1, 6);
    var d = normalizeDoc(doc);
    var toc = [];
    var counters = [0, 0, 0, 0, 0, 0, 0];
    d.blocks.forEach(function (block, index) {
      if (block.type !== 'heading' || block.level > maxLevel) return;
      var text = blockPlainText(block).trim();
      if (!text) return;
      counters[block.level] += 1;
      for (var l = block.level + 1; l <= 6; l++) counters[l] = 0;
      var numbering = counters.slice(1, block.level + 1)
        .map(function (n) { return n || 1; }).join('.');
      toc.push({
        level: block.level,
        text: text,
        blockId: block.id,
        index: index,
        numbering: numbering,
        anchor: 'heading-' + block.id
      });
    });
    return toc;
  }
  function docOutline(doc) {
    // 將標題階層整理成巢狀樹，方便側邊大綱面板渲染。
    var toc = buildTOC(doc);
    var root = { level: 0, text: '', children: [] };
    var stack = [root];
    toc.forEach(function (item) {
      var node = {
        level: item.level, text: item.text, blockId: item.blockId,
        index: item.index, numbering: item.numbering, children: []
      };
      while (stack.length > 1 && stack[stack.length - 1].level >= item.level) {
        stack.pop();
      }
      stack[stack.length - 1].children.push(node);
      stack.push(node);
    });
    return root.children;
  }

  function slidesStats(deck) {
    var d = normalizeSlides(deck);
    var stats = {
      slides: d.slides.length, bullets: 0, words: 0, chars: 0,
      notesWords: 0, notesChars: 0, elements: 0, textElements: 0,
      shapes: 0, images: 0, charts: 0, layoutsUsed: {},
      transitionsUsed: {}, estimatedMinutes: 0
    };
    var texts = [];
    var notes = [];
    d.slides.forEach(function (slide) {
      stats.bullets += slide.bullets.length;
      stats.layoutsUsed[slide.layout] = (stats.layoutsUsed[slide.layout] || 0) + 1;
      stats.transitionsUsed[slide.transition] =
        (stats.transitionsUsed[slide.transition] || 0) + 1;
      texts.push(slide.title, slide.subtitle, slide.body);
      slide.bullets.forEach(function (b) { texts.push(b.text); });
      notes.push(slide.notes);
      slide.elements.forEach(function (el) {
        stats.elements += 1;
        if (el.type === 'text') { stats.textElements += 1; texts.push(el.text); }
        if (el.type === 'shape') stats.shapes += 1;
        if (el.type === 'image') stats.images += 1;
        if (el.type === 'chart') stats.charts += 1;
      });
    });
    var joined = texts.filter(Boolean).join('\n');
    var notesJoined = notes.filter(Boolean).join('\n');
    stats.words = countWords(joined);
    stats.chars = countChars(joined.replace(/\s/g, ''));
    stats.notesWords = countWords(notesJoined);
    stats.notesChars = countChars(notesJoined.replace(/\s/g, ''));
    // 經驗估計：每張投影片至少約 40 秒，講稿每分鐘約 240 字。
    var byNotes = stats.notesChars / 240;
    var bySlides = stats.slides * 0.75;
    stats.estimatedMinutes = Math.round(Math.max(byNotes, bySlides) * 10) / 10;
    stats.avgBulletsPerSlide = stats.slides ?
      Math.round(stats.bullets / stats.slides * 10) / 10 : 0;
    return stats;
  }

  /* ---------------------------------------------------------- 尋找與取代 */

  function findMatches(text, find, opts) {
    var o = isObj(opts) ? opts : {};
    var hay = str(text);
    var needle = str(find);
    var matches = [];
    if (!needle || !hay) return matches;
    var hayCmp = o.caseSensitive ? hay : hay.toLowerCase();
    var needleCmp = o.caseSensitive ? needle : needle.toLowerCase();
    var pos = 0;
    while (pos <= hayCmp.length - needleCmp.length) {
      var idx = hayCmp.indexOf(needleCmp, pos);
      if (idx < 0) break;
      var end = idx + needleCmp.length;
      if (o.wholeWord) {
        var before = idx > 0 ? hay[idx - 1] : '';
        var after = end < hay.length ? hay[end] : '';
        if (/[A-Za-z0-9_]/.test(before) || /[A-Za-z0-9_]/.test(after)) {
          pos = idx + 1;
          continue;
        }
      }
      matches.push({ start: idx, end: end });
      pos = end;
    }
    return matches;
  }
  function replaceInString(text, find, replace, opts) {
    var matches = findMatches(text, find, opts);
    if (!matches.length) return { text: str(text), count: 0 };
    var out = '';
    var cursor = 0;
    matches.forEach(function (m) {
      out += str(text).slice(cursor, m.start) + str(replace);
      cursor = m.end;
    });
    out += str(text).slice(cursor);
    return { text: out, count: matches.length };
  }
  // 在 runs 陣列中取代，即使關鍵字跨越不同格式的 run 也能處理，
  // 取代文字繼承第一個被取代字元的格式。
  function replaceInRuns(runs, find, replace, opts) {
    var flat = runsText(runs);
    var matches = findMatches(flat, find, opts);
    if (!matches.length) return { runs: runs, count: 0 };
    var charRuns = [];
    runs.forEach(function (r) {
      for (var i = 0; i < r.text.length; i++) charRuns.push(r);
    });
    var out = [];
    var cursor = 0;
    function pushSegment(start, end, overrideText) {
      if (end <= start && !overrideText) return;
      var styleRun = charRuns[Math.min(start, charRuns.length - 1)] || createRun('');
      var text = overrideText !== undefined ? overrideText : flat.slice(start, end);
      if (!text) return;
      if (overrideText !== undefined || start === end) {
        var single = clone(styleRun);
        single.text = text;
        out.push(single);
        return;
      }
      var segStart = start;
      for (var i = start + 1; i <= end; i++) {
        if (i === end || charRuns[i] !== charRuns[segStart]) {
          var piece = clone(charRuns[segStart]);
          piece.text = flat.slice(segStart, i);
          out.push(piece);
          segStart = i;
        }
      }
    }
    matches.forEach(function (m) {
      pushSegment(cursor, m.start);
      pushSegment(m.start, m.end, str(replace));
      cursor = m.end;
    });
    pushSegment(cursor, flat.length);
    return { runs: mergeAdjacentRuns(out), count: matches.length };
  }

  /* ---------------------------------------------------------- 文件操作 */

  function ensureDoc(doc) {
    if (!isObj(doc) || !isArr(doc.blocks)) {
      throw new Error('文件格式無效：缺少 blocks 陣列。');
    }
    return doc;
  }
  function blockIndex(doc, idOrIndex) {
    ensureDoc(doc);
    if (typeof idOrIndex === 'number') {
      return idOrIndex >= 0 && idOrIndex < doc.blocks.length ? idOrIndex : -1;
    }
    for (var i = 0; i < doc.blocks.length; i++) {
      if (doc.blocks[i].id === idOrIndex) return i;
    }
    return -1;
  }

  var docOps = {
    createBlock: createBlock,
    getBlock: function (doc, idOrIndex) {
      var i = blockIndex(doc, idOrIndex);
      return i < 0 ? null : doc.blocks[i];
    },
    indexOf: function (doc, id) { return blockIndex(doc, id); },
    addBlock: function (doc, block, index) {
      ensureDoc(doc);
      var b = normalizeBlock(block);
      if (doc.blocks.some(function (x) { return x.id === b.id; })) b.id = uid('blk');
      var at = index === undefined || index === null ? doc.blocks.length :
        clamp(Math.round(num(index, doc.blocks.length)), 0, doc.blocks.length);
      doc.blocks.splice(at, 0, b);
      touch(doc);
      return b;
    },
    insertBlockAfter: function (doc, afterId, block) {
      var i = blockIndex(doc, afterId);
      return docOps.addBlock(doc, block, i < 0 ? doc.blocks.length : i + 1);
    },
    insertBlockBefore: function (doc, beforeId, block) {
      var i = blockIndex(doc, beforeId);
      return docOps.addBlock(doc, block, i < 0 ? 0 : i);
    },
    removeBlock: function (doc, idOrIndex) {
      var i = blockIndex(doc, idOrIndex);
      if (i < 0) return null;
      var removed = doc.blocks.splice(i, 1)[0];
      touch(doc);
      return removed;
    },
    moveBlock: function (doc, idOrIndex, toIndex) {
      var from = blockIndex(doc, idOrIndex);
      if (from < 0) return false;
      var to = clamp(Math.round(num(toIndex, from)), 0, doc.blocks.length - 1);
      if (from === to) return true;
      var item = doc.blocks.splice(from, 1)[0];
      doc.blocks.splice(to, 0, item);
      touch(doc);
      return true;
    },
    moveBlockUp: function (doc, idOrIndex) {
      var i = blockIndex(doc, idOrIndex);
      return i > 0 ? docOps.moveBlock(doc, i, i - 1) : false;
    },
    moveBlockDown: function (doc, idOrIndex) {
      var i = blockIndex(doc, idOrIndex);
      return i >= 0 && i < doc.blocks.length - 1 ?
        docOps.moveBlock(doc, i, i + 1) : false;
    },
    duplicateBlock: function (doc, idOrIndex) {
      var i = blockIndex(doc, idOrIndex);
      if (i < 0) return null;
      var copy = clone(doc.blocks[i]);
      copy.id = uid('blk');
      doc.blocks.splice(i + 1, 0, copy);
      touch(doc);
      return copy;
    },
    updateBlock: function (doc, idOrIndex, patch) {
      var i = blockIndex(doc, idOrIndex);
      if (i < 0 || !isObj(patch)) return null;
      var merged = mergeDefaults(patch, doc.blocks[i]);
      merged.id = doc.blocks[i].id;
      doc.blocks[i] = syncBlockText(normalizeBlock(merged));
      doc.blocks[i].id = merged.id;
      touch(doc);
      return doc.blocks[i];
    },
    setBlockText: function (doc, idOrIndex, text) {
      var block = docOps.getBlock(doc, idOrIndex);
      if (!block) return null;
      if (block.type === 'list') {
        block.items = str(text).split('\n').map(function (l) {
          return { text: l, runs: normalizeRuns(null, l), level: 0, checked: null };
        });
      } else if (block.type === 'table' || block.type === 'image') {
        if (block.type === 'image') block.alt = str(text);
      } else {
        block.runs = normalizeRuns(null, text);
        block.text = str(text);
      }
      syncBlockText(block);
      touch(doc);
      return block;
    },
    setAlign: function (doc, idOrIndex, align) {
      var block = docOps.getBlock(doc, idOrIndex);
      if (!block) return null;
      block.align = oneOf(align, ALIGNS, 'left');
      touch(doc);
      return block;
    },
    setHeadingLevel: function (doc, idOrIndex, level) {
      var block = docOps.getBlock(doc, idOrIndex);
      if (!block) return null;
      block.type = 'heading';
      block.level = clamp(Math.round(num(level, 1)), 1, 6);
      touch(doc);
      return block;
    },
    convertBlock: function (doc, idOrIndex, newType) {
      var i = blockIndex(doc, idOrIndex);
      if (i < 0) return null;
      var old = doc.blocks[i];
      var text = blockPlainText(old);
      var next = createBlock(newType, {
        id: old.id, text: text, runs: old.runs, align: old.align,
        level: old.level || 1, items: old.items, ordered: old.ordered,
        rows: old.rows, src: old.src, alt: old.alt, caption: old.caption,
        language: old.language
      });
      if (next.type === 'list' && !next.items.length && text) {
        next.items = text.split('\n').map(normalizeListItem);
        syncBlockText(next);
      }
      doc.blocks[i] = next;
      touch(doc);
      return next;
    },
    splitBlock: function (doc, idOrIndex, offset) {
      var i = blockIndex(doc, idOrIndex);
      if (i < 0) return null;
      var block = doc.blocks[i];
      var text = blockPlainText(block);
      var at = clamp(Math.round(num(offset, text.length)), 0, text.length);
      var head = text.slice(0, at);
      var tail = text.slice(at);
      docOps.setBlockText(doc, i, head);
      var secondType = block.type === 'heading' ? 'paragraph' : block.type;
      var second = createBlock(secondType, {
        text: tail, align: block.align, level: block.level,
        language: block.language, ordered: block.ordered
      });
      doc.blocks.splice(i + 1, 0, second);
      touch(doc);
      return second;
    },
    mergeWithNext: function (doc, idOrIndex) {
      var i = blockIndex(doc, idOrIndex);
      if (i < 0 || i >= doc.blocks.length - 1) return null;
      var a = doc.blocks[i];
      var b = doc.blocks[i + 1];
      if (a.type === 'table' || b.type === 'table' ||
          a.type === 'image' || b.type === 'image') return null;
      var sep = a.type === 'list' || b.type === 'list' ? '\n' : '';
      docOps.setBlockText(doc, i, blockPlainText(a) + sep + blockPlainText(b));
      doc.blocks.splice(i + 1, 1);
      touch(doc);
      return a;
    },
    clearFormatting: function (doc, idOrIndex) {
      var targets = idOrIndex === undefined ? doc.blocks :
        [docOps.getBlock(doc, idOrIndex)].filter(Boolean);
      targets.forEach(function (block) {
        if (isArr(block.runs)) {
          block.runs = block.runs.map(function (r) { return createRun(r.text); });
        }
        if (isArr(block.items)) {
          block.items.forEach(function (it) {
            it.runs = [createRun(it.text)];
          });
        }
      });
      touch(doc);
      return targets.length;
    },
    applyRunStyle: function (doc, idOrIndex, style) {
      var block = docOps.getBlock(doc, idOrIndex);
      if (!block || !isObj(style)) return null;
      function apply(runs) {
        return runs.map(function (r) {
          var merged = clone(r);
          for (var k in style) merged[k] = style[k];
          return normalizeRun(merged);
        });
      }
      if (block.runs) block.runs = mergeAdjacentRuns(apply(block.runs));
      if (block.items) {
        block.items.forEach(function (it) {
          it.runs = mergeAdjacentRuns(apply(it.runs || []));
        });
      }
      syncBlockText(block);
      touch(doc);
      return block;
    },
    findReplace: function (doc, find, replace, opts) {
      ensureDoc(doc);
      var o = isObj(opts) ? opts : {};
      var total = 0;
      doc.blocks.forEach(function (block) {
        if (block.type === 'list') {
          block.items.forEach(function (it) {
            var res = replaceInRuns(it.runs || [], find, replace, o);
            if (res.count) {
              it.runs = res.runs;
              it.text = runsText(res.runs);
              total += res.count;
            }
          });
        } else if (block.type === 'table') {
          block.rows = block.rows.map(function (row) {
            return row.map(function (cell) {
              var res = replaceInString(cell, find, replace, o);
              total += res.count;
              return res.text;
            });
          });
          var cap = replaceInString(block.caption, find, replace, o);
          block.caption = cap.text;
          total += cap.count;
        } else if (block.type === 'image') {
          ['alt', 'caption'].forEach(function (field) {
            var res = replaceInString(block[field], find, replace, o);
            block[field] = res.text;
            total += res.count;
          });
        } else if (block.type === 'code') {
          var res2 = replaceInString(block.text, find, replace, o);
          block.text = res2.text;
          block.runs = block.text ? [createRun(block.text, { code: true })] : [];
          total += res2.count;
        } else if (isArr(block.runs) && block.runs.length) {
          var res3 = replaceInRuns(block.runs, find, replace, o);
          if (res3.count) {
            block.runs = res3.runs;
            total += res3.count;
          }
        }
        syncBlockText(block);
      });
      if (o.includeTitle) {
        var t = replaceInString(doc.title, find, replace, o);
        doc.title = t.text;
        total += t.count;
      }
      if (total) touch(doc);
      return total;
    },
    findAll: function (doc, find, opts) {
      ensureDoc(doc);
      var results = [];
      doc.blocks.forEach(function (block, index) {
        var text = blockPlainText(block);
        findMatches(text, find, opts).forEach(function (m) {
          results.push({
            blockId: block.id, blockIndex: index, type: block.type,
            start: m.start, end: m.end,
            context: text.slice(Math.max(0, m.start - 20), m.end + 20)
          });
        });
      });
      return results;
    },
    wordCount: function (doc) { return docStats(doc).words; },
    charCount: function (doc) { return docStats(doc).chars; },
    addListItem: function (doc, idOrIndex, item, at) {
      var block = docOps.getBlock(doc, idOrIndex);
      if (!block || block.type !== 'list') return null;
      var entry = normalizeListItem(item);
      var pos = at === undefined ? block.items.length :
        clamp(Math.round(num(at, block.items.length)), 0, block.items.length);
      block.items.splice(pos, 0, entry);
      syncBlockText(block);
      touch(doc);
      return entry;
    },
    removeListItem: function (doc, idOrIndex, itemIndex) {
      var block = docOps.getBlock(doc, idOrIndex);
      if (!block || block.type !== 'list') return null;
      if (itemIndex < 0 || itemIndex >= block.items.length) return null;
      var removed = block.items.splice(itemIndex, 1)[0];
      syncBlockText(block);
      touch(doc);
      return removed;
    },
    toggleChecked: function (doc, idOrIndex, itemIndex) {
      var block = docOps.getBlock(doc, idOrIndex);
      if (!block || block.type !== 'list' || !block.items[itemIndex]) return null;
      var item = block.items[itemIndex];
      item.checked = item.checked === true ? false : true;
      touch(doc);
      return item;
    },
    indentListItem: function (doc, idOrIndex, itemIndex, delta) {
      var block = docOps.getBlock(doc, idOrIndex);
      if (!block || block.type !== 'list' || !block.items[itemIndex]) return null;
      var item = block.items[itemIndex];
      item.level = clamp(item.level + (delta === undefined ? 1 : num(delta, 0)), 0, 5);
      touch(doc);
      return item;
    },
    addTableRow: function (doc, idOrIndex, cells, at) {
      var block = docOps.getBlock(doc, idOrIndex);
      if (!block || block.type !== 'table') return null;
      var width = block.rows.length ? block.rows[0].length : (cells || []).length;
      var row = [];
      for (var i = 0; i < width; i++) row.push(str((cells || [])[i]));
      var pos = at === undefined ? block.rows.length :
        clamp(Math.round(num(at, block.rows.length)), 0, block.rows.length);
      block.rows.splice(pos, 0, row);
      syncBlockText(block);
      touch(doc);
      return row;
    },
    removeTableRow: function (doc, idOrIndex, rowIndex) {
      var block = docOps.getBlock(doc, idOrIndex);
      if (!block || block.type !== 'table') return null;
      if (rowIndex < 0 || rowIndex >= block.rows.length) return null;
      var removed = block.rows.splice(rowIndex, 1)[0];
      syncBlockText(block);
      touch(doc);
      return removed;
    },
    addTableColumn: function (doc, idOrIndex, header, at) {
      var block = docOps.getBlock(doc, idOrIndex);
      if (!block || block.type !== 'table') return null;
      var width = block.rows.length ? block.rows[0].length : 0;
      var pos = at === undefined ? width :
        clamp(Math.round(num(at, width)), 0, width);
      block.rows.forEach(function (row, r) {
        row.splice(pos, 0, r === 0 && block.headerRow ? str(header) : '');
      });
      syncBlockText(block);
      touch(doc);
      return pos;
    },
    removeTableColumn: function (doc, idOrIndex, colIndex) {
      var block = docOps.getBlock(doc, idOrIndex);
      if (!block || block.type !== 'table') return false;
      var width = block.rows.length ? block.rows[0].length : 0;
      if (colIndex < 0 || colIndex >= width || width <= 1) return false;
      block.rows.forEach(function (row) { row.splice(colIndex, 1); });
      syncBlockText(block);
      touch(doc);
      return true;
    },
    setTableCell: function (doc, idOrIndex, row, col, text) {
      var block = docOps.getBlock(doc, idOrIndex);
      if (!block || block.type !== 'table') return false;
      if (!block.rows[row] || col < 0 || col >= block.rows[row].length) return false;
      block.rows[row][col] = str(text);
      syncBlockText(block);
      touch(doc);
      return true;
    },
    sortTable: function (doc, idOrIndex, colIndex, descending) {
      var block = docOps.getBlock(doc, idOrIndex);
      if (!block || block.type !== 'table' || block.rows.length < 2) return false;
      var head = block.headerRow ? block.rows.slice(0, 1) : [];
      var body = block.rows.slice(head.length);
      body.sort(function (a, b) {
        var av = str(a[colIndex]);
        var bv = str(b[colIndex]);
        var an = parseFloat(av.replace(/,/g, ''));
        var bn = parseFloat(bv.replace(/,/g, ''));
        var cmp = isFinite(an) && isFinite(bn) && av.trim() && bv.trim() ?
          an - bn : av.localeCompare(bv, 'zh-Hant');
        return descending ? -cmp : cmp;
      });
      block.rows = head.concat(body);
      syncBlockText(block);
      touch(doc);
      return true;
    },
    clear: function (doc) {
      ensureDoc(doc);
      doc.blocks = [createBlock('paragraph', { text: '' })];
      touch(doc);
      return doc;
    },
    appendText: function (doc, text) {
      ensureDoc(doc);
      var paras = str(text).split(/\n{2,}/);
      paras.forEach(function (para) {
        if (para.trim()) {
          doc.blocks.push(createBlock('paragraph', {
            text: para.replace(/\n/g, ' ')
          }));
        }
      });
      touch(doc);
      return doc;
    }
  };

  /* ---------------------------------------------------------- 簡報操作 */

  function ensureSlides(deck) {
    if (!isObj(deck) || !isArr(deck.slides)) {
      throw new Error('簡報格式無效：缺少 slides 陣列。');
    }
    return deck;
  }
  function slideIndex(deck, idOrIndex) {
    ensureSlides(deck);
    if (typeof idOrIndex === 'number') {
      return idOrIndex >= 0 && idOrIndex < deck.slides.length ? idOrIndex : -1;
    }
    for (var i = 0; i < deck.slides.length; i++) {
      if (deck.slides[i].id === idOrIndex) return i;
    }
    return -1;
  }
  function elementIndex(slide, idOrIndex) {
    if (!isObj(slide) || !isArr(slide.elements)) return -1;
    if (typeof idOrIndex === 'number') {
      return idOrIndex >= 0 && idOrIndex < slide.elements.length ? idOrIndex : -1;
    }
    for (var i = 0; i < slide.elements.length; i++) {
      if (slide.elements[i].id === idOrIndex) return i;
    }
    return -1;
  }

  var slideOps = {
    createSlide: createSlide,
    createElement: createElement,
    getSlide: function (deck, idOrIndex) {
      var i = slideIndex(deck, idOrIndex);
      return i < 0 ? null : deck.slides[i];
    },
    indexOf: function (deck, id) { return slideIndex(deck, id); },
    addSlide: function (deck, slide, index) {
      ensureSlides(deck);
      var s = normalizeSlide(slide || {});
      if (deck.slides.some(function (x) { return x.id === s.id; })) s.id = uid('slide');
      var at = index === undefined || index === null ? deck.slides.length :
        clamp(Math.round(num(index, deck.slides.length)), 0, deck.slides.length);
      deck.slides.splice(at, 0, s);
      touch(deck);
      return s;
    },
    insertSlideAfter: function (deck, afterId, slide) {
      var i = slideIndex(deck, afterId);
      return slideOps.addSlide(deck, slide, i < 0 ? deck.slides.length : i + 1);
    },
    removeSlide: function (deck, idOrIndex) {
      var i = slideIndex(deck, idOrIndex);
      if (i < 0) return null;
      if (deck.slides.length <= 1) {
        throw new Error('簡報至少需要保留一張投影片。');
      }
      var removed = deck.slides.splice(i, 1)[0];
      touch(deck);
      return removed;
    },
    moveSlide: function (deck, idOrIndex, toIndex) {
      var from = slideIndex(deck, idOrIndex);
      if (from < 0) return false;
      var to = clamp(Math.round(num(toIndex, from)), 0, deck.slides.length - 1);
      if (from === to) return true;
      var item = deck.slides.splice(from, 1)[0];
      deck.slides.splice(to, 0, item);
      touch(deck);
      return true;
    },
    moveSlideUp: function (deck, idOrIndex) {
      var i = slideIndex(deck, idOrIndex);
      return i > 0 ? slideOps.moveSlide(deck, i, i - 1) : false;
    },
    moveSlideDown: function (deck, idOrIndex) {
      var i = slideIndex(deck, idOrIndex);
      return i >= 0 && i < deck.slides.length - 1 ?
        slideOps.moveSlide(deck, i, i + 1) : false;
    },
    duplicateSlide: function (deck, idOrIndex) {
      var i = slideIndex(deck, idOrIndex);
      if (i < 0) return null;
      var copy = clone(deck.slides[i]);
      copy.id = uid('slide');
      copy.elements.forEach(function (el) { el.id = uid('el'); });
      deck.slides.splice(i + 1, 0, copy);
      touch(deck);
      return copy;
    },
    updateSlide: function (deck, idOrIndex, patch) {
      var i = slideIndex(deck, idOrIndex);
      if (i < 0 || !isObj(patch)) return null;
      var merged = mergeDefaults(patch, deck.slides[i]);
      merged.id = deck.slides[i].id;
      deck.slides[i] = normalizeSlide(merged);
      deck.slides[i].id = merged.id;
      touch(deck);
      return deck.slides[i];
    },
    setTheme: function (deck, themeId) {
      ensureSlides(deck);
      if (!findTheme(themeId)) throw new Error('找不到主題：' + str(themeId));
      deck.theme = themeId;
      touch(deck);
      return deck;
    },
    setTransitionAll: function (deck, transition) {
      ensureSlides(deck);
      var t = oneOf(transition, TRANSITIONS, null);
      if (!t) throw new Error('轉場效果無效：' + str(transition));
      deck.slides.forEach(function (s) { s.transition = t; });
      touch(deck);
      return deck.slides.length;
    },
    addBullet: function (deck, idOrIndex, bullet, at) {
      var slide = slideOps.getSlide(deck, idOrIndex);
      if (!slide) return null;
      var entry = normalizeBullet(bullet);
      var pos = at === undefined ? slide.bullets.length :
        clamp(Math.round(num(at, slide.bullets.length)), 0, slide.bullets.length);
      slide.bullets.splice(pos, 0, entry);
      touch(deck);
      return entry;
    },
    removeBullet: function (deck, idOrIndex, bulletIndex) {
      var slide = slideOps.getSlide(deck, idOrIndex);
      if (!slide || bulletIndex < 0 || bulletIndex >= slide.bullets.length) return null;
      var removed = slide.bullets.splice(bulletIndex, 1)[0];
      touch(deck);
      return removed;
    },
    updateBullet: function (deck, idOrIndex, bulletIndex, patch) {
      var slide = slideOps.getSlide(deck, idOrIndex);
      if (!slide || !slide.bullets[bulletIndex]) return null;
      var merged = mergeDefaults(isObj(patch) ? patch : { text: patch },
        slide.bullets[bulletIndex]);
      slide.bullets[bulletIndex] = normalizeBullet(merged);
      touch(deck);
      return slide.bullets[bulletIndex];
    },
    moveBullet: function (deck, idOrIndex, from, to) {
      var slide = slideOps.getSlide(deck, idOrIndex);
      if (!slide || from < 0 || from >= slide.bullets.length) return false;
      var dest = clamp(Math.round(num(to, from)), 0, slide.bullets.length - 1);
      var item = slide.bullets.splice(from, 1)[0];
      slide.bullets.splice(dest, 0, item);
      touch(deck);
      return true;
    },
    addElement: function (deck, idOrIndex, element) {
      var slide = slideOps.getSlide(deck, idOrIndex);
      if (!slide) return null;
      var el = normalizeElement(element);
      if (slide.elements.some(function (x) { return x.id === el.id; })) {
        el.id = uid('el');
      }
      slide.elements.push(el);
      touch(deck);
      return el;
    },
    removeElement: function (deck, idOrIndex, elementIdOrIndex) {
      var slide = slideOps.getSlide(deck, idOrIndex);
      if (!slide) return null;
      var i = elementIndex(slide, elementIdOrIndex);
      if (i < 0) return null;
      var removed = slide.elements.splice(i, 1)[0];
      touch(deck);
      return removed;
    },
    getElement: function (deck, idOrIndex, elementIdOrIndex) {
      var slide = slideOps.getSlide(deck, idOrIndex);
      if (!slide) return null;
      var i = elementIndex(slide, elementIdOrIndex);
      return i < 0 ? null : slide.elements[i];
    },
    updateElement: function (deck, idOrIndex, elementIdOrIndex, patch) {
      var slide = slideOps.getSlide(deck, idOrIndex);
      if (!slide || !isObj(patch)) return null;
      var i = elementIndex(slide, elementIdOrIndex);
      if (i < 0) return null;
      var merged = mergeDefaults(patch, slide.elements[i]);
      merged.id = slide.elements[i].id;
      slide.elements[i] = normalizeElement(merged);
      slide.elements[i].id = merged.id;
      touch(deck);
      return slide.elements[i];
    },
    moveElement: function (deck, idOrIndex, elementIdOrIndex, dx, dy) {
      var el = slideOps.getElement(deck, idOrIndex, elementIdOrIndex);
      if (!el) return null;
      el.x = clamp(el.x + num(dx, 0), -50, 150);
      el.y = clamp(el.y + num(dy, 0), -50, 150);
      touch(deck);
      return el;
    },
    resizeElement: function (deck, idOrIndex, elementIdOrIndex, w, h) {
      var el = slideOps.getElement(deck, idOrIndex, elementIdOrIndex);
      if (!el) return null;
      el.w = clamp(num(w, el.w), 1, 150);
      el.h = clamp(num(h, el.h), 1, 150);
      touch(deck);
      return el;
    },
    duplicateElement: function (deck, idOrIndex, elementIdOrIndex) {
      var slide = slideOps.getSlide(deck, idOrIndex);
      if (!slide) return null;
      var i = elementIndex(slide, elementIdOrIndex);
      if (i < 0) return null;
      var copy = clone(slide.elements[i]);
      copy.id = uid('el');
      copy.x = clamp(copy.x + 2, -50, 150);
      copy.y = clamp(copy.y + 2, -50, 150);
      slide.elements.splice(i + 1, 0, copy);
      touch(deck);
      return copy;
    },
    bringToFront: function (deck, idOrIndex, elementIdOrIndex) {
      var slide = slideOps.getSlide(deck, idOrIndex);
      if (!slide) return false;
      var i = elementIndex(slide, elementIdOrIndex);
      if (i < 0) return false;
      var item = slide.elements.splice(i, 1)[0];
      slide.elements.push(item);
      touch(deck);
      return true;
    },
    sendToBack: function (deck, idOrIndex, elementIdOrIndex) {
      var slide = slideOps.getSlide(deck, idOrIndex);
      if (!slide) return false;
      var i = elementIndex(slide, elementIdOrIndex);
      if (i < 0) return false;
      var item = slide.elements.splice(i, 1)[0];
      slide.elements.unshift(item);
      touch(deck);
      return true;
    },
    setChartData: function (deck, idOrIndex, elementIdOrIndex, data, kind) {
      var el = slideOps.getElement(deck, idOrIndex, elementIdOrIndex);
      if (!el || el.type !== 'chart') return null;
      el.chart = normalizeChart({ kind: kind || el.chart.kind, data: data });
      touch(deck);
      return el;
    },
    findReplace: function (deck, find, replace, opts) {
      ensureSlides(deck);
      var total = 0;
      function sub(value) {
        var res = replaceInString(value, find, replace, opts);
        total += res.count;
        return res.text;
      }
      deck.slides.forEach(function (slide) {
        slide.title = sub(slide.title);
        slide.subtitle = sub(slide.subtitle);
        slide.body = sub(slide.body);
        slide.notes = sub(slide.notes);
        slide.bullets.forEach(function (b) { b.text = sub(b.text); });
        slide.elements.forEach(function (el) {
          if (el.text) el.text = sub(el.text);
          if (el.chart) el.chart.data.forEach(function (d) {
            d.label = sub(d.label);
          });
        });
      });
      if (total) touch(deck);
      return total;
    },
    outline: function (deck) {
      ensureSlides(deck);
      return deck.slides.map(function (slide, i) {
        return {
          index: i, slideId: slide.id, layout: slide.layout,
          title: slide.title || '（無標題）',
          bulletCount: slide.bullets.length,
          hasNotes: !!slide.notes
        };
      });
    },
    clearNotes: function (deck) {
      ensureSlides(deck);
      deck.slides.forEach(function (s) { s.notes = ''; });
      touch(deck);
      return deck.slides.length;
    }
  };

  /* ---------------------------------------------------------- 文件 HTML 匯出 */

  var CALLOUT_META = {
    note: { icon: '📌', label: '備註', color: '#2563eb', bg: '#eff6ff' },
    tip: { icon: '💡', label: '提示', color: '#059669', bg: '#ecfdf5' },
    info: { icon: 'ℹ️', label: '資訊', color: '#0284c7', bg: '#f0f9ff' },
    success: { icon: '✅', label: '完成', color: '#16a34a', bg: '#f0fdf4' },
    warning: { icon: '⚠️', label: '注意', color: '#d97706', bg: '#fffbeb' },
    danger: { icon: '⛔', label: '警告', color: '#dc2626', bg: '#fef2f2' }
  };

  function runToHTML(run) {
    var r = normalizeRun(run);
    var html = escapeHtml(r.text).replace(/\n/g, '<br>');
    if (r.code) html = '<code>' + html + '</code>';
    if (r.bold) html = '<strong>' + html + '</strong>';
    if (r.italic) html = '<em>' + html + '</em>';
    if (r.underline) html = '<u>' + html + '</u>';
    if (r.strike) html = '<s>' + html + '</s>';
    if (r.sup) html = '<sup>' + html + '</sup>';
    if (r.sub) html = '<sub>' + html + '</sub>';
    var style = [];
    if (r.color) style.push('color:' + r.color);
    if (r.bg) style.push('background-color:' + r.bg);
    if (r.size) style.push('font-size:' + r.size + 'px');
    if (style.length) {
      html = '<span style="' + escapeAttr(style.join(';')) + '">' + html + '</span>';
    }
    if (r.link) {
      var href = safeUrl(r.link);
      var external = /^https?:/i.test(href);
      html = '<a href="' + escapeAttr(href) + '"' +
        (external ? ' target="_blank" rel="noopener noreferrer"' : '') +
        '>' + html + '</a>';
    }
    return html;
  }
  function runsToHTML(runs) {
    return (runs || []).map(runToHTML).join('');
  }

  // 依 level 將扁平清單項目組成巢狀 <ul>/<ol>。
  function listToHTML(block) {
    var items = block.items || [];
    if (!items.length) return '';
    var tag = block.ordered ? 'ol' : 'ul';
    function renderRange(start, level) {
      var html = '<' + tag + ' class="kdoc-list level-' + level + '">';
      var i = start;
      while (i < items.length) {
        var item = items[i];
        if (item.level < level) break;
        if (item.level > level) break;
        var check = '';
        if (item.checked !== null && item.checked !== undefined) {
          check = '<input type="checkbox" disabled' +
            (item.checked ? ' checked' : '') + '> ';
        }
        html += '<li>' + check + runsToHTML(item.runs);
        i += 1;
        while (i < items.length && items[i].level > level) {
          var sub = renderRange(i, items[i].level);
          html += sub.html;
          i = sub.next;
        }
        html += '</li>';
      }
      html += '</' + tag + '>';
      return { html: html, next: i };
    }
    return renderRange(0, items[0].level).html;
  }

  function tableToHTML(block) {
    var rows = block.rows || [];
    if (!rows.length) return '';
    var html = '<figure class="kdoc-table-wrap"><table class="kdoc-table">';
    var bodyStart = 0;
    if (block.headerRow && rows.length) {
      html += '<thead><tr>' + rows[0].map(function (cell) {
        return '<th>' + escapeHtml(cell).replace(/\n/g, '<br>') + '</th>';
      }).join('') + '</tr></thead>';
      bodyStart = 1;
    }
    html += '<tbody>';
    for (var r = bodyStart; r < rows.length; r++) {
      html += '<tr>' + rows[r].map(function (cell) {
        return '<td>' + escapeHtml(cell).replace(/\n/g, '<br>') + '</td>';
      }).join('') + '</tr>';
    }
    html += '</tbody></table>';
    if (block.caption) {
      html += '<figcaption>' + escapeHtml(block.caption) + '</figcaption>';
    }
    return html + '</figure>';
  }

  function blockToHTML(block) {
    var align = block.align && block.align !== 'left' ?
      ' style="text-align:' + block.align + '"' : '';
    switch (block.type) {
      case 'heading': {
        var lvl = clamp(block.level || 1, 1, 6);
        return '<h' + lvl + ' id="heading-' + escapeAttr(block.id) + '"' +
          align + '>' + runsToHTML(block.runs) + '</h' + lvl + '>';
      }
      case 'paragraph':
        return '<p' + align + '>' +
          (block.runs.length ? runsToHTML(block.runs) : '&nbsp;') + '</p>';
      case 'list':
        return listToHTML(block);
      case 'table':
        return tableToHTML(block);
      case 'image': {
        var w = block.width ? ' width="' + Math.round(block.width) + '"' : '';
        var img = block.src ?
          '<img src="' + escapeAttr(safeUrl(block.src)) + '" alt="' +
          escapeAttr(block.alt) + '"' + w + ' loading="lazy">' :
          '<div class="kdoc-image-placeholder">🖼 ' +
          escapeHtml(block.alt || '圖片') + '</div>';
        return '<figure class="kdoc-image" style="text-align:' +
          (block.align || 'center') + '">' + img +
          (block.caption ? '<figcaption>' + escapeHtml(block.caption) +
            '</figcaption>' : '') + '</figure>';
      }
      case 'quote':
        return '<blockquote' + align + '>' +
          runsToHTML(block.runs).replace(/\n/g, '<br>') + '</blockquote>';
      case 'code':
        return '<pre class="kdoc-code"><code' +
          (block.language ? ' class="language-' +
            escapeAttr(block.language) + '"' : '') + '>' +
          escapeHtml(block.text) + '</code></pre>';
      case 'divider':
        return '<hr class="kdoc-divider">';
      case 'pagebreak':
        return '<div class="kdoc-pagebreak" aria-hidden="true"></div>';
      case 'callout': {
        var meta = CALLOUT_META[block.variant] || CALLOUT_META.note;
        var title = block.caption || meta.label;
        return '<aside class="kdoc-callout callout-' + block.variant +
          '" style="border-left-color:' + meta.color +
          ';background:' + meta.bg + '">' +
          '<div class="kdoc-callout-title" style="color:' + meta.color + '">' +
          meta.icon + ' ' + escapeHtml(title) + '</div>' +
          '<div>' + runsToHTML(block.runs) + '</div></aside>';
      }
      default:
        return '<p>' + escapeHtml(blockPlainText(block)) + '</p>';
    }
  }

  var PAGE_DIMENSIONS = {
    A4: { w: '210mm', h: '297mm' },
    Letter: { w: '8.5in', h: '11in' },
    A5: { w: '148mm', h: '210mm' },
    Legal: { w: '8.5in', h: '14in' }
  };
  function docCSS(doc) {
    var s = doc.styles;
    var dim = PAGE_DIMENSIONS[doc.page.size] || PAGE_DIMENSIONS.A4;
    var pageW = doc.page.orientation === 'landscape' ? dim.h : dim.w;
    var pageH = doc.page.orientation === 'landscape' ? dim.w : dim.h;
    var margin = Math.round(doc.page.margin) + 'px';
    return [
      '*{box-sizing:border-box}',
      'body{margin:0;background:#e8eaef;color:' + s.color +
        ';font-family:' + s.fontFamily + ';font-size:' + s.fontSize +
        'px;line-height:' + s.lineHeight + '}',
      '.kdoc-page{max-width:' + pageW + ';min-height:' + pageH +
        ';margin:24px auto;background:#fff;padding:' + margin +
        ';box-shadow:0 4px 24px rgba(15,23,42,.16);border-radius:4px}',
      '.kdoc-header,.kdoc-footer{color:#6b7280;font-size:.82em;' +
        'display:flex;justify-content:space-between;gap:16px}',
      '.kdoc-header{border-bottom:1px solid #e5e7eb;padding-bottom:8px;margin-bottom:20px}',
      '.kdoc-footer{border-top:1px solid #e5e7eb;padding-top:8px;margin-top:28px}',
      'h1,h2,h3,h4,h5,h6{color:' + s.headingColor +
        ';line-height:1.35;margin:1.1em 0 .5em}',
      'h1{font-size:2em;border-bottom:2px solid ' + s.accent + ';padding-bottom:.25em}',
      'h2{font-size:1.55em}h3{font-size:1.28em}h4{font-size:1.12em}',
      'h5{font-size:1em}h6{font-size:.92em;color:#4b5563}',
      'p{margin:.55em 0}',
      'a{color:' + s.accent + ';text-decoration:none}a:hover{text-decoration:underline}',
      'code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;' +
        'background:#f1f5f9;padding:.12em .35em;border-radius:4px;font-size:.92em}',
      '.kdoc-code{background:#0f172a;color:#e2e8f0;padding:14px 16px;' +
        'border-radius:8px;overflow-x:auto;line-height:1.55}',
      '.kdoc-code code{background:transparent;color:inherit;padding:0}',
      'blockquote{margin:1em 0;padding:.4em 1em;border-left:4px solid ' +
        s.accent + ';color:#374151;background:#f8fafc}',
      '.kdoc-list{margin:.5em 0;padding-left:1.6em}',
      '.kdoc-list li{margin:.25em 0}',
      '.kdoc-table-wrap{margin:1em 0;overflow-x:auto}',
      '.kdoc-table{border-collapse:collapse;width:100%;font-size:.95em}',
      '.kdoc-table th,.kdoc-table td{border:1px solid #d1d5db;' +
        'padding:7px 10px;text-align:left;vertical-align:top}',
      '.kdoc-table th{background:#f1f5f9;font-weight:700}',
      '.kdoc-table tbody tr:nth-child(even){background:#f9fafb}',
      'figcaption{color:#6b7280;font-size:.85em;text-align:center;margin-top:6px}',
      '.kdoc-image{margin:1em 0}.kdoc-image img{max-width:100%;height:auto;border-radius:6px}',
      '.kdoc-image-placeholder{border:2px dashed #cbd5e1;border-radius:8px;' +
        'padding:36px;color:#64748b;background:#f8fafc}',
      '.kdoc-divider{border:none;border-top:1px solid #d1d5db;margin:1.6em 0}',
      '.kdoc-pagebreak{page-break-after:always;height:0}',
      '.kdoc-callout{border-left:4px solid;border-radius:6px;' +
        'padding:12px 16px;margin:1em 0}',
      '.kdoc-callout-title{font-weight:700;margin-bottom:4px}',
      '.kdoc-toc{background:#f8fafc;border:1px solid #e5e7eb;' +
        'border-radius:8px;padding:16px 22px;margin:1em 0}',
      '.kdoc-toc h2{margin-top:0;border:none}',
      '.kdoc-toc ul{list-style:none;padding-left:0;margin:0}',
      '.kdoc-toc li{margin:.3em 0}',
      '.kdoc-meta{color:#6b7280;font-size:.88em;margin-bottom:1.2em}',
      '@media print{body{background:#fff}.kdoc-page{box-shadow:none;' +
        'margin:0;max-width:none;min-height:auto;border-radius:0}' +
        '.kdoc-pagebreak{break-after:page}}',
      '@page{size:' + doc.page.size + ' ' + doc.page.orientation +
        ';margin:14mm}'
    ].join('\n');
  }

  function docToHTML(doc, opts) {
    var o = isObj(opts) ? opts : {};
    var d = normalizeDoc(doc);
    var ctx = {
      title: d.title, author: d.author, date: d.modified,
      page: o.page || 1, pages: o.pages || ''
    };
    var body = [];
    if (d.header) {
      body.push('<header class="kdoc-header"><span>' +
        escapeHtml(fillPlaceholders(d.header, ctx)) + '</span></header>');
    }
    if (o.includeMeta !== false && (d.author || d.modified)) {
      body.push('<div class="kdoc-meta">' +
        (d.author ? '作者：' + escapeHtml(d.author) + '　' : '') +
        '最後更新：' + escapeHtml(formatDateTW(d.modified)) + '</div>');
    }
    if (o.toc) {
      var toc = buildTOC(d, { maxLevel: o.tocMaxLevel || 3 });
      if (toc.length) {
        body.push('<nav class="kdoc-toc"><h2>目錄</h2><ul>' +
          toc.map(function (item) {
            return '<li style="margin-left:' + (item.level - 1) * 18 + 'px">' +
              '<a href="#' + escapeAttr(item.anchor) + '">' +
              escapeHtml(item.numbering + ' ' + item.text) + '</a></li>';
          }).join('') + '</ul></nav>');
      }
    }
    d.blocks.forEach(function (block) { body.push(blockToHTML(block)); });
    if (d.footer) {
      body.push('<footer class="kdoc-footer"><span>' +
        escapeHtml(fillPlaceholders(d.footer, ctx)) + '</span></footer>');
    }
    var inner = '<article class="kdoc-page">\n' + body.join('\n') + '\n</article>';
    if (o.standalone === false) return inner;
    return '<!DOCTYPE html>\n<html lang="zh-Hant">\n<head>\n' +
      '<meta charset="utf-8">\n' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">\n' +
      '<title>' + escapeHtml(d.title) + '</title>\n' +
      (d.author ? '<meta name="author" content="' +
        escapeAttr(d.author) + '">\n' : '') +
      '<style>\n' + docCSS(d) + '\n</style>\n</head>\n<body>\n' +
      inner + '\n</body>\n</html>\n';
  }

  /* ---------------------------------------------------------- 文件 Markdown 匯出 */

  function escapeMarkdown(text) {
    return str(text)
      .replace(/\\/g, '\\\\')
      .replace(/([`*_{}\[\]()#+\-.!|~<>])/g, '\\$1');
  }
  function runToMarkdown(run) {
    var r = normalizeRun(run);
    if (!r.text) return '';
    if (r.code) {
      var ticks = r.text.indexOf('`') >= 0 ? '``' : '`';
      var pad = ticks.length > 1 ? ' ' : '';
      return ticks + pad + r.text + pad + ticks;
    }
    // 保留前後空白在格式符號之外，Markdown 才解析得正確。
    var m = r.text.match(/^(\s*)([\s\S]*?)(\s*)$/);
    var lead = m[1];
    var core = escapeMarkdown(m[2]);
    var tail = m[3];
    if (!core) return r.text;
    if (r.bold && r.italic) core = '***' + core + '***';
    else if (r.bold) core = '**' + core + '**';
    else if (r.italic) core = '*' + core + '*';
    if (r.strike) core = '~~' + core + '~~';
    if (r.underline) core = '<u>' + core + '</u>';
    if (r.sup) core = '<sup>' + core + '</sup>';
    if (r.sub) core = '<sub>' + core + '</sub>';
    if (r.color || r.bg) {
      var style = [];
      if (r.color) style.push('color:' + r.color);
      if (r.bg) style.push('background-color:' + r.bg);
      core = '<span style="' + style.join(';') + '">' + core + '</span>';
    }
    if (r.link) core = '[' + core + '](' + safeUrl(r.link) + ')';
    return lead + core + tail;
  }
  function runsToMarkdown(runs) {
    return (runs || []).map(runToMarkdown).join('');
  }
  function blockToMarkdown(block) {
    switch (block.type) {
      case 'heading':
        return '#'.repeat(clamp(block.level || 1, 1, 6)) + ' ' +
          runsToMarkdown(block.runs);
      case 'paragraph': {
        var text = runsToMarkdown(block.runs);
        if (block.align && block.align !== 'left' && text) {
          return '<p align="' + block.align + '">' + text + '</p>';
        }
        return text;
      }
      case 'list': {
        var counters = {};
        return block.items.map(function (item) {
          var indent = '  '.repeat(item.level);
          var marker;
          if (item.checked !== null && item.checked !== undefined) {
            marker = '- [' + (item.checked ? 'x' : ' ') + '] ';
          } else if (block.ordered) {
            counters[item.level] = (counters[item.level] || 0) + 1;
            marker = counters[item.level] + '. ';
          } else {
            marker = '- ';
          }
          return indent + marker + runsToMarkdown(item.runs);
        }).join('\n');
      }
      case 'table': {
        if (!block.rows.length) return '';
        var width = block.rows[0].length;
        function rowMd(row) {
          return '| ' + row.map(function (cell) {
            return str(cell).replace(/\|/g, '\\|').replace(/\n/g, '<br>');
          }).join(' | ') + ' |';
        }
        var lines = [];
        var bodyStart = 0;
        if (block.headerRow) {
          lines.push(rowMd(block.rows[0]));
          bodyStart = 1;
        } else {
          var fake = [];
          for (var i = 0; i < width; i++) fake.push('欄位 ' + (i + 1));
          lines.push(rowMd(fake));
        }
        lines.push('| ' + new Array(width).fill('---').join(' | ') + ' |');
        for (var r = bodyStart; r < block.rows.length; r++) {
          lines.push(rowMd(block.rows[r]));
        }
        if (block.caption) lines.push('', '*' + escapeMarkdown(block.caption) + '*');
        return lines.join('\n');
      }
      case 'image': {
        var img = '![' + escapeMarkdown(block.alt) + '](' +
          safeUrl(block.src) + ')';
        return block.caption ?
          img + '\n\n*' + escapeMarkdown(block.caption) + '*' : img;
      }
      case 'quote':
        return runsToMarkdown(block.runs).split('\n')
          .map(function (l) { return '> ' + l; }).join('\n');
      case 'code': {
        var fence = block.text.indexOf('```') >= 0 ? '````' : '```';
        return fence + block.language + '\n' + block.text + '\n' + fence;
      }
      case 'divider':
        return '---';
      case 'pagebreak':
        return '<!-- pagebreak -->';
      case 'callout': {
        var kind = block.variant.toUpperCase();
        var lines2 = ['> [!' + kind + ']' +
          (block.caption ? ' ' + block.caption : '')];
        runsToMarkdown(block.runs).split('\n').forEach(function (l) {
          lines2.push('> ' + l);
        });
        return lines2.join('\n');
      }
      default:
        return escapeMarkdown(blockPlainText(block));
    }
  }
  function docToMarkdown(doc, opts) {
    var o = isObj(opts) ? opts : {};
    var d = normalizeDoc(doc);
    var parts = [];
    if (o.frontMatter) {
      parts.push('---\ntitle: ' + JSON.stringify(d.title) +
        '\nauthor: ' + JSON.stringify(d.author) +
        '\ncreated: ' + d.created +
        '\nmodified: ' + d.modified + '\n---');
    }
    d.blocks.forEach(function (block) {
      var md = blockToMarkdown(block);
      if (md !== '') parts.push(md);
    });
    return parts.join('\n\n') + '\n';
  }

  /* ---------------------------------------------------------- Markdown 匯入 */

  function unescapeMarkdown(text) {
    return str(text).replace(/\\([\\`*_{}\[\]()#+\-.!|~<>])/g, '$1');
  }
  // 遞迴下降 inline 解析：粗體／斜體／刪除線／行內碼／連結／圖片／上下標。
  function parseInline(text, baseStyle) {
    var base = isObj(baseStyle) ? baseStyle : {};
    var runs = [];
    var buf = '';
    var s = str(text);
    var i = 0;
    function flush() {
      if (buf) {
        runs.push(createRun(unescapeMarkdown(buf), base));
        buf = '';
      }
    }
    function pushStyled(inner, extra) {
      flush();
      var style = clone(base);
      for (var k in extra) style[k] = extra[k];
      parseInline(inner, style).forEach(function (r) { runs.push(r); });
    }
    function findClosing(from, delim) {
      var pos = from;
      while (pos < s.length) {
        var idx = s.indexOf(delim, pos);
        if (idx < 0) return -1;
        if (idx > 0 && s[idx - 1] === '\\') { pos = idx + delim.length; continue; }
        // 單一 * 的結尾不能是 ** 的一半（除非內容真的以粗體結尾）。
        if (delim === '*' && s[idx + 1] === '*') { pos = idx + 2; continue; }
        if (delim === '_' && /[A-Za-z0-9]/.test(s[idx + 1] || '')) {
          pos = idx + 1;
          continue;
        }
        return idx;
      }
      return -1;
    }
    while (i < s.length) {
      var rest = s.slice(i);
      var m;
      // 行內碼優先，內容不做任何格式解析。
      if ((m = rest.match(/^(`+)([\s\S]*?)\1/)) && m[2] !== undefined &&
          rest.indexOf(m[1], m[1].length) >= 0) {
        flush();
        var codeText = m[2];
        if (codeText.length > 1 && codeText[0] === ' ' &&
            codeText[codeText.length - 1] === ' ' && codeText.trim()) {
          codeText = codeText.slice(1, -1);
        }
        var codeStyle = clone(base);
        codeStyle.code = true;
        runs.push(createRun(codeText, codeStyle));
        i += m[0].length;
        continue;
      }
      // 圖片在段落中以替代文字呈現（獨立成段時由 block 解析處理）。
      if ((m = rest.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/))) {
        flush();
        var imgStyle = clone(base);
        imgStyle.link = m[2];
        runs.push(createRun(m[1] || '圖片', imgStyle));
        i += m[0].length;
        continue;
      }
      if ((m = rest.match(/^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/))) {
        flush();
        var linkStyle = clone(base);
        linkStyle.link = m[2];
        parseInline(m[1], linkStyle).forEach(function (r) { runs.push(r); });
        i += m[0].length;
        continue;
      }
      if ((m = rest.match(/^<(https?:\/\/[^>\s]+)>/))) {
        flush();
        var autoStyle = clone(base);
        autoStyle.link = m[1];
        runs.push(createRun(m[1], autoStyle));
        i += m[0].length;
        continue;
      }
      if ((m = rest.match(/^<(sup|sub|u)>([\s\S]*?)<\/\1>/i))) {
        var tag = m[1].toLowerCase();
        var extra = {};
        if (tag === 'sup') extra.sup = true;
        else if (tag === 'sub') extra.sub = true;
        else extra.underline = true;
        pushStyled(m[2], extra);
        i += m[0].length;
        continue;
      }
      if ((m = rest.match(/^<span style="([^"]*)">([\s\S]*?)<\/span>/i))) {
        var spanExtra = {};
        var colorM = m[1].match(/(?:^|;)color:([^;]+)/);
        var bgM = m[1].match(/background-color:([^;]+)/);
        if (colorM) spanExtra.color = colorM[1].trim();
        if (bgM) spanExtra.bg = bgM[1].trim();
        pushStyled(m[2], spanExtra);
        i += m[0].length;
        continue;
      }
      var handled = false;
      var delims = [
        { d: '***', style: { bold: true, italic: true } },
        { d: '___', style: { bold: true, italic: true } },
        { d: '**', style: { bold: true } },
        { d: '__', style: { bold: true } },
        { d: '~~', style: { strike: true } },
        { d: '*', style: { italic: true } },
        { d: '_', style: { italic: true } }
      ];
      for (var di = 0; di < delims.length; di++) {
        var delim = delims[di].d;
        if (rest.indexOf(delim) !== 0) continue;
        // 底線斜體不處理 snake_case 內部。
        if (delim[0] === '_' && i > 0 && /[A-Za-z0-9]/.test(s[i - 1])) break;
        var close = findClosing(i + delim.length, delim);
        if (close > i + delim.length) {
          pushStyled(s.slice(i + delim.length, close), delims[di].style);
          i = close + delim.length;
          handled = true;
        }
        break;
      }
      if (handled) continue;
      buf += s[i];
      i += 1;
    }
    flush();
    return mergeAdjacentRuns(runs);
  }

  function joinLines(lines) {
    var out = '';
    lines.forEach(function (line) {
      var t = line.trim();
      if (!t) return;
      if (!out) { out = t; return; }
      var prevCh = out[out.length - 1];
      var nextCh = t[0];
      // 中文行與行之間不加空白，英文則補一個空白。
      out += (isCJK(prevCh) || isCJK(nextCh)) ? t : ' ' + t;
    });
    return out;
  }
  function splitTableRow(line) {
    var s = line.trim();
    if (s[0] === '|') s = s.slice(1);
    if (s[s.length - 1] === '|' && s[s.length - 2] !== '\\') s = s.slice(0, -1);
    var cells = [];
    var cur = '';
    for (var i = 0; i < s.length; i++) {
      if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i += 1; continue; }
      if (s[i] === '|') { cells.push(cur.trim()); cur = ''; continue; }
      cur += s[i];
    }
    cells.push(cur.trim());
    return cells.map(function (c) {
      return unescapeMarkdown(c.replace(/<br\s*\/?>/gi, '\n')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1'));
    });
  }
  function isTableSeparator(line) {
    return /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.indexOf('-') >= 0 &&
      line.indexOf('|') >= 0;
  }
  var LIST_ITEM_RE = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/;

  function docFromMarkdown(md, opts) {
    var o = isObj(opts) ? opts : {};
    var source = str(md).replace(/\r\n?/g, '\n');
    var author = o.author || '';
    var title = o.title || '';
    // YAML front matter（僅取 title / author）。
    var fm = source.match(/^---\n([\s\S]*?)\n---\n?/);
    if (fm) {
      fm[1].split('\n').forEach(function (line) {
        var kv = line.match(/^(\w+):\s*(.*)$/);
        if (!kv) return;
        var value = kv[2].trim().replace(/^"|"$/g, '');
        if (kv[1] === 'title' && !title) title = value;
        if (kv[1] === 'author' && !author) author = value;
      });
      source = source.slice(fm[0].length);
    }
    var lines = source.split('\n');
    var blocks = [];
    var i = 0;
    function isBlockStart(idx) {
      var line = lines[idx];
      if (/^#{1,6}\s+/.test(line)) return true;
      if (/^```/.test(line) || /^~~~/.test(line)) return true;
      if (/^\s*>/.test(line)) return true;
      if (LIST_ITEM_RE.test(line)) return true;
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) return true;
      if (/^<!--\s*pagebreak\s*-->$/i.test(line.trim())) return true;
      if (idx + 1 < lines.length && line.indexOf('|') >= 0 &&
          isTableSeparator(lines[idx + 1])) return true;
      return false;
    }
    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) { i += 1; continue; }
      var m;
      if (/^<!--\s*pagebreak\s*-->$/i.test(line.trim())) {
        blocks.push(createBlock('pagebreak'));
        i += 1;
        continue;
      }
      if ((m = line.match(/^(```+|~~~+)\s*([^\s`]*)\s*$/))) {
        var fence = m[1][0].repeat(3);
        var lang = m[2] || '';
        var codeLines = [];
        i += 1;
        while (i < lines.length &&
               lines[i].trim().indexOf(fence) !== 0) {
          codeLines.push(lines[i]);
          i += 1;
        }
        i += 1; // 跳過結尾 fence（若檔案在 fence 中結束也安全）
        blocks.push(createBlock('code', {
          language: lang, text: codeLines.join('\n')
        }));
        continue;
      }
      if ((m = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/))) {
        var headingRuns = parseInline(m[2]);
        blocks.push(createBlock('heading', {
          level: m[1].length, runs: headingRuns
        }));
        if (!title && m[1].length === 1) title = runsText(headingRuns);
        i += 1;
        continue;
      }
      // Setext 標題（=== / --- 底線）。
      if (i + 1 < lines.length && /^\s*=+\s*$/.test(lines[i + 1])) {
        var setextRuns = parseInline(line.trim());
        blocks.push(createBlock('heading', { level: 1, runs: setextRuns }));
        if (!title) title = runsText(setextRuns);
        i += 2;
        continue;
      }
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        blocks.push(createBlock('divider'));
        i += 1;
        continue;
      }
      if (line.indexOf('|') >= 0 && i + 1 < lines.length &&
          isTableSeparator(lines[i + 1])) {
        var rows = [splitTableRow(line)];
        i += 2;
        while (i < lines.length && lines[i].trim() &&
               lines[i].indexOf('|') >= 0) {
          rows.push(splitTableRow(lines[i]));
          i += 1;
        }
        blocks.push(createBlock('table', { rows: rows, headerRow: true }));
        continue;
      }
      if (/^\s*>/.test(line)) {
        var quoteLines = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i += 1;
        }
        var calloutM = quoteLines.length &&
          quoteLines[0].match(/^\[!(NOTE|TIP|WARNING|DANGER|INFO|SUCCESS)\]\s*(.*)$/i);
        if (calloutM) {
          var restLines = quoteLines.slice(1);
          blocks.push(createBlock('callout', {
            variant: calloutM[1].toLowerCase(),
            caption: calloutM[2].trim(),
            runs: parseInline(joinLines(restLines))
          }));
        } else {
          blocks.push(createBlock('quote', {
            runs: parseInline(joinLines(quoteLines))
          }));
        }
        continue;
      }
      if (LIST_ITEM_RE.test(line)) {
        var items = [];
        var ordered = false;
        var first = true;
        while (i < lines.length) {
          var lm = lines[i].match(LIST_ITEM_RE);
          if (!lm) {
            // 清單項目的續行（縮排且非空）併入上一項。
            if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) {
              var last = items[items.length - 1];
              last.runs = mergeAdjacentRuns(
                last.runs.concat(parseInline(' ' + lines[i].trim())));
              last.text = runsText(last.runs);
              i += 1;
              continue;
            }
            break;
          }
          if (first) { ordered = !!lm[2]; first = false; }
          var indent = lm[1].replace(/\t/g, '  ').length;
          var content = lm[3];
          var checked = null;
          var checkM = content.match(/^\[( |x|X)\]\s+(.*)$/);
          if (checkM) {
            checked = checkM[1].toLowerCase() === 'x';
            content = checkM[2];
          }
          var itemRuns = parseInline(content);
          items.push({
            text: runsText(itemRuns), runs: itemRuns,
            level: clamp(Math.floor(indent / 2), 0, 5), checked: checked
          });
          i += 1;
        }
        blocks.push(createBlock('list', { items: items, ordered: ordered }));
        continue;
      }
      if ((m = line.trim().match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)$/))) {
        var caption = '';
        // 下一段若是斜體圖說，併入圖片區塊。
        var j = i + 1;
        while (j < lines.length && !lines[j].trim()) j += 1;
        if (j < lines.length) {
          var capM = lines[j].trim().match(/^\*([^*]+)\*$/);
          if (capM) { caption = unescapeMarkdown(capM[1]); i = j; }
        }
        blocks.push(createBlock('image', {
          src: m[2], alt: unescapeMarkdown(m[1]),
          caption: caption || m[3] || '', align: 'center'
        }));
        i += 1;
        continue;
      }
      if ((m = line.trim().match(/^<p align="(left|center|right|justify)">([\s\S]*?)<\/p>$/))) {
        blocks.push(createBlock('paragraph', {
          align: m[1], runs: parseInline(m[2])
        }));
        i += 1;
        continue;
      }
      // 一般段落：收集到空行或下一個區塊開頭為止。
      var paraLines = [line];
      i += 1;
      while (i < lines.length && lines[i].trim() && !isBlockStart(i)) {
        // Setext 二級標題的 --- 底線要攔截，避免被吃進段落。
        if (/^\s*-+\s*$/.test(lines[i]) && paraLines.length === 1) break;
        paraLines.push(lines[i]);
        i += 1;
      }
      if (paraLines.length === 1 && i < lines.length &&
          /^\s*-{2,}\s*$/.test(lines[i]) &&
          !isTableSeparator(lines[i])) {
        var h2Runs = parseInline(paraLines[0].trim());
        blocks.push(createBlock('heading', { level: 2, runs: h2Runs }));
        i += 1;
        continue;
      }
      blocks.push(createBlock('paragraph', {
        runs: parseInline(joinLines(paraLines))
      }));
    }
    if (!blocks.length) blocks.push(createBlock('paragraph', { text: '' }));
    return createDoc({
      title: title || '未命名文件', author: author, blocks: blocks,
      header: o.header || '', footer: o.footer || ''
    });
  }

  /* ---------------------------------------------------------- 圖表 SVG */

  var CHART_PALETTE = ['#38bdf8', '#f59e0b', '#34d399', '#f472b6', '#a78bfa',
    '#f87171', '#2dd4bf', '#facc15', '#60a5fa', '#fb923c'];
  function chartColor(index, theme) {
    if (index === 0 && theme && theme.accent) return theme.accent;
    if (index === 1 && theme && theme.accent2) return theme.accent2;
    return CHART_PALETTE[index % CHART_PALETTE.length];
  }
  function fmtValue(v) {
    var n = num(v, 0);
    if (Math.abs(n) >= 10000) return (Math.round(n / 100) / 10) + 'k';
    return String(Math.round(n * 100) / 100);
  }
  function chartToSVG(chart, theme, width, height) {
    var c = normalizeChart(chart);
    var W = width || 640;
    var H = height || 360;
    var fg = (theme && theme.fg) || '#e5e7eb';
    var data = c.data.length ? c.data : [{ label: '（無資料）', value: 0 }];
    var max = Math.max.apply(null, data.map(function (d) {
      return Math.abs(d.value);
    }).concat([1]));
    var parts = ['<svg viewBox="0 0 ' + W + ' ' + H +
      '" width="100%" height="100%" role="img" aria-label="圖表">'];
    if (c.kind === 'pie') {
      var total = data.reduce(function (sum, d) {
        return sum + Math.max(0, d.value);
      }, 0) || 1;
      var cx = W * 0.36;
      var cy = H / 2;
      var r = Math.min(W, H) * 0.36;
      var angle = -Math.PI / 2;
      data.forEach(function (d, idx) {
        var frac = Math.max(0, d.value) / total;
        var sweep = frac * Math.PI * 2;
        var x1 = cx + r * Math.cos(angle);
        var y1 = cy + r * Math.sin(angle);
        var x2 = cx + r * Math.cos(angle + sweep);
        var y2 = cy + r * Math.sin(angle + sweep);
        var large = sweep > Math.PI ? 1 : 0;
        if (frac >= 0.999) {
          parts.push('<circle cx="' + cx + '" cy="' + cy + '" r="' + r +
            '" fill="' + chartColor(idx, theme) + '"/>');
        } else if (frac > 0) {
          parts.push('<path d="M' + cx + ',' + cy + ' L' + x1.toFixed(1) +
            ',' + y1.toFixed(1) + ' A' + r + ',' + r + ' 0 ' + large +
            ' 1 ' + x2.toFixed(1) + ',' + y2.toFixed(1) + ' Z" fill="' +
            chartColor(idx, theme) + '"/>');
        }
        var legendY = H * 0.18 + idx * 30;
        parts.push('<rect x="' + (W * 0.62) + '" y="' + (legendY - 12) +
          '" width="14" height="14" rx="3" fill="' +
          chartColor(idx, theme) + '"/>');
        parts.push('<text x="' + (W * 0.62 + 22) + '" y="' + legendY +
          '" fill="' + fg + '" font-size="15">' + escapeHtml(d.label) +
          '：' + fmtValue(d.value) + '（' +
          Math.round(frac * 1000) / 10 + '%）</text>');
        angle += sweep;
      });
    } else if (c.kind === 'line') {
      var padL = 52;
      var padR = 20;
      var padT = 24;
      var padB = 42;
      var plotW = W - padL - padR;
      var plotH = H - padT - padB;
      for (var g = 0; g <= 4; g++) {
        var gy = padT + plotH - plotH * g / 4;
        parts.push('<line x1="' + padL + '" y1="' + gy + '" x2="' +
          (W - padR) + '" y2="' + gy +
          '" stroke="currentColor" stroke-opacity="0.18"/>');
        parts.push('<text x="' + (padL - 8) + '" y="' + (gy + 4) +
          '" fill="' + fg + '" font-size="12" text-anchor="end">' +
          fmtValue(max * g / 4) + '</text>');
      }
      var points = data.map(function (d, idx) {
        var x = padL + (data.length === 1 ? plotW / 2 :
          plotW * idx / (data.length - 1));
        var y = padT + plotH - plotH * (d.value / max);
        return { x: x, y: y, d: d };
      });
      parts.push('<polyline fill="none" stroke="' + chartColor(0, theme) +
        '" stroke-width="3" stroke-linejoin="round" points="' +
        points.map(function (p) {
          return p.x.toFixed(1) + ',' + p.y.toFixed(1);
        }).join(' ') + '"/>');
      points.forEach(function (p, idx) {
        parts.push('<circle cx="' + p.x.toFixed(1) + '" cy="' +
          p.y.toFixed(1) + '" r="5" fill="' + chartColor(idx, theme) + '"/>');
        parts.push('<text x="' + p.x.toFixed(1) + '" y="' + (p.y - 12) +
          '" fill="' + fg + '" font-size="13" text-anchor="middle">' +
          fmtValue(p.d.value) + '</text>');
        parts.push('<text x="' + p.x.toFixed(1) + '" y="' + (H - 14) +
          '" fill="' + fg + '" font-size="13" text-anchor="middle">' +
          escapeHtml(p.d.label) + '</text>');
      });
    } else {
      var padL2 = 52;
      var padT2 = 30;
      var padB2 = 42;
      var plotW2 = W - padL2 - 20;
      var plotH2 = H - padT2 - padB2;
      for (var g2 = 0; g2 <= 4; g2++) {
        var gy2 = padT2 + plotH2 - plotH2 * g2 / 4;
        parts.push('<line x1="' + padL2 + '" y1="' + gy2 + '" x2="' +
          (W - 20) + '" y2="' + gy2 +
          '" stroke="currentColor" stroke-opacity="0.18"/>');
        parts.push('<text x="' + (padL2 - 8) + '" y="' + (gy2 + 4) +
          '" fill="' + fg + '" font-size="12" text-anchor="end">' +
          fmtValue(max * g2 / 4) + '</text>');
      }
      var slot = plotW2 / data.length;
      var barW = Math.min(72, slot * 0.62);
      data.forEach(function (d, idx) {
        var bh = plotH2 * Math.abs(d.value) / max;
        var x = padL2 + slot * idx + (slot - barW) / 2;
        var y = padT2 + plotH2 - bh;
        parts.push('<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) +
          '" width="' + barW.toFixed(1) + '" height="' + bh.toFixed(1) +
          '" rx="4" fill="' + chartColor(idx, theme) + '"/>');
        parts.push('<text x="' + (x + barW / 2).toFixed(1) + '" y="' +
          (y - 8).toFixed(1) + '" fill="' + fg +
          '" font-size="13" text-anchor="middle">' + fmtValue(d.value) +
          '</text>');
        parts.push('<text x="' + (x + barW / 2).toFixed(1) + '" y="' +
          (H - 14) + '" fill="' + fg +
          '" font-size="13" text-anchor="middle">' + escapeHtml(d.label) +
          '</text>');
      });
    }
    parts.push('</svg>');
    return parts.join('');
  }

  /* ---------------------------------------------------------- 簡報 HTML 匯出 */

  function elementToHTML(el, theme) {
    var style = 'left:' + el.x + '%;top:' + el.y + '%;width:' + el.w +
      '%;height:' + el.h + '%;opacity:' + el.opacity +
      (el.rotation ? ';transform:rotate(' + el.rotation + 'deg)' : '');
    var inner = '';
    if (el.type === 'text') {
      inner = '<div class="ks-el-text" style="font-size:' + el.fontSize +
        'px;text-align:' + el.align +
        (el.color ? ';color:' + el.color : '') +
        (el.bold ? ';font-weight:700' : '') +
        (el.fill ? ';background:' + el.fill : '') + '">' +
        escapeHtml(el.text).replace(/\n/g, '<br>') + '</div>';
    } else if (el.type === 'image') {
      inner = el.src ?
        '<img src="' + escapeAttr(safeUrl(el.src)) + '" alt="' +
        escapeAttr(el.alt || el.text) +
        '" style="width:100%;height:100%;object-fit:cover;border-radius:8px">' :
        '<div class="ks-el-placeholder">🖼 ' +
        escapeHtml(el.alt || el.text || '圖片') + '</div>';
    } else if (el.type === 'chart') {
      inner = '<div class="ks-el-chart">' +
        (el.text ? '<div class="ks-chart-title">' + escapeHtml(el.text) +
          '</div>' : '') + chartToSVG(el.chart, theme) + '</div>';
    } else {
      var fill = el.fill || (theme && theme.accent) || '#38bdf8';
      var shapeStyle = 'background:' + fill + ';width:100%;height:100%';
      if (el.shape === 'ellipse') shapeStyle += ';border-radius:50%';
      else if (el.shape === 'rect') shapeStyle += ';border-radius:8px';
      else if (el.shape === 'triangle') {
        shapeStyle += ';clip-path:polygon(50% 0,100% 100%,0 100%)';
      } else if (el.shape === 'diamond') {
        shapeStyle += ';clip-path:polygon(50% 0,100% 50%,50% 100%,0 50%)';
      } else if (el.shape === 'star') {
        shapeStyle += ';clip-path:polygon(50% 0,62% 35%,98% 35%,68% 57%,' +
          '79% 91%,50% 70%,21% 91%,32% 57%,2% 35%,38% 35%)';
      } else if (el.shape === 'line') {
        shapeStyle = 'background:' + fill +
          ';width:100%;height:4px;position:absolute;top:50%';
      } else if (el.shape === 'arrow') {
        shapeStyle += ';clip-path:polygon(0 35%,65% 35%,65% 10%,100% 50%,' +
          '65% 90%,65% 65%,0 65%)';
      }
      inner = '<div class="ks-el-shape" style="' + shapeStyle + '">' +
        (el.text ? '<span style="color:' + (el.color || '#fff') +
          ';font-size:' + el.fontSize + 'px">' + escapeHtml(el.text) +
          '</span>' : '') + '</div>';
    }
    return '<div class="ks-element" style="' + style + '">' + inner + '</div>';
  }

  function bulletsToHTML(bullets) {
    if (!bullets.length) return '';
    return '<ul class="ks-bullets">' + bullets.map(function (b) {
      return '<li class="level-' + b.level + '"' +
        (b.bold ? ' style="font-weight:700"' : '') + '>' +
        escapeHtml(b.text) + '</li>';
    }).join('') + '</ul>';
  }
  function slideToHTML(slide, theme, index, total) {
    var bg = slide.background || theme.bg;
    var parts = [];
    parts.push('<section class="ks-slide layout-' + escapeAttr(slide.layout) +
      '" data-index="' + index + '" data-transition="' +
      escapeAttr(slide.transition) + '" style="background:' + bg +
      ';color:' + theme.fg + '">');
    if (slide.layout === 'title' || slide.layout === 'section') {
      parts.push('<div class="ks-center">');
      if (slide.title) parts.push('<h1>' + escapeHtml(slide.title) + '</h1>');
      if (slide.subtitle) {
        parts.push('<p class="ks-subtitle">' + escapeHtml(slide.subtitle) + '</p>');
      }
      if (slide.body) {
        parts.push('<p class="ks-body">' +
          escapeHtml(slide.body).replace(/\n/g, '<br>') + '</p>');
      }
      parts.push(bulletsToHTML(slide.bullets));
      parts.push('</div>');
    } else if (slide.layout === 'quote') {
      parts.push('<div class="ks-center"><blockquote class="ks-quote">' +
        escapeHtml(slide.body || slide.title) + '</blockquote>');
      if (slide.subtitle) {
        parts.push('<p class="ks-subtitle">— ' +
          escapeHtml(slide.subtitle) + '</p>');
      }
      parts.push('</div>');
    } else if (slide.layout === 'two-column' ||
               slide.layout === 'comparison') {
      if (slide.title) parts.push('<h2>' + escapeHtml(slide.title) + '</h2>');
      if (slide.subtitle) {
        parts.push('<p class="ks-subtitle">' + escapeHtml(slide.subtitle) + '</p>');
      }
      var half = Math.ceil(slide.bullets.length / 2);
      parts.push('<div class="ks-columns"><div>' +
        bulletsToHTML(slide.bullets.slice(0, half)) + '</div><div>' +
        bulletsToHTML(slide.bullets.slice(half)) + '</div></div>');
      if (slide.body) {
        parts.push('<p class="ks-body">' +
          escapeHtml(slide.body).replace(/\n/g, '<br>') + '</p>');
      }
    } else if (slide.layout === 'blank') {
      if (slide.title) parts.push('<h2>' + escapeHtml(slide.title) + '</h2>');
      if (slide.body) {
        parts.push('<p class="ks-body">' +
          escapeHtml(slide.body).replace(/\n/g, '<br>') + '</p>');
      }
      parts.push(bulletsToHTML(slide.bullets));
    } else {
      // title-content / agenda / image-right / chart / big-number 等通用版面
      if (slide.title) parts.push('<h2>' + escapeHtml(slide.title) + '</h2>');
      if (slide.subtitle) {
        parts.push('<p class="ks-subtitle">' + escapeHtml(slide.subtitle) + '</p>');
      }
      if (slide.layout === 'big-number' && slide.body) {
        parts.push('<div class="ks-big-number">' +
          escapeHtml(slide.body) + '</div>');
      } else if (slide.body) {
        parts.push('<p class="ks-body">' +
          escapeHtml(slide.body).replace(/\n/g, '<br>') + '</p>');
      }
      parts.push(bulletsToHTML(slide.bullets));
    }
    slide.elements.forEach(function (el) {
      parts.push(elementToHTML(el, theme));
    });
    if (slide.notes) {
      parts.push('<aside class="ks-notes"><strong>講者備註</strong><p>' +
        escapeHtml(slide.notes).replace(/\n/g, '<br>') + '</p></aside>');
    }
    parts.push('<div class="ks-page-num">' + (index + 1) + ' / ' + total +
      '</div>');
    parts.push('</section>');
    return parts.join('\n');
  }

  function slidesCSS(theme) {
    return [
      '*{box-sizing:border-box}',
      'body{margin:0;background:#0b0f17;font-family:' + theme.font +
        ';overflow:hidden}',
      '.ks-deck{position:relative;width:100vw;height:100vh}',
      '.ks-slide{position:absolute;inset:0;padding:56px 72px;' +
        'display:none;flex-direction:column;overflow:hidden}',
      '.ks-slide.active{display:flex}',
      '.ks-slide h1{font-size:56px;line-height:1.2;margin:.2em 0;color:' +
        theme.fg + '}',
      '.ks-slide h2{font-size:40px;line-height:1.25;margin:0 0 18px;' +
        'color:' + theme.fg + ';border-bottom:3px solid ' + theme.accent +
        ';padding-bottom:12px}',
      '.ks-subtitle{font-size:24px;opacity:.82;margin:.3em 0 1em}',
      '.ks-body{font-size:22px;line-height:1.65;white-space:pre-wrap}',
      '.ks-center{margin:auto;text-align:center;max-width:920px;width:100%}',
      '.layout-section h1{color:' + theme.accent + '}',
      '.ks-quote{font-size:38px;line-height:1.5;font-style:italic;margin:0}',
      '.ks-quote::before{content:"“";color:' + theme.accent + '}',
      '.ks-quote::after{content:"”";color:' + theme.accent + '}',
      '.ks-bullets{font-size:25px;line-height:1.55;margin:.4em 0;' +
        'padding-left:1.2em;text-align:left}',
      '.ks-bullets li{margin:.42em 0}',
      '.ks-bullets li::marker{color:' + theme.accent + '}',
      '.ks-bullets .level-1{margin-left:1.2em;font-size:.88em;opacity:.92}',
      '.ks-bullets .level-2{margin-left:2.4em;font-size:.8em;opacity:.85}',
      '.ks-bullets .level-3,.ks-bullets .level-4{margin-left:3.4em;' +
        'font-size:.74em;opacity:.8}',
      '.ks-columns{display:grid;grid-template-columns:1fr 1fr;gap:44px}',
      '.ks-big-number{font-size:110px;font-weight:800;color:' + theme.accent +
        ';text-align:center;margin:24px 0}',
      '.ks-element{position:absolute}',
      '.ks-el-text{width:100%;height:100%;line-height:1.4;overflow:hidden}',
      '.ks-el-shape{display:flex;align-items:center;justify-content:center;' +
        'text-align:center}',
      '.ks-el-placeholder{width:100%;height:100%;display:flex;' +
        'align-items:center;justify-content:center;border:2px dashed ' +
        theme.accent + ';border-radius:10px;opacity:.8}',
      '.ks-el-chart{width:100%;height:100%;display:flex;' +
        'flex-direction:column}',
      '.ks-chart-title{font-size:20px;font-weight:700;text-align:center;' +
        'margin-bottom:6px}',
      '.ks-notes{position:absolute;left:72px;right:72px;bottom:44px;' +
        'background:rgba(0,0,0,.72);color:#fff;border-radius:10px;' +
        'padding:14px 18px;font-size:17px;line-height:1.55;display:none;z-index:5}',
      'body.show-notes .ks-slide.active .ks-notes{display:block}',
      '.ks-page-num{position:absolute;right:26px;bottom:16px;' +
        'font-size:14px;opacity:.65}',
      '.ks-progress{position:fixed;left:0;bottom:0;height:4px;background:' +
        theme.accent + ';transition:width .25s;z-index:10}',
      '.ks-hud{position:fixed;left:16px;bottom:12px;color:#cbd5e1;' +
        'font-size:13px;opacity:.75;z-index:10;font-family:sans-serif}',
      'body.overview{overflow:auto}',
      'body.overview .ks-deck{height:auto;display:grid;' +
        'grid-template-columns:repeat(auto-fill,minmax(360px,1fr));' +
        'gap:16px;padding:16px}',
      'body.overview .ks-slide{position:relative;display:flex;' +
        'aspect-ratio:16/9;padding:24px 30px;font-size:60%;cursor:pointer;' +
        'border-radius:10px}',
      'body.overview .ks-slide h1{font-size:30px}',
      'body.overview .ks-slide h2{font-size:23px}',
      'body.overview .ks-bullets{font-size:15px}',
      '.ks-slide[data-transition="fade"].active{animation:ksFade .45s ease}',
      '.ks-slide[data-transition="slide"].active{animation:ksSlide .45s ease}',
      '.ks-slide[data-transition="zoom"].active{animation:ksZoom .45s ease}',
      '.ks-slide[data-transition="flip"].active{animation:ksFlip .55s ease}',
      '@keyframes ksFade{from{opacity:0}to{opacity:1}}',
      '@keyframes ksSlide{from{opacity:0;transform:translateX(56px)}' +
        'to{opacity:1;transform:none}}',
      '@keyframes ksZoom{from{opacity:0;transform:scale(.92)}' +
        'to{opacity:1;transform:none}}',
      '@keyframes ksFlip{from{opacity:0;transform:perspective(900px) ' +
        'rotateY(38deg)}to{opacity:1;transform:none}}',
      '@media print{body{overflow:visible;background:#fff}' +
        '.ks-deck{width:auto;height:auto}' +
        '.ks-slide{position:relative;display:flex!important;' +
        'width:100%;height:100vh;page-break-after:always;' +
        '-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
        '.ks-progress,.ks-hud{display:none}' +
        '.ks-notes{display:block;position:static;margin-top:18px;' +
        'background:#f1f5f9;color:#111}}'
    ].join('\n');
  }

  function slidesNavJS(total) {
    return [
      '(function(){',
      'var slides=[].slice.call(document.querySelectorAll(".ks-slide"));',
      'var bar=document.querySelector(".ks-progress");',
      'var hud=document.querySelector(".ks-hud");',
      'var cur=0;',
      'function show(n){',
      'cur=Math.max(0,Math.min(slides.length-1,n));',
      'slides.forEach(function(s,i){s.classList.toggle("active",i===cur)});',
      'if(bar)bar.style.width=((cur+1)/slides.length*100)+"%";',
      'if(hud)hud.textContent=(cur+1)+" / "+slides.length+' +
        '"　←/→ 換頁　O 總覽　N 備註　F 全螢幕";',
      'try{history.replaceState(null,"","#"+(cur+1))}catch(e){}',
      '}',
      'function next(){show(cur+1)}',
      'function prev(){show(cur-1)}',
      'document.addEventListener("keydown",function(e){',
      'if(e.key==="ArrowRight"||e.key===" "||e.key==="PageDown"){e.preventDefault();next()}',
      'else if(e.key==="ArrowLeft"||e.key==="PageUp"){e.preventDefault();prev()}',
      'else if(e.key==="Home")show(0);',
      'else if(e.key==="End")show(slides.length-1);',
      'else if(e.key==="o"||e.key==="O")document.body.classList.toggle("overview");',
      'else if(e.key==="n"||e.key==="N")document.body.classList.toggle("show-notes");',
      'else if(e.key==="f"||e.key==="F"){',
      'if(document.fullscreenElement)document.exitFullscreen();',
      'else if(document.documentElement.requestFullscreen)' +
        'document.documentElement.requestFullscreen();}',
      'else if(e.key==="p"||e.key==="P")window.print();',
      '});',
      'document.addEventListener("click",function(e){',
      'if(document.body.classList.contains("overview")){',
      'var s=e.target.closest?e.target.closest(".ks-slide"):null;',
      'if(s){document.body.classList.remove("overview");' +
        'show(Number(s.getAttribute("data-index"))||0)}return}',
      'if(e.clientX>window.innerWidth*0.62)next();',
      'else if(e.clientX<window.innerWidth*0.38)prev();',
      '});',
      'var tx=null;',
      'document.addEventListener("touchstart",function(e){' +
        'tx=e.touches[0].clientX},{passive:true});',
      'document.addEventListener("touchend",function(e){',
      'if(tx===null)return;',
      'var dx=e.changedTouches[0].clientX-tx;tx=null;',
      'if(dx<-48)next();else if(dx>48)prev();',
      '},{passive:true});',
      'var start=parseInt((location.hash||"").slice(1),10);',
      'show(isFinite(start)?start-1:0);',
      '})();'
    ].join('\n');
  }

  function slidesToHTML(deck, opts) {
    var o = isObj(opts) ? opts : {};
    var d = normalizeSlides(deck);
    var theme = findTheme(d.theme) || THEMES[0];
    var slidesHtml = d.slides.map(function (slide, i) {
      return slideToHTML(slide, theme, i, d.slides.length);
    }).join('\n');
    var inner = '<main class="ks-deck">\n' + slidesHtml + '\n</main>' +
      '<div class="ks-progress"></div><div class="ks-hud"></div>';
    if (o.standalone === false) return inner;
    return '<!DOCTYPE html>\n<html lang="zh-Hant">\n<head>\n' +
      '<meta charset="utf-8">\n' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">\n' +
      '<title>' + escapeHtml(d.title) + '</title>\n' +
      (d.author ? '<meta name="author" content="' +
        escapeAttr(d.author) + '">\n' : '') +
      '<style>\n' + slidesCSS(theme) + '\n</style>\n</head>\n<body>\n' +
      inner + '\n<script>\n' + slidesNavJS(d.slides.length) +
      '\n<\/script>\n</body>\n</html>\n';
  }

  function slidesToMarkdown(deck, opts) {
    var o = isObj(opts) ? opts : {};
    var d = normalizeSlides(deck);
    var parts = [];
    if (o.frontMatter !== false) {
      parts.push('---\ntitle: ' + JSON.stringify(d.title) +
        '\nauthor: ' + JSON.stringify(d.author) +
        '\ntheme: ' + d.theme + '\n---');
    }
    d.slides.forEach(function (slide, index) {
      var lines = [];
      if (index > 0 || o.frontMatter === false) lines.push('---', '');
      if (slide.title) {
        lines.push((slide.layout === 'title' ? '# ' : '## ') +
          escapeMarkdown(slide.title), '');
      }
      if (slide.subtitle) {
        lines.push('*' + escapeMarkdown(slide.subtitle) + '*', '');
      }
      if (slide.body) lines.push(slide.body, '');
      slide.bullets.forEach(function (b) {
        lines.push('  '.repeat(b.level) + '- ' + escapeMarkdown(b.text));
      });
      if (slide.bullets.length) lines.push('');
      slide.elements.forEach(function (el) {
        if (el.type === 'image' && el.src) {
          lines.push('![' + escapeMarkdown(el.alt || el.text) + '](' +
            safeUrl(el.src) + ')', '');
        } else if (el.type === 'chart') {
          if (el.text) lines.push('**' + escapeMarkdown(el.text) + '**', '');
          lines.push('| 項目 | 數值 |', '| --- | --- |');
          el.chart.data.forEach(function (row) {
            lines.push('| ' + escapeMarkdown(row.label) + ' | ' +
              row.value + ' |');
          });
          lines.push('');
        } else if (el.text) {
          lines.push(escapeMarkdown(el.text), '');
        }
      });
      if (slide.notes && o.includeNotes !== false) {
        lines.push('<!-- 講者備註：' +
          slide.notes.replace(/-->/g, '—>') + ' -->', '');
      }
      parts.push(lines.join('\n').trim());
    });
    return parts.join('\n\n') + '\n';
  }
  function slidesFromMarkdown(md, opts) {
    var o = isObj(opts) ? opts : {};
    var source = str(md).replace(/\r\n?/g, '\n');
    var title = o.title || '';
    var author = o.author || '';
    var theme = o.theme || 'midnight';
    var fm = source.match(/^---\n([\s\S]*?)\n---\n?/);
    if (fm) {
      fm[1].split('\n').forEach(function (line) {
        var kv = line.match(/^(\w+):\s*(.*)$/);
        if (!kv) return;
        var value = kv[2].trim().replace(/^"|"$/g, '');
        if (kv[1] === 'title' && !title) title = value;
        if (kv[1] === 'author' && !author) author = value;
        if (kv[1] === 'theme') theme = value;
      });
      source = source.slice(fm[0].length);
    }
    var chunks = source.split(/^\s*---\s*$/m)
      .map(function (c) { return c.trim(); }).filter(Boolean);
    if (!chunks.length) chunks = [''];
    var slides = chunks.map(function (chunk, idx) {
      var slide = { layout: idx === 0 ? 'title' : 'title-content',
        title: '', subtitle: '', bullets: [], body: '', notes: '',
        elements: [] };
      var bodyLines = [];
      chunk.split('\n').forEach(function (line) {
        var m;
        if ((m = line.match(/^<!--\s*講者備註：([\s\S]*?)-->$/))) {
          slide.notes = m[1].trim();
        } else if ((m = line.match(/^#\s+(.*)$/)) && !slide.title) {
          slide.title = unescapeMarkdown(m[1].trim());
          slide.layout = 'title';
          if (!title) title = slide.title;
        } else if ((m = line.match(/^##\s+(.*)$/)) && !slide.title) {
          slide.title = unescapeMarkdown(m[1].trim());
        } else if ((m = line.match(/^\*([^*]+)\*$/)) && !slide.subtitle) {
          slide.subtitle = unescapeMarkdown(m[1]);
        } else if ((m = line.match(/^(\s*)[-*+]\s+(.*)$/))) {
          slide.bullets.push({
            text: unescapeMarkdown(m[2].replace(/\*\*([^*]+)\*\*/g, '$1')),
            level: clamp(Math.floor(m[1].length / 2), 0, 4)
          });
        } else if ((m = line.trim().match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/))) {
          slide.elements.push(createElement('image', {
            src: m[2], alt: m[1], x: 58, y: 22, w: 36, h: 52
          }));
          if (slide.layout === 'title-content') slide.layout = 'image-right';
        } else if (line.trim()) {
          bodyLines.push(line.trim());
        }
      });
      slide.body = bodyLines.join('\n');
      return createSlide(slide);
    });
    return createSlides({
      title: title || '未命名簡報', author: author,
      theme: theme, slides: slides
    });
  }

  /* ---------------------------------------------------------- 主題與版面 */

  var THEMES = [
    { id: 'midnight', name: '午夜藍', bg: '#0f172a', fg: '#f1f5f9',
      accent: '#38bdf8', accent2: '#f59e0b',
      font: '"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif' },
    { id: 'paper', name: '紙本白', bg: '#ffffff', fg: '#1f2430',
      accent: '#2563eb', accent2: '#dc2626',
      font: '"Noto Serif TC","Songti TC","PMingLiU",serif' },
    { id: 'forest', name: '森林綠', bg: '#0c2b21', fg: '#ecfdf5',
      accent: '#34d399', accent2: '#fbbf24',
      font: '"Noto Sans TC","PingFang TC",sans-serif' },
    { id: 'sunset', name: '落日橘', bg: '#2b1207', fg: '#fff7ed',
      accent: '#fb923c', accent2: '#f472b6',
      font: '"Noto Sans TC","PingFang TC",sans-serif' },
    { id: 'lavender', name: '薰衣草', bg: '#f5f3ff', fg: '#2e1065',
      accent: '#7c3aed', accent2: '#db2777',
      font: '"Noto Sans TC","PingFang TC",sans-serif' },
    { id: 'mono', name: '極簡黑白', bg: '#fafafa', fg: '#111111',
      accent: '#111111', accent2: '#6b7280',
      font: '"Helvetica Neue",Arial,"Noto Sans TC",sans-serif' },
    { id: 'ocean', name: '海洋青', bg: '#042f3e', fg: '#ecfeff',
      accent: '#22d3ee', accent2: '#a3e635',
      font: '"Noto Sans TC","PingFang TC",sans-serif' },
    { id: 'sakura', name: '櫻花粉', bg: '#fff1f2', fg: '#4c0519',
      accent: '#e11d48', accent2: '#f59e0b',
      font: '"Noto Serif TC","Songti TC",serif' },
    { id: 'amber', name: '琥珀酒吧', bg: '#1c1005', fg: '#fef3c7',
      accent: '#f59e0b', accent2: '#b45309',
      font: '"Noto Serif TC","Songti TC",serif' },
    { id: 'slate', name: '石板灰', bg: '#1e293b', fg: '#e2e8f0',
      accent: '#94a3b8', accent2: '#38bdf8',
      font: '"Noto Sans TC","PingFang TC",sans-serif' }
  ];
  function findTheme(id) {
    for (var i = 0; i < THEMES.length; i++) {
      if (THEMES[i].id === id) return THEMES[i];
    }
    return null;
  }

  var LAYOUTS = [
    { id: 'title', name: '標題頁', desc: '置中大標題與副標題，適合開場' },
    { id: 'title-content', name: '標題＋內容', desc: '標題加條列重點，最常用版面' },
    { id: 'section', name: '章節分隔', desc: '大字章節名，區隔簡報段落' },
    { id: 'two-column', name: '雙欄', desc: '條列自動分成左右兩欄' },
    { id: 'comparison', name: '對照比較', desc: '左右對照兩個方案或前後差異' },
    { id: 'quote', name: '引言', desc: '置中引言與出處' },
    { id: 'image-right', name: '左文右圖', desc: '文字在左、圖片元素在右' },
    { id: 'chart', name: '圖表', desc: '標題加圖表元素，呈現數據' },
    { id: 'big-number', name: '大數字', desc: '單一關鍵數字放大呈現' },
    { id: 'agenda', name: '議程', desc: '列出本次報告的段落順序' },
    { id: 'blank', name: '空白', desc: '只有自由元素與內文' }
  ];
  function findLayout(id) {
    for (var i = 0; i < LAYOUTS.length; i++) {
      if (LAYOUTS[i].id === id) return LAYOUTS[i];
    }
    return null;
  }

  /* ---------------------------------------------------------- 文件範本 */

  function H(level, text) { return createBlock('heading', { level: level, text: text }); }
  function P(text, align) {
    return createBlock('paragraph', { text: text, align: align || 'left' });
  }
  function PR(runs) { return createBlock('paragraph', { runs: runs }); }
  function R(text, style) { return createRun(text, style); }
  function UL(items) {
    return createBlock('list', {
      items: items.map(function (t) {
        return typeof t === 'string' ? { text: t } : t;
      })
    });
  }
  function OL(items) {
    var block = UL(items);
    block.ordered = true;
    return block;
  }
  function TBL(rows, caption) {
    return createBlock('table', { rows: rows, headerRow: true, caption: caption || '' });
  }
  function NOTE(variant, caption, text) {
    return createBlock('callout', { variant: variant, caption: caption, text: text });
  }
  function QUOTE(text) { return createBlock('quote', { text: text }); }
  function DIV() { return createBlock('divider'); }

  var templates = [
    {
      id: 'meeting-notes', name: '會議紀錄', icon: '🗒️',
      desc: '議程、決議與待辦事項，附負責人與期限表格',
      create: function () {
        return createDoc({
          title: '會議紀錄', author: '',
          header: '{title}', footer: '第 {page} 頁',
          blocks: [
            H(1, '會議紀錄'),
            TBL([
              ['項目', '內容'],
              ['會議名稱', '（請填寫會議名稱）'],
              ['日期時間', '2026 年 12 月 15 日 14:00–15:30'],
              ['地點', '會議室 A／線上會議'],
              ['主席', ''],
              ['紀錄', ''],
              ['出席者', ''],
              ['請假者', '']
            ]),
            H(2, '一、議程'),
            OL(['確認上次會議待辦事項進度', '本期工作報告', '提案討論', '臨時動議']),
            H(2, '二、討論重點'),
            H(3, '1. 上次待辦事項追蹤'),
            P('逐項確認上次會議決議的執行狀況，未完成項目請說明原因與新的預計完成日期。'),
            H(3, '2. 本期工作報告'),
            P('各單位報告本期成果、遇到的問題，以及需要跨部門協調的事項。'),
            H(3, '3. 提案討論'),
            P('記錄每個提案的背景、不同意見與最後共識，避免只寫結論而遺失討論脈絡。'),
            H(2, '三、決議事項'),
            UL(['決議一：（請填寫）', '決議二：（請填寫）']),
            H(2, '四、待辦事項'),
            TBL([
              ['編號', '待辦事項', '負責人', '期限', '狀態'],
              ['1', '', '', '', '未開始'],
              ['2', '', '', '', '未開始'],
              ['3', '', '', '', '未開始']
            ], '表一：本次會議待辦事項追蹤表'),
            H(2, '五、下次會議'),
            P('預計於下週同一時間召開，請各負責人於會前一天回報待辦進度。'),
            NOTE('tip', '紀錄小提示', '會議結束後 24 小時內寄出紀錄，待辦事項務必有負責人與明確期限。')
          ]
        });
      }
    },
    {
      id: 'report', name: '工作報告', icon: '📊',
      desc: '摘要、成果、問題分析與下期計畫的正式報告',
      create: function () {
        return createDoc({
          title: '工作報告', header: '{title}｜{author}',
          footer: '第 {page} 頁',
          blocks: [
            H(1, '工作報告'),
            PR([R('報告人：'), R('（姓名）', { bold: true }),
              R('　部門：'), R('（部門）', { bold: true }),
              R('　期間：2026 年 12 月 1 日至 12 月 15 日')]),
            H(2, '摘要'),
            P('本期完成三項主要工作：新版網站上線、客戶訪談十二家、內部流程文件整理。整體進度符合預期，惟供應商交付延遲影響第二階段時程，已提出替代方案。'),
            H(2, '一、本期成果'),
            TBL([
              ['工作項目', '目標', '實際成果', '達成率'],
              ['網站改版上線', '12 月 10 日', '12 月 9 日上線', '100%'],
              ['客戶訪談', '10 家', '12 家', '120%'],
              ['流程文件', '8 份', '6 份', '75%']
            ], '表一：本期目標與達成情形'),
            H(2, '二、問題與分析'),
            H(3, '供應商交付延遲'),
            P('原定 12 月 5 日交付的素材延至 12 月 12 日，主因為供應商人力調度問題。已要求對方提出補救計畫，並評估備援廠商。'),
            H(3, '流程文件進度落後'),
            P('文件撰寫需要跨部門確認，等待回覆時間較長。建議改採固定審閱時段，縮短往返次數。'),
            H(2, '三、下期計畫'),
            OL([
              '完成剩餘兩份流程文件並公告實施',
              '啟動第二階段功能開發，預計三週完成',
              '舉辦一場客戶回饋座談會'
            ]),
            H(2, '四、需要的支援'),
            UL(['協調備援供應商的採購流程', '增加一名文件審閱人力']),
            NOTE('info', '附註', '本報告數據截至 12 月 15 日，詳細資料請參閱附件。')
          ]
        });
      }
    },
    {
      id: 'resume', name: '履歷表', icon: '🧑‍💼',
      desc: '個人簡介、工作經歷、技能與學歷的履歷範本',
      create: function () {
        return createDoc({
          title: '履歷表',
          blocks: [
            H(1, '王小明'),
            P('前端工程師｜台北市｜example@email.com｜0912-345-678', 'center'),
            DIV(),
            H(2, '個人簡介'),
            P('具五年網頁開發經驗，專注於打造快速、易用且可維護的產品介面。曾主導電商網站改版，將結帳轉換率提升 18%，並建立團隊共用的元件庫與測試流程。'),
            H(2, '工作經歷'),
            H(3, '資深前端工程師 — 某某科技（2022–至今）'),
            UL([
              '主導產品官網與會員中心改版，頁面載入時間縮短 45%',
              '建立設計系統與元件庫，跨三個產品線共用',
              '導入自動化測試，核心流程覆蓋率達 85%',
              '帶領三名工程師進行 code review 與技術分享'
            ]),
            H(3, '前端工程師 — 某某資訊（2020–2022）'),
            UL([
              '開發企業內部儀表板，整合即時資料圖表',
              '與設計師協作建立響應式版面規範'
            ]),
            H(2, '專業技能'),
            TBL([
              ['類別', '技能'],
              ['程式語言', 'JavaScript、TypeScript、HTML、CSS'],
              ['框架與工具', 'React、Vue、Node.js、Git'],
              ['其他', '效能優化、無障礙設計、自動化測試']
            ]),
            H(2, '學歷'),
            P('國立某某大學 資訊管理學系 學士（2016–2020）'),
            H(2, '語言能力'),
            UL(['中文：母語', '英文：流利，可進行技術討論與文件撰寫']),
            NOTE('tip', '投遞前檢查', '依應徵職缺調整關鍵字，量化成果比形容詞更有說服力。')
          ]
        });
      }
    },
    {
      id: 'proposal', name: '企劃書', icon: '🚀',
      desc: '背景、目標、執行計畫、預算與風險評估',
      create: function () {
        return createDoc({
          title: '企劃書', header: '{title}', footer: '第 {page} 頁',
          blocks: [
            H(1, '企劃書：社區共享工具站'),
            PR([R('提案人：', { bold: true }), R('（姓名／單位）'),
              R('　日期：', { bold: true }), R('2026 年 12 月 15 日')]),
            H(2, '一、背景與動機'),
            P('社區住戶家中常備電鑽、梯子等工具，但一年使用次數屈指可數。共享工具站能減少重複購買、節省收納空間，也讓鄰里之間多一個互助的接觸點。'),
            H(2, '二、目標'),
            UL([
              '三個月內募集 100 件可借用工具',
              '建立線上借還登記與押金制度',
              '每月舉辦一場維修教學活動'
            ]),
            H(2, '三、執行計畫'),
            TBL([
              ['階段', '期間', '工作內容', '負責人'],
              ['籌備', '第 1–2 週', '場地洽談、募集宣傳', ''],
              ['建置', '第 3–6 週', '清單盤點、借還系統上線', ''],
              ['營運', '第 7 週起', '開放借用、每月活動', '']
            ], '表一：執行時程'),
            H(2, '四、預算估計'),
            TBL([
              ['項目', '金額（新台幣）', '說明'],
              ['貨架與收納', '18,000', '二手貨架三組'],
              ['保險', '6,000', '年度公共意外險'],
              ['宣傳印刷', '3,000', '海報與傳單'],
              ['總計', '27,000', '']
            ]),
            H(2, '五、預期效益'),
            P('以每戶每年減少一次工具購買估算，兩百戶參與即可減少約六萬元的消費支出，並降低閒置物品造成的浪費。'),
            H(2, '六、風險與因應'),
            UL([
              '工具損壞：借用前拍照登記，押金制度 cover 維修費',
              '參與度不足：結合里民活動宣傳，首月免押金',
              '管理人力：招募志工輪班，每週兩班次'
            ]),
            NOTE('warning', '注意事項', '電動工具借用須完成安全說明簽署，未滿十八歲不得借用危險機具。')
          ]
        });
      }
    },
    {
      id: 'letter', name: '正式信件', icon: '✉️',
      desc: '商務往來信件，含稱謂、內文與敬語結尾',
      create: function () {
        return createDoc({
          title: '正式信件',
          blocks: [
            P('某某股份有限公司', 'right'),
            P('業務部 經理 陳大文 先生', 'right'),
            P('2026 年 12 月 15 日', 'right'),
            DIV(),
            P('敬愛的陳經理：'),
            P('您好。感謝貴公司長期以來對本公司的支持與信任。謹就雙方合作合約即將屆期一事，致函說明續約安排，敬請撥冗參閱。'),
            P('現行合約將於 2027 年 1 月 31 日屆滿。考量過去一年合作順利，本公司希望以相同條件續約一年，並新增每月一次的服務檢討會議，確保雙方溝通即時、問題能快速處理。'),
            P('隨函附上續約合約草案一份，煩請貴公司法務部門審閱。如有任何條款需要調整，歡迎隨時與我聯繫，我們將儘速回覆。'),
            P('再次感謝貴公司的支持，期待未來持續攜手合作，共創雙贏。'),
            P('敬祝　商祺'),
            P('', 'right'),
            P('某某有限公司', 'right'),
            P('業務代表　林小華　敬上', 'right'),
            DIV(),
            P('附件：續約合約草案一份'),
            P('聯絡方式：example@email.com／02-1234-5678')
          ]
        });
      }
    },
    {
      id: 'thesis-outline', name: '論文大綱', icon: '🎓',
      desc: '研究動機、文獻探討、方法與預期貢獻的學術大綱',
      create: function () {
        return createDoc({
          title: '論文大綱', header: '{title}', footer: '第 {page} 頁',
          blocks: [
            H(1, '論文題目（暫定）'),
            P('副標題：研究範圍或方法的補充說明', 'center'),
            H(2, '摘要'),
            P('以三百字說明研究問題、方法、主要發現與貢獻。摘要應能獨立閱讀，讓讀者在不看全文的情況下掌握研究全貌。'),
            PR([R('關鍵詞：', { bold: true }), R('關鍵詞一、關鍵詞二、關鍵詞三')]),
            H(2, '第一章　緒論'),
            H(3, '1.1 研究背景與動機'),
            P('說明現象為何值得研究，引用統計數據或實務觀察建立問題的重要性。'),
            H(3, '1.2 研究問題與目的'),
            OL(['研究問題一', '研究問題二', '研究問題三']),
            H(3, '1.3 研究範圍與限制'),
            H(2, '第二章　文獻探討'),
            H(3, '2.1 理論基礎'),
            H(3, '2.2 相關實證研究'),
            H(3, '2.3 文獻評述與研究缺口'),
            P('整理既有研究的共識與分歧，指出尚未被回答的問題，作為本研究的切入點。'),
            H(2, '第三章　研究方法'),
            H(3, '3.1 研究架構與假設'),
            H(3, '3.2 研究對象與抽樣'),
            H(3, '3.3 測量工具與信效度'),
            H(3, '3.4 資料分析方法'),
            H(2, '第四章　研究結果'),
            H(2, '第五章　討論與結論'),
            H(3, '5.1 研究發現討論'),
            H(3, '5.2 理論與實務意涵'),
            H(3, '5.3 研究限制與未來建議'),
            H(2, '參考文獻'),
            UL([
              '作者（年份）。書名。出版地：出版社。',
              '作者（年份）。文章標題。期刊名稱，卷（期），頁碼。'
            ]),
            NOTE('info', '寫作提醒', '各章標題與目錄編號保持一致，引用格式依學校規定（APA 等）統一。')
          ]
        });
      }
    },
    {
      id: 'blog-post', name: '部落格文章', icon: '✍️',
      desc: '吸引人的開頭、小標、引言與行動呼籲',
      create: function () {
        return createDoc({
          title: '部落格文章',
          blocks: [
            H(1, '我如何用三十天養成晨間寫作習慣'),
            P('作者：你的名字｜2026 年 12 月 15 日｜閱讀時間約 5 分鐘'),
            P('去年冬天，我給自己一個挑戰：每天早上起床後，先寫五百字再看手機。三十天後，這個小習慣徹底改變了我一天的狀態。'),
            H(2, '為什麼是早上？'),
            P('早上是意志力最完整的時刻。把最重要的事放在最前面，就不必一整天都在「等一下再做」的焦慮裡打轉。'),
            QUOTE('你不需要變得更自律，你只需要把好習慣放在對的時間。'),
            H(2, '我的三個做法'),
            OL([
              '前一晚把筆記本放在枕頭旁邊',
              '只寫五百字，不修飾、不回頭看',
              '寫完才允許自己沖咖啡'
            ]),
            H(2, '遇到的困難'),
            P('第三週開始出現倦怠感。我把目標降到兩百字，反而順利度過低潮。習慣的關鍵是「不要中斷」，而不是「每次都完美」。'),
            H(2, '結語'),
            P('如果你也想試試，從明天早上開始，寫下兩百字就好。三十天後，你會感謝今天的自己。'),
            NOTE('tip', '讀者互動', '歡迎在留言區分享你的晨間儀式，我會逐一回覆。')
          ]
        });
      }
    },
    {
      id: 'sop', name: '標準作業流程', icon: '📋',
      desc: '目的、範圍、步驟、異常處理與版本紀錄',
      create: function () {
        return createDoc({
          title: '標準作業流程（SOP）', header: '{title}',
          footer: '文件編號：SOP-001｜第 {page} 頁',
          blocks: [
            H(1, '標準作業流程：客戶退貨處理'),
            TBL([
              ['項目', '內容'],
              ['文件編號', 'SOP-001'],
              ['版本', '1.0'],
              ['制定日期', '2026 年 12 月 15 日'],
              ['負責單位', '客服部'],
              ['核准', '']
            ]),
            H(2, '一、目的'),
            P('確保客戶退貨申請能以一致、快速且友善的方式處理，維護顧客滿意度並降低作業錯誤。'),
            H(2, '二、適用範圍'),
            P('適用於所有透過官網與實體門市購買、於到貨七日內提出退貨申請的訂單。'),
            H(2, '三、作業步驟'),
            OL([
              '接收申請：確認訂單編號與退貨原因，於系統建立案件',
              '資格審核：檢查是否在期限內、商品狀態是否符合規定',
              '安排取件：通知物流於兩個工作天內到府收件',
              '商品檢驗：倉庫收到商品後三個工作天內完成檢驗',
              '退款處理：檢驗通過後五個工作天內退款至原付款方式',
              '結案通知：寄送結案信件並更新案件狀態'
            ]),
            H(2, '四、異常處理'),
            TBL([
              ['異常情形', '處理方式', '升級對象'],
              ['商品有使用痕跡', '拍照存證，與客戶協商部分退款', '客服主管'],
              ['超過退貨期限', '說明規定，提供維修或換貨選項', '客服主管'],
              ['物流遺失包裹', '啟動理賠流程，先行退款給客戶', '營運經理']
            ]),
            H(2, '五、相關文件'),
            UL(['退貨政策公告', '退款作業規範', '物流合作合約']),
            H(2, '六、版本紀錄'),
            TBL([
              ['版本', '日期', '修訂內容', '修訂人'],
              ['1.0', '2026-12-15', '初版制定', '']
            ]),
            NOTE('warning', '注意', '涉及食品安全或衛生用品，依法規不得退換，請先確認商品類別。')
          ]
        });
      }
    }
  ];
  function findTemplate(id) {
    for (var i = 0; i < templates.length; i++) {
      if (templates[i].id === id) return templates[i];
    }
    return null;
  }

  /* ---------------------------------------------------------- 簡報範本 */

  function S(layout, title, subtitle, bullets, body, notes, elements) {
    return createSlide({
      layout: layout, title: title || '', subtitle: subtitle || '',
      bullets: bullets || [], body: body || '', notes: notes || '',
      elements: elements || []
    });
  }
  function chartEl(title, kind, data, x, y, w, h) {
    return createElement('chart', {
      text: title, chart: { kind: kind, data: data },
      x: x === undefined ? 14 : x, y: y === undefined ? 26 : y,
      w: w === undefined ? 72 : w, h: h === undefined ? 62 : h
    });
  }
  function shapeEl(shape, text, x, y, w, h, fill) {
    return createElement('shape', {
      shape: shape, text: text, x: x, y: y, w: w, h: h,
      fill: fill || '', fontSize: 20
    });
  }

  var slideTemplates = [
    {
      id: 'product-launch', name: '產品發表', icon: '🚀',
      desc: '痛點、解法、功能、定價與行動呼籲',
      create: function () {
        return createSlides({
          title: '產品發表簡報', theme: 'midnight',
          slides: [
            S('title', '全新登場：WhiskyBoss Note', '讓筆記自己整理自己',
              [], '', '開場先停頓三秒，讓觀眾看清楚產品名稱與標語。'),
            S('title-content', '我們遇到的問題', '', [
              '筆記散落在五個不同的 App 裡',
              '找一份三個月前的會議紀錄平均要花 12 分鐘',
              '團隊知識隨著人員離職一起消失'
            ], '', '用一個真實故事開頭，比統計數字更能抓住注意力。'),
            S('section', '我們的解法', '一個入口，全部搞定'),
            S('title-content', '三大核心功能', '', [
              { text: '自動分類：依內容自動標籤與歸檔', bold: true },
              { text: '語意搜尋：用自然語言找筆記', level: 1 },
              { text: '即時協作：多人同時編輯不衝突', bold: true },
              { text: '離線可用，連線後自動同步', level: 1 },
              { text: '版本歷史：任何修改都能還原', bold: true }
            ]),
            S('chart', '試用用戶成長', '上線六個月，月活躍用戶突破四萬',
              [], '', '強調第三個月開始的加速成長，說明口碑效應。',
              [chartEl('月活躍用戶（千人）', 'line', [
                { label: '7月', value: 3 }, { label: '8月', value: 6 },
                { label: '9月', value: 11 }, { label: '10月', value: 19 },
                { label: '11月', value: 28 }, { label: '12月', value: 42 }
              ])]),
            S('two-column', '定價方案', '', [
              '免費版：個人使用', '無限筆記', '基本搜尋',
              '專業版：每月 149 元', '團隊協作', '進階 AI 分類', '優先客服支援'
            ]),
            S('title', '今天就開始', '前一千名註冊享三個月專業版免費',
              [], '', '結尾給出明確的下一步與期限，推動立即行動。')
          ]
        });
      }
    },
    {
      id: 'quarterly-report', name: '季度報告', icon: '📈',
      desc: '營收、用戶、產品進度與下季目標',
      create: function () {
        return createSlides({
          title: '2026 第四季營運報告', theme: 'slate',
          slides: [
            S('title', '2026 第四季營運報告', '報告人：營運團隊｜12 月 15 日'),
            S('agenda', '今天的議程', '', [
              '營收與財務概況', '用戶成長', '產品里程碑',
              '挑戰與對策', '下季目標'
            ]),
            S('chart', '季度營收', '單位：百萬元，較上季成長 18%', [], '',
              '先講結論再講數字：成長主要來自企業客戶續約。',
              [chartEl('各季營收', 'bar', [
                { label: 'Q1', value: 82 }, { label: 'Q2', value: 95 },
                { label: 'Q3', value: 104 }, { label: 'Q4', value: 123 }
              ])]),
            S('big-number', '月活躍用戶', '較上季增加 26%', [],
              '128 萬', '大數字頁只講一件事，停頓讓觀眾吸收。'),
            S('title-content', '產品里程碑', '', [
              '十月：新版行動 App 上線，下載量突破五十萬',
              '十一月：企業版權限管理完成，通過資安稽核',
              '十二月：開放 API，首批 40 家合作夥伴接入'
            ]),
            S('comparison', '挑戰與對策', '', [
              '挑戰：客服回覆時間拉長', '挑戰：雲端成本上升 22%',
              '挑戰：關鍵職缺招募不易',
              '對策：導入智慧分流與自助中心',
              '對策：架構優化與預留實例',
              '對策：擴大遠距職缺與內部培訓'
            ]),
            S('title-content', '下季目標', '', [
              { text: '營收目標 1.4 億元', bold: true },
              '月活躍用戶突破 150 萬',
              '推出兩項企業級功能',
              '客服平均回覆時間降至四小時內'
            ], '', '結尾邀請主管針對目標優先順序給回饋。')
          ]
        });
      }
    },
    {
      id: 'teaching', name: '教學課程', icon: '🎓',
      desc: '學習目標、概念講解、練習與總結',
      create: function () {
        return createSlides({
          title: '教學簡報：資料視覺化入門', theme: 'paper',
          slides: [
            S('title', '資料視覺化入門', '第一課：選對圖表，故事自己會說話'),
            S('title-content', '今天的學習目標', '', [
              '分辨長條圖、折線圖、圓餅圖的適用情境',
              '避免三種最常見的誤導式圖表',
              '用一份真實資料完成自己的第一張圖'
            ]),
            S('section', '先想問題，再選圖表', '比較？趨勢？占比？'),
            S('two-column', '三種圖表怎麼選', '', [
              '長條圖：比較大小', '例：各分店月營收',
              '折線圖：看趨勢變化', '例：每日網站流量',
              '圓餅圖：看占比', '例：預算分配（類別 ≤ 5）'
            ]),
            S('chart', '範例：哪家分店賣得最好？', '長條圖讓差距一目了然',
              [], '', '請學員先猜答案，再揭曉圖表。',
              [chartEl('各分店月營收（萬元）', 'bar', [
                { label: '台北', value: 186 }, { label: '台中', value: 142 },
                { label: '高雄', value: 158 }, { label: '台南', value: 97 }
              ])]),
            S('title-content', '隨堂練習（10 分鐘）', '', [
              '打開練習檔案，內含一年的銷售資料',
              '選一種圖表呈現「哪個月份成長最快」',
              '寫下一句你從圖中讀到的結論',
              '與鄰座交換，互相檢查圖表是否誤導'
            ]),
            S('quote', '', '愛因斯坦（傳）', [],
              '如果你不能簡單地解釋它，你就還沒有真正理解它。'),
            S('title-content', '本課總結', '', [
              '圖表是回答問題的工具，不是裝飾',
              '比較用長條、趨勢用折線、占比用圓餅',
              '下課作業：找一張新聞圖表，寫下你的評論'
            ])
          ]
        });
      }
    },
    {
      id: 'business-proposal', name: '商業提案', icon: '💼',
      desc: '客戶痛點、方案、時程、報價與保證',
      create: function () {
        return createSlides({
          title: '商業提案簡報', theme: 'ocean',
          slides: [
            S('title', '為貴公司打造的數位轉型方案', '提案單位：某某顧問｜2026 年 12 月'),
            S('title-content', '我們聽到的挑戰', '', [
              '訂單處理仰賴人工表單，出錯率約 6%',
              '庫存資訊延遲一天，常發生超賣',
              '管理層缺乏即時營運儀表板'
            ], '', '先複述客戶的痛點，確認理解正確再談方案。'),
            S('title-content', '建議方案', '', [
              { text: '第一階段：訂單與庫存系統整合', bold: true },
              { text: '第二階段：即時儀表板與警示通知', bold: true },
              { text: '第三階段：員工培訓與流程文件', bold: true }
            ]),
            S('title-content', '預期效益', '', [
              '訂單處理時間縮短 60%',
              '庫存準確率提升至 99% 以上',
              '預估八個月內回收投資成本'
            ]),
            S('chart', '實施時程', '共十二週，分三階段交付', [], '',
              '強調每個階段都有可驗收的成果，不必等到最後。',
              [chartEl('各階段週數', 'bar', [
                { label: '需求確認', value: 2 }, { label: '系統整合', value: 5 },
                { label: '儀表板', value: 3 }, { label: '培訓上線', value: 2 }
              ])]),
            S('two-column', '投資方案', '', [
              '標準方案：86 萬元', '系統整合＋儀表板', '三個月保固',
              '完整方案：118 萬元', '含培訓與流程文件', '一年保固＋優先支援'
            ]),
            S('title', '下一步', '本週簽約，下週一啟動需求訪談',
              [], '', '給出明確時間點，並留下聯絡窗口。')
          ]
        });
      }
    },
    {
      id: 'research-talk', name: '研究發表', icon: '🔬',
      desc: '研究問題、方法、結果與討論',
      create: function () {
        return createSlides({
          title: '研究發表簡報', theme: 'lavender',
          slides: [
            S('title', '睡眠品質與學習成效的關係', '某某大學 心理學系｜研究發表'),
            S('title-content', '研究問題', '', [
              '睡眠時間長短是否影響隔日的記憶表現？',
              '午睡能否補償夜間睡眠不足？',
              '主觀睡眠品質與客觀測量是否一致？'
            ]),
            S('title-content', '研究方法', '', [
              '受試者：120 名大學生，隨機分三組',
              '操弄：睡眠 5 小時／7 小時／7 小時＋午睡 30 分鐘',
              '測量：隔日詞彙記憶測驗與反應時間',
              '控制：咖啡因攝取、測驗時間固定於上午十點'
            ]),
            S('chart', '主要結果', '記憶測驗正確率（%）', [], '',
              '指出 7 小時組與午睡組無顯著差異，午睡具補償效果。',
              [chartEl('各組正確率', 'bar', [
                { label: '5 小時', value: 61 }, { label: '7 小時', value: 78 },
                { label: '7 小時＋午睡', value: 76 }
              ])]),
            S('title-content', '討論', '', [
              '睡眠不足顯著降低記憶鞏固效果',
              '30 分鐘午睡可補償大部分損失',
              '限制：樣本僅限大學生，外部效度待驗證',
              '未來方向：加入腦波測量與長期追蹤'
            ]),
            S('title', '謝謝聆聽', '歡迎提問與交流', [], '',
              '預先準備方法細節與統計檢定結果，回答追問。')
          ]
        });
      }
    },
    {
      id: 'travel-share', name: '旅遊分享', icon: '🧳',
      desc: '行程、亮點、美食、預算與小提醒',
      create: function () {
        return createSlides({
          title: '旅遊分享：京都五日', theme: 'sakura',
          slides: [
            S('title', '京都五日慢旅行', '2026 年 11 月｜紅葉季'),
            S('agenda', '行程總覽', '', [
              '第一天：抵達與祇園夜遊',
              '第二天：嵐山竹林與天龍寺',
              '第三天：伏見稻荷與清酒品飲',
              '第四天：金閣寺與北野天滿宮',
              '第五天：錦市場採買與返程'
            ]),
            S('title-content', '最難忘的三個瞬間', '', [
              '清晨六點無人的竹林小徑，只有風吹過竹葉的聲音',
              '千本鳥居爬到半山腰，回望整個京都市景',
              '巷弄裡老奶奶經營的湯豆腐小店'
            ]),
            S('chart', '花費分布', '五天四夜，每人約 3.2 萬元', [], '',
              '機票住宿佔六成，餐食其實比想像中便宜。',
              [chartEl('花費占比（元）', 'pie', [
                { label: '機票', value: 9800 }, { label: '住宿', value: 8600 },
                { label: '餐食', value: 6200 }, { label: '交通', value: 3100 },
                { label: '購物', value: 4300 }
              ])]),
            S('title-content', '實用小提醒', '', [
              '紅葉季住宿至少提前兩個月預訂',
              '熱門景點早上八點前抵達，人潮差三倍',
              '市巴士一日券已停售，改用地下鐵巴士一日券',
              '多數小店只收現金，記得備足日圓'
            ]),
            S('quote', '', '旅行筆記', [],
              '旅行不是去看多少景點，而是回來後看世界的方式變了。')
          ]
        });
      }
    },
    {
      id: 'startup-pitch', name: '創業募資', icon: '🦄',
      desc: '市場、產品、商業模式、財務與募資需求',
      create: function () {
        return createSlides({
          title: '創業募資簡報', theme: 'forest',
          slides: [
            S('title', '鮮送 FreshGo', '產地直送餐廳，讓食材少走兩天路'),
            S('big-number', '市場規模', '台灣餐飲食材採購年產值', [],
              '1,800 億', '先給市場天花板，再談我們能拿多少。'),
            S('title-content', '痛點', '', [
              '餐廳每天凌晨派人去批發市場，耗時又耗人力',
              '價格不透明，同一批菜每家報價不同',
              '小農好產品找不到穩定通路'
            ]),
            S('title-content', '我們的產品', '', [
              { text: 'App 下單，隔日清晨送達', bold: true },
              { text: '即時報價，價格公開透明', bold: true },
              { text: '小農直供，減少三層中盤', bold: true }
            ]),
            S('chart', '營收成長', '上線十八個月，月營收突破 900 萬', [], '',
              '強調回購率 82%，成長來自留存而非燒錢買量。',
              [chartEl('月營收（萬元）', 'line', [
                { label: 'Q1', value: 120 }, { label: 'Q2', value: 260 },
                { label: 'Q3', value: 480 }, { label: 'Q4', value: 720 },
                { label: '本季', value: 905 }
              ])]),
            S('two-column', '商業模式', '', [
              '收入來源', '交易抽成 8%', '冷鏈配送費',
              '成本結構', '物流佔營收 11%', '毛利率 24%'
            ]),
            S('title-content', '募資需求', '', [
              '本輪募集 6,000 萬元，釋出 12% 股權',
              '40% 擴建冷鏈倉儲、35% 產品研發、25% 市場拓展',
              '目標：兩年內服務全台 5,000 家餐廳'
            ]),
            S('title', '一起改變食材供應鏈', '聯絡我們：pitch@example.com')
          ]
        });
      }
    },
    {
      id: 'whisky-tasting', name: '威士忌品飲會', icon: '🥃',
      desc: '產區、酒款、品飲筆記與餐酒搭配',
      create: function () {
        return createSlides({
          title: '威士忌品飲會', theme: 'amber',
          slides: [
            S('title', '蘇格蘭單一麥芽品飲之夜', '五大產區巡禮｜未滿十八歲禁止飲酒'),
            S('agenda', '今晚流程', '', [
              '產區風格簡介', '五款酒逐一品飲',
              '餐酒搭配小點', '自由交流與票選最愛'
            ]),
            S('two-column', '產區風格速覽', '', [
              '斯佩賽：花果、蜂蜜、優雅',
              '高地區：豐富多變、辛香',
              '低地區：輕盈、青草、柑橘',
              '艾雷島：泥煤、煙燻、海鹽',
              '坎培爾鎮：油潤、海風、鹹甜',
              '島嶼區：海鹽與香料並存'
            ]),
            S('title-content', '品飲筆記：艾雷島代表作', '', [
              '聞香：泥煤煙、碘酒、檸檬皮',
              '口感：厚實油潤，黑胡椒與海鹽',
              '尾韻：長而溫暖，煙燻感緩緩退去',
              '加幾滴水後，甜感與果香更明顯'
            ], '', '提醒大家：品飲重在感受，不必乾杯，適量即可。'),
            S('chart', '今晚票選結果', '最受歡迎酒款得票數', [], '',
              '公布結果前先讓大家猜測，增加互動感。',
              [chartEl('得票數', 'bar', [
                { label: '斯佩賽', value: 9 }, { label: '高地區', value: 6 },
                { label: '艾雷島', value: 12 }, { label: '低地區', value: 4 },
                { label: '坎培爾', value: 7 }
              ])]),
            S('title-content', '理性飲酒提醒', '', [
              '未滿十八歲禁止飲酒',
              '酒後不開車，指定駕駛或搭乘大眾運輸',
              '適量品飲，搭配食物與飲水'
            ])
          ]
        });
      }
    }
  ];
  function findSlideTemplate(id) {
    for (var i = 0; i < slideTemplates.length; i++) {
      if (slideTemplates[i].id === id) return slideTemplates[i];
    }
    return null;
  }

  /* ---------------------------------------------------------- 對外 API */

  KOS.data.office = {
    version: VERSION,
    formatVersion: FORMAT_VERSION,
    createDoc: createDoc,
    createSlides: createSlides,
    createBlock: createBlock,
    createSlide: createSlide,
    createElement: createElement,
    createRun: createRun,
    serializeDoc: serializeDoc,
    deserializeDoc: deserializeDoc,
    serializeSlides: serializeSlides,
    deserializeSlides: deserializeSlides,
    validateDoc: validateDoc,
    validateSlides: validateSlides,
    docToHTML: docToHTML,
    docToMarkdown: docToMarkdown,
    docFromMarkdown: docFromMarkdown,
    docToPlainText: docToPlainText,
    slidesToHTML: slidesToHTML,
    slidesToMarkdown: slidesToMarkdown,
    slidesFromMarkdown: slidesFromMarkdown,
    docStats: docStats,
    slidesStats: slidesStats,
    buildTOC: buildTOC,
    docOutline: docOutline,
    templates: templates,
    slideTemplates: slideTemplates,
    themes: THEMES,
    layouts: LAYOUTS,
    docOps: docOps,
    slideOps: slideOps,
    escapeHtml: escapeHtml,
    uid: uid,
    chartToSVG: chartToSVG,
    parseInline: parseInline,
    blockTypes: BLOCK_TYPES.slice(),
    transitions: TRANSITIONS.slice(),
    shapes: SHAPES.slice(),
    chartKinds: CHART_KINDS.slice()
  };
})();
