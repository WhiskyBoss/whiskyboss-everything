var KOS = globalThis.KOS || (globalThis.KOS = {});

/*
 * WhiskyBoss Lang — 詞彙分析器 (lexer)
 *
 * 把 .kv 原始碼切成 token 串流，供 lang-parser.js 使用。
 * 支援：數字（十進位／小數／指數／0x／0b／0o／底線分隔）、
 * 字串（單／雙引號、跳脫序列、雙引號字串的 ${...} 插值，可巢狀）、
 * Unicode 識別字（含 CJK）、關鍵字、運算子（最長匹配）、
 * // 與 /* *\/ 註解。錯誤會被收集起來並盡量繼續掃描，
 * 不會因為一個壞字元就整份程式無法分析。
 */
(function () {
  'use strict';

  var KEYWORDS = [
    'let', 'const', 'fn', 'return', 'if', 'else', 'while', 'for', 'of',
    'break', 'continue', 'class', 'extends', 'new', 'this', 'super',
    'try', 'catch', 'throw', 'true', 'false', 'nil', 'and', 'or', 'not'
  ];

  var KEYWORD_SET = Object.create(null);
  for (var k = 0; k < KEYWORDS.length; k++) {
    KEYWORD_SET[KEYWORDS[k]] = true;
  }

  // 運算子表：由長到短排列，掃描時最長匹配優先（**= 先於 ** 先於 *）。
  var OPERATORS = [
    '**=',
    '==', '!=', '<=', '>=', '&&', '||',
    '+=', '-=', '*=', '/=', '%=', '**',
    '+', '-', '*', '/', '%', '<', '>', '!', '=',
    '?', ':', '.', ',', ';', '(', ')', '{', '}', '[', ']'
  ];

  var IDENT_START_RE = /^[\p{L}_$]$/u;
  var IDENT_PART_RE = /^[\p{L}\p{M}\p{N}\p{Pc}_$]$/u;

  function isDigit(ch) {
    return ch >= '0' && ch <= '9';
  }

  function isHexDigit(ch) {
    return isDigit(ch) ||
      (ch >= 'a' && ch <= 'f') ||
      (ch >= 'A' && ch <= 'F');
  }

  function isIdentStart(ch) {
    return ch !== '' && IDENT_START_RE.test(ch);
  }

  function isIdentPart(ch) {
    // ZWNJ / ZWJ 允許出現在識別字中間（部分語言的拼寫需要）。
    return ch !== '' &&
      (IDENT_PART_RE.test(ch) || ch === '\u200c' || ch === '\u200d');
  }

  function isWhitespace(ch) {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' ||
      ch === '\v' || ch === '\f' || ch === '\u00a0' || ch === '\ufeff' ||
      ch === '\u3000';
  }

  function Lexer(src) {
    this.src = src;
    this.pos = 0;        // 目前在 src 中的索引（UTF-16 code unit）
    this.line = 1;       // 1-based 行號
    this.col = 1;        // 1-based 欄號（以 Unicode code point 計）
    this.tokens = [];
    this.errors = [];
    // 模式堆疊：字串框架與插值框架交錯巢狀。
    //   { kind:'string', quote, startLine, startCol, buf,
    //     partLine, partCol, hadInterp, emitted }
    //   { kind:'interp', braceDepth, startLine, startCol }
    this.stack = [];
  }

  Lexer.prototype.atEnd = function () {
    return this.pos >= this.src.length;
  };

  // 目前字元（完整 code point，可能是兩個 code unit 的字串），EOF 回 ''。
  Lexer.prototype.currentChar = function () {
    if (this.atEnd()) return '';
    var cp = this.src.codePointAt(this.pos);
    return String.fromCodePoint(cp);
  };

  // 目前字元之後的那個字元，EOF 回 ''。
  Lexer.prototype.nextChar = function () {
    var cur = this.currentChar();
    var nextPos = this.pos + cur.length;
    if (nextPos >= this.src.length) return '';
    return String.fromCodePoint(this.src.codePointAt(nextPos));
  };

  // 前進一個字元並更新行／欄；\r\n 視為單一換行。
  Lexer.prototype.advanceChar = function () {
    var ch = this.currentChar();
    if (ch === '') return '';
    if (ch === '\r') {
      this.pos += (this.src[this.pos + 1] === '\n') ? 2 : 1;
      this.line += 1;
      this.col = 1;
      return '\n';
    }
    if (ch === '\n') {
      this.pos += 1;
      this.line += 1;
      this.col = 1;
      return '\n';
    }
    this.pos += ch.length;
    this.col += 1;
    return ch;
  };

  Lexer.prototype.error = function (message, line, col) {
    this.errors.push({
      message: message,
      line: line === undefined ? this.line : line,
      col: col === undefined ? this.col : col
    });
  };

  Lexer.prototype.addToken = function (type, value, line, col) {
    this.tokens.push({ type: type, value: value, line: line, col: col });
  };

  Lexer.prototype.topFrame = function () {
    return this.stack.length > 0 ? this.stack[this.stack.length - 1] : null;
  };

  Lexer.prototype.tokenize = function () {
    while (!this.atEnd()) {
      var top = this.topFrame();
      if (top && top.kind === 'string') {
        this.scanStringPart(top);
      } else {
        this.scanNormalToken();
      }
    }
    this.unwindStackAtEof();
    this.addToken('eof', null, this.line, this.col);
    return { tokens: this.tokens, errors: this.errors };
  };

  // EOF 時堆疊上若還留著未關閉的字串／插值，逐層報錯並補上合成 token，
  // 讓 parser 仍能拿到結構完整的 token 串流做錯誤回復。
  Lexer.prototype.unwindStackAtEof = function () {
    while (this.stack.length > 0) {
      var frame = this.stack.pop();
      if (frame.kind === 'string') {
        this.error('未結束的字串', frame.startLine, frame.startCol);
        if (frame.buf.length > 0 || (!frame.hadInterp && !frame.emitted)) {
          this.addToken('str', frame.buf, frame.partLine, frame.partCol);
        }
      } else {
        this.error('未結束的字串插值，缺少 \'}\'',
          frame.startLine, frame.startCol);
        this.addToken('interp_end', '}', this.line, this.col);
        // 插值底下若是字串框架，它的部分位置從這裡重新起算。
        var below = this.topFrame();
        if (below && below.kind === 'string') {
          below.partLine = this.line;
          below.partCol = this.col;
          below.buf = '';
        }
      }
    }
  };

  // 跳過空白與註解；遇到運算子開頭的 '/'（除法、/=）就停下。
  Lexer.prototype.skipWhitespaceAndComments = function () {
    for (;;) {
      var ch = this.currentChar();
      if (ch !== '' && isWhitespace(ch)) {
        this.advanceChar();
        continue;
      }
      if (ch === '/' && this.nextChar() === '/') {
        this.skipLineComment();
        continue;
      }
      if (ch === '/' && this.nextChar() === '*') {
        this.skipBlockComment();
        continue;
      }
      return;
    }
  };

  Lexer.prototype.skipLineComment = function () {
    while (!this.atEnd()) {
      var ch = this.currentChar();
      if (ch === '\n' || ch === '\r') return;
      this.advanceChar();
    }
  };

  Lexer.prototype.skipBlockComment = function () {
    var startLine = this.line;
    var startCol = this.col;
    this.advanceChar(); // '/'
    this.advanceChar(); // '*'
    while (!this.atEnd()) {
      if (this.currentChar() === '*' && this.nextChar() === '/') {
        this.advanceChar();
        this.advanceChar();
        return;
      }
      this.advanceChar();
    }
    this.error('未結束的區塊註解', startLine, startCol);
  };

  Lexer.prototype.scanNormalToken = function () {
    this.skipWhitespaceAndComments();
    if (this.atEnd()) return;

    var ch = this.currentChar();
    var line = this.line;
    var col = this.col;

    if (ch === '"' || ch === "'") {
      this.stack.push({
        kind: 'string',
        quote: ch,
        startLine: line,
        startCol: col,
        buf: '',
        partLine: line,
        partCol: col,
        hadInterp: false,
        emitted: false
      });
      this.advanceChar(); // 開引號
      return;
    }

    if (isDigit(ch) || (ch === '.' && isDigit(this.nextChar()))) {
      this.scanNumber();
      return;
    }

    if (isIdentStart(ch)) {
      this.scanIdentifier();
      return;
    }

    var top = this.topFrame();
    if (ch === '}' && top && top.kind === 'interp') {
      if (top.braceDepth === 0) {
        // 插值結束：回到字串模式，下一段文字從 '}' 之後起算。
        this.stack.pop();
        this.addToken('interp_end', '}', line, col);
        this.advanceChar();
        var below = this.topFrame();
        if (below && below.kind === 'string') {
          below.buf = '';
          below.partLine = this.line;
          below.partCol = this.col;
        }
        return;
      }
      top.braceDepth -= 1;
      this.addToken('op', '}', line, col);
      this.advanceChar();
      return;
    }

    if (ch === '{' && top && top.kind === 'interp') {
      top.braceDepth += 1;
      this.addToken('op', '{', line, col);
      this.advanceChar();
      return;
    }

    if (this.scanOperator()) return;

    // 無法辨識的字元：報錯、跳過、繼續掃描。
    if (ch === '&') {
      this.error('無法辨識的字元 \'&\'，是否想寫 \'&&\'（and）？', line, col);
    } else if (ch === '|') {
      this.error('無法辨識的字元 \'|\'，是否想寫 \'||\'（or）？', line, col);
    } else if (ch === '`') {
      this.error('無法辨識的字元 \'`\'，字串請用雙引號，插值寫法為 "hi ${name}"',
        line, col);
    } else {
      this.error('無法辨識的字元 \'' + ch + '\'', line, col);
    }
    this.advanceChar();
  };

  Lexer.prototype.scanOperator = function () {
    var line = this.line;
    var col = this.col;
    for (var i = 0; i < OPERATORS.length; i++) {
      var op = OPERATORS[i];
      if (this.src.startsWith(op, this.pos)) {
        // 註解已在 skipWhitespaceAndComments 處理，這裡的 '/' 是除法。
        for (var j = 0; j < op.length; j++) this.advanceChar();
        this.addToken('op', op, line, col);
        return true;
      }
    }
    return false;
  };

  Lexer.prototype.scanIdentifier = function () {
    var line = this.line;
    var col = this.col;
    var name = '';
    while (!this.atEnd() && isIdentPart(this.currentChar())) {
      name += this.advanceChar();
    }
    if (KEYWORD_SET[name]) {
      this.addToken('kw', name, line, col);
    } else {
      this.addToken('ident', name, line, col);
    }
  };

  // 檢查一段數字字元中的底線位置是否合法（不可開頭／結尾／連續）。
  Lexer.prototype.checkUnderscores = function (text, line, col) {
    if (text.indexOf('_') === -1) return;
    if (text.charAt(0) === '_' ||
        text.charAt(text.length - 1) === '_' ||
        text.indexOf('__') !== -1) {
      this.error('數字中的底線位置不正確：' + text, line, col);
    }
  };

  // 讀取一串符合 predicate 的字元（含底線），回傳原始文字。
  Lexer.prototype.readDigitRun = function (predicate) {
    var text = '';
    while (!this.atEnd()) {
      var ch = this.currentChar();
      if (predicate(ch) || ch === '_') {
        text += this.advanceChar();
      } else {
        break;
      }
    }
    return text;
  };

  Lexer.prototype.scanNumber = function () {
    var line = this.line;
    var col = this.col;
    var ch = this.currentChar();
    var next = this.nextChar();

    // 進位前綴：0x 十六進位、0b 二進位、0o 八進位。
    if (ch === '0' && (next === 'x' || next === 'X' ||
                       next === 'b' || next === 'B' ||
                       next === 'o' || next === 'O')) {
      this.scanRadixNumber(next.toLowerCase(), line, col);
      return;
    }

    var text = '';
    if (ch === '.') {
      // .5 形式
      text += this.advanceChar();
      var fracOnly = this.readDigitRun(isDigit);
      this.checkUnderscores(fracOnly, line, col);
      text += fracOnly;
    } else {
      var intPart = this.readDigitRun(isDigit);
      this.checkUnderscores(intPart, line, col);
      text += intPart;
      // 小數點後面必須是數字才算小數部分，否則 '.' 是成員存取
      // （例如 1.toString 風格寫法中的點不被數字吞掉）。
      if (this.currentChar() === '.' && isDigit(this.nextChar())) {
        text += this.advanceChar();
        var fracPart = this.readDigitRun(isDigit);
        this.checkUnderscores(fracPart, line, col);
        text += fracPart;
      }
    }

    // 指數部分 e/E [+-] digits
    var e = this.currentChar();
    if (e === 'e' || e === 'E') {
      var afterE = this.nextChar();
      var expDigitsAt = this.pos + 1;
      if (afterE === '+' || afterE === '-') expDigitsAt += 1;
      var expFirst = expDigitsAt < this.src.length
        ? this.src[expDigitsAt] : '';
      if (isDigit(expFirst)) {
        text += this.advanceChar(); // e
        var sign = this.currentChar();
        if (sign === '+' || sign === '-') text += this.advanceChar();
        var expPart = this.readDigitRun(isDigit);
        this.checkUnderscores(expPart, line, col);
        text += expPart;
      } else {
        this.error('數字指數部分缺少數字：' + text + e, line, col);
        this.advanceChar(); // 吃掉 e，避免被當成識別字
        var badSign = this.currentChar();
        if (badSign === '+' || badSign === '-') this.advanceChar();
      }
    }

    this.rejectTrailingIdentChars(text, line, col);
    var value = Number(text.replace(/_/g, ''));
    this.addToken('num', value, line, col);
  };

  Lexer.prototype.scanRadixNumber = function (kind, line, col) {
    var radix = kind === 'x' ? 16 : (kind === 'b' ? 2 : 8);
    var label = kind === 'x' ? '十六進位' : (kind === 'b' ? '二進位' : '八進位');
    var predicate = kind === 'x'
      ? isHexDigit
      : (kind === 'b'
        ? function (c) { return c === '0' || c === '1'; }
        : function (c) { return c >= '0' && c <= '7'; });

    this.advanceChar(); // '0'
    this.advanceChar(); // 前綴字母
    var digits = this.readDigitRun(predicate);
    var clean = digits.replace(/_/g, '');

    if (clean.length === 0) {
      this.error(label + '數字缺少數字：0' + kind, line, col);
      this.rejectTrailingIdentChars('0' + kind, line, col);
      this.addToken('num', 0, line, col);
      return;
    }
    this.checkUnderscores(digits, line, col);
    this.rejectTrailingIdentChars('0' + kind + digits, line, col);
    this.addToken('num', parseInt(clean, radix), line, col);
  };

  // 數字後面緊貼識別字字元（123abc、0xFFg）視為無效數字，整段吞掉回復。
  Lexer.prototype.rejectTrailingIdentChars = function (text, line, col) {
    if (this.atEnd() || !isIdentStart(this.currentChar())) return;
    var tail = '';
    while (!this.atEnd() && isIdentPart(this.currentChar())) {
      tail += this.advanceChar();
    }
    this.error('無效的數字：' + text + tail, line, col);
  };

  // 掃描字串的一段文字，直到關引號、${ 插值開頭、換行或 EOF。
  Lexer.prototype.scanStringPart = function (frame) {
    while (!this.atEnd()) {
      var ch = this.currentChar();

      if (ch === frame.quote) {
        this.advanceChar();
        this.stack.pop();
        // 空字串 "" 要發出一個 str("")；插值前後的空段落則省略。
        if (frame.buf.length > 0 || (!frame.hadInterp && !frame.emitted)) {
          this.addToken('str', frame.buf, frame.partLine, frame.partCol);
        }
        return;
      }

      if (frame.quote === '"' && ch === '$' && this.nextChar() === '{') {
        var dollarLine = this.line;
        var dollarCol = this.col;
        if (frame.buf.length > 0) {
          this.addToken('str', frame.buf, frame.partLine, frame.partCol);
          frame.emitted = true;
        }
        frame.hadInterp = true;
        frame.buf = '';
        this.addToken('interp_start', '${', dollarLine, dollarCol);
        this.advanceChar(); // '$'
        this.advanceChar(); // '{'
        this.stack.push({
          kind: 'interp',
          braceDepth: 0,
          startLine: dollarLine,
          startCol: dollarCol
        });
        return;
      }

      if (ch === '\n' || ch === '\r') {
        // 未結束的字串：在換行處回復，讓下一行能正常掃描。
        this.error('未結束的字串', frame.startLine, frame.startCol);
        this.stack.pop();
        if (frame.buf.length > 0 || (!frame.hadInterp && !frame.emitted)) {
          this.addToken('str', frame.buf, frame.partLine, frame.partCol);
        }
        return;
      }

      if (ch === '\\') {
        frame.buf += this.scanEscape(frame);
        continue;
      }

      frame.buf += this.advanceChar();
    }
    // EOF：由 unwindStackAtEof 統一報錯與補 token。
  };

  // 處理一個跳脫序列，回傳解碼後的字串（可能是空字串，如行接續）。
  Lexer.prototype.scanEscape = function (frame) {
    var line = this.line;
    var col = this.col;
    this.advanceChar(); // 反斜線

    if (this.atEnd()) {
      this.error('未結束的字串', frame.startLine, frame.startCol);
      return '';
    }

    var ch = this.currentChar();
    switch (ch) {
      case 'n': this.advanceChar(); return '\n';
      case 't': this.advanceChar(); return '\t';
      case 'r': this.advanceChar(); return '\r';
      case 'b': this.advanceChar(); return '\b';
      case 'f': this.advanceChar(); return '\f';
      case 'v': this.advanceChar(); return '\v';
      case '\\': this.advanceChar(); return '\\';
      case '"': this.advanceChar(); return '"';
      case "'": this.advanceChar(); return "'";
      case '$': this.advanceChar(); return '$'; // \${ 不觸發插值
      case '{': this.advanceChar(); return '{';
      case '}': this.advanceChar(); return '}';
      case '`': this.advanceChar(); return '`';
      case '/': this.advanceChar(); return '/';
      case '0': {
        this.advanceChar();
        if (isDigit(this.currentChar())) {
          this.error('跳脫序列 \\0 之後不可直接接數字', line, col);
        }
        return '\0';
      }
      case 'x':
        return this.scanHexEscape(2, line, col);
      case 'u':
        return this.scanUnicodeEscape(line, col);
      case '\n':
      case '\r':
        this.advanceChar(); // 行接續：反斜線＋換行不產生字元
        return '';
      default:
        this.error('無效的跳脫序列：\\' + ch, line, col);
        this.advanceChar();
        return ch;
    }
  };

  Lexer.prototype.scanHexEscape = function (count, line, col) {
    this.advanceChar(); // 'x'
    var hex = '';
    for (var i = 0; i < count; i++) {
      var ch = this.currentChar();
      if (isHexDigit(ch)) {
        hex += this.advanceChar();
      } else {
        break;
      }
    }
    if (hex.length !== count) {
      this.error('跳脫序列 \\x 需要 ' + count + ' 位十六進位數字', line, col);
      return '\ufffd';
    }
    return String.fromCharCode(parseInt(hex, 16));
  };

  Lexer.prototype.scanUnicodeEscape = function (line, col) {
    this.advanceChar(); // 'u'
    if (this.currentChar() === '{') {
      // \u{1F600} 形式
      this.advanceChar();
      var hex = '';
      while (!this.atEnd() && isHexDigit(this.currentChar())) {
        hex += this.advanceChar();
      }
      if (this.currentChar() === '}') {
        this.advanceChar();
      } else {
        this.error('跳脫序列 \\u{...} 缺少結尾的 \'}\'', line, col);
        return '\ufffd';
      }
      if (hex.length === 0) {
        this.error('跳脫序列 \\u{} 缺少十六進位數字', line, col);
        return '\ufffd';
      }
      var cp = parseInt(hex, 16);
      if (cp > 0x10ffff) {
        this.error('Unicode 碼點超出範圍：\\u{' + hex + '}', line, col);
        return '\ufffd';
      }
      return String.fromCodePoint(cp);
    }
    // \uXXXX 形式；連續兩個代理對跳脫會自然組合成一個字元。
    var digits = '';
    for (var i = 0; i < 4; i++) {
      var ch = this.currentChar();
      if (isHexDigit(ch)) {
        digits += this.advanceChar();
      } else {
        break;
      }
    }
    if (digits.length !== 4) {
      this.error('跳脫序列 \\u 需要 4 位十六進位數字', line, col);
      return '\ufffd';
    }
    return String.fromCharCode(parseInt(digits, 16));
  };

  function tokenize(src) {
    var text = src === null || src === undefined ? '' : String(src);
    var lexer = new Lexer(text);
    try {
      return lexer.tokenize();
    } catch (err) {
      // 理論上不該發生；保底回傳已掃到的 token 與一個錯誤。
      lexer.error('詞彙分析發生內部錯誤：' +
        (err && err.message ? err.message : String(err)));
      var last = lexer.tokens[lexer.tokens.length - 1];
      if (!last || last.type !== 'eof') {
        lexer.addToken('eof', null, lexer.line, lexer.col);
      }
      return { tokens: lexer.tokens, errors: lexer.errors };
    }
  }

  function isKeyword(name) {
    return KEYWORD_SET[name] === true;
  }

  KOS.langLexer = {
    tokenize: tokenize,
    KEYWORDS: KEYWORDS.slice(),
    OPERATORS: OPERATORS.slice(),
    isKeyword: isKeyword
  };
})();
