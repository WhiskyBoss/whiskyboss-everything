var KOS = globalThis.KOS || (globalThis.KOS = {});

/*
 * WhiskyBoss Lang 2.0 — 開發工具 (lang2-tools)
 *
 * 提供與 IDE／終端機共用的純邏輯工具，全部 headless-safe：
 *   format(src, opts)          程式碼格式化（冪等，不破壞字串／註解）
 *   lint(src, opts)            靜態檢查，回傳 [{line,col,rule,severity,message}]
 *   analyze(src)               函數／複雜度／型別推論／呼叫圖／識別字相依
 *   generateDocs(src, opts)    由 /// 與 /** *\/ 文件註解產生 Markdown
 *   transpile(src, opts)       WhiskyBoss Lang -> JavaScript
 *   minify(src, opts)          安全移除註解與多餘空白
 *   renameSymbol(src, o, n)    字串／註解安全的識別字改名
 *   extractOutline(src)        IDE 大綱（函數／類別／方法／變數）
 *   另有 tokenize / parse / checkSyntax / findReferences / findDefinition /
 *   foldRanges / semanticTokens / completionItems / applyFixes 等輔助 API。
 *
 * 本檔自帶容錯 tokenizer 與 parser-lite，因此即使 KOS.lang（既有
 * lexer/parser/compiler/vm）尚未載入也能獨立運作；若 KOS.lang 存在，
 * checkSyntax 會優先借用它做交叉驗證（guarded，失敗自動退回本檔實作）。
 * 所有訊息皆為 zh-TW。零外部相依、無 DOM 存取。
 */
(function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* 常數                                                               */
  /* ------------------------------------------------------------------ */

  var KEYWORDS = [
    'let', 'const', 'var', 'fn', 'function', 'return', 'if', 'else',
    'while', 'for', 'of', 'in', 'break', 'continue', 'class', 'extends',
    'new', 'this', 'super', 'try', 'catch', 'finally', 'throw', 'true',
    'false', 'nil', 'null', 'undefined', 'and', 'or', 'not', 'typeof',
    'instanceof', 'delete', 'void', 'do', 'switch', 'case', 'default',
    'async', 'await', 'yield', 'static', 'get', 'set', 'import', 'export',
    'from', 'as'
  ];
  var KEYWORD_SET = Object.create(null);
  KEYWORDS.forEach(function (k) { KEYWORD_SET[k] = true; });

  // 運算子：由長到短，最長匹配優先。
  var OPERATORS = [
    '...', '**=', '<<=', '>>=', '===', '!==', '>>>', '=>', '?.', '??',
    '==', '!=', '<=', '>=', '&&', '||', '+=', '-=', '*=', '/=', '%=',
    '**', '<<', '>>', '++', '--',
    '+', '-', '*', '/', '%', '<', '>', '!', '=', '?', ':', '.', ',',
    ';', '(', ')', '{', '}', '[', ']', '~', '&', '|', '^'
  ];

  var BINARY_OPS = Object.create(null);
  ['+', '-', '*', '/', '%', '**', '==', '!=', '===', '!==', '<', '>',
   '<=', '>=', '&&', '||', '??', '&', '|', '^', '<<', '>>', '>>>',
   '=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '=>'
  ].forEach(function (o) { BINARY_OPS[o] = true; });

  // WhiskyBoss Lang 標準函式庫與常見全域名稱：lint 不視為未宣告，
  // 型別推論與 transpile 會參考對照表。
  var BUILTINS = [
    'print', 'write', 'input', 'len', 'str', 'int', 'float', 'bool',
    'type', 'push', 'pop', 'shift', 'unshift', 'slice', 'splice', 'join',
    'split', 'upper', 'lower', 'trim', 'replace', 'contains', 'indexOf',
    'startsWith', 'endsWith', 'keys', 'values', 'entries', 'has', 'get',
    'set', 'deleteKey', 'map', 'filter', 'reduce', 'sort', 'reverse',
    'range', 'abs', 'min', 'max', 'floor', 'ceil', 'round', 'sqrt',
    'pow', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'log',
    'exp', 'random', 'randint', 'choice', 'shuffle', 'clock', 'now',
    'sleep', 'assert', 'error', 'format', 'charAt', 'charCode', 'ord',
    'chr', 'isNumber', 'isString', 'isArray', 'isObject', 'isFunction',
    'isBool', 'isNil', 'clone', 'deepClone', 'merge', 'sum', 'avg',
    'PI', 'E', 'TAU', 'Infinity', 'NaN', 'undefined', 'globalThis',
    'console', 'Math', 'JSON', 'Object', 'Array', 'String', 'Number',
    'Boolean', 'Date', 'Error', 'Promise', 'Map', 'Set', 'parseInt',
    'parseFloat', 'isNaN', 'encodeURIComponent', 'decodeURIComponent'
  ];
  var BUILTIN_SET = Object.create(null);
  BUILTINS.forEach(function (b) { BUILTIN_SET[b] = true; });

  // 內建函數回傳型別（型別推論用）。
  var BUILTIN_RETURN_TYPES = {
    len: 'number', str: 'string', int: 'number', float: 'number',
    bool: 'boolean', type: 'string', join: 'string', split: 'array',
    upper: 'string', lower: 'string', trim: 'string', replace: 'string',
    contains: 'boolean', indexOf: 'number', startsWith: 'boolean',
    endsWith: 'boolean', keys: 'array', values: 'array',
    entries: 'array', has: 'boolean', range: 'array', abs: 'number',
    min: 'number', max: 'number', floor: 'number', ceil: 'number',
    round: 'number', sqrt: 'number', pow: 'number', sin: 'number',
    cos: 'number', tan: 'number', log: 'number', exp: 'number',
    random: 'number', randint: 'number', clock: 'number', now: 'number',
    format: 'string', charAt: 'string', charCode: 'number',
    ord: 'number', chr: 'string', isNumber: 'boolean',
    isString: 'boolean', isArray: 'boolean', isObject: 'boolean',
    isFunction: 'boolean', isBool: 'boolean', isNil: 'boolean',
    sum: 'number', avg: 'number', input: 'string', print: 'nil',
    write: 'nil', push: 'number', pop: 'unknown', slice: 'array',
    sort: 'array', reverse: 'array', map: 'array', filter: 'array'
  };

  var LINT_RULES = {
    'unused-var': { severity: 'warning', description: '宣告了卻從未使用的變數／參數／函數' },
    'undeclared-var-lite': { severity: 'error', description: '使用未宣告的識別字（輕量作用域分析）' },
    'shadowing': { severity: 'warning', description: '內層宣告遮蔽外層同名宣告' },
    'no-var-style': { severity: 'warning', description: '使用 var，或 let 從未重新指派應改用 const' },
    'eqeqeq-style': { severity: 'info', description: '建議使用 ===／!== 取代 ==／!=' },
    'unreachable-code': { severity: 'warning', description: 'return／break／continue／throw 之後的程式碼永遠執行不到' },
    'empty-block': { severity: 'warning', description: '空的區塊／函數／類別' },
    'long-line': { severity: 'info', description: '單行過長，建議折行' },
    'trailing-whitespace': { severity: 'info', description: '行尾有多餘空白' },
    'inconsistent-naming': { severity: 'info', description: '命名風格不一致（變數 camelCase、類別 PascalCase）' },
    'magic-numbers': { severity: 'info', description: '直接寫死的數字常數，建議抽成具名常數' },
    'todo-fixme': { severity: 'info', description: '註解中留有 TODO／FIXME／XXX／HACK' },
    'duplicate-declaration': { severity: 'error', description: '同一作用域重複宣告同名變數' },
    'const-reassign': { severity: 'error', description: '對 const 宣告重新指派' },
    'parse-error': { severity: 'error', description: '詞彙或語法錯誤（容錯解析收集）' },
    'deep-nesting': { severity: 'warning', description: '巢狀層級過深，建議拆函數' },
    'too-many-params': { severity: 'warning', description: '函數參數過多' },
    'empty-catch': { severity: 'warning', description: 'catch 區塊為空，錯誤被默默吞掉' },
    'missing-semicolon': { severity: 'info', description: '敘述結尾缺少分號' }
  };

  /* ------------------------------------------------------------------ */
  /* 小工具                                                             */
  /* ------------------------------------------------------------------ */

  function toSource(src) {
    if (src === null || src === undefined) return '';
    return String(src);
  }

  function isDigit(ch) { return ch >= '0' && ch <= '9'; }

  function isHexDigit(ch) {
    return isDigit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
  }

  var IDENT_START_RE = /^[\p{L}_$]$/u;
  var IDENT_PART_RE = /^[\p{L}\p{M}\p{N}\p{Pc}_$]$/u;

  function isIdentStart(ch) { return ch !== '' && IDENT_START_RE.test(ch); }
  function isIdentPart(ch) {
    return ch !== '' && (IDENT_PART_RE.test(ch) || ch === '‌' || ch === '‍');
  }
  function isValidIdentifier(name) {
    if (!name || KEYWORD_SET[name]) return false;
    var chars = Array.from(String(name));
    if (!isIdentStart(chars[0])) return false;
    for (var i = 1; i < chars.length; i++) {
      if (!isIdentPart(chars[i])) return false;
    }
    return true;
  }

  function splitLines(src) {
    return toSource(src).replace(/\r\n?/g, '\n').split('\n');
  }

  function countCodePoints(s) { return Array.from(s).length; }

  function repeatStr(s, n) {
    var out = '';
    for (var i = 0; i < n; i++) out += s;
    return out;
  }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function uniqSorted(arr) {
    var seen = Object.create(null);
    var out = [];
    arr.forEach(function (v) {
      var k = String(v);
      if (!seen[k]) { seen[k] = true; out.push(v); }
    });
    return out.sort();
  }

  function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function nativeLang() {
    try {
      if (KOS.lang && typeof KOS.lang === 'object') return KOS.lang;
    } catch (e) { /* 忽略：退回本檔實作 */ }
    return null;
  }

  function nativeCapabilities() {
    var lang = nativeLang();
    var caps = { available: !!lang };
    ['tokenize', 'parse', 'compile', 'disassemble', 'createVM', 'run']
      .forEach(function (name) {
        caps[name] = !!(lang && typeof lang[name] === 'function');
      });
    caps.examples = !!(lang && Array.isArray(lang.examples));
    return caps;
  }

  /* ------------------------------------------------------------------ */
  /* 字串跳脫解碼／編碼                                                 */
  /* ------------------------------------------------------------------ */

  function decodeEscape(src, i) {
    // src[i] 是反斜線；回傳 {value, length}，length 含反斜線。
    var c = src[i + 1];
    if (c === undefined) return { value: '\\', length: 1 };
    switch (c) {
      case 'n': return { value: '\n', length: 2 };
      case 't': return { value: '\t', length: 2 };
      case 'r': return { value: '\r', length: 2 };
      case 'b': return { value: '\b', length: 2 };
      case 'f': return { value: '\f', length: 2 };
      case 'v': return { value: '\v', length: 2 };
      case '0': return { value: '\0', length: 2 };
      case '\n': return { value: '', length: 2 };
      case 'x': {
        var hex = src.substr(i + 2, 2);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          return { value: String.fromCharCode(parseInt(hex, 16)), length: 4 };
        }
        return { value: 'x', length: 2 };
      }
      case 'u': {
        if (src[i + 2] === '{') {
          var close = src.indexOf('}', i + 3);
          if (close > 0) {
            var cp = parseInt(src.slice(i + 3, close), 16);
            if (!isNaN(cp) && cp <= 0x10FFFF) {
              return { value: String.fromCodePoint(cp), length: close - i + 1 };
            }
          }
          return { value: 'u', length: 2 };
        }
        var hex4 = src.substr(i + 2, 4);
        if (/^[0-9a-fA-F]{4}$/.test(hex4)) {
          return { value: String.fromCharCode(parseInt(hex4, 16)), length: 6 };
        }
        return { value: 'u', length: 2 };
      }
      default: return { value: c, length: 2 };
    }
  }

  function encodeStringContent(value, quote) {
    var out = '';
    var chars = Array.from(String(value));
    for (var i = 0; i < chars.length; i++) {
      var ch = chars[i];
      if (ch === '\\') out += '\\\\';
      else if (ch === quote) out += '\\' + quote;
      else if (ch === '\n') out += '\\n';
      else if (ch === '\t') out += '\\t';
      else if (ch === '\r') out += '\\r';
      else if (ch === '\b') out += '\\b';
      else if (ch === '\f') out += '\\f';
      else if (ch === '\0') out += '\\0';
      else if (quote === '`' && ch === '$' && chars[i + 1] === '{') out += '\\$';
      else out += ch;
    }
    return out;
  }

  function quoteString(value, quote) {
    var q = quote || '"';
    return q + encodeStringContent(value, q) + q;
  }

  /* ------------------------------------------------------------------ */
  /* Tokenizer（容錯）                                                  */
  /*                                                                    */
  /* token: {type, value, raw, line, col, endLine, endCol, start, end}  */
  /* type: ident | keyword | number | string | comment | op             */
  /* 字串 token 另有 quote、parts（text/interp）、interpTokens。          */
  /* ------------------------------------------------------------------ */

  function scanStringEnd(src, start) {
    // start 指向引號；回傳結束索引（不含）與是否正確關閉。
    var quote = src[start];
    var i = start + 1;
    while (i < src.length) {
      var ch = src[i];
      if (ch === '\\') { i += 2; continue; }
      if (quote === '"' && ch === '$' && src[i + 1] === '{') {
        var end = scanInterpEnd(src, i + 2);
        i = end === -1 ? src.length : end + 1;
        continue;
      }
      if (ch === quote) return { end: i + 1, closed: true };
      if (ch === '\n' && quote !== '`') return { end: i, closed: false };
      i++;
    }
    return { end: src.length, closed: false };
  }

  function scanInterpEnd(src, start) {
    // start 指向 ${ 之後；回傳配對 } 的索引，找不到回 -1。
    var depth = 1;
    var i = start;
    while (i < src.length) {
      var ch = src[i];
      if (ch === '"' || ch === "'" || ch === '`') {
        i = scanStringEnd(src, i).end;
        continue;
      }
      if (ch === '/' && src[i + 1] === '/') {
        var nl = src.indexOf('\n', i);
        i = nl === -1 ? src.length : nl;
        continue;
      }
      if (ch === '/' && src[i + 1] === '*') {
        var close = src.indexOf('*/', i + 2);
        i = close === -1 ? src.length : close + 2;
        continue;
      }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) return i;
      }
      i++;
    }
    return -1;
  }

  function tokenizeInternal(src, base) {
    base = base || { offset: 0, line: 1, col: 1 };
    var tokens = [];
    var errors = [];
    var i = 0;
    var line = 1;
    var col = 1;

    function posAt(l, c) {
      return {
        line: base.line + l - 1,
        col: l === 1 ? base.col + c - 1 : c
      };
    }
    function advance(text) {
      for (var k = 0; k < text.length; k++) {
        if (text[k] === '\n') { line++; col = 1; }
        else if (text[k] !== '\r') col++;
      }
      i += text.length;
    }
    function push(type, value, raw, startI, startLine, startCol, extra) {
      var s = posAt(startLine, startCol);
      var e = posAt(line, col);
      var tok = {
        type: type, value: value, raw: raw,
        line: s.line, col: s.col, endLine: e.line, endCol: e.col,
        start: base.offset + startI, end: base.offset + startI + raw.length
      };
      if (extra) {
        Object.keys(extra).forEach(function (k) { tok[k] = extra[k]; });
      }
      tokens.push(tok);
      return tok;
    }
    function error(message, l, c) {
      var p = posAt(l || line, c || col);
      errors.push({ line: p.line, col: p.col, message: message });
    }

    while (i < src.length) {
      var ch = src[i];
      var startI = i;
      var startLine = line;
      var startCol = col;

      // 空白
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' ||
          ch === '\v' || ch === '\f' || ch === ' ' || ch === '﻿' ||
          ch === '　') {
        advance(ch);
        continue;
      }

      // 行註解（/// 文件註解也歸此類，raw 保留）
      if (ch === '/' && src[i + 1] === '/') {
        var nl = src.indexOf('\n', i);
        var rawLine = nl === -1 ? src.slice(i) : src.slice(i, nl);
        rawLine = rawLine.replace(/\r$/, '');
        advance(rawLine);
        push('comment', rawLine, rawLine, startI, startLine, startCol,
          { doc: rawLine.indexOf('///') === 0, block: false });
        continue;
      }

      // 區塊註解
      if (ch === '/' && src[i + 1] === '*') {
        var closeIdx = src.indexOf('*/', i + 2);
        var rawBlock;
        if (closeIdx === -1) {
          rawBlock = src.slice(i);
          error('區塊註解未關閉（缺少 */）', startLine, startCol);
        } else {
          rawBlock = src.slice(i, closeIdx + 2);
        }
        advance(rawBlock);
        push('comment', rawBlock, rawBlock, startI, startLine, startCol,
          { doc: rawBlock.indexOf('/**') === 0, block: true });
        continue;
      }

      // 字串（單／雙／反引號；雙引號與反引號支援 ${} 插值）
      if (ch === '"' || ch === "'" || ch === '`') {
        var scanned = scanStringEnd(src, i);
        var rawStr = src.slice(i, scanned.end);
        if (!scanned.closed) error('字串未關閉', startLine, startCol);
        var parts = parseStringParts(rawStr, ch, {
          offset: base.offset + startI, line: posAt(startLine, startCol).line,
          col: posAt(startLine, startCol).col
        }, errors);
        var decoded = '';
        var interpTokens = [];
        parts.forEach(function (p) {
          if (p.kind === 'text') decoded += p.value;
          else interpTokens = interpTokens.concat(p.tokens);
        });
        advance(rawStr);
        push('string', decoded, rawStr, startI, startLine, startCol, {
          quote: ch, parts: parts, interpTokens: interpTokens,
          hasInterp: parts.some(function (p) { return p.kind === 'interp'; }),
          closed: scanned.closed
        });
        continue;
      }

      // 數字：0x／0b／0o／小數／指數／底線分隔
      if (isDigit(ch) || (ch === '.' && isDigit(src[i + 1] || ''))) {
        var numRaw = scanNumber(src, i);
        advance(numRaw);
        push('number', numRaw, numRaw, startI, startLine, startCol,
          { numericValue: parseNumericLiteral(numRaw) });
        continue;
      }

      // 識別字／關鍵字（Unicode，含 CJK）
      var firstCp = String.fromCodePoint(src.codePointAt(i));
      if (isIdentStart(firstCp)) {
        var j = i + firstCp.length;
        while (j < src.length) {
          var cp = String.fromCodePoint(src.codePointAt(j));
          if (!isIdentPart(cp)) break;
          j += cp.length;
        }
        var word = src.slice(i, j);
        advance(word);
        push(KEYWORD_SET[word] ? 'keyword' : 'ident', word, word,
          startI, startLine, startCol);
        continue;
      }

      // 運算子（最長匹配）
      var matched = null;
      for (var o = 0; o < OPERATORS.length; o++) {
        if (src.substr(i, OPERATORS[o].length) === OPERATORS[o]) {
          matched = OPERATORS[o];
          break;
        }
      }
      if (matched) {
        advance(matched);
        push('op', matched, matched, startI, startLine, startCol);
        continue;
      }

      // 未知字元：記錄錯誤並跳過，繼續掃描。
      error('無法辨識的字元「' + firstCp + '」', startLine, startCol);
      advance(firstCp);
    }

    return { tokens: tokens, errors: errors };
  }

  function scanNumber(src, i) {
    var j = i;
    if (src[j] === '0' && /[xXbBoO]/.test(src[j + 1] || '')) {
      var kind = src[j + 1].toLowerCase();
      j += 2;
      while (j < src.length) {
        var c = src[j];
        var ok = c === '_' ||
          (kind === 'x' && isHexDigit(c)) ||
          (kind === 'b' && (c === '0' || c === '1')) ||
          (kind === 'o' && c >= '0' && c <= '7');
        if (!ok) break;
        j++;
      }
      return src.slice(i, j);
    }
    var seenDot = false;
    while (j < src.length) {
      var d = src[j];
      if (isDigit(d) || d === '_') { j++; continue; }
      if (d === '.' && !seenDot && isDigit(src[j + 1] || '')) {
        seenDot = true; j++; continue;
      }
      break;
    }
    if (src[j] === 'e' || src[j] === 'E') {
      var k = j + 1;
      if (src[k] === '+' || src[k] === '-') k++;
      if (isDigit(src[k] || '')) {
        while (k < src.length && (isDigit(src[k]) || src[k] === '_')) k++;
        j = k;
      }
    }
    return src.slice(i, j);
  }

  function parseNumericLiteral(raw) {
    var clean = String(raw).replace(/_/g, '');
    var value = Number(clean);
    return isNaN(value) ? 0 : value;
  }

  function parseStringParts(raw, quote, base, errors) {
    // raw 含引號。回傳 text / interp 段落；interp 段落附遞迴 token。
    var inner = raw.slice(1);
    if (inner.length && inner[inner.length - 1] === quote) {
      inner = inner.slice(0, -1);
    }
    var parts = [];
    var buf = '';
    var bufRaw = '';
    var i = 0;
    function flush() {
      if (bufRaw.length || !parts.length) {
        parts.push({ kind: 'text', value: buf, raw: bufRaw });
      }
      buf = ''; bufRaw = '';
    }
    while (i < inner.length) {
      var ch = inner[i];
      if (ch === '\\') {
        var dec = decodeEscape(inner, i);
        buf += dec.value;
        bufRaw += inner.substr(i, dec.length);
        i += dec.length;
        continue;
      }
      if ((quote === '"' || quote === '`') && ch === '$' && inner[i + 1] === '{') {
        var end = scanInterpEnd(inner, i + 2);
        var exprSrc = end === -1 ? inner.slice(i + 2) : inner.slice(i + 2, end);
        flush();
        // 計算插值起點在原始碼中的行／欄（供改名與 lint 定位）。
        var before = raw.slice(0, i + 1);
        var nlCount = (before.match(/\n/g) || []).length;
        var lastNl = before.lastIndexOf('\n');
        var interpBase = {
          offset: base.offset + 1 + i + 2,
          line: base.line + nlCount,
          col: nlCount === 0 ? base.col + i + 3 : i - lastNl + 1
        };
        var sub = tokenizeInternal(exprSrc, interpBase);
        sub.errors.forEach(function (e) { errors.push(e); });
        parts.push({
          kind: 'interp', src: exprSrc, tokens: sub.tokens,
          start: interpBase.offset, line: interpBase.line, col: interpBase.col
        });
        i = end === -1 ? inner.length : end + 1;
        continue;
      }
      buf += ch;
      bufRaw += ch;
      i++;
    }
    flush();
    return parts;
  }

  function tokenize(src) {
    var result = tokenizeInternal(toSource(src));
    result.tokens.errors = result.errors;
    return result.tokens;
  }

  function tokenizeWithErrors(src) {
    return tokenizeInternal(toSource(src));
  }

  // 展開插值內的 token（供引用搜尋、改名、語意標記使用）。
  function flattenTokens(tokens) {
    var out = [];
    (tokens || []).forEach(function (tok) {
      out.push(tok);
      if (tok.type === 'string' && tok.interpTokens) {
        flattenTokens(tok.interpTokens).forEach(function (t) { out.push(t); });
      }
    });
    return out;
  }

  function significantTokens(tokens) {
    return (tokens || []).filter(function (t) { return t.type !== 'comment'; });
  }

  /* ------------------------------------------------------------------ */
  /* Parser-lite（容錯遞迴下降 + Pratt 運算子優先級）                    */
  /*                                                                    */
  /* AST 節點皆有 type/line/col/endLine。遇到語法錯誤時記錄並同步到     */
  /* 下一個敘述邊界，盡量產出可供 lint/analyze 使用的部份 AST。         */
  /* ------------------------------------------------------------------ */

  var PRECEDENCE = {
    'or': 1, '||': 1, '??': 1,
    'and': 2, '&&': 2,
    '==': 3, '!=': 3, '===': 3, '!==': 3,
    '<': 4, '>': 4, '<=': 4, '>=': 4, 'in': 4, 'instanceof': 4,
    '+': 5, '-': 5,
    '*': 6, '/': 6, '%': 6,
    '**': 7
  };
  var ASSIGN_OPS = Object.create(null);
  ['=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=']
    .forEach(function (o) { ASSIGN_OPS[o] = true; });

  function Parser(tokens, errors) {
    this.tokens = significantTokens(tokens);
    this.allTokens = tokens;
    this.pos = 0;
    this.errors = errors || [];
  }

  Parser.prototype.peek = function (ahead) {
    return this.tokens[this.pos + (ahead || 0)] || null;
  };
  Parser.prototype.atEnd = function () { return this.pos >= this.tokens.length; };
  Parser.prototype.next = function () { return this.tokens[this.pos++] || null; };
  Parser.prototype.check = function (value) {
    var t = this.peek();
    return !!t && t.value === value &&
      (t.type === 'op' || t.type === 'keyword');
  };
  Parser.prototype.checkType = function (type) {
    var t = this.peek();
    return !!t && t.type === type;
  };
  Parser.prototype.match = function (value) {
    if (this.check(value)) { this.pos++; return true; }
    return false;
  };
  Parser.prototype.error = function (message, tok) {
    var t = tok || this.peek() || this.tokens[this.tokens.length - 1];
    this.errors.push({
      line: t ? t.line : 1, col: t ? t.col : 1, message: message
    });
  };
  Parser.prototype.expect = function (value, what) {
    if (this.check(value)) return this.next();
    this.error('預期 ' + (what || ('「' + value + '」')) +
      '，但看到「' + (this.peek() ? this.peek().value : '檔案結尾') + '」');
    return null;
  };
  Parser.prototype.node = function (type, tok, fields) {
    var n = {
      type: type,
      line: tok ? tok.line : 1,
      col: tok ? tok.col : 1,
      endLine: tok ? tok.endLine : 1
    };
    if (fields) {
      Object.keys(fields).forEach(function (k) { n[k] = fields[k]; });
    }
    return n;
  };
  Parser.prototype.finish = function (node) {
    var prev = this.tokens[this.pos - 1];
    if (prev) node.endLine = prev.endLine;
    return node;
  };
  Parser.prototype.synchronize = function () {
    // 跳到下一個敘述邊界，避免一個錯誤連環爆發。
    while (!this.atEnd()) {
      var t = this.peek();
      if (t.value === ';') { this.pos++; return; }
      if (t.value === '}') return;
      if (t.type === 'keyword' &&
          ['let', 'const', 'var', 'fn', 'class', 'if', 'while', 'for',
           'return', 'try'].indexOf(t.value) !== -1) return;
      this.pos++;
    }
  };
  Parser.prototype.consumeSemicolon = function () {
    return this.match(';');
  };

  Parser.prototype.parseProgram = function () {
    var body = [];
    while (!this.atEnd()) {
      if (this.check('}')) {
        this.error('多餘的「}」');
        this.pos++;
        continue;
      }
      var before = this.pos;
      var stmt = this.parseStatement();
      if (stmt) body.push(stmt);
      if (this.pos === before) { // 保險：避免無限迴圈
        this.error('無法解析的敘述');
        this.pos++;
        this.synchronize();
      }
    }
    var lines = body.length ? body[body.length - 1].endLine : 1;
    return {
      type: 'Program', body: body, line: 1, col: 1, endLine: lines,
      errors: this.errors
    };
  };

  Parser.prototype.parseBlock = function () {
    var open = this.expect('{', '「{」');
    var body = [];
    while (!this.atEnd() && !this.check('}')) {
      var before = this.pos;
      var stmt = this.parseStatement();
      if (stmt) body.push(stmt);
      if (this.pos === before) { this.pos++; this.synchronize(); }
    }
    this.expect('}', '「}」');
    return this.finish(this.node('Block', open, { body: body }));
  };

  Parser.prototype.parseStatement = function () {
    var t = this.peek();
    if (!t) return null;
    if (t.value === ';') {
      this.next();
      return this.node('Empty', t, {});
    }
    if (t.value === '{') return this.parseBlock();
    if (t.type === 'keyword') {
      switch (t.value) {
        case 'let': case 'const': case 'var':
          return this.parseVarDecl(true);
        case 'fn': case 'function': {
          var fnTok = this.peek();
          var after = this.peek(1);
          if (after && after.type === 'ident') {
            return this.parseFunction(true);
          }
          // 匿名函數當敘述：走運算式路徑。
          void fnTok;
          break;
        }
        case 'class': return this.parseClass(true);
        case 'if': return this.parseIf();
        case 'while': return this.parseWhile();
        case 'do': return this.parseDoWhile();
        case 'for': return this.parseFor();
        case 'return': return this.parseReturn();
        case 'break': case 'continue': {
          this.next();
          var hadSemi = this.consumeSemicolon();
          return this.finish(this.node(
            t.value === 'break' ? 'Break' : 'Continue', t,
            { semicolon: hadSemi }));
        }
        case 'throw': {
          this.next();
          var thrown = this.parseExpression();
          var semiT = this.consumeSemicolon();
          return this.finish(this.node('Throw', t,
            { argument: thrown, semicolon: semiT }));
        }
        case 'try': return this.parseTry();
        case 'switch': return this.parseSwitch();
        case 'export': {
          this.next();
          this.match('default');
          var inner = this.parseStatement();
          return this.finish(this.node('Export', t, { declaration: inner }));
        }
        case 'import': return this.parseImport();
        default: break;
      }
    }
    var expr = this.parseExpression();
    if (!expr) { this.synchronize(); return null; }
    var semi = this.consumeSemicolon();
    return this.finish(this.node('ExprStmt', expr, {
      expression: expr, semicolon: semi, line: expr.line, col: expr.col
    }));
  };

  Parser.prototype.parseVarDecl = function (needSemi) {
    var kw = this.next(); // let / const / var
    var declarations = [];
    do {
      var nameTok = this.peek();
      var name = null;
      if (nameTok && nameTok.type === 'ident') {
        name = this.next().value;
      } else if (this.check('{') || this.check('[')) {
        // 解構宣告：收集其中的識別字當宣告名（容錯）。
        var pattern = this.parsePatternNames();
        name = pattern[0] || '_';
        declarations.push({
          name: name, extraNames: pattern.slice(1),
          line: nameTok ? nameTok.line : kw.line,
          col: nameTok ? nameTok.col : kw.col, init: null
        });
        if (this.match('=')) {
          declarations[declarations.length - 1].init = this.parseExpression();
        }
        continue;
      } else {
        this.error('宣告缺少變數名稱', nameTok);
        break;
      }
      var init = null;
      if (this.match('=')) init = this.parseExpression();
      declarations.push({
        name: name, line: nameTok.line, col: nameTok.col, init: init
      });
    } while (this.match(','));
    // for 標頭內的宣告不需要分號，標記為已有以免 lint 誤報。
    var semi = needSemi ? this.consumeSemicolon() : true;
    return this.finish(this.node('VarDecl', kw, {
      kind: kw.value, declarations: declarations, semicolon: semi
    }));
  };

  Parser.prototype.parsePatternNames = function () {
    var names = [];
    var depth = 0;
    while (!this.atEnd()) {
      var t = this.next();
      if (t.value === '{' || t.value === '[') depth++;
      else if (t.value === '}' || t.value === ']') {
        depth--;
        if (depth <= 0) break;
      } else if (t.type === 'ident') {
        var next = this.peek();
        if (!next || next.value !== ':') names.push(t.value);
      }
    }
    return names;
  };

  Parser.prototype.parseParams = function () {
    this.expect('(', '「(」');
    var params = [];
    while (!this.atEnd() && !this.check(')')) {
      var rest = this.match('...');
      var nameTok = this.peek();
      if (nameTok && nameTok.type === 'ident') {
        this.next();
        var def = null;
        if (this.match('=')) def = this.parseExpression();
        params.push({
          name: nameTok.value, line: nameTok.line, col: nameTok.col,
          defaultValue: def, rest: rest
        });
      } else {
        this.error('參數名稱不正確', nameTok);
        if (!this.atEnd()) this.pos++;
      }
      if (!this.match(',')) break;
    }
    this.expect(')', '「)」');
    return params;
  };

  Parser.prototype.parseFunction = function (isDecl) {
    var kw = this.next(); // fn / function
    var name = null;
    var nameTok = this.peek();
    if (nameTok && nameTok.type === 'ident') {
      name = this.next().value;
    } else {
      nameTok = kw;
      if (isDecl) this.error('函數宣告缺少名稱', kw);
    }
    var params = this.parseParams();
    var body = this.check('{') ? this.parseBlock()
      : this.node('Block', kw, { body: [] });
    return this.finish(this.node(isDecl ? 'FnDecl' : 'FnExpr', kw, {
      name: name, nameLine: nameTok.line, nameCol: nameTok.col,
      params: params, body: body
    }));
  };

  Parser.prototype.parseClass = function (isDecl) {
    var kw = this.next(); // class
    var name = null;
    var nameTok = this.peek();
    if (nameTok && nameTok.type === 'ident') {
      name = this.next().value;
    } else {
      nameTok = kw;
      if (isDecl) this.error('類別宣告缺少名稱', kw);
    }
    var superClass = null;
    if (this.match('extends')) superClass = this.parseUnary();
    this.expect('{', '「{」');
    var methods = [];
    var fields = [];
    while (!this.atEnd() && !this.check('}')) {
      if (this.match(';')) continue;
      var isStatic = this.match('static');
      var kindTok = this.peek();
      var kind = 'method';
      if (kindTok && (kindTok.value === 'get' || kindTok.value === 'set') &&
          this.peek(1) && this.peek(1).type === 'ident') {
        kind = kindTok.value;
        this.next();
      }
      var mTok = this.peek();
      if (!mTok || (mTok.type !== 'ident' && mTok.type !== 'keyword' &&
                    mTok.type !== 'string')) {
        this.error('類別成員名稱不正確', mTok);
        if (!this.atEnd()) this.pos++;
        continue;
      }
      this.next();
      var memberName = mTok.type === 'string' ? mTok.value : mTok.value;
      if (this.check('(')) {
        var params = this.parseParams();
        var body = this.check('{') ? this.parseBlock()
          : this.node('Block', mTok, { body: [] });
        methods.push(this.finish(this.node('Method', mTok, {
          name: memberName, nameLine: mTok.line, nameCol: mTok.col,
          params: params, body: body, static: isStatic, kind: kind
        })));
      } else {
        var init = null;
        if (this.match('=')) init = this.parseExpression();
        this.consumeSemicolon();
        fields.push({
          name: memberName, line: mTok.line, col: mTok.col, init: init
        });
      }
    }
    this.expect('}', '「}」');
    return this.finish(this.node(isDecl ? 'ClassDecl' : 'ClassExpr', kw, {
      name: name, nameLine: nameTok.line, nameCol: nameTok.col,
      superClass: superClass, methods: methods, fields: fields
    }));
  };

  Parser.prototype.parseIf = function () {
    var kw = this.next();
    this.expect('(', '「(」');
    var test = this.parseExpression();
    this.expect(')', '「)」');
    var consequent = this.parseStatement();
    var alternate = null;
    if (this.match('else')) alternate = this.parseStatement();
    return this.finish(this.node('If', kw, {
      test: test, consequent: consequent, alternate: alternate
    }));
  };

  Parser.prototype.parseWhile = function () {
    var kw = this.next();
    this.expect('(', '「(」');
    var test = this.parseExpression();
    this.expect(')', '「)」');
    var body = this.parseStatement();
    return this.finish(this.node('While', kw, { test: test, body: body }));
  };

  Parser.prototype.parseDoWhile = function () {
    var kw = this.next();
    var body = this.parseStatement();
    this.expect('while', 'while');
    this.expect('(', '「(」');
    var test = this.parseExpression();
    this.expect(')', '「)」');
    this.consumeSemicolon();
    return this.finish(this.node('DoWhile', kw, { test: test, body: body }));
  };

  Parser.prototype.parseFor = function () {
    var kw = this.next();
    this.expect('(', '「(」');
    var init = null;
    var isOf = false;
    var isIn = false;
    if (!this.check(';')) {
      var t = this.peek();
      if (t && t.type === 'keyword' &&
          (t.value === 'let' || t.value === 'const' || t.value === 'var')) {
        // 先偷看：let x of/in ... 還是傳統 for？
        var save = this.pos;
        var decl = this.parseVarDecl(false);
        if (this.check('of') || this.check('in')) {
          isOf = this.check('of');
          isIn = this.check('in');
          this.next();
          var right = this.parseExpression();
          this.expect(')', '「)」');
          var bodyOf = this.parseStatement();
          return this.finish(this.node(isOf ? 'ForOf' : 'ForIn', kw, {
            left: decl, right: right, body: bodyOf
          }));
        }
        init = decl;
        void save;
      } else {
        var expr = this.parseExpression();
        if (this.check('of') || this.check('in')) {
          isOf = this.check('of');
          isIn = this.check('in');
          this.next();
          var right2 = this.parseExpression();
          this.expect(')', '「)」');
          var body2 = this.parseStatement();
          return this.finish(this.node(isOf ? 'ForOf' : 'ForIn', kw, {
            left: expr, right: right2, body: body2
          }));
        }
        init = expr;
      }
    }
    this.expect(';', '「;」');
    var test = this.check(';') ? null : this.parseExpression();
    this.expect(';', '「;」');
    var update = this.check(')') ? null : this.parseExpression();
    this.expect(')', '「)」');
    var body = this.parseStatement();
    return this.finish(this.node('For', kw, {
      init: init, test: test, update: update, body: body
    }));
  };

  Parser.prototype.parseReturn = function () {
    var kw = this.next();
    var argument = null;
    var t = this.peek();
    if (t && t.value !== ';' && t.value !== '}' && t.line === kw.line) {
      argument = this.parseExpression();
    }
    var semi = this.consumeSemicolon();
    return this.finish(this.node('Return', kw,
      { argument: argument, semicolon: semi }));
  };

  Parser.prototype.parseTry = function () {
    var kw = this.next();
    var block = this.check('{') ? this.parseBlock() : this.parseStatement();
    var handler = null;
    var finalizer = null;
    if (this.match('catch')) {
      var param = null;
      if (this.match('(')) {
        var pTok = this.peek();
        if (pTok && pTok.type === 'ident') {
          param = { name: this.next().value, line: pTok.line, col: pTok.col };
        }
        this.expect(')', '「)」');
      }
      var catchBody = this.check('{') ? this.parseBlock()
        : this.parseStatement();
      handler = { param: param, body: catchBody };
    }
    if (this.match('finally')) {
      finalizer = this.check('{') ? this.parseBlock() : this.parseStatement();
    }
    if (!handler && !finalizer) this.error('try 缺少 catch 或 finally', kw);
    return this.finish(this.node('Try', kw, {
      block: block, handler: handler, finalizer: finalizer
    }));
  };

  Parser.prototype.parseSwitch = function () {
    var kw = this.next();
    this.expect('(', '「(」');
    var discriminant = this.parseExpression();
    this.expect(')', '「)」');
    this.expect('{', '「{」');
    var cases = [];
    while (!this.atEnd() && !this.check('}')) {
      var caseTok = this.peek();
      var test = null;
      if (this.match('case')) test = this.parseExpression();
      else if (!this.match('default')) {
        this.error('switch 內預期 case 或 default', caseTok);
        this.pos++;
        continue;
      }
      this.expect(':', '「:」');
      var body = [];
      while (!this.atEnd() && !this.check('}') &&
             !this.check('case') && !this.check('default')) {
        var stmt = this.parseStatement();
        if (stmt) body.push(stmt);
      }
      cases.push({ test: test, body: body, line: caseTok.line });
    }
    this.expect('}', '「}」');
    return this.finish(this.node('Switch', kw,
      { discriminant: discriminant, cases: cases }));
  };

  Parser.prototype.parseImport = function () {
    var kw = this.next();
    var names = [];
    var source = null;
    // 容錯吞掉 import 子句，收集識別字與來源字串。
    while (!this.atEnd() && !this.check(';')) {
      var t = this.next();
      if (t.type === 'string') { source = t.value; break; }
      if (t.type === 'ident') names.push(t.value);
      if (t.line > kw.line + 3) break;
    }
    this.consumeSemicolon();
    return this.finish(this.node('Import', kw,
      { names: names, source: source }));
  };

  /* ---------------- 運算式 ---------------- */

  Parser.prototype.parseExpression = function () {
    return this.parseAssignment();
  };

  Parser.prototype.parseAssignment = function () {
    var left = this.parseTernary();
    var t = this.peek();
    if (t && ASSIGN_OPS[t.value] && t.type === 'op') {
      this.next();
      var right = this.parseAssignment();
      return this.finish(this.node('Assign', t, {
        operator: t.value, left: left, right: right,
        line: left ? left.line : t.line, col: left ? left.col : t.col
      }));
    }
    return left;
  };

  Parser.prototype.parseTernary = function () {
    var test = this.parseBinary(1);
    if (this.check('?')) {
      var q = this.next();
      var consequent = this.parseAssignment();
      this.expect(':', '「:」');
      var alternate = this.parseAssignment();
      return this.finish(this.node('Ternary', q, {
        test: test, consequent: consequent, alternate: alternate,
        line: test ? test.line : q.line, col: test ? test.col : q.col
      }));
    }
    return test;
  };

  Parser.prototype.parseBinary = function (minPrec) {
    var left = this.parseUnary();
    while (true) {
      var t = this.peek();
      if (!t) break;
      var op = t.value;
      if (!(op in PRECEDENCE)) break;
      if (t.type !== 'op' && t.type !== 'keyword') break;
      var prec = PRECEDENCE[op];
      if (prec < minPrec) break;
      this.next();
      // ** 為右結合。
      var right = this.parseBinary(op === '**' ? prec : prec + 1);
      left = this.finish(this.node('Binary', t, {
        operator: op, left: left, right: right,
        line: left ? left.line : t.line, col: left ? left.col : t.col
      }));
    }
    return left;
  };

  Parser.prototype.parseUnary = function () {
    var t = this.peek();
    if (!t) return null;
    if ((t.type === 'op' && ['!', '-', '+', '~', '++', '--'].indexOf(t.value) !== -1) ||
        (t.type === 'keyword' &&
         ['not', 'typeof', 'delete', 'void', 'await'].indexOf(t.value) !== -1)) {
      this.next();
      var arg = this.parseUnary();
      return this.finish(this.node('Unary', t,
        { operator: t.value, argument: arg, prefix: true }));
    }
    if (t.type === 'keyword' && t.value === 'new') {
      this.next();
      var callee = this.parsePostfix();
      var args = [];
      if (callee && callee.type === 'Call') {
        args = callee.arguments;
        callee = callee.callee;
      }
      return this.finish(this.node('New', t,
        { callee: callee, arguments: args }));
    }
    return this.parsePostfix();
  };

  Parser.prototype.parsePostfix = function () {
    var expr = this.parsePrimary();
    while (true) {
      var t = this.peek();
      if (!t) break;
      if (t.value === '.' || t.value === '?.') {
        this.next();
        var propTok = this.peek();
        if (propTok && (propTok.type === 'ident' ||
                        propTok.type === 'keyword')) {
          this.next();
          expr = this.finish(this.node('Member', propTok, {
            object: expr, property: propTok.value, computed: false,
            optional: t.value === '?.',
            line: expr ? expr.line : propTok.line,
            col: expr ? expr.col : propTok.col,
            propertyLine: propTok.line, propertyCol: propTok.col
          }));
        } else {
          this.error('「.」之後缺少屬性名稱', propTok);
          break;
        }
        continue;
      }
      if (t.value === '[') {
        this.next();
        var index = this.parseExpression();
        this.expect(']', '「]」');
        expr = this.finish(this.node('Member', t, {
          object: expr, property: index, computed: true,
          line: expr ? expr.line : t.line, col: expr ? expr.col : t.col
        }));
        continue;
      }
      if (t.value === '(') {
        this.next();
        var args = [];
        while (!this.atEnd() && !this.check(')')) {
          if (this.match('...')) {
            var spreadArg = this.parseAssignment();
            args.push(this.node('Spread', t, { argument: spreadArg }));
          } else {
            args.push(this.parseAssignment());
          }
          if (!this.match(',')) break;
        }
        this.expect(')', '「)」');
        expr = this.finish(this.node('Call', t, {
          callee: expr, arguments: args,
          line: expr ? expr.line : t.line, col: expr ? expr.col : t.col
        }));
        continue;
      }
      if (t.value === '++' || t.value === '--') {
        this.next();
        expr = this.finish(this.node('Unary', t, {
          operator: t.value, argument: expr, prefix: false,
          line: expr ? expr.line : t.line, col: expr ? expr.col : t.col
        }));
        continue;
      }
      break;
    }
    return expr;
  };

  Parser.prototype.parsePrimary = function () {
    var t = this.peek();
    if (!t) {
      this.error('運算式不完整');
      return this.node('Literal', null, { value: null, kind: 'nil' });
    }
    if (t.type === 'number') {
      this.next();
      return this.node('Literal', t, {
        value: t.numericValue, raw: t.raw, kind: 'number'
      });
    }
    if (t.type === 'string') {
      this.next();
      var parts = (t.parts || []).map(function (p) {
        if (p.kind === 'text') return { kind: 'text', value: p.value };
        var sub = new Parser(p.tokens, []);
        var expr = sub.parseExpression();
        return { kind: 'interp', expression: expr, src: p.src };
      });
      return this.node('String', t, {
        value: t.value, raw: t.raw, quote: t.quote, parts: parts,
        hasInterp: t.hasInterp
      });
    }
    if (t.type === 'ident') {
      this.next();
      // 箭頭函數容錯：x => expr
      if (this.check('=>')) {
        this.next();
        return this.parseArrowBody(t, [{
          name: t.value, line: t.line, col: t.col
        }]);
      }
      return this.node('Ident', t, { name: t.value });
    }
    if (t.type === 'keyword') {
      switch (t.value) {
        case 'true': case 'false':
          this.next();
          return this.node('Literal', t,
            { value: t.value === 'true', kind: 'boolean' });
        case 'nil': case 'null':
          this.next();
          return this.node('Literal', t, { value: null, kind: 'nil' });
        case 'undefined':
          this.next();
          return this.node('Literal', t,
            { value: undefined, kind: 'undefined' });
        case 'this':
          this.next();
          return this.node('This', t, {});
        case 'super':
          this.next();
          return this.node('Super', t, {});
        case 'fn': case 'function':
          return this.parseFunction(false);
        case 'class':
          return this.parseClass(false);
        default:
          this.error('不預期的關鍵字「' + t.value + '」', t);
          this.next();
          return this.node('Literal', t, { value: null, kind: 'nil' });
      }
    }
    if (t.value === '(') {
      // 可能是括號運算式或箭頭函數參數列；先試箭頭。
      var save = this.pos;
      var params = null;
      try { params = this.tryParseArrowParams(); } catch (e) { params = null; }
      if (params && this.check('=>')) {
        this.next();
        return this.parseArrowBody(t, params);
      }
      this.pos = save;
      this.next();
      var inner = this.parseExpression();
      // 逗號運算式容錯：取最後一個。
      while (this.match(',')) inner = this.parseExpression();
      this.expect(')', '「)」');
      if (inner) inner.parenthesized = true;
      return inner;
    }
    if (t.value === '[') return this.parseArray();
    if (t.value === '{') return this.parseObject();
    this.error('不預期的「' + t.value + '」', t);
    this.next();
    return this.node('Literal', t, { value: null, kind: 'nil' });
  };

  Parser.prototype.tryParseArrowParams = function () {
    // 只接受 (a, b) / () 形式，失敗回 null 並由呼叫端回復位置。
    if (!this.check('(')) return null;
    var ahead = this.pos + 1;
    var params = [];
    var tok = this.tokens[ahead];
    if (tok && tok.value === ')') {
      this.pos = ahead + 1;
      return params;
    }
    while (tok && tok.type === 'ident') {
      params.push({ name: tok.value, line: tok.line, col: tok.col });
      ahead++;
      tok = this.tokens[ahead];
      if (tok && tok.value === ',') { ahead++; tok = this.tokens[ahead]; continue; }
      break;
    }
    if (tok && tok.value === ')' && params.length) {
      this.pos = ahead + 1;
      return params;
    }
    return null;
  };

  Parser.prototype.parseArrowBody = function (tok, params) {
    var body;
    if (this.check('{')) body = this.parseBlock();
    else {
      var expr = this.parseAssignment();
      body = this.node('Block', tok, {
        body: [this.node('Return', tok, { argument: expr })]
      });
    }
    return this.finish(this.node('FnExpr', tok, {
      name: null, params: params, body: body, arrow: true
    }));
  };

  Parser.prototype.parseArray = function () {
    var open = this.next(); // [
    var elements = [];
    while (!this.atEnd() && !this.check(']')) {
      if (this.match(',')) { elements.push(null); continue; }
      if (this.match('...')) {
        elements.push(this.node('Spread', open,
          { argument: this.parseAssignment() }));
      } else {
        elements.push(this.parseAssignment());
      }
      if (!this.match(',')) break;
    }
    this.expect(']', '「]」');
    return this.finish(this.node('Array', open, { elements: elements }));
  };

  Parser.prototype.parseObject = function () {
    var open = this.next(); // {
    var properties = [];
    while (!this.atEnd() && !this.check('}')) {
      if (this.match('...')) {
        properties.push({
          key: null, spread: true,
          value: this.parseAssignment(), line: open.line, col: open.col
        });
      } else {
        var keyTok = this.peek();
        var key = null;
        var computed = false;
        if (this.check('[')) {
          this.next();
          key = this.parseExpression();
          this.expect(']', '「]」');
          computed = true;
        } else if (keyTok && (keyTok.type === 'ident' ||
                              keyTok.type === 'keyword' ||
                              keyTok.type === 'string' ||
                              keyTok.type === 'number')) {
          this.next();
          key = keyTok.type === 'string' ? keyTok.value : keyTok.value;
        } else {
          this.error('物件鍵不正確', keyTok);
          if (!this.atEnd()) this.pos++;
          continue;
        }
        if (this.check('(') && !computed) {
          var params = this.parseParams();
          var mBody = this.check('{') ? this.parseBlock()
            : this.node('Block', keyTok, { body: [] });
          properties.push({
            key: key, computed: false, line: keyTok.line, col: keyTok.col,
            value: this.node('FnExpr', keyTok, {
              name: typeof key === 'string' ? key : null,
              params: params, body: mBody
            })
          });
        } else if (this.match(':')) {
          properties.push({
            key: key, computed: computed,
            line: keyTok ? keyTok.line : open.line,
            col: keyTok ? keyTok.col : open.col,
            value: this.parseAssignment()
          });
        } else {
          // 簡寫 {x}
          properties.push({
            key: key, computed: false, shorthand: true,
            line: keyTok.line, col: keyTok.col,
            value: this.node('Ident', keyTok, { name: key })
          });
        }
      }
      if (!this.match(',')) break;
    }
    this.expect('}', '「}」');
    return this.finish(this.node('Object', open, { properties: properties }));
  };

  function parseSource(src) {
    var lexed = tokenizeInternal(toSource(src));
    var parser = new Parser(lexed.tokens, lexed.errors.slice());
    var ast = parser.parseProgram();
    return {
      ast: ast, tokens: lexed.tokens, errors: parser.errors
    };
  }

  function parse(src) {
    return parseSource(src).ast;
  }

  /* ------------------------------------------------------------------ */
  /* AST 走訪與作用域分析                                               */
  /* ------------------------------------------------------------------ */

  function isAstNode(v) {
    return !!v && typeof v === 'object' && typeof v.type === 'string';
  }

  function walkAst(node, visitor, parent) {
    if (!isAstNode(node)) return;
    if (visitor(node, parent || null) === false) return;
    Object.keys(node).forEach(function (key) {
      if (key === 'errors') return;
      var value = node[key];
      if (Array.isArray(value)) {
        value.forEach(function (item) {
          if (isAstNode(item)) walkAst(item, visitor, node);
          else if (item && typeof item === 'object') {
            Object.keys(item).forEach(function (k2) {
              if (isAstNode(item[k2])) walkAst(item[k2], visitor, node);
            });
          }
        });
      } else if (isAstNode(value)) {
        walkAst(value, visitor, node);
      } else if (value && typeof value === 'object' &&
                 (key === 'handler' || key === 'parts')) {
        Object.keys(value).forEach(function (k2) {
          if (isAstNode(value[k2])) walkAst(value[k2], visitor, node);
        });
      }
    });
    // 字串插值內的運算式
    if (node.type === 'String' && node.parts) {
      node.parts.forEach(function (p) {
        if (p.kind === 'interp' && p.expression) {
          walkAst(p.expression, visitor, node);
        }
      });
    }
    if (node.type === 'Try' && node.handler && node.handler.body) {
      walkAst(node.handler.body, visitor, node);
    }
  }

  var scopeSeq = 0;
  function makeScope(kind, name, parent, node) {
    return {
      id: ++scopeSeq, kind: kind, name: name || null, parent: parent,
      node: node || null, declarations: [], byName: Object.create(null),
      children: [], depth: parent ? parent.depth + 1 : 0
    };
  }

  function declare(scope, decl) {
    decl.scope = scope;
    decl.references = decl.references || [];
    decl.assignments = decl.assignments || [];
    decl.reassigned = false;
    if (!scope.byName[decl.name]) scope.byName[decl.name] = [];
    scope.byName[decl.name].push(decl);
    scope.declarations.push(decl);
    return decl;
  }

  function resolveName(scope, name) {
    var s = scope;
    while (s) {
      if (s.byName[name] && s.byName[name].length) {
        return s.byName[name][s.byName[name].length - 1];
      }
      s = s.parent;
    }
    return null;
  }

  function outerDeclaration(scope, name) {
    var s = scope ? scope.parent : null;
    while (s) {
      if (s.byName[name] && s.byName[name].length) {
        return s.byName[name][s.byName[name].length - 1];
      }
      s = s.parent;
    }
    return null;
  }

  // 作用域分析：回傳 {root, scopes, declarations, references}
  function analyzeScopes(ast) {
    var root = makeScope('global', '<global>', null, ast);
    var scopes = [root];
    var declarations = [];
    var references = [];

    function newScope(kind, name, parent, node) {
      var s = makeScope(kind, name, parent, node);
      parent.children.push(s);
      scopes.push(s);
      return s;
    }
    function addDecl(scope, decl) {
      declarations.push(declare(scope, decl));
      return decl;
    }
    function addRef(scope, name, line, col, kind, fnName) {
      var target = resolveName(scope, name);
      var ref = {
        name: name, line: line, col: col, kind: kind,
        scope: scope, resolved: target, inFunction: fnName || null
      };
      references.push(ref);
      if (target) {
        target.references.push(ref);
        if (kind === 'write' || kind === 'readwrite') {
          target.assignments.push(ref);
          target.reassigned = true;
        }
      }
      return ref;
    }

    function visitFunction(node, scope, fnName, displayName) {
      var fnScope = newScope('function', displayName || node.name || '<匿名>',
        scope, node);
      node._scope = fnScope;
      (node.params || []).forEach(function (p) {
        addDecl(fnScope, {
          name: p.name, kind: 'param', line: p.line, col: p.col,
          node: node, init: p.defaultValue || null
        });
        if (p.defaultValue) visit(p.defaultValue, fnScope, displayName);
      });
      if (node.body) visitBlockBody(node.body, fnScope, displayName);
      return fnScope;
    }

    function visitBlockBody(block, scope, fnName) {
      (block.body || []).forEach(function (stmt) {
        visit(stmt, scope, fnName);
      });
    }

    function visit(node, scope, fnName) {
      if (!isAstNode(node)) return;
      switch (node.type) {
        case 'Program':
          node.body.forEach(function (s) { visit(s, scope, fnName); });
          break;
        case 'Block': {
          var bs = newScope('block', null, scope, node);
          node._scope = bs;
          visitBlockBody(node, bs, fnName);
          break;
        }
        case 'VarDecl':
          node.declarations.forEach(function (d) {
            addDecl(scope, {
              name: d.name, kind: node.kind, line: d.line, col: d.col,
              node: node, init: d.init || null
            });
            (d.extraNames || []).forEach(function (extra) {
              addDecl(scope, {
                name: extra, kind: node.kind, line: d.line, col: d.col,
                node: node, init: null
              });
            });
            if (d.init) visit(d.init, scope, fnName);
          });
          break;
        case 'FnDecl': {
          if (node.name) {
            addDecl(scope, {
              name: node.name, kind: 'function',
              line: node.nameLine, col: node.nameCol, node: node, init: node
            });
          }
          visitFunction(node, scope, fnName, node.name);
          break;
        }
        case 'FnExpr': {
          var display = node.name || fnName;
          var fnScope = newScope('function', display || '<匿名>', scope, node);
          node._scope = fnScope;
          if (node.name) {
            addDecl(fnScope, {
              name: node.name, kind: 'function',
              line: node.nameLine || node.line,
              col: node.nameCol || node.col, node: node, init: node
            });
          }
          (node.params || []).forEach(function (p) {
            addDecl(fnScope, {
              name: p.name, kind: 'param', line: p.line, col: p.col,
              node: node, init: p.defaultValue || null
            });
            if (p.defaultValue) visit(p.defaultValue, fnScope, display);
          });
          if (node.body) visitBlockBody(node.body, fnScope, display);
          break;
        }
        case 'ClassDecl': case 'ClassExpr': {
          if (node.name && node.type === 'ClassDecl') {
            addDecl(scope, {
              name: node.name, kind: 'class',
              line: node.nameLine, col: node.nameCol, node: node, init: node
            });
          }
          if (node.superClass) visit(node.superClass, scope, fnName);
          (node.fields || []).forEach(function (f) {
            if (f.init) visit(f.init, scope, fnName);
          });
          (node.methods || []).forEach(function (m) {
            var label = (node.name || '<匿名類別>') + '.' + m.name;
            visitFunction(m, scope, fnName, label);
          });
          break;
        }
        case 'Method':
          visitFunction(node, scope, fnName, node.name);
          break;
        case 'For': case 'ForOf': case 'ForIn': {
          var fs = newScope('block', null, scope, node);
          node._scope = fs;
          if (node.left) visit(node.left, fs, fnName);
          if (node.init) visit(node.init, fs, fnName);
          if (node.right) visit(node.right, fs, fnName);
          if (node.test) visit(node.test, fs, fnName);
          if (node.update) visit(node.update, fs, fnName);
          if (node.body) visit(node.body, fs, fnName);
          break;
        }
        case 'Try': {
          if (node.block) visit(node.block, scope, fnName);
          if (node.handler) {
            var cs = newScope('block', null, scope, node);
            if (node.handler.param) {
              addDecl(cs, {
                name: node.handler.param.name, kind: 'catch',
                line: node.handler.param.line,
                col: node.handler.param.col, node: node, init: null
              });
            }
            if (node.handler.body) {
              if (node.handler.body.type === 'Block') {
                visitBlockBody(node.handler.body, cs, fnName);
              } else visit(node.handler.body, cs, fnName);
            }
          }
          if (node.finalizer) visit(node.finalizer, scope, fnName);
          break;
        }
        case 'Assign': {
          if (node.left && node.left.type === 'Ident') {
            addRef(scope, node.left.name, node.left.line, node.left.col,
              node.operator === '=' ? 'write' : 'readwrite', fnName);
          } else if (node.left) {
            visit(node.left, scope, fnName);
          }
          if (node.right) visit(node.right, scope, fnName);
          break;
        }
        case 'Unary': {
          if ((node.operator === '++' || node.operator === '--') &&
              node.argument && node.argument.type === 'Ident') {
            addRef(scope, node.argument.name, node.argument.line,
              node.argument.col, 'readwrite', fnName);
          } else if (node.argument) {
            visit(node.argument, scope, fnName);
          }
          break;
        }
        case 'Ident':
          addRef(scope, node.name, node.line, node.col, 'read', fnName);
          break;
        case 'Member':
          if (node.object) visit(node.object, scope, fnName);
          if (node.computed && isAstNode(node.property)) {
            visit(node.property, scope, fnName);
          }
          break;
        case 'Object':
          (node.properties || []).forEach(function (p) {
            if (p.computed && isAstNode(p.key)) visit(p.key, scope, fnName);
            if (p.value) visit(p.value, scope, fnName);
          });
          break;
        case 'Import':
          (node.names || []).forEach(function (name) {
            addDecl(scope, {
              name: name, kind: 'import', line: node.line,
              col: node.col, node: node, init: null
            });
          });
          break;
        case 'Export':
          if (node.declaration) visit(node.declaration, scope, fnName);
          break;
        default:
          // 其餘節點：遞迴所有子節點。
          Object.keys(node).forEach(function (key) {
            if (key === '_scope' || key === 'errors') return;
            var value = node[key];
            if (Array.isArray(value)) {
              value.forEach(function (item) {
                if (isAstNode(item)) visit(item, scope, fnName);
                else if (item && typeof item === 'object') {
                  Object.keys(item).forEach(function (k2) {
                    if (isAstNode(item[k2])) visit(item[k2], scope, fnName);
                  });
                }
              });
            } else if (isAstNode(value)) {
              visit(value, scope, fnName);
            }
          });
          if (node.type === 'String' && node.parts) {
            node.parts.forEach(function (p) {
              if (p.kind === 'interp' && p.expression) {
                visit(p.expression, scope, fnName);
              }
            });
          }
          break;
      }
    }

    visit(ast, root, null);
    return {
      root: root, scopes: scopes,
      declarations: declarations, references: references
    };
  }

  /* ------------------------------------------------------------------ */
  /* Formatter                                                          */
  /*                                                                    */
  /* 策略：保留原始換行結構（不拆行／不併行），逐行重排縮排與 token    */
  /* 間距、摺疊連續空行。這保證冪等性，且字串／註解內容永不被改寫；    */
  /* 跨行字串與區塊註解的內部行原樣保留。                               */
  /* opts: {indent: number|string, quotes:'preserve'|'double'|'single', */
  /*        semicolons: true|false|null, maxBlankLines: number}         */
  /* ------------------------------------------------------------------ */

  var CONTROL_KEYWORDS = Object.create(null);
  ['if', 'while', 'for', 'catch', 'switch', 'with'].forEach(function (k) {
    CONTROL_KEYWORDS[k] = true;
  });
  var WORD_KEYWORDS = Object.create(null);
  ['let', 'const', 'var', 'fn', 'function', 'class', 'extends', 'return',
   'throw', 'new', 'typeof', 'delete', 'void', 'in', 'of', 'instanceof',
   'else', 'try', 'finally', 'do', 'case', 'default', 'import', 'export',
   'from', 'as', 'static', 'get', 'set', 'async', 'await', 'yield',
   'and', 'or', 'not'
  ].forEach(function (k) { WORD_KEYWORDS[k] = true; });

  function isUnaryContext(prev) {
    if (!prev) return true;
    if (prev.type === 'op') {
      return [')', ']', '++', '--'].indexOf(prev.value) === -1;
    }
    if (prev.type === 'keyword') {
      return ['return', 'throw', 'case', 'typeof', 'not', 'and', 'or',
              'in', 'of', 'instanceof', 'new', 'delete', 'void', 'else',
              'do'].indexOf(prev.value) !== -1;
    }
    return false;
  }

  // 判斷 prev 與 cur 之間是否需要一個空格（同行重建用）。
  function needsSpace(prev, cur, prevPrev) {
    if (!prev) return false;
    var p = prev.value;
    var c = cur.value;
    // 註解前留一個空格。
    if (cur.type === 'comment') return true;
    if (prev.type === 'comment') return true;
    // 貼齊的標點
    if (c === ',' || c === ';' || c === ')' || c === ']' || c === '.') {
      return false;
    }
    if (p === '(' || p === '[' || p === '.' || p === '?.') return false;
    if (c === '?.') return false;
    if (c === '++' || c === '--') return false;
    if (p === '++' || p === '--') {
      // 前置 ++x 不留空；後置 x++ 之後視下一個 token。
      return !(cur.type === 'ident');
    }
    // 呼叫／索引貼齊
    if (c === '(') {
      if (prev.type === 'ident') return false;
      if (p === ')' || p === ']') return false;
      if (prev.type === 'keyword' && CONTROL_KEYWORDS[p]) return true;
      if (p === 'fn' || p === 'function') return false;
      if (prev.type === 'keyword') return true;
      if (prev.type === 'op') return BINARY_OPS[p] ? true : false;
      return false;
    }
    if (c === '[') {
      if (prev.type === 'ident' || prev.type === 'string' ||
          p === ')' || p === ']') return false;
      if (prev.type === 'op') return BINARY_OPS[p] ? true : false;
      if (prev.type === 'keyword') return true;
      return false;
    }
    if (c === '{') {
      if (p === '(' || p === '[') return false;
      return true;
    }
    if (p === '{') return c !== '}';
    if (c === '}') return p !== '{';
    if (p === '}') return true;
    // 物件／三元冒號與問號
    if (c === ':') return false;
    if (p === ':') return true;
    if (c === '?') return true;
    if (p === '?') return true;
    // 一元運算子貼齊其運算元
    if ((p === '!' || p === '~') && prev.type === 'op') return false;
    if ((p === '-' || p === '+') && isUnaryContext(prevPrev)) return false;
    if (p === 'not' || p === 'typeof' || p === 'delete' || p === 'void') {
      return true;
    }
    if (c === '!' || c === '~') return true;
    // 二元運算子兩側留空
    if (prev.type === 'op' && BINARY_OPS[p]) return true;
    if (cur.type === 'op' && BINARY_OPS[c]) return true;
    if (p === 'and' || p === 'or' || c === 'and' || c === 'or') return true;
    if (c === 'in' || c === 'of' || c === 'instanceof' ||
        p === 'in' || p === 'of' || p === 'instanceof') return true;
    if (c === '=>') return true;
    if (p === '=>') return true;
    if (p === ',') return true;
    if (p === ';') return true;
    // 關鍵字與相鄰詞之間留空
    if (prev.type === 'keyword' && WORD_KEYWORDS[p]) return true;
    if (cur.type === 'keyword' && WORD_KEYWORDS[c]) return true;
    // 詞與詞之間留空（ident/number/string/keyword 彼此）
    var wordy = { ident: 1, number: 1, string: 1, keyword: 1 };
    if (wordy[prev.type] && wordy[cur.type]) return true;
    if (prev.type === 'string' && cur.type === 'op') return true;
    return false;
  }

  function convertQuotes(tok, quotes) {
    if (!quotes || quotes === 'preserve' || tok.type !== 'string') {
      return tok.raw;
    }
    var target = quotes === 'single' ? "'" : '"';
    if (tok.quote === target || tok.quote === '`') return tok.raw;
    if (tok.hasInterp) return tok.raw; // 插值只能留在雙引號
    if (target === '"' && tok.value.indexOf('${') !== -1) return tok.raw;
    if (tok.value.indexOf('\n') !== -1) return tok.raw;
    return quoteString(tok.value, target);
  }

  function format(src, opts) {
    opts = opts || {};
    var source = toSource(src).replace(/\r\n?/g, '\n');
    if (!source.trim()) return source.trim() === '' ? '' : source;
    var indentUnit = typeof opts.indent === 'string' ? opts.indent
      : repeatStr(' ', typeof opts.indent === 'number' ? opts.indent : 2);
    var maxBlank = typeof opts.maxBlankLines === 'number'
      ? Math.max(0, opts.maxBlankLines) : 1;
    var quotes = opts.quotes || 'preserve';
    var semicolons = hasOwn(opts, 'semicolons') ? opts.semicolons : null;

    var lines = source.split('\n');
    var lexed = tokenizeInternal(source);
    var tokens = lexed.tokens;

    // 每行起始的 token、以及「行首落在跨行 token 內部」的標記。
    var tokensByLine = Object.create(null);
    var insideMultiline = Object.create(null);
    tokens.forEach(function (tok) {
      if (!tokensByLine[tok.line]) tokensByLine[tok.line] = [];
      tokensByLine[tok.line].push(tok);
      for (var l = tok.line + 1; l <= tok.endLine; l++) {
        insideMultiline[l] = tok;
      }
    });

    var out = [];
    var braceDepth = 0;
    var parenDepth = 0;
    var bracketDepth = 0;
    var pendingBlank = 0;
    var prevSignificant = null; // 上一行最後一個非註解 token

    function flushBlank() {
      if (out.length && pendingBlank > 0) {
        var n = Math.min(pendingBlank, maxBlank);
        for (var b = 0; b < n; b++) out.push('');
      }
      pendingBlank = 0;
    }

    for (var li = 0; li < lines.length; li++) {
      var lineNo = li + 1;
      var rawLine = lines[li];
      var lineTokens = tokensByLine[lineNo] || [];

      if (!rawLine.trim() && !insideMultiline[lineNo]) {
        pendingBlank++;
        continue;
      }

      // 行首在跨行字串／註解內部：原樣保留（只去行尾空白）。
      if (insideMultiline[lineNo]) {
        flushBlank();
        out.push(rawLine.replace(/[ \t]+$/, ''));
        // 若跨行 token 在本行結束，其後 token 影響深度。
        lineTokens.forEach(function (tok) { updateDepths(tok); });
        var sig = lastSignificant(lineTokens);
        if (sig) prevSignificant = sig;
        continue;
      }

      if (!lineTokens.length) {
        // 理論上不應發生（非空行必有 token）；保險原樣輸出。
        flushBlank();
        out.push(rawLine.replace(/[ \t]+$/, ''));
        continue;
      }

      flushBlank();

      var first = lineTokens[0];
      var depth = braceDepth;
      if (first.value === '}' || first.value === ')' ||
          first.value === ']') {
        depth = Math.max(0, depth - 1);
      } else if (first.value === 'else' || first.value === 'catch' ||
                 first.value === 'finally') {
        depth = Math.max(0, depth - 1);
      }
      var continuation = 0;
      if (first.value !== '}' && first.value !== ')' &&
          first.value !== ']') {
        if (parenDepth > 0 || bracketDepth > 0) continuation = 1;
        else if (prevSignificant && isContinuationEnd(prevSignificant)) {
          continuation = 1;
        }
      }
      var indent = repeatStr(indentUnit, depth + continuation);

      // 本行含有跨行 token：只重排首行縮排，內容原樣。
      var spansBeyond = lineTokens.some(function (tok) {
        return tok.endLine > lineNo;
      });
      if (spansBeyond) {
        out.push(indent + rawLine.trim());
        lineTokens.forEach(function (tok) {
          if (tok.endLine === lineNo) updateDepths(tok);
        });
        var sig2 = lastSignificant(lineTokens.filter(function (tok) {
          return tok.endLine === lineNo;
        }));
        if (sig2) prevSignificant = sig2;
        continue;
      }

      // 一般行：重建 token 間距。
      var workTokens = lineTokens.slice();
      if (semicolons === false) {
        workTokens = stripTrailingSemicolon(workTokens, parenDepth);
      }
      var text = '';
      for (var ti = 0; ti < workTokens.length; ti++) {
        var tok = workTokens[ti];
        var prev = ti > 0 ? workTokens[ti - 1] : null;
        var prevPrev = ti > 1 ? workTokens[ti - 2]
          : (ti === 1 ? prevSignificant : null);
        if (prev && needsSpace(prev, tok, prevPrev)) text += ' ';
        text += convertQuotes(tok, quotes);
      }
      if (semicolons === true) {
        text += maybeSemicolon(workTokens, lines, li, tokensByLine,
          parenDepth, bracketDepth);
      }
      out.push(indent + text);

      lineTokens.forEach(function (tok) { updateDepths(tok); });
      var sig3 = lastSignificant(lineTokens);
      if (sig3) prevSignificant = sig3;
    }

    while (out.length && out[out.length - 1] === '') out.pop();
    return out.join('\n') + '\n';

    function updateDepths(tok) {
      if (tok.type !== 'op') return;
      if (tok.value === '{') braceDepth++;
      else if (tok.value === '}') braceDepth = Math.max(0, braceDepth - 1);
      else if (tok.value === '(') parenDepth++;
      else if (tok.value === ')') parenDepth = Math.max(0, parenDepth - 1);
      else if (tok.value === '[') bracketDepth++;
      else if (tok.value === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    }
    function lastSignificant(list) {
      for (var i = list.length - 1; i >= 0; i--) {
        if (list[i].type !== 'comment') return list[i];
      }
      return null;
    }
    function isContinuationEnd(tok) {
      if (tok.type === 'op') {
        return BINARY_OPS[tok.value] || tok.value === ',' ||
          tok.value === '?' || tok.value === ':' || tok.value === '.';
      }
      return tok.value === 'and' || tok.value === 'or';
    }
  }

  function stripTrailingSemicolon(lineTokens, parenDepthBefore) {
    var sig = lineTokens.filter(function (t) { return t.type !== 'comment'; });
    if (!sig.length) return lineTokens;
    var last = sig[sig.length - 1];
    if (last.value !== ';') return lineTokens;
    // for 標頭內的分號（括號未閉合）不可移除。
    var depth = parenDepthBefore;
    for (var i = 0; i < lineTokens.length; i++) {
      var t = lineTokens[i];
      if (t === last) break;
      if (t.value === '(') depth++;
      else if (t.value === ')') depth--;
    }
    if (depth > 0) return lineTokens;
    if (sig.length >= 2 && sig[sig.length - 2].value === ';') {
      return lineTokens;
    }
    return lineTokens.filter(function (t) { return t !== last; });
  }

  function maybeSemicolon(lineTokens, lines, li, tokensByLine,
                          parenDepthBefore, bracketDepthBefore) {
    var sig = lineTokens.filter(function (t) { return t.type !== 'comment'; });
    if (!sig.length) return '';
    var last = sig[sig.length - 1];
    var first = sig[0];
    if ([';', '{', '}', ',', '(', '[', '?', ':', '.', '=>']
        .indexOf(last.value) !== -1) return '';
    if (last.type === 'op' && BINARY_OPS[last.value]) return '';
    if (last.value === 'else' || last.value === 'try' ||
        last.value === 'finally' || last.value === 'do') return '';
    // 括號／中括號未閉合：還在運算式中間。
    var pd = parenDepthBefore;
    var bd = bracketDepthBefore;
    lineTokens.forEach(function (t) {
      if (t.value === '(') pd++;
      else if (t.value === ')') pd--;
      else if (t.value === '[') bd++;
      else if (t.value === ']') bd--;
    });
    if (pd > 0 || bd > 0) return '';
    // 控制標頭 if (...) / while (...) / fn f(...) / class X 不加分號。
    if (last.value === ')' &&
        (CONTROL_KEYWORDS[first.value] || first.value === 'fn' ||
         first.value === 'function' || first.value === 'catch')) return '';
    if (first.value === 'class' && last.type === 'ident') return '';
    if (first.value === 'else' && sig.length === 1) return '';
    // 下一行以延續符號開頭時不加（避免切斷運算式）。
    for (var n = li + 1; n < lines.length; n++) {
      if (!lines[n].trim()) continue;
      var nextTokens = tokensByLine[n + 1] || [];
      var nextFirst = nextTokens.filter(function (t) {
        return t.type !== 'comment';
      })[0];
      if (nextFirst && (nextFirst.value === '.' ||
          nextFirst.value === '?' || nextFirst.value === ':' ||
          (nextFirst.type === 'op' && BINARY_OPS[nextFirst.value]) ||
          nextFirst.value === 'and' || nextFirst.value === 'or')) {
        return '';
      }
      break;
    }
    // 只有註解或標籤式行不加。
    if (sig.length === 2 && sig[1].value === ':' ) return '';
    return ';';
  }

  function formatRange(src, startLine, endLine, opts) {
    // 只格式化指定行範圍（IDE 用）；範圍外原樣保留。
    var lines = splitLines(src);
    var start = Math.max(1, startLine || 1);
    var end = Math.min(lines.length, endLine || lines.length);
    var slice = lines.slice(start - 1, end).join('\n');
    var formatted = format(slice, opts).replace(/\n$/, '');
    var head = lines.slice(0, start - 1);
    var tail = lines.slice(end);
    return head.concat(formatted.split('\n'), tail).join('\n');
  }

  /* ------------------------------------------------------------------ */
  /* Linter                                                             */
  /* ------------------------------------------------------------------ */

  var CAMEL_CASE_RE = /^[a-z][a-zA-Z0-9]*$/;
  var PASCAL_CASE_RE = /^[A-Z][a-zA-Z0-9]*$/;
  var UPPER_SNAKE_RE = /^[A-Z][A-Z0-9_]*$/;
  var SNAKE_CASE_RE = /^[a-z][a-z0-9_]*$/;

  function hasCjk(name) {
    return /[\u3400-\u9fff\uf900-\ufaff]/.test(name);
  }

  function lint(src, opts) {
    opts = opts || {};
    var source = toSource(src);
    var maxLineLength = typeof opts.maxLineLength === 'number'
      ? opts.maxLineLength : 100;
    var maxParams = typeof opts.maxParams === 'number' ? opts.maxParams : 5;
    var maxDepth = typeof opts.maxDepth === 'number' ? opts.maxDepth : 5;
    var allowedMagic = opts.allowedMagicNumbers || [-1, 0, 1, 2, 10, 100];
    var disabled = Object.create(null);
    (opts.disable || []).forEach(function (r) { disabled[r] = true; });
    var extraGlobals = Object.create(null);
    (opts.globals || []).forEach(function (g) { extraGlobals[g] = true; });

    var issues = [];
    function report(rule, line, col, message, severity) {
      if (disabled[rule]) return;
      issues.push({
        line: line || 1, col: col || 1, rule: rule,
        severity: severity || (LINT_RULES[rule]
          ? LINT_RULES[rule].severity : 'warning'),
        message: message
      });
    }

    var parsed = parseSource(source);
    var ast = parsed.ast;
    var tokens = parsed.tokens;
    var lines = splitLines(source);

    // 語法／詞彙錯誤
    parsed.errors.forEach(function (e) {
      report('parse-error', e.line, e.col, e.message);
    });

    // 逐行檢查：長行、行尾空白
    lines.forEach(function (text, idx) {
      var expanded = text.replace(/\t/g, '  ');
      if (countCodePoints(expanded) > maxLineLength) {
        report('long-line', idx + 1, maxLineLength + 1,
          '此行長達 ' + countCodePoints(expanded) + ' 字元，超過上限 ' +
          maxLineLength + '，建議折行');
      }
      var trailing = /[ \t]+$/.exec(text);
      if (trailing && text.trim()) {
        report('trailing-whitespace', idx + 1,
          text.length - trailing[0].length + 1, '行尾有多餘空白');
      }
    });

    // TODO／FIXME（只看註解 token，不誤報字串內容）
    tokens.forEach(function (tok) {
      if (tok.type !== 'comment') return;
      var m = /\b(TODO|FIXME|XXX|HACK)\b[:：]?\s*(.*)/.exec(tok.value);
      if (m) {
        report('todo-fixme', tok.line, tok.col,
          '留有 ' + m[1] + (m[2] ? '：' + m[2].trim() : '') +
          '，記得回來處理');
      }
    });

    // ==／!= 風格（token 層級，字串內不誤報）
    significantTokens(tokens).forEach(function (tok) {
      if (tok.value === '==' || tok.value === '!=') {
        report('eqeqeq-style', tok.line, tok.col,
          '建議使用 ' + (tok.value === '==' ? '===' : '!==') +
          ' 取代 ' + tok.value + '，避免隱含型別轉換');
      }
    });

    // 作用域相關規則
    var scopeInfo = analyzeScopes(ast);
    var declarations = scopeInfo.declarations;
    var references = scopeInfo.references;

    // 未宣告（輕量）：無法解析且非內建／全域者。
    var reportedUndeclared = Object.create(null);
    references.forEach(function (ref) {
      if (ref.resolved) return;
      if (BUILTIN_SET[ref.name] || extraGlobals[ref.name]) return;
      var key = ref.name + '@' + ref.line + ':' + ref.col;
      if (reportedUndeclared[key]) return;
      reportedUndeclared[key] = true;
      report('undeclared-var-lite', ref.line, ref.col,
        '「' + ref.name + '」未宣告就使用，是否打錯字或忘了 let／const？');
    });

    declarations.forEach(function (decl) {
      var name = decl.name;
      var readRefs = decl.references.filter(function (r) {
        return r.kind === 'read' || r.kind === 'readwrite';
      });
      var isExported = decl.node && decl.node.type === 'Export';

      // 未使用（_ 開頭視為刻意忽略；catch 參數不報）
      if (!readRefs.length && name[0] !== '_' && decl.kind !== 'catch' &&
          decl.kind !== 'import' && !isExported) {
        if (decl.kind === 'param') {
          report('unused-var', decl.line, decl.col,
            '參數「' + name + '」從未被使用');
        } else if (decl.kind === 'function') {
          report('unused-var', decl.line, decl.col,
            '函數「' + name + '」宣告了卻從未被呼叫');
        } else if (decl.kind === 'class') {
          report('unused-var', decl.line, decl.col,
            '類別「' + name + '」宣告了卻從未被使用');
        } else {
          report('unused-var', decl.line, decl.col,
            '變數「' + name + '」宣告了卻從未被使用');
        }
      }

      // 遮蔽外層宣告
      var outer = outerDeclaration(decl.scope, name);
      if (outer && decl.kind !== 'function') {
        report('shadowing', decl.line, decl.col,
          '「' + name + '」遮蔽了外層第 ' + outer.line +
          ' 行的同名宣告，容易看錯');
      }

      // 同作用域重複宣告（函數重宣告容忍，視為覆寫）
      var siblings = decl.scope.byName[name] || [];
      if (siblings.length > 1 && siblings[0] !== decl &&
          decl.kind !== 'function' && siblings[0].kind !== 'function') {
        report('duplicate-declaration', decl.line, decl.col,
          '「' + name + '」在此作用域已於第 ' + siblings[0].line +
          ' 行宣告過');
      }

      // var／let 應改 const
      if (decl.kind === 'var') {
        report('no-var-style', decl.line, decl.col,
          '避免使用 var，改用 let 或 const（「' + name + '」）');
      } else if (decl.kind === 'let' && decl.init && !decl.reassigned &&
                 readRefs.length) {
        report('no-var-style', decl.line, decl.col,
          '「' + name + '」從未重新指派，建議改用 const');
      }

      // const 重新指派
      if (decl.kind === 'const' && decl.assignments.length) {
        decl.assignments.forEach(function (a) {
          report('const-reassign', a.line, a.col,
            '「' + name + '」是 const，不能重新指派');
        });
      }

      // 命名風格
      if (!hasCjk(name) && name[0] !== '_' && name.length > 1) {
        if (decl.kind === 'class') {
          if (!PASCAL_CASE_RE.test(name)) {
            report('inconsistent-naming', decl.line, decl.col,
              '類別名稱「' + name + '」建議使用 PascalCase');
          }
        } else if (decl.kind === 'const' && UPPER_SNAKE_RE.test(name)) {
          // 常數全大寫可接受
        } else if (!CAMEL_CASE_RE.test(name) &&
                   !PASCAL_CASE_RE.test(name)) {
          if (SNAKE_CASE_RE.test(name)) {
            report('inconsistent-naming', decl.line, decl.col,
              '「' + name + '」使用 snake_case，建議改為 camelCase');
          } else if (name.indexOf('_') !== -1) {
            report('inconsistent-naming', decl.line, decl.col,
              '「' + name + '」命名風格不一致，建議使用 camelCase');
          }
        }
      }
    });

    // AST 結構規則：不可達、空區塊、參數過多、巢狀過深、缺分號
    checkBlocks(ast, report, maxParams);
    checkNesting(ast, report, maxDepth);
    checkSemicolons(ast, report);

    // 魔法數字：const 宣告與允許清單除外；陣列索引與負號一併考量。
    checkMagicNumbers(ast, report, allowedMagic);

    issues.sort(function (a, b) {
      return a.line - b.line || a.col - b.col ||
        (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0);
    });
    // 去重（同規則同位置）
    var seen = Object.create(null);
    return issues.filter(function (issue) {
      var key = issue.rule + '@' + issue.line + ':' + issue.col;
      if (seen[key]) return false;
      seen[key] = true;
      return true;
    });
  }

  function checkBlocks(ast, report, maxParams) {
    walkAst(ast, function (node) {
      if (node.type === 'Block') {
        var stmts = node.body || [];
        var terminated = null;
        stmts.forEach(function (stmt) {
          if (terminated && stmt.type !== 'Empty') {
            report('unreachable-code', stmt.line, stmt.col,
              '此敘述位於 ' + terminated + ' 之後，永遠執行不到');
            terminated = null; // 每段只報第一個，避免洗版
          }
          if (stmt.type === 'Return') terminated = 'return';
          else if (stmt.type === 'Break') terminated = 'break';
          else if (stmt.type === 'Continue') terminated = 'continue';
          else if (stmt.type === 'Throw') terminated = 'throw';
        });
      }
      if ((node.type === 'FnDecl' || node.type === 'FnExpr' ||
           node.type === 'Method') &&
          node.params && node.params.length > maxParams) {
        report('too-many-params', node.line, node.col,
          '函數「' + (node.name || '匿名') + '」有 ' + node.params.length +
          ' 個參數，超過建議上限 ' + maxParams + '，考慮改傳物件');
      }
    });

    // 空區塊需要父節點脈絡，單獨走訪敘述。
    (function visit(node) {
      if (!isAstNode(node)) return;
      function emptyBody(body, what, line, col) {
        if (body && body.type === 'Block' &&
            !(body.body || []).some(function (s) {
              return s.type !== 'Empty';
            })) {
          report('empty-block', line, col, what + '是空的');
        }
      }
      if (node.type === 'If') {
        emptyBody(node.consequent, 'if 區塊', node.line, node.col);
        if (node.alternate && node.alternate.type === 'Block') {
          emptyBody(node.alternate, 'else 區塊',
            node.alternate.line, node.alternate.col);
        }
      } else if (node.type === 'While' || node.type === 'For' ||
                 node.type === 'ForOf' || node.type === 'ForIn') {
        emptyBody(node.body, '迴圈主體', node.line, node.col);
      } else if (node.type === 'FnDecl' || node.type === 'FnExpr' ||
                 node.type === 'Method') {
        emptyBody(node.body, '函數「' + (node.name || '匿名') + '」主體',
          node.line, node.col);
      } else if (node.type === 'ClassDecl' || node.type === 'ClassExpr') {
        if (!(node.methods || []).length && !(node.fields || []).length) {
          report('empty-block', node.line, node.col,
            '類別「' + (node.name || '匿名') + '」沒有任何成員');
        }
      } else if (node.type === 'Try') {
        emptyBody(node.block, 'try 區塊', node.line, node.col);
        if (node.handler && node.handler.body &&
            node.handler.body.type === 'Block' &&
            !(node.handler.body.body || []).length) {
          report('empty-catch', node.handler.body.line,
            node.handler.body.col,
            'catch 區塊為空，錯誤會被默默吞掉，至少記錄或重新拋出');
        }
      }
      Object.keys(node).forEach(function (key) {
        if (key === '_scope' || key === 'errors') return;
        var value = node[key];
        if (Array.isArray(value)) {
          value.forEach(function (item) {
            if (isAstNode(item)) visit(item);
            else if (item && typeof item === 'object') {
              Object.keys(item).forEach(function (k2) {
                if (isAstNode(item[k2])) visit(item[k2]);
              });
            }
          });
        } else if (isAstNode(value)) visit(value);
      });
      if (node.type === 'Try' && node.handler && node.handler.body) {
        visit(node.handler.body);
      }
      if (node.type === 'String' && node.parts) {
        node.parts.forEach(function (p) {
          if (p.kind === 'interp' && p.expression) visit(p.expression);
        });
      }
    })(ast);
  }

  function checkNesting(ast, report, maxDepth) {
    var reported = Object.create(null);
    (function visit(node, depth) {
      if (!isAstNode(node)) return;
      var nextDepth = depth;
      if (['If', 'While', 'DoWhile', 'For', 'ForOf', 'ForIn', 'Try',
           'Switch'].indexOf(node.type) !== -1) {
        nextDepth = depth + 1;
        if (nextDepth > maxDepth && !reported[node.line]) {
          reported[node.line] = true;
          report('deep-nesting', node.line, node.col,
            '巢狀深度達 ' + nextDepth + ' 層，建議提早 return 或拆函數');
        }
      }
      if (node.type === 'FnDecl' || node.type === 'FnExpr' ||
          node.type === 'Method') {
        nextDepth = 0; // 新函數重新計算
      }
      Object.keys(node).forEach(function (key) {
        if (key === '_scope' || key === 'errors') return;
        var value = node[key];
        if (Array.isArray(value)) {
          value.forEach(function (item) {
            if (isAstNode(item)) visit(item, nextDepth);
            else if (item && typeof item === 'object') {
              Object.keys(item).forEach(function (k2) {
                if (isAstNode(item[k2])) visit(item[k2], nextDepth);
              });
            }
          });
        } else if (isAstNode(value)) visit(value, nextDepth);
      });
      if (node.type === 'Try' && node.handler && node.handler.body) {
        visit(node.handler.body, nextDepth);
      }
    })(ast, 0);
  }

  function checkSemicolons(ast, report) {
    walkAst(ast, function (node) {
      if ((node.type === 'VarDecl' || node.type === 'ExprStmt' ||
           node.type === 'Return') && node.semicolon === false) {
        report('missing-semicolon', node.endLine || node.line, node.col,
          '敘述結尾缺少分號');
      }
    });
  }

  function checkMagicNumbers(ast, report, allowed) {
    var allowedSet = Object.create(null);
    allowed.forEach(function (n) { allowedSet[n] = true; });
    (function visit(node, inConst, parent) {
      if (!isAstNode(node)) return;
      if (node.type === 'Literal' && node.kind === 'number') {
        var value = node.value;
        var negated = parent && parent.type === 'Unary' &&
          parent.operator === '-';
        var effective = negated ? -value : value;
        var isIndex = parent && parent.type === 'Member' &&
          parent.computed && parent.property === node;
        if (!inConst && !isIndex && !allowedSet[effective] &&
            !allowedSet[value]) {
          report('magic-numbers', node.line, node.col,
            '魔法數字 ' + (node.raw || value) +
            '，建議抽成具名常數說明其意義');
        }
        return;
      }
      Object.keys(node).forEach(function (key) {
        if (key === '_scope' || key === 'errors') return;
        var value2 = node[key];
        var childConst = inConst ||
          (node.type === 'VarDecl' && node.kind === 'const');
        if (Array.isArray(value2)) {
          value2.forEach(function (item) {
            if (isAstNode(item)) visit(item, childConst, node);
            else if (item && typeof item === 'object') {
              Object.keys(item).forEach(function (k2) {
                if (isAstNode(item[k2])) visit(item[k2], childConst, node);
              });
            }
          });
        } else if (isAstNode(value2)) {
          visit(value2, childConst, node);
        }
      });
      if (node.type === 'String' && node.parts) {
        node.parts.forEach(function (p) {
          if (p.kind === 'interp' && p.expression) {
            visit(p.expression, inConst, node);
          }
        });
      }
      if (node.type === 'Try' && node.handler && node.handler.body) {
        visit(node.handler.body, inConst, node);
      }
    })(ast, false, null);
  }

  // 套用可自動修復的 lint 問題（行尾空白、prefer-const、eqeqeq）。
  function applyFixes(src, issues) {
    var source = toSource(src);
    var list = issues || lint(source);
    var lines = splitLines(source);
    var fixable = list.filter(function (issue) {
      return issue.rule === 'trailing-whitespace' ||
        issue.rule === 'no-var-style' || issue.rule === 'eqeqeq-style';
    });
    // 由後往前修，避免位置位移。
    fixable.sort(function (a, b) {
      return b.line - a.line || b.col - a.col;
    });
    var applied = 0;
    fixable.forEach(function (issue) {
      var idx = issue.line - 1;
      if (idx < 0 || idx >= lines.length) return;
      var text = lines[idx];
      if (issue.rule === 'trailing-whitespace') {
        var fixed = text.replace(/[ \t]+$/, '');
        if (fixed !== text) { lines[idx] = fixed; applied++; }
      } else if (issue.rule === 'no-var-style') {
        var fixed2 = text.replace(/\blet\b/, 'const')
          .replace(/\bvar\b/, 'let');
        if (fixed2 !== text) { lines[idx] = fixed2; applied++; }
      } else if (issue.rule === 'eqeqeq-style') {
        var col = issue.col - 1;
        var segment = text.substr(col, 2);
        if (segment === '==' && text[col + 2] !== '=') {
          lines[idx] = text.slice(0, col) + '===' + text.slice(col + 2);
          applied++;
        } else if (segment === '!=' && text[col + 2] !== '=') {
          lines[idx] = text.slice(0, col) + '!==' + text.slice(col + 2);
          applied++;
        }
      }
    });
    return { code: lines.join('\n'), applied: applied };
  }

  /* ------------------------------------------------------------------ */
  /* 靜態分析 analyze                                                   */
  /* ------------------------------------------------------------------ */

  function collectFunctions(ast) {
    var functions = [];
    var classes = [];
    (function visit(node, className, fnStack) {
      if (!isAstNode(node)) return;
      if (node.type === 'ClassDecl' || node.type === 'ClassExpr') {
        classes.push({
          name: node.name || '<匿名類別>', line: node.line,
          endLine: node.endLine, superClass: node.superClass &&
            node.superClass.type === 'Ident' ? node.superClass.name : null,
          methods: (node.methods || []).map(function (m) { return m.name; }),
          fields: (node.fields || []).map(function (f) { return f.name; })
        });
        (node.methods || []).forEach(function (m) {
          visit(m, node.name || '<匿名類別>', fnStack);
        });
        (node.fields || []).forEach(function (f) {
          if (f.init) visit(f.init, className, fnStack);
        });
        if (node.superClass) visit(node.superClass, className, fnStack);
        return;
      }
      if (node.type === 'FnDecl' || node.type === 'FnExpr' ||
          node.type === 'Method') {
        var display = node.type === 'Method'
          ? (className ? className + '.' : '') + node.name
          : (node.name || '<匿名函數>');
        var metrics = functionMetrics(node);
        functions.push({
          name: display,
          shortName: node.name || '<匿名函數>',
          kind: node.type === 'Method' ? 'method'
            : node.type === 'FnDecl' ? 'function' : 'function-expression',
          className: className || null,
          line: node.line, endLine: node.endLine,
          params: (node.params || []).map(function (p) { return p.name; }),
          paramCount: (node.params || []).length,
          cyclomatic: metrics.cyclomatic,
          cognitive: metrics.cognitive,
          lines: Math.max(1, (node.endLine || node.line) - node.line + 1),
          returns: metrics.returns,
          branches: metrics.branches,
          loops: metrics.loops,
          maxNesting: metrics.maxNesting,
          calls: metrics.calls
        });
        // 巢狀函數另外收集。
        var innerStack = fnStack.concat([display]);
        if (node.body) visit(node.body, className, innerStack);
        (node.params || []).forEach(function (p) {
          if (p.defaultValue) visit(p.defaultValue, className, innerStack);
        });
        return;
      }
      Object.keys(node).forEach(function (key) {
        if (key === '_scope' || key === 'errors') return;
        var value = node[key];
        if (Array.isArray(value)) {
          value.forEach(function (item) {
            if (isAstNode(item)) visit(item, className, fnStack);
            else if (item && typeof item === 'object') {
              Object.keys(item).forEach(function (k2) {
                if (isAstNode(item[k2])) visit(item[k2], className, fnStack);
              });
            }
          });
        } else if (isAstNode(value)) visit(value, className, fnStack);
      });
      if (node.type === 'Try' && node.handler && node.handler.body) {
        visit(node.handler.body, className, fnStack);
      }
      if (node.type === 'String' && node.parts) {
        node.parts.forEach(function (p) {
          if (p.kind === 'interp' && p.expression) {
            visit(p.expression, className, fnStack);
          }
        });
      }
    })(ast, null, []);
    return { functions: functions, classes: classes };
  }

  function functionMetrics(fnNode) {
    var cyclomatic = 1;
    var cognitive = 0;
    var returns = 0;
    var branches = 0;
    var loops = 0;
    var maxNesting = 0;
    var calls = [];
    (function visit(node, depth) {
      if (!isAstNode(node)) return;
      if (node !== fnNode &&
          (node.type === 'FnDecl' || node.type === 'FnExpr' ||
           node.type === 'Method' || node.type === 'ClassDecl' ||
           node.type === 'ClassExpr')) {
        return; // 巢狀函數／類別獨立計算
      }
      var nextDepth = depth;
      switch (node.type) {
        case 'If': case 'Ternary':
          cyclomatic++; branches++; cognitive += 1 + depth;
          nextDepth = depth + 1;
          break;
        case 'While': case 'DoWhile': case 'For': case 'ForOf':
        case 'ForIn':
          cyclomatic++; loops++; cognitive += 1 + depth;
          nextDepth = depth + 1;
          break;
        case 'Switch':
          branches++;
          nextDepth = depth + 1;
          break;
        case 'Return':
          returns++;
          break;
        case 'Call': {
          var calleeName = calleeDisplayName(node.callee);
          if (calleeName) calls.push(calleeName);
          break;
        }
        case 'Binary':
          if (node.operator === 'and' || node.operator === 'or' ||
              node.operator === '&&' || node.operator === '||') {
            cyclomatic++;
            cognitive += 1;
          }
          break;
        default:
          break;
      }
      if (node.type === 'Try' && node.handler) {
        cyclomatic++;
        cognitive += 1 + depth;
        nextDepth = depth + 1;
      }
      if (nextDepth > maxNesting) maxNesting = nextDepth;
      Object.keys(node).forEach(function (key) {
        if (key === '_scope' || key === 'errors') return;
        var value = node[key];
        if (Array.isArray(value)) {
          value.forEach(function (item) {
            if (isAstNode(item)) visit(item, nextDepth);
            else if (item && typeof item === 'object') {
              Object.keys(item).forEach(function (k2) {
                if (isAstNode(item[k2])) visit(item[k2], nextDepth);
              });
            }
          });
        } else if (isAstNode(value)) visit(value, nextDepth);
      });
      if (node.type === 'Try' && node.handler && node.handler.body) {
        visit(node.handler.body, nextDepth);
      }
      if (node.type === 'Switch') {
        (node.cases || []).forEach(function (c) {
          if (c.test) { cyclomatic++; branches++; }
        });
      }
      if (node.type === 'String' && node.parts) {
        node.parts.forEach(function (p) {
          if (p.kind === 'interp' && p.expression) {
            visit(p.expression, nextDepth);
          }
        });
      }
    })(fnNode.body || fnNode, 0);
    return {
      cyclomatic: cyclomatic, cognitive: cognitive, returns: returns,
      branches: branches, loops: loops, maxNesting: maxNesting,
      calls: uniqSorted(calls)
    };
  }

  function calleeDisplayName(callee) {
    if (!callee) return null;
    if (callee.type === 'Ident') return callee.name;
    if (callee.type === 'Member') {
      var obj = calleeDisplayName(callee.object) ||
        (callee.object && callee.object.type === 'This' ? 'this' : null);
      var prop = callee.computed ? '<computed>' : callee.property;
      return obj ? obj + '.' + prop : prop;
    }
    if (callee.type === 'Super') return 'super';
    return '<expression>';
  }

  function inferExprType(node, types, fnReturnTypes) {
    if (!isAstNode(node)) return 'unknown';
    switch (node.type) {
      case 'Literal':
        if (node.kind === 'number') return 'number';
        if (node.kind === 'boolean') return 'boolean';
        if (node.kind === 'nil') return 'nil';
        if (node.kind === 'undefined') return 'undefined';
        return 'unknown';
      case 'String': return 'string';
      case 'Array': return 'array';
      case 'Object': return 'object';
      case 'FnExpr': case 'FnDecl': return 'function';
      case 'ClassExpr': case 'ClassDecl': return 'class';
      case 'Ident':
        if (types[node.name]) return types[node.name];
        if (node.name === 'PI' || node.name === 'E' || node.name === 'TAU') {
          return 'number';
        }
        return 'unknown';
      case 'New': {
        var cls = calleeDisplayName(node.callee);
        return cls && cls !== '<expression>' ? cls : 'object';
      }
      case 'Unary':
        if (node.operator === '!' || node.operator === 'not') return 'boolean';
        if (node.operator === 'typeof') return 'string';
        if (node.operator === '-' || node.operator === '+' ||
            node.operator === '~' || node.operator === '++' ||
            node.operator === '--') return 'number';
        return 'unknown';
      case 'Binary': {
        var op = node.operator;
        if (['==', '!=', '===', '!==', '<', '>', '<=', '>=',
             'instanceof', 'in'].indexOf(op) !== -1) return 'boolean';
        var lt = inferExprType(node.left, types, fnReturnTypes);
        var rt = inferExprType(node.right, types, fnReturnTypes);
        if (op === '+') {
          if (lt === 'string' || rt === 'string') return 'string';
          if (lt === 'number' && rt === 'number') return 'number';
          // 輕量啟發式：兩側皆未知或一側為數字且另一側非字串時，
          // 多半是數值加法（例如 fn add(a, b) { return a + b; }）。
          if (lt === 'unknown' && rt === 'unknown') return 'number';
          if ((lt === 'number' && rt === 'unknown') ||
              (rt === 'number' && lt === 'unknown')) return 'number';
          return 'unknown';
        }
        if (op === 'and' || op === '&&' || op === 'or' || op === '||' ||
            op === '??') {
          return lt === rt ? lt : 'unknown';
        }
        if (['-', '*', '/', '%', '**', '&', '|', '^', '<<', '>>', '>>>']
            .indexOf(op) !== -1) return 'number';
        return 'unknown';
      }
      case 'Ternary': {
        var ct = inferExprType(node.consequent, types, fnReturnTypes);
        var at = inferExprType(node.alternate, types, fnReturnTypes);
        return ct === at ? ct : ct + '|' + at;
      }
      case 'Call': {
        var name = calleeDisplayName(node.callee);
        if (name && BUILTIN_RETURN_TYPES[name]) {
          return BUILTIN_RETURN_TYPES[name];
        }
        if (name && fnReturnTypes[name]) return fnReturnTypes[name];
        if (node.callee && node.callee.type === 'Member' &&
            !node.callee.computed) {
          var prop = node.callee.property;
          if (['toString', 'join', 'slice', 'trim', 'upper', 'lower']
              .indexOf(prop) !== -1) {
            return prop === 'slice' ? 'array|string' : 'string';
          }
          if (['push', 'indexOf', 'length'].indexOf(prop) !== -1) {
            return 'number';
          }
          if (['includes', 'contains', 'startsWith', 'endsWith', 'has']
              .indexOf(prop) !== -1) return 'boolean';
        }
        return 'unknown';
      }
      case 'Member':
        if (!node.computed && node.property === 'length') return 'number';
        return 'unknown';
      case 'Assign':
        return inferExprType(node.right, types, fnReturnTypes);
      default:
        return 'unknown';
    }
  }

  function inferTypes(ast, declarations) {
    var types = Object.create(null);
    var details = [];
    // 先收集函數回傳型別（return 運算式推論，迭代至穩定）。
    var fnReturnTypes = Object.create(null);
    var fnNodes = [];
    walkAst(ast, function (node) {
      if ((node.type === 'FnDecl' || node.type === 'Method') && node.name) {
        fnNodes.push(node);
      }
    });

    function mergeType(name, type) {
      if (!type || type === 'unknown') return false;
      if (!types[name]) { types[name] = type; return true; }
      if (types[name] === type) return false;
      var parts = types[name].split('|');
      type.split('|').forEach(function (p) {
        if (parts.indexOf(p) === -1) parts.push(p);
      });
      var merged = parts.join('|');
      if (merged === types[name]) return false;
      types[name] = merged;
      return true;
    }

    for (var round = 0; round < 6; round++) {
      var changed = false;
      fnNodes.forEach(function (fn) {
        var found = [];
        (function visit(node) {
          if (!isAstNode(node)) return;
          if (node !== fn && (node.type === 'FnDecl' ||
              node.type === 'FnExpr' || node.type === 'Method')) return;
          if (node.type === 'Return') {
            found.push(node.argument
              ? inferExprType(node.argument, types, fnReturnTypes) : 'nil');
          }
          Object.keys(node).forEach(function (key) {
            if (key === '_scope' || key === 'errors') return;
            var v = node[key];
            if (Array.isArray(v)) {
              v.forEach(function (item) {
                if (isAstNode(item)) visit(item);
                else if (item && typeof item === 'object') {
                  Object.keys(item).forEach(function (k2) {
                    if (isAstNode(item[k2])) visit(item[k2]);
                  });
                }
              });
            } else if (isAstNode(v)) visit(v);
          });
          if (node.type === 'Try' && node.handler && node.handler.body) {
            visit(node.handler.body);
          }
        })(fn.body || fn);
        var known = found.filter(function (t) { return t !== 'unknown'; });
        if (known.length) {
          var merged = uniqSorted(known).join('|');
          if (fnReturnTypes[fn.name] !== merged) {
            fnReturnTypes[fn.name] = merged;
            changed = true;
          }
        }
      });
      declarations.forEach(function (decl) {
        var type = 'unknown';
        if (decl.kind === 'function') type = 'function';
        else if (decl.kind === 'class') type = 'class';
        else if (decl.init) {
          type = inferExprType(decl.init, types, fnReturnTypes);
        }
        if (mergeType(decl.name, type)) changed = true;
      });
      // 指派也參與推論（x = "hi" 之後 x 為 string）。
      walkAst(ast, function (node) {
        if (node.type === 'Assign' && node.left &&
            node.left.type === 'Ident') {
          var t = inferExprType(node.right, types, fnReturnTypes);
          if (mergeType(node.left.name, t)) changed = true;
        }
      });
      if (!changed) break;
    }

    declarations.forEach(function (decl) {
      details.push({
        name: decl.name, kind: decl.kind, line: decl.line,
        type: types[decl.name] || 'unknown'
      });
    });
    var plain = Object.create(null);
    Object.keys(types).sort().forEach(function (k) { plain[k] = types[k]; });
    var plainReturns = Object.create(null);
    Object.keys(fnReturnTypes).sort().forEach(function (k) {
      plainReturns[k] = fnReturnTypes[k];
    });
    return { types: plain, details: details, returnTypes: plainReturns };
  }

  function buildCallGraph(ast) {
    var edges = [];
    var edgeSet = Object.create(null);
    var nodes = Object.create(null);
    function addEdge(caller, callee, line) {
      nodes[caller] = true;
      nodes[callee] = true;
      var key = caller + '->' + callee;
      if (!edgeSet[key]) {
        edgeSet[key] = { from: caller, to: callee, lines: [] };
        edges.push(edgeSet[key]);
      }
      edgeSet[key].lines.push(line);
    }
    (function visit(node, caller, className) {
      if (!isAstNode(node)) return;
      var nextCaller = caller;
      var nextClass = className;
      if (node.type === 'ClassDecl' || node.type === 'ClassExpr') {
        nextClass = node.name || '<匿名類別>';
        nodes[nextClass] = true;
      }
      if (node.type === 'FnDecl' || node.type === 'FnExpr' ||
          node.type === 'Method') {
        nextCaller = node.type === 'Method'
          ? (className ? className + '.' : '') + node.name
          : (node.name || caller);
        nodes[nextCaller] = true;
      }
      if (node.type === 'Call') {
        var callee = calleeDisplayName(node.callee);
        if (callee) addEdge(caller, callee, node.line);
      }
      if (node.type === 'New') {
        var cls = calleeDisplayName(node.callee);
        if (cls) addEdge(caller, cls, node.line);
      }
      Object.keys(node).forEach(function (key) {
        if (key === '_scope' || key === 'errors') return;
        var value = node[key];
        if (Array.isArray(value)) {
          value.forEach(function (item) {
            if (isAstNode(item)) visit(item, nextCaller, nextClass);
            else if (item && typeof item === 'object') {
              Object.keys(item).forEach(function (k2) {
                if (isAstNode(item[k2])) visit(item[k2], nextCaller, nextClass);
              });
            }
          });
        } else if (isAstNode(value)) visit(value, nextCaller, nextClass);
      });
      if (node.type === 'Try' && node.handler && node.handler.body) {
        visit(node.handler.body, nextCaller, nextClass);
      }
      if (node.type === 'String' && node.parts) {
        node.parts.forEach(function (p) {
          if (p.kind === 'interp' && p.expression) {
            visit(p.expression, nextCaller, nextClass);
          }
        });
      }
    })(ast, '<top-level>', null);

    var adjacency = Object.create(null);
    edges.forEach(function (e) {
      if (!adjacency[e.from]) adjacency[e.from] = [];
      if (adjacency[e.from].indexOf(e.to) === -1) adjacency[e.from].push(e.to);
    });
    Object.keys(adjacency).forEach(function (k) { adjacency[k].sort(); });
    return {
      nodes: Object.keys(nodes).sort(),
      edges: edges,
      adjacency: adjacency
    };
  }

  function identifierDependencies(scopeInfo) {
    // 識別字可能叫 constructor／__proto__，必須用無原型物件當 map。
    var byName = Object.create(null);
    scopeInfo.declarations.forEach(function (decl) {
      if (!byName[decl.name]) {
        byName[decl.name] = {
          name: decl.name, kind: decl.kind, declaredAt: [],
          uses: 0, usedBy: [], dependsOn: []
        };
      }
      byName[decl.name].declaredAt.push(decl.line);
      // 初始化運算式中引用的識別字 = 此宣告的相依。
      if (decl.init && isAstNode(decl.init)) {
        walkAst(decl.init, function (node) {
          if (node.type === 'Ident' && node.name !== decl.name &&
              byName[decl.name].dependsOn.indexOf(node.name) === -1) {
            byName[decl.name].dependsOn.push(node.name);
          }
        });
      }
    });
    scopeInfo.references.forEach(function (ref) {
      if (!byName[ref.name]) {
        byName[ref.name] = {
          name: ref.name, kind: BUILTIN_SET[ref.name] ? 'builtin' : 'external',
          declaredAt: [], uses: 0, usedBy: [], dependsOn: []
        };
      }
      byName[ref.name].uses++;
      var user = ref.inFunction || '<top-level>';
      if (byName[ref.name].usedBy.indexOf(user) === -1) {
        byName[ref.name].usedBy.push(user);
      }
    });
    Object.keys(byName).forEach(function (k) {
      byName[k].dependsOn.sort();
      byName[k].usedBy.sort();
      byName[k].declaredAt.sort(function (a, b) { return a - b; });
    });
    return byName;
  }

  function lineStats(src, tokens) {
    var lines = splitLines(src);
    var commentLines = Object.create(null);
    tokens.forEach(function (tok) {
      if (tok.type === 'comment') {
        for (var l = tok.line; l <= tok.endLine; l++) commentLines[l] = true;
      }
    });
    var blank = 0;
    var code = 0;
    lines.forEach(function (text, idx) {
      if (!text.trim()) blank++;
      else if (!commentLines[idx + 1] ||
               text.replace(/\/\/.*$/, '').trim()) code++;
    });
    return {
      total: lines.length && lines[lines.length - 1] === ''
        ? lines.length - 1 : lines.length,
      code: code, blank: blank,
      comment: Object.keys(commentLines).length
    };
  }

  function analyze(src) {
    var source = toSource(src);
    var parsed = parseSource(source);
    var ast = parsed.ast;
    var scopeInfo = analyzeScopes(ast);
    var collected = collectFunctions(ast);
    var functions = collected.functions;
    var typeInfo = inferTypes(ast, scopeInfo.declarations);
    var callGraph = buildCallGraph(ast);
    var stats = lineStats(source, parsed.tokens);

    var totalCyclomatic = functions.reduce(function (sum, f) {
      return sum + f.cyclomatic;
    }, 0);
    var totalCognitive = functions.reduce(function (sum, f) {
      return sum + f.cognitive;
    }, 0);
    var maxCyclomatic = functions.reduce(function (m, f) {
      return Math.max(m, f.cyclomatic);
    }, 0);
    var statements = 0;
    var branches = 0;
    walkAst(ast, function (node) {
      if (['VarDecl', 'ExprStmt', 'Return', 'If', 'While', 'For', 'ForOf',
           'ForIn', 'Try', 'Throw', 'Break', 'Continue', 'FnDecl',
           'ClassDecl', 'Switch'].indexOf(node.type) !== -1) statements++;
      if (['If', 'While', 'For', 'ForOf', 'ForIn', 'Ternary']
          .indexOf(node.type) !== -1) branches++;
    });

    // Halstead-lite：運算子／運算元詞彙量。
    var operators = Object.create(null);
    var operands = Object.create(null);
    var operatorCount = 0;
    var operandCount = 0;
    significantTokens(parsed.tokens).forEach(function (tok) {
      if (tok.type === 'op' || tok.type === 'keyword') {
        operators[tok.value] = true;
        operatorCount++;
      } else {
        operands[tok.value] = true;
        operandCount++;
      }
    });
    var vocab = Object.keys(operators).length + Object.keys(operands).length;
    var length = operatorCount + operandCount;
    var volume = vocab > 1 ? Math.round(length * (Math.log(vocab) / Math.LN2)) : 0;

    var variables = scopeInfo.declarations.map(function (decl) {
      return {
        name: decl.name, kind: decl.kind, line: decl.line, col: decl.col,
        scope: decl.scope ? (decl.scope.name || decl.scope.kind) : null,
        references: decl.references.length,
        reassigned: decl.reassigned,
        type: typeInfo.types[decl.name] || 'unknown'
      };
    });

    return {
      functions: functions,
      classes: collected.classes,
      variables: variables,
      complexity: {
        total: totalCyclomatic,
        totalCyclomatic: totalCyclomatic,
        totalCognitive: totalCognitive,
        average: functions.length
          ? Math.round((totalCyclomatic / functions.length) * 100) / 100 : 0,
        max: maxCyclomatic,
        functionCount: functions.length,
        classCount: collected.classes.length,
        statements: statements,
        branches: branches,
        lines: stats,
        tokens: significantTokens(parsed.tokens).length,
        halstead: { vocabulary: vocab, length: length, volume: volume }
      },
      typeInference: typeInfo.types,
      typeDetails: typeInfo.details,
      returnTypes: typeInfo.returnTypes,
      callGraph: callGraph,
      dependencies: identifierDependencies(scopeInfo),
      identifierDependencies: identifierDependencies(scopeInfo),
      scopes: scopeInfo.scopes.map(function (s) {
        return {
          id: s.id, kind: s.kind, name: s.name, depth: s.depth,
          declarations: s.declarations.map(function (d) { return d.name; })
        };
      }),
      errors: parsed.errors,
      native: nativeCapabilities()
    };
  }

  /* ------------------------------------------------------------------ */
  /* 文件產生 generateDocs                                              */
  /* ------------------------------------------------------------------ */

  function parseDocComment(raw) {
    var lines = [];
    if (raw.indexOf('///') === 0) {
      // 連續 /// 行會先合併成多行文字再一起解析，
      // 這樣 @example 之後的行才會正確歸入範例。
      lines = raw.split('\n').map(function (l) {
        return l.replace(/^\/\/\/\s?/, '');
      });
    } else if (raw.indexOf('/**') === 0) {
      lines = raw.replace(/^\/\*\*/, '').replace(/\*\/$/, '')
        .split('\n')
        .map(function (l) { return l.replace(/^\s*\*\s?/, ''); });
    } else {
      return null;
    }
    var doc = {
      description: [], params: [], returns: null, throws: [],
      examples: [], deprecated: null, see: [], author: null,
      since: null, tags: {}
    };
    var currentExample = null;
    lines.forEach(function (text) {
      var tagMatch = /^@(\w+)\s*(.*)$/.exec(text.trim());
      if (tagMatch) {
        currentExample = null;
        var tag = tagMatch[1];
        var rest = tagMatch[2];
        if (tag === 'param' || tag === 'arg' || tag === 'argument') {
          var pm = /^(?:\{([^}]*)\}\s*)?(\S+)\s*(?:[-–—:]\s*)?(.*)$/
            .exec(rest);
          if (pm) {
            doc.params.push({
              type: pm[1] || '', name: pm[2], description: pm[3] || ''
            });
          }
        } else if (tag === 'returns' || tag === 'return') {
          var rm = /^(?:\{([^}]*)\}\s*)?(.*)$/.exec(rest);
          doc.returns = { type: rm[1] || '', description: rm[2] || '' };
        } else if (tag === 'throws' || tag === 'throw' || tag === 'exception') {
          var tm = /^(?:\{([^}]*)\}\s*)?(.*)$/.exec(rest);
          doc.throws.push({ type: tm[1] || '', description: tm[2] || '' });
        } else if (tag === 'example') {
          currentExample = rest ? [rest] : [];
          doc.examples.push(currentExample);
        } else if (tag === 'deprecated') {
          doc.deprecated = rest || '已棄用';
        } else if (tag === 'see') {
          doc.see.push(rest);
        } else if (tag === 'author') {
          doc.author = rest;
        } else if (tag === 'since') {
          doc.since = rest;
        } else {
          if (!doc.tags[tag]) doc.tags[tag] = [];
          doc.tags[tag].push(rest);
        }
        return;
      }
      if (currentExample) currentExample.push(text);
      else doc.description.push(text);
    });
    doc.description = doc.description.join('\n').trim();
    doc.examples = doc.examples.map(function (ex) {
      return ex.join('\n').replace(/\s+$/, '');
    }).filter(function (ex) { return ex.trim(); });
    return doc;
  }

  function collectDocComments(tokens) {
    // 合併連續的 /// 行，並收集 /** */ 區塊；以結束行索引。
    var docs = [];
    var pending = null;
    tokens.forEach(function (tok) {
      if (tok.type !== 'comment' || !tok.doc) {
        if (tok.type !== 'comment') pending = null;
        return;
      }
      if (tok.block) {
        pending = null;
        docs.push({
          startLine: tok.line, endLine: tok.endLine, raw: tok.value
        });
        return;
      }
      if (pending && tok.line === pending.endLine + 1) {
        pending.endLine = tok.endLine;
        pending.raw += '\n' + tok.value;
        return;
      }
      pending = {
        startLine: tok.line, endLine: tok.endLine, raw: tok.value
      };
      docs.push(pending);
    });
    docs.forEach(function (d) { d.doc = parseDocComment(d.raw); });
    return docs;
  }

  function signatureOf(node) {
    if (node.type === 'FnDecl' || node.type === 'FnExpr' ||
        node.type === 'Method') {
      var params = (node.params || []).map(function (p) {
        return (p.rest ? '...' : '') + p.name;
      }).join(', ');
      var prefix = node.type === 'Method' ? '' : 'fn ';
      return prefix + (node.name || '匿名') + '(' + params + ')';
    }
    if (node.type === 'ClassDecl' || node.type === 'ClassExpr') {
      var sup = node.superClass && node.superClass.type === 'Ident'
        ? ' extends ' + node.superClass.name : '';
      return 'class ' + (node.name || '匿名') + sup;
    }
    if (node.type === 'VarDecl') {
      return node.kind + ' ' + node.declarations.map(function (d) {
        return d.name;
      }).join(', ');
    }
    return node.type;
  }

  function generateDocs(src, opts) {
    opts = opts || {};
    var source = toSource(src);
    var title = opts.title || 'WhiskyBoss Lang API 文件';
    var includeUndocumented = opts.includeUndocumented !== false;
    var parsed = parseSource(source);
    var docs = collectDocComments(parsed.tokens);
    var docByEndLine = Object.create(null);
    docs.forEach(function (d) { docByEndLine[d.endLine] = d.doc; });
    function docFor(node) {
      for (var l = node.line - 1; l >= Math.max(1, node.line - 3); l--) {
        if (docByEndLine[l]) return docByEndLine[l];
      }
      return null;
    }

    var entries = [];
    (function visit(node, className, depth) {
      if (!isAstNode(node)) return;
      var isFn = node.type === 'FnDecl' ||
        (node.type === 'FnExpr' && node.name);
      var isClass = node.type === 'ClassDecl';
      var isVar = node.type === 'VarDecl' && depth === 0;
      if (isFn || isClass || node.type === 'Method' || isVar) {
        var doc = docFor(node);
        if (doc || includeUndocumented) {
          entries.push({
            node: node, doc: doc, className: className,
            name: node.type === 'VarDecl'
              ? node.declarations.map(function (d) { return d.name; }).join(', ')
              : (className && node.type === 'Method'
                  ? className + '.' + node.name : node.name || '匿名'),
            kind: node.type === 'Method' ? '方法'
              : isClass ? '類別' : isVar ? '變數' : '函數',
            signature: signatureOf(node),
            line: node.line
          });
        }
      }
      if (isClass || node.type === 'ClassExpr') {
        (node.methods || []).forEach(function (m) {
          visit(m, node.name, depth + 1);
        });
        return;
      }
      var childDepth = (node.type === 'FnDecl' || node.type === 'FnExpr' ||
        node.type === 'Method') ? depth + 1 : depth;
      Object.keys(node).forEach(function (key) {
        if (key === '_scope' || key === 'errors') return;
        var value = node[key];
        if (Array.isArray(value)) {
          value.forEach(function (item) {
            if (isAstNode(item)) visit(item, className, childDepth);
          });
        } else if (isAstNode(value)) {
          visit(value, className, childDepth);
        }
      });
    })(parsed.ast, null, 0);

    entries.sort(function (a, b) { return a.line - b.line; });

    var out = [];
    out.push('# ' + title);
    out.push('');
    out.push('> 由 WhiskyBoss Lang 開發工具自動產生（來源共 ' +
      splitLines(source).length + ' 行）。');
    out.push('');
    if (!entries.length) {
      out.push('（此檔案沒有可文件化的宣告。）');
      out.push('');
      return out.join('\n');
    }
    out.push('## 目錄');
    out.push('');
    entries.forEach(function (entry) {
      var anchor = entry.name.toLowerCase()
        .replace(/[^a-z0-9\u3400-\u9fff]+/g, '-');
      out.push('- [' + entry.name + '](#' + anchor + ')（' +
        entry.kind + '，第 ' + entry.line + ' 行）');
    });
    out.push('');

    entries.forEach(function (entry) {
      var doc = entry.doc;
      out.push('## ' + entry.name);
      out.push('');
      out.push('```kavalan');
      out.push(entry.signature);
      out.push('```');
      out.push('');
      if (doc && doc.deprecated) {
        out.push('> ⚠️ **已棄用**：' + doc.deprecated);
        out.push('');
      }
      if (doc && doc.description) {
        out.push(doc.description);
        out.push('');
      } else if (!doc) {
        out.push('（尚無文件註解。）');
        out.push('');
      }
      var paramDocs = doc ? doc.params : [];
      var nodeParams = entry.node.params || [];
      if (nodeParams.length || paramDocs.length) {
        out.push('### 參數');
        out.push('');
        out.push('| 名稱 | 型別 | 說明 |');
        out.push('| --- | --- | --- |');
        var names = nodeParams.map(function (p) { return p.name; });
        paramDocs.forEach(function (p) {
          if (names.indexOf(p.name) === -1) names.push(p.name);
        });
        names.forEach(function (name) {
          var pd = paramDocs.filter(function (p) {
            return p.name === name;
          })[0];
          out.push('| `' + name + '` | ' +
            (pd && pd.type ? '`' + pd.type + '`' : '—') + ' | ' +
            (pd ? pd.description : '') + ' |');
        });
        out.push('');
      }
      if (doc && doc.returns) {
        out.push('### 回傳');
        out.push('');
        out.push((doc.returns.type ? '`' + doc.returns.type + '` ' : '') +
          doc.returns.description);
        out.push('');
      }
      if (doc && doc.throws.length) {
        out.push('### 可能拋出');
        out.push('');
        doc.throws.forEach(function (t) {
          out.push('- ' + (t.type ? '`' + t.type + '` ' : '') +
            t.description);
        });
        out.push('');
      }
      if (doc && doc.examples.length) {
        out.push('### 範例');
        out.push('');
        doc.examples.forEach(function (example) {
          out.push('```kavalan');
          out.push(example);
          out.push('```');
          out.push('');
        });
      }
      if (doc && doc.see.length) {
        out.push('### 另見');
        out.push('');
        doc.see.forEach(function (s) { out.push('- ' + s); });
        out.push('');
      }
      var meta = [];
      if (doc && doc.author) meta.push('作者：' + doc.author);
      if (doc && doc.since) meta.push('自 ' + doc.since + ' 起');
      meta.push('定義於第 ' + entry.line + ' 行');
      out.push('_' + meta.join(' · ') + '_');
      out.push('');
    });

    return out.join('\n').replace(/\n{3,}/g, '\n\n');
  }

  /* ------------------------------------------------------------------ */
  /* Transpiler：WhiskyBoss Lang -> JavaScript（AST 程式碼產生器）          */
  /* ------------------------------------------------------------------ */

  var JS_PRECEDENCE = {
    '||': 1, '??': 1, '&&': 2,
    '==': 3, '!=': 3, '===': 3, '!==': 3,
    '<': 4, '>': 4, '<=': 4, '>=': 4, 'in': 4, 'instanceof': 4,
    '+': 5, '-': 5, '*': 6, '/': 6, '%': 6, '**': 7
  };

  function mapOperator(op) {
    if (op === 'and') return '&&';
    if (op === 'or') return '||';
    if (op === 'not') return '!';
    return op;
  }

  function Transpiler(src, opts) {
    this.opts = opts || {};
    var parsed = parseSource(src);
    this.ast = parsed.ast;
    this.tokens = parsed.tokens;
    this.errors = parsed.errors;
    this.comments = this.tokens.filter(function (t) {
      return t.type === 'comment';
    });
    this.commentIndex = 0;
    var scopeInfo = analyzeScopes(this.ast);
    this.declared = Object.create(null);
    scopeInfo.declarations.forEach(function (d) {
      this.declared[d.name] = true;
    }, this);
    this.indentUnit = typeof this.opts.indent === 'string'
      ? this.opts.indent : repeatStr(' ',
        typeof this.opts.indent === 'number' ? this.opts.indent : 2);
  }

  Transpiler.prototype.isUserDefined = function (name) {
    return !!this.declared[name];
  };

  Transpiler.prototype.pendingComments = function (beforeLine, depth) {
    var out = [];
    if (this.opts.comments === false) return out;
    while (this.commentIndex < this.comments.length &&
           this.comments[this.commentIndex].line < beforeLine) {
      var comment = this.comments[this.commentIndex++];
      comment.value.split('\n').forEach(function (text) {
        out.push(repeatStr(this.indentUnit, depth) + text.trim());
      }, this);
    }
    return out;
  };

  Transpiler.prototype.generate = function () {
    var lines = [];
    if (this.opts.header !== false) {
      lines.push('// 由 WhiskyBoss Lang 轉譯為 JavaScript（lang2-tools transpile）');
      lines.push('// 對應關係：fn->function、print->console.log、' +
        'nil->null、and/or/not->&&/||/!、字串插值->樣板字串');
      lines.push("'use strict';");
      lines.push('');
    }
    var self = this;
    this.ast.body.forEach(function (stmt) {
      self.pendingComments(stmt.line, 0).forEach(function (l) {
        lines.push(l);
      });
      self.genStatement(stmt, 0).forEach(function (l) { lines.push(l); });
    });
    this.pendingComments(Infinity, 0).forEach(function (l) {
      lines.push(l);
    });
    return lines.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
  };

  Transpiler.prototype.pad = function (depth) {
    return repeatStr(this.indentUnit, depth);
  };

  Transpiler.prototype.genBlock = function (block, depth) {
    var lines = [];
    var self = this;
    var body = block && block.type === 'Block' ? block.body
      : block ? [block] : [];
    body.forEach(function (stmt) {
      self.pendingComments(stmt.line, depth).forEach(function (l) {
        lines.push(l);
      });
      self.genStatement(stmt, depth).forEach(function (l) { lines.push(l); });
    });
    return lines;
  };

  Transpiler.prototype.genStatement = function (node, depth) {
    var pad = this.pad(depth);
    if (!node) return [];
    switch (node.type) {
      case 'Empty':
        return [];
      case 'Block': {
        var inner = this.genBlock(node, depth + 1);
        return [pad + '{'].concat(inner, [pad + '}']);
      }
      case 'VarDecl': {
        var kind = node.kind === 'var' ? 'let' : node.kind;
        var decls = node.declarations.map(function (d) {
          var text = d.name;
          var extras = d.extraNames || [];
          if (extras.length) text += ', ' + extras.join(', ');
          if (d.init) text += ' = ' + this.genExpr(d.init, 0);
          return text;
        }, this);
        return [pad + kind + ' ' + decls.join(', ') + ';'];
      }
      case 'FnDecl':
        return this.genFunction(node, depth, true);
      case 'ClassDecl':
        return this.genClass(node, depth);
      case 'If': {
        var lines = [pad + 'if (' + this.genExpr(node.test, 0) + ') {'];
        lines = lines.concat(this.genBlock(node.consequent, depth + 1));
        if (node.alternate) {
          if (node.alternate.type === 'If') {
            var elseIf = this.genStatement(node.alternate, depth);
            elseIf[0] = pad + '} else ' + elseIf[0].trim();
            lines = lines.concat(elseIf);
          } else {
            lines.push(pad + '} else {');
            lines = lines.concat(this.genBlock(node.alternate, depth + 1));
            lines.push(pad + '}');
          }
        } else {
          lines.push(pad + '}');
        }
        return lines;
      }
      case 'While': {
        var w = [pad + 'while (' + this.genExpr(node.test, 0) + ') {'];
        return w.concat(this.genBlock(node.body, depth + 1), [pad + '}']);
      }
      case 'DoWhile': {
        var dw = [pad + 'do {'];
        dw = dw.concat(this.genBlock(node.body, depth + 1));
        dw.push(pad + '} while (' + this.genExpr(node.test, 0) + ');');
        return dw;
      }
      case 'For': {
        var init = '';
        if (node.init) {
          init = node.init.type === 'VarDecl'
            ? this.genStatement(node.init, 0)[0].trim().replace(/;$/, '')
            : this.genExpr(node.init, 0);
        }
        var test = node.test ? this.genExpr(node.test, 0) : '';
        var update = node.update ? this.genExpr(node.update, 0) : '';
        var head = pad + 'for (' + init + '; ' + test + '; ' + update + ') {';
        return [head].concat(this.genBlock(node.body, depth + 1),
          [pad + '}']);
      }
      case 'ForOf': case 'ForIn': {
        var left = node.left.type === 'VarDecl'
          ? this.genStatement(node.left, 0)[0].trim().replace(/;$/, '')
          : this.genExpr(node.left, 0);
        var kw = node.type === 'ForOf' ? 'of' : 'in';
        var head2 = pad + 'for (' + left + ' ' + kw + ' ' +
          this.genExpr(node.right, 0) + ') {';
        return [head2].concat(this.genBlock(node.body, depth + 1),
          [pad + '}']);
      }
      case 'Return':
        return [pad + 'return' +
          (node.argument ? ' ' + this.genExpr(node.argument, 0) : '') + ';'];
      case 'Break':
        return [pad + 'break;'];
      case 'Continue':
        return [pad + 'continue;'];
      case 'Throw':
        return [pad + 'throw ' + this.genExpr(node.argument, 0) + ';'];
      case 'Try': {
        var t = [pad + 'try {'];
        t = t.concat(this.genBlock(node.block, depth + 1));
        if (node.handler) {
          var param = node.handler.param
            ? ' (' + node.handler.param.name + ')' : '';
          t.push(pad + '} catch' + param + ' {');
          t = t.concat(this.genBlock(node.handler.body, depth + 1));
        }
        if (node.finalizer) {
          t.push(pad + '} finally {');
          t = t.concat(this.genBlock(node.finalizer, depth + 1));
        }
        t.push(pad + '}');
        return t;
      }
      case 'Switch': {
        var sw = [pad + 'switch (' + this.genExpr(node.discriminant, 0) + ') {'];
        var self = this;
        (node.cases || []).forEach(function (c) {
          sw.push(self.pad(depth + 1) + (c.test
            ? 'case ' + self.genExpr(c.test, 0) + ':' : 'default:'));
          (c.body || []).forEach(function (stmt) {
            self.genStatement(stmt, depth + 2).forEach(function (l) {
              sw.push(l);
            });
          });
        });
        sw.push(pad + '}');
        return sw;
      }
      case 'Import': {
        var names = (node.names || []).join(', ');
        var source = node.source ? quoteString(node.source, "'") : "''";
        return [pad + '// import {' + names + '} from ' + source +
          '（轉譯時保留為註解，請依目標環境調整）'];
      }
      case 'Export':
        return node.declaration
          ? this.genStatement(node.declaration, depth) : [];
      case 'ExprStmt':
        return [pad + this.genExpr(node.expression, 0) + ';'];
      default:
        return [pad + this.genExpr(node, 0) + ';'];
    }
  };

  Transpiler.prototype.genParams = function (params) {
    return (params || []).map(function (p) {
      var text = (p.rest ? '...' : '') + p.name;
      if (p.defaultValue) text += ' = ' + this.genExpr(p.defaultValue, 0);
      return text;
    }, this).join(', ');
  };

  Transpiler.prototype.genFunction = function (node, depth, isDecl) {
    var pad = this.pad(depth);
    var head = pad + (isDecl ? '' : '') + 'function' +
      (node.name ? ' ' + node.name : '') +
      '(' + this.genParams(node.params) + ') {';
    var lines = [head].concat(this.genBlock(node.body, depth + 1));
    lines.push(pad + '}' + (isDecl ? '' : ''));
    return lines;
  };

  Transpiler.prototype.genClass = function (node, depth) {
    var pad = this.pad(depth);
    var head = pad + 'class ' + (node.name || '') +
      (node.superClass ? ' extends ' + this.genExpr(node.superClass, 0) : '') +
      ' {';
    var lines = [head];
    var self = this;
    (node.fields || []).forEach(function (f) {
      lines.push(self.pad(depth + 1) + f.name +
        (f.init ? ' = ' + self.genExpr(f.init, 0) : '') + ';');
    });
    (node.methods || []).forEach(function (m) {
      var name = m.name === 'init' ? 'constructor' : m.name;
      var prefix = (m.static ? 'static ' : '') +
        (m.kind === 'get' || m.kind === 'set' ? m.kind + ' ' : '');
      lines.push(self.pad(depth + 1) + prefix + name +
        '(' + self.genParams(m.params) + ') {');
      self.genBlock(m.body, depth + 2).forEach(function (l) {
        lines.push(l);
      });
      lines.push(self.pad(depth + 1) + '}');
    });
    lines.push(pad + '}');
    return lines;
  };

  Transpiler.prototype.genExpr = function (node, minPrec) {
    if (!node) return 'undefined';
    var text;
    var prec = 99;
    switch (node.type) {
      case 'Literal':
        if (node.kind === 'nil') text = 'null';
        else if (node.kind === 'undefined') text = 'undefined';
        else if (node.kind === 'boolean') text = node.value ? 'true' : 'false';
        else text = node.raw || String(node.value);
        break;
      case 'String':
        text = this.genString(node);
        break;
      case 'Ident':
        text = node.name;
        break;
      case 'This':
        text = 'this';
        break;
      case 'Super':
        text = 'super';
        break;
      case 'Array':
        text = '[' + (node.elements || []).map(function (el) {
          if (!el) return '';
          if (el.type === 'Spread') {
            return '...' + this.genExpr(el.argument, 0);
          }
          return this.genExpr(el, 0);
        }, this).join(', ') + ']';
        break;
      case 'Object':
        text = this.genObject(node);
        break;
      case 'FnExpr': {
        var fnLines = this.genFunction(node, 0, false);
        text = fnLines.join('\n');
        break;
      }
      case 'ClassExpr': {
        var classLines = this.genClass(node, 0);
        text = classLines.join('\n');
        break;
      }
      case 'Member': {
        var obj = this.genExpr(node.object, 18);
        if (node.computed) {
          text = obj + '[' + this.genExpr(node.property, 0) + ']';
        } else {
          text = obj + (node.optional ? '?.' : '.') + node.property;
        }
        break;
      }
      case 'Call':
        text = this.genCall(node);
        break;
      case 'New':
        text = 'new ' + this.genExpr(node.callee, 18) + '(' +
          (node.arguments || []).map(function (a) {
            return this.genExpr(a, 0);
          }, this).join(', ') + ')';
        prec = 17;
        break;
      case 'Unary': {
        var op = mapOperator(node.operator);
        if (node.prefix === false) {
          text = this.genExpr(node.argument, 16) + op;
        } else if (op === 'typeof' || op === 'delete' || op === 'void') {
          text = op + ' ' + this.genExpr(node.argument, 15);
        } else {
          text = op + this.genExpr(node.argument, 15);
        }
        prec = 15;
        break;
      }
      case 'Binary': {
        var jsOp = mapOperator(node.operator);
        prec = JS_PRECEDENCE[jsOp] || 5;
        var leftPrec = node.operator === '**' ? prec + 1 : prec;
        var rightPrec = node.operator === '**' ? prec : prec + 1;
        text = this.genExpr(node.left, leftPrec) + ' ' + jsOp + ' ' +
          this.genExpr(node.right, rightPrec);
        break;
      }
      case 'Ternary':
        prec = 2;
        text = this.genExpr(node.test, 3) + ' ? ' +
          this.genExpr(node.consequent, 0) + ' : ' +
          this.genExpr(node.alternate, 0);
        break;
      case 'Assign':
        prec = 2;
        text = this.genExpr(node.left, 18) + ' ' + node.operator + ' ' +
          this.genExpr(node.right, 2);
        break;
      case 'Spread':
        text = '...' + this.genExpr(node.argument, 0);
        break;
      default:
        text = 'undefined /* 無法轉譯的節點：' + node.type + ' */';
        break;
    }
    if (prec < (minPrec || 0)) return '(' + text + ')';
    return text;
  };

  Transpiler.prototype.genString = function (node) {
    if (!node.hasInterp) {
      var quote = node.quote === '`' ? '`' : (node.quote || '"');
      if (quote === '`') {
        return '`' + encodeStringContent(node.value, '`') + '`';
      }
      return quoteString(node.value, quote);
    }
    var out = '`';
    var self = this;
    (node.parts || []).forEach(function (part) {
      if (part.kind === 'text') {
        out += encodeStringContent(part.value, '`');
      } else {
        out += '${' + self.genExpr(part.expression, 0) + '}';
      }
    });
    return out + '`';
  };

  Transpiler.prototype.genObject = function (node) {
    var props = node.properties || [];
    if (!props.length) return '{}';
    var parts = props.map(function (p) {
      if (p.spread) return '...' + this.genExpr(p.value, 0);
      var key = p.computed
        ? '[' + this.genExpr(p.key, 0) + ']'
        : (isValidIdentifier(String(p.key)) ? String(p.key)
            : quoteString(String(p.key), '"'));
      if (p.shorthand) return key;
      if (p.value && p.value.type === 'FnExpr' && p.value.name === p.key) {
        var lines = this.genFunction(p.value, 0, false);
        // function name(...) -> name(...)
        lines[0] = lines[0].replace(/^function\s+/, '');
        return lines.join('\n');
      }
      return key + ': ' + this.genExpr(p.value, 0);
    }, this);
    return '{ ' + parts.join(', ') + ' }';
  };

  // 內建函數對照：使用者自訂同名函數時不套用。
  Transpiler.prototype.genCall = function (node) {
    var callee = node.callee;
    var args = node.arguments || [];
    var self = this;
    function argText(i) {
      return args[i] ? self.genExpr(args[i], 0) : 'undefined';
    }
    function allArgs() {
      return args.map(function (a) {
        return a.type === 'Spread'
          ? '...' + self.genExpr(a.argument, 0) : self.genExpr(a, 0);
      }).join(', ');
    }
    if (callee && callee.type === 'Ident' &&
        !this.isUserDefined(callee.name)) {
      switch (callee.name) {
        case 'print':
          return 'console.log(' + allArgs() + ')';
        case 'write':
          return '(typeof process !== "undefined" && process.stdout' +
            ' ? process.stdout.write(String(' + argText(0) + '))' +
            ' : console.log(' + argText(0) + '))';
        case 'str':
          return 'String(' + argText(0) + ')';
        case 'int':
          return 'Math.trunc(Number(' + argText(0) + '))';
        case 'float':
          return 'Number(' + argText(0) + ')';
        case 'bool':
          return 'Boolean(' + argText(0) + ')';
        case 'len':
          return '(' + argText(0) + ').length';
        case 'type':
          return 'typeof ' + argText(0);
        case 'push':
          return '(' + argText(0) + ').push(' +
            args.slice(1).map(function (a) {
              return self.genExpr(a, 0);
            }).join(', ') + ')';
        case 'pop':
          return '(' + argText(0) + ').pop()';
        case 'keys':
          return 'Object.keys(' + argText(0) + ')';
        case 'values':
          return 'Object.values(' + argText(0) + ')';
        case 'entries':
          return 'Object.entries(' + argText(0) + ')';
        case 'has':
          return '(' + argText(1) + ' in Object(' + argText(0) + '))';
        case 'join':
          return '(' + argText(0) + ').join(' +
            (args[1] ? argText(1) : '""') + ')';
        case 'split':
          return 'String(' + argText(0) + ').split(' + argText(1) + ')';
        case 'upper':
          return 'String(' + argText(0) + ').toUpperCase()';
        case 'lower':
          return 'String(' + argText(0) + ').toLowerCase()';
        case 'trim':
          return 'String(' + argText(0) + ').trim()';
        case 'range':
          return 'Array.from({ length: Math.max(0, ' +
            (args[1] ? '(' + argText(1) + ') - (' + argText(0) + ')'
                     : argText(0)) +
            ') }, (_, i) => i' +
            (args[1] ? ' + (' + argText(0) + ')' : '') + ')';
        case 'abs': case 'floor': case 'ceil': case 'round':
        case 'sqrt': case 'sin': case 'cos': case 'tan': case 'log':
        case 'exp': case 'min': case 'max': case 'pow':
          return 'Math.' + callee.name + '(' + allArgs() + ')';
        case 'random':
          return 'Math.random()';
        case 'clock': case 'now':
          return 'Date.now()';
        case 'assert':
          return 'console.assert(' + allArgs() + ')';
        case 'map': case 'filter':
          return '(' + argText(0) + ').' + callee.name +
            '(' + argText(1) + ')';
        case 'reduce':
          return '(' + argText(0) + ').reduce(' + argText(1) +
            (args[2] ? ', ' + argText(2) : '') + ')';
        case 'sort':
          return '(' + argText(0) + ').slice().sort(' +
            (args[1] ? argText(1) : '') + ')';
        case 'slice':
          return '(' + argText(0) + ').slice(' +
            args.slice(1).map(function (a) {
              return self.genExpr(a, 0);
            }).join(', ') + ')';
        case 'contains':
          return '(' + argText(0) + ').includes(' + argText(1) + ')';
        case 'indexOf':
          return '(' + argText(0) + ').indexOf(' + argText(1) + ')';
        default:
          break;
      }
    }
    if (callee && callee.type === 'Super') {
      return 'super(' + allArgs() + ')';
    }
    return this.genExpr(callee, 18) + '(' + allArgs() + ')';
  };

  function transpile(src, opts) {
    return new Transpiler(toSource(src), opts).generate();
  }

  /* ------------------------------------------------------------------ */
  /* Minifier（token 層級，字串內容原樣保留）                            */
  /* ------------------------------------------------------------------ */

  function minifyNeedsSpace(prev, cur) {
    if (!prev) return false;
    var wordy = { ident: 1, number: 1, keyword: 1 };
    var p = prev.value;
    var c = cur.value;
    // 詞與詞相鄰必須留空，否則會黏成另一個 token。
    if (wordy[prev.type] && (wordy[cur.type] || cur.type === 'string')) {
      return true;
    }
    if (prev.type === 'string' && wordy[cur.type]) return true;
    // 避免 ++／--／註解／=> 被重新拼出來。
    if ((p[p.length - 1] === '+' && c[0] === '+') ||
        (p[p.length - 1] === '-' && c[0] === '-') ||
        (p[p.length - 1] === '/' && (c[0] === '/' || c[0] === '*')) ||
        (p[p.length - 1] === '<' && c[0] === '!')) {
      return true;
    }
    // 數字後接 . 屬性：1 .toString() 需要空白或括號，留空最安全。
    if (prev.type === 'number' && c === '.') return true;
    // return 後接運算式：return"x" 合法，但 return-1 會變 return -1
    // 仍合法；return/ 則可能變註解，已由上方規則處理。
    if (p === 'return' && (c === '-' || c === '+' || c === '!')) return true;
    return false;
  }

  function minify(src, opts) {
    opts = opts || {};
    var source = toSource(src);
    var lexed = tokenizeInternal(source);
    var tokens = lexed.tokens.filter(function (tok) {
      if (tok.type !== 'comment') return true;
      // 保留 /*! ... */ 授權註解（可關閉）。
      return opts.keepLicense !== false && tok.value.indexOf('/*!') === 0;
    });
    var out = '';
    var prev = null;
    tokens.forEach(function (tok, idx) {
      var next = tokens[idx + 1] || null;
      // 移除 } 前的分號。
      if (tok.value === ';' && next && next.value === '}') return;
      if (tok.type === 'comment') {
        if (out && !/\s$/.test(out)) out += '\n';
        out += tok.value + '\n';
        prev = null;
        return;
      }
      if (prev && minifyNeedsSpace(prev, tok)) out += ' ';
      out += tok.raw;
      prev = tok;
    });
    return out.trim();
  }

  /* ------------------------------------------------------------------ */
  /* 改名 renameSymbol（字串／註解安全，作用域輕量）                     */
  /* ------------------------------------------------------------------ */

  function renameSymbolDetailed(src, oldName, newName) {
    var source = toSource(src);
    if (!isValidIdentifier(oldName)) {
      throw new Error('舊名稱「' + oldName + '」不是合法識別字');
    }
    if (!isValidIdentifier(newName)) {
      throw new Error('新名稱「' + newName +
        '」不是合法識別字（不可為關鍵字、不可含空白或符號）');
    }
    if (oldName === newName) {
      return { code: source, count: 0, positions: [] };
    }
    var lexed = tokenizeInternal(source);
    var replacements = [];

    function scanList(list) {
      var sig = significantTokens(list);
      sig.forEach(function (tok, idx) {
        if (tok.type === 'string' && tok.interpTokens) {
          scanList(tok.interpTokens);
        }
        if (tok.type !== 'ident' || tok.value !== oldName) return;
        var prev = sig[idx - 1] || null;
        var next = sig[idx + 1] || null;
        // 屬性存取 obj.oldName：不改（那是屬性名，不是變數）。
        if (prev && (prev.value === '.' || prev.value === '?.')) return;
        // 物件鍵 {oldName: 1}：不改；簡寫 {oldName} 則要改。
        if (next && next.value === ':' && prev &&
            (prev.value === '{' || prev.value === ',')) return;
        // 類別方法定義／物件方法定義名稱：不改。
        if (next && next.value === '(' && prev &&
            (prev.value === '{' || prev.value === '}' ||
             prev.value === ';' || prev.value === ',' ||
             prev.value === 'static' || prev.value === 'get' ||
             prev.value === 'set') &&
            isMethodDefinition(sig, idx)) return;
        replacements.push({
          start: tok.start, end: tok.end,
          line: tok.line, col: tok.col
        });
      });
    }

    function isMethodDefinition(sig, idx) {
      // 名稱後是 (參數) { 且前一個 token 在類別／物件脈絡：
      // 保守判斷——找配對 ) 後是否緊跟 {，且名稱前不是 = 或 return 等。
      var depth = 0;
      for (var i = idx + 1; i < sig.length; i++) {
        if (sig[i].value === '(') depth++;
        else if (sig[i].value === ')') {
          depth--;
          if (depth === 0) {
            var after = sig[i + 1];
            var before = sig[idx - 1];
            return !!(after && after.value === '{' && before &&
              ['{', '}', ';', ',', 'static', 'get', 'set']
                .indexOf(before.value) !== -1);
          }
        }
      }
      return false;
    }

    scanList(lexed.tokens);
    replacements.sort(function (a, b) { return b.start - a.start; });
    var code = source;
    replacements.forEach(function (r) {
      code = code.slice(0, r.start) + newName + code.slice(r.end);
    });
    return {
      code: code,
      count: replacements.length,
      positions: replacements.map(function (r) {
        return { line: r.line, col: r.col };
      }).sort(function (a, b) { return a.line - b.line || a.col - b.col; })
    };
  }

  function renameSymbol(src, oldName, newName) {
    return renameSymbolDetailed(src, oldName, newName).code;
  }

  /* ------------------------------------------------------------------ */
  /* 大綱 extractOutline 與 IDE 輔助                                     */
  /* ------------------------------------------------------------------ */

  function extractOutline(src) {
    var parsed = parseSource(toSource(src));
    var outline = [];
    (function visit(node, container, depth) {
      if (!isAstNode(node)) return;
      var item = null;
      if (node.type === 'FnDecl' && node.name) {
        item = {
          name: node.name, kind: 'function', line: node.line,
          endLine: node.endLine, col: node.col,
          signature: signatureOf(node),
          params: (node.params || []).map(function (p) { return p.name; }),
          detail: '函數', children: []
        };
      } else if (node.type === 'ClassDecl' && node.name) {
        item = {
          name: node.name, kind: 'class', line: node.line,
          endLine: node.endLine, col: node.col,
          signature: signatureOf(node),
          detail: '類別' + (node.superClass &&
            node.superClass.type === 'Ident'
            ? '（繼承 ' + node.superClass.name + '）' : ''),
          children: []
        };
      } else if (node.type === 'Method') {
        item = {
          name: node.name, kind: 'method', line: node.line,
          endLine: node.endLine, col: node.col,
          signature: signatureOf(node),
          params: (node.params || []).map(function (p) { return p.name; }),
          detail: node.name === 'init' ? '建構子' : '方法', children: []
        };
      } else if (node.type === 'VarDecl' && depth <= 1) {
        node.declarations.forEach(function (d) {
          var isFn = d.init && d.init.type === 'FnExpr';
          var isClass = d.init && d.init.type === 'ClassExpr';
          container.push({
            name: d.name,
            kind: isFn ? 'function' : isClass ? 'class' : 'variable',
            line: d.line, endLine: node.endLine, col: d.col,
            signature: node.kind + ' ' + d.name,
            detail: isFn ? '函數' : isClass ? '類別'
              : node.kind === 'const' ? '常數' : '變數',
            children: []
          });
        });
        // 仍往下找巢狀函數。
        node.declarations.forEach(function (d) {
          if (d.init) visit(d.init, container, depth + 1);
        });
        return;
      }
      if (item) {
        container.push(item);
        var childContainer = item.children;
        if (node.type === 'ClassDecl') {
          (node.fields || []).forEach(function (f) {
            childContainer.push({
              name: f.name, kind: 'field', line: f.line,
              endLine: f.line, col: f.col,
              signature: f.name, detail: '欄位', children: []
            });
          });
          (node.methods || []).forEach(function (m) {
            visit(m, childContainer, depth + 1);
          });
          return;
        }
        if (node.body) visit(node.body, childContainer, depth + 1);
        return;
      }
      Object.keys(node).forEach(function (key) {
        if (key === '_scope' || key === 'errors') return;
        var value = node[key];
        if (Array.isArray(value)) {
          value.forEach(function (child) {
            if (isAstNode(child)) visit(child, container, depth);
          });
        } else if (isAstNode(value)) {
          visit(value, container, depth);
        }
      });
      if (node.type === 'Try' && node.handler && node.handler.body) {
        visit(node.handler.body, container, depth);
      }
    })(parsed.ast, outline, 0);
    return outline;
  }

  function findReferences(src, name) {
    var parsed = parseSource(toSource(src));
    var scopeInfo = analyzeScopes(parsed.ast);
    var out = [];
    scopeInfo.declarations.forEach(function (decl) {
      if (decl.name === name) {
        out.push({
          line: decl.line, col: decl.col, kind: 'declaration',
          declarationKind: decl.kind
        });
      }
    });
    scopeInfo.references.forEach(function (ref) {
      if (ref.name === name) {
        out.push({
          line: ref.line, col: ref.col, kind: ref.kind,
          inFunction: ref.inFunction,
          resolved: !!ref.resolved
        });
      }
    });
    // 插值內的引用已由 AST 分析涵蓋；排序後回傳。
    out.sort(function (a, b) { return a.line - b.line || a.col - b.col; });
    return out;
  }

  function findDefinition(src, name, line) {
    var parsed = parseSource(toSource(src));
    var scopeInfo = analyzeScopes(parsed.ast);
    var candidates = scopeInfo.declarations.filter(function (d) {
      return d.name === name && (!line || d.line <= line);
    });
    if (!candidates.length) {
      candidates = scopeInfo.declarations.filter(function (d) {
        return d.name === name;
      });
    }
    if (!candidates.length) return null;
    candidates.sort(function (a, b) { return b.line - a.line; });
    var decl = candidates[0];
    return {
      name: decl.name, kind: decl.kind, line: decl.line, col: decl.col
    };
  }

  function foldRanges(src) {
    var parsed = parseSource(toSource(src));
    var ranges = [];
    walkAst(parsed.ast, function (node) {
      if ((node.type === 'Block' || node.type === 'ClassDecl' ||
           node.type === 'FnDecl' || node.type === 'Method') &&
          node.endLine > node.line) {
        ranges.push({
          startLine: node.line, endLine: node.endLine, kind: node.type
        });
      }
    });
    // 多行區塊註解也可摺疊。
    parsed.tokens.forEach(function (tok) {
      if (tok.type === 'comment' && tok.block && tok.endLine > tok.line) {
        ranges.push({
          startLine: tok.line, endLine: tok.endLine, kind: 'comment'
        });
      }
    });
    ranges.sort(function (a, b) {
      return a.startLine - b.startLine || b.endLine - a.endLine;
    });
    return ranges;
  }

  function semanticTokens(src) {
    var lexed = tokenizeInternal(toSource(src));
    var flat = flattenTokens(lexed.tokens);
    var sig = significantTokens(lexed.tokens);
    var declarationStarts = Object.create(null);
    sig.forEach(function (tok, idx) {
      var prev = sig[idx - 1];
      if (tok.type === 'ident' && prev &&
          (prev.value === 'let' || prev.value === 'const' ||
           prev.value === 'var' || prev.value === 'fn' ||
           prev.value === 'function' || prev.value === 'class')) {
        declarationStarts[tok.start] = true;
      }
    });
    return flat.map(function (tok) {
      var kind = tok.type;
      if (tok.type === 'ident' && declarationStarts[tok.start]) {
        kind = 'declaration';
      } else if (tok.type === 'ident' && BUILTIN_SET[tok.value]) {
        kind = 'builtin';
      } else if (tok.type === 'keyword' &&
                 (tok.value === 'true' || tok.value === 'false' ||
                  tok.value === 'nil')) {
        kind = 'literal';
      }
      return {
        type: kind, value: tok.value, line: tok.line, col: tok.col,
        endLine: tok.endLine, endCol: tok.endCol
      };
    });
  }

  var SNIPPETS = [
    { label: 'fn', detail: '函數宣告', insertText: 'fn ${1:name}(${2:params}) {\n  $0\n}' },
    { label: 'if', detail: '條件敘述', insertText: 'if (${1:cond}) {\n  $0\n}' },
    { label: 'ifelse', detail: 'if／else', insertText: 'if (${1:cond}) {\n  $2\n} else {\n  $0\n}' },
    { label: 'for', detail: '傳統 for 迴圈', insertText: 'for (let ${1:i} = 0; $1 < ${2:n}; $1 += 1) {\n  $0\n}' },
    { label: 'forof', detail: 'for-of 迴圈', insertText: 'for (let ${1:item} of ${2:items}) {\n  $0\n}' },
    { label: 'while', detail: 'while 迴圈', insertText: 'while (${1:cond}) {\n  $0\n}' },
    { label: 'class', detail: '類別宣告', insertText: 'class ${1:Name} {\n  init(${2:params}) {\n    $0\n  }\n}' },
    { label: 'try', detail: 'try／catch', insertText: 'try {\n  $1\n} catch (${2:err}) {\n  $0\n}' },
    { label: 'print', detail: '輸出到主控台', insertText: 'print($0);' },
    { label: 'let', detail: '變數宣告', insertText: 'let ${1:name} = $0;' },
    { label: 'const', detail: '常數宣告', insertText: 'const ${1:NAME} = $0;' }
  ];

  function completionItems(src, prefix) {
    var parsed = parseSource(toSource(src));
    var scopeInfo = analyzeScopes(parsed.ast);
    var seen = Object.create(null);
    var items = [];
    function add(label, kind, detail, insertText) {
      if (seen[label]) return;
      if (prefix && label.indexOf(prefix) !== 0) return;
      seen[label] = true;
      items.push({
        label: label, kind: kind, detail: detail,
        insertText: insertText || label
      });
    }
    scopeInfo.declarations.forEach(function (decl) {
      add(decl.name, decl.kind, '第 ' + decl.line + ' 行宣告');
    });
    BUILTINS.forEach(function (name) {
      add(name, 'builtin', 'WhiskyBoss Lang 標準函式庫');
    });
    KEYWORDS.forEach(function (kw) { add(kw, 'keyword', '關鍵字'); });
    SNIPPETS.forEach(function (s) {
      add(s.label, 'snippet', s.detail, s.insertText);
    });
    items.sort(function (a, b) {
      return a.label < b.label ? -1 : a.label > b.label ? 1 : 0;
    });
    return items;
  }

  function signatureHelp(src, name) {
    var outline = extractOutline(src);
    var found = null;
    (function search(items) {
      items.forEach(function (item) {
        if (found) return;
        if (item.name === name || item.name.split('.').pop() === name) {
          found = item;
          return;
        }
        search(item.children || []);
      });
    })(outline);
    if (!found) return null;
    return {
      name: found.name, signature: found.signature,
      params: found.params || [], line: found.line, detail: found.detail
    };
  }

  function checkSyntax(src) {
    var source = toSource(src);
    var parsed = parseSource(source);
    var errors = parsed.errors.map(function (e) {
      return { line: e.line, col: e.col, message: e.message, source: 'lang2' };
    });
    // 若既有 KOS.lang 可用，交叉驗證（guarded；API 形狀不假設）。
    var lang = nativeLang();
    if (lang && typeof lang.parse === 'function') {
      try {
        var nativeResult = lang.parse(source);
        var nativeErrors = nativeResult && nativeResult.errors;
        if (Array.isArray(nativeErrors)) {
          nativeErrors.forEach(function (e) {
            errors.push({
              line: e.line || 1, col: e.col || 1,
              message: e.message || String(e), source: 'KOS.lang'
            });
          });
        }
      } catch (err) {
        errors.push({
          line: 1, col: 1, source: 'KOS.lang',
          message: err && err.message ? err.message : String(err)
        });
      }
    }
    return { ok: errors.length === 0, errors: errors };
  }

  function metricsSummary(src) {
    var report = analyze(src);
    var issues = lint(src);
    return {
      lines: report.complexity.lines,
      functions: report.complexity.functionCount,
      classes: report.complexity.classCount,
      totalCyclomatic: report.complexity.totalCyclomatic,
      averageCyclomatic: report.complexity.average,
      maxCyclomatic: report.complexity.max,
      lintIssues: issues.length,
      lintBySeverity: {
        error: issues.filter(function (i) {
          return i.severity === 'error';
        }).length,
        warning: issues.filter(function (i) {
          return i.severity === 'warning';
        }).length,
        info: issues.filter(function (i) {
          return i.severity === 'info';
        }).length
      }
    };
  }

  /* ------------------------------------------------------------------ */
  /* 匯出                                                               */
  /* ------------------------------------------------------------------ */

  KOS.lang2 = KOS.lang2 || {};
  KOS.lang2.tools = {
    format: format,
    formatRange: formatRange,
    lint: lint,
    analyze: analyze,
    generateDocs: generateDocs,
    transpile: transpile,
    minify: minify,
    renameSymbol: renameSymbol,
    renameSymbolDetailed: renameSymbolDetailed,
    extractOutline: extractOutline,
    tokenize: tokenize,
    tokenizeWithErrors: tokenizeWithErrors,
    parse: parse,
    checkSyntax: checkSyntax,
    findReferences: findReferences,
    findDefinition: findDefinition,
    foldRanges: foldRanges,
    semanticTokens: semanticTokens,
    completionItems: completionItems,
    signatureHelp: signatureHelp,
    applyFixes: applyFixes,
    metricsSummary: metricsSummary,
    isValidIdentifier: isValidIdentifier,
    nativeCapabilities: nativeCapabilities,
    rules: LINT_RULES,
    keywords: KEYWORDS.slice(),
    builtins: BUILTINS.slice(),
    snippets: SNIPPETS.slice()
  };
  KOS.lang2.format = format;
  KOS.lang2.lint = lint;
  KOS.lang2.analyze = analyze;
  KOS.lang2.generateDocs = generateDocs;
  KOS.lang2.transpile = transpile;
  KOS.lang2.minify = minify;
  KOS.lang2.renameSymbol = renameSymbol;
  KOS.lang2.extractOutline = extractOutline;
})();
