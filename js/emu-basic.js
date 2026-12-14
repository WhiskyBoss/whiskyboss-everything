// WhiskyBoss 主機 KC-8 — BASIC 直譯器（emu.BASIC）
// 經典行號 BASIC + 現代結構化控制流程，樹走訪（tree-walking）求值。
// 畫面 256x240 像素（PLOT/LINE/RECT/CIRCLE）、圖磚座標 32x30
// （TEXT/TILE/LOCATE）、64 精靈、4 聲道。所有硬體副作用都經由
// create(env) 傳入的回呼送出，因此可在 Node vm 無頭執行與測試。
// 錯誤訊息為 zh-TW；比較運算真值為 -1（經典 BASIC 慣例），假值 0。
(function (global) {
  'use strict';
  var KOS = global.KOS = global.KOS || {};
  var emu = KOS.emu = KOS.emu || {};

  var SCREEN_W = emu.SCREEN_W || 256;
  var SCREEN_H = emu.SCREEN_H || 240;
  var MAP_W = emu.MAP_W || 32;
  var MAP_H = emu.MAP_H || 30;
  var SPRITE_COUNT = emu.SPRITE_COUNT || 64;
  var FPS = emu.FPS || 60;
  var TRUE_VALUE = -1;
  var FALSE_VALUE = 0;
  var DEFAULT_STEP_LIMIT = 1000000;
  var DEFAULT_MAX_DEPTH = 256;
  var MAX_EXPR_DEPTH = 200;
  var MAX_STRING_LENGTH = 65535;
  var MAX_ARRAY_ELEMENTS = 262144;
  var PRINT_ZONE_WIDTH = 14;

  /* ---------------- 錯誤型別 ----------------
   * code 對應 ERR / ERROR 陳述式使用的錯誤碼；line 為 BASIC 行號
   * （無行號程式則為原始碼行序，從 1 起算）。 */
  var ERR_CODES = {
    SYNTAX: 1,
    UNDEFINED_LINE: 2,
    TYPE_MISMATCH: 3,
    DIV_ZERO: 4,
    OUT_OF_DATA: 5,
    SUBSCRIPT: 6,
    RETURN_WITHOUT_GOSUB: 7,
    NEXT_WITHOUT_FOR: 8,
    STEP_LIMIT: 9,
    STACK_OVERFLOW: 10,
    DOMAIN: 11,
    OVERFLOW: 12,
    UNDEFINED_FUNCTION: 13,
    ARGUMENT: 14,
    DUPLICATE: 15,
    UNMATCHED: 16,
    USER: 17
  };

  function BasicError(message, line, code) {
    this.name = 'BasicError';
    this.message = message;
    this.msg = message;
    this.line = (line == null ? null : line);
    this.code = code || ERR_CODES.SYNTAX;
    if (Error.captureStackTrace) Error.captureStackTrace(this, BasicError);
  }
  BasicError.prototype = Object.create(Error.prototype);
  BasicError.prototype.constructor = BasicError;
  BasicError.prototype.toString = function () {
    if (this.line != null) return '第 ' + this.line + ' 行：' + this.message;
    return this.message;
  };

  function syntaxError(message, line) {
    return new BasicError('語法錯誤：' + message, line, ERR_CODES.SYNTAX);
  }
  function typeError(message, line) {
    return new BasicError('型別不符：' + message, line, ERR_CODES.TYPE_MISMATCH);
  }
  function argumentError(message, line) {
    return new BasicError('引數錯誤：' + message, line, ERR_CODES.ARGUMENT);
  }
  function domainError(message, line) {
    return new BasicError('定義域錯誤：' + message, line, ERR_CODES.DOMAIN);
  }

  /* 內部控制訊號（非使用者錯誤）：GOTO 跨越 GOSUB 遞迴、END、STOP、
   * ON ERROR 跳轉都以例外形式 unwind 到最外層執行迴圈。 */
  function ControlSignal(kind, pc) {
    this.kind = kind; // 'goto' | 'end' | 'stop' | 'trap'
    this.pc = pc;
  }

  /* ---------------- 基本工具 ---------------- */
  function isNumberValue(v) { return typeof v === 'number'; }
  function isStringValue(v) { return typeof v === 'string'; }
  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function repeatString(s, n) {
    var out = '';
    n = Math.max(0, Math.floor(n));
    while (n > 0) {
      if (n & 1) out += s;
      s += s;
      n >>= 1;
    }
    return out;
  }
  function padRight(s, width) {
    while (s.length < width) s += ' ';
    return s;
  }
  function padLeft(s, width, ch) {
    ch = ch || ' ';
    while (s.length < width) s = ch + s;
    return s;
  }
  function isStringName(name) { return name.charAt(name.length - 1) === '$'; }
  function isIntName(name) { return name.charAt(name.length - 1) === '%'; }
  function baseName(name) {
    var last = name.charAt(name.length - 1);
    if (last === '$' || last === '%' || last === '!' || last === '#') {
      return name.slice(0, -1);
    }
    return name;
  }
  function defaultValueFor(name) { return isStringName(name) ? '' : 0; }

  function toNumber(value, line, what) {
    if (typeof value === 'number') {
      if (!isFinite(value)) {
        throw new BasicError('數值溢位' + (what ? '（' + what + '）' : ''),
          line, ERR_CODES.OVERFLOW);
      }
      return value;
    }
    throw typeError('需要數字，卻得到字串' +
      (what ? '（' + what + '）' : ''), line);
  }
  function toStringValue(value, line, what) {
    if (typeof value === 'string') return value;
    throw typeError('需要字串，卻得到數字' +
      (what ? '（' + what + '）' : ''), line);
  }
  function toBoolean(value, line, what) {
    return toNumber(value, line, what || '條件') !== 0;
  }
  function toInteger(value, line, what) {
    return Math.trunc(toNumber(value, line, what));
  }
  function checkFinite(value, line, what) {
    if (typeof value === 'number' && !isFinite(value)) {
      throw new BasicError('數值溢位' + (what ? '（' + what + '）' : ''),
        line, ERR_CODES.OVERFLOW);
    }
    return value;
  }
  function checkStringLength(s, line) {
    if (s.length > MAX_STRING_LENGTH) {
      throw new BasicError('字串過長（上限 ' + MAX_STRING_LENGTH + ' 字元）',
        line, ERR_CODES.OVERFLOW);
    }
    return s;
  }

  /* 數字格式化：整數不帶小數點；浮點以 10 位有效數字去除尾零；
   * 極大/極小改科學記號。PRINT 與 STR$ 共用。 */
  function formatNumber(value) {
    if (value === 0) return '0';
    if (!isFinite(value)) return value > 0 ? 'INF' : '-INF';
    var abs = Math.abs(value);
    if (Number.isInteger(value) && abs < 1e15) return String(value);
    if (abs >= 1e12 || abs < 1e-6) {
      var exp = value.toExponential(6);
      exp = exp.replace(/\.?0+e/, 'E');
      return exp.replace('e', 'E');
    }
    var s = value.toPrecision(10);
    if (s.indexOf('.') >= 0 && s.indexOf('e') < 0) {
      s = s.replace(/0+$/, '').replace(/\.$/, '');
    }
    if (s.indexOf('e') >= 0) {
      s = s.replace(/\.?0+e/, 'E').replace('e', 'E');
    }
    return s;
  }

  /* VAL 語意：解析字串開頭的數字前綴（支援 &H/&B/&O 與科學記號），
   * 無數字前綴回傳 0。 */
  function parseNumberPrefix(text) {
    var s = String(text).replace(/^\s+/, '');
    var m = /^[+-]?&[Hh]([0-9A-Fa-f]+)/.exec(s);
    if (m) {
      var sign = s.charAt(0) === '-' ? -1 : 1;
      return sign * parseInt(m[1], 16);
    }
    m = /^[+-]?&[Bb]([01]+)/.exec(s);
    if (m) return (s.charAt(0) === '-' ? -1 : 1) * parseInt(m[1], 2);
    m = /^[+-]?&[Oo]([0-7]+)/.exec(s);
    if (m) return (s.charAt(0) === '-' ? -1 : 1) * parseInt(m[1], 8);
    m = /^[+-]?(\d+\.?\d*|\.\d+)([Ee][+-]?\d+)?/.exec(s);
    if (!m) return 0;
    var v = parseFloat(m[0]);
    return isFinite(v) ? v : 0;
  }

  function compareValues(left, right, line) {
    if (typeof left === 'number' && typeof right === 'number') {
      return left < right ? -1 : (left > right ? 1 : 0);
    }
    if (typeof left === 'string' && typeof right === 'string') {
      return left < right ? -1 : (left > right ? 1 : 0);
    }
    throw typeError('不能比較數字與字串', line);
  }

  /* xorshift32 亂數（優先使用 emu-core 的 createRng，確保與主機一致） */
  function createRng(seed) {
    if (typeof emu.createRng === 'function') return emu.createRng(seed);
    var state = (seed >>> 0) || 0x9E3779B9;
    return {
      next: function () {
        state ^= (state << 13) >>> 0; state >>>= 0;
        state ^= state >> 17;
        state ^= (state << 5) >>> 0; state >>>= 0;
        return state;
      },
      byte: function () { return this.next() & 0xFF; },
      range: function (n) { return n <= 0 ? 0 : this.next() % n; },
      float: function () { return this.next() / 4294967296; },
      getState: function () { return state; },
      setState: function (s) { state = (s >>> 0) || 0x9E3779B9; }
    };
  }

  /* ---------------- 陳述式說明表 ----------------
   * help() 與 KEYWORDS 由此表與函數表產生，保證與實作一致；
   * 解析器支援的陳述式名稱集合即 STATEMENT_NAMES。 */
  var CAT_FLOW = '控制流程';
  var CAT_IO = '輸入輸出';
  var CAT_VAR = '變數與陣列';
  var CAT_MATH = '數學';
  var CAT_STR = '字串';
  var CAT_GFX = '圖形';
  var CAT_SND = '音效';
  var CAT_SYS = '系統';
  var CAT_OP = '運算子';

  var STATEMENT_DEFS = [
    { name: 'PRINT', syntax: 'PRINT [運算式][;|,]...', desc: '輸出到畫面；; 不換行也不加空白，, 跳到下一個 14 欄區段，結尾 ; 或 , 不換行', cat: CAT_IO },
    { name: '?', syntax: '? [運算式]...', desc: 'PRINT 的簡寫', cat: CAT_IO },
    { name: 'PRINT USING', syntax: 'PRINT USING "格式"; 值...', desc: '依格式輸出：# 數字位、. 小數點、, 千分位、$ 貨幣、* 填滿、+ 強制正負號', cat: CAT_IO },
    { name: 'INPUT', syntax: 'INPUT ["提示";|,] 變數[,變數...]', desc: '讀取一行輸入並指定給變數；數字變數自動轉換', cat: CAT_IO },
    { name: 'LINE INPUT', syntax: 'LINE INPUT ["提示";] 字串變數', desc: '讀取整行文字（含逗號）到字串變數', cat: CAT_IO },
    { name: 'LOCATE', syntax: 'LOCATE tx, ty', desc: '移動文字游標到圖磚座標（0-31, 0-29）', cat: CAT_IO },
    { name: 'CLS', syntax: 'CLS', desc: '清除畫面並把游標移到左上角', cat: CAT_IO },
    { name: 'HOME', syntax: 'HOME', desc: 'CLS 的別名（清除畫面）', cat: CAT_IO },
    { name: 'COLOR', syntax: 'COLOR 前景[, 背景]', desc: '設定目前顏色（主色盤索引 0-63），供繪圖與文字預設使用', cat: CAT_GFX },
    { name: 'LET', syntax: '[LET] 變數 = 運算式', desc: '指定值給變數或陣列元素；LET 可省略', cat: CAT_VAR },
    { name: 'DIM', syntax: 'DIM 名稱(上限[,上限...])[, ...]', desc: '宣告陣列（索引 0 到上限）；字串陣列名稱以 $ 結尾', cat: CAT_VAR },
    { name: 'REDIM', syntax: 'REDIM [PRESERVE] 名稱(上限...)', desc: '重新宣告陣列大小；PRESERVE 保留既有元素', cat: CAT_VAR },
    { name: 'ERASE', syntax: 'ERASE 名稱[, 名稱...]', desc: '刪除陣列，釋放其元素', cat: CAT_VAR },
    { name: 'SWAP', syntax: 'SWAP 變數1, 變數2', desc: '交換兩個變數（或陣列元素）的值', cat: CAT_VAR },
    { name: 'INC', syntax: 'INC 變數[, 增量]', desc: '變數加 1（或指定增量）', cat: CAT_VAR },
    { name: 'DEC', syntax: 'DEC 變數[, 減量]', desc: '變數減 1（或指定減量）', cat: CAT_VAR },
    { name: 'DEF FN', syntax: 'DEF FN名稱(參數...) = 運算式', desc: '定義使用者函數，之後以 FN名稱(引數) 呼叫；參數為區域變數', cat: CAT_VAR },
    { name: 'GOTO', syntax: 'GOTO 行號|標籤', desc: '無條件跳到指定行號或標籤', cat: CAT_FLOW },
    { name: 'GOSUB', syntax: 'GOSUB 行號|標籤', desc: '呼叫副程式，RETURN 時回到下一句', cat: CAT_FLOW },
    { name: 'RETURN', syntax: 'RETURN', desc: '從 GOSUB 副程式返回', cat: CAT_FLOW },
    { name: 'IF', syntax: 'IF 條件 THEN 陳述式|行號 [ELSE 陳述式|行號]', desc: '條件成立執行 THEN，否則執行 ELSE；THEN 後留空為區塊式（配 ELSE/END IF）', cat: CAT_FLOW },
    { name: 'ELSEIF', syntax: 'ELSEIF 條件 THEN', desc: '區塊式 IF 的額外條件分支', cat: CAT_FLOW },
    { name: 'ELSE', syntax: 'ELSE', desc: '區塊式 IF 的否則分支', cat: CAT_FLOW },
    { name: 'END IF', syntax: 'END IF', desc: '結束區塊式 IF', cat: CAT_FLOW },
    { name: 'FOR', syntax: 'FOR 變數 = 起始 TO 終止 [STEP 步進]', desc: '計數迴圈，配 NEXT；步進可為負數', cat: CAT_FLOW },
    { name: 'NEXT', syntax: 'NEXT [變數[, 變數...]]', desc: 'FOR 迴圈的結尾：遞增並判斷是否繼續', cat: CAT_FLOW },
    { name: 'WHILE', syntax: 'WHILE 條件', desc: '條件成立時重複執行到 WEND 的區塊', cat: CAT_FLOW },
    { name: 'WEND', syntax: 'WEND', desc: 'WHILE 迴圈的結尾，跳回 WHILE 重新判斷', cat: CAT_FLOW },
    { name: 'DO', syntax: 'DO [WHILE|UNTIL 條件]', desc: '開始 DO 迴圈，可在開頭或 LOOP 處判斷條件', cat: CAT_FLOW },
    { name: 'LOOP', syntax: 'LOOP [WHILE|UNTIL 條件]', desc: 'DO 迴圈的結尾，可在此判斷是否繼續', cat: CAT_FLOW },
    { name: 'EXIT', syntax: 'EXIT FOR|DO|WHILE|SELECT', desc: '立即跳出最內層的指定迴圈或 SELECT', cat: CAT_FLOW },
    { name: 'SELECT CASE', syntax: 'SELECT CASE 運算式', desc: '多重分支：依 CASE 列出的值執行對應區塊', cat: CAT_FLOW },
    { name: 'CASE', syntax: 'CASE 值[, 值...] | CASE ELSE', desc: 'SELECT CASE 的分支；支援 CASE IS > 值 與 CASE a TO b', cat: CAT_FLOW },
    { name: 'END SELECT', syntax: 'END SELECT', desc: '結束 SELECT CASE', cat: CAT_FLOW },
    { name: 'ON', syntax: 'ON 運算式 GOTO|GOSUB 行號[, 行號...]', desc: '依運算式值（1 起算）跳到清單中對應行號；超出範圍則繼續下一句', cat: CAT_FLOW },
    { name: 'ON ERROR', syntax: 'ON ERROR GOTO 行號 | ON ERROR RESUME NEXT | ON ERROR GOTO 0', desc: '設定錯誤處理常式；GOTO 0 關閉攔截', cat: CAT_FLOW },
    { name: 'RESUME', syntax: 'RESUME [NEXT | 行號]', desc: '錯誤處理後繼續：重試出錯句、跳到下一句或指定行', cat: CAT_FLOW },
    { name: 'ERROR', syntax: 'ERROR 錯誤碼', desc: '主動引發指定錯誤碼的錯誤（可被 ON ERROR 攔截）', cat: CAT_FLOW },
    { name: 'END', syntax: 'END', desc: '結束程式', cat: CAT_FLOW },
    { name: 'STOP', syntax: 'STOP', desc: '暫停程式（回報 stopped 狀態）', cat: CAT_FLOW },
    { name: 'REM', syntax: 'REM 註解', desc: '註解，整行其餘內容忽略；也可用單引號開頭', cat: CAT_SYS },
    { name: 'READ', syntax: 'READ 變數[, 變數...]', desc: '依序從 DATA 讀取值指定給變數', cat: CAT_VAR },
    { name: 'DATA', syntax: 'DATA 值[, 值...]', desc: '內嵌資料常數（數字、字串或未加引號的詞）供 READ 使用', cat: CAT_VAR },
    { name: 'RESTORE', syntax: 'RESTORE [行號]', desc: '把 DATA 讀取指標重置到開頭或指定行', cat: CAT_VAR },
    { name: 'RANDOMIZE', syntax: 'RANDOMIZE [種子]', desc: '設定亂數種子；省略時以時間為種子', cat: CAT_SYS },
    { name: 'POKE', syntax: 'POKE 位址, 值', desc: '寫入一個位元組到記憶體（0-65535）', cat: CAT_SYS },
    { name: 'POKE16', syntax: 'POKE16 位址, 值', desc: '寫入 16 位元小端序值到記憶體', cat: CAT_SYS },
    { name: 'WAIT', syntax: 'WAIT 幀數', desc: '等待指定幀數（60 幀 = 1 秒）', cat: CAT_SYS },
    { name: 'PAUSE', syntax: 'PAUSE 幀數', desc: 'WAIT 的別名', cat: CAT_SYS },
    { name: 'PLOT', syntax: 'PLOT x, y[, 顏色]', desc: '在像素座標（0-255, 0-239）畫一點', cat: CAT_GFX },
    { name: 'PSET', syntax: 'PSET x, y[, 顏色]', desc: 'PLOT 的別名', cat: CAT_GFX },
    { name: 'LINE', syntax: 'LINE x1, y1, x2, y2[, 顏色]', desc: '畫直線（像素座標）', cat: CAT_GFX },
    { name: 'RECT', syntax: 'RECT x, y, 寬, 高[, 顏色[, 填滿]]', desc: '畫矩形；填滿非 0 時實心', cat: CAT_GFX },
    { name: 'CIRCLE', syntax: 'CIRCLE x, y, 半徑[, 顏色[, 填滿]]', desc: '畫圓；填滿非 0 時實心', cat: CAT_GFX },
    { name: 'TEXT', syntax: 'TEXT tx, ty, 字串[, 色盤]', desc: '在圖磚座標印出文字（色盤 0-7）', cat: CAT_GFX },
    { name: 'TILE', syntax: 'TILE tx, ty, 圖磚[, 色盤]', desc: '在圖磚座標放置圖磚（0-255）', cat: CAT_GFX },
    { name: 'SPRITE', syntax: 'SPRITE 編號, x, y, 圖磚[, 屬性]', desc: '設定精靈（0-63）位置與圖磚；屬性 bit0-1 色盤、bit6/7 翻轉', cat: CAT_GFX },
    { name: 'SCROLL', syntax: 'SCROLL x, y', desc: '設定背景捲動像素偏移', cat: CAT_GFX },
    { name: 'PALETTE', syntax: 'PALETTE 索引, 主色盤編號', desc: '設定色盤 RAM（索引 0-31，主色盤 0-63）', cat: CAT_GFX },
    { name: 'DRAW', syntax: 'DRAW "指令字串"', desc: '海龜繪圖：U/D/L/R/E/F/G/H 方向、M x,y 移動、C 顏色、B 空移、N 不更新位置、S 倍率', cat: CAT_GFX },
    { name: 'SOUND', syntax: 'SOUND 聲道, 頻率Hz, 音量[, 占空比]', desc: '發聲：聲道 0-3、音量 0-15、占空比 0-1 或 0-3 索引；頻率 0 靜音', cat: CAT_SND },
    { name: 'NOISE', syntax: 'NOISE 音量', desc: '噪音聲道音量（0-15），0 為靜音', cat: CAT_SND },
    { name: 'NOTE', syntax: 'NOTE 聲道, MIDI音高, 音量[, 幀數]', desc: '以 MIDI 音高（69=A4）發聲，可指定持續幀數', cat: CAT_SND },
    { name: 'PLAY', syntax: 'PLAY [聲道,] "MML字串"', desc: '播放 MML 旋律：CDEFGAB 音名、# 升半音、O 八度、L 音長、T 速度、R 休止、. 附點', cat: CAT_SND },
    { name: 'BEEP', syntax: 'BEEP', desc: '短促提示音', cat: CAT_SND }
  ];

  var OPERATOR_DEFS = [
    { name: '+', syntax: 'a + b', desc: '加法；兩邊皆字串時為串接', cat: CAT_OP },
    { name: '-', syntax: 'a - b / -a', desc: '減法 / 負號', cat: CAT_OP },
    { name: '*', syntax: 'a * b', desc: '乘法', cat: CAT_OP },
    { name: '/', syntax: 'a / b', desc: '除法（浮點）', cat: CAT_OP },
    { name: '\\', syntax: 'a \\ b', desc: '整數除法（向零截斷）', cat: CAT_OP },
    { name: 'MOD', syntax: 'a MOD b', desc: '餘數（符號與被除數相同）', cat: CAT_OP },
    { name: '^', syntax: 'a ^ b', desc: '次方（右結合）', cat: CAT_OP },
    { name: '&', syntax: 'a & b', desc: '字串串接（數字自動轉字串）', cat: CAT_OP },
    { name: '=', syntax: 'a = b', desc: '等於比較，真值 -1、假值 0', cat: CAT_OP },
    { name: '<>', syntax: 'a <> b', desc: '不等於比較', cat: CAT_OP },
    { name: '<', syntax: 'a < b', desc: '小於比較', cat: CAT_OP },
    { name: '>', syntax: 'a > b', desc: '大於比較', cat: CAT_OP },
    { name: '<=', syntax: 'a <= b', desc: '小於等於比較', cat: CAT_OP },
    { name: '>=', syntax: 'a >= b', desc: '大於等於比較', cat: CAT_OP },
    { name: 'AND', syntax: 'a AND b', desc: '位元 AND（同時作邏輯與）', cat: CAT_OP },
    { name: 'OR', syntax: 'a OR b', desc: '位元 OR（同時作邏輯或）', cat: CAT_OP },
    { name: 'XOR', syntax: 'a XOR b', desc: '位元 XOR（互斥或）', cat: CAT_OP },
    { name: 'NOT', syntax: 'NOT a', desc: '位元 NOT（邏輯否定：NOT 0 = -1）', cat: CAT_OP }
  ];

  var STATEMENT_NAMES = STATEMENT_DEFS.map(function (d) { return d.name; });
  var STRUCTURAL_WORDS = [
    'TO', 'STEP', 'THEN', 'ELSEIF', 'ELSE', 'WHILE', 'UNTIL', 'PRESERVE',
    'USING', 'IS', 'FN', 'CASE', 'SELECT', 'FOR', 'DO', 'NEXT', 'GOTO',
    'GOSUB', 'RESUME', 'ERROR', 'MOD', 'AND', 'OR', 'XOR', 'NOT', 'TAB', 'SPC'
  ];

  /* ---------------- 詞彙分析（Lexer） ----------------
   * token: {t:'num'|'str'|'id'|'op'|'eof', v, raw, col}
   * 識別字一律轉大寫（BASIC 不分大小寫），字串內容原樣保留。
   * 支援 &H/&B/&O 進位字面值、科學記號、' 註解、? 簡寫。 */
  function isDigit(ch) { return ch >= '0' && ch <= '9'; }
  function isAlpha(ch) {
    return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_';
  }
  function isAlnum(ch) { return isAlpha(ch) || isDigit(ch); }

  function tokenizeLine(text, lineNum) {
    var tokens = [];
    var i = 0;
    var n = text.length;
    function push(t, v, raw, col) {
      tokens.push({ t: t, v: v, raw: raw, col: col, line: lineNum });
    }
    while (i < n) {
      var ch = text.charAt(i);
      var col = i + 1;
      if (ch === ' ' || ch === '\t' || ch === '\r') { i++; continue; }
      if (ch === "'") break; // 註解到行尾
      if (ch === '"') {
        var j = i + 1;
        var str = '';
        var closed = false;
        while (j < n) {
          var c = text.charAt(j);
          if (c === '"') {
            if (text.charAt(j + 1) === '"') { str += '"'; j += 2; continue; }
            closed = true;
            j++;
            break;
          }
          str += c;
          j++;
        }
        if (!closed) throw syntaxError('字串缺少結束引號', lineNum);
        push('str', str, text.slice(i, j), col);
        i = j;
        continue;
      }
      if (ch === '&' && i + 1 < n && 'HhBbOo'.indexOf(text.charAt(i + 1)) >= 0) {
        var kind = text.charAt(i + 1).toUpperCase();
        var digits = '';
        var k = i + 2;
        var valid = kind === 'H' ? /[0-9A-Fa-f]/ :
          (kind === 'B' ? /[01]/ : /[0-7]/);
        while (k < n && valid.test(text.charAt(k))) {
          digits += text.charAt(k);
          k++;
        }
        if (!digits) throw syntaxError('&' + kind + ' 後缺少數字', lineNum);
        var radix = kind === 'H' ? 16 : (kind === 'B' ? 2 : 8);
        push('num', parseInt(digits, radix), text.slice(i, k), col);
        i = k;
        continue;
      }
      if (ch === '0' && i + 1 < n && 'XxBbOo'.indexOf(text.charAt(i + 1)) >= 0) {
        var prefixKind = text.charAt(i + 1).toUpperCase();
        var prefixValid = prefixKind === 'X' ? /[0-9A-Fa-f]/ :
          (prefixKind === 'B' ? /[01]/ : /[0-7]/);
        var prefixDigits = '';
        var pk = i + 2;
        while (pk < n && prefixValid.test(text.charAt(pk))) {
          prefixDigits += text.charAt(pk);
          pk++;
        }
        if (!prefixDigits) {
          throw syntaxError('0' + prefixKind + ' 後缺少數字', lineNum);
        }
        var prefixRadix = prefixKind === 'X' ? 16 :
          (prefixKind === 'B' ? 2 : 8);
        push('num', parseInt(prefixDigits, prefixRadix),
          text.slice(i, pk), col);
        i = pk;
        continue;
      }
      if (isDigit(ch) || (ch === '.' && isDigit(text.charAt(i + 1)))) {
        var start = i;
        var seenDot = false;
        while (i < n) {
          var d = text.charAt(i);
          if (isDigit(d)) { i++; continue; }
          if (d === '.' && !seenDot) { seenDot = true; i++; continue; }
          break;
        }
        if (i < n && (text.charAt(i) === 'E' || text.charAt(i) === 'e')) {
          var ePos = i;
          var eNext = i + 1;
          if (text.charAt(eNext) === '+' || text.charAt(eNext) === '-') eNext++;
          if (isDigit(text.charAt(eNext))) {
            i = eNext;
            while (i < n && isDigit(text.charAt(i))) i++;
          } else {
            i = ePos;
          }
        }
        var numText = text.slice(start, i);
        // 型別尾碼（1.5! / 100# / 42%）直接吞掉，不影響值
        if (i < n && '!#%'.indexOf(text.charAt(i)) >= 0) i++;
        push('num', parseFloat(numText), numText, col);
        continue;
      }
      if (isAlpha(ch)) {
        var idStart = i;
        while (i < n && isAlnum(text.charAt(i))) i++;
        var word = text.slice(idStart, i).toUpperCase();
        // REM 註解：吞掉行尾（但 REMARK 這類識別字不受影響，
        // 因為上面已完整讀入整個單字）
        if (word === 'REM') {
          var rest = text.slice(i).replace(/^\s+/, '');
          push('id', 'REM', 'REM', col);
          push('comment', rest, rest, i + 1);
          i = n;
          break;
        }
        if (i < n && '$%!#'.indexOf(text.charAt(i)) >= 0) {
          word += text.charAt(i);
          i++;
        }
        push('id', word, text.slice(idStart, i), col);
        continue;
      }
      var two = text.substr(i, 2);
      if (two === '<=' || two === '>=' || two === '<>' || two === '><' ||
          two === '=>' || two === '=<' || two === '==' || two === '**') {
        var normalized = two;
        if (two === '><') normalized = '<>';
        if (two === '=>') normalized = '>=';
        if (two === '=<') normalized = '<=';
        if (two === '==') normalized = '=';
        if (two === '**') normalized = '^';
        push('op', normalized, two, col);
        i += 2;
        continue;
      }
      if ('+-*/\\^=<>(),;:#?&'.indexOf(ch) >= 0) {
        push('op', ch, ch, col);
        i++;
        continue;
      }
      throw syntaxError('無法辨識的字元「' + ch + '」', lineNum);
    }
    tokens.push({ t: 'eof', v: null, raw: '', col: n + 1, line: lineNum });
    return tokens;
  }

  /* ---------------- 運算式 / 陳述式解析器 ----------------
   * 遞迴下降 + 優先序階梯：
   *   OR < XOR < AND < NOT < 比較 < + - & < MOD < \ < * / < 一元 < ^ < 主體
   * ^ 為右結合且比一元負號更緊（-2^2 = -4，2^-2 = 0.25）。 */
  function Parser(tokens, lineNum) {
    this.tokens = tokens;
    this.pos = 0;
    this.line = lineNum;
    this.exprDepth = 0;
  }
  Parser.prototype.peek = function (ahead) {
    var idx = this.pos + (ahead || 0);
    if (idx >= this.tokens.length) return this.tokens[this.tokens.length - 1];
    return this.tokens[idx];
  };
  Parser.prototype.next = function () {
    var tok = this.tokens[this.pos];
    if (this.pos < this.tokens.length - 1) this.pos++;
    return tok;
  };
  Parser.prototype.atEof = function () { return this.peek().t === 'eof'; };
  Parser.prototype.isOp = function (op, ahead) {
    var tok = this.peek(ahead);
    return tok.t === 'op' && tok.v === op;
  };
  Parser.prototype.isKw = function (kw, ahead) {
    var tok = this.peek(ahead);
    return tok.t === 'id' && tok.v === kw;
  };
  Parser.prototype.matchOp = function (op) {
    if (this.isOp(op)) { this.next(); return true; }
    return false;
  };
  Parser.prototype.matchKw = function (kw) {
    if (this.isKw(kw)) { this.next(); return true; }
    return false;
  };
  Parser.prototype.expectOp = function (op) {
    if (!this.matchOp(op)) {
      throw syntaxError('預期「' + op + '」，卻得到「' +
        this.describe(this.peek()) + '」', this.line);
    }
  };
  Parser.prototype.expectKw = function (kw) {
    if (!this.matchKw(kw)) {
      throw syntaxError('預期 ' + kw + '，卻得到「' +
        this.describe(this.peek()) + '」', this.line);
    }
  };
  Parser.prototype.describe = function (tok) {
    if (!tok || tok.t === 'eof') return '行尾';
    if (tok.t === 'str') return '"' + tok.v + '"';
    return String(tok.raw != null ? tok.raw : tok.v);
  };
  Parser.prototype.expectIdent = function (what) {
    var tok = this.peek();
    if (tok.t !== 'id') {
      throw syntaxError('預期' + (what || '變數名稱') + '，卻得到「' +
        this.describe(tok) + '」', this.line);
    }
    this.next();
    return tok.v;
  };

  var RESERVED_WORDS = {};
  (function () {
    var words = STATEMENT_NAMES.concat(STRUCTURAL_WORDS).concat([
      'AND', 'OR', 'XOR', 'NOT', 'MOD', 'TRUE', 'FALSE', 'PI'
    ]);
    words.forEach(function (w) {
      if (/^[A-Z][A-Z0-9]*$/.test(w)) RESERVED_WORDS[w] = true;
    });
  })();

  function isReservedName(name) {
    return !!RESERVED_WORDS[baseName(name)];
  }

  /* ---- 運算式 ---- */
  Parser.prototype.parseExpr = function () {
    this.exprDepth++;
    if (this.exprDepth > MAX_EXPR_DEPTH) {
      this.exprDepth--;
      throw syntaxError('運算式巢狀過深', this.line);
    }
    var node = this.parseOr();
    this.exprDepth--;
    return node;
  };
  Parser.prototype.binaryNode = function (op, left, right) {
    return { kind: 'bin', op: op, left: left, right: right, line: this.line };
  };
  Parser.prototype.parseOr = function () {
    var left = this.parseXor();
    while (this.isKw('OR')) {
      this.next();
      left = this.binaryNode('OR', left, this.parseXor());
    }
    return left;
  };
  Parser.prototype.parseXor = function () {
    var left = this.parseAnd();
    while (this.isKw('XOR')) {
      this.next();
      left = this.binaryNode('XOR', left, this.parseAnd());
    }
    return left;
  };
  Parser.prototype.parseAnd = function () {
    var left = this.parseNot();
    while (this.isKw('AND')) {
      this.next();
      left = this.binaryNode('AND', left, this.parseNot());
    }
    return left;
  };
  Parser.prototype.parseNot = function () {
    if (this.isKw('NOT')) {
      this.next();
      return { kind: 'un', op: 'NOT', expr: this.parseNot(), line: this.line };
    }
    return this.parseComparison();
  };
  Parser.prototype.parseComparison = function () {
    var left = this.parseAdditive();
    for (;;) {
      var tok = this.peek();
      if (tok.t === 'op' &&
          ['=', '<>', '<', '>', '<=', '>='].indexOf(tok.v) >= 0) {
        this.next();
        left = this.binaryNode(tok.v, left, this.parseAdditive());
      } else {
        return left;
      }
    }
  };
  Parser.prototype.parseAdditive = function () {
    var left = this.parseMod();
    for (;;) {
      if (this.isOp('+') || this.isOp('-') || this.isOp('&')) {
        var op = this.next().v;
        left = this.binaryNode(op, left, this.parseMod());
      } else {
        return left;
      }
    }
  };
  Parser.prototype.parseMod = function () {
    var left = this.parseIntDiv();
    while (this.isKw('MOD')) {
      this.next();
      left = this.binaryNode('MOD', left, this.parseIntDiv());
    }
    return left;
  };
  Parser.prototype.parseIntDiv = function () {
    var left = this.parseMulDiv();
    while (this.isOp('\\')) {
      this.next();
      left = this.binaryNode('\\', left, this.parseMulDiv());
    }
    return left;
  };
  Parser.prototype.parseMulDiv = function () {
    var left = this.parseUnary();
    for (;;) {
      if (this.isOp('*') || this.isOp('/')) {
        var op = this.next().v;
        left = this.binaryNode(op, left, this.parseUnary());
      } else {
        return left;
      }
    }
  };
  Parser.prototype.parseUnary = function () {
    if (this.isOp('-')) {
      this.next();
      return { kind: 'un', op: '-', expr: this.parseUnary(), line: this.line };
    }
    if (this.isOp('+')) {
      this.next();
      return this.parseUnary();
    }
    return this.parsePower();
  };
  Parser.prototype.parsePower = function () {
    var base = this.parsePrimary();
    if (this.isOp('^')) {
      this.next();
      // 指數可帶負號；右結合
      var exponent = this.parseUnary();
      return this.binaryNode('^', base, exponent);
    }
    return base;
  };
  Parser.prototype.parseArgList = function () {
    var args = [];
    this.expectOp('(');
    if (!this.isOp(')')) {
      for (;;) {
        args.push(this.parseExpr());
        if (!this.matchOp(',')) break;
      }
    }
    this.expectOp(')');
    return args;
  };
  Parser.prototype.parsePrimary = function () {
    var tok = this.peek();
    if (tok.t === 'num') {
      this.next();
      return { kind: 'num', value: tok.v, line: this.line };
    }
    if (tok.t === 'str') {
      this.next();
      return { kind: 'str', value: tok.v, line: this.line };
    }
    if (tok.t === 'op' && tok.v === '(') {
      this.next();
      var inner = this.parseExpr();
      this.expectOp(')');
      return inner;
    }
    if (tok.t === 'id') {
      var name = tok.v;
      // FN 名稱(引數) 形式的使用者函數
      if (name === 'FN' && this.peek(1).t === 'id') {
        this.next();
        var fnName = 'FN' + this.next().v;
        var fnArgs = this.isOp('(') ? this.parseArgList() : [];
        return { kind: 'call', name: fnName, args: fnArgs, line: this.line };
      }
      this.next();
      if (this.isOp('(')) {
        var args = this.parseArgList();
        return { kind: 'call', name: name, args: args, line: this.line };
      }
      if (name === 'PI') return { kind: 'num', value: Math.PI, line: this.line };
      if (name === 'TRUE') return { kind: 'num', value: TRUE_VALUE, line: this.line };
      if (name === 'FALSE') return { kind: 'num', value: FALSE_VALUE, line: this.line };
      // 無引數函數可省略括號：TIMER、INKEY$、ERR、ERL、RND
      if (NO_ARG_FUNCTIONS[name]) {
        return { kind: 'call', name: name, args: [], line: this.line };
      }
      return { kind: 'var', name: name, line: this.line };
    }
    throw syntaxError('預期運算式，卻得到「' + this.describe(tok) + '」',
      this.line);
  };

  /* 可省略括號的無引數函數（函數表定義後再驗證一致性） */
  var NO_ARG_FUNCTIONS = {
    'TIMER': true, 'INKEY$': true, 'ERR': true, 'ERL': true, 'RND': true
  };

  /* 指定目標：變數或陣列元素 A(i,j) */
  Parser.prototype.parseTarget = function () {
    var tok = this.peek();
    if (tok.t !== 'id') {
      throw syntaxError('預期變數名稱，卻得到「' + this.describe(tok) + '」',
        this.line);
    }
    if (isReservedName(tok.v)) {
      throw syntaxError('「' + tok.v + '」是保留字，不能當變數名', this.line);
    }
    this.next();
    if (this.isOp('(')) {
      var args = this.parseArgList();
      return { kind: 'index', name: tok.v, args: args, line: this.line };
    }
    return { kind: 'var', name: tok.v, line: this.line };
  };
  Parser.prototype.parseTargetList = function () {
    var list = [this.parseTarget()];
    while (this.matchOp(',')) list.push(this.parseTarget());
    return list;
  };
  Parser.prototype.parseExprList = function () {
    var list = [this.parseExpr()];
    while (this.matchOp(',')) list.push(this.parseExpr());
    return list;
  };
  /* 跳轉目標：行號數字或標籤名稱 */
  Parser.prototype.parseJumpTarget = function () {
    var tok = this.peek();
    if (tok.t === 'num') {
      this.next();
      if (!Number.isInteger(tok.v) || tok.v < 0) {
        throw syntaxError('行號必須是非負整數', this.line);
      }
      return { lineNo: tok.v };
    }
    if (tok.t === 'id') {
      this.next();
      return { label: tok.v };
    }
    throw syntaxError('預期行號或標籤，卻得到「' + this.describe(tok) + '」',
      this.line);
  };

  /* ---- 陳述式解析 ---- */
  Parser.prototype.parseStatementList = function (stopKws) {
    var stmts = [];
    stopKws = stopKws || [];
    for (;;) {
      while (this.matchOp(':')) { /* 空陳述式，略過 */ }
      if (this.atEof()) break;
      var tok = this.peek();
      if (tok.t === 'id' && stopKws.indexOf(tok.v) >= 0) break;
      var stmt = this.parseStatement();
      if (Array.isArray(stmt)) {
        for (var i = 0; i < stmt.length; i++) stmts.push(stmt[i]);
      } else if (stmt) {
        stmts.push(stmt);
      }
      if (this.atEof()) break;
      var after = this.peek();
      if (after.t === 'id' && stopKws.indexOf(after.v) >= 0) break;
      if (!this.isOp(':')) {
        throw syntaxError('陳述式之間需要冒號分隔，卻得到「' +
          this.describe(after) + '」', this.line);
      }
    }
    return stmts;
  };

  Parser.prototype.node = function (type, fields) {
    var node = { type: type, line: this.line };
    if (fields) {
      for (var key in fields) node[key] = fields[key];
    }
    return node;
  };

  Parser.prototype.parsePrintItems = function () {
    var items = [];
    var newline = true;
    for (;;) {
      if (this.atEof() || this.isOp(':') || this.isKw('ELSE')) break;
      var item;
      if ((this.isKw('TAB') || this.isKw('SPC')) && this.isOp('(', 1)) {
        var fn = this.next().v;
        this.expectOp('(');
        var arg = this.parseExpr();
        this.expectOp(')');
        item = { special: fn, expr: arg, sep: null };
      } else {
        item = { expr: this.parseExpr(), sep: null };
      }
      if (this.isOp(';') || this.isOp(',')) {
        item.sep = this.next().v;
        items.push(item);
        if (this.atEof() || this.isOp(':') || this.isKw('ELSE')) {
          newline = false;
          break;
        }
        continue;
      }
      items.push(item);
      break;
    }
    return { items: items, newline: newline };
  };

  Parser.prototype.parseDataValues = function () {
    var values = [];
    var current = [];
    var self = this;
    function flush() {
      if (!current.length) { values.push(0); return; }
      if (current.length === 1 && current[0].t === 'str') {
        values.push(current[0].v);
      } else if (current.length === 1 && current[0].t === 'num') {
        values.push(current[0].v);
      } else if (current.length === 2 &&
                 current[0].t === 'op' &&
                 (current[0].v === '-' || current[0].v === '+') &&
                 current[1].t === 'num') {
        values.push(current[0].v === '-' ? -current[1].v : current[1].v);
      } else {
        var text = current.map(function (t) {
          return t.t === 'str' ? t.v : String(t.raw);
        }).join(' ');
        values.push(text.trim());
      }
      current = [];
    }
    var sawAny = false;
    while (!this.atEof()) {
      var tok = this.next();
      if (tok.t === 'op' && tok.v === ',') { sawAny = true; flush(); }
      else if (tok.t === 'comment') { /* 忽略 */ }
      else { sawAny = true; current.push(tok); }
    }
    if (sawAny) flush();
    void self;
    return values;
  };

  Parser.prototype.parseCaseTests = function () {
    var tests = [];
    for (;;) {
      if (this.matchKw('IS')) {
        var tok = this.peek();
        if (tok.t !== 'op' ||
            ['=', '<>', '<', '>', '<=', '>='].indexOf(tok.v) < 0) {
          throw syntaxError('CASE IS 後需要比較運算子', this.line);
        }
        this.next();
        tests.push({ kind: 'cmp', op: tok.v, expr: this.parseExpr() });
      } else {
        var first = this.parseExpr();
        if (this.matchKw('TO')) {
          tests.push({ kind: 'range', lo: first, hi: this.parseExpr() });
        } else {
          tests.push({ kind: 'eq', expr: first });
        }
      }
      if (!this.matchOp(',')) break;
    }
    return tests;
  };

  Parser.prototype.parseGraphicsArgs = function (type, min, max) {
    var args = this.parseExprList();
    if (args.length < min || args.length > max) {
      throw syntaxError(type.toUpperCase() + ' 需要 ' +
        (min === max ? String(min) : min + '-' + max) +
        ' 個引數，卻得到 ' + args.length + ' 個', this.line);
    }
    return this.node(type, { args: args });
  };

  Parser.prototype.parseStatement = function () {
    var tok = this.peek();
    var self = this;

    if (tok.t === 'op' && tok.v === '?') {
      this.next();
      var q = this.parsePrintItems();
      return this.node('print', q);
    }
    if (tok.t !== 'id') {
      throw syntaxError('預期陳述式，卻得到「' + this.describe(tok) + '」',
        this.line);
    }
    var kw = tok.v;

    // 標籤：名稱後接冒號
    if (!isReservedName(kw) && this.isOp(':', 1)) {
      this.next();
      return this.node('label', { name: kw });
    }

    switch (kw) {
      case 'REM': {
        this.next();
        var comment = '';
        if (this.peek().t === 'comment') comment = this.next().v;
        while (!this.atEof()) this.next();
        return this.node('rem', { text: comment });
      }
      case 'PRINT': {
        this.next();
        if (this.matchKw('USING')) {
          var fmt = this.parseExpr();
          if (!this.matchOp(';') && !this.matchOp(',')) {
            throw syntaxError('PRINT USING 格式後需要 ; 分隔', this.line);
          }
          var vals = [];
          if (!this.atEof() && !this.isOp(':') && !this.isKw('ELSE')) {
            vals.push(this.parseExpr());
            while (this.matchOp(';') || this.matchOp(',')) {
              if (this.atEof() || this.isOp(':') || this.isKw('ELSE')) break;
              vals.push(this.parseExpr());
            }
          }
          return this.node('printUsing', { format: fmt, values: vals });
        }
        return this.node('print', this.parsePrintItems());
      }
      case 'INPUT': {
        this.next();
        var prompt = null;
        var promptSep = ';';
        if (this.peek().t === 'str') {
          prompt = this.next().v;
          if (this.isOp(';') || this.isOp(',')) promptSep = this.next().v;
          else throw syntaxError('INPUT 提示字串後需要 ; 或 ,', this.line);
        } else if (this.isOp(';')) {
          this.next();
          prompt = '';
        }
        return this.node('input', {
          prompt: prompt, promptSep: promptSep,
          targets: this.parseTargetList(), lineInput: false
        });
      }
      case 'LINE': {
        if (this.isKw('INPUT', 1)) {
          this.next(); this.next();
          var lp = null;
          if (this.peek().t === 'str') {
            lp = this.next().v;
            if (!this.matchOp(';') && !this.matchOp(',')) {
              throw syntaxError('LINE INPUT 提示字串後需要 ;', this.line);
            }
          }
          return this.node('input', {
            prompt: lp, promptSep: ';',
            targets: [this.parseTarget()], lineInput: true
          });
        }
        this.next();
        return this.parseGraphicsArgs('line', 4, 5);
      }
      case 'LET': {
        this.next();
        var letTarget = this.parseTarget();
        this.expectOp('=');
        return this.node('assign', { target: letTarget, expr: this.parseExpr() });
      }
      case 'DIM':
      case 'REDIM': {
        this.next();
        var preserve = false;
        if (kw === 'REDIM') preserve = this.matchKw('PRESERVE');
        var decls = [];
        for (;;) {
          var arrName = this.expectIdent('陣列名稱');
          if (isReservedName(arrName)) {
            throw syntaxError('「' + arrName + '」是保留字，不能當陣列名',
              this.line);
          }
          this.expectOp('(');
          var dims = [this.parseExpr()];
          while (this.matchOp(',')) dims.push(this.parseExpr());
          this.expectOp(')');
          decls.push({ name: arrName, dims: dims });
          if (!this.matchOp(',')) break;
        }
        return this.node('dim', {
          decls: decls, preserve: preserve, redim: kw === 'REDIM'
        });
      }
      case 'ERASE': {
        this.next();
        var names = [this.expectIdent('陣列名稱')];
        while (this.matchOp(',')) names.push(this.expectIdent('陣列名稱'));
        return this.node('erase', { names: names });
      }
      case 'GOTO':
        this.next();
        return this.node('goto', { target: this.parseJumpTarget() });
      case 'GO': {
        this.next();
        if (this.matchKw('TO')) {
          return this.node('goto', { target: this.parseJumpTarget() });
        }
        if (this.matchKw('SUB')) {
          return this.node('gosub', { target: this.parseJumpTarget() });
        }
        throw syntaxError('GO 後需要 TO 或 SUB', this.line);
      }
      case 'GOSUB':
        this.next();
        return this.node('gosub', { target: this.parseJumpTarget() });
      case 'RETURN':
        this.next();
        return this.node('return', {});
      case 'IF': {
        this.next();
        var cond = this.parseExpr();
        this.expectKw('THEN');
        // THEN 後直接行尾：區塊式 IF
        if (this.atEof()) {
          return this.node('ifBlock', { cond: cond, block: true });
        }
        var thenStmts = this.parseBranch();
        var elseStmts = [];
        if (this.matchKw('ELSE')) {
          elseStmts = this.parseBranch();
        }
        return this.node('if', { cond: cond, then: thenStmts, else: elseStmts });
      }
      case 'ELSEIF': {
        this.next();
        var eiCond = this.parseExpr();
        this.expectKw('THEN');
        return this.node('elseif', { cond: eiCond, block: true });
      }
      case 'ELSE':
        this.next();
        return this.node('else', { block: true });
      case 'END': {
        this.next();
        if (this.matchKw('IF')) return this.node('endIf', { block: true });
        if (this.matchKw('SELECT')) {
          return this.node('endSelect', { block: true });
        }
        return this.node('end', {});
      }
      case 'FOR': {
        this.next();
        var forVar = this.expectIdent('迴圈變數');
        if (isStringName(forVar)) {
          throw syntaxError('FOR 迴圈變數必須是數字變數', this.line);
        }
        this.expectOp('=');
        var startExpr = this.parseExpr();
        this.expectKw('TO');
        var endExpr = this.parseExpr();
        var stepExpr = null;
        if (this.matchKw('STEP')) stepExpr = this.parseExpr();
        return this.node('for', {
          varName: forVar, start: startExpr, end: endExpr, step: stepExpr
        });
      }
      case 'NEXT': {
        this.next();
        if (this.atEof() || this.isOp(':') || this.isKw('ELSE')) {
          return this.node('next', { varName: null });
        }
        var nextVars = [this.expectIdent('迴圈變數')];
        while (this.matchOp(',')) nextVars.push(this.expectIdent('迴圈變數'));
        return nextVars.map(function (v) {
          return self.node('next', { varName: v });
        });
      }
      case 'WHILE': {
        this.next();
        return this.node('while', { cond: this.parseExpr() });
      }
      case 'WEND':
        this.next();
        return this.node('wend', {});
      case 'DO': {
        this.next();
        var doKind = null;
        var doCond = null;
        if (this.matchKw('WHILE')) { doKind = 'while'; doCond = this.parseExpr(); }
        else if (this.matchKw('UNTIL')) { doKind = 'until'; doCond = this.parseExpr(); }
        return this.node('do', { condKind: doKind, cond: doCond });
      }
      case 'LOOP': {
        this.next();
        var loopKind = null;
        var loopCond = null;
        if (this.matchKw('WHILE')) { loopKind = 'while'; loopCond = this.parseExpr(); }
        else if (this.matchKw('UNTIL')) { loopKind = 'until'; loopCond = this.parseExpr(); }
        return this.node('loop', { condKind: loopKind, cond: loopCond });
      }
      case 'EXIT': {
        this.next();
        var what = null;
        if (this.matchKw('FOR')) what = 'for';
        else if (this.matchKw('DO')) what = 'do';
        else if (this.matchKw('WHILE')) what = 'while';
        else if (this.matchKw('SELECT')) what = 'select';
        return this.node('exit', { what: what });
      }
      case 'SELECT': {
        this.next();
        this.expectKw('CASE');
        return this.node('select', { expr: this.parseExpr(), block: true });
      }
      case 'CASE': {
        this.next();
        if (this.matchKw('ELSE')) {
          return this.node('case', { tests: null, block: true });
        }
        return this.node('case', { tests: this.parseCaseTests(), block: true });
      }
      case 'ON': {
        this.next();
        if (this.matchKw('ERROR')) {
          if (this.matchKw('RESUME')) {
            this.expectKw('NEXT');
            return this.node('onError', { mode: 'resumeNext', target: null });
          }
          this.expectKw('GOTO');
          var errTarget = this.parseJumpTarget();
          if (errTarget.lineNo === 0) {
            return this.node('onError', { mode: 'off', target: null });
          }
          return this.node('onError', { mode: 'goto', target: errTarget });
        }
        var onExpr = this.parseExpr();
        var onMode;
        if (this.matchKw('GOTO')) onMode = 'goto';
        else if (this.matchKw('GOSUB')) onMode = 'gosub';
        else throw syntaxError('ON 後需要 GOTO 或 GOSUB', this.line);
        var targets = [this.parseJumpTarget()];
        while (this.matchOp(',')) targets.push(this.parseJumpTarget());
        return this.node('on', { expr: onExpr, mode: onMode, targets: targets });
      }
      case 'RESUME': {
        this.next();
        if (this.matchKw('NEXT')) return this.node('resume', { mode: 'next' });
        if (this.atEof() || this.isOp(':') || this.isKw('ELSE')) {
          return this.node('resume', { mode: 'retry' });
        }
        return this.node('resume', {
          mode: 'goto', target: this.parseJumpTarget()
        });
      }
      case 'ERROR': {
        this.next();
        return this.node('errorStmt', { expr: this.parseExpr() });
      }
      case 'STOP':
        this.next();
        return this.node('stop', {});
      case 'READ':
        this.next();
        return this.node('read', { targets: this.parseTargetList() });
      case 'DATA':
        this.next();
        return this.node('data', { values: this.parseDataValues() });
      case 'RESTORE': {
        this.next();
        var restoreTarget = null;
        if (!this.atEof() && !this.isOp(':') && !this.isKw('ELSE')) {
          restoreTarget = this.parseJumpTarget();
        }
        return this.node('restore', { target: restoreTarget });
      }
      case 'RANDOMIZE': {
        this.next();
        var seedExpr = null;
        if (!this.atEof() && !this.isOp(':') && !this.isKw('ELSE')) {
          seedExpr = this.parseExpr();
        }
        return this.node('randomize', { expr: seedExpr });
      }
      case 'SWAP': {
        this.next();
        var swapA = this.parseTarget();
        this.expectOp(',');
        var swapB = this.parseTarget();
        return this.node('swap', { a: swapA, b: swapB });
      }
      case 'INC':
      case 'DEC': {
        this.next();
        var incTarget = this.parseTarget();
        var amount = null;
        if (this.matchOp(',')) amount = this.parseExpr();
        return this.node('incdec', {
          target: incTarget, amount: amount,
          sign: kw === 'INC' ? 1 : -1
        });
      }
      case 'DEF': {
        this.next();
        var fnFull;
        if (this.isKw('FN')) {
          this.next();
          fnFull = 'FN' + this.expectIdent('函數名稱');
        } else {
          var rawName = this.expectIdent('函數名稱');
          fnFull = rawName.indexOf('FN') === 0 ? rawName : 'FN' + rawName;
        }
        this.expectOp('(');
        var params = [];
        if (!this.isOp(')')) {
          params.push(this.expectIdent('參數名稱'));
          while (this.matchOp(',')) params.push(this.expectIdent('參數名稱'));
        }
        this.expectOp(')');
        this.expectOp('=');
        return this.node('defFn', {
          name: fnFull, params: params, expr: this.parseExpr()
        });
      }
      case 'CLS':
      case 'HOME':
        this.next();
        return this.node('cls', {});
      case 'BEEP':
        this.next();
        return this.node('beep', {});
      case 'COLOR':
        this.next();
        return this.parseGraphicsArgs('color', 1, 2);
      case 'LOCATE':
        this.next();
        return this.parseGraphicsArgs('locate', 2, 2);
      case 'PLOT':
      case 'PSET':
        this.next();
        return this.parseGraphicsArgs('plot', 2, 3);
      case 'RECT':
        this.next();
        return this.parseGraphicsArgs('rect', 4, 6);
      case 'CIRCLE':
        this.next();
        return this.parseGraphicsArgs('circle', 3, 5);
      case 'TEXT':
        this.next();
        return this.parseGraphicsArgs('text', 3, 4);
      case 'TILE':
        this.next();
        return this.parseGraphicsArgs('tile', 3, 4);
      case 'SPRITE':
        this.next();
        return this.parseGraphicsArgs('sprite', 4, 5);
      case 'SCROLL':
        this.next();
        return this.parseGraphicsArgs('scroll', 2, 2);
      case 'PALETTE':
        this.next();
        return this.parseGraphicsArgs('palette', 2, 2);
      case 'SOUND':
        this.next();
        return this.parseGraphicsArgs('sound', 3, 4);
      case 'NOISE':
        this.next();
        return this.parseGraphicsArgs('noise', 1, 1);
      case 'NOTE':
        this.next();
        return this.parseGraphicsArgs('note', 3, 4);
      case 'PLAY':
        this.next();
        return this.parseGraphicsArgs('play', 1, 2);
      case 'DRAW':
        this.next();
        return this.parseGraphicsArgs('draw', 1, 1);
      case 'WAIT':
      case 'PAUSE':
        this.next();
        return this.node('wait', { expr: this.parseExpr() });
      case 'POKE':
        this.next();
        return this.parseGraphicsArgs('poke', 2, 2);
      case 'POKE16':
        this.next();
        return this.parseGraphicsArgs('poke16', 2, 2);
      default:
        break;
    }

    // 指定陳述式：變數 = 運算式 / 陣列元素 = 運算式
    if (!isReservedName(kw)) {
      var target = this.parseTarget();
      this.expectOp('=');
      return this.node('assign', { target: target, expr: this.parseExpr() });
    }
    throw syntaxError('未知的陳述式「' + kw + '」', this.line);
  };

  /* IF 的 THEN/ELSE 分支：行號視為 GOTO，否則為陳述式清單 */
  Parser.prototype.parseBranch = function () {
    var tok = this.peek();
    if (tok.t === 'num') {
      var after = this.peek(1);
      if (after.t === 'eof' ||
          (after.t === 'op' && after.v === ':') ||
          (after.t === 'id' && after.v === 'ELSE')) {
        this.next();
        return [this.node('goto', { target: { lineNo: tok.v } })];
      }
    }
    return this.parseStatementList(['ELSE']);
  };

  /* ---------------- 程式解析與區塊配對 ---------------- */
  function splitSourceLines(source) {
    return String(source == null ? '' : source)
      .replace(/\r\n?/g, '\n').split('\n');
  }

  function extractLineNumber(rawLine) {
    var m = /^\s*(\d+)\s*(.*)$/.exec(rawLine);
    if (!m) return { lineNo: null, text: rawLine };
    var rest = m[2];
    // 「10+5」這類立即運算式不是行號；行號後應接陳述式或行尾
    if (rest && !/^[A-Za-z_?'"]/.test(rest)) {
      return { lineNo: null, text: rawLine };
    }
    return { lineNo: parseInt(m[1], 10), text: rest };
  }

  function parseSourceLine(rawLine, srcIndex) {
    var extracted = extractLineNumber(rawLine);
    var displayLine = extracted.lineNo != null ?
      extracted.lineNo : srcIndex + 1;
    var text = extracted.text.trim();
    var stmts = [];
    if (text) {
      var parser = new Parser(tokenizeLine(text, displayLine), displayLine);
      stmts = parser.parseStatementList([]);
      if (!parser.atEof()) {
        throw syntaxError('行尾有多餘內容「' +
          parser.describe(parser.peek()) + '」', displayLine);
      }
    }
    stmts.forEach(function (stmt) {
      stmt.srcLine = srcIndex;
      stmt.lineNo = extracted.lineNo;
    });
    return {
      lineNo: extracted.lineNo,
      text: text,
      raw: rawLine,
      srcIndex: srcIndex,
      stmts: stmts
    };
  }

  /* 為一串陳述式計算區塊配對（FOR/NEXT、WHILE/WEND、DO/LOOP、
   * SELECT/CASE/END SELECT、區塊 IF/ELSEIF/ELSE/END IF）。
   * 單行 IF 的子清單遞迴處理。 */
  function matchBlocks(stmts) {
    var stack = [];
    function top() { return stack[stack.length - 1]; }
    function unmatched(node, what) {
      throw new BasicError('區塊不配對：' + what, node.line,
        ERR_CODES.UNMATCHED);
    }
    for (var i = 0; i < stmts.length; i++) {
      var stmt = stmts[i];
      stmt.indexInList = i;
      switch (stmt.type) {
        case 'for':
        case 'while':
        case 'do':
          stack.push({ kind: stmt.type, index: i, node: stmt });
          break;
        case 'next': {
          var forEntry = top();
          if (!forEntry || forEntry.kind !== 'for') {
            unmatched(stmt, 'NEXT 沒有對應的 FOR');
          }
          stack.pop();
          stmt.match = forEntry.index;
          forEntry.node.match = i;
          break;
        }
        case 'wend': {
          var whileEntry = top();
          if (!whileEntry || whileEntry.kind !== 'while') {
            unmatched(stmt, 'WEND 沒有對應的 WHILE');
          }
          stack.pop();
          stmt.match = whileEntry.index;
          whileEntry.node.match = i;
          break;
        }
        case 'loop': {
          var doEntry = top();
          if (!doEntry || doEntry.kind !== 'do') {
            unmatched(stmt, 'LOOP 沒有對應的 DO');
          }
          stack.pop();
          stmt.match = doEntry.index;
          doEntry.node.match = i;
          break;
        }
        case 'select':
          stmt.cases = [];
          stack.push({ kind: 'select', index: i, node: stmt });
          break;
        case 'case': {
          var selEntry = top();
          if (!selEntry || selEntry.kind !== 'select') {
            unmatched(stmt, 'CASE 不在 SELECT CASE 區塊內');
          }
          selEntry.node.cases.push(i);
          stmt.selectIndex = selEntry.index;
          break;
        }
        case 'endSelect': {
          var endSel = top();
          if (!endSel || endSel.kind !== 'select') {
            unmatched(stmt, 'END SELECT 沒有對應的 SELECT CASE');
          }
          stack.pop();
          stmt.match = endSel.index;
          endSel.node.match = i;
          endSel.node.cases.forEach(function (caseIdx) {
            stmts[caseIdx].match = i;
          });
          break;
        }
        case 'ifBlock':
          stmt.branches = [];
          stack.push({ kind: 'if', index: i, node: stmt });
          break;
        case 'elseif':
        case 'else': {
          var ifEntry = top();
          if (!ifEntry || ifEntry.kind !== 'if') {
            unmatched(stmt, (stmt.type === 'else' ? 'ELSE' : 'ELSEIF') +
              ' 不在區塊式 IF 內');
          }
          if (stmt.type === 'else' && ifEntry.node.hasElse) {
            unmatched(stmt, '同一個 IF 有兩個 ELSE');
          }
          if (stmt.type === 'else') ifEntry.node.hasElse = true;
          ifEntry.node.branches.push(i);
          stmt.ifIndex = ifEntry.index;
          break;
        }
        case 'endIf': {
          var endIfEntry = top();
          if (!endIfEntry || endIfEntry.kind !== 'if') {
            unmatched(stmt, 'END IF 沒有對應的區塊式 IF');
          }
          stack.pop();
          stmt.match = endIfEntry.index;
          var ifNode = endIfEntry.node;
          ifNode.match = i;
          // 每個分支的「下一個分支」：條件不成立時跳往該處
          var chain = [endIfEntry.index].concat(ifNode.branches);
          for (var c = 0; c < chain.length; c++) {
            var chainNode = stmts[chain[c]];
            chainNode.nextBranch = c + 1 < chain.length ? chain[c + 1] : i;
            chainNode.match = i;
          }
          break;
        }
        case 'if':
          matchBlocks(stmt.then);
          matchBlocks(stmt.else);
          break;
        default:
          break;
      }
    }
    if (stack.length) {
      var open = top();
      var names = {
        'for': 'FOR 缺少 NEXT',
        'while': 'WHILE 缺少 WEND',
        'do': 'DO 缺少 LOOP',
        'select': 'SELECT CASE 缺少 END SELECT',
        'if': '區塊式 IF 缺少 END IF'
      };
      unmatched(open.node, names[open.kind] || '區塊未結束');
    }
  }

  function parseProgram(source) {
    var rawLines = splitSourceLines(source);
    var lines = [];
    var i;
    for (i = 0; i < rawLines.length; i++) {
      if (!rawLines[i].trim()) continue;
      lines.push(parseSourceLine(rawLines[i], i));
    }
    var allNumbered = lines.length > 0 && lines.every(function (l) {
      return l.lineNo != null;
    });
    var ordered = lines.slice();
    if (allNumbered) {
      var seen = {};
      lines.forEach(function (l) {
        if (seen[l.lineNo]) {
          throw new BasicError('行號 ' + l.lineNo + ' 重複定義',
            l.lineNo, ERR_CODES.DUPLICATE);
        }
        seen[l.lineNo] = true;
      });
      ordered.sort(function (a, b) { return a.lineNo - b.lineNo; });
    }
    var stmts = [];
    var lineMap = {};
    var labelMap = {};
    ordered.forEach(function (line) {
      if (line.lineNo != null && !(line.lineNo in lineMap)) {
        lineMap[line.lineNo] = stmts.length;
      }
      line.stmts.forEach(function (stmt) {
        stmt.pc = stmts.length;
        if (stmt.type === 'label') {
          if (stmt.name in labelMap) {
            throw new BasicError('標籤「' + stmt.name + '」重複定義',
              stmt.line, ERR_CODES.DUPLICATE);
          }
          labelMap[stmt.name] = stmts.length;
        }
        stmts.push(stmt);
      });
    });
    matchBlocks(stmts);
    // DATA 收集（依執行順序）；記錄每行 DATA 的起始索引供 RESTORE
    var dataValues = [];
    var dataIndexByLine = {};
    stmts.forEach(function (stmt) {
      if (stmt.type !== 'data') return;
      if (stmt.lineNo != null && !(stmt.lineNo in dataIndexByLine)) {
        dataIndexByLine[stmt.lineNo] = dataValues.length;
      }
      stmt.values.forEach(function (v) { dataValues.push(v); });
    });
    return {
      source: String(source == null ? '' : source),
      lines: ordered,
      stmts: stmts,
      lineMap: lineMap,
      labelMap: labelMap,
      dataValues: dataValues,
      dataIndexByLine: dataIndexByLine,
      allNumbered: allNumbered
    };
  }

  /* 解析單一運算式字串（evalExpr 用） */
  function parseExpressionString(text) {
    var parser = new Parser(tokenizeLine(String(text), null), null);
    var expr = parser.parseExpr();
    if (!parser.atEof()) {
      throw syntaxError('運算式後有多餘內容「' +
        parser.describe(parser.peek()) + '」', null);
    }
    return expr;
  }

  /* ---------------- 內建函數表 ----------------
   * 每個函數同時帶說明（help 由此產生）；fn(interp, args, node)
   * 的 args 為已求值引數。LBOUND/UBOUND 需要陣列名稱，由求值器
   * 特別處理（不先求值引數）。 */
  function numArg(args, i, line, fnName) {
    return toNumber(args[i], line, fnName + ' 的第 ' + (i + 1) + ' 個引數');
  }
  function strArg(args, i, line, fnName) {
    return toStringValue(args[i], line, fnName + ' 的第 ' + (i + 1) + ' 個引數');
  }
  function countArg(args, i, line, fnName) {
    var n = Math.trunc(numArg(args, i, line, fnName));
    if (n < 0) throw argumentError(fnName + ' 的數量不能為負數', line);
    return n;
  }
  function mathFn(name, syntax, desc, fn) {
    return {
      name: name, syntax: syntax, desc: desc, cat: CAT_MATH,
      min: 1, max: 1,
      fn: function (interp, args, node) {
        var v = fn(numArg(args, 0, node.line, name), node.line);
        return checkFinite(v, node.line, name);
      }
    };
  }
  function strFn(name, syntax, desc, min, max, fn) {
    return {
      name: name, syntax: syntax, desc: desc, cat: CAT_STR,
      min: min, max: max, fn: fn
    };
  }

  var FUNCTION_DEFS = [
    mathFn('ABS', 'ABS(x)', '絕對值', function (x) { return Math.abs(x); }),
    mathFn('INT', 'INT(x)', '不大於 x 的最大整數（向下取整）', function (x) { return Math.floor(x); }),
    mathFn('FIX', 'FIX(x)', '向零截斷小數部分', function (x) { return Math.trunc(x); }),
    mathFn('FLOOR', 'FLOOR(x)', '向下取整（同 INT）', function (x) { return Math.floor(x); }),
    mathFn('CEIL', 'CEIL(x)', '向上取整', function (x) { return Math.ceil(x); }),
    mathFn('SGN', 'SGN(x)', '正負號：正 1、零 0、負 -1', function (x) { return Math.sign(x); }),
    mathFn('SQR', 'SQR(x)', '平方根（x 不可為負）', function (x, line) {
      if (x < 0) throw domainError('SQR 的引數不能為負數', line);
      return Math.sqrt(x);
    }),
    mathFn('SQRT', 'SQRT(x)', '平方根（SQR 的別名）', function (x, line) {
      if (x < 0) throw domainError('SQRT 的引數不能為負數', line);
      return Math.sqrt(x);
    }),
    mathFn('SIN', 'SIN(x)', '正弦（x 為弧度）', Math.sin),
    mathFn('COS', 'COS(x)', '餘弦（x 為弧度）', Math.cos),
    mathFn('TAN', 'TAN(x)', '正切（x 為弧度）', Math.tan),
    mathFn('ASIN', 'ASIN(x)', '反正弦（-1 到 1）', function (x, line) {
      if (x < -1 || x > 1) throw domainError('ASIN 的引數必須在 -1 到 1 之間', line);
      return Math.asin(x);
    }),
    mathFn('ACOS', 'ACOS(x)', '反餘弦（-1 到 1）', function (x, line) {
      if (x < -1 || x > 1) throw domainError('ACOS 的引數必須在 -1 到 1 之間', line);
      return Math.acos(x);
    }),
    mathFn('ATN', 'ATN(x)', '反正切（弧度）', Math.atan),
    mathFn('ATAN', 'ATAN(x)', '反正切（ATN 的別名）', Math.atan),
    mathFn('SINH', 'SINH(x)', '雙曲正弦', Math.sinh),
    mathFn('COSH', 'COSH(x)', '雙曲餘弦', Math.cosh),
    mathFn('TANH', 'TANH(x)', '雙曲正切', Math.tanh),
    mathFn('EXP', 'EXP(x)', 'e 的 x 次方', Math.exp),
    mathFn('LOG', 'LOG(x)', '自然對數（x 必須為正）', function (x, line) {
      if (x <= 0) throw domainError('LOG 的引數必須為正數', line);
      return Math.log(x);
    }),
    mathFn('LOG10', 'LOG10(x)', '以 10 為底的對數', function (x, line) {
      if (x <= 0) throw domainError('LOG10 的引數必須為正數', line);
      return Math.log10(x);
    }),
    mathFn('DEG', 'DEG(x)', '弧度轉角度', function (x) { return x * 180 / Math.PI; }),
    mathFn('RAD', 'RAD(x)', '角度轉弧度', function (x) { return x * Math.PI / 180; }),
    mathFn('CINT', 'CINT(x)', '四捨五入到整數', function (x) {
      return Math.sign(x) * Math.round(Math.abs(x));
    }),
    {
      name: 'ATAN2', syntax: 'ATAN2(y, x)', desc: '雙引數反正切，依象限回傳角度',
      cat: CAT_MATH, min: 2, max: 2,
      fn: function (interp, args, node) {
        return Math.atan2(numArg(args, 0, node.line, 'ATAN2'),
          numArg(args, 1, node.line, 'ATAN2'));
      }
    },
    {
      name: 'HYPOT', syntax: 'HYPOT(x, y)', desc: '斜邊長 sqrt(x*x+y*y)',
      cat: CAT_MATH, min: 2, max: 2,
      fn: function (interp, args, node) {
        return Math.hypot(numArg(args, 0, node.line, 'HYPOT'),
          numArg(args, 1, node.line, 'HYPOT'));
      }
    },
    {
      name: 'POW', syntax: 'POW(x, y)', desc: 'x 的 y 次方（同 x^y）',
      cat: CAT_MATH, min: 2, max: 2,
      fn: function (interp, args, node) {
        var v = Math.pow(numArg(args, 0, node.line, 'POW'),
          numArg(args, 1, node.line, 'POW'));
        if (isNaN(v)) throw domainError('POW 的結果不是實數', node.line);
        return checkFinite(v, node.line, 'POW');
      }
    },
    {
      name: 'ROUND', syntax: 'ROUND(x[, 位數])', desc: '四捨五入到指定小數位數',
      cat: CAT_MATH, min: 1, max: 2,
      fn: function (interp, args, node) {
        var x = numArg(args, 0, node.line, 'ROUND');
        var digits = args.length > 1 ?
          Math.trunc(numArg(args, 1, node.line, 'ROUND')) : 0;
        var factor = Math.pow(10, digits);
        return Math.sign(x) * Math.round(Math.abs(x) * factor) / factor;
      }
    },
    {
      name: 'MIN', syntax: 'MIN(a, b, ...)', desc: '最小值（可變引數）',
      cat: CAT_MATH, min: 1, max: 99,
      fn: function (interp, args, node) {
        var best = numArg(args, 0, node.line, 'MIN');
        for (var i = 1; i < args.length; i++) {
          best = Math.min(best, numArg(args, i, node.line, 'MIN'));
        }
        return best;
      }
    },
    {
      name: 'MAX', syntax: 'MAX(a, b, ...)', desc: '最大值（可變引數）',
      cat: CAT_MATH, min: 1, max: 99,
      fn: function (interp, args, node) {
        var best = numArg(args, 0, node.line, 'MAX');
        for (var i = 1; i < args.length; i++) {
          best = Math.max(best, numArg(args, i, node.line, 'MAX'));
        }
        return best;
      }
    },
    {
      name: 'CLAMP', syntax: 'CLAMP(x, 下限, 上限)', desc: '把 x 限制在下限與上限之間',
      cat: CAT_MATH, min: 3, max: 3,
      fn: function (interp, args, node) {
        return clamp(numArg(args, 0, node.line, 'CLAMP'),
          numArg(args, 1, node.line, 'CLAMP'),
          numArg(args, 2, node.line, 'CLAMP'));
      }
    },
    {
      name: 'LERP', syntax: 'LERP(a, b, t)', desc: '線性插值 a+(b-a)*t',
      cat: CAT_MATH, min: 3, max: 3,
      fn: function (interp, args, node) {
        var a = numArg(args, 0, node.line, 'LERP');
        var b = numArg(args, 1, node.line, 'LERP');
        var t = numArg(args, 2, node.line, 'LERP');
        return a + (b - a) * t;
      }
    },
    {
      name: 'GCD', syntax: 'GCD(a, b)', desc: '最大公因數',
      cat: CAT_MATH, min: 2, max: 2,
      fn: function (interp, args, node) {
        var a = Math.abs(Math.trunc(numArg(args, 0, node.line, 'GCD')));
        var b = Math.abs(Math.trunc(numArg(args, 1, node.line, 'GCD')));
        while (b) { var r = a % b; a = b; b = r; }
        return a;
      }
    },
    {
      name: 'LCM', syntax: 'LCM(a, b)', desc: '最小公倍數',
      cat: CAT_MATH, min: 2, max: 2,
      fn: function (interp, args, node) {
        var a = Math.abs(Math.trunc(numArg(args, 0, node.line, 'LCM')));
        var b = Math.abs(Math.trunc(numArg(args, 1, node.line, 'LCM')));
        if (a === 0 || b === 0) return 0;
        var x = a, y = b;
        while (y) { var r = x % y; x = y; y = r; }
        return a / x * b;
      }
    },
    {
      name: 'PI', syntax: 'PI', desc: '圓周率常數（也可寫 PI()）',
      cat: CAT_MATH, min: 0, max: 0,
      fn: function () { return Math.PI; }
    },
    {
      name: 'RND', syntax: 'RND[(n)]',
      desc: '亂數：省略或 n<=1 回傳 [0,1) 浮點；n>1 回傳 0..n-1 整數；RND(0) 重複上一個；負數重新播種',
      cat: CAT_MATH, min: 0, max: 1,
      fn: function (interp, args, node) {
        var n = args.length ? numArg(args, 0, node.line, 'RND') : 1;
        return interp.nextRandom(n);
      }
    },
    strFn('LEN', 'LEN(字串)', '字串長度', 1, 1, function (interp, args, node) {
      return strArg(args, 0, node.line, 'LEN').length;
    }),
    strFn('LEFT$', 'LEFT$(字串, n)', '取左邊 n 個字元', 2, 2,
      function (interp, args, node) {
        var s = strArg(args, 0, node.line, 'LEFT$');
        return s.slice(0, countArg(args, 1, node.line, 'LEFT$'));
      }),
    strFn('RIGHT$', 'RIGHT$(字串, n)', '取右邊 n 個字元', 2, 2,
      function (interp, args, node) {
        var s = strArg(args, 0, node.line, 'RIGHT$');
        var n = countArg(args, 1, node.line, 'RIGHT$');
        return n >= s.length ? s : s.slice(s.length - n);
      }),
    strFn('MID$', 'MID$(字串, 起始[, 長度])', '取子字串（起始從 1 起算）', 2, 3,
      function (interp, args, node) {
        var s = strArg(args, 0, node.line, 'MID$');
        var start = Math.trunc(numArg(args, 1, node.line, 'MID$'));
        if (start < 1) throw argumentError('MID$ 的起始位置必須 >= 1', node.line);
        if (start > s.length) return '';
        if (args.length > 2) {
          var len = countArg(args, 2, node.line, 'MID$');
          return s.slice(start - 1, start - 1 + len);
        }
        return s.slice(start - 1);
      }),
    strFn('CHR$', 'CHR$(碼)', '由字元碼（0-255）產生單字元字串', 1, 1,
      function (interp, args, node) {
        var code = Math.trunc(numArg(args, 0, node.line, 'CHR$')) & 0xFF;
        return String.fromCharCode(code);
      }),
    strFn('ASC', 'ASC(字串)', '第一個字元的字元碼', 1, 1,
      function (interp, args, node) {
        var s = strArg(args, 0, node.line, 'ASC');
        if (!s.length) throw argumentError('ASC 的字串不可為空', node.line);
        return s.charCodeAt(0);
      }),
    strFn('STR$', 'STR$(數字)', '數字轉字串', 1, 1,
      function (interp, args, node) {
        return formatNumber(numArg(args, 0, node.line, 'STR$'));
      }),
    strFn('VAL', 'VAL(字串)', '解析字串開頭的數字（支援 &H 等進位）', 1, 1,
      function (interp, args, node) {
        return parseNumberPrefix(strArg(args, 0, node.line, 'VAL'));
      }),
    strFn('INSTR', 'INSTR([起始,] 字串, 子字串)', '子字串位置（1 起算，找不到回 0）',
      2, 3, function (interp, args, node) {
        var start = 1;
        var idx = 0;
        if (args.length === 3) {
          start = Math.trunc(numArg(args, 0, node.line, 'INSTR'));
          idx = 1;
        }
        var hay = strArg(args, idx, node.line, 'INSTR');
        var needle = strArg(args, idx + 1, node.line, 'INSTR');
        if (start < 1) start = 1;
        if (needle === '') return start <= hay.length + 1 ? start : 0;
        var pos = hay.indexOf(needle, start - 1);
        return pos < 0 ? 0 : pos + 1;
      }),
    strFn('INSTRREV', 'INSTRREV(字串, 子字串)', '子字串最後出現位置（1 起算）',
      2, 2, function (interp, args, node) {
        var hay = strArg(args, 0, node.line, 'INSTRREV');
        var needle = strArg(args, 1, node.line, 'INSTRREV');
        if (needle === '') return hay.length + 1;
        var pos = hay.lastIndexOf(needle);
        return pos < 0 ? 0 : pos + 1;
      }),
    strFn('STRING$', 'STRING$(n, 字元|碼)', '重複單一字元 n 次', 2, 2,
      function (interp, args, node) {
        var n = countArg(args, 0, node.line, 'STRING$');
        var ch;
        if (typeof args[1] === 'string') {
          if (!args[1].length) {
            throw argumentError('STRING$ 的字元不可為空', node.line);
          }
          ch = args[1].charAt(0);
        } else {
          ch = String.fromCharCode(
            Math.trunc(numArg(args, 1, node.line, 'STRING$')) & 0xFF);
        }
        return checkStringLength(repeatString(ch, n), node.line);
      }),
    strFn('SPACE$', 'SPACE$(n)', 'n 個空白字元', 1, 1,
      function (interp, args, node) {
        return repeatString(' ', countArg(args, 0, node.line, 'SPACE$'));
      }),
    strFn('REPEAT$', 'REPEAT$(字串, n)', '把字串重複 n 次', 2, 2,
      function (interp, args, node) {
        var s = strArg(args, 0, node.line, 'REPEAT$');
        var n = countArg(args, 1, node.line, 'REPEAT$');
        return checkStringLength(repeatString(s, n), node.line);
      }),
    strFn('UPPER$', 'UPPER$(字串)', '轉大寫', 1, 1,
      function (interp, args, node) {
        return strArg(args, 0, node.line, 'UPPER$').toUpperCase();
      }),
    strFn('LOWER$', 'LOWER$(字串)', '轉小寫', 1, 1,
      function (interp, args, node) {
        return strArg(args, 0, node.line, 'LOWER$').toLowerCase();
      }),
    strFn('UCASE$', 'UCASE$(字串)', '轉大寫（UPPER$ 的別名）', 1, 1,
      function (interp, args, node) {
        return strArg(args, 0, node.line, 'UCASE$').toUpperCase();
      }),
    strFn('LCASE$', 'LCASE$(字串)', '轉小寫（LOWER$ 的別名）', 1, 1,
      function (interp, args, node) {
        return strArg(args, 0, node.line, 'LCASE$').toLowerCase();
      }),
    strFn('TRIM$', 'TRIM$(字串)', '去除頭尾空白', 1, 1,
      function (interp, args, node) {
        return strArg(args, 0, node.line, 'TRIM$').trim();
      }),
    strFn('LTRIM$', 'LTRIM$(字串)', '去除開頭空白', 1, 1,
      function (interp, args, node) {
        return strArg(args, 0, node.line, 'LTRIM$').replace(/^\s+/, '');
      }),
    strFn('RTRIM$', 'RTRIM$(字串)', '去除結尾空白', 1, 1,
      function (interp, args, node) {
        return strArg(args, 0, node.line, 'RTRIM$').replace(/\s+$/, '');
      }),
    strFn('REPLACE$', 'REPLACE$(字串, 尋找, 取代)', '取代所有出現的子字串', 3, 3,
      function (interp, args, node) {
        var s = strArg(args, 0, node.line, 'REPLACE$');
        var find = strArg(args, 1, node.line, 'REPLACE$');
        var repl = strArg(args, 2, node.line, 'REPLACE$');
        if (find === '') return s;
        return checkStringLength(s.split(find).join(repl), node.line);
      }),
    strFn('HEX$', 'HEX$(n[, 寬度])', '十六進位字串', 1, 2,
      function (interp, args, node) {
        var n = Math.trunc(numArg(args, 0, node.line, 'HEX$'));
        var s = (n >>> 0).toString(16).toUpperCase();
        if (n >= 0 && s.length > 8) s = n.toString(16).toUpperCase();
        if (args.length > 1) {
          s = padLeft(s, countArg(args, 1, node.line, 'HEX$'), '0');
        }
        return s;
      }),
    strFn('BIN$', 'BIN$(n[, 寬度])', '二進位字串', 1, 2,
      function (interp, args, node) {
        var n = Math.trunc(numArg(args, 0, node.line, 'BIN$'));
        var s = (n >>> 0).toString(2);
        if (args.length > 1) {
          s = padLeft(s, countArg(args, 1, node.line, 'BIN$'), '0');
        }
        return s;
      }),
    strFn('OCT$', 'OCT$(n[, 寬度])', '八進位字串', 1, 2,
      function (interp, args, node) {
        var n = Math.trunc(numArg(args, 0, node.line, 'OCT$'));
        var s = (n >>> 0).toString(8);
        if (args.length > 1) {
          s = padLeft(s, countArg(args, 1, node.line, 'OCT$'), '0');
        }
        return s;
      }),
    strFn('FORMAT$', 'FORMAT$(值, 格式)', '以 PRINT USING 格式把值轉字串', 2, 2,
      function (interp, args, node) {
        var fmt = strArg(args, 1, node.line, 'FORMAT$');
        return formatUsingValue(fmt, args[0], node.line);
      }),
    strFn('SPC', 'SPC(n)', 'n 個空白（PRINT 中亦可使用）', 1, 1,
      function (interp, args, node) {
        return repeatString(' ', countArg(args, 0, node.line, 'SPC'));
      }),
    {
      name: 'IIF', syntax: 'IIF(條件, 真值, 假值)',
      desc: '條件成立回真值否則假值（兩邊都會先求值）',
      cat: CAT_FLOW, min: 3, max: 3,
      fn: function (interp, args, node) {
        return toBoolean(args[0], node.line, 'IIF 條件') ? args[1] : args[2];
      }
    },
    {
      name: 'CHOOSE', syntax: 'CHOOSE(索引, 值1, 值2, ...)',
      desc: '依索引（1 起算）回傳對應值',
      cat: CAT_FLOW, min: 2, max: 99,
      fn: function (interp, args, node) {
        var idx = Math.trunc(numArg(args, 0, node.line, 'CHOOSE'));
        if (idx < 1 || idx >= args.length) {
          throw argumentError('CHOOSE 索引超出範圍', node.line);
        }
        return args[idx];
      }
    },
    {
      name: 'TIMER', syntax: 'TIMER', desc: '經過秒數（浮點）',
      cat: CAT_SYS, min: 0, max: 0,
      fn: function (interp) { return interp.timerSeconds(); }
    },
    {
      name: 'JOY', syntax: 'JOY(編號)',
      desc: '手把按鍵位元（1 或 2 號）：A=1 B=2 Select=4 Start=8 上=16 下=32 左=64 右=128',
      cat: CAT_SYS, min: 1, max: 1,
      fn: function (interp, args, node) {
        var n = Math.trunc(numArg(args, 0, node.line, 'JOY'));
        return interp.joypad(n) & 0xFF;
      }
    },
    {
      name: 'PEEK', syntax: 'PEEK(位址)', desc: '讀取記憶體位元組（0-65535）',
      cat: CAT_SYS, min: 1, max: 1,
      fn: function (interp, args, node) {
        return interp.peekByte(Math.trunc(numArg(args, 0, node.line, 'PEEK')));
      }
    },
    {
      name: 'PEEK16', syntax: 'PEEK16(位址)', desc: '讀取 16 位元小端序值',
      cat: CAT_SYS, min: 1, max: 1,
      fn: function (interp, args, node) {
        var addr = Math.trunc(numArg(args, 0, node.line, 'PEEK16'));
        return interp.peekByte(addr) | (interp.peekByte(addr + 1) << 8);
      }
    },
    {
      name: 'INKEY$', syntax: 'INKEY$',
      desc: '讀取一個按鍵（無按鍵回空字串，不等待）',
      cat: CAT_IO, min: 0, max: 0,
      fn: function (interp) { return interp.inkey(); }
    },
    {
      name: 'ERR', syntax: 'ERR', desc: '最近一次錯誤的錯誤碼（0 表示無）',
      cat: CAT_SYS, min: 0, max: 0,
      fn: function (interp) { return interp.errCode; }
    },
    {
      name: 'ERL', syntax: 'ERL', desc: '最近一次錯誤發生的行號',
      cat: CAT_SYS, min: 0, max: 0,
      fn: function (interp) { return interp.errLine || 0; }
    },
    {
      name: 'LBOUND', syntax: 'LBOUND(陣列[, 維度])', desc: '陣列維度下限（恆為 0）',
      cat: CAT_VAR, min: 1, max: 2,
      fn: function () { return 0; }
    },
    {
      name: 'UBOUND', syntax: 'UBOUND(陣列[, 維度])', desc: '陣列維度上限',
      cat: CAT_VAR, min: 1, max: 2,
      fn: function () { return 0; }
    },
    {
      name: 'POS', syntax: 'POS', desc: '文字游標欄位（圖磚座標 x）',
      cat: CAT_IO, min: 0, max: 0,
      fn: function (interp) { return interp.cursor.x; }
    },
    {
      name: 'CSRLIN', syntax: 'CSRLIN', desc: '文字游標列（圖磚座標 y）',
      cat: CAT_IO, min: 0, max: 0,
      fn: function (interp) { return interp.cursor.y; }
    },
    {
      name: 'FRE', syntax: 'FRE', desc: '剩餘可用記憶體估計（位元組，示意）',
      cat: CAT_SYS, min: 0, max: 0,
      fn: function (interp) { return interp.freeMemory(); }
    },
    {
      name: 'POINT', syntax: 'POINT(x, y)', desc: '讀取像素顏色（環境未支援時回 -1）',
      cat: CAT_GFX, min: 2, max: 2,
      fn: function (interp, args, node) {
        var x = Math.trunc(numArg(args, 0, node.line, 'POINT'));
        var y = Math.trunc(numArg(args, 1, node.line, 'POINT'));
        return interp.pointAt(x, y);
      }
    },
    {
      name: 'TILEAT', syntax: 'TILEAT(tx, ty)', desc: '讀取圖磚地圖（環境未支援時回 0）',
      cat: CAT_GFX, min: 2, max: 2,
      fn: function (interp, args, node) {
        var tx = Math.trunc(numArg(args, 0, node.line, 'TILEAT'));
        var ty = Math.trunc(numArg(args, 1, node.line, 'TILEAT'));
        return interp.tileAt(tx, ty);
      }
    }
  ];

  var FUNCTIONS = {};
  FUNCTION_DEFS.forEach(function (def) { FUNCTIONS[def.name] = def; });

  /* PRINT USING / FORMAT$ 格式引擎：
   * # 數字位、. 小數點、, 千分位、$ 貨幣前綴、* 星號填滿、
   * + 強制正負號、- 結尾負號、% 溢位標記、\...\ 字串欄位、
   * & 字串原樣、! 字串首字元。其餘字元原樣輸出。 */
  function formatUsingValue(fmt, value, line) {
    if (typeof value === 'string') {
      if (fmt.indexOf('&') >= 0) return fmt.replace('&', value);
      var bang = fmt.indexOf('!');
      if (bang >= 0) {
        return fmt.slice(0, bang) + (value.charAt(0) || ' ') +
          fmt.slice(bang + 1);
      }
      var bs = /^\\( *)\\$/.exec(fmt.trim());
      if (bs) {
        var width = bs[1].length + 2;
        return padRight(value.slice(0, width), width);
      }
      if (/^[#.,$*+\-]+$/.test(fmt.trim())) {
        throw typeError('PRINT USING 數字格式不能用於字串', line);
      }
      return fmt + value;
    }
    var num = toNumber(value, line, 'PRINT USING');
    var spec = fmt;
    var prefix = '';
    var suffix = '';
    var m = /^([^#.,$*+\-]*)([#.,$*+\-]+)([^#.,$*+\-]*)$/.exec(spec);
    if (!m) return spec + formatNumber(num);
    prefix = m[1];
    suffix = m[3];
    var core = m[2];
    var forceSign = core.indexOf('+') >= 0;
    var trailingSign = /-$/.test(core) && core.length > 1;
    var dollar = core.indexOf('$') >= 0;
    var starFill = core.indexOf('*') >= 0;
    var comma = core.indexOf(',') >= 0;
    var dotPos = core.indexOf('.');
    var intDigits = 0;
    var fracDigits = 0;
    var i;
    for (i = 0; i < core.length; i++) {
      if (core.charAt(i) === '#') {
        if (dotPos < 0 || i < dotPos) intDigits++;
        else fracDigits++;
      }
    }
    if (intDigits === 0 && fracDigits === 0) {
      return prefix + formatNumber(num) + suffix;
    }
    var negative = num < 0;
    var abs = Math.abs(num);
    var rounded = abs.toFixed(fracDigits);
    var parts = rounded.split('.');
    var intPart = parts[0];
    var fracPart = parts[1] || '';
    var overflow = intPart.length > intDigits && intDigits > 0;
    if (comma) {
      var grouped = '';
      var rest = intPart;
      while (rest.length > 3) {
        grouped = ',' + rest.slice(-3) + grouped;
        rest = rest.slice(0, -3);
      }
      intPart = rest + grouped;
    }
    var fieldWidth = core.length;
    var body = intPart;
    if (fracDigits > 0) body += '.' + fracPart;
    else if (dotPos >= 0) body += '.';
    if (dollar) body = '$' + body;
    var sign = '';
    if (negative && !trailingSign) sign = '-';
    else if (!negative && forceSign) sign = '+';
    body = sign + body;
    if (trailingSign) body += negative ? '-' : ' ';
    if (overflow) {
      body = '%' + body;
    } else if (body.length < fieldWidth) {
      var fill = starFill ? '*' : ' ';
      body = repeatString(fill, fieldWidth - body.length) + body;
    }
    return prefix + body + suffix;
  }

  /* ---------------- 直譯器核心 ---------------- */
  function Interpreter(env) {
    this.env = env || {};
    this.stepLimit = this.env.stepLimit != null ?
      this.env.stepLimit : DEFAULT_STEP_LIMIT;
    this.maxDepth = this.env.maxDepth != null ?
      this.env.maxDepth : DEFAULT_MAX_DEPTH;
    this.memory = new Uint8Array(65536);
    this.inputQueue = Array.isArray(this.env.inputQueue) ?
      this.env.inputQueue.slice() : [];
    this.keyQueue = Array.isArray(this.env.keyQueue) ?
      this.env.keyQueue.slice() : [];
    this.program = null;
    this.reset();
  }

  Interpreter.prototype.reset = function () {
    this.vars = {};
    this.arrays = {};
    this.userFns = {};
    this.output = [];
    this.printBuffer = '';
    this.callLog = [];
    this.gosubStack = [];
    this.forStack = [];
    this.selectStack = [];
    this.dataPtr = 0;
    this.steps = 0;
    this.fnDepth = 0;
    this.errCode = 0;
    this.errLine = 0;
    this.errorHandler = null;
    this.inErrorHandler = false;
    this.errorResumePc = null;
    this.stopped = false;
    this.currentLine = null;
    this.currentPc = 0;
    this.cursor = { x: 0, y: 0 };
    this.currentColor = 0x30;
    this.bgColor = 0x0F;
    this.currentPalette = 0;
    this.virtualFrames = 0;
    this.startTime = Date.now();
    this.lastRnd = 0;
    var seed = this.env.seed != null ? this.env.seed :
      (this.env.rndSeed != null ? this.env.rndSeed : 0x2545F491);
    this.rng = createRng(seed);
    this.drawState = { x: 128, y: 120, color: this.currentColor, scale: 1 };
    // 內建常數變數（可被程式覆寫，RESET 時還原）
    var joy = emu.JOY || {};
    this.vars.JOY_A = joy.A != null ? joy.A : 1;
    this.vars.JOY_B = joy.B != null ? joy.B : 2;
    this.vars.JOY_SELECT = joy.SELECT != null ? joy.SELECT : 4;
    this.vars.JOY_START = joy.START != null ? joy.START : 8;
    this.vars.JOY_UP = joy.UP != null ? joy.UP : 16;
    this.vars.JOY_DOWN = joy.DOWN != null ? joy.DOWN : 32;
    this.vars.JOY_LEFT = joy.LEFT != null ? joy.LEFT : 64;
    this.vars.JOY_RIGHT = joy.RIGHT != null ? joy.RIGHT : 128;
    this.vars.SCRW = SCREEN_W;
    this.vars.SCRH = SCREEN_H;
    this.vars.TRUE = TRUE_VALUE;
    this.vars.FALSE = FALSE_VALUE;
    return this;
  };

  /* 所有硬體副作用統一經此送出並記錄（callLog 供 UI/測試檢查） */
  Interpreter.prototype.callEnv = function (name, args) {
    this.callLog.push({ fn: name, args: args.slice() });
    var fn = this.env[name];
    if (typeof fn === 'function') return fn.apply(this.env, args);
    return undefined;
  };

  Interpreter.prototype.emitPrint = function (text, newline) {
    this.printBuffer += text;
    if (typeof this.env.printChunk === 'function') {
      this.env.printChunk(text, !!newline);
    }
    if (newline) this.flushPrintLine();
  };
  Interpreter.prototype.flushPrintLine = function () {
    var line = this.printBuffer;
    this.printBuffer = '';
    this.output.push(line);
    this.callEnv('print', [line]);
    this.cursor.x = 0;
    this.cursor.y = Math.min(MAP_H - 1, this.cursor.y + 1);
  };
  Interpreter.prototype.flushPrintBuffer = function () {
    if (this.printBuffer.length) this.flushPrintLine();
  };

  /* ---- 變數與陣列 ---- */
  Interpreter.prototype.getVar = function (name) {
    if (hasOwn(this.vars, name)) return this.vars[name];
    return defaultValueFor(name);
  };
  Interpreter.prototype.setVar = function (name, value, line) {
    if (isStringName(name)) {
      this.vars[name] = checkStringLength(
        toStringValue(value, line, '變數 ' + name), line);
    } else {
      var num = toNumber(value, line, '變數 ' + name);
      if (isIntName(name)) num = Math.trunc(num);
      this.vars[name] = num;
    }
    return this.vars[name];
  };

  Interpreter.prototype.ensureArray = function (name, upperBounds, line, preserve) {
    var lengths = upperBounds.map(function (ub) {
      var n = Math.trunc(ub);
      if (n < 0) {
        throw argumentError('陣列 ' + name + ' 的上限不能為負數', line);
      }
      return n + 1;
    });
    var total = 1;
    lengths.forEach(function (len) { total *= len; });
    if (total > MAX_ARRAY_ELEMENTS) {
      throw new BasicError('陣列 ' + name + ' 過大（上限 ' +
        MAX_ARRAY_ELEMENTS + ' 個元素）', line, ERR_CODES.OVERFLOW);
    }
    var old = this.arrays[name];
    var data = new Array(total);
    var fill = defaultValueFor(name);
    for (var i = 0; i < total; i++) data[i] = fill;
    if (preserve && old) {
      // 依多維座標逐一複製重疊範圍
      var dims = lengths.length;
      var coords = new Array(dims).fill(0);
      var self = this;
      (function copy(dim) {
        if (dim === dims) {
          var oldIdx = self.flatIndex(old, coords, line, true);
          if (oldIdx >= 0) {
            data[self.flatIndex({ lengths: lengths }, coords, line)] =
              old.data[oldIdx];
          }
          return;
        }
        var limit = Math.min(lengths[dim],
          dim < old.lengths.length ? old.lengths[dim] : 1);
        for (var c = 0; c < limit; c++) {
          coords[dim] = c;
          copy(dim + 1);
        }
      })(0);
    }
    this.arrays[name] = {
      name: name, lengths: lengths, upperBounds: upperBounds.slice(),
      data: data
    };
    return this.arrays[name];
  };

  Interpreter.prototype.flatIndex = function (arr, indices, line, soft) {
    var flat = 0;
    for (var d = 0; d < arr.lengths.length; d++) {
      var idx = Math.trunc(indices[d] || 0);
      if (idx < 0 || idx >= arr.lengths[d]) {
        if (soft) return -1;
        throw new BasicError('陣列索引超出範圍（第 ' + (d + 1) +
          ' 維索引 ' + idx + '，允許 0-' + (arr.lengths[d] - 1) + '）',
          line, ERR_CODES.SUBSCRIPT);
      }
      flat = flat * arr.lengths[d] + idx;
    }
    return flat;
  };

  Interpreter.prototype.getArray = function (name, argCount, line) {
    var arr = this.arrays[name];
    if (!arr) {
      // 經典 BASIC：未 DIM 的陣列自動以每維上限 10 建立
      var bounds = [];
      for (var i = 0; i < Math.max(1, argCount); i++) bounds.push(10);
      arr = this.ensureArray(name, bounds, line, false);
    }
    if (argCount !== arr.lengths.length) {
      throw new BasicError('陣列 ' + name + ' 是 ' + arr.lengths.length +
        ' 維，卻用了 ' + argCount + ' 個索引', line, ERR_CODES.SUBSCRIPT);
    }
    return arr;
  };

  Interpreter.prototype.getTargetValue = function (target) {
    if (target.kind === 'var') {
      if (this.arrays[target.name]) {
        throw new BasicError('陣列 ' + target.name + ' 需要索引',
          target.line, ERR_CODES.SUBSCRIPT);
      }
      return this.getVar(target.name);
    }
    var indices = target.args.map(function (a) {
      return toNumber(this.evalNode(a), target.line, '陣列索引');
    }, this);
    var arr = this.getArray(target.name, indices.length, target.line);
    return arr.data[this.flatIndex(arr, indices, target.line)];
  };

  Interpreter.prototype.setTargetValue = function (target, value) {
    if (target.kind === 'var') {
      return this.setVar(target.name, value, target.line);
    }
    var indices = target.args.map(function (a) {
      return toNumber(this.evalNode(a), target.line, '陣列索引');
    }, this);
    var arr = this.getArray(target.name, indices.length, target.line);
    var flat = this.flatIndex(arr, indices, target.line);
    if (isStringName(target.name)) {
      arr.data[flat] = checkStringLength(
        toStringValue(value, target.line, '陣列 ' + target.name), target.line);
    } else {
      var num = toNumber(value, target.line, '陣列 ' + target.name);
      arr.data[flat] = isIntName(target.name) ? Math.trunc(num) : num;
    }
    return arr.data[flat];
  };

  /* ---- 環境服務 ---- */
  Interpreter.prototype.nextRandom = function (n) {
    if (n < 0) {
      this.rng = createRng(Math.floor(Math.abs(n)) || 1);
      this.lastRnd = this.rng.float();
      return this.lastRnd;
    }
    if (n === 0) return this.lastRnd;
    if (n <= 1) {
      this.lastRnd = this.rng.float();
      return this.lastRnd;
    }
    var bound = Math.floor(n);
    this.lastRnd = this.rng.range(bound);
    return this.lastRnd;
  };
  Interpreter.prototype.timerSeconds = function () {
    var base;
    if (typeof this.env.timer === 'function') base = this.env.timer();
    else base = (Date.now() - this.startTime) / 1000;
    return base + this.virtualFrames / FPS;
  };
  Interpreter.prototype.joypad = function (n) {
    if (typeof this.env.joypad === 'function') return this.env.joypad(n) | 0;
    if (typeof this.env.joy === 'function') return this.env.joy(n) | 0;
    return 0;
  };
  Interpreter.prototype.peekByte = function (addr) {
    addr &= 0xFFFF;
    if (typeof this.env.peek === 'function') return this.env.peek(addr) & 0xFF;
    return this.memory[addr];
  };
  Interpreter.prototype.pokeByte = function (addr, value) {
    addr &= 0xFFFF;
    value &= 0xFF;
    this.callLog.push({ fn: 'poke', args: [addr, value] });
    if (typeof this.env.poke === 'function') this.env.poke(addr, value);
    else this.memory[addr] = value;
  };
  Interpreter.prototype.inkey = function () {
    if (typeof this.env.inkey === 'function') {
      var k = this.env.inkey();
      return k == null ? '' : String(k);
    }
    if (this.keyQueue.length) return String(this.keyQueue.shift());
    return '';
  };
  Interpreter.prototype.readInput = function (prompt) {
    this.flushPrintBuffer();
    if (typeof this.env.input === 'function') {
      var value = this.env.input(prompt || '');
      return value == null ? '' : String(value);
    }
    if (this.inputQueue.length) return String(this.inputQueue.shift());
    return '';
  };
  Interpreter.prototype.pointAt = function (x, y) {
    if (typeof this.env.point === 'function') return this.env.point(x, y);
    return -1;
  };
  Interpreter.prototype.tileAt = function (tx, ty) {
    if (typeof this.env.tileAt === 'function') return this.env.tileAt(tx, ty);
    if (typeof this.env.getTile === 'function') return this.env.getTile(tx, ty);
    return 0;
  };
  Interpreter.prototype.freeMemory = function () {
    var used = Object.keys(this.vars).length * 16;
    for (var name in this.arrays) used += this.arrays[name].data.length * 8;
    return Math.max(0, 32768 - used);
  };
  Interpreter.prototype.waitFrames = function (frames) {
    frames = Math.max(0, Math.trunc(frames));
    this.virtualFrames += frames;
    this.callEnv('wait', [frames]);
  };

  /* ---- 運算式求值 ---- */
  Interpreter.prototype.evalNode = function (node) {
    switch (node.kind) {
      case 'num': return node.value;
      case 'str': return node.value;
      case 'var': {
        if (this.arrays[node.name]) {
          throw new BasicError('陣列 ' + node.name + ' 需要索引',
            node.line, ERR_CODES.SUBSCRIPT);
        }
        return this.getVar(node.name);
      }
      case 'index':
        return this.getTargetValue(node);
      case 'un': {
        var operand = this.evalNode(node.expr);
        if (node.op === 'NOT') {
          return ~Math.trunc(toNumber(operand, node.line, 'NOT'));
        }
        return -toNumber(operand, node.line, '負號');
      }
      case 'bin':
        return this.evalBinary(node);
      case 'call':
        return this.evalCall(node);
      default:
        throw syntaxError('未知的運算式節點', node.line);
    }
  };

  Interpreter.prototype.evalBinary = function (node) {
    var op = node.op;
    var left = this.evalNode(node.left);
    var right = this.evalNode(node.right);
    var line = node.line;
    switch (op) {
      case '+':
        if (typeof left === 'string' && typeof right === 'string') {
          return checkStringLength(left + right, line);
        }
        if (typeof left === 'string' || typeof right === 'string') {
          throw typeError('不能把數字與字串相加（串接請用 &）', line);
        }
        return checkFinite(left + right, line, '加法');
      case '&': {
        var ls = typeof left === 'string' ? left : formatNumber(left);
        var rs = typeof right === 'string' ? right : formatNumber(right);
        return checkStringLength(ls + rs, line);
      }
      case '-':
        return checkFinite(toNumber(left, line, '減法') -
          toNumber(right, line, '減法'), line, '減法');
      case '*':
        return checkFinite(toNumber(left, line, '乘法') *
          toNumber(right, line, '乘法'), line, '乘法');
      case '/': {
        var divisor = toNumber(right, line, '除法');
        if (divisor === 0) {
          throw new BasicError('除以零', line, ERR_CODES.DIV_ZERO);
        }
        return checkFinite(toNumber(left, line, '除法') / divisor, line, '除法');
      }
      case '\\': {
        var intDivisor = Math.trunc(toNumber(right, line, '整數除法'));
        if (intDivisor === 0) {
          throw new BasicError('整數除法除以零', line, ERR_CODES.DIV_ZERO);
        }
        return Math.trunc(Math.trunc(toNumber(left, line, '整數除法')) /
          intDivisor);
      }
      case 'MOD': {
        var modDivisor = Math.trunc(toNumber(right, line, 'MOD'));
        if (modDivisor === 0) {
          throw new BasicError('MOD 除以零', line, ERR_CODES.DIV_ZERO);
        }
        return Math.trunc(toNumber(left, line, 'MOD')) % modDivisor;
      }
      case '^': {
        var pow = Math.pow(toNumber(left, line, '次方'),
          toNumber(right, line, '次方'));
        if (isNaN(pow)) throw domainError('次方結果不是實數', line);
        return checkFinite(pow, line, '次方');
      }
      case 'AND':
        return Math.trunc(toNumber(left, line, 'AND')) &
          Math.trunc(toNumber(right, line, 'AND'));
      case 'OR':
        return Math.trunc(toNumber(left, line, 'OR')) |
          Math.trunc(toNumber(right, line, 'OR'));
      case 'XOR':
        return Math.trunc(toNumber(left, line, 'XOR')) ^
          Math.trunc(toNumber(right, line, 'XOR'));
      case '=': case '<>': case '<': case '>': case '<=': case '>=': {
        var cmp = compareValues(left, right, line);
        var result;
        if (op === '=') result = cmp === 0;
        else if (op === '<>') result = cmp !== 0;
        else if (op === '<') result = cmp < 0;
        else if (op === '>') result = cmp > 0;
        else if (op === '<=') result = cmp <= 0;
        else result = cmp >= 0;
        return result ? TRUE_VALUE : FALSE_VALUE;
      }
      default:
        throw syntaxError('未知的運算子「' + op + '」', line);
    }
  };

  Interpreter.prototype.evalCall = function (node) {
    var name = node.name;
    var line = node.line;
    // LBOUND/UBOUND 需要陣列名稱本身，不求值第一個引數
    if (name === 'LBOUND' || name === 'UBOUND') {
      if (node.args.length < 1 || node.args.length > 2) {
        throw argumentError(name + ' 需要 1-2 個引數', line);
      }
      var arrNode = node.args[0];
      if (arrNode.kind !== 'var' && arrNode.kind !== 'index' &&
          arrNode.kind !== 'call') {
        throw argumentError(name + ' 的第一個引數必須是陣列名稱', line);
      }
      var dim = node.args.length > 1 ?
        Math.trunc(toNumber(this.evalNode(node.args[1]), line, name)) : 1;
      var arr = this.arrays[arrNode.name];
      if (!arr) {
        throw new BasicError('陣列 ' + arrNode.name + ' 尚未宣告',
          line, ERR_CODES.SUBSCRIPT);
      }
      if (dim < 1 || dim > arr.lengths.length) {
        throw argumentError(name + ' 的維度超出範圍', line);
      }
      return name === 'LBOUND' ? 0 : arr.lengths[dim - 1] - 1;
    }
    // 使用者函數 DEF FN
    var userFn = this.userFns[name];
    if (userFn) {
      if (node.args.length !== userFn.params.length) {
        throw argumentError(name + ' 需要 ' + userFn.params.length +
          ' 個引數，卻得到 ' + node.args.length + ' 個', line);
      }
      if (this.fnDepth >= this.maxDepth) {
        throw new BasicError('函數呼叫巢狀過深（上限 ' + this.maxDepth + '）',
          line, ERR_CODES.STACK_OVERFLOW);
      }
      var argValues = node.args.map(function (a) {
        return this.evalNode(a);
      }, this);
      var saved = userFn.params.map(function (param) {
        return {
          name: param,
          existed: hasOwn(this.vars, param),
          value: this.vars[param]
        };
      }, this);
      this.fnDepth++;
      try {
        for (var i = 0; i < userFn.params.length; i++) {
          this.setVar(userFn.params[i], argValues[i], line);
        }
        return this.evalNode(userFn.expr);
      } finally {
        this.fnDepth--;
        saved.forEach(function (entry) {
          if (entry.existed) this.vars[entry.name] = entry.value;
          else delete this.vars[entry.name];
        }, this);
      }
    }
    // 內建函數
    var def = FUNCTIONS[name];
    if (def) {
      if (node.args.length < def.min || node.args.length > def.max) {
        throw argumentError(name + ' 需要 ' +
          (def.min === def.max ? String(def.min) : def.min + '-' + def.max) +
          ' 個引數，卻得到 ' + node.args.length + ' 個', line);
      }
      var values = node.args.map(function (a) {
        return this.evalNode(a);
      }, this);
      return def.fn(this, values, node);
    }
    // 其餘視為陣列元素存取（自動 DIM）
    var indices = node.args.map(function (a) {
      return toNumber(this.evalNode(a), line, '陣列索引');
    }, this);
    if (!indices.length) {
      throw new BasicError('未定義的函數「' + name + '」', line,
        ERR_CODES.UNDEFINED_FUNCTION);
    }
    var array = this.getArray(name, indices.length, line);
    return array.data[this.flatIndex(array, indices, line)];
  };

  Interpreter.prototype.evalArgs = function (args, line) {
    return args.map(function (a) { return this.evalNode(a); }, this);
  };
  Interpreter.prototype.numArgs = function (args, line, what) {
    return args.map(function (a) {
      return toNumber(this.evalNode(a), line, what);
    }, this);
  };

  /* ---------------- 陳述式執行 ----------------
   * 執行堆疊由 context frame 組成：main（主程式）、gosub（副程式）、
   * sub（單行 IF 的分支清單）。GOTO 丟棄 sub frame 並改寫最上層
   * main/gosub frame，因此可跳出 IF 分支而保留 GOSUB 返回點。 */
  Interpreter.prototype.resolveTarget = function (target, line) {
    var program = this.program;
    if (!program) throw new BasicError('沒有已載入的程式', line);
    if (target.lineNo != null) {
      if (target.lineNo in program.lineMap) {
        return program.lineMap[target.lineNo];
      }
      throw new BasicError('行號 ' + target.lineNo + ' 不存在', line,
        ERR_CODES.UNDEFINED_LINE);
    }
    if (target.label in program.labelMap) {
      return program.labelMap[target.label];
    }
    throw new BasicError('標籤「' + target.label + '」不存在', line,
      ERR_CODES.UNDEFINED_LINE);
  };

  Interpreter.prototype.jumpToList = function (list, index) {
    var stack = this._stack;
    while (stack.length && stack[stack.length - 1].list !== list) {
      stack.pop();
    }
    if (!stack.length) {
      throw new BasicError('跳轉目標不在目前執行範圍內', this.currentLine,
        ERR_CODES.UNMATCHED);
    }
    stack[stack.length - 1].index = index;
  };

  Interpreter.prototype.doGoto = function (pc) {
    var stack = this._stack;
    while (stack.length > 1 && stack[stack.length - 1].kind === 'sub') {
      stack.pop();
    }
    var frame = stack[stack.length - 1];
    frame.list = this.program.stmts;
    frame.index = pc;
  };

  Interpreter.prototype.doGosub = function (pc, line) {
    var depth = 0;
    this._stack.forEach(function (frame) {
      if (frame.kind === 'gosub') depth++;
    });
    if (depth >= this.maxDepth) {
      throw new BasicError('GOSUB 巢狀過深（上限 ' + this.maxDepth + '）',
        line, ERR_CODES.STACK_OVERFLOW);
    }
    this._stack.push({ list: this.program.stmts, index: pc, kind: 'gosub' });
  };

  /* 找出包圍目前位置的區塊（EXIT 用）：先掃目前清單，找不到再掃主程式 */
  Interpreter.prototype.findEnclosing = function (list, index, what) {
    var stack = [];
    for (var i = 0; i < index && i < list.length; i++) {
      var stmt = list[i];
      switch (stmt.type) {
        case 'for': case 'while': case 'do': case 'select': case 'ifBlock':
          stack.push({ kind: stmt.type, index: i, node: stmt });
          break;
        case 'next': case 'wend': case 'loop':
        case 'endSelect': case 'endIf':
          stack.pop();
          break;
        default:
          break;
      }
    }
    for (var j = stack.length - 1; j >= 0; j--) {
      var entry = stack[j];
      var kind = entry.kind === 'ifBlock' ? 'if' : entry.kind;
      if (!what && (kind === 'for' || kind === 'while' || kind === 'do')) {
        return { list: list, kind: kind, index: entry.index, node: entry.node };
      }
      if (what === kind) {
        return { list: list, kind: kind, index: entry.index, node: entry.node };
      }
    }
    return null;
  };

  Interpreter.prototype.execExit = function (stmt, ctx) {
    var what = stmt.what;
    if (what === 'for' || !what) {
      // FOR 以執行期堆疊為準（可跨單行 IF 分支）
      if (this.forStack.length &&
          (what === 'for' || this.isInnermostFor(ctx))) {
        var frame = this.forStack.pop();
        this.jumpToList(frame.list, frame.nextIndex + 1);
        return { handled: true };
      }
      if (what === 'for') {
        throw new BasicError('EXIT FOR 不在 FOR 迴圈內', stmt.line,
          ERR_CODES.UNMATCHED);
      }
    }
    var enclosing = this.findEnclosing(ctx.list, stmt.indexInList, what);
    if (!enclosing && ctx.list !== this.program.stmts) {
      enclosing = this.findEnclosing(
        this.program.stmts, this.currentPc, what);
    }
    if (!enclosing) {
      throw new BasicError('EXIT ' + (what ? what.toUpperCase() : '') +
        ' 不在對應區塊內', stmt.line, ERR_CODES.UNMATCHED);
    }
    // 清掉被跳出範圍內的 FOR frame 與 SELECT 狀態
    var targetList = enclosing.list;
    var endIndex = enclosing.node.match;
    this.forStack = this.forStack.filter(function (f) {
      return !(f.list === targetList &&
        f.forIndex > enclosing.index && f.forIndex < endIndex);
    });
    this.selectStack = this.selectStack.filter(function (s) {
      return !(s.list === targetList && s.index === enclosing.index);
    });
    this.jumpToList(targetList, endIndex + 1);
    return { handled: true };
  };

  Interpreter.prototype.isInnermostFor = function (ctx) {
    var enclosing = this.findEnclosing(ctx.list, this.currentPc, null);
    return !enclosing || enclosing.kind === 'for';
  };

  Interpreter.prototype.valueToPrintString = function (value) {
    return typeof value === 'string' ? value : formatNumber(value);
  };

  Interpreter.prototype.execPrint = function (stmt) {
    var text = '';
    var lineLength = this.printBuffer.length;
    for (var i = 0; i < stmt.items.length; i++) {
      var item = stmt.items[i];
      var piece;
      if (item.special === 'TAB') {
        var col = Math.trunc(toNumber(
          this.evalNode(item.expr), stmt.line, 'TAB'));
        var target = Math.max(0, col - 1);
        piece = lineLength < target ?
          repeatString(' ', target - lineLength) : '';
      } else if (item.special === 'SPC') {
        var count = Math.max(0, Math.trunc(toNumber(
          this.evalNode(item.expr), stmt.line, 'SPC')));
        piece = repeatString(' ', count);
      } else {
        piece = this.valueToPrintString(this.evalNode(item.expr));
      }
      text += piece;
      lineLength += piece.length;
      if (item.sep === ',') {
        var zoneTarget = (Math.floor(lineLength / PRINT_ZONE_WIDTH) + 1) *
          PRINT_ZONE_WIDTH;
        var pad = repeatString(' ', zoneTarget - lineLength);
        text += pad;
        lineLength += pad.length;
      }
    }
    this.emitPrint(text, stmt.newline);
    if (!stmt.newline) this.cursor.x = this.printBuffer.length % MAP_W;
    return null;
  };

  Interpreter.prototype.execInput = function (stmt) {
    var displayPrompt;
    if (stmt.prompt == null) {
      displayPrompt = '? ';
    } else if (stmt.prompt === '') {
      displayPrompt = '';
    } else if (/[?: ]$/.test(stmt.prompt)) {
      displayPrompt = stmt.prompt + (stmt.prompt.slice(-1) === ' ' ? '' : ' ');
    } else {
      displayPrompt = stmt.prompt + (stmt.promptSep === ',' ? ' ' : '? ');
    }
    this.callLog.push({ fn: 'input', args: [displayPrompt] });
    var response = this.readInput(displayPrompt);
    if (stmt.lineInput) {
      this.setTargetValue(stmt.targets[0], response);
      return null;
    }
    var parts = splitInputValues(response);
    var attempts = 0;
    while (parts.length < stmt.targets.length && attempts < stmt.targets.length) {
      attempts++;
      var more = this.readInput('?? ');
      if (more === '' && typeof this.env.input !== 'function' &&
          !this.inputQueue.length) break;
      parts = parts.concat(splitInputValues(more));
    }
    for (var i = 0; i < stmt.targets.length; i++) {
      var target = stmt.targets[i];
      var raw = i < parts.length ? parts[i] : '';
      if (isStringName(target.name)) {
        this.setTargetValue(target, raw);
      } else {
        this.setTargetValue(target, parseNumberPrefix(raw));
      }
    }
    return null;
  };

  function splitInputValues(text) {
    var parts = [];
    var current = '';
    var inQuote = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (ch === '"') { inQuote = !inQuote; continue; }
      if (ch === ',' && !inQuote) {
        parts.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    parts.push(current.trim());
    return parts;
  }

  Interpreter.prototype.dataIndexAtOrAfter = function (target, line) {
    var program = this.program;
    if (!target) return 0;
    if (target.lineNo != null) {
      var keys = Object.keys(program.dataIndexByLine)
        .map(Number).sort(function (a, b) { return a - b; });
      for (var i = 0; i < keys.length; i++) {
        if (keys[i] >= target.lineNo) {
          return program.dataIndexByLine[keys[i]];
        }
      }
      return program.dataValues.length;
    }
    var pc = this.resolveTarget(target, line);
    var index = 0;
    for (var j = 0; j < program.stmts.length; j++) {
      var stmt = program.stmts[j];
      if (stmt.type !== 'data') continue;
      if (j >= pc) return index;
      index += stmt.values.length;
    }
    return program.dataValues.length;
  };

  Interpreter.prototype.execStatement = function (stmt, ctx, enteredViaJump) {
    var line = stmt.line;
    switch (stmt.type) {
      case 'rem':
      case 'label':
      case 'data':
      case 'endIf':
      case 'endSelect':
        if (stmt.type === 'endSelect') this.popSelect(ctx, stmt);
        return null;

      case 'print':
        return this.execPrint(stmt);

      case 'printUsing': {
        var fmt = toStringValue(this.evalNode(stmt.format), line,
          'PRINT USING 格式');
        var out = '';
        for (var pi = 0; pi < stmt.values.length; pi++) {
          out += formatUsingValue(fmt, this.evalNode(stmt.values[pi]), line);
        }
        this.emitPrint(out, true);
        return null;
      }

      case 'input':
        return this.execInput(stmt);

      case 'assign': {
        var assigned = this.evalNode(stmt.expr);
        this.setTargetValue(stmt.target, assigned);
        return null;
      }

      case 'dim': {
        for (var di = 0; di < stmt.decls.length; di++) {
          var decl = stmt.decls[di];
          var bounds = decl.dims.map(function (d) {
            return toNumber(this.evalNode(d), line, 'DIM 上限');
          }, this);
          var existing = this.arrays[decl.name];
          if (existing && !stmt.redim) {
            var sameShape = existing.lengths.length === bounds.length &&
              bounds.every(function (b, idx) {
                return existing.lengths[idx] === Math.trunc(b) + 1;
              });
            if (sameShape) continue;
            throw new BasicError('陣列 ' + decl.name +
              ' 已宣告（改大小請用 REDIM）', line, ERR_CODES.DUPLICATE);
          }
          this.ensureArray(decl.name, bounds, line, stmt.preserve);
        }
        return null;
      }

      case 'erase':
        stmt.names.forEach(function (name) { delete this.arrays[name]; }, this);
        return null;

      case 'swap': {
        var valueA = this.getTargetValue(stmt.a);
        var valueB = this.getTargetValue(stmt.b);
        this.setTargetValue(stmt.a, valueB);
        this.setTargetValue(stmt.b, valueA);
        return null;
      }

      case 'incdec': {
        var amount = stmt.amount ?
          toNumber(this.evalNode(stmt.amount), line, 'INC/DEC 增量') : 1;
        var current = toNumber(this.getTargetValue(stmt.target), line,
          'INC/DEC 目標');
        this.setTargetValue(stmt.target, current + stmt.sign * amount);
        return null;
      }

      case 'defFn':
        this.userFns[stmt.name] = {
          params: stmt.params.slice(), expr: stmt.expr
        };
        return null;

      case 'goto':
        this.doGoto(this.resolveTarget(stmt.target, line));
        return { handled: true };

      case 'gosub':
        this.doGosub(this.resolveTarget(stmt.target, line), line);
        return { handled: true };

      case 'return': {
        var stack = this._stack;
        var found = -1;
        for (var ri = stack.length - 1; ri >= 0; ri--) {
          if (stack[ri].kind === 'gosub') { found = ri; break; }
        }
        if (found < 0) {
          throw new BasicError('RETURN 沒有對應的 GOSUB', line,
            ERR_CODES.RETURN_WITHOUT_GOSUB);
        }
        stack.length = found;
        return { handled: true };
      }

      case 'if': {
        var branch = toBoolean(this.evalNode(stmt.cond), line, 'IF 條件') ?
          stmt.then : stmt.else;
        if (branch.length) {
          this._stack.push({ list: branch, index: 0, kind: 'sub' });
        }
        return { handled: true };
      }

      case 'ifBlock':
        if (!toBoolean(this.evalNode(stmt.cond), line, 'IF 條件')) {
          return { jump: stmt.nextBranch, viaJump: true };
        }
        return null;

      case 'elseif':
        if (enteredViaJump) {
          if (!toBoolean(this.evalNode(stmt.cond), line, 'ELSEIF 條件')) {
            return { jump: stmt.nextBranch, viaJump: true };
          }
          return null;
        }
        return { jump: stmt.match + 1 };

      case 'else':
        if (enteredViaJump) return null;
        return { jump: stmt.match + 1 };

      case 'for': {
        var start = toNumber(this.evalNode(stmt.start), line, 'FOR 起始值');
        var end = toNumber(this.evalNode(stmt.end), line, 'FOR 終止值');
        var step = stmt.step ?
          toNumber(this.evalNode(stmt.step), line, 'FOR 步進') : 1;
        if (step === 0) {
          throw argumentError('FOR 步進不能為 0', line);
        }
        this.setVar(stmt.varName, start, line);
        var skip = (step > 0 && start > end) || (step < 0 && start < end);
        if (skip) return { jump: stmt.match + 1 };
        this.forStack = this.forStack.filter(function (f) {
          return !(f.list === ctx.list && f.forIndex === stmt.indexInList);
        });
        this.forStack.push({
          varName: stmt.varName, end: end, step: step,
          list: ctx.list, forIndex: stmt.indexInList,
          nextIndex: stmt.match, line: line
        });
        return null;
      }

      case 'next': {
        var frame = this.forStack[this.forStack.length - 1];
        if (!frame) {
          throw new BasicError('NEXT 沒有對應的 FOR', line,
            ERR_CODES.NEXT_WITHOUT_FOR);
        }
        if (stmt.varName && frame.varName !== stmt.varName) {
          throw new BasicError('NEXT ' + stmt.varName +
            ' 與最內層 FOR ' + frame.varName + ' 不配對', line,
            ERR_CODES.NEXT_WITHOUT_FOR);
        }
        var nextValue = toNumber(this.getVar(frame.varName), line,
          '迴圈變數') + frame.step;
        this.setVar(frame.varName, nextValue, line);
        var cont = frame.step > 0 ?
          nextValue <= frame.end : nextValue >= frame.end;
        if (cont) {
          this.jumpToList(frame.list, frame.forIndex + 1);
          return { handled: true };
        }
        this.forStack.pop();
        return null;
      }

      case 'while':
        if (!toBoolean(this.evalNode(stmt.cond), line, 'WHILE 條件')) {
          return { jump: stmt.match + 1 };
        }
        return null;

      case 'wend':
        return { jump: stmt.match };

      case 'do':
        if (stmt.condKind) {
          var doCond = toBoolean(this.evalNode(stmt.cond), line, 'DO 條件');
          if ((stmt.condKind === 'while' && !doCond) ||
              (stmt.condKind === 'until' && doCond)) {
            return { jump: stmt.match + 1 };
          }
        }
        return null;

      case 'loop': {
        if (stmt.condKind) {
          var loopCond = toBoolean(this.evalNode(stmt.cond), line, 'LOOP 條件');
          var again = stmt.condKind === 'while' ? loopCond : !loopCond;
          if (!again) return null;
        }
        return { jump: stmt.match + 1 };
      }

      case 'exit':
        return this.execExit(stmt, ctx);

      case 'select': {
        var selectValue = this.evalNode(stmt.expr);
        this.selectStack.push({
          list: ctx.list, index: stmt.indexInList, value: selectValue
        });
        var elseCase = -1;
        for (var ci = 0; ci < stmt.cases.length; ci++) {
          var caseIdx = stmt.cases[ci];
          var caseNode = ctx.list[caseIdx];
          if (!caseNode.tests) { elseCase = caseIdx; continue; }
          if (this.caseMatches(caseNode, selectValue)) {
            return { jump: caseIdx + 1 };
          }
        }
        if (elseCase >= 0) return { jump: elseCase + 1 };
        this.popSelect(ctx, stmt);
        return { jump: stmt.match + 1 };
      }

      case 'case':
        // 由前一個 CASE 區塊落入：跳到 END SELECT 之後
        this.popSelectByIndex(ctx, stmt.selectIndex);
        return { jump: stmt.match + 1 };

      case 'on': {
        var onIndex = Math.trunc(toNumber(
          this.evalNode(stmt.expr), line, 'ON 索引'));
        if (onIndex < 1 || onIndex > stmt.targets.length) return null;
        var onPc = this.resolveTarget(stmt.targets[onIndex - 1], line);
        if (stmt.mode === 'goto') this.doGoto(onPc);
        else this.doGosub(onPc, line);
        return { handled: true };
      }

      case 'onError':
        if (stmt.mode === 'off') this.errorHandler = null;
        else this.errorHandler = { mode: stmt.mode, target: stmt.target };
        return null;

      case 'resume': {
        if (!this.inErrorHandler) {
          throw new BasicError('RESUME 不在錯誤處理常式內', line,
            ERR_CODES.UNMATCHED);
        }
        this.inErrorHandler = false;
        if (stmt.mode === 'retry') {
          this.doGoto(this.errorRetryPc);
        } else if (stmt.mode === 'next') {
          this.doGoto(this.errorResumePc);
        } else {
          this.doGoto(this.resolveTarget(stmt.target, line));
        }
        return { handled: true };
      }

      case 'errorStmt': {
        var errCode = Math.trunc(toNumber(
          this.evalNode(stmt.expr), line, 'ERROR 錯誤碼'));
        throw new BasicError('使用者引發錯誤（錯誤碼 ' + errCode + '）',
          line, errCode || ERR_CODES.USER);
      }

      case 'end':
        throw new ControlSignal('end');

      case 'stop':
        this.stopped = true;
        throw new ControlSignal('stop');

      case 'read': {
        for (var rdi = 0; rdi < stmt.targets.length; rdi++) {
          var readTarget = stmt.targets[rdi];
          if (this.dataPtr >= this.program.dataValues.length) {
            throw new BasicError('DATA 資料不足（READ 超出範圍）', line,
              ERR_CODES.OUT_OF_DATA);
          }
          var dataValue = this.program.dataValues[this.dataPtr++];
          if (isStringName(readTarget.name)) {
            this.setTargetValue(readTarget,
              typeof dataValue === 'string' ?
                dataValue : formatNumber(dataValue));
          } else if (typeof dataValue === 'number') {
            this.setTargetValue(readTarget, dataValue);
          } else {
            this.setTargetValue(readTarget, parseNumberPrefix(dataValue));
          }
        }
        return null;
      }

      case 'restore':
        this.dataPtr = this.dataIndexAtOrAfter(stmt.target, line);
        return null;

      case 'randomize': {
        var seed = stmt.expr ?
          Math.floor(Math.abs(toNumber(
            this.evalNode(stmt.expr), line, 'RANDOMIZE 種子'))) :
          (Date.now() & 0x7FFFFFFF);
        this.rng = createRng(seed || 1);
        this.lastRnd = 0;
        return null;
      }

      default:
        return this.execDeviceStatement(stmt, ctx);
    }
  };

  Interpreter.prototype.caseMatches = function (caseNode, value) {
    for (var i = 0; i < caseNode.tests.length; i++) {
      var test = caseNode.tests[i];
      if (test.kind === 'eq') {
        if (compareValues(value, this.evalNode(test.expr),
            caseNode.line) === 0) return true;
      } else if (test.kind === 'range') {
        var lo = this.evalNode(test.lo);
        var hi = this.evalNode(test.hi);
        if (compareValues(value, lo, caseNode.line) >= 0 &&
            compareValues(value, hi, caseNode.line) <= 0) return true;
      } else if (test.kind === 'cmp') {
        var cmp = compareValues(value, this.evalNode(test.expr),
          caseNode.line);
        var ok = test.op === '=' ? cmp === 0 :
          test.op === '<>' ? cmp !== 0 :
          test.op === '<' ? cmp < 0 :
          test.op === '>' ? cmp > 0 :
          test.op === '<=' ? cmp <= 0 : cmp >= 0;
        if (ok) return true;
      }
    }
    return false;
  };

  Interpreter.prototype.popSelect = function (ctx, stmt) {
    var index = stmt.type === 'select' ? stmt.indexInList : stmt.match;
    this.popSelectByIndex(ctx, index);
  };
  Interpreter.prototype.popSelectByIndex = function (ctx, selectIndex) {
    for (var i = this.selectStack.length - 1; i >= 0; i--) {
      if (this.selectStack[i].list === ctx.list &&
          this.selectStack[i].index === selectIndex) {
        this.selectStack.splice(i, 1);
        return;
      }
    }
  };

  /* ---- 裝置陳述式：圖形 / 音效 / 記憶體 ---- */
  Interpreter.prototype.intArgs = function (stmt, what) {
    return stmt.args.map(function (a) {
      return Math.trunc(toNumber(this.evalNode(a), stmt.line, what));
    }, this);
  };

  Interpreter.prototype.normalizeDuty = function (duty) {
    if (duty == null) return 0.5;
    if (duty > 1) {
      var table = [0.125, 0.25, 0.5, 0.75];
      return table[Math.trunc(duty) & 3];
    }
    return clamp(duty, 0, 1);
  };

  Interpreter.prototype.execDeviceStatement = function (stmt) {
    var line = stmt.line;
    var args;
    switch (stmt.type) {
      case 'cls':
        this.printBuffer = '';
        this.cursor = { x: 0, y: 0 };
        this.callEnv('cls', []);
        return null;

      case 'color':
        args = this.intArgs(stmt, 'COLOR');
        this.currentColor = args[0] & 0x3F;
        if (args.length > 1) this.bgColor = args[1] & 0x3F;
        this.drawState.color = this.currentColor;
        this.callEnv('color', [this.currentColor, this.bgColor]);
        return null;

      case 'locate':
        args = this.intArgs(stmt, 'LOCATE');
        this.cursor.x = clamp(args[0], 0, MAP_W - 1);
        this.cursor.y = clamp(args[1], 0, MAP_H - 1);
        this.callEnv('locate', [this.cursor.x, this.cursor.y]);
        return null;

      case 'plot':
        args = this.intArgs(stmt, 'PLOT');
        this.callEnv('plot', [args[0], args[1],
          args.length > 2 ? args[2] & 0x3F : this.currentColor]);
        return null;

      case 'line':
        args = this.intArgs(stmt, 'LINE');
        this.callEnv('line', [args[0], args[1], args[2], args[3],
          args.length > 4 ? args[4] & 0x3F : this.currentColor]);
        return null;

      case 'rect':
        args = this.intArgs(stmt, 'RECT');
        this.callEnv('rect', [args[0], args[1], args[2], args[3],
          args.length > 4 ? args[4] & 0x3F : this.currentColor,
          args.length > 5 ? !!args[5] : false]);
        return null;

      case 'circle':
        args = this.intArgs(stmt, 'CIRCLE');
        if (args[2] < 0) throw argumentError('CIRCLE 半徑不能為負數', line);
        this.callEnv('circle', [args[0], args[1], args[2],
          args.length > 3 ? args[3] & 0x3F : this.currentColor,
          args.length > 4 ? !!args[4] : false]);
        return null;

      case 'text': {
        var tx = Math.trunc(toNumber(this.evalNode(stmt.args[0]), line, 'TEXT'));
        var ty = Math.trunc(toNumber(this.evalNode(stmt.args[1]), line, 'TEXT'));
        var textValue = this.evalNode(stmt.args[2]);
        var text = typeof textValue === 'string' ?
          textValue : formatNumber(textValue);
        var palette = stmt.args.length > 3 ?
          Math.trunc(toNumber(this.evalNode(stmt.args[3]), line, 'TEXT')) & 7 :
          this.currentPalette;
        this.callEnv('textAt', [tx, ty, text, palette]);
        return null;
      }

      case 'tile':
        args = this.intArgs(stmt, 'TILE');
        this.callEnv('setTile', [args[0], args[1], args[2] & 0xFF,
          args.length > 3 ? args[3] & 7 : this.currentPalette]);
        return null;

      case 'sprite':
        args = this.intArgs(stmt, 'SPRITE');
        if (args[0] < 0 || args[0] >= SPRITE_COUNT) {
          throw argumentError('SPRITE 編號必須在 0-' +
            (SPRITE_COUNT - 1) + ' 之間', line);
        }
        this.callEnv('setSprite', [args[0], args[1], args[2],
          args[3] & 0xFF, args.length > 4 ? args[4] & 0xFF : 0]);
        return null;

      case 'scroll':
        args = this.intArgs(stmt, 'SCROLL');
        this.callEnv('scroll', [args[0], args[1]]);
        return null;

      case 'palette':
        args = this.intArgs(stmt, 'PALETTE');
        if (args[0] < 0 || args[0] > 31) {
          throw argumentError('PALETTE 索引必須在 0-31 之間', line);
        }
        this.callEnv('palette', [args[0], args[1] & 0x3F]);
        return null;

      case 'sound': {
        var soundArgs = stmt.args.map(function (a) {
          return toNumber(this.evalNode(a), line, 'SOUND');
        }, this);
        var channel = Math.trunc(soundArgs[0]);
        if (channel < 0 || channel > 3) {
          throw argumentError('SOUND 聲道必須在 0-3 之間', line);
        }
        this.callEnv('sound', [channel,
          Math.max(0, soundArgs[1]),
          clamp(Math.trunc(soundArgs[2]), 0, 15),
          this.normalizeDuty(soundArgs.length > 3 ? soundArgs[3] : null)]);
        return null;
      }

      case 'noise':
        args = this.intArgs(stmt, 'NOISE');
        this.callEnv('noise', [clamp(args[0], 0, 15)]);
        return null;

      case 'note': {
        args = this.intArgs(stmt, 'NOTE');
        this.playNote(args[0], args[1], clamp(args[2], 0, 15),
          args.length > 3 ? Math.max(0, args[3]) : 0, line);
        return null;
      }

      case 'play': {
        var channel2 = 0;
        var mml;
        if (stmt.args.length === 2) {
          channel2 = Math.trunc(toNumber(
            this.evalNode(stmt.args[0]), line, 'PLAY 聲道'));
          mml = toStringValue(this.evalNode(stmt.args[1]), line, 'PLAY');
        } else {
          mml = toStringValue(this.evalNode(stmt.args[0]), line, 'PLAY');
        }
        this.playMml(channel2, mml, line);
        return null;
      }

      case 'draw': {
        var drawText = toStringValue(
          this.evalNode(stmt.args[0]), line, 'DRAW');
        this.execDraw(drawText, line);
        return null;
      }

      case 'beep':
        this.callEnv('sound', [0, 880, 12, 0.5]);
        this.waitFrames(6);
        this.callEnv('sound', [0, 0, 0, 0.5]);
        return null;

      case 'wait': {
        var frames = toNumber(this.evalNode(stmt.expr), line, 'WAIT');
        this.waitFrames(frames);
        return null;
      }

      case 'poke':
        args = this.intArgs(stmt, 'POKE');
        this.pokeByte(args[0], args[1]);
        return null;

      case 'poke16':
        args = this.intArgs(stmt, 'POKE16');
        this.pokeByte(args[0], args[1] & 0xFF);
        this.pokeByte(args[0] + 1, (args[1] >> 8) & 0xFF);
        return null;

      default:
        throw syntaxError('未實作的陳述式「' + stmt.type + '」', line);
    }
  };

  Interpreter.prototype.playNote = function (channel, midi, vol, frames, line) {
    if (channel < 0 || channel > 3) {
      throw argumentError('聲道必須在 0-3 之間', line);
    }
    var freq = 440 * Math.pow(2, (midi - 69) / 12);
    if (typeof this.env.musicNote === 'function') {
      this.callEnv('musicNote', [channel, midi, freq, vol, frames]);
    } else {
      this.callEnv('sound', [channel, freq, vol, 0.5]);
    }
    if (frames > 0) this.waitFrames(frames);
  };

  /* MML 播放：T 速度、O 八度、L 預設音長、> < 八度升降、
   * A-G 音名（#/+ 升、- 降）、數字音長、. 附點、R/P 休止、V 音量 */
  Interpreter.prototype.playMml = function (channel, mml, line) {
    if (channel < 0 || channel > 3) {
      throw argumentError('PLAY 聲道必須在 0-3 之間', line);
    }
    var semitones = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
    var octave = 4;
    var defaultLength = 4;
    var tempo = 120;
    var volume = 12;
    var i = 0;
    var text = mml.toUpperCase();
    function readNumber() {
      var start = i;
      while (i < text.length && isDigit(text.charAt(i))) i++;
      if (start === i) return null;
      return parseInt(text.slice(start, i), 10);
    }
    function durationFrames(length, dots) {
      var beats = 4 / length;
      var factor = 1;
      var add = 0.5;
      for (var d = 0; d < dots; d++) { factor += add; add /= 2; }
      return Math.max(1, Math.round(beats * factor * (60 / tempo) * FPS));
    }
    while (i < text.length) {
      var ch = text.charAt(i);
      i++;
      if (ch === ' ' || ch === '\t') continue;
      if (ch === 'T') {
        var t = readNumber();
        if (t != null && t > 0) tempo = t;
        continue;
      }
      if (ch === 'O') {
        var o = readNumber();
        if (o != null) octave = clamp(o, 0, 8);
        continue;
      }
      if (ch === 'L') {
        var l = readNumber();
        if (l != null && l > 0) defaultLength = l;
        continue;
      }
      if (ch === 'V') {
        var v = readNumber();
        if (v != null) volume = clamp(v, 0, 15);
        continue;
      }
      if (ch === '>') { octave = Math.min(8, octave + 1); continue; }
      if (ch === '<') { octave = Math.max(0, octave - 1); continue; }
      if (ch === 'R' || ch === 'P') {
        var restLen = readNumber() || defaultLength;
        var restDots = 0;
        while (text.charAt(i) === '.') { restDots++; i++; }
        this.callEnv('sound', [channel, 0, 0, 0.5]);
        this.waitFrames(durationFrames(restLen, restDots));
        continue;
      }
      if (hasOwn(semitones, ch)) {
        var semi = semitones[ch];
        var accidental = text.charAt(i);
        if (accidental === '#' || accidental === '+') { semi++; i++; }
        else if (accidental === '-') { semi--; i++; }
        var noteLen = readNumber() || defaultLength;
        var dots = 0;
        while (text.charAt(i) === '.') { dots++; i++; }
        var midi = (octave + 1) * 12 + semi;
        this.playNote(channel, midi, volume,
          durationFrames(noteLen, dots), line);
        continue;
      }
      throw syntaxError('PLAY MML 無法辨識的字元「' + ch + '」', line);
    }
    this.callEnv('sound', [channel, 0, 0, 0.5]);
  };

  /* DRAW 海龜繪圖（QB 風格子集）：
   * U/D/L/R/E/F/G/H [距離]、M x,y（+/- 開頭為相對）、C 顏色、
   * B 前綴空移、N 前綴不更新位置、S 倍率、A 角度（0-3 旋轉 90 度） */
  Interpreter.prototype.execDraw = function (text, line) {
    var state = this.drawState;
    var dirs = {
      U: [0, -1], D: [0, 1], L: [-1, 0], R: [1, 0],
      E: [1, -1], F: [1, 1], G: [-1, 1], H: [-1, -1]
    };
    var angle = 0;
    var i = 0;
    var upper = text.toUpperCase();
    function readNumber() {
      var start = i;
      if (upper.charAt(i) === '+' || upper.charAt(i) === '-') i++;
      var sawDigit = false;
      while (i < upper.length && isDigit(upper.charAt(i))) {
        i++; sawDigit = true;
      }
      if (!sawDigit) { i = start; return null; }
      return parseInt(upper.slice(start, i), 10);
    }
    function rotate(dx, dy) {
      for (var r = 0; r < angle; r++) {
        var tmp = dx;
        dx = -dy;
        dy = tmp;
      }
      return [dx, dy];
    }
    while (i < upper.length) {
      var ch = upper.charAt(i);
      if (ch === ' ' || ch === ';') { i++; continue; }
      var blank = false;
      var noUpdate = false;
      if (ch === 'B') { blank = true; i++; ch = upper.charAt(i); }
      if (ch === 'N') { noUpdate = true; i++; ch = upper.charAt(i); }
      if (hasOwn(dirs, ch)) {
        i++;
        var dist = readNumber();
        if (dist == null) dist = 1;
        var vec = rotate(dirs[ch][0], dirs[ch][1]);
        var nx = state.x + vec[0] * dist * state.scale;
        var ny = state.y + vec[1] * dist * state.scale;
        if (!blank) {
          this.callEnv('line', [Math.round(state.x), Math.round(state.y),
            Math.round(nx), Math.round(ny), state.color]);
        }
        if (!noUpdate) { state.x = nx; state.y = ny; }
        continue;
      }
      if (ch === 'M') {
        i++;
        var mxText = upper.slice(i);
        var relative = mxText.charAt(0) === '+' || mxText.charAt(0) === '-';
        var mx = readNumber();
        if (mx == null || upper.charAt(i) !== ',') {
          throw syntaxError('DRAW M 需要 x,y 座標', line);
        }
        i++;
        var my = readNumber();
        if (my == null) throw syntaxError('DRAW M 需要 x,y 座標', line);
        var tx = relative ? state.x + mx : mx;
        var ty = relative ? state.y + my : my;
        if (!blank) {
          this.callEnv('line', [Math.round(state.x), Math.round(state.y),
            Math.round(tx), Math.round(ty), state.color]);
        }
        if (!noUpdate) { state.x = tx; state.y = ty; }
        continue;
      }
      if (ch === 'C') {
        i++;
        var color = readNumber();
        if (color == null) throw syntaxError('DRAW C 需要顏色編號', line);
        state.color = color & 0x3F;
        this.currentColor = state.color;
        continue;
      }
      if (ch === 'S') {
        i++;
        var scale = readNumber();
        if (scale == null || scale <= 0) {
          throw syntaxError('DRAW S 需要正整數倍率', line);
        }
        state.scale = scale;
        continue;
      }
      if (ch === 'A') {
        i++;
        var a = readNumber();
        if (a == null) throw syntaxError('DRAW A 需要角度 0-3', line);
        angle = ((a % 4) + 4) % 4;
        continue;
      }
      throw syntaxError('DRAW 無法辨識的指令「' + ch + '」', line);
    }
  };

  /* ---------------- 執行迴圈 ---------------- */
  Interpreter.prototype.runProgram = function (program) {
    this.program = program;
    this.dataPtr = 0;
    this.steps = 0;
    this.stopped = false;
    this.forStack = [];
    this.selectStack = [];
    this.inErrorHandler = false;
    // DEF FN 先行註冊，讓呼叫出現在定義行之前也能運作
    program.stmts.forEach(function (stmt) {
      if (stmt.type === 'defFn') {
        this.userFns[stmt.name] = {
          params: stmt.params.slice(), expr: stmt.expr
        };
      }
    }, this);
    this._stack = [{ list: program.stmts, index: 0, kind: 'main' }];
    this._jumpEntry = null;
    var error = null;
    try {
      while (this._stack.length) {
        var ctx = this._stack[this._stack.length - 1];
        if (ctx.index >= ctx.list.length) {
          this._stack.pop();
          continue;
        }
        var stmt = ctx.list[ctx.index];
        var stmtIndex = ctx.index;
        ctx.index++;
        if (ctx.list === program.stmts) this.currentPc = stmtIndex;
        this.currentLine = stmt.line;
        this.steps++;
        var enteredViaJump = !!(this._jumpEntry &&
          this._jumpEntry.list === ctx.list &&
          this._jumpEntry.index === stmtIndex);
        this._jumpEntry = null;
        var retryPc = ctx.list === program.stmts ?
          stmtIndex : this.currentPc;
        var resumePc = ctx.list === program.stmts ?
          ctx.index : this.currentPc + 1;
        try {
          if (this.steps > this.stepLimit) {
            throw new BasicError('超過執行步數上限（' + this.stepLimit +
              '），可能有無窮迴圈', stmt.line, ERR_CODES.STEP_LIMIT);
          }
          var action = this.execStatement(stmt, ctx, enteredViaJump);
          if (action && action.jump != null) {
            ctx.index = action.jump;
            if (action.viaJump) {
              this._jumpEntry = { list: ctx.list, index: action.jump };
            }
          }
        } catch (err) {
          if (err instanceof ControlSignal) throw err;
          if (!(err instanceof BasicError)) throw err;
          this.errCode = err.code;
          this.errLine = err.line != null ? err.line : stmt.line;
          var canTrap = this.errorHandler && !this.inErrorHandler &&
            err.code !== ERR_CODES.STEP_LIMIT;
          if (!canTrap) throw err;
          this.errorRetryPc = retryPc;
          this.errorResumePc = resumePc;
          if (this.errorHandler.mode === 'resumeNext') {
            this._stack = [{
              list: program.stmts, index: resumePc, kind: 'main'
            }];
            this.forStack = this.forStack.filter(function (f) {
              return f.list === program.stmts && f.nextIndex >= resumePc;
            });
          } else {
            var handlerPc = this.resolveTarget(
              this.errorHandler.target, stmt.line);
            this.inErrorHandler = true;
            this._stack = [{
              list: program.stmts, index: handlerPc, kind: 'main'
            }];
          }
        }
      }
    } catch (err2) {
      if (err2 instanceof ControlSignal) {
        if (err2.kind === 'stop') this.stopped = true;
      } else if (err2 instanceof BasicError) {
        error = err2;
        this.errCode = err2.code;
        if (err2.line != null) this.errLine = err2.line;
      } else {
        throw err2;
      }
    }
    this.flushPrintBuffer();
    return error;
  };

  Interpreter.prototype.loadProgram = function (source) {
    try {
      this.program = parseProgram(source);
      this.dataPtr = 0;
      return {
        ok: true,
        lines: this.program.lines.length,
        statements: this.program.stmts.length,
        error: null
      };
    } catch (err) {
      if (err instanceof BasicError) {
        return {
          ok: false, lines: 0, statements: 0,
          error: { line: err.line, msg: err.message, code: err.code }
        };
      }
      throw err;
    }
  };

  Interpreter.prototype.listProgram = function () {
    if (!this.program) return '';
    return this.program.lines.map(function (line) {
      return (line.lineNo != null ? line.lineNo + ' ' : '') + line.text;
    }).join('\n');
  };

  Interpreter.prototype.variablesSnapshot = function () {
    var snapshot = {};
    for (var name in this.vars) snapshot[name] = this.vars[name];
    var arrays = {};
    for (var arrName in this.arrays) {
      var arr = this.arrays[arrName];
      arrays[arrName] = {
        dims: arr.upperBounds.slice(),
        values: arr.data.slice()
      };
    }
    snapshot._arrays = arrays;
    return snapshot;
  };

  /* run(source)：行號程式依行號排序執行；無行號（或混合）依
   * 原始碼順序執行，行號與標籤仍可作 GOTO 目標。
   * 回傳 {ok, output, error:{line,msg,code}|null, steps, stopped, frames} */
  Interpreter.prototype.run = function (source) {
    var program;
    try {
      program = parseProgram(source);
    } catch (err) {
      if (err instanceof BasicError) {
        this.errCode = err.code;
        this.errLine = err.line || 0;
        return {
          ok: false, output: this.output.slice(),
          error: { line: err.line, msg: err.message, code: err.code },
          steps: 0, stopped: false, frames: this.virtualFrames
        };
      }
      throw err;
    }
    var startOutput = this.output.length;
    var error = this.runProgram(program);
    return {
      ok: !error,
      output: this.output.slice(startOutput),
      error: error ? {
        line: error.line, msg: error.message, code: error.code
      } : null,
      steps: this.steps,
      stopped: this.stopped,
      frames: this.virtualFrames
    };
  };

  /* 執行已載入程式（loadProgram 後使用） */
  Interpreter.prototype.runLoaded = function () {
    if (!this.program) {
      return {
        ok: false, output: [],
        error: { line: null, msg: '尚未載入程式', code: ERR_CODES.SYNTAX },
        steps: 0, stopped: false, frames: this.virtualFrames
      };
    }
    var startOutput = this.output.length;
    var error = this.runProgram(this.program);
    return {
      ok: !error,
      output: this.output.slice(startOutput),
      error: error ? {
        line: error.line, msg: error.message, code: error.code
      } : null,
      steps: this.steps,
      stopped: this.stopped,
      frames: this.virtualFrames
    };
  };

  Interpreter.prototype.evalExpr = function (exprString, vars) {
    if (vars) {
      for (var name in vars) {
        this.setVar(name.toUpperCase(), vars[name], null);
      }
    }
    var expr = parseExpressionString(exprString);
    return this.evalNode(expr);
  };

  Interpreter.prototype.getVariable = function (name) {
    return this.getVar(String(name).toUpperCase());
  };
  Interpreter.prototype.setVariable = function (name, value) {
    return this.setVar(String(name).toUpperCase(), value, null);
  };

  Interpreter.prototype.variables = Interpreter.prototype.variablesSnapshot;
  Interpreter.prototype.snapshot = Interpreter.prototype.variablesSnapshot;
  Interpreter.prototype.getVariables = Interpreter.prototype.variablesSnapshot;

  /* ---------------- 範例程式 ----------------
   * 全部可在預設環境無頭執行並在有限步數內結束；
   * 猜數字範例使用 INPUT，無輸入時猜 10 次後公布答案。 */
  var EXAMPLES = [
    {
      title: '你好，KC-8',
      desc: 'PRINT、FOR 迴圈與 TEXT 文字輸出入門',
      source: [
        '10 REM 你好 KC-8',
        '20 CLS',
        '30 COLOR 0x30, 0x0F',
        '40 PRINT "HELLO, WHISKYBOSS KC-8!"',
        '50 FOR I = 1 TO 5',
        '60   PRINT "COUNT "; I; "  SQUARE "; I * I',
        '70 NEXT I',
        '80 TEXT 2, 10, "BASIC READY", 0',
        '90 PRINT "DONE"',
        '100 END'
      ].join('\n')
    },
    {
      title: '星空',
      desc: 'RND 隨機星點與 PLOT 像素繪圖',
      source: [
        'REM 星空：200 顆隨機星星',
        'RANDOMIZE 42',
        'CLS',
        'FOR I = 1 TO 200',
        '  C = 0x10 + RND(4) * 0x10',
        '  PLOT RND(256), RND(240), C',
        'NEXT I',
        'FOR I = 1 TO 20',
        '  X = RND(256) : Y = RND(240)',
        '  PLOT X, Y, 0x30',
        '  PLOT X + 1, Y, 0x30',
        '  PLOT X, Y + 1, 0x30',
        'NEXT I',
        'TEXT 9, 2, "STARFIELD", 0',
        'PRINT "200 STARS PLOTTED"',
        'END'
      ].join('\n')
    },
    {
      title: '彈跳球',
      desc: 'CIRCLE、碰撞反彈與 WAIT 幀同步（120 幀）',
      source: [
        'REM 彈跳球',
        'X = 40 : Y = 40 : VX = 3 : VY = 2',
        'FOR FRAME = 1 TO 120',
        '  CLS',
        '  RECT 0, 0, 256, 240, 0x11, 0',
        '  CIRCLE X, Y, 10, 0x27, 1',
        '  CIRCLE X - 3, Y - 3, 3, 0x30, 1',
        '  X = X + VX : Y = Y + VY',
        '  IF X < 12 OR X > 244 THEN VX = -VX',
        '  IF Y < 12 OR Y > 228 THEN VY = -VY',
        '  WAIT 1',
        'NEXT FRAME',
        'PRINT "BALL FINISHED AT "; X; ","; Y',
        'END'
      ].join('\n')
    },
    {
      title: '音樂音階',
      desc: 'DATA/READ 音高表、NOTE 與 PLAY MML 旋律',
      source: [
        '10 REM 音樂音階',
        '20 PRINT "C MAJOR SCALE"',
        '30 FOR I = 1 TO 8',
        '40   READ N',
        '50   NOTE 0, N, 12, 12',
        '60   PRINT "MIDI "; N',
        '70 NEXT I',
        '80 PLAY 1, "T140 O5 L8 C E G > C < G E C4"',
        '90 SOUND 0, 0, 0, 0.5',
        '100 PRINT "SONG DONE"',
        '110 END',
        '120 DATA 60, 62, 64, 65, 67, 69, 71, 72'
      ].join('\n')
    },
    {
      title: '猜數字',
      desc: 'INPUT 互動遊戲：1-100 猜數字，最多 10 次',
      source: [
        'REM 猜數字遊戲',
        'RANDOMIZE 7',
        'TARGET = INT(RND(1) * 100) + 1',
        'PRINT "GUESS A NUMBER 1-100"',
        'FOR TRY = 1 TO 10',
        '  INPUT "YOUR GUESS"; GUESS',
        '  IF GUESS = TARGET THEN PRINT "CORRECT IN "; TRY; " TRIES!": GOTO DONE',
        '  IF GUESS < TARGET THEN PRINT "TOO SMALL" ELSE PRINT "TOO BIG"',
        'NEXT TRY',
        'PRINT "OUT OF TRIES. ANSWER WAS "; TARGET',
        'DONE:',
        'PRINT "GAME OVER"',
        'END'
      ].join('\n')
    },
    {
      title: '正弦波與 Mandelbrot',
      desc: 'SIN 像素繪圖加上 ASCII Mandelbrot 集合',
      source: [
        'REM 正弦波',
        'CLS',
        'FOR X = 0 TO 255',
        '  Y = 60 + SIN(X / 16) * 45',
        '  PLOT X, Y, 0x2A',
        '  PLOT X, 60, 0x10',
        'NEXT X',
        'PRINT "MANDELBROT:"',
        'FOR PY = 0 TO 14',
        '  FOR PX = 0 TO 49',
        '    CX = -2 + PX * 0.06',
        '    CY = -1 + PY * 0.13',
        '    X = 0 : Y = 0 : N = 0',
        '    WHILE N < 20 AND X * X + Y * Y < 4',
        '      XT = X * X - Y * Y + CX',
        '      Y = 2 * X * Y + CY',
        '      X = XT : N = N + 1',
        '    WEND',
        '    IF N >= 20 THEN PRINT "#"; ELSE PRINT ".";',
        '  NEXT PX',
        '  PRINT',
        'NEXT PY',
        'END'
      ].join('\n')
    },
    {
      title: '精靈巡邏',
      desc: 'PALETTE、TILE 地面與 SPRITE 移動（90 幀）',
      source: [
        'REM 精靈巡邏',
        'CLS',
        'PALETTE 16, 0x0F',
        'PALETTE 17, 0x16',
        'PALETTE 18, 0x27',
        'PALETTE 19, 0x30',
        'FOR TX = 0 TO 31',
        '  TILE TX, 28, 0xFF, 0',
        '  TILE TX, 29, 0xFF, 0',
        'NEXT TX',
        'TEXT 2, 2, "SPRITE PATROL", 1',
        'FOR FRAME = 0 TO 89',
        '  X = 16 + FRAME * 2',
        '  Y = 200 + SIN(FRAME / 6) * 12',
        '  SPRITE 0, X, Y, 0x41, 0',
        '  SPRITE 1, 240 - FRAME * 2, 40, 0x42, 1',
        '  WAIT 1',
        'NEXT FRAME',
        'PRINT "PATROL COMPLETE"',
        'END'
      ].join('\n')
    },
    {
      title: '資料圖案與函數',
      desc: 'DEF FN、字串函數、陣列與 SELECT CASE 綜合示範',
      source: [
        '10 REM 綜合示範',
        '20 DEF FNDOUBLE(X) = X * 2',
        '30 DIM SCORES(4)',
        '40 FOR I = 0 TO 4',
        '50   READ SCORES(I)',
        '60 NEXT I',
        '70 TOTAL = 0',
        '80 FOR I = 0 TO UBOUND(SCORES)',
        '90   TOTAL = TOTAL + FNDOUBLE(SCORES(I))',
        '100 NEXT I',
        '110 PRINT "TOTAL="; TOTAL; " AVG="; TOTAL / 10',
        '120 NAME$ = "kavalan"',
        '130 PRINT UPPER$(LEFT$(NAME$, 1)); MID$(NAME$, 2); " HEX="; HEX$(255, 4)',
        '140 GRADE = TOTAL \\ 20',
        '150 SELECT CASE GRADE',
        '160   CASE IS >= 4',
        '170     PRINT "GRADE A"',
        '180   CASE 2 TO 3',
        '190     PRINT "GRADE B"',
        '200   CASE ELSE',
        '210     PRINT "GRADE C"',
        '220 END SELECT',
        '230 END',
        '240 DATA 10, 20, 30, 25, 15'
      ].join('\n')
    }
  ];

  /* ---------------- 說明與關鍵字 ---------------- */
  function helpEntries() {
    var entries = [];
    STATEMENT_DEFS.forEach(function (def) {
      entries.push({
        name: def.name, syntax: def.syntax, desc: def.desc, cat: def.cat
      });
    });
    FUNCTION_DEFS.forEach(function (def) {
      entries.push({
        name: def.name, syntax: def.syntax, desc: def.desc, cat: def.cat
      });
    });
    OPERATOR_DEFS.forEach(function (def) {
      entries.push({
        name: def.name, syntax: def.syntax, desc: def.desc, cat: def.cat
      });
    });
    return entries;
  }

  function keywordList() {
    var seen = {};
    var list = [];
    function add(word) {
      if (word && !seen[word]) { seen[word] = true; list.push(word); }
    }
    STATEMENT_DEFS.forEach(function (def) {
      add(def.name);
      def.name.split(' ').forEach(add);
    });
    FUNCTION_DEFS.forEach(function (def) { add(def.name); });
    STRUCTURAL_WORDS.forEach(add);
    ['AND', 'OR', 'XOR', 'NOT', 'MOD', 'TRUE', 'FALSE'].forEach(add);
    return list;
  }

  var KEYWORDS = keywordList();
  var KEYWORD_SET = {};
  KEYWORDS.forEach(function (k) { KEYWORD_SET[k] = true; });

  /* ---------------- 原始碼工具（供編輯器 UI） ----------------
   * tokenize：語法醒目提示用；format：關鍵字大寫 + 區塊縮排；
   * renumber：行號重編並同步跳轉目標；lint：靜態檢查。 */
  function classifyToken(tok) {
    if (tok.t === 'num') return 'number';
    if (tok.t === 'str') return 'string';
    if (tok.t === 'comment') return 'comment';
    if (tok.t === 'id') {
      if (FUNCTIONS[tok.v]) return 'function';
      if (KEYWORD_SET[tok.v]) return 'keyword';
      return 'identifier';
    }
    return 'operator';
  }

  function tokenizeSource(source) {
    var out = [];
    var rawLines = splitSourceLines(source);
    rawLines.forEach(function (rawLine, lineIdx) {
      var extracted = extractLineNumber(rawLine);
      if (extracted.lineNo != null) {
        out.push({
          type: 'lineNumber', value: String(extracted.lineNo),
          line: lineIdx + 1, col: 1
        });
      }
      var tokens;
      try {
        tokens = tokenizeLine(extracted.text, lineIdx + 1);
      } catch (err) {
        out.push({
          type: 'error', value: extracted.text.trim(),
          line: lineIdx + 1, col: 1
        });
        return;
      }
      tokens.forEach(function (tok) {
        if (tok.t === 'eof') return;
        out.push({
          type: classifyToken(tok),
          value: tok.t === 'id' ? tok.v :
            (tok.t === 'str' ? tok.raw : String(tok.raw)),
          line: lineIdx + 1,
          col: tok.col
        });
      });
    });
    return out;
  }

  function rebuildLine(tokens) {
    var out = '';
    var prev = null;
    tokens.forEach(function (tok) {
      if (tok.t === 'eof') return;
      var text;
      if (tok.t === 'str') text = tok.raw;
      else if (tok.t === 'comment') text = tok.v;
      else if (tok.t === 'id') text = tok.v;
      else text = String(tok.raw);
      var noSpaceBefore = !prev ||
        text === ',' || text === ';' || text === ')' || text === ':' ||
        prev === '(';
      if (!noSpaceBefore) out += ' ';
      out += text;
      prev = text;
    });
    return out;
  }

  function formatSource(source, options) {
    options = options || {};
    var indentUnit = options.indent || '  ';
    var depth = 0;
    var rawLines = splitSourceLines(source);
    var outLines = rawLines.map(function (rawLine) {
      if (!rawLine.trim()) return '';
      var extracted = extractLineNumber(rawLine);
      var text = extracted.text.trim();
      var tokens;
      try {
        tokens = tokenizeLine(text, null);
      } catch (err) {
        return rawLine.trim();
      }
      var words = tokens.filter(function (t) { return t.t === 'id'; })
        .map(function (t) { return t.v; });
      var first = words[0] || '';
      var second = words[1] || '';
      var dedentFirst = ['NEXT', 'WEND', 'LOOP', 'ELSE', 'ELSEIF', 'CASE']
        .indexOf(first) >= 0 ||
        (first === 'END' && (second === 'IF' || second === 'SELECT'));
      if (dedentFirst) depth = Math.max(0, depth - 1);
      var rebuilt = rebuildLine(tokens);
      var prefix = extracted.lineNo != null ? extracted.lineNo + ' ' : '';
      var line = prefix + repeatString(indentUnit, depth) + rebuilt;
      var opensBlock = ['FOR', 'WHILE', 'DO', 'SELECT', 'CASE', 'ELSE',
        'ELSEIF'].indexOf(first) >= 0 ||
        (first === 'IF' && /THEN\s*$/.test(rebuilt));
      if (opensBlock) depth++;
      return line;
    });
    return outLines.join('\n');
  }

  function renumberSource(source, start, step) {
    start = start == null ? 10 : start;
    step = step == null ? 10 : step;
    var rawLines = splitSourceLines(source);
    var parsed = rawLines.map(function (rawLine, idx) {
      return { raw: rawLine, extracted: extractLineNumber(rawLine), idx: idx };
    });
    var mapping = {};
    var nextNo = start;
    parsed.forEach(function (entry) {
      if (entry.extracted.lineNo != null) {
        mapping[entry.extracted.lineNo] = nextNo;
        entry.newNo = nextNo;
        nextNo += step;
      }
    });
    return parsed.map(function (entry) {
      if (!entry.raw.trim()) return '';
      var text = entry.extracted.text.trim();
      var tokens;
      try {
        tokens = tokenizeLine(text, null);
      } catch (err) {
        return entry.raw.trim();
      }
      var expectTarget = false;
      var rebuiltTokens = tokens.map(function (tok) {
        var copy = { t: tok.t, v: tok.v, raw: tok.raw, col: tok.col };
        if (tok.t === 'id' &&
            ['GOTO', 'GOSUB', 'THEN', 'ELSE', 'RESTORE', 'RESUME']
              .indexOf(tok.v) >= 0) {
          expectTarget = true;
        } else if (expectTarget && tok.t === 'num') {
          if (mapping[tok.v] != null) copy.raw = String(mapping[tok.v]);
          // ON ... GOTO 1,2,3 的後續目標由逗號延續
        } else if (expectTarget && tok.t === 'op' && tok.v === ',') {
          // 保持 expectTarget
        } else if (tok.t !== 'op' || tok.v !== ',') {
          if (!(expectTarget && tok.t === 'num')) expectTarget = false;
        }
        return copy;
      });
      var prefix = entry.newNo != null ? entry.newNo + ' ' : '';
      return prefix + rebuildLine(rebuiltTokens);
    }).join('\n');
  }

  function walkStatements(stmts, fn) {
    stmts.forEach(function (stmt) {
      fn(stmt);
      if (stmt.type === 'if') {
        walkStatements(stmt.then, fn);
        walkStatements(stmt.else, fn);
      }
    });
  }

  function walkExpr(node, fn) {
    if (!node || typeof node !== 'object') return;
    fn(node);
    ['left', 'right', 'expr', 'cond', 'start', 'end', 'step', 'format']
      .forEach(function (key) {
        if (node[key]) walkExpr(node[key], fn);
      });
    ['args', 'values'].forEach(function (key) {
      if (Array.isArray(node[key])) {
        node[key].forEach(function (child) { walkExpr(child, fn); });
      }
    });
    if (Array.isArray(node.items)) {
      node.items.forEach(function (item) { walkExpr(item.expr, fn); });
    }
    if (node.target && node.target.args) {
      node.target.args.forEach(function (child) { walkExpr(child, fn); });
    }
    if (Array.isArray(node.decls)) {
      node.decls.forEach(function (decl) {
        decl.dims.forEach(function (child) { walkExpr(child, fn); });
      });
    }
    if (Array.isArray(node.tests)) {
      node.tests.forEach(function (test) {
        walkExpr(test.expr, fn);
        walkExpr(test.lo, fn);
        walkExpr(test.hi, fn);
      });
    }
  }

  function lintSource(source) {
    var issues = [];
    var program;
    try {
      program = parseProgram(source);
    } catch (err) {
      if (err instanceof BasicError) {
        return [{ line: err.line, severity: 'error', msg: err.message }];
      }
      throw err;
    }
    splitSourceLines(source).forEach(function (rawLine, idx) {
      if (rawLine.length > 120) {
        issues.push({
          line: idx + 1, severity: 'warning',
          msg: '此行超過 120 字元，建議拆行'
        });
      }
    });
    var dimmedArrays = {};
    var definedFns = {};
    var usedLabels = {};
    var readCount = 0;
    walkStatements(program.stmts, function (stmt) {
      if (stmt.type === 'dim') {
        stmt.decls.forEach(function (d) { dimmedArrays[d.name] = true; });
      }
      if (stmt.type === 'defFn') definedFns[stmt.name] = true;
      if (stmt.type === 'read') readCount += stmt.targets.length;
      var targets = [];
      if (stmt.target && stmt.target.lineNo != null) targets.push(stmt.target);
      if (stmt.target && stmt.target.label) targets.push(stmt.target);
      if (Array.isArray(stmt.targets)) targets = targets.concat(stmt.targets);
      targets.forEach(function (target) {
        if (target.lineNo != null && !(target.lineNo in program.lineMap)) {
          issues.push({
            line: stmt.line, severity: 'error',
            msg: '跳轉到不存在的行號 ' + target.lineNo
          });
        }
        if (target.label) {
          usedLabels[target.label] = true;
          if (!(target.label in program.labelMap)) {
            issues.push({
              line: stmt.line, severity: 'error',
              msg: '跳轉到不存在的標籤「' + target.label + '」'
            });
          }
        }
      });
      walkExpr(stmt, function (node) {
        if (node.kind === 'call' && !FUNCTIONS[node.name] &&
            !definedFns[node.name] && !dimmedArrays[node.name] &&
            node.name.indexOf('FN') !== 0) {
          issues.push({
            line: node.line, severity: 'warning',
            msg: '「' + node.name + '」不是內建函數，將視為陣列存取'
          });
        }
      });
    });
    Object.keys(program.labelMap).forEach(function (label) {
      if (!usedLabels[label]) {
        issues.push({
          line: null, severity: 'warning',
          msg: '標籤「' + label + '」從未被使用'
        });
      }
    });
    if (readCount > program.dataValues.length) {
      issues.push({
        line: null, severity: 'warning',
        msg: 'READ 共需 ' + readCount + ' 個值，但 DATA 只有 ' +
          program.dataValues.length + ' 個（迴圈外可能不足）'
      });
    }
    return issues;
  }

  /* ---------------- 公開 API ---------------- */
  var BASIC = {
    VERSION: '1.0.0',
    create: function (env) {
      return new Interpreter(env || {});
    },
    EXAMPLES: EXAMPLES,
    KEYWORDS: KEYWORDS,
    help: helpEntries,
    tokenize: tokenizeSource,
    format: formatSource,
    renumber: renumberSource,
    lint: lintSource,
    ERR_CODES: ERR_CODES,
    _parseProgram: parseProgram,
    _Interpreter: Interpreter,
    _statementNames: STATEMENT_NAMES.slice(),
    _functionNames: FUNCTION_DEFS.map(function (d) { return d.name; })
  };

  emu.BASIC = BASIC;
})(typeof globalThis !== 'undefined' ? globalThis : this);
