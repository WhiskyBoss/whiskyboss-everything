globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.browser = KOS.browser || {};
  var B = KOS.browser;

  /* ================================================================
   * WhiskyBoss Everything — 迷你瀏覽器排版引擎 (browser-layout.js)
   *
   * 實作 CSS 視覺格式化模型的實用子集：
   *   - 區塊排版（寬高、box-sizing、margin auto、margin collapsing）
   *   - 行內格式化（斷行、CJK 任意斷行、white-space、text-align）
   *   - 浮動與清除、相對/絕對/固定定位
   *   - Flexbox（方向、換行、主軸/交叉軸對齊、grow/shrink/basis）
   *   - 表格（auto/fixed 欄寬、colspan/rowspan、border-spacing）
   *   - 簡易 Grid、清單標記、::before/::after 生成內容
   *   - 取代元素（img/input/button/select/textarea/…）固有尺寸
   *
   * 輸入：DOM 節點普通物件，樣式讀自 node._computed（kebab-case）。
   * 輸出：盒子樹；每個元素節點的 node._box 指向其盒子。
   * 文字寬度以確定性字元級距表量測，不依賴 canvas，Node 可跑。
   * ================================================================ */

  var VERSION = '1.0.0';
  var layoutPassId = 0;
  var EPS = 0.01;

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }
  function clamp(v, lo, hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }
  function max2(a, b) { return a > b ? a : b; }
  function min2(a, b) { return a < b ? a : b; }
  function trimStr(s) {
    var str = String(s == null ? '' : s);
    if (!str) return str;
    var first = str.charCodeAt(0);
    var last = str.charCodeAt(str.length - 1);
    if (first > 32 && last > 32) return str;
    return str.replace(/^\s+|\s+$/g, '');
  }
  function lowerStr(s) {
    var str = String(s == null ? '' : s);
    return /[A-Z]/.test(str) ? str.toLowerCase() : str;
  }
  function hasOwn(obj, key) {
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  }
  function shallowCopy(obj) {
    var out = {};
    if (!obj) return out;
    for (var k in obj) {
      if (hasOwn(obj, k)) out[k] = obj[k];
    }
    return out;
  }
  function toArray(list) {
    var out = [];
    if (!list) return out;
    for (var i = 0; i < list.length; i++) out.push(list[i]);
    return out;
  }

  /* ---------------- 節點基本存取 ---------------- */

  function nodeTypeOf(node) {
    if (!node) return 0;
    if (isNum(node.nodeType)) return node.nodeType;
    if (typeof node.textContent === 'string' && !node.tagName && !node.localName) return 3;
    return 1;
  }
  function isElement(node) { return nodeTypeOf(node) === 1; }
  function isText(node) {
    var t = nodeTypeOf(node);
    return t === 3 || t === 4;
  }
  function tagOf(node) {
    if (!node) return '';
    var t = node.localName || node.tagName || node.nodeName || '';
    return lowerStr(t);
  }
  function childNodesOf(node) {
    if (!node) return [];
    if (node.childNodes) return toArray(node.childNodes);
    if (node.children) return toArray(node.children);
    return [];
  }
  function textOf(node) {
    if (!node) return '';
    if (typeof node.nodeValue === 'string') return node.nodeValue;
    if (typeof node.data === 'string') return node.data;
    if (typeof node.textContent === 'string') return node.textContent;
    if (typeof node.text === 'string') return node.text;
    return '';
  }
  function deepText(node) {
    if (!node) return '';
    if (isText(node)) return textOf(node);
    var kids = childNodesOf(node);
    var out = '';
    for (var i = 0; i < kids.length; i++) out += deepText(kids[i]);
    if (!kids.length && typeof node.textContent === 'string') return node.textContent;
    return out;
  }
  function attrOf(node, name) {
    if (!node) return null;
    if (typeof node.getAttribute === 'function') {
      try {
        var v = node.getAttribute(name);
        if (v != null) return String(v);
      } catch (e) { /* 繼續往下找 */ }
    }
    if (node.attributes) {
      var a = node.attributes;
      if (Array.isArray(a)) {
        for (var i = 0; i < a.length; i++) {
          if (a[i] && lowerStr(a[i].name) === name) return String(a[i].value);
        }
      } else if (a[name] != null) {
        return String(a[name]);
      }
    }
    if (name === 'id' && node.id != null) return String(node.id);
    if (name === 'class' && node.className != null) return String(node.className);
    if (name === 'value' && node.value != null) return String(node.value);
    if (name === 'src' && node.src != null) return String(node.src);
    if (name === 'href' && node.href != null) return String(node.href);
    if (name === 'alt' && node.alt != null) return String(node.alt);
    if (name === 'type' && node.type != null) return String(node.type);
    if (name === 'checked' && node.checked) return '';
    if (name === 'selected' && node.selected) return '';
    if (name === 'open' && node.open) return '';
    if (name === 'hidden' && node.hidden) return '';
    if (name === 'disabled' && node.disabled) return '';
    return null;
  }
  function hasAttr(node, name) {
    return attrOf(node, name) != null;
  }
  function attrNum(node, name) {
    var v = attrOf(node, name);
    if (v == null) return null;
    var n = parseFloat(v);
    return isFinite(n) ? n : null;
  }
  function computedOf(node) {
    if (!node) return {};
    if (node._computed && typeof node._computed === 'object') return node._computed;
    if (node.computedStyle && typeof node.computedStyle === 'object') return node.computedStyle;
    if (node.style && typeof node.style === 'object' && !node.style.cssText) return node.style;
    return {};
  }

  /* ---------------- UA 預設樣式 ----------------
   * CSS 團隊若已把 UA 樣式表算進 _computed，這裡的值會被覆蓋；
   * 若 _computed 缺某屬性，則以瀏覽器慣例補上，排版才合理。 */

  var BLOCK_TAGS = {};
  ('address article aside blockquote body center dd details dialog div dl dt ' +
   'fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup ' +
   'hr html legend main menu nav ol p pre section summary ul').split(' ')
    .forEach(function (t) { BLOCK_TAGS[t] = true; });

  var NONE_TAGS = {};
  ('base head link meta noscript script style template title').split(' ')
    .forEach(function (t) { NONE_TAGS[t] = true; });

  var REPLACED_TAGS = {};
  ('audio canvas embed iframe img input meter object progress select ' +
   'textarea video').split(' ')
    .forEach(function (t) { REPLACED_TAGS[t] = true; });

  var HEADING_SIZES = {
    h1: '2em', h2: '1.5em', h3: '1.17em',
    h4: '1em', h5: '0.83em', h6: '0.67em'
  };
  var HEADING_MARGINS = {
    h1: '0.67em', h2: '0.83em', h3: '1em',
    h4: '1.33em', h5: '1.67em', h6: '2.33em'
  };

  function uaDefaults(node) {
    var tag = tagOf(node);
    var d = {};
    if (NONE_TAGS[tag]) d.display = 'none';
    else if (BLOCK_TAGS[tag]) d.display = 'block';
    else if (tag === 'li') d.display = 'list-item';
    else if (tag === 'table') d.display = 'table';
    else if (tag === 'thead') d.display = 'table-header-group';
    else if (tag === 'tbody') d.display = 'table-row-group';
    else if (tag === 'tfoot') d.display = 'table-footer-group';
    else if (tag === 'tr') d.display = 'table-row';
    else if (tag === 'td' || tag === 'th') d.display = 'table-cell';
    else if (tag === 'caption') d.display = 'table-caption';
    else if (tag === 'colgroup') d.display = 'table-column-group';
    else if (tag === 'col') d.display = 'table-column';
    else if (tag === 'button') d.display = 'inline-block';
    else if (tag === 'svg' || tag === 'math') d.display = 'inline-block';
    else d.display = 'inline';

    if (tag === 'body') d.margin = '8px';
    if (HEADING_SIZES[tag]) {
      d['font-size'] = HEADING_SIZES[tag];
      d['font-weight'] = 'bold';
      d['margin-top'] = HEADING_MARGINS[tag];
      d['margin-bottom'] = HEADING_MARGINS[tag];
    }
    if (tag === 'p' || tag === 'ul' || tag === 'ol' || tag === 'dl' ||
        tag === 'pre' || tag === 'blockquote' || tag === 'figure' ||
        tag === 'fieldset' || tag === 'menu') {
      d['margin-top'] = '1em';
      d['margin-bottom'] = '1em';
    }
    if (tag === 'blockquote' || tag === 'figure') {
      d['margin-left'] = '40px';
      d['margin-right'] = '40px';
    }
    if (tag === 'ul' || tag === 'ol' || tag === 'menu') {
      d['padding-left'] = '40px';
    }
    if (tag === 'ul') d['list-style-type'] = 'disc';
    if (tag === 'ol') d['list-style-type'] = 'decimal';
    if (tag === 'dd') d['margin-left'] = '40px';
    if (tag === 'b' || tag === 'strong' || tag === 'th') d['font-weight'] = 'bold';
    if (tag === 'i' || tag === 'em' || tag === 'cite' || tag === 'dfn' ||
        tag === 'address' || tag === 'var') d['font-style'] = 'italic';
    if (tag === 'code' || tag === 'kbd' || tag === 'samp' || tag === 'pre' ||
        tag === 'tt') {
      d['font-family'] = 'monospace';
    }
    if (tag === 'pre') d['white-space'] = 'pre';
    if (tag === 'small') d['font-size'] = '0.833em';
    if (tag === 'sub') { d['font-size'] = '0.75em'; d['vertical-align'] = 'sub'; }
    if (tag === 'sup') { d['font-size'] = '0.75em'; d['vertical-align'] = 'super'; }
    if (tag === 'a') {
      d.color = '#0000ee';
      d['text-decoration'] = 'underline';
    }
    if (tag === 'u' || tag === 'ins') d['text-decoration'] = 'underline';
    if (tag === 's' || tag === 'strike' || tag === 'del') {
      d['text-decoration'] = 'line-through';
    }
    if (tag === 'mark') {
      d['background-color'] = '#ffff00';
      d.color = '#000000';
    }
    if (tag === 'th') d['text-align'] = 'center';
    if (tag === 'td' || tag === 'th') d.padding = '1px';
    if (tag === 'table') d['border-spacing'] = '2px';
    if (tag === 'caption') d['text-align'] = 'center';
    if (tag === 'hr') {
      d['margin-top'] = '8px';
      d['margin-bottom'] = '8px';
      d['border-top-width'] = '1px';
      d['border-top-style'] = 'solid';
      d.height = '0px';
    }
    if (tag === 'fieldset') {
      d.padding = '0.35em 0.75em 0.625em';
      d.border = '2px groove #c0c0c0';
      d['margin-left'] = '2px';
      d['margin-right'] = '2px';
    }
    if (tag === 'legend') {
      d['padding-left'] = '2px';
      d['padding-right'] = '2px';
    }
    if (tag === 'center') d['text-align'] = 'center';
    if (tag === 'input') {
      var type = lowerStr(attrOf(node, 'type') || 'text');
      if (type === 'hidden') d.display = 'none';
    }
    if (tag === 'button') {
      d.padding = '1px 6px';
      d['text-align'] = 'center';
      d['font-family'] = 'inherit';
    }
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      d['font-family'] = 'inherit';
    }
    if (tag === 'textarea') d.padding = '2px';
    if (tag === 'td' || tag === 'th') d['vertical-align'] = 'middle';
    if (tag === 'summary') {
      d.display = 'list-item';
      var parent = node.parentNode;
      d['list-style-type'] = parent && hasAttr(parent, 'open') ?
        'disclosure-open' : 'disclosure-closed';
    }
    if (tag === 'details') d.display = 'block';
    if (tag === 'dialog' && !hasAttr(node, 'open')) d.display = 'none';
    return d;
  }

  /* 可繼承屬性：父層有效值往下傳，_computed 有寫就覆蓋。 */
  var INHERITED_PROPS = [
    'color', 'font-family', 'font-size', 'font-style', 'font-weight',
    'font-variant', 'letter-spacing', 'word-spacing', 'line-height',
    'text-align', 'text-indent', 'text-transform', 'white-space',
    'visibility', 'direction', 'list-style-type', 'list-style-position',
    'list-style-image', 'cursor', 'border-collapse', 'border-spacing',
    'caption-side', 'empty-cells', 'quotes', 'tab-size', 'hyphens',
    'overflow-wrap', 'word-break', 'text-shadow', 'writing-mode'
  ];

  var ROOT_DEFAULTS = {
    'font-size': '16px',
    'font-family': 'sans-serif',
    'font-weight': '400',
    'font-style': 'normal',
    'line-height': 'normal',
    color: '#000000',
    'text-align': 'left',
    'white-space': 'normal',
    visibility: 'visible',
    direction: 'ltr',
    'letter-spacing': 'normal',
    'word-spacing': 'normal',
    'list-style-type': 'disc',
    'list-style-position': 'outside',
    'border-collapse': 'separate',
    'border-spacing': '0px',
    'caption-side': 'top',
    'empty-cells': 'show',
    'tab-size': '8'
  };

  /* 取得元素的有效樣式：UA 預設 < 繼承值 < _computed。
   * 注意 display/margin 等不可繼承屬性不從父層拿。 */
  function effectiveStyle(node, inherited) {
    if (node && node._styleCache &&
        node._styleCache.pass === layoutPassId &&
        node._styleCache.inherited === inherited &&
        node._styleCache.computed === node._computed) {
      return node._styleCache.style;
    }
    var ua = uaDefaults(node);
    var comp = computedOf(node);
    var out = {};
    var k;
    for (k in ua) if (hasOwn(ua, k)) out[k] = ua[k];
    if (inherited) {
      for (var i = 0; i < INHERITED_PROPS.length; i++) {
        var p = INHERITED_PROPS[i];
        /* UA 規則（如 h1 字級、pre 的 white-space）優先於繼承值 */
        if (inherited[p] != null && comp[p] == null && out[p] == null) {
          out[p] = inherited[p];
        }
      }
    }
    for (k in comp) {
      if (hasOwn(comp, k) && comp[k] != null && comp[k] !== '') out[k] = comp[k];
    }
    /* hidden 屬性：除非作者明確指定 display，否則不顯示 */
    if (hasAttr(node, 'hidden') && comp.display == null) out.display = 'none';
    /* inherit / initial / unset 關鍵字粗略處理 */
    for (k in out) {
      if (!hasOwn(out, k)) continue;
      var v = lowerStr(trimStr(out[k]));
      if (v === 'inherit') {
        if (inherited && inherited[k] != null) out[k] = inherited[k];
        else if (ROOT_DEFAULTS[k] != null) out[k] = ROOT_DEFAULTS[k];
        else delete out[k];
      } else if (v === 'initial') {
        if (ROOT_DEFAULTS[k] != null) out[k] = ROOT_DEFAULTS[k];
        else delete out[k];
      } else if (v === 'unset' || v === 'revert') {
        if (INHERITED_PROPS.indexOf(k) >= 0 && inherited && inherited[k] != null) {
          out[k] = inherited[k];
        } else if (ua[k] != null) out[k] = ua[k];
        else delete out[k];
      }
    }
    if (node && typeof node === 'object') {
      try {
        node._styleCache = {
          pass: layoutPassId, inherited: inherited,
          computed: node._computed, style: out
        };
      } catch (e) { /* 凍結節點忽略快取 */ }
    }
    return out;
  }

  function styleVal(style, prop, fallback) {
    if (!style) return fallback;
    var v = style[prop];
    if (v == null || v === '') return fallback;
    return v;
  }
  function keyword(style, prop, fallback) {
    return lowerStr(trimStr(styleVal(style, prop, fallback || '')));
  }

  /* ---------------- 長度解析 ----------------
   * ctx: {fontSize, rootFontSize, percentBase, viewportWidth,
   *       viewportHeight, chWidth}
   * 回傳 px 數字；auto/none/無法解析回傳 null。
   * 若 CSS 團隊提供 B.css.parseLength，優先借用其結果，
   * 但 calc()/min()/max()/clamp() 與百分比基準由本檔處理，
   * 以確保排版上下文（em 基準、百分比基準）正確。 */

  function unitFactor(unit, ctx) {
    ctx = ctx || {};
    var fs = isNum(ctx.fontSize) ? ctx.fontSize : 16;
    var rfs = isNum(ctx.rootFontSize) ? ctx.rootFontSize : 16;
    var vw = isNum(ctx.viewportWidth) ? ctx.viewportWidth : 1024;
    var vh = isNum(ctx.viewportHeight) ? ctx.viewportHeight : 768;
    switch (unit) {
      case '': case 'px': return 1;
      case 'em': return fs;
      case 'rem': return rfs;
      case 'ex': return fs * 0.5;
      case 'ch': return isNum(ctx.chWidth) ? ctx.chWidth : fs * 0.5;
      case 'cap': return fs * 0.7;
      case 'ic': return fs;
      case 'lh': return isNum(ctx.lineHeight) ? ctx.lineHeight : fs * 1.2;
      case 'rlh': return rfs * 1.2;
      case 'vw': case 'svw': case 'lvw': case 'dvw': return vw / 100;
      case 'vh': case 'svh': case 'lvh': case 'dvh': return vh / 100;
      case 'vmin': return Math.min(vw, vh) / 100;
      case 'vmax': return Math.max(vw, vh) / 100;
      case 'pt': return 96 / 72;
      case 'pc': return 16;
      case 'in': return 96;
      case 'cm': return 96 / 2.54;
      case 'mm': return 96 / 25.4;
      case 'q': return 96 / 101.6;
      case '%':
        return isNum(ctx.percentBase) ? ctx.percentBase / 100 : null;
      default: return null;
    }
  }

  /* calc() 表達式求值：遞迴下降，支援 + - * / 括號與巢狀函式。
   * 乘除只允許一邊是無單位數（寬鬆處理：直接運算）。 */
  function evalCalcExpr(src, ctx) {
    var s = String(src);
    var pos = 0;
    function skipWs() {
      while (pos < s.length && /\s/.test(s.charAt(pos))) pos++;
    }
    function parseExpr() {
      var v = parseTerm();
      for (;;) {
        skipWs();
        var c = s.charAt(pos);
        if (c === '+') { pos++; v += parseTerm(); }
        else if (c === '-') { pos++; v -= parseTerm(); }
        else break;
      }
      return v;
    }
    function parseTerm() {
      var v = parseFactor();
      for (;;) {
        skipWs();
        var c = s.charAt(pos);
        if (c === '*') { pos++; v *= parseFactor(); }
        else if (c === '/') {
          pos++;
          var d = parseFactor();
          v = d === 0 ? 0 : v / d;
        } else break;
      }
      return v;
    }
    function parseFactor() {
      skipWs();
      var c = s.charAt(pos);
      if (c === '+') { pos++; return parseFactor(); }
      if (c === '-') { pos++; return -parseFactor(); }
      if (c === '(') {
        pos++;
        var v = parseExpr();
        skipWs();
        if (s.charAt(pos) === ')') pos++;
        return v;
      }
      var rest = s.slice(pos);
      var fn = /^(calc|min|max|clamp)\s*\(/i.exec(rest);
      if (fn) {
        pos += fn[0].length;
        var args = [parseExpr()];
        for (;;) {
          skipWs();
          if (s.charAt(pos) === ',') { pos++; args.push(parseExpr()); }
          else break;
        }
        skipWs();
        if (s.charAt(pos) === ')') pos++;
        var name = fn[1].toLowerCase();
        if (name === 'min') return Math.min.apply(null, args);
        if (name === 'max') return Math.max.apply(null, args);
        if (name === 'clamp' && args.length >= 3) {
          return clamp(args[1], args[0], args[2]);
        }
        return args[0];
      }
      var num = /^[0-9]*\.?[0-9]+(?:e[+-]?[0-9]+)?/i.exec(rest);
      if (!num) { pos++; return 0; }
      pos += num[0].length;
      var unit = /^[a-z%]+/i.exec(s.slice(pos));
      var unitStr = '';
      if (unit) {
        unitStr = unit[0].toLowerCase();
        pos += unit[0].length;
      }
      var f = unitFactor(unitStr, ctx);
      if (f == null) return 0;
      return parseFloat(num[0]) * f;
    }
    var result = parseExpr();
    return isFinite(result) ? result : null;
  }

  function parseLengthInternal(value, ctx) {
    if (value == null) return null;
    if (isNum(value)) return value;
    var s = trimStr(value).toLowerCase();
    if (s === '' || s === 'auto' || s === 'none' || s === 'normal' ||
        s === 'inherit' || s === 'initial' || s === 'unset' ||
        s === 'max-content' || s === 'min-content' || s === 'fit-content' ||
        s === 'stretch' || s === '-webkit-fill-available') {
      return null;
    }
    if (/^(calc|min|max|clamp)\s*\(/.test(s)) {
      return evalCalcExpr(s, ctx || {});
    }
    var m = /^([+-]?[0-9]*\.?[0-9]+(?:e[+-]?[0-9]+)?)([a-z%]*)$/.exec(s);
    if (!m) return null;
    var f = unitFactor(m[2], ctx || {});
    if (f == null) return null;
    return parseFloat(m[1]) * f;
  }

  function parseLength(value, ctx) {
    /* 簡單長度先問 CSS 團隊的解析器（若存在），
     * 但百分比/em 的基準必須由排版上下文決定，
     * 因此只有在無上下文需求（px/絕對單位）時才借用。 */
    var s = trimStr(value == null ? '' : value).toLowerCase();
    if (B.css && typeof B.css.parseLength === 'function' &&
        /^[+-]?[0-9.]+(px|pt|pc|in|cm|mm|q)?$/.test(s)) {
      try {
        var r = B.css.parseLength(value, ctx || {});
        if (isNum(r)) return r;
      } catch (e) { /* 落回內建解析 */ }
    }
    return parseLengthInternal(value, ctx);
  }

  function isAutoLength(value) {
    if (value == null) return true;
    var s = lowerStr(trimStr(value));
    return s === '' || s === 'auto' || s === 'none';
  }
  function isPercentLength(value) {
    return typeof value === 'string' && /%\s*$/.test(trimStr(value)) &&
      !/^calc/i.test(trimStr(value));
  }

  /* 拆分 CSS 值清單：尊重括號與引號內的空白。 */
  function splitValueList(value) {
    var s = String(value == null ? '' : value);
    var out = [];
    var cur = '';
    var depth = 0;
    var quote = '';
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (quote) {
        cur += c;
        if (c === quote && s.charAt(i - 1) !== '\\') quote = '';
        continue;
      }
      if (c === '"' || c === "'") { quote = c; cur += c; continue; }
      if (c === '(') depth++;
      if (c === ')') depth = Math.max(0, depth - 1);
      if (depth === 0 && /\s/.test(c)) {
        if (cur) { out.push(cur); cur = ''; }
        continue;
      }
      cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function splitTopLevel(value, sep) {
    var s = String(value == null ? '' : value);
    var out = [];
    var cur = '';
    var depth = 0;
    var quote = '';
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (quote) {
        cur += c;
        if (c === quote && s.charAt(i - 1) !== '\\') quote = '';
        continue;
      }
      if (c === '"' || c === "'") { quote = c; cur += c; continue; }
      if (c === '(' || c === '[') depth++;
      if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
      if (depth === 0 && c === sep) {
        out.push(trimStr(cur));
        cur = '';
        continue;
      }
      cur += c;
    }
    out.push(trimStr(cur));
    return out;
  }

  /* 四邊簡寫展開：1~4 個值 → [top,right,bottom,left] */
  function expandBoxShorthand(value) {
    var parts = splitValueList(value);
    if (!parts.length) return null;
    var t = parts[0];
    var r = parts.length > 1 ? parts[1] : t;
    var b = parts.length > 2 ? parts[2] : t;
    var l = parts.length > 3 ? parts[3] : r;
    return [t, r, b, l];
  }

  var BORDER_STYLE_KEYWORDS = {};
  ('none hidden dotted dashed solid double groove ridge inset outset')
    .split(' ').forEach(function (k) { BORDER_STYLE_KEYWORDS[k] = true; });
  var BORDER_WIDTH_KEYWORDS = { thin: 1, medium: 3, thick: 5 };

  /* border 簡寫解析：寬度/樣式/顏色任意順序。 */
  function parseBorderShorthand(value) {
    var out = { width: null, style: null, color: null };
    if (value == null) return out;
    var parts = splitValueList(value);
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      var lp = lowerStr(p);
      if (BORDER_STYLE_KEYWORDS[lp]) out.style = lp;
      else if (hasOwn(BORDER_WIDTH_KEYWORDS, lp)) out.width = BORDER_WIDTH_KEYWORDS[lp] + 'px';
      else if (/^[+-]?[0-9.]+[a-z%]*$/.test(lp) || /^calc\(/.test(lp)) out.width = p;
      else out.color = out.color ? out.color + ' ' + p : p;
    }
    return out;
  }

  /* 取得四邊邊距（margin/padding/border-width）。
   * 回傳 {top,right,bottom,left, autoTop,...} px 數值。
   * 百分比 margin/padding 以 containing block 寬度為基準（CSS 規定）。 */
  var edgesCache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  function resolveEdges(style, kind, ctx) {
    var cacheKey = null;
    if (edgesCache && style && typeof style === 'object') {
      cacheKey = kind + '|' + (ctx ? ctx.cbWidthKey : '') + '|' +
        (ctx && isNum(ctx.percentBase) ? ctx.percentBase : '') + '|' +
        (ctx && isNum(ctx.fontSize) ? ctx.fontSize : '');
      var byStyle = edgesCache.get(style);
      if (byStyle && byStyle[cacheKey]) return shallowCopy(byStyle[cacheKey]);
    }
    var result = resolveEdgesUncached(style, kind, ctx);
    result = shallowCopy(result);
    if (cacheKey) {
      var store = edgesCache.get(style) || {};
      store[cacheKey] = result;
      edgesCache.set(style, store);
    }
    return result;
  }
  function resolveEdgesUncached(style, kind, ctx) {
    var sides = ['top', 'right', 'bottom', 'left'];
    var raw = [null, null, null, null];
    var i, v;
    if (kind === 'border') {
      var all = parseBorderShorthand(style.border);
      var bw = expandBoxShorthand(style['border-width']);
      var bs = expandBoxShorthand(style['border-style']);
      for (i = 0; i < 4; i++) {
        var sideShort = parseBorderShorthand(style['border-' + sides[i]]);
        var styleKw = keyword(style, 'border-' + sides[i] + '-style',
          sideShort.style || (bs ? bs[i] : all.style) || '');
        if (styleKw === 'none' || styleKw === 'hidden' || styleKw === '') {
          /* 無邊框樣式時使用寬度為 0（除非明確給了寬度且樣式存在） */
          var explicitW = style['border-' + sides[i] + '-width'];
          if (styleKw === '' && (explicitW != null || sideShort.width || all.width ||
              (bw && bw[i]))) {
            /* 作者只給寬度沒給樣式：多半 CSS 團隊已補，寬鬆採用寬度 */
            raw[i] = explicitW || sideShort.width || (bw && bw[i]) || all.width;
          } else {
            raw[i] = '0px';
          }
        } else {
          raw[i] = style['border-' + sides[i] + '-width'] || sideShort.width ||
            (bw && bw[i]) || all.width || 'medium';
        }
        if (hasOwn(BORDER_WIDTH_KEYWORDS, lowerStr(trimStr(raw[i])))) {
          raw[i] = BORDER_WIDTH_KEYWORDS[lowerStr(trimStr(raw[i]))] + 'px';
        }
      }
    } else {
      var short = expandBoxShorthand(style[kind]);
      for (i = 0; i < 4; i++) {
        v = style[kind + '-' + sides[i]];
        if (v == null && short) v = short[i];
        raw[i] = v;
      }
      /* 邏輯屬性（水平書寫模式近似） */
      var inlineStart = style[kind + '-inline-start'];
      var inlineEnd = style[kind + '-inline-end'];
      var blockStart = style[kind + '-block-start'];
      var blockEnd = style[kind + '-block-end'];
      var rtl = keyword(style, 'direction', 'ltr') === 'rtl';
      if (blockStart != null && style[kind + '-top'] == null) raw[0] = blockStart;
      if (blockEnd != null && style[kind + '-bottom'] == null) raw[2] = blockEnd;
      if (inlineStart != null) raw[rtl ? 1 : 3] = inlineStart;
      if (inlineEnd != null) raw[rtl ? 3 : 1] = inlineEnd;
      var inlineShort = expandBoxShorthand(style[kind + '-inline']);
      if (inlineShort) {
        if (inlineStart == null) raw[rtl ? 1 : 3] = inlineShort[0];
        if (inlineEnd == null) raw[rtl ? 3 : 1] = inlineShort[1];
      }
      var blockShort = expandBoxShorthand(style[kind + '-block']);
      if (blockShort) {
        if (blockStart == null && style[kind + '-top'] == null) raw[0] = blockShort[0];
        if (blockEnd == null && style[kind + '-bottom'] == null) raw[2] = blockShort[1];
      }
    }
    var out = { top: 0, right: 0, bottom: 0, left: 0 };
    var autos = { top: false, right: false, bottom: false, left: false };
    for (i = 0; i < 4; i++) {
      var side = sides[i];
      if (raw[i] == null) { out[side] = 0; continue; }
      if (isAutoLength(raw[i])) {
        autos[side] = true;
        out[side] = 0;
        continue;
      }
      var px = parseLength(raw[i], ctx);
      out[side] = isNum(px) ? px : 0;
      if (kind === 'padding' || kind === 'border') {
        out[side] = Math.max(0, out[side]);
      }
    }
    out.autoTop = autos.top;
    out.autoRight = autos.right;
    out.autoBottom = autos.bottom;
    out.autoLeft = autos.left;
    return out;
  }

  function edgesHorizontal(e) { return e.left + e.right; }
  function edgesVertical(e) { return e.top + e.bottom; }

  /* ---------------- 字體與文字量測 ----------------
   * 確定性字元級距表（以 em 為單位，參考 Helvetica/Arial 度量）。
   * CJK 全形 = 1em；等寬字體 = 0.6em；粗體略寬。
   * 這讓排版在 Node 與瀏覽器中結果一致、可測試。 */

  /* ASCII 可列印字元 32..126 的寬度（em） */
  var ASCII_WIDTHS = [
    0.278, 0.278, 0.355, 0.556, 0.556, 0.889, 0.667, 0.222, /* 空格 ! " # $ % & ' */
    0.333, 0.333, 0.389, 0.584, 0.278, 0.333, 0.278, 0.278, /* ( ) * + , - . / */
    0.556, 0.556, 0.556, 0.556, 0.556, 0.556, 0.556, 0.556, /* 0-7 */
    0.556, 0.556, 0.278, 0.278, 0.584, 0.584, 0.584, 0.556, /* 8 9 : ; < = > ? */
    1.015, 0.667, 0.667, 0.722, 0.722, 0.667, 0.611, 0.778, /* @ A B C D E F G */
    0.722, 0.278, 0.500, 0.667, 0.556, 0.833, 0.722, 0.778, /* H I J K L M N O */
    0.667, 0.778, 0.722, 0.667, 0.611, 0.722, 0.667, 0.944, /* P Q R S T U V W */
    0.667, 0.667, 0.611, 0.278, 0.278, 0.278, 0.469, 0.556, /* X Y Z [ \ ] ^ _ */
    0.333, 0.556, 0.556, 0.500, 0.556, 0.556, 0.278, 0.556, /* ` a b c d e f g */
    0.556, 0.222, 0.222, 0.500, 0.222, 0.833, 0.556, 0.556, /* h i j k l m n o */
    0.556, 0.556, 0.333, 0.500, 0.278, 0.556, 0.500, 0.722, /* p q r s t u v w */
    0.500, 0.500, 0.500, 0.334, 0.260, 0.334, 0.584          /* x y z { | } ~ */
  ];

  var MONO_FAMILIES = {};
  ['monospace', 'ui-monospace', 'consolas', 'menlo', 'monaco', 'courier',
   'courier new', 'sf mono', 'dejavu sans mono', 'liberation mono',
   'source code pro', 'jetbrains mono', 'fira code', 'cascadia code',
   'noto sans mono', 'droid sans mono', 'andale mono', 'lucida console',
   'ubuntu mono', 'roboto mono', 'ibm plex mono', 'hack', 'inconsolata'
  ].forEach(function (f) { MONO_FAMILIES[f] = true; });

  /* 字體家族寬度調整係數（相對 Helvetica 度量） */
  var FAMILY_FACTORS = {
    'times new roman': 0.90, 'times': 0.90, 'georgia': 0.98,
    'serif': 0.94, 'ui-serif': 0.96, 'garamond': 0.88,
    'palatino': 0.97, 'book antiqua': 0.97, 'noto serif': 0.96,
    'noto serif tc': 0.96, 'pmingliu': 0.96, 'mingliu': 0.96,
    'simsun': 0.96, 'songti tc': 0.96, 'dfkai-sb': 0.98,
    'verdana': 1.10, 'tahoma': 0.98, 'arial': 1.00,
    'helvetica': 1.00, 'helvetica neue': 0.99, 'sans-serif': 1.00,
    'ui-sans-serif': 1.00, 'system-ui': 1.00, '-apple-system': 1.00,
    'segoe ui': 0.98, 'roboto': 0.97, 'open sans': 1.01,
    'noto sans': 1.00, 'noto sans tc': 0.98, 'microsoft jhenghei': 0.98,
    'microsoft yahei': 0.98, 'pingfang tc': 0.98, 'pingfang sc': 0.98,
    'heiti tc': 0.98, 'arial unicode ms': 1.00, 'lucida grande': 1.02,
    'trebuchet ms': 0.98, 'comic sans ms': 1.02, 'impact': 0.82,
    'arial narrow': 0.82, 'cursive': 1.04, 'fantasy': 1.06,
    'kaiti tc': 0.98, 'kaiu': 0.98, 'fangsong': 0.96
  };

  function firstFamily(fontFamily) {
    if (!fontFamily) return 'sans-serif';
    var parts = splitTopLevel(String(fontFamily), ',');
    for (var i = 0; i < parts.length; i++) {
      var name = trimStr(parts[i]).replace(/^["']|["']$/g, '');
      if (name) return lowerStr(name);
    }
    return 'sans-serif';
  }
  function isMonospaceFamily(fontFamily) {
    if (!fontFamily) return false;
    var parts = splitTopLevel(String(fontFamily), ',');
    for (var i = 0; i < parts.length; i++) {
      var name = lowerStr(trimStr(parts[i]).replace(/^["']|["']$/g, ''));
      if (MONO_FAMILIES[name]) return true;
      /* 第一個存在的家族決定度量；generic 在後面不算 */
      if (name && name !== 'sans-serif' && name !== 'serif') return false;
    }
    return false;
  }
  function familyFactor(fontFamily) {
    var name = firstFamily(fontFamily);
    if (hasOwn(FAMILY_FACTORS, name)) return FAMILY_FACTORS[name];
    var parts = splitTopLevel(String(fontFamily || ''), ',');
    for (var i = 0; i < parts.length; i++) {
      var n = lowerStr(trimStr(parts[i]).replace(/^["']|["']$/g, ''));
      if (hasOwn(FAMILY_FACTORS, n)) return FAMILY_FACTORS[n];
    }
    return 1.0;
  }

  function weightNumber(fontWeight) {
    if (fontWeight == null) return 400;
    if (isNum(fontWeight)) return fontWeight;
    var s = lowerStr(trimStr(fontWeight));
    if (s === 'normal') return 400;
    if (s === 'bold' || s === 'bolder') return 700;
    if (s === 'lighter') return 300;
    var n = parseInt(s, 10);
    return isFinite(n) ? n : 400;
  }
  function weightFactor(fontWeight) {
    var w = weightNumber(fontWeight);
    if (w >= 900) return 1.06;
    if (w >= 800) return 1.05;
    if (w >= 700) return 1.035;
    if (w >= 600) return 1.02;
    if (w >= 500) return 1.01;
    if (w <= 300) return 0.985;
    return 1.0;
  }

  /* Unicode 區段分類：回傳該碼點的 em 寬度（未乘字體係數） */
  function codePointWidthEm(cp) {
    if (cp === 0x20) return ASCII_WIDTHS[0];
    if (cp >= 0x21 && cp <= 0x7e) return ASCII_WIDTHS[cp - 0x20];
    if (cp === 0x09) return ASCII_WIDTHS[0] * 4; /* tab 近似 */
    if (cp < 0x20 || cp === 0x7f) return 0;
    /* 結合記號、變體選擇器、零寬字元：寬度 0 */
    if ((cp >= 0x0300 && cp <= 0x036f) || /* combining diacritical */
        (cp >= 0x0483 && cp <= 0x0489) ||
        (cp >= 0x0591 && cp <= 0x05bd) || cp === 0x05bf ||
        (cp >= 0x05c1 && cp <= 0x05c2) || (cp >= 0x05c4 && cp <= 0x05c7) ||
        (cp >= 0x0610 && cp <= 0x061a) || (cp >= 0x064b && cp <= 0x065f) ||
        cp === 0x0670 || (cp >= 0x06d6 && cp <= 0x06dc) ||
        (cp >= 0x0e31 && cp <= 0x0e3a) || (cp >= 0x0e47 && cp <= 0x0e4e) ||
        (cp >= 0x1ab0 && cp <= 0x1aff) || (cp >= 0x1dc0 && cp <= 0x1dff) ||
        (cp >= 0x20d0 && cp <= 0x20ff) || (cp >= 0xfe00 && cp <= 0xfe0f) ||
        (cp >= 0xfe20 && cp <= 0xfe2f) || cp === 0x200b || cp === 0x200c ||
        cp === 0x200d || cp === 0xfeff || cp === 0x00ad ||
        (cp >= 0xe0100 && cp <= 0xe01ef)) {
      return 0;
    }
    if (cp === 0x00a0) return 0.278;              /* nbsp */
    if (cp >= 0x00a1 && cp <= 0x00ff) {           /* Latin-1 補充 */
      if (cp === 0x00a9 || cp === 0x00ae) return 0.737;
      if (cp === 0x00b0) return 0.400;
      if (cp === 0x00b1 || cp === 0x00d7 || cp === 0x00f7) return 0.584;
      if (cp === 0x00b7) return 0.278;
      if (cp >= 0x00c0 && cp <= 0x00de) return 0.722; /* 大寫帶音符 */
      return 0.556;
    }
    if (cp >= 0x0100 && cp <= 0x024f) return 0.556;  /* Latin Extended */
    if (cp >= 0x0250 && cp <= 0x02af) return 0.556;  /* IPA */
    if (cp >= 0x02b0 && cp <= 0x02ff) return 0.333;  /* 修飾字母 */
    if (cp >= 0x0370 && cp <= 0x03ff) {              /* 希臘 */
      if (cp >= 0x0391 && cp <= 0x03a9) return 0.722;
      return 0.556;
    }
    if (cp >= 0x0400 && cp <= 0x04ff) {              /* 西里爾 */
      if (cp >= 0x0400 && cp <= 0x042f) return 0.722;
      return 0.556;
    }
    if (cp >= 0x0530 && cp <= 0x058f) return 0.600;  /* 亞美尼亞 */
    if (cp >= 0x0590 && cp <= 0x05ff) return 0.556;  /* 希伯來 */
    if (cp >= 0x0600 && cp <= 0x06ff) return 0.600;  /* 阿拉伯 */
    if (cp >= 0x0900 && cp <= 0x097f) return 0.650;  /* 天城文 */
    if (cp >= 0x0e00 && cp <= 0x0e7f) return 0.500;  /* 泰文 */
    if (cp >= 0x10a0 && cp <= 0x10ff) return 0.600;  /* 喬治亞 */
    if (cp >= 0x1100 && cp <= 0x11ff) return 1.000;  /* 諺文字母 */
    if (cp >= 0x1e00 && cp <= 0x1eff) return 0.556;  /* Latin Extended Additional */
    if (cp >= 0x2000 && cp <= 0x200a) {              /* 各種空格 */
      var spaces = [0.5, 1, 0.5, 0.333, 0.25, 0.2, 0.167, 0.25, 0.25, 0.2, 0.167];
      return spaces[cp - 0x2000];
    }
    if (cp === 0x2010 || cp === 0x2011) return 0.333;
    if (cp === 0x2012 || cp === 0x2013) return 0.556; /* en dash */
    if (cp === 0x2014 || cp === 0x2015) return 1.000; /* em dash */
    if (cp >= 0x2018 && cp <= 0x201f) return 0.333;   /* 引號 */
    if (cp === 0x2020 || cp === 0x2021) return 0.556;
    if (cp === 0x2022) return 0.350;                  /* bullet */
    if (cp === 0x2026) return 0.889;                  /* … */
    if (cp === 0x2030) return 1.000;
    if (cp >= 0x2032 && cp <= 0x2037) return 0.278;
    if (cp >= 0x2039 && cp <= 0x203a) return 0.333;
    if (cp === 0x20ac) return 0.556;                  /* € */
    if (cp >= 0x20a0 && cp <= 0x20bf) return 0.556;   /* 貨幣符號 */
    if (cp >= 0x2100 && cp <= 0x214f) return 0.722;   /* 字母式符號 */
    if (cp >= 0x2190 && cp <= 0x21ff) return 0.889;   /* 箭頭 */
    if (cp >= 0x2200 && cp <= 0x22ff) return 0.778;   /* 數學運算子 */
    if (cp >= 0x2300 && cp <= 0x23ff) return 0.722;   /* 雜項技術 */
    if (cp >= 0x2460 && cp <= 0x24ff) return 1.000;   /* 圈號字元 */
    if (cp >= 0x2500 && cp <= 0x257f) return 1.000;   /* 框線 */
    if (cp >= 0x2580 && cp <= 0x259f) return 1.000;   /* 方塊 */
    if (cp >= 0x25a0 && cp <= 0x25ff) return 0.889;   /* 幾何圖形 */
    if (cp >= 0x2600 && cp <= 0x26ff) return 0.889;   /* 雜項符號 */
    if (cp >= 0x2700 && cp <= 0x27bf) return 0.889;   /* 裝飾符號 */
    if (cp >= 0x2e80 && cp <= 0x303e) return 1.000;   /* CJK 部首/標點 */
    if (cp >= 0x3040 && cp <= 0x309f) return 1.000;   /* 平假名 */
    if (cp >= 0x30a0 && cp <= 0x30ff) return 1.000;   /* 片假名 */
    if (cp >= 0x3100 && cp <= 0x312f) return 1.000;   /* 注音 */
    if (cp >= 0x3130 && cp <= 0x318f) return 1.000;   /* 諺文相容字母 */
    if (cp >= 0x3190 && cp <= 0x31bf) return 1.000;
    if (cp >= 0x31c0 && cp <= 0x31ef) return 1.000;
    if (cp >= 0x31f0 && cp <= 0x31ff) return 1.000;   /* 片假名擴充 */
    if (cp >= 0x3200 && cp <= 0x32ff) return 1.000;   /* 圈號 CJK */
    if (cp >= 0x3300 && cp <= 0x33ff) return 1.000;   /* CJK 相容 */
    if (cp >= 0x3400 && cp <= 0x4dbf) return 1.000;   /* CJK 擴充 A */
    if (cp >= 0x4e00 && cp <= 0x9fff) return 1.000;   /* CJK 統一表意 */
    if (cp >= 0xa000 && cp <= 0xa4cf) return 1.000;   /* 彝文 */
    if (cp >= 0xa960 && cp <= 0xa97f) return 1.000;
    if (cp >= 0xac00 && cp <= 0xd7af) return 1.000;   /* 諺文音節 */
    if (cp >= 0xf900 && cp <= 0xfaff) return 1.000;   /* CJK 相容表意 */
    if (cp >= 0xfe10 && cp <= 0xfe1f) return 1.000;
    if (cp >= 0xfe30 && cp <= 0xfe6f) return 1.000;   /* CJK 相容形式 */
    if (cp >= 0xff00 && cp <= 0xff60) return 1.000;   /* 全形形式 */
    if (cp >= 0xffe0 && cp <= 0xffe6) return 1.000;
    if (cp >= 0x1f000 && cp <= 0x1faff) return 1.000; /* emoji/圖像 */
    if (cp >= 0x20000 && cp <= 0x2fa1f) return 1.000; /* CJK 擴充 B+ */
    if (cp >= 0x1d400 && cp <= 0x1d7ff) return 0.667; /* 數學字母 */
    return 0.556;
  }

  function isCjkCodePoint(cp) {
    return (cp >= 0x2e80 && cp <= 0x303e) ||
      (cp >= 0x3040 && cp <= 0x33ff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0xa960 && cp <= 0xa97f) ||
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0x20000 && cp <= 0x2fa1f);
  }

  /* 迭代字串的碼點（處理 surrogate pair） */
  function eachCodePoint(str, fn) {
    var s = String(str == null ? '' : str);
    for (var i = 0; i < s.length; i++) {
      var cp = s.charCodeAt(i);
      var ch = s.charAt(i);
      if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < s.length) {
        var lo = s.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) {
          cp = 0x10000 + ((cp - 0xd800) * 0x400) + (lo - 0xdc00);
          ch = s.slice(i, i + 2);
          i++;
        }
      }
      fn(cp, ch);
    }
  }
  function codePointsOf(str) {
    var out = [];
    eachCodePoint(str, function (cp, ch) { out.push({ cp: cp, ch: ch }); });
    return out;
  }

  function normalizeFont(font) {
    font = font || {};
    var size = isNum(font.fontSize) ? font.fontSize : 16;
    if (typeof font.fontSize === 'string') {
      var parsed = parseLengthInternal(font.fontSize, { fontSize: 16 });
      if (isNum(parsed)) size = parsed;
    }
    return {
      fontSize: size,
      fontFamily: font.fontFamily || 'sans-serif',
      fontWeight: font.fontWeight == null ? 400 : font.fontWeight,
      fontStyle: font.fontStyle || 'normal',
      letterSpacing: isNum(font.letterSpacing) ? font.letterSpacing : 0,
      wordSpacing: isNum(font.wordSpacing) ? font.wordSpacing : 0
    };
  }

  /* 單一字元寬度（px） */
  var fontMetricsCache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  function fontMetrics(font) {
    if (fontMetricsCache && font && typeof font === 'object') {
      var hit = fontMetricsCache.get(font);
      if (hit) return hit;
    }
    var f = normalizeFont(font);
    var mono = isMonospaceFamily(f.fontFamily);
    var factor = mono ? 1 :
      familyFactor(f.fontFamily) * weightFactor(f.fontWeight);
    if (!mono && (lowerStr(f.fontStyle) === 'italic' ||
        lowerStr(f.fontStyle) === 'oblique')) {
      factor *= 1.005;
    }
    var metrics = { font: f, mono: mono, factor: factor };
    if (fontMetricsCache && font && typeof font === 'object') {
      fontMetricsCache.set(font, metrics);
    }
    return metrics;
  }
  function charWidth(ch, font) {
    var metrics = fontMetrics(font);
    var f = metrics.font;
    if (!ch) return 0;
    var cp = ch.codePointAt ? ch.codePointAt(0) : ch.charCodeAt(0);
    var em = codePointWidthEm(cp);
    if (em === 0) return 0;
    if (metrics.mono) {
      em = isCjkCodePoint(cp) || cp >= 0x1f000 ? 1.0 : 0.6;
      return em * f.fontSize;
    }
    return em * f.fontSize * metrics.factor;
  }

  /* 量測文字寬度（px）。letterSpacing 依 CSS 加在每字之後；
   * wordSpacing 加在每個空格之後。 */
  function measureText(text, font) {
    var metrics = fontMetrics(font);
    var f = metrics.font;
    var s = String(text == null ? '' : text);
    if (!s) return 0;
    var mono = metrics.mono;
    var factor = metrics.factor;
    var total = 0;
    eachCodePoint(s, function (cp) {
      var em = codePointWidthEm(cp);
      if (em === 0) return;
      if (mono) em = (isCjkCodePoint(cp) || cp >= 0x1f000) ? 1.0 : 0.6;
      total += em * f.fontSize * factor;
      total += f.letterSpacing;
      if (cp === 0x20) total += f.wordSpacing;
    });
    return total;
  }

  var FONT_SIZE_KEYWORDS = {
    'xx-small': 9, 'x-small': 10, small: 13, medium: 16,
    large: 18, 'x-large': 24, 'xx-large': 32, 'xxx-large': 48
  };

  /* 從有效樣式解析字體物件。parentFontSize 為 em/% 基準。 */
  var fontStyleCache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  function fontFromStyle(style, parentFontSize, ctx) {
    ctx = ctx || {};
    var fontCacheKey = null;
    if (fontStyleCache && style && typeof style === 'object') {
      fontCacheKey = parentFontSize + '|' + (ctx.rootFontSize || '') +
        '|' + (ctx.viewportWidth || '');
      var byStyleF = fontStyleCache.get(style);
      if (byStyleF && byStyleF[fontCacheKey]) return byStyleF[fontCacheKey];
    }
    var result = fontFromStyleUncached(style, parentFontSize, ctx);
    if (fontCacheKey) {
      var storeF = fontStyleCache.get(style) || {};
      storeF[fontCacheKey] = result;
      fontStyleCache.set(style, storeF);
    }
    return result;
  }
  function fontFromStyleUncached(style, parentFontSize, ctx) {
    ctx = ctx || {};
    var parent = isNum(parentFontSize) ? parentFontSize : 16;
    var sizeRaw = styleVal(style, 'font-size', null);
    var size = parent;
    /* font 簡寫：italic bold 16px/1.5 "Noto Sans TC", sans-serif */
    var shorthand = parseFontShorthand(styleVal(style, 'font', null));
    if (shorthand) {
      if (sizeRaw == null) sizeRaw = shorthand.size;
    }
    if (sizeRaw != null) {
      var kw = lowerStr(trimStr(sizeRaw));
      if (hasOwn(FONT_SIZE_KEYWORDS, kw)) size = FONT_SIZE_KEYWORDS[kw];
      else if (kw === 'smaller') size = parent / 1.2;
      else if (kw === 'larger') size = parent * 1.2;
      else {
        var px = parseLength(sizeRaw, {
          fontSize: parent,
          rootFontSize: ctx.rootFontSize,
          percentBase: parent,
          viewportWidth: ctx.viewportWidth,
          viewportHeight: ctx.viewportHeight
        });
        if (isNum(px)) size = px;
      }
    }
    size = clamp(size, 0, 2000);
    var family = styleVal(style, 'font-family',
      shorthand ? shorthand.family : 'sans-serif');
    var weight = styleVal(style, 'font-weight',
      shorthand ? shorthand.weight : 400);
    var fstyle = styleVal(style, 'font-style',
      shorthand ? shorthand.style : 'normal');
    var lsRaw = styleVal(style, 'letter-spacing', 'normal');
    var ls = lowerStr(trimStr(lsRaw)) === 'normal' ? 0 :
      parseLength(lsRaw, { fontSize: size, rootFontSize: ctx.rootFontSize });
    var wsRaw = styleVal(style, 'word-spacing', 'normal');
    var ws = lowerStr(trimStr(wsRaw)) === 'normal' ? 0 :
      parseLength(wsRaw, { fontSize: size, rootFontSize: ctx.rootFontSize });
    return {
      fontSize: size,
      fontFamily: family,
      fontWeight: weight,
      fontStyle: fstyle,
      letterSpacing: isNum(ls) ? ls : 0,
      wordSpacing: isNum(ws) ? ws : 0,
      lineHeightRaw: styleVal(style, 'line-height',
        shorthand ? shorthand.lineHeight : null)
    };
  }

  function parseFontShorthand(value) {
    if (!value) return null;
    var s = trimStr(value);
    if (!s || /^(inherit|initial|unset|normal)$/i.test(s)) return null;
    var m = /^(.*?)\s*([0-9]*\.?[0-9]+(?:px|em|rem|%|pt|vw|vh)?(?:\s*\/\s*([^\s]+))?)\s+(.+)$/.exec(s);
    if (!m) return null;
    var before = m[1] || '';
    var out = {
      size: m[2].split('/')[0],
      lineHeight: m[3] || null,
      family: m[4],
      weight: 400,
      style: 'normal'
    };
    var tokens = splitValueList(before);
    for (var i = 0; i < tokens.length; i++) {
      var t = lowerStr(tokens[i]);
      if (t === 'italic' || t === 'oblique') out.style = t;
      else if (t === 'bold' || t === 'bolder' || t === 'lighter' ||
          /^[1-9]00$/.test(t)) out.weight = t;
    }
    return out;
  }

  /* 行高：normal ≈ 1.2em（CJK 字體略高）；無單位數字為倍率；
   * 百分比/em 以 fontSize 為基準。 */
  function lineHeightOf(computed, fontSize) {
    var fs = isNum(fontSize) ? fontSize : 16;
    var raw = null;
    if (computed) {
      if (typeof computed === 'string' || isNum(computed)) raw = computed;
      else raw = computed['line-height'] != null ? computed['line-height'] :
        computed.lineHeightRaw;
    }
    if (raw == null) return fs * 1.2;
    if (isNum(raw)) return raw * fs;
    var s = lowerStr(trimStr(raw));
    if (s === 'normal' || s === '') {
      var fam = computed && computed['font-family'];
      if (fam && /tc|jhenghei|pingfang|noto sans cjk|mingliu|heiti/i.test(String(fam))) {
        return fs * 1.4;
      }
      return fs * 1.2;
    }
    if (/^[+-]?[0-9]*\.?[0-9]+$/.test(s)) return parseFloat(s) * fs;
    var px = parseLength(s, { fontSize: fs, percentBase: fs });
    return isNum(px) ? px : fs * 1.2;
  }

  /* 基線位置（距行盒頂）：ascent 約 0.8em，行高多餘空間上下均分。 */
  function baselineOffset(fontSize, lineHeight) {
    var ascent = fontSize * 0.8;
    var halfLeading = (lineHeight - fontSize) / 2;
    return halfLeading + ascent;
  }

  /* ---------------- display 分類 ---------------- */

  function displayOf(style, node) {
    var d = keyword(style, 'display', '');
    if (!d) d = uaDefaults(node).display || 'inline';
    /* 多關鍵字 display（如 block flow / inline flex）正規化 */
    var parts = d.split(/\s+/);
    if (parts.length > 1) {
      if (parts.indexOf('flex') >= 0) {
        return parts.indexOf('inline') >= 0 ? 'inline-flex' : 'flex';
      }
      if (parts.indexOf('grid') >= 0) {
        return parts.indexOf('inline') >= 0 ? 'inline-grid' : 'grid';
      }
      if (parts.indexOf('flow-root') >= 0) return 'flow-root';
      d = parts[parts.length - 1];
    }
    return d;
  }

  function isBlockLevelDisplay(d) {
    return d === 'block' || d === 'list-item' || d === 'flex' ||
      d === 'grid' || d === 'table' || d === 'flow-root' ||
      d === 'table-caption' || d === 'run-in';
  }
  function isAtomicInlineDisplay(d) {
    return d === 'inline-block' || d === 'inline-flex' ||
      d === 'inline-grid' || d === 'inline-table';
  }
  function isTableInternalDisplay(d) {
    return d === 'table-row' || d === 'table-cell' ||
      d === 'table-row-group' || d === 'table-header-group' ||
      d === 'table-footer-group' || d === 'table-column' ||
      d === 'table-column-group' || d === 'table-caption';
  }
  function establishesBFC(style, display, node) {
    if (display === 'flow-root' || display === 'inline-block' ||
        display === 'inline-flex' || display === 'inline-grid' ||
        display === 'inline-table' || display === 'table-cell' ||
        display === 'table-caption' || display === 'flex' ||
        display === 'grid') return true;
    var pos = keyword(style, 'position', 'static');
    if (pos === 'absolute' || pos === 'fixed') return true;
    var fl = keyword(style, 'float', 'none');
    if (fl === 'left' || fl === 'right') return true;
    var ox = keyword(style, 'overflow-x', keyword(style, 'overflow', 'visible'));
    var oy = keyword(style, 'overflow-y', keyword(style, 'overflow', 'visible'));
    if ((ox && ox !== 'visible' && ox !== 'clip') ||
        (oy && oy !== 'visible' && oy !== 'clip')) return true;
    if (node && REPLACED_TAGS[tagOf(node)]) return true;
    return false;
  }
  function isReplaced(node, style) {
    var tag = tagOf(node);
    if (REPLACED_TAGS[tag]) return true;
    if (tag === 'button') return false; /* button 可含子元素，當 inline-block */
    if (tag === 'svg' || tag === 'math') return true;
    if (tag === 'hr') return true;
    return false;
  }
  function isOutOfFlow(style) {
    var pos = keyword(style, 'position', 'static');
    if (pos === 'absolute' || pos === 'fixed') return pos;
    var fl = keyword(style, 'float', 'none');
    if (fl === 'left' || fl === 'right') return 'float-' + fl;
    return null;
  }

  /* ---------------- 盒子工廠 ---------------- */

  var boxSeq = 0;
  function makeBox(node, type) {
    var box = {
      id: ++boxSeq,
      node: node || null,
      type: type || 'block',
      tag: node ? tagOf(node) : '',
      x: 0, y: 0, width: 0, height: 0,
      contentX: 0, contentY: 0, contentWidth: 0, contentHeight: 0,
      margin: { top: 0, right: 0, bottom: 0, left: 0 },
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      border: { top: 0, right: 0, bottom: 0, left: 0 },
      children: [],
      parent: null,
      lines: [],
      baseline: 0,
      display: '',
      position: 'static',
      float: 'none',
      clear: 'none',
      zIndex: 'auto',
      visibility: 'visible',
      opacity: 1,
      overflowX: 'visible',
      overflowY: 'visible',
      clip: null,
      marker: null,
      fragments: null,
      font: null,
      color: null,
      computed: null,
      scrollWidth: 0,
      scrollHeight: 0,
      clientWidth: 0,
      clientHeight: 0,
      containingBlock: null,
      isBFC: false,
      anonymous: !node
    };
    return box;
  }
  function appendChildBox(parent, child) {
    if (!parent || !child) return child;
    child.parent = parent;
    parent.children.push(child);
    return child;
  }
  function syncContentBox(box) {
    box.contentX = box.x + box.border.left + box.padding.left;
    box.contentY = box.y + box.border.top + box.padding.top;
    box.contentWidth = Math.max(0,
      box.width - box.border.left - box.border.right -
      box.padding.left - box.padding.right);
    box.contentHeight = Math.max(0,
      box.height - box.border.top - box.border.bottom -
      box.padding.top - box.padding.bottom);
    box.clientWidth = box.width - box.border.left - box.border.right;
    box.clientHeight = box.height - box.border.top - box.border.bottom;
  }
  function setBoxSize(box, borderWidth, borderHeight) {
    box.width = Math.max(0, borderWidth);
    box.height = Math.max(0, borderHeight);
    syncContentBox(box);
  }

  /* 整棵子樹平移（flex 對齊、相對定位、儲存格垂直對齊等）。
   * fixed 子樹以視口為準，不隨祖先平移。 */
  function shiftBox(box, dx, dy, seenLines) {
    if (!box || (dx === 0 && dy === 0)) return;
    seenLines = seenLines || new Set();
    if (box.position === 'fixed' && box._fixedPlaced) return;
    box.x += dx;
    box.y += dy;
    box.contentX += dx;
    box.contentY += dy;
    if (box.clip) {
      box.clip.x += dx;
      box.clip.y += dy;
    }
    if (box.marker) {
      box.marker.x += dx;
      box.marker.y += dy;
    }
    if (box.fragments) {
      for (var i = 0; i < box.fragments.length; i++) {
        box.fragments[i].x += dx;
        box.fragments[i].y += dy;
      }
    }
    if (box.lines) {
      for (var li = 0; li < box.lines.length; li++) {
        var line = box.lines[li];
        /* 文字盒子與容器共享同一 line 物件，只平移一次 */
        if (seenLines.has(line)) continue;
        seenLines.add(line);
        line.x += dx;
        line.y += dy;
        line.baselineY += dy;
        for (var ii = 0; ii < line.items.length; ii++) {
          line.items[ii].x += dx;
          line.items[ii].y += dy;
          if (line.items[ii].box && line.items[ii].box._shiftedByLine) {
            /* atomic 盒子在 children 中另行平移，避免重複 */
          }
        }
      }
    }
    for (var ci = 0; ci < box.children.length; ci++) {
      shiftBox(box.children[ci], dx, dy, seenLines);
    }
  }

  /* ---------------- 盒子樹查詢輔助 ---------------- */

  function collectBoxes(rootBox) {
    var out = [];
    (function walk(box) {
      if (!box) return;
      out.push(box);
      for (var i = 0; i < box.children.length; i++) walk(box.children[i]);
    })(rootBox);
    return out;
  }
  function boxContainsPoint(box, x, y) {
    return x >= box.x && x < box.x + box.width &&
      y >= box.y && y < box.y + box.height;
  }
  function boxAt(rootBox, x, y) {
    if (!rootBox) return null;
    var best = null;
    var bestDepth = -1;
    var bestZ = -Infinity;
    function walk(box, depth) {
      if (box.visibility === 'hidden' || box.visibility === 'collapse') {
        /* visibility:hidden 不接收指標事件，但子元素可覆寫 visible */
      } else if (boxContainsPoint(box, x, y)) {
        var z = isNum(box.zIndex) ? box.zIndex : 0;
        if (depth > bestDepth || (depth === bestDepth && z >= bestZ)) {
          if (keyword(box.computed || {}, 'pointer-events', 'auto') !== 'none') {
            best = box;
            bestDepth = depth;
            bestZ = z;
          }
        }
      }
      if (box.clip && box.overflowX !== 'visible' &&
          (x < box.clip.x || x > box.clip.x + box.clip.width ||
           y < box.clip.y || y > box.clip.y + box.clip.height)) {
        /* 超出裁切範圍：子盒子不命中（盒子本身已處理） */
        if (box !== rootBox) return;
      }
      for (var i = 0; i < box.children.length; i++) {
        walk(box.children[i], depth + 1);
      }
    }
    walk(rootBox, 0);
    return best;
  }
  function findBoxes(rootBox, predicate) {
    return collectBoxes(rootBox).filter(predicate);
  }
  function boxForNode(rootBox, node) {
    if (node && node._box) return node._box;
    var all = collectBoxes(rootBox);
    for (var i = 0; i < all.length; i++) {
      if (all[i].node === node) return all[i];
    }
    return null;
  }
  /* 繪製順序：依堆疊脈絡粗略排序（負 z → 一般流 → 浮動 →
   * 行內 → 已定位 z auto/0 → 正 z）。供繪圖團隊使用。 */
  function paintOrder(rootBox) {
    var all = collectBoxes(rootBox);
    function layer(box) {
      var z = isNum(box.zIndex) ? box.zIndex : null;
      var positioned = box.position !== 'static';
      if (positioned && z != null && z < 0) return 0;
      if (!positioned && box.float === 'none' &&
          (box.type === 'block' || box.type === 'flex' ||
           box.type === 'table' || box.type === 'grid')) return 1;
      if (box.float !== 'none') return 2;
      if (!positioned) return 3;
      if (z == null || z === 0) return 4;
      return 5;
    }
    return all.slice().sort(function (a, b) {
      var la = layer(a);
      var lb = layer(b);
      if (la !== lb) return la - lb;
      var za = isNum(a.zIndex) ? a.zIndex : 0;
      var zb = isNum(b.zIndex) ? b.zIndex : 0;
      if (za !== zb) return za - zb;
      return a.id - b.id;
    });
  }
  function fmtNum(n) {
    if (!isNum(n)) return String(n);
    return Math.round(n * 100) / 100;
  }
  function dumpBoxTree(box, indent) {
    if (!box) return '(無盒子)';
    indent = indent || '';
    var label = box.type;
    if (box.tag) label += ' <' + box.tag + '>';
    if (box.anonymous) label += ' (anonymous)';
    var line = indent + label +
      ' x=' + fmtNum(box.x) + ' y=' + fmtNum(box.y) +
      ' w=' + fmtNum(box.width) + ' h=' + fmtNum(box.height) +
      ' content=(' + fmtNum(box.contentX) + ',' + fmtNum(box.contentY) +
      ' ' + fmtNum(box.contentWidth) + 'x' + fmtNum(box.contentHeight) + ')' +
      ' margin=[' + fmtNum(box.margin.top) + ',' + fmtNum(box.margin.right) +
      ',' + fmtNum(box.margin.bottom) + ',' + fmtNum(box.margin.left) + ']';
    if (box.float !== 'none') line += ' float=' + box.float;
    if (box.position !== 'static') line += ' position=' + box.position;
    if (box.marker) line += ' marker="' + box.marker.text + '"';
    if (box.lines && box.lines.length) {
      line += ' lines=' + box.lines.length;
    }
    if (box.text != null && box.text !== '') {
      line += ' text="' + String(box.text).slice(0, 40) + '"';
    }
    var out = [line];
    if (box.lines) {
      for (var li = 0; li < box.lines.length; li++) {
        var ln = box.lines[li];
        var texts = ln.items.map(function (it) {
          return it.text != null ? '"' + it.text + '"' :
            '<' + (it.box ? it.box.tag || it.box.type : '?') + '>';
        }).join(' ');
        out.push(indent + '  line ' + li + ' x=' + fmtNum(ln.x) +
          ' y=' + fmtNum(ln.y) + ' w=' + fmtNum(ln.width) +
          ' h=' + fmtNum(ln.height) + ' ' + texts);
      }
    }
    for (var i = 0; i < box.children.length; i++) {
      out.push(dumpBoxTree(box.children[i], indent + '  '));
    }
    return out.join('\n');
  }

  /* ---------------- 文字變換與斷行字元分類 ---------------- */

  function applyTextTransform(text, transform) {
    var t = lowerStr(trimStr(transform || 'none'));
    if (t === 'uppercase') return String(text).toUpperCase();
    if (t === 'lowercase') return String(text).toLowerCase();
    if (t === 'capitalize') {
      return String(text).replace(/(^|[\s\-(\["'])(\S)/g, function (m, pre, ch) {
        return pre + ch.toUpperCase();
      });
    }
    return String(text);
  }

  /* 不可置於行首的標點（避頭點）與不可置於行尾的標點（避尾點） */
  var NO_LINE_START = {};
  ('，。、；：？！）」』】〉》”’·…—～,.!?;:%）｝〕〗〙〛').split('')
    .forEach(function (c) { NO_LINE_START[c] = true; });
  var NO_LINE_END = {};
  ('（「『【〈《“‘｛〔〖〘〚').split('')
    .forEach(function (c) { NO_LINE_END[c] = true; });

  function isSpaceChar(ch) {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' ||
      ch === '\f' || ch === '　';
  }
  function isBreakOpportunityAfter(cp, ch) {
    if (isCjkCodePoint(cp)) return true;
    if (ch === '-' || ch === '/' || ch === '–' || ch === '—') return true;
    return false;
  }

  /* ---------------- 取代元素固有尺寸 ----------------
   * 回傳 {width, height, ratio, baselineRatio}（content box 尺寸）。
   * 圖片實際像素未知（無載入器資訊時）以屬性與預設值推估。 */

  function parseAspectRatio(style, node) {
    var raw = styleVal(style, 'aspect-ratio', null);
    if (raw) {
      var s = lowerStr(trimStr(raw));
      var m = /([0-9]*\.?[0-9]+)\s*\/\s*([0-9]*\.?[0-9]+)/.exec(s);
      if (m) {
        var h = parseFloat(m[2]);
        if (h > 0) return parseFloat(m[1]) / h;
      }
      var single = parseFloat(s);
      if (isFinite(single) && single > 0 && s.indexOf('auto') < 0) return single;
      if (s.indexOf('auto') >= 0 && m) return parseFloat(m[1]) / parseFloat(m[2]);
    }
    var aw = attrNum(node, 'width');
    var ah = attrNum(node, 'height');
    if (aw && ah && aw > 0 && ah > 0) return aw / ah;
    return null;
  }

  function optionTexts(selectNode) {
    var out = [];
    (function walk(n) {
      var kids = childNodesOf(n);
      for (var i = 0; i < kids.length; i++) {
        var k = kids[i];
        if (!isElement(k)) continue;
        var t = tagOf(k);
        if (t === 'option') {
          out.push({
            text: trimStr(attrOf(k, 'label') || deepText(k)),
            value: attrOf(k, 'value'),
            selected: hasAttr(k, 'selected'),
            disabled: hasAttr(k, 'disabled'),
            node: k
          });
        } else if (t === 'optgroup') {
          walk(k);
        }
      }
    })(selectNode);
    return out;
  }

  function buttonLabel(node) {
    var tag = tagOf(node);
    var value = attrOf(node, 'value');
    if (tag === 'button') {
      var text = trimStr(deepText(node));
      if (text) return text;
      if (value) return value;
      var btype = lowerStr(attrOf(node, 'type') || 'submit');
      if (btype === 'reset') return '重設';
      if (btype === 'button') return '按鈕';
      return '提交';
    }
    if (value != null && value !== '') return value;
    var type = lowerStr(attrOf(node, 'type') || 'text');
    if (type === 'submit') return '提交';
    if (type === 'reset') return '重設';
    if (type === 'button') return '按鈕';
    return '';
  }

  function replacedNaturalSize(node, style, font, env) {
    var tag = tagOf(node);
    var fs = font ? font.fontSize : 16;
    var aw = attrNum(node, 'width');
    var ah = attrNum(node, 'height');
    /* DOM 團隊可能已載入圖片並記錄自然尺寸 */
    var natW = isNum(node._naturalWidth) ? node._naturalWidth :
      (isNum(node.naturalWidth) && node.naturalWidth > 0 ? node.naturalWidth : null);
    var natH = isNum(node._naturalHeight) ? node._naturalHeight :
      (isNum(node.naturalHeight) && node.naturalHeight > 0 ? node.naturalHeight : null);

    if (tag === 'img' || tag === 'input' &&
        lowerStr(attrOf(node, 'type') || '') === 'image') {
      if (natW && natH) return { width: natW, height: natH, ratio: natW / natH };
      if (aw && ah) return { width: aw, height: ah, ratio: aw / ah };
      if (aw) return { width: aw, height: aw * 0.75, ratio: 4 / 3 };
      if (ah) return { width: ah * 4 / 3, height: ah, ratio: 4 / 3 };
      var alt = attrOf(node, 'alt');
      if (alt) {
        var altW = measureText(alt, font) + 8;
        return { width: Math.min(300, Math.max(24, altW)), height: 24, ratio: null };
      }
      return { width: 300, height: 150, ratio: 2 };
    }
    if (tag === 'canvas' || tag === 'video' || tag === 'iframe' ||
        tag === 'embed' || tag === 'object') {
      var w = aw != null ? aw : 300;
      var h = ah != null ? ah : 150;
      if (tag === 'video' && natW && natH) { w = natW; h = natH; }
      if (aw && !ah && tag === 'video') h = aw * 9 / 16;
      if (ah && !aw && tag === 'video') w = ah * 16 / 9;
      return { width: w, height: h, ratio: h > 0 ? w / h : null };
    }
    if (tag === 'svg') {
      var viewBox = attrOf(node, 'viewBox') || attrOf(node, 'viewbox');
      var vbRatio = null;
      if (viewBox) {
        var parts = trimStr(viewBox).split(/[\s,]+/).map(parseFloat);
        if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
          vbRatio = parts[2] / parts[3];
        }
      }
      if (aw && ah) return { width: aw, height: ah, ratio: aw / ah };
      if (aw) return { width: aw, height: vbRatio ? aw / vbRatio : 150, ratio: vbRatio };
      if (ah) return { width: vbRatio ? ah * vbRatio : 300, height: ah, ratio: vbRatio };
      if (vbRatio) return { width: 300, height: 300 / vbRatio, ratio: vbRatio };
      return { width: 300, height: 150, ratio: 2 };
    }
    if (tag === 'audio') {
      return { width: aw != null ? aw : 300, height: ah != null ? ah : 54, ratio: null };
    }
    if (tag === 'progress' || tag === 'meter') {
      return { width: 160, height: 16, ratio: 10 };
    }
    if (tag === 'hr') {
      return { width: 0, height: 0, ratio: null, fillWidth: true };
    }
    if (tag === 'textarea') {
      var cols = attrNum(node, 'cols') || 20;
      var rows = attrNum(node, 'rows') || 2;
      var monoFont = {
        fontSize: fs, fontFamily: 'monospace',
        fontWeight: font ? font.fontWeight : 400
      };
      var charW = charWidth('0', monoFont);
      var lh = lineHeightOf(style, fs);
      return {
        width: cols * charW + 6,
        height: rows * lh + 6,
        ratio: null
      };
    }
    if (tag === 'select') {
      var opts = optionTexts(node);
      var longest = 0;
      for (var i = 0; i < opts.length; i++) {
        longest = Math.max(longest, measureText(opts[i].text, font));
      }
      var sizeAttr = attrNum(node, 'size');
      var multiple = hasAttr(node, 'multiple');
      var lineH = lineHeightOf(style, fs);
      if (multiple || (sizeAttr && sizeAttr > 1)) {
        var rowsVisible = sizeAttr || 4;
        return {
          width: Math.max(60, longest + 24),
          height: rowsVisible * lineH + 4,
          ratio: null
        };
      }
      return {
        width: Math.max(48, longest + 32),
        height: Math.max(21, lineH + 6),
        ratio: null
      };
    }
    if (tag === 'input') {
      var type = lowerStr(attrOf(node, 'type') || 'text');
      var lineHeight = lineHeightOf(style, fs);
      if (type === 'checkbox' || type === 'radio') {
        return { width: 13, height: 13, ratio: 1 };
      }
      if (type === 'range') return { width: 129, height: 16, ratio: null };
      if (type === 'color') return { width: 44, height: 23, ratio: null };
      if (type === 'file') {
        var label = '選擇檔案';
        return {
          width: measureText(label, font) + 120,
          height: Math.max(21, lineHeight + 6),
          ratio: null
        };
      }
      if (type === 'submit' || type === 'reset' || type === 'button') {
        var text = buttonLabel(node);
        return {
          width: measureText(text, font) + 16,
          height: Math.max(21, lineHeight + 6),
          ratio: null
        };
      }
      if (type === 'date' || type === 'time' || type === 'datetime-local' ||
          type === 'month' || type === 'week') {
        var sample = type === 'time' ? '12:00' :
          type === 'datetime-local' ? '2026/12/15 12:00' : '2026/12/15';
        return {
          width: measureText(sample, font) + 36,
          height: Math.max(21, lineHeight + 6),
          ratio: null
        };
      }
      if (type === 'number') {
        var nsize = attrNum(node, 'size') || 12;
        return {
          width: nsize * charWidth('0', font) + 24,
          height: Math.max(21, lineHeight + 6),
          ratio: null
        };
      }
      /* text/password/email/search/tel/url 與其他 */
      var size = attrNum(node, 'size') || 20;
      var placeholder = attrOf(node, 'placeholder');
      var valueText = attrOf(node, 'value');
      var contentW = size * charWidth('0', font) + 8;
      if (placeholder) {
        contentW = Math.max(contentW, Math.min(measureText(placeholder, font) + 8,
          size * charWidth('0', font) + 8));
      }
      if (valueText && type === 'search') {
        contentW = Math.max(contentW, measureText(valueText, font) + 24);
      }
      return {
        width: contentW,
        height: Math.max(21, lineHeight + 6),
        ratio: null
      };
    }
    if (tag === 'math') {
      var mtext = trimStr(deepText(node));
      return {
        width: Math.max(16, measureText(mtext, font)),
        height: lineHeightOf(style, fs),
        ratio: null
      };
    }
    return { width: aw != null ? aw : 0, height: ah != null ? ah : 0, ratio: null };
  }

  /* 表單狀態摘要，供繪圖團隊畫控件外觀 */
  function formStateOf(node) {
    var tag = tagOf(node);
    var state = {};
    if (tag === 'input') {
      state.type = lowerStr(attrOf(node, 'type') || 'text');
      state.value = attrOf(node, 'value') || '';
      state.placeholder = attrOf(node, 'placeholder') || '';
      state.checked = hasAttr(node, 'checked');
      state.disabled = hasAttr(node, 'disabled');
      state.readOnly = hasAttr(node, 'readonly');
      if (state.type === 'submit' || state.type === 'reset' ||
          state.type === 'button') {
        state.label = buttonLabel(node);
      }
      if (state.type === 'range' || state.type === 'number') {
        state.min = attrNum(node, 'min');
        state.max = attrNum(node, 'max');
        state.step = attrNum(node, 'step');
      }
    } else if (tag === 'textarea') {
      state.value = deepText(node);
      state.placeholder = attrOf(node, 'placeholder') || '';
      state.rows = attrNum(node, 'rows') || 2;
      state.cols = attrNum(node, 'cols') || 20;
      state.disabled = hasAttr(node, 'disabled');
    } else if (tag === 'select') {
      state.options = optionTexts(node);
      state.multiple = hasAttr(node, 'multiple');
      state.disabled = hasAttr(node, 'disabled');
      var sel = null;
      for (var i = 0; i < state.options.length; i++) {
        if (state.options[i].selected) { sel = state.options[i]; break; }
      }
      if (!sel && state.options.length) sel = state.options[0];
      state.selectedText = sel ? sel.text : '';
      state.value = sel ? (sel.value != null ? sel.value : sel.text) : '';
    } else if (tag === 'button') {
      state.type = lowerStr(attrOf(node, 'type') || 'submit');
      state.label = buttonLabel(node);
      state.disabled = hasAttr(node, 'disabled');
    } else if (tag === 'progress' || tag === 'meter') {
      state.value = attrNum(node, 'value');
      state.max = attrNum(node, 'max') || 1;
      state.min = attrNum(node, 'min') || 0;
      if (state.value == null) state.indeterminate = true;
      else {
        var range = state.max - state.min;
        state.ratio = range > 0 ? clamp((state.value - state.min) / range, 0, 1) : 0;
      }
    } else if (tag === 'img') {
      state.src = attrOf(node, 'src') || '';
      state.alt = attrOf(node, 'alt') || '';
    } else if (tag === 'a') {
      state.href = attrOf(node, 'href') || '';
    }
    return state;
  }

  /* ---------------- 環境（排版上下文） ---------------- */

  function lengthCtx(env, font, percentBase) {
    return {
      fontSize: font ? font.fontSize : 16,
      rootFontSize: env && isNum(env.rootFontSize) ? env.rootFontSize : 16,
      percentBase: percentBase,
      viewportWidth: env ? env.viewportWidth : 1024,
      viewportHeight: env ? env.viewportHeight : 768,
      lineHeight: font ? lineHeightOf(font, font.fontSize) : 19.2
    };
  }
  function childEnv(env, style, font) {
    var out = shallowCopy(env);
    out.inherited = style;
    out.parentFontSize = font ? font.fontSize : env.parentFontSize;
    return out;
  }

  /* ---------------- ::before / ::after 生成內容 ---------------- */

  function pseudoStyleOf(el, which) {
    if (!el) return null;
    var raw = which === 'before' ? el._pseudoBefore : el._pseudoAfter;
    if (!raw && el._pseudo && typeof el._pseudo === 'object') {
      raw = el._pseudo[which] || el._pseudo['::' + which];
    }
    if (!raw || typeof raw !== 'object') return null;
    if (raw._computed && typeof raw._computed === 'object') return raw._computed;
    return raw;
  }

  /* content 值解析：字串、attr()、counter()、引號關鍵字串接 */
  function parseContentValue(value, el, counterValue) {
    if (value == null) return null;
    var s = trimStr(value);
    var ls = lowerStr(s);
    if (ls === 'none' || ls === 'normal' || ls === '') return null;
    var out = '';
    var i = 0;
    var sawAny = false;
    while (i < s.length) {
      var c = s.charAt(i);
      if (/\s/.test(c)) { i++; continue; }
      if (c === '"' || c === "'") {
        var quote = c;
        i++;
        var buf = '';
        while (i < s.length && s.charAt(i) !== quote) {
          if (s.charAt(i) === '\\' && i + 1 < s.length) {
            var next = s.charAt(i + 1);
            /* CSS 跳脫：\201C 或 \A 等十六進位 */
            var hex = /^[0-9a-fA-F]{1,6}\s?/.exec(s.slice(i + 1));
            if (hex && /[0-9a-fA-F]/.test(next)) {
              buf += String.fromCodePoint(parseInt(hex[0], 16));
              i += 1 + hex[0].length;
            } else {
              buf += next;
              i += 2;
            }
          } else {
            buf += s.charAt(i);
            i++;
          }
        }
        i++; /* 跳過結尾引號 */
        out += buf;
        sawAny = true;
        continue;
      }
      var rest = s.slice(i);
      var fn = /^(attr|counter|counters|url)\s*\(\s*([^)]*)\)/i.exec(rest);
      if (fn) {
        var fname = fn[1].toLowerCase();
        var arg = trimStr(fn[2]);
        if (fname === 'attr') {
          var attrName = lowerStr(splitValueList(arg)[0] || '');
          out += attrOf(el, attrName) || '';
        } else if (fname === 'counter' || fname === 'counters') {
          var parts = splitTopLevel(arg, ',');
          var styleName = parts.length > 1 ? lowerStr(trimStr(parts[1])) : 'decimal';
          out += formatCounter(counterValue == null ? 0 : counterValue, styleName);
        } else if (fname === 'url') {
          out += '🖼';
        }
        i += fn[0].length;
        sawAny = true;
        continue;
      }
      var kw = /^[a-z-]+/i.exec(rest);
      if (kw) {
        var word = kw[0].toLowerCase();
        if (word === 'open-quote') out += '「';
        else if (word === 'close-quote') out += '」';
        else if (word === 'no-open-quote' || word === 'no-close-quote') { /* 無字元 */ }
        i += kw[0].length;
        sawAny = true;
        continue;
      }
      i++;
    }
    return sawAny ? out : null;
  }

  function makePseudoNode(el, which, counterValue) {
    var pstyle = pseudoStyleOf(el, which);
    if (!pstyle) return null;
    var content = parseContentValue(pstyle.content, el, counterValue);
    if (content == null) return null;
    var computed = shallowCopy(pstyle);
    if (!computed.display) computed.display = 'inline';
    var textNode = {
      nodeType: 3, nodeValue: content, textContent: content,
      childNodes: [], parentNode: null
    };
    var pseudo = {
      nodeType: 1,
      tagName: '::' + which,
      localName: '::' + which,
      attributes: {},
      childNodes: content ? [textNode] : [],
      parentNode: el,
      _computed: computed,
      _isPseudo: true,
      _pseudoOf: el,
      getAttribute: function () { return null; }
    };
    textNode.parentNode = pseudo;
    return pseudo;
  }

  /* 子節點清單（含生成內容）。表格/選單等結構性內容不加偽元素。 */
  function childrenWithPseudo(node, counterValue) {
    var kids = childNodesOf(node);
    var tag = tagOf(node);
    if (tag === 'table' || tag === 'select' || tag === 'textarea' ||
        tag === 'input' || tag === 'img' || tag === 'hr' ||
        tag === 'br' || tag === 'svg' || tag === 'canvas' ||
        tag === 'video' || tag === 'iframe') {
      return kids;
    }
    var before = makePseudoNode(node, 'before', counterValue);
    var after = makePseudoNode(node, 'after', counterValue);
    if (!before && !after) return kids;
    var out = [];
    if (before) out.push(before);
    for (var i = 0; i < kids.length; i++) out.push(kids[i]);
    if (after) out.push(after);
    return out;
  }

  /* ---------------- 計數器格式（清單標記 / counter()） ---------------- */

  function toAlpha(n, upper) {
    if (n <= 0) return String(n);
    var out = '';
    var v = n;
    while (v > 0) {
      v--;
      out = String.fromCharCode((upper ? 65 : 97) + (v % 26)) + out;
      v = Math.floor(v / 26);
    }
    return out;
  }
  function toRoman(n, upper) {
    if (n <= 0 || n >= 4000) return String(n);
    var table = [
      [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'],
      [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'],
      [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']
    ];
    var out = '';
    var v = n;
    for (var i = 0; i < table.length; i++) {
      while (v >= table[i][0]) {
        out += table[i][1];
        v -= table[i][0];
      }
    }
    return upper ? out.toUpperCase() : out;
  }
  function formatCounter(n, styleName) {
    var s = lowerStr(trimStr(styleName || 'decimal'));
    switch (s) {
      case 'decimal-leading-zero':
        return (n >= 0 && n < 10 ? '0' : '') + n;
      case 'lower-alpha': case 'lower-latin': return toAlpha(n, false);
      case 'upper-alpha': case 'upper-latin': return toAlpha(n, true);
      case 'lower-roman': return toRoman(n, false);
      case 'upper-roman': return toRoman(n, true);
      case 'lower-greek': {
        var greek = 'αβγδεζηθικλμνξοπρστυφχψω';
        return n >= 1 && n <= greek.length ? greek.charAt(n - 1) : String(n);
      }
      case 'cjk-ideographic': case 'trad-chinese-informal':
        return toChineseNumeral(n);
      case 'hiragana': {
        var hira = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほ';
        return n >= 1 && n <= hira.length ? hira.charAt(n - 1) : String(n);
      }
      case 'katakana': {
        var kata = 'アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホ';
        return n >= 1 && n <= kata.length ? kata.charAt(n - 1) : String(n);
      }
      case 'disc': return '•';
      case 'circle': return '◦';
      case 'square': return '▪';
      case 'none': return '';
      default: return String(n);
    }
  }
  function toChineseNumeral(n) {
    if (n === 0) return '零';
    if (n < 0) return '負' + toChineseNumeral(-n);
    var digits = '零一二三四五六七八九';
    var units = ['', '十', '百', '千'];
    var bigUnits = ['', '萬', '億'];
    var out = '';
    var group = 0;
    var v = n;
    while (v > 0) {
      var part = v % 10000;
      var partStr = '';
      var zeroPending = false;
      for (var i = 0; i < 4; i++) {
        var d = Math.floor(part / Math.pow(10, i)) % 10;
        if (d === 0) {
          if (partStr && Math.floor(part / Math.pow(10, i + 1)) > 0) {
            zeroPending = true;
          }
        } else {
          partStr = digits.charAt(d) + units[i] +
            (zeroPending ? '零' : '') + partStr;
          zeroPending = false;
        }
      }
      if (partStr) out = partStr + bigUnits[group] + out;
      v = Math.floor(v / 10000);
      group++;
    }
    if (out.indexOf('一十') === 0) out = out.slice(1);
    return out;
  }

  /* ---------------- 斷詞 ----------------
   * 將一段無空白文字切成可斷行單位：
   * 拉丁單字整體、CJK 逐字、連字號/斜線後可斷、
   * 避頭標點黏在前字、避尾標點黏在後字。 */

  function splitWords(text, wordBreak) {
    var s = String(text == null ? '' : text);
    if (!s) return [];
    if (wordBreak === 'break-all') {
      return codePointsOf(s).map(function (p) { return p.ch; });
    }
    var points = codePointsOf(s);
    var tokens = [];
    var cur = '';
    function flush() {
      if (cur) { tokens.push(cur); cur = ''; }
    }
    for (var i = 0; i < points.length; i++) {
      var cp = points[i].cp;
      var ch = points[i].ch;
      var cjk = isCjkCodePoint(cp) && wordBreak !== 'keep-all';
      if (cjk) {
        if (cur && !NO_LINE_END[cur.charAt(cur.length - 1)]) flush();
        cur += ch;
        var next = points[i + 1];
        if (!next) { flush(); break; }
        if (NO_LINE_START[next.ch]) continue; /* 標點黏上來 */
        flush();
        continue;
      }
      if (NO_LINE_START[ch] && cur) {
        cur += ch;
        var after = points[i + 1];
        if (after && isCjkCodePoint(after.cp) && wordBreak !== 'keep-all') {
          flush();
        }
        continue;
      }
      cur += ch;
      if ((ch === '-' || ch === '/' || ch === '–') && i + 1 < points.length) {
        flush();
      }
    }
    flush();
    return tokens;
  }

  /* 將文字節點依 white-space 模式切成項目。
   * 每個項目：{text, spaceBeforeWidth, forcedBreakBefore, preserveSpace} */
  function tokenizeText(text, style, font) {
    var ws = keyword(style, 'white-space', 'normal');
    var wordBreak = keyword(style, 'word-break', 'normal');
    var transform = styleVal(style, 'text-transform', 'none');
    var s = applyTextTransform(String(text == null ? '' : text), transform);
    var items = [];
    var spaceW = measureText(' ', font);
    if (ws === 'pre' || ws === 'pre-wrap') {
      var lines = s.split('\n');
      for (var li = 0; li < lines.length; li++) {
        if (li > 0) items.push({ forcedBreak: true, text: '' });
        var lineText = lines[li].replace(/\r$/, '');
        if (!lineText) continue;
        /* 保留空白：空白串與單字交替成項目 */
        var re = /[ \t]+|[^ \t]+/g;
        var m;
        while ((m = re.exec(lineText)) !== null) {
          var seg = m[0];
          if (/^[ \t]+$/.test(seg)) {
            var w = 0;
            for (var si = 0; si < seg.length; si++) {
              w += seg.charAt(si) === '\t' ? spaceW * 4 : spaceW;
            }
            items.push({
              text: seg, isSpace: true, width: w,
              preserveSpace: true, breakable: ws === 'pre-wrap'
            });
          } else {
            var words = splitWords(seg, wordBreak);
            for (var wi = 0; wi < words.length; wi++) {
              items.push({ text: words[wi], breakBefore: wi > 0 });
            }
          }
        }
      }
      return items;
    }
    if (ws === 'pre-line') {
      var plines = s.split('\n');
      for (var pi = 0; pi < plines.length; pi++) {
        if (pi > 0) items.push({ forcedBreak: true, text: '' });
        pushCollapsedWords(items, plines[pi], wordBreak, spaceW);
      }
      return items;
    }
    /* normal / nowrap：空白摺疊 */
    pushCollapsedWords(items, s, wordBreak, spaceW);
    return items;
  }

  function pushCollapsedWords(items, text, wordBreak, spaceW) {
    var s = String(text).replace(/[ \t\n\r\f]+/g, ' ');
    var leadingSpace = s.charAt(0) === ' ';
    var trailingSpace = s.length > 1 && s.charAt(s.length - 1) === ' ';
    var trimmed = trimStr(s);
    if (!trimmed) {
      if (s.length) {
        items.push({ text: '', isSpace: true, width: spaceW, collapsible: true });
      }
      return;
    }
    var segments = trimmed.split(' ');
    for (var i = 0; i < segments.length; i++) {
      var words = splitWords(segments[i], wordBreak);
      for (var wi = 0; wi < words.length; wi++) {
        var item = { text: words[wi], breakBefore: wi > 0 || i > 0 };
        if (wi === 0 && (i > 0 || leadingSpace)) {
          item.spaceBeforeWidth = spaceW;
          item.collapsibleSpace = true;
        }
        items.push(item);
      }
    }
    if (trailingSpace) {
      items.push({ text: '', isSpace: true, width: spaceW, collapsible: true });
    }
  }

  /* ---------------- 行內項目收集 ----------------
   * 將行內層級內容攤平成項目串，供斷行與固有寬度量測共用：
   *   word   文字單位（可斷行邊界在其前）
   *   space  保留空白（pre 模式）
   *   atomic 原子盒子（inline-block / 取代元素 / button …）
   *   open/close 行內元素邊界（帶水平 margin/border/padding）
   *   br     強制斷行
   *   float/absolute 脫離常流（記錄靜態位置後另行排版）
   */

  function parseVerticalAlign(style, font, env) {
    var raw = keyword(style, 'vertical-align', 'baseline');
    var known = {
      baseline: true, middle: true, top: true, bottom: true,
      'text-top': true, 'text-bottom': true, sub: true, super: true
    };
    if (known[raw]) return { kind: raw, offset: 0 };
    var px = parseLength(raw, {
      fontSize: font.fontSize,
      rootFontSize: env ? env.rootFontSize : 16,
      percentBase: lineHeightOf(style, font.fontSize)
    });
    if (isNum(px)) return { kind: 'length', offset: px };
    return { kind: 'baseline', offset: 0 };
  }

  function isAtomicInlineNode(node, style) {
    var tag = tagOf(node);
    var display = displayOf(style, node);
    if (isAtomicInlineDisplay(display)) return true;
    if (tag === 'br' || tag === 'wbr') return false;
    if (isReplaced(node, style)) return true;
    if (tag === 'button') return true;
    if (display === 'inline' && (tag === 'svg' || tag === 'math')) return true;
    return false;
  }

  function collectInlineItems(nodes, containerStyle, containerFont, env, out, stack) {
    out = out || [];
    stack = stack || [];
    for (var ni = 0; ni < nodes.length; ni++) {
      var node = nodes[ni];
      if (isText(node)) {
        var parentStyle = stack.length ? stack[stack.length - 1].style : containerStyle;
        var parentFont = stack.length ? stack[stack.length - 1].font : containerFont;
        var tokens = tokenizeText(textOf(node), parentStyle, parentFont);
        for (var ti = 0; ti < tokens.length; ti++) {
          var tok = tokens[ti];
          if (tok.forcedBreak) {
            out.push({ kind: 'br', node: node, style: parentStyle, font: parentFont });
            continue;
          }
          if (tok.isSpace) {
            out.push({
              kind: 'space', node: node, style: parentStyle, font: parentFont,
              text: tok.text, width: tok.width,
              collapsible: !!tok.collapsible,
              preserveSpace: !!tok.preserveSpace,
              breakable: tok.breakable !== false,
              stack: stack.slice()
            });
            continue;
          }
          out.push({
            kind: 'word', node: node, style: parentStyle, font: parentFont,
            text: tok.text,
            width: measureText(tok.text, parentFont),
            spaceBeforeWidth: tok.spaceBeforeWidth || 0,
            breakBefore: !!tok.breakBefore,
            collapsibleSpace: !!tok.collapsibleSpace,
            stack: stack.slice()
          });
        }
        continue;
      }
      if (!isElement(node)) continue;
      var style = effectiveStyle(node, env.inherited);
      var display = displayOf(style, node);
      if (display === 'none') continue;
      var tag = tagOf(node);
      var font = fontFromStyle(style, env.parentFontSize, env);
      var nodeEnv = childEnv(env, style, font);

      if (tag === 'br') {
        out.push({ kind: 'br', node: node, style: style, font: font });
        continue;
      }
      if (tag === 'wbr') {
        out.push({ kind: 'wbr', node: node, style: style, font: font, width: 0 });
        continue;
      }
      var oof = isOutOfFlow(style);
      if (oof && display !== 'contents') {
        out.push({
          kind: oof.indexOf('float') === 0 ? 'float' : 'absolute',
          node: node, style: style, font: font, env: nodeEnv,
          position: keyword(style, 'position', 'static')
        });
        continue;
      }
      if (display === 'contents') {
        collectInlineItems(childrenWithPseudo(node), style, font, nodeEnv, out, stack);
        continue;
      }
      if (isAtomicInlineNode(node, style) || isBlockLevelDisplay(display) ||
          isTableInternalDisplay(display)) {
        /* 區塊層級元素出現在行內脈絡（例如 inline 內包 div）：
         * 近似為原子盒子，避免格式化崩潰。 */
        out.push({
          kind: 'atomic', node: node, style: style, font: font, env: nodeEnv,
          display: display, stack: stack.slice(),
          verticalAlign: parseVerticalAlign(style, font, env)
        });
        continue;
      }
      /* 一般行內元素：開/關邊界 + 子內容 */
      var edgesCtx = lengthCtx(env, font, env.cbWidth);
      var margin = resolveEdges(style, 'margin', edgesCtx);
      var padding = resolveEdges(style, 'padding', edgesCtx);
      var border = resolveEdges(style, 'border', edgesCtx);
      var entry = {
        node: node, style: style, font: font,
        margin: margin, padding: padding, border: border,
        fragments: [],
        _parentEntry: stack.length ? stack[stack.length - 1] : null
      };
      out.push({
        kind: 'open', node: node, style: style, font: font, entry: entry,
        width: margin.left + border.left + padding.left,
        stack: stack.slice()
      });
      stack.push(entry);
      collectInlineItems(childrenWithPseudo(node), style, font, nodeEnv, out, stack);
      stack.pop();
      out.push({
        kind: 'close', node: node, style: style, font: font, entry: entry,
        width: margin.right + border.right + padding.right,
        stack: stack.slice()
      });
    }
    return out;
  }

  /* 原子項目外寬（margin box）固有量測，不實際排版 */
  function atomicIntrinsicWidth(item, mode, env) {
    var node = item.node;
    var style = item.style;
    var font = item.font;
    var ctx = lengthCtx(env, font, env.cbWidth);
    var margin = resolveEdges(style, 'margin', ctx);
    var padding = resolveEdges(style, 'padding', ctx);
    var border = resolveEdges(style, 'border', ctx);
    var extra = edgesHorizontal(margin) + edgesHorizontal(padding) +
      edgesHorizontal(border);
    var specified = specifiedContentWidth(node, style, font, env, padding, border);
    if (isNum(specified)) return specified + extra;
    if (isReplaced(node, style)) {
      var nat = replacedNaturalSize(node, style, font, env);
      return nat.width + extra;
    }
    var inner = intrinsicContentWidth(node, mode, item.env || env, style, font);
    return inner + extra;
  }

  /* CSS width 指定值 → content-box 寬度；auto/關鍵字回傳 null。
   * 百分比在固有量測時視為 auto（近似）。 */
  function specifiedContentWidth(node, style, font, env, padding, border) {
    var raw = styleVal(style, 'width', null);
    if (raw == null || isAutoLength(raw)) {
      /* HTML width 屬性對取代元素/表格有呈現提示作用 */
      var tag = tagOf(node);
      if (REPLACED_TAGS[tag] || tag === 'table' || tag === 'td' ||
          tag === 'th' || tag === 'col') {
        var aw = attrOf(node, 'width');
        if (aw != null && aw !== '') raw = /%$/.test(trimStr(aw)) ? aw : aw + 'px';
        else return null;
      } else return null;
    }
    var kw = lowerStr(trimStr(raw));
    if (kw === 'max-content' || kw === 'min-content' || kw === 'fit-content' ||
        kw.indexOf('fit-content(') === 0) return null;
    var px = parseLength(raw, lengthCtx(env, font, env.cbWidth));
    if (!isNum(px)) return null;
    if (keyword(style, 'box-sizing', 'content-box') === 'border-box') {
      px -= edgesHorizontal(padding) + edgesHorizontal(border);
    }
    return Math.max(0, px);
  }
  function specifiedContentHeight(node, style, font, env, padding, border) {
    var raw = styleVal(style, 'height', null);
    if (raw == null || isAutoLength(raw)) {
      var tag = tagOf(node);
      if (REPLACED_TAGS[tag] || tag === 'td' || tag === 'th') {
        var ah = attrOf(node, 'height');
        if (ah != null && ah !== '' && !/%$/.test(trimStr(ah))) raw = ah + 'px';
        else return null;
      } else return null;
    }
    var kw = lowerStr(trimStr(raw));
    if (kw === 'max-content' || kw === 'min-content' || kw === 'fit-content') {
      return null;
    }
    /* 百分比高度需要確定的 containing block 高度 */
    if (isPercentLength(raw) && !isNum(env.cbHeight)) return null;
    var px = parseLength(raw, lengthCtx(env, font, env.cbHeight));
    if (!isNum(px)) return null;
    if (keyword(style, 'box-sizing', 'content-box') === 'border-box') {
      px -= edgesVertical(padding) + edgesVertical(border);
    }
    return Math.max(0, px);
  }

  function clampWidthByMinMax(contentWidth, style, font, env, padding, border) {
    var borderBox = keyword(style, 'box-sizing', 'content-box') === 'border-box';
    var extra = borderBox ? edgesHorizontal(padding) + edgesHorizontal(border) : 0;
    var minRaw = styleVal(style, 'min-width', null);
    var maxRaw = styleVal(style, 'max-width', null);
    var w = contentWidth;
    if (minRaw != null && !isAutoLength(minRaw)) {
      var minPx = parseLength(minRaw, lengthCtx(env, font, env.cbWidth));
      if (isNum(minPx)) w = Math.max(w, Math.max(0, minPx - extra));
    }
    if (maxRaw != null && lowerStr(trimStr(maxRaw)) !== 'none') {
      var maxPx = parseLength(maxRaw, lengthCtx(env, font, env.cbWidth));
      if (isNum(maxPx)) w = Math.min(w, Math.max(0, maxPx - extra));
    }
    return Math.max(0, w);
  }
  function clampHeightByMinMax(contentHeight, style, font, env, padding, border) {
    var borderBox = keyword(style, 'box-sizing', 'content-box') === 'border-box';
    var extra = borderBox ? edgesVertical(padding) + edgesVertical(border) : 0;
    var minRaw = styleVal(style, 'min-height', null);
    var maxRaw = styleVal(style, 'max-height', null);
    var h = contentHeight;
    if (minRaw != null && !isAutoLength(minRaw)) {
      var minPx = parseLength(minRaw, lengthCtx(env, font,
        isNum(env.cbHeight) ? env.cbHeight : null));
      if (isNum(minPx)) h = Math.max(h, Math.max(0, minPx - extra));
    }
    if (maxRaw != null && lowerStr(trimStr(maxRaw)) !== 'none') {
      var maxPx = parseLength(maxRaw, lengthCtx(env, font,
        isNum(env.cbHeight) ? env.cbHeight : null));
      if (isNum(maxPx)) h = Math.min(h, Math.max(0, maxPx - extra));
    }
    return Math.max(0, h);
  }

  /* ---------------- 子內容分組 ----------------
   * 區塊容器子內容切成：區塊層級盒子 / 行內內容串 / 脫離常流。
   * display:contents 展開；details 未展開時隱藏非 summary 子元素。 */

  function visibleChildren(node, style) {
    var kids = childrenWithPseudo(node);
    if (tagOf(node) === 'details' && !hasAttr(node, 'open')) {
      kids = kids.filter(function (k) {
        return isElement(k) && tagOf(k) === 'summary';
      });
    }
    return kids;
  }

  function groupChildren(node, style, font, env) {
    var groups = [];
    var inlineRun = null;
    function flushInline() {
      if (inlineRun && inlineRun.nodes.length) groups.push(inlineRun);
      inlineRun = null;
    }
    function pushInline(child) {
      if (!inlineRun) inlineRun = { kind: 'inline', nodes: [] };
      inlineRun.nodes.push(child);
    }
    function walk(nodes, curEnv) {
      for (var i = 0; i < nodes.length; i++) {
        var child = nodes[i];
        if (isText(child)) { pushInline(child); continue; }
        if (!isElement(child)) continue;
        var cstyle = effectiveStyle(child, curEnv.inherited);
        var display = displayOf(cstyle, child);
        if (display === 'none') continue;
        var cfont = fontFromStyle(cstyle, curEnv.parentFontSize, curEnv);
        var cenv = childEnv(curEnv, cstyle, cfont);
        if (display === 'contents') {
          walk(visibleChildren(child, cstyle), cenv);
          continue;
        }
        var oof = isOutOfFlow(cstyle);
        if (oof && !inlineRun) {
          groups.push({
            kind: oof.indexOf('float') === 0 ? 'float' : 'absolute',
            node: child, style: cstyle, font: cfont, env: cenv
          });
          continue;
        }
        if (!oof && (isBlockLevelDisplay(display) ||
            isTableInternalDisplay(display))) {
          flushInline();
          groups.push({
            kind: 'block', node: child, style: cstyle, font: cfont, env: cenv
          });
          continue;
        }
        pushInline(child);
      }
    }
    walk(visibleChildren(node, style), childEnv(env, style, font));
    flushInline();
    return groups;
  }

  function hasBlockLevelChildren(node, style, font, env) {
    var groups = groupChildren(node, style, font, env);
    for (var i = 0; i < groups.length; i++) {
      if (groups[i].kind === 'block') return true;
    }
    return false;
  }

  /* ---------------- 固有寬度（min/max-content） ---------------- */

  var intrinsicCache = null;

  function inlineRunIntrinsic(nodes, containerStyle, containerFont, env, mode) {
    var items = collectInlineItems(nodes, containerStyle, containerFont, env);
    var segments = [[]];
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind === 'br') segments.push([]);
      else segments[segments.length - 1].push(items[i]);
    }
    var best = 0;
    for (var s = 0; s < segments.length; s++) {
      var seg = segments[s];
      if (mode === 'max') {
        var total = 0;
        var seenContent = false;
        var pendingSpace = 0;
        for (var j = 0; j < seg.length; j++) {
          var it = seg[j];
          if (it.kind === 'space') {
            if (seenContent && !it.collapsible) pendingSpace += it.width;
            else if (seenContent) pendingSpace = Math.max(pendingSpace, it.width);
            continue;
          }
          if (it.kind === 'float' || it.kind === 'absolute' || it.kind === 'wbr') {
            continue;
          }
          var w = it.kind === 'atomic' ? atomicIntrinsicWidth(it, mode, env) :
            (it.width || 0);
          if (seenContent) total += pendingSpace + (it.spaceBeforeWidth || 0);
          else if (it.kind === 'open') { /* 開頭邊界計入 */ }
          total += w;
          if (it.kind !== 'open' && it.kind !== 'close') seenContent = true;
          pendingSpace = 0;
        }
        best = Math.max(best, total);
      } else {
        /* min-content：最長不可斷片段 */
        var run = 0;
        var segBest = 0;
        for (var k = 0; k < seg.length; k++) {
          var item = seg[k];
          if (item.kind === 'space') {
            segBest = Math.max(segBest, run);
            run = 0;
            continue;
          }
          if (item.kind === 'float' || item.kind === 'absolute' ||
              item.kind === 'wbr') continue;
          var iw = item.kind === 'atomic' ?
            atomicIntrinsicWidth(item, mode, env) : (item.width || 0);
          if (item.spaceBeforeWidth || item.breakBefore) {
            segBest = Math.max(segBest, run);
            run = iw;
          } else {
            run += iw;
          }
        }
        segBest = Math.max(segBest, run);
        best = Math.max(best, segBest);
      }
    }
    return best;
  }

  function outerIntrinsicWidth(node, style, font, env, mode) {
    var ctx = lengthCtx(env, font, env.cbWidth);
    var margin = resolveEdges(style, 'margin', ctx);
    var padding = resolveEdges(style, 'padding', ctx);
    var border = resolveEdges(style, 'border', ctx);
    var specified = specifiedContentWidth(node, style, font, env, padding, border);
    var content;
    if (isNum(specified)) content = specified;
    else content = intrinsicContentWidth(node, mode, env, style, font);
    content = clampWidthByMinMax(content, style, font, env, padding, border);
    return content + edgesHorizontal(padding) + edgesHorizontal(border) +
      edgesHorizontal(margin);
  }

  function intrinsicContentWidth(node, mode, env, style, font) {
    if (!node || !isElement(node)) return 0;
    if (env && env.depth > 400) return 0;
    var cacheKey = null;
    if (intrinsicCache) {
      cacheKey = node;
      var hit = intrinsicCache.get(cacheKey);
      if (hit && hit[mode] != null) return hit[mode];
    }
    var result = computeIntrinsicContentWidth(node, mode, env, style, font);
    if (intrinsicCache && cacheKey) {
      var entry = intrinsicCache.get(cacheKey) || {};
      entry[mode] = result;
      intrinsicCache.set(cacheKey, entry);
    }
    return result;
  }

  function computeIntrinsicContentWidth(node, mode, env, style, font) {
    var tag = tagOf(node);
    var display = displayOf(style, node);
    if (display === 'none') return 0;
    if (isReplaced(node, style)) {
      return replacedNaturalSize(node, style, font, env).width;
    }
    if (tag === 'button' && !childNodesOf(node).some(function (c) {
      return isElement(c) || trimStr(textOf(c));
    })) {
      return measureText(buttonLabel(node), font);
    }
    var innerEnv = childEnv(env, style, font);
    innerEnv.depth = (env.depth || 0) + 1;

    if (display === 'flex' || display === 'inline-flex') {
      return flexIntrinsicWidth(node, style, font, innerEnv, mode);
    }
    if (display === 'grid' || display === 'inline-grid') {
      return gridIntrinsicWidth(node, style, font, innerEnv, mode);
    }
    if (display === 'table' || display === 'inline-table' || tag === 'table') {
      return tableIntrinsicWidth(node, style, font, innerEnv, mode);
    }
    var groups = groupChildren(node, style, font, env);
    var best = 0;
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i];
      if (g.kind === 'inline') {
        best = Math.max(best,
          inlineRunIntrinsic(g.nodes, style, font, innerEnv, mode));
      } else if (g.kind === 'block') {
        best = Math.max(best,
          outerIntrinsicWidth(g.node, g.style, g.font, g.env, mode));
      }
      /* float/absolute 不影響固有寬度（近似） */
    }
    /* 清單標記 inside 時佔寬 */
    if (display === 'list-item' &&
        keyword(style, 'list-style-position', 'outside') === 'inside') {
      best += measureText('• ', font);
    }
    return best;
  }

  /* 公開 API：節點固有寬度（content box） */
  function intrinsicWidth(node, mode) {
    mode = mode === 'min' ? 'min' : 'max';
    if (!node) return 0;
    if (isText(node)) {
      var font = normalizeFont({});
      var tokens = tokenizeText(textOf(node), {}, font);
      var best = 0;
      var total = 0;
      tokens.forEach(function (t) {
        if (t.forcedBreak) { best = Math.max(best, total); total = 0; return; }
        var w = t.isSpace ? t.width : measureText(t.text, font);
        if (mode === 'min') best = Math.max(best, w);
        else total += w + (t.spaceBeforeWidth || 0);
      });
      return mode === 'min' ? best : Math.max(best, total);
    }
    var env = {
      viewportWidth: 1024, viewportHeight: 768, scrollY: 0,
      rootFontSize: 16, cbWidth: 1024, cbHeight: null,
      inherited: shallowCopy(ROOT_DEFAULTS), parentFontSize: 16,
      floats: [], absQueue: [], positionedBox: null, depth: 0
    };
    var style = effectiveStyle(node, env.inherited);
    var font2 = fontFromStyle(style, 16, env);
    var ctx = lengthCtx(env, font2, env.cbWidth);
    var padding = resolveEdges(style, 'padding', ctx);
    var border = resolveEdges(style, 'border', ctx);
    var specified = specifiedContentWidth(node, style, font2, env, padding, border);
    if (isNum(specified)) return specified;
    return intrinsicContentWidth(node, mode, env, style, font2);
  }

  /* ---------------- 盒子裝飾（樣式 → 盒子欄位） ---------------- */

  function applyStyleToBox(box, node, style, font, env) {
    box.display = displayOf(style, node);
    box.position = keyword(style, 'position', 'static');
    box.float = keyword(style, 'float', 'none');
    box.clear = keyword(style, 'clear', 'none');
    box.visibility = keyword(style, 'visibility', 'visible');
    box.font = font;
    box.color = styleVal(style, 'color', '#000000');
    box.computed = style;
    box.overflowX = keyword(style, 'overflow-x',
      keyword(style, 'overflow', 'visible'));
    box.overflowY = keyword(style, 'overflow-y',
      keyword(style, 'overflow', 'visible'));
    var zRaw = styleVal(style, 'z-index', 'auto');
    if (lowerStr(trimStr(zRaw)) === 'auto') box.zIndex = 'auto';
    else {
      var z = parseInt(zRaw, 10);
      box.zIndex = isFinite(z) ? z : 'auto';
    }
    var opacity = parseFloat(styleVal(style, 'opacity', '1'));
    box.opacity = isFinite(opacity) ? clamp(opacity, 0, 1) : 1;
    box.transform = styleVal(style, 'transform', null);
    box.direction = keyword(style, 'direction', 'ltr');
    box.textAlign = keyword(style, 'text-align', 'left');
    box.boxSizing = keyword(style, 'box-sizing', 'content-box');
    box.isBFC = establishesBFC(style, box.display, node);
    box.idAttr = attrOf(node, 'id') || '';
    box.className = attrOf(node, 'class') || '';
    box.form = formStateOf(node);
    if (box.position !== 'static' && box.zIndex !== 'auto' ||
        box.opacity < 1 || (box.transform && lowerStr(box.transform) !== 'none')) {
      box.createsStackingContext = true;
    } else {
      box.createsStackingContext = false;
    }
    if (node) node._box = box;
    return box;
  }

  function finalizeOverflow(box) {
    /* 捲動尺寸：內容延伸範圍 */
    var maxX = box.contentX + box.contentWidth;
    var maxY = box.contentY + box.contentHeight;
    for (var i = 0; i < box.children.length; i++) {
      var c = box.children[i];
      if (c.position === 'fixed') continue;
      maxX = Math.max(maxX, c.x + c.width + c.margin.right);
      maxY = Math.max(maxY, c.y + c.height + c.margin.bottom);
    }
    if (box.lines) {
      for (var li = 0; li < box.lines.length; li++) {
        maxX = Math.max(maxX, box.lines[li].x + box.lines[li].width);
        maxY = Math.max(maxY, box.lines[li].y + box.lines[li].height);
      }
    }
    box.scrollWidth = Math.max(box.clientWidth,
      Math.ceil(maxX - box.contentX + box.padding.right));
    box.scrollHeight = Math.max(box.clientHeight,
      Math.ceil(maxY - box.contentY + box.padding.bottom));
    if (box.overflowX !== 'visible' || box.overflowY !== 'visible') {
      box.clip = {
        x: box.x + box.border.left,
        y: box.y + box.border.top,
        width: box.width - box.border.left - box.border.right,
        height: box.height - box.border.top - box.border.bottom
      };
    } else {
      box.clip = null;
    }
  }

  /* ---------------- 水平尺寸解析 ----------------
   * 依 CSS 2.1 §10.3：指定寬度、auto 邊距分配、shrink-to-fit。
   * opts: {shrinkToFit, forcedContentWidth, availableWidth}
   * availableWidth 預設 env.cbWidth。 */
  function computeHorizontal(node, style, font, env, opts) {
    opts = opts || {};
    var cbWidth = isNum(opts.availableWidth) ? opts.availableWidth : env.cbWidth;
    var ctx = lengthCtx(env, font, cbWidth);
    var margin = resolveEdges(style, 'margin', ctx);
    var padding = resolveEdges(style, 'padding', ctx);
    var border = resolveEdges(style, 'border', ctx);
    var padBorder = edgesHorizontal(padding) + edgesHorizontal(border);
    var contentWidth = null;
    var widthKeyword = lowerStr(trimStr(styleVal(style, 'width', 'auto')));

    if (isNum(opts.forcedContentWidth)) {
      contentWidth = Math.max(0, opts.forcedContentWidth);
    } else if (widthKeyword === 'max-content' || widthKeyword === 'min-content' ||
        widthKeyword === 'fit-content' ||
        widthKeyword.indexOf('fit-content(') === 0) {
      var mode = widthKeyword === 'min-content' ? 'min' : 'max';
      contentWidth = intrinsicContentWidth(node, mode, env, style, font);
      if (widthKeyword === 'fit-content' ||
          widthKeyword.indexOf('fit-content(') === 0) {
        var availFit = cbWidth - padBorder -
          (margin.autoLeft ? 0 : margin.left) -
          (margin.autoRight ? 0 : margin.right);
        var minC = intrinsicContentWidth(node, 'min', env, style, font);
        contentWidth = clamp(availFit, minC, contentWidth);
        var fitArg = /fit-content\(([^)]+)\)/.exec(widthKeyword);
        if (fitArg) {
          var cap = parseLength(fitArg[1], ctx);
          if (isNum(cap)) contentWidth = Math.min(contentWidth, cap);
        }
      }
    } else {
      contentWidth = specifiedContentWidth(node, style, font, env, padding, border);
      if (!isNum(contentWidth) && isReplaced(node, style) &&
          tagOf(node) !== 'hr') {
        contentWidth = replacedNaturalSize(node, style, font, env).width;
      }
    }

    var marginLeft = margin.autoLeft ? 0 : margin.left;
    var marginRight = margin.autoRight ? 0 : margin.right;
    var shrink = !!opts.shrinkToFit;

    if (!isNum(contentWidth)) {
      if (shrink) {
        var available = cbWidth - padBorder - marginLeft - marginRight;
        var maxC = intrinsicContentWidth(node, 'max', env, style, font);
        var minContent = intrinsicContentWidth(node, 'min', env, style, font);
        contentWidth = clamp(available, minContent, maxC);
        /* shrink-to-fit 公式：min(max(min-content, available), max-content) */
        contentWidth = Math.min(Math.max(minContent, available), maxC);
        if (available < minContent) contentWidth = minContent;
      } else {
        contentWidth = cbWidth - padBorder - marginLeft - marginRight;
      }
    }
    contentWidth = clampWidthByMinMax(Math.max(0, contentWidth),
      style, font, env, padding, border);

    /* auto 邊距分配（區塊常流置中）；shrink/浮動/絕對時 auto = 0，
     * 除非呼叫端要求分配（opts.distributeAutoMargins）。 */
    var remaining = cbWidth - (contentWidth + padBorder + marginLeft + marginRight);
    if (!shrink || opts.distributeAutoMargins) {
      if (margin.autoLeft && margin.autoRight) {
        marginLeft = Math.max(0, remaining / 2);
        marginRight = Math.max(0, remaining - marginLeft);
      } else if (margin.autoLeft) {
        marginLeft = Math.max(0, remaining);
      } else if (margin.autoRight) {
        marginRight = Math.max(0, remaining);
      } else if (!shrink && remaining !== 0 &&
          !isNum(opts.forcedContentWidth)) {
        /* 過度約束：LTR 調整 margin-right，RTL 調整 margin-left */
        if (keyword(style, 'direction', 'ltr') === 'rtl') marginLeft += remaining;
        else marginRight += remaining;
      }
    }
    margin.left = marginLeft;
    margin.right = marginRight;
    return {
      contentWidth: contentWidth,
      margin: margin,
      padding: padding,
      border: border,
      borderBoxWidth: contentWidth + padBorder,
      outerWidth: contentWidth + padBorder + marginLeft + marginRight,
      cbWidth: cbWidth
    };
  }

  /* 垂直邊距與指定高度 */
  function computeVertical(node, style, font, env, opts) {
    opts = opts || {};
    var ctx = lengthCtx(env, font, env.cbWidth);
    var margin = resolveEdges(style, 'margin', ctx);
    var padding = resolveEdges(style, 'padding', ctx);
    var border = resolveEdges(style, 'border', ctx);
    var specified = null;
    if (isNum(opts.forcedContentHeight)) {
      specified = Math.max(0, opts.forcedContentHeight);
    } else {
      specified = specifiedContentHeight(node, style, font, env, padding, border);
      if (!isNum(specified)) {
        var hkw = lowerStr(trimStr(styleVal(style, 'height', 'auto')));
        if (hkw === 'max-content' || hkw === 'min-content' ||
            hkw === 'fit-content') {
          specified = null; /* 以內容高度近似 */
        }
      }
    }
    return {
      marginTop: margin.autoTop ? 0 : margin.top,
      marginBottom: margin.autoBottom ? 0 : margin.bottom,
      margin: margin,
      padding: padding,
      border: border,
      specifiedContentHeight: specified
    };
  }

  function collapseMargins() {
    var pos = 0;
    var neg = 0;
    for (var i = 0; i < arguments.length; i++) {
      var v = arguments[i];
      if (!isNum(v)) continue;
      if (v > pos) pos = v;
      if (v < neg) neg = v;
    }
    return pos + neg;
  }

  /* 元素頂邊距與第一個子元素摺疊後的生效值（遞迴） */
  function collapsedTopMargin(node, style, font, env, cbWidth) {
    var ctx = lengthCtx(env, font, cbWidth);
    var margin = resolveEdges(style, 'margin', ctx);
    var own = margin.autoTop ? 0 : margin.top;
    var display = displayOf(style, node);
    if (establishesBFC(style, display, node)) return own;
    if (display !== 'block' && display !== 'list-item') return own;
    if (keyword(style, 'clear', 'none') !== 'none') return own;
    var padding = resolveEdges(style, 'padding', ctx);
    var border = resolveEdges(style, 'border', ctx);
    if (padding.top > 0 || border.top > 0) return own;
    var specifiedW = specifiedContentWidth(node, style, font,
      shallowCopy(env), padding, border);
    var contentW = isNum(specifiedW) ? specifiedW :
      Math.max(0, cbWidth - (margin.autoLeft ? 0 : margin.left) -
        (margin.autoRight ? 0 : margin.right) -
        edgesHorizontal(padding) - edgesHorizontal(border));
    var innerEnv = childEnv(env, style, font);
    innerEnv.cbWidth = contentW;
    var groups = groupChildren(node, style, font, env);
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i];
      if (g.kind === 'float' || g.kind === 'absolute') continue;
      if (g.kind === 'inline') {
        if (inlineRunHasContent(g.nodes, style, font, innerEnv)) return own;
        continue;
      }
      /* 第一個區塊子元素 */
      if (keyword(g.style, 'clear', 'none') !== 'none') return own;
      return collapseMargins(own,
        collapsedTopMargin(g.node, g.style, g.font, g.env, contentW));
    }
    /* 無常流子內容：自身上下邊距可能自摺疊，頂值仍為 own */
    return own;
  }

  function inlineRunHasContent(nodes, style, font, env) {
    var ws = keyword(style, 'white-space', 'normal');
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (isText(node)) {
        var text = textOf(node);
        if (trimStr(text)) return true;
        if ((ws === 'pre' || ws === 'pre-wrap') && text) return true;
        continue;
      }
      if (!isElement(node)) continue;
      var cstyle = effectiveStyle(node, env.inherited);
      var display = displayOf(cstyle, node);
      if (display === 'none') continue;
      if (isOutOfFlow(cstyle)) continue;
      if (tagOf(node) === 'br' || isAtomicInlineNode(node, cstyle)) return true;
      var cfont = fontFromStyle(cstyle, env.parentFontSize, env);
      if (inlineRunHasContent(childrenWithPseudo(node), cstyle, cfont,
          childEnv(env, cstyle, cfont))) return true;
    }
    return false;
  }

  /* ---------------- 行內格式化 ---------------- */

  function floatIntrusion(floats, y, height, contentX, contentWidth) {
    var left = contentX;
    var right = contentX + contentWidth;
    var overlapping = [];
    for (var i = 0; i < floats.length; i++) {
      var f = floats[i];
      if (f.y + f.height <= y + EPS || f.y >= y + height - EPS) continue;
      if (f.x + f.width <= contentX + EPS || f.x >= contentX + contentWidth - EPS) {
        continue;
      }
      overlapping.push(f);
      if (f.side === 'left') left = Math.max(left, f.x + f.width);
      else right = Math.min(right, f.x);
    }
    return {
      left: left, right: right,
      width: Math.max(0, right - left),
      overlapping: overlapping
    };
  }
  function clearBottom(floats, clear) {
    var bottom = -Infinity;
    for (var i = 0; i < floats.length; i++) {
      var f = floats[i];
      if (clear === 'both' || clear === f.side) {
        bottom = Math.max(bottom, f.y + f.height);
      }
    }
    return bottom;
  }

  function layoutAtomicItem(item, env, availableWidth) {
    if (item.box) return item.box;
    var box = layoutElement(item.node, item.style, item.font, item.env || env, {
      originX: 0, originY: 0,
      cbWidth: availableWidth,
      cbHeight: env.cbHeight,
      shrinkToFit: true,
      atomicInline: true
    });
    item.box = box;
    item.outerWidth = box.margin.left + box.width + box.margin.right;
    item.outerHeight = box.margin.top + box.height + box.margin.bottom;
    item.width = item.outerWidth;
    return box;
  }

  /* 將過長單字依可用寬度切開（回傳 [前段, 後段]，可能前段為空） */
  function splitWordItem(item, maxWidth) {
    var text = item.text;
    var soft = text.indexOf('\u00ad');
    if (soft > 0) {
      var headText = text.slice(0, soft) + '-';
      if (measureText(headText, item.font) <= maxWidth) {
        var head = shallowCopy(item);
        head.text = headText;
        head.width = measureText(headText, item.font);
        var tail = shallowCopy(item);
        tail.text = text.slice(soft + 1);
        tail.width = measureText(tail.text, item.font);
        tail.spaceBeforeWidth = 0;
        tail.collapsibleSpace = false;
        return [head, tail];
      }
    }
    var points = codePointsOf(text);
    var acc = '';
    var accW = 0;
    for (var i = 0; i < points.length; i++) {
      var w = charWidth(points[i].ch, item.font) +
        (item.font.letterSpacing || 0);
      if (acc && accW + w > maxWidth) break;
      acc += points[i].ch;
      accW += w;
      if (accW >= maxWidth) { i++; break; }
    }
    if (!acc || acc === text) return [null, item];
    /* hyphens:auto 近似：在母音/子音邊界斷字並加連字號 */
    var hyphensMode = item.style ? keyword(item.style, 'hyphens', 'manual') : 'manual';
    if (hyphensMode === 'auto' && acc.length >= 3 &&
        text.length - acc.length >= 3 && /^[a-zA-Z]+$/.test(text)) {
      var vowels = 'aeiouAEIOU';
      var cut = acc.length;
      while (cut > 2 &&
          !(vowels.indexOf(text.charAt(cut - 1)) >= 0 &&
            vowels.indexOf(text.charAt(cut)) < 0)) {
        cut--;
      }
      if (cut > 2 && cut < text.length - 2) {
        acc = text.slice(0, cut);
      }
      var hyphenHead = shallowCopy(item);
      hyphenHead.text = acc + '-';
      hyphenHead.width = measureText(hyphenHead.text, item.font);
      var hyphenTail = shallowCopy(item);
      hyphenTail.text = text.slice(acc.length);
      hyphenTail.width = measureText(hyphenTail.text, item.font);
      hyphenTail.spaceBeforeWidth = 0;
      hyphenTail.collapsibleSpace = false;
      hyphenTail.breakBefore = true;
      return [hyphenHead, hyphenTail];
    }
    var headItem = shallowCopy(item);
    headItem.text = acc;
    headItem.width = measureText(acc, item.font);
    var tailItem = shallowCopy(item);
    tailItem.text = text.slice(acc.length);
    tailItem.width = measureText(tailItem.text, item.font);
    tailItem.spaceBeforeWidth = 0;
    tailItem.collapsibleSpace = false;
    tailItem.breakBefore = true;
    return [headItem, tailItem];
  }

  function formatInlineRun(nodes, containerBox, containerStyle, containerFont,
      env, opts) {
    opts = opts || {};
    var contentX = opts.contentX;
    var startY = opts.contentY;
    var contentWidth = opts.contentWidth;
    var items = collectInlineItems(nodes, containerStyle, containerFont, env);
    var result = { height: 0, lines: [], childBoxes: [], lastBaseline: 0 };
    var hasContent = false;
    var i;
    for (i = 0; i < items.length; i++) {
      var k = items[i].kind;
      if (k === 'word' || k === 'atomic' || k === 'br' ||
          (k === 'space' && items[i].preserveSpace)) hasContent = true;
    }
    if (!hasContent) {
      /* 仍須處理脫離常流項目（例如只有 float 的行內串） */
      for (i = 0; i < items.length; i++) {
        handleOutOfFlowItem(items[i], containerBox, env, contentX, startY, opts);
      }
      return result;
    }

    var wsMode = keyword(containerStyle, 'white-space', 'normal');
    var noWrap = wsMode === 'nowrap' || wsMode === 'pre';
    var overflowWrap = keyword(containerStyle, 'overflow-wrap',
      keyword(containerStyle, 'word-wrap', 'normal'));
    var wordBreak = keyword(containerStyle, 'word-break', 'normal');
    var breakLongWords = overflowWrap === 'break-word' ||
      overflowWrap === 'anywhere' || wordBreak === 'break-all';
    var textAlign = keyword(containerStyle, 'text-align', 'left');
    var textOverflow = keyword(containerStyle, 'text-overflow', 'clip');
    var containerOverflow = keyword(containerStyle, 'overflow-x',
      keyword(containerStyle, 'overflow', 'visible'));
    var lineClampRaw = styleVal(containerStyle, 'line-clamp',
      styleVal(containerStyle, '-webkit-line-clamp', null));
    var lineClamp = lineClampRaw != null ?
      parseInt(lineClampRaw, 10) : null;
    if (!isFinite(lineClamp) || lineClamp < 1) lineClamp = null;
    var direction = keyword(containerStyle, 'direction', 'ltr');
    var strutLineHeight = lineHeightOf(containerStyle, containerFont.fontSize);
    var textIndent = 0;
    var indentRaw = styleVal(containerStyle, 'text-indent', null);
    if (indentRaw != null) {
      var indentPx = parseLength(indentRaw,
        lengthCtx(env, containerFont, contentWidth));
      if (isNum(indentPx)) textIndent = indentPx;
    }
    var firstLineExtraIndent = (opts.firstLineIndent || 0) + textIndent;

    var y = startY;
    var idx = 0;
    var lineIndex = 0;
    var allEntries = [];
    var entrySeen = new Map();

    while (idx < items.length) {
      /* 跳過行首可摺疊空白（pre 保留空白不跳） */
      while (idx < items.length && items[idx].kind === 'space' &&
          items[idx].collapsible) idx++;
      if (idx >= items.length) break;

      var indent = lineIndex === 0 ? firstLineExtraIndent : 0;
      var intrusion = floatIntrusion(env.floats, y, strutLineHeight,
        contentX, contentWidth);
      var availWidth = intrusion.width - indent;
      var guard = 0;
      while (availWidth < 1 && intrusion.overlapping.length && guard < 50) {
        var nextY = Infinity;
        intrusion.overlapping.forEach(function (f) {
          if (f.y + f.height > y) nextY = Math.min(nextY, f.y + f.height);
        });
        if (!isFinite(nextY) || nextY <= y) break;
        y = nextY;
        intrusion = floatIntrusion(env.floats, y, strutLineHeight,
          contentX, contentWidth);
        availWidth = intrusion.width - indent;
        guard++;
      }
      if (availWidth < 1) availWidth = Math.max(1, contentWidth - indent);
      var lineLeft = intrusion.left + indent;

      /* ---- 貪婪收集一行項目 ---- */
      var lineItems = [];
      var lineWidth = 0;
      var endedByBr = false;
      var pendingOpen = [];
      while (idx < items.length) {
        var item = items[idx];
        if (item.kind === 'br') {
          idx++;
          endedByBr = true;
          break;
        }
        if (item.kind === 'float' || item.kind === 'absolute') {
          handleOutOfFlowItem(item, containerBox, env,
            lineLeft + lineWidth, y, opts);
          idx++;
          /* float 可能影響本行寬度：重新計算侵入 */
          if (item.kind === 'float') {
            intrusion = floatIntrusion(env.floats, y, strutLineHeight,
              contentX, contentWidth);
            availWidth = Math.max(1, intrusion.width - indent);
            lineLeft = intrusion.left + indent;
          }
          continue;
        }
        if (item.kind === 'wbr') { idx++; continue; }
        if (item.kind === 'open' || item.kind === 'close') {
          /* 邊界項目先暫存，確定後續內容在本行才計入寬度 */
          pendingOpen.push(item);
          idx++;
          continue;
        }
        var pendingWidth = pendingOpen.reduce(function (sum, p) {
          return sum + (p.width || 0);
        }, 0);
        var spaceBefore = 0;
        if (lineItems.length && item.spaceBeforeWidth) {
          spaceBefore = item.spaceBeforeWidth;
        }
        var itemWidth;
        if (item.kind === 'atomic') {
          layoutAtomicItem(item, env, contentWidth);
          itemWidth = item.outerWidth;
        } else if (item.kind === 'space') {
          itemWidth = item.width || 0;
          if (!lineItems.length && !item.preserveSpace) {
            pendingOpen = [];
            idx++;
            continue;
          }
        } else {
          itemWidth = item.width || 0;
        }
        var needed = pendingWidth + spaceBefore + itemWidth;
        var isTrailingSpace = item.kind === 'space' && item.preserveSpace;
        if (!noWrap && lineItems.length && lineWidth + needed > availWidth + EPS &&
            !isTrailingSpace) {
          break; /* 換行：pendingOpen 留給下一行 */
        }
        if (!noWrap && !lineItems.length && item.kind === 'word' &&
            needed > availWidth + EPS &&
            (breakLongWords || itemWidth > availWidth)) {
          var split = splitWordItem(item,
            Math.max(1, availWidth - pendingWidth));
          if (split[0]) {
            pendingOpen.forEach(function (p) { lineItems.push(p); });
            lineWidth += pendingWidth;
            pendingOpen = [];
            var headItem = split[0];
            headItem._spaceBeforeUsed = 0;
            lineItems.push(headItem);
            lineWidth += headItem.width;
            items[idx] = split[1];
            break;
          }
        }
        pendingOpen.forEach(function (p) { lineItems.push(p); });
        lineWidth += pendingWidth;
        pendingOpen = [];
        item._spaceBeforeUsed = spaceBefore;
        lineItems.push(item);
        lineWidth += spaceBefore + itemWidth;
        idx++;
        if (item.kind === 'space' && item.breakable && !noWrap &&
            lineWidth >= availWidth - EPS) {
          break;
        }
      }
      /* 行尾的 close 邊界併入本行，open 退回下一行 */
      var trailing = [];
      pendingOpen.forEach(function (p) {
        if (p.kind === 'close') trailing.push(p);
      });
      trailing.forEach(function (p) {
        lineItems.push(p);
        lineWidth += p.width || 0;
      });
      var leftoverOpen = pendingOpen.filter(function (p) {
        return p.kind === 'open';
      });
      if (leftoverOpen.length) {
        /* 把未用的 open 放回項目串開頭 */
        items.splice.apply(items, [idx, 0].concat(leftoverOpen));
      }
      pendingOpen = [];

      /* 修剪行尾可摺疊空白的寬度 */
      var trimmedWidth = lineWidth;
      for (var ti = lineItems.length - 1; ti >= 0; ti--) {
        var tItem = lineItems[ti];
        if (tItem.kind === 'space' && tItem.collapsible) {
          trimmedWidth -= tItem.width || 0;
        } else if (tItem.kind === 'close' || tItem.kind === 'open') {
          continue;
        } else break;
      }

      /* text-overflow: ellipsis / line-clamp 截斷 */
      var stopAfterLine = false;
      var wantsEllipsis = (textOverflow === 'ellipsis' &&
          containerOverflow !== 'visible' && trimmedWidth > availWidth + EPS) ||
        (lineClamp != null && lineIndex === lineClamp - 1 &&
          idx < items.length);
      if (wantsEllipsis && lineItems.length) {
        var ellipsisWidth = measureText('…', containerFont);
        var targetWidth = Math.max(0, availWidth - ellipsisWidth);
        var guardTrunc = 0;
        while (trimmedWidth > targetWidth + EPS && guardTrunc < 1000) {
          guardTrunc++;
          var lastContent = null;
          for (var lci = lineItems.length - 1; lci >= 0; lci--) {
            if (lineItems[lci].kind === 'word' ||
                lineItems[lci].kind === 'atomic' ||
                lineItems[lci].kind === 'space') {
              lastContent = lineItems[lci];
              break;
            }
          }
          if (!lastContent) break;
          var excess = trimmedWidth - targetWidth;
          if (lastContent.kind === 'word' &&
              lastContent.width > excess + EPS &&
              lastContent.text.length > 1) {
            var keepWidth = Math.max(0, lastContent.width - excess);
            var splitKeep = splitWordItem(lastContent, keepWidth);
            if (splitKeep[0]) {
              trimmedWidth -= lastContent.width - splitKeep[0].width;
              lineItems[lineItems.indexOf(lastContent)] = splitKeep[0];
              break;
            }
          }
          var removeWidth = (lastContent.kind === 'atomic' ?
            lastContent.outerWidth : lastContent.width || 0) +
            (lastContent._spaceBeforeUsed || 0);
          lineItems.splice(lineItems.indexOf(lastContent), 1);
          trimmedWidth -= removeWidth;
        }
        lineItems.push({
          kind: 'word', node: containerBox.node, text: '…',
          width: ellipsisWidth, style: containerStyle,
          font: containerFont, stack: [], _spaceBeforeUsed: 0,
          isEllipsis: true
        });
        trimmedWidth += ellipsisWidth;
        if (lineClamp != null && lineIndex === lineClamp - 1) {
          stopAfterLine = true;
        }
      }

      if (!lineItems.length && !endedByBr) {
        if (idx >= items.length) break;
        continue;
      }

      /* ---- 行高與基線 ---- */
      var maxAscent = baselineOffset(containerFont.fontSize, strutLineHeight);
      var maxDescent = strutLineHeight - maxAscent;
      var topBottomHeight = 0;
      lineItems.forEach(function (it) {
        var metrics = inlineItemMetrics(it, containerFont, containerStyle);
        it._ascent = metrics.ascent;
        it._descent = metrics.descent;
        it._alignKind = metrics.alignKind;
        if (metrics.alignKind === 'top' || metrics.alignKind === 'bottom') {
          topBottomHeight = Math.max(topBottomHeight,
            metrics.ascent + metrics.descent);
        } else {
          maxAscent = Math.max(maxAscent, metrics.ascent);
          maxDescent = Math.max(maxDescent, metrics.descent);
        }
      });
      var lineHeight = Math.max(maxAscent + maxDescent, topBottomHeight,
        strutLineHeight);
      if (topBottomHeight > maxAscent + maxDescent) {
        maxAscent += (lineHeight - (maxAscent + maxDescent)) / 2;
      }
      var baselineY = y + maxAscent;

      /* ---- 水平對齊 ---- */
      var extra = Math.max(0, availWidth - trimmedWidth);
      var isLastLine = idx >= items.length;
      var align = textAlign;
      if (align === 'start') align = direction === 'rtl' ? 'right' : 'left';
      if (align === 'end') align = direction === 'rtl' ? 'left' : 'right';
      if (align === 'justify' && (isLastLine || endedByBr)) {
        align = direction === 'rtl' ? 'right' : 'left';
      }
      var startOffset = 0;
      var justifyPerGap = 0;
      if (align === 'center') startOffset = extra / 2;
      else if (align === 'right') startOffset = extra;
      else if (align === 'justify' && extra > 0) {
        var gaps = 0;
        lineItems.forEach(function (it) {
          if (it._spaceBeforeUsed) gaps++;
          if (it.kind === 'space' && it.preserveSpace) gaps++;
        });
        if (gaps > 0) justifyPerGap = extra / gaps;
        else if (direction === 'rtl') startOffset = extra;
      }

      var line = {
        x: lineLeft + startOffset,
        y: y,
        width: trimmedWidth + (justifyPerGap ? extra : 0),
        height: lineHeight,
        baselineY: baselineY,
        availWidth: availWidth,
        leftInset: lineLeft - contentX,
        items: []
      };

      /* ---- 放置項目 ---- */
      var cursorX = lineLeft + startOffset;
      var orderedItems = direction === 'rtl' ?
        lineItems.slice().reverse() : lineItems;
      orderedItems.forEach(function (it) {
        if (direction !== 'rtl' && it._spaceBeforeUsed) {
          cursorX += it._spaceBeforeUsed + justifyPerGap;
        }
        placeInlineItem(it, cursorX, y, lineHeight, baselineY, line,
          containerBox, env, allEntries, entrySeen);
        var advance = 0;
        if (it.kind === 'atomic') advance = it.outerWidth;
        else if (it.kind === 'word' || it.kind === 'space' ||
            it.kind === 'open' || it.kind === 'close') {
          advance = it.width || 0;
          if (it.kind === 'space' && it.preserveSpace) advance += justifyPerGap;
        }
        cursorX += advance;
        if (direction === 'rtl' && it._spaceBeforeUsed) {
          cursorX += it._spaceBeforeUsed + justifyPerGap;
        }
      });

      /* 跨行行內元素：本行 fragment 先結案，下一行重新開始 */
      var lineEntries = [];
      var lineEntrySeen = new Set();
      lineItems.forEach(function (it) {
        (it.stack || []).forEach(function (entry) {
          if (!lineEntrySeen.has(entry)) {
            lineEntrySeen.add(entry);
            lineEntries.push(entry);
          }
        });
        if (it.entry && !lineEntrySeen.has(it.entry)) {
          lineEntrySeen.add(it.entry);
          lineEntries.push(it.entry);
        }
      });
      lineEntries.forEach(function (entry) {
        if (entry._lineStartX != null && entry._lineEndX != null) {
          finishEntryFragment(entry, entry._lineEndX, y, lineHeight,
            baselineY);
        } else if (entry._lineStartX != null) {
          entry._lineStartX = null;
        }
      });

      result.lines.push(line);
      y += lineHeight;
      if (stopAfterLine) break;
      lineIndex++;
      if (lineIndex > 100000) break; /* 安全閥 */
    }

    result.height = y - startY;
    if (result.lines.length) {
      var last = result.lines[result.lines.length - 1];
      result.lastBaseline = last.baselineY;
    }
    result.childBoxes = assembleInlineBoxes(allEntries, result);
    return result;
  }

  function inlineItemMetrics(item, containerFont, containerStyle) {
    if (item.kind === 'word' || item.kind === 'space') {
      var lh = lineHeightOf(item.style, item.font.fontSize);
      var ascent = baselineOffset(item.font.fontSize, lh);
      return { ascent: ascent, descent: lh - ascent, alignKind: 'baseline' };
    }
    if (item.kind === 'open' || item.kind === 'close') {
      var lh2 = lineHeightOf(item.style, item.font.fontSize);
      var a2 = baselineOffset(item.font.fontSize, lh2);
      return { ascent: a2, descent: lh2 - a2, alignKind: 'baseline' };
    }
    if (item.kind === 'atomic') {
      var box = item.box;
      var outerH = item.outerHeight;
      var va = item.verticalAlign || { kind: 'baseline', offset: 0 };
      var baselineFromTop = box.margin.top + box.baseline;
      switch (va.kind) {
        case 'top':
          return { ascent: outerH, descent: 0, alignKind: 'top' };
        case 'bottom':
          return { ascent: 0, descent: outerH, alignKind: 'bottom' };
        case 'middle': {
          var half = outerH / 2;
          var xHalf = containerFont.fontSize * 0.25;
          return {
            ascent: half + xHalf, descent: Math.max(0, half - xHalf),
            alignKind: 'middle'
          };
        }
        case 'text-top': {
          var aTop = containerFont.fontSize * 0.8;
          return {
            ascent: aTop, descent: Math.max(0, outerH - aTop),
            alignKind: 'text-top'
          };
        }
        case 'text-bottom': {
          var dBot = containerFont.fontSize * 0.2;
          return {
            ascent: Math.max(0, outerH - dBot), descent: dBot,
            alignKind: 'text-bottom'
          };
        }
        case 'super': {
          var raise = containerFont.fontSize * 0.35;
          return {
            ascent: baselineFromTop + raise,
            descent: Math.max(0, outerH - baselineFromTop - raise),
            alignKind: 'super'
          };
        }
        case 'sub': {
          var drop = containerFont.fontSize * 0.2;
          return {
            ascent: Math.max(0, baselineFromTop - drop),
            descent: outerH - baselineFromTop + drop,
            alignKind: 'sub'
          };
        }
        case 'length': {
          return {
            ascent: baselineFromTop + va.offset,
            descent: Math.max(0, outerH - baselineFromTop - va.offset),
            alignKind: 'length'
          };
        }
        default:
          return {
            ascent: baselineFromTop,
            descent: Math.max(0, outerH - baselineFromTop),
            alignKind: 'baseline'
          };
      }
    }
    return { ascent: 0, descent: 0, alignKind: 'baseline' };
  }

  function placeInlineItem(item, x, lineY, lineHeight, baselineY, line,
      containerBox, env, allEntries, entrySeen) {
    var stack = item.stack || [];
    stack.forEach(function (entry) {
      if (!entrySeen.has(entry)) {
        entrySeen.set(entry, true);
        allEntries.push(entry);
      }
      if (entry._lineStartX == null) entry._lineStartX = x;
    });
    if (item.kind === 'open') {
      if (!entrySeen.has(item.entry)) {
        entrySeen.set(item.entry, true);
        allEntries.push(item.entry);
      }
      item.entry._lineStartX = x;
      item.entry._lineY = lineY;
      item.entry._lineHeight = lineHeight;
      item.entry._baselineY = baselineY;
      return;
    }
    if (item.kind === 'close') {
      finishEntryFragment(item.entry, x + (item.width || 0), lineY,
        lineHeight, baselineY);
      return;
    }
    if (item.kind === 'word' || item.kind === 'space') {
      var lh = lineHeightOf(item.style, item.font.fontSize);
      var itemY = baselineY - baselineOffset(item.font.fontSize, lh);
      var lineItem = {
        node: item.node,
        text: item.text,
        x: x, y: itemY,
        width: item.width || 0,
        height: lh,
        baselineY: baselineY,
        font: item.font,
        color: styleVal(item.style, 'color', '#000000'),
        style: item.style,
        stack: stack
      };
      line.items.push(lineItem);
      item._placed = lineItem;
      stack.forEach(function (entry) {
        entry._lineEndX = x + (item.width || 0);
        entry._lineY = lineY;
        entry._lineHeight = lineHeight;
        entry._baselineY = baselineY;
      });
      return;
    }
    if (item.kind === 'atomic') {
      var box = item.box;
      var boxY;
      if (item._alignKind === 'top') boxY = lineY + box.margin.top;
      else if (item._alignKind === 'bottom') {
        boxY = lineY + lineHeight - item.outerHeight + box.margin.top;
      } else {
        boxY = baselineY - item._ascent + box.margin.top;
      }
      var boxX = x + box.margin.left;
      shiftSubtree(box, boxX - box.x, boxY - box.y, env);
      line.items.push({
        node: item.node,
        box: box,
        text: null,
        x: x, y: boxY - box.margin.top,
        width: item.outerWidth,
        height: item.outerHeight,
        baselineY: baselineY,
        font: item.font,
        color: styleVal(item.style, 'color', '#000000'),
        style: item.style,
        stack: stack
      });
      stack.forEach(function (entry) {
        entry._lineEndX = x + item.outerWidth;
        entry._lineY = lineY;
        entry._lineHeight = lineHeight;
        entry._baselineY = baselineY;
      });
    }
  }

  function finishEntryFragment(entry, endX, lineY, lineHeight, baselineY) {
    if (entry._lineStartX == null) return;
    var lh = lineHeightOf(entry.style, entry.font.fontSize);
    var fragY = baselineY - baselineOffset(entry.font.fontSize, lh);
    entry.fragments.push({
      x: entry._lineStartX,
      y: fragY,
      width: Math.max(0, endX - entry._lineStartX),
      height: lh,
      lineY: lineY,
      baselineY: baselineY
    });
    entry._lineStartX = null;
    entry._lineEndX = null;
  }

  /* 行結束時未關閉的行內元素也要產生 fragment：
   * 在 assemble 階段依 _lineStartX/_lineEndX 補上。 */
  function assembleInlineBoxes(entries, result) {
    var boxesByEntry = new Map();
    entries.forEach(function (entry) {
      if (entry._lineStartX != null && entry._lineEndX != null) {
        finishEntryFragment(entry, entry._lineEndX, entry._lineY || 0,
          entry._lineHeight || 0, entry._baselineY || 0);
      }
      var box = makeBox(entry.node, 'inline');
      box.margin = {
        top: entry.margin.top, right: entry.margin.right,
        bottom: entry.margin.bottom, left: entry.margin.left
      };
      box.padding = entry.padding;
      box.border = entry.border;
      box.fragments = entry.fragments;
      applyStyleToBox(box, entry.node, entry.style, entry.font, null);
      if (entry.fragments.length) {
        var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        entry.fragments.forEach(function (f) {
          minX = Math.min(minX, f.x);
          minY = Math.min(minY, f.y);
          maxX = Math.max(maxX, f.x + f.width);
          maxY = Math.max(maxY, f.y + f.height);
        });
        box.x = minX;
        box.y = minY;
        box.width = maxX - minX;
        box.height = maxY - minY;
        box.baseline = entry.fragments[0].baselineY - minY;
      }
      syncContentBox(box);
      /* content box 以第一個 fragment 內縮 padding/border 近似 */
      if (entry.fragments.length) {
        box.contentX = entry.fragments[0].x + entry.border.left + entry.padding.left;
        box.contentY = entry.fragments[0].y;
        box.contentWidth = Math.max(0, box.width -
          entry.border.left - entry.border.right -
          entry.padding.left - entry.padding.right);
        box.contentHeight = box.height;
      }
      entry.box = box;
      boxesByEntry.set(entry, box);
    });

    /* 文字盒子：同一行連續同節點單字合併 */
    var textBoxes = [];
    result.lines.forEach(function (line) {
      var current = null;
      line.items.forEach(function (li) {
        if (li.text != null && li.node && isText(li.node)) {
          if (current && current.node === li.node &&
              current._line === line &&
              Math.abs(current.x + current.width - li.x) < 40) {
            var gap = li.x - (current.x + current.width);
            if (gap > 0.5 && current.text &&
                current.text.charAt(current.text.length - 1) !== ' ') {
              current.text += ' ';
            }
            current.text += li.text;
            current.width = li.x + li.width - current.x;
            current.fragments[0].width = current.width;
            syncContentBox(current);
            li.box = current;
            return;
          }
          current = makeBox(li.node, 'text');
          current.text = li.text;
          current.x = li.x;
          current.y = li.y;
          current.width = li.width;
          current.height = li.height;
          current.font = li.font;
          current.color = li.color;
          current.computed = li.style;
          current.baseline = li.baselineY - li.y;
          current.fragments = [{
            x: li.x, y: li.y, width: li.width, height: li.height,
            baselineY: li.baselineY
          }];
          current.lines = [line];
          current._line = line;
          current._stack = li.stack;
          syncContentBox(current);
          li.box = current;
          textBoxes.push(current);
        } else {
          current = null;
        }
      });
    });

    /* 組裝父子關係：依 stack 巢狀，順序依首次出現 */
    var roots = [];
    var placed = new Set();
    function parentBoxFor(stack) {
      if (!stack || !stack.length) return null;
      return boxesByEntry.get(stack[stack.length - 1]) || null;
    }
    entries.forEach(function (entry) {
      var box = entry.box;
      /* entry 的父層由其 open 項目 stack 決定，記錄在 entry._parentEntry */
      var parent = entry._parentEntry ? boxesByEntry.get(entry._parentEntry) : null;
      if (parent && parent !== box) appendChildBox(parent, box);
      else roots.push(box);
      placed.add(box);
    });
    textBoxes.forEach(function (tb) {
      var parent = parentBoxFor(tb._stack);
      if (parent) appendChildBox(parent, tb);
      else roots.push(tb);
      delete tb._stack;
      delete tb._line;
    });
    result.lines.forEach(function (line) {
      line.items.forEach(function (li) {
        if (li.box && li.text == null) {
          var parent = parentBoxFor(li.stack);
          if (parent && !li.box.parent) appendChildBox(parent, li.box);
          else if (!li.box.parent) roots.push(li.box);
        }
        delete li.stack;
      });
    });
    roots.sort(function (a, b) { return a.id - b.id; });
    return roots;
  }

  /* 平移子樹，同時修正待處理絕對定位項目的靜態座標 */
  function shiftSubtree(box, dx, dy, env) {
    if (!box || (dx === 0 && dy === 0)) return;
    shiftBox(box, dx, dy);
    if (env && env.absQueue) {
      env.absQueue.forEach(function (entry) {
        if (entry.ownerBox && isBoxDescendant(entry.ownerBox, box)) {
          entry.staticX += dx;
          entry.staticY += dy;
        }
      });
    }
  }
  function isBoxDescendant(box, ancestor) {
    var cur = box;
    while (cur) {
      if (cur === ancestor) return true;
      cur = cur.parent;
    }
    return false;
  }

  /* ---------------- 脫離常流：float / absolute / fixed ---------------- */

  function handleOutOfFlowItem(item, containerBox, env, staticX, staticY, opts) {
    if (item.kind === 'float') {
      var side = keyword(item.style, 'float', 'left');
      var box = placeFloat(item.node, item.style, item.font, item.env || env,
        containerBox, staticY, side);
      appendChildBox(containerBox, box);
      return box;
    }
    if (item.kind === 'absolute') {
      return queueOrLayoutAbsolute(item.node, item.style, item.font,
        item.env || env, containerBox, staticX, staticY);
    }
    return null;
  }

  function placeFloat(node, style, font, env, containerBox, cursorY, side) {
    var cbWidth = containerBox.contentWidth;
    var horiz = computeHorizontal(node, style, font, env, {
      availableWidth: cbWidth, shrinkToFit: true
    });
    /* 先在原點試排取得高度（float 是 BFC，內部浮動不外溢；
     * 絕對定位子孫的佇列項目以 ownerBox 標記，平移時一併修正） */
    var queueMark = env.absQueue ? env.absQueue.length : 0;
    var box = layoutElement(node, style, font, env, {
      originX: 0, originY: 0,
      cbWidth: cbWidth, cbHeight: env.cbHeight,
      shrinkToFit: true,
      horizontal: horiz,
      isFloat: true
    });
    var outerW = box.margin.left + box.width + box.margin.right;
    var outerH = box.margin.top + box.height + box.margin.bottom;
    var contentX = containerBox.contentX;
    var contentRight = contentX + cbWidth;
    var y = Math.max(cursorY, containerBox.contentY);
    var clear = keyword(style, 'clear', 'none');
    if (clear !== 'none') {
      var cb = clearBottom(env.floats, clear);
      if (isFinite(cb)) y = Math.max(y, cb);
    }
    /* float 頂邊不得高於先前 float 的頂邊（近似規則） */
    env.floats.forEach(function (f) {
      if (f.y > y && f.y < cursorY) y = f.y;
    });
    var x = contentX;
    for (var iter = 0; iter < 100; iter++) {
      var leftBound = contentX;
      var rightBound = contentRight;
      var overlapping = [];
      env.floats.forEach(function (f) {
        if (f.y + f.height <= y + EPS || f.y >= y + outerH - EPS) return;
        if (f.x + f.width <= contentX + EPS || f.x >= contentRight - EPS) return;
        overlapping.push(f);
        if (f.side === 'left') leftBound = Math.max(leftBound, f.x + f.width);
        else rightBound = Math.min(rightBound, f.x);
      });
      if (outerW <= rightBound - leftBound + EPS || !overlapping.length) {
        x = side === 'left' ? leftBound : rightBound - outerW;
        break;
      }
      var nextY = Infinity;
      overlapping.forEach(function (f) {
        if (f.y + f.height > y) nextY = Math.min(nextY, f.y + f.height);
      });
      if (!isFinite(nextY) || nextY <= y) {
        x = side === 'left' ? leftBound : rightBound - outerW;
        break;
      }
      y = nextY;
    }
    var targetX = x + box.margin.left;
    var targetY = y + box.margin.top;
    shiftSubtree(box, targetX - box.x, targetY - box.y, env);
    box._layoutX = box.x;
    box._layoutY = box.y;
    env.floats.push({
      side: side, x: x, y: y, width: outerW, height: outerH, box: box
    });
    void queueMark;
    return box;
  }

  function queueOrLayoutAbsolute(node, style, font, env, parentBox,
      staticX, staticY) {
    var position = keyword(style, 'position', 'static');
    if (position === 'fixed') {
      var cbRect = {
        x: 0, y: env.scrollY || 0,
        width: env.viewportWidth, height: env.viewportHeight || 768
      };
      var fixedBox = layoutAbsoluteBox(node, style, font, env, cbRect, null,
        staticX, staticY);
      fixedBox._fixedPlaced = true;
      appendChildBox(parentBox, fixedBox);
      return fixedBox;
    }
    var entry = {
      node: node, style: style, font: font, env: env,
      parentBox: parentBox, staticX: staticX, staticY: staticY,
      ownerBox: parentBox
    };
    env.absQueue.push(entry);
    return null;
  }

  function processAbsQueue(queue, cbBox, cbRect, env) {
    var entries = queue.splice(0, queue.length);
    entries.forEach(function (entry) {
      var box = layoutAbsoluteBox(entry.node, entry.style, entry.font,
        entry.env, cbRect, cbBox, entry.staticX, entry.staticY);
      appendChildBox(entry.parentBox, box);
    });
  }

  function offsetValue(style, prop, font, env, percentBase) {
    var raw = styleVal(style, prop, null);
    if (raw == null || isAutoLength(raw)) return null;
    var px = parseLength(raw, lengthCtx(env, font, percentBase));
    return isNum(px) ? px : null;
  }

  function layoutAbsoluteBox(node, style, font, env, cbRect, cbBox,
      staticX, staticY) {
    var left = offsetValue(style, 'left', font, env, cbRect.width);
    var right = offsetValue(style, 'right', font, env, cbRect.width);
    var top = offsetValue(style, 'top', font, env, cbRect.height);
    var bottom = offsetValue(style, 'bottom', font, env, cbRect.height);
    /* 邏輯屬性近似 */
    if (left == null) left = offsetValue(style, 'inset-inline-start', font, env, cbRect.width);
    if (right == null) right = offsetValue(style, 'inset-inline-end', font, env, cbRect.width);
    if (top == null) top = offsetValue(style, 'inset-block-start', font, env, cbRect.height);
    if (bottom == null) bottom = offsetValue(style, 'inset-block-end', font, env, cbRect.height);
    var inset = expandBoxShorthand(style.inset);
    if (inset) {
      if (top == null) top = parseLength(inset[0], lengthCtx(env, font, cbRect.height));
      if (right == null) right = parseLength(inset[1], lengthCtx(env, font, cbRect.width));
      if (bottom == null) bottom = parseLength(inset[2], lengthCtx(env, font, cbRect.height));
      if (left == null) left = parseLength(inset[3], lengthCtx(env, font, cbRect.width));
    }

    var ctx = lengthCtx(env, font, cbRect.width);
    var margin = resolveEdges(style, 'margin', ctx);
    var padding = resolveEdges(style, 'padding', ctx);
    var border = resolveEdges(style, 'border', ctx);
    var padBorderW = edgesHorizontal(padding) + edgesHorizontal(border);
    var padBorderH = edgesVertical(padding) + edgesVertical(border);

    var specifiedW = specifiedContentWidth(node, style, font,
      shallowCopy(env), padding, border);
    var contentWidth;
    var marginLeft = margin.autoLeft ? 0 : margin.left;
    var marginRight = margin.autoRight ? 0 : margin.right;
    if (isNum(specifiedW)) {
      contentWidth = specifiedW;
    } else if (left != null && right != null) {
      contentWidth = Math.max(0, cbRect.width - left - right -
        marginLeft - marginRight - padBorderW);
    } else if (isReplaced(node, style)) {
      contentWidth = replacedNaturalSize(node, style, font, env).width;
    } else {
      var avail = cbRect.width - (left || 0) - (right || 0) -
        marginLeft - marginRight - padBorderW;
      var maxC = intrinsicContentWidth(node, 'max', env, style, font);
      var minC = intrinsicContentWidth(node, 'min', env, style, font);
      contentWidth = Math.min(Math.max(minC, avail), maxC);
      if (avail < minC) contentWidth = minC;
    }
    contentWidth = clampWidthByMinMax(Math.max(0, contentWidth),
      style, font, env, padding, border);
    /* left+right+width 皆指定時 auto 邊距分配（置中） */
    if (left != null && right != null && isNum(specifiedW)) {
      var remaining = cbRect.width - left - right -
        (contentWidth + padBorderW) - marginLeft - marginRight;
      if (margin.autoLeft && margin.autoRight) {
        marginLeft = Math.max(0, remaining / 2);
        marginRight = Math.max(0, remaining - marginLeft);
      } else if (margin.autoLeft) marginLeft = Math.max(0, remaining);
      else if (margin.autoRight) marginRight = Math.max(0, remaining);
    }
    margin.left = marginLeft;
    margin.right = marginRight;

    var borderBoxWidth = contentWidth + padBorderW;
    var x;
    if (left != null) x = cbRect.x + left + marginLeft;
    else if (right != null) {
      x = cbRect.x + cbRect.width - right - marginRight - borderBoxWidth;
    } else x = staticX + marginLeft;

    var forcedHeight = null;
    var specifiedH = specifiedContentHeight(node, style, font, env, padding, border);
    if (!isNum(specifiedH) && top != null && bottom != null) {
      var marginTop0 = margin.autoTop ? 0 : margin.top;
      var marginBottom0 = margin.autoBottom ? 0 : margin.bottom;
      forcedHeight = Math.max(0, cbRect.height - top - bottom -
        marginTop0 - marginBottom0 - padBorderH);
    }
    var provisionalY = top != null ? cbRect.y + top +
      (margin.autoTop ? 0 : margin.top) : 0;
    var absEnv = shallowCopy(env);
    absEnv.cbWidth = cbRect.width;
    absEnv.cbHeight = cbRect.height;
    var box = layoutElement(node, style, font, absEnv, {
      originX: x - marginLeft,
      originY: provisionalY,
      cbWidth: cbRect.width,
      cbHeight: cbRect.height,
      shrinkToFit: true,
      forcedContentWidth: contentWidth,
      forcedContentHeight: forcedHeight,
      horizontal: {
        contentWidth: contentWidth, margin: margin,
        padding: padding, border: border,
        borderBoxWidth: borderBoxWidth,
        outerWidth: borderBoxWidth + marginLeft + marginRight,
        cbWidth: cbRect.width
      },
      isAbsolute: true
    });
    box.containingBlock = cbBox;
    if (top == null && bottom != null) {
      var marginBottom = box.margin.bottom;
      var targetY = cbRect.y + cbRect.height - bottom - marginBottom - box.height;
      shiftSubtree(box, 0, targetY - box.y, env);
    } else if (top == null && bottom == null) {
      shiftSubtree(box, 0, staticY + box.margin.top - box.y, env);
    }
    /* top+bottom+height 指定時 auto 垂直邊距置中 */
    if (top != null && bottom != null && isNum(specifiedH) &&
        (margin.autoTop || margin.autoBottom)) {
      var remY = cbRect.height - top - bottom - box.height -
        box.margin.top - box.margin.bottom;
      if (remY > 0) shiftSubtree(box, 0, remY / 2, env);
    }
    box._layoutX = box.x;
    box._layoutY = box.y;
    return box;
  }

  /* 相對定位偏移（不影響常流位置） */
  function applyRelativeOffset(box, style, font, env, cbWidth, cbHeight) {
    var position = keyword(style, 'position', 'static');
    if (position !== 'relative' && position !== 'sticky') return;
    var left = offsetValue(style, 'left', font, env, cbWidth);
    var right = offsetValue(style, 'right', font, env, cbWidth);
    var top = offsetValue(style, 'top', font, env,
      isNum(cbHeight) ? cbHeight : null);
    var bottom = offsetValue(style, 'bottom', font, env,
      isNum(cbHeight) ? cbHeight : null);
    var dx = 0;
    var dy = 0;
    if (left != null) dx = left;
    else if (right != null) dx = -right;
    if (position === 'relative') {
      if (top != null) dy = top;
      else if (bottom != null) dy = -bottom;
    } else {
      box.stickyTop = top;
      box.stickyBottom = bottom;
    }
    box._layoutX = box.x;
    box._layoutY = box.y;
    if (dx || dy) shiftBox(box, dx, dy);
  }

  /* ---------------- 清單標記 ---------------- */

  function parseListStyle(style) {
    var type = keyword(style, 'list-style-type', '');
    var position = keyword(style, 'list-style-position', '');
    var image = styleVal(style, 'list-style-image', null);
    var shorthand = styleVal(style, 'list-style', null);
    if (shorthand && (!type || !position)) {
      var parts = splitValueList(shorthand);
      parts.forEach(function (p) {
        var lp = lowerStr(p);
        if (lp === 'inside' || lp === 'outside') {
          if (!position) position = lp;
        } else if (/^url\(/.test(lp)) {
          if (!image) image = p;
        } else if (!type) type = lp;
      });
    }
    return {
      type: type || 'disc',
      position: position || 'outside',
      image: image
    };
  }

  function listCounterFor(node) {
    var valueAttr = attrNum(node, 'value');
    if (valueAttr != null) return Math.round(valueAttr);
    var parent = node.parentNode;
    if (!parent) return 1;
    var siblings = childNodesOf(parent).filter(function (c) {
      return isElement(c) && tagOf(c) === 'li';
    });
    var index = siblings.indexOf(node);
    if (index < 0) return 1;
    var start = attrNum(parent, 'start');
    var reversed = hasAttr(parent, 'reversed');
    if (reversed) {
      var startVal = start != null ? Math.round(start) : siblings.length;
      var counter = startVal;
      for (var i = 0; i < index; i++) {
        var v = attrNum(siblings[i], 'value');
        if (v != null) counter = Math.round(v);
        counter--;
      }
      return counter;
    }
    var current = start != null ? Math.round(start) : 1;
    for (var j = 0; j < index; j++) {
      var val = attrNum(siblings[j], 'value');
      if (val != null) current = Math.round(val);
      current++;
    }
    return current;
  }

  function markerTextFor(node, style, counter) {
    var ls = parseListStyle(style);
    var type = ls.type;
    /* type 屬性（ol type="a" / ul type="square"）呈現提示 */
    var parent = node.parentNode;
    var typeAttr = attrOf(node, 'type') ||
      (parent ? attrOf(parent, 'type') : null);
    if (typeAttr && !style['list-style-type'] && !style['list-style']) {
      var map = {
        '1': 'decimal', a: 'lower-alpha', A: 'upper-alpha',
        i: 'lower-roman', I: 'upper-roman',
        disc: 'disc', circle: 'circle', square: 'square'
      };
      if (map[typeAttr]) type = map[typeAttr];
    }
    if (ls.image && lowerStr(trimStr(ls.image)) !== 'none') {
      return { text: '🖼', type: type, position: ls.position, image: ls.image };
    }
    var text;
    switch (type) {
      case 'none': text = ''; break;
      case 'disc': text = '•'; break;
      case 'circle': text = '◦'; break;
      case 'square': text = '▪'; break;
      case 'disclosure-closed': text = '▸'; break;
      case 'disclosure-open': text = '▾'; break;
      case 'decimal': case 'decimal-leading-zero':
      case 'lower-alpha': case 'upper-alpha':
      case 'lower-latin': case 'upper-latin':
      case 'lower-roman': case 'upper-roman':
      case 'lower-greek': case 'cjk-ideographic':
      case 'trad-chinese-informal': case 'hiragana': case 'katakana':
        text = formatCounter(counter, type) + '.';
        break;
      default:
        if (/^["']/.test(type)) {
          text = type.replace(/^["']|["']$/g, '');
        } else {
          text = formatCounter(counter, type);
          if (/^[0-9a-zA-Z]+$/.test(text)) text += '.';
        }
    }
    /* ::marker content 覆寫 */
    if (node._pseudoMarker && typeof node._pseudoMarker === 'object') {
      var pm = node._pseudoMarker._computed || node._pseudoMarker;
      if (pm.content != null) {
        var parsed = parseContentValue(pm.content, node, counter);
        if (parsed != null) text = parsed;
      }
    }
    return { text: text, type: type, position: ls.position, image: ls.image };
  }

  function parseContainIntrinsicSize(style, font, env) {
    var widthRaw = styleVal(style, 'contain-intrinsic-width', null);
    var heightRaw = styleVal(style, 'contain-intrinsic-height', null);
    var sizeRaw = styleVal(style, 'contain-intrinsic-size', null);
    if (sizeRaw != null && (widthRaw == null || heightRaw == null)) {
      var parts = splitValueList(sizeRaw).filter(function (p) {
        return lowerStr(p) !== 'auto';
      });
      if (widthRaw == null && parts.length) widthRaw = parts[0];
      if (heightRaw == null && parts.length > 1) heightRaw = parts[1];
      if (heightRaw == null && parts.length === 1) heightRaw = parts[0];
    }
    if (widthRaw == null && heightRaw == null) return null;
    function sizeVal(raw) {
      if (raw == null) return null;
      var parts2 = splitValueList(raw).filter(function (p) {
        return lowerStr(p) !== 'auto';
      });
      if (!parts2.length) return null;
      var px = parseLength(parts2[parts2.length - 1],
        lengthCtx(env, font, env.cbWidth));
      return isNum(px) ? Math.max(0, px) : null;
    }
    return { width: sizeVal(widthRaw), height: sizeVal(heightRaw) };
  }

  /* ---------------- 元素排版分派 ---------------- */

  function layoutElement(node, style, font, env, opts) {
    opts = opts || {};
    var display = displayOf(style, node);
    var tag = tagOf(node);
    if (display === 'none') {
      var hidden = makeBox(node, 'block');
      applyStyleToBox(hidden, node, style, font, env);
      hidden.display = 'none';
      hidden.width = 0;
      hidden.height = 0;
      return hidden;
    }
    if (display === 'table' || display === 'inline-table' ||
        (tag === 'table' && display !== 'block')) {
      return layoutTable(node, style, font, env, opts);
    }
    if (display === 'flex' || display === 'inline-flex') {
      return layoutFlex(node, style, font, env, opts);
    }
    if (display === 'grid' || display === 'inline-grid') {
      return layoutGrid(node, style, font, env, opts);
    }
    if (isReplaced(node, style)) {
      return layoutReplaced(node, style, font, env, opts);
    }
    var contentVisibility = keyword(style, 'content-visibility', 'visible');
    if (contentVisibility === 'hidden' || contentVisibility === 'auto') {
      var intrinsicSize = parseContainIntrinsicSize(style, font, env);
      if (contentVisibility === 'hidden' || intrinsicSize) {
        var placeholderOpts = shallowCopy(opts);
        placeholderOpts.skipChildren = true;
        if (intrinsicSize && intrinsicSize.width != null &&
            !isNum(placeholderOpts.forcedContentWidth)) {
          placeholderOpts.forcedContentWidth = intrinsicSize.width;
        }
        if (intrinsicSize && intrinsicSize.height != null &&
            !isNum(placeholderOpts.forcedContentHeight)) {
          placeholderOpts.forcedContentHeight = intrinsicSize.height;
        }
        var placeholder = layoutBlockContainer(node, style, font, env,
          placeholderOpts);
        placeholder.contentVisibility = contentVisibility;
        return placeholder;
      }
    }
    return layoutBlockContainer(node, style, font, env, opts);
  }

  /* 共用開場：建立盒子、解析邊距與寬度、準備子環境 */
  function beginBox(node, style, font, env, opts, type) {
    var horiz = opts.horizontal || computeHorizontal(node, style, font, env, {
      availableWidth: opts.cbWidth,
      shrinkToFit: !!opts.shrinkToFit,
      forcedContentWidth: opts.forcedContentWidth,
      distributeAutoMargins: opts.distributeAutoMargins
    });
    var vert = computeVertical(node, style, font, env, opts);
    var box = makeBox(node, type);
    applyStyleToBox(box, node, style, font, env);
    box.margin = {
      top: vert.marginTop, right: horiz.margin.right,
      bottom: vert.marginBottom, left: horiz.margin.left,
      autoTop: vert.margin.autoTop, autoBottom: vert.margin.autoBottom,
      autoLeft: horiz.margin.autoLeft, autoRight: horiz.margin.autoRight
    };
    box.padding = horiz.padding;
    box.border = horiz.border;
    box.x = (opts.originX || 0) + horiz.margin.left;
    box.y = opts.originY || 0;
    box.width = horiz.borderBoxWidth;
    box.height = 0;
    syncContentBox(box);
    box.contentWidth = horiz.contentWidth;
    box._layoutX = box.x;
    box._layoutY = box.y;

    var position = keyword(style, 'position', 'static');
    var isPositioned = position === 'relative' || position === 'absolute' ||
      position === 'fixed' || position === 'sticky' ||
      (style.transform && lowerStr(style.transform) !== 'none');
    var innerEnv = childEnv(env, style, font);
    innerEnv.cbWidth = horiz.contentWidth;
    innerEnv.cbHeight = isNum(vert.specifiedContentHeight) ?
      vert.specifiedContentHeight :
      (isNum(opts.forcedContentHeight) ? opts.forcedContentHeight : null);
    innerEnv.floats = (box.isBFC || opts.isRoot || opts.isFlexItem ||
      opts.isGridItem || opts.atomicInline || opts.isFloat ||
      opts.isAbsolute || opts.isTableCell) ? [] : env.floats;
    innerEnv.absQueue = isPositioned ? [] : env.absQueue;
    innerEnv.currentBox = box;
    if (isPositioned) innerEnv.positionedBox = box;
    innerEnv.depth = (env.depth || 0) + 1;
    return {
      box: box, horiz: horiz, vert: vert,
      innerEnv: innerEnv, isPositioned: isPositioned
    };
  }

  /* 共用收尾：高度、基線、標記、絕對子孫、相對偏移、裁切 */
  function finishBox(ctx, node, style, font, env, opts, contentHeightAuto,
      baselineFromContentTop) {
    var box = ctx.box;
    var vert = ctx.vert;
    var contentHeight;
    if (isNum(opts.forcedContentHeight)) {
      contentHeight = Math.max(0, opts.forcedContentHeight);
    } else if (isNum(vert.specifiedContentHeight)) {
      contentHeight = vert.specifiedContentHeight;
    } else {
      contentHeight = Math.max(0, contentHeightAuto || 0);
      var ratio = parseAspectRatio(style, node);
      if (ratio && style['aspect-ratio']) {
        var padBorderH = edgesVertical(box.padding) + edgesVertical(box.border);
        if (keyword(style, 'box-sizing', 'content-box') === 'border-box') {
          contentHeight = Math.max(0, box.width / ratio - padBorderH);
        } else {
          contentHeight = box.contentWidth / ratio;
        }
      }
    }
    var containValue = keyword(style, 'contain', 'none');
    if ((containValue.indexOf('size') >= 0 || containValue === 'strict') &&
        !isNum(vert.specifiedContentHeight) &&
        !isNum(opts.forcedContentHeight)) {
      contentHeight = 0;
    }
    contentHeight = clampHeightByMinMax(contentHeight, style, font, env,
      box.padding, box.border);
    box.height = contentHeight + edgesVertical(box.padding) +
      edgesVertical(box.border);
    syncContentBox(box);
    box.contentHeight = contentHeight;

    if (isNum(baselineFromContentTop)) {
      box.baseline = box.border.top + box.padding.top + baselineFromContentTop;
    } else if (box.lines && box.lines.length) {
      box.baseline = box.lines[box.lines.length - 1].baselineY - box.y;
    } else {
      box.baseline = box.height;
    }
    if (box.overflowY !== 'visible' && box.overflowY !== 'clip' &&
        !opts.atomicInline) {
      /* 溢出非 visible 的盒子基線為底邊距邊（inline-block 規則） */
    }
    if (opts.atomicInline && box.overflowY !== 'visible') {
      box.baseline = box.height + box.margin.bottom;
    }

    if (box.type === 'list-item' || displayOf(style, node) === 'list-item') {
      attachMarker(box, node, style, font, opts);
    }
    if (ctx.isPositioned && ctx.innerEnv.absQueue.length) {
      var cbRect = {
        x: box.x + box.border.left,
        y: box.y + box.border.top,
        width: box.width - box.border.left - box.border.right,
        height: box.height - box.border.top - box.border.bottom
      };
      processAbsQueue(ctx.innerEnv.absQueue, box, cbRect, ctx.innerEnv);
    }
    finalizeOverflow(box);
    applyRelativeOffset(box, style, font, env,
      isNum(opts.cbWidth) ? opts.cbWidth : env.cbWidth, env.cbHeight);
    return box;
  }

  function attachMarker(box, node, style, font, opts) {
    var counter = isNum(opts.listCounter) ? opts.listCounter :
      listCounterFor(node);
    var info = markerTextFor(node, style, counter);
    if (!info.text) { box.marker = null; return; }
    var markerFont = font;
    var markerColor = styleVal(style, 'color', '#000000');
    if (node._pseudoMarker && typeof node._pseudoMarker === 'object') {
      var pm = node._pseudoMarker._computed || node._pseudoMarker;
      var merged = shallowCopy(style);
      for (var k in pm) if (hasOwn(pm, k)) merged[k] = pm[k];
      markerFont = fontFromStyle(merged, font.fontSize, {});
      markerColor = styleVal(merged, 'color', markerColor);
    }
    var w = measureText(info.text, markerFont);
    var baselineY = box._firstLineBaseline != null ?
      box._firstLineBaseline : box.contentY + font.fontSize * 0.8;
    var x;
    if (info.position === 'inside') x = box.contentX;
    else x = box.contentX - w - font.fontSize * 0.35;
    box.marker = {
      text: info.text,
      x: x,
      y: baselineY - markerFont.fontSize * 0.8,
      width: w,
      height: markerFont.fontSize,
      baselineY: baselineY,
      font: markerFont,
      color: markerColor,
      position: info.position,
      counter: counter,
      type: info.type
    };
  }

  /* ---------------- 取代元素排版 ---------------- */

  function layoutReplaced(node, style, font, env, opts) {
    var tag = tagOf(node);
    var nat = replacedNaturalSize(node, style, font, env);
    var vert0 = computeVertical(node, style, font, env, opts);
    var ctx0 = lengthCtx(env, font, opts.cbWidth);
    var padding0 = resolveEdges(style, 'padding', ctx0);
    var border0 = resolveEdges(style, 'border', ctx0);
    var specifiedH = specifiedContentHeight(node, style, font, env,
      padding0, border0);
    var specifiedW = specifiedContentWidth(node, style, font, env,
      padding0, border0);
    var localOpts = shallowCopy(opts);
    if (!isNum(localOpts.forcedContentWidth) && !isNum(specifiedW) &&
        isNum(specifiedH) && nat.ratio) {
      localOpts.forcedContentWidth = specifiedH * nat.ratio;
    }
    var ctx = beginBox(node, style, font, env, localOpts, 'replaced');
    var box = ctx.box;
    box.naturalWidth = nat.width;
    box.naturalHeight = nat.height;
    box.objectFit = keyword(style, 'object-fit', 'fill');
    box.objectPosition = styleVal(style, 'object-position', '50% 50%');
    var contentHeight;
    if (isNum(opts.forcedContentHeight)) {
      contentHeight = opts.forcedContentHeight;
    } else if (isNum(specifiedH)) {
      contentHeight = specifiedH;
    } else if (nat.ratio && (isNum(specifiedW) ||
        Math.abs(box.contentWidth - nat.width) > EPS)) {
      contentHeight = box.contentWidth / nat.ratio;
    } else {
      contentHeight = nat.height;
    }
    if (tag === 'hr') contentHeight = isNum(specifiedH) ? specifiedH : 0;
    /* 子內容（video fallback 等）不排版；svg 內部由繪圖團隊處理 */
    var baseline;
    if (tag === 'input') {
      var type = lowerStr(attrOf(node, 'type') || 'text');
      if (type === 'checkbox' || type === 'radio' || type === 'range' ||
          type === 'color') {
        baseline = contentHeight + edgesVertical(box.padding) +
          edgesVertical(box.border);
      } else {
        baseline = box.padding.top + box.border.top +
          lineHeightOf(style, font.fontSize) * 0.8;
      }
    } else if (tag === 'select' || tag === 'textarea') {
      baseline = box.padding.top + box.border.top +
        lineHeightOf(style, font.fontSize) * 0.8;
    } else {
      baseline = contentHeight + edgesVertical(box.padding) +
        edgesVertical(box.border);
    }
    box._effTopMargin = box.margin.top;
    box._effBottomMargin = box.margin.bottom;
    return finishBox(ctx, node, style, font, env, opts, contentHeight,
      baseline - box.border.top - box.padding.top);
  }

  /* ---------------- 區塊容器排版 ---------------- */

  function layoutBlockContainer(node, style, font, env, opts) {
    var display = displayOf(style, node);
    var type = display === 'list-item' ? 'list-item' : 'block';
    var ctx = beginBox(node, style, font, env, opts, type);
    var box = ctx.box;
    var innerEnv = ctx.innerEnv;
    var contentX = box.contentX;
    var contentY = box.contentY;
    var contentWidth = box.contentWidth;
    var definiteHeight = isNum(ctx.vert.specifiedContentHeight) ?
      ctx.vert.specifiedContentHeight :
      (isNum(opts.forcedContentHeight) ? opts.forcedContentHeight : null);

    var groups;
    if (opts.skipChildren) {
      groups = [];
    } else if (tagOf(node) === 'button' &&
        !childNodesOf(node).some(function (c) {
          return isElement(c) || trimStr(textOf(c));
        })) {
      var labelNode = {
        nodeType: 3, nodeValue: buttonLabel(node),
        textContent: buttonLabel(node), childNodes: [], parentNode: node
      };
      groups = [{ kind: 'inline', nodes: [labelNode] }];
    } else {
      groups = groupChildren(node, style, font, env);
    }
    var hasBlockGroups = groups.some(function (g) { return g.kind === 'block'; });

    /* margin 摺疊穿透條件 */
    var collapseThroughTop = !box.isBFC && box.padding.top === 0 &&
      box.border.top === 0 && !opts.isFlexItem && !opts.isGridItem &&
      !opts.atomicInline && !opts.isFloat && !opts.isAbsolute;
    var collapseThroughBottom = collapseThroughTop &&
      !isNum(definiteHeight) &&
      keyword(style, 'min-height', 'auto') === 'auto';

    box._effTopMargin = isNum(opts.effTopMargin) ? opts.effTopMargin :
      collapsedTopMargin(node, style, font, env,
        isNum(opts.cbWidth) ? opts.cbWidth : env.cbWidth);

    /* 清單標記 inside 時第一行縮排 */
    var firstLineIndent = 0;
    if (type === 'list-item') {
      var ls = parseListStyle(style);
      if (ls.position === 'inside') {
        var counter0 = isNum(opts.listCounter) ? opts.listCounter :
          listCounterFor(node);
        var info0 = markerTextFor(node, style, counter0);
        if (info0.text) {
          firstLineIndent = measureText(info0.text, font) + font.fontSize * 0.35;
        }
      }
    }

    var cursorY = contentY;
    var prevBottomMargin = null;
    var firstInFlow = true;
    var lastBaseline = null;
    var sawInFlowContent = false;

    for (var gi = 0; gi < groups.length; gi++) {
      var group = groups[gi];
      if (group.kind === 'float') {
        var floatEnv = shallowCopy(group.env);
        floatEnv.floats = innerEnv.floats;
        floatEnv.absQueue = innerEnv.absQueue;
        floatEnv.currentBox = box;
        var floatBox = placeFloat(group.node, group.style, group.font,
          floatEnv, box,
          cursorY + (prevBottomMargin || 0),
          keyword(group.style, 'float', 'left'));
        appendChildBox(box, floatBox);
        continue;
      }
      if (group.kind === 'absolute') {
        var absMargin = resolveEdges(group.style, 'margin',
          lengthCtx(env, group.font, contentWidth));
        var absGroupEnv = shallowCopy(group.env);
        absGroupEnv.absQueue = innerEnv.absQueue;
        absGroupEnv.floats = innerEnv.floats;
        absGroupEnv.currentBox = box;
        queueOrLayoutAbsolute(group.node, group.style, group.font,
          absGroupEnv, box,
          contentX,
          cursorY + (prevBottomMargin || 0) +
            (absMargin.autoTop ? 0 : absMargin.top));
        continue;
      }
      if (group.kind === 'inline') {
        var runEnv = shallowCopy(innerEnv);
        runEnv.cbWidth = contentWidth;
        runEnv.cbHeight = definiteHeight;
        runEnv.currentBox = box;
        var run = formatInlineRun(group.nodes, box, style, font, runEnv, {
          contentX: contentX,
          contentY: cursorY + (prevBottomMargin || 0),
          contentWidth: contentWidth,
          firstLineIndent: firstInFlow ? firstLineIndent : 0
        });
        if (!run.lines.length) continue; /* 空白串不影響摺疊 */
        var runTop = cursorY + (prevBottomMargin || 0);
        if (hasBlockGroups) {
          var anon = makeBox(null, 'anonymous');
          anon.anonymous = true;
          anon.display = 'block';
          anon.x = contentX;
          anon.y = runTop;
          anon.width = contentWidth;
          anon.height = run.height;
          anon.lines = run.lines;
          anon.font = font;
          anon.color = styleVal(style, 'color', '#000000');
          anon.computed = style;
          anon.baseline = run.lines.length ?
            run.lines[run.lines.length - 1].baselineY - runTop : run.height;
          syncContentBox(anon);
          run.childBoxes.forEach(function (cb) { appendChildBox(anon, cb); });
          appendChildBox(box, anon);
          finalizeOverflow(anon);
        } else {
          box.lines = run.lines;
          run.childBoxes.forEach(function (cb) { appendChildBox(box, cb); });
        }
        if (box._firstLineBaseline == null && run.lines.length) {
          box._firstLineBaseline = run.lines[0].baselineY;
        }
        lastBaseline = run.lastBaseline;
        cursorY = runTop + run.height;
        prevBottomMargin = 0;
        firstInFlow = false;
        sawInFlowContent = true;
        continue;
      }
      /* 區塊層級子元素 */
      var childStyle = group.style;
      var childEffTop = collapsedTopMargin(group.node, childStyle,
        group.font, group.env, contentWidth);
      var gap;
      if (firstInFlow) {
        gap = collapseThroughTop ? 0 : childEffTop;
      } else {
        gap = collapseMargins(prevBottomMargin || 0, childEffTop);
      }
      var childY = cursorY + gap;
      var clear = keyword(childStyle, 'clear', 'none');
      if (clear !== 'none') {
        var clearY = clearBottom(innerEnv.floats, clear);
        if (isFinite(clearY) && clearY > childY) {
          childY = clearY;
          gap = childY - cursorY;
        }
      }
      var childEnv = shallowCopy(group.env);
      childEnv.floats = innerEnv.floats;
      childEnv.absQueue = innerEnv.absQueue;
      childEnv.cbWidth = contentWidth;
      childEnv.cbHeight = definiteHeight;
      childEnv.currentBox = box;
      var childBox = layoutElement(group.node, childStyle, group.font,
        childEnv, {
          originX: contentX,
          originY: childY,
          cbWidth: contentWidth,
          cbHeight: definiteHeight,
          effTopMargin: childEffTop
        });
      appendChildBox(box, childBox);
      if (childBox._selfCollapsed) {
        prevBottomMargin = collapseMargins(prevBottomMargin || 0,
          childBox.margin.top, childBox.margin.bottom);
        /* cursorY 不前進：空盒子邊距與前後摺疊 */
        if (firstInFlow && collapseThroughTop) {
          /* 穿透至父層 */
        }
        sawInFlowContent = true;
        continue;
      }
      cursorY = (childBox._layoutY != null ? childBox._layoutY : childBox.y) +
        childBox.height;
      prevBottomMargin = childBox._effBottomMargin != null ?
        childBox._effBottomMargin : childBox.margin.bottom;
      if (childBox.baseline != null) {
        lastBaseline = (childBox._layoutY != null ?
          childBox._layoutY : childBox.y) + childBox.baseline;
      }
      if (box._firstLineBaseline == null && childBox._firstLineBaseline != null) {
        box._firstLineBaseline = childBox._firstLineBaseline;
      }
      firstInFlow = false;
      sawInFlowContent = true;
    }

    var contentBottom = cursorY;
    if (prevBottomMargin != null && !collapseThroughBottom) {
      contentBottom = cursorY + prevBottomMargin;
    }
    if (box.isBFC || opts.isRoot) {
      innerEnv.floats.forEach(function (f) {
        contentBottom = Math.max(contentBottom, f.y + f.height);
      });
    }
    var contentHeightAuto = Math.max(0, contentBottom - contentY);

    /* 生效底邊距 */
    if (collapseThroughBottom && prevBottomMargin != null) {
      box._effBottomMargin = collapseMargins(box.margin.bottom,
        prevBottomMargin);
    } else {
      box._effBottomMargin = box.margin.bottom;
    }
    /* 空區塊自摺疊 */
    box._selfCollapsed = !sawInFlowContent && contentHeightAuto === 0 &&
      !isNum(definiteHeight) && box.padding.top === 0 &&
      box.padding.bottom === 0 && box.border.top === 0 &&
      box.border.bottom === 0 && !box.isBFC &&
      keyword(style, 'min-height', 'auto') === 'auto';
    if (box._selfCollapsed) {
      box._effTopMargin = collapseMargins(box.margin.top, box.margin.bottom);
      box._effBottomMargin = box._effTopMargin;
    }

    var baselineFromContent = lastBaseline != null ?
      lastBaseline - contentY : null;
    return finishBox(ctx, node, style, font, env, opts, contentHeightAuto,
      baselineFromContent);
  }

  /* ---------------- Flexbox ---------------- */

  function parseFlexShorthand(style) {
    var grow = styleVal(style, 'flex-grow', null);
    var shrink = styleVal(style, 'flex-shrink', null);
    var basis = styleVal(style, 'flex-basis', null);
    if (grow == null || shrink == null || basis == null) {
      var raw = styleVal(style, 'flex', null);
      if (raw != null) {
        var s = lowerStr(trimStr(raw));
        if (s === 'none') { grow = grow == null ? 0 : grow; shrink = shrink == null ? 0 : shrink; basis = basis == null ? 'auto' : basis; }
        else if (s === 'auto') { grow = grow == null ? 1 : grow; shrink = shrink == null ? 1 : shrink; basis = basis == null ? 'auto' : basis; }
        else if (s === 'initial') { grow = grow == null ? 0 : grow; shrink = shrink == null ? 1 : shrink; basis = basis == null ? 'auto' : basis; }
        else {
          var parts = splitValueList(raw);
          var nums = [];
          var basisPart = null;
          parts.forEach(function (p) {
            if (/^[+-]?[0-9]*\.?[0-9]+$/.test(p)) nums.push(parseFloat(p));
            else basisPart = p;
          });
          if (grow == null) grow = nums.length ? nums[0] : 1;
          if (shrink == null) shrink = nums.length > 1 ? nums[1] : 1;
          if (basis == null) basis = basisPart || '0%';
        }
      }
    }
    return {
      grow: grow == null ? 0 : Math.max(0, parseFloat(grow) || 0),
      shrink: shrink == null ? 1 : Math.max(0, parseFloat(shrink) || 0),
      basis: basis == null ? 'auto' : basis
    };
  }

  function parseGap(style, font, env, percentBase) {
    var rowGapRaw = styleVal(style, 'row-gap', null);
    var colGapRaw = styleVal(style, 'column-gap', null);
    var gapRaw = styleVal(style, 'gap', null);
    if (gapRaw != null && (rowGapRaw == null || colGapRaw == null)) {
      var parts = splitValueList(gapRaw);
      if (rowGapRaw == null) rowGapRaw = parts[0];
      if (colGapRaw == null) colGapRaw = parts.length > 1 ? parts[1] : parts[0];
    }
    function gapVal(raw) {
      if (raw == null || lowerStr(trimStr(raw)) === 'normal') return 0;
      var px = parseLength(raw, lengthCtx(env, font, percentBase));
      return isNum(px) ? Math.max(0, px) : 0;
    }
    return { row: gapVal(rowGapRaw), column: gapVal(colGapRaw) };
  }

  function flexItemsOf(node, style, font, env) {
    var items = [];
    var absItems = [];
    var groups = groupChildren(node, style, font, env);
    var anonIndex = 0;
    groups.forEach(function (g) {
      if (g.kind === 'absolute') { absItems.push(g); return; }
      if (g.kind === 'float') {
        /* flex 容器內 float 不生效，成為 flex 項目 */
        items.push({ node: g.node, style: g.style, font: g.font, env: g.env });
        return;
      }
      if (g.kind === 'inline') {
        if (!inlineRunHasContent(g.nodes, style, font, env)) return;
        var anonNode = {
          nodeType: 1, tagName: 'div', localName: 'div',
          attributes: {}, childNodes: g.nodes, parentNode: node,
          _computed: { display: 'block' }, _isAnonymousFlexItem: true,
          getAttribute: function () { return null; }
        };
        g.nodes.forEach(function (n) {
          if (!n.parentNode) n.parentNode = anonNode;
        });
        var astyle = effectiveStyle(anonNode, style);
        items.push({
          node: anonNode, style: astyle, font: font,
          env: childEnv(env, astyle, font), anonymous: true,
          order: 0, index: anonIndex++
        });
        return;
      }
      items.push({ node: g.node, style: g.style, font: g.font, env: g.env });
    });
    items.forEach(function (item, i) {
      var orderRaw = parseInt(styleVal(item.style, 'order', '0'), 10);
      item.order = isFinite(orderRaw) ? orderRaw : 0;
      item.index = i;
      item.flex = parseFlexShorthand(item.style);
    });
    items.sort(function (a, b) {
      if (a.order !== b.order) return a.order - b.order;
      return a.index - b.index;
    });
    return { items: items, absItems: absItems };
  }

  function flexIntrinsicWidth(node, style, font, env, mode) {
    var direction = keyword(style, 'flex-direction', 'row');
    var isRow = direction === 'row' || direction === 'row-reverse';
    var gap = parseGap(style, font, env, env.cbWidth);
    var collected = flexItemsOf(node, style, font, env);
    var widths = collected.items.map(function (item) {
      var ctx = lengthCtx(env, item.font, env.cbWidth);
      var margin = resolveEdges(item.style, 'margin', ctx);
      var padding = resolveEdges(item.style, 'padding', ctx);
      var border = resolveEdges(item.style, 'border', ctx);
      var extra = edgesHorizontal(margin) + edgesHorizontal(padding) +
        edgesHorizontal(border);
      var basis = item.flex.basis;
      var basisPx = null;
      if (basis && lowerStr(trimStr(basis)) !== 'auto' &&
          lowerStr(trimStr(basis)) !== 'content') {
        basisPx = parseLength(basis, lengthCtx(env, item.font, env.cbWidth));
        if (isNum(basisPx) &&
            keyword(item.style, 'box-sizing', 'content-box') === 'border-box') {
          basisPx -= edgesHorizontal(padding) + edgesHorizontal(border);
        }
      }
      var specified = specifiedContentWidth(item.node, item.style, item.font,
        env, padding, border);
      var content;
      if (isNum(basisPx)) content = Math.max(0, basisPx);
      else if (isNum(specified)) content = specified;
      else content = intrinsicContentWidth(item.node, mode, item.env,
        item.style, item.font);
      content = clampWidthByMinMax(content, item.style, item.font, env,
        padding, border);
      return content + extra;
    });
    if (!widths.length) return 0;
    if (isRow) {
      if (mode === 'min' &&
          keyword(style, 'flex-wrap', 'nowrap') !== 'nowrap') {
        return Math.max.apply(null, widths);
      }
      return widths.reduce(function (a, b) { return a + b; }, 0) +
        gap.column * (widths.length - 1);
    }
    return Math.max.apply(null, widths);
  }

  /* 彈性長度解析（CSS Flexbox §9.7 迭代凍結演算法）
   * items 已有 baseSize / minMain / maxMain / grow / shrink（content box） */
  function resolveFlexibleLengths(lineItems, availableMain, gapTotal) {
    var totalBase = lineItems.reduce(function (s, it) {
      return s + it.outerBase;
    }, 0) + gapTotal;
    var freeSpace = availableMain - totalBase;
    lineItems.forEach(function (it) {
      it.mainSize = it.baseSize;
      it.frozen = false;
      if (freeSpace > 0 && it.flex.grow === 0) it.frozen = true;
      if (freeSpace < 0 && it.flex.shrink === 0) it.frozen = true;
      if (freeSpace > 0 && it.baseSize >= it.maxMain) {
        it.mainSize = it.maxMain;
        it.frozen = true;
      }
      if (freeSpace < 0 && it.baseSize <= it.minMain) {
        it.mainSize = it.minMain;
        it.frozen = true;
      }
    });
    for (var iter = 0; iter < 50; iter++) {
      var unfrozen = lineItems.filter(function (it) { return !it.frozen; });
      if (!unfrozen.length) break;
      var usedSpace = gapTotal;
      lineItems.forEach(function (it) {
        usedSpace += (it.frozen ? it.mainSize : it.baseSize) + it.mainExtra;
      });
      var remaining = availableMain - usedSpace;
      var totalGrow = unfrozen.reduce(function (s, it) {
        return s + it.flex.grow;
      }, 0);
      var totalShrinkScaled = unfrozen.reduce(function (s, it) {
        return s + it.flex.shrink * it.baseSize;
      }, 0);
      var totalViolation = 0;
      unfrozen.forEach(function (it) {
        var target = it.baseSize;
        if (remaining > 0 && totalGrow > 0) {
          var growShare = totalGrow < 1 ? remaining * totalGrow : remaining;
          target = it.baseSize + growShare * (it.flex.grow / totalGrow);
        } else if (remaining < 0 && totalShrinkScaled > 0) {
          target = it.baseSize + remaining *
            (it.flex.shrink * it.baseSize / totalShrinkScaled);
        }
        var clamped = clamp(target, it.minMain, it.maxMain);
        it._target = clamped;
        totalViolation += clamped - target;
      });
      if (Math.abs(totalViolation) < EPS) {
        unfrozen.forEach(function (it) {
          it.mainSize = it._target;
          it.frozen = true;
        });
        break;
      }
      unfrozen.forEach(function (it) {
        var rawTarget = it._target;
        if ((totalViolation > 0 && rawTarget <= it.minMain + EPS) ||
            (totalViolation < 0 && rawTarget >= it.maxMain - EPS)) {
          it.mainSize = rawTarget;
          it.frozen = true;
        }
      });
    }
    lineItems.forEach(function (it) {
      it.mainSize = clamp(it.mainSize, it.minMain, it.maxMain);
    });
  }

  function layoutFlex(node, style, font, env, opts) {
    var ctx = beginBox(node, style, font, env, opts, 'flex');
    var box = ctx.box;
    var innerEnv = ctx.innerEnv;
    var direction = keyword(style, 'flex-direction', 'row');
    var isRow = direction === 'row' || direction === 'row-reverse';
    var mainReverse = direction === 'row-reverse' ||
      direction === 'column-reverse';
    var wrapMode = keyword(style, 'flex-wrap', 'nowrap');
    var wrap = wrapMode === 'wrap' || wrapMode === 'wrap-reverse';
    var wrapReverse = wrapMode === 'wrap-reverse';
    var justify = keyword(style, 'justify-content', 'flex-start');
    var alignItems = keyword(style, 'align-items', 'stretch');
    var alignContent = keyword(style, 'align-content', 'normal');
    var gap = parseGap(style, font, env, box.contentWidth);
    var mainGap = isRow ? gap.column : gap.row;
    var crossGap = isRow ? gap.row : gap.column;
    var definiteHeight = isNum(ctx.vert.specifiedContentHeight) ?
      ctx.vert.specifiedContentHeight :
      (isNum(opts.forcedContentHeight) ? opts.forcedContentHeight : null);
    var containerMain = isRow ? box.contentWidth : definiteHeight;
    var containerCross = isRow ? definiteHeight : box.contentWidth;

    var collected = flexItemsOf(node, style, font, env);
    var items = collected.items;

    /* ---- 項目基本尺寸 ---- */
    items.forEach(function (item) {
      var ectx = lengthCtx(env, item.font, box.contentWidth);
      item.margin = resolveEdges(item.style, 'margin', ectx);
      item.padding = resolveEdges(item.style, 'padding', ectx);
      item.border = resolveEdges(item.style, 'border', ectx);
      item.alignSelf = keyword(item.style, 'align-self', 'auto');
      if (item.alignSelf === 'auto') item.alignSelf = alignItems;
      var padBorderW = edgesHorizontal(item.padding) + edgesHorizontal(item.border);
      var padBorderH = edgesVertical(item.padding) + edgesVertical(item.border);
      item.padBorderW = padBorderW;
      item.padBorderH = padBorderH;
      var itemEnv = shallowCopy(item.env);
      itemEnv.floats = [];
      itemEnv.absQueue = innerEnv.absQueue;
      itemEnv.cbWidth = box.contentWidth;
      itemEnv.cbHeight = definiteHeight;
      itemEnv.currentBox = box;
      item.layoutEnv = itemEnv;

      if (isRow) {
        item.mainExtra = padBorderW +
          (item.margin.autoLeft ? 0 : item.margin.left) +
          (item.margin.autoRight ? 0 : item.margin.right);
        item.baseSize = flexBaseSize(item, box.contentWidth, env, true);
        item.minMain = flexMinMain(item, env, true, item.baseSize);
        item.maxMain = flexMaxMain(item, env, true, box.contentWidth);
      } else {
        item.mainExtra = padBorderH +
          (item.margin.autoTop ? 0 : item.margin.top) +
          (item.margin.autoBottom ? 0 : item.margin.bottom);
      }
      item.outerBase = 0;
    });

    if (!isRow) {
      /* column：先決定寬度（交叉軸）並試排取得高度（主軸基本尺寸） */
      items.forEach(function (item) {
        var marginL = item.margin.autoLeft ? 0 : item.margin.left;
        var marginR = item.margin.autoRight ? 0 : item.margin.right;
        var specifiedW = specifiedContentWidth(item.node, item.style,
          item.font, item.layoutEnv, item.padding, item.border);
        var forcedW = null;
        if (item.alignSelf === 'stretch' && !isNum(specifiedW) &&
            !item.margin.autoLeft && !item.margin.autoRight) {
          forcedW = Math.max(0, box.contentWidth - marginL - marginR -
            item.padBorderW);
          forcedW = clampWidthByMinMax(forcedW, item.style, item.font,
            item.layoutEnv, item.padding, item.border);
        }
        item.box = layoutElement(item.node, item.style, item.font,
          item.layoutEnv, {
            originX: 0, originY: 0,
            cbWidth: box.contentWidth, cbHeight: definiteHeight,
            shrinkToFit: true, forcedContentWidth: forcedW,
            isFlexItem: true
          });
        item.crossSize = item.box.width;
        item.outerCross = marginL + item.box.width + marginR;
        var basisH = flexBaseSize(item, definiteHeight, env, false);
        item.baseSize = isNum(basisH) ? basisH : item.box.contentHeight;
        item.minMain = flexMinMain(item, env, false, item.baseSize);
        item.maxMain = flexMaxMain(item, env, false, definiteHeight);
        item.outerBase = item.baseSize + item.mainExtra;
      });
    } else {
      items.forEach(function (item) {
        item.outerBase = item.baseSize + item.mainExtra;
      });
    }

    /* ---- 分行 ---- */
    var lines = [];
    var currentLine = [];
    var currentMain = 0;
    var canWrap = wrap && isNum(containerMain);
    items.forEach(function (item) {
      var hypothetical = clamp(item.baseSize, item.minMain, item.maxMain) +
        item.mainExtra;
      var needed = currentLine.length ? mainGap + hypothetical : hypothetical;
      if (canWrap && currentLine.length &&
          currentMain + needed > containerMain + EPS) {
        lines.push(currentLine);
        currentLine = [item];
        currentMain = hypothetical;
      } else {
        currentLine.push(item);
        currentMain += needed;
      }
    });
    if (currentLine.length || !lines.length) lines.push(currentLine);

    /* ---- 每行解析彈性長度並排版項目 ---- */
    var lineInfos = [];
    lines.forEach(function (lineItems) {
      var gapTotal = mainGap * Math.max(0, lineItems.length - 1);
      if (isNum(containerMain)) {
        resolveFlexibleLengths(lineItems, containerMain, gapTotal);
      } else {
        lineItems.forEach(function (it) {
          it.mainSize = clamp(it.baseSize, it.minMain, it.maxMain);
        });
      }
      if (isRow) {
        lineItems.forEach(function (item) {
          var margin = shallowCopy(item.margin);
          margin.left = item.margin.autoLeft ? 0 : item.margin.left;
          margin.right = item.margin.autoRight ? 0 : item.margin.right;
          item.box = layoutElement(item.node, item.style, item.font,
            item.layoutEnv, {
              originX: 0, originY: 0,
              cbWidth: box.contentWidth, cbHeight: definiteHeight,
              shrinkToFit: true,
              forcedContentWidth: item.mainSize,
              isFlexItem: true,
              horizontal: {
                contentWidth: item.mainSize, margin: margin,
                padding: item.padding, border: item.border,
                borderBoxWidth: item.mainSize + item.padBorderW,
                outerWidth: item.mainSize + item.mainExtra,
                cbWidth: box.contentWidth
              }
            });
          item.crossSize = item.box.height;
          item.outerCross = (item.margin.autoTop ? 0 : item.margin.top) +
            item.box.height + (item.margin.autoBottom ? 0 : item.margin.bottom);
        });
      } else {
        lineItems.forEach(function (item) {
          if (Math.abs(item.box.contentHeight - item.mainSize) > EPS) {
            item.box.height = item.mainSize + item.padBorderH;
            syncContentBox(item.box);
            item.box.contentHeight = item.mainSize;
            finalizeOverflow(item.box);
          }
        });
      }
      /* 行交叉尺寸 */
      var lineCross = 0;
      var maxBaseline = 0;
      var maxBelowBaseline = 0;
      lineItems.forEach(function (item) {
        if (isRow && item.alignSelf === 'baseline') {
          var bl = (item.margin.autoTop ? 0 : item.margin.top) +
            item.box.baseline;
          maxBaseline = Math.max(maxBaseline, bl);
          maxBelowBaseline = Math.max(maxBelowBaseline, item.outerCross - bl);
        } else {
          lineCross = Math.max(lineCross, item.outerCross);
        }
      });
      if (maxBaseline || maxBelowBaseline) {
        lineCross = Math.max(lineCross, maxBaseline + maxBelowBaseline);
      }
      if (!isRow) {
        /* column 的「行」交叉尺寸 = 項目最大外寬 */
        lineCross = lineItems.reduce(function (m, it) {
          return Math.max(m, it.outerCross);
        }, 0);
      }
      var mainUsed = gapTotal + lineItems.reduce(function (s, it) {
        return s + it.mainSize + it.mainExtra;
      }, 0);
      lineInfos.push({
        items: lineItems, crossSize: lineCross,
        mainUsed: mainUsed, maxBaseline: maxBaseline
      });
    });

    /* ---- 容器交叉尺寸與 align-content ---- */
    var totalCross = lineInfos.reduce(function (s, l) {
      return s + l.crossSize;
    }, 0) + crossGap * Math.max(0, lineInfos.length - 1);
    var contentCrossSize;
    if (isRow) {
      contentCrossSize = isNum(definiteHeight) ? definiteHeight : totalCross;
    } else {
      contentCrossSize = box.contentWidth;
    }
    var crossFree = contentCrossSize - totalCross;
    var crossStart = 0;
    var crossBetween = crossGap;
    if (crossFree > 0 && lineInfos.length > 1) {
      switch (alignContent) {
        case 'flex-end': case 'end': crossStart = crossFree; break;
        case 'center': crossStart = crossFree / 2; break;
        case 'space-between':
          crossBetween = crossGap + crossFree / (lineInfos.length - 1);
          break;
        case 'space-around': {
          var around = crossFree / lineInfos.length;
          crossStart = around / 2;
          crossBetween = crossGap + around;
          break;
        }
        case 'space-evenly': {
          var evenly = crossFree / (lineInfos.length + 1);
          crossStart = evenly;
          crossBetween = crossGap + evenly;
          break;
        }
        case 'stretch': case 'normal': default: {
          var growEach = crossFree / lineInfos.length;
          lineInfos.forEach(function (l) { l.crossSize += growEach; });
          break;
        }
      }
    } else if (crossFree > 0 && lineInfos.length === 1 && isRow &&
        isNum(definiteHeight)) {
      /* 單行時行交叉尺寸 = 容器交叉尺寸（align-items 在其中對齊） */
      lineInfos[0].crossSize = contentCrossSize;
    }

    /* ---- 放置項目 ---- */
    var crossPos = crossStart;
    var orderedLines = wrapReverse ? lineInfos.slice().reverse() : lineInfos;
    var contentHeightAuto;
    if (isRow) {
      contentHeightAuto = isNum(definiteHeight) ? definiteHeight : totalCross;
    } else {
      var mainTotal = lineInfos.reduce(function (m, l) {
        return Math.max(m, l.mainUsed);
      }, 0);
      contentHeightAuto = isNum(definiteHeight) ? definiteHeight : mainTotal;
    }
    var mainContainerSize = isRow ? box.contentWidth : contentHeightAuto;

    orderedLines.forEach(function (line) {
      var lineItems = line.items;
      var gapTotal = mainGap * Math.max(0, lineItems.length - 1);
      var freeMain = mainContainerSize - line.mainUsed;
      /* auto 主軸邊距優先吸收剩餘空間 */
      var autoMarginCount = 0;
      lineItems.forEach(function (item) {
        if (isRow) {
          if (item.margin.autoLeft) autoMarginCount++;
          if (item.margin.autoRight) autoMarginCount++;
        } else {
          if (item.margin.autoTop) autoMarginCount++;
          if (item.margin.autoBottom) autoMarginCount++;
        }
      });
      var autoMarginSize = 0;
      if (freeMain > 0 && autoMarginCount > 0) {
        autoMarginSize = freeMain / autoMarginCount;
        freeMain = 0;
      }
      var mainStart = 0;
      var mainBetween = mainGap;
      if (freeMain > 0 && lineItems.length) {
        switch (justify) {
          case 'flex-end': case 'end': case 'right':
            mainStart = freeMain; break;
          case 'center': mainStart = freeMain / 2; break;
          case 'space-between':
            if (lineItems.length > 1) {
              mainBetween = mainGap + freeMain / (lineItems.length - 1);
            }
            break;
          case 'space-around': {
            var around2 = freeMain / lineItems.length;
            mainStart = around2 / 2;
            mainBetween = mainGap + around2;
            break;
          }
          case 'space-evenly': {
            var evenly2 = freeMain / (lineItems.length + 1);
            mainStart = evenly2;
            mainBetween = mainGap + evenly2;
            break;
          }
          default: break;
        }
      } else if (freeMain < 0) {
        if (justify === 'center') mainStart = freeMain / 2;
        else if (justify === 'flex-end' || justify === 'end') {
          mainStart = freeMain;
        }
      }
      var mainPos = mainStart;
      lineItems.forEach(function (item) {
        var marginMainStart = isRow ?
          (item.margin.autoLeft ? autoMarginSize : item.margin.left) :
          (item.margin.autoTop ? autoMarginSize : item.margin.top);
        var marginMainEnd = isRow ?
          (item.margin.autoRight ? autoMarginSize : item.margin.right) :
          (item.margin.autoBottom ? autoMarginSize : item.margin.bottom);
        var marginCrossStart = isRow ?
          (item.margin.autoTop ? 0 : item.margin.top) :
          (item.margin.autoLeft ? 0 : item.margin.left);
        var marginCrossEnd = isRow ?
          (item.margin.autoBottom ? 0 : item.margin.bottom) :
          (item.margin.autoRight ? 0 : item.margin.right);
        var outerMain = marginMainStart + item.mainSize + item.padBorderW *
          (isRow ? 1 : 0) + (isRow ? 0 : item.padBorderH) + marginMainEnd;
        if (!isRow) outerMain = marginMainStart + item.box.height + marginMainEnd;
        else outerMain = marginMainStart + item.box.width + marginMainEnd;

        /* 交叉軸位置 */
        var crossOffset = 0;
        var crossAvail = line.crossSize;
        var outerCross = marginCrossStart +
          (isRow ? item.box.height : item.box.width) + marginCrossEnd;
        var crossAutoStart = isRow ? item.margin.autoTop : item.margin.autoLeft;
        var crossAutoEnd = isRow ? item.margin.autoBottom : item.margin.autoRight;
        if (crossAutoStart || crossAutoEnd) {
          var crossFreeItem = Math.max(0, crossAvail - outerCross);
          if (crossAutoStart && crossAutoEnd) crossOffset = crossFreeItem / 2;
          else if (crossAutoStart) crossOffset = crossFreeItem;
        } else if (item.alignSelf === 'stretch') {
          var specifiedCross = isRow ?
            specifiedContentHeight(item.node, item.style, item.font,
              item.layoutEnv, item.padding, item.border) :
            specifiedContentWidth(item.node, item.style, item.font,
              item.layoutEnv, item.padding, item.border);
          if (!isNum(specifiedCross)) {
            if (isRow) {
              var targetH = Math.max(0, crossAvail - marginCrossStart -
                marginCrossEnd);
              targetH = clampHeightByMinMax(targetH - item.padBorderH,
                item.style, item.font, item.layoutEnv, item.padding,
                item.border) + item.padBorderH;
              if (Math.abs(item.box.height - targetH) > EPS) {
                item.box.height = targetH;
                syncContentBox(item.box);
                finalizeOverflow(item.box);
              }
            }
            crossOffset = 0;
          }
        } else if (item.alignSelf === 'flex-end' || item.alignSelf === 'end' ||
            item.alignSelf === 'self-end') {
          crossOffset = crossAvail - outerCross;
        } else if (item.alignSelf === 'center') {
          crossOffset = (crossAvail - outerCross) / 2;
        } else if (item.alignSelf === 'baseline' && isRow) {
          var bl2 = marginCrossStart + item.box.baseline;
          crossOffset = line.maxBaseline - bl2;
        } else {
          crossOffset = 0;
        }

        var mainCoord = mainPos + marginMainStart;
        var crossCoord = crossPos + crossOffset + marginCrossStart;
        var targetX, targetY;
        if (isRow) {
          targetX = box.contentX + (mainReverse ?
            mainContainerSize - (mainPos + outerMain) + marginMainStart :
            mainCoord);
          targetY = box.contentY + crossCoord;
        } else {
          targetX = box.contentX + crossCoord;
          targetY = box.contentY + (mainReverse ?
            mainContainerSize - (mainPos + outerMain) + marginMainStart :
            mainCoord);
        }
        if (isRow) {
          item.box.margin.left = marginMainStart;
          item.box.margin.right = marginMainEnd;
          item.box.margin.top = marginCrossStart +
            (crossAutoStart ? crossOffset : 0);
          item.box.margin.bottom = marginCrossEnd;
        } else {
          item.box.margin.top = marginMainStart;
          item.box.margin.bottom = marginMainEnd;
          item.box.margin.left = marginCrossStart +
            (crossAutoStart ? crossOffset : 0);
          item.box.margin.right = marginCrossEnd;
        }
        shiftSubtree(item.box, targetX - item.box.x, targetY - item.box.y,
          innerEnv);
        item.box._layoutX = item.box.x;
        item.box._layoutY = item.box.y;
        appendChildBox(box, item.box);
        mainPos += outerMain + mainBetween;
      });
      crossPos += line.crossSize + crossBetween;
    });

    /* 絕對定位子元素：靜態位置近似為內容原點 */
    collected.absItems.forEach(function (g) {
      queueOrLayoutAbsolute(g.node, g.style, g.font, g.env, box,
        box.contentX, box.contentY);
    });

    box._effTopMargin = box.margin.top;
    box._effBottomMargin = box.margin.bottom;
    var baseline = null;
    if (items.length && items[0].box) {
      baseline = items[0].box.y + items[0].box.baseline - box.contentY;
    }
    return finishBox(ctx, node, style, font, env, opts, contentHeightAuto,
      baseline);
  }

  function flexBaseSize(item, containerMain, env, isRow) {
    var basis = item.flex.basis;
    var basisKw = lowerStr(trimStr(basis || 'auto'));
    var padBorder = isRow ? item.padBorderW : item.padBorderH;
    if (basisKw !== 'auto' && basisKw !== 'content') {
      var px = parseLength(basis, lengthCtx(env, item.font, containerMain));
      if (isNum(px)) {
        if (keyword(item.style, 'box-sizing', 'content-box') === 'border-box') {
          px -= padBorder;
        }
        return Math.max(0, px);
      }
    }
    if (isRow) {
      var specified = specifiedContentWidth(item.node, item.style, item.font,
        item.layoutEnv || env, item.padding, item.border);
      if (isNum(specified)) return specified;
      if (isReplaced(item.node, item.style)) {
        return replacedNaturalSize(item.node, item.style, item.font, env).width;
      }
      return intrinsicContentWidth(item.node, 'max', item.env,
        item.style, item.font);
    }
    var specifiedH = specifiedContentHeight(item.node, item.style, item.font,
      item.layoutEnv || env, item.padding, item.border);
    if (isNum(specifiedH)) return specifiedH;
    return null; /* column 由試排高度決定 */
  }

  function flexMinMain(item, env, isRow, baseSize) {
    var raw = styleVal(item.style, isRow ? 'min-width' : 'min-height', null);
    var padBorder = isRow ? item.padBorderW : item.padBorderH;
    if (raw != null && lowerStr(trimStr(raw)) !== 'auto') {
      var px = parseLength(raw, lengthCtx(env, item.font, env.cbWidth));
      if (isNum(px)) {
        if (keyword(item.style, 'box-sizing', 'content-box') === 'border-box') {
          px -= padBorder;
        }
        return Math.max(0, px);
      }
    }
    if (isRow) {
      /* 自動最小尺寸：min-content，但不超過基本尺寸 */
      var minContent = intrinsicContentWidth(item.node, 'min', item.env,
        item.style, item.font);
      return Math.min(minContent, baseSize);
    }
    return 0;
  }
  function flexMaxMain(item, env, isRow, containerMain) {
    var raw = styleVal(item.style, isRow ? 'max-width' : 'max-height', null);
    if (raw == null || lowerStr(trimStr(raw)) === 'none') return Infinity;
    var px = parseLength(raw, lengthCtx(env, item.font, containerMain));
    if (!isNum(px)) return Infinity;
    var padBorder = isRow ? item.padBorderW : item.padBorderH;
    if (keyword(item.style, 'box-sizing', 'content-box') === 'border-box') {
      px -= padBorder;
    }
    return Math.max(0, px);
  }

  /* ---------------- 表格 ---------------- */

  function borderSpacingOf(style, font, env) {
    if (keyword(style, 'border-collapse', 'separate') === 'collapse') {
      return { horizontal: 0, vertical: 0 };
    }
    var raw = styleVal(style, 'border-spacing', '0px');
    var parts = splitValueList(raw);
    var h = parseLength(parts[0], lengthCtx(env, font, env.cbWidth));
    var v = parts.length > 1 ?
      parseLength(parts[1], lengthCtx(env, font, env.cbWidth)) : h;
    return {
      horizontal: isNum(h) ? Math.max(0, h) : 0,
      vertical: isNum(v) ? Math.max(0, v) : 0
    };
  }

  function collectTableStructure(node, style, font, env) {
    var captions = [];
    var colHints = [];
    var groups = [];
    var currentGroup = null;
    function ensureGroup(groupNode, groupStyle, groupFont, groupEnv) {
      if (!currentGroup || currentGroup.node !== groupNode) {
        currentGroup = {
          node: groupNode, style: groupStyle, font: groupFont,
          env: groupEnv, rows: []
        };
        groups.push(currentGroup);
      }
      return currentGroup;
    }
    function addRow(rowNode, rowStyle, rowFont, rowEnv, group) {
      var row = { node: rowNode, style: rowStyle, font: rowFont, env: rowEnv, cells: [] };
      childNodesOf(rowNode).forEach(function (cellNode) {
        if (!isElement(cellNode)) return;
        var cstyle = effectiveStyle(cellNode, rowEnv.inherited);
        if (displayOf(cstyle, cellNode) === 'none') return;
        var cfont = fontFromStyle(cstyle, rowEnv.parentFontSize, rowEnv);
        row.cells.push({
          node: cellNode, style: cstyle, font: cfont,
          env: childEnv(rowEnv, cstyle, cfont),
          colspan: Math.max(1, Math.round(attrNum(cellNode, 'colspan') || 1)),
          rowspan: Math.max(1, Math.round(attrNum(cellNode, 'rowspan') || 1))
        });
      });
      group.rows.push(row);
      return row;
    }
    var tableEnv = childEnv(env, style, font);
    childNodesOf(node).forEach(function (child) {
      if (!isElement(child)) return;
      var cstyle = effectiveStyle(child, tableEnv.inherited);
      var display = displayOf(cstyle, child);
      if (display === 'none') return;
      var cfont = fontFromStyle(cstyle, tableEnv.parentFontSize, tableEnv);
      var cenv = childEnv(tableEnv, cstyle, cfont);
      var tag = tagOf(child);
      if (display === 'table-caption' || tag === 'caption') {
        captions.push({ node: child, style: cstyle, font: cfont, env: cenv });
      } else if (tag === 'colgroup' || display === 'table-column-group') {
        var cols = childNodesOf(child).filter(function (c) {
          return isElement(c) && tagOf(c) === 'col';
        });
        if (!cols.length) {
          var span = Math.max(1, Math.round(attrNum(child, 'span') || 1));
          for (var si = 0; si < span; si++) {
            colHints.push({ node: child, style: cstyle, font: cfont, env: cenv });
          }
        } else {
          cols.forEach(function (col) {
            var colStyle = effectiveStyle(col, cenv.inherited);
            var colFont = fontFromStyle(colStyle, cenv.parentFontSize, cenv);
            var cspan = Math.max(1, Math.round(attrNum(col, 'span') || 1));
            for (var ci = 0; ci < cspan; ci++) {
              colHints.push({
                node: col, style: colStyle, font: colFont,
                env: childEnv(cenv, colStyle, colFont)
              });
            }
          });
        }
      } else if (tag === 'col' || display === 'table-column') {
        var span2 = Math.max(1, Math.round(attrNum(child, 'span') || 1));
        for (var sj = 0; sj < span2; sj++) {
          colHints.push({ node: child, style: cstyle, font: cfont, env: cenv });
        }
      } else if (display === 'table-header-group' ||
          display === 'table-row-group' || display === 'table-footer-group' ||
          tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
        var group = {
          node: child, style: cstyle, font: cfont, env: cenv, rows: []
        };
        groups.push(group);
        currentGroup = null;
        childNodesOf(child).forEach(function (rowNode) {
          if (!isElement(rowNode)) return;
          var rstyle = effectiveStyle(rowNode, cenv.inherited);
          if (displayOf(rstyle, rowNode) === 'none') return;
          var rfont = fontFromStyle(rstyle, cenv.parentFontSize, cenv);
          addRow(rowNode, rstyle, rfont, childEnv(cenv, rstyle, rfont), group);
        });
      } else if (display === 'table-row' || tag === 'tr') {
        var anonGroup = ensureGroup(null, style, font, tableEnv);
        addRow(child, cstyle, cfont, cenv, anonGroup);
      } else if (display === 'table-cell' || tag === 'td' || tag === 'th') {
        var g2 = ensureGroup(null, style, font, tableEnv);
        var anonRow = {
          node: null, style: style, font: font, env: tableEnv, cells: []
        };
        anonRow.cells.push({
          node: child, style: cstyle, font: cfont, env: cenv,
          colspan: Math.max(1, Math.round(attrNum(child, 'colspan') || 1)),
          rowspan: Math.max(1, Math.round(attrNum(child, 'rowspan') || 1))
        });
        g2.rows.push(anonRow);
      } else {
        /* 表格內 stray 內容：近似為 caption 區塊（foster parenting 簡化） */
        captions.push({ node: child, style: cstyle, font: cfont, env: cenv });
      }
    });
    /* 欄數與儲存格欄位配置（考慮 rowspan 佔位） */
    var allRows = [];
    groups.forEach(function (g) {
      g.rows.forEach(function (r) { allRows.push(r); });
    });
    var occupied = {};
    var colCount = colHints.length;
    allRows.forEach(function (row, rowIndex) {
      var col = 0;
      row.cells.forEach(function (cell) {
        while (occupied[rowIndex + ':' + col]) col++;
        cell.rowIndex = rowIndex;
        cell.colIndex = col;
        for (var r = 0; r < cell.rowspan; r++) {
          for (var c = 0; c < cell.colspan; c++) {
            occupied[(rowIndex + r) + ':' + (col + c)] = true;
          }
        }
        col += cell.colspan;
        colCount = Math.max(colCount, col);
      });
      row.index = rowIndex;
    });
    return {
      captions: captions, colHints: colHints, groups: groups,
      rows: allRows, colCount: colCount
    };
  }

  function cellOuterIntrinsic(cell, mode, env) {
    var ctx = lengthCtx(env, cell.font, env.cbWidth);
    var padding = resolveEdges(cell.style, 'padding', ctx);
    var border = resolveEdges(cell.style, 'border', ctx);
    var specified = specifiedContentWidth(cell.node, cell.style, cell.font,
      env, padding, border);
    var content = isNum(specified) ? specified :
      intrinsicContentWidth(cell.node, mode, cell.env, cell.style, cell.font);
    content = clampWidthByMinMax(content, cell.style, cell.font, env,
      padding, border);
    return content + edgesHorizontal(padding) + edgesHorizontal(border);
  }

  function tableColumnMetrics(structure, style, font, env) {
    var n = Math.max(1, structure.colCount);
    var minW = [];
    var maxW = [];
    var specified = [];
    var i;
    for (i = 0; i < n; i++) {
      minW.push(0);
      maxW.push(0);
      specified.push(null);
    }
    structure.colHints.forEach(function (hint, idx) {
      if (idx >= n) return;
      var raw = styleVal(hint.style, 'width', null);
      if (raw == null) {
        var aw = attrOf(hint.node, 'width');
        if (aw != null) raw = /%$/.test(trimStr(aw)) ? aw : aw + 'px';
      }
      if (raw != null && !isAutoLength(raw)) {
        specified[idx] = raw;
      }
    });
    structure.rows.forEach(function (row) {
      row.cells.forEach(function (cell) {
        var cellMin = cellOuterIntrinsic(cell, 'min', env);
        var cellMax = cellOuterIntrinsic(cell, 'max', env);
        if (cell.colspan === 1) {
          minW[cell.colIndex] = Math.max(minW[cell.colIndex], cellMin);
          maxW[cell.colIndex] = Math.max(maxW[cell.colIndex], cellMax);
          var raw = styleVal(cell.style, 'width', null);
          if (raw == null) {
            var aw = attrOf(cell.node, 'width');
            if (aw != null && aw !== '') {
              raw = /%$/.test(trimStr(aw)) ? aw : aw + 'px';
            }
          }
          if (raw != null && !isAutoLength(raw) &&
              specified[cell.colIndex] == null) {
            specified[cell.colIndex] = raw;
          }
        } else {
          /* colspan：不足部分平均分配到跨越欄 */
          var sumMin = 0;
          var sumMax = 0;
          for (var c = 0; c < cell.colspan; c++) {
            sumMin += minW[cell.colIndex + c] || 0;
            sumMax += maxW[cell.colIndex + c] || 0;
          }
          if (cellMin > sumMin) {
            var addMin = (cellMin - sumMin) / cell.colspan;
            for (var c2 = 0; c2 < cell.colspan; c2++) {
              minW[cell.colIndex + c2] += addMin;
            }
          }
          if (cellMax > sumMax) {
            var addMax = (cellMax - sumMax) / cell.colspan;
            for (var c3 = 0; c3 < cell.colspan; c3++) {
              maxW[cell.colIndex + c3] += addMax;
            }
          }
        }
      });
    });
    for (i = 0; i < n; i++) {
      maxW[i] = Math.max(maxW[i], minW[i]);
    }
    return { min: minW, max: maxW, specified: specified, count: n };
  }

  function tableIntrinsicWidth(node, style, font, env, mode) {
    var structure = collectTableStructure(node, style, font, env);
    var metrics = tableColumnMetrics(structure, style, font, env);
    var spacing = borderSpacingOf(style, font, env);
    var widths = mode === 'min' ? metrics.min : metrics.max;
    var total = widths.reduce(function (a, b) { return a + b; }, 0);
    total += spacing.horizontal * (metrics.count + 1);
    var captionBest = 0;
    structure.captions.forEach(function (cap) {
      captionBest = Math.max(captionBest,
        outerIntrinsicWidth(cap.node, cap.style, cap.font, cap.env, mode));
    });
    return Math.max(total, captionBest);
  }

  function resolveColumnWidths(metrics, style, font, env, contentWidth,
      spacingH) {
    var n = metrics.count;
    var avail = Math.max(0, contentWidth - spacingH * (n + 1));
    var widths = [];
    var fixed = keyword(style, 'table-layout', 'auto') === 'fixed';
    var i;
    for (i = 0; i < n; i++) {
      var spec = metrics.specified[i];
      var specPx = null;
      if (spec != null) {
        specPx = parseLength(spec, lengthCtx(env, font, contentWidth));
      }
      if (isNum(specPx)) widths.push(Math.max(0, specPx));
      else if (fixed) widths.push(null);
      else widths.push(metrics.max[i]);
    }
    if (fixed) {
      var specifiedSum = widths.reduce(function (s, w) {
        return s + (w || 0);
      }, 0);
      var autoCount = widths.filter(function (w) { return w == null; }).length;
      var each = autoCount ? Math.max(0, avail - specifiedSum) / autoCount : 0;
      widths = widths.map(function (w) { return w == null ? each : w; });
      return widths;
    }
    var sum = widths.reduce(function (a, b) { return a + b; }, 0);
    if (sum > avail && sum > 0) {
      /* 先壓縮到 min-content 為止，依可壓縮量比例分配 */
      var excess = sum - avail;
      var shrinkable = widths.map(function (w, idx) {
        return Math.max(0, w - metrics.min[idx]);
      });
      var totalShrinkable = shrinkable.reduce(function (a, b) { return a + b; }, 0);
      if (totalShrinkable > 0) {
        var factor = Math.min(1, excess / totalShrinkable);
        widths = widths.map(function (w, idx) {
          return w - shrinkable[idx] * factor;
        });
      }
    } else if (sum < avail) {
      var extra = avail - sum;
      var weights = widths.map(function (w, idx) {
        return metrics.specified[idx] != null ? 0 : Math.max(1, w);
      });
      var totalWeight = weights.reduce(function (a, b) { return a + b; }, 0);
      if (totalWeight === 0) {
        widths = widths.map(function (w) { return w + extra / n; });
      } else {
        widths = widths.map(function (w, idx) {
          return w + extra * weights[idx] / totalWeight;
        });
      }
    }
    return widths;
  }

  function shiftBoxContents(box, dy) {
    if (!dy) return;
    if (box.lines) {
      box.lines.forEach(function (line) {
        line.y += dy;
        line.baselineY += dy;
        line.items.forEach(function (it) { it.y += dy; });
      });
    }
    box.children.forEach(function (child) {
      shiftBox(child, 0, dy);
    });
    if (box.marker) box.marker.y += dy;
    box.contentY += dy;
    if (box._firstLineBaseline != null) box._firstLineBaseline += dy;
  }

  function layoutTable(node, style, font, env, opts) {
    var structure = collectTableStructure(node, style, font, env);
    var metrics = tableColumnMetrics(structure, style, font, env);
    var spacing = borderSpacingOf(style, font, env);
    /* 表格寬度 auto = shrink-to-fit；margin auto 可置中 */
    var horiz = opts.horizontal || computeHorizontal(node, style, font, env, {
      availableWidth: opts.cbWidth,
      shrinkToFit: true,
      forcedContentWidth: opts.forcedContentWidth,
      distributeAutoMargins: true
    });
    var localOpts = shallowCopy(opts);
    localOpts.horizontal = horiz;
    var ctx = beginBox(node, style, font, env, localOpts, 'table');
    var box = ctx.box;
    var innerEnv = ctx.innerEnv;
    var contentWidth = box.contentWidth;
    var colWidths = resolveColumnWidths(metrics, style, font, env,
      contentWidth, spacing.horizontal);
    box.columnWidths = colWidths.slice();
    box.borderSpacing = spacing;

    var captionSide = keyword(style, 'caption-side', 'top');
    var topCaptions = captionSide === 'bottom' ? [] : structure.captions;
    var bottomCaptions = captionSide === 'bottom' ? structure.captions : [];
    var cursorY = box.contentY;

    function layoutCaption(cap) {
      var capEnv = shallowCopy(cap.env);
      capEnv.floats = [];
      capEnv.absQueue = innerEnv.absQueue;
      capEnv.cbWidth = contentWidth;
      capEnv.currentBox = box;
      var capBox = layoutElement(cap.node, cap.style, cap.font, capEnv, {
        originX: box.contentX, originY: cursorY,
        cbWidth: contentWidth, cbHeight: null
      });
      capBox.type = 'block';
      appendChildBox(box, capBox);
      cursorY += capBox.height + capBox.margin.top + capBox.margin.bottom;
      return capBox;
    }
    topCaptions.forEach(layoutCaption);

    /* 欄 x 座標 */
    var colX = [];
    var xCursor = box.contentX + spacing.horizontal;
    colWidths.forEach(function (w) {
      colX.push(xCursor);
      xCursor += w + spacing.horizontal;
    });

    /* 先排所有儲存格（暫定 y），量測列高 */
    var rowHeights = structure.rows.map(function () { return 0; });
    var rowY = [];
    structure.rows.forEach(function (row) {
      row.cells.forEach(function (cell) {
        var cellWidth = spacing.horizontal * (cell.colspan - 1);
        for (var c = 0; c < cell.colspan; c++) {
          cellWidth += colWidths[cell.colIndex + c] || 0;
        }
        var ectx = lengthCtx(env, cell.font, contentWidth);
        var padding = resolveEdges(cell.style, 'padding', ectx);
        var border = resolveEdges(cell.style, 'border', ectx);
        var cellContentW = Math.max(0, cellWidth -
          edgesHorizontal(padding) - edgesHorizontal(border));
        var cellEnv = shallowCopy(cell.env);
        cellEnv.floats = [];
        cellEnv.absQueue = innerEnv.absQueue;
        cellEnv.cbWidth = cellContentW;
        cellEnv.currentBox = box;
        var cellBox = layoutElement(cell.node, cell.style, cell.font,
          cellEnv, {
            originX: colX[cell.colIndex] -
              (resolveEdges(cell.style, 'margin', ectx).left || 0),
            originY: 0,
            cbWidth: cellContentW, cbHeight: null,
            forcedContentWidth: cellContentW,
            isTableCell: true
          });
        cellBox.type = 'cell';
        cellBox.colIndex = cell.colIndex;
        cellBox.rowIndex = cell.rowIndex;
        cellBox.colspan = cell.colspan;
        cellBox.rowspan = cell.rowspan;
        cell.box = cellBox;
        cell.naturalHeight = cellBox.height;
      });
    });
    /* 列高：單列儲存格取最大值；rowspan 不足補到最後一列 */
    structure.rows.forEach(function (row, rowIndex) {
      var h = 0;
      var specifiedRowH = null;
      if (row.node) {
        var rctx = lengthCtx(env, row.font, contentWidth);
        var rpad = resolveEdges(row.style, 'padding', rctx);
        var rborder = resolveEdges(row.style, 'border', rctx);
        specifiedRowH = specifiedContentHeight(row.node, row.style, row.font,
          env, rpad, rborder);
      }
      row.cells.forEach(function (cell) {
        if (cell.rowspan === 1) h = Math.max(h, cell.naturalHeight);
      });
      if (isNum(specifiedRowH)) h = Math.max(h, specifiedRowH);
      rowHeights[rowIndex] = h;
    });
    structure.rows.forEach(function (row) {
      row.cells.forEach(function (cell) {
        if (cell.rowspan <= 1) return;
        var spanned = spacing.vertical * (cell.rowspan - 1);
        for (var r = 0; r < cell.rowspan; r++) {
          spanned += rowHeights[cell.rowIndex + r] || 0;
        }
        if (cell.naturalHeight > spanned) {
          var lastRow = Math.min(structure.rows.length - 1,
            cell.rowIndex + cell.rowspan - 1);
          rowHeights[lastRow] += cell.naturalHeight - spanned;
        }
      });
    });

    var gridTop = cursorY + spacing.vertical;
    var yCursor = gridTop;
    structure.rows.forEach(function (row, rowIndex) {
      rowY[rowIndex] = yCursor;
      yCursor += rowHeights[rowIndex] + spacing.vertical;
    });
    var gridHeight = structure.rows.length ?
      (yCursor - spacing.vertical - gridTop) : 0;

    /* 指定表格高度大於內容時，額外空間平均分配到各列 */
    var definiteHeight = isNum(ctx.vert.specifiedContentHeight) ?
      ctx.vert.specifiedContentHeight :
      (isNum(opts.forcedContentHeight) ? opts.forcedContentHeight : null);
    var captionsHeight = cursorY - box.contentY;
    if (isNum(definiteHeight) && structure.rows.length) {
      var needed = captionsHeight + spacing.vertical * 2 + gridHeight;
      if (definiteHeight > needed) {
        var extraEach = (definiteHeight - needed) / structure.rows.length;
        rowHeights = rowHeights.map(function (h) { return h + extraEach; });
        yCursor = gridTop;
        structure.rows.forEach(function (row, rowIndex) {
          rowY[rowIndex] = yCursor;
          yCursor += rowHeights[rowIndex] + spacing.vertical;
        });
        gridHeight = yCursor - spacing.vertical - gridTop;
      }
    }

    /* 放置儲存格並組裝列/列群組盒子 */
    var maxCellBaseline = {};
    structure.rows.forEach(function (row, rowIndex) {
      var mb = 0;
      row.cells.forEach(function (cell) {
        if (keyword(cell.style, 'vertical-align', 'middle') === 'baseline' &&
            cell.rowspan === 1) {
          mb = Math.max(mb, cell.box.baseline);
        }
      });
      maxCellBaseline[rowIndex] = mb;
    });
    structure.groups.forEach(function (group) {
      var groupBox = null;
      if (group.node) {
        groupBox = makeBox(group.node, 'row-group');
        applyStyleToBox(groupBox, group.node, group.style, group.font, env);
        groupBox.x = box.contentX;
        groupBox.width = contentWidth;
        appendChildBox(box, groupBox);
      }
      var groupTop = null;
      var groupBottom = null;
      group.rows.forEach(function (row) {
        var rowBox = makeBox(row.node, 'row');
        if (row.node) {
          applyStyleToBox(rowBox, row.node, row.style, row.font, env);
        } else {
          rowBox.anonymous = true;
          rowBox.display = 'table-row';
        }
        rowBox.x = box.contentX;
        rowBox.y = rowY[row.index];
        rowBox.width = contentWidth;
        rowBox.height = rowHeights[row.index];
        syncContentBox(rowBox);
        appendChildBox(groupBox || box, rowBox);
        if (groupTop == null) groupTop = rowBox.y;
        groupBottom = rowBox.y + rowBox.height;
        row.cells.forEach(function (cell) {
          var cellBox = cell.box;
          var cellHeight = spacing.vertical * (cell.rowspan - 1);
          for (var r = 0; r < cell.rowspan; r++) {
            cellHeight += rowHeights[cell.rowIndex + r] || 0;
          }
          var targetY = rowY[cell.rowIndex];
          shiftSubtree(cellBox, 0, targetY - cellBox.y, innerEnv);
          var naturalH = cell.naturalHeight;
          cellBox.height = cellHeight;
          syncContentBox(cellBox);
          /* 垂直對齊：移動儲存格內容 */
          var va = keyword(cell.style, 'vertical-align', 'middle');
          var dy = 0;
          if (va === 'middle') dy = Math.max(0, (cellHeight - naturalH) / 2);
          else if (va === 'bottom') dy = Math.max(0, cellHeight - naturalH);
          else if (va === 'baseline') {
            dy = Math.max(0, (maxCellBaseline[cell.rowIndex] || 0) -
              cellBox.baseline);
          }
          if (dy) shiftBoxContents(cellBox, dy);
          cellBox.baseline = cellBox.baseline + dy;
          cellBox._layoutX = cellBox.x;
          cellBox._layoutY = cellBox.y;
          appendChildBox(rowBox, cellBox);
          finalizeOverflow(cellBox);
        });
        finalizeOverflow(rowBox);
      });
      if (groupBox) {
        groupBox.y = groupTop != null ? groupTop : box.contentY;
        groupBox.height = groupBottom != null ? groupBottom - groupTop : 0;
        syncContentBox(groupBox);
        finalizeOverflow(groupBox);
      }
    });

    cursorY = gridTop + gridHeight + spacing.vertical;
    bottomCaptions.forEach(layoutCaption);
    var contentHeightAuto = Math.max(0, cursorY - box.contentY);
    box._effTopMargin = box.margin.top;
    box._effBottomMargin = box.margin.bottom;
    var baseline = null;
    if (structure.rows.length && structure.rows[0].cells.length) {
      var firstCell = structure.rows[0].cells[0];
      baseline = firstCell.box.y + firstCell.box.baseline - box.contentY;
    }
    return finishBox(ctx, node, style, font, env, opts, contentHeightAuto,
      baseline);
  }

  /* ---------------- 簡易 Grid ----------------
   * 支援 grid-template-columns/rows 的 px/%/fr/auto/repeat()/minmax()，
   * 自動放置（row flow）、grid-column/row span、gap、對齊近似。 */

  function parseGridTracks(raw, font, env, percentBase) {
    if (!raw) return [];
    var s = trimStr(raw);
    if (lowerStr(s) === 'none') return [];
    var tracks = [];
    var parts = splitValueList(s);
    parts.forEach(function (part) {
      var lp = lowerStr(part);
      var repeatMatch = /^repeat\(\s*([0-9]+)\s*,\s*(.+)\)$/.exec(lp);
      if (repeatMatch) {
        var count = Math.min(100, parseInt(repeatMatch[1], 10));
        var inner = parseGridTracks(repeatMatch[2], font, env, percentBase);
        for (var i = 0; i < count; i++) {
          inner.forEach(function (t) { tracks.push(shallowCopy(t)); });
        }
        return;
      }
      if (/^repeat\(\s*auto-(fill|fit)/.test(lp)) {
        var innerMatch = /^repeat\(\s*auto-(?:fill|fit)\s*,\s*(.+)\)$/.exec(lp);
        var innerTracks = innerMatch ?
          parseGridTracks(innerMatch[1], font, env, percentBase) : [];
        tracks.push({ kind: 'auto-repeat', inner: innerTracks[0] || { kind: 'fr', value: 1 } });
        return;
      }
      if (lp === 'auto' || lp === 'max-content' || lp === 'min-content') {
        tracks.push({ kind: 'auto', value: 0 });
        return;
      }
      var frMatch = /^([0-9]*\.?[0-9]+)fr$/.exec(lp);
      if (frMatch) {
        tracks.push({ kind: 'fr', value: parseFloat(frMatch[1]) });
        return;
      }
      var minmaxMatch = /^minmax\((.+)\)$/.exec(lp);
      if (minmaxMatch) {
        var args = splitTopLevel(minmaxMatch[1], ',');
        var maxTrack = parseGridTracks(args[1] || 'auto', font, env, percentBase)[0];
        var minPx = parseLength(args[0], lengthCtx(env, font, percentBase));
        var track = maxTrack || { kind: 'auto', value: 0 };
        track.min = isNum(minPx) ? minPx : 0;
        tracks.push(track);
        return;
      }
      var px = parseLength(part, lengthCtx(env, font, percentBase));
      if (isNum(px)) tracks.push({ kind: 'fixed', value: Math.max(0, px) });
      else tracks.push({ kind: 'auto', value: 0 });
    });
    return tracks;
  }

  function parseGridSpan(style, axis) {
    var raw = styleVal(style, 'grid-' + axis, null);
    var startRaw = styleVal(style, 'grid-' + axis + '-start', null);
    var endRaw = styleVal(style, 'grid-' + axis + '-end', null);
    var span = 1;
    var start = null;
    function parsePart(part, isStart) {
      if (!part) return;
      var s = lowerStr(trimStr(part));
      var spanMatch = /span\s+([0-9]+)/.exec(s);
      if (spanMatch) span = Math.max(1, parseInt(spanMatch[1], 10));
      var numMatch = /^(-?[0-9]+)$/.exec(s);
      if (numMatch && isStart) start = parseInt(numMatch[1], 10);
      if (numMatch && !isStart && start != null) {
        span = Math.max(1, parseInt(numMatch[1], 10) - start);
      }
    }
    if (raw) {
      var parts = splitTopLevel(raw, '/');
      parsePart(parts[0], true);
      if (parts.length > 1) parsePart(parts[1], false);
    }
    parsePart(startRaw, true);
    parsePart(endRaw, false);
    return { span: span, start: start };
  }

  function gridIntrinsicWidth(node, style, font, env, mode) {
    var tracks = parseGridTracks(styleVal(style, 'grid-template-columns', null),
      font, env, env.cbWidth);
    var gap = parseGap(style, font, env, env.cbWidth);
    var collected = flexItemsOf(node, style, font, env);
    var colCount = Math.max(1, tracks.length || 1);
    var colWidths = [];
    for (var i = 0; i < colCount; i++) colWidths.push(0);
    collected.items.forEach(function (item, idx) {
      var col = idx % colCount;
      colWidths[col] = Math.max(colWidths[col],
        outerIntrinsicWidth(item.node, item.style, item.font, item.env, mode));
    });
    var total = 0;
    tracks.forEach(function (track, idx) {
      total += track.kind === 'fixed' ? track.value : colWidths[idx] || 0;
    });
    if (!tracks.length) total = colWidths[0] || 0;
    return total + gap.column * Math.max(0, colCount - 1);
  }

  function layoutGrid(node, style, font, env, opts) {
    var ctx = beginBox(node, style, font, env, opts, 'grid');
    var box = ctx.box;
    var innerEnv = ctx.innerEnv;
    var gap = parseGap(style, font, env, box.contentWidth);
    var definiteHeight = isNum(ctx.vert.specifiedContentHeight) ?
      ctx.vert.specifiedContentHeight :
      (isNum(opts.forcedContentHeight) ? opts.forcedContentHeight : null);
    var colTracks = parseGridTracks(
      styleVal(style, 'grid-template-columns', null),
      font, env, box.contentWidth);
    var rowTracks = parseGridTracks(
      styleVal(style, 'grid-template-rows', null),
      font, env, definiteHeight);
    var collected = flexItemsOf(node, style, font, env);
    var items = collected.items;

    /* auto-repeat 展開 */
    var expandedCols = [];
    colTracks.forEach(function (track) {
      if (track.kind !== 'auto-repeat') { expandedCols.push(track); return; }
      var inner = track.inner;
      var unit = inner.kind === 'fixed' ? inner.value :
        (inner.min || 100);
      var count = Math.max(1, Math.floor(
        (box.contentWidth + gap.column) / (unit + gap.column)));
      for (var i = 0; i < count; i++) expandedCols.push(shallowCopy(inner));
    });
    colTracks = expandedCols;
    var colCount = Math.max(1, colTracks.length);
    if (!colTracks.length) colTracks = [{ kind: 'fr', value: 1 }];

    /* 放置項目 */
    var occupied = {};
    var cursorRow = 0;
    var cursorCol = 0;
    items.forEach(function (item) {
      var colSpan = parseGridSpan(item.style, 'column');
      var rowSpan = parseGridSpan(item.style, 'row');
      item.colSpan = Math.min(colCount, colSpan.span);
      item.rowSpan = rowSpan.span;
      var placed = false;
      if (colSpan.start != null && colSpan.start > 0) {
        item.col = Math.min(colCount - item.colSpan, colSpan.start - 1);
        item.row = rowSpan.start != null && rowSpan.start > 0 ?
          rowSpan.start - 1 : cursorRow;
        placed = true;
      }
      var guard = 0;
      while (!placed && guard < 10000) {
        guard++;
        if (cursorCol + item.colSpan > colCount) {
          cursorCol = 0;
          cursorRow++;
          continue;
        }
        var free = true;
        for (var r = 0; r < item.rowSpan && free; r++) {
          for (var c = 0; c < item.colSpan; c++) {
            if (occupied[(cursorRow + r) + ':' + (cursorCol + c)]) free = false;
          }
        }
        if (free) {
          item.row = cursorRow;
          item.col = cursorCol;
          placed = true;
        } else {
          cursorCol++;
        }
      }
      for (var r2 = 0; r2 < item.rowSpan; r2++) {
        for (var c2 = 0; c2 < item.colSpan; c2++) {
          occupied[(item.row + r2) + ':' + (item.col + c2)] = true;
        }
      }
      cursorCol = item.col + item.colSpan;
      if (cursorCol >= colCount) { cursorCol = 0; cursorRow = item.row + 1; }
      else cursorRow = item.row;
    });
    var rowCount = items.reduce(function (m, it) {
      return Math.max(m, it.row + it.rowSpan);
    }, Math.max(1, rowTracks.length));

    /* 欄寬 */
    var colWidths = colTracks.map(function (track, idx) {
      if (track.kind === 'fixed') return track.value;
      if (track.kind === 'auto') {
        var best = 0;
        items.forEach(function (item) {
          if (item.col === idx && item.colSpan === 1) {
            best = Math.max(best, outerIntrinsicWidth(item.node, item.style,
              item.font, item.env, 'max'));
          }
        });
        return Math.max(track.min || 0, best);
      }
      return null; /* fr */
    });
    var fixedSum = colWidths.reduce(function (s, w) { return s + (w || 0); }, 0);
    var frTotal = colTracks.reduce(function (s, t) {
      return s + (t.kind === 'fr' ? t.value : 0);
    }, 0);
    var remainingW = Math.max(0, box.contentWidth - fixedSum -
      gap.column * (colCount - 1));
    colWidths = colWidths.map(function (w, idx) {
      if (w != null) return w;
      var share = frTotal > 0 ?
        remainingW * colTracks[idx].value / frTotal : 0;
      return Math.max(colTracks[idx].min || 0, share);
    });
    var colX = [];
    var xCursor = box.contentX;
    colWidths.forEach(function (w) {
      colX.push(xCursor);
      xCursor += w + gap.column;
    });
    box.columnWidths = colWidths.slice();

    /* 排版項目（寬度已知，量測高度） */
    var alignItems = keyword(style, 'align-items', 'stretch');
    var justifyItems = keyword(style, 'justify-items', 'stretch');
    items.forEach(function (item) {
      var areaW = gap.column * (item.colSpan - 1);
      for (var c = 0; c < item.colSpan; c++) areaW += colWidths[item.col + c];
      item.areaWidth = areaW;
      var ectx = lengthCtx(env, item.font, box.contentWidth);
      var margin = resolveEdges(item.style, 'margin', ectx);
      var padding = resolveEdges(item.style, 'padding', ectx);
      var border = resolveEdges(item.style, 'border', ectx);
      item.margin = margin;
      var justifySelf = keyword(item.style, 'justify-self', 'auto');
      if (justifySelf === 'auto') justifySelf = justifyItems;
      item.justifySelf = justifySelf;
      var alignSelf = keyword(item.style, 'align-self', 'auto');
      if (alignSelf === 'auto') alignSelf = alignItems;
      item.alignSelf = alignSelf;
      var specifiedW = specifiedContentWidth(item.node, item.style, item.font,
        env, padding, border);
      var forcedW = null;
      if (justifySelf === 'stretch' && !isNum(specifiedW)) {
        forcedW = Math.max(0, areaW - margin.left - margin.right -
          edgesHorizontal(padding) - edgesHorizontal(border));
      }
      var itemEnv = shallowCopy(item.env);
      itemEnv.floats = [];
      itemEnv.absQueue = innerEnv.absQueue;
      itemEnv.cbWidth = areaW;
      itemEnv.cbHeight = definiteHeight;
      itemEnv.currentBox = box;
      item.box = layoutElement(item.node, item.style, item.font, itemEnv, {
        originX: 0, originY: 0, cbWidth: areaW, cbHeight: definiteHeight,
        shrinkToFit: true, forcedContentWidth: forcedW, isGridItem: true
      });
    });

    /* 列高 */
    var rowHeights = [];
    for (var ri = 0; ri < rowCount; ri++) {
      var track = rowTracks[ri];
      if (track && track.kind === 'fixed') rowHeights.push(track.value);
      else rowHeights.push(0);
    }
    items.forEach(function (item) {
      if (item.rowSpan === 1) {
        var outerH = item.box.margin.top + item.box.height +
          item.box.margin.bottom;
        rowHeights[item.row] = Math.max(rowHeights[item.row], outerH);
      }
    });
    items.forEach(function (item) {
      if (item.rowSpan <= 1) return;
      var spanned = gap.row * (item.rowSpan - 1);
      for (var r = 0; r < item.rowSpan; r++) spanned += rowHeights[item.row + r];
      var need = item.box.margin.top + item.box.height + item.box.margin.bottom;
      if (need > spanned) {
        rowHeights[item.row + item.rowSpan - 1] += need - spanned;
      }
    });
    /* fr 列在確定高度時分配剩餘 */
    if (isNum(definiteHeight)) {
      var frRows = [];
      var usedH = gap.row * Math.max(0, rowCount - 1);
      rowTracks.forEach(function (track, idx) {
        if (track.kind === 'fr') frRows.push(idx);
      });
      rowHeights.forEach(function (h, idx) {
        if (rowTracks[idx] && rowTracks[idx].kind === 'fr') return;
        usedH += h;
      });
      var frRowTotal = frRows.reduce(function (s, idx) {
        return s + rowTracks[idx].value;
      }, 0);
      if (frRows.length && frRowTotal > 0) {
        var remainH = Math.max(0, definiteHeight - usedH);
        frRows.forEach(function (idx) {
          rowHeights[idx] = Math.max(rowHeights[idx],
            remainH * rowTracks[idx].value / frRowTotal);
        });
      }
    }
    var rowY = [];
    var yCursor = box.contentY;
    rowHeights.forEach(function (h) {
      rowY.push(yCursor);
      yCursor += h + gap.row;
    });
    var contentHeightAuto = rowCount ?
      yCursor - gap.row - box.contentY : 0;

    items.forEach(function (item) {
      var areaH = gap.row * (item.rowSpan - 1);
      for (var r = 0; r < item.rowSpan; r++) areaH += rowHeights[item.row + r];
      var outerW = item.box.margin.left + item.box.width + item.box.margin.right;
      var outerH = item.box.margin.top + item.box.height + item.box.margin.bottom;
      var offsetX = 0;
      var offsetY = 0;
      if (item.justifySelf === 'center') offsetX = (item.areaWidth - outerW) / 2;
      else if (item.justifySelf === 'end' || item.justifySelf === 'flex-end' ||
          item.justifySelf === 'right') offsetX = item.areaWidth - outerW;
      if (item.alignSelf === 'center') offsetY = (areaH - outerH) / 2;
      else if (item.alignSelf === 'end' || item.alignSelf === 'flex-end') {
        offsetY = areaH - outerH;
      } else if (item.alignSelf === 'stretch') {
        var specifiedH = specifiedContentHeight(item.node, item.style,
          item.font, env, item.box.padding, item.box.border);
        if (!isNum(specifiedH)) {
          item.box.height = Math.max(0, areaH - item.box.margin.top -
            item.box.margin.bottom);
          syncContentBox(item.box);
          finalizeOverflow(item.box);
        }
      }
      var targetX = colX[item.col] + offsetX + item.box.margin.left;
      var targetY = rowY[item.row] + offsetY + item.box.margin.top;
      shiftSubtree(item.box, targetX - item.box.x, targetY - item.box.y,
        innerEnv);
      item.box._layoutX = item.box.x;
      item.box._layoutY = item.box.y;
      appendChildBox(box, item.box);
    });
    collected.absItems.forEach(function (g) {
      queueOrLayoutAbsolute(g.node, g.style, g.font, g.env, box,
        box.contentX, box.contentY);
    });
    box._effTopMargin = box.margin.top;
    box._effBottomMargin = box.margin.bottom;
    return finishBox(ctx, node, style, font, env, opts, contentHeightAuto, null);
  }

  /* ---------------- 根排版入口 ---------------- */

  function findRootElement(doc) {
    if (!doc) return null;
    if (isElement(doc) && tagOf(doc) !== 'html') return doc;
    if (doc.body && isElement(doc.body)) return doc.body;
    if (doc.documentElement && isElement(doc.documentElement)) {
      var html = doc.documentElement;
      var kids = childNodesOf(html);
      for (var i = 0; i < kids.length; i++) {
        if (isElement(kids[i]) && tagOf(kids[i]) === 'body') return kids[i];
      }
      return html;
    }
    if (isElement(doc)) return doc;
    var children = childNodesOf(doc);
    for (var j = 0; j < children.length; j++) {
      if (!isElement(children[j])) continue;
      if (tagOf(children[j]) === 'body') return children[j];
      if (tagOf(children[j]) === 'html') {
        var grandKids = childNodesOf(children[j]);
        for (var k = 0; k < grandKids.length; k++) {
          if (isElement(grandKids[k]) && tagOf(grandKids[k]) === 'body') {
            return grandKids[k];
          }
        }
        return children[j];
      }
    }
    return children.filter(isElement)[0] || null;
  }

  function clearBoxRefs(node, seen) {
    if (!node || typeof node !== 'object') return;
    seen = seen || new Set();
    if (seen.has(node)) return;
    seen.add(node);
    if (node._box) delete node._box;
    childNodesOf(node).forEach(function (child) {
      clearBoxRefs(child, seen);
    });
    if (node.body && node.body !== node) clearBoxRefs(node.body, seen);
    if (node.documentElement && node.documentElement !== node) {
      clearBoxRefs(node.documentElement, seen);
    }
  }

  function layout(doc, viewportWidth, opts) {
    opts = opts || {};
    var vw = isNum(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1024;
    var vh = isNum(opts.viewportHeight) && opts.viewportHeight > 0 ?
      opts.viewportHeight : 768;
    var root = findRootElement(doc);
    if (!root) {
      var empty = makeBox(null, 'block');
      empty.width = vw;
      if (doc && typeof doc === 'object') {
        doc._rootBox = empty;
        doc._layoutHeight = 0;
        doc._layoutWidth = vw;
      }
      return empty;
    }
    clearBoxRefs(doc);
    boxSeq = 0;
    layoutPassId++;
    intrinsicCache = new Map();

    /* 根字體大小（rem 基準）：html 元素優先 */
    var htmlEl = doc && doc.documentElement ? doc.documentElement : null;
    var rootInherited = shallowCopy(ROOT_DEFAULTS);
    var rootFontSize = 16;
    if (htmlEl && htmlEl !== root) {
      var htmlStyle = effectiveStyle(htmlEl, rootInherited);
      var htmlFont = fontFromStyle(htmlStyle, 16, {
        viewportWidth: vw, viewportHeight: vh, rootFontSize: 16
      });
      rootFontSize = htmlFont.fontSize;
      INHERITED_PROPS.forEach(function (p) {
        if (htmlStyle[p] != null) rootInherited[p] = htmlStyle[p];
      });
    }
    var style = effectiveStyle(root, rootInherited);
    if (!style.display || displayOf(style, root) === 'inline') {
      style = shallowCopy(style);
      style.display = 'block';
    }
    var env = {
      viewportWidth: vw,
      viewportHeight: vh,
      scrollY: isNum(opts.scrollY) ? opts.scrollY : 0,
      rootFontSize: rootFontSize,
      cbWidth: vw,
      cbHeight: vh,
      inherited: rootInherited,
      parentFontSize: rootFontSize,
      floats: [],
      absQueue: [],
      positionedBox: null,
      currentBox: null,
      depth: 0,
      doc: doc
    };
    var font = fontFromStyle(style, rootFontSize, env);
    if (tagOf(root) === 'html' || !htmlEl) rootFontSize = font.fontSize;
    env.rootFontSize = rootFontSize;

    var rootTopMargin = collapsedTopMargin(root, style, font, env, vw);
    var rootBox = layoutElement(root, style, font, env, {
      originX: 0,
      originY: Math.max(0, rootTopMargin),
      cbWidth: vw,
      cbHeight: vh,
      isRoot: true
    });
    var layoutHeight = rootBox.y + rootBox.height +
      Math.max(0, rootBox._effBottomMargin || 0);
    /* 初始 containing block 的絕對定位子孫 */
    if (env.absQueue.length) {
      var icbHeight = isNum(opts.viewportHeight) ? vh :
        Math.max(vh, layoutHeight);
      processAbsQueue(env.absQueue, null, {
        x: 0, y: 0, width: vw, height: icbHeight
      }, env);
      collectBoxes(rootBox).forEach(function (b) {
        if (b.position === 'absolute') {
          layoutHeight = Math.max(layoutHeight,
            b.y + b.height + b.margin.bottom);
        }
      });
    }
    finalizeOverflow(rootBox);
    if (doc && typeof doc === 'object') {
      doc._rootBox = rootBox;
      doc._layoutHeight = layoutHeight;
      doc._layoutWidth = vw;
      doc._viewportHeight = vh;
    }
    intrinsicCache = null;
    return rootBox;
  }

  /* ---------------- 額外查詢輔助 ---------------- */

  function getBoxModel(box) {
    if (!box) return null;
    return {
      margin: {
        x: box.x - box.margin.left, y: box.y - box.margin.top,
        width: box.width + box.margin.left + box.margin.right,
        height: box.height + box.margin.top + box.margin.bottom
      },
      border: { x: box.x, y: box.y, width: box.width, height: box.height },
      padding: {
        x: box.x + box.border.left, y: box.y + box.border.top,
        width: box.width - box.border.left - box.border.right,
        height: box.height - box.border.top - box.border.bottom
      },
      content: {
        x: box.contentX, y: box.contentY,
        width: box.contentWidth, height: box.contentHeight
      }
    };
  }

  function serializeBoxTree(box, maxDepth) {
    if (!box) return null;
    maxDepth = isNum(maxDepth) ? maxDepth : 100;
    function walk(b, depth) {
      var out = {
        type: b.type,
        tag: b.tag || undefined,
        x: fmtNum(b.x), y: fmtNum(b.y),
        width: fmtNum(b.width), height: fmtNum(b.height),
        contentX: fmtNum(b.contentX), contentY: fmtNum(b.contentY),
        contentWidth: fmtNum(b.contentWidth),
        contentHeight: fmtNum(b.contentHeight)
      };
      if (b.marker) out.marker = b.marker.text;
      if (b.text) out.text = b.text;
      if (b.lines && b.lines.length) out.lineCount = b.lines.length;
      if (depth < maxDepth && b.children.length) {
        out.children = b.children.map(function (c) {
          return walk(c, depth + 1);
        });
      }
      return out;
    }
    return walk(box, 0);
  }

  function layoutStats(rootBox) {
    var stats = {
      totalBoxes: 0, byType: {}, maxDepth: 0,
      lineCount: 0, textItems: 0, floatCount: 0,
      absoluteCount: 0, fixedCount: 0, overflowCount: 0
    };
    (function walk(box, depth) {
      if (!box) return;
      stats.totalBoxes++;
      stats.byType[box.type] = (stats.byType[box.type] || 0) + 1;
      stats.maxDepth = Math.max(stats.maxDepth, depth);
      if (box.lines) {
        stats.lineCount += box.lines.length;
        box.lines.forEach(function (line) {
          line.items.forEach(function (it) {
            if (it.text != null) stats.textItems++;
          });
        });
      }
      if (box.float !== 'none') stats.floatCount++;
      if (box.position === 'absolute') stats.absoluteCount++;
      if (box.position === 'fixed') stats.fixedCount++;
      if (box.clip) stats.overflowCount++;
      box.children.forEach(function (c) { walk(c, depth + 1); });
    })(rootBox, 0);
    return stats;
  }

  /* 文字命中測試：回傳最接近的字元偏移（供選取/游標近似） */
  function hitTestText(rootBox, x, y) {
    var best = null;
    var bestDist = Infinity;
    collectBoxes(rootBox).forEach(function (box) {
      if (!box.lines) return;
      box.lines.forEach(function (line) {
        if (y < line.y - 2 || y > line.y + line.height + 2) return;
        line.items.forEach(function (item) {
          if (item.text == null) return;
          var dist = Math.abs(y - item.baselineY);
          if (x < item.x - 20 || x > item.x + item.width + 20) return;
          if (dist < bestDist) {
            bestDist = dist;
            var offset = 0;
            var accX = item.x;
            var points = codePointsOf(item.text);
            for (var i = 0; i < points.length; i++) {
              var w = charWidth(points[i].ch, item.font);
              if (x < accX + w / 2) break;
              accX += w;
              offset += points[i].ch.length;
            }
            best = {
              box: box, line: line, item: item,
              node: item.node, offset: offset,
              text: item.text
            };
          }
        });
      });
    });
    return best;
  }

  function findBoxById(rootBox, id) {
    var all = collectBoxes(rootBox);
    for (var i = 0; i < all.length; i++) {
      if (all[i].idAttr === id) return all[i];
    }
    return null;
  }
  function findBoxesByTag(rootBox, tag) {
    var t = lowerStr(tag);
    return collectBoxes(rootBox).filter(function (b) { return b.tag === t; });
  }
  function findBoxesByClass(rootBox, className) {
    return collectBoxes(rootBox).filter(function (b) {
      return b.className && b.className.split(/\s+/).indexOf(className) >= 0;
    });
  }

  /* 攤平所有文字片段（繪圖團隊可直接逐段 drawText） */
  function getTextRuns(rootBox) {
    var runs = [];
    collectBoxes(rootBox).forEach(function (box) {
      if (!box.lines) return;
      box.lines.forEach(function (line) {
        line.items.forEach(function (item) {
          if (item.text == null || item.text === '') return;
          runs.push({
            text: item.text,
            x: item.x, y: item.y,
            width: item.width, height: item.height,
            baselineY: item.baselineY,
            font: item.font, color: item.color,
            node: item.node, box: box, line: line
          });
        });
      });
    });
    return runs;
  }
  function getLineBoxes(rootBox) {
    var lines = [];
    collectBoxes(rootBox).forEach(function (box) {
      (box.lines || []).forEach(function (line) {
        lines.push({ box: box, line: line });
      });
    });
    return lines;
  }

  /* 排版健檢：水平溢出、零尺寸、超出視口等問題清單 */
  function auditLayout(rootBox, viewportWidth) {
    var issues = [];
    collectBoxes(rootBox).forEach(function (box) {
      var label = box.tag ? '<' + box.tag + '>' : box.type;
      if (isNum(viewportWidth) && box.position !== 'fixed' &&
          box.x + box.width > viewportWidth + 0.5 &&
          box.type !== 'text' && box.type !== 'inline') {
        issues.push({
          kind: 'horizontal-overflow', box: box,
          message: label + ' 右緣 ' + fmtNum(box.x + box.width) +
            ' 超出視口寬度 ' + viewportWidth
        });
      }
      if (box.x < -0.5 && box.position !== 'absolute' &&
          box.position !== 'fixed' && box.type !== 'text') {
        issues.push({
          kind: 'negative-x', box: box,
          message: label + ' x 為負值 ' + fmtNum(box.x)
        });
      }
      if (box.scrollWidth > box.clientWidth + 1 &&
          box.overflowX === 'visible' && box.children.length) {
        issues.push({
          kind: 'content-overflow-x', box: box,
          message: label + ' 內容寬 ' + box.scrollWidth +
            ' 大於可視寬 ' + box.clientWidth
        });
      }
      if (box.scrollHeight > box.clientHeight + 1 &&
          box.overflowY === 'visible' && box.children.length &&
          box.type !== 'inline' && box.type !== 'text') {
        issues.push({
          kind: 'content-overflow-y', box: box,
          message: label + ' 內容高 ' + box.scrollHeight +
            ' 大於可視高 ' + box.clientHeight
        });
      }
      if (box.lines) {
        box.lines.forEach(function (line, idx) {
          if (line.width > line.availWidth + 1 &&
              box.overflowX === 'visible') {
            issues.push({
              kind: 'line-overflow', box: box,
              message: label + ' 第 ' + idx + ' 行寬 ' +
                fmtNum(line.width) + ' 超出可用寬 ' +
                fmtNum(line.availWidth)
            });
          }
        });
      }
    });
    return issues;
  }

  /* ---------------- 公開 API ---------------- */

  B.layout = {
    version: VERSION,
    layout: layout,
    measureText: measureText,
    charWidth: charWidth,
    lineHeightOf: lineHeightOf,
    intrinsicWidth: intrinsicWidth,
    boxAt: boxAt,
    collectBoxes: collectBoxes,
    dumpBoxTree: dumpBoxTree,
    paintOrder: paintOrder,
    findBoxes: findBoxes,
    boxForNode: boxForNode,
    findBoxById: findBoxById,
    findBoxesByTag: findBoxesByTag,
    findBoxesByClass: findBoxesByClass,
    getBoxModel: getBoxModel,
    serializeBoxTree: serializeBoxTree,
    layoutStats: layoutStats,
    hitTestText: hitTestText,
    getTextRuns: getTextRuns,
    getLineBoxes: getLineBoxes,
    auditLayout: auditLayout,
    parseLength: parseLength,
    fontFromStyle: fontFromStyle,
    formatCounter: formatCounter,
    markerTextFor: markerTextFor,
    _internals: {
      splitWords: splitWords,
      tokenizeText: tokenizeText,
      parseContentValue: parseContentValue,
      collectInlineItems: collectInlineItems,
      collapsedTopMargin: collapsedTopMargin,
      collapseMargins: collapseMargins,
      effectiveStyle: effectiveStyle,
      replacedNaturalSize: replacedNaturalSize,
      parseFlexShorthand: parseFlexShorthand,
      resolveEdges: resolveEdges,
      codePointWidthEm: codePointWidthEm
    }
  };
})();
