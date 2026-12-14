/*
 * WhiskyBoss Everything — 迷你瀏覽器 CSS 引擎 (browser-css.js)
 *
 * 單一純 script、無模組、無外部相依 (ES2019)。掛在 KOS.browser.css 之下，
 * 供 HTML/DOM、版面 (layout)、繪製 (paint) 與開發者工具共用：
 *
 *   - 樣式表解析：style rule、@media、@supports、@font-face、@keyframes、
 *     @import、@charset、@page、@layer、@container，含錯誤回復。
 *   - 選擇器解析 / 比對 / 查詢：組合子、屬性運算子、結構與狀態偽類、
 *     :not/:is/:where/:has、偽元素記錄、specificity 計算。
 *   - 值解析：顏色 (具名/hex/rgb/hsl/hwb)、長度與 calc()/min()/max()/clamp()、
 *     時間、角度、漸層、transform、陰影、transition/animation、grid 軌道。
 *   - 簡寫展開 (shorthand expansion) 與約兩百個長寫屬性的註冊表。
 *   - Cascade：UA 樣式表、作者樣式、inline style、!important 排序、
 *     繼承、inherit/initial/unset/revert 關鍵字、currentColor、
 *     自訂屬性 (--x) 與 var() 代入、font-size 解析為 px。
 *   - Media query 解析與比對。
 *
 * 節點契約 (browser-dom.js)：plain object
 *   { nodeType, tagName (大寫), localName, attributes: [{name, value}],
 *     childNodes, parentNode, getAttribute(name),
 *     _styleDecls: [{property, value, important}], _computed, _specified }
 * 文件節點 nodeType 9，具有 documentElement / head / body。
 * 本檔案只讀取上述欄位，不假設任何 class 或原型方法存在；
 * getAttribute 缺席時退回掃描 attributes 陣列。
 */
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.browser = KOS.browser || {};
  var B = KOS.browser;

  /* ================================================================
   * 1. 通用小工具
   * ================================================================ */

  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function clamp(n, lo, hi) {
    if (n < lo) return lo;
    if (n > hi) return hi;
    return n;
  }

  function clamp01(n) {
    return clamp(n, 0, 1);
  }

  function roundTo(n, digits) {
    var f = Math.pow(10, digits);
    return Math.round(n * f) / f;
  }

  /* 把數字格式化成 CSS 用的精簡字串：去除多餘的 0、避免 -0 與科學記號。 */
  function formatNumber(n) {
    if (!isFinite(n)) return '0';
    if (n === 0) return '0';
    var rounded = roundTo(n, 5);
    if (rounded === 0) return '0';
    var s = String(rounded);
    if (s.indexOf('e') !== -1 || s.indexOf('E') !== -1) {
      s = rounded.toFixed(5).replace(/0+$/, '').replace(/\.$/, '');
    }
    return s;
  }

  function formatPx(n) {
    return formatNumber(n) + 'px';
  }

  function trim(s) {
    return String(s === null || s === undefined ? '' : s).trim();
  }

  function lower(s) {
    return trim(s).toLowerCase();
  }

  /* CSS 識別字 (ident) 的寬鬆判斷：允許 -、_、字母、數字 (非開頭)、
   * 非 ASCII 字元 (中文 class 名合法) 與反斜線跳脫。 */
  function isIdentStart(ch) {
    if (!ch) return false;
    var c = ch.charCodeAt(0);
    return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) ||
      c === 95 || c >= 128 || ch === '\\';
  }

  function isIdentChar(ch) {
    if (!ch) return false;
    var c = ch.charCodeAt(0);
    return isIdentStart(ch) || (c >= 48 && c <= 57) || ch === '-';
  }

  function isDigit(ch) {
    return ch >= '0' && ch <= '9';
  }

  function isHexDigit(ch) {
    return isDigit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
  }

  function isWhitespace(ch) {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
  }

  /* 解除 CSS 跳脫：\41  (十六進位碼點)、\x (字面字元)、\<換行> (續行)。 */
  function unescapeCss(str) {
    var s = String(str);
    var out = '';
    var i = 0;
    while (i < s.length) {
      var ch = s[i];
      if (ch !== '\\') {
        out += ch;
        i++;
        continue;
      }
      if (i + 1 >= s.length) {
        i++;
        continue;
      }
      var next = s[i + 1];
      if (next === '\n' || next === '\r' || next === '\f') {
        i += 2;
        if (next === '\r' && s[i] === '\n') i++;
        continue;
      }
      if (isHexDigit(next)) {
        var hex = '';
        var j = i + 1;
        while (j < s.length && hex.length < 6 && isHexDigit(s[j])) {
          hex += s[j];
          j++;
        }
        if (j < s.length && isWhitespace(s[j])) j++;
        var code = parseInt(hex, 16);
        if (code === 0 || code > 0x10FFFF) code = 0xFFFD;
        out += String.fromCodePoint(code);
        i = j;
        continue;
      }
      out += next;
      i += 2;
    }
    return out;
  }

  /* 把字串跳脫成合法的 CSS 識別字 (類似 CSS.escape)。 */
  function escapeIdent(str) {
    var s = String(str);
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      var c = ch.charCodeAt(0);
      if (c === 0) {
        out += '\uFFFD';
      } else if ((c >= 1 && c <= 31) || c === 127) {
        out += '\\' + c.toString(16) + ' ';
      } else if (i === 0 && isDigit(ch)) {
        out += '\\' + c.toString(16) + ' ';
      } else if (i === 1 && isDigit(ch) && s[0] === '-') {
        out += '\\' + c.toString(16) + ' ';
      } else if (i === 0 && ch === '-' && s.length === 1) {
        out += '\\-';
      } else if (c >= 128 || ch === '-' || ch === '_' || isDigit(ch) ||
          (c >= 65 && c <= 90) || (c >= 97 && c <= 122)) {
        out += ch;
      } else {
        out += '\\' + ch;
      }
    }
    return out;
  }

  /* 去除字串兩端的引號並解除跳脫；不是引號字串時原樣回傳 (trim 後)。 */
  function unquote(str) {
    var s = trim(str);
    if (s.length >= 2 &&
        ((s[0] === '"' && s[s.length - 1] === '"') ||
         (s[0] === "'" && s[s.length - 1] === "'"))) {
      return unescapeCss(s.slice(1, -1));
    }
    return s;
  }

  function quoteCssString(str) {
    return '"' + String(str)
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\a ')
      .replace(/\r/g, '\\d ')
      .replace(/\f/g, '\\c ') + '"';
  }

  /* 移除 /* ... *\/ 註解，但保留字串與 url(...) 內的內容。
   * 未閉合的註解吃到檔尾 (與瀏覽器行為一致)。 */
  function stripComments(src) {
    var s = String(src);
    var out = '';
    var i = 0;
    while (i < s.length) {
      var ch = s[i];
      if (ch === '"' || ch === "'") {
        var end = scanString(s, i);
        out += s.slice(i, end);
        i = end;
        continue;
      }
      if (ch === '/' && s[i + 1] === '*') {
        var close = s.indexOf('*/', i + 2);
        if (close === -1) {
          /* 以空白取代，維持後續 token 不被黏在一起 */
          out += ' ';
          break;
        }
        out += ' ';
        i = close + 2;
        continue;
      }
      out += ch;
      i++;
    }
    return out;
  }

  /* 回傳從 i (引號處) 開始的字串結束位置 (不含)；處理跳脫與未閉合。 */
  function scanString(s, i) {
    var quote = s[i];
    var j = i + 1;
    while (j < s.length) {
      var ch = s[j];
      if (ch === '\\') {
        j += 2;
        continue;
      }
      if (ch === quote) return j + 1;
      if (ch === '\n') return j; /* 未閉合字串在換行處結束 */
      j++;
    }
    return j;
  }

  /* 掃描平衡的括號群組：i 指向 '('，回傳對應 ')' 之後的位置。 */
  function scanParens(s, i) {
    var depth = 0;
    var j = i;
    while (j < s.length) {
      var ch = s[j];
      if (ch === '"' || ch === "'") {
        j = scanString(s, j);
        continue;
      }
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) return j + 1;
      }
      j++;
    }
    return j;
  }

  function scanBrackets(s, i) {
    var j = i + 1;
    while (j < s.length) {
      var ch = s[j];
      if (ch === '"' || ch === "'") {
        j = scanString(s, j);
        continue;
      }
      if (ch === ']') return j + 1;
      j++;
    }
    return j;
  }

  /* 以頂層分隔符切分：括號/中括號/大括號/字串內的分隔符不切。
   * sep 為單一字元，例如 ','、';'、'/'。回傳未 trim 的片段。 */
  function splitTopLevel(str, sep) {
    var s = String(str);
    var parts = [];
    var depthParen = 0;
    var depthBracket = 0;
    var depthBrace = 0;
    var start = 0;
    var i = 0;
    while (i < s.length) {
      var ch = s[i];
      if (ch === '"' || ch === "'") {
        i = scanString(s, i);
        continue;
      }
      if (ch === '/' && s[i + 1] === '*') {
        var close = s.indexOf('*/', i + 2);
        i = close === -1 ? s.length : close + 2;
        continue;
      }
      if (ch === '(') depthParen++;
      else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
      else if (ch === '[') depthBracket++;
      else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
      else if (ch === '{') depthBrace++;
      else if (ch === '}') depthBrace = Math.max(0, depthBrace - 1);
      else if (ch === sep && depthParen === 0 && depthBracket === 0 && depthBrace === 0) {
        parts.push(s.slice(start, i));
        start = i + 1;
      }
      i++;
    }
    parts.push(s.slice(start));
    return parts;
  }

  /* 以頂層空白切分值列表，尊重括號與字串：
   * splitValues('1px solid rgb(0, 0, 0)') -> ['1px', 'solid', 'rgb(0, 0, 0)'] */
  function splitValues(str) {
    var s = String(str);
    var parts = [];
    var depthParen = 0;
    var depthBracket = 0;
    var current = '';
    var i = 0;
    while (i < s.length) {
      var ch = s[i];
      if (ch === '"' || ch === "'") {
        var end = scanString(s, i);
        current += s.slice(i, end);
        i = end;
        continue;
      }
      if (ch === '/' && s[i + 1] === '*' && depthParen === 0) {
        var close = s.indexOf('*/', i + 2);
        i = close === -1 ? s.length : close + 2;
        if (current) {
          parts.push(current);
          current = '';
        }
        continue;
      }
      if (ch === '(') depthParen++;
      else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
      else if (ch === '[') depthBracket++;
      else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
      if (isWhitespace(ch) && depthParen === 0 && depthBracket === 0) {
        if (current) {
          parts.push(current);
          current = '';
        }
        i++;
        continue;
      }
      current += ch;
      i++;
    }
    if (current) parts.push(current);
    return parts;
  }

  /* 找出頂層某字元的位置 (括號/字串外)，找不到回 -1。 */
  function indexOfTopLevel(str, target) {
    var s = String(str);
    var depthParen = 0;
    var depthBracket = 0;
    var i = 0;
    while (i < s.length) {
      var ch = s[i];
      if (ch === '"' || ch === "'") {
        i = scanString(s, i);
        continue;
      }
      if (ch === '(') depthParen++;
      else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
      else if (ch === '[') depthBracket++;
      else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
      else if (ch === target && depthParen === 0 && depthBracket === 0) return i;
      i++;
    }
    return -1;
  }

  /* 解析函式式值：'rgb(1, 2, 3)' -> {name:'rgb', args:'1, 2, 3'}；非函式回 null。 */
  function parseFunction(str) {
    var s = trim(str);
    var open = s.indexOf('(');
    if (open <= 0) return null;
    if (s[s.length - 1] !== ')') return null;
    var name = s.slice(0, open).trim();
    if (!/^-?[a-zA-Z_][a-zA-Z0-9_-]*$/.test(name)) return null;
    /* 確認最外層括號正好包住全部 */
    if (scanParens(s, open) !== s.length) return null;
    return { name: name.toLowerCase(), args: s.slice(open + 1, -1) };
  }

  function isFunctionValue(str, name) {
    var fn = parseFunction(str);
    return !!fn && (!name || fn.name === name);
  }

  /* 從值中取出 url(...) 的內容 (去引號)；不是 url 回 null。 */
  function parseUrl(str) {
    var fn = parseFunction(str);
    if (!fn || fn.name !== 'url') return null;
    return unquote(fn.args);
  }

  function containsVar(str) {
    return /(^|[^a-zA-Z0-9_-])var\s*\(/i.test(String(str));
  }

  function toArray(v) {
    if (v === null || v === undefined) return [];
    if (Array.isArray(v)) return v.slice();
    if (typeof v.forEach === 'function' && typeof v.size === 'number') {
      var out = [];
      v.forEach(function (item) { out.push(item); });
      return out;
    }
    return [v];
  }

  function toSet(v) {
    var set = new Set();
    toArray(v).forEach(function (item) { set.add(item); });
    return set;
  }

  /* ================================================================
   * 2. DOM 節點存取輔助 (依節點契約，全部防禦式)
   * ================================================================ */

  function isElement(node) {
    return !!node && node.nodeType === 1;
  }

  function isDocument(node) {
    return !!node && node.nodeType === 9;
  }

  function tagNameOf(el) {
    if (!el) return '';
    if (el.tagName) return String(el.tagName).toUpperCase();
    if (el.localName) return String(el.localName).toUpperCase();
    return '';
  }

  function localNameOf(el) {
    if (!el) return '';
    if (el.localName) return String(el.localName).toLowerCase();
    return tagNameOf(el).toLowerCase();
  }

  function getAttr(el, name) {
    if (!el) return null;
    var wanted = String(name).toLowerCase();
    if (typeof el.getAttribute === 'function') {
      try {
        var v = el.getAttribute(wanted);
        if (v !== null && v !== undefined) return String(v);
        /* getAttribute 回 null 時仍掃 attributes，避免兩邊不一致 */
      } catch (err) { /* 繼續走 fallback */ }
    }
    var attrs = el.attributes || [];
    for (var i = 0; i < attrs.length; i++) {
      var attr = attrs[i];
      if (attr && String(attr.name).toLowerCase() === wanted) {
        return attr.value === null || attr.value === undefined ? '' : String(attr.value);
      }
    }
    return null;
  }

  function hasAttr(el, name) {
    return getAttr(el, name) !== null;
  }

  function childNodesOf(node) {
    return (node && node.childNodes) || [];
  }

  function elementChildren(node) {
    var out = [];
    var kids = childNodesOf(node);
    for (var i = 0; i < kids.length; i++) {
      if (isElement(kids[i])) out.push(kids[i]);
    }
    return out;
  }

  function parentElement(el) {
    var p = el && el.parentNode;
    return isElement(p) ? p : null;
  }

  function ownerDocumentOf(node) {
    var cur = node;
    while (cur) {
      if (isDocument(cur)) return cur;
      if (cur.ownerDocument && isDocument(cur.ownerDocument)) return cur.ownerDocument;
      cur = cur.parentNode;
    }
    return null;
  }

  function documentElementOf(doc) {
    if (!doc) return null;
    if (isElement(doc)) return doc;
    if (doc.documentElement) return doc.documentElement;
    var kids = elementChildren(doc);
    return kids.length ? kids[0] : null;
  }

  /* 蒐集節點底下所有文字 (text node 的 nodeValue/textContent/data)。 */
  function textContentOf(node) {
    if (!node) return '';
    if (node.nodeType === 3 || node.nodeType === 4) {
      if (node.nodeValue !== null && node.nodeValue !== undefined) return String(node.nodeValue);
      if (node.data !== null && node.data !== undefined) return String(node.data);
      if (node.textContent !== null && node.textContent !== undefined) return String(node.textContent);
      return '';
    }
    var kids = childNodesOf(node);
    if (!kids.length && typeof node.textContent === 'string') return node.textContent;
    var out = '';
    for (var i = 0; i < kids.length; i++) out += textContentOf(kids[i]);
    return out;
  }

  /* 前序走訪所有元素 (含 root 本身若為元素)；回呼回 false 可中止。 */
  function walkElements(root, fn) {
    if (!root) return;
    var stack = [root];
    while (stack.length) {
      var node = stack.pop();
      if (isElement(node)) {
        if (fn(node) === false) return;
      }
      var kids = childNodesOf(node);
      for (var i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    }
  }

  function allElements(root) {
    var out = [];
    walkElements(root, function (el) { out.push(el); });
    return out;
  }

  function classListOf(el) {
    var raw = getAttr(el, 'class');
    if (!raw) return [];
    if (el._cssClassCacheRaw === raw && el._cssClassCache) {
      return el._cssClassCache;
    }
    var list = raw.split(/\s+/).filter(Boolean);
    try {
      el._cssClassCacheRaw = raw;
      el._cssClassCache = list;
    } catch (err) { /* 凍結物件無法快取，忽略 */ }
    return list;
  }

  function idOf(el) {
    return getAttr(el, 'id') || '';
  }

  /* 同層元素兄弟 (含自己)，依文件順序。 */
  function elementSiblings(el) {
    var parent = el && el.parentNode;
    if (!parent) return isElement(el) ? [el] : [];
    return elementChildren(parent);
  }

  function previousElementSibling(el) {
    var sibs = elementSiblings(el);
    var idx = sibs.indexOf(el);
    return idx > 0 ? sibs[idx - 1] : null;
  }

  function nextElementSibling(el) {
    var sibs = elementSiblings(el);
    var idx = sibs.indexOf(el);
    return idx !== -1 && idx < sibs.length - 1 ? sibs[idx + 1] : null;
  }

  function ancestorsOf(el) {
    var out = [];
    var cur = parentElement(el);
    while (cur) {
      out.push(cur);
      cur = parentElement(cur);
    }
    return out;
  }

  function isDescendantOf(node, ancestor) {
    var cur = node && node.parentNode;
    while (cur) {
      if (cur === ancestor) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  /* ================================================================
   * 3. CSS tokenizer (供開發者工具與語法上色；解析器本身用字元掃描)
   * ================================================================ */

  var TOKEN_TYPES = {
    IDENT: 'ident', FUNCTION: 'function', AT_KEYWORD: 'at-keyword',
    HASH: 'hash', STRING: 'string', NUMBER: 'number', PERCENTAGE: 'percentage',
    DIMENSION: 'dimension', URL: 'url', DELIM: 'delim', WHITESPACE: 'whitespace',
    COMMENT: 'comment', COLON: 'colon', SEMICOLON: 'semicolon', COMMA: 'comma',
    LBRACE: 'lbrace', RBRACE: 'rbrace', LPAREN: 'lparen', RPAREN: 'rparen',
    LBRACKET: 'lbracket', RBRACKET: 'rbracket', CDO: 'cdo', CDC: 'cdc'
  };

  var NUMBER_RE = /^[+-]?(\d+\.\d+|\d+|\.\d+)([eE][+-]?\d+)?/;

  function readIdent(s, i) {
    var start = i;
    if (s[i] === '-') i++;
    while (i < s.length) {
      var ch = s[i];
      if (ch === '\\' && i + 1 < s.length) {
        i += 2;
        /* 十六進位跳脫後可能跟一個空白，屬於跳脫的一部分 */
        continue;
      }
      if (isIdentChar(ch)) {
        i++;
        continue;
      }
      break;
    }
    return i > start ? { value: s.slice(start, i), end: i } : null;
  }

  function startsNumber(s, i) {
    var ch = s[i];
    if (isDigit(ch)) return true;
    if (ch === '+' || ch === '-') {
      return isDigit(s[i + 1]) || (s[i + 1] === '.' && isDigit(s[i + 2]));
    }
    if (ch === '.') return isDigit(s[i + 1]);
    return false;
  }

  function startsIdent(s, i) {
    var ch = s[i];
    if (ch === '-') {
      var next = s[i + 1];
      return isIdentStart(next) || next === '-';
    }
    return isIdentStart(ch);
  }

  /* tokenize(src) -> [{type, value, line, col, start, end, unit?, number?}] */
  function tokenize(src) {
    var s = String(src === null || src === undefined ? '' : src);
    var tokens = [];
    var i = 0;
    var line = 1;
    var lineStart = 0;

    function advanceTo(end) {
      while (i < end) {
        if (s[i] === '\n') {
          line++;
          lineStart = i + 1;
        }
        i++;
      }
    }

    function push(type, start, end, extra) {
      var tok = {
        type: type,
        value: s.slice(start, end),
        line: line,
        col: start - lineStart + 1,
        start: start,
        end: end
      };
      if (extra) {
        for (var k in extra) tok[k] = extra[k];
      }
      tokens.push(tok);
      advanceTo(end);
      return tok;
    }

    while (i < s.length) {
      var ch = s[i];
      var start = i;
      if (isWhitespace(ch)) {
        var j = i;
        while (j < s.length && isWhitespace(s[j])) j++;
        push(TOKEN_TYPES.WHITESPACE, start, j);
        continue;
      }
      if (ch === '/' && s[i + 1] === '*') {
        var close = s.indexOf('*/', i + 2);
        push(TOKEN_TYPES.COMMENT, start, close === -1 ? s.length : close + 2);
        continue;
      }
      if (s.slice(i, i + 4) === '<!--') {
        push(TOKEN_TYPES.CDO, start, i + 4);
        continue;
      }
      if (s.slice(i, i + 3) === '-->') {
        push(TOKEN_TYPES.CDC, start, i + 3);
        continue;
      }
      if (ch === '"' || ch === "'") {
        push(TOKEN_TYPES.STRING, start, scanString(s, i));
        continue;
      }
      if (ch === '#') {
        var hashIdent = readIdent(s, i + 1);
        if (hashIdent) {
          push(TOKEN_TYPES.HASH, start, hashIdent.end, { name: unescapeCss(hashIdent.value) });
        } else {
          push(TOKEN_TYPES.DELIM, start, i + 1);
        }
        continue;
      }
      if (ch === '@') {
        var atIdent = readIdent(s, i + 1);
        if (atIdent && startsIdent(s, i + 1)) {
          push(TOKEN_TYPES.AT_KEYWORD, start, atIdent.end, { name: atIdent.value.toLowerCase() });
        } else {
          push(TOKEN_TYPES.DELIM, start, i + 1);
        }
        continue;
      }
      if (startsNumber(s, i)) {
        var m = NUMBER_RE.exec(s.slice(i));
        var numText = m[0];
        var afterNum = i + numText.length;
        var numValue = parseFloat(numText);
        if (s[afterNum] === '%') {
          push(TOKEN_TYPES.PERCENTAGE, start, afterNum + 1, { number: numValue });
          continue;
        }
        if (startsIdent(s, afterNum)) {
          var unit = readIdent(s, afterNum);
          push(TOKEN_TYPES.DIMENSION, start, unit.end, {
            number: numValue,
            unit: unit.value.toLowerCase()
          });
          continue;
        }
        push(TOKEN_TYPES.NUMBER, start, afterNum, { number: numValue });
        continue;
      }
      if (startsIdent(s, i)) {
        var ident = readIdent(s, i);
        var name = ident.value;
        if (s[ident.end] === '(') {
          if (name.toLowerCase() === 'url') {
            /* url( 後面若不是引號，整段當 url token */
            var k = ident.end + 1;
            while (k < s.length && isWhitespace(s[k])) k++;
            if (s[k] !== '"' && s[k] !== "'") {
              var urlEnd = scanParens(s, ident.end);
              push(TOKEN_TYPES.URL, start, urlEnd, {
                url: trim(s.slice(ident.end + 1, urlEnd - 1))
              });
              continue;
            }
          }
          push(TOKEN_TYPES.FUNCTION, start, ident.end + 1, { name: name.toLowerCase() });
          continue;
        }
        push(TOKEN_TYPES.IDENT, start, ident.end, { name: unescapeCss(name) });
        continue;
      }
      var single = {
        ':': TOKEN_TYPES.COLON, ';': TOKEN_TYPES.SEMICOLON, ',': TOKEN_TYPES.COMMA,
        '{': TOKEN_TYPES.LBRACE, '}': TOKEN_TYPES.RBRACE,
        '(': TOKEN_TYPES.LPAREN, ')': TOKEN_TYPES.RPAREN,
        '[': TOKEN_TYPES.LBRACKET, ']': TOKEN_TYPES.RBRACKET
      }[ch];
      push(single || TOKEN_TYPES.DELIM, start, i + 1);
    }
    return tokens;
  }

  /* ================================================================
   * 4. 顏色：具名顏色表、解析、轉換與運算
   *    顏色物件一律 {r, g, b, a}，r/g/b 為 0-255 整數，a 為 0-1。
   *    currentColor 以 {currentColor: true, r:0,g:0,b:0,a:1} 標記，
   *    由 cascade 在知道元素 color 後解析。
   * ================================================================ */

  var NAMED_COLORS = {
    aliceblue: '#f0f8ff',
    antiquewhite: '#faebd7',
    aqua: '#00ffff',
    aquamarine: '#7fffd4',
    azure: '#f0ffff',
    beige: '#f5f5dc',
    bisque: '#ffe4c4',
    black: '#000000',
    blanchedalmond: '#ffebcd',
    blue: '#0000ff',
    blueviolet: '#8a2be2',
    brown: '#a52a2a',
    burlywood: '#deb887',
    cadetblue: '#5f9ea0',
    chartreuse: '#7fff00',
    chocolate: '#d2691e',
    coral: '#ff7f50',
    cornflowerblue: '#6495ed',
    cornsilk: '#fff8dc',
    crimson: '#dc143c',
    cyan: '#00ffff',
    darkblue: '#00008b',
    darkcyan: '#008b8b',
    darkgoldenrod: '#b8860b',
    darkgray: '#a9a9a9',
    darkgreen: '#006400',
    darkgrey: '#a9a9a9',
    darkkhaki: '#bdb76b',
    darkmagenta: '#8b008b',
    darkolivegreen: '#556b2f',
    darkorange: '#ff8c00',
    darkorchid: '#9932cc',
    darkred: '#8b0000',
    darksalmon: '#e9967a',
    darkseagreen: '#8fbc8f',
    darkslateblue: '#483d8b',
    darkslategray: '#2f4f4f',
    darkslategrey: '#2f4f4f',
    darkturquoise: '#00ced1',
    darkviolet: '#9400d3',
    deeppink: '#ff1493',
    deepskyblue: '#00bfff',
    dimgray: '#696969',
    dimgrey: '#696969',
    dodgerblue: '#1e90ff',
    firebrick: '#b22222',
    floralwhite: '#fffaf0',
    forestgreen: '#228b22',
    fuchsia: '#ff00ff',
    gainsboro: '#dcdcdc',
    ghostwhite: '#f8f8ff',
    gold: '#ffd700',
    goldenrod: '#daa520',
    gray: '#808080',
    green: '#008000',
    greenyellow: '#adff2f',
    grey: '#808080',
    honeydew: '#f0fff0',
    hotpink: '#ff69b4',
    indianred: '#cd5c5c',
    indigo: '#4b0082',
    ivory: '#fffff0',
    khaki: '#f0e68c',
    lavender: '#e6e6fa',
    lavenderblush: '#fff0f5',
    lawngreen: '#7cfc00',
    lemonchiffon: '#fffacd',
    lightblue: '#add8e6',
    lightcoral: '#f08080',
    lightcyan: '#e0ffff',
    lightgoldenrodyellow: '#fafad2',
    lightgray: '#d3d3d3',
    lightgreen: '#90ee90',
    lightgrey: '#d3d3d3',
    lightpink: '#ffb6c1',
    lightsalmon: '#ffa07a',
    lightseagreen: '#20b2aa',
    lightskyblue: '#87cefa',
    lightslategray: '#778899',
    lightslategrey: '#778899',
    lightsteelblue: '#b0c4de',
    lightyellow: '#ffffe0',
    lime: '#00ff00',
    limegreen: '#32cd32',
    linen: '#faf0e6',
    magenta: '#ff00ff',
    maroon: '#800000',
    mediumaquamarine: '#66cdaa',
    mediumblue: '#0000cd',
    mediumorchid: '#ba55d3',
    mediumpurple: '#9370db',
    mediumseagreen: '#3cb371',
    mediumslateblue: '#7b68ee',
    mediumspringgreen: '#00fa9a',
    mediumturquoise: '#48d1cc',
    mediumvioletred: '#c71585',
    midnightblue: '#191970',
    mintcream: '#f5fffa',
    mistyrose: '#ffe4e1',
    moccasin: '#ffe4b5',
    navajowhite: '#ffdead',
    navy: '#000080',
    oldlace: '#fdf5e6',
    olive: '#808000',
    olivedrab: '#6b8e23',
    orange: '#ffa500',
    orangered: '#ff4500',
    orchid: '#da70d6',
    palegoldenrod: '#eee8aa',
    palegreen: '#98fb98',
    paleturquoise: '#afeeee',
    palevioletred: '#db7093',
    papayawhip: '#ffefd5',
    peachpuff: '#ffdab9',
    peru: '#cd853f',
    pink: '#ffc0cb',
    plum: '#dda0dd',
    powderblue: '#b0e0e6',
    purple: '#800080',
    rebeccapurple: '#663399',
    red: '#ff0000',
    rosybrown: '#bc8f8f',
    royalblue: '#4169e1',
    saddlebrown: '#8b4513',
    salmon: '#fa8072',
    sandybrown: '#f4a460',
    seagreen: '#2e8b57',
    seashell: '#fff5ee',
    sienna: '#a0522d',
    silver: '#c0c0c0',
    skyblue: '#87ceeb',
    slateblue: '#6a5acd',
    slategray: '#708090',
    slategrey: '#708090',
    snow: '#fffafa',
    springgreen: '#00ff7f',
    steelblue: '#4682b4',
    tan: '#d2b48c',
    teal: '#008080',
    thistle: '#d8bfd8',
    tomato: '#ff6347',
    turquoise: '#40e0d0',
    violet: '#ee82ee',
    wheat: '#f5deb3',
    white: '#ffffff',
    whitesmoke: '#f5f5f5',
    yellow: '#ffff00',
    yellowgreen: '#9acd32'
  };

  /* 系統顏色關鍵字 (CSS Color 4)：近似對應到常見淺色主題值，
   * 讓使用 Canvas/ButtonFace 等關鍵字的頁面至少有合理顏色。 */
  var SYSTEM_COLORS = {
    canvas: '#ffffff',
    canvastext: '#000000',
    linktext: '#0000ee',
    visitedtext: '#551a8b',
    activetext: '#ee0000',
    buttonface: '#f0f0f0',
    buttontext: '#000000',
    buttonborder: '#767676',
    field: '#ffffff',
    fieldtext: '#000000',
    highlight: '#b5d5ff',
    highlighttext: '#000000',
    selecteditem: '#3875d7',
    selecteditemtext: '#ffffff',
    mark: '#ffff00',
    marktext: '#000000',
    graytext: '#808080',
    accentcolor: '#3875d7',
    accentcolortext: '#ffffff'
  };

  function makeColor(r, g, b, a) {
    return {
      r: clamp(Math.round(r), 0, 255),
      g: clamp(Math.round(g), 0, 255),
      b: clamp(Math.round(b), 0, 255),
      a: a === undefined ? 1 : clamp01(a)
    };
  }

  function parseHexColor(s) {
    var hex = s.slice(1);
    if (!/^[0-9a-fA-F]+$/.test(hex)) return null;
    if (hex.length === 3 || hex.length === 4) {
      var r = parseInt(hex[0] + hex[0], 16);
      var g = parseInt(hex[1] + hex[1], 16);
      var b = parseInt(hex[2] + hex[2], 16);
      var a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      return makeColor(r, g, b, a);
    }
    if (hex.length === 6 || hex.length === 8) {
      var rr = parseInt(hex.slice(0, 2), 16);
      var gg = parseInt(hex.slice(2, 4), 16);
      var bb = parseInt(hex.slice(4, 6), 16);
      var aa = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return makeColor(rr, gg, bb, aa);
    }
    return null;
  }

  /* 解析單一色版值：數字 0-255 或百分比；'none' 視為 0 (Color 4)。 */
  function parseColorComponent(token, scale) {
    var t = lower(token);
    if (t === 'none') return 0;
    if (t.slice(-1) === '%') {
      var pct = parseFloat(t);
      return isNaN(pct) ? null : (pct / 100) * scale;
    }
    var n = parseFloat(t);
    if (isNaN(n)) return null;
    /* rgb() 的數字以 255 為滿刻度；hsl 的 s/l 在呼叫端用百分比處理 */
    return scale === 255 ? n : (n / 100) * scale;
  }

  function parseAlpha(token) {
    if (token === undefined || token === null || token === '') return 1;
    var t = lower(token);
    if (t === 'none') return 1;
    if (t.slice(-1) === '%') {
      var pct = parseFloat(t);
      return isNaN(pct) ? null : clamp01(pct / 100);
    }
    var n = parseFloat(t);
    return isNaN(n) ? null : clamp01(n);
  }

  /* 把函式引數拆成 [主值..., alpha]，支援逗號語法與空白/斜線語法。 */
  function splitColorArgs(args) {
    var s = trim(args);
    var alpha = null;
    var main = s;
    var slash = indexOfTopLevel(s, '/');
    if (slash !== -1) {
      main = trim(s.slice(0, slash));
      alpha = trim(s.slice(slash + 1));
    }
    var parts;
    if (indexOfTopLevel(main, ',') !== -1) {
      parts = splitTopLevel(main, ',').map(trim).filter(function (p) { return p !== ''; });
      if (parts.length === 4 && alpha === null) alpha = parts.pop();
    } else {
      parts = splitValues(main);
    }
    return { parts: parts, alpha: alpha };
  }

  function hslToRgb(h, s, l) {
    var hue = ((h % 360) + 360) % 360;
    var sat = clamp01(s);
    var lig = clamp01(l);
    var c = (1 - Math.abs(2 * lig - 1)) * sat;
    var x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
    var m = lig - c / 2;
    var r = 0, g = 0, b = 0;
    if (hue < 60) { r = c; g = x; }
    else if (hue < 120) { r = x; g = c; }
    else if (hue < 180) { g = c; b = x; }
    else if (hue < 240) { g = x; b = c; }
    else if (hue < 300) { r = x; b = c; }
    else { r = c; b = x; }
    return makeColor((r + m) * 255, (g + m) * 255, (b + m) * 255, 1);
  }

  function rgbToHsl(color) {
    var r = color.r / 255, g = color.g / 255, b = color.b / 255;
    var max = Math.max(r, g, b);
    var min = Math.min(r, g, b);
    var l = (max + min) / 2;
    var h = 0;
    var s = 0;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
      else if (max === g) h = ((b - r) / d + 2) * 60;
      else h = ((r - g) / d + 4) * 60;
    }
    return { h: h, s: s, l: l, a: color.a === undefined ? 1 : color.a };
  }

  function hwbToRgb(h, w, blk) {
    var white = clamp01(w);
    var black = clamp01(blk);
    if (white + black >= 1) {
      var gray = Math.round((white / (white + black)) * 255);
      return makeColor(gray, gray, gray, 1);
    }
    var pure = hslToRgb(h, 1, 0.5);
    var factor = 1 - white - black;
    return makeColor(
      pure.r * factor + white * 255,
      pure.g * factor + white * 255,
      pure.b * factor + white * 255,
      1
    );
  }

  /* 解析角度 token 為度數；無單位視為 deg。 */
  function parseAngle(str) {
    var s = lower(str);
    if (s === 'none') return 0;
    var m = /^([+-]?(\d+\.\d+|\d+|\.\d+)([eE][+-]?\d+)?)(deg|grad|rad|turn)?$/.exec(s);
    if (!m) return null;
    var n = parseFloat(m[1]);
    var unit = m[4] || 'deg';
    if (unit === 'grad') return n * 0.9;
    if (unit === 'rad') return n * 180 / Math.PI;
    if (unit === 'turn') return n * 360;
    return n;
  }

  function parseHue(token) {
    var angle = parseAngle(token);
    return angle === null ? null : ((angle % 360) + 360) % 360;
  }

  /* parseColor(str) -> {r,g,b,a} | {currentColor:true,...} | null
   * 支援：具名顏色、系統顏色、transparent、currentColor、
   * #rgb/#rgba/#rrggbb/#rrggbbaa、rgb()/rgba() (逗號與空白語法)、
   * hsl()/hsla()、hwb()、color(srgb r g b / a)。 */
  function parseColor(str) {
    if (str === null || str === undefined) return null;
    if (isPlainObject(str) && typeof str.r === 'number') {
      return makeColor(str.r, str.g, str.b, str.a);
    }
    var s = trim(str);
    if (!s) return null;
    var low = s.toLowerCase();
    if (low === 'transparent') return makeColor(0, 0, 0, 0);
    if (low === 'currentcolor') {
      return { r: 0, g: 0, b: 0, a: 1, currentColor: true };
    }
    if (hasOwn(NAMED_COLORS, low)) return parseHexColor(NAMED_COLORS[low]);
    if (hasOwn(SYSTEM_COLORS, low)) return parseHexColor(SYSTEM_COLORS[low]);
    if (s[0] === '#') return parseHexColor(s);

    var fn = parseFunction(s);
    if (!fn) return null;
    var split = splitColorArgs(fn.args);
    var parts = split.parts;
    var alpha = parseAlpha(split.alpha);
    if (alpha === null) return null;

    if (fn.name === 'rgb' || fn.name === 'rgba') {
      if (parts.length !== 3) return null;
      var r = parseColorComponent(parts[0], 255);
      var g = parseColorComponent(parts[1], 255);
      var b = parseColorComponent(parts[2], 255);
      if (r === null || g === null || b === null) return null;
      return makeColor(r, g, b, alpha);
    }
    if (fn.name === 'hsl' || fn.name === 'hsla') {
      if (parts.length !== 3) return null;
      var h = parseHue(parts[0]);
      var sat = parseColorComponent(parts[1], 1);
      var lig = parseColorComponent(parts[2], 1);
      if (h === null || sat === null || lig === null) return null;
      var hslColor = hslToRgb(h, sat, lig);
      hslColor.a = alpha;
      return hslColor;
    }
    if (fn.name === 'hwb') {
      if (parts.length !== 3) return null;
      var hh = parseHue(parts[0]);
      var w = parseColorComponent(parts[1], 1);
      var blk = parseColorComponent(parts[2], 1);
      if (hh === null || w === null || blk === null) return null;
      var hwbColor = hwbToRgb(hh, w, blk);
      hwbColor.a = alpha;
      return hwbColor;
    }
    if (fn.name === 'color') {
      /* color(srgb 1 0 0 / 0.5)：僅處理 srgb 色域，其餘近似同值 */
      if (parts.length !== 4) return null;
      var cr = parseColorComponent(parts[1], 1);
      var cg = parseColorComponent(parts[2], 1);
      var cb = parseColorComponent(parts[3], 1);
      if (cr === null || cg === null || cb === null) return null;
      /* parseColorComponent 對非百分比以 /100 處理，這裡還原 0-1 刻度 */
      function unit(v, token) {
        return lower(token).slice(-1) === '%' ? v : v * 100;
      }
      return makeColor(unit(cr, parts[1]) * 255, unit(cg, parts[2]) * 255,
        unit(cb, parts[3]) * 255, alpha);
    }
    return null;
  }

  function isColorValue(str) {
    return parseColor(str) !== null;
  }

  /* colorToCss(c)：不透明 -> rgb(r, g, b)；透明 -> rgba(r, g, b, a)。 */
  function colorToCss(c) {
    if (!c) return 'transparent';
    if (c.currentColor) return 'currentColor';
    var a = c.a === undefined ? 1 : c.a;
    if (a >= 1) return 'rgb(' + c.r + ', ' + c.g + ', ' + c.b + ')';
    return 'rgba(' + c.r + ', ' + c.g + ', ' + c.b + ', ' + formatNumber(roundTo(a, 4)) + ')';
  }

  function colorToHex(c, includeAlpha) {
    if (!c) return '#000000';
    function two(n) {
      var h = clamp(Math.round(n), 0, 255).toString(16);
      return h.length === 1 ? '0' + h : h;
    }
    var out = '#' + two(c.r) + two(c.g) + two(c.b);
    var a = c.a === undefined ? 1 : c.a;
    if (includeAlpha && a < 1) out += two(a * 255);
    return out;
  }

  function colorToHslCss(c) {
    var hsl = rgbToHsl(c);
    var a = c.a === undefined ? 1 : c.a;
    var base = 'hsl(' + formatNumber(roundTo(hsl.h, 1)) + ', ' +
      formatNumber(roundTo(hsl.s * 100, 1)) + '%, ' +
      formatNumber(roundTo(hsl.l * 100, 1)) + '%';
    if (a < 1) base += ' / ' + formatNumber(roundTo(a, 4));
    return base + ')';
  }

  /* 找最接近的具名顏色 (完全相同才回傳，否則 null)。 */
  function namedColorOf(c) {
    if (!c || (c.a !== undefined && c.a < 1)) return null;
    var hex = colorToHex(c);
    for (var name in NAMED_COLORS) {
      if (NAMED_COLORS[name] === hex) return name;
    }
    return null;
  }

  function withAlpha(c, a) {
    if (!c) return makeColor(0, 0, 0, a);
    return makeColor(c.r, c.g, c.b, a);
  }

  /* 依權重混合兩色 (weight 為第一色的比例 0-1)，含 alpha 預乘混合。 */
  function mixColors(c1, c2, weight) {
    var w = weight === undefined ? 0.5 : clamp01(weight);
    var a1 = c1.a === undefined ? 1 : c1.a;
    var a2 = c2.a === undefined ? 1 : c2.a;
    var a = a1 * w + a2 * (1 - w);
    if (a === 0) return makeColor(0, 0, 0, 0);
    function chan(x, y) {
      return (x * a1 * w + y * a2 * (1 - w)) / a;
    }
    return makeColor(chan(c1.r, c2.r), chan(c1.g, c2.g), chan(c1.b, c2.b), a);
  }

  function lighten(c, amount) {
    var hsl = rgbToHsl(c);
    var out = hslToRgb(hsl.h, hsl.s, clamp01(hsl.l + amount));
    out.a = c.a === undefined ? 1 : c.a;
    return out;
  }

  function darken(c, amount) {
    return lighten(c, -amount);
  }

  function saturate(c, amount) {
    var hsl = rgbToHsl(c);
    var out = hslToRgb(hsl.h, clamp01(hsl.s + amount), hsl.l);
    out.a = c.a === undefined ? 1 : c.a;
    return out;
  }

  function rotateHue(c, degrees) {
    var hsl = rgbToHsl(c);
    var out = hslToRgb(hsl.h + degrees, hsl.s, hsl.l);
    out.a = c.a === undefined ? 1 : c.a;
    return out;
  }

  function invertColor(c) {
    return makeColor(255 - c.r, 255 - c.g, 255 - c.b, c.a);
  }

  function grayscaleColor(c) {
    var hsl = rgbToHsl(c);
    var out = hslToRgb(hsl.h, 0, hsl.l);
    out.a = c.a === undefined ? 1 : c.a;
    return out;
  }

  /* WCAG 相對亮度與對比比值，供無障礙檢查與自動選字色。 */
  function relativeLuminance(c) {
    function linear(v) {
      var s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b);
  }

  function contrastRatio(c1, c2) {
    var l1 = relativeLuminance(c1);
    var l2 = relativeLuminance(c2);
    var hi = Math.max(l1, l2);
    var lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }

  function readableTextColor(bg) {
    var black = makeColor(0, 0, 0, 1);
    var white = makeColor(255, 255, 255, 1);
    return contrastRatio(bg, black) >= contrastRatio(bg, white) ? black : white;
  }

  /* 把前景色以 alpha 合成到背景色上 (source-over)。 */
  function compositeOver(fg, bg) {
    var fa = fg.a === undefined ? 1 : fg.a;
    var ba = bg.a === undefined ? 1 : bg.a;
    var outA = fa + ba * (1 - fa);
    if (outA === 0) return makeColor(0, 0, 0, 0);
    function chan(f, b) {
      return (f * fa + b * ba * (1 - fa)) / outA;
    }
    return makeColor(chan(fg.r, bg.r), chan(fg.g, bg.g), chan(fg.b, bg.b), outA);
  }

  function colorsEqual(c1, c2) {
    if (!c1 || !c2) return c1 === c2;
    return c1.r === c2.r && c1.g === c2.g && c1.b === c2.b &&
      Math.abs((c1.a || 0) - (c2.a || 0)) < 0.001;
  }

  /* ================================================================
   * 5. 長度、百分比、時間、角度與 calc() 運算式
   *    ctx = {fontSize, rootFontSize, viewportW, viewportH, percentBase}
   *    預設 fontSize/rootFontSize 16、viewport 1024x768。
   * ================================================================ */

  function normalizeLengthCtx(ctx) {
    var c = ctx || {};
    return {
      fontSize: typeof c.fontSize === 'number' ? c.fontSize : 16,
      rootFontSize: typeof c.rootFontSize === 'number' ? c.rootFontSize : 16,
      viewportW: typeof c.viewportW === 'number' ? c.viewportW :
        (typeof c.viewportWidth === 'number' ? c.viewportWidth : 1024),
      viewportH: typeof c.viewportH === 'number' ? c.viewportH :
        (typeof c.viewportHeight === 'number' ? c.viewportHeight : 768),
      percentBase: typeof c.percentBase === 'number' ? c.percentBase : null,
      lineHeight: typeof c.lineHeight === 'number' ? c.lineHeight : null
    };
  }

  var ABSOLUTE_UNITS = {
    px: 1,
    in: 96,
    cm: 96 / 2.54,
    mm: 96 / 25.4,
    q: 96 / 101.6,
    pt: 96 / 72,
    pc: 16
  };

  var LENGTH_UNITS = [
    'px', 'em', 'rem', 'ex', 'ch', 'cap', 'ic', 'lh', 'rlh',
    'vw', 'vh', 'vmin', 'vmax', 'svw', 'svh', 'lvw', 'lvh', 'dvw', 'dvh',
    'cqw', 'cqh', 'cqmin', 'cqmax',
    'in', 'cm', 'mm', 'q', 'pt', 'pc', '%'
  ];

  function unitToPx(unit, ctx) {
    var c = normalizeLengthCtx(ctx);
    switch (unit) {
      case 'px': return 1;
      case 'em': return c.fontSize;
      case 'rem': return c.rootFontSize;
      case 'ex': return c.fontSize * 0.5;
      case 'ch': return c.fontSize * 0.5;
      case 'cap': return c.fontSize * 0.7;
      case 'ic': return c.fontSize;
      case 'lh': return c.lineHeight !== null ? c.lineHeight : c.fontSize * 1.2;
      case 'rlh': return c.rootFontSize * 1.2;
      case 'vw': case 'svw': case 'lvw': case 'dvw': case 'cqw':
        return c.viewportW / 100;
      case 'vh': case 'svh': case 'lvh': case 'dvh': case 'cqh':
        return c.viewportH / 100;
      case 'vmin': case 'cqmin':
        return Math.min(c.viewportW, c.viewportH) / 100;
      case 'vmax': case 'cqmax':
        return Math.max(c.viewportW, c.viewportH) / 100;
      default:
        return hasOwn(ABSOLUTE_UNITS, unit) ? ABSOLUTE_UNITS[unit] : null;
    }
  }

  var LENGTH_RE = /^([+-]?(\d+\.\d+|\d+|\.\d+)([eE][+-]?\d+)?)([a-z%]+)?$/i;

  /* parseLength(str, ctx) -> px 數字 | null。
   * 接受 px/em/rem/%/vw/vh/vmin/vmax/pt/pc/in/cm/mm/q/ex/ch 等、
   * 無單位的 0、以及 calc()/min()/max()/clamp() 運算式。
   * auto/none/關鍵字回 null；% 需要 ctx.percentBase，缺了回 null。 */
  function parseLength(str, ctx) {
    if (typeof str === 'number') return isFinite(str) ? str : null;
    var s = lower(str);
    if (!s) return null;
    if (/^(calc|min|max|clamp)\(/.test(s)) {
      var calc = evaluateCalc(s, ctx);
      if (!calc) return null;
      if (calc.unit === 'px') return calc.value;
      if (calc.unit === '' && calc.value === 0) return 0;
      if (calc.unit === '%') {
        var c = normalizeLengthCtx(ctx);
        return c.percentBase === null ? null : (calc.value / 100) * c.percentBase;
      }
      return null;
    }
    var m = LENGTH_RE.exec(s);
    if (!m) return null;
    var n = parseFloat(m[1]);
    var unit = (m[4] || '').toLowerCase();
    if (!unit) return n === 0 ? 0 : null;
    if (unit === '%') {
      var cc = normalizeLengthCtx(ctx);
      return cc.percentBase === null ? null : (n / 100) * cc.percentBase;
    }
    var factor = unitToPx(unit, ctx);
    return factor === null ? null : n * factor;
  }

  function isLengthValue(str) {
    var s = lower(str);
    if (/^(calc|min|max|clamp)\(/.test(s)) return true;
    var m = LENGTH_RE.exec(s);
    if (!m) return false;
    var unit = (m[4] || '').toLowerCase();
    if (!unit) return parseFloat(m[1]) === 0;
    return LENGTH_UNITS.indexOf(unit) !== -1;
  }

  /* border-width 關鍵字：thin/medium/thick 約 1/3/5px。 */
  function parseBorderWidth(str, ctx) {
    var s = lower(str);
    if (s === 'thin') return 1;
    if (s === 'medium') return 3;
    if (s === 'thick') return 5;
    return parseLength(s, ctx);
  }

  function parsePercentage(str) {
    var s = lower(str);
    if (s.slice(-1) !== '%') return null;
    var n = parseFloat(s);
    return isNaN(n) ? null : n;
  }

  function parseNumberValue(str) {
    var s = trim(str);
    if (!/^[+-]?(\d+\.\d+|\d+|\.\d+)([eE][+-]?\d+)?$/.test(s)) return null;
    var n = parseFloat(s);
    return isNaN(n) ? null : n;
  }

  /* parseTime(str) -> 秒數 | null ('200ms' -> 0.2, '2s' -> 2, '0' -> 0) */
  function parseTime(str) {
    if (typeof str === 'number') return str;
    var s = lower(str);
    if (/^(calc|min|max|clamp)\(/.test(s)) {
      var calc = evaluateCalc(s, null);
      return calc && calc.unit === 's' ? calc.value : null;
    }
    var m = /^([+-]?(\d+\.\d+|\d+|\.\d+)([eE][+-]?\d+)?)(ms|s)?$/.exec(s);
    if (!m) return null;
    var n = parseFloat(m[1]);
    if (!m[4]) return n === 0 ? 0 : null;
    return m[4] === 'ms' ? n / 1000 : n;
  }

  function formatTime(seconds) {
    if (Math.abs(seconds) < 1 && seconds !== 0) {
      return formatNumber(roundTo(seconds * 1000, 3)) + 'ms';
    }
    return formatNumber(roundTo(seconds, 5)) + 's';
  }

  function parseFrequency(str) {
    var s = lower(str);
    var m = /^([+-]?[\d.]+)(hz|khz)?$/.exec(s);
    if (!m) return null;
    var n = parseFloat(m[1]);
    return m[2] === 'khz' ? n * 1000 : n;
  }

  function parseResolution(str) {
    var s = lower(str);
    var m = /^([+-]?[\d.]+)(dpi|dpcm|dppx|x)$/.exec(s);
    if (!m) return null;
    var n = parseFloat(m[1]);
    if (m[2] === 'dpi') return n / 96;
    if (m[2] === 'dpcm') return n * 2.54 / 96;
    return n;
  }

  /* ---------------- calc() 運算式求值 ----------------
   * 值帶類別：px (長度已換算)、% (無 percentBase 時保留)、
   * s (時間)、deg (角度)、'' (純數字)、fr (grid 彈性)。
   * 規則：加減需同類別 (或 % 與 px 在有 percentBase 時已合併)；
   * 乘法至少一邊是純數字；除法除數必須是純數字且非零。 */

  function calcTokenize(s) {
    var tokens = [];
    var i = 0;
    while (i < s.length) {
      var ch = s[i];
      if (isWhitespace(ch)) {
        i++;
        continue;
      }
      if ('+-*/(),'.indexOf(ch) !== -1) {
        /* 正負號若緊貼數字且前一個 token 是運算子/左括號，視為數字的一部分
         * 在 parser 層以一元運算處理，這裡一律切成運算子。 */
        tokens.push({ type: ch });
        i++;
        continue;
      }
      var rest = s.slice(i);
      var numMatch = /^(\d+\.\d+|\d+|\.\d+)([eE][+-]?\d+)?/.exec(rest);
      if (numMatch) {
        var after = i + numMatch[0].length;
        var unit = '';
        if (s[after] === '%') {
          unit = '%';
          after++;
        } else {
          var unitMatch = /^[a-zA-Z]+/.exec(s.slice(after));
          if (unitMatch) {
            unit = unitMatch[0].toLowerCase();
            after += unitMatch[0].length;
          }
        }
        tokens.push({ type: 'value', number: parseFloat(numMatch[0]), unit: unit });
        i = after;
        continue;
      }
      var identMatch = /^-?[a-zA-Z_][a-zA-Z0-9_-]*/.exec(rest);
      if (identMatch) {
        tokens.push({ type: 'ident', name: identMatch[0].toLowerCase() });
        i += identMatch[0].length;
        continue;
      }
      return null;
    }
    return tokens;
  }

  function calcLeaf(token, ctx) {
    var n = token.number;
    var unit = token.unit;
    if (!unit) return { value: n, unit: '' };
    if (unit === '%') {
      var c = normalizeLengthCtx(ctx);
      if (c.percentBase !== null) return { value: (n / 100) * c.percentBase, unit: 'px' };
      return { value: n, unit: '%' };
    }
    if (unit === 's') return { value: n, unit: 's' };
    if (unit === 'ms') return { value: n / 1000, unit: 's' };
    if (unit === 'deg' || unit === 'grad' || unit === 'rad' || unit === 'turn') {
      var deg = parseAngle(n + unit);
      return deg === null ? null : { value: deg, unit: 'deg' };
    }
    if (unit === 'fr') return { value: n, unit: 'fr' };
    var factor = unitToPx(unit, ctx);
    if (factor === null) return null;
    return { value: n * factor, unit: 'px' };
  }

  function calcCombine(op, left, right) {
    if (!left || !right) return null;
    if (op === '+' || op === '-') {
      if (left.unit !== right.unit) {
        /* 純數字 0 可與任何類別相加減 (calc(100% - 0) 之類) */
        if (left.unit === '' && left.value === 0) {
          return { value: op === '+' ? right.value : -right.value, unit: right.unit };
        }
        if (right.unit === '' && right.value === 0) {
          return { value: left.value, unit: left.unit };
        }
        return null;
      }
      return {
        value: op === '+' ? left.value + right.value : left.value - right.value,
        unit: left.unit
      };
    }
    if (op === '*') {
      if (left.unit === '' && right.unit === '') {
        return { value: left.value * right.value, unit: '' };
      }
      if (left.unit === '') return { value: left.value * right.value, unit: right.unit };
      if (right.unit === '') return { value: left.value * right.value, unit: left.unit };
      return null;
    }
    if (op === '/') {
      if (right.unit !== '' || right.value === 0) return null;
      return { value: left.value / right.value, unit: left.unit };
    }
    return null;
  }

  /* evaluateCalc(str, ctx) -> {value, unit} | null。
   * 接受完整 calc()/min()/max()/clamp() 或裸運算式。 */
  function evaluateCalc(str, ctx) {
    var s = trim(str);
    if (!s) return null;
    var tokens = calcTokenize(s);
    if (!tokens || !tokens.length) return null;
    var pos = 0;

    function peek() { return tokens[pos] || null; }
    function next() { return tokens[pos++] || null; }

    function parseExpr() {
      var left = parseTerm();
      if (!left) return null;
      while (peek() && (peek().type === '+' || peek().type === '-')) {
        var op = next().type;
        var right = parseTerm();
        left = calcCombine(op, left, right);
        if (!left) return null;
      }
      return left;
    }

    function parseTerm() {
      var left = parseFactor();
      if (!left) return null;
      while (peek() && (peek().type === '*' || peek().type === '/')) {
        var op = next().type;
        var right = parseFactor();
        left = calcCombine(op, left, right);
        if (!left) return null;
      }
      return left;
    }

    function parseFactor() {
      var tok = peek();
      if (!tok) return null;
      if (tok.type === '-') {
        next();
        var neg = parseFactor();
        return neg ? { value: -neg.value, unit: neg.unit } : null;
      }
      if (tok.type === '+') {
        next();
        return parseFactor();
      }
      if (tok.type === '(') {
        next();
        var inner = parseExpr();
        if (!inner || !peek() || peek().type !== ')') return null;
        next();
        return inner;
      }
      if (tok.type === 'value') {
        next();
        return calcLeaf(tok, ctx);
      }
      if (tok.type === 'ident') {
        var name = tok.name;
        next();
        if (!peek() || peek().type !== '(') {
          /* 數學常數 pi / e / infinity / NaN */
          if (name === 'pi') return { value: Math.PI, unit: '' };
          if (name === 'e') return { value: Math.E, unit: '' };
          return null;
        }
        next(); /* 吃掉 ( */
        var args = [];
        if (peek() && peek().type !== ')') {
          for (;;) {
            var arg = parseExpr();
            if (!arg) return null;
            args.push(arg);
            if (peek() && peek().type === ',') {
              next();
              continue;
            }
            break;
          }
        }
        if (!peek() || peek().type !== ')') return null;
        next();
        return applyCalcFunction(name, args);
      }
      return null;
    }

    function applyCalcFunction(name, args) {
      if (name === 'calc') return args.length === 1 ? args[0] : null;
      if (!args.length) return null;
      var unit = args[0].unit;
      for (var i = 0; i < args.length; i++) {
        if (args[i].unit !== unit) {
          if (args[i].unit === '' && args[i].value === 0) {
            args[i] = { value: 0, unit: unit };
          } else if (unit === '' && args[0].value === 0) {
            unit = args[i].unit;
            args[0] = { value: 0, unit: unit };
          } else {
            return null;
          }
        }
      }
      var values = args.map(function (a) { return a.value; });
      if (name === 'min') return { value: Math.min.apply(null, values), unit: unit };
      if (name === 'max') return { value: Math.max.apply(null, values), unit: unit };
      if (name === 'clamp') {
        if (args.length !== 3) return null;
        return { value: clamp(values[1], values[0], values[2]), unit: unit };
      }
      if (name === 'abs') {
        return args.length === 1 ? { value: Math.abs(values[0]), unit: unit } : null;
      }
      if (name === 'sign') {
        return args.length === 1
          ? { value: values[0] > 0 ? 1 : (values[0] < 0 ? -1 : 0), unit: '' }
          : null;
      }
      if (name === 'round') {
        /* round(策略?, 值, 間隔?) 簡化：round(值) 或 round(值, 間隔) */
        if (args.length === 1) return { value: Math.round(values[0]), unit: unit };
        if (args.length === 2 && values[1] !== 0) {
          return { value: Math.round(values[0] / values[1]) * values[1], unit: unit };
        }
        return null;
      }
      if (name === 'sqrt') {
        return args.length === 1 && unit === '' && values[0] >= 0
          ? { value: Math.sqrt(values[0]), unit: '' } : null;
      }
      if (name === 'pow') {
        return args.length === 2 && unit === ''
          ? { value: Math.pow(values[0], values[1]), unit: '' } : null;
      }
      if (name === 'hypot') {
        var sum = 0;
        values.forEach(function (v) { sum += v * v; });
        return { value: Math.sqrt(sum), unit: unit };
      }
      return null;
    }

    var result = parseExpr();
    if (!result || pos !== tokens.length) return null;
    if (!isFinite(result.value)) return null;
    return result;
  }

  /* ---------------- 緩動函式 (easing) ---------------- */

  var EASING_KEYWORDS = {
    'linear': [0, 0, 1, 1],
    'ease': [0.25, 0.1, 0.25, 1],
    'ease-in': [0.42, 0, 1, 1],
    'ease-out': [0, 0, 0.58, 1],
    'ease-in-out': [0.42, 0, 0.58, 1]
  };

  /* parseTimingFunction(str) ->
   *   {type:'cubic-bezier', points:[x1,y1,x2,y2], name}
   *   {type:'steps', steps:n, position:'start'|'end'|...}
   *   {type:'linear', stops:[{value, position}]} | null */
  function parseTimingFunction(str) {
    var s = lower(str);
    if (hasOwn(EASING_KEYWORDS, s)) {
      return { type: 'cubic-bezier', points: EASING_KEYWORDS[s].slice(), name: s };
    }
    if (s === 'step-start') return { type: 'steps', steps: 1, position: 'start', name: s };
    if (s === 'step-end') return { type: 'steps', steps: 1, position: 'end', name: s };
    var fn = parseFunction(s);
    if (!fn) return null;
    if (fn.name === 'cubic-bezier') {
      var nums = splitTopLevel(fn.args, ',').map(function (p) {
        return parseNumberValue(trim(p));
      });
      if (nums.length !== 4 || nums.some(function (n) { return n === null; })) return null;
      return { type: 'cubic-bezier', points: nums, name: 'cubic-bezier' };
    }
    if (fn.name === 'steps') {
      var parts = splitTopLevel(fn.args, ',').map(trim);
      var count = parseInt(parts[0], 10);
      if (isNaN(count) || count < 1) return null;
      var position = lower(parts[1] || 'end');
      if (position === 'jump-start') position = 'start';
      if (position === 'jump-end') position = 'end';
      return { type: 'steps', steps: count, position: position, name: 'steps' };
    }
    if (fn.name === 'linear') {
      var stops = splitTopLevel(fn.args, ',').map(function (part) {
        var bits = splitValues(trim(part));
        return {
          value: parseNumberValue(bits[0]),
          position: bits.length > 1 ? parsePercentage(bits[1]) : null
        };
      });
      if (stops.some(function (st) { return st.value === null; })) return null;
      return { type: 'linear', stops: stops, name: 'linear' };
    }
    return null;
  }

  function cubicBezierAt(points, x) {
    var x1 = points[0], y1 = points[1], x2 = points[2], y2 = points[3];
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    if (x1 === y1 && x2 === y2) return x; /* 恆等曲線 (linear) */
    /* 以 Newton 法反解貝茲參數 t，再取 y；失敗時二分逼近。 */
    function sampleX(t) {
      var u = 1 - t;
      return 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t;
    }
    function sampleY(t) {
      var u = 1 - t;
      return 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t;
    }
    function sampleDX(t) {
      var u = 1 - t;
      return 3 * u * u * x1 + 6 * u * t * (x2 - x1) + 3 * t * t * (1 - x2);
    }
    var t = x;
    for (var i = 0; i < 8; i++) {
      var err = sampleX(t) - x;
      if (Math.abs(err) < 0.000001) return sampleY(t);
      var slope = sampleDX(t);
      if (Math.abs(slope) < 0.000001) break;
      t -= err / slope;
    }
    var lo = 0, hi = 1;
    t = x;
    for (var j = 0; j < 24; j++) {
      var v = sampleX(t);
      if (Math.abs(v - x) < 0.000001) break;
      if (v < x) lo = t; else hi = t;
      t = (lo + hi) / 2;
    }
    return sampleY(t);
  }

  /* evaluateEasing(timing, progress) -> 緩動後進度 0-1 (可超出)。 */
  function evaluateEasing(timing, progress) {
    var parsed = typeof timing === 'string' ? parseTimingFunction(timing) : timing;
    var x = clamp01(progress);
    if (!parsed) return x;
    if (parsed.type === 'cubic-bezier') return cubicBezierAt(parsed.points, x);
    if (parsed.type === 'steps') {
      var n = parsed.steps;
      if (parsed.position === 'start') {
        return Math.min(1, (Math.floor(x * n) + 1) / n);
      }
      if (parsed.position === 'jump-none') {
        return n > 1 ? Math.min(1, Math.floor(x * n) / (n - 1)) : 1;
      }
      if (parsed.position === 'jump-both') {
        return (Math.floor(x * n) + 1) / (n + 1);
      }
      return x >= 1 ? 1 : Math.floor(x * n) / n;
    }
    if (parsed.type === 'linear' && parsed.stops.length) {
      var stops = parsed.stops;
      var positions = stops.map(function (st, idx) {
        if (st.position !== null) return st.position / 100;
        return stops.length === 1 ? 0 : idx / (stops.length - 1);
      });
      if (x <= positions[0]) return stops[0].value;
      for (var i = 1; i < stops.length; i++) {
        if (x <= positions[i]) {
          var span = positions[i] - positions[i - 1];
          var t = span === 0 ? 1 : (x - positions[i - 1]) / span;
          return stops[i - 1].value + (stops[i].value - stops[i - 1].value) * t;
        }
      }
      return stops[stops.length - 1].value;
    }
    return x;
  }

  /* ---------------- 插值 (transition/animation 用) ---------------- */

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function interpolateNumber(a, b, t) {
    return lerp(a, b, t);
  }

  function interpolateColor(c1, c2, t) {
    return mixColors(c2, c1, t);
  }

  /* 插值兩個長度字串，回 px 字串；無法解析回 null。 */
  function interpolateLength(a, b, t, ctx) {
    var va = parseLength(a, ctx);
    var vb = parseLength(b, ctx);
    if (va === null || vb === null) return null;
    return formatPx(lerp(va, vb, t));
  }

  /* 依屬性型別嘗試插值 computed 值；離散值在 t>=0.5 切換。 */
  function interpolateValue(property, from, to, t, ctx) {
    var meta = PROPERTIES[property];
    if (meta && meta.type === 'color') {
      var c1 = parseColor(from);
      var c2 = parseColor(to);
      if (c1 && c2 && !c1.currentColor && !c2.currentColor) {
        return colorToCss(interpolateColor(c1, c2, t));
      }
    }
    if (meta && (meta.type === 'length' || meta.type === 'length-auto')) {
      var len = interpolateLength(from, to, t, ctx);
      if (len !== null) return len;
    }
    if (meta && meta.type === 'number') {
      var n1 = parseNumberValue(from);
      var n2 = parseNumberValue(to);
      if (n1 !== null && n2 !== null) return formatNumber(lerp(n1, n2, t));
    }
    var p1 = parsePercentage(from);
    var p2 = parsePercentage(to);
    if (p1 !== null && p2 !== null) return formatNumber(lerp(p1, p2, t)) + '%';
    return t < 0.5 ? from : to;
  }

  /* ================================================================
   * 6. 屬性註冊表：每個長寫屬性的繼承性、初始值與值型別。
   *    type 用於值驗證與插值：length / length-auto / color /
   *    keyword / number / integer / time / string / any。
   * ================================================================ */

  var PROPERTIES = {};

  function registerProperty(name, inherited, initial, type) {
    PROPERTIES[name] = {
      name: name,
      inherited: !!inherited,
      initial: initial,
      type: type || 'any'
    };
  }

  /* ---- 盒模型與尺寸 ---- */
  registerProperty('display', false, 'inline', 'keyword');
  registerProperty('position', false, 'static', 'keyword');
  registerProperty('top', false, 'auto', 'length-auto');
  registerProperty('right', false, 'auto', 'length-auto');
  registerProperty('bottom', false, 'auto', 'length-auto');
  registerProperty('left', false, 'auto', 'length-auto');
  registerProperty('inset-inline-start', false, 'auto', 'length-auto');
  registerProperty('inset-inline-end', false, 'auto', 'length-auto');
  registerProperty('inset-block-start', false, 'auto', 'length-auto');
  registerProperty('inset-block-end', false, 'auto', 'length-auto');
  registerProperty('width', false, 'auto', 'length-auto');
  registerProperty('height', false, 'auto', 'length-auto');
  registerProperty('min-width', false, 'auto', 'length-auto');
  registerProperty('min-height', false, 'auto', 'length-auto');
  registerProperty('max-width', false, 'none', 'length-auto');
  registerProperty('max-height', false, 'none', 'length-auto');
  registerProperty('inline-size', false, 'auto', 'length-auto');
  registerProperty('block-size', false, 'auto', 'length-auto');
  registerProperty('min-inline-size', false, 'auto', 'length-auto');
  registerProperty('min-block-size', false, 'auto', 'length-auto');
  registerProperty('max-inline-size', false, 'none', 'length-auto');
  registerProperty('max-block-size', false, 'none', 'length-auto');
  registerProperty('aspect-ratio', false, 'auto', 'any');
  registerProperty('box-sizing', false, 'content-box', 'keyword');
  registerProperty('margin-top', false, '0px', 'length-auto');
  registerProperty('margin-right', false, '0px', 'length-auto');
  registerProperty('margin-bottom', false, '0px', 'length-auto');
  registerProperty('margin-left', false, '0px', 'length-auto');
  registerProperty('margin-inline-start', false, '0px', 'length-auto');
  registerProperty('margin-inline-end', false, '0px', 'length-auto');
  registerProperty('margin-block-start', false, '0px', 'length-auto');
  registerProperty('margin-block-end', false, '0px', 'length-auto');
  registerProperty('padding-top', false, '0px', 'length');
  registerProperty('padding-right', false, '0px', 'length');
  registerProperty('padding-bottom', false, '0px', 'length');
  registerProperty('padding-left', false, '0px', 'length');
  registerProperty('padding-inline-start', false, '0px', 'length');
  registerProperty('padding-inline-end', false, '0px', 'length');
  registerProperty('padding-block-start', false, '0px', 'length');
  registerProperty('padding-block-end', false, '0px', 'length');
  registerProperty('overflow-x', false, 'visible', 'keyword');
  registerProperty('overflow-y', false, 'visible', 'keyword');
  registerProperty('overflow-wrap', true, 'normal', 'keyword');
  registerProperty('visibility', true, 'visible', 'keyword');
  registerProperty('opacity', false, '1', 'number');
  registerProperty('z-index', false, 'auto', 'integer');
  registerProperty('float', false, 'none', 'keyword');
  registerProperty('clear', false, 'none', 'keyword');
  registerProperty('resize', false, 'none', 'keyword');
  registerProperty('scroll-behavior', false, 'auto', 'keyword');
  registerProperty('overscroll-behavior-x', false, 'auto', 'keyword');
  registerProperty('overscroll-behavior-y', false, 'auto', 'keyword');

  /* ---- 邊框與外框 ---- */
  registerProperty('border-top-width', false, 'medium', 'length');
  registerProperty('border-right-width', false, 'medium', 'length');
  registerProperty('border-bottom-width', false, 'medium', 'length');
  registerProperty('border-left-width', false, 'medium', 'length');
  registerProperty('border-top-style', false, 'none', 'keyword');
  registerProperty('border-right-style', false, 'none', 'keyword');
  registerProperty('border-bottom-style', false, 'none', 'keyword');
  registerProperty('border-left-style', false, 'none', 'keyword');
  registerProperty('border-top-color', false, 'currentColor', 'color');
  registerProperty('border-right-color', false, 'currentColor', 'color');
  registerProperty('border-bottom-color', false, 'currentColor', 'color');
  registerProperty('border-left-color', false, 'currentColor', 'color');
  registerProperty('border-inline-start-width', false, 'medium', 'length');
  registerProperty('border-inline-end-width', false, 'medium', 'length');
  registerProperty('border-block-start-width', false, 'medium', 'length');
  registerProperty('border-block-end-width', false, 'medium', 'length');
  registerProperty('border-inline-start-style', false, 'none', 'keyword');
  registerProperty('border-inline-end-style', false, 'none', 'keyword');
  registerProperty('border-block-start-style', false, 'none', 'keyword');
  registerProperty('border-block-end-style', false, 'none', 'keyword');
  registerProperty('border-inline-start-color', false, 'currentColor', 'color');
  registerProperty('border-inline-end-color', false, 'currentColor', 'color');
  registerProperty('border-block-start-color', false, 'currentColor', 'color');
  registerProperty('border-block-end-color', false, 'currentColor', 'color');
  registerProperty('border-top-left-radius', false, '0px', 'length');
  registerProperty('border-top-right-radius', false, '0px', 'length');
  registerProperty('border-bottom-right-radius', false, '0px', 'length');
  registerProperty('border-bottom-left-radius', false, '0px', 'length');
  registerProperty('border-collapse', true, 'separate', 'keyword');
  registerProperty('border-spacing', true, '0px', 'length');
  registerProperty('outline-width', false, 'medium', 'length');
  registerProperty('outline-style', false, 'none', 'keyword');
  registerProperty('outline-color', false, 'currentColor', 'color');
  registerProperty('outline-offset', false, '0px', 'length');
  registerProperty('box-shadow', false, 'none', 'any');

  /* ---- 背景 ---- */
  registerProperty('background-color', false, 'transparent', 'color');
  registerProperty('background-image', false, 'none', 'any');
  registerProperty('background-position-x', false, '0%', 'length');
  registerProperty('background-position-y', false, '0%', 'length');
  registerProperty('background-size', false, 'auto', 'any');
  registerProperty('background-repeat', false, 'repeat', 'keyword');
  registerProperty('background-attachment', false, 'scroll', 'keyword');
  registerProperty('background-clip', false, 'border-box', 'keyword');
  registerProperty('background-origin', false, 'padding-box', 'keyword');
  registerProperty('background-blend-mode', false, 'normal', 'keyword');

  /* ---- 文字與字型 ---- */
  registerProperty('color', true, 'rgb(0, 0, 0)', 'color');
  registerProperty('font-family', true, 'serif', 'string');
  registerProperty('font-size', true, '16px', 'length');
  registerProperty('font-style', true, 'normal', 'keyword');
  registerProperty('font-weight', true, '400', 'number');
  registerProperty('font-stretch', true, 'normal', 'keyword');
  registerProperty('font-variant', true, 'normal', 'keyword');
  registerProperty('font-kerning', true, 'auto', 'keyword');
  registerProperty('line-height', true, 'normal', 'any');
  registerProperty('letter-spacing', true, 'normal', 'length');
  registerProperty('word-spacing', true, 'normal', 'length');
  registerProperty('text-align', true, 'start', 'keyword');
  registerProperty('text-indent', true, '0px', 'length');
  registerProperty('text-transform', true, 'none', 'keyword');
  registerProperty('text-decoration-line', false, 'none', 'keyword');
  registerProperty('text-decoration-style', false, 'solid', 'keyword');
  registerProperty('text-decoration-color', false, 'currentColor', 'color');
  registerProperty('text-decoration-thickness', false, 'auto', 'length-auto');
  registerProperty('text-underline-offset', false, 'auto', 'length-auto');
  registerProperty('text-shadow', true, 'none', 'any');
  registerProperty('text-overflow', false, 'clip', 'keyword');
  registerProperty('white-space', true, 'normal', 'keyword');
  registerProperty('word-break', true, 'normal', 'keyword');
  registerProperty('line-break', true, 'auto', 'keyword');
  registerProperty('hyphens', true, 'manual', 'keyword');
  registerProperty('vertical-align', false, 'baseline', 'keyword');
  registerProperty('direction', true, 'ltr', 'keyword');
  registerProperty('unicode-bidi', false, 'normal', 'keyword');
  registerProperty('writing-mode', true, 'horizontal-tb', 'keyword');
  registerProperty('tab-size', true, '8', 'number');
  registerProperty('text-rendering', true, 'auto', 'keyword');
  registerProperty('-webkit-text-size-adjust', true, 'auto', 'any');

  /* ---- 清單與內容 ---- */
  registerProperty('list-style-type', true, 'disc', 'keyword');
  registerProperty('list-style-position', true, 'outside', 'keyword');
  registerProperty('list-style-image', true, 'none', 'any');
  registerProperty('content', false, 'normal', 'any');
  registerProperty('quotes', true, 'auto', 'any');
  registerProperty('counter-reset', false, 'none', 'any');
  registerProperty('counter-increment', false, 'none', 'any');
  registerProperty('caption-side', true, 'top', 'keyword');
  registerProperty('empty-cells', true, 'show', 'keyword');
  registerProperty('table-layout', false, 'auto', 'keyword');

  /* ---- Flexbox ---- */
  registerProperty('flex-direction', false, 'row', 'keyword');
  registerProperty('flex-wrap', false, 'nowrap', 'keyword');
  registerProperty('flex-grow', false, '0', 'number');
  registerProperty('flex-shrink', false, '1', 'number');
  registerProperty('flex-basis', false, 'auto', 'length-auto');
  registerProperty('order', false, '0', 'integer');
  registerProperty('justify-content', false, 'normal', 'keyword');
  registerProperty('justify-items', false, 'normal', 'keyword');
  registerProperty('justify-self', false, 'auto', 'keyword');
  registerProperty('align-content', false, 'normal', 'keyword');
  registerProperty('align-items', false, 'normal', 'keyword');
  registerProperty('align-self', false, 'auto', 'keyword');
  registerProperty('row-gap', false, 'normal', 'length');
  registerProperty('column-gap', false, 'normal', 'length');

  /* ---- Grid ---- */
  registerProperty('grid-template-columns', false, 'none', 'any');
  registerProperty('grid-template-rows', false, 'none', 'any');
  registerProperty('grid-template-areas', false, 'none', 'any');
  registerProperty('grid-auto-columns', false, 'auto', 'any');
  registerProperty('grid-auto-rows', false, 'auto', 'any');
  registerProperty('grid-auto-flow', false, 'row', 'keyword');
  registerProperty('grid-column-start', false, 'auto', 'any');
  registerProperty('grid-column-end', false, 'auto', 'any');
  registerProperty('grid-row-start', false, 'auto', 'any');
  registerProperty('grid-row-end', false, 'auto', 'any');
  registerProperty('grid-area', false, 'auto', 'any');

  /* ---- 多欄與分頁 ---- */
  registerProperty('column-count', false, 'auto', 'integer');
  registerProperty('column-width', false, 'auto', 'length-auto');
  registerProperty('column-rule-width', false, 'medium', 'length');
  registerProperty('column-rule-style', false, 'none', 'keyword');
  registerProperty('column-rule-color', false, 'currentColor', 'color');
  registerProperty('column-span', false, 'none', 'keyword');
  registerProperty('column-fill', false, 'balance', 'keyword');
  registerProperty('break-before', false, 'auto', 'keyword');
  registerProperty('break-after', false, 'auto', 'keyword');
  registerProperty('break-inside', false, 'auto', 'keyword');
  registerProperty('page-break-before', false, 'auto', 'keyword');
  registerProperty('page-break-after', false, 'auto', 'keyword');
  registerProperty('page-break-inside', false, 'auto', 'keyword');
  registerProperty('orphans', true, '2', 'integer');
  registerProperty('widows', true, '2', 'integer');

  /* ---- 變形、轉場與動畫 ---- */
  registerProperty('transform', false, 'none', 'any');
  registerProperty('transform-origin', false, '50% 50%', 'any');
  registerProperty('transform-style', false, 'flat', 'keyword');
  registerProperty('perspective', false, 'none', 'length-auto');
  registerProperty('perspective-origin', false, '50% 50%', 'any');
  registerProperty('backface-visibility', false, 'visible', 'keyword');
  registerProperty('translate', false, 'none', 'any');
  registerProperty('rotate', false, 'none', 'any');
  registerProperty('scale', false, 'none', 'any');
  registerProperty('transition-property', false, 'all', 'any');
  registerProperty('transition-duration', false, '0s', 'time');
  registerProperty('transition-timing-function', false, 'ease', 'any');
  registerProperty('transition-delay', false, '0s', 'time');
  registerProperty('animation-name', false, 'none', 'any');
  registerProperty('animation-duration', false, '0s', 'time');
  registerProperty('animation-timing-function', false, 'ease', 'any');
  registerProperty('animation-delay', false, '0s', 'time');
  registerProperty('animation-iteration-count', false, '1', 'number');
  registerProperty('animation-direction', false, 'normal', 'keyword');
  registerProperty('animation-fill-mode', false, 'none', 'keyword');
  registerProperty('animation-play-state', false, 'running', 'keyword');

  /* ---- 互動與其他 ---- */
  registerProperty('cursor', true, 'auto', 'keyword');
  registerProperty('pointer-events', true, 'auto', 'keyword');
  registerProperty('user-select', false, 'auto', 'keyword');
  registerProperty('touch-action', false, 'auto', 'keyword');
  registerProperty('appearance', false, 'none', 'keyword');
  registerProperty('caret-color', true, 'auto', 'color');
  registerProperty('accent-color', true, 'auto', 'color');
  registerProperty('color-scheme', true, 'normal', 'any');
  registerProperty('forced-color-adjust', true, 'auto', 'keyword');
  registerProperty('object-fit', false, 'fill', 'keyword');
  registerProperty('object-position', false, '50% 50%', 'any');
  registerProperty('image-rendering', true, 'auto', 'keyword');
  registerProperty('filter', false, 'none', 'any');
  registerProperty('backdrop-filter', false, 'none', 'any');
  registerProperty('clip-path', false, 'none', 'any');
  registerProperty('mask-image', false, 'none', 'any');
  registerProperty('mix-blend-mode', false, 'normal', 'keyword');
  registerProperty('isolation', false, 'auto', 'keyword');
  registerProperty('will-change', false, 'auto', 'any');
  registerProperty('contain', false, 'none', 'keyword');
  registerProperty('container-type', false, 'normal', 'keyword');
  registerProperty('src', false, 'none', 'any');
  registerProperty('fill', true, 'rgb(0, 0, 0)', 'color');
  registerProperty('stroke', true, 'none', 'color');
  registerProperty('stroke-width', true, '1px', 'length');
  registerProperty('text-anchor', true, 'start', 'keyword');
  registerProperty('dominant-baseline', false, 'auto', 'keyword');
  registerProperty('overflow-anchor', false, 'auto', 'keyword');
  registerProperty('scroll-margin-top', false, '0px', 'length');
  registerProperty('scroll-margin-right', false, '0px', 'length');
  registerProperty('scroll-margin-bottom', false, '0px', 'length');
  registerProperty('scroll-margin-left', false, '0px', 'length');
  registerProperty('scroll-padding-top', false, 'auto', 'length-auto');
  registerProperty('scroll-padding-right', false, 'auto', 'length-auto');
  registerProperty('scroll-padding-bottom', false, 'auto', 'length-auto');
  registerProperty('scroll-padding-left', false, 'auto', 'length-auto');

  var PROPERTY_NAMES = Object.keys(PROPERTIES);
  var INHERITED = new Set();
  var INHERITED_LIST = [];
  var INITIAL_VALUES = {};
  Object.keys(PROPERTIES).forEach(function (name) {
    INITIAL_VALUES[name] = PROPERTIES[name].initial;
    if (PROPERTIES[name].inherited) {
      INHERITED.add(name);
      INHERITED_LIST.push(name);
    }
  });

  function isInheritedProperty(name) {
    if (name && name.slice(0, 2) === '--') return true;
    var meta = PROPERTIES[name];
    return !!meta && meta.inherited;
  }

  function initialValueOf(name) {
    var meta = PROPERTIES[name];
    return meta ? meta.initial : '';
  }

  /* 各 keyword 型別屬性允許的關鍵字集合，用於值驗證。
   * 驗證採寬鬆策略：不在表內的屬性不檢查，避免誤殺新值。 */
  var KEYWORD_VALUES = {
    'display': ['none', 'block', 'inline', 'inline-block', 'flex', 'inline-flex',
      'grid', 'inline-grid', 'flow-root', 'table', 'inline-table', 'table-row',
      'table-cell', 'table-column', 'table-row-group', 'table-header-group',
      'table-footer-group', 'table-column-group', 'table-caption', 'list-item',
      'contents', 'run-in', 'ruby', 'ruby-base', 'ruby-text',
      'ruby-base-container', 'ruby-text-container'],
    'position': ['static', 'relative', 'absolute', 'fixed', 'sticky'],
    'visibility': ['visible', 'hidden', 'collapse'],
    'overflow-x': ['visible', 'hidden', 'scroll', 'auto', 'clip'],
    'overflow-y': ['visible', 'hidden', 'scroll', 'auto', 'clip'],
    'overflow-wrap': ['normal', 'break-word', 'anywhere'],
    'float': ['none', 'left', 'right', 'inline-start', 'inline-end'],
    'clear': ['none', 'left', 'right', 'both', 'inline-start', 'inline-end'],
    'box-sizing': ['content-box', 'border-box'],
    'resize': ['none', 'both', 'horizontal', 'vertical', 'block', 'inline'],
    'scroll-behavior': ['auto', 'smooth'],
    'border-top-style': ['none', 'hidden', 'dotted', 'dashed', 'solid', 'double',
      'groove', 'ridge', 'inset', 'outset'],
    'border-right-style': ['none', 'hidden', 'dotted', 'dashed', 'solid', 'double',
      'groove', 'ridge', 'inset', 'outset'],
    'border-bottom-style': ['none', 'hidden', 'dotted', 'dashed', 'solid', 'double',
      'groove', 'ridge', 'inset', 'outset'],
    'border-left-style': ['none', 'hidden', 'dotted', 'dashed', 'solid', 'double',
      'groove', 'ridge', 'inset', 'outset'],
    'outline-style': ['none', 'dotted', 'dashed', 'solid', 'double', 'groove',
      'ridge', 'inset', 'outset', 'auto'],
    'border-collapse': ['separate', 'collapse'],
    'background-repeat': ['repeat', 'repeat-x', 'repeat-y', 'no-repeat', 'space', 'round'],
    'background-attachment': ['scroll', 'fixed', 'local'],
    'background-clip': ['border-box', 'padding-box', 'content-box', 'text'],
    'background-origin': ['border-box', 'padding-box', 'content-box'],
    'font-style': ['normal', 'italic', 'oblique'],
    'font-variant': ['normal', 'small-caps'],
    'font-kerning': ['auto', 'normal', 'none'],
    'font-stretch': ['normal', 'ultra-condensed', 'extra-condensed', 'condensed',
      'semi-condensed', 'semi-expanded', 'expanded', 'extra-expanded', 'ultra-expanded'],
    'text-align': ['left', 'right', 'center', 'justify', 'start', 'end', 'match-parent'],
    'text-transform': ['none', 'capitalize', 'uppercase', 'lowercase', 'full-width',
      'full-size-kana'],
    'text-decoration-line': ['none', 'underline', 'overline', 'line-through', 'blink'],
    'text-decoration-style': ['solid', 'double', 'dotted', 'dashed', 'wavy'],
    'text-overflow': ['clip', 'ellipsis'],
    'white-space': ['normal', 'pre', 'nowrap', 'pre-wrap', 'pre-line', 'break-spaces'],
    'word-break': ['normal', 'break-all', 'keep-all', 'break-word'],
    'line-break': ['auto', 'loose', 'normal', 'strict', 'anywhere'],
    'hyphens': ['none', 'manual', 'auto'],
    'vertical-align': ['baseline', 'sub', 'super', 'text-top', 'text-bottom',
      'middle', 'top', 'bottom'],
    'direction': ['ltr', 'rtl'],
    'unicode-bidi': ['normal', 'embed', 'isolate', 'bidi-override',
      'isolate-override', 'plaintext'],
    'writing-mode': ['horizontal-tb', 'vertical-rl', 'vertical-lr', 'sideways-rl',
      'sideways-lr'],
    'text-rendering': ['auto', 'optimizeSpeed', 'optimizeLegibility', 'geometricPrecision'],
    'list-style-type': ['none', 'disc', 'circle', 'square', 'decimal',
      'decimal-leading-zero', 'lower-roman', 'upper-roman', 'lower-alpha',
      'upper-alpha', 'lower-latin', 'upper-latin', 'armenian', 'georgian',
      'hebrew', 'hiragana', 'katakana', 'cjk-ideographic', 'disclosure-open',
      'disclosure-closed'],
    'list-style-position': ['inside', 'outside'],
    'caption-side': ['top', 'bottom'],
    'empty-cells': ['show', 'hide'],
    'table-layout': ['auto', 'fixed'],
    'flex-direction': ['row', 'row-reverse', 'column', 'column-reverse'],
    'flex-wrap': ['nowrap', 'wrap', 'wrap-reverse'],
    'justify-content': ['normal', 'flex-start', 'flex-end', 'center', 'start', 'end',
      'left', 'right', 'space-between', 'space-around', 'space-evenly', 'stretch'],
    'justify-items': ['normal', 'stretch', 'flex-start', 'flex-end', 'center',
      'start', 'end', 'self-start', 'self-end', 'left', 'right', 'baseline'],
    'justify-self': ['auto', 'normal', 'stretch', 'flex-start', 'flex-end', 'center',
      'start', 'end', 'self-start', 'self-end', 'left', 'right', 'baseline'],
    'align-content': ['normal', 'flex-start', 'flex-end', 'center', 'start', 'end',
      'space-between', 'space-around', 'space-evenly', 'stretch', 'baseline'],
    'align-items': ['normal', 'stretch', 'flex-start', 'flex-end', 'center',
      'start', 'end', 'self-start', 'self-end', 'baseline'],
    'align-self': ['auto', 'normal', 'stretch', 'flex-start', 'flex-end', 'center',
      'start', 'end', 'self-start', 'self-end', 'baseline'],
    'grid-auto-flow': ['row', 'column', 'dense', 'row dense', 'column dense'],
    'column-span': ['none', 'all'],
    'column-fill': ['balance', 'auto'],
    'column-rule-style': ['none', 'hidden', 'dotted', 'dashed', 'solid', 'double',
      'groove', 'ridge', 'inset', 'outset'],
    'break-before': ['auto', 'avoid', 'always', 'all', 'avoid-page', 'page',
      'left', 'right', 'recto', 'verso', 'avoid-column', 'column', 'avoid-region',
      'region'],
    'break-after': ['auto', 'avoid', 'always', 'all', 'avoid-page', 'page',
      'left', 'right', 'recto', 'verso', 'avoid-column', 'column', 'avoid-region',
      'region'],
    'break-inside': ['auto', 'avoid', 'avoid-page', 'avoid-column', 'avoid-region'],
    'transform-style': ['flat', 'preserve-3d'],
    'backface-visibility': ['visible', 'hidden'],
    'animation-direction': ['normal', 'reverse', 'alternate', 'alternate-reverse'],
    'animation-fill-mode': ['none', 'forwards', 'backwards', 'both'],
    'animation-play-state': ['running', 'paused'],
    'cursor': ['auto', 'default', 'none', 'context-menu', 'help', 'pointer',
      'progress', 'wait', 'cell', 'crosshair', 'text', 'vertical-text', 'alias',
      'copy', 'move', 'no-drop', 'not-allowed', 'grab', 'grabbing', 'all-scroll',
      'col-resize', 'row-resize', 'n-resize', 'e-resize', 's-resize', 'w-resize',
      'ne-resize', 'nw-resize', 'se-resize', 'sw-resize', 'ew-resize', 'ns-resize',
      'nesw-resize', 'nwse-resize', 'zoom-in', 'zoom-out'],
    'pointer-events': ['auto', 'none', 'visiblePainted', 'visibleFill',
      'visibleStroke', 'visible', 'painted', 'fill', 'stroke', 'all'],
    'user-select': ['auto', 'text', 'none', 'contain', 'all'],
    'touch-action': ['auto', 'none', 'pan-x', 'pan-y', 'pan-left', 'pan-right',
      'pan-up', 'pan-down', 'pinch-zoom', 'manipulation'],
    'appearance': ['none', 'auto', 'button', 'textfield', 'menulist-button'],
    'object-fit': ['fill', 'contain', 'cover', 'none', 'scale-down'],
    'image-rendering': ['auto', 'smooth', 'high-quality', 'crisp-edges', 'pixelated'],
    'mix-blend-mode': ['normal', 'multiply', 'screen', 'overlay', 'darken',
      'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light',
      'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'],
    'background-blend-mode': ['normal', 'multiply', 'screen', 'overlay', 'darken',
      'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light',
      'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'],
    'isolation': ['auto', 'isolate'],
    'contain': ['none', 'strict', 'content', 'size', 'layout', 'style', 'paint'],
    'container-type': ['normal', 'size', 'inline-size'],
    'text-anchor': ['start', 'middle', 'end'],
    'forced-color-adjust': ['auto', 'none']
  };

  var CSS_WIDE_KEYWORDS = ['inherit', 'initial', 'unset', 'revert', 'revert-layer'];

  function isCssWideKeyword(value) {
    return CSS_WIDE_KEYWORDS.indexOf(lower(value)) !== -1;
  }

  /* 簡寫屬性清單 (expandDeclaration 支援者) 與其展開目標，
   * 供開發者工具列出、以及 all/inherit 類關鍵字展開使用。 */
  var SHORTHAND_PROPERTIES = [
    'margin', 'padding', 'inset', 'margin-inline', 'margin-block',
    'padding-inline', 'padding-block', 'inset-inline', 'inset-block',
    'border', 'border-top', 'border-right', 'border-bottom', 'border-left',
    'border-inline', 'border-block', 'border-inline-start', 'border-inline-end',
    'border-block-start', 'border-block-end',
    'border-width', 'border-style', 'border-color', 'border-radius',
    'background', 'background-position', 'font', 'flex', 'flex-flow',
    'gap', 'grid-gap', 'grid-row-gap', 'grid-column-gap',
    'list-style', 'overflow', 'text-decoration', 'outline',
    'columns', 'column-rule', 'place-items', 'place-content', 'place-self',
    'transition', 'animation', 'grid', 'grid-template', 'grid-column',
    'grid-row', 'scroll-margin', 'scroll-padding', 'overscroll-behavior',
    'font-variant', 'mask', 'all'
  ];

  function isShorthandProperty(name) {
    return SHORTHAND_PROPERTIES.indexOf(lower(name)) !== -1;
  }

  function isKnownProperty(name) {
    var n = lower(name);
    return hasOwn(PROPERTIES, n) || isShorthandProperty(n) || n.slice(0, 2) === '--';
  }

  /* 去除供應商前綴對應到標準屬性名；無對應時回原名。 */
  var VENDOR_PREFIXES = ['-webkit-', '-moz-', '-ms-', '-o-'];
  function unprefixedProperty(name) {
    var n = lower(name);
    for (var i = 0; i < VENDOR_PREFIXES.length; i++) {
      if (n.indexOf(VENDOR_PREFIXES[i]) === 0) {
        var rest = n.slice(VENDOR_PREFIXES[i].length);
        if (hasOwn(PROPERTIES, rest) || isShorthandProperty(rest)) return rest;
        return n;
      }
    }
    return n;
  }

  /* 值驗證 (寬鬆)：回傳 true 表示可接受。var()/CSS-wide 關鍵字一律通過，
   * 未知屬性通過，any/string 型別通過；只攔明顯錯誤的顏色/長度/關鍵字。 */
  function validateValue(property, value) {
    var prop = unprefixedProperty(property);
    var v = trim(value);
    if (!v) return false;
    if (prop.slice(0, 2) === '--') return true;
    if (isCssWideKeyword(v) || containsVar(v)) return true;
    if (isShorthandProperty(prop)) return true;
    var meta = PROPERTIES[prop];
    if (!meta) return true;
    var low = v.toLowerCase();
    if (meta.type === 'color') {
      if (low === 'auto' && (prop === 'caret-color' || prop === 'accent-color')) return true;
      if (low === 'none' && prop === 'stroke') return true;
      return parseColor(v) !== null;
    }
    if (meta.type === 'length' || meta.type === 'length-auto') {
      if (low === 'auto' || low === 'none' || low === 'normal' ||
          low === 'max-content' || low === 'min-content' || low === 'fit-content' ||
          low === 'stretch' || low === 'thin' || low === 'medium' || low === 'thick') {
        return true;
      }
      if (/^fit-content\(/.test(low)) return true;
      /* 允許 1-2 個長度 (border-radius 角、background-position 等) */
      var parts = splitValues(v);
      return parts.length > 0 && parts.every(function (p) {
        return isLengthValue(p) || parsePercentage(p) !== null;
      });
    }
    if (meta.type === 'number') {
      if (prop === 'font-weight') {
        return ['normal', 'bold', 'bolder', 'lighter'].indexOf(low) !== -1 ||
          parseNumberValue(v) !== null;
      }
      if (low === 'infinite' || low === 'auto' || low === 'normal') return true;
      return parseNumberValue(v) !== null || parsePercentage(v) !== null;
    }
    if (meta.type === 'integer') {
      if (low === 'auto') return true;
      return /^[+-]?\d+$/.test(v);
    }
    if (meta.type === 'time') {
      return splitTopLevel(v, ',').every(function (p) {
        return parseTime(trim(p)) !== null;
      });
    }
    if (meta.type === 'keyword') {
      var allowed = KEYWORD_VALUES[prop];
      if (!allowed) return true;
      /* 多值關鍵字 (text-decoration-line: underline overline) 逐一檢查 */
      var tokens = splitValues(low);
      return tokens.every(function (tok) {
        return allowed.indexOf(tok) !== -1 || allowed.indexOf(low) !== -1;
      });
    }
    return true;
  }

  /* ================================================================
   * 7. UA 樣式表：瀏覽器預設樣式 (比照 HTML 標準的 UA stylesheet，
   *    並補上表單控件的常見預設外觀)。cascade 最低優先序。
   * ================================================================ */

  var UA_CSS = [
    'html {',
    '  display: block;',
    '}',
    'body {',
    '  display: block;',
    '  margin-top: 8px;',
    '  margin-right: 8px;',
    '  margin-bottom: 8px;',
    '  margin-left: 8px;',
    '}',
    'head,',
    'meta,',
    'title,',
    'link,',
    'style,',
    'script,',
    'noscript,',
    'template,',
    'base,',
    'param,',
    'source,',
    'track,',
    'area,',
    'map,',
    'datalist {',
    '  display: none;',
    '}',
    '[hidden] {',
    '  display: none;',
    '}',
    'address,',
    'article,',
    'aside,',
    'blockquote,',
    'center,',
    'details,',
    'dialog,',
    'dir,',
    'div,',
    'dl,',
    'dt,',
    'dd,',
    'fieldset,',
    'figcaption,',
    'figure,',
    'footer,',
    'form,',
    'header,',
    'hgroup,',
    'hr,',
    'legend,',
    'listing,',
    'main,',
    'menu,',
    'nav,',
    'ol,',
    'p,',
    'plaintext,',
    'pre,',
    'search,',
    'section,',
    'summary,',
    'ul,',
    'xmp {',
    '  display: block;',
    '}',
    'h1,',
    'h2,',
    'h3,',
    'h4,',
    'h5,',
    'h6 {',
    '  display: block;',
    '  font-weight: bold;',
    '}',
    'h1 {',
    '  font-size: 2em;',
    '  margin-top: 0.67em;',
    '  margin-bottom: 0.67em;',
    '}',
    'h2 {',
    '  font-size: 1.5em;',
    '  margin-top: 0.83em;',
    '  margin-bottom: 0.83em;',
    '}',
    'h3 {',
    '  font-size: 1.17em;',
    '  margin-top: 1em;',
    '  margin-bottom: 1em;',
    '}',
    'h4 {',
    '  font-size: 1em;',
    '  margin-top: 1.33em;',
    '  margin-bottom: 1.33em;',
    '}',
    'h5 {',
    '  font-size: 0.83em;',
    '  margin-top: 1.67em;',
    '  margin-bottom: 1.67em;',
    '}',
    'h6 {',
    '  font-size: 0.67em;',
    '  margin-top: 2.33em;',
    '  margin-bottom: 2.33em;',
    '}',
    'p,',
    'dl,',
    'multicol {',
    '  margin-top: 1em;',
    '  margin-bottom: 1em;',
    '}',
    'blockquote,',
    'figure {',
    '  margin-top: 1em;',
    '  margin-bottom: 1em;',
    '  margin-left: 40px;',
    '  margin-right: 40px;',
    '}',
    'address {',
    '  font-style: italic;',
    '}',
    'pre,',
    'listing,',
    'plaintext,',
    'xmp {',
    '  font-family: monospace;',
    '  white-space: pre;',
    '  margin-top: 1em;',
    '  margin-bottom: 1em;',
    '}',
    'code,',
    'kbd,',
    'samp,',
    'tt {',
    '  font-family: monospace;',
    '}',
    'ul,',
    'menu,',
    'dir {',
    '  list-style-type: disc;',
    '  margin-top: 1em;',
    '  margin-bottom: 1em;',
    '  padding-left: 40px;',
    '}',
    'ol {',
    '  list-style-type: decimal;',
    '  margin-top: 1em;',
    '  margin-bottom: 1em;',
    '  padding-left: 40px;',
    '}',
    'li {',
    '  display: list-item;',
    '  text-align: match-parent;',
    '}',
    'ul ul,',
    'ol ul,',
    'menu ul,',
    'dir ul {',
    '  list-style-type: circle;',
    '}',
    'ul ul ul,',
    'ul ol ul,',
    'ol ul ul,',
    'ol ol ul {',
    '  list-style-type: square;',
    '}',
    'ul ul,',
    'ul ol,',
    'ul menu,',
    'ul dir,',
    'ol ul,',
    'ol ol,',
    'ol menu,',
    'ol dir,',
    'menu ul,',
    'menu ol,',
    'dir ul,',
    'dir ol {',
    '  margin-top: 0;',
    '  margin-bottom: 0;',
    '}',
    'dd {',
    '  margin-left: 40px;',
    '}',
    'dt {',
    '  font-weight: bold;',
    '}',
    'a {',
    '  color: rgb(0, 0, 238);',
    '  text-decoration-line: underline;',
    '  cursor: pointer;',
    '}',
    'a:visited {',
    '  color: rgb(85, 26, 139);',
    '}',
    'a:active {',
    '  color: rgb(238, 0, 0);',
    '}',
    'strong,',
    'b {',
    '  font-weight: bold;',
    '}',
    'em,',
    'i,',
    'cite,',
    'dfn,',
    'var {',
    '  font-style: italic;',
    '}',
    'small {',
    '  font-size: smaller;',
    '}',
    'big {',
    '  font-size: larger;',
    '}',
    'sub {',
    '  vertical-align: sub;',
    '  font-size: smaller;',
    '}',
    'sup {',
    '  vertical-align: super;',
    '  font-size: smaller;',
    '}',
    'mark {',
    '  background-color: rgb(255, 255, 0);',
    '  color: rgb(0, 0, 0);',
    '}',
    's,',
    'strike,',
    'del {',
    '  text-decoration-line: line-through;',
    '}',
    'u,',
    'ins {',
    '  text-decoration-line: underline;',
    '}',
    'abbr[title],',
    'dfn[title] {',
    '  text-decoration-line: underline;',
    '  text-decoration-style: dotted;',
    '}',
    'q::before {',
    '  content: open-quote;',
    '}',
    'q::after {',
    '  content: close-quote;',
    '}',
    'ruby {',
    '  display: ruby;',
    '}',
    'rt {',
    '  display: ruby-text;',
    '  font-size: 50%;',
    '}',
    'rp {',
    '  display: none;',
    '}',
    'hr {',
    '  border-top-width: 1px;',
    '  border-top-style: inset;',
    '  border-top-color: rgb(128, 128, 128);',
    '  margin-top: 0.5em;',
    '  margin-bottom: 0.5em;',
    '  margin-left: auto;',
    '  margin-right: auto;',
    '  height: 2px;',
    '  color: rgb(128, 128, 128);',
    '}',
    'fieldset {',
    '  margin-left: 2px;',
    '  margin-right: 2px;',
    '  padding-top: 0.35em;',
    '  padding-bottom: 0.625em;',
    '  padding-left: 0.75em;',
    '  padding-right: 0.75em;',
    '  border-top-width: 2px;',
    '  border-right-width: 2px;',
    '  border-bottom-width: 2px;',
    '  border-left-width: 2px;',
    '  border-top-style: groove;',
    '  border-right-style: groove;',
    '  border-bottom-style: groove;',
    '  border-left-style: groove;',
    '  border-top-color: rgb(192, 192, 192);',
    '  border-right-color: rgb(192, 192, 192);',
    '  border-bottom-color: rgb(192, 192, 192);',
    '  border-left-color: rgb(192, 192, 192);',
    '  min-width: min-content;',
    '}',
    'legend {',
    '  padding-left: 2px;',
    '  padding-right: 2px;',
    '}',
    'table {',
    '  display: table;',
    '  border-collapse: separate;',
    '  border-spacing: 2px;',
    '  text-indent: 0;',
    '}',
    'thead {',
    '  display: table-header-group;',
    '  vertical-align: middle;',
    '}',
    'tbody {',
    '  display: table-row-group;',
    '  vertical-align: middle;',
    '}',
    'tfoot {',
    '  display: table-footer-group;',
    '  vertical-align: middle;',
    '}',
    'tr {',
    '  display: table-row;',
    '  vertical-align: inherit;',
    '}',
    'td,',
    'th {',
    '  display: table-cell;',
    '  vertical-align: inherit;',
    '  padding-top: 1px;',
    '  padding-bottom: 1px;',
    '  padding-left: 1px;',
    '  padding-right: 1px;',
    '}',
    'th {',
    '  font-weight: bold;',
    '  text-align: center;',
    '}',
    'caption {',
    '  display: table-caption;',
    '  text-align: center;',
    '}',
    'colgroup {',
    '  display: table-column-group;',
    '}',
    'col {',
    '  display: table-column;',
    '}',
    'table[border] td,',
    'table[border] th {',
    '  border-top-width: 1px;',
    '  border-right-width: 1px;',
    '  border-bottom-width: 1px;',
    '  border-left-width: 1px;',
    '  border-top-style: inset;',
    '  border-right-style: inset;',
    '  border-bottom-style: inset;',
    '  border-left-style: inset;',
    '}',
    'img,',
    'video,',
    'canvas,',
    'svg,',
    'iframe,',
    'embed,',
    'object,',
    'picture {',
    '  display: inline-block;',
    '}',
    'img {',
    '  border-top-width: 0;',
    '  border-right-width: 0;',
    '  border-bottom-width: 0;',
    '  border-left-width: 0;',
    '}',
    'audio {',
    '  display: inline-block;',
    '  width: 300px;',
    '  height: 54px;',
    '}',
    'audio:not([controls]) {',
    '  display: none;',
    '}',
    'iframe {',
    '  border-top-width: 2px;',
    '  border-right-width: 2px;',
    '  border-bottom-width: 2px;',
    '  border-left-width: 2px;',
    '  border-top-style: inset;',
    '  border-right-style: inset;',
    '  border-bottom-style: inset;',
    '  border-left-style: inset;',
    '}',
    'button,',
    'input,',
    'select,',
    'textarea,',
    'optgroup,',
    'option {',
    '  font-family: sans-serif;',
    '  font-size: 13.3333px;',
    '  line-height: normal;',
    '  color: rgb(0, 0, 0);',
    '}',
    'button {',
    '  display: inline-block;',
    '  text-align: center;',
    '  cursor: default;',
    '  background-color: rgb(240, 240, 240);',
    '  padding-top: 1px;',
    '  padding-bottom: 1px;',
    '  padding-left: 6px;',
    '  padding-right: 6px;',
    '  border-top-width: 2px;',
    '  border-right-width: 2px;',
    '  border-bottom-width: 2px;',
    '  border-left-width: 2px;',
    '  border-top-style: outset;',
    '  border-right-style: outset;',
    '  border-bottom-style: outset;',
    '  border-left-style: outset;',
    '  border-top-color: rgb(240, 240, 240);',
    '  border-right-color: rgb(240, 240, 240);',
    '  border-bottom-color: rgb(240, 240, 240);',
    '  border-left-color: rgb(240, 240, 240);',
    '  border-top-left-radius: 2px;',
    '  border-top-right-radius: 2px;',
    '  border-bottom-right-radius: 2px;',
    '  border-bottom-left-radius: 2px;',
    '  box-sizing: border-box;',
    '  user-select: none;',
    '}',
    'button:active {',
    '  border-top-style: inset;',
    '  border-right-style: inset;',
    '  border-bottom-style: inset;',
    '  border-left-style: inset;',
    '}',
    'button:disabled,',
    'input:disabled,',
    'select:disabled,',
    'textarea:disabled,',
    'optgroup:disabled,',
    'option:disabled {',
    '  color: rgb(128, 128, 128);',
    '  cursor: default;',
    '}',
    'input {',
    '  display: inline-block;',
    '  background-color: rgb(255, 255, 255);',
    '  padding-top: 1px;',
    '  padding-bottom: 1px;',
    '  padding-left: 2px;',
    '  padding-right: 2px;',
    '  border-top-width: 2px;',
    '  border-right-width: 2px;',
    '  border-bottom-width: 2px;',
    '  border-left-width: 2px;',
    '  border-top-style: inset;',
    '  border-right-style: inset;',
    '  border-bottom-style: inset;',
    '  border-left-style: inset;',
    '  border-top-color: rgb(118, 118, 118);',
    '  border-right-color: rgb(118, 118, 118);',
    '  border-bottom-color: rgb(118, 118, 118);',
    '  border-left-color: rgb(118, 118, 118);',
    '  cursor: text;',
    '}',
    'input[type="hidden"] {',
    '  display: none;',
    '}',
    'input[type="checkbox"],',
    'input[type="radio"] {',
    '  width: 13px;',
    '  height: 13px;',
    '  margin-top: 3px;',
    '  margin-bottom: 3px;',
    '  margin-left: 4px;',
    '  margin-right: 4px;',
    '  padding-top: 0;',
    '  padding-bottom: 0;',
    '  padding-left: 0;',
    '  padding-right: 0;',
    '  cursor: default;',
    '  box-sizing: border-box;',
    '}',
    'input[type="button"],',
    'input[type="submit"],',
    'input[type="reset"] {',
    '  text-align: center;',
    '  cursor: default;',
    '  background-color: rgb(240, 240, 240);',
    '  padding-top: 1px;',
    '  padding-bottom: 1px;',
    '  padding-left: 6px;',
    '  padding-right: 6px;',
    '  border-top-style: outset;',
    '  border-right-style: outset;',
    '  border-bottom-style: outset;',
    '  border-left-style: outset;',
    '  user-select: none;',
    '}',
    'input[type="file"] {',
    '  cursor: default;',
    '}',
    'input[type="range"] {',
    '  cursor: default;',
    '  color: rgb(0, 0, 0);',
    '}',
    'input[type="color"] {',
    '  width: 50px;',
    '  height: 27px;',
    '  cursor: default;',
    '}',
    'input[type="search"] {',
    '  box-sizing: border-box;',
    '}',
    'textarea {',
    '  display: inline-block;',
    '  background-color: rgb(255, 255, 255);',
    '  padding-top: 2px;',
    '  padding-bottom: 2px;',
    '  padding-left: 2px;',
    '  padding-right: 2px;',
    '  border-top-width: 1px;',
    '  border-right-width: 1px;',
    '  border-bottom-width: 1px;',
    '  border-left-width: 1px;',
    '  border-top-style: solid;',
    '  border-right-style: solid;',
    '  border-bottom-style: solid;',
    '  border-left-style: solid;',
    '  border-top-color: rgb(118, 118, 118);',
    '  border-right-color: rgb(118, 118, 118);',
    '  border-bottom-color: rgb(118, 118, 118);',
    '  border-left-color: rgb(118, 118, 118);',
    '  white-space: pre-wrap;',
    '  overflow-wrap: break-word;',
    '  overflow-x: auto;',
    '  overflow-y: auto;',
    '  cursor: text;',
    '  resize: both;',
    '}',
    'select {',
    '  display: inline-block;',
    '  background-color: rgb(255, 255, 255);',
    '  border-top-width: 1px;',
    '  border-right-width: 1px;',
    '  border-bottom-width: 1px;',
    '  border-left-width: 1px;',
    '  border-top-style: solid;',
    '  border-right-style: solid;',
    '  border-bottom-style: solid;',
    '  border-left-style: solid;',
    '  border-top-color: rgb(118, 118, 118);',
    '  border-right-color: rgb(118, 118, 118);',
    '  border-bottom-color: rgb(118, 118, 118);',
    '  border-left-color: rgb(118, 118, 118);',
    '  cursor: default;',
    '  box-sizing: border-box;',
    '}',
    'option {',
    '  display: block;',
    '  padding-top: 0;',
    '  padding-bottom: 1px;',
    '  padding-left: 2px;',
    '  padding-right: 2px;',
    '  white-space: nowrap;',
    '}',
    'optgroup {',
    '  display: block;',
    '  font-weight: bold;',
    '}',
    'label {',
    '  cursor: default;',
    '}',
    'progress {',
    '  display: inline-block;',
    '  width: 160px;',
    '  height: 16px;',
    '  vertical-align: -0.2em;',
    '}',
    'meter {',
    '  display: inline-block;',
    '  width: 80px;',
    '  height: 16px;',
    '  vertical-align: -0.2em;',
    '}',
    'details > summary {',
    '  display: list-item;',
    '  list-style-type: disclosure-closed;',
    '  cursor: pointer;',
    '}',
    'details[open] > summary {',
    '  list-style-type: disclosure-open;',
    '}',
    'dialog {',
    '  position: absolute;',
    '  left: 0;',
    '  right: 0;',
    '  margin-left: auto;',
    '  margin-right: auto;',
    '  width: fit-content;',
    '  height: fit-content;',
    '  background-color: rgb(255, 255, 255);',
    '  color: rgb(0, 0, 0);',
    '  padding-top: 1em;',
    '  padding-bottom: 1em;',
    '  padding-left: 1em;',
    '  padding-right: 1em;',
    '  border-top-width: 1px;',
    '  border-right-width: 1px;',
    '  border-bottom-width: 1px;',
    '  border-left-width: 1px;',
    '  border-top-style: solid;',
    '  border-right-style: solid;',
    '  border-bottom-style: solid;',
    '  border-left-style: solid;',
    '  border-top-color: rgb(0, 0, 0);',
    '  border-right-color: rgb(0, 0, 0);',
    '  border-bottom-color: rgb(0, 0, 0);',
    '  border-left-color: rgb(0, 0, 0);',
    '}',
    'dialog:not([open]) {',
    '  display: none;',
    '}',
    ':focus-visible {',
    '  outline-width: 2px;',
    '  outline-style: solid;',
    '  outline-color: rgb(0, 95, 204);',
    '  outline-offset: 1px;',
    '}',
    '::selection {',
    '  background-color: rgb(181, 213, 255);',
    '  color: rgb(0, 0, 0);',
    '}',
    '::placeholder {',
    '  color: rgb(117, 117, 117);',
    '}',
    '::marker {',
    '  color: currentColor;',
    '}',
    'center {',
    '  text-align: center;',
    '}',
    'marquee {',
    '  overflow-x: hidden;',
    '  overflow-y: hidden;',
    '}',
    'nobr {',
    '  white-space: nowrap;',
    '}',
    'wbr {',
    '  display: inline-block;',
    '}',
    'bdi,',
    'bdo,',
    'output,',
    'span,',
    'a,',
    'abbr,',
    'b,',
    'cite,',
    'code,',
    'data,',
    'dfn,',
    'em,',
    'i,',
    'kbd,',
    'mark,',
    'q,',
    's,',
    'samp,',
    'small,',
    'strong,',
    'sub,',
    'sup,',
    'time,',
    'u,',
    'var {',
    '  display: inline;',
    '}',
    'body {',
    '  font-family: "Times New Roman", "PMingLiU", "MingLiU", serif;',
    '  font-size: 16px;',
    '  line-height: normal;',
    '  color: rgb(0, 0, 0);',
    '  background-color: rgb(255, 255, 255);',
    '}'
  ].join('\n');

  /* ================================================================
   * 8. 選擇器解析
   *    AST: {parts: [{combinator, compound}], text}
   *    parts 由左至右；combinator 表示與「前一個」part 的關係：
   *    null (第一個) | ' ' 後代 | '>' 子 | '+' 相鄰兄弟 | '~' 一般兄弟。
   *    compound: {tag, id, classes, attrs, pseudos, pseudoElement}
   *    pseudo: {name, arg, argSelector, nth?}
   *      - :not/:is/:where/:has 的 argSelector 為複合選擇器陣列
   *      - :nth-*(an+b of S) 的 argSelector 為 S 的陣列、nth={a,b}
   *    偽元素記錄在 compound.pseudoElement (如 'before')，
   *    比對時忽略、cascade 時分流到 _pseudoStyles。
   * ================================================================ */

  var PSEUDO_ELEMENTS = {
    'before': true, 'after': true, 'first-line': true, 'first-letter': true,
    'marker': true, 'selection': true, 'placeholder': true, 'backdrop': true,
    'file-selector-button': true, 'grammar-error': true, 'spelling-error': true,
    'target-text': true, 'view-transition': true, 'highlight': true,
    'details-content': true, 'picker-icon': true
  };

  var LEGACY_PSEUDO_ELEMENTS = {
    'before': true, 'after': true, 'first-line': true, 'first-letter': true
  };

  var PSEUDO_CLASSES = {
    'first-child': true, 'last-child': true, 'only-child': true,
    'nth-child': true, 'nth-last-child': true,
    'first-of-type': true, 'last-of-type': true, 'only-of-type': true,
    'nth-of-type': true, 'nth-last-of-type': true,
    'empty': true, 'root': true, 'scope': true,
    'link': true, 'visited': true, 'any-link': true, 'local-link': true,
    'hover': true, 'active': true, 'focus': true, 'focus-visible': true,
    'focus-within': true, 'target': true, 'target-within': true,
    'checked': true, 'disabled': true, 'enabled': true,
    'required': true, 'optional': true, 'read-only': true, 'read-write': true,
    'placeholder-shown': true, 'default': true, 'indeterminate': true,
    'valid': true, 'invalid': true, 'user-valid': true, 'user-invalid': true,
    'in-range': true, 'out-of-range': true, 'blank': true, 'autofill': true,
    'not': true, 'is': true, 'where': true, 'has': true, 'matches': true,
    'dir': true, 'lang': true, 'defined': true, 'host': true,
    'host-context': true, 'open': true, 'closed': true, 'modal': true,
    'fullscreen': true, 'picture-in-picture': true, 'paused': true,
    'playing': true, 'seeking': true, 'buffering': true, 'stalled': true,
    'muted': true, 'locked': true, 'current': true, 'past': true, 'future': true
  };

  var FUNCTIONAL_PSEUDOS = {
    'nth-child': true, 'nth-last-child': true, 'nth-of-type': true,
    'nth-last-of-type': true, 'not': true, 'is': true, 'where': true,
    'has': true, 'matches': true, 'dir': true, 'lang': true,
    'host': true, 'host-context': true
  };

  function selectorError(message, text) {
    var err = new Error('選擇器語法錯誤：' + message + (text ? '（' + text + '）' : ''));
    err.name = 'SelectorSyntaxError';
    return err;
  }

  /* 解析 an+b 微語法：odd/even/n/-n+3/2n+1/+3/-2n-1/3。
   * 回傳 {a, b} 或 null。 */
  function parseNth(expr) {
    var s = lower(expr).replace(/\s+/g, '');
    if (s === 'odd') return { a: 2, b: 1 };
    if (s === 'even') return { a: 2, b: 0 };
    if (/^[+-]?\d+$/.test(s)) return { a: 0, b: parseInt(s, 10) };
    var m = /^([+-]?\d*)n([+-]\d+)?$/.exec(s);
    if (!m) return null;
    var aText = m[1];
    var a;
    if (aText === '' || aText === '+') a = 1;
    else if (aText === '-') a = -1;
    else a = parseInt(aText, 10);
    var b = m[2] ? parseInt(m[2], 10) : 0;
    return { a: a, b: b };
  }

  function nthMatches(nth, index) {
    /* index 為 1-based */
    if (!nth) return false;
    if (nth.a === 0) return index === nth.b;
    var diff = index - nth.b;
    if (diff % nth.a !== 0) return false;
    return diff / nth.a >= 0;
  }

  function nthToCss(nth) {
    if (!nth) return 'n';
    if (nth.a === 0) return String(nth.b);
    var aPart;
    if (nth.a === 1) aPart = 'n';
    else if (nth.a === -1) aPart = '-n';
    else aPart = nth.a + 'n';
    if (nth.b === 0) return aPart;
    return aPart + (nth.b > 0 ? '+' + nth.b : String(nth.b));
  }

  /* 選擇器解析器 (字元游標)。forgiving 模式供 :is/:where 內部使用：
   * 清單中個別壞選擇器被跳過而非整體失敗。 */
  function createSelectorParser(source) {
    var s = String(source);
    var pos = 0;

    function peek() { return pos < s.length ? s[pos] : ''; }
    function eof() { return pos >= s.length; }

    function skipWhitespace() {
      var saw = false;
      while (pos < s.length && isWhitespace(s[pos])) {
        pos++;
        saw = true;
      }
      /* 註解視為空白 */
      if (s[pos] === '/' && s[pos + 1] === '*') {
        var close = s.indexOf('*/', pos + 2);
        pos = close === -1 ? s.length : close + 2;
        skipWhitespace();
        return true;
      }
      return saw;
    }

    function readIdentRequired(what) {
      var start = pos;
      if (s[pos] === '-') pos++;
      var consumed = false;
      while (pos < s.length) {
        var ch = s[pos];
        if (ch === '\\' && pos + 1 < s.length) {
          pos += 2;
          consumed = true;
          continue;
        }
        if (isIdentChar(ch)) {
          pos++;
          consumed = true;
          continue;
        }
        break;
      }
      if (!consumed) throw selectorError('預期' + what, s);
      return unescapeCss(s.slice(start, pos));
    }

    function readStringRequired() {
      var quote = s[pos];
      if (quote !== '"' && quote !== "'") {
        throw selectorError('預期字串', s);
      }
      var end = scanString(s, pos);
      var raw = s.slice(pos, end);
      pos = end;
      return unquote(raw);
    }

    /* 讀取平衡括號內的原始文字 (不含外層括號)，游標停在 ')' 之後。 */
    function readParenthesized() {
      if (peek() !== '(') throw selectorError('預期 (', s);
      var end = scanParens(s, pos);
      if (end > s.length || s[end - 1] !== ')') {
        throw selectorError('括號未閉合', s);
      }
      var inner = s.slice(pos + 1, end - 1);
      pos = end;
      return inner;
    }

    function parseAttribute(compound) {
      pos++; /* 吃掉 [ */
      skipWhitespace();
      /* 命名空間前綴 ns|attr 或 *|attr：忽略命名空間，只取屬性名 */
      var name = null;
      if (peek() === '*') {
        pos++;
        if (peek() === '|') pos++;
        name = readIdentRequired('屬性名稱');
      } else {
        name = readIdentRequired('屬性名稱');
        if (peek() === '|' && s[pos + 1] !== '=') {
          pos++;
          name = readIdentRequired('屬性名稱');
        }
      }
      skipWhitespace();
      if (peek() === ']') {
        pos++;
        compound.attrs.push({ name: name.toLowerCase(), op: null, value: null, flag: null });
        return;
      }
      var op = '';
      var ch = peek();
      if (ch === '=') {
        op = '=';
        pos++;
      } else if ('~|^$*'.indexOf(ch) !== -1 && s[pos + 1] === '=') {
        op = ch + '=';
        pos += 2;
      } else {
        throw selectorError('屬性選擇器運算子不合法', s);
      }
      skipWhitespace();
      var value;
      if (peek() === '"' || peek() === "'") {
        value = readStringRequired();
      } else {
        value = readIdentRequired('屬性值');
      }
      skipWhitespace();
      var flag = null;
      if (peek() !== ']') {
        var flagText = readIdentRequired('屬性旗標 i/s').toLowerCase();
        if (flagText !== 'i' && flagText !== 's') {
          throw selectorError('屬性旗標只能是 i 或 s', s);
        }
        flag = flagText;
        skipWhitespace();
      }
      if (peek() !== ']') throw selectorError('預期 ]', s);
      pos++;
      compound.attrs.push({ name: name.toLowerCase(), op: op, value: value, flag: flag });
    }

    function parsePseudo(compound) {
      var isElement = false;
      pos++; /* 吃掉第一個 : */
      if (peek() === ':') {
        isElement = true;
        pos++;
      }
      var name = readIdentRequired('偽類名稱').toLowerCase();
      var arg = null;
      if (peek() === '(') {
        arg = readParenthesized();
      }

      if (isElement || LEGACY_PSEUDO_ELEMENTS[name]) {
        if (!isElement && !LEGACY_PSEUDO_ELEMENTS[name]) {
          throw selectorError('未知偽元素 :' + name, s);
        }
        compound.pseudoElement = name;
        compound.pseudos.push({
          name: '::' + name,
          arg: arg,
          argSelector: null,
          pseudoElement: true
        });
        return;
      }

      var vendor = name.charAt(0) === '-';
      if (!PSEUDO_CLASSES[name] && !vendor) {
        throw selectorError('未知偽類 :' + name, s);
      }
      if (FUNCTIONAL_PSEUDOS[name] && arg === null) {
        throw selectorError('偽類 :' + name + ' 需要引數', s);
      }

      var pseudo = { name: name, arg: arg, argSelector: null };

      if (name.indexOf('nth-') === 0) {
        /* an+b [of selector-list] */
        var ofIndex = findNthOfKeyword(arg);
        var nthText = ofIndex === -1 ? arg : arg.slice(0, ofIndex);
        var nth = parseNth(nthText);
        if (!nth) throw selectorError('nth 引數不合法：' + arg, s);
        pseudo.nth = nth;
        if (ofIndex !== -1) {
          pseudo.argSelector = parseSelectorList(arg.slice(ofIndex + 2));
        }
      } else if (name === 'not' || name === 'is' || name === 'where' ||
                 name === 'matches') {
        var forgiving = name === 'is' || name === 'where' || name === 'matches';
        pseudo.argSelector = parseSelectorList(arg, { forgiving: forgiving });
        if (!pseudo.argSelector.length) {
          throw selectorError(':' + name + '() 內沒有有效選擇器', s);
        }
      } else if (name === 'has') {
        pseudo.argSelector = parseSelectorList(arg, { relative: true });
        if (!pseudo.argSelector.length) {
          throw selectorError(':has() 內沒有有效選擇器', s);
        }
      } else if (name === 'host' || name === 'host-context') {
        if (arg !== null && trim(arg)) {
          pseudo.argSelector = parseSelectorList(arg);
        }
      } else if (name === 'dir' || name === 'lang') {
        pseudo.arg = lower(arg);
        if (!pseudo.arg) throw selectorError(':' + name + '() 需要引數', s);
      }
      compound.pseudos.push(pseudo);
    }

    function findNthOfKeyword(arg) {
      /* 找頂層的 ' of ' 關鍵字 (括號外) */
      var depth = 0;
      for (var i = 0; i < arg.length; i++) {
        var ch = arg[i];
        if (ch === '(') depth++;
        else if (ch === ')') depth--;
        else if (depth === 0 && isWhitespace(ch)) {
          var rest = arg.slice(i).replace(/^\s+/, '');
          if (/^of(\s|\(|$)/i.test(rest)) {
            return arg.length - rest.length;
          }
        }
      }
      return -1;
    }

    function parseCompound() {
      var compound = {
        tag: null,
        id: null,
        classes: [],
        attrs: [],
        pseudos: [],
        pseudoElement: null
      };
      var consumed = false;
      var ch = peek();
      if (ch === '*') {
        pos++;
        /* *|tag 命名空間寫法 */
        if (peek() === '|' && s[pos + 1] !== '=') {
          pos++;
          if (peek() === '*') {
            pos++;
            compound.tag = '*';
          } else {
            compound.tag = readIdentRequired('元素名稱').toLowerCase();
          }
        } else {
          compound.tag = '*';
        }
        consumed = true;
      } else if (isIdentStart(ch) || ch === '-') {
        var tag = readIdentRequired('元素名稱');
        if (peek() === '|' && s[pos + 1] !== '=') {
          pos++;
          if (peek() === '*') {
            pos++;
            compound.tag = '*';
          } else {
            compound.tag = readIdentRequired('元素名稱').toLowerCase();
          }
        } else {
          compound.tag = tag.toLowerCase();
        }
        consumed = true;
      }
      for (;;) {
        ch = peek();
        if (ch === '#') {
          pos++;
          compound.id = readIdentRequired('id');
          consumed = true;
        } else if (ch === '.') {
          pos++;
          compound.classes.push(readIdentRequired('class 名稱'));
          consumed = true;
        } else if (ch === '[') {
          parseAttribute(compound);
          consumed = true;
        } else if (ch === ':') {
          parsePseudo(compound);
          consumed = true;
        } else {
          break;
        }
      }
      if (!consumed) {
        throw selectorError('預期選擇器，遇到「' + (ch || '結尾') + '」', s);
      }
      return compound;
    }

    /* 解析單一複合選擇器，停在 ','、')' 或結尾。
     * relative=true 時允許開頭組合子 (:has 用)。 */
    function parseComplex(options) {
      var opts = options || {};
      var parts = [];
      skipWhitespace();
      var leadingCombinator = null;
      if (opts.relative && '>+~'.indexOf(peek()) !== -1) {
        leadingCombinator = peek();
        pos++;
        skipWhitespace();
      }
      var compound = parseCompound();
      parts.push({ combinator: leadingCombinator, compound: compound });
      for (;;) {
        var sawSpace = skipWhitespace();
        var ch = peek();
        if (eof() || ch === ',' || ch === ')') break;
        var combinator;
        if (ch === '>' || ch === '+' || ch === '~') {
          combinator = ch;
          pos++;
          skipWhitespace();
        } else if (sawSpace) {
          combinator = ' ';
        } else {
          throw selectorError('未預期的字元「' + ch + '」', s);
        }
        if (eof() || peek() === ',' || peek() === ')') {
          throw selectorError('組合子之後缺少選擇器', s);
        }
        parts.push({ combinator: combinator, compound: parseCompound() });
      }
      return { parts: parts, text: null };
    }

    function parseList(options) {
      var opts = options || {};
      var list = [];
      skipWhitespace();
      if (eof()) return list;
      for (;;) {
        var startPos = pos;
        try {
          var complex = parseComplex(opts);
          complex.text = trim(s.slice(startPos, pos));
          list.push(complex);
        } catch (err) {
          if (!opts.forgiving) throw err;
          /* forgiving：跳到下一個頂層逗號繼續 */
          var depth = 0;
          while (!eof()) {
            var ch = peek();
            if (ch === '(' || ch === '[') depth++;
            else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
            else if (ch === ',' && depth === 0) break;
            pos++;
          }
        }
        skipWhitespace();
        if (peek() === ',') {
          pos++;
          skipWhitespace();
          if (eof()) throw selectorError('逗號之後缺少選擇器', s);
          continue;
        }
        break;
      }
      return list;
    }

    return {
      parseComplex: parseComplex,
      parseList: parseList,
      rest: function () { return s.slice(pos); },
      atEnd: function () {
        skipWhitespace();
        return eof();
      }
    };
  }

  /* parseSelector(str) -> 單一複合選擇器 AST (含逗號時取第一個，
   * 完整清單請用 parseSelectorList)。語法錯誤時 throw。 */
  function parseSelector(str) {
    if (isPlainObject(str) && Array.isArray(str.parts)) return str;
    var text = trim(str);
    if (!text) throw selectorError('空選擇器', str);
    var parser = createSelectorParser(text);
    var list = parser.parseList({});
    if (!list.length) throw selectorError('空選擇器', str);
    var first = list[0];
    if (list.length > 1) first.list = list;
    return first;
  }

  /* parseSelectorList(str, opts?) -> 複合選擇器 AST 陣列。 */
  function parseSelectorList(str, options) {
    if (Array.isArray(str)) return str;
    var text = trim(str);
    if (!text) return [];
    var parser = createSelectorParser(text);
    var list = parser.parseList(options || {});
    if (!parser.atEnd()) {
      throw selectorError('選擇器尾端有多餘字元', str);
    }
    return list;
  }

  /* ---------------- specificity ---------------- */

  function compoundSpecificity(compound) {
    var a = compound.id ? 1 : 0;
    var b = compound.classes.length + compound.attrs.length;
    var c = 0;
    if (compound.tag && compound.tag !== '*') c++;
    if (compound.pseudoElement) c++;
    compound.pseudos.forEach(function (pseudo) {
      if (pseudo.pseudoElement) return; /* 已計入 pseudoElement */
      if (pseudo.name === 'where') return;
      if ((pseudo.name === 'not' || pseudo.name === 'is' ||
           pseudo.name === 'has' || pseudo.name === 'matches' ||
           pseudo.name === 'host' || pseudo.name === 'host-context') &&
          pseudo.argSelector && pseudo.argSelector.length) {
        var best = [0, 0, 0];
        pseudo.argSelector.forEach(function (sel) {
          var spec = specificity(sel);
          if (compareSpecificity(spec, best) > 0) best = spec;
        });
        a += best[0];
        b += best[1];
        c += best[2];
        if (pseudo.name === 'host' || pseudo.name === 'host-context') b++;
        return;
      }
      b++;
      if (pseudo.argSelector && pseudo.argSelector.length &&
          pseudo.name.indexOf('nth-') === 0) {
        var bestNth = [0, 0, 0];
        pseudo.argSelector.forEach(function (sel) {
          var spec = specificity(sel);
          if (compareSpecificity(spec, bestNth) > 0) bestNth = spec;
        });
        a += bestNth[0];
        b += bestNth[1];
        c += bestNth[2];
      }
    });
    return [a, b, c];
  }

  /* specificity(parsedSelector) -> [a, b, c]
   * a=id 數、b=class/屬性/偽類數、c=元素/偽元素數。 */
  function specificity(sel) {
    var parsed = typeof sel === 'string' ? parseSelector(sel) : sel;
    if (parsed && parsed._specificity) return parsed._specificity;
    var total = [0, 0, 0];
    (parsed.parts || []).forEach(function (part) {
      var spec = compoundSpecificity(part.compound);
      total[0] += spec[0];
      total[1] += spec[1];
      total[2] += spec[2];
    });
    if (parsed && typeof parsed === 'object') parsed._specificity = total;
    return total;
  }

  function compareSpecificity(s1, s2) {
    for (var i = 0; i < 3; i++) {
      if (s1[i] !== s2[i]) return s1[i] < s2[i] ? -1 : 1;
    }
    return 0;
  }

  function specificityToString(spec) {
    return '(' + spec[0] + ', ' + spec[1] + ', ' + spec[2] + ')';
  }

  /* ================================================================
   * 9. 選擇器比對與查詢
   *    state = {hover, active, focus, visited, targetId, scope, ...}
   *    hover/active/focus 可為元素、陣列或 Set；visited 為 href 集合。
   * ================================================================ */

  function normalizeState(state) {
    if (state && state._normalized) return state;
    var s = state || {};
    return {
      _normalized: true,
      hover: toSet(s.hover),
      active: toSet(s.active),
      focus: toSet(s.focus),
      visited: toSet(s.visited),
      fullscreen: toSet(s.fullscreen),
      targetId: s.targetId !== undefined ? s.targetId :
        (s.target !== undefined ? s.target : null),
      scope: s.scope || null,
      colorScheme: s.colorScheme || null,
      isVisited: typeof s.isVisited === 'function' ? s.isVisited : null
    };
  }

  function matchAttribute(el, attr) {
    var actual = getAttr(el, attr.name);
    if (actual === null) return false;
    if (!attr.op) return true;
    var expected = attr.value === null ? '' : String(attr.value);
    var a = actual;
    var e = expected;
    if (attr.flag === 'i') {
      a = a.toLowerCase();
      e = e.toLowerCase();
    }
    switch (attr.op) {
      case '=': return a === e;
      case '~=':
        if (!e || /\s/.test(e)) return false;
        return a.split(/\s+/).indexOf(e) !== -1;
      case '|=': return a === e || a.indexOf(e + '-') === 0;
      case '^=': return e !== '' && a.indexOf(e) === 0;
      case '$=': return e !== '' && a.slice(a.length - e.length) === e;
      case '*=': return e !== '' && a.indexOf(e) !== -1;
      default: return false;
    }
  }

  var FORM_TAGS = {
    BUTTON: true, INPUT: true, SELECT: true, TEXTAREA: true,
    OPTGROUP: true, OPTION: true, FIELDSET: true, OUTPUT: true
  };

  function isDisabled(el) {
    var tag = tagNameOf(el);
    if (!FORM_TAGS[tag]) return false;
    if (el.disabled === true || hasAttr(el, 'disabled')) return true;
    /* 祖先 fieldset[disabled] 會停用後代控件 (第一個 legend 內除外，近似略) */
    var cur = parentElement(el);
    while (cur) {
      if (tagNameOf(cur) === 'FIELDSET' && hasAttr(cur, 'disabled')) return true;
      if (tagNameOf(cur) === 'OPTGROUP' && hasAttr(cur, 'disabled')) return true;
      cur = parentElement(cur);
    }
    return false;
  }

  function isChecked(el) {
    var tag = tagNameOf(el);
    if (tag === 'INPUT') {
      var type = lower(getAttr(el, 'type') || 'text');
      if (type !== 'checkbox' && type !== 'radio') return false;
      return el.checked === true || hasAttr(el, 'checked');
    }
    if (tag === 'OPTION') {
      return el.selected === true || hasAttr(el, 'selected');
    }
    return false;
  }

  function hrefOf(el) {
    var tag = tagNameOf(el);
    if (tag !== 'A' && tag !== 'AREA' && tag !== 'LINK') return null;
    return getAttr(el, 'href');
  }

  function siblingIndex(el, ofType, fromEnd, filterSelectors, state) {
    var sibs = elementSiblings(el);
    if (ofType) {
      var tag = tagNameOf(el);
      sibs = sibs.filter(function (sib) { return tagNameOf(sib) === tag; });
    }
    if (filterSelectors && filterSelectors.length) {
      sibs = sibs.filter(function (sib) {
        return filterSelectors.some(function (sel) {
          return matchComplex(sib, sel, state);
        });
      });
    }
    var idx = sibs.indexOf(el);
    if (idx === -1) return -1;
    return fromEnd ? sibs.length - idx : idx + 1;
  }

  function matchPseudo(el, pseudo, state) {
    var name = pseudo.name;
    var tag = tagNameOf(el);
    switch (name) {
      case 'first-child':
        return siblingIndex(el, false, false, null, state) === 1;
      case 'last-child':
        return siblingIndex(el, false, true, null, state) === 1;
      case 'only-child':
        return elementSiblings(el).length === 1;
      case 'first-of-type':
        return siblingIndex(el, true, false, null, state) === 1;
      case 'last-of-type':
        return siblingIndex(el, true, true, null, state) === 1;
      case 'only-of-type': {
        var sameTag = elementSiblings(el).filter(function (sib) {
          return tagNameOf(sib) === tag;
        });
        return sameTag.length === 1;
      }
      case 'nth-child':
        return nthMatches(pseudo.nth,
          siblingIndex(el, false, false, pseudo.argSelector, state));
      case 'nth-last-child':
        return nthMatches(pseudo.nth,
          siblingIndex(el, false, true, pseudo.argSelector, state));
      case 'nth-of-type':
        return nthMatches(pseudo.nth,
          siblingIndex(el, true, false, pseudo.argSelector, state));
      case 'nth-last-of-type':
        return nthMatches(pseudo.nth,
          siblingIndex(el, true, true, pseudo.argSelector, state));
      case 'empty': {
        var kids = childNodesOf(el);
        for (var i = 0; i < kids.length; i++) {
          var kid = kids[i];
          if (kid.nodeType === 1) return false;
          if ((kid.nodeType === 3 || kid.nodeType === 4) &&
              textContentOf(kid).length > 0) return false;
        }
        return true;
      }
      case 'root': {
        var doc = ownerDocumentOf(el);
        if (doc) return documentElementOf(doc) === el;
        return !parentElement(el);
      }
      case 'scope':
        return state.scope ? el === state.scope : !parentElement(el);
      case 'link':
      case 'any-link': {
        var href = hrefOf(el);
        if (href === null) return false;
        if (name === 'any-link') return true;
        return !state.visited.has(href) &&
          !(state.isVisited && state.isVisited(href));
      }
      case 'visited': {
        var vhref = hrefOf(el);
        return vhref !== null && (state.visited.has(vhref) ||
          !!(state.isVisited && state.isVisited(vhref)));
      }
      case 'local-link': {
        var lhref = hrefOf(el);
        return lhref !== null && lhref.charAt(0) === '#';
      }
      case 'hover': return state.hover.has(el);
      case 'active': return state.active.has(el);
      case 'focus':
      case 'focus-visible': return state.focus.has(el);
      case 'focus-within': {
        var found = false;
        state.focus.forEach(function (focused) {
          if (focused === el || isDescendantOf(focused, el)) found = true;
        });
        return found;
      }
      case 'target':
        return state.targetId !== null && idOf(el) === String(state.targetId);
      case 'target-within': {
        if (state.targetId === null) return false;
        var hit = false;
        walkElements(el, function (node) {
          if (idOf(node) === String(state.targetId)) hit = true;
        });
        return hit;
      }
      case 'checked': return isChecked(el);
      case 'disabled': return isDisabled(el);
      case 'enabled':
        return !!FORM_TAGS[tag] && tag !== 'FIELDSET' && !isDisabled(el);
      case 'required':
        return (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') &&
          hasAttr(el, 'required');
      case 'optional':
        return (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') &&
          !hasAttr(el, 'required');
      case 'read-only': {
        if (tag === 'INPUT' || tag === 'TEXTAREA') {
          return hasAttr(el, 'readonly') || el.readOnly === true;
        }
        var editable = lower(getAttr(el, 'contenteditable') || '');
        if (editable === 'true' || editable === 'plaintext-only') return false;
        if (editable === '' && hasAttr(el, 'contenteditable')) return false;
        return true;
      }
      case 'read-write': {
        if (tag === 'INPUT' || tag === 'TEXTAREA') {
          return !hasAttr(el, 'readonly') && el.readOnly !== true && !isDisabled(el);
        }
        var ce = lower(getAttr(el, 'contenteditable') || '');
        return ce === 'true' || ce === '' && hasAttr(el, 'contenteditable') ||
          ce === 'plaintext-only';
      }
      case 'placeholder-shown': {
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false;
        if (!hasAttr(el, 'placeholder')) return false;
        var val = el.value !== undefined && el.value !== null
          ? String(el.value)
          : (getAttr(el, 'value') || textContentOf(el));
        return val === '';
      }
      case 'default': {
        if (tag === 'INPUT') {
          var type = lower(getAttr(el, 'type') || 'text');
          if (type === 'checkbox' || type === 'radio') return hasAttr(el, 'checked');
          if (type === 'submit' || type === 'image') return true;
          return false;
        }
        if (tag === 'OPTION') return hasAttr(el, 'selected');
        if (tag === 'BUTTON') {
          var btype = lower(getAttr(el, 'type') || 'submit');
          return btype === 'submit';
        }
        return false;
      }
      case 'indeterminate':
        return tag === 'INPUT' && el.indeterminate === true;
      case 'valid':
      case 'user-valid':
        return matchValidity(el, true);
      case 'invalid':
      case 'user-invalid':
        return matchValidity(el, false);
      case 'in-range':
      case 'out-of-range': {
        if (tag !== 'INPUT') return false;
        var num = parseFloat(el.value !== undefined ? el.value : getAttr(el, 'value'));
        if (isNaN(num)) return false;
        var min = parseFloat(getAttr(el, 'min'));
        var max = parseFloat(getAttr(el, 'max'));
        var inRange = (isNaN(min) || num >= min) && (isNaN(max) || num <= max);
        return name === 'in-range' ? inRange : !inRange;
      }
      case 'blank': {
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false;
        var bv = el.value !== undefined && el.value !== null
          ? String(el.value) : (getAttr(el, 'value') || '');
        return bv === '';
      }
      case 'not':
        return !pseudo.argSelector.some(function (sel) {
          return matchComplex(el, sel, state);
        });
      case 'is':
      case 'where':
      case 'matches':
        return pseudo.argSelector.some(function (sel) {
          return matchComplex(el, sel, state);
        });
      case 'has':
        return pseudo.argSelector.some(function (sel) {
          return matchHas(el, sel, state);
        });
      case 'dir': {
        var dir = 'ltr';
        var cur = el;
        while (cur) {
          var d = lower(getAttr(cur, 'dir') || '');
          if (d === 'ltr' || d === 'rtl') {
            dir = d;
            break;
          }
          cur = parentElement(cur);
        }
        return dir === pseudo.arg;
      }
      case 'lang': {
        var node = el;
        while (node) {
          var lang = lower(getAttr(node, 'lang') || getAttr(node, 'xml:lang') || '');
          if (lang) {
            return lang === pseudo.arg || lang.indexOf(pseudo.arg + '-') === 0;
          }
          node = parentElement(node);
        }
        return false;
      }
      case 'defined':
        return true;
      case 'host':
      case 'host-context': {
        if (!pseudo.argSelector || !pseudo.argSelector.length) return true;
        return pseudo.argSelector.some(function (sel) {
          return matchComplex(el, sel, state);
        });
      }
      case 'open':
        return (tag === 'DETAILS' || tag === 'DIALOG') && hasAttr(el, 'open');
      case 'closed':
        return (tag === 'DETAILS' || tag === 'DIALOG') && !hasAttr(el, 'open');
      case 'modal':
        return tag === 'DIALOG' && hasAttr(el, 'open');
      case 'fullscreen':
        return state.fullscreen.has(el);
      case 'autofill':
        return el._autofilled === true;
      case 'paused':
      case 'playing':
      case 'seeking':
      case 'buffering':
      case 'stalled':
      case 'muted':
      case 'locked':
        return (tag === 'AUDIO' || tag === 'VIDEO') && el[name] === true;
      default:
        /* 供應商偽類與未實作狀態：一律不命中 (近似) */
        return false;
    }
  }

  /* 簡化表單驗證：required 空值、email/url 型別、pattern、min/max。 */
  function matchValidity(el, wantValid) {
    var tag = tagNameOf(el);
    if (tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA' &&
        tag !== 'FORM' && tag !== 'FIELDSET') {
      return false;
    }
    if (tag === 'FORM' || tag === 'FIELDSET') {
      var anyInvalid = false;
      walkElements(el, function (node) {
        if (node !== el && matchValidity(node, false)) anyInvalid = true;
      });
      return wantValid ? !anyInvalid : anyInvalid;
    }
    if (isDisabled(el)) return false;
    var value = el.value !== undefined && el.value !== null
      ? String(el.value)
      : (getAttr(el, 'value') || (tag === 'TEXTAREA' ? textContentOf(el) : ''));
    var valid = true;
    if (hasAttr(el, 'required') && value === '') valid = false;
    var type = lower(getAttr(el, 'type') || 'text');
    if (valid && value !== '' && type === 'email') {
      valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
    }
    if (valid && value !== '' && type === 'url') {
      valid = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value);
    }
    if (valid && value !== '' && (type === 'number' || type === 'range')) {
      var num = parseFloat(value);
      if (isNaN(num)) valid = false;
      var min = parseFloat(getAttr(el, 'min'));
      var max = parseFloat(getAttr(el, 'max'));
      if (!isNaN(min) && num < min) valid = false;
      if (!isNaN(max) && num > max) valid = false;
    }
    var pattern = getAttr(el, 'pattern');
    if (valid && value !== '' && pattern) {
      try {
        valid = new RegExp('^(?:' + pattern + ')$').test(value);
      } catch (err) {
        valid = true;
      }
    }
    var minLength = parseInt(getAttr(el, 'minlength'), 10);
    if (valid && !isNaN(minLength) && value.length > 0 && value.length < minLength) {
      valid = false;
    }
    var maxLength = parseInt(getAttr(el, 'maxlength'), 10);
    if (valid && !isNaN(maxLength) && value.length > maxLength) valid = false;
    return wantValid ? valid : !valid;
  }

  function matchCompound(el, compound, state) {
    if (!isElement(el)) return false;
    if (compound.tag && compound.tag !== '*' &&
        localNameOf(el) !== compound.tag) {
      return false;
    }
    if (compound.id !== null && idOf(el) !== compound.id) return false;
    if (compound.classes.length) {
      var classes = classListOf(el);
      for (var i = 0; i < compound.classes.length; i++) {
        if (classes.indexOf(compound.classes[i]) === -1) return false;
      }
    }
    for (var a = 0; a < compound.attrs.length; a++) {
      if (!matchAttribute(el, compound.attrs[a])) return false;
    }
    for (var p = 0; p < compound.pseudos.length; p++) {
      var pseudo = compound.pseudos[p];
      if (pseudo.pseudoElement) continue; /* 偽元素不影響元素比對 */
      if (!matchPseudo(el, pseudo, state)) return false;
    }
    return true;
  }

  /* 由右至左比對複合選擇器：先確認最右 compound，再沿組合子往左走。 */
  function matchComplexFrom(el, parts, index, state) {
    if (!matchCompound(el, parts[index].compound, state)) return false;
    if (index === 0) return true;
    var combinator = parts[index].combinator || ' ';
    if (combinator === '>') {
      var parent = parentElement(el);
      return !!parent && matchComplexFrom(parent, parts, index - 1, state);
    }
    if (combinator === ' ') {
      var ancestor = parentElement(el);
      while (ancestor) {
        if (matchComplexFrom(ancestor, parts, index - 1, state)) return true;
        ancestor = parentElement(ancestor);
      }
      return false;
    }
    if (combinator === '+') {
      var prev = previousElementSibling(el);
      return !!prev && matchComplexFrom(prev, parts, index - 1, state);
    }
    if (combinator === '~') {
      var sib = previousElementSibling(el);
      while (sib) {
        if (matchComplexFrom(sib, parts, index - 1, state)) return true;
        sib = previousElementSibling(sib);
      }
      return false;
    }
    return false;
  }

  function matchComplex(el, parsed, state) {
    if (!isElement(el) || !parsed || !parsed.parts || !parsed.parts.length) {
      return false;
    }
    return matchComplexFrom(el, parsed.parts, parsed.parts.length - 1, state);
  }

  /* :has() 相對選擇器：由左至右展開候選集合。
   * 開頭組合子決定起點：'>' 子元素、'+' 下一個兄弟、
   * '~' 後續兄弟、null/' ' 所有後代。 */
  function matchHas(el, parsed, state) {
    var parts = parsed.parts;
    if (!parts.length) return false;
    var firstCombinator = parts[0].combinator;
    var candidates;
    if (firstCombinator === '>') {
      candidates = elementChildren(el);
    } else if (firstCombinator === '+') {
      var next = nextElementSibling(el);
      candidates = next ? [next] : [];
    } else if (firstCombinator === '~') {
      candidates = [];
      var sib = nextElementSibling(el);
      while (sib) {
        candidates.push(sib);
        sib = nextElementSibling(sib);
      }
    } else {
      candidates = allElements(el).filter(function (node) { return node !== el; });
    }
    var current = candidates.filter(function (node) {
      return matchCompound(node, parts[0].compound, state);
    });
    for (var i = 1; i < parts.length; i++) {
      var combinator = parts[i].combinator || ' ';
      var nextSet = [];
      var seen = new Set();
      current.forEach(function (node) {
        var pool = [];
        if (combinator === '>') pool = elementChildren(node);
        else if (combinator === '+') {
          var n = nextElementSibling(node);
          pool = n ? [n] : [];
        } else if (combinator === '~') {
          var s2 = nextElementSibling(node);
          while (s2) {
            pool.push(s2);
            s2 = nextElementSibling(s2);
          }
        } else {
          pool = allElements(node).filter(function (d) { return d !== node; });
        }
        pool.forEach(function (candidate) {
          if (!seen.has(candidate) &&
              matchCompound(candidate, parts[i].compound, state)) {
            seen.add(candidate);
            nextSet.push(candidate);
          }
        });
      });
      current = nextSet;
      if (!current.length) return false;
    }
    return current.length > 0;
  }

  /* matchesSelector(el, selOrStr, state?) -> bool。
   * selOrStr 可為字串 (含逗號清單)、單一 AST 或 AST 陣列。
   * 無效選擇器字串回 false (不 throw，方便引擎內部使用)。 */
  function matchesSelector(el, selOrStr, state) {
    if (!isElement(el)) return false;
    var normalized = normalizeState(state);
    var list;
    if (typeof selOrStr === 'string') {
      try {
        list = parseSelectorList(selOrStr);
      } catch (err) {
        return false;
      }
    } else if (Array.isArray(selOrStr)) {
      list = selOrStr;
    } else if (selOrStr && selOrStr.parts) {
      list = selOrStr.list || [selOrStr];
    } else {
      return false;
    }
    return list.some(function (sel) {
      return matchComplex(el, sel, normalized);
    });
  }

  /* queryAll(root, selStr, state?) -> 文件順序的元素陣列。
   * root 為文件時含 <html>；root 為元素時只回後代 (比照
   * querySelectorAll)，但選擇器仍可在 root 之外找祖先。
   * 無效選擇器回空陣列。 */
  function queryAll(root, selStr, state) {
    if (!root) return [];
    var normalized = normalizeState(state);
    if (!normalized.scope && isElement(root)) normalized.scope = root;
    var list;
    if (typeof selStr === 'string') {
      try {
        list = parseSelectorList(selStr);
      } catch (err) {
        return [];
      }
    } else if (Array.isArray(selStr)) {
      list = selStr;
    } else if (selStr && selStr.parts) {
      list = selStr.list || [selStr];
    } else {
      return [];
    }
    var out = [];
    walkElements(root, function (el) {
      if (el === root && isElement(root)) return;
      var matched = list.some(function (sel) {
        return matchComplex(el, sel, normalized);
      });
      if (matched) out.push(el);
    });
    return out;
  }

  function query(root, selStr, state) {
    var results = queryAll(root, selStr, state);
    return results.length ? results[0] : null;
  }

  function closest(el, selStr, state) {
    var normalized = normalizeState(state);
    var cur = el;
    while (isElement(cur)) {
      if (matchesSelector(cur, selStr, normalized)) return cur;
      cur = parentElement(cur);
    }
    return null;
  }

  function getElementById(root, id) {
    var found = null;
    walkElements(root, function (el) {
      if (idOf(el) === id) {
        found = el;
        return false;
      }
      return undefined;
    });
    return found;
  }

  function getElementsByClassName(root, className) {
    var wanted = String(className).split(/\s+/).filter(Boolean);
    var out = [];
    walkElements(root, function (el) {
      if (el === root && isElement(root)) return;
      var classes = classListOf(el);
      var ok = wanted.every(function (c) { return classes.indexOf(c) !== -1; });
      if (ok) out.push(el);
    });
    return out;
  }

  function getElementsByTagName(root, tagName) {
    var wanted = String(tagName).toLowerCase();
    var out = [];
    walkElements(root, function (el) {
      if (el === root && isElement(root)) return;
      if (wanted === '*' || localNameOf(el) === wanted) out.push(el);
    });
    return out;
  }

  /* ---------------- 選擇器序列化 ---------------- */

  function compoundToCss(compound) {
    var out = '';
    if (compound.tag) out += compound.tag;
    if (compound.id) out += '#' + escapeIdent(compound.id);
    compound.classes.forEach(function (cls) {
      out += '.' + escapeIdent(cls);
    });
    compound.attrs.forEach(function (attr) {
      out += '[' + attr.name;
      if (attr.op) {
        out += attr.op + quoteCssString(attr.value);
        if (attr.flag) out += ' ' + attr.flag;
      }
      out += ']';
    });
    compound.pseudos.forEach(function (pseudo) {
      if (pseudo.pseudoElement) {
        out += pseudo.name;
        if (pseudo.arg) out += '(' + pseudo.arg + ')';
        return;
      }
      out += ':' + pseudo.name;
      if (pseudo.nth) {
        out += '(' + nthToCss(pseudo.nth);
        if (pseudo.argSelector && pseudo.argSelector.length) {
          out += ' of ' + pseudo.argSelector.map(selectorToCss).join(', ');
        }
        out += ')';
      } else if (pseudo.argSelector && pseudo.argSelector.length) {
        out += '(' + pseudo.argSelector.map(selectorToCss).join(', ') + ')';
      } else if (pseudo.arg !== null && pseudo.arg !== undefined) {
        out += '(' + pseudo.arg + ')';
      }
    });
    return out || '*';
  }

  function selectorToCss(sel) {
    if (typeof sel === 'string') return sel;
    if (Array.isArray(sel)) return sel.map(selectorToCss).join(', ');
    if (!sel || !sel.parts) return '';
    var out = '';
    sel.parts.forEach(function (part, index) {
      if (index === 0) {
        if (part.combinator && part.combinator !== ' ') {
          out += part.combinator + ' ';
        }
      } else if (part.combinator === ' ') {
        out += ' ';
      } else {
        out += ' ' + part.combinator + ' ';
      }
      out += compoundToCss(part.compound);
    });
    return out;
  }

  /* ================================================================
   * 10. Media query 解析與比對
   *     env = {width, height, mediaType, colorScheme, reducedMotion,
   *            hover, pointer, resolution, displayMode}
   * ================================================================ */

  function normalizeMediaEnv(env) {
    var e = env || {};
    var width = typeof e.width === 'number' ? e.width :
      (typeof e.viewportWidth === 'number' ? e.viewportWidth : 1024);
    var height = typeof e.height === 'number' ? e.height :
      (typeof e.viewportHeight === 'number' ? e.viewportHeight : 768);
    return {
      width: width,
      height: height,
      mediaType: lower(e.mediaType || e.type || 'screen'),
      colorScheme: lower(e.colorScheme || 'light'),
      reducedMotion: !!e.reducedMotion,
      hover: e.hover === undefined ? true : !!e.hover,
      pointer: lower(e.pointer || 'fine'),
      resolution: typeof e.resolution === 'number' ? e.resolution : 1,
      displayMode: lower(e.displayMode || 'browser'),
      forcedColors: !!e.forcedColors,
      color: typeof e.color === 'number' ? e.color : 8,
      monochrome: typeof e.monochrome === 'number' ? e.monochrome : 0
    };
  }

  /* 解析單一 media feature 括號內容，支援：
   * (min-width: 600px)、(orientation: portrait)、(hover)、
   * 範圍語法 (width >= 600px)、(400px <= width <= 800px)。 */
  function parseMediaFeature(text) {
    var inner = trim(text);
    var rangeMatch = /^(.+?)\s*(<=|>=|<|>)\s*([a-z-]+)\s*(<=|>=|<|>)\s*(.+)$/i.exec(inner);
    if (rangeMatch && /^[a-z-]+$/i.test(rangeMatch[3])) {
      return {
        name: rangeMatch[3].toLowerCase(),
        value: null,
        range: {
          lower: trim(rangeMatch[1]),
          lowerOp: rangeMatch[2],
          upper: trim(rangeMatch[5]),
          upperOp: rangeMatch[4]
        }
      };
    }
    var singleRange = /^([a-z-]+)\s*(<=|>=|<|>|=)\s*(.+)$/i.exec(inner);
    if (singleRange) {
      return {
        name: singleRange[1].toLowerCase(),
        value: trim(singleRange[3]),
        op: singleRange[2]
      };
    }
    var colon = indexOfTopLevel(inner, ':');
    if (colon !== -1) {
      return {
        name: lower(inner.slice(0, colon)),
        value: trim(inner.slice(colon + 1))
      };
    }
    return { name: lower(inner), value: null };
  }

  /* parseMediaQueryList(str) -> {queries, text}
   * query = {modifier: null|'not'|'only', type, features, connectors, text}
   * connectors[i] 為 features[i] 與前一項的連接詞 'and'|'or'。 */
  function parseMediaQueryList(str) {
    if (isPlainObject(str) && Array.isArray(str.queries)) return str;
    var text = trim(str);
    if (!text) {
      return { queries: [{ modifier: null, type: 'all', features: [], connectors: [], text: '' }], text: text };
    }
    var queryTexts = splitTopLevel(text, ',');
    var queries = queryTexts.map(function (queryText) {
      var rest = trim(queryText);
      var query = {
        modifier: null,
        type: null,
        features: [],
        connectors: [],
        text: rest
      };
      var modifierMatch = /^(not|only)\b\s*/i.exec(rest);
      if (modifierMatch) {
        query.modifier = modifierMatch[1].toLowerCase();
        rest = rest.slice(modifierMatch[0].length);
      }
      /* 媒體類型 (screen/print/all/...) 若開頭不是括號 */
      if (rest && rest[0] !== '(') {
        var typeMatch = /^[a-zA-Z-]+/.exec(rest);
        if (typeMatch) {
          query.type = typeMatch[0].toLowerCase();
          rest = trim(rest.slice(typeMatch[0].length));
        }
      }
      var pendingConnector = 'and';
      while (rest) {
        var connMatch = /^(and|or)\b\s*/i.exec(rest);
        if (connMatch) {
          pendingConnector = connMatch[1].toLowerCase();
          rest = rest.slice(connMatch[0].length);
          continue;
        }
        if (rest[0] === '(') {
          var end = scanParens(rest, 0);
          var inner = rest.slice(1, end - 1);
          /* 巢狀條件 ((a) or (b))：攤平並標記 connector 近似 */
          if (trim(inner)[0] === '(') {
            var nested = parseMediaQueryList(inner);
            nested.queries.forEach(function (nq) {
              nq.features.forEach(function (feature, idx) {
                query.features.push(feature);
                query.connectors.push(idx === 0 ? pendingConnector : (nq.connectors[idx] || 'and'));
              });
            });
          } else if (/^(not|only)\b/i.test(trim(inner))) {
            var negated = parseMediaQueryList(inner);
            negated.queries.forEach(function (nq) {
              nq.features.forEach(function (feature) {
                feature.negated = nq.modifier === 'not';
                query.features.push(feature);
                query.connectors.push(pendingConnector);
              });
            });
          } else {
            query.features.push(parseMediaFeature(inner));
            query.connectors.push(pendingConnector);
          }
          pendingConnector = 'and';
          rest = trim(rest.slice(end));
          continue;
        }
        /* 無法辨識的片段：標記為未知 feature 使其不命中 */
        query.features.push({ name: '__invalid__', value: rest });
        query.connectors.push(pendingConnector);
        break;
      }
      if (!query.type) query.type = 'all';
      return query;
    });
    return { queries: queries, text: text };
  }

  function mediaLength(value, env) {
    return parseLength(value, {
      fontSize: 16,
      rootFontSize: 16,
      viewportW: env.width,
      viewportH: env.height,
      percentBase: null
    });
  }

  function compareRange(actual, op, expected) {
    switch (op) {
      case '<': return actual < expected;
      case '<=': return actual <= expected;
      case '>': return actual > expected;
      case '>=': return actual >= expected;
      case '=': return actual === expected;
      default: return false;
    }
  }

  function matchMediaFeature(feature, env) {
    var name = feature.name;
    var value = feature.value === null ? null : lower(feature.value);
    var result;

    function lengthFeature(actual) {
      if (feature.range) {
        var lo = mediaLength(feature.range.lower, env);
        var hi = mediaLength(feature.range.upper, env);
        if (lo === null || hi === null) return false;
        /* 400px <= width <= 800px：lowerOp 是值對 feature 的關係，
         * 換算成 feature 對值的反向關係。 */
        var flip = { '<': '>', '<=': '>=', '>': '<', '>=': '<=' };
        return compareRange(actual, flip[feature.range.lowerOp], lo) &&
          compareRange(actual, feature.range.upperOp, hi);
      }
      if (feature.op) {
        var expected = mediaLength(feature.value, env);
        return expected !== null && compareRange(actual, feature.op, expected);
      }
      if (value === null) return actual !== 0;
      var target = mediaLength(feature.value, env);
      if (target === null) return false;
      if (name.indexOf('min-') === 0) return actual >= target;
      if (name.indexOf('max-') === 0) return actual <= target;
      return actual === target;
    }

    function ratioFeature(actualRatio) {
      if (value === null) return actualRatio !== 0;
      var parts = value.split('/');
      var target;
      if (parts.length === 2) {
        var denom = parseFloat(parts[1]);
        target = denom === 0 ? null : parseFloat(parts[0]) / denom;
      } else {
        target = parseFloat(value);
      }
      if (target === null || isNaN(target)) return false;
      if (name.indexOf('min-') === 0) return actualRatio >= target;
      if (name.indexOf('max-') === 0) return actualRatio <= target;
      return Math.abs(actualRatio - target) < 0.001;
    }

    switch (name) {
      case 'width': case 'min-width': case 'max-width':
      case 'device-width': case 'min-device-width': case 'max-device-width':
        result = lengthFeature(env.width);
        break;
      case 'height': case 'min-height': case 'max-height':
      case 'device-height': case 'min-device-height': case 'max-device-height':
        result = lengthFeature(env.height);
        break;
      case 'aspect-ratio': case 'min-aspect-ratio': case 'max-aspect-ratio':
      case 'device-aspect-ratio':
      case 'min-device-aspect-ratio': case 'max-device-aspect-ratio':
        result = ratioFeature(env.height === 0 ? 0 : env.width / env.height);
        break;
      case 'orientation':
        if (value === 'portrait') result = env.height >= env.width;
        else if (value === 'landscape') result = env.width > env.height;
        else result = false;
        break;
      case 'prefers-color-scheme':
        result = value === env.colorScheme;
        break;
      case 'prefers-reduced-motion':
        result = value === 'reduce' ? env.reducedMotion :
          value === 'no-preference' ? !env.reducedMotion : false;
        break;
      case 'prefers-contrast':
        result = value === 'no-preference';
        break;
      case 'prefers-reduced-transparency':
      case 'prefers-reduced-data':
        result = value === 'no-preference';
        break;
      case 'forced-colors':
        result = value === 'active' ? env.forcedColors : !env.forcedColors;
        break;
      case 'hover':
      case 'any-hover':
        if (value === null) result = env.hover;
        else result = value === 'hover' ? env.hover : value === 'none' ? !env.hover : false;
        break;
      case 'pointer':
      case 'any-pointer':
        if (value === null) result = env.pointer !== 'none';
        else result = value === env.pointer;
        break;
      case 'resolution': case 'min-resolution': case 'max-resolution': {
        if (value === null) {
          result = env.resolution !== 0;
          break;
        }
        var res = parseResolution(value);
        if (res === null) {
          result = false;
        } else if (name.indexOf('min-') === 0) {
          result = env.resolution >= res;
        } else if (name.indexOf('max-') === 0) {
          result = env.resolution <= res;
        } else {
          result = Math.abs(env.resolution - res) < 0.001;
        }
        break;
      }
      case 'color': case 'min-color': case 'max-color': {
        var colorBits = value === null ? null : parseFloat(value);
        if (value === null) result = env.color !== 0;
        else if (isNaN(colorBits)) result = false;
        else if (name.indexOf('min-') === 0) result = env.color >= colorBits;
        else if (name.indexOf('max-') === 0) result = env.color <= colorBits;
        else result = env.color === colorBits;
        break;
      }
      case 'monochrome': case 'min-monochrome': case 'max-monochrome': {
        var mono = value === null ? null : parseFloat(value);
        if (value === null) result = env.monochrome !== 0;
        else if (isNaN(mono)) result = false;
        else if (name.indexOf('min-') === 0) result = env.monochrome >= mono;
        else if (name.indexOf('max-') === 0) result = env.monochrome <= mono;
        else result = env.monochrome === mono;
        break;
      }
      case 'display-mode':
        result = value === env.displayMode;
        break;
      case 'grid':
        result = value === '0' || value === null;
        break;
      case 'update':
        result = value === 'fast';
        break;
      case 'overflow-block':
        result = value === 'scroll' || value === 'optional-paged';
        break;
      case 'overflow-inline':
        result = value === 'scroll';
        break;
      case 'scripting':
        result = value === 'enabled';
        break;
      case 'dynamic-range':
        result = value === 'standard';
        break;
      case 'inverted-colors':
        result = value === 'none';
        break;
      default:
        result = false;
    }
    return feature.negated ? !result : result;
  }

  function matchSingleMediaQuery(query, env) {
    var typeMatches = query.type === 'all' || query.type === env.mediaType;
    var result = typeMatches;
    /* features 以 and/or 串接：or 分隔成多個 and 群組，任一群組成立即可。
     * 媒體類型先與第一個群組 and。 */
    if (query.features.length) {
      var groups = [[]];
      query.features.forEach(function (feature, idx) {
        if (idx > 0 && query.connectors[idx] === 'or') groups.push([]);
        groups[groups.length - 1].push(feature);
      });
      var anyGroup = groups.some(function (group, groupIndex) {
        var groupOk = group.every(function (feature) {
          return matchMediaFeature(feature, env);
        });
        if (groupIndex === 0) return typeMatches && groupOk;
        return groupOk;
      });
      result = anyGroup;
    }
    if (query.modifier === 'not') return !result;
    return result;
  }

  /* matchMedia(queryStrOrAst, env) -> bool。逗號清單任一命中即 true。 */
  function matchMedia(query, env) {
    var normalizedEnv = normalizeMediaEnv(env);
    if (query === null || query === undefined || query === '') return true;
    var ast = typeof query === 'string' ? parseMediaQueryList(query) : query;
    if (!ast.queries || !ast.queries.length) return true;
    return ast.queries.some(function (q) {
      return matchSingleMediaQuery(q, normalizedEnv);
    });
  }

  /* 合併巢狀 @media：外層與內層 query 交叉組合 (and)。 */
  function combineMedia(outer, inner) {
    if (!outer) return inner;
    if (!inner) return outer;
    var queries = [];
    outer.queries.forEach(function (oq) {
      inner.queries.forEach(function (iq) {
        var type = 'all';
        if (oq.type !== 'all' && iq.type !== 'all' && oq.type !== iq.type) {
          type = '__never__';
        } else {
          type = oq.type !== 'all' ? oq.type : iq.type;
        }
        var features = oq.features.concat(iq.features);
        var connectors = oq.connectors.concat(iq.connectors);
        /* not 修飾的巢狀合併無法簡單攤平，退化為永不命中並保留文字 */
        var modifier = null;
        if (oq.modifier === 'not' || iq.modifier === 'not') {
          type = '__never__';
        }
        queries.push({
          modifier: modifier,
          type: type,
          features: features,
          connectors: connectors,
          text: oq.text + ' and ' + iq.text
        });
      });
    });
    return { queries: queries, text: outer.text + ' and ' + inner.text };
  }

  function mediaQueryToCss(ast) {
    if (!ast) return '';
    if (typeof ast === 'string') return ast;
    return ast.text || ast.queries.map(function (q) { return q.text; }).join(', ');
  }

  /* ---------------- @supports 條件 ---------------- */

  /* evaluateSupports(condition) -> bool。
   * 支援 (property: value)、selector(...)、not/and/or 與括號群組。 */
  function evaluateSupports(condition) {
    var s = trim(condition);
    if (!s) return true;
    var pos = 0;

    function skipWs() {
      while (pos < s.length && isWhitespace(s[pos])) pos++;
    }
    function peekWord(word) {
      skipWs();
      return s.slice(pos, pos + word.length).toLowerCase() === word &&
        !isIdentChar(s[pos + word.length]);
    }
    function parseOr() {
      var value = parseAnd();
      for (;;) {
        if (peekWord('or')) {
          pos += 2;
          var rhs = parseAnd();
          value = value || rhs;
        } else {
          return value;
        }
      }
    }
    function parseAnd() {
      var value = parseUnary();
      for (;;) {
        if (peekWord('and')) {
          pos += 3;
          var rhs = parseUnary();
          value = value && rhs;
        } else {
          return value;
        }
      }
    }
    function parseUnary() {
      skipWs();
      if (peekWord('not')) {
        pos += 3;
        return !parseUnary();
      }
      return parseAtom();
    }
    function parseAtom() {
      skipWs();
      if (s[pos] !== '(') {
        /* selector(...) / font-tech(...) 等函式形式 */
        var fnMatch = /^[a-z-]+\(/i.exec(s.slice(pos));
        if (fnMatch) {
          var open = pos + fnMatch[0].length - 1;
          var end = scanParens(s, open);
          var inner = s.slice(open + 1, end - 1);
          var fnName = fnMatch[0].slice(0, -1).toLowerCase();
          pos = end;
          if (fnName === 'selector') {
            try {
              parseSelectorList(inner);
              return true;
            } catch (err) {
              return false;
            }
          }
          return false;
        }
        /* 無法辨識：跳過一個詞並回 false */
        while (pos < s.length && isIdentChar(s[pos])) pos++;
        return false;
      }
      var endParen = scanParens(s, pos);
      var content = s.slice(pos + 1, endParen - 1);
      /* 內容若是宣告 (prop: value) 直接判斷；否則遞迴解析群組 */
      var colon = indexOfTopLevel(content, ':');
      var propName = colon === -1 ? '' : lower(content.slice(0, colon));
      if (colon !== -1 && (/^--/.test(propName) || /^[a-z-]+$/.test(propName)) &&
          trim(content)[0] !== '(') {
        pos = endParen;
        if (propName.slice(0, 2) === '--') return true;
        if (!isKnownProperty(propName)) return false;
        return validateValue(propName, trim(content.slice(colon + 1)));
      }
      pos++;
      var value = parseOr();
      skipWs();
      if (s[pos] === ')') pos++;
      return value;
    }

    try {
      var result = parseOr();
      skipWs();
      return pos >= s.length ? result : result;
    } catch (err) {
      return false;
    }
  }

  /* ================================================================
   * 11. 宣告解析與樣式表解析 (含錯誤回復)
   * ================================================================ */

  /* 正規化屬性名：自訂屬性 (--x) 大小寫敏感、原樣保留；
   * 一般屬性轉小寫。 */
  function normalizePropertyName(name) {
    var n = trim(name);
    if (n.slice(0, 2) === '--') return n;
    return n.toLowerCase();
  }

  function isValidPropertyName(name) {
    var n = trim(name);
    if (n.slice(0, 2) === '--') return n.length > 2 && !/\s/.test(n);
    return /^-?[a-zA-Z_][a-zA-Z0-9_-]*$/.test(n) || /^-[a-z]+-[a-z-]+$/i.test(n);
  }

  /* 從值尾端拆出 !important；回傳 {value, important}。 */
  function splitImportant(rawValue) {
    var value = trim(rawValue);
    var m = /!\s*important\s*$/i.exec(value);
    if (!m) return { value: value, important: false };
    var before = trim(value.slice(0, m.index));
    /* 值本身以引號結尾時，!important 在字串內，不算旗標 */
    if (before && (before[before.length - 1] === '"' ||
                   before[before.length - 1] === "'") &&
        value[m.index - 1] !== ' ' && m.index > 0 &&
        value.slice(0, m.index).indexOf('"') !== -1) {
      /* 保守判斷：僅當驚嘆號緊貼引號且前面有開引號時視為字串內容；
       * 一般 content: "!" !important 仍正確拆分，因為 before 以引號
       * 結尾且 ! 與引號間有空白的情形已由下方條件排除。 */
      if (value[m.index - 1] !== ' ' && value[m.index - 1] !== '\t') {
        return { value: value, important: false };
      }
    }
    return { value: before, important: true };
  }

  /* 解析單一宣告片段 'color: red !important'，失敗回 null 並記錯誤。 */
  function parseSingleDeclaration(text, errors, line, col) {
    var segment = trim(text);
    if (!segment) return null;
    var colon = indexOfTopLevel(segment, ':');
    if (colon === -1) {
      if (errors) {
        errors.push({
          message: '宣告缺少冒號，已略過：' + segment.slice(0, 60),
          line: line || 1,
          col: col || 1
        });
      }
      return null;
    }
    var property = normalizePropertyName(segment.slice(0, colon));
    if (!isValidPropertyName(property)) {
      if (errors) {
        errors.push({
          message: '屬性名稱不合法，已略過：' + property,
          line: line || 1,
          col: col || 1
        });
      }
      return null;
    }
    var split = splitImportant(segment.slice(colon + 1));
    if (!split.value && property.slice(0, 2) !== '--') {
      if (errors) {
        errors.push({
          message: '宣告值為空，已略過：' + property,
          line: line || 1,
          col: col || 1
        });
      }
      return null;
    }
    return { property: property, value: split.value, important: split.important };
  }

  /* parseDeclarations(text) -> [{property, value, important}]
   * 用於 style 屬性與宣告區塊；壞宣告跳過、其餘保留。 */
  function parseDeclarations(text, errors) {
    var cleaned = stripComments(String(text === null || text === undefined ? '' : text));
    var segments = splitTopLevel(cleaned, ';');
    var declarations = [];
    segments.forEach(function (segment) {
      var decl = parseSingleDeclaration(segment, errors, 1, 1);
      if (decl) declarations.push(decl);
    });
    return declarations;
  }

  function declarationsToCss(declarations) {
    return (declarations || []).map(function (decl) {
      return decl.property + ': ' + decl.value + (decl.important ? ' !important' : '') + ';';
    }).join(' ');
  }

  function declarationToCss(decl) {
    return decl.property + ': ' + decl.value + (decl.important ? ' !important' : '') + ';';
  }

  /* 樣式表解析器狀態：游標、行列、錯誤、規則序號、layer 順序。 */
  function createStylesheetParser(source) {
    var s = String(source === null || source === undefined ? '' : source);
    /* 去除 BOM */
    if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
    var pos = 0;
    var line = 1;
    var lineStart = 0;
    var errors = [];
    var orderCounter = 0;
    var layerOrder = [];
    var anonymousLayerCount = 0;

    function col() { return pos - lineStart + 1; }
    function eof() { return pos >= s.length; }
    function peek() { return pos < s.length ? s[pos] : ''; }

    function advanceTo(end) {
      while (pos < end) {
        if (s[pos] === '\n') {
          line++;
          lineStart = pos + 1;
        }
        pos++;
      }
    }

    function advance(n) { advanceTo(pos + n); }

    function error(message, atLine, atCol) {
      errors.push({
        message: message,
        line: atLine === undefined ? line : atLine,
        col: atCol === undefined ? col() : atCol
      });
    }

    function skipWhitespaceAndComments() {
      for (;;) {
        while (!eof() && isWhitespace(peek())) advance(1);
        if (s[pos] === '/' && s[pos + 1] === '*') {
          var close = s.indexOf('*/', pos + 2);
          if (close === -1) {
            error('註解未閉合，已讀到檔尾');
            advanceTo(s.length);
            return;
          }
          advanceTo(close + 2);
          continue;
        }
        /* CDO/CDC (<!-- -->) 在樣式表頂層合法，跳過 */
        if (s.slice(pos, pos + 4) === '<!--') {
          advance(4);
          continue;
        }
        if (s.slice(pos, pos + 3) === '-->') {
          advance(3);
          continue;
        }
        return;
      }
    }

    /* 讀 prelude：直到頂層的 { ; } 或檔尾。回傳 {text, terminator}，
     * 游標停在 terminator 上 (未吃掉)。 */
    function readPrelude() {
      var start = pos;
      var depthParen = 0;
      var depthBracket = 0;
      var i = pos;
      while (i < s.length) {
        var ch = s[i];
        if (ch === '"' || ch === "'") {
          i = scanString(s, i);
          continue;
        }
        if (ch === '/' && s[i + 1] === '*') {
          var close = s.indexOf('*/', i + 2);
          i = close === -1 ? s.length : close + 2;
          continue;
        }
        if (ch === '(') depthParen++;
        else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
        else if (ch === '[') depthBracket++;
        else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
        else if (depthParen === 0 && depthBracket === 0 &&
                 (ch === '{' || ch === ';' || ch === '}')) {
          var text = s.slice(start, i);
          advanceTo(i);
          return { text: text, terminator: ch };
        }
        i++;
      }
      var rest = s.slice(start);
      advanceTo(s.length);
      return { text: rest, terminator: '' };
    }

    /* 讀取 { ... } 區塊原始內容 (游標須在 { 上)，回傳內文並吃掉 }。
     * 未閉合時讀到檔尾並記錯誤 (錯誤回復)。 */
    function readBlock() {
      var startLine = line;
      var startCol = col();
      advance(1); /* 吃掉 { */
      var start = pos;
      var depth = 1;
      var i = pos;
      while (i < s.length) {
        var ch = s[i];
        if (ch === '"' || ch === "'") {
          i = scanString(s, i);
          continue;
        }
        if (ch === '/' && s[i + 1] === '*') {
          var close = s.indexOf('*/', i + 2);
          i = close === -1 ? s.length : close + 2;
          continue;
        }
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            var text = s.slice(start, i);
            advanceTo(i + 1);
            return text;
          }
        }
        i++;
      }
      error('區塊未閉合 (缺少 })，已讀到檔尾', startLine, startCol);
      var rest = s.slice(start);
      advanceTo(s.length);
      return rest;
    }

    function registerLayer(name) {
      var layerName = name;
      if (!layerName) {
        anonymousLayerCount++;
        layerName = '(anonymous-' + anonymousLayerCount + ')';
      }
      if (layerOrder.indexOf(layerName) === -1) layerOrder.push(layerName);
      return layerName;
    }

    /* 把宣告區塊拆成宣告與巢狀規則 (CSS Nesting)。
     * 回傳 {declarations, nested: [{prelude, block, line, col}]} */
    function splitDeclarationBlock(blockText) {
      var cleaned = stripComments(blockText);
      var declarations = [];
      var nested = [];
      var i = 0;
      var segmentStart = 0;
      var depthParen = 0;
      var depthBracket = 0;

      function flushDeclaration(end) {
        var segment = cleaned.slice(segmentStart, end);
        var decl = parseSingleDeclaration(segment, errors, line, col());
        if (decl) declarations.push(decl);
      }

      while (i < cleaned.length) {
        var ch = cleaned[i];
        if (ch === '"' || ch === "'") {
          i = scanString(cleaned, i);
          continue;
        }
        if (ch === '(') depthParen++;
        else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
        else if (ch === '[') depthBracket++;
        else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
        else if (depthParen === 0 && depthBracket === 0 && ch === ';') {
          flushDeclaration(i);
          i++;
          segmentStart = i;
          continue;
        } else if (depthParen === 0 && depthBracket === 0 && ch === '{') {
          var segment = trim(cleaned.slice(segmentStart, i));
          var colon = indexOfTopLevel(segment, ':');
          var maybeProperty = colon === -1 ? '' : normalizePropertyName(segment.slice(0, colon));
          var isDeclarationWithBlock =
            maybeProperty &&
            (maybeProperty.slice(0, 2) === '--' || isKnownProperty(maybeProperty)) &&
            segment[0] !== '&' && segment[0] !== '@' && segment[0] !== '.' &&
            segment[0] !== '#' && segment[0] !== '[' && segment[0] !== ':' &&
            segment[0] !== '*';
          if (isDeclarationWithBlock) {
            /* 自訂屬性等帶區塊的值：整段當宣告，跳過平衡區塊 */
            var depth = 1;
            var j = i + 1;
            while (j < cleaned.length && depth > 0) {
              if (cleaned[j] === '{') depth++;
              else if (cleaned[j] === '}') depth--;
              j++;
            }
            i = j;
            continue;
          }
          /* 巢狀規則 */
          var blockDepth = 1;
          var k = i + 1;
          var blockStart = k;
          while (k < cleaned.length && blockDepth > 0) {
            var c2 = cleaned[k];
            if (c2 === '"' || c2 === "'") {
              k = scanString(cleaned, k);
              continue;
            }
            if (c2 === '{') blockDepth++;
            else if (c2 === '}') {
              blockDepth--;
              if (blockDepth === 0) break;
            }
            k++;
          }
          nested.push({
            prelude: segment,
            block: cleaned.slice(blockStart, k),
            line: line,
            col: col()
          });
          i = k + 1;
          segmentStart = i;
          continue;
        }
        i++;
      }
      if (trim(cleaned.slice(segmentStart))) {
        flushDeclaration(cleaned.length);
      }
      return { declarations: declarations, nested: nested };
    }

    /* 將巢狀選擇器與父選擇器結合 (處理 & 與隱含後代)。 */
    function combineNestedSelectors(parentText, nestedText) {
      var parents = splitTopLevel(parentText, ',').map(trim).filter(Boolean);
      var nesteds = splitTopLevel(nestedText, ',').map(trim).filter(Boolean);
      var combined = [];
      parents.forEach(function (parent) {
        nesteds.forEach(function (nested) {
          if (nested.indexOf('&') !== -1) {
            combined.push(nested.replace(/&/g, parent));
          } else if (/^[>+~]/.test(nested)) {
            combined.push(parent + ' ' + nested);
          } else {
            combined.push(parent + ' ' + nested);
          }
        });
      });
      return combined.join(', ');
    }

    function makeStyleRule(selectorText, declarations, context, atLine, atCol) {
      var selectors;
      try {
        selectors = parseSelectorList(selectorText);
      } catch (err) {
        error('選擇器不合法，整條規則已略過：' + err.message, atLine, atCol);
        return null;
      }
      if (!selectors.length) {
        error('選擇器為空，規則已略過', atLine, atCol);
        return null;
      }
      return {
        type: 'style',
        selectors: selectors,
        selectorText: trim(selectorText),
        declarations: declarations,
        media: context.media || null,
        supports: context.supports || null,
        supportsResult: context.supportsResult !== false,
        layer: context.layer || null,
        layerOrder: context.layer ? layerOrder.indexOf(context.layer) : -1,
        container: context.container || null,
        order: orderCounter++,
        line: atLine,
        col: atCol
      };
    }

    /* 處理 style rule 的區塊：本身宣告 + 巢狀規則遞迴。 */
    function emitStyleRule(selectorText, blockText, context, out, atLine, atCol) {
      var split = splitDeclarationBlock(blockText);
      var rule = makeStyleRule(selectorText, split.declarations, context, atLine, atCol);
      if (rule) out.push(rule);
      split.nested.forEach(function (nested) {
        if (nested.prelude[0] === '@') {
          emitAtRuleFromText(nested.prelude, nested.block, context, out, selectorText);
          return;
        }
        var combined = combineNestedSelectors(selectorText, nested.prelude);
        emitStyleRule(combined, nested.block, context, out, nested.line, nested.col);
      });
    }

    /* 巢狀在 style rule 內的 @media/@supports/@layer。 */
    function emitAtRuleFromText(prelude, block, context, out, parentSelectorText) {
      var m = /^@([a-z-]+)\s*([\s\S]*)$/i.exec(trim(prelude));
      if (!m) {
        error('巢狀 at-rule 不合法，已略過：' + prelude);
        return;
      }
      var name = m[1].toLowerCase();
      var rest = trim(m[2]);
      var childContext = {
        media: context.media,
        supports: context.supports,
        supportsResult: context.supportsResult,
        layer: context.layer,
        container: context.container
      };
      if (name === 'media') {
        childContext.media = combineMedia(context.media, parseMediaQueryList(rest));
      } else if (name === 'supports') {
        childContext.supports = rest;
        childContext.supportsResult =
          context.supportsResult !== false && evaluateSupports(rest);
      } else if (name === 'layer') {
        childContext.layer = registerLayer(rest || null);
      } else {
        error('巢狀 @' + name + ' 不支援，已略過');
        return;
      }
      if (parentSelectorText) {
        emitStyleRule(parentSelectorText, block, childContext, out, line, col());
      } else {
        parseRuleListFromText(block, childContext, out);
      }
    }

    /* 解析一段文字內的規則清單 (供巢狀 at-rule 使用)：
     * 以子解析器處理，再把規則與錯誤併回。 */
    function parseRuleListFromText(text, context, out) {
      var sub = createStylesheetParser(text);
      var subRules = sub.parseRules(context, true);
      subRules.forEach(function (rule) {
        rule.order = orderCounter++;
        if (rule.layer) {
          registerLayer(rule.layer);
          rule.layerOrder = layerOrder.indexOf(rule.layer);
        }
        out.push(rule);
      });
      sub.errors.forEach(function (e) { errors.push(e); });
    }

    function parseKeyframes(name, blockText, context, atLine, atCol) {
      var frames = [];
      var sub = createStylesheetParser(blockText);
      var frameRules = sub.parseKeyframeBlocks();
      frameRules.forEach(function (frame) { frames.push(frame); });
      sub.errors.forEach(function (e) { errors.push(e); });
      return {
        type: 'keyframes',
        name: name,
        frames: frames,
        declarations: [],
        media: context.media || null,
        supports: context.supports || null,
        supportsResult: context.supportsResult !== false,
        layer: context.layer || null,
        order: orderCounter++,
        line: atLine,
        col: atCol
      };
    }

    /* @keyframes 內部：from/to/百分比 { 宣告 } 的清單。 */
    function parseKeyframeBlocks() {
      var frames = [];
      for (;;) {
        skipWhitespaceAndComments();
        if (eof()) break;
        if (peek() === '}') {
          advance(1);
          continue;
        }
        var atLine = line;
        var atCol = col();
        var prelude = readPrelude();
        if (prelude.terminator === '{') {
          var block = readBlock();
          var offsetTexts = splitTopLevel(stripComments(prelude.text), ',')
            .map(trim).filter(Boolean);
          var offsets = [];
          var valid = offsetTexts.length > 0;
          offsetTexts.forEach(function (text) {
            var low = text.toLowerCase();
            if (low === 'from') offsets.push(0);
            else if (low === 'to') offsets.push(1);
            else {
              var pct = parsePercentage(low);
              if (pct === null) valid = false;
              else offsets.push(pct / 100);
            }
          });
          if (!valid) {
            error('keyframes 偏移不合法，已略過：' + trim(prelude.text), atLine, atCol);
            continue;
          }
          frames.push({
            offsets: offsets,
            selectors: offsetTexts,
            declarations: parseDeclarations(block, errors)
          });
        } else if (prelude.terminator === ';') {
          advance(1);
          if (trim(prelude.text)) {
            error('keyframes 內出現非預期內容，已略過：' + trim(prelude.text), atLine, atCol);
          }
        } else {
          if (trim(prelude.text)) {
            error('keyframes 影格缺少區塊，已略過：' + trim(prelude.text), atLine, atCol);
          }
          break;
        }
      }
      frames.sort(function (a, b) {
        return Math.min.apply(null, a.offsets) - Math.min.apply(null, b.offsets);
      });
      return frames;
    }

    function parseImportPrelude(rest) {
      var text = trim(rest);
      var href = '';
      var remainder = '';
      var urlMatch = /^url\(\s*/i.exec(text);
      if (urlMatch) {
        var open = text.indexOf('(');
        var end = scanParens(text, open);
        href = unquote(text.slice(open + 1, end - 1));
        remainder = trim(text.slice(end));
      } else if (text[0] === '"' || text[0] === "'") {
        var strEnd = scanString(text, 0);
        href = unquote(text.slice(0, strEnd));
        remainder = trim(text.slice(strEnd));
      } else {
        var word = /^\S+/.exec(text);
        href = word ? word[0] : '';
        remainder = trim(text.slice(href.length));
      }
      var media = null;
      var supports = null;
      var layer = null;
      var supportsMatch = /supports\(([\s\S]*)\)\s*$/i.exec(remainder);
      if (supportsMatch) {
        /* supports(...) 可能在 media 之前；簡化擷取最後一個 */
        var sOpen = remainder.toLowerCase().indexOf('supports(');
        var sEnd = scanParens(remainder, sOpen + 'supports'.length);
        supports = remainder.slice(sOpen + 'supports('.length, sEnd - 1);
        remainder = trim(remainder.slice(0, sOpen) + ' ' + remainder.slice(sEnd));
      }
      var layerMatch = /\blayer(?:\s+([a-zA-Z_][a-zA-Z0-9_-]*))?\b/i.exec(remainder);
      if (layerMatch) {
        layer = registerLayer(layerMatch[1] || null);
        remainder = trim(remainder.replace(layerMatch[0], ' '));
      }
      if (remainder) media = parseMediaQueryList(remainder);
      return { href: href, media: media, supports: supports, layer: layer };
    }

    /* 主迴圈：解析規則清單直到檔尾 (或巢狀區塊文字結束)。
     * context = {media, supports, supportsResult, layer, container} */
    function parseRules(context, isNestedText) {
      var out = [];
      var ctx = context || {};
      for (;;) {
        skipWhitespaceAndComments();
        if (eof()) break;
        if (peek() === '}') {
          error('多餘的 }，已略過');
          advance(1);
          continue;
        }
        var atLine = line;
        var atCol = col();
        var prelude = readPrelude();
        var preludeText = trim(stripComments(prelude.text));

        if (prelude.terminator === ';' || prelude.terminator === '') {
          if (prelude.terminator === ';') advance(1);
          if (!preludeText) continue;
          if (preludeText[0] === '@') {
            handleAtStatement(preludeText, ctx, out, atLine, atCol);
          } else {
            error('規則缺少區塊，已略過：' + preludeText.slice(0, 60), atLine, atCol);
          }
          if (prelude.terminator === '') break;
          continue;
        }
        if (prelude.terminator === '}') {
          error('規則缺少區塊，已略過：' + preludeText.slice(0, 60), atLine, atCol);
          advance(1);
          continue;
        }
        /* terminator === '{' */
        var block = readBlock();
        if (!preludeText) {
          error('規則缺少選擇器/prelude，已略過區塊', atLine, atCol);
          continue;
        }
        if (preludeText[0] === '@') {
          handleAtBlock(preludeText, block, ctx, out, atLine, atCol);
        } else {
          emitStyleRule(preludeText, block, ctx, out, atLine, atCol);
        }
      }
      return out;
    }

    function handleAtStatement(preludeText, ctx, out, atLine, atCol) {
      var m = /^@([a-z-]+)\s*([\s\S]*)$/i.exec(preludeText);
      if (!m) {
        error('at-rule 不合法，已略過：' + preludeText.slice(0, 60), atLine, atCol);
        return;
      }
      var name = m[1].toLowerCase();
      var rest = trim(m[2]);
      if (name === 'import') {
        var imported = parseImportPrelude(rest);
        out.push({
          type: 'import',
          href: imported.href,
          media: imported.media || ctx.media || null,
          supports: imported.supports,
          supportsResult: imported.supports
            ? evaluateSupports(imported.supports) : true,
          layer: imported.layer,
          declarations: [],
          order: orderCounter++,
          line: atLine,
          col: atCol
        });
      } else if (name === 'charset') {
        out.push({
          type: 'charset',
          encoding: unquote(rest),
          declarations: [],
          media: null,
          order: orderCounter++,
          line: atLine,
          col: atCol
        });
      } else if (name === 'layer') {
        /* @layer a, b, c; 宣告順序 */
        splitTopLevel(rest, ',').map(trim).filter(Boolean).forEach(function (layerName) {
          registerLayer(layerName);
        });
        out.push({
          type: 'layer',
          name: rest,
          declarations: [],
          media: ctx.media || null,
          order: orderCounter++,
          line: atLine,
          col: atCol
        });
      } else if (name === 'namespace') {
        out.push({
          type: 'namespace',
          prelude: rest,
          declarations: [],
          media: null,
          order: orderCounter++,
          line: atLine,
          col: atCol
        });
      } else {
        error('未知的 at-rule @' + name + '，已略過', atLine, atCol);
        out.push({
          type: 'unknown',
          name: name,
          prelude: rest,
          declarations: [],
          media: ctx.media || null,
          order: orderCounter++,
          line: atLine,
          col: atCol
        });
      }
    }

    function handleAtBlock(preludeText, block, ctx, out, atLine, atCol) {
      var m = /^@([a-z-]+)\s*([\s\S]*)$/i.exec(preludeText);
      if (!m) {
        error('at-rule 不合法，已略過：' + preludeText.slice(0, 60), atLine, atCol);
        return;
      }
      var name = m[1].toLowerCase();
      var rest = trim(m[2]);

      function childContext(patch) {
        var child = {
          media: ctx.media || null,
          supports: ctx.supports || null,
          supportsResult: ctx.supportsResult !== false,
          layer: ctx.layer || null,
          container: ctx.container || null
        };
        Object.keys(patch).forEach(function (key) { child[key] = patch[key]; });
        return child;
      }

      if (name === 'media') {
        var mediaAst = parseMediaQueryList(rest);
        var combined = combineMedia(ctx.media || null, mediaAst);
        parseRuleListFromText(block, childContext({ media: combined }), out);
      } else if (name === 'supports') {
        parseRuleListFromText(block, childContext({
          supports: rest,
          supportsResult: ctx.supportsResult !== false && evaluateSupports(rest)
        }), out);
      } else if (name === 'layer') {
        var layerName = registerLayer(rest || null);
        var fullLayer = ctx.layer && rest ? ctx.layer + '.' + layerName : layerName;
        if (fullLayer !== layerName) registerLayer(fullLayer);
        parseRuleListFromText(block, childContext({ layer: fullLayer }), out);
      } else if (name === 'container') {
        /* @container (min-width: 400px) 或 @container name (condition) */
        parseRuleListFromText(block, childContext({ container: rest }), out);
      } else if (name === 'font-face') {
        var declarations = parseDeclarations(block, errors);
        var family = '';
        declarations.forEach(function (decl) {
          if (decl.property === 'font-family') family = unquote(decl.value);
        });
        out.push({
          type: 'font-face',
          fontFamily: family,
          declarations: declarations,
          media: ctx.media || null,
          supports: ctx.supports || null,
          supportsResult: ctx.supportsResult !== false,
          layer: ctx.layer || null,
          order: orderCounter++,
          line: atLine,
          col: atCol
        });
      } else if (name === 'keyframes' || name === '-webkit-keyframes' ||
                 name === '-moz-keyframes') {
        var kfName = unquote(rest.split(/\s+/)[0] || '');
        out.push(parseKeyframes(kfName, block, ctx, atLine, atCol));
      } else if (name === 'page') {
        var pageSplit = splitDeclarationBlock(block);
        out.push({
          type: 'page',
          selectorText: rest,
          declarations: pageSplit.declarations,
          media: ctx.media || null,
          order: orderCounter++,
          line: atLine,
          col: atCol
        });
      } else if (name === 'property') {
        out.push({
          type: 'property',
          name: trim(rest),
          declarations: parseDeclarations(block, errors),
          media: ctx.media || null,
          order: orderCounter++,
          line: atLine,
          col: atCol
        });
      } else if (name === 'counter-style' || name === 'font-feature-values' ||
                 name === 'font-palette-values' || name === 'view-transition' ||
                 name === 'position-try') {
        out.push({
          type: name,
          name: trim(rest.split(/\s+/)[0] || ''),
          prelude: rest,
          declarations: parseDeclarations(block, errors),
          media: ctx.media || null,
          order: orderCounter++,
          line: atLine,
          col: atCol
        });
      } else if (name === 'scope') {
        /* @scope (root) { ... } 近似：把 root 選擇器加到內部規則前 */
        var scopeRoot = '';
        var scopeMatch = /^\(([\s\S]*)\)$/.exec(rest);
        if (scopeMatch) scopeRoot = trim(scopeMatch[1]);
        var sub = createStylesheetParser(block);
        var scoped = sub.parseRules(ctx, true);
        scoped.forEach(function (rule) {
          if (scopeRoot && rule.type === 'style') {
            var combinedText = combineNestedSelectors(scopeRoot, rule.selectorText);
            try {
              rule.selectors = parseSelectorList(combinedText);
              rule.selectorText = combinedText;
            } catch (err) { /* 保留原選擇器 */ }
          }
          rule.order = orderCounter++;
          out.push(rule);
        });
        sub.errors.forEach(function (e) { errors.push(e); });
      } else {
        error('未知的 at-rule @' + name + '，已略過其區塊', atLine, atCol);
        out.push({
          type: 'unknown',
          name: name,
          prelude: rest,
          blockText: block,
          declarations: [],
          media: ctx.media || null,
          order: orderCounter++,
          line: atLine,
          col: atCol
        });
      }
    }

    return {
      parseRules: parseRules,
      parseKeyframeBlocks: parseKeyframeBlocks,
      errors: errors,
      layerOrder: layerOrder
    };
  }

  /* parse(src) -> {rules, errors, fontFaces, keyframes, imports, layerOrder}
   * @media/@supports/@layer/@container 內的規則攤平，
   * 條件附在每條規則的 media/supports/layer/container 欄位。 */
  function parseStylesheet(src) {
    var parser = createStylesheetParser(src);
    var rules = parser.parseRules({}, false);
    return {
      rules: rules,
      errors: parser.errors,
      fontFaces: rules.filter(function (r) { return r.type === 'font-face'; }),
      keyframes: rules.filter(function (r) { return r.type === 'keyframes'; }),
      imports: rules.filter(function (r) { return r.type === 'import'; }),
      layerOrder: parser.layerOrder.slice()
    };
  }

  /* ---------------- 樣式表序列化 ---------------- */

  function ruleToCss(rule) {
    if (!rule) return '';
    var body;
    if (rule.type === 'style') {
      body = rule.selectorText + ' { ' + declarationsToCss(rule.declarations) + ' }';
    } else if (rule.type === 'font-face') {
      body = '@font-face { ' + declarationsToCss(rule.declarations) + ' }';
    } else if (rule.type === 'keyframes') {
      var frames = rule.frames.map(function (frame) {
        return '  ' + frame.selectors.join(', ') + ' { ' +
          declarationsToCss(frame.declarations) + ' }';
      }).join('\n');
      body = '@keyframes ' + rule.name + ' {\n' + frames + '\n}';
    } else if (rule.type === 'import') {
      body = '@import url(' + quoteCssString(rule.href) + ')' +
        (rule.media ? ' ' + mediaQueryToCss(rule.media) : '') + ';';
      return body;
    } else if (rule.type === 'charset') {
      return '@charset ' + quoteCssString(rule.encoding || 'UTF-8') + ';';
    } else if (rule.type === 'page') {
      body = '@page ' + (rule.selectorText || '') + ' { ' +
        declarationsToCss(rule.declarations) + ' }';
    } else if (rule.declarations && rule.declarations.length) {
      body = '@' + rule.type + (rule.name ? ' ' + rule.name : '') +
        ' { ' + declarationsToCss(rule.declarations) + ' }';
    } else {
      return '';
    }
    if (rule.supports) {
      body = '@supports ' + rule.supports + ' {\n  ' + body + '\n}';
    }
    if (rule.layer) {
      body = '@layer ' + rule.layer + ' {\n  ' + body + '\n}';
    }
    if (rule.media) {
      body = '@media ' + mediaQueryToCss(rule.media) + ' {\n  ' + body + '\n}';
    }
    return body;
  }

  function stylesheetToCss(rules) {
    return (rules || []).map(ruleToCss).filter(Boolean).join('\n');
  }

  /* ================================================================
   * 12. 簡寫展開 (shorthand expansion)
   *     expandDeclaration(property, value) -> [{property, value}]
   *     長寫或未知屬性原樣回傳一筆；不合法的簡寫回空陣列。
   *     CSS-wide 關鍵字與 var() 會展開到每個長寫 (cascade 會先代入
   *     var 再展開，所以 var 情形主要供直接呼叫者參考)。
   * ================================================================ */

  var BOX_SIDES = ['top', 'right', 'bottom', 'left'];

  var SHORTHAND_LONGHANDS = {
    'margin': ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'],
    'padding': ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
    'inset': ['top', 'right', 'bottom', 'left'],
    'margin-inline': ['margin-inline-start', 'margin-inline-end'],
    'margin-block': ['margin-block-start', 'margin-block-end'],
    'padding-inline': ['padding-inline-start', 'padding-inline-end'],
    'padding-block': ['padding-block-start', 'padding-block-end'],
    'inset-inline': ['inset-inline-start', 'inset-inline-end'],
    'inset-block': ['inset-block-start', 'inset-block-end'],
    'border-width': ['border-top-width', 'border-right-width',
      'border-bottom-width', 'border-left-width'],
    'border-style': ['border-top-style', 'border-right-style',
      'border-bottom-style', 'border-left-style'],
    'border-color': ['border-top-color', 'border-right-color',
      'border-bottom-color', 'border-left-color'],
    'border': ['border-top-width', 'border-right-width', 'border-bottom-width',
      'border-left-width', 'border-top-style', 'border-right-style',
      'border-bottom-style', 'border-left-style', 'border-top-color',
      'border-right-color', 'border-bottom-color', 'border-left-color'],
    'border-top': ['border-top-width', 'border-top-style', 'border-top-color'],
    'border-right': ['border-right-width', 'border-right-style', 'border-right-color'],
    'border-bottom': ['border-bottom-width', 'border-bottom-style', 'border-bottom-color'],
    'border-left': ['border-left-width', 'border-left-style', 'border-left-color'],
    'border-inline': ['border-inline-start-width', 'border-inline-end-width',
      'border-inline-start-style', 'border-inline-end-style',
      'border-inline-start-color', 'border-inline-end-color'],
    'border-block': ['border-block-start-width', 'border-block-end-width',
      'border-block-start-style', 'border-block-end-style',
      'border-block-start-color', 'border-block-end-color'],
    'border-inline-start': ['border-inline-start-width',
      'border-inline-start-style', 'border-inline-start-color'],
    'border-inline-end': ['border-inline-end-width',
      'border-inline-end-style', 'border-inline-end-color'],
    'border-block-start': ['border-block-start-width',
      'border-block-start-style', 'border-block-start-color'],
    'border-block-end': ['border-block-end-width',
      'border-block-end-style', 'border-block-end-color'],
    'border-radius': ['border-top-left-radius', 'border-top-right-radius',
      'border-bottom-right-radius', 'border-bottom-left-radius'],
    'background': ['background-color', 'background-image', 'background-position-x',
      'background-position-y', 'background-size', 'background-repeat',
      'background-attachment', 'background-origin', 'background-clip'],
    'background-position': ['background-position-x', 'background-position-y'],
    'font': ['font-style', 'font-variant', 'font-weight', 'font-stretch',
      'font-size', 'line-height', 'font-family'],
    'flex': ['flex-grow', 'flex-shrink', 'flex-basis'],
    'flex-flow': ['flex-direction', 'flex-wrap'],
    'gap': ['row-gap', 'column-gap'],
    'grid-gap': ['row-gap', 'column-gap'],
    'grid-row-gap': ['row-gap'],
    'grid-column-gap': ['column-gap'],
    'list-style': ['list-style-type', 'list-style-position', 'list-style-image'],
    'overflow': ['overflow-x', 'overflow-y'],
    'text-decoration': ['text-decoration-line', 'text-decoration-style',
      'text-decoration-color', 'text-decoration-thickness'],
    'outline': ['outline-width', 'outline-style', 'outline-color'],
    'columns': ['column-width', 'column-count'],
    'column-rule': ['column-rule-width', 'column-rule-style', 'column-rule-color'],
    'place-items': ['align-items', 'justify-items'],
    'place-content': ['align-content', 'justify-content'],
    'place-self': ['align-self', 'justify-self'],
    'transition': ['transition-property', 'transition-duration',
      'transition-timing-function', 'transition-delay'],
    'animation': ['animation-name', 'animation-duration',
      'animation-timing-function', 'animation-delay',
      'animation-iteration-count', 'animation-direction',
      'animation-fill-mode', 'animation-play-state'],
    'grid': ['grid-template-columns', 'grid-template-rows', 'grid-template-areas',
      'grid-auto-columns', 'grid-auto-rows', 'grid-auto-flow'],
    'grid-template': ['grid-template-columns', 'grid-template-rows',
      'grid-template-areas'],
    'grid-column': ['grid-column-start', 'grid-column-end'],
    'grid-row': ['grid-row-start', 'grid-row-end'],
    'grid-area': ['grid-row-start', 'grid-column-start',
      'grid-row-end', 'grid-column-end'],
    'scroll-margin': ['scroll-margin-top', 'scroll-margin-right',
      'scroll-margin-bottom', 'scroll-margin-left'],
    'scroll-padding': ['scroll-padding-top', 'scroll-padding-right',
      'scroll-padding-bottom', 'scroll-padding-left'],
    'overscroll-behavior': ['overscroll-behavior-x', 'overscroll-behavior-y']
  };

  function shorthandLonghands(name) {
    var n = lower(name);
    if (n === 'all') {
      return Object.keys(PROPERTIES).filter(function (prop) {
        return prop !== 'direction' && prop !== 'unicode-bidi';
      });
    }
    return SHORTHAND_LONGHANDS[n] ? SHORTHAND_LONGHANDS[n].slice() : [n];
  }

  function declList(pairs) {
    return pairs.map(function (pair) {
      return { property: pair[0], value: pair[1] };
    });
  }

  /* 1-4 值盒模型展開 -> [上, 右, 下, 左]；不合法回 null。 */
  function expandBoxValues(values) {
    if (values.length === 1) return [values[0], values[0], values[0], values[0]];
    if (values.length === 2) return [values[0], values[1], values[0], values[1]];
    if (values.length === 3) return [values[0], values[1], values[2], values[1]];
    if (values.length === 4) return values.slice();
    return null;
  }

  function expandBoxShorthand(prefix, value, suffix) {
    var values = splitValues(value);
    var box = expandBoxValues(values);
    if (!box) return [];
    return BOX_SIDES.map(function (side, i) {
      var name = prefix === 'inset' ? side : prefix + '-' + side + (suffix || '');
      return { property: name, value: box[i] };
    });
  }

  function expandPairShorthand(names, value) {
    var values = splitValues(value);
    if (values.length < 1 || values.length > 2) return [];
    var first = values[0];
    var second = values.length === 2 ? values[1] : values[0];
    return declList([[names[0], first], [names[1], second]]);
  }

  var BORDER_STYLE_KEYWORDS = ['none', 'hidden', 'dotted', 'dashed', 'solid',
    'double', 'groove', 'ridge', 'inset', 'outset'];
  var BORDER_WIDTH_KEYWORDS = ['thin', 'medium', 'thick'];

  /* 解析 border 類簡寫的成分：寬度/樣式/顏色任意順序、可省略。
   * 回傳 {width, style, color}，省略者填初始值；無法辨識回 null。 */
  function parseBorderComponents(value) {
    var tokens = splitValues(value);
    if (!tokens.length || tokens.length > 3) return null;
    var width = null;
    var style = null;
    var color = null;
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      var low = token.toLowerCase();
      if (BORDER_STYLE_KEYWORDS.indexOf(low) !== -1 || low === 'auto') {
        if (style !== null) return null;
        style = low;
      } else if (BORDER_WIDTH_KEYWORDS.indexOf(low) !== -1 || isLengthValue(token)) {
        if (width !== null) return null;
        width = token;
      } else if (parseColor(token) !== null) {
        if (color !== null) return null;
        color = token;
      } else {
        return null;
      }
    }
    return {
      width: width === null ? 'medium' : width,
      style: style === null ? 'none' : style,
      color: color === null ? 'currentColor' : color
    };
  }

  function expandBorderSide(side, value) {
    var parts = parseBorderComponents(value);
    if (!parts) return [];
    return declList([
      ['border-' + side + '-width', parts.width],
      ['border-' + side + '-style', parts.style],
      ['border-' + side + '-color', parts.color]
    ]);
  }

  function expandBorderAll(value) {
    var parts = parseBorderComponents(value);
    if (!parts) return [];
    var out = [];
    BOX_SIDES.forEach(function (side) {
      out.push({ property: 'border-' + side + '-width', value: parts.width });
      out.push({ property: 'border-' + side + '-style', value: parts.style });
      out.push({ property: 'border-' + side + '-color', value: parts.color });
    });
    return out;
  }

  function expandBorderLogical(axis, value) {
    /* axis: 'inline' | 'block' | 'inline-start' 等 */
    var parts = parseBorderComponents(value);
    if (!parts) return [];
    var sides = axis === 'inline' ? ['inline-start', 'inline-end'] :
      axis === 'block' ? ['block-start', 'block-end'] : [axis];
    var out = [];
    sides.forEach(function (side) {
      out.push({ property: 'border-' + side + '-width', value: parts.width });
      out.push({ property: 'border-' + side + '-style', value: parts.style });
      out.push({ property: 'border-' + side + '-color', value: parts.color });
    });
    return out;
  }

  function expandBorderRadius(value) {
    var slashParts = splitTopLevel(value, '/');
    if (slashParts.length > 2) return [];
    var horizontal = expandBoxValues(splitValues(trim(slashParts[0])));
    if (!horizontal) return [];
    var vertical = horizontal;
    if (slashParts.length === 2) {
      vertical = expandBoxValues(splitValues(trim(slashParts[1])));
      if (!vertical) return [];
    }
    var corners = ['border-top-left-radius', 'border-top-right-radius',
      'border-bottom-right-radius', 'border-bottom-left-radius'];
    return corners.map(function (corner, i) {
      var v = horizontal[i] === vertical[i]
        ? horizontal[i]
        : horizontal[i] + ' ' + vertical[i];
      return { property: corner, value: v };
    });
  }

  /* 背景位置正規化：回傳 {x, y} 字串 (關鍵字或長度/百分比)。 */
  function parseBackgroundPosition(value) {
    var tokens = splitValues(value);
    if (!tokens.length || tokens.length > 4) return null;
    var x = null;
    var y = null;
    var pending = [];
    tokens.forEach(function (token) {
      var low = token.toLowerCase();
      if (low === 'left' || low === 'right') {
        if (x === null) x = low;
        else pending.push(token);
      } else if (low === 'top' || low === 'bottom') {
        if (y === null) y = low;
        else pending.push(token);
      } else if (low === 'center') {
        pending.push(token);
      } else {
        pending.push(token);
      }
    });
    /* 剩餘 token (center/長度) 依序填入未定的軸，並處理
     * 'right 10px bottom 20px' 的偏移寫法 (近似：保留關鍵字+偏移)。 */
    var rest = pending.slice();
    if (x !== null && rest.length && isLengthValue(rest[0]) &&
        tokens.indexOf(x) < tokens.indexOf(rest[0]) && tokens.length > 2) {
      x = x + ' ' + rest.shift();
    }
    if (y !== null && rest.length && isLengthValue(rest[0]) && tokens.length > 2) {
      y = y + ' ' + rest.shift();
    }
    while (rest.length) {
      var token = rest.shift();
      if (x === null) x = token;
      else if (y === null) y = token;
    }
    if (x === null) x = 'center';
    if (y === null) y = 'center';
    /* 單一垂直關鍵字時 x 應為 center 已處理；單一水平時 y center */
    return { x: x, y: y };
  }

  var BACKGROUND_REPEAT_KEYWORDS = ['repeat-x', 'repeat-y', 'repeat',
    'no-repeat', 'space', 'round'];
  var BACKGROUND_BOX_KEYWORDS = ['border-box', 'padding-box', 'content-box', 'text'];
  var BACKGROUND_ATTACHMENT_KEYWORDS = ['scroll', 'fixed', 'local'];

  function isImageValue(token) {
    var low = lower(token);
    return low === 'none' ||
      /^url\(/.test(low) ||
      /^(repeating-)?(linear|radial|conic)-gradient\(/.test(low) ||
      /^image\(/.test(low) ||
      /^image-set\(/.test(low) ||
      /^cross-fade\(/.test(low) ||
      /^element\(/.test(low) ||
      /^paint\(/.test(low);
  }

  /* 展開單一 background 圖層；回傳欄位物件或 null。 */
  function parseBackgroundLayer(text, isFinalLayer) {
    var layer = {
      image: 'none',
      positionX: '0%',
      positionY: '0%',
      size: 'auto',
      repeat: 'repeat',
      attachment: 'scroll',
      origin: 'padding-box',
      clip: 'border-box',
      color: null
    };
    /* 把 'center/cover' 這種黏在一起的 position/size 拆開，
     * 但不動 url(...)/gradient(...) 內部的斜線。 */
    var rawTokens = splitValues(text);
    var tokens = [];
    rawTokens.forEach(function (token) {
      if (token.indexOf('(') === -1 && token.indexOf('/') !== -1) {
        var pieces = token.split('/');
        pieces.forEach(function (piece, idx) {
          if (idx > 0) tokens.push('/');
          if (piece) tokens.push(piece);
        });
      } else {
        tokens.push(token);
      }
    });

    var positionTokens = [];
    var repeatTokens = [];
    var boxTokens = [];
    var sizeTokens = [];
    var inSize = false;
    var imageSet = false;

    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      var low = token.toLowerCase();
      if (token === '/') {
        inSize = true;
        continue;
      }
      if (inSize) {
        if (low === 'cover' || low === 'contain') {
          sizeTokens = [low];
          inSize = false;
          continue;
        }
        if (low === 'auto' || isLengthValue(token)) {
          sizeTokens.push(token);
          if (sizeTokens.length >= 2) inSize = false;
          continue;
        }
        inSize = false;
        /* 落入一般分類 */
      }
      if (isImageValue(token) && !imageSet) {
        layer.image = token;
        imageSet = true;
      } else if (BACKGROUND_REPEAT_KEYWORDS.indexOf(low) !== -1) {
        repeatTokens.push(low);
      } else if (BACKGROUND_ATTACHMENT_KEYWORDS.indexOf(low) !== -1) {
        layer.attachment = low;
      } else if (BACKGROUND_BOX_KEYWORDS.indexOf(low) !== -1) {
        boxTokens.push(low);
      } else if (parseColor(token) !== null) {
        if (!isFinalLayer) return null;
        layer.color = token;
      } else if (['left', 'right', 'top', 'bottom', 'center'].indexOf(low) !== -1 ||
                 isLengthValue(token)) {
        positionTokens.push(token);
      } else {
        return null;
      }
    }
    if (positionTokens.length) {
      var position = parseBackgroundPosition(positionTokens.join(' '));
      if (!position) return null;
      layer.positionX = position.x;
      layer.positionY = position.y;
    }
    if (sizeTokens.length) layer.size = sizeTokens.join(' ');
    if (repeatTokens.length) {
      layer.repeat = repeatTokens.length === 1 &&
        (repeatTokens[0] === 'repeat-x' || repeatTokens[0] === 'repeat-y')
        ? repeatTokens[0]
        : repeatTokens.slice(0, 2).join(' ');
    }
    if (boxTokens.length === 1) {
      layer.origin = boxTokens[0];
      layer.clip = boxTokens[0];
    } else if (boxTokens.length >= 2) {
      layer.origin = boxTokens[0];
      layer.clip = boxTokens[1];
    }
    return layer;
  }

  function expandBackground(value) {
    var layerTexts = splitTopLevel(value, ',').map(trim).filter(Boolean);
    if (!layerTexts.length) return [];
    var layers = [];
    for (var i = 0; i < layerTexts.length; i++) {
      var layer = parseBackgroundLayer(layerTexts[i], i === layerTexts.length - 1);
      if (!layer) return [];
      layers.push(layer);
    }
    function joinField(field) {
      return layers.map(function (l) { return l[field]; }).join(', ');
    }
    var finalColor = layers[layers.length - 1].color || 'transparent';
    return declList([
      ['background-color', finalColor],
      ['background-image', joinField('image')],
      ['background-position-x', joinField('positionX')],
      ['background-position-y', joinField('positionY')],
      ['background-size', joinField('size')],
      ['background-repeat', joinField('repeat')],
      ['background-attachment', joinField('attachment')],
      ['background-origin', joinField('origin')],
      ['background-clip', joinField('clip')]
    ]);
  }

  var FONT_SIZE_KEYWORDS = ['xx-small', 'x-small', 'small', 'medium', 'large',
    'x-large', 'xx-large', 'xxx-large', 'smaller', 'larger'];
  var FONT_WEIGHT_KEYWORDS = ['normal', 'bold', 'bolder', 'lighter'];
  var FONT_STRETCH_KEYWORDS = ['ultra-condensed', 'extra-condensed', 'condensed',
    'semi-condensed', 'semi-expanded', 'expanded', 'extra-expanded',
    'ultra-expanded'];
  var SYSTEM_FONTS = {
    'caption': '13px sans-serif',
    'icon': '13px sans-serif',
    'menu': '13px sans-serif',
    'message-box': '13px sans-serif',
    'small-caption': '11px sans-serif',
    'status-bar': '12px sans-serif'
  };

  /* 解析 font 簡寫：[style/variant/weight/stretch] size[/line-height] family */
  function parseFontShorthand(value) {
    var text = trim(value);
    if (hasOwn(SYSTEM_FONTS, lower(text))) {
      text = SYSTEM_FONTS[lower(text)];
    }
    var tokens = splitValues(text);
    var style = 'normal';
    var variant = 'normal';
    var weight = 'normal';
    var stretch = 'normal';
    var size = null;
    var lineHeight = 'normal';
    var i = 0;
    for (; i < tokens.length; i++) {
      var token = tokens[i];
      var low = token.toLowerCase();
      /* size[/line-height]：size 必須是長度/百分比/尺寸關鍵字 */
      var slash = token.indexOf('/');
      var sizePart = slash === -1 ? token : token.slice(0, slash);
      if (FONT_SIZE_KEYWORDS.indexOf(sizePart.toLowerCase()) !== -1 ||
          isLengthValue(sizePart)) {
        size = sizePart;
        if (slash !== -1) {
          lineHeight = token.slice(slash + 1) || 'normal';
        } else if (tokens[i + 1] === '/') {
          lineHeight = tokens[i + 2] || 'normal';
          i += 2;
        }
        i++;
        break;
      }
      if (low === 'italic' || low === 'oblique') {
        style = low;
        /* oblique 10deg */
        if (low === 'oblique' && tokens[i + 1] && parseAngle(tokens[i + 1]) !== null) {
          style = 'oblique ' + tokens[i + 1];
          i++;
        }
      } else if (low === 'small-caps') {
        variant = low;
      } else if (FONT_WEIGHT_KEYWORDS.indexOf(low) !== -1 ||
                 /^[1-9]00$/.test(low) || /^[1-9]\d{0,3}$/.test(low)) {
        weight = low;
      } else if (FONT_STRETCH_KEYWORDS.indexOf(low) !== -1 ||
                 parsePercentage(low) !== null) {
        stretch = low;
      } else if (low === 'normal') {
        /* normal 可代表多個欄位，忽略 */
      } else {
        return null;
      }
    }
    if (!size) return null;
    var family = tokens.slice(i).join(' ');
    if (!family) return null;
    return {
      style: style,
      variant: variant,
      weight: weight,
      stretch: stretch,
      size: size,
      lineHeight: lineHeight,
      family: family
    };
  }

  function expandFont(value) {
    var font = parseFontShorthand(value);
    if (!font) return [];
    return declList([
      ['font-style', font.style],
      ['font-variant', font.variant],
      ['font-weight', font.weight],
      ['font-stretch', font.stretch],
      ['font-size', font.size],
      ['line-height', font.lineHeight],
      ['font-family', font.family]
    ]);
  }

  function expandFlex(value) {
    var text = lower(value);
    if (text === 'none') {
      return declList([['flex-grow', '0'], ['flex-shrink', '0'], ['flex-basis', 'auto']]);
    }
    if (text === 'auto') {
      return declList([['flex-grow', '1'], ['flex-shrink', '1'], ['flex-basis', 'auto']]);
    }
    if (text === 'initial') {
      return declList([['flex-grow', '0'], ['flex-shrink', '1'], ['flex-basis', 'auto']]);
    }
    var tokens = splitValues(value);
    var numbers = [];
    var basis = null;
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      var low = token.toLowerCase();
      if (parseNumberValue(token) !== null && numbers.length < 2 && basis === null) {
        numbers.push(token);
      } else if (low === 'auto' || low === 'content' || low === 'max-content' ||
                 low === 'min-content' || low === 'fit-content' || isLengthValue(token)) {
        if (basis !== null) return [];
        basis = token;
      } else {
        return [];
      }
    }
    if (!numbers.length && basis === null) return [];
    var grow = numbers.length > 0 ? numbers[0] : '1';
    var shrink = numbers.length > 1 ? numbers[1] : '1';
    if (basis === null) basis = '0%';
    return declList([
      ['flex-grow', grow],
      ['flex-shrink', shrink],
      ['flex-basis', basis]
    ]);
  }

  function expandFlexFlow(value) {
    var tokens = splitValues(lower(value));
    var direction = 'row';
    var wrap = 'nowrap';
    var directions = ['row', 'row-reverse', 'column', 'column-reverse'];
    var wraps = ['nowrap', 'wrap', 'wrap-reverse'];
    var seenDirection = false;
    var seenWrap = false;
    for (var i = 0; i < tokens.length; i++) {
      if (directions.indexOf(tokens[i]) !== -1) {
        if (seenDirection) return [];
        direction = tokens[i];
        seenDirection = true;
      } else if (wraps.indexOf(tokens[i]) !== -1) {
        if (seenWrap) return [];
        wrap = tokens[i];
        seenWrap = true;
      } else {
        return [];
      }
    }
    return declList([['flex-direction', direction], ['flex-wrap', wrap]]);
  }

  function expandListStyle(value) {
    var tokens = splitValues(value);
    var type = null;
    var position = null;
    var image = null;
    var noneCount = 0;
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      var low = token.toLowerCase();
      if (low === 'inside' || low === 'outside') {
        if (position !== null) return [];
        position = low;
      } else if (low === 'none') {
        noneCount++;
      } else if (isImageValue(token) || /^symbols\(/.test(low)) {
        if (image !== null) return [];
        image = token;
      } else if (/^["']/.test(token)) {
        if (type !== null) return [];
        type = token;
      } else {
        if (type !== null) return [];
        type = token;
      }
    }
    if (noneCount === 1) {
      if (type === null && image === null) {
        type = 'none';
        image = 'none';
      } else if (type === null) {
        type = 'none';
      } else if (image === null) {
        image = 'none';
      } else {
        return [];
      }
    } else if (noneCount > 1) {
      return [];
    }
    return declList([
      ['list-style-type', type === null ? 'disc' : type],
      ['list-style-position', position === null ? 'outside' : position],
      ['list-style-image', image === null ? 'none' : image]
    ]);
  }

  function expandTextDecoration(value) {
    var tokens = splitValues(value);
    var lines = [];
    var style = 'solid';
    var color = 'currentColor';
    var thickness = 'auto';
    var lineKeywords = ['underline', 'overline', 'line-through', 'blink', 'none'];
    var styleKeywords = ['solid', 'double', 'dotted', 'dashed', 'wavy'];
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      var low = token.toLowerCase();
      if (lineKeywords.indexOf(low) !== -1) {
        lines.push(low);
      } else if (styleKeywords.indexOf(low) !== -1) {
        style = low;
      } else if (low === 'auto' || low === 'from-font' || isLengthValue(token)) {
        thickness = token;
      } else if (parseColor(token) !== null) {
        color = token;
      } else {
        return [];
      }
    }
    if (lines.indexOf('none') !== -1 && lines.length > 1) return [];
    return declList([
      ['text-decoration-line', lines.length ? lines.join(' ') : 'none'],
      ['text-decoration-style', style],
      ['text-decoration-color', color],
      ['text-decoration-thickness', thickness]
    ]);
  }

  function expandOutline(value) {
    var text = lower(value);
    if (text === 'none') {
      return declList([
        ['outline-width', 'medium'],
        ['outline-style', 'none'],
        ['outline-color', 'currentColor']
      ]);
    }
    var parts = parseBorderComponents(value);
    if (!parts) return [];
    return declList([
      ['outline-width', parts.width],
      ['outline-style', parts.style],
      ['outline-color', parts.color]
    ]);
  }

  function expandColumns(value) {
    var tokens = splitValues(value);
    var width = 'auto';
    var count = 'auto';
    var seenWidth = false;
    var seenCount = false;
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      var low = token.toLowerCase();
      if (low === 'auto') {
        /* auto 可填任一未定欄位 */
        if (!seenWidth) seenWidth = true;
        else if (!seenCount) seenCount = true;
        else return [];
      } else if (/^\d+$/.test(token)) {
        if (seenCount) return [];
        count = token;
        seenCount = true;
      } else if (isLengthValue(token)) {
        if (seenWidth) return [];
        width = token;
        seenWidth = true;
      } else {
        return [];
      }
    }
    return declList([['column-width', width], ['column-count', count]]);
  }

  function expandTransition(value) {
    var items = parseTransition(value);
    if (!items) return [];
    return declList([
      ['transition-property', items.map(function (t) { return t.property; }).join(', ')],
      ['transition-duration', items.map(function (t) { return formatTime(t.duration); }).join(', ')],
      ['transition-timing-function', items.map(function (t) { return t.timingText; }).join(', ')],
      ['transition-delay', items.map(function (t) { return formatTime(t.delay); }).join(', ')]
    ]);
  }

  function expandAnimation(value) {
    var items = parseAnimation(value);
    if (!items) return [];
    return declList([
      ['animation-name', items.map(function (a) { return a.name; }).join(', ')],
      ['animation-duration', items.map(function (a) { return formatTime(a.duration); }).join(', ')],
      ['animation-timing-function', items.map(function (a) { return a.timingText; }).join(', ')],
      ['animation-delay', items.map(function (a) { return formatTime(a.delay); }).join(', ')],
      ['animation-iteration-count', items.map(function (a) {
        return a.iterationCount === Infinity ? 'infinite' : formatNumber(a.iterationCount);
      }).join(', ')],
      ['animation-direction', items.map(function (a) { return a.direction; }).join(', ')],
      ['animation-fill-mode', items.map(function (a) { return a.fillMode; }).join(', ')],
      ['animation-play-state', items.map(function (a) { return a.playState; }).join(', ')]
    ]);
  }

  function expandGridTemplate(value, includeAuto) {
    var text = trim(value);
    var low = lower(text);
    var columns = 'none';
    var rows = 'none';
    var areas = 'none';
    if (low !== 'none') {
      var slash = indexOfTopLevel(text, '/');
      if (slash !== -1) {
        rows = trim(text.slice(0, slash)) || 'none';
        columns = trim(text.slice(slash + 1)) || 'none';
        /* rows 部分可能含 areas 字串與軌道尺寸混合，近似保留 */
        var areaStrings = rows.match(/"[^"]*"|'[^']*'/g);
        if (areaStrings) {
          areas = areaStrings.join(' ');
          rows = trim(rows.replace(/"[^"]*"|'[^']*'/g, ' ')) || 'none';
          rows = rows.replace(/\s+/g, ' ');
          if (rows === 'none' && areaStrings.length) {
            rows = areaStrings.map(function () { return 'auto'; }).join(' ');
          }
        }
      } else if (/^["']/.test(text)) {
        var strings = text.match(/"[^"]*"|'[^']*'/g) || [];
        areas = strings.join(' ');
        rows = strings.map(function () { return 'auto'; }).join(' ') || 'none';
      } else {
        rows = text;
      }
    }
    var out = declList([
      ['grid-template-columns', columns],
      ['grid-template-rows', rows],
      ['grid-template-areas', areas]
    ]);
    if (includeAuto) {
      out.push({ property: 'grid-auto-columns', value: 'auto' });
      out.push({ property: 'grid-auto-rows', value: 'auto' });
      out.push({ property: 'grid-auto-flow', value: 'row' });
    }
    return out;
  }

  function expandGridLine(names, value) {
    var parts = splitTopLevel(value, '/').map(trim);
    if (parts.length > 2 || !parts[0]) return [];
    return declList([
      [names[0], parts[0]],
      [names[1], parts.length === 2 && parts[1] ? parts[1] : 'auto']
    ]);
  }

  function expandGridArea(value) {
    var parts = splitTopLevel(value, '/').map(trim);
    if (parts.length === 1) {
      /* 單一名稱：四邊都用該名稱 (具名區域) */
      return declList([
        ['grid-row-start', parts[0]],
        ['grid-column-start', parts[0]],
        ['grid-row-end', parts[0]],
        ['grid-column-end', parts[0]]
      ]);
    }
    if (parts.length > 4) return [];
    var names = ['grid-row-start', 'grid-column-start', 'grid-row-end', 'grid-column-end'];
    return names.map(function (name, i) {
      return { property: name, value: parts[i] || 'auto' };
    });
  }

  /* expandDeclaration(property, value) -> [{property, value}] */
  function expandDeclaration(property, value) {
    var prop = normalizePropertyName(property);
    var val = trim(value);
    if (prop.slice(0, 2) === '--') {
      return [{ property: prop, value: val }];
    }
    var standard = unprefixedProperty(prop);

    if (isCssWideKeyword(val) || containsVar(val)) {
      if (standard === 'all') {
        return shorthandLonghands('all').map(function (name) {
          return { property: name, value: val };
        });
      }
      if (SHORTHAND_LONGHANDS[standard]) {
        return SHORTHAND_LONGHANDS[standard].map(function (name) {
          return { property: name, value: val };
        });
      }
      return [{ property: standard, value: val }];
    }

    switch (standard) {
      case 'margin':
      case 'padding':
      case 'scroll-margin':
      case 'scroll-padding':
        return expandBoxShorthand(standard, val);
      case 'inset':
        return expandBoxShorthand('inset', val);
      case 'border-width':
        return expandBoxShorthand('border', val, '-width');
      case 'border-style':
        return expandBoxShorthand('border', val, '-style');
      case 'border-color':
        return expandBoxShorthand('border', val, '-color');
      case 'margin-inline':
        return expandPairShorthand(['margin-inline-start', 'margin-inline-end'], val);
      case 'margin-block':
        return expandPairShorthand(['margin-block-start', 'margin-block-end'], val);
      case 'padding-inline':
        return expandPairShorthand(['padding-inline-start', 'padding-inline-end'], val);
      case 'padding-block':
        return expandPairShorthand(['padding-block-start', 'padding-block-end'], val);
      case 'inset-inline':
        return expandPairShorthand(['inset-inline-start', 'inset-inline-end'], val);
      case 'inset-block':
        return expandPairShorthand(['inset-block-start', 'inset-block-end'], val);
      case 'border-inline-width':
        return expandPairShorthand(
          ['border-inline-start-width', 'border-inline-end-width'], val);
      case 'border-block-width':
        return expandPairShorthand(
          ['border-block-start-width', 'border-block-end-width'], val);
      case 'border-inline-style':
        return expandPairShorthand(
          ['border-inline-start-style', 'border-inline-end-style'], val);
      case 'border-block-style':
        return expandPairShorthand(
          ['border-block-start-style', 'border-block-end-style'], val);
      case 'border-inline-color':
        return expandPairShorthand(
          ['border-inline-start-color', 'border-inline-end-color'], val);
      case 'border-block-color':
        return expandPairShorthand(
          ['border-block-start-color', 'border-block-end-color'], val);
      case 'border':
        return expandBorderAll(val);
      case 'border-top':
        return expandBorderSide('top', val);
      case 'border-right':
        return expandBorderSide('right', val);
      case 'border-bottom':
        return expandBorderSide('bottom', val);
      case 'border-left':
        return expandBorderSide('left', val);
      case 'border-inline':
        return expandBorderLogical('inline', val);
      case 'border-block':
        return expandBorderLogical('block', val);
      case 'border-inline-start':
        return expandBorderLogical('inline-start', val);
      case 'border-inline-end':
        return expandBorderLogical('inline-end', val);
      case 'border-block-start':
        return expandBorderLogical('block-start', val);
      case 'border-block-end':
        return expandBorderLogical('block-end', val);
      case 'border-radius':
        return expandBorderRadius(val);
      case 'background':
        return expandBackground(val);
      case 'background-position': {
        var layers = splitTopLevel(val, ',').map(trim);
        var xs = [];
        var ys = [];
        for (var i = 0; i < layers.length; i++) {
          var position = parseBackgroundPosition(layers[i]);
          if (!position) return [];
          xs.push(position.x);
          ys.push(position.y);
        }
        return declList([
          ['background-position-x', xs.join(', ')],
          ['background-position-y', ys.join(', ')]
        ]);
      }
      case 'font':
        return expandFont(val);
      case 'flex':
        return expandFlex(val);
      case 'flex-flow':
        return expandFlexFlow(val);
      case 'gap':
      case 'grid-gap':
        return expandPairShorthand(['row-gap', 'column-gap'], val);
      case 'grid-row-gap':
        return declList([['row-gap', val]]);
      case 'grid-column-gap':
        return declList([['column-gap', val]]);
      case 'list-style':
        return expandListStyle(val);
      case 'overflow':
        return expandPairShorthand(['overflow-x', 'overflow-y'], val);
      case 'overscroll-behavior':
        return expandPairShorthand(
          ['overscroll-behavior-x', 'overscroll-behavior-y'], val);
      case 'text-decoration':
        return expandTextDecoration(val);
      case 'outline':
        return expandOutline(val);
      case 'columns':
        return expandColumns(val);
      case 'column-rule': {
        var ruleParts = parseBorderComponents(val);
        if (!ruleParts) return [];
        return declList([
          ['column-rule-width', ruleParts.width],
          ['column-rule-style', ruleParts.style],
          ['column-rule-color', ruleParts.color]
        ]);
      }
      case 'place-items':
        return expandPairShorthand(['align-items', 'justify-items'], val);
      case 'place-content':
        return expandPairShorthand(['align-content', 'justify-content'], val);
      case 'place-self':
        return expandPairShorthand(['align-self', 'justify-self'], val);
      case 'transition':
        return expandTransition(val);
      case 'animation':
        return expandAnimation(val);
      case 'grid':
        return expandGridTemplate(val, true);
      case 'grid-template':
        return expandGridTemplate(val, false);
      case 'grid-column':
        return expandGridLine(['grid-column-start', 'grid-column-end'], val);
      case 'grid-row':
        return expandGridLine(['grid-row-start', 'grid-row-end'], val);
      case 'grid-area':
        return expandGridArea(val);
      case 'mask': {
        /* mask 簡寫近似：只取 image 圖層 */
        var maskLayers = splitTopLevel(val, ',').map(trim).filter(Boolean);
        var images = maskLayers.map(function (layerText) {
          var tokens = splitValues(layerText);
          for (var t = 0; t < tokens.length; t++) {
            if (isImageValue(tokens[t])) return tokens[t];
          }
          return 'none';
        });
        return declList([['mask-image', images.join(', ')]]);
      }
      case 'all':
        /* all 只接受 CSS-wide 關鍵字，已在上方處理 */
        return [];
      default:
        return [{ property: standard, value: val }];
    }
  }

  /* 邏輯屬性 -> 物理屬性對照 (LTR、水平書寫模式假設)。
   * cascade 套用邏輯屬性時同步寫入物理屬性，反之亦然，
   * 讓版面引擎讀任一邊都拿到值。 */
  var LOGICAL_TO_PHYSICAL = {
    'margin-inline-start': 'margin-left',
    'margin-inline-end': 'margin-right',
    'margin-block-start': 'margin-top',
    'margin-block-end': 'margin-bottom',
    'padding-inline-start': 'padding-left',
    'padding-inline-end': 'padding-right',
    'padding-block-start': 'padding-top',
    'padding-block-end': 'padding-bottom',
    'inset-inline-start': 'left',
    'inset-inline-end': 'right',
    'inset-block-start': 'top',
    'inset-block-end': 'bottom',
    'border-inline-start-width': 'border-left-width',
    'border-inline-end-width': 'border-right-width',
    'border-block-start-width': 'border-top-width',
    'border-block-end-width': 'border-bottom-width',
    'border-inline-start-style': 'border-left-style',
    'border-inline-end-style': 'border-right-style',
    'border-block-start-style': 'border-top-style',
    'border-block-end-style': 'border-bottom-style',
    'border-inline-start-color': 'border-left-color',
    'border-inline-end-color': 'border-right-color',
    'border-block-start-color': 'border-top-color',
    'border-block-end-color': 'border-bottom-color',
    'inline-size': 'width',
    'block-size': 'height',
    'min-inline-size': 'min-width',
    'min-block-size': 'min-height',
    'max-inline-size': 'max-width',
    'max-block-size': 'max-height'
  };

  var PHYSICAL_TO_LOGICAL = {};
  Object.keys(LOGICAL_TO_PHYSICAL).forEach(function (logical) {
    PHYSICAL_TO_LOGICAL[LOGICAL_TO_PHYSICAL[logical]] = logical;
  });

  /* ================================================================
   * 13. 複合值解析：漸層、transform、陰影、transition/animation、
   *     字型清單、grid 軌道、content、filter、clip-path
   *     供版面與繪製引擎直接取用結構化資料。
   * ================================================================ */

  function parseColorStop(text) {
    var tokens = splitValues(trim(text));
    if (!tokens.length) return null;
    /* 單獨的位置 = 色彩插值提示 (color hint) */
    if (tokens.length === 1 &&
        (parsePercentage(tokens[0]) !== null || isLengthValue(tokens[0])) &&
        parseColor(tokens[0]) === null) {
      return { hint: true, color: null, colorText: null, position: tokens[0] };
    }
    var color = parseColor(tokens[0]);
    if (color === null) return null;
    var positions = tokens.slice(1);
    if (positions.length > 2) return null;
    return {
      hint: false,
      color: color,
      colorText: tokens[0],
      position: positions.length > 0 ? positions[0] : null,
      position2: positions.length > 1 ? positions[1] : null
    };
  }

  /* parseGradient(str) ->
   * {type:'linear'|'radial'|'conic', repeating, angle, direction,
   *  shape, size, position, stops:[{color, colorText, position, position2}]}
   * 或 null。角度以度數表示 (0=向上、90=向右，比照 CSS)。 */
  function parseGradient(str) {
    var fn = parseFunction(str);
    if (!fn) return null;
    var name = fn.name;
    var repeating = false;
    if (name.indexOf('repeating-') === 0) {
      repeating = true;
      name = name.slice('repeating-'.length);
    }
    if (name !== 'linear-gradient' && name !== 'radial-gradient' &&
        name !== 'conic-gradient') {
      return null;
    }
    var type = name.replace('-gradient', '');
    var args = splitTopLevel(fn.args, ',').map(trim).filter(Boolean);
    if (!args.length) return null;

    var gradient = {
      type: type,
      repeating: repeating,
      angle: type === 'linear' ? 180 : 0,
      direction: null,
      shape: null,
      size: null,
      position: null,
      stops: []
    };

    var startIndex = 0;
    var first = args[0];
    var firstLow = lower(first);

    if (type === 'linear') {
      if (/^to\s/.test(firstLow)) {
        var sides = firstLow.replace(/^to\s+/, '').split(/\s+/);
        var angleMap = {
          'top': 0, 'right': 90, 'bottom': 180, 'left': 270,
          'top right': 45, 'right top': 45,
          'bottom right': 135, 'right bottom': 135,
          'bottom left': 225, 'left bottom': 225,
          'top left': 315, 'left top': 315
        };
        var key = sides.join(' ');
        if (!hasOwn(angleMap, key)) return null;
        gradient.angle = angleMap[key];
        gradient.direction = firstLow;
        startIndex = 1;
      } else if (parseAngle(first) !== null &&
                 /^-?[\d.]+(deg|grad|rad|turn)$/i.test(first)) {
        gradient.angle = ((parseAngle(first) % 360) + 360) % 360;
        gradient.direction = first;
        startIndex = 1;
      }
    } else if (type === 'radial') {
      /* [shape] [size] [at position] 或僅 position/size */
      var shapeWords = ['circle', 'ellipse'];
      var sizeWords = ['closest-side', 'farthest-side', 'closest-corner',
        'farthest-corner'];
      var firstTokens = splitValues(first);
      var looksLikePrelude = firstTokens.some(function (token) {
        var low = token.toLowerCase();
        return shapeWords.indexOf(low) !== -1 ||
          sizeWords.indexOf(low) !== -1 || low === 'at';
      }) || (parseColorStop(first) === null && firstTokens.length > 0 &&
            parseColor(firstTokens[0]) === null);
      if (looksLikePrelude) {
        var atIndex = firstLow.indexOf(' at ');
        var beforeAt = atIndex === -1 ? first : first.slice(0, atIndex);
        if (atIndex !== -1) {
          gradient.position = parseBackgroundPosition(
            trim(first.slice(atIndex + 4)));
        }
        splitValues(beforeAt).forEach(function (token) {
          var low = token.toLowerCase();
          if (shapeWords.indexOf(low) !== -1) gradient.shape = low;
          else if (sizeWords.indexOf(low) !== -1) gradient.size = low;
          else if (isLengthValue(token)) {
            gradient.size = gradient.size ? gradient.size + ' ' + token : token;
          }
        });
        if (!gradient.shape) {
          gradient.shape = gradient.size && splitValues(gradient.size).length === 2
            ? 'ellipse' : 'ellipse';
        }
        if (!gradient.size) gradient.size = 'farthest-corner';
        startIndex = 1;
      } else {
        gradient.shape = 'ellipse';
        gradient.size = 'farthest-corner';
      }
    } else if (type === 'conic') {
      if (/^from\s/i.test(firstLow) || /\bat\s/i.test(firstLow)) {
        var fromMatch = /from\s+(\S+)/i.exec(first);
        if (fromMatch) {
          var fromAngle = parseAngle(fromMatch[1]);
          gradient.angle = fromAngle === null ? 0 : fromAngle;
        }
        var atMatch = /\bat\s+([\s\S]+)$/i.exec(first);
        if (atMatch) {
          gradient.position = parseBackgroundPosition(trim(atMatch[1]));
        }
        startIndex = 1;
      }
    }

    for (var i = startIndex; i < args.length; i++) {
      var stop = parseColorStop(args[i]);
      if (!stop) return null;
      gradient.stops.push(stop);
    }
    if (gradient.stops.filter(function (s) { return !s.hint; }).length < 2) {
      return null;
    }
    /* 補齊未指定位置的色標：首 0%、尾 100%、中間均分 */
    assignGradientStopPositions(gradient.stops);
    return gradient;
  }

  function assignGradientStopPositions(stops) {
    var solid = stops.filter(function (s) { return !s.hint; });
    solid.forEach(function (stop, idx) {
      if (stop.position === null) {
        if (idx === 0) stop.position = '0%';
        else if (idx === solid.length - 1) stop.position = '100%';
      }
    });
    var i = 0;
    while (i < solid.length) {
      if (solid[i].position !== null) {
        i++;
        continue;
      }
      var j = i;
      while (j < solid.length && solid[j].position === null) j++;
      var startPct = parsePercentage(solid[i - 1].position);
      var endPct = j < solid.length ? parsePercentage(solid[j].position) : 100;
      if (startPct !== null && endPct !== null) {
        var span = j - (i - 1);
        for (var k = i; k < j; k++) {
          var pct = startPct + (endPct - startPct) * ((k - (i - 1)) / span);
          solid[k].position = formatNumber(roundTo(pct, 2)) + '%';
        }
      }
      i = j;
    }
  }

  function isGradientValue(str) {
    return parseGradient(str) !== null;
  }

  /* 在漸層 t (0-1) 處取色 (線性插值，忽略 hint 與長度位置)。 */
  function gradientColorAt(gradient, t) {
    var stops = gradient.stops.filter(function (s) { return !s.hint; });
    if (!stops.length) return makeColor(0, 0, 0, 0);
    var positioned = stops.map(function (stop) {
      var pct = parsePercentage(stop.position);
      return {
        color: stop.color,
        at: pct === null ? 0 : pct / 100
      };
    });
    if (t <= positioned[0].at) return positioned[0].color;
    for (var i = 1; i < positioned.length; i++) {
      if (t <= positioned[i].at) {
        var span = positioned[i].at - positioned[i - 1].at;
        var local = span === 0 ? 1 : (t - positioned[i - 1].at) / span;
        return interpolateColor(positioned[i - 1].color, positioned[i].color, local);
      }
    }
    return positioned[positioned.length - 1].color;
  }

  /* parseTransform(str) -> [{name, args:[原始字串], numbers:[數值]}] | null
   * 'none' 回空陣列。 */
  function parseTransform(str) {
    var text = trim(str);
    if (lower(text) === 'none' || text === '') return [];
    var functions = [];
    var pos = 0;
    while (pos < text.length) {
      while (pos < text.length && isWhitespace(text[pos])) pos++;
      if (pos >= text.length) break;
      var nameMatch = /^[a-zA-Z][a-zA-Z0-9]*/.exec(text.slice(pos));
      if (!nameMatch) return null;
      var name = nameMatch[0];
      pos += name.length;
      while (pos < text.length && isWhitespace(text[pos])) pos++;
      if (text[pos] !== '(') return null;
      var end = scanParens(text, pos);
      if (text[end - 1] !== ')') return null;
      var argText = text.slice(pos + 1, end - 1);
      var args = argText.indexOf(',') !== -1
        ? splitTopLevel(argText, ',').map(trim).filter(Boolean)
        : splitValues(argText);
      functions.push({
        name: name,
        args: args,
        numbers: args.map(function (arg) {
          var n = parseFloat(arg);
          return isNaN(n) ? null : n;
        })
      });
      pos = end;
    }
    return functions;
  }

  /* 把 2D transform 清單合成矩陣 [a, b, c, d, e, f]
   * (x' = a*x + c*y + e, y' = b*x + d*y + f)。
   * ctx 供 translate 的長度換算；3D 函式近似取 2D 投影。 */
  function transformToMatrix(transform, ctx) {
    var list = typeof transform === 'string' ? parseTransform(transform) : transform;
    if (!list) return null;
    var matrix = [1, 0, 0, 1, 0, 0];
    function multiply(m2) {
      var m1 = matrix;
      matrix = [
        m1[0] * m2[0] + m1[2] * m2[1],
        m1[1] * m2[0] + m1[3] * m2[1],
        m1[0] * m2[2] + m1[2] * m2[3],
        m1[1] * m2[2] + m1[3] * m2[3],
        m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
        m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
      ];
    }
    function lengthArg(arg, percentBase) {
      var lengthCtx = {};
      var base = normalizeLengthCtx(ctx);
      lengthCtx.fontSize = base.fontSize;
      lengthCtx.rootFontSize = base.rootFontSize;
      lengthCtx.viewportW = base.viewportW;
      lengthCtx.viewportH = base.viewportH;
      lengthCtx.percentBase = percentBase !== undefined ? percentBase : base.percentBase;
      var value = parseLength(arg, lengthCtx);
      return value === null ? 0 : value;
    }
    var percentBaseX = ctx && typeof ctx.percentBaseX === 'number' ? ctx.percentBaseX : undefined;
    var percentBaseY = ctx && typeof ctx.percentBaseY === 'number' ? ctx.percentBaseY : undefined;

    list.forEach(function (fn) {
      var name = fn.name.toLowerCase();
      var args = fn.args;
      var nums = fn.numbers;
      switch (name) {
        case 'matrix':
          if (nums.length === 6) multiply(nums.slice());
          break;
        case 'matrix3d':
          if (nums.length === 16) {
            multiply([nums[0], nums[1], nums[4], nums[5], nums[12], nums[13]]);
          }
          break;
        case 'translate':
          multiply([1, 0, 0, 1,
            lengthArg(args[0], percentBaseX),
            args.length > 1 ? lengthArg(args[1], percentBaseY) : 0]);
          break;
        case 'translatex':
          multiply([1, 0, 0, 1, lengthArg(args[0], percentBaseX), 0]);
          break;
        case 'translatey':
          multiply([1, 0, 0, 1, 0, lengthArg(args[0], percentBaseY)]);
          break;
        case 'translatez':
        case 'translate3d':
          if (name === 'translate3d') {
            multiply([1, 0, 0, 1,
              lengthArg(args[0], percentBaseX),
              args.length > 1 ? lengthArg(args[1], percentBaseY) : 0]);
          }
          break;
        case 'scale': {
          var sx = nums[0] === null ? 1 : nums[0];
          var sy = nums.length > 1 && nums[1] !== null ? nums[1] : sx;
          multiply([sx, 0, 0, sy, 0, 0]);
          break;
        }
        case 'scalex':
          multiply([nums[0] || 1, 0, 0, 1, 0, 0]);
          break;
        case 'scaley':
          multiply([1, 0, 0, nums[0] || 1, 0, 0]);
          break;
        case 'scalez':
          break;
        case 'scale3d':
          multiply([nums[0] || 1, 0, 0, nums[1] || 1, 0, 0]);
          break;
        case 'rotate':
        case 'rotatez': {
          var degrees = parseAngle(args[0]) || 0;
          var rad = degrees * Math.PI / 180;
          var cos = Math.cos(rad);
          var sin = Math.sin(rad);
          multiply([cos, sin, -sin, cos, 0, 0]);
          break;
        }
        case 'rotatex': {
          var rx = (parseAngle(args[0]) || 0) * Math.PI / 180;
          multiply([1, 0, 0, Math.cos(rx), 0, 0]);
          break;
        }
        case 'rotatey': {
          var ry = (parseAngle(args[0]) || 0) * Math.PI / 180;
          multiply([Math.cos(ry), 0, 0, 1, 0, 0]);
          break;
        }
        case 'rotate3d':
          /* 近似：僅處理繞 z 軸 */
          if (nums[0] === 0 && nums[1] === 0 && nums[2] !== 0) {
            var rz = (parseAngle(args[3]) || 0) * Math.PI / 180;
            multiply([Math.cos(rz), Math.sin(rz), -Math.sin(rz), Math.cos(rz), 0, 0]);
          }
          break;
        case 'skew': {
          var ax = (parseAngle(args[0]) || 0) * Math.PI / 180;
          var ay = args.length > 1 ? (parseAngle(args[1]) || 0) * Math.PI / 180 : 0;
          multiply([1, Math.tan(ay), Math.tan(ax), 1, 0, 0]);
          break;
        }
        case 'skewx': {
          var sxAngle = (parseAngle(args[0]) || 0) * Math.PI / 180;
          multiply([1, 0, Math.tan(sxAngle), 1, 0, 0]);
          break;
        }
        case 'skewy': {
          var syAngle = (parseAngle(args[0]) || 0) * Math.PI / 180;
          multiply([1, Math.tan(syAngle), 0, 1, 0, 0]);
          break;
        }
        case 'perspective':
          break;
        default:
          break;
      }
    });
    return matrix;
  }

  function matrixToCss(matrix) {
    return 'matrix(' + matrix.map(function (n) {
      return formatNumber(roundTo(n, 6));
    }).join(', ') + ')';
  }

  /* parseShadow(str, ctx?) -> [{inset, offsetX, offsetY, blur, spread,
   * color, colorText}] (長度已換算 px 數字)；'none' 回 []，不合法回 null。
   * box-shadow 與 text-shadow 共用 (text-shadow 無 inset/spread)。 */
  function parseShadow(str, ctx) {
    var text = trim(str);
    if (lower(text) === 'none' || text === '') return [];
    var layers = splitTopLevel(text, ',').map(trim).filter(Boolean);
    var shadows = [];
    for (var i = 0; i < layers.length; i++) {
      var tokens = splitValues(layers[i]);
      var inset = false;
      var lengths = [];
      var color = null;
      var colorText = null;
      var valid = true;
      tokens.forEach(function (token) {
        var low = token.toLowerCase();
        if (low === 'inset') {
          inset = true;
        } else if (isLengthValue(token)) {
          lengths.push(token);
        } else if (parseColor(token) !== null) {
          color = parseColor(token);
          colorText = token;
        } else {
          valid = false;
        }
      });
      if (!valid || lengths.length < 2 || lengths.length > 4) return null;
      function toPx(token) {
        if (token === undefined) return 0;
        var value = parseLength(token, ctx);
        return value === null ? 0 : value;
      }
      shadows.push({
        inset: inset,
        offsetX: toPx(lengths[0]),
        offsetY: toPx(lengths[1]),
        blur: Math.max(0, toPx(lengths[2])),
        spread: toPx(lengths[3]),
        color: color,
        colorText: colorText
      });
    }
    return shadows;
  }

  /* parseTransition(str) -> [{property, duration, delay, timing, timingText}]
   * 時間單位為秒。 */
  function parseTransition(str) {
    var text = trim(str);
    if (!text) return null;
    var items = splitTopLevel(text, ',').map(trim).filter(Boolean);
    var transitions = [];
    for (var i = 0; i < items.length; i++) {
      var tokens = splitValues(items[i]);
      var transition = {
        property: 'all',
        duration: 0,
        delay: 0,
        timing: parseTimingFunction('ease'),
        timingText: 'ease'
      };
      var timesSeen = 0;
      var propertySeen = false;
      var valid = true;
      tokens.forEach(function (token) {
        var low = token.toLowerCase();
        var time = parseTime(token);
        if (time !== null && /(ms|s)$/.test(low)) {
          if (timesSeen === 0) transition.duration = Math.max(0, time);
          else if (timesSeen === 1) transition.delay = time;
          else valid = false;
          timesSeen++;
        } else if (parseTimingFunction(token) !== null) {
          transition.timing = parseTimingFunction(token);
          transition.timingText = token;
        } else if (/^-?[a-z_][a-z0-9_-]*$/i.test(token) || token.slice(0, 2) === '--') {
          if (propertySeen) valid = false;
          transition.property = lower(token) === 'none' ? 'none' : normalizePropertyName(token);
          propertySeen = true;
        } else {
          valid = false;
        }
      });
      if (!valid) return null;
      transitions.push(transition);
    }
    return transitions;
  }

  var ANIMATION_DIRECTIONS = ['normal', 'reverse', 'alternate', 'alternate-reverse'];
  var ANIMATION_FILL_MODES = ['none', 'forwards', 'backwards', 'both'];
  var ANIMATION_PLAY_STATES = ['running', 'paused'];

  /* parseAnimation(str) -> [{name, duration, delay, timing, timingText,
   * iterationCount, direction, fillMode, playState}] */
  function parseAnimation(str) {
    var text = trim(str);
    if (!text) return null;
    var items = splitTopLevel(text, ',').map(trim).filter(Boolean);
    var animations = [];
    for (var i = 0; i < items.length; i++) {
      var tokens = splitValues(items[i]);
      var animation = {
        name: 'none',
        duration: 0,
        delay: 0,
        timing: parseTimingFunction('ease'),
        timingText: 'ease',
        iterationCount: 1,
        direction: 'normal',
        fillMode: 'none',
        playState: 'running'
      };
      var timesSeen = 0;
      var nameSeen = false;
      var valid = true;
      tokens.forEach(function (token) {
        var low = token.toLowerCase();
        var time = parseTime(token);
        if (time !== null && /(ms|s)$/.test(low)) {
          if (timesSeen === 0) animation.duration = Math.max(0, time);
          else if (timesSeen === 1) animation.delay = time;
          else valid = false;
          timesSeen++;
        } else if (low === 'infinite') {
          animation.iterationCount = Infinity;
        } else if (parseNumberValue(token) !== null) {
          animation.iterationCount = Math.max(0, parseNumberValue(token));
        } else if (ANIMATION_DIRECTIONS.indexOf(low) !== -1) {
          animation.direction = low;
        } else if (ANIMATION_PLAY_STATES.indexOf(low) !== -1) {
          animation.playState = low;
        } else if (parseTimingFunction(token) !== null &&
                   low !== 'none') {
          animation.timing = parseTimingFunction(token);
          animation.timingText = token;
        } else if (ANIMATION_FILL_MODES.indexOf(low) !== -1 && low !== 'none') {
          animation.fillMode = low;
        } else if (low === 'none') {
          /* none 可為 name 或 fill-mode；優先當 name */
          if (!nameSeen) {
            animation.name = 'none';
            nameSeen = true;
          } else {
            animation.fillMode = 'none';
          }
        } else if (/^["']/.test(token)) {
          if (nameSeen) valid = false;
          animation.name = unquote(token);
          nameSeen = true;
        } else if (/^-?[a-z_][a-z0-9_-]*$/i.test(token)) {
          if (nameSeen) valid = false;
          animation.name = token;
          nameSeen = true;
        } else {
          valid = false;
        }
      });
      if (!valid) return null;
      animations.push(animation);
    }
    return animations;
  }

  var GENERIC_FONT_FAMILIES = ['serif', 'sans-serif', 'monospace', 'cursive',
    'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace',
    'ui-rounded', 'math', 'emoji', 'fangsong'];

  /* parseFontFamily(str) -> [{name, generic}] */
  function parseFontFamily(str) {
    return splitTopLevel(String(str), ',').map(trim).filter(Boolean).map(function (part) {
      var name = unquote(part).replace(/\s+/g, ' ');
      return {
        name: name,
        generic: GENERIC_FONT_FAMILIES.indexOf(name.toLowerCase()) !== -1
      };
    });
  }

  function fontFamilyToCss(families) {
    return families.map(function (family) {
      var name = typeof family === 'string' ? family : family.name;
      if (GENERIC_FONT_FAMILIES.indexOf(name.toLowerCase()) !== -1) return name;
      return /^[a-zA-Z-][a-zA-Z0-9-]*$/.test(name) ? name : quoteCssString(name);
    }).join(', ');
  }

  /* parseGridTrackList(str) -> 軌道與線名清單：
   * [{type:'track', size:'1fr'|'100px'|'auto'|..., min, max} |
   *  {type:'line-names', names:[...]}]
   * repeat(n, ...) 會展開 (上限 100 次)，auto-fill/auto-fit 保留標記。 */
  function parseGridTrackList(str) {
    var text = trim(str);
    if (!text || lower(text) === 'none') return [];
    var tokens = splitValues(text);
    var result = [];

    function pushTrack(token) {
      var low = lower(token);
      if (token[0] === '[' && token[token.length - 1] === ']') {
        result.push({
          type: 'line-names',
          names: token.slice(1, -1).split(/\s+/).filter(Boolean)
        });
        return;
      }
      var fn = parseFunction(token);
      if (fn && fn.name === 'minmax') {
        var parts = splitTopLevel(fn.args, ',').map(trim);
        result.push({
          type: 'track',
          size: token,
          min: parts[0] || 'auto',
          max: parts[1] || 'auto'
        });
        return;
      }
      if (fn && fn.name === 'fit-content') {
        result.push({ type: 'track', size: token, min: 'auto', max: trim(fn.args) });
        return;
      }
      result.push({ type: 'track', size: token, min: null, max: null, keyword: low });
    }

    tokens.forEach(function (token) {
      var fn = parseFunction(token);
      if (fn && fn.name === 'repeat') {
        var comma = indexOfTopLevel(fn.args, ',');
        if (comma === -1) {
          pushTrack(token);
          return;
        }
        var countText = lower(trim(fn.args.slice(0, comma)));
        var trackText = trim(fn.args.slice(comma + 1));
        var innerTracks = parseGridTrackList(trackText);
        if (countText === 'auto-fill' || countText === 'auto-fit') {
          result.push({
            type: 'repeat',
            mode: countText,
            tracks: innerTracks
          });
          return;
        }
        var count = parseInt(countText, 10);
        if (isNaN(count) || count < 1) count = 1;
        count = Math.min(count, 100);
        for (var i = 0; i < count; i++) {
          innerTracks.forEach(function (track) { result.push(track); });
        }
        return;
      }
      /* [line-name] 可能與軌道黏在同一 token 外，splitValues 已分開 */
      pushTrack(token);
    });
    return result;
  }

  /* parseContent(str) -> [{type:'string'|'url'|'counter'|'counters'|
   * 'attr'|'quote'|'keyword', value, ...}]；normal/none 回單一 keyword。 */
  function parseContent(str) {
    var text = trim(str);
    var low = lower(text);
    if (low === 'normal' || low === 'none' || text === '') {
      return [{ type: 'keyword', value: low || 'normal' }];
    }
    var tokens = splitValues(text);
    return tokens.map(function (token) {
      var tokenLow = lower(token);
      if (/^["']/.test(token)) {
        return { type: 'string', value: unquote(token) };
      }
      var url = parseUrl(token);
      if (url !== null) return { type: 'url', value: url };
      var fn = parseFunction(token);
      if (fn && (fn.name === 'counter' || fn.name === 'counters')) {
        var parts = splitTopLevel(fn.args, ',').map(trim);
        return {
          type: fn.name,
          name: parts[0] || '',
          separator: fn.name === 'counters' ? unquote(parts[1] || '') : null,
          style: parts[fn.name === 'counters' ? 2 : 1] || 'decimal'
        };
      }
      if (fn && fn.name === 'attr') {
        var attrParts = splitValues(fn.args);
        return { type: 'attr', name: (attrParts[0] || '').toLowerCase() };
      }
      if (['open-quote', 'close-quote', 'no-open-quote', 'no-close-quote']
          .indexOf(tokenLow) !== -1) {
        return { type: 'quote', value: tokenLow };
      }
      return { type: 'keyword', value: tokenLow };
    });
  }

  /* parseFilter(str) -> [{name, args, amount}]；none 回 []。 */
  function parseFilter(str) {
    var text = trim(str);
    if (lower(text) === 'none' || text === '') return [];
    var tokens = splitValues(text);
    var filters = [];
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      var url = parseUrl(token);
      if (url !== null) {
        filters.push({ name: 'url', args: [url], amount: null });
        continue;
      }
      var fn = parseFunction(token);
      if (!fn) return null;
      var amount = null;
      var argText = trim(fn.args);
      if (fn.name === 'blur') {
        amount = parseLength(argText, null);
      } else if (fn.name === 'hue-rotate') {
        amount = parseAngle(argText);
      } else if (fn.name === 'drop-shadow') {
        amount = null;
      } else {
        var pct = parsePercentage(argText);
        amount = pct !== null ? pct / 100 : parseNumberValue(argText);
      }
      filters.push({
        name: fn.name,
        args: splitTopLevel(fn.args, ',').map(trim),
        amount: amount
      });
    }
    return filters;
  }

  /* parseClipPath(str) -> {type:'inset'|'circle'|'ellipse'|'polygon'|
   * 'url'|'none', ...} | null (近似) */
  function parseClipPath(str) {
    var text = trim(str);
    var low = lower(text);
    if (low === 'none' || text === '') return { type: 'none' };
    var url = parseUrl(text);
    if (url !== null) return { type: 'url', value: url };
    var fn = parseFunction(text);
    if (!fn) {
      if (['margin-box', 'border-box', 'padding-box', 'content-box',
           'fill-box', 'stroke-box', 'view-box'].indexOf(low) !== -1) {
        return { type: 'box', value: low };
      }
      return null;
    }
    if (fn.name === 'inset') {
      var roundIndex = lower(fn.args).indexOf(' round ');
      var insetText = roundIndex === -1 ? fn.args : fn.args.slice(0, roundIndex);
      var box = expandBoxValues(splitValues(trim(insetText)));
      if (!box) return null;
      return {
        type: 'inset',
        top: box[0], right: box[1], bottom: box[2], left: box[3],
        radius: roundIndex === -1 ? null : trim(fn.args.slice(roundIndex + 7))
      };
    }
    if (fn.name === 'circle' || fn.name === 'ellipse') {
      var atParts = splitTopLevel(fn.args, ' ');
      var atIndex = -1;
      var argTokens = splitValues(fn.args);
      argTokens.forEach(function (token, idx) {
        if (lower(token) === 'at') atIndex = idx;
      });
      var sizeTokens = atIndex === -1 ? argTokens : argTokens.slice(0, atIndex);
      var positionTokens = atIndex === -1 ? [] : argTokens.slice(atIndex + 1);
      return {
        type: fn.name,
        radius: sizeTokens.join(' ') || null,
        position: positionTokens.length
          ? parseBackgroundPosition(positionTokens.join(' '))
          : { x: 'center', y: 'center' }
      };
    }
    if (fn.name === 'polygon') {
      var points = splitTopLevel(fn.args, ',').map(trim).filter(Boolean)
        .filter(function (part) {
          return !/^(evenodd|nonzero)$/i.test(part);
        })
        .map(function (part) {
          var coords = splitValues(part);
          return { x: coords[0] || '0', y: coords[1] || '0' };
        });
      return { type: 'polygon', points: points };
    }
    if (fn.name === 'path') {
      return { type: 'path', value: unquote(fn.args) };
    }
    return null;
  }

  function parseAspectRatio(str) {
    var text = lower(str);
    if (text === 'auto' || text === '') return null;
    var cleaned = text.replace(/^auto\s+/, '');
    var parts = cleaned.split('/').map(trim);
    if (parts.length === 1) {
      var single = parseFloat(parts[0]);
      return isNaN(single) || single <= 0 ? null : single;
    }
    var w = parseFloat(parts[0]);
    var h = parseFloat(parts[1]);
    if (isNaN(w) || isNaN(h) || h === 0) return null;
    return w / h;
  }

  /* 計數器樣式格式化 (list-style / counter() 用)。 */
  function formatCounter(value, style) {
    var n = Math.round(value);
    switch (lower(style || 'decimal')) {
      case 'decimal-leading-zero':
        return (n < 0 ? '-' : '') + String(Math.abs(n)).padStart(2, '0');
      case 'lower-alpha':
      case 'lower-latin':
        return alphabeticCounter(n, 'abcdefghijklmnopqrstuvwxyz');
      case 'upper-alpha':
      case 'upper-latin':
        return alphabeticCounter(n, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
      case 'lower-roman':
        return romanCounter(n).toLowerCase();
      case 'upper-roman':
        return romanCounter(n);
      case 'disc':
        return '\u2022';
      case 'circle':
        return '\u25E6';
      case 'square':
        return '\u25AA';
      case 'none':
        return '';
      default:
        return String(n);
    }
  }

  function alphabeticCounter(n, alphabet) {
    if (n <= 0) return String(n);
    var out = '';
    var remaining = n;
    while (remaining > 0) {
      remaining--;
      out = alphabet[remaining % alphabet.length] + out;
      remaining = Math.floor(remaining / alphabet.length);
    }
    return out;
  }

  function romanCounter(n) {
    if (n <= 0 || n >= 4000) return String(n);
    var table = [
      [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
      [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
      [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']
    ];
    var out = '';
    var remaining = n;
    table.forEach(function (pair) {
      while (remaining >= pair[0]) {
        out += pair[1];
        remaining -= pair[0];
      }
    });
    return out;
  }

  /* ================================================================
   * 14. Cascade 與 computed style
   *     優先序 (低到高)：UA normal < 作者 normal (layer 內依序、
   *     未分層最高) < inline normal < 作者 !important (layer 順序
   *     反轉、未分層最低) < inline !important < UA !important。
   *     同層級內比 specificity，再比出現順序。
   *     HTML 表現屬性 (bgcolor/width/align...) 視為 specificity 0、
   *     順序最早的作者宣告。
   * ================================================================ */

  /* substituteVars(value, lookup) -> 代入後字串 | null (無法解析)
   * lookup(name) 回傳自訂屬性值字串，或 null/undefined 表示未定義。
   * 支援巢狀 fallback：var(--a, var(--b, red))。 */
  function substituteVars(value, lookup) {
    var s = String(value);
    var out = '';
    var i = 0;
    while (i < s.length) {
      var varIndex = findVarFunction(s, i);
      if (varIndex === -1) {
        out += s.slice(i);
        break;
      }
      out += s.slice(i, varIndex);
      var open = s.indexOf('(', varIndex);
      var end = scanParens(s, open);
      if (end > s.length || s[end - 1] !== ')') return null;
      var inner = s.slice(open + 1, end - 1);
      var comma = indexOfTopLevel(inner, ',');
      var name = trim(comma === -1 ? inner : inner.slice(0, comma));
      var fallback = comma === -1 ? null : inner.slice(comma + 1);
      if (name.slice(0, 2) !== '--') return null;
      var resolved = lookup(name);
      if (resolved === null || resolved === undefined) {
        if (fallback === null) return null;
        var substitutedFallback = substituteVars(trim(fallback), lookup);
        if (substitutedFallback === null) return null;
        out += substitutedFallback;
      } else {
        out += resolved;
      }
      i = end;
    }
    return trim(out.replace(/\s+/g, ' ')) === '' && trim(s) !== ''
      ? out
      : out;
  }

  function findVarFunction(s, from) {
    var lowerS = s.toLowerCase();
    var index = lowerS.indexOf('var(', from);
    while (index !== -1) {
      var before = index === 0 ? '' : s[index - 1];
      if (!/[a-zA-Z0-9_-]/.test(before)) return index;
      index = lowerS.indexOf('var(', index + 4);
    }
    return -1;
  }

  /* 解析元素自訂屬性：繼承值 + 自己勝出的宣告，含 var() 遞迴與循環偵測。
   * 回傳 {values: {--x: 解析後字串}, invalid: Set} */
  function resolveCustomProperties(ownWinners, inheritedValues) {
    var values = {};
    Object.keys(inheritedValues || {}).forEach(function (name) {
      values[name] = inheritedValues[name];
    });
    var invalid = new Set();
    var cache = {};

    function resolveName(name, stack) {
      if (hasOwn(cache, name)) return cache[name];
      if (stack.indexOf(name) !== -1) return null; /* 循環 */
      if (!hasOwn(ownWinners, name)) {
        return hasOwn(values, name) && !invalid.has(name) ? values[name] : null;
      }
      var raw = ownWinners[name];
      var keyword = lower(raw);
      if (keyword === 'inherit' || keyword === 'unset') {
        var inherited = hasOwn(inheritedValues || {}, name)
          ? inheritedValues[name] : null;
        cache[name] = inherited;
        return inherited;
      }
      if (keyword === 'initial') {
        cache[name] = null;
        invalid.add(name);
        return null;
      }
      var substituted = substituteVars(raw, function (refName) {
        return resolveName(refName, stack.concat([name]));
      });
      cache[name] = substituted;
      if (substituted === null) invalid.add(name);
      return substituted;
    }

    Object.keys(ownWinners).forEach(function (name) {
      var resolved = resolveName(name, []);
      if (resolved === null) {
        delete values[name];
        invalid.add(name);
      } else {
        values[name] = trim(resolved);
      }
    });
    return { values: values, invalid: invalid };
  }

  /* HTML 表現屬性 -> 宣告清單 (presentational hints)。 */
  function presentationalHints(el) {
    var hints = [];
    var tag = tagNameOf(el);
    function add(property, value) {
      if (value !== null && value !== undefined && value !== '') {
        hints.push({ property: property, value: String(value), important: false });
      }
    }
    function dimension(attr) {
      var raw = getAttr(el, attr);
      if (raw === null) return null;
      var text = trim(raw);
      if (/^\d+(\.\d+)?$/.test(text)) return text + 'px';
      if (/^\d+(\.\d+)?%$/.test(text)) return text;
      return null;
    }

    var bgcolor = getAttr(el, 'bgcolor');
    if (bgcolor && parseColor(bgcolor)) add('background-color', bgcolor);
    var background = getAttr(el, 'background');
    if (background) add('background-image', 'url(' + quoteCssString(background) + ')');

    if (tag === 'BODY') {
      var textColor = getAttr(el, 'text');
      if (textColor && parseColor(textColor)) add('color', textColor);
      var linkColor = getAttr(el, 'link');
      if (linkColor) el._linkColorHint = linkColor;
    }
    if (tag === 'FONT') {
      var fontColor = getAttr(el, 'color');
      if (fontColor && parseColor(fontColor)) add('color', fontColor);
      var face = getAttr(el, 'face');
      if (face) add('font-family', face);
      var size = getAttr(el, 'size');
      if (size) {
        var sizeMap = { '1': '10px', '2': '13px', '3': '16px', '4': '18px',
          '5': '24px', '6': '32px', '7': '48px' };
        var sizeKey = trim(size);
        if (/^[+-]/.test(sizeKey)) {
          var base = 3 + parseInt(sizeKey, 10);
          sizeKey = String(clamp(base, 1, 7));
        }
        if (sizeMap[sizeKey]) add('font-size', sizeMap[sizeKey]);
      }
    }
    if (['IMG', 'TABLE', 'TD', 'TH', 'HR', 'IFRAME', 'VIDEO', 'CANVAS',
         'EMBED', 'OBJECT', 'INPUT'].indexOf(tag) !== -1) {
      add('width', dimension('width'));
      add('height', dimension('height'));
    }
    if (tag === 'TABLE') {
      var cellspacing = getAttr(el, 'cellspacing');
      if (cellspacing && /^\d+$/.test(trim(cellspacing))) {
        add('border-spacing', trim(cellspacing) + 'px');
      }
      var border = getAttr(el, 'border');
      if (border !== null && trim(border) !== '0' && trim(border) !== '') {
        var borderWidth = /^\d+$/.test(trim(border)) ? trim(border) + 'px' : '1px';
        add('border-top-width', borderWidth);
        add('border-right-width', borderWidth);
        add('border-bottom-width', borderWidth);
        add('border-left-width', borderWidth);
        add('border-top-style', 'outset');
        add('border-right-style', 'outset');
        add('border-bottom-style', 'outset');
        add('border-left-style', 'outset');
      }
      var tableAlign = lower(getAttr(el, 'align') || '');
      if (tableAlign === 'center') {
        add('margin-left', 'auto');
        add('margin-right', 'auto');
      } else if (tableAlign === 'left' || tableAlign === 'right') {
        add('float', tableAlign);
      }
    }
    if (tag === 'TD' || tag === 'TH') {
      var cellTable = ancestorsOf(el).filter(function (ancestor) {
        return tagNameOf(ancestor) === 'TABLE';
      })[0];
      if (cellTable) {
        var cellpadding = getAttr(cellTable, 'cellpadding');
        if (cellpadding && /^\d+$/.test(trim(cellpadding))) {
          var pad = trim(cellpadding) + 'px';
          add('padding-top', pad);
          add('padding-right', pad);
          add('padding-bottom', pad);
          add('padding-left', pad);
        }
        var cellBorder = getAttr(cellTable, 'border');
        if (cellBorder !== null && trim(cellBorder) !== '0' && trim(cellBorder) !== '') {
          add('border-top-width', '1px');
          add('border-right-width', '1px');
          add('border-bottom-width', '1px');
          add('border-left-width', '1px');
          add('border-top-style', 'inset');
          add('border-right-style', 'inset');
          add('border-bottom-style', 'inset');
          add('border-left-style', 'inset');
        }
      }
      if (hasAttr(el, 'nowrap')) add('white-space', 'nowrap');
    }
    var align = lower(getAttr(el, 'align') || '');
    if (align) {
      if (tag === 'IMG' || tag === 'IFRAME' || tag === 'OBJECT' || tag === 'EMBED') {
        if (align === 'left' || align === 'right') add('float', align);
        else add('vertical-align', align);
      } else if (['left', 'right', 'center', 'justify'].indexOf(align) !== -1 &&
                 tag !== 'TABLE') {
        add('text-align', align);
      }
    }
    var valign = lower(getAttr(el, 'valign') || '');
    if (valign) add('vertical-align', valign);
    if (tag === 'CENTER') add('text-align', 'center');
    if (tag === 'HR') {
      var hrSize = getAttr(el, 'size');
      if (hrSize && /^\d+$/.test(trim(hrSize))) add('height', trim(hrSize) + 'px');
      var hrColor = getAttr(el, 'color');
      if (hrColor && parseColor(hrColor)) {
        add('background-color', hrColor);
        add('color', hrColor);
      }
      if (hasAttr(el, 'noshade')) {
        add('border-top-style', 'solid');
        add('background-color', 'rgb(128, 128, 128)');
      }
    }
    if (tag === 'UL' || tag === 'OL' || tag === 'LI') {
      var listType = lower(getAttr(el, 'type') || '');
      var typeMap = {
        'disc': 'disc', 'circle': 'circle', 'square': 'square',
        '1': 'decimal', 'a': 'lower-alpha', 'A': 'upper-alpha',
        'i': 'lower-roman', 'I': 'upper-roman'
      };
      var rawType = getAttr(el, 'type') || '';
      if (typeMap[rawType]) add('list-style-type', typeMap[rawType]);
      else if (typeMap[listType]) add('list-style-type', typeMap[listType]);
    }
    if (tag === 'IMG') {
      var hspace = getAttr(el, 'hspace');
      if (hspace && /^\d+$/.test(trim(hspace))) {
        add('margin-left', trim(hspace) + 'px');
        add('margin-right', trim(hspace) + 'px');
      }
      var vspace = getAttr(el, 'vspace');
      if (vspace && /^\d+$/.test(trim(vspace))) {
        add('margin-top', trim(vspace) + 'px');
        add('margin-bottom', trim(vspace) + 'px');
      }
      var imgBorder = getAttr(el, 'border');
      if (imgBorder && /^\d+$/.test(trim(imgBorder)) && trim(imgBorder) !== '0') {
        var bw = trim(imgBorder) + 'px';
        add('border-top-width', bw);
        add('border-right-width', bw);
        add('border-bottom-width', bw);
        add('border-left-width', bw);
        add('border-top-style', 'solid');
        add('border-right-style', 'solid');
        add('border-bottom-style', 'solid');
        add('border-left-style', 'solid');
      }
    }
    if (tag === 'BR' && hasAttr(el, 'clear')) {
      var clearValue = lower(getAttr(el, 'clear') || '');
      if (['left', 'right', 'all', 'none'].indexOf(clearValue) !== -1) {
        add('clear', clearValue === 'all' ? 'both' : clearValue);
      }
    }
    if (tag === 'PRE' && hasAttr(el, 'width')) {
      /* pre width 屬性為字元數，近似忽略 */
    }
    var dirAttr = lower(getAttr(el, 'dir') || '');
    if (dirAttr === 'ltr' || dirAttr === 'rtl') add('direction', dirAttr);
    return hints;
  }

  function inlineDeclarationsOf(el) {
    var styleAttr = getAttr(el, 'style');
    if (styleAttr !== null && trim(styleAttr) !== '') {
      return parseDeclarations(styleAttr);
    }
    if (Array.isArray(el._styleDecls) && el._styleDecls.length) {
      return el._styleDecls.map(function (decl) {
        return {
          property: normalizePropertyName(decl.property),
          value: trim(decl.value),
          important: !!decl.important
        };
      });
    }
    if (styleAttr !== null) return [];
    return [];
  }

  /* cascade 排序鍵比較：陣列逐項比較。 */
  function compareCascadeKeys(k1, k2) {
    for (var i = 0; i < k1.length; i++) {
      if (k1[i] !== k2[i]) return k1[i] < k2[i] ? -1 : 1;
    }
    return 0;
  }

  function cascadeKey(origin, important, layer, layerOrderIndex, specificityValue, seq, declIndex) {
    var tier;
    if (origin === 'ua') tier = important ? 5 : 0;
    else if (origin === 'inline') tier = important ? 4 : 2;
    else tier = important ? 3 : 1;
    var layerScore = 0;
    if (origin === 'author' || origin === 'extra' || origin === 'hint') {
      if (important) {
        layerScore = layer ? -(layerOrderIndex + 1) : -100000;
      } else {
        layerScore = layer ? layerOrderIndex + 1 : 100000;
      }
    }
    return [
      tier,
      layerScore,
      specificityValue[0],
      specificityValue[1],
      specificityValue[2],
      seq,
      declIndex
    ];
  }

  var FONT_SIZE_KEYWORD_PX = {
    'xx-small': 9,
    'x-small': 10,
    'small': 13,
    'medium': 16,
    'large': 18,
    'x-large': 24,
    'xx-large': 32,
    'xxx-large': 48
  };

  function resolveFontSize(value, parentFontSize, rootFontSize, isRoot, env) {
    var text = lower(value);
    if (hasOwn(FONT_SIZE_KEYWORD_PX, text)) return FONT_SIZE_KEYWORD_PX[text];
    if (text === 'smaller') return parentFontSize / 1.2;
    if (text === 'larger') return parentFontSize * 1.2;
    var px = parseLength(value, {
      fontSize: parentFontSize,
      rootFontSize: isRoot ? 16 : rootFontSize,
      viewportW: env.width,
      viewportH: env.height,
      percentBase: parentFontSize
    });
    if (px === null || px < 0) return null;
    return px;
  }

  function replaceCurrentColor(value, colorCss) {
    if (!/currentcolor/i.test(value)) return value;
    return value.replace(/currentcolor/gi, colorCss);
  }

  /* 正規化 computed 值：顏色轉 rgb()、font-weight 關鍵字轉數字、
   * opacity 夾範圍、line-height 相對值轉 px 等。 */
  function normalizeComputedValue(property, value, context) {
    var text = trim(value);
    var meta = PROPERTIES[property];
    if (!meta) return text;
    if (meta.type === 'color') {
      if (lower(text) === 'auto') return text;
      var color = parseColor(text);
      if (color && !color.currentColor) return colorToCss(color);
      return text;
    }
    if (property === 'font-weight') {
      var weightLow = lower(text);
      if (weightLow === 'normal') return '400';
      if (weightLow === 'bold') return '700';
      if (weightLow === 'bolder' || weightLow === 'lighter') {
        var parentWeight = parseInt(context.parentComputed &&
          context.parentComputed['font-weight'], 10) || 400;
        if (weightLow === 'bolder') {
          if (parentWeight < 350) return '400';
          if (parentWeight < 550) return '700';
          return '900';
        }
        if (parentWeight < 550) return '100';
        if (parentWeight < 750) return '400';
        return '700';
      }
      return text;
    }
    if (property === 'opacity') {
      var opacity = parsePercentage(text);
      if (opacity !== null) return formatNumber(clamp01(opacity / 100));
      var opacityNumber = parseNumberValue(text);
      if (opacityNumber !== null) return formatNumber(clamp01(opacityNumber));
      return text;
    }
    if (property === 'line-height') {
      var lhLow = lower(text);
      if (lhLow === 'normal') return 'normal';
      if (parseNumberValue(text) !== null) return text;
      var lhPx = parseLength(text, {
        fontSize: context.fontSize,
        rootFontSize: context.rootFontSize,
        viewportW: context.env.width,
        viewportH: context.env.height,
        percentBase: context.fontSize
      });
      return lhPx === null ? text : formatPx(lhPx);
    }
    if (property === 'z-index' && lower(text) !== 'auto') {
      var z = parseInt(text, 10);
      return isNaN(z) ? text : String(z);
    }
    if (property === 'order' || property === 'column-count' ||
        property === 'orphans' || property === 'widows') {
      var integer = parseInt(text, 10);
      return isNaN(integer) ? text : String(integer);
    }
    return text;
  }

  /* 對單一目標 (元素本身或偽元素) 執行 cascade + 繼承。
   * entries: [{rule, selector, specificity, origin}]
   * 回傳 {specified, computed, customValues, fontSizePx} */
  function computeTargetStyle(entries, inlineDecls, hints, parentContext, env, isRoot) {
    var candidates = {};
    var uaCandidates = {};
    var customCandidates = {};
    var deferredShorthands = [];

    function addCandidate(store, property, value, key, origin, invalidAtComputed) {
      var existing = store[property];
      if (!existing || compareCascadeKeys(key, existing.key) >= 0) {
        store[property] = {
          value: value,
          key: key,
          origin: origin,
          invalidAtComputed: !!invalidAtComputed
        };
      }
    }

    function addLonghand(property, value, key, origin, invalidAtComputed) {
      addCandidate(candidates, property, value, key, origin, invalidAtComputed);
      if (origin === 'ua') {
        addCandidate(uaCandidates, property, value, key, origin, invalidAtComputed);
      }
      var mirror = LOGICAL_TO_PHYSICAL[property] || PHYSICAL_TO_LOGICAL[property];
      if (mirror) {
        addCandidate(candidates, mirror, value, key, origin, invalidAtComputed);
        if (origin === 'ua') {
          addCandidate(uaCandidates, mirror, value, key, origin, invalidAtComputed);
        }
      }
    }

    function processDeclaration(decl, origin, layer, layerOrderIndex, spec, seq, declIndex) {
      var property = normalizePropertyName(decl.property);
      var value = trim(decl.value);
      var key = cascadeKey(origin, !!decl.important, layer, layerOrderIndex,
        spec, seq, declIndex);
      if (property.slice(0, 2) === '--') {
        addCandidate(customCandidates, property, value, key, origin, false);
        return;
      }
      var standard = unprefixedProperty(property);
      if (containsVar(value) && isShorthandProperty(standard) && standard !== 'all') {
        deferredShorthands.push({
          property: standard,
          value: value,
          key: key,
          origin: origin
        });
        return;
      }
      var expanded = decl._expandedCache;
      if (!expanded || decl._expandedCacheFor !== standard + '\n' + value) {
        expanded = expandDeclaration(standard, value).map(function (longhand) {
          return {
            property: longhand.property,
            value: longhand.value,
            valid: containsVar(longhand.value) ||
              isCssWideKeyword(longhand.value) ||
              validateValue(longhand.property, longhand.value)
          };
        });
        try {
          decl._expandedCache = expanded;
          decl._expandedCacheFor = standard + '\n' + value;
        } catch (err) { /* 凍結宣告物件無法快取 */ }
      }
      expanded.forEach(function (longhand) {
        if (!longhand.valid) return; /* 不合法宣告在解析期被丟棄 */
        addLonghand(longhand.property, longhand.value, key, origin, false);
      });
    }

    entries.forEach(function (entry) {
      var rule = entry.rule;
      rule.declarations.forEach(function (decl, declIndex) {
        processDeclaration(decl, entry.origin, rule.layer,
          rule.layerOrder === undefined ? -1 : rule.layerOrder,
          entry.specificity, rule._seq === undefined ? rule.order : rule._seq,
          declIndex);
      });
    });
    hints.forEach(function (decl, declIndex) {
      processDeclaration(decl, 'hint', null, -1, [0, 0, 0], -100000, declIndex);
    });
    inlineDecls.forEach(function (decl, declIndex) {
      processDeclaration(decl, 'inline', null, -1, [0, 0, 0], 0, declIndex);
    });

    /* 自訂屬性先定案，var() 才能代入 */
    var ownCustom = {};
    Object.keys(customCandidates).forEach(function (name) {
      ownCustom[name] = customCandidates[name].value;
    });
    var custom = resolveCustomProperties(
      ownCustom, parentContext ? parentContext.customValues : {});
    function lookupCustom(name) {
      if (custom.invalid.has(name)) return null;
      return hasOwn(custom.values, name) ? custom.values[name] : null;
    }

    /* 含 var() 的簡寫：代入後再展開，與其他候選競爭 */
    deferredShorthands.forEach(function (deferred) {
      var substituted = substituteVars(deferred.value, lookupCustom);
      if (substituted === null) {
        shorthandLonghands(deferred.property).forEach(function (longhand) {
          addLonghand(longhand, deferred.value, deferred.key, deferred.origin, true);
        });
        return;
      }
      expandDeclaration(deferred.property, substituted).forEach(function (longhand) {
        var valid = isCssWideKeyword(longhand.value) ||
          validateValue(longhand.property, longhand.value);
        addLonghand(longhand.property, longhand.value, deferred.key,
          deferred.origin, !valid);
      });
    });

    var parentComputed = parentContext ? parentContext.computed : null;
    var parentFontSize = parentContext ? parentContext.fontSizePx : 16;
    var rootFontSize = parentContext ? parentContext.rootFontSizePx : 16;

    /* _specified：勝出宣告 (var 已代入；代入失敗保留原文) */
    var specified = {};
    Object.keys(candidates).forEach(function (property) {
      var winner = candidates[property];
      if (containsVar(winner.value)) {
        var substituted = substituteVars(winner.value, lookupCustom);
        specified[property] = substituted === null ? winner.value : substituted;
      } else {
        specified[property] = winner.value;
      }
    });
    Object.keys(ownCustom).forEach(function (name) {
      specified[name] = ownCustom[name];
    });

    function winnerValue(property) {
      var winner = candidates[property];
      if (!winner) return null;
      if (winner.invalidAtComputed) return { unset: true };
      var value = winner.value;
      if (containsVar(value)) {
        var substituted = substituteVars(value, lookupCustom);
        if (substituted === null) return { unset: true };
        value = substituted;
        if (!isCssWideKeyword(value) && !validateValue(property, value)) {
          return { unset: true };
        }
      }
      return { value: trim(value), origin: winner.origin };
    }

    function resolveWideKeyword(property, keyword) {
      var meta = PROPERTIES[property];
      var inherited = meta ? meta.inherited : false;
      if (keyword === 'inherit') {
        return parentComputed && hasOwn(parentComputed, property)
          ? parentComputed[property]
          : initialValueOf(property);
      }
      if (keyword === 'initial') return initialValueOf(property);
      if (keyword === 'revert' || keyword === 'revert-layer') {
        var uaWinner = uaCandidates[property];
        if (uaWinner && !uaWinner.invalidAtComputed) {
          var uaValue = uaWinner.value;
          if (containsVar(uaValue)) {
            var substituted = substituteVars(uaValue, lookupCustom);
            if (substituted !== null) return substituted;
          } else {
            return uaValue;
          }
        }
        return inherited && parentComputed
          ? parentComputed[property]
          : initialValueOf(property);
      }
      /* unset */
      return inherited && parentComputed && hasOwn(parentComputed, property)
        ? parentComputed[property]
        : initialValueOf(property);
    }

    function unsetValue(property) {
      return resolveWideKeyword(property, 'unset');
    }

    var computed = {};

    /* font-size 先解析 (em/% 相對父層，結果存 px 字串) */
    var fontSizePx = parentFontSize;
    var fontSizeWinner = winnerValue('font-size');
    if (!fontSizeWinner) {
      fontSizePx = parentComputed ? parentFontSize : 16;
      computed['font-size'] = formatPx(fontSizePx);
    } else if (fontSizeWinner.unset) {
      fontSizePx = parentFontSize;
      computed['font-size'] = formatPx(fontSizePx);
    } else if (isCssWideKeyword(fontSizeWinner.value)) {
      var wideFontSize = resolveWideKeyword('font-size', lower(fontSizeWinner.value));
      var widePx = parseLength(wideFontSize, {
        fontSize: parentFontSize,
        rootFontSize: rootFontSize,
        viewportW: env.width,
        viewportH: env.height,
        percentBase: parentFontSize
      });
      fontSizePx = widePx === null ? parentFontSize : widePx;
      computed['font-size'] = formatPx(fontSizePx);
    } else {
      var resolvedFontSize = resolveFontSize(
        fontSizeWinner.value, parentFontSize, rootFontSize, isRoot, env);
      fontSizePx = resolvedFontSize === null ? parentFontSize : resolvedFontSize;
      computed['font-size'] = formatPx(fontSizePx);
    }
    if (isRoot) rootFontSize = fontSizePx;

    /* color 次之 (currentColor 依賴它) */
    var colorCss;
    var colorWinner = winnerValue('color');
    if (!colorWinner) {
      colorCss = parentComputed ? parentComputed.color : INITIAL_VALUES.color;
    } else if (colorWinner.unset) {
      colorCss = parentComputed ? parentComputed.color : INITIAL_VALUES.color;
    } else if (isCssWideKeyword(colorWinner.value)) {
      colorCss = resolveWideKeyword('color', lower(colorWinner.value));
      var wideColor = parseColor(colorCss);
      if (wideColor && !wideColor.currentColor) colorCss = colorToCss(wideColor);
    } else if (lower(colorWinner.value) === 'currentcolor') {
      colorCss = parentComputed ? parentComputed.color : INITIAL_VALUES.color;
    } else {
      var parsedColor = parseColor(colorWinner.value);
      colorCss = parsedColor
        ? colorToCss(parsedColor)
        : (parentComputed ? parentComputed.color : INITIAL_VALUES.color);
    }
    computed.color = colorCss;

    var normalizeContext = {
      fontSize: fontSizePx,
      rootFontSize: rootFontSize,
      env: env,
      parentComputed: parentComputed
    };

    PROPERTY_NAMES.forEach(function (property) {
      if (property === 'font-size' || property === 'color') return;
      var meta = PROPERTIES[property];
      var winner = winnerValue(property);
      var value;
      if (!winner) {
        value = meta.inherited && parentComputed && hasOwn(parentComputed, property)
          ? parentComputed[property]
          : meta.initial;
      } else if (winner.unset) {
        value = unsetValue(property);
      } else if (isCssWideKeyword(winner.value)) {
        value = resolveWideKeyword(property, lower(winner.value));
      } else {
        value = winner.value;
      }
      value = replaceCurrentColor(String(value), colorCss);
      computed[property] = normalizeComputedValue(property, value, normalizeContext);
    });

    /* 未知屬性：勝出值直接進 computed (向前相容) */
    Object.keys(candidates).forEach(function (property) {
      if (hasOwn(PROPERTIES, property)) return;
      var winner = winnerValue(property);
      if (winner && !winner.unset && !isCssWideKeyword(winner.value)) {
        computed[property] = replaceCurrentColor(winner.value, colorCss);
      }
    });

    /* 自訂屬性進 computed */
    Object.keys(custom.values).forEach(function (name) {
      computed[name] = custom.values[name];
    });

    return {
      specified: specified,
      computed: computed,
      customValues: custom.values,
      fontSizePx: fontSizePx,
      rootFontSizePx: rootFontSize
    };
  }

  function containerConditionMatches(containerText, env) {
    if (!containerText) return true;
    var text = trim(containerText);
    var open = text.indexOf('(');
    if (open === -1) return true;
    var condition = text.slice(open);
    /* @container 條件近似以 viewport 寬高評估 */
    return matchMedia(condition, env);
  }

  /* 依最右 compound 建索引，加速大量規則比對。 */
  function buildRuleIndex(rules) {
    var index = { byId: {}, byClass: {}, byTag: {}, universal: [] };
    rules.forEach(function (rule) {
      var keys = {};
      rule.selectors.forEach(function (selector) {
        var compound = selector.parts[selector.parts.length - 1].compound;
        var key;
        if (compound.id) key = 'id:' + compound.id;
        else if (compound.classes.length) key = 'class:' + compound.classes[0];
        else if (compound.tag && compound.tag !== '*') key = 'tag:' + compound.tag;
        else key = '*';
        keys[key] = true;
      });
      Object.keys(keys).forEach(function (key) {
        if (key === '*') {
          index.universal.push(rule);
        } else if (key.indexOf('id:') === 0) {
          var id = key.slice(3);
          (index.byId[id] = index.byId[id] || []).push(rule);
        } else if (key.indexOf('class:') === 0) {
          var cls = key.slice(6);
          (index.byClass[cls] = index.byClass[cls] || []).push(rule);
        } else {
          var tag = key.slice(4);
          (index.byTag[tag] = index.byTag[tag] || []).push(rule);
        }
      });
    });
    return index;
  }

  function candidateRulesFor(el, index) {
    var seen = new Set();
    var out = [];
    function collect(rules) {
      (rules || []).forEach(function (rule) {
        if (!seen.has(rule)) {
          seen.add(rule);
          out.push(rule);
        }
      });
    }
    var id = idOf(el);
    if (id) collect(index.byId[id]);
    classListOf(el).forEach(function (cls) { collect(index.byClass[cls]); });
    collect(index.byTag[localNameOf(el)]);
    collect(index.universal);
    out.sort(function (a, b) { return a._seq - b._seq; });
    return out;
  }

  /* computeStyles(doc, opts) -> {rules, errors, fontFaces, keyframes,
   * imports, layerOrder}
   * opts: {viewportWidth, viewportHeight, state, extraSheets,
   *        colorScheme, mediaType, reducedMotion, uaCss, useUa}
   * 每個元素寫入 _specified、_computed、_matchedRules、_pseudoStyles。
   * extraSheets 預設在文件 <style> 之前套用 (外部表語意)，
   * opts.extraSheetsAfter=true 可改為之後。 */
  function computeStyles(doc, opts) {
    var options = opts || {};
    var env = normalizeMediaEnv({
      width: options.viewportWidth !== undefined ? options.viewportWidth : options.width,
      height: options.viewportHeight !== undefined ? options.viewportHeight : options.height,
      mediaType: options.mediaType,
      colorScheme: options.colorScheme,
      reducedMotion: options.reducedMotion,
      hover: options.hover,
      pointer: options.pointer,
      resolution: options.resolution,
      displayMode: options.displayMode
    });
    var state = normalizeState(options.state);
    var rootElement = documentElementOf(doc);

    /* 蒐集樣式表：UA -> 文件 <style> -> extraSheets */
    var sheets = [];
    if (options.useUa !== false) {
      sheets.push({
        origin: 'ua',
        text: typeof options.uaCss === 'string' ? options.uaCss : UA_CSS
      });
    }
    var styleElements = [];
    walkElements(doc, function (el) {
      if (tagNameOf(el) === 'STYLE') styleElements.push(el);
    });
    /* extraSheets 視為外部樣式表 (<link>)：預設排在文件 <style> 之前，
     * 讓文件內的 <style> 能覆蓋外部表；opts.extraSheetsAfter 可改順序。
     * 項目可為字串或 {css|text, media} 物件。 */
    var extraSheets = toArray(options.extraSheets || options.sheets)
      .map(function (item) {
        if (typeof item === 'string') return { origin: 'author', text: item };
        if (item && typeof item === 'object') {
          if (item.media && !matchMedia(item.media, env)) return null;
          return {
            origin: 'author',
            text: String(item.css !== undefined ? item.css :
              (item.text !== undefined ? item.text : ''))
          };
        }
        return null;
      })
      .filter(function (sheet) { return sheet && sheet.text; });
    if (!options.extraSheetsAfter) {
      extraSheets.forEach(function (sheet) { sheets.push(sheet); });
    }
    styleElements.forEach(function (el) {
      var type = lower(getAttr(el, 'type') || 'text/css');
      if (type !== 'text/css' && type !== '') return;
      if (hasAttr(el, 'disabled')) return;
      var mediaAttr = getAttr(el, 'media');
      if (mediaAttr && !matchMedia(mediaAttr, env)) return;
      sheets.push({ origin: 'author', text: textContentOf(el) });
    });
    if (options.extraSheetsAfter) {
      extraSheets.forEach(function (sheet) { sheets.push(sheet); });
    }

    var allRules = [];
    var authorRules = [];
    var errors = [];
    var globalLayerOrder = [];
    var sequence = 0;

    sheets.forEach(function (sheet) {
      var parsed = parseStylesheet(sheet.text);
      parsed.errors.forEach(function (e) { errors.push(e); });
      parsed.layerOrder.forEach(function (layerName) {
        if (globalLayerOrder.indexOf(layerName) === -1) {
          globalLayerOrder.push(layerName);
        }
      });
      parsed.rules.forEach(function (rule) {
        rule._seq = sequence++;
        rule._origin = sheet.origin;
        if (rule.layer) {
          if (globalLayerOrder.indexOf(rule.layer) === -1) {
            globalLayerOrder.push(rule.layer);
          }
          rule.layerOrder = globalLayerOrder.indexOf(rule.layer);
        }
        allRules.push(rule);
        if (sheet.origin !== 'ua') authorRules.push(rule);
      });
    });

    var styleRules = allRules.filter(function (rule) {
      if (rule.type !== 'style') return false;
      if (rule.supportsResult === false) return false;
      if (rule.media && !matchMedia(rule.media, env)) return false;
      if (rule.container && !containerConditionMatches(rule.container, env)) {
        return false;
      }
      return true;
    });
    var ruleIndex = buildRuleIndex(styleRules);

    var contexts = new Map();
    var elements = allElements(doc);

    elements.forEach(function (el) {
      var parent = parentElement(el);
      var parentContext = parent ? contexts.get(parent) : null;
      var isRoot = el === rootElement;

      var entriesByTarget = { '': [] };
      var matchedRules = [];
      candidateRulesFor(el, ruleIndex).forEach(function (rule) {
        /* 同一規則多個選擇器命中同一目標時，取 specificity 最高者 */
        var bestByTarget = {};
        rule.selectors.forEach(function (selector) {
          if (!matchComplex(el, selector, state)) return;
          var lastCompound = selector.parts[selector.parts.length - 1].compound;
          var target = lastCompound.pseudoElement || '';
          var spec = specificity(selector);
          var existing = bestByTarget[target];
          if (!existing || compareSpecificity(spec, existing.specificity) > 0) {
            bestByTarget[target] = { selector: selector, specificity: spec };
          }
        });
        Object.keys(bestByTarget).forEach(function (target) {
          var entry = {
            rule: rule,
            selector: bestByTarget[target].selector,
            selectorText: bestByTarget[target].selector.text ||
              selectorToCss(bestByTarget[target].selector),
            specificity: bestByTarget[target].specificity,
            origin: rule._origin,
            pseudoElement: target || null
          };
          if (!entriesByTarget[target]) entriesByTarget[target] = [];
          entriesByTarget[target].push(entry);
          matchedRules.push(entry);
        });
      });

      var result = computeTargetStyle(
        entriesByTarget[''],
        inlineDeclarationsOf(el),
        presentationalHints(el),
        parentContext,
        env,
        isRoot
      );
      el._specified = result.specified;
      el._computed = result.computed;
      el._matchedRules = matchedRules;
      contexts.set(el, result);

      var pseudoStyles = {};
      Object.keys(entriesByTarget).forEach(function (target) {
        if (target === '') return;
        /* ::selection/::placeholder 僅有 UA 規則時不計算，省效能；
         * 作者有寫才算。 */
        var hasAuthorEntry = entriesByTarget[target].some(function (entry) {
          return entry.origin !== 'ua';
        });
        if (!hasAuthorEntry &&
            (target === 'selection' || target === 'placeholder' ||
             target === 'backdrop')) {
          return;
        }
        var pseudoResult = computeTargetStyle(
          entriesByTarget[target],
          [],
          [],
          result,
          env,
          false
        );
        pseudoStyles[target] = {
          specified: pseudoResult.specified,
          computed: pseudoResult.computed,
          _specified: pseudoResult.specified,
          _computed: pseudoResult.computed,
          matchedRules: entriesByTarget[target]
        };
      });
      el._pseudoStyles = pseudoStyles;
      /* 版面引擎慣用的別名 */
      el._pseudo = pseudoStyles;
      el._pseudoBefore = pseudoStyles.before || null;
      el._pseudoAfter = pseudoStyles.after || null;
      el._pseudoMarker = pseudoStyles.marker || null;
    });

    var summary = {
      rules: authorRules,
      errors: errors,
      fontFaces: authorRules.filter(function (r) { return r.type === 'font-face'; }),
      keyframes: authorRules.filter(function (r) { return r.type === 'keyframes'; }),
      imports: authorRules.filter(function (r) { return r.type === 'import'; }),
      layerOrder: globalLayerOrder,
      elementCount: elements.length
    };
    if (doc && typeof doc === 'object') {
      doc._cssRules = authorRules;
      doc._fontFaces = summary.fontFaces;
      doc._keyframes = summary.keyframes;
      doc._cssErrors = errors;
    }
    return summary;
  }

  /* 取得元素 computed 值；未計算過時回初始值/undefined。 */
  function getComputedValue(el, property) {
    var prop = normalizePropertyName(property);
    if (el && el._computed && hasOwn(el._computed, prop)) {
      return el._computed[prop];
    }
    return PROPERTIES[prop] ? PROPERTIES[prop].initial : undefined;
  }

  /* 從 keyframes 規則取某進度 (0-1) 的宣告 (線性插值近似由呼叫端處理，
   * 這裡回傳包夾進度的前後影格)。 */
  function keyframeFramesAt(keyframesRule, progress) {
    if (!keyframesRule || !keyframesRule.frames.length) return null;
    var expanded = [];
    keyframesRule.frames.forEach(function (frame) {
      frame.offsets.forEach(function (offset) {
        expanded.push({ offset: offset, declarations: frame.declarations });
      });
    });
    expanded.sort(function (a, b) { return a.offset - b.offset; });
    var before = expanded[0];
    var after = expanded[expanded.length - 1];
    for (var i = 0; i < expanded.length; i++) {
      if (expanded[i].offset <= progress) before = expanded[i];
      if (expanded[i].offset >= progress) {
        after = expanded[i];
        break;
      }
    }
    var span = after.offset - before.offset;
    return {
      before: before,
      after: after,
      localProgress: span === 0 ? 0 : (progress - before.offset) / span
    };
  }

  /* ================================================================
   * 15. 公開 API：KOS.browser.css
   * ================================================================ */

  B.css = {
    /* 樣式表與宣告 */
    parse: parseStylesheet,
    parseStylesheet: parseStylesheet,
    parseDeclarations: parseDeclarations,
    declarationsToCss: declarationsToCss,
    declarationToCss: declarationToCss,
    ruleToCss: ruleToCss,
    stylesheetToCss: stylesheetToCss,
    tokenize: tokenize,
    stripComments: stripComments,
    UA_CSS: UA_CSS,

    /* 選擇器 */
    parseSelector: parseSelector,
    parseSelectorList: parseSelectorList,
    specificity: specificity,
    compareSpecificity: compareSpecificity,
    specificityToString: specificityToString,
    matchesSelector: matchesSelector,
    queryAll: queryAll,
    query: query,
    closest: closest,
    getElementById: getElementById,
    getElementsByClassName: getElementsByClassName,
    getElementsByTagName: getElementsByTagName,
    selectorToCss: selectorToCss,
    parseNth: parseNth,
    nthMatches: nthMatches,
    escapeIdent: escapeIdent,
    unescapeCss: unescapeCss,

    /* 顏色 */
    parseColor: parseColor,
    colorToCss: colorToCss,
    colorToHex: colorToHex,
    colorToHslCss: colorToHslCss,
    isColorValue: isColorValue,
    namedColorOf: namedColorOf,
    NAMED_COLORS: NAMED_COLORS,
    SYSTEM_COLORS: SYSTEM_COLORS,
    hslToRgb: hslToRgb,
    rgbToHsl: rgbToHsl,
    hwbToRgb: hwbToRgb,
    withAlpha: withAlpha,
    mixColors: mixColors,
    lighten: lighten,
    darken: darken,
    saturate: saturate,
    rotateHue: rotateHue,
    invertColor: invertColor,
    grayscaleColor: grayscaleColor,
    relativeLuminance: relativeLuminance,
    contrastRatio: contrastRatio,
    readableTextColor: readableTextColor,
    compositeOver: compositeOver,
    colorsEqual: colorsEqual,

    /* 長度、時間、角度、calc */
    parseLength: parseLength,
    isLengthValue: isLengthValue,
    parseBorderWidth: parseBorderWidth,
    parsePercentage: parsePercentage,
    parseNumber: parseNumberValue,
    parseTime: parseTime,
    formatTime: formatTime,
    parseAngle: parseAngle,
    parseFrequency: parseFrequency,
    parseResolution: parseResolution,
    evaluateCalc: evaluateCalc,
    formatPx: formatPx,
    formatNumber: formatNumber,
    LENGTH_UNITS: LENGTH_UNITS,

    /* 緩動與插值 */
    parseTimingFunction: parseTimingFunction,
    evaluateEasing: evaluateEasing,
    cubicBezierAt: cubicBezierAt,
    EASING_KEYWORDS: EASING_KEYWORDS,
    interpolateValue: interpolateValue,
    interpolateColor: interpolateColor,
    interpolateLength: interpolateLength,
    lerp: lerp,

    /* 字串與值切分 */
    splitValues: splitValues,
    splitTopLevel: splitTopLevel,
    indexOfTopLevel: indexOfTopLevel,
    parseFunction: parseFunction,
    parseUrl: parseUrl,
    unquote: unquote,
    quoteCssString: quoteCssString,
    containsVar: containsVar,
    substituteVars: function (value, customProperties) {
      var map = customProperties || {};
      return substituteVars(value, function (name) {
        return hasOwn(map, name) ? map[name] : null;
      });
    },

    /* 屬性註冊表與簡寫 */
    PROPERTIES: PROPERTIES,
    INHERITED: INHERITED,
    INHERITED_LIST: INHERITED_LIST,
    INITIAL_VALUES: INITIAL_VALUES,
    KEYWORD_VALUES: KEYWORD_VALUES,
    SHORTHAND_PROPERTIES: SHORTHAND_PROPERTIES,
    isInheritedProperty: isInheritedProperty,
    isKnownProperty: isKnownProperty,
    isShorthandProperty: isShorthandProperty,
    initialValueOf: initialValueOf,
    validateValue: validateValue,
    expandDeclaration: expandDeclaration,
    shorthandLonghands: shorthandLonghands,
    LOGICAL_TO_PHYSICAL: LOGICAL_TO_PHYSICAL,
    PHYSICAL_TO_LOGICAL: PHYSICAL_TO_LOGICAL,

    /* Media 與 supports */
    parseMediaQueryList: parseMediaQueryList,
    matchMedia: matchMedia,
    mediaQueryToCss: mediaQueryToCss,
    evaluateSupports: evaluateSupports,

    /* 複合值 */
    parseGradient: parseGradient,
    isGradientValue: isGradientValue,
    gradientColorAt: gradientColorAt,
    parseTransform: parseTransform,
    transformToMatrix: transformToMatrix,
    matrixToCss: matrixToCss,
    parseShadow: parseShadow,
    parseTransition: parseTransition,
    parseAnimation: parseAnimation,
    parseFontFamily: parseFontFamily,
    fontFamilyToCss: fontFamilyToCss,
    parseFontShorthand: parseFontShorthand,
    parseBackgroundPosition: parseBackgroundPosition,
    parseBackgroundLayer: parseBackgroundLayer,
    parseBorderComponents: parseBorderComponents,
    parseGridTrackList: parseGridTrackList,
    parseContent: parseContent,
    parseFilter: parseFilter,
    parseClipPath: parseClipPath,
    parseAspectRatio: parseAspectRatio,
    formatCounter: formatCounter,

    /* Cascade */
    computeStyles: computeStyles,
    getComputedValue: getComputedValue,
    presentationalHints: presentationalHints,
    inlineDeclarationsOf: inlineDeclarationsOf,
    keyframeFramesAt: keyframeFramesAt,

    /* DOM 輔助 (與 DOM 模組共用同一套節點契約) */
    isElement: isElement,
    tagNameOf: tagNameOf,
    localNameOf: localNameOf,
    getAttr: getAttr,
    hasAttr: hasAttr,
    elementChildren: elementChildren,
    parentElement: parentElement,
    textContentOf: textContentOf,
    walkElements: walkElements,
    allElements: allElements,
    classListOf: classListOf
  };
})();
