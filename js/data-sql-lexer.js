globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.data = KOS.data || {};

  /* WhiskyBoss Everything — SQL 詞彙分析器（data 模組）
   * 純邏輯、零相依，可在瀏覽器與 Node 測試環境直接載入。
   * 主要 API：KOS.data.sqlLexer.tokenize / highlight / format / isKeyword。
   * 錯誤一律收集到 errors 陣列（zh-TW 訊息），不丟例外，讓編輯器
   * 與 parser 都能在輸入不完整時繼續工作（例如即時語法上色）。
   * line / col 皆為 1 起算，pos 為 0 起算的字元位移（UTF-16 code unit）。
   */

  // ------------------------------------------------------------------
  // 關鍵字表（依用途分組；KEYWORDS 為攤平去重後的完整清單）
  // ------------------------------------------------------------------
  var KEYWORD_GROUPS = {
    clause: [
      'SELECT', 'FROM', 'WHERE', 'GROUP', 'BY', 'HAVING', 'ORDER',
      'LIMIT', 'OFFSET', 'FETCH', 'FIRST', 'NEXT', 'ONLY', 'PERCENT',
      'TIES', 'WINDOW', 'PARTITION', 'OVER', 'FILTER', 'WITHIN',
      'RETURNING', 'INTO', 'VALUES', 'SET', 'ON', 'USING', 'NATURAL',
      'LATERAL', 'TABLESAMPLE', 'PIVOT', 'UNPIVOT', 'QUALIFY', 'FOR',
      'LOCKED', 'SKIP', 'NOWAIT', 'OF'
    ],
    join: [
      'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER', 'CROSS',
      'ANTI', 'SEMI'
    ],
    setOperation: [
      'UNION', 'INTERSECT', 'EXCEPT', 'ALL', 'DISTINCT', 'MINUS'
    ],
    dml: [
      'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'MERGE', 'TRUNCATE',
      'MATCHED',
      'SOURCE', 'TARGET', 'CONFLICT', 'DO', 'NOTHING', 'EXCLUDED',
      'IGNORE', 'ABORT', 'FAIL', 'RAISE', 'INSTEAD', 'EACH',
      'STATEMENT', 'BEFORE', 'AFTER'
    ],
    ddl: [
      'CREATE', 'TABLE', 'DROP', 'INDEX', 'UNIQUE', 'PRIMARY', 'KEY',
      'FOREIGN', 'REFERENCES', 'CHECK', 'CONSTRAINT', 'DEFAULT',
      'AUTOINCREMENT', 'AUTO_INCREMENT', 'ALTER', 'ADD', 'COLUMN',
      'RENAME', 'TO', 'VIEW', 'IF', 'EXISTS', 'TEMP', 'TEMPORARY',
      'TRIGGER', 'SEQUENCE', 'SCHEMA', 'DATABASE', 'DOMAIN', 'TYPE',
      'EXTENSION', 'FUNCTION', 'PROCEDURE', 'MATERIALIZED',
      'RECURSIVE', 'WITH', 'GENERATED', 'ALWAYS', 'IDENTITY',
      'STORED', 'VIRTUAL', 'CASCADE', 'RESTRICT', 'ACTION',
      'INITIALLY', 'DEFERRED', 'DEFERRABLE', 'OWNER', 'LOCATION'
    ],
    logic: [
      'AND', 'OR', 'NOT', 'IN', 'IS', 'NULL', 'BETWEEN', 'LIKE',
      'ILIKE', 'GLOB', 'REGEXP', 'MATCH', 'ESCAPE', 'EXISTS', 'CASE',
      'WHEN', 'THEN', 'ELSE', 'END', 'ANY', 'SOME', 'TRUE', 'FALSE',
      'UNKNOWN', 'ISNULL', 'NOTNULL', 'SIMILAR', 'DIV', 'MOD', 'XOR',
      'COLLATE'
    ],
    ordering: [
      'AS', 'ASC', 'DESC', 'NULLS', 'LAST'
    ],
    transaction: [
      'BEGIN', 'COMMIT', 'ROLLBACK', 'TRANSACTION', 'SAVEPOINT',
      'RELEASE', 'START', 'WORK', 'READ', 'WRITE', 'ISOLATION',
      'LEVEL', 'SERIALIZABLE', 'REPEATABLE', 'COMMITTED',
      'UNCOMMITTED', 'DEFERRABLE'
    ],
    admin: [
      'EXPLAIN', 'QUERY', 'PLAN', 'ANALYZE', 'VACUUM', 'PRAGMA',
      'ATTACH', 'DETACH', 'REINDEX', 'CLUSTER', 'GRANT', 'REVOKE',
      'ROLE', 'USER', 'SHOW', 'DESCRIBE', 'USE', 'CALL', 'EXECUTE',
      'PREPARE', 'DEALLOCATE', 'LISTEN', 'NOTIFY', 'COPY', 'CSV',
      'HEADER', 'DELIMITER', 'ENCODING'
    ],
    type: [
      'INT', 'INTEGER', 'BIGINT', 'SMALLINT', 'TINYINT', 'MEDIUMINT',
      'SERIAL', 'BIGSERIAL', 'SMALLSERIAL', 'TEXT', 'VARCHAR', 'CHAR',
      'CHARACTER', 'VARYING', 'NCHAR', 'NVARCHAR', 'CLOB', 'BLOB',
      'REAL', 'FLOAT', 'DOUBLE', 'PRECISION', 'DECIMAL', 'NUMERIC',
      'MONEY', 'BOOLEAN', 'BOOL', 'DATE', 'TIME', 'TIMESTAMP',
      'DATETIME', 'YEAR', 'JSON', 'JSONB', 'UUID', 'BYTEA', 'BIT',
      'VARBINARY', 'BINARY', 'ENUM', 'ARRAY', 'INTERVAL', 'ZONE',
      'WITHOUT', 'UNSIGNED', 'SIGNED', 'ZEROFILL'
    ],
    windowFrame: [
      'ROW', 'ROWS', 'RANGE', 'GROUPS', 'UNBOUNDED', 'PRECEDING',
      'FOLLOWING', 'CURRENT', 'EXCLUDE', 'OTHERS', 'NO'
    ],
    special: [
      'CAST', 'EXTRACT', 'TRIM', 'SUBSTRING', 'POSITION', 'OVERLAY',
      'PLACING', 'LEADING', 'TRAILING', 'BOTH', 'CURRENT_TIMESTAMP',
      'CURRENT_DATE', 'CURRENT_TIME', 'CURRENT_USER', 'CURRENT_ROLE',
      'SESSION_USER', 'LOCALTIME', 'LOCALTIMESTAMP'
    ]
  };

  // 保留字子集：這些字幾乎不能當作未加引號的識別字使用。
  var RESERVED_KEYWORDS = [
    'SELECT', 'FROM', 'WHERE', 'GROUP', 'ORDER', 'LIMIT', 'OFFSET',
    'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'TABLE', 'DROP', 'JOIN',
    'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER', 'CROSS', 'UNION',
    'INTERSECT', 'EXCEPT', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END',
    'AND', 'OR', 'NOT', 'IN', 'IS', 'BETWEEN', 'LIKE', 'EXISTS',
    'AS', 'ON', 'INTO', 'VALUES', 'SET', 'HAVING', 'DISTINCT',
    'PRIMARY', 'FOREIGN', 'REFERENCES', 'CHECK', 'CONSTRAINT',
    'UNIQUE', 'INDEX', 'VIEW', 'TRIGGER', 'BEGIN', 'COMMIT',
    'ROLLBACK', 'WITH', 'RETURNING', 'NULL', 'TRUE', 'FALSE'
  ];

  var KEYWORDS = [];
  var KEYWORD_SET = Object.create(null);
  var KEYWORD_CATEGORY = Object.create(null);
  Object.keys(KEYWORD_GROUPS).forEach(function (group) {
    KEYWORD_GROUPS[group].forEach(function (word) {
      if (!KEYWORD_SET[word]) {
        KEYWORD_SET[word] = true;
        KEYWORD_CATEGORY[word] = group;
        KEYWORDS.push(word);
      }
    });
  });
  KEYWORDS.sort();

  var RESERVED_SET = Object.create(null);
  RESERVED_KEYWORDS.forEach(function (word) { RESERVED_SET[word] = true; });

  // 常見內建函數名（不是關鍵字；供自動完成與格式化判斷函數呼叫用）。
  var FUNCTION_NAMES = [
    'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'TOTAL', 'GROUP_CONCAT',
    'STRING_AGG', 'ARRAY_AGG', 'COALESCE', 'NULLIF', 'IFNULL', 'IIF',
    'ABS', 'ROUND', 'CEIL', 'CEILING', 'FLOOR', 'POWER', 'POW',
    'SQRT', 'EXP', 'LN', 'LOG', 'LOG10', 'MOD', 'SIGN', 'TRUNC',
    'RANDOM', 'LENGTH', 'CHAR_LENGTH', 'CHARACTER_LENGTH',
    'OCTET_LENGTH', 'LOWER', 'UPPER', 'INITCAP', 'LTRIM', 'RTRIM',
    'TRIM', 'REPLACE', 'SUBSTR', 'SUBSTRING', 'INSTR', 'LOCATE',
    'CONCAT', 'CONCAT_WS', 'LPAD', 'RPAD', 'REPEAT', 'REVERSE',
    'LEFT', 'RIGHT', 'SPLIT_PART', 'FORMAT', 'PRINTF', 'QUOTE',
    'HEX', 'UNHEX', 'TYPEOF', 'DATE', 'TIME', 'DATETIME',
    'JULIANDAY', 'STRFTIME', 'NOW', 'CURRENT_TIMESTAMP', 'YEAR',
    'MONTH', 'DAY', 'HOUR', 'MINUTE', 'SECOND', 'DATE_TRUNC',
    'DATE_ADD', 'DATE_SUB', 'DATEDIFF', 'AGE', 'ROW_NUMBER', 'RANK',
    'DENSE_RANK', 'NTILE', 'LAG', 'LEAD', 'FIRST_VALUE',
    'LAST_VALUE', 'NTH_VALUE', 'JSON_EXTRACT', 'JSON_OBJECT',
    'JSON_ARRAY', 'JSON_VALID', 'GREATEST', 'LEAST', 'CAST',
    'EXTRACT', 'OVERLAY', 'POSITION'
  ];
  var FUNCTION_SET = Object.create(null);
  FUNCTION_NAMES.forEach(function (name) { FUNCTION_SET[name] = true; });

  // 運算子：最長匹配優先，故由長到短排列。
  var OPERATORS = [
    '->>', '#>>', '<=>', '!~*',
    '||', '->', '#>', '#-', '@>', '<@', '<<', '>>', '<=', '>=', '<>',
    '!=', '==', '&&', '::', ':=', '=>', '**', '!<', '!>', '~*', '!~',
    '@?', '@@', '||/',
    '=', '<', '>', '+', '-', '*', '/', '%', '&', '|', '^', '~', '!',
    ':', '@'
  ];
  var PUNCTUATION = ['(', ')', ',', ';', '.', '[', ']', '{', '}'];

  // ------------------------------------------------------------------
  // 字元分類小工具
  // ------------------------------------------------------------------
  var IDENT_START_RE = /^[\p{L}_]$/u;
  var IDENT_PART_RE = /^[\p{L}\p{M}\p{N}\p{Pc}_$]$/u;

  function isDigit(ch) { return ch >= '0' && ch <= '9'; }
  function isHexDigit(ch) {
    return isDigit(ch) || (ch >= 'a' && ch <= 'f') ||
      (ch >= 'A' && ch <= 'F');
  }
  function isBinaryDigit(ch) { return ch === '0' || ch === '1'; }
  function isOctalDigit(ch) { return ch >= '0' && ch <= '7'; }
  function isWhitespace(ch) {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' ||
      ch === '\f' || ch === '\v' || ch === '\u00a0' || ch === '\ufeff';
  }
  function isIdentStart(ch) {
    return ch !== '' && IDENT_START_RE.test(ch);
  }
  function isIdentPart(ch) {
    return ch !== '' && (IDENT_PART_RE.test(ch) ||
      ch === '\u200c' || ch === '\u200d');
  }
  function isAsciiLetter(ch) {
    return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
  }
  function normalizeInput(sql) {
    if (sql === null || sql === undefined) return '';
    return typeof sql === 'string' ? sql : String(sql);
  }
  function codePointLabel(ch) {
    var cp = ch.codePointAt(0);
    var hex = cp.toString(16).toUpperCase();
    while (hex.length < 4) hex = '0' + hex;
    return 'U+' + hex;
  }

  function isKeyword(word) {
    if (typeof word !== 'string') return false;
    return !!KEYWORD_SET[word.trim().toUpperCase()];
  }
  function isReservedKeyword(word) {
    if (typeof word !== 'string') return false;
    return !!RESERVED_SET[word.trim().toUpperCase()];
  }
  function keywordCategory(word) {
    if (typeof word !== 'string') return null;
    return KEYWORD_CATEGORY[word.trim().toUpperCase()] || null;
  }
  function isFunctionName(word) {
    if (typeof word !== 'string') return false;
    return !!FUNCTION_SET[word.trim().toUpperCase()];
  }

  // ------------------------------------------------------------------
  // Scanner：單趟掃描，同時產出 tokens / comments / errors / segments
  // segments 供 highlight 使用，保證每段文字串接後等於原始 SQL。
  // ------------------------------------------------------------------
  function Scanner(sql) {
    this.sql = sql;
    this.len = sql.length;
    this.pos = 0;
    this.line = 1;
    this.col = 1;
    this.tokens = [];
    this.comments = [];
    this.others = []; // 無法辨識的字元（供 format 原樣保留）
    this.errors = [];
    this.segments = [];
    this.paramCount = 0;
  }

  Scanner.prototype.eof = function () { return this.pos >= this.len; };

  // 回傳 pos+offset 處的完整字元（處理 astral plane 代理對）。
  Scanner.prototype.peek = function (offset) {
    var at = this.pos + (offset || 0);
    if (at < 0 || at >= this.len) return '';
    var cp = this.sql.codePointAt(at);
    return String.fromCodePoint(cp);
  };

  Scanner.prototype.startsWith = function (text) {
    return this.sql.substr(this.pos, text.length) === text;
  };

  Scanner.prototype.mark = function () {
    return { pos: this.pos, line: this.line, col: this.col };
  };

  // 前進一個字元並更新 line/col；CRLF 視為單一換行。
  Scanner.prototype.advance = function () {
    if (this.pos >= this.len) return '';
    var ch = this.sql.charAt(this.pos);
    if (ch === '\r') {
      this.pos += (this.sql.charAt(this.pos + 1) === '\n') ? 2 : 1;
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
    var full = this.peek(0);
    this.pos += full.length;
    this.col += 1;
    return full;
  };

  Scanner.prototype.advanceN = function (count) {
    for (var i = 0; i < count; i++) this.advance();
  };

  Scanner.prototype.addError = function (message, at) {
    var where = at || this.mark();
    this.errors.push({
      message: message,
      line: where.line,
      col: where.col,
      pos: where.pos
    });
  };

  Scanner.prototype.addSegment = function (startPos, cls) {
    if (this.pos > startPos) {
      this.segments.push({
        text: this.sql.slice(startPos, this.pos),
        cls: cls
      });
    }
  };

  Scanner.prototype.pushToken = function (type, value, start, extra) {
    var token = {
      type: type,
      value: value,
      line: start.line,
      col: start.col,
      pos: start.pos,
      end: this.pos,
      endLine: this.line,
      endCol: this.col,
      raw: this.sql.slice(start.pos, this.pos)
    };
    if (extra) {
      Object.keys(extra).forEach(function (key) {
        token[key] = extra[key];
      });
    }
    this.tokens.push(token);
    return token;
  };

  // --- 空白與註解 ----------------------------------------------------
  Scanner.prototype.scanWhitespace = function () {
    var start = this.pos;
    while (!this.eof() && isWhitespace(this.peek(0))) this.advance();
    this.addSegment(start, 'plain');
  };

  Scanner.prototype.recordComment = function (start, kind, extra) {
    var raw = this.sql.slice(start.pos, this.pos);
    var comment = {
      type: 'comment',
      kind: kind,
      value: raw,
      text: raw,
      line: start.line,
      col: start.col,
      pos: start.pos,
      end: this.pos,
      endLine: this.line,
      endCol: this.col,
      raw: raw
    };
    if (extra) {
      Object.keys(extra).forEach(function (key) {
        comment[key] = extra[key];
      });
    }
    this.comments.push(comment);
    this.addSegment(start.pos, 'comment');
    return comment;
  };

  Scanner.prototype.scanLineComment = function (marker) {
    var start = this.mark();
    this.advanceN(marker.length);
    while (!this.eof()) {
      var ch = this.peek(0);
      if (ch === '\n' || ch === '\r') break;
      this.advance();
    }
    this.recordComment(start, 'line', { marker: marker });
  };

  // 區塊註解支援巢狀（PostgreSQL 行為），也辨識 MySQL /*! 條件註解
  // 與 /*+ hint */ 最佳化提示，僅記錄旗標，內容仍視為註解跳過。
  Scanner.prototype.scanBlockComment = function () {
    var start = this.mark();
    var conditional = this.startsWith('/*!');
    var hint = this.startsWith('/*+');
    var depth = 0;
    while (!this.eof()) {
      if (this.startsWith('/*')) {
        depth += 1;
        this.advanceN(2);
      } else if (this.startsWith('*/')) {
        depth -= 1;
        this.advanceN(2);
        if (depth === 0) break;
      } else {
        this.advance();
      }
    }
    if (depth > 0) {
      this.addError('區塊註解未結束：缺少「*/」', start);
    }
    this.recordComment(start, 'block', {
      conditional: conditional,
      hint: hint
    });
  };

  // --- 數字 ----------------------------------------------------------
  // 整數、小數、指數、0x/0b/0o、底線分隔（1_000_000）。
  Scanner.prototype.scanNumber = function () {
    var start = this.mark();
    var isInteger = true;
    var radix = 10;

    if (this.peek(0) === '0' && this.peek(1) !== '' &&
        'xXbBoO'.indexOf(this.peek(1)) >= 0) {
      var kind = this.peek(1).toLowerCase();
      radix = kind === 'x' ? 16 : (kind === 'b' ? 2 : 8);
      var digitOk = radix === 16 ? isHexDigit :
        (radix === 2 ? isBinaryDigit : isOctalDigit);
      var label = radix === 16 ? '十六進位' :
        (radix === 2 ? '二進位' : '八進位');
      this.advanceN(2);
      var digits = '';
      var sawDigit = false;
      while (!this.eof()) {
        var ch = this.peek(0);
        if (digitOk(ch)) { digits += ch; sawDigit = true; this.advance(); }
        else if (ch === '_') { this.advance(); }
        else break;
      }
      if (!sawDigit) {
        this.addError(label + '數字缺少有效位數', start);
      }
      this.rejectNumberSuffix(start);
      var radixValue = sawDigit ? parseInt(digits, radix) : 0;
      this.pushToken('number', radixValue, start, {
        isInteger: true, radix: radix
      });
      this.addSegment(start.pos, 'num');
      return;
    }

    var sawDot = false;
    while (!this.eof()) {
      var c = this.peek(0);
      if (isDigit(c) || c === '_') {
        this.advance();
      } else if (c === '.' && !sawDot &&
          (isDigit(this.peek(1)) ||
           (this.pos > start.pos && !isIdentStart(this.peek(1)) &&
            this.peek(1) !== '.'))) {
        // 小數點：.5 與 5. 都是合法數字；但不吞掉限定名的點，
        // 也不吞掉 1..2 這類寫法的第二個點。
        sawDot = true;
        isInteger = false;
        this.advance();
      } else {
        break;
      }
    }
    // 以小數點開頭的數字（.5）由 scan() 進來時，上面的迴圈同樣適用：
    // 第一個字元是 '.' 且後面有數字。
    if (this.peek(0) === 'e' || this.peek(0) === 'E') {
      var next1 = this.peek(1);
      var next2 = this.peek(2);
      var exponentOk = isDigit(next1) ||
        ((next1 === '+' || next1 === '-') && isDigit(next2));
      if (exponentOk) {
        isInteger = false;
        this.advance();
        if (this.peek(0) === '+' || this.peek(0) === '-') this.advance();
        while (isDigit(this.peek(0)) || this.peek(0) === '_') {
          this.advance();
        }
      } else if (next1 === '' || isWhitespace(next1) ||
          next1 === '+' || next1 === '-' ||
          PUNCTUATION.indexOf(next1) >= 0) {
        // 1e、1e+ 這類不完整指數；123abc 則交給 rejectNumberSuffix。
        this.addError('指數記號不完整：「e」後面必須有數字', start);
        this.advance();
        if (this.peek(0) === '+' || this.peek(0) === '-') this.advance();
      }
    }
    this.rejectNumberSuffix(start);
    var raw = this.sql.slice(start.pos, this.pos).replace(/_/g, '');
    var value = parseFloat(raw);
    if (isNaN(value)) value = 0;
    this.pushToken('number', value, start, {
      isInteger: isInteger, radix: 10
    });
    this.addSegment(start.pos, 'num');
  };

  // 123abc 這類寫法：報錯並吃掉尾隨識別字，避免 parser 連環出錯。
  Scanner.prototype.rejectNumberSuffix = function (start) {
    if (isIdentStart(this.peek(0))) {
      var suffix = '';
      while (isIdentPart(this.peek(0))) suffix += this.advance();
      this.addError('數字後面不能直接接識別字「' + suffix + '」', start);
    }
  };

  // --- 字串 ----------------------------------------------------------
  // 標準字串：'' 代表一個單引號，反斜線是普通字元。
  // E'...'：反斜線跳脫（\n \t \\ \' \xHH \uXXXX 等）。
  // U&'...'：Unicode 跳脫（\XXXX、\+XXXXXX、\\）。
  Scanner.prototype.scanString = function (prefix) {
    var start = this.mark();
    var escapeMode = prefix === 'E';
    var unicodeMode = prefix === 'U&';
    if (prefix) this.advanceN(prefix.length);
    this.advance(); // 開頭的 '
    var value = '';
    var closed = false;
    while (!this.eof()) {
      var ch = this.peek(0);
      if (ch === "'") {
        if (this.peek(1) === "'") {
          value += "'";
          this.advanceN(2);
        } else {
          this.advance();
          closed = true;
          break;
        }
      } else if (ch === '\\' && escapeMode) {
        value += this.scanEscape(start);
      } else if (ch === '\\' && unicodeMode) {
        value += this.scanUnicodeEscape(start);
      } else {
        value += this.advance();
      }
    }
    if (!closed) {
      this.addError('字串未結束：缺少結尾的單引號', start);
    }
    this.pushToken('string', value, start, {
      prefix: prefix || null
    });
    this.addSegment(start.pos, 'str');
  };

  Scanner.prototype.scanEscape = function (stringStart) {
    this.advance(); // 反斜線
    if (this.eof()) {
      this.addError('字串結尾有未完成的跳脫序列', stringStart);
      return '';
    }
    var ch = this.peek(0);
    var simple = {
      n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v',
      '0': '\0', '\\': '\\', "'": "'", '"': '"'
    };
    if (Object.prototype.hasOwnProperty.call(simple, ch)) {
      this.advance();
      return simple[ch];
    }
    if (ch === 'x') {
      this.advance();
      var hex = '';
      while (hex.length < 2 && isHexDigit(this.peek(0))) {
        hex += this.advance();
      }
      if (!hex) {
        this.addError('跳脫序列「\\x」後面必須有十六進位數字', stringStart);
        return 'x';
      }
      return String.fromCharCode(parseInt(hex, 16));
    }
    if (ch === 'u' || ch === 'U') {
      var width = ch === 'u' ? 4 : 8;
      this.advance();
      var digits = '';
      while (digits.length < width && isHexDigit(this.peek(0))) {
        digits += this.advance();
      }
      if (digits.length !== width) {
        this.addError('跳脫序列「\\' + ch + '」需要 ' + width +
          ' 位十六進位數字', stringStart);
        return digits ? String.fromCodePoint(parseInt(digits, 16)) : '';
      }
      var cp = parseInt(digits, 16);
      if (cp > 0x10ffff) {
        this.addError('Unicode 碼點超出範圍：' + digits, stringStart);
        return '\ufffd';
      }
      return String.fromCodePoint(cp);
    }
    if (ch === '\n' || ch === '\r') {
      this.advance(); // 續行：跳脫換行等於什麼都沒有
      return '';
    }
    // 未知跳脫：保留該字元本身（PostgreSQL 行為）。
    this.advance();
    return ch;
  };

  Scanner.prototype.scanUnicodeEscape = function (stringStart) {
    this.advance(); // 反斜線
    if (this.peek(0) === '\\') {
      this.advance();
      return '\\';
    }
    var width = 4;
    if (this.peek(0) === '+') {
      width = 6;
      this.advance();
    }
    var digits = '';
    while (digits.length < width && isHexDigit(this.peek(0))) {
      digits += this.advance();
    }
    if (digits.length !== width) {
      this.addError('Unicode 跳脫序列需要 ' + width +
        ' 位十六進位數字', stringStart);
      return digits ? String.fromCodePoint(parseInt(digits, 16)) : '';
    }
    var cp = parseInt(digits, 16);
    if (cp > 0x10ffff) {
      this.addError('Unicode 碼點超出範圍：' + digits, stringStart);
      return '\ufffd';
    }
    return String.fromCodePoint(cp);
  };

  // X'AB12' 二進位（blob）字面值；value 為 Uint8Array，另附 bytes 陣列。
  Scanner.prototype.scanBlob = function () {
    var start = this.mark();
    this.advanceN(2); // X'
    var hex = '';
    var closed = false;
    var reportedBad = false;
    while (!this.eof()) {
      var ch = this.peek(0);
      if (ch === "'") {
        this.advance();
        closed = true;
        break;
      }
      if (isHexDigit(ch)) {
        hex += ch;
      } else if (!isWhitespace(ch) && !reportedBad) {
        this.addError('Blob 字面值只能包含十六進位數字，' +
          '發現「' + ch + '」', start);
        reportedBad = true;
      }
      this.advance();
    }
    if (!closed) {
      this.addError('Blob 字面值未結束：缺少結尾的單引號', start);
    }
    if (hex.length % 2 === 1) {
      this.addError('Blob 字面值的十六進位位數必須是偶數', start);
      hex += '0';
    }
    var bytes = [];
    for (var i = 0; i < hex.length; i += 2) {
      bytes.push(parseInt(hex.substr(i, 2), 16));
    }
    this.pushToken('blob', new Uint8Array(bytes), start, {
      prefix: 'X',
      hex: hex.toUpperCase(),
      bytes: bytes
    });
    this.addSegment(start.pos, 'num');
  };

  // B'0101' 位元字串：驗證內容，value 保留位元字串本身。
  Scanner.prototype.scanBitString = function () {
    var start = this.mark();
    this.advanceN(2); // B'
    var bits = '';
    var closed = false;
    var reportedBad = false;
    while (!this.eof()) {
      var ch = this.peek(0);
      if (ch === "'") {
        this.advance();
        closed = true;
        break;
      }
      if (isBinaryDigit(ch)) {
        bits += ch;
      } else if (!reportedBad) {
        this.addError('位元字串只能包含 0 與 1，發現「' + ch + '」', start);
        reportedBad = true;
      }
      this.advance();
    }
    if (!closed) {
      this.addError('位元字串未結束：缺少結尾的單引號', start);
    }
    this.pushToken('string', bits, start, { prefix: 'B' });
    this.addSegment(start.pos, 'str');
  };

  // $$...$$ / $tag$...$tag$（PostgreSQL dollar quoting）。
  Scanner.prototype.scanDollarString = function (delimiter) {
    var start = this.mark();
    this.advanceN(delimiter.length);
    var value = '';
    var closed = false;
    while (!this.eof()) {
      if (this.startsWith(delimiter)) {
        this.advanceN(delimiter.length);
        closed = true;
        break;
      }
      value += this.advance();
    }
    if (!closed) {
      this.addError('Dollar 引號字串未結束：缺少結尾的「' +
        delimiter + '」', start);
    }
    this.pushToken('string', value, start, { prefix: delimiter });
    this.addSegment(start.pos, 'str');
  };

  // --- 引號識別字："name"、`name`、[name] ----------------------------
  Scanner.prototype.scanQuotedIdent = function () {
    var start = this.mark();
    var open = this.peek(0);
    var close = open === '[' ? ']' : open;
    this.advance();
    var value = '';
    var closed = false;
    while (!this.eof()) {
      var ch = this.peek(0);
      if (ch === close) {
        if (this.peek(1) === close) {
          value += close;
          this.advanceN(2);
        } else {
          this.advance();
          closed = true;
          break;
        }
      } else {
        value += this.advance();
      }
    }
    if (!closed) {
      this.addError('引號識別字未結束：缺少結尾的「' + close + '」', start);
    } else if (value === '') {
      this.addError('引號識別字不可為空', start);
    }
    this.pushToken('ident', value, start, {
      quoted: true,
      quote: open
    });
    this.addSegment(start.pos, 'ident');
  };

  // --- 識別字 / 關鍵字 / 前綴字串 ------------------------------------
  Scanner.prototype.scanWord = function () {
    var start = this.mark();
    var ch = this.peek(0);
    var next = this.peek(1);

    // 前綴字串：E'...'、N'...'、X'...'、B'...'、U&'...'
    if (next === "'" && 'eEnNxXbB'.indexOf(ch) >= 0) {
      var prefix = ch.toUpperCase();
      if (prefix === 'X') { this.scanBlob(); return; }
      if (prefix === 'B') { this.scanBitString(); return; }
      this.scanString(prefix);
      return;
    }
    if ((ch === 'u' || ch === 'U') && next === '&' &&
        this.peek(2) === "'") {
      this.scanString('U&');
      return;
    }
    // MySQL 字元集引入字串：_utf8'...'、_binary'...'
    if (ch === '_') {
      var introducer = /^_[A-Za-z0-9]+'/.exec(
        this.sql.slice(this.pos, this.pos + 32));
      if (introducer) {
        var charset = introducer[0].slice(1, -1);
        this.advanceN(charset.length + 1);
        // 已吃掉 _charset，接著以一般字串掃描，再修正 token 起點、
        // raw 與 highlight segment，讓三者都涵蓋完整原文。
        var segmentCount = this.segments.length;
        this.scanString(null);
        var token = this.tokens[this.tokens.length - 1];
        token.charset = charset;
        token.pos = start.pos;
        token.line = start.line;
        token.col = start.col;
        token.raw = this.sql.slice(start.pos, this.pos);
        if (this.segments.length > segmentCount) {
          var segment = this.segments[this.segments.length - 1];
          segment.text = '_' + charset + segment.text;
        }
        return;
      }
    }

    var word = '';
    while (!this.eof() && isIdentPart(this.peek(0))) {
      word += this.advance();
    }
    var upper = word.toUpperCase();
    if (KEYWORD_SET[upper]) {
      this.pushToken('keyword', upper, start, {
        category: KEYWORD_CATEGORY[upper],
        reserved: !!RESERVED_SET[upper]
      });
      this.addSegment(start.pos, 'kw');
    } else {
      this.pushToken('ident', word, start, { quoted: false });
      this.addSegment(start.pos, 'ident');
    }
  };

  // --- 參數佔位符 ------------------------------------------------------
  // ?、?NNN、$1、:name、@name、@@name、$name
  Scanner.prototype.scanParam = function () {
    var start = this.mark();
    var ch = this.peek(0);
    if (ch === '?') {
      this.advance();
      var digits = '';
      while (isDigit(this.peek(0))) digits += this.advance();
      var index;
      if (digits) {
        index = parseInt(digits, 10);
        if (index === 0) {
          this.addError('參數編號必須從 1 開始', start);
          index = 1;
        }
        if (index > this.paramCount) this.paramCount = index;
      } else {
        this.paramCount += 1;
        index = this.paramCount;
      }
      this.pushToken('param', index, start, { name: null });
      this.addSegment(start.pos, 'num');
      return;
    }
    if (ch === '$' && isDigit(this.peek(1))) {
      this.advance();
      var num = '';
      while (isDigit(this.peek(0))) num += this.advance();
      var dollarIndex = parseInt(num, 10);
      if (dollarIndex === 0) {
        this.addError('參數編號必須從 1 開始', start);
        dollarIndex = 1;
      }
      if (dollarIndex > this.paramCount) {
        this.paramCount = dollarIndex;
      }
      this.pushToken('param', dollarIndex, start, { name: null });
      this.addSegment(start.pos, 'num');
      return;
    }
    // 具名參數：:name / @name / @@name / $name
    var marker = ch;
    this.advance();
    if (ch === '@' && this.peek(0) === '@') {
      marker = '@@';
      this.advance();
    }
    var name = '';
    while (!this.eof() && isIdentPart(this.peek(0))) {
      name += this.advance();
    }
    if (!name) {
      this.addError('參數「' + marker + '」後面缺少名稱', start);
    }
    this.pushToken('param', name, start, { name: name, marker: marker });
    this.addSegment(start.pos, 'num');
  };

  // 判斷目前位置是否為 dollar quoting 開頭（$$ 或 $tag$），
  // 與 $1 參數、$name 具名參數區分。
  Scanner.prototype.dollarQuoteDelimiter = function () {
    var match = /^\$([A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/u
      .exec(this.sql.slice(this.pos, this.pos + 64));
    return match ? match[0] : null;
  };

  // --- 運算子 / 標點 ---------------------------------------------------
  Scanner.prototype.matchOperator = function () {
    var best = null;
    for (var i = 0; i < OPERATORS.length; i++) {
      var op = OPERATORS[i];
      if (this.startsWith(op) &&
          (!best || op.length > best.length)) {
        best = op;
      }
    }
    return best;
  };

  Scanner.prototype.scanOperator = function (op) {
    var start = this.mark();
    this.advanceN(op.length);
    this.pushToken('op', op, start, null);
    this.addSegment(start.pos, 'op');
  };

  Scanner.prototype.scanPunct = function (ch) {
    var start = this.mark();
    this.advance();
    this.pushToken('punct', ch, start, null);
    this.addSegment(start.pos, 'punct');
  };

  Scanner.prototype.scanIllegal = function () {
    var start = this.mark();
    var ch = this.peek(0);
    this.advance();
    var shown = ch < ' ' ? '控制字元' : '「' + ch + '」';
    this.addError('無法辨識的字元' + shown + '（' +
      codePointLabel(ch) + '）', start);
    this.others.push({
      type: 'illegal',
      value: ch,
      line: start.line,
      col: start.col,
      pos: start.pos,
      end: this.pos,
      raw: this.sql.slice(start.pos, this.pos)
    });
    this.addSegment(start.pos, 'plain');
  };

  // [ 可能是 SQL Server 引號識別字，也可能是陣列下標 arr[1]。
  // 前一個 token 是值（識別字、數字、字串、參數、) 或 ]）時視為下標；
  // ARRAY[1,2] 中 ARRAY 是關鍵字，同樣視為下標起始。
  Scanner.prototype.isSubscriptBracket = function () {
    var prev = this.tokens[this.tokens.length - 1];
    if (!prev) return false;
    if (prev.type === 'ident' || prev.type === 'number' ||
        prev.type === 'string' || prev.type === 'param' ||
        prev.type === 'blob') return true;
    if (prev.type === 'keyword' && prev.value === 'ARRAY') return true;
    return prev.type === 'punct' &&
      (prev.value === ')' || prev.value === ']');
  };

  // --- 主掃描迴圈 --------------------------------------------------------
  Scanner.prototype.scan = function () {
    while (!this.eof()) {
      var ch = this.peek(0);
      var next = this.peek(1);

      if (isWhitespace(ch)) {
        this.scanWhitespace();
      } else if (ch === '-' && next === '-') {
        this.scanLineComment('--');
      } else if (ch === '/' && next === '*') {
        this.scanBlockComment();
      } else if (ch === '#' && next !== '>' && next !== '-') {
        // #>、#>>、#- 是 JSON 運算子，其餘 # 開頭視為 MySQL 行註解。
        this.scanLineComment('#');
      } else if (isDigit(ch) || (ch === '.' && isDigit(next))) {
        this.scanNumber();
      } else if (ch === "'") {
        this.scanString(null);
      } else if (ch === '"' || ch === '`' ||
          (ch === '[' && !this.isSubscriptBracket())) {
        this.scanQuotedIdent();
      } else if (ch === '?') {
        this.scanParam();
      } else if (ch === '$') {
        var delimiter = this.dollarQuoteDelimiter();
        if (delimiter) {
          this.scanDollarString(delimiter);
        } else if (isDigit(next) || isIdentStart(next)) {
          this.scanParam();
        } else {
          this.scanIllegal();
        }
      } else if (ch === ':' && isIdentStart(next)) {
        this.scanParam();
      } else if (ch === '@' && (isIdentStart(next) ||
          (next === '@' && isIdentStart(this.peek(2))))) {
        this.scanParam();
      } else if (isIdentStart(ch)) {
        this.scanWord();
      } else if (PUNCTUATION.indexOf(ch) >= 0) {
        this.scanPunct(ch);
      } else {
        var op = this.matchOperator();
        if (op) {
          this.scanOperator(op);
        } else {
          this.scanIllegal();
        }
      }
    }
    var end = this.mark();
    this.tokens.push({
      type: 'eof',
      value: null,
      line: end.line,
      col: end.col,
      pos: end.pos,
      end: end.pos,
      endLine: end.line,
      endCol: end.col,
      raw: ''
    });
    return this;
  };

  function runScanner(sql) {
    return new Scanner(normalizeInput(sql)).scan();
  }

  // tokenize(sql) -> { tokens, errors, comments }
  // tokens 最後一筆恆為 eof；註解不進 tokens，另存 comments。
  function tokenize(sql) {
    var scanner = runScanner(sql);
    return {
      tokens: scanner.tokens,
      errors: scanner.errors,
      comments: scanner.comments
    };
  }

  // highlight(sql) -> [{text, cls}]，cls 為
  // kw | str | num | ident | op | comment | punct | plain。
  // 所有 text 串接後與輸入完全相同，UI 可直接逐段上色。
  function highlight(sql) {
    var scanner = runScanner(sql);
    var merged = [];
    scanner.segments.forEach(function (segment) {
      var last = merged[merged.length - 1];
      if (last && last.cls === segment.cls) {
        last.text += segment.text;
      } else {
        merged.push({ text: segment.text, cls: segment.cls });
      }
    });
    return merged;
  }

  // ------------------------------------------------------------------
  // format(sql, options)：token 驅動的 SQL 美化排版
  // options.indent：縮排寬度（數字）或字串，預設 2 個空白。
  // options.keywordCase：'upper'（預設）| 'lower' | 'preserve'。
  // 註解會保留；無法辨識的字元以原文保留，排版永遠不會丟內容。
  // ------------------------------------------------------------------
  var CLAUSE_KEYWORDS = {
    FROM: true, WHERE: true, HAVING: true, LIMIT: true, FETCH: true,
    WINDOW: true, RETURNING: true, QUALIFY: true
  };
  var JOIN_MODIFIERS = {
    INNER: true, LEFT: true, RIGHT: true, FULL: true, CROSS: true,
    NATURAL: true
  };
  var SET_OPERATORS = {
    UNION: true, INTERSECT: true, EXCEPT: true, MINUS: true
  };

  function format(sql, options) {
    var opts = options || {};
    var indentUnit = typeof opts.indent === 'string' ? opts.indent :
      new Array((typeof opts.indent === 'number' ? opts.indent : 2) + 1)
        .join(' ');
    var keywordCase = opts.keywordCase || 'upper';
    var source = normalizeInput(sql);
    var scanned = runScanner(source);

    // 把 token 與註解依位置合併，eof 不參與排版。
    var items = scanned.tokens.filter(function (t) {
      return t.type !== 'eof';
    }).concat(scanned.comments).concat(scanned.others)
      .sort(function (a, b) {
      return a.pos - b.pos;
    });
    if (!items.length) return '';

    function meaningfulAt(index, step) {
      var i = index + step;
      while (i >= 0 && i < items.length && items[i].type === 'comment') {
        i += step;
      }
      return (i >= 0 && i < items.length) ? items[i] : null;
    }
    function isKw(token, word) {
      return !!token && token.type === 'keyword' && token.value === word;
    }

    // 預先計算：哪些 '(' 是多行區塊（子查詢 / DDL 欄位表 / 過長清單），
    // 以及哪些 SELECT / SET 的清單需要逐項換行。
    var multilineParen = Object.create(null);
    var ddlParen = Object.create(null);
    var multilineList = Object.create(null);
    (function precompute() {
      var stack = [];
      items.forEach(function (item, index) {
        if (item.type === 'punct' && item.value === '(') {
          stack.push(index);
        } else if (item.type === 'punct' && item.value === ')') {
          var open = stack.pop();
          if (open === undefined) return;
          var hasClause = false;
          var hasComma = false;
          var length = 0;
          for (var i = open + 1; i < index; i++) {
            var inner = items[i];
            length += (inner.raw || '').length + 1;
            if (inner.type === 'keyword' &&
                (inner.value === 'SELECT' || inner.value === 'WITH' ||
                 inner.value === 'VALUES')) {
              hasClause = true;
            }
            if (inner.type === 'punct' && inner.value === ',') {
              hasComma = true;
            }
          }
          // CREATE TABLE [IF NOT EXISTS] [schema.]t ( ... ) 欄位表逐行排；
          // 精確比對避免誤判 CREATE TABLE t AS SELECT COUNT(*) 這類括號。
          var ddl = false;
          var j = open - 1;
          while (j >= 0 && (items[j].type === 'ident' ||
              (items[j].type === 'punct' && items[j].value === '.'))) {
            j -= 1;
          }
          while (j >= 0 && items[j].type === 'keyword' &&
              (items[j].value === 'IF' || items[j].value === 'NOT' ||
               items[j].value === 'EXISTS')) {
            j -= 1;
          }
          if (j >= 0 && (isKw(items[j], 'TABLE') ||
              isKw(items[j], 'VIEW'))) {
            ddl = true;
          }
          if (hasClause || ddl || (hasComma && length > 72)) {
            multilineParen[open] = true;
          }
          if (ddl) ddlParen[open] = true;
        }
        if (isKw(item, 'SELECT') || isKw(item, 'SET')) {
          var depth = 0;
          var commas = 0;
          for (var k = index + 1; k < items.length; k++) {
            var t = items[k];
            if (t.type === 'punct' && t.value === '(') depth += 1;
            if (t.type === 'punct' && t.value === ')') {
              if (depth === 0) break;
              depth -= 1;
            }
            if (depth === 0 && t.type === 'punct' &&
                (t.value === ',')) commas += 1;
            if (depth === 0 && t.type === 'punct' && t.value === ';') break;
            if (depth === 0 && t.type === 'keyword' &&
                (t.value === 'FROM' || t.value === 'WHERE' ||
                 t.value === 'RETURNING' || t.value === 'GROUP' ||
                 t.value === 'ORDER' || t.value === 'LIMIT')) break;
          }
          if (commas >= 1) multilineList[index] = true;
        }
      });
    })();

    var lines = [];
    var cur = '';
    var curLevel = 0;
    var pendingLevel = null; // 下一個 token 前要換行到此縮排層級
    var blankPending = false;
    var prev = null;
    var prevUnary = false;
    var forceSpace = false;
    var betweenDepth = 0;
    var caseStack = [];
    var frames = [{
      kind: 'root', clause: null, multiline: false, listMultiline: false
    }];

    function frame() { return frames[frames.length - 1]; }
    function baseLevel() {
      var level = 0;
      frames.forEach(function (f) { if (f.multiline) level += 1; });
      return level;
    }
    function indentText(level) {
      var text = '';
      for (var i = 0; i < level; i++) text += indentUnit;
      return text;
    }
    function flushLine() {
      if (cur.trim() !== '') lines.push(cur.replace(/\s+$/, ''));
      cur = '';
    }
    function newline(level) {
      flushLine();
      curLevel = level;
      pendingLevel = null;
      forceSpace = false;
    }
    function write(text, spaceBefore) {
      if (pendingLevel !== null) {
        var level = pendingLevel;
        newline(level);
      }
      if (cur === '') {
        if (blankPending && lines.length) lines.push('');
        blankPending = false;
        cur = indentText(curLevel) + text;
      } else {
        cur += (spaceBefore ? ' ' : '') + text;
      }
      forceSpace = false;
    }
    function renderToken(token) {
      if (token.type !== 'keyword') return token.raw;
      if (keywordCase === 'lower') return token.value.toLowerCase();
      if (keywordCase === 'preserve') return token.raw;
      return token.value;
    }
    function isUnaryContext() {
      if (!prev) return true;
      if (prev.type === 'op') return true;
      if (prev.type === 'punct') {
        return prev.value === '(' || prev.value === ',' ||
          prev.value === ';' || prev.value === '[';
      }
      if (prev.type === 'keyword') {
        // 只有運算子性質的關鍵字後面，+/- 才是一元運算子；
        // CURRENT_TIMESTAMP - INTERVAL、x::INT - 1 是二元減法。
        var operatorLike = {
          AND: true, OR: true, NOT: true, WHEN: true, THEN: true,
          ELSE: true, SELECT: true, WHERE: true, HAVING: true,
          ON: true, IN: true, IS: true, BETWEEN: true, LIKE: true,
          GLOB: true, CASE: true, UNION: true, INTERSECT: true,
          EXCEPT: true, VALUES: true, SET: true, RETURNING: true,
          LIMIT: true, OFFSET: true, BY: true, AS: true, DISTINCT: true,
          ALL: true, CHECK: true, DEFAULT: true
        };
        return !!operatorLike[prev.value];
      }
      return false;
    }
    function spaceBefore(token, unary, index) {
      if (!prev || cur === '') return false;
      if (forceSpace) return true;
      if (prevUnary) return false;
      if (token.type === 'punct') {
        if (token.value === ',' || token.value === ';' ||
            token.value === ')' || token.value === '.' ||
            token.value === ']') return false;
        if (token.value === '(') {
          // DDL 欄位表與 INSERT 欄位清單前加空白，與函數呼叫區分。
          if (ddlParen[index]) return true;
          if (prev.type === 'ident' && frame().clause === 'INSERT') {
            return true;
          }
          if (prev.type === 'ident') return false;
          if (prev.type === 'keyword' && FUNCTION_SET[prev.value]) {
            return false;
          }
          if (prev.type === 'punct' &&
              (prev.value === ')' || prev.value === ']')) return false;
          return true;
        }
        if (token.value === '[') {
          return !(prev.type === 'ident' ||
            (prev.type === 'punct' &&
             (prev.value === ')' || prev.value === ']')));
        }
        return true;
      }
      if (prev.type === 'punct' &&
          (prev.value === '(' || prev.value === '[' ||
           prev.value === '.')) return false;
      if (token.type === 'op' && token.value === '::') return false;
      if (prev.type === 'op' && prev.value === '::') return false;
      if (unary && prev.type === 'punct' && prev.value === ',') {
        return true;
      }
      return true;
    }

    items.forEach(function (item, index) {
      var next = meaningfulAt(index, 1);

      if (item.type === 'comment') {
        if (item.kind === 'line') {
          write(item.raw, cur.trim() !== '');
          newline(curLevel);
          pendingLevel = curLevel;
        } else {
          write(item.raw, cur.trim() !== '');
          forceSpace = true;
        }
        return;
      }

      var unary = item.type === 'op' &&
        (item.value === '-' || item.value === '+' ||
         item.value === '~' || item.value === '!') && isUnaryContext();
      var clause = frame().clause;
      // 子句換行只在語句層級（root / 子查詢）發生，避免
      // OVER (PARTITION BY ... ORDER BY ...) 與 EXTRACT(YEAR FROM d)
      // 這類函數括號內的關鍵字被誤判為子句。
      var inClauseFrame = frame().kind === 'root' ||
        frame().kind === 'subquery';

      // --- 換行決策（寫入 token 之前） ---
      if (item.type === 'keyword') {
        var word = item.value;
        if (word === 'SELECT') {
          if (cur.trim() !== '' && pendingLevel === null &&
              !(prev && prev.type === 'punct' && prev.value === '(')) {
            pendingLevel = baseLevel();
          }
          frame().clause = 'SELECT';
          frame().listMultiline = !!multilineList[index];
        } else if (CLAUSE_KEYWORDS[word] && inClauseFrame) {
          // DELETE FROM 保持同行，其餘子句關鍵字換行。
          if (cur.trim() !== '' &&
              !(word === 'FROM' && isKw(prev, 'DELETE'))) {
            pendingLevel = baseLevel();
          }
          frame().clause = word;
          frame().listMultiline = false;
        } else if ((word === 'GROUP' || word === 'ORDER') &&
            inClauseFrame) {
          if (isKw(next, 'BY')) {
            if (cur.trim() !== '') pendingLevel = baseLevel();
            frame().clause = word;
            frame().listMultiline = false;
          }
        } else if (word === 'OFFSET' && inClauseFrame) {
          if (clause !== 'LIMIT' && cur.trim() !== '') {
            pendingLevel = baseLevel();
          }
          frame().clause = 'OFFSET';
        } else if (word === 'VALUES') {
          if (cur.trim() !== '' && !isKw(prev, 'INSERT')) {
            pendingLevel = baseLevel();
          }
          frame().clause = 'VALUES';
          frame().listMultiline = false;
        } else if (word === 'SET' && !isKw(prev, 'ON')) {
          // UPDATE ... SET 換行；ON DELETE SET NULL 保持同行。
          var prevPrev = meaningfulAt(index, -2);
          var inForeignKey = isKw(prev, 'DELETE') ||
            (isKw(prev, 'UPDATE') &&
             (isKw(prevPrev, 'ON') || isKw(prevPrev, 'DO')));
          if (!inForeignKey && cur.trim() !== '' &&
              (clause === 'UPDATE' || isKw(prev, 'UPDATE') ||
               prev && prev.type === 'ident')) {
            pendingLevel = baseLevel();
            frame().clause = 'SET';
            frame().listMultiline = !!multilineList[index];
          }
        } else if (SET_OPERATORS[word]) {
          if (cur.trim() !== '') pendingLevel = baseLevel();
          frame().clause = word;
          frame().listMultiline = false;
        } else if (JOIN_MODIFIERS[word] && isKw(next, 'JOIN')) {
          if (cur.trim() !== '') pendingLevel = baseLevel();
          frame().clause = 'JOIN';
        } else if (word === 'JOIN') {
          var prevIsModifier = prev && prev.type === 'keyword' &&
            JOIN_MODIFIERS[prev.value];
          if (!prevIsModifier && cur.trim() !== '') {
            pendingLevel = baseLevel();
          }
          frame().clause = 'JOIN';
        } else if (word === 'ON' && isKw(next, 'CONFLICT')) {
          if (cur.trim() !== '') pendingLevel = baseLevel();
          frame().clause = 'ON';
        } else if (word === 'ON' && clause === 'JOIN') {
          frame().clause = 'ON';
        } else if (word === 'AND' || word === 'OR') {
          if (word === 'AND' && betweenDepth > 0) {
            betweenDepth -= 1;
          } else if ((frame().kind === 'root' ||
                      frame().kind === 'subquery') &&
                     (clause === 'WHERE' || clause === 'HAVING' ||
                      clause === 'ON' || clause === 'QUALIFY')) {
            pendingLevel = baseLevel() + 1;
          }
        } else if (word === 'BETWEEN') {
          betweenDepth += 1;
        } else if (word === 'WHEN' || word === 'ELSE') {
          if (caseStack.length) {
            pendingLevel = caseStack[caseStack.length - 1] + 1;
          }
        } else if (word === 'END' && caseStack.length) {
          pendingLevel = caseStack.pop();
        } else if (word === 'UPDATE' && !isKw(prev, 'DO') &&
                   !isKw(prev, 'ON') && cur.trim() !== '' &&
                   clause !== 'UPDATE') {
          // ON CONFLICT DO UPDATE / ON UPDATE CASCADE 不換行，
          // 一般 UPDATE 語句若接在其他內容後則換行。
          if (prev && prev.type === 'punct' && prev.value === ';') {
            pendingLevel = baseLevel();
          }
          frame().clause = 'UPDATE';
        } else if (word === 'WITH' && cur.trim() !== '' &&
                   !(prev && prev.type === 'punct' &&
                     prev.value === '(')) {
          pendingLevel = baseLevel();
          frame().clause = 'WITH';
        }
        if (word === 'UPDATE' && frame().clause !== 'SET') {
          frame().clause = 'UPDATE';
        }
        if (word === 'INSERT' || word === 'DELETE' ||
            word === 'CREATE' || word === 'ALTER' || word === 'DROP') {
          if (!isKw(prev, 'ON')) frame().clause = word;
        }
      }

      if (item.type === 'punct' && item.value === ')') {
        var popped = frames.length > 1 ? frames.pop() : frame();
        if (popped.multiline) pendingLevel = baseLevel();
        write(')', false);
        prev = item;
        prevUnary = false;
        return;
      }

      write(renderToken(item), spaceBefore(item, unary, index));
      prevUnary = unary;

      // --- 寫入之後的狀態更新 ---
      if (item.type === 'keyword' && item.value === 'CASE') {
        caseStack.push(curLevel);
      }
      if (item.type === 'keyword' &&
          (item.value === 'SELECT' || item.value === 'SET') &&
          frame().listMultiline &&
          !(item.value === 'SET' && frame().clause !== 'SET')) {
        // SELECT DISTINCT / ALL 要留在同一行，之後才逐項換行。
        if (!isKw(next, 'DISTINCT') && !isKw(next, 'ALL')) {
          pendingLevel = baseLevel() + 1;
        }
      }
      if (item.type === 'keyword' &&
          (item.value === 'DISTINCT' || item.value === 'ALL') &&
          frame().clause === 'SELECT' && frame().listMultiline &&
          isKw(prev, 'SELECT')) {
        pendingLevel = baseLevel() + 1;
      }
      if (item.type === 'punct' && item.value === '(') {
        var kind = 'group';
        if (next && next.type === 'keyword' &&
            (next.value === 'SELECT' || next.value === 'WITH' ||
             next.value === 'VALUES')) {
          kind = 'subquery';
        } else if (prev && prev.type === 'ident') {
          kind = 'function';
        } else if (prev && prev.type === 'keyword' &&
                   FUNCTION_SET[prev.value]) {
          kind = 'function';
        } else if (isKw(prev, 'IN') || isKw(prev, 'VALUES')) {
          kind = 'list';
        }
        var multiline = !!multilineParen[index];
        if (ddlParen[index]) kind = 'ddl';
        else if (multiline && kind === 'group') kind = 'ddl';
        frames.push({
          kind: kind, clause: null, multiline: multiline,
          listMultiline: false
        });
        if (multiline) pendingLevel = baseLevel();
      }
      if (item.type === 'punct' && item.value === ',') {
        var f = frame();
        if (f.kind === 'ddl') {
          pendingLevel = baseLevel();
        } else if (f.multiline &&
            (f.kind === 'function' || f.kind === 'list')) {
          pendingLevel = baseLevel();
        } else if ((f.clause === 'SELECT' || f.clause === 'SET') &&
                   f.listMultiline) {
          pendingLevel = baseLevel() + 1;
        } else if (f.clause === 'WITH' && prev &&
                   prev.type === 'punct' && prev.value === ')') {
          pendingLevel = baseLevel();
        } else if (f.clause === 'VALUES' && prev &&
                   prev.type === 'punct' && prev.value === ')' &&
                   next && next.type === 'punct' && next.value === '(') {
          pendingLevel = baseLevel() + 1;
        } else {
          forceSpace = true;
        }
      }
      if (item.type === 'punct' && item.value === ';') {
        newline(0);
        blankPending = opts.blankLineBetweenStatements !== false;
        frames = [{
          kind: 'root', clause: null, multiline: false,
          listMultiline: false
        }];
        caseStack = [];
        betweenDepth = 0;
        pendingLevel = 0;
      }
      prev = item;
    });

    flushLine();
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines.join('\n');
  }

  // ------------------------------------------------------------------
  // 輔助工具：切分語句、移除註解、引用跳脫、自動完成、摘要
  // ------------------------------------------------------------------

  // splitStatements(sql) -> [String]
  // 依分號切分多條語句；字串與註解中的分號不會誤切，
  // CREATE TRIGGER 的 BEGIN ... END 區塊內分號也不切。
  // 回傳的每條語句不含結尾分號、已去除前後空白。
  function splitStatements(sql) {
    var source = normalizeInput(sql);
    var result = tokenize(source);
    var statements = [];
    var startPos = null;
    var depth = 0;
    var inTrigger = false;
    var sawCreate = false;

    result.tokens.forEach(function (token) {
      if (token.type === 'eof') return;
      if (startPos === null) startPos = token.pos;
      if (token.type === 'keyword') {
        if (token.value === 'CREATE') sawCreate = true;
        if (token.value === 'TRIGGER' && sawCreate) inTrigger = true;
        if (token.value === 'BEGIN' && inTrigger) depth += 1;
        if (token.value === 'CASE' && depth > 0) depth += 1;
        if (token.value === 'END' && depth > 0) depth -= 1;
      }
      if (token.type === 'punct' && token.value === ';' && depth === 0) {
        var text = source.slice(startPos, token.pos).trim();
        if (text) statements.push(text);
        startPos = null;
        inTrigger = false;
        sawCreate = false;
      }
    });
    if (startPos !== null) {
      var tail = source.slice(startPos).trim();
      if (tail) statements.push(tail);
    }
    return statements;
  }

  // stripComments(sql, options)：移除註解。
  // 預設以空白取代並保留換行，讓後續錯誤的行號不位移；
  // options.replaceWith 可指定取代字串（例如 '' 直接刪除）。
  function stripComments(sql, options) {
    var source = normalizeInput(sql);
    var opts = options || {};
    var comments = tokenize(source).comments;
    if (!comments.length) return source;
    var out = '';
    var cursor = 0;
    comments.forEach(function (comment) {
      out += source.slice(cursor, comment.pos);
      if (typeof opts.replaceWith === 'string') {
        out += opts.replaceWith;
      } else {
        out += comment.raw.replace(/[^\n\r]/g, ' ');
      }
      cursor = comment.end;
    });
    out += source.slice(cursor);
    return out;
  }

  // quoteIdent(name, style)：把名稱包成引號識別字並跳脫內部引號。
  // style 可為 '"'（預設）、'`' 或 '['。
  function quoteIdent(name, style) {
    if (typeof name !== 'string' || name === '') {
      throw new TypeError('識別字名稱必須是非空字串');
    }
    var quote = style || '"';
    if (quote === '[') {
      return '[' + name.replace(/\]/g, ']]') + ']';
    }
    if (quote !== '"' && quote !== '`') {
      throw new TypeError('不支援的識別字引號樣式：「' + quote + '」');
    }
    var escaped = name.split(quote).join(quote + quote);
    return quote + escaped + quote;
  }

  // quoteString(value, options)：產生 SQL 字串字面值。
  // options.escapeString 為 true 時產生 E'...' 並跳脫反斜線與控制字元。
  function quoteString(value, options) {
    var opts = options || {};
    var text = value === null || value === undefined ? '' : String(value);
    if (!opts.escapeString) {
      return "'" + text.replace(/'/g, "''") + "'";
    }
    var escaped = text
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t')
      .replace(/\0/g, '\\0');
    return "E'" + escaped + "'";
  }

  // escapeLikePattern(value, escapeChar)：跳脫 LIKE 萬用字元 % 與 _，
  // 搭配 ESCAPE 子句使用，避免使用者輸入被當成樣式。
  function escapeLikePattern(value, escapeChar) {
    var esc = escapeChar || '\\';
    var text = value === null || value === undefined ? '' : String(value);
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (ch === '%' || ch === '_' || ch === esc) out += esc;
      out += ch;
    }
    return out;
  }

  var CATEGORY_LABELS = {
    clause: '子句關鍵字',
    join: 'JOIN 關鍵字',
    setOperation: '集合運算關鍵字',
    dml: '資料操作關鍵字',
    ddl: '資料定義關鍵字',
    logic: '邏輯關鍵字',
    ordering: '排序關鍵字',
    transaction: '交易關鍵字',
    admin: '管理關鍵字',
    type: '資料型別',
    windowFrame: '視窗函數關鍵字',
    special: '特殊關鍵字'
  };

  function keywordsStartingWith(prefix) {
    var needle = typeof prefix === 'string' ?
      prefix.trim().toUpperCase() : '';
    return KEYWORDS.filter(function (word) {
      return word.indexOf(needle) === 0;
    });
  }

  // completions(prefix, limit)：編輯器自動完成候選，
  // 含關鍵字與內建函數，去重後依字母排序。
  function completions(prefix, limit) {
    var needle = typeof prefix === 'string' ?
      prefix.trim().toUpperCase() : '';
    var max = typeof limit === 'number' && limit > 0 ? limit : 50;
    var seen = Object.create(null);
    var out = [];
    KEYWORDS.forEach(function (word) {
      if (word.indexOf(needle) === 0 && !seen[word]) {
        seen[word] = true;
        out.push({
          label: word,
          kind: 'keyword',
          detail: CATEGORY_LABELS[KEYWORD_CATEGORY[word]] || '關鍵字'
        });
      }
    });
    FUNCTION_NAMES.forEach(function (name) {
      if (name.indexOf(needle) === 0 && !seen[name]) {
        seen[name] = true;
        out.push({ label: name, kind: 'function', detail: '內建函數' });
      }
    });
    out.sort(function (a, b) {
      return a.label < b.label ? -1 : (a.label > b.label ? 1 : 0);
    });
    return out.slice(0, max);
  }

  // describeToken(token)：給 UI 顯示的 zh-TW token 說明。
  function describeToken(token) {
    if (!token || typeof token !== 'object') return '未知 token';
    switch (token.type) {
      case 'keyword':
        return '關鍵字 ' + token.value + '（' +
          (CATEGORY_LABELS[token.category] || '關鍵字') + '）';
      case 'ident':
        return (token.quoted ? '引號識別字 ' : '識別字 ') + token.value;
      case 'number':
        return '數字 ' + token.raw;
      case 'string':
        return '字串「' + token.value + '」';
      case 'blob':
        return 'Blob 字面值（' + token.bytes.length + ' 位元組）';
      case 'op':
        return '運算子 ' + token.value;
      case 'punct':
        return '標點 ' + token.value;
      case 'param':
        return token.name ? '具名參數 ' + token.raw :
          '參數 #' + token.value;
      case 'comment':
        return token.kind === 'line' ? '行註解' : '區塊註解';
      case 'eof':
        return '輸入結尾';
      default:
        return '未知 token（' + token.type + '）';
    }
  }

  // tokenAt(sql, pos)：找出涵蓋指定位移的 token 或註解，
  // 落在空白處回傳 null；pos 超出結尾回傳 eof token。
  function tokenAt(sql, pos) {
    var source = normalizeInput(sql);
    var scanned = runScanner(source);
    var i;
    for (i = 0; i < scanned.comments.length; i++) {
      var comment = scanned.comments[i];
      if (pos >= comment.pos && pos < comment.end) return comment;
    }
    for (i = 0; i < scanned.tokens.length; i++) {
      var token = scanned.tokens[i];
      if (token.type === 'eof') return token;
      if (pos >= token.pos && pos < token.end) return token;
    }
    return null;
  }

  // extractTableNames(sql)：粗略擷取 FROM / JOIN / INTO / UPDATE /
  // TABLE 之後的資料表名（供 UI 顯示與相依分析；CTE 名稱會排除）。
  function extractTableNames(sql) {
    var tokens = tokenize(sql).tokens.filter(function (t) {
      return t.type !== 'eof';
    });
    var cteNames = Object.create(null);
    var tables = [];
    var seen = Object.create(null);

    function readQualifiedName(index) {
      var first = tokens[index];
      if (!first || first.type !== 'ident') return null;
      var name = first.value;
      var dot = tokens[index + 1];
      var second = tokens[index + 2];
      if (dot && dot.type === 'punct' && dot.value === '.' &&
          second && second.type === 'ident') {
        name += '.' + second.value;
      }
      return name;
    }

    tokens.forEach(function (token, index) {
      // CTE 定義：WITH name AS (...) 或 , name AS (...)
      if (token.type === 'ident') {
        var after = tokens[index + 1];
        var before = tokens[index - 1];
        var afterAs = after && after.type === 'keyword' &&
          after.value === 'AS';
        var afterWithOrComma = before &&
          ((before.type === 'keyword' && before.value === 'WITH') ||
           (before.type === 'punct' && before.value === ','));
        if (afterAs && afterWithOrComma) {
          cteNames[token.value.toLowerCase()] = true;
        }
      }
    });

    tokens.forEach(function (token, index) {
      if (token.type !== 'keyword') return;
      var triggers = {
        FROM: true, JOIN: true, INTO: true, UPDATE: true,
        TABLE: true
      };
      if (!triggers[token.value]) return;
      // UPDATE 只在語句開頭或 DO 之後算資料表，避免 ON UPDATE CASCADE。
      if (token.value === 'UPDATE') {
        var before = tokens[index - 1];
        if (before && before.type === 'keyword' &&
            before.value === 'ON') return;
      }
      var name = readQualifiedName(index + 1);
      if (!name) return;
      var key = name.toLowerCase();
      if (cteNames[key] || seen[key]) return;
      seen[key] = true;
      tables.push(name);
    });
    return tables;
  }

  // validate(sql)：詞彙層級檢查摘要（不做語法分析）。
  function validate(sql) {
    var result = tokenize(sql);
    var params = [];
    var tokenCount = 0;
    result.tokens.forEach(function (token) {
      if (token.type === 'eof') return;
      tokenCount += 1;
      if (token.type === 'param') {
        params.push({
          value: token.value,
          name: token.name || null,
          raw: token.raw,
          line: token.line,
          col: token.col
        });
      }
    });
    return {
      ok: result.errors.length === 0,
      errors: result.errors,
      tokenCount: tokenCount,
      commentCount: result.comments.length,
      params: params,
      statementCount: splitStatements(sql).length
    };
  }

  // summarize(sql)：token 類型計數與用到的關鍵字，供統計面板使用。
  function summarize(sql) {
    var result = tokenize(sql);
    var counts = Object.create(null);
    var usedKeywords = Object.create(null);
    result.tokens.forEach(function (token) {
      counts[token.type] = (counts[token.type] || 0) + 1;
      if (token.type === 'keyword') usedKeywords[token.value] = true;
    });
    return {
      counts: counts,
      keywords: Object.keys(usedKeywords).sort(),
      tables: extractTableNames(sql),
      comments: result.comments.length,
      errors: result.errors.length
    };
  }

  KOS.data.sqlLexer = {
    tokenize: tokenize,
    lex: tokenize,
    highlight: highlight,
    format: format,
    prettyPrint: format,
    isKeyword: isKeyword,
    isReservedKeyword: isReservedKeyword,
    isFunctionName: isFunctionName,
    keywordCategory: keywordCategory,
    keywordsStartingWith: keywordsStartingWith,
    completions: completions,
    splitStatements: splitStatements,
    stripComments: stripComments,
    quoteIdent: quoteIdent,
    quoteString: quoteString,
    escapeLikePattern: escapeLikePattern,
    describeToken: describeToken,
    tokenAt: tokenAt,
    extractTableNames: extractTableNames,
    validate: validate,
    summarize: summarize,
    KEYWORDS: KEYWORDS,
    KEYWORD_GROUPS: KEYWORD_GROUPS,
    RESERVED_KEYWORDS: RESERVED_KEYWORDS,
    FUNCTION_NAMES: FUNCTION_NAMES,
    OPERATORS: OPERATORS,
    PUNCTUATION: PUNCTUATION
  };
})();
