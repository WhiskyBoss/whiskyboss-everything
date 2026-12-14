/* WhiskyBoss Lisp — 從零打造的 Lisp 方言直譯器（WhiskyBoss Everything #1002 / lang2 模組）
 * 特色：reader（有理數、關鍵字、向量、映射、字元、準引用）、詞彙作用域閉包、
 * 尾呼叫最佳化（trampoline）、defmacro 巨集系統、部分以 Lisp 本身寫成的標準函式庫、
 * REPL session 物件、步數上限與繁體中文錯誤訊息。零外部相依、headless 安全。
 * 公開 API：KOS.lang2.lisp（見檔案尾端）。 */
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';

  /* ============================== 基本型別 ============================== */

  // Lisp 錯誤：帶有原始碼位置與出錯表單（form）脈絡，訊息為繁體中文。
  function LispError(message, form, line, col) {
    this.name = 'LispError';
    this.message = message;
    this.form = form || null;      // 出錯的表單（Lisp 資料）或 null
    this.line = (typeof line === 'number') ? line : null;
    this.col = (typeof col === 'number') ? col : null;
    this.value = null;             // (throw v) 拋出的 Lisp 值
    this.isThrow = false;
    if (Error.captureStackTrace) Error.captureStackTrace(this, LispError);
  }
  LispError.prototype = Object.create(Error.prototype);
  LispError.prototype.constructor = LispError;
  LispError.prototype.toString = function () {
    var s = 'Lisp 錯誤：' + this.message;
    if (this.line !== null) s += '（第 ' + this.line + ' 行，第 ' + this.col + ' 欄）';
    if (this.form) s += '\n  出錯表單：' + truncate(writeString(this.form), 160);
    return s;
  };

  function truncate(s, n) {
    s = String(s);
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  // 符號（interned：同名符號永遠是同一個物件，可用 === 比較）
  var symbolTable = new Map();
  function KlSymbol(name) { this.name = name; }
  KlSymbol.prototype.toString = function () { return this.name; };
  function sym(name) {
    var s = symbolTable.get(name);
    if (!s) { s = new KlSymbol(name); symbolTable.set(name, s); }
    return s;
  }
  function isSymbol(v) { return v instanceof KlSymbol; }

  // 關鍵字 :foo（同樣 interned；可當函式用來查映射表，如 (:name person)）
  var keywordTable = new Map();
  function KlKeyword(name) { this.name = name; }
  KlKeyword.prototype.toString = function () { return ':' + this.name; };
  function keyword(name) {
    var k = keywordTable.get(name);
    if (!k) { k = new KlKeyword(name); keywordTable.set(name, k); }
    return k;
  }
  function isKeyword(v) { return v instanceof KlKeyword; }

  // 字元 #\a、#\space
  function KlChar(ch) { this.ch = ch; }
  KlChar.prototype.toString = function () { return '#\\' + charName(this.ch); };
  function charName(ch) {
    if (ch === ' ') return 'space';
    if (ch === '\n') return 'newline';
    if (ch === '\t') return 'tab';
    if (ch === '\r') return 'return';
    return ch;
  }
  function isChar(v) { return v instanceof KlChar; }

  // cons cell（配對）：串列由 Pair 鏈結而成，以 NIL 結尾
  function Pair(car, cdr) {
    this.car = car;
    this.cdr = cdr;
    this.line = null;  // reader 填入的來源位置（供錯誤訊息使用）
    this.col = null;
  }
  function isPair(v) { return v instanceof Pair; }
  function cons(a, b) { return new Pair(a, b); }

  // 空串列 / nil 單例
  function KlNil() {}
  KlNil.prototype.toString = function () { return 'nil'; };
  var NIL = new KlNil();
  function isNil(v) { return v === NIL; }

  // 向量 [1 2 3]：可變、隨機存取
  function KlVector(items) { this.items = items || []; }
  function isVector(v) { return v instanceof KlVector; }

  // 映射表 {:a 1}：以「型別標籤 + 列印形式」為雜湊鍵，保留原始鍵物件
  function KlMap() { this.entries = new Map(); } // hashKey -> {key, value}
  function isMap(v) { return v instanceof KlMap; }
  function hashKeyOf(v) {
    if (v === NIL) return 'nil:';
    if (v === true) return 'bool:t';
    if (v === false) return 'bool:f';
    if (typeof v === 'number') return 'num:' + v;
    if (typeof v === 'string') return 'str:' + v;
    if (isSymbol(v)) return 'sym:' + v.name;
    if (isKeyword(v)) return 'kw:' + v.name;
    if (isChar(v)) return 'char:' + v.ch;
    if (v instanceof Rational) return 'rat:' + v.num + '/' + v.den;
    return 'obj:' + writeString(v); // 串列/向量等以結構為鍵（較慢但正確）
  }
  function mapGet(map, key, fallback) {
    var e = map.entries.get(hashKeyOf(key));
    return e ? e.value : (fallback === undefined ? NIL : fallback);
  }
  function mapPut(map, key, value) {
    map.entries.set(hashKeyOf(key), { key: key, value: value });
    return map;
  }
  function mapClone(map) {
    var m = new KlMap();
    map.entries.forEach(function (e, hk) { m.entries.set(hk, { key: e.key, value: e.value }); });
    return m;
  }

  /* ============================== 有理數（rationals-lite） ==============================
   * 整數與整數的運算保持精確：(/ 1 3) => 1/3，(+ 1/3 1/6) => 1/2。
   * 一旦混入浮點數，結果退化為浮點數。分母為 1 時自動化簡回整數。 */
  function gcdInt(a, b) {
    a = Math.abs(a); b = Math.abs(b);
    while (b) { var t = a % b; a = b; b = t; }
    return a || 1;
  }
  function Rational(num, den) {
    if (den === 0) throw new LispError('有理數分母不可為零');
    if (den < 0) { num = -num; den = -den; }
    var g = gcdInt(num, den);
    this.num = num / g;
    this.den = den / g;
  }
  Rational.prototype.toString = function () { return this.num + '/' + this.den; };
  Rational.prototype.toFloat = function () { return this.num / this.den; };
  function makeRational(num, den) {
    var r = new Rational(num, den);
    return r.den === 1 ? r.num : r;
  }
  function isRational(v) { return v instanceof Rational; }
  function isNumber(v) { return typeof v === 'number' || v instanceof Rational; }
  function isExact(v) {
    return v instanceof Rational || (typeof v === 'number' && Number.isInteger(v));
  }
  function toFloat(v) { return v instanceof Rational ? v.toFloat() : v; }
  function toRational(v) {
    if (v instanceof Rational) return v;
    return new Rational(v, 1); // 呼叫端須先確認 v 為整數
  }
  // 二元精確運算：op 為 '+','-','*','/'
  function rationalOp(op, a, b) {
    var x = toRational(a), y = toRational(b);
    if (op === '+') return makeRational(x.num * y.den + y.num * x.den, x.den * y.den);
    if (op === '-') return makeRational(x.num * y.den - y.num * x.den, x.den * y.den);
    if (op === '*') return makeRational(x.num * y.num, x.den * y.den);
    if (op === '/') {
      if (y.num === 0) throw new LispError('除以零');
      return makeRational(x.num * y.den, x.den * y.num);
    }
    throw new LispError('未知的有理數運算：' + op);
  }
  function numericCompare(a, b) {
    // 回傳 -1 / 0 / 1；精確數之間用交叉相乘避免浮點誤差
    if (isExact(a) && isExact(b)) {
      var x = toRational(a), y = toRational(b);
      var lhs = x.num * y.den, rhs = y.num * x.den;
      return lhs < rhs ? -1 : (lhs > rhs ? 1 : 0);
    }
    var fa = toFloat(a), fb = toFloat(b);
    return fa < fb ? -1 : (fa > fb ? 1 : 0);
  }

  /* ============================== 串列工具 ============================== */

  function arrayToList(arr, tail) {
    var result = (tail === undefined) ? NIL : tail;
    for (var i = arr.length - 1; i >= 0; i--) result = new Pair(arr[i], result);
    return result;
  }
  // 將串列轉成 JS 陣列；improper list（點對結尾）預設拋錯，allowTail 時回傳 {items, tail}
  function listToArray(list, formForError) {
    var items = [];
    var cur = list;
    while (isPair(cur)) { items.push(cur.car); cur = cur.cdr; }
    if (cur !== NIL) {
      throw new LispError('預期正規串列（以 nil 結尾），但結尾是 ' + writeString(cur), formForError || list);
    }
    return items;
  }
  function listParts(list) {
    var items = [], cur = list;
    while (isPair(cur)) { items.push(cur.car); cur = cur.cdr; }
    return { items: items, tail: cur };
  }
  function listLength(list, formForError) {
    var n = 0, cur = list;
    while (isPair(cur)) { n++; cur = cur.cdr; }
    if (cur !== NIL) throw new LispError('length 需要正規串列', formForError || list);
    return n;
  }
  function isProperList(v) {
    var cur = v;
    while (isPair(cur)) cur = cur.cdr;
    return cur === NIL;
  }
  // 序列抽象：串列、向量、字串皆可轉成 JS 陣列（字串轉字元陣列）
  function seqToArray(v, formForError) {
    if (v === NIL) return [];
    if (isPair(v)) return listToArray(v, formForError);
    if (isVector(v)) return v.items.slice();
    if (typeof v === 'string') {
      var out = [];
      for (var i = 0; i < v.length; i++) out.push(new KlChar(v[i]));
      return out;
    }
    throw new LispError('預期序列（串列／向量／字串），但得到 ' + typeName(v) + ' ' + writeString(v), formForError);
  }

  function typeName(v) {
    if (v === NIL) return 'nil';
    if (v === true || v === false) return 'boolean';
    if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'float';
    if (v instanceof Rational) return 'rational';
    if (typeof v === 'string') return 'string';
    if (isSymbol(v)) return 'symbol';
    if (isKeyword(v)) return 'keyword';
    if (isChar(v)) return 'character';
    if (isPair(v)) return 'pair';
    if (isVector(v)) return 'vector';
    if (isMap(v)) return 'map';
    if (v instanceof Closure) return 'procedure';
    if (v instanceof Builtin) return 'procedure';
    if (v instanceof Macro) return 'macro';
    return 'unknown';
  }
  function truthy(v) { return v !== false && v !== NIL; } // 只有 #f 與 nil 為假

  /* ============================== 相等性 ============================== */

  function eqValues(a, b) {
    if (a === b) return true;
    if (isNumber(a) && isNumber(b)) return numericCompare(a, b) === 0;
    if (isChar(a) && isChar(b)) return a.ch === b.ch;
    return false;
  }
  function equalValues(a, b) {
    if (eqValues(a, b)) return true;
    if (isPair(a) && isPair(b)) {
      return equalValues(a.car, b.car) && equalValues(a.cdr, b.cdr);
    }
    if (isVector(a) && isVector(b)) {
      if (a.items.length !== b.items.length) return false;
      for (var i = 0; i < a.items.length; i++) {
        if (!equalValues(a.items[i], b.items[i])) return false;
      }
      return true;
    }
    if (isMap(a) && isMap(b)) {
      if (a.entries.size !== b.entries.size) return false;
      var ok = true;
      a.entries.forEach(function (e, hk) {
        var other = b.entries.get(hk);
        if (!other || !equalValues(e.value, other.value)) ok = false;
      });
      return ok;
    }
    return false;
  }

  /* ============================== 列印（printer） ==============================
   * writeString：可被 reader 讀回的表示法（字串加引號、字元 #\a）。
   * displayString：給人看的表示法（字串不加引號）。 */
  function escapeString(s) {
    return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
      .replace(/\n/g, '\\n').replace(/\t/g, '\\t').replace(/\r/g, '\\r');
  }
  function writeString(v) { return printValue(v, false); }
  function displayString(v) { return printValue(v, true); }
  function printValue(v, display) {
    if (v === NIL) return 'nil';
    if (v === true) return '#t';
    if (v === false) return '#f';
    if (typeof v === 'number') {
      if (Number.isNaN(v)) return '+nan.0';
      if (v === Infinity) return '+inf.0';
      if (v === -Infinity) return '-inf.0';
      return String(v);
    }
    if (v instanceof Rational) return v.num + '/' + v.den;
    if (typeof v === 'string') return display ? v : '"' + escapeString(v) + '"';
    if (isSymbol(v)) return v.name;
    if (isKeyword(v)) return ':' + v.name;
    if (isChar(v)) return display ? v.ch : '#\\' + charName(v.ch);
    if (isPair(v)) {
      // 引用縮寫：(quote x) 印成 'x、(quasiquote x) 印成 `x、(unquote x) 印成 ,x
      if (isSymbol(v.car) && isPair(v.cdr) && v.cdr.cdr === NIL) {
        var abbrev = {
          'quote': "'", 'quasiquote': '`',
          'unquote': ',', 'unquote-splicing': ',@'
        }[v.car.name];
        if (abbrev) return abbrev + printValue(v.cdr.car, display);
      }
      var parts = [];
      var cur = v;
      while (isPair(cur)) { parts.push(printValue(cur.car, display)); cur = cur.cdr; }
      if (cur !== NIL) parts.push('.'), parts.push(printValue(cur, display));
      return '(' + parts.join(' ') + ')';
    }
    if (isVector(v)) {
      return '[' + v.items.map(function (x) { return printValue(x, display); }).join(' ') + ']';
    }
    if (isMap(v)) {
      var entries = [];
      v.entries.forEach(function (e) {
        entries.push(printValue(e.key, display) + ' ' + printValue(e.value, display));
      });
      return '{' + entries.join(' ') + '}';
    }
    if (v instanceof Closure) return '#<procedure' + (v.name ? ' ' + v.name : '') + '>';
    if (v instanceof Builtin) return '#<builtin ' + v.name + '>';
    if (v instanceof Macro) return '#<macro' + (v.name ? ' ' + v.name : '') + '>';
    if (v === undefined) return '#<undefined>';
    return '#<' + typeName(v) + '>';
  }

  /* ============================== Reader ==============================
   * 語法一覽：
   *   數字   42  -7  3.14  1e10  3/4（有理數）  #xFF  #b1010  #o17  +inf.0
   *   字串   "你好\n"（支援 \\ \" \n \t \r \uXXXX）
   *   符號   foo  foo-bar  +  <=  set!  *global*
   *   關鍵字 :name
   *   字元   #\a  #\space  #\newline
   *   布林   #t #f（亦可寫 true / false）；nil 為空串列
   *   串列   (1 2 3)  (1 . 2) 點對
   *   向量   [1 2 3]；映射 {:a 1 :b 2}
   *   引用   'x  `x  ,x  ,@x（quote / quasiquote / unquote / unquote-splicing）
   *   註解   ; 行註解、#| 區塊註解（可巢狀）|#、#; 表單註解 */
  var DELIMITERS = ' \t\r\n()[]{}";\'`,';

  function Reader(src) {
    this.src = String(src);
    this.pos = 0;
    this.line = 1;
    this.col = 1;
  }
  Reader.prototype.eof = function () { return this.pos >= this.src.length; };
  Reader.prototype.peek = function (offset) {
    return this.src[this.pos + (offset || 0)] || '';
  };
  Reader.prototype.advance = function () {
    var ch = this.src[this.pos++];
    if (ch === '\n') { this.line++; this.col = 1; } else { this.col++; }
    return ch;
  };
  Reader.prototype.error = function (msg) {
    return new LispError(msg, null, this.line, this.col);
  };
  Reader.prototype.skipWhitespaceAndComments = function () {
    for (;;) {
      var ch = this.peek();
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f') {
        this.advance();
      } else if (ch === ';') {
        while (!this.eof() && this.peek() !== '\n') this.advance();
      } else if (ch === '#' && this.peek(1) === '|') {
        this.skipBlockComment();
      } else if (ch === '#' && this.peek(1) === ';') {
        this.advance(); this.advance();
        this.skipWhitespaceAndComments();
        if (this.eof()) throw this.error('#; 之後缺少要註解掉的表單');
        this.readDatum(); // 讀掉並丟棄
      } else {
        return;
      }
    }
  };
  Reader.prototype.skipBlockComment = function () {
    var startLine = this.line;
    this.advance(); this.advance(); // #|
    var depth = 1;
    while (!this.eof() && depth > 0) {
      if (this.peek() === '#' && this.peek(1) === '|') {
        depth++; this.advance(); this.advance();
      } else if (this.peek() === '|' && this.peek(1) === '#') {
        depth--; this.advance(); this.advance();
      } else {
        this.advance();
      }
    }
    if (depth > 0) throw new LispError('區塊註解 #| 未結束（始於第 ' + startLine + ' 行）', null, this.line, this.col);
  };
  Reader.prototype.readAll = function () {
    var forms = [];
    for (;;) {
      this.skipWhitespaceAndComments();
      if (this.eof()) return forms;
      forms.push(this.readDatum());
    }
  };
  Reader.prototype.readDatum = function () {
    this.skipWhitespaceAndComments();
    if (this.eof()) throw this.error('預期一個表單，但已到輸入結尾');
    var line = this.line, col = this.col;
    var ch = this.peek();
    var result;
    if (ch === '(') result = this.readList('(', ')');
    else if (ch === '[') result = this.readVector();
    else if (ch === '{') result = this.readMap();
    else if (ch === ')' || ch === ']' || ch === '}') {
      throw this.error('多餘的右括號「' + ch + '」');
    } else if (ch === '"') result = this.readString();
    else if (ch === '\'') { this.advance(); result = arrayToList([sym('quote'), this.readDatum()]); }
    else if (ch === '`') { this.advance(); result = arrayToList([sym('quasiquote'), this.readDatum()]); }
    else if (ch === ',') {
      this.advance();
      if (this.peek() === '@') {
        this.advance();
        result = arrayToList([sym('unquote-splicing'), this.readDatum()]);
      } else {
        result = arrayToList([sym('unquote'), this.readDatum()]);
      }
    } else if (ch === '#' && this.peek(1) === '\\') result = this.readChar();
    else if (ch === '#' && this.peek(1) === '(') {
      this.advance(); // #  ; #(...) 向量字面值
      result = new KlVector(listToArray(this.readList('(', ')')));
    } else result = this.readAtom();
    if (isPair(result) && result.line === null) { result.line = line; result.col = col; }
    return result;
  };
  Reader.prototype.readList = function (open, close) {
    this.advance(); // (
    var items = [];
    var tail = NIL;
    for (;;) {
      this.skipWhitespaceAndComments();
      if (this.eof()) throw this.error('串列未結束：缺少「' + close + '」');
      if (this.peek() === close) { this.advance(); break; }
      // 點對記法 (a b . tail)
      if (this.peek() === '.' && DELIMITERS.indexOf(this.peek(1)) >= 0) {
        if (items.length === 0) throw this.error('點對記法的「.」之前至少需要一個元素');
        this.advance();
        tail = this.readDatum();
        this.skipWhitespaceAndComments();
        if (this.peek() !== close) throw this.error('點對記法「.」之後只能有一個尾端值');
        this.advance();
        break;
      }
      items.push(this.readDatum());
    }
    return arrayToList(items, tail);
  };
  Reader.prototype.readVector = function () {
    this.advance(); // [
    var items = [];
    for (;;) {
      this.skipWhitespaceAndComments();
      if (this.eof()) throw this.error('向量未結束：缺少「]」');
      if (this.peek() === ']') { this.advance(); break; }
      items.push(this.readDatum());
    }
    return new KlVector(items);
  };
  Reader.prototype.readMap = function () {
    this.advance(); // {
    var items = [];
    for (;;) {
      this.skipWhitespaceAndComments();
      if (this.eof()) throw this.error('映射表未結束：缺少「}」');
      if (this.peek() === '}') { this.advance(); break; }
      items.push(this.readDatum());
    }
    if (items.length % 2 !== 0) {
      throw this.error('映射表字面值需要偶數個表單（鍵 值 鍵 值…），但得到 ' + items.length + ' 個');
    }
    // 注意：此處鍵值尚未求值；求值器會逐一求值後組裝（見 evalLoop 的 KlMap 分支）。
    // 為了讓 quote 能保留原樣，我們把未求值的鍵值對暫存在 entries 中。
    var map = new KlMap();
    for (var i = 0; i < items.length; i += 2) mapPut(map, items[i], items[i + 1]);
    map.isLiteral = true;
    return map;
  };
  Reader.prototype.readString = function () {
    this.advance(); // "
    var out = '';
    for (;;) {
      if (this.eof()) throw this.error('字串未結束：缺少結尾引號');
      var ch = this.advance();
      if (ch === '"') return out;
      if (ch === '\\') {
        if (this.eof()) throw this.error('字串跳脫字元未結束');
        var esc = this.advance();
        if (esc === 'n') out += '\n';
        else if (esc === 't') out += '\t';
        else if (esc === 'r') out += '\r';
        else if (esc === '0') out += '\0';
        else if (esc === '\\') out += '\\';
        else if (esc === '"') out += '"';
        else if (esc === 'u') {
          var hex = '';
          for (var i = 0; i < 4; i++) {
            if (this.eof() || !/[0-9a-fA-F]/.test(this.peek())) {
              throw this.error('\\u 之後需要 4 位十六進位數字');
            }
            hex += this.advance();
          }
          out += String.fromCharCode(parseInt(hex, 16));
        } else {
          throw this.error('未知的字串跳脫序列「\\' + esc + '」');
        }
      } else {
        out += ch;
      }
    }
  };
  Reader.prototype.readChar = function () {
    this.advance(); this.advance(); // #\
    if (this.eof()) throw this.error('#\\ 之後缺少字元');
    var first = this.advance();
    // 若後面接著字母，可能是具名字元（space/newline/tab/return）或錯誤
    var name = first;
    while (!this.eof() && /[a-zA-Z]/.test(this.peek()) && /[a-zA-Z]/.test(first)) {
      name += this.advance();
    }
    if (name.length === 1) return new KlChar(first);
    var named = { space: ' ', newline: '\n', tab: '\t', return: '\r' };
    if (Object.prototype.hasOwnProperty.call(named, name)) return new KlChar(named[name]);
    throw this.error('未知的字元名稱「#\\' + name + '」（可用 space/newline/tab/return 或單一字元）');
  };
  Reader.prototype.readAtom = function () {
    var startLine = this.line, startCol = this.col;
    var token = '';
    while (!this.eof() && DELIMITERS.indexOf(this.peek()) < 0) token += this.advance();
    if (token === '') throw this.error('無法辨識的字元「' + this.peek() + '」');
    return parseAtomToken(token, startLine, startCol);
  };

  function parseAtomToken(token, line, col) {
    if (token === '#t' || token === '#true' || token === 'true') return true;
    if (token === '#f' || token === '#false' || token === 'false') return false;
    if (token === 'nil' || token === '#nil') return NIL;
    if (token === '+inf.0') return Infinity;
    if (token === '-inf.0') return -Infinity;
    if (token === '+nan.0') return NaN;
    if (token[0] === ':' && token.length > 1) {
      if (!/^[^\s()[\]{}";'`,]+$/.test(token.slice(1))) {
        throw new LispError('不合法的關鍵字「' + token + '」', null, line, col);
      }
      return keyword(token.slice(1));
    }
    if (token[0] === '#') {
      var radixMatch = /^#([xXbBoO])([0-9a-fA-F]+)$/.exec(token);
      if (radixMatch) {
        var radix = { x: 16, b: 2, o: 8 }[radixMatch[1].toLowerCase()];
        var val = parseInt(radixMatch[2], radix);
        if (Number.isNaN(val)) throw new LispError('不合法的進位數字「' + token + '」', null, line, col);
        return val;
      }
      throw new LispError('未知的 # 語法「' + token + '」', null, line, col);
    }
    var rationalMatch = /^([+-]?\d+)\/(\d+)$/.exec(token);
    if (rationalMatch) {
      var den = parseInt(rationalMatch[2], 10);
      if (den === 0) throw new LispError('有理數分母不可為零：「' + token + '」', null, line, col);
      return makeRational(parseInt(rationalMatch[1], 10), den);
    }
    if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(token) && /\d/.test(token)) {
      return parseFloat(token);
    }
    if (/^[+-]?\d+\//.test(token)) {
      throw new LispError('不合法的有理數「' + token + '」', null, line, col);
    }
    return sym(token);
  }

  function readString(src) {
    var reader = new Reader(src);
    var forms = reader.readAll();
    if (forms.length === 0) throw new LispError('read：輸入為空，沒有可讀取的表單');
    if (forms.length > 1) throw new LispError('read：預期單一表單，但輸入含有 ' + forms.length + ' 個');
    return forms[0];
  }
  function readAllForms(src) {
    return new Reader(src).readAll();
  }

  /* ============================== 環境（詞彙作用域） ============================== */

  function Env(parent) {
    this.parent = parent || null;
    this.vars = new Map();
  }
  Env.prototype.define = function (name, value) {
    this.vars.set(name, value);
    return value;
  };
  Env.prototype.findEnv = function (name) {
    var env = this;
    while (env) {
      if (env.vars.has(name)) return env;
      env = env.parent;
    }
    return null;
  };
  Env.prototype.has = function (name) { return this.findEnv(name) !== null; };
  Env.prototype.lookup = function (name, form) {
    var env = this.findEnv(name);
    if (!env) {
      var hint = suggestName(this, name);
      throw new LispError(
        '未綁定的變數：' + name + (hint ? '（你是不是想寫「' + hint + '」？）' : '（拼字錯誤，或忘了先 define？）'),
        form);
    }
    return env.vars.get(name);
  };
  Env.prototype.set = function (name, value, form) {
    var env = this.findEnv(name);
    if (!env) throw new LispError('set! 找不到變數「' + name + '」：尚未 define 過', form);
    env.vars.set(name, value);
    return value;
  };
  Env.prototype.allNames = function () {
    var names = new Set();
    var env = this;
    while (env) {
      env.vars.forEach(function (_v, k) { names.add(k); });
      env = env.parent;
    }
    return Array.from(names);
  };
  // 簡單編輯距離，給未綁定變數提供「你是不是想寫…」提示
  function editDistance(a, b) {
    var prev = [], cur = [], i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur[0] = i;
      for (j = 1; j <= b.length; j++) {
        cur[j] = Math.min(
          prev[j] + 1,
          cur[j - 1] + 1,
          prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      var tmp = prev; prev = cur; cur = tmp;
    }
    return prev[b.length];
  }
  function suggestName(env, name) {
    var best = null, bestDist = 3; // 只提示距離 <= 2 的名字
    env.allNames().forEach(function (candidate) {
      if (Math.abs(candidate.length - name.length) > 2) return;
      var d = editDistance(name, candidate);
      if (d < bestDist) { bestDist = d; best = candidate; }
    });
    return best;
  }

  /* ============================== 函式 / 巨集 / 內建函式 ============================== */

  function Closure(params, body, env, name) {
    this.params = params; // parseParams 的結果 {fixed:[pattern...], rest:pattern|null}
    this.body = body;     // 表單陣列（至少一個）
    this.env = env;       // 定義時的環境（詞彙作用域）
    this.name = name || null;
    this.doc = null;
  }
  function Macro(closure, name) {
    this.closure = closure;
    this.name = name || null;
  }
  function Builtin(name, impl, minArity, maxArity, doc) {
    this.name = name;
    this.impl = impl;                 // function(argsArray, ctx, form) -> value
    this.minArity = minArity;
    this.maxArity = maxArity;         // Infinity 表示不限
    this.doc = doc || null;
  }
  function isProcedure(v) { return v instanceof Closure || v instanceof Builtin; }

  /* 參數規格解析，支援：
   *   (lambda (a b) ...)        串列參數
   *   (fn [a b] ...)            向量參數
   *   (lambda (a . rest) ...)   點對 rest
   *   (fn [a & rest] ...)       & rest
   *   (lambda args ...)         單一符號接收全部引數串列
   *   (fn [[a b] {:keys [x]}] ...) 解構參數 */
  function parseParams(spec, form) {
    if (isSymbol(spec)) return { fixed: [], rest: spec };
    var items, tail = NIL;
    if (isVector(spec)) items = spec.items.slice();
    else if (isPair(spec) || spec === NIL) {
      var parts = listParts(spec);
      items = parts.items;
      tail = parts.tail;
    } else {
      throw new LispError('參數表必須是串列、向量或符號，但得到 ' + writeString(spec), form);
    }
    var fixed = [], rest = null;
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (isSymbol(item) && (item.name === '&' || item.name === '.')) {
        if (i !== items.length - 2) {
          throw new LispError('「&」之後只能有一個 rest 參數', form);
        }
        rest = items[i + 1];
        break;
      }
      fixed.push(item);
    }
    if (tail !== NIL) {
      if (rest) throw new LispError('rest 參數重複指定', form);
      rest = tail;
    }
    fixed.forEach(function (p) { validatePattern(p, form); });
    if (rest) validatePattern(rest, form);
    return { fixed: fixed, rest: rest };
  }
  function validatePattern(pattern, form) {
    if (isSymbol(pattern)) {
      if (pattern.name === 'nil' || pattern.name === 'true' || pattern.name === 'false') {
        throw new LispError('不可將「' + pattern.name + '」用作變數名', form);
      }
      return;
    }
    if (isVector(pattern) || isPair(pattern) || pattern === NIL) {
      var items = isVector(pattern) ? pattern.items : listParts(pattern).items;
      items.forEach(function (p) {
        if (!(isSymbol(p) && (p.name === '&' || p.name === ':as'))) validatePattern(p, form);
      });
      return;
    }
    if (isMap(pattern)) return; // 映射解構，綁定時再檢查
    throw new LispError('不合法的綁定樣式：' + writeString(pattern), form);
  }
  // 解構綁定：將 value 依 pattern 綁進 env
  function bindPattern(pattern, value, env, form) {
    if (isSymbol(pattern)) {
      if (pattern.name !== '_') env.define(pattern.name, value);
      return;
    }
    if (isVector(pattern) || isPair(pattern) || pattern === NIL) {
      var items = isVector(pattern) ? pattern.items.slice() : listToArray(pattern, form);
      var seq = seqToArray(value, form);
      for (var i = 0; i < items.length; i++) {
        var item = items[i];
        if (isSymbol(item) && item.name === '&') {
          bindPattern(items[i + 1], arrayToList(seq.slice(i)), env, form);
          return;
        }
        if (isKeyword(item) && item.name === 'as') {
          bindPattern(items[i + 1], value, env, form);
          return;
        }
        bindPattern(item, i < seq.length ? seq[i] : NIL, env, form);
      }
      return;
    }
    if (isMap(pattern)) {
      if (!isMap(value)) {
        throw new LispError('映射解構需要映射表，但得到 ' + typeName(value), form);
      }
      pattern.entries.forEach(function (entry) {
        var k = entry.key, v = entry.value;
        if (isKeyword(k) && k.name === 'keys') {
          // {:keys [name age]}：以同名關鍵字查值
          var names = isVector(v) ? v.items : listToArray(v, form);
          names.forEach(function (n) {
            if (!isSymbol(n)) throw new LispError(':keys 內必須是符號', form);
            env.define(n.name, mapGet(value, keyword(n.name)));
          });
        } else if (isKeyword(k) && k.name === 'as') {
          bindPattern(v, value, env, form);
        } else if (isSymbol(k)) {
          // {local-name :key}：v 是要查的鍵（關鍵字或符號轉關鍵字）
          var lookupKey = isKeyword(v) ? v : (isSymbol(v) ? keyword(v.name) : v);
          env.define(k.name, mapGet(value, lookupKey));
        } else {
          throw new LispError('不合法的映射解構樣式：' + writeString(pattern), form);
        }
      });
      return;
    }
    throw new LispError('不合法的綁定樣式：' + writeString(pattern), form);
  }
  function bindParams(params, args, env, form, fnName) {
    var label = fnName ? '函式「' + fnName + '」' : '匿名函式';
    if (!params.rest && args.length !== params.fixed.length) {
      throw new LispError(label + '需要 ' + params.fixed.length + ' 個引數，但得到 ' + args.length + ' 個', form);
    }
    if (params.rest && args.length < params.fixed.length) {
      throw new LispError(label + '至少需要 ' + params.fixed.length + ' 個引數，但得到 ' + args.length + ' 個', form);
    }
    for (var i = 0; i < params.fixed.length; i++) {
      bindPattern(params.fixed[i], args[i], env, form);
    }
    if (params.rest) {
      bindPattern(params.rest, arrayToList(args.slice(params.fixed.length)), env, form);
    }
  }
  function makeClosure(paramsSpec, bodyForms, env, name, form) {
    var body = bodyForms.length ? bodyForms : [NIL];
    // 允許 docstring：(define (f x) "說明" body...) —— 僅當後面還有表單時
    var doc = null;
    if (body.length > 1 && typeof body[0] === 'string') {
      doc = body[0];
      body = body.slice(1);
    }
    var closure = new Closure(parseParams(paramsSpec, form), body, env, name);
    closure.doc = doc;
    return closure;
  }

  /* ============================== 求值器（trampoline 尾呼叫最佳化） ==============================
   * evalLoop 是核心迴圈：尾位置的表單（if 分支、let/begin 最後一式、
   * 函式呼叫的函式本體最後一式…）不會遞迴呼叫 JS，而是改寫 expr/env 後
   * 繼續迴圈，因此尾遞迴深度不受 JS 堆疊限制（100k 次以上沒問題）。
   * 非尾遞迴仍會使用 JS 堆疊，過深時轉成友善的中文錯誤。 */

  function tick(ctx, form) {
    ctx.steps++;
    if (ctx.steps > ctx.limit) {
      throw new LispError(
        '已超過步數上限（' + ctx.limit + ' 步）：程式可能陷入無窮迴圈。' +
        '可用 createSession({stepLimit: …}) 調高上限', form);
    }
  }
  function evalLoop(expr, env, ctx) {
    try {
      return evalLoopInner(expr, env, ctx);
    } catch (err) {
      if (err instanceof LispError) {
        if (!err.form && isPair(expr)) {
          err.form = expr;
          if (err.line === null && expr.line !== null) { err.line = expr.line; err.col = expr.col; }
        }
        throw err;
      }
      if (err instanceof RangeError) {
        throw new LispError(
          '遞迴太深，JS 堆疊溢位：請改寫成尾遞迴（尾呼叫有最佳化，不受堆疊限制）' +
          '或使用累加器參數', isPair(expr) ? expr : null);
      }
      throw err;
    }
  }
  // 求值除最後一個以外的所有表單（尾位置由呼叫端在迴圈中接續）
  function evalBodyButLast(forms, env, ctx) {
    for (var i = 0; i < forms.length - 1; i++) evalLoop(forms[i], env, ctx);
  }
  // 求值一串表單，回傳最後一個的值（非尾位置版本，供 try/while 等使用）
  function evalBody(forms, env, ctx) {
    var result = NIL;
    for (var i = 0; i < forms.length; i++) result = evalLoop(forms[i], env, ctx);
    return result;
  }
  // 解析 let 綁定：支援 [a 1 b 2] 平坦向量與 ((a 1) (b 2)) 串列兩種寫法
  function parseBindings(spec, form) {
    var bindings = [];
    if (isVector(spec)) {
      if (spec.items.length % 2 !== 0) {
        throw new LispError('let 綁定向量需要偶數個表單（名稱 值 名稱 值…）', form);
      }
      for (var i = 0; i < spec.items.length; i += 2) {
        bindings.push({ pattern: spec.items[i], init: spec.items[i + 1] });
      }
      return bindings;
    }
    if (isPair(spec) || spec === NIL) {
      listToArray(spec, form).forEach(function (pairForm) {
        var parts = isVector(pairForm) ? pairForm.items
          : (isPair(pairForm) ? listToArray(pairForm, form) : null);
        if (!parts || parts.length !== 2) {
          throw new LispError('let 的每個綁定必須是（名稱 值）形式，但得到 ' + writeString(pairForm), form);
        }
        bindings.push({ pattern: parts[0], init: parts[1] });
      });
      return bindings;
    }
    throw new LispError('let 綁定必須是向量或串列，但得到 ' + writeString(spec), form);
  }
  function requireArityForm(form, args, min, max, name) {
    if (args.length < min || args.length > max) {
      var expected = min === max ? String(min)
        : (max === Infinity ? '至少 ' + min : min + ' 到 ' + max);
      throw new LispError('「' + name + '」需要 ' + expected + ' 個引數表單，但得到 ' + args.length + ' 個', form);
    }
  }

  var SPECIAL_FORMS = {
    'quote': 1, 'quasiquote': 1, 'unquote': 1, 'unquote-splicing': 1,
    'if': 1, 'cond': 1, 'case': 1, 'when': 1, 'unless': 1,
    'let': 1, 'let*': 1, 'letrec': 1, 'lambda': 1, 'fn': 1,
    'define': 1, 'def': 1, 'defn': 1, 'defmacro': 1, 'define-macro': 1,
    'set!': 1, 'begin': 1, 'do': 1, 'while': 1, 'until': 1,
    'and': 1, 'or': 1, 'try': 1, 'comment': 1
  };

  function evalLoopInner(expr, env, ctx) {
    for (;;) {
      if (isPair(expr)) tick(ctx, expr);

      // --- 自求值 / 符號 ---
      if (isSymbol(expr)) return env.lookup(expr.name, expr);
      if (isVector(expr)) {
        // 向量字面值：逐一求值元素（Clojure 風格）；quote 過的向量不會走到這裡
        var items = expr.items.map(function (item) { return evalLoop(item, env, ctx); });
        return new KlVector(items);
      }
      if (isMap(expr)) {
        if (!expr.isLiteral) return expr;
        var built = new KlMap();
        expr.entries.forEach(function (entry) {
          mapPut(built, evalLoop(entry.key, env, ctx), evalLoop(entry.value, env, ctx));
        });
        return built;
      }
      if (!isPair(expr)) return expr; // 數字、字串、布林、nil、關鍵字、字元…

      var head = expr.car;

      // --- 特殊形式（引數表單轉陣列；一般呼叫走下方鏈結走訪，避免配置） ---
      if (isSymbol(head) && SPECIAL_FORMS[head.name]) {
        var args = listToArray(expr.cdr, expr);
        switch (head.name) {
          case 'quote':
            requireArityForm(expr, args, 1, 1, 'quote');
            return args[0];
          case 'quasiquote':
            requireArityForm(expr, args, 1, 1, 'quasiquote');
            expr = quasiquoteExpand(args[0], 1);
            continue;
          case 'unquote':
          case 'unquote-splicing':
            throw new LispError('「' + head.name + '」只能出現在 quasiquote（`）之內', expr);
          case 'comment':
            return NIL;
          case 'if': {
            requireArityForm(expr, args, 2, 3, 'if');
            var condVal = evalLoop(args[0], env, ctx);
            if (truthy(condVal)) { expr = args[1]; }
            else if (args.length === 3) { expr = args[2]; }
            else return NIL;
            continue;
          }
          case 'when':
          case 'unless': {
            requireArityForm(expr, args, 1, Infinity, head.name);
            var testVal = evalLoop(args[0], env, ctx);
            var run = head.name === 'when' ? truthy(testVal) : !truthy(testVal);
            if (!run || args.length === 1) return NIL;
            evalBodyButLast(args.slice(1), env, ctx);
            expr = args[args.length - 1];
            continue;
          }
          case 'begin':
          case 'do': {
            if (args.length === 0) return NIL;
            evalBodyButLast(args, env, ctx);
            expr = args[args.length - 1];
            continue;
          }
          case 'and': {
            if (args.length === 0) return true;
            for (var ai = 0; ai < args.length - 1; ai++) {
              if (!truthy(evalLoop(args[ai], env, ctx))) return false;
            }
            expr = args[args.length - 1];
            continue;
          }
          case 'or': {
            if (args.length === 0) return false;
            for (var oi = 0; oi < args.length - 1; oi++) {
              var ov = evalLoop(args[oi], env, ctx);
              if (truthy(ov)) return ov;
            }
            expr = args[args.length - 1];
            continue;
          }
          case 'cond': {
            var matched = false;
            for (var ci = 0; ci < args.length; ci++) {
              var clause = args[ci];
              // 子句可用串列 (test body…) 或向量 [test body…] 兩種寫法
              if (!isPair(clause) && !isVector(clause)) {
                throw new LispError('cond 的每個子句必須是串列或向量，但得到 ' + writeString(clause), expr);
              }
              var clauseParts = isVector(clause) ? clause.items.slice() : listToArray(clause, expr);
              if (clauseParts.length === 0) throw new LispError('cond 子句不可為空', expr);
              var isElse = isSymbol(clauseParts[0]) && clauseParts[0].name === 'else';
              var testResult = isElse ? true : evalLoop(clauseParts[0], env, ctx);
              if (truthy(testResult)) {
                matched = true;
                if (clauseParts.length === 1) return testResult;
                if (clauseParts.length === 3 &&
                    isSymbol(clauseParts[1]) && clauseParts[1].name === '=>') {
                  // (test => proc)：把 test 的值傳給 proc
                  var proc = evalLoop(clauseParts[2], env, ctx);
                  return applyFunction(proc, [testResult], ctx, expr);
                }
                evalBodyButLast(clauseParts.slice(1), env, ctx);
                expr = clauseParts[clauseParts.length - 1];
                break;
              }
            }
            if (matched) continue;
            return NIL;
          }
          case 'case': {
            requireArityForm(expr, args, 1, Infinity, 'case');
            var caseVal = evalLoop(args[0], env, ctx);
            var caseMatched = false;
            for (var ki = 1; ki < args.length; ki++) {
              var kClause = args[ki];
              if (!isPair(kClause) && !isVector(kClause)) {
                throw new LispError('case 的每個子句必須是串列或向量', expr);
              }
              var kParts = isVector(kClause) ? kClause.items.slice() : listToArray(kClause, expr);
              if (kParts.length < 2) throw new LispError('case 子句需要（比對值… 結果）', expr);
              var isCaseElse = isSymbol(kParts[0]) && kParts[0].name === 'else';
              var datums = isCaseElse ? [] : (isPair(kParts[0]) || kParts[0] === NIL
                ? listToArray(kParts[0], expr) : [kParts[0]]);
              var hit = isCaseElse || datums.some(function (d) { return equalValues(caseVal, d); });
              if (hit) {
                caseMatched = true;
                evalBodyButLast(kParts.slice(1), env, ctx);
                expr = kParts[kParts.length - 1];
                break;
              }
            }
            if (caseMatched) continue;
            return NIL;
          }
          case 'lambda':
          case 'fn': {
            requireArityForm(expr, args, 1, Infinity, head.name);
            return makeClosure(args[0], args.slice(1), env, null, expr);
          }
          case 'define':
          case 'def': {
            requireArityForm(expr, args, 1, Infinity, head.name);
            var target = args[0];
            if (isPair(target)) {
              // (define (name params...) body...)
              if (!isSymbol(target.car)) throw new LispError('define 的函式名必須是符號', expr);
              var fnName = target.car.name;
              var closure = makeClosure(target.cdr, args.slice(1), env, fnName, expr);
              env.define(fnName, closure);
              return closure;
            }
            if (!isSymbol(target)) {
              throw new LispError('define 的目標必須是符號或（函式名 參數…），但得到 ' + writeString(target), expr);
            }
            requireArityForm(expr, args, 2, 2, head.name);
            var definedValue = evalLoop(args[1], env, ctx);
            if (definedValue instanceof Closure && !definedValue.name) definedValue.name = target.name;
            env.define(target.name, definedValue);
            return definedValue;
          }
          case 'defn': {
            // (defn name [params] body...) 或 (defn name (params) body...)
            requireArityForm(expr, args, 2, Infinity, 'defn');
            if (!isSymbol(args[0])) throw new LispError('defn 的函式名必須是符號', expr);
            var defnClosure = makeClosure(args[1], args.slice(2), env, args[0].name, expr);
            env.define(args[0].name, defnClosure);
            return defnClosure;
          }
          case 'defmacro':
          case 'define-macro': {
            requireArityForm(expr, args, 2, Infinity, head.name);
            var macroName, macroParams, macroBody;
            if (isPair(args[0])) {
              if (!isSymbol(args[0].car)) throw new LispError('defmacro 的名稱必須是符號', expr);
              macroName = args[0].car.name;
              macroParams = args[0].cdr;
              macroBody = args.slice(1);
            } else if (isSymbol(args[0])) {
              macroName = args[0].name;
              macroParams = args[1];
              macroBody = args.slice(2);
            } else {
              throw new LispError('defmacro 需要名稱與參數表', expr);
            }
            var macroClosure = makeClosure(macroParams, macroBody, env, macroName, expr);
            var macro = new Macro(macroClosure, macroName);
            env.define(macroName, macro);
            return macro;
          }
          case 'set!': {
            requireArityForm(expr, args, 2, 2, 'set!');
            if (!isSymbol(args[0])) throw new LispError('set! 的目標必須是符號', expr);
            return env.set(args[0].name, evalLoop(args[1], env, ctx), expr);
          }
          case 'let':
          case 'let*':
          case 'letrec': {
            requireArityForm(expr, args, 1, Infinity, head.name);
            // 具名 let：(let loop ((i 0)) body...) / (let loop [i 0] body...)
            if (head.name === 'let' && isSymbol(args[0])) {
              requireArityForm(expr, args, 2, Infinity, 'let（具名）');
              var namedBindings = parseBindings(args[1], expr);
              var namedEnv = new Env(env);
              var paramSpec = arrayToList(namedBindings.map(function (b) { return b.pattern; }));
              var namedClosure = makeClosure(paramSpec, args.slice(2), namedEnv, args[0].name, expr);
              namedEnv.define(args[0].name, namedClosure);
              var initValues = namedBindings.map(function (b) { return evalLoop(b.init, env, ctx); });
              var callEnv = new Env(namedEnv);
              bindParams(namedClosure.params, initValues, callEnv, expr, args[0].name);
              evalBodyButLast(namedClosure.body, callEnv, ctx);
              expr = namedClosure.body[namedClosure.body.length - 1];
              env = callEnv;
              continue;
            }
            var bindings = parseBindings(args[0], expr);
            var bodyForms = args.slice(1);
            var newEnv = new Env(env);
            if (head.name === 'let') {
              // 平行綁定：所有初始值都在外層環境求值
              var values = bindings.map(function (b) { return evalLoop(b.init, env, ctx); });
              bindings.forEach(function (b, idx) { bindPattern(b.pattern, values[idx], newEnv, expr); });
            } else if (head.name === 'let*') {
              // 循序綁定：後面的初始值看得到前面的綁定
              bindings.forEach(function (b) {
                bindPattern(b.pattern, evalLoop(b.init, newEnv, ctx), newEnv, expr);
              });
            } else {
              // letrec：先全部綁 nil，再逐一賦值（支援互相遞迴）
              bindings.forEach(function (b) {
                if (!isSymbol(b.pattern)) throw new LispError('letrec 只支援符號綁定（不支援解構）', expr);
                newEnv.define(b.pattern.name, NIL);
              });
              bindings.forEach(function (b) {
                newEnv.define(b.pattern.name, evalLoop(b.init, newEnv, ctx));
              });
            }
            if (bodyForms.length === 0) return NIL;
            evalBodyButLast(bodyForms, newEnv, ctx);
            expr = bodyForms[bodyForms.length - 1];
            env = newEnv;
            continue;
          }
          case 'while':
          case 'until': {
            requireArityForm(expr, args, 1, Infinity, head.name);
            var whileResult = NIL;
            for (;;) {
              tick(ctx, expr);
              var wTest = evalLoop(args[0], env, ctx);
              var keepGoing = head.name === 'while' ? truthy(wTest) : !truthy(wTest);
              if (!keepGoing) break;
              whileResult = evalBody(args.slice(1), env, ctx);
            }
            return whileResult;
          }
          case 'try': {
            // (try body... (catch e handler...) (finally cleanup...))
            var catchClause = null, finallyClause = null, tryBody = [];
            args.forEach(function (form) {
              if (isPair(form) && isSymbol(form.car) && form.car.name === 'catch') catchClause = form;
              else if (isPair(form) && isSymbol(form.car) && form.car.name === 'finally') finallyClause = form;
              else tryBody.push(form);
            });
            try {
              return evalBody(tryBody, env, ctx);
            } catch (err) {
              if (!catchClause) throw err;
              var catchParts = listToArray(catchClause, expr);
              if (catchParts.length < 2 || !isSymbol(catchParts[1])) {
                throw new LispError('catch 需要（catch 變數 處理表單…）形式', expr);
              }
              var catchEnv = new Env(env);
              var errValue = (err instanceof LispError && err.isThrow)
                ? err.value
                : (err instanceof LispError ? err.toString() : String(err && err.message || err));
              catchEnv.define(catchParts[1].name, errValue);
              return evalBody(catchParts.slice(2), catchEnv, ctx);
            } finally {
              if (finallyClause) {
                evalBody(listToArray(finallyClause, expr).slice(1), env, ctx);
              }
            }
          }
        }
      }

      // --- 巨集展開（未求值的引數傳給巨集函式，結果在呼叫端環境求值） ---
      var headValue = null;
      var headFound = false;
      if (isSymbol(head)) {
        var headEnv = env.findEnv(head.name);
        if (headEnv) {
          headValue = headEnv.vars.get(head.name);
          headFound = true;
          if (headValue instanceof Macro) {
            tick(ctx, expr);
            expr = applyFunction(headValue.closure, listToArray(expr.cdr, expr), ctx, expr);
            continue; // 展開結果在目前（尾）位置繼續求值
          }
        }
      }

      // --- 一般函式呼叫 ---
      var fn = headFound ? headValue
        : (isSymbol(head) ? env.lookup(head.name, expr) : evalLoop(head, env, ctx));
      var argValues = [];
      var argCell = expr.cdr;
      while (isPair(argCell)) {
        argValues.push(evalLoop(argCell.car, env, ctx));
        argCell = argCell.cdr;
      }
      if (argCell !== NIL) {
        throw new LispError('呼叫表單必須是正規串列，但結尾是 ' + writeString(argCell), expr);
      }

      // apply 在尾位置特判，避免透過 apply 的尾遞迴堆疊成長
      if (fn instanceof Builtin && fn.name === 'apply' && argValues.length >= 1) {
        var appliedFn = argValues[0];
        var appliedArgs = flattenApplyArgs(argValues.slice(1), expr);
        if (appliedFn instanceof Closure) {
          var applyEnv = new Env(appliedFn.env);
          bindParams(appliedFn.params, appliedArgs, applyEnv, expr, appliedFn.name);
          evalBodyButLast(appliedFn.body, applyEnv, ctx);
          expr = appliedFn.body[appliedFn.body.length - 1];
          env = applyEnv;
          continue;
        }
        return applyFunction(appliedFn, appliedArgs, ctx, expr);
      }

      if (fn instanceof Closure) {
        // 尾呼叫：綁定參數後在本迴圈繼續執行函式本體，不新增 JS 堆疊框
        var callEnv2 = new Env(fn.env);
        bindParams(fn.params, argValues, callEnv2, expr, fn.name);
        evalBodyButLast(fn.body, callEnv2, ctx);
        expr = fn.body[fn.body.length - 1];
        env = callEnv2;
        continue;
      }
      return applyFunction(fn, argValues, ctx, expr);
    }
  }

  function flattenApplyArgs(restArgs, form) {
    if (restArgs.length === 0) {
      throw new LispError('apply 需要（apply 函式 引數… 最後引數串列）', form);
    }
    var last = restArgs[restArgs.length - 1];
    var tailItems = seqToArray(last, form);
    return restArgs.slice(0, -1).concat(tailItems);
  }

  // 非尾位置的函式套用（內建函式回呼、巨集展開、apply 等走這裡）
  function applyFunction(fn, args, ctx, form) {
    tick(ctx, form || null);
    if (fn instanceof Builtin) {
      if (args.length < fn.minArity || args.length > fn.maxArity) {
        var expected = fn.minArity === fn.maxArity ? String(fn.minArity)
          : (fn.maxArity === Infinity ? '至少 ' + fn.minArity : fn.minArity + ' 到 ' + fn.maxArity);
        throw new LispError('「' + fn.name + '」需要 ' + expected + ' 個引數，但得到 ' + args.length + ' 個', form);
      }
      return fn.impl(args, ctx, form);
    }
    if (fn instanceof Closure) {
      var callEnv = new Env(fn.env);
      bindParams(fn.params, args, callEnv, form, fn.name);
      evalBodyButLast(fn.body, callEnv, ctx);
      return evalLoop(fn.body[fn.body.length - 1], callEnv, ctx);
    }
    if (isKeyword(fn)) {
      // (:name person) / (:name person 預設值)
      if (args.length < 1 || args.length > 2) {
        throw new LispError('關鍵字查表需要 1 到 2 個引數（映射表 [預設值]）', form);
      }
      if (!isMap(args[0])) throw new LispError('關鍵字「' + fn + '」只能查映射表，但得到 ' + typeName(args[0]), form);
      return mapGet(args[0], fn, args.length === 2 ? args[1] : NIL);
    }
    if (isMap(fn)) {
      if (args.length < 1 || args.length > 2) throw new LispError('映射表查值需要 1 到 2 個引數（鍵 [預設值]）', form);
      return mapGet(fn, args[0], args.length === 2 ? args[1] : NIL);
    }
    if (isVector(fn)) {
      if (args.length !== 1 || !Number.isInteger(args[0])) {
        throw new LispError('向量索引需要一個整數引數', form);
      }
      if (args[0] < 0 || args[0] >= fn.items.length) {
        throw new LispError('向量索引超出範圍：' + args[0] + '（長度 ' + fn.items.length + '）', form);
      }
      return fn.items[args[0]];
    }
    throw new LispError(
      '無法呼叫 ' + typeName(fn) + '：' + truncate(writeString(fn), 80) + ' 不是函式', form);
  }

  /* ============================== 準引用（quasiquote） ==============================
   * 把 `範本 展開成 cons/append/list 組裝程式碼，支援巢狀 quasiquote 深度追蹤。 */
  function quasiquoteExpand(x, depth) {
    if (isVector(x)) {
      // `[a ,b ,@c] => (list->vector (quasiquote (a ,b ,@c)))
      return arrayToList([sym('list->vector'),
        quasiquoteExpand(arrayToList(x.items), depth)]);
    }
    if (isMap(x) && x.isLiteral) {
      var flat = [];
      x.entries.forEach(function (e) { flat.push(e.key); flat.push(e.value); });
      return arrayToList([sym('apply'), sym('hash-map'),
        quasiquoteExpand(arrayToList(flat), depth)]);
    }
    if (!isPair(x)) {
      if (isSymbol(x)) return arrayToList([sym('quote'), x]);
      return x; // 數字、字串、關鍵字、布林、nil 等自求值
    }
    var head = x.car;
    if (isSymbol(head) && head.name === 'unquote') {
      var unquoteArgs = listToArray(x.cdr, x);
      if (unquoteArgs.length !== 1) throw new LispError('unquote 需要恰好 1 個引數', x);
      if (depth === 1) return unquoteArgs[0];
      return arrayToList([sym('list'),
        arrayToList([sym('quote'), sym('unquote')]),
        quasiquoteExpand(unquoteArgs[0], depth - 1)]);
    }
    if (isSymbol(head) && head.name === 'quasiquote') {
      var qqArgs = listToArray(x.cdr, x);
      if (qqArgs.length !== 1) throw new LispError('quasiquote 需要恰好 1 個引數', x);
      return arrayToList([sym('list'),
        arrayToList([sym('quote'), sym('quasiquote')]),
        quasiquoteExpand(qqArgs[0], depth + 1)]);
    }
    if (isSymbol(head) && head.name === 'unquote-splicing' && depth === 1) {
      throw new LispError('unquote-splicing（,@）只能出現在串列或向量範本之內', x);
    }
    var parts = listParts(x);
    return quasiquoteList(parts.items, parts.tail, depth);
  }
  function quasiquoteList(items, tail, depth) {
    if (items.length === 0) {
      if (tail === NIL) return arrayToList([sym('quote'), NIL]);
      return quasiquoteExpand(tail, depth);
    }
    var first = items[0];
    var rest = quasiquoteList(items.slice(1), tail, depth);
    if (isPair(first) && isSymbol(first.car) && first.car.name === 'unquote-splicing') {
      var spliceArgs = listToArray(first.cdr, first);
      if (spliceArgs.length !== 1) throw new LispError('unquote-splicing 需要恰好 1 個引數', first);
      if (depth === 1) {
        return arrayToList([sym('append'), spliceArgs[0], rest]);
      }
      return arrayToList([sym('cons'),
        arrayToList([sym('list'),
          arrayToList([sym('quote'), sym('unquote-splicing')]),
          quasiquoteExpand(spliceArgs[0], depth - 1)]),
        rest]);
    }
    return arrayToList([sym('cons'), quasiquoteExpand(first, depth), rest]);
  }

  // 巨集展開 API：只展開最外層（macroexpand-1）或反覆展開到不是巨集為止
  function macroexpandOnce(expr, env, ctx) {
    if (isPair(expr) && isSymbol(expr.car) && !SPECIAL_FORMS[expr.car.name]) {
      var found = env.findEnv(expr.car.name);
      if (found) {
        var value = found.vars.get(expr.car.name);
        if (value instanceof Macro) {
          return applyFunction(value.closure, listToArray(expr.cdr, expr), ctx, expr);
        }
      }
    }
    return expr;
  }
  function macroexpandAll(expr, env, ctx) {
    var current = expr;
    for (var i = 0; i < 1000; i++) {
      var expanded = macroexpandOnce(current, env, ctx);
      if (expanded === current) return current;
      current = expanded;
    }
    throw new LispError('巨集展開次數過多（超過 1000 次）：巨集可能無限遞迴展開');
  }

  /* ============================== JS 內建函式（primitives） ==============================
   * 較高階的標準函式庫（map/filter/reduce/sort/巨集等）改以 Lisp 本身撰寫，
   * 見後面的 STDLIB_SOURCE；這裡只放需要直接碰 JS 的基礎運算。 */

  var PRIMITIVE_DOCS = {}; // name -> 說明（供 (doc 'name) / (help) 使用）
  var gensymCounter = 0;

  function needNumber(v, who, form) {
    if (!isNumber(v)) throw new LispError('「' + who + '」需要數字，但得到 ' + typeName(v) + ' ' + writeString(v), form);
    return v;
  }
  function needInteger(v, who, form) {
    if (!(typeof v === 'number' && Number.isInteger(v))) {
      throw new LispError('「' + who + '」需要整數，但得到 ' + writeString(v), form);
    }
    return v;
  }
  function needString(v, who, form) {
    if (typeof v !== 'string') throw new LispError('「' + who + '」需要字串，但得到 ' + typeName(v), form);
    return v;
  }
  function needPair(v, who, form) {
    if (!isPair(v)) throw new LispError('「' + who + '」需要配對（pair），但得到 ' + writeString(v), form);
    return v;
  }
  function needVector(v, who, form) {
    if (!isVector(v)) throw new LispError('「' + who + '」需要向量，但得到 ' + typeName(v), form);
    return v;
  }
  function needMap(v, who, form) {
    if (!isMap(v)) throw new LispError('「' + who + '」需要映射表，但得到 ' + typeName(v), form);
    return v;
  }
  function needProcedure(v, who, form) {
    if (!isProcedure(v) && !isKeyword(v) && !isMap(v) && !isVector(v)) {
      throw new LispError('「' + who + '」需要函式，但得到 ' + typeName(v), form);
    }
    return v;
  }
  function emitOutput(ctx, text) {
    ctx.output.push(text);
    if (ctx.session && typeof ctx.session.onOutput === 'function') {
      ctx.session.onOutput(text);
    }
  }

  function installPrimitives(env) {
    function def(name, min, max, doc, impl) {
      env.define(name, new Builtin(name, impl, min, max, doc));
      PRIMITIVE_DOCS[name] = doc;
    }
    function defValue(name, value, doc) {
      env.define(name, value);
      PRIMITIVE_DOCS[name] = doc;
    }

    /* ---------- 算術 ---------- */
    function arith(op, identity, args, form) {
      for (var k = 0; k < args.length; k++) needNumber(args[k], op, form);
      if (args.length === 0) return identity;
      if (op === '-' && args.length === 1) {
        return isExact(args[0]) ? rationalOp('-', 0, args[0]) : -toFloat(args[0]);
      }
      if (op === '/' && args.length === 1) {
        if (toFloat(args[0]) === 0) throw new LispError('除以零', form);
        return isExact(args[0]) ? rationalOp('/', 1, args[0]) : 1 / toFloat(args[0]);
      }
      var result = args[0];
      for (var i = 1; i < args.length; i++) {
        if (isExact(result) && isExact(args[i])) {
          result = rationalOp(op, result, args[i]);
        } else {
          var a = toFloat(result), b = toFloat(args[i]);
          if (op === '+') result = a + b;
          else if (op === '-') result = a - b;
          else if (op === '*') result = a * b;
          else {
            if (b === 0) throw new LispError('除以零', form);
            result = a / b;
          }
        }
      }
      return result;
    }
    def('+', 0, Infinity, '(+ 數字…) 加法；整數與有理數保持精確', function (args, ctx, form) {
      return arith('+', 0, args, form);
    });
    def('-', 1, Infinity, '(- 數字…) 減法；單一引數為取負數', function (args, ctx, form) {
      return arith('-', 0, args, form);
    });
    def('*', 0, Infinity, '(* 數字…) 乘法', function (args, ctx, form) {
      return arith('*', 1, args, form);
    });
    def('/', 1, Infinity, '(/ 數字…) 除法；整數相除得到有理數，如 (/ 1 3) => 1/3', function (args, ctx, form) {
      return arith('/', 1, args, form);
    });
    def('mod', 2, 2, '(mod a b) 模數（結果與 b 同號）', function (args, ctx, form) {
      var a = toFloat(needNumber(args[0], 'mod', form));
      var b = toFloat(needNumber(args[1], 'mod', form));
      if (b === 0) throw new LispError('mod 的除數不可為零', form);
      return ((a % b) + b) % b;
    });
    def('remainder', 2, 2, '(remainder a b) 餘數（結果與 a 同號）', function (args, ctx, form) {
      var a = toFloat(needNumber(args[0], 'remainder', form));
      var b = toFloat(needNumber(args[1], 'remainder', form));
      if (b === 0) throw new LispError('remainder 的除數不可為零', form);
      return a % b;
    });
    def('quotient', 2, 2, '(quotient a b) 整數除法（向零截斷）', function (args, ctx, form) {
      var a = toFloat(needNumber(args[0], 'quotient', form));
      var b = toFloat(needNumber(args[1], 'quotient', form));
      if (b === 0) throw new LispError('quotient 的除數不可為零', form);
      return Math.trunc(a / b);
    });
    def('abs', 1, 1, '(abs x) 絕對值', function (args, ctx, form) {
      var v = needNumber(args[0], 'abs', form);
      if (v instanceof Rational) return makeRational(Math.abs(v.num), v.den);
      return Math.abs(v);
    });
    def('min', 1, Infinity, '(min 數字…) 最小值', function (args, ctx, form) {
      return args.reduce(function (best, v) {
        needNumber(v, 'min', form);
        return numericCompare(v, best) < 0 ? v : best;
      });
    });
    def('max', 1, Infinity, '(max 數字…) 最大值', function (args, ctx, form) {
      return args.reduce(function (best, v) {
        needNumber(v, 'max', form);
        return numericCompare(v, best) > 0 ? v : best;
      });
    });
    def('floor', 1, 1, '(floor x) 向下取整', function (args, ctx, form) {
      return Math.floor(toFloat(needNumber(args[0], 'floor', form)));
    });
    def('ceil', 1, 1, '(ceil x) 向上取整', function (args, ctx, form) {
      return Math.ceil(toFloat(needNumber(args[0], 'ceil', form)));
    });
    def('round', 1, 1, '(round x) 四捨五入到整數', function (args, ctx, form) {
      return Math.round(toFloat(needNumber(args[0], 'round', form)));
    });
    def('truncate', 1, 1, '(truncate x) 向零截斷到整數', function (args, ctx, form) {
      return Math.trunc(toFloat(needNumber(args[0], 'truncate', form)));
    });
    def('sqrt', 1, 1, '(sqrt x) 平方根', function (args, ctx, form) {
      return Math.sqrt(toFloat(needNumber(args[0], 'sqrt', form)));
    });
    def('expt', 2, 2, '(expt base exp) 次方；整數次方保持精確', function (args, ctx, form) {
      var base = needNumber(args[0], 'expt', form);
      var exp = needNumber(args[1], 'expt', form);
      if (isExact(base) && Number.isInteger(exp) && exp >= 0 && exp <= 10000) {
        var r = toRational(base);
        return makeRational(Math.pow(r.num, exp), Math.pow(r.den, exp));
      }
      return Math.pow(toFloat(base), toFloat(exp));
    });
    def('gcd', 0, Infinity, '(gcd 整數…) 最大公因數', function (args, ctx, form) {
      return args.reduce(function (acc, v) {
        return gcdInt(acc, needInteger(v, 'gcd', form));
      }, 0);
    });
    def('lcm', 0, Infinity, '(lcm 整數…) 最小公倍數', function (args, ctx, form) {
      return args.reduce(function (acc, v) {
        var n = needInteger(v, 'lcm', form);
        return acc === 0 || n === 0 ? 0 : Math.abs(acc * n) / gcdInt(acc, n);
      }, 1);
    });
    def('numerator', 1, 1, '(numerator x) 有理數的分子', function (args, ctx, form) {
      var v = needNumber(args[0], 'numerator', form);
      return v instanceof Rational ? v.num : v;
    });
    def('denominator', 1, 1, '(denominator x) 有理數的分母', function (args, ctx, form) {
      var v = needNumber(args[0], 'denominator', form);
      return v instanceof Rational ? v.den : 1;
    });
    def('inc', 1, 1, '(inc x) x + 1', function (args, ctx, form) {
      return arith('+', 0, [needNumber(args[0], 'inc', form), 1], form);
    });
    def('dec', 1, 1, '(dec x) x - 1', function (args, ctx, form) {
      return arith('-', 0, [needNumber(args[0], 'dec', form), 1], form);
    });
    def('exact->inexact', 1, 1, '(exact->inexact x) 轉成浮點數', function (args, ctx, form) {
      return toFloat(needNumber(args[0], 'exact->inexact', form));
    });
    def('inexact->exact', 1, 1, '(inexact->exact x) 浮點數轉有理數（分母上限 10^6）', function (args, ctx, form) {
      var v = toFloat(needNumber(args[0], 'inexact->exact', form));
      if (Number.isInteger(v)) return v;
      var sign = v < 0 ? -1 : 1;
      var x = Math.abs(v), num = 1, den = 0, prevNum = 0, prevDen = 1, frac = x;
      for (var i = 0; i < 32; i++) {
        var a = Math.floor(frac);
        var nextNum = a * num + prevNum;
        var nextDen = a * den + prevDen;
        if (nextDen > 1000000) break;
        prevNum = num; prevDen = den; num = nextNum; den = nextDen;
        frac = 1 / (frac - a);
        if (!isFinite(frac)) break;
      }
      return makeRational(sign * num, den || 1);
    });
    ['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'exp', 'log'].forEach(function (name) {
      def(name, 1, 1, '(' + name + ' x) 數學函式（弧度）', function (args, ctx, form) {
        return Math[name](toFloat(needNumber(args[0], name, form)));
      });
    });
    def('random', 0, 2, '(random) 0~1 浮點；(random n) 0~n-1 整數；(random lo hi) lo~hi-1 整數',
      function (args, ctx, form) {
        if (args.length === 0) return Math.random();
        if (args.length === 1) {
          var n = needInteger(args[0], 'random', form);
          if (n <= 0) throw new LispError('random 的上限必須為正整數', form);
          return Math.floor(Math.random() * n);
        }
        var lo = needInteger(args[0], 'random', form);
        var hi = needInteger(args[1], 'random', form);
        if (hi <= lo) throw new LispError('random 需要 lo < hi', form);
        return lo + Math.floor(Math.random() * (hi - lo));
      });
    defValue('pi', Math.PI, '圓周率 π');
    defValue('e', Math.E, '自然常數 e');

    /* ---------- 比較與述詞 ---------- */
    function compareChain(name, test) {
      def(name, 1, Infinity, '(' + name + ' 數字…) 數字比較（可串連）', function (args, ctx, form) {
        for (var i = 0; i < args.length; i++) needNumber(args[i], name, form);
        for (var j = 1; j < args.length; j++) {
          if (!test(numericCompare(args[j - 1], args[j]))) return false;
        }
        return true;
      });
    }
    compareChain('=', function (c) { return c === 0; });
    compareChain('<', function (c) { return c < 0; });
    compareChain('>', function (c) { return c > 0; });
    compareChain('<=', function (c) { return c <= 0; });
    compareChain('>=', function (c) { return c >= 0; });
    def('eq?', 2, 2, '(eq? a b) 同一物件／同值原子比較', function (args) {
      return eqValues(args[0], args[1]);
    });
    def('equal?', 2, 2, '(equal? a b) 結構相等（串列／向量／映射遞迴比較）', function (args) {
      return equalValues(args[0], args[1]);
    });
    def('not', 1, 1, '(not x) 邏輯否定（只有 #f 與 nil 為假）', function (args) {
      return !truthy(args[0]);
    });
    def('number?', 1, 1, '(number? x) 是否為數字', function (args) { return isNumber(args[0]); });
    def('integer?', 1, 1, '(integer? x) 是否為整數', function (args) {
      return (typeof args[0] === 'number' && Number.isInteger(args[0]));
    });
    def('float?', 1, 1, '(float? x) 是否為浮點數', function (args) {
      return typeof args[0] === 'number' && !Number.isInteger(args[0]);
    });
    def('rational?', 1, 1, '(rational? x) 是否為有理數', function (args) { return isRational(args[0]); });
    def('exact?', 1, 1, '(exact? x) 是否為精確數（整數／有理數）', function (args) {
      return isNumber(args[0]) && isExact(args[0]);
    });
    def('zero?', 1, 1, '(zero? x) 是否為零', function (args, ctx, form) {
      return toFloat(needNumber(args[0], 'zero?', form)) === 0;
    });
    def('positive?', 1, 1, '(positive? x) 是否為正數', function (args, ctx, form) {
      return numericCompare(needNumber(args[0], 'positive?', form), 0) > 0;
    });
    def('negative?', 1, 1, '(negative? x) 是否為負數', function (args, ctx, form) {
      return numericCompare(needNumber(args[0], 'negative?', form), 0) < 0;
    });
    def('even?', 1, 1, '(even? n) 是否為偶數', function (args, ctx, form) {
      return needInteger(args[0], 'even?', form) % 2 === 0;
    });
    def('odd?', 1, 1, '(odd? n) 是否為奇數', function (args, ctx, form) {
      return Math.abs(needInteger(args[0], 'odd?', form) % 2) === 1;
    });
    def('boolean?', 1, 1, '(boolean? x) 是否為布林', function (args) {
      return args[0] === true || args[0] === false;
    });
    def('symbol?', 1, 1, '(symbol? x) 是否為符號', function (args) { return isSymbol(args[0]); });
    def('keyword?', 1, 1, '(keyword? x) 是否為關鍵字', function (args) { return isKeyword(args[0]); });
    def('string?', 1, 1, '(string? x) 是否為字串', function (args) { return typeof args[0] === 'string'; });
    def('char?', 1, 1, '(char? x) 是否為字元', function (args) { return isChar(args[0]); });
    def('pair?', 1, 1, '(pair? x) 是否為配對', function (args) { return isPair(args[0]); });
    def('null?', 1, 1, '(null? x) 是否為 nil／空串列', function (args) { return args[0] === NIL; });
    def('nil?', 1, 1, '(nil? x) 是否為 nil', function (args) { return args[0] === NIL; });
    def('list?', 1, 1, '(list? x) 是否為正規串列', function (args) {
      return args[0] === NIL || (isPair(args[0]) && isProperList(args[0]));
    });
    def('vector?', 1, 1, '(vector? x) 是否為向量', function (args) { return isVector(args[0]); });
    def('map?', 1, 1, '(map? x) 是否為映射表（注意：與高階函式 map 不同）', function (args) { return isMap(args[0]); });
    def('procedure?', 1, 1, '(procedure? x) 是否為函式', function (args) { return isProcedure(args[0]); });
    def('macro?', 1, 1, '(macro? x) 是否為巨集', function (args) { return args[0] instanceof Macro; });
    def('type-of', 1, 1, '(type-of x) 回傳型別關鍵字，如 :integer、:pair', function (args) {
      return keyword(typeName(args[0]));
    });

    /* ---------- 串列 ---------- */
    def('cons', 2, 2, '(cons a b) 建立配對', function (args) { return cons(args[0], args[1]); });
    def('car', 1, 1, '(car pair) 配對的第一個元素', function (args, ctx, form) {
      return needPair(args[0], 'car', form).car;
    });
    def('cdr', 1, 1, '(cdr pair) 配對的其餘部分', function (args, ctx, form) {
      return needPair(args[0], 'cdr', form).cdr;
    });
    def('set-car!', 2, 2, '(set-car! pair v) 就地修改配對的 car', function (args, ctx, form) {
      needPair(args[0], 'set-car!', form).car = args[1];
      return args[1];
    });
    def('set-cdr!', 2, 2, '(set-cdr! pair v) 就地修改配對的 cdr', function (args, ctx, form) {
      needPair(args[0], 'set-cdr!', form).cdr = args[1];
      return args[1];
    });
    def('list', 0, Infinity, '(list 元素…) 建立串列', function (args) { return arrayToList(args); });
    def('length', 1, 1, '(length 序列) 串列／向量／字串長度', function (args, ctx, form) {
      var v = args[0];
      if (typeof v === 'string') return v.length;
      if (isVector(v)) return v.items.length;
      if (v === NIL) return 0;
      if (isPair(v)) return listLength(v, form);
      throw new LispError('length 需要序列，但得到 ' + typeName(v), form);
    });
    def('count', 1, 1, '(count 集合) 元素個數（串列／向量／映射／字串）', function (args, ctx, form) {
      var v = args[0];
      if (isMap(v)) return v.entries.size;
      return seqToArray(v, form).length;
    });
    def('empty?', 1, 1, '(empty? 集合) 是否為空', function (args, ctx, form) {
      var v = args[0];
      if (v === NIL) return true;
      if (isMap(v)) return v.entries.size === 0;
      return seqToArray(v, form).length === 0;
    });
    def('append', 0, Infinity, '(append 串列… [尾端]) 串接串列（最後一個引數可為任意尾端）',
      function (args, ctx, form) {
        if (args.length === 0) return NIL;
        var result = args[args.length - 1];
        for (var i = args.length - 2; i >= 0; i--) {
          var items = listToArray(args[i], form);
          result = arrayToList(items, result);
        }
        return result;
      });
    def('reverse', 1, 1, '(reverse 序列) 反轉串列（向量／字串回傳同型別）', function (args, ctx, form) {
      var v = args[0];
      if (typeof v === 'string') return v.split('').reverse().join('');
      if (isVector(v)) return new KlVector(v.items.slice().reverse());
      return arrayToList(listToArray(v, form).reverse());
    });
    def('list-ref', 2, 2, '(list-ref 串列 索引) 取第 n 個元素（0 起算）', function (args, ctx, form) {
      var items = seqToArray(args[0], form);
      var idx = needInteger(args[1], 'list-ref', form);
      if (idx < 0 || idx >= items.length) {
        throw new LispError('list-ref 索引超出範圍：' + idx + '（長度 ' + items.length + '）', form);
      }
      return items[idx];
    });
    def('nth', 2, 3, '(nth 序列 索引 [預設值]) 取元素，超出範圍回傳預設值或 nil', function (args, ctx, form) {
      var items = seqToArray(args[0], form);
      var idx = needInteger(args[1], 'nth', form);
      if (idx < 0 || idx >= items.length) return args.length === 3 ? args[2] : NIL;
      return items[idx];
    });
    def('first', 1, 1, '(first 序列) 第一個元素（空序列回傳 nil）', function (args, ctx, form) {
      var items = seqToArray(args[0], form);
      return items.length ? items[0] : NIL;
    });
    def('rest', 1, 1, '(rest 序列) 去掉第一個元素後的串列', function (args, ctx, form) {
      if (isPair(args[0])) return args[0].cdr;
      if (args[0] === NIL) return NIL;
      return arrayToList(seqToArray(args[0], form).slice(1));
    });
    def('second', 1, 1, '(second 序列) 第二個元素', function (args, ctx, form) {
      var items = seqToArray(args[0], form);
      return items.length > 1 ? items[1] : NIL;
    });
    def('last', 1, 1, '(last 序列) 最後一個元素', function (args, ctx, form) {
      var items = seqToArray(args[0], form);
      return items.length ? items[items.length - 1] : NIL;
    });
    def('take', 2, 2, '(take n 序列) 取前 n 個元素成串列', function (args, ctx, form) {
      var n = needInteger(args[0], 'take', form);
      return arrayToList(seqToArray(args[1], form).slice(0, Math.max(0, n)));
    });
    def('drop', 2, 2, '(drop n 序列) 去掉前 n 個元素成串列', function (args, ctx, form) {
      var n = needInteger(args[0], 'drop', form);
      return arrayToList(seqToArray(args[1], form).slice(Math.max(0, n)));
    });
    def('member', 2, 2, '(member x 串列) 以 equal? 尋找，回傳子串列或 #f', function (args, ctx, form) {
      var cur = args[1];
      while (isPair(cur)) {
        if (equalValues(args[0], cur.car)) return cur;
        cur = cur.cdr;
      }
      if (cur !== NIL) throw new LispError('member 需要正規串列', form);
      return false;
    });
    def('memq', 2, 2, '(memq x 串列) 以 eq? 尋找，回傳子串列或 #f', function (args, ctx, form) {
      var cur = args[1];
      while (isPair(cur)) {
        if (eqValues(args[0], cur.car)) return cur;
        cur = cur.cdr;
      }
      if (cur !== NIL) throw new LispError('memq 需要正規串列', form);
      return false;
    });
    def('list->vector', 1, 1, '(list->vector 串列) 轉成向量', function (args, ctx, form) {
      return new KlVector(seqToArray(args[0], form));
    });
    def('vector->list', 1, 1, '(vector->list 向量) 轉成串列', function (args, ctx, form) {
      return arrayToList(needVector(args[0], 'vector->list', form).items.slice());
    });
    def('seq', 1, 1, '(seq 集合) 轉成串列（映射轉成鍵值配對串列；空集合回傳 nil）',
      function (args, ctx, form) {
        var v = args[0];
        if (isMap(v)) {
          var pairs = [];
          v.entries.forEach(function (e) { pairs.push(new KlVector([e.key, e.value])); });
          return pairs.length ? arrayToList(pairs) : NIL;
        }
        var items = seqToArray(v, form);
        return items.length ? arrayToList(items) : NIL;
      });

    /* ---------- 向量 ---------- */
    def('vector', 0, Infinity, '(vector 元素…) 建立向量', function (args) {
      return new KlVector(args.slice());
    });
    def('make-vector', 1, 2, '(make-vector 長度 [初始值]) 建立向量', function (args, ctx, form) {
      var n = needInteger(args[0], 'make-vector', form);
      if (n < 0) throw new LispError('make-vector 長度不可為負', form);
      var fill = args.length === 2 ? args[1] : NIL;
      var items = [];
      for (var i = 0; i < n; i++) items.push(fill);
      return new KlVector(items);
    });
    def('vector-length', 1, 1, '(vector-length 向量) 向量長度', function (args, ctx, form) {
      return needVector(args[0], 'vector-length', form).items.length;
    });
    def('vector-ref', 2, 2, '(vector-ref 向量 索引) 取元素', function (args, ctx, form) {
      var vec = needVector(args[0], 'vector-ref', form);
      var idx = needInteger(args[1], 'vector-ref', form);
      if (idx < 0 || idx >= vec.items.length) {
        throw new LispError('vector-ref 索引超出範圍：' + idx + '（長度 ' + vec.items.length + '）', form);
      }
      return vec.items[idx];
    });
    def('vector-set!', 3, 3, '(vector-set! 向量 索引 值) 就地修改向量元素', function (args, ctx, form) {
      var vec = needVector(args[0], 'vector-set!', form);
      var idx = needInteger(args[1], 'vector-set!', form);
      if (idx < 0 || idx >= vec.items.length) {
        throw new LispError('vector-set! 索引超出範圍：' + idx + '（長度 ' + vec.items.length + '）', form);
      }
      vec.items[idx] = args[2];
      return args[2];
    });
    def('vector-copy', 1, 1, '(vector-copy 向量) 複製向量', function (args, ctx, form) {
      return new KlVector(needVector(args[0], 'vector-copy', form).items.slice());
    });
    def('vector-fill!', 2, 2, '(vector-fill! 向量 值) 全部元素設為同一值', function (args, ctx, form) {
      var vec = needVector(args[0], 'vector-fill!', form);
      for (var i = 0; i < vec.items.length; i++) vec.items[i] = args[1];
      return vec;
    });
    def('vector-push!', 2, 2, '(vector-push! 向量 值) 在尾端加入元素（就地）', function (args, ctx, form) {
      var vec = needVector(args[0], 'vector-push!', form);
      vec.items.push(args[1]);
      return vec;
    });
    def('vector-pop!', 1, 1, '(vector-pop! 向量) 移除並回傳尾端元素', function (args, ctx, form) {
      var vec = needVector(args[0], 'vector-pop!', form);
      if (vec.items.length === 0) throw new LispError('vector-pop!：向量為空', form);
      return vec.items.pop();
    });

    /* ---------- 映射表 ---------- */
    def('hash-map', 0, Infinity, '(hash-map 鍵 值…) 建立映射表', function (args, ctx, form) {
      if (args.length % 2 !== 0) throw new LispError('hash-map 需要偶數個引數（鍵 值…）', form);
      var map = new KlMap();
      for (var i = 0; i < args.length; i += 2) mapPut(map, args[i], args[i + 1]);
      return map;
    });
    def('get', 2, 3, '(get 映射 鍵 [預設值]) 查值，找不到回傳預設值或 nil', function (args, ctx, form) {
      return mapGet(needMap(args[0], 'get', form), args[1], args.length === 3 ? args[2] : NIL);
    });
    def('put', 3, 3, '(put 映射 鍵 值) 回傳加入鍵值的新映射（不修改原映射）', function (args, ctx, form) {
      var copy = mapClone(needMap(args[0], 'put', form));
      mapPut(copy, args[1], args[2]);
      return copy;
    });
    def('assoc-map', 3, Infinity, '(assoc-map 映射 鍵 值…) 批次加入鍵值，回傳新映射',
      function (args, ctx, form) {
        if ((args.length - 1) % 2 !== 0) throw new LispError('assoc-map 需要成對的鍵與值', form);
        var copy = mapClone(needMap(args[0], 'assoc-map', form));
        for (var i = 1; i < args.length; i += 2) mapPut(copy, args[i], args[i + 1]);
        return copy;
      });
    def('put!', 3, 3, '(put! 映射 鍵 值) 就地修改映射', function (args, ctx, form) {
      mapPut(needMap(args[0], 'put!', form), args[1], args[2]);
      return args[0];
    });
    def('dissoc', 2, Infinity, '(dissoc 映射 鍵…) 回傳移除鍵後的新映射', function (args, ctx, form) {
      var copy = mapClone(needMap(args[0], 'dissoc', form));
      for (var i = 1; i < args.length; i++) copy.entries.delete(hashKeyOf(args[i]));
      return copy;
    });
    def('keys', 1, 1, '(keys 映射) 所有鍵的串列', function (args, ctx, form) {
      var out = [];
      needMap(args[0], 'keys', form).entries.forEach(function (e) { out.push(e.key); });
      return arrayToList(out);
    });
    def('vals', 1, 1, '(vals 映射) 所有值的串列', function (args, ctx, form) {
      var out = [];
      needMap(args[0], 'vals', form).entries.forEach(function (e) { out.push(e.value); });
      return arrayToList(out);
    });
    def('contains?', 2, 2, '(contains? 映射 鍵) 是否含有此鍵', function (args, ctx, form) {
      return needMap(args[0], 'contains?', form).entries.has(hashKeyOf(args[1]));
    });
    def('merge', 0, Infinity, '(merge 映射…) 合併映射，後者覆蓋前者', function (args, ctx, form) {
      var result = new KlMap();
      args.forEach(function (m) {
        if (m === NIL) return;
        needMap(m, 'merge', form).entries.forEach(function (e) { mapPut(result, e.key, e.value); });
      });
      return result;
    });
    def('select-keys', 2, 2, '(select-keys 映射 鍵串列) 只保留指定鍵', function (args, ctx, form) {
      var source = needMap(args[0], 'select-keys', form);
      var result = new KlMap();
      seqToArray(args[1], form).forEach(function (k) {
        var entry = source.entries.get(hashKeyOf(k));
        if (entry) mapPut(result, entry.key, entry.value);
      });
      return result;
    });

    /* ---------- 字串與字元 ---------- */
    def('string-length', 1, 1, '(string-length 字串) 字串長度', function (args, ctx, form) {
      return needString(args[0], 'string-length', form).length;
    });
    def('string-ref', 2, 2, '(string-ref 字串 索引) 取字元', function (args, ctx, form) {
      var s = needString(args[0], 'string-ref', form);
      var idx = needInteger(args[1], 'string-ref', form);
      if (idx < 0 || idx >= s.length) throw new LispError('string-ref 索引超出範圍：' + idx, form);
      return new KlChar(s[idx]);
    });
    def('substring', 2, 3, '(substring 字串 起 [訖]) 子字串', function (args, ctx, form) {
      var s = needString(args[0], 'substring', form);
      var start = needInteger(args[1], 'substring', form);
      var end = args.length === 3 ? needInteger(args[2], 'substring', form) : s.length;
      return s.slice(start, end);
    });
    def('string-append', 0, Infinity, '(string-append 字串…) 串接字串（非字串以 display 轉換）',
      function (args) {
        return args.map(function (a) {
          return typeof a === 'string' ? a : displayString(a);
        }).join('');
      });
    def('string=?', 2, Infinity, '(string=? 字串…) 字串相等比較', function (args, ctx, form) {
      var first = needString(args[0], 'string=?', form);
      return args.every(function (a) { return needString(a, 'string=?', form) === first; });
    });
    def('string<?', 2, 2, '(string<? a b) 字串字典序比較', function (args, ctx, form) {
      return needString(args[0], 'string<?', form) < needString(args[1], 'string<?', form);
    });
    def('string-upcase', 1, 1, '(string-upcase 字串) 轉大寫', function (args, ctx, form) {
      return needString(args[0], 'string-upcase', form).toUpperCase();
    });
    def('string-downcase', 1, 1, '(string-downcase 字串) 轉小寫', function (args, ctx, form) {
      return needString(args[0], 'string-downcase', form).toLowerCase();
    });
    def('string-contains?', 2, 2, '(string-contains? 字串 子字串) 是否包含子字串', function (args, ctx, form) {
      return needString(args[0], 'string-contains?', form)
        .indexOf(needString(args[1], 'string-contains?', form)) >= 0;
    });
    def('string-index', 2, 2, '(string-index 字串 子字串) 子字串位置，找不到回傳 #f', function (args, ctx, form) {
      var idx = needString(args[0], 'string-index', form)
        .indexOf(needString(args[1], 'string-index', form));
      return idx < 0 ? false : idx;
    });
    def('string-replace', 3, 3, '(string-replace 字串 舊 新) 取代全部出現', function (args, ctx, form) {
      return needString(args[0], 'string-replace', form)
        .split(needString(args[1], 'string-replace', form))
        .join(needString(args[2], 'string-replace', form));
    });
    def('string-split', 1, 2, '(string-split 字串 [分隔字串]) 分割成字串串列', function (args, ctx, form) {
      var s = needString(args[0], 'string-split', form);
      var sep = args.length === 2 ? needString(args[1], 'string-split', form) : null;
      var parts = sep === null ? s.trim().split(/\s+/).filter(Boolean) : s.split(sep);
      return arrayToList(parts);
    });
    def('string-join', 1, 2, '(string-join 串列 [分隔字串]) 以分隔字串連接', function (args, ctx, form) {
      var items = seqToArray(args[0], form).map(function (x) {
        return typeof x === 'string' ? x : displayString(x);
      });
      var sep = args.length === 2 ? needString(args[1], 'string-join', form) : '';
      return items.join(sep);
    });
    def('string-trim', 1, 1, '(string-trim 字串) 去除頭尾空白', function (args, ctx, form) {
      return needString(args[0], 'string-trim', form).trim();
    });
    def('string-repeat', 2, 2, '(string-repeat 字串 次數) 重複字串', function (args, ctx, form) {
      var n = needInteger(args[1], 'string-repeat', form);
      if (n < 0) throw new LispError('string-repeat 次數不可為負', form);
      return needString(args[0], 'string-repeat', form).repeat(n);
    });
    def('starts-with?', 2, 2, '(starts-with? 字串 前綴) 是否以此前綴開頭', function (args, ctx, form) {
      return needString(args[0], 'starts-with?', form)
        .indexOf(needString(args[1], 'starts-with?', form)) === 0;
    });
    def('ends-with?', 2, 2, '(ends-with? 字串 後綴) 是否以此後綴結尾', function (args, ctx, form) {
      var s = needString(args[0], 'ends-with?', form);
      var suffix = needString(args[1], 'ends-with?', form);
      return s.slice(s.length - suffix.length) === suffix;
    });
    def('string->list', 1, 1, '(string->list 字串) 轉成字元串列', function (args, ctx, form) {
      return arrayToList(seqToArray(needString(args[0], 'string->list', form), form));
    });
    def('list->string', 1, 1, '(list->string 字元串列) 轉成字串', function (args, ctx, form) {
      return seqToArray(args[0], form).map(function (c) {
        if (!isChar(c)) throw new LispError('list->string 需要字元串列', form);
        return c.ch;
      }).join('');
    });
    def('number->string', 1, 1, '(number->string 數字) 數字轉字串', function (args, ctx, form) {
      return writeString(needNumber(args[0], 'number->string', form));
    });
    def('string->number', 1, 1, '(string->number 字串) 字串轉數字，失敗回傳 #f', function (args, ctx, form) {
      var s = needString(args[0], 'string->number', form).trim();
      try {
        var value = parseAtomToken(s, null, null);
        return isNumber(value) ? value : false;
      } catch (err) {
        return false;
      }
    });
    def('symbol->string', 1, 1, '(symbol->string 符號) 符號轉字串', function (args, ctx, form) {
      if (!isSymbol(args[0])) throw new LispError('symbol->string 需要符號', form);
      return args[0].name;
    });
    def('string->symbol', 1, 1, '(string->symbol 字串) 字串轉符號', function (args, ctx, form) {
      return sym(needString(args[0], 'string->symbol', form));
    });
    def('keyword->string', 1, 1, '(keyword->string 關鍵字) 關鍵字轉字串（不含冒號）', function (args, ctx, form) {
      if (!isKeyword(args[0])) throw new LispError('keyword->string 需要關鍵字', form);
      return args[0].name;
    });
    def('string->keyword', 1, 1, '(string->keyword 字串) 字串轉關鍵字', function (args, ctx, form) {
      return keyword(needString(args[0], 'string->keyword', form).replace(/^:/, ''));
    });
    def('char->integer', 1, 1, '(char->integer 字元) 字元碼', function (args, ctx, form) {
      if (!isChar(args[0])) throw new LispError('char->integer 需要字元', form);
      return args[0].ch.charCodeAt(0);
    });
    def('integer->char', 1, 1, '(integer->char 碼) 由字元碼建立字元', function (args, ctx, form) {
      return new KlChar(String.fromCharCode(needInteger(args[0], 'integer->char', form)));
    });
    def('char-upcase', 1, 1, '(char-upcase 字元) 字元轉大寫', function (args, ctx, form) {
      if (!isChar(args[0])) throw new LispError('char-upcase 需要字元', form);
      return new KlChar(args[0].ch.toUpperCase());
    });
    def('char-downcase', 1, 1, '(char-downcase 字元) 字元轉小寫', function (args, ctx, form) {
      if (!isChar(args[0])) throw new LispError('char-downcase 需要字元', form);
      return new KlChar(args[0].ch.toLowerCase());
    });
    def('format', 1, Infinity,
      '(format 格式字串 引數…) ~a display、~s write、~d 整數、~f 小數、~% 換行、~~ 波浪號',
      function (args, ctx, form) {
        var fmt = needString(args[0], 'format', form);
        var values = args.slice(1);
        var idx = 0;
        return fmt.replace(/~([asdfs%~])/g, function (match, code) {
          if (code === '%') return '\n';
          if (code === '~') return '~';
          if (idx >= values.length) throw new LispError('format 的引數不足', form);
          var v = values[idx++];
          if (code === 'a') return displayString(v);
          if (code === 's') return writeString(v);
          if (code === 'd') return String(Math.trunc(toFloat(needNumber(v, 'format ~d', form))));
          if (code === 'f') return toFloat(needNumber(v, 'format ~f', form)).toFixed(6);
          return match;
        });
      });

    /* ---------- 輸出入 ---------- */
    def('display', 1, 1, '(display 值) 以 display 形式輸出（字串不加引號）', function (args, ctx) {
      emitOutput(ctx, displayString(args[0]));
      return NIL;
    });
    def('write', 1, 1, '(write 值) 以 write 形式輸出（可讀回）', function (args, ctx) {
      emitOutput(ctx, writeString(args[0]));
      return NIL;
    });
    def('print', 0, Infinity, '(print 值…) display 形式、空白分隔、結尾換行', function (args, ctx) {
      emitOutput(ctx, args.map(displayString).join(' ') + '\n');
      return NIL;
    });
    def('println', 0, Infinity, '(println 值…) 同 print', function (args, ctx) {
      emitOutput(ctx, args.map(displayString).join(' ') + '\n');
      return NIL;
    });
    def('prn', 0, Infinity, '(prn 值…) write 形式、空白分隔、結尾換行', function (args, ctx) {
      emitOutput(ctx, args.map(writeString).join(' ') + '\n');
      return NIL;
    });
    def('newline', 0, 0, '(newline) 輸出換行', function (args, ctx) {
      emitOutput(ctx, '\n');
      return NIL;
    });
    def('read-string', 1, 1, '(read-string 字串) 將字串讀成 Lisp 資料（不求值）', function (args, ctx, form) {
      return readString(needString(args[0], 'read-string', form));
    });
    def('write-to-string', 1, 1, '(write-to-string 值) 以 write 形式轉成字串', function (args) {
      return writeString(args[0]);
    });
    def('display-to-string', 1, 1, '(display-to-string 值) 以 display 形式轉成字串', function (args) {
      return displayString(args[0]);
    });

    /* ---------- 求值 / 巨集 / 反射 ---------- */
    def('apply', 2, Infinity, '(apply 函式 引數… 最後引數串列) 套用函式', function (args, ctx, form) {
      return applyFunction(args[0], flattenApplyArgs(args.slice(1), form), ctx, form);
    });
    def('eval', 1, 1, '(eval 表單) 在全域環境求值', function (args, ctx) {
      var globalEnv = ctx.session ? ctx.session.env : env;
      return evalLoop(args[0], globalEnv, ctx);
    });
    def('macroexpand', 1, 1, "(macroexpand '(表單)) 反覆展開最外層巨集", function (args, ctx) {
      var globalEnv = ctx.session ? ctx.session.env : env;
      return macroexpandAll(args[0], globalEnv, ctx);
    });
    def('macroexpand-1', 1, 1, "(macroexpand-1 '(表單)) 只展開一層巨集", function (args, ctx) {
      var globalEnv = ctx.session ? ctx.session.env : env;
      return macroexpandOnce(args[0], globalEnv, ctx);
    });
    def('gensym', 0, 1, '(gensym [前綴]) 產生唯一符號（寫衛生巨集用）', function (args, ctx, form) {
      var prefix = args.length === 1
        ? (isSymbol(args[0]) ? args[0].name : needString(args[0], 'gensym', form))
        : 'g';
      gensymCounter++;
      return sym(prefix + '__' + gensymCounter);
    });
    def('error', 1, Infinity, '(error 訊息 附加值…) 拋出錯誤', function (args, ctx, form) {
      var message = typeof args[0] === 'string' ? args[0] : displayString(args[0]);
      if (args.length > 1) {
        message += '：' + args.slice(1).map(writeString).join(' ');
      }
      throw new LispError(message, form);
    });
    def('throw', 1, 1, '(throw 值) 拋出任意值，可用 try/catch 接住', function (args, ctx, form) {
      var err = new LispError('未被接住的 throw：' + writeString(args[0]), form);
      err.value = args[0];
      err.isThrow = true;
      throw err;
    });
    def('doc', 1, 1, "(doc '名稱) 查詢函式說明", function (args, ctx, form) {
      var name = isSymbol(args[0]) ? args[0].name : needString(args[0], 'doc', form);
      var globalEnv = ctx.session ? ctx.session.env : env;
      var found = globalEnv.findEnv(name);
      if (found) {
        var value = found.vars.get(name);
        if ((value instanceof Builtin || value instanceof Closure) && value.doc) return value.doc;
        if (value instanceof Macro && value.closure.doc) return value.closure.doc;
      }
      if (PRIMITIVE_DOCS[name]) return PRIMITIVE_DOCS[name];
      if (SPECIAL_FORMS[name]) return '特殊形式「' + name + '」（見語言說明）';
      return NIL;
    });
    def('help', 0, 1, '(help) 列出可用函式；(help \'名稱) 同 doc', function (args, ctx, form) {
      if (args.length === 1) {
        var name = isSymbol(args[0]) ? args[0].name : String(args[0]);
        return PRIMITIVE_DOCS[name] || '找不到「' + name + '」的說明';
      }
      var globalEnv = ctx.session ? ctx.session.env : env;
      return arrayToList(globalEnv.allNames().sort().map(sym));
    });
    def('current-time-ms', 0, 0, '(current-time-ms) 目前時間（毫秒）', function () {
      return Date.now();
    });
    def('void', 0, Infinity, '(void …) 回傳 nil', function () { return NIL; });
    def('identity', 1, 1, '(identity x) 原樣回傳', function (args) { return args[0]; });
  }

  /* ============================== Lisp 標準函式庫 ==============================
   * 以下程式碼以 WhiskyBoss Lisp 本身撰寫，在每個 session 建立時載入。
   * 高階函式、排序、關聯串列、函式組合與多數巨集都在這裡定義，
   * 示範語言本身的表達力（也讓使用者能用 macroexpand 看它們如何展開）。 */
  var STDLIB_SOURCE = `
; ---------- 串列存取捷徑 ----------
(define (caar x) (car (car x)))
(define (cadr x) (car (cdr x)))
(define (cdar x) (cdr (car x)))
(define (cddr x) (cdr (cdr x)))
(define (caaar x) (car (car (car x))))
(define (caadr x) (car (car (cdr x))))
(define (cadar x) (car (cdr (car x))))
(define (caddr x) (car (cdr (cdr x))))
(define (cdaar x) (cdr (car (car x))))
(define (cdadr x) (cdr (car (cdr x))))
(define (cddar x) (cdr (cdr (car x))))
(define (cdddr x) (cdr (cdr (cdr x))))
(define (cadddr x) (car (cdr (cdr (cdr x)))))

; ---------- 高階函式 ----------
(define (%map1 f xs)
  (let loop ([xs xs] [acc nil])
    (if (null? xs)
        (reverse acc)
        (loop (cdr xs) (cons (f (car xs)) acc)))))
(define (map f . colls)
  "（map f 集合…）對每個元素套用 f，回傳串列；多個集合時逐位對應"
  (if (null? colls)
      (error "map 至少需要一個集合")
      (let loop ([lists (%map1 seq colls)] [acc nil])
        (if (any? null? lists)
            (reverse acc)
            (loop (%map1 cdr lists)
                  (cons (apply f (%map1 car lists)) acc))))))
(define (filter pred coll)
  "（filter 述詞 集合）保留述詞為真的元素"
  (let loop ([xs (seq coll)] [acc nil])
    (cond [(null? xs) (reverse acc)]
          [(pred (car xs)) (loop (cdr xs) (cons (car xs) acc))]
          [else (loop (cdr xs) acc)])))
(define (remove pred coll)
  "（remove 述詞 集合）移除述詞為真的元素"
  (filter (lambda (x) (not (pred x))) coll))
(define (reduce f init-or-coll . maybe-coll)
  "（reduce f 初始值 集合）或（reduce f 集合）左摺疊"
  (if (null? maybe-coll)
      (let ([xs (seq init-or-coll)])
        (if (null? xs)
            (error "reduce：空集合且未提供初始值")
            (reduce f (car xs) (cdr xs))))
      (let loop ([acc init-or-coll] [xs (seq (car maybe-coll))])
        (if (null? xs)
            acc
            (loop (f acc (car xs)) (cdr xs))))))
(define (foldl f init coll) (reduce f init coll))
(define (fold f init coll) (reduce f init coll))
(define (foldr f init coll)
  "（foldr f 初始值 集合）右摺疊"
  (let loop ([xs (seq coll)])
    (if (null? xs)
        init
        (f (car xs) (loop (cdr xs))))))
(define (for-each f coll)
  "（for-each f 集合）依序對每個元素呼叫 f（為了副作用）"
  (let loop ([xs (seq coll)])
    (if (null? xs)
        nil
        (begin (f (car xs)) (loop (cdr xs))))))
(define (any? pred coll)
  "（any? 述詞 集合）是否有任一元素滿足述詞（回傳述詞的值或 #f）"
  (let loop ([xs (seq coll)])
    (cond [(null? xs) #f]
          [(pred (car xs)) => (lambda (v) v)]
          [else (loop (cdr xs))])))
(define (every? pred coll)
  "（every? 述詞 集合）是否全部元素都滿足述詞"
  (let loop ([xs (seq coll)])
    (cond [(null? xs) #t]
          [(pred (car xs)) (loop (cdr xs))]
          [else #f])))
(define (find pred coll)
  "（find 述詞 集合）第一個滿足述詞的元素，找不到回傳 nil"
  (let loop ([xs (seq coll)])
    (cond [(null? xs) nil]
          [(pred (car xs)) (car xs)]
          [else (loop (cdr xs))])))
(define (count-if pred coll)
  "（count-if 述詞 集合）滿足述詞的元素個數"
  (reduce (lambda (n x) (if (pred x) (+ n 1) n)) 0 coll))
(define (position x coll)
  "（position x 集合）x 第一次出現的索引，找不到回傳 #f"
  (let loop ([xs (seq coll)] [i 0])
    (cond [(null? xs) #f]
          [(equal? x (car xs)) i]
          [else (loop (cdr xs) (+ i 1))])))
(define index-of position)
(define (member? x coll) (if (member x (seq coll)) #t #f))

; ---------- 序列產生與變形 ----------
(define (range . args)
  "（range 結束）（range 起始 結束）（range 起始 結束 步距）產生數字串列"
  (let* ([start (if (= (length args) 1) 0 (car args))]
         [end (if (= (length args) 1) (car args) (cadr args))]
         [step (if (= (length args) 3) (caddr args) 1)])
    (when (= step 0) (error "range 的步距不可為零"))
    (let loop ([i start] [acc nil])
      (if (if (positive? step) (< i end) (> i end))
          (loop (+ i step) (cons i acc))
          (reverse acc)))))
(define iota range)
(define (repeat n x)
  "（repeat 次數 值）重複值 n 次的串列"
  (map (lambda (_) x) (range n)))
(define (repeatedly n f)
  "（repeatedly 次數 f）呼叫 f n 次收集結果"
  (map (lambda (_) (f)) (range n)))
(define (take-while pred coll)
  "（take-while 述詞 集合）取開頭連續滿足述詞的元素"
  (let loop ([xs (seq coll)] [acc nil])
    (if (and (not (null? xs)) (pred (car xs)))
        (loop (cdr xs) (cons (car xs) acc))
        (reverse acc))))
(define (drop-while pred coll)
  "（drop-while 述詞 集合）去掉開頭連續滿足述詞的元素"
  (let loop ([xs (seq coll)])
    (if (and (not (null? xs)) (pred (car xs)))
        (loop (cdr xs))
        xs)))
(define (zip a b)
  "（zip a b）兩序列逐位配對成二元素向量串列"
  (map vector a b))
(define (zipmap ks vs)
  "（zipmap 鍵集合 值集合）由兩序列建立映射表"
  (reduce (lambda (m pair) (put m (vector-ref pair 0) (vector-ref pair 1)))
          (hash-map)
          (zip ks vs)))
(define (flatten coll)
  "（flatten 巢狀集合）遞迴攤平串列／向量"
  (cond [(null? coll) nil]
        [(or (pair? coll) (vector? coll))
         (apply append (map flatten (seq coll)))]
        [else (list coll)]))
(define (distinct coll)
  "（distinct 集合）去除重複元素（保留第一次出現）"
  (let loop ([xs (seq coll)] [seen nil] [acc nil])
    (cond [(null? xs) (reverse acc)]
          [(member (car xs) seen) (loop (cdr xs) seen acc)]
          [else (loop (cdr xs) (cons (car xs) seen) (cons (car xs) acc))])))
(define unique distinct)
(define (interleave a b)
  "（interleave a b）交錯兩序列的元素"
  (let loop ([xs (seq a)] [ys (seq b)] [acc nil])
    (if (or (null? xs) (null? ys))
        (reverse acc)
        (loop (cdr xs) (cdr ys) (cons (car ys) (cons (car xs) acc))))))
(define (interpose sep coll)
  "（interpose 分隔值 集合）在元素之間插入分隔值"
  (let loop ([xs (seq coll)] [acc nil])
    (cond [(null? xs) (reverse acc)]
          [(null? (cdr xs)) (reverse (cons (car xs) acc))]
          [else (loop (cdr xs) (cons sep (cons (car xs) acc)))])))
(define (partition n coll)
  "（partition n 集合）切成每組 n 個元素的串列"
  (let loop ([xs (seq coll)] [acc nil])
    (if (< (length xs) n)
        (reverse acc)
        (loop (drop n xs) (cons (take n xs) acc)))))
(define (butlast coll)
  "（butlast 集合）去掉最後一個元素"
  (let ([xs (seq coll)])
    (if (null? xs) nil (take (- (length xs) 1) xs))))
(define (group-by key-fn coll)
  "（group-by 鍵函式 集合）依鍵分組，回傳映射表（值為串列）"
  (reduce (lambda (m x)
            (let ([k (key-fn x)])
              (put m k (append (get m k nil) (list x)))))
          (hash-map)
          coll))
(define (frequencies coll)
  "（frequencies 集合）統計每個元素出現次數，回傳映射表"
  (reduce (lambda (m x) (put m x (+ (get m x 0) 1)))
          (hash-map)
          coll))

; ---------- 排序（合併排序，以 Lisp 實作） ----------
(define (%merge-sorted less? a b)
  (cond [(null? a) b]
        [(null? b) a]
        [(less? (car b) (car a))
         (cons (car b) (%merge-sorted less? a (cdr b)))]
        [else (cons (car a) (%merge-sorted less? (cdr a) b))]))
(define (%default-less? a b)
  (cond [(and (number? a) (number? b)) (< a b)]
        [(and (string? a) (string? b)) (string<? a b)]
        [else (string<? (write-to-string a) (write-to-string b))]))
(define (sort coll . maybe-less)
  "（sort 集合 [比較函式]）合併排序，回傳新串列；預設數字用 <、字串用字典序"
  (let ([less? (if (null? maybe-less) %default-less? (car maybe-less))]
        [xs (seq coll)])
    (if (or (null? xs) (null? (cdr xs)))
        xs
        (let* ([half (quotient (length xs) 2)]
               [left (sort (take half xs) less?)]
               [right (sort (drop half xs) less?)])
          (%merge-sorted less? left right)))))
(define (sort-by key-fn coll . maybe-less)
  "（sort-by 鍵函式 集合 [比較函式]）依鍵函式的值排序"
  (let ([less? (if (null? maybe-less) %default-less? (car maybe-less))])
    (sort coll (lambda (a b) (less? (key-fn a) (key-fn b))))))
(define (min-by key-fn coll)
  "（min-by 鍵函式 集合）鍵值最小的元素"
  (reduce (lambda (best x) (if (< (key-fn x) (key-fn best)) x best))
          (car (seq coll)) (cdr (seq coll))))
(define (max-by key-fn coll)
  "（max-by 鍵函式 集合）鍵值最大的元素"
  (reduce (lambda (best x) (if (> (key-fn x) (key-fn best)) x best))
          (car (seq coll)) (cdr (seq coll))))

; ---------- 關聯串列與映射輔助 ----------
(define (assoc a b . rest)
  "（assoc 鍵 關聯串列）在 alist 中以 equal? 查找配對；
   （assoc 映射 鍵 值…）則同 assoc-map，回傳新映射"
  (if (map? a)
      (apply assoc-map a b rest)
      (let loop ([xs b])
        (cond [(null? xs) #f]
              [(equal? a (car (car xs))) (car xs)]
              [else (loop (cdr xs))]))))
(define (assq key alist)
  "（assq 鍵 關聯串列）以 eq? 查找配對"
  (let loop ([xs alist])
    (cond [(null? xs) #f]
          [(eq? key (car (car xs))) (car xs)]
          [else (loop (cdr xs))])))
(define (get-in m path . maybe-default)
  "（get-in 映射 鍵路徑串列 [預設值]）巢狀查值"
  (let loop ([cur m] [ks (seq path)])
    (cond [(null? ks) cur]
          [(map? cur) (loop (get cur (car ks)
                                 (if (null? maybe-default) nil (car maybe-default)))
                            (cdr ks))]
          [else (if (null? maybe-default) nil (car maybe-default))])))
(define (update m key f . args)
  "（update 映射 鍵 f 引數…）以 f 更新鍵的值，回傳新映射"
  (put m key (apply f (get m key) args)))
(define (map-values f m)
  "（map-values f 映射）對每個值套用 f，回傳新映射"
  (reduce (lambda (acc k) (put acc k (f (get m k))))
          (hash-map)
          (keys m)))

; ---------- 數字輔助 ----------
(define (square x) (* x x))
(define (cube x) (* x x x))
(define (sign x) (cond [(positive? x) 1] [(negative? x) -1] [else 0]))
(define (clamp x lo hi) (max lo (min hi x)))
(define (sum coll) (reduce + 0 coll))
(define (product coll) (reduce * 1 coll))
(define (mean coll)
  "（mean 數字集合）平均值（精確數保持有理數）"
  (let ([xs (seq coll)])
    (if (null? xs) (error "mean：空集合") (/ (sum xs) (length xs)))))
(define average mean)
(define (factorial n)
  "（factorial n）階乘（尾遞迴）"
  (let loop ([i n] [acc 1])
    (if (<= i 1) acc (loop (- i 1) (* acc i)))))

; ---------- 函式組合 ----------
(define (compose . fns)
  "（compose f g h）函式組合：先 h、再 g、最後 f"
  (if (null? fns)
      identity
      (lambda args
        (let loop ([fs (reverse fns)] [vals args])
          (if (null? (cdr fs))
              (apply (car fs) vals)
              (loop (cdr fs) (list (apply (car fs) vals))))))))
(define (partial f . bound)
  "（partial f 引數…）部分套用：預先綁定前幾個引數"
  (lambda args (apply f (append bound args))))
(define (complement pred)
  "（complement 述詞）述詞的否定"
  (lambda args (not (apply pred args))))
(define (constantly x)
  "（constantly 值）回傳永遠回傳該值的函式"
  (lambda _ x))
(define (juxt . fns)
  "（juxt f g…）回傳函式，呼叫時回傳各函式結果的向量"
  (lambda args
    (list->vector (map (lambda (f) (apply f args)) fns))))
(define (memoize f)
  "（memoize f）記憶化：相同引數只計算一次"
  (let ([cache (hash-map)])
    (lambda args
      (if (contains? cache args)
          (get cache args)
          (let ([result (apply f args)])
            (put! cache args result)
            result)))))
(define (curry f)
  "（curry f）把二元函式柯里化"
  (lambda (a) (lambda (b) (f a b))))
(define (flip f)
  "（flip f）交換二元函式的引數順序"
  (lambda (a b) (f b a)))

; ---------- 字串橋接 ----------
(define (str . xs)
  "（str 值…）把所有值以 display 形式串成字串（nil 視為空字串）"
  (apply string-append
         (map (lambda (x) (if (null? x) "" (display-to-string x))) xs)))
(define join string-join)
(define split string-split)
(define (printf fmt . args)
  "（printf 格式 引數…）以 format 輸出到主控台輸出區"
  (display (apply format fmt args)))

; ---------- 布林與雜項述詞 ----------
(define (true? x) (eq? x #t))
(define (false? x) (eq? x #f))
(define (some? x) (not (null? x)))
(define (atom? x)
  "（atom? x）是否為原子（非配對）"
  (not (pair? x)))

; ---------- 向量高階操作 ----------
(define (vector-map f vec)
  "（vector-map f 向量）對向量元素套用 f，回傳新向量"
  (list->vector (map f (vector->list vec))))
(define (vector-for-each f vec)
  (for-each f (vector->list vec)))

; ---------- 可變盒子（box） ----------
(define (make-box v) (vector :box v))
(define (box? x)
  (and (vector? x) (= (vector-length x) 2) (eq? (vector-ref x 0) :box)))
(define (unbox b)
  (if (box? b) (vector-ref b 1) (error "unbox 需要盒子" b)))
(define (set-box! b v)
  (if (box? b) (vector-set! b 1 v) (error "set-box! 需要盒子" b)))

; ---------- 延遲求值（promise） ----------
(define (make-promise thunk) (vector :promise #f thunk))
(define (promise? x)
  (and (vector? x) (= (vector-length x) 3) (eq? (vector-ref x 0) :promise)))
(define (force p)
  "（force promise）求值延遲計算（結果會被記住，只算一次）"
  (cond [(not (promise? p)) p]
        [(vector-ref p 1) (vector-ref p 2)]
        [else (let ([value ((vector-ref p 2))])
                (vector-set! p 1 #t)
                (vector-set! p 2 value)
                value)]))
(defmacro delay (expr)
  "（delay 表單）建立延遲計算，用 force 取值"
  (quasiquote (make-promise (lambda () (unquote expr)))))

; ---------- 巨集：控制流程 ----------
(defmacro when-let (binding . body)
  "（when-let [名稱 表單] 本體…）表單為真時綁定並執行本體"
  (let ([name (car (vector->list binding))]
        [init (cadr (vector->list binding))])
    (quasiquote
      (let [(unquote name) (unquote init)]
        (when (unquote name) (unquote-splicing body))))))
(defmacro if-let (binding then . else-branch)
  "（if-let [名稱 表單] 真分支 [假分支]）"
  (let ([name (car (vector->list binding))]
        [init (cadr (vector->list binding))])
    (quasiquote
      (let [(unquote name) (unquote init)]
        (if (unquote name)
            (unquote then)
            (unquote (if (null? else-branch) nil (car else-branch))))))))
(defmacro dotimes (binding . body)
  "（dotimes [i 次數] 本體…）或（dotimes (i 次數) 本體…）計數迴圈"
  (let* ([parts (if (vector? binding) (vector->list binding) binding)]
         [var (car parts)]
         [limit (cadr parts)]
         [limit-sym (gensym 'limit)])
    (quasiquote
      (let [(unquote limit-sym) (unquote limit)]
        (let loop ([(unquote var) 0])
          (when (< (unquote var) (unquote limit-sym))
            (unquote-splicing body)
            (loop (+ (unquote var) 1))))))))
(defmacro dolist (binding . body)
  "（dolist [x 集合] 本體…）遍歷集合"
  (let* ([parts (if (vector? binding) (vector->list binding) binding)]
         [var (car parts)]
         [coll (cadr parts)]
         [xs-sym (gensym 'xs)])
    (quasiquote
      (let loop ([(unquote xs-sym) (seq (unquote coll))])
        (when (not (null? (unquote xs-sym)))
          (let [(unquote var) (car (unquote xs-sym))]
            (unquote-splicing body))
          (loop (cdr (unquote xs-sym))))))))
(defmacro let1 (name value . body)
  "（let1 名稱 值 本體…）單一綁定的 let"
  (quasiquote (let [(unquote name) (unquote value)] (unquote-splicing body))))
(defmacro assert (test . maybe-message)
  "（assert 條件 [訊息]）條件為假時拋出錯誤"
  (quasiquote
    (if (unquote test)
        #t
        (error (unquote
                 (if (null? maybe-message)
                     (string-append "斷言失敗：" (write-to-string test))
                     (car maybe-message)))))))
(defmacro time (expr)
  "（time 表單）執行並印出耗時（毫秒），回傳表單的值"
  (let ([start (gensym 'start)] [result (gensym 'result)])
    (quasiquote
      (let [(unquote start) (current-time-ms)]
        (let [(unquote result) (unquote expr)]
          (println "耗時" (- (current-time-ms) (unquote start)) "毫秒")
          (unquote result))))))
(defmacro with-gensyms (names . body)
  "（with-gensyms [a b] 本體…）在巨集內一次綁定多個 gensym"
  (let ([bindings (apply append
                         (map (lambda (s) (list s (list 'gensym (list 'quote s))))
                              (vector->list names)))])
    (cons 'let (cons (list->vector bindings) body))))

; ---------- 巨集：就地更新 ----------
(defmacro inc! (place . maybe-amount)
  "（inc! 變數 [量]）變數加量（預設 1）並回傳新值"
  (quasiquote
    (set! (unquote place)
          (+ (unquote place) (unquote (if (null? maybe-amount) 1 (car maybe-amount)))))))
(defmacro dec! (place . maybe-amount)
  "（dec! 變數 [量]）變數減量（預設 1）並回傳新值"
  (quasiquote
    (set! (unquote place)
          (- (unquote place) (unquote (if (null? maybe-amount) 1 (car maybe-amount)))))))
(defmacro push! (place value)
  "（push! 變數 值）把值 cons 到變數持有的串列前端"
  (quasiquote (set! (unquote place) (cons (unquote value) (unquote place)))))
(defmacro swap! (place f . args)
  "（swap! 變數 f 引數…）以（f 舊值 引數…）更新變數"
  (quasiquote
    (set! (unquote place) ((unquote f) (unquote place) (unquote-splicing args)))))

; ---------- 巨集：穿線（threading） ----------
(define (%thread-step-first expr step)
  (cond [(symbol? step) (list step expr)]
        [(pair? step) (cons (car step) (cons expr (cdr step)))]
        [else (error "-> 的每一步必須是符號或串列" step)]))
(define (%thread-step-last expr step)
  (cond [(symbol? step) (list step expr)]
        [(pair? step) (append step (list expr))]
        [else (error "->> 的每一步必須是符號或串列" step)]))
(defmacro -> (expr . steps)
  "（-> 值 步驟…）穿線巨集：把值插入每一步的第二個位置"
  (reduce %thread-step-first expr steps))
(defmacro ->> (expr . steps)
  "（->> 值 步驟…）穿線巨集：把值插入每一步的最後位置"
  (reduce %thread-step-last expr steps))
(defmacro as-> (expr name . steps)
  "（as-> 值 名稱 步驟…）以名稱綁定中間結果逐步穿線"
  (let loop ([steps steps] [current expr] [bindings (list expr name)])
    (if (null? steps)
        (cons 'let* (cons (list->vector (reverse bindings)) (list name)))
        (loop (cdr steps)
              (car steps)
              (cons (car steps) (cons name bindings))))))
`;

  /* ============================== JS 互通轉換 ============================== */

  function toJS(value, session) {
    if (value === NIL || value === undefined) return null;
    if (value === true || value === false) return value;
    if (typeof value === 'number' || typeof value === 'string') return value;
    if (value instanceof Rational) return value.num + '/' + value.den; // 保留精確表示
    if (isSymbol(value)) return value.name;
    if (isKeyword(value)) return ':' + value.name;
    if (isChar(value)) return value.ch;
    if (isPair(value)) {
      var parts = listParts(value);
      var arr = parts.items.map(function (item) { return toJS(item, session); });
      if (parts.tail !== NIL) arr.push({ '.': toJS(parts.tail, session) });
      return arr;
    }
    if (isVector(value)) {
      return value.items.map(function (item) { return toJS(item, session); });
    }
    if (isMap(value)) {
      var obj = {};
      var allSimpleKeys = true;
      value.entries.forEach(function (entry) {
        var k = entry.key;
        var keyName = isKeyword(k) || isSymbol(k) ? k.name
          : (typeof k === 'string' ? k : null);
        if (keyName === null) allSimpleKeys = false;
        else obj[keyName] = toJS(entry.value, session);
      });
      if (allSimpleKeys) return obj;
      var jsMap = new Map();
      value.entries.forEach(function (entry) {
        jsMap.set(toJS(entry.key, session), toJS(entry.value, session));
      });
      return jsMap;
    }
    if (isProcedure(value) || isKeyword(value)) {
      return function () {
        var args = Array.prototype.slice.call(arguments).map(fromJS);
        var ctx = {
          session: session || null,
          steps: 0,
          limit: session ? session.stepLimit : DEFAULT_STEP_LIMIT,
          output: []
        };
        return toJS(applyFunction(value, args, ctx, null), session);
      };
    }
    return value;
  }
  function fromJS(value) {
    if (value === null || value === undefined) return NIL;
    if (value === true || value === false) return value;
    if (typeof value === 'number' || typeof value === 'string') return value;
    if (Array.isArray(value)) return arrayToList(value.map(fromJS));
    if (typeof value === 'function') {
      return new Builtin(value.name || 'js-function', function (args) {
        return fromJS(value.apply(null, args.map(function (a) { return toJS(a, null); })));
      }, 0, Infinity, '由 JS 函式轉換而來');
    }
    if (typeof value === 'object') {
      var map = new KlMap();
      Object.keys(value).forEach(function (k) {
        mapPut(map, keyword(k), fromJS(value[k]));
      });
      return map;
    }
    return NIL;
  }

  /* ============================== REPL Session ==============================
   * createSession(options?) -> session
   *   options.stepLimit  每一次 eval 的步數上限（預設 10,000,000）
   *   options.onOutput   print/display 輸出時的回呼 function(text)
   * session.eval(src) -> { ok, value, rawValue, output, error, steps }
   *   value 為 write 形式字串（方便 UI 直接顯示），rawValue 為原始 Lisp 值；
   *   error 為繁體中文錯誤字串（含表單脈絡），成功時為 null。 */
  var DEFAULT_STEP_LIMIT = 10000000;

  function createSession(options) {
    options = options || {};
    var session = {
      stepLimit: options.stepLimit || DEFAULT_STEP_LIMIT,
      onOutput: options.onOutput || null,
      env: null
    };
    function buildEnv() {
      var env = new Env(null);
      installPrimitives(env);
      session.env = env;
      // 載入以 Lisp 撰寫的標準函式庫（不計入使用者的步數上限）
      var loadCtx = { session: session, steps: 0, limit: 50000000, output: [] };
      var forms = readAllForms(STDLIB_SOURCE);
      for (var i = 0; i < forms.length; i++) {
        evalLoop(forms[i], env, loadCtx);
      }
    }
    buildEnv();

    session.eval = function (src) {
      var ctx = {
        session: session,
        steps: 0,
        limit: session.stepLimit,
        output: []
      };
      try {
        var forms = readAllForms(src);
        var result = NIL;
        for (var i = 0; i < forms.length; i++) {
          result = evalLoop(forms[i], session.env, ctx);
        }
        return {
          ok: true,
          value: writeString(result),
          rawValue: result,
          output: ctx.output.join(''),
          error: null,
          steps: ctx.steps
        };
      } catch (err) {
        var message;
        if (err instanceof LispError) message = err.toString();
        else if (err instanceof RangeError) message = 'Lisp 錯誤：遞迴太深，JS 堆疊溢位（請改用尾遞迴）';
        else message = 'Lisp 錯誤：' + (err && err.message ? err.message : String(err));
        return {
          ok: false,
          value: null,
          rawValue: null,
          output: ctx.output.join(''),
          error: message,
          errorObject: err instanceof LispError ? err : null,
          steps: ctx.steps
        };
      }
    };
    // 直接回傳原始 Lisp 值、失敗時拋出 LispError（供程式化使用）
    session.evalRaw = function (src) {
      var result = session.eval(src);
      if (!result.ok) throw result.errorObject || new LispError(result.error);
      return result.rawValue;
    };
    // 巨集展開（輸入原始碼字串，回傳展開後的 write 形式字串）
    session.macroexpand = function (src) {
      var ctx = { session: session, steps: 0, limit: session.stepLimit, output: [] };
      return writeString(macroexpandAll(readString(src), session.env, ctx));
    };
    session.macroexpand1 = function (src) {
      var ctx = { session: session, steps: 0, limit: session.stepLimit, output: [] };
      return writeString(macroexpandOnce(readString(src), session.env, ctx));
    };
    // 從 JS 注入變數／讀取變數（自動轉換型別）
    session.define = function (name, jsValue) {
      session.env.define(name, fromJS(jsValue));
      return session;
    };
    session.get = function (name) {
      var found = session.env.findEnv(name);
      return found ? toJS(found.vars.get(name), session) : undefined;
    };
    session.getRaw = function (name) {
      var found = session.env.findEnv(name);
      return found ? found.vars.get(name) : undefined;
    };
    session.names = function () {
      return session.env.allNames().sort();
    };
    session.reset = function () {
      buildEnv();
      return session;
    };
    return session;
  }

  // 一次性求值（使用全新 session，不保留定義）
  function evalString(src, options) {
    return createSession(options).eval(src);
  }

  /* ============================== 範例程式 ============================== */
  var EXAMPLES = [
    {
      id: 'fib',
      title: '費波那契數列',
      description: '遞迴與記憶化（memoize）兩種寫法對照。',
      code: `(define (fib n)
  (if (< n 2)
      n
      (+ (fib (- n 1)) (fib (- n 2)))))

(define fib-fast
  (memoize
    (lambda (n)
      (if (< n 2)
          n
          (+ (fib-fast (- n 1)) (fib-fast (- n 2)))))))

(println "fib(20)     =" (fib 20))
(println "fib-fast(75) =" (fib-fast 75))
(fib-fast 75)`
    },
    {
      id: 'threading',
      title: '穿線巨集與資料管線',
      description: '用 ->> 把 map/filter/reduce 串成可讀的管線；用 macroexpand 看展開結果。',
      code: `(define scores
  (list {:name "小明" :score 72}
        {:name "小華" :score 95}
        {:name "小美" :score 58}
        {:name "阿哲" :score 88}))

(println "展開結果：" (macroexpand '(->> scores (filter f) (map g))))

(->> scores
     (filter (lambda (s) (>= (:score s) 60)))
     (map :name)
     (sort))`
    },
    {
      id: 'y-combinator',
      title: 'Y 組合子',
      description: '不用 define 遞迴、不用名字，純靠 lambda 做出遞迴（階乘）。',
      code: `(define Y
  (lambda (f)
    ((lambda (x) (f (lambda (v) ((x x) v))))
     (lambda (x) (f (lambda (v) ((x x) v)))))))

(define factorial
  (Y (lambda (fact)
       (lambda (n)
         (if (= n 0) 1 (* n (fact (- n 1))))))))

(map factorial (range 1 11))`
    },
    {
      id: 'quicksort',
      title: '快速排序',
      description: '以 filter 分割、append 合併的函數式快排。',
      code: `(define (quicksort xs)
  (if (or (null? xs) (null? (cdr xs)))
      xs
      (let* ([pivot (car xs)]
             [rest (cdr xs)]
             [smaller (filter (lambda (x) (< x pivot)) rest)]
             [bigger (filter (lambda (x) (>= x pivot)) rest)])
        (append (quicksort smaller)
                (list pivot)
                (quicksort bigger)))))

(quicksort (list 7 2 9 4 1 8 3 6 5 0 4 7))`
    },
    {
      id: 'symbolic-diff',
      title: '符號微分',
      description: '對代數式求導並化簡：d/dx (x² + 3x + 5) 與 d/dx (x³)。',
      code: `(define (make-sum a b)
  (cond [(and (number? a) (= a 0)) b]
        [(and (number? b) (= b 0)) a]
        [(and (number? a) (number? b)) (+ a b)]
        [else (list '+ a b)]))
(define (make-product a b)
  (cond [(or (and (number? a) (= a 0)) (and (number? b) (= b 0))) 0]
        [(and (number? a) (= a 1)) b]
        [(and (number? b) (= b 1)) a]
        [(and (number? a) (number? b)) (* a b)]
        [else (list '* a b)]))
(define (deriv expr var)
  (cond [(number? expr) 0]
        [(symbol? expr) (if (eq? expr var) 1 0)]
        [(eq? (car expr) '+)
         (reduce make-sum 0
                 (map (lambda (e) (deriv e var)) (cdr expr)))]
        [(eq? (car expr) '*)
         (make-sum (make-product (cadr expr) (deriv (caddr expr) var))
                   (make-product (deriv (cadr expr) var) (caddr expr)))]
        [else (error "不支援的運算子" (car expr))]))

(println "d/dx (x*x + 3x + 5) =" (deriv '(+ (* x x) (* 3 x) 5) 'x))
(deriv '(* x (* x x)) 'x)`
    },
    {
      id: 'object-system',
      title: '迷你物件系統（訊息傳遞）',
      description: '用閉包封裝狀態、以訊息符號分派方法；儲蓄帳戶繼承一般帳戶並加利息。',
      code: `(define (make-account balance)
  (lambda (msg . args)
    (case msg
      [(deposit) (set! balance (+ balance (car args))) balance]
      [(withdraw)
       (if (>= balance (car args))
           (begin (set! balance (- balance (car args))) balance)
           (error "餘額不足" balance))]
      [(balance) balance]
      [else (error "未知訊息" msg)])))

(define (make-savings balance rate)
  (let ([account (make-account balance)])
    (lambda (msg . args)
      (if (eq? msg 'add-interest)
          (account 'deposit (* (account 'balance) rate))
          (apply account msg args)))))

(define acc (make-savings 1000 1/20))
(println "存入 500 後：" (acc 'deposit 500))
(println "提領 200 後：" (acc 'withdraw 200))
(println "加利息後：  " (acc 'add-interest))
(acc 'balance)`
    },
    {
      id: 'sieve',
      title: '質數篩（Sieve of Eratosthenes）',
      description: '反覆濾掉倍數，取出 100 以內的質數。',
      code: `(define (sieve xs)
  (if (null? xs)
      nil
      (let ([p (car xs)])
        (cons p (sieve (filter (lambda (x) (not (= (mod x p) 0)))
                               (cdr xs)))))))

(sieve (range 2 101))`
    },
    {
      id: 'tail-recursion',
      title: '尾呼叫最佳化',
      description: '尾遞迴五十萬次也不會爆堆疊（trampoline 實作）。',
      code: `(define (sum-to n)
  (let loop ([i n] [acc 0])
    (if (= i 0)
        acc
        (loop (- i 1) (+ acc i)))))

(sum-to 500000)`
    },
    {
      id: 'closures',
      title: '閉包計數器',
      description: '每個計數器各自封裝一份狀態，互不干擾。',
      code: `(define (make-counter start)
  (let ([count start])
    (lambda (msg)
      (case msg
        [(inc) (set! count (+ count 1)) count]
        [(dec) (set! count (- count 1)) count]
        [(value) count]
        [else (error "未知訊息" msg)]))))

(define a (make-counter 0))
(define b (make-counter 100))
(a 'inc) (a 'inc) (a 'inc)
(b 'dec)
(list (a 'value) (b 'value))`
    },
    {
      id: 'macro-demo',
      title: '自訂巨集：my-when 與 swap-values!',
      description: '用 defmacro + quasiquote + gensym 寫衛生巨集；最後用 macroexpand 檢查展開。',
      code: `(defmacro my-when (test . body)
  \`(if ,test (begin ,@body) nil))

(defmacro swap-values! (a b)
  (let ([tmp (gensym 'tmp)])
    \`(let [,tmp ,a]
       (set! ,a ,b)
       (set! ,b ,tmp))))

(define x 10)
(define y 20)
(swap-values! x y)
(println "交換後 x =" x "，y =" y)
(println "展開：" (macroexpand '(my-when (> x 5) (println "大") x)))
(my-when (> x 5) "x 確實大於 5")`
    },
    {
      id: 'quasiquote-codegen',
      title: '準引用程式碼產生',
      description: '用 quasiquote 產生存取器函式定義，再 eval 執行。',
      code: `(define (make-getter field)
  \`(define ,(string->symbol
               (string-append "get-" (keyword->string field)))
     (lambda (record) (get record ,field))))

(define person {:name "阿哲" :age 30 :city "台北"})
(eval (make-getter :name))
(eval (make-getter :city))
(list (get-name person) (get-city person))`
    },
    {
      id: 'bst',
      title: '二元搜尋樹',
      description: '以串列（值 左 右）表示節點，插入後中序走訪得到排序結果。',
      code: `(define (bst-insert tree x)
  (cond [(null? tree) (list x nil nil)]
        [(< x (car tree))
         (list (car tree) (bst-insert (cadr tree) x) (caddr tree))]
        [(> x (car tree))
         (list (car tree) (cadr tree) (bst-insert (caddr tree) x))]
        [else tree]))
(define (bst-inorder tree)
  (if (null? tree)
      nil
      (append (bst-inorder (cadr tree))
              (list (car tree))
              (bst-inorder (caddr tree)))))
(define (bst-contains? tree x)
  (cond [(null? tree) #f]
        [(= x (car tree)) #t]
        [(< x (car tree)) (bst-contains? (cadr tree) x)]
        [else (bst-contains? (caddr tree) x)]))

(define tree (reduce bst-insert nil (list 5 3 8 1 4 7 9 2 6)))
(println "中序走訪：" (bst-inorder tree))
(list (bst-contains? tree 7) (bst-contains? tree 42))`
    },
    {
      id: 'rationals',
      title: '有理數精確運算',
      description: '整數除法保持有理數：調和級數前十項的精確和。',
      code: `(println "1/3 + 1/6 =" (+ 1/3 1/6))
(println "2/3 * 9/4 =" (* 2/3 9/4))

(define harmonic
  (reduce + 0 (map (lambda (n) (/ 1 n)) (range 1 11))))
(println "H(10) 精確值 =" harmonic)
(println "H(10) 近似值 =" (exact->inexact harmonic))
harmonic`
    },
    {
      id: 'data-pipeline',
      title: '資料處理：成績統計',
      description: 'group-by、map-values 與穿線巨集組合出班級平均分數。',
      code: `(define students
  (list {:name "小明" :class "甲" :score 80}
        {:name "小華" :class "甲" :score 100}
        {:name "小美" :class "乙" :score 70}
        {:name "阿哲" :class "乙" :score 90}
        {:name "阿芬" :class "乙" :score 80}))

(->> students
     (group-by :class)
     (map-values (lambda (group)
                   (mean (map :score group)))))`
    }
  ];

  /* ============================== 公開 API ============================== */
  KOS.lang2 = KOS.lang2 || {};
  KOS.lang2.lisp = {
    version: '1.0.0',
    name: 'WhiskyBoss Lisp',
    createSession: createSession,
    evalString: evalString,
    read: readString,
    readAll: readAllForms,
    write: writeString,
    display: displayString,
    toJS: toJS,
    fromJS: fromJS,
    examples: EXAMPLES,
    stdlibSource: STDLIB_SOURCE,
    defaultStepLimit: DEFAULT_STEP_LIMIT,
    LispError: LispError,
    types: {
      Symbol: KlSymbol,
      Keyword: KlKeyword,
      Char: KlChar,
      Pair: Pair,
      Vector: KlVector,
      Map: KlMap,
      Rational: Rational,
      Closure: Closure,
      Macro: Macro,
      Builtin: Builtin,
      NIL: NIL
    },
    // 型別述詞（供 UI / 其他模組判斷 rawValue）
    isSymbol: isSymbol,
    isKeyword: isKeyword,
    isChar: isChar,
    isPair: isPair,
    isVector: isVector,
    isMap: isMap,
    isNil: isNil,
    isNumber: isNumber,
    isProcedure: isProcedure
  };
})();
