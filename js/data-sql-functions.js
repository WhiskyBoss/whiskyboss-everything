globalThis.KOS = globalThis.KOS || {};
/*
 * WhiskyBoss Everything — SQL function library (data module).
 *
 * Plain script, zero dependencies, no DOM. Exposes
 *   KOS.data.sqlFunctions = { scalar, aggregate, list }
 * scalar:    NAME -> function (argsArray, ctx) -> value
 * aggregate: NAME -> { init(), step(state, value, extraArgs), finalize(state) }
 * list:      [{ name, kind: 'scalar'|'aggregate', args, desc }] (zh-TW help)
 *
 * Value model: null | number | string | boolean | Date | Array | plain object.
 * NULL semantics: most scalars return null when any argument is null;
 * the documented exceptions are COALESCE / IFNULL / NULLIF / IIF / IF /
 * ISNULL / TYPEOF / IS_* / CONCAT_WS / CHOOSE / DECODE.
 * Invalid input (bad number, bad date, domain error, bad regex/JSON)
 * also yields null rather than throwing, so the engine can keep running.
 * ctx is optional and may carry { now: Date|string|number, row, params,
 * random: function } — every function tolerates ctx === undefined.
 *
 * Dates are stored as ISO-ish strings 'YYYY-MM-DD HH:MM:SS' (a bare
 * 'YYYY-MM-DD' or 'HH:MM:SS' is also accepted), as Date objects, or as
 * numbers (8-digit YYYYMMDD, Julian day 2000000..3000000, Unix epoch
 * seconds, or epoch milliseconds when |v| >= 1e12). Naive date-times are
 * treated as UTC internally so arithmetic never jumps across DST; NOW /
 * CURRENT_* read the local wall clock (or ctx.now) and report its local
 * components, matching what a user sees on their own machine.
 */
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.data = KOS.data || {};

  /* ============================ value helpers ============================ */

  function isNull(v) { return v === null || v === undefined; }

  function anyNull(args) {
    for (var i = 0; i < args.length; i++) {
      if (isNull(args[i])) return true;
    }
    return false;
  }

  var NUM_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
  var HEX_RE = /^[+-]?0[xX][0-9a-fA-F]+$/;

  // Strict numeric coercion: '12abc' is NaN here (unlike CAST), '' is NaN,
  // booleans become 1/0, Dates become epoch milliseconds.
  function toNum(v) {
    if (isNull(v)) return NaN;
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (v instanceof Date) return v.getTime();
    if (typeof v === 'string') {
      var s = v.trim();
      if (s === '') return NaN;
      if (HEX_RE.test(s)) {
        var neg = s.charAt(0) === '-';
        var hex = s.replace(/^[+-]?0[xX]/, '');
        var n = parseInt(hex, 16);
        return neg ? -n : n;
      }
      if (!NUM_RE.test(s)) return NaN;
      return Number(s);
    }
    return NaN;
  }

  function toInt(v) {
    var n = toNum(v);
    if (!isFinite(n)) return NaN;
    return Math.trunc(n);
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function pad4(n) {
    var s = String(Math.abs(n));
    while (s.length < 4) s = '0' + s;
    return (n < 0 ? '-' : '') + s;
  }
  function pad3(n) {
    var s = String(n);
    while (s.length < 3) s = '0' + s;
    return s;
  }

  function formatDateParts(y, mo, d) {
    return pad4(y) + '-' + pad2(mo) + '-' + pad2(d);
  }
  function formatTimeParts(h, mi, s, ms) {
    var out = pad2(h) + ':' + pad2(mi) + ':' + pad2(s);
    if (ms) out += '.' + pad3(ms);
    return out;
  }
  // Internal Dates are held in UTC so naive arithmetic is DST-proof.
  function formatDate(d) {
    return formatDateParts(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  function formatTime(d) {
    return formatTimeParts(d.getUTCHours(), d.getUTCMinutes(),
      d.getUTCSeconds(), d.getUTCMilliseconds());
  }
  function formatDateTime(d) {
    return formatDate(d) + ' ' + formatTime(d);
  }

  function toText(v) {
    if (isNull(v)) return null;
    if (typeof v === 'string') return v;
    if (typeof v === 'boolean') return v ? '1' : '0';
    if (typeof v === 'number') {
      if (!isFinite(v)) return null;
      if (Number.isInteger(v) && Math.abs(v) < 1e21) return String(v);
      // Trim binary-float noise: 0.1 + 0.2 prints as 0.3, not 0.30000000000000004.
      var s = v.toPrecision(15);
      if (s.indexOf('e') === -1 && s.indexOf('.') !== -1) {
        s = s.replace(/0+$/, '').replace(/\.$/, '');
      }
      return String(Number(s));
    }
    if (v instanceof Date) return formatDateTime(utcCopy(v));
    if (Array.isArray(v) || typeof v === 'object') {
      try { return JSON.stringify(v); } catch (e) { return null; }
    }
    return String(v);
  }

  function toBool(v) {
    if (isNull(v)) return null;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0 && isFinite(v);
    if (typeof v === 'string') {
      var s = v.trim().toLowerCase();
      if (s === 'true' || s === 't' || s === 'yes' || s === 'y' || s === 'on') return true;
      if (s === 'false' || s === 'f' || s === 'no' || s === 'n' || s === 'off' || s === '') return false;
      var n = toNum(s);
      if (!isNaN(n)) return n !== 0;
      return null;
    }
    return null;
  }

  // SQLite-style ordering: numbers (and booleans) sort before text.
  function compareVals(a, b) {
    if (isNull(a) && isNull(b)) return 0;
    if (isNull(a)) return -1;
    if (isNull(b)) return 1;
    var na = toNum(a), nb = toNum(b);
    // Only actual numbers compare numerically; text compares as text,
    // so '10' < '9' exactly as in SQLite.
    var aNum = typeof a === 'number' || typeof a === 'boolean';
    var bNum = typeof b === 'number' || typeof b === 'boolean';
    if (aNum && bNum) {
      if (na < nb) return -1;
      if (na > nb) return 1;
      return 0;
    }
    if (aNum && !bNum) return -1;
    if (!aNum && bNum) return 1;
    var sa = toText(a), sb = toText(b);
    if (sa === null || sb === null) return 0;
    if (sa < sb) return -1;
    if (sa > sb) return 1;
    return 0;
  }

  function valuesEqual(a, b) {
    if (isNull(a) || isNull(b)) return false;
    return compareVals(a, b) === 0;
  }

  // Guard against runaway string building (REPEAT / LPAD / SPACE ...).
  var MAX_TEXT = 1000000;
  function tooLong(n) { return !isFinite(n) || n > MAX_TEXT; }

  function codePoints(s) { return Array.from(s); }

  /* ============================ date helpers ============================= */

  function utcCopy(d) {
    // A real Date from the host: keep its local wall-clock components.
    return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(),
      d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()));
  }

  function isLeapYear(y) {
    return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  }
  var MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  function daysInMonth(y, m) { // m is 1-based
    if (m === 2) return isLeapYear(y) ? 29 : 28;
    return MONTH_DAYS[m - 1];
  }
  function validYMD(y, m, d) {
    return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
  }
  function makeUTC(y, mo, d, h, mi, s, ms) {
    var dt = new Date(Date.UTC(y, mo - 1, d, h || 0, mi || 0, s || 0, ms || 0));
    // Date.UTC maps years 0..99 onto 1900..1999; undo that.
    if (y >= 0 && y < 100) dt.setUTCFullYear(y);
    return dt;
  }

  var ISO_RE = /^([+-]?\d{4,6})[-/](\d{1,2})[-/](\d{1,2})$/;
  var ISO_DT_RE = /^([+-]?\d{4,6})[-/](\d{1,2})[-/](\d{1,2})[Tt ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;
  var TIME_RE = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?$/;
  var COMPACT_RE = /^(\d{4})(\d{2})(\d{2})$/;

  function parseOffsetMinutes(tz) {
    if (!tz || tz.toUpperCase() === 'Z') return 0;
    var m = /^([+-])(\d{2}):?(\d{2})$/.exec(tz);
    if (!m) return 0;
    var mins = Number(m[2]) * 60 + Number(m[3]);
    return m[1] === '-' ? -mins : mins;
  }

  // Returns an internal (UTC-held) Date, or null when unparseable.
  function parseDate(v) {
    if (isNull(v)) return null;
    if (v instanceof Date) {
      if (isNaN(v.getTime())) return null;
      return utcCopy(v);
    }
    if (typeof v === 'number') {
      if (!isFinite(v)) return null;
      if (Number.isInteger(v) && v >= 10000101 && v <= 99991231) {
        var cy = Math.floor(v / 10000);
        var cm = Math.floor(v / 100) % 100;
        var cd = v % 100;
        if (validYMD(cy, cm, cd)) return makeUTC(cy, cm, cd);
        return null;
      }
      if (v > 2000000 && v < 3000000) { // Julian day number
        return new Date(Math.round((v - 2440587.5) * 86400000));
      }
      if (Math.abs(v) >= 1e12) return new Date(v);      // epoch ms
      return new Date(Math.round(v * 1000));            // epoch seconds
    }
    if (typeof v !== 'string') return null;
    var s = v.trim();
    if (s === '') return null;
    var m = ISO_DT_RE.exec(s);
    if (m) {
      var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
      var h = Number(m[4]), mi = Number(m[5]);
      var sec = m[6] ? Number(m[6]) : 0;
      var ms = m[7] ? Number((m[7] + '000').slice(0, 3)) : 0;
      if (!validYMD(y, mo, d) || h > 23 || mi > 59 || sec > 60) return null;
      var dt = makeUTC(y, mo, d, h, mi, sec, ms);
      if (m[8]) dt = new Date(dt.getTime() - parseOffsetMinutes(m[8]) * 60000);
      return dt;
    }
    m = ISO_RE.exec(s);
    if (m) {
      var y2 = Number(m[1]), mo2 = Number(m[2]), d2 = Number(m[3]);
      if (!validYMD(y2, mo2, d2)) return null;
      return makeUTC(y2, mo2, d2);
    }
    m = TIME_RE.exec(s);
    if (m) {
      var th = Number(m[1]), tm = Number(m[2]);
      var ts = m[3] ? Number(m[3]) : 0;
      var tms = m[4] ? Number((m[4] + '000').slice(0, 3)) : 0;
      if (th > 23 || tm > 59 || ts > 60) return null;
      return makeUTC(1970, 1, 1, th, tm, ts, tms);
    }
    m = COMPACT_RE.exec(s);
    if (m) {
      var y3 = Number(m[1]), mo3 = Number(m[2]), d3 = Number(m[3]);
      if (!validYMD(y3, mo3, d3)) return null;
      return makeUTC(y3, mo3, d3);
    }
    // Last resort: let the host parser try (e.g. 'Jan 5 2026'), then take
    // its local components. Guarded so garbage stays null.
    var host = new Date(s);
    if (!isNaN(host.getTime()) && /[a-zA-Z]/.test(s)) return utcCopy(host);
    return null;
  }

  function nowInternal(ctx) {
    if (ctx && !isNull(ctx.now)) {
      var parsed = parseDate(ctx.now);
      if (parsed) return parsed;
    }
    return utcCopy(new Date());
  }

  function dayOfYear(d) {
    var start = makeUTC(d.getUTCFullYear(), 1, 1);
    var cur = makeUTC(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    return Math.round((cur - start) / 86400000) + 1;
  }

  // ISO-8601 week date: returns { year, week, weekday } with weekday 1=Mon.
  function isoWeekParts(d) {
    var date = makeUTC(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    var weekday = ((date.getUTCDay() + 6) % 7) + 1; // Mon=1 .. Sun=7
    // Shift to the Thursday of this week; its year is the ISO year.
    date.setUTCDate(date.getUTCDate() + (4 - weekday));
    var isoYear = date.getUTCFullYear();
    var yearStart = makeUTC(isoYear, 1, 1);
    var week = Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
    return { year: isoYear, week: week, weekday: weekday };
  }

  var UNIT_ALIASES = {
    year: 'year', years: 'year', yr: 'year', yrs: 'year', y: 'year',
    quarter: 'quarter', quarters: 'quarter', qtr: 'quarter', q: 'quarter',
    month: 'month', months: 'month', mon: 'month', mons: 'month',
    week: 'week', weeks: 'week', wk: 'week', w: 'week',
    day: 'day', days: 'day', d: 'day',
    hour: 'hour', hours: 'hour', hr: 'hour', hrs: 'hour', h: 'hour',
    minute: 'minute', minutes: 'minute', min: 'minute', mins: 'minute',
    second: 'second', seconds: 'second', sec: 'second', secs: 'second', s: 'second',
    millisecond: 'millisecond', milliseconds: 'millisecond', ms: 'millisecond'
  };
  function normalizeUnit(u) {
    if (typeof u !== 'string') return null;
    return UNIT_ALIASES[u.trim().toLowerCase()] || null;
  }
  var UNIT_MS = {
    millisecond: 1, second: 1000, minute: 60000, hour: 3600000,
    day: 86400000, week: 604800000
  };

  function addToDate(d, amount, unit) {
    var out = new Date(d.getTime());
    if (unit === 'year' || unit === 'quarter' || unit === 'month') {
      var months = unit === 'year' ? amount * 12
        : unit === 'quarter' ? amount * 3 : amount;
      var total = (out.getUTCFullYear() * 12 + out.getUTCMonth()) + months;
      var ny = Math.floor(total / 12);
      var nm = total - ny * 12; // 0-based
      // Clamp the day: Jan 31 + 1 month -> Feb 28/29, never Mar 2/3.
      var nd = Math.min(out.getUTCDate(), daysInMonth(ny, nm + 1));
      out = makeUTC(ny, nm + 1, nd, out.getUTCHours(), out.getUTCMinutes(),
        out.getUTCSeconds(), out.getUTCMilliseconds());
      return out;
    }
    var step = UNIT_MS[unit];
    if (!step) return null;
    return new Date(out.getTime() + amount * step);
  }

  // Whole units from b to a (a - b), truncated toward zero. Month/quarter/
  // year use calendar arithmetic so Jan 31 -> Feb 28 counts as one month.
  function diffDates(a, b, unit) {
    if (unit === 'year' || unit === 'quarter' || unit === 'month') {
      var sign = a >= b ? 1 : -1;
      var lo = sign > 0 ? b : a;
      var hi = sign > 0 ? a : b;
      var months = (hi.getUTCFullYear() - lo.getUTCFullYear()) * 12 +
        (hi.getUTCMonth() - lo.getUTCMonth());
      var probe = addToDate(lo, months, 'month');
      if (probe > hi) months -= 1;
      if (unit === 'month') return sign * months;
      if (unit === 'quarter') return sign * Math.trunc(months / 3);
      return sign * Math.trunc(months / 12);
    }
    var step = UNIT_MS[unit];
    if (!step) return null;
    return Math.trunc((a.getTime() - b.getTime()) / step);
  }

  var MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];
  var MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday',
    'Friday', 'Saturday'];
  var DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  function strftime(fmt, d) {
    var out = '';
    for (var i = 0; i < fmt.length; i++) {
      var c = fmt.charAt(i);
      if (c !== '%' || i === fmt.length - 1) { out += c; continue; }
      var code = fmt.charAt(++i);
      switch (code) {
        case 'Y': out += pad4(d.getUTCFullYear()); break;
        case 'y': out += pad2(((d.getUTCFullYear() % 100) + 100) % 100); break;
        case 'm': out += pad2(d.getUTCMonth() + 1); break;
        case 'd': out += pad2(d.getUTCDate()); break;
        case 'e': out += String(d.getUTCDate()); break;
        case 'H': out += pad2(d.getUTCHours()); break;
        case 'k': out += String(d.getUTCHours()); break;
        case 'I': out += pad2(((d.getUTCHours() + 11) % 12) + 1); break;
        case 'l': out += String(((d.getUTCHours() + 11) % 12) + 1); break;
        case 'M': out += pad2(d.getUTCMinutes()); break;
        case 'S': out += pad2(d.getUTCSeconds()); break;
        case 'f': out += pad3(d.getUTCMilliseconds()); break;
        case 'p': out += d.getUTCHours() < 12 ? 'AM' : 'PM'; break;
        case 'j': {
          var doy = String(dayOfYear(d));
          while (doy.length < 3) doy = '0' + doy;
          out += doy;
          break;
        }
        case 'w': out += String(d.getUTCDay()); break; // 0 = Sunday
        case 'u': out += String(isoWeekParts(d).weekday); break;
        case 'V': out += pad2(isoWeekParts(d).week); break;
        case 'G': out += pad4(isoWeekParts(d).year); break;
        case 'B': out += MONTH_NAMES[d.getUTCMonth()]; break;
        case 'b': case 'h': out += MONTH_SHORT[d.getUTCMonth()]; break;
        case 'A': out += DAY_NAMES[d.getUTCDay()]; break;
        case 'a': out += DAY_SHORT[d.getUTCDay()]; break;
        case 'F': out += formatDate(d); break;
        case 'T': out += formatTimeParts(d.getUTCHours(), d.getUTCMinutes(),
          d.getUTCSeconds(), 0); break;
        case 'R': out += pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()); break;
        case 'r': {
          var h12 = ((d.getUTCHours() + 11) % 12) + 1;
          out += pad2(h12) + ':' + pad2(d.getUTCMinutes()) + ':' +
            pad2(d.getUTCSeconds()) + ' ' + (d.getUTCHours() < 12 ? 'AM' : 'PM');
          break;
        }
        case 'D': out += pad2(d.getUTCMonth() + 1) + '/' +
          pad2(d.getUTCDate()) + '/' +
          pad2(((d.getUTCFullYear() % 100) + 100) % 100); break;
        case 's': out += String(Math.floor(d.getTime() / 1000)); break;
        case 'n': out += '\n'; break;
        case 't': out += '\t'; break;
        case '%': out += '%'; break;
        default: out += '%' + code; break; // unknown codes pass through
      }
    }
    return out;
  }

  /* ========================= encoding / hashing ========================== */

  function utf8Bytes(s) {
    var bytes = [];
    for (var i = 0; i < s.length; i++) {
      var cp = s.codePointAt(i);
      if (cp > 0xffff) i++; // skip the low surrogate
      if (cp < 0x80) {
        bytes.push(cp);
      } else if (cp < 0x800) {
        bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
      } else if (cp < 0x10000) {
        bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f));
      } else {
        bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      }
    }
    return bytes;
  }

  function utf8Decode(bytes) {
    var out = '';
    var i = 0;
    while (i < bytes.length) {
      var b = bytes[i];
      var cp, extra;
      if (b < 0x80) { cp = b; extra = 0; }
      else if ((b & 0xe0) === 0xc0) { cp = b & 0x1f; extra = 1; }
      else if ((b & 0xf0) === 0xe0) { cp = b & 0x0f; extra = 2; }
      else if ((b & 0xf8) === 0xf0) { cp = b & 0x07; extra = 3; }
      else return null;
      if (i + extra >= bytes.length && extra > 0) return null;
      for (var j = 1; j <= extra; j++) {
        var cb = bytes[i + j];
        if ((cb & 0xc0) !== 0x80) return null;
        cp = (cp << 6) | (cb & 0x3f);
      }
      out += String.fromCodePoint(cp);
      i += extra + 1;
    }
    return out;
  }

  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function base64Encode(s) {
    var bytes = utf8Bytes(s);
    var out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var b0 = bytes[i];
      var b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
      var b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
      out += B64.charAt(b0 >> 2);
      out += B64.charAt(((b0 & 3) << 4) | (b1 >> 4));
      out += i + 1 < bytes.length ? B64.charAt(((b1 & 15) << 2) | (b2 >> 6)) : '=';
      out += i + 2 < bytes.length ? B64.charAt(b2 & 63) : '=';
    }
    return out;
  }
  function base64Decode(s) {
    var clean = s.replace(/\s+/g, '');
    if (clean.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(clean)) return null;
    var bytes = [];
    for (var i = 0; i < clean.length; i += 4) {
      var v = [];
      for (var j = 0; j < 4; j++) {
        var ch = clean.charAt(i + j);
        v.push(ch === '=' ? 0 : B64.indexOf(ch));
      }
      bytes.push((v[0] << 2) | (v[1] >> 4));
      if (clean.charAt(i + 2) !== '=') bytes.push(((v[1] & 15) << 4) | (v[2] >> 2));
      if (clean.charAt(i + 3) !== '=') bytes.push(((v[2] & 3) << 6) | v[3]);
    }
    var text = utf8Decode(bytes);
    if (text !== null) return text;
    // Not valid UTF-8: hand back the raw bytes as latin-1 characters.
    return bytes.map(function (b) { return String.fromCharCode(b); }).join('');
  }

  var CRC_TABLE = null;
  function crc32(s) {
    if (!CRC_TABLE) {
      CRC_TABLE = [];
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) {
          c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        CRC_TABLE.push(c >>> 0);
      }
    }
    var bytes = utf8Bytes(s);
    var crc = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function fnv1a(s) {
    var bytes = utf8Bytes(s);
    var hash = 0x811c9dc5;
    for (var i = 0; i < bytes.length; i++) {
      hash ^= bytes[i];
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
  }

  function rotr(x, n) { return ((x >>> n) | (x << (32 - n))) >>> 0; }

  // SHA-256 with constants derived from prime roots at first use, so no
  // 64-entry table has to be trusted (or typed) by hand.
  var SHA256_K = null;
  var SHA256_H0 = null;
  function sha256Init() {
    var primes = [];
    var candidate = 2;
    while (primes.length < 64) {
      var prime = true;
      for (var i = 2; i * i <= candidate; i++) {
        if (candidate % i === 0) { prime = false; break; }
      }
      if (prime) primes.push(candidate);
      candidate++;
    }
    SHA256_H0 = primes.slice(0, 8).map(function (p) {
      var frac = Math.sqrt(p) % 1;
      return Math.floor(frac * 4294967296) >>> 0;
    });
    SHA256_K = primes.map(function (p) {
      var frac = Math.cbrt(p) % 1;
      return Math.floor(frac * 4294967296) >>> 0;
    });
  }
  function sha256Hex(s) {
    if (!SHA256_K) sha256Init();
    var bytes = utf8Bytes(s);
    var bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    // 64-bit big-endian bit length (inputs here never approach 2^32 bits).
    bytes.push(0, 0, 0, 0);
    bytes.push((bitLen >>> 24) & 0xff, (bitLen >>> 16) & 0xff,
      (bitLen >>> 8) & 0xff, bitLen & 0xff);
    var h = SHA256_H0.slice();
    var w = new Array(64);
    for (var block = 0; block < bytes.length; block += 64) {
      var t;
      for (t = 0; t < 16; t++) {
        var o = block + t * 4;
        w[t] = ((bytes[o] << 24) | (bytes[o + 1] << 16) |
          (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
      }
      for (t = 16; t < 64; t++) {
        var s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
        var s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3];
      var e = h[4], f = h[5], g = h[6], hh = h[7];
      for (t = 0; t < 64; t++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var temp1 = (hh + S1 + ch + SHA256_K[t] + w[t]) >>> 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) >>> 0;
        hh = g; g = f; f = e;
        e = (d + temp1) >>> 0;
        d = c; c = b; b = a;
        a = (temp1 + temp2) >>> 0;
      }
      h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0;
      h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
      h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0;
      h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
    }
    return h.map(function (x) {
      var hex = x.toString(16);
      while (hex.length < 8) hex = '0' + hex;
      return hex;
    }).join('');
  }

  /* ========================= text similarity ============================= */

  function levenshtein(a, b) {
    var ac = codePoints(a), bc = codePoints(b);
    if (ac.length === 0) return bc.length;
    if (bc.length === 0) return ac.length;
    var prev = [];
    var curr = [];
    var i, j;
    for (j = 0; j <= bc.length; j++) prev[j] = j;
    for (i = 1; i <= ac.length; i++) {
      curr[0] = i;
      for (j = 1; j <= bc.length; j++) {
        var cost = ac[i - 1] === bc[j - 1] ? 0 : 1;
        curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      }
      var tmp = prev; prev = curr; curr = tmp;
    }
    return prev[bc.length];
  }

  function jaro(a, b) {
    if (a === b) return 1;
    var ac = codePoints(a), bc = codePoints(b);
    if (ac.length === 0 || bc.length === 0) return 0;
    var matchDist = Math.max(Math.floor(Math.max(ac.length, bc.length) / 2) - 1, 0);
    var aMatched = new Array(ac.length).fill(false);
    var bMatched = new Array(bc.length).fill(false);
    var matches = 0;
    var i, j;
    for (i = 0; i < ac.length; i++) {
      var lo = Math.max(0, i - matchDist);
      var hi = Math.min(bc.length - 1, i + matchDist);
      for (j = lo; j <= hi; j++) {
        if (!bMatched[j] && ac[i] === bc[j]) {
          aMatched[i] = true;
          bMatched[j] = true;
          matches++;
          break;
        }
      }
    }
    if (matches === 0) return 0;
    var transpositions = 0;
    var k = 0;
    for (i = 0; i < ac.length; i++) {
      if (!aMatched[i]) continue;
      while (!bMatched[k]) k++;
      if (ac[i] !== bc[k]) transpositions++;
      k++;
    }
    transpositions = Math.floor(transpositions / 2);
    return (matches / ac.length + matches / bc.length +
      (matches - transpositions) / matches) / 3;
  }

  function soundex(s) {
    var letters = s.toUpperCase().replace(/[^A-Z]/g, '');
    if (letters === '') return null;
    var codes = {
      B: '1', F: '1', P: '1', V: '1',
      C: '2', G: '2', J: '2', K: '2', Q: '2', S: '2', X: '2', Z: '2',
      D: '3', T: '3', L: '4', M: '5', N: '5', R: '6'
    };
    var first = letters.charAt(0);
    var prevCode = codes[first] || '';
    var digits = '';
    for (var i = 1; i < letters.length && digits.length < 3; i++) {
      var ch = letters.charAt(i);
      var code = codes[ch] || '';
      // H and W do not break adjacency; vowels do.
      if (code !== '' && code !== prevCode) digits += code;
      if (ch !== 'H' && ch !== 'W') prevCode = code;
    }
    while (digits.length < 3) digits += '0';
    return first + digits;
  }

  /* ============================== JSON =================================== */

  function jsonParse(v) {
    if (Array.isArray(v) || (v !== null && typeof v === 'object' &&
        !(v instanceof Date))) {
      return { ok: true, value: v };
    }
    if (typeof v !== 'string') return { ok: false, value: null };
    try {
      return { ok: true, value: JSON.parse(v) };
    } catch (e) {
      return { ok: false, value: null };
    }
  }

  // Parse '$.a.b[0].c', '$["a b"]', '$.a[*]' into path tokens.
  function jsonPathTokens(path) {
    if (typeof path !== 'string' || path.charAt(0) !== '$') return null;
    var tokens = [];
    var i = 1;
    while (i < path.length) {
      var c = path.charAt(i);
      if (c === '.') {
        i++;
        if (path.charAt(i) === '*') { tokens.push('*'); i++; continue; }
        var start = i;
        while (i < path.length && /[A-Za-z0-9_$]/.test(path.charAt(i))) i++;
        if (i === start) return null;
        tokens.push(path.slice(start, i));
      } else if (c === '[') {
        var close = path.indexOf(']', i);
        if (close === -1) return null;
        var inner = path.slice(i + 1, close).trim();
        if (inner === '*') {
          tokens.push('*');
        } else if (/^-?\d+$/.test(inner)) {
          tokens.push(Number(inner));
        } else if (/^".*"$/.test(inner) || /^'.*'$/.test(inner)) {
          tokens.push(inner.slice(1, -1));
        } else {
          return null;
        }
        i = close + 1;
      } else {
        return null;
      }
    }
    return tokens;
  }

  var JSON_MISSING = { missing: true };
  function jsonWalk(value, tokens, pos) {
    if (pos >= tokens.length) return value;
    var token = tokens[pos];
    if (token === '*') {
      var items = Array.isArray(value) ? value
        : (value !== null && typeof value === 'object'
          ? Object.keys(value).map(function (k) { return value[k]; }) : null);
      if (!items) return JSON_MISSING;
      var collected = [];
      for (var i = 0; i < items.length; i++) {
        var sub = jsonWalk(items[i], tokens, pos + 1);
        if (sub !== JSON_MISSING) collected.push(sub);
      }
      return collected;
    }
    if (Array.isArray(value)) {
      var idx = typeof token === 'number' ? token : Number(token);
      if (!Number.isInteger(idx)) return JSON_MISSING;
      if (idx < 0) idx += value.length;
      if (idx < 0 || idx >= value.length) return JSON_MISSING;
      return jsonWalk(value[idx], tokens, pos + 1);
    }
    if (value !== null && typeof value === 'object') {
      if (!Object.prototype.hasOwnProperty.call(value, token)) return JSON_MISSING;
      return jsonWalk(value[token], tokens, pos + 1);
    }
    return JSON_MISSING;
  }

  function jsonExtractValue(doc, path) {
    var parsed = jsonParse(doc);
    if (!parsed.ok) return JSON_MISSING;
    var tokens = jsonPathTokens(path);
    if (!tokens) return JSON_MISSING;
    return jsonWalk(parsed.value, tokens, 0);
  }

  // Scalars come back as SQL values; objects/arrays as JSON text (SQLite).
  function jsonToSql(v) {
    if (v === JSON_MISSING || v === undefined) return null;
    if (v === null || typeof v === 'number' || typeof v === 'string') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    return JSON.stringify(v);
  }

  function jsonTypeName(v) {
    if (v === null) return 'null';
    if (Array.isArray(v)) return 'array';
    if (typeof v === 'object') return 'object';
    if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'real';
    if (typeof v === 'boolean') return 'true/false';
    return 'text';
  }

  function jsonDeepContains(haystack, needle) {
    if (valuesEqual(haystack, needle) &&
        typeof haystack !== 'object' && typeof needle !== 'object') {
      return true;
    }
    if (Array.isArray(haystack)) {
      return haystack.some(function (item) {
        return jsonDeepContains(item, needle);
      });
    }
    if (haystack !== null && typeof haystack === 'object' &&
        needle !== null && typeof needle === 'object' && !Array.isArray(needle)) {
      return Object.keys(needle).every(function (k) {
        return Object.prototype.hasOwnProperty.call(haystack, k) &&
          jsonDeepContains(haystack[k], needle[k]);
      });
    }
    return JSON.stringify(haystack) === JSON.stringify(needle);
  }

  // RFC 7396 JSON Merge Patch.
  function jsonMergePatch(target, patch) {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
      return patch;
    }
    var result = (target !== null && typeof target === 'object' &&
      !Array.isArray(target)) ? Object.assign({}, target) : {};
    Object.keys(patch).forEach(function (k) {
      if (patch[k] === null) {
        delete result[k];
      } else {
        result[k] = jsonMergePatch(result[k], patch[k]);
      }
    });
    return result;
  }

  /* ============================== regex ================================== */

  function compileRegex(pattern, flags) {
    if (typeof pattern !== 'string') return null;
    var f = '';
    if (typeof flags === 'string') {
      // Keep only flags JavaScript understands; drop duplicates.
      flags.split('').forEach(function (ch) {
        if ('dgimsuvy'.indexOf(ch) !== -1 && f.indexOf(ch) === -1) f += ch;
      });
    }
    try {
      return new RegExp(pattern, f);
    } catch (e) {
      return null;
    }
  }

  /* ============================ printf =================================== */

  // Supports %d %i %u %f %e %E %g %G %x %X %o %c %s %% with flags - + space
  // 0 #, field width and .precision. Missing arguments render as empty.
  function printfFormat(fmt, args) {
    var argIndex = 0;
    var out = '';
    var i = 0;
    while (i < fmt.length) {
      var c = fmt.charAt(i);
      if (c !== '%') { out += c; i++; continue; }
      if (fmt.charAt(i + 1) === '%') { out += '%'; i += 2; continue; }
      var m = /^%([-+ 0#]*)(\d+)?(?:\.(\d+))?([diufFeEgGxXocs])/.exec(fmt.slice(i));
      if (!m) { out += c; i++; continue; }
      i += m[0].length;
      var flags = m[1] || '';
      var width = m[2] ? Number(m[2]) : 0;
      var precision = m[3] !== undefined ? Number(m[3]) : null;
      var spec = m[4];
      var value = argIndex < args.length ? args[argIndex++] : null;
      var piece = '';
      var numeric = false;
      if (spec === 's') {
        piece = isNull(value) ? '' : (toText(value) || '');
        if (precision !== null) piece = codePoints(piece).slice(0, precision).join('');
      } else if (spec === 'c') {
        var code = toInt(value);
        piece = isNaN(code) ? '' : String.fromCodePoint(
          Math.min(Math.max(code, 0), 0x10ffff));
      } else {
        numeric = true;
        var n = toNum(value);
        if (isNaN(n) || !isFinite(n)) {
          piece = '';
          numeric = false;
        } else if (spec === 'd' || spec === 'i' || spec === 'u') {
          var intVal = Math.trunc(n);
          if (spec === 'u' && intVal < 0) intVal = intVal >>> 0;
          piece = String(Math.abs(intVal));
          if (precision !== null) {
            while (piece.length < precision) piece = '0' + piece;
          }
          if (intVal < 0) piece = '-' + piece;
          else if (flags.indexOf('+') !== -1) piece = '+' + piece;
          else if (flags.indexOf(' ') !== -1) piece = ' ' + piece;
        } else if (spec === 'x' || spec === 'X' || spec === 'o') {
          var base = spec === 'o' ? 8 : 16;
          var mag = Math.abs(Math.trunc(n)).toString(base);
          if (precision !== null) {
            while (mag.length < precision) mag = '0' + mag;
          }
          if (flags.indexOf('#') !== -1 && Math.trunc(n) !== 0) {
            mag = (spec === 'o' ? '0' : '0x') + mag;
          }
          piece = (n < 0 ? '-' : '') + (spec === 'X' ? mag.toUpperCase() : mag);
        } else if (spec === 'f' || spec === 'F') {
          piece = n.toFixed(precision === null ? 6 : precision);
          if (flags.indexOf('#') !== -1 && piece.indexOf('.') === -1) piece += '.';
          if (n >= 0 && flags.indexOf('+') !== -1) piece = '+' + piece;
          else if (n >= 0 && flags.indexOf(' ') !== -1) piece = ' ' + piece;
        } else if (spec === 'e' || spec === 'E') {
          piece = n.toExponential(precision === null ? 6 : precision);
          if (spec === 'E') piece = piece.toUpperCase();
          if (n >= 0 && flags.indexOf('+') !== -1) piece = '+' + piece;
        } else { // g / G
          var prec = precision === null ? 6 : Math.max(precision, 1);
          piece = String(Number(n.toPrecision(prec)));
          if (spec === 'G') piece = piece.toUpperCase();
          if (n >= 0 && flags.indexOf('+') !== -1) piece = '+' + piece;
        }
      }
      if (piece.length < width) {
        var padLen = width - piece.length;
        if (flags.indexOf('-') !== -1) {
          piece = piece + ' '.repeat(padLen);
        } else if (numeric && flags.indexOf('0') !== -1 && precision === null) {
          var sign = '';
          if (piece.charAt(0) === '-' || piece.charAt(0) === '+' ||
              piece.charAt(0) === ' ') {
            sign = piece.charAt(0);
            piece = piece.slice(1);
          }
          piece = sign + '0'.repeat(padLen) + piece;
        } else {
          piece = ' '.repeat(padLen) + piece;
        }
      }
      out += piece;
    }
    return out;
  }

  /* ============================ scalar registry ========================== */

  var scalar = {};

  function defScalar(names, fn) {
    names.forEach(function (name) { scalar[name] = fn; });
  }
  // One numeric argument in, one number (or null) out.
  function num1(fn) {
    return function (args) {
      if (args.length < 1 || isNull(args[0])) return null;
      var n = toNum(args[0]);
      if (isNaN(n)) return null;
      var r = fn(n);
      return (typeof r === 'number' && isFinite(r)) ? r : null;
    };
  }
  function num2(fn) {
    return function (args) {
      if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
      var a = toNum(args[0]), b = toNum(args[1]);
      if (isNaN(a) || isNaN(b)) return null;
      var r = fn(a, b);
      return (typeof r === 'number' && isFinite(r)) ? r : null;
    };
  }
  function text1(fn) {
    return function (args) {
      if (args.length < 1 || isNull(args[0])) return null;
      var s = toText(args[0]);
      if (s === null) return null;
      return fn(s, args);
    };
  }

  /* ------------------------------ math ---------------------------------- */

  defScalar(['ABS'], num1(function (n) { return Math.abs(n); }));
  defScalar(['CEIL', 'CEILING'], num1(function (n) { return Math.ceil(n); }));
  defScalar(['FLOOR'], num1(function (n) { return Math.floor(n); }));
  defScalar(['SIGN'], num1(function (n) {
    return n > 0 ? 1 : n < 0 ? -1 : 0;
  }));
  defScalar(['SQRT'], num1(function (n) {
    return n < 0 ? NaN : Math.sqrt(n);
  }));
  defScalar(['CBRT'], num1(function (n) { return Math.cbrt(n); }));
  defScalar(['EXP'], num1(function (n) { return Math.exp(n); }));
  defScalar(['LN'], num1(function (n) {
    return n <= 0 ? NaN : Math.log(n);
  }));
  defScalar(['LOG10'], num1(function (n) {
    return n <= 0 ? NaN : Math.log10(n);
  }));
  defScalar(['LOG2'], num1(function (n) {
    return n <= 0 ? NaN : Math.log2(n);
  }));
  // LOG(x) is base 10 (SQLite); LOG(base, x) takes an explicit base.
  defScalar(['LOG'], function (args) {
    if (args.length < 1 || anyNull(args.slice(0, 2))) return null;
    if (args.length >= 2) {
      var base = toNum(args[0]), x = toNum(args[1]);
      if (isNaN(base) || isNaN(x) || base <= 0 || base === 1 || x <= 0) return null;
      var r = Math.log(x) / Math.log(base);
      return isFinite(r) ? r : null;
    }
    var n = toNum(args[0]);
    if (isNaN(n) || n <= 0) return null;
    return Math.log10(n);
  });
  defScalar(['SIN'], num1(Math.sin));
  defScalar(['COS'], num1(Math.cos));
  defScalar(['TAN'], num1(Math.tan));
  defScalar(['ASIN'], num1(function (n) {
    return (n < -1 || n > 1) ? NaN : Math.asin(n);
  }));
  defScalar(['ACOS'], num1(function (n) {
    return (n < -1 || n > 1) ? NaN : Math.acos(n);
  }));
  defScalar(['ATAN'], num1(Math.atan));
  defScalar(['SINH'], num1(Math.sinh));
  defScalar(['COSH'], num1(Math.cosh));
  defScalar(['TANH'], num1(Math.tanh));
  defScalar(['ATAN2'], num2(function (y, x) { return Math.atan2(y, x); }));
  defScalar(['HYPOT'], function (args) {
    if (args.length < 1 || anyNull(args)) return null;
    var nums = args.map(toNum);
    if (nums.some(isNaN)) return null;
    var r = Math.hypot.apply(null, nums);
    return isFinite(r) ? r : null;
  });
  defScalar(['POWER', 'POW'], num2(function (a, b) {
    if (a === 0 && b < 0) return NaN;
    if (a < 0 && !Number.isInteger(b)) return NaN;
    return Math.pow(a, b);
  }));
  // Remainder with the sign of the dividend (SQLite % / MySQL MOD).
  defScalar(['MOD'], num2(function (a, b) {
    if (b === 0) return NaN;
    return a % b;
  }));
  defScalar(['DEGREES'], num1(function (n) { return n * 180 / Math.PI; }));
  defScalar(['RADIANS'], num1(function (n) { return n * Math.PI / 180; }));

  // ROUND uses half-away-from-zero, like SQLite: ROUND(2.5)=3, ROUND(-2.5)=-3.
  function roundHalfAway(n, digits) {
    var factor = Math.pow(10, digits);
    var scaled = n * factor;
    if (!isFinite(scaled)) return n;
    var rounded = Math.sign(scaled) * Math.round(Math.abs(scaled));
    return rounded / factor;
  }
  defScalar(['ROUND'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var n = toNum(args[0]);
    if (isNaN(n) || !isFinite(n)) return null;
    var digits = 0;
    if (args.length >= 2) {
      if (isNull(args[1])) return null;
      digits = toInt(args[1]);
      if (isNaN(digits)) return null;
      digits = Math.max(-15, Math.min(15, digits));
    }
    return roundHalfAway(n, digits);
  });
  defScalar(['TRUNC', 'TRUNCATE'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var n = toNum(args[0]);
    if (isNaN(n) || !isFinite(n)) return null;
    var digits = 0;
    if (args.length >= 2) {
      if (isNull(args[1])) return null;
      digits = toInt(args[1]);
      if (isNaN(digits)) return null;
      digits = Math.max(-15, Math.min(15, digits));
    }
    var factor = Math.pow(10, digits);
    return Math.trunc(n * factor) / factor;
  });

  defScalar(['PI'], function () { return Math.PI; });
  defScalar(['TAU'], function () { return Math.PI * 2; });
  defScalar(['EULER'], function () { return Math.E; });

  function randomValue(ctx) {
    if (ctx && typeof ctx.random === 'function') {
      var v = ctx.random();
      if (typeof v === 'number' && v >= 0 && v < 1) return v;
    }
    return Math.random();
  }
  defScalar(['RANDOM'], function (args, ctx) {
    return randomValue(ctx);
  });
  defScalar(['RANDOM_INT'], function (args, ctx) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var lo = toInt(args[0]), hi = toInt(args[1]);
    if (isNaN(lo) || isNaN(hi)) return null;
    if (lo > hi) { var t = lo; lo = hi; hi = t; }
    return lo + Math.floor(randomValue(ctx) * (hi - lo + 1));
  });
  defScalar(['RANDOM_UUID', 'UUID'], function (args, ctx) {
    var bytes = [];
    var cryptoObj = globalThis.crypto;
    if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
      var buf = new Uint8Array(16);
      cryptoObj.getRandomValues(buf);
      bytes = Array.from(buf);
    } else {
      for (var i = 0; i < 16; i++) {
        bytes.push(Math.floor(randomValue(ctx) * 256));
      }
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10xx
    var hex = bytes.map(function (b) {
      return (b < 16 ? '0' : '') + b.toString(16);
    }).join('');
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' +
      hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
  });

  function gcd2(a, b) {
    a = Math.abs(a); b = Math.abs(b);
    while (b !== 0) { var t = a % b; a = b; b = t; }
    return a;
  }
  defScalar(['GCD'], function (args) {
    if (args.length < 1 || anyNull(args)) return null;
    var result = 0;
    for (var i = 0; i < args.length; i++) {
      var n = toInt(args[i]);
      if (isNaN(n)) return null;
      result = gcd2(result, n);
    }
    return result;
  });
  defScalar(['LCM'], function (args) {
    if (args.length < 1 || anyNull(args)) return null;
    var result = 1;
    for (var i = 0; i < args.length; i++) {
      var n = toInt(args[i]);
      if (isNaN(n)) return null;
      if (n === 0) return 0;
      result = Math.abs(result / gcd2(result, n) * n);
      if (!isFinite(result)) return null;
    }
    return result;
  });

  // Lanczos approximation of the gamma function (g = 7, 9 coefficients).
  var LANCZOS = [0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  function gamma(z) {
    if (z < 0.5) {
      return Math.PI / (Math.sin(Math.PI * z) * gamma(1 - z));
    }
    z -= 1;
    var x = LANCZOS[0];
    for (var i = 1; i < LANCZOS.length; i++) {
      x += LANCZOS[i] / (z + i);
    }
    var t = z + LANCZOS.length - 1.5;
    return Math.sqrt(2 * Math.PI) * Math.pow(t, z + 0.5) * Math.exp(-t) * x;
  }
  defScalar(['GAMMA'], num1(function (n) {
    if (Number.isInteger(n) && n <= 0) return NaN; // poles
    return gamma(n);
  }));
  defScalar(['FACTORIAL'], num1(function (n) {
    if (n < 0) return NaN;
    if (Number.isInteger(n)) {
      if (n > 170) return NaN; // beyond double range
      var r = 1;
      for (var i = 2; i <= n; i++) r *= i;
      return r;
    }
    return gamma(n + 1);
  }));
  defScalar(['IS_PRIME'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var n = toInt(args[0]);
    if (isNaN(n)) return null;
    if (n < 2) return 0;
    if (n % 2 === 0) return n === 2 ? 1 : 0;
    if (n % 3 === 0) return n === 3 ? 1 : 0;
    for (var i = 5; i * i <= n; i += 6) {
      if (n % i === 0 || n % (i + 2) === 0) return 0;
    }
    return 1;
  });
  defScalar(['FIBONACCI'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var n = toInt(args[0]);
    if (isNaN(n) || n < 0 || n > 78) return null; // F(79) exceeds 2^53
    var a = 0, b = 1;
    for (var i = 0; i < n; i++) { var t = a + b; a = b; b = t; }
    return a;
  });
  defScalar(['CLAMP'], function (args) {
    if (args.length < 3 || anyNull(args.slice(0, 3))) return null;
    var x = toNum(args[0]), lo = toNum(args[1]), hi = toNum(args[2]);
    if (isNaN(x) || isNaN(lo) || isNaN(hi)) return null;
    if (lo > hi) { var t = lo; lo = hi; hi = t; }
    return Math.min(hi, Math.max(lo, x));
  });

  /* --------------------------- bitwise ---------------------------------- */

  function bitOp(fn) {
    return function (args) {
      if (args.length < 1 || anyNull(args)) return null;
      var result = null;
      for (var i = 0; i < args.length; i++) {
        var n = toInt(args[i]);
        if (isNaN(n)) return null;
        result = result === null ? n : fn(result, n);
      }
      return result;
    };
  }
  defScalar(['BITAND'], bitOp(function (a, b) { return a & b; }));
  defScalar(['BITOR'], bitOp(function (a, b) { return a | b; }));
  defScalar(['BITXOR'], bitOp(function (a, b) { return a ^ b; }));
  defScalar(['BITNOT'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var n = toInt(args[0]);
    return isNaN(n) ? null : ~n;
  });
  defScalar(['SHIFT_LEFT'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var n = toInt(args[0]), s = toInt(args[1]);
    if (isNaN(n) || isNaN(s) || s < 0 || s > 63) return null;
    return n << s;
  });
  defScalar(['SHIFT_RIGHT'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var n = toInt(args[0]), s = toInt(args[1]);
    if (isNaN(n) || isNaN(s) || s < 0 || s > 63) return null;
    return n >> s;
  });
  defScalar(['BIT_COUNT'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var n = toInt(args[0]) >>> 0;
    if (isNaN(toNum(args[0]))) return null;
    var count = 0;
    while (n !== 0) { count += n & 1; n >>>= 1; }
    return count;
  });

  /* ----------------------------- strings -------------------------------- */

  defScalar(['LENGTH', 'CHAR_LENGTH', 'CHARACTER_LENGTH'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    if (Array.isArray(args[0])) return args[0].length;
    var s = toText(args[0]);
    return s === null ? null : codePoints(s).length;
  });
  defScalar(['OCTET_LENGTH'], text1(function (s) {
    return utf8Bytes(s).length;
  }));
  defScalar(['BIT_LENGTH'], text1(function (s) {
    return utf8Bytes(s).length * 8;
  }));
  defScalar(['UPPER', 'UCASE'], text1(function (s) { return s.toUpperCase(); }));
  defScalar(['LOWER', 'LCASE'], text1(function (s) { return s.toLowerCase(); }));
  defScalar(['INITCAP'], text1(function (s) {
    return s.toLowerCase().replace(/(^|[^A-Za-z\u00C0-\u024F])([a-z\u00E0-\u024F])/g,
      function (m, sep, ch) { return sep + ch.toUpperCase(); });
  }));
  defScalar(['REVERSE'], text1(function (s) {
    return codePoints(s).reverse().join('');
  }));

  function trimWith(s, chars, side) {
    if (chars === null || chars === undefined) {
      if (side === 'left') return s.replace(/^\s+/, '');
      if (side === 'right') return s.replace(/\s+$/, '');
      return s.trim();
    }
    var set = {};
    codePoints(chars).forEach(function (ch) { set[ch] = true; });
    var cps = codePoints(s);
    var start = 0, end = cps.length;
    if (side !== 'right') {
      while (start < end && set[cps[start]]) start++;
    }
    if (side !== 'left') {
      while (end > start && set[cps[end - 1]]) end--;
    }
    return cps.slice(start, end).join('');
  }
  function makeTrim(side) {
    return function (args) {
      if (args.length < 1 || isNull(args[0])) return null;
      var s = toText(args[0]);
      if (s === null) return null;
      var chars = null;
      if (args.length >= 2) {
        if (isNull(args[1])) return null;
        chars = toText(args[1]);
        if (chars === null) return null;
      }
      return trimWith(s, chars, side);
    };
  }
  defScalar(['TRIM'], makeTrim('both'));
  defScalar(['LTRIM'], makeTrim('left'));
  defScalar(['RTRIM'], makeTrim('right'));

  // SQLite SUBSTR semantics: 1-based start, negative start counts from the
  // end, start 0 shortens the length by one, negative length returns the
  // characters preceding the start position.
  defScalar(['SUBSTR', 'SUBSTRING'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 3))) return null;
    var s = toText(args[0]);
    if (s === null) return null;
    var start = toInt(args[1]);
    if (isNaN(start)) return null;
    var cps = codePoints(s);
    var len = cps.length;
    var hasLen = args.length >= 3;
    var take = hasLen ? toInt(args[2]) : null;
    if (hasLen && isNaN(take)) return null;
    var from; // 0-based index of the first character considered
    if (start > 0) from = start - 1;
    else if (start < 0) from = len + start;
    else { from = 0; if (hasLen && take > 0) take -= 1; }
    if (!hasLen) {
      return cps.slice(Math.max(from, 0)).join('');
    }
    if (take >= 0) {
      var begin = Math.max(from, 0);
      var skipped = begin - from; // characters before the string eat length
      return cps.slice(begin, begin + Math.max(take - skipped, 0)).join('');
    }
    // Negative length: |take| characters ending just before `from`.
    var endIdx = Math.min(from, len);
    return cps.slice(Math.max(endIdx + take, 0), endIdx).join('');
  });

  defScalar(['LEFT'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var s = toText(args[0]);
    var n = toInt(args[1]);
    if (s === null || isNaN(n)) return null;
    var cps = codePoints(s);
    // Negative n (PostgreSQL style) drops |n| characters from the right.
    if (n < 0) return cps.slice(0, Math.max(cps.length + n, 0)).join('');
    return cps.slice(0, n).join('');
  });
  defScalar(['RIGHT'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var s = toText(args[0]);
    var n = toInt(args[1]);
    if (s === null || isNaN(n)) return null;
    var cps = codePoints(s);
    if (n < 0) return cps.slice(Math.min(-n, cps.length)).join('');
    return cps.slice(Math.max(cps.length - n, 0)).join('');
  });

  defScalar(['INSTR'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var s = toText(args[0]), sub = toText(args[1]);
    if (s === null || sub === null) return null;
    if (sub === '') return 1;
    var idx = s.indexOf(sub);
    if (idx === -1) return 0;
    return codePoints(s.slice(0, idx)).length + 1;
  });
  // POSITION(sub, s) and LOCATE(sub, s [, start]) mirror INSTR's argument
  // order swap that other dialects use.
  defScalar(['POSITION'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    return scalar.INSTR([args[1], args[0]]);
  });
  defScalar(['LOCATE'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 3))) return null;
    var sub = toText(args[0]), s = toText(args[1]);
    if (sub === null || s === null) return null;
    var start = args.length >= 3 ? toInt(args[2]) : 1;
    if (isNaN(start)) return null;
    var cps = codePoints(s);
    var from = Math.max(start - 1, 0);
    var haystack = cps.slice(from).join('');
    var idx = haystack.indexOf(sub);
    if (idx === -1) return 0;
    return from + codePoints(haystack.slice(0, idx)).length + 1;
  });

  defScalar(['REPLACE'], function (args) {
    if (args.length < 3 || anyNull(args.slice(0, 3))) return null;
    var s = toText(args[0]), from = toText(args[1]), to = toText(args[2]);
    if (s === null || from === null || to === null) return null;
    if (from === '') return s;
    return s.split(from).join(to);
  });
  defScalar(['TRANSLATE'], function (args) {
    if (args.length < 3 || anyNull(args.slice(0, 3))) return null;
    var s = toText(args[0]), from = toText(args[1]), to = toText(args[2]);
    if (s === null || from === null || to === null) return null;
    var fromCps = codePoints(from), toCps = codePoints(to);
    var map = {};
    fromCps.forEach(function (ch, i) {
      if (!(ch in map)) map[ch] = i < toCps.length ? toCps[i] : '';
    });
    return codePoints(s).map(function (ch) {
      return ch in map ? map[ch] : ch;
    }).join('');
  });
  // MySQL INSERT(str, pos, len, newstr): replace len chars at pos.
  defScalar(['INSERT_STR'], function (args) {
    if (args.length < 4 || anyNull(args.slice(0, 4))) return null;
    var s = toText(args[0]), pos = toInt(args[1]);
    var len = toInt(args[2]), insert = toText(args[3]);
    if (s === null || insert === null || isNaN(pos) || isNaN(len)) return null;
    var cps = codePoints(s);
    if (pos < 1 || pos > cps.length) return s;
    return cps.slice(0, pos - 1).join('') + insert +
      cps.slice(pos - 1 + Math.max(len, 0)).join('');
  });

  defScalar(['CONCAT'], function (args) {
    if (args.length < 1 || anyNull(args)) return null;
    var parts = [];
    for (var i = 0; i < args.length; i++) {
      var t = toText(args[i]);
      if (t === null) return null;
      parts.push(t);
    }
    return parts.join('');
  });
  // CONCAT_WS skips null values (but a null separator yields null).
  defScalar(['CONCAT_WS'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var sep = toText(args[0]);
    if (sep === null) return null;
    var parts = [];
    for (var i = 1; i < args.length; i++) {
      if (isNull(args[i])) continue;
      var t = toText(args[i]);
      if (t === null) return null;
      parts.push(t);
    }
    return parts.join(sep);
  });
  defScalar(['REPEAT'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var s = toText(args[0]), n = toInt(args[1]);
    if (s === null || isNaN(n)) return null;
    if (n <= 0) return '';
    if (tooLong(s.length * n)) return null;
    return s.repeat(n);
  });
  defScalar(['SPACE'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var n = toInt(args[0]);
    if (isNaN(n) || n <= 0) return n === 0 || n < 0 ? '' : null;
    if (tooLong(n)) return null;
    return ' '.repeat(n);
  });

  function makePad(side) {
    return function (args) {
      if (args.length < 2 || anyNull(args.slice(0, 3))) return null;
      var s = toText(args[0]);
      var target = toInt(args[1]);
      var pad = args.length >= 3 ? toText(args[2]) : ' ';
      if (s === null || pad === null || isNaN(target)) return null;
      if (target <= 0) return '';
      if (tooLong(target)) return null;
      var cps = codePoints(s);
      if (cps.length >= target) return cps.slice(0, target).join('');
      if (pad === '') return s;
      var need = target - cps.length;
      var padCps = codePoints(pad);
      var filler = '';
      while (codePoints(filler).length < need) filler += pad;
      filler = codePoints(filler).slice(0, need).join('');
      void padCps;
      return side === 'left' ? filler + s : s + filler;
    };
  }
  defScalar(['LPAD'], makePad('left'));
  defScalar(['RPAD'], makePad('right'));

  defScalar(['STARTS_WITH'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var s = toText(args[0]), prefix = toText(args[1]);
    if (s === null || prefix === null) return null;
    return s.startsWith(prefix) ? 1 : 0;
  });
  defScalar(['ENDS_WITH'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var s = toText(args[0]), suffix = toText(args[1]);
    if (s === null || suffix === null) return null;
    return s.endsWith(suffix) ? 1 : 0;
  });
  defScalar(['CONTAINS'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var s = toText(args[0]), sub = toText(args[1]);
    if (s === null || sub === null) return null;
    return s.indexOf(sub) !== -1 ? 1 : 0;
  });

  defScalar(['SPLIT_PART'], function (args) {
    if (args.length < 3 || anyNull(args.slice(0, 3))) return null;
    var s = toText(args[0]), delim = toText(args[1]), n = toInt(args[2]);
    if (s === null || delim === null || isNaN(n) || n === 0) return null;
    var parts = delim === '' ? codePoints(s) : s.split(delim);
    var idx = n > 0 ? n - 1 : parts.length + n;
    if (idx < 0 || idx >= parts.length) return '';
    return parts[idx];
  });
  // MySQL SUBSTRING_INDEX(str, delim, count): count>0 keeps the left part
  // up to the count-th delimiter; count<0 keeps the right part.
  defScalar(['SUBSTRING_INDEX'], function (args) {
    if (args.length < 3 || anyNull(args.slice(0, 3))) return null;
    var s = toText(args[0]), delim = toText(args[1]), count = toInt(args[2]);
    if (s === null || delim === null || isNaN(count)) return null;
    if (delim === '' || count === 0) return '';
    var parts = s.split(delim);
    if (count > 0) return parts.slice(0, count).join(delim);
    return parts.slice(count).join(delim);
  });
  defScalar(['FIND_IN_SET'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var needle = toText(args[0]), list = toText(args[1]);
    if (needle === null || list === null) return null;
    if (needle.indexOf(',') !== -1) return 0;
    var parts = list.split(',');
    for (var i = 0; i < parts.length; i++) {
      if (parts[i] === needle) return i + 1;
    }
    return 0;
  });
  defScalar(['WORD_COUNT'], text1(function (s) {
    var trimmed = s.trim();
    if (trimmed === '') return 0;
    return trimmed.split(/\s+/).length;
  }));

  defScalar(['ASCII', 'UNICODE'], text1(function (s) {
    if (s === '') return null;
    return s.codePointAt(0);
  }));
  defScalar(['CHR', 'CHAR'], function (args) {
    if (args.length < 1 || anyNull(args)) return null;
    var out = '';
    for (var i = 0; i < args.length; i++) {
      var code = toInt(args[i]);
      if (isNaN(code) || code < 0 || code > 0x10ffff) return null;
      if (code === 0) continue; // SQLite CHAR skips NUL
      out += String.fromCodePoint(code);
    }
    return out;
  });
  // SQL literal quoting: strings get single quotes with '' escaping,
  // numbers pass through bare, null becomes the text NULL.
  defScalar(['QUOTE'], function (args) {
    if (args.length < 1) return null;
    var v = args[0];
    if (isNull(v)) return 'NULL';
    if (typeof v === 'number') return isFinite(v) ? String(v) : 'NULL';
    if (typeof v === 'boolean') return v ? '1' : '0';
    var s = toText(v);
    if (s === null) return 'NULL';
    return "'" + s.replace(/'/g, "''") + "'";
  });

  defScalar(['HEX'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    if (typeof args[0] === 'number' || typeof args[0] === 'boolean') {
      var n = toInt(args[0]);
      if (isNaN(n)) return null;
      return (n < 0 ? '-' : '') + Math.abs(n).toString(16).toUpperCase();
    }
    var s = toText(args[0]);
    if (s === null) return null;
    return utf8Bytes(s).map(function (b) {
      return (b < 16 ? '0' : '') + b.toString(16).toUpperCase();
    }).join('');
  });
  defScalar(['UNHEX'], text1(function (s) {
    var clean = s.trim();
    if (clean.length % 2 !== 0 || /[^0-9a-fA-F]/.test(clean)) return null;
    var bytes = [];
    for (var i = 0; i < clean.length; i += 2) {
      bytes.push(parseInt(clean.slice(i, i + 2), 16));
    }
    var text = utf8Decode(bytes);
    if (text !== null) return text;
    return bytes.map(function (b) { return String.fromCharCode(b); }).join('');
  }));
  defScalar(['BASE64_ENCODE', 'TO_BASE64'], text1(function (s) {
    return base64Encode(s);
  }));
  defScalar(['BASE64_DECODE', 'FROM_BASE64'], text1(function (s) {
    return base64Decode(s);
  }));
  defScalar(['URL_ENCODE'], text1(function (s) {
    try { return encodeURIComponent(s); } catch (e) { return null; }
  }));
  defScalar(['URL_DECODE'], text1(function (s) {
    try { return decodeURIComponent(s.replace(/\+/g, ' ')); }
    catch (e) { return null; }
  }));
  defScalar(['CRC32'], text1(function (s) { return crc32(s); }));
  defScalar(['FNV1A'], text1(function (s) { return fnv1a(s); }));
  defScalar(['SHA256'], text1(function (s) { return sha256Hex(s); }));
  defScalar(['SOUNDEX'], text1(function (s) { return soundex(s); }));
  defScalar(['LEVENSHTEIN'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var a = toText(args[0]), b = toText(args[1]);
    if (a === null || b === null) return null;
    if (a.length > 2000 || b.length > 2000) return null;
    return levenshtein(a, b);
  });
  defScalar(['HAMMING_DISTANCE'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var a = toText(args[0]), b = toText(args[1]);
    if (a === null || b === null) return null;
    var ac = codePoints(a), bc = codePoints(b);
    if (ac.length !== bc.length) return null;
    var dist = 0;
    for (var i = 0; i < ac.length; i++) {
      if (ac[i] !== bc[i]) dist++;
    }
    return dist;
  });
  defScalar(['JARO_WINKLER'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var a = toText(args[0]), b = toText(args[1]);
    if (a === null || b === null) return null;
    var j = jaro(a, b);
    if (j <= 0.7) return j;
    var ac = codePoints(a), bc = codePoints(b);
    var prefix = 0;
    while (prefix < Math.min(4, ac.length, bc.length) &&
        ac[prefix] === bc[prefix]) {
      prefix++;
    }
    return j + prefix * 0.1 * (1 - j);
  });

  var ROMAN_TABLE = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'],
    [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'],
    [4, 'IV'], [1, 'I']
  ];
  defScalar(['TO_ROMAN'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var n = toInt(args[0]);
    if (isNaN(n) || n < 1 || n > 3999) return null;
    var out = '';
    ROMAN_TABLE.forEach(function (pair) {
      while (n >= pair[0]) { out += pair[1]; n -= pair[0]; }
    });
    return out;
  });
  defScalar(['FROM_ROMAN'], text1(function (s) {
    var upper = s.trim().toUpperCase();
    if (!/^(M{0,3})(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/.test(upper) ||
        upper === '') {
      return null;
    }
    var values = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
    var total = 0;
    for (var i = 0; i < upper.length; i++) {
      var cur = values[upper.charAt(i)];
      var next = i + 1 < upper.length ? values[upper.charAt(i + 1)] : 0;
      total += cur < next ? -cur : cur;
    }
    return total;
  }));

  defScalar(['PRINTF', 'FORMAT'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var fmt = toText(args[0]);
    if (fmt === null) return null;
    return printfFormat(fmt, args.slice(1));
  });
  // FORMAT_NUMBER(x [, decimals]) — thousands separators, fixed decimals.
  defScalar(['FORMAT_NUMBER'], function (args) {
    if (args.length < 1 || anyNull(args.slice(0, 2))) return null;
    var n = toNum(args[0]);
    if (isNaN(n) || !isFinite(n)) return null;
    var decimals = args.length >= 2 ? toInt(args[1]) : 2;
    if (isNaN(decimals)) return null;
    decimals = Math.max(0, Math.min(15, decimals));
    var fixed = Math.abs(roundHalfAway(n, decimals)).toFixed(decimals);
    var parts = fixed.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (n < 0 ? '-' : '') + parts.join('.');
  });

  /* ----------------------- conditional / type --------------------------- */

  defScalar(['COALESCE'], function (args) {
    for (var i = 0; i < args.length; i++) {
      if (!isNull(args[i])) return args[i];
    }
    return null;
  });
  defScalar(['IFNULL', 'NVL'], function (args) {
    if (args.length < 1) return null;
    if (!isNull(args[0])) return args[0];
    return args.length >= 2 ? args[1] : null;
  });
  defScalar(['NULLIF'], function (args) {
    if (args.length < 2) return null;
    if (isNull(args[0])) return null;
    return valuesEqual(args[0], args[1]) ? null : args[0];
  });
  defScalar(['IIF', 'IF'], function (args) {
    if (args.length < 3) return null;
    var cond = toBool(args[0]);
    return cond ? args[1] : args[2];
  });
  // ISNULL(x) -> 1/0; ISNULL(x, y) behaves like IFNULL (MySQL).
  defScalar(['ISNULL'], function (args) {
    if (args.length < 1) return null;
    if (args.length >= 2) return isNull(args[0]) ? args[1] : args[0];
    return isNull(args[0]) ? 1 : 0;
  });
  defScalar(['CHOOSE'], function (args) {
    if (args.length < 2 || isNull(args[0])) return null;
    var idx = toInt(args[0]);
    if (isNaN(idx) || idx < 1 || idx >= args.length) return null;
    return args[idx];
  });
  // Oracle DECODE(expr, search1, result1, ..., [default]).
  defScalar(['DECODE'], function (args) {
    if (args.length < 3) return null;
    var expr = args[0];
    var i = 1;
    while (i + 1 < args.length) {
      var search = args[i], result = args[i + 1];
      var match = (isNull(expr) && isNull(search)) || valuesEqual(expr, search);
      if (match) return result;
      i += 2;
    }
    return i < args.length ? args[i] : null;
  });
  defScalar(['GREATEST'], function (args) {
    if (args.length < 1 || anyNull(args)) return null;
    var best = args[0];
    for (var i = 1; i < args.length; i++) {
      if (compareVals(args[i], best) > 0) best = args[i];
    }
    return best;
  });
  defScalar(['LEAST'], function (args) {
    if (args.length < 1 || anyNull(args)) return null;
    var best = args[0];
    for (var i = 1; i < args.length; i++) {
      if (compareVals(args[i], best) < 0) best = args[i];
    }
    return best;
  });

  defScalar(['TYPEOF'], function (args) {
    if (args.length < 1 || isNull(args[0])) return 'null';
    var v = args[0];
    if (typeof v === 'boolean') return 'boolean';
    if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'real';
    if (typeof v === 'string') return 'text';
    if (v instanceof Date) return 'date';
    if (Array.isArray(v)) return 'array';
    if (typeof v === 'object') return 'object';
    return typeof v;
  });
  defScalar(['TO_NUMBER'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    if (typeof args[0] === 'string') {
      // Friendlier than strict coercion: strip currency/grouping noise.
      var cleaned = args[0].trim().replace(/[$€£¥,_\s]/g, '')
        .replace(/%$/, '');
      if (cleaned === '') return null;
      var pct = /%$/.test(args[0].trim());
      var n = toNum(cleaned);
      if (isNaN(n)) return null;
      return pct ? n / 100 : n;
    }
    var num = toNum(args[0]);
    return isNaN(num) ? null : num;
  });
  defScalar(['TO_INTEGER'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var n = scalar.TO_NUMBER(args);
    return n === null ? null : Math.trunc(n);
  });
  defScalar(['TO_TEXT'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    return toText(args[0]);
  });
  defScalar(['TO_BOOLEAN'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var b = toBool(args[0]);
    return b === null ? null : (b ? 1 : 0);
  });
  defScalar(['IS_NUMERIC'], function (args) {
    if (args.length < 1 || isNull(args[0])) return 0;
    return isNaN(toNum(args[0])) ? 0 : 1;
  });
  defScalar(['IS_INTEGER'], function (args) {
    if (args.length < 1 || isNull(args[0])) return 0;
    var n = toNum(args[0]);
    return (!isNaN(n) && Number.isInteger(n)) ? 1 : 0;
  });
  defScalar(['IS_TEXT'], function (args) {
    if (args.length < 1) return 0;
    return typeof args[0] === 'string' ? 1 : 0;
  });
  defScalar(['IS_DATE'], function (args) {
    if (args.length < 1 || isNull(args[0])) return 0;
    return parseDate(args[0]) ? 1 : 0;
  });

  /* ------------------------------ dates --------------------------------- */

  defScalar(['NOW', 'CURRENT_TIMESTAMP', 'LOCALTIMESTAMP'], function (args, ctx) {
    return formatDateTime(nowInternal(ctx));
  });
  defScalar(['CURRENT_DATE', 'CURDATE'], function (args, ctx) {
    return formatDate(nowInternal(ctx));
  });
  defScalar(['CURRENT_TIME', 'CURTIME'], function (args, ctx) {
    return formatTime(nowInternal(ctx));
  });
  defScalar(['DATE'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var d = parseDate(args[0]);
    return d ? formatDate(d) : null;
  });
  defScalar(['TIME'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var d = parseDate(args[0]);
    return d ? formatTime(d) : null;
  });
  defScalar(['DATETIME'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var d = parseDate(args[0]);
    return d ? formatDateTime(d) : null;
  });

  function datePart(fn) {
    return function (args) {
      if (args.length < 1 || isNull(args[0])) return null;
      var d = parseDate(args[0]);
      return d ? fn(d) : null;
    };
  }
  defScalar(['YEAR'], datePart(function (d) { return d.getUTCFullYear(); }));
  defScalar(['MONTH'], datePart(function (d) { return d.getUTCMonth() + 1; }));
  defScalar(['DAY'], datePart(function (d) { return d.getUTCDate(); }));
  defScalar(['HOUR'], datePart(function (d) { return d.getUTCHours(); }));
  defScalar(['MINUTE'], datePart(function (d) { return d.getUTCMinutes(); }));
  defScalar(['SECOND'], datePart(function (d) { return d.getUTCSeconds(); }));
  defScalar(['MILLISECOND'], datePart(function (d) {
    return d.getUTCMilliseconds();
  }));
  defScalar(['QUARTER'], datePart(function (d) {
    return Math.floor(d.getUTCMonth() / 3) + 1;
  }));
  defScalar(['WEEKDAY'], datePart(function (d) { return d.getUTCDay(); }));
  defScalar(['DAYOFWEEK'], datePart(function (d) { return d.getUTCDay() + 1; }));
  defScalar(['DAYOFYEAR'], datePart(dayOfYear));
  defScalar(['WEEK', 'ISOWEEK'], datePart(function (d) {
    return isoWeekParts(d).week;
  }));
  defScalar(['ISOYEAR'], datePart(function (d) {
    return isoWeekParts(d).year;
  }));
  defScalar(['ISOWEEKDAY'], datePart(function (d) {
    return isoWeekParts(d).weekday;
  }));
  defScalar(['MONTHNAME'], datePart(function (d) {
    return MONTH_NAMES[d.getUTCMonth()];
  }));
  defScalar(['DAYNAME'], datePart(function (d) {
    return DAY_NAMES[d.getUTCDay()];
  }));
  defScalar(['IS_LEAP_YEAR'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var asDate = parseDate(args[0]);
    var year = asDate && typeof args[0] !== 'number'
      ? asDate.getUTCFullYear() : toInt(args[0]);
    if (isNaN(year)) return null;
    return isLeapYear(year) ? 1 : 0;
  });
  defScalar(['DAYS_IN_MONTH'], function (args) {
    if (args.length < 1 || anyNull(args.slice(0, 2))) return null;
    if (args.length >= 2) {
      var y = toInt(args[0]), m = toInt(args[1]);
      if (isNaN(y) || isNaN(m) || m < 1 || m > 12) return null;
      return daysInMonth(y, m);
    }
    var d = parseDate(args[0]);
    return d ? daysInMonth(d.getUTCFullYear(), d.getUTCMonth() + 1) : null;
  });
  defScalar(['EOMONTH', 'LAST_DAY'], function (args) {
    if (args.length < 1 || anyNull(args.slice(0, 2))) return null;
    var d = parseDate(args[0]);
    if (!d) return null;
    if (args.length >= 2) { // EOMONTH(date, months_offset)
      var offset = toInt(args[1]);
      if (isNaN(offset)) return null;
      d = addToDate(d, offset, 'month');
    }
    var last = makeUTC(d.getUTCFullYear(), d.getUTCMonth() + 1,
      daysInMonth(d.getUTCFullYear(), d.getUTCMonth() + 1));
    return formatDate(last);
  });
  defScalar(['DATE_FROM_PARTS', 'MAKEDATE'], function (args) {
    if (args.length < 3 || anyNull(args.slice(0, 3))) return null;
    var y = toInt(args[0]), m = toInt(args[1]), d = toInt(args[2]);
    if (isNaN(y) || isNaN(m) || isNaN(d) || !validYMD(y, m, d)) return null;
    return formatDateParts(y, m, d);
  });
  defScalar(['MAKETIME'], function (args) {
    if (args.length < 3 || anyNull(args.slice(0, 3))) return null;
    var h = toInt(args[0]), mi = toInt(args[1]), s = toInt(args[2]);
    if (isNaN(h) || isNaN(mi) || isNaN(s)) return null;
    if (h < 0 || h > 23 || mi < 0 || mi > 59 || s < 0 || s > 59) return null;
    return formatTimeParts(h, mi, s, 0);
  });

  // DATE_ADD(date, amount, unit); DATEADD(unit, amount, date) (SQL Server
  // order) is detected by which argument names a unit.
  function dateAddImpl(args, sign) {
    if (args.length < 3 || anyNull(args.slice(0, 3))) return null;
    var unitFirst = normalizeUnit(args[0]);
    var dateValue, amountValue, unit;
    if (unitFirst && !normalizeUnit(args[2])) {
      unit = unitFirst;
      amountValue = args[1];
      dateValue = args[2];
    } else {
      dateValue = args[0];
      amountValue = args[1];
      unit = normalizeUnit(args[2]);
    }
    if (!unit) return null;
    var d = parseDate(dateValue);
    var amount = toInt(amountValue);
    if (!d || isNaN(amount)) return null;
    var out = addToDate(d, sign * amount, unit);
    return out ? formatDateTime(out) : null;
  }
  defScalar(['DATE_ADD', 'DATEADD'], function (args) {
    return dateAddImpl(args, 1);
  });
  defScalar(['DATE_SUB', 'DATESUB'], function (args) {
    return dateAddImpl(args, -1);
  });

  // DATE_DIFF(a, b, unit) = a - b in whole units.
  // DATEDIFF(unit, a, b) (SQL Server order) = b - a, detected by a leading
  // unit name; DATEDIFF(a, b) with no unit means days.
  function dateDiffImpl(args) {
    if (args.length < 2 || anyNull(args.slice(0, 3))) return null;
    var unitFirst = normalizeUnit(args[0]);
    if (unitFirst && args.length >= 3) {
      var start = parseDate(args[1]);
      var end = parseDate(args[2]);
      if (!start || !end) return null;
      return diffDates(end, start, unitFirst);
    }
    var a = parseDate(args[0]);
    var b = parseDate(args[1]);
    if (!a || !b) return null;
    var unit = args.length >= 3 ? normalizeUnit(args[2]) : 'day';
    if (!unit) return null;
    return diffDates(a, b, unit);
  }
  defScalar(['DATE_DIFF', 'DATEDIFF', 'TIMESTAMP_DIFF'], dateDiffImpl);
  defScalar(['YEARS_BETWEEN'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var a = parseDate(args[0]), b = parseDate(args[1]);
    if (!a || !b) return null;
    var months = diffDates(a, b, 'month');
    var anchor = addToDate(b, months, 'month');
    var next = addToDate(b, months + (a >= b ? 1 : -1), 'month');
    var span = Math.abs(next - anchor);
    var frac = span === 0 ? 0 : Math.abs(a - anchor) / span;
    var totalMonths = months + (a >= b ? frac : -frac);
    return totalMonths / 12;
  });

  // DATE_TRUNC(unit, date) (PostgreSQL) or DATE_TRUNC(date, unit).
  defScalar(['DATE_TRUNC'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var unit = normalizeUnit(args[0]);
    var dateValue = args[1];
    if (!unit) {
      unit = normalizeUnit(args[1]);
      dateValue = args[0];
    }
    if (!unit) return null;
    var d = parseDate(dateValue);
    if (!d) return null;
    var y = d.getUTCFullYear(), mo = d.getUTCMonth() + 1, day = d.getUTCDate();
    var h = d.getUTCHours(), mi = d.getUTCMinutes(), s = d.getUTCSeconds();
    var out;
    switch (unit) {
      case 'year': out = makeUTC(y, 1, 1); break;
      case 'quarter': out = makeUTC(y, Math.floor((mo - 1) / 3) * 3 + 1, 1); break;
      case 'month': out = makeUTC(y, mo, 1); break;
      case 'week': {
        var monday = makeUTC(y, mo, day);
        monday.setUTCDate(monday.getUTCDate() - (isoWeekParts(d).weekday - 1));
        out = monday;
        break;
      }
      case 'day': out = makeUTC(y, mo, day); break;
      case 'hour': out = makeUTC(y, mo, day, h); break;
      case 'minute': out = makeUTC(y, mo, day, h, mi); break;
      case 'second': out = makeUTC(y, mo, day, h, mi, s); break;
      default: out = d; break; // millisecond: nothing to truncate
    }
    return formatDateTime(out);
  });

  // EXTRACT(unit, date) as a plain function call.
  defScalar(['EXTRACT'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var unit = typeof args[0] === 'string'
      ? args[0].trim().toLowerCase() : null;
    var d = parseDate(args[1]);
    if (!unit || !d) return null;
    switch (unit) {
      case 'year': return d.getUTCFullYear();
      case 'quarter': return Math.floor(d.getUTCMonth() / 3) + 1;
      case 'month': return d.getUTCMonth() + 1;
      case 'day': return d.getUTCDate();
      case 'hour': return d.getUTCHours();
      case 'minute': return d.getUTCMinutes();
      case 'second': return d.getUTCSeconds() + d.getUTCMilliseconds() / 1000;
      case 'millisecond': return d.getUTCMilliseconds();
      case 'dow': case 'weekday': return d.getUTCDay();
      case 'doy': case 'dayofyear': return dayOfYear(d);
      case 'week': case 'isoweek': return isoWeekParts(d).week;
      case 'isoyear': return isoWeekParts(d).year;
      case 'epoch': return d.getTime() / 1000;
      default: return null;
    }
  });

  defScalar(['STRFTIME'], function (args, ctx) {
    if (args.length < 1 || isNull(args[0])) return null;
    var fmt = toText(args[0]);
    if (fmt === null) return null;
    var d;
    if (args.length >= 2) {
      if (isNull(args[1])) return null;
      // SQLite accepts 'now' as the date argument.
      d = (typeof args[1] === 'string' &&
        args[1].trim().toLowerCase() === 'now')
        ? nowInternal(ctx) : parseDate(args[1]);
    } else {
      d = nowInternal(ctx);
    }
    return d ? strftime(fmt, d) : null;
  });
  // MySQL DATE_FORMAT(date, fmt): same %-codes, plus %M/%W names, %D, %U.
  defScalar(['DATE_FORMAT'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var d = parseDate(args[0]);
    var fmt = toText(args[1]);
    if (!d || fmt === null) return null;
    var translated = fmt
      .replace(/%M/g, '\u0001').replace(/%W/g, '\u0002')
      .replace(/%D/g, '\u0003').replace(/%U/g, '\u0004')
      .replace(/%i/g, '\u0005')   // MySQL minutes
      .replace(/%s/g, '%S');      // MySQL seconds (strftime %s is epoch)
    var out = strftime(translated, d);
    var dayNum = d.getUTCDate();
    var suffix = (dayNum % 10 === 1 && dayNum !== 11) ? 'st'
      : (dayNum % 10 === 2 && dayNum !== 12) ? 'nd'
      : (dayNum % 10 === 3 && dayNum !== 13) ? 'rd' : 'th';
    return out
      .replace(/\u0001/g, MONTH_NAMES[d.getUTCMonth()])
      .replace(/\u0002/g, DAY_NAMES[d.getUTCDay()])
      .replace(/\u0003/g, dayNum + suffix)
      .replace(/\u0004/g, pad2(isoWeekParts(d).week))
      .replace(/\u0005/g, pad2(d.getUTCMinutes()));
  });
  // Oracle-style TO_CHAR(date, 'YYYY-MM-DD HH24:MI:SS').
  defScalar(['TO_CHAR'], function (args) {
    if (args.length < 1 || anyNull(args.slice(0, 2))) return null;
    var d = parseDate(args[0]);
    if (!d) {
      var t = toText(args[0]);
      return t;
    }
    if (args.length < 2) return formatDateTime(d);
    var fmt = toText(args[1]);
    if (fmt === null) return null;
    var tokens = [
      ['YYYY', pad4(d.getUTCFullYear())],
      ['YY', pad2(((d.getUTCFullYear() % 100) + 100) % 100)],
      ['MONTH', MONTH_NAMES[d.getUTCMonth()].toUpperCase()],
      ['MON', MONTH_SHORT[d.getUTCMonth()].toUpperCase()],
      ['MM', pad2(d.getUTCMonth() + 1)],
      ['DD', pad2(d.getUTCDate())],
      ['DAY', DAY_NAMES[d.getUTCDay()].toUpperCase()],
      ['DY', DAY_SHORT[d.getUTCDay()].toUpperCase()],
      ['HH24', pad2(d.getUTCHours())],
      ['HH12', pad2(((d.getUTCHours() + 11) % 12) + 1)],
      ['HH', pad2(((d.getUTCHours() + 11) % 12) + 1)],
      ['MI', pad2(d.getUTCMinutes())],
      ['SS', pad2(d.getUTCSeconds())],
      ['AM', d.getUTCHours() < 12 ? 'AM' : 'PM'],
      ['PM', d.getUTCHours() < 12 ? 'AM' : 'PM'],
      ['Q', String(Math.floor(d.getUTCMonth() / 3) + 1)]
    ];
    var out = '';
    var i = 0;
    while (i < fmt.length) {
      var matched = false;
      for (var t = 0; t < tokens.length; t++) {
        var token = tokens[t][0];
        if (fmt.slice(i, i + token.length).toUpperCase() === token) {
          out += tokens[t][1];
          i += token.length;
          matched = true;
          break;
        }
      }
      if (!matched) { out += fmt.charAt(i); i++; }
    }
    return out;
  });

  defScalar(['JULIANDAY'], function (args, ctx) {
    var d;
    if (args.length < 1 || isNull(args[0]) ||
        (typeof args[0] === 'string' &&
          args[0].trim().toLowerCase() === 'now')) {
      d = nowInternal(ctx);
      if (args.length >= 1 && isNull(args[0])) return null;
    } else {
      d = parseDate(args[0]);
    }
    if (!d) return null;
    return d.getTime() / 86400000 + 2440587.5;
  });
  defScalar(['UNIXEPOCH'], function (args, ctx) {
    var d;
    if (args.length < 1 ||
        (typeof args[0] === 'string' &&
          args[0].trim().toLowerCase() === 'now')) {
      d = nowInternal(ctx);
    } else {
      if (isNull(args[0])) return null;
      d = parseDate(args[0]);
    }
    if (!d) return null;
    return Math.floor(d.getTime() / 1000);
  });
  defScalar(['FROM_UNIXTIME'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var secs = toNum(args[0]);
    if (isNaN(secs) || !isFinite(secs)) return null;
    var d = new Date(Math.round(secs * 1000));
    if (isNaN(d.getTime())) return null;
    if (args.length >= 2 && !isNull(args[1])) {
      var fmt = toText(args[1]);
      return fmt === null ? null : strftime(fmt, d);
    }
    return formatDateTime(d);
  });

  /* ------------------------------ JSON ---------------------------------- */

  defScalar(['JSON_VALID'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    return jsonParse(args[0]).ok ? 1 : 0;
  });
  defScalar(['JSON_EXTRACT'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var path = toText(args[1]);
    if (path === null) return null;
    return jsonToSql(jsonExtractValue(args[0], path));
  });
  defScalar(['JSON_TYPE'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var value;
    if (args.length >= 2) {
      if (isNull(args[1])) return null;
      var path = toText(args[1]);
      if (path === null) return null;
      value = jsonExtractValue(args[0], path);
      if (value === JSON_MISSING) return null;
    } else {
      var parsed = jsonParse(args[0]);
      if (!parsed.ok) return null;
      value = parsed.value;
    }
    return jsonTypeName(value);
  });
  defScalar(['JSON_LENGTH'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var value;
    if (args.length >= 2) {
      if (isNull(args[1])) return null;
      var path = toText(args[1]);
      if (path === null) return null;
      value = jsonExtractValue(args[0], path);
      if (value === JSON_MISSING) return null;
    } else {
      var parsed = jsonParse(args[0]);
      if (!parsed.ok) return null;
      value = parsed.value;
    }
    if (Array.isArray(value)) return value.length;
    if (value !== null && typeof value === 'object') {
      return Object.keys(value).length;
    }
    return 1;
  });
  defScalar(['JSON_KEYS'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var value;
    if (args.length >= 2) {
      if (isNull(args[1])) return null;
      var path = toText(args[1]);
      if (path === null) return null;
      value = jsonExtractValue(args[0], path);
      if (value === JSON_MISSING) return null;
    } else {
      var parsed = jsonParse(args[0]);
      if (!parsed.ok) return null;
      value = parsed.value;
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return null;
    }
    return JSON.stringify(Object.keys(value));
  });
  defScalar(['JSON_ARRAY'], function (args) {
    var items = args.map(function (v) {
      if (isNull(v)) return null;
      if (v instanceof Date) return formatDateTime(utcCopy(v));
      return v;
    });
    return JSON.stringify(items);
  });
  defScalar(['JSON_OBJECT'], function (args) {
    if (args.length % 2 !== 0) return null;
    var obj = {};
    for (var i = 0; i < args.length; i += 2) {
      if (isNull(args[i])) return null;
      var key = toText(args[i]);
      if (key === null) return null;
      var value = args[i + 1];
      obj[key] = isNull(value) ? null
        : value instanceof Date ? formatDateTime(utcCopy(value)) : value;
    }
    return JSON.stringify(obj);
  });
  defScalar(['JSON_QUOTE'], function (args) {
    if (args.length < 1) return null;
    if (isNull(args[0])) return 'null';
    var s = toText(args[0]);
    return s === null ? null : JSON.stringify(s);
  });
  defScalar(['JSON_UNQUOTE'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var parsed = jsonParse(args[0]);
    if (!parsed.ok) return toText(args[0]);
    return jsonToSql(parsed.value);
  });
  defScalar(['JSON_CONTAINS'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var haystack = jsonParse(args[0]);
    var needle = jsonParse(args[1]);
    if (!haystack.ok) return null;
    var needleValue = needle.ok ? needle.value : args[1];
    return jsonDeepContains(haystack.value, needleValue) ? 1 : 0;
  });
  defScalar(['JSON_MERGE_PATCH'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 2))) return null;
    var target = jsonParse(args[0]);
    var patch = jsonParse(args[1]);
    if (!target.ok || !patch.ok) return null;
    return JSON.stringify(jsonMergePatch(target.value, patch.value));
  });
  defScalar(['JSON_PRETTY'], function (args) {
    if (args.length < 1 || isNull(args[0])) return null;
    var parsed = jsonParse(args[0]);
    if (!parsed.ok) return null;
    var indent = 2;
    if (args.length >= 2 && !isNull(args[1])) {
      indent = toInt(args[1]);
      if (isNaN(indent)) return null;
      indent = Math.max(0, Math.min(10, indent));
    }
    return JSON.stringify(parsed.value, null, indent);
  });

  /* ------------------------------ regex --------------------------------- */

  defScalar(['REGEXP_LIKE'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 3))) return null;
    var s = toText(args[0]), pattern = toText(args[1]);
    var flags = args.length >= 3 ? toText(args[2]) : '';
    if (s === null || pattern === null || flags === null) return null;
    if (s.length > 100000) return null;
    var re = compileRegex(pattern, flags);
    if (!re) return null;
    return re.test(s) ? 1 : 0;
  });
  defScalar(['REGEXP_REPLACE'], function (args) {
    if (args.length < 3 || anyNull(args.slice(0, 4))) return null;
    var s = toText(args[0]), pattern = toText(args[1]);
    var replacement = toText(args[2]);
    var flags = args.length >= 4 ? toText(args[3]) : 'g';
    if (s === null || pattern === null || replacement === null ||
        flags === null) {
      return null;
    }
    if (s.length > 100000) return null;
    var re = compileRegex(pattern, flags.indexOf('g') === -1 ? flags + 'g' : flags);
    if (!re) return null;
    return s.replace(re, replacement);
  });
  defScalar(['REGEXP_SUBSTR'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 4))) return null;
    var s = toText(args[0]), pattern = toText(args[1]);
    var group = args.length >= 3 ? toInt(args[2]) : 0;
    var flags = args.length >= 4 ? toText(args[3]) : '';
    if (s === null || pattern === null || flags === null || isNaN(group)) {
      return null;
    }
    var re = compileRegex(pattern, flags);
    if (!re) return null;
    var m = re.exec(s);
    if (!m) return null;
    if (group < 0 || group >= m.length) return null;
    return m[group] === undefined ? null : m[group];
  });
  defScalar(['REGEXP_COUNT'], function (args) {
    if (args.length < 2 || anyNull(args.slice(0, 3))) return null;
    var s = toText(args[0]), pattern = toText(args[1]);
    var flags = args.length >= 3 ? toText(args[2]) : '';
    if (s === null || pattern === null || flags === null) return null;
    if (s.length > 100000) return null;
    var re = compileRegex(pattern,
      flags.indexOf('g') === -1 ? flags + 'g' : flags);
    if (!re) return null;
    var matches = s.match(re);
    return matches ? matches.length : 0;
  });

  /* =========================== aggregates ================================ */
  /*
   * Lifecycle: state = init(); state = step(state, value, extraArgs) once
   * per row; result = finalize(state). Null values are skipped by every
   * aggregate except COUNT (where the engine passes 1 for COUNT(*) and the
   * column value otherwise, and nulls are not counted). Empty input
   * finalizes to null, except COUNT -> 0 and TOTAL -> 0.
   */

  var aggregate = {};
  function defAggregate(names, impl) {
    names.forEach(function (name) { aggregate[name] = impl; });
  }

  defAggregate(['COUNT'], {
    init: function () { return { n: 0 }; },
    step: function (state, value) {
      if (!isNull(value)) state.n += 1;
      return state;
    },
    finalize: function (state) { return state.n; }
  });

  defAggregate(['COUNT_DISTINCT'], {
    init: function () { return { seen: {}, n: 0 }; },
    step: function (state, value) {
      if (isNull(value)) return state;
      var key = typeof value + ':' + toText(value);
      if (!state.seen[key]) {
        state.seen[key] = true;
        state.n += 1;
      }
      return state;
    },
    finalize: function (state) { return state.n; }
  });

  function sumState() {
    return { sum: 0, n: 0, allInt: true };
  }
  function sumStep(state, value) {
    if (isNull(value)) return state;
    var n = toNum(value);
    if (isNaN(n)) return state;
    state.sum += n;
    state.n += 1;
    if (!Number.isInteger(n)) state.allInt = false;
    return state;
  }
  defAggregate(['SUM'], {
    init: sumState,
    step: sumStep,
    finalize: function (state) {
      if (state.n === 0) return null;
      return state.allInt ? Math.round(state.sum) : state.sum;
    }
  });
  // TOTAL is SUM that never returns null (SQLite).
  defAggregate(['TOTAL'], {
    init: sumState,
    step: sumStep,
    finalize: function (state) { return state.sum; }
  });
  defAggregate(['SUM_DISTINCT'], {
    init: function () {
      return { seen: {}, sum: 0, n: 0, allInt: true };
    },
    step: function (state, value) {
      if (isNull(value)) return state;
      var key = typeof value + ':' + toText(value);
      if (state.seen[key]) return state;
      state.seen[key] = true;
      return sumStep(state, value);
    },
    finalize: function (state) {
      if (state.n === 0) return null;
      return state.allInt ? Math.round(state.sum) : state.sum;
    }
  });
  defAggregate(['AVG'], {
    init: sumState,
    step: sumStep,
    finalize: function (state) {
      return state.n === 0 ? null : state.sum / state.n;
    }
  });
  defAggregate(['AVG_DISTINCT'], {
    init: function () {
      return { seen: {}, sum: 0, n: 0, allInt: true };
    },
    step: function (state, value) {
      if (isNull(value)) return state;
      var key = typeof value + ':' + toText(value);
      if (state.seen[key]) return state;
      state.seen[key] = true;
      return sumStep(state, value);
    },
    finalize: function (state) {
      return state.n === 0 ? null : state.sum / state.n;
    }
  });

  defAggregate(['MIN'], {
    init: function () { return { best: null, seen: false }; },
    step: function (state, value) {
      if (isNull(value)) return state;
      if (!state.seen || compareVals(value, state.best) < 0) {
        state.best = value;
        state.seen = true;
      }
      return state;
    },
    finalize: function (state) { return state.seen ? state.best : null; }
  });
  defAggregate(['MAX'], {
    init: function () { return { best: null, seen: false }; },
    step: function (state, value) {
      if (isNull(value)) return state;
      if (!state.seen || compareVals(value, state.best) > 0) {
        state.best = value;
        state.seen = true;
      }
      return state;
    },
    finalize: function (state) { return state.seen ? state.best : null; }
  });

  // GROUP_CONCAT(value [, separator]) — separator arrives via extraArgs[0]
  // and is taken from the first row that provides one.
  function concatState() {
    return { parts: [], sep: null, seenSep: false };
  }
  function concatStep(state, value, extraArgs) {
    if (!state.seenSep && extraArgs && extraArgs.length >= 1 &&
        !isNull(extraArgs[0])) {
      var sep = toText(extraArgs[0]);
      if (sep !== null) {
        state.sep = sep;
        state.seenSep = true;
      }
    }
    if (isNull(value)) return state;
    var text = toText(value);
    if (text !== null) state.parts.push(text);
    return state;
  }
  defAggregate(['GROUP_CONCAT'], {
    init: concatState,
    step: concatStep,
    finalize: function (state) {
      if (state.parts.length === 0) return null;
      return state.parts.join(state.sep === null ? ',' : state.sep);
    }
  });
  defAggregate(['STRING_AGG'], {
    init: concatState,
    step: concatStep,
    finalize: function (state) {
      if (state.parts.length === 0) return null;
      return state.parts.join(state.sep === null ? ',' : state.sep);
    }
  });
  defAggregate(['GROUP_CONCAT_DISTINCT'], {
    init: function () {
      return { parts: [], sep: null, seenSep: false, seen: {} };
    },
    step: function (state, value, extraArgs) {
      if (!isNull(value)) {
        var key = typeof value + ':' + toText(value);
        if (state.seen[key]) {
          // Duplicate: skip the value but still register the separator.
          return concatStep(state, null, extraArgs);
        }
        state.seen[key] = true;
      }
      return concatStep(state, value, extraArgs);
    },
    finalize: function (state) {
      if (state.parts.length === 0) return null;
      return state.parts.join(state.sep === null ? ',' : state.sep);
    }
  });

  // Welford's online algorithm: numerically stable mean/variance in one pass.
  function welfordState() {
    return { n: 0, mean: 0, m2: 0 };
  }
  function welfordStep(state, value) {
    if (isNull(value)) return state;
    var x = toNum(value);
    if (isNaN(x)) return state;
    state.n += 1;
    var delta = x - state.mean;
    state.mean += delta / state.n;
    state.m2 += delta * (x - state.mean);
    return state;
  }
  defAggregate(['VARIANCE', 'VAR_POP'], {
    init: welfordState,
    step: welfordStep,
    finalize: function (state) {
      return state.n === 0 ? null : state.m2 / state.n;
    }
  });
  defAggregate(['VARIANCE_SAMP', 'VAR_SAMP'], {
    init: welfordState,
    step: welfordStep,
    finalize: function (state) {
      return state.n < 2 ? null : state.m2 / (state.n - 1);
    }
  });
  defAggregate(['STDDEV', 'STDDEV_POP'], {
    init: welfordState,
    step: welfordStep,
    finalize: function (state) {
      return state.n === 0 ? null : Math.sqrt(state.m2 / state.n);
    }
  });
  defAggregate(['STDDEV_SAMP'], {
    init: welfordState,
    step: welfordStep,
    finalize: function (state) {
      return state.n < 2 ? null : Math.sqrt(state.m2 / (state.n - 1));
    }
  });
  defAggregate(['RMS'], {
    init: function () { return { sumSq: 0, n: 0 }; },
    step: function (state, value) {
      if (isNull(value)) return state;
      var x = toNum(value);
      if (isNaN(x)) return state;
      state.sumSq += x * x;
      state.n += 1;
      return state;
    },
    finalize: function (state) {
      return state.n === 0 ? null : Math.sqrt(state.sumSq / state.n);
    }
  });

  function collectState() { return { values: [] }; }
  function collectStep(state, value) {
    if (isNull(value)) return state;
    var x = toNum(value);
    if (!isNaN(x)) state.values.push(x);
    return state;
  }
  function sortedValues(state) {
    return state.values.slice().sort(function (a, b) { return a - b; });
  }
  // Linear-interpolation quantile (the PERCENTILE_CONT method).
  function quantile(sorted, fraction) {
    if (sorted.length === 0) return null;
    if (sorted.length === 1) return sorted[0];
    var pos = fraction * (sorted.length - 1);
    var lo = Math.floor(pos);
    var hi = Math.ceil(pos);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }
  defAggregate(['MEDIAN'], {
    init: collectState,
    step: collectStep,
    finalize: function (state) {
      return quantile(sortedValues(state), 0.5);
    }
  });
  // PERCENTILE_CONT(value, fraction): fraction arrives via extraArgs[0].
  defAggregate(['PERCENTILE_CONT', 'QUANTILE'], {
    init: function () { return { values: [], fraction: null }; },
    step: function (state, value, extraArgs) {
      if (state.fraction === null && extraArgs && extraArgs.length >= 1 &&
          !isNull(extraArgs[0])) {
        var f = toNum(extraArgs[0]);
        if (!isNaN(f)) state.fraction = Math.min(1, Math.max(0, f));
      }
      return collectStep(state, value);
    },
    finalize: function (state) {
      if (state.fraction === null) return null;
      return quantile(sortedValues(state), state.fraction);
    }
  });
  defAggregate(['MODE'], {
    init: function () { return { counts: {}, order: [] }; },
    step: function (state, value) {
      if (isNull(value)) return state;
      var key = typeof value + ':' + toText(value);
      if (!state.counts[key]) {
        state.counts[key] = { value: value, n: 0 };
        state.order.push(key);
      }
      state.counts[key].n += 1;
      return state;
    },
    finalize: function (state) {
      var best = null;
      state.order.forEach(function (key) {
        var entry = state.counts[key];
        // Ties resolve to the value encountered first.
        if (best === null || entry.n > best.n) best = entry;
      });
      return best === null ? null : best.value;
    }
  });

  defAggregate(['FIRST'], {
    init: function () { return { value: null, seen: false }; },
    step: function (state, value) {
      if (!state.seen && !isNull(value)) {
        state.value = value;
        state.seen = true;
      }
      return state;
    },
    finalize: function (state) { return state.seen ? state.value : null; }
  });
  defAggregate(['LAST'], {
    init: function () { return { value: null, seen: false }; },
    step: function (state, value) {
      if (!isNull(value)) {
        state.value = value;
        state.seen = true;
      }
      return state;
    },
    finalize: function (state) { return state.seen ? state.value : null; }
  });

  defAggregate(['BOOL_AND', 'EVERY'], {
    init: function () { return { result: true, seen: false }; },
    step: function (state, value) {
      if (isNull(value)) return state;
      var b = toBool(value);
      if (b === null) return state;
      state.seen = true;
      if (!b) state.result = false;
      return state;
    },
    finalize: function (state) {
      return state.seen ? (state.result ? 1 : 0) : null;
    }
  });
  defAggregate(['BOOL_OR'], {
    init: function () { return { result: false, seen: false }; },
    step: function (state, value) {
      if (isNull(value)) return state;
      var b = toBool(value);
      if (b === null) return state;
      state.seen = true;
      if (b) state.result = true;
      return state;
    },
    finalize: function (state) {
      return state.seen ? (state.result ? 1 : 0) : null;
    }
  });

  defAggregate(['PRODUCT'], {
    init: function () { return { product: 1, n: 0 }; },
    step: function (state, value) {
      if (isNull(value)) return state;
      var x = toNum(value);
      if (isNaN(x)) return state;
      state.product *= x;
      state.n += 1;
      return state;
    },
    finalize: function (state) {
      if (state.n === 0 || !isFinite(state.product)) return null;
      return state.product;
    }
  });
  defAggregate(['GEOMEAN'], {
    init: function () { return { sumLog: 0, n: 0, invalid: false }; },
    step: function (state, value) {
      if (isNull(value)) return state;
      var x = toNum(value);
      if (isNaN(x)) return state;
      if (x <= 0) { state.invalid = true; return state; }
      state.sumLog += Math.log(x);
      state.n += 1;
      return state;
    },
    finalize: function (state) {
      if (state.n === 0 || state.invalid) return null;
      return Math.exp(state.sumLog / state.n);
    }
  });
  defAggregate(['HARMEAN'], {
    init: function () { return { sumRecip: 0, n: 0, invalid: false }; },
    step: function (state, value) {
      if (isNull(value)) return state;
      var x = toNum(value);
      if (isNaN(x)) return state;
      if (x === 0) { state.invalid = true; return state; }
      state.sumRecip += 1 / x;
      state.n += 1;
      return state;
    },
    finalize: function (state) {
      if (state.n === 0 || state.invalid || state.sumRecip === 0) return null;
      return state.n / state.sumRecip;
    }
  });

  function bitAggState() { return { result: null }; }
  function bitAggStep(op) {
    return function (state, value) {
      if (isNull(value)) return state;
      var n = toInt(value);
      if (isNaN(n)) return state;
      state.result = state.result === null ? n : op(state.result, n);
      return state;
    };
  }
  defAggregate(['BIT_AND'], {
    init: bitAggState,
    step: bitAggStep(function (a, b) { return a & b; }),
    finalize: function (state) { return state.result; }
  });
  defAggregate(['BIT_OR'], {
    init: bitAggState,
    step: bitAggStep(function (a, b) { return a | b; }),
    finalize: function (state) { return state.result; }
  });
  defAggregate(['BIT_XOR'], {
    init: bitAggState,
    step: bitAggStep(function (a, b) { return a ^ b; }),
    finalize: function (state) { return state.result; }
  });

  defAggregate(['JSON_ARRAYAGG'], {
    init: function () { return { items: [] }; },
    step: function (state, value) {
      if (isNull(value)) return state;
      state.items.push(value instanceof Date
        ? formatDateTime(utcCopy(value)) : value);
      return state;
    },
    finalize: function (state) {
      if (state.items.length === 0) return null;
      return JSON.stringify(state.items);
    }
  });

  // Two-variable aggregates: the second column arrives via extraArgs[0],
  // i.e. CORR(y, x) steps with value=y and extraArgs=[x].
  function pairState() {
    return { n: 0, meanX: 0, meanY: 0, m2X: 0, m2Y: 0, coMoment: 0 };
  }
  function pairStep(state, value, extraArgs) {
    if (isNull(value) || !extraArgs || extraArgs.length < 1 ||
        isNull(extraArgs[0])) {
      return state;
    }
    var y = toNum(value);
    var x = toNum(extraArgs[0]);
    if (isNaN(x) || isNaN(y)) return state;
    state.n += 1;
    var dx = x - state.meanX;
    state.meanX += dx / state.n;
    var dy = y - state.meanY;
    state.meanY += dy / state.n;
    state.m2X += dx * (x - state.meanX);
    state.m2Y += dy * (y - state.meanY);
    state.coMoment += dx * (y - state.meanY);
    return state;
  }
  defAggregate(['CORR'], {
    init: pairState,
    step: pairStep,
    finalize: function (state) {
      if (state.n < 2 || state.m2X === 0 || state.m2Y === 0) return null;
      var r = state.coMoment / Math.sqrt(state.m2X * state.m2Y);
      return Math.max(-1, Math.min(1, r));
    }
  });
  defAggregate(['COVAR_POP'], {
    init: pairState,
    step: pairStep,
    finalize: function (state) {
      return state.n === 0 ? null : state.coMoment / state.n;
    }
  });
  defAggregate(['COVAR_SAMP'], {
    init: pairState,
    step: pairStep,
    finalize: function (state) {
      return state.n < 2 ? null : state.coMoment / (state.n - 1);
    }
  });
  // Least-squares slope of y on x, and its intercept.
  defAggregate(['REGR_SLOPE'], {
    init: pairState,
    step: pairStep,
    finalize: function (state) {
      if (state.n < 2 || state.m2X === 0) return null;
      return state.coMoment / state.m2X;
    }
  });
  defAggregate(['REGR_INTERCEPT'], {
    init: pairState,
    step: pairStep,
    finalize: function (state) {
      if (state.n < 2 || state.m2X === 0) return null;
      return state.meanY - (state.coMoment / state.m2X) * state.meanX;
    }
  });

  /* ============================ documentation ============================ */
  // [name, kind, args, desc] — one row per exported function, aliases
  // included, so the UI help panel can list everything the engine accepts.
  var DOCS = [
    ['ABS', 'scalar', 'x', '絕對值'],
    ['CEIL', 'scalar', 'x', '無條件進位至整數'],
    ['CEILING', 'scalar', 'x', '無條件進位至整數（CEIL 別名）'],
    ['FLOOR', 'scalar', 'x', '無條件捨去至整數'],
    ['SIGN', 'scalar', 'x', '正負號：正數 1、負數 -1、零 0'],
    ['SQRT', 'scalar', 'x', '平方根，負數回傳 NULL'],
    ['CBRT', 'scalar', 'x', '立方根'],
    ['EXP', 'scalar', 'x', 'e 的 x 次方'],
    ['LN', 'scalar', 'x', '自然對數，x 須大於 0'],
    ['LOG10', 'scalar', 'x', '以 10 為底的對數'],
    ['LOG2', 'scalar', 'x', '以 2 為底的對數'],
    ['LOG', 'scalar', 'x 或 (base, x)', '對數：單參數為底數 10，雙參數指定底數'],
    ['SIN', 'scalar', 'x', '正弦（弧度）'],
    ['COS', 'scalar', 'x', '餘弦（弧度）'],
    ['TAN', 'scalar', 'x', '正切（弧度）'],
    ['ASIN', 'scalar', 'x', '反正弦，x 須介於 -1 與 1'],
    ['ACOS', 'scalar', 'x', '反餘弦，x 須介於 -1 與 1'],
    ['ATAN', 'scalar', 'x', '反正切（弧度）'],
    ['SINH', 'scalar', 'x', '雙曲正弦'],
    ['COSH', 'scalar', 'x', '雙曲餘弦'],
    ['TANH', 'scalar', 'x', '雙曲正切'],
    ['ATAN2', 'scalar', 'y, x', '座標 (x, y) 的角度（弧度）'],
    ['HYPOT', 'scalar', 'x, y, ...', '多維歐氏距離（平方和的平方根）'],
    ['POWER', 'scalar', 'x, y', 'x 的 y 次方'],
    ['POW', 'scalar', 'x, y', 'x 的 y 次方（POWER 別名）'],
    ['MOD', 'scalar', 'x, y', 'x 除以 y 的餘數，符號同被除數'],
    ['DEGREES', 'scalar', 'x', '弧度轉角度'],
    ['RADIANS', 'scalar', 'x', '角度轉弧度'],
    ['ROUND', 'scalar', 'x [, 位數]', '四捨五入（半數遠離零），可指定小數位數'],
    ['TRUNC', 'scalar', 'x [, 位數]', '截斷小數，可指定保留位數'],
    ['TRUNCATE', 'scalar', 'x [, 位數]', '截斷小數（TRUNC 別名）'],
    ['PI', 'scalar', '', '圓周率 π'],
    ['TAU', 'scalar', '', '2π'],
    ['EULER', 'scalar', '', '自然常數 e'],
    ['RANDOM', 'scalar', '', '0（含）至 1（不含）的隨機小數'],
    ['RANDOM_INT', 'scalar', '最小值, 最大值', '含端點的隨機整數'],
    ['RANDOM_UUID', 'scalar', '', '產生隨機 UUID v4'],
    ['UUID', 'scalar', '', '產生隨機 UUID v4（RANDOM_UUID 別名）'],
    ['GCD', 'scalar', 'a, b, ...', '最大公因數'],
    ['LCM', 'scalar', 'a, b, ...', '最小公倍數'],
    ['GAMMA', 'scalar', 'x', '伽瑪函數 Γ(x)'],
    ['FACTORIAL', 'scalar', 'x', '階乘，非整數以伽瑪函數計算'],
    ['IS_PRIME', 'scalar', 'x', '是否為質數（1/0）'],
    ['FIBONACCI', 'scalar', 'n', '第 n 個費波那契數（n 介於 0 與 78）'],
    ['CLAMP', 'scalar', 'x, 下限, 上限', '將 x 限制在下限與上限之間'],
    ['BITAND', 'scalar', 'a, b, ...', '位元 AND'],
    ['BITOR', 'scalar', 'a, b, ...', '位元 OR'],
    ['BITXOR', 'scalar', 'a, b, ...', '位元 XOR'],
    ['BITNOT', 'scalar', 'x', '位元 NOT'],
    ['SHIFT_LEFT', 'scalar', 'x, 位數', '位元左移'],
    ['SHIFT_RIGHT', 'scalar', 'x, 位數', '位元右移（算術）'],
    ['BIT_COUNT', 'scalar', 'x', '二進位中 1 的個數'],
    ['LENGTH', 'scalar', 's', '字元數（Unicode 碼點計）'],
    ['CHAR_LENGTH', 'scalar', 's', '字元數（LENGTH 別名）'],
    ['CHARACTER_LENGTH', 'scalar', 's', '字元數（LENGTH 別名）'],
    ['OCTET_LENGTH', 'scalar', 's', 'UTF-8 位元組數'],
    ['BIT_LENGTH', 'scalar', 's', 'UTF-8 位元數'],
    ['UPPER', 'scalar', 's', '轉大寫'],
    ['UCASE', 'scalar', 's', '轉大寫（UPPER 別名）'],
    ['LOWER', 'scalar', 's', '轉小寫'],
    ['LCASE', 'scalar', 's', '轉小寫（LOWER 別名）'],
    ['INITCAP', 'scalar', 's', '每個單字首字母大寫、其餘小寫'],
    ['REVERSE', 'scalar', 's', '字串反轉'],
    ['TRIM', 'scalar', 's [, 字元集]', '去除頭尾空白或指定字元'],
    ['LTRIM', 'scalar', 's [, 字元集]', '去除開頭空白或指定字元'],
    ['RTRIM', 'scalar', 's [, 字元集]', '去除結尾空白或指定字元'],
    ['SUBSTR', 'scalar', 's, 起始 [, 長度]', '子字串，起始 1 起算、負數自尾端計'],
    ['SUBSTRING', 'scalar', 's, 起始 [, 長度]', '子字串（SUBSTR 別名）'],
    ['LEFT', 'scalar', 's, n', '左側 n 個字元，負數表示自右側捨棄'],
    ['RIGHT', 'scalar', 's, n', '右側 n 個字元，負數表示自左側捨棄'],
    ['INSTR', 'scalar', 's, 子字串', '子字串首次出現位置（1 起算，找不到為 0）'],
    ['POSITION', 'scalar', '子字串, s', '子字串位置，參數順序與 INSTR 相反'],
    ['LOCATE', 'scalar', '子字串, s [, 起始]', '自指定位置起尋找子字串位置'],
    ['REPLACE', 'scalar', 's, 尋找, 取代', '取代所有符合的子字串'],
    ['TRANSLATE', 'scalar', 's, 來源字元, 目標字元', '逐字元對應取代'],
    ['INSERT_STR', 'scalar', 's, 位置, 長度, 新字串', '在位置處取代指定長度為新字串'],
    ['CONCAT', 'scalar', 'a, b, ...', '串接字串，任一為 NULL 則回傳 NULL'],
    ['CONCAT_WS', 'scalar', '分隔符, a, b, ...', '以分隔符串接，略過 NULL 值'],
    ['REPEAT', 'scalar', 's, 次數', '重複字串'],
    ['SPACE', 'scalar', 'n', 'n 個空白字元'],
    ['LPAD', 'scalar', 's, 長度 [, 填充]', '左側填充至指定長度，過長則截斷'],
    ['RPAD', 'scalar', 's, 長度 [, 填充]', '右側填充至指定長度，過長則截斷'],
    ['STARTS_WITH', 'scalar', 's, 前綴', '是否以指定前綴開頭（1/0）'],
    ['ENDS_WITH', 'scalar', 's, 後綴', '是否以指定後綴結尾（1/0）'],
    ['CONTAINS', 'scalar', 's, 子字串', '是否包含子字串（1/0）'],
    ['SPLIT_PART', 'scalar', 's, 分隔符, n', '切割後第 n 段，負數自尾端計'],
    ['SUBSTRING_INDEX', 'scalar', 's, 分隔符, 次數', '第 n 個分隔符之前（負數為之後）的部分'],
    ['FIND_IN_SET', 'scalar', '值, 逗號清單', '值在逗號清單中的位置（1 起算）'],
    ['WORD_COUNT', 'scalar', 's', '以空白分隔的單字數'],
    ['ASCII', 'scalar', 's', '第一個字元的 Unicode 碼點'],
    ['UNICODE', 'scalar', 's', '第一個字元的 Unicode 碼點（ASCII 別名）'],
    ['CHR', 'scalar', '碼點, ...', '依 Unicode 碼點組字串'],
    ['CHAR', 'scalar', '碼點, ...', '依 Unicode 碼點組字串（CHR 別名）'],
    ['QUOTE', 'scalar', 'x', '產生 SQL 字面值（字串加引號並跳脫）'],
    ['HEX', 'scalar', 'x', '十六進位表示（數字或 UTF-8 位元組）'],
    ['UNHEX', 'scalar', 's', '十六進位字串還原為文字'],
    ['BASE64_ENCODE', 'scalar', 's', 'Base64 編碼（UTF-8）'],
    ['TO_BASE64', 'scalar', 's', 'Base64 編碼（BASE64_ENCODE 別名）'],
    ['BASE64_DECODE', 'scalar', 's', 'Base64 解碼'],
    ['FROM_BASE64', 'scalar', 's', 'Base64 解碼（BASE64_DECODE 別名）'],
    ['URL_ENCODE', 'scalar', 's', 'URL 百分比編碼'],
    ['URL_DECODE', 'scalar', 's', 'URL 百分比解碼'],
    ['CRC32', 'scalar', 's', 'CRC-32 校驗值'],
    ['FNV1A', 'scalar', 's', 'FNV-1a 32 位元雜湊值'],
    ['SHA256', 'scalar', 's', 'SHA-256 雜湊（十六進位）'],
    ['SOUNDEX', 'scalar', 's', '英文發音編碼（Soundex）'],
    ['LEVENSHTEIN', 'scalar', 'a, b', '編輯距離'],
    ['HAMMING_DISTANCE', 'scalar', 'a, b', '漢明距離，長度不同回傳 NULL'],
    ['JARO_WINKLER', 'scalar', 'a, b', 'Jaro-Winkler 相似度（0 至 1）'],
    ['TO_ROMAN', 'scalar', 'n', '阿拉伯數字轉羅馬數字（1 至 3999）'],
    ['FROM_ROMAN', 'scalar', 's', '羅馬數字轉阿拉伯數字'],
    ['PRINTF', 'scalar', '格式, 值, ...', 'printf 風格格式化（%d %f %s %x 等）'],
    ['FORMAT', 'scalar', '格式, 值, ...', 'printf 風格格式化（PRINTF 別名）'],
    ['FORMAT_NUMBER', 'scalar', 'x [, 小數位數]', '千分位數字格式'],
    ['COALESCE', 'scalar', 'a, b, ...', '第一個非 NULL 的值'],
    ['IFNULL', 'scalar', 'x, 替代值', 'x 為 NULL 時回傳替代值'],
    ['NVL', 'scalar', 'x, 替代值', 'x 為 NULL 時回傳替代值（IFNULL 別名）'],
    ['NULLIF', 'scalar', 'a, b', 'a 等於 b 時回傳 NULL，否則回傳 a'],
    ['IIF', 'scalar', '條件, 真值, 假值', '條件成立回傳真值，否則假值'],
    ['IF', 'scalar', '條件, 真值, 假值', '條件成立回傳真值，否則假值（IIF 別名）'],
    ['ISNULL', 'scalar', 'x [, 替代值]', '單參數判斷是否為 NULL；雙參數同 IFNULL'],
    ['CHOOSE', 'scalar', '索引, a, b, ...', '依 1 起算索引選取參數'],
    ['DECODE', 'scalar', '值, 搜尋1, 結果1, ..., [預設]', '逐一比對搜尋值並回傳對應結果'],
    ['GREATEST', 'scalar', 'a, b, ...', '最大值，任一為 NULL 則回傳 NULL'],
    ['LEAST', 'scalar', 'a, b, ...', '最小值，任一為 NULL 則回傳 NULL'],
    ['TYPEOF', 'scalar', 'x', '型別名稱：null/integer/real/text/boolean/date/array/object'],
    ['TO_NUMBER', 'scalar', 'x', '轉數字，容忍貨幣符號、千分位與百分號'],
    ['TO_INTEGER', 'scalar', 'x', '轉整數（截斷小數）'],
    ['TO_TEXT', 'scalar', 'x', '轉文字'],
    ['TO_BOOLEAN', 'scalar', 'x', '轉布林值（1/0）'],
    ['IS_NUMERIC', 'scalar', 'x', '是否可視為數字（1/0）'],
    ['IS_INTEGER', 'scalar', 'x', '是否為整數值（1/0）'],
    ['IS_TEXT', 'scalar', 'x', '是否為文字型別（1/0）'],
    ['IS_DATE', 'scalar', 'x', '是否可解析為日期（1/0）'],
    ['NOW', 'scalar', '', '目前日期時間 YYYY-MM-DD HH:MM:SS'],
    ['CURRENT_TIMESTAMP', 'scalar', '', '目前日期時間（NOW 別名）'],
    ['LOCALTIMESTAMP', 'scalar', '', '目前日期時間（NOW 別名）'],
    ['CURRENT_DATE', 'scalar', '', '目前日期 YYYY-MM-DD'],
    ['CURDATE', 'scalar', '', '目前日期（CURRENT_DATE 別名）'],
    ['CURRENT_TIME', 'scalar', '', '目前時間 HH:MM:SS'],
    ['CURTIME', 'scalar', '', '目前時間（CURRENT_TIME 別名）'],
    ['DATE', 'scalar', 'x', '取日期部分 YYYY-MM-DD'],
    ['TIME', 'scalar', 'x', '取時間部分 HH:MM:SS'],
    ['DATETIME', 'scalar', 'x', '正規化為 YYYY-MM-DD HH:MM:SS'],
    ['YEAR', 'scalar', '日期', '年份'],
    ['MONTH', 'scalar', '日期', '月份（1 至 12）'],
    ['DAY', 'scalar', '日期', '日（1 至 31）'],
    ['HOUR', 'scalar', '日期', '時（0 至 23）'],
    ['MINUTE', 'scalar', '日期', '分（0 至 59）'],
    ['SECOND', 'scalar', '日期', '秒（0 至 59）'],
    ['MILLISECOND', 'scalar', '日期', '毫秒（0 至 999）'],
    ['QUARTER', 'scalar', '日期', '季度（1 至 4）'],
    ['WEEKDAY', 'scalar', '日期', '星期（0=週日 至 6=週六）'],
    ['DAYOFWEEK', 'scalar', '日期', '星期（1=週日 至 7=週六）'],
    ['DAYOFYEAR', 'scalar', '日期', '一年中的第幾天'],
    ['WEEK', 'scalar', '日期', 'ISO 週數'],
    ['ISOWEEK', 'scalar', '日期', 'ISO 週數（WEEK 別名）'],
    ['ISOYEAR', 'scalar', '日期', 'ISO 週曆年份'],
    ['ISOWEEKDAY', 'scalar', '日期', 'ISO 星期（1=週一 至 7=週日）'],
    ['MONTHNAME', 'scalar', '日期', '英文月份名稱'],
    ['DAYNAME', 'scalar', '日期', '英文星期名稱'],
    ['IS_LEAP_YEAR', 'scalar', '年份或日期', '是否為閏年（1/0）'],
    ['DAYS_IN_MONTH', 'scalar', '日期 或 (年, 月)', '該月天數'],
    ['EOMONTH', 'scalar', '日期 [, 月偏移]', '該月最後一天'],
    ['LAST_DAY', 'scalar', '日期', '該月最後一天（EOMONTH 別名）'],
    ['DATE_FROM_PARTS', 'scalar', '年, 月, 日', '由年、月、日組日期'],
    ['MAKEDATE', 'scalar', '年, 月, 日', '由年、月、日組日期（DATE_FROM_PARTS 別名）'],
    ['MAKETIME', 'scalar', '時, 分, 秒', '由時、分、秒組時間'],
    ['DATE_ADD', 'scalar', '日期, 數量, 單位', '日期加上數量單位（year/month/week/day/hour/minute/second 等）'],
    ['DATEADD', 'scalar', '單位, 數量, 日期', '日期加減（DATE_ADD 別名，支援 SQL Server 參數順序）'],
    ['DATE_SUB', 'scalar', '日期, 數量, 單位', '日期減去數量單位'],
    ['DATESUB', 'scalar', '單位, 數量, 日期', '日期減去數量單位（DATE_SUB 別名）'],
    ['DATE_DIFF', 'scalar', 'a, b, 單位', 'a 減 b 的整數單位數'],
    ['DATEDIFF', 'scalar', '單位, a, b 或 (a, b)', '兩日期相差單位數（支援 SQL Server 順序，無單位為天）'],
    ['TIMESTAMP_DIFF', 'scalar', 'a, b, 單位', '兩日期相差單位數（DATE_DIFF 別名）'],
    ['YEARS_BETWEEN', 'scalar', 'a, b', 'a 減 b 的年數（含小數）'],
    ['DATE_TRUNC', 'scalar', '單位, 日期', '將日期截斷至指定單位（週以週一起算）'],
    ['EXTRACT', 'scalar', '單位, 日期', '取出日期欄位（year/month/day/hour/epoch 等）'],
    ['STRFTIME', 'scalar', '格式 [, 日期]', 'strftime 格式化（%Y %m %d %H %M %S %j %w %% 等）'],
    ['DATE_FORMAT', 'scalar', '日期, 格式', 'MySQL 風格日期格式化（另支援 %M %W %D）'],
    ['TO_CHAR', 'scalar', '日期 [, 格式]', 'Oracle 風格格式化（YYYY-MM-DD HH24:MI:SS）'],
    ['JULIANDAY', 'scalar', '日期', '儒略日數'],
    ['UNIXEPOCH', 'scalar', '日期', 'Unix 時間戳（秒，UTC）'],
    ['FROM_UNIXTIME', 'scalar', '秒 [, 格式]', 'Unix 時間戳轉日期時間'],
    ['JSON_VALID', 'scalar', 'json', '是否為有效 JSON（1/0）'],
    ['JSON_EXTRACT', 'scalar', 'json, 路徑', '依 $.a.b[0] 路徑取出值'],
    ['JSON_TYPE', 'scalar', 'json [, 路徑]', 'JSON 值型別'],
    ['JSON_LENGTH', 'scalar', 'json [, 路徑]', '陣列或物件長度'],
    ['JSON_KEYS', 'scalar', 'json [, 路徑]', '物件鍵清單（JSON 陣列文字）'],
    ['JSON_ARRAY', 'scalar', 'a, b, ...', '組 JSON 陣列文字'],
    ['JSON_OBJECT', 'scalar', '鍵1, 值1, ...', '組 JSON 物件文字'],
    ['JSON_QUOTE', 'scalar', 'x', '將值引用為 JSON 字串'],
    ['JSON_UNQUOTE', 'scalar', 'json', '去除 JSON 引用還原為值'],
    ['JSON_CONTAINS', 'scalar', 'json, 目標', 'JSON 是否包含目標值（1/0）'],
    ['JSON_MERGE_PATCH', 'scalar', 'json, 修補', 'RFC 7396 合併修補'],
    ['JSON_PRETTY', 'scalar', 'json [, 縮排]', '美化排版 JSON'],
    ['REGEXP_LIKE', 'scalar', 's, 樣式 [, 旗標]', '是否符合正規表示式（1/0）'],
    ['REGEXP_REPLACE', 'scalar', 's, 樣式, 取代 [, 旗標]', '正規表示式取代（支援 $1 群組）'],
    ['REGEXP_SUBSTR', 'scalar', 's, 樣式 [, 群組 [, 旗標]]', '取出符合正規表示式的部分'],
    ['REGEXP_COUNT', 'scalar', 's, 樣式 [, 旗標]', '符合正規表示式的次數'],
    ['COUNT', 'aggregate', 'x 或 *', '非 NULL 值個數，空集合為 0'],
    ['COUNT_DISTINCT', 'aggregate', 'x', '不重複的非 NULL 值個數'],
    ['SUM', 'aggregate', 'x', '總和，空集合為 NULL'],
    ['TOTAL', 'aggregate', 'x', '總和，空集合為 0'],
    ['SUM_DISTINCT', 'aggregate', 'x', '不重複值的總和'],
    ['AVG', 'aggregate', 'x', '平均值'],
    ['AVG_DISTINCT', 'aggregate', 'x', '不重複值的平均值'],
    ['MIN', 'aggregate', 'x', '最小值'],
    ['MAX', 'aggregate', 'x', '最大值'],
    ['GROUP_CONCAT', 'aggregate', 'x [, 分隔符]', '以分隔符串接各列文字（預設逗號）'],
    ['STRING_AGG', 'aggregate', 'x [, 分隔符]', '以分隔符串接各列文字（GROUP_CONCAT 別名）'],
    ['GROUP_CONCAT_DISTINCT', 'aggregate', 'x [, 分隔符]', '串接不重複的各列文字'],
    ['VARIANCE', 'aggregate', 'x', '母體變異數'],
    ['VAR_POP', 'aggregate', 'x', '母體變異數（VARIANCE 別名）'],
    ['VARIANCE_SAMP', 'aggregate', 'x', '樣本變異數'],
    ['VAR_SAMP', 'aggregate', 'x', '樣本變異數（VARIANCE_SAMP 別名）'],
    ['STDDEV', 'aggregate', 'x', '母體標準差'],
    ['STDDEV_POP', 'aggregate', 'x', '母體標準差（STDDEV 別名）'],
    ['STDDEV_SAMP', 'aggregate', 'x', '樣本標準差'],
    ['RMS', 'aggregate', 'x', '均方根'],
    ['MEDIAN', 'aggregate', 'x', '中位數'],
    ['PERCENTILE_CONT', 'aggregate', 'x, 比例', '連續百分位數（線性內插，比例 0 至 1）'],
    ['QUANTILE', 'aggregate', 'x, 比例', '分位數（PERCENTILE_CONT 別名）'],
    ['MODE', 'aggregate', 'x', '眾數，同票取先出現者'],
    ['FIRST', 'aggregate', 'x', '第一個非 NULL 值'],
    ['LAST', 'aggregate', 'x', '最後一個非 NULL 值'],
    ['BOOL_AND', 'aggregate', 'x', '全部為真才為 1'],
    ['EVERY', 'aggregate', 'x', '全部為真才為 1（BOOL_AND 別名）'],
    ['BOOL_OR', 'aggregate', 'x', '任一為真即為 1'],
    ['PRODUCT', 'aggregate', 'x', '連乘積'],
    ['GEOMEAN', 'aggregate', 'x', '幾何平均數（值須為正）'],
    ['HARMEAN', 'aggregate', 'x', '調和平均數'],
    ['BIT_AND', 'aggregate', 'x', '所有列位元 AND'],
    ['BIT_OR', 'aggregate', 'x', '所有列位元 OR'],
    ['BIT_XOR', 'aggregate', 'x', '所有列位元 XOR'],
    ['JSON_ARRAYAGG', 'aggregate', 'x', '將各列組為 JSON 陣列文字'],
    ['CORR', 'aggregate', 'y, x', '皮爾森相關係數'],
    ['COVAR_POP', 'aggregate', 'y, x', '母體共變異數'],
    ['COVAR_SAMP', 'aggregate', 'y, x', '樣本共變異數'],
    ['REGR_SLOPE', 'aggregate', 'y, x', '最小平方迴歸斜率'],
    ['REGR_INTERCEPT', 'aggregate', 'y, x', '最小平方迴歸截距']
  ];

  var list = DOCS.map(function (row) {
    return { name: row[0], kind: row[1], args: row[2], desc: row[3] };
  });

  KOS.data.sqlFunctions = {
    scalar: scalar,
    aggregate: aggregate,
    list: list
  };
})();
