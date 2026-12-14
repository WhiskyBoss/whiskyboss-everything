/* WhiskyBoss Everything — SQL 遞迴下降解析器 (data-sql-parser.js)
 * 零相依、純 script。優先使用 KOS.data.sqlLexer.tokenize，
 * 若詞法分析器尚未載入，內建精簡 fallback tokenizer 讓本檔可獨立測試。
 * AST 契約見 SPEC / 任務說明；額外欄位僅在對應語法出現時才附加，
 * 核心節點形狀保持契約一致，供 SQL 引擎團隊直接消費。
 */
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  KOS.data = KOS.data || {};

  /* ============================================================
   * 關鍵字與保留字集合
   * ============================================================ */

  var KEYWORDS = new Set([
    'SELECT', 'FROM', 'WHERE', 'GROUP', 'BY', 'HAVING', 'ORDER', 'LIMIT',
    'OFFSET', 'UNION', 'INTERSECT', 'EXCEPT', 'ALL', 'DISTINCT', 'AS',
    'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER', 'CROSS', 'NATURAL',
    'ON', 'USING', 'AND', 'OR', 'NOT', 'IN', 'BETWEEN', 'LIKE', 'GLOB',
    'IS', 'NULL', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'EXISTS',
    'CAST', 'TRUE', 'FALSE', 'CREATE', 'TABLE', 'DROP', 'INDEX', 'VIEW',
    'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'BEGIN',
    'COMMIT', 'ROLLBACK', 'EXPLAIN', 'ALTER', 'ADD', 'RENAME', 'TO',
    'COLUMN', 'PRIMARY', 'KEY', 'FOREIGN', 'REFERENCES', 'CHECK',
    'UNIQUE', 'DEFAULT', 'CONSTRAINT', 'IF', 'TEMP', 'TEMPORARY',
    'REPLACE', 'IGNORE', 'ABORT', 'FAIL', 'WITH', 'RECURSIVE',
    'MATERIALIZED', 'RETURNING', 'CONFLICT', 'DO', 'NOTHING', 'EXCLUDED',
    'ASC', 'DESC', 'NULLS', 'FIRST', 'LAST', 'ESCAPE', 'COLLATE',
    'CURRENT_TIMESTAMP', 'CURRENT_DATE', 'CURRENT_TIME', 'CURRENT_USER',
    'AUTOINCREMENT', 'AUTO_INCREMENT', 'GENERATED', 'ALWAYS', 'STORED',
    'VIRTUAL', 'WITHOUT', 'ROWID', 'STRICT', 'TRIGGER', 'BEFORE',
    'AFTER', 'INSTEAD', 'OF', 'EACH', 'ROW', 'SAVEPOINT', 'RELEASE',
    'TRANSACTION', 'DEFERRED', 'IMMEDIATE', 'EXCLUSIVE', 'PRAGMA',
    'VACUUM', 'ANALYZE', 'REINDEX', 'ATTACH', 'DETACH', 'DATABASE',
    'SCHEMA', 'GRANT', 'REVOKE', 'PRIVILEGES', 'PUBLIC', 'TRUNCATE',
    'SHOW', 'DESCRIBE', 'USE', 'OVER', 'PARTITION', 'FILTER', 'WINDOW',
    'ROWS', 'RANGE', 'GROUPS', 'UNBOUNDED', 'PRECEDING', 'FOLLOWING',
    'CURRENT', 'TIES', 'NO', 'OTHERS', 'CASCADE', 'RESTRICT', 'ACTION',
    'MATCH', 'SIMPLE', 'PARTIAL', 'DEFERRABLE', 'INITIALLY', 'QUERY',
    'PLAN', 'INT', 'INTEGER', 'BIGINT', 'SMALLINT', 'TINYINT', 'VARCHAR',
    'CHAR', 'TEXT', 'REAL', 'FLOAT', 'DOUBLE', 'PRECISION', 'DECIMAL',
    'NUMERIC', 'BOOLEAN', 'BOOL', 'DATE', 'DATETIME', 'TIMESTAMP',
    'TIME', 'BLOB', 'JSON', 'UUID', 'SERIAL', 'UNSIGNED', 'SIGNED',
    'VARYING', 'CHARACTER', 'NATIONAL', 'BIT', 'INTERVAL', 'EXTRACT',
    'TRIM', 'BOTH', 'LEADING', 'TRAILING', 'SUBSTRING', 'POSITION',
    'OVERLAY', 'PLACING', 'FOR', 'YEAR', 'MONTH', 'DAY', 'HOUR',
    'MINUTE', 'SECOND', 'EPOCH', 'DOW', 'DOY', 'QUARTER', 'WEEK',
    'ISNULL', 'NOTNULL', 'GLOB', 'REGEXP', 'SOUNDS', 'SIMILAR',
    'ANY', 'SOME', 'ONLY', 'PERCENT', 'FETCH', 'NEXT', 'TIES',
    'GLOBAL', 'LOCAL', 'SESSION', 'ENGINE', 'COMMENT', 'OWNER',
    'PASSWORD', 'USER', 'ROLE', 'SEQUENCE', 'FUNCTION', 'PROCEDURE',
    'RETURNS', 'DECLARE', 'LOOP', 'WHILE', 'REPEAT', 'UNTIL', 'HANDLER',
    'CURSOR', 'OPEN', 'CLOSE', 'CALL', 'LOCK', 'UNLOCK', 'FLUSH',
    'KILL', 'RESET', 'START', 'STOP', 'COPY', 'LISTEN', 'NOTIFY',
    'CLUSTER', 'DISCARD', 'LOAD', 'SECURITY', 'LABEL', 'REFRESH',
    'IMPORT', 'EXPORT', 'MERGE', 'MATCHED', 'SOURCE', 'TARGET',
    'LATERAL', 'TABLESAMPLE', 'REPEATABLE', 'BERNOULLI', 'PIVOT',
    'UNPIVOT', 'QUALIFY', 'CONNECT', 'PRIOR', 'MINUS', 'DUAL',
    'SYSDATE', 'ROWNUM', 'LEVEL', 'INDENT', 'SPACE', 'TYPE', 'NAME',
    'VALUE', 'STATUS', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'COALESCE',
    'NULLIF', 'IFNULL', 'ABS', 'LENGTH', 'UPPER', 'LOWER', 'ROUND',
    'NOW', 'RANDOM', 'TOTAL', 'GROUP_CONCAT', 'STRING_AGG', 'ARRAY_AGG',
    'EXCLUDE', 'REFERENCING', 'OLD', 'NEW', 'DUPLICATE', 'MINVALUE',
    'MAXVALUE', 'CACHE', 'CYCLE', 'INCREMENT', 'ISOLATION', 'LEVEL',
    'OPTION', 'SKIP', 'LOCKED', 'NOWAIT', 'TOP', 'ROLLUP', 'CUBE',
    'GROUPING', 'SETS', 'LOCK', 'SHARE', 'KEY', 'DATA', 'STATEMENT',
    'WORK', 'ZONE'
  ]);

  /* 硬保留字：不能直接當作未加引號的識別字或別名。 */
  var HARD_RESERVED = new Set([
    'SELECT', 'FROM', 'WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT',
    'OFFSET', 'UNION', 'INTERSECT', 'EXCEPT', 'JOIN', 'INNER', 'LEFT',
    'RIGHT', 'FULL', 'CROSS', 'ON', 'AND', 'OR', 'NOT', 'IN', 'BETWEEN',
    'LIKE', 'GLOB', 'IS', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'AS',
    'DISTINCT', 'ALL', 'INTO', 'VALUES', 'SET', 'CREATE', 'TABLE',
    'DROP', 'INDEX', 'VIEW', 'INSERT', 'UPDATE', 'DELETE', 'BEGIN',
    'COMMIT', 'ROLLBACK', 'EXPLAIN', 'ALTER', 'ADD', 'RENAME', 'TO',
    'EXISTS', 'CAST', 'PRIMARY', 'FOREIGN', 'REFERENCES', 'CHECK',
    'UNIQUE', 'DEFAULT', 'CONSTRAINT', 'IF', 'WITH', 'RETURNING',
    'CONFLICT', 'ASC', 'DESC', 'USING', 'NATURAL', 'OUTER', 'BY',
    'TRIGGER', 'BEFORE', 'AFTER', 'INSTEAD', 'OF', 'EACH', 'SAVEPOINT',
    'RELEASE', 'TRANSACTION', 'PRAGMA', 'VACUUM', 'ANALYZE', 'REINDEX',
    'ATTACH', 'DETACH', 'GRANT', 'REVOKE', 'TRUNCATE', 'SHOW',
    'DESCRIBE', 'USE', 'OVER', 'PARTITION', 'WINDOW', 'FILTER',
    'FETCH', 'QUALIFY', 'PIVOT', 'UNPIVOT', 'LATERAL', 'MINUS'
  ]);

  /* 出現在子句邊界、不可被吃成裸別名的關鍵字。 */
  var CLAUSE_KEYWORDS = new Set([
    'FROM', 'WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'OFFSET',
    'UNION', 'INTERSECT', 'EXCEPT', 'JOIN', 'INNER', 'LEFT', 'RIGHT',
    'FULL', 'CROSS', 'NATURAL', 'ON', 'USING', 'VALUES', 'SET',
    'RETURNING', 'WINDOW', 'FETCH', 'FOR', 'QUALIFY', 'CONNECT',
    'WHEN', 'THEN', 'ELSE', 'END', 'AND', 'OR', 'IN', 'BETWEEN',
    'LIKE', 'GLOB', 'IS', 'COLLATE', 'ESCAPE', 'ASC', 'DESC',
    'NULLS', 'INTO', 'DO', 'CONFLICT'
  ]);

  var TYPE_WORDS = new Set([
    'INT', 'INTEGER', 'BIGINT', 'SMALLINT', 'TINYINT', 'MEDIUMINT',
    'INT2', 'INT8', 'SERIAL', 'BIGSERIAL', 'SMALLSERIAL', 'VARCHAR',
    'CHAR', 'CHARACTER', 'NCHAR', 'NVARCHAR', 'TEXT', 'CLOB', 'REAL',
    'FLOAT', 'DOUBLE', 'DECIMAL', 'NUMERIC', 'DEC', 'MONEY', 'BOOLEAN',
    'BOOL', 'DATE', 'DATETIME', 'TIMESTAMP', 'TIMESTAMPTZ', 'TIME',
    'TIMETZ', 'BLOB', 'JSON', 'JSONB', 'UUID', 'BIT', 'VARBIT', 'BYTEA',
    'INTERVAL', 'YEAR', 'ENUM', 'SET', 'GEOMETRY', 'POINT', 'XML',
    'ARRAY', 'UNSIGNED', 'SIGNED', 'NATIONAL', 'VARYING'
  ]);

  var AGGREGATE_FUNCTIONS = new Set([
    'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'TOTAL', 'GROUP_CONCAT',
    'STRING_AGG', 'ARRAY_AGG', 'STDDEV', 'STDDEV_POP', 'STDDEV_SAMP',
    'VARIANCE', 'VAR_POP', 'VAR_SAMP', 'BOOL_AND', 'BOOL_OR',
    'EVERY', 'JSON_AGG', 'JSONB_AGG', 'XMLAGG', 'APPROX_COUNT_DISTINCT'
  ]);

  var WINDOW_FUNCTIONS = new Set([
    'ROW_NUMBER', 'RANK', 'DENSE_RANK', 'PERCENT_RANK', 'CUME_DIST',
    'NTILE', 'LAG', 'LEAD', 'FIRST_VALUE', 'LAST_VALUE', 'NTH_VALUE'
  ]);

  var CURRENT_VALUE_WORDS = new Set([
    'CURRENT_TIMESTAMP', 'CURRENT_DATE', 'CURRENT_TIME', 'CURRENT_USER',
    'SESSION_USER', 'SYSTEM_USER', 'USER', 'CURRENT_ROLE',
    'CURRENT_CATALOG', 'CURRENT_SCHEMA'
  ]);

  var COMPARISON_OPS = new Set([
    '=', '<>', '!=', '<', '<=', '>', '>=', '==', '<=>'
  ]);

  /* 已知函數參數個數 [min, max]，供 validate 使用；Infinity 表示不限。 */
  var FUNCTION_ARITY = {
    COUNT: [0, 1], SUM: [1, 1], AVG: [1, 1], MIN: [1, Infinity],
    MAX: [1, Infinity], TOTAL: [1, 1], ABS: [1, 1], LENGTH: [1, 1],
    CHAR_LENGTH: [1, 1], CHARACTER_LENGTH: [1, 1], OCTET_LENGTH: [1, 1],
    UPPER: [1, 1], LOWER: [1, 1], TRIM: [1, 2], LTRIM: [1, 2],
    RTRIM: [1, 2], ROUND: [1, 2], FLOOR: [1, 1], CEIL: [1, 1],
    CEILING: [1, 1], SQRT: [1, 1], POWER: [2, 2], POW: [2, 2],
    MOD: [2, 2], SIGN: [1, 1], EXP: [1, 1], LN: [1, 1], LOG: [1, 2],
    LOG10: [1, 1], LOG2: [1, 1], SIN: [1, 1], COS: [1, 1], TAN: [1, 1],
    ASIN: [1, 1], ACOS: [1, 1], ATAN: [1, 1], ATAN2: [2, 2],
    COALESCE: [1, Infinity], IFNULL: [2, 2], NULLIF: [2, 2],
    IIF: [3, 3], SUBSTR: [2, 3], SUBSTRING: [2, 3], REPLACE: [3, 3],
    INSTR: [2, 2], POSITION: [2, 2], CONCAT: [1, Infinity],
    CONCAT_WS: [2, Infinity], LEFT: [2, 2], RIGHT: [2, 2],
    LPAD: [2, 3], RPAD: [2, 3], REPEAT: [2, 2], REVERSE: [1, 1],
    HEX: [1, 1], UNHEX: [1, 1], QUOTE: [1, 1], TYPEOF: [1, 1],
    RANDOM: [0, 0], RANDOMBLOB: [1, 1], ZEROBLOB: [1, 1],
    NOW: [0, 0], DATE: [1, Infinity], TIME: [1, Infinity],
    DATETIME: [1, Infinity], STRFTIME: [2, Infinity],
    JULIANDAY: [1, Infinity], UNIXEPOCH: [0, Infinity],
    CURRENT_TIMESTAMP: [0, 0], CURRENT_DATE: [0, 0],
    CURRENT_TIME: [0, 0], GROUP_CONCAT: [1, 2], STRING_AGG: [2, 2],
    ARRAY_AGG: [1, 1], JSON_EXTRACT: [2, Infinity],
    JSON_OBJECT: [0, Infinity], JSON_ARRAY: [0, Infinity],
    ROW_NUMBER: [0, 0], RANK: [0, 0], DENSE_RANK: [0, 0],
    LAG: [1, 3], LEAD: [1, 3], FIRST_VALUE: [1, 1],
    LAST_VALUE: [1, 1], NTH_VALUE: [2, 2], NTILE: [1, 1]
  };

  /* ============================================================
   * Fallback tokenizer（sqlLexer 不存在時使用，刻意保持精簡但完整）
   * token: {type, value, line, col, pos}
   * type: keyword | ident | number | string | op | punct | param | eof
   * ============================================================ */

  function isDigit(ch) {
    return ch >= '0' && ch <= '9';
  }

  function isIdentStart(ch) {
    return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') ||
      ch === '_' || ch.charCodeAt(0) >= 128;
  }

  function isIdentPart(ch) {
    return isIdentStart(ch) || isDigit(ch) || ch === '$';
  }

  function fallbackTokenize(sql) {
    var tokens = [];
    var errors = [];
    var i = 0;
    var line = 1;
    var col = 1;
    var n = sql.length;

    function advance(count) {
      for (var k = 0; k < count; k++) {
        if (sql[i] === '\n') {
          line++;
          col = 1;
        } else {
          col++;
        }
        i++;
      }
    }

    function push(type, value, startLine, startCol, startPos) {
      tokens.push({
        type: type,
        value: value,
        line: startLine,
        col: startCol,
        pos: startPos
      });
    }

    while (i < n) {
      var ch = sql[i];
      var startLine = line;
      var startCol = col;
      var startPos = i;

      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' ||
          ch === '\f' || ch === '\v') {
        advance(1);
        continue;
      }

      /* 行註解 -- 與 # */
      if ((ch === '-' && sql[i + 1] === '-') || ch === '#') {
        while (i < n && sql[i] !== '\n') advance(1);
        continue;
      }

      /* 區塊註解，可巢狀 */
      if (ch === '/' && sql[i + 1] === '*') {
        var depth = 0;
        var closed = false;
        while (i < n) {
          if (sql[i] === '/' && sql[i + 1] === '*') {
            depth++;
            advance(2);
          } else if (sql[i] === '*' && sql[i + 1] === '/') {
            depth--;
            advance(2);
            if (depth === 0) {
              closed = true;
              break;
            }
          } else {
            advance(1);
          }
        }
        if (!closed) {
          errors.push({
            message: '區塊註解未結束，缺少 */',
            line: startLine,
            col: startCol,
            pos: startPos
          });
        }
        continue;
      }

      /* 字串常值 '...'，'' 為跳脫單引號；亦支援 E'...' / X'...' / B'...' */
      var stringPrefix = '';
      if ((ch === 'E' || ch === 'e' || ch === 'X' || ch === 'x' ||
           ch === 'B' || ch === 'b' || ch === 'N' || ch === 'n') &&
          sql[i + 1] === "'") {
        stringPrefix = ch.toUpperCase();
        advance(1);
        ch = sql[i];
      }
      if (ch === "'") {
        advance(1);
        var str = '';
        var terminated = false;
        while (i < n) {
          var c = sql[i];
          if (c === "'") {
            if (sql[i + 1] === "'") {
              str += "'";
              advance(2);
            } else {
              advance(1);
              terminated = true;
              break;
            }
          } else if (c === '\\' && stringPrefix === 'E' && i + 1 < n) {
            var esc = sql[i + 1];
            var escMap = {
              n: '\n', t: '\t', r: '\r', b: '\b', f: '\f',
              '\\': '\\', "'": "'", '"': '"', '0': '\0'
            };
            str += Object.prototype.hasOwnProperty.call(escMap, esc)
              ? escMap[esc] : esc;
            advance(2);
          } else {
            str += c;
            advance(1);
          }
        }
        if (!terminated) {
          errors.push({
            message: '字串常值未結束，缺少結束的單引號',
            line: startLine,
            col: startCol,
            pos: startPos
          });
        }
        push('string', str, startLine, startCol, startPos);
        continue;
      }

      /* 加引號識別字 "..." / `...` / [...] */
      if (ch === '"' || ch === '`') {
        var quote = ch;
        advance(1);
        var ident = '';
        var identClosed = false;
        while (i < n) {
          if (sql[i] === quote) {
            if (sql[i + 1] === quote) {
              ident += quote;
              advance(2);
            } else {
              advance(1);
              identClosed = true;
              break;
            }
          } else {
            ident += sql[i];
            advance(1);
          }
        }
        if (!identClosed) {
          errors.push({
            message: '識別字引號未結束',
            line: startLine,
            col: startCol,
            pos: startPos
          });
        }
        push('ident', ident, startLine, startCol, startPos);
        continue;
      }
      if (ch === '[' && sql[i + 1] === ']') {
        /* 陣列型別 TEXT[] 的空括號，非識別字引號 */
        push('punct', '[', startLine, startCol, startPos);
        advance(1);
        push('punct', ']', line, col, i);
        advance(1);
        continue;
      }
      if (ch === '[') {
        advance(1);
        var bracketIdent = '';
        while (i < n && sql[i] !== ']') {
          bracketIdent += sql[i];
          advance(1);
        }
        if (i < n) {
          advance(1);
        } else {
          errors.push({
            message: '識別字缺少結束的 ]',
            line: startLine,
            col: startCol,
            pos: startPos
          });
        }
        push('ident', bracketIdent, startLine, startCol, startPos);
        continue;
      }

      /* 參數 ? / ?NNN / :name / @name / $N / $name */
      if (ch === '?') {
        advance(1);
        var digits = '';
        while (i < n && isDigit(sql[i])) {
          digits += sql[i];
          advance(1);
        }
        push('param', digits ? '?' + digits : '?',
          startLine, startCol, startPos);
        continue;
      }
      if ((ch === ':' || ch === '@' || ch === '$') &&
          i + 1 < n && (isIdentStart(sql[i + 1]) || isDigit(sql[i + 1]))) {
        var prefix = ch;
        advance(1);
        var paramName = '';
        while (i < n && isIdentPart(sql[i])) {
          paramName += sql[i];
          advance(1);
        }
        push('param', prefix + paramName, startLine, startCol, startPos);
        continue;
      }

      /* 數字：整數、小數、科學記號、十六進位 */
      if (isDigit(ch) || (ch === '.' && isDigit(sql[i + 1] || ''))) {
        var numText = '';
        if (ch === '0' && (sql[i + 1] === 'x' || sql[i + 1] === 'X')) {
          numText += sql[i] + sql[i + 1];
          advance(2);
          while (i < n && /[0-9a-fA-F_]/.test(sql[i])) {
            if (sql[i] !== '_') numText += sql[i];
            advance(1);
          }
          push('number', parseInt(numText, 16),
            startLine, startCol, startPos);
          continue;
        }
        while (i < n && (isDigit(sql[i]) || sql[i] === '_')) {
          if (sql[i] !== '_') numText += sql[i];
          advance(1);
        }
        if (i < n && sql[i] === '.' && sql[i + 1] !== '.') {
          numText += '.';
          advance(1);
          while (i < n && (isDigit(sql[i]) || sql[i] === '_')) {
            if (sql[i] !== '_') numText += sql[i];
            advance(1);
          }
        }
        if (i < n && (sql[i] === 'e' || sql[i] === 'E')) {
          var look = i + 1;
          if (sql[look] === '+' || sql[look] === '-') look++;
          if (look < n && isDigit(sql[look])) {
            numText += sql[i];
            advance(1);
            if (sql[i] === '+' || sql[i] === '-') {
              numText += sql[i];
              advance(1);
            }
            while (i < n && isDigit(sql[i])) {
              numText += sql[i];
              advance(1);
            }
          }
        }
        push('number', Number(numText), startLine, startCol, startPos);
        continue;
      }

      /* 識別字 / 關鍵字 */
      if (isIdentStart(ch)) {
        var word = '';
        while (i < n && isIdentPart(sql[i])) {
          word += sql[i];
          advance(1);
        }
        var upper = word.toUpperCase();
        if (KEYWORDS.has(upper)) {
          push('keyword', upper, startLine, startCol, startPos);
        } else {
          push('ident', word, startLine, startCol, startPos);
        }
        continue;
      }

      /* 多字元運算子 */
      var three = sql.substr(i, 3);
      var two = sql.substr(i, 2);
      if (three === '->>' || three === '<=>' || three === '...') {
        push('op', three, startLine, startCol, startPos);
        advance(3);
        continue;
      }
      if (two === '<=' || two === '>=' || two === '<>' || two === '!=' ||
          two === '==' || two === '||' || two === '<<' || two === '>>' ||
          two === '->' || two === ':=' || two === '**' || two === '!~' ||
          two === '~*' || two === '@>' || two === '<@' || two === '?|' ||
          two === '?&' || two === '#>' || two === '#-' || two === '::') {
        push('op', two, startLine, startCol, startPos);
        advance(2);
        continue;
      }

      if ('(),.;[]'.indexOf(ch) >= 0) {
        push('punct', ch, startLine, startCol, startPos);
        advance(1);
        continue;
      }

      if ('+-*/%=<>!~&|^'.indexOf(ch) >= 0) {
        push('op', ch, startLine, startCol, startPos);
        advance(1);
        continue;
      }

      errors.push({
        message: '無法辨識的字元「' + ch + '」',
        line: startLine,
        col: startCol,
        pos: startPos
      });
      advance(1);
    }

    tokens.push({ type: 'eof', value: '', line: line, col: col, pos: i });
    return { tokens: tokens, errors: errors };
  }

  function tokenize(sql) {
    var lexer = KOS.data.sqlLexer;
    if (lexer && typeof lexer.tokenize === 'function') {
      var result = lexer.tokenize(sql);
      if (result && Array.isArray(result.tokens)) {
        return {
          tokens: result.tokens,
          errors: Array.isArray(result.errors) ? result.errors : []
        };
      }
      if (Array.isArray(result)) {
        return { tokens: result, errors: [] };
      }
    }
    return fallbackTokenize(sql);
  }

  /* ============================================================
   * 錯誤處理與小工具
   * ============================================================ */

  function levenshtein(a, b) {
    var rows = a.length + 1;
    var cols = b.length + 1;
    var dist = [];
    var i;
    var j;
    for (i = 0; i < rows; i++) {
      dist.push(new Array(cols).fill(0));
      dist[i][0] = i;
    }
    for (j = 0; j < cols; j++) dist[0][j] = j;
    for (i = 1; i < rows; i++) {
      for (j = 1; j < cols; j++) {
        var cost = a[i - 1] === b[j - 1] ? 0 : 1;
        dist[i][j] = Math.min(
          dist[i - 1][j] + 1,
          dist[i][j - 1] + 1,
          dist[i - 1][j - 1] + cost
        );
      }
    }
    return dist[a.length][b.length];
  }

  function suggestKeyword(word) {
    if (!word || typeof word !== 'string') return null;
    var upper = word.toUpperCase();
    var best = null;
    var bestDist = Infinity;
    KEYWORDS.forEach(function (kw) {
      if (Math.abs(kw.length - upper.length) > 2) return;
      var d = levenshtein(upper, kw);
      if (d < bestDist) {
        bestDist = d;
        best = kw;
      }
    });
    if (best && bestDist > 0 && bestDist <= 2) return best;
    return null;
  }

  function describeToken(tok) {
    if (!tok || tok.type === 'eof') return '輸入結尾';
    if (tok.type === 'string') return '字串「' + String(tok.value) + '」';
    if (tok.type === 'number') return '數字 ' + String(tok.value);
    if (tok.type === 'param') return '參數 ' + String(tok.value);
    return '「' + String(tok.value) + '」';
  }

  function makeSyntaxError(message, tok) {
    var line = tok && typeof tok.line === 'number' ? tok.line : 1;
    var col = tok && typeof tok.col === 'number' ? tok.col : 1;
    var err = new Error(
      'SQL 語法錯誤（第 ' + line + ' 行，第 ' + col + ' 欄）：' + message
    );
    err.name = 'SqlSyntaxError';
    err.line = line;
    err.col = col;
    if (tok && typeof tok.pos === 'number') err.pos = tok.pos;
    return err;
  }

  /* ============================================================
   * Parser 主體
   * ============================================================ */

  function Parser(tokens) {
    this.tokens = tokens;
    this.pos = 0;
    this.paramCounter = 0;
    this.namedParams = Object.create(null);
    this.depth = 0;
  }

  Parser.prototype.current = function () {
    return this.tokens[Math.min(this.pos, this.tokens.length - 1)];
  };

  Parser.prototype.peek = function (offset) {
    var idx = this.pos + (offset || 0);
    if (idx < 0) idx = 0;
    if (idx >= this.tokens.length) idx = this.tokens.length - 1;
    return this.tokens[idx];
  };

  Parser.prototype.advance = function () {
    var tok = this.current();
    if (this.pos < this.tokens.length - 1) this.pos++;
    return tok;
  };

  Parser.prototype.atEof = function () {
    return this.current().type === 'eof';
  };

  Parser.prototype.error = function (message, tok) {
    throw makeSyntaxError(message, tok || this.current());
  };

  Parser.prototype.isKeyword = function (word, offset) {
    var tok = this.peek(offset || 0);
    return tok.type === 'keyword' &&
      String(tok.value).toUpperCase() === word;
  };

  Parser.prototype.isAnyKeyword = function (words, offset) {
    var tok = this.peek(offset || 0);
    return tok.type === 'keyword' &&
      words.indexOf(String(tok.value).toUpperCase()) >= 0;
  };

  Parser.prototype.matchKeyword = function () {
    for (var i = 0; i < arguments.length; i++) {
      if (this.isKeyword(arguments[i])) {
        this.advance();
        return arguments[i];
      }
    }
    return null;
  };

  Parser.prototype.expectKeyword = function (word, context) {
    if (this.isKeyword(word)) {
      this.advance();
      return true;
    }
    var tok = this.current();
    var msg = '預期關鍵字 ' + word;
    if (context) msg += '（' + context + '）';
    msg += '，但遇到 ' + describeToken(tok);
    if (tok.type === 'ident') {
      var hint = suggestKeyword(String(tok.value));
      if (hint) msg += '；您是否想輸入 ' + hint + '？';
    }
    this.error(msg, tok);
    return false;
  };

  /* 運算子與標點在不同 lexer 可能分屬 op / punct，統一以 value 比對。 */
  Parser.prototype.isValue = function (value, offset) {
    var tok = this.peek(offset || 0);
    return (tok.type === 'op' || tok.type === 'punct') &&
      String(tok.value) === value;
  };

  Parser.prototype.isAnyValue = function (values, offset) {
    var tok = this.peek(offset || 0);
    return (tok.type === 'op' || tok.type === 'punct') &&
      values.indexOf(String(tok.value)) >= 0;
  };

  Parser.prototype.matchValue = function () {
    for (var i = 0; i < arguments.length; i++) {
      if (this.isValue(arguments[i])) {
        this.advance();
        return arguments[i];
      }
    }
    return null;
  };

  Parser.prototype.expectValue = function (value, context) {
    if (this.isValue(value)) {
      this.advance();
      return true;
    }
    var msg = '預期「' + value + '」';
    if (context) msg += '（' + context + '）';
    msg += '，但遇到 ' + describeToken(this.current());
    this.error(msg);
    return false;
  };

  Parser.prototype.skipSemicolons = function () {
    while (this.isValue(';')) this.advance();
  };

  Parser.prototype.enter = function () {
    this.depth++;
    if (this.depth > 500) {
      this.error('巢狀層級過深，SQL 可能有未結束的括號或子查詢');
    }
  };

  Parser.prototype.leave = function () {
    this.depth--;
  };

  /* ---------- 識別字 ---------- */

  Parser.prototype.isNameToken = function (offset) {
    var tok = this.peek(offset || 0);
    if (tok.type === 'ident') return true;
    if (tok.type === 'keyword') {
      return !HARD_RESERVED.has(String(tok.value).toUpperCase());
    }
    return false;
  };

  Parser.prototype.parseName = function (what) {
    var tok = this.current();
    if (tok.type === 'ident') {
      this.advance();
      return String(tok.value);
    }
    if (tok.type === 'keyword' &&
        !HARD_RESERVED.has(String(tok.value).toUpperCase())) {
      this.advance();
      /* 非保留關鍵字當識別字時保留小寫化前的原值由 lexer 決定；
         關鍵字 token 值為大寫，這裡轉小寫較接近一般欄位命名習慣，
         但型別字等仍以大寫呈現於 dataType，不受影響。 */
      return String(tok.value).toLowerCase();
    }
    var msg = '預期' + (what || '識別字') + '，但遇到 ' +
      describeToken(tok);
    if (tok.type === 'ident' || tok.type === 'keyword') {
      var hint = suggestKeyword(String(tok.value));
      if (hint) msg += '；您是否想輸入 ' + hint + '？';
    }
    this.error(msg, tok);
    return null;
  };

  /* 解析 a / a.b / a.b.c，回傳 parts 陣列。 */
  Parser.prototype.parseQualifiedParts = function (what) {
    var parts = [this.parseName(what)];
    while (this.isValue('.')) {
      var next = this.peek(1);
      if (next.type === 'ident' || next.type === 'keyword') {
        this.advance();
        parts.push(this.parseName(what));
      } else {
        break;
      }
    }
    return parts;
  };

  Parser.prototype.parseQualifiedName = function (what) {
    return this.parseQualifiedParts(what).join('.');
  };

  /* 別名：AS name、AS '字串'、裸 name；子句關鍵字不吃。 */
  Parser.prototype.parseOptionalAlias = function () {
    if (this.matchKeyword('AS')) {
      var tok = this.current();
      if (tok.type === 'string') {
        this.advance();
        return String(tok.value);
      }
      return this.parseName('別名');
    }
    var cur = this.current();
    if (cur.type === 'ident') {
      this.advance();
      return String(cur.value);
    }
    if (cur.type === 'keyword') {
      var upper = String(cur.value).toUpperCase();
      if (!CLAUSE_KEYWORDS.has(upper) && !HARD_RESERVED.has(upper)) {
        this.advance();
        return upper.toLowerCase();
      }
    }
    return null;
  };

  /* ---------- 資料型別 ---------- */

  Parser.prototype.parseDataType = function () {
    var tok = this.current();
    var word = null;
    if (tok.type === 'keyword') word = String(tok.value).toUpperCase();
    else if (tok.type === 'ident') word = String(tok.value).toUpperCase();
    if (!word) return null;

    var constraintStarts = [
      'PRIMARY', 'NOT', 'NULL', 'UNIQUE', 'DEFAULT', 'REFERENCES',
      'CHECK', 'COLLATE', 'GENERATED', 'CONSTRAINT', 'AUTOINCREMENT',
      'AUTO_INCREMENT', 'COMMENT'
    ];
    if (constraintStarts.indexOf(word) >= 0) return null;
    if (tok.type === 'keyword' && !TYPE_WORDS.has(word)) return null;

    var parts = [];
    this.advance();
    parts.push(word);

    /* 複合型別名稱 */
    if (word === 'DOUBLE' && this.isKeyword('PRECISION')) {
      this.advance();
      parts.push('PRECISION');
    } else if ((word === 'CHARACTER' || word === 'NATIONAL' ||
                word === 'BIT') && this.isKeyword('VARYING')) {
      this.advance();
      parts.push('VARYING');
      if (word === 'NATIONAL' && this.isAnyKeyword(['CHARACTER', 'CHAR', 'VARCHAR'])) {
        parts.push(String(this.advance().value).toUpperCase());
      }
    } else if (word === 'NATIONAL' &&
               this.isAnyKeyword(['CHARACTER', 'CHAR', 'VARCHAR'])) {
      parts.push(String(this.advance().value).toUpperCase());
    } else if ((word === 'TIMESTAMP' || word === 'TIME') &&
               this.isAnyKeyword(['WITH', 'WITHOUT'])) {
      var withWord = String(this.advance().value).toUpperCase();
      if (this.isKeyword('TIME')) {
        this.advance();
        if (this.isKeyword('ZONE')) {
          this.advance();
          parts.push(withWord, 'TIME', 'ZONE');
        } else {
          this.error('型別 ' + word + ' ' + withWord + ' 後預期 TIME ZONE');
        }
      } else {
        this.error('型別 ' + word + ' ' + withWord + ' 後預期 TIME ZONE');
      }
    }

    /* UNSIGNED / SIGNED 修飾（可出現在型別前後，此處處理後置） */
    if (this.isAnyKeyword(['UNSIGNED', 'SIGNED'])) {
      parts.push(String(this.advance().value).toUpperCase());
    }

    var typeName = parts.join(' ');

    /* 型別參數 (n) 或 (n,m)，如 VARCHAR(255)、DECIMAL(10,2) */
    if (this.isValue('(')) {
      var save = this.pos;
      this.advance();
      var params = [];
      var ok = true;
      while (!this.isValue(')') && !this.atEof()) {
        var pTok = this.current();
        if (pTok.type === 'number') {
          params.push(String(pTok.value));
          this.advance();
        } else if (pTok.type === 'string') {
          params.push("'" + String(pTok.value).replace(/'/g, "''") + "'");
          this.advance();
        } else if (pTok.type === 'ident' || pTok.type === 'keyword') {
          params.push(String(pTok.value));
          this.advance();
        } else {
          ok = false;
          break;
        }
        if (!this.matchValue(',')) break;
      }
      if (ok && this.isValue(')')) {
        this.advance();
        typeName += '(' + params.join(',') + ')';
      } else {
        this.pos = save;
      }
    }

    /* 陣列型別 TEXT[] / INT[][] */
    while (this.isValue('[') || this.isValue(']')) {
      if (this.isValue('[') && this.isValue(']', 1)) {
        this.advance();
        this.advance();
        typeName += '[]';
      } else {
        break;
      }
    }

    if (this.isAnyKeyword(['UNSIGNED', 'SIGNED']) &&
        typeName.indexOf('UNSIGNED') < 0 &&
        typeName.indexOf('SIGNED') < 0) {
      typeName += ' ' + String(this.advance().value).toUpperCase();
    }
    return typeName;
  };

  /* ---------- 參數 ---------- */

  Parser.prototype.parseParam = function () {
    var tok = this.advance();
    var raw = String(tok.value);
    var node = null;
    var numbered = raw.match(/^[?$](\d+)$/);
    if (raw === '?') {
      this.paramCounter++;
      node = { kind: 'param', index: this.paramCounter };
    } else if (numbered) {
      var idx = parseInt(numbered[1], 10);
      if (idx > this.paramCounter) this.paramCounter = idx;
      node = { kind: 'param', index: idx };
    } else {
      var name = raw.replace(/^[:@$]/, '');
      if (!Object.prototype.hasOwnProperty.call(this.namedParams, name)) {
        this.paramCounter++;
        this.namedParams[name] = this.paramCounter;
      }
      node = {
        kind: 'param',
        index: this.namedParams[name],
        name: name
      };
    }
    return node;
  };

  /* ============================================================
   * 運算式（優先序：OR < AND < NOT < 比較/IN/BETWEEN/LIKE/IS
   *   < 位元 < 加減/|| < 乘除 < 一元 < primary）
   * ============================================================ */

  Parser.prototype.parseExpression = function () {
    return this.parseOr();
  };

  Parser.prototype.parseOr = function () {
    var left = this.parseAnd();
    while (this.isKeyword('OR')) {
      this.advance();
      var right = this.parseAnd();
      left = { kind: 'binary', op: 'OR', left: left, right: right };
    }
    return left;
  };

  Parser.prototype.parseAnd = function () {
    var left = this.parseNot();
    while (this.isKeyword('AND')) {
      this.advance();
      var right = this.parseNot();
      left = { kind: 'binary', op: 'AND', left: left, right: right };
    }
    return left;
  };

  Parser.prototype.parseNot = function () {
    if (this.isKeyword('NOT')) {
      this.advance();
      var expr = this.parseNot();
      return { kind: 'unary', op: 'NOT', expr: expr };
    }
    return this.parseComparison();
  };

  Parser.prototype.parseComparison = function () {
    var left = this.parseBitwise();

    for (;;) {
      /* IS [NOT] NULL / TRUE / FALSE / DISTINCT FROM */
      if (this.isKeyword('IS')) {
        this.advance();
        var isNegated = !!this.matchKeyword('NOT');
        if (this.matchKeyword('NULL')) {
          left = { kind: 'isnull', expr: left, negated: isNegated };
          continue;
        }
        if (this.isAnyKeyword(['TRUE', 'FALSE'])) {
          var boolVal = this.advance().value === 'TRUE';
          var cmp = {
            kind: 'binary',
            op: isNegated ? '<>' : '=',
            left: left,
            right: { kind: 'literal', value: boolVal }
          };
          left = cmp;
          continue;
        }
        if (this.matchKeyword('DISTINCT')) {
          this.expectKeyword('FROM', 'IS DISTINCT FROM');
          var distinctRight = this.parseBitwise();
          left = {
            kind: 'binary',
            op: isNegated ? '=' : '<>',
            left: left,
            right: distinctRight
          };
          continue;
        }
        this.error('IS 之後預期 NULL、TRUE、FALSE 或 DISTINCT FROM，但遇到 ' +
          describeToken(this.current()));
      }

      /* [NOT] IN / BETWEEN / LIKE / GLOB / REGEXP */
      var negated = false;
      var savePos = this.pos;
      if (this.isKeyword('NOT') &&
          this.isAnyKeyword(['IN', 'BETWEEN', 'LIKE', 'GLOB', 'REGEXP'], 1)) {
        this.advance();
        negated = true;
      }

      if (this.isKeyword('IN')) {
        this.advance();
        left = this.parseInRest(left, negated);
        continue;
      }

      if (this.isKeyword('BETWEEN')) {
        this.advance();
        var low = this.parseBitwise();
        this.expectKeyword('AND', 'BETWEEN ... AND ...');
        var high = this.parseBitwise();
        left = {
          kind: 'between',
          expr: left,
          low: low,
          high: high,
          negated: negated
        };
        continue;
      }

      if (this.isAnyKeyword(['LIKE', 'GLOB', 'REGEXP'])) {
        var likeOp = String(this.advance().value).toUpperCase();
        var pattern = this.parseBitwise();
        var likeNode = {
          kind: 'binary',
          op: likeOp === 'REGEXP' ? 'REGEXP' : likeOp,
          left: left,
          right: pattern
        };
        if (this.matchKeyword('ESCAPE')) {
          likeNode.escape = this.parseBitwise();
        }
        if (negated) {
          likeNode = { kind: 'unary', op: 'NOT', expr: likeNode };
        }
        left = likeNode;
        continue;
      }

      if (negated) {
        this.pos = savePos;
      }

      /* 一般比較運算子；支援 ANY/ALL/SOME (子查詢) */
      var tok = this.current();
      if ((tok.type === 'op' || tok.type === 'punct') &&
          COMPARISON_OPS.has(String(tok.value))) {
        var op = String(tok.value);
        this.advance();
        if (op === '!=' || op === '==') op = op === '!=' ? '<>' : '=';
        if (this.isAnyKeyword(['ANY', 'ALL', 'SOME'])) {
          var quantifier = String(this.advance().value).toUpperCase();
          this.expectValue('(', quantifier + ' 子查詢');
          var sub = this.parseSelectStatement();
          this.expectValue(')', quantifier + ' 子查詢');
          left = {
            kind: 'binary',
            op: op,
            left: left,
            right: { kind: 'subquery', select: sub },
            quantifier: quantifier
          };
          continue;
        }
        var right = this.parseBitwise();
        left = { kind: 'binary', op: op, left: left, right: right };
        continue;
      }

      /* 後置 ISNULL / NOTNULL（SQLite 方言） */
      if (this.isKeyword('ISNULL')) {
        this.advance();
        left = { kind: 'isnull', expr: left, negated: false };
        continue;
      }
      if (this.isKeyword('NOTNULL')) {
        this.advance();
        left = { kind: 'isnull', expr: left, negated: true };
        continue;
      }

      break;
    }
    return left;
  };

  Parser.prototype.parseInRest = function (expr, negated) {
    this.expectValue('(', 'IN 清單或子查詢');
    if (this.isValue(')')) {
      this.error('IN 清單不可為空');
    }
    if (this.isAnyKeyword(['SELECT', 'WITH', 'VALUES'])) {
      var select = this.parseSelectStatement();
      this.expectValue(')', 'IN 子查詢');
      return {
        kind: 'in',
        expr: expr,
        list: null,
        subquery: select,
        negated: !!negated
      };
    }
    var list = [];
    for (;;) {
      list.push(this.parseExpression());
      if (!this.matchValue(',')) break;
      if (this.isValue(')')) {
        this.error('IN 清單在逗號之後缺少運算式');
      }
    }
    this.expectValue(')', 'IN 清單');
    return {
      kind: 'in',
      expr: expr,
      list: list,
      subquery: null,
      negated: !!negated
    };
  };

  Parser.prototype.parseBitwise = function () {
    var left = this.parseAdditive();
    while (this.isAnyValue(['<<', '>>', '&', '|', '^'])) {
      var op = String(this.advance().value);
      var right = this.parseAdditive();
      left = { kind: 'binary', op: op, left: left, right: right };
    }
    return left;
  };

  Parser.prototype.parseAdditive = function () {
    var left = this.parseMultiplicative();
    for (;;) {
      if (this.isValue('+') || this.isValue('-') || this.isValue('||')) {
        var op = String(this.advance().value);
        var right = this.parseMultiplicative();
        left = { kind: 'binary', op: op, left: left, right: right };
      } else {
        break;
      }
    }
    return left;
  };

  Parser.prototype.parseMultiplicative = function () {
    var left = this.parseUnary();
    for (;;) {
      if (this.isValue('*') || this.isValue('/') || this.isValue('%') ||
          this.isValue('->') || this.isValue('->>')) {
        var op = String(this.advance().value);
        var right = this.parseUnary();
        left = { kind: 'binary', op: op, left: left, right: right };
      } else {
        break;
      }
    }
    return left;
  };

  Parser.prototype.parseUnary = function () {
    if (this.isValue('-') || this.isValue('+') || this.isValue('~')) {
      var op = String(this.advance().value);
      /* 負數字常值直接折疊，避免引擎多處理一層 */
      var tok = this.current();
      if ((op === '-' || op === '+') && tok.type === 'number') {
        this.advance();
        var num = typeof tok.value === 'number'
          ? tok.value : Number(tok.value);
        return { kind: 'literal', value: op === '-' ? -num : num };
      }
      var expr = this.parseUnary();
      return { kind: 'unary', op: op, expr: expr };
    }
    if (this.isKeyword('NOT')) {
      this.advance();
      return { kind: 'unary', op: 'NOT', expr: this.parseUnary() };
    }
    return this.parsePostfix();
  };

  /* 後置：COLLATE、::型別轉換、[索引]（陣列/JSON 存取，附加欄位） */
  Parser.prototype.parsePostfix = function () {
    var expr = this.parsePrimary();
    for (;;) {
      if (this.isKeyword('COLLATE')) {
        this.advance();
        var collation = this.parseName('排序規則名稱');
        expr = Object.assign({}, expr, { collate: collation });
        continue;
      }
      if (this.isValue('::')) {
        this.advance();
        var castType = this.parseDataType();
        if (!castType) this.error(':: 之後預期資料型別');
        expr = { kind: 'cast', expr: expr, dataType: castType };
        continue;
      }
      break;
    }
    return expr;
  };

  Parser.prototype.parsePrimary = function () {
    this.enter();
    try {
      return this.parsePrimaryInner();
    } finally {
      this.leave();
    }
  };

  Parser.prototype.parsePrimaryInner = function () {
    var tok = this.current();

    if (tok.type === 'number') {
      this.advance();
      var numVal = typeof tok.value === 'number'
        ? tok.value : Number(tok.value);
      if (Number.isNaN(numVal)) {
        this.error('無效的數字常值「' + String(tok.value) + '」', tok);
      }
      return { kind: 'literal', value: numVal };
    }

    if (tok.type === 'string') {
      this.advance();
      /* 相鄰字串常值串接 'a' 'b'（標準 SQL） */
      var text = String(tok.value);
      while (this.current().type === 'string') {
        text += String(this.advance().value);
      }
      return { kind: 'literal', value: text };
    }

    if (tok.type === 'param') {
      return this.parseParam();
    }

    if (this.isValue('*')) {
      this.advance();
      return { kind: 'star', table: null };
    }

    if (this.isValue('(')) {
      return this.parseParenthesized();
    }

    if (tok.type === 'keyword') {
      var kw = String(tok.value).toUpperCase();
      switch (kw) {
        case 'NULL':
          this.advance();
          return { kind: 'literal', value: null };
        case 'TRUE':
          this.advance();
          return { kind: 'literal', value: true };
        case 'FALSE':
          this.advance();
          return { kind: 'literal', value: false };
        case 'CASE':
          return this.parseCase();
        case 'EXISTS':
          return this.parseExists();
        case 'CAST':
          return this.parseCast();
        case 'EXTRACT':
          return this.parseExtract();
        case 'TRIM':
          if (this.isValue('(', 1)) return this.parseTrim();
          break;
        case 'SUBSTRING':
          if (this.isValue('(', 1)) return this.parseSubstring();
          break;
        case 'POSITION':
          if (this.isValue('(', 1)) return this.parsePosition();
          break;
        case 'OVERLAY':
          if (this.isValue('(', 1)) return this.parseOverlay();
          break;
        case 'INTERVAL':
          return this.parseInterval();
        case 'DATE':
        case 'TIME':
        case 'TIMESTAMP':
          if (this.peek(1).type === 'string') {
            this.advance();
            var lit = String(this.advance().value);
            return {
              kind: 'cast',
              expr: { kind: 'literal', value: lit },
              dataType: kw
            };
          }
          break;
        default:
          break;
      }
      if (CURRENT_VALUE_WORDS.has(kw)) {
        /* CURRENT_TIMESTAMP 等：契約要求以 call 節點呈現；
           若後面接 () 也一併吃掉。 */
        this.advance();
        if (this.isValue('(') && this.isValue(')', 1)) {
          this.advance();
          this.advance();
        }
        return {
          kind: 'call',
          name: kw,
          args: [],
          distinct: false,
          star: false
        };
      }
    }

    if (tok.type === 'keyword' && this.isValue('(', 1) &&
        ['LEFT', 'RIGHT', 'VALUES', 'IF', 'REPLACE'].indexOf(
          String(tok.value).toUpperCase()) >= 0) {
      /* 與保留字同名的函數，如 LEFT(name, 2)、IF(a, b, c) */
      var fnName = String(this.advance().value).toUpperCase();
      return this.parseCallRest(fnName, null, tok);
    }

    if (tok.type === 'ident' || tok.type === 'keyword') {
      return this.parseColumnOrCall();
    }

    var hintMsg = '';
    if (tok.type === 'ident') {
      var hint = suggestKeyword(String(tok.value));
      if (hint) hintMsg = '；您是否想輸入 ' + hint + '？';
    }
    this.error('預期運算式，但遇到 ' + describeToken(tok) + hintMsg, tok);
    return null;
  };

  Parser.prototype.parseParenthesized = function () {
    this.expectValue('(');
    if (this.isAnyKeyword(['SELECT', 'WITH', 'VALUES'])) {
      var select = this.parseSelectStatement();
      this.expectValue(')', '子查詢');
      return { kind: 'subquery', select: select };
    }
    var first = this.parseExpression();
    if (this.isValue(',')) {
      var items = [first];
      while (this.matchValue(',')) {
        items.push(this.parseExpression());
      }
      this.expectValue(')', '列值 (row value)');
      return { kind: 'row', items: items };
    }
    this.expectValue(')', '括號運算式');
    return first;
  };

  Parser.prototype.parseCase = function () {
    this.expectKeyword('CASE');
    var operand = null;
    if (!this.isKeyword('WHEN')) {
      operand = this.parseExpression();
    }
    var whens = [];
    while (this.isKeyword('WHEN')) {
      this.advance();
      var whenExpr = this.parseExpression();
      this.expectKeyword('THEN', 'CASE WHEN ... THEN ...');
      var thenExpr = this.parseExpression();
      whens.push({ when: whenExpr, then: thenExpr });
    }
    if (whens.length === 0) {
      this.error('CASE 運算式至少需要一個 WHEN 分支');
    }
    var elseExpr = null;
    if (this.matchKeyword('ELSE')) {
      elseExpr = this.parseExpression();
    }
    this.expectKeyword('END', 'CASE 運算式結尾');
    return {
      kind: 'case',
      operand: operand,
      whens: whens,
      else: elseExpr
    };
  };

  Parser.prototype.parseExists = function () {
    this.expectKeyword('EXISTS');
    this.expectValue('(', 'EXISTS 子查詢');
    var select = this.parseSelectStatement();
    this.expectValue(')', 'EXISTS 子查詢');
    return { kind: 'exists', select: select };
  };

  Parser.prototype.parseCast = function () {
    this.expectKeyword('CAST');
    this.expectValue('(', 'CAST');
    var expr = this.parseExpression();
    this.expectKeyword('AS', 'CAST(運算式 AS 型別)');
    var dataType = this.parseDataType();
    if (!dataType) {
      this.error('CAST 之 AS 之後預期資料型別，但遇到 ' +
        describeToken(this.current()));
    }
    this.expectValue(')', 'CAST');
    return { kind: 'cast', expr: expr, dataType: dataType };
  };

  Parser.prototype.parseExtract = function () {
    this.expectKeyword('EXTRACT');
    this.expectValue('(', 'EXTRACT');
    var field = this.parseName('EXTRACT 欄位（如 YEAR、MONTH）');
    this.expectKeyword('FROM', 'EXTRACT(欄位 FROM 運算式)');
    var expr = this.parseExpression();
    this.expectValue(')', 'EXTRACT');
    return {
      kind: 'call',
      name: 'EXTRACT',
      args: [{ kind: 'literal', value: field.toUpperCase() }, expr],
      distinct: false,
      star: false
    };
  };

  Parser.prototype.parseTrim = function () {
    this.expectKeyword('TRIM');
    this.expectValue('(', 'TRIM');
    var mode = null;
    if (this.isAnyKeyword(['BOTH', 'LEADING', 'TRAILING'])) {
      mode = String(this.advance().value).toUpperCase();
    }
    var first = this.parseExpression();
    var args;
    if (this.matchKeyword('FROM')) {
      var source = this.parseExpression();
      args = mode ? [source, first] : [source, first];
      if (mode) {
        args.push({ kind: 'literal', value: mode });
      }
    } else {
      args = [first];
      if (this.matchValue(',')) {
        args.push(this.parseExpression());
      }
      if (mode) args.push({ kind: 'literal', value: mode });
    }
    this.expectValue(')', 'TRIM');
    return {
      kind: 'call', name: 'TRIM', args: args, distinct: false, star: false
    };
  };

  Parser.prototype.parseSubstring = function () {
    this.expectKeyword('SUBSTRING');
    this.expectValue('(', 'SUBSTRING');
    var source = this.parseExpression();
    var args = [source];
    if (this.matchKeyword('FROM')) {
      args.push(this.parseExpression());
      if (this.matchKeyword('FOR')) {
        args.push(this.parseExpression());
      }
    } else {
      while (this.matchValue(',')) {
        args.push(this.parseExpression());
      }
    }
    this.expectValue(')', 'SUBSTRING');
    return {
      kind: 'call',
      name: 'SUBSTRING',
      args: args,
      distinct: false,
      star: false
    };
  };

  Parser.prototype.parsePosition = function () {
    this.expectKeyword('POSITION');
    this.expectValue('(', 'POSITION');
    var needle = this.parseExpression();
    this.expectKeyword('IN', 'POSITION(子字串 IN 字串)');
    var haystack = this.parseExpression();
    this.expectValue(')', 'POSITION');
    return {
      kind: 'call',
      name: 'POSITION',
      args: [needle, haystack],
      distinct: false,
      star: false
    };
  };

  Parser.prototype.parseOverlay = function () {
    this.expectKeyword('OVERLAY');
    this.expectValue('(', 'OVERLAY');
    var source = this.parseExpression();
    this.expectKeyword('PLACING', 'OVERLAY(... PLACING ... FROM ...)');
    var placing = this.parseExpression();
    this.expectKeyword('FROM', 'OVERLAY');
    var args = [source, placing, this.parseExpression()];
    if (this.matchKeyword('FOR')) {
      args.push(this.parseExpression());
    }
    this.expectValue(')', 'OVERLAY');
    return {
      kind: 'call',
      name: 'OVERLAY',
      args: args,
      distinct: false,
      star: false
    };
  };

  Parser.prototype.parseInterval = function () {
    this.expectKeyword('INTERVAL');
    var tok = this.current();
    var value;
    if (tok.type === 'string' || tok.type === 'number') {
      this.advance();
      value = { kind: 'literal', value: tok.value };
    } else {
      value = this.parseUnary();
    }
    var unit = null;
    if (this.isNameToken()) {
      unit = this.parseName('INTERVAL 單位').toUpperCase();
      /* 複合單位 YEAR TO MONTH / DAY TO SECOND */
      if (this.isKeyword('TO')) {
        this.advance();
        unit += ' TO ' + this.parseName('INTERVAL 單位').toUpperCase();
      }
    }
    var args = [value];
    if (unit) args.push({ kind: 'literal', value: unit });
    return {
      kind: 'call',
      name: 'INTERVAL',
      args: args,
      distinct: false,
      star: false
    };
  };

  /* 欄位參照、t.*、函數呼叫（含 DISTINCT / * / OVER / FILTER） */
  Parser.prototype.parseColumnOrCall = function () {
    var firstTok = this.current();
    var first = this.parseName('欄位或函數名稱');

    /* t.* 或 schema.t.* */
    if (this.isValue('.') && this.isValue('*', 1)) {
      this.advance();
      this.advance();
      return { kind: 'star', table: first };
    }

    /* schema.func(...) 或 t.column 或 schema.t.column */
    if (this.isValue('.')) {
      var secondTok = this.peek(1);
      if (secondTok.type === 'ident' || secondTok.type === 'keyword') {
        this.advance();
        var second = this.parseName('欄位或函數名稱');
        if (this.isValue('.') && this.isValue('*', 1)) {
          this.advance();
          this.advance();
          return { kind: 'star', table: first + '.' + second };
        }
        if (this.isValue('.')) {
          var thirdTok = this.peek(1);
          if (thirdTok.type === 'ident' || thirdTok.type === 'keyword') {
            this.advance();
            var third = this.parseName('欄位名稱');
            return {
              kind: 'column',
              table: first + '.' + second,
              name: third
            };
          }
        }
        if (this.isValue('(')) {
          return this.parseCallRest(second, first);
        }
        return { kind: 'column', table: first, name: second };
      }
      this.error('「.」之後預期欄位名稱或 *，但遇到 ' +
        describeToken(secondTok), secondTok);
    }

    if (this.isValue('(')) {
      return this.parseCallRest(first, null, firstTok);
    }

    return { kind: 'column', table: null, name: first };
  };

  Parser.prototype.parseCallRest = function (name, schema, nameTok) {
    this.expectValue('(', '函數 ' + name + ' 的參數');
    var distinct = false;
    var star = false;
    var args = [];

    if (this.matchKeyword('DISTINCT')) {
      distinct = true;
    } else {
      this.matchKeyword('ALL');
    }

    if (this.isValue('*')) {
      this.advance();
      star = true;
      if (distinct) {
        this.error('函數 ' + name.toUpperCase() +
          ' 不可同時使用 DISTINCT 與 *', nameTok);
      }
    } else if (!this.isValue(')')) {
      for (;;) {
        /* 具名參數 name := expr / name => expr（附加 namedArgs 欄位） */
        var arg = this.parseExpression();
        args.push(arg);
        if (!this.matchValue(',')) break;
        if (this.isValue(')')) {
          this.error('函數 ' + name.toUpperCase() +
            ' 在逗號之後缺少參數');
        }
      }
    }
    this.expectValue(')', '函數 ' + name.toUpperCase() + ' 的參數');

    var node = {
      kind: 'call',
      name: name.toUpperCase(),
      args: args,
      distinct: distinct,
      star: star
    };
    if (schema) node.schema = schema;

    /* 聚合 FILTER (WHERE ...) */
    if (this.isKeyword('FILTER')) {
      this.advance();
      this.expectValue('(', 'FILTER');
      this.expectKeyword('WHERE', 'FILTER (WHERE ...)');
      node.filter = this.parseExpression();
      this.expectValue(')', 'FILTER');
    }

    /* 視窗 OVER (...) 或 OVER window_name */
    if (this.isKeyword('OVER')) {
      this.advance();
      node.window = this.parseWindowSpec();
    }

    return node;
  };

  Parser.prototype.parseWindowSpec = function () {
    if (this.isNameToken() && !this.isValue('(')) {
      return {
        name: this.parseName('視窗名稱'),
        partitionBy: [],
        orderBy: [],
        frame: null
      };
    }
    this.expectValue('(', 'OVER 視窗規格');
    var spec = { name: null, partitionBy: [], orderBy: [], frame: null };
    if (this.isNameToken() && !this.isAnyKeyword(['PARTITION', 'ORDER', 'ROWS', 'RANGE', 'GROUPS'])) {
      spec.name = this.parseName('視窗名稱');
    }
    if (this.matchKeyword('PARTITION')) {
      this.expectKeyword('BY', 'PARTITION BY');
      spec.partitionBy = this.parseExpressionList('PARTITION BY');
    }
    if (this.isKeyword('ORDER')) {
      spec.orderBy = this.parseOrderByList();
    }
    if (this.isAnyKeyword(['ROWS', 'RANGE', 'GROUPS'])) {
      spec.frame = this.parseWindowFrame();
    }
    this.expectValue(')', 'OVER 視窗規格');
    return spec;
  };

  Parser.prototype.parseWindowFrame = function () {
    var unit = String(this.advance().value).toUpperCase();
    var frame = { unit: unit, start: null, end: null, exclude: null };
    if (this.matchKeyword('BETWEEN')) {
      frame.start = this.parseFrameBound();
      this.expectKeyword('AND', '視窗框架 BETWEEN ... AND ...');
      frame.end = this.parseFrameBound();
    } else {
      frame.start = this.parseFrameBound();
      frame.end = { kind: 'currentRow' };
    }
    if (this.matchKeyword('EXCLUDE')) {
      if (this.matchKeyword('CURRENT')) {
        this.expectKeyword('ROW', 'EXCLUDE CURRENT ROW');
        frame.exclude = 'currentRow';
      } else if (this.matchKeyword('GROUP')) {
        frame.exclude = 'group';
      } else if (this.matchKeyword('TIES')) {
        frame.exclude = 'ties';
      } else if (this.matchKeyword('NO')) {
        this.expectKeyword('OTHERS', 'EXCLUDE NO OTHERS');
        frame.exclude = 'noOthers';
      } else {
        this.error('EXCLUDE 之後預期 CURRENT ROW、GROUP、TIES 或 NO OTHERS');
      }
    }
    return frame;
  };

  Parser.prototype.parseFrameBound = function () {
    if (this.matchKeyword('UNBOUNDED')) {
      if (this.matchKeyword('PRECEDING')) return { kind: 'unboundedPreceding' };
      if (this.matchKeyword('FOLLOWING')) return { kind: 'unboundedFollowing' };
      this.error('UNBOUNDED 之後預期 PRECEDING 或 FOLLOWING');
    }
    if (this.matchKeyword('CURRENT')) {
      this.expectKeyword('ROW', 'CURRENT ROW');
      return { kind: 'currentRow' };
    }
    var expr = this.parseExpression();
    if (this.matchKeyword('PRECEDING')) {
      return { kind: 'preceding', expr: expr };
    }
    if (this.matchKeyword('FOLLOWING')) {
      return { kind: 'following', expr: expr };
    }
    this.error('視窗框架邊界預期 PRECEDING 或 FOLLOWING，但遇到 ' +
      describeToken(this.current()));
    return null;
  };

  Parser.prototype.parseExpressionList = function (context) {
    var list = [this.parseExpression()];
    while (this.matchValue(',')) {
      if (this.atEof()) {
        this.error((context || '運算式清單') + ' 在逗號之後缺少運算式');
      }
      list.push(this.parseExpression());
    }
    return list;
  };

  /* ============================================================
   * SELECT / FROM / JOIN / 集合運算 / CTE
   * ============================================================ */

  Parser.prototype.parseSelectStatement = function () {
    this.enter();
    try {
      if (this.isKeyword('WITH')) {
        return this.parseWith();
      }
      if (this.isKeyword('VALUES')) {
        return this.parseValuesStatement();
      }
      if (this.isValue('(')) {
        /* 括號包住的 SELECT，常見於 UNION 兩側 */
        var save = this.pos;
        this.advance();
        if (this.isAnyKeyword(['SELECT', 'WITH', 'VALUES'])) {
          var inner = this.parseSelectStatement();
          this.expectValue(')', '括號 SELECT');
          return this.parseSelectTail(inner);
        }
        this.pos = save;
      }
      var core = this.parseSelectCore();
      return this.parseSelectTail(core);
    } finally {
      this.leave();
    }
  };

  /* 處理 UNION / INTERSECT / EXCEPT 鏈與尾端 ORDER BY / LIMIT。
     契約：unions 掛在第一個 select 上，ORDER BY / LIMIT 亦然。 */
  Parser.prototype.parseSelectTail = function (core) {
    if (core.type !== 'select') return core;
    var unions = core.unions || [];
    while (this.isAnyKeyword(['UNION', 'INTERSECT', 'EXCEPT'])) {
      var opWord = String(this.advance().value).toUpperCase();
      var op;
      if (opWord === 'UNION') {
        if (this.matchKeyword('ALL')) op = 'union all';
        else {
          this.matchKeyword('DISTINCT');
          op = 'union';
        }
      } else {
        this.matchKeyword('ALL');
        this.matchKeyword('DISTINCT');
        op = opWord.toLowerCase();
      }
      var nextCore;
      if (this.isValue('(')) {
        this.advance();
        nextCore = this.parseSelectStatement();
        this.expectValue(')', '集合運算的右側 SELECT');
        /* 右側若自身帶 unions，攤平併入主鏈以維持契約形狀 */
        if (nextCore.type === 'select' && nextCore.unions &&
            nextCore.unions.length) {
          var nested = nextCore.unions;
          nextCore = Object.assign({}, nextCore, { unions: [] });
          unions.push({ op: op, select: nextCore });
          for (var i = 0; i < nested.length; i++) unions.push(nested[i]);
          continue;
        }
      } else if (this.isKeyword('VALUES')) {
        nextCore = this.parseValuesStatement();
      } else {
        nextCore = this.parseSelectCore();
      }
      unions.push({ op: op, select: nextCore });
    }
    core.unions = unions;

    /* 最後一個集合運算分支吃到的 ORDER BY / LIMIT 屬於整個查詢，
       依契約提升到主 select 節點。 */
    if (unions.length) {
      var lastSelect = unions[unions.length - 1].select;
      if (lastSelect && lastSelect.type === 'select') {
        if ((!core.orderBy || !core.orderBy.length) &&
            lastSelect.orderBy && lastSelect.orderBy.length) {
          core.orderBy = lastSelect.orderBy;
          lastSelect.orderBy = [];
        }
        if (core.limit === null && lastSelect.limit !== null) {
          core.limit = lastSelect.limit;
          lastSelect.limit = null;
        }
        if (core.offset === null && lastSelect.offset !== null) {
          core.offset = lastSelect.offset;
          lastSelect.offset = null;
        }
      }
    }

    if (this.isKeyword('ORDER') &&
        (!core.orderBy || core.orderBy.length === 0)) {
      core.orderBy = this.parseOrderByList();
    }
    if ((this.isKeyword('LIMIT') || this.isKeyword('OFFSET') ||
         this.isKeyword('FETCH')) && core.limit === null &&
        core.offset === null) {
      var limitOffset = this.parseLimitOffset();
      core.limit = limitOffset.limit;
      core.offset = limitOffset.offset;
    }
    return core;
  };

  Parser.prototype.parseSelectCore = function () {
    this.expectKeyword('SELECT');
    var distinct = false;
    if (this.matchKeyword('DISTINCT')) {
      distinct = true;
    } else {
      this.matchKeyword('ALL');
    }

    /* SELECT TOP n（SQL Server 方言）轉成 limit */
    var topLimit = null;
    if (this.isKeyword('TOP') || (this.current().type === 'ident' &&
        String(this.current().value).toUpperCase() === 'TOP')) {
      this.advance();
      topLimit = this.parseExpression();
      this.matchKeyword('PERCENT');
      if (this.isKeyword('WITH')) {
        this.advance();
        this.expectKeyword('TIES', 'WITH TIES');
      }
    }

    var columns = this.parseSelectColumns();

    var from = null;
    if (this.matchKeyword('FROM')) {
      from = this.parseFromClause();
    }

    var where = null;
    if (this.matchKeyword('WHERE')) {
      where = this.parseExpression();
    }

    var groupBy = [];
    var groupingSets = null;
    if (this.isKeyword('GROUP')) {
      this.advance();
      this.expectKeyword('BY', 'GROUP BY');
      if (this.isAnyKeyword(['ROLLUP', 'CUBE']) ||
          (this.current().type === 'ident' &&
           ['ROLLUP', 'CUBE', 'GROUPING'].indexOf(
             String(this.current().value).toUpperCase()) >= 0)) {
        groupingSets = this.parseGroupingSets();
        groupBy = groupingSets.flat || [];
      } else {
        groupBy = this.parseExpressionList('GROUP BY');
      }
    }

    var having = null;
    if (this.matchKeyword('HAVING')) {
      having = this.parseExpression();
    }

    var windows = null;
    if (this.isKeyword('WINDOW')) {
      this.advance();
      windows = [];
      for (;;) {
        var winName = this.parseName('視窗名稱');
        this.expectKeyword('AS', 'WINDOW 名稱 AS (...)');
        var spec = this.parseWindowSpec();
        windows.push({ name: winName, spec: spec });
        if (!this.matchValue(',')) break;
      }
    }

    /* QUALIFY（Snowflake/BigQuery）以 having 形式附加欄位保留 */
    var qualify = null;
    if (this.isKeyword('QUALIFY')) {
      this.advance();
      qualify = this.parseExpression();
    }

    var orderBy = [];
    var limit = topLimit;
    var offset = null;
    var hasUnionAhead = this.isAnyKeyword(['UNION', 'INTERSECT', 'EXCEPT']);
    if (!hasUnionAhead) {
      if (this.isKeyword('ORDER')) {
        orderBy = this.parseOrderByList();
      }
      if (this.isAnyKeyword(['LIMIT', 'OFFSET', 'FETCH'])) {
        var lo = this.parseLimitOffset();
        if (lo.limit !== null) limit = lo.limit;
        offset = lo.offset;
      }
    }

    /* FOR UPDATE / FOR SHARE 鎖定子句（附加欄位） */
    var locking = null;
    if (this.isKeyword('FOR')) {
      locking = this.parseLockingClause();
    }

    var stmt = {
      type: 'select',
      distinct: distinct,
      columns: columns,
      from: from,
      where: where,
      groupBy: groupBy,
      having: having,
      orderBy: orderBy,
      limit: limit,
      offset: offset,
      unions: []
    };
    if (windows) stmt.windows = windows;
    if (qualify) stmt.qualify = qualify;
    if (locking) stmt.locking = locking;
    if (groupingSets) stmt.groupingSets = groupingSets;
    return stmt;
  };

  Parser.prototype.parseGroupingSets = function () {
    var kindWord = String(this.advance().value).toUpperCase();
    if (kindWord === 'GROUPING') {
      this.expectKeyword('SETS', 'GROUPING SETS');
      kindWord = 'GROUPING SETS';
    }
    this.expectValue('(', kindWord);
    var sets = [];
    var flat = [];
    for (;;) {
      if (this.isValue('(')) {
        this.advance();
        var set = [];
        if (!this.isValue(')')) {
          set = this.parseExpressionList(kindWord);
        }
        this.expectValue(')', kindWord);
        sets.push(set);
        for (var i = 0; i < set.length; i++) flat.push(set[i]);
      } else {
        var single = this.parseExpression();
        sets.push([single]);
        flat.push(single);
      }
      if (!this.matchValue(',')) break;
    }
    this.expectValue(')', kindWord);
    return { kind: kindWord.toLowerCase(), sets: sets, flat: flat };
  };

  Parser.prototype.parseLockingClause = function () {
    this.expectKeyword('FOR');
    var mode;
    if (this.matchKeyword('UPDATE')) mode = 'update';
    else if (this.matchKeyword('SHARE')) mode = 'share';
    else if (this.isKeyword('NO')) {
      this.advance();
      this.expectKeyword('KEY', 'FOR NO KEY UPDATE');
      this.expectKeyword('UPDATE', 'FOR NO KEY UPDATE');
      mode = 'noKeyUpdate';
    } else if (this.isKeyword('KEY')) {
      this.advance();
      this.expectKeyword('SHARE', 'FOR KEY SHARE');
      mode = 'keyShare';
    } else {
      this.error('FOR 之後預期 UPDATE 或 SHARE，但遇到 ' +
        describeToken(this.current()));
    }
    var of = [];
    if (this.matchKeyword('OF')) {
      of.push(this.parseQualifiedName('資料表名稱'));
      while (this.matchValue(',')) {
        of.push(this.parseQualifiedName('資料表名稱'));
      }
    }
    var wait = null;
    if (this.isKeyword('NOWAIT') ||
        (this.current().type === 'ident' &&
         String(this.current().value).toUpperCase() === 'NOWAIT')) {
      this.advance();
      wait = 'nowait';
    } else if (this.isKeyword('SKIP')) {
      this.advance();
      this.expectKeyword('LOCKED', 'SKIP LOCKED');
      wait = 'skipLocked';
    }
    return { mode: mode, of: of, wait: wait };
  };

  Parser.prototype.parseSelectColumns = function () {
    var columns = [];
    for (;;) {
      if (this.isValue('*')) {
        this.advance();
        columns.push({ expr: { kind: 'star', table: null }, alias: null });
      } else {
        var expr = this.parseExpression();
        var alias = this.parseOptionalAlias();
        columns.push({ expr: expr, alias: alias });
      }
      if (!this.matchValue(',')) break;
      if (this.isKeyword('FROM')) {
        this.error('SELECT 清單在逗號之後缺少欄位運算式');
      }
    }
    if (columns.length === 0) {
      this.error('SELECT 至少需要一個欄位');
    }
    return columns;
  };

  Parser.prototype.parseFromClause = function () {
    var base = this.parseTableReference();
    var joins = base.joins || [];
    delete base.joins;

    for (;;) {
      if (this.isValue(',')) {
        this.advance();
        var commaTable = this.parseTableReference();
        var commaJoins = commaTable.joins || [];
        delete commaTable.joins;
        joins.push(this.tableRefToJoin('cross', commaTable));
        for (var i = 0; i < commaJoins.length; i++) joins.push(commaJoins[i]);
        continue;
      }
      var join = this.tryParseJoin();
      if (join) {
        joins.push(join);
        continue;
      }
      break;
    }
    base.joins = joins;
    return base;
  };

  Parser.prototype.tableRefToJoin = function (joinType, ref) {
    var join = {
      joinType: joinType,
      table: ref.table !== undefined ? ref.table : null,
      alias: ref.alias || null,
      on: null
    };
    if (ref.subquery) {
      join.subquery = ref.subquery;
      join.table = null;
    }
    if (ref.args) join.args = ref.args;
    return join;
  };

  /* 回傳 {table,alias,joins:[]} 或 {subquery,alias,joins:[]} */
  Parser.prototype.parseTableReference = function () {
    if (this.isValue('(')) {
      var save = this.pos;
      this.advance();
      if (this.isAnyKeyword(['SELECT', 'WITH', 'VALUES'])) {
        var sub = this.parseSelectStatement();
        this.expectValue(')', 'FROM 子查詢');
        var subAlias = this.parseOptionalAlias();
        var ref = { subquery: sub, alias: subAlias, joins: [] };
        this.parseTableColumnAliases(ref);
        return ref;
      }
      /* 括號包住的 JOIN 表達式 (a JOIN b ON ...) */
      var inner = this.parseFromClause();
      this.expectValue(')', '括號資料表表達式');
      if (!inner) {
        this.pos = save;
        this.error('FROM 之後預期資料表名稱或子查詢');
      }
      return inner;
    }

    if (this.isKeyword('LATERAL')) {
      this.advance();
      var lateralRef = this.parseTableReference();
      lateralRef.lateral = true;
      return lateralRef;
    }

    var tableName = this.parseQualifiedName('資料表名稱');
    var ref2 = { table: tableName, alias: null, joins: [] };

    /* 資料表函數 generate_series(1,10) AS t(x) */
    if (this.isValue('(')) {
      this.advance();
      var args = [];
      if (!this.isValue(')')) {
        args = this.parseExpressionList('資料表函數參數');
      }
      this.expectValue(')', '資料表函數參數');
      ref2.args = args;
    }

    ref2.alias = this.parseOptionalAlias();
    this.parseTableColumnAliases(ref2);
    return ref2;
  };

  Parser.prototype.parseTableColumnAliases = function (ref) {
    if (!this.isValue('(')) return;
    /* 僅在已有別名時，(a,b) 才視為欄位別名清單 */
    if (!ref.alias) return;
    var save = this.pos;
    this.advance();
    var cols = [];
    var ok = true;
    for (;;) {
      if (this.isNameToken()) {
        cols.push(this.parseName('欄位別名'));
      } else {
        ok = false;
        break;
      }
      if (!this.matchValue(',')) break;
    }
    if (ok && this.isValue(')')) {
      this.advance();
      ref.columnAliases = cols;
    } else {
      this.pos = save;
    }
  };

  Parser.prototype.tryParseJoin = function () {
    var natural = false;
    var joinType = null;
    var save = this.pos;

    if (this.isKeyword('NATURAL')) {
      this.advance();
      natural = true;
    }

    if (this.isKeyword('JOIN')) {
      this.advance();
      joinType = 'inner';
    } else if (this.isKeyword('INNER')) {
      this.advance();
      this.expectKeyword('JOIN', 'INNER JOIN');
      joinType = 'inner';
    } else if (this.isKeyword('LEFT')) {
      this.advance();
      this.matchKeyword('OUTER');
      this.expectKeyword('JOIN', 'LEFT JOIN');
      joinType = 'left';
    } else if (this.isKeyword('RIGHT')) {
      this.advance();
      this.matchKeyword('OUTER');
      this.expectKeyword('JOIN', 'RIGHT JOIN');
      joinType = 'right';
    } else if (this.isKeyword('FULL')) {
      this.advance();
      this.matchKeyword('OUTER');
      this.expectKeyword('JOIN', 'FULL JOIN');
      joinType = 'full';
    } else if (this.isKeyword('CROSS')) {
      this.advance();
      this.expectKeyword('JOIN', 'CROSS JOIN');
      joinType = 'cross';
    } else {
      this.pos = save;
      return null;
    }

    var ref = this.parseTableReference();
    var refJoins = ref.joins || [];
    delete ref.joins;
    var join = this.tableRefToJoin(joinType, ref);

    if (natural) {
      join.natural = true;
    } else if (joinType !== 'cross' && this.isKeyword('ON')) {
      this.advance();
      join.on = this.parseExpression();
    } else if (this.isKeyword('USING')) {
      this.advance();
      this.expectValue('(', 'USING 欄位清單');
      var cols = [this.parseName('USING 欄位')];
      while (this.matchValue(',')) {
        cols.push(this.parseName('USING 欄位'));
      }
      this.expectValue(')', 'USING 欄位清單');
      join.using = cols;
    } else if (joinType !== 'cross' && !natural) {
      /* 容忍省略 ON 的 JOIN（笛卡兒積語意），validate 會警告 */
      join.on = null;
    }

    /* 巢狀括號 JOIN 帶出的後續 joins 由呼叫端串接：
       這裡把第一個之後的 joins 掛在 join.extraJoins，
       parseFromClause 目前只收單一 join，故改為回傳並由外層展開。 */
    if (refJoins.length) join.extraJoins = refJoins;
    return join;
  };

  Parser.prototype.parseOrderByList = function () {
    this.expectKeyword('ORDER');
    this.expectKeyword('BY', 'ORDER BY');
    var list = [];
    for (;;) {
      var expr = this.parseExpression();
      var desc = false;
      if (this.matchKeyword('DESC')) {
        desc = true;
      } else {
        this.matchKeyword('ASC');
      }
      var item = { expr: expr, desc: desc };
      if (this.isKeyword('NULLS')) {
        this.advance();
        if (this.matchKeyword('FIRST')) item.nulls = 'first';
        else if (this.matchKeyword('LAST')) item.nulls = 'last';
        else this.error('NULLS 之後預期 FIRST 或 LAST');
      }
      list.push(item);
      if (!this.matchValue(',')) break;
    }
    return list;
  };

  Parser.prototype.parseLimitOffset = function () {
    var limit = null;
    var offset = null;
    for (var round = 0; round < 3; round++) {
      if (this.isKeyword('LIMIT')) {
        this.advance();
        if (this.matchKeyword('ALL')) {
          limit = null;
        } else {
          var first = this.parseExpression();
          if (this.matchValue(',')) {
            /* MySQL LIMIT offset, count */
            offset = first;
            limit = this.parseExpression();
          } else {
            limit = first;
          }
        }
        continue;
      }
      if (this.isKeyword('OFFSET')) {
        this.advance();
        offset = this.parseExpression();
        this.matchKeyword('ROW');
        this.matchKeyword('ROWS');
        continue;
      }
      if (this.isKeyword('FETCH')) {
        this.advance();
        this.matchKeyword('FIRST');
        this.matchKeyword('NEXT');
        if (!this.isKeyword('ROW') && !this.isKeyword('ROWS')) {
          limit = this.parseExpression();
        }
        this.matchKeyword('ROW');
        this.matchKeyword('ROWS');
        this.expectKeyword('ONLY', 'FETCH FIRST ... ROWS ONLY');
        continue;
      }
      break;
    }
    return { limit: limit, offset: offset };
  };

  Parser.prototype.parseValuesStatement = function () {
    this.expectKeyword('VALUES');
    var rows = this.parseValuesRows();
    var stmt = { type: 'values', rows: rows, orderBy: [], limit: null, offset: null };
    if (this.isKeyword('ORDER')) stmt.orderBy = this.parseOrderByList();
    if (this.isAnyKeyword(['LIMIT', 'OFFSET'])) {
      var lo = this.parseLimitOffset();
      stmt.limit = lo.limit;
      stmt.offset = lo.offset;
    }
    return stmt;
  };

  Parser.prototype.parseValuesRows = function () {
    var rows = [];
    for (;;) {
      this.expectValue('(', 'VALUES 列');
      var row = [];
      if (!this.isValue(')')) {
        for (;;) {
          if (this.isKeyword('DEFAULT')) {
            this.advance();
            row.push({ kind: 'default' });
          } else {
            row.push(this.parseExpression());
          }
          if (!this.matchValue(',')) break;
        }
      }
      this.expectValue(')', 'VALUES 列');
      rows.push(row);
      if (!this.matchValue(',')) break;
      if (!this.isValue('(')) {
        this.error('VALUES 在逗號之後預期下一列 ( ... )，但遇到 ' +
          describeToken(this.current()));
      }
    }
    return rows;
  };

  Parser.prototype.parseWith = function () {
    this.expectKeyword('WITH');
    var recursive = !!this.matchKeyword('RECURSIVE');
    var ctes = [];
    for (;;) {
      var name = this.parseName('CTE 名稱');
      var columns = null;
      if (this.isValue('(')) {
        this.advance();
        columns = [this.parseName('CTE 欄位名稱')];
        while (this.matchValue(',')) {
          columns.push(this.parseName('CTE 欄位名稱'));
        }
        this.expectValue(')', 'CTE 欄位清單');
      }
      this.expectKeyword('AS', 'CTE 定義');
      var materialized = null;
      if (this.matchKeyword('MATERIALIZED')) {
        materialized = true;
      } else if (this.isKeyword('NOT')) {
        var save = this.pos;
        this.advance();
        if (this.matchKeyword('MATERIALIZED')) {
          materialized = false;
        } else {
          this.pos = save;
        }
      }
      this.expectValue('(', 'CTE 查詢');
      var cteSelect = this.parseSelectStatement();
      this.expectValue(')', 'CTE 查詢');
      var cte = { name: name, columns: columns, select: cteSelect };
      if (materialized !== null) cte.materialized = materialized;
      ctes.push(cte);
      if (!this.matchValue(',')) break;
      if (this.isAnyKeyword(['SELECT', 'INSERT', 'UPDATE', 'DELETE'])) {
        this.error('WITH 清單在逗號之後預期下一個 CTE 定義');
      }
    }
    var statement;
    if (this.isAnyKeyword(['SELECT', 'VALUES'])) {
      statement = this.parseSelectStatement();
    } else if (this.isKeyword('INSERT') || this.isKeyword('REPLACE')) {
      statement = this.parseInsert();
    } else if (this.isKeyword('UPDATE')) {
      statement = this.parseUpdate();
    } else if (this.isKeyword('DELETE')) {
      statement = this.parseDelete();
    } else {
      this.error('WITH 之後預期 SELECT、INSERT、UPDATE 或 DELETE，但遇到 ' +
        describeToken(this.current()));
    }
    var node = { type: 'with', ctes: ctes, statement: statement };
    if (recursive) node.recursive = true;
    return node;
  };

  Parser.prototype.parseReturning = function () {
    if (!this.isKeyword('RETURNING')) return null;
    this.advance();
    return this.parseSelectColumns();
  };

  /* ============================================================
   * DML：INSERT / UPDATE / DELETE
   * ============================================================ */

  Parser.prototype.parseConflictClause = function () {
    /* INSERT OR REPLACE / UPDATE OR IGNORE 等 */
    if (!this.isKeyword('OR')) return null;
    var next = this.peek(1);
    if (next.type !== 'keyword') return null;
    var word = String(next.value).toUpperCase();
    if (['REPLACE', 'IGNORE', 'ABORT', 'FAIL', 'ROLLBACK'].indexOf(word) < 0) {
      return null;
    }
    this.advance();
    this.advance();
    return word.toLowerCase();
  };

  Parser.prototype.parseInsert = function () {
    var orReplace = false;
    var conflict = null;
    if (this.isKeyword('REPLACE')) {
      this.advance();
      orReplace = true;
      conflict = 'replace';
    } else {
      this.expectKeyword('INSERT');
      conflict = this.parseConflictClause();
      if (conflict === 'replace') orReplace = true;
    }
    this.matchKeyword('INTO');
    var table = this.parseQualifiedName('資料表名稱');
    var tableAlias = this.parseOptionalAlias();

    var columns = null;
    if (this.isValue('(')) {
      this.advance();
      columns = [this.parseName('欄位名稱')];
      while (this.matchValue(',')) {
        columns.push(this.parseName('欄位名稱'));
      }
      this.expectValue(')', 'INSERT 欄位清單');
    }

    var rows = [];
    var select = null;
    if (this.isKeyword('VALUES')) {
      this.advance();
      rows = this.parseValuesRows();
    } else if (this.isAnyKeyword(['SELECT', 'WITH'])) {
      select = this.parseSelectStatement();
    } else if (this.isKeyword('DEFAULT')) {
      this.advance();
      this.expectKeyword('VALUES', 'DEFAULT VALUES');
      rows = [[]];
    } else if (this.isKeyword('SET')) {
      /* MySQL INSERT ... SET a=1, b=2 */
      this.advance();
      var setCols = [];
      var setRow = [];
      for (;;) {
        var colParts = this.parseQualifiedParts('欄位名稱');
        setCols.push(colParts[colParts.length - 1]);
        this.expectValue('=', 'INSERT SET 指派');
        setRow.push(this.parseExpression());
        if (!this.matchValue(',')) break;
      }
      columns = setCols;
      rows = [setRow];
    } else {
      this.error('INSERT 之後預期 VALUES、SELECT 或 DEFAULT VALUES，但遇到 ' +
        describeToken(this.current()));
    }

    var stmt = {
      type: 'insert',
      table: table,
      columns: columns,
      rows: rows,
      select: select,
      orReplace: orReplace
    };
    if (tableAlias) stmt.alias = tableAlias;
    if (conflict && conflict !== 'replace') stmt.conflict = conflict;

    /* UPSERT：ON CONFLICT [(cols)] [WHERE ...] DO NOTHING / DO UPDATE SET ... */
    if (this.isKeyword('ON') && this.isKeyword('CONFLICT', 1)) {
      stmt.onConflict = this.parseOnConflict();
    } else if (this.isKeyword('ON') && this.isKeyword('DUPLICATE', 1)) {
      /* MySQL ON DUPLICATE KEY UPDATE */
      this.advance();
      this.advance();
      this.expectKeyword('KEY', 'ON DUPLICATE KEY UPDATE');
      this.expectKeyword('UPDATE', 'ON DUPLICATE KEY UPDATE');
      stmt.onConflict = {
        target: null,
        where: null,
        action: 'update',
        set: this.parseAssignments(),
        updateWhere: null
      };
    }

    var returning = this.parseReturning();
    if (returning) stmt.returning = returning;
    return stmt;
  };

  Parser.prototype.parseOnConflict = function () {
    this.expectKeyword('ON');
    this.expectKeyword('CONFLICT');
    var target = null;
    if (this.isValue('(')) {
      this.advance();
      target = [];
      for (;;) {
        var item = { name: null, desc: false };
        if (this.isNameToken() &&
            (this.isValue(',', 1) || this.isValue(')', 1) ||
             this.isKeyword('ASC', 1) || this.isKeyword('DESC', 1) ||
             this.isKeyword('COLLATE', 1))) {
          item.name = this.parseName('衝突目標欄位');
        } else {
          item.expr = this.parseExpression();
        }
        if (this.isKeyword('COLLATE')) {
          this.advance();
          item.collate = this.parseName('排序規則名稱');
        }
        if (this.matchKeyword('DESC')) item.desc = true;
        else this.matchKeyword('ASC');
        target.push(item);
        if (!this.matchValue(',')) break;
      }
      this.expectValue(')', 'ON CONFLICT 目標');
    }
    var where = null;
    if (this.matchKeyword('WHERE')) {
      where = this.parseExpression();
    }
    this.expectKeyword('DO', 'ON CONFLICT ... DO ...');
    if (this.matchKeyword('NOTHING')) {
      return {
        target: target, where: where, action: 'nothing',
        set: null, updateWhere: null
      };
    }
    this.expectKeyword('UPDATE', 'ON CONFLICT DO UPDATE');
    this.expectKeyword('SET', 'ON CONFLICT DO UPDATE SET');
    var set = this.parseAssignments();
    var updateWhere = null;
    if (this.matchKeyword('WHERE')) {
      updateWhere = this.parseExpression();
    }
    return {
      target: target, where: where, action: 'update',
      set: set, updateWhere: updateWhere
    };
  };

  Parser.prototype.parseAssignments = function () {
    var set = [];
    for (;;) {
      if (this.isValue('(')) {
        /* (a,b) = (1,2) 或 (a,b) = (SELECT ...) */
        this.advance();
        var cols = [this.parseName('欄位名稱')];
        while (this.matchValue(',')) {
          cols.push(this.parseName('欄位名稱'));
        }
        this.expectValue(')', '多欄位指派');
        this.expectValue('=', '指派運算子');
        var rowExpr = this.parseExpression();
        for (var i = 0; i < cols.length; i++) {
          set.push({
            column: cols[i],
            expr: rowExpr.kind === 'row' && rowExpr.items[i]
              ? rowExpr.items[i] : rowExpr
          });
        }
      } else {
        var parts = this.parseQualifiedParts('欄位名稱');
        var column = parts[parts.length - 1];
        if (!this.matchValue('=') && !this.matchValue(':=')) {
          this.error('欄位「' + column + '」之後預期「=」，但遇到 ' +
            describeToken(this.current()));
        }
        var expr = this.isKeyword('DEFAULT')
          ? (this.advance(), { kind: 'default' })
          : this.parseExpression();
        set.push({ column: column, expr: expr });
      }
      if (!this.matchValue(',')) break;
      if (this.isAnyKeyword(['WHERE', 'FROM', 'RETURNING', 'ORDER', 'LIMIT'])) {
        this.error('SET 清單在逗號之後缺少指派');
      }
    }
    return set;
  };

  Parser.prototype.parseUpdate = function () {
    this.expectKeyword('UPDATE');
    var conflict = this.parseConflictClause();
    var table = this.parseQualifiedName('資料表名稱');
    var alias = this.parseOptionalAlias();
    this.expectKeyword('SET', 'UPDATE ... SET ...');
    var set = this.parseAssignments();

    var from = null;
    if (this.matchKeyword('FROM')) {
      from = this.parseFromClause();
    }

    var where = null;
    if (this.matchKeyword('WHERE')) {
      where = this.parseExpression();
    }

    var orderBy = [];
    var limit = null;
    var offset = null;
    if (this.isKeyword('ORDER')) {
      orderBy = this.parseOrderByList();
    }
    if (this.isAnyKeyword(['LIMIT', 'OFFSET'])) {
      var lo = this.parseLimitOffset();
      limit = lo.limit;
      offset = lo.offset;
    }

    var stmt = {
      type: 'update',
      table: table,
      set: set,
      where: where,
      orderBy: orderBy,
      limit: limit
    };
    if (alias) stmt.alias = alias;
    if (conflict) stmt.conflict = conflict;
    if (from) stmt.from = from;
    if (offset) stmt.offset = offset;
    var returning = this.parseReturning();
    if (returning) stmt.returning = returning;
    return stmt;
  };

  Parser.prototype.parseDelete = function () {
    this.expectKeyword('DELETE');
    this.matchKeyword('FROM');
    var table = this.parseQualifiedName('資料表名稱');
    var alias = this.parseOptionalAlias();

    var using = null;
    if (this.isKeyword('USING')) {
      this.advance();
      using = this.parseFromClause();
    }

    var where = null;
    if (this.matchKeyword('WHERE')) {
      where = this.parseExpression();
    }

    var orderBy = [];
    var limit = null;
    if (this.isKeyword('ORDER')) {
      orderBy = this.parseOrderByList();
    }
    if (this.isKeyword('LIMIT')) {
      limit = this.parseLimitOffset().limit;
    }

    var stmt = { type: 'delete', table: table, where: where };
    if (alias) stmt.alias = alias;
    if (using) stmt.using = using;
    if (orderBy.length) stmt.orderBy = orderBy;
    if (limit) stmt.limit = limit;
    var returning = this.parseReturning();
    if (returning) stmt.returning = returning;
    return stmt;
  };

  /* ============================================================
   * DDL：CREATE TABLE / INDEX / VIEW、DROP、ALTER
   * ============================================================ */

  Parser.prototype.parseIfNotExists = function () {
    if (!this.isKeyword('IF')) return false;
    this.advance();
    this.expectKeyword('NOT', 'IF NOT EXISTS');
    this.expectKeyword('EXISTS', 'IF NOT EXISTS');
    return true;
  };

  Parser.prototype.parseIfExists = function () {
    if (!this.isKeyword('IF')) return false;
    this.advance();
    this.expectKeyword('EXISTS', 'IF EXISTS');
    return true;
  };

  Parser.prototype.parseCreate = function () {
    this.expectKeyword('CREATE');
    var temporary = false;
    if (this.isAnyKeyword(['TEMP', 'TEMPORARY'])) {
      this.advance();
      temporary = true;
    } else if (this.isAnyKeyword(['GLOBAL', 'LOCAL'])) {
      this.advance();
      if (this.isAnyKeyword(['TEMP', 'TEMPORARY'])) {
        this.advance();
        temporary = true;
      }
    }
    var unique = !!this.matchKeyword('UNIQUE');

    if (this.isKeyword('TABLE')) {
      return this.parseCreateTable(temporary);
    }
    if (this.isKeyword('INDEX')) {
      return this.parseCreateIndex(unique);
    }
    if (this.isKeyword('VIEW')) {
      return this.parseCreateView(temporary);
    }
    if (this.isKeyword('TRIGGER')) {
      return this.parseCreateTrigger();
    }
    if (this.isAnyKeyword(['DATABASE', 'SCHEMA'])) {
      var kindWord = String(this.advance().value).toUpperCase();
      var ifNotExists = this.parseIfNotExists();
      var dbName = this.parseQualifiedName(kindWord + ' 名稱');
      return {
        type: kindWord === 'DATABASE' ? 'createDatabase' : 'createSchema',
        name: dbName,
        ifNotExists: ifNotExists
      };
    }
    if (this.isKeyword('SEQUENCE')) {
      return this.parseCreateSequence();
    }
    if (this.isKeyword('OR')) {
      /* CREATE OR REPLACE VIEW / TABLE */
      var save = this.pos;
      this.advance();
      if (this.matchKeyword('REPLACE')) {
        if (this.isKeyword('VIEW')) {
          var view = this.parseCreateView(temporary);
          view.orReplace = true;
          return view;
        }
        if (this.isKeyword('TABLE')) {
          var tableStmt = this.parseCreateTable(temporary);
          tableStmt.orReplace = true;
          return tableStmt;
        }
        if (this.isKeyword('TRIGGER')) {
          var trigger = this.parseCreateTrigger();
          trigger.orReplace = true;
          return trigger;
        }
      }
      this.pos = save;
    }
    this.error('CREATE 之後預期 TABLE、INDEX、VIEW 或 TRIGGER，但遇到 ' +
      describeToken(this.current()));
    return null;
  };

  Parser.prototype.parseCreateSequence = function () {
    this.expectKeyword('SEQUENCE');
    var ifNotExists = this.parseIfNotExists();
    var name = this.parseQualifiedName('序號名稱');
    var stmt = {
      type: 'createSequence', name: name, ifNotExists: ifNotExists,
      start: null, increment: null, minValue: null, maxValue: null,
      cache: null, cycle: false
    };
    for (var guard = 0; guard < 12; guard++) {
      if (this.isKeyword('START')) {
        this.advance();
        this.matchKeyword('WITH');
        stmt.start = this.parseExpression();
      } else if (this.isKeyword('INCREMENT')) {
        this.advance();
        this.matchKeyword('BY');
        stmt.increment = this.parseExpression();
      } else if (this.isKeyword('MINVALUE')) {
        this.advance();
        stmt.minValue = this.parseExpression();
      } else if (this.isKeyword('MAXVALUE')) {
        this.advance();
        stmt.maxValue = this.parseExpression();
      } else if (this.isKeyword('CACHE')) {
        this.advance();
        stmt.cache = this.parseExpression();
      } else if (this.matchKeyword('CYCLE')) {
        stmt.cycle = true;
      } else if (this.isKeyword('NO')) {
        this.advance();
        this.matchKeyword('CYCLE');
        this.matchKeyword('MINVALUE');
        this.matchKeyword('MAXVALUE');
        this.matchKeyword('CACHE');
      } else {
        break;
      }
    }
    return stmt;
  };

  Parser.prototype.parseCreateTable = function (temporary) {
    this.expectKeyword('TABLE');
    var ifNotExists = this.parseIfNotExists();
    var name = this.parseQualifiedName('資料表名稱');

    /* CREATE TABLE t AS SELECT ... */
    if (this.isKeyword('AS')) {
      this.advance();
      var asSelect = this.parseSelectStatement();
      return {
        type: 'createTable',
        name: name,
        ifNotExists: ifNotExists,
        temporary: !!temporary,
        columns: [],
        constraints: [],
        asSelect: asSelect
      };
    }

    this.expectValue('(', 'CREATE TABLE 欄位定義');
    var columns = [];
    var constraints = [];
    for (;;) {
      if (this.isValue(')')) {
        this.error('CREATE TABLE「' + name + '」至少需要一個欄位定義');
      }
      if (this.isTableConstraintStart()) {
        constraints.push(this.parseTableConstraint());
      } else {
        columns.push(this.parseColumnDefinition());
      }
      if (!this.matchValue(',')) break;
      if (this.isValue(')')) {
        this.error('CREATE TABLE 欄位清單在逗號之後缺少定義');
      }
    }
    this.expectValue(')', 'CREATE TABLE 欄位定義');

    var stmt = {
      type: 'createTable',
      name: name,
      ifNotExists: ifNotExists,
      temporary: !!temporary,
      columns: columns,
      constraints: constraints
    };

    var options = this.parseTableOptions();
    if (options) stmt.options = options;

    if (this.isKeyword('AS')) {
      this.advance();
      stmt.asSelect = this.parseSelectStatement();
    }
    return stmt;
  };

  Parser.prototype.isTableConstraintStart = function () {
    if (this.isKeyword('CONSTRAINT')) {
      return this.isAnyKeyword(
        ['PRIMARY', 'UNIQUE', 'FOREIGN', 'CHECK', 'EXCLUDE'], 2);
    }
    return this.isAnyKeyword(['PRIMARY', 'UNIQUE', 'FOREIGN', 'CHECK']);
  };

  Parser.prototype.parseTableConstraint = function () {
    var constraintName = null;
    if (this.matchKeyword('CONSTRAINT')) {
      constraintName = this.parseName('約束名稱');
    }
    var node;
    if (this.isKeyword('PRIMARY')) {
      this.advance();
      this.expectKeyword('KEY', 'PRIMARY KEY');
      node = {
        kind: 'primaryKey',
        columns: this.parseConstraintColumns(),
        references: null,
        check: null
      };
    } else if (this.isKeyword('UNIQUE')) {
      this.advance();
      this.matchKeyword('NULLS');
      if (this.isAnyKeyword(['DISTINCT'])) this.advance();
      else if (this.isKeyword('NOT')) {
        this.advance();
        this.expectKeyword('DISTINCT', 'UNIQUE NULLS NOT DISTINCT');
      }
      node = {
        kind: 'unique',
        columns: this.parseConstraintColumns(),
        references: null,
        check: null
      };
    } else if (this.isKeyword('FOREIGN')) {
      this.advance();
      this.expectKeyword('KEY', 'FOREIGN KEY');
      var fkColumns = this.parseConstraintColumns();
      this.expectKeyword('REFERENCES', 'FOREIGN KEY ... REFERENCES ...');
      var ref = this.parseReferencesRest();
      node = {
        kind: 'foreignKey',
        columns: fkColumns,
        references: ref,
        check: null
      };
    } else if (this.isKeyword('CHECK')) {
      this.advance();
      this.expectValue('(', 'CHECK 約束');
      var checkExpr = this.parseExpression();
      this.expectValue(')', 'CHECK 約束');
      node = {
        kind: 'check',
        columns: [],
        references: null,
        check: checkExpr
      };
    } else {
      this.error('預期資料表約束（PRIMARY KEY、UNIQUE、FOREIGN KEY 或 ' +
        'CHECK），但遇到 ' + describeToken(this.current()));
    }
    if (constraintName) node.name = constraintName;
    this.parseConstraintDeferrable(node);
    return node;
  };

  Parser.prototype.parseConstraintColumns = function () {
    this.expectValue('(', '約束欄位清單');
    var columns = [];
    for (;;) {
      if (this.isNameToken() &&
          (this.isValue(',', 1) || this.isValue(')', 1) ||
           this.isKeyword('ASC', 1) || this.isKeyword('DESC', 1) ||
           this.isKeyword('COLLATE', 1) || this.isKeyword('NULLS', 1))) {
        columns.push(this.parseName('欄位名稱'));
        if (this.isKeyword('COLLATE')) {
          this.advance();
          this.parseName('排序規則名稱');
        }
        this.matchKeyword('ASC');
        this.matchKeyword('DESC');
        if (this.isKeyword('NULLS')) {
          this.advance();
          this.matchKeyword('FIRST');
          this.matchKeyword('LAST');
        }
      } else {
        /* 運算式索引/約束：以格式化後文字保留欄位名位置 */
        var expr = this.parseExpression();
        columns.push(formatExpression(expr));
      }
      if (!this.matchValue(',')) break;
    }
    this.expectValue(')', '約束欄位清單');
    return columns;
  };

  Parser.prototype.parseConstraintDeferrable = function (node) {
    if (this.matchKeyword('DEFERRABLE')) {
      node.deferrable = true;
    } else if (this.isKeyword('NOT')) {
      var save = this.pos;
      this.advance();
      if (this.matchKeyword('DEFERRABLE')) {
        node.deferrable = false;
      } else {
        this.pos = save;
      }
    }
    if (this.isKeyword('INITIALLY')) {
      this.advance();
      if (this.matchKeyword('DEFERRED')) node.initially = 'deferred';
      else if (this.matchKeyword('IMMEDIATE')) node.initially = 'immediate';
      else this.error('INITIALLY 之後預期 DEFERRED 或 IMMEDIATE');
    }
  };

  /* REFERENCES 之後的 table[(column)] [ON DELETE/UPDATE 動作] */
  Parser.prototype.parseReferencesRest = function () {
    var table = this.parseQualifiedName('參照資料表名稱');
    var column = null;
    var columns = null;
    if (this.isValue('(')) {
      this.advance();
      columns = [this.parseName('參照欄位名稱')];
      while (this.matchValue(',')) {
        columns.push(this.parseName('參照欄位名稱'));
      }
      this.expectValue(')', '參照欄位清單');
      column = columns[0];
    }
    var ref = { table: table, column: column };
    if (columns && columns.length > 1) ref.columns = columns;

    for (var guard = 0; guard < 4; guard++) {
      if (this.isKeyword('ON') &&
          this.isAnyKeyword(['DELETE', 'UPDATE'], 1)) {
        this.advance();
        var event = String(this.advance().value).toUpperCase();
        var action = this.parseReferentialAction();
        if (event === 'DELETE') ref.onDelete = action;
        else ref.onUpdate = action;
        continue;
      }
      if (this.isKeyword('MATCH')) {
        this.advance();
        if (this.matchKeyword('FULL')) ref.match = 'full';
        else if (this.matchKeyword('PARTIAL')) ref.match = 'partial';
        else if (this.matchKeyword('SIMPLE')) ref.match = 'simple';
        else this.error('MATCH 之後預期 FULL、PARTIAL 或 SIMPLE');
        continue;
      }
      break;
    }
    return ref;
  };

  Parser.prototype.parseReferentialAction = function () {
    if (this.matchKeyword('CASCADE')) return 'cascade';
    if (this.matchKeyword('RESTRICT')) return 'restrict';
    if (this.isKeyword('SET')) {
      this.advance();
      if (this.matchKeyword('NULL')) return 'setNull';
      if (this.matchKeyword('DEFAULT')) return 'setDefault';
      this.error('SET 之後預期 NULL 或 DEFAULT（參照動作）');
    }
    if (this.isKeyword('NO')) {
      this.advance();
      this.expectKeyword('ACTION', 'NO ACTION');
      return 'noAction';
    }
    this.error('預期參照動作（CASCADE、SET NULL、SET DEFAULT、' +
      'RESTRICT 或 NO ACTION），但遇到 ' + describeToken(this.current()));
    return null;
  };

  Parser.prototype.parseColumnDefinition = function () {
    var name = this.parseName('欄位名稱');
    var dataType = this.parseDataType();
    var column = {
      name: name,
      dataType: dataType,
      primaryKey: false,
      notNull: false,
      unique: false,
      autoIncrement: false,
      default: null,
      references: null,
      check: null
    };

    for (var guard = 0; guard < 24; guard++) {
      var constraintName = null;
      if (this.isKeyword('CONSTRAINT')) {
        this.advance();
        constraintName = this.parseName('約束名稱');
      }

      if (this.isKeyword('PRIMARY')) {
        this.advance();
        this.expectKeyword('KEY', 'PRIMARY KEY');
        column.primaryKey = true;
        if (this.matchKeyword('DESC')) column.primaryKeyDesc = true;
        else this.matchKeyword('ASC');
        if (this.isKeyword('AUTOINCREMENT') ||
            this.isKeyword('AUTO_INCREMENT')) {
          this.advance();
          column.autoIncrement = true;
        }
        this.parseConstraintDeferrable(column);
      } else if (this.isKeyword('NOT')) {
        var save = this.pos;
        this.advance();
        if (this.matchKeyword('NULL')) {
          column.notNull = true;
        } else {
          this.pos = save;
          break;
        }
      } else if (this.matchKeyword('NULL')) {
        column.notNull = false;
        column.nullable = true;
      } else if (this.matchKeyword('UNIQUE')) {
        column.unique = true;
        this.parseConstraintDeferrable(column);
      } else if (this.isKeyword('AUTOINCREMENT') ||
                 this.isKeyword('AUTO_INCREMENT')) {
        this.advance();
        column.autoIncrement = true;
      } else if (this.isKeyword('DEFAULT')) {
        this.advance();
        column.default = this.parseDefaultExpression();
      } else if (this.isKeyword('REFERENCES')) {
        this.advance();
        column.references = this.parseReferencesRest();
        this.parseConstraintDeferrable(column);
      } else if (this.isKeyword('CHECK')) {
        this.advance();
        this.expectValue('(', 'CHECK 約束');
        column.check = this.parseExpression();
        this.expectValue(')', 'CHECK 約束');
      } else if (this.isKeyword('COLLATE')) {
        this.advance();
        column.collate = this.parseName('排序規則名稱');
      } else if (this.isKeyword('GENERATED')) {
        this.advance();
        this.matchKeyword('ALWAYS');
        this.expectKeyword('AS', 'GENERATED ALWAYS AS (...)');
        this.expectValue('(', '產生欄位運算式');
        column.generated = this.parseExpression();
        this.expectValue(')', '產生欄位運算式');
        if (this.matchKeyword('STORED')) column.generatedStored = true;
        else if (this.matchKeyword('VIRTUAL')) column.generatedStored = false;
      } else if (this.isKeyword('COMMENT')) {
        this.advance();
        var commentTok = this.current();
        if (commentTok.type === 'string') {
          column.comment = String(commentTok.value);
          this.advance();
        }
      } else if (constraintName) {
        this.error('約束「' + constraintName + '」之後預期約束定義，但遇到 ' +
          describeToken(this.current()));
      } else {
        break;
      }
      if (constraintName) column.constraintName = constraintName;
    }
    return column;
  };

  /* DEFAULT 值：常值、帶正負號數字、括號運算式、CURRENT_*、函數呼叫 */
  Parser.prototype.parseDefaultExpression = function () {
    if (this.isValue('(')) {
      return this.parseParenthesized();
    }
    if (this.isValue('-') || this.isValue('+')) {
      return this.parseUnary();
    }
    var tok = this.current();
    if (tok.type === 'number' || tok.type === 'string' ||
        tok.type === 'param') {
      return this.parsePrimary();
    }
    if (tok.type === 'keyword') {
      var kw = String(tok.value).toUpperCase();
      if (kw === 'NULL' || kw === 'TRUE' || kw === 'FALSE' ||
          CURRENT_VALUE_WORDS.has(kw)) {
        return this.parsePrimary();
      }
    }
    if (this.isNameToken()) {
      /* 函數呼叫形式的預設值，如 now() / uuid() */
      var expr = this.parseColumnOrCall();
      if (expr.kind === 'call') return expr;
      return expr;
    }
    this.error('DEFAULT 之後預期常值或運算式，但遇到 ' +
      describeToken(tok), tok);
    return null;
  };

  Parser.prototype.parseTableOptions = function () {
    var options = null;
    for (var guard = 0; guard < 10; guard++) {
      if (this.isKeyword('WITHOUT')) {
        this.advance();
        this.expectKeyword('ROWID', 'WITHOUT ROWID');
        options = options || {};
        options.withoutRowid = true;
      } else if (this.matchKeyword('STRICT')) {
        options = options || {};
        options.strict = true;
      } else if (this.isKeyword('ENGINE')) {
        this.advance();
        this.matchValue('=');
        options = options || {};
        options.engine = this.parseName('儲存引擎名稱');
      } else if (this.isKeyword('COMMENT')) {
        this.advance();
        this.matchValue('=');
        var tok = this.current();
        if (tok.type === 'string') {
          options = options || {};
          options.comment = String(tok.value);
          this.advance();
        }
      } else if (this.isValue(',')) {
        /* MySQL 式選項以逗號分隔；僅在下一個 token 看似選項時吃掉 */
        var next = this.peek(1);
        var nextWord = next.type === 'keyword' || next.type === 'ident'
          ? String(next.value).toUpperCase() : '';
        if (['WITHOUT', 'STRICT', 'ENGINE', 'COMMENT'].indexOf(nextWord) >= 0) {
          this.advance();
        } else {
          break;
        }
      } else {
        break;
      }
    }
    return options;
  };

  Parser.prototype.parseCreateIndex = function (unique) {
    this.expectKeyword('INDEX');
    var ifNotExists = this.parseIfNotExists();
    var name = null;
    if (!this.isKeyword('ON')) {
      name = this.parseQualifiedName('索引名稱');
    }
    this.expectKeyword('ON', 'CREATE INDEX ... ON 資料表');
    var table = this.parseQualifiedName('資料表名稱');

    var using = null;
    if (this.isKeyword('USING')) {
      this.advance();
      using = this.parseName('索引方法');
    }

    this.expectValue('(', '索引欄位清單');
    var columns = [];
    for (;;) {
      var item = { name: null, desc: false };
      if (this.isNameToken() &&
          (this.isValue(',', 1) || this.isValue(')', 1) ||
           this.isKeyword('ASC', 1) || this.isKeyword('DESC', 1) ||
           this.isKeyword('COLLATE', 1) || this.isKeyword('NULLS', 1))) {
        item.name = this.parseName('索引欄位');
      } else {
        item.expr = this.parseExpression();
      }
      if (this.isKeyword('COLLATE')) {
        this.advance();
        item.collate = this.parseName('排序規則名稱');
      }
      if (this.matchKeyword('DESC')) item.desc = true;
      else this.matchKeyword('ASC');
      if (this.isKeyword('NULLS')) {
        this.advance();
        if (this.matchKeyword('FIRST')) item.nulls = 'first';
        else if (this.matchKeyword('LAST')) item.nulls = 'last';
        else this.error('NULLS 之後預期 FIRST 或 LAST');
      }
      columns.push(item);
      if (!this.matchValue(',')) break;
    }
    this.expectValue(')', '索引欄位清單');

    var stmt = {
      type: 'createIndex',
      name: name,
      table: table,
      columns: columns,
      unique: !!unique,
      ifNotExists: ifNotExists
    };
    if (using) stmt.using = using;
    if (this.matchKeyword('WHERE')) {
      stmt.where = this.parseExpression();
    }
    return stmt;
  };

  Parser.prototype.parseCreateView = function (temporary) {
    this.expectKeyword('VIEW');
    var ifNotExists = this.parseIfNotExists();
    var name = this.parseQualifiedName('檢視表名稱');
    var columns = null;
    if (this.isValue('(')) {
      this.advance();
      columns = [this.parseName('檢視表欄位名稱')];
      while (this.matchValue(',')) {
        columns.push(this.parseName('檢視表欄位名稱'));
      }
      this.expectValue(')', '檢視表欄位清單');
    }
    this.expectKeyword('AS', 'CREATE VIEW ... AS SELECT ...');
    var select = this.parseSelectStatement();
    var stmt = {
      type: 'createView',
      name: name,
      select: select,
      ifNotExists: ifNotExists
    };
    if (temporary) stmt.temporary = true;
    if (columns) stmt.columns = columns;
    return stmt;
  };

  Parser.prototype.parseDrop = function () {
    this.expectKeyword('DROP');
    var temporary = false;
    if (this.isAnyKeyword(['TEMP', 'TEMPORARY'])) {
      this.advance();
      temporary = true;
    }
    if (this.isKeyword('TABLE')) {
      this.advance();
      var ifExistsT = this.parseIfExists();
      var namesT = [this.parseQualifiedName('資料表名稱')];
      while (this.matchValue(',')) {
        namesT.push(this.parseQualifiedName('資料表名稱'));
      }
      var dropTable = {
        type: 'dropTable', name: namesT[0], ifExists: ifExistsT
      };
      if (namesT.length > 1) dropTable.names = namesT;
      if (temporary) dropTable.temporary = true;
      this.parseDropBehavior(dropTable);
      return dropTable;
    }
    if (this.isKeyword('INDEX')) {
      this.advance();
      var ifExistsI = this.parseIfExists();
      var indexName = this.parseQualifiedName('索引名稱');
      var dropIndex = {
        type: 'dropIndex', name: indexName, ifExists: ifExistsI
      };
      if (this.matchKeyword('ON')) {
        dropIndex.table = this.parseQualifiedName('資料表名稱');
      }
      this.parseDropBehavior(dropIndex);
      return dropIndex;
    }
    if (this.isKeyword('VIEW')) {
      this.advance();
      var ifExistsV = this.parseIfExists();
      var namesV = [this.parseQualifiedName('檢視表名稱')];
      while (this.matchValue(',')) {
        namesV.push(this.parseQualifiedName('檢視表名稱'));
      }
      var dropView = {
        type: 'dropView', name: namesV[0], ifExists: ifExistsV
      };
      if (namesV.length > 1) dropView.names = namesV;
      this.parseDropBehavior(dropView);
      return dropView;
    }
    if (this.isKeyword('TRIGGER')) {
      this.advance();
      var ifExistsTr = this.parseIfExists();
      var triggerName = this.parseQualifiedName('觸發器名稱');
      var dropTrigger = {
        type: 'dropTrigger', name: triggerName, ifExists: ifExistsTr
      };
      this.parseDropBehavior(dropTrigger);
      return dropTrigger;
    }
    if (this.isAnyKeyword(['DATABASE', 'SCHEMA'])) {
      var kindWord = String(this.advance().value).toUpperCase();
      var ifExistsD = this.parseIfExists();
      var dbName = this.parseQualifiedName(kindWord + ' 名稱');
      return {
        type: kindWord === 'DATABASE' ? 'dropDatabase' : 'dropSchema',
        name: dbName,
        ifExists: ifExistsD
      };
    }
    if (this.isKeyword('SEQUENCE')) {
      this.advance();
      var ifExistsS = this.parseIfExists();
      var seqName = this.parseQualifiedName('序號名稱');
      return { type: 'dropSequence', name: seqName, ifExists: ifExistsS };
    }
    this.error('DROP 之後預期 TABLE、INDEX、VIEW 或 TRIGGER，但遇到 ' +
      describeToken(this.current()));
    return null;
  };

  Parser.prototype.parseDropBehavior = function (stmt) {
    if (this.matchKeyword('CASCADE')) stmt.cascade = true;
    else if (this.matchKeyword('RESTRICT')) stmt.cascade = false;
  };

  Parser.prototype.parseAlter = function () {
    this.expectKeyword('ALTER');
    if (this.isKeyword('TABLE')) {
      this.advance();
      var ifExists = this.parseIfExists();
      var name = this.parseQualifiedName('資料表名稱');
      var actions = [this.parseAlterAction()];
      while (this.matchValue(',')) {
        actions.push(this.parseAlterAction());
      }
      var first = actions[0];
      var stmt = {
        type: 'alterTable',
        name: name,
        action: first.action,
        column: first.column,
        newName: first.newName
      };
      if (ifExists) stmt.ifExists = true;
      if (actions.length > 1) stmt.actions = actions;
      if (first.constraint) stmt.constraint = first.constraint;
      return stmt;
    }
    if (this.isKeyword('INDEX')) {
      this.advance();
      var indexName = this.parseQualifiedName('索引名稱');
      if (this.isKeyword('RENAME')) {
        this.advance();
        this.matchKeyword('TO');
        var newIndexName = this.parseName('新索引名稱');
        return {
          type: 'alterIndex', name: indexName,
          action: 'renameTo', newName: newIndexName
        };
      }
      this.error('ALTER INDEX 目前僅支援 RENAME TO');
    }
    if (this.isKeyword('VIEW')) {
      this.advance();
      var viewName = this.parseQualifiedName('檢視表名稱');
      if (this.isKeyword('RENAME')) {
        this.advance();
        this.matchKeyword('TO');
        return {
          type: 'alterView', name: viewName,
          action: 'renameTo', newName: this.parseName('新檢視表名稱')
        };
      }
      this.error('ALTER VIEW 目前僅支援 RENAME TO');
    }
    this.error('ALTER 之後預期 TABLE、INDEX 或 VIEW，但遇到 ' +
      describeToken(this.current()));
    return null;
  };

  Parser.prototype.parseAlterAction = function () {
    if (this.isKeyword('ADD')) {
      this.advance();
      if (this.isTableConstraintStart()) {
        return {
          action: 'addConstraint',
          column: null,
          newName: null,
          constraint: this.parseTableConstraint()
        };
      }
      this.matchKeyword('COLUMN');
      this.parseIfNotExists();
      var columnDef = this.parseColumnDefinition();
      return { action: 'addColumn', column: columnDef, newName: null };
    }
    if (this.isKeyword('RENAME')) {
      this.advance();
      if (this.matchKeyword('TO')) {
        return {
          action: 'renameTo',
          column: null,
          newName: this.parseName('新資料表名稱')
        };
      }
      this.matchKeyword('COLUMN');
      var oldColumn = this.parseName('原欄位名稱');
      this.expectKeyword('TO', 'RENAME COLUMN 原名稱 TO 新名稱');
      var newColumn = this.parseName('新欄位名稱');
      return {
        action: 'renameColumn',
        column: oldColumn,
        newName: newColumn
      };
    }
    if (this.isKeyword('DROP')) {
      this.advance();
      this.matchKeyword('COLUMN');
      var ifExists = this.parseIfExists();
      var dropColumn = this.parseName('欄位名稱');
      var dropAction = {
        action: 'dropColumn',
        column: dropColumn,
        newName: null
      };
      if (ifExists) dropAction.ifExists = true;
      this.parseDropBehavior(dropAction);
      return dropAction;
    }
    if (this.isKeyword('ALTER')) {
      this.advance();
      this.matchKeyword('COLUMN');
      var alterColumn = this.parseName('欄位名稱');
      if (this.isKeyword('SET')) {
        this.advance();
        if (this.matchKeyword('DATA')) {
          this.expectKeyword('TYPE', 'SET DATA TYPE');
        }
        if (this.isKeyword('TYPE')) this.advance();
        if (this.matchKeyword('DEFAULT')) {
          return {
            action: 'setDefault',
            column: alterColumn,
            newName: null,
            default: this.parseDefaultExpression()
          };
        }
        if (this.isKeyword('NOT')) {
          this.advance();
          this.expectKeyword('NULL', 'SET NOT NULL');
          return {
            action: 'setNotNull', column: alterColumn, newName: null
          };
        }
        var newType = this.parseDataType();
        if (!newType) this.error('ALTER COLUMN SET 之後預期型別或 DEFAULT');
        return {
          action: 'alterColumnType',
          column: alterColumn,
          newName: null,
          dataType: newType
        };
      }
      if (this.isKeyword('DROP')) {
        this.advance();
        if (this.matchKeyword('DEFAULT')) {
          return {
            action: 'dropDefault', column: alterColumn, newName: null
          };
        }
        if (this.matchKeyword('NOT')) {
          this.expectKeyword('NULL', 'DROP NOT NULL');
          return {
            action: 'dropNotNull', column: alterColumn, newName: null
          };
        }
        this.error('ALTER COLUMN DROP 之後預期 DEFAULT 或 NOT NULL');
      }
      if (this.isKeyword('TYPE')) {
        this.advance();
        return {
          action: 'alterColumnType',
          column: alterColumn,
          newName: null,
          dataType: this.parseDataType()
        };
      }
      this.error('ALTER COLUMN 之後預期 SET、DROP 或 TYPE');
    }
    this.error('ALTER TABLE 動作預期 ADD、RENAME、DROP 或 ALTER COLUMN，' +
      '但遇到 ' + describeToken(this.current()));
    return null;
  };

  /* ============================================================
   * 觸發器、交易、其他陳述式與分派
   * ============================================================ */

  Parser.prototype.parseCreateTrigger = function () {
    this.expectKeyword('TRIGGER');
    var ifNotExists = this.parseIfNotExists();
    var name = this.parseQualifiedName('觸發器名稱');

    var timing = 'after';
    if (this.matchKeyword('BEFORE')) timing = 'before';
    else if (this.matchKeyword('AFTER')) timing = 'after';
    else if (this.isKeyword('INSTEAD')) {
      this.advance();
      this.expectKeyword('OF', 'INSTEAD OF');
      timing = 'insteadOf';
    }

    var event;
    var updateColumns = null;
    if (this.matchKeyword('INSERT')) event = 'insert';
    else if (this.matchKeyword('DELETE')) event = 'delete';
    else if (this.matchKeyword('UPDATE')) {
      event = 'update';
      if (this.matchKeyword('OF')) {
        updateColumns = [this.parseName('欄位名稱')];
        while (this.matchValue(',')) {
          updateColumns.push(this.parseName('欄位名稱'));
        }
      }
    } else {
      this.error('觸發器事件預期 INSERT、UPDATE 或 DELETE，但遇到 ' +
        describeToken(this.current()));
    }

    this.expectKeyword('ON', 'CREATE TRIGGER ... ON 資料表');
    var table = this.parseQualifiedName('資料表名稱');

    var forEachRow = false;
    var references = null;
    for (var guard = 0; guard < 4; guard++) {
      if (this.isKeyword('FOR')) {
        this.advance();
        this.expectKeyword('EACH', 'FOR EACH ROW');
        if (this.matchKeyword('ROW')) forEachRow = true;
        else if (this.matchKeyword('STATEMENT')) forEachRow = false;
        else this.error('FOR EACH 之後預期 ROW 或 STATEMENT');
        continue;
      }
      if (this.isKeyword('REFERENCING')) {
        this.advance();
        references = {};
        for (var refGuard = 0; refGuard < 2; refGuard++) {
          if (this.isKeyword('OLD')) {
            this.advance();
            this.matchKeyword('AS');
            references.old = this.parseName('OLD 別名');
          } else if (this.isKeyword('NEW')) {
            this.advance();
            this.matchKeyword('AS');
            references.new = this.parseName('NEW 別名');
          } else {
            break;
          }
        }
        continue;
      }
      break;
    }

    var when = null;
    if (this.isKeyword('WHEN')) {
      this.advance();
      when = this.parseExpression();
    }

    this.expectKeyword('BEGIN', '觸發器主體 BEGIN ... END');
    var body = [];
    while (!this.isKeyword('END')) {
      if (this.atEof()) {
        this.error('觸發器主體缺少 END');
      }
      this.skipSemicolons();
      if (this.isKeyword('END')) break;
      body.push(this.parseStatement());
      if (!this.matchValue(';') && !this.isKeyword('END')) {
        this.error('觸發器主體中的陳述式之後預期「;」或 END，但遇到 ' +
          describeToken(this.current()));
      }
    }
    this.expectKeyword('END', '觸發器主體結尾');

    var stmt = {
      type: 'createTrigger',
      name: name,
      table: table,
      timing: timing,
      event: event,
      when: when,
      body: body,
      ifNotExists: ifNotExists,
      forEachRow: forEachRow
    };
    if (updateColumns) stmt.updateColumns = updateColumns;
    if (references) stmt.references = references;
    return stmt;
  };

  Parser.prototype.parseBegin = function () {
    this.expectKeyword('BEGIN');
    var mode = null;
    if (this.isAnyKeyword(['DEFERRED', 'IMMEDIATE', 'EXCLUSIVE'])) {
      mode = String(this.advance().value).toLowerCase();
    }
    this.matchKeyword('TRANSACTION');
    this.matchKeyword('WORK');
    var stmt = { type: 'begin' };
    if (mode) stmt.mode = mode;
    return stmt;
  };

  Parser.prototype.parseCommit = function () {
    if (this.isKeyword('END')) {
      this.advance();
    } else {
      this.expectKeyword('COMMIT');
    }
    this.matchKeyword('TRANSACTION');
    this.matchKeyword('WORK');
    return { type: 'commit' };
  };

  Parser.prototype.parseRollback = function () {
    this.expectKeyword('ROLLBACK');
    this.matchKeyword('TRANSACTION');
    this.matchKeyword('WORK');
    var stmt = { type: 'rollback' };
    if (this.isKeyword('TO')) {
      this.advance();
      this.matchKeyword('SAVEPOINT');
      stmt.savepoint = this.parseName('儲存點名稱');
    }
    return stmt;
  };

  Parser.prototype.parseExplain = function () {
    this.expectKeyword('EXPLAIN');
    var queryPlan = false;
    if (this.isKeyword('QUERY')) {
      this.advance();
      this.expectKeyword('PLAN', 'EXPLAIN QUERY PLAN');
      queryPlan = true;
    } else if (this.isValue('(')) {
      /* PostgreSQL EXPLAIN (ANALYZE, COSTS) ... */
      this.advance();
      var options = [];
      while (!this.isValue(')') && !this.atEof()) {
        options.push(this.parseName('EXPLAIN 選項').toUpperCase());
        if (this.isNameToken() &&
            !this.isValue(',') && !this.isValue(')')) {
          options[options.length - 1] += ' ' +
            this.parseName('EXPLAIN 選項值').toUpperCase();
        }
        if (!this.matchValue(',')) break;
      }
      this.expectValue(')', 'EXPLAIN 選項');
      var stmtWithOptions = {
        type: 'explain',
        statement: this.parseStatement(),
        options: options
      };
      return stmtWithOptions;
    }
    var stmt = { type: 'explain', statement: this.parseStatement() };
    if (queryPlan) stmt.queryPlan = true;
    return stmt;
  };

  Parser.prototype.parsePragma = function () {
    this.expectKeyword('PRAGMA');
    var name = this.parseQualifiedName('PRAGMA 名稱');
    var value = null;
    if (this.matchValue('=')) {
      value = this.parseExpression();
    } else if (this.isValue('(')) {
      this.advance();
      if (!this.isValue(')')) value = this.parseExpression();
      this.expectValue(')', 'PRAGMA 值');
    }
    return { type: 'pragma', name: name, value: value };
  };

  Parser.prototype.parseGrantRevoke = function (isGrant) {
    this.advance();
    var privileges = [];
    if (this.matchKeyword('ALL')) {
      this.matchKeyword('PRIVILEGES');
      privileges.push('ALL');
    } else {
      for (;;) {
        var priv = this.parseName('權限名稱').toUpperCase();
        if (this.isValue('(')) {
          this.advance();
          var cols = [this.parseName('欄位名稱')];
          while (this.matchValue(',')) {
            cols.push(this.parseName('欄位名稱'));
          }
          this.expectValue(')', '權限欄位清單');
          priv += '(' + cols.join(',') + ')';
        }
        privileges.push(priv);
        if (!this.matchValue(',')) break;
      }
    }
    this.expectKeyword('ON', (isGrant ? 'GRANT' : 'REVOKE') + ' ... ON ...');
    this.matchKeyword('TABLE');
    var object = this.parseQualifiedName('物件名稱');
    var grantees = [];
    if (isGrant) {
      this.expectKeyword('TO', 'GRANT ... TO ...');
    } else {
      this.expectKeyword('FROM', 'REVOKE ... FROM ...');
    }
    for (;;) {
      if (this.matchKeyword('PUBLIC')) grantees.push('PUBLIC');
      else grantees.push(this.parseName('使用者或角色名稱'));
      if (!this.matchValue(',')) break;
    }
    var stmt = {
      type: isGrant ? 'grant' : 'revoke',
      privileges: privileges,
      object: object,
      grantees: grantees
    };
    if (this.isKeyword('WITH')) {
      this.advance();
      this.expectKeyword('GRANT', 'WITH GRANT OPTION');
      this.expectKeyword('OPTION', 'WITH GRANT OPTION');
      stmt.withGrantOption = true;
    }
    return stmt;
  };

  Parser.prototype.parseTruncate = function () {
    this.expectKeyword('TRUNCATE');
    this.matchKeyword('TABLE');
    var names = [this.parseQualifiedName('資料表名稱')];
    while (this.matchValue(',')) {
      names.push(this.parseQualifiedName('資料表名稱'));
    }
    var stmt = { type: 'truncate', table: names[0] };
    if (names.length > 1) stmt.tables = names;
    if (this.matchKeyword('CASCADE')) stmt.cascade = true;
    else if (this.matchKeyword('RESTRICT')) stmt.cascade = false;
    return stmt;
  };

  Parser.prototype.parseSetStatement = function () {
    this.expectKeyword('SET');
    if (this.isKeyword('TRANSACTION')) {
      this.advance();
      var isolation = null;
      if (this.isKeyword('ISOLATION')) {
        this.advance();
        this.expectKeyword('LEVEL', 'ISOLATION LEVEL');
        var words = [];
        while (this.isNameToken() && words.length < 3) {
          words.push(this.parseName('隔離等級').toUpperCase());
          if (words.join(' ') === 'READ COMMITTED' ||
              words.join(' ') === 'READ UNCOMMITTED' ||
              words.join(' ') === 'REPEATABLE READ' ||
              words.join(' ') === 'SERIALIZABLE') break;
        }
        isolation = words.join(' ');
      }
      return { type: 'setTransaction', isolation: isolation };
    }
    this.matchKeyword('SESSION');
    this.matchKeyword('LOCAL');
    var name = this.parseQualifiedName('設定名稱');
    var value = null;
    if (this.matchValue('=') || this.matchKeyword('TO')) {
      value = this.parseExpression();
    }
    return { type: 'set', name: name, value: value };
  };

  Parser.prototype.parseShowDescribe = function () {
    if (this.isKeyword('SHOW')) {
      this.advance();
      var what = this.parseName('SHOW 目標').toUpperCase();
      var stmt = { type: 'show', what: what };
      if (this.isNameToken()) {
        stmt.target = this.parseQualifiedName('SHOW 目標名稱');
      }
      return stmt;
    }
    this.expectKeyword('DESCRIBE');
    var table = this.parseQualifiedName('資料表名稱');
    var column = null;
    if (this.isNameToken()) column = this.parseName('欄位名稱');
    return { type: 'describe', table: table, column: column };
  };

  Parser.prototype.parseStatement = function () {
    this.skipSemicolons();
    var tok = this.current();
    if (tok.type === 'eof') {
      this.error('預期 SQL 陳述式，但輸入已結束', tok);
    }
    if (this.isValue('(')) {
      var save = this.pos;
      this.advance();
      if (this.isAnyKeyword(['SELECT', 'WITH', 'VALUES'])) {
        this.pos = save;
        return this.parseSelectStatement();
      }
      this.pos = save;
    }
    if (tok.type !== 'keyword') {
      var hint = tok.type === 'ident' ? suggestKeyword(String(tok.value)) : null;
      this.error('預期 SQL 陳述式（如 SELECT、INSERT、CREATE），但遇到 ' +
        describeToken(tok) + (hint ? '；您是否想輸入 ' + hint + '？' : ''), tok);
    }
    var kw = String(tok.value).toUpperCase();
    switch (kw) {
      case 'SELECT':
      case 'VALUES':
        return this.parseSelectStatement();
      case 'WITH':
        return this.parseWith();
      case 'INSERT':
      case 'REPLACE':
        return this.parseInsert();
      case 'UPDATE':
        return this.parseUpdate();
      case 'DELETE':
        return this.parseDelete();
      case 'CREATE':
        return this.parseCreate();
      case 'DROP':
        return this.parseDrop();
      case 'ALTER':
        return this.parseAlter();
      case 'BEGIN':
        return this.parseBegin();
      case 'COMMIT':
      case 'END':
        return this.parseCommit();
      case 'ROLLBACK':
        return this.parseRollback();
      case 'EXPLAIN':
        return this.parseExplain();
      case 'PRAGMA':
        return this.parsePragma();
      case 'GRANT':
        return this.parseGrantRevoke(true);
      case 'REVOKE':
        return this.parseGrantRevoke(false);
      case 'TRUNCATE':
        return this.parseTruncate();
      case 'SET':
        return this.parseSetStatement();
      case 'SHOW':
      case 'DESCRIBE':
        return this.parseShowDescribe();
      case 'SAVEPOINT':
        this.advance();
        return {
          type: 'savepoint',
          name: this.parseName('儲存點名稱')
        };
      case 'RELEASE':
        this.advance();
        this.matchKeyword('SAVEPOINT');
        return {
          type: 'releaseSavepoint',
          name: this.parseName('儲存點名稱')
        };
      case 'VACUUM': {
        this.advance();
        var vacuum = { type: 'vacuum', into: null };
        if (this.matchKeyword('INTO')) {
          var intoTok = this.current();
          if (intoTok.type !== 'string') {
            this.error('VACUUM INTO 之後預期檔案路徑字串');
          }
          vacuum.into = String(intoTok.value);
          this.advance();
        }
        return vacuum;
      }
      case 'ANALYZE': {
        this.advance();
        var analyze = { type: 'analyze', table: null };
        if (this.isNameToken()) {
          analyze.table = this.parseQualifiedName('資料表名稱');
        }
        return analyze;
      }
      case 'REINDEX': {
        this.advance();
        var reindex = { type: 'reindex', name: null };
        if (this.isNameToken()) {
          reindex.name = this.parseQualifiedName('索引或資料表名稱');
        }
        return reindex;
      }
      case 'ATTACH': {
        this.advance();
        this.matchKeyword('DATABASE');
        var attachExpr = this.parseExpression();
        this.expectKeyword('AS', 'ATTACH ... AS 名稱');
        return {
          type: 'attach',
          expr: attachExpr,
          name: this.parseName('附加資料庫名稱')
        };
      }
      case 'DETACH': {
        this.advance();
        this.matchKeyword('DATABASE');
        return {
          type: 'detach',
          name: this.parseName('附加資料庫名稱')
        };
      }
      case 'USE':
        this.advance();
        return {
          type: 'use',
          name: this.parseQualifiedName('資料庫名稱')
        };
      case 'START':
        this.advance();
        this.expectKeyword('TRANSACTION', 'START TRANSACTION');
        return { type: 'begin' };
      default:
        break;
    }
    var suggestion = suggestKeyword(kw);
    this.error('不支援或無法辨識的陳述式開頭「' + kw + '」' +
      (suggestion ? '；您是否想輸入 ' + suggestion + '？' : ''), tok);
    return null;
  };

  /* ============================================================
   * AST -> SQL 格式化（canonical 輸出，可再被本解析器讀回）
   * ============================================================ */

  function quoteIdent(name) {
    var text = String(name);
    if (/^[A-Za-z_][A-Za-z0-9_$]*$/.test(text) &&
        !HARD_RESERVED.has(text.toUpperCase())) {
      return text;
    }
    return '"' + text.replace(/"/g, '""') + '"';
  }

  function quoteQualified(name) {
    return String(name).split('.').map(quoteIdent).join('.');
  }

  function quoteString(value) {
    return "'" + String(value).replace(/'/g, "''") + "'";
  }

  var BINARY_PRECEDENCE = {
    OR: 1, AND: 2,
    '=': 4, '<>': 4, '<': 4, '<=': 4, '>': 4, '>=': 4,
    LIKE: 4, GLOB: 4, REGEXP: 4,
    '<<': 5, '>>': 5, '&': 5, '|': 5, '^': 5,
    '+': 6, '-': 6, '||': 6,
    '*': 7, '/': 7, '%': 7, '->': 7, '->>': 7
  };

  function exprPrecedence(expr) {
    if (!expr) return 99;
    if (expr.kind === 'binary') return BINARY_PRECEDENCE[expr.op] || 4;
    if (expr.kind === 'unary') return expr.op === 'NOT' ? 3 : 8;
    if (expr.kind === 'in' || expr.kind === 'between' ||
        expr.kind === 'isnull') return 4;
    return 99;
  }

  function formatExpression(expr, parentPrecedence) {
    if (!expr) return 'NULL';
    var parent = parentPrecedence || 0;
    var text;
    switch (expr.kind) {
      case 'literal':
        if (expr.value === null || expr.value === undefined) text = 'NULL';
        else if (expr.value === true) text = 'TRUE';
        else if (expr.value === false) text = 'FALSE';
        else if (typeof expr.value === 'number') text = String(expr.value);
        else text = quoteString(expr.value);
        break;
      case 'column':
        text = expr.table
          ? quoteQualified(expr.table) + '.' + quoteIdent(expr.name)
          : quoteIdent(expr.name);
        break;
      case 'star':
        text = expr.table ? quoteQualified(expr.table) + '.*' : '*';
        break;
      case 'param':
        text = expr.name ? ':' + expr.name : '?';
        break;
      case 'default':
        text = 'DEFAULT';
        break;
      case 'row':
        text = '(' + expr.items.map(function (item) {
          return formatExpression(item);
        }).join(', ') + ')';
        break;
      case 'binary': {
        var prec = BINARY_PRECEDENCE[expr.op] || 4;
        text = formatExpression(expr.left, prec) + ' ' + expr.op + ' ' +
          formatExpression(expr.right, prec + 1);
        if (expr.escape) {
          text += ' ESCAPE ' + formatExpression(expr.escape, prec + 1);
        }
        if (expr.quantifier && expr.right &&
            expr.right.kind === 'subquery') {
          text = formatExpression(expr.left, prec) + ' ' + expr.op + ' ' +
            expr.quantifier + ' (' +
            formatStatement(expr.right.select) + ')';
        }
        break;
      }
      case 'unary':
        if (expr.op === 'NOT') {
          text = 'NOT ' + formatExpression(expr.expr, 3);
        } else {
          text = expr.op + formatExpression(expr.expr, 8);
        }
        break;
      case 'call': {
        var argsText;
        if (expr.star) argsText = '*';
        else {
          argsText = (expr.distinct ? 'DISTINCT ' : '') +
            expr.args.map(function (arg) {
              return formatExpression(arg);
            }).join(', ');
        }
        text = CURRENT_VALUE_WORDS.has(expr.name) && !expr.args.length &&
          !expr.star
          ? expr.name
          : expr.name + '(' + argsText + ')';
        if (expr.filter) {
          text += ' FILTER (WHERE ' + formatExpression(expr.filter) + ')';
        }
        if (expr.window) text += ' OVER ' + formatWindow(expr.window);
        break;
      }
      case 'case': {
        var parts = ['CASE'];
        if (expr.operand) parts.push(formatExpression(expr.operand));
        expr.whens.forEach(function (w) {
          parts.push('WHEN ' + formatExpression(w.when) +
            ' THEN ' + formatExpression(w.then));
        });
        if (expr.else) parts.push('ELSE ' + formatExpression(expr.else));
        parts.push('END');
        text = parts.join(' ');
        break;
      }
      case 'in':
        text = formatExpression(expr.expr, 4) +
          (expr.negated ? ' NOT IN (' : ' IN (') +
          (expr.subquery
            ? formatStatement(expr.subquery)
            : expr.list.map(function (item) {
                return formatExpression(item);
              }).join(', ')) + ')';
        break;
      case 'between':
        text = formatExpression(expr.expr, 4) +
          (expr.negated ? ' NOT BETWEEN ' : ' BETWEEN ') +
          formatExpression(expr.low, 5) + ' AND ' +
          formatExpression(expr.high, 5);
        break;
      case 'isnull':
        text = formatExpression(expr.expr, 4) +
          (expr.negated ? ' IS NOT NULL' : ' IS NULL');
        break;
      case 'subquery':
        text = '(' + formatStatement(expr.select) + ')';
        break;
      case 'exists':
        text = 'EXISTS (' + formatStatement(expr.select) + ')';
        break;
      case 'cast':
        text = 'CAST(' + formatExpression(expr.expr) + ' AS ' +
          expr.dataType + ')';
        break;
      default:
        text = 'NULL';
        break;
    }
    if (expr.collate) text += ' COLLATE ' + quoteIdent(expr.collate);
    if (exprPrecedence(expr) < parent) return '(' + text + ')';
    return text;
  }

  function formatWindow(win) {
    if (win.name && !win.partitionBy.length && !win.orderBy.length &&
        !win.frame) {
      return quoteIdent(win.name);
    }
    var parts = [];
    if (win.name) parts.push(quoteIdent(win.name));
    if (win.partitionBy.length) {
      parts.push('PARTITION BY ' + win.partitionBy.map(function (e) {
        return formatExpression(e);
      }).join(', '));
    }
    if (win.orderBy.length) {
      parts.push('ORDER BY ' + formatOrderBy(win.orderBy));
    }
    if (win.frame) parts.push(formatFrame(win.frame));
    return '(' + parts.join(' ') + ')';
  }

  function formatFrameBound(bound) {
    if (!bound) return '';
    switch (bound.kind) {
      case 'unboundedPreceding': return 'UNBOUNDED PRECEDING';
      case 'unboundedFollowing': return 'UNBOUNDED FOLLOWING';
      case 'currentRow': return 'CURRENT ROW';
      case 'preceding': return formatExpression(bound.expr) + ' PRECEDING';
      case 'following': return formatExpression(bound.expr) + ' FOLLOWING';
      default: return '';
    }
  }

  function formatFrame(frame) {
    var unit = frame.unit;
    if (frame.end && frame.end.kind !== 'currentRow') {
      return unit + ' BETWEEN ' + formatFrameBound(frame.start) +
        ' AND ' + formatFrameBound(frame.end);
    }
    return unit + ' ' + formatFrameBound(frame.start);
  }

  function formatOrderBy(orderBy) {
    return orderBy.map(function (item) {
      var text = formatExpression(item.expr) + (item.desc ? ' DESC' : '');
      if (item.nulls) text += ' NULLS ' + item.nulls.toUpperCase();
      return text;
    }).join(', ');
  }

  function formatSelectColumns(columns) {
    return columns.map(function (col) {
      var text = formatExpression(col.expr);
      if (col.alias) text += ' AS ' + quoteIdent(col.alias);
      return text;
    }).join(', ');
  }

  function formatTableRef(ref) {
    var text;
    if (ref.subquery) {
      text = '(' + formatStatement(ref.subquery) + ')';
    } else {
      text = quoteQualified(ref.table);
      if (ref.args) {
        text += '(' + ref.args.map(function (a) {
          return formatExpression(a);
        }).join(', ') + ')';
      }
    }
    if (ref.alias) text += ' AS ' + quoteIdent(ref.alias);
    if (ref.columnAliases) {
      text += '(' + ref.columnAliases.map(quoteIdent).join(', ') + ')';
    }
    return text;
  }

  function formatFrom(from) {
    if (!from) return '';
    var text = formatTableRef(from);
    var joins = (from.joins || []).slice();
    while (joins.length) {
      var join = joins.shift();
      if (join.extraJoins) {
        joins = join.extraJoins.concat(joins);
      }
      if (join.joinType === 'cross' && !join.on && !join.using &&
          !join.natural) {
        text += ', ' + formatTableRef(join);
        continue;
      }
      var joinWord = {
        inner: 'INNER JOIN', left: 'LEFT JOIN', right: 'RIGHT JOIN',
        full: 'FULL JOIN', cross: 'CROSS JOIN'
      }[join.joinType] || 'JOIN';
      text += ' ' + (join.natural ? 'NATURAL ' : '') + joinWord + ' ' +
        formatTableRef(join);
      if (join.on) text += ' ON ' + formatExpression(join.on);
      if (join.using) {
        text += ' USING (' + join.using.map(quoteIdent).join(', ') + ')';
      }
    }
    return text;
  }

  function formatSelect(stmt) {
    var parts = ['SELECT'];
    if (stmt.distinct) parts.push('DISTINCT');
    parts.push(formatSelectColumns(stmt.columns));
    if (stmt.from) parts.push('FROM ' + formatFrom(stmt.from));
    if (stmt.where) parts.push('WHERE ' + formatExpression(stmt.where));
    if (stmt.groupBy && stmt.groupBy.length) {
      parts.push('GROUP BY ' + stmt.groupBy.map(function (e) {
        return formatExpression(e);
      }).join(', '));
    }
    if (stmt.having) parts.push('HAVING ' + formatExpression(stmt.having));
    if (stmt.qualify) {
      parts.push('QUALIFY ' + formatExpression(stmt.qualify));
    }
    var text = parts.join(' ');
    (stmt.unions || []).forEach(function (u) {
      text += ' ' + u.op.toUpperCase() + ' ' + formatStatement(u.select);
    });
    if (stmt.orderBy && stmt.orderBy.length) {
      text += ' ORDER BY ' + formatOrderBy(stmt.orderBy);
    }
    if (stmt.limit) text += ' LIMIT ' + formatExpression(stmt.limit);
    if (stmt.offset) text += ' OFFSET ' + formatExpression(stmt.offset);
    return text;
  }

  function formatColumnDefinition(col) {
    var parts = [quoteIdent(col.name)];
    if (col.dataType) parts.push(col.dataType);
    if (col.primaryKey) parts.push('PRIMARY KEY');
    if (col.autoIncrement) parts.push('AUTOINCREMENT');
    if (col.notNull) parts.push('NOT NULL');
    if (col.unique) parts.push('UNIQUE');
    if (col.default) {
      parts.push('DEFAULT ' + formatExpression(col.default));
    }
    if (col.references) parts.push(formatReferences(col.references));
    if (col.check) {
      parts.push('CHECK (' + formatExpression(col.check) + ')');
    }
    if (col.collate) parts.push('COLLATE ' + quoteIdent(col.collate));
    if (col.generated) {
      parts.push('GENERATED ALWAYS AS (' +
        formatExpression(col.generated) + ')' +
        (col.generatedStored ? ' STORED' : ' VIRTUAL'));
    }
    return parts.join(' ');
  }

  function formatReferences(ref) {
    var text = 'REFERENCES ' + quoteQualified(ref.table);
    var cols = ref.columns || (ref.column ? [ref.column] : null);
    if (cols) text += '(' + cols.map(quoteIdent).join(', ') + ')';
    var actionText = {
      cascade: 'CASCADE', restrict: 'RESTRICT', setNull: 'SET NULL',
      setDefault: 'SET DEFAULT', noAction: 'NO ACTION'
    };
    if (ref.onDelete) text += ' ON DELETE ' + actionText[ref.onDelete];
    if (ref.onUpdate) text += ' ON UPDATE ' + actionText[ref.onUpdate];
    return text;
  }

  function formatTableConstraint(con) {
    var prefix = con.name ? 'CONSTRAINT ' + quoteIdent(con.name) + ' ' : '';
    switch (con.kind) {
      case 'primaryKey':
        return prefix + 'PRIMARY KEY (' +
          con.columns.map(quoteIdent).join(', ') + ')';
      case 'unique':
        return prefix + 'UNIQUE (' +
          con.columns.map(quoteIdent).join(', ') + ')';
      case 'foreignKey':
        return prefix + 'FOREIGN KEY (' +
          con.columns.map(quoteIdent).join(', ') + ') ' +
          formatReferences(con.references);
      case 'check':
        return prefix + 'CHECK (' + formatExpression(con.check) + ')';
      default:
        return prefix + con.kind.toUpperCase();
    }
  }

  function formatAssignments(set) {
    return set.map(function (item) {
      return quoteIdent(item.column) + ' = ' + formatExpression(item.expr);
    }).join(', ');
  }

  function formatStatement(stmt) {
    if (!stmt) return '';
    switch (stmt.type) {
      case 'select':
        return formatSelect(stmt);
      case 'values':
        return 'VALUES ' + stmt.rows.map(function (row) {
          return '(' + row.map(function (e) {
            return formatExpression(e);
          }).join(', ') + ')';
        }).join(', ');
      case 'with': {
        var ctes = stmt.ctes.map(function (cte) {
          var text = quoteIdent(cte.name);
          if (cte.columns) {
            text += '(' + cte.columns.map(quoteIdent).join(', ') + ')';
          }
          text += ' AS ';
          if (cte.materialized === true) text += 'MATERIALIZED ';
          if (cte.materialized === false) text += 'NOT MATERIALIZED ';
          text += '(' + formatStatement(cte.select) + ')';
          return text;
        }).join(', ');
        return 'WITH ' + (stmt.recursive ? 'RECURSIVE ' : '') + ctes +
          ' ' + formatStatement(stmt.statement);
      }
      case 'insert': {
        var head = stmt.orReplace ? 'REPLACE' : 'INSERT';
        if (stmt.conflict) head += ' OR ' + stmt.conflict.toUpperCase();
        var text = head + ' INTO ' + quoteQualified(stmt.table);
        if (stmt.columns) {
          text += ' (' + stmt.columns.map(quoteIdent).join(', ') + ')';
        }
        if (stmt.select) {
          text += ' ' + formatStatement(stmt.select);
        } else if (stmt.rows.length === 1 && stmt.rows[0].length === 0) {
          text += ' DEFAULT VALUES';
        } else {
          text += ' VALUES ' + stmt.rows.map(function (row) {
            return '(' + row.map(function (e) {
              return formatExpression(e);
            }).join(', ') + ')';
          }).join(', ');
        }
        if (stmt.onConflict) text += ' ' + formatOnConflict(stmt.onConflict);
        if (stmt.returning) {
          text += ' RETURNING ' + formatSelectColumns(stmt.returning);
        }
        return text;
      }
      case 'update': {
        var updateText = 'UPDATE ' +
          (stmt.conflict ? 'OR ' + stmt.conflict.toUpperCase() + ' ' : '') +
          quoteQualified(stmt.table) +
          (stmt.alias ? ' AS ' + quoteIdent(stmt.alias) : '') +
          ' SET ' + formatAssignments(stmt.set);
        if (stmt.from) updateText += ' FROM ' + formatFrom(stmt.from);
        if (stmt.where) {
          updateText += ' WHERE ' + formatExpression(stmt.where);
        }
        if (stmt.orderBy && stmt.orderBy.length) {
          updateText += ' ORDER BY ' + formatOrderBy(stmt.orderBy);
        }
        if (stmt.limit) {
          updateText += ' LIMIT ' + formatExpression(stmt.limit);
        }
        if (stmt.returning) {
          updateText += ' RETURNING ' + formatSelectColumns(stmt.returning);
        }
        return updateText;
      }
      case 'delete': {
        var deleteText = 'DELETE FROM ' + quoteQualified(stmt.table) +
          (stmt.alias ? ' AS ' + quoteIdent(stmt.alias) : '');
        if (stmt.where) {
          deleteText += ' WHERE ' + formatExpression(stmt.where);
        }
        if (stmt.returning) {
          deleteText += ' RETURNING ' + formatSelectColumns(stmt.returning);
        }
        return deleteText;
      }
      case 'createTable': {
        var createText = 'CREATE ' + (stmt.temporary ? 'TEMP ' : '') +
          'TABLE ' + (stmt.ifNotExists ? 'IF NOT EXISTS ' : '') +
          quoteQualified(stmt.name);
        if (stmt.asSelect && !stmt.columns.length) {
          return createText + ' AS ' + formatStatement(stmt.asSelect);
        }
        var defs = stmt.columns.map(formatColumnDefinition)
          .concat(stmt.constraints.map(formatTableConstraint));
        createText += ' (' + defs.join(', ') + ')';
        if (stmt.options && stmt.options.withoutRowid) {
          createText += ' WITHOUT ROWID';
        }
        if (stmt.options && stmt.options.strict) createText += ' STRICT';
        return createText;
      }
      case 'dropTable':
        return 'DROP TABLE ' + (stmt.ifExists ? 'IF EXISTS ' : '') +
          (stmt.names || [stmt.name]).map(quoteQualified).join(', ') +
          (stmt.cascade ? ' CASCADE' : '');
      case 'createIndex':
        return 'CREATE ' + (stmt.unique ? 'UNIQUE ' : '') + 'INDEX ' +
          (stmt.ifNotExists ? 'IF NOT EXISTS ' : '') +
          (stmt.name ? quoteQualified(stmt.name) + ' ' : '') +
          'ON ' + quoteQualified(stmt.table) + ' (' +
          stmt.columns.map(function (col) {
            var t = col.expr ? formatExpression(col.expr)
              : quoteIdent(col.name);
            if (col.desc) t += ' DESC';
            return t;
          }).join(', ') + ')' +
          (stmt.where ? ' WHERE ' + formatExpression(stmt.where) : '');
      case 'dropIndex':
        return 'DROP INDEX ' + (stmt.ifExists ? 'IF EXISTS ' : '') +
          quoteQualified(stmt.name);
      case 'createView':
        return 'CREATE ' + (stmt.temporary ? 'TEMP ' : '') + 'VIEW ' +
          (stmt.ifNotExists ? 'IF NOT EXISTS ' : '') +
          quoteQualified(stmt.name) + ' AS ' +
          formatStatement(stmt.select);
      case 'dropView':
        return 'DROP VIEW ' + (stmt.ifExists ? 'IF EXISTS ' : '') +
          (stmt.names || [stmt.name]).map(quoteQualified).join(', ');
      case 'alterTable': {
        var alterHead = 'ALTER TABLE ' + quoteQualified(stmt.name) + ' ';
        switch (stmt.action) {
          case 'addColumn':
            return alterHead + 'ADD COLUMN ' +
              formatColumnDefinition(stmt.column);
          case 'renameTo':
            return alterHead + 'RENAME TO ' + quoteIdent(stmt.newName);
          case 'renameColumn':
            return alterHead + 'RENAME COLUMN ' + quoteIdent(stmt.column) +
              ' TO ' + quoteIdent(stmt.newName);
          case 'dropColumn':
            return alterHead + 'DROP COLUMN ' + quoteIdent(stmt.column);
          case 'addConstraint':
            return alterHead + 'ADD ' +
              formatTableConstraint(stmt.constraint);
          default:
            return alterHead + stmt.action;
        }
      }
      case 'begin':
        return 'BEGIN' + (stmt.mode
          ? ' ' + stmt.mode.toUpperCase() + ' TRANSACTION' : '');
      case 'commit':
        return 'COMMIT';
      case 'rollback':
        return 'ROLLBACK' + (stmt.savepoint
          ? ' TO SAVEPOINT ' + quoteIdent(stmt.savepoint) : '');
      case 'savepoint':
        return 'SAVEPOINT ' + quoteIdent(stmt.name);
      case 'releaseSavepoint':
        return 'RELEASE SAVEPOINT ' + quoteIdent(stmt.name);
      case 'explain':
        return 'EXPLAIN ' + (stmt.queryPlan ? 'QUERY PLAN ' : '') +
          formatStatement(stmt.statement);
      case 'pragma':
        return 'PRAGMA ' + quoteQualified(stmt.name) +
          (stmt.value ? ' = ' + formatExpression(stmt.value) : '');
      case 'createTrigger': {
        var timingText = {
          before: 'BEFORE', after: 'AFTER', insteadOf: 'INSTEAD OF'
        }[stmt.timing] || 'AFTER';
        var triggerText = 'CREATE TRIGGER ' +
          (stmt.ifNotExists ? 'IF NOT EXISTS ' : '') +
          quoteQualified(stmt.name) + ' ' + timingText + ' ' +
          stmt.event.toUpperCase() +
          (stmt.updateColumns
            ? ' OF ' + stmt.updateColumns.map(quoteIdent).join(', ')
            : '') +
          ' ON ' + quoteQualified(stmt.table) +
          (stmt.forEachRow ? ' FOR EACH ROW' : '') +
          (stmt.when ? ' WHEN ' + formatExpression(stmt.when) : '') +
          ' BEGIN ' + stmt.body.map(function (s) {
            return formatStatement(s) + ';';
          }).join(' ') + ' END';
        return triggerText;
      }
      case 'dropTrigger':
        return 'DROP TRIGGER ' + (stmt.ifExists ? 'IF EXISTS ' : '') +
          quoteQualified(stmt.name);
      case 'truncate':
        return 'TRUNCATE TABLE ' +
          (stmt.tables || [stmt.table]).map(quoteQualified).join(', ');
      case 'grant':
      case 'revoke':
        return stmt.type.toUpperCase() + ' ' +
          stmt.privileges.join(', ') + ' ON ' +
          quoteQualified(stmt.object) +
          (stmt.type === 'grant' ? ' TO ' : ' FROM ') +
          stmt.grantees.join(', ');
      default:
        return stmt.type.toUpperCase();
    }
  }

  function formatOnConflict(onConflict) {
    if (!onConflict.target && onConflict.action === 'update') {
      return 'ON DUPLICATE KEY UPDATE ' +
        formatAssignments(onConflict.set);
    }
    var text = 'ON CONFLICT';
    if (onConflict.target) {
      text += ' (' + onConflict.target.map(function (item) {
        return item.expr ? formatExpression(item.expr)
          : quoteIdent(item.name) + (item.desc ? ' DESC' : '');
      }).join(', ') + ')';
    }
    if (onConflict.where) {
      text += ' WHERE ' + formatExpression(onConflict.where);
    }
    if (onConflict.action === 'nothing') return text + ' DO NOTHING';
    text += ' DO UPDATE SET ' + formatAssignments(onConflict.set);
    if (onConflict.updateWhere) {
      text += ' WHERE ' + formatExpression(onConflict.updateWhere);
    }
    return text;
  }

  /* ============================================================
   * AST 走訪、收集與語意檢查（validate 回傳警告清單，不丟例外）
   * ============================================================ */

  function walkExpression(expr, visitor) {
    if (!expr || typeof expr !== 'object') return;
    if (visitor.expr) visitor.expr(expr);
    switch (expr.kind) {
      case 'binary':
        walkExpression(expr.left, visitor);
        walkExpression(expr.right, visitor);
        if (expr.escape) walkExpression(expr.escape, visitor);
        break;
      case 'unary':
      case 'cast':
      case 'isnull':
        walkExpression(expr.expr, visitor);
        break;
      case 'call':
        expr.args.forEach(function (arg) {
          walkExpression(arg, visitor);
        });
        if (expr.filter) walkExpression(expr.filter, visitor);
        if (expr.window) {
          expr.window.partitionBy.forEach(function (e) {
            walkExpression(e, visitor);
          });
          expr.window.orderBy.forEach(function (item) {
            walkExpression(item.expr, visitor);
          });
        }
        break;
      case 'case':
        if (expr.operand) walkExpression(expr.operand, visitor);
        expr.whens.forEach(function (w) {
          walkExpression(w.when, visitor);
          walkExpression(w.then, visitor);
        });
        if (expr.else) walkExpression(expr.else, visitor);
        break;
      case 'in':
        walkExpression(expr.expr, visitor);
        if (expr.list) {
          expr.list.forEach(function (item) {
            walkExpression(item, visitor);
          });
        }
        if (expr.subquery) walkStatement(expr.subquery, visitor);
        break;
      case 'between':
        walkExpression(expr.expr, visitor);
        walkExpression(expr.low, visitor);
        walkExpression(expr.high, visitor);
        break;
      case 'subquery':
      case 'exists':
        walkStatement(expr.select, visitor);
        break;
      case 'row':
        expr.items.forEach(function (item) {
          walkExpression(item, visitor);
        });
        break;
      default:
        break;
    }
  }

  function walkFrom(from, visitor) {
    if (!from) return;
    if (from.subquery) walkStatement(from.subquery, visitor);
    if (from.args) {
      from.args.forEach(function (arg) {
        walkExpression(arg, visitor);
      });
    }
    (from.joins || []).forEach(function (join) {
      if (join.subquery) walkStatement(join.subquery, visitor);
      if (join.args) {
        join.args.forEach(function (arg) {
          walkExpression(arg, visitor);
        });
      }
      if (join.on) walkExpression(join.on, visitor);
      (join.extraJoins || []).forEach(function (extra) {
        if (extra.on) walkExpression(extra.on, visitor);
        if (extra.subquery) walkStatement(extra.subquery, visitor);
      });
    });
  }

  function walkStatement(stmt, visitor) {
    if (!stmt || typeof stmt !== 'object') return;
    if (visitor.stmt) visitor.stmt(stmt);
    switch (stmt.type) {
      case 'select':
        stmt.columns.forEach(function (col) {
          walkExpression(col.expr, visitor);
        });
        walkFrom(stmt.from, visitor);
        if (stmt.where) walkExpression(stmt.where, visitor);
        (stmt.groupBy || []).forEach(function (e) {
          walkExpression(e, visitor);
        });
        if (stmt.having) walkExpression(stmt.having, visitor);
        if (stmt.qualify) walkExpression(stmt.qualify, visitor);
        (stmt.orderBy || []).forEach(function (item) {
          walkExpression(item.expr, visitor);
        });
        if (stmt.limit) walkExpression(stmt.limit, visitor);
        if (stmt.offset) walkExpression(stmt.offset, visitor);
        (stmt.unions || []).forEach(function (u) {
          walkStatement(u.select, visitor);
        });
        break;
      case 'values':
        stmt.rows.forEach(function (row) {
          row.forEach(function (e) { walkExpression(e, visitor); });
        });
        break;
      case 'with':
        stmt.ctes.forEach(function (cte) {
          walkStatement(cte.select, visitor);
        });
        walkStatement(stmt.statement, visitor);
        break;
      case 'insert':
        stmt.rows.forEach(function (row) {
          row.forEach(function (e) { walkExpression(e, visitor); });
        });
        if (stmt.select) walkStatement(stmt.select, visitor);
        if (stmt.onConflict && stmt.onConflict.set) {
          stmt.onConflict.set.forEach(function (item) {
            walkExpression(item.expr, visitor);
          });
        }
        (stmt.returning || []).forEach(function (col) {
          walkExpression(col.expr, visitor);
        });
        break;
      case 'update':
        stmt.set.forEach(function (item) {
          walkExpression(item.expr, visitor);
        });
        walkFrom(stmt.from, visitor);
        if (stmt.where) walkExpression(stmt.where, visitor);
        (stmt.orderBy || []).forEach(function (item) {
          walkExpression(item.expr, visitor);
        });
        if (stmt.limit) walkExpression(stmt.limit, visitor);
        break;
      case 'delete':
        walkFrom(stmt.using, visitor);
        if (stmt.where) walkExpression(stmt.where, visitor);
        break;
      case 'createTable':
        stmt.columns.forEach(function (col) {
          if (col.default) walkExpression(col.default, visitor);
          if (col.check) walkExpression(col.check, visitor);
          if (col.generated) walkExpression(col.generated, visitor);
        });
        stmt.constraints.forEach(function (con) {
          if (con.check) walkExpression(con.check, visitor);
        });
        if (stmt.asSelect) walkStatement(stmt.asSelect, visitor);
        break;
      case 'createView':
        walkStatement(stmt.select, visitor);
        break;
      case 'createTrigger':
        if (stmt.when) walkExpression(stmt.when, visitor);
        stmt.body.forEach(function (s) { walkStatement(s, visitor); });
        break;
      case 'explain':
        walkStatement(stmt.statement, visitor);
        break;
      default:
        break;
    }
  }

  function collectTables(stmt) {
    var tables = [];
    var seen = new Set();
    function add(name) {
      if (name && !seen.has(name)) {
        seen.add(name);
        tables.push(name);
      }
    }
    function fromTables(from) {
      if (!from) return;
      add(from.table);
      (from.joins || []).forEach(function (join) {
        add(join.table);
        (join.extraJoins || []).forEach(function (extra) {
          add(extra.table);
        });
      });
    }
    walkStatement(stmt, {
      stmt: function (node) {
        if (node.type === 'select') fromTables(node.from);
        if (node.type === 'update') fromTables(node.from);
        if (node.type === 'delete') fromTables(node.using);
        if (node.table) add(node.table);
        if (node.type === 'createIndex') add(node.table);
      }
    });
    return tables;
  }

  function collectColumns(stmt) {
    var columns = [];
    walkStatement(stmt, {
      expr: function (expr) {
        if (expr.kind === 'column') {
          columns.push({ table: expr.table, name: expr.name });
        }
      }
    });
    return columns;
  }

  function collectParams(stmt) {
    var max = 0;
    var named = [];
    walkStatement(stmt, {
      expr: function (expr) {
        if (expr.kind === 'param') {
          if (expr.index > max) max = expr.index;
          if (expr.name && named.indexOf(expr.name) < 0) {
            named.push(expr.name);
          }
        }
      }
    });
    return { count: max, named: named };
  }

  function containsAggregate(expr) {
    var found = false;
    walkExpression(expr, {
      expr: function (node) {
        if (node.kind === 'call' && AGGREGATE_FUNCTIONS.has(node.name) &&
            !node.window) {
          found = true;
        }
      }
    });
    return found;
  }

  function validateStatement(stmt) {
    var issues = [];
    function warn(message) {
      issues.push({ level: 'warning', message: message });
    }
    function error(message) {
      issues.push({ level: 'error', message: message });
    }

    walkStatement(stmt, {
      expr: function (expr) {
        if (expr.kind === 'call') {
          var arity = FUNCTION_ARITY[expr.name];
          if (arity && !expr.star) {
            if (expr.args.length < arity[0]) {
              error('函數 ' + expr.name + ' 至少需要 ' + arity[0] +
                ' 個參數，但只給了 ' + expr.args.length + ' 個');
            }
            if (expr.args.length > arity[1]) {
              error('函數 ' + expr.name + ' 最多接受 ' + arity[1] +
                ' 個參數，但給了 ' + expr.args.length + ' 個');
            }
          }
          if (expr.star && expr.name !== 'COUNT') {
            warn('函數 ' + expr.name + '(*) 不常見，通常只有 COUNT(*) ' +
              '使用星號參數');
          }
          if (WINDOW_FUNCTIONS.has(expr.name) && !expr.window) {
            warn('視窗函數 ' + expr.name + ' 缺少 OVER 子句');
          }
        }
        if (expr.kind === 'in' && expr.list && expr.list.length === 0) {
          error('IN 清單不可為空');
        }
        if (expr.kind === 'case' && expr.whens.length === 0) {
          error('CASE 運算式至少需要一個 WHEN 分支');
        }
      },
      stmt: function (node) {
        if (node.type === 'select') validateSelect(node, warn, error);
        if (node.type === 'insert') validateInsert(node, warn, error);
        if (node.type === 'createTable') {
          validateCreateTable(node, warn, error);
        }
        if (node.type === 'update' && !node.where) {
          warn('UPDATE 沒有 WHERE 子句，將更新資料表「' + node.table +
            '」的全部列');
        }
        if (node.type === 'delete' && !node.where) {
          warn('DELETE 沒有 WHERE 子句，將刪除資料表「' + node.table +
            '」的全部列');
        }
        if (node.type === 'with') {
          var seenCte = new Set();
          node.ctes.forEach(function (cte) {
            if (seenCte.has(cte.name)) {
              error('CTE 名稱「' + cte.name + '」重複定義');
            }
            seenCte.add(cte.name);
          });
        }
      }
    });
    return issues;
  }

  function validateSelect(node, warn, error) {
    var aliases = new Set();
    node.columns.forEach(function (col) {
      if (col.alias) {
        if (aliases.has(col.alias)) {
          warn('SELECT 別名「' + col.alias + '」重複，後者可能遮蔽前者');
        }
        aliases.add(col.alias);
      }
    });
    if (node.where && containsAggregate(node.where)) {
      error('WHERE 子句不可使用聚合函數，請改用 HAVING');
    }
    if (node.from) {
      (node.from.joins || []).forEach(function (join) {
        if ((join.joinType === 'inner' || join.joinType === 'left' ||
             join.joinType === 'right' || join.joinType === 'full') &&
            !join.on && !join.using && !join.natural) {
          warn(join.joinType.toUpperCase() + ' JOIN 資料表「' +
            (join.table || '(子查詢)') +
            '」缺少 ON 條件，結果為笛卡兒積');
        }
      });
    }
    (node.orderBy || []).forEach(function (item) {
      if (item.expr.kind === 'literal' &&
          typeof item.expr.value === 'number') {
        var ordinal = item.expr.value;
        if (!Number.isInteger(ordinal) || ordinal < 1 ||
            ordinal > node.columns.length) {
          error('ORDER BY 序號 ' + ordinal + ' 超出 SELECT 欄位範圍（共 ' +
            node.columns.length + ' 欄）');
        }
      }
    });
    (node.groupBy || []).forEach(function (expr) {
      if (expr.kind === 'literal' && typeof expr.value === 'number') {
        if (!Number.isInteger(expr.value) || expr.value < 1 ||
            expr.value > node.columns.length) {
          error('GROUP BY 序號 ' + expr.value +
            ' 超出 SELECT 欄位範圍（共 ' + node.columns.length + ' 欄）');
        }
      }
    });
    if (node.limit && node.limit.kind === 'literal' &&
        typeof node.limit.value === 'number') {
      if (!Number.isInteger(node.limit.value)) {
        error('LIMIT 必須是整數，但給了 ' + node.limit.value);
      }
    }
    if (node.offset && node.offset.kind === 'literal' &&
        typeof node.offset.value === 'number' &&
        node.offset.value < 0) {
      error('OFFSET 不可為負數');
    }
    (node.unions || []).forEach(function (u) {
      if (u.select.type === 'select' &&
          !node.columns.some(function (c) {
            return c.expr.kind === 'star';
          }) &&
          !u.select.columns.some(function (c) {
            return c.expr.kind === 'star';
          }) &&
          u.select.columns.length !== node.columns.length) {
        error(u.op.toUpperCase() + ' 兩側欄位數不一致：左側 ' +
          node.columns.length + ' 欄，右側 ' +
          u.select.columns.length + ' 欄');
      }
    });
    if (node.having && (!node.groupBy || node.groupBy.length === 0) &&
        !containsAggregate(node.having)) {
      warn('HAVING 未搭配 GROUP BY 且未使用聚合函數，' +
        '效果等同 WHERE，建議確認意圖');
    }
  }

  function validateInsert(node, warn, error) {
    if (node.columns) {
      var seen = new Set();
      node.columns.forEach(function (col) {
        if (seen.has(col)) error('INSERT 欄位「' + col + '」重複出現');
        seen.add(col);
      });
      node.rows.forEach(function (row, idx) {
        if (row.length !== node.columns.length) {
          error('INSERT 第 ' + (idx + 1) + ' 列有 ' + row.length +
            ' 個值，但欄位清單有 ' + node.columns.length + ' 欄');
        }
      });
    } else if (node.rows.length > 1) {
      var width = node.rows[0].length;
      node.rows.forEach(function (row, idx) {
        if (row.length !== width) {
          error('INSERT 第 ' + (idx + 1) + ' 列有 ' + row.length +
            ' 個值，與第一列的 ' + width + ' 個不一致');
        }
      });
    }
    if (node.select && node.columns &&
        node.select.type === 'select' &&
        node.select.columns.length !== node.columns.length &&
        !node.select.columns.some(function (c) {
          return c.expr.kind === 'star';
        })) {
      error('INSERT 欄位清單有 ' + node.columns.length +
        ' 欄，但 SELECT 回傳 ' + node.select.columns.length + ' 欄');
    }
  }

  function validateCreateTable(node, warn, error) {
    var seen = new Set();
    var primaryKeys = 0;
    node.columns.forEach(function (col) {
      if (seen.has(col.name)) {
        error('CREATE TABLE「' + node.name + '」欄位「' + col.name +
          '」重複定義');
      }
      seen.add(col.name);
      if (col.primaryKey) primaryKeys++;
      if (col.autoIncrement && col.dataType &&
          !/INT|SERIAL/.test(col.dataType)) {
        warn('欄位「' + col.name + '」為 AUTOINCREMENT 但型別是 ' +
          col.dataType + '，通常應使用整數型別');
      }
      if (col.references && col.references.table === node.name &&
          !col.references.column) {
        warn('欄位「' + col.name + '」參照自身資料表但未指定參照欄位');
      }
    });
    node.constraints.forEach(function (con) {
      if (con.kind === 'primaryKey') primaryKeys++;
      (con.columns || []).forEach(function (colName) {
        if (node.columns.length && !seen.has(colName) &&
            !/\(/.test(colName)) {
          warn('約束參照了未定義的欄位「' + colName + '」');
        }
      });
    });
    if (primaryKeys > 1) {
      error('CREATE TABLE「' + node.name +
        '」定義了多個 PRIMARY KEY，一張表只能有一個');
    }
    if (node.columns.length === 0 && !node.asSelect) {
      error('CREATE TABLE「' + node.name + '」沒有任何欄位');
    }
  }

  function deepClone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      return value.map(function (item) { return deepClone(item); });
    }
    var copy = {};
    Object.keys(value).forEach(function (key) {
      copy[key] = deepClone(value[key]);
    });
    return copy;
  }

  function deepEqual(a, b) {
    if (a === b) return true;
    if (a === null || b === null) return false;
    if (typeof a !== typeof b) return false;
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b)) return false;
      if (a.length !== b.length) return false;
      for (var i = 0; i < a.length; i++) {
        if (!deepEqual(a[i], b[i])) return false;
      }
      return true;
    }
    if (typeof a === 'object') {
      var keysA = Object.keys(a);
      var keysB = Object.keys(b);
      if (keysA.length !== keysB.length) return false;
      for (var j = 0; j < keysA.length; j++) {
        if (!Object.prototype.hasOwnProperty.call(b, keysA[j])) return false;
        if (!deepEqual(a[keysA[j]], b[keysA[j]])) return false;
      }
      return true;
    }
    return false;
  }

  /* ============================================================
   * 公開 API
   * ============================================================ */

  function prepareParser(sql, what) {
    if (typeof sql !== 'string') {
      var typeErr = new Error('SQL ' + (what || '輸入') +
        '必須是字串，但收到 ' + typeof sql);
      typeErr.line = 1;
      typeErr.col = 1;
      throw typeErr;
    }
    var result = tokenize(sql);
    if (result.errors && result.errors.length) {
      var first = result.errors[0];
      var err = makeSyntaxError(
        first.message || '詞法分析失敗',
        { line: first.line, col: first.col, pos: first.pos }
      );
      err.lexerErrors = result.errors;
      throw err;
    }
    var tokens = result.tokens.slice();
    var last = tokens[tokens.length - 1];
    if (!last || last.type !== 'eof') {
      tokens.push({
        type: 'eof',
        value: '',
        line: last ? last.line : 1,
        col: last ? last.col : 1,
        pos: sql.length
      });
    }
    return new Parser(tokens);
  }

  function parse(sql) {
    var parser = prepareParser(sql);
    parser.skipSemicolons();
    if (parser.atEof()) {
      parser.error('SQL 輸入為空，預期一個陳述式');
    }
    var stmt = parser.parseStatement();
    parser.skipSemicolons();
    if (!parser.atEof()) {
      parser.error('陳述式之後有多餘的內容：' +
        describeToken(parser.current()) +
        '（多個陳述式請使用 parseAll）');
    }
    return stmt;
  }

  function parseAll(sql) {
    var parser = prepareParser(sql);
    var statements = [];
    parser.skipSemicolons();
    while (!parser.atEof()) {
      statements.push(parser.parseStatement());
      if (!parser.atEof() && !parser.isValue(';')) {
        parser.error('陳述式之間預期「;」分隔，但遇到 ' +
          describeToken(parser.current()));
      }
      parser.skipSemicolons();
    }
    return statements;
  }

  function parseExpressionPublic(sql) {
    var parser = prepareParser(sql, '運算式');
    parser.skipSemicolons();
    if (parser.atEof()) {
      parser.error('運算式輸入為空');
    }
    var expr = parser.parseExpression();
    parser.skipSemicolons();
    if (!parser.atEof()) {
      parser.error('運算式之後有多餘的內容：' +
        describeToken(parser.current()));
    }
    return expr;
  }

  KOS.data.sqlParser = {
    parse: parse,
    parseAll: parseAll,
    parseExpression: parseExpressionPublic,
    format: formatStatement,
    toSQL: formatStatement,
    formatExpression: function (expr) {
      return formatExpression(expr);
    },
    walk: walkStatement,
    walkExpression: walkExpression,
    collectTables: collectTables,
    collectColumns: collectColumns,
    collectParams: collectParams,
    validate: validateStatement,
    clone: deepClone,
    equals: deepEqual,
    tokenizeFallback: fallbackTokenize,
    keywords: Array.from(KEYWORDS).sort()
  };
})();
