var KOS = globalThis.KOS || (globalThis.KOS = {});
/*
 * WhiskyBoss Sheet — spreadsheet engine (pure logic, no DOM).
 *
 * Formula AST node shapes (parseFormula):
 *   {t:'num', v, raw}            number literal (raw = source text)
 *   {t:'str', v}                 string literal
 *   {t:'bool', v}                TRUE / FALSE literal
 *   {t:'ref', sheet, col, row, colAbs, rowAbs}
 *                                cell reference; sheet is a name or null,
 *                                col/row are 0-based
 *   {t:'range', sheet, c1, r1, c2, r2, c1Abs, r1Abs, c2Abs, r2Abs}
 *                                range as written (corners not normalised)
 *   {t:'call', name, rawName, args:[node...]}
 *                                function call, name upper-cased; a missing
 *                                argument is {t:'empty'}
 *   {t:'un', op:'-'|'+', x}      unary minus / plus
 *   {t:'post', op:'%', x}        percent postfix
 *   {t:'bin', op, l, r}          + - * / ^ & = <> < <= > >=
 *   {t:'name', name, raw}        unknown defined name (evaluates #NAME?)
 *   {t:'err', code}              error literal such as #REF!
 *   {t:'empty'}                  omitted function argument (evaluates 0)
 *
 * Values are number | string | boolean | null (empty) | error object
 * {isError:true, code} | range object {isRange:true, rows, sheet,
 * c1, r1, c2, r2}. Functions are looked up lazily in
 * KOS.sheet.FUNCTIONS at evaluation time, so sheet-functions.js may
 * load before or after this file.
 */
(function () { 'use strict';

  var MAX_COL = 16383;          /* XFD */
  var MAX_ROW = 1048575;        /* row 1048576 */
  var RANGE_CAP = 10000;        /* max cells expanded by precedents() */
  var RANGE_EVAL_CAP = 5000000; /* refuse to materialise absurd ranges */
  var sheetSeq = 1;

  var existingFunctions =
    (KOS.sheet && KOS.sheet.FUNCTIONS) || {};

  /* ---------------- errors and small utilities ---------------- */

  function err(code) {
    return { isError: true, code: code }; }

  function isError(v) {
    return !!(v && typeof v === 'object' && v.isError === true); }

  function isRange(v) {
    return !!(v && typeof v === 'object' && v.isRange === true &&
      Array.isArray(v.rows)); }

  function cloneJSON(v, fallback) {
    if (v === undefined || v === null) return fallback; try {
      return JSON.parse(JSON.stringify(v)); } catch (e) { return fallback; } }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  /* ---------------- column / reference helpers ---------------- */

  function colName(i) {
    if (typeof i !== 'number' || !isFinite(i) || i < 0) return '';
    var n = Math.floor(i) + 1; var s = '';
    while (n > 0) { var rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26); } return s; }

  function colIndex(name) {
    if (typeof name !== 'string' || !/^[A-Za-z]+$/.test(name)) return -1;
    var up = name.toUpperCase(); var n = 0;
    for (var i = 0; i < up.length; i++) {
      n = n * 26 + (up.charCodeAt(i) - 64); } return n - 1; }

  var REF_RE = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]+)$/;

  function parseRef(str) {
    if (typeof str !== 'string') return null;
    var m = REF_RE.exec(str.trim());
    if (!m) return null;
    var col = colIndex(m[2]);
    var row = parseInt(m[4], 10) - 1;
    if (col < 0 || col > MAX_COL || row < 0 || row > MAX_ROW) return null; return {
      col: col, row: row, colAbs: m[1] === '$',
      rowAbs: m[3] === '$' }; }

  function refName(col, row) {
    return colName(col) + (row + 1); }

  /* Accept 'B12', '$B$12' or {col,row}; return canonical 'B12' or null. */
  function normalizeRef(ref) {
    if (ref && typeof ref === 'object' &&
        typeof ref.col === 'number' && typeof ref.row === 'number') {
      if (ref.col < 0 || ref.col > MAX_COL ||
          ref.row < 0 || ref.row > MAX_ROW) return null;
      return refName(Math.floor(ref.col), Math.floor(ref.row)); }
    var p = parseRef(ref);
    return p ? refName(p.col, p.row) : null; }

  function quoteSheetName(name) {
    var plain = /^[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_.\u0080-\uFFFF]*$/;
    if (plain.test(name) && !parseRef(name) &&
        !/^(TRUE|FALSE)$/i.test(name)) { return name;
    } return "'" + String(name).replace(/'/g, "''") + "'"; }

  function sheetPrefix(name) {
    return quoteSheetName(name) + '!'; }

  /* ---------------- cell format defaults ---------------- */

  function defaultFmt() { return {
      bold: false, italic: false,
      underline: false, color: null,
      bg: null, align: null,
      numFmt: 'general', border: null }; }

  function isDefaultFmt(fmt) {
    if (!fmt) return true;
    var d = defaultFmt(); for (var k in d) {
      if (fmt[k] !== undefined && fmt[k] !== d[k]) return false; } return true; }

  /* Only the keys that differ from the default, for serialization. */
  function fmtDiff(fmt) {
    var d = defaultFmt(); var out = {};
    for (var k in fmt) {
      if (fmt[k] !== d[k]) out[k] = cloneJSON(fmt[k], fmt[k]); } return out; }

  /* ---------------- dates (Excel serials, UTC based) ---------------- */

  var EPOCH = Date.UTC(1899, 11, 30); /* 1899-12-30 */

  function dateToSerial(d) {
    if (!(d instanceof Date) || isNaN(d.getTime())) return NaN; var utc = Date.UTC(
      d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(),
      d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(),
      d.getUTCMilliseconds());
    return (utc - EPOCH) / 86400000; }

  function serialToDate(n) {
    return new Date(EPOCH + Math.round(n * 86400000)); }

  /* Parse 'yyyy-mm-dd', 'yyyy/mm/dd' (+ optional time) to a serial. */
  function parseDateString(s) {
    var m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/ .exec(s);
    var hh = 0, mm = 0, ss = 0; if (!m) {
      m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/ .exec(s);
      if (!m) return null;
      hh = +m[4]; mm = +m[5]; ss = +(m[6] || 0);
      if (hh > 23 || mm > 59 || ss > 59) return null; }
    var y = +m[1], mo = +m[2], da = +m[3];
    var dt = new Date(Date.UTC(y, mo - 1, da, hh, mm, ss));
    /* Reject rollovers such as 2024-02-31. */
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 ||
        dt.getUTCDate() !== da) { return null;
    } return dateToSerial(dt); }

  function parseTimeString(s) {
    var m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
    if (!m) return null;
    var hh = +m[1], mm = +m[2], ss = +(m[3] || 0);
    if (hh > 23 || mm > 59 || ss > 59) return null;
    return (hh * 3600 + mm * 60 + ss) / 86400; }

  /* ---------------- number -> text (general format) ---------------- */

  function generalNumberString(v) {
    if (typeof v !== 'number' || isNaN(v)) return '#NUM!';
    if (!isFinite(v)) return v > 0 ? '#NUM!' : '#NUM!';
    if (v === 0) return '0';
    var s = String(parseFloat(v.toPrecision(15)));
    var ePos = s.indexOf('e'); if (ePos >= 0) {
      var mant = s.slice(0, ePos);
      var exp = parseInt(s.slice(ePos + 1), 10);
      s = mant + 'E' + (exp < 0 ? '-' : '+') + pad2(Math.abs(exp)); } return s; }

  /* Strict numeric-looking text: '5', '-3.25', '.5', '1e3', '50%'. */
  var NUMERIC_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?%?$/;

  function isNumericString(s) {
    if (typeof s !== 'string') return false; var t = s.trim();
    if (!NUMERIC_RE.test(t)) return false;
    /* Keep identifiers like 00123 or 01e3 as text. */
    if (/^[+-]?0\d/.test(t)) return false; return true; }

  function numericStringValue(s) { var t = s.trim();
    var pct = false; if (t.charAt(t.length - 1) === '%') {
      pct = true; t = t.slice(0, -1);
    } var n = parseFloat(t);
    return pct ? n / 100 : n; }

  /* ---------------- value coercion helpers ---------------- */

  function toNumber(v) {
    if (isError(v)) return v;
    if (v === null || v === undefined) return 0;
    if (typeof v === 'number') {
      return (isNaN(v) || !isFinite(v)) ? err('#NUM!') : v; }
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (v instanceof Date) {
      var serial = dateToSerial(v);
      return isNaN(serial) ? err('#VALUE!') : serial; }
    if (isRange(v)) return err('#VALUE!');
    if (typeof v === 'string') { var s = v.trim();
      if (s === '') return err('#VALUE!'); var pct = false;
      if (s.charAt(s.length - 1) === '%') { pct = true;
        s = s.slice(0, -1).trim(); }
      var cleaned = s.replace(/^(NT\$|US\$|\$|¥|€|£)\s*/i, '') .replace(/,/g, '');
      if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(cleaned)) {
        var n = parseFloat(cleaned);
        return pct ? n / 100 : n; }
      if (pct) return err('#VALUE!');
      var d = parseDateString(s);
      if (d !== null) return d;
      var t = parseTimeString(s);
      if (t !== null) return t;
      return err('#VALUE!'); }
    return err('#VALUE!'); }

  function toText(v) {
    if (isError(v)) return v.code;
    if (v === null || v === undefined) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    if (typeof v === 'number') return generalNumberString(v);
    if (v instanceof Date) {
      var s = dateToSerial(v);
      return isNaN(s) ? '' : generalNumberString(s); }
    if (isRange(v)) return '#VALUE!'; return String(v); }

  function toBool(v) {
    if (isError(v)) return v;
    if (v === null || v === undefined) return false;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') {
      return isNaN(v) ? err('#VALUE!') : v !== 0; }
    if (isRange(v)) return err('#VALUE!');
    if (typeof v === 'string') {
      var s = v.trim().toUpperCase();
      if (s === 'TRUE') return true;
      if (s === 'FALSE') return false;
      return err('#VALUE!'); }
    return err('#VALUE!'); }

  function flattenValues(args) { var out = [];
    function walk(v) { if (isRange(v)) {
        for (var r = 0; r < v.rows.length; r++) {
          for (var c = 0; c < v.rows[r].length; c++) out.push(v.rows[r][c]); }
      } else if (Array.isArray(v)) {
        for (var i = 0; i < v.length; i++) walk(v[i]); } else { out.push(v); }
    } if (Array.isArray(args)) {
      for (var i = 0; i < args.length; i++) walk(args[i]); } else { walk(args); }
    return out; }

  /* ---------------- comparison and criteria matching ---------------- */

  function typeRank(v) {
    if (typeof v === 'number' || v instanceof Date) return 0;
    if (typeof v === 'string') return 1;
    if (typeof v === 'boolean') return 2; return 3; }

  /*
   * Excel comparison: number < text < boolean, text is case-insensitive,
   * an empty cell adopts the other side's type (0 / '' / FALSE).
   * Returns -1, 0, 1, or an error object.
   */
  function compareValues(a, b) {
    if (isError(a)) return a;
    if (isError(b)) return b;
    if (isRange(a) || isRange(b)) return err('#VALUE!');
    if ((a === null || a === undefined) &&
        (b === null || b === undefined)) return 0;
    if (a === null || a === undefined) {
      a = typeof b === 'string' ? '' :
          typeof b === 'boolean' ? false : 0; }
    if (b === null || b === undefined) {
      b = typeof a === 'string' ? '' :
          typeof a === 'boolean' ? false : 0; }
    if (a instanceof Date) a = dateToSerial(a);
    if (b instanceof Date) b = dateToSerial(b);
    var ra = typeRank(a), rb = typeRank(b);
    if (ra !== rb) return ra < rb ? -1 : 1;
    if (typeof a === 'number') {
      if (isNaN(a) || isNaN(b)) return err('#VALUE!');
      return a < b ? -1 : a > b ? 1 : 0; }
    if (typeof a === 'string') {
      var la = a.toLowerCase(), lb = b.toLowerCase();
      return la < lb ? -1 : la > lb ? 1 : 0; }
    if (typeof a === 'boolean') {
      return a === b ? 0 : a ? 1 : -1; } return 0; }

  function wildcardToRegExp(pattern) { var re = '^';
    for (var i = 0; i < pattern.length; i++) {
      var ch = pattern.charAt(i);
      if (ch === '~' && i + 1 < pattern.length &&
          '*?~'.indexOf(pattern.charAt(i + 1)) >= 0) {
        re += escapeRegExp(pattern.charAt(i + 1)); i++;
      } else if (ch === '*') { re += '.*';
      } else if (ch === '?') { re += '.';
      } else { re += escapeRegExp(ch); } }
    return new RegExp(re + '$', 'i'); }

  function escapeRegExp(ch) {
    return /[.+^${}()|[\]\\*?]/.test(ch) ? '\\' + ch : ch; }

  /*
   * SUMIF / COUNTIF style criteria: a number, boolean, plain text with
   * * ? wildcards, or an operator prefix such as '>=10', '<>x', '=abc'.
   */
  function matchCriteria(value, criteria) {
    if (isError(criteria)) {
      return isError(value) && value.code === criteria.code; }
    if (isRange(criteria)) {
      criteria = (criteria.rows[0] && criteria.rows[0][0] !== undefined)
        ? criteria.rows[0][0] : null; }
    if (criteria === null || criteria === undefined) {
      return value === null || value === undefined || value === ''; }
    if (criteria instanceof Date) criteria = dateToSerial(criteria);
    if (typeof criteria === 'number' || typeof criteria === 'boolean') {
      if (isError(value)) return false;
      return compareValues(value, criteria) === 0; }
    if (typeof criteria !== 'string') return false;

    var op = '='; var operand = criteria;
    var m = /^(>=|<=|<>|>|<|=)([\s\S]*)$/.exec(criteria); if (m) {
      op = m[1]; operand = m[2]; }

    if (isError(value)) {
      return op === '=' && operand === value.code; }

    /* '' / '=' match blanks, '<>' matches non-blanks. */
    if (operand === '') {
      var blank = value === null || value === undefined || value === '';
      if (op === '=') return blank;
      if (op === '<>') return !blank;
      var cmpBlank = compareValues(value, '');
      return applyComparison(cmpBlank, op); }

    /* Typed operand: number, boolean, or date for range comparisons. */
    var typed = null; var hasTyped = false;
    var trimmed = operand.trim();
    if (isNumericString(trimmed)) {
      typed = numericStringValue(trimmed); hasTyped = true;
    } else if (/^TRUE$/i.test(trimmed)) { typed = true;
      hasTyped = true; } else if (/^FALSE$/i.test(trimmed)) {
      typed = false; hasTyped = true;
    } else if (op !== '=' && op !== '<>' || typeof value === 'number') {
      var ds = parseDateString(trimmed); if (ds !== null) {
        typed = ds; hasTyped = true; } }

    if (!hasTyped && (op === '=' || op === '<>')) {
      /* Text equality with wildcards; only text cells can match. */
      var text = (value === null || value === undefined)
        ? '' : (typeof value === 'string' ? value : null);
      if (text === null) return op === '<>';
      var matched = wildcardToRegExp(operand).test(text);
      return op === '=' ? matched : !matched; }

    var cmp = compareValues(value, hasTyped ? typed : operand);
    if (isError(cmp)) return false;
    return applyComparison(cmp, op); }

  function applyComparison(cmp, op) {
    if (isError(cmp)) return false; switch (op) {
      case '=': return cmp === 0;
      case '<>': return cmp !== 0;
      case '<': return cmp < 0;
      case '<=': return cmp <= 0;
      case '>': return cmp > 0;
      case '>=': return cmp >= 0; } return false; }

  /* ---------------- formula lexer ---------------- */

  var ERROR_LITERALS = [
    '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!',
    '#NULL!', '#CIRC!', '#N/A' ];

  function parseError(message, pos) {
    var e = new Error(message); e.pos = pos; return e; }

  function isIdentStart(ch) {
    return /[A-Za-z_$]/.test(ch) || ch.charCodeAt(0) >= 128; }

  function isIdentChar(ch) {
    return /[A-Za-z0-9_.$]/.test(ch) || ch.charCodeAt(0) >= 128; }

  function lex(src) { var tokens = [];
    var i = 0; var len = src.length;
    while (i < len) { var ch = src.charAt(i);
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { i++; continue; }
      var start = i; if (ch === '"') { i++; var str = '';
        var closed = false; while (i < len) {
          if (src.charAt(i) === '"') {
            if (src.charAt(i + 1) === '"') { str += '"'; i += 2; } else {
              closed = true; i++; break; }
          } else { str += src.charAt(i); i++; }
        } if (!closed) throw parseError('字串未結束', start);
        tokens.push({ type: 'str', value: str, pos: start }); continue; } if (ch === "'") {
        i++; var name = ''; var nameClosed = false; while (i < len) {
          if (src.charAt(i) === "'") {
            if (src.charAt(i + 1) === "'") { name += "'"; i += 2; } else {
              nameClosed = true; i++; break; }
          } else { name += src.charAt(i); i++; }
        } if (!nameClosed) throw parseError('工作表名稱未結束', start);
        tokens.push({ type: 'quoted', value: name, pos: start }); continue;
      } if (ch === '#') { var upper = src.slice(i, i + 8).toUpperCase(); var found = null;
        for (var e = 0; e < ERROR_LITERALS.length; e++) {
          if (upper.indexOf(ERROR_LITERALS[e]) === 0) {
            found = ERROR_LITERALS[e]; break; } }
        if (!found) throw parseError('無法辨識的錯誤值', start);
        tokens.push({ type: 'err', value: found, pos: start }); i += found.length;
        continue; } if (/[0-9]/.test(ch) ||
          (ch === '.' && /[0-9]/.test(src.charAt(i + 1)))) {
        var numRe = /(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/y;
        numRe.lastIndex = i;
        var nm = numRe.exec(src); tokens.push({
          type: 'num', value: parseFloat(nm[0]),
          raw: nm[0], pos: start
        }); i += nm[0].length; continue; }
      if (isIdentStart(ch)) { i++;
        while (i < len && isIdentChar(src.charAt(i))) i++; tokens.push({
          type: 'ident', value: src.slice(start, i), pos: start });
        continue; } var two = src.slice(i, i + 2);
      if (two === '<=' || two === '>=' || two === '<>') {
        tokens.push({ type: 'op', value: two, pos: start }); i += 2; continue; }
      if ('+-*/^&%(),:!<>='.indexOf(ch) >= 0) {
        tokens.push({ type: 'op', value: ch, pos: start }); i++; continue; }
      throw parseError('無法辨識的字元：' + ch, start); }
    tokens.push({ type: 'eof', value: '', pos: len }); return tokens; }

  /* ---------------- formula parser ---------------- */
  /*
   * Excel precedence, loosest first:
   *   comparisons  <  &  <  + -  <  * /  <  ^  <  unary -  <  % postfix
   * Unary minus binds tighter than ^, so -2^2 is (-2)^2 = 4, and ^
   * itself is left-associative: 2^3^2 is (2^3)^2 = 64.
   */

  function parseFormula(str) {
    if (typeof str !== 'string') {
      throw parseError('公式必須是字串', 0); }
    var src = str.charAt(0) === '=' ? str.slice(1) : str;
    if (src.trim() === '') throw parseError('公式是空的', 0);
    var parser = { tokens: lex(src), i: 0, src: src };
    var ast = parseComparison(parser);
    var tail = parser.tokens[parser.i];
    if (tail.type !== 'eof') {
      throw parseError('公式結尾有多餘內容', tail.pos); } return ast; }

  function peek(p) { return p.tokens[p.i]; }

  function peekOp(p, op) {
    var t = p.tokens[p.i];
    return t.type === 'op' && t.value === op; }

  function takeOp(p, op) {
    if (peekOp(p, op)) { p.i++; return true; } return false; }

  function expectOp(p, op) {
    if (!takeOp(p, op)) {
      throw parseError('預期「' + op + '」', peek(p).pos); } }

  function parseComparison(p) {
    var left = parseConcat(p); for (;;) {
      var t = peek(p); if (t.type === 'op' &&
          ['=', '<>', '<', '<=', '>', '>='].indexOf(t.value) >= 0) { p.i++;
        var right = parseConcat(p);
        left = { t: 'bin', op: t.value, l: left, r: right }; } else { return left; } } }

  function parseConcat(p) {
    var left = parseAddSub(p);
    while (takeOp(p, '&')) {
      left = { t: 'bin', op: '&', l: left, r: parseAddSub(p) }; } return left; }

  function parseAddSub(p) {
    var left = parseMulDiv(p); for (;;) {
      if (takeOp(p, '+')) {
        left = { t: 'bin', op: '+', l: left, r: parseMulDiv(p) };
      } else if (takeOp(p, '-')) {
        left = { t: 'bin', op: '-', l: left, r: parseMulDiv(p) }; } else { return left; }
    } }

  function parseMulDiv(p) {
    var left = parsePower(p); for (;;) {
      if (takeOp(p, '*')) {
        left = { t: 'bin', op: '*', l: left, r: parsePower(p) };
      } else if (takeOp(p, '/')) {
        left = { t: 'bin', op: '/', l: left, r: parsePower(p) }; } else { return left; } } }

  function parsePower(p) {
    var left = parseUnary(p);
    while (takeOp(p, '^')) {
      left = { t: 'bin', op: '^', l: left, r: parseUnary(p) }; } return left; }

  function parseUnary(p) {
    if (takeOp(p, '-')) return { t: 'un', op: '-', x: parseUnary(p) };
    if (takeOp(p, '+')) return { t: 'un', op: '+', x: parseUnary(p) };
    return parsePostfix(p); }

  function parsePostfix(p) {
    var node = parsePrimary(p);
    while (takeOp(p, '%')) {
      node = { t: 'post', op: '%', x: node }; } return node; }

  function refNode(sheet, parsed) { return {
      t: 'ref', sheet: sheet,
      col: parsed.col, row: parsed.row,
      colAbs: parsed.colAbs,
      rowAbs: parsed.rowAbs }; }

  function rangeNode(sheet, a, b) { return {
      t: 'range', sheet: sheet,
      c1: a.col, r1: a.row, c1Abs: a.colAbs, r1Abs: a.rowAbs,
      c2: b.col, r2: b.row, c2Abs: b.colAbs, r2Abs: b.rowAbs }; }

  /*
   * After a sheet prefix ('Sheet2!' or "'My Sheet'!") the next token
   * must be a cell reference, optionally the start of a range whose
   * far corner may repeat the sheet prefix.
   */
  function parseSheetRef(p, sheetName) { var t = peek(p);
    if (t.type === 'err') { p.i++;
      return { t: 'err', code: t.value }; }
    if (t.type !== 'ident' || !parseRef(t.value)) {
      throw parseError('工作表名稱後面必須是儲存格參照', t.pos); }
    p.i++; var first = parseRef(t.value);
    if (!takeOp(p, ':')) return refNode(sheetName, first);
    var second = parseRangeCorner(p);
    if (second.sheet !== null &&
        second.sheet.toLowerCase() !== sheetName.toLowerCase()) {
      /* 3-D references across sheets are not supported. */
      return { t: 'err', code: '#REF!' }; }
    return rangeNode(sheetName, first, second.parsed); }

  function parseRangeCorner(p) { var t = peek(p);
    if (t.type === 'quoted' || t.type === 'ident') {
      var after = p.tokens[p.i + 1];
      if (after && after.type === 'op' && after.value === '!') {
        var sheetName = t.value; p.i += 2;
        var refTok = peek(p);
        if (refTok.type !== 'ident' || !parseRef(refTok.value)) {
          throw parseError('範圍結尾必須是儲存格參照', refTok.pos); }
        p.i++; return { sheet: sheetName, parsed: parseRef(refTok.value) }; } }
    if (t.type !== 'ident' || !parseRef(t.value)) {
      throw parseError('範圍結尾必須是儲存格參照', t.pos); }
    p.i++; return { sheet: null, parsed: parseRef(t.value) }; }

  function parseCall(p, nameTok) { expectOp(p, '(');
    var args = []; if (!peekOp(p, ')')) {
      for (;;) { if (peekOp(p, ',') || peekOp(p, ')')) {
          args.push({ t: 'empty' }); } else {
          args.push(parseComparison(p)); }
        if (!takeOp(p, ',')) break; } } expectOp(p, ')');
    return { t: 'call', name: nameTok.value.toUpperCase(),
      rawName: nameTok.value, args: args }; }

  function parsePrimary(p) { var t = peek(p);
    if (t.type === 'num') { p.i++;
      return { t: 'num', v: t.value, raw: t.raw }; }
    if (t.type === 'str') { p.i++;
      return { t: 'str', v: t.value }; }
    if (t.type === 'err') { p.i++;
      return { t: 'err', code: t.value }; }
    if (peekOp(p, '(')) { p.i++;
      var inner = parseComparison(p); expectOp(p, ')'); return inner; }
    if (t.type === 'quoted') { p.i++;
      expectOp(p, '!'); return parseSheetRef(p, t.value);
    } if (t.type === 'ident') {
      var after = p.tokens[p.i + 1];
      if (after && after.type === 'op' && after.value === '(') { p.i++;
        return parseCall(p, t); }
      if (after && after.type === 'op' && after.value === '!') { p.i += 2;
        return parseSheetRef(p, t.value); }
      p.i++; var upper = t.value.toUpperCase();
      if (upper === 'TRUE') return { t: 'bool', v: true };
      if (upper === 'FALSE') return { t: 'bool', v: false };
      var parsed = parseRef(t.value); if (parsed) {
        if (takeOp(p, ':')) {
          var corner = parseRangeCorner(p);
          if (corner.sheet !== null) {
            return rangeNode(corner.sheet, parsed, corner.parsed); }
          return rangeNode(null, parsed, corner.parsed); }
        return refNode(null, parsed); }
      if (/^\$?[A-Za-z]{1,3}\$?[0-9]+$/.test(t.value)) {
        /* Looks like a reference but is out of bounds, e.g. A0. */
        return { t: 'err', code: '#REF!' }; }
      return { t: 'name', name: upper, raw: t.value }; }
    throw parseError('公式中有無法辨識的內容', t.pos); }

  /* ---------------- AST utilities ---------------- */

  function walkAst(node, fn) { if (!node) return;
    fn(node); if (node.t === 'bin') {
      walkAst(node.l, fn);
      walkAst(node.r, fn);
    } else if (node.t === 'un' || node.t === 'post') {
      walkAst(node.x, fn);
    } else if (node.t === 'call') {
      for (var i = 0; i < node.args.length; i++) walkAst(node.args[i], fn); } }

  function collectCallNames(ast) { var names = [];
    walkAst(ast, function (node) {
      if (node.t === 'call' && names.indexOf(node.name) < 0) {
        names.push(node.name); } }); return names; }

  /*
   * Direct precedents of a formula as descriptors:
   *   {sheetName, ref, col, row}            single cell
   *   {sheetName, range:{c1,r1,c2,r2}}      normalised range
   * sheetName is null for same-sheet references.
   */
  function collectPrecedents(ast) { var out = [];
    var seen = {}; walkAst(ast, function (node) {
      if (node.t === 'ref') {
        var key = 'r|' + (node.sheet || '') + '|' + node.col + '|' + node.row;
        if (seen[key]) return; seen[key] = true;
        out.push({ sheetName: node.sheet,
          ref: refName(node.col, node.row), col: node.col, row: node.row });
      } else if (node.t === 'range') {
        var c1 = Math.min(node.c1, node.c2);
        var c2 = Math.max(node.c1, node.c2);
        var r1 = Math.min(node.r1, node.r2);
        var r2 = Math.max(node.r1, node.r2);
        var rkey = 'g|' + (node.sheet || '') + '|' +
          c1 + '|' + r1 + '|' + c2 + '|' + r2;
        if (seen[rkey]) return; seen[rkey] = true;
        out.push({ sheetName: node.sheet,
          range: { c1: c1, r1: r1, c2: c2, r2: r2 } }); } }); return out; }

  /* ---------------- formula printing / adjustment ---------------- */

  function nodePrecedence(node) {
    if (node.t === 'bin') {
      if (['=', '<>', '<', '<=', '>', '>='].indexOf(node.op) >= 0) return 1;
      if (node.op === '&') return 2;
      if (node.op === '+' || node.op === '-') return 3;
      if (node.op === '*' || node.op === '/') return 4;
      if (node.op === '^') return 5; }
    if (node.t === 'un') return 6;
    if (node.t === 'post') return 7; return 8; }

  function formatRefNode(node) {
    var s = node.sheet ? sheetPrefix(node.sheet) : '';
    s += (node.colAbs ? '$' : '') + colName(node.col);
    s += (node.rowAbs ? '$' : '') + (node.row + 1); return s; }

  function formatRangeNode(node) {
    var s = node.sheet ? sheetPrefix(node.sheet) : '';
    s += (node.c1Abs ? '$' : '') + colName(node.c1);
    s += (node.r1Abs ? '$' : '') + (node.r1 + 1); s += ':';
    s += (node.c2Abs ? '$' : '') + colName(node.c2);
    s += (node.r2Abs ? '$' : '') + (node.r2 + 1); return s; }

  /*
   * Print an AST back to formula text. transform(node) may return a
   * replacement string for ref/range nodes, or null for the default.
   */
  function printNode(node, parentPrec, transform) { var s;
    var prec = nodePrecedence(node); switch (node.t) {
      case 'num': s = node.raw !== undefined ? node.raw : String(node.v); break; case 'str':
        s = '"' + node.v.replace(/"/g, '""') + '"'; break;
      case 'bool': s = node.v ? 'TRUE' : 'FALSE'; break; case 'err':
        s = node.code; break;
      case 'empty': s = ''; break; case 'name':
        s = node.raw || node.name; break;
      case 'ref': s = (transform && transform(node)) || formatRefNode(node);
        break; case 'range':
        s = (transform && transform(node)) || formatRangeNode(node); break;
      case 'call': var parts = [];
        for (var i = 0; i < node.args.length; i++) {
          parts.push(printNode(node.args[i], 0, transform)); }
        s = (node.rawName || node.name) + '(' + parts.join(',') + ')'; break;
      case 'un': s = node.op + printNode(node.x, 6, transform); break; case 'post':
        s = printNode(node.x, 7, transform) + '%'; break;
      case 'bin': s = printNode(node.l, prec, transform) + node.op +
            printNode(node.r, prec + 1, transform); break; default: s = '';
    } if (prec < parentPrec) return '(' + s + ')'; return s; }

  function shiftedRef(node, dCol, dRow) {
    var col = node.col + (node.colAbs ? 0 : dCol);
    var row = node.row + (node.rowAbs ? 0 : dRow);
    if (col < 0 || col > MAX_COL || row < 0 || row > MAX_ROW) { return '#REF!';
    } return formatRefNode({
      sheet: node.sheet, col: col, row: row,
      colAbs: node.colAbs, rowAbs: node.rowAbs }); }

  function shiftedRange(node, dCol, dRow) {
    var c1 = node.c1 + (node.c1Abs ? 0 : dCol);
    var r1 = node.r1 + (node.r1Abs ? 0 : dRow);
    var c2 = node.c2 + (node.c2Abs ? 0 : dCol);
    var r2 = node.r2 + (node.r2Abs ? 0 : dRow);
    if (c1 < 0 || c1 > MAX_COL || c2 < 0 || c2 > MAX_COL ||
        r1 < 0 || r1 > MAX_ROW || r2 < 0 || r2 > MAX_ROW) { return '#REF!';
    } return formatRangeNode({
      sheet: node.sheet, c1: c1, r1: r1, c1Abs: node.c1Abs, r1Abs: node.r1Abs,
      c2: c2, r2: r2, c2Abs: node.c2Abs, r2Abs: node.r2Abs }); }

  /*
   * Shift the relative references in a formula (fill / copy-paste).
   * Absolute $ parts, string literals and function names are untouched.
   * References shifted off the sheet become #REF!.
   */
  function adjustFormula(formula, dCol, dRow) {
    if (typeof formula !== 'string' || formula.charAt(0) !== '=') { return formula;
    } var ast; try { ast = parseFormula(formula.slice(1));
    } catch (e) { return formula;
    } var body = printNode(ast, 0, function (node) {
      if (node.t === 'ref') return shiftedRef(node, dCol, dRow);
      if (node.t === 'range') return shiftedRange(node, dCol, dRow); return null;
    }); return '=' + body; }

  /* Rewrite references to oldName so they point at newName. */
  function rewriteSheetRefs(formula, oldName, newName) {
    if (typeof formula !== 'string' || formula.charAt(0) !== '=') { return formula;
    } var ast; try { ast = parseFormula(formula.slice(1));
    } catch (e) { return formula;
    } var changed = false;
    var body = printNode(ast, 0, function (node) {
      if ((node.t === 'ref' || node.t === 'range') && node.sheet &&
          node.sheet.toLowerCase() === oldName.toLowerCase()) { changed = true;
        var copy = {}; for (var k in node) copy[k] = node[k];
        copy.sheet = newName;
        return node.t === 'ref' ? formatRefNode(copy)
                                : formatRangeNode(copy); } return null; });
    return changed ? '=' + body : formula; }

  /* ---------------- evaluator ---------------- */

  function resolveSheetByName(fromSheet, name) {
    if (!name) return fromSheet;
    if (fromSheet && fromSheet.wb) return fromSheet.wb.getSheet(name); if (fromSheet &&
        fromSheet.name.toLowerCase() === String(name).toLowerCase()) { return fromSheet;
    } return null; }

  function cellValue(sheet, ref) {
    var cell = sheet.cells.get(ref);
    if (!cell) return null;
    if (cell.error) return err(cell.error);
    return cell.value === undefined ? null : cell.value; }

  function evalRange(node, ctx) {
    var sheet = resolveSheetByName(ctx.sheet, node.sheet);
    if (!sheet) return err('#REF!');
    var c1 = Math.min(node.c1, node.c2);
    var c2 = Math.max(node.c1, node.c2);
    var r1 = Math.min(node.r1, node.r2);
    var r2 = Math.max(node.r1, node.r2);
    if ((c2 - c1 + 1) * (r2 - r1 + 1) > RANGE_EVAL_CAP) {
      return err('#VALUE!'); }
    var rows = []; for (var r = r1; r <= r2; r++) {
      var row = []; for (var c = c1; c <= c2; c++) {
        row.push(cellValue(sheet, refName(c, r))); } rows.push(row); }
    return { isRange: true, rows: rows, sheet: sheet.name,
      c1: c1, r1: r1, c2: c2, r2: r2 }; }

  function evalBinary(node, ctx) {
    var left = evalNode(node.l, ctx);
    if (isError(left)) return left;
    var right = evalNode(node.r, ctx);
    if (isError(right)) return right; var op = node.op;
    if (op === '&') { if (isRange(left) || isRange(right)) return err('#VALUE!');
      return toText(left) + toText(right); }
    if (['=', '<>', '<', '<=', '>', '>='].indexOf(op) >= 0) {
      var cmp = compareValues(left, right);
      if (isError(cmp)) return cmp;
      return applyComparison(cmp, op); }
    var a = toNumber(left);
    if (isError(a)) return a;
    var b = toNumber(right);
    if (isError(b)) return b; var result;
    switch (op) { case '+': result = a + b; break;
      case '-': result = a - b; break;
      case '*': result = a * b; break; case '/':
        if (b === 0) return err('#DIV/0!'); result = a / b; break; case '^':
        if (a === 0 && b < 0) return err('#DIV/0!');
        if (a < 0 && Math.floor(b) !== b) return err('#NUM!');
        result = Math.pow(a, b); break;
      default: return err('#VALUE!');
    } if (typeof result !== 'number' || isNaN(result) || !isFinite(result)) {
      return err('#NUM!'); } return result; }

  function normalizeFnResult(result) {
    if (result === undefined) return 0;
    if (result instanceof Date) {
      var serial = dateToSerial(result);
      return isNaN(serial) ? err('#VALUE!') : serial; }
    if (Array.isArray(result)) {
      if (result.length === 0) return err('#VALUE!');
      /* Array results (TRANSPOSE/UNIQUE/SORT style) stay range-like so
         enclosing functions can consume them; the cell boundary and
         scalar operators reject ranges with #VALUE!. */
      return { isRange: true,
        rows: result.map(function (r) {
          return Array.isArray(r) ? r : [r]; }),
        sheet: null, c1: 0, r1: 0,
        c2: 0, r2: result.length - 1 }; }
    if (isRange(result)) return result;
    if (typeof result === 'number' &&
        (isNaN(result) || !isFinite(result))) {
      return err('#NUM!'); }
    if (result !== null && typeof result === 'object' && !isError(result)) {
      return err('#VALUE!'); } return result; }

  function evalCall(node, ctx) {
    var name = node.name.replace(/^_XLFN\./, '');
    var registry = (KOS.sheet && KOS.sheet.FUNCTIONS) || {};
    var def = registry[name]; if (!def) {
      if (name === 'TRUE' && node.args.length === 0) return true;
      if (name === 'FALSE' && node.args.length === 0) return false;
      if (name === 'NA' && node.args.length === 0) return err('#N/A');
      return err('#NAME?'); }
    var fn = typeof def === 'function' ? def : def.fn;
    if (typeof fn !== 'function') return err('#NAME?');
    var min = (def && typeof def.min === 'number') ? def.min : 0;
    var max = (def && typeof def.max === 'number') ? def.max : Infinity;
    if (node.args.length < min || node.args.length > max) {
      return err('#VALUE!'); }
    var fnCtx = { sheet: ctx.sheet,
      wb: ctx.wb || (ctx.sheet ? ctx.sheet.wb : null), ref: ctx.ref,
      row: ctx.row, col: ctx.col,
      helpers: KOS.sheet }; var result; try {
      if (def && def.lazy) {
        var thunks = node.args.map(function (arg) {
          return function () { return evalNode(arg, ctx); }; });
        result = fn(thunks, fnCtx); } else {
        var values = node.args.map(function (arg) {
          return evalNode(arg, ctx); });
        result = fn(values, fnCtx); }
    } catch (e) { return isError(e) ? e : err('#VALUE!');
    } return normalizeFnResult(result); }

  function evalNode(node, ctx) { switch (node.t) {
      case 'num': return node.v;
      case 'str': return node.v;
      case 'bool': return node.v;
      case 'empty': return 0;
      case 'err': return err(node.code);
      case 'name': return err('#NAME?'); case 'ref': {
        var sheet = resolveSheetByName(ctx.sheet, node.sheet);
        if (!sheet) return err('#REF!');
        return cellValue(sheet, refName(node.col, node.row)); }
      case 'range': return evalRange(node, ctx);
      case 'un': { var v = evalNode(node.x, ctx);
        if (isError(v)) return v;
        var n = toNumber(v);
        if (isError(n)) return n;
        return node.op === '-' ? -n : n; }
      case 'post': { var pv = evalNode(node.x, ctx);
        if (isError(pv)) return pv;
        var pn = toNumber(pv);
        if (isError(pn)) return pn; return pn / 100; } case 'bin':
        return evalBinary(node, ctx); case 'call':
        return evalCall(node, ctx); }
    return err('#VALUE!'); }

  /* ---------------- dependency graph ---------------- */

  function removeEdges(sheet, ref) {
    var old = sheet._deps.get(ref); if (!old) return;
    old.forEach(function (desc) {
      var target = desc.sheetObj;
      if (!target) return; if (desc.range) {
        target._rangeDependents = target._rangeDependents.filter(
          function (rd) { return !(rd.sheet === sheet && rd.ref === ref); }); } else {
        var set = target._dependents.get(desc.ref); if (set) {
          set.forEach(function (dep) {
            if (dep.sheet === sheet && dep.ref === ref) set.delete(dep); });
          if (set.size === 0) target._dependents.delete(desc.ref); } } });
    sheet._deps.delete(ref); }

  function updateEdges(sheet, ref, ast) {
    removeEdges(sheet, ref); if (!ast) return;
    var descriptors = collectPrecedents(ast);
    descriptors.forEach(function (desc) {
      desc.sheetObj = resolveSheetByName(sheet, desc.sheetName);
      var target = desc.sheetObj;
      if (!target) return; if (desc.range) {
        target._rangeDependents.push({
          c1: desc.range.c1, r1: desc.range.r1,
          c2: desc.range.c2, r2: desc.range.r2,
          sheet: sheet, ref: ref });
      } else { var set = target._dependents.get(desc.ref);
        if (!set) { set = new Set();
          target._dependents.set(desc.ref, set); }
        set.add({ sheet: sheet, ref: ref }); }
    }); sheet._deps.set(ref, descriptors); }

  function rebuildGraph(sheets) {
    sheets.forEach(function (sheet) {
      sheet._deps = new Map();
      sheet._dependents = new Map();
      sheet._rangeDependents = []; });
    sheets.forEach(function (sheet) {
      sheet.cells.forEach(function (cell, ref) {
        if (cell._kind === 'f' && cell._ast) {
          updateEdges(sheet, ref, cell._ast); } }); }); }

  function workbookSheets(sheet) {
    return sheet.wb ? sheet.wb.sheets : [sheet]; }

  function volatileSeeds(sheets) {
    var registry = (KOS.sheet && KOS.sheet.FUNCTIONS) || {}; var seeds = [];
    sheets.forEach(function (sheet) {
      sheet.cells.forEach(function (cell, ref) {
        if (cell._kind !== 'f' || !cell._callNames) return;
        for (var i = 0; i < cell._callNames.length; i++) {
          var def = registry[cell._callNames[i].replace(/^_XLFN\./, '')];
          if (def && def.volatile) {
            seeds.push({ sheet: sheet, ref: ref }); return; } }
      }); }); return seeds; }

  /* Seeds plus everything that transitively depends on them. */
  function collectDirty(seeds) {
    var seen = new Map();
    var queue = seeds.slice(); var head = 0;
    while (head < queue.length) {
      var item = queue[head++];
      var key = item.sheet._id + '|' + item.ref;
      if (seen.has(key)) continue;
      seen.set(key, item);
      var direct = item.sheet._dependents.get(item.ref); if (direct) {
        direct.forEach(function (dep) { queue.push(dep); }); }
      if (item.sheet._rangeDependents.length) {
        var pos = parseRef(item.ref); if (pos) {
          item.sheet._rangeDependents.forEach(function (rd) {
            if (pos.col >= rd.c1 && pos.col <= rd.c2 &&
                pos.row >= rd.r1 && pos.row <= rd.r2) {
              queue.push({ sheet: rd.sheet, ref: rd.ref }); } }); }
      } } return Array.from(seen.values()); }

  function assignResult(sheet, cell, value, errorCode) {
    if (cell.error === '#CIRC!' && errorCode !== '#CIRC!') { sheet._circCount--;
    } else if (cell.error !== '#CIRC!' && errorCode === '#CIRC!') { sheet._circCount++;
    } cell.value = value;
    cell.error = errorCode; }

  function precedentHasCirc(sheet, ref) {
    var descriptors = sheet._deps.get(ref) || [];
    for (var i = 0; i < descriptors.length; i++) {
      var desc = descriptors[i];
      var target = desc.sheetObj;
      if (!target) continue; if (!desc.range) {
        var cell = target.cells.get(desc.ref);
        if (cell && cell.error === '#CIRC!') return true;
      } else if (target._circCount > 0) { var found = false;
        target.cells.forEach(function (cell, cellRef) {
          if (found || cell.error !== '#CIRC!') return;
          var pos = parseRef(cellRef);
          if (pos && pos.col >= desc.range.c1 && pos.col <= desc.range.c2 &&
              pos.row >= desc.range.r1 && pos.row <= desc.range.r2) { found = true; } });
        if (found) return true; } } return false; }

  function computeCell(sheet, ref, cell) {
    if (cell._parseError) {
      assignResult(sheet, cell, err('#VALUE!'), '#VALUE!'); return; }
    /* Dependents of a circular cell are circular too, even through
       lazy functions such as IFERROR that would swallow the error. */
    if (precedentHasCirc(sheet, ref)) {
      assignResult(sheet, cell, err('#CIRC!'), '#CIRC!'); return;
    } var pos = parseRef(ref);
    var ctx = { sheet: sheet,
      wb: sheet.wb, ref: ref,
      row: pos ? pos.row : 0,
      col: pos ? pos.col : 0 };
    var result = evalNode(cell._ast, ctx);
    if (isRange(result)) result = err('#VALUE!');
    if (result === null || result === undefined) result = 0;
    if (isError(result)) {
      assignResult(sheet, cell, result, result.code);
    } else if (typeof result === 'number' &&
               (isNaN(result) || !isFinite(result))) {
      assignResult(sheet, cell, err('#NUM!'), '#NUM!'); } else {
      assignResult(sheet, cell, result, null); } }

  /*
   * Recompute the given formula cells in topological order. Cells left
   * over by Kahn's algorithm are in a cycle or downstream of one and
   * receive #CIRC!.
   */
  function recalcCells(items) { var nodes = [];
    var nodeByKey = new Map();
    items.forEach(function (item) {
      var cell = item.sheet.cells.get(item.ref);
      if (!cell || cell._kind !== 'f') return;
      var key = item.sheet._id + '|' + item.ref;
      if (nodeByKey.has(key)) return;
      var node = { sheet: item.sheet, ref: item.ref, cell: cell, key: key };
      nodeByKey.set(key, node); nodes.push(node);
    }); if (nodes.length === 0) return;

    var nodesBySheet = new Map();
    nodes.forEach(function (node) {
      var list = nodesBySheet.get(node.sheet); if (!list) {
        list = []; nodesBySheet.set(node.sheet, list); } list.push(node); });

    var indegree = new Map();
    var outgoing = new Map();
    nodes.forEach(function (node) {
      indegree.set(node.key, 0);
      outgoing.set(node.key, []); });

    nodes.forEach(function (node) {
      var precedentKeys = new Set();
      var descriptors = node.sheet._deps.get(node.ref) || [];
      descriptors.forEach(function (desc) {
        var target = desc.sheetObj;
        if (!target) return; if (!desc.range) {
          var key = target._id + '|' + desc.ref;
          if (nodeByKey.has(key)) precedentKeys.add(key); return;
        } var range = desc.range;
        var area = (range.c2 - range.c1 + 1) * (range.r2 - range.r1 + 1);
        var sheetNodes = nodesBySheet.get(target) || [];
        if (area < sheetNodes.length) {
          for (var r = range.r1; r <= range.r2; r++) {
            for (var c = range.c1; c <= range.c2; c++) {
              var k = target._id + '|' + refName(c, r);
              if (nodeByKey.has(k)) precedentKeys.add(k); } } } else {
          sheetNodes.forEach(function (other) {
            var pos = parseRef(other.ref);
            if (pos && pos.col >= range.c1 && pos.col <= range.c2 &&
                pos.row >= range.r1 && pos.row <= range.r2) {
              precedentKeys.add(other.key); } }); }
      }); indegree.set(node.key, precedentKeys.size);
      precedentKeys.forEach(function (key) {
        outgoing.get(key).push(node.key); }); });

    var queue = nodes.filter(function (node) {
      return indegree.get(node.key) === 0; });
    var head = 0; var done = new Set();
    while (head < queue.length) {
      var node = queue[head++];
      computeCell(node.sheet, node.ref, node.cell); done.add(node.key);
      outgoing.get(node.key).forEach(function (key) {
        var left = indegree.get(key) - 1;
        indegree.set(key, left);
        if (left === 0) queue.push(nodeByKey.get(key)); });
    } nodes.forEach(function (node) {
      if (!done.has(node.key)) {
        assignResult(node.sheet, node.cell, err('#CIRC!'), '#CIRC!'); } }); }

  function allFormulaCells(sheets) { var items = [];
    sheets.forEach(function (sheet) {
      sheet.cells.forEach(function (cell, ref) {
        if (cell._kind === 'f') items.push({ sheet: sheet, ref: ref }); });
    }); return items; }

  function recalcAfterChange(sheet, ref) {
    var seeds = [{ sheet: sheet, ref: ref }]
      .concat(volatileSeeds(workbookSheets(sheet)));
    recalcCells(collectDirty(seeds)); }

  /* ---------------- sheet ---------------- */

  function setCellInternal(sheet, ref, rawInput) {
    var existing = sheet.cells.get(ref) || null;
    var fmt = existing ? existing.fmt : defaultFmt();

    if (rawInput === null || rawInput === undefined || rawInput === '') {
      if (existing && existing.error === '#CIRC!') sheet._circCount--;
      if (isDefaultFmt(fmt)) {
        sheet.cells.delete(ref); return null;
      } var blank = existing || {};
      blank.raw = ''; blank.value = null;
      blank.error = null; blank.fmt = fmt;
      blank._kind = 'empty'; blank._ast = null;
      blank._parseError = null;
      blank._callNames = [];
      sheet.cells.set(ref, blank); return blank; }

    var cell = existing || {};
    if (existing && existing.error === '#CIRC!') sheet._circCount--; cell.fmt = fmt;
    cell.error = null; cell._ast = null;
    cell._parseError = null;
    cell._callNames = [];

    if (typeof rawInput === 'number') {
      cell.raw = String(rawInput); cell._kind = 'n';
      if (isNaN(rawInput) || !isFinite(rawInput)) {
        cell.value = err('#NUM!');
        cell.error = '#NUM!'; } else {
        cell.value = rawInput; }
    } else if (typeof rawInput === 'boolean') {
      cell.raw = rawInput ? 'TRUE' : 'FALSE'; cell._kind = 'b';
      cell.value = rawInput;
    } else if (rawInput instanceof Date) {
      var serial = dateToSerial(rawInput);
      cell.raw = String(serial); cell._kind = 'n';
      cell.value = isNaN(serial) ? err('#VALUE!') : serial;
      if (isNaN(serial)) cell.error = '#VALUE!'; } else {
      var raw = String(rawInput); cell.raw = raw;
      if (raw.charAt(0) === '=') { cell._kind = 'f';
        try { cell._ast = parseFormula(raw.slice(1));
          cell._callNames = collectCallNames(cell._ast); } catch (e) {
          cell._ast = null; cell._parseError = e;
        } if (!existing) cell.value = null;
      } else if (/^TRUE$/i.test(raw)) { cell._kind = 'b';
        cell.value = true; } else if (/^FALSE$/i.test(raw)) {
        cell._kind = 'b'; cell.value = false;
      } else { cell._kind = 's'; cell.value = raw; }
    } sheet.cells.set(ref, cell); return cell; }

  function formatDescriptorRef(fromSheet, targetSheet, targetName, ref) {
    var name = targetSheet ? targetSheet.name : targetName;
    if (!name || (fromSheet && name.toLowerCase() ===
        fromSheet.name.toLowerCase() && targetSheet === fromSheet)) { return ref;
    } return sheetPrefix(name) + ref; }

  function sortRefStrings(refs) {
    return refs.sort(function (a, b) {
      var pa = parseRef(a.split('!').pop());
      var pb = parseRef(b.split('!').pop()); if (pa && pb) {
        if (pa.row !== pb.row) return pa.row - pb.row;
        if (pa.col !== pb.col) return pa.col - pb.col; }
      return a < b ? -1 : a > b ? 1 : 0; }); }

  function createSheet(name) { var sheet = {
      name: name || '工作表1', cells: new Map(),
      colWidths: {}, rowHeights: {},
      charts: [], condFormats: [],
      freeze: { rows: 0, cols: 0 }, wb: null,
      _id: sheetSeq++, _deps: new Map(),
      _dependents: new Map(),
      _rangeDependents: [], _circCount: 0 };

    sheet.set = function (ref, raw) {
      var norm = normalizeRef(ref);
      if (!norm) throw new Error('無效的儲存格參照：' + ref);
      var cell = setCellInternal(sheet, norm, raw);
      updateEdges(sheet, norm,
        cell && cell._kind === 'f' ? cell._ast : null);
      recalcAfterChange(sheet, norm); return cell; };

    sheet.get = function (ref) {
      var norm = normalizeRef(ref);
      if (!norm) return err('#REF!');
      return cellValue(sheet, norm); };

    sheet.getCell = function (ref) {
      var norm = normalizeRef(ref);
      if (!norm) return null;
      return sheet.cells.get(norm) || null; };

    sheet.getRaw = function (ref) {
      var cell = sheet.getCell(ref);
      return cell ? cell.raw : ''; };

    sheet.clear = function (ref) {
      var norm = normalizeRef(ref);
      if (!norm) return false;
      var existing = sheet.cells.get(norm);
      if (existing && existing.error === '#CIRC!') sheet._circCount--;
      var existed = sheet.cells.delete(norm);
      updateEdges(sheet, norm, null);
      recalcAfterChange(sheet, norm); return existed; };

    sheet.recalc = function () {
      var seeds = allFormulaCells([sheet]);
      recalcCells(collectDirty(seeds)); };

    sheet.dependents = function (ref) {
      var norm = normalizeRef(ref);
      if (!norm) return []; var found = {};
      var out = []; function add(depSheet, depRef) {
        var text = formatDescriptorRef(sheet, depSheet, depSheet.name, depRef);
        if (!found[text]) { found[text] = true; out.push(text); }
      } var direct = sheet._dependents.get(norm);
      if (direct) { direct.forEach(function (dep) { add(dep.sheet, dep.ref); });
      } var pos = parseRef(norm);
      sheet._rangeDependents.forEach(function (rd) {
        if (pos && pos.col >= rd.c1 && pos.col <= rd.c2 &&
            pos.row >= rd.r1 && pos.row <= rd.r2) {
          add(rd.sheet, rd.ref); }
      }); return sortRefStrings(out); };

    sheet.precedents = function (ref) {
      var norm = normalizeRef(ref);
      if (!norm) return [];
      var descriptors = sheet._deps.get(norm) || []; var found = {};
      var out = []; function add(targetSheet, targetName, cellRef) {
        var text = formatDescriptorRef(sheet, targetSheet, targetName, cellRef);
        if (!found[text]) { found[text] = true; out.push(text); }
      } descriptors.forEach(function (desc) {
        if (!desc.range) { add(desc.sheetObj, desc.sheetName, desc.ref); return; }
        var count = 0;
        for (var r = desc.range.r1; r <= desc.range.r2 && count < RANGE_CAP; r++) {
          for (var c = desc.range.c1; c <= desc.range.c2 && count < RANGE_CAP; c++) {
            add(desc.sheetObj, desc.sheetName, refName(c, r)); count++; } }
      }); return sortRefStrings(out); };

    sheet.usedRange = function () { var maxRow = -1;
      var maxCol = -1; sheet.cells.forEach(function (cell, ref) {
        if (cell.raw === '' || cell.raw === undefined) return;
        var pos = parseRef(ref); if (!pos) return;
        if (pos.row > maxRow) maxRow = pos.row;
        if (pos.col > maxCol) maxCol = pos.col; });
      return { maxRow: maxRow, maxCol: maxCol }; };

    return sheet; }

  /* ---------------- workbook ---------------- */

  function uniqueSheetName(wb, base) { var taken = {};
    wb.sheets.forEach(function (s) { taken[s.name.toLowerCase()] = true; });
    if (!taken[base.toLowerCase()]) return base; var n = 2;
    while (taken[(base + n).toLowerCase()]) n++; return base + n; }

  function nextSheetName(wb) { var n = 1;
    var taken = {}; wb.sheets.forEach(function (s) { taken[s.name.toLowerCase()] = true; });
    while (taken[('工作表' + n).toLowerCase()]) n++; return '工作表' + n; }

  function findSheet(wb, key) {
    if (typeof key === 'number') return wb.sheets[key] || null;
    if (key && typeof key === 'object') {
      return wb.sheets.indexOf(key) >= 0 ? key : null; }
    if (typeof key !== 'string') return null;
    for (var i = 0; i < wb.sheets.length; i++) {
      if (wb.sheets[i].name === key) return wb.sheets[i]; }
    var lower = key.toLowerCase();
    for (var j = 0; j < wb.sheets.length; j++) {
      if (wb.sheets[j].name.toLowerCase() === lower) return wb.sheets[j]; } return null; }

  function createWorkbook() {
    var wb = { sheets: [], active: 0 };

    wb.getSheet = function (name) {
      return findSheet(wb, name); };

    wb.addSheet = function (name) {
      if (name && typeof name === 'object') {
        return wb.addSheetObject(name); }
      var sheetName = name
        ? uniqueSheetName(wb, String(name))
        : nextSheetName(wb);
      var sheet = createSheet(sheetName); sheet.wb = wb;
      wb.sheets.push(sheet);
      /* Previously dangling references to this name may now resolve. */
      rebuildGraph(wb.sheets);
      recalcCells(allFormulaCells(wb.sheets)); return sheet; };

    wb.addSheetObject = function (sheet, name) {
      if (!sheet || !(sheet.cells instanceof Map)) {
        throw new Error('addSheetObject 需要一個工作表物件'); }
      if (sheet.wb && sheet.wb !== wb) {
        var oldIndex = sheet.wb.sheets.indexOf(sheet);
        if (oldIndex >= 0) sheet.wb.sheets.splice(oldIndex, 1); }
      if (wb.sheets.indexOf(sheet) >= 0) return sheet;
      sheet.name = uniqueSheetName(wb, name ? String(name) : sheet.name); sheet.wb = wb;
      wb.sheets.push(sheet);
      rebuildGraph(wb.sheets);
      recalcCells(allFormulaCells(wb.sheets)); return sheet; };

    wb.removeSheet = function (key) {
      if (wb.sheets.length <= 1) return false;
      var sheet = findSheet(wb, key);
      if (!sheet) return false;
      var index = wb.sheets.indexOf(sheet);
      wb.sheets.splice(index, 1); sheet.wb = null;
      if (wb.active >= wb.sheets.length) wb.active = wb.sheets.length - 1;
      if (wb.active < 0) wb.active = 0;
      rebuildGraph(wb.sheets);
      recalcCells(allFormulaCells(wb.sheets)); return true; };

    wb.renameSheet = function (key, name) {
      var sheet = findSheet(wb, key);
      if (!sheet || typeof name !== 'string') return false;
      var newName = name.trim();
      if (newName === '' || newName.length > 31 ||
          /[\[\]:*?\/\\]/.test(newName)) { return false;
      } var clash = findSheet(wb, newName);
      if (clash && clash !== sheet) return false;
      var oldName = sheet.name;
      if (oldName === newName) return true;
      wb.sheets.forEach(function (s) {
        s.cells.forEach(function (cell) {
          if (cell._kind !== 'f') return;
          var rewritten = rewriteSheetRefs(cell.raw, oldName, newName);
          if (rewritten !== cell.raw) {
            cell.raw = rewritten; try {
              cell._ast = parseFormula(rewritten.slice(1));
              cell._callNames = collectCallNames(cell._ast);
              cell._parseError = null; } catch (e) {
              cell._ast = null; cell._parseError = e; } }
        }); }); sheet.name = newName;
      rebuildGraph(wb.sheets);
      recalcCells(allFormulaCells(wb.sheets)); return true; };

    wb.recalc = function () {
      recalcCells(allFormulaCells(wb.sheets)); };

    wb.sheetNames = function () {
      return wb.sheets.map(function (s) { return s.name; }); };

    return wb; }

  function newWorkbookWithDefaultSheet() {
    var wb = createWorkbook();
    var sheet = createSheet('工作表1'); sheet.wb = wb;
    wb.sheets.push(sheet); wb.active = 0; return wb; }

  /* ---------------- serialization (.sheet JSON) ---------------- */

  function serialize(wb) { var data = {
      app: 'kavalan-sheet', version: 1,
      active: wb.active || 0,
      sheets: wb.sheets.map(function (sheet) { var entries = [];
        sheet.cells.forEach(function (cell, ref) {
          if (cell.raw !== '' && cell.raw !== undefined ||
              !isDefaultFmt(cell.fmt)) {
            entries.push({ ref: ref, cell: cell }); }
        }); entries.sort(function (a, b) {
          var pa = parseRef(a.ref), pb = parseRef(b.ref);
          return pa.row - pb.row || pa.col - pb.col; });
        var cells = {}; entries.forEach(function (entry) {
          var cell = entry.cell;
          var out = { raw: cell.raw };
          /* Mark literal types that a bare string could not convey,
             so text '5' and the number 5 round-trip distinctly. */
          if (cell._kind === 'n') out.t = 'n';
          else if (cell._kind === 'b') out.t = 'b';
          else if (cell._kind === 's' &&
                   (isNumericString(cell.raw) ||
                    /^(TRUE|FALSE)$/i.test(cell.raw))) out.t = 's';
          if (!isDefaultFmt(cell.fmt)) out.fmt = fmtDiff(cell.fmt);
          cells[entry.ref] = out; });
        return { name: sheet.name,
          cells: cells, colWidths: cloneJSON(sheet.colWidths, {}),
          rowHeights: cloneJSON(sheet.rowHeights, {}),
          charts: cloneJSON(sheet.charts, []),
          condFormats: cloneJSON(sheet.condFormats, []), freeze: {
            rows: (sheet.freeze && sheet.freeze.rows) || 0,
            cols: (sheet.freeze && sheet.freeze.cols) || 0 } }; })
    }; return JSON.stringify(data); }

  function rawFromSerialized(entry) {
    var raw = entry ? entry.raw : '';
    if (entry && entry.t === 'n') return Number(raw);
    if (entry && entry.t === 'b') return raw === true || raw === 'TRUE';
    if (entry && entry.t === 's') return String(raw);
    if (typeof raw === 'number' || typeof raw === 'boolean') return raw;
    if (typeof raw !== 'string') return raw == null ? '' : String(raw);
    if (raw.charAt(0) === '=') return raw;
    if (/^TRUE$/i.test(raw)) return true;
    if (/^FALSE$/i.test(raw)) return false;
    if (isNumericString(raw)) return numericStringValue(raw); return raw; }

  function deserialize(str) {
    var data = typeof str === 'string' ? JSON.parse(str) : str;
    if (!data || !Array.isArray(data.sheets)) {
      throw new Error('不是有效的 WhiskyBoss Sheet 檔案'); }
    var wb = createWorkbook();
    data.sheets.forEach(function (sheetData, index) {
      var sheet = createSheet(
        sheetData.name || ('工作表' + (index + 1))); sheet.wb = wb;
      sheet.colWidths = cloneJSON(sheetData.colWidths, {});
      sheet.rowHeights = cloneJSON(sheetData.rowHeights, {});
      sheet.charts = cloneJSON(sheetData.charts, []);
      sheet.condFormats = cloneJSON(sheetData.condFormats, []); sheet.freeze = {
        rows: (sheetData.freeze && sheetData.freeze.rows) || 0,
        cols: (sheetData.freeze && sheetData.freeze.cols) || 0 };
      var cells = sheetData.cells || {};
      Object.keys(cells).forEach(function (ref) {
        var norm = normalizeRef(ref); if (!norm) return;
        var entry = cells[ref] || {};
        var cell = setCellInternal(sheet, norm, rawFromSerialized(entry)); if (entry.fmt) {
          if (!cell) { cell = {
              raw: '', value: null, error: null, fmt: defaultFmt(),
              _kind: 'empty', _ast: null, _parseError: null, _callNames: []
            }; sheet.cells.set(norm, cell);
          } var fmt = cloneJSON(entry.fmt, {});
          for (var k in fmt) cell.fmt[k] = fmt[k]; }
      }); wb.sheets.push(sheet);
    }); if (wb.sheets.length === 0) {
      var fallback = createSheet('工作表1'); fallback.wb = wb;
      wb.sheets.push(fallback); }
    wb.active = Math.min(Math.max(data.active || 0, 0),
      wb.sheets.length - 1);
    rebuildGraph(wb.sheets);
    recalcCells(allFormulaCells(wb.sheets)); return wb; }

  /* ---------------- CSV ---------------- */

  function parseCSV(text) {
    var src = String(text == null ? '' : text);
    if (src.charCodeAt(0) === 0xFEFF) src = src.slice(1); var rows = [];
    var row = []; var field = '';
    var inQuotes = false; var i = 0;
    while (i < src.length) {
      var ch = src.charAt(i); if (inQuotes) {
        if (ch === '"') { if (src.charAt(i + 1) === '"') {
            field += '"'; i += 2;
          } else { inQuotes = false; i++; }
        } else { field += ch; i++; }
      } else if (ch === '"' && field === '') { inQuotes = true;
        i++; } else if (ch === ',') {
        row.push(field); field = '';
        i++; } else if (ch === '\r' || ch === '\n') {
        row.push(field); field = '';
        rows.push(row); row = [];
        if (ch === '\r' && src.charAt(i + 1) === '\n') i++; i++;
      } else { field += ch; i++; }
    } if (field !== '' || row.length > 0 || inQuotes) {
      row.push(field); rows.push(row); } return rows; }

  function csvField(value) {
    var s = value === null || value === undefined ? '' : String(value);
    if (/[",\r\n]/.test(s) || /^\s|\s$/.test(s)) {
      return '"' + s.replace(/"/g, '""') + '"'; } return s; }

  function toCSV(sheet) {
    var used = sheet.usedRange();
    if (used.maxRow < 0) return ''; var lines = [];
    for (var r = 0; r <= used.maxRow; r++) { var fields = [];
      for (var c = 0; c <= used.maxCol; c++) {
        var value = cellValue(sheet, refName(c, r));
        if (isError(value)) fields.push(csvField(value.code));
        else if (typeof value === 'boolean') {
          fields.push(value ? 'TRUE' : 'FALSE');
        } else if (typeof value === 'number') {
          fields.push(generalNumberString(value)); } else {
          fields.push(csvField(value)); }
      } lines.push(fields.join(','));
    } return lines.join('\n'); }

  function fromCSV(text, name) {
    var sheet = createSheet(name || '工作表1');
    var rows = parseCSV(text);
    rows.forEach(function (fields, r) {
      fields.forEach(function (field, c) {
        if (field === '' || r > MAX_ROW || c > MAX_COL) return; var raw;
        if (field.charAt(0) === '=') raw = field;
        else if (/^TRUE$/i.test(field)) raw = true;
        else if (/^FALSE$/i.test(field)) raw = false;
        else if (isNumericString(field)) raw = numericStringValue(field); else raw = field;
        setCellInternal(sheet, refName(c, r), raw); });
    }); rebuildGraph([sheet]);
    recalcCells(allFormulaCells([sheet])); return sheet; }

  /* ---------------- display formatting ---------------- */

  function groupThousands(intPart) { var sign = '';
    if (intPart.charAt(0) === '-') { sign = '-';
      intPart = intPart.slice(1); }
    var out = ''; while (intPart.length > 3) {
      out = ',' + intPart.slice(-3) + out;
      intPart = intPart.slice(0, -3); }
    return sign + intPart + out; }

  function fixedNumber(value, decimals, grouping) {
    var s = Math.abs(value).toFixed(decimals);
    var dot = s.indexOf('.');
    var intPart = dot >= 0 ? s.slice(0, dot) : s;
    var fracPart = dot >= 0 ? s.slice(dot) : '';
    if (grouping) intPart = groupThousands(intPart);
    return (value < 0 ? '-' : '') + intPart + fracPart; }

  function formatScientific(value) {
    if (value === 0) return '0.00E+00';
    var exp = Math.floor(Math.log10(Math.abs(value)));
    var mantissa = value / Math.pow(10, exp);
    if (Math.abs(mantissa) >= 9.995) { mantissa /= 10; exp++; }
    return mantissa.toFixed(2) + 'E' +
      (exp < 0 ? '-' : '+') + pad2(Math.abs(exp)); }

  function formatFraction(value) {
    var sign = value < 0 ? '-' : '';
    var abs = Math.abs(value);
    var whole = Math.floor(abs);
    var frac = abs - whole;
    if (frac < 0.0000001) return sign + whole;
    var bestNum = 0, bestDen = 1, bestErr = Infinity;
    for (var den = 1; den <= 100; den++) {
      var num = Math.round(frac * den);
      if (num === 0 || num === den) continue;
      var errAmt = Math.abs(frac - num / den);
      if (errAmt < bestErr) { bestErr = errAmt;
        bestNum = num; bestDen = den; } }
    if (bestNum === 0) return sign + whole;
    var g = gcd(bestNum, bestDen); bestNum /= g;
    bestDen /= g; return sign + (whole > 0 ? whole + ' ' : '') +
      bestNum + '/' + bestDen; }

  function gcd(a, b) { while (b) {
      var t = a % b; a = b; b = t; } return a || 1; }

  function isDateFormat(fmt) {
    return /yyyy|yy|dd|hh|ss/.test(fmt) ||
      (fmt.indexOf('mm') >= 0 && /[-/:]/.test(fmt)); }

  function formatDateSerial(serial, fmt) {
    if (serial < 0) return '####';
    var rounded = fmt.indexOf('ss') >= 0
      ? Math.round(serial * 86400) / 86400 : serial;
    var dt = serialToDate(rounded);
    var seenHour = false;
    return fmt.replace(/yyyy|yy|mm|dd|hh|ss|m|d|h|s/g, function (tok) { switch (tok) {
        case 'yyyy': return String(dt.getUTCFullYear());
        case 'yy': return pad2(dt.getUTCFullYear() % 100); case 'mm':
          return seenHour ? pad2(dt.getUTCMinutes())
                          : pad2(dt.getUTCMonth() + 1); case 'm':
          return seenHour ? String(dt.getUTCMinutes())
                          : String(dt.getUTCMonth() + 1);
        case 'dd': return pad2(dt.getUTCDate());
        case 'd': return String(dt.getUTCDate());
        case 'hh': seenHour = true; return pad2(dt.getUTCHours());
        case 'h': seenHour = true; return String(dt.getUTCHours());
        case 'ss': return pad2(dt.getUTCSeconds());
        case 's': return String(dt.getUTCSeconds()); } return tok; }); }

  function formatValue(value, numFmt) {
    var fmt = numFmt || 'general';
    if (value === null || value === undefined) return '';
    if (isError(value)) return value.code;
    if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
    if (typeof value === 'string') return value;
    if (value instanceof Date) value = dateToSerial(value);
    if (typeof value !== 'number' || isNaN(value)) return '#VALUE!';
    if (!isFinite(value)) return '#NUM!';
    if (fmt === 'general' || fmt === 'General') {
      return generalNumberString(value); }
    if (fmt === 'scientific') return formatScientific(value);
    if (fmt === 'fraction') return formatFraction(value);
    if (isDateFormat(fmt)) return formatDateSerial(value, fmt);

    var decimalsMatch = /\.([0#]+)/.exec(fmt);
    var decimals = decimalsMatch ? decimalsMatch[1].length : 0;
    var grouping = fmt.indexOf(',') >= 0;
    if (fmt.indexOf('%') >= 0) {
      return fixedNumber(value * 100, decimals, grouping) + '%'; }
    var prefixMatch = /^[^#0.,%]+/.exec(fmt);
    var prefix = prefixMatch ? prefixMatch[0].replace(/"/g, '') : '';
    var suffixMatch = /[#0.,%]+(.*)$/.exec(fmt);
    var suffix = suffixMatch ? suffixMatch[1].replace(/"/g, '') : '';
    var body = fixedNumber(Math.abs(value), decimals, grouping);
    return (value < 0 ? '-' : '') + prefix + body + suffix; }

  /* ---------------- public API ---------------- */

  KOS.sheet = { createWorkbook: newWorkbookWithDefaultSheet,
    createSheet: createSheet,
    parseFormula: parseFormula, colName: colName,
    colIndex: colIndex, parseRef: parseRef,
    refName: refName, FUNCTIONS: existingFunctions,
    serialize: serialize,
    deserialize: deserialize, toCSV: toCSV,
    fromCSV: fromCSV, adjustFormula: adjustFormula,
    formatValue: formatValue, err: err,
    isError: isError, isRange: isRange,
    toNumber: toNumber, toText: toText,
    toBool: toBool, flattenValues: flattenValues,
    matchCriteria: matchCriteria,
    dateToSerial: dateToSerial,
    serialToDate: serialToDate }; })();
