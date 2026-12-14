var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.sheet = KOS.sheet || {}; KOS.sheet.FUNCTIONS = KOS.sheet.FUNCTIONS || {};
/*
 * WhiskyBoss Sheet — spreadsheet function library (140+ functions).
 *
 * Plain script, no modules, no DOM. Each entry in KOS.sheet.FUNCTIONS is
 * { fn, min, max, desc, lazy?, volatile? } where fn(args, ctx) receives
 * evaluated argument values (or thunks when lazy:true) and ctx.helpers is
 * KOS.sheet itself, providing err/isError/toNumber/toText/toBool/
 * flattenValues/matchCriteria/dateToSerial/serialToDate from the engine.
 * Values: number | string | boolean | null (empty) | error object |
 * range object { isRange:true, rows:[[v,...]], sheet, c1, r1, c2, r2 }.
 *
 * Semantics follow Excel: aggregates ignore text/booleans/empties inside
 * ranges but coerce direct scalar arguments; errors inside ranges
 * propagate (except COUNT/COUNTA/COUNTBLANK and the IS* family).
 */
(function () { 'use strict';
  var F = KOS.sheet.FUNCTIONS;

  /* ---------------- engine helpers (resolved at call time) ---------------- */
  function helpers(ctx) { return (ctx && ctx.helpers) || KOS.sheet || {};
  }
  function err(ctx, code) { var h = helpers(ctx);
    if (typeof h.err === 'function') {
      try { return h.err(code); } catch (e) { /* fall through */ }
    }
    return { isError: true, code: code };
  }
  function isErr(ctx, v) { var h = helpers(ctx);
    if (typeof h.isError === 'function') {
      try { return !!h.isError(v); } catch (e) { /* fall through */ }
    }
    return !!(v && typeof v === 'object' && v.isError);
  }
  function errCode(v) { return (v && v.code) || '#VALUE!';
  }
  function isRange(v) {
    return !!(v && typeof v === 'object' && v.isRange && Array.isArray(v.rows));
  }
  // Collapse a 1x1 range to its cell; a larger range in scalar context is
  // #VALUE! (the engine may apply implicit intersection before calling).
  function scalarVal(ctx, v) { if (isRange(v)) {
      if (v.rows.length === 1 && v.rows[0].length === 1) return v.rows[0][0];
      return err(ctx, '#VALUE!');
    }
    return v;
  }
  // General number -> text, Excel style: 15 significant digits, no
  // trailing noise (0.1+0.2 prints as 0.3).
  function fmtGeneral(n) { if (n === 0) return '0';
    if (!isFinite(n)) return String(n); var r = parseFloat(n.toPrecision(15));
    var s = String(r); return s;
  }
  // Coerce a scalar to a number. Returns a number or an error object.
  function num(ctx, v) { v = scalarVal(ctx, v);
    if (isErr(ctx, v)) return v; if (v === null || v === undefined) return 0;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'number') return isNaN(v) ? err(ctx, '#NUM!') : v;
    if (typeof v === 'string') { var t = v.trim();
      if (t === '') return err(ctx, '#VALUE!');
      var m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(%)?$/.exec(t);
      if (m) { var parsed = parseFloat(m[1]);
        return m[2] ? parsed / 100 : parsed;
      }
      var h = helpers(ctx); if (typeof h.toNumber === 'function') {
        try { var via = h.toNumber(v);
          if (typeof via === 'number' && !isNaN(via)) return via;
          if (isErr(ctx, via)) { var asDate = parseDateString(ctx, t);
            return asDate !== null ? asDate : via;
          }
        } catch (e) { /* fall through */ }
      }
      var d = parseDateString(ctx, t); if (d !== null) return d;
      return err(ctx, '#VALUE!');
    }
    return err(ctx, '#VALUE!');
  }
  // Coerce a scalar to text. Returns a string or an error object.
  function textVal(ctx, v) { v = scalarVal(ctx, v);
    if (isErr(ctx, v)) return v; if (v === null || v === undefined) return '';
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    if (typeof v === 'number') return fmtGeneral(v);
    if (typeof v === 'string') return v; return err(ctx, '#VALUE!');
  }
  // Coerce a scalar to a boolean. Returns a boolean or an error object.
  function boolVal(ctx, v) { v = scalarVal(ctx, v);
    if (isErr(ctx, v)) return v; if (typeof v === 'boolean') return v;
    if (v === null || v === undefined) return false;
    if (typeof v === 'number') return v !== 0; if (typeof v === 'string') {
      var t = v.trim().toUpperCase(); if (t === 'TRUE') return true;
      if (t === 'FALSE') return false; var h = helpers(ctx);
      if (typeof h.toBool === 'function') { try {
          var via = h.toBool(v); if (typeof via === 'boolean') return via;
          if (isErr(ctx, via)) return via;
        } catch (e) { /* fall through */ }
      }
      return err(ctx, '#VALUE!');
    }
    return err(ctx, '#VALUE!');
  }
  // Flatten one argument to a flat array of cell values (row-major),
  // preserving empties. Scalars become a one-element array.
  function flatCells(arg) {
    if (!isRange(arg)) return [arg === undefined ? null : arg]; var out = [];
    for (var r = 0; r < arg.rows.length; r++) {
      for (var c = 0; c < arg.rows[r].length; c++) out.push(arg.rows[r][c]);
    }
    return out;
  }
  // Flatten all arguments, using the engine helper when available
  // (only used where dropping empties is harmless, e.g. CONCAT).
  function flatValues(ctx, args) { var h = helpers(ctx);
    if (typeof h.flattenValues === 'function') { try {
        var via = h.flattenValues(args); if (Array.isArray(via)) return via;
      } catch (e) { /* fall through */ }
    }
    var out = [];
    for (var i = 0; i < args.length; i++) out = out.concat(flatCells(args[i]));
    return out;
  }
  // Argument as a 2-D matrix (scalar -> 1x1).
  function matrix(arg) { if (isRange(arg)) return arg.rows;
    return [[arg === undefined ? null : arg]];
  }
  function makeRange(rows) { var cols = rows.length ? rows[0].length : 0;
    return { isRange: true, rows: rows, sheet: null,
      c1: 1, r1: 1, c2: cols, r2: rows.length
    };
  }
  /*
   * Collect numbers for aggregates: inside ranges only real numbers count
   * (text/booleans/empties ignored, errors propagate); direct scalar
   * arguments are coerced (SUM("5",TRUE)=6), empties ignored.
   * Returns an array of numbers or an error object.
   */
  function collectNumbers(ctx, args) { var out = [];
    for (var i = 0; i < args.length; i++) { var a = args[i];
      if (isRange(a)) { for (var r = 0; r < a.rows.length; r++) {
          for (var c = 0; c < a.rows[r].length; c++) { var v = a.rows[r][c];
            if (isErr(ctx, v)) return v;
            if (typeof v === 'number' && !isNaN(v)) out.push(v);
          }
        }
      } else { if (isErr(ctx, a)) return a;
        if (a === null || a === undefined) continue; var n = num(ctx, a);
        if (isErr(ctx, n)) return n; out.push(n);
      }
    }
    return out;
  }
  // Collect logical values for AND/OR/XOR with Excel rules.
  function collectLogicals(ctx, args) { var out = [];
    for (var i = 0; i < args.length; i++) { var a = args[i];
      if (isRange(a)) { for (var r = 0; r < a.rows.length; r++) {
          for (var c = 0; c < a.rows[r].length; c++) { var v = a.rows[r][c];
            if (isErr(ctx, v)) return v;
            if (typeof v === 'boolean') out.push(v);
            else if (typeof v === 'number') out.push(v !== 0);
            // text and empties inside ranges are ignored
          }
        }
      } else { if (isErr(ctx, a)) return a;
        if (a === null || a === undefined) continue; var b = boolVal(ctx, a);
        if (isErr(ctx, b)) return b; out.push(b);
      }
    }
    return out;
  }

  /* ---------------- comparison / wildcard matching ---------------- */
  // Excel sort order: numbers < text < FALSE < TRUE. Empty counts as 0.
  function typeRank(v) {
    if (v === null || v === undefined || typeof v === 'number') return 0;
    if (typeof v === 'string') return 1; if (typeof v === 'boolean') return 2;
    return 3;
  }
  function compareVals(a, b) { var ra = typeRank(a), rb = typeRank(b);
    if (ra !== rb) return ra < rb ? -1 : 1; if (ra === 0) {
      var na = (a === null || a === undefined) ? 0 : a;
      var nb = (b === null || b === undefined) ? 0 : b;
      return na < nb ? -1 : (na > nb ? 1 : 0);
    }
    if (ra === 1) { var sa = a.toUpperCase(), sb = b.toUpperCase();
      return sa < sb ? -1 : (sa > sb ? 1 : 0);
    }
    if (ra === 2) return (a === b) ? 0 : (a ? 1 : -1); return 0;
  }
  // Excel wildcard pattern (* ? with ~ escapes) -> RegExp.
  function wildcardRegex(pattern, anchored) { var re = '';
    for (var i = 0; i < pattern.length; i++) { var ch = pattern[i];
      if (ch === '~' && i + 1 < pattern.length &&
          (pattern[i + 1] === '*' || pattern[i + 1] === '?' || pattern[i + 1] === '~')) {
        re += escapeRegExp(pattern[i + 1]); i++;
      } else if (ch === '*') re += '[\\s\\S]*';
      else if (ch === '?') re += '[\\s\\S]';
      else re += escapeRegExp(ch);
    }
    return new RegExp(anchored ? '^' + re + '$' : re, 'i');
  }
  function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  function hasWildcard(s) { return /[*?]/.test(s.replace(/~[*?~]/g, ''));
  }
  // Exact-match equality for lookups: type-sensitive (5 <> "5" <> TRUE),
  // text case-insensitive with optional wildcards, empty equals 0/"".
  function equalsVal(cell, lookup, useWildcards) {
    if (cell === null || cell === undefined) {
      return lookup === null || lookup === undefined || lookup === 0 || lookup === '';
    }
    if (lookup === null || lookup === undefined) return cell === 0 || cell === '';
    if (typeof cell !== typeof lookup) return false;
    if (typeof cell === 'string') { if (useWildcards && hasWildcard(lookup)) {
        return wildcardRegex(lookup, true).test(cell);
      }
      return cell.toUpperCase() === lookup.toUpperCase();
    }
    return cell === lookup;
  }
  /*
   * Criteria matching for SUMIF/COUNTIF/... — delegated to the engine's
   * matchCriteria when present, with a full local fallback.
   * Returns true/false or an error object.
   */
  function matchCrit(ctx, value, criteria) {
    criteria = scalarVal(ctx, criteria);
    if (isErr(ctx, criteria)) return criteria;
    if (isErr(ctx, value)) return false; var h = helpers(ctx);
    if (typeof h.matchCriteria === 'function') {
      try { return !!h.matchCriteria(value, criteria); }
      catch (e) { return err(ctx, '#VALUE!'); }
    }
    return matchCriteriaLocal(value, criteria);
  }
  function matchCriteriaLocal(value, criteria) {
    if (criteria === null || criteria === undefined) {
      return value === null || value === undefined || value === 0;
    }
    if (typeof criteria === 'number' || typeof criteria === 'boolean') {
      return equalsVal(value, criteria, false);
    }
    var s = String(criteria); var m = /^(>=|<=|<>|>|<|=)([\s\S]*)$/.exec(s);
    if (m) { var op = m[1], rest = m[2];
      if (rest === '') {
        var empty = (value === null || value === undefined || value === '');
        if (op === '=') return empty; if (op === '<>') return !empty;
        return false;
      }
      var critVal = rest; var asNum = num({}, rest);
      if (typeof asNum === 'number') critVal = asNum;
      else if (/^(true|false)$/i.test(rest)) critVal = /^true$/i.test(rest);
      if (op === '=') return equalsVal(value, critVal, true);
      if (op === '<>') return !equalsVal(value, critVal, true);
      if (value === null || value === undefined) value = 0;
      var cmp = compareVals(value, critVal); if (op === '>') return cmp > 0;
      if (op === '>=') return cmp >= 0; if (op === '<') return cmp < 0;
      if (op === '<=') return cmp <= 0; return false;
    }
    var n = num({}, s);
    if (typeof n === 'number') return equalsVal(value, n, false);
    if (/^(true|false)$/i.test(s)) return equalsVal(value, /^true$/i.test(s), false);
    return equalsVal(value, s, true);
  }

  /* ---------------- date serial conversion ---------------- */
  // Excel serial epoch 1899-12-30 UTC, via engine helpers when present.
  function dateToSerial(ctx, date) { var h = helpers(ctx);
    if (typeof h.dateToSerial === 'function') { try {
        var via = h.dateToSerial(date); if (typeof via === 'number') return via;
      } catch (e) { /* fall through */ }
    }
    return (date.getTime() - Date.UTC(1899, 11, 30)) / 86400000;
  }
  function serialToDate(ctx, serial) { var h = helpers(ctx);
    if (typeof h.serialToDate === 'function') { try {
        var via = h.serialToDate(serial);
        if (via instanceof Date && !isNaN(via.getTime())) return via;
      } catch (e) { /* fall through */ }
    }
    return new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
  }
  // Serial for a calendar date; month/day overflow normalizes like Excel
  // DATE (month 13 rolls into next year, day 0 is last day of prev month).
  function makeSerial(ctx, year, month, day) {
    var d = new Date(Date.UTC(2000, 0, 1));
    d.setUTCFullYear(year, month - 1, day); // normalizes overflow
    return dateToSerial(ctx, d);
  }
  function daysInMonth(year, month) { // month 1..12
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
  }
  // Parse ISO-ish date/time strings to a serial, or null.
  function parseDateString(ctx, s) {
    var m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
    if (m) { var serial = makeSerial(ctx, +m[1], +m[2], +m[3]);
      if (m[4] !== undefined) {
        serial += ((+m[4]) * 3600 + (+m[5]) * 60 + (+(m[6] || 0))) / 86400;
      }
      return serial;
    }
    m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i.exec(s); if (m) {
      var hh = +m[1]; if (m[4]) {
        var pm = /^pm$/i.test(m[4]); if (pm && hh < 12) hh += 12;
        if (!pm && hh === 12) hh = 0;
      }
      return (hh * 3600 + (+m[2]) * 60 + (+(m[3] || 0))) / 86400;
    }
    return null;
  }
  // Coerce an argument to a date serial (number or error object).
  function dateArg(ctx, v) { v = scalarVal(ctx, v);
    if (isErr(ctx, v)) return v; if (typeof v === 'string') {
      var parsed = parseDateString(ctx, v.trim());
      if (parsed !== null) return parsed;
    }
    return num(ctx, v);
  }
  // Calendar parts of a serial's date portion.
  function dateParts(ctx, serial) {
    var d = serialToDate(ctx, Math.floor(serial)); return {
      year: d.getUTCFullYear(), month: d.getUTCMonth() + 1,
      day: d.getUTCDate(), weekday: d.getUTCDay() // 0=Sunday
    };
  }
  // Add months to a calendar date, clamping the day to the month length
  // (Jan 31 + 1 month -> Feb 28/29).
  function addMonths(year, month, day, offset) {
    var total = (year * 12 + (month - 1)) + offset;
    var y = Math.floor(total / 12); var m = total - y * 12 + 1;
    var d = Math.min(day, daysInMonth(y, m));
    return { year: y, month: m, day: d };
  }

  /* ---------------- registration ---------------- */
  function reg(name, fn, min, max, desc, opts) {
    var entry = { fn: fn, min: min, max: max, desc: desc };
    if (opts && opts.lazy) entry.lazy = true;
    if (opts && opts.volatile) entry.volatile = true; F[name] = entry;
  }
  // Unary numeric function factory with optional domain check.
  function unary(name, func, desc, check) {
    reg(name, function (args, ctx) { var n = num(ctx, args[0]);
      if (isErr(ctx, n)) return n; if (check) {
        var bad = check(n); if (bad) return err(ctx, bad);
      }
      var r = func(n); if (typeof r !== 'number' || isNaN(r) || !isFinite(r)) {
        return err(ctx, '#NUM!');
      }
      return r;
    }, 1, 1, desc);
  }
  // Numeric arguments helper: nums(ctx, args, count) -> array or error.
  function nums(ctx, args, count) { var out = [];
    for (var i = 0; i < count; i++) { var n = num(ctx, args[i]);
      if (isErr(ctx, n)) return n; out.push(n);
    }
    return out;
  }

  /* ============================ MATH ============================ */
  reg('SUM', function (args, ctx) { var ns = collectNumbers(ctx, args);
    if (isErr(ctx, ns)) return ns; var total = 0;
    for (var i = 0; i < ns.length; i++) total += ns[i]; return total;
  }, 1, Infinity, 'SUM(數字1, ...) — 加總所有數字');
  reg('AVERAGE', function (args, ctx) { var ns = collectNumbers(ctx, args);
    if (isErr(ctx, ns)) return ns;
    if (ns.length === 0) return err(ctx, '#DIV/0!'); var total = 0;
    for (var i = 0; i < ns.length; i++) total += ns[i];
    return total / ns.length;
  }, 1, Infinity, 'AVERAGE(數字1, ...) — 計算算術平均值');
  reg('MIN', function (args, ctx) { var ns = collectNumbers(ctx, args);
    if (isErr(ctx, ns)) return ns; if (ns.length === 0) return 0;
    return Math.min.apply(null, ns);
  }, 1, Infinity, 'MIN(數字1, ...) — 傳回最小值');
  reg('MAX', function (args, ctx) { var ns = collectNumbers(ctx, args);
    if (isErr(ctx, ns)) return ns; if (ns.length === 0) return 0;
    return Math.max.apply(null, ns);
  }, 1, Infinity, 'MAX(數字1, ...) — 傳回最大值');
  reg('PRODUCT', function (args, ctx) { var ns = collectNumbers(ctx, args);
    if (isErr(ctx, ns)) return ns; if (ns.length === 0) return 0;
    var p = 1; for (var i = 0; i < ns.length; i++) p *= ns[i];
    return p;
  }, 1, Infinity, 'PRODUCT(數字1, ...) — 將所有數字相乘');
  reg('COUNT', function (args, ctx) { var count = 0;
    for (var i = 0; i < args.length; i++) { var a = args[i];
      if (isRange(a)) { var cells = flatCells(a);
        for (var j = 0; j < cells.length; j++) {
          if (typeof cells[j] === 'number') count++;
        }
      } else { if (isErr(ctx, a)) return a;
        if (a === null || a === undefined) continue;
        if (typeof a === 'number' || typeof a === 'boolean') count++;
        else if (typeof a === 'string' && typeof num(ctx, a) === 'number') count++;
      }
    }
    return count;
  }, 1, Infinity, 'COUNT(值1, ...) — 計算包含數字的儲存格個數');
  reg('COUNTA', function (args, ctx) { var count = 0;
    for (var i = 0; i < args.length; i++) { var a = args[i];
      if (isRange(a)) { var cells = flatCells(a);
        for (var j = 0; j < cells.length; j++) {
          if (cells[j] !== null && cells[j] !== undefined) count++;
        }
      } else { if (isErr(ctx, a)) return a;
        if (a !== null && a !== undefined) count++;
      }
    }
    return count;
  }, 1, Infinity, 'COUNTA(值1, ...) — 計算非空白儲存格個數');
  reg('COUNTBLANK', function (args, ctx) { var count = 0;
    for (var i = 0; i < args.length; i++) { var a = args[i];
      if (isRange(a)) { var cells = flatCells(a);
        for (var j = 0; j < cells.length; j++) {
          if (cells[j] === null || cells[j] === undefined || cells[j] === '') count++;
        }
      } else { if (isErr(ctx, a)) return a;
        if (a === null || a === undefined || a === '') count++;
      }
    }
    return count;
  }, 1, Infinity, 'COUNTBLANK(範圍) — 計算空白儲存格個數');
  // Round half away from zero at the given decimal position; the
  // toPrecision(15) pass makes ROUND(2.675,2)=2.68 despite binary floats.
  function roundTo(n, digits, mode) { var factor = Math.pow(10, digits);
    var scaled = parseFloat((Math.abs(n) * factor).toPrecision(15)); var r;
    if (mode === 'up') r = Math.ceil(scaled);
    else if (mode === 'down') r = Math.floor(scaled);
    else r = Math.round(scaled); var result = (n < 0 ? -r : r) / factor;
    return result === 0 ? 0 : result;
  }
  function roundingFn(mode) { return function (args, ctx) {
      var ns = nums(ctx, args, 2); if (isErr(ctx, ns)) return ns;
      return roundTo(ns[0], Math.trunc(ns[1]), mode);
    };
  }
  reg('ROUND', roundingFn('nearest'), 2, 2, 'ROUND(數字, 小數位數) — 四捨五入至指定位數');
  reg('ROUNDUP', roundingFn('up'), 2, 2, 'ROUNDUP(數字, 小數位數) — 無條件進位至指定位數');
  reg('ROUNDDOWN', roundingFn('down'), 2, 2,
    'ROUNDDOWN(數字, 小數位數) — 無條件捨去至指定位數');
  unary('ABS', Math.abs, 'ABS(數字) — 絕對值');
  unary('SQRT', Math.sqrt, 'SQRT(數字) — 平方根',
    function (n) { return n < 0 ? '#NUM!' : null; });
  unary('EXP', Math.exp, 'EXP(數字) — e 的指定次方');
  unary('LN', Math.log, 'LN(數字) — 自然對數',
    function (n) { return n <= 0 ? '#NUM!' : null; });
  unary('LOG10', function (n) { return Math.log10(n); },
    'LOG10(數字) — 以 10 為底的對數', function (n) { return n <= 0 ? '#NUM!' : null; });
  unary('SIN', Math.sin, 'SIN(角度) — 正弦值（弧度）');
  unary('COS', Math.cos, 'COS(角度) — 餘弦值（弧度）');
  unary('TAN', Math.tan, 'TAN(角度) — 正切值（弧度）');
  unary('ASIN', Math.asin, 'ASIN(數字) — 反正弦值（弧度）',
    function (n) { return (n < -1 || n > 1) ? '#NUM!' : null; });
  unary('ACOS', Math.acos, 'ACOS(數字) — 反餘弦值（弧度）',
    function (n) { return (n < -1 || n > 1) ? '#NUM!' : null; });
  unary('ATAN', Math.atan, 'ATAN(數字) — 反正切值（弧度）');
  unary('DEGREES', function (n) { return n * 180 / Math.PI; },
    'DEGREES(弧度) — 將弧度轉換為角度');
  unary('RADIANS', function (n) { return n * Math.PI / 180; },
    'RADIANS(角度) — 將角度轉換為弧度');
  unary('INT', Math.floor, 'INT(數字) — 向下取整至最接近的整數');
  unary('SIGN', function (n) { return n > 0 ? 1 : (n < 0 ? -1 : 0); },
    'SIGN(數字) — 傳回數字的正負號（1、0 或 -1）');
  unary('EVEN', function (n) { var r = Math.ceil(Math.abs(n) / 2) * 2;
    return n < 0 ? -r : r;
  }, 'EVEN(數字) — 向上捨入至最接近的偶數');
  unary('ODD', function (n) { if (n === 0) return 1;
    var r = Math.ceil((Math.abs(n) - 1) / 2) * 2 + 1; return n < 0 ? -r : r;
  }, 'ODD(數字) — 向上捨入至最接近的奇數');
  reg('POWER', function (args, ctx) { var ns = nums(ctx, args, 2);
    if (isErr(ctx, ns)) return ns;
    if (ns[0] === 0 && ns[1] <= 0) return err(ctx, '#NUM!');
    var r = Math.pow(ns[0], ns[1]);
    if (isNaN(r) || !isFinite(r)) return err(ctx, '#NUM!'); return r;
  }, 2, 2, 'POWER(底數, 指數) — 計算次方');
  reg('MOD', function (args, ctx) { var ns = nums(ctx, args, 2);
    if (isErr(ctx, ns)) return ns; if (ns[1] === 0) return err(ctx, '#DIV/0!');
    return ns[0] - ns[1] * Math.floor(ns[0] / ns[1]);
  }, 2, 2, 'MOD(被除數, 除數) — 傳回除法的餘數');
  reg('TRUNC', function (args, ctx) { var n = num(ctx, args[0]);
    if (isErr(ctx, n)) return n; var digits = 0;
    if (args.length > 1) { var d = num(ctx, args[1]);
      if (isErr(ctx, d)) return d; digits = Math.trunc(d);
    }
    return roundTo(n, digits, 'down');
  }, 1, 2, 'TRUNC(數字, [小數位數]) — 截斷小數部分'); function floorCeil(isFloor) {
    return function (args, ctx) { var n = num(ctx, args[0]);
      if (isErr(ctx, n)) return n; var sig = 1;
      if (args.length > 1) { var s = num(ctx, args[1]);
        if (isErr(ctx, s)) return s; sig = s;
      }
      if (sig === 0) return err(ctx, '#DIV/0!'); var q = n / sig;
      var r = (isFloor ? Math.floor(q) : Math.ceil(q)) * sig;
      return parseFloat(r.toPrecision(15));
    };
  }
  reg('FLOOR', floorCeil(true), 1, 2, 'FLOOR(數字, [倍數]) — 向下捨入至指定倍數');
  reg('CEILING', floorCeil(false), 1, 2, 'CEILING(數字, [倍數]) — 向上捨入至指定倍數');
  reg('MROUND', function (args, ctx) { var ns = nums(ctx, args, 2);
    if (isErr(ctx, ns)) return ns; if (ns[1] === 0) return 0;
    if ((ns[0] < 0) !== (ns[1] < 0)) return err(ctx, '#NUM!');
    var r = Math.round(Math.abs(ns[0] / ns[1])) * Math.abs(ns[1]);
    return ns[0] < 0 ? -r : r;
  }, 2, 2, 'MROUND(數字, 倍數) — 捨入至最接近的指定倍數');
  reg('LOG', function (args, ctx) { var n = num(ctx, args[0]);
    if (isErr(ctx, n)) return n; var base = 10;
    if (args.length > 1) { var b = num(ctx, args[1]);
      if (isErr(ctx, b)) return b; base = b;
    }
    if (n <= 0 || base <= 0) return err(ctx, '#NUM!');
    if (base === 1) return err(ctx, '#DIV/0!');
    return Math.log(n) / Math.log(base);
  }, 1, 2, 'LOG(數字, [底數]) — 計算指定底數的對數');
  reg('ATAN2', function (args, ctx) { var ns = nums(ctx, args, 2);
    if (isErr(ctx, ns)) return ns;
    if (ns[0] === 0 && ns[1] === 0) return err(ctx, '#DIV/0!');
    return Math.atan2(ns[1], ns[0]); // Excel order is ATAN2(x, y)
  }, 2, 2, 'ATAN2(x座標, y座標) — 傳回反正切值（弧度）');
  reg('PI', function () { return Math.PI; }, 0, 0, 'PI() — 圓周率 π 的值');
  reg('RAND', function () { return Math.random(); }, 0, 0, 'RAND() — 傳回 0 到 1 之間的隨機數', { volatile: true });
  reg('RANDBETWEEN', function (args, ctx) { var ns = nums(ctx, args, 2);
    if (isErr(ctx, ns)) return ns;
    var lo = Math.ceil(ns[0]), hi = Math.floor(ns[1]);
    if (lo > hi) return err(ctx, '#NUM!');
    return lo + Math.floor(Math.random() * (hi - lo + 1));
  }, 2, 2, 'RANDBETWEEN(下限, 上限) — 傳回範圍內的隨機整數', { volatile: true });
  reg('FACT', function (args, ctx) { var n = num(ctx, args[0]);
    if (isErr(ctx, n)) return n; n = Math.trunc(n);
    if (n < 0 || n > 170) return err(ctx, '#NUM!'); var r = 1;
    for (var i = 2; i <= n; i++) r *= i; return r;
  }, 1, 1, 'FACT(數字) — 計算階乘'); function gcd2(a, b) {
    a = Math.abs(a); b = Math.abs(b); while (b) { var t = a % b; a = b; b = t; }
    return a;
  }
  reg('GCD', function (args, ctx) { var ns = collectNumbers(ctx, args);
    if (isErr(ctx, ns)) return ns;
    if (ns.length === 0) return err(ctx, '#VALUE!'); var g = 0;
    for (var i = 0; i < ns.length; i++) g = gcd2(g, Math.trunc(ns[i]));
    return g;
  }, 1, Infinity, 'GCD(數字1, ...) — 最大公因數');
  reg('LCM', function (args, ctx) { var ns = collectNumbers(ctx, args);
    if (isErr(ctx, ns)) return ns;
    if (ns.length === 0) return err(ctx, '#VALUE!'); var l = 1;
    for (var i = 0; i < ns.length; i++) { var v = Math.abs(Math.trunc(ns[i]));
      if (v === 0) return 0; l = l / gcd2(l, v) * v;
      if (!isFinite(l)) return err(ctx, '#NUM!');
    }
    return l;
  }, 1, Infinity, 'LCM(數字1, ...) — 最小公倍數');
  reg('SUMPRODUCT', function (args, ctx) { var mats = args.map(matrix);
    var rows = mats[0].length, cols = mats[0][0].length;
    for (var k = 0; k < mats.length; k++) {
      if (mats[k].length !== rows || mats[k][0].length !== cols) {
        return err(ctx, '#VALUE!');
      }
    }
    var total = 0; for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) { var prod = 1;
        for (var m = 0; m < mats.length; m++) { var v = mats[m][r][c];
          if (isErr(ctx, v)) return v;
          // Non-numeric entries count as zero, per Excel.
          prod *= (typeof v === 'number' && !isNaN(v)) ? v : 0;
        }
        total += prod;
      }
    }
    return total;
  }, 1, Infinity, 'SUMPRODUCT(陣列1, ...) — 對應元素相乘後加總');

  /* ---------------- criteria aggregates ---------------- */
  // Extract a value range reshaped to the criteria range's dimensions
  // (Excel SUMIF/AVERAGEIF resize the sum range from its top-left cell).
  function resizedCells(valueArg, critArg) { var crit = matrix(critArg);
    var rows = crit.length, cols = crit[0].length; var vals = matrix(valueArg);
    var out = []; for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        out.push(vals[r] && c < vals[r].length ? vals[r][c] : null);
      }
    }
    return out;
  }
  // Parse (range, criteria) pairs starting at args[start].
  // Returns { ranges: [flatCells...], criteria: [...], length } or error.
  function criteriaPairs(ctx, args, start) {
    var ranges = [], criteria = [], length = -1;
    for (var i = start; i + 1 < args.length; i += 2) {
      var cells = flatCells(args[i]); if (length === -1) length = cells.length;
      else if (cells.length !== length) return err(ctx, '#VALUE!');
      var crit = scalarVal(ctx, args[i + 1]); if (isErr(ctx, crit)) return crit;
      ranges.push(cells); criteria.push(crit);
    }
    if (ranges.length === 0) return err(ctx, '#VALUE!');
    return { ranges: ranges, criteria: criteria, length: length };
  }
  // Does position i satisfy every criteria pair? true/false or error.
  function passesAll(ctx, pairs, i) {
    for (var k = 0; k < pairs.ranges.length; k++) {
      var m = matchCrit(ctx, pairs.ranges[k][i], pairs.criteria[k]);
      if (isErr(ctx, m)) return m; if (!m) return false;
    }
    return true;
  }
  // Shared engine for SUMIFS / AVERAGEIFS / COUNTIFS.
  function criteriaAggregate(ctx, mode, valueCells, pairs) {
    var sum = 0, count = 0; for (var i = 0; i < pairs.length; i++) {
      var pass = passesAll(ctx, pairs, i); if (isErr(ctx, pass)) return pass;
      if (!pass) continue; if (mode === 'count') { count++; continue; }
      var v = valueCells[i]; if (isErr(ctx, v)) return v;
      if (typeof v === 'number' && !isNaN(v)) { sum += v; count++; }
    }
    if (mode === 'count') return count; if (mode === 'average') {
      return count === 0 ? err(ctx, '#DIV/0!') : sum / count;
    }
    return sum;
  }
  reg('COUNTIF', function (args, ctx) { var pairs = criteriaPairs(ctx, args, 0);
    if (isErr(ctx, pairs)) return pairs;
    return criteriaAggregate(ctx, 'count', null, pairs);
  }, 2, 2, 'COUNTIF(範圍, 條件) — 計算符合條件的儲存格個數');
  reg('COUNTIFS', function (args, ctx) {
    if (args.length % 2 !== 0) return err(ctx, '#VALUE!');
    var pairs = criteriaPairs(ctx, args, 0);
    if (isErr(ctx, pairs)) return pairs;
    return criteriaAggregate(ctx, 'count', null, pairs);
  }, 2, Infinity, 'COUNTIFS(範圍1, 條件1, ...) — 計算符合多個條件的個數');
  reg('SUMIF', function (args, ctx) {
    var pairs = criteriaPairs(ctx, [args[0], args[1]], 0);
    if (isErr(ctx, pairs)) return pairs; var valueCells = args.length > 2
      ? resizedCells(args[2], args[0])
      : flatCells(args[0]);
    return criteriaAggregate(ctx, 'sum', valueCells, pairs);
  }, 2, 3, 'SUMIF(範圍, 條件, [加總範圍]) — 加總符合條件的儲存格');
  reg('SUMIFS', function (args, ctx) {
    if (args.length % 2 === 0) return err(ctx, '#VALUE!');
    var pairs = criteriaPairs(ctx, args, 1);
    if (isErr(ctx, pairs)) return pairs; var valueCells = flatCells(args[0]);
    if (valueCells.length !== pairs.length) return err(ctx, '#VALUE!');
    return criteriaAggregate(ctx, 'sum', valueCells, pairs);
  }, 3, Infinity, 'SUMIFS(加總範圍, 範圍1, 條件1, ...) — 依多個條件加總');
  reg('AVERAGEIF', function (args, ctx) {
    var pairs = criteriaPairs(ctx, [args[0], args[1]], 0);
    if (isErr(ctx, pairs)) return pairs; var valueCells = args.length > 2
      ? resizedCells(args[2], args[0])
      : flatCells(args[0]);
    return criteriaAggregate(ctx, 'average', valueCells, pairs);
  }, 2, 3, 'AVERAGEIF(範圍, 條件, [平均範圍]) — 計算符合條件的平均值');
  reg('AVERAGEIFS', function (args, ctx) {
    if (args.length % 2 === 0) return err(ctx, '#VALUE!');
    var pairs = criteriaPairs(ctx, args, 1);
    if (isErr(ctx, pairs)) return pairs; var valueCells = flatCells(args[0]);
    if (valueCells.length !== pairs.length) return err(ctx, '#VALUE!');
    return criteriaAggregate(ctx, 'average', valueCells, pairs);
  }, 3, Infinity, 'AVERAGEIFS(平均範圍, 範圍1, 條件1, ...) — 依多個條件求平均');

  /* ============================ STATISTICS ============================ */
  function sortedNumbers(ctx, args) { var ns = collectNumbers(ctx, args);
    if (isErr(ctx, ns)) return ns;
    return ns.slice().sort(function (a, b) { return a - b; });
  }
  // Inclusive percentile with linear interpolation (Excel PERCENTILE.INC).
  function percentileOf(sorted, k) { var n = sorted.length;
    if (n === 1) return sorted[0]; var rank = k * (n - 1);
    var lo = Math.floor(rank), hi = Math.ceil(rank);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
  }
  reg('MEDIAN', function (args, ctx) { var ns = sortedNumbers(ctx, args);
    if (isErr(ctx, ns)) return ns;
    if (ns.length === 0) return err(ctx, '#NUM!'); return percentileOf(ns, 0.5);
  }, 1, Infinity, 'MEDIAN(數字1, ...) — 傳回中位數');
  reg('MODE', function (args, ctx) { var ns = collectNumbers(ctx, args);
    if (isErr(ctx, ns)) return ns; var freq = {}, best = null, bestCount = 1;
    for (var i = 0; i < ns.length; i++) { var key = String(ns[i]);
      freq[key] = (freq[key] || 0) + 1;
      if (freq[key] > bestCount) { bestCount = freq[key]; best = ns[i]; }
    }
    // No repeated value -> #N/A. Ties keep the value that first reached
    // the highest frequency in data order.
    return best === null ? err(ctx, '#N/A') : best;
  }, 1, Infinity, 'MODE(數字1, ...) — 傳回出現次數最多的值');
  function varianceOf(ns, sample) { var n = ns.length;
    var mean = 0, i; for (i = 0; i < n; i++) mean += ns[i];
    mean /= n; var ss = 0;
    for (i = 0; i < n; i++) ss += (ns[i] - mean) * (ns[i] - mean);
    return ss / (sample ? n - 1 : n);
  }
  function dispersion(sample, isStdev) { return function (args, ctx) {
      var ns = collectNumbers(ctx, args); if (isErr(ctx, ns)) return ns;
      if (ns.length === 0 || (sample && ns.length < 2)) {
        return err(ctx, '#DIV/0!');
      }
      var v = varianceOf(ns, sample); return isStdev ? Math.sqrt(v) : v;
    };
  }
  reg('STDEV', dispersion(true, true), 1, Infinity,
    'STDEV(數字1, ...) — 樣本標準差（n-1）');
  reg('STDEVP', dispersion(false, true), 1, Infinity,
    'STDEVP(數字1, ...) — 母體標準差（n）');
  reg('VAR', dispersion(true, false), 1, Infinity,
    'VAR(數字1, ...) — 樣本變異數（n-1）');
  reg('VARP', dispersion(false, false), 1, Infinity,
    'VARP(數字1, ...) — 母體變異數（n）');
  reg('PERCENTILE', function (args, ctx) { var k = num(ctx, args[1]);
    if (isErr(ctx, k)) return k; if (k < 0 || k > 1) return err(ctx, '#NUM!');
    var ns = sortedNumbers(ctx, [args[0]]); if (isErr(ctx, ns)) return ns;
    if (ns.length === 0) return err(ctx, '#NUM!'); return percentileOf(ns, k);
  }, 2, 2, 'PERCENTILE(陣列, k) — 第 k 百分位數（線性插值）');
  reg('QUARTILE', function (args, ctx) { var q = num(ctx, args[1]);
    if (isErr(ctx, q)) return q; q = Math.trunc(q);
    if (q < 0 || q > 4) return err(ctx, '#NUM!');
    var ns = sortedNumbers(ctx, [args[0]]); if (isErr(ctx, ns)) return ns;
    if (ns.length === 0) return err(ctx, '#NUM!');
    return percentileOf(ns, q / 4);
  }, 2, 2, 'QUARTILE(陣列, 四分位數) — 傳回四分位數（0 至 4）'); function largeSmall(isLarge) {
    return function (args, ctx) { var k = num(ctx, args[1]);
      if (isErr(ctx, k)) return k; k = Math.trunc(k);
      var ns = sortedNumbers(ctx, [args[0]]); if (isErr(ctx, ns)) return ns;
      if (k < 1 || k > ns.length) return err(ctx, '#NUM!');
      return isLarge ? ns[ns.length - k] : ns[k - 1];
    };
  }
  reg('LARGE', largeSmall(true), 2, 2, 'LARGE(陣列, k) — 傳回第 k 大的值');
  reg('SMALL', largeSmall(false), 2, 2, 'SMALL(陣列, k) — 傳回第 k 小的值');
  reg('RANK', function (args, ctx) { var n = num(ctx, args[0]);
    if (isErr(ctx, n)) return n; var order = 0;
    if (args.length > 2) { var o = num(ctx, args[2]);
      if (isErr(ctx, o)) return o; order = o;
    }
    var ns = collectNumbers(ctx, [args[1]]); if (isErr(ctx, ns)) return ns;
    var rank = 1; for (var i = 0; i < ns.length; i++) {
      if (order === 0 ? ns[i] > n : ns[i] < n) rank++;
    }
    return rank;
  }, 2, 3, 'RANK(數字, 範圍, [順序]) — 傳回數字在範圍中的排名');
  // Paired numeric data for regression/correlation: pairs where either
  // side is not a number are dropped; size mismatch is #N/A.
  function pairedData(ctx, argA, argB) {
    var a = flatCells(argA), b = flatCells(argB);
    if (a.length !== b.length) return err(ctx, '#N/A'); var xs = [], ys = [];
    for (var i = 0; i < a.length; i++) { if (isErr(ctx, a[i])) return a[i];
      if (isErr(ctx, b[i])) return b[i];
      if (typeof a[i] === 'number' && typeof b[i] === 'number') {
        xs.push(a[i]); ys.push(b[i]);
      }
    }
    return { xs: xs, ys: ys };
  }
  function regression(ctx, yArg, xArg) {
    var pairs = pairedData(ctx, yArg, xArg);
    if (isErr(ctx, pairs)) return pairs;
    var ys = pairs.xs, xs = pairs.ys, n = xs.length;
    if (n === 0) return err(ctx, '#DIV/0!'); var mx = 0, my = 0, i;
    for (i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
    mx /= n; my /= n; var sxx = 0, syy = 0, sxy = 0;
    for (i = 0; i < n; i++) { sxx += (xs[i] - mx) * (xs[i] - mx);
      syy += (ys[i] - my) * (ys[i] - my); sxy += (xs[i] - mx) * (ys[i] - my);
    }
    return { n: n, mx: mx, my: my, sxx: sxx, syy: syy, sxy: sxy };
  }
  reg('CORREL', function (args, ctx) {
    var r = regression(ctx, args[0], args[1]); if (isErr(ctx, r)) return r;
    if (r.sxx === 0 || r.syy === 0) return err(ctx, '#DIV/0!');
    return r.sxy / Math.sqrt(r.sxx * r.syy);
  }, 2, 2, 'CORREL(陣列1, 陣列2) — 傳回兩組資料的相關係數');
  reg('SLOPE', function (args, ctx) { var r = regression(ctx, args[0], args[1]);
    if (isErr(ctx, r)) return r; if (r.sxx === 0) return err(ctx, '#DIV/0!');
    return r.sxy / r.sxx;
  }, 2, 2, 'SLOPE(已知y, 已知x) — 線性迴歸線的斜率');
  reg('INTERCEPT', function (args, ctx) {
    var r = regression(ctx, args[0], args[1]); if (isErr(ctx, r)) return r;
    if (r.sxx === 0) return err(ctx, '#DIV/0!');
    return r.my - (r.sxy / r.sxx) * r.mx;
  }, 2, 2, 'INTERCEPT(已知y, 已知x) — 線性迴歸線的截距');
  reg('RSQ', function (args, ctx) { var r = regression(ctx, args[0], args[1]);
    if (isErr(ctx, r)) return r;
    if (r.sxx === 0 || r.syy === 0) return err(ctx, '#DIV/0!');
    var corr = r.sxy / Math.sqrt(r.sxx * r.syy); return corr * corr;
  }, 2, 2, 'RSQ(已知y, 已知x) — 傳回判定係數 R 平方');
  reg('FORECAST', function (args, ctx) { var x = num(ctx, args[0]);
    if (isErr(ctx, x)) return x; var r = regression(ctx, args[1], args[2]);
    if (isErr(ctx, r)) return r; if (r.sxx === 0) return err(ctx, '#DIV/0!');
    var slope = r.sxy / r.sxx; return r.my + slope * (x - r.mx);
  }, 3, 3, 'FORECAST(x, 已知y, 已知x) — 以線性迴歸預測 y 值');

  /* ============================ TEXT ============================ */
  // Text argument + optional count, shared by LEFT/RIGHT.
  function textAndCount(ctx, args, defaultCount) {
    var t = textVal(ctx, args[0]); if (isErr(ctx, t)) return t;
    var n = defaultCount; if (args.length > 1) {
      var v = num(ctx, args[1]); if (isErr(ctx, v)) return v;
      n = Math.trunc(v);
    }
    if (n < 0) return err(ctx, '#VALUE!'); return { text: t, count: n };
  }
  reg('LEFT', function (args, ctx) { var a = textAndCount(ctx, args, 1);
    if (isErr(ctx, a)) return a; return a.text.slice(0, a.count);
  }, 1, 2, 'LEFT(文字, [字元數]) — 傳回左側指定字元數');
  reg('RIGHT', function (args, ctx) { var a = textAndCount(ctx, args, 1);
    if (isErr(ctx, a)) return a;
    return a.count === 0 ? '' : a.text.slice(-a.count);
  }, 1, 2, 'RIGHT(文字, [字元數]) — 傳回右側指定字元數');
  reg('MID', function (args, ctx) { var t = textVal(ctx, args[0]);
    if (isErr(ctx, t)) return t; var ns = nums(ctx, [args[1], args[2]], 2);
    if (isErr(ctx, ns)) return ns;
    var start = Math.trunc(ns[0]), count = Math.trunc(ns[1]);
    if (start < 1 || count < 0) return err(ctx, '#VALUE!');
    return t.slice(start - 1, start - 1 + count);
  }, 3, 3, 'MID(文字, 起始位置, 字元數) — 傳回中間指定字元');
  reg('LEN', function (args, ctx) { var t = textVal(ctx, args[0]);
    if (isErr(ctx, t)) return t; return t.length;
  }, 1, 1, 'LEN(文字) — 傳回字元數'); function textTransform(name, func, desc) {
    reg(name, function (args, ctx) { var t = textVal(ctx, args[0]);
      if (isErr(ctx, t)) return t; return func(t);
    }, 1, 1, desc);
  }
  textTransform('UPPER', function (t) { return t.toUpperCase(); },
    'UPPER(文字) — 將文字轉換為大寫');
  textTransform('LOWER', function (t) { return t.toLowerCase(); },
    'LOWER(文字) — 將文字轉換為小寫');
  textTransform('PROPER', function (t) { var out = '', prevIsLetter = false;
    for (var i = 0; i < t.length; i++) { var ch = t[i];
      var isLetter = /[A-Za-zÀ-ÖØ-öø-ÿ]/.test(ch);
      if (isLetter) out += prevIsLetter ? ch.toLowerCase() : ch.toUpperCase();
      else out += ch; prevIsLetter = isLetter;
    }
    return out;
  }, 'PROPER(文字) — 將每個單字的第一個字母大寫');
  textTransform('TRIM', function (t) {
    return t.replace(/ +/g, ' ').replace(/^ | $/g, '');
  }, 'TRIM(文字) — 移除多餘空格');
  reg('CONCAT', function (args, ctx) { var cells = flatValues(ctx, args);
    var out = ''; for (var i = 0; i < cells.length; i++) {
      var t = textVal(ctx, cells[i]); if (isErr(ctx, t)) return t;
      out += t;
    }
    return out;
  }, 1, Infinity, 'CONCAT(文字1, ...) — 將多段文字或範圍串連');
  reg('CONCATENATE', function (args, ctx) { var cells = flatValues(ctx, args);
    var out = ''; for (var i = 0; i < cells.length; i++) {
      var t = textVal(ctx, cells[i]); if (isErr(ctx, t)) return t;
      out += t;
    }
    return out;
  }, 1, Infinity, 'CONCATENATE(文字1, ...) — 將多段文字串連');
  reg('TEXTJOIN', function (args, ctx) {
    // Delimiter may itself be a range; multiple delimiters cycle.
    var delims = []; var delimCells = flatCells(args[0]);
    for (var d = 0; d < delimCells.length; d++) {
      var dt = textVal(ctx, delimCells[d]); if (isErr(ctx, dt)) return dt;
      delims.push(dt);
    }
    if (delims.length === 0) delims = [''];
    var ignoreEmpty = boolVal(ctx, args[1]);
    if (isErr(ctx, ignoreEmpty)) return ignoreEmpty; var parts = [];
    for (var i = 2; i < args.length; i++) { var cells = flatCells(args[i]);
      for (var j = 0; j < cells.length; j++) {
        if (isErr(ctx, cells[j])) return cells[j];
        var t = textVal(ctx, cells[j]); if (isErr(ctx, t)) return t;
        if (ignoreEmpty && t === '') continue; parts.push(t);
      }
    }
    var out = ''; for (var p = 0; p < parts.length; p++) {
      if (p > 0) out += delims[(p - 1) % delims.length]; out += parts[p];
    }
    return out;
  }, 3, Infinity, 'TEXTJOIN(分隔符, 忽略空白, 文字1, ...) — 以分隔符串連文字');
  // Shared FIND/SEARCH: start position is 1-based.
  function findText(ctx, args, useWildcards) {
    var needle = textVal(ctx, args[0]); if (isErr(ctx, needle)) return needle;
    var hay = textVal(ctx, args[1]); if (isErr(ctx, hay)) return hay;
    var start = 1; if (args.length > 2) {
      var s = num(ctx, args[2]); if (isErr(ctx, s)) return s;
      start = Math.trunc(s);
    }
    if (start < 1 || start > hay.length + 1) return err(ctx, '#VALUE!');
    if (needle === '') return start; var sub = hay.slice(start - 1);
    if (useWildcards) { var m = wildcardRegex(needle, false).exec(sub);
      return m ? start + m.index : err(ctx, '#VALUE!');
    }
    var idx = sub.indexOf(needle);
    return idx === -1 ? err(ctx, '#VALUE!') : start + idx;
  }
  reg('FIND', function (args, ctx) { return findText(ctx, args, false); },
    2, 3, 'FIND(尋找文字, 來源文字, [起始位置]) — 尋找文字位置（區分大小寫）');
  reg('SEARCH', function (args, ctx) { return findText(ctx, args, true); },
    2, 3, 'SEARCH(尋找文字, 來源文字, [起始位置]) — 尋找文字位置（支援萬用字元）');
  reg('REPLACE', function (args, ctx) { var t = textVal(ctx, args[0]);
    if (isErr(ctx, t)) return t; var ns = nums(ctx, [args[1], args[2]], 2);
    if (isErr(ctx, ns)) return ns; var replacement = textVal(ctx, args[3]);
    if (isErr(ctx, replacement)) return replacement;
    var start = Math.trunc(ns[0]), count = Math.trunc(ns[1]);
    if (start < 1 || count < 0) return err(ctx, '#VALUE!');
    return t.slice(0, start - 1) + replacement + t.slice(start - 1 + count);
  }, 4, 4, 'REPLACE(文字, 起始位置, 字元數, 新文字) — 以位置取代字元');
  reg('SUBSTITUTE', function (args, ctx) { var t = textVal(ctx, args[0]);
    if (isErr(ctx, t)) return t; var oldText = textVal(ctx, args[1]);
    if (isErr(ctx, oldText)) return oldText;
    var newText = textVal(ctx, args[2]);
    if (isErr(ctx, newText)) return newText; if (oldText === '') return t;
    var instance = null; if (args.length > 3) {
      var v = num(ctx, args[3]); if (isErr(ctx, v)) return v;
      instance = Math.trunc(v); if (instance < 1) return err(ctx, '#VALUE!');
    }
    if (instance === null) return t.split(oldText).join(newText);
    var idx = -1, from = 0; for (var k = 0; k < instance; k++) {
      idx = t.indexOf(oldText, from); if (idx === -1) return t;
      from = idx + oldText.length;
    }
    return t.slice(0, idx) + newText + t.slice(idx + oldText.length);
  }, 3, 4, 'SUBSTITUTE(文字, 舊文字, 新文字, [第幾次]) — 取代指定文字');
  reg('REPT', function (args, ctx) { var t = textVal(ctx, args[0]);
    if (isErr(ctx, t)) return t; var n = num(ctx, args[1]);
    if (isErr(ctx, n)) return n; n = Math.trunc(n);
    if (n < 0 || t.length * n > 32767) return err(ctx, '#VALUE!'); var out = '';
    for (var i = 0; i < n; i++) out += t; return out;
  }, 2, 2, 'REPT(文字, 次數) — 重複顯示文字');
  reg('CHAR', function (args, ctx) { var n = num(ctx, args[0]);
    if (isErr(ctx, n)) return n; n = Math.trunc(n);
    if (n < 1 || n > 255) return err(ctx, '#VALUE!');
    return String.fromCharCode(n);
  }, 1, 1, 'CHAR(數字) — 傳回數字對應的字元');
  reg('CODE', function (args, ctx) { var t = textVal(ctx, args[0]);
    if (isErr(ctx, t)) return t; if (t === '') return err(ctx, '#VALUE!');
    return t.charCodeAt(0);
  }, 1, 1, 'CODE(文字) — 傳回第一個字元的代碼');
  reg('EXACT', function (args, ctx) { var a = textVal(ctx, args[0]);
    if (isErr(ctx, a)) return a; var b = textVal(ctx, args[1]);
    if (isErr(ctx, b)) return b; return a === b;
  }, 2, 2, 'EXACT(文字1, 文字2) — 比較兩段文字是否完全相同');
  reg('VALUE', function (args, ctx) { var v = scalarVal(ctx, args[0]);
    if (isErr(ctx, v)) return v; if (typeof v === 'number') return v;
    if (typeof v !== 'string') return err(ctx, '#VALUE!'); var t = v.trim();
    if (t === '') return err(ctx, '#VALUE!');
    var asDate = parseDateString(ctx, t); if (asDate !== null) return asDate;
    var negative = false;
    if (/^\(.*\)$/.test(t)) { negative = true; t = t.slice(1, -1).trim(); }
    t = t.replace(/[$€£¥,]/g, '').trim(); var percent = false;
    if (/%$/.test(t)) { percent = true; t = t.slice(0, -1).trim(); }
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(t)) {
      return err(ctx, '#VALUE!');
    }
    var result = parseFloat(t); if (percent) result /= 100;
    return negative ? -result : result;
  }, 1, 1, 'VALUE(文字) — 將文字轉換為數字');

  /* ---- TEXT(value, format): basic Excel format codes ---- */
  var MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                     'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June',
                    'July', 'August', 'September', 'October', 'November',
                    'December'];
  // Split a format into ;-separated sections, respecting quoted literals.
  function formatSections(format) {
    var sections = [], current = '', inQuote = false;
    for (var i = 0; i < format.length; i++) { var ch = format[i];
      if (ch === '"') inQuote = !inQuote;
      if (ch === ';' && !inQuote) { sections.push(current); current = ''; }
      else current += ch;
    }
    sections.push(current); return sections;
  }
  function unquoteFormat(s) {
    return s.replace(/"([^"]*)"/g, '$1').replace(/\\(.)/g, '$1');
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function formatDateTime(ctx, serial, format) {
    if (serial < 0) return err(ctx, '#NUM!');
    var parts = dateParts(ctx, serial); var frac = serial - Math.floor(serial);
    var totalSeconds = Math.round(frac * 86400);
    if (totalSeconds >= 86400) totalSeconds -= 86400;
    var hh = Math.floor(totalSeconds / 3600);
    var mm = Math.floor((totalSeconds % 3600) / 60); var ss = totalSeconds % 60;
    var hasHour = /h/i.test(format.replace(/"[^"]*"/g, ''));
    var ampm = /AM\/PM/i.test(format);
    var hour12 = hh % 12 === 0 ? 12 : hh % 12; var out = '', i = 0;
    while (i < format.length) { var rest = format.slice(i);
      var m; if (format[i] === '"') {
        var end = format.indexOf('"', i + 1);
        if (end === -1) end = format.length; out += format.slice(i + 1, end);
        i = end + 1;
      } else if ((m = /^yyyy/i.exec(rest))) { out += String(parts.year); i += 4;
      } else if ((m = /^yy/i.exec(rest))) {
        out += pad2(parts.year % 100); i += 2;
      } else if ((m = /^mmmm/i.exec(rest))) {
        out += MONTH_LONG[parts.month - 1]; i += 4;
      } else if ((m = /^mmm/i.exec(rest))) {
        out += MONTH_SHORT[parts.month - 1]; i += 3;
      } else if ((m = /^mm/i.exec(rest))) {
        // mm is minutes when the format also has hours, else month.
        out += pad2(hasHour ? mm : parts.month); i += 2;
      } else if ((m = /^m/i.exec(rest))) {
        out += String(hasHour ? mm : parts.month); i += 1;
      } else if ((m = /^dd/i.exec(rest))) { out += pad2(parts.day); i += 2;
      } else if ((m = /^d/i.exec(rest))) { out += String(parts.day); i += 1;
      } else if ((m = /^hh/i.exec(rest))) {
        out += pad2(ampm ? hour12 : hh); i += 2;
      } else if ((m = /^h/i.exec(rest))) {
        out += String(ampm ? hour12 : hh); i += 1;
      } else if ((m = /^ss/i.exec(rest))) { out += pad2(ss); i += 2;
      } else if ((m = /^s/i.exec(rest))) { out += String(ss); i += 1;
      } else if ((m = /^AM\/PM/i.exec(rest))) {
        out += hh < 12 ? 'AM' : 'PM'; i += 5;
      } else { out += format[i]; i += 1;
      }
    }
    return out;
  }
  function formatNumberSection(value, section) {
    var bare = section.replace(/"[^"]*"/g, '');
    if (/^general$/i.test(bare.trim())) return fmtGeneral(value);
    var pattern = /[#0][#0,]*(?:\.[0#]+)?(?:[eE][+-]0+)?/.exec(section);
    if (!pattern) return unquoteFormat(section); var pat = pattern[0];
    var prefix = unquoteFormat(section.slice(0, pattern.index));
    var suffix = unquoteFormat(section.slice(pattern.index + pat.length));
    var isPercent = section.indexOf('%') !== -1;
    var v = isPercent ? value * 100 : value; var body;
    if (/[eE]/.test(pat)) {
      var decimalsE = (pat.split('.')[1] || '').replace(/[^0#]/g, '').length;
      body = v.toExponential(decimalsE).replace('e', 'E');
    } else { var dotParts = pat.split('.');
      var decimals = dotParts.length > 1 ? dotParts[1].length : 0;
      var minIntDigits = (dotParts[0].match(/0/g) || []).length;
      var fixed = Math.abs(v).toFixed(decimals);
      var intPart = fixed.split('.')[0];
      var fracPart = decimals > 0 ? fixed.split('.')[1] : '';
      // Trailing # placeholders drop insignificant zeros.
      if (dotParts.length > 1) {
        var keep = dotParts[1].replace(/#+$/, '').length;
        while (fracPart.length > keep && fracPart.slice(-1) === '0') {
          fracPart = fracPart.slice(0, -1);
        }
      }
      while (intPart.length < minIntDigits) intPart = '0' + intPart;
      if (dotParts[0].indexOf(',') !== -1) {
        intPart = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      }
      body = intPart + (fracPart ? '.' + fracPart : '');
    }
    return prefix + body + suffix;
  }
  reg('TEXT', function (args, ctx) { var value = scalarVal(ctx, args[0]);
    if (isErr(ctx, value)) return value; var format = textVal(ctx, args[1]);
    if (isErr(ctx, format)) return format;
    var sections = formatSections(format); if (typeof value === 'string') {
      var textSection = sections.length > 3 ? sections[3] : sections[0];
      if (textSection.indexOf('@') !== -1) {
        return unquoteFormat(textSection.replace('@', value));
      }
      return value;
    }
    if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
    var n = num(ctx, value); if (isErr(ctx, n)) return n;
    var section, negative = false;
    if (n > 0 || sections.length === 1) section = sections[0];
    else if (n < 0) { section = sections[1]; negative = true; }
    else section = sections.length > 2 ? sections[2] : sections[0];
    var bare = section.replace(/"[^"]*"/g, '');
    var isDateFormat = /[yd]/i.test(bare) ||
      (/h/i.test(bare) && /[:m]/i.test(bare)) ||
      (/m/i.test(bare) && /[-/]/.test(bare)); var result;
    if (isDateFormat) { result = formatDateTime(ctx, n, section);
      if (isErr(ctx, result)) return result;
    } else { result = formatNumberSection(Math.abs(n), section);
      if (n < 0 && !negative) result = '-' + result;
    }
    return result;
  }, 2, 2, 'TEXT(值, 格式) — 依指定格式將值轉換為文字');

  /* ============================ LOGIC ============================ */
  reg('TRUE', function () { return true; }, 0, 0, 'TRUE() — 傳回邏輯值 TRUE');
  reg('FALSE', function () { return false; }, 0, 0, 'FALSE() — 傳回邏輯值 FALSE');
  reg('IF', function (args, ctx) { var cond = boolVal(ctx, args[0]());
    if (isErr(ctx, cond)) return cond; if (cond) return args[1]();
    return args.length > 2 ? args[2]() : false;
  }, 2, 3, 'IF(條件, 真值, [假值]) — 依條件傳回不同值', { lazy: true });
  reg('IFS', function (args, ctx) {
    if (args.length % 2 !== 0) return err(ctx, '#VALUE!');
    for (var i = 0; i < args.length; i += 2) {
      var cond = boolVal(ctx, args[i]()); if (isErr(ctx, cond)) return cond;
      if (cond) return args[i + 1]();
    }
    return err(ctx, '#N/A');
  }, 2, Infinity, 'IFS(條件1, 值1, ...) — 依序檢查多個條件', { lazy: true });
  function logicalAggregate(mode) { return function (args, ctx) {
      var vals = collectLogicals(ctx, args); if (isErr(ctx, vals)) return vals;
      if (vals.length === 0) return err(ctx, '#VALUE!'); var i, trueCount = 0;
      for (i = 0; i < vals.length; i++) if (vals[i]) trueCount++;
      if (mode === 'and') return trueCount === vals.length;
      if (mode === 'or') return trueCount > 0;
      return trueCount % 2 === 1; // xor
    };
  }
  reg('AND', logicalAggregate('and'), 1, Infinity,
    'AND(邏輯值1, ...) — 所有條件皆為真時傳回 TRUE');
  reg('OR', logicalAggregate('or'), 1, Infinity,
    'OR(邏輯值1, ...) — 任一條件為真時傳回 TRUE');
  reg('XOR', logicalAggregate('xor'), 1, Infinity, 'XOR(邏輯值1, ...) — 傳回互斥或結果');
  reg('NOT', function (args, ctx) { var b = boolVal(ctx, args[0]);
    if (isErr(ctx, b)) return b; return !b;
  }, 1, 1, 'NOT(邏輯值) — 反轉邏輯值');
  reg('IFERROR', function (args, ctx) { var v = args[0]();
    return isErr(ctx, v) ? args[1]() : v;
  }, 2, 2, 'IFERROR(值, 錯誤時的值) — 發生錯誤時傳回替代值', { lazy: true });
  reg('IFNA', function (args, ctx) { var v = args[0]();
    return (isErr(ctx, v) && errCode(v) === '#N/A') ? args[1]() : v;
  }, 2, 2, 'IFNA(值, #N/A時的值) — 結果為 #N/A 時傳回替代值', { lazy: true });
  reg('SWITCH', function (args, ctx) { var expr = scalarVal(ctx, args[0]());
    if (isErr(ctx, expr)) return expr; var rest = args.length - 1;
    var pairCount = Math.floor(rest / 2); for (var i = 0; i < pairCount; i++) {
      var candidate = scalarVal(ctx, args[1 + i * 2]());
      if (isErr(ctx, candidate)) return candidate;
      if (equalsVal(candidate, expr, false)) return args[2 + i * 2]();
    }
    if (rest % 2 === 1) return args[args.length - 1](); // default value
    return err(ctx, '#N/A');
  }, 3, Infinity, 'SWITCH(運算式, 值1, 結果1, ..., [預設值]) — 依值對應傳回結果',
    { lazy: true });

  /* ============================ LOOKUP ============================ */
  // First exact match (wildcards allowed for text), or -1.
  function findExact(list, lookup) { for (var i = 0; i < list.length; i++) {
      if (equalsVal(list[i], lookup, true)) return i;
    }
    return -1;
  }
  // Binary search: index of the largest value <= lookup in an ascending
  // list, or -1 when lookup is smaller than the first value.
  function findLargestLE(list, lookup) { var lo = 0, hi = list.length;
    while (lo < hi) { var mid = (lo + hi) >> 1;
      if (compareVals(list[mid], lookup) <= 0) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }
  // Binary search: index of the smallest value >= lookup in a descending
  // list, or -1 when no such value exists.
  function findSmallestGE(list, lookup) { var lo = 0, hi = list.length;
    while (lo < hi) { var mid = (lo + hi) >> 1;
      if (compareVals(list[mid], lookup) >= 0) lo = mid + 1;
      else hi = mid;
    }
    var idx = lo - 1;
    if (idx < 0 || compareVals(list[idx], lookup) < 0) return -1; return idx;
  }
  // A looked-up empty cell surfaces as 0, as in Excel.
  function lookupResult(v) { return (v === null || v === undefined) ? 0 : v;
  }
  reg('VLOOKUP', function (args, ctx) { var lookup = scalarVal(ctx, args[0]);
    if (isErr(ctx, lookup)) return lookup;
    if (!isRange(args[1])) return err(ctx, '#VALUE!'); var rows = args[1].rows;
    var colNum = num(ctx, args[2]); if (isErr(ctx, colNum)) return colNum;
    colNum = Math.trunc(colNum); if (colNum < 1) return err(ctx, '#VALUE!');
    if (rows.length === 0 || colNum > rows[0].length) return err(ctx, '#REF!');
    var approx = true; if (args.length > 3) {
      var a = boolVal(ctx, args[3]); if (isErr(ctx, a)) return a;
      approx = a;
    }
    var firstCol = rows.map(function (r) { return r[0]; });
    var idx = approx ? findLargestLE(firstCol, lookup)
                     : findExact(firstCol, lookup);
    if (idx === -1) return err(ctx, '#N/A');
    return lookupResult(rows[idx][colNum - 1]);
  }, 3, 4, 'VLOOKUP(查詢值, 範圍, 欄號, [近似比對]) — 在範圍第一欄垂直查詢');
  reg('HLOOKUP', function (args, ctx) { var lookup = scalarVal(ctx, args[0]);
    if (isErr(ctx, lookup)) return lookup;
    if (!isRange(args[1])) return err(ctx, '#VALUE!'); var rows = args[1].rows;
    var rowNum = num(ctx, args[2]); if (isErr(ctx, rowNum)) return rowNum;
    rowNum = Math.trunc(rowNum); if (rowNum < 1) return err(ctx, '#VALUE!');
    if (rowNum > rows.length) return err(ctx, '#REF!'); var approx = true;
    if (args.length > 3) { var a = boolVal(ctx, args[3]);
      if (isErr(ctx, a)) return a; approx = a;
    }
    var firstRow = rows[0]; var idx = approx ? findLargestLE(firstRow, lookup)
                     : findExact(firstRow, lookup);
    if (idx === -1) return err(ctx, '#N/A');
    return lookupResult(rows[rowNum - 1][idx]);
  }, 3, 4, 'HLOOKUP(查詢值, 範圍, 列號, [近似比對]) — 在範圍第一列水平查詢');
  reg('INDEX', function (args, ctx) { var rows = matrix(args[0]);
    var rowNum = num(ctx, args[1]); if (isErr(ctx, rowNum)) return rowNum;
    rowNum = Math.trunc(rowNum); var colNum = null;
    if (args.length > 2) { var c = num(ctx, args[2]);
      if (isErr(ctx, c)) return c; colNum = Math.trunc(c);
    }
    var nRows = rows.length, nCols = rows[0].length; if (colNum === null) {
      // Single-argument form: index into a one-row or one-column range.
      if (nRows === 1 && nCols > 1) { colNum = rowNum; rowNum = 1; }
      else colNum = 1;
    }
    if (rowNum < 0 || colNum < 0 || rowNum > nRows || colNum > nCols) {
      return err(ctx, '#REF!');
    }
    if (rowNum === 0 && colNum === 0) return makeRange(rows);
    if (rowNum === 0) {
      return makeRange(rows.map(function (r) { return [r[colNum - 1]]; }));
    }
    if (colNum === 0) return makeRange([rows[rowNum - 1].slice()]);
    return lookupResult(rows[rowNum - 1][colNum - 1]);
  }, 2, 3, 'INDEX(範圍, 列號, [欄號]) — 傳回範圍中指定位置的值');
  reg('MATCH', function (args, ctx) { var lookup = scalarVal(ctx, args[0]);
    if (isErr(ctx, lookup)) return lookup; var rows = matrix(args[1]);
    var list; if (rows.length === 1) list = rows[0];
    else if (rows[0].length === 1) list = rows.map(function (r) { return r[0]; });
    else return err(ctx, '#N/A'); var type = 1;
    if (args.length > 2) { var t = num(ctx, args[2]);
      if (isErr(ctx, t)) return t; type = Math.trunc(t);
    }
    var idx; if (type === 0) idx = findExact(list, lookup);
    else if (type > 0) idx = findLargestLE(list, lookup);
    else idx = findSmallestGE(list, lookup);
    return idx === -1 ? err(ctx, '#N/A') : idx + 1;
  }, 2, 3, 'MATCH(查詢值, 範圍, [比對類型]) — 傳回查詢值的相對位置');
  reg('CHOOSE', function (args, ctx) { var index = num(ctx, args[0]());
    if (isErr(ctx, index)) return index; index = Math.trunc(index);
    if (index < 1 || index > args.length - 1) return err(ctx, '#VALUE!');
    return args[index]();
  }, 2, Infinity, 'CHOOSE(索引, 值1, ...) — 依索引傳回對應的值', { lazy: true });
  reg('XLOOKUP', function (args, ctx) { var lookup = scalarVal(ctx, args[0]);
    if (isErr(ctx, lookup)) return lookup; var lookupRows = matrix(args[1]);
    var returnRows = matrix(args[2]); var vertical = lookupRows[0].length === 1;
    var list = vertical
      ? lookupRows.map(function (r) { return r[0]; })
      : lookupRows[0]; var matchMode = 0, searchMode = 1;
    if (args.length > 4) { var mm = num(ctx, args[4]);
      if (isErr(ctx, mm)) return mm; matchMode = Math.trunc(mm);
    }
    if (args.length > 5) { var sm = num(ctx, args[5]);
      if (isErr(ctx, sm)) return sm; searchMode = Math.trunc(sm);
    }
    var idx = -1, i; if (matchMode === 0 || matchMode === 2) {
      var useWild = matchMode === 2; if (searchMode === -1) {
        for (i = list.length - 1; i >= 0; i--) {
          if (equalsVal(list[i], lookup, useWild)) { idx = i; break; }
        }
      } else if (searchMode === 2) { var cand = findLargestLE(list, lookup);
        if (cand !== -1 && equalsVal(list[cand], lookup, useWild)) idx = cand;
      } else if (searchMode === -2) { var cand2 = findSmallestGE(list, lookup);
        if (cand2 !== -1 && equalsVal(list[cand2], lookup, useWild)) idx = cand2;
      } else { for (i = 0; i < list.length; i++) {
          if (equalsVal(list[i], lookup, useWild)) { idx = i; break; }
        }
      }
    } else if (matchMode === -1 || matchMode === 1) {
      // Exact match, else next smaller (-1) or next larger (1) item.
      var best = -1; for (i = 0; i < list.length; i++) {
        if (isErr(ctx, list[i])) continue;
        var cmp = compareVals(list[i], lookup);
        if (cmp === 0 && equalsVal(list[i], lookup, false)) { best = i; break; }
        if (matchMode === -1 && cmp < 0 &&
            (best === -1 || compareVals(list[i], list[best]) > 0)) best = i;
        if (matchMode === 1 && cmp > 0 &&
            (best === -1 || compareVals(list[i], list[best]) < 0)) best = i;
      }
      idx = best;
    } else { return err(ctx, '#VALUE!');
    }
    if (idx === -1) { return args.length > 3 ? args[3] : err(ctx, '#N/A');
    }
    if (vertical) { if (idx >= returnRows.length) return err(ctx, '#VALUE!');
      var row = returnRows[idx];
      return row.length === 1 ? lookupResult(row[0]) : makeRange([row.slice()]);
    }
    if (idx >= returnRows[0].length) return err(ctx, '#VALUE!');
    if (returnRows.length === 1) return lookupResult(returnRows[0][idx]);
    return makeRange(returnRows.map(function (r) { return [r[idx]]; }));
  }, 3, 6, 'XLOOKUP(查詢值, 查詢範圍, 傳回範圍, [找不到時的值]) — 精確查詢並傳回對應值');
  // Current-cell position for ROW()/COLUMN() when the engine supplies it
  // on ctx (row/col numbers or a ref string); the contract only fixes
  // ctx.helpers, so without it the no-argument form is #VALUE!.
  function ctxPosition(ctx) { if (!ctx) return null;
    var row = ctx.row || ctx.currentRow || ctx.cellRow || null;
    var col = ctx.col || ctx.column || ctx.currentCol || ctx.cellCol || null;
    var ref = ctx.ref || ctx.cellRef || ctx.address || null;
    if ((!row || !col) && typeof ref === 'string') {
      var m = /\$?([A-Za-z]+)\$?(\d+)$/.exec(ref); if (m) {
        col = 0; var letters = m[1].toUpperCase();
        for (var i = 0; i < letters.length; i++) {
          col = col * 26 + (letters.charCodeAt(i) - 64);
        }
        row = parseInt(m[2], 10);
      }
    }
    return (row || col) ? { row: row, col: col } : null;
  }
  reg('ROW', function (args, ctx) { if (args.length === 0) {
      var pos = ctxPosition(ctx);
      return pos && pos.row ? pos.row : err(ctx, '#VALUE!');
    }
    if (isErr(ctx, args[0])) return args[0];
    if (!isRange(args[0])) return err(ctx, '#VALUE!'); var r1 = args[0].r1 || 1;
    if (args[0].rows.length <= 1) return r1; var rows = [];
    for (var i = 0; i < args[0].rows.length; i++) rows.push([r1 + i]);
    return makeRange(rows);
  }, 0, 1, 'ROW([參照]) — 傳回參照的列號');
  reg('COLUMN', function (args, ctx) { if (args.length === 0) {
      var pos = ctxPosition(ctx);
      return pos && pos.col ? pos.col : err(ctx, '#VALUE!');
    }
    if (isErr(ctx, args[0])) return args[0];
    if (!isRange(args[0])) return err(ctx, '#VALUE!'); var c1 = args[0].c1 || 1;
    var nCols = args[0].rows.length ? args[0].rows[0].length : 1;
    if (nCols <= 1) return c1; var row = [];
    for (var i = 0; i < nCols; i++) row.push(c1 + i); return makeRange([row]);
  }, 0, 1, 'COLUMN([參照]) — 傳回參照的欄號');
  reg('ROWS', function (args, ctx) { if (isErr(ctx, args[0])) return args[0];
    return isRange(args[0]) ? args[0].rows.length : 1;
  }, 1, 1, 'ROWS(範圍) — 傳回範圍的列數');
  reg('COLUMNS', function (args, ctx) { if (isErr(ctx, args[0])) return args[0];
    return isRange(args[0])
      ? (args[0].rows.length ? args[0].rows[0].length : 0)
      : 1;
  }, 1, 1, 'COLUMNS(範圍) — 傳回範圍的欄數');

  /* ============================ DATE / TIME ============================ */
  reg('TODAY', function (args, ctx) { var now = new Date();
    var utcMidnight = new Date(Date.UTC(
      now.getFullYear(), now.getMonth(), now.getDate()));
    return dateToSerial(ctx, utcMidnight);
  }, 0, 0, 'TODAY() — 傳回今天的日期', { volatile: true });
  reg('NOW', function (args, ctx) { var now = new Date();
    var asUtc = new Date(Date.UTC(
      now.getFullYear(), now.getMonth(), now.getDate(),
      now.getHours(), now.getMinutes(), now.getSeconds(),
      now.getMilliseconds())); return dateToSerial(ctx, asUtc);
  }, 0, 0, 'NOW() — 傳回目前的日期與時間', { volatile: true });
  reg('DATE', function (args, ctx) { var ns = nums(ctx, args, 3);
    if (isErr(ctx, ns)) return ns; var year = Math.trunc(ns[0]);
    var month = Math.trunc(ns[1]); var day = Math.trunc(ns[2]);
    if (year < 0 || year > 9999) return err(ctx, '#NUM!');
    if (year <= 1899) year += 1900; // Excel: DATE(108,1,1) is 2008
    var serial = makeSerial(ctx, year, month, day);
    return serial < 0 ? err(ctx, '#NUM!') : serial;
  }, 3, 3, 'DATE(年, 月, 日) — 傳回指定日期的序列值');
  reg('TIME', function (args, ctx) { var ns = nums(ctx, args, 3);
    if (isErr(ctx, ns)) return ns;
    var h = Math.trunc(ns[0]), m = Math.trunc(ns[1]), s = Math.trunc(ns[2]);
    if (h < 0 || m < 0 || s < 0) return err(ctx, '#NUM!');
    var total = (h * 3600 + m * 60 + s) % 86400; return total / 86400;
  }, 3, 3, 'TIME(時, 分, 秒) — 傳回指定時間的序列值'); function datePartFn(pick) {
    return function (args, ctx) { var serial = dateArg(ctx, args[0]);
      if (isErr(ctx, serial)) return serial;
      if (serial < 0) return err(ctx, '#NUM!'); return pick(ctx, serial);
    };
  }
  reg('YEAR', datePartFn(function (ctx, s) { return dateParts(ctx, s).year;
  }), 1, 1, 'YEAR(日期) — 傳回日期的年份');
  reg('MONTH', datePartFn(function (ctx, s) { return dateParts(ctx, s).month;
  }), 1, 1, 'MONTH(日期) — 傳回日期的月份');
  reg('DAY', datePartFn(function (ctx, s) { return dateParts(ctx, s).day;
  }), 1, 1, 'DAY(日期) — 傳回日期的日');
  reg('HOUR', datePartFn(function (ctx, s) {
    return Math.floor((s - Math.floor(s)) * 24 + 1e-9) % 24;
  }), 1, 1, 'HOUR(時間) — 傳回時間的小時');
  reg('MINUTE', datePartFn(function (ctx, s) {
    var mins = Math.floor((s - Math.floor(s)) * 1440 + 1e-9); return mins % 60;
  }), 1, 1, 'MINUTE(時間) — 傳回時間的分鐘');
  reg('SECOND', datePartFn(function (ctx, s) {
    var secs = Math.round((s - Math.floor(s)) * 86400); return secs % 60;
  }), 1, 1, 'SECOND(時間) — 傳回時間的秒數');
  reg('WEEKDAY', function (args, ctx) { var serial = dateArg(ctx, args[0]);
    if (isErr(ctx, serial)) return serial;
    if (serial < 0) return err(ctx, '#NUM!'); var type = 1;
    if (args.length > 1) { var t = num(ctx, args[1]);
      if (isErr(ctx, t)) return t; type = Math.trunc(t);
    }
    var dow = dateParts(ctx, serial).weekday; // 0=Sunday .. 6=Saturday
    if (type === 1) return dow + 1;            // Sun=1 .. Sat=7
    if (type === 2) return ((dow + 6) % 7) + 1; // Mon=1 .. Sun=7
    if (type === 3) return (dow + 6) % 7;       // Mon=0 .. Sun=6
    return err(ctx, '#NUM!');
  }, 1, 2, 'WEEKDAY(日期, [類型]) — 傳回星期幾');
  reg('DATEDIF', function (args, ctx) { var start = dateArg(ctx, args[0]);
    if (isErr(ctx, start)) return start; var end = dateArg(ctx, args[1]);
    if (isErr(ctx, end)) return end; var unit = textVal(ctx, args[2]);
    if (isErr(ctx, unit)) return unit; unit = unit.trim().toUpperCase();
    start = Math.floor(start); end = Math.floor(end);
    if (start > end) return err(ctx, '#NUM!');
    var a = dateParts(ctx, start), b = dateParts(ctx, end);
    // Complete calendar months between the two dates.
    var months = (b.year - a.year) * 12 + (b.month - a.month);
    if (b.day < a.day) months--; var years = Math.floor(months / 12);
    if (unit === 'Y') return years; if (unit === 'M') return months;
    if (unit === 'D') return end - start; if (unit === 'YM') return months % 12;
    if (unit === 'YD') {
      var anniv = addMonths(a.year, a.month, a.day, years * 12);
      return end - makeSerial(ctx, anniv.year, anniv.month, anniv.day);
    }
    if (unit === 'MD') { var anchor = addMonths(a.year, a.month, a.day, months);
      return end - makeSerial(ctx, anchor.year, anchor.month, anchor.day);
    }
    return err(ctx, '#NUM!');
  }, 3, 3, 'DATEDIF(開始日期, 結束日期, 單位) — 計算兩日期的間隔');
  reg('EDATE', function (args, ctx) { var serial = dateArg(ctx, args[0]);
    if (isErr(ctx, serial)) return serial; var months = num(ctx, args[1]);
    if (isErr(ctx, months)) return months; var p = dateParts(ctx, serial);
    var shifted = addMonths(p.year, p.month, p.day, Math.trunc(months));
    var result = makeSerial(ctx, shifted.year, shifted.month, shifted.day);
    result += serial - Math.floor(serial); // keep time of day
    return result < 0 ? err(ctx, '#NUM!') : result;
  }, 2, 2, 'EDATE(日期, 月數) — 傳回指定月數前後的日期');
  reg('EOMONTH', function (args, ctx) { var serial = dateArg(ctx, args[0]);
    if (isErr(ctx, serial)) return serial; var months = num(ctx, args[1]);
    if (isErr(ctx, months)) return months; var p = dateParts(ctx, serial);
    var shifted = addMonths(p.year, p.month, 1, Math.trunc(months));
    var lastDay = daysInMonth(shifted.year, shifted.month);
    var result = makeSerial(ctx, shifted.year, shifted.month, lastDay);
    return result < 0 ? err(ctx, '#NUM!') : result;
  }, 2, 2, 'EOMONTH(日期, 月數) — 傳回指定月數後該月的最後一天');
  reg('NETWORKDAYS', function (args, ctx) { var start = dateArg(ctx, args[0]);
    if (isErr(ctx, start)) return start; var end = dateArg(ctx, args[1]);
    if (isErr(ctx, end)) return end;
    start = Math.floor(start); end = Math.floor(end); var sign = 1;
    if (start > end) { var tmp = start; start = end; end = tmp; sign = -1; }
    var holidays = {}; if (args.length > 2) {
      var cells = flatCells(args[2]); for (var i = 0; i < cells.length; i++) {
        if (isErr(ctx, cells[i])) return cells[i];
        var hs = dateArg(ctx, cells[i]); if (isErr(ctx, hs)) return hs;
        holidays[Math.floor(hs)] = true;
      }
    }
    var count = 0; for (var day = start; day <= end; day++) {
      var dow = dateParts(ctx, day).weekday;
      if (dow >= 1 && dow <= 5 && !holidays[day]) count++;
    }
    return sign * count;
  }, 2, 3, 'NETWORKDAYS(開始日期, 結束日期, [假日]) — 計算工作日天數');
  reg('DAYS', function (args, ctx) { var end = dateArg(ctx, args[0]);
    if (isErr(ctx, end)) return end; var start = dateArg(ctx, args[1]);
    if (isErr(ctx, start)) return start;
    return Math.floor(end) - Math.floor(start);
  }, 2, 2, 'DAYS(結束日期, 開始日期) — 計算兩日期相差天數');

  /* ============================ FINANCIAL ============================ */
  // Sign convention: money received is positive, money paid out is
  // negative. PMT(0.05/12, 360, -200000) = +1073.64.
  function optNum(ctx, args, index, fallback) {
    if (args.length <= index || args[index] === null ||
        args[index] === undefined) { return fallback;
    }
    return num(ctx, args[index]);
  }
  // Payment per period for an annuity.
  function pmtCalc(rate, nper, pv, fv, type) {
    if (rate === 0) return -(pv + fv) / nper;
    var growth = Math.pow(1 + rate, nper);
    return -rate * (pv * growth + fv) / ((1 + rate * type) * (growth - 1));
  }
  reg('PMT', function (args, ctx) { var ns = nums(ctx, args, 3);
    if (isErr(ctx, ns)) return ns; var fv = optNum(ctx, args, 3, 0);
    if (isErr(ctx, fv)) return fv; var type = optNum(ctx, args, 4, 0);
    if (isErr(ctx, type)) return type;
    if (ns[1] === 0) return err(ctx, '#DIV/0!');
    var r = pmtCalc(ns[0], ns[1], ns[2], fv, type ? 1 : 0);
    return isFinite(r) ? r : err(ctx, '#NUM!');
  }, 3, 5, 'PMT(利率, 期數, 現值, [終值], [類型]) — 計算每期付款金額');
  reg('FV', function (args, ctx) { var ns = nums(ctx, args, 3);
    if (isErr(ctx, ns)) return ns; var pv = optNum(ctx, args, 3, 0);
    if (isErr(ctx, pv)) return pv; var type = optNum(ctx, args, 4, 0);
    if (isErr(ctx, type)) return type;
    var rate = ns[0], nper = ns[1], pmt = ns[2]; var r;
    if (rate === 0) r = -(pv + pmt * nper);
    else { var growth = Math.pow(1 + rate, nper);
      r = -(pv * growth +
            pmt * (1 + rate * (type ? 1 : 0)) * (growth - 1) / rate);
    }
    return isFinite(r) ? r : err(ctx, '#NUM!');
  }, 3, 5, 'FV(利率, 期數, 每期付款, [現值], [類型]) — 計算終值');
  reg('PV', function (args, ctx) { var ns = nums(ctx, args, 3);
    if (isErr(ctx, ns)) return ns; var fv = optNum(ctx, args, 3, 0);
    if (isErr(ctx, fv)) return fv; var type = optNum(ctx, args, 4, 0);
    if (isErr(ctx, type)) return type;
    var rate = ns[0], nper = ns[1], pmt = ns[2]; var r;
    if (rate === 0) r = -(fv + pmt * nper);
    else { var growth = Math.pow(1 + rate, nper);
      r = -(fv + pmt * (1 + rate * (type ? 1 : 0)) *
            (growth - 1) / rate) / growth;
    }
    return isFinite(r) ? r : err(ctx, '#NUM!');
  }, 3, 5, 'PV(利率, 期數, 每期付款, [終值], [類型]) — 計算現值');
  reg('NPV', function (args, ctx) { var rate = num(ctx, args[0]);
    if (isErr(ctx, rate)) return rate;
    if (rate === -1) return err(ctx, '#DIV/0!');
    var values = collectNumbers(ctx, args.slice(1));
    if (isErr(ctx, values)) return values; var total = 0;
    for (var i = 0; i < values.length; i++) {
      total += values[i] / Math.pow(1 + rate, i + 1);
    }
    return total;
  }, 2, Infinity, 'NPV(折現率, 值1, ...) — 計算淨現值');
  // Solve f(r)=0 for r > -1: Newton from the guess, then a bracketed
  // bisection scan as fallback. Returns null when no root is found.
  function solveRate(f, guess) {
    var r = (typeof guess === 'number' && guess > -1) ? guess : 0.1;
    var i, fr, slope; for (i = 0; i < 100; i++) {
      fr = f(r); if (!isFinite(fr)) break;
      if (Math.abs(fr) < 1e-10) return r;
      var h = Math.max(1e-7, Math.abs(r) * 1e-7);
      slope = (f(r + h) - f(r - h)) / (2 * h);
      if (!isFinite(slope) || slope === 0) break; var next = r - fr / slope;
      if (!isFinite(next) || next <= -1) next = (r - 1) / 2;
      if (Math.abs(next - r) < 1e-12) { r = next; break; }
      r = next;
    }
    if (isFinite(f(r)) && Math.abs(f(r)) < 1e-7) return r;
    var points = [-0.9999, -0.99, -0.95, -0.9, -0.75, -0.5, -0.25, -0.1,
                  -0.01, 0, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 100, 1000];
    for (i = 0; i + 1 < points.length; i++) {
      var lo = points[i], hi = points[i + 1]; var flo = f(lo), fhi = f(hi);
      if (!isFinite(flo) || !isFinite(fhi)) continue; if (flo === 0) return lo;
      if ((flo < 0) === (fhi < 0)) continue;
      for (var iter = 0; iter < 200; iter++) {
        var mid = (lo + hi) / 2, fm = f(mid);
        if (Math.abs(fm) < 1e-12 || hi - lo < 1e-13) return mid;
        if ((fm < 0) === (flo < 0)) { lo = mid; flo = fm; }
        else hi = mid;
      }
      return (lo + hi) / 2;
    }
    return null;
  }
  reg('IRR', function (args, ctx) { var values = collectNumbers(ctx, [args[0]]);
    if (isErr(ctx, values)) return values;
    var guess = optNum(ctx, args, 1, 0.1); if (isErr(ctx, guess)) return guess;
    var hasPositive = false, hasNegative = false; values.forEach(function (v) {
      if (v > 0) hasPositive = true; if (v < 0) hasNegative = true;
    });
    if (!hasPositive || !hasNegative) return err(ctx, '#NUM!');
    var npvAt = function (rate) { var total = 0;
      for (var i = 0; i < values.length; i++) {
        total += values[i] / Math.pow(1 + rate, i);
      }
      return total;
    }; var r = solveRate(npvAt, guess);
    return r === null ? err(ctx, '#NUM!') : r;
  }, 1, 2, 'IRR(現金流量, [猜測值]) — 計算內部報酬率');
  reg('RATE', function (args, ctx) { var ns = nums(ctx, args, 3);
    if (isErr(ctx, ns)) return ns; var fv = optNum(ctx, args, 3, 0);
    if (isErr(ctx, fv)) return fv; var type = optNum(ctx, args, 4, 0);
    if (isErr(ctx, type)) return type; var guess = optNum(ctx, args, 5, 0.1);
    if (isErr(ctx, guess)) return guess;
    var nper = ns[0], pmt = ns[1], pv = ns[2]; type = type ? 1 : 0;
    if (nper <= 0) return err(ctx, '#NUM!'); var equation = function (rate) {
      if (rate === 0) return pv + pmt * nper + fv;
      var growth = Math.pow(1 + rate, nper); return pv * growth +
        pmt * (1 + rate * type) * (growth - 1) / rate + fv;
    }; var r = solveRate(equation, guess);
    return r === null ? err(ctx, '#NUM!') : r;
  }, 3, 6, 'RATE(期數, 每期付款, 現值, [終值], [類型], [猜測值]) — 計算每期利率');
  reg('NPER', function (args, ctx) { var ns = nums(ctx, args, 3);
    if (isErr(ctx, ns)) return ns; var fv = optNum(ctx, args, 3, 0);
    if (isErr(ctx, fv)) return fv; var type = optNum(ctx, args, 4, 0);
    if (isErr(ctx, type)) return type;
    var rate = ns[0], pmt = ns[1], pv = ns[2]; type = type ? 1 : 0;
    if (rate === 0) { if (pmt === 0) return err(ctx, '#DIV/0!');
      return -(pv + fv) / pmt;
    }
    var numerator = pmt * (1 + rate * type) - fv * rate;
    var denominator = pv * rate + pmt * (1 + rate * type);
    if (denominator === 0) return err(ctx, '#DIV/0!');
    var ratio = numerator / denominator;
    if (ratio <= 0) return err(ctx, '#NUM!');
    return Math.log(ratio) / Math.log(1 + rate);
  }, 3, 5, 'NPER(利率, 每期付款, 現值, [終值], [類型]) — 計算期數');
  // Interest/principal split of one period, by walking the balance.
  function periodSplit(ctx, args, wantInterest) { var ns = nums(ctx, args, 4);
    if (isErr(ctx, ns)) return ns; var fv = optNum(ctx, args, 4, 0);
    if (isErr(ctx, fv)) return fv; var type = optNum(ctx, args, 5, 0);
    if (isErr(ctx, type)) return type;
    var rate = ns[0], per = Math.trunc(ns[1]);
    var nper = Math.trunc(ns[2]), pv = ns[3]; type = type ? 1 : 0;
    if (per < 1 || per > nper) return err(ctx, '#NUM!');
    var pmt = pmtCalc(rate, nper, pv, fv, type); var balance = pv, interest = 0;
    for (var k = 1; k <= per; k++) { if (type === 1 && k === 1) interest = 0;
      else interest = -balance * rate; var principal = pmt - interest;
      balance += principal;
      if (k === per) return wantInterest ? interest : principal;
    }
    return err(ctx, '#NUM!');
  }
  reg('IPMT', function (args, ctx) { return periodSplit(ctx, args, true); },
    4, 6, 'IPMT(利率, 期別, 期數, 現值, [終值], [類型]) — 計算該期利息部分');
  reg('PPMT', function (args, ctx) { return periodSplit(ctx, args, false); },
    4, 6, 'PPMT(利率, 期別, 期數, 現值, [終值], [類型]) — 計算該期本金部分');

  /* ============================ INFORMATION ============================ */
  function infoFn(name, test, desc) {
    reg(name, function (args, ctx) { var v = scalarVal(ctx, args[0]);
      if (isErr(ctx, v) && name !== 'ISERROR' && name !== 'ISNA' &&
          name !== 'ISERR') {
        // ISNUMBER(error) is FALSE, not an error, in Excel.
        return false;
      }
      return test(ctx, v);
    }, 1, 1, desc);
  }
  infoFn('ISNUMBER', function (ctx, v) { return typeof v === 'number'; },
    'ISNUMBER(值) — 檢查值是否為數字');
  infoFn('ISTEXT', function (ctx, v) { return typeof v === 'string'; },
    'ISTEXT(值) — 檢查值是否為文字');
  infoFn('ISBLANK', function (ctx, v) { return v === null || v === undefined;
  }, 'ISBLANK(值) — 檢查儲存格是否為空白');
  infoFn('ISLOGICAL', function (ctx, v) { return typeof v === 'boolean'; },
    'ISLOGICAL(值) — 檢查值是否為邏輯值');
  infoFn('ISERROR', function (ctx, v) { return isErr(ctx, v); },
    'ISERROR(值) — 檢查值是否為錯誤');
  infoFn('ISERR', function (ctx, v) {
    return isErr(ctx, v) && errCode(v) !== '#N/A';
  }, 'ISERR(值) — 檢查值是否為 #N/A 以外的錯誤');
  infoFn('ISNA', function (ctx, v) {
    return isErr(ctx, v) && errCode(v) === '#N/A';
  }, 'ISNA(值) — 檢查值是否為 #N/A 錯誤');
  reg('TYPE', function (args, ctx) { var v = args[0];
    if (isRange(v)) return 64; if (isErr(ctx, v)) return 16;
    if (typeof v === 'string') return 2; if (typeof v === 'boolean') return 4;
    return 1; // number, and empty cells report as number in Excel
  }, 1, 1, 'TYPE(值) — 傳回值的類型代碼');
  reg('NA', function (args, ctx) { return err(ctx, '#N/A'); }, 0, 0,
    'NA() — 傳回 #N/A 錯誤值');
  reg('ISEVEN', function (args, ctx) { var n = num(ctx, args[0]);
    if (isErr(ctx, n)) return n; return Math.abs(Math.trunc(n)) % 2 === 0;
  }, 1, 1, 'ISEVEN(數字) — 檢查數字是否為偶數');
  reg('ISODD', function (args, ctx) { var n = num(ctx, args[0]);
    if (isErr(ctx, n)) return n; return Math.abs(Math.trunc(n)) % 2 === 1;
  }, 1, 1, 'ISODD(數字) — 檢查數字是否為奇數');

  /* ============================ ARRAY-ISH ============================ */
  // These return range-like objects so SUM(TRANSPOSE(...)) and friends
  // compose; in a plain scalar context the engine reports #VALUE!.
  reg('TRANSPOSE', function (args, ctx) {
    if (isErr(ctx, args[0])) return args[0]; var rows = matrix(args[0]);
    var out = []; for (var c = 0; c < rows[0].length; c++) {
      var row = []; for (var r = 0; r < rows.length; r++) row.push(rows[r][c]);
      out.push(row);
    }
    return makeRange(out);
  }, 1, 1, 'TRANSPOSE(範圍) — 將範圍的列與欄轉置'); function rowKey(row) {
    return row.map(function (v) { if (v === null || v === undefined) return 'z';
      if (typeof v === 'number') return 'n:' + v;
      if (typeof v === 'string') return 's:' + v.toUpperCase();
      if (typeof v === 'boolean') return 'b:' + v; return 'e:' + errCode(v);
    }).join('');
  }
  reg('UNIQUE', function (args, ctx) { if (isErr(ctx, args[0])) return args[0];
    var byCol = false, exactlyOnce = false; if (args.length > 1) {
      var b = boolVal(ctx, args[1]); if (isErr(ctx, b)) return b;
      byCol = b;
    }
    if (args.length > 2) { var e = boolVal(ctx, args[2]);
      if (isErr(ctx, e)) return e; exactlyOnce = e;
    }
    var rows = matrix(args[0]); if (byCol) rows = transposeRows(rows);
    var counts = {}, order = []; rows.forEach(function (row) {
      var key = rowKey(row);
      if (!counts[key]) { counts[key] = 0; order.push({ key: key, row: row }); }
      counts[key]++;
    });
    var out = order
      .filter(function (item) { return !exactlyOnce || counts[item.key] === 1;
      })
      .map(function (item) { return item.row.map(function (v) {
          return (v === null || v === undefined) ? 0 : v;
        });
      });
    if (out.length === 0) return err(ctx, '#CALC!');
    return makeRange(byCol ? transposeRows(out) : out);
  }, 1, 3, 'UNIQUE(範圍, [依欄], [只出現一次]) — 傳回不重複的值');
  function transposeRows(rows) { var out = [];
    for (var c = 0; c < rows[0].length; c++) { var row = [];
      for (var r = 0; r < rows.length; r++) row.push(rows[r][c]); out.push(row);
    }
    return out;
  }
  reg('SORT', function (args, ctx) { if (isErr(ctx, args[0])) return args[0];
    var sortIndex = 1, sortOrder = 1, byCol = false; if (args.length > 1) {
      var si = num(ctx, args[1]); if (isErr(ctx, si)) return si;
      sortIndex = Math.trunc(si);
    }
    if (args.length > 2) { var so = num(ctx, args[2]);
      if (isErr(ctx, so)) return so; sortOrder = Math.trunc(so);
      if (sortOrder !== 1 && sortOrder !== -1) return err(ctx, '#VALUE!');
    }
    if (args.length > 3) { var bc = boolVal(ctx, args[3]);
      if (isErr(ctx, bc)) return bc; byCol = bc;
    }
    var rows = matrix(args[0]).map(function (r) { return r.slice(); });
    if (byCol) rows = transposeRows(rows);
    if (sortIndex < 1 || sortIndex > rows[0].length) {
      return err(ctx, '#VALUE!');
    }
    var decorated = rows.map(function (row, i) { return { row: row, index: i };
    });
    decorated.sort(function (a, b) {
      var va = a.row[sortIndex - 1], vb = b.row[sortIndex - 1];
      var blankA = va === null || va === undefined;
      var blankB = vb === null || vb === undefined;
      if (blankA && blankB) return a.index - b.index;
      if (blankA) return 1;  // blanks always sort last
      if (blankB) return -1; var cmp = compareVals(va, vb);
      return cmp !== 0 ? cmp * sortOrder : a.index - b.index;
    });
    var out = decorated.map(function (d) { return d.row; });
    return makeRange(byCol ? transposeRows(out) : out);
  }, 1, 4, 'SORT(範圍, [排序欄], [順序], [依欄]) — 將範圍排序');

  /* ============================ EXTRAS ============================ */
  reg('SUMSQ', function (args, ctx) { var ns = collectNumbers(ctx, args);
    if (isErr(ctx, ns)) return ns; var total = 0;
    for (var i = 0; i < ns.length; i++) total += ns[i] * ns[i]; return total;
  }, 1, Infinity, 'SUMSQ(數字1, ...) — 計算平方和');
  reg('GEOMEAN', function (args, ctx) { var ns = collectNumbers(ctx, args);
    if (isErr(ctx, ns)) return ns;
    if (ns.length === 0) return err(ctx, '#NUM!'); var logSum = 0;
    for (var i = 0; i < ns.length; i++) {
      if (ns[i] <= 0) return err(ctx, '#NUM!'); logSum += Math.log(ns[i]);
    }
    return Math.exp(logSum / ns.length);
  }, 1, Infinity, 'GEOMEAN(數字1, ...) — 計算幾何平均數');
  reg('HARMEAN', function (args, ctx) { var ns = collectNumbers(ctx, args);
    if (isErr(ctx, ns)) return ns;
    if (ns.length === 0) return err(ctx, '#NUM!'); var reciprocalSum = 0;
    for (var i = 0; i < ns.length; i++) {
      if (ns[i] <= 0) return err(ctx, '#NUM!'); reciprocalSum += 1 / ns[i];
    }
    return ns.length / reciprocalSum;
  }, 1, Infinity, 'HARMEAN(數字1, ...) — 計算調和平均數');
})();