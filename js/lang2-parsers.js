var KOS = globalThis.KOS || (globalThis.KOS = {});

/*
 * WhiskyBoss Lang 2.0 — 資料格式解析器 (lang2-parsers)
 *
 * 從零實作、零外部相依、headless 安全（不碰 DOM）的格式工具箱：
 *   JSON（完整規格、位置錯誤、重複鍵偵測、reviver）
 *   JSON5-lite（註解、尾逗號、無引號鍵、單引號、十六進位…）
 *   CSV（RFC 4180、分隔符自動偵測、表頭模式、型別推斷）與 TSV
 *   XML（節點樹、命名空間-lite、CDATA、實體、XPath-lite 查詢）
 *   YAML-lite（巢狀 map/list、flow、區塊純量、錨點/別名/合併鍵）
 *   INI、TOML-lite、URL + querystring、Markdown-lite → HTML
 *
 * 約定：每個格式都是 KOS.lang2.parsers.<格式> = { parse, stringify, ... }。
 * parse(text, opts) 成功回傳值，失敗 throw 一個 Error，
 * 且帶有 .line / .col（皆 1 起算）與 .format 屬性，方便 IDE 定位。
 * stringify(value, opts) 在循環參照等無法表示的情況同樣 throw。
 */
(function () {
  'use strict';

  KOS.lang2 = KOS.lang2 || {};

  // ------------------------------------------------------------------
  // 共用工具
  // ------------------------------------------------------------------

  // 建立帶位置資訊的解析錯誤。line/col 省略時為 null。
  function makeError(format, message, line, col) {
    var err = new Error(message);
    err.name = 'ParseError';
    err.format = format;
    err.line = (line == null ? null : line);
    err.col = (col == null ? null : col);
    if (err.line != null) {
      err.message = message + '（第 ' + err.line + ' 行，第 ' + err.col + ' 欄）';
    }
    return err;
  }

  // 由字元索引計算 1 起算的 line/col（掃描到 pos 為止）。
  function lineColAt(text, pos) {
    var line = 1;
    var lineStart = 0;
    var limit = Math.min(pos, text.length);
    for (var i = 0; i < limit; i++) {
      if (text.charCodeAt(i) === 10) { line++; lineStart = i + 1; }
    }
    return { line: line, col: pos - lineStart + 1 };
  }

  // 游標：多個手寫解析器共用的掃描狀態，隨時知道 line/col。
  function Cursor(text, format) {
    this.text = text == null ? '' : String(text);
    this.format = format;
    this.pos = 0;
    this.line = 1;
    this.col = 1;
  }
  Cursor.prototype.eof = function () { return this.pos >= this.text.length; };
  Cursor.prototype.peek = function (ahead) {
    var i = this.pos + (ahead || 0);
    return i < this.text.length ? this.text.charAt(i) : '';
  };
  Cursor.prototype.startsWith = function (s) {
    return this.text.substr(this.pos, s.length) === s;
  };
  Cursor.prototype.advance = function (n) {
    var count = n == null ? 1 : n;
    var out = '';
    for (var i = 0; i < count && this.pos < this.text.length; i++) {
      var ch = this.text.charAt(this.pos);
      out += ch;
      this.pos++;
      if (ch === '\n') { this.line++; this.col = 1; }
      else { this.col++; }
    }
    return out;
  };
  Cursor.prototype.error = function (message, line, col) {
    throw makeError(this.format, message,
      line == null ? this.line : line, col == null ? this.col : col);
  };
  // 記下目前位置，之後可用 errorAt 回報「起點」的錯誤。
  Cursor.prototype.mark = function () {
    return { pos: this.pos, line: this.line, col: this.col };
  };
  Cursor.prototype.errorAt = function (mark, message) {
    throw makeError(this.format, message, mark.line, mark.col);
  };

  function isPlainObject(v) {
    if (v === null || typeof v !== 'object') return false;
    var proto = Object.getPrototypeOf(v);
    if (proto === null) return true;
    // 跨 realm（vm/iframe）時 Object.prototype 不同，改看原型鏈深度。
    return Object.getPrototypeOf(proto) === null;
  }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  // 安全賦值：避免 "__proto__" 鍵污染原型鏈，改用 defineProperty 寫成自有屬性。
  function setKey(obj, key, value) {
    if (key === '__proto__') {
      Object.defineProperty(obj, key, {
        value: value, writable: true, enumerable: true, configurable: true
      });
    } else {
      obj[key] = value;
    }
  }

  function repeatStr(s, n) {
    var out = '';
    for (var i = 0; i < n; i++) out += s;
    return out;
  }

  // 型別推斷（CSV / INI / querystring 共用）。
  // opts: { numbers, booleans, nulls, dates }，未給時全開（dates 除外，須明確開啟）。
  var INT_RE = /^[+-]?(0|[1-9][0-9]*)$/;
  var FLOAT_RE = /^[+-]?([0-9]+\.[0-9]*|\.[0-9]+|[0-9]+)([eE][+-]?[0-9]+)$/;
  var DECIMAL_RE = /^[+-]?[0-9]+\.[0-9]+$/;
  var ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}([Tt ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

  function inferValue(raw, opts) {
    if (typeof raw !== 'string') return raw;
    var o = opts || {};
    var s = raw;
    if (o.trim !== false) s = s.trim();
    if (s === '') return o.emptyAsNull ? null : raw;
    if (o.nulls !== false && (s === 'null' || s === 'NULL' || s === '~')) return null;
    if (o.booleans !== false) {
      var low = s.toLowerCase();
      if (low === 'true') return true;
      if (low === 'false') return false;
    }
    if (o.numbers !== false) {
      // 有前導零的數字（如郵遞區號 0123、編號 007）保留字串，避免遺失資訊。
      if (INT_RE.test(s)) {
        var n = Number(s);
        if (Number.isSafeInteger(n)) return n;
        return n; // 超出安全整數仍回傳 Number（精度損失由呼叫端決定）
      }
      if (DECIMAL_RE.test(s) || FLOAT_RE.test(s)) return Number(s);
    }
    if (o.dates && ISO_DATE_RE.test(s)) {
      var d = new Date(s.replace(' ', 'T'));
      if (!isNaN(d.getTime())) return d;
    }
    return raw;
  }

  // 深複製（處理 Date 與循環參照），供別名展開等用途。
  function deepClone(value, seen) {
    if (value === null || typeof value !== 'object') return value;
    if (value instanceof Date) return new Date(value.getTime());
    seen = seen || new Map();
    if (seen.has(value)) return seen.get(value);
    var out = Array.isArray(value) ? [] : {};
    seen.set(value, out);
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length; i++) out[i] = deepClone(value[i], seen);
    } else {
      var keys = Object.keys(value);
      for (var k = 0; k < keys.length; k++) {
        setKey(out, keys[k], deepClone(value[keys[k]], seen));
      }
    }
    return out;
  }

  // ------------------------------------------------------------------
  // JSON
  // ------------------------------------------------------------------

  // JSON 字串跳脫（stringify 用）。孤立代理對以 \uXXXX 輸出，確保合法。
  function quoteJsonString(s) {
    var out = '"';
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      var ch = s.charAt(i);
      switch (ch) {
        case '"': out += '\\"'; break;
        case '\\': out += '\\\\'; break;
        case '\b': out += '\\b'; break;
        case '\f': out += '\\f'; break;
        case '\n': out += '\\n'; break;
        case '\r': out += '\\r'; break;
        case '\t': out += '\\t'; break;
        default:
          if (code < 0x20) {
            out += '\\u' + ('0000' + code.toString(16)).slice(-4);
          } else if (code >= 0xd800 && code <= 0xdbff) {
            var next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
            if (next >= 0xdc00 && next <= 0xdfff) {
              out += ch + s.charAt(i + 1);
              i++;
            } else {
              out += '\\u' + code.toString(16);
            }
          } else if (code >= 0xdc00 && code <= 0xdfff) {
            out += '\\u' + code.toString(16);
          } else {
            out += ch;
          }
      }
    }
    return out + '"';
  }

  // 依 JSON.parse 語意走訪 reviver：由內而外，holder 為父容器。
  function applyReviver(holder, key, reviver) {
    var value = holder[key];
    if (value !== null && typeof value === 'object') {
      if (Array.isArray(value)) {
        for (var i = 0; i < value.length; i++) {
          var nv = applyReviver(value, String(i), reviver);
          if (nv === undefined) value[i] = undefined;
          else value[i] = nv;
        }
      } else {
        var keys = Object.keys(value);
        for (var k = 0; k < keys.length; k++) {
          var nv2 = applyReviver(value, keys[k], reviver);
          if (nv2 === undefined) delete value[keys[k]];
          else setKey(value, keys[k], nv2);
        }
      }
    }
    return reviver.call(holder, key, value);
  }

  /*
   * json.parse(text, opts)
   * opts.duplicateKeys: 'keep-last'（預設，同 JSON.parse）| 'keep-first' | 'error'
   * opts.reviver: function(key, value)
   * opts.maxDepth: 巢狀深度上限（預設 512，防堆疊溢位）
   */
  function jsonParse(text, opts) {
    var o = opts || {};
    var cur = new Cursor(text, 'json');
    var maxDepth = o.maxDepth == null ? 512 : o.maxDepth;
    var dupMode = o.duplicateKeys || (o.detectDuplicates ? 'error' : 'keep-last');

    function skipWs() {
      while (!cur.eof()) {
        var ch = cur.peek();
        if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') cur.advance();
        else break;
      }
    }

    function parseValue(depth) {
      skipWs();
      if (cur.eof()) cur.error('JSON 意外結束，預期一個值');
      if (depth > maxDepth) cur.error('JSON 巢狀深度超過上限 ' + maxDepth);
      var ch = cur.peek();
      if (ch === '{') return parseObject(depth);
      if (ch === '[') return parseArray(depth);
      if (ch === '"') return parseString();
      if (ch === 't') return parseLiteral('true', true);
      if (ch === 'f') return parseLiteral('false', false);
      if (ch === 'n') return parseLiteral('null', null);
      if (ch === '-' || (ch >= '0' && ch <= '9')) return parseNumber();
      cur.error('JSON 中出現非預期字元 ' + JSON.stringify(ch));
    }

    function parseLiteral(word, value) {
      var mark = cur.mark();
      for (var i = 0; i < word.length; i++) {
        if (cur.peek() !== word.charAt(i)) {
          cur.errorAt(mark, 'JSON 字面值錯誤，預期 ' + word);
        }
        cur.advance();
      }
      return value;
    }

    function parseNumber() {
      var mark = cur.mark();
      var start = cur.pos;
      if (cur.peek() === '-') cur.advance();
      if (cur.eof()) cur.errorAt(mark, 'JSON 數字不完整');
      var ch = cur.peek();
      if (ch === '0') {
        cur.advance();
        var after = cur.peek();
        if (after >= '0' && after <= '9') {
          cur.error('JSON 數字不允許前導零');
        }
      } else if (ch >= '1' && ch <= '9') {
        while (cur.peek() >= '0' && cur.peek() <= '9') cur.advance();
      } else {
        cur.error('JSON 數字格式錯誤');
      }
      if (cur.peek() === '.') {
        cur.advance();
        if (!(cur.peek() >= '0' && cur.peek() <= '9')) {
          cur.error('JSON 數字小數點後必須有數字');
        }
        while (cur.peek() >= '0' && cur.peek() <= '9') cur.advance();
      }
      var e = cur.peek();
      if (e === 'e' || e === 'E') {
        cur.advance();
        var sign = cur.peek();
        if (sign === '+' || sign === '-') cur.advance();
        if (!(cur.peek() >= '0' && cur.peek() <= '9')) {
          cur.error('JSON 數字指數部分必須有數字');
        }
        while (cur.peek() >= '0' && cur.peek() <= '9') cur.advance();
      }
      return Number(cur.text.slice(start, cur.pos));
    }

    function parseString() {
      var mark = cur.mark();
      cur.advance(); // 開引號
      var out = '';
      while (true) {
        if (cur.eof()) cur.errorAt(mark, 'JSON 字串未結束');
        var ch = cur.peek();
        if (ch === '"') { cur.advance(); return out; }
        if (ch === '\\') {
          cur.advance();
          if (cur.eof()) cur.errorAt(mark, 'JSON 字串跳脫未結束');
          var esc = cur.peek();
          cur.advance();
          switch (esc) {
            case '"': out += '"'; break;
            case '\\': out += '\\'; break;
            case '/': out += '/'; break;
            case 'b': out += '\b'; break;
            case 'f': out += '\f'; break;
            case 'n': out += '\n'; break;
            case 'r': out += '\r'; break;
            case 't': out += '\t'; break;
            case 'u': {
              var hex = '';
              for (var i = 0; i < 4; i++) {
                var h = cur.peek();
                if (!/[0-9a-fA-F]/.test(h)) {
                  cur.error('JSON \\u 跳脫必須是 4 位十六進位');
                }
                hex += h;
                cur.advance();
              }
              var code = parseInt(hex, 16);
              // 高代理後接 \uDC00-\uDFFF 時合併為單一字元。
              if (code >= 0xd800 && code <= 0xdbff &&
                  cur.peek() === '\\' && cur.peek(1) === 'u') {
                var hex2 = cur.text.substr(cur.pos + 2, 4);
                if (/^[0-9a-fA-F]{4}$/.test(hex2)) {
                  var code2 = parseInt(hex2, 16);
                  if (code2 >= 0xdc00 && code2 <= 0xdfff) {
                    cur.advance(6);
                    out += String.fromCharCode(code, code2);
                    break;
                  }
                }
              }
              out += String.fromCharCode(code);
              break;
            }
            default:
              cur.error('JSON 字串中不合法的跳脫 \\' + esc);
          }
        } else if (ch.charCodeAt(0) < 0x20) {
          cur.error('JSON 字串中不允許未跳脫的控制字元');
        } else {
          out += ch;
          cur.advance();
        }
      }
    }

    function parseArray(depth) {
      cur.advance(); // [
      var arr = [];
      skipWs();
      if (cur.peek() === ']') { cur.advance(); return arr; }
      while (true) {
        arr.push(parseValue(depth + 1));
        skipWs();
        var ch = cur.peek();
        if (ch === ',') {
          cur.advance();
          skipWs();
          if (cur.peek() === ']') cur.error('JSON 陣列不允許尾逗號');
        } else if (ch === ']') {
          cur.advance();
          return arr;
        } else if (cur.eof()) {
          cur.error('JSON 陣列未結束');
        } else {
          cur.error('JSON 陣列中預期 , 或 ]，卻看到 ' + JSON.stringify(ch));
        }
      }
    }

    function parseObject(depth) {
      cur.advance(); // {
      var obj = {};
      skipWs();
      if (cur.peek() === '}') { cur.advance(); return obj; }
      while (true) {
        skipWs();
        if (cur.peek() !== '"') {
          cur.error('JSON 物件的鍵必須是字串');
        }
        var keyMark = cur.mark();
        var key = parseString();
        skipWs();
        if (cur.peek() !== ':') cur.error('JSON 物件中鍵之後預期 :');
        cur.advance();
        var value = parseValue(depth + 1);
        if (hasOwn(obj, key)) {
          if (dupMode === 'error') {
            cur.errorAt(keyMark, 'JSON 物件出現重複鍵 ' + JSON.stringify(key));
          } else if (dupMode === 'keep-first') {
            // 保留第一個，丟棄後來的值
          } else {
            setKey(obj, key, value);
          }
        } else {
          setKey(obj, key, value);
        }
        skipWs();
        var ch = cur.peek();
        if (ch === ',') {
          cur.advance();
          skipWs();
          if (cur.peek() === '}') cur.error('JSON 物件不允許尾逗號');
        } else if (ch === '}') {
          cur.advance();
          return obj;
        } else if (cur.eof()) {
          cur.error('JSON 物件未結束');
        } else {
          cur.error('JSON 物件中預期 , 或 }，卻看到 ' + JSON.stringify(ch));
        }
      }
    }

    var result = parseValue(0);
    skipWs();
    if (!cur.eof()) {
      cur.error('JSON 文件在頂層值之後還有額外內容');
    }
    if (typeof o.reviver === 'function') {
      result = applyReviver({ '': result }, '', o.reviver);
    }
    return result;
  }

  /*
   * json.stringify(value, opts)
   * opts.indent: 數字（空格數，上限 10）或字串；省略則輸出緊湊格式
   * opts.sortKeys: true 或比較函式 function(a, b)
   * opts.replacer: function(key, value) 或鍵白名單陣列（同 JSON.stringify）
   * 循環參照會 throw，訊息含路徑（如 $.a.b[0]）。
   */
  function jsonStringify(value, opts) {
    var o = opts || {};
    var indent = '';
    if (typeof o.indent === 'number') {
      indent = repeatStr(' ', Math.max(0, Math.min(10, Math.floor(o.indent))));
    } else if (typeof o.indent === 'string') {
      indent = o.indent.slice(0, 10);
    }
    var replacerFn = typeof o.replacer === 'function' ? o.replacer : null;
    var replacerList = Array.isArray(o.replacer) ? o.replacer : null;
    var sortCmp = null;
    if (o.sortKeys === true) {
      sortCmp = function (a, b) { return a < b ? -1 : (a > b ? 1 : 0); };
    } else if (typeof o.sortKeys === 'function') {
      sortCmp = o.sortKeys;
    }

    // stack 記錄目前路徑上的容器，同時用於循環偵測與路徑訊息。
    var stack = [];

    function write(holder, key, level, path) {
      var val = holder[key];
      if (val !== null && typeof val === 'object' &&
          typeof val.toJSON === 'function') {
        val = val.toJSON(key);
      }
      if (replacerFn) val = replacerFn.call(holder, key, val);

      if (val === null) return 'null';
      var t = typeof val;
      if (t === 'string') return quoteJsonString(val);
      if (t === 'number') return isFinite(val) ? String(val) : 'null';
      if (t === 'boolean') return val ? 'true' : 'false';
      if (t === 'bigint') {
        throw makeError('json', 'JSON 無法序列化 BigInt（路徑 ' + path + '）');
      }
      if (t !== 'object') return undefined; // undefined / function / symbol

      // 包裝物件拆箱（new String / Number / Boolean）
      if (val instanceof String) return quoteJsonString(String(val));
      if (val instanceof Number) {
        var num = Number(val);
        return isFinite(num) ? String(num) : 'null';
      }
      if (val instanceof Boolean) return val.valueOf() ? 'true' : 'false';

      for (var s = 0; s < stack.length; s++) {
        if (stack[s].obj === val) {
          throw makeError('json',
            'JSON 無法序列化循環參照：' + path + ' 指回 ' + stack[s].path);
        }
      }
      stack.push({ obj: val, path: path });
      try {
        var pad = indent ? repeatStr(indent, level + 1) : '';
        var closePad = indent ? repeatStr(indent, level) : '';
        var colon = indent ? ': ' : ':';
        var parts = [];
        var i, k;
        if (Array.isArray(val)) {
          for (i = 0; i < val.length; i++) {
            var itemPath = path + '[' + i + ']';
            var item = write(val, String(i), level + 1, itemPath);
            parts.push(item === undefined ? 'null' : item);
          }
          if (parts.length === 0) return '[]';
          if (!indent) return '[' + parts.join(',') + ']';
          return '[\n' + pad + parts.join(',\n' + pad) + '\n' + closePad + ']';
        }
        var keys;
        if (replacerList) {
          keys = [];
          for (i = 0; i < replacerList.length; i++) {
            var rk = replacerList[i];
            if (typeof rk === 'string' || typeof rk === 'number') {
              var rks = String(rk);
              if (keys.indexOf(rks) === -1 && hasOwn(val, rks)) keys.push(rks);
            }
          }
        } else {
          keys = Object.keys(val);
        }
        if (sortCmp) keys = keys.slice().sort(sortCmp);
        for (k = 0; k < keys.length; k++) {
          var keyPath = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(keys[k])
            ? path + '.' + keys[k]
            : path + '[' + quoteJsonString(keys[k]) + ']';
          var rendered = write(val, keys[k], level + 1, keyPath);
          if (rendered !== undefined) {
            parts.push(quoteJsonString(keys[k]) + colon + rendered);
          }
        }
        if (parts.length === 0) return '{}';
        if (!indent) return '{' + parts.join(',') + '}';
        return '{\n' + pad + parts.join(',\n' + pad) + '\n' + closePad + '}';
      } finally {
        stack.pop();
      }
    }

    return write({ '': value }, '', 0, '$');
  }

  var jsonApi = {
    parse: jsonParse,
    stringify: jsonStringify,
    // 不 throw 的驗證：{ ok:true, value } 或 { ok:false, error }
    validate: function (text, opts) {
      try {
        return { ok: true, value: jsonParse(text, opts) };
      } catch (e) {
        return { ok: false, error: e };
      }
    },
    // 重新排版（預設 2 空格縮排）；minify 則壓成一行。
    format: function (text, indent) {
      return jsonStringify(jsonParse(text), { indent: indent == null ? 2 : indent });
    },
    minify: function (text) {
      return jsonStringify(jsonParse(text));
    }
  };

  // ------------------------------------------------------------------
  // JSON5-lite
  // 在 JSON 之上放寬：// 與 /* */ 註解、尾逗號、無引號鍵、單引號字串、
  // 字串換行續接、十六進位數字、前後小數點、+ 號、Infinity / NaN。
  // ------------------------------------------------------------------

  var IDENT_START_RE = /[A-Za-z_$\u0080-\uffff]/;
  var IDENT_PART_RE = /[A-Za-z0-9_$\u0080-\uffff]/;

  function json5Parse(text, opts) {
    var o = opts || {};
    var cur = new Cursor(text, 'json5');
    var maxDepth = o.maxDepth == null ? 512 : o.maxDepth;
    var dupMode = o.duplicateKeys || (o.detectDuplicates ? 'error' : 'keep-last');

    function skipWsAndComments() {
      while (!cur.eof()) {
        var ch = cur.peek();
        if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' ||
            ch === '\v' || ch === '\f' || ch === '\u00a0' || ch === '\ufeff') {
          cur.advance();
        } else if (ch === '/' && cur.peek(1) === '/') {
          while (!cur.eof() && cur.peek() !== '\n') cur.advance();
        } else if (ch === '/' && cur.peek(1) === '*') {
          var mark = cur.mark();
          cur.advance(2);
          var closed = false;
          while (!cur.eof()) {
            if (cur.peek() === '*' && cur.peek(1) === '/') {
              cur.advance(2);
              closed = true;
              break;
            }
            cur.advance();
          }
          if (!closed) cur.errorAt(mark, 'JSON5 區塊註解未結束');
        } else {
          break;
        }
      }
    }

    function parseValue(depth) {
      skipWsAndComments();
      if (cur.eof()) cur.error('JSON5 意外結束，預期一個值');
      if (depth > maxDepth) cur.error('JSON5 巢狀深度超過上限 ' + maxDepth);
      var ch = cur.peek();
      if (ch === '{') return parseObject(depth);
      if (ch === '[') return parseArray(depth);
      if (ch === '"' || ch === "'") return parseString();
      if (ch === '+' || ch === '-' || ch === '.' ||
          (ch >= '0' && ch <= '9')) return parseNumber();
      if (IDENT_START_RE.test(ch)) return parseWord();
      cur.error('JSON5 中出現非預期字元 ' + JSON.stringify(ch));
    }

    function parseWord() {
      var mark = cur.mark();
      var word = '';
      while (!cur.eof() && IDENT_PART_RE.test(cur.peek())) {
        word += cur.advance();
      }
      if (word === 'true') return true;
      if (word === 'false') return false;
      if (word === 'null') return null;
      if (word === 'Infinity') return Infinity;
      if (word === 'NaN') return NaN;
      cur.errorAt(mark, 'JSON5 不認得的識別字 ' + JSON.stringify(word));
    }

    function parseNumber() {
      var mark = cur.mark();
      var sign = 1;
      if (cur.peek() === '+' || cur.peek() === '-') {
        if (cur.peek() === '-') sign = -1;
        cur.advance();
        // +Infinity / -NaN 等帶號字面值
        if (IDENT_START_RE.test(cur.peek())) {
          var word = parseWord();
          if (typeof word === 'number') return sign * word;
          cur.errorAt(mark, 'JSON5 帶號字面值錯誤');
        }
      }
      // 十六進位
      if (cur.peek() === '0' && (cur.peek(1) === 'x' || cur.peek(1) === 'X')) {
        cur.advance(2);
        var hex = '';
        while (/[0-9a-fA-F]/.test(cur.peek())) hex += cur.advance();
        if (hex === '') cur.errorAt(mark, 'JSON5 十六進位數字缺少位數');
        return sign * parseInt(hex, 16);
      }
      var start = cur.pos;
      var sawDigit = false;
      while (cur.peek() >= '0' && cur.peek() <= '9') {
        cur.advance();
        sawDigit = true;
      }
      if (cur.peek() === '.') {
        cur.advance();
        while (cur.peek() >= '0' && cur.peek() <= '9') {
          cur.advance();
          sawDigit = true;
        }
      }
      if (!sawDigit) cur.errorAt(mark, 'JSON5 數字格式錯誤');
      var e = cur.peek();
      if (e === 'e' || e === 'E') {
        cur.advance();
        var s = cur.peek();
        if (s === '+' || s === '-') cur.advance();
        if (!(cur.peek() >= '0' && cur.peek() <= '9')) {
          cur.error('JSON5 數字指數部分必須有數字');
        }
        while (cur.peek() >= '0' && cur.peek() <= '9') cur.advance();
      }
      return sign * Number(cur.text.slice(start, cur.pos));
    }

    function parseString() {
      var mark = cur.mark();
      var quote = cur.advance();
      var out = '';
      while (true) {
        if (cur.eof()) cur.errorAt(mark, 'JSON5 字串未結束');
        var ch = cur.peek();
        if (ch === quote) { cur.advance(); return out; }
        if (ch === '\n' || ch === '\r') {
          cur.error('JSON5 字串中不允許直接換行（請用反斜線續接）');
        }
        if (ch === '\\') {
          cur.advance();
          if (cur.eof()) cur.errorAt(mark, 'JSON5 字串跳脫未結束');
          var esc = cur.peek();
          // 行續接：反斜線後直接換行，兩者都消失。
          if (esc === '\n') { cur.advance(); continue; }
          if (esc === '\r') {
            cur.advance();
            if (cur.peek() === '\n') cur.advance();
            continue;
          }
          cur.advance();
          switch (esc) {
            case 'b': out += '\b'; break;
            case 'f': out += '\f'; break;
            case 'n': out += '\n'; break;
            case 'r': out += '\r'; break;
            case 't': out += '\t'; break;
            case 'v': out += '\v'; break;
            case '0':
              if (cur.peek() >= '0' && cur.peek() <= '9') {
                cur.error('JSON5 不支援八進位跳脫');
              }
              out += '\0';
              break;
            case 'x': {
              var hex2 = cur.text.substr(cur.pos, 2);
              if (!/^[0-9a-fA-F]{2}$/.test(hex2)) {
                cur.error('JSON5 \\x 跳脫必須是 2 位十六進位');
              }
              cur.advance(2);
              out += String.fromCharCode(parseInt(hex2, 16));
              break;
            }
            case 'u': {
              var hex4 = cur.text.substr(cur.pos, 4);
              if (!/^[0-9a-fA-F]{4}$/.test(hex4)) {
                cur.error('JSON5 \\u 跳脫必須是 4 位十六進位');
              }
              cur.advance(4);
              out += String.fromCharCode(parseInt(hex4, 16));
              break;
            }
            default:
              // \' \" \\ \/ 以及其他字元：跳脫後就是該字元本身（JSON5 規格）。
              out += esc;
              break;
          }
        } else {
          out += ch;
          cur.advance();
        }
      }
    }

    function parseArray(depth) {
      cur.advance(); // [
      var arr = [];
      skipWsAndComments();
      if (cur.peek() === ']') { cur.advance(); return arr; }
      while (true) {
        arr.push(parseValue(depth + 1));
        skipWsAndComments();
        var ch = cur.peek();
        if (ch === ',') {
          cur.advance();
          skipWsAndComments();
          if (cur.peek() === ']') { cur.advance(); return arr; } // 尾逗號
        } else if (ch === ']') {
          cur.advance();
          return arr;
        } else if (cur.eof()) {
          cur.error('JSON5 陣列未結束');
        } else {
          cur.error('JSON5 陣列中預期 , 或 ]，卻看到 ' + JSON.stringify(ch));
        }
      }
    }

    function parseKey() {
      var ch = cur.peek();
      if (ch === '"' || ch === "'") return parseString();
      if (IDENT_START_RE.test(ch)) {
        var word = '';
        while (!cur.eof() && IDENT_PART_RE.test(cur.peek())) {
          word += cur.advance();
        }
        return word;
      }
      cur.error('JSON5 物件的鍵必須是字串或識別字');
    }

    function parseObject(depth) {
      cur.advance(); // {
      var obj = {};
      skipWsAndComments();
      if (cur.peek() === '}') { cur.advance(); return obj; }
      while (true) {
        skipWsAndComments();
        var keyMark = cur.mark();
        var key = parseKey();
        skipWsAndComments();
        if (cur.peek() !== ':') cur.error('JSON5 物件中鍵之後預期 :');
        cur.advance();
        var value = parseValue(depth + 1);
        if (hasOwn(obj, key)) {
          if (dupMode === 'error') {
            cur.errorAt(keyMark, 'JSON5 物件出現重複鍵 ' + JSON.stringify(key));
          } else if (dupMode !== 'keep-first') {
            setKey(obj, key, value);
          }
        } else {
          setKey(obj, key, value);
        }
        skipWsAndComments();
        var ch = cur.peek();
        if (ch === ',') {
          cur.advance();
          skipWsAndComments();
          if (cur.peek() === '}') { cur.advance(); return obj; } // 尾逗號
        } else if (ch === '}') {
          cur.advance();
          return obj;
        } else if (cur.eof()) {
          cur.error('JSON5 物件未結束');
        } else {
          cur.error('JSON5 物件中預期 , 或 }，卻看到 ' + JSON.stringify(ch));
        }
      }
    }

    var result = parseValue(0);
    skipWsAndComments();
    if (!cur.eof()) cur.error('JSON5 文件在頂層值之後還有額外內容');
    if (typeof o.reviver === 'function') {
      result = applyReviver({ '': result }, '', o.reviver);
    }
    return result;
  }

  var json5Api = {
    parse: json5Parse,
    // 輸出標準 JSON（JSON5 是 JSON 的超集，輸出收斂回 JSON 最安全）。
    stringify: function (value, opts) { return jsonStringify(value, opts); },
    validate: function (text, opts) {
      try {
        return { ok: true, value: json5Parse(text, opts) };
      } catch (e) {
        return { ok: false, error: e };
      }
    },
    // 把 JSON5 轉成標準 JSON 文字。
    toJson: function (text, opts) {
      return jsonStringify(json5Parse(text), opts);
    }
  };

  // ------------------------------------------------------------------
  // CSV（RFC 4180）與 TSV
  // ------------------------------------------------------------------

  var CSV_DELIMITERS = [',', ';', '\t', '|'];

  // 分隔符自動偵測：取前幾行（避開引號內的分隔符），
  // 以「每行欄位數一致且 > 1」評分，最高分者勝出；平手時偏好逗號。
  function csvDetectDelimiter(text) {
    var sample = String(text == null ? '' : text).slice(0, 8192);
    var best = ',';
    var bestScore = -1;
    for (var d = 0; d < CSV_DELIMITERS.length; d++) {
      var delim = CSV_DELIMITERS[d];
      var counts = [];
      var inQuotes = false;
      var count = 1;
      var lineHasContent = false;
      for (var i = 0; i < sample.length && counts.length < 10; i++) {
        var ch = sample.charAt(i);
        if (inQuotes) {
          if (ch === '"') {
            if (sample.charAt(i + 1) === '"') i++;
            else inQuotes = false;
          }
        } else if (ch === '"') {
          inQuotes = true;
          lineHasContent = true;
        } else if (ch === delim) {
          count++;
          lineHasContent = true;
        } else if (ch === '\n') {
          if (lineHasContent) counts.push(count);
          count = 1;
          lineHasContent = false;
        } else if (ch !== '\r') {
          lineHasContent = true;
        }
      }
      if (lineHasContent && counts.length < 10) counts.push(count);
      if (counts.length === 0) continue;
      var mode = counts[0];
      var consistent = 0;
      for (var c = 0; c < counts.length; c++) {
        if (counts[c] === mode) consistent++;
      }
      // 欄位數越多、越一致，分數越高；單欄（mode=1）幾乎不給分。
      var score = mode > 1 ? consistent * 10 + mode : 0;
      if (score > bestScore) { bestScore = score; best = delim; }
    }
    return best;
  }

  // 把二維陣列轉成物件陣列（表頭模式）。重複表頭自動加 _2、_3 後綴。
  function rowsToObjects(rows, headers) {
    var seen = {};
    var names = headers.map(function (h, idx) {
      var name = h == null || h === '' ? 'column' + (idx + 1) : String(h);
      if (seen[name]) {
        seen[name]++;
        name = name + '_' + seen[name];
      } else {
        seen[name] = 1;
      }
      return name;
    });
    var out = [];
    for (var r = 0; r < rows.length; r++) {
      var obj = {};
      for (var c = 0; c < names.length; c++) {
        setKey(obj, names[c], c < rows[r].length ? rows[r][c] : null);
      }
      out.push(obj);
    }
    return { objects: out, headers: names };
  }

  /*
   * csv.parse(text, opts)
   * opts.delimiter: 指定分隔符；'auto'（預設）自動偵測
   * opts.header: true 時第一列為表頭，回傳物件陣列
   * opts.inferTypes: true 時推斷 number / boolean / null；
   *                  或物件 { numbers, booleans, nulls, dates, emptyAsNull }
   * opts.skipEmptyLines: 預設 true
   * opts.trim: 修剪未加引號欄位的首尾空白（預設 false，嚴格 RFC）
   * opts.comment: 以此字元開頭的整行視為註解（如 '#'）
   * opts.strict: true 時欄位數不一致直接 throw；否則短列補 null
   * opts.meta: true 時回傳 { data, headers, delimiter, rowCount }
   */
  function csvParse(text, opts) {
    var o = opts || {};
    var src = text == null ? '' : String(text);
    if (src.charCodeAt(0) === 0xfeff) src = src.slice(1); // 去 BOM
    var delimiter = (!o.delimiter || o.delimiter === 'auto')
      ? csvDetectDelimiter(src)
      : o.delimiter;
    var infer = o.inferTypes
      ? (o.inferTypes === true ? {} : o.inferTypes)
      : null;

    var rows = [];
    var row = [];
    var field = '';
    var fieldQuoted = false;   // 目前欄位是否以引號開頭
    var fieldStarted = false;  // 目前欄位是否已有任何內容
    var inQuotes = false;
    var line = 1;
    var col = 1;
    var rowStartLine = 1;
    var quoteStartLine = 1;
    var quoteStartCol = 1;
    var i = 0;

    function endField() {
      var value = field;
      if (o.trim && !fieldQuoted) value = value.trim();
      if (infer) value = inferValue(value, infer);
      row.push(value);
      field = '';
      fieldQuoted = false;
      fieldStarted = false;
    }

    function endRow() {
      endField();
      var isEmptyLine = row.length === 1 &&
        (row[0] === '' || row[0] === null);
      if (!(o.skipEmptyLines !== false && isEmptyLine)) {
        rows.push({ cells: row, line: rowStartLine });
      }
      row = [];
    }

    while (i < src.length) {
      var ch = src.charAt(i);
      if (inQuotes) {
        if (ch === '"') {
          if (src.charAt(i + 1) === '"') {
            field += '"';
            i += 2;
            col += 2;
          } else {
            inQuotes = false;
            i++;
            col++;
          }
        } else {
          field += ch;
          i++;
          if (ch === '\n') { line++; col = 1; } else { col++; }
        }
        continue;
      }
      // 行首註解
      if (o.comment && row.length === 0 && !fieldStarted && ch === o.comment) {
        while (i < src.length && src.charAt(i) !== '\n') i++;
        continue;
      }
      if (ch === '"' && !fieldStarted) {
        inQuotes = true;
        fieldQuoted = true;
        fieldStarted = true;
        quoteStartLine = line;
        quoteStartCol = col;
        i++;
        col++;
      } else if (ch === delimiter) {
        endField();
        i++;
        col++;
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && src.charAt(i + 1) === '\n') i++;
        i++;
        endRow();
        line++;
        col = 1;
        rowStartLine = line;
      } else {
        // 引號結束後緊接一般字元（寬鬆模式：併入欄位，如 "ab"cd）
        field += ch;
        fieldStarted = true;
        i++;
        col++;
      }
    }
    if (inQuotes) {
      throw makeError('csv', 'CSV 引號未結束', quoteStartLine, quoteStartCol);
    }
    // 最後一列（檔案未以換行結尾時）
    if (fieldStarted || row.length > 0) endRow();

    var cells = rows.map(function (r) { return r.cells; });

    // 欄位數一致性檢查 / 補齊
    if (cells.length > 0) {
      var width = cells[0].length;
      for (var r2 = 0; r2 < cells.length; r2++) {
        if (cells[r2].length !== width) {
          if (o.strict) {
            throw makeError('csv',
              'CSV 第 ' + rows[r2].line + ' 行欄位數為 ' + cells[r2].length +
              '，與第一列的 ' + width + ' 不一致',
              rows[r2].line, 1);
          }
          while (cells[r2].length < width) cells[r2].push(null);
        }
      }
    }

    var headers = null;
    var data = cells;
    if (o.header && cells.length > 0) {
      var converted = rowsToObjects(cells.slice(1),
        cells[0].map(function (h) { return h == null ? '' : String(h); }));
      headers = converted.headers;
      data = converted.objects;
    }
    if (o.meta) {
      return {
        data: data,
        headers: headers,
        delimiter: delimiter,
        rowCount: data.length
      };
    }
    return data;
  }

  function csvEscapeField(value, delimiter, quoteAll) {
    var s;
    if (value == null) s = '';
    else if (value instanceof Date) s = value.toISOString();
    else if (typeof value === 'boolean') s = value ? 'true' : 'false';
    else s = String(value);
    var needQuote = quoteAll || s.indexOf(delimiter) !== -1 ||
      s.indexOf('"') !== -1 || s.indexOf('\n') !== -1 ||
      s.indexOf('\r') !== -1 ||
      (s.length > 0 && (s.charAt(0) === ' ' || s.charAt(s.length - 1) === ' '));
    if (!needQuote) return s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  /*
   * csv.stringify(rows, opts)
   * rows 可為二維陣列，或物件陣列（表頭取自 opts.columns 或所有鍵的聯集）。
   * opts.delimiter（預設 ','）、opts.eol（預設 '\r\n'，RFC 4180）、
   * opts.header（物件陣列時預設輸出表頭；二維陣列時 opts.headers 指定表頭）、
   * opts.quoteAll、opts.columns（欄位順序/挑選）
   */
  function csvStringify(rows, opts) {
    var o = opts || {};
    var delimiter = o.delimiter || ',';
    var eol = o.eol == null ? '\r\n' : o.eol;
    if (!Array.isArray(rows)) {
      throw makeError('csv', 'csv.stringify 需要陣列輸入');
    }
    var table = [];
    var headers = null;
    if (rows.length > 0 && isPlainObject(rows[0])) {
      if (o.columns) {
        headers = o.columns.slice();
      } else {
        headers = [];
        for (var r = 0; r < rows.length; r++) {
          var keys = Object.keys(rows[r]);
          for (var k = 0; k < keys.length; k++) {
            if (headers.indexOf(keys[k]) === -1) headers.push(keys[k]);
          }
        }
      }
      for (var r2 = 0; r2 < rows.length; r2++) {
        table.push(headers.map(function (h) { return rows[r2][h]; }));
      }
    } else {
      table = rows.map(function (r3) {
        return Array.isArray(r3) ? r3 : [r3];
      });
      if (o.headers) headers = o.headers.slice();
      else if (o.columns) headers = o.columns.slice();
    }
    var lines = [];
    if (headers && o.header !== false) {
      lines.push(headers.map(function (h) {
        return csvEscapeField(h, delimiter, o.quoteAll);
      }).join(delimiter));
    }
    for (var i = 0; i < table.length; i++) {
      lines.push(table[i].map(function (v) {
        return csvEscapeField(v, delimiter, o.quoteAll);
      }).join(delimiter));
    }
    if (lines.length === 0) return '';
    return lines.join(eol) + (o.trailingEol === false ? '' : eol);
  }

  var csvApi = {
    parse: csvParse,
    stringify: csvStringify,
    detectDelimiter: csvDetectDelimiter
  };

  // TSV：以 Tab 分隔，不用引號；欄位內的 Tab/換行/反斜線以 \t \n \r \\ 跳脫
  // （opts.escapes=false 時不處理跳脫，欄位原樣保留）。
  function tsvUnescape(s) {
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '\\' && i + 1 < s.length) {
        var next = s.charAt(i + 1);
        if (next === 't') { out += '\t'; i++; continue; }
        if (next === 'n') { out += '\n'; i++; continue; }
        if (next === 'r') { out += '\r'; i++; continue; }
        if (next === '\\') { out += '\\'; i++; continue; }
      }
      out += ch;
    }
    return out;
  }

  function tsvEscape(s) {
    return String(s)
      .replace(/\\/g, '\\\\')
      .replace(/\t/g, '\\t')
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n');
  }

  function tsvParse(text, opts) {
    var o = opts || {};
    var src = text == null ? '' : String(text);
    if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
    var infer = o.inferTypes
      ? (o.inferTypes === true ? {} : o.inferTypes)
      : null;
    var lines = src.split(/\r\n|\r|\n/);
    // 檔尾換行產生的最後一個空行不算一列
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    var rows = [];
    for (var i = 0; i < lines.length; i++) {
      if (o.skipEmptyLines !== false && lines[i] === '') continue;
      if (o.comment && lines[i].charAt(0) === o.comment) continue;
      var cells = lines[i].split('\t').map(function (cell) {
        var v = o.escapes === false ? cell : tsvUnescape(cell);
        return infer ? inferValue(v, infer) : v;
      });
      rows.push(cells);
    }
    if (rows.length > 0) {
      var width = rows[0].length;
      for (var r = 0; r < rows.length; r++) {
        if (rows[r].length !== width) {
          if (o.strict) {
            throw makeError('tsv',
              'TSV 欄位數不一致：第 ' + (r + 1) + ' 列有 ' + rows[r].length +
              ' 欄，第一列有 ' + width + ' 欄', r + 1, 1);
          }
          while (rows[r].length < width) rows[r].push(null);
        }
      }
    }
    if (o.header && rows.length > 0) {
      var converted = rowsToObjects(rows.slice(1),
        rows[0].map(function (h) { return h == null ? '' : String(h); }));
      if (o.meta) {
        return { data: converted.objects, headers: converted.headers,
                 delimiter: '\t', rowCount: converted.objects.length };
      }
      return converted.objects;
    }
    if (o.meta) {
      return { data: rows, headers: null, delimiter: '\t', rowCount: rows.length };
    }
    return rows;
  }

  function tsvStringify(rows, opts) {
    var o = opts || {};
    var eol = o.eol == null ? '\n' : o.eol;
    if (!Array.isArray(rows)) {
      throw makeError('tsv', 'tsv.stringify 需要陣列輸入');
    }
    var table = [];
    var headers = null;
    if (rows.length > 0 && isPlainObject(rows[0])) {
      headers = o.columns ? o.columns.slice() : [];
      if (!o.columns) {
        for (var r = 0; r < rows.length; r++) {
          var keys = Object.keys(rows[r]);
          for (var k = 0; k < keys.length; k++) {
            if (headers.indexOf(keys[k]) === -1) headers.push(keys[k]);
          }
        }
      }
      for (var r2 = 0; r2 < rows.length; r2++) {
        table.push(headers.map(function (h) { return rows[r2][h]; }));
      }
    } else {
      table = rows.map(function (row) { return Array.isArray(row) ? row : [row]; });
      if (o.headers) headers = o.headers.slice();
    }
    function renderCell(v) {
      var s;
      if (v == null) s = '';
      else if (v instanceof Date) s = v.toISOString();
      else if (typeof v === 'boolean') s = v ? 'true' : 'false';
      else s = String(v);
      return o.escapes === false ? s : tsvEscape(s);
    }
    var lines = [];
    if (headers && o.header !== false) {
      lines.push(headers.map(renderCell).join('\t'));
    }
    for (var i = 0; i < table.length; i++) {
      lines.push(table[i].map(renderCell).join('\t'));
    }
    if (lines.length === 0) return '';
    return lines.join(eol) + (o.trailingEol === false ? '' : eol);
  }

  var tsvApi = { parse: tsvParse, stringify: tsvStringify };

  // ------------------------------------------------------------------
  // XML
  // 節點形狀：
  //   document { type, children, doctype }
  //   element  { type, name, prefix, localName, namespaceURI,
  //              attributes: {qname: value},
  //              attributeList: [{name, prefix, localName, value, namespaceURI}],
  //              children }
  //   text / cdata { type, value }
  //   comment      { type, value }
  //   pi           { type, target, data }
  // 每個節點另有不可列舉的 parent 指標（供 XPath 的 .. 使用，
  // 不影響 JSON.stringify）。
  // ------------------------------------------------------------------

  var XML_ENTITIES = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"
  };
  var XML_NAME_START_RE = /[A-Za-z_\u0080-\uffff]/;
  var XML_NAME_RE = /[A-Za-z0-9_.\-\u0080-\uffff]/;

  function xmlNode(type, props) {
    var node = { type: type };
    if (props) {
      var keys = Object.keys(props);
      for (var i = 0; i < keys.length; i++) node[keys[i]] = props[keys[i]];
    }
    Object.defineProperty(node, 'parent', {
      value: null, writable: true, enumerable: false, configurable: true
    });
    return node;
  }

  function splitQName(qname) {
    var idx = qname.indexOf(':');
    if (idx === -1) return { prefix: null, localName: qname };
    return { prefix: qname.slice(0, idx), localName: qname.slice(idx + 1) };
  }

  /*
   * xml.parse(text, opts)
   * opts.trimText: 修剪文字節點首尾空白，修剪後為空的節點直接丟棄
   * opts.ignoreComments / opts.ignorePI: 丟棄註解 / 處理指令
   * opts.cdataAsText: CDATA 以一般文字節點回傳
   * opts.strictNamespaces: 未宣告的前綴視為錯誤（預設僅 namespaceURI=null）
   * opts.maxDepth: 元素巢狀上限（預設 512）
   */
  function xmlParse(text, opts) {
    var o = opts || {};
    var src = text == null ? '' : String(text);
    if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
    var cur = new Cursor(src, 'xml');
    var maxDepth = o.maxDepth == null ? 512 : o.maxDepth;

    var doc = xmlNode('document', { children: [], doctype: null });
    // 命名空間作用域堆疊：每層是 {prefix: uri}（'' 代表預設命名空間）
    var nsStack = [{ xml: 'http://www.w3.org/XML/1998/namespace' }];
    var stack = [doc];
    var rootSeen = false;

    function top() { return stack[stack.length - 1]; }

    function appendChild(node) {
      node.parent = top();
      top().children.push(node);
    }

    function lookupNs(prefix) {
      for (var i = nsStack.length - 1; i >= 0; i--) {
        if (hasOwn(nsStack[i], prefix)) return nsStack[i][prefix];
      }
      return null;
    }

    function decodeEntities(raw, mark) {
      var out = '';
      var i = 0;
      while (i < raw.length) {
        var amp = raw.indexOf('&', i);
        if (amp === -1) { out += raw.slice(i); break; }
        out += raw.slice(i, amp);
        var semi = raw.indexOf(';', amp);
        if (semi === -1 || semi - amp > 12) {
          var lc = lineColAt(src, cur.pos - raw.length + amp);
          throw makeError('xml', 'XML 實體參照缺少結尾的 ;', lc.line, lc.col);
        }
        var body = raw.slice(amp + 1, semi);
        if (body.charAt(0) === '#') {
          var code;
          if (body.charAt(1) === 'x' || body.charAt(1) === 'X') {
            if (!/^[0-9a-fA-F]+$/.test(body.slice(2))) {
              cur.errorAt(mark, 'XML 字元參照格式錯誤：&' + body + ';');
            }
            code = parseInt(body.slice(2), 16);
          } else {
            if (!/^[0-9]+$/.test(body.slice(1))) {
              cur.errorAt(mark, 'XML 字元參照格式錯誤：&' + body + ';');
            }
            code = parseInt(body.slice(1), 10);
          }
          if (code === 0 || code > 0x10ffff ||
              (code >= 0xd800 && code <= 0xdfff)) {
            cur.errorAt(mark, 'XML 字元參照超出合法範圍：&' + body + ';');
          }
          out += String.fromCodePoint(code);
        } else if (hasOwn(XML_ENTITIES, body)) {
          out += XML_ENTITIES[body];
        } else {
          cur.errorAt(mark, 'XML 未知實體 &' + body + ';');
        }
        i = semi + 1;
      }
      return out;
    }

    function readName(what) {
      var mark = cur.mark();
      if (!XML_NAME_START_RE.test(cur.peek())) {
        cur.error('XML ' + what + '名稱不合法');
      }
      var name = '';
      while (!cur.eof() && XML_NAME_RE.test(cur.peek())) {
        name += cur.advance();
        // 前綴分隔的冒號併入名稱（僅一個）
        if (cur.peek() === ':' && name.indexOf(':') === -1 &&
            XML_NAME_START_RE.test(cur.peek(1))) {
          name += cur.advance();
        }
      }
      if (name.charAt(name.length - 1) === ':') {
        cur.errorAt(mark, 'XML ' + what + '名稱不能以冒號結尾');
      }
      return name;
    }

    function skipWs() {
      var n = 0;
      while (!cur.eof() && /[ \t\r\n]/.test(cur.peek())) {
        cur.advance();
        n++;
      }
      return n;
    }

    function parseText() {
      var mark = cur.mark();
      var start = cur.pos;
      while (!cur.eof() && cur.peek() !== '<') cur.advance();
      var raw = src.slice(start, cur.pos);
      if (raw.indexOf(']]>') !== -1) {
        cur.errorAt(mark, 'XML 文字中不允許出現 ]]>');
      }
      var value = decodeEntities(raw, mark);
      if (o.trimText) {
        value = value.trim();
        if (value === '') return;
      }
      if (top() === doc && value.trim() !== '') {
        cur.errorAt(mark, 'XML 根元素之外不允許有文字內容');
      }
      if (value !== '') appendChild(xmlNode('text', { value: value }));
    }

    function parseComment() {
      var mark = cur.mark();
      cur.advance(4); // <!--
      var end = src.indexOf('-->', cur.pos);
      if (end === -1) cur.errorAt(mark, 'XML 註解未結束');
      var value = src.slice(cur.pos, end);
      if (value.indexOf('--') !== -1) {
        cur.errorAt(mark, 'XML 註解內容不允許包含 --');
      }
      while (cur.pos < end + 3) cur.advance();
      if (!o.ignoreComments) {
        appendChild(xmlNode('comment', { value: value }));
      }
    }

    function parseCdata() {
      var mark = cur.mark();
      cur.advance(9); // <![CDATA[
      var end = src.indexOf(']]>', cur.pos);
      if (end === -1) cur.errorAt(mark, 'XML CDATA 區段未結束');
      var value = src.slice(cur.pos, end);
      while (cur.pos < end + 3) cur.advance();
      if (top() === doc) cur.errorAt(mark, 'XML CDATA 只能出現在根元素之內');
      appendChild(xmlNode(o.cdataAsText ? 'text' : 'cdata', { value: value }));
    }

    function parsePI() {
      var mark = cur.mark();
      cur.advance(2); // <?
      var target = readName('處理指令');
      var data = '';
      if (cur.startsWith('?>')) {
        cur.advance(2);
      } else {
        if (skipWs() === 0) cur.error('XML 處理指令目標後預期空白或 ?>');
        var end = src.indexOf('?>', cur.pos);
        if (end === -1) cur.errorAt(mark, 'XML 處理指令未結束');
        data = src.slice(cur.pos, end);
        while (cur.pos < end + 2) cur.advance();
      }
      if (target.toLowerCase() === 'xml' && top() !== doc) {
        cur.errorAt(mark, 'XML 宣告只能出現在文件開頭');
      }
      if (!o.ignorePI) {
        appendChild(xmlNode('pi', { target: target, data: data }));
      }
    }

    function parseDoctype() {
      var mark = cur.mark();
      cur.advance(9); // <!DOCTYPE
      if (skipWs() === 0) cur.error('XML DOCTYPE 後預期空白');
      var name = readName('DOCTYPE');
      // 跳過 PUBLIC / SYSTEM 識別字與內部子集 [ ... ]（含引號與巢狀宣告）
      var subset = null;
      while (!cur.eof()) {
        var ch = cur.peek();
        if (ch === '>') { cur.advance(); break; }
        if (ch === '"' || ch === "'") {
          var quote = cur.advance();
          while (!cur.eof() && cur.peek() !== quote) cur.advance();
          if (cur.eof()) cur.errorAt(mark, 'XML DOCTYPE 字串未結束');
          cur.advance();
        } else if (ch === '[') {
          cur.advance();
          var subsetStart = cur.pos;
          var depth = 1;
          while (!cur.eof() && depth > 0) {
            var c2 = cur.peek();
            if (c2 === '"' || c2 === "'") {
              var q2 = cur.advance();
              while (!cur.eof() && cur.peek() !== q2) cur.advance();
              if (!cur.eof()) cur.advance();
            } else if (c2 === '[') { depth++; cur.advance(); }
            else if (c2 === ']') {
              depth--;
              if (depth === 0) {
                subset = src.slice(subsetStart, cur.pos);
              }
              cur.advance();
            } else {
              cur.advance();
            }
          }
          if (depth !== 0) cur.errorAt(mark, 'XML DOCTYPE 內部子集未結束');
        } else {
          cur.advance();
        }
      }
      if (cur.eof() && src.charAt(src.length - 1) !== '>') {
        cur.errorAt(mark, 'XML DOCTYPE 未結束');
      }
      doc.doctype = { name: name, subset: subset };
    }

    function parseStartTag() {
      var mark = cur.mark();
      cur.advance(); // <
      var qname = readName('元素');
      var rawAttrs = [];
      var seenAttrs = {};
      var selfClosing = false;
      while (true) {
        var ws = skipWs();
        if (cur.eof()) cur.errorAt(mark, 'XML 開始標籤 <' + qname + '> 未結束');
        if (cur.startsWith('/>')) {
          cur.advance(2);
          selfClosing = true;
          break;
        }
        if (cur.peek() === '>') { cur.advance(); break; }
        if (ws === 0) cur.error('XML 屬性之間必須有空白分隔');
        var attrMark = cur.mark();
        var attrName = readName('屬性');
        if (hasOwn(seenAttrs, attrName)) {
          cur.errorAt(attrMark, 'XML 元素 <' + qname + '> 出現重複屬性 ' + attrName);
        }
        seenAttrs[attrName] = true;
        skipWs();
        if (cur.peek() !== '=') {
          cur.error('XML 屬性 ' + attrName + ' 之後預期 =');
        }
        cur.advance();
        skipWs();
        var quote = cur.peek();
        if (quote !== '"' && quote !== "'") {
          cur.error('XML 屬性 ' + attrName + ' 的值必須加引號');
        }
        cur.advance();
        var valueStart = cur.pos;
        var valueMark = cur.mark();
        while (!cur.eof() && cur.peek() !== quote) {
          if (cur.peek() === '<') {
            cur.error('XML 屬性值中不允許出現 <');
          }
          cur.advance();
        }
        if (cur.eof()) cur.errorAt(valueMark, 'XML 屬性值未結束');
        var rawValue = src.slice(valueStart, cur.pos);
        cur.advance(); // 結尾引號
        // 屬性值正規化：字面的 Tab/換行變成空白；
        // &#9; 這類字元參照在解碼前還是 ASCII 文字，不受影響，解碼後保留原字元。
        var value = decodeEntities(
          rawValue.replace(/\r\n/g, ' ').replace(/[\t\n\r]/g, ' '),
          valueMark);
        rawAttrs.push({ name: attrName, value: value, mark: attrMark });
      }

      // 收集本元素的命名空間宣告，建立新作用域
      var scope = {};
      var i, attr;
      for (i = 0; i < rawAttrs.length; i++) {
        attr = rawAttrs[i];
        if (attr.name === 'xmlns') {
          scope[''] = attr.value === '' ? null : attr.value;
        } else if (attr.name.indexOf('xmlns:') === 0) {
          var declaredPrefix = attr.name.slice(6);
          if (attr.value === '') {
            cur.errorAt(attr.mark, 'XML 命名空間前綴 ' + declaredPrefix + ' 不能宣告為空');
          }
          scope[declaredPrefix] = attr.value;
        }
      }
      nsStack.push(scope);

      var parts = splitQName(qname);
      var nsUri;
      if (parts.prefix) {
        nsUri = lookupNs(parts.prefix);
        if (nsUri == null && o.strictNamespaces) {
          cur.errorAt(mark, 'XML 未宣告的命名空間前綴 ' + parts.prefix);
        }
      } else {
        nsUri = lookupNs('');
      }

      var attributes = {};
      var attributeList = [];
      for (i = 0; i < rawAttrs.length; i++) {
        attr = rawAttrs[i];
        var ap = splitQName(attr.name);
        var aNs = null;
        if (ap.prefix && ap.prefix !== 'xmlns') {
          aNs = lookupNs(ap.prefix);
          if (aNs == null && o.strictNamespaces) {
            cur.errorAt(attr.mark, 'XML 未宣告的命名空間前綴 ' + ap.prefix);
          }
        }
        setKey(attributes, attr.name, attr.value);
        attributeList.push({
          name: attr.name,
          prefix: ap.prefix,
          localName: ap.localName,
          value: attr.value,
          namespaceURI: aNs
        });
      }

      var element = xmlNode('element', {
        name: qname,
        prefix: parts.prefix,
        localName: parts.localName,
        namespaceURI: nsUri == null ? null : nsUri,
        attributes: attributes,
        attributeList: attributeList,
        children: []
      });

      if (top() === doc) {
        if (rootSeen) cur.errorAt(mark, 'XML 文件只能有一個根元素');
        rootSeen = true;
      }
      appendChild(element);

      if (selfClosing) {
        nsStack.pop();
      } else {
        if (stack.length - 1 >= maxDepth) {
          cur.errorAt(mark, 'XML 元素巢狀深度超過上限 ' + maxDepth);
        }
        stack.push(element);
      }
    }

    function parseEndTag() {
      var mark = cur.mark();
      cur.advance(2); // </
      var qname = readName('結束標籤');
      skipWs();
      if (cur.peek() !== '>') cur.error('XML 結束標籤 </' + qname + ' 之後預期 >');
      cur.advance();
      if (top() === doc) {
        cur.errorAt(mark, 'XML 出現沒有對應開始標籤的 </' + qname + '>');
      }
      if (top().name !== qname) {
        cur.errorAt(mark,
          'XML 標籤不匹配：預期 </' + top().name + '>，卻看到 </' + qname + '>');
      }
      stack.pop();
      nsStack.pop();
    }

    while (!cur.eof()) {
      if (cur.peek() === '<') {
        if (cur.startsWith('<!--')) parseComment();
        else if (cur.startsWith('<![CDATA[')) parseCdata();
        else if (cur.startsWith('<!DOCTYPE')) {
          if (rootSeen || top() !== doc) cur.error('XML DOCTYPE 位置不正確');
          parseDoctype();
        } else if (cur.startsWith('<!')) {
          cur.error('XML 不支援的宣告（僅支援註解、CDATA、DOCTYPE）');
        } else if (cur.startsWith('<?')) parsePI();
        else if (cur.startsWith('</')) parseEndTag();
        else parseStartTag();
      } else {
        parseText();
      }
    }
    if (stack.length > 1) {
      cur.error('XML 元素 <' + top().name + '> 未關閉');
    }
    if (!rootSeen) cur.error('XML 文件缺少根元素');
    return doc;
  }

  function escapeXmlText(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\r/g, '&#13;');
  }

  function escapeXmlAttr(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/"/g, '&quot;')
      .replace(/\t/g, '&#9;')
      .replace(/\n/g, '&#10;')
      .replace(/\r/g, '&#13;');
  }

  /*
   * xml.stringify(node, opts)
   * opts.indent: 數字或字串，啟用美化排版（僅含元素子節點時換行縮排，
   *              混合內容保持原樣以免改變語意）
   * opts.declaration: true 時加上 <?xml version="1.0" encoding="UTF-8"?>
   * opts.selfClosing: 空元素用 <a/>（預設 true），false 用 <a></a>
   */
  function xmlStringify(node, opts) {
    var o = opts || {};
    var indent = '';
    if (typeof o.indent === 'number') indent = repeatStr(' ', o.indent);
    else if (typeof o.indent === 'string') indent = o.indent;

    // noPad：混合內容或緊湊模式下，子元素不自帶縮排。
    function render(n, level, noPad) {
      var pad = indent && !noPad ? repeatStr(indent, level) : '';
      var i;
      switch (n.type) {
        case 'document': {
          var parts = [];
          if (o.declaration) {
            parts.push('<?xml version="1.0" encoding="UTF-8"?>');
          }
          if (n.doctype) {
            var dt = '<!DOCTYPE ' + n.doctype.name;
            if (n.doctype.subset != null) dt += ' [' + n.doctype.subset + ']';
            parts.push(dt + '>');
          }
          for (i = 0; i < n.children.length; i++) {
            parts.push(render(n.children[i], 0));
          }
          return parts.join(indent ? '\n' : '');
        }
        case 'text':
          return escapeXmlText(n.value);
        case 'cdata':
          return '<![CDATA[' + String(n.value).replace(/\]\]>/g, ']]]]><![CDATA[>') + ']]>';
        case 'comment':
          return pad + '<!--' + n.value + '-->';
        case 'pi':
          return pad + '<?' + n.target + (n.data ? ' ' + n.data : '') + '?>';
        case 'element': {
          var attrs = '';
          var list = n.attributeList && n.attributeList.length
            ? n.attributeList
            : Object.keys(n.attributes || {}).map(function (k) {
                return { name: k, value: n.attributes[k] };
              });
          for (i = 0; i < list.length; i++) {
            attrs += ' ' + list[i].name + '="' + escapeXmlAttr(list[i].value) + '"';
          }
          var children = n.children || [];
          if (children.length === 0) {
            return pad + '<' + n.name + attrs +
              (o.selfClosing === false ? '></' + n.name + '>' : '/>');
          }
          var hasText = children.some(function (c) {
            return c.type === 'text' || c.type === 'cdata';
          });
          if (!indent || hasText) {
            var inner = children.map(function (c) {
              return render(c, level + 1, true);
            }).join('');
            return pad + '<' + n.name + attrs + '>' + inner + '</' + n.name + '>';
          }
          var innerLines = children.map(function (c) {
            return render(c, level + 1);
          });
          return pad + '<' + n.name + attrs + '>\n' +
            innerLines.join('\n') + '\n' + pad + '</' + n.name + '>';
        }
        default:
          throw makeError('xml', 'xml.stringify 不認得的節點類型 ' + n.type);
      }
    }
    return render(node, 0);
  }

  // 取得節點的全部文字內容（text 與 cdata，遞迴）。
  function xmlTextContent(node) {
    if (!node) return '';
    if (node.type === 'text' || node.type === 'cdata') return node.value;
    var out = '';
    var children = node.children || [];
    for (var i = 0; i < children.length; i++) {
      out += xmlTextContent(children[i]);
    }
    return out;
  }

  // 遞迴收集所有符合名稱（qname 或 localName）的元素。
  function xmlFindAll(node, name) {
    var out = [];
    (function walk(n) {
      if (n.type === 'element' && (n.name === name || n.localName === name)) {
        out.push(n);
      }
      var children = n.children || [];
      for (var i = 0; i < children.length; i++) walk(children[i]);
    })(node);
    return out;
  }

  // 文件的根元素（第一個 element 子節點）。
  function xmlRoot(doc) {
    var children = (doc && doc.children) || [];
    for (var i = 0; i < children.length; i++) {
      if (children[i].type === 'element') return children[i];
    }
    return null;
  }

  // 轉成普通物件：屬性加 @ 前綴，文字放 #text，重複子元素變陣列。
  function xmlToObject(node, opts) {
    var o = opts || {};
    var attrPrefix = o.attrPrefix == null ? '@' : o.attrPrefix;
    var textKey = o.textKey || '#text';
    function convertElement(el) {
      var obj = {};
      var list = el.attributeList || [];
      for (var i = 0; i < list.length; i++) {
        setKey(obj, attrPrefix + list[i].name,
          o.inferTypes ? inferValue(list[i].value, {}) : list[i].value);
      }
      var textParts = [];
      var hasElementChild = false;
      var children = el.children || [];
      for (var c = 0; c < children.length; c++) {
        var child = children[c];
        if (child.type === 'element') {
          hasElementChild = true;
          var converted = convertElement(child);
          var key = o.useLocalName ? child.localName : child.name;
          if (hasOwn(obj, key)) {
            if (Array.isArray(obj[key])) obj[key].push(converted);
            else obj[key] = [obj[key], converted];
          } else {
            setKey(obj, key, converted);
          }
        } else if (child.type === 'text' || child.type === 'cdata') {
          textParts.push(child.value);
        }
      }
      var text = textParts.join('');
      var trimmed = text.trim();
      if (!hasElementChild && list.length === 0) {
        return o.inferTypes ? inferValue(trimmed, {}) : trimmed;
      }
      if (trimmed !== '') {
        setKey(obj, textKey, o.inferTypes ? inferValue(trimmed, {}) : trimmed);
      }
      return obj;
    }
    if (node.type === 'document') {
      var root = xmlRoot(node);
      if (!root) return {};
      var out = {};
      setKey(out, o.useLocalName ? root.localName : root.name,
        convertElement(root));
      return out;
    }
    if (node.type === 'element') return convertElement(node);
    return xmlTextContent(node);
  }

  /*
   * XPath-lite 查詢。支援：
   *   /a/b/c        絕對路徑（從文件根）
   *   //tag         任意深度的後代元素
   *   a/b、./a      相對路徑（以傳入節點為起點）
   *   *             任意元素
   *   [@attr]、[@attr='值']、[@attr="值"]、[contains(@attr,'子字串')]
   *   [n]           同父層下第 n 個符合的元素（1 起算）
   *   [last()]      同父層下最後一個
   *   [text()='值'] 文字內容相等
   *   ..            父節點
   *   /@attr        結尾取屬性值（回傳字串陣列）
   * 回傳節點陣列（或屬性字串陣列）；無結果回傳 []。
   */
  function xmlQuery(node, path) {
    if (typeof path !== 'string' || path.trim() === '') {
      throw makeError('xml', 'XPath 查詢路徑不可為空');
    }
    var expr = path.trim();

    // 切分步驟：留意引號與中括號內的 / 不可切。
    var steps = [];
    var i = 0;
    var axis = 'child';
    if (expr.indexOf('//') === 0) { axis = 'descendant'; i = 2; }
    else if (expr.charAt(0) === '/') { axis = 'absolute'; i = 1; }
    else if (expr.indexOf('./') === 0) { i = 2; }

    var current = '';
    var bracketDepth = 0;
    var quote = null;
    function pushStep() {
      if (current !== '') {
        steps.push({ axis: axis, text: current });
        current = '';
      }
    }
    while (i < expr.length) {
      var ch = expr.charAt(i);
      if (quote) {
        current += ch;
        if (ch === quote) quote = null;
        i++;
      } else if (ch === "'" || ch === '"') {
        quote = ch;
        current += ch;
        i++;
      } else if (ch === '[') {
        bracketDepth++;
        current += ch;
        i++;
      } else if (ch === ']') {
        bracketDepth--;
        current += ch;
        i++;
      } else if (ch === '/' && bracketDepth === 0) {
        pushStep();
        if (expr.charAt(i + 1) === '/') { axis = 'descendant'; i += 2; }
        else { axis = 'child'; i += 1; }
      } else {
        current += ch;
        i++;
      }
    }
    pushStep();
    if (steps.length === 0) throw makeError('xml', 'XPath 查詢路徑不合法：' + path);

    // 解析單一步驟：名稱 + 謂詞清單，或 @屬性、..
    function parseStep(text) {
      if (text === '..') return { kind: 'parent' };
      if (text.charAt(0) === '@') {
        return { kind: 'attribute', name: text.slice(1) };
      }
      var bracketAt = text.indexOf('[');
      var name = bracketAt === -1 ? text : text.slice(0, bracketAt);
      if (name === '') name = '*';
      var predicates = [];
      var rest = bracketAt === -1 ? '' : text.slice(bracketAt);
      while (rest.length > 0) {
        if (rest.charAt(0) !== '[') {
          throw makeError('xml', 'XPath 步驟格式錯誤：' + text);
        }
        var depth = 0;
        var q = null;
        var end = -1;
        for (var j = 0; j < rest.length; j++) {
          var c = rest.charAt(j);
          if (q) { if (c === q) q = null; }
          else if (c === "'" || c === '"') q = c;
          else if (c === '[') depth++;
          else if (c === ']') {
            depth--;
            if (depth === 0) { end = j; break; }
          }
        }
        if (end === -1) throw makeError('xml', 'XPath 謂詞缺少 ]：' + text);
        predicates.push(parsePredicate(rest.slice(1, end).trim()));
        rest = rest.slice(end + 1);
      }
      return { kind: 'element', name: name, predicates: predicates };
    }

    function unquote(s) {
      s = s.trim();
      if (s.length >= 2 &&
          ((s.charAt(0) === "'" && s.charAt(s.length - 1) === "'") ||
           (s.charAt(0) === '"' && s.charAt(s.length - 1) === '"'))) {
        return s.slice(1, -1);
      }
      throw makeError('xml', 'XPath 謂詞的值必須加引號：' + s);
    }

    function parsePredicate(body) {
      var m;
      if (/^[0-9]+$/.test(body)) {
        return { kind: 'position', n: parseInt(body, 10) };
      }
      if (body === 'last()') return { kind: 'last' };
      m = body.match(/^@([^\s=]+)$/);
      if (m) return { kind: 'attr-exists', name: m[1] };
      m = body.match(/^@([^\s=]+)\s*=\s*(.+)$/);
      if (m) return { kind: 'attr-equals', name: m[1], value: unquote(m[2]) };
      m = body.match(/^contains\(\s*@([^\s,]+)\s*,\s*(.+)\)$/);
      if (m) return { kind: 'attr-contains', name: m[1], value: unquote(m[2]) };
      m = body.match(/^contains\(\s*text\(\)\s*,\s*(.+)\)$/);
      if (m) return { kind: 'text-contains', value: unquote(m[1]) };
      m = body.match(/^text\(\)\s*=\s*(.+)$/);
      if (m) return { kind: 'text-equals', value: unquote(m[1]) };
      throw makeError('xml', 'XPath 不支援的謂詞：[' + body + ']');
    }

    function nameMatches(el, name) {
      return name === '*' || el.name === name || el.localName === name;
    }

    function applyPredicates(candidates, predicates) {
      var result = candidates;
      for (var p = 0; p < predicates.length; p++) {
        var pred = predicates[p];
        if (pred.kind === 'position' || pred.kind === 'last') {
          // 位置謂詞以「同父層」為單位計算（同 XPath 語意）。
          var groups = [];
          var byParent = new Map();
          result.forEach(function (el) {
            var parent = el.parent || null;
            if (!byParent.has(parent)) {
              byParent.set(parent, []);
              groups.push(byParent.get(parent));
            }
            byParent.get(parent).push(el);
          });
          var picked = [];
          groups.forEach(function (group) {
            var idx = pred.kind === 'last' ? group.length - 1 : pred.n - 1;
            if (idx >= 0 && idx < group.length) picked.push(group[idx]);
          });
          result = picked;
        } else {
          result = result.filter(function (el) {
            var attrs = el.attributes || {};
            switch (pred.kind) {
              case 'attr-exists': return hasOwn(attrs, pred.name);
              case 'attr-equals': return attrs[pred.name] === pred.value;
              case 'attr-contains':
                return hasOwn(attrs, pred.name) &&
                  String(attrs[pred.name]).indexOf(pred.value) !== -1;
              case 'text-equals':
                return xmlTextContent(el).trim() === pred.value;
              case 'text-contains':
                return xmlTextContent(el).indexOf(pred.value) !== -1;
              default: return false;
            }
          });
        }
      }
      return result;
    }

    function descendants(n, name, out) {
      var children = n.children || [];
      for (var c = 0; c < children.length; c++) {
        var child = children[c];
        if (child.type === 'element') {
          if (nameMatches(child, name)) out.push(child);
          descendants(child, name, out);
        }
      }
      return out;
    }

    // 起點：絕對路徑先爬回文件根。
    var currentSet = [node];
    if (steps[0].axis === 'absolute') {
      var root = node;
      while (root.parent) root = root.parent;
      currentSet = [root];
      steps[0].axis = 'child';
    }

    for (var s = 0; s < steps.length; s++) {
      var step = parseStep(steps[s].text);
      var isLast = s === steps.length - 1;
      if (step.kind === 'attribute') {
        if (!isLast) {
          throw makeError('xml', 'XPath 屬性步驟 @' + step.name + ' 只能放在結尾');
        }
        var values = [];
        currentSet.forEach(function (el) {
          if (el.type === 'element' && hasOwn(el.attributes || {}, step.name)) {
            values.push(el.attributes[step.name]);
          }
        });
        return values;
      }
      var next = [];
      var seenNodes = new Set();
      function addUnique(el) {
        if (!seenNodes.has(el)) { seenNodes.add(el); next.push(el); }
      }
      for (var n = 0; n < currentSet.length; n++) {
        var base = currentSet[n];
        if (step.kind === 'parent') {
          if (base.parent) addUnique(base.parent);
        } else if (steps[s].axis === 'descendant') {
          // 後代軸：包含起點本身若符合（//tag 從文件查時 root 也算）。
          var found = [];
          if (base.type === 'element' && nameMatches(base, step.name) &&
              s === 0 && node.type === 'document') {
            found.push(base);
          }
          descendants(base, step.name, found);
          applyPredicates(found, step.predicates).forEach(addUnique);
        } else {
          var kids = (base.children || []).filter(function (c) {
            return c.type === 'element' && nameMatches(c, step.name);
          });
          applyPredicates(kids, step.predicates).forEach(addUnique);
        }
      }
      currentSet = next;
      if (currentSet.length === 0) break;
    }
    return currentSet;
  }

  var xmlApi = {
    parse: xmlParse,
    stringify: xmlStringify,
    query: xmlQuery,
    textContent: xmlTextContent,
    findAll: xmlFindAll,
    root: xmlRoot,
    toObject: xmlToObject,
    escapeText: escapeXmlText,
    escapeAttr: escapeXmlAttr
  };

  // ------------------------------------------------------------------
  // YAML-lite
  // 支援：巢狀 block map/list、同縮排 sequence、flow []/{}、
  // 單/雙引號、literal | / folded > 區塊純量（含 chomping）、
  // 錨點 &a / 別名 *a / 合併鍵 <<、!!str 等核心標籤、多文件 --- / ...、
  // 多行 plain 純量摺疊、註解。型別解析依 YAML 1.2 core schema。
  // ------------------------------------------------------------------

  var YAML_BOOL = {
    'true': true, 'True': true, 'TRUE': true,
    'false': false, 'False': false, 'FALSE': false
  };
  var YAML_BOOL_11 = {
    'y': true, 'Y': true, 'yes': true, 'Yes': true, 'YES': true,
    'n': false, 'N': false, 'no': false, 'No': false, 'NO': false,
    'on': true, 'On': true, 'ON': true,
    'off': false, 'Off': false, 'OFF': false
  };
  var YAML_NULL = { '~': 1, 'null': 1, 'Null': 1, 'NULL': 1 };
  var YAML_INT_RE = /^[+-]?[0-9][0-9_]*$/;
  var YAML_FLOAT_RE = /^[+-]?(\.[0-9]+|[0-9][0-9_]*(\.[0-9_]*)?)([eE][+-]?[0-9]+)?$/;

  // plain 純量 → 型別化值（YAML 1.2 core schema）。
  function yamlResolveScalar(text, opts) {
    var o = opts || {};
    if (text === '' || hasOwn(YAML_NULL, text)) return null;
    if (hasOwn(YAML_BOOL, text)) return YAML_BOOL[text];
    if (o.yaml11Booleans && hasOwn(YAML_BOOL_11, text)) return YAML_BOOL_11[text];
    if (/^[+-]?0x[0-9a-fA-F_]+$/.test(text)) {
      var sign = text.charAt(0) === '-' ? -1 : 1;
      return sign * parseInt(text.replace(/^[+-]?0x/, '').replace(/_/g, ''), 16);
    }
    if (/^[+-]?0o[0-7_]+$/.test(text)) {
      var sign2 = text.charAt(0) === '-' ? -1 : 1;
      return sign2 * parseInt(text.replace(/^[+-]?0o/, '').replace(/_/g, ''), 8);
    }
    if (YAML_INT_RE.test(text)) return Number(text.replace(/_/g, ''));
    var low = text.toLowerCase();
    if (low === '.inf' || low === '+.inf') return Infinity;
    if (low === '-.inf') return -Infinity;
    if (low === '.nan') return NaN;
    if (YAML_FLOAT_RE.test(text) &&
        (text.indexOf('.') !== -1 || /[eE]/.test(text))) {
      return Number(text.replace(/_/g, ''));
    }
    if (o.timestamps && ISO_DATE_RE.test(text)) {
      var d = new Date(text.replace(' ', 'T'));
      if (!isNaN(d.getTime())) return d;
    }
    return text;
  }

  function yamlParse(text, opts) {
    var docs = yamlParseAll(text, opts);
    return docs.length === 0 ? null : docs[0];
  }

  function yamlParseAll(text, opts) {
    var o = opts || {};
    var src = text == null ? '' : String(text);
    if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
    var rawLines = src.split(/\r\n|\r|\n/);
    // 檔尾換行產生的空行保留給區塊純量判斷，但不影響結構解析。
    var lines = rawLines.map(function (raw, idx) {
      var indent = 0;
      while (indent < raw.length && raw.charAt(indent) === ' ') indent++;
      var content = raw.slice(indent);
      return {
        raw: raw,
        indent: indent,
        content: content,
        lineNo: idx + 1,
        blank: content.trim() === '',
        commentOnly: content.charAt(0) === '#',
        tabIndent: raw.charAt(indent) === '\t'
      };
    });

    var pos = 0;              // 目前行索引
    var anchors = {};         // 本文件錨點表
    var maxDepth = o.maxDepth == null ? 256 : o.maxDepth;

    function error(message, line) {
      throw makeError('yaml', message,
        line ? line.lineNo : (lines[pos] ? lines[pos].lineNo : rawLines.length),
        line ? line.indent + 1 : 1);
    }

    // 下一個有意義的行（跳過空行與純註解行），不移動 pos。
    function peekIndex() {
      var i = pos;
      while (i < lines.length && (lines[i].blank || lines[i].commentOnly)) i++;
      return i < lines.length ? i : -1;
    }
    function peek() {
      var i = peekIndex();
      if (i === -1) return null;
      var line = lines[i];
      if (line.tabIndent && line.content.trim() !== '') {
        error('YAML 縮排不允許使用 Tab', line);
      }
      return line;
    }
    function consume() {
      var i = peekIndex();
      if (i === -1) return null;
      pos = i + 1;
      return lines[i];
    }
    function isDocMarker(line) {
      return line && line.indent === 0 &&
        (line.content === '---' || line.content.indexOf('--- ') === 0 ||
         line.content === '...' || line.content.indexOf('... ') === 0);
    }
    function isSeqLine(line) {
      return line && (line.content === '-' || line.content.indexOf('- ') === 0);
    }

    // 從值文字開頭抽出錨點 &name 與標籤 !tag / !!str（順序任意，可各一）。
    function extractAnchorTag(rest, line) {
      var anchor = null;
      var tag = null;
      var s = rest;
      for (var n = 0; n < 2; n++) {
        s = s.replace(/^\s+/, '');
        var m = s.match(/^&([^\s\[\]{},]+)(?:\s+|$)/);
        if (m && anchor === null) {
          anchor = m[1];
          s = s.slice(m[0].length);
          continue;
        }
        m = s.match(/^(!{1,2}[^\s\[\]{},]*)(?:\s+|$)/);
        if (m && tag === null) {
          tag = m[1];
          s = s.slice(m[0].length);
          continue;
        }
        break;
      }
      return { anchor: anchor, tag: tag, rest: s.replace(/\s+$/, '') };
    }

    function applyTag(tag, value, rawText, line) {
      if (!tag) return value;
      var name = tag.replace(/^!+/, '');
      if (name === '' || name === 'str') {
        if (typeof value === 'string') return value;
        if (rawText != null) return rawText;
        return String(value);
      }
      if (name === 'int') {
        var n = Number(String(value).replace(/_/g, ''));
        if (isNaN(n)) error('YAML !!int 無法轉換：' + value, line);
        return Math.trunc(n);
      }
      if (name === 'float') {
        var f = Number(value);
        if (isNaN(f) && String(value).toLowerCase() !== '.nan') {
          error('YAML !!float 無法轉換：' + value, line);
        }
        return f;
      }
      if (name === 'bool') {
        if (typeof value === 'boolean') return value;
        var s = String(value);
        if (hasOwn(YAML_BOOL, s)) return YAML_BOOL[s];
        error('YAML !!bool 無法轉換：' + value, line);
      }
      if (name === 'null') return null;
      // 未知標籤：忽略標籤、保留值（寬鬆模式）。
      return value;
    }

    function registerAnchor(anchor, value) {
      if (anchor) anchors[anchor] = value;
      return value;
    }

    function lookupAlias(name, line) {
      if (!hasOwn(anchors, name)) {
        error('YAML 別名 *' + name + ' 沒有對應的錨點', line);
      }
      return o.cloneAliases ? deepClone(anchors[name]) : anchors[name];
    }

    // 找出 mapping 鍵：回傳 { keyText, rest } 或 null。
    // 鍵可為 plain / 引號 / flow；分隔符是「: 」或行尾的「:」。
    function findMappingKey(content) {
      if (content === '') return null;
      var first = content.charAt(0);
      if (first === '"' || first === "'") {
        var scanned = scanQuoted(content, 0);
        if (!scanned) return null;
        var j = scanned.end;
        while (content.charAt(j) === ' ') j++;
        if (content.charAt(j) === ':' &&
            (j + 1 >= content.length || content.charAt(j + 1) === ' ')) {
          return {
            keyText: content.slice(0, scanned.end),
            rest: content.slice(j + 1).replace(/^\s+/, '')
          };
        }
        return null;
      }
      if (first === '[' || first === '{') {
        var flowEnd = scanFlowEnd(content, 0);
        if (flowEnd === -1) return null;
        var k = flowEnd;
        while (content.charAt(k) === ' ') k++;
        if (content.charAt(k) === ':' &&
            (k + 1 >= content.length || content.charAt(k + 1) === ' ')) {
          return {
            keyText: content.slice(0, flowEnd),
            rest: content.slice(k + 1).replace(/^\s+/, '')
          };
        }
        return null;
      }
      // plain 鍵：找第一個「: 」或行尾「:」，但「 #」之後是註解。
      for (var i = 0; i < content.length; i++) {
        var ch = content.charAt(i);
        if (ch === '#' && i > 0 && content.charAt(i - 1) === ' ') return null;
        if (ch === ':') {
          if (i + 1 >= content.length) {
            return { keyText: content.slice(0, i).trim(), rest: '' };
          }
          if (content.charAt(i + 1) === ' ') {
            var keyText = content.slice(0, i).trim();
            if (keyText === '') return null;
            return {
              keyText: keyText,
              rest: content.slice(i + 2).replace(/^\s+/, '')
            };
          }
        }
        // flow 指標字元出現在 plain 鍵中代表這不是 block mapping
        if (ch === '[' || ch === ']' || ch === '{' || ch === '}' || ch === ',') {
          return null;
        }
      }
      return null;
    }

    // 掃描引號字串，回傳 { end }（結尾引號之後）或 null（未結束）。
    function scanQuoted(s, start) {
      var quote = s.charAt(start);
      var i = start + 1;
      while (i < s.length) {
        var ch = s.charAt(i);
        if (quote === "'") {
          if (ch === "'") {
            if (s.charAt(i + 1) === "'") { i += 2; continue; }
            return { end: i + 1 };
          }
        } else {
          if (ch === '\\') { i += 2; continue; }
          if (ch === '"') return { end: i + 1 };
        }
        i++;
      }
      return null;
    }

    // 掃描 flow 集合結尾（配平括號、跳過引號），回傳結束索引或 -1。
    function scanFlowEnd(s, start) {
      var depth = 0;
      var i = start;
      while (i < s.length) {
        var ch = s.charAt(i);
        if (ch === '"' || ch === "'") {
          var scanned = scanQuoted(s, i);
          if (!scanned) return -1;
          i = scanned.end;
          continue;
        }
        if (ch === '[' || ch === '{') depth++;
        else if (ch === ']' || ch === '}') {
          depth--;
          if (depth === 0) return i + 1;
          if (depth < 0) return -1;
        }
        i++;
      }
      return -1;
    }

    // 判斷 inline 文字是否未寫完（flow 括號未配平或引號未結束），
    // 是的話需要把後續行接上來。
    function inlineIncomplete(s) {
      var i = 0;
      var depth = 0;
      while (i < s.length) {
        var ch = s.charAt(i);
        if (ch === '"' || ch === "'") {
          var scanned = scanQuoted(s, i);
          if (!scanned) return true;
          i = scanned.end;
          continue;
        }
        if (ch === '[' || ch === '{') depth++;
        else if (ch === ']' || ch === '}') depth--;
        i++;
      }
      return depth > 0;
    }

    // 雙引號字串內容解碼（不含外層引號）。
    function decodeDoubleQuoted(body, line) {
      var out = '';
      var i = 0;
      var escapes = {
        '0': '\0', 'a': '\x07', 'b': '\b', 't': '\t', '\t': '\t',
        'n': '\n', 'v': '\v', 'f': '\f', 'r': '\r', 'e': '\x1b',
        ' ': ' ', '"': '"', '/': '/', '\\': '\\',
        'N': '\x85', '_': '\xa0', 'L': '\u2028', 'P': '\u2029'
      };
      while (i < body.length) {
        var ch = body.charAt(i);
        if (ch === '\\') {
          var esc = body.charAt(i + 1);
          if (esc === 'x' || esc === 'u' || esc === 'U') {
            var len = esc === 'x' ? 2 : (esc === 'u' ? 4 : 8);
            var hex = body.substr(i + 2, len);
            if (!new RegExp('^[0-9a-fA-F]{' + len + '}$').test(hex)) {
              error('YAML 雙引號字串跳脫格式錯誤：\\' + esc + hex, line);
            }
            out += String.fromCodePoint(parseInt(hex, 16));
            i += 2 + len;
          } else if (esc === '\n') {
            // 跳脫換行：連同下一行開頭空白一併吞掉
            i += 2;
            while (body.charAt(i) === ' ' || body.charAt(i) === '\t') i++;
          } else if (hasOwn(escapes, esc)) {
            out += escapes[esc];
            i += 2;
          } else {
            error('YAML 雙引號字串中不合法的跳脫 \\' + esc, line);
          }
        } else if (ch === '\n') {
          // 雙引號多行：單一換行摺成空白，空行變成換行
          var j = i;
          var newlines = 0;
          while (j < body.length &&
                 (body.charAt(j) === '\n' || body.charAt(j) === ' ')) {
            if (body.charAt(j) === '\n') newlines++;
            j++;
          }
          out += newlines <= 1 ? ' ' : repeatStr('\n', newlines - 1);
          i = j;
        } else {
          out += ch;
          i++;
        }
      }
      return out;
    }

    // flow / inline 值解析器（在單一字串上跑，可含換行）。
    // parseFlowValue(s, index, line) -> { value, end }
    function parseFlowValue(s, index, line, depth, target) {
      if (depth > maxDepth) error('YAML 巢狀深度超過上限 ' + maxDepth, line);
      var i = index;
      function skipWs() {
        while (i < s.length && /[ \t\n]/.test(s.charAt(i))) i++;
        // flow 中的註解：空白後的 # 到行尾
        if (s.charAt(i) === '#') {
          while (i < s.length && s.charAt(i) !== '\n') i++;
          skipWs();
        }
      }
      skipWs();
      if (i >= s.length) error('YAML 預期一個值卻已結束', line);

      // 錨點 / 標籤前綴
      var prefixText = s.slice(i);
      var prefixMatch = prefixText.match(/^(&[^\s\[\]{},]+|!{1,2}[^\s\[\]{},]*)\s+/);
      if (prefixMatch) {
        var extracted = extractAnchorTag(prefixMatch[0].trim() + ' x', line);
        // 容器錨點先註冊，子內容才能以別名指回自己（循環參照）。
        var innerTarget = null;
        var lookahead = prefixText.slice(prefixMatch[0].length).charAt(0);
        if (extracted.anchor && lookahead === '[') innerTarget = [];
        if (extracted.anchor && lookahead === '{') innerTarget = {};
        if (innerTarget) registerAnchor(extracted.anchor, innerTarget);
        var inner = parseFlowValue(s, i + prefixMatch[0].length, line, depth,
          innerTarget);
        var tagged = applyTag(extracted.tag, inner.value, null, line);
        registerAnchor(extracted.anchor, tagged);
        return { value: tagged, end: inner.end };
      }

      var ch = s.charAt(i);
      if (ch === '*') {
        var aliasMatch = s.slice(i).match(/^\*([^\s\[\]{},]+)/);
        if (!aliasMatch) error('YAML 別名格式錯誤', line);
        return {
          value: lookupAlias(aliasMatch[1], line),
          end: i + aliasMatch[0].length
        };
      }
      if (ch === '[') {
        i++;
        var arr = Array.isArray(target) ? target : [];
        skipWs();
        if (s.charAt(i) === ']') return { value: arr, end: i + 1 };
        while (true) {
          var item = parseFlowValue(s, i, line, depth + 1);
          i = item.end;
          skipWs();
          // flow sequence 內的單對 mapping：[key: value]
          if (s.charAt(i) === ':' &&
              (i + 1 >= s.length || /[\s,\]]/.test(s.charAt(i + 1)))) {
            i++;
            skipWs();
            var pairValue = null;
            if (s.charAt(i) !== ',' && s.charAt(i) !== ']') {
              var pv = parseFlowValue(s, i, line, depth + 1);
              pairValue = pv.value;
              i = pv.end;
            }
            var pairObj = {};
            setKey(pairObj, String(item.value), pairValue);
            arr.push(pairObj);
          } else {
            arr.push(item.value);
          }
          skipWs();
          if (s.charAt(i) === ',') {
            i++;
            skipWs();
            if (s.charAt(i) === ']') return { value: arr, end: i + 1 };
          } else if (s.charAt(i) === ']') {
            return { value: arr, end: i + 1 };
          } else {
            error('YAML flow sequence 中預期 , 或 ]', line);
          }
        }
      }
      if (ch === '{') {
        i++;
        var obj = isPlainObject(target) ? target : {};
        skipWs();
        if (s.charAt(i) === '}') return { value: obj, end: i + 1 };
        while (true) {
          skipWs();
          var keyPart;
          if (s.charAt(i) === '?') {
            i++;
            keyPart = parseFlowValue(s, i, line, depth + 1);
          } else {
            keyPart = parseFlowValue(s, i, line, depth + 1);
          }
          i = keyPart.end;
          skipWs();
          var mapValue = null;
          if (s.charAt(i) === ':') {
            i++;
            skipWs();
            if (s.charAt(i) !== ',' && s.charAt(i) !== '}') {
              var mv = parseFlowValue(s, i, line, depth + 1);
              mapValue = mv.value;
              i = mv.end;
            }
          }
          var mapKey = String(keyPart.value);
          if (mapKey === '<<' && mapValue !== null && typeof mapValue === 'object') {
            var sources = Array.isArray(mapValue) ? mapValue : [mapValue];
            sources.forEach(function (source) {
              if (isPlainObject(source)) {
                Object.keys(source).forEach(function (k) {
                  if (!hasOwn(obj, k)) setKey(obj, k, source[k]);
                });
              }
            });
          } else {
            if (hasOwn(obj, mapKey) && o.duplicateKeys === 'error') {
              error('YAML flow mapping 出現重複鍵 ' + mapKey, line);
            }
            setKey(obj, mapKey, mapValue);
          }
          skipWs();
          if (s.charAt(i) === ',') {
            i++;
            skipWs();
            if (s.charAt(i) === '}') return { value: obj, end: i + 1 };
          } else if (s.charAt(i) === '}') {
            return { value: obj, end: i + 1 };
          } else {
            error('YAML flow mapping 中預期 , 或 }', line);
          }
        }
      }
      if (ch === '"' || ch === "'") {
        var scanned = scanQuoted(s, i);
        if (!scanned) error('YAML 引號字串未結束', line);
        var body = s.slice(i + 1, scanned.end - 1);
        var strValue = ch === "'"
          ? body.replace(/''/g, "'").replace(/\n[ ]*/g, function (m) {
              var nls = m.split('\n').length - 1;
              return nls <= 1 ? ' ' : repeatStr('\n', nls - 1);
            })
          : decodeDoubleQuoted(body, line);
        return { value: strValue, end: scanned.end };
      }
      // plain 純量（flow 情境）：到 , ] } 或「: 」或「 #」為止
      var start = i;
      while (i < s.length) {
        var c = s.charAt(i);
        if (c === ',' || c === ']' || c === '}' || c === '\n') break;
        if (c === ':' && (i + 1 >= s.length || /[\s,\]}]/.test(s.charAt(i + 1)))) break;
        if (c === '#' && i > start && s.charAt(i - 1) === ' ') break;
        i++;
      }
      var raw = s.slice(start, i).trim();
      if (raw === '') error('YAML 預期一個值', line);
      if (/^[-?:](\s|$)/.test(raw)) {
        error('YAML plain 純量不能以指示字元開頭：' + raw, line);
      }
      return { value: yamlResolveScalar(raw, o), end: i };
    }

    // 解析一行內的 inline 值；flow/引號未寫完時自動接後續行。
    function parseInline(rest, line) {
      var text = rest;
      var guard = 0;
      while (inlineIncomplete(text)) {
        if (pos >= lines.length || guard++ > 10000) {
          error('YAML flow 集合或引號字串未結束', line);
        }
        text += '\n' + lines[pos].raw;
        pos++;
      }
      var result = parseFlowValue(text, 0, line, 0);
      var tail = text.slice(result.end).trim();
      if (tail !== '' && tail.charAt(0) !== '#') {
        error('YAML 值之後有非預期內容：' + tail, line);
      }
      return result.value;
    }

    // plain 多行摺疊：收集縮排更深的後續行，單換行摺成空白。
    function collectPlainContinuation(firstText, parentIndent) {
      var parts = [firstText];
      var pendingBlanks = 0;
      while (pos < lines.length) {
        var line = lines[pos];
        if (line.blank) {
          // 先窺看空行之後是否還有更深縮排的行，否則空行不屬於純量
          var j = pos;
          while (j < lines.length && lines[j].blank) j++;
          if (j < lines.length && lines[j].indent > parentIndent &&
              !lines[j].commentOnly) {
            pendingBlanks = j - pos;
            pos = j;
            continue;
          }
          break;
        }
        if (line.commentOnly || line.indent <= parentIndent) break;
        if (isDocMarker(line)) break;
        var text = line.content;
        var commentAt = text.indexOf(' #');
        if (commentAt !== -1) text = text.slice(0, commentAt);
        if (/:\s/.test(text) || /:$/.test(text.trim())) {
          error('YAML plain 純量續行不可包含「: 」（縮排可能有誤）', line);
        }
        if (pendingBlanks > 0) {
          parts.push(repeatStr('\n', pendingBlanks));
          pendingBlanks = 0;
        } else {
          parts.push(' ');
        }
        parts.push(text.trim());
        pos++;
      }
      return parts.join('');
    }

    // 區塊純量 | / >，含 chomping（- 剝除、+ 保留、預設 clip）與縮排指示數字。
    function parseBlockScalar(header, parentIndent, line) {
      var style = header.charAt(0);
      var modifiers = header.slice(1).trim();
      var chomping = 'clip';
      var explicitIndent = null;
      for (var m = 0; m < modifiers.length; m++) {
        var mc = modifiers.charAt(m);
        if (mc === '-') chomping = 'strip';
        else if (mc === '+') chomping = 'keep';
        else if (mc >= '1' && mc <= '9') explicitIndent = parentIndent + Number(mc);
        else if (mc === ' ') { /* 允許 */ }
        else if (mc === '#') break;
        else error('YAML 區塊純量指示符不合法：' + header, line);
      }
      // 決定內容縮排：第一個非空行的縮排（必須深於 parentIndent）
      var contentIndent = explicitIndent;
      var collected = [];
      var i = pos;
      while (i < lines.length) {
        var raw = lines[i].raw;
        var isBlank = raw.trim() === '';
        if (!isBlank) {
          var indent = 0;
          while (indent < raw.length && raw.charAt(indent) === ' ') indent++;
          if (contentIndent === null) {
            if (indent <= parentIndent) break;
            contentIndent = indent;
          }
          if (indent < contentIndent) break;
          collected.push(raw.slice(contentIndent));
        } else {
          collected.push('');
        }
        i++;
      }
      // 尾端空行：先剝掉，之後依 chomping 決定補回幾個換行
      var trailingBlanks = 0;
      while (collected.length > 0 && collected[collected.length - 1] === '') {
        collected.pop();
        trailingBlanks++;
      }
      pos = i - trailingBlanks;
      // 注意：被剝掉的尾端空行不消費，留給外層結構判斷（空行本就被跳過）
      if (contentIndent === null) {
        // 完全沒有內容
        return chomping === 'keep' ? repeatStr('\n', trailingBlanks) : '';
      }
      var body;
      if (style === '|') {
        body = collected.join('\n');
      } else {
        // folded：同縮排的單換行摺成空白；n 個空行變成 n 個換行；
        // 更深縮排的行前後保留換行。
        var out = '';
        var pendingBlanks = 0;
        var started = false;
        for (var k = 0; k < collected.length; k++) {
          var curLine = collected[k];
          if (curLine === '') { pendingBlanks++; continue; }
          if (!started) {
            out += repeatStr('\n', pendingBlanks) + curLine;
            started = true;
          } else if (pendingBlanks > 0) {
            out += repeatStr('\n', pendingBlanks) + curLine;
          } else if (curLine.charAt(0) === ' ' ||
                     collected[k - 1].charAt(0) === ' ') {
            out += '\n' + curLine;
          } else {
            out += ' ' + curLine;
          }
          pendingBlanks = 0;
        }
        body = out;
      }
      if (chomping === 'strip') return body;
      if (chomping === 'keep') {
        return body + '\n' + repeatStr('\n', trailingBlanks);
      }
      return body === '' ? '' : body + '\n';
    }

    function isBlockScalarHeader(rest) {
      return /^[|>][+-]?[1-9]?\s*(#.*)?$/.test(rest) ||
             /^[|>][1-9][+-]?\s*(#.*)?$/.test(rest);
    }

    // mapping 值：rest 為冒號後的文字（可能為空）。
    function parseMappingValue(rest, keyIndent, line, depth) {
      var extracted = extractAnchorTag(rest, line);
      var remainder = extracted.rest;
      var value;
      if (remainder === '' || remainder.charAt(0) === '#') {
        var next = peek();
        if (!next || isDocMarker(next)) {
          value = null;
        } else if (next.indent > keyIndent) {
          value = parseAnchoredNested(extracted.anchor, next.indent, depth + 1);
        } else if (next.indent === keyIndent && isSeqLine(next)) {
          // YAML 允許 sequence 與所屬鍵同縮排
          var seqTarget = extracted.anchor ? [] : null;
          if (seqTarget) registerAnchor(extracted.anchor, seqTarget);
          value = parseSequence(keyIndent, depth + 1, seqTarget);
        } else {
          value = null;
        }
        value = applyTag(extracted.tag, value, null, line);
        return registerAnchor(extracted.anchor, value);
      }
      if (isBlockScalarHeader(remainder)) {
        value = parseBlockScalar(remainder, keyIndent, line);
        value = applyTag(extracted.tag, value, value, line);
        return registerAnchor(extracted.anchor, value);
      }
      // plain 純量可多行摺疊；flow/引號/別名走 inline 解析
      var first = remainder.charAt(0);
      if (first !== '[' && first !== '{' && first !== '"' && first !== "'" &&
          first !== '*' && !extracted.tag) {
        var plainText = remainder;
        var commentAt = plainText.indexOf(' #');
        if (commentAt !== -1) plainText = plainText.slice(0, commentAt);
        plainText = collectPlainContinuation(plainText.trim(), keyIndent);
        value = yamlResolveScalar(plainText, o);
        return registerAnchor(extracted.anchor, value);
      }
      value = parseInline(remainder, line);
      value = applyTag(extracted.tag, value,
        typeof value === 'string' ? value : remainder, line);
      return registerAnchor(extracted.anchor, value);
    }

    function parseMapping(indent, depth, target) {
      if (depth > maxDepth) error('YAML 巢狀深度超過上限 ' + maxDepth);
      var obj = isPlainObject(target) ? target : {};
      var explicitKeys = {};
      var merges = [];
      while (true) {
        var line = peek();
        if (!line || isDocMarker(line)) break;
        if (line.indent < indent) break;
        if (line.indent > indent) {
          error('YAML 縮排不一致：預期 ' + indent + ' 格，卻看到 ' +
                line.indent + ' 格', line);
        }
        if (isSeqLine(line)) break;
        var content = line.content;

        // 明確鍵：? key 換行後 : value（同縮排）
        if (content === '?' || content.indexOf('? ') === 0) {
          consume();
          var keyRest = content.slice(1).trim();
          var explicitKey = keyRest === ''
            ? parseBlock(indent + 1, depth + 1)
            : parseInline(keyRest, line);
          var colonLine = peek();
          if (!colonLine || colonLine.indent !== indent ||
              !(colonLine.content === ':' ||
                colonLine.content.indexOf(': ') === 0)) {
            error('YAML 明確鍵之後預期同縮排的 : 行', line);
          }
          consume();
          var explicitValue = parseMappingValue(
            colonLine.content.slice(1).trim(), indent, colonLine, depth);
          var ek = String(explicitKey);
          explicitKeys[ek] = true;
          setKey(obj, ek, explicitValue);
          continue;
        }

        var found = findMappingKey(content);
        if (!found) {
          error('YAML mapping 中預期「鍵: 值」，卻看到：' + content, line);
        }
        consume();
        var keyValue = parseInline(found.keyText, line);
        var key = String(keyValue);
        var value = parseMappingValue(found.rest, indent, line, depth);

        if (key === '<<') {
          var sources = Array.isArray(value) ? value : [value];
          for (var s = 0; s < sources.length; s++) {
            if (!isPlainObject(sources[s])) {
              error('YAML 合併鍵 << 的值必須是 mapping 或其清單', line);
            }
            merges.push(sources[s]);
          }
          continue;
        }
        if (hasOwn(explicitKeys, key)) {
          if (o.duplicateKeys === 'error') {
            error('YAML mapping 出現重複鍵 ' + key, line);
          }
          if (o.duplicateKeys === 'keep-first') continue;
        }
        explicitKeys[key] = true;
        setKey(obj, key, value);
      }
      // 合併鍵：明確鍵優先；清單中靠前的來源優先於靠後的。
      for (var mIdx = 0; mIdx < merges.length; mIdx++) {
        var mergeKeys = Object.keys(merges[mIdx]);
        for (var k = 0; k < mergeKeys.length; k++) {
          if (!hasOwn(obj, mergeKeys[k])) {
            setKey(obj, mergeKeys[k], merges[mIdx][mergeKeys[k]]);
          }
        }
      }
      return obj;
    }

    function parseSequence(indent, depth, target) {
      if (depth > maxDepth) error('YAML 巢狀深度超過上限 ' + maxDepth);
      var arr = Array.isArray(target) ? target : [];
      while (true) {
        var line = peek();
        if (!line || isDocMarker(line)) break;
        if (line.indent !== indent || !isSeqLine(line)) break;
        consume();
        var afterDash = line.content.slice(1);
        var spaces = 0;
        while (afterDash.charAt(spaces) === ' ') spaces++;
        var rest = afterDash.slice(spaces);
        if (rest === '' || rest.charAt(0) === '#') {
          var next = peek();
          if (next && next.indent > indent && !isDocMarker(next)) {
            arr.push(parseBlock(next.indent, depth + 1));
          } else {
            arr.push(null);
          }
          continue;
        }
        // 把「- 」後的內容當成一行虛擬行插回，讓 mapping/sequence/scalar
        // 的既有邏輯直接處理（後續對齊行以 itemIndent 為準）。
        var itemIndent = indent + 1 + spaces;
        lines.splice(pos, 0, {
          raw: repeatStr(' ', itemIndent) + rest,
          indent: itemIndent,
          content: rest,
          lineNo: line.lineNo,
          blank: false,
          commentOnly: false,
          tabIndent: false
        });
        arr.push(parseBlock(itemIndent, depth + 1));
      }
      return arr;
    }

    function parseScalarBlock(indent, depth) {
      var line = consume();
      var extracted = extractAnchorTag(line.content, line);
      var remainder = extracted.rest;
      if (remainder === '' || remainder.charAt(0) === '#') {
        var next = peek();
        var nested = null;
        if (next && next.indent >= indent && !isDocMarker(next) &&
            !(next.indent === indent && !extracted.anchor && !extracted.tag)) {
          nested = parseAnchoredNested(extracted.anchor, next.indent, depth + 1);
        } else if (next && next.indent > indent) {
          nested = parseAnchoredNested(extracted.anchor, next.indent, depth + 1);
        }
        nested = applyTag(extracted.tag, nested, null, line);
        return registerAnchor(extracted.anchor, nested);
      }
      if (isBlockScalarHeader(remainder)) {
        // 指示符所在行縮排為 indent，內容可與之同縮排（如 "- |" 的虛擬行）
        var blockValue = parseBlockScalar(remainder, indent - 1, line);
        blockValue = applyTag(extracted.tag, blockValue, blockValue, line);
        return registerAnchor(extracted.anchor, blockValue);
      }
      var first = remainder.charAt(0);
      if (first !== '[' && first !== '{' && first !== '"' && first !== "'" &&
          first !== '*' && !extracted.tag) {
        var plainText = remainder;
        var commentAt = plainText.indexOf(' #');
        if (commentAt !== -1) plainText = plainText.slice(0, commentAt);
        plainText = collectPlainContinuation(plainText.trim(), indent - 1);
        var resolved = yamlResolveScalar(plainText, o);
        return registerAnchor(extracted.anchor, resolved);
      }
      var value = parseInline(remainder, line);
      value = applyTag(extracted.tag, value,
        typeof value === 'string' ? value : remainder, line);
      return registerAnchor(extracted.anchor, value);
    }

    function parseBlock(minIndent, depth, target) {
      var line = peek();
      if (!line || isDocMarker(line)) return null;
      if (line.indent < minIndent) return null;
      if (isSeqLine(line)) return parseSequence(line.indent, depth, target);
      if (findMappingKey(line.content) ||
          line.content === '?' || line.content.indexOf('? ') === 0) {
        return parseMapping(line.indent, depth, target);
      }
      return parseScalarBlock(line.indent, depth);
    }

    // 帶錨點的巢狀區塊：先建立容器並註冊錨點，再填內容，
    // 這樣子內容中的別名可以指回容器本身。
    function parseAnchoredNested(anchor, minIndent, depth) {
      var line = peek();
      var target = null;
      if (anchor && line && !isDocMarker(line)) {
        if (isSeqLine(line)) target = [];
        else if (findMappingKey(line.content)) target = {};
        if (target) registerAnchor(anchor, target);
      }
      var value = parseBlock(minIndent, depth, target);
      if (anchor && value !== target) registerAnchor(anchor, value);
      return value;
    }

    // 文件層：處理 % 指令、--- / ... 分隔、多文件。
    var documents = [];
    while (true) {
      var line = peek();
      if (!line) break;
      if (line.content.charAt(0) === '%' && line.indent === 0) {
        consume(); // %YAML / %TAG 指令：接受但忽略
        continue;
      }
      if (line.content === '...' || line.content.indexOf('... ') === 0) {
        consume();
        continue;
      }
      anchors = {};
      if (line.content === '---' || line.content.indexOf('--- ') === 0) {
        consume();
        var afterMarker = line.content.slice(3).trim();
        if (afterMarker === '') {
          var nextLine = peek();
          if (!nextLine || isDocMarker(nextLine)) {
            documents.push(null);
            continue;
          }
          documents.push(parseBlock(nextLine.indent, 0));
          continue;
        }
        // --- 後直接接內容：當成虛擬行處理
        lines.splice(pos, 0, {
          raw: afterMarker, indent: 0, content: afterMarker,
          lineNo: line.lineNo, blank: false, commentOnly: false,
          tabIndent: false
        });
        documents.push(parseBlock(0, 0));
        continue;
      }
      documents.push(parseBlock(line.indent, 0));
      // 文件結束後若還有同層內容，代表結構錯誤（除非是文件分隔）
      var leftover = peek();
      if (leftover && !isDocMarker(leftover) &&
          leftover.content.charAt(0) !== '%') {
        error('YAML 文件內容之後有無法解析的行：' + leftover.content, leftover);
      }
    }
    return documents;
  }

  // 字串是否需要加引號才能安全輸出為 plain 純量。
  function yamlNeedsQuote(s) {
    if (s === '') return true;
    if (s !== s.trim()) return true;
    if (hasOwn(YAML_NULL, s) || hasOwn(YAML_BOOL, s) ||
        hasOwn(YAML_BOOL_11, s)) return true;
    if (YAML_INT_RE.test(s) || /^[+-]?0[xo]/.test(s)) return true;
    if (YAML_FLOAT_RE.test(s) && (s.indexOf('.') !== -1 || /[eE]/.test(s))) {
      return true;
    }
    if (/^[+-]?(\.inf|\.nan)$/i.test(s)) return true;
    if (ISO_DATE_RE.test(s)) return true; // 避免被讀回時誤認時間戳
    if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(s)) return true;
    if (/:\s/.test(s) || /:$/.test(s) || /\s#/.test(s)) return true;
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s)) return true;
    return false;
  }

  function yamlQuoteDouble(s) {
    var out = '"';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      var code = s.charCodeAt(i);
      switch (ch) {
        case '"': out += '\\"'; break;
        case '\\': out += '\\\\'; break;
        case '\n': out += '\\n'; break;
        case '\r': out += '\\r'; break;
        case '\t': out += '\\t'; break;
        case '\0': out += '\\0'; break;
        case '\b': out += '\\b'; break;
        case '\f': out += '\\f'; break;
        case '\v': out += '\\v'; break;
        default:
          if (code < 0x20 || code === 0x7f) {
            out += '\\x' + ('00' + code.toString(16)).slice(-2);
          } else {
            out += ch;
          }
      }
    }
    return out + '"';
  }

  // 純量 → inline 文字（不含區塊純量；多行字串由呼叫端決定用 |）。
  function yamlScalarInline(value) {
    if (value === null || value === undefined) return 'null';
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (typeof value === 'number') {
      if (isNaN(value)) return '.nan';
      if (value === Infinity) return '.inf';
      if (value === -Infinity) return '-.inf';
      return String(value);
    }
    if (typeof value === 'bigint') return String(value);
    if (value instanceof Date) return value.toISOString();
    var s = String(value);
    if (s.indexOf('\n') !== -1) return yamlQuoteDouble(s);
    return yamlNeedsQuote(s) ? yamlQuoteDouble(s) : s;
  }

  function yamlCanBlockScalar(s) {
    if (s.indexOf('\n') === -1) return false;
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\t]/.test(s)) return false;
    var lines = s.split('\n');
    for (var i = 0; i < lines.length; i++) {
      if (/ $/.test(lines[i])) return false; // 行尾空白在區塊純量中易遺失
    }
    return true;
  }

  /*
   * yaml.stringify(value, opts)
   * opts.indent: 每層縮排空格數（預設 2）
   * opts.sortKeys: true 或比較函式
   * opts.documentStart: true 時加上 --- 開頭
   * 重複參照（共用物件/循環）自動以錨點 &aN / 別名 *aN 表示。
   */
  function yamlStringify(value, opts) {
    var o = opts || {};
    var indentWidth = o.indent == null ? 2 : Math.max(1, o.indent);
    var sortCmp = null;
    if (o.sortKeys === true) {
      sortCmp = function (a, b) { return a < b ? -1 : (a > b ? 1 : 0); };
    } else if (typeof o.sortKeys === 'function') {
      sortCmp = o.sortKeys;
    }

    // 第一趟：統計物件參照次數，決定哪些需要錨點。
    var refCounts = new Map();
    (function countRefs(v, seen) {
      if (v === null || typeof v !== 'object' || v instanceof Date) return;
      refCounts.set(v, (refCounts.get(v) || 0) + 1);
      if (seen.has(v)) return;
      seen.add(v);
      var children = Array.isArray(v) ? v : Object.keys(v).map(function (k) {
        return v[k];
      });
      children.forEach(function (child) { countRefs(child, seen); });
    })(value, new Set());

    var anchorNames = new Map();
    var emittedAnchors = new Set();
    var anchorCounter = 0;
    function anchorFor(v) {
      if (!anchorNames.has(v)) {
        anchorCounter++;
        anchorNames.set(v, 'a' + anchorCounter);
      }
      return anchorNames.get(v);
    }
    function needsAnchor(v) {
      return v !== null && typeof v === 'object' && !(v instanceof Date) &&
        (refCounts.get(v) || 0) > 1;
    }

    function pad(level) { return repeatStr(' ', level * indentWidth); }

    function isContainer(v) {
      return v !== null && typeof v === 'object' && !(v instanceof Date) &&
        (Array.isArray(v) ? v.length > 0 : Object.keys(v).length > 0);
    }

    // 產生 value 在 level 層的完整行陣列（每行含縮排）。
    function emitBlock(v, level) {
      if (needsAnchor(v) && emittedAnchors.has(v)) {
        return [pad(level) + '*' + anchorFor(v)];
      }
      var anchorPrefix = '';
      if (needsAnchor(v)) {
        emittedAnchors.add(v);
        anchorPrefix = '&' + anchorFor(v) + ' ';
      }
      if (!isContainer(v)) {
        if (Array.isArray(v)) return [pad(level) + anchorPrefix + '[]'];
        if (isPlainObject(v)) return [pad(level) + anchorPrefix + '{}'];
        if (typeof v === 'string' && yamlCanBlockScalar(v)) {
          return emitBlockScalarLines(v, level, anchorPrefix);
        }
        return [pad(level) + anchorPrefix + yamlScalarInline(v)];
      }
      var lines = [];
      if (anchorPrefix) lines.push(pad(level) + anchorPrefix.trim());
      if (Array.isArray(v)) {
        v.forEach(function (item) {
          lines = lines.concat(emitSeqItem(item, level));
        });
      } else {
        var keys = Object.keys(v).filter(function (k) {
          return v[k] !== undefined &&
            typeof v[k] !== 'function' && typeof v[k] !== 'symbol';
        });
        if (sortCmp) keys.sort(sortCmp);
        keys.forEach(function (key) {
          lines = lines.concat(emitMapEntry(key, v[key], level));
        });
      }
      return lines;
    }

    function emitBlockScalarLines(s, level, prefix) {
      var chomping = s.charAt(s.length - 1) === '\n' ? '' : '-';
      var body = chomping === '-' ? s : s.slice(0, -1);
      var lines = [pad(level) + (prefix || '') + '|' + chomping];
      body.split('\n').forEach(function (line) {
        lines.push(line === '' ? '' : pad(level + 1) + line);
      });
      return lines;
    }

    function emitMapEntry(key, v, level) {
      var keyText = yamlScalarInline(
        typeof key === 'string' && key.indexOf('\n') === -1 ? key : String(key));
      var head = pad(level) + keyText + ':';
      if (needsAnchor(v) && emittedAnchors.has(v)) {
        return [head + ' *' + anchorFor(v)];
      }
      if (!isContainer(v)) {
        if (typeof v === 'string' && yamlCanBlockScalar(v)) {
          var scalarLines = emitBlockScalarLines(v, level, '');
          scalarLines[0] = head + ' ' + scalarLines[0].trim();
          return scalarLines;
        }
        if (Array.isArray(v)) return [head + ' []'];
        if (isPlainObject(v)) return [head + ' {}'];
        return [head + ' ' + yamlScalarInline(v)];
      }
      if (needsAnchor(v)) {
        emittedAnchors.add(v);
        return [head + ' &' + anchorFor(v)].concat(emitBlockBody(v, level + 1));
      }
      return [head].concat(emitBlockBody(v, level + 1));
    }

    // 容器本體（不含錨點行），供 map/seq 共用。
    function emitBlockBody(v, level) {
      var lines = [];
      if (Array.isArray(v)) {
        v.forEach(function (item) {
          lines = lines.concat(emitSeqItem(item, level));
        });
      } else {
        var keys = Object.keys(v).filter(function (k) {
          return v[k] !== undefined &&
            typeof v[k] !== 'function' && typeof v[k] !== 'symbol';
        });
        if (sortCmp) keys.sort(sortCmp);
        keys.forEach(function (key) {
          lines = lines.concat(emitMapEntry(key, v[key], level));
        });
      }
      return lines;
    }

    function emitSeqItem(item, level) {
      var dash = pad(level) + '-';
      if (needsAnchor(item) && emittedAnchors.has(item)) {
        return [dash + ' *' + anchorFor(item)];
      }
      if (!isContainer(item)) {
        if (typeof item === 'string' && yamlCanBlockScalar(item)) {
          var scalarLines = emitBlockScalarLines(item, level, '');
          scalarLines[0] = dash + ' ' + scalarLines[0].trim();
          return scalarLines;
        }
        if (Array.isArray(item)) return [dash + ' []'];
        if (isPlainObject(item)) return [dash + ' {}'];
        var rendered = (item === undefined ||
          typeof item === 'function' || typeof item === 'symbol')
          ? 'null' : yamlScalarInline(item);
        return [dash + ' ' + rendered];
      }
      if (needsAnchor(item)) {
        emittedAnchors.add(item);
        return [dash + ' &' + anchorFor(item)]
          .concat(emitBlockBody(item, level + 1));
      }
      if (indentWidth === 2) {
        // 緊湊式：- key: value，後續行對齊 itemIndent
        var sub = emitBlockBody(item, level + 1);
        sub[0] = dash + ' ' + sub[0].slice(pad(level + 1).length);
        return sub;
      }
      return [dash].concat(emitBlockBody(item, level + 1));
    }

    var outLines = emitBlock(value, 0);
    var result = outLines.join('\n') + '\n';
    if (o.documentStart) result = '---\n' + result;
    return result;
  }

  var yamlApi = {
    parse: yamlParse,
    parseAll: yamlParseAll,
    stringify: yamlStringify
  };

  // ------------------------------------------------------------------
  // INI
  // [section]、key=value 或 key:value、; 與 # 註解、引號值、
  // 縮排續行、重複鍵轉陣列、點號區段巢狀（opts.nested）。
  // ------------------------------------------------------------------

  /*
   * ini.parse(text, opts)
   * opts.inferTypes: 推斷 number/boolean/null（同 CSV）
   * opts.nested: [a.b.c] 展開成巢狀物件；鍵中的點號同理
   * opts.duplicateKeys: 'array'（預設）| 'overwrite' | 'error'
   * opts.keyOnlyValue: 無 = 的鍵的值（預設 true）
   * opts.commentChars: 預設 [';', '#']
   */
  function iniParse(text, opts) {
    var o = opts || {};
    var src = text == null ? '' : String(text);
    if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
    var commentChars = o.commentChars || [';', '#'];
    var infer = o.inferTypes
      ? (o.inferTypes === true ? {} : o.inferTypes)
      : null;
    var root = {};
    var current = root;
    var rawLines = src.split(/\r\n|\r|\n/);
    var lastKey = null;
    var lastTarget = null;

    function assign(target, key, value, lineNo) {
      if (o.nested && key.indexOf('.') !== -1) {
        var parts = key.split('.');
        var node = target;
        for (var i = 0; i < parts.length - 1; i++) {
          if (!isPlainObject(node[parts[i]])) setKey(node, parts[i], {});
          node = node[parts[i]];
        }
        assign(node, parts[parts.length - 1], value, lineNo);
        return;
      }
      if (hasOwn(target, key)) {
        var mode = o.duplicateKeys || 'array';
        if (mode === 'error') {
          throw makeError('ini', 'INI 出現重複鍵 ' + key, lineNo, 1);
        }
        if (mode === 'overwrite') {
          setKey(target, key, value);
        } else if (Array.isArray(target[key])) {
          target[key].push(value);
        } else {
          setKey(target, key, [target[key], value]);
        }
      } else {
        setKey(target, key, value);
      }
    }

    function sectionTarget(name) {
      if (!o.nested) {
        if (!isPlainObject(root[name])) setKey(root, name, {});
        return root[name];
      }
      var parts = name.split('.');
      var node = root;
      for (var i = 0; i < parts.length; i++) {
        if (!isPlainObject(node[parts[i]])) setKey(node, parts[i], {});
        node = node[parts[i]];
      }
      return node;
    }

    // 值文字處理：引號、跳脫、行尾註解。
    function parseIniValue(raw, lineNo) {
      var s = raw.trim();
      if (s.length >= 2 &&
          ((s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') ||
           (s.charAt(0) === "'" && s.charAt(s.length - 1) === "'"))) {
        var quote = s.charAt(0);
        var body = s.slice(1, -1);
        if (quote === '"') {
          body = body.replace(/\\(.)/g, function (m, esc) {
            switch (esc) {
              case 'n': return '\n';
              case 'r': return '\r';
              case 't': return '\t';
              case '\\': return '\\';
              case '"': return '"';
              case '0': return '\0';
              default: return esc;
            }
          });
        }
        return infer ? inferValue(body, infer) : body;
      }
      // 未加引號：空白後的註解字元起為註解
      for (var i = 1; i < s.length; i++) {
        if (commentChars.indexOf(s.charAt(i)) !== -1 &&
            /\s/.test(s.charAt(i - 1))) {
          s = s.slice(0, i).trim();
          break;
        }
      }
      return infer ? inferValue(s, infer) : s;
    }

    for (var idx = 0; idx < rawLines.length; idx++) {
      var rawLine = rawLines[idx];
      var lineNo = idx + 1;
      var trimmed = rawLine.trim();
      if (trimmed === '') { lastKey = null; continue; }
      if (commentChars.indexOf(trimmed.charAt(0)) !== -1) continue;

      // 縮排續行：接在上一個值後面（以換行連接）
      if (/^[ \t]/.test(rawLine) && lastKey !== null &&
          trimmed.charAt(0) !== '[') {
        var existing = lastTarget[lastKey];
        var addition = parseIniValue(trimmed, lineNo);
        if (Array.isArray(existing)) {
          existing[existing.length - 1] =
            String(existing[existing.length - 1]) + '\n' + String(addition);
        } else {
          setKey(lastTarget, lastKey, String(existing) + '\n' + String(addition));
        }
        continue;
      }

      if (trimmed.charAt(0) === '[') {
        var closeAt = trimmed.indexOf(']');
        if (closeAt === -1) {
          throw makeError('ini', 'INI 區段標題缺少 ]', lineNo, 1);
        }
        var sectionName = trimmed.slice(1, closeAt).trim();
        if (sectionName === '') {
          throw makeError('ini', 'INI 區段名稱不可為空', lineNo, 1);
        }
        var tail = trimmed.slice(closeAt + 1).trim();
        if (tail !== '' && commentChars.indexOf(tail.charAt(0)) === -1) {
          throw makeError('ini', 'INI 區段標題之後有非預期內容：' + tail, lineNo, closeAt + 2);
        }
        current = sectionTarget(sectionName);
        lastKey = null;
        continue;
      }

      // key=value 或 key:value（取先出現的分隔符）
      var eqAt = trimmed.indexOf('=');
      var colonAt = trimmed.indexOf(':');
      var sepAt = -1;
      if (eqAt !== -1 && colonAt !== -1) sepAt = Math.min(eqAt, colonAt);
      else sepAt = Math.max(eqAt, colonAt);
      if (sepAt === -1) {
        var onlyKey = trimmed;
        assign(current, onlyKey,
          o.keyOnlyValue === undefined ? true : o.keyOnlyValue, lineNo);
        lastKey = o.nested ? onlyKey.split('.').pop() : onlyKey;
        lastTarget = current;
        continue;
      }
      var key = trimmed.slice(0, sepAt).trim();
      if (key === '') {
        throw makeError('ini', 'INI 鍵不可為空', lineNo, 1);
      }
      var value = parseIniValue(trimmed.slice(sepAt + 1), lineNo);
      assign(current, key, value, lineNo);
      lastKey = o.nested ? key.split('.').pop() : key;
      lastTarget = current;
      if (o.nested && key.indexOf('.') !== -1) {
        // 續行要接到巢狀目標上
        var node = current;
        var parts = key.split('.');
        for (var p = 0; p < parts.length - 1; p++) node = node[parts[p]];
        lastTarget = node;
      }
    }
    return root;
  }

  function iniNeedsQuote(s) {
    if (s === '') return true;
    if (s !== s.trim()) return true;
    if (/[;#"'\n\r\t]/.test(s)) return true;
    return false;
  }

  function iniRenderValue(value) {
    if (value === null || value === undefined) return '';
    if (value instanceof Date) return value.toISOString();
    var s = String(value);
    if (!iniNeedsQuote(s)) return s;
    return '"' + s
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t') + '"';
  }

  /*
   * ini.stringify(obj, opts)
   * 頂層純量先輸出，物件變成 [section]，巢狀物件以點號區段展開，
   * 陣列輸出為重複鍵。opts.eol 預設 '\n'。
   */
  function iniStringify(obj, opts) {
    var o = opts || {};
    var eol = o.eol == null ? '\n' : o.eol;
    if (!isPlainObject(obj)) {
      throw makeError('ini', 'ini.stringify 需要物件輸入');
    }
    var lines = [];

    function emitEntries(target, prefix) {
      var keys = Object.keys(target);
      // 純量/陣列先，子區段後
      var scalarKeys = keys.filter(function (k) {
        return !isPlainObject(target[k]);
      });
      var sectionKeys = keys.filter(function (k) {
        return isPlainObject(target[k]);
      });
      scalarKeys.forEach(function (key) {
        var value = target[key];
        if (Array.isArray(value)) {
          value.forEach(function (item) {
            lines.push(key + '=' + iniRenderValue(item));
          });
        } else if (value === true && o.keyOnlyForTrue) {
          lines.push(key);
        } else {
          lines.push(key + '=' + iniRenderValue(value));
        }
      });
      sectionKeys.forEach(function (key) {
        var sectionName = prefix ? prefix + '.' + key : key;
        if (lines.length > 0 && lines[lines.length - 1] !== '') lines.push('');
        lines.push('[' + sectionName + ']');
        emitEntries(target[key], sectionName);
      });
    }

    emitEntries(obj, '');
    if (lines.length === 0) return '';
    return lines.join(eol) + eol;
  }

  var iniApi = { parse: iniParse, stringify: iniStringify };

  // ------------------------------------------------------------------
  // TOML-lite
  // 表格 [a.b]、表格陣列 [[items]]、點號鍵、四種字串、整數（進位/底線）、
  // 浮點、布林、日期時間（預設回傳字串，opts.parseDates 才轉 Date）、
  // 陣列、inline table、註解。重複定義會 throw。
  // ------------------------------------------------------------------

  var TOML_BARE_KEY_RE = /^[A-Za-z0-9_-]+$/;
  var TOML_DATETIME_RE =
    /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})?$/;
  var TOML_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  var TOML_TIME_RE = /^\d{2}:\d{2}:\d{2}(\.\d+)?$/;

  function tomlParse(text, opts) {
    var o = opts || {};
    var cur = new Cursor(text, 'toml');
    var root = {};
    var currentTable = root;
    var definedTables = {};   // 已明確定義的表格路徑（JSON 字串化）
    var arrayTables = {};     // 表格陣列路徑

    function pathId(path) { return JSON.stringify(path); }

    function skipInlineWs() {
      while (cur.peek() === ' ' || cur.peek() === '\t') cur.advance();
    }
    function skipCommentAndNewline() {
      skipInlineWs();
      if (cur.peek() === '#') {
        while (!cur.eof() && cur.peek() !== '\n') cur.advance();
      }
      if (cur.peek() === '\r') cur.advance();
      if (cur.peek() === '\n') { cur.advance(); return true; }
      return cur.eof();
    }
    function skipBlankLines() {
      while (true) {
        skipInlineWs();
        if (cur.peek() === '#') {
          while (!cur.eof() && cur.peek() !== '\n') cur.advance();
        }
        if (cur.peek() === '\r' || cur.peek() === '\n') {
          if (cur.peek() === '\r') cur.advance();
          if (cur.peek() === '\n') cur.advance();
        } else {
          break;
        }
      }
    }

    function parseBasicString() {
      var mark = cur.mark();
      cur.advance(); // "
      var out = '';
      while (true) {
        if (cur.eof() || cur.peek() === '\n') {
          cur.errorAt(mark, 'TOML 字串未結束');
        }
        var ch = cur.peek();
        if (ch === '"') { cur.advance(); return out; }
        if (ch === '\\') {
          out += parseEscape(mark);
        } else {
          out += ch;
          cur.advance();
        }
      }
    }

    function parseEscape(mark) {
      cur.advance(); // 反斜線
      var esc = cur.peek();
      cur.advance();
      switch (esc) {
        case 'b': return '\b';
        case 't': return '\t';
        case 'n': return '\n';
        case 'f': return '\f';
        case 'r': return '\r';
        case '"': return '"';
        case '\\': return '\\';
        case 'u': case 'U': {
          var len = esc === 'u' ? 4 : 8;
          var hex = cur.text.substr(cur.pos, len);
          if (!new RegExp('^[0-9a-fA-F]{' + len + '}$').test(hex)) {
            cur.errorAt(mark, 'TOML \\' + esc + ' 跳脫格式錯誤');
          }
          cur.advance(len);
          var code = parseInt(hex, 16);
          if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
            cur.errorAt(mark, 'TOML 字元跳脫超出合法範圍');
          }
          return String.fromCodePoint(code);
        }
        default:
          cur.errorAt(mark, 'TOML 字串中不合法的跳脫 \\' + esc);
      }
    }

    function parseLiteralString() {
      var mark = cur.mark();
      cur.advance(); // '
      var start = cur.pos;
      while (!cur.eof() && cur.peek() !== "'" && cur.peek() !== '\n') {
        cur.advance();
      }
      if (cur.peek() !== "'") cur.errorAt(mark, 'TOML literal 字串未結束');
      var out = cur.text.slice(start, cur.pos);
      cur.advance();
      return out;
    }

    function parseMultilineBasic() {
      var mark = cur.mark();
      cur.advance(3); // """
      if (cur.peek() === '\r') cur.advance();
      if (cur.peek() === '\n') cur.advance(); // 開頭換行被修剪
      var out = '';
      while (true) {
        if (cur.eof()) cur.errorAt(mark, 'TOML 多行字串未結束');
        if (cur.startsWith('"""')) {
          cur.advance(3);
          // 結尾可再多帶 1-2 個引號，屬於內容
          var extra = 0;
          while (cur.peek() === '"' && extra < 2) {
            out += '"';
            cur.advance();
            extra++;
          }
          return out;
        }
        var ch = cur.peek();
        if (ch === '\\') {
          // 行尾反斜線：修剪其後所有空白（含換行）直到下一個非空白字元
          var lookahead = cur.pos + 1;
          var probe = cur.text.charAt(lookahead);
          if (probe === '\n' || probe === '\r' || probe === ' ' || probe === '\t') {
            var j = lookahead;
            var sawNewline = false;
            while (j < cur.text.length && /[ \t\r\n]/.test(cur.text.charAt(j))) {
              if (cur.text.charAt(j) === '\n') sawNewline = true;
              j++;
            }
            if (sawNewline) {
              while (cur.pos < j) cur.advance();
              continue;
            }
          }
          out += parseEscape(mark);
        } else {
          out += ch;
          cur.advance();
        }
      }
    }

    function parseMultilineLiteral() {
      var mark = cur.mark();
      cur.advance(3); // '''
      if (cur.peek() === '\r') cur.advance();
      if (cur.peek() === '\n') cur.advance();
      var start = cur.pos;
      var end = cur.text.indexOf("'''", cur.pos);
      if (end === -1) cur.errorAt(mark, 'TOML 多行 literal 字串未結束');
      var out = cur.text.slice(start, end);
      while (cur.pos < end + 3) cur.advance();
      var extra = 0;
      while (cur.peek() === "'" && extra < 2) {
        out += "'";
        cur.advance();
        extra++;
      }
      return out;
    }

    function parseKeyPart() {
      skipInlineWs();
      var ch = cur.peek();
      if (ch === '"') return parseBasicString();
      if (ch === "'") return parseLiteralString();
      var start = cur.pos;
      while (!cur.eof() && /[A-Za-z0-9_-]/.test(cur.peek())) cur.advance();
      if (cur.pos === start) cur.error('TOML 預期一個鍵');
      return cur.text.slice(start, cur.pos);
    }

    function parseDottedKey() {
      var parts = [parseKeyPart()];
      while (true) {
        skipInlineWs();
        if (cur.peek() !== '.') break;
        cur.advance();
        parts.push(parseKeyPart());
      }
      return parts;
    }

    // 沿路徑走到父容器；中途遇到表格陣列時取最後一個元素。
    function walkToParent(path, create, mark) {
      var node = root;
      for (var i = 0; i < path.length - 1; i++) {
        var key = path[i];
        var child = node[key];
        if (child === undefined) {
          if (!create) return null;
          child = {};
          setKey(node, key, child);
        }
        if (Array.isArray(child)) {
          if (child.length === 0 || !isPlainObject(child[child.length - 1])) {
            cur.errorAt(mark, 'TOML 路徑 ' + path.join('.') + ' 穿過非表格值');
          }
          child = child[child.length - 1];
        }
        if (!isPlainObject(child)) {
          cur.errorAt(mark, 'TOML 路徑 ' + path.join('.') + ' 穿過非表格值');
        }
        node = child;
      }
      return node;
    }

    function defineTable(path, mark) {
      var parent = walkToParent(path, true, mark);
      var key = path[path.length - 1];
      var id = pathId(path);
      var existing = parent[key];
      if (existing === undefined) {
        var table = {};
        setKey(parent, key, table);
        definedTables[id] = true;
        return table;
      }
      if (Array.isArray(existing)) {
        cur.errorAt(mark, 'TOML 表格 ' + path.join('.') + ' 已定義為陣列');
      }
      if (!isPlainObject(existing)) {
        cur.errorAt(mark, 'TOML 表格 ' + path.join('.') + ' 與既有值衝突');
      }
      if (definedTables[id]) {
        cur.errorAt(mark, 'TOML 表格 ' + path.join('.') + ' 重複定義');
      }
      definedTables[id] = true;
      return existing;
    }

    function defineArrayTable(path, mark) {
      var parent = walkToParent(path, true, mark);
      var key = path[path.length - 1];
      var id = pathId(path);
      var existing = parent[key];
      if (existing === undefined) {
        existing = [];
        setKey(parent, key, existing);
        arrayTables[id] = true;
      }
      if (!Array.isArray(existing) || !arrayTables[id]) {
        cur.errorAt(mark,
          'TOML ' + path.join('.') + ' 不是表格陣列，無法以 [[ ]] 追加');
      }
      var table = {};
      existing.push(table);
      return table;
    }

    // 把值寫入 currentTable 的點號路徑；點號建立的中間表格視為已定義。
    function assignValue(basePath, dotted, value, mark) {
      var node = currentTable;
      for (var i = 0; i < dotted.length - 1; i++) {
        var key = dotted[i];
        var child = node[key];
        if (child === undefined) {
          child = {};
          setKey(node, key, child);
          definedTables[pathId(basePath.concat(dotted.slice(0, i + 1)))] = true;
        }
        if (!isPlainObject(child)) {
          cur.errorAt(mark, 'TOML 鍵 ' + dotted.join('.') + ' 穿過非表格值');
        }
        node = child;
      }
      var lastKey = dotted[dotted.length - 1];
      if (hasOwn(node, lastKey)) {
        cur.errorAt(mark, 'TOML 鍵 ' + dotted.join('.') + ' 重複定義');
      }
      setKey(node, lastKey, value);
    }

    function validateUnderscores(token, mark) {
      if (token.indexOf('_') === -1) return;
      if (/^_|_$|__/.test(token.replace(/^[+-]/, '')) ||
          /[._eE+-]_|_[._eE+-]/.test(token)) {
        cur.errorAt(mark, 'TOML 數字中的底線位置不合法：' + token);
      }
    }

    function classifyBareToken(token, mark) {
      if (token === 'true') return true;
      if (token === 'false') return false;
      if (TOML_DATETIME_RE.test(token) || TOML_DATE_RE.test(token) ||
          TOML_TIME_RE.test(token)) {
        var parts = token.split(/[Tt ]/);
        var datePart = parts[0];
        if (TOML_DATE_RE.test(datePart)) {
          var dp = datePart.split('-').map(Number);
          if (dp[1] < 1 || dp[1] > 12 || dp[2] < 1 || dp[2] > 31) {
            cur.errorAt(mark, 'TOML 日期不合法：' + token);
          }
        }
        var timePart = parts.length > 1 ? parts[1] : token;
        var tp = timePart.split(':').map(function (x) {
          return parseInt(x, 10);
        });
        if (tp.length >= 2 && (tp[0] > 23 || tp[1] > 59 ||
            (tp.length > 2 && tp[2] > 60))) {
          cur.errorAt(mark, 'TOML 時間不合法：' + token);
        }
        if (o.parseDates && !TOML_TIME_RE.test(token)) {
          var d = new Date(token.replace(' ', 'T'));
          if (!isNaN(d.getTime())) return d;
        }
        return token;
      }
      if (/^[+-]?(inf|nan)$/.test(token)) {
        if (token.indexOf('nan') !== -1) return NaN;
        return token.charAt(0) === '-' ? -Infinity : Infinity;
      }
      var m;
      if ((m = token.match(/^0x([0-9a-fA-F_]+)$/))) {
        validateUnderscores(m[1], mark);
        return parseInt(m[1].replace(/_/g, ''), 16);
      }
      if ((m = token.match(/^0o([0-7_]+)$/))) {
        validateUnderscores(m[1], mark);
        return parseInt(m[1].replace(/_/g, ''), 8);
      }
      if ((m = token.match(/^0b([01_]+)$/))) {
        validateUnderscores(m[1], mark);
        return parseInt(m[1].replace(/_/g, ''), 2);
      }
      if (/^[+-]?[0-9][0-9_]*$/.test(token)) {
        validateUnderscores(token, mark);
        return Number(token.replace(/_/g, ''));
      }
      if (/^[+-]?[0-9][0-9_]*(\.[0-9_]+)?([eE][+-]?[0-9][0-9_]*)?$/.test(token) &&
          (token.indexOf('.') !== -1 || /[eE]/.test(token))) {
        validateUnderscores(token, mark);
        return Number(token.replace(/_/g, ''));
      }
      cur.errorAt(mark, 'TOML 無法辨識的值：' + token);
    }

    function parseValue(depth) {
      if (depth > (o.maxDepth == null ? 256 : o.maxDepth)) {
        cur.error('TOML 巢狀深度超過上限');
      }
      skipInlineWs();
      var mark = cur.mark();
      var ch = cur.peek();
      if (ch === '"') {
        return cur.startsWith('"""') ? parseMultilineBasic() : parseBasicString();
      }
      if (ch === "'") {
        return cur.startsWith("'''") ? parseMultilineLiteral() : parseLiteralString();
      }
      if (ch === '[') {
        cur.advance();
        var arr = [];
        while (true) {
          skipBlankLines();
          if (cur.peek() === ']') { cur.advance(); return arr; }
          if (cur.eof()) cur.errorAt(mark, 'TOML 陣列未結束');
          arr.push(parseValue(depth + 1));
          skipBlankLines();
          if (cur.peek() === ',') { cur.advance(); continue; }
          if (cur.peek() === ']') { cur.advance(); return arr; }
          cur.error('TOML 陣列中預期 , 或 ]');
        }
      }
      if (ch === '{') {
        cur.advance();
        var obj = {};
        var savedTable = currentTable;
        currentTable = obj;
        try {
          skipInlineWs();
          if (cur.peek() === '}') { cur.advance(); return obj; }
          while (true) {
            var dotted = parseDottedKey();
            skipInlineWs();
            if (cur.peek() !== '=') cur.error('TOML inline table 中鍵之後預期 =');
            cur.advance();
            var inlineValue = parseValue(depth + 1);
            assignValue([], dotted, inlineValue, mark);
            skipInlineWs();
            if (cur.peek() === ',') {
              cur.advance();
              skipInlineWs();
              if (cur.peek() === '}') { cur.advance(); return obj; }
              continue;
            }
            if (cur.peek() === '}') { cur.advance(); return obj; }
            cur.error('TOML inline table 中預期 , 或 }');
          }
        } finally {
          currentTable = savedTable;
        }
      }
      // 裸值：讀到分隔符為止（日期與時間之間的空白另外處理）
      var start = cur.pos;
      while (!cur.eof() && !/[\s,\]}#]/.test(cur.peek())) cur.advance();
      var token = cur.text.slice(start, cur.pos);
      if (token === '') cur.errorAt(mark, 'TOML 預期一個值');
      if (TOML_DATE_RE.test(token) &&
          /^[Tt ]\d{2}:\d{2}/.test(cur.text.slice(cur.pos, cur.pos + 7))) {
        cur.advance(); // T 或空白
        var timeStart = cur.pos;
        while (!cur.eof() && !/[\s,\]}#]/.test(cur.peek())) cur.advance();
        token = token + 'T' + cur.text.slice(timeStart, cur.pos);
      }
      return classifyBareToken(token, mark);
    }

    var currentPath = [];
    while (true) {
      skipBlankLines();
      if (cur.eof()) break;
      var mark = cur.mark();
      if (cur.peek() === '[') {
        var isArray = cur.peek(1) === '[';
        cur.advance(isArray ? 2 : 1);
        var headerPath = parseDottedKey();
        skipInlineWs();
        if (isArray) {
          if (!cur.startsWith(']]')) cur.error('TOML 表格陣列標題預期 ]]');
          cur.advance(2);
          currentTable = defineArrayTable(headerPath, mark);
        } else {
          if (cur.peek() !== ']') cur.error('TOML 表格標題預期 ]');
          cur.advance();
          currentTable = defineTable(headerPath, mark);
        }
        currentPath = headerPath;
        if (!skipCommentAndNewline()) {
          cur.error('TOML 表格標題之後預期換行');
        }
      } else {
        var dotted = parseDottedKey();
        skipInlineWs();
        if (cur.peek() !== '=') cur.error('TOML 鍵之後預期 =');
        cur.advance();
        var value = parseValue(0);
        assignValue(currentPath, dotted, value, mark);
        if (!skipCommentAndNewline()) {
          cur.error('TOML 值之後有非預期內容');
        }
      }
    }
    return root;
  }

  function tomlRenderKey(key) {
    return TOML_BARE_KEY_RE.test(key) ? key : tomlQuoteString(key);
  }

  function tomlQuoteString(s) {
    var out = '"';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      var code = s.charCodeAt(i);
      switch (ch) {
        case '"': out += '\\"'; break;
        case '\\': out += '\\\\'; break;
        case '\b': out += '\\b'; break;
        case '\t': out += '\\t'; break;
        case '\n': out += '\\n'; break;
        case '\f': out += '\\f'; break;
        case '\r': out += '\\r'; break;
        default:
          if (code < 0x20 || code === 0x7f) {
            out += '\\u' + ('0000' + code.toString(16)).slice(-4);
          } else {
            out += ch;
          }
      }
    }
    return out + '"';
  }

  /*
   * toml.stringify(obj, opts)
   * 純量與一般陣列先輸出，子物件變 [table]，物件陣列變 [[array-table]]。
   * opts.sortKeys、opts.inlineTables（子物件全用 inline table 表示）
   */
  function tomlStringify(obj, opts) {
    var o = opts || {};
    if (!isPlainObject(obj)) {
      throw makeError('toml', 'toml.stringify 需要物件輸入');
    }
    var sortCmp = null;
    if (o.sortKeys === true) {
      sortCmp = function (a, b) { return a < b ? -1 : (a > b ? 1 : 0); };
    } else if (typeof o.sortKeys === 'function') {
      sortCmp = o.sortKeys;
    }
    var stack = [];

    function renderValue(value, path) {
      if (value === null) {
        throw makeError('toml', 'TOML 沒有 null 值（路徑 ' + path + '）');
      }
      if (typeof value === 'boolean') return value ? 'true' : 'false';
      if (typeof value === 'number') {
        if (isNaN(value)) return 'nan';
        if (value === Infinity) return 'inf';
        if (value === -Infinity) return '-inf';
        return String(value);
      }
      if (typeof value === 'bigint') return String(value);
      if (value instanceof Date) return value.toISOString();
      if (typeof value === 'string') {
        if (value.indexOf('\n') !== -1 && o.multilineStrings !== false &&
            value.indexOf('"""') === -1 && value.indexOf('\\') === -1) {
          return '"""\n' + value + '"""';
        }
        return tomlQuoteString(value);
      }
      if (Array.isArray(value) || isPlainObject(value)) {
        for (var s = 0; s < stack.length; s++) {
          if (stack[s] === value) {
            throw makeError('toml', 'TOML 無法序列化循環參照（路徑 ' + path + '）');
          }
        }
        stack.push(value);
        try {
          if (Array.isArray(value)) {
            var items = value.map(function (item, idx) {
              return renderValue(item, path + '[' + idx + ']');
            });
            return '[' + items.join(', ') + ']';
          }
          var keys = Object.keys(value).filter(function (k) {
            return value[k] !== undefined && typeof value[k] !== 'function';
          });
          if (sortCmp) keys.sort(sortCmp);
          var pairs = keys.map(function (k) {
            return tomlRenderKey(k) + ' = ' + renderValue(value[k], path + '.' + k);
          });
          return '{ ' + pairs.join(', ') + ' }';
        } finally {
          stack.pop();
        }
      }
      throw makeError('toml', 'TOML 無法序列化此型別（路徑 ' + path + '）');
    }

    function isArrayOfTables(value) {
      return Array.isArray(value) && value.length > 0 &&
        value.every(function (item) { return isPlainObject(item); });
    }

    var lines = [];
    function emitTable(table, path) {
      for (var s = 0; s < stack.length; s++) {
        if (stack[s] === table) {
          throw makeError('toml',
            'TOML 無法序列化循環參照（路徑 ' + path.join('.') + '）');
        }
      }
      stack.push(table);
      try {
        var keys = Object.keys(table).filter(function (k) {
          return table[k] !== undefined && typeof table[k] !== 'function';
        });
        if (sortCmp) keys.sort(sortCmp);
        var deferred = [];
        keys.forEach(function (key) {
          var value = table[key];
          if (!o.inlineTables &&
              (isPlainObject(value) || isArrayOfTables(value))) {
            deferred.push(key);
          } else {
            lines.push(tomlRenderKey(key) + ' = ' +
              renderValue(value, path.concat([key]).join('.')));
          }
        });
        deferred.forEach(function (key) {
          var value = table[key];
          var childPath = path.concat([key]);
          var header = childPath.map(tomlRenderKey).join('.');
          if (isArrayOfTables(value)) {
            value.forEach(function (item) {
              if (lines.length > 0 && lines[lines.length - 1] !== '') {
                lines.push('');
              }
              lines.push('[[' + header + ']]');
              emitTable(item, childPath);
            });
          } else {
            if (lines.length > 0 && lines[lines.length - 1] !== '') {
              lines.push('');
            }
            lines.push('[' + header + ']');
            emitTable(value, childPath);
          }
        });
      } finally {
        stack.pop();
      }
    }

    emitTable(obj, []);
    if (lines.length === 0) return '';
    return lines.join('\n') + '\n';
  }

  var tomlApi = { parse: tomlParse, stringify: tomlStringify };

  // ------------------------------------------------------------------
  // URL 與 querystring
  // 百分比編碼/解碼與 UTF-8 轉換皆自行實作，不依賴全域 URL。
  // ------------------------------------------------------------------

  // 字串 → UTF-8 位元組陣列（孤立代理對以 U+FFFD 取代）。
  function utf8Encode(str) {
    var bytes = [];
    var s = String(str);
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        var next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
        if (next >= 0xdc00 && next <= 0xdfff) {
          code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
          i++;
        } else {
          code = 0xfffd;
        }
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        code = 0xfffd;
      }
      if (code < 0x80) {
        bytes.push(code);
      } else if (code < 0x800) {
        bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      } else if (code < 0x10000) {
        bytes.push(0xe0 | (code >> 12),
          0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      } else {
        bytes.push(0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      }
    }
    return bytes;
  }

  // UTF-8 位元組陣列 → 字串；不合法序列以 U+FFFD 取代（strict 時 throw）。
  function utf8Decode(bytes, strict) {
    var out = '';
    var i = 0;
    function invalid() {
      if (strict) throw makeError('url', '不合法的 UTF-8 位元組序列');
      out += '�';
      i++;
    }
    while (i < bytes.length) {
      var b = bytes[i];
      var code;
      var extra;
      if (b < 0x80) { code = b; extra = 0; }
      else if (b >= 0xc2 && b <= 0xdf) { code = b & 0x1f; extra = 1; }
      else if (b >= 0xe0 && b <= 0xef) { code = b & 0x0f; extra = 2; }
      else if (b >= 0xf0 && b <= 0xf4) { code = b & 0x07; extra = 3; }
      else { invalid(); continue; }
      if (i + extra >= bytes.length && extra > 0) { invalid(); continue; }
      var ok = true;
      for (var k = 1; k <= extra; k++) {
        var cb = bytes[i + k];
        if ((cb & 0xc0) !== 0x80) { ok = false; break; }
        code = (code << 6) | (cb & 0x3f);
      }
      if (!ok) { invalid(); continue; }
      // 過長編碼與代理區檢查
      var minCode = extra === 0 ? 0 : extra === 1 ? 0x80
        : extra === 2 ? 0x800 : 0x10000;
      if (code < minCode || code > 0x10ffff ||
          (code >= 0xd800 && code <= 0xdfff)) {
        invalid();
        continue;
      }
      out += String.fromCodePoint(code);
      i += extra + 1;
    }
    return out;
  }

  var UNRESERVED = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.~';

  // 百分比編碼：unreserved 與 extraAllowed 之外的位元組全編碼。
  function percentEncode(str, extraAllowed) {
    var allowed = UNRESERVED + (extraAllowed || '');
    var bytes = utf8Encode(str);
    var out = '';
    for (var i = 0; i < bytes.length; i++) {
      var b = bytes[i];
      var ch = String.fromCharCode(b);
      if (b < 0x80 && allowed.indexOf(ch) !== -1) {
        out += ch;
      } else {
        out += '%' + ('00' + b.toString(16).toUpperCase()).slice(-2);
      }
    }
    return out;
  }

  // 百分比解碼。opts.plusAsSpace（querystring 用）、opts.strict（壞序列 throw）。
  function percentDecode(str, opts) {
    var o = opts || {};
    var s = String(str);
    var bytes = [];
    var i = 0;
    while (i < s.length) {
      var ch = s.charAt(i);
      if (ch === '%') {
        var hex = s.substr(i + 1, 2);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          bytes.push(parseInt(hex, 16));
          i += 3;
        } else if (o.strict) {
          throw makeError('url', '不合法的百分比編碼 %' + hex, 1, i + 1);
        } else {
          bytes.push(0x25);
          i++;
        }
      } else if (ch === '+' && o.plusAsSpace) {
        bytes.push(0x20);
        i++;
      } else {
        // 非 ASCII 字元先轉 UTF-8 位元組，與 %XX 混排時才能正確還原
        var charBytes = utf8Encode(ch);
        for (var k = 0; k < charBytes.length; k++) bytes.push(charBytes[k]);
        i++;
      }
    }
    return utf8Decode(bytes, o.strict);
  }

  function encodeComponent(str) {
    return percentEncode(str, "!'()*");
  }
  function decodeComponent(str) {
    return percentDecode(str, { strict: false });
  }

  // querystring 鍵路徑拆解：a[b][0][] → ['a', 'b', '0', '']
  function splitBracketKey(key) {
    var firstBracket = key.indexOf('[');
    if (firstBracket === -1) return [key];
    var parts = [key.slice(0, firstBracket)];
    var rest = key.slice(firstBracket);
    var re = /\[([^\]]*)\]/g;
    var m;
    var consumed = 0;
    while ((m = re.exec(rest)) !== null) {
      if (m.index !== consumed) break;
      parts.push(m[1]);
      consumed = re.lastIndex;
    }
    if (consumed !== rest.length) return [key]; // 格式怪異就當一般鍵
    return parts;
  }

  function assignNested(target, pathParts, value) {
    var node = target;
    for (var i = 0; i < pathParts.length - 1; i++) {
      var key = pathParts[i];
      var nextKey = pathParts[i + 1];
      var wantArray = nextKey === '' || /^[0-9]+$/.test(nextKey);
      if (key === '') {
        // [] 追加新容器
        var fresh = wantArray ? [] : {};
        node.push(fresh);
        node = fresh;
        continue;
      }
      var existing = hasOwn(node, key) ? node[key] : undefined;
      if (existing === null || typeof existing !== 'object') {
        existing = wantArray ? [] : {};
        setKey(node, key, existing);
      }
      node = existing;
    }
    var lastKey = pathParts[pathParts.length - 1];
    if (lastKey === '') {
      if (Array.isArray(node)) node.push(value);
      return;
    }
    if (Array.isArray(node) && /^[0-9]+$/.test(lastKey)) {
      node[Number(lastKey)] = value;
      return;
    }
    if (hasOwn(node, lastKey)) {
      var prev = node[lastKey];
      if (Array.isArray(prev) && !prev.__qsRepeated) {
        // 既有陣列來自巢狀結構時不合併，改為覆寫保護
        setKey(node, lastKey, value);
      } else if (Array.isArray(prev)) {
        prev.push(value);
      } else {
        var combined = [prev, value];
        Object.defineProperty(combined, '__qsRepeated', {
          value: true, enumerable: false
        });
        setKey(node, lastKey, combined);
      }
    } else {
      setKey(node, lastKey, value);
    }
  }

  /*
   * querystring.parse(str, opts)
   * opts.delimiter 預設 '&'；opts.nested 預設 true（a[b]=1 巢狀）；
   * opts.inferTypes 推斷型別；opts.plusAsSpace 預設 true。
   */
  function querystringParse(str, opts) {
    var o = opts || {};
    var s = str == null ? '' : String(str);
    if (s.charAt(0) === '?') s = s.slice(1);
    var result = {};
    if (s === '') return result;
    var delimiter = o.delimiter || '&';
    var pairs = s.split(delimiter);
    var infer = o.inferTypes
      ? (o.inferTypes === true ? {} : o.inferTypes)
      : null;
    for (var i = 0; i < pairs.length; i++) {
      if (pairs[i] === '') continue;
      var eqAt = pairs[i].indexOf('=');
      var rawKey = eqAt === -1 ? pairs[i] : pairs[i].slice(0, eqAt);
      var rawValue = eqAt === -1 ? '' : pairs[i].slice(eqAt + 1);
      var key = percentDecode(rawKey, { plusAsSpace: o.plusAsSpace !== false });
      var value = percentDecode(rawValue, { plusAsSpace: o.plusAsSpace !== false });
      if (infer) value = inferValue(value, infer);
      if (o.nested === false) {
        assignNested(result, [key], value);
      } else {
        assignNested(result, splitBracketKey(key), value);
      }
    }
    return result;
  }

  /*
   * querystring.stringify(obj, opts)
   * opts.arrayFormat: 'repeat'（預設 a=1&a=2）| 'bracket'（a[]=1）|
   *                   'comma'（a=1,2）| 'index'（a[0]=1）
   * opts.encode 預設 true；opts.sortKeys；opts.delimiter 預設 '&'
   */
  function querystringStringify(obj, opts) {
    var o = opts || {};
    var delimiter = o.delimiter || '&';
    var arrayFormat = o.arrayFormat || 'repeat';
    var encode = o.encode === false
      ? function (s) { return String(s); }
      : function (s) { return percentEncode(s, ''); };
    var pairs = [];

    function renderScalar(value) {
      if (value === null) return '';
      if (value instanceof Date) return value.toISOString();
      return String(value);
    }

    function walk(key, value) {
      if (value === undefined || typeof value === 'function') return;
      if (Array.isArray(value)) {
        if (arrayFormat === 'comma') {
          pairs.push(encode(key) + '=' +
            value.map(function (item) {
              return encode(renderScalar(item));
            }).join(','));
          return;
        }
        value.forEach(function (item, idx) {
          if (item !== null && typeof item === 'object' &&
              !(item instanceof Date)) {
            walk(key + '[' + idx + ']', item);
          } else if (arrayFormat === 'bracket') {
            pairs.push(encode(key + '[]') + '=' + encode(renderScalar(item)));
          } else if (arrayFormat === 'index') {
            pairs.push(encode(key + '[' + idx + ']') + '=' +
              encode(renderScalar(item)));
          } else {
            pairs.push(encode(key) + '=' + encode(renderScalar(item)));
          }
        });
        return;
      }
      if (value !== null && typeof value === 'object' &&
          !(value instanceof Date)) {
        var keys = Object.keys(value);
        if (o.sortKeys) keys.sort();
        keys.forEach(function (k) {
          walk(key + '[' + k + ']', value[k]);
        });
        return;
      }
      pairs.push(encode(key) + '=' + encode(renderScalar(value)));
    }

    if (obj === null || typeof obj !== 'object') return '';
    var topKeys = Object.keys(obj);
    if (o.sortKeys) topKeys.sort();
    topKeys.forEach(function (key) { walk(key, obj[key]); });
    return pairs.join(delimiter);
  }

  var querystringApi = {
    parse: querystringParse,
    stringify: querystringStringify,
    encode: encodeComponent,
    decode: decodeComponent
  };

  var DEFAULT_PORTS = {
    http: '80', https: '443', ws: '80', wss: '443', ftp: '21'
  };

  // RFC 3986 remove_dot_segments
  function removeDotSegments(path) {
    var input = path;
    var output = [];
    var isAbsolute = input.charAt(0) === '/';
    while (input.length > 0) {
      if (input.indexOf('../') === 0) {
        input = input.slice(3);
      } else if (input.indexOf('./') === 0) {
        input = input.slice(2);
      } else if (input.indexOf('/./') === 0) {
        input = '/' + input.slice(3);
      } else if (input === '/.') {
        input = '/';
      } else if (input.indexOf('/../') === 0) {
        input = '/' + input.slice(4);
        output.pop();
      } else if (input === '/..') {
        input = '/';
        output.pop();
      } else if (input === '.' || input === '..') {
        input = '';
      } else {
        var nextSlash = input.indexOf('/', isAbsolute && output.length === 0 ? 1 : 0);
        var segment;
        if (input.charAt(0) === '/') {
          var secondSlash = input.indexOf('/', 1);
          segment = secondSlash === -1 ? input : input.slice(0, secondSlash);
        } else {
          segment = nextSlash === -1 ? input : input.slice(0, nextSlash);
        }
        output.push(segment);
        input = input.slice(segment.length);
      }
    }
    var result = output.join('');
    if (result === '' && isAbsolute) result = '/';
    return result;
  }

  /*
   * url.parse(str, opts)
   * 回傳 { href, scheme, protocol, username, password, host, hostname,
   *        port, pathname, segments, search, query, queryParams,
   *        hash, fragment, origin, isAbsolute }
   * 相對參照（無 scheme）亦可解析；port 不合法時 throw。
   */
  function urlParse(str, opts) {
    var o = opts || {};
    var input = str == null ? '' : String(str);
    input = input.replace(/[\t\r\n]/g, '').trim();

    var fragment = '';
    var hashAt = input.indexOf('#');
    if (hashAt !== -1) {
      fragment = input.slice(hashAt + 1);
      input = input.slice(0, hashAt);
    }
    var query = '';
    var hasQuery = false;
    var queryAt = input.indexOf('?');
    if (queryAt !== -1) {
      query = input.slice(queryAt + 1);
      hasQuery = true;
      input = input.slice(0, queryAt);
    }

    var scheme = '';
    var rest = input;
    var schemeMatch = input.match(/^([A-Za-z][A-Za-z0-9+.-]*):/);
    if (schemeMatch) {
      scheme = schemeMatch[1].toLowerCase();
      rest = input.slice(schemeMatch[0].length);
    }

    var username = '';
    var password = '';
    var hostname = '';
    var port = '';
    var hasAuthority = false;
    var pathname = rest;

    if (rest.indexOf('//') === 0) {
      hasAuthority = true;
      var afterSlashes = rest.slice(2);
      var pathStart = afterSlashes.indexOf('/');
      var authority = pathStart === -1 ? afterSlashes : afterSlashes.slice(0, pathStart);
      pathname = pathStart === -1 ? '' : afterSlashes.slice(pathStart);

      var atAt = authority.lastIndexOf('@');
      var hostPort = authority;
      if (atAt !== -1) {
        var userinfo = authority.slice(0, atAt);
        hostPort = authority.slice(atAt + 1);
        var colonAt = userinfo.indexOf(':');
        if (colonAt === -1) {
          username = percentDecode(userinfo);
        } else {
          username = percentDecode(userinfo.slice(0, colonAt));
          password = percentDecode(userinfo.slice(colonAt + 1));
        }
      }
      if (hostPort.charAt(0) === '[') {
        var closeAt = hostPort.indexOf(']');
        if (closeAt === -1) {
          throw makeError('url', 'URL IPv6 主機缺少 ]', 1, input.indexOf('[') + 1);
        }
        hostname = hostPort.slice(0, closeAt + 1).toLowerCase();
        var afterHost = hostPort.slice(closeAt + 1);
        if (afterHost.charAt(0) === ':') port = afterHost.slice(1);
        else if (afterHost !== '') {
          throw makeError('url', 'URL 主機之後有非預期內容：' + afterHost);
        }
      } else {
        var portColon = hostPort.lastIndexOf(':');
        if (portColon !== -1) {
          hostname = hostPort.slice(0, portColon).toLowerCase();
          port = hostPort.slice(portColon + 1);
        } else {
          hostname = hostPort.toLowerCase();
        }
      }
      if (port !== '') {
        if (!/^[0-9]+$/.test(port) || Number(port) > 65535) {
          throw makeError('url', 'URL 連接埠不合法：' + port);
        }
        port = String(Number(port));
        if (DEFAULT_PORTS[scheme] === port && o.keepDefaultPort !== true) {
          port = '';
        }
      }
      if (pathname === '' && (scheme === 'http' || scheme === 'https' ||
          scheme === 'ws' || scheme === 'wss' || scheme === 'ftp')) {
        pathname = '/';
      }
    }

    if (o.normalize !== false && hasAuthority) {
      pathname = removeDotSegments(pathname);
    }

    var host = hostname + (port ? ':' + port : '');
    var segments = pathname.split('/').filter(function (seg) {
      return seg !== '';
    }).map(function (seg) { return percentDecode(seg); });

    var parts = {
      scheme: scheme,
      protocol: scheme ? scheme + ':' : '',
      username: username,
      password: password,
      host: host,
      hostname: hostname,
      port: port,
      pathname: pathname,
      segments: segments,
      search: hasQuery ? '?' + query : '',
      query: query,
      queryParams: querystringParse(query),
      hash: fragment ? '#' + fragment : '',
      fragment: percentDecode(fragment),
      origin: scheme && hasAuthority ? scheme + '://' + host : 'null',
      isAbsolute: scheme !== '',
      hasAuthority: hasAuthority
    };
    parts.href = urlStringify(parts);
    return parts;
  }

  // 由部件組回 URL 字串（url.parse 的逆操作，亦可傳入自組物件）。
  function urlStringify(parts) {
    var p = parts || {};
    var out = '';
    var scheme = (p.scheme || (p.protocol || '').replace(/:$/, '')).toLowerCase();
    if (scheme) out += scheme + ':';
    var hostname = p.hostname || '';
    var port = p.port == null ? '' : String(p.port);
    if (p.hasAuthority || hostname) {
      out += '//';
      if (p.username) {
        out += percentEncode(p.username, '');
        if (p.password) out += ':' + percentEncode(p.password, '');
        out += '@';
      }
      out += hostname;
      if (port && DEFAULT_PORTS[scheme] !== port) out += ':' + port;
    }
    var pathname = p.pathname;
    if (pathname == null && Array.isArray(p.segments)) {
      pathname = '/' + p.segments.map(function (seg) {
        return percentEncode(seg, '');
      }).join('/');
    }
    out += pathname || '';
    var query = p.query;
    if (query == null && p.queryParams) {
      query = querystringStringify(p.queryParams);
    }
    if (query) out += '?' + query;
    var fragment = p.fragment;
    if (fragment) out += '#' + percentEncode(fragment, "/?:@!$&'()*+,;=");
    return out;
  }

  // RFC 3986 §5.3：以 base 解析相對參照 ref，回傳完整 URL 字串。
  function urlResolve(base, ref) {
    var b = urlParse(base);
    var r = urlParse(ref);
    if (r.scheme) {
      r.pathname = removeDotSegments(r.pathname);
      return urlStringify(r);
    }
    var target = {
      scheme: b.scheme,
      username: b.username,
      password: b.password,
      hostname: b.hostname,
      port: b.port,
      hasAuthority: b.hasAuthority,
      pathname: '',
      query: '',
      fragment: r.fragment
    };
    if (r.hasAuthority) {
      target.username = r.username;
      target.password = r.password;
      target.hostname = r.hostname;
      target.port = r.port;
      target.hasAuthority = true;
      target.pathname = removeDotSegments(r.pathname);
      target.query = r.query;
      return urlStringify(target);
    }
    if (r.pathname === '') {
      target.pathname = b.pathname;
      target.query = r.search ? r.query : b.query;
      return urlStringify(target);
    }
    if (r.pathname.charAt(0) === '/') {
      target.pathname = removeDotSegments(r.pathname);
    } else {
      var baseDir = b.pathname.slice(0, b.pathname.lastIndexOf('/') + 1);
      if (b.hasAuthority && b.pathname === '') baseDir = '/';
      target.pathname = removeDotSegments(baseDir + r.pathname);
    }
    target.query = r.query;
    return urlStringify(target);
  }

  var urlApi = {
    parse: urlParse,
    stringify: urlStringify,
    resolve: urlResolve,
    encodeComponent: encodeComponent,
    decodeComponent: decodeComponent,
    // 整條 URI 編碼：保留保留字元，只編碼非 ASCII 與空白等。
    encode: function (str) {
      return percentEncode(str, "/?:@!$&'()*+,;=~#[]");
    },
    decode: function (str) { return percentDecode(str); }
  };

  // ------------------------------------------------------------------
  // Markdown-lite → HTML
  // 區塊：ATX/Setext 標題、段落、清單（巢狀/任務/有序）、引言、
  //       圍欄與縮排程式碼、分隔線、表格。
  // 行內：強調、刪除線、程式碼、連結（inline/參照式）、圖片、
  //       自動連結、跳脫。原始 HTML 預設跳脫，危險連結協定會被擋下。
  // ------------------------------------------------------------------

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
  function escapeHtmlAttr(s) {
    return escapeHtml(s).replace(/"/g, '&quot;');
  }

  function markdownSlug(text) {
    var slug = String(text).toLowerCase().trim()
      .replace(/<[^>]*>/g, '')
      .replace(/[^\w\u0080-\uffff\s-]/g, '')
      .replace(/[\s_]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
    return slug || 'section';
  }

  // 連結協定白名單檢查：javascript: / vbscript: / data:text/html 一律擋下。
  function sanitizeHref(href, isImage) {
    var cleaned = String(href == null ? '' : href)
      .replace(/[\x00-\x20\x7f]/g, '');
    var schemeMatch = cleaned.match(/^([A-Za-z][A-Za-z0-9+.-]*):/);
    if (!schemeMatch) return href;
    var scheme = schemeMatch[1].toLowerCase();
    if (scheme === 'http' || scheme === 'https' || scheme === 'mailto' ||
        scheme === 'tel' || scheme === 'ftp') {
      return href;
    }
    if (scheme === 'data' && isImage &&
        /^data:image\//i.test(cleaned)) {
      return href;
    }
    return '#';
  }

  function normalizeRefId(id) {
    return String(id).trim().replace(/\s+/g, ' ').toLowerCase();
  }

  // 找出與 text[start] 的 [ 配對的 ]（處理巢狀與跳脫、code span）。
  function findClosingBracket(text, start) {
    var depth = 0;
    var i = start;
    while (i < text.length) {
      var ch = text.charAt(i);
      if (ch === '\\') { i += 2; continue; }
      if (ch === '`') {
        var run = 1;
        while (text.charAt(i + run) === '`') run++;
        var close = text.indexOf(repeatStr('`', run), i + run);
        if (close !== -1) { i = close + run; continue; }
        i += run;
        continue;
      }
      if (ch === '[') depth++;
      else if (ch === ']') {
        depth--;
        if (depth === 0) return i;
      }
      i++;
    }
    return -1;
  }

  // 解析 (destination "title") 的內容，回傳 { href, title } 或 null。
  function parseLinkDestination(inner) {
    var s = inner.trim();
    if (s === '') return { href: '', title: null };
    var href;
    var rest;
    if (s.charAt(0) === '<') {
      var closeAt = s.indexOf('>');
      if (closeAt === -1) return null;
      href = s.slice(1, closeAt);
      rest = s.slice(closeAt + 1).trim();
    } else {
      var depth = 0;
      var i = 0;
      while (i < s.length) {
        var ch = s.charAt(i);
        if (ch === '\\') { i += 2; continue; }
        if (ch === '(') depth++;
        else if (ch === ')') {
          if (depth === 0) break;
          depth--;
        } else if (/\s/.test(ch) && depth === 0) {
          break;
        }
        i++;
      }
      href = s.slice(0, i).replace(/\\([()])/g, '$1');
      rest = s.slice(i).trim();
    }
    var title = null;
    if (rest !== '') {
      var titleMatch = rest.match(/^"([^"]*)"$/) ||
        rest.match(/^'([^']*)'$/) ||
        rest.match(/^\(([^)]*)\)$/);
      if (!titleMatch) return null;
      title = titleMatch[1];
    }
    return { href: href, title: title };
  }

  function renderInline(text, refs, opts) {
    var out = '';
    var i = 0;
    var len = text.length;

    function plainRunEnd(from) {
      var j = from;
      while (j < len) {
        var c = text.charAt(j);
        if ('\\`*_~[!<>'.indexOf(c) !== -1) break;
        if (c === ' ' && /^ {2,}\n/.test(text.slice(j))) break;
        if (c === 'h' && opts.autolink !== false &&
            /^https?:\/\//.test(text.slice(j, j + 8))) break;
        j++;
      }
      return j;
    }

    while (i < len) {
      var ch = text.charAt(i);

      // 硬換行：行尾兩個以上空白或反斜線
      if (ch === ' ' && /^ {2,}\n/.test(text.slice(i))) {
        out += '<br>\n';
        i = text.indexOf('\n', i) + 1;
        continue;
      }
      if (ch === '\\') {
        var next = text.charAt(i + 1);
        if (next === '\n') { out += '<br>\n'; i += 2; continue; }
        if (/[!-/:-@\[-`{-~]/.test(next)) {
          out += escapeHtml(next);
          i += 2;
          continue;
        }
        out += '\\';
        i++;
        continue;
      }

      // code span
      if (ch === '`') {
        var run = 1;
        while (text.charAt(i + run) === '`') run++;
        var fence = repeatStr('`', run);
        var closeAt = text.indexOf(fence, i + run);
        // 找「恰好 run 個」的結尾（前後不可再多一個反引號）
        while (closeAt !== -1 &&
               (text.charAt(closeAt + run) === '`' ||
                text.charAt(closeAt - 1) === '`')) {
          closeAt = text.indexOf(fence, closeAt + 1);
        }
        if (closeAt === -1) {
          out += fence;
          i += run;
          continue;
        }
        var code = text.slice(i + run, closeAt).replace(/\n/g, ' ');
        if (code.length > 1 && code.charAt(0) === ' ' &&
            code.charAt(code.length - 1) === ' ' && code.trim() !== '') {
          code = code.slice(1, -1);
        }
        out += '<code>' + escapeHtml(code) + '</code>';
        i = closeAt + run;
        continue;
      }

      // 圖片與連結
      var isImage = ch === '!' && text.charAt(i + 1) === '[';
      if (isImage || ch === '[') {
        var bracketStart = isImage ? i + 1 : i;
        var bracketEnd = findClosingBracket(text, bracketStart);
        if (bracketEnd !== -1) {
          var label = text.slice(bracketStart + 1, bracketEnd);
          var after = bracketEnd + 1;
          var dest = null;
          var consumed = -1;
          if (text.charAt(after) === '(') {
            // 找配對的 )（考量巢狀與引號標題）
            var depth = 0;
            var j = after;
            var quote = null;
            while (j < len) {
              var c2 = text.charAt(j);
              if (quote) {
                if (c2 === quote) quote = null;
              } else if (c2 === '"' || c2 === "'") {
                quote = c2;
              } else if (c2 === '\\') {
                j++;
              } else if (c2 === '(') {
                depth++;
              } else if (c2 === ')') {
                depth--;
                if (depth === 0) break;
              }
              j++;
            }
            if (j < len && depth === 0) {
              dest = parseLinkDestination(text.slice(after + 1, j));
              if (dest) consumed = j + 1;
            }
          } else if (text.charAt(after) === '[') {
            var refEnd = findClosingBracket(text, after);
            if (refEnd !== -1) {
              var refId = text.slice(after + 1, refEnd);
              if (refId === '') refId = label;
              var ref = refs[normalizeRefId(refId)];
              if (ref) {
                dest = ref;
                consumed = refEnd + 1;
              }
            }
          } else {
            var shortcut = refs[normalizeRefId(label)];
            if (shortcut) {
              dest = shortcut;
              consumed = after;
            }
          }
          if (dest && consumed !== -1) {
            var safeHref = sanitizeHref(dest.href, isImage);
            if (isImage) {
              out += '<img src="' + escapeHtmlAttr(safeHref) +
                '" alt="' + escapeHtmlAttr(stripInline(label)) + '"' +
                (dest.title ? ' title="' + escapeHtmlAttr(dest.title) + '"' : '') +
                '>';
            } else {
              out += '<a href="' + escapeHtmlAttr(safeHref) + '"' +
                (dest.title ? ' title="' + escapeHtmlAttr(dest.title) + '"' : '') +
                '>' + renderInline(label, refs, opts) + '</a>';
            }
            i = consumed;
            continue;
          }
        }
        out += escapeHtml(ch);
        i++;
        continue;
      }

      // 自動連結 <https://…> 與 <email>；原始 HTML 標籤（allowHtml 時）
      if (ch === '<') {
        var autoMatch = text.slice(i).match(
          /^<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^<>\s]*)>/);
        var mailMatch = text.slice(i).match(
          /^<([A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)>/);
        if (autoMatch) {
          var safeAuto = sanitizeHref(autoMatch[1], false);
          out += '<a href="' + escapeHtmlAttr(safeAuto) + '">' +
            escapeHtml(autoMatch[1]) + '</a>';
          i += autoMatch[0].length;
          continue;
        }
        if (mailMatch) {
          out += '<a href="mailto:' + escapeHtmlAttr(mailMatch[1]) + '">' +
            escapeHtml(mailMatch[1]) + '</a>';
          i += mailMatch[0].length;
          continue;
        }
        if (opts.allowHtml) {
          var tagMatch = text.slice(i).match(
            /^<\/?[A-Za-z][A-Za-z0-9-]*(\s[^<>]*)?\/?>/);
          if (tagMatch) {
            out += tagMatch[0];
            i += tagMatch[0].length;
            continue;
          }
        }
        out += '&lt;';
        i++;
        continue;
      }

      // 裸 URL 自動連結
      if (opts.autolink !== false && ch === 'h' &&
          /^https?:\/\//.test(text.slice(i, i + 8)) &&
          (i === 0 || /[\s(]/.test(text.charAt(i - 1)))) {
        var urlMatch = text.slice(i).match(/^https?:\/\/[^\s<]+/);
        var url = urlMatch[0];
        // 修掉句尾標點與不配對的右括號
        while (/[.,:;!?]$/.test(url)) url = url.slice(0, -1);
        while (url.charAt(url.length - 1) === ')' &&
               url.split('(').length <= url.split(')').length - 1) {
          url = url.slice(0, -1);
        }
        out += '<a href="' + escapeHtmlAttr(url) + '">' +
          escapeHtml(url) + '</a>';
        i += url.length;
        continue;
      }

      // 強調：***粗斜體***、**粗體**、*斜體*、~~刪除線~~
      var emphasis = tryEmphasis(text, i, refs, opts);
      if (emphasis) {
        out += emphasis.html;
        i = emphasis.end;
        continue;
      }

      var end = plainRunEnd(i);
      if (end === i) end = i + 1;
      out += escapeHtml(text.slice(i, end));
      i = end;
    }
    return out;
  }

  function tryEmphasis(text, i, refs, opts) {
    var ch = text.charAt(i);
    if (ch !== '*' && ch !== '_' && ch !== '~') return null;
    var rest = text.slice(i);
    var prevChar = i > 0 ? text.charAt(i - 1) : '';
    // 底線強調不發生在單字中間（snake_case 保持原樣）
    if (ch === '_' && /[A-Za-z0-9]/.test(prevChar)) return null;

    var delimiters;
    if (ch === '~') {
      if (rest.indexOf('~~') !== 0) return null;
      delimiters = [{ delim: '~~', open: '<del>', close: '</del>' }];
    } else {
      delimiters = [
        { delim: ch + ch + ch, open: '<strong><em>', close: '</em></strong>' },
        { delim: ch + ch, open: '<strong>', close: '</strong>' },
        { delim: ch, open: '<em>', close: '</em>' }
      ];
    }
    for (var d = 0; d < delimiters.length; d++) {
      var spec = delimiters[d];
      if (rest.indexOf(spec.delim) !== 0) continue;
      var contentStart = i + spec.delim.length;
      // 開頭定界符後不可為空白
      if (/\s/.test(text.charAt(contentStart))) continue;
      var searchFrom = contentStart;
      while (true) {
        var closeAt = text.indexOf(spec.delim, searchFrom);
        if (closeAt === -1) break;
        var content = text.slice(contentStart, closeAt);
        // 結尾定界符前不可為空白，內容不可為空
        if (content !== '' && !/\s$/.test(content)) {
          if (ch === '_' &&
              /[A-Za-z0-9]/.test(text.charAt(closeAt + spec.delim.length))) {
            searchFrom = closeAt + 1;
            continue;
          }
          return {
            html: spec.open + renderInline(content, refs, opts) + spec.close,
            end: closeAt + spec.delim.length
          };
        }
        searchFrom = closeAt + 1;
      }
    }
    return null;
  }

  // 去掉行內標記，只留純文字（圖片 alt、標題 slug 用）。
  function stripInline(text) {
    return String(text)
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
      .replace(/`+([^`]*)`+/g, '$1')
      .replace(/(\*\*|__|\*|_|~~)/g, '')
      .replace(/\\([!-~])/g, '$1')
      .trim();
  }

  var MD_LIST_RE = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(.*)$/;
  var MD_HR_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
  var MD_ATX_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*[ \t]*$/;
  var MD_FENCE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`\s]*)[^\n]*$/;
  var MD_QUOTE_RE = /^ {0,3}>[ \t]?/;

  function splitTableRow(line) {
    var s = line.trim();
    if (s.charAt(0) === '|') s = s.slice(1);
    if (s.charAt(s.length - 1) === '|' &&
        s.charAt(s.length - 2) !== '\\') {
      s = s.slice(0, -1);
    }
    var cells = [];
    var current = '';
    var inCode = false;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '\\' && s.charAt(i + 1) === '|') {
        current += '|';
        i++;
      } else if (ch === '`') {
        inCode = !inCode;
        current += ch;
      } else if (ch === '|' && !inCode) {
        cells.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    return cells;
  }

  function parseTableAlignments(line) {
    if (line.indexOf('-') === -1) return null;
    var cells = splitTableRow(line);
    var alignments = [];
    for (var i = 0; i < cells.length; i++) {
      var cell = cells[i];
      if (!/^:?-{1,}:?$/.test(cell)) return null;
      var left = cell.charAt(0) === ':';
      var right = cell.charAt(cell.length - 1) === ':';
      alignments.push(left && right ? 'center' : right ? 'right'
        : left ? 'left' : null);
    }
    return alignments;
  }

  /*
   * markdown.toHtml(text, opts)
   * opts.allowHtml: 原始 HTML 直接輸出（預設 false，跳脫）
   * opts.headingIds: 標題加 id（預設 true，重複時加 -2、-3）
   * opts.autolink: 裸 URL 自動連結（預設 true）
   * opts.breaks: 段落內單換行轉 <br>（預設 false）
   */
  function markdownToHtml(text, opts) {
    var o = opts || {};
    var src = text == null ? '' : String(text);
    src = src.replace(/\r\n?/g, '\n');
    var lines = src.split('\n');

    // 先抽出參照式連結定義（圍欄程式碼內不算）
    var refs = {};
    var inFence = null;
    lines = lines.map(function (line) {
      var fenceMatch = line.match(MD_FENCE_RE);
      if (fenceMatch) {
        if (!inFence) inFence = fenceMatch[1].charAt(0);
        else if (fenceMatch[1].charAt(0) === inFence) inFence = null;
        return line;
      }
      if (inFence) return line;
      var refMatch = line.match(
        /^ {0,3}\[([^\]]+)\]:[ \t]*(\S+)(?:[ \t]+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?[ \t]*$/);
      if (refMatch) {
        var href = refMatch[2];
        if (href.charAt(0) === '<' && href.charAt(href.length - 1) === '>') {
          href = href.slice(1, -1);
        }
        refs[normalizeRefId(refMatch[1])] = {
          href: href,
          title: refMatch[3] || refMatch[4] || refMatch[5] || null
        };
        return '';
      }
      return line;
    });

    var slugCounts = {};
    function headingId(rawText) {
      var base = markdownSlug(stripInline(rawText));
      var count = (slugCounts[base] || 0) + 1;
      slugCounts[base] = count;
      return count === 1 ? base : base + '-' + count;
    }

    function inline(text2) {
      var rendered = renderInline(text2, refs, o);
      if (o.breaks) rendered = rendered.replace(/\n/g, '<br>\n');
      return rendered;
    }

    function isBlank(line) { return line.trim() === ''; }

    // 段落是否被此行打斷
    function interruptsParagraph(line) {
      if (MD_ATX_RE.test(line) && /^ {0,3}#{1,6}[ \t]/.test(line)) return true;
      if (MD_FENCE_RE.test(line)) return true;
      if (MD_HR_RE.test(line)) return true;
      if (MD_QUOTE_RE.test(line)) return true;
      var listMatch = line.match(MD_LIST_RE);
      if (listMatch) {
        var marker = listMatch[2];
        if (/[-*+]/.test(marker)) return true;
        if (parseInt(marker, 10) === 1) return true;
      }
      return false;
    }

    function parseBlocks(blockLines) {
      var html = [];
      var i = 0;
      while (i < blockLines.length) {
        var line = blockLines[i];
        if (isBlank(line)) { i++; continue; }

        // 圍欄程式碼
        var fenceMatch = line.match(MD_FENCE_RE);
        if (fenceMatch) {
          var fenceChar = fenceMatch[1].charAt(0);
          var fenceLen = fenceMatch[1].length;
          var lang = fenceMatch[2] || '';
          var codeLines = [];
          i++;
          while (i < blockLines.length) {
            var closeMatch = blockLines[i].match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
            if (closeMatch && closeMatch[1].charAt(0) === fenceChar &&
                closeMatch[1].length >= fenceLen) {
              i++;
              break;
            }
            codeLines.push(blockLines[i]);
            i++;
          }
          html.push('<pre><code' +
            (lang ? ' class="language-' + escapeHtmlAttr(lang) + '"' : '') +
            '>' + escapeHtml(codeLines.join('\n')) +
            (codeLines.length ? '\n' : '') + '</code></pre>');
          continue;
        }

        // ATX 標題
        var atxMatch = line.match(MD_ATX_RE);
        if (atxMatch && (atxMatch[2] !== undefined ||
            /^ {0,3}#{1,6}[ \t]*$/.test(line))) {
          var level = atxMatch[1].length;
          var headingText = (atxMatch[2] || '').trim();
          var idAttr = o.headingIds === false
            ? '' : ' id="' + headingId(headingText) + '"';
          html.push('<h' + level + idAttr + '>' + inline(headingText) +
            '</h' + level + '>');
          i++;
          continue;
        }

        // 分隔線
        if (MD_HR_RE.test(line)) {
          html.push('<hr>');
          i++;
          continue;
        }

        // 表格：本行含 | 且下一行是對齊列
        if (line.indexOf('|') !== -1 && i + 1 < blockLines.length) {
          var alignments = parseTableAlignments(blockLines[i + 1]);
          var headerCells = splitTableRow(line);
          if (alignments && alignments.length === headerCells.length) {
            var rows = [];
            i += 2;
            while (i < blockLines.length && !isBlank(blockLines[i]) &&
                   blockLines[i].indexOf('|') !== -1) {
              rows.push(splitTableRow(blockLines[i]));
              i++;
            }
            var tableHtml = '<table>\n<thead>\n<tr>';
            headerCells.forEach(function (cell, idx) {
              tableHtml += '<th' +
                (alignments[idx] ? ' align="' + alignments[idx] + '"' : '') +
                '>' + inline(cell) + '</th>';
            });
            tableHtml += '</tr>\n</thead>\n<tbody>';
            rows.forEach(function (row) {
              tableHtml += '\n<tr>';
              for (var c = 0; c < headerCells.length; c++) {
                tableHtml += '<td' +
                  (alignments[c] ? ' align="' + alignments[c] + '"' : '') +
                  '>' + inline(row[c] || '') + '</td>';
              }
              tableHtml += '</tr>';
            });
            tableHtml += '\n</tbody>\n</table>';
            html.push(tableHtml);
            continue;
          }
        }

        // 引言
        if (MD_QUOTE_RE.test(line)) {
          var quoteLines = [];
          while (i < blockLines.length) {
            var qLine = blockLines[i];
            if (MD_QUOTE_RE.test(qLine)) {
              quoteLines.push(qLine.replace(MD_QUOTE_RE, ''));
              i++;
            } else if (!isBlank(qLine) && quoteLines.length > 0 &&
                       quoteLines[quoteLines.length - 1].trim() !== '' &&
                       !interruptsParagraph(qLine)) {
              quoteLines.push(qLine); // 懶惰續行
              i++;
            } else {
              break;
            }
          }
          html.push('<blockquote>\n' + parseBlocks(quoteLines).join('\n') +
            '\n</blockquote>');
          continue;
        }

        // 清單
        var listMatch = line.match(MD_LIST_RE);
        if (listMatch && listMatch[1].length < 4) {
          var listResult = parseList(blockLines, i);
          html.push(listResult.html);
          i = listResult.next;
          continue;
        }

        // 縮排程式碼
        if (/^( {4}|\t)/.test(line)) {
          var indented = [];
          while (i < blockLines.length &&
                 (/^( {4}|\t)/.test(blockLines[i]) || isBlank(blockLines[i]))) {
            indented.push(blockLines[i].replace(/^( {4}|\t)/, ''));
            i++;
          }
          while (indented.length > 0 &&
                 indented[indented.length - 1].trim() === '') {
            indented.pop();
          }
          html.push('<pre><code>' + escapeHtml(indented.join('\n')) +
            '\n</code></pre>');
          continue;
        }

        // 原始 HTML 區塊
        if (o.allowHtml && /^ {0,3}<[A-Za-z]/.test(line)) {
          var htmlLines = [];
          while (i < blockLines.length && !isBlank(blockLines[i])) {
            htmlLines.push(blockLines[i]);
            i++;
          }
          html.push(htmlLines.join('\n'));
          continue;
        }

        // 段落（可能變成 Setext 標題）
        var paraLines = [line.replace(/^\s+/, '')];
        i++;
        var setextLevel = 0;
        while (i < blockLines.length) {
          var nextLine = blockLines[i];
          if (isBlank(nextLine)) break;
          if (/^ {0,3}=+[ \t]*$/.test(nextLine)) {
            setextLevel = 1;
            i++;
            break;
          }
          if (/^ {0,3}-+[ \t]*$/.test(nextLine)) {
            setextLevel = 2;
            i++;
            break;
          }
          if (interruptsParagraph(nextLine)) break;
          // 表格起始（下一行是對齊列）也會打斷段落
          if (nextLine.indexOf('|') !== -1 &&
              i + 1 < blockLines.length &&
              parseTableAlignments(blockLines[i + 1])) {
            break;
          }
          paraLines.push(nextLine.replace(/^\s+/, ''));
          i++;
        }
        var paraText = paraLines.join('\n');
        if (setextLevel > 0) {
          var setextId = o.headingIds === false
            ? '' : ' id="' + headingId(paraText) + '"';
          html.push('<h' + setextLevel + setextId + '>' + inline(paraText) +
            '</h' + setextLevel + '>');
        } else {
          html.push('<p>' + inline(paraText) + '</p>');
        }
      }
      return html;
    }

    // 清單解析：回傳 { html, next }，next 為清單結束後的行索引。
    function parseList(blockLines, start) {
      var firstMatch = blockLines[start].match(MD_LIST_RE);
      var baseIndent = firstMatch[1].length;
      var ordered = /[0-9]/.test(firstMatch[2].charAt(0));
      var startNumber = ordered ? parseInt(firstMatch[2], 10) : 1;
      var bulletChar = ordered ? null : firstMatch[2];
      var items = [];
      var loose = false;
      var i = start;

      function isSameListMarker(match) {
        if (!match) return false;
        if (match[1].length !== baseIndent) return false;
        var markerOrdered = /[0-9]/.test(match[2].charAt(0));
        if (ordered !== markerOrdered) return false;
        if (!ordered && match[2] !== bulletChar) return false;
        return true;
      }

      while (i < blockLines.length) {
        var match = blockLines[i].match(MD_LIST_RE);
        if (!isSameListMarker(match)) break;
        var contentIndent = baseIndent + match[2].length + match[3].length;
        var itemLines = [match[4]];
        i++;
        while (i < blockLines.length) {
          var current = blockLines[i];
          if (isBlank(current)) {
            // 空行：窺看後面是同清單下一項、縮排內容，還是清單結束
            var j = i;
            while (j < blockLines.length && isBlank(blockLines[j])) j++;
            if (j >= blockLines.length) { i = j; break; }
            var afterMatch = blockLines[j].match(MD_LIST_RE);
            if (isSameListMarker(afterMatch)) {
              loose = true;
              i = j;
              break;
            }
            var afterIndent = blockLines[j].match(/^\s*/)[0].length;
            if (afterIndent >= contentIndent) {
              loose = true;
              for (var b = 0; b < j - i; b++) itemLines.push('');
              i = j;
              continue;
            }
            i = j;
            break;
          }
          var currentMatch = current.match(MD_LIST_RE);
          if (isSameListMarker(currentMatch)) break;
          var indent = current.match(/^\s*/)[0].length;
          if (indent >= contentIndent) {
            itemLines.push(current.slice(contentIndent));
            i++;
            continue;
          }
          if (MD_HR_RE.test(current)) break;
          // 未縮排的續行（懶惰）：併入目前項目段落
          if (itemLines.length > 0 &&
              itemLines[itemLines.length - 1].trim() !== '' &&
              !interruptsParagraph(current)) {
            itemLines.push(current.trim());
            i++;
            continue;
          }
          break;
        }
        items.push(itemLines);
      }

      var tag = ordered ? 'ol' : 'ul';
      var startAttr = ordered && startNumber !== 1
        ? ' start="' + startNumber + '"' : '';
      var itemHtml = items.map(function (itemLines) {
        var taskMatch = itemLines[0].match(/^\[( |x|X)\][ \t]+/);
        var checkbox = '';
        if (taskMatch) {
          checkbox = '<input type="checkbox" disabled' +
            (taskMatch[1].toLowerCase() === 'x' ? ' checked' : '') + '> ';
          itemLines = itemLines.slice();
          itemLines[0] = itemLines[0].slice(taskMatch[0].length);
        }
        var blocks = parseBlocks(itemLines);
        var inner;
        if (!loose && blocks.length > 0 &&
            blocks[0].indexOf('<p>') === 0) {
          // 緊湊清單：第一個段落不包 <p>
          blocks[0] = blocks[0].replace(/^<p>/, '').replace(/<\/p>$/, '');
          inner = blocks.join('\n');
        } else {
          inner = blocks.join('\n');
        }
        return '<li>' + checkbox + inner + '</li>';
      });
      return {
        html: '<' + tag + startAttr + '>\n' + itemHtml.join('\n') +
          '\n</' + tag + '>',
        next: i
      };
    }

    var blocks = parseBlocks(lines);
    return blocks.length ? blocks.join('\n') + '\n' : '';
  }

  // 擷取標題清單（目錄用）：[{ level, text, id }]
  function markdownHeadings(text) {
    var src = text == null ? '' : String(text);
    var lines = src.replace(/\r\n?/g, '\n').split('\n');
    var headings = [];
    var slugCounts = {};
    var inFence = null;
    for (var i = 0; i < lines.length; i++) {
      var fenceMatch = lines[i].match(MD_FENCE_RE);
      if (fenceMatch) {
        if (!inFence) inFence = fenceMatch[1].charAt(0);
        else if (fenceMatch[1].charAt(0) === inFence) inFence = null;
        continue;
      }
      if (inFence) continue;
      var atx = lines[i].match(MD_ATX_RE);
      var level = 0;
      var rawText = '';
      if (atx && atx[2] !== undefined) {
        level = atx[1].length;
        rawText = atx[2].trim();
      } else if (lines[i].trim() !== '' && i + 1 < lines.length &&
                 /^ {0,3}(=+|-+)[ \t]*$/.test(lines[i + 1]) &&
                 !MD_LIST_RE.test(lines[i])) {
        level = lines[i + 1].trim().charAt(0) === '=' ? 1 : 2;
        rawText = lines[i].trim();
        i++;
      }
      if (level > 0) {
        var plain = stripInline(rawText);
        var base = markdownSlug(plain);
        var count = (slugCounts[base] || 0) + 1;
        slugCounts[base] = count;
        headings.push({
          level: level,
          text: plain,
          id: count === 1 ? base : base + '-' + count
        });
      }
    }
    return headings;
  }

  var markdownApi = {
    toHtml: markdownToHtml,
    parse: markdownToHtml,
    headings: markdownHeadings,
    escapeHtml: escapeHtml,
    slugify: markdownSlug
  };

  // ------------------------------------------------------------------
  // 格式偵測與互轉
  // ------------------------------------------------------------------

  var FORMATS = [
    { id: 'json', name: 'JSON', extensions: ['json'], mime: 'application/json' },
    { id: 'json5', name: 'JSON5', extensions: ['json5'], mime: 'application/json5' },
    { id: 'csv', name: 'CSV', extensions: ['csv'], mime: 'text/csv' },
    { id: 'tsv', name: 'TSV', extensions: ['tsv'], mime: 'text/tab-separated-values' },
    { id: 'xml', name: 'XML', extensions: ['xml', 'svg', 'rss', 'atom'], mime: 'application/xml' },
    { id: 'yaml', name: 'YAML', extensions: ['yaml', 'yml'], mime: 'application/yaml' },
    { id: 'ini', name: 'INI', extensions: ['ini', 'cfg', 'conf'], mime: 'text/plain' },
    { id: 'toml', name: 'TOML', extensions: ['toml'], mime: 'application/toml' },
    { id: 'markdown', name: 'Markdown', extensions: ['md', 'markdown'], mime: 'text/markdown' }
  ];

  function formatByExtension(filename) {
    if (!filename) return null;
    var match = String(filename).toLowerCase().match(/\.([a-z0-9]+)$/);
    if (!match) return null;
    for (var i = 0; i < FORMATS.length; i++) {
      if (FORMATS[i].extensions.indexOf(match[1]) !== -1) return FORMATS[i].id;
    }
    return null;
  }

  /*
   * 依內容（與可選檔名）猜測格式，回傳格式 id 或 null。
   * 檔名副檔名優先；內容偵測依序檢查 XML / JSON / TOML / INI /
   * YAML / CSV / Markdown 的特徵。
   */
  function detectFormat(text, filename) {
    var byExt = formatByExtension(filename);
    if (byExt) return byExt;
    var src = text == null ? '' : String(text);
    var trimmed = src.replace(/^\uFEFF/, '').trim();
    if (trimmed === '') return null;
    if (/^<\?xml[\s>]/.test(trimmed) || /^<!DOCTYPE/i.test(trimmed) ||
        /^<[A-Za-z][\w:.-]*(\s[^>]*)?\/?>/.test(trimmed)) {
      return 'xml';
    }
    var first = trimmed.charAt(0);
    if (first === '{' || first === '[') {
      try {
        jsonParse(trimmed);
        return 'json';
      } catch (e) {
        try {
          json5Parse(trimmed);
          return 'json5';
        } catch (e2) {
          return 'json'; // 形狀像 JSON 但壞掉，仍回報 json 讓錯誤浮現
        }
      }
    }
    if (/^---(\s|$)/m.test(src) || /^[A-Za-z0-9_-]+:\s/m.test(src) ||
        /^\s*-\s+\S/m.test(src)) {
      // TOML 與 YAML 都可能有 key: / key =，用等號與表格標題區分
      if (/^\s*\[[A-Za-z0-9_.-]+\]\s*$/m.test(src) &&
          /^\s*[A-Za-z0-9_-]+\s*=/m.test(src)) {
        return 'toml';
      }
      if (/^[A-Za-z0-9_-]+:\s/m.test(src) || /^---/m.test(src)) return 'yaml';
    }
    if (/^\s*\[[^\]]+\]\s*$/m.test(src) && /=/.test(src)) return 'ini';
    if (/^\s*[A-Za-z0-9_-]+\s*=\s*\S/m.test(src)) return 'toml';
    var firstLines = src.split('\n').slice(0, 5);
    var commaLines = firstLines.filter(function (line) {
      return line.split(',').length >= 3;
    });
    if (commaLines.length >= 2) return 'csv';
    if (firstLines.some(function (line) {
      return line.split('\t').length >= 3;
    })) return 'tsv';
    if (/^#{1,6}\s/m.test(src) || /\[[^\]]+\]\([^)]+\)/.test(src)) {
      return 'markdown';
    }
    return null;
  }

  var PARSERS_BY_ID = {
    json: jsonApi,
    json5: json5Api,
    csv: csvApi,
    tsv: tsvApi,
    xml: xmlApi,
    yaml: yamlApi,
    ini: iniApi,
    toml: tomlApi,
    url: urlApi,
    querystring: querystringApi,
    markdown: markdownApi
  };

  // 依偵測（或 opts.format）解析，回傳 { format, value }。
  function parseAuto(text, opts) {
    var o = opts || {};
    var format = o.format || detectFormat(text, o.filename);
    if (!format || !PARSERS_BY_ID[format]) {
      throw makeError('parsers', '無法偵測資料格式，請指定 opts.format');
    }
    var value;
    if (format === 'markdown') value = markdownToHtml(text, o);
    else value = PARSERS_BY_ID[format].parse(text, o);
    return { format: format, value: value };
  }

  /*
   * 在可互轉的格式之間轉換（經由中間 JS 值）。
   * 支援 json/json5/yaml/toml/ini（物件類）、csv/tsv（表格類）、
   * xml（轉出時需物件，轉入時先 toObject）、markdown（僅轉出 HTML）。
   */
  function convertFormat(text, fromFormat, toFormat, opts) {
    var o = opts || {};
    if (!PARSERS_BY_ID[fromFormat]) {
      throw makeError('parsers', '不支援的來源格式：' + fromFormat);
    }
    if (!PARSERS_BY_ID[toFormat]) {
      throw makeError('parsers', '不支援的目標格式：' + toFormat);
    }
    if (fromFormat === toFormat) return String(text);
    if (toFormat === 'markdown') {
      throw makeError('parsers', '不支援轉換為 Markdown');
    }

    var value;
    if (fromFormat === 'markdown') {
      value = markdownToHtml(text, o);
      if (toFormat === 'json' || toFormat === 'json5') {
        return jsonStringify({ html: value }, { indent: 2 });
      }
      throw makeError('parsers', 'Markdown 只能轉換為 JSON（包成 html 欄位）');
    } else if (fromFormat === 'xml') {
      value = xmlToObject(xmlParse(text, o), o);
    } else if (fromFormat === 'csv' || fromFormat === 'tsv') {
      value = PARSERS_BY_ID[fromFormat].parse(text,
        Object.assign({}, o, { header: true, inferTypes: true }));
    } else {
      value = PARSERS_BY_ID[fromFormat].parse(text, o);
    }

    if (toFormat === 'json' || toFormat === 'json5') {
      return jsonStringify(value, { indent: o.indent == null ? 2 : o.indent });
    }
    if (toFormat === 'yaml') return yamlStringify(value, o);
    if (toFormat === 'toml') {
      if (!isPlainObject(value)) {
        throw makeError('parsers', '轉換為 TOML 需要物件型資料');
      }
      return tomlStringify(value, o);
    }
    if (toFormat === 'ini') {
      if (!isPlainObject(value)) {
        throw makeError('parsers', '轉換為 INI 需要物件型資料');
      }
      return iniStringify(value, o);
    }
    if (toFormat === 'csv' || toFormat === 'tsv') {
      if (!Array.isArray(value)) {
        throw makeError('parsers', '轉換為 ' + toFormat.toUpperCase() +
          ' 需要陣列型資料');
      }
      return PARSERS_BY_ID[toFormat].stringify(value, o);
    }
    if (toFormat === 'xml') {
      return objectToXml(value, o.rootName || 'root');
    }
    throw makeError('parsers', '不支援的轉換：' + fromFormat + ' → ' + toFormat);
  }

  // 普通物件 → XML 節點樹 → 字串（@attr 慣例與 xml.toObject 對應）。
  function objectToXml(value, rootName) {
    function buildElement(name, val) {
      var element = xmlNode('element', {
        name: name,
        prefix: null,
        localName: name,
        namespaceURI: null,
        attributes: {},
        attributeList: [],
        children: []
      });
      function addChild(child) {
        child.parent = element;
        element.children.push(child);
      }
      if (val === null || val === undefined) return element;
      if (Array.isArray(val)) {
        val.forEach(function (item) {
          var childEl = buildElement('item', item);
          childEl.children.forEach(addChild);
          if (childEl.children.length === 0 &&
              item !== null && typeof item !== 'object') {
            addChild(xmlNode('text', { value: String(item) }));
          }
        });
        return element;
      }
      if (isPlainObject(val)) {
        Object.keys(val).forEach(function (key) {
          var childVal = val[key];
          if (key.charAt(0) === '@') {
            var attrName = key.slice(1);
            setKey(element.attributes, attrName, String(childVal));
            element.attributeList.push({
              name: attrName, prefix: null, localName: attrName,
              value: String(childVal), namespaceURI: null
            });
          } else if (key === '#text') {
            addChild(xmlNode('text', { value: String(childVal) }));
          } else if (Array.isArray(childVal)) {
            childVal.forEach(function (item) {
              addChild(buildElement(key, item));
            });
          } else {
            addChild(buildElement(key, childVal));
          }
        });
        return element;
      }
      addChild(xmlNode('text', {
        value: val instanceof Date ? val.toISOString() : String(val)
      }));
      return element;
    }
    var doc = xmlNode('document', {
      children: [buildElement(rootName, value)],
      doctype: null
    });
    doc.children[0].parent = doc;
    return xmlStringify(doc, { indent: 2, declaration: true }) + '\n';
  }

  // ------------------------------------------------------------------
  // 對外 API
  // ------------------------------------------------------------------

  KOS.lang2.parsers = {
    json: jsonApi,
    json5: json5Api,
    csv: csvApi,
    tsv: tsvApi,
    xml: xmlApi,
    yaml: yamlApi,
    ini: iniApi,
    toml: tomlApi,
    url: urlApi,
    querystring: querystringApi,
    markdown: markdownApi,
    formats: FORMATS,
    detectFormat: detectFormat,
    parseAuto: parseAuto,
    convert: convertFormat
  };
})();
