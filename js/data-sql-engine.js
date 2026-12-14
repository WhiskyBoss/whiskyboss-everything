/*
 * WhiskyBoss Everything — SQL 資料庫引擎 (site #1002, data 模組)
 * ------------------------------------------------------------------
 * 完整關聯式資料庫引擎：型別欄位、主鍵/唯一/非空/檢查/外鍵約束、
 * 索引（雜湊 + 排序結構）與查詢規劃器、JOIN、GROUP BY 彙總、
 * 子查詢（含相關子查詢）、CTE（含遞迴）、VIEW、交易、ALTER TABLE。
 *
 * 相依（執行期存取，載入順序在前）：
 *   KOS.data.sqlParser.parse(sql) / parseAll(sql)  — AST 契約見下方
 *   KOS.data.sqlFunctions { scalar:{NAME:fn}, aggregate:{NAME:{init,step,finalize}} }
 * 若 sqlFunctions 缺席，本檔內建 fallback 函數庫，引擎仍可獨立運作。
 *
 * 語意決策（文件化）：
 *   - 除以零 / 取餘數除以零  -> NULL（SQLite 風格），不拋錯。
 *   - NULL 三值邏輯：比較含 NULL 得 NULL；WHERE 只保留真值。
 *   - 布林以 1/0 儲存與運算；TRUE=1、FALSE=0。
 *   - 數字與「格式正確的數字字串」比較時以數字比較（'10' > 2 為真）；
 *     數字與非數字字串比較時數字較小（SQLite 型別排序）。
 *   - 算術運算子對字串取開頭數字前綴（SQLite 風格，'12a'+1=13、'a'+1=1）；
 *     但 INSERT/UPDATE 寫入型別欄位時嚴格檢查，型別不符拋 zh-TW 錯誤。
 *   - 整數除法向零截斷（7/2=3、-7/2=-3）。
 *   - LIKE 不分 ASCII 大小寫，% 與 _ 為萬用字元；GLOB 分大小寫，* ? [..]。
 *   - 單一敘述具原子性（多列 INSERT/UPDATE/DELETE 全成功或全失敗，
 *     OR IGNORE / OR REPLACE 除外）；exec 多敘述逐句執行，
 *     中途失敗時先前敘述保留（除非在明確交易中，ROLLBACK 可還原，含 DDL）。
 *   - SELECT 結果 affected = 回傳列數；DDL/DML columns=[] rows=[]。
 *   - 錯誤一律 throw Error，訊息為 zh-TW。
 */
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.data = KOS.data || {};

  var VERSION = '1.0.0';
  var FORMAT_TAG = 'kavalan-sql';
  var MAX_RECURSIVE_CTE_ROWS = 100000;
  var MAX_RECURSIVE_CTE_ITERS = 1000;
  var MAX_EXPR_DEPTH = 500;

  /* ================================================================
   * 錯誤與基礎工具
   * ================================================================ */

  function sqlError(message, code) {
    var err = new Error(message);
    err.name = 'SqlError';
    err.code = code || 'SQL_ERROR';
    err.isSqlError = true;
    return err;
  }

  function errUnknownTable(name) {
    return sqlError('找不到資料表：' + name, 'UNKNOWN_TABLE');
  }

  function errUnknownColumn(name) {
    return sqlError('找不到欄位：' + name, 'UNKNOWN_COLUMN');
  }

  function errAmbiguousColumn(name) {
    return sqlError('欄位名稱不明確（多個資料表都有此欄位）：' + name, 'AMBIGUOUS_COLUMN');
  }

  function errConstraint(message) {
    return sqlError('約束違反：' + message, 'CONSTRAINT');
  }

  function errType(message) {
    return sqlError('型別錯誤：' + message, 'TYPE_ERROR');
  }

  function errSyntax(message) {
    return sqlError('語法錯誤：' + message, 'SYNTAX');
  }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
  }

  function lower(s) {
    return String(s === null || s === undefined ? '' : s).toLowerCase();
  }

  function upper(s) {
    return String(s === null || s === undefined ? '' : s).toUpperCase();
  }

  function trim(s) {
    return String(s === null || s === undefined ? '' : s).replace(/^\s+|\s+$/g, '');
  }

  function cloneJSON(value) {
    if (value === undefined) return undefined;
    return JSON.parse(JSON.stringify(value));
  }

  function deepClone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (value instanceof Date) return new Date(value.getTime());
    if (Array.isArray(value)) {
      var arr = new Array(value.length);
      for (var i = 0; i < value.length; i++) arr[i] = deepClone(value[i]);
      return arr;
    }
    var out = {};
    for (var k in value) {
      if (hasOwn(value, k)) out[k] = deepClone(value[k]);
    }
    return out;
  }

  function repeatStr(s, n) {
    var out = '';
    for (var i = 0; i < n; i++) out += s;
    return out;
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function pad4(n) {
    var s = String(n);
    while (s.length < 4) s = '0' + s;
    return s;
  }

  /* ================================================================
   * 值語意：真值、數字轉換、比較、鍵編碼
   * ================================================================ */

  var NUMERIC_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
  var NUMERIC_PREFIX_RE = /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?/;

  function isNumericString(s) {
    return typeof s === 'string' && NUMERIC_RE.test(trim(s));
  }

  // 算術用：SQLite 風格取數字前綴，非數字字串為 0；布林 1/0；NULL 傳回 null。
  function toNumberLoose(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (v instanceof Date) return v.getTime();
    if (typeof v === 'string') {
      var m = NUMERIC_PREFIX_RE.exec(v);
      if (!m) return 0;
      var n = parseFloat(m[0]);
      return isNaN(n) ? 0 : n;
    }
    return 0;
  }

  // 嚴格數字轉換：無法完整解析傳回 null（呼叫端決定是否拋錯）。
  function toNumberStrict(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'number') return isNaN(v) ? null : v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'string') {
      var t = trim(v);
      if (!NUMERIC_RE.test(t)) return null;
      var n = Number(t);
      return isNaN(n) ? null : n;
    }
    return null;
  }

  function isTruthy(v) {
    if (v === null || v === undefined) return false;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0 && !isNaN(v);
    if (typeof v === 'string') {
      var n = toNumberLoose(v);
      return n !== 0;
    }
    return !!v;
  }

  // 三值邏輯真值：true / false / null(未知)
  function triState(v) {
    if (v === null || v === undefined) return null;
    return isTruthy(v);
  }

  function typeRank(v) {
    if (v === null || v === undefined) return 0;
    if (typeof v === 'number' || typeof v === 'boolean') return 1;
    return 2; // 文字（含日期字串）
  }

  function valueToText(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'string') return v;
    if (typeof v === 'boolean') return v ? '1' : '0';
    if (typeof v === 'number') return formatNumber(v);
    if (v instanceof Date) return formatDateTime(v);
    return String(v);
  }

  function formatNumber(n) {
    if (typeof n !== 'number') return String(n);
    if (isNaN(n)) return 'NaN';
    if (!isFinite(n)) return n > 0 ? 'Infinity' : '-Infinity';
    if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
    var s = String(n);
    return s;
  }

  function formatDate(d) {
    return pad4(d.getFullYear()) + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function formatTime(d) {
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  function formatDateTime(d) {
    return formatDate(d) + ' ' + formatTime(d);
  }

  /*
   * 值比較（排序與比較運算共用）：
   * NULL 最小；數字（含布林、格式正確的數字字串）以數字比較；
   * 數字 < 非數字文字；文字以二進位（code unit）比較，
   * collate='NOCASE' 時不分大小寫、'RTRIM' 時忽略尾端空白。
   * 傳回 -1 / 0 / 1。注意：比較運算子在任一邊 NULL 時另外處理為 NULL。
   */
  function compareValues(a, b, collate) {
    var aNull = a === null || a === undefined;
    var bNull = b === null || b === undefined;
    if (aNull && bNull) return 0;
    if (aNull) return -1;
    if (bNull) return 1;
    var aNum = null;
    var bNum = null;
    if (typeof a === 'number' || typeof a === 'boolean') aNum = toNumberLoose(a);
    else if (isNumericString(a)) aNum = Number(trim(a));
    if (typeof b === 'number' || typeof b === 'boolean') bNum = toNumberLoose(b);
    else if (isNumericString(b)) bNum = Number(trim(b));
    if (aNum !== null && bNum !== null) {
      if (aNum < bNum) return -1;
      if (aNum > bNum) return 1;
      return 0;
    }
    if (aNum !== null) return -1; // 數字 < 文字
    if (bNum !== null) return 1;
    var as = valueToText(a);
    var bs = valueToText(b);
    if (collate === 'NOCASE') {
      as = lower(as);
      bs = lower(bs);
    } else if (collate === 'RTRIM') {
      as = as.replace(/\s+$/, '');
      bs = bs.replace(/\s+$/, '');
    }
    if (as < bs) return -1;
    if (as > bs) return 1;
    return 0;
  }

  function valuesEqual(a, b, collate) {
    if (a === null || a === undefined || b === null || b === undefined) return false;
    return compareValues(a, b, collate) === 0;
  }

  /*
   * 鍵編碼：供 DISTINCT / GROUP BY / 雜湊連接 / 唯一性 / 索引雜湊使用。
   * 與 compareValues 的相等語意一致：1、1.0、'1'、TRUE 同鍵；NULL 自成一鍵
   * （DISTINCT/GROUP BY 中 NULL 彼此相等；唯一約束另外排除 NULL）。
   */
  function encodeKeyPart(v) {
    if (v === null || v === undefined) return 'N';
    if (typeof v === 'boolean') return 'D' + (v ? '1' : '0');
    if (typeof v === 'number') return 'D' + (v === 0 ? '0' : String(v));
    if (typeof v === 'string' && isNumericString(v)) {
      var n = Number(trim(v));
      return 'D' + (n === 0 ? '0' : String(n));
    }
    var s = valueToText(v);
    return 'S' + s.length + ':' + s;
  }

  function encodeKey(values) {
    var parts = new Array(values.length);
    for (var i = 0; i < values.length; i++) parts[i] = encodeKeyPart(values[i]);
    return parts.join('\u0001');
  }

  function hasNull(values) {
    for (var i = 0; i < values.length; i++) {
      if (values[i] === null || values[i] === undefined) return true;
    }
    return false;
  }

  /* ================================================================
   * 資料型別：正規化、親和性、寫入強制轉換、CAST
   * ================================================================ */

  var DATA_TYPES = ['INTEGER', 'REAL', 'TEXT', 'BOOLEAN', 'DATE'];

  function normalizeDataType(raw) {
    if (!raw) return 'TEXT';
    var t = upper(trim(String(raw)));
    // 去掉長度/精度括號，如 VARCHAR(255)、DECIMAL(10,2)
    var paren = t.indexOf('(');
    if (paren >= 0) t = trim(t.slice(0, paren));
    switch (t) {
      case 'INTEGER': case 'INT': case 'BIGINT': case 'SMALLINT':
      case 'TINYINT': case 'MEDIUMINT': case 'INT2': case 'INT8':
      case 'SERIAL': case 'BIGSERIAL':
        return 'INTEGER';
      case 'REAL': case 'FLOAT': case 'DOUBLE': case 'DOUBLE PRECISION':
      case 'DECIMAL': case 'NUMERIC': case 'MONEY':
        return 'REAL';
      case 'TEXT': case 'VARCHAR': case 'CHAR': case 'CHARACTER':
      case 'NVARCHAR': case 'NCHAR': case 'CLOB': case 'STRING':
      case 'VARYING CHARACTER': case 'NATIVE CHARACTER':
        return 'TEXT';
      case 'BOOLEAN': case 'BOOL':
        return 'BOOLEAN';
      case 'DATE': case 'DATETIME': case 'TIMESTAMP': case 'TIME':
        return 'DATE';
      default:
        break;
    }
    // SQLite 親和性規則
    if (t.indexOf('INT') >= 0) return 'INTEGER';
    if (t.indexOf('CHAR') >= 0 || t.indexOf('CLOB') >= 0 || t.indexOf('TEXT') >= 0) return 'TEXT';
    if (t.indexOf('REAL') >= 0 || t.indexOf('FLOA') >= 0 || t.indexOf('DOUB') >= 0) return 'REAL';
    if (t.indexOf('BOOL') >= 0) return 'BOOLEAN';
    if (t.indexOf('DATE') >= 0 || t.indexOf('TIME') >= 0) return 'DATE';
    return 'TEXT';
  }

  var DATE_RE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/;

  function parseDateString(s) {
    var m = DATE_RE.exec(trim(s));
    if (!m) return null;
    var y = parseInt(m[1], 10);
    var mo = parseInt(m[2], 10);
    var d = parseInt(m[3], 10);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    var hh = m[4] !== undefined ? parseInt(m[4], 10) : null;
    var mm = m[5] !== undefined ? parseInt(m[5], 10) : 0;
    var ss = m[6] !== undefined ? parseInt(m[6], 10) : 0;
    if (hh !== null && (hh > 23 || mm > 59 || ss > 59)) return null;
    var probe = new Date(y, mo - 1, d);
    if (probe.getFullYear() !== y || probe.getMonth() !== mo - 1 || probe.getDate() !== d) {
      return null; // 例如 2024-02-30
    }
    var datePart = pad4(y) + '-' + pad2(mo) + '-' + pad2(d);
    if (hh === null) return datePart;
    return datePart + ' ' + pad2(hh) + ':' + pad2(mm) + ':' + pad2(ss);
  }

  function describeValue(v) {
    if (v === null || v === undefined) return 'NULL';
    if (typeof v === 'string') return "'" + v + "'";
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return String(v);
  }

  /*
   * 寫入型別欄位時的嚴格強制轉換。columnName 用於錯誤訊息。
   * NULL 直接通過（NOT NULL 由約束檢查負責）。
   */
  function coerceForColumn(value, dataType, columnName) {
    if (value === null || value === undefined) return null;
    switch (dataType) {
      case 'INTEGER': {
        if (typeof value === 'boolean') return value ? 1 : 0;
        var n = toNumberStrict(value);
        if (n === null) {
          throw errType('欄位 ' + columnName + ' 需要 INTEGER，收到 ' + describeValue(value));
        }
        if (!Number.isInteger(n)) {
          throw errType('欄位 ' + columnName + ' 需要 INTEGER，收到非整數 ' + describeValue(value));
        }
        return n;
      }
      case 'REAL': {
        if (typeof value === 'boolean') return value ? 1 : 0;
        var r = toNumberStrict(value);
        if (r === null) {
          throw errType('欄位 ' + columnName + ' 需要 REAL，收到 ' + describeValue(value));
        }
        return r;
      }
      case 'BOOLEAN': {
        if (typeof value === 'boolean') return value ? 1 : 0;
        if (typeof value === 'number') return value !== 0 ? 1 : 0;
        if (typeof value === 'string') {
          var s = lower(trim(value));
          if (s === 'true' || s === 'yes' || s === 'on' || s === '1' || s === 't' || s === 'y') return 1;
          if (s === 'false' || s === 'no' || s === 'off' || s === '0' || s === 'f' || s === 'n') return 0;
        }
        throw errType('欄位 ' + columnName + ' 需要 BOOLEAN，收到 ' + describeValue(value));
      }
      case 'DATE': {
        if (value instanceof Date) return formatDate(value);
        if (typeof value === 'string') {
          var parsed = parseDateString(value);
          if (parsed !== null) return parsed;
        }
        throw errType('欄位 ' + columnName + ' 需要 DATE（YYYY-MM-DD），收到 ' + describeValue(value));
      }
      case 'TEXT':
      default: {
        if (typeof value === 'string') return value;
        if (typeof value === 'boolean') return value ? 'true' : 'false';
        if (value instanceof Date) return formatDateTime(value);
        return valueToText(value);
      }
    }
  }

  // CAST 語意：寬鬆（SQLite 風格），不拋錯，無法轉換給 0 / NULL。
  function castValue(value, dataType) {
    if (value === null || value === undefined) return null;
    switch (dataType) {
      case 'INTEGER': {
        var n = toNumberLoose(value);
        return n === null ? null : Math.trunc(n);
      }
      case 'REAL': {
        var r = toNumberLoose(value);
        return r;
      }
      case 'BOOLEAN': {
        if (typeof value === 'string') {
          var s = lower(trim(value));
          if (s === 'true' || s === 'yes' || s === 'on') return 1;
          if (s === 'false' || s === 'no' || s === 'off' || s === '') return 0;
        }
        return isTruthy(value) ? 1 : 0;
      }
      case 'DATE': {
        if (value instanceof Date) return formatDate(value);
        if (typeof value === 'string') {
          var parsed = parseDateString(value);
          return parsed;
        }
        return null;
      }
      case 'TEXT':
      default:
        return valueToText(value);
    }
  }

  function typeOfValue(v) {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'boolean') return 'integer';
    if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'real';
    return 'text';
  }

  /* ================================================================
   * 運算式轉字串（欄位名稱、EXPLAIN、錯誤訊息）
   * ================================================================ */

  function literalToString(v) {
    if (v === null || v === undefined) return 'NULL';
    if (typeof v === 'string') return "'" + v.replace(/'/g, "''") + "'";
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return formatNumber(v);
  }

  function exprToString(expr) {
    if (!expr || typeof expr !== 'object') return '?';
    switch (expr.kind) {
      case 'literal':
        return literalToString(literalValue(expr));
      case 'column':
        return (expr.table ? expr.table + '.' : '') + expr.name;
      case 'star':
        return (expr.table ? expr.table + '.' : '') + '*';
      case 'binary':
        return '(' + exprToString(expr.left) + ' ' + upper(expr.op) + ' ' +
          exprToString(expr.right) + ')';
      case 'unary':
        return upper(expr.op) === 'NOT'
          ? '(NOT ' + exprToString(expr.expr) + ')'
          : '(' + expr.op + exprToString(expr.expr) + ')';
      case 'call': {
        var args = [];
        if (expr.star) args.push('*');
        var list = expr.args || [];
        for (var i = 0; i < list.length; i++) args.push(exprToString(list[i]));
        return upper(expr.name) + '(' + (expr.distinct ? 'DISTINCT ' : '') +
          args.join(', ') + ')';
      }
      case 'case': {
        var s = '(CASE';
        if (expr.operand) s += ' ' + exprToString(expr.operand);
        var whens = expr.whens || [];
        for (var w = 0; w < whens.length; w++) {
          s += ' WHEN ' + exprToString(whens[w].when) +
            ' THEN ' + exprToString(whens[w].then);
        }
        if (expr.else) s += ' ELSE ' + exprToString(expr.else);
        return s + ' END)';
      }
      case 'in':
        return '(' + exprToString(expr.expr) + (expr.negated ? ' NOT IN (' : ' IN (') +
          (expr.subquery ? 'SELECT ...' :
            (expr.list || []).map(exprToString).join(', ')) + '))';
      case 'between':
        return '(' + exprToString(expr.expr) + (expr.negated ? ' NOT BETWEEN ' : ' BETWEEN ') +
          exprToString(expr.low) + ' AND ' + exprToString(expr.high) + ')';
      case 'isnull':
        return '(' + exprToString(expr.expr) + (expr.negated ? ' IS NOT NULL)' : ' IS NULL)');
      case 'subquery':
        return '(SELECT ...)';
      case 'exists':
        return 'EXISTS (SELECT ...)';
      case 'cast':
        return 'CAST(' + exprToString(expr.expr) + ' AS ' + upper(expr.dataType || 'TEXT') + ')';
      case 'param':
        return '?';
      default:
        return '?';
    }
  }

  function literalValue(expr) {
    var v = expr.value;
    if (isPlainObject(v) && hasOwn(v, 'value') && !hasOwn(v, 'kind')) return v.value;
    return v === undefined ? null : v;
  }

  /* ================================================================
   * 內建 fallback 函數庫
   * 外部 KOS.data.sqlFunctions 存在時優先使用；缺席或缺少某函數時
   * 使用此處實作，確保引擎可獨立運作。
   * ================================================================ */

  function fnArgCount(name, args, min, max) {
    if (args.length < min || (max !== null && args.length > max)) {
      var expect = min === max ? String(min) : (min + ' 到 ' + (max === null ? '多' : max));
      throw sqlError('函數 ' + name + ' 需要 ' + expect + ' 個參數，收到 ' + args.length + ' 個',
        'FUNCTION_ARITY');
    }
  }

  function numArg(v) {
    return v === null || v === undefined ? null : toNumberLoose(v);
  }

  function textArg(v) {
    return v === null || v === undefined ? null : valueToText(v);
  }

  var FALLBACK_SCALAR = {
    ABS: function (args) {
      fnArgCount('ABS', args, 1, 1);
      var n = numArg(args[0]);
      return n === null ? null : Math.abs(n);
    },
    UPPER: function (args) {
      fnArgCount('UPPER', args, 1, 1);
      var s = textArg(args[0]);
      return s === null ? null : s.toUpperCase();
    },
    LOWER: function (args) {
      fnArgCount('LOWER', args, 1, 1);
      var s = textArg(args[0]);
      return s === null ? null : s.toLowerCase();
    },
    LENGTH: function (args) {
      fnArgCount('LENGTH', args, 1, 1);
      if (args[0] === null || args[0] === undefined) return null;
      return Array.from(valueToText(args[0])).length;
    },
    COALESCE: function (args) {
      fnArgCount('COALESCE', args, 1, null);
      for (var i = 0; i < args.length; i++) {
        if (args[i] !== null && args[i] !== undefined) return args[i];
      }
      return null;
    },
    IFNULL: function (args) {
      fnArgCount('IFNULL', args, 2, 2);
      return args[0] === null || args[0] === undefined ? args[1] : args[0];
    },
    NULLIF: function (args) {
      fnArgCount('NULLIF', args, 2, 2);
      if (args[0] === null || args[0] === undefined) return null;
      return valuesEqual(args[0], args[1]) ? null : args[0];
    },
    ROUND: function (args) {
      fnArgCount('ROUND', args, 1, 2);
      var n = numArg(args[0]);
      if (n === null) return null;
      var digits = args.length > 1 ? Math.trunc(numArg(args[1]) || 0) : 0;
      var factor = Math.pow(10, digits);
      return Math.round(n * factor) / factor;
    },
    CEIL: function (args) {
      fnArgCount('CEIL', args, 1, 1);
      var n = numArg(args[0]);
      return n === null ? null : Math.ceil(n);
    },
    CEILING: function (args) { return FALLBACK_SCALAR.CEIL(args); },
    FLOOR: function (args) {
      fnArgCount('FLOOR', args, 1, 1);
      var n = numArg(args[0]);
      return n === null ? null : Math.floor(n);
    },
    SQRT: function (args) {
      fnArgCount('SQRT', args, 1, 1);
      var n = numArg(args[0]);
      if (n === null || n < 0) return null;
      return Math.sqrt(n);
    },
    POWER: function (args) {
      fnArgCount('POWER', args, 2, 2);
      var a = numArg(args[0]);
      var b = numArg(args[1]);
      if (a === null || b === null) return null;
      return Math.pow(a, b);
    },
    POW: function (args) { return FALLBACK_SCALAR.POWER(args); },
    MOD: function (args) {
      fnArgCount('MOD', args, 2, 2);
      var a = numArg(args[0]);
      var b = numArg(args[1]);
      if (a === null || b === null || b === 0) return null;
      return a % b;
    },
    SIGN: function (args) {
      fnArgCount('SIGN', args, 1, 1);
      var n = numArg(args[0]);
      if (n === null) return null;
      return n > 0 ? 1 : (n < 0 ? -1 : 0);
    },
    TRIM: function (args) {
      fnArgCount('TRIM', args, 1, 2);
      var s = textArg(args[0]);
      if (s === null) return null;
      if (args.length > 1 && args[1] !== null && args[1] !== undefined) {
        var chars = valueToText(args[1]);
        var start = 0;
        var end = s.length;
        while (start < end && chars.indexOf(s[start]) >= 0) start++;
        while (end > start && chars.indexOf(s[end - 1]) >= 0) end--;
        return s.slice(start, end);
      }
      return trim(s);
    },
    LTRIM: function (args) {
      fnArgCount('LTRIM', args, 1, 1);
      var s = textArg(args[0]);
      return s === null ? null : s.replace(/^\s+/, '');
    },
    RTRIM: function (args) {
      fnArgCount('RTRIM', args, 1, 1);
      var s = textArg(args[0]);
      return s === null ? null : s.replace(/\s+$/, '');
    },
    SUBSTR: function (args) {
      fnArgCount('SUBSTR', args, 2, 3);
      var s = textArg(args[0]);
      if (s === null || args[1] === null || args[1] === undefined) return null;
      var chars = Array.from(s);
      var start = Math.trunc(numArg(args[1]));
      var from;
      if (start > 0) from = start - 1;
      else if (start < 0) from = Math.max(chars.length + start, 0);
      else from = 0;
      if (args.length > 2) {
        if (args[2] === null || args[2] === undefined) return null;
        var len = Math.trunc(numArg(args[2]));
        if (len < 0) return '';
        return chars.slice(from, from + len).join('');
      }
      return chars.slice(from).join('');
    },
    SUBSTRING: function (args) { return FALLBACK_SCALAR.SUBSTR(args); },
    REPLACE: function (args) {
      fnArgCount('REPLACE', args, 3, 3);
      var s = textArg(args[0]);
      var from = textArg(args[1]);
      var to = textArg(args[2]);
      if (s === null || from === null || to === null) return null;
      if (from === '') return s;
      return s.split(from).join(to);
    },
    INSTR: function (args) {
      fnArgCount('INSTR', args, 2, 2);
      var s = textArg(args[0]);
      var sub = textArg(args[1]);
      if (s === null || sub === null) return null;
      return s.indexOf(sub) + 1;
    },
    CONCAT: function (args) {
      var out = '';
      for (var i = 0; i < args.length; i++) {
        if (args[i] === null || args[i] === undefined) continue;
        out += valueToText(args[i]);
      }
      return out;
    },
    REPEAT: function (args) {
      fnArgCount('REPEAT', args, 2, 2);
      var s = textArg(args[0]);
      if (s === null || args[1] === null || args[1] === undefined) return null;
      var n = Math.trunc(numArg(args[1]));
      if (n <= 0) return '';
      if (n > 100000) throw sqlError('REPEAT 次數過大', 'FUNCTION');
      return repeatStr(s, n);
    },
    REVERSE: function (args) {
      fnArgCount('REVERSE', args, 1, 1);
      var s = textArg(args[0]);
      return s === null ? null : Array.from(s).reverse().join('');
    },
    LEFT: function (args) {
      fnArgCount('LEFT', args, 2, 2);
      var s = textArg(args[0]);
      if (s === null || args[1] === null || args[1] === undefined) return null;
      var n = Math.max(Math.trunc(numArg(args[1])), 0);
      return Array.from(s).slice(0, n).join('');
    },
    RIGHT: function (args) {
      fnArgCount('RIGHT', args, 2, 2);
      var s = textArg(args[0]);
      if (s === null || args[1] === null || args[1] === undefined) return null;
      var chars = Array.from(s);
      var n = Math.max(Math.trunc(numArg(args[1])), 0);
      return chars.slice(Math.max(chars.length - n, 0)).join('');
    },
    LPAD: function (args) {
      fnArgCount('LPAD', args, 2, 3);
      var s = textArg(args[0]);
      if (s === null || args[1] === null || args[1] === undefined) return null;
      var width = Math.trunc(numArg(args[1]));
      var fill = args.length > 2 ? (textArg(args[2]) || ' ') : ' ';
      if (fill === '') fill = ' ';
      var chars = Array.from(s);
      if (chars.length >= width) return chars.slice(0, width).join('');
      var pad = '';
      while (Array.from(pad).length < width - chars.length) pad += fill;
      pad = Array.from(pad).slice(0, width - chars.length).join('');
      return pad + s;
    },
    RPAD: function (args) {
      fnArgCount('RPAD', args, 2, 3);
      var s = textArg(args[0]);
      if (s === null || args[1] === null || args[1] === undefined) return null;
      var width = Math.trunc(numArg(args[1]));
      var fill = args.length > 2 ? (textArg(args[2]) || ' ') : ' ';
      if (fill === '') fill = ' ';
      var chars = Array.from(s);
      if (chars.length >= width) return chars.slice(0, width).join('');
      var pad = '';
      while (Array.from(pad).length < width - chars.length) pad += fill;
      pad = Array.from(pad).slice(0, width - chars.length).join('');
      return s + pad;
    },
    TYPEOF: function (args) {
      fnArgCount('TYPEOF', args, 1, 1);
      return typeOfValue(args[0]);
    },
    HEX: function (args) {
      fnArgCount('HEX', args, 1, 1);
      var s = textArg(args[0]);
      if (s === null) return null;
      var out = '';
      for (var i = 0; i < s.length; i++) {
        var code = s.charCodeAt(i);
        out += (code < 16 ? '0' : '') + code.toString(16).toUpperCase();
      }
      return out;
    },
    CHAR: function (args) {
      var out = '';
      for (var i = 0; i < args.length; i++) {
        if (args[i] === null || args[i] === undefined) continue;
        out += String.fromCodePoint(Math.trunc(numArg(args[i])) || 0);
      }
      return out;
    },
    UNICODE: function (args) {
      fnArgCount('UNICODE', args, 1, 1);
      var s = textArg(args[0]);
      if (s === null || s === '') return null;
      return s.codePointAt(0);
    },
    MAX: function (args) {
      // 多參數 MAX 為純量函數（單參數由彙總處理）
      fnArgCount('MAX', args, 2, null);
      var best = null;
      for (var i = 0; i < args.length; i++) {
        if (args[i] === null || args[i] === undefined) return null;
        if (best === null || compareValues(args[i], best) > 0) best = args[i];
      }
      return best;
    },
    MIN: function (args) {
      fnArgCount('MIN', args, 2, null);
      var best = null;
      for (var i = 0; i < args.length; i++) {
        if (args[i] === null || args[i] === undefined) return null;
        if (best === null || compareValues(args[i], best) < 0) best = args[i];
      }
      return best;
    },
    IIF: function (args) {
      fnArgCount('IIF', args, 3, 3);
      return isTruthy(args[0]) ? args[1] : args[2];
    },
    CURRENT_DATE: function () { return formatDate(new Date()); },
    CURRENT_TIME: function () { return formatTime(new Date()); },
    CURRENT_TIMESTAMP: function () { return formatDateTime(new Date()); },
    NOW: function () { return formatDateTime(new Date()); },
    DATE: function (args) {
      fnArgCount('DATE', args, 1, 1);
      if (args[0] === null || args[0] === undefined) return null;
      if (typeof args[0] === 'string' && lower(trim(args[0])) === 'now') {
        return formatDate(new Date());
      }
      var parsed = parseDateString(valueToText(args[0]));
      return parsed === null ? null : parsed.slice(0, 10);
    },
    YEAR: function (args) {
      fnArgCount('YEAR', args, 1, 1);
      var p = args[0] === null || args[0] === undefined
        ? null : parseDateString(valueToText(args[0]));
      return p === null ? null : parseInt(p.slice(0, 4), 10);
    },
    MONTH: function (args) {
      fnArgCount('MONTH', args, 1, 1);
      var p = args[0] === null || args[0] === undefined
        ? null : parseDateString(valueToText(args[0]));
      return p === null ? null : parseInt(p.slice(5, 7), 10);
    },
    DAY: function (args) {
      fnArgCount('DAY', args, 1, 1);
      var p = args[0] === null || args[0] === undefined
        ? null : parseDateString(valueToText(args[0]));
      return p === null ? null : parseInt(p.slice(8, 10), 10);
    },
    JULIANDAY: function (args) {
      fnArgCount('JULIANDAY', args, 1, 1);
      if (args[0] === null || args[0] === undefined) return null;
      var s = valueToText(args[0]);
      var d = lower(trim(s)) === 'now' ? new Date() : new Date(s.replace(' ', 'T'));
      if (isNaN(d.getTime())) return null;
      return d.getTime() / 86400000 + 2440587.5;
    },
    RANDOM: function () {
      return Math.floor(Math.random() * 9007199254740991) - 4503599627370495;
    },
    PI: function () { return Math.PI; }
  };

  function aggregateState(init) {
    return init;
  }

  var FALLBACK_AGGREGATE = {
    COUNT: {
      init: function () { return { n: 0 }; },
      step: function (state, args, ctx) {
        if (ctx && ctx.star) state.n++;
        else if (args.length === 0) state.n++;
        else if (args[0] !== null && args[0] !== undefined) state.n++;
        return state;
      },
      finalize: function (state) { return state.n; }
    },
    SUM: {
      init: function () { return { total: 0, seen: false, allInt: true }; },
      step: function (state, args) {
        if (args[0] === null || args[0] === undefined) return state;
        var n = toNumberLoose(args[0]);
        if (!Number.isInteger(n)) state.allInt = false;
        state.total += n;
        state.seen = true;
        return state;
      },
      finalize: function (state) { return state.seen ? state.total : null; }
    },
    TOTAL: {
      init: function () { return { total: 0 }; },
      step: function (state, args) {
        if (args[0] !== null && args[0] !== undefined) state.total += toNumberLoose(args[0]);
        return state;
      },
      finalize: function (state) { return state.total; }
    },
    AVG: {
      init: function () { return { total: 0, n: 0 }; },
      step: function (state, args) {
        if (args[0] === null || args[0] === undefined) return state;
        state.total += toNumberLoose(args[0]);
        state.n++;
        return state;
      },
      finalize: function (state) { return state.n === 0 ? null : state.total / state.n; }
    },
    MIN: {
      init: function () { return { best: null, seen: false }; },
      step: function (state, args) {
        if (args[0] === null || args[0] === undefined) return state;
        if (!state.seen || compareValues(args[0], state.best) < 0) state.best = args[0];
        state.seen = true;
        return state;
      },
      finalize: function (state) { return state.seen ? state.best : null; }
    },
    MAX: {
      init: function () { return { best: null, seen: false }; },
      step: function (state, args) {
        if (args[0] === null || args[0] === undefined) return state;
        if (!state.seen || compareValues(args[0], state.best) > 0) state.best = args[0];
        state.seen = true;
        return state;
      },
      finalize: function (state) { return state.seen ? state.best : null; }
    },
    GROUP_CONCAT: {
      init: function () { return { parts: [], sep: ',' }; },
      step: function (state, args) {
        if (args.length > 1 && args[1] !== null && args[1] !== undefined) {
          state.sep = valueToText(args[1]);
        }
        if (args[0] !== null && args[0] !== undefined) {
          state.parts.push(valueToText(args[0]));
        }
        return state;
      },
      finalize: function (state) {
        return state.parts.length === 0 ? null : state.parts.join(state.sep);
      }
    },
    STRING_AGG: {
      init: function () { return { parts: [], sep: ',' }; },
      step: function (state, args) {
        if (args.length > 1 && args[1] !== null && args[1] !== undefined) {
          state.sep = valueToText(args[1]);
        }
        if (args[0] !== null && args[0] !== undefined) {
          state.parts.push(valueToText(args[0]));
        }
        return state;
      },
      finalize: function (state) {
        return state.parts.length === 0 ? null : state.parts.join(state.sep);
      }
    },
    STDDEV: {
      init: function () { return { n: 0, mean: 0, m2: 0 }; },
      step: function (state, args) {
        if (args[0] === null || args[0] === undefined) return state;
        var x = toNumberLoose(args[0]);
        state.n++;
        var delta = x - state.mean;
        state.mean += delta / state.n;
        state.m2 += delta * (x - state.mean);
        return state;
      },
      finalize: function (state) {
        if (state.n === 0) return null;
        return Math.sqrt(state.m2 / state.n);
      }
    },
    VARIANCE: {
      init: function () { return { n: 0, mean: 0, m2: 0 }; },
      step: function (state, args) {
        if (args[0] === null || args[0] === undefined) return state;
        var x = toNumberLoose(args[0]);
        state.n++;
        var delta = x - state.mean;
        state.mean += delta / state.n;
        state.m2 += delta * (x - state.mean);
        return state;
      },
      finalize: function (state) {
        if (state.n === 0) return null;
        return state.m2 / state.n;
      }
    }
  };

  function externalFunctions() {
    var fns = KOS.data && KOS.data.sqlFunctions;
    return fns && typeof fns === 'object' ? fns : null;
  }

  function lookupScalarFunction(name) {
    var ext = externalFunctions();
    if (ext && ext.scalar && typeof ext.scalar[name] === 'function') {
      return ext.scalar[name];
    }
    if (typeof FALLBACK_SCALAR[name] === 'function') return FALLBACK_SCALAR[name];
    return null;
  }

  /*
   * 外部彙總簽名（data-sql-functions.js 契約）：
   *   step(state, value, extraArgs)，COUNT(*) 由引擎傳入 value=1。
   * 內建 fallback 簽名：step(state, argsArray, ctx)。
   * lookup 回傳 {impl, external} 以便 computeAggregate 正確呼叫。
   */
  function lookupAggregateFunction(name) {
    var ext = externalFunctions();
    if (ext && ext.aggregate && ext.aggregate[name] &&
        typeof ext.aggregate[name].init === 'function') {
      return { impl: ext.aggregate[name], external: true };
    }
    if (FALLBACK_AGGREGATE[name]) {
      return { impl: FALLBACK_AGGREGATE[name], external: false };
    }
    return null;
  }

  // MIN/MAX 單參數為彙總、多參數為純量；COUNT 等恆為彙總。
  function isAggregateCall(expr) {
    if (!expr || expr.kind !== 'call') return false;
    var name = upper(expr.name);
    if ((name === 'MIN' || name === 'MAX') && (expr.args || []).length > 1 && !expr.star) {
      return false;
    }
    return lookupAggregateFunction(name) !== null;
  }

  function containsAggregate(expr) {
    if (!expr || typeof expr !== 'object') return false;
    if (expr.kind === 'subquery' || expr.kind === 'exists') return false;
    if (expr.kind === 'in' && expr.subquery) {
      return containsAggregate(expr.expr);
    }
    if (isAggregateCall(expr)) return true;
    var keys = ['left', 'right', 'expr', 'operand', 'low', 'high', 'else'];
    for (var i = 0; i < keys.length; i++) {
      if (expr[keys[i]] && containsAggregate(expr[keys[i]])) return true;
    }
    var lists = ['args', 'list'];
    for (var j = 0; j < lists.length; j++) {
      var list = expr[lists[j]] || [];
      for (var k = 0; k < list.length; k++) {
        if (containsAggregate(list[k])) return true;
      }
    }
    var whens = expr.whens || [];
    for (var w = 0; w < whens.length; w++) {
      if (containsAggregate(whens[w].when) || containsAggregate(whens[w].then)) return true;
    }
    return false;
  }

  function collectColumnRefs(expr, out) {
    out = out || [];
    if (!expr || typeof expr !== 'object') return out;
    if (expr.kind === 'column') {
      out.push(expr);
      return out;
    }
    if (expr.kind === 'subquery' || expr.kind === 'exists') return out;
    var keys = ['left', 'right', 'expr', 'operand', 'low', 'high', 'else'];
    for (var i = 0; i < keys.length; i++) {
      if (expr[keys[i]]) collectColumnRefs(expr[keys[i]], out);
    }
    var lists = ['args', 'list'];
    for (var j = 0; j < lists.length; j++) {
      var list = expr[lists[j]] || [];
      for (var k = 0; k < list.length; k++) collectColumnRefs(list[k], out);
    }
    var whens = expr.whens || [];
    for (var w = 0; w < whens.length; w++) {
      collectColumnRefs(whens[w].when, out);
      collectColumnRefs(whens[w].then, out);
    }
    return out;
  }

  /* ================================================================
   * 資料庫狀態與索引結構
   *
   * table = {
   *   name, columns:[{name,dataType,primaryKey,notNull,unique,
   *                   autoIncrement,defaultExpr,checkExpr,references}],
   *   constraints:[正規化後的表級約束], rows:[[值...]], rowids:[n],
   *   nextRowid, autoSeq:{欄位小寫: 下一個自動值}
   * }
   * index = {
   *   name, table（表名）, columns:[{name,desc}], unique, implicit,
   *   hash: Map(鍵字串 -> Set(rowid)), sorted:[{key:[值], rowid}]
   * }
   * 索引同時維護雜湊（等值查找）與排序陣列（範圍掃描/排序），
   * 規劃器與執行器實際使用，EXPLAIN 會顯示使用情形。
   * ================================================================ */

  function createState(name) {
    return {
      name: name || 'kavalan',
      tables: new Map(),      // 小寫表名 -> table
      views: new Map(),       // 小寫檢視名 -> {name, select}
      indexes: new Map(),     // 小寫索引名 -> index（含 implicit）
      queriesRun: 0,
      inTransaction: false,
      snapshot: null,         // 交易開始時的序列化狀態
      savepoints: [],         // [{name, snapshot}]
      foreignKeysEnabled: true,
      createdAt: new Date().toISOString()
    };
  }

  function getTable(state, name) {
    if (name === null || name === undefined) return null;
    return state.tables.get(lower(name)) || null;
  }

  function requireTable(state, name) {
    var table = getTable(state, name);
    if (!table) throw errUnknownTable(name);
    return table;
  }

  function getView(state, name) {
    if (name === null || name === undefined) return null;
    return state.views.get(lower(name)) || null;
  }

  function columnIndex(table, columnName) {
    var target = lower(columnName);
    for (var i = 0; i < table.columns.length; i++) {
      if (lower(table.columns[i].name) === target) return i;
    }
    return -1;
  }

  function requireColumnIndex(table, columnName) {
    var idx = columnIndex(table, columnName);
    if (idx < 0) {
      throw errUnknownColumn(table.name + '.' + columnName);
    }
    return idx;
  }

  function primaryKeyColumns(table) {
    var cols = [];
    for (var i = 0; i < table.columns.length; i++) {
      if (table.columns[i].primaryKey) cols.push(table.columns[i].name);
    }
    return cols;
  }

  function isSingleIntegerPK(table) {
    var pk = primaryKeyColumns(table);
    if (pk.length !== 1) return null;
    var idx = columnIndex(table, pk[0]);
    return table.columns[idx].dataType === 'INTEGER' ? table.columns[idx] : null;
  }

  /* ---------------- 索引 ---------------- */

  function makeIndex(name, tableName, columns, unique, implicit) {
    return {
      name: name,
      table: tableName,
      columns: columns.map(function (c) {
        if (typeof c === 'string') return { name: c, desc: false };
        return { name: c.name, desc: !!c.desc };
      }),
      unique: !!unique,
      implicit: !!implicit,
      hash: new Map(),
      sorted: []
    };
  }

  function indexKeyValues(index, table, rowValues) {
    var key = new Array(index.columns.length);
    for (var i = 0; i < index.columns.length; i++) {
      var idx = columnIndex(table, index.columns[i].name);
      key[i] = idx >= 0 ? rowValues[idx] : null;
    }
    return key;
  }

  function compareIndexEntries(index, a, b) {
    for (var i = 0; i < index.columns.length; i++) {
      var cmp = compareValues(a.key[i], b.key[i]);
      if (cmp !== 0) return index.columns[i].desc ? -cmp : cmp;
    }
    if (a.rowid < b.rowid) return -1;
    if (a.rowid > b.rowid) return 1;
    return 0;
  }

  function indexInsertEntry(index, table, rowValues, rowid) {
    var key = indexKeyValues(index, table, rowValues);
    var hashKey = encodeKey(key);
    var bucket = index.hash.get(hashKey);
    if (!bucket) {
      bucket = new Set();
      index.hash.set(hashKey, bucket);
    }
    bucket.add(rowid);
    var entry = { key: key, rowid: rowid };
    var lo = 0;
    var hi = index.sorted.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (compareIndexEntries(index, index.sorted[mid], entry) < 0) lo = mid + 1;
      else hi = mid;
    }
    index.sorted.splice(lo, 0, entry);
  }

  function indexDeleteEntry(index, table, rowValues, rowid) {
    var key = indexKeyValues(index, table, rowValues);
    var hashKey = encodeKey(key);
    var bucket = index.hash.get(hashKey);
    if (bucket) {
      bucket.delete(rowid);
      if (bucket.size === 0) index.hash.delete(hashKey);
    }
    var probe = { key: key, rowid: rowid };
    var lo = 0;
    var hi = index.sorted.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      var cmp = compareIndexEntries(index, index.sorted[mid], probe);
      if (cmp < 0) lo = mid + 1;
      else if (cmp > 0) hi = mid;
      else {
        index.sorted.splice(mid, 1);
        return;
      }
    }
    // 理論上不應發生；線性搜尋保底
    for (var i = 0; i < index.sorted.length; i++) {
      if (index.sorted[i].rowid === rowid) {
        index.sorted.splice(i, 1);
        return;
      }
    }
  }

  function indexRebuild(index, table) {
    index.hash = new Map();
    index.sorted = new Array(table.rows.length);
    for (var i = 0; i < table.rows.length; i++) {
      var key = indexKeyValues(index, table, table.rows[i]);
      index.sorted[i] = { key: key, rowid: table.rowids[i] };
      var hashKey = encodeKey(key);
      var bucket = index.hash.get(hashKey);
      if (!bucket) {
        bucket = new Set();
        index.hash.set(hashKey, bucket);
      }
      bucket.add(table.rowids[i]);
    }
    index.sorted.sort(function (a, b) { return compareIndexEntries(index, a, b); });
  }

  function indexesForTable(state, tableName) {
    var out = [];
    state.indexes.forEach(function (index) {
      if (lower(index.table) === lower(tableName)) out.push(index);
    });
    return out;
  }

  function rebuildTableIndexes(state, table) {
    var list = indexesForTable(state, table.name);
    for (var i = 0; i < list.length; i++) indexRebuild(list[i], table);
  }

  function addRowToIndexes(state, table, rowValues, rowid) {
    var list = indexesForTable(state, table.name);
    for (var i = 0; i < list.length; i++) {
      indexInsertEntry(list[i], table, rowValues, rowid);
    }
  }

  function removeRowFromIndexes(state, table, rowValues, rowid) {
    var list = indexesForTable(state, table.name);
    for (var i = 0; i < list.length; i++) {
      indexDeleteEntry(list[i], table, rowValues, rowid);
    }
  }

  /*
   * 索引等值查找：prefixValues 對應索引前 k 欄。
   * 全欄等值走雜湊；前綴等值走排序陣列二分範圍。
   */
  function indexLookupEqual(index, prefixValues) {
    if (prefixValues.length === index.columns.length) {
      var bucket = index.hash.get(encodeKey(prefixValues));
      return bucket ? Array.from(bucket) : [];
    }
    var out = [];
    var range = indexPrefixRange(index, prefixValues);
    for (var i = range[0]; i < range[1]; i++) out.push(index.sorted[i].rowid);
    return out;
  }

  function compareKeyPrefix(index, entryKey, prefixValues) {
    for (var i = 0; i < prefixValues.length; i++) {
      var cmp = compareValues(entryKey[i], prefixValues[i]);
      if (cmp !== 0) return index.columns[i].desc ? -cmp : cmp;
    }
    return 0;
  }

  // 傳回 sorted 中前綴等於 prefixValues 的 [start, end) 區間
  function indexPrefixRange(index, prefixValues) {
    var lo = 0;
    var hi = index.sorted.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (compareKeyPrefix(index, index.sorted[mid].key, prefixValues) < 0) lo = mid + 1;
      else hi = mid;
    }
    var start = lo;
    hi = index.sorted.length;
    while (lo < hi) {
      var mid2 = (lo + hi) >> 1;
      if (compareKeyPrefix(index, index.sorted[mid2].key, prefixValues) <= 0) lo = mid2 + 1;
      else hi = mid2;
    }
    return [start, lo];
  }

  /*
   * 索引範圍掃描：conditions 為 [{columnPos, op, value}]，
   * op ∈ < <= > >=，作用於 prefix 之後的一欄（或第一欄）。
   * 在排序陣列上二分定位後線性收集（仍以條件逐筆確認，保證正確）。
   */
  function indexLookupRange(index, prefixValues, rangeColumnPos, conditions) {
    var range = indexPrefixRange(index, prefixValues);
    var out = [];
    for (var i = range[0]; i < range[1]; i++) {
      var entry = index.sorted[i];
      var v = entry.key[rangeColumnPos];
      if (v === null || v === undefined) continue;
      var ok = true;
      for (var c = 0; c < conditions.length; c++) {
        var cmp = compareValues(v, conditions[c].value);
        var op = conditions[c].op;
        if (op === '<' && !(cmp < 0)) ok = false;
        else if (op === '<=' && !(cmp <= 0)) ok = false;
        else if (op === '>' && !(cmp > 0)) ok = false;
        else if (op === '>=' && !(cmp >= 0)) ok = false;
        if (!ok) break;
      }
      if (ok) out.push(entry.rowid);
    }
    return out;
  }

  function indexDistinctCount(index) {
    return index.hash.size;
  }

  /* ---------------- 約束正規化 ---------------- */

  function normalizeReferences(ref) {
    if (!ref || typeof ref !== 'object') return null;
    var table = ref.table || ref.refTable || ref.referencedTable || null;
    if (!table) return null;
    var columns = null;
    if (Array.isArray(ref.columns) && ref.columns.length > 0) columns = ref.columns.slice();
    else if (ref.column) columns = [ref.column];
    else if (ref.refColumn) columns = [ref.refColumn];
    return {
      table: table,
      columns: columns, // null 表示參照對方主鍵
      onDelete: upper(ref.onDelete || 'RESTRICT'),
      onUpdate: upper(ref.onUpdate || 'RESTRICT')
    };
  }

  function normalizeColumnDef(raw) {
    var col = {
      name: raw.name,
      dataType: normalizeDataType(raw.dataType || raw.type),
      primaryKey: !!raw.primaryKey,
      notNull: !!raw.notNull || !!raw.primaryKey,
      unique: !!raw.unique,
      autoIncrement: !!raw.autoIncrement,
      defaultExpr: null,
      hasDefault: false,
      checkExpr: raw.check || null,
      references: normalizeReferences(raw.references)
    };
    if (raw.default !== undefined && raw.default !== null) {
      col.hasDefault = true;
      col.defaultExpr = isPlainObject(raw.default) && hasOwn(raw.default, 'kind')
        ? deepClone(raw.default)
        : { kind: 'literal', value: raw.default };
    } else if (raw.defaultExpr) {
      col.hasDefault = true;
      col.defaultExpr = deepClone(raw.defaultExpr);
    }
    if (col.autoIncrement) {
      col.primaryKey = true;
      col.notNull = true;
      if (col.dataType !== 'INTEGER') col.dataType = 'INTEGER';
    }
    return col;
  }

  /*
   * 表級約束正規化。接受多種 AST 形狀：
   * {type|kind:'primaryKey'|'unique'|'check'|'foreignKey', columns:[...],
   *  column, expr, references:{table,columns}, onDelete, onUpdate, name}
   */
  function normalizeConstraints(rawList, table) {
    var out = [];
    var list = rawList || [];
    for (var i = 0; i < list.length; i++) {
      var raw = list[i];
      if (!raw || typeof raw !== 'object') continue;
      var type = lower(raw.type || raw.kind || '');
      type = type.replace(/[-_\s]/g, '');
      var columns = [];
      if (Array.isArray(raw.columns)) {
        columns = raw.columns.map(function (c) {
          return typeof c === 'string' ? c : c.name;
        });
      } else if (raw.column) {
        columns = [typeof raw.column === 'string' ? raw.column : raw.column.name];
      }
      if (type === 'primarykey' || type === 'pk') {
        out.push({ type: 'primaryKey', name: raw.name || null, columns: columns });
        columns.forEach(function (colName) {
          var idx = columnIndex(table, colName);
          if (idx < 0) throw errUnknownColumn(table.name + '.' + colName);
          table.columns[idx].primaryKey = true;
          table.columns[idx].notNull = true;
        });
      } else if (type === 'unique') {
        out.push({ type: 'unique', name: raw.name || null, columns: columns });
        if (columns.length === 1) {
          var uidx = columnIndex(table, columns[0]);
          if (uidx >= 0) table.columns[uidx].unique = true;
        }
      } else if (type === 'check') {
        out.push({ type: 'check', name: raw.name || null, expr: deepClone(raw.expr) });
      } else if (type === 'foreignkey' || type === 'fk' || type === 'references') {
        var ref = normalizeReferences(raw.references || raw);
        if (!ref) throw errSyntax('FOREIGN KEY 約束缺少參照資料表');
        if (raw.onDelete) ref.onDelete = upper(raw.onDelete);
        if (raw.onUpdate) ref.onUpdate = upper(raw.onUpdate);
        out.push({
          type: 'foreignKey', name: raw.name || null,
          columns: columns, references: ref
        });
      } else if (type === 'notnull') {
        columns.forEach(function (colName) {
          var idx = columnIndex(table, colName);
          if (idx >= 0) table.columns[idx].notNull = true;
        });
      }
    }
    return out;
  }

  // 收集資料表所有唯一性集合：主鍵、欄位 UNIQUE、表級 UNIQUE
  function uniqueSetsOf(table) {
    var sets = [];
    var pk = primaryKeyColumns(table);
    if (pk.length > 0) sets.push({ columns: pk, isPK: true });
    for (var i = 0; i < table.columns.length; i++) {
      if (table.columns[i].unique && !table.columns[i].primaryKey) {
        sets.push({ columns: [table.columns[i].name], isPK: false });
      }
    }
    for (var j = 0; j < table.constraints.length; j++) {
      var c = table.constraints[j];
      if (c.type === 'unique' && c.columns.length > 1) {
        sets.push({ columns: c.columns.slice(), isPK: false });
      }
    }
    return sets;
  }

  // 收集所有外鍵：欄位級 references + 表級 foreignKey
  function foreignKeysOf(table) {
    var fks = [];
    for (var i = 0; i < table.columns.length; i++) {
      var col = table.columns[i];
      if (col.references) {
        fks.push({
          columns: [col.name],
          references: col.references
        });
      }
    }
    for (var j = 0; j < table.constraints.length; j++) {
      var c = table.constraints[j];
      if (c.type === 'foreignKey') {
        fks.push({ columns: c.columns.slice(), references: c.references });
      }
    }
    return fks;
  }

  function checkExprsOf(table) {
    var checks = [];
    for (var i = 0; i < table.columns.length; i++) {
      if (table.columns[i].checkExpr) {
        checks.push({ column: table.columns[i].name, expr: table.columns[i].checkExpr });
      }
    }
    for (var j = 0; j < table.constraints.length; j++) {
      if (table.constraints[j].type === 'check') {
        checks.push({ column: null, expr: table.constraints[j].expr });
      }
    }
    return checks;
  }

  function rowValuesForColumns(table, rowValues, columnNames) {
    var out = new Array(columnNames.length);
    for (var i = 0; i < columnNames.length; i++) {
      var idx = columnIndex(table, columnNames[i]);
      out[i] = idx >= 0 ? rowValues[idx] : null;
    }
    return out;
  }

  // 為主鍵與唯一欄位建立 implicit 索引，讓約束檢查與查詢都能走索引
  function createImplicitIndexes(state, table) {
    var sets = uniqueSetsOf(table);
    for (var i = 0; i < sets.length; i++) {
      var cols = sets[i].columns;
      var already = indexesForTable(state, table.name).some(function (idx) {
        return idx.columns.length === cols.length &&
          idx.columns.every(function (c, pos) { return lower(c.name) === lower(cols[pos]); });
      });
      if (already) continue;
      var name = '__implicit_' + table.name + '_' + cols.join('_');
      var index = makeIndex(name, table.name,
        cols.map(function (c) { return { name: c, desc: false }; }), true, true);
      state.indexes.set(lower(name), index);
      indexRebuild(index, table);
    }
  }

  function dropImplicitIndexes(state, tableName) {
    var toDelete = [];
    state.indexes.forEach(function (index, key) {
      if (index.implicit && lower(index.table) === lower(tableName)) toDelete.push(key);
    });
    toDelete.forEach(function (key) { state.indexes.delete(key); });
  }

  /* ================================================================
   * 序列化 / 快照（交易還原與持久化共用）
   * ================================================================ */

  function serializeState(state) {
    var tables = [];
    state.tables.forEach(function (table) {
      tables.push({
        name: table.name,
        columns: table.columns.map(function (col) {
          return {
            name: col.name,
            dataType: col.dataType,
            primaryKey: col.primaryKey,
            notNull: col.notNull,
            unique: col.unique,
            autoIncrement: col.autoIncrement,
            hasDefault: col.hasDefault,
            defaultExpr: col.defaultExpr ? deepClone(col.defaultExpr) : null,
            checkExpr: col.checkExpr ? deepClone(col.checkExpr) : null,
            references: col.references ? deepClone(col.references) : null
          };
        }),
        constraints: deepClone(table.constraints),
        rows: deepClone(table.rows),
        rowids: table.rowids.slice(),
        nextRowid: table.nextRowid,
        autoSeq: deepClone(table.autoSeq)
      });
    });
    var views = [];
    state.views.forEach(function (view) {
      views.push({ name: view.name, select: deepClone(view.select) });
    });
    var indexes = [];
    state.indexes.forEach(function (index) {
      if (index.implicit) return; // implicit 索引由約束重建
      indexes.push({
        name: index.name,
        table: index.table,
        columns: deepClone(index.columns),
        unique: index.unique
      });
    });
    return {
      format: FORMAT_TAG,
      version: 1,
      name: state.name,
      createdAt: state.createdAt,
      queriesRun: state.queriesRun,
      foreignKeysEnabled: state.foreignKeysEnabled,
      tables: tables,
      views: views,
      indexes: indexes
    };
  }

  function deserializeInto(state, data) {
    if (!data || typeof data !== 'object') {
      throw sqlError('無法載入資料庫：格式不正確', 'DESERIALIZE');
    }
    if (data.format && data.format !== FORMAT_TAG) {
      throw sqlError('無法載入資料庫：未知的格式標記 ' + data.format, 'DESERIALIZE');
    }
    var fresh = createState(data.name || state.name);
    fresh.createdAt = data.createdAt || fresh.createdAt;
    fresh.queriesRun = data.queriesRun || 0;
    fresh.foreignKeysEnabled = data.foreignKeysEnabled !== false;

    var tableList = Array.isArray(data.tables) ? data.tables : [];
    tableList.forEach(function (raw) {
      var table = {
        name: raw.name,
        columns: (raw.columns || []).map(function (col) {
          return {
            name: col.name,
            dataType: normalizeDataType(col.dataType),
            primaryKey: !!col.primaryKey,
            notNull: !!col.notNull,
            unique: !!col.unique,
            autoIncrement: !!col.autoIncrement,
            hasDefault: !!col.hasDefault,
            defaultExpr: col.defaultExpr ? deepClone(col.defaultExpr) : null,
            checkExpr: col.checkExpr ? deepClone(col.checkExpr) : null,
            references: col.references ? normalizeReferences(col.references) : null
          };
        }),
        constraints: deepClone(raw.constraints || []),
        rows: deepClone(raw.rows || []),
        rowids: (raw.rowids || []).slice(),
        nextRowid: raw.nextRowid || 1,
        autoSeq: deepClone(raw.autoSeq || {})
      };
      // 補齊 rowids（容忍舊格式）
      while (table.rowids.length < table.rows.length) {
        table.rowids.push(table.nextRowid++);
      }
      if (table.nextRowid <= Math.max.apply(null, table.rowids.concat([0]))) {
        table.nextRowid = Math.max.apply(null, table.rowids.concat([0])) + 1;
      }
      // 列寬補齊
      table.rows.forEach(function (row) {
        while (row.length < table.columns.length) row.push(null);
      });
      fresh.tables.set(lower(table.name), table);
    });

    (Array.isArray(data.views) ? data.views : []).forEach(function (raw) {
      fresh.views.set(lower(raw.name), { name: raw.name, select: deepClone(raw.select) });
    });

    fresh.tables.forEach(function (table) {
      createImplicitIndexes(fresh, table);
    });
    (Array.isArray(data.indexes) ? data.indexes : []).forEach(function (raw) {
      var table = getTable(fresh, raw.table);
      if (!table) return;
      var index = makeIndex(raw.name, table.name, raw.columns || [], raw.unique, false);
      fresh.indexes.set(lower(index.name), index);
      indexRebuild(index, table);
    });

    // 整批換入，保留交易旗標由呼叫端決定
    state.name = fresh.name;
    state.tables = fresh.tables;
    state.views = fresh.views;
    state.indexes = fresh.indexes;
    state.createdAt = fresh.createdAt;
    state.queriesRun = fresh.queriesRun;
    state.foreignKeysEnabled = fresh.foreignKeysEnabled;
    return state;
  }

  function snapshotState(state) {
    return serializeState(state);
  }

  function restoreSnapshot(state, snapshot) {
    var inTx = state.inTransaction;
    var savepoints = state.savepoints;
    deserializeInto(state, deepClone(snapshot));
    state.inTransaction = inTx;
    state.savepoints = savepoints;
  }

  /* ================================================================
   * 執行環境（ctx）與列框架（frame）
   *
   * frame = { sources: [{alias, table, columns:[欄名], values:[值]|null}] }
   * values 為 null 表示外連接的 NULL 延伸列。
   * ctx = { state, params, paramBase, ctes:Map, frame, outerFrames:[],
   *         aliasExprs:Map|null, preferAlias, group, depth, aliasGuard:Set }
   * ================================================================ */

  function makeCtx(state, params, ctes) {
    return {
      state: state,
      params: params === undefined ? [] : params,
      paramBase: 0,
      paramScanned: false,
      ctes: ctes || new Map(),
      frame: { sources: [] },
      outerFrames: [],
      aliasExprs: null,
      preferAlias: false,
      group: null,
      depth: 0,
      aliasGuard: null
    };
  }

  function childCtx(ctx, overrides) {
    var next = {
      state: ctx.state,
      params: ctx.params,
      paramBase: ctx.paramBase,
      paramScanned: ctx.paramScanned,
      ctes: ctx.ctes,
      frame: ctx.frame,
      outerFrames: ctx.outerFrames,
      aliasExprs: null,
      preferAlias: false,
      group: null,
      depth: ctx.depth,
      aliasGuard: ctx.aliasGuard
    };
    if (overrides) {
      for (var k in overrides) {
        if (hasOwn(overrides, k)) next[k] = overrides[k];
      }
    }
    return next;
  }

  function frameForTableRow(table, alias, rowValues) {
    return {
      sources: [{
        alias: alias || table.name,
        table: table.name,
        columns: table.columns.map(function (c) { return c.name; }),
        values: rowValues
      }]
    };
  }

  function nullSource(descriptor) {
    return {
      alias: descriptor.alias,
      table: descriptor.table,
      columns: descriptor.columns.slice(),
      values: null
    };
  }

  function mergeFrames(left, right) {
    return { sources: left.sources.concat(right.sources) };
  }

  function descriptorOfFrame(frame) {
    return frame.sources.map(function (s) {
      return { alias: s.alias, table: s.table, columns: s.columns.slice() };
    });
  }

  /* ---------------- 參數綁定 ---------------- */

  function scanParamIndices(node, out) {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      node.forEach(function (item) { scanParamIndices(item, out); });
      return out;
    }
    if (node.kind === 'param' && typeof node.index === 'number') {
      out.push(node.index);
    }
    for (var k in node) {
      if (hasOwn(node, k)) scanParamIndices(node[k], out);
    }
    return out;
  }

  /*
   * 參數索引基準推斷：AST param{index} 可能是 0 起或 1 起。
   * 若最小索引為 0 -> 0 起；若索引皆 >=1 且最大值 <= 參數個數 -> 1 起。
   */
  function prepareParams(ctx, statement) {
    if (ctx.paramScanned) return;
    ctx.paramScanned = true;
    if (!Array.isArray(ctx.params)) return;
    var indices = scanParamIndices(statement, []);
    if (indices.length === 0) return;
    var min = Math.min.apply(null, indices);
    var max = Math.max.apply(null, indices);
    if (min >= 1 && max <= ctx.params.length) {
      ctx.paramBase = 1;
    } else {
      ctx.paramBase = 0;
    }
  }

  function resolveParam(expr, ctx) {
    var params = ctx.params;
    if (params && !Array.isArray(params) && typeof params === 'object') {
      if (expr.name !== undefined && hasOwn(params, expr.name)) return params[expr.name];
      if (expr.index !== undefined && hasOwn(params, expr.index)) return params[expr.index];
      if (expr.index !== undefined && hasOwn(params, String(expr.index))) {
        return params[String(expr.index)];
      }
      throw sqlError('缺少參數值：' + (expr.name !== undefined ? expr.name : expr.index),
        'PARAM');
    }
    var list = Array.isArray(params) ? params : [];
    var index = expr.index;
    if (typeof index !== 'number') {
      throw sqlError('參數缺少索引', 'PARAM');
    }
    var pos = index - ctx.paramBase;
    if (pos < 0 || pos >= list.length) {
      throw sqlError('缺少第 ' + (pos + 1) + ' 個參數值（共提供 ' + list.length + ' 個）',
        'PARAM');
    }
    var value = list[pos];
    return value === undefined ? null : value;
  }

  /* ================================================================
   * 約束檢查
   * ================================================================ */

  function frameForCheck(table, rowValues) {
    return frameForTableRow(table, table.name, rowValues);
  }

  /*
   * 檢查單列的 NOT NULL / CHECK / FOREIGN KEY（不含唯一性，
   * 唯一性需要與整表候選狀態比較，另行處理）。
   * evalExpr 在此檔案後段定義，函數宣告提升使此處可呼叫。
   */
  // pendingRows：同一敘述即將寫入同表的列（自我參照外鍵的父列可能在其中）
  function checkRowBasics(state, table, rowValues, ctx, pendingRows) {
    for (var i = 0; i < table.columns.length; i++) {
      var col = table.columns[i];
      if ((col.notNull || col.primaryKey) &&
          (rowValues[i] === null || rowValues[i] === undefined)) {
        throw errConstraint('欄位 ' + table.name + '.' + col.name + ' 不可為 NULL');
      }
    }
    var checks = checkExprsOf(table);
    if (checks.length > 0) {
      var checkCtx = childCtx(ctx, { frame: frameForCheck(table, rowValues) });
      for (var c = 0; c < checks.length; c++) {
        var result = evalExpr(checks[c].expr, checkCtx);
        if (result !== null && result !== undefined && !isTruthy(result)) {
          throw errConstraint('CHECK 約束不成立：' + exprToString(checks[c].expr) +
            '（資料表 ' + table.name + '）');
        }
      }
    }
    if (state.foreignKeysEnabled) {
      var fks = foreignKeysOf(table);
      for (var f = 0; f < fks.length; f++) {
        checkForeignKey(state, table, rowValues, fks[f], pendingRows);
      }
    }
  }

  function referencedColumnsOf(state, fk) {
    var parent = getTable(state, fk.references.table);
    if (!parent) {
      throw errUnknownTable(fk.references.table + '（外鍵參照）');
    }
    var cols = fk.references.columns;
    if (!cols || cols.length === 0) {
      cols = primaryKeyColumns(parent);
      if (cols.length === 0) {
        throw sqlError('外鍵參照的資料表 ' + parent.name + ' 沒有主鍵可參照', 'FK');
      }
    }
    cols.forEach(function (colName) {
      requireColumnIndex(parent, colName);
    });
    return { parent: parent, columns: cols };
  }

  function findParentRow(state, fk, childValues) {
    var ref = referencedColumnsOf(state, fk);
    var parent = ref.parent;
    // 優先走索引（主鍵/唯一欄位都有 implicit 索引）
    var indexes = indexesForTable(state, parent.name);
    for (var i = 0; i < indexes.length; i++) {
      var index = indexes[i];
      if (index.columns.length !== ref.columns.length) continue;
      var match = index.columns.every(function (c, pos) {
        return lower(c.name) === lower(ref.columns[pos]);
      });
      if (!match) continue;
      var rowids = indexLookupEqual(index, childValues);
      if (rowids.length === 0) return null;
      var pos = parent.rowids.indexOf(rowids[0]);
      return pos >= 0 ? { table: parent, rowIndex: pos, rowid: rowids[0] } : null;
    }
    for (var r = 0; r < parent.rows.length; r++) {
      var parentValues = rowValuesForColumns(parent, parent.rows[r], ref.columns);
      var equal = true;
      for (var k = 0; k < childValues.length; k++) {
        if (!valuesEqual(parentValues[k], childValues[k])) { equal = false; break; }
      }
      if (equal) return { table: parent, rowIndex: r, rowid: parent.rowids[r] };
    }
    return null;
  }

  function checkForeignKey(state, table, rowValues, fk, pendingRows) {
    var childValues = rowValuesForColumns(table, rowValues, fk.columns);
    if (hasNull(childValues)) return; // 任一欄 NULL 則不檢查（SQL 標準）
    var found = findParentRow(state, fk, childValues);
    if (!found && pendingRows &&
        lower(fk.references.table) === lower(table.name)) {
      // 父列可能在同一 INSERT 批次中（自我參照）
      var ref = referencedColumnsOf(state, fk);
      found = pendingRows.some(function (pending) {
        var parentValues = rowValuesForColumns(table, pending, ref.columns);
        return parentValues.every(function (v, i) {
          return valuesEqual(v, childValues[i]);
        });
      });
    }
    if (!found) {
      throw errConstraint('外鍵違反：' + table.name + '(' + fk.columns.join(', ') + ') = (' +
        childValues.map(describeValue).join(', ') + ') 在參照資料表 ' +
        fk.references.table + ' 中不存在');
    }
  }

  /*
   * 唯一性檢查：candidateRows 為「套用變更後的完整列集合」
   * （陣列，每列為值陣列），excludeRowids 不適用——呼叫端傳入最終狀態。
   * 回傳第一個衝突 {columns, values, rowIndex} 或 null。
   */
  function findUniqueConflict(table, candidateRows) {
    var sets = uniqueSetsOf(table);
    for (var s = 0; s < sets.length; s++) {
      var seen = new Map();
      for (var r = 0; r < candidateRows.length; r++) {
        var values = rowValuesForColumns(table, candidateRows[r], sets[s].columns);
        if (!sets[s].isPK && hasNull(values)) continue; // UNIQUE 允許複數 NULL
        var key = encodeKey(values);
        if (seen.has(key)) {
          return {
            columns: sets[s].columns,
            values: values,
            rowIndex: r,
            firstIndex: seen.get(key),
            isPK: sets[s].isPK
          };
        }
        seen.set(key, r);
      }
    }
    return null;
  }

  function uniqueConflictError(table, conflict) {
    var label = conflict.isPK ? '主鍵' : '唯一約束';
    return errConstraint(label + '重複：' + table.name + '(' +
      conflict.columns.join(', ') + ') = (' +
      conflict.values.map(describeValue).join(', ') + ') 已存在');
  }

  // 檢查宣告式 UNIQUE 索引（CREATE UNIQUE INDEX 建立的）
  function findUniqueIndexConflict(state, table, candidateRows) {
    var indexes = indexesForTable(state, table.name).filter(function (idx) {
      return idx.unique && !idx.implicit;
    });
    for (var i = 0; i < indexes.length; i++) {
      var cols = indexes[i].columns.map(function (c) { return c.name; });
      var seen = new Map();
      for (var r = 0; r < candidateRows.length; r++) {
        var values = rowValuesForColumns(table, candidateRows[r], cols);
        if (hasNull(values)) continue;
        var key = encodeKey(values);
        if (seen.has(key)) {
          return { index: indexes[i], columns: cols, values: values, rowIndex: r };
        }
        seen.set(key, r);
      }
    }
    return null;
  }

  /*
   * 刪除/更新父列前，找出所有參照它的子列。
   * 回傳 [{childTable, fk, rowIndexes:[...]}]
   */
  function findReferencingChildren(state, parentTable, parentRowValues, onlyColumns) {
    var results = [];
    state.tables.forEach(function (childTable) {
      var fks = foreignKeysOf(childTable);
      fks.forEach(function (fk) {
        if (lower(fk.references.table) !== lower(parentTable.name)) return;
        var ref = referencedColumnsOf(state, fk);
        if (onlyColumns) {
          var touches = ref.columns.some(function (c) {
            return onlyColumns.some(function (oc) { return lower(oc) === lower(c); });
          });
          if (!touches) return;
        }
        var parentValues = rowValuesForColumns(parentTable, parentRowValues, ref.columns);
        if (hasNull(parentValues)) return;
        var rowIndexes = [];
        for (var r = 0; r < childTable.rows.length; r++) {
          var childValues = rowValuesForColumns(childTable, childTable.rows[r], fk.columns);
          if (hasNull(childValues)) continue;
          var equal = true;
          for (var k = 0; k < parentValues.length; k++) {
            if (!valuesEqual(childValues[k], parentValues[k])) { equal = false; break; }
          }
          if (equal) rowIndexes.push(r);
        }
        if (rowIndexes.length > 0) {
          results.push({ childTable: childTable, fk: fk, rowIndexes: rowIndexes });
        }
      });
    });
    return results;
  }

  /* ================================================================
   * 運算式求值
   * ================================================================ */

  var SPECIAL_COLUMNS = {
    CURRENT_DATE: function () { return formatDate(new Date()); },
    CURRENT_TIME: function () { return formatTime(new Date()); },
    CURRENT_TIMESTAMP: function () { return formatDateTime(new Date()); },
    TRUE: function () { return 1; },
    FALSE: function () { return 0; }
  };

  function resolveColumnInFrame(frame, tableQualifier, columnName) {
    var matches = [];
    for (var i = 0; i < frame.sources.length; i++) {
      var source = frame.sources[i];
      if (tableQualifier) {
        if (lower(source.alias) !== lower(tableQualifier) &&
            lower(source.table) !== lower(tableQualifier)) {
          continue;
        }
      }
      for (var c = 0; c < source.columns.length; c++) {
        if (lower(source.columns[c]) === lower(columnName)) {
          matches.push({
            source: source,
            columnPos: c,
            value: source.values === null ? null : source.values[c]
          });
          break;
        }
      }
    }
    return matches;
  }

  function evalColumn(expr, ctx) {
    var name = expr.name;
    var qualifier = expr.table || null;

    if (!qualifier && ctx.preferAlias && ctx.aliasExprs &&
        ctx.aliasExprs.has(lower(name))) {
      return evalAlias(name, ctx);
    }

    var frames = [ctx.frame].concat(ctx.outerFrames || []);
    for (var f = 0; f < frames.length; f++) {
      var matches = resolveColumnInFrame(frames[f], qualifier, name);
      if (matches.length === 1) return matches[0].value;
      if (matches.length > 1) {
        if (qualifier) return matches[0].value;
        throw errAmbiguousColumn(name);
      }
      // 本層找不到才往外層（相關子查詢）找
      if (qualifier) {
        var qualifierExists = frames[f].sources.some(function (s) {
          return lower(s.alias) === lower(qualifier) ||
            lower(s.table) === lower(qualifier);
        });
        if (qualifierExists) {
          throw errUnknownColumn(qualifier + '.' + name);
        }
      }
    }

    if (!qualifier && ctx.aliasExprs && ctx.aliasExprs.has(lower(name))) {
      return evalAlias(name, ctx);
    }
    if (!qualifier && SPECIAL_COLUMNS[upper(name)]) {
      return SPECIAL_COLUMNS[upper(name)]();
    }
    throw errUnknownColumn(qualifier ? qualifier + '.' + name : name);
  }

  function evalAlias(name, ctx) {
    var key = lower(name);
    var guard = ctx.aliasGuard || new Set();
    if (guard.has(key)) {
      throw errUnknownColumn(name + '（別名循環參照）');
    }
    var nextGuard = new Set(guard);
    nextGuard.add(key);
    var aliasCtx = childCtx(ctx, {
      aliasExprs: ctx.aliasExprs,
      preferAlias: ctx.preferAlias,
      group: ctx.group,
      aliasGuard: nextGuard
    });
    return evalExpr(ctx.aliasExprs.get(key), aliasCtx);
  }

  function likeToRegExp(pattern, escapeChar) {
    var out = '^';
    for (var i = 0; i < pattern.length; i++) {
      var ch = pattern[i];
      if (escapeChar && ch === escapeChar && i + 1 < pattern.length) {
        i++;
        out += escapeRegExpChar(pattern[i]);
      } else if (ch === '%') {
        out += '[\\s\\S]*';
      } else if (ch === '_') {
        out += '[\\s\\S]';
      } else {
        out += escapeRegExpChar(ch);
      }
    }
    return new RegExp(out + '$', 'i');
  }

  function escapeRegExpChar(ch) {
    return '.+*?^${}()|[]\\'.indexOf(ch) >= 0 ? '\\' + ch : ch;
  }

  function globToRegExp(pattern) {
    var out = '^';
    for (var i = 0; i < pattern.length; i++) {
      var ch = pattern[i];
      if (ch === '*') {
        out += '[\\s\\S]*';
      } else if (ch === '?') {
        out += '[\\s\\S]';
      } else if (ch === '[') {
        var j = i + 1;
        if (pattern[j] === '^') j++;
        if (pattern[j] === ']') j++;
        while (j < pattern.length && pattern[j] !== ']') j++;
        if (j >= pattern.length) {
          out += '\\[';
        } else {
          var inner = pattern.slice(i + 1, j);
          if (inner[0] === '^') inner = '^' + inner.slice(1);
          out += '[' + inner.replace(/\\/g, '\\\\') + ']';
          i = j;
        }
      } else {
        out += escapeRegExpChar(ch);
      }
    }
    return new RegExp(out + '$');
  }

  function evalBinary(expr, ctx) {
    var op = upper(expr.op);
    var collate = expr.collate ? upper(expr.collate) : null;

    // 短路邏輯運算（三值）
    if (op === 'AND') {
      var la = triState(evalExpr(expr.left, ctx));
      if (la === false) return 0;
      var ra = triState(evalExpr(expr.right, ctx));
      if (ra === false) return 0;
      if (la === null || ra === null) return null;
      return 1;
    }
    if (op === 'OR') {
      var lo = triState(evalExpr(expr.left, ctx));
      if (lo === true) return 1;
      var ro = triState(evalExpr(expr.right, ctx));
      if (ro === true) return 1;
      if (lo === null || ro === null) return null;
      return 0;
    }

    var left = evalExpr(expr.left, ctx);
    var right = evalExpr(expr.right, ctx);

    switch (op) {
      case '||': {
        if (left === null || left === undefined ||
            right === null || right === undefined) return null;
        return valueToText(left) + valueToText(right);
      }
      case '+': case '-': case '*': case '/': case '%': {
        if (left === null || left === undefined ||
            right === null || right === undefined) return null;
        var a = toNumberLoose(left);
        var b = toNumberLoose(right);
        if (op === '+') return a + b;
        if (op === '-') return a - b;
        if (op === '*') return a * b;
        if (op === '/') {
          if (b === 0) return null; // 除以零 -> NULL（SQLite 風格）
          if (Number.isInteger(a) && Number.isInteger(b)) return Math.trunc(a / b);
          return a / b;
        }
        if (b === 0) return null;
        return a % b;
      }
      case '&': case '|': case '<<': case '>>': {
        if (left === null || left === undefined ||
            right === null || right === undefined) return null;
        var ia = Math.trunc(toNumberLoose(left));
        var ib = Math.trunc(toNumberLoose(right));
        if (op === '&') return ia & ib;
        if (op === '|') return ia | ib;
        if (op === '<<') return ia << ib;
        return ia >> ib;
      }
      case '=': case '==': case '!=': case '<>':
      case '<': case '<=': case '>': case '>=': {
        if (left === null || left === undefined ||
            right === null || right === undefined) return null;
        var cmp = compareValues(left, right, collate);
        if (op === '=' || op === '==') return cmp === 0 ? 1 : 0;
        if (op === '!=' || op === '<>') return cmp !== 0 ? 1 : 0;
        if (op === '<') return cmp < 0 ? 1 : 0;
        if (op === '<=') return cmp <= 0 ? 1 : 0;
        if (op === '>') return cmp > 0 ? 1 : 0;
        return cmp >= 0 ? 1 : 0;
      }
      case 'IS': case 'IS NOT': {
        var bothNull = (left === null || left === undefined) &&
          (right === null || right === undefined);
        var equal;
        if (bothNull) equal = true;
        else if (left === null || left === undefined ||
                 right === null || right === undefined) equal = false;
        else equal = compareValues(left, right, collate) === 0;
        return (op === 'IS' ? equal : !equal) ? 1 : 0;
      }
      case 'LIKE': case 'NOT LIKE': {
        if (left === null || left === undefined ||
            right === null || right === undefined) return null;
        var escapeChar = expr.escape ? valueToText(evalExpr(expr.escape, ctx)) : null;
        var matched = likeToRegExp(valueToText(right), escapeChar)
          .test(valueToText(left));
        return (op === 'LIKE' ? matched : !matched) ? 1 : 0;
      }
      case 'GLOB': case 'NOT GLOB': {
        if (left === null || left === undefined ||
            right === null || right === undefined) return null;
        var globMatched = globToRegExp(valueToText(right)).test(valueToText(left));
        return (op === 'GLOB' ? globMatched : !globMatched) ? 1 : 0;
      }
      default:
        throw sqlError('不支援的運算子：' + expr.op, 'OPERATOR');
    }
  }

  function evalUnary(expr, ctx) {
    var op = upper(expr.op);
    var value = evalExpr(expr.expr, ctx);
    if (op === 'NOT') {
      var t = triState(value);
      return t === null ? null : (t ? 0 : 1);
    }
    if (value === null || value === undefined) return null;
    if (op === '-') return -toNumberLoose(value);
    if (op === '+') return toNumberLoose(value);
    if (op === '~') return ~Math.trunc(toNumberLoose(value));
    throw sqlError('不支援的一元運算子：' + expr.op, 'OPERATOR');
  }

  function evalCase(expr, ctx) {
    var whens = expr.whens || [];
    if (expr.operand) {
      var operand = evalExpr(expr.operand, ctx);
      for (var i = 0; i < whens.length; i++) {
        var whenValue = evalExpr(whens[i].when, ctx);
        if (operand !== null && operand !== undefined &&
            whenValue !== null && whenValue !== undefined &&
            compareValues(operand, whenValue) === 0) {
          return evalExpr(whens[i].then, ctx);
        }
      }
    } else {
      for (var j = 0; j < whens.length; j++) {
        if (isTruthy(evalExpr(whens[j].when, ctx))) {
          return evalExpr(whens[j].then, ctx);
        }
      }
    }
    return expr.else ? evalExpr(expr.else, ctx) : null;
  }

  function evalIn(expr, ctx) {
    var value = evalExpr(expr.expr, ctx);
    var candidates = [];
    if (expr.subquery) {
      var result = executeSelect(expr.subquery, subqueryCtx(ctx));
      if (result.columns.length !== 1) {
        throw sqlError('IN 子查詢必須只回傳一個欄位', 'SUBQUERY');
      }
      candidates = result.rows.map(function (row) { return row[0]; });
    } else {
      var list = expr.list || [];
      for (var i = 0; i < list.length; i++) {
        candidates.push(evalExpr(list[i], ctx));
      }
    }
    var found = false;
    var sawNull = value === null || value === undefined;
    for (var c = 0; c < candidates.length; c++) {
      var candidate = candidates[c];
      if (candidate === null || candidate === undefined) {
        sawNull = true;
        continue;
      }
      if (!sawNull || (value !== null && value !== undefined)) {
        if (value !== null && value !== undefined &&
            compareValues(value, candidate) === 0) {
          found = true;
          break;
        }
      }
    }
    var outcome;
    if (found) outcome = 1;
    else if (sawNull) outcome = null;
    else outcome = 0;
    if (expr.negated) {
      return outcome === null ? null : (outcome === 1 ? 0 : 1);
    }
    return outcome;
  }

  function evalBetween(expr, ctx) {
    var value = evalExpr(expr.expr, ctx);
    var low = evalExpr(expr.low, ctx);
    var high = evalExpr(expr.high, ctx);
    var ge = (value === null || value === undefined || low === null || low === undefined)
      ? null : compareValues(value, low) >= 0;
    var le = (value === null || value === undefined || high === null || high === undefined)
      ? null : compareValues(value, high) <= 0;
    var outcome;
    if (ge === false || le === false) outcome = 0;
    else if (ge === null || le === null) outcome = null;
    else outcome = 1;
    if (expr.negated) {
      return outcome === null ? null : (outcome === 1 ? 0 : 1);
    }
    return outcome;
  }

  function subqueryCtx(ctx) {
    return childCtx(ctx, {
      frame: { sources: [] },
      outerFrames: [ctx.frame].concat(ctx.outerFrames || []),
      group: null,
      depth: ctx.depth + 1
    });
  }

  function evalScalarSubquery(expr, ctx) {
    var result = executeSelect(expr.select, subqueryCtx(ctx));
    if (result.rows.length === 0) return null;
    if (result.columns.length > 1) {
      throw sqlError('純量子查詢必須只回傳一個欄位', 'SUBQUERY');
    }
    return result.rows[0][0];
  }

  function evalExists(expr, ctx) {
    var select = expr.select;
    // 最佳化：無 UNION 時限制取一列即可判斷存在
    if (select && select.kind === 'select' && !(select.unions && select.unions.length)) {
      select = shallowCloneSelect(select);
      select.limit = 1;
      select.offset = null;
      select.orderBy = [];
    }
    var result = executeSelect(select, subqueryCtx(ctx));
    return result.rows.length > 0 ? 1 : 0;
  }

  function shallowCloneSelect(select) {
    var copy = {};
    for (var k in select) {
      if (hasOwn(select, k)) copy[k] = select[k];
    }
    return copy;
  }

  function evalCall(expr, ctx) {
    var name = upper(expr.name);
    if (expr.over) {
      throw sqlError('尚不支援視窗函數：' + name + '（OVER 子句）', 'UNSUPPORTED');
    }
    if (isAggregateCall(expr)) {
      if (!ctx.group) {
        throw sqlError('彙總函數 ' + name + ' 不能用在此處（WHERE 或一般運算式中）',
          'AGGREGATE');
      }
      return computeAggregate(expr, ctx);
    }
    var fn = lookupScalarFunction(name);
    if (!fn) {
      throw sqlError('找不到函數：' + name, 'UNKNOWN_FUNCTION');
    }
    var argExprs = expr.args || [];
    var args = new Array(argExprs.length);
    for (var i = 0; i < argExprs.length; i++) {
      args[i] = evalExpr(argExprs[i], ctx);
    }
    try {
      var value = fn(args, {
        db: ctx.state,
        state: ctx.state,
        params: ctx.params,
        star: !!expr.star,
        distinct: !!expr.distinct
      });
      return value === undefined ? null : value;
    } catch (err) {
      if (err && err.isSqlError) throw err;
      throw sqlError('函數 ' + name + ' 執行失敗：' +
        (err && err.message ? err.message : String(err)), 'FUNCTION');
    }
  }

  function computeAggregate(expr, ctx) {
    var name = upper(expr.name);
    var agg = lookupAggregateFunction(name);
    if (!agg) throw sqlError('找不到彙總函數：' + name, 'UNKNOWN_FUNCTION');
    var argExprs = expr.args || [];
    for (var a = 0; a < argExprs.length; a++) {
      if (containsAggregate(argExprs[a])) {
        throw sqlError('彙總函數不可巢狀使用：' + name, 'AGGREGATE');
      }
    }
    var frames = ctx.group.frames;
    var state = agg.impl.init();
    var seenDistinct = expr.distinct ? new Set() : null;
    for (var i = 0; i < frames.length; i++) {
      var rowCtx = childCtx(ctx, {
        frame: frames[i],
        group: null,
        aliasExprs: null
      });
      var args = new Array(argExprs.length);
      for (var j = 0; j < argExprs.length; j++) {
        args[j] = evalExpr(argExprs[j], rowCtx);
      }
      if (seenDistinct) {
        var key = encodeKey(args);
        if (seenDistinct.has(key)) continue;
        seenDistinct.add(key);
      }
      var stepped;
      if (agg.external) {
        // 外部契約：step(state, value, extraArgs)；COUNT(*) 傳入 1
        var aggValue = expr.star ? 1 : (args.length > 0 ? args[0] : 1);
        stepped = agg.impl.step(state, aggValue, args.slice(1));
      } else {
        stepped = agg.impl.step(state, args, {
          db: ctx.state,
          state: ctx.state,
          star: !!expr.star,
          distinct: !!expr.distinct
        });
      }
      if (stepped !== undefined) state = stepped;
    }
    var value = agg.impl.finalize(state, { db: ctx.state, state: ctx.state });
    return value === undefined ? null : value;
  }

  function evalExpr(expr, ctx) {
    if (!expr || typeof expr !== 'object') {
      throw errSyntax('運算式格式不正確');
    }
    if (ctx.depth > MAX_EXPR_DEPTH) {
      throw sqlError('運算式巢狀過深', 'DEPTH');
    }
    switch (expr.kind) {
      case 'literal':
        return literalValue(expr);
      case 'column':
        return evalColumn(expr, ctx);
      case 'star':
        throw errSyntax('* 不能作為一般運算式');
      case 'binary':
        return evalBinary(expr, ctx);
      case 'unary':
        return evalUnary(expr, ctx);
      case 'call':
        return evalCall(expr, ctx);
      case 'case':
        return evalCase(expr, ctx);
      case 'in':
        return evalIn(expr, ctx);
      case 'between':
        return evalBetween(expr, ctx);
      case 'isnull': {
        var v = evalExpr(expr.expr, ctx);
        var isNull = v === null || v === undefined;
        return (expr.negated ? !isNull : isNull) ? 1 : 0;
      }
      case 'subquery':
        return evalScalarSubquery(expr, ctx);
      case 'exists':
        return evalExists(expr, ctx);
      case 'cast':
        return castValue(evalExpr(expr.expr, ctx), normalizeDataType(expr.dataType));
      case 'param':
        return resolveParam(expr, ctx);
      case 'default':
        throw errSyntax('DEFAULT 只能用在 INSERT 的 VALUES 中');
      default:
        throw sqlError('不支援的運算式類型：' + expr.kind, 'UNSUPPORTED');
    }
  }

  /* ================================================================
   * 靜態欄位驗證（空表也要報未知欄位）
   * descriptors: [{alias, table, columns:[欄名]}]
   * ================================================================ */

  function descriptorHasQualifier(descriptors, qualifier) {
    return descriptors.some(function (d) {
      return lower(d.alias) === lower(qualifier) || lower(d.table) === lower(qualifier);
    });
  }

  function validateColumnRef(expr, descriptors, outerDescriptors, aliasNames) {
    var name = expr.name;
    var qualifier = expr.table || null;
    var scopes = [descriptors].concat(outerDescriptors || []);
    for (var s = 0; s < scopes.length; s++) {
      var scope = scopes[s];
      var matches = 0;
      for (var i = 0; i < scope.length; i++) {
        var d = scope[i];
        if (qualifier &&
            lower(d.alias) !== lower(qualifier) &&
            lower(d.table) !== lower(qualifier)) {
          continue;
        }
        for (var c = 0; c < d.columns.length; c++) {
          if (lower(d.columns[c]) === lower(name)) {
            matches++;
            break;
          }
        }
      }
      if (matches === 1) return;
      if (matches > 1) {
        if (qualifier) return;
        throw errAmbiguousColumn(name);
      }
      if (qualifier && descriptorHasQualifier(scope, qualifier)) {
        throw errUnknownColumn(qualifier + '.' + name);
      }
    }
    if (!qualifier && aliasNames && aliasNames.has(lower(name))) return;
    if (!qualifier && SPECIAL_COLUMNS[upper(name)]) return;
    throw errUnknownColumn(qualifier ? qualifier + '.' + name : name);
  }

  function validateExpr(expr, descriptors, outerDescriptors, aliasNames, ctx) {
    if (!expr || typeof expr !== 'object') return;
    switch (expr.kind) {
      case 'column':
        validateColumnRef(expr, descriptors, outerDescriptors, aliasNames);
        return;
      case 'star':
        if (expr.table && !descriptorHasQualifier(descriptors, expr.table)) {
          throw sqlError('找不到資料表或別名：' + expr.table, 'UNKNOWN_TABLE');
        }
        return;
      case 'subquery':
      case 'exists':
        validateSelect(expr.select, ctx,
          [descriptors].concat(outerDescriptors || []));
        return;
      case 'in':
        validateExpr(expr.expr, descriptors, outerDescriptors, aliasNames, ctx);
        (expr.list || []).forEach(function (item) {
          validateExpr(item, descriptors, outerDescriptors, aliasNames, ctx);
        });
        if (expr.subquery) {
          validateSelect(expr.subquery, ctx,
            [descriptors].concat(outerDescriptors || []));
        }
        return;
      case 'call': {
        var name = upper(expr.name);
        if (!isAggregateCall(expr) && !lookupScalarFunction(name)) {
          throw sqlError('找不到函數：' + name, 'UNKNOWN_FUNCTION');
        }
        (expr.args || []).forEach(function (arg) {
          validateExpr(arg, descriptors, outerDescriptors, aliasNames, ctx);
        });
        return;
      }
      default: {
        var keys = ['left', 'right', 'expr', 'operand', 'low', 'high', 'else'];
        keys.forEach(function (k) {
          if (expr[k]) validateExpr(expr[k], descriptors, outerDescriptors, aliasNames, ctx);
        });
        (expr.list || []).forEach(function (item) {
          validateExpr(item, descriptors, outerDescriptors, aliasNames, ctx);
        });
        (expr.whens || []).forEach(function (w) {
          validateExpr(w.when, descriptors, outerDescriptors, aliasNames, ctx);
          validateExpr(w.then, descriptors, outerDescriptors, aliasNames, ctx);
        });
        if (expr.escape && typeof expr.escape === 'object') {
          validateExpr(expr.escape, descriptors, outerDescriptors, aliasNames, ctx);
        }
      }
    }
  }

  /* ================================================================
   * FROM 解析與 JOIN
   * ================================================================ */

  function normalizeJoinType(raw) {
    var t = lower(raw || 'inner').replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim();
    if (t === 'inner' || t === 'join' || t === '') return 'inner';
    if (t === 'left' || t === 'left outer') return 'left';
    if (t === 'right' || t === 'right outer') return 'right';
    if (t === 'full' || t === 'full outer') return 'full';
    if (t === 'cross') return 'cross';
    throw sqlError('不支援的 JOIN 類型：' + raw, 'UNSUPPORTED');
  }

  function dedupeColumnNames(names) {
    var seen = new Map();
    return names.map(function (name) {
      var key = lower(name);
      var count = seen.get(key) || 0;
      seen.set(key, count + 1);
      return count === 0 ? name : name + '_' + (count + 1);
    });
  }

  /*
   * 解析單一來源（資料表 / VIEW / CTE / 子查詢）為
   * {descriptor, frames, baseTable|null}
   * baseTable 非 null 時表示可走索引的實體表。
   */
  function resolveSource(source, ctx) {
    var state = ctx.state;
    if (source.subquery) {
      var alias = source.alias;
      if (!alias) throw errSyntax('FROM 子查詢必須有別名');
      var result = executeSelect(source.subquery, childCtx(ctx, {
        frame: { sources: [] },
        depth: ctx.depth + 1
      }));
      var columns = dedupeColumnNames(result.columns.slice());
      var descriptor = { alias: alias, table: alias, columns: columns };
      var frames = result.rows.map(function (row) {
        return {
          sources: [{
            alias: alias, table: alias, columns: columns, values: row.slice()
          }]
        };
      });
      return { descriptor: descriptor, frames: frames, baseTable: null, kind: 'subquery' };
    }

    var name = source.table;
    if (!name) throw errSyntax('FROM 缺少資料表名稱');
    var sourceAlias = source.alias || name;

    if (ctx.ctes && ctx.ctes.has(lower(name))) {
      var cte = ctx.ctes.get(lower(name));
      var cteColumns = dedupeColumnNames(cte.columns.slice());
      var cteDescriptor = { alias: sourceAlias, table: name, columns: cteColumns };
      var cteFrames = cte.rows.map(function (row) {
        return {
          sources: [{
            alias: sourceAlias, table: name, columns: cteColumns, values: row.slice()
          }]
        };
      });
      return { descriptor: cteDescriptor, frames: cteFrames, baseTable: null, kind: 'cte' };
    }

    var view = getView(state, name);
    if (view && !getTable(state, name)) {
      var viewResult = executeSelect(view.select, childCtx(ctx, {
        frame: { sources: [] },
        depth: ctx.depth + 1
      }));
      var viewColumns = dedupeColumnNames(viewResult.columns.slice());
      var viewDescriptor = { alias: sourceAlias, table: name, columns: viewColumns };
      var viewFrames = viewResult.rows.map(function (row) {
        return {
          sources: [{
            alias: sourceAlias, table: name, columns: viewColumns, values: row.slice()
          }]
        };
      });
      return { descriptor: viewDescriptor, frames: viewFrames, baseTable: null, kind: 'view' };
    }

    var table = getTable(state, name);
    if (!table) throw errUnknownTable(name);
    var tableColumns = table.columns.map(function (c) { return c.name; });
    var tableDescriptor = { alias: sourceAlias, table: table.name, columns: tableColumns };
    var tableFrames = table.rows.map(function (row) {
      return {
        sources: [{
          alias: sourceAlias, table: table.name, columns: tableColumns, values: row
        }]
      };
    });
    return {
      descriptor: tableDescriptor,
      frames: tableFrames,
      baseTable: table,
      kind: 'table'
    };
  }

  // 只取 descriptor 不執行（驗證與規劃用）；子查詢/VIEW/CTE 需要欄位資訊
  function describeSource(source, ctx) {
    if (source.subquery) {
      if (!source.alias) throw errSyntax('FROM 子查詢必須有別名');
      return {
        alias: source.alias, table: source.alias,
        columns: dedupeColumnNames(selectOutputColumns(source.subquery, ctx))
      };
    }
    var name = source.table;
    if (!name) throw errSyntax('FROM 缺少資料表名稱');
    var alias = source.alias || name;
    if (ctx.ctes && ctx.ctes.has(lower(name))) {
      return {
        alias: alias, table: name,
        columns: dedupeColumnNames(ctx.ctes.get(lower(name)).columns.slice())
      };
    }
    var table = getTable(ctx.state, name);
    if (table) {
      return {
        alias: alias, table: table.name,
        columns: table.columns.map(function (c) { return c.name; })
      };
    }
    var view = getView(ctx.state, name);
    if (view) {
      return {
        alias: alias, table: name,
        columns: dedupeColumnNames(selectOutputColumns(view.select, ctx))
      };
    }
    throw errUnknownTable(name);
  }

  function fromDescriptors(from, ctx) {
    if (!from) return [];
    var descriptors = [describeSource(from, ctx)];
    (from.joins || []).forEach(function (join) {
      descriptors.push(describeSource(join, ctx));
    });
    return descriptors;
  }

  function splitConjuncts(expr) {
    if (!expr) return [];
    if (expr.kind === 'binary' && upper(expr.op) === 'AND') {
      return splitConjuncts(expr.left).concat(splitConjuncts(expr.right));
    }
    return [expr];
  }

  function exprReferencesOnly(expr, allowedAliases) {
    var refs = collectColumnRefs(expr);
    for (var i = 0; i < refs.length; i++) {
      if (!refs[i].table) return false; // 無限定欄位無法確定歸屬
      var ok = allowedAliases.some(function (a) {
        return lower(a) === lower(refs[i].table);
      });
      if (!ok) return false;
    }
    return true;
  }

  function exprHasNoColumnRefs(expr) {
    return collectColumnRefs(expr).length === 0 &&
      !containsSubquery(expr);
  }

  function containsSubquery(expr) {
    if (!expr || typeof expr !== 'object') return false;
    if (expr.kind === 'subquery' || expr.kind === 'exists') return true;
    if (expr.kind === 'in' && expr.subquery) return true;
    var keys = ['left', 'right', 'expr', 'operand', 'low', 'high', 'else'];
    for (var i = 0; i < keys.length; i++) {
      if (expr[keys[i]] && containsSubquery(expr[keys[i]])) return true;
    }
    var lists = ['args', 'list'];
    for (var j = 0; j < lists.length; j++) {
      var list = expr[lists[j]] || [];
      for (var k = 0; k < list.length; k++) {
        if (containsSubquery(list[k])) return true;
      }
    }
    return false;
  }

  /*
   * 找出 ON 條件中「右表索引欄位 = 左側運算式」的等值條件，
   * 供索引查找連接使用。回傳 {index, columnPos, leftExpr, conjunct} 或 null。
   */
  function findJoinIndexCondition(state, rightResolved, leftDescriptors, onExpr) {
    if (!rightResolved.baseTable || !onExpr) return null;
    var table = rightResolved.baseTable;
    var rightAlias = rightResolved.descriptor.alias;
    var leftAliases = [];
    leftDescriptors.forEach(function (d) {
      leftAliases.push(d.alias);
      leftAliases.push(d.table);
    });
    var conjuncts = splitConjuncts(onExpr);
    for (var i = 0; i < conjuncts.length; i++) {
      var conjunct = conjuncts[i];
      if (conjunct.kind !== 'binary' || upper(conjunct.op) !== '=') continue;
      var sides = [
        { columnSide: conjunct.left, otherSide: conjunct.right },
        { columnSide: conjunct.right, otherSide: conjunct.left }
      ];
      for (var s = 0; s < sides.length; s++) {
        var colExpr = sides[s].columnSide;
        var other = sides[s].otherSide;
        if (colExpr.kind !== 'column') continue;
        if (colExpr.table &&
            lower(colExpr.table) !== lower(rightAlias) &&
            lower(colExpr.table) !== lower(table.name)) continue;
        if (!colExpr.table && columnIndex(table, colExpr.name) < 0) continue;
        if (!exprReferencesOnly(other, leftAliases) &&
            !exprHasNoColumnRefs(other)) continue;
        var indexes = indexesForTable(state, table.name);
        for (var x = 0; x < indexes.length; x++) {
          if (lower(indexes[x].columns[0].name) === lower(colExpr.name)) {
            return {
              index: indexes[x],
              columnName: colExpr.name,
              leftExpr: other,
              conjunct: conjunct
            };
          }
        }
      }
    }
    return null;
  }

  /*
   * 找出 ON 中可雜湊的等值條件：左運算式只參照左側、右運算式只參照右側。
   */
  function findHashJoinConditions(leftDescriptors, rightDescriptor, onExpr) {
    if (!onExpr) return null;
    var leftAliases = [];
    leftDescriptors.forEach(function (d) {
      leftAliases.push(d.alias);
      leftAliases.push(d.table);
    });
    var rightAliases = [rightDescriptor.alias, rightDescriptor.table];
    var conditions = [];
    var conjuncts = splitConjuncts(onExpr);
    for (var i = 0; i < conjuncts.length; i++) {
      var conjunct = conjuncts[i];
      if (conjunct.kind !== 'binary' || upper(conjunct.op) !== '=') continue;
      if (exprReferencesOnly(conjunct.left, leftAliases) &&
          exprReferencesOnly(conjunct.right, rightAliases)) {
        conditions.push({ leftExpr: conjunct.left, rightExpr: conjunct.right });
      } else if (exprReferencesOnly(conjunct.right, leftAliases) &&
                 exprReferencesOnly(conjunct.left, rightAliases)) {
        conditions.push({ leftExpr: conjunct.right, rightExpr: conjunct.left });
      }
    }
    return conditions.length > 0 ? conditions : null;
  }

  /*
   * 執行一個 JOIN 步驟。
   * left: {descriptors, frames}，join: AST join 節點。
   * 回傳 {descriptors, frames, strategy}
   */
  function executeJoin(left, join, ctx) {
    var joinType = normalizeJoinType(join.joinType);
    var right = resolveSource(join, ctx);
    var descriptors = left.descriptors.concat([right.descriptor]);
    var onExpr = join.on || null;

    if (onExpr) {
      validateExpr(onExpr, descriptors, outerDescriptorsOf(ctx), null, ctx);
      if (containsAggregate(onExpr)) {
        throw sqlError('JOIN 的 ON 子句不能使用彙總函數', 'AGGREGATE');
      }
    }
    if (joinType === 'cross' && onExpr) joinType = 'inner';

    var frames = [];
    var strategy = '巢狀迴圈連接';

    var indexCondition = (joinType === 'inner' || joinType === 'left')
      ? findJoinIndexCondition(ctx.state, right, left.descriptors, onExpr)
      : null;

    if (indexCondition && right.baseTable) {
      strategy = '索引查找連接（使用索引 ' + indexCondition.index.name + ' ON ' +
        right.baseTable.name + '(' + indexCondition.columnName + ')）';
      var table = right.baseTable;
      var rowidToPos = new Map();
      table.rowids.forEach(function (rowid, pos) { rowidToPos.set(rowid, pos); });
      var colPos = columnIndex(table, indexCondition.columnName);
      var colDef = table.columns[colPos];
      left.frames.forEach(function (leftFrame) {
        var leftCtx = childCtx(ctx, { frame: leftFrame });
        var probeValue = evalExpr(indexCondition.leftExpr, leftCtx);
        var matched = false;
        if (probeValue !== null && probeValue !== undefined) {
          var coerced;
          try {
            coerced = coerceForColumn(probeValue, colDef.dataType, colDef.name);
          } catch (err) {
            coerced = probeValue;
          }
          var rowids = indexLookupEqual(indexCondition.index, [coerced]);
          rowids.forEach(function (rowid) {
            var pos = rowidToPos.get(rowid);
            if (pos === undefined) return;
            var rightFrame = {
              sources: [{
                alias: right.descriptor.alias,
                table: table.name,
                columns: right.descriptor.columns,
                values: table.rows[pos]
              }]
            };
            var combined = mergeFrames(leftFrame, rightFrame);
            if (!onExpr || isTruthy(evalExpr(onExpr, childCtx(ctx, { frame: combined })))) {
              frames.push(combined);
              matched = true;
            }
          });
        }
        if (!matched && joinType === 'left') {
          frames.push(mergeFrames(leftFrame,
            { sources: [nullSource(right.descriptor)] }));
        }
      });
      return { descriptors: descriptors, frames: frames, strategy: strategy };
    }

    var hashConditions = joinType === 'inner'
      ? findHashJoinConditions(left.descriptors, right.descriptor, onExpr)
      : null;

    if (hashConditions && right.frames.length > 8) {
      strategy = '雜湊連接';
      var hash = new Map();
      right.frames.forEach(function (rightFrame) {
        var rightCtx = childCtx(ctx, { frame: rightFrame });
        var keyValues = hashConditions.map(function (cond) {
          return evalExpr(cond.rightExpr, rightCtx);
        });
        if (hasNull(keyValues)) return;
        var key = encodeKey(keyValues);
        var bucket = hash.get(key);
        if (!bucket) {
          bucket = [];
          hash.set(key, bucket);
        }
        bucket.push(rightFrame);
      });
      left.frames.forEach(function (leftFrame) {
        var leftCtx = childCtx(ctx, { frame: leftFrame });
        var keyValues = hashConditions.map(function (cond) {
          return evalExpr(cond.leftExpr, leftCtx);
        });
        if (hasNull(keyValues)) return;
        var bucket = hash.get(encodeKey(keyValues));
        if (!bucket) return;
        bucket.forEach(function (rightFrame) {
          var combined = mergeFrames(leftFrame, rightFrame);
          if (!onExpr || isTruthy(evalExpr(onExpr, childCtx(ctx, { frame: combined })))) {
            frames.push(combined);
          }
        });
      });
      return { descriptors: descriptors, frames: frames, strategy: strategy };
    }

    // 一般巢狀迴圈（含 left/right/full/cross）
    var rightMatched = new Array(right.frames.length).fill(false);
    left.frames.forEach(function (leftFrame) {
      var matched = false;
      right.frames.forEach(function (rightFrame, rightPos) {
        var combined = mergeFrames(leftFrame, rightFrame);
        var passes = !onExpr ||
          isTruthy(evalExpr(onExpr, childCtx(ctx, { frame: combined })));
        if (passes) {
          frames.push(combined);
          matched = true;
          rightMatched[rightPos] = true;
        }
      });
      if (!matched && (joinType === 'left' || joinType === 'full')) {
        frames.push(mergeFrames(leftFrame,
          { sources: [nullSource(right.descriptor)] }));
      }
    });
    if (joinType === 'right' || joinType === 'full') {
      var leftNullSources = left.descriptors.map(nullSource);
      right.frames.forEach(function (rightFrame, rightPos) {
        if (!rightMatched[rightPos]) {
          frames.push({
            sources: leftNullSources.concat(rightFrame.sources)
          });
        }
      });
    }
    if (joinType === 'cross') strategy = '交叉連接';
    return { descriptors: descriptors, frames: frames, strategy: strategy };
  }

  function outerDescriptorsOf(ctx) {
    return (ctx.outerFrames || []).map(descriptorOfFrame);
  }

  /*
   * 解析 FROM（含所有 JOIN）為 {descriptors, frames, strategies, baseSource}
   * baseSource 僅在單一實體表且無 JOIN 時非 null（供索引掃描最佳化）。
   */
  function resolveFrom(from, ctx) {
    if (!from) {
      return {
        descriptors: [],
        frames: [{ sources: [] }],
        strategies: [],
        baseSource: null
      };
    }
    var first = resolveSource(from, ctx);
    var current = { descriptors: [first.descriptor], frames: first.frames };
    var strategies = [];
    var joins = from.joins || [];
    for (var i = 0; i < joins.length; i++) {
      var joined = executeJoin(current, joins[i], ctx);
      strategies.push(joined.strategy);
      current = { descriptors: joined.descriptors, frames: joined.frames };
    }
    return {
      descriptors: current.descriptors,
      frames: current.frames,
      strategies: strategies,
      baseSource: joins.length === 0 && first.baseTable ? first : null,
      firstKind: first.kind
    };
  }

  /* ================================================================
   * WHERE 索引掃描規劃
   *
   * 從 AND 連接詞中找出可用索引的條件：
   *   欄位 = 常數（等值前綴）、欄位 </<=/>/>= 常數（範圍）、
   *   欄位 BETWEEN、欄位 IN (常數清單)、欄位 IS NULL。
   * 常數 = 不參照本表欄位的運算式（字面值、參數、純量子查詢…）。
   * 選出等值前綴最長、其次有範圍條件的索引實際執行查找；
   * 之後仍套用完整 WHERE，保證語意正確。
   * ================================================================ */

  function constantValue(expr, ctx, tableAlias, tableName) {
    var refs = collectColumnRefs(expr);
    for (var i = 0; i < refs.length; i++) {
      if (!refs[i].table ||
          lower(refs[i].table) === lower(tableAlias) ||
          lower(refs[i].table) === lower(tableName)) {
        return { ok: false };
      }
    }
    try {
      return { ok: true, value: evalExpr(expr, ctx) };
    } catch (err) {
      return { ok: false };
    }
  }

  function columnSideOf(conjunct, table, alias) {
    // 回傳 {columnName, otherExpr, flipped} 或 null
    if (conjunct.kind !== 'binary') return null;
    var sides = [
      { col: conjunct.left, other: conjunct.right, flipped: false },
      { col: conjunct.right, other: conjunct.left, flipped: true }
    ];
    for (var i = 0; i < sides.length; i++) {
      var col = sides[i].col;
      if (col.kind !== 'column') continue;
      if (col.table &&
          lower(col.table) !== lower(alias) &&
          lower(col.table) !== lower(table.name)) continue;
      if (columnIndex(table, col.name) < 0) continue;
      return {
        columnName: table.columns[columnIndex(table, col.name)].name,
        otherExpr: sides[i].other,
        flipped: sides[i].flipped
      };
    }
    return null;
  }

  var FLIP_OP = { '<': '>', '<=': '>=', '>': '<', '>=': '<=', '=': '=' };

  function analyzeIndexConditions(state, table, alias, whereExpr, ctx) {
    var conjuncts = splitConjuncts(whereExpr);
    var equalities = new Map(); // 小寫欄名 -> [值]
    var ranges = new Map();     // 小寫欄名 -> [{op, value}]
    var inLists = new Map();    // 小寫欄名 -> [值...]
    var nullColumns = new Set();

    conjuncts.forEach(function (conjunct) {
      if (conjunct.kind === 'binary') {
        var op = upper(conjunct.op);
        if (op === '=' || op === '<' || op === '<=' || op === '>' || op === '>=') {
          var side = columnSideOf(conjunct, table, alias);
          if (!side) return;
          var constant = constantValue(side.otherExpr, ctx, alias, table.name);
          if (!constant.ok || constant.value === null || constant.value === undefined) return;
          var colDef = table.columns[columnIndex(table, side.columnName)];
          var value;
          try {
            value = coerceForColumn(constant.value, colDef.dataType, colDef.name);
          } catch (err) {
            return;
          }
          var effectiveOp = side.flipped ? FLIP_OP[op] : op;
          var key = lower(side.columnName);
          if (effectiveOp === '=') {
            if (!equalities.has(key)) equalities.set(key, []);
            equalities.get(key).push(value);
          } else {
            if (!ranges.has(key)) ranges.set(key, []);
            ranges.get(key).push({ op: effectiveOp, value: value });
          }
          return;
        }
      }
      if (conjunct.kind === 'between' && !conjunct.negated &&
          conjunct.expr.kind === 'column') {
        var col = conjunct.expr;
        if (col.table && lower(col.table) !== lower(alias) &&
            lower(col.table) !== lower(table.name)) return;
        if (columnIndex(table, col.name) < 0) return;
        var low = constantValue(conjunct.low, ctx, alias, table.name);
        var high = constantValue(conjunct.high, ctx, alias, table.name);
        if (!low.ok || !high.ok) return;
        var bKey = lower(col.name);
        if (!ranges.has(bKey)) ranges.set(bKey, []);
        ranges.get(bKey).push({ op: '>=', value: low.value });
        ranges.get(bKey).push({ op: '<=', value: high.value });
        return;
      }
      if (conjunct.kind === 'in' && !conjunct.negated && !conjunct.subquery &&
          conjunct.expr.kind === 'column') {
        var inCol = conjunct.expr;
        if (inCol.table && lower(inCol.table) !== lower(alias) &&
            lower(inCol.table) !== lower(table.name)) return;
        if (columnIndex(table, inCol.name) < 0) return;
        var values = [];
        var allConstant = true;
        (conjunct.list || []).forEach(function (item) {
          var c = constantValue(item, ctx, alias, table.name);
          if (!c.ok) allConstant = false;
          else values.push(c.value);
        });
        if (allConstant) inLists.set(lower(inCol.name), values);
        return;
      }
      if (conjunct.kind === 'isnull' && !conjunct.negated &&
          conjunct.expr.kind === 'column') {
        var nullCol = conjunct.expr;
        if (columnIndex(table, nullCol.name) >= 0) {
          nullColumns.add(lower(nullCol.name));
        }
      }
    });

    return {
      equalities: equalities,
      ranges: ranges,
      inLists: inLists,
      nullColumns: nullColumns
    };
  }

  /*
   * 為單表查詢挑選最佳索引掃描計畫。
   * 回傳 {index, prefixValues, rangeColumnPos, rangeConditions,
   *       inValues|null, nullScan, detail} 或 null（全表掃描）。
   */
  function planIndexScan(state, table, alias, whereExpr, ctx) {
    if (!whereExpr) return null;
    var conditions = analyzeIndexConditions(state, table, alias, whereExpr, ctx);
    var indexes = indexesForTable(state, table.name);
    var best = null;
    var bestScore = -1;

    indexes.forEach(function (index) {
      var prefixValues = [];
      var pos = 0;
      while (pos < index.columns.length) {
        var key = lower(index.columns[pos].name);
        var eq = conditions.equalities.get(key);
        if (eq && eq.length > 0) {
          prefixValues.push(eq[0]);
          pos++;
        } else {
          break;
        }
      }
      var rangeConditions = null;
      var inValues = null;
      var nullScan = false;
      if (pos < index.columns.length) {
        var nextKey = lower(index.columns[pos].name);
        if (conditions.ranges.has(nextKey)) {
          rangeConditions = conditions.ranges.get(nextKey);
        } else if (prefixValues.length === pos && conditions.inLists.has(nextKey) &&
                   pos === 0) {
          inValues = conditions.inLists.get(nextKey);
        } else if (conditions.nullColumns.has(nextKey)) {
          nullScan = true;
        }
      }
      var usable = prefixValues.length > 0 || rangeConditions || inValues || nullScan;
      if (!usable) return;
      var score = prefixValues.length * 10 +
        (rangeConditions ? 5 : 0) + (inValues ? 4 : 0) + (nullScan ? 3 : 0) +
        (index.unique && prefixValues.length === index.columns.length ? 2 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = {
          index: index,
          prefixValues: prefixValues,
          rangeColumnPos: pos,
          rangeConditions: rangeConditions,
          inValues: inValues,
          nullScan: nullScan
        };
      }
    });

    if (best) {
      var usedColumns = best.index.columns
        .slice(0, Math.max(best.prefixValues.length,
          best.rangeConditions || best.inValues || best.nullScan
            ? best.rangeColumnPos + 1 : best.prefixValues.length))
        .map(function (c) { return c.name; });
      best.detail = '使用索引 ' + best.index.name + ' ON ' + table.name +
        '(' + usedColumns.join(', ') + ')';
      best.usedColumns = usedColumns;
    }
    return best;
  }

  function executeIndexScan(plan, table) {
    var index = plan.index;
    var rowids;
    if (plan.inValues) {
      var seen = new Set();
      rowids = [];
      plan.inValues.forEach(function (value) {
        if (value === null || value === undefined) return;
        indexLookupEqual(index, [value]).forEach(function (rowid) {
          if (!seen.has(rowid)) {
            seen.add(rowid);
            rowids.push(rowid);
          }
        });
      });
      return rowids;
    }
    if (plan.nullScan && !plan.rangeConditions) {
      var prefix = plan.prefixValues.concat([null]);
      return indexLookupEqual(index, prefix);
    }
    if (plan.rangeConditions) {
      return indexLookupRange(index, plan.prefixValues,
        plan.rangeColumnPos, plan.rangeConditions);
    }
    return indexLookupEqual(index, plan.prefixValues);
  }

  function framesForRowids(table, alias, rowids) {
    var rowidToPos = new Map();
    table.rowids.forEach(function (rowid, pos) { rowidToPos.set(rowid, pos); });
    var columns = table.columns.map(function (c) { return c.name; });
    var frames = [];
    rowids.forEach(function (rowid) {
      var pos = rowidToPos.get(rowid);
      if (pos === undefined) return;
      frames.push({
        sources: [{
          alias: alias, table: table.name, columns: columns, values: table.rows[pos]
        }]
      });
    });
    return frames;
  }

  /* ================================================================
   * SELECT 執行
   * ================================================================ */

  function normalizeSelectColumns(select) {
    var columns = select.columns || [];
    return columns.map(function (item) {
      if (item && item.kind) return { expr: item, alias: null };
      return { expr: item.expr, alias: item.alias || null };
    });
  }

  function selectOutputColumns(select, ctx) {
    if (!select) return [];
    if (select.kind === 'with') {
      return selectOutputColumns(select.statement, ctx);
    }
    var descriptors = [];
    try {
      descriptors = fromDescriptors(select.from, ctx);
    } catch (err) {
      descriptors = [];
    }
    var names = [];
    normalizeSelectColumns(select).forEach(function (item) {
      if (item.expr.kind === 'star') {
        descriptors.forEach(function (d) {
          if (item.expr.table &&
              lower(d.alias) !== lower(item.expr.table) &&
              lower(d.table) !== lower(item.expr.table)) return;
          d.columns.forEach(function (c) { names.push(c); });
        });
      } else {
        names.push(item.alias ||
          (item.expr.kind === 'column' ? item.expr.name : exprToString(item.expr)));
      }
    });
    return names;
  }

  function validateSelect(select, ctx, outerDescriptors) {
    if (!select) return;
    if (select.kind === 'with') {
      var cteCtx = childCtx(ctx, { ctes: new Map(ctx.ctes) });
      (select.ctes || []).forEach(function (cte) {
        validateSelect(cte.select, cteCtx, outerDescriptors);
        var columns = cte.columns && cte.columns.length > 0
          ? cte.columns
          : selectOutputColumns(cte.select, cteCtx);
        cteCtx.ctes.set(lower(cte.name), { columns: columns, rows: [] });
      });
      validateSelect(select.statement, cteCtx, outerDescriptors);
      return;
    }
    var descriptors = fromDescriptors(select.from, ctx);
    var aliasNames = new Set();
    normalizeSelectColumns(select).forEach(function (item) {
      if (item.alias) aliasNames.add(lower(item.alias));
    });
    var outer = outerDescriptors || outerDescriptorsOf(ctx);

    (select.from && select.from.joins || []).forEach(function (join) {
      if (join.on) validateExpr(join.on, descriptors, outer, null, ctx);
    });
    if (select.where) validateExpr(select.where, descriptors, outer, null, ctx);
    normalizeSelectColumns(select).forEach(function (item) {
      validateExpr(item.expr, descriptors, outer, null, ctx);
    });
    (select.groupBy || []).forEach(function (expr) {
      validateExpr(expr, descriptors, outer, aliasNames, ctx);
    });
    if (select.having) {
      validateExpr(select.having, descriptors, outer, aliasNames, ctx);
    }
    (select.orderBy || []).forEach(function (item) {
      var expr = item && item.expr ? item.expr : item;
      if (expr && expr.kind === 'literal' && typeof literalValue(expr) === 'number') return;
      validateExpr(expr, descriptors, outer, aliasNames, ctx);
    });
    (select.unions || []).forEach(function (union) {
      validateSelect(union.select, ctx, outerDescriptors);
    });
  }

  function expandSelectColumns(select, descriptors) {
    var expanded = [];
    normalizeSelectColumns(select).forEach(function (item) {
      if (item.expr.kind === 'star') {
        var matchedAny = false;
        descriptors.forEach(function (d) {
          if (item.expr.table &&
              lower(d.alias) !== lower(item.expr.table) &&
              lower(d.table) !== lower(item.expr.table)) return;
          matchedAny = true;
          d.columns.forEach(function (columnName) {
            expanded.push({
              expr: { kind: 'column', table: d.alias, name: columnName },
              alias: columnName
            });
          });
        });
        if (!matchedAny) {
          throw sqlError('找不到資料表或別名：' + item.expr.table, 'UNKNOWN_TABLE');
        }
      } else {
        expanded.push(item);
      }
    });
    return expanded;
  }

  function outputColumnNames(expanded) {
    return expanded.map(function (item) {
      if (item.alias) return item.alias;
      if (item.expr.kind === 'column') return item.expr.name;
      return exprToString(item.expr);
    });
  }

  function evaluateLimitValue(raw, ctx, label) {
    if (raw === null || raw === undefined) return null;
    var value;
    if (typeof raw === 'number') value = raw;
    else if (typeof raw === 'object' && raw.kind) value = evalExpr(raw, ctx);
    else value = toNumberStrict(raw);
    if (value === null || value === undefined) {
      throw errType(label + ' 需要整數');
    }
    return Math.trunc(toNumberLoose(value));
  }

  function normalizeLimitOffset(select, ctx) {
    var limit = null;
    var offset = 0;
    if (select.limit !== null && select.limit !== undefined) {
      if (typeof select.limit === 'object' && !select.limit.kind &&
          (select.limit.count !== undefined || select.limit.offset !== undefined)) {
        limit = evaluateLimitValue(select.limit.count, ctx, 'LIMIT');
        offset = evaluateLimitValue(select.limit.offset, ctx, 'OFFSET') || 0;
      } else {
        limit = evaluateLimitValue(select.limit, ctx, 'LIMIT');
      }
    }
    if (select.offset !== null && select.offset !== undefined) {
      offset = evaluateLimitValue(select.offset, ctx, 'OFFSET') || 0;
    }
    if (offset < 0) offset = 0;
    if (limit !== null && limit < 0) limit = null; // SQLite：負數 LIMIT 表示無上限
    return { limit: limit, offset: offset };
  }

  /*
   * 單一 SELECT 核心（不含 UNION/CTE 包裝）：
   * FROM -> WHERE -> GROUP BY/彙總 -> HAVING -> 投影 -> DISTINCT
   * -> ORDER BY -> LIMIT/OFFSET。
   * options.deferOrderLimit：UNION 情境下把排序/限制留給複合查詢。
   */
  function executeSelectCore(select, ctx, options) {
    options = options || {};
    var state = ctx.state;
    var from = select.from || null;

    var resolved;
    var indexPlan = null;
    var scanDetail = null;

    // 單表 + WHERE：嘗試索引掃描
    var singleTable = null;
    var singleAlias = null;
    if (from && !from.subquery && from.table &&
        !(from.joins && from.joins.length > 0) &&
        !(ctx.ctes && ctx.ctes.has(lower(from.table))) &&
        getTable(state, from.table)) {
      singleTable = getTable(state, from.table);
      singleAlias = from.alias || from.table;
    }

    if (singleTable && select.where) {
      var descriptorsForValidation = fromDescriptors(from, ctx);
      validateExpr(select.where, descriptorsForValidation,
        outerDescriptorsOf(ctx), null, ctx);
      indexPlan = planIndexScan(state, singleTable, singleAlias, select.where, ctx);
    }

    if (indexPlan) {
      var rowids = executeIndexScan(indexPlan, singleTable);
      resolved = {
        descriptors: fromDescriptors(from, ctx),
        frames: framesForRowids(singleTable, singleAlias, rowids),
        strategies: [],
        baseSource: null
      };
      scanDetail = indexPlan.detail;
    } else {
      resolved = resolveFrom(from, ctx);
      if (singleTable) scanDetail = '全表掃描 ' + singleTable.name;
    }

    var descriptors = resolved.descriptors;
    var outer = outerDescriptorsOf(ctx);

    // 靜態驗證（空表也報錯）
    var aliasExprs = new Map();
    normalizeSelectColumns(select).forEach(function (item) {
      if (item.alias) aliasExprs.set(lower(item.alias), item.expr);
    });
    var aliasNames = new Set(aliasExprs.keys());
    if (select.where) {
      if (containsAggregate(select.where)) {
        throw sqlError('WHERE 子句不能使用彙總函數（請改用 HAVING）', 'AGGREGATE');
      }
      validateExpr(select.where, descriptors, outer, null, ctx);
    }
    var expanded = expandSelectColumns(select, descriptors);
    expanded.forEach(function (item) {
      validateExpr(item.expr, descriptors, outer, null, ctx);
    });
    (select.groupBy || []).forEach(function (expr) {
      if (containsAggregate(expr)) {
        throw sqlError('GROUP BY 子句不能使用彙總函數', 'AGGREGATE');
      }
      validateExpr(expr, descriptors, outer, aliasNames, ctx);
    });
    if (select.having) validateExpr(select.having, descriptors, outer, aliasNames, ctx);
    if (!options.deferOrderLimit) {
      (select.orderBy || []).forEach(function (item) {
        var expr = item && item.expr ? item.expr : item;
        if (expr && expr.kind === 'literal' &&
            typeof literalValue(expr) === 'number') return;
        validateExpr(expr, descriptors, outer, aliasNames, ctx);
      });
    }

    // WHERE 篩選
    var frames = resolved.frames;
    if (select.where) {
      frames = frames.filter(function (frame) {
        return isTruthy(evalExpr(select.where, childCtx(ctx, { frame: frame })));
      });
    }

    var groupBy = select.groupBy || [];
    var hasAggregate = expanded.some(function (item) {
      return containsAggregate(item.expr);
    }) || (select.having ? containsAggregate(select.having) : false) ||
      (select.orderBy || []).some(function (item) {
        var expr = item && item.expr ? item.expr : item;
        return expr && containsAggregate(expr);
      });
    var isGrouped = groupBy.length > 0 || hasAggregate;

    // 產生投影列：{values, frame, group, aliasValues}
    var projected = [];

    if (isGrouped) {
      var groups = [];
      var groupIndex = new Map();
      if (groupBy.length > 0) {
        frames.forEach(function (frame) {
          var frameCtx = childCtx(ctx, {
            frame: frame,
            aliasExprs: aliasExprs
          });
          var keyValues = groupBy.map(function (expr) {
            // GROUP BY 可用位置編號與別名
            if (expr.kind === 'literal' && typeof literalValue(expr) === 'number') {
              var pos = Math.trunc(literalValue(expr)) - 1;
              if (pos < 0 || pos >= expanded.length) {
                throw sqlError('GROUP BY 位置編號超出範圍：' + literalValue(expr),
                  'GROUP_BY');
              }
              return evalExpr(expanded[pos].expr, frameCtx);
            }
            return evalExpr(expr, frameCtx);
          });
          var key = encodeKey(keyValues);
          var group = groupIndex.get(key);
          if (!group) {
            group = { keyValues: keyValues, frames: [], representative: frame };
            groupIndex.set(key, group);
            groups.push(group);
          }
          group.frames.push(frame);
        });
      } else {
        groups.push({
          keyValues: [],
          frames: frames,
          representative: frames.length > 0 ? frames[0] : { sources: descriptors.map(nullSource) }
        });
      }

      groups.forEach(function (group) {
        var groupCtx = childCtx(ctx, {
          frame: group.representative,
          group: { frames: group.frames },
          aliasExprs: aliasExprs
        });
        if (select.having && !isTruthy(evalExpr(select.having, groupCtx))) {
          return;
        }
        var values = expanded.map(function (item) {
          return evalExpr(item.expr, groupCtx);
        });
        projected.push({
          values: values,
          frame: group.representative,
          group: { frames: group.frames }
        });
      });
    } else {
      if (select.having) {
        // 無 GROUP BY/彙總的 HAVING：以整體為一組判斷
        var havingCtx = childCtx(ctx, {
          frame: frames.length > 0 ? frames[0] : { sources: descriptors.map(nullSource) },
          group: { frames: frames },
          aliasExprs: aliasExprs
        });
        if (!isTruthy(evalExpr(select.having, havingCtx))) {
          frames = [];
        }
      }
      frames.forEach(function (frame) {
        var frameCtx = childCtx(ctx, { frame: frame });
        var values = expanded.map(function (item) {
          return evalExpr(item.expr, frameCtx);
        });
        projected.push({ values: values, frame: frame, group: null });
      });
    }

    // DISTINCT
    if (select.distinct) {
      var seen = new Set();
      projected = projected.filter(function (row) {
        var key = encodeKey(row.values);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }

    var columns = outputColumnNames(expanded);

    // ORDER BY
    if (!options.deferOrderLimit && select.orderBy && select.orderBy.length > 0) {
      projected = sortProjected(projected, select.orderBy, columns, aliasExprs, ctx);
    }

    var rows = projected.map(function (row) { return row.values; });

    if (!options.deferOrderLimit) {
      var limitOffset = normalizeLimitOffset(select, ctx);
      if (limitOffset.offset > 0) rows = rows.slice(limitOffset.offset);
      if (limitOffset.limit !== null) rows = rows.slice(0, limitOffset.limit);
    }

    return {
      columns: columns,
      rows: rows,
      scanDetail: scanDetail,
      strategies: resolved.strategies || [],
      descriptors: descriptors,
      indexPlan: indexPlan
    };
  }

  function sortProjected(projected, orderBy, columns, aliasExprs, ctx) {
    var decorated = projected.map(function (row, index) {
      var keys = orderBy.map(function (item) {
        var expr = item && item.expr ? item.expr : item;
        if (expr.kind === 'literal' && typeof literalValue(expr) === 'number') {
          var pos = Math.trunc(literalValue(expr)) - 1;
          if (pos < 0 || pos >= columns.length) {
            throw sqlError('ORDER BY 位置編號超出範圍：' + literalValue(expr),
              'ORDER_BY');
          }
          return row.values[pos];
        }
        if (expr.kind === 'column' && !expr.table) {
          var colPos = -1;
          for (var i = 0; i < columns.length; i++) {
            if (lower(columns[i]) === lower(expr.name)) { colPos = i; break; }
          }
          if (colPos >= 0) return row.values[colPos];
        }
        var rowCtx = childCtx(ctx, {
          frame: row.frame,
          group: row.group,
          aliasExprs: aliasExprs,
          preferAlias: true
        });
        return evalExpr(expr, rowCtx);
      });
      return { row: row, keys: keys, index: index };
    });

    decorated.sort(function (a, b) {
      for (var i = 0; i < orderBy.length; i++) {
        var item = orderBy[i];
        var desc = !!(item && item.desc);
        var nulls = item && item.nulls ? lower(item.nulls) : null;
        var av = a.keys[i];
        var bv = b.keys[i];
        var aNull = av === null || av === undefined;
        var bNull = bv === null || bv === undefined;
        if (aNull || bNull) {
          if (aNull && bNull) continue;
          var nullFirst = nulls === 'first' ? true
            : nulls === 'last' ? false
            : !desc; // 預設 NULL 最小：ASC 在前、DESC 在後
          if (aNull) return nullFirst ? -1 : 1;
          return nullFirst ? 1 : -1;
        }
        var cmp = compareValues(av, bv);
        if (cmp !== 0) return desc ? -cmp : cmp;
      }
      return a.index - b.index; // 穩定排序
    });

    return decorated.map(function (entry) { return entry.row; });
  }

  /* ---------------- UNION / INTERSECT / EXCEPT ---------------- */

  function dedupeRows(rows) {
    var seen = new Set();
    var out = [];
    rows.forEach(function (row) {
      var key = encodeKey(row);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(row);
      }
    });
    return out;
  }

  function applySetOperation(op, leftRows, rightRows) {
    var normalized = upper(op || 'UNION').replace(/\s+/g, ' ').trim();
    if (normalized === 'UNION ALL') {
      return leftRows.concat(rightRows);
    }
    if (normalized === 'UNION') {
      return dedupeRows(leftRows.concat(rightRows));
    }
    if (normalized === 'INTERSECT') {
      var rightKeys = new Set(rightRows.map(encodeKey));
      return dedupeRows(leftRows.filter(function (row) {
        return rightKeys.has(encodeKey(row));
      }));
    }
    if (normalized === 'EXCEPT' || normalized === 'MINUS') {
      var exceptKeys = new Set(rightRows.map(encodeKey));
      return dedupeRows(leftRows.filter(function (row) {
        return !exceptKeys.has(encodeKey(row));
      }));
    }
    throw sqlError('不支援的集合運算：' + op, 'UNSUPPORTED');
  }

  function sortCompoundRows(rows, columns, orderBy, ctx) {
    var decorated = rows.map(function (row, index) {
      var frame = {
        sources: [{
          alias: '', table: '', columns: columns, values: row
        }]
      };
      var keys = orderBy.map(function (item) {
        var expr = item && item.expr ? item.expr : item;
        if (expr.kind === 'literal' && typeof literalValue(expr) === 'number') {
          var pos = Math.trunc(literalValue(expr)) - 1;
          if (pos < 0 || pos >= columns.length) {
            throw sqlError('ORDER BY 位置編號超出範圍：' + literalValue(expr),
              'ORDER_BY');
          }
          return row[pos];
        }
        return evalExpr(expr, childCtx(ctx, { frame: frame }));
      });
      return { row: row, keys: keys, index: index };
    });
    decorated.sort(function (a, b) {
      for (var i = 0; i < orderBy.length; i++) {
        var desc = !!(orderBy[i] && orderBy[i].desc);
        var av = a.keys[i];
        var bv = b.keys[i];
        var aNull = av === null || av === undefined;
        var bNull = bv === null || bv === undefined;
        if (aNull || bNull) {
          if (aNull && bNull) continue;
          if (aNull) return desc ? 1 : -1;
          return desc ? -1 : 1;
        }
        var cmp = compareValues(av, bv);
        if (cmp !== 0) return desc ? -cmp : cmp;
      }
      return a.index - b.index;
    });
    return decorated.map(function (entry) { return entry.row; });
  }

  /*
   * 執行 SELECT（含 UNION 複合查詢）。
   * 複合查詢時，主 SELECT 的 ORDER BY / LIMIT / OFFSET 套用到複合結果
   * （與 SQL 標準一致：尾端排序限制屬於整個複合查詢）。
   */
  function executeSelect(select, ctx) {
    if (!select || typeof select !== 'object') {
      throw errSyntax('SELECT 格式不正確');
    }
    if (select.kind === 'with') {
      return executeWith(select, ctx);
    }
    if (select.kind && select.kind !== 'select') {
      throw sqlError('預期 SELECT，收到 ' + select.kind, 'SYNTAX');
    }

    var unions = select.unions || [];
    if (unions.length === 0) {
      var single = executeSelectCore(select, ctx, {});
      return {
        columns: single.columns,
        rows: single.rows,
        scanDetail: single.scanDetail,
        strategies: single.strategies
      };
    }

    var head = shallowCloneSelect(select);
    var orderBy = head.orderBy || [];
    var limit = head.limit;
    var offset = head.offset;
    head.orderBy = [];
    head.limit = null;
    head.offset = null;
    head.unions = [];

    var first = executeSelectCore(head, ctx, { deferOrderLimit: true });
    var columns = first.columns;
    var rows = first.rows;

    for (var i = 0; i < unions.length; i++) {
      var branch = executeSelect(unions[i].select, ctx);
      if (branch.columns.length !== columns.length) {
        throw sqlError('集合運算兩邊欄位數不一致：左邊 ' + columns.length +
          ' 欄，右邊 ' + branch.columns.length + ' 欄', 'UNION');
      }
      rows = applySetOperation(unions[i].op, rows, branch.rows);
    }

    if (orderBy.length > 0) {
      rows = sortCompoundRows(rows, columns, orderBy, ctx);
    }
    var limitOffset = normalizeLimitOffset(
      { limit: limit, offset: offset }, ctx);
    if (limitOffset.offset > 0) rows = rows.slice(limitOffset.offset);
    if (limitOffset.limit !== null) rows = rows.slice(0, limitOffset.limit);

    return { columns: columns, rows: rows, scanDetail: first.scanDetail, strategies: [] };
  }

  /* ---------------- CTE ---------------- */

  function selectReferencesTable(select, tableName) {
    if (!select || typeof select !== 'object') return false;
    if (select.kind === 'with') {
      return (select.ctes || []).some(function (cte) {
        return selectReferencesTable(cte.select, tableName);
      }) || selectReferencesTable(select.statement, tableName);
    }
    var from = select.from;
    if (from) {
      if (from.table && lower(from.table) === lower(tableName)) return true;
      if (from.subquery && selectReferencesTable(from.subquery, tableName)) return true;
      var joins = from.joins || [];
      for (var i = 0; i < joins.length; i++) {
        if (joins[i].table && lower(joins[i].table) === lower(tableName)) return true;
        if (joins[i].subquery && selectReferencesTable(joins[i].subquery, tableName)) {
          return true;
        }
      }
    }
    // 子查詢運算式中的參照
    var exprs = [];
    normalizeSelectColumns(select).forEach(function (item) { exprs.push(item.expr); });
    if (select.where) exprs.push(select.where);
    if (select.having) exprs.push(select.having);
    for (var e = 0; e < exprs.length; e++) {
      if (exprReferencesTable(exprs[e], tableName)) return true;
    }
    return (select.unions || []).some(function (union) {
      return selectReferencesTable(union.select, tableName);
    });
  }

  function exprReferencesTable(expr, tableName) {
    if (!expr || typeof expr !== 'object') return false;
    if (expr.kind === 'subquery' || expr.kind === 'exists') {
      return selectReferencesTable(expr.select, tableName);
    }
    if (expr.kind === 'in' && expr.subquery) {
      return selectReferencesTable(expr.subquery, tableName) ||
        exprReferencesTable(expr.expr, tableName);
    }
    var keys = ['left', 'right', 'expr', 'operand', 'low', 'high', 'else'];
    for (var i = 0; i < keys.length; i++) {
      if (expr[keys[i]] && exprReferencesTable(expr[keys[i]], tableName)) return true;
    }
    var lists = ['args', 'list'];
    for (var j = 0; j < lists.length; j++) {
      var list = expr[lists[j]] || [];
      for (var k = 0; k < list.length; k++) {
        if (exprReferencesTable(list[k], tableName)) return true;
      }
    }
    return false;
  }

  function executeCte(cte, ctx) {
    var isRecursive = !!cte.recursive ||
      selectReferencesTable(cte.select, cte.name);

    if (!isRecursive) {
      var result = executeSelect(cte.select, ctx);
      var columns = cte.columns && cte.columns.length > 0
        ? cte.columns.slice()
        : result.columns;
      if (columns.length !== result.columns.length) {
        throw sqlError('CTE ' + cte.name + ' 欄位數不一致：宣告 ' + columns.length +
          ' 欄，查詢回傳 ' + result.columns.length + ' 欄', 'CTE');
      }
      return { columns: columns, rows: result.rows };
    }

    // 遞迴 CTE：錨點 UNION [ALL] 遞迴項
    var select = cte.select;
    if (!select || !select.unions || select.unions.length === 0) {
      throw sqlError('遞迴 CTE ' + cte.name +
        ' 必須是「錨點 UNION ALL 遞迴項」的形式', 'CTE');
    }
    var anchorSelect = shallowCloneSelect(select);
    anchorSelect.unions = [];
    anchorSelect.orderBy = [];
    anchorSelect.limit = null;
    anchorSelect.offset = null;
    if (selectReferencesTable(anchorSelect, cte.name)) {
      throw sqlError('遞迴 CTE ' + cte.name + ' 的錨點不可參照自身', 'CTE');
    }
    var anchor = executeSelect(anchorSelect, ctx);
    var cteColumns = cte.columns && cte.columns.length > 0
      ? cte.columns.slice()
      : anchor.columns;
    if (cteColumns.length !== anchor.columns.length) {
      throw sqlError('CTE ' + cte.name + ' 欄位數不一致', 'CTE');
    }

    var allRows = anchor.rows.slice();
    var working = anchor.rows.slice();
    var unionAll = upper(select.unions[0].op || 'UNION').indexOf('ALL') >= 0;
    var seenKeys = new Set();
    if (!unionAll) {
      allRows.forEach(function (row) { seenKeys.add(encodeKey(row)); });
      allRows = dedupeRows(allRows);
      working = allRows.slice();
    }

    var iterations = 0;
    while (working.length > 0) {
      iterations++;
      if (iterations > MAX_RECURSIVE_CTE_ITERS) {
        throw sqlError('遞迴 CTE ' + cte.name + ' 超過迭代上限（' +
          MAX_RECURSIVE_CTE_ITERS + ' 次），可能無限遞迴', 'CTE');
      }
      if (allRows.length > MAX_RECURSIVE_CTE_ROWS) {
        throw sqlError('遞迴 CTE ' + cte.name + ' 超過列數上限（' +
          MAX_RECURSIVE_CTE_ROWS + ' 列）', 'CTE');
      }
      var iterCtes = new Map(ctx.ctes);
      iterCtes.set(lower(cte.name), { columns: cteColumns, rows: working });
      var iterCtx = childCtx(ctx, { ctes: iterCtes });
      var nextRows = [];
      select.unions.forEach(function (union) {
        var branch = executeSelect(union.select, iterCtx);
        if (branch.columns.length !== cteColumns.length) {
          throw sqlError('遞迴 CTE ' + cte.name + ' 遞迴項欄位數不一致', 'CTE');
        }
        nextRows = nextRows.concat(branch.rows);
      });
      if (!unionAll) {
        nextRows = nextRows.filter(function (row) {
          var key = encodeKey(row);
          if (seenKeys.has(key)) return false;
          seenKeys.add(key);
          return true;
        });
      }
      allRows = allRows.concat(nextRows);
      working = nextRows;
    }
    return { columns: cteColumns, rows: allRows };
  }

  function executeWith(statement, ctx) {
    var ctes = new Map(ctx.ctes);
    var withCtx = childCtx(ctx, { ctes: ctes });
    (statement.ctes || []).forEach(function (cte) {
      var materialized = executeCte(cte, withCtx);
      ctes.set(lower(cte.name), materialized);
    });
    var inner = statement.statement;
    if (!inner) throw errSyntax('WITH 之後缺少主敘述');
    if (inner.kind === 'select' || inner.kind === 'with') {
      return executeSelect(inner, withCtx);
    }
    // WITH ... INSERT/UPDATE/DELETE
    return executeStatement(inner, withCtx);
  }

  /* ================================================================
   * 查詢規劃器（EXPLAIN）
   * plan node = {op, detail, children:[], estimatedRows}
   * ================================================================ */

  function planNode(op, detail, estimatedRows, children) {
    return {
      op: op,
      detail: detail,
      estimatedRows: Math.max(0, Math.round(estimatedRows)),
      children: children || []
    };
  }

  function estimateSelectivity(expr) {
    if (!expr) return 1;
    if (expr.kind === 'binary') {
      var op = upper(expr.op);
      if (op === 'AND') {
        return estimateSelectivity(expr.left) * estimateSelectivity(expr.right);
      }
      if (op === 'OR') {
        var l = estimateSelectivity(expr.left);
        var r = estimateSelectivity(expr.right);
        return Math.min(1, l + r - l * r);
      }
      if (op === 'NOT') return 1 - estimateSelectivity(expr.expr);
      if (op === '=' || op === '==') return 0.1;
      if (op === '!=' || op === '<>') return 0.9;
      if (op === '<' || op === '<=' || op === '>' || op === '>=') return 0.33;
      if (op === 'LIKE' || op === 'GLOB') return 0.2;
      return 0.5;
    }
    if (expr.kind === 'isnull') return expr.negated ? 0.9 : 0.05;
    if (expr.kind === 'in') {
      var n = expr.list ? expr.list.length : 10;
      return Math.min(1, 0.1 * Math.max(n, 1));
    }
    if (expr.kind === 'between') return expr.negated ? 0.75 : 0.25;
    if (expr.kind === 'exists') return 0.5;
    if (expr.kind === 'unary' && upper(expr.op) === 'NOT') {
      return 1 - estimateSelectivity(expr.expr);
    }
    return 0.5;
  }

  function planSource(source, ctx, whereExpr) {
    var state = ctx.state;
    if (source.subquery) {
      var subPlan = planSelect(source.subquery, ctx);
      return planNode('子查詢', '子查詢 AS ' + source.alias,
        subPlan.estimatedRows, [subPlan]);
    }
    var name = source.table;
    var alias = source.alias || name;
    if (ctx.ctes && ctx.ctes.has(lower(name))) {
      var cte = ctx.ctes.get(lower(name));
      return planNode('CTE 掃描', '掃描 CTE ' + name + ' AS ' + alias,
        cte.rows.length, []);
    }
    var table = getTable(state, name);
    if (table) {
      if (whereExpr) {
        var indexPlan = null;
        try {
          indexPlan = planIndexScan(state, table, alias, whereExpr, ctx);
        } catch (err) {
          indexPlan = null;
        }
        if (indexPlan) {
          var distinct = Math.max(indexDistinctCount(indexPlan.index), 1);
          var estimate;
          if (indexPlan.inValues) {
            estimate = table.rows.length / distinct * indexPlan.inValues.length;
          } else if (indexPlan.rangeConditions) {
            estimate = table.rows.length * 0.33 /
              Math.pow(distinct, Math.max(indexPlan.prefixValues.length - 1, 0));
          } else {
            estimate = table.rows.length /
              Math.pow(distinct, Math.max(indexPlan.prefixValues.length, 1) /
                Math.max(indexPlan.index.columns.length, 1));
          }
          return planNode('索引掃描', indexPlan.detail,
            Math.max(estimate, table.rows.length > 0 ? 1 : 0), []);
        }
      }
      return planNode('全表掃描', '全表掃描 ' + table.name +
        (alias !== table.name ? ' AS ' + alias : ''), table.rows.length, []);
    }
    var view = getView(state, name);
    if (view) {
      var viewPlan = planSelect(view.select, ctx);
      return planNode('檢視表', '展開檢視表 ' + name + ' AS ' + alias,
        viewPlan.estimatedRows, [viewPlan]);
    }
    throw errUnknownTable(name);
  }

  function planSelect(select, ctx) {
    if (!select || typeof select !== 'object') {
      return planNode('查詢', '（無）', 0, []);
    }
    if (select.kind === 'with') {
      var cteNodes = [];
      var ctes = new Map(ctx.ctes);
      var withCtx = childCtx(ctx, { ctes: ctes });
      (select.ctes || []).forEach(function (cte) {
        var node = planSelect(cte.select, withCtx);
        cteNodes.push(planNode('CTE', 'CTE ' + cte.name, node.estimatedRows, [node]));
        var columns = cte.columns && cte.columns.length > 0
          ? cte.columns
          : selectOutputColumns(cte.select, withCtx);
        ctes.set(lower(cte.name), { columns: columns, rows: [] });
      });
      var mainPlan = planSelect(select.statement, withCtx);
      return planNode('WITH', 'WITH 子句（' + (select.ctes || []).length + ' 個 CTE）',
        mainPlan.estimatedRows, cteNodes.concat([mainPlan]));
    }

    var children = [];
    var estimated = 1;
    var from = select.from;

    if (!from) {
      children.push(planNode('常數列', '無 FROM（單列）', 1, []));
      estimated = 1;
    } else {
      var joins = from.joins || [];
      var firstPlan = planSource(from, ctx, joins.length === 0 ? select.where : null);
      children.push(firstPlan);
      estimated = firstPlan.estimatedRows;
      var leftDescriptors = [describeSource(from, ctx)];
      joins.forEach(function (join) {
        var joinType = normalizeJoinType(join.joinType);
        var rightPlan = planSource(join, ctx, null);
        var rightDescriptor = describeSource(join, ctx);
        var strategy = '巢狀迴圈連接';
        var joinEstimate;
        if (joinType === 'cross') {
          strategy = '交叉連接';
          joinEstimate = estimated * rightPlan.estimatedRows;
        } else {
          var rightResolved = { baseTable: getTable(ctx.state, join.table || ''),
            descriptor: rightDescriptor };
          var indexCondition = (joinType === 'inner' || joinType === 'left')
            ? findJoinIndexCondition(ctx.state, rightResolved, leftDescriptors, join.on)
            : null;
          if (indexCondition) {
            strategy = '索引查找連接（使用索引 ' + indexCondition.index.name +
              ' ON ' + rightResolved.baseTable.name + '(' +
              indexCondition.columnName + ')）';
          } else if (joinType === 'inner' &&
                     findHashJoinConditions(leftDescriptors, rightDescriptor, join.on) &&
                     rightPlan.estimatedRows > 8) {
            strategy = '雜湊連接';
          }
          var selectivity = join.on ? estimateSelectivity(join.on) : 1;
          joinEstimate = estimated * rightPlan.estimatedRows * selectivity;
          if (joinType === 'left' || joinType === 'full') {
            joinEstimate = Math.max(joinEstimate, estimated);
          }
          if (joinType === 'right' || joinType === 'full') {
            joinEstimate = Math.max(joinEstimate, rightPlan.estimatedRows);
          }
        }
        estimated = Math.max(joinEstimate, 0);
        children.push(planNode('連接',
          upper(joinType) + ' JOIN ' + (join.table || join.alias || '子查詢') +
          ' — ' + strategy +
          (join.on ? ' ON ' + exprToString(join.on) : ''),
          estimated, [rightPlan]));
        leftDescriptors.push(rightDescriptor);
      });
    }

    var node = planNode('掃描', '讀取來源', estimated, children);
    var current = node;
    var currentEstimate = estimated;

    if (select.where) {
      currentEstimate = currentEstimate * estimateSelectivity(select.where);
      if (currentEstimate > 0 && currentEstimate < 1) currentEstimate = 1;
      current = planNode('篩選', '篩選 WHERE ' + exprToString(select.where),
        currentEstimate, [current]);
    }

    var groupBy = select.groupBy || [];
    var hasAggregate = normalizeSelectColumns(select).some(function (item) {
      return containsAggregate(item.expr);
    });
    if (groupBy.length > 0) {
      currentEstimate = Math.max(Math.sqrt(Math.max(currentEstimate, 1)), 1);
      current = planNode('分組彙總',
        '分組彙總 GROUP BY ' + groupBy.map(exprToString).join(', '),
        currentEstimate, [current]);
    } else if (hasAggregate) {
      currentEstimate = 1;
      current = planNode('彙總', '彙總（無分組，輸出單列）', 1, [current]);
    }

    if (select.having) {
      currentEstimate = currentEstimate * estimateSelectivity(select.having);
      current = planNode('篩選', '篩選 HAVING ' + exprToString(select.having),
        currentEstimate, [current]);
    }

    if (select.distinct) {
      currentEstimate = Math.max(currentEstimate * 0.8, currentEstimate > 0 ? 1 : 0);
      current = planNode('去重', 'DISTINCT 去除重複列', currentEstimate, [current]);
    }

    var unions = select.unions || [];
    if (unions.length > 0) {
      var unionChildren = [current];
      var unionEstimate = currentEstimate;
      unions.forEach(function (union) {
        var branchPlan = planSelect(union.select, ctx);
        unionChildren.push(planNode('集合運算分支',
          upper(union.op || 'UNION'), branchPlan.estimatedRows, [branchPlan]));
        var op = upper(union.op || 'UNION');
        if (op === 'UNION ALL') unionEstimate += branchPlan.estimatedRows;
        else if (op === 'UNION') {
          unionEstimate = (unionEstimate + branchPlan.estimatedRows) * 0.9;
        } else if (op === 'INTERSECT') {
          unionEstimate = Math.min(unionEstimate, branchPlan.estimatedRows) * 0.5;
        } else {
          unionEstimate = unionEstimate * 0.7;
        }
      });
      currentEstimate = unionEstimate;
      current = planNode('集合運算',
        unions.map(function (u) { return upper(u.op || 'UNION'); }).join(', '),
        currentEstimate, unionChildren);
    }

    if (select.orderBy && select.orderBy.length > 0) {
      var orderDetail = select.orderBy.map(function (item) {
        var expr = item && item.expr ? item.expr : item;
        return exprToString(expr) + (item && item.desc ? ' DESC' : ' ASC');
      }).join(', ');
      current = planNode('排序', '排序 ORDER BY ' + orderDetail,
        currentEstimate, [current]);
    }

    var limitOffset = null;
    try {
      limitOffset = normalizeLimitOffset(select, ctx);
    } catch (err) {
      limitOffset = null;
    }
    if (limitOffset && (limitOffset.limit !== null || limitOffset.offset > 0)) {
      var afterLimit = currentEstimate;
      if (limitOffset.offset > 0) {
        afterLimit = Math.max(afterLimit - limitOffset.offset, 0);
      }
      if (limitOffset.limit !== null) {
        afterLimit = Math.min(afterLimit, limitOffset.limit);
      }
      current = planNode('限制',
        'LIMIT ' + (limitOffset.limit === null ? '無上限' : limitOffset.limit) +
        (limitOffset.offset > 0 ? ' OFFSET ' + limitOffset.offset : ''),
        afterLimit, [current]);
      currentEstimate = afterLimit;
    }

    var projectionDetail = normalizeSelectColumns(select).map(function (item) {
      return exprToString(item.expr) + (item.alias ? ' AS ' + item.alias : '');
    }).join(', ');
    current = planNode('投影', '投影 ' + projectionDetail, currentEstimate, [current]);
    return current;
  }

  function planStatement(statement, ctx) {
    var kind = normalizeStatementKind(statement);
    switch (kind) {
      case 'select':
      case 'with':
        return planSelect(statement, ctx);
      case 'insert': {
        var insertTable = requireTable(ctx.state, statement.table);
        var count = statement.rows ? statement.rows.length
          : statement.select ? planSelect(statement.select, ctx).estimatedRows : 1;
        var children = statement.select
          ? [planSelect(statement.select, ctx)] : [];
        return planNode('插入', '插入資料表 ' + insertTable.name, count, children);
      }
      case 'update': {
        var updateTable = requireTable(ctx.state, statement.table);
        var updateScan = planSource(
          { table: statement.table, alias: statement.alias || statement.table },
          ctx, statement.where);
        var updateEstimate = statement.where
          ? updateTable.rows.length * estimateSelectivity(statement.where)
          : updateTable.rows.length;
        return planNode('更新', '更新資料表 ' + updateTable.name,
          updateEstimate, [updateScan]);
      }
      case 'delete': {
        var deleteTable = requireTable(ctx.state, statement.table);
        var deleteScan = planSource(
          { table: statement.table, alias: statement.alias || statement.table },
          ctx, statement.where);
        var deleteEstimate = statement.where
          ? deleteTable.rows.length * estimateSelectivity(statement.where)
          : deleteTable.rows.length;
        return planNode('刪除', '刪除資料表 ' + deleteTable.name + ' 的列',
          deleteEstimate, [deleteScan]);
      }
      default:
        return planNode('敘述', '執行 ' + (statement.kind || '敘述'), 0, []);
    }
  }

  function flattenPlan(node, depth, out) {
    out = out || [];
    depth = depth || 0;
    out.push({
      depth: depth,
      op: node.op,
      detail: node.detail,
      estimatedRows: node.estimatedRows
    });
    (node.children || []).forEach(function (child) {
      flattenPlan(child, depth + 1, out);
    });
    return out;
  }

  function planToText(node) {
    return flattenPlan(node).map(function (entry) {
      return repeatStr('  ', entry.depth) + entry.op + '：' + entry.detail +
        '（預估 ' + entry.estimatedRows + ' 列）';
    }).join('\n');
  }

  /* ================================================================
   * 結果物件
   * ================================================================ */

  function makeResult(columns, rows, affected, message, plan) {
    var result = {
      columns: columns || [],
      rows: rows || [],
      affected: affected === undefined ? (rows ? rows.length : 0) : affected,
      message: message || '完成'
    };
    if (plan) result.plan = plan;
    return result;
  }

  function selectResult(selectOutput, plan) {
    return makeResult(
      selectOutput.columns,
      selectOutput.rows,
      selectOutput.rows.length,
      '查詢完成，共 ' + selectOutput.rows.length + ' 列',
      plan || null
    );
  }

  /* ================================================================
   * DDL：CREATE / DROP TABLE、INDEX、VIEW、ALTER TABLE
   * ================================================================ */

  function validateDefaultAndCheck(state, table, ctx) {
    table.columns.forEach(function (col) {
      if (col.hasDefault && col.defaultExpr) {
        var refs = collectColumnRefs(col.defaultExpr);
        if (refs.length > 0) {
          throw sqlError('欄位 ' + col.name + ' 的 DEFAULT 不可參照其他欄位', 'DDL');
        }
        if (containsAggregate(col.defaultExpr) || containsSubquery(col.defaultExpr)) {
          throw sqlError('欄位 ' + col.name + ' 的 DEFAULT 不可使用彙總或子查詢', 'DDL');
        }
      }
      if (col.checkExpr) {
        if (containsAggregate(col.checkExpr) || containsSubquery(col.checkExpr)) {
          throw sqlError('欄位 ' + col.name + ' 的 CHECK 不可使用彙總或子查詢', 'DDL');
        }
        validateExpr(col.checkExpr,
          [{ alias: table.name, table: table.name,
             columns: table.columns.map(function (c) { return c.name; }) }],
          [], null, ctx);
      }
    });
    table.constraints.forEach(function (constraint) {
      if (constraint.type === 'check') {
        if (containsAggregate(constraint.expr) || containsSubquery(constraint.expr)) {
          throw sqlError('CHECK 約束不可使用彙總或子查詢', 'DDL');
        }
        validateExpr(constraint.expr,
          [{ alias: table.name, table: table.name,
             columns: table.columns.map(function (c) { return c.name; }) }],
          [], null, ctx);
      }
    });
  }

  function executeCreateTable(statement, ctx) {
    var state = ctx.state;
    var name = statement.name;
    if (!name) throw errSyntax('CREATE TABLE 缺少資料表名稱');
    if (getTable(state, name) || getView(state, name)) {
      if (statement.ifNotExists) {
        return makeResult([], [], 0, '資料表 ' + name + ' 已存在，未重複建立');
      }
      throw sqlError('資料表已存在：' + name, 'DDL');
    }

    var rawColumns = statement.columns || [];
    var asSelect = statement.asSelect || statement.select || null;
    var selectOutput = null;
    if (asSelect) {
      selectOutput = executeSelect(asSelect, ctx);
      if (rawColumns.length === 0) {
        rawColumns = selectOutput.columns.map(function (columnName) {
          return { name: columnName, dataType: 'TEXT' };
        });
      }
    }
    if (rawColumns.length === 0) {
      throw errSyntax('CREATE TABLE ' + name + ' 至少需要一個欄位');
    }

    var seen = new Set();
    var columns = rawColumns.map(function (raw) {
      if (!raw.name) throw errSyntax('欄位缺少名稱');
      var key = lower(raw.name);
      if (seen.has(key)) {
        throw sqlError('欄位名稱重複：' + raw.name, 'DDL');
      }
      seen.add(key);
      return normalizeColumnDef(raw);
    });

    var table = {
      name: name,
      columns: columns,
      constraints: [],
      rows: [],
      rowids: [],
      nextRowid: 1,
      autoSeq: {}
    };
    table.constraints = normalizeConstraints(statement.constraints, table);

    var pkCount = columns.filter(function (c) { return c.primaryKey; }).length;
    var tablePk = table.constraints.filter(function (c) {
      return c.type === 'primaryKey';
    });
    if (tablePk.length > 1) {
      throw sqlError('資料表 ' + name + ' 只能有一個主鍵', 'DDL');
    }
    if (pkCount > 0 && tablePk.length === 0 && pkCount > 1) {
      // 多欄各自標記 primaryKey 視為複合主鍵
      table.constraints.push({
        type: 'primaryKey', name: null, columns: primaryKeyColumns(table)
      });
    }
    columns.forEach(function (col) {
      if (col.autoIncrement && pkCount > 1) {
        throw sqlError('AUTOINCREMENT 只能用於單一整數主鍵：' + col.name, 'DDL');
      }
      if (col.references) {
        // 自我參照允許；參照其他表時該表必須存在
        if (lower(col.references.table) !== lower(name) &&
            !getTable(state, col.references.table)) {
          throw errUnknownTable(col.references.table + '（外鍵參照）');
        }
      }
    });
    table.constraints.forEach(function (constraint) {
      if (constraint.type === 'foreignKey' &&
          lower(constraint.references.table) !== lower(name) &&
          !getTable(state, constraint.references.table)) {
        throw errUnknownTable(constraint.references.table + '（外鍵參照）');
      }
      if (constraint.type === 'unique' || constraint.type === 'foreignKey') {
        constraint.columns.forEach(function (colName) {
          requireColumnIndex(table, colName);
        });
      }
    });

    validateDefaultAndCheck(state, table, ctx);

    state.tables.set(lower(name), table);
    createImplicitIndexes(state, table);

    if (selectOutput) {
      try {
        var insertStatement = {
          kind: 'insert',
          table: name,
          columns: null,
          rows: selectOutput.rows.map(function (row) {
            return row.map(function (value) {
              return { kind: 'literal', value: value };
            });
          })
        };
        var inserted = executeInsert(insertStatement, ctx);
        return makeResult([], [], inserted.affected,
          '已建立資料表 ' + name + ' 並插入 ' + inserted.affected + ' 列');
      } catch (err) {
        // CREATE TABLE AS 失敗時不留下半成品
        dropTableInternal(state, name);
        throw err;
      }
    }

    return makeResult([], [], 0, '已建立資料表 ' + name);
  }

  function dropTableInternal(state, name) {
    var table = getTable(state, name);
    if (!table) return false;
    var indexKeys = [];
    state.indexes.forEach(function (index, key) {
      if (lower(index.table) === lower(table.name)) indexKeys.push(key);
    });
    indexKeys.forEach(function (key) { state.indexes.delete(key); });
    state.tables.delete(lower(table.name));
    return true;
  }

  function executeDropTable(statement, ctx) {
    var state = ctx.state;
    var names = statement.names || (statement.name ? [statement.name] : []);
    if (names.length === 0) throw errSyntax('DROP TABLE 缺少資料表名稱');
    var dropped = [];
    names.forEach(function (name) {
      if (!getTable(state, name)) {
        if (statement.ifExists) return;
        throw errUnknownTable(name);
      }
      dropTableInternal(state, name);
      dropped.push(name);
    });
    return makeResult([], [], 0,
      dropped.length > 0
        ? '已刪除資料表 ' + dropped.join(', ')
        : '資料表不存在，未執行刪除');
  }

  function executeCreateIndex(statement, ctx) {
    var state = ctx.state;
    var table = requireTable(state, statement.table);
    var columns = (statement.columns || []).map(function (c) {
      if (typeof c === 'string') return { name: c, desc: false };
      return { name: c.name, desc: !!c.desc };
    });
    if (columns.length === 0) throw errSyntax('CREATE INDEX 至少需要一個欄位');
    columns.forEach(function (c) {
      var idx = requireColumnIndex(table, c.name);
      c.name = table.columns[idx].name;
    });
    var name = statement.name ||
      ('idx_' + table.name + '_' + columns.map(function (c) { return c.name; }).join('_'));
    if (state.indexes.has(lower(name))) {
      if (statement.ifNotExists) {
        return makeResult([], [], 0, '索引 ' + name + ' 已存在，未重複建立');
      }
      throw sqlError('索引已存在：' + name, 'DDL');
    }
    var index = makeIndex(name, table.name, columns, statement.unique, false);
    if (index.unique) {
      var seen = new Map();
      for (var r = 0; r < table.rows.length; r++) {
        var values = rowValuesForColumns(table, table.rows[r],
          columns.map(function (c) { return c.name; }));
        if (hasNull(values)) continue;
        var key = encodeKey(values);
        if (seen.has(key)) {
          throw errConstraint('無法建立唯一索引 ' + name + '：欄位 (' +
            columns.map(function (c) { return c.name; }).join(', ') +
            ') 已有重複值 (' + values.map(describeValue).join(', ') + ')');
        }
        seen.set(key, r);
      }
    }
    state.indexes.set(lower(name), index);
    indexRebuild(index, table);
    return makeResult([], [], 0,
      '已建立' + (index.unique ? '唯一' : '') + '索引 ' + name + ' ON ' +
      table.name + '(' + columns.map(function (c) {
        return c.name + (c.desc ? ' DESC' : '');
      }).join(', ') + ')');
  }

  function executeDropIndex(statement, ctx) {
    var state = ctx.state;
    var name = statement.name;
    if (!name) throw errSyntax('DROP INDEX 缺少索引名稱');
    var index = state.indexes.get(lower(name));
    if (!index || index.implicit) {
      if (statement.ifExists) {
        return makeResult([], [], 0, '索引 ' + name + ' 不存在，未執行刪除');
      }
      throw sqlError('找不到索引：' + name, 'UNKNOWN_INDEX');
    }
    state.indexes.delete(lower(name));
    return makeResult([], [], 0, '已刪除索引 ' + name);
  }

  function executeCreateView(statement, ctx) {
    var state = ctx.state;
    var name = statement.name;
    if (!name) throw errSyntax('CREATE VIEW 缺少名稱');
    if (!statement.select) throw errSyntax('CREATE VIEW 缺少 SELECT');
    if (getTable(state, name)) {
      throw sqlError('名稱已被資料表使用：' + name, 'DDL');
    }
    if (getView(state, name) && !statement.orReplace) {
      if (statement.ifNotExists) {
        return makeResult([], [], 0, '檢視表 ' + name + ' 已存在，未重複建立');
      }
      throw sqlError('檢視表已存在：' + name, 'DDL');
    }
    // 先驗證查詢可執行（欄位/資料表存在），避免建立壞檢視表
    validateSelect(statement.select, ctx, outerDescriptorsOf(ctx));
    state.views.set(lower(name), {
      name: name,
      select: deepClone(statement.select)
    });
    return makeResult([], [], 0, '已建立檢視表 ' + name);
  }

  function executeDropView(statement, ctx) {
    var state = ctx.state;
    var name = statement.name;
    if (!name) throw errSyntax('DROP VIEW 缺少名稱');
    if (!getView(state, name)) {
      if (statement.ifExists) {
        return makeResult([], [], 0, '檢視表 ' + name + ' 不存在，未執行刪除');
      }
      throw sqlError('找不到檢視表：' + name, 'UNKNOWN_VIEW');
    }
    state.views.delete(lower(name));
    return makeResult([], [], 0, '已刪除檢視表 ' + name);
  }

  function executeAlterTable(statement, ctx) {
    var state = ctx.state;
    var table = requireTable(state, statement.name);
    var action = lower(statement.action || '').replace(/[-_\s]/g, '');

    if (action === 'addcolumn' || action === 'add') {
      var rawColumn = statement.column;
      if (!rawColumn || !rawColumn.name) {
        throw errSyntax('ALTER TABLE ADD COLUMN 缺少欄位定義');
      }
      if (columnIndex(table, rawColumn.name) >= 0) {
        throw sqlError('欄位已存在：' + table.name + '.' + rawColumn.name, 'DDL');
      }
      var newColumn = normalizeColumnDef(rawColumn);
      if (newColumn.primaryKey) {
        throw sqlError('ALTER TABLE ADD COLUMN 不能新增主鍵欄位', 'DDL');
      }
      if (newColumn.unique) {
        throw sqlError('ALTER TABLE ADD COLUMN 不能新增唯一欄位（請改建唯一索引）', 'DDL');
      }
      if (newColumn.references &&
          lower(newColumn.references.table) !== lower(table.name) &&
          !getTable(state, newColumn.references.table)) {
        throw errUnknownTable(newColumn.references.table + '（外鍵參照）');
      }
      var fillValue = null;
      if (newColumn.hasDefault) {
        fillValue = coerceForColumn(
          evalExpr(newColumn.defaultExpr, childCtx(ctx, { frame: { sources: [] } })),
          newColumn.dataType, newColumn.name);
      }
      if (newColumn.notNull && fillValue === null && table.rows.length > 0) {
        throw errConstraint('欄位 ' + newColumn.name +
          ' 為 NOT NULL 且無預設值，無法加入已有資料的資料表 ' + table.name);
      }
      table.columns.push(newColumn);
      table.rows.forEach(function (row) { row.push(fillValue); });
      validateDefaultAndCheck(state, table, ctx);
      rebuildTableIndexes(state, table);
      return makeResult([], [], 0,
        '已在資料表 ' + table.name + ' 新增欄位 ' + newColumn.name);
    }

    if (action === 'renamecolumn') {
      var oldName = typeof statement.column === 'string'
        ? statement.column
        : statement.column && statement.column.name;
      var newName = statement.newName;
      if (!oldName || !newName) {
        throw errSyntax('ALTER TABLE RENAME COLUMN 需要舊欄名與新欄名');
      }
      var idx = requireColumnIndex(table, oldName);
      if (lower(newName) !== lower(oldName) && columnIndex(table, newName) >= 0) {
        throw sqlError('欄位已存在：' + table.name + '.' + newName, 'DDL');
      }
      var canonicalOld = table.columns[idx].name;
      table.columns[idx].name = newName;
      if (table.autoSeq[lower(canonicalOld)] !== undefined) {
        table.autoSeq[lower(newName)] = table.autoSeq[lower(canonicalOld)];
        delete table.autoSeq[lower(canonicalOld)];
      }
      table.constraints.forEach(function (constraint) {
        if (constraint.columns) {
          constraint.columns = constraint.columns.map(function (c) {
            return lower(c) === lower(canonicalOld) ? newName : c;
          });
        }
      });
      indexesForTable(state, table.name).forEach(function (index) {
        index.columns.forEach(function (c) {
          if (lower(c.name) === lower(canonicalOld)) c.name = newName;
        });
      });
      // 其他表外鍵參照此欄位時同步更新
      state.tables.forEach(function (other) {
        foreignKeysOf(other).forEach(function (fk) {
          if (lower(fk.references.table) === lower(table.name) &&
              fk.references.columns) {
            fk.references.columns = fk.references.columns.map(function (c) {
              return lower(c) === lower(canonicalOld) ? newName : c;
            });
          }
        });
        other.columns.forEach(function (col) {
          if (col.references && lower(col.references.table) === lower(table.name) &&
              col.references.columns) {
            col.references.columns = col.references.columns.map(function (c) {
              return lower(c) === lower(canonicalOld) ? newName : c;
            });
          }
        });
      });
      return makeResult([], [], 0,
        '已將欄位 ' + table.name + '.' + canonicalOld + ' 改名為 ' + newName);
    }

    if (action === 'dropcolumn' || action === 'drop') {
      var dropName = typeof statement.column === 'string'
        ? statement.column
        : statement.column && statement.column.name;
      if (!dropName) throw errSyntax('ALTER TABLE DROP COLUMN 缺少欄位名稱');
      var dropIdx = requireColumnIndex(table, dropName);
      var dropColumn = table.columns[dropIdx];
      if (table.columns.length === 1) {
        throw sqlError('不能刪除資料表 ' + table.name + ' 的最後一個欄位', 'DDL');
      }
      if (dropColumn.primaryKey) {
        throw sqlError('不能刪除主鍵欄位：' + table.name + '.' + dropColumn.name, 'DDL');
      }
      if (dropColumn.unique) {
        throw sqlError('不能刪除唯一欄位：' + table.name + '.' + dropColumn.name, 'DDL');
      }
      var usedByIndex = indexesForTable(state, table.name).some(function (index) {
        return !index.implicit && index.columns.some(function (c) {
          return lower(c.name) === lower(dropColumn.name);
        });
      });
      if (usedByIndex) {
        throw sqlError('欄位 ' + table.name + '.' + dropColumn.name +
          ' 被索引使用，請先刪除索引', 'DDL');
      }
      var usedByConstraint = table.constraints.some(function (constraint) {
        return constraint.columns && constraint.columns.some(function (c) {
          return lower(c) === lower(dropColumn.name);
        });
      });
      if (usedByConstraint) {
        throw sqlError('欄位 ' + table.name + '.' + dropColumn.name +
          ' 被表級約束使用，無法刪除', 'DDL');
      }
      var referencedByOthers = false;
      state.tables.forEach(function (other) {
        foreignKeysOf(other).forEach(function (fk) {
          if (lower(fk.references.table) === lower(table.name) &&
              fk.references.columns &&
              fk.references.columns.some(function (c) {
                return lower(c) === lower(dropColumn.name);
              })) {
            referencedByOthers = true;
          }
        });
      });
      if (referencedByOthers) {
        throw sqlError('欄位 ' + table.name + '.' + dropColumn.name +
          ' 被其他資料表的外鍵參照，無法刪除', 'DDL');
      }
      table.columns.splice(dropIdx, 1);
      table.rows.forEach(function (row) { row.splice(dropIdx, 1); });
      dropImplicitIndexes(state, table.name);
      createImplicitIndexes(state, table);
      rebuildTableIndexes(state, table);
      return makeResult([], [], 0,
        '已刪除欄位 ' + table.name + '.' + dropColumn.name);
    }

    if (action === 'renametable' || action === 'rename' || action === 'renameto') {
      var newTableName = statement.newName;
      if (!newTableName) throw errSyntax('ALTER TABLE RENAME 需要新表名');
      if (lower(newTableName) !== lower(table.name) &&
          (getTable(state, newTableName) || getView(state, newTableName))) {
        throw sqlError('名稱已被使用：' + newTableName, 'DDL');
      }
      var oldTableName = table.name;
      table.name = newTableName;
      // 重建 Map 以保留原插入順序
      var reordered = new Map();
      state.tables.forEach(function (existing, key) {
        if (key === lower(oldTableName)) reordered.set(lower(newTableName), table);
        else reordered.set(key, existing);
      });
      state.tables = reordered;
      indexesForTable(state, oldTableName).forEach(function (index) {
        index.table = newTableName;
      });
      state.tables.forEach(function (other) {
        other.columns.forEach(function (col) {
          if (col.references && lower(col.references.table) === lower(oldTableName)) {
            col.references.table = newTableName;
          }
        });
        other.constraints.forEach(function (constraint) {
          if (constraint.type === 'foreignKey' &&
              lower(constraint.references.table) === lower(oldTableName)) {
            constraint.references.table = newTableName;
          }
        });
      });
      return makeResult([], [], 0,
        '已將資料表 ' + oldTableName + ' 改名為 ' + newTableName);
    }

    throw sqlError('不支援的 ALTER TABLE 動作：' + statement.action, 'UNSUPPORTED');
  }

  /* ================================================================
   * DML：INSERT / UPDATE / DELETE
   * ================================================================ */

  function defaultValueForColumn(table, col, ctx) {
    if (!col.hasDefault || !col.defaultExpr) return null;
    var value = evalExpr(col.defaultExpr,
      childCtx(ctx, { frame: { sources: [] } }));
    return coerceForColumn(value, col.dataType, col.name);
  }

  function nextAutoValue(state, table, col) {
    var key = lower(col.name);
    var colIdx = columnIndex(table, col.name);
    var current = table.autoSeq[key];
    if (current === undefined) {
      var max = 0;
      table.rows.forEach(function (row) {
        var v = row[colIdx];
        if (typeof v === 'number' && v > max) max = v;
      });
      current = max + 1;
    }
    table.autoSeq[key] = current + 1;
    return current;
  }

  function noteExplicitAutoValue(table, col, value) {
    if (typeof value !== 'number') return;
    var key = lower(col.name);
    var current = table.autoSeq[key];
    if (current === undefined || value >= current) {
      table.autoSeq[key] = value + 1;
    }
  }

  /*
   * 把一列「欄位 -> 原始值」組裝成完整列：套用 DEFAULT、AUTOINCREMENT、
   * 整數主鍵自動編號、型別強制轉換。
   * provided: Map(小寫欄名 -> 原始值)，未提供的欄位走預設。
   * autoSeq 在此直接推進；敘述失敗時由呼叫端以快照還原（見 executeInsert）。
   */
  function buildRowValues(state, table, provided, ctx) {
    var values = new Array(table.columns.length);
    var singleIntPK = isSingleIntegerPK(table);
    for (var i = 0; i < table.columns.length; i++) {
      var col = table.columns[i];
      var key = lower(col.name);
      var raw;
      var isProvided = provided.has(key);
      if (isProvided) raw = provided.get(key);
      else raw = undefined;

      var wantsAuto = (col.autoIncrement ||
        (singleIntPK && lower(singleIntPK.name) === key)) &&
        (!isProvided || raw === null || raw === undefined);

      if (wantsAuto) {
        values[i] = nextAutoValue(state, table, col);
        continue;
      }
      if (!isProvided) {
        values[i] = defaultValueForColumn(table, col, ctx);
        continue;
      }
      values[i] = coerceForColumn(raw, col.dataType, col.name);
      if (col.autoIncrement || (singleIntPK && lower(singleIntPK.name) === key)) {
        noteExplicitAutoValue(table, col, values[i]);
      }
    }
    return values;
  }

  function returningResult(statement, table, affectedRowsValues, ctx, affected, message) {
    var returning = statement.returning;
    if (!returning || returning.length === 0) {
      return makeResult([], [], affected, message);
    }
    var descriptors = [{
      alias: table.name, table: table.name,
      columns: table.columns.map(function (c) { return c.name; })
    }];
    var expanded = expandSelectColumns({ columns: returning }, descriptors);
    expanded.forEach(function (item) {
      validateExpr(item.expr, descriptors, outerDescriptorsOf(ctx), null, ctx);
    });
    var rows = affectedRowsValues.map(function (values) {
      var frame = frameForTableRow(table, table.name, values);
      return expanded.map(function (item) {
        return evalExpr(item.expr, childCtx(ctx, { frame: frame }));
      });
    });
    return makeResult(outputColumnNames(expanded), rows, affected, message);
  }

  function executeInsert(statement, ctx) {
    var state = ctx.state;
    if (getView(state, statement.table) && !getTable(state, statement.table)) {
      throw sqlError('不能 INSERT 到檢視表：' + statement.table, 'DML');
    }
    var table = requireTable(state, statement.table);
    var conflictMode = statement.orReplace ? 'replace'
      : statement.orIgnore ? 'ignore'
      : lower(statement.conflict || statement.orConflict || '') || 'abort';
    if (['replace', 'ignore', 'abort', 'fail', 'rollback'].indexOf(conflictMode) < 0) {
      conflictMode = 'abort';
    }

    // 目標欄位
    var targetColumns;
    if (statement.columns && statement.columns.length > 0) {
      var seenTargets = new Set();
      targetColumns = statement.columns.map(function (name) {
        var colName = typeof name === 'string' ? name : name.name;
        var idx = requireColumnIndex(table, colName);
        if (seenTargets.has(lower(colName))) {
          throw sqlError('INSERT 欄位重複：' + colName, 'DML');
        }
        seenTargets.add(lower(colName));
        return table.columns[idx].name;
      });
    } else {
      targetColumns = table.columns.map(function (c) { return c.name; });
    }

    // 來源列（原始值陣列，對齊 targetColumns）
    var sourceRows = [];
    if (statement.select) {
      var selectOutput = executeSelect(statement.select, ctx);
      if (selectOutput.columns.length !== targetColumns.length) {
        throw sqlError('INSERT INTO ... SELECT 欄位數不一致：目標 ' +
          targetColumns.length + ' 欄，查詢回傳 ' +
          selectOutput.columns.length + ' 欄', 'DML');
      }
      sourceRows = selectOutput.rows;
    } else if (statement.rows) {
      statement.rows.forEach(function (rowExprs) {
        if (!Array.isArray(rowExprs)) {
          throw errSyntax('INSERT VALUES 每一列必須是運算式清單');
        }
        if (rowExprs.length !== targetColumns.length) {
          throw sqlError('INSERT VALUES 欄位數不一致：目標 ' +
            targetColumns.length + ' 欄，VALUES 有 ' + rowExprs.length + ' 個值',
            'DML');
        }
        var values = rowExprs.map(function (expr, pos) {
          if (expr && expr.kind === 'default') {
            var colIdx = columnIndex(table, targetColumns[pos]);
            return defaultValueForColumn(table, table.columns[colIdx], ctx);
          }
          return evalExpr(expr, childCtx(ctx, { frame: { sources: [] },
            outerFrames: ctx.outerFrames }));
        });
        sourceRows.push(values);
      });
    } else if (statement.defaultValues) {
      sourceRows = [[]];
      targetColumns = [];
    } else {
      throw errSyntax('INSERT 缺少 VALUES 或 SELECT');
    }

    // 快照 autoSeq，失敗時還原（敘述原子性）
    var savedAutoSeq = deepClone(table.autoSeq);
    var savedNextRowid = table.nextRowid;

    try {
      var newRows = sourceRows.map(function (sourceRow) {
        var provided = new Map();
        targetColumns.forEach(function (colName, pos) {
          provided.set(lower(colName), sourceRow[pos]);
        });
        return buildRowValues(state, table, provided, ctx);
      });

      // 逐列基本約束（NOT NULL / CHECK / FK）
      var acceptedRows = [];
      var skipped = 0;
      newRows.forEach(function (rowValues) {
        try {
          checkRowBasics(state, table, rowValues, ctx, newRows);
          acceptedRows.push(rowValues);
        } catch (err) {
          if (conflictMode === 'ignore' && err.code === 'CONSTRAINT') {
            skipped++;
            return;
          }
          throw err;
        }
      });

      // 唯一性：與現有列 + 本批列一起檢查
      var workingRows = table.rows.slice();
      var workingRowids = table.rowids.slice();
      var replacedRowids = [];
      var finalNewRows = [];

      acceptedRows.forEach(function (rowValues) {
        var candidate = workingRows.concat(finalNewRows).concat([rowValues]);
        var conflict = findUniqueConflict(table, candidate) ||
          findUniqueIndexConflict(state, table, candidate);
        if (!conflict) {
          finalNewRows.push(rowValues);
          return;
        }
        if (conflictMode === 'ignore') {
          skipped++;
          return;
        }
        if (conflictMode === 'replace') {
          // 刪除所有與新列衝突的既有列（主鍵或唯一欄位相同）
          var conflictSets = uniqueSetsOf(table);
          var toRemove = new Set();
          workingRows.forEach(function (existing, pos) {
            var clashes = conflictSets.some(function (set) {
              var existingValues = rowValuesForColumns(table, existing, set.columns);
              var newValues = rowValuesForColumns(table, rowValues, set.columns);
              if (!set.isPK && (hasNull(existingValues) || hasNull(newValues))) {
                return false;
              }
              return encodeKey(existingValues) === encodeKey(newValues);
            });
            if (clashes) toRemove.add(pos);
          });
          // 本批先前列衝突時直接捨棄舊的
          finalNewRows = finalNewRows.filter(function (existing) {
            return !conflictSets.some(function (set) {
              var existingValues = rowValuesForColumns(table, existing, set.columns);
              var newValues = rowValuesForColumns(table, rowValues, set.columns);
              if (!set.isPK && (hasNull(existingValues) || hasNull(newValues))) {
                return false;
              }
              return encodeKey(existingValues) === encodeKey(newValues);
            });
          });
          var removedValues = [];
          workingRows = workingRows.filter(function (existing, pos) {
            if (toRemove.has(pos)) {
              removedValues.push(existing);
              replacedRowids.push(workingRowids[pos]);
              return false;
            }
            return true;
          });
          workingRowids = workingRowids.filter(function (rowid, pos) {
            return !toRemove.has(pos);
          });
          // REPLACE 刪除父列時仍受外鍵 RESTRICT 保護
          if (state.foreignKeysEnabled) {
            removedValues.forEach(function (removed) {
              var children = findReferencingChildren(state, table, removed, null)
                .filter(function (entry) {
                  return !(lower(entry.childTable.name) === lower(table.name));
                });
              if (children.length > 0) {
                throw errConstraint('INSERT OR REPLACE 會刪除被 ' +
                  children[0].childTable.name + ' 參照的列，外鍵 RESTRICT 阻止此操作');
              }
            });
          }
          var recheck = findUniqueConflict(table,
            workingRows.concat(finalNewRows).concat([rowValues]));
          if (recheck) throw uniqueConflictError(table, recheck);
          finalNewRows.push(rowValues);
          return;
        }
        throw uniqueConflictError(table, conflict);
      });

      // 套用：先移除被取代列的索引，再寫入新列
      if (replacedRowids.length > 0) {
        var replacedSet = new Set(replacedRowids);
        table.rows.forEach(function (row, pos) {
          if (replacedSet.has(table.rowids[pos])) {
            removeRowFromIndexes(state, table, row, table.rowids[pos]);
          }
        });
        var keptRows = [];
        var keptRowids = [];
        table.rows.forEach(function (row, pos) {
          if (!replacedSet.has(table.rowids[pos])) {
            keptRows.push(row);
            keptRowids.push(table.rowids[pos]);
          }
        });
        table.rows = keptRows;
        table.rowids = keptRowids;
      }

      var insertedValues = [];
      finalNewRows.forEach(function (rowValues) {
        var rowid = table.nextRowid++;
        table.rows.push(rowValues);
        table.rowids.push(rowid);
        addRowToIndexes(state, table, rowValues, rowid);
        insertedValues.push(rowValues);
      });

      var message = '已插入 ' + insertedValues.length + ' 列到 ' + table.name;
      if (skipped > 0) message += '（忽略 ' + skipped + ' 列衝突）';
      if (replacedRowids.length > 0) {
        message += '（取代 ' + replacedRowids.length + ' 列）';
      }
      var insertResult = returningResult(statement, table, insertedValues, ctx,
        insertedValues.length, message);
      if (insertedValues.length > 0) {
        var pkColumn = isSingleIntegerPK(table);
        insertResult.lastInsertId = pkColumn
          ? insertedValues[insertedValues.length - 1][
              columnIndex(table, pkColumn.name)]
          : table.rowids[table.rowids.length - 1];
      }
      return insertResult;
    } catch (err) {
      table.autoSeq = savedAutoSeq;
      table.nextRowid = savedNextRowid;
      throw err;
    }
  }

  /*
   * 找出符合 WHERE 的列位置（UPDATE/DELETE 共用）。
   * 單表 WHERE 會嘗試索引掃描縮小候選，再套用完整 WHERE。
   */
  function findMatchingRowPositions(state, table, alias, whereExpr, ctx) {
    var descriptors = [{
      alias: alias, table: table.name,
      columns: table.columns.map(function (c) { return c.name; })
    }];
    if (whereExpr) {
      if (containsAggregate(whereExpr)) {
        throw sqlError('WHERE 子句不能使用彙總函數', 'AGGREGATE');
      }
      validateExpr(whereExpr, descriptors, outerDescriptorsOf(ctx), null, ctx);
    }
    var candidatePositions = null;
    if (whereExpr) {
      var indexPlan = planIndexScan(state, table, alias, whereExpr, ctx);
      if (indexPlan) {
        var rowidToPos = new Map();
        table.rowids.forEach(function (rowid, pos) { rowidToPos.set(rowid, pos); });
        candidatePositions = executeIndexScan(indexPlan, table)
          .map(function (rowid) { return rowidToPos.get(rowid); })
          .filter(function (pos) { return pos !== undefined; })
          .sort(function (a, b) { return a - b; });
      }
    }
    if (candidatePositions === null) {
      candidatePositions = table.rows.map(function (row, pos) { return pos; });
    }
    if (!whereExpr) return candidatePositions;
    return candidatePositions.filter(function (pos) {
      var frame = frameForTableRow(table, alias, table.rows[pos]);
      return isTruthy(evalExpr(whereExpr, childCtx(ctx, { frame: frame })));
    });
  }

  function executeUpdate(statement, ctx) {
    var state = ctx.state;
    if (getView(state, statement.table) && !getTable(state, statement.table)) {
      throw sqlError('不能 UPDATE 檢視表：' + statement.table, 'DML');
    }
    var table = requireTable(state, statement.table);
    var alias = statement.alias || table.name;
    var setList = statement.set || [];
    if (setList.length === 0) throw errSyntax('UPDATE 缺少 SET');

    var assignments = setList.map(function (item) {
      var colName = typeof item.column === 'string' ? item.column : item.column.name;
      var idx = requireColumnIndex(table, colName);
      return { column: table.columns[idx], columnPos: idx, expr: item.expr };
    });
    var seenSet = new Set();
    assignments.forEach(function (assignment) {
      if (seenSet.has(lower(assignment.column.name))) {
        throw sqlError('UPDATE SET 欄位重複：' + assignment.column.name, 'DML');
      }
      seenSet.add(lower(assignment.column.name));
      if (containsAggregate(assignment.expr)) {
        throw sqlError('UPDATE SET 不能使用彙總函數', 'AGGREGATE');
      }
    });

    var descriptors = [{
      alias: alias, table: table.name,
      columns: table.columns.map(function (c) { return c.name; })
    }];
    assignments.forEach(function (assignment) {
      validateExpr(assignment.expr, descriptors, outerDescriptorsOf(ctx), null, ctx);
    });

    var positions = findMatchingRowPositions(state, table, alias, statement.where, ctx);

    if (statement.orderBy && statement.orderBy.length > 0) {
      var projectedLike = positions.map(function (pos) {
        return {
          values: table.rows[pos],
          frame: frameForTableRow(table, alias, table.rows[pos]),
          group: null,
          pos: pos
        };
      });
      var sorted = sortProjected(projectedLike, statement.orderBy,
        table.columns.map(function (c) { return c.name; }), new Map(), ctx);
      positions = sorted.map(function (entry) { return entry.pos; });
    }
    var limitOffset = normalizeLimitOffset(statement, ctx);
    if (limitOffset.offset > 0) positions = positions.slice(limitOffset.offset);
    if (limitOffset.limit !== null) positions = positions.slice(0, limitOffset.limit);

    // 計算新列（尚未套用）
    var updates = positions.map(function (pos) {
      var oldValues = table.rows[pos];
      var newValues = oldValues.slice();
      var frame = frameForTableRow(table, alias, oldValues);
      assignments.forEach(function (assignment) {
        var raw = assignment.expr && assignment.expr.kind === 'default'
          ? defaultValueForColumn(table, assignment.column, ctx)
          : evalExpr(assignment.expr, childCtx(ctx, { frame: frame }));
        newValues[assignment.columnPos] =
          coerceForColumn(raw, assignment.column.dataType, assignment.column.name);
      });
      return { pos: pos, rowid: table.rowids[pos], oldValues: oldValues, newValues: newValues };
    });

    // 最終狀態（供自我參照外鍵與唯一性檢查）
    var finalRows = table.rows.slice();
    updates.forEach(function (update) { finalRows[update.pos] = update.newValues; });

    // 驗證：基本約束
    updates.forEach(function (update) {
      checkRowBasics(state, table, update.newValues, ctx, finalRows);
    });

    // 驗證：唯一性（最終狀態）
    var conflict = findUniqueConflict(table, finalRows) ||
      findUniqueIndexConflict(state, table, finalRows);
    if (conflict) throw uniqueConflictError(table, conflict);

    // 驗證/處理：父鍵被更新時的外鍵動作
    var changedColumns = assignments.map(function (a) { return a.column.name; });
    var cascadeActions = [];
    if (state.foreignKeysEnabled) {
      updates.forEach(function (update) {
        var children = findReferencingChildren(
          state, table, update.oldValues, changedColumns);
        children.forEach(function (entry) {
          var action = upper(entry.fk.references.onUpdate || 'RESTRICT');
          // 參照值實際未變則不觸發
          var ref = referencedColumnsOf(state, entry.fk);
          var oldRefValues = rowValuesForColumns(table, update.oldValues, ref.columns);
          var newRefValues = rowValuesForColumns(table, update.newValues, ref.columns);
          if (encodeKey(oldRefValues) === encodeKey(newRefValues)) return;
          if (action === 'CASCADE') {
            cascadeActions.push({
              entry: entry, newRefValues: newRefValues
            });
          } else if (action === 'SET NULL') {
            cascadeActions.push({ entry: entry, newRefValues: null });
          } else {
            throw errConstraint('外鍵違反：' + entry.childTable.name +
              ' 參照 ' + table.name + ' 的列，更新父鍵被 RESTRICT 阻止');
          }
        });
      });
    }

    // 套用更新 + 索引維護
    updates.forEach(function (update) {
      removeRowFromIndexes(state, table, update.oldValues, update.rowid);
      table.rows[update.pos] = update.newValues;
      addRowToIndexes(state, table, update.newValues, update.rowid);
      assignments.forEach(function (assignment) {
        if (assignment.column.autoIncrement) {
          noteExplicitAutoValue(table, assignment.column,
            update.newValues[assignment.columnPos]);
        }
      });
    });

    // 套用 CASCADE / SET NULL
    cascadeActions.forEach(function (cascade) {
      var childTable = cascade.entry.childTable;
      cascade.entry.rowIndexes.forEach(function (rowPos) {
        var oldChild = childTable.rows[rowPos];
        var newChild = oldChild.slice();
        cascade.entry.fk.columns.forEach(function (colName, i) {
          var idx = columnIndex(childTable, colName);
          newChild[idx] = cascade.newRefValues === null
            ? null
            : coerceForColumn(cascade.newRefValues[i],
                childTable.columns[idx].dataType, colName);
        });
        removeRowFromIndexes(state, childTable, oldChild, childTable.rowids[rowPos]);
        childTable.rows[rowPos] = newChild;
        addRowToIndexes(state, childTable, newChild, childTable.rowids[rowPos]);
      });
    });

    return returningResult(statement, table,
      updates.map(function (u) { return u.newValues; }), ctx,
      updates.length, '已更新 ' + updates.length + ' 列（' + table.name + '）');
  }

  function executeDelete(statement, ctx) {
    var state = ctx.state;
    if (getView(state, statement.table) && !getTable(state, statement.table)) {
      throw sqlError('不能 DELETE 檢視表：' + statement.table, 'DML');
    }
    var table = requireTable(state, statement.table);
    var alias = statement.alias || table.name;
    var positions = findMatchingRowPositions(state, table, alias, statement.where, ctx);

    var limitOffset = normalizeLimitOffset(statement, ctx);
    if (limitOffset.offset > 0) positions = positions.slice(limitOffset.offset);
    if (limitOffset.limit !== null) positions = positions.slice(0, limitOffset.limit);

    // 外鍵動作規劃（遞迴 CASCADE）
    var deletionPlan = new Map(); // 小寫表名 -> {table, rowids:Set}
    var setNullActions = [];

    function planDelete(targetTable, rowPositions, depth) {
      if (depth > 64) {
        throw sqlError('外鍵 CASCADE 巢狀過深，可能有循環參照', 'FK');
      }
      var key = lower(targetTable.name);
      var entry = deletionPlan.get(key);
      if (!entry) {
        entry = { table: targetTable, rowids: new Set() };
        deletionPlan.set(key, entry);
      }
      var freshPositions = [];
      rowPositions.forEach(function (pos) {
        var rowid = targetTable.rowids[pos];
        if (!entry.rowids.has(rowid)) {
          entry.rowids.add(rowid);
          freshPositions.push(pos);
        }
      });
      if (!state.foreignKeysEnabled) return;
      freshPositions.forEach(function (pos) {
        var children = findReferencingChildren(
          state, targetTable, targetTable.rows[pos], null);
        children.forEach(function (childEntry) {
          // 同表自參照且子列也在刪除清單中則不需動作
          var action = upper(childEntry.fk.references.onDelete || 'RESTRICT');
          if (action === 'CASCADE') {
            planDelete(childEntry.childTable, childEntry.rowIndexes, depth + 1);
          } else if (action === 'SET NULL') {
            setNullActions.push(childEntry);
          } else {
            var childPlan = deletionPlan.get(lower(childEntry.childTable.name));
            var allChildrenDeleted = childEntry.rowIndexes.every(function (childPos) {
              return childPlan &&
                childPlan.rowids.has(childEntry.childTable.rowids[childPos]);
            });
            if (!allChildrenDeleted) {
              throw errConstraint('外鍵違反：' + childEntry.childTable.name +
                ' 有 ' + childEntry.rowIndexes.length + ' 列參照 ' +
                targetTable.name + '，刪除被 RESTRICT 阻止');
            }
          }
        });
      });
    }

    planDelete(table, positions, 0);

    var deletedValues = positions.map(function (pos) { return table.rows[pos]; });

    // 套用 SET NULL（子列若同時被 CASCADE 刪除則跳過）
    setNullActions.forEach(function (entry) {
      var childTable = entry.childTable;
      var childPlan = deletionPlan.get(lower(childTable.name));
      entry.rowIndexes.forEach(function (rowPos) {
        if (childPlan && childPlan.rowids.has(childTable.rowids[rowPos])) return;
        var oldChild = childTable.rows[rowPos];
        var newChild = oldChild.slice();
        entry.fk.columns.forEach(function (colName) {
          var idx = columnIndex(childTable, colName);
          if (childTable.columns[idx].notNull) {
            throw errConstraint('外鍵 SET NULL 失敗：欄位 ' +
              childTable.name + '.' + colName + ' 為 NOT NULL');
          }
          newChild[idx] = null;
        });
        removeRowFromIndexes(state, childTable, oldChild, childTable.rowids[rowPos]);
        childTable.rows[rowPos] = newChild;
        addRowToIndexes(state, childTable, newChild, childTable.rowids[rowPos]);
      });
    });

    // 套用刪除
    var totalDeleted = 0;
    deletionPlan.forEach(function (entry) {
      var targetTable = entry.table;
      var keptRows = [];
      var keptRowids = [];
      targetTable.rows.forEach(function (row, pos) {
        if (entry.rowids.has(targetTable.rowids[pos])) {
          removeRowFromIndexes(state, targetTable, row, targetTable.rowids[pos]);
          totalDeleted++;
        } else {
          keptRows.push(row);
          keptRowids.push(targetTable.rowids[pos]);
        }
      });
      targetTable.rows = keptRows;
      targetTable.rowids = keptRowids;
    });

    var message = '已刪除 ' + positions.length + ' 列（' + table.name + '）';
    if (totalDeleted > positions.length) {
      message += '，含 CASCADE 連帶刪除共 ' + totalDeleted + ' 列';
    }
    return returningResult(statement, table, deletedValues, ctx,
      positions.length, message);
  }

  function executeTruncate(statement, ctx) {
    var state = ctx.state;
    var table = requireTable(state, statement.table || statement.name);
    if (state.foreignKeysEnabled) {
      var referenced = false;
      state.tables.forEach(function (other) {
        if (lower(other.name) === lower(table.name)) return;
        foreignKeysOf(other).forEach(function (fk) {
          if (lower(fk.references.table) === lower(table.name) &&
              other.rows.length > 0) {
            referenced = true;
          }
        });
      });
      if (referenced) {
        throw errConstraint('資料表 ' + table.name +
          ' 被其他資料表的外鍵參照，無法 TRUNCATE');
      }
    }
    var count = table.rows.length;
    table.rows = [];
    table.rowids = [];
    table.autoSeq = {};
    rebuildTableIndexes(state, table);
    return makeResult([], [], count,
      '已清空資料表 ' + table.name + '（' + count + ' 列）');
  }

  /* ================================================================
   * 交易 / PRAGMA / EXPLAIN / 敘述分派
   * ================================================================ */

  function executeBegin(state) {
    if (state.inTransaction) {
      throw sqlError('已在交易中，不能重複 BEGIN', 'TRANSACTION');
    }
    state.snapshot = snapshotState(state);
    state.savepoints = [];
    state.inTransaction = true;
    return makeResult([], [], 0, '交易開始');
  }

  function executeCommit(state) {
    if (!state.inTransaction) {
      throw sqlError('目前不在交易中，無法 COMMIT', 'TRANSACTION');
    }
    state.snapshot = null;
    state.savepoints = [];
    state.inTransaction = false;
    return makeResult([], [], 0, '交易已提交');
  }

  function executeRollback(state) {
    if (!state.inTransaction) {
      throw sqlError('目前不在交易中，無法 ROLLBACK', 'TRANSACTION');
    }
    var snapshot = state.snapshot;
    state.inTransaction = false;
    state.snapshot = null;
    state.savepoints = [];
    restoreSnapshot(state, snapshot);
    state.inTransaction = false;
    return makeResult([], [], 0, '交易已還原');
  }

  function executeSavepoint(statement, state) {
    if (!state.inTransaction) executeBegin(state);
    var name = statement.name || 'savepoint_' + (state.savepoints.length + 1);
    state.savepoints = state.savepoints.filter(function (sp) {
      return lower(sp.name) !== lower(name);
    });
    state.savepoints.push({ name: name, snapshot: snapshotState(state) });
    return makeResult([], [], 0, '已建立儲存點 ' + name);
  }

  function executeReleaseSavepoint(statement, state) {
    var name = statement.name;
    var pos = -1;
    state.savepoints.forEach(function (sp, i) {
      if (lower(sp.name) === lower(name)) pos = i;
    });
    if (pos < 0) throw sqlError('找不到儲存點：' + name, 'TRANSACTION');
    state.savepoints = state.savepoints.slice(0, pos);
    return makeResult([], [], 0, '已釋放儲存點 ' + name);
  }

  function executeRollbackToSavepoint(statement, state) {
    var name = statement.name;
    var pos = -1;
    state.savepoints.forEach(function (sp, i) {
      if (lower(sp.name) === lower(name)) pos = i;
    });
    if (pos < 0) throw sqlError('找不到儲存點：' + name, 'TRANSACTION');
    var snapshot = state.savepoints[pos].snapshot;
    restoreSnapshot(state, snapshot);
    state.inTransaction = true;
    state.savepoints = state.savepoints.slice(0, pos + 1);
    return makeResult([], [], 0, '已還原至儲存點 ' + name);
  }

  function integrityCheck(state) {
    var problems = [];
    state.tables.forEach(function (table) {
      var conflict = findUniqueConflict(table, table.rows);
      if (conflict) {
        problems.push(table.name + ' 主鍵/唯一約束重複：(' +
          conflict.columns.join(', ') + ')');
      }
      table.rows.forEach(function (row, pos) {
        table.columns.forEach(function (col, colPos) {
          if ((col.notNull || col.primaryKey) &&
              (row[colPos] === null || row[colPos] === undefined)) {
            problems.push(table.name + ' 第 ' + (pos + 1) + ' 列欄位 ' +
              col.name + ' 為 NULL');
          }
        });
        if (state.foreignKeysEnabled) {
          foreignKeysOf(table).forEach(function (fk) {
            var values = rowValuesForColumns(table, row, fk.columns);
            if (hasNull(values)) return;
            try {
              if (!findParentRow(state, fk, values)) {
                problems.push(table.name + ' 第 ' + (pos + 1) +
                  ' 列外鍵 (' + fk.columns.join(', ') + ') 參照不存在');
              }
            } catch (err) {
              problems.push(table.name + ' 外鍵參照錯誤：' + err.message);
            }
          });
        }
      });
      indexesForTable(state, table.name).forEach(function (index) {
        if (index.sorted.length !== table.rows.length) {
          problems.push('索引 ' + index.name + ' 列數不一致');
        }
      });
    });
    return problems;
  }

  function executePragma(statement, ctx) {
    var state = ctx.state;
    var name = lower(statement.name || '');
    var arg = statement.value !== undefined ? statement.value
      : statement.arg !== undefined ? statement.arg
      : statement.table;
    if (arg && typeof arg === 'object') {
      // parser 可能以運算式節點表示參數：column{name} / literal{value}
      if (arg.kind === 'column') arg = arg.name;
      else if (arg.kind === 'literal') arg = literalValue(arg);
    }

    if (name === 'table_info' || name === 'tableinfo') {
      var table = requireTable(state, arg);
      var rows = table.columns.map(function (col, i) {
        return [
          i, col.name, col.dataType,
          col.notNull ? 1 : 0,
          col.hasDefault ? exprToString(col.defaultExpr) : null,
          col.primaryKey ? 1 : 0
        ];
      });
      return makeResult(['cid', 'name', 'type', 'notnull', 'dflt_value', 'pk'],
        rows, rows.length, '資料表 ' + table.name + ' 的欄位資訊');
    }
    if (name === 'index_list' || name === 'indexlist') {
      var indexTable = requireTable(state, arg);
      var indexRows = indexesForTable(state, indexTable.name)
        .filter(function (index) { return !index.implicit; })
        .map(function (index, i) {
          return [i, index.name, index.unique ? 1 : 0,
            index.columns.map(function (c) { return c.name; }).join(', ')];
        });
      return makeResult(['seq', 'name', 'unique', 'columns'], indexRows,
        indexRows.length, '資料表 ' + indexTable.name + ' 的索引清單');
    }
    if (name === 'foreign_key_list' || name === 'foreignkeylist') {
      var fkTable = requireTable(state, arg);
      var fkRows = [];
      foreignKeysOf(fkTable).forEach(function (fk, i) {
        fk.columns.forEach(function (colName, pos) {
          fkRows.push([
            i, fk.references.table, colName,
            fk.references.columns ? fk.references.columns[pos] : null,
            fk.references.onUpdate, fk.references.onDelete
          ]);
        });
      });
      return makeResult(['id', 'table', 'from', 'to', 'on_update', 'on_delete'],
        fkRows, fkRows.length, '資料表 ' + fkTable.name + ' 的外鍵清單');
    }
    if (name === 'foreign_keys' || name === 'foreignkeys') {
      if (arg === undefined || arg === null) {
        return makeResult(['foreign_keys'], [[state.foreignKeysEnabled ? 1 : 0]],
          1, '外鍵檢查目前' + (state.foreignKeysEnabled ? '啟用' : '停用'));
      }
      var enabled = isTruthy(
        typeof arg === 'string' ? (lower(arg) === 'on' || lower(arg) === 'true' ? 1 : 0)
          : arg);
      state.foreignKeysEnabled = enabled;
      return makeResult([], [], 0, '外鍵檢查已' + (enabled ? '啟用' : '停用'));
    }
    if (name === 'integrity_check' || name === 'integritycheck') {
      var problems = integrityCheck(state);
      if (problems.length === 0) {
        return makeResult(['integrity_check'], [['ok']], 1, '完整性檢查通過');
      }
      return makeResult(['integrity_check'],
        problems.map(function (p) { return [p]; }),
        problems.length, '完整性檢查發現 ' + problems.length + ' 個問題');
    }
    if (name === 'database_list' || name === 'databaselist') {
      return makeResult(['seq', 'name'], [[0, state.name]], 1, '資料庫清單');
    }
    if (name === 'user_version' || name === 'userversion') {
      return makeResult(['user_version'], [[1]], 1, '使用者版本');
    }
    throw sqlError('不支援的 PRAGMA：' + statement.name, 'UNSUPPORTED');
  }

  function executeExplain(statement, ctx) {
    var inner = statement.statement;
    if (!inner) throw errSyntax('EXPLAIN 之後缺少敘述');
    var plan = planStatement(inner, ctx);
    var flat = flattenPlan(plan);
    var rows = flat.map(function (entry) {
      return [
        repeatStr('  ', entry.depth) + entry.op,
        entry.detail,
        entry.estimatedRows
      ];
    });
    var result = makeResult(['操作', '說明', '預估列數'], rows, rows.length,
      '查詢計畫（預估 ' + plan.estimatedRows + ' 列）', plan);
    result.planText = planToText(plan);
    return result;
  }

  function normalizeStatementKind(statement) {
    if (!statement || typeof statement !== 'object') return '';
    var kind = lower(statement.kind || statement.type || '');
    kind = kind.replace(/[-_\s]/g, '');
    var aliases = {
      createtable: 'createTable',
      droptable: 'dropTable',
      createindex: 'createIndex',
      dropindex: 'dropIndex',
      createview: 'createView',
      dropview: 'dropView',
      altertable: 'alterTable',
      insert: 'insert',
      update: 'update',
      delete: 'delete',
      select: 'select',
      with: 'with',
      begin: 'begin',
      begintransaction: 'begin',
      commit: 'commit',
      rollback: 'rollback',
      explain: 'explain',
      pragma: 'pragma',
      savepoint: 'savepoint',
      release: 'release',
      releasesavepoint: 'release',
      rollbackto: 'rollbackTo',
      rollbacktosavepoint: 'rollbackTo',
      truncate: 'truncate',
      truncatetable: 'truncate'
    };
    return aliases[kind] || kind;
  }

  function executeStatement(statement, ctx) {
    var state = ctx.state;
    prepareParams(ctx, statement);
    var kind = normalizeStatementKind(statement);
    switch (kind) {
      case 'select': {
        var plan = null;
        try {
          plan = planSelect(statement, ctx);
        } catch (err) {
          plan = null; // 規劃失敗不阻擋執行，執行階段會拋正確錯誤
        }
        var output = executeSelect(statement, ctx);
        return selectResult(output, plan);
      }
      case 'with': {
        var innerKind = statement.statement
          ? normalizeStatementKind(statement.statement) : '';
        if (innerKind === 'select' || innerKind === 'with' || !innerKind) {
          var withPlan = null;
          try {
            withPlan = planSelect(statement, ctx);
          } catch (err) {
            withPlan = null;
          }
          var withOutput = executeWith(statement, ctx);
          if (withOutput && withOutput.columns && withOutput.rows &&
              withOutput.message === undefined) {
            return selectResult(withOutput, withPlan);
          }
          return withOutput;
        }
        return executeWith(statement, ctx);
      }
      case 'createTable':
        return executeCreateTable(statement, ctx);
      case 'dropTable':
        return executeDropTable(statement, ctx);
      case 'createIndex':
        return executeCreateIndex(statement, ctx);
      case 'dropIndex':
        return executeDropIndex(statement, ctx);
      case 'createView':
        return executeCreateView(statement, ctx);
      case 'dropView':
        return executeDropView(statement, ctx);
      case 'alterTable':
        return executeAlterTable(statement, ctx);
      case 'insert':
        return executeInsert(statement, ctx);
      case 'update':
        return executeUpdate(statement, ctx);
      case 'delete':
        return executeDelete(statement, ctx);
      case 'truncate':
        return executeTruncate(statement, ctx);
      case 'begin':
        return executeBegin(state);
      case 'commit':
        return executeCommit(state);
      case 'rollback':
        if (statement.savepoint || statement.toSavepoint) {
          return executeRollbackToSavepoint(
            { name: statement.savepoint || statement.toSavepoint }, state);
        }
        return executeRollback(state);
      case 'savepoint':
        return executeSavepoint(statement, state);
      case 'release':
        return executeReleaseSavepoint(statement, state);
      case 'rollbackTo':
        return executeRollbackToSavepoint(statement, state);
      case 'explain':
        return executeExplain(statement, ctx);
      case 'pragma':
        return executePragma(statement, ctx);
      default:
        throw sqlError('不支援的敘述類型：' + (statement.kind || kind), 'UNSUPPORTED');
    }
  }

  /* ================================================================
   * 結構描述（schema / tables / indexes / stats）
   * ================================================================ */

  function defaultDisplayValue(col) {
    if (!col.hasDefault || !col.defaultExpr) return null;
    if (col.defaultExpr.kind === 'literal') return literalValue(col.defaultExpr);
    return exprToString(col.defaultExpr);
  }

  function describeTable(state, table) {
    return {
      name: table.name,
      columns: table.columns.map(function (col) {
        return {
          name: col.name,
          dataType: col.dataType,
          primaryKey: col.primaryKey,
          notNull: col.notNull,
          unique: col.unique,
          autoIncrement: col.autoIncrement,
          default: defaultDisplayValue(col),
          check: col.checkExpr ? exprToString(col.checkExpr) : null,
          references: col.references ? {
            table: col.references.table,
            columns: col.references.columns,
            onDelete: col.references.onDelete,
            onUpdate: col.references.onUpdate
          } : null
        };
      }),
      indexes: indexesForTable(state, table.name)
        .filter(function (index) { return !index.implicit; })
        .map(function (index) {
          return {
            name: index.name,
            table: index.table,
            columns: index.columns.map(function (c) { return c.name; }),
            unique: index.unique
          };
        }),
      rowCount: table.rows.length,
      primaryKey: primaryKeyColumns(table),
      foreignKeys: foreignKeysOf(table).map(function (fk) {
        return {
          columns: fk.columns.slice(),
          references: {
            table: fk.references.table,
            columns: fk.references.columns
              ? fk.references.columns.slice() : null,
            onDelete: fk.references.onDelete,
            onUpdate: fk.references.onUpdate
          }
        };
      }),
      checks: checkExprsOf(table).map(function (check) {
        return exprToString(check.expr);
      })
    };
  }

  /* ================================================================
   * Parser 存取
   * ================================================================ */

  function requireParser() {
    var parser = KOS.data && KOS.data.sqlParser;
    if (!parser || (typeof parser.parse !== 'function' &&
                    typeof parser.parseAll !== 'function')) {
      throw sqlError('SQL 解析器尚未載入（KOS.data.sqlParser 缺席）', 'PARSER');
    }
    return parser;
  }

  function parseOne(sql) {
    var parser = requireParser();
    try {
      if (typeof parser.parse === 'function') return parser.parse(sql);
      var all = parser.parseAll(sql);
      if (!all || all.length === 0) throw errSyntax('空白敘述');
      return all[0];
    } catch (err) {
      if (err && err.isSqlError) throw err;
      throw sqlError('語法錯誤：' + (err && err.message ? err.message : String(err)),
        'SYNTAX');
    }
  }

  function parseMany(sql) {
    var parser = requireParser();
    try {
      if (typeof parser.parseAll === 'function') {
        return parser.parseAll(sql) || [];
      }
      var one = parser.parse(sql);
      return one ? [one] : [];
    } catch (err) {
      if (err && err.isSqlError) throw err;
      throw sqlError('語法錯誤：' + (err && err.message ? err.message : String(err)),
        'SYNTAX');
    }
  }

  /* ================================================================
   * 公開 API：db 物件
   * ================================================================ */

  function wrapDB(state) {
    var db = {
      name: state.name,

      query: function (sql, params) {
        var statement;
        if (sql && typeof sql === 'object') {
          statement = sql; // 允許直接傳入 AST（測試/進階用途）
        } else {
          if (typeof sql !== 'string' || trim(sql) === '') {
            throw errSyntax('查詢不可為空');
          }
          statement = parseOne(sql);
        }
        state.queriesRun++;
        var ctx = makeCtx(state, params);
        return executeStatement(statement, ctx);
      },

      exec: function (sql) {
        if (typeof sql !== 'string' || trim(sql) === '') {
          throw errSyntax('敘述不可為空');
        }
        var statements = parseMany(sql);
        var results = [];
        for (var i = 0; i < statements.length; i++) {
          state.queriesRun++;
          var ctx = makeCtx(state, []);
          results.push(executeStatement(statements[i], ctx));
        }
        return results;
      },

      execute: function (sql, params) {
        return db.query(sql, params);
      },

      prepare: function (sql) {
        var statement = typeof sql === 'string' ? parseOne(sql) : sql;
        return {
          sql: typeof sql === 'string' ? sql : null,
          run: function (params) {
            state.queriesRun++;
            return executeStatement(statement, makeCtx(state, params));
          },
          all: function (params) {
            var result = this.run(params);
            return result.rows.map(function (row) {
              var obj = {};
              result.columns.forEach(function (column, i) {
                obj[column] = row[i];
              });
              return obj;
            });
          },
          get: function (params) {
            var rows = this.all(params);
            return rows.length > 0 ? rows[0] : null;
          }
        };
      },

      tables: function () {
        var names = [];
        state.tables.forEach(function (table) { names.push(table.name); });
        return names;
      },

      views: function () {
        var names = [];
        state.views.forEach(function (view) { names.push(view.name); });
        return names;
      },

      schema: function (tableName) {
        if (tableName !== undefined && tableName !== null) {
          var table = getTable(state, tableName);
          if (table) return describeTable(state, table);
          var view = getView(state, tableName);
          if (view) {
            var ctx = makeCtx(state, []);
            return {
              name: view.name,
              isView: true,
              columns: selectOutputColumns(view.select, ctx).map(function (name) {
                return {
                  name: name, dataType: 'TEXT', primaryKey: false,
                  notNull: false, unique: false, autoIncrement: false,
                  default: null
                };
              }),
              indexes: [],
              rowCount: null,
              foreignKeys: []
            };
          }
          throw errUnknownTable(tableName);
        }
        var descriptions = [];
        state.tables.forEach(function (table) {
          descriptions.push(describeTable(state, table));
        });
        return descriptions;
      },

      indexes: function () {
        var list = [];
        state.indexes.forEach(function (index) {
          if (index.implicit) return;
          list.push({
            name: index.name,
            table: index.table,
            columns: index.columns.map(function (c) { return c.name; }),
            unique: index.unique
          });
        });
        return list;
      },

      serialize: function () {
        return JSON.stringify(serializeState(state));
      },

      saveToVFS: function (path) {
        if (!KOS.fs || typeof KOS.fs.write !== 'function') {
          throw sqlError('虛擬檔案系統（KOS.fs）尚未載入，無法存檔', 'VFS');
        }
        if (!path) throw sqlError('saveToVFS 需要檔案路徑', 'VFS');
        KOS.fs.write(path, db.serialize());
        return makeResult([], [], 0, '已儲存資料庫到 ' + path);
      },

      loadFromVFS: function (path) {
        if (!KOS.fs || typeof KOS.fs.read !== 'function') {
          throw sqlError('虛擬檔案系統（KOS.fs）尚未載入，無法讀檔', 'VFS');
        }
        if (!path) throw sqlError('loadFromVFS 需要檔案路徑', 'VFS');
        var content;
        try {
          content = KOS.fs.read(path);
        } catch (err) {
          throw sqlError('無法讀取資料庫檔案 ' + path + '：' +
            (err && err.message ? err.message : String(err)), 'VFS');
        }
        var data;
        try {
          data = JSON.parse(content);
        } catch (err) {
          throw sqlError('資料庫檔案 ' + path + ' 不是有效的 JSON', 'VFS');
        }
        deserializeInto(state, data);
        state.inTransaction = false;
        state.snapshot = null;
        state.savepoints = [];
        db.name = state.name;
        return db;
      },

      explain: function (sql) {
        var statement = typeof sql === 'string' ? parseOne(sql) : sql;
        if (normalizeStatementKind(statement) === 'explain') {
          statement = statement.statement;
        }
        var ctx = makeCtx(state, []);
        prepareParams(ctx, statement);
        var plan = planStatement(statement, ctx);
        plan.text = planToText(plan);
        return plan;
      },

      stats: function () {
        var totalRows = 0;
        state.tables.forEach(function (table) { totalRows += table.rows.length; });
        var indexCount = 0;
        state.indexes.forEach(function (index) {
          if (!index.implicit) indexCount++;
        });
        return {
          name: state.name,
          tables: state.tables.size,
          views: state.views.size,
          rows: totalRows,
          indexes: indexCount,
          queriesRun: state.queriesRun,
          inTransaction: state.inTransaction,
          foreignKeysEnabled: state.foreignKeysEnabled
        };
      },

      begin: function () { return executeBegin(state); },
      commit: function () { return executeCommit(state); },
      rollback: function () { return executeRollback(state); },

      transaction: function (fn) {
        executeBegin(state);
        try {
          var result = fn(db);
          executeCommit(state);
          return result;
        } catch (err) {
          if (state.inTransaction) executeRollback(state);
          throw err;
        }
      },

      seedDemo: function () {
        return seedDemo(state, db);
      },

      // 進階：直接存取內部狀態（除錯/測試）
      _state: state
    };

    Object.defineProperty(db, 'inTransaction', {
      enumerable: true,
      get: function () { return state.inTransaction; }
    });

    return db;
  }

  /* ================================================================
   * 示範資料（部門 / 員工 / 產品 / 訂單）
   * 內容為虛構示意資料；UI 顯示時應標示「示意」。
   * ================================================================ */

  function lit(value) {
    return { kind: 'literal', value: value };
  }

  function seedDemo(state, db) {
    // 依外鍵相依順序移除舊示範表（訂單 -> 員工/產品 -> 部門）
    ['訂單明細', '訂單', '員工', '產品', '部門'].forEach(function (name) {
      dropTableInternal(state, name);
    });
    var ctx = makeCtx(state, []);

    executeStatement({
      kind: 'createTable',
      name: '部門',
      ifNotExists: false,
      columns: [
        { name: '部門編號', dataType: 'INTEGER', primaryKey: true, autoIncrement: true },
        { name: '部門名稱', dataType: 'TEXT', notNull: true, unique: true },
        { name: '地點', dataType: 'TEXT' },
        { name: '成立日期', dataType: 'DATE' }
      ],
      constraints: []
    }, ctx);

    executeStatement({
      kind: 'createTable',
      name: '員工',
      ifNotExists: false,
      columns: [
        { name: '員工編號', dataType: 'INTEGER', primaryKey: true, autoIncrement: true },
        { name: '姓名', dataType: 'TEXT', notNull: true },
        { name: '職稱', dataType: 'TEXT' },
        { name: '部門編號', dataType: 'INTEGER',
          references: { table: '部門', column: '部門編號', onDelete: 'SET NULL' } },
        { name: '主管編號', dataType: 'INTEGER',
          references: { table: '員工', column: '員工編號', onDelete: 'SET NULL' } },
        { name: '薪資', dataType: 'INTEGER', notNull: true,
          check: {
            kind: 'binary', op: '>',
            left: { kind: 'column', name: '薪資' }, right: lit(0)
          } },
        { name: '到職日期', dataType: 'DATE' },
        { name: '電子郵件', dataType: 'TEXT', unique: true },
        { name: '在職', dataType: 'BOOLEAN', default: 1 }
      ],
      constraints: []
    }, ctx);

    executeStatement({
      kind: 'createTable',
      name: '產品',
      ifNotExists: false,
      columns: [
        { name: '產品編號', dataType: 'INTEGER', primaryKey: true, autoIncrement: true },
        { name: '產品名稱', dataType: 'TEXT', notNull: true },
        { name: '類別', dataType: 'TEXT' },
        { name: '單價', dataType: 'REAL', notNull: true,
          check: {
            kind: 'binary', op: '>=',
            left: { kind: 'column', name: '單價' }, right: lit(0)
          } },
        { name: '庫存', dataType: 'INTEGER', default: 0 },
        { name: '上架', dataType: 'BOOLEAN', default: 1 }
      ],
      constraints: []
    }, ctx);

    executeStatement({
      kind: 'createTable',
      name: '訂單',
      ifNotExists: false,
      columns: [
        { name: '訂單編號', dataType: 'INTEGER', primaryKey: true, autoIncrement: true },
        { name: '客戶名稱', dataType: 'TEXT', notNull: true },
        { name: '負責員工', dataType: 'INTEGER',
          references: { table: '員工', column: '員工編號', onDelete: 'SET NULL' } },
        { name: '訂購日期', dataType: 'DATE', notNull: true },
        { name: '狀態', dataType: 'TEXT', default: '處理中',
          check: {
            kind: 'in',
            expr: { kind: 'column', name: '狀態' },
            list: [lit('處理中'), lit('已出貨'), lit('已完成'), lit('已取消')],
            negated: false
          } },
        { name: '總金額', dataType: 'REAL', default: 0 }
      ],
      constraints: []
    }, ctx);

    executeStatement({
      kind: 'createTable',
      name: '訂單明細',
      ifNotExists: false,
      columns: [
        { name: '訂單編號', dataType: 'INTEGER', notNull: true,
          references: { table: '訂單', column: '訂單編號', onDelete: 'CASCADE' } },
        { name: '產品編號', dataType: 'INTEGER', notNull: true,
          references: { table: '產品', column: '產品編號', onDelete: 'RESTRICT' } },
        { name: '數量', dataType: 'INTEGER', notNull: true,
          check: {
            kind: 'binary', op: '>',
            left: { kind: 'column', name: '數量' }, right: lit(0)
          } },
        { name: '成交單價', dataType: 'REAL', notNull: true }
      ],
      constraints: [
        { type: 'primaryKey', columns: ['訂單編號', '產品編號'] }
      ]
    }, ctx);

    function insertRows(table, columns, rows) {
      return executeStatement({
        kind: 'insert',
        table: table,
        columns: columns,
        rows: rows.map(function (row) { return row.map(lit); })
      }, makeCtx(state, []));
    }

    insertRows('部門', ['部門名稱', '地點', '成立日期'], [
      ['研發部', '台北總部 8 樓', '2015-03-01'],
      ['行銷部', '台北總部 6 樓', '2015-03-01'],
      ['業務部', '台中分公司', '2017-07-15'],
      ['財務部', '台北總部 5 樓', '2015-03-01'],
      ['人資部', '台北總部 5 樓', '2016-01-10'],
      ['客服部', '高雄分公司', '2019-09-01']
    ]);

    insertRows('員工',
      ['姓名', '職稱', '部門編號', '主管編號', '薪資', '到職日期', '電子郵件', '在職'], [
        ['陳大文', '研發經理', 1, null, 145000, '2015-04-01', 'dawen.chen@example.com', 1],
        ['林小芬', '資深工程師', 1, 1, 118000, '2017-06-12', 'xiaofen.lin@example.com', 1],
        ['王志豪', '工程師', 1, 1, 92000, '2020-02-17', 'zhihao.wang@example.com', 1],
        ['張雅婷', '工程師', 1, 1, 88000, '2021-08-02', 'yating.zhang@example.com', 1],
        ['劉建宏', '行銷經理', 2, null, 132000, '2016-05-09', 'jianhong.liu@example.com', 1],
        ['黃淑惠', '行銷專員', 2, 5, 72000, '2019-11-04', 'shuhui.huang@example.com', 1],
        ['吳俊傑', '業務經理', 3, null, 128000, '2017-08-01', 'junjie.wu@example.com', 1],
        ['蔡宜蓁', '業務代表', 3, 7, 68000, '2020-09-14', 'yizhen.cai@example.com', 1],
        ['鄭文彬', '業務代表', 3, 7, 65000, '2022-03-07', 'wenbin.zheng@example.com', 1],
        ['謝美玲', '財務經理', 4, null, 138000, '2015-05-18', 'meiling.xie@example.com', 1],
        ['郭子翔', '會計師', 4, 10, 84000, '2018-10-08', 'zixiang.guo@example.com', 1],
        ['周佳穎', '人資經理', 5, null, 125000, '2016-02-15', 'jiaying.zhou@example.com', 1],
        ['徐承恩', '人資專員', 5, 12, 62000, '2021-05-03', 'chengen.xu@example.com', 1],
        ['楊心怡', '客服主管', 6, null, 96000, '2019-09-16', 'xinyi.yang@example.com', 1],
        ['許家豪', '客服專員', 6, 14, 52000, '2022-07-11', 'jiahao.xu@example.com', 1],
        ['高志明', '工程師', 1, 1, 79000, '2019-04-22', 'zhiming.gao@example.com', 0]
      ]);

    insertRows('產品', ['產品名稱', '類別', '單價', '庫存', '上架'], [
      ['機械鍵盤 K87', '電腦周邊', 3290, 120, 1],
      ['無線滑鼠 M2', '電腦周邊', 1290, 340, 1],
      ['27 吋 4K 螢幕', '顯示器', 12900, 45, 1],
      ['人體工學椅', '辦公家具', 8900, 60, 1],
      ['升降桌 140cm', '辦公家具', 15900, 28, 1],
      ['USB-C 集線器', '電腦周邊', 1890, 210, 1],
      ['降噪耳機 H9', '音訊', 7990, 85, 1],
      ['藍牙喇叭 S3', '音訊', 3490, 150, 1],
      ['筆記型電腦支架', '電腦周邊', 990, 0, 0],
      ['行動電源 20000mAh', '配件', 1190, 500, 1]
    ]);

    insertRows('訂單', ['客戶名稱', '負責員工', '訂購日期', '狀態', '總金額'], [
      ['宏達科技', 8, '2026-11-03', '已完成', 65800],
      ['青山設計', 8, '2026-11-08', '已完成', 25800],
      ['白鷺餐飲集團', 9, '2026-11-12', '已出貨', 42300],
      ['個人客戶-李先生', 8, '2026-11-15', '已完成', 3290],
      ['星辰物流', 9, '2026-11-20', '已完成', 89400],
      ['大安診所', 8, '2026-11-25', '處理中', 17900],
      ['宏達科技', 9, '2026-12-01', '處理中', 51600],
      ['青山設計', 8, '2026-12-03', '已出貨', 12900],
      ['南港軟體園區管委會', 9, '2026-12-05', '處理中', 112300],
      ['個人客戶-王小姐', 8, '2026-12-07', '已取消', 7990],
      ['白鷺餐飲集團', 9, '2026-12-09', '處理中', 23800],
      ['星辰物流', 8, '2026-12-11', '處理中', 34700]
    ]);

    insertRows('訂單明細', ['訂單編號', '產品編號', '數量', '成交單價'], [
      [1, 1, 10, 3290], [1, 2, 10, 1290], [1, 3, 2, 12900],
      [2, 4, 2, 8900], [2, 7, 1, 7990],
      [3, 5, 2, 15900], [3, 1, 3, 3290],
      [4, 1, 1, 3290],
      [5, 3, 4, 12900], [5, 6, 10, 1890], [5, 10, 20, 1190],
      [6, 4, 2, 8900],
      [7, 1, 8, 3290], [7, 7, 2, 7990], [7, 2, 8, 1290],
      [8, 3, 1, 12900],
      [9, 5, 5, 15900], [9, 4, 4, 8900],
      [10, 7, 1, 7990],
      [11, 8, 4, 3490], [11, 10, 10, 1190],
      [12, 1, 6, 3290], [12, 2, 6, 1290], [12, 6, 6, 1890]
    ]);

    executeStatement({
      kind: 'createIndex', name: 'idx_員工_部門', table: '員工',
      columns: [{ name: '部門編號', desc: false }], unique: false
    }, makeCtx(state, []));
    executeStatement({
      kind: 'createIndex', name: 'idx_員工_薪資', table: '員工',
      columns: [{ name: '薪資', desc: true }], unique: false
    }, makeCtx(state, []));
    executeStatement({
      kind: 'createIndex', name: 'idx_訂單_日期', table: '訂單',
      columns: [{ name: '訂購日期', desc: false }], unique: false
    }, makeCtx(state, []));
    executeStatement({
      kind: 'createIndex', name: 'idx_產品_類別', table: '產品',
      columns: [{ name: '類別', desc: false }, { name: '單價', desc: false }],
      unique: false
    }, makeCtx(state, []));

    var stats = db.stats();
    return makeResult([], [], stats.rows,
      '已載入示範資料：部門 6 列、員工 16 列、產品 10 列、訂單 12 列、訂單明細 24 列');
  }

  /* ================================================================
   * 匯出
   * ================================================================ */

  KOS.data.sql = {
    version: VERSION,

    createDB: function (name) {
      return wrapDB(createState(name));
    },

    deserialize: function (jsonOrObject) {
      var data = jsonOrObject;
      if (typeof jsonOrObject === 'string') {
        try {
          data = JSON.parse(jsonOrObject);
        } catch (err) {
          throw sqlError('無法載入資料庫：JSON 格式不正確', 'DESERIALIZE');
        }
      }
      var state = createState(data && data.name);
      deserializeInto(state, data);
      return wrapDB(state);
    },

    query: function (db, sql, params) {
      if (!db || typeof db.query !== 'function') {
        throw sqlError('query 需要有效的資料庫物件（由 createDB 建立）', 'API');
      }
      return db.query(sql, params);
    },

    serialize: function (db) {
      if (!db || typeof db.serialize !== 'function') {
        throw sqlError('serialize 需要有效的資料庫物件', 'API');
      }
      return db.serialize();
    },

    seedDemo: function (db) {
      if (!db || typeof db.seedDemo !== 'function') {
        throw sqlError('seedDemo 需要有效的資料庫物件', 'API');
      }
      return db.seedDemo();
    },

    // 進階/測試用：直接以 AST 執行、檢視內建 fallback 函數
    _executeAst: function (db, statement, params) {
      return db.query(statement, params);
    },
    _fallbackScalar: FALLBACK_SCALAR,
    _fallbackAggregate: FALLBACK_AGGREGATE
  };
})();
