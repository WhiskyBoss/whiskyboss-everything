// WhiskyBoss Everything — lang2 正規表示式引擎（從零實作）
// 解析器（pattern -> AST）+ 回溯式配對器 + Thompson NFA 匯出。
// 配對核心完全手寫，不使用宿主語言內建的正規表示式物件；
// 無 DOM 相依，可在瀏覽器與 Node 無頭環境載入。
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';

  var VERSION = '1.0.0';
  var DEFAULT_STEP_LIMIT = 1000000;

  // ------------------------------------------------------------------
  // 錯誤型別：語法錯誤（附位置）與配對逾時（步數上限）
  // ------------------------------------------------------------------

  function RegexSyntaxError(message, pattern, position) {
    this.name = 'RegexSyntaxError';
    this.message = message;
    this.pattern = pattern;
    this.position = position;
    if (Error.captureStackTrace) Error.captureStackTrace(this, RegexSyntaxError);
  }
  RegexSyntaxError.prototype = Object.create(Error.prototype);
  RegexSyntaxError.prototype.constructor = RegexSyntaxError;
  // 產生帶指示箭頭的錯誤說明，方便 UI 直接顯示
  RegexSyntaxError.prototype.format = function () {
    var lines = [];
    lines.push('正規表示式語法錯誤（位置 ' + this.position + '）：' + this.message);
    lines.push('  /' + this.pattern + '/');
    var pad = '   ';
    for (var i = 0; i < this.position; i++) pad += ' ';
    lines.push(pad + '^');
    return lines.join('\n');
  };
  RegexSyntaxError.prototype.toString = function () {
    return this.name + ': ' + this.message + '（位置 ' + this.position + '）';
  };

  function RegexTimeoutError(pattern, steps, limit) {
    this.name = 'RegexTimeoutError';
    this.message = '配對步數超過上限（' + limit + ' 步），疑似災難性回溯，已中止';
    this.pattern = pattern;
    this.steps = steps;
    this.limit = limit;
    this.timeout = true;
    if (Error.captureStackTrace) Error.captureStackTrace(this, RegexTimeoutError);
  }
  RegexTimeoutError.prototype = Object.create(Error.prototype);
  RegexTimeoutError.prototype.constructor = RegexTimeoutError;
  RegexTimeoutError.prototype.toString = function () {
    return this.name + ': ' + this.message;
  };

  // ------------------------------------------------------------------
  // 字元分類輔助（全部手寫判斷）
  // ------------------------------------------------------------------

  function isDigitCh(ch) {
    return ch >= '0' && ch <= '9';
  }

  function isHexCh(ch) {
    return (ch >= '0' && ch <= '9') ||
      (ch >= 'a' && ch <= 'f') ||
      (ch >= 'A' && ch <= 'F');
  }

  function isAlphaCh(ch) {
    return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
  }

  // \w 的定義與 JavaScript 一致：ASCII 字母、數字、底線
  function isWordCh(ch) {
    return isAlphaCh(ch) || isDigitCh(ch) || ch === '_';
  }

  // JavaScript \s 的空白集合（含 Unicode 空白）
  var SPACE_CODES = {
    0x09: 1, 0x0a: 1, 0x0b: 1, 0x0c: 1, 0x0d: 1, 0x20: 1, 0xa0: 1,
    0x1680: 1, 0x2000: 1, 0x2001: 1, 0x2002: 1, 0x2003: 1, 0x2004: 1,
    0x2005: 1, 0x2006: 1, 0x2007: 1, 0x2008: 1, 0x2009: 1, 0x200a: 1,
    0x2028: 1, 0x2029: 1, 0x202f: 1, 0x205f: 1, 0x3000: 1, 0xfeff: 1
  };

  function isSpaceCh(ch) {
    if (!ch) return false;
    return SPACE_CODES[ch.codePointAt(0)] === 1;
  }

  function isLineTerminatorCh(ch) {
    return ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029';
  }

  function isOctalCh(ch) {
    return ch >= '0' && ch <= '7';
  }

  // 大小寫摺疊：一般情況用 toLowerCase，再補幾個 JS Canonicalize 的特例
  var FOLD_SPECIALS = {
    'K': 'k',        // Kelvin sign U+212A
    'ſ': 's',        // long s U+017F
    'Å': 'å'         // Angstrom sign U+212B
  };

  function foldChar(ch) {
    if (Object.prototype.hasOwnProperty.call(FOLD_SPECIALS, ch)) {
      return FOLD_SPECIALS[ch];
    }
    var lower = ch.toLowerCase();
    // 摺疊後長度改變時（如 İ）JS 非 unicode 模式不視為相等，保留原字元
    if (lower.length !== ch.length) return ch;
    return lower;
  }

  function charEquals(a, b, ignoreCase) {
    if (a === b) return true;
    if (!ignoreCase) return false;
    return foldChar(a) === foldChar(b);
  }

  function stringEqualsAt(str, pos, text, ignoreCase) {
    if (pos + text.length > str.length) return false;
    if (!ignoreCase) {
      for (var i = 0; i < text.length; i++) {
        if (str.charAt(pos + i) !== text.charAt(i)) return false;
      }
      return true;
    }
    for (var j = 0; j < text.length; j++) {
      if (!charEquals(str.charAt(pos + j), text.charAt(j), true)) return false;
    }
    return true;
  }

  // 讀取 pos 處的一個「字元」；unicode 模式下合併代理對
  function readChar(str, pos, unicode) {
    if (pos >= str.length) return null;
    var code = str.charCodeAt(pos);
    if (unicode && code >= 0xd800 && code <= 0xdbff && pos + 1 < str.length) {
      var next = str.charCodeAt(pos + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        return { text: str.slice(pos, pos + 2), len: 2, code: str.codePointAt(pos) };
      }
    }
    return { text: str.charAt(pos), len: 1, code: code };
  }

  // 前一個字元（供字界與多行錨點判斷），回傳單一 code unit 字元或 ''
  function prevChar(str, pos) {
    if (pos <= 0) return '';
    return str.charAt(pos - 1);
  }

  function isWordAt(str, pos) {
    if (pos < 0 || pos >= str.length) return false;
    return isWordCh(str.charAt(pos));
  }

  // ------------------------------------------------------------------
  // POSIX 字元類別 [:alpha:] 等（ASCII 定義）
  // ------------------------------------------------------------------

  var POSIX_CLASSES = {
    alpha: { label: '字母', test: function (ch) { return isAlphaCh(ch); } },
    digit: { label: '數字', test: function (ch) { return isDigitCh(ch); } },
    alnum: { label: '字母或數字', test: function (ch) { return isAlphaCh(ch) || isDigitCh(ch); } },
    space: { label: '空白字元', test: function (ch) { return isSpaceCh(ch); } },
    upper: { label: '大寫字母', test: function (ch) { return ch >= 'A' && ch <= 'Z'; } },
    lower: { label: '小寫字母', test: function (ch) { return ch >= 'a' && ch <= 'z'; } },
    xdigit: { label: '十六進位數字', test: function (ch) { return isHexCh(ch); } },
    word: { label: '單字字元', test: function (ch) { return isWordCh(ch); } },
    ascii: {
      label: 'ASCII 字元',
      test: function (ch) { return ch.codePointAt(0) <= 0x7f; }
    },
    blank: {
      label: '空格或定位字元',
      test: function (ch) { return ch === ' ' || ch === '\t'; }
    },
    cntrl: {
      label: '控制字元',
      test: function (ch) {
        var c = ch.codePointAt(0);
        return c < 0x20 || c === 0x7f;
      }
    },
    print: {
      label: '可列印字元（含空格）',
      test: function (ch) {
        var c = ch.codePointAt(0);
        return c >= 0x20 && c !== 0x7f;
      }
    },
    graph: {
      label: '可列印字元（不含空格）',
      test: function (ch) {
        var c = ch.codePointAt(0);
        return c > 0x20 && c !== 0x7f;
      }
    },
    punct: {
      label: '標點符號',
      test: function (ch) {
        var c = ch.codePointAt(0);
        if (c > 0x7f) return false;
        return !isAlphaCh(ch) && !isDigitCh(ch) && !isSpaceCh(ch) && c >= 0x21;
      }
    }
  };

  // ------------------------------------------------------------------
  // Unicode 屬性 \p{...}：手寫範圍表（常用類別與文字系統，近似但實用）
  // 每筆為 [起, 訖] code point 區間陣列
  // ------------------------------------------------------------------

  var UNICODE_PROPS = {
    L: [[0x41, 0x5a], [0x61, 0x7a], [0xaa, 0xaa], [0xb5, 0xb5], [0xba, 0xba],
      [0xc0, 0xff], [0x100, 0x2af], [0x370, 0x373], [0x375, 0x377], [0x37b, 0x37d],
      [0x37f, 0x37f], [0x386, 0x386], [0x388, 0x38a], [0x38c, 0x38c], [0x38e, 0x3a1],
      [0x3a3, 0x3f5], [0x3f7, 0x481], [0x48a, 0x52f], [0x531, 0x556], [0x559, 0x559],
      [0x561, 0x587], [0x5d0, 0x5ea], [0x5f0, 0x5f2], [0x621, 0x64a], [0x66e, 0x6d3],
      [0x6fa, 0x6fc], [0x6ff, 0x6ff], [0x710, 0x74a], [0x74d, 0x7b1], [0x7c0, 0x7ea],
      [0x800, 0x815], [0x840, 0x858], [0x860, 0x86a], [0x8a0, 0x8b4], [0x904, 0x939],
      [0x93d, 0x93d], [0x950, 0x950], [0x958, 0x961], [0x971, 0x980], [0x985, 0x98c],
      [0x98f, 0x990], [0x993, 0x9a8], [0x9aa, 0x9b0], [0x9b2, 0x9b2], [0x9b6, 0x9b9],
      [0x9dc, 0x9dd], [0x9df, 0x9e1], [0x9f0, 0x9f1], [0xa05, 0xa0a], [0xa0f, 0xa10],
      [0xa13, 0xa28], [0xa2a, 0xa30], [0xa32, 0xa33], [0xa35, 0xa36], [0xa38, 0xa39],
      [0xa59, 0xa5c], [0xa5e, 0xa5e], [0xa72, 0xa74], [0xa85, 0xa8d], [0xa8f, 0xa91],
      [0xa93, 0xaa8], [0xaaa, 0xab0], [0xab2, 0xab3], [0xab5, 0xab9], [0xabd, 0xabd],
      [0xad0, 0xad0], [0xae0, 0xae1], [0xb05, 0xb0c], [0xb0f, 0xb10], [0xb13, 0xb28],
      [0xb2a, 0xb30], [0xb32, 0xb33], [0xb35, 0xb39], [0xb5c, 0xb5d], [0xb5f, 0xb61],
      [0xb71, 0xb71], [0xb85, 0xb8a], [0xb8e, 0xb90], [0xb92, 0xb95], [0xb99, 0xb9a],
      [0xb9c, 0xb9c], [0xb9e, 0xb9f], [0xba3, 0xba4], [0xba8, 0xbaa], [0xbae, 0xbb9],
      [0xbd0, 0xbd0], [0xc05, 0xc0c], [0xc0e, 0xc10], [0xc12, 0xc28], [0xc2a, 0xc33],
      [0xc35, 0xc39], [0xc60, 0xc61], [0xc85, 0xc8c], [0xc8e, 0xc90], [0xc92, 0xca8],
      [0xcaa, 0xcb3], [0xcb5, 0xcb9], [0xcde, 0xcde], [0xce0, 0xce1], [0xd05, 0xd0c],
      [0xd0e, 0xd10], [0xd12, 0xd3a], [0xd60, 0xd61], [0xd7a, 0xd7f], [0xe01, 0xe30],
      [0xe32, 0xe33], [0xe40, 0xe46], [0xe81, 0xe82], [0xe84, 0xe84], [0xe87, 0xe88],
      [0xe8a, 0xe8a], [0xe8d, 0xe8d], [0xe94, 0xe97], [0xe99, 0xe9f], [0xea1, 0xea3],
      [0xea5, 0xea5], [0xea7, 0xea7], [0xeaa, 0xeab], [0xead, 0xeb0], [0xeb2, 0xeb3],
      [0xebd, 0xebd], [0xec0, 0xec4], [0xec6, 0xec6], [0xf00, 0xf00], [0xf40, 0xf47],
      [0xf49, 0xf6c], [0xf88, 0xf8c], [0x1000, 0x102a], [0x103f, 0x103f], [0x1050, 0x1055],
      [0x105a, 0x105d], [0x1061, 0x1061], [0x1065, 0x1066], [0x106e, 0x1070],
      [0x1075, 0x1081], [0x108e, 0x108e], [0x10a0, 0x10c5], [0x10c7, 0x10c7],
      [0x10cd, 0x10cd], [0x10d0, 0x10fa], [0x10fc, 0x10ff], [0x1100, 0x1248],
      [0x124a, 0x124d], [0x1250, 0x1256], [0x1258, 0x1258], [0x125a, 0x125d],
      [0x1260, 0x1288], [0x128a, 0x128d], [0x1290, 0x12b0], [0x12b2, 0x12b5],
      [0x12b8, 0x12be], [0x12c0, 0x12c0], [0x12c2, 0x12c5], [0x12c8, 0x12d6],
      [0x12d8, 0x1310], [0x1312, 0x1315], [0x1318, 0x135a], [0x1380, 0x138f],
      [0x13a0, 0x13f4], [0x1401, 0x166c], [0x166f, 0x167f], [0x1681, 0x169a],
      [0x16a0, 0x16ea], [0x16f0, 0x16f8], [0x1700, 0x170c], [0x170e, 0x1711],
      [0x1720, 0x1731], [0x1740, 0x1751], [0x1760, 0x176c], [0x176e, 0x1770],
      [0x1780, 0x17b3], [0x17d7, 0x17d7], [0x17dc, 0x17dc], [0x1820, 0x1877],
      [0x1880, 0x18a8], [0x18aa, 0x18aa], [0x18b0, 0x18f5], [0x1900, 0x191e],
      [0x1950, 0x196d], [0x1970, 0x1974], [0x1980, 0x19ab], [0x19c1, 0x19c7],
      [0x1a00, 0x1a16], [0x1a20, 0x1a54], [0x1aa7, 0x1aa7], [0x1b05, 0x1b33],
      [0x1b45, 0x1b4b], [0x1b83, 0x1ba0], [0x1bae, 0x1baf], [0x1bc0, 0x1be5],
      [0x1c00, 0x1c23], [0x1c4d, 0x1c4f], [0x1c5a, 0x1c7d], [0x1ce9, 0x1cec],
      [0x1cee, 0x1cf1], [0x1cf5, 0x1cf6], [0x2135, 0x2138], [0x2c00, 0x2c2e],
      [0x2c30, 0x2c5e], [0x2c60, 0x2c7b], [0x2c80, 0x2ce4], [0x2d00, 0x2d25],
      [0x2d27, 0x2d27], [0x2d2d, 0x2d2d], [0x2d30, 0x2d67], [0x2d80, 0x2d96],
      [0x2da0, 0x2da6], [0x2da8, 0x2dae], [0x2db0, 0x2db6], [0x2db8, 0x2dbe],
      [0x2dc0, 0x2dc6], [0x2dc8, 0x2dce], [0x2dd0, 0x2dd6], [0x2dd8, 0x2dde],
      [0x3005, 0x3007], [0x3021, 0x3029], [0x3031, 0x3035], [0x3038, 0x303c],
      [0x3041, 0x3096], [0x309d, 0x309f], [0x30a1, 0x30fa], [0x30fc, 0x30ff],
      [0x3105, 0x312d], [0x3131, 0x318e], [0x31a0, 0x31ba], [0x31f0, 0x31ff],
      [0x3400, 0x4db5], [0x4e00, 0x9fd5], [0xa000, 0xa48c], [0xa4d0, 0xa4fd],
      [0xa500, 0xa60c], [0xa610, 0xa61f], [0xa62a, 0xa62b], [0xa640, 0xa66e],
      [0xa67f, 0xa69d], [0xa6a0, 0xa6e5], [0xa717, 0xa71f], [0xa788, 0xa788],
      [0xa7aa, 0xa7ad], [0xa7b0, 0xa7b7], [0xa7f8, 0xa801], [0xa803, 0xa805],
      [0xa807, 0xa80a], [0xa80c, 0xa822], [0xa840, 0xa873], [0xa882, 0xa8b3],
      [0xa8f2, 0xa8f7], [0xa8fb, 0xa8fb], [0xa8fd, 0xa8fd], [0xa90a, 0xa925],
      [0xa930, 0xa946], [0xa960, 0xa97c], [0xa984, 0xa9b2], [0xa9e0, 0xa9e4],
      [0xa9e6, 0xa9ef], [0xa9fa, 0xa9fe], [0xaa00, 0xaa28], [0xaa40, 0xaa42],
      [0xaa44, 0xaa4b], [0xaa60, 0xaa76], [0xaa7a, 0xaa7a], [0xaa7e, 0xaaaf],
      [0xaab1, 0xaab1], [0xaab5, 0xaab6], [0xaab9, 0xaabd], [0xaac0, 0xaac0],
      [0xaac2, 0xaac2], [0xaadb, 0xaadd], [0xaae0, 0xaaea], [0xaaf2, 0xaaf4],
      [0xab01, 0xab06], [0xab09, 0xab0e], [0xab11, 0xab16], [0xab20, 0xab26],
      [0xab28, 0xab2e], [0xabc0, 0xabe2], [0xac00, 0xd7a3], [0xf900, 0xfa6d],
      [0xfa70, 0xfad9], [0xfb00, 0xfb06], [0xfb13, 0xfb17], [0xfb1d, 0xfb1d],
      [0xfb1f, 0xfb28], [0xfb2a, 0xfb36], [0xfb38, 0xfb3c], [0xfb3e, 0xfb3e],
      [0xfb40, 0xfb41], [0xfb43, 0xfb44], [0xfb46, 0xfbb1], [0xfbd3, 0xfd3d],
      [0xfd50, 0xfd8f], [0xfd92, 0xfdc7], [0xfdf0, 0xfdfb], [0xfe70, 0xfe74],
      [0xfe76, 0xfefc], [0xff21, 0xff3a], [0xff41, 0xff5a], [0xff66, 0xffbe],
      [0xffc2, 0xffc7], [0xffca, 0xffcf], [0xffd2, 0xffd7], [0xffda, 0xffdc]],
    Nd: [[0x30, 0x39], [0x660, 0x669], [0x6f0, 0x6f9], [0x7c0, 0x7c9],
      [0x966, 0x96f], [0x9e6, 0x9ef], [0xa66, 0xa6f], [0xae6, 0xaef],
      [0xb66, 0xb6f], [0xbe6, 0xbef], [0xc66, 0xc6f], [0xce6, 0xcef],
      [0xd66, 0xd6f], [0xde6, 0xdef], [0xe50, 0xe59], [0xed0, 0xed9],
      [0xf20, 0xf29], [0x1040, 0x1049], [0x1090, 0x1099], [0x17e0, 0x17e9],
      [0x1810, 0x1819], [0x1946, 0x194f], [0x19d0, 0x19d9], [0x1a80, 0x1a89],
      [0x1a90, 0x1a99], [0x1b50, 0x1b59], [0x1bb0, 0x1bb9], [0x1c40, 0x1c49],
      [0x1c50, 0x1c59], [0xa620, 0xa629], [0xa8d0, 0xa8d9], [0xa900, 0xa909],
      [0xa9d0, 0xa9d9], [0xa9f0, 0xa9f9], [0xaa50, 0xaa59], [0xabf0, 0xabf9],
      [0xff10, 0xff19]],
    Han: [[0x4e00, 0x9fff], [0x3400, 0x4dbf], [0xf900, 0xfaff],
      [0x20000, 0x2a6df], [0x2a700, 0x2ebef], [0x30000, 0x3134f]],
    Hiragana: [[0x3040, 0x309f], [0x1b001, 0x1b11f]],
    Katakana: [[0x30a0, 0x30ff], [0x31f0, 0x31ff], [0xff66, 0xff9d]],
    Latin: [[0x41, 0x5a], [0x61, 0x7a], [0xaa, 0xaa], [0xba, 0xba],
      [0xc0, 0xff], [0x100, 0x24f], [0x1e00, 0x1eff], [0x2c60, 0x2c7f],
      [0xa720, 0xa7ff], [0xab30, 0xab6f], [0xff21, 0xff3a], [0xff41, 0xff5a]],
    Greek: [[0x370, 0x3ff], [0x1f00, 0x1fff]],
    Cyrillic: [[0x400, 0x4ff], [0x500, 0x52f], [0x2de0, 0x2dff],
      [0xa640, 0xa69f], [0x1c80, 0x1c8f]],
    Arabic: [[0x600, 0x6ff], [0x750, 0x77f], [0x8a0, 0x8ff],
      [0xfb50, 0xfdff], [0xfe70, 0xfeff]],
    Hebrew: [[0x590, 0x5ff], [0xfb1d, 0xfb4f]],
    Hangul: [[0xac00, 0xd7af], [0x1100, 0x11ff], [0x3130, 0x318f],
      [0xa960, 0xa97f], [0xd7b0, 0xd7ff]],
    Thai: [[0xe00, 0xe7f]],
    Armenian: [[0x530, 0x58f], [0xfb13, 0xfb17]],
    Georgian: [[0x10a0, 0x10ff], [0x2d00, 0x2d2f], [0x1c90, 0x1cbf]],
    Devanagari: [[0x900, 0x97f], [0xa8e0, 0xa8ff]],
    Emoji: [[0x1f300, 0x1f5ff], [0x1f600, 0x1f64f], [0x1f680, 0x1f6ff],
      [0x1f900, 0x1f9ff], [0x1fa70, 0x1faff], [0x2600, 0x26ff],
      [0x2700, 0x27bf], [0x1f000, 0x1f02f], [0x1f0a0, 0x1f0ff],
      [0x1f100, 0x1f1ff], [0x1f200, 0x1f2ff]]
  };

  // 屬性別名對照（\p{Letter}、\p{sc=Han}、\p{White_Space} 等）
  var UNICODE_ALIASES = {
    Letter: 'L', Alphabetic: 'L', Alpha: 'L',
    Number: 'Nd', Decimal_Number: 'Nd', Digit: 'Nd',
    'sc=Han': 'Han', 'Script=Han': 'Han',
    'sc=Hiragana': 'Hiragana', 'sc=Katakana': 'Katakana',
    'sc=Latin': 'Latin', 'sc=Greek': 'Greek', 'sc=Cyrillic': 'Cyrillic',
    'sc=Arabic': 'Arabic', 'sc=Hebrew': 'Hebrew', 'sc=Hangul': 'Hangul',
    'sc=Thai': 'Thai', 'sc=Armenian': 'Armenian', 'sc=Georgian': 'Georgian',
    'sc=Devanagari': 'Devanagari'
  };

  function unicodePropTest(name, ch) {
    var code = ch.codePointAt(0);
    if (name === 'White_Space' || name === 'Whitespace') return isSpaceCh(ch);
    if (name === 'Uppercase' || name === 'Lu') {
      return ch.toUpperCase() === ch && ch.toLowerCase() !== ch;
    }
    if (name === 'Lowercase' || name === 'Ll') {
      return ch.toLowerCase() === ch && ch.toUpperCase() !== ch;
    }
    if (name === 'ASCII') return code <= 0x7f;
    if (name === 'Any') return true;
    var key = UNICODE_ALIASES[name] || name;
    var ranges = UNICODE_PROPS[key];
    if (!ranges) return null; // 未知屬性
    // 二分搜尋範圍表
    var lo = 0;
    var hi = ranges.length - 1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (code < ranges[mid][0]) hi = mid - 1;
      else if (code > ranges[mid][1]) lo = mid + 1;
      else return true;
    }
    return false;
  }

  function isKnownUnicodeProp(name) {
    if (name === 'White_Space' || name === 'Whitespace' ||
        name === 'Uppercase' || name === 'Lowercase' ||
        name === 'Lu' || name === 'Ll' || name === 'ASCII' || name === 'Any') {
      return true;
    }
    var key = UNICODE_ALIASES[name] || name;
    return Object.prototype.hasOwnProperty.call(UNICODE_PROPS, key);
  }

  // 內建類別 \d \w \s 及其否定
  function builtinTest(kind, ch) {
    switch (kind) {
      case 'd': return isDigitCh(ch);
      case 'D': return !isDigitCh(ch);
      case 'w': return isWordCh(ch);
      case 'W': return !isWordCh(ch);
      case 's': return isSpaceCh(ch);
      case 'S': return !isSpaceCh(ch);
      case 'h': { var hc = ch.codePointAt(0); return hc === 0x20 || hc === 0x09 || hc === 0xa0 || hc === 0x1680 || (hc >= 0x2000 && hc <= 0x200a) || hc === 0x202f || hc === 0x205f || hc === 0x3000; }
      case 'H': return !builtinTest('h', ch);
      case 'v': { var vc = ch.codePointAt(0); return vc === 0x0a || vc === 0x0d || vc === 0x0b || vc === 0x0c || vc === 0x85 || vc === 0x2028 || vc === 0x2029; }
      case 'V': return !builtinTest('v', ch);
      default: return false;
    }
  }

  var BUILTIN_LABELS = {
    d: '數字（0-9）', D: '非數字', w: '單字字元（字母、數字、底線）',
    W: '非單字字元', s: '空白字元', S: '非空白字元',
    h: '水平空白', H: '非水平空白', v: '垂直空白', V: '非垂直空白'
  };

  // 字元類別節點的單字元判斷
  function classTest(node, ch) {
    var matched = false;
    var items = node.items;
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (item.kind === 'char') {
        if (charEquals(ch, item.ch, node.flags.i)) { matched = true; break; }
      } else if (item.kind === 'range') {
        var code = ch.codePointAt(0);
        if (code >= item.from.codePointAt(0) && code <= item.to.codePointAt(0)) {
          matched = true; break;
        }
        if (node.flags.i) {
          var folded = foldChar(ch);
          var fcode = folded.codePointAt(0);
          var loF = foldChar(item.from).codePointAt(0);
          var hiF = foldChar(item.to).codePointAt(0);
          if (fcode >= loF && fcode <= hiF) { matched = true; break; }
          var upper = ch.toUpperCase();
          if (upper.length === ch.length) {
            var ucode = upper.codePointAt(0);
            if (ucode >= item.from.codePointAt(0) &&
                ucode <= item.to.codePointAt(0)) { matched = true; break; }
          }
        }
      } else if (item.kind === 'builtin') {
        if (builtinTest(item.builtin, ch)) { matched = true; break; }
      } else if (item.kind === 'posix') {
        var hit = POSIX_CLASSES[item.name].test(ch);
        if (item.negated) hit = !hit;
        if (hit) { matched = true; break; }
      } else if (item.kind === 'unicode') {
        var uhit = unicodePropTest(item.name, ch);
        if (item.negated) uhit = !uhit;
        if (uhit) { matched = true; break; }
      }
    }
    return node.negated ? !matched : matched;
  }

  // 單一消耗型節點對字元的判斷（NFA 模擬與 first-set 共用）
  function nodeCharTest(node, ch) {
    switch (node.type) {
      case 'char': return charEquals(ch, node.ch, node.flags.i);
      case 'dot': return node.flags.s || !isLineTerminatorCh(ch);
      case 'builtin': return builtinTest(node.kind, ch);
      case 'class': return classTest(node, ch);
      case 'unicode': {
        var hit = unicodePropTest(node.name, ch);
        return node.negated ? !hit : hit;
      }
      default: return false;
    }
  }

  function isConsumingType(type) {
    return type === 'char' || type === 'dot' || type === 'builtin' ||
      type === 'class' || type === 'unicode' || type === 'literal';
  }

  // ------------------------------------------------------------------
  // 旗標解析：i m s x g y u d
  // ------------------------------------------------------------------

  var FLAG_ORDER = 'dgimsuxy';
  var FLAG_LABELS = {
    d: '提供配對索引（indices）',
    g: '全域配對（global）',
    i: '不分大小寫（ignoreCase）',
    m: '多行模式（^ $ 對齊行首行尾）',
    s: '點號配對換行（dotAll）',
    u: 'Unicode 模式（以 code point 為單位）',
    x: '擴充模式（忽略空白與 # 註解）',
    y: '黏著模式（sticky，必須從 lastIndex 開始配對）'
  };

  function parseFlags(flagStr, pattern) {
    var flags = {
      d: false, g: false, i: false, m: false,
      s: false, u: false, x: false, y: false
    };
    if (flagStr === undefined || flagStr === null) flagStr = '';
    if (typeof flagStr !== 'string') {
      throw new RegexSyntaxError('旗標必須是字串', pattern || '', 0);
    }
    for (var i = 0; i < flagStr.length; i++) {
      var ch = flagStr.charAt(i);
      if (FLAG_ORDER.indexOf(ch) === -1) {
        throw new RegexSyntaxError('未知旗標「' + ch + '」', pattern || '', i);
      }
      if (flags[ch]) {
        throw new RegexSyntaxError('旗標「' + ch + '」重複', pattern || '', i);
      }
      flags[ch] = true;
    }
    return flags;
  }

  function flagsToString(flags) {
    var out = '';
    for (var i = 0; i < FLAG_ORDER.length; i++) {
      var ch = FLAG_ORDER.charAt(i);
      if (flags[ch]) out += ch;
    }
    return out;
  }

  function snapshotFlags(flags) {
    return {
      i: !!flags.i, m: !!flags.m, s: !!flags.s,
      x: !!flags.x, u: !!flags.u
    };
  }

  function describeFlags(flags) {
    var lines = [];
    for (var i = 0; i < FLAG_ORDER.length; i++) {
      var ch = FLAG_ORDER.charAt(i);
      if (flags[ch]) lines.push(ch + '：' + FLAG_LABELS[ch]);
    }
    return lines;
  }

  // ------------------------------------------------------------------
  // 預掃描：先數出捕捉群組總數與命名，讓向前參照的 \1、\k<name> 可解析
  // ------------------------------------------------------------------

  function isValidGroupName(name) {
    if (!name || name.length === 0) return false;
    for (var i = 0; i < name.length; i++) {
      var ch = name.charAt(i);
      var code = ch.codePointAt(0);
      var ok = isAlphaCh(ch) || ch === '_' || ch === '$' || code > 127 ||
        (i > 0 && isDigitCh(ch));
      if (!ok) return false;
    }
    return true;
  }

  function prescanGroups(src) {
    var count = 0;
    var names = {};
    var i = 0;
    var inClass = false;
    while (i < src.length) {
      var ch = src.charAt(i);
      if (ch === '\\') {
        // \Q ... \E 之間全部是字面字元，不含群組
        if (src.charAt(i + 1) === 'Q' && !inClass) {
          var endQ = src.indexOf('\\E', i + 2);
          i = endQ === -1 ? src.length : endQ + 2;
          continue;
        }
        i += 2;
        continue;
      }
      if (inClass) {
        if (ch === ']') inClass = false;
        i++;
        continue;
      }
      if (ch === '[') { inClass = true; i++; continue; }
      if (ch === '(') {
        if (src.charAt(i + 1) !== '?') {
          count++;
          i++;
          continue;
        }
        var c2 = src.charAt(i + 2);
        if (c2 === '<' && src.charAt(i + 3) !== '=' && src.charAt(i + 3) !== '!') {
          var endName = src.indexOf('>', i + 3);
          if (endName !== -1) {
            count++;
            var nm = src.slice(i + 3, endName);
            if (!(nm in names)) names[nm] = count;
            i = endName + 1;
            continue;
          }
        }
        if (c2 === "'") {
          var endQ2 = src.indexOf("'", i + 3);
          if (endQ2 !== -1) {
            count++;
            var nm2 = src.slice(i + 3, endQ2);
            if (!(nm2 in names)) names[nm2] = count;
            i = endQ2 + 1;
            continue;
          }
        }
        if (c2 === 'P' && src.charAt(i + 3) === '<') {
          var endP = src.indexOf('>', i + 4);
          if (endP !== -1) {
            count++;
            var nm3 = src.slice(i + 4, endP);
            if (!(nm3 in names)) names[nm3] = count;
            i = endP + 1;
            continue;
          }
        }
        if (c2 === '#') {
          var endC = src.indexOf(')', i + 3);
          i = endC === -1 ? src.length : endC + 1;
          continue;
        }
        i += 2;
        continue;
      }
      i++;
    }
    return { count: count, names: names };
  }

  // ------------------------------------------------------------------
  // 解析器：pattern 字串 -> AST
  // 節點型別：alt seq char literal dot class builtin unicode anchor
  //           group lookahead lookbehind quant backref conditional empty
  // ------------------------------------------------------------------

  function Parser(src, flags) {
    this.src = src;
    this.pos = 0;
    this.len = src.length;
    this.flags = snapshotFlags(flags);
    this.groupCount = 0;
    this.groupNames = {};       // 名稱 -> 群組編號
    this.groupNameList = [];    // 依出現順序的名稱
    this.prescan = prescanGroups(src);
    this.depth = 0;
    this.allowDupNames = 0;     // 分支重置群組內允許重複命名
  }

  Parser.prototype.error = function (message, position) {
    throw new RegexSyntaxError(
      message, this.src, position === undefined ? this.pos : position);
  };

  Parser.prototype.peek = function (offset) {
    var idx = this.pos + (offset || 0);
    return idx < this.len ? this.src.charAt(idx) : '';
  };

  Parser.prototype.eof = function () {
    return this.pos >= this.len;
  };

  Parser.prototype.parse = function () {
    var ast = this.parseAlternation();
    if (!this.eof()) {
      if (this.peek() === ')') this.error('多餘的右括號「)」');
      this.error('無法解析的字元「' + this.peek() + '」');
    }
    return ast;
  };

  // x 模式：跳過空白與 # 到行尾的註解（字元類別內不適用）
  Parser.prototype.skipExtended = function () {
    if (!this.flags.x) return;
    while (!this.eof()) {
      var ch = this.peek();
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' ||
          ch === '\f' || ch === '\v') {
        this.pos++;
      } else if (ch === '#') {
        while (!this.eof() && this.peek() !== '\n') this.pos++;
      } else {
        break;
      }
    }
  };

  Parser.prototype.parseAlternation = function (onBranchStart) {
    var branches = [];
    var branchIndex = 0;
    for (;;) {
      if (onBranchStart) onBranchStart(branchIndex);
      branches.push(this.parseSequence());
      this.skipExtended();
      if (this.peek() === '|') {
        this.pos++;
        branchIndex++;
        continue;
      }
      break;
    }
    return { type: 'alt', branches: branches, pos: branches[0] ? branches[0].pos : 0 };
  };

  Parser.prototype.parseSequence = function () {
    var items = [];
    var start = this.pos;
    for (;;) {
      this.skipExtended();
      if (this.eof()) break;
      var ch = this.peek();
      if (ch === '|' || ch === ')') break;
      var item = this.parseQuantified();
      if (item) items.push(item);
    }
    return { type: 'seq', items: items, pos: start };
  };

  // 試讀 {n} {n,} {n,m}；格式不合時回傳 null（視為字面字元，與 JS 一致）
  Parser.prototype.tryBraceQuantifier = function (at) {
    var i = at;
    if (this.src.charAt(i) !== '{') return null;
    i++;
    var minStr = '';
    while (i < this.len && isDigitCh(this.src.charAt(i))) {
      minStr += this.src.charAt(i);
      i++;
    }
    if (minStr === '') return null;
    var min = parseInt(minStr, 10);
    var max;
    if (this.src.charAt(i) === '}') {
      max = min;
      i++;
    } else if (this.src.charAt(i) === ',') {
      i++;
      var maxStr = '';
      while (i < this.len && isDigitCh(this.src.charAt(i))) {
        maxStr += this.src.charAt(i);
        i++;
      }
      if (this.src.charAt(i) !== '}') return null;
      max = maxStr === '' ? Infinity : parseInt(maxStr, 10);
      i++;
    } else {
      return null;
    }
    return { min: min, max: max, end: i };
  };

  Parser.prototype.parseQuantified = function () {
    var start = this.pos;
    var capLo = this.groupCount + 1;
    var atom = this.parseAtom();
    if (!atom) return null; // 內嵌旗標指令 (?i) 之類，不產生節點
    this.skipExtended();
    var ch = this.peek();
    var min;
    var max;
    if (ch === '*') { min = 0; max = Infinity; this.pos++; }
    else if (ch === '+') { min = 1; max = Infinity; this.pos++; }
    else if (ch === '?') { min = 0; max = 1; this.pos++; }
    else if (ch === '{') {
      var brace = this.tryBraceQuantifier(this.pos);
      if (!brace) return atom;
      min = brace.min;
      max = brace.max;
      this.pos = brace.end;
      if (max !== Infinity && min > max) {
        this.error('量詞下限 ' + min + ' 大於上限 ' + max, start);
      }
      if (min > 1000000 || (max !== Infinity && max > 1000000)) {
        this.error('量詞次數過大（上限 1000000）', start);
      }
    } else {
      return atom;
    }
    var greedy = true;
    var possessive = false;
    var mod = this.peek();
    if (mod === '?') { greedy = false; this.pos++; }
    else if (mod === '+') { possessive = true; this.pos++; }
    // 量詞之後再接量詞是語法錯誤（如 a**、a+*）
    var after = this.peek();
    if (after === '*' || after === '+' || after === '?') {
      this.error('量詞不可重複套用', this.pos);
    }
    if (after === '{' && this.tryBraceQuantifier(this.pos)) {
      this.error('量詞不可重複套用', this.pos);
    }
    return {
      type: 'quant', child: atom, min: min, max: max,
      greedy: greedy, possessive: possessive,
      capLo: capLo, capHi: this.groupCount, pos: start
    };
  };

  Parser.prototype.readPatternChar = function () {
    var start = this.pos;
    var rc = readChar(this.src, this.pos, this.flags.u);
    this.pos += rc.len;
    return {
      type: 'char', ch: rc.text, flags: snapshotFlags(this.flags), pos: start
    };
  };

  Parser.prototype.parseAtom = function () {
    var start = this.pos;
    var ch = this.peek();
    if (ch === '(') return this.parseGroup();
    if (ch === '[') return this.parseClass();
    if (ch === '.') {
      this.pos++;
      return { type: 'dot', flags: snapshotFlags(this.flags), pos: start };
    }
    if (ch === '^' || ch === '$') {
      this.pos++;
      return {
        type: 'anchor', kind: ch, flags: snapshotFlags(this.flags), pos: start
      };
    }
    if (ch === '\\') return this.parseEscape(false);
    if (ch === '*' || ch === '+' || ch === '?') {
      this.error('量詞「' + ch + '」前面缺少要重複的目標', start);
    }
    if (ch === '{' && this.tryBraceQuantifier(this.pos)) {
      this.error('量詞 {…} 前面缺少要重複的目標', start);
    }
    return this.readPatternChar();
  };

  Parser.prototype.registerGroupName = function (name, at) {
    if (!isValidGroupName(name)) {
      this.error('群組名稱「' + name + '」不合法', at);
    }
    if ((name in this.groupNames) && this.allowDupNames === 0) {
      this.error('群組名稱「' + name + '」重複', at);
    }
    this.groupCount++;
    this.groupNames[name] = this.groupCount;
    this.groupNameList.push(name);
    return this.groupCount;
  };

  Parser.prototype.expectCloseParen = function (groupStart) {
    this.skipExtended();
    if (this.peek() !== ')') {
      this.error('群組未結束，缺少「)」', groupStart);
    }
    this.pos++;
  };

  // 解析群組主體（交替），並在結束後還原旗標作用域
  Parser.prototype.parseGroupBody = function (groupStart) {
    var saved = snapshotFlags(this.flags);
    this.depth++;
    if (this.depth > 500) this.error('群組巢狀過深（上限 500 層）', groupStart);
    var child = this.parseAlternation();
    this.depth--;
    this.expectCloseParen(groupStart);
    this.flags = saved;
    return child;
  };

  Parser.prototype.parseGroup = function () {
    var start = this.pos;
    this.pos++; // 吃掉 (
    if (this.peek() !== '?') {
      this.groupCount++;
      var index = this.groupCount;
      var child0 = this.parseGroupBody(start);
      return {
        type: 'group', index: index, name: null, child: child0, pos: start
      };
    }
    this.pos++; // 吃掉 ?
    var c = this.peek();

    if (c === ':') {
      this.pos++;
      return {
        type: 'group', index: null, name: null,
        child: this.parseGroupBody(start), pos: start
      };
    }
    if (c === '=' || c === '!') {
      this.pos++;
      return {
        type: 'lookahead', negated: c === '!',
        child: this.parseGroupBody(start), pos: start
      };
    }
    if (c === '<') {
      var after = this.peek(1);
      if (after === '=' || after === '!') {
        this.pos += 2;
        return {
          type: 'lookbehind', negated: after === '!',
          child: this.parseGroupBody(start), pos: start
        };
      }
      var endName = this.src.indexOf('>', this.pos + 1);
      if (endName === -1) this.error('命名群組缺少「>」', start);
      var name = this.src.slice(this.pos + 1, endName);
      this.pos = endName + 1;
      var namedIndex = this.registerGroupName(name, start);
      return {
        type: 'group', index: namedIndex, name: name,
        child: this.parseGroupBody(start), pos: start
      };
    }
    if (c === "'") {
      var endQ = this.src.indexOf("'", this.pos + 1);
      if (endQ === -1) this.error("命名群組缺少結尾「'」", start);
      var nameQ = this.src.slice(this.pos + 1, endQ);
      this.pos = endQ + 1;
      var idxQ = this.registerGroupName(nameQ, start);
      return {
        type: 'group', index: idxQ, name: nameQ,
        child: this.parseGroupBody(start), pos: start
      };
    }
    if (c === 'P') {
      if (this.peek(1) === '<') {
        var endP = this.src.indexOf('>', this.pos + 2);
        if (endP === -1) this.error('命名群組缺少「>」', start);
        var nameP = this.src.slice(this.pos + 2, endP);
        this.pos = endP + 1;
        var idxP = this.registerGroupName(nameP, start);
        return {
          type: 'group', index: idxP, name: nameP,
          child: this.parseGroupBody(start), pos: start
        };
      }
      if (this.peek(1) === '=') {
        var endRef = this.src.indexOf(')', this.pos + 2);
        if (endRef === -1) this.error('命名反向參照缺少「)」', start);
        var refName = this.src.slice(this.pos + 2, endRef);
        this.pos = endRef + 1;
        return this.makeNamedBackref(refName, start);
      }
      this.error('未知的群組構造「(?P」', start);
    }
    if (c === '>') {
      this.pos++;
      return {
        type: 'group', index: null, name: null, atomic: true,
        child: this.parseGroupBody(start), pos: start
      };
    }
    if (c === '#') {
      var endComment = this.src.indexOf(')', this.pos + 1);
      if (endComment === -1) this.error('註解群組缺少「)」', start);
      this.pos = endComment + 1;
      return { type: 'empty', pos: start };
    }
    if (c === '|') {
      // 分支重置群組 (?|...)：每個分支的群組編號重新計算
      this.pos++;
      var base = this.groupCount;
      var maxSeen = base;
      var savedFlags = snapshotFlags(this.flags);
      this.allowDupNames++;
      var self = this;
      var childBR = this.parseAlternation(function (branchIndex) {
        if (branchIndex > 0) {
          if (self.groupCount > maxSeen) maxSeen = self.groupCount;
          self.groupCount = base;
        }
      });
      this.allowDupNames--;
      if (this.groupCount > maxSeen) maxSeen = this.groupCount;
      this.groupCount = maxSeen;
      this.expectCloseParen(start);
      this.flags = savedFlags;
      return {
        type: 'group', index: null, name: null, branchReset: true,
        child: childBR, pos: start
      };
    }
    if (c === '(') {
      return this.parseConditional(start);
    }
    if (c === 'R' || c === '&') {
      this.error('不支援遞迴／子程式群組構造', start);
    }
    // 內嵌旗標 (?i) (?i:...) (?i-m:...) (?-i) 等
    if (isAlphaCh(c) || c === '-') {
      return this.parseInlineFlags(start);
    }
    this.error('未知的群組構造「(?' + c + '」', start);
    return null;
  };

  Parser.prototype.parseInlineFlags = function (start) {
    var set = '';
    var clear = '';
    var seenMinus = false;
    var any = false;
    while (!this.eof()) {
      var ch = this.peek();
      if (ch === ':' || ch === ')') break;
      if (ch === '-') {
        if (seenMinus) this.error('內嵌旗標中「-」重複', this.pos);
        seenMinus = true;
        this.pos++;
        continue;
      }
      if ('imsxu'.indexOf(ch) === -1) {
        this.error('內嵌旗標不支援「' + ch + '」', this.pos);
      }
      if (seenMinus) clear += ch;
      else set += ch;
      any = true;
      this.pos++;
    }
    if (!any && !seenMinus) this.error('內嵌旗標為空', start);
    if (this.eof()) this.error('內嵌旗標群組未結束', start);
    var terminator = this.peek();
    var applyTo = function (flags) {
      var i;
      for (i = 0; i < set.length; i++) flags[set.charAt(i)] = true;
      for (i = 0; i < clear.length; i++) flags[clear.charAt(i)] = false;
    };
    if (terminator === ')') {
      // 指令形式：影響目前群組剩餘部分
      this.pos++;
      applyTo(this.flags);
      return null;
    }
    // 作用域形式 (?i:...)
    this.pos++;
    var saved = snapshotFlags(this.flags);
    applyTo(this.flags);
    this.depth++;
    if (this.depth > 500) this.error('群組巢狀過深（上限 500 層）', start);
    var child = this.parseAlternation();
    this.depth--;
    this.expectCloseParen(start);
    this.flags = saved;
    return {
      type: 'group', index: null, name: null, child: child,
      flagSet: set, flagClear: clear, pos: start
    };
  };

  Parser.prototype.parseConditional = function (start) {
    // 目前 pos 指向條件的 '('
    this.pos++;
    var cond = null;
    if (this.peek() === '?') {
      // (? ( ?=...) yes|no) 或 (? ( ?!...) yes|no)
      var lookNode = this.parseGroup();
      if (lookNode.type !== 'lookahead' && lookNode.type !== 'lookbehind') {
        this.error('條件群組的條件必須是群組編號、名稱或前瞻／後顧', start);
      }
      cond = { kind: 'look', node: lookNode };
    } else if (this.peek() === '<') {
      var endName = this.src.indexOf('>', this.pos + 1);
      if (endName === -1) this.error('條件群組名稱缺少「>」', start);
      var nm = this.src.slice(this.pos + 1, endName);
      this.pos = endName + 1;
      if (this.peek() !== ')') this.error('條件群組缺少「)」', start);
      this.pos++;
      cond = { kind: 'name', name: nm };
    } else if (this.peek() === "'") {
      var endQ = this.src.indexOf("'", this.pos + 1);
      if (endQ === -1) this.error('條件群組名稱缺少結尾引號', start);
      var nmQ = this.src.slice(this.pos + 1, endQ);
      this.pos = endQ + 1;
      if (this.peek() !== ')') this.error('條件群組缺少「)」', start);
      this.pos++;
      cond = { kind: 'name', name: nmQ };
    } else {
      var digits = '';
      while (isDigitCh(this.peek())) {
        digits += this.peek();
        this.pos++;
      }
      if (digits === '') {
        if (this.peek() === 'R') {
          this.error('不支援遞迴條件 (?(R)...)', start);
        }
        this.error('條件群組的條件格式不正確', start);
      }
      if (this.peek() !== ')') this.error('條件群組缺少「)」', start);
      this.pos++;
      var condIndex = parseInt(digits, 10);
      if (condIndex < 1 || condIndex > this.prescan.count) {
        this.error('條件參照的群組 ' + condIndex + ' 不存在', start);
      }
      cond = { kind: 'index', index: condIndex };
    }
    if (cond.kind === 'name' &&
        !(cond.name in this.prescan.names) &&
        !(cond.name in this.groupNames)) {
      this.error('條件參照的命名群組「' + cond.name + '」不存在', start);
    }
    var saved = snapshotFlags(this.flags);
    this.depth++;
    if (this.depth > 500) this.error('群組巢狀過深（上限 500 層）', start);
    var alt = this.parseAlternation();
    this.depth--;
    this.expectCloseParen(start);
    this.flags = saved;
    if (alt.branches.length > 2) {
      this.error('條件群組最多只能有兩個分支（是／否）', start);
    }
    return {
      type: 'conditional', cond: cond,
      yes: alt.branches[0],
      no: alt.branches[1] || { type: 'seq', items: [], pos: start },
      pos: start
    };
  };

  Parser.prototype.makeNamedBackref = function (name, start) {
    if (!isValidGroupName(name)) {
      this.error('反向參照名稱「' + name + '」不合法', start);
    }
    if (!(name in this.prescan.names) && !(name in this.groupNames)) {
      this.error('反向參照的命名群組「' + name + '」不存在', start);
    }
    return {
      type: 'backref', index: null, name: name,
      flags: snapshotFlags(this.flags), pos: start
    };
  };

  // 字元類別 [...]：範圍、否定、POSIX [:alpha:]、內建類別、Unicode 屬性
  Parser.prototype.parseClass = function () {
    var start = this.pos;
    this.pos++; // 吃掉 [
    var negated = false;
    if (this.peek() === '^') {
      negated = true;
      this.pos++;
    }
    var items = [];
    for (;;) {
      if (this.eof()) this.error('字元類別未結束，缺少「]」', start);
      // 比照 JS：[] 是空類別（永不配對）、[^] 是任意字元類別
      if (this.peek() === ']') {
        this.pos++;
        break;
      }

      // POSIX 類別 [:alpha:] / [:^digit:]
      if (this.peek() === '[' && this.peek(1) === ':') {
        var posix = this.tryPosixClass();
        if (posix) {
          items.push(posix);
          continue;
        }
      }

      var atom = this.parseClassAtom(start);
      if (atom.kind === 'chars') {
        // \Q...\E 在類別內展開為多個字元
        for (var ci = 0; ci < atom.text.length; ci++) {
          items.push({ kind: 'char', ch: atom.text.charAt(ci) });
        }
        continue;
      }
      // 範圍 a-z（'-' 後面不是 ']' 且存在字元時才算範圍）
      if (atom.kind === 'char' && this.peek() === '-' &&
          this.peek(1) !== ']' && this.peek(1) !== '') {
        var dashPos = this.pos;
        this.pos++;
        var endAtom = this.parseClassAtom(start);
        if (endAtom.kind !== 'char') {
          this.error('字元範圍的終點不可為類別（如 \\d）', dashPos);
        }
        if (atom.ch.codePointAt(0) > endAtom.ch.codePointAt(0)) {
          this.error(
            '字元範圍起訖顛倒：「' + atom.ch + '-' + endAtom.ch + '」', dashPos);
        }
        items.push({ kind: 'range', from: atom.ch, to: endAtom.ch });
        continue;
      }
      items.push(atom);
    }
    return {
      type: 'class', negated: negated, items: items,
      flags: snapshotFlags(this.flags), pos: start
    };
  };

  Parser.prototype.tryPosixClass = function () {
    // 目前 pos 在 '[', 下一字元是 ':'
    var i = this.pos + 2;
    var negated = false;
    if (this.src.charAt(i) === '^') {
      negated = true;
      i++;
    }
    var name = '';
    while (i < this.len && isAlphaCh(this.src.charAt(i))) {
      name += this.src.charAt(i);
      i++;
    }
    if (this.src.charAt(i) === ':' && this.src.charAt(i + 1) === ']' &&
        POSIX_CLASSES[name]) {
      this.pos = i + 2;
      return { kind: 'posix', name: name, negated: negated };
    }
    return null;
  };

  Parser.prototype.parseClassAtom = function (classStart) {
    if (this.peek() === '\\') {
      var node = this.parseEscape(true);
      if (node.type === 'char') return { kind: 'char', ch: node.ch };
      if (node.type === 'builtin') return { kind: 'builtin', builtin: node.kind };
      if (node.type === 'unicode') {
        return { kind: 'unicode', name: node.name, negated: node.negated };
      }
      if (node.type === 'literal') return { kind: 'chars', text: node.text };
      this.error('字元類別內不支援此跳脫序列', classStart);
    }
    var rc = readChar(this.src, this.pos, this.flags.u);
    this.pos += rc.len;
    return { kind: 'char', ch: rc.text };
  };

  // 跳脫序列；inClass 時回傳可轉為類別項目的節點
  Parser.prototype.parseEscape = function (inClass) {
    var start = this.pos;
    this.pos++; // 吃掉反斜線
    if (this.eof()) this.error('pattern 結尾不可為孤立的反斜線', start);
    var c = this.src.charAt(this.pos);
    this.pos++;
    var flags = snapshotFlags(this.flags);

    function charNode(ch) {
      return { type: 'char', ch: ch, flags: flags, pos: start };
    }

    switch (c) {
      case 'd': case 'D': case 'w': case 'W': case 's': case 'S':
        return { type: 'builtin', kind: c, flags: flags, pos: start };
      case 'b':
        if (inClass) return charNode('\b'); // 類別內 \b 是退格字元
        return { type: 'anchor', kind: 'b', flags: flags, pos: start };
      case 'B':
        if (inClass) return charNode('B');
        return { type: 'anchor', kind: 'B', flags: flags, pos: start };
      case 'A':
        if (inClass) return charNode('A');
        return { type: 'anchor', kind: 'A', flags: flags, pos: start };
      case 'z':
        if (inClass) return charNode('z');
        return { type: 'anchor', kind: 'z', flags: flags, pos: start };
      case 'Z':
        if (inClass) return charNode('Z');
        return { type: 'anchor', kind: 'Z', flags: flags, pos: start };
      case 'G':
        if (inClass) return charNode('G');
        return { type: 'anchor', kind: 'G', flags: flags, pos: start };
      case 'K':
        if (inClass) return charNode('K');
        return { type: 'anchor', kind: 'K', flags: flags, pos: start };
      case 'n': return charNode('\n');
      case 'r': return charNode('\r');
      case 't': return charNode('\t');
      case 'f': return charNode('\f');
      case 'v': return charNode('\v');
      case '0': case '1': case '2': case '3': case '4':
      case '5': case '6': case '7': case '8': case '9':
        return this.parseNumericEscape(c, inClass, start);
      case 'k':
        if (this.peek() === '<' && !inClass) {
          var endK = this.src.indexOf('>', this.pos + 1);
          if (endK === -1) this.error('\\k<名稱> 缺少「>」', start);
          var kName = this.src.slice(this.pos + 1, endK);
          this.pos = endK + 1;
          return this.makeNamedBackref(kName, start);
        }
        return charNode('k');
      case 'p': case 'P':
        if (this.peek() === '{') {
          var endBrace = this.src.indexOf('}', this.pos + 1);
          if (endBrace === -1) this.error('\\p{屬性} 缺少「}」', start);
          var propName = this.src.slice(this.pos + 1, endBrace);
          this.pos = endBrace + 1;
          if (!isKnownUnicodeProp(propName)) {
            this.error('未知的 Unicode 屬性「' + propName + '」', start);
          }
          return {
            type: 'unicode', name: propName, negated: c === 'P',
            flags: flags, pos: start
          };
        }
        return charNode(c);
      case 'x': {
        var h1 = this.peek();
        var h2 = this.peek(1);
        if (isHexCh(h1) && isHexCh(h2)) {
          this.pos += 2;
          return charNode(String.fromCharCode(parseInt(h1 + h2, 16)));
        }
        if (this.flags.u) this.error('\\x 後面必須是兩位十六進位數字', start);
        return charNode('x');
      }
      case 'u': {
        if (this.peek() === '{') {
          var endU = this.src.indexOf('}', this.pos + 1);
          if (endU === -1) this.error('\\u{...} 缺少「}」', start);
          var hexStr = this.src.slice(this.pos + 1, endU);
          var validHex = hexStr.length > 0;
          for (var hi = 0; hi < hexStr.length; hi++) {
            if (!isHexCh(hexStr.charAt(hi))) validHex = false;
          }
          if (!validHex) this.error('\\u{...} 內必須是十六進位數字', start);
          var cp = parseInt(hexStr, 16);
          if (cp > 0x10ffff) this.error('Unicode code point 超出範圍', start);
          this.pos = endU + 1;
          return charNode(String.fromCodePoint(cp));
        }
        var u4 = this.src.slice(this.pos, this.pos + 4);
        var ok4 = u4.length === 4;
        for (var ui = 0; ui < u4.length; ui++) {
          if (!isHexCh(u4.charAt(ui))) ok4 = false;
        }
        if (ok4) {
          this.pos += 4;
          return charNode(String.fromCharCode(parseInt(u4, 16)));
        }
        if (this.flags.u) this.error('\\u 後面必須是四位十六進位數字', start);
        return charNode('u');
      }
      case 'c': {
        var ctrl = this.peek();
        if (isAlphaCh(ctrl)) {
          this.pos++;
          return charNode(String.fromCharCode(ctrl.toUpperCase().charCodeAt(0) & 31));
        }
        return charNode('c');
      }
      case 'Q': {
        // \Q ... \E 字面引用（Perl 風格）
        var endQ = this.src.indexOf('\\E', this.pos);
        var literalText;
        if (endQ === -1) {
          literalText = this.src.slice(this.pos);
          this.pos = this.len;
        } else {
          literalText = this.src.slice(this.pos, endQ);
          this.pos = endQ + 2;
        }
        return {
          type: 'literal', text: literalText, flags: flags, pos: start
        };
      }
      default:
        break;
    }

    // 未知跳脫：unicode 模式視為錯誤；一般模式比照 JS Annex B 視為字面字元
    if (isAlphaCh(c) || isDigitCh(c)) {
      if (this.flags.u) {
        this.error('未知跳脫序列「\\' + c + '」', start);
      }
      return charNode(c);
    }
    // 標點符號跳脫即字面字元（如 \. \* \\ \/）
    return charNode(c);
  };

  // \1..\99 反向參照、\0 與八進位跳脫
  Parser.prototype.parseNumericEscape = function (firstDigit, inClass, start) {
    var flags = snapshotFlags(this.flags);
    function charNode(ch) {
      return { type: 'char', ch: ch, flags: flags, pos: start };
    }
    if (!inClass && firstDigit !== '0') {
      var twoDigit = null;
      if (isDigitCh(this.peek())) {
        twoDigit = parseInt(firstDigit + this.peek(), 10);
      }
      if (twoDigit !== null && twoDigit <= this.prescan.count) {
        this.pos++;
        return {
          type: 'backref', index: twoDigit, name: null,
          flags: flags, pos: start
        };
      }
      var oneDigit = parseInt(firstDigit, 10);
      if (oneDigit <= this.prescan.count) {
        return {
          type: 'backref', index: oneDigit, name: null,
          flags: flags, pos: start
        };
      }
      // 群組不存在時比照 JS：八進位或字面數字
    }
    if (isOctalCh(firstDigit)) {
      var octal = firstDigit;
      // \0 後接數字或一般八進位最多三位；首位 4-7 時最多兩位（JS 規則）
      var maxExtra = firstDigit <= '3' ? 2 : 1;
      while (maxExtra > 0 && isOctalCh(this.peek())) {
        octal += this.peek();
        this.pos++;
        maxExtra--;
      }
      return charNode(String.fromCharCode(parseInt(octal, 8) & 0xff));
    }
    // \8 \9 且無對應群組：字面數字
    return charNode(firstDigit);
  };

  function parsePattern(pattern, flags) {
    if (typeof pattern !== 'string') {
      throw new RegexSyntaxError('pattern 必須是字串', '', 0);
    }
    var parser = new Parser(pattern, flags);
    var ast = parser.parse();
    return {
      ast: ast,
      groupCount: Math.max(parser.groupCount, 0),
      groupNames: parser.groupNames,
      groupNameList: parser.groupNameList.slice()
    };
  }

  // ------------------------------------------------------------------
  // 回溯式配對器（continuation-passing style）
  // matchNode(node, pos, caps, ctx, k)：k(newPos) 回傳 true 表示整體成功
  // caps 為陣列，caps[0] 保留給整體配對，caps[n] 為第 n 群組文字或 undefined
  // capsIdx[n] 為 [start, end] 索引（供 d 旗標與 highlight 使用）
  // ------------------------------------------------------------------

  function makeContext(compiled, str, opts) {
    opts = opts || {};
    return {
      compiled: compiled,
      str: str,
      steps: 0,
      stepLimit: opts.stepLimit !== undefined
        ? opts.stepLimit : compiled.stepLimit,
      deadline: opts.timeLimitMs
        ? Date.now() + opts.timeLimitMs
        : (compiled.timeLimitMs ? Date.now() + compiled.timeLimitMs : 0),
      searchStart: opts.searchStart || 0,
      kStart: -1 // \K 設定的配對起點
    };
  }

  function step(ctx) {
    ctx.steps++;
    if (ctx.steps > ctx.stepLimit) {
      throw new RegexTimeoutError(ctx.compiled.source, ctx.steps, ctx.stepLimit);
    }
    if (ctx.deadline && (ctx.steps & 4095) === 0 && Date.now() > ctx.deadline) {
      throw new RegexTimeoutError(ctx.compiled.source, ctx.steps, ctx.stepLimit);
    }
  }

  function snapshotCaps(caps, capsIdx) {
    return { caps: caps.slice(), capsIdx: capsIdx.slice() };
  }

  function restoreCaps(caps, capsIdx, snap) {
    caps.length = 0;
    capsIdx.length = 0;
    for (var i = 0; i < snap.caps.length; i++) caps.push(snap.caps[i]);
    for (var j = 0; j < snap.capsIdx.length; j++) capsIdx.push(snap.capsIdx[j]);
  }

  function anchorTest(node, pos, ctx) {
    var str = ctx.str;
    switch (node.kind) {
      case '^':
        if (pos === 0) return true;
        return node.flags.m && isLineTerminatorCh(prevChar(str, pos));
      case '$':
        if (pos === str.length) return true;
        return node.flags.m && isLineTerminatorCh(str.charAt(pos));
      case 'A':
        return pos === 0;
      case 'z':
        return pos === str.length;
      case 'Z':
        if (pos === str.length) return true;
        // 字串結尾前的最後一個換行之前
        if (pos === str.length - 1 && str.charAt(pos) === '\n') return true;
        if (pos === str.length - 2 &&
            str.charAt(pos) === '\r' && str.charAt(pos + 1) === '\n') return true;
        return false;
      case 'G':
        return pos === ctx.searchStart;
      case 'b':
        return isWordAt(str, pos - 1) !== isWordAt(str, pos);
      case 'B':
        return isWordAt(str, pos - 1) === isWordAt(str, pos);
      default:
        return false;
    }
  }

  function matchNode(node, pos, caps, capsIdx, ctx, k) {
    step(ctx);
    var str = ctx.str;
    switch (node.type) {
      case 'empty':
        return k(pos);
      case 'char': {
        var rc = readChar(str, pos, node.flags.u);
        if (rc && charEquals(rc.text, node.ch, node.flags.i)) {
          return k(pos + rc.len);
        }
        return false;
      }
      case 'literal': {
        if (stringEqualsAt(str, pos, node.text, node.flags.i)) {
          return k(pos + node.text.length);
        }
        return false;
      }
      case 'dot': {
        var dc = readChar(str, pos, node.flags.u);
        if (!dc) return false;
        if (!node.flags.s && isLineTerminatorCh(dc.text)) return false;
        return k(pos + dc.len);
      }
      case 'builtin': {
        var bc = readChar(str, pos, node.flags.u);
        if (bc && builtinTest(node.kind, bc.text)) return k(pos + bc.len);
        return false;
      }
      case 'unicode': {
        var uc = readChar(str, pos, true);
        if (!uc) return false;
        var uhit = unicodePropTest(node.name, uc.text);
        if (node.negated) uhit = !uhit;
        if (uhit) return k(pos + uc.len);
        return false;
      }
      case 'class': {
        var cc = readChar(str, pos, node.flags.u);
        if (cc && classTest(node, cc.text)) return k(pos + cc.len);
        return false;
      }
      case 'anchor': {
        if (node.kind === 'K') {
          var savedK = ctx.kStart;
          ctx.kStart = pos;
          if (k(pos)) return true;
          ctx.kStart = savedK;
          return false;
        }
        return anchorTest(node, pos, ctx) ? k(pos) : false;
      }
      case 'seq':
        return matchSequence(node.items, 0, pos, caps, capsIdx, ctx, k);
      case 'alt': {
        for (var bi = 0; bi < node.branches.length; bi++) {
          var snap = snapshotCaps(caps, capsIdx);
          if (matchNode(node.branches[bi], pos, caps, capsIdx, ctx, k)) {
            return true;
          }
          restoreCaps(caps, capsIdx, snap);
        }
        return false;
      }
      case 'group':
        return matchGroup(node, pos, caps, capsIdx, ctx, k);
      case 'quant':
        return matchQuant(node, pos, caps, capsIdx, ctx, k);
      case 'backref': {
        var refIndex = node.index !== null
          ? node.index : ctx.compiled.groupNames[node.name];
        var refText = caps[refIndex];
        if (refText === undefined) return k(pos); // 未捕捉群組配對空字串
        if (stringEqualsAt(str, pos, refText, node.flags.i)) {
          return k(pos + refText.length);
        }
        return false;
      }
      case 'lookahead':
        return matchLookahead(node, pos, caps, capsIdx, ctx, k);
      case 'lookbehind':
        return matchLookbehind(node, pos, caps, capsIdx, ctx, k);
      case 'conditional': {
        var takeYes;
        if (node.cond.kind === 'index') {
          takeYes = caps[node.cond.index] !== undefined;
        } else if (node.cond.kind === 'name') {
          var condIdx = ctx.compiled.groupNames[node.cond.name];
          takeYes = caps[condIdx] !== undefined;
        } else {
          var condSnap = snapshotCaps(caps, capsIdx);
          var lookOk = matchNode(node.cond.node, pos, caps, capsIdx, ctx,
            function () { return true; });
          restoreCaps(caps, capsIdx, condSnap);
          // 否定前瞻節點本身已含否定語意，直接採用結果
          takeYes = lookOk;
        }
        return matchNode(takeYes ? node.yes : node.no,
          pos, caps, capsIdx, ctx, k);
      }
      default:
        return false;
    }
  }

  function matchSequence(items, index, pos, caps, capsIdx, ctx, k) {
    if (index >= items.length) return k(pos);
    return matchNode(items[index], pos, caps, capsIdx, ctx, function (next) {
      return matchSequence(items, index + 1, next, caps, capsIdx, ctx, k);
    });
  }

  function matchGroup(node, pos, caps, capsIdx, ctx, k) {
    if (node.atomic) {
      // 原子群組：子模式第一個成功結果即鎖定，不再回溯進去
      var snapA = snapshotCaps(caps, capsIdx);
      var foundEnd = -1;
      var foundSnap = null;
      var okAtomic = matchNode(node.child, pos, caps, capsIdx, ctx,
        function (end) {
          foundEnd = end;
          foundSnap = snapshotCaps(caps, capsIdx);
          return true;
        });
      if (!okAtomic) {
        restoreCaps(caps, capsIdx, snapA);
        return false;
      }
      restoreCaps(caps, capsIdx, foundSnap);
      if (k(foundEnd)) return true;
      restoreCaps(caps, capsIdx, snapA);
      return false;
    }
    if (node.index === null) {
      return matchNode(node.child, pos, caps, capsIdx, ctx, k);
    }
    var index = node.index;
    return matchNode(node.child, pos, caps, capsIdx, ctx, function (end) {
      var savedText = caps[index];
      var savedIdx = capsIdx[index];
      caps[index] = ctx.str.slice(pos, end);
      capsIdx[index] = [pos, end];
      if (k(end)) return true;
      caps[index] = savedText;
      capsIdx[index] = savedIdx;
      return false;
    });
  }

  // 清除量詞原子內群組的捕捉（JS RepeatMatcher 語意），回傳還原函式
  function clearQuantCaps(node, caps, capsIdx) {
    if (!node.capLo || node.capHi < node.capLo) return null;
    var saved = [];
    for (var i = node.capLo; i <= node.capHi; i++) {
      saved.push([i, caps[i], capsIdx[i]]);
      caps[i] = undefined;
      capsIdx[i] = undefined;
    }
    return saved;
  }

  function restoreQuantCaps(saved, caps, capsIdx) {
    if (!saved) return;
    for (var i = 0; i < saved.length; i++) {
      caps[saved[i][0]] = saved[i][1];
      capsIdx[saved[i][0]] = saved[i][2];
    }
  }

  function matchQuant(node, pos, caps, capsIdx, ctx, k) {
    if (node.possessive) return matchQuantPossessive(node, pos, caps, capsIdx, ctx, k);
    // 簡單消耗型子節點且無捕捉時走迭代快速路徑，避免深遞迴
    if (isConsumingType(node.child.type) && node.child.type !== 'literal' &&
        (!node.capLo || node.capHi < node.capLo)) {
      return matchQuantSimple(node, pos, caps, capsIdx, ctx, k);
    }
    function rep(count, cur) {
      step(ctx);
      if (node.greedy) {
        if (count < node.max) {
          var saved = clearQuantCaps(node, caps, capsIdx);
          var more = matchNode(node.child, cur, caps, capsIdx, ctx,
            function (end) {
              if (end === cur) {
                // 空配對：未達下限才繼續計數，否則停止擴張避免無限迴圈
                if (count < node.min) return rep(count + 1, end);
                return false;
              }
              return rep(count + 1, end);
            });
          if (more) return true;
          restoreQuantCaps(saved, caps, capsIdx);
        }
        if (count >= node.min) return k(cur);
        return false;
      }
      // 懶惰量詞：先試著結束，再試著多吃一個
      if (count >= node.min && k(cur)) return true;
      if (count < node.max) {
        var savedLazy = clearQuantCaps(node, caps, capsIdx);
        var moreLazy = matchNode(node.child, cur, caps, capsIdx, ctx,
          function (end) {
            if (end === cur) {
              if (count < node.min) return rep(count + 1, end);
              return false;
            }
            return rep(count + 1, end);
          });
        if (moreLazy) return true;
        restoreQuantCaps(savedLazy, caps, capsIdx);
      }
      return false;
    }
    return rep(0, pos);
  }

  // 單字元子節點的迭代量詞：先掃出所有可達位置，再依貪婪／懶惰順序試 k
  function matchQuantSimple(node, pos, caps, capsIdx, ctx, k) {
    var str = ctx.str;
    var positions = [pos];
    var cur = pos;
    var count = 0;
    while (count < node.max) {
      step(ctx);
      var rc = readChar(str, cur, node.child.flags && node.child.flags.u);
      if (!rc) break;
      if (!nodeCharTest(node.child, rc.text)) break;
      cur += rc.len;
      count++;
      positions.push(cur);
    }
    if (count < node.min) return false;
    var i;
    if (node.greedy) {
      for (i = count; i >= node.min; i--) {
        step(ctx);
        if (k(positions[i])) return true;
      }
    } else {
      for (i = node.min; i <= count; i++) {
        step(ctx);
        if (k(positions[i])) return true;
      }
    }
    return false;
  }

  function matchQuantPossessive(node, pos, caps, capsIdx, ctx, k) {
    var snap = snapshotCaps(caps, capsIdx);
    var cur = pos;
    var count = 0;
    while (count < node.max) {
      step(ctx);
      var saved = clearQuantCaps(node, caps, capsIdx);
      var foundEnd = -1;
      var foundSnap = null;
      var ok = matchNode(node.child, cur, caps, capsIdx, ctx, function (end) {
        foundEnd = end;
        foundSnap = snapshotCaps(caps, capsIdx);
        return true;
      });
      if (!ok) {
        restoreQuantCaps(saved, caps, capsIdx);
        break;
      }
      restoreCaps(caps, capsIdx, foundSnap);
      count++;
      if (foundEnd === cur) {
        cur = foundEnd;
        if (count >= node.min) break;
        continue;
      }
      cur = foundEnd;
    }
    if (count < node.min) {
      restoreCaps(caps, capsIdx, snap);
      return false;
    }
    // 獨佔：不回溯，k 失敗就整體失敗
    if (k(cur)) return true;
    restoreCaps(caps, capsIdx, snap);
    return false;
  }

  function matchLookahead(node, pos, caps, capsIdx, ctx, k) {
    var snap = snapshotCaps(caps, capsIdx);
    var found = matchNode(node.child, pos, caps, capsIdx, ctx,
      function () { return true; });
    if (node.negated) {
      restoreCaps(caps, capsIdx, snap);
      return found ? false : k(pos);
    }
    if (!found) {
      restoreCaps(caps, capsIdx, snap);
      return false;
    }
    // 肯定前瞻的捕捉保留；前瞻本身是原子的，不回溯進去
    if (k(pos)) return true;
    restoreCaps(caps, capsIdx, snap);
    return false;
  }

  function matchLookbehind(node, pos, caps, capsIdx, ctx, k) {
    var bounds = lengthBounds(node.child);
    var earliest = bounds.max === Infinity ? 0 : Math.max(0, pos - bounds.max);
    var latest = Math.max(earliest, pos - bounds.min);
    var snap = snapshotCaps(caps, capsIdx);
    // 由最長往最短試，讓貪婪子模式的捕捉盡量完整
    for (var startAt = earliest; startAt <= latest; startAt++) {
      restoreCaps(caps, capsIdx, snap);
      var matched = matchNode(node.child, startAt, caps, capsIdx, ctx,
        function (end) { return end === pos; });
      if (matched) {
        if (node.negated) {
          restoreCaps(caps, capsIdx, snap);
          return false;
        }
        if (k(pos)) return true;
        restoreCaps(caps, capsIdx, snap);
        return false;
      }
    }
    restoreCaps(caps, capsIdx, snap);
    return node.negated ? k(pos) : false;
  }

  // ------------------------------------------------------------------
  // 編譯後物件：test / exec / matchAll / replace / split 等介面
  // ------------------------------------------------------------------

  function CompiledRegex(pattern, flagsObj, parsed, opts) {
    opts = opts || {};
    this.source = pattern;
    this.flagsObj = flagsObj;
    this.flags = flagsToString(flagsObj);
    this.ast = parsed.ast;
    this.groupCount = parsed.groupCount;
    this.groupNames = parsed.groupNames;
    this.groupNameList = parsed.groupNameList;
    this.stepLimit = opts.stepLimit !== undefined
      ? opts.stepLimit : DEFAULT_STEP_LIMIT;
    this.timeLimitMs = opts.timeLimitMs || 0;
    this.optimize = opts.optimize !== false;
    this.execAst = this.optimize ? optimizeNode(parsed.ast) : parsed.ast;
    this._prefix = literalPrefix(this.execAst);
    this.lastIndex = 0;
    this.lastSteps = 0;
    // 比照宿主物件的唯讀屬性命名，方便 UI 顯示
    this.global = !!flagsObj.g;
    this.ignoreCase = !!flagsObj.i;
    this.multiline = !!flagsObj.m;
    this.dotAll = !!flagsObj.s;
    this.sticky = !!flagsObj.y;
    this.unicode = !!flagsObj.u;
    this.hasIndices = !!flagsObj.d;
    this.extended = !!flagsObj.x;
  }

  function buildResult(compiled, str, start, end, caps, capsIdx, ctx) {
    var result = [str.slice(start, end)];
    var groups = [];
    var i;
    for (i = 1; i <= compiled.groupCount; i++) {
      result.push(caps[i]);
      groups.push(caps[i]);
    }
    result.match = result[0];
    result.index = start;
    result.end = end;
    result.input = str;
    result.groups = groups;
    result.captures = groups;
    var named = {};
    for (var name in compiled.groupNames) {
      if (Object.prototype.hasOwnProperty.call(compiled.groupNames, name)) {
        named[name] = caps[compiled.groupNames[name]];
      }
    }
    result.named = named;
    if (compiled.flagsObj.d) {
      var indices = [[start, end]];
      for (i = 1; i <= compiled.groupCount; i++) {
        indices.push(capsIdx[i] ? capsIdx[i].slice() : undefined);
      }
      var namedIndices = {};
      for (var nm in compiled.groupNames) {
        if (Object.prototype.hasOwnProperty.call(compiled.groupNames, nm)) {
          var idx = capsIdx[compiled.groupNames[nm]];
          namedIndices[nm] = idx ? idx.slice() : undefined;
        }
      }
      indices.groups = namedIndices;
      result.indices = indices;
    }
    result.steps = ctx ? ctx.steps : 0;
    return result;
  }

  // 在指定位置嘗試配對（黏著語意）
  CompiledRegex.prototype._matchAtCtx = function (str, start, ctx) {
    var caps = new Array(this.groupCount + 1);
    var capsIdx = new Array(this.groupCount + 1);
    ctx.kStart = -1;
    var endFound = -1;
    var ok = matchNode(this.execAst, start, caps, capsIdx, ctx, function (end) {
      endFound = end;
      return true;
    });
    if (!ok) return null;
    var matchStart = ctx.kStart >= 0 ? ctx.kStart : start;
    return buildResult(this, str, matchStart, endFound, caps, capsIdx, ctx);
  };

  CompiledRegex.prototype.matchAt = function (str, start, opts) {
    str = String(str);
    start = Math.max(0, Math.min(start || 0, str.length));
    var ctx = makeContext(this, str, opts);
    ctx.searchStart = start;
    try {
      return this._matchAtCtx(str, start, ctx);
    } finally {
      this.lastSteps = ctx.steps;
    }
  };

  // 從 start 起往後搜尋第一個配對；字面前綴存在時用 indexOf 跳躍候選位置
  CompiledRegex.prototype._searchFrom = function (str, start, opts) {
    var ctx = makeContext(this, str, opts);
    ctx.searchStart = start;
    try {
      if (this._prefix) {
        var candidate = str.indexOf(this._prefix, start);
        while (candidate !== -1) {
          var hit = this._matchAtCtx(str, candidate, ctx);
          if (hit) return hit;
          candidate = str.indexOf(this._prefix, candidate + 1);
        }
        return null;
      }
      for (var pos = start; pos <= str.length; pos++) {
        var result = this._matchAtCtx(str, pos, ctx);
        if (result) return result;
      }
      return null;
    } finally {
      this.lastSteps = ctx.steps;
    }
  };

  function normalizeExecOpts(compiled, optsOrStart) {
    if (typeof optsOrStart === 'number') return { startIndex: optsOrStart };
    return optsOrStart || {};
  }

  CompiledRegex.prototype.exec = function (str, optsOrStart) {
    str = String(str);
    var opts = normalizeExecOpts(this, optsOrStart);
    var start;
    if (opts.startIndex !== undefined) start = opts.startIndex;
    else if (this.flagsObj.g || this.flagsObj.y) start = this.lastIndex;
    else start = 0;
    start = Math.max(0, start);
    var result = null;
    if (start <= str.length) {
      result = this.flagsObj.y
        ? this.matchAt(str, start, opts)
        : this._searchFrom(str, start, opts);
    }
    if (this.flagsObj.g || this.flagsObj.y) {
      this.lastIndex = result ? result.end : 0;
    }
    return result;
  };

  CompiledRegex.prototype.test = function (str, optsOrStart) {
    return this.exec(str, optsOrStart) !== null;
  };

  // search 不受 g/y 的 lastIndex 影響，也不更動它（比照 String.search）
  CompiledRegex.prototype.search = function (str, opts) {
    str = String(str);
    var start = opts && opts.startIndex ? opts.startIndex : 0;
    var result = this._searchFrom(str, start, opts);
    return result ? result.index : -1;
  };

  function advanceIndex(str, pos, unicode) {
    if (unicode && pos + 1 < str.length) {
      var code = str.charCodeAt(pos);
      var next = str.charCodeAt(pos + 1);
      if (code >= 0xd800 && code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        return pos + 2;
      }
    }
    return pos + 1;
  }

  CompiledRegex.prototype.matchAll = function (str, opts) {
    str = String(str);
    var results = [];
    var pos = opts && opts.startIndex ? opts.startIndex : 0;
    var guard = 0;
    var maxMatches = opts && opts.limit ? opts.limit : Infinity;
    while (pos <= str.length && results.length < maxMatches) {
      var result = this._searchFrom(str, pos, opts);
      if (!result) break;
      results.push(result);
      pos = result.end > result.index
        ? result.end
        : advanceIndex(str, result.end, this.flagsObj.u);
      if (++guard > str.length + 2) break; // 理論上不會發生，防呆
    }
    return results;
  };

  CompiledRegex.prototype.findAll = CompiledRegex.prototype.matchAll;

  CompiledRegex.prototype.count = function (str, opts) {
    return this.matchAll(str, opts).length;
  };

  CompiledRegex.prototype.matchIterator = function* (str, opts) {
    var all = this.matchAll(str, opts);
    for (var i = 0; i < all.length; i++) yield all[i];
  };

  // 展開取代字串中的 $ 樣式：$$ $& $` $' $1 $12 $<名稱>
  function expandReplacement(template, result, str, compiled) {
    var out = '';
    var i = 0;
    while (i < template.length) {
      var ch = template.charAt(i);
      if (ch !== '$' || i + 1 >= template.length) {
        out += ch;
        i++;
        continue;
      }
      var next = template.charAt(i + 1);
      if (next === '$') { out += '$'; i += 2; continue; }
      if (next === '&') { out += result.match; i += 2; continue; }
      if (next === '`') { out += str.slice(0, result.index); i += 2; continue; }
      if (next === "'") { out += str.slice(result.end); i += 2; continue; }
      if (next === '<' && compiled.groupNameList.length > 0) {
        var close = template.indexOf('>', i + 2);
        if (close !== -1) {
          var gname = template.slice(i + 2, close);
          var gval = result.named[gname];
          out += gval === undefined ? '' : gval;
          i = close + 1;
          continue;
        }
        out += ch;
        i++;
        continue;
      }
      if (isDigitCh(next)) {
        var two = template.slice(i + 1, i + 3);
        var twoNum = two.length === 2 && isDigitCh(two.charAt(1))
          ? parseInt(two, 10) : null;
        if (twoNum !== null && twoNum >= 1 && twoNum <= compiled.groupCount) {
          var v2 = result.groups[twoNum - 1];
          out += v2 === undefined ? '' : v2;
          i += 3;
          continue;
        }
        var oneNum = parseInt(next, 10);
        if (oneNum >= 1 && oneNum <= compiled.groupCount) {
          var v1 = result.groups[oneNum - 1];
          out += v1 === undefined ? '' : v1;
          i += 2;
          continue;
        }
        out += ch;
        i++;
        continue;
      }
      out += ch;
      i++;
    }
    return out;
  }

  CompiledRegex.prototype.replace = function (str, replacement, opts) {
    str = String(str);
    var all = this.flagsObj.g || (opts && opts.all);
    var matches = all
      ? this.matchAll(str, opts)
      : (function (self) {
          var first = self._searchFrom(str, 0, opts);
          return first ? [first] : [];
        })(this);
    if (matches.length === 0) return str;
    var out = '';
    var lastEnd = 0;
    for (var i = 0; i < matches.length; i++) {
      var m = matches[i];
      out += str.slice(lastEnd, m.index);
      if (typeof replacement === 'function') {
        var args = [m.match];
        for (var gi = 0; gi < m.groups.length; gi++) args.push(m.groups[gi]);
        args.push(m.index);
        args.push(str);
        if (this.groupNameList.length > 0) args.push(m.named);
        out += String(replacement.apply(null, args));
      } else {
        out += expandReplacement(String(replacement), m, str, this);
      }
      lastEnd = m.end;
    }
    out += str.slice(lastEnd);
    return out;
  };

  CompiledRegex.prototype.replaceAll = function (str, replacement, opts) {
    var merged = {};
    if (opts) {
      for (var key in opts) merged[key] = opts[key];
    }
    merged.all = true;
    return this.replace(str, replacement, merged);
  };

  // 比照 JS String.split 的演算法（含捕捉群組插入與 limit）
  CompiledRegex.prototype.split = function (str, limit, opts) {
    str = String(str);
    var lim = limit === undefined ? Infinity : Math.floor(limit);
    if (lim <= 0) return [];
    if (str.length === 0) {
      return this.matchAt(str, 0, opts) ? [] : [''];
    }
    var results = [];
    var lastEnd = 0;
    var pos = 0;
    while (pos < str.length) {
      var m = this.matchAt(str, pos, opts);
      if (!m) {
        pos = advanceIndex(str, pos, this.flagsObj.u);
        continue;
      }
      if (m.end === lastEnd) {
        pos = advanceIndex(str, pos, this.flagsObj.u);
        continue;
      }
      results.push(str.slice(lastEnd, m.index));
      if (results.length >= lim) return results.slice(0, lim);
      for (var gi = 0; gi < m.groups.length; gi++) {
        results.push(m.groups[gi]);
        if (results.length >= lim) return results.slice(0, lim);
      }
      lastEnd = m.end;
      pos = m.end;
    }
    results.push(str.slice(lastEnd));
    return results.slice(0, lim);
  };

  CompiledRegex.prototype.reset = function () {
    this.lastIndex = 0;
    return this;
  };

  CompiledRegex.prototype.toString = function () {
    var escaped = '';
    for (var i = 0; i < this.source.length; i++) {
      var ch = this.source.charAt(i);
      if (ch === '/' && this.source.charAt(i - 1) !== '\\') escaped += '\\/';
      else escaped += ch;
    }
    return '/' + escaped + '/' + this.flags;
  };

  // 以下方法委派給後面定義的分析／說明／NFA 函式
  CompiledRegex.prototype.explain = function () { return explainCompiled(this); };
  CompiledRegex.prototype.analyze = function () { return analyzeCompiled(this); };
  CompiledRegex.prototype.toNFA = function () { return buildNFA(this); };
  CompiledRegex.prototype.toDOT = function () { return nfaToDOT(buildNFA(this)); };
  CompiledRegex.prototype.serialize = function () { return serializeNode(this.ast); };
  CompiledRegex.prototype.highlight = function (str, matches) {
    str = String(str);
    return highlightSegments(str, matches || this.matchAll(str));
  };
  CompiledRegex.prototype.generateExamples = function (count, seed) {
    return generateExamples(this, count, seed);
  };
  CompiledRegex.prototype.benchmark = function (input, opts) {
    return benchmarkCompiled(this, input, opts);
  };

  function compile(pattern, flags, opts) {
    // 允許 compile(pattern, opts物件) 的省略旗標寫法
    if (flags && typeof flags === 'object') {
      opts = flags;
      flags = opts.flags || '';
    }
    if (pattern instanceof CompiledRegex && !flags) return pattern;
    var flagsObj = parseFlags(flags || '', pattern);
    var parsed = parsePattern(pattern, flagsObj);
    return new CompiledRegex(pattern, flagsObj, parsed, opts);
  }

  function tryCompile(pattern, flags, opts) {
    try {
      return { ok: true, regex: compile(pattern, flags, opts), error: null };
    } catch (err) {
      return { ok: false, regex: null, error: err };
    }
  }

  function validate(pattern, flags) {
    var attempt = tryCompile(pattern, flags);
    if (attempt.ok) {
      return {
        ok: true, error: null, position: -1, message: '語法正確',
        groupCount: attempt.regex.groupCount,
        groupNames: attempt.regex.groupNameList.slice()
      };
    }
    var err = attempt.error;
    return {
      ok: false,
      error: err,
      position: err.position !== undefined ? err.position : -1,
      message: err.message,
      formatted: err.format ? err.format() : String(err)
    };
  }

  function parse(pattern, flags) {
    var flagsObj = parseFlags(flags || '', pattern);
    var parsed = parsePattern(pattern, flagsObj);
    return {
      ast: parsed.ast,
      groupCount: parsed.groupCount,
      groupNames: parsed.groupNames,
      groupNameList: parsed.groupNameList,
      flags: flagsObj,
      source: pattern
    };
  }

  // ------------------------------------------------------------------
  // AST 工具：走訪、複製、長度界限、nullable、first-set、字面前綴
  // ------------------------------------------------------------------

  function childNodes(node) {
    switch (node.type) {
      case 'alt': return node.branches;
      case 'seq': return node.items;
      case 'group': case 'quant': case 'lookahead': case 'lookbehind':
        return [node.child];
      case 'conditional': {
        var kids = [node.yes, node.no];
        if (node.cond.kind === 'look') kids.unshift(node.cond.node);
        return kids;
      }
      default: return [];
    }
  }

  function walkAST(node, visitor, depth, parent) {
    depth = depth || 0;
    var keepGoing = visitor(node, depth, parent || null);
    if (keepGoing === false) return;
    var kids = childNodes(node);
    for (var i = 0; i < kids.length; i++) {
      walkAST(kids[i], visitor, depth + 1, node);
    }
  }

  function countNodes(node) {
    var count = 0;
    walkAST(node, function () { count++; });
    return count;
  }

  function findNodes(node, type) {
    var found = [];
    walkAST(node, function (n) {
      if (n.type === type) found.push(n);
    });
    return found;
  }

  function containsCapture(node) {
    var found = false;
    walkAST(node, function (n) {
      if (n.type === 'group' && n.index !== null) found = true;
    });
    return found;
  }

  function cloneAST(node) {
    if (node === null || typeof node !== 'object') return node;
    if (Array.isArray(node)) {
      var arr = [];
      for (var i = 0; i < node.length; i++) arr.push(cloneAST(node[i]));
      return arr;
    }
    var copy = {};
    for (var key in node) {
      if (Object.prototype.hasOwnProperty.call(node, key)) {
        copy[key] = cloneAST(node[key]);
      }
    }
    return copy;
  }

  // 可 JSON 化的 AST（Infinity 轉成字串）
  function astToJSON(node) {
    return JSON.parse(JSON.stringify(node, function (key, value) {
      return value === Infinity ? 'Infinity' : value;
    }));
  }

  function isNullable(node) {
    switch (node.type) {
      case 'empty': case 'anchor': case 'lookahead': case 'lookbehind':
        return true;
      case 'char': case 'dot': case 'builtin': case 'class': case 'unicode':
        return false;
      case 'literal': return node.text.length === 0;
      case 'backref': return true; // 未捕捉時配對空字串，保守視為可空
      case 'seq':
        return node.items.every(isNullable);
      case 'alt':
        return node.branches.some(isNullable);
      case 'group':
        return isNullable(node.child);
      case 'quant':
        return node.min === 0 || isNullable(node.child);
      case 'conditional':
        return isNullable(node.yes) || isNullable(node.no);
      default:
        return false;
    }
  }

  // 配對長度上下界（backref 與條件分支採保守估計）
  function lengthBounds(node) {
    switch (node.type) {
      case 'empty': case 'anchor': case 'lookahead': case 'lookbehind':
        return { min: 0, max: 0 };
      case 'char': case 'dot': case 'builtin': case 'class': case 'unicode':
        return { min: 1, max: 1 };
      case 'literal':
        return { min: node.text.length, max: node.text.length };
      case 'backref':
        return { min: 0, max: Infinity };
      case 'seq': {
        var sMin = 0;
        var sMax = 0;
        for (var i = 0; i < node.items.length; i++) {
          var b = lengthBounds(node.items[i]);
          sMin += b.min;
          sMax = (sMax === Infinity || b.max === Infinity)
            ? Infinity : sMax + b.max;
        }
        return { min: sMin, max: sMax };
      }
      case 'alt': {
        var aMin = Infinity;
        var aMax = 0;
        for (var j = 0; j < node.branches.length; j++) {
          var bb = lengthBounds(node.branches[j]);
          if (bb.min < aMin) aMin = bb.min;
          if (bb.max > aMax) aMax = bb.max;
        }
        return { min: aMin === Infinity ? 0 : aMin, max: aMax };
      }
      case 'group':
        return lengthBounds(node.child);
      case 'quant': {
        var qb = lengthBounds(node.child);
        return {
          min: qb.min * node.min,
          max: node.max === Infinity
            ? (qb.max === 0 ? 0 : Infinity)
            : qb.max * node.max
        };
      }
      case 'conditional': {
        var yb = lengthBounds(node.yes);
        var nb = lengthBounds(node.no);
        return {
          min: Math.min(yb.min, nb.min),
          max: Math.max(yb.max, nb.max)
        };
      }
      default:
        return { min: 0, max: Infinity };
    }
  }

  // 必要字面前綴：配對起點必定以此字串開頭時才回傳，否則 null
  function literalPrefix(node) {
    switch (node.type) {
      case 'char':
        return node.flags.i ? null : node.ch;
      case 'literal':
        return node.flags.i ? null : (node.text || null);
      case 'group':
        return literalPrefix(node.child);
      case 'alt': {
        var common = null;
        for (var i = 0; i < node.branches.length; i++) {
          var p = literalPrefix(node.branches[i]);
          if (!p) return null;
          if (common === null) {
            common = p;
          } else {
            var j = 0;
            while (j < common.length && j < p.length &&
                   common.charAt(j) === p.charAt(j)) j++;
            common = common.slice(0, j);
            if (!common) return null;
          }
        }
        return common;
      }
      case 'seq': {
        var out = '';
        for (var s = 0; s < node.items.length; s++) {
          var item = node.items[s];
          if (item.type === 'anchor' || item.type === 'lookahead' ||
              item.type === 'lookbehind' || item.type === 'empty') {
            continue;
          }
          if (item.type === 'char' && !item.flags.i) {
            out += item.ch;
            continue;
          }
          if (item.type === 'literal' && !item.flags.i) {
            out += item.text;
            continue;
          }
          if (item.type === 'quant' && item.min >= 1) {
            var inner = literalPrefix(item.child);
            if (inner) out += inner;
          }
          break;
        }
        return out || null;
      }
      case 'quant':
        return node.min >= 1 ? literalPrefix(node.child) : null;
      default:
        return null;
    }
  }

  // first-set：可能作為配對首字元的描述集合（字元或類別標籤）
  function firstSet(node, out) {
    out = out || [];
    switch (node.type) {
      case 'char':
        pushUnique(out, node.ch);
        if (node.flags.i) {
          pushUnique(out, node.ch.toLowerCase());
          pushUnique(out, node.ch.toUpperCase());
        }
        break;
      case 'literal':
        if (node.text) pushUnique(out, node.text.charAt(0));
        break;
      case 'dot':
        pushUnique(out, '<任意字元>');
        break;
      case 'builtin':
        pushUnique(out, '<' + BUILTIN_LABELS[node.kind] + '>');
        break;
      case 'unicode':
        pushUnique(out, '<Unicode ' + node.name + '>');
        break;
      case 'class':
        pushUnique(out, '<字元類別 ' + describeClassShort(node) + '>');
        break;
      case 'group':
        firstSet(node.child, out);
        break;
      case 'alt':
        node.branches.forEach(function (b) { firstSet(b, out); });
        break;
      case 'seq':
        for (var i = 0; i < node.items.length; i++) {
          firstSet(node.items[i], out);
          if (!isNullable(node.items[i])) break;
        }
        break;
      case 'quant':
        firstSet(node.child, out);
        break;
      case 'conditional':
        firstSet(node.yes, out);
        firstSet(node.no, out);
        break;
      case 'backref':
        pushUnique(out, '<反向參照>');
        break;
      default:
        break;
    }
    return out;
  }

  function pushUnique(arr, value) {
    if (arr.indexOf(value) === -1) arr.push(value);
  }

  // ------------------------------------------------------------------
  // AST 最佳化：合併連續字元、攤平序列、去除冗餘量詞與重複分支
  // 只做不改變配對語意（含捕捉）的轉換
  // ------------------------------------------------------------------

  function optimizeNode(node) {
    switch (node.type) {
      case 'alt': {
        var branches = node.branches.map(optimizeNode);
        // 去除無捕捉的完全重複分支
        var seen = {};
        var deduped = [];
        branches.forEach(function (branch) {
          if (!containsCapture(branch)) {
            var key = serializeNode(branch);
            if (seen[key]) return;
            seen[key] = true;
          }
          deduped.push(branch);
        });
        if (deduped.length === 1) return deduped[0];
        return { type: 'alt', branches: deduped, pos: node.pos };
      }
      case 'seq': {
        var flat = [];
        node.items.forEach(function (item) {
          var opt = optimizeNode(item);
          if (opt.type === 'seq') {
            opt.items.forEach(function (sub) { flat.push(sub); });
          } else if (opt.type !== 'empty') {
            flat.push(opt);
          }
        });
        // 合併相鄰同旗標字元為 literal
        var merged = [];
        flat.forEach(function (item) {
          var prev = merged[merged.length - 1];
          var mergeable = prev &&
            (prev.type === 'char' || prev.type === 'literal') &&
            (item.type === 'char' || item.type === 'literal') &&
            prev.flags.i === item.flags.i &&
            prev.flags.u === item.flags.u;
          if (mergeable) {
            var prevText = prev.type === 'char' ? prev.ch : prev.text;
            var itemText = item.type === 'char' ? item.ch : item.text;
            merged[merged.length - 1] = {
              type: 'literal', text: prevText + itemText,
              flags: prev.flags, pos: prev.pos
            };
          } else {
            merged.push(item);
          }
        });
        if (merged.length === 0) return { type: 'empty', pos: node.pos };
        if (merged.length === 1) return merged[0];
        return { type: 'seq', items: merged, pos: node.pos };
      }
      case 'group': {
        var gChild = optimizeNode(node.child);
        if (node.index === null && !node.atomic && !node.branchReset &&
            !node.flagSet && !node.flagClear) {
          return gChild; // 純非捕捉群組可攤平
        }
        var gCopy = cloneAST(node);
        gCopy.child = gChild;
        return gCopy;
      }
      case 'quant': {
        var qChild = optimizeNode(node.child);
        if (node.min === 1 && node.max === 1) return qChild;
        if (node.max === 0) return { type: 'empty', pos: node.pos };
        if (qChild.type === 'empty') return { type: 'empty', pos: node.pos };
        var qCopy = cloneAST(node);
        qCopy.child = qChild;
        return qCopy;
      }
      case 'lookahead': case 'lookbehind': {
        var lCopy = cloneAST(node);
        lCopy.child = optimizeNode(node.child);
        return lCopy;
      }
      case 'conditional': {
        var cCopy = cloneAST(node);
        cCopy.yes = optimizeNode(node.yes);
        cCopy.no = optimizeNode(node.no);
        if (node.cond.kind === 'look') {
          cCopy.cond = { kind: 'look', node: optimizeNode(node.cond.node) };
        }
        return cCopy;
      }
      case 'class': {
        // 單一字元的非否定類別簡化為字元節點
        if (!node.negated && node.items.length === 1 &&
            node.items[0].kind === 'char') {
          return {
            type: 'char', ch: node.items[0].ch,
            flags: node.flags, pos: node.pos
          };
        }
        if (!node.negated && node.items.length === 1 &&
            node.items[0].kind === 'builtin') {
          return {
            type: 'builtin', kind: node.items[0].builtin,
            flags: node.flags, pos: node.pos
          };
        }
        return cloneAST(node);
      }
      default:
        return cloneAST(node);
    }
  }

  // ------------------------------------------------------------------
  // AST 序列化回 pattern 字串
  // ------------------------------------------------------------------

  var ESCAPE_IN_PATTERN = '\\^$.|?*+()[]{}';
  var ESCAPE_IN_CLASS = '\\]^-';

  function escapeCharForPattern(ch, inClass) {
    switch (ch) {
      case '\n': return '\\n';
      case '\r': return '\\r';
      case '\t': return '\\t';
      case '\f': return '\\f';
      case '\v': return '\\v';
      case '\0': return '\\0';
      case '\b': return inClass ? '\\b' : '\\x08';
      default: break;
    }
    var table = inClass ? ESCAPE_IN_CLASS : ESCAPE_IN_PATTERN;
    if (table.indexOf(ch) !== -1) return '\\' + ch;
    var code = ch.codePointAt(0);
    if (code < 0x20 || code === 0x7f) {
      var hex = code.toString(16);
      while (hex.length < 2) hex = '0' + hex;
      return '\\x' + hex;
    }
    return ch;
  }

  function serializeClassItem(item) {
    switch (item.kind) {
      case 'char': return escapeCharForPattern(item.ch, true);
      case 'range':
        return escapeCharForPattern(item.from, true) + '-' +
          escapeCharForPattern(item.to, true);
      case 'builtin': return '\\' + item.builtin;
      case 'posix':
        return '[:' + (item.negated ? '^' : '') + item.name + ':]';
      case 'unicode':
        return '\\' + (item.negated ? 'P' : 'p') + '{' + item.name + '}';
      default: return '';
    }
  }

  function quantifierSuffix(node) {
    var base;
    if (node.min === 0 && node.max === Infinity) base = '*';
    else if (node.min === 1 && node.max === Infinity) base = '+';
    else if (node.min === 0 && node.max === 1) base = '?';
    else if (node.max === Infinity) base = '{' + node.min + ',}';
    else if (node.min === node.max) base = '{' + node.min + '}';
    else base = '{' + node.min + ',' + node.max + '}';
    if (node.possessive) return base + '+';
    if (!node.greedy) return base + '?';
    return base;
  }

  function serializeNode(node) {
    switch (node.type) {
      case 'empty': return '(?:)';
      case 'char': return escapeCharForPattern(node.ch, false);
      case 'literal': {
        var out = '';
        for (var i = 0; i < node.text.length; i++) {
          out += escapeCharForPattern(node.text.charAt(i), false);
        }
        return out;
      }
      case 'dot': return '.';
      case 'builtin': return '\\' + node.kind;
      case 'unicode':
        return '\\' + (node.negated ? 'P' : 'p') + '{' + node.name + '}';
      case 'class': {
        var items = node.items.map(serializeClassItem).join('');
        return '[' + (node.negated ? '^' : '') + items + ']';
      }
      case 'anchor':
        return (node.kind === '^' || node.kind === '$')
          ? node.kind : '\\' + node.kind;
      case 'seq':
        return node.items.map(serializeNode).join('');
      case 'alt':
        return node.branches.map(serializeNode).join('|');
      case 'group': {
        var inner = serializeNode(node.child);
        if (node.atomic) return '(?>' + inner + ')';
        if (node.branchReset) return '(?|' + inner + ')';
        if (node.name) return '(?<' + node.name + '>' + inner + ')';
        if (node.index !== null) return '(' + inner + ')';
        if (node.flagSet || node.flagClear) {
          return '(?' + (node.flagSet || '') +
            (node.flagClear ? '-' + node.flagClear : '') + ':' + inner + ')';
        }
        return '(?:' + inner + ')';
      }
      case 'lookahead':
        return '(?' + (node.negated ? '!' : '=') + serializeNode(node.child) + ')';
      case 'lookbehind':
        return '(?<' + (node.negated ? '!' : '=') + serializeNode(node.child) + ')';
      case 'quant': {
        var child = node.child;
        var atomTypes = ['char', 'dot', 'builtin', 'class', 'unicode',
          'group', 'lookahead', 'lookbehind', 'backref', 'anchor'];
        var childStr = serializeNode(child);
        if (atomTypes.indexOf(child.type) === -1 ||
            (child.type === 'literal' && child.text.length !== 1)) {
          childStr = '(?:' + childStr + ')';
        }
        return childStr + quantifierSuffix(node);
      }
      case 'backref':
        return node.name ? '\\k<' + node.name + '>' : '\\' + node.index;
      case 'conditional': {
        var condStr;
        if (node.cond.kind === 'index') condStr = '(' + node.cond.index + ')';
        else if (node.cond.kind === 'name') condStr = '(<' + node.cond.name + '>)';
        else condStr = serializeNode(node.cond.node);
        var noStr = node.no && node.no.items && node.no.items.length
          ? '|' + serializeNode(node.no) : '';
        return '(?' + condStr + serializeNode(node.yes) + noStr + ')';
      }
      default:
        return '';
    }
  }

  function printAST(node) {
    var lines = [];
    walkAST(node, function (n, depth) {
      var indent = '';
      for (var i = 0; i < depth; i++) indent += '  ';
      lines.push(indent + describeNode(n));
    });
    return lines;
  }

  // ------------------------------------------------------------------
  // 人類可讀說明（zh-TW）：describeNode / explain
  // ------------------------------------------------------------------

  function visibleChar(ch) {
    switch (ch) {
      case '\n': return '\\n（換行）';
      case '\r': return '\\r（歸位）';
      case '\t': return '\\t（定位）';
      case '\f': return '\\f（換頁）';
      case '\v': return '\\v（垂直定位）';
      case '\0': return '\\0（NUL）';
      case ' ': return '空格';
      default: return '「' + ch + '」';
    }
  }

  function describeClassItem(item) {
    switch (item.kind) {
      case 'char': return visibleChar(item.ch);
      case 'range': return '「' + item.from + '」到「' + item.to + '」';
      case 'builtin': return BUILTIN_LABELS[item.builtin];
      case 'posix':
        return (item.negated ? '非' : '') + POSIX_CLASSES[item.name].label +
          '（[:' + (item.negated ? '^' : '') + item.name + ':]）';
      case 'unicode':
        return (item.negated ? '非 ' : '') + 'Unicode 屬性 ' + item.name;
      default: return item.kind;
    }
  }

  function describeClassShort(node) {
    var parts = node.items.map(describeClassItem);
    return (node.negated ? '非（' : '（') + parts.join('、') + '）';
  }

  function describeQuantifier(node) {
    var times;
    if (node.min === 0 && node.max === Infinity) times = '重複 0 次以上';
    else if (node.min === 1 && node.max === Infinity) times = '重複 1 次以上';
    else if (node.min === 0 && node.max === 1) times = '可有可無（0 或 1 次）';
    else if (node.max === Infinity) times = '至少重複 ' + node.min + ' 次';
    else if (node.min === node.max) times = '恰好重複 ' + node.min + ' 次';
    else times = '重複 ' + node.min + ' 到 ' + node.max + ' 次';
    if (node.possessive) return times + '，獨佔式（不回溯）';
    return times + (node.greedy ? '，貪婪（盡量多吃）' : '，懶惰（盡量少吃）');
  }

  var ANCHOR_LABELS = {
    '^': '行首／字串開頭錨點 ^',
    '$': '行尾／字串結尾錨點 $',
    A: '字串絕對開頭 \\A',
    z: '字串絕對結尾 \\z',
    Z: '字串結尾（或結尾換行之前）\\Z',
    G: '搜尋起點 \\G',
    K: '重置配對起點 \\K',
    b: '單字邊界 \\b',
    B: '非單字邊界 \\B'
  };

  function describeNode(node) {
    switch (node.type) {
      case 'empty': return '空（配對空字串）';
      case 'char':
        return '字元 ' + visibleChar(node.ch) +
          (node.flags.i ? '（不分大小寫）' : '');
      case 'literal':
        return '字面字串「' + node.text + '」' +
          (node.flags.i ? '（不分大小寫）' : '');
      case 'dot':
        return node.flags.s
          ? '任意字元（含換行）.'
          : '任意字元（不含換行）.';
      case 'builtin':
        return BUILTIN_LABELS[node.kind] + '（\\' + node.kind + '）';
      case 'unicode':
        return (node.negated ? '非 ' : '') + 'Unicode 屬性 ' + node.name +
          '（\\' + (node.negated ? 'P' : 'p') + '{' + node.name + '}）';
      case 'class':
        return '字元類別：' + describeClassShort(node) +
          (node.flags.i ? '（不分大小寫）' : '');
      case 'anchor':
        return ANCHOR_LABELS[node.kind] || ('錨點 ' + node.kind);
      case 'seq':
        return '依序配對以下 ' + node.items.length + ' 個元素';
      case 'alt':
        return node.branches.length > 1
          ? '擇一配對（共 ' + node.branches.length + ' 個分支，由左至右嘗試）'
          : '分支';
      case 'group':
        if (node.atomic) return '原子群組（?>...)，配對後不回溯';
        if (node.branchReset) return '分支重置群組 (?|...)，各分支群組編號重算';
        if (node.name) {
          return '命名捕捉群組 ' + node.index + '「' + node.name + '」';
        }
        if (node.index !== null) return '捕捉群組 ' + node.index;
        if (node.flagSet || node.flagClear) {
          return '非捕捉群組（旗標 ' +
            (node.flagSet ? '開啟 ' + node.flagSet : '') +
            (node.flagClear ? ' 關閉 ' + node.flagClear : '') + '）';
        }
        return '非捕捉群組 (?:...)';
      case 'lookahead':
        return node.negated
          ? '否定前瞻 (?!...)：後面不可配對以下內容（不消耗字元）'
          : '肯定前瞻 (?=...)：後面必須配對以下內容（不消耗字元）';
      case 'lookbehind':
        return node.negated
          ? '否定後顧 (?<!...)：前面不可配對以下內容（不消耗字元）'
          : '肯定後顧 (?<=...)：前面必須配對以下內容（不消耗字元）';
      case 'quant':
        return describeQuantifier(node) + '：';
      case 'backref':
        return node.name
          ? '反向參照 \\k<' + node.name + '>（重複命名群組「' + node.name + '」的文字）'
          : '反向參照 \\' + node.index + '（重複群組 ' + node.index + ' 的文字）';
      case 'conditional':
        if (node.cond.kind === 'index') {
          return '條件群組：群組 ' + node.cond.index + ' 有捕捉時走「是」分支，否則走「否」分支';
        }
        if (node.cond.kind === 'name') {
          return '條件群組：命名群組「' + node.cond.name + '」有捕捉時走「是」分支，否則走「否」分支';
        }
        return '條件群組：前瞻條件成立時走「是」分支，否則走「否」分支';
      default:
        return node.type;
    }
  }

  function explainCompiled(compiled) {
    var lines = [];
    lines.push('Pattern：/' + compiled.source + '/' + compiled.flags);
    var flagLines = describeFlags(compiled.flagsObj);
    if (flagLines.length) {
      lines.push('旗標：');
      flagLines.forEach(function (line) { lines.push('  ' + line); });
    } else {
      lines.push('旗標：（無）');
    }
    lines.push('捕捉群組：' + compiled.groupCount + ' 個' +
      (compiled.groupNameList.length
        ? '（命名：' + compiled.groupNameList.join('、') + '）' : ''));
    var bounds = lengthBounds(compiled.ast);
    lines.push('配對長度：最短 ' + bounds.min + '，最長 ' +
      (bounds.max === Infinity ? '無上限' : bounds.max));
    lines.push('結構拆解：');
    var astLines = [];
    walkAST(compiled.ast, function (node, depth) {
      // 單分支 alt 與其唯一 seq 視為透明層，減少噪音
      if (node.type === 'alt' && node.branches.length === 1) return true;
      var indent = '  ';
      for (var i = 0; i < depth; i++) indent += '  ';
      astLines.push(indent + describeNode(node));
      return true;
    });
    lines = lines.concat(astLines);
    var analysis = analyzeCompiled(compiled);
    if (analysis.warnings.length) {
      lines.push('注意事項：');
      analysis.warnings.forEach(function (w) { lines.push('  ⚠ ' + w); });
    }
    return lines;
  }

  function explain(pattern, flags) {
    return explainCompiled(compile(pattern, flags));
  }

  function explainText(pattern, flags) {
    return explain(pattern, flags).join('\n');
  }

  // ------------------------------------------------------------------
  // 靜態分析：複雜度、災難性回溯風險、特性清單
  // ------------------------------------------------------------------

  function analyzeCompiled(compiled) {
    var ast = compiled.ast;
    var stats = {
      nodes: 0, groups: compiled.groupCount, quantifiers: 0,
      alternations: 0, classes: 0, backrefs: 0, lookarounds: 0,
      anchors: 0, maxDepth: 0
    };
    var warnings = [];
    walkAST(ast, function (node, depth) {
      stats.nodes++;
      if (depth > stats.maxDepth) stats.maxDepth = depth;
      switch (node.type) {
        case 'quant': stats.quantifiers++; break;
        case 'alt':
          if (node.branches.length > 1) stats.alternations++;
          break;
        case 'class': stats.classes++; break;
        case 'backref': stats.backrefs++; break;
        case 'lookahead': case 'lookbehind': stats.lookarounds++; break;
        case 'anchor': stats.anchors++; break;
        default: break;
      }
    });

    // 巢狀量詞偵測：量詞套在含無上限量詞的群組上是災難性回溯主因
    var nestedRisk = [];
    walkAST(ast, function (node) {
      if (node.type !== 'quant' || node.max !== Infinity) return;
      var innerUnbounded = 0;
      walkAST(node.child, function (inner) {
        if (inner !== node && inner.type === 'quant' &&
            inner.max === Infinity) {
          innerUnbounded++;
        }
      });
      if (innerUnbounded > 0) {
        nestedRisk.push(serializeNode(node));
      }
    });
    if (nestedRisk.length) {
      warnings.push('偵測到巢狀無上限量詞（如 ' + nestedRisk[0] +
        '），長輸入配對失敗時可能災難性回溯；本引擎以步數上限中止。');
    }

    // 交替分支首字元重疊 + 外層量詞也是常見風險
    walkAST(ast, function (node) {
      if (node.type !== 'quant' || node.max !== Infinity) return;
      var alts = findNodes(node.child, 'alt').filter(function (a) {
        return a.branches.length > 1;
      });
      alts.forEach(function (alt) {
        var seen = {};
        var overlap = false;
        alt.branches.forEach(function (branch) {
          firstSet(branch).forEach(function (f) {
            if (seen[f]) overlap = true;
            seen[f] = true;
          });
        });
        if (overlap) {
          warnings.push('量詞內的交替分支首字元重疊（' +
            serializeNode(alt) + '），可能造成指數級回溯。');
        }
      });
    });

    if (stats.backrefs > 0) {
      warnings.push('含反向參照，屬於非正規語言，NFA 匯出僅為近似。');
    }
    if (isNullable(ast)) {
      warnings.push('此 pattern 可配對空字串，全域配對時需注意空配對推進。');
    }
    var bounds = lengthBounds(ast);
    var features = [];
    if (stats.groups) features.push('捕捉群組');
    if (compiled.groupNameList.length) features.push('命名群組');
    if (stats.backrefs) features.push('反向參照');
    if (stats.lookarounds) features.push('前瞻／後顧');
    if (stats.classes) features.push('字元類別');
    if (findNodes(ast, 'conditional').length) features.push('條件群組');
    if (findNodes(ast, 'unicode').length) features.push('Unicode 屬性');

    var complexity = '低';
    if (nestedRisk.length || stats.nodes > 80) complexity = '高';
    else if (stats.quantifiers > 3 || stats.alternations > 2) complexity = '中';

    return {
      source: compiled.source,
      flags: compiled.flags,
      stats: stats,
      features: features,
      nullable: isNullable(ast),
      minLength: bounds.min,
      maxLength: bounds.max,
      literalPrefix: compiled._prefix,
      firstSet: firstSet(ast),
      nestedQuantifierRisk: nestedRisk,
      complexity: complexity,
      warnings: warnings
    };
  }

  function analyze(pattern, flags) {
    return analyzeCompiled(compile(pattern, flags));
  }

  // ------------------------------------------------------------------
  // highlight：把配對結果切成片段，供 UI 上色
  // matches 可為 exec 結果陣列、{index, match}、{start, end} 或 [start, end]
  // ------------------------------------------------------------------

  function normalizeMatchSpan(m) {
    if (Array.isArray(m) && typeof m[0] === 'number') {
      return { start: m[0], end: m[1] };
    }
    if (typeof m.start === 'number') return { start: m.start, end: m.end };
    if (typeof m.index === 'number') {
      var len = m.match !== undefined
        ? String(m.match).length
        : (m.end !== undefined ? m.end - m.index : 0);
      return { start: m.index, end: m.index + len, source: m };
    }
    return null;
  }

  function highlightSegments(str, matches) {
    str = String(str);
    var spans = [];
    (matches || []).forEach(function (m, idx) {
      var span = normalizeMatchSpan(m);
      if (!span) return;
      span.start = Math.max(0, Math.min(span.start, str.length));
      span.end = Math.max(span.start, Math.min(span.end, str.length));
      span.matchIndex = idx;
      span.source = m;
      spans.push(span);
    });
    spans.sort(function (a, b) {
      return a.start - b.start || a.end - b.end;
    });
    // 合併重疊的非空區間（保留先出現的 matchIndex）
    var merged = [];
    spans.forEach(function (span) {
      var last = merged[merged.length - 1];
      if (last && span.start < last.end && span.end > span.start) {
        if (span.end > last.end) last.end = span.end;
        return;
      }
      merged.push({
        start: span.start, end: span.end,
        matchIndex: span.matchIndex, source: span.source
      });
    });
    var segments = [];
    var cursor = 0;
    merged.forEach(function (span) {
      if (span.start > cursor) {
        segments.push({
          text: str.slice(cursor, span.start), matched: false,
          start: cursor, end: span.start
        });
      }
      segments.push({
        text: str.slice(span.start, span.end), matched: true,
        start: span.start, end: span.end,
        matchIndex: span.matchIndex,
        empty: span.end === span.start,
        source: span.source
      });
      cursor = Math.max(cursor, span.end);
    });
    if (cursor < str.length) {
      segments.push({
        text: str.slice(cursor), matched: false,
        start: cursor, end: str.length
      });
    }
    if (segments.length === 0) {
      segments.push({ text: '', matched: false, start: 0, end: 0 });
    }
    return segments;
  }

  function escapeHTML(text) {
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (ch === '&') out += '&amp;';
      else if (ch === '<') out += '&lt;';
      else if (ch === '>') out += '&gt;';
      else if (ch === '"') out += '&quot;';
      else if (ch === "'") out += '&#39;';
      else out += ch;
    }
    return out;
  }

  function highlightHTML(str, matches, className) {
    var cls = className || 'kos-regex-match';
    return highlightSegments(str, matches).map(function (seg) {
      if (!seg.matched) return escapeHTML(seg.text);
      if (seg.empty) {
        return '<mark class="' + escapeHTML(cls) +
          ' kos-regex-empty"></mark>';
      }
      return '<mark class="' + escapeHTML(cls) + '">' +
        escapeHTML(seg.text) + '</mark>';
    }).join('');
  }

  // ------------------------------------------------------------------
  // Thompson NFA 建構、模擬與 DOT 匯出
  // 反向參照／前瞻後顧／錨點無法以純 NFA 表達，標記為 assert 並警示
  // ------------------------------------------------------------------

  function buildNFA(compiledOrPattern, flags) {
    var compiled = compiledOrPattern instanceof CompiledRegex
      ? compiledOrPattern : compile(compiledOrPattern, flags);
    var states = [];
    var warnings = [];
    var supported = true;

    function newState() {
      var state = { id: states.length, transitions: [] };
      states.push(state);
      return state;
    }

    function addTrans(from, to, kind, label, node) {
      from.transitions.push({
        from: from.id, to: to.id, kind: kind, label: label,
        node: node || null
      });
    }

    function epsilonFrag(label) {
      var s = newState();
      var e = newState();
      addTrans(s, e, 'epsilon', label || 'ε');
      return { start: s, end: e };
    }

    function build(node) {
      switch (node.type) {
        case 'empty':
          return epsilonFrag('ε');
        case 'char': case 'dot': case 'builtin': case 'class': case 'unicode': {
          var cs = newState();
          var ce = newState();
          addTrans(cs, ce, 'char', serializeNode(node), node);
          return { start: cs, end: ce };
        }
        case 'literal': {
          if (!node.text) return epsilonFrag('ε');
          var frag = null;
          for (var li = 0; li < node.text.length; li++) {
            var charNode = {
              type: 'char', ch: node.text.charAt(li), flags: node.flags
            };
            var piece = build(charNode);
            if (!frag) {
              frag = piece;
            } else {
              addTrans(frag.end, piece.start, 'epsilon', 'ε');
              frag = { start: frag.start, end: piece.end };
            }
          }
          return frag;
        }
        case 'seq': {
          if (node.items.length === 0) return epsilonFrag('ε');
          var seqFrag = build(node.items[0]);
          for (var si = 1; si < node.items.length; si++) {
            var nextPiece = build(node.items[si]);
            addTrans(seqFrag.end, nextPiece.start, 'epsilon', 'ε');
            seqFrag = { start: seqFrag.start, end: nextPiece.end };
          }
          return seqFrag;
        }
        case 'alt': {
          var altS = newState();
          var altE = newState();
          node.branches.forEach(function (branch) {
            var bf = build(branch);
            addTrans(altS, bf.start, 'epsilon', 'ε');
            addTrans(bf.end, altE, 'epsilon', 'ε');
          });
          return { start: altS, end: altE };
        }
        case 'group': {
          if (node.atomic) {
            supported = false;
            warnings.push('原子群組在 NFA 中以一般群組近似');
          }
          return build(node.child);
        }
        case 'quant': {
          var qS = newState();
          var qCur = qS;
          var copies = 0;
          var minCopies = Math.min(node.min, 100);
          if (node.min > 100) {
            supported = false;
            warnings.push('量詞下限 ' + node.min + ' 超過 NFA 展開上限 100，已截斷');
          }
          var ci;
          for (ci = 0; ci < minCopies; ci++) {
            var minPiece = build(node.child);
            addTrans(qCur, minPiece.start, 'epsilon', 'ε');
            qCur = minPiece.end;
            copies++;
          }
          var qE = newState();
          if (node.max === Infinity) {
            // 星號迴圈：可跳過、可重複
            var starPiece = build(node.child);
            addTrans(qCur, qE, 'epsilon', 'ε');
            addTrans(qCur, starPiece.start, 'epsilon', 'ε');
            addTrans(starPiece.end, starPiece.start, 'epsilon', 'ε');
            addTrans(starPiece.end, qE, 'epsilon', 'ε');
          } else {
            var optional = Math.min(node.max - node.min, 100 - copies);
            if (node.max - node.min > optional) {
              supported = false;
              warnings.push('量詞上限展開超過 100 份，已截斷');
            }
            addTrans(qCur, qE, 'epsilon', 'ε');
            for (ci = 0; ci < optional; ci++) {
              var optPiece = build(node.child);
              addTrans(qCur, optPiece.start, 'epsilon', 'ε');
              qCur = optPiece.end;
              addTrans(qCur, qE, 'epsilon', 'ε');
            }
          }
          return { start: qS, end: qE };
        }
        case 'anchor': {
          supported = false;
          warnings.push('錨點 ' + serializeNode(node) + ' 在 NFA 模擬中視為 ε');
          return epsilonFrag('assert:' + serializeNode(node));
        }
        case 'backref': {
          supported = false;
          warnings.push('反向參照 ' + serializeNode(node) +
            ' 無法以 NFA 表達，視為 ε（近似）');
          return epsilonFrag('assert:' + serializeNode(node));
        }
        case 'lookahead': case 'lookbehind': {
          supported = false;
          warnings.push((node.type === 'lookahead' ? '前瞻' : '後顧') +
            '無法以 NFA 表達，視為 ε（近似）');
          return epsilonFrag('assert:' + serializeNode(node));
        }
        case 'conditional': {
          supported = false;
          warnings.push('條件群組在 NFA 中以兩分支交替近似');
          var condS = newState();
          var condE = newState();
          [node.yes, node.no].forEach(function (branch) {
            var cf = build(branch);
            addTrans(condS, cf.start, 'epsilon', 'ε');
            addTrans(cf.end, condE, 'epsilon', 'ε');
          });
          return { start: condS, end: condE };
        }
        default:
          return epsilonFrag('ε');
      }
    }

    var root = build(compiled.ast);
    var transitionCount = 0;
    states.forEach(function (state) {
      transitionCount += state.transitions.length;
    });
    return {
      states: states,
      start: root.start.id,
      accept: root.end.id,
      stateCount: states.length,
      transitionCount: transitionCount,
      supported: supported,
      warnings: warnings,
      source: compiled.source,
      flags: compiled.flags
    };
  }

  function epsilonClosure(nfa, stateIds) {
    var seen = {};
    var stack = stateIds.slice();
    var result = [];
    while (stack.length) {
      var id = stack.pop();
      if (seen[id]) continue;
      seen[id] = true;
      result.push(id);
      var transitions = nfa.states[id].transitions;
      for (var i = 0; i < transitions.length; i++) {
        if (transitions[i].kind === 'epsilon') stack.push(transitions[i].to);
      }
    }
    return result;
  }

  // NFA 模擬（子集建構的逐步版本）：預設搜尋模式，fullMatch 時需整串配對
  function simulateNFA(nfaOrCompiled, str, opts) {
    var nfa = nfaOrCompiled && nfaOrCompiled.states
      ? nfaOrCompiled : buildNFA(nfaOrCompiled);
    str = String(str);
    var fullMatch = !!(opts && opts.fullMatch);
    var current = epsilonClosure(nfa, [nfa.start]);
    var pos = 0;
    for (;;) {
      if (!fullMatch && current.indexOf(nfa.accept) !== -1) return true;
      if (pos >= str.length) break;
      var rc = readChar(str, pos, true);
      var next = [];
      current.forEach(function (id) {
        nfa.states[id].transitions.forEach(function (trans) {
          if (trans.kind === 'char' && trans.node &&
              nodeCharTest(trans.node, rc.text)) {
            next.push(trans.to);
          }
        });
      });
      if (!fullMatch) next.push(nfa.start);
      current = epsilonClosure(nfa, next);
      pos += rc.len;
      if (current.length === 0) return false;
    }
    return current.indexOf(nfa.accept) !== -1;
  }

  function escapeDOTLabel(label) {
    var out = '';
    for (var i = 0; i < label.length; i++) {
      var ch = label.charAt(i);
      if (ch === '"') out += '\\"';
      else if (ch === '\\') out += '\\\\';
      else if (ch === '\n') out += '\\n';
      else if (ch === '\r') out += '\\r';
      else if (ch === '\t') out += '\\t';
      else out += ch;
    }
    return out;
  }

  function nfaToDOT(nfaOrCompiled, flags) {
    var nfa = nfaOrCompiled && nfaOrCompiled.states
      ? nfaOrCompiled : buildNFA(nfaOrCompiled, flags);
    var lines = [];
    lines.push('digraph NFA {');
    lines.push('  rankdir=LR;');
    lines.push('  label="/' + escapeDOTLabel(nfa.source) + '/' + nfa.flags + '";');
    lines.push('  node [shape=circle];');
    lines.push('  __start [shape=point, label=""];');
    lines.push('  __start -> q' + nfa.start + ';');
    lines.push('  q' + nfa.accept + ' [shape=doublecircle];');
    nfa.states.forEach(function (state) {
      state.transitions.forEach(function (trans) {
        lines.push('  q' + trans.from + ' -> q' + trans.to +
          ' [label="' + escapeDOTLabel(trans.label) + '"];');
      });
    });
    lines.push('}');
    return lines.join('\n');
  }

  function describeNFA(nfaOrCompiled, flags) {
    var nfa = nfaOrCompiled && nfaOrCompiled.states
      ? nfaOrCompiled : buildNFA(nfaOrCompiled, flags);
    var lines = [];
    lines.push('NFA：' + nfa.stateCount + ' 個狀態、' +
      nfa.transitionCount + ' 條轉移');
    lines.push('起始狀態 q' + nfa.start + '，接受狀態 q' + nfa.accept);
    lines.push(nfa.supported
      ? '此 pattern 可完全以 NFA 表達'
      : '此 pattern 含 NFA 無法表達的構造，以下為近似');
    nfa.warnings.forEach(function (w) { lines.push('  ⚠ ' + w); });
    nfa.states.forEach(function (state) {
      state.transitions.forEach(function (trans) {
        lines.push('  q' + trans.from + ' --' + trans.label +
          '--> q' + trans.to);
      });
    });
    return lines;
  }

  // ------------------------------------------------------------------
  // 效能量測：比較不同 pattern 在同一輸入上的配對成本
  // ------------------------------------------------------------------

  function nowMs() {
    if (globalThis.performance && globalThis.performance.now) {
      return globalThis.performance.now();
    }
    return Date.now();
  }

  function benchmarkCompiled(compiled, input, opts) {
    opts = opts || {};
    var iterations = opts.iterations || 1000;
    var warmup = opts.warmup !== undefined
      ? opts.warmup : Math.min(50, iterations);
    var mode = opts.mode || 'exec';
    input = String(input);
    var i;
    var matched = 0;
    var timeout = false;
    var totalSteps = 0;

    function runOnce() {
      compiled.reset();
      if (mode === 'test') return compiled.test(input) ? 1 : 0;
      if (mode === 'matchAll') return compiled.matchAll(input).length;
      return compiled.exec(input) ? 1 : 0;
    }

    try {
      for (i = 0; i < warmup; i++) runOnce();
    } catch (err) {
      if (err && err.timeout) timeout = true;
      else throw err;
    }
    var start = nowMs();
    if (!timeout) {
      try {
        for (i = 0; i < iterations; i++) {
          matched += runOnce();
          totalSteps += compiled.lastSteps;
        }
      } catch (err2) {
        if (err2 && err2.timeout) timeout = true;
        else throw err2;
      }
    }
    var elapsed = nowMs() - start;
    return {
      pattern: compiled.source,
      flags: compiled.flags,
      inputLength: input.length,
      iterations: iterations,
      mode: mode,
      totalMs: elapsed,
      perMatchMs: iterations ? elapsed / iterations : 0,
      opsPerSec: elapsed > 0 ? Math.round(iterations / (elapsed / 1000)) : Infinity,
      matchesPerRun: iterations ? matched / iterations : 0,
      avgSteps: iterations ? totalSteps / iterations : 0,
      timeout: timeout
    };
  }

  function benchmarkPattern(pattern, flags, input, opts) {
    if (typeof flags !== 'string') {
      opts = input;
      input = flags;
      flags = '';
    }
    var compileStart = nowMs();
    var compiled = compile(pattern, flags, opts);
    var compileMs = nowMs() - compileStart;
    var result = benchmarkCompiled(compiled, input, opts);
    result.compileMs = compileMs;
    return result;
  }

  // cases: [{name, pattern, flags, input, iterations}]
  function benchmark(cases, opts) {
    opts = opts || {};
    return cases.map(function (testCase) {
      var merged = {};
      Object.keys(opts).forEach(function (key) { merged[key] = opts[key]; });
      if (testCase.iterations) merged.iterations = testCase.iterations;
      if (testCase.mode) merged.mode = testCase.mode;
      var result = benchmarkPattern(
        testCase.pattern, testCase.flags || '', testCase.input, merged);
      result.name = testCase.name || testCase.pattern;
      return result;
    });
  }

  // 同一輸入比較多個 pattern，回傳由快到慢排序與相對速度
  function comparePatterns(patterns, input, opts) {
    var cases = patterns.map(function (entry, idx) {
      if (typeof entry === 'string') {
        return { name: 'pattern-' + (idx + 1), pattern: entry, input: input };
      }
      return {
        name: entry.name || ('pattern-' + (idx + 1)),
        pattern: entry.pattern, flags: entry.flags || '', input: input
      };
    });
    var results = benchmark(cases, opts);
    results.sort(function (a, b) { return a.perMatchMs - b.perMatchMs; });
    var fastest = results.length ? results[0].perMatchMs : 0;
    results.forEach(function (result, idx) {
      result.rank = idx + 1;
      result.relativeSpeed = fastest > 0
        ? Math.round((result.perMatchMs / fastest) * 100) / 100
        : 1;
    });
    return results;
  }

  // ------------------------------------------------------------------
  // 範例字串產生：由 AST 隨機產生可配對的字串（種子可重現）
  // ------------------------------------------------------------------

  function mulberry32(seed) {
    var state = (seed >>> 0) || 1;
    return function () {
      state = (state + 0x6d2b79f5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function pickRandom(rng, arr) {
    return arr[Math.floor(rng() * arr.length)];
  }

  var GENERATE_POOLS = {
    d: '0123456789',
    w: 'abcXYZ_09',
    s: ' \t',
    dot: 'abcxyzABCXYZ09 '
  };
  var CLASS_CANDIDATES =
    'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789' +
    ' _-.,:;!?@#%&*+/=<>[](){}' + '中文測試あアαЖ';

  function generateFromNode(node, rng, caps) {
    switch (node.type) {
      case 'empty': case 'anchor': case 'lookahead': case 'lookbehind':
        return '';
      case 'char': {
        if (node.flags.i && rng() < 0.5) {
          var flipped = node.ch === node.ch.toLowerCase()
            ? node.ch.toUpperCase() : node.ch.toLowerCase();
          if (flipped.length === node.ch.length) return flipped;
        }
        return node.ch;
      }
      case 'literal':
        return node.text;
      case 'dot':
        return pickRandom(rng, GENERATE_POOLS.dot.split(''));
      case 'builtin': {
        var pool = GENERATE_POOLS[node.kind];
        if (pool) return pickRandom(rng, pool.split(''));
        // 否定類別：從候選池挑符合者
        var options = CLASS_CANDIDATES.split('').filter(function (ch) {
          return builtinTest(node.kind, ch);
        });
        return options.length ? pickRandom(rng, options) : 'x';
      }
      case 'unicode': {
        var uOptions = CLASS_CANDIDATES.split('').filter(function (ch) {
          var hit = unicodePropTest(node.name, ch);
          return node.negated ? !hit : hit;
        });
        return uOptions.length ? pickRandom(rng, uOptions) : 'x';
      }
      case 'class': {
        var cOptions = CLASS_CANDIDATES.split('').filter(function (ch) {
          return classTest(node, ch);
        });
        return cOptions.length ? pickRandom(rng, cOptions) : 'x';
      }
      case 'seq':
        return node.items.map(function (item) {
          return generateFromNode(item, rng, caps);
        }).join('');
      case 'alt':
        return generateFromNode(pickRandom(rng, node.branches), rng, caps);
      case 'group': {
        var text = generateFromNode(node.child, rng, caps);
        if (node.index !== null) caps[node.index] = text;
        return text;
      }
      case 'quant': {
        var extraCap = node.max === Infinity
          ? 3 : Math.min(3, node.max - node.min);
        var count = node.min + (extraCap > 0
          ? Math.floor(rng() * (extraCap + 1)) : 0);
        count = Math.min(count, 1000);
        var out = '';
        for (var i = 0; i < count; i++) {
          out += generateFromNode(node.child, rng, caps);
        }
        return out;
      }
      case 'backref': {
        var idx = node.index;
        return (idx !== null && caps[idx]) || '';
      }
      case 'conditional': {
        var takeYes = node.cond.kind === 'index'
          ? caps[node.cond.index] !== undefined : false;
        return generateFromNode(takeYes ? node.yes : node.no, rng, caps);
      }
      default:
        return '';
    }
  }

  function isFullMatch(compiled, str) {
    var result = compiled._searchFrom(str, 0);
    return !!result && result.index === 0 && result.end === str.length;
  }

  function generateExamples(compiledOrPattern, count, seed, flags) {
    var compiled = compiledOrPattern instanceof CompiledRegex
      ? compiledOrPattern : compile(compiledOrPattern, flags || '');
    count = count || 5;
    var rng = mulberry32(seed === undefined ? 1 : seed);
    var examples = [];
    var seen = {};
    var attempts = 0;
    while (examples.length < count && attempts < count * 30 + 30) {
      attempts++;
      var caps = {};
      var text = generateFromNode(compiled.ast, rng, caps);
      if (seen[text]) continue;
      seen[text] = true;
      var ok = false;
      try {
        ok = isFullMatch(compiled, text);
      } catch (err) {
        if (!err || !err.timeout) throw err;
      }
      if (ok) examples.push(text);
    }
    return examples;
  }

  // ------------------------------------------------------------------
  // 小字母表等價檢查：枚舉短字串比較兩個 pattern 的整串配對結果
  // ------------------------------------------------------------------

  function equivalent(patternA, patternB, opts) {
    opts = opts || {};
    var alphabet = opts.alphabet || 'ab01 ';
    var maxLen = opts.maxLen === undefined ? 5 : opts.maxLen;
    var compiledA = compile(patternA, opts.flags || '');
    var compiledB = compile(patternB, opts.flags || '');
    var checked = 0;
    var level = [''];
    for (var len = 0; len <= maxLen; len++) {
      var nextLevel = [];
      for (var i = 0; i < level.length; i++) {
        var text = level[i];
        checked++;
        var a = isFullMatch(compiledA, text);
        var b = isFullMatch(compiledB, text);
        if (a !== b) {
          return {
            equivalent: false, counterexample: text,
            matchesA: a, matchesB: b, checked: checked,
            alphabet: alphabet, maxLen: maxLen
          };
        }
        if (len < maxLen) {
          for (var j = 0; j < alphabet.length; j++) {
            nextLevel.push(text + alphabet.charAt(j));
          }
        }
      }
      level = nextLevel;
    }
    return {
      equivalent: true, counterexample: null, checked: checked,
      alphabet: alphabet, maxLen: maxLen
    };
  }

  // ------------------------------------------------------------------
  // 實用工具：字面跳脫、glob 轉換、詞法分析器建立
  // ------------------------------------------------------------------

  function escapeLiteral(text) {
    var out = '';
    var specials = '\\^$.|?*+()[]{}-/';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (specials.indexOf(ch) !== -1) out += '\\' + ch;
      else if (ch === '\n') out += '\\n';
      else if (ch === '\r') out += '\\r';
      else if (ch === '\t') out += '\\t';
      else out += ch;
    }
    return out;
  }

  function globToPattern(glob) {
    var pos = 0;
    var len = glob.length;

    function parseSegment(stopChars) {
      var out = '';
      while (pos < len) {
        var ch = glob.charAt(pos);
        if (stopChars && stopChars.indexOf(ch) !== -1) break;
        if (ch === '*') {
          if (glob.charAt(pos + 1) === '*') {
            // ** 跨目錄
            if (glob.charAt(pos + 2) === '/') {
              out += '(?:.*/)?';
              pos += 3;
            } else {
              out += '.*';
              pos += 2;
            }
          } else {
            out += '[^/]*';
            pos++;
          }
        } else if (ch === '?') {
          out += '[^/]';
          pos++;
        } else if (ch === '[') {
          var close = pos + 1;
          if (glob.charAt(close) === '!' || glob.charAt(close) === '^') close++;
          if (glob.charAt(close) === ']') close++;
          while (close < len && glob.charAt(close) !== ']') close++;
          if (close >= len) {
            out += '\\[';
            pos++;
          } else {
            var inner = glob.slice(pos + 1, close);
            if (inner.charAt(0) === '!') inner = '^' + inner.slice(1);
            out += '[' + inner + ']';
            pos = close + 1;
          }
        } else if (ch === '{') {
          pos++;
          var alternatives = [];
          for (;;) {
            alternatives.push(parseSegment(',}'));
            if (glob.charAt(pos) === ',') { pos++; continue; }
            if (glob.charAt(pos) === '}') { pos++; break; }
            break;
          }
          out += '(?:' + alternatives.join('|') + ')';
        } else if (ch === '\\' && pos + 1 < len) {
          out += escapeLiteral(glob.charAt(pos + 1));
          pos += 2;
        } else {
          out += escapeLiteral(ch);
          pos++;
        }
      }
      return out;
    }

    return parseSegment('');
  }

  function globToRegex(glob, flags) {
    return compile('^' + globToPattern(glob) + '$', flags || '');
  }

  // 以多條 pattern 規則建立詞法分析器（lexer）
  function createLexer(rules, opts) {
    opts = opts || {};
    var compiledRules = rules.map(function (rule) {
      return {
        type: rule.type,
        skip: !!rule.skip,
        regex: rule.regex instanceof CompiledRegex
          ? rule.regex : compile(rule.pattern, rule.flags || '')
      };
    });
    return {
      rules: compiledRules,
      tokenize: function (input) {
        input = String(input);
        var tokens = [];
        var pos = 0;
        while (pos < input.length) {
          var best = null;
          for (var i = 0; i < compiledRules.length; i++) {
            var rule = compiledRules[i];
            var m = rule.regex.matchAt(input, pos);
            if (!m || m.end === pos) continue; // 空配對不接受，避免無限迴圈
            if (!opts.longest) {
              best = { rule: rule, match: m };
              break;
            }
            if (!best || m.end > best.match.end) {
              best = { rule: rule, match: m };
            }
          }
          if (!best) {
            tokens.push({
              type: 'error', value: input.charAt(pos),
              index: pos, end: pos + 1
            });
            pos++;
            continue;
          }
          if (!best.rule.skip) {
            tokens.push({
              type: best.rule.type,
              value: best.match.match,
              index: pos,
              end: best.match.end,
              groups: best.match.groups,
              named: best.match.named
            });
          }
          pos = best.match.end;
        }
        return tokens;
      }
    };
  }

  // ------------------------------------------------------------------
  // 常用 pattern 函式庫與驗證器（以本引擎執行，另加檢查碼等語意驗證）
  // ------------------------------------------------------------------

  var PATTERNS = {
    email: '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}$',
    url: '^(?<scheme>https?)://(?<host>[A-Za-z0-9.-]+\\.[A-Za-z]{2,})' +
      '(?::(?<port>\\d{1,5}))?(?<path>/[^\\s?#]*)?' +
      '(?:\\?(?<query>[^\\s#]*))?(?:#(?<fragment>\\S*))?$',
    ipv4: '^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$',
    uuid: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-' +
      '[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$',
    hexColor: '^#(?:(?<short>[0-9a-fA-F]{3,4})|(?<long>[0-9a-fA-F]{6}|[0-9a-fA-F]{8}))$',
    dateISO: '^(?<year>\\d{4})-(?<month>0[1-9]|1[0-2])-(?<day>0[1-9]|[12]\\d|3[01])$',
    time24: '^(?<hour>[01]\\d|2[0-3]):(?<minute>[0-5]\\d)(?::(?<second>[0-5]\\d))?$',
    semver: '^(?<major>0|[1-9]\\d*)\\.(?<minor>0|[1-9]\\d*)\\.' +
      '(?<patch>0|[1-9]\\d*)' +
      '(?:-(?<prerelease>[0-9A-Za-z.-]+))?(?:\\+(?<build>[0-9A-Za-z.-]+))?$',
    taiwanMobile: '^09\\d{2}-?\\d{3}-?\\d{3}$',
    taiwanId: '^[A-Z][12]\\d{8}$',
    macAddress: '^(?:[0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$',
    slug: '^[a-z0-9]+(?:-[a-z0-9]+)*$',
    integer: '^[+-]?\\d+$',
    decimal: '^[+-]?(?:\\d+\\.\\d+|\\d+|\\.\\d+)(?:[eE][+-]?\\d+)?$',
    creditCard: '^(?:\\d[ -]?){13,19}$',
    isbn: '^(?:97[89][- ]?)?\\d[- ]?\\d{2,5}[- ]?\\d{2,7}[- ]?[\\dXx]$',
    hex: '^[0-9a-fA-F]+$',
    base64: '^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$',
    whitespaceOnly: '^\\s*$',
    word: '^[A-Za-z]+$',
    cjk: '^[\\u4e00-\\u9fff]+$'
  };

  var patternCache = {};

  function compiledPattern(name) {
    if (!patternCache[name]) {
      patternCache[name] = compile(PATTERNS[name]);
    }
    return patternCache[name];
  }

  function isEmail(text) {
    return compiledPattern('email').test(String(text).trim());
  }

  function parseEmail(text) {
    var trimmed = String(text).trim();
    if (!isEmail(trimmed)) return null;
    var at = trimmed.lastIndexOf('@');
    return {
      local: trimmed.slice(0, at),
      domain: trimmed.slice(at + 1),
      tld: trimmed.slice(trimmed.lastIndexOf('.') + 1)
    };
  }

  function parseURL(text) {
    var m = compiledPattern('url').exec(String(text).trim());
    if (!m) return null;
    return {
      scheme: m.named.scheme,
      host: m.named.host,
      port: m.named.port ? parseInt(m.named.port, 10) : null,
      path: m.named.path || '/',
      query: m.named.query || '',
      fragment: m.named.fragment || ''
    };
  }

  function isURL(text) {
    return parseURL(text) !== null;
  }

  function isIPv4(text) {
    var m = compiledPattern('ipv4').exec(String(text).trim());
    if (!m) return false;
    for (var i = 0; i < 4; i++) {
      var octet = parseInt(m.groups[i], 10);
      if (octet > 255) return false;
      // 拒絕前導零寫法（如 010.0.0.1），避免八進位歧義
      if (m.groups[i].length > 1 && m.groups[i].charAt(0) === '0') return false;
    }
    return true;
  }

  function isIPv6(text) {
    var value = String(text).trim();
    if (!value) return false;
    var doubleColon = value.indexOf('::');
    var head = doubleColon === -1 ? value : value.slice(0, doubleColon);
    var tail = doubleColon === -1 ? null : value.slice(doubleColon + 2);
    if (tail !== null && tail.indexOf('::') !== -1) return false;
    function validGroups(part, allowEmpty) {
      if (part === '') return allowEmpty ? 0 : -1;
      var groups = part.split(':');
      for (var i = 0; i < groups.length; i++) {
        var g = groups[i];
        if (g.indexOf('.') !== -1) {
          // 結尾可為 IPv4 形式，佔兩個群組
          if (i !== groups.length - 1 || !isIPv4(g)) return -1;
          return groups.length + 1;
        }
        if (g.length < 1 || g.length > 4) return -1;
        for (var j = 0; j < g.length; j++) {
          if (!isHexCh(g.charAt(j))) return -1;
        }
      }
      return groups.length;
    }
    var headCount = validGroups(head, tail !== null);
    if (headCount < 0) return false;
    if (tail === null) return headCount === 8;
    var tailCount = validGroups(tail, true);
    if (tailCount < 0) return false;
    return headCount + tailCount < 8;
  }

  function isUUID(text) {
    return compiledPattern('uuid').test(String(text).trim());
  }

  function parseHexColor(text) {
    var m = compiledPattern('hexColor').exec(String(text).trim());
    if (!m) return null;
    var hex = m.named.short || m.named.long;
    if (hex.length <= 4) {
      var expanded = '';
      for (var i = 0; i < hex.length; i++) {
        expanded += hex.charAt(i) + hex.charAt(i);
      }
      hex = expanded;
    }
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
      a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
    };
  }

  function isLeapYear(year) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  }

  function daysInMonth(year, month) {
    var table = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30,
      31, 31, 30, 31, 30, 31];
    return table[month - 1];
  }

  function parseDateISO(text) {
    var m = compiledPattern('dateISO').exec(String(text).trim());
    if (!m) return null;
    var year = parseInt(m.named.year, 10);
    var month = parseInt(m.named.month, 10);
    var day = parseInt(m.named.day, 10);
    if (day > daysInMonth(year, month)) return null;
    return { year: year, month: month, day: day };
  }

  function isDateISO(text) {
    return parseDateISO(text) !== null;
  }

  function parseTime24(text) {
    var m = compiledPattern('time24').exec(String(text).trim());
    if (!m) return null;
    return {
      hour: parseInt(m.named.hour, 10),
      minute: parseInt(m.named.minute, 10),
      second: m.named.second ? parseInt(m.named.second, 10) : 0
    };
  }

  function parseSemver(text) {
    var m = compiledPattern('semver').exec(String(text).trim());
    if (!m) return null;
    return {
      major: parseInt(m.named.major, 10),
      minor: parseInt(m.named.minor, 10),
      patch: parseInt(m.named.patch, 10),
      prerelease: m.named.prerelease || '',
      build: m.named.build || ''
    };
  }

  function compareSemver(a, b) {
    var pa = typeof a === 'string' ? parseSemver(a) : a;
    var pb = typeof b === 'string' ? parseSemver(b) : b;
    if (!pa || !pb) return null;
    var keys = ['major', 'minor', 'patch'];
    for (var i = 0; i < keys.length; i++) {
      if (pa[keys[i]] !== pb[keys[i]]) {
        return pa[keys[i]] < pb[keys[i]] ? -1 : 1;
      }
    }
    if (pa.prerelease === pb.prerelease) return 0;
    if (!pa.prerelease) return 1; // 正式版大於預覽版
    if (!pb.prerelease) return -1;
    return pa.prerelease < pb.prerelease ? -1 : 1;
  }

  function isTaiwanMobile(text) {
    return compiledPattern('taiwanMobile').test(String(text).trim());
  }

  // 中華民國身分證字號檢查碼（字母對照表為官方編碼規則）
  var TAIWAN_ID_LETTERS = {
    A: 10, B: 11, C: 12, D: 13, E: 14, F: 15, G: 16, H: 17, I: 34,
    J: 18, K: 19, L: 20, M: 21, N: 22, O: 35, P: 23, Q: 24, R: 25,
    S: 26, T: 27, U: 28, V: 29, W: 32, X: 30, Y: 31, Z: 33
  };

  function isTaiwanId(text) {
    var value = String(text).trim().toUpperCase();
    if (!compiledPattern('taiwanId').test(value)) return false;
    var letterCode = TAIWAN_ID_LETTERS[value.charAt(0)];
    var sum = Math.floor(letterCode / 10) + (letterCode % 10) * 9;
    var weights = [8, 7, 6, 5, 4, 3, 2, 1];
    for (var i = 0; i < 8; i++) {
      sum += parseInt(value.charAt(i + 1), 10) * weights[i];
    }
    sum += parseInt(value.charAt(9), 10);
    return sum % 10 === 0;
  }

  function luhnCheck(digits) {
    var sum = 0;
    var doubleDigit = false;
    for (var i = digits.length - 1; i >= 0; i--) {
      var d = parseInt(digits.charAt(i), 10);
      if (isNaN(d)) return false;
      if (doubleDigit) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
      doubleDigit = !doubleDigit;
    }
    return digits.length > 0 && sum % 10 === 0;
  }

  function digitsOnly(text) {
    var out = '';
    var value = String(text);
    for (var i = 0; i < value.length; i++) {
      if (isDigitCh(value.charAt(i))) out += value.charAt(i);
    }
    return out;
  }

  function isCreditCard(text) {
    var digits = digitsOnly(text);
    if (digits.length < 13 || digits.length > 19) return false;
    return luhnCheck(digits);
  }

  function creditCardBrand(text) {
    var digits = digitsOnly(text);
    if (digits.charAt(0) === '4') return 'Visa';
    var prefix2 = parseInt(digits.slice(0, 2), 10);
    if (prefix2 >= 51 && prefix2 <= 55) return 'Mastercard';
    var prefix4 = parseInt(digits.slice(0, 4), 10);
    if (prefix4 >= 2221 && prefix4 <= 2720) return 'Mastercard';
    if (prefix2 === 34 || prefix2 === 37) return 'American Express';
    if (digits.slice(0, 4) === '6011' || prefix2 === 65) return 'Discover';
    if (prefix2 === 35) return 'JCB';
    if (prefix2 === 62) return 'UnionPay';
    return '未知';
  }

  function isISBN(text) {
    var value = String(text).trim();
    var cleaned = '';
    for (var i = 0; i < value.length; i++) {
      var ch = value.charAt(i);
      if (ch !== '-' && ch !== ' ') cleaned += ch.toUpperCase();
    }
    if (cleaned.length === 10) {
      var sum10 = 0;
      for (var a = 0; a < 10; a++) {
        var ca = cleaned.charAt(a);
        var digitA = ca === 'X' && a === 9 ? 10 : parseInt(ca, 10);
        if (isNaN(digitA)) return false;
        sum10 += digitA * (10 - a);
      }
      return sum10 % 11 === 0;
    }
    if (cleaned.length === 13) {
      var sum13 = 0;
      for (var b = 0; b < 13; b++) {
        var digitB = parseInt(cleaned.charAt(b), 10);
        if (isNaN(digitB)) return false;
        sum13 += digitB * (b % 2 === 0 ? 1 : 3);
      }
      return sum13 % 10 === 0;
    }
    return false;
  }

  function isMACAddress(text) {
    return compiledPattern('macAddress').test(String(text).trim());
  }

  function isSlug(text) {
    return compiledPattern('slug').test(String(text).trim());
  }

  function isBase64(text) {
    var value = String(text).trim();
    return value.length % 4 === 0 && compiledPattern('base64').test(value);
  }

  // 密碼強度評估（示意分級，非安全保證）
  function passwordStrength(password) {
    var value = String(password);
    var checks = {
      length: value.length >= 8,
      longLength: value.length >= 12,
      lowercase: compile('[a-z]').test(value),
      uppercase: compile('[A-Z]').test(value),
      digit: compile('\\d').test(value),
      symbol: compile('[^A-Za-z0-9]').test(value)
    };
    var score = 0;
    Object.keys(checks).forEach(function (key) {
      if (checks[key]) score++;
    });
    var label = ['非常弱', '弱', '普通', '普通', '強', '強', '非常強'][score];
    return { score: score, maxScore: 6, label: label, checks: checks };
  }

  // ------------------------------------------------------------------
  // 公開 API
  // ------------------------------------------------------------------

  KOS.lang2 = KOS.lang2 || {};
  KOS.lang2.regex = {
    version: VERSION,
    compile: compile,
    tryCompile: tryCompile,
    validate: validate,
    parse: parse,
    explain: explain,
    explainText: explainText,
    analyze: analyze,
    highlight: highlightSegments,
    highlightHTML: highlightHTML,
    escapeLiteral: escapeLiteral,
    escapeHTML: escapeHTML,
    globToPattern: globToPattern,
    globToRegex: globToRegex,
    createLexer: createLexer,
    benchmark: benchmark,
    benchmarkPattern: benchmarkPattern,
    comparePatterns: comparePatterns,
    generateExamples: generateExamples,
    equivalent: equivalent,
    toNFA: buildNFA,
    toDOT: nfaToDOT,
    describeNFA: describeNFA,
    simulateNFA: simulateNFA,
    walkAST: walkAST,
    cloneAST: cloneAST,
    astToJSON: astToJSON,
    printAST: printAST,
    serialize: function (pattern, flags) {
      return serializeNode(compile(pattern, flags).ast);
    },
    optimize: function (pattern, flags) {
      return optimizeNode(compile(pattern, flags).ast);
    },
    describeNode: describeNode,
    patterns: PATTERNS,
    validators: {
      isEmail: isEmail,
      parseEmail: parseEmail,
      isURL: isURL,
      parseURL: parseURL,
      isIPv4: isIPv4,
      isIPv6: isIPv6,
      isUUID: isUUID,
      parseHexColor: parseHexColor,
      isDateISO: isDateISO,
      parseDateISO: parseDateISO,
      parseTime24: parseTime24,
      parseSemver: parseSemver,
      compareSemver: compareSemver,
      isTaiwanMobile: isTaiwanMobile,
      isTaiwanId: isTaiwanId,
      isCreditCard: isCreditCard,
      creditCardBrand: creditCardBrand,
      luhnCheck: luhnCheck,
      isISBN: isISBN,
      isMACAddress: isMACAddress,
      isSlug: isSlug,
      isBase64: isBase64,
      passwordStrength: passwordStrength
    },
    RegexSyntaxError: RegexSyntaxError,
    RegexTimeoutError: RegexTimeoutError,
    CompiledRegex: CompiledRegex,
    _internals: {
      Parser: Parser,
      optimizeNode: optimizeNode,
      serializeNode: serializeNode,
      lengthBounds: lengthBounds,
      isNullable: isNullable,
      firstSet: firstSet,
      literalPrefix: literalPrefix,
      countNodes: countNodes,
      findNodes: findNodes
    }
  };
})();
