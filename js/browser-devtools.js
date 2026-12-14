/* WhiskyBoss Everything — browser-devtools.js
 * 迷你瀏覽器 DevTools：元素樹／樣式級聯／盒模型、主控台 REPL、網路、
 * 效能（示意推導）、無障礙與 SEO 稽核、原始碼檢視、inspect 輔助。
 * 純 script、無模組無相依、ES2019；純模型可在 Node vm headless 執行，
 * DOM UI 以 typeof document 把關。介面文字 zh-TW，class 前綴 kb-dt-。
 * 契約：B.devtools，其中 B = KOS.browser；tab 形狀見 B.runtime。
 */
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  var B = KOS.browser = KOS.browser || {};

  /* ================= 一、基礎工具 ================= */

  function isObj(v) { return v !== null && typeof v === 'object'; }
  function isFn(v) { return typeof v === 'function'; }
  function isArr(v) { return Array.isArray(v); }
  function hasOwn(o, k) {
    return isObj(o) && Object.prototype.hasOwnProperty.call(o, k);
  }
  function clamp(v, lo, hi) {
    v = Number(v);
    if (!isFinite(v)) v = lo;
    if (hi < lo) hi = lo;
    return v < lo ? lo : (v > hi ? hi : v);
  }
  function round2(v) {
    v = Number(v);
    if (!isFinite(v)) return 0;
    return Math.round(v * 100) / 100;
  }
  function escHtml(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function truncate(s, max) {
    s = String(s === null || s === undefined ? '' : s);
    max = max || 80;
    if (s.length <= max) return s;
    if (max <= 1) return '…';
    return s.slice(0, max - 1) + '…';
  }
  function collapseWs(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/[\s\u00a0]+/g, ' ').trim();
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function formatClock(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '--:--:--';
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' +
      pad2(d.getSeconds()) + '.' +
      String(d.getMilliseconds()).padStart(3, '0');
  }
  function formatBytes(n) {
    n = Number(n) || 0;
    if (n < 0) n = 0;
    if (n < 1024) return Math.round(n) + ' B';
    var units = ['KB', 'MB', 'GB', 'TB'];
    var v = n, i = -1;
    do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
    return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' ' + units[i];
  }
  function formatMs(ms) {
    ms = Number(ms) || 0;
    if (ms < 1) return ms.toFixed(2) + ' ms';
    if (ms < 1000) return (Math.round(ms * 10) / 10) + ' ms';
    return (ms / 1000).toFixed(2) + ' s';
  }
  function formatNumber(n) {
    n = Number(n);
    if (!isFinite(n)) return '—';
    try { return n.toLocaleString('zh-TW'); }
    catch (e) { return String(n); }
  }
  function formatPercent(part, total) {
    if (!total) return '0%';
    return (Math.round(part / total * 1000) / 10) + '%';
  }
  // 解析 CSS 長度：'12px' / '1.5em' / '50%' / 數字 / 'auto'。
  // em/rem 以 16px、% 以 base 換算（base 未給時回傳 0 並標記 approx）。
  function parseLength(v, base) {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    if (v === null || v === undefined) return 0;
    var s = String(v).trim().toLowerCase();
    if (!s || s === 'auto' || s === 'none' || s === 'normal' ||
        s === 'initial' || s === 'inherit' || s === 'unset') return 0;
    var m = /^(-?[\d.]+)(px|em|rem|%|pt|vh|vw)?$/.exec(s);
    if (!m) {
      var f = parseFloat(s);
      return isFinite(f) ? f : 0;
    }
    var num = parseFloat(m[1]);
    var unit = m[2] || 'px';
    if (unit === 'px') return num;
    if (unit === 'em' || unit === 'rem') return num * 16;
    if (unit === 'pt') return num * 96 / 72;
    if (unit === '%') return base ? num / 100 * base : 0;
    if (unit === 'vh' || unit === 'vw') return base ? num / 100 * base : num;
    return num;
  }
  function firstDefined() {
    for (var i = 0; i < arguments.length; i++) {
      if (arguments[i] !== undefined && arguments[i] !== null) {
        return arguments[i];
      }
    }
    return undefined;
  }
  function toArray(v) {
    if (!v) return [];
    if (isArr(v)) return v.slice();
    if (typeof v.length === 'number') {
      var out = [];
      for (var i = 0; i < v.length; i++) out.push(v[i]);
      return out;
    }
    return [v];
  }
  function uniq(list) {
    var seen = {}, out = [];
    list.forEach(function (x) {
      var k = String(x);
      if (!seen[k]) { seen[k] = 1; out.push(x); }
    });
    return out;
  }
  function groupBy(list, keyFn) {
    var map = {};
    (list || []).forEach(function (item) {
      var k = keyFn(item);
      if (!map[k]) map[k] = [];
      map[k].push(item);
    });
    return map;
  }
  function sumBy(list, fn) {
    var s = 0;
    (list || []).forEach(function (x) { s += Number(fn(x)) || 0; });
    return s;
  }
  function debounce(fn, wait) {
    var timer = null;
    return function () {
      var args = arguments, self = this;
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () {
        timer = null;
        fn.apply(self, args);
      }, wait || 120);
    };
  }

  /* ================= 二、顏色解析與對比 ================= */

  var NAMED_COLORS = {
    black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0],
    green: [0, 128, 0], blue: [0, 0, 255], yellow: [255, 255, 0],
    gray: [128, 128, 128], grey: [128, 128, 128],
    silver: [192, 192, 192], maroon: [128, 0, 0], purple: [128, 0, 128],
    fuchsia: [255, 0, 255], lime: [0, 255, 0], olive: [128, 128, 0],
    navy: [0, 0, 128], teal: [0, 128, 128], aqua: [0, 255, 255],
    orange: [255, 165, 0], pink: [255, 192, 203], brown: [165, 42, 42],
    coral: [255, 127, 80], gold: [255, 215, 0], indigo: [75, 0, 130],
    ivory: [255, 255, 240], khaki: [240, 230, 140],
    lavender: [230, 230, 250], salmon: [250, 128, 114],
    skyblue: [135, 206, 235], steelblue: [70, 130, 180],
    tomato: [255, 99, 71], turquoise: [64, 224, 208],
    violet: [238, 130, 238], crimson: [220, 20, 60],
    darkgray: [169, 169, 169], darkgrey: [169, 169, 169],
    lightgray: [211, 211, 211], lightgrey: [211, 211, 211],
    dimgray: [105, 105, 105], slategray: [112, 128, 144],
    whitesmoke: [245, 245, 245], snow: [255, 250, 250],
    beige: [245, 245, 220], mintcream: [245, 255, 250],
    royalblue: [65, 105, 225], seagreen: [46, 139, 87],
    forestgreen: [34, 139, 34], darkblue: [0, 0, 139],
    darkgreen: [0, 100, 0], darkred: [139, 0, 0],
    midnightblue: [25, 25, 112], rebeccapurple: [102, 51, 153],
    transparent: [0, 0, 0, 0]
  };
  // 回傳 {r,g,b,a}（a 0..1）或 null。
  function parseColor(v) {
    if (!v) return null;
    if (isObj(v) && typeof v.r === 'number') {
      return { r: v.r, g: v.g || 0, b: v.b || 0,
        a: v.a === undefined ? 1 : v.a };
    }
    var s = String(v).trim().toLowerCase();
    if (!s || s === 'inherit' || s === 'initial' || s === 'currentcolor' ||
        s === 'unset' || s === 'none') return null;
    if (NAMED_COLORS[s]) {
      var n = NAMED_COLORS[s];
      return { r: n[0], g: n[1], b: n[2], a: n.length > 3 ? n[3] : 1 };
    }
    var hex = /^#([0-9a-f]{3,8})$/.exec(s);
    if (hex) {
      var h = hex[1];
      if (h.length === 3 || h.length === 4) {
        return {
          r: parseInt(h[0] + h[0], 16), g: parseInt(h[1] + h[1], 16),
          b: parseInt(h[2] + h[2], 16),
          a: h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1
        };
      }
      if (h.length === 6 || h.length === 8) {
        return {
          r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16),
          b: parseInt(h.slice(4, 6), 16),
          a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
        };
      }
      return null;
    }
    var rgb = /^rgba?\(([^)]+)\)$/.exec(s);
    if (rgb) {
      var parts = rgb[1].split(/[\s,/]+/).filter(Boolean);
      if (parts.length < 3) return null;
      function chan(p) {
        if (p.slice(-1) === '%') return Math.round(parseFloat(p) * 2.55);
        return Math.round(parseFloat(p));
      }
      var a = 1;
      if (parts.length > 3) {
        a = parts[3].slice(-1) === '%'
          ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
      }
      return { r: chan(parts[0]), g: chan(parts[1]), b: chan(parts[2]),
        a: isFinite(a) ? clamp(a, 0, 1) : 1 };
    }
    var hsl = /^hsla?\(([^)]+)\)$/.exec(s);
    if (hsl) {
      var hp = hsl[1].split(/[\s,/]+/).filter(Boolean);
      if (hp.length < 3) return null;
      var hue = ((parseFloat(hp[0]) % 360) + 360) % 360 / 360;
      var sat = clamp(parseFloat(hp[1]) / 100, 0, 1);
      var lig = clamp(parseFloat(hp[2]) / 100, 0, 1);
      var ha = hp.length > 3 ? parseFloat(hp[3]) : 1;
      if (hp[3] && hp[3].slice(-1) === '%') ha = parseFloat(hp[3]) / 100;
      function hue2rgb(p, q, t) {
        if (t < 0) t += 1;
        if (t > 1) t -= 1;
        if (t < 1 / 6) return p + (q - p) * 6 * t;
        if (t < 1 / 2) return q;
        if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
        return p;
      }
      var r, g, b;
      if (sat === 0) { r = g = b = lig; }
      else {
        var q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
        var p = 2 * lig - q;
        r = hue2rgb(p, q, hue + 1 / 3);
        g = hue2rgb(p, q, hue);
        b = hue2rgb(p, q, hue - 1 / 3);
      }
      return { r: Math.round(r * 255), g: Math.round(g * 255),
        b: Math.round(b * 255), a: isFinite(ha) ? clamp(ha, 0, 1) : 1 };
    }
    return null;
  }
  function colorToCss(c) {
    if (!c) return 'transparent';
    if (c.a !== undefined && c.a < 1) {
      return 'rgba(' + c.r + ', ' + c.g + ', ' + c.b + ', ' +
        round2(c.a) + ')';
    }
    return 'rgb(' + c.r + ', ' + c.g + ', ' + c.b + ')';
  }
  // 將半透明前景疊到不透明背景上。
  function compositeOver(fg, bg) {
    if (!fg) return bg;
    if (!bg || fg.a >= 1) return { r: fg.r, g: fg.g, b: fg.b, a: 1 };
    var a = fg.a;
    return {
      r: Math.round(fg.r * a + bg.r * (1 - a)),
      g: Math.round(fg.g * a + bg.g * (1 - a)),
      b: Math.round(fg.b * a + bg.b * (1 - a)), a: 1
    };
  }
  function relativeLuminance(c) {
    if (!c) return 0;
    function lin(v) {
      v = v / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  }
  // WCAG 對比比值 1..21；任一色無法解析回傳 null。
  function contrastRatio(fgValue, bgValue) {
    var fg = parseColor(fgValue);
    var bg = parseColor(bgValue);
    if (!fg || !bg) return null;
    var bgSolid = bg.a < 1
      ? compositeOver(bg, { r: 255, g: 255, b: 255, a: 1 }) : bg;
    var fgSolid = compositeOver(fg, bgSolid);
    var l1 = relativeLuminance(fgSolid);
    var l2 = relativeLuminance(bgSolid);
    var hi = Math.max(l1, l2), lo = Math.min(l1, l2);
    return round2((hi + 0.05) / (lo + 0.05));
  }
  function contrastGrade(ratio, isLargeText) {
    if (ratio === null || ratio === undefined) return '未知';
    var aa = isLargeText ? 3 : 4.5;
    var aaa = isLargeText ? 4.5 : 7;
    if (ratio >= aaa) return 'AAA';
    if (ratio >= aa) return 'AA';
    return '不足';
  }

  /* ================= 三、迷你 DOM 存取層 =================
   * 節點形狀：{nodeType, tagName, localName, attributes, childNodes,
   * parentNode, getAttribute, _computed, _specified, _matchedRules, _box}
   * attributes 可能是陣列 [{name,value}]、物件 map 或 NamedNodeMap 形。
   */

  var NODE_ELEMENT = 1, NODE_TEXT = 3, NODE_COMMENT = 8, NODE_DOCUMENT = 9;
  var VOID_TAGS = {};
  ('area base br col embed hr img input link meta param source track wbr')
    .split(' ').forEach(function (t) { VOID_TAGS[t] = 1; });

  function isNode(v) {
    return isObj(v) && typeof v.nodeType === 'number';
  }
  function isElement(node) {
    return isNode(node) && node.nodeType === NODE_ELEMENT;
  }
  function tagOf(node) {
    if (!node) return '';
    var t = node.localName || node.tagName || node.nodeName || '';
    return String(t).toLowerCase();
  }
  function childNodesOf(node) {
    if (!node) return [];
    if (isArr(node.childNodes)) return node.childNodes;
    if (node.childNodes && typeof node.childNodes.length === 'number') {
      return toArray(node.childNodes);
    }
    if (isArr(node.children)) return node.children;
    return [];
  }
  function elementChildrenOf(node) {
    return childNodesOf(node).filter(isElement);
  }
  function attrMap(node) {
    var out = {};
    if (!node) return out;
    var attrs = node.attributes;
    if (isArr(attrs)) {
      attrs.forEach(function (a) {
        if (a && a.name !== undefined) {
          out[String(a.name).toLowerCase()] =
            a.value === undefined || a.value === null ? '' : String(a.value);
        }
      });
    } else if (attrs && typeof attrs.length === 'number' &&
        attrs[0] && attrs[0].name !== undefined) {
      for (var i = 0; i < attrs.length; i++) {
        out[String(attrs[i].name).toLowerCase()] =
          attrs[i].value === undefined ? '' : String(attrs[i].value);
      }
    } else if (isObj(attrs)) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        out[k.toLowerCase()] =
          v === undefined || v === null ? '' : String(v);
      });
    }
    // 常見反射屬性補齊（真 DOM / stub 可能只給 id、className）。
    if (out.id === undefined && node.id) out.id = String(node.id);
    if (out['class'] === undefined && node.className &&
        typeof node.className === 'string') {
      out['class'] = node.className;
    }
    return out;
  }
  function getAttr(node, name) {
    if (!node || !name) return null;
    name = String(name).toLowerCase();
    if (isFn(node.getAttribute)) {
      try {
        var v = node.getAttribute(name);
        if (v !== null && v !== undefined) return String(v);
      } catch (e) { /* 落到 attributes */ }
    }
    var map = attrMap(node);
    return hasOwn(map, name) ? map[name] : null;
  }
  function hasAttr(node, name) { return getAttr(node, name) !== null; }
  function classListOf(node) {
    var c = getAttr(node, 'class');
    if (!c) return [];
    return c.split(/\s+/).filter(Boolean);
  }
  function textOf(node) {
    if (!node) return '';
    if (node.nodeType === NODE_TEXT || node.nodeType === NODE_COMMENT) {
      return String(firstDefined(node.nodeValue, node.data, node.text, ''));
    }
    if (typeof node.textContent === 'string' &&
        !childNodesOf(node).length) {
      return node.textContent;
    }
    var out = '';
    childNodesOf(node).forEach(function (ch) { out += textOf(ch); });
    if (out) return out;
    return typeof node.textContent === 'string' ? node.textContent : '';
  }
  function directTextOf(node) {
    var out = '';
    childNodesOf(node).forEach(function (ch) {
      if (ch.nodeType === NODE_TEXT) out += textOf(ch);
    });
    return out;
  }
  function walkNodes(root, fn, opts) {
    opts = opts || {};
    var max = opts.maxNodes || 100000;
    var count = 0;
    var stack = [{ node: root, depth: 0 }];
    while (stack.length && count < max) {
      var item = stack.pop();
      if (!item.node) continue;
      count++;
      var keep = fn(item.node, item.depth);
      if (keep === false) continue;
      var kids = childNodesOf(item.node);
      for (var i = kids.length - 1; i >= 0; i--) {
        stack.push({ node: kids[i], depth: item.depth + 1 });
      }
    }
    return count;
  }
  function descendants(root, predicate) {
    var out = [];
    walkNodes(root, function (node, depth) {
      if (depth > 0 && (!predicate || predicate(node))) out.push(node);
    });
    return out;
  }
  function findAllByTag(root, tag) {
    tag = String(tag).toLowerCase();
    var out = [];
    walkNodes(root, function (node) {
      if (isElement(node) && tagOf(node) === tag) out.push(node);
    });
    return out;
  }
  function findFirstByTag(root, tag) {
    var list = findAllByTag(root, tag);
    return list.length ? list[0] : null;
  }
  function ancestorsOf(node, includeSelf) {
    var out = [];
    var cur = includeSelf ? node : (node && node.parentNode);
    var guard = 0;
    while (cur && guard++ < 1000) {
      out.push(cur);
      cur = cur.parentNode;
    }
    return out;
  }
  function documentElementOf(doc) {
    if (!doc) return null;
    if (doc.documentElement) return doc.documentElement;
    if (isElement(doc)) return doc;
    var kids = elementChildrenOf(doc);
    return kids.length ? kids[0] : null;
  }
  function bodyOf(doc) {
    if (!doc) return null;
    if (doc.body) return doc.body;
    return findFirstByTag(doc, 'body');
  }
  function headOf(doc) {
    if (!doc) return null;
    if (doc.head) return doc.head;
    return findFirstByTag(doc, 'head');
  }
  function countNodes(root) {
    var stats = { total: 0, elements: 0, text: 0, comments: 0,
      withBox: 0, maxDepth: 0, byTag: {} };
    if (!root) return stats;
    walkNodes(root, function (node, depth) {
      stats.total++;
      if (depth > stats.maxDepth) stats.maxDepth = depth;
      if (node.nodeType === NODE_ELEMENT) {
        stats.elements++;
        var t = tagOf(node);
        stats.byTag[t] = (stats.byTag[t] || 0) + 1;
        if (node._box) stats.withBox++;
      } else if (node.nodeType === NODE_TEXT) stats.text++;
      else if (node.nodeType === NODE_COMMENT) stats.comments++;
    });
    return stats;
  }
  function computedOf(node) {
    if (!node) return {};
    if (isObj(node._computed)) return node._computed;
    if (isObj(node.computedStyle)) return node.computedStyle;
    return {};
  }
  function computedValue(node, prop) {
    var c = computedOf(node);
    if (hasOwn(c, prop)) return c[prop];
    // camelCase 備援（backgroundColor 等）。
    var camel = prop.replace(/-([a-z])/g, function (_, ch) {
      return ch.toUpperCase();
    });
    if (hasOwn(c, camel)) return c[camel];
    return undefined;
  }
  // 往祖先找第一個非透明背景色（對比檢查用）。
  function effectiveBackground(node) {
    var chain = ancestorsOf(node, true);
    for (var i = 0; i < chain.length; i++) {
      var bg = computedValue(chain[i], 'background-color');
      var parsed = parseColor(bg);
      if (parsed && parsed.a > 0) {
        if (parsed.a >= 1) return colorToCss(parsed);
        // 半透明：繼續往上疊，最後疊白。
        var under = { r: 255, g: 255, b: 255, a: 1 };
        for (var j = i + 1; j < chain.length; j++) {
          var p2 = parseColor(computedValue(chain[j], 'background-color'));
          if (p2 && p2.a >= 1) { under = p2; break; }
        }
        return colorToCss(compositeOver(parsed, under));
      }
    }
    return 'rgb(255, 255, 255)';
  }

  /* ================= 四、節點標籤與元素樹模型 ================= */

  var LABEL_ATTRS = ['id', 'class', 'name', 'type', 'href', 'src', 'alt',
    'title', 'role', 'aria-label', 'placeholder', 'value', 'for', 'lang'];
  function attrsSummary(node, opts) {
    opts = opts || {};
    if (!isElement(node)) return '';
    var map = attrMap(node);
    var keys = Object.keys(map);
    if (!keys.length) return '';
    keys.sort(function (a, b) {
      var ia = LABEL_ATTRS.indexOf(a), ib = LABEL_ATTRS.indexOf(b);
      if (ia === -1) ia = 99;
      if (ib === -1) ib = 99;
      return ia - ib || (a < b ? -1 : 1);
    });
    var max = opts.maxAttrs || 4;
    var parts = [];
    keys.slice(0, max).forEach(function (k) {
      var v = map[k];
      if (k === 'id') parts.push('#' + v);
      else if (k === 'class') {
        parts.push('.' + v.split(/\s+/).filter(Boolean).join('.'));
      } else if (v === '') parts.push(k);
      else parts.push(k + '="' + truncate(v, opts.maxValue || 32) + '"');
    });
    if (keys.length > max) parts.push('…+' + (keys.length - max));
    return parts.join(' ');
  }
  function nodeLabel(node, opts) {
    opts = opts || {};
    if (!node) return '(null)';
    if (node.nodeType === NODE_TEXT) {
      var t = collapseWs(textOf(node));
      return t ? '"' + truncate(t, opts.maxText || 48) + '"' : '(空白文字)';
    }
    if (node.nodeType === NODE_COMMENT) {
      return '<!--' + truncate(collapseWs(textOf(node)), 40) + '-->';
    }
    if (node.nodeType === NODE_DOCUMENT) return '#document';
    if (node.nodeType === 10) return '<!DOCTYPE html>';
    if (isElement(node)) {
      var tag = tagOf(node) || 'element';
      var summary = attrsSummary(node, opts);
      var label = '<' + tag + (summary ? ' ' + summary : '') + '>';
      if (opts.withText) {
        var direct = collapseWs(directTextOf(node));
        if (direct) label += ' ' + truncate(direct, 40);
      }
      return label;
    }
    return String(node.nodeName || ('nodeType ' + node.nodeType));
  }
  // 簡短選擇器：tag#id.class（麵包屑與複製用）。
  function shortSelector(node) {
    if (!isElement(node)) return nodeLabel(node);
    var s = tagOf(node);
    var id = getAttr(node, 'id');
    if (id) s += '#' + id;
    var classes = classListOf(node);
    if (classes.length) s += '.' + classes.slice(0, 3).join('.');
    return s;
  }
  function isNthOfTypeNeeded(node) {
    var parent = node && node.parentNode;
    if (!parent) return false;
    var tag = tagOf(node);
    var same = elementChildrenOf(parent).filter(function (sib) {
      return tagOf(sib) === tag;
    });
    return same.length > 1;
  }
  function nthOfTypeIndex(node) {
    var parent = node && node.parentNode;
    if (!parent) return 1;
    var tag = tagOf(node), idx = 0;
    var kids = elementChildrenOf(parent);
    for (var i = 0; i < kids.length; i++) {
      if (tagOf(kids[i]) === tag) idx++;
      if (kids[i] === node) return idx;
    }
    return idx || 1;
  }
  // 產生盡量唯一、可讀的 CSS 選擇器路徑。
  function cssPathOf(node) {
    if (!isElement(node)) return '';
    var parts = [];
    var cur = node, guard = 0;
    while (cur && isElement(cur) && guard++ < 100) {
      var id = getAttr(cur, 'id');
      if (id && /^[A-Za-z_][\w-]*$/.test(id)) {
        parts.unshift('#' + id);
        break;
      }
      var seg = tagOf(cur);
      var classes = classListOf(cur).filter(function (c) {
        return /^[A-Za-z_][\w-]*$/.test(c);
      });
      if (classes.length) seg += '.' + classes.slice(0, 2).join('.');
      if (isNthOfTypeNeeded(cur)) {
        seg += ':nth-of-type(' + nthOfTypeIndex(cur) + ')';
      }
      parts.unshift(seg);
      if (seg === 'html' || seg === 'body') break;
      cur = cur.parentNode;
    }
    return parts.join(' > ');
  }
  function xpathOf(node) {
    if (!isElement(node)) return '';
    var parts = [], cur = node, guard = 0;
    while (cur && isElement(cur) && guard++ < 100) {
      parts.unshift(tagOf(cur) + '[' + nthOfTypeIndex(cur) + ']');
      cur = cur.parentNode;
    }
    return '/' + parts.join('/');
  }
  function breadcrumbModel(node) {
    return ancestorsOf(node, true).reverse()
      .filter(function (n) { return isElement(n); })
      .map(function (n) {
        return { node: n, label: shortSelector(n), tag: tagOf(n) };
      });
  }
  /**
   * buildTreeModel(node, opts) -> 樹模型節點：
   * {node,label,tag,attrsSummary,children,collapsed,depth,nodeType,
   *  childCount,hasElementChildren,textPreview}
   * opts: {maxDepth=Infinity, skipWhitespace=true, includeComments=false,
   *        collapseDepth=3（超過此深度預設收合）, maxChildren}
   */
  function buildTreeModel(node, opts) {
    opts = opts || {};
    var maxDepth = opts.maxDepth === undefined ? Infinity : opts.maxDepth;
    var skipWs = opts.skipWhitespace !== false;
    var includeComments = !!opts.includeComments;
    var collapseDepth = opts.collapseDepth === undefined
      ? 3 : opts.collapseDepth;
    function visible(child) {
      if (child.nodeType === NODE_COMMENT) return includeComments;
      if (child.nodeType === NODE_TEXT && skipWs) {
        return collapseWs(textOf(child)) !== '';
      }
      return true;
    }
    function build(current, depth) {
      if (!current) return null;
      var kids = childNodesOf(current).filter(visible);
      var model = {
        node: current,
        label: nodeLabel(current),
        tag: isElement(current) ? tagOf(current) : null,
        attrsSummary: isElement(current) ? attrsSummary(current) : '',
        nodeType: current.nodeType,
        depth: depth,
        children: [],
        childCount: kids.length,
        hasElementChildren: kids.some(isElement),
        collapsed: depth >= collapseDepth && kids.length > 0,
        textPreview: isElement(current)
          ? truncate(collapseWs(directTextOf(current)), 60) : '',
        truncated: false
      };
      if (depth >= maxDepth) {
        model.truncated = kids.length > 0;
        return model;
      }
      var limit = opts.maxChildren || Infinity;
      kids.slice(0, limit).forEach(function (child) {
        var built = build(child, depth + 1);
        if (built) model.children.push(built);
      });
      if (kids.length > limit) model.truncated = true;
      return model;
    }
    return build(node, 0);
  }
  function flattenTreeModel(model, opts) {
    opts = opts || {};
    var out = [];
    (function visit(m) {
      if (!m) return;
      out.push(m);
      if (m.collapsed && !opts.expandAll) return;
      m.children.forEach(visit);
    })(model);
    return out;
  }
  function findInTreeModel(model, node) {
    if (!model) return null;
    if (model.node === node) return model;
    for (var i = 0; i < model.children.length; i++) {
      var found = findInTreeModel(model.children[i], node);
      if (found) return found;
    }
    return null;
  }
  // 展開到目標節點的所有祖先模型（選取時用），回傳是否找到。
  function expandTreeTo(model, node) {
    if (!model) return false;
    if (model.node === node) return true;
    for (var i = 0; i < model.children.length; i++) {
      if (expandTreeTo(model.children[i], node)) {
        model.collapsed = false;
        return true;
      }
    }
    return false;
  }
  function searchTreeModel(model, query) {
    var q = String(query || '').trim().toLowerCase();
    if (!q || !model) return [];
    var out = [];
    (function visit(m) {
      var hay = (m.label + ' ' + (m.tag || '') + ' ' +
        m.attrsSummary + ' ' + m.textPreview).toLowerCase();
      if (hay.indexOf(q) !== -1) out.push(m);
      m.children.forEach(visit);
    })(model);
    return out;
  }
  function treeStats(model) {
    var stats = { rows: 0, elements: 0, text: 0, maxDepth: 0 };
    (function visit(m) {
      if (!m) return;
      stats.rows++;
      if (m.nodeType === NODE_ELEMENT) stats.elements++;
      if (m.nodeType === NODE_TEXT) stats.text++;
      if (m.depth > stats.maxDepth) stats.maxDepth = m.depth;
      m.children.forEach(visit);
    })(model);
    return stats;
  }

  /* ================= 五、盒模型 ================= */

  function sideValues(computed, prefix, base) {
    // 支援 padding-top / border-top-width / margin-left 等。
    function one(side) {
      var keys = prefix === 'border'
        ? ['border-' + side + '-width', 'border-width']
        : [prefix + '-' + side, prefix];
      for (var i = 0; i < keys.length; i++) {
        var v = computed[keys[i]];
        if (v !== undefined) {
          // shorthand 可能含多值，取對應位置。
          var parts = String(v).trim().split(/\s+/);
          if (parts.length === 1) return parseLength(parts[0], base);
          var idx = { top: 0, right: parts.length > 1 ? 1 : 0,
            bottom: parts.length > 2 ? 2 : 0,
            left: parts.length > 3 ? 3 : (parts.length > 1 ? 1 : 0) }[side];
          return parseLength(parts[idx], base);
        }
      }
      return 0;
    }
    return { top: one('top'), right: one('right'),
      bottom: one('bottom'), left: one('left') };
  }
  function sidesFromBox(box, key) {
    var v = box && box[key];
    if (!v) return null;
    if (typeof v === 'number') {
      return { top: v, right: v, bottom: v, left: v };
    }
    if (isObj(v)) {
      return { top: Number(v.top) || 0, right: Number(v.right) || 0,
        bottom: Number(v.bottom) || 0, left: Number(v.left) || 0 };
    }
    return null;
  }
  /**
   * boxModelOf(el) -> {content:{w,h}, padding:{top,right,bottom,left},
   * border, margin, total:{w,h}, borderBox:{w,h}, x, y, boxSizing,
   * position, display}
   * 優先序：_box 明確尺寸 > _computed 推導。_box 支援多種形狀：
   * {x,y,width,height}（border-box）、{contentWidth,contentHeight}、
   * {content:{w,h},padding,border,margin}、{w,h}。
   */
  function boxModelOf(el) {
    var empty = { top: 0, right: 0, bottom: 0, left: 0 };
    if (!el) {
      return { content: { w: 0, h: 0 }, padding: empty, border: empty,
        margin: empty, total: { w: 0, h: 0 }, borderBox: { w: 0, h: 0 },
        x: 0, y: 0, boxSizing: 'content-box', display: '', position: '' };
    }
    var box = isObj(el._box) ? el._box : {};
    var computed = computedOf(el);
    var baseW = Number(firstDefined(box.width, box.w,
      box.contentWidth)) || 0;
    var padding = sidesFromBox(box, 'padding') ||
      sideValues(computed, 'padding', baseW);
    var border = sidesFromBox(box, 'border') ||
      sideValues(computed, 'border', baseW);
    var margin = sidesFromBox(box, 'margin') ||
      sideValues(computed, 'margin', baseW);
    var padX = padding.left + padding.right;
    var padY = padding.top + padding.bottom;
    var borX = border.left + border.right;
    var borY = border.top + border.bottom;
    var marX = margin.left + margin.right;
    var marY = margin.top + margin.bottom;
    var boxSizing = String(firstDefined(
      computed['box-sizing'], computed.boxSizing, 'content-box'));
    var contentW, contentH;
    if (box.content && typeof box.content.w === 'number') {
      contentW = box.content.w;
      contentH = box.content.h || 0;
    } else if (typeof box.contentWidth === 'number') {
      contentW = box.contentWidth;
      contentH = box.contentHeight || 0;
    } else if (typeof firstDefined(box.width, box.w) === 'number') {
      // width 視為 border-box 寬（layout 產物慣例）。
      contentW = Math.max(0, firstDefined(box.width, box.w) - padX - borX);
      contentH = Math.max(0,
        (firstDefined(box.height, box.h) || 0) - padY - borY);
    } else {
      var cw = parseLength(firstDefined(computed.width, 'auto'), 0);
      var ch = parseLength(firstDefined(computed.height, 'auto'), 0);
      if (boxSizing === 'border-box') {
        contentW = Math.max(0, cw - padX - borX);
        contentH = Math.max(0, ch - padY - borY);
      } else {
        contentW = cw;
        contentH = ch;
      }
    }
    var borderBoxW = contentW + padX + borX;
    var borderBoxH = contentH + padY + borY;
    return {
      content: { w: round2(contentW), h: round2(contentH) },
      padding: padding, border: border, margin: margin,
      borderBox: { w: round2(borderBoxW), h: round2(borderBoxH) },
      total: { w: round2(borderBoxW + marX), h: round2(borderBoxH + marY) },
      x: round2(Number(firstDefined(box.x, box.left, 0)) || 0),
      y: round2(Number(firstDefined(box.y, box.top, 0)) || 0),
      boxSizing: boxSizing,
      display: String(firstDefined(computed.display, '')),
      position: String(firstDefined(computed.position, 'static')),
      zIndex: firstDefined(computed['z-index'], computed.zIndex, 'auto')
    };
  }
  function highlightBoxOf(el) {
    if (!el || !el._box) return null;
    var model = boxModelOf(el);
    return { x: model.x, y: model.y,
      w: model.borderBox.w, h: model.borderBox.h,
      margin: model.margin, padding: model.padding,
      label: shortSelector(el) + ' ' +
        Math.round(model.borderBox.w) + '×' +
        Math.round(model.borderBox.h) };
  }
  function isVisibleBox(el) {
    if (!el) return false;
    var display = computedValue(el, 'display');
    if (display === 'none') return false;
    var visibility = computedValue(el, 'visibility');
    if (visibility === 'hidden' || visibility === 'collapse') return false;
    var opacity = computedValue(el, 'opacity');
    if (opacity !== undefined && Number(opacity) === 0) return false;
    return true;
  }
  function isOffscreen(el, viewport) {
    if (!el || !el._box || !viewport) return false;
    var m = boxModelOf(el);
    return m.x + m.borderBox.w < 0 || m.y + m.borderBox.h < 0 ||
      m.x > viewport.w || m.y > viewport.h;
  }

  /* ================= 六、樣式級聯模型 ================= */

  var INHERITED_PROPS = {};
  ('color font-family font-size font-style font-weight font-variant ' +
   'line-height letter-spacing word-spacing text-align text-indent ' +
   'text-transform white-space visibility cursor direction ' +
   'list-style-type list-style-position border-collapse border-spacing ' +
   'caption-side empty-cells quotes tab-size hyphens overflow-wrap ' +
   'word-break text-shadow').split(' ')
    .forEach(function (p) { INHERITED_PROPS[p] = 1; });

  var ORIGIN_RANK = {
    'user-agent': 0, ua: 0, user: 1, author: 2, inline: 3,
    animation: 4, transition: 5
  };
  function originRank(origin) {
    var key = String(origin || 'author').toLowerCase();
    return hasOwn(ORIGIN_RANK, key) ? ORIGIN_RANK[key] : 2;
  }
  function normalizeSpecificity(spec, selectorText) {
    if (isArr(spec)) {
      return [Number(spec[0]) || 0, Number(spec[1]) || 0,
        Number(spec[2]) || 0];
    }
    if (isObj(spec)) {
      return [Number(firstDefined(spec.a, spec.ids, 0)) || 0,
        Number(firstDefined(spec.b, spec.classes, 0)) || 0,
        Number(firstDefined(spec.c, spec.types, spec.elements, 0)) || 0];
    }
    if (typeof spec === 'number') return [0, 0, spec];
    if (selectorText) return specificityOf(selectorText);
    return [0, 0, 0];
  }
  function compareSpecificity(a, b) {
    for (var i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return 0;
  }
  function formatSpecificity(spec) {
    var s = normalizeSpecificity(spec);
    return '(' + s[0] + ', ' + s[1] + ', ' + s[2] + ')';
  }
  // 選擇器特異度計算（教學版：處理 :where/:is/:not/:has 取最大、
  // 偽元素計入 type、屬性與偽類計入 class）。
  function specificityOf(selector) {
    var s = String(selector || '');
    // 多重選擇器取最大的一組。
    var groups = splitTopLevel(s, ',');
    if (groups.length > 1) {
      var best = [0, 0, 0];
      groups.forEach(function (g) {
        var sp = specificityOf(g);
        if (compareSpecificity(sp, best) > 0) best = sp;
      });
      return best;
    }
    var a = 0, b = 0, c = 0;
    var rest = s;
    // :where(...) 不計分，整段移除。
    rest = removeFunctional(rest, 'where', function () { return ''; });
    // :is/:not/:has/:matches 取參數中最大特異度。
    ['is', 'not', 'has', 'matches'].forEach(function (name) {
      rest = removeFunctional(rest, name, function (inner) {
        var sp = specificityOf(inner);
        a += sp[0]; b += sp[1]; c += sp[2];
        return ' ';
      });
    });
    // 字串與屬性內容先遮掉，避免誤計。
    rest = rest.replace(/"[^"]*"|'[^']*'/g, '""');
    var attrCount = (rest.match(/\[[^\]]*\]/g) || []).length;
    b += attrCount;
    rest = rest.replace(/\[[^\]]*\]/g, ' ');
    var idCount = (rest.match(/#[\w-]+/g) || []).length;
    a += idCount;
    rest = rest.replace(/#[\w-]+/g, ' ');
    var classCount = (rest.match(/\.[\w-]+/g) || []).length;
    b += classCount;
    rest = rest.replace(/\.[\w-]+/g, ' ');
    var pseudoEl = (rest.match(/::[\w-]+/g) || []).length;
    c += pseudoEl;
    rest = rest.replace(/::[\w-]+(\([^)]*\))?/g, ' ');
    var pseudoClass = (rest.match(/:[\w-]+/g) || []).length;
    b += pseudoClass;
    rest = rest.replace(/:[\w-]+(\([^)]*\))?/g, ' ');
    rest.split(/[\s>+~*]+/).forEach(function (tok) {
      if (/^[A-Za-z][\w-]*$/.test(tok)) c++;
    });
    return [a, b, c];
  }
  function splitTopLevel(s, sep) {
    var out = [], depth = 0, cur = '', inStr = null;
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (inStr) {
        cur += ch;
        if (ch === inStr) inStr = null;
        continue;
      }
      if (ch === '"' || ch === "'") { inStr = ch; cur += ch; continue; }
      if (ch === '(' || ch === '[') depth++;
      if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      if (ch === sep && depth === 0) { out.push(cur); cur = ''; continue; }
      cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  }
  function removeFunctional(s, name, replacer) {
    var needle = ':' + name + '(';
    var out = '', i = 0;
    while (i < s.length) {
      var idx = s.toLowerCase().indexOf(needle, i);
      if (idx === -1) { out += s.slice(i); break; }
      out += s.slice(i, idx);
      var depth = 0, j = idx + needle.length - 1, start = j + 1;
      for (; j < s.length; j++) {
        if (s[j] === '(') depth++;
        else if (s[j] === ')') {
          depth--;
          if (depth === 0) break;
        }
      }
      out += replacer(s.slice(start, j));
      i = j + 1;
    }
    return out;
  }
  // 解析宣告區塊字串 "color: red; margin: 0 !important"。
  function parseDeclarations(text) {
    var out = [];
    if (!text) return out;
    if (isArr(text)) {
      text.forEach(function (d) {
        if (!d) return;
        if (typeof d === 'string') {
          out = out.concat(parseDeclarations(d));
        } else {
          out.push({
            property: String(firstDefined(d.property, d.name, ''))
              .toLowerCase(),
            value: String(firstDefined(d.value, '')),
            important: !!(d.important || d.priority === 'important')
          });
        }
      });
      return out.filter(function (d) { return d.property; });
    }
    if (isObj(text)) {
      Object.keys(text).forEach(function (k) {
        var v = text[k];
        if (isObj(v)) {
          out.push({ property: k.toLowerCase(),
            value: String(firstDefined(v.value, '')),
            important: !!v.important });
        } else {
          var raw = String(v);
          var important = /!important\s*$/i.test(raw);
          out.push({ property: k.toLowerCase(),
            value: raw.replace(/!important\s*$/i, '').trim(),
            important: important });
        }
      });
      return out;
    }
    splitTopLevel(String(text), ';').forEach(function (chunk) {
      var idx = chunk.indexOf(':');
      if (idx === -1) return;
      var prop = chunk.slice(0, idx).trim().toLowerCase();
      var value = chunk.slice(idx + 1).trim();
      if (!prop) return;
      var important = /!important\s*$/i.test(value);
      value = value.replace(/!important\s*$/i, '').trim();
      out.push({ property: prop, value: value, important: important });
    });
    return out;
  }
  function declarationsOfRule(entry) {
    if (!entry) return [];
    var rule = entry.rule || entry;
    var raw = firstDefined(rule.declarations, rule.style,
      rule.properties, entry.declarations, entry.style);
    if (raw !== undefined) return parseDeclarations(raw);
    if (B.css && isFn(B.css.declarationsToCss) && rule.cssText) {
      return parseDeclarations(rule.cssText);
    }
    if (rule.cssText) return parseDeclarations(rule.cssText);
    return [];
  }
  function selectorTextOf(entry) {
    if (!entry) return '';
    var rule = entry.rule || entry;
    return String(firstDefined(entry.selectorText, entry.selector,
      rule.selectorText, rule.selector, '(未知選擇器)'));
  }
  // 級聯比較鍵：important > origin > inline > specificity > 順序。
  function cascadeKey(decl, origin, specificity, order, isInline) {
    return {
      important: decl.important ? 1 : 0,
      origin: originRank(origin),
      inline: isInline ? 1 : 0,
      specificity: specificity,
      order: order
    };
  }
  function compareCascadeKeys(x, y) {
    if (x.important !== y.important) return x.important - y.important;
    // !important 時 origin 順序反轉（簡化：UA important 最高）。
    if (x.important) {
      if (x.origin !== y.origin) return y.origin - x.origin;
    } else if (x.origin !== y.origin) {
      return x.origin - y.origin;
    }
    if (x.inline !== y.inline) return x.inline - y.inline;
    var sp = compareSpecificity(x.specificity, y.specificity);
    if (sp !== 0) return sp;
    return x.order - y.order;
  }
  /**
   * stylesModel(el) -> {matched, inline, computed, inherited, winners}
   * matched: [{selectorText,specificity,origin,declarations:
   *   [{property,value,important,overridden}]}]（依級聯強度由強到弱）
   * computed: [{property,value}] 依屬性名排序
   * inherited: [{property,value,from}] 來自祖先的繼承值
   */
  function stylesModel(el) {
    var result = { matched: [], inline: [], computed: [],
      inherited: [], winners: {} };
    if (!el) return result;
    var entries = isArr(el._matchedRules) ? el._matchedRules : [];
    var candidates = []; // {decl, key, bucket, index}
    entries.forEach(function (entry, order) {
      var selectorText = selectorTextOf(entry);
      var rule = entry.rule || entry;
      var specificity = normalizeSpecificity(
        firstDefined(entry.specificity, rule.specificity), selectorText);
      var origin = String(firstDefined(entry.origin, rule.origin,
        'author'));
      var declarations = declarationsOfRule(entry).map(function (d) {
        return { property: d.property, value: d.value,
          important: !!d.important, overridden: false };
      });
      var bucket = { selectorText: selectorText,
        specificity: specificity, origin: origin,
        declarations: declarations, order: order,
        source: firstDefined(entry.source, rule.source, null) };
      result.matched.push(bucket);
      declarations.forEach(function (d) {
        candidates.push({ decl: d,
          key: cascadeKey(d, origin, specificity, order, false) });
      });
    });
    // inline style：style 屬性優先，其次 _specified。
    var inlineDecls = parseDeclarations(getAttr(el, 'style') || '');
    if (!inlineDecls.length && el._specified) {
      inlineDecls = parseDeclarations(el._specified);
    }
    result.inline = inlineDecls.map(function (d) {
      return { property: d.property, value: d.value,
        important: !!d.important, overridden: false };
    });
    result.inline.forEach(function (d, i) {
      candidates.push({ decl: d,
        key: cascadeKey(d, 'inline', [0, 0, 0], 100000 + i, true) });
    });
    // 每個屬性找贏家，其餘標記 overridden。
    var byProp = groupBy(candidates, function (c) { return c.decl.property; });
    Object.keys(byProp).forEach(function (prop) {
      var list = byProp[prop].slice().sort(function (x, y) {
        return compareCascadeKeys(x.key, y.key);
      });
      var winner = list[list.length - 1];
      list.forEach(function (c) {
        c.decl.overridden = c !== winner;
      });
      result.winners[prop] = { value: winner.decl.value,
        important: winner.decl.important };
    });
    // matched 依最強宣告排序（DevTools 慣例：贏家在上）。
    result.matched.sort(function (x, y) {
      var rx = originRank(x.origin), ry = originRank(y.origin);
      if (rx !== ry) return ry - rx;
      var sp = compareSpecificity(y.specificity, x.specificity);
      if (sp !== 0) return sp;
      return y.order - x.order;
    });
    var computed = computedOf(el);
    result.computed = Object.keys(computed).sort().map(function (prop) {
      return { property: prop, value: String(computed[prop]) };
    });
    // 繼承：可繼承屬性、自身未指定、且祖先有值。
    var specifiedProps = {};
    candidates.forEach(function (c) { specifiedProps[c.decl.property] = 1; });
    Object.keys(INHERITED_PROPS).forEach(function (prop) {
      if (specifiedProps[prop]) return;
      var own = computed[prop];
      var chain = ancestorsOf(el, false);
      for (var i = 0; i < chain.length; i++) {
        var ancVal = computedValue(chain[i], prop);
        if (ancVal !== undefined && String(ancVal) !== '') {
          result.inherited.push({
            property: prop,
            value: String(firstDefined(own, ancVal)),
            from: shortSelector(chain[i])
          });
          break;
        }
      }
    });
    result.inherited.sort(function (x, y) {
      return x.property < y.property ? -1 : 1;
    });
    return result;
  }
  function cascadeExplanation(el, property) {
    var model = stylesModel(el);
    var rows = [];
    model.matched.forEach(function (bucket) {
      bucket.declarations.forEach(function (d) {
        if (d.property === property) {
          rows.push({ source: bucket.selectorText, origin: bucket.origin,
            specificity: bucket.specificity, value: d.value,
            important: d.important, overridden: d.overridden });
        }
      });
    });
    model.inline.forEach(function (d) {
      if (d.property === property) {
        rows.push({ source: 'element.style', origin: 'inline',
          specificity: [0, 0, 0], value: d.value,
          important: d.important, overridden: d.overridden });
      }
    });
    var winner = rows.filter(function (r) { return !r.overridden; })[0];
    return { property: property, rows: rows,
      winner: winner || null,
      computed: computedValue(el, property) };
  }

  /* ================= 七、主控台值格式化 ================= */

  function typeTag(v) {
    if (v === null) return 'null';
    if (v === undefined) return 'undefined';
    if (isArr(v)) return 'array';
    if (isNode(v)) return 'node';
    if (v instanceof Date) return 'date';
    if (v instanceof RegExp) return 'regexp';
    if (v instanceof Error) return 'error';
    if (typeof Map !== 'undefined' && v instanceof Map) return 'map';
    if (typeof Set !== 'undefined' && v instanceof Set) return 'set';
    return typeof v;
  }
  function formatPrimitive(v) {
    if (v === null) return 'null';
    if (v === undefined) return 'undefined';
    if (typeof v === 'string') return "'" + v + "'";
    if (typeof v === 'number') {
      if (Number.isNaN(v)) return 'NaN';
      if (v === Infinity) return 'Infinity';
      if (v === -Infinity) return '-Infinity';
      if (Object.is(v, -0)) return '-0';
      return String(v);
    }
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (typeof v === 'bigint') return String(v) + 'n';
    if (typeof v === 'symbol') return String(v);
    return String(v);
  }
  function functionLabel(fn) {
    var name = fn.name || '(匿名)';
    var src = '';
    try { src = Function.prototype.toString.call(fn); } catch (e) { }
    var isClass = /^class[\s{]/.test(src);
    var head = src.split('{')[0].trim();
    if (head.length > 60) head = truncate(head, 60);
    return (isClass ? 'class ' : 'ƒ ') + name +
      (head && !isClass ? ' ' + truncate(head.replace(/^function\s*/, ''), 48) : '');
  }
  function constructorName(v) {
    if (!isObj(v)) return '';
    try {
      var proto = Object.getPrototypeOf(v);
      if (proto && proto.constructor && proto.constructor.name &&
          proto.constructor.name !== 'Object') {
        return proto.constructor.name;
      }
    } catch (e) { }
    return '';
  }
  /**
   * formatValue(v, opts{maxDepth=2,maxItems=12,maxString=200})
   * 循環安全；DOM 節點顯示標籤；物件/陣列給一行預覽。
   */
  function formatValue(v, opts) {
    opts = opts || {};
    var maxDepth = opts.maxDepth === undefined ? 2 : opts.maxDepth;
    var maxItems = opts.maxItems === undefined ? 12 : opts.maxItems;
    var maxString = opts.maxString || 200;
    function fmt(value, depth, seen) {
      var tag = typeTag(value);
      if (tag === 'string') {
        return "'" + truncate(value, maxString) + "'";
      }
      if (tag === 'number' || tag === 'boolean' || tag === 'bigint' ||
          tag === 'symbol' || tag === 'null' || tag === 'undefined') {
        return formatPrimitive(value);
      }
      if (tag === 'function') return functionLabel(value);
      if (tag === 'date') {
        return isNaN(value.getTime()) ? 'Invalid Date'
          : 'Date(' + value.toISOString() + ')';
      }
      if (tag === 'regexp') return String(value);
      if (tag === 'error') {
        return value.name + ': ' + value.message;
      }
      if (tag === 'node') return nodeLabel(value, { withText: true });
      if (seen.indexOf(value) !== -1) return '[循環參照]';
      if (depth >= maxDepth) {
        if (tag === 'array') return 'Array(' + value.length + ')';
        if (tag === 'map') return 'Map(' + value.size + ')';
        if (tag === 'set') return 'Set(' + value.size + ')';
        var cn = constructorName(value);
        return (cn ? cn + ' ' : '') + '{…}';
      }
      var nextSeen = seen.concat([value]);
      if (tag === 'array') {
        if (!value.length) return '[]';
        var items = value.slice(0, maxItems).map(function (item) {
          return fmt(item, depth + 1, nextSeen);
        });
        if (value.length > maxItems) {
          items.push('… +' + (value.length - maxItems) + ' 項');
        }
        return '[' + items.join(', ') + ']';
      }
      if (tag === 'map') {
        var entries = [];
        value.forEach(function (val, key) {
          if (entries.length < maxItems) {
            entries.push(fmt(key, depth + 1, nextSeen) + ' => ' +
              fmt(val, depth + 1, nextSeen));
          }
        });
        if (value.size > maxItems) entries.push('…');
        return 'Map(' + value.size + ') {' + entries.join(', ') + '}';
      }
      if (tag === 'set') {
        var vals = [];
        value.forEach(function (val) {
          if (vals.length < maxItems) {
            vals.push(fmt(val, depth + 1, nextSeen));
          }
        });
        if (value.size > maxItems) vals.push('…');
        return 'Set(' + value.size + ') {' + vals.join(', ') + '}';
      }
      var keys = Object.keys(value);
      if (!keys.length) {
        var emptyName = constructorName(value);
        return (emptyName ? emptyName + ' ' : '') + '{}';
      }
      var shown = keys.slice(0, maxItems).map(function (k) {
        var val;
        try { val = value[k]; }
        catch (e) { return k + ': [getter 錯誤]'; }
        return k + ': ' + fmt(val, depth + 1, nextSeen);
      });
      if (keys.length > maxItems) {
        shown.push('… +' + (keys.length - maxItems) + ' 個屬性');
      }
      var name = constructorName(value);
      return (name ? name + ' ' : '') + '{' + shown.join(', ') + '}';
    }
    try { return fmt(v, 0, []); }
    catch (e) { return '[無法格式化: ' + (e && e.message) + ']'; }
  }
  // 可展開的樹狀模型（Console 物件檢視用）。
  function formatValueTree(v, opts) {
    opts = opts || {};
    var maxDepth = opts.maxDepth === undefined ? 4 : opts.maxDepth;
    function build(value, key, depth, seen) {
      var tag = typeTag(value);
      var node = { key: key, type: tag,
        label: formatValue(value, { maxDepth: 1 }),
        children: [], expandable: false };
      if (!isObj(value) && typeof value !== 'function') return node;
      if (tag === 'node' || tag === 'date' || tag === 'regexp' ||
          tag === 'error') {
        if (tag === 'error' && value.stack) {
          node.children.push({ key: 'stack', type: 'string',
            label: String(value.stack), children: [], expandable: false });
          node.expandable = true;
        }
        return node;
      }
      if (seen.indexOf(value) !== -1) {
        node.label = '[循環參照]';
        return node;
      }
      if (depth >= maxDepth) {
        node.expandable = true;
        return node;
      }
      var nextSeen = seen.concat([value]);
      var entries = [];
      if (tag === 'array') {
        value.slice(0, 100).forEach(function (item, i) {
          entries.push([String(i), item]);
        });
        entries.push(['length', value.length]);
      } else if (tag === 'map') {
        var mi = 0;
        value.forEach(function (val, k) {
          if (mi < 100) entries.push([formatValue(k), val]);
          mi++;
        });
      } else if (tag === 'set') {
        var si = 0;
        value.forEach(function (val) {
          if (si < 100) entries.push([String(si), val]);
          si++;
        });
      } else {
        Object.keys(value).slice(0, 100).forEach(function (k) {
          var val;
          try { val = value[k]; }
          catch (e) { val = '[getter 錯誤]'; }
          entries.push([k, val]);
        });
      }
      node.children = entries.map(function (pair) {
        return build(pair[1], pair[0], depth + 1, nextSeen);
      });
      node.expandable = node.children.length > 0;
      return node;
    }
    return build(v, opts.key || '', 0, []);
  }
  function consoleLevelMeta(level) {
    var map = {
      log: { label: 'log', color: '#d4d4d4', icon: '›' },
      info: { label: 'info', color: '#6cb6ff', icon: 'ℹ' },
      warn: { label: 'warn', color: '#e8c547', icon: '⚠' },
      warning: { label: 'warn', color: '#e8c547', icon: '⚠' },
      error: { label: 'error', color: '#ff6b6b', icon: '✕' },
      debug: { label: 'debug', color: '#9a9a9a', icon: '🐞' },
      trace: { label: 'trace', color: '#b48ead', icon: '↳' },
      table: { label: 'table', color: '#7ee0a3', icon: '▦' },
      group: { label: 'group', color: '#d4d4d4', icon: '▸' },
      assert: { label: 'assert', color: '#ff6b6b', icon: '!' },
      result: { label: 'result', color: '#7ee0a3', icon: '←' },
      input: { label: 'input', color: '#8aa8ff', icon: '›' }
    };
    return map[String(level || 'log').toLowerCase()] || map.log;
  }
  function normalizeConsoleEntry(entry) {
    if (!entry) return { level: 'log', text: '', time: null, args: [] };
    if (typeof entry === 'string') {
      return { level: 'log', text: entry, time: null, args: [entry] };
    }
    var args = isArr(entry.args) ? entry.args
      : (entry.value !== undefined ? [entry.value] : []);
    var text = entry.text !== undefined ? String(entry.text)
      : args.map(function (a) { return formatValue(a); }).join(' ');
    return {
      level: String(entry.level || 'log').toLowerCase(),
      text: text,
      time: firstDefined(entry.time, entry.timestamp, null),
      args: args,
      stack: entry.stack || null,
      source: entry.source || null
    };
  }
  function consoleSummary(log) {
    var counts = { total: 0, log: 0, info: 0, warn: 0, error: 0,
      debug: 0, other: 0 };
    (log || []).forEach(function (entry) {
      var e = normalizeConsoleEntry(entry);
      counts.total++;
      if (hasOwn(counts, e.level)) counts[e.level]++;
      else if (e.level === 'warning') counts.warn++;
      else counts.other++;
    });
    return counts;
  }
  function filterConsoleLog(log, opts) {
    opts = opts || {};
    var levels = opts.levels ? toArray(opts.levels) : null;
    var query = String(opts.query || '').toLowerCase();
    return (log || []).map(normalizeConsoleEntry).filter(function (e) {
      if (levels && levels.indexOf(e.level) === -1 &&
          !(e.level === 'warning' && levels.indexOf('warn') !== -1)) {
        return false;
      }
      if (query && e.text.toLowerCase().indexOf(query) === -1) return false;
      return true;
    });
  }

  /* ================= 八、網路模型 ================= */

  var NETWORK_TYPES = ['document', 'stylesheet', 'script', 'image',
    'font', 'xhr', 'fetch', 'media', 'websocket', 'other'];
  function guessNetworkType(entry) {
    var declared = String(firstDefined(entry && entry.type, ''))
      .toLowerCase();
    if (NETWORK_TYPES.indexOf(declared) !== -1) return declared;
    if (declared === 'css') return 'stylesheet';
    if (declared === 'js') return 'script';
    if (declared === 'img') return 'image';
    var url = String((entry && entry.url) || '').toLowerCase()
      .split('?')[0];
    if (/\.(css)$/.test(url)) return 'stylesheet';
    if (/\.(m?js)$/.test(url)) return 'script';
    if (/\.(png|jpe?g|gif|svg|webp|avif|ico)$/.test(url)) return 'image';
    if (/\.(woff2?|ttf|otf|eot)$/.test(url)) return 'font';
    if (/\.(mp4|webm|mp3|wav|ogg)$/.test(url)) return 'media';
    if (/\.(html?|php|aspx?)$/.test(url) || url.slice(-1) === '/') {
      return 'document';
    }
    return 'other';
  }
  function statusClass(status) {
    var s = Number(status) || 0;
    if (s === 0) return 'failed';
    if (s >= 200 && s < 300) return '2xx';
    if (s >= 300 && s < 400) return '3xx';
    if (s >= 400 && s < 500) return '4xx';
    if (s >= 500) return '5xx';
    return 'other';
  }
  function statusText(status) {
    var map = { 200: 'OK', 201: 'Created', 204: 'No Content',
      301: 'Moved Permanently', 302: 'Found', 304: 'Not Modified',
      307: 'Temporary Redirect', 308: 'Permanent Redirect',
      400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden',
      404: 'Not Found', 405: 'Method Not Allowed',
      408: 'Request Timeout', 418: "I'm a teapot",
      429: 'Too Many Requests', 500: 'Internal Server Error',
      502: 'Bad Gateway', 503: 'Service Unavailable',
      504: 'Gateway Timeout' };
    var s = Number(status) || 0;
    if (s === 0) return '(失敗)';
    return map[s] || '';
  }
  function normalizeNetworkEntry(entry, index) {
    entry = entry || {};
    var url = String(firstDefined(entry.url, ''));
    var status = Number(firstDefined(entry.status, 0)) || 0;
    return {
      index: index || 0,
      url: url,
      name: urlName(url),
      method: String(firstDefined(entry.method, 'GET')).toUpperCase(),
      status: status,
      statusText: statusText(status),
      statusClass: statusClass(status),
      type: guessNetworkType(entry),
      size: Number(firstDefined(entry.size, entry.bytes,
        entry.transferSize, 0)) || 0,
      timeMs: Number(firstDefined(entry.timeMs, entry.duration,
        entry.time, 0)) || 0,
      startMs: Number(firstDefined(entry.startMs, entry.start, 0)) || 0,
      cached: !!(entry.cached || status === 304),
      failed: status === 0 || status >= 400,
      raw: entry
    };
  }
  function urlName(url) {
    var clean = String(url || '').split('#')[0];
    var noQuery = clean.split('?')[0]
      .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, '');
    var parts = noQuery.split('/').filter(Boolean);
    var name = parts.length ? parts[parts.length - 1] : noQuery;
    try { name = decodeURIComponent(name); } catch (e) { }
    return (!name || name === '/') ? '(根目錄)' : name;
  }
  function urlHost(url) {
    var m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(String(url || ''));
    return m ? m[1] : '(本機)';
  }
  function networkSummary(log) {
    var entries = (log || []).map(normalizeNetworkEntry);
    var byType = {}, byStatus = {}, byHost = {};
    NETWORK_TYPES.forEach(function (t) {
      byType[t] = { count: 0, size: 0, timeMs: 0 };
    });
    ['2xx', '3xx', '4xx', '5xx', 'failed', 'other'].forEach(function (s) {
      byStatus[s] = { count: 0, size: 0 };
    });
    var totalSize = 0, totalTime = 0, slowest = null, largest = null;
    var finishMs = 0;
    entries.forEach(function (e) {
      byType[e.type].count++;
      byType[e.type].size += e.size;
      byType[e.type].timeMs += e.timeMs;
      byStatus[e.statusClass].count++;
      byStatus[e.statusClass].size += e.size;
      var host = urlHost(e.url);
      if (!byHost[host]) byHost[host] = { count: 0, size: 0 };
      byHost[host].count++;
      byHost[host].size += e.size;
      totalSize += e.size;
      totalTime += e.timeMs;
      finishMs = Math.max(finishMs, e.startMs + e.timeMs);
      if (!slowest || e.timeMs > slowest.timeMs) slowest = e;
      if (!largest || e.size > largest.size) largest = e;
    });
    return {
      total: entries.length,
      totalSize: totalSize,
      totalTimeMs: round2(totalTime),
      finishMs: round2(finishMs),
      averageTimeMs: entries.length
        ? round2(totalTime / entries.length) : 0,
      averageSize: entries.length
        ? Math.round(totalSize / entries.length) : 0,
      byType: byType, byStatus: byStatus, byHost: byHost,
      failed: entries.filter(function (e) { return e.failed; }).length,
      cached: entries.filter(function (e) { return e.cached; }).length,
      slowest: slowest, largest: largest,
      entries: entries
    };
  }
  function filterNetwork(log, opts) {
    opts = opts || {};
    var types = opts.types ? toArray(opts.types) : null;
    var query = String(opts.query || '').toLowerCase();
    var onlyFailed = !!opts.onlyFailed;
    var entries = (log || []).map(normalizeNetworkEntry);
    var filtered = entries.filter(function (e) {
      if (types && types.length && types.indexOf(e.type) === -1) {
        return false;
      }
      if (onlyFailed && !e.failed) return false;
      if (query && e.url.toLowerCase().indexOf(query) === -1 &&
          e.method.toLowerCase().indexOf(query) === -1 &&
          String(e.status).indexOf(query) === -1) return false;
      return true;
    });
    if (opts.sortBy) {
      var key = opts.sortBy;
      var dir = opts.sortDir === 'asc' ? 1 : -1;
      filtered.sort(function (x, y) {
        var xv = x[key], yv = y[key];
        if (typeof xv === 'string') return dir * xv.localeCompare(yv);
        return dir * ((xv || 0) - (yv || 0));
      });
    }
    return filtered;
  }
  // 瀑布圖模型：每筆請求在總時間軸上的 left/width 百分比。
  function waterfallModel(log) {
    var summary = networkSummary(log);
    var span = Math.max(summary.finishMs, 1);
    var cursor = 0;
    var rows = summary.entries.map(function (e) {
      var start = e.startMs || cursor;
      cursor = Math.max(cursor, start + e.timeMs * 0.35);
      return {
        entry: e,
        startMs: round2(start),
        endMs: round2(start + e.timeMs),
        leftPct: round2(start / span * 100),
        widthPct: Math.max(0.6, round2(e.timeMs / span * 100))
      };
    });
    return { rows: rows, spanMs: span };
  }

  /* ================= 九、效能模型（示意推導） =================
   * 沒有真實量測管線：由 networkLog、節點數、盒數推導各階段耗時，
   * 全部標示「示意」，公式 deterministic，方便教學與相對比較。
   */

  function performanceModel(tab) {
    tab = tab || {};
    var log = tab.networkLog || [];
    var summary = networkSummary(log);
    var root = firstDefined(tab.doc, tab.rootBox, null);
    var counts = countNodes(root);
    var docEntry = summary.entries.filter(function (e) {
      return e.type === 'document';
    })[0];
    var docTime = docEntry ? docEntry.timeMs : 0;
    var scriptBytes = summary.byType.script.size;
    var styleBytes = summary.byType.stylesheet.size;
    var imageBytes = summary.byType.image.size;
    // 推導係數（示意）：解析 ~ 節點數、樣式 ~ 規則匹配近似、
    // 版面 ~ 盒數、繪製 ~ 盒數與圖片量、腳本 ~ 位元組。
    var parseMs = round2(counts.total * 0.012 + docTime * 0.15);
    var styleMs = round2(counts.elements * 0.02 + styleBytes / 4096);
    var layoutMs = round2(counts.withBox * 0.045 +
      counts.elements * 0.006);
    var paintMs = round2(counts.withBox * 0.03 + imageBytes / 65536);
    var scriptMs = round2(scriptBytes / 8192 +
      summary.byType.script.count * 1.2);
    var networkMs = round2(summary.finishMs ||
      summary.totalTimeMs * 0.6);
    var phases = [
      { id: 'network', label: '網路載入', ms: networkMs,
        color: '#6cb6ff', note: summary.total + ' 個請求' },
      { id: 'parse', label: 'HTML 解析', ms: parseMs,
        color: '#7ee0a3', note: counts.total + ' 個節點' },
      { id: 'style', label: '樣式計算', ms: styleMs,
        color: '#b48ead', note: counts.elements + ' 個元素' },
      { id: 'layout', label: '版面配置', ms: layoutMs,
        color: '#e8c547', note: counts.withBox + ' 個盒子' },
      { id: 'paint', label: '繪製', ms: paintMs,
        color: '#ff9e64', note: formatBytes(imageBytes) + ' 圖片' },
      { id: 'script', label: '腳本執行', ms: scriptMs,
        color: '#ff6b6b', note: formatBytes(scriptBytes) + ' 腳本' }
    ];
    var totalMs = round2(sumBy(phases, function (p) { return p.ms; }));
    phases.forEach(function (p) {
      p.pct = totalMs ? round2(p.ms / totalMs * 100) : 0;
    });
    var domContentLoaded = round2(networkMs * 0.7 + parseMs + styleMs +
      scriptMs * 0.5);
    var loadComplete = round2(Math.max(totalMs, summary.finishMs));
    var firstPaint = round2(networkMs * 0.45 + parseMs * 0.6 + styleMs +
      layoutMs * 0.5);
    var largestContentful = round2(firstPaint + paintMs +
      (summary.largest ? summary.largest.timeMs * 0.4 : 0));
    var budgets = [
      { id: 'requests', label: '請求數', value: summary.total,
        budget: 50, unit: '個' },
      { id: 'size', label: '總傳輸量', value: summary.totalSize,
        budget: 1024 * 1024, unit: 'bytes', format: 'bytes' },
      { id: 'nodes', label: 'DOM 節點', value: counts.total,
        budget: 1500, unit: '個' },
      { id: 'depth', label: 'DOM 深度', value: counts.maxDepth,
        budget: 32, unit: '層' },
      { id: 'scripts', label: '腳本量', value: scriptBytes,
        budget: 300 * 1024, unit: 'bytes', format: 'bytes' },
      { id: 'images', label: '圖片量', value: imageBytes,
        budget: 600 * 1024, unit: 'bytes', format: 'bytes' }
    ];
    budgets.forEach(function (b) {
      b.ratio = b.budget ? round2(b.value / b.budget) : 0;
      b.status = b.ratio <= 0.75 ? 'good'
        : (b.ratio <= 1 ? 'warn' : 'over');
    });
    var score = 100;
    budgets.forEach(function (b) {
      if (b.status === 'warn') score -= 6;
      if (b.status === 'over') score -= 14;
    });
    if (summary.failed) score -= Math.min(20, summary.failed * 4);
    score = clamp(Math.round(score), 0, 100);
    return {
      simulated: true,
      note: '示意數據：由網路紀錄、節點數與盒數推導，非真實量測。',
      phases: phases,
      totalMs: totalMs,
      milestones: [
        { id: 'fp', label: '首次繪製 FP', ms: firstPaint },
        { id: 'dcl', label: 'DOMContentLoaded', ms: domContentLoaded },
        { id: 'lcp', label: '最大內容繪製 LCP', ms: largestContentful },
        { id: 'load', label: '載入完成 Load', ms: loadComplete }
      ],
      counts: counts,
      network: { total: summary.total, totalSize: summary.totalSize,
        failed: summary.failed, finishMs: summary.finishMs },
      budgets: budgets,
      score: score,
      memoryEstimate: {
        domBytes: counts.total * 320,
        note: '示意估計（每節點約 320 bytes）'
      },
      topTags: Object.keys(counts.byTag).map(function (tag) {
        return { tag: tag, count: counts.byTag[tag] };
      }).sort(function (x, y) { return y.count - x.count; }).slice(0, 10)
    };
  }

  /* ================= 十、無障礙稽核 =================
   * 對迷你 DOM 做真實檢查。issue: {id,severity,message,node,selector,
   * detail} severity: error|warning|info。
   */

  function makeIssue(id, severity, message, node, detail) {
    return { id: id, severity: severity, message: message,
      node: node || null,
      selector: node ? cssPathOf(node) : '',
      label: node ? nodeLabel(node) : '',
      detail: detail || '' };
  }
  function accessibleName(node, doc) {
    if (!node) return '';
    var aria = getAttr(node, 'aria-label');
    if (aria && collapseWs(aria)) return collapseWs(aria);
    var labelledBy = getAttr(node, 'aria-labelledby');
    if (labelledBy && doc) {
      var names = labelledBy.split(/\s+/).map(function (id) {
        var target = findById(doc, id);
        return target ? collapseWs(textOf(target)) : '';
      }).filter(Boolean);
      if (names.length) return names.join(' ');
    }
    var title = getAttr(node, 'title');
    if (title && collapseWs(title)) return collapseWs(title);
    if (tagOf(node) === 'img') {
      var alt = getAttr(node, 'alt');
      if (alt !== null) return collapseWs(alt);
    }
    var text = collapseWs(textOf(node));
    if (text) return text;
    // 子圖片 alt 可作為連結/按鈕名稱。
    var imgs = findAllByTag(node, 'img');
    for (var i = 0; i < imgs.length; i++) {
      var a = getAttr(imgs[i], 'alt');
      if (a && collapseWs(a)) return collapseWs(a);
    }
    return '';
  }
  function findById(root, id) {
    var found = null;
    walkNodes(root, function (node) {
      if (!found && isElement(node) && getAttr(node, 'id') === id) {
        found = node;
        return false;
      }
      return undefined;
    });
    return found;
  }
  function labelsForInput(doc, input) {
    var labels = [];
    var id = getAttr(input, 'id');
    if (id && doc) {
      findAllByTag(doc, 'label').forEach(function (label) {
        if (getAttr(label, 'for') === id) labels.push(label);
      });
    }
    ancestorsOf(input, false).forEach(function (anc) {
      if (tagOf(anc) === 'label') labels.push(anc);
    });
    return labels;
  }
  function isHiddenFromAT(node) {
    var chain = ancestorsOf(node, true);
    for (var i = 0; i < chain.length; i++) {
      if (getAttr(chain[i], 'aria-hidden') === 'true') return true;
      if (hasAttr(chain[i], 'hidden')) return true;
      if (computedValue(chain[i], 'display') === 'none') return true;
    }
    return false;
  }
  function a11yAudit(doc) {
    var issues = [];
    if (!doc) {
      return [makeIssue('no-document', 'error', '沒有可稽核的文件', null)];
    }
    var html = documentElementOf(doc);
    if (html && !getAttr(html, 'lang')) {
      issues.push(makeIssue('html-lang', 'warning',
        '<html> 缺少 lang 屬性，螢幕閱讀器無法判斷語言', html));
    }
    var titleEl = findFirstByTag(doc, 'title');
    if (!titleEl || !collapseWs(textOf(titleEl))) {
      issues.push(makeIssue('document-title', 'error',
        '文件缺少 <title> 或標題為空', headOf(doc) || html));
    }
    // 圖片替代文字。
    findAllByTag(doc, 'img').forEach(function (img) {
      var alt = getAttr(img, 'alt');
      var role = getAttr(img, 'role');
      if (alt === null && role !== 'presentation' && role !== 'none' &&
          !isHiddenFromAT(img)) {
        issues.push(makeIssue('img-alt', 'error',
          '圖片缺少 alt 屬性', img,
          'src=' + truncate(getAttr(img, 'src') || '', 60)));
      } else if (alt && /^(image|picture|photo|img|圖片|照片)$/i
          .test(collapseWs(alt))) {
        issues.push(makeIssue('img-alt-generic', 'warning',
          'alt 文字過於籠統（"' + alt + '"），請描述圖片內容', img));
      }
      if (alt && /\.(png|jpe?g|gif|svg)$/i.test(collapseWs(alt))) {
        issues.push(makeIssue('img-alt-filename', 'warning',
          'alt 看起來像檔名，請改為內容描述', img));
      }
    });
    // 表單標籤。
    var labelable = ['input', 'select', 'textarea'];
    labelable.forEach(function (tag) {
      findAllByTag(doc, tag).forEach(function (field) {
        var type = (getAttr(field, 'type') || 'text').toLowerCase();
        if (tag === 'input' && ['hidden', 'submit', 'button', 'reset',
            'image'].indexOf(type) !== -1) return;
        if (isHiddenFromAT(field)) return;
        var hasLabel = labelsForInput(doc, field).length > 0 ||
          !!accessibleName(field, doc) ||
          !!getAttr(field, 'aria-label');
        if (!hasLabel) {
          issues.push(makeIssue('input-label', 'error',
            '表單欄位缺少關聯的 <label> 或 aria-label', field,
            getAttr(field, 'placeholder')
              ? 'placeholder 不能取代 label' : ''));
        }
        if (tag === 'input' && type === 'text' &&
            !getAttr(field, 'autocomplete') &&
            /name|email|tel|address/i.test(
              (getAttr(field, 'name') || '') +
              (getAttr(field, 'id') || ''))) {
          issues.push(makeIssue('input-autocomplete', 'info',
            '個人資料欄位可加上 autocomplete 屬性', field));
        }
      });
    });
    // 按鈕與連結名稱。
    findAllByTag(doc, 'button').forEach(function (btn) {
      if (!accessibleName(btn, doc) && !isHiddenFromAT(btn)) {
        issues.push(makeIssue('button-name', 'error',
          '按鈕沒有可存取名稱（文字或 aria-label）', btn));
      }
    });
    findAllByTag(doc, 'a').forEach(function (link) {
      if (!hasAttr(link, 'href')) return;
      var name = accessibleName(link, doc);
      if (!name && !isHiddenFromAT(link)) {
        issues.push(makeIssue('link-name', 'error',
          '連結沒有可存取名稱（文字、圖片 alt 或 aria-label）', link,
          'href=' + truncate(getAttr(link, 'href') || '', 60)));
      } else if (/^(click here|here|link|more|點此|這裡|連結|更多)$/i
          .test(name)) {
        issues.push(makeIssue('link-text-generic', 'warning',
          '連結文字「' + name + '」無法說明目的地', link));
      }
      if (getAttr(link, 'target') === '_blank' &&
          !/noopener/.test(getAttr(link, 'rel') || '')) {
        issues.push(makeIssue('link-blank-rel', 'info',
          'target="_blank" 連結建議加 rel="noopener"', link));
      }
    });
    // 標題階層。
    var headings = [];
    walkNodes(doc, function (node) {
      if (isElement(node) && /^h[1-6]$/.test(tagOf(node))) {
        headings.push(node);
      }
    });
    var h1s = headings.filter(function (h) { return tagOf(h) === 'h1'; });
    if (!h1s.length) {
      issues.push(makeIssue('heading-h1', 'warning',
        '頁面缺少 <h1> 主標題', bodyOf(doc) || html));
    }
    if (h1s.length > 1) {
      issues.push(makeIssue('heading-h1-multiple', 'info',
        '頁面有 ' + h1s.length + ' 個 <h1>，通常建議只有一個',
        h1s[1]));
    }
    var prevLevel = 0;
    headings.forEach(function (h) {
      var level = Number(tagOf(h).slice(1));
      if (!collapseWs(textOf(h))) {
        issues.push(makeIssue('heading-empty', 'warning',
          '標題元素內容為空', h));
      }
      if (prevLevel && level > prevLevel + 1) {
        issues.push(makeIssue('heading-order', 'warning',
          '標題階層跳級：h' + prevLevel + ' 之後直接出現 h' + level,
          h));
      }
      prevLevel = level;
    });
    // 重複 id。
    var idSeen = {};
    walkNodes(doc, function (node) {
      if (!isElement(node)) return;
      var id = getAttr(node, 'id');
      if (!id) return;
      if (idSeen[id]) {
        issues.push(makeIssue('duplicate-id', 'error',
          'id "' + id + '" 重複出現', node));
      } else {
        idSeen[id] = node;
      }
    });
    // 表格表頭。
    findAllByTag(doc, 'table').forEach(function (table) {
      var rows = findAllByTag(table, 'tr');
      if (rows.length > 1 && !findAllByTag(table, 'th').length) {
        issues.push(makeIssue('table-header', 'warning',
          '資料表格缺少 <th> 表頭儲存格', table));
      }
      if (!findFirstByTag(table, 'caption') &&
          !getAttr(table, 'aria-label')) {
        issues.push(makeIssue('table-caption', 'info',
          '表格可加上 <caption> 說明用途', table));
      }
    });
    // iframe / video / audio。
    findAllByTag(doc, 'iframe').forEach(function (frame) {
      if (!getAttr(frame, 'title')) {
        issues.push(makeIssue('iframe-title', 'warning',
          '<iframe> 缺少 title 屬性', frame));
      }
    });
    ['video', 'audio'].forEach(function (tag) {
      findAllByTag(doc, tag).forEach(function (media) {
        var tracks = findAllByTag(media, 'track');
        var hasCaptions = tracks.some(function (t) {
          return (getAttr(t, 'kind') || '') === 'captions' ||
            (getAttr(t, 'kind') || '') === 'subtitles';
        });
        if (!hasCaptions && hasAttr(media, 'controls')) {
          issues.push(makeIssue('media-captions', 'info',
            '<' + tag + '> 沒有字幕軌道（track kind="captions"）',
            media));
        }
        if (hasAttr(media, 'autoplay') && !hasAttr(media, 'muted')) {
          issues.push(makeIssue('media-autoplay', 'warning',
            '媒體自動播放且未靜音，可能干擾使用者', media));
        }
      });
    });
    // tabindex 與正值。
    walkNodes(doc, function (node) {
      if (!isElement(node)) return;
      var ti = getAttr(node, 'tabindex');
      if (ti !== null && Number(ti) > 0) {
        issues.push(makeIssue('tabindex-positive', 'warning',
          '正值 tabindex（' + ti + '）會打亂自然焦點順序', node));
      }
      var role = getAttr(node, 'role');
      if (role === 'button' && tagOf(node) !== 'button' &&
          ti === null) {
        issues.push(makeIssue('role-button-focus', 'warning',
          'role="button" 元素需要 tabindex 才能以鍵盤操作', node));
      }
    });
    // 對比（有 computed 色彩時才檢查；近似值）。
    var contrastChecked = 0;
    walkNodes(doc, function (node) {
      if (!isElement(node) || contrastChecked >= 400) return;
      var direct = collapseWs(directTextOf(node));
      if (!direct) return;
      var fg = computedValue(node, 'color');
      if (!fg) return;
      contrastChecked++;
      var bg = effectiveBackground(node);
      var ratio = contrastRatio(fg, bg);
      if (ratio === null) return;
      var fontSize = parseLength(computedValue(node, 'font-size'), 16) ||
        16;
      var weight = String(computedValue(node, 'font-weight') || '400');
      var isLarge = fontSize >= 24 ||
        (fontSize >= 18.66 && (weight === 'bold' || Number(weight) >= 700));
      var need = isLarge ? 3 : 4.5;
      if (ratio < need) {
        issues.push(makeIssue('color-contrast', 'warning',
          '文字對比不足：' + ratio + ':1（WCAG AA 需 ' + need +
          ':1，近似計算）', node,
          '前景 ' + fg + '／背景 ' + bg + '／字級 ' + fontSize + 'px'));
      }
    });
    // 觸控目標尺寸（有 _box 時）。
    walkNodes(doc, function (node) {
      if (!isElement(node) || !node._box) return;
      var tag = tagOf(node);
      var interactive = tag === 'button' || tag === 'a' ||
        tag === 'input' || tag === 'select' ||
        getAttr(node, 'role') === 'button';
      if (!interactive) return;
      var m = boxModelOf(node);
      if (m.borderBox.w > 0 && m.borderBox.h > 0 &&
          (m.borderBox.w < 24 || m.borderBox.h < 24)) {
        issues.push(makeIssue('target-size', 'info',
          '互動元素尺寸偏小（' + Math.round(m.borderBox.w) + '×' +
          Math.round(m.borderBox.h) + '），建議至少 24×24', node));
      }
    });
    return sortIssues(issues);
  }
  function sortIssues(issues) {
    var rank = { error: 0, warning: 1, info: 2 };
    return issues.slice().sort(function (x, y) {
      return (rank[x.severity] - rank[y.severity]) ||
        (x.id < y.id ? -1 : 1);
    });
  }
  function auditSummary(issues) {
    var summary = { total: issues.length, error: 0, warning: 0, info: 0,
      byId: {} };
    issues.forEach(function (issue) {
      summary[issue.severity] = (summary[issue.severity] || 0) + 1;
      summary.byId[issue.id] = (summary.byId[issue.id] || 0) + 1;
    });
    summary.score = clamp(100 - summary.error * 10 -
      summary.warning * 4 - summary.info, 0, 100);
    return summary;
  }

  /* ================= 十一、SEO 稽核 ================= */

  function metaContent(doc, name, attr) {
    var found = null;
    findAllByTag(doc, 'meta').forEach(function (meta) {
      var key = getAttr(meta, attr || 'name');
      if (key && key.toLowerCase() === name.toLowerCase()) found = meta;
    });
    return found ? { node: found,
      content: getAttr(found, 'content') || '' } : null;
  }
  function seoAudit(doc) {
    var issues = [];
    if (!doc) {
      return [makeIssue('no-document', 'error', '沒有可稽核的文件', null)];
    }
    var html = documentElementOf(doc);
    var head = headOf(doc);
    var titleEl = findFirstByTag(doc, 'title');
    var title = titleEl ? collapseWs(textOf(titleEl)) : '';
    if (!title) {
      issues.push(makeIssue('seo-title-missing', 'error',
        '缺少 <title>，搜尋結果將無法顯示標題', head || html));
    } else if (title.length < 10) {
      issues.push(makeIssue('seo-title-short', 'warning',
        '標題過短（' + title.length + ' 字），建議 10–60 字', titleEl));
    } else if (title.length > 60) {
      issues.push(makeIssue('seo-title-long', 'warning',
        '標題過長（' + title.length + ' 字），搜尋結果可能截斷',
        titleEl));
    }
    var desc = metaContent(doc, 'description');
    if (!desc || !collapseWs(desc.content)) {
      issues.push(makeIssue('seo-description-missing', 'warning',
        '缺少 meta description，搜尋摘要將由引擎自行擷取',
        head || html));
    } else if (desc.content.length < 50) {
      issues.push(makeIssue('seo-description-short', 'info',
        'meta description 偏短（' + desc.content.length +
        ' 字），建議 50–160 字', desc.node));
    } else if (desc.content.length > 160) {
      issues.push(makeIssue('seo-description-long', 'info',
        'meta description 偏長（' + desc.content.length +
        ' 字），可能被截斷', desc.node));
    }
    var viewport = metaContent(doc, 'viewport');
    if (!viewport) {
      issues.push(makeIssue('seo-viewport-missing', 'warning',
        '缺少 viewport meta，行動裝置版面可能異常', head || html));
    }
    var charset = null;
    findAllByTag(doc, 'meta').forEach(function (meta) {
      if (hasAttr(meta, 'charset')) charset = meta;
    });
    if (!charset) {
      issues.push(makeIssue('seo-charset-missing', 'info',
        '缺少 <meta charset> 宣告', head || html));
    }
    var h1s = findAllByTag(doc, 'h1');
    if (!h1s.length) {
      issues.push(makeIssue('seo-h1-missing', 'warning',
        '缺少 <h1>，不利於搜尋引擎理解主題', bodyOf(doc) || html));
    } else if (h1s.length > 1) {
      issues.push(makeIssue('seo-h1-multiple', 'info',
        '有 ' + h1s.length + ' 個 <h1>，主題可能分散', h1s[1]));
    }
    if (html && !getAttr(html, 'lang')) {
      issues.push(makeIssue('seo-lang-missing', 'info',
        '<html> 缺少 lang，影響語言判定', html));
    }
    var canonical = null;
    findAllByTag(doc, 'link').forEach(function (link) {
      if ((getAttr(link, 'rel') || '').toLowerCase() === 'canonical') {
        canonical = link;
      }
    });
    if (!canonical) {
      issues.push(makeIssue('seo-canonical-missing', 'info',
        '缺少 canonical 連結，重複內容時可能分散權重', head || html));
    }
    var ogTitle = metaContent(doc, 'og:title', 'property');
    var ogDesc = metaContent(doc, 'og:description', 'property');
    var ogImage = metaContent(doc, 'og:image', 'property');
    if (!ogTitle || !ogDesc || !ogImage) {
      var missing = [];
      if (!ogTitle) missing.push('og:title');
      if (!ogDesc) missing.push('og:description');
      if (!ogImage) missing.push('og:image');
      issues.push(makeIssue('seo-og-missing', 'info',
        'Open Graph 不完整，缺少 ' + missing.join('、') +
        '，社群分享預覽可能不佳', head || html));
    }
    var robots = metaContent(doc, 'robots');
    if (robots && /noindex/i.test(robots.content)) {
      issues.push(makeIssue('seo-noindex', 'warning',
        'robots meta 含 noindex，此頁不會被索引', robots.node));
    }
    var imgsNoAlt = findAllByTag(doc, 'img').filter(function (img) {
      return getAttr(img, 'alt') === null;
    });
    if (imgsNoAlt.length) {
      issues.push(makeIssue('seo-img-alt', 'info',
        imgsNoAlt.length + ' 張圖片缺少 alt，圖片搜尋無法理解',
        imgsNoAlt[0]));
    }
    var bodyText = collapseWs(textOf(bodyOf(doc) || doc));
    if (bodyText.length < 200) {
      issues.push(makeIssue('seo-thin-content', 'info',
        '內文偏少（約 ' + bodyText.length + ' 字），內容可能過薄',
        bodyOf(doc) || html));
    }
    var links = findAllByTag(doc, 'a').filter(function (a) {
      return hasAttr(a, 'href');
    });
    var internal = links.filter(function (a) {
      return !/^https?:\/\//i.test(getAttr(a, 'href') || '');
    });
    if (links.length && !internal.length) {
      issues.push(makeIssue('seo-no-internal-links', 'info',
        '沒有站內連結，爬蟲難以探索其他頁面', links[0]));
    }
    return sortIssues(issues);
  }
  function seoFacts(doc) {
    if (!doc) return {};
    var titleEl = findFirstByTag(doc, 'title');
    var desc = metaContent(doc, 'description');
    return {
      title: titleEl ? collapseWs(textOf(titleEl)) : '',
      titleLength: titleEl ? collapseWs(textOf(titleEl)).length : 0,
      description: desc ? desc.content : '',
      descriptionLength: desc ? desc.content.length : 0,
      h1Count: findAllByTag(doc, 'h1').length,
      h2Count: findAllByTag(doc, 'h2').length,
      imageCount: findAllByTag(doc, 'img').length,
      linkCount: findAllByTag(doc, 'a').length,
      wordCount: collapseWs(textOf(bodyOf(doc) || doc)).length
    };
  }

  /* ================= 十二、原始碼模型與高亮 ================= */

  function serializeDocument(tab) {
    if (!tab) return '';
    if (tab.source) return String(tab.source);
    if (tab.html) return String(tab.html);
    var doc = tab.doc;
    if (!doc) return '';
    if (B.html && isFn(B.html.serialize)) {
      try {
        var out = B.html.serialize(doc);
        if (out) return String(out);
      } catch (e) { /* 落到內建序列化 */ }
    }
    return serializeNodeFallback(doc, 0);
  }
  function serializeNodeFallback(node, depth) {
    if (!node) return '';
    var indent = '';
    for (var i = 0; i < depth; i++) indent += '  ';
    if (node.nodeType === NODE_TEXT) {
      var t = textOf(node);
      return collapseWs(t) ? indent + escHtml(collapseWs(t)) + '\n' : '';
    }
    if (node.nodeType === NODE_COMMENT) {
      return indent + '<!--' + textOf(node) + '-->\n';
    }
    if (node.nodeType === NODE_DOCUMENT) {
      return '<!DOCTYPE html>\n' + childNodesOf(node).map(function (ch) {
        return serializeNodeFallback(ch, depth);
      }).join('');
    }
    if (!isElement(node)) return '';
    var tag = tagOf(node);
    var attrs = attrMap(node);
    var attrText = Object.keys(attrs).map(function (k) {
      return attrs[k] === '' ? ' ' + k
        : ' ' + k + '="' + escHtml(attrs[k]) + '"';
    }).join('');
    if (VOID_TAGS[tag]) return indent + '<' + tag + attrText + '>\n';
    var kids = childNodesOf(node);
    var onlyText = kids.length === 1 && kids[0].nodeType === NODE_TEXT;
    if (onlyText) {
      return indent + '<' + tag + attrText + '>' +
        escHtml(textOf(kids[0])) + '</' + tag + '>\n';
    }
    if (!kids.length) {
      return indent + '<' + tag + attrText + '></' + tag + '>\n';
    }
    var inner = kids.map(function (ch) {
      return serializeNodeFallback(ch, depth + 1);
    }).join('');
    return indent + '<' + tag + attrText + '>\n' + inner +
      indent + '</' + tag + '>\n';
  }
  function sourceLines(source) {
    return String(source || '').replace(/\r\n?/g, '\n').split('\n');
  }
  function findInSource(source, query, opts) {
    opts = opts || {};
    var q = String(query || '');
    if (!q) return [];
    var hay = opts.caseSensitive ? String(source || '')
      : String(source || '').toLowerCase();
    var needle = opts.caseSensitive ? q : q.toLowerCase();
    var lines = sourceLines(source);
    var matches = [];
    var offset = 0;
    lines.forEach(function (line, lineIdx) {
      var lineHay = opts.caseSensitive ? line : line.toLowerCase();
      var from = 0;
      while (true) {
        var idx = lineHay.indexOf(needle, from);
        if (idx === -1) break;
        matches.push({ line: lineIdx + 1, column: idx + 1,
          offset: offset + idx, text: line });
        from = idx + Math.max(1, needle.length);
        if (matches.length >= 500) break;
      }
      offset += line.length + 1;
    });
    return matches;
  }
  // 簡單 HTML 高亮：回傳 token 陣列 {text, kind}，kind 供 UI 上色。
  function highlightHtmlLine(line) {
    var tokens = [];
    var rest = String(line);
    var guard = 0;
    while (rest && guard++ < 200) {
      var comment = /^<!--[\s\S]*?(?:-->|$)/.exec(rest);
      if (comment) {
        tokens.push({ text: comment[0], kind: 'comment' });
        rest = rest.slice(comment[0].length);
        continue;
      }
      var doctype = /^<!DOCTYPE[^>]*>?/i.exec(rest);
      if (doctype) {
        tokens.push({ text: doctype[0], kind: 'doctype' });
        rest = rest.slice(doctype[0].length);
        continue;
      }
      var tagOpen = /^<\/?[A-Za-z][\w-]*/.exec(rest);
      if (tagOpen) {
        tokens.push({ text: tagOpen[0], kind: 'tag' });
        rest = rest.slice(tagOpen[0].length);
        // 屬性區直到 >。
        while (rest && rest[0] !== '>' && guard++ < 400) {
          var ws = /^\s+/.exec(rest);
          if (ws) {
            tokens.push({ text: ws[0], kind: 'text' });
            rest = rest.slice(ws[0].length);
            continue;
          }
          var attr = /^[\w:-]+/.exec(rest);
          if (attr) {
            tokens.push({ text: attr[0], kind: 'attr' });
            rest = rest.slice(attr[0].length);
            continue;
          }
          if (rest[0] === '=') {
            tokens.push({ text: '=', kind: 'punct' });
            rest = rest.slice(1);
            continue;
          }
          var str = /^"[^"]*"?|^'[^']*'?/.exec(rest);
          if (str) {
            tokens.push({ text: str[0], kind: 'string' });
            rest = rest.slice(str[0].length);
            continue;
          }
          tokens.push({ text: rest[0], kind: 'punct' });
          rest = rest.slice(1);
        }
        if (rest[0] === '>') {
          tokens.push({ text: '>', kind: 'tag' });
          rest = rest.slice(1);
        } else if (rest.slice(0, 2) === '/>') {
          tokens.push({ text: '/>', kind: 'tag' });
          rest = rest.slice(2);
        }
        continue;
      }
      var entity = /^&[#\w]+;/.exec(rest);
      if (entity) {
        tokens.push({ text: entity[0], kind: 'entity' });
        rest = rest.slice(entity[0].length);
        continue;
      }
      var nextTag = rest.indexOf('<', 1);
      var chunk = nextTag === -1 ? rest : rest.slice(0, nextTag);
      if (!chunk) chunk = rest[0];
      tokens.push({ text: chunk, kind: 'text' });
      rest = rest.slice(chunk.length);
    }
    return tokens;
  }
  function sourceStats(source) {
    var lines = sourceLines(source);
    return {
      lines: lines.length,
      bytes: String(source || '').length,
      longestLine: lines.reduce(function (m, l) {
        return Math.max(m, l.length);
      }, 0),
      tags: (String(source || '').match(/<[A-Za-z]/g) || []).length
    };
  }

  /* ================= 十三、inspect 與雜項模型 ================= */

  function inspectAt(tab, x, y) {
    if (!tab) return null;
    if (B.paint && isFn(B.paint.hitTest)) {
      try {
        var hit = B.paint.hitTest(tab, x, y);
        if (hit) return hit.node || hit;
      } catch (e) { /* 落到盒子掃描 */ }
    }
    if (isFn(tab.hitTest)) {
      try {
        var own = tab.hitTest(x, y);
        if (own) return own.node || own;
      } catch (e) { }
    }
    var root = firstDefined(tab.doc, tab.rootBox, null);
    if (!root) return null;
    var best = null, bestArea = Infinity, bestDepth = -1;
    walkNodes(root, function (node, depth) {
      if (!isElement(node) || !node._box) return;
      if (!isVisibleBox(node)) return;
      var m = boxModelOf(node);
      if (x >= m.x && x <= m.x + m.borderBox.w &&
          y >= m.y && y <= m.y + m.borderBox.h) {
        var area = m.borderBox.w * m.borderBox.h;
        if (depth > bestDepth ||
            (depth === bestDepth && area < bestArea)) {
          best = node;
          bestArea = area;
          bestDepth = depth;
        }
      }
    });
    return best;
  }
  function elementSummary(el, doc) {
    if (!el) return null;
    var model = boxModelOf(el);
    return {
      label: nodeLabel(el),
      selector: cssPathOf(el),
      xpath: xpathOf(el),
      tag: tagOf(el),
      id: getAttr(el, 'id'),
      classes: classListOf(el),
      attributes: attrMap(el),
      childCount: elementChildrenOf(el).length,
      textLength: collapseWs(textOf(el)).length,
      accessibleName: accessibleName(el, doc),
      box: model,
      visible: isVisibleBox(el)
    };
  }
  function tabSummary(tab) {
    if (!tab) return null;
    var counts = countNodes(tab.doc);
    var net = networkSummary(tab.networkLog || []);
    var con = consoleSummary(tab.consoleLog || []);
    return {
      url: tab.url || '',
      title: tab.title || '',
      nodes: counts.total,
      elements: counts.elements,
      requests: net.total,
      transferSize: net.totalSize,
      consoleErrors: con.error,
      consoleWarnings: con.warn
    };
  }

  /* ================= 十四、UI 基礎（DOM 把關） ================= */

  var HAS_DOM = typeof document !== 'undefined' &&
    typeof document.createElement === 'function';

  var THEME = {
    bg: '#1e1e1e', panel: '#252526', panelAlt: '#2d2d30',
    border: '#3e3e42', text: '#d4d4d4', muted: '#9a9a9a',
    accent: '#4da3ff', accentText: '#ffffff', hover: '#2a2d2e',
    selected: '#094771', input: '#3c3c3c', code: '#1b1b1b',
    tag: '#569cd6', attr: '#9cdcfe', string: '#ce9178',
    number: '#b5cea8', keyword: '#c586c0', comment: '#6a9955',
    error: '#ff6b6b', warning: '#e8c547', success: '#7ee0a3',
    info: '#6cb6ff'
  };
  var PANELS = [
    { id: 'elements', label: '元素', icon: '⧉' },
    { id: 'console', label: '主控台', icon: '›_' },
    { id: 'network', label: '網路', icon: '⇅' },
    { id: 'performance', label: '效能', icon: '◔' },
    { id: 'audits', label: '稽核', icon: '✓' },
    { id: 'sources', label: '原始碼', icon: '☰' }
  ];

  function h(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) {
      node.textContent = String(text);
    }
    return node;
  }
  function style(node, props) {
    if (!node || !props) return node;
    Object.keys(props).forEach(function (k) {
      node.style[k] = props[k];
    });
    return node;
  }
  function clearNode(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
    return node;
  }
  function baseButton(label, title) {
    var btn = h('button', 'kb-dt-btn', label);
    btn.type = 'button';
    if (title) btn.title = title;
    style(btn, {
      background: THEME.panelAlt, color: THEME.text,
      border: '1px solid ' + THEME.border, borderRadius: '3px',
      padding: '2px 8px', fontSize: '12px', cursor: 'pointer',
      fontFamily: 'inherit', lineHeight: '1.5'
    });
    btn.addEventListener('mouseenter', function () {
      btn.style.background = THEME.hover;
    });
    btn.addEventListener('mouseleave', function () {
      btn.style.background = THEME.panelAlt;
    });
    return btn;
  }
  function baseInput(placeholder) {
    var input = h('input', 'kb-dt-input');
    input.type = 'text';
    if (placeholder) input.placeholder = placeholder;
    style(input, {
      background: THEME.input, color: THEME.text,
      border: '1px solid ' + THEME.border, borderRadius: '3px',
      padding: '3px 8px', fontSize: '12px', fontFamily: 'inherit',
      outline: 'none', minWidth: '0'
    });
    input.addEventListener('focus', function () {
      input.style.borderColor = THEME.accent;
    });
    input.addEventListener('blur', function () {
      input.style.borderColor = THEME.border;
    });
    return input;
  }
  function chip(label, active, onClick) {
    var node = h('button', 'kb-dt-chip', label);
    node.type = 'button';
    style(node, {
      background: active ? THEME.selected : 'transparent',
      color: active ? '#ffffff' : THEME.muted,
      border: '1px solid ' + (active ? THEME.accent : THEME.border),
      borderRadius: '10px', padding: '1px 9px', fontSize: '11px',
      cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap'
    });
    if (onClick) node.addEventListener('click', onClick);
    return node;
  }
  function sectionTitle(text) {
    var node = h('div', 'kb-dt-section-title', text);
    style(node, {
      fontSize: '11px', fontWeight: '700', color: THEME.muted,
      textTransform: 'uppercase', letterSpacing: '0.06em',
      padding: '8px 10px 4px'
    });
    return node;
  }
  function emptyState(text) {
    var node = h('div', 'kb-dt-empty', text);
    style(node, {
      color: THEME.muted, fontSize: '12px', padding: '18px 14px',
      textAlign: 'center', lineHeight: '1.7'
    });
    return node;
  }
  function badge(text, color) {
    var node = h('span', 'kb-dt-badge', text);
    style(node, {
      display: 'inline-block', padding: '0 6px', borderRadius: '8px',
      fontSize: '10px', lineHeight: '16px', color: '#111111',
      background: color || THEME.muted, fontWeight: '700',
      verticalAlign: 'middle'
    });
    return node;
  }
  function copyText(text, done) {
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        if (done) done(true);
      } catch (e) { if (done) done(false); }
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard &&
        navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        if (done) done(true);
      }, fallback);
    } else {
      fallback();
    }
  }
  function severityMeta(severity) {
    if (severity === 'error') {
      return { label: '錯誤', color: THEME.error, icon: '✕' };
    }
    if (severity === 'warning') {
      return { label: '警告', color: THEME.warning, icon: '⚠' };
    }
    return { label: '提示', color: THEME.info, icon: 'ℹ' };
  }
  function scoreColor(score) {
    if (score >= 90) return THEME.success;
    if (score >= 50) return THEME.warning;
    return THEME.error;
  }
  function scoreRing(score, label) {
    var wrap = h('div', 'kb-dt-score');
    style(wrap, { textAlign: 'center', padding: '6px 10px' });
    var circle = h('div', 'kb-dt-score-circle', String(score));
    var color = scoreColor(score);
    style(circle, {
      width: '54px', height: '54px', borderRadius: '50%',
      border: '4px solid ' + color, color: color,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontSize: '19px', fontWeight: '800', margin: '0 auto'
    });
    var caption = h('div', 'kb-dt-score-label', label);
    style(caption, { fontSize: '11px', color: THEME.muted,
      marginTop: '4px' });
    wrap.appendChild(circle);
    wrap.appendChild(caption);
    return wrap;
  }

  /* ================= 十五、DevTools 面板 =================
   * createPanel(tab, opts{onHighlight, onClose, height, panel})
   * -> {element, refresh, setTab, destroy, selectNode, showPanel,
   *     getState, getSelected}
   */

  function createPanel(tab, opts) {
    opts = opts || {};
    if (!HAS_DOM) {
      return {
        element: null,
        refresh: function () {},
        setTab: function () {},
        destroy: function () {},
        selectNode: function () {},
        showPanel: function () {},
        getState: function () { return { panel: 'elements' }; },
        getSelected: function () { return null; }
      };
    }
    var state = {
      tab: tab || null,
      panel: opts.panel || 'elements',
      selected: null,
      treeModel: null,
      consoleHistory: [],
      historyIndex: -1,
      consoleFilter: '',
      consoleLevels: null,
      networkType: 'all',
      networkQuery: '',
      networkSort: null,
      networkSortDir: 'desc',
      auditsRun: false,
      a11yIssues: [],
      seoIssues: [],
      auditFilter: 'all',
      sourceQuery: '',
      sourceMatchIndex: -1,
      sourceWrap: false,
      stylesTab: 'styles',
      computedFilter: '',
      destroyed: false,
      height: opts.height || 320
    };
    var onHighlight = isFn(opts.onHighlight) ? opts.onHighlight
      : function () {};
    var onClose = isFn(opts.onClose) ? opts.onClose : function () {};
    var listeners = [];
    function listen(target, event, fn) {
      target.addEventListener(event, fn);
      listeners.push([target, event, fn]);
    }

    var root = h('div', 'kb-dt-root');
    style(root, {
      display: 'flex', flexDirection: 'column',
      height: state.height + 'px', minHeight: '160px',
      background: THEME.bg, color: THEME.text,
      fontFamily: '"Segoe UI", "Microsoft JhengHei", system-ui, sans-serif',
      fontSize: '12px', borderTop: '1px solid ' + THEME.border,
      boxSizing: 'border-box', overflow: 'hidden', position: 'relative'
    });
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', '開發者工具');

    // 拖曳調整高度把手（上緣）。
    var dragHandle = h('div', 'kb-dt-drag');
    style(dragHandle, {
      height: '6px', cursor: 'ns-resize', flex: '0 0 auto',
      background: 'transparent', position: 'relative', zIndex: '5'
    });
    dragHandle.title = '拖曳調整面板高度';
    root.appendChild(dragHandle);
    listen(dragHandle, 'mousedown', function (ev) {
      ev.preventDefault();
      var startY = ev.clientY;
      var startH = root.getBoundingClientRect().height;
      function onMove(moveEv) {
        var next = clamp(startH + (startY - moveEv.clientY), 160, 900);
        state.height = next;
        root.style.height = next + 'px';
      }
      function onUp() {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
      }
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });

    // 分頁列。
    var tabBar = h('div', 'kb-dt-tabbar');
    style(tabBar, {
      display: 'flex', alignItems: 'center', gap: '2px',
      background: THEME.panel, borderBottom: '1px solid ' + THEME.border,
      padding: '0 6px', flex: '0 0 auto', overflowX: 'auto'
    });
    var tabButtons = {};
    PANELS.forEach(function (panel) {
      var btn = h('button', 'kb-dt-tab',
        panel.icon + ' ' + panel.label);
      btn.type = 'button';
      btn.dataset.panel = panel.id;
      style(btn, {
        background: 'transparent', color: THEME.muted, border: 'none',
        borderBottom: '2px solid transparent', padding: '7px 10px',
        fontSize: '12px', cursor: 'pointer', fontFamily: 'inherit',
        whiteSpace: 'nowrap'
      });
      btn.addEventListener('click', function () { showPanel(panel.id); });
      tabButtons[panel.id] = btn;
      tabBar.appendChild(btn);
    });
    var spacer = h('div');
    style(spacer, { flex: '1 1 auto' });
    tabBar.appendChild(spacer);
    var tabInfo = h('span', 'kb-dt-tabinfo');
    style(tabInfo, { color: THEME.muted, fontSize: '11px',
      whiteSpace: 'nowrap', overflow: 'hidden',
      textOverflow: 'ellipsis', maxWidth: '320px' });
    tabBar.appendChild(tabInfo);
    var refreshBtn = baseButton('⟳', '重新整理');
    refreshBtn.addEventListener('click', function () { refresh(); });
    tabBar.appendChild(refreshBtn);
    var closeBtn = baseButton('✕', '關閉 DevTools（Esc）');
    closeBtn.addEventListener('click', function () { onClose(); });
    tabBar.appendChild(closeBtn);
    root.appendChild(tabBar);

    var body = h('div', 'kb-dt-body');
    style(body, { flex: '1 1 auto', minHeight: '0', display: 'flex',
      flexDirection: 'column', overflow: 'hidden' });
    root.appendChild(body);

    var statusBar = h('div', 'kb-dt-statusbar');
    style(statusBar, {
      flex: '0 0 auto', padding: '3px 10px', fontSize: '11px',
      color: THEME.muted, background: THEME.panel,
      borderTop: '1px solid ' + THEME.border, whiteSpace: 'nowrap',
      overflow: 'hidden', textOverflow: 'ellipsis'
    });
    root.appendChild(statusBar);

    function setStatus(text) { statusBar.textContent = text; }
    function updateTabBar() {
      PANELS.forEach(function (panel) {
        var btn = tabButtons[panel.id];
        var active = state.panel === panel.id;
        btn.style.color = active ? THEME.text : THEME.muted;
        btn.style.borderBottomColor = active ? THEME.accent
          : 'transparent';
        btn.style.background = active ? THEME.panelAlt : 'transparent';
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      var summary = tabSummary(state.tab);
      tabInfo.textContent = summary
        ? truncate(summary.title || summary.url, 42) + ' · ' +
          summary.nodes + ' 節點 · ' + summary.requests + ' 請求'
        : '';
      tabInfo.title = summary ? summary.url : '';
    }
    function showPanel(name) {
      var valid = PANELS.some(function (p) { return p.id === name; });
      state.panel = valid ? name : 'elements';
      updateTabBar();
      render();
    }
    function refresh() {
      if (state.destroyed) return;
      state.treeModel = null;
      updateTabBar();
      render();
    }
    function setTab(nextTab) {
      state.tab = nextTab || null;
      state.selected = null;
      state.treeModel = null;
      state.auditsRun = false;
      refresh();
    }
    function selectNode(node, options) {
      options = options || {};
      state.selected = node || null;
      if (node && state.treeModel) expandTreeTo(state.treeModel, node);
      if (options.switchPanel !== false && state.panel !== 'elements') {
        state.panel = 'elements';
        updateTabBar();
      }
      render();
      if (node) {
        setStatus('已選取 ' + nodeLabel(node) + ' · ' + cssPathOf(node));
      }
    }
    function destroy() {
      state.destroyed = true;
      listeners.forEach(function (item) {
        item[0].removeEventListener(item[1], item[2]);
      });
      listeners = [];
      onHighlight(null);
      if (root.parentNode) root.parentNode.removeChild(root);
    }
    function render() {
      if (state.destroyed) return;
      clearNode(body);
      if (!state.tab) {
        body.appendChild(emptyState('尚未開啟任何分頁。'));
        setStatus('DevTools 就緒');
        return;
      }
      if (state.panel === 'elements') renderElements();
      else if (state.panel === 'console') renderConsole();
      else if (state.panel === 'network') renderNetwork();
      else if (state.panel === 'performance') renderPerformance();
      else if (state.panel === 'audits') renderAudits();
      else if (state.panel === 'sources') renderSources();
    }

    /* ---------- Elements 面板 ---------- */

    function ensureTreeModel() {
      if (state.treeModel) return state.treeModel;
      var doc = state.tab && state.tab.doc;
      state.treeModel = doc
        ? buildTreeModel(doc, { collapseDepth: 3 }) : null;
      return state.treeModel;
    }
    function renderElements() {
      var wrap = h('div', 'kb-dt-elements');
      style(wrap, { display: 'flex', flex: '1 1 auto', minHeight: '0' });
      var left = h('div', 'kb-dt-tree-pane');
      style(left, {
        flex: '1 1 55%', minWidth: '220px', display: 'flex',
        flexDirection: 'column', borderRight: '1px solid ' + THEME.border,
        minHeight: '0'
      });
      var toolbar = h('div', 'kb-dt-toolbar');
      style(toolbar, { display: 'flex', gap: '6px', padding: '6px 8px',
        alignItems: 'center', flex: '0 0 auto',
        borderBottom: '1px solid ' + THEME.border });
      var search = baseInput('搜尋元素（標籤、class、文字）…');
      style(search, { flex: '1 1 auto' });
      toolbar.appendChild(search);
      var expandBtn = baseButton('全部展開');
      var collapseBtn = baseButton('全部收合');
      toolbar.appendChild(expandBtn);
      toolbar.appendChild(collapseBtn);
      left.appendChild(toolbar);
      var treeHost = h('div', 'kb-dt-tree');
      style(treeHost, { flex: '1 1 auto', overflow: 'auto',
        padding: '4px 0', fontFamily: 'Consolas, "Courier New", monospace',
        fontSize: '12px', minHeight: '0' });
      treeHost.setAttribute('role', 'tree');
      treeHost.tabIndex = 0;
      left.appendChild(treeHost);
      var breadcrumb = h('div', 'kb-dt-breadcrumb');
      style(breadcrumb, {
        flex: '0 0 auto', padding: '4px 8px', fontSize: '11px',
        borderTop: '1px solid ' + THEME.border, color: THEME.muted,
        whiteSpace: 'nowrap', overflowX: 'auto'
      });
      left.appendChild(breadcrumb);
      wrap.appendChild(left);

      var right = h('div', 'kb-dt-detail-pane');
      style(right, { flex: '1 1 45%', minWidth: '240px',
        display: 'flex', flexDirection: 'column', minHeight: '0' });
      wrap.appendChild(right);
      body.appendChild(wrap);

      var model = ensureTreeModel();
      if (!model) {
        treeHost.appendChild(emptyState('此分頁沒有文件可檢視。'));
        renderDetail(right);
        return;
      }
      if (state.selected) expandTreeTo(model, state.selected);

      function renderTree() {
        clearNode(treeHost);
        var query = search.value.trim();
        var matchSet = null;
        if (query) {
          matchSet = {};
          searchTreeModel(model, query).forEach(function (m) {
            matchSet[m.label + '|' + m.depth] = m;
            expandTreeTo(model, m.node);
          });
        }
        var rows = flattenTreeModel(model);
        if (!rows.length) {
          treeHost.appendChild(emptyState('文件是空的。'));
          return;
        }
        rows.forEach(function (row) {
          treeHost.appendChild(treeRow(row, query));
        });
        renderBreadcrumb();
      }
      function treeRow(row, query) {
        var el = h('div', 'kb-dt-tree-row');
        var isSelected = state.selected === row.node;
        style(el, {
          display: 'flex', alignItems: 'center', gap: '2px',
          padding: '1px 8px 1px ' + (6 + row.depth * 14) + 'px',
          cursor: 'pointer', whiteSpace: 'nowrap',
          background: isSelected ? THEME.selected : 'transparent',
          color: isSelected ? '#ffffff' : THEME.text
        });
        el.setAttribute('role', 'treeitem');
        el.dataset.depth = String(row.depth);
        var toggle = h('span', 'kb-dt-toggle',
          row.children.length ? (row.collapsed ? '▸' : '▾') : '·');
        style(toggle, { width: '14px', textAlign: 'center',
          color: THEME.muted, flex: '0 0 auto' });
        toggle.addEventListener('click', function (ev) {
          ev.stopPropagation();
          row.collapsed = !row.collapsed;
          renderTree();
        });
        el.appendChild(toggle);
        var label = h('span', 'kb-dt-tree-label');
        label.appendChild(coloredNodeLabel(row.node));
        if (row.textPreview && row.hasElementChildren) {
          var preview = h('span', 'kb-dt-tree-preview',
            ' ' + truncate(row.textPreview, 36));
          style(preview, { color: THEME.muted });
          label.appendChild(preview);
        }
        if (row.truncated) {
          var more = h('span', null, ' …');
          style(more, { color: THEME.muted });
          label.appendChild(more);
        }
        if (query && row.label.toLowerCase()
            .indexOf(query.toLowerCase()) !== -1) {
          label.style.background = 'rgba(232,197,71,0.28)';
        }
        el.appendChild(label);
        el.addEventListener('mouseenter', function () {
          if (state.selected !== row.node) {
            el.style.background = THEME.hover;
          }
          if (isElement(row.node)) onHighlight(row.node);
        });
        el.addEventListener('mouseleave', function () {
          if (state.selected !== row.node) {
            el.style.background = 'transparent';
          }
          onHighlight(state.selected || null);
        });
        el.addEventListener('click', function () {
          state.selected = row.node;
          renderTree();
          renderDetail(right);
          setStatus('已選取 ' + nodeLabel(row.node) +
            (isElement(row.node) ? ' · ' + cssPathOf(row.node) : ''));
        });
        el.addEventListener('dblclick', function () {
          row.collapsed = !row.collapsed;
          renderTree();
        });
        return el;
      }
      function renderBreadcrumb() {
        clearNode(breadcrumb);
        if (!state.selected || !isElement(state.selected)) {
          breadcrumb.textContent = '麵包屑：尚未選取元素';
          return;
        }
        breadcrumb.appendChild(h('span', null, '麵包屑：'));
        breadcrumbModel(state.selected).forEach(function (crumb, i, arr) {
          var btn = h('button', 'kb-dt-crumb', crumb.label);
          btn.type = 'button';
          style(btn, {
            background: i === arr.length - 1 ? THEME.selected
              : 'transparent',
            color: i === arr.length - 1 ? '#ffffff' : THEME.accent,
            border: 'none', cursor: 'pointer', fontSize: '11px',
            padding: '1px 5px', borderRadius: '3px',
            fontFamily: 'Consolas, monospace'
          });
          btn.addEventListener('click', function () {
            selectNode(crumb.node);
          });
          btn.addEventListener('mouseenter', function () {
            onHighlight(crumb.node);
          });
          btn.addEventListener('mouseleave', function () {
            onHighlight(state.selected || null);
          });
          breadcrumb.appendChild(btn);
          if (i < arr.length - 1) {
            breadcrumb.appendChild(h('span', null, ' › '));
          }
        });
      }
      search.addEventListener('input', debounce(renderTree, 140));
      expandBtn.addEventListener('click', function () {
        (function expand(m) {
          m.collapsed = false;
          m.children.forEach(expand);
        })(model);
        renderTree();
      });
      collapseBtn.addEventListener('click', function () {
        (function collapse(m) {
          if (m.depth >= 1) m.collapsed = true;
          m.children.forEach(collapse);
        })(model);
        renderTree();
      });
      // 鍵盤導覽：上下移動、左右收合展開、Enter 選取。
      treeHost.addEventListener('keydown', function (ev) {
        var rows = flattenTreeModel(model);
        if (!rows.length) return;
        var idx = rows.findIndex(function (r) {
          return r.node === state.selected;
        });
        if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
          ev.preventDefault();
          var next = ev.key === 'ArrowDown'
            ? Math.min(rows.length - 1, idx + 1)
            : Math.max(0, idx - 1);
          state.selected = rows[next].node;
          if (isElement(state.selected)) onHighlight(state.selected);
          renderTree();
          renderDetail(right);
        } else if (ev.key === 'ArrowRight' && idx >= 0) {
          ev.preventDefault();
          rows[idx].collapsed = false;
          renderTree();
        } else if (ev.key === 'ArrowLeft' && idx >= 0) {
          ev.preventDefault();
          if (!rows[idx].collapsed && rows[idx].children.length) {
            rows[idx].collapsed = true;
          } else if (state.selected && state.selected.parentNode) {
            state.selected = state.selected.parentNode;
          }
          renderTree();
          renderDetail(right);
        }
      });
      renderTree();
      renderDetail(right);
      var stats = treeStats(model);
      setStatus('元素樹：' + stats.elements + ' 個元素、' +
        stats.text + ' 個文字節點、深度 ' + stats.maxDepth);
    }
    function coloredNodeLabel(node) {
      var span = h('span', 'kb-dt-node-label');
      if (node.nodeType === NODE_TEXT) {
        span.textContent = nodeLabel(node);
        span.style.color = THEME.string;
        return span;
      }
      if (node.nodeType === NODE_COMMENT) {
        span.textContent = nodeLabel(node);
        span.style.color = THEME.comment;
        span.style.fontStyle = 'italic';
        return span;
      }
      if (!isElement(node)) {
        span.textContent = nodeLabel(node);
        span.style.color = THEME.muted;
        return span;
      }
      var open = h('span', null, '<' + tagOf(node));
      open.style.color = THEME.tag;
      span.appendChild(open);
      var attrs = attrMap(node);
      Object.keys(attrs).slice(0, 6).forEach(function (name) {
        var nameSpan = h('span', null, ' ' + name);
        nameSpan.style.color = THEME.attr;
        span.appendChild(nameSpan);
        if (attrs[name] !== '') {
          var valSpan = h('span', null,
            '="' + truncate(attrs[name], 36) + '"');
          valSpan.style.color = THEME.string;
          span.appendChild(valSpan);
        }
      });
      if (Object.keys(attrs).length > 6) {
        var more = h('span', null, ' …');
        more.style.color = THEME.muted;
        span.appendChild(more);
      }
      var close = h('span', null, '>');
      close.style.color = THEME.tag;
      span.appendChild(close);
      return span;
    }

    function renderDetail(host) {
      clearNode(host);
      var node = state.selected;
      if (!node) {
        host.appendChild(emptyState(
          '在左側元素樹點選一個節點，\n這裡會顯示樣式、計算值與盒模型。'));
        return;
      }
      var header = h('div', 'kb-dt-detail-header');
      style(header, { padding: '8px 10px 4px', flex: '0 0 auto' });
      var title = h('div', 'kb-dt-detail-title');
      title.appendChild(coloredNodeLabel(node));
      style(title, { fontFamily: 'Consolas, monospace',
        fontSize: '12px', wordBreak: 'break-all' });
      header.appendChild(title);
      if (isElement(node)) {
        var actions = h('div', 'kb-dt-detail-actions');
        style(actions, { display: 'flex', gap: '6px', marginTop: '6px',
          flexWrap: 'wrap' });
        var copySel = baseButton('複製選擇器');
        copySel.addEventListener('click', function () {
          copyText(cssPathOf(node), function (ok) {
            setStatus(ok ? '已複製選擇器：' + cssPathOf(node)
              : '複製失敗');
          });
        });
        var copyHtml = baseButton('複製 outerHTML');
        copyHtml.addEventListener('click', function () {
          var html = B.html && isFn(B.html.serialize)
            ? String(B.html.serialize(node))
            : serializeNodeFallback(node, 0);
          copyText(html, function (ok) {
            setStatus(ok ? '已複製 outerHTML' : '複製失敗');
          });
        });
        var copyXpath = baseButton('複製 XPath');
        copyXpath.addEventListener('click', function () {
          copyText(xpathOf(node), function (ok) {
            setStatus(ok ? '已複製 XPath' : '複製失敗');
          });
        });
        actions.appendChild(copySel);
        actions.appendChild(copyHtml);
        actions.appendChild(copyXpath);
        header.appendChild(actions);
      }
      host.appendChild(header);
      if (!isElement(node)) {
        var info = h('div', 'kb-dt-node-info');
        style(info, { padding: '10px', lineHeight: '1.8',
          color: THEME.muted });
        info.textContent = node.nodeType === NODE_TEXT
          ? '文字節點，共 ' + textOf(node).length + ' 字元。'
          : '節點類型 ' + node.nodeType + '，沒有樣式資訊。';
        host.appendChild(info);
        return;
      }
      var subTabs = h('div', 'kb-dt-subtabs');
      style(subTabs, { display: 'flex', gap: '2px', padding: '4px 8px 0',
        borderBottom: '1px solid ' + THEME.border, flex: '0 0 auto' });
      [['styles', '樣式'], ['computed', '計算值'],
       ['box', '盒模型'], ['attrs', '屬性']].forEach(function (pair) {
        var btn = h('button', 'kb-dt-subtab', pair[1]);
        btn.type = 'button';
        var active = state.stylesTab === pair[0];
        style(btn, {
          background: active ? THEME.panelAlt : 'transparent',
          color: active ? THEME.text : THEME.muted, border: 'none',
          borderBottom: '2px solid ' +
            (active ? THEME.accent : 'transparent'),
          padding: '5px 10px', cursor: 'pointer', fontSize: '12px',
          fontFamily: 'inherit'
        });
        btn.addEventListener('click', function () {
          state.stylesTab = pair[0];
          renderDetail(host);
        });
        subTabs.appendChild(btn);
      });
      host.appendChild(subTabs);
      var pane = h('div', 'kb-dt-detail-body');
      style(pane, { flex: '1 1 auto', overflow: 'auto',
        minHeight: '0', paddingBottom: '12px' });
      host.appendChild(pane);
      if (state.stylesTab === 'styles') renderStylesPane(pane, node);
      else if (state.stylesTab === 'computed') {
        renderComputedPane(pane, node);
      } else if (state.stylesTab === 'box') renderBoxPane(pane, node);
      else renderAttrsPane(pane, node);
    }
    function declarationRow(decl) {
      var row = h('div', 'kb-dt-decl');
      style(row, {
        padding: '1px 10px 1px 22px',
        fontFamily: 'Consolas, monospace', fontSize: '12px',
        textDecoration: decl.overridden ? 'line-through' : 'none',
        opacity: decl.overridden ? '0.45' : '1',
        display: 'flex', alignItems: 'center', gap: '4px'
      });
      var prop = h('span', null, decl.property);
      prop.style.color = THEME.attr;
      row.appendChild(prop);
      row.appendChild(h('span', null, ': '));
      var swatch = colorSwatch(decl.value);
      if (swatch) row.appendChild(swatch);
      var val = h('span', null, decl.value +
        (decl.important ? ' !important' : '') + ';');
      val.style.color = decl.important ? THEME.warning : THEME.text;
      row.appendChild(val);
      if (decl.overridden) {
        var note = h('span', null, '（被覆寫）');
        style(note, { color: THEME.muted, fontSize: '10px' });
        row.appendChild(note);
      }
      return row;
    }
    function colorSwatch(value) {
      var parsed = parseColor(value);
      if (!parsed) {
        var m = /(#[0-9a-f]{3,8}|rgba?\([^)]+\))/i
          .exec(String(value || ''));
        if (m) parsed = parseColor(m[1]);
      }
      if (!parsed) return null;
      var sw = h('span', 'kb-dt-swatch');
      style(sw, {
        display: 'inline-block', width: '11px', height: '11px',
        border: '1px solid ' + THEME.border, borderRadius: '2px',
        background: colorToCss(parsed), flex: '0 0 auto'
      });
      sw.title = colorToCss(parsed);
      return sw;
    }
    function ruleBlock(titleText, metaText, declarations) {
      var block = h('div', 'kb-dt-rule');
      style(block, { padding: '6px 0 4px',
        borderBottom: '1px solid ' + THEME.border });
      var head = h('div', 'kb-dt-rule-head');
      style(head, { display: 'flex', justifyContent: 'space-between',
        gap: '8px', padding: '0 10px',
        fontFamily: 'Consolas, monospace' });
      var sel = h('span', null, titleText + ' {');
      sel.style.color = THEME.keyword;
      sel.style.wordBreak = 'break-all';
      head.appendChild(sel);
      if (metaText) {
        var meta = h('span', null, metaText);
        style(meta, { color: THEME.muted, fontSize: '10px',
          whiteSpace: 'nowrap' });
        head.appendChild(meta);
      }
      block.appendChild(head);
      if (!declarations.length) {
        var none = h('div', null, '（無宣告）');
        style(none, { padding: '1px 22px', color: THEME.muted });
        block.appendChild(none);
      }
      declarations.forEach(function (decl) {
        block.appendChild(declarationRow(decl));
      });
      var close = h('div', null, '}');
      style(close, { padding: '0 10px',
        fontFamily: 'Consolas, monospace', color: THEME.keyword });
      block.appendChild(close);
      return block;
    }
    function renderStylesPane(pane, node) {
      var model = stylesModel(node);
      if (model.inline.length) {
        pane.appendChild(ruleBlock('element.style',
          'inline · 最高優先（除 !important）', model.inline));
      }
      if (!model.matched.length && !model.inline.length) {
        pane.appendChild(emptyState(
          '沒有符合的 CSS 規則。\n（樣式可能來自繼承或預設值，見「計算值」）'));
      }
      model.matched.forEach(function (bucket) {
        var originLabel = bucket.origin === 'user-agent'
          ? 'UA 樣式表' : bucket.origin;
        pane.appendChild(ruleBlock(bucket.selectorText,
          originLabel + ' · 特異度 ' +
          formatSpecificity(bucket.specificity),
          bucket.declarations));
      });
      if (model.inherited.length) {
        pane.appendChild(sectionTitle('繼承自祖先'));
        var byFrom = groupBy(model.inherited, function (item) {
          return item.from;
        });
        Object.keys(byFrom).forEach(function (from) {
          pane.appendChild(ruleBlock('繼承自 ' + from, 'inherited',
            byFrom[from].map(function (item) {
              return { property: item.property, value: item.value,
                important: false, overridden: false };
            })));
        });
      }
    }
    function renderComputedPane(pane, node) {
      var toolbar = h('div');
      style(toolbar, { padding: '8px 10px 2px' });
      var filter = baseInput('篩選屬性…');
      filter.value = state.computedFilter;
      style(filter, { width: '100%', boxSizing: 'border-box' });
      toolbar.appendChild(filter);
      pane.appendChild(toolbar);
      var tableHost = h('div');
      pane.appendChild(tableHost);
      var model = stylesModel(node);
      function renderTable() {
        clearNode(tableHost);
        var q = filter.value.trim().toLowerCase();
        var rows = model.computed.filter(function (row) {
          return !q || row.property.indexOf(q) !== -1 ||
            row.value.toLowerCase().indexOf(q) !== -1;
        });
        if (!rows.length) {
          tableHost.appendChild(emptyState(model.computed.length
            ? '沒有符合篩選的屬性。'
            : '此元素沒有計算值（引擎尚未計算樣式）。'));
          return;
        }
        var table = h('table', 'kb-dt-table');
        style(table, { width: '100%', borderCollapse: 'collapse',
          fontFamily: 'Consolas, monospace', fontSize: '12px' });
        rows.forEach(function (row, i) {
          var tr = h('tr');
          tr.style.background = i % 2 ? THEME.panel : 'transparent';
          var tdProp = h('td', null, row.property);
          style(tdProp, { padding: '2px 10px', color: THEME.attr,
            width: '42%', verticalAlign: 'top' });
          var tdVal = h('td');
          style(tdVal, { padding: '2px 10px', wordBreak: 'break-all' });
          var sw = colorSwatch(row.value);
          if (sw) {
            sw.style.marginRight = '5px';
            tdVal.appendChild(sw);
          }
          tdVal.appendChild(h('span', null, row.value));
          tr.appendChild(tdProp);
          tr.appendChild(tdVal);
          table.appendChild(tr);
        });
        tableHost.appendChild(table);
        var count = h('div', null,
          '共 ' + rows.length + ' / ' + model.computed.length + ' 個屬性');
        style(count, { padding: '6px 10px', color: THEME.muted,
          fontSize: '11px' });
        tableHost.appendChild(count);
      }
      filter.addEventListener('input', function () {
        state.computedFilter = filter.value;
        renderTable();
      });
      renderTable();
    }
    function boxLayer(label, sides, color, inner) {
      var layer = h('div', 'kb-dt-box-layer');
      style(layer, {
        background: color, border: '1px dashed rgba(255,255,255,0.35)',
        padding: '14px 26px', position: 'relative', textAlign: 'center',
        minWidth: '120px'
      });
      function sideText(value, position) {
        var span = h('span', null,
          String(Math.round(value * 10) / 10));
        var pos = { position: 'absolute', fontSize: '10px',
          color: 'rgba(0,0,0,0.72)', fontFamily: 'Consolas, monospace' };
        if (position === 'top') {
          pos.top = '1px'; pos.left = '50%';
          pos.transform = 'translateX(-50%)';
        } else if (position === 'bottom') {
          pos.bottom = '1px'; pos.left = '50%';
          pos.transform = 'translateX(-50%)';
        } else if (position === 'left') {
          pos.left = '3px'; pos.top = '50%';
          pos.transform = 'translateY(-50%)';
        } else {
          pos.right = '3px'; pos.top = '50%';
          pos.transform = 'translateY(-50%)';
        }
        style(span, pos);
        return span;
      }
      var caption = h('div', null, label);
      style(caption, { fontSize: '10px', color: 'rgba(0,0,0,0.6)',
        position: 'absolute', top: '1px', left: '5px' });
      layer.appendChild(caption);
      layer.appendChild(sideText(sides.top, 'top'));
      layer.appendChild(sideText(sides.bottom, 'bottom'));
      layer.appendChild(sideText(sides.left, 'left'));
      layer.appendChild(sideText(sides.right, 'right'));
      if (inner) layer.appendChild(inner);
      return layer;
    }
    function renderBoxPane(pane, node) {
      var model = boxModelOf(node);
      var diagramHost = h('div', 'kb-dt-box-diagram');
      style(diagramHost, { padding: '14px 10px 6px',
        display: 'flex', justifyContent: 'center' });
      var content = h('div', 'kb-dt-box-content',
        Math.round(model.content.w) + ' × ' +
        Math.round(model.content.h));
      style(content, {
        background: '#8ec5e8', color: '#10222e', padding: '10px 8px',
        fontFamily: 'Consolas, monospace', fontSize: '12px',
        textAlign: 'center', minWidth: '86px'
      });
      var paddingLayer = boxLayer('padding', model.padding,
        '#c3d9a5', content);
      var borderLayer = boxLayer('border', model.border,
        '#f2d492', paddingLayer);
      var marginLayer = boxLayer('margin', model.margin,
        '#f2c29b', borderLayer);
      diagramHost.appendChild(marginLayer);
      pane.appendChild(diagramHost);
      var rows = [
        ['內容尺寸', Math.round(model.content.w) + ' × ' +
          Math.round(model.content.h) + ' px'],
        ['邊框盒（border-box）', Math.round(model.borderBox.w) + ' × ' +
          Math.round(model.borderBox.h) + ' px'],
        ['含外距總尺寸', Math.round(model.total.w) + ' × ' +
          Math.round(model.total.h) + ' px'],
        ['位置 (x, y)', model.x + ', ' + model.y],
        ['box-sizing', model.boxSizing],
        ['display', model.display || '（未計算）'],
        ['position', model.position],
        ['z-index', String(model.zIndex)]
      ];
      var table = h('table', 'kb-dt-table');
      style(table, { width: '100%', borderCollapse: 'collapse',
        fontSize: '12px' });
      rows.forEach(function (pair, i) {
        var tr = h('tr');
        tr.style.background = i % 2 ? THEME.panel : 'transparent';
        var tdK = h('td', null, pair[0]);
        style(tdK, { padding: '3px 10px', color: THEME.muted,
          width: '46%' });
        var tdV = h('td', null, pair[1]);
        style(tdV, { padding: '3px 10px',
          fontFamily: 'Consolas, monospace' });
        tr.appendChild(tdK);
        tr.appendChild(tdV);
        table.appendChild(tr);
      });
      pane.appendChild(table);
      if (!node._box) {
        var note = h('div', null,
          '注意：此元素尚無版面盒（_box），尺寸由計算值推導。');
        style(note, { padding: '8px 10px', color: THEME.warning,
          fontSize: '11px' });
        pane.appendChild(note);
      }
    }
    function renderAttrsPane(pane, node) {
      var attrs = attrMap(node);
      var keys = Object.keys(attrs);
      if (!keys.length) {
        pane.appendChild(emptyState('此元素沒有屬性。'));
      } else {
        var table = h('table', 'kb-dt-table');
        style(table, { width: '100%', borderCollapse: 'collapse',
          fontFamily: 'Consolas, monospace', fontSize: '12px' });
        keys.sort().forEach(function (name, i) {
          var tr = h('tr');
          tr.style.background = i % 2 ? THEME.panel : 'transparent';
          var tdName = h('td', null, name);
          style(tdName, { padding: '3px 10px', color: THEME.attr,
            width: '34%', verticalAlign: 'top' });
          var tdVal = h('td', null, attrs[name] || '（空字串）');
          style(tdVal, { padding: '3px 10px', wordBreak: 'break-all' });
          tr.appendChild(tdName);
          tr.appendChild(tdVal);
          table.appendChild(tr);
        });
        pane.appendChild(table);
      }
      var summary = elementSummary(node, state.tab && state.tab.doc);
      if (summary) {
        pane.appendChild(sectionTitle('摘要'));
        var lines = [
          '選擇器：' + summary.selector,
          'XPath：' + summary.xpath,
          '子元素：' + summary.childCount + ' 個',
          '文字長度：' + summary.textLength + ' 字元',
          '可存取名稱：' + (summary.accessibleName || '（無）'),
          '可見：' + (summary.visible ? '是' : '否')
        ];
        lines.forEach(function (line) {
          var div = h('div', null, line);
          style(div, { padding: '2px 10px', color: THEME.muted,
            fontSize: '11px', wordBreak: 'break-all' });
          pane.appendChild(div);
        });
      }
    }

    /* ---------- Console 面板 ---------- */

    function renderConsole() {
      var wrap = h('div', 'kb-dt-console');
      style(wrap, { display: 'flex', flexDirection: 'column',
        flex: '1 1 auto', minHeight: '0' });
      var toolbar = h('div', 'kb-dt-toolbar');
      style(toolbar, { display: 'flex', gap: '6px', padding: '6px 8px',
        alignItems: 'center', flexWrap: 'wrap', flex: '0 0 auto',
        borderBottom: '1px solid ' + THEME.border });
      var clearBtn = baseButton('⊘ 清除', '清除主控台輸出');
      toolbar.appendChild(clearBtn);
      var filterInput = baseInput('篩選訊息…');
      filterInput.value = state.consoleFilter;
      style(filterInput, { flex: '1 1 140px' });
      toolbar.appendChild(filterInput);
      var levelChips = h('div');
      style(levelChips, { display: 'flex', gap: '4px' });
      toolbar.appendChild(levelChips);
      wrap.appendChild(toolbar);
      var listHost = h('div', 'kb-dt-console-list');
      style(listHost, { flex: '1 1 auto', overflow: 'auto',
        fontFamily: 'Consolas, "Courier New", monospace',
        fontSize: '12px', minHeight: '0', padding: '4px 0' });
      wrap.appendChild(listHost);
      var replRow = h('div', 'kb-dt-repl');
      style(replRow, { display: 'flex', alignItems: 'center', gap: '6px',
        padding: '6px 8px', borderTop: '1px solid ' + THEME.border,
        flex: '0 0 auto', background: THEME.panel });
      var prompt = h('span', null, '›');
      style(prompt, { color: THEME.accent, fontWeight: '800',
        fontSize: '15px' });
      replRow.appendChild(prompt);
      var repl = baseInput('輸入 JavaScript，按 Enter 執行（↑↓ 瀏覽歷史）');
      style(repl, { flex: '1 1 auto',
        fontFamily: 'Consolas, monospace', background: THEME.code });
      replRow.appendChild(repl);
      var runBtn = baseButton('執行');
      replRow.appendChild(runBtn);
      wrap.appendChild(replRow);
      body.appendChild(wrap);

      function renderLevelChips() {
        clearNode(levelChips);
        var summary = consoleSummary(state.tab.consoleLog || []);
        [['all', '全部 ' + summary.total],
         ['error', '錯誤 ' + summary.error],
         ['warn', '警告 ' + summary.warn],
         ['info', '資訊 ' + summary.info],
         ['log', 'log ' + summary.log]].forEach(function (pair) {
          var active = pair[0] === 'all'
            ? !state.consoleLevels
            : state.consoleLevels &&
              state.consoleLevels.indexOf(pair[0]) !== -1;
          levelChips.appendChild(chip(pair[1], !!active, function () {
            state.consoleLevels = pair[0] === 'all' ? null : [pair[0]];
            renderLevelChips();
            renderList();
          }));
        });
      }
      function renderList() {
        clearNode(listHost);
        var entries = filterConsoleLog(state.tab.consoleLog || [], {
          levels: state.consoleLevels,
          query: state.consoleFilter
        });
        if (!entries.length) {
          listHost.appendChild(emptyState(
            '主控台目前沒有訊息。\n在下方輸入 JavaScript 試試，例如 1 + 2 或 document.title'));
          return;
        }
        entries.forEach(function (entry) {
          listHost.appendChild(consoleRow(entry));
        });
        listHost.scrollTop = listHost.scrollHeight;
      }
      function consoleRow(entry) {
        var meta = consoleLevelMeta(entry.level);
        var row = h('div', 'kb-dt-console-row');
        style(row, {
          display: 'flex', gap: '8px', padding: '3px 10px',
          borderBottom: '1px solid rgba(255,255,255,0.04)',
          alignItems: 'flex-start',
          background: entry.level === 'error'
            ? 'rgba(255,107,107,0.08)'
            : (entry.level === 'warn' || entry.level === 'warning'
              ? 'rgba(232,197,71,0.07)' : 'transparent')
        });
        var icon = h('span', null, meta.icon);
        style(icon, { color: meta.color, flex: '0 0 auto',
          width: '16px', textAlign: 'center' });
        row.appendChild(icon);
        var main = h('div');
        style(main, { flex: '1 1 auto', minWidth: '0',
          wordBreak: 'break-word', whiteSpace: 'pre-wrap' });
        if (entry.args && entry.args.length &&
            entry.args.some(function (a) {
              return isObj(a) || typeof a === 'function';
            })) {
          entry.args.forEach(function (arg, i) {
            if (i) main.appendChild(h('span', null, ' '));
            main.appendChild(valueView(arg));
          });
        } else {
          var text = h('span', null, entry.text);
          text.style.color = entry.level === 'error' ? THEME.error
            : THEME.text;
          main.appendChild(text);
        }
        if (entry.stack) {
          var stack = h('div', null, String(entry.stack));
          style(stack, { color: THEME.muted, fontSize: '11px',
            marginTop: '3px', whiteSpace: 'pre-wrap' });
          main.appendChild(stack);
        }
        row.appendChild(main);
        if (entry.time) {
          var time = h('span', null, formatClock(entry.time));
          style(time, { color: THEME.muted, fontSize: '10px',
            flex: '0 0 auto' });
          row.appendChild(time);
        }
        return row;
      }
      function valueView(value) {
        var tree = formatValueTree(value);
        if (!tree.expandable) {
          var span = h('span', null, tree.label);
          span.style.color = valueColor(value);
          return span;
        }
        var details = h('details', 'kb-dt-value');
        style(details, { display: 'inline-block', verticalAlign: 'top' });
        var summaryEl = h('summary', null, tree.label);
        summaryEl.style.cursor = 'pointer';
        summaryEl.style.color = valueColor(value);
        details.appendChild(summaryEl);
        var kids = h('div');
        style(kids, { paddingLeft: '16px' });
        tree.children.forEach(function (child) {
          var line = h('div');
          var key = h('span', null, child.key + ': ');
          key.style.color = THEME.attr;
          line.appendChild(key);
          if (child.expandable) {
            var childDetails = h('details');
            childDetails.style.display = 'inline-block';
            var childSummary = h('summary', null, child.label);
            childSummary.style.cursor = 'pointer';
            childDetails.appendChild(childSummary);
            var grand = h('div');
            style(grand, { paddingLeft: '16px' });
            child.children.forEach(function (gc) {
              var gLine = h('div');
              var gKey = h('span', null, gc.key + ': ');
              gKey.style.color = THEME.attr;
              gLine.appendChild(gKey);
              gLine.appendChild(h('span', null, gc.label));
              grand.appendChild(gLine);
            });
            childDetails.appendChild(grand);
            line.appendChild(childDetails);
          } else {
            line.appendChild(h('span', null, child.label));
          }
          kids.appendChild(line);
        });
        details.appendChild(kids);
        return details;
      }
      function valueColor(value) {
        var tag = typeTag(value);
        if (tag === 'string') return THEME.string;
        if (tag === 'number' || tag === 'bigint') return THEME.number;
        if (tag === 'boolean' || tag === 'null' ||
            tag === 'undefined') return THEME.keyword;
        if (tag === 'function') return THEME.info;
        if (tag === 'node') return THEME.tag;
        if (tag === 'error') return THEME.error;
        return THEME.text;
      }
      function pushLocal(entry) {
        if (!isArr(state.tab.consoleLog)) state.tab.consoleLog = [];
        state.tab.consoleLog.push(entry);
      }
      function evaluateRepl() {
        var code = repl.value.trim();
        if (!code) return;
        state.consoleHistory.push(code);
        state.historyIndex = state.consoleHistory.length;
        repl.value = '';
        pushLocal({ level: 'input', text: code, time: Date.now() });
        var result;
        if (state.tab && isFn(state.tab.evaluate)) {
          try { result = state.tab.evaluate(code); }
          catch (e) {
            result = { ok: false, error: e };
          }
        } else {
          result = { ok: false,
            error: new Error('此分頁不支援 evaluate（無 JS 執行環境）') };
        }
        if (result && result.ok) {
          pushLocal({ level: 'result',
            text: formatValue(result.value),
            args: [result.value], time: Date.now() });
        } else {
          var err = result && result.error;
          pushLocal({ level: 'error',
            text: err ? (err.name ? err.name + ': ' : '') +
              (err.message || String(err)) : '執行失敗',
            stack: err && err.stack ? String(err.stack) : null,
            time: Date.now() });
        }
        renderLevelChips();
        renderList();
        repl.focus();
      }
      clearBtn.addEventListener('click', function () {
        if (state.tab) state.tab.consoleLog = [];
        renderLevelChips();
        renderList();
        setStatus('主控台已清除');
      });
      filterInput.addEventListener('input', function () {
        state.consoleFilter = filterInput.value;
        renderList();
      });
      runBtn.addEventListener('click', evaluateRepl);
      repl.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          evaluateRepl();
        } else if (ev.key === 'ArrowUp') {
          ev.preventDefault();
          if (state.historyIndex > 0) {
            state.historyIndex--;
            repl.value =
              state.consoleHistory[state.historyIndex] || '';
          }
        } else if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          if (state.historyIndex < state.consoleHistory.length) {
            state.historyIndex++;
            repl.value =
              state.consoleHistory[state.historyIndex] || '';
          }
        } else if (ev.key === 'l' && (ev.ctrlKey || ev.metaKey)) {
          ev.preventDefault();
          if (state.tab) state.tab.consoleLog = [];
          renderLevelChips();
          renderList();
        }
      });
      renderLevelChips();
      renderList();
      var summary = consoleSummary(state.tab.consoleLog || []);
      setStatus('主控台：' + summary.total + ' 則訊息，' +
        summary.error + ' 錯誤，' + summary.warn + ' 警告');
      setTimeout(function () {
        if (!state.destroyed && state.panel === 'console') repl.focus();
      }, 0);
    }

    /* ---------- Network 面板 ---------- */

    function renderNetwork() {
      var wrap = h('div', 'kb-dt-network');
      style(wrap, { display: 'flex', flexDirection: 'column',
        flex: '1 1 auto', minHeight: '0' });
      var toolbar = h('div', 'kb-dt-toolbar');
      style(toolbar, { display: 'flex', gap: '6px', padding: '6px 8px',
        alignItems: 'center', flexWrap: 'wrap', flex: '0 0 auto',
        borderBottom: '1px solid ' + THEME.border });
      var query = baseInput('篩選 URL、方法或狀態碼…');
      query.value = state.networkQuery;
      style(query, { flex: '1 1 160px' });
      toolbar.appendChild(query);
      var typeChips = h('div');
      style(typeChips, { display: 'flex', gap: '4px', flexWrap: 'wrap' });
      toolbar.appendChild(typeChips);
      var clearBtn = baseButton('⊘ 清除');
      toolbar.appendChild(clearBtn);
      wrap.appendChild(toolbar);
      var summaryBar = h('div', 'kb-dt-network-summary');
      style(summaryBar, { padding: '6px 10px', fontSize: '11px',
        color: THEME.muted, borderBottom: '1px solid ' + THEME.border,
        flex: '0 0 auto', lineHeight: '1.7' });
      wrap.appendChild(summaryBar);
      var tableHost = h('div', 'kb-dt-network-table');
      style(tableHost, { flex: '1 1 auto', overflow: 'auto',
        minHeight: '0' });
      wrap.appendChild(tableHost);
      body.appendChild(wrap);

      var typeLabels = { all: '全部', document: '文件',
        stylesheet: 'CSS', script: 'JS', image: '圖片', font: '字型',
        xhr: 'XHR', fetch: 'Fetch', media: '媒體',
        websocket: 'WS', other: '其他' };
      function renderTypeChips() {
        clearNode(typeChips);
        var summary = networkSummary(state.tab.networkLog || []);
        Object.keys(typeLabels).forEach(function (type) {
          if (type !== 'all' && !summary.byType[type].count) return;
          var label = typeLabels[type] + (type === 'all'
            ? ' ' + summary.total
            : ' ' + summary.byType[type].count);
          typeChips.appendChild(chip(label,
            state.networkType === type, function () {
              state.networkType = type;
              renderTypeChips();
              renderTable();
            }));
        });
      }
      function renderSummary() {
        var summary = networkSummary(state.tab.networkLog || []);
        clearNode(summaryBar);
        var parts = [
          summary.total + ' 個請求',
          '傳輸 ' + formatBytes(summary.totalSize),
          '完成於 ' + formatMs(summary.finishMs),
          '平均 ' + formatMs(summary.averageTimeMs)
        ];
        if (summary.failed) parts.push(summary.failed + ' 個失敗');
        if (summary.cached) parts.push(summary.cached + ' 個快取');
        summaryBar.appendChild(h('span', null, parts.join(' · ')));
        var typeParts = NETWORK_TYPES.filter(function (t) {
          return summary.byType[t].count;
        }).map(function (t) {
          return typeLabels[t] + ' ' +
            formatBytes(summary.byType[t].size) + '（' +
            formatPercent(summary.byType[t].size, summary.totalSize) +
            '）';
        });
        if (typeParts.length) {
          var detail = h('div', null, typeParts.join(' · '));
          summaryBar.appendChild(detail);
        }
      }
      function statusColor(entry) {
        if (entry.failed) return THEME.error;
        if (entry.statusClass === '3xx') return THEME.warning;
        if (entry.cached) return THEME.muted;
        return THEME.success;
      }
      function renderTable() {
        clearNode(tableHost);
        var entries = filterNetwork(state.tab.networkLog || [], {
          types: state.networkType === 'all'
            ? null : [state.networkType],
          query: state.networkQuery,
          sortBy: state.networkSort,
          sortDir: state.networkSortDir
        });
        if (!entries.length) {
          tableHost.appendChild(emptyState(
            (state.tab.networkLog || []).length
              ? '沒有符合篩選的請求。'
              : '尚無網路請求紀錄。重新載入頁面後再查看。'));
          return;
        }
        var waterfall = waterfallModel(state.tab.networkLog || []);
        var fallByIndex = {};
        waterfall.rows.forEach(function (row) {
          fallByIndex[row.entry.index] = row;
        });
        var table = h('table', 'kb-dt-table');
        style(table, { width: '100%', borderCollapse: 'collapse',
          fontSize: '12px' });
        var thead = h('thead');
        var headRow = h('tr');
        [['name', '名稱'], ['status', '狀態'], ['type', '類型'],
         ['size', '大小'], ['timeMs', '時間'],
         [null, '瀑布圖（示意）']].forEach(function (col) {
          var th = h('th', null, col[1] +
            (state.networkSort === col[0]
              ? (state.networkSortDir === 'desc' ? ' ▼' : ' ▲') : ''));
          style(th, { textAlign: 'left', padding: '5px 10px',
            color: THEME.muted, fontSize: '11px', fontWeight: '600',
            borderBottom: '1px solid ' + THEME.border,
            position: 'sticky', top: '0', background: THEME.panel,
            cursor: col[0] ? 'pointer' : 'default',
            whiteSpace: 'nowrap' });
          if (col[0]) {
            th.title = '點擊排序';
            th.addEventListener('click', function () {
              if (state.networkSort === col[0]) {
                state.networkSortDir =
                  state.networkSortDir === 'desc' ? 'asc' : 'desc';
              } else {
                state.networkSort = col[0];
                state.networkSortDir = 'desc';
              }
              renderTable();
            });
          }
          headRow.appendChild(th);
        });
        thead.appendChild(headRow);
        table.appendChild(thead);
        var tbody = h('tbody');
        entries.forEach(function (entry, i) {
          var tr = h('tr', 'kb-dt-network-row');
          tr.style.background = i % 2 ? THEME.panel : 'transparent';
          tr.style.cursor = 'pointer';
          var tdName = h('td');
          style(tdName, { padding: '4px 10px', maxWidth: '340px' });
          var nameLine = h('div', null,
            entry.method + ' ' + entry.name);
          style(nameLine, { fontFamily: 'Consolas, monospace',
            whiteSpace: 'nowrap', overflow: 'hidden',
            textOverflow: 'ellipsis' });
          var urlLine = h('div', null, entry.url);
          style(urlLine, { color: THEME.muted, fontSize: '10px',
            whiteSpace: 'nowrap', overflow: 'hidden',
            textOverflow: 'ellipsis' });
          tdName.appendChild(nameLine);
          tdName.appendChild(urlLine);
          tdName.title = entry.url;
          tr.appendChild(tdName);
          var tdStatus = h('td', null,
            entry.status + (entry.statusText
              ? ' ' + entry.statusText : ''));
          style(tdStatus, { padding: '4px 10px',
            color: statusColor(entry), whiteSpace: 'nowrap' });
          tr.appendChild(tdStatus);
          var tdType = h('td', null, typeLabels[entry.type] ||
            entry.type);
          style(tdType, { padding: '4px 10px', color: THEME.muted });
          tr.appendChild(tdType);
          var tdSize = h('td', null, formatBytes(entry.size));
          style(tdSize, { padding: '4px 10px', whiteSpace: 'nowrap',
            fontFamily: 'Consolas, monospace' });
          tr.appendChild(tdSize);
          var tdTime = h('td', null, formatMs(entry.timeMs));
          style(tdTime, { padding: '4px 10px', whiteSpace: 'nowrap',
            fontFamily: 'Consolas, monospace' });
          tr.appendChild(tdTime);
          var tdFall = h('td');
          style(tdFall, { padding: '4px 10px', width: '22%' });
          var track = h('div');
          style(track, { position: 'relative', height: '10px',
            background: 'rgba(255,255,255,0.06)', borderRadius: '2px' });
          var fall = fallByIndex[entry.index];
          if (fall) {
            var bar = h('div');
            style(bar, {
              position: 'absolute', top: '1px', height: '8px',
              left: fall.leftPct + '%',
              width: Math.min(100 - fall.leftPct, fall.widthPct) + '%',
              background: statusColor(entry), borderRadius: '2px',
              minWidth: '3px'
            });
            bar.title = '開始 ' + formatMs(fall.startMs) +
              '，結束 ' + formatMs(fall.endMs);
            track.appendChild(bar);
          }
          tdFall.appendChild(track);
          tr.appendChild(tdFall);
          var detailRow = h('tr', 'kb-dt-network-detail');
          detailRow.style.display = 'none';
          var detailCell = h('td');
          detailCell.colSpan = 6;
          style(detailCell, { padding: '8px 14px',
            background: THEME.code, fontFamily: 'Consolas, monospace',
            fontSize: '11px', lineHeight: '1.8',
            wordBreak: 'break-all' });
          detailCell.textContent =
            'URL：' + entry.url + '\n方法：' + entry.method +
            '　狀態：' + entry.status + ' ' + entry.statusText +
            '\n類型：' + entry.type + '　大小：' +
            formatBytes(entry.size) + '（' + entry.size + ' bytes）' +
            '\n耗時：' + formatMs(entry.timeMs) +
            '　主機：' + urlHost(entry.url) +
            (entry.cached ? '\n快取：是' : '');
          detailCell.style.whiteSpace = 'pre-wrap';
          detailRow.appendChild(detailCell);
          tr.addEventListener('click', function () {
            detailRow.style.display =
              detailRow.style.display === 'none' ? '' : 'none';
          });
          tbody.appendChild(tr);
          tbody.appendChild(detailRow);
        });
        table.appendChild(tbody);
        tableHost.appendChild(table);
      }
      query.addEventListener('input', function () {
        state.networkQuery = query.value;
        renderTable();
      });
      clearBtn.addEventListener('click', function () {
        if (state.tab) state.tab.networkLog = [];
        renderTypeChips();
        renderSummary();
        renderTable();
        setStatus('網路紀錄已清除');
      });
      renderTypeChips();
      renderSummary();
      renderTable();
      var summary = networkSummary(state.tab.networkLog || []);
      setStatus('網路：' + summary.total + ' 個請求，傳輸 ' +
        formatBytes(summary.totalSize) + '，' + summary.failed +
        ' 個失敗');
    }

    /* ---------- Performance 面板（示意） ---------- */

    function renderPerformance() {
      var model = performanceModel(state.tab);
      var wrap = h('div', 'kb-dt-performance');
      style(wrap, { flex: '1 1 auto', overflow: 'auto', minHeight: '0',
        paddingBottom: '14px' });
      var banner = h('div', 'kb-dt-sim-banner',
        '⚠ ' + model.note);
      style(banner, { margin: '10px 12px 0', padding: '7px 10px',
        background: 'rgba(232,197,71,0.12)', color: THEME.warning,
        borderRadius: '4px', fontSize: '11px' });
      wrap.appendChild(banner);
      var top = h('div');
      style(top, { display: 'flex', alignItems: 'flex-start',
        gap: '8px', padding: '4px 8px 0', flexWrap: 'wrap' });
      top.appendChild(scoreRing(model.score, '效能分數（示意）'));
      var milestones = h('div');
      style(milestones, { flex: '1 1 260px', paddingTop: '8px' });
      model.milestones.forEach(function (m) {
        var row = h('div');
        style(row, { display: 'flex', justifyContent: 'space-between',
          padding: '3px 10px', borderBottom: '1px solid ' +
          THEME.border, maxWidth: '420px' });
        row.appendChild(h('span', null, m.label));
        var val = h('span', null, formatMs(m.ms));
        style(val, { fontFamily: 'Consolas, monospace',
          color: THEME.info });
        row.appendChild(val);
        milestones.appendChild(row);
      });
      var mem = h('div', null, 'DOM 記憶體估計：' +
        formatBytes(model.memoryEstimate.domBytes) + '（' +
        model.memoryEstimate.note + '）');
      style(mem, { padding: '6px 10px', color: THEME.muted,
        fontSize: '11px' });
      milestones.appendChild(mem);
      top.appendChild(milestones);
      wrap.appendChild(top);
      wrap.appendChild(sectionTitle('階段耗時（示意推導）'));
      var maxMs = Math.max.apply(null,
        model.phases.map(function (p) { return p.ms; }).concat([1]));
      model.phases.forEach(function (phase) {
        var row = h('div', 'kb-dt-phase');
        style(row, { display: 'flex', alignItems: 'center', gap: '10px',
          padding: '3px 14px' });
        var label = h('span', null, phase.label);
        style(label, { width: '84px', flex: '0 0 auto' });
        row.appendChild(label);
        var track = h('div');
        style(track, { flex: '1 1 auto', height: '14px',
          background: 'rgba(255,255,255,0.06)', borderRadius: '3px',
          position: 'relative', minWidth: '60px' });
        var bar = h('div');
        style(bar, { height: '100%', borderRadius: '3px',
          width: Math.max(1.5, phase.ms / maxMs * 100) + '%',
          background: phase.color });
        track.appendChild(bar);
        row.appendChild(track);
        var val = h('span', null,
          formatMs(phase.ms) + '（' + phase.pct + '%）');
        style(val, { width: '128px', flex: '0 0 auto',
          fontFamily: 'Consolas, monospace', fontSize: '11px' });
        row.appendChild(val);
        var note = h('span', null, phase.note);
        style(note, { color: THEME.muted, fontSize: '11px',
          width: '130px', flex: '0 0 auto' });
        row.appendChild(note);
        wrap.appendChild(row);
      });
      var totalRow = h('div', null,
        '總計（示意）：' + formatMs(model.totalMs));
      style(totalRow, { padding: '6px 14px', color: THEME.muted });
      wrap.appendChild(totalRow);
      wrap.appendChild(sectionTitle('預算檢查'));
      var budgetTable = h('table', 'kb-dt-table');
      style(budgetTable, { width: 'calc(100% - 24px)',
        margin: '0 12px', borderCollapse: 'collapse' });
      model.budgets.forEach(function (budget, i) {
        var tr = h('tr');
        tr.style.background = i % 2 ? THEME.panel : 'transparent';
        var fmtVal = budget.format === 'bytes'
          ? formatBytes(budget.value)
          : formatNumber(budget.value) + ' ' + budget.unit;
        var fmtBudget = budget.format === 'bytes'
          ? formatBytes(budget.budget)
          : formatNumber(budget.budget) + ' ' + budget.unit;
        var tdLabel = h('td', null, budget.label);
        style(tdLabel, { padding: '4px 10px' });
        var tdVal = h('td', null, fmtVal + ' / ' + fmtBudget);
        style(tdVal, { padding: '4px 10px',
          fontFamily: 'Consolas, monospace' });
        var tdStatus = h('td');
        style(tdStatus, { padding: '4px 10px' });
        tdStatus.appendChild(badge(
          budget.status === 'good' ? '良好'
            : (budget.status === 'warn' ? '接近上限' : '超出預算'),
          budget.status === 'good' ? THEME.success
            : (budget.status === 'warn' ? THEME.warning
              : THEME.error)));
        tr.appendChild(tdLabel);
        tr.appendChild(tdVal);
        tr.appendChild(tdStatus);
        budgetTable.appendChild(tr);
      });
      wrap.appendChild(budgetTable);
      wrap.appendChild(sectionTitle('DOM 統計'));
      var counts = model.counts;
      var statsText = '節點 ' + formatNumber(counts.total) +
        '（元素 ' + formatNumber(counts.elements) + '、文字 ' +
        formatNumber(counts.text) + '、註解 ' + counts.comments +
        '）· 版面盒 ' + formatNumber(counts.withBox) +
        ' · 最大深度 ' + counts.maxDepth;
      var statsDiv = h('div', null, statsText);
      style(statsDiv, { padding: '2px 14px', color: THEME.muted });
      wrap.appendChild(statsDiv);
      if (model.topTags.length) {
        var tagsDiv = h('div', null, '常見標籤：' +
          model.topTags.map(function (t) {
            return '<' + t.tag + '> ×' + t.count;
          }).join('、'));
        style(tagsDiv, { padding: '2px 14px', color: THEME.muted,
          fontFamily: 'Consolas, monospace', fontSize: '11px',
          wordBreak: 'break-all' });
        wrap.appendChild(tagsDiv);
      }
      var rerun = baseButton('⟳ 重新推導');
      style(rerun, { margin: '12px 14px 0' });
      rerun.addEventListener('click', function () { render(); });
      wrap.appendChild(rerun);
      body.appendChild(wrap);
      setStatus('效能（示意）：總計 ' + formatMs(model.totalMs) +
        '，分數 ' + model.score);
    }

    /* ---------- Audits 面板 ---------- */

    function runAudits() {
      var doc = state.tab && state.tab.doc;
      state.a11yIssues = a11yAudit(doc);
      state.seoIssues = seoAudit(doc);
      state.auditsRun = true;
    }
    function renderAudits() {
      var wrap = h('div', 'kb-dt-audits');
      style(wrap, { display: 'flex', flexDirection: 'column',
        flex: '1 1 auto', minHeight: '0' });
      var toolbar = h('div', 'kb-dt-toolbar');
      style(toolbar, { display: 'flex', gap: '8px', padding: '8px 10px',
        alignItems: 'center', flexWrap: 'wrap', flex: '0 0 auto',
        borderBottom: '1px solid ' + THEME.border });
      var runBtn = baseButton(state.auditsRun ? '⟳ 重新稽核' : '▶ 執行稽核');
      style(runBtn, { background: THEME.selected, color: '#ffffff',
        borderColor: THEME.accent, padding: '4px 14px' });
      toolbar.appendChild(runBtn);
      var filterChips = h('div');
      style(filterChips, { display: 'flex', gap: '4px' });
      toolbar.appendChild(filterChips);
      wrap.appendChild(toolbar);
      var content = h('div', 'kb-dt-audits-body');
      style(content, { flex: '1 1 auto', overflow: 'auto',
        minHeight: '0', paddingBottom: '14px' });
      wrap.appendChild(content);
      body.appendChild(wrap);

      function renderFilterChips() {
        clearNode(filterChips);
        [['all', '全部'], ['error', '錯誤'], ['warning', '警告'],
         ['info', '提示']].forEach(function (pair) {
          filterChips.appendChild(chip(pair[1],
            state.auditFilter === pair[0], function () {
              state.auditFilter = pair[0];
              renderFilterChips();
              renderContent();
            }));
        });
      }
      function issueRow(issue) {
        var meta = severityMeta(issue.severity);
        var row = h('div', 'kb-dt-issue');
        style(row, {
          display: 'flex', gap: '9px', padding: '6px 14px',
          borderBottom: '1px solid rgba(255,255,255,0.05)',
          cursor: issue.node ? 'pointer' : 'default',
          alignItems: 'flex-start'
        });
        var icon = h('span', null, meta.icon);
        style(icon, { color: meta.color, flex: '0 0 auto',
          width: '16px', textAlign: 'center', fontWeight: '700' });
        row.appendChild(icon);
        var main = h('div');
        style(main, { flex: '1 1 auto', minWidth: '0' });
        var msg = h('div', null, issue.message);
        main.appendChild(msg);
        if (issue.detail) {
          var detail = h('div', null, issue.detail);
          style(detail, { color: THEME.muted, fontSize: '11px',
            marginTop: '2px' });
          main.appendChild(detail);
        }
        if (issue.selector) {
          var sel = h('div', null, issue.selector);
          style(sel, { color: THEME.accent, fontSize: '11px',
            fontFamily: 'Consolas, monospace', marginTop: '2px',
            wordBreak: 'break-all' });
          main.appendChild(sel);
        }
        row.appendChild(main);
        row.appendChild(badge(meta.label, meta.color));
        if (issue.node) {
          row.title = '點擊在元素樹中選取';
          row.addEventListener('mouseenter', function () {
            row.style.background = THEME.hover;
            onHighlight(issue.node);
          });
          row.addEventListener('mouseleave', function () {
            row.style.background = 'transparent';
            onHighlight(state.selected || null);
          });
          row.addEventListener('click', function () {
            selectNode(issue.node);
          });
        }
        return row;
      }
      function issueSection(titleText, issues, score) {
        var section = h('div', 'kb-dt-audit-section');
        var head = h('div');
        style(head, { display: 'flex', alignItems: 'center',
          gap: '12px', padding: '6px 8px 0' });
        head.appendChild(scoreRing(score, titleText));
        var summary = auditSummary(issues);
        var summaryText = h('div', null,
          '共 ' + summary.total + ' 項：' + summary.error + ' 錯誤、' +
          summary.warning + ' 警告、' + summary.info + ' 提示');
        style(summaryText, { color: THEME.muted });
        head.appendChild(summaryText);
        section.appendChild(head);
        var filtered = issues.filter(function (issue) {
          return state.auditFilter === 'all' ||
            issue.severity === state.auditFilter;
        });
        if (!filtered.length) {
          section.appendChild(emptyState(issues.length
            ? '此嚴重程度沒有問題。'
            : '🎉 沒有發現問題，做得好！'));
        }
        filtered.forEach(function (issue) {
          section.appendChild(issueRow(issue));
        });
        return section;
      }
      function renderContent() {
        clearNode(content);
        if (!state.auditsRun) {
          content.appendChild(emptyState(
            '按下「執行稽核」檢查無障礙（alt、label、標題階層、對比…）\n' +
            '與 SEO（title、meta description、h1…）。'));
          return;
        }
        content.appendChild(issueSection('無障礙',
          state.a11yIssues, auditSummary(state.a11yIssues).score));
        content.appendChild(issueSection('SEO',
          state.seoIssues, auditSummary(state.seoIssues).score));
        var facts = seoFacts(state.tab && state.tab.doc);
        content.appendChild(sectionTitle('SEO 事實'));
        var factsDiv = h('div', null,
          '標題 ' + facts.titleLength + ' 字 · 描述 ' +
          facts.descriptionLength + ' 字 · h1 ×' + facts.h1Count +
          ' · h2 ×' + facts.h2Count + ' · 圖片 ' + facts.imageCount +
          ' · 連結 ' + facts.linkCount + ' · 內文約 ' +
          formatNumber(facts.wordCount) + ' 字');
        style(factsDiv, { padding: '2px 14px', color: THEME.muted });
        content.appendChild(factsDiv);
      }
      runBtn.addEventListener('click', function () {
        runAudits();
        runBtn.textContent = '⟳ 重新稽核';
        renderContent();
        setStatus('稽核完成：無障礙 ' + state.a11yIssues.length +
          ' 項、SEO ' + state.seoIssues.length + ' 項');
      });
      renderFilterChips();
      renderContent();
      if (state.auditsRun) {
        setStatus('稽核：無障礙 ' + state.a11yIssues.length +
          ' 項、SEO ' + state.seoIssues.length + ' 項');
      } else {
        setStatus('稽核尚未執行');
      }
    }

    /* ---------- Sources 面板 ---------- */

    function renderSources() {
      var source = serializeDocument(state.tab);
      var lines = sourceLines(source);
      var stats = sourceStats(source);
      var wrap = h('div', 'kb-dt-sources');
      style(wrap, { display: 'flex', flexDirection: 'column',
        flex: '1 1 auto', minHeight: '0' });
      var toolbar = h('div', 'kb-dt-toolbar');
      style(toolbar, { display: 'flex', gap: '6px', padding: '6px 8px',
        alignItems: 'center', flexWrap: 'wrap', flex: '0 0 auto',
        borderBottom: '1px solid ' + THEME.border });
      var urlLabel = h('span', null,
        'view-source:' + truncate(state.tab.url || '', 48));
      style(urlLabel, { fontFamily: 'Consolas, monospace',
        color: THEME.muted, fontSize: '11px' });
      toolbar.appendChild(urlLabel);
      var find = baseInput('在原始碼中尋找…（Enter 下一個）');
      find.value = state.sourceQuery;
      style(find, { flex: '1 1 170px' });
      toolbar.appendChild(find);
      var matchLabel = h('span', 'kb-dt-match-label');
      style(matchLabel, { color: THEME.muted, fontSize: '11px',
        minWidth: '64px' });
      toolbar.appendChild(matchLabel);
      var prevBtn = baseButton('↑', '上一個符合');
      var nextBtn = baseButton('↓', '下一個符合');
      toolbar.appendChild(prevBtn);
      toolbar.appendChild(nextBtn);
      var wrapBtn = baseButton(state.sourceWrap ? '不換行' : '自動換行');
      toolbar.appendChild(wrapBtn);
      var copyBtn = baseButton('複製原始碼');
      toolbar.appendChild(copyBtn);
      wrap.appendChild(toolbar);
      var codeHost = h('div', 'kb-dt-source-code');
      style(codeHost, { flex: '1 1 auto', overflow: 'auto',
        minHeight: '0', background: THEME.code,
        fontFamily: 'Consolas, "Courier New", monospace',
        fontSize: '12px', lineHeight: '1.55' });
      wrap.appendChild(codeHost);
      body.appendChild(wrap);

      var matches = [];
      var lineEls = [];
      function tokenColor(kind) {
        if (kind === 'tag') return THEME.tag;
        if (kind === 'attr') return THEME.attr;
        if (kind === 'string') return THEME.string;
        if (kind === 'comment') return THEME.comment;
        if (kind === 'doctype') return THEME.keyword;
        if (kind === 'entity') return THEME.warning;
        return THEME.text;
      }
      function renderCode() {
        clearNode(codeHost);
        lineEls = [];
        var matchLines = {};
        matches.forEach(function (m) { matchLines[m.line] = 1; });
        var currentLine = state.sourceMatchIndex >= 0 &&
          matches[state.sourceMatchIndex]
          ? matches[state.sourceMatchIndex].line : -1;
        lines.forEach(function (line, i) {
          var row = h('div', 'kb-dt-source-line');
          style(row, { display: 'flex',
            background: i + 1 === currentLine
              ? 'rgba(77,163,255,0.22)'
              : (matchLines[i + 1]
                ? 'rgba(232,197,71,0.10)' : 'transparent') });
          var gutter = h('span', null, String(i + 1));
          style(gutter, { width: '48px', flex: '0 0 auto',
            textAlign: 'right', paddingRight: '12px',
            color: THEME.muted, userSelect: 'none',
            borderRight: '1px solid ' + THEME.border,
            marginRight: '12px' });
          row.appendChild(gutter);
          var code = h('span');
          style(code, {
            whiteSpace: state.sourceWrap ? 'pre-wrap' : 'pre',
            wordBreak: state.sourceWrap ? 'break-all' : 'normal',
            flex: '1 1 auto'
          });
          if (!line) {
            code.textContent = ' ';
          } else {
            highlightHtmlLine(line).forEach(function (token) {
              var span = h('span', null, token.text);
              span.style.color = tokenColor(token.kind);
              if (token.kind === 'comment') {
                span.style.fontStyle = 'italic';
              }
              code.appendChild(span);
            });
          }
          row.appendChild(code);
          lineEls.push(row);
          codeHost.appendChild(row);
        });
      }
      function updateMatches(jump) {
        matches = findInSource(source, state.sourceQuery);
        if (!state.sourceQuery) {
          state.sourceMatchIndex = -1;
          matchLabel.textContent = '';
        } else if (!matches.length) {
          state.sourceMatchIndex = -1;
          matchLabel.textContent = '無符合';
        } else {
          if (state.sourceMatchIndex < 0 ||
              state.sourceMatchIndex >= matches.length) {
            state.sourceMatchIndex = 0;
          }
          matchLabel.textContent = (state.sourceMatchIndex + 1) +
            ' / ' + matches.length;
        }
        renderCode();
        if (jump && state.sourceMatchIndex >= 0) {
          var el = lineEls[matches[state.sourceMatchIndex].line - 1];
          if (el && el.scrollIntoView) {
            el.scrollIntoView({ block: 'center' });
          }
        }
      }
      function stepMatch(delta) {
        if (!matches.length) return;
        state.sourceMatchIndex =
          (state.sourceMatchIndex + delta + matches.length) %
          matches.length;
        updateMatches(true);
      }
      find.addEventListener('input', debounce(function () {
        state.sourceQuery = find.value;
        state.sourceMatchIndex = -1;
        updateMatches(false);
      }, 160));
      find.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          state.sourceQuery = find.value;
          if (!matches.length) updateMatches(true);
          else stepMatch(ev.shiftKey ? -1 : 1);
        }
      });
      prevBtn.addEventListener('click', function () { stepMatch(-1); });
      nextBtn.addEventListener('click', function () { stepMatch(1); });
      wrapBtn.addEventListener('click', function () {
        state.sourceWrap = !state.sourceWrap;
        wrapBtn.textContent = state.sourceWrap ? '不換行' : '自動換行';
        renderCode();
      });
      copyBtn.addEventListener('click', function () {
        copyText(source, function (ok) {
          setStatus(ok ? '已複製原始碼（' + stats.lines + ' 行）'
            : '複製失敗');
        });
      });
      updateMatches(false);
      setStatus('原始碼：' + stats.lines + ' 行、' +
        formatBytes(stats.bytes) + '、' + stats.tags + ' 個標籤');
    }

    // Esc 關閉（焦點在面板內時）；inspect 切換由 UI 團隊處理。
    listen(root, 'keydown', function (ev) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onClose();
      }
    });
    // tab.onUpdate 訂閱（若 runtime 提供）。
    var unsubscribe = null;
    function subscribe() {
      if (unsubscribe) {
        try { unsubscribe(); } catch (e) { }
        unsubscribe = null;
      }
      if (state.tab && isFn(state.tab.onUpdate)) {
        try {
          var maybe = state.tab.onUpdate(debounce(function () {
            if (!state.destroyed) refresh();
          }, 200));
          if (isFn(maybe)) unsubscribe = maybe;
        } catch (e) { }
      }
    }
    var originalSetTab = setTab;
    setTab = function (nextTab) {
      originalSetTab(nextTab);
      subscribe();
    };
    var originalDestroy = destroy;
    destroy = function () {
      if (unsubscribe) {
        try { unsubscribe(); } catch (e) { }
        unsubscribe = null;
      }
      originalDestroy();
    };
    subscribe();
    updateTabBar();
    render();
    return {
      element: root,
      refresh: refresh,
      setTab: setTab,
      destroy: destroy,
      selectNode: selectNode,
      showPanel: showPanel,
      getSelected: function () { return state.selected; },
      getState: function () {
        return { panel: state.panel, height: state.height,
          selected: state.selected, auditsRun: state.auditsRun };
      }
    };
  }

  /* ================= 十六、公開 API ================= */

  B.devtools = {
    // 純模型
    buildTreeModel: buildTreeModel,
    flattenTreeModel: flattenTreeModel,
    findInTreeModel: findInTreeModel,
    expandTreeTo: expandTreeTo,
    searchTreeModel: searchTreeModel,
    treeStats: treeStats,
    nodeLabel: nodeLabel,
    attrsSummary: attrsSummary,
    shortSelector: shortSelector,
    cssPathOf: cssPathOf,
    xpathOf: xpathOf,
    breadcrumbModel: breadcrumbModel,
    boxModelOf: boxModelOf,
    highlightBoxOf: highlightBoxOf,
    isVisibleBox: isVisibleBox,
    stylesModel: stylesModel,
    cascadeExplanation: cascadeExplanation,
    specificityOf: specificityOf,
    formatSpecificity: formatSpecificity,
    parseDeclarations: parseDeclarations,
    formatValue: formatValue,
    formatValueTree: formatValueTree,
    consoleSummary: consoleSummary,
    filterConsoleLog: filterConsoleLog,
    normalizeConsoleEntry: normalizeConsoleEntry,
    networkSummary: networkSummary,
    filterNetwork: filterNetwork,
    waterfallModel: waterfallModel,
    normalizeNetworkEntry: normalizeNetworkEntry,
    performanceModel: performanceModel,
    a11yAudit: a11yAudit,
    seoAudit: seoAudit,
    seoFacts: seoFacts,
    auditSummary: auditSummary,
    accessibleName: accessibleName,
    parseColor: parseColor,
    contrastRatio: contrastRatio,
    contrastGrade: contrastGrade,
    serializeDocument: serializeDocument,
    findInSource: findInSource,
    highlightHtmlLine: highlightHtmlLine,
    sourceStats: sourceStats,
    inspectAt: inspectAt,
    elementSummary: elementSummary,
    tabSummary: tabSummary,
    formatBytes: formatBytes,
    formatMs: formatMs,
    PANELS: PANELS,
    // UI
    createPanel: createPanel
  };
})();
