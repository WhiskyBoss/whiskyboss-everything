// WhiskyBoss 主機 KC-8 — 組譯器與反組譯器（emu-asm.js）
// ------------------------------------------------------------
// 本檔提供：
//   emu.assemble(source, opts)        兩階段（多輪收斂）組譯器
//   emu.disassemble(bytes, addr, opts) 反組譯器（可往返組譯）
//   emu.disassembleOne(readFn, addr)   單指令反組譯
//   emu.formatListing(result)          組譯清單格式化
//   emu.ASM_EXAMPLES                   內建範例程式
//
// 重要契約：指令編碼一律在呼叫當下由 emu.OPCODES 推導
// （emu-cpu.js 定義，index = opcode byte，entry 為
//  {mn, mode, cycles, size} 或 null），本檔不寫死任何 opcode
// 位元組，因此 CPU 團隊調整編碼表時組譯器自動跟上。
//
// 語法摘要（完整說明見 emu.ASM_HELP）：
//   註解 ; 或 //；標籤 name:、區域標籤 @name:（隸屬上一個全域標籤）
//   常數 NAME = expr、.define NAME expr
//   數字：十進位、$hex、0xhex、%binary、0bbinary、'c' 字元
//   運算式：+ - * / % << >> & | ^ ~ 一元 -、括號、
//           <expr 取低位元組、>expr 取高位元組、$ = 目前位址
//   定址：#imm、位址（自動選 zero page / absolute）、<addr 強制 zp、
//         >addr / a:addr 強制 absolute、addr,X、addr,Y、
//         (addr,X)、(addr),Y、(addr)（JMP）、A、隱含；分支給標籤/位址
//   指示詞：.org .bank .byte/.db .word/.dw .text .asciiz .fill .res
//           .align .entry .nmi .irq .palette .tile .tileat
//           .macro/.endmacro .rept/.endr .if/.else/.endif
//           .ifdef/.ifndef .define .undef .assert .error .warning .end
// 錯誤訊息為繁體中文，附行號與欄位。
(function (global) {
  'use strict';
  var KOS = global.KOS = global.KOS || {};
  var emu = KOS.emu = KOS.emu || {};

  /* ============================================================
   * 一、基本常數與小工具
   * ============================================================ */

  // 定址模式 -> 指令總長度（opcode 1 byte + operand）
  var MODE_SIZE = {
    imp: 1,   // 隱含            例：NOP
    acc: 1,   // 累加器          例：ASL A
    imm: 2,   // 立即值          例：LDA #$12
    zp: 2,    // zero page       例：LDA $12
    zpx: 2,   // zero page,X     例：LDA $12,X
    zpy: 2,   // zero page,Y     例：LDX $12,Y
    abs: 3,   // absolute        例：LDA $1234
    absx: 3,  // absolute,X      例：LDA $1234,X
    absy: 3,  // absolute,Y      例：LDA $1234,Y
    indx: 2,  // (zero page,X)   例：LDA ($12,X)
    indy: 2,  // (zero page),Y   例：LDA ($12),Y
    ind: 3,   // (absolute)      例：JMP ($1234)
    rel: 2    // 相對分支        例：BNE loop
  };

  // 定址模式中文說明（錯誤訊息與說明文件用）
  var MODE_NAMES_ZH = {
    imp: '隱含定址', acc: '累加器定址', imm: '立即定址',
    zp: 'zero page 定址', zpx: 'zero page,X 定址',
    zpy: 'zero page,Y 定址', abs: 'absolute 定址',
    absx: 'absolute,X 定址', absy: 'absolute,Y 定址',
    indx: '(zero page,X) 間接定址', indy: '(zero page),Y 間接定址',
    ind: '(absolute) 間接定址', rel: '相對分支定址'
  };

  // 位址型 operand 語法 -> 可選模式（zero page 版、absolute 版）
  var ADDR_MODE_PAIRS = {
    addr: ['zp', 'abs'],
    addrX: ['zpx', 'absx'],
    addrY: ['zpy', 'absy']
  };

  var MAX_BANKS = 64;          // .bank 上限，避免誤打造成巨量配置
  var MAX_MACRO_DEPTH = 64;    // 巨集巢狀展開上限
  var MAX_EXPANDED_LINES = 200000;
  var MAX_ASSEMBLY_PASSES = 12;
  var PATTERN_SIZE = 4096;     // 256 圖磚 x 16 bytes

  function isArray(v) { return Array.isArray(v); }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function trim(s) {
    return String(s == null ? '' : s).replace(/^\s+|\s+$/g, '');
  }

  function padRight(s, width) {
    s = String(s);
    while (s.length < width) s += ' ';
    return s;
  }

  function padLeft(s, width) {
    s = String(s);
    while (s.length < width) s = ' ' + s;
    return s;
  }

  // 十六進位格式化（不依賴 emu.hex，核心未載入時也能運作）
  function hexN(v, width) {
    var s = (v >>> 0).toString(16).toUpperCase();
    while (s.length < width) s = '0' + s;
    return s;
  }
  function hex8(v) { return '$' + hexN(v & 0xFF, 2); }
  function hex16(v) { return '$' + hexN(v & 0xFFFF, 4); }

  function clampInt(v, lo, hi) {
    v = Math.floor(v);
    return v < lo ? lo : (v > hi ? hi : v);
  }

  // 組譯錯誤：帶欄位資訊，由上層補上行號
  function AsmError(msg, col) {
    this.message = msg;
    this.col = col || 0;
    this.isAsmError = true;
  }
  AsmError.prototype = Object.create(Error.prototype);
  AsmError.prototype.constructor = AsmError;

  function fail(msg, col) { throw new AsmError(msg, col); }

  // 編輯距離（給「你是不是要打…」建議用）
  function editDistance(a, b) {
    var m = a.length, n = b.length;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= n; j++) prev[j] = j;
    for (i = 1; i <= m; i++) {
      cur[0] = i;
      for (j = 1; j <= n; j++) {
        var cost = a[i - 1] === b[j - 1] ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      var tmp = prev; prev = cur; cur = tmp;
    }
    return prev[n];
  }

  function nearestName(name, candidates) {
    var best = null, bestDist = 3; // 距離 >=3 不建議，避免亂猜
    for (var i = 0; i < candidates.length; i++) {
      var d = editDistance(name.toUpperCase(), String(candidates[i]).toUpperCase());
      if (d < bestDist) { bestDist = d; best = candidates[i]; }
    }
    return best;
  }

  /* ============================================================
   * 二、opcode 表推導（每次呼叫重新建立，永遠跟上 emu.OPCODES）
   * ============================================================ */

  // 回傳 { ok, byMnemonic: {MN: {mode: entry}}, byOpcode, mnemonics, problems }
  // entry 正規化為 {opcode, mn, mode, cycles, size}
  function buildOpcodeIndex() {
    var table = emu.OPCODES;
    var index = {
      ok: false, byMnemonic: {}, byOpcode: table || null,
      mnemonics: [], problems: []
    };
    if (!table || typeof table.length !== 'number') {
      index.problems.push('尚未載入 emu-cpu.js（emu.OPCODES 不存在），無法組譯');
      return index;
    }
    for (var op = 0; op < table.length; op++) {
      var raw = table[op];
      if (!raw) continue;
      var mn = String(raw.mn || '').toUpperCase();
      var mode = String(raw.mode || '');
      if (!mn) {
        index.problems.push('opcode ' + hex8(op) + ' 缺少助記碼 mn');
        continue;
      }
      if (!hasOwn(MODE_SIZE, mode)) {
        index.problems.push('opcode ' + hex8(op) + '（' + mn + '）的定址模式「' +
          mode + '」不在支援清單內');
        continue;
      }
      var size = raw.size != null ? raw.size : MODE_SIZE[mode];
      if (size !== MODE_SIZE[mode]) {
        // 以模式推導長度為準，避免編碼長度與 operand 不一致
        index.problems.push('opcode ' + hex8(op) + '（' + mn + ' ' + mode +
          '）宣告 size=' + size + '，與模式長度 ' + MODE_SIZE[mode] +
          ' 不符，已依模式長度處理');
        size = MODE_SIZE[mode];
      }
      if (!index.byMnemonic[mn]) {
        index.byMnemonic[mn] = {};
        index.mnemonics.push(mn);
      }
      if (index.byMnemonic[mn][mode]) {
        index.problems.push('助記碼 ' + mn + ' 的 ' + mode +
          ' 模式有重複 opcode（' + hex8(index.byMnemonic[mn][mode].opcode) +
          ' 與 ' + hex8(op) + '），採用先出現者');
        continue;
      }
      index.byMnemonic[mn][mode] = {
        opcode: op, mn: mn, mode: mode,
        cycles: raw.cycles != null ? raw.cycles : 0, size: size
      };
    }
    index.mnemonics.sort();
    index.ok = index.mnemonics.length > 0;
    if (!index.ok && !index.problems.length) {
      index.problems.push('emu.OPCODES 是空的，沒有任何指令可用');
    }
    return index;
  }

  // 對外：檢查目前 opcode 表是否完整，給編輯器/測試用
  emu.validateOpcodes = function () {
    var index = buildOpcodeIndex();
    var modeCount = 0;
    index.mnemonics.forEach(function (mn) {
      modeCount += Object.keys(index.byMnemonic[mn]).length;
    });
    return {
      ok: index.ok && index.problems.length === 0,
      mnemonicCount: index.mnemonics.length,
      encodingCount: modeCount,
      mnemonics: index.mnemonics.slice(),
      problems: index.problems.slice()
    };
  };

  // 對外：助記碼 -> 支援模式清單（給自動完成用）
  emu.opcodeModes = function (mnemonic) {
    var index = buildOpcodeIndex();
    var modes = index.byMnemonic[String(mnemonic || '').toUpperCase()];
    return modes ? Object.keys(modes) : [];
  };

  /* ============================================================
   * 三、內建符號（IO 暫存器等；使用者自訂同名符號優先）
   * ============================================================ */

  function buildBuiltins() {
    var b = {};
    // 記憶體映射常數
    b.RAM_START = 0x0000; b.RAM_END = 0x7FFF;
    b.ROM_START = 0x8000; b.ROM_END = 0xBFFF;
    b.PATTERN = 0xC000; b.PATTERN_START = 0xC000;
    b.TILEMAP = 0xD000; b.TILEMAP_START = 0xD000;
    b.PALMAP = 0xD400; b.PALMAP_START = 0xD400;
    b.ATTRMAP = 0xD800; b.ATTRMAP_START = 0xD800;
    b.OAM = 0xE000; b.OAM_START = 0xE000;
    b.PALRAM = 0xE100; b.PALRAM_START = 0xE100;
    // IO 暫存器（若核心有定義，以核心數值為準覆蓋）
    b.PPUCTRL = 0xF000; b.PPUMASK = 0xF001; b.PPUSTATUS = 0xF002;
    b.SCROLLX = 0xF003; b.SCROLLY = 0xF004;
    b.JOYPAD1 = 0xF005; b.JOYPAD2 = 0xF006; b.BANKREG = 0xF007;
    b.FRAMELO = 0xF008; b.FRAMEHI = 0xF009; b.RNGREG = 0xF00A;
    b.SCANLINE = 0xF00B; b.IRQCTRL = 0xF00C;
    b.TIMERLO = 0xF00D; b.TIMERHI = 0xF00E; b.IRQACK = 0xF00F;
    b.SOUND = 0xF010; b.SOUND_START = 0xF010;
    if (emu.IO) {
      Object.keys(emu.IO).forEach(function (k) { b[k] = emu.IO[k]; });
      if (emu.IO.BANK != null) b.BANKREG = emu.IO.BANK;
      if (emu.IO.RNG != null) b.RNGREG = emu.IO.RNG;
    }
    if (emu.MEM) {
      b.RAM_START = emu.MEM.RAM_START; b.RAM_END = emu.MEM.RAM_END;
      b.ROM_START = emu.MEM.ROM_START; b.ROM_END = emu.MEM.ROM_END;
      b.PATTERN = emu.MEM.PATTERN_START;
      b.PATTERN_START = emu.MEM.PATTERN_START;
      b.TILEMAP = emu.MEM.TILEMAP_START;
      b.TILEMAP_START = emu.MEM.TILEMAP_START;
      b.PALMAP = emu.MEM.PALMAP_START;
      b.PALMAP_START = emu.MEM.PALMAP_START;
      b.ATTRMAP = emu.MEM.ATTRMAP_START;
      b.ATTRMAP_START = emu.MEM.ATTRMAP_START;
      b.OAM = emu.MEM.OAM_START; b.OAM_START = emu.MEM.OAM_START;
      b.PALRAM = emu.MEM.PALRAM_START;
      b.PALRAM_START = emu.MEM.PALRAM_START;
    }
    // PPUCTRL / PPUMASK 位元
    b.PPU_NMI = 0x80; b.PPU_SPRITES = 0x40; b.PPU_BG = 0x20;
    b.PPU_SPRITE_8X16 = 0x10; b.PPU_SCANLINE_IRQ = 0x08; b.PPU_BG_BANK = 0x04;
    b.MASK_GRAYSCALE = 0x01; b.MASK_EMPH_R = 0x02;
    b.MASK_EMPH_G = 0x04; b.MASK_EMPH_B = 0x08;
    b.MASK_SHOW_LEFT_BG = 0x10; b.MASK_SHOW_LEFT_SPR = 0x20;
    b.STATUS_VBLANK = 0x80; b.STATUS_SPRITE0 = 0x40; b.STATUS_OVERFLOW = 0x20;
    // 手把位元
    b.JOY_A = 0x01; b.JOY_B = 0x02; b.JOY_SELECT = 0x04; b.JOY_START = 0x08;
    b.JOY_UP = 0x10; b.JOY_DOWN = 0x20; b.JOY_LEFT = 0x40; b.JOY_RIGHT = 0x80;
    // 畫面常數
    b.SCREEN_W = emu.SCREEN_W || 256;
    b.SCREEN_H = emu.SCREEN_H || 240;
    return b;
  }

  emu.ASM_BUILTINS = buildBuiltins();

  /* ============================================================
   * 四、字串與註解處理
   * ============================================================ */

  // 解碼字串跳脫序列內容（不含外層引號）-> 字串
  function decodeEscapes(content) {
    var out = '';
    for (var i = 0; i < content.length; i++) {
      var ch = content[i];
      if (ch !== '\\' || i + 1 >= content.length) { out += ch; continue; }
      var n = content[++i];
      switch (n) {
        case 'n': out += '\n'; break;
        case 'r': out += '\r'; break;
        case 't': out += '\t'; break;
        case '0': out += '\0'; break;
        case '\\': out += '\\'; break;
        case '"': out += '"'; break;
        case "'": out += "'"; break;
        case ';': out += ';'; break;
        case 'x': {
          var hexPart = content.substr(i + 1, 2);
          if (!/^[0-9A-Fa-f]{2}$/.test(hexPart)) {
            fail('字串中的 \\x 跳脫需要兩個十六進位數字', i);
          }
          out += String.fromCharCode(parseInt(hexPart, 16));
          i += 2;
          break;
        }
        default:
          fail('不認識的字串跳脫序列「\\' + n + '」', i);
      }
    }
    return out;
  }

  // 在 text[pos]（必須是 "）解析字串字面值，回傳 {value, end}
  function parseStringAt(text, pos) {
    if (text[pos] !== '"') fail('預期字串（以 " 開頭）', pos);
    var i = pos + 1, raw = '';
    while (i < text.length) {
      var ch = text[i];
      if (ch === '\\' && i + 1 < text.length) {
        raw += ch + text[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') {
        return { value: decodeEscapes(raw), end: i + 1 };
      }
      raw += ch;
      i++;
    }
    fail('字串沒有結束引號', pos);
    return null; // 不會到達
  }

  // 去除行尾註解（; 與 //），保留字串/字元字面值內的內容
  function stripComment(line) {
    var inString = false, inChar = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      if (inString) {
        if (ch === '\\') i++;
        else if (ch === '"') inString = false;
        continue;
      }
      if (inChar) {
        if (ch === '\\') i++;
        else if (ch === "'") inChar = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === "'") {
        // 只有形如 'x' / '\n' 才視為字元字面值，避免把撇號誤判
        if (/^'(\\.|[^'])'/.test(line.substr(i, 4))) inChar = true;
        continue;
      }
      if (ch === ';') return line.slice(0, i);
      if (ch === '/' && line[i + 1] === '/') return line.slice(0, i);
    }
    return line;
  }

  // 處理 /* ... */ 區塊註解（可跨行），保留行數與字串內容
  function stripBlockComments(lines) {
    var inBlock = false;
    return lines.map(function (line) {
      var out = '', inString = false;
      for (var i = 0; i < line.length; i++) {
        var ch = line[i], next = line[i + 1];
        if (inBlock) {
          if (ch === '*' && next === '/') { inBlock = false; i++; }
          continue;
        }
        if (inString) {
          out += ch;
          if (ch === '\\' && i + 1 < line.length) { out += line[++i]; }
          else if (ch === '"') inString = false;
          continue;
        }
        if (ch === '"') { inString = true; out += ch; continue; }
        if (ch === '/' && next === '*') { inBlock = true; i++; continue; }
        if (ch === ';' || (ch === '/' && next === '/')) {
          out += line.slice(i); // 行註解原樣保留，之後再由 stripComment 處理
          break;
        }
        out += ch;
      }
      return out;
    });
  }

  // 以頂層逗號切割（括號/中括號/字串內的逗號不切）
  function splitTopLevel(text) {
    var parts = [], depth = 0, inString = false, inChar = false, start = 0;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (inString) {
        if (ch === '\\') i++;
        else if (ch === '"') inString = false;
        continue;
      }
      if (inChar) {
        if (ch === '\\') i++;
        else if (ch === "'") inChar = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "'" && /^'(\\.|[^'])'/.test(text.substr(i, 4))) inChar = true;
      else if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) {
        parts.push(text.slice(start, i));
        start = i + 1;
      }
    }
    parts.push(text.slice(start));
    return parts;
  }

  // 找出頂層（深度 0）某字元的位置，找不到回傳 -1
  function findTopLevel(text, target) {
    var depth = 0, inString = false, inChar = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (inString) {
        if (ch === '\\') i++;
        else if (ch === '"') inString = false;
        continue;
      }
      if (inChar) {
        if (ch === '\\') i++;
        else if (ch === "'") inChar = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "'" && /^'(\\.|[^'])'/.test(text.substr(i, 4))) inChar = true;
      else if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      else if (ch === target && depth === 0) return i;
    }
    return -1;
  }

  // 只對字串外的部分套用取代函式（巨集區域標籤改名用）
  function mapOutsideStrings(text, fn) {
    var out = '', buf = '', i = 0;
    function flush() { if (buf) { out += fn(buf); buf = ''; } }
    while (i < text.length) {
      var ch = text[i];
      if (ch === '"') {
        flush();
        var j = i + 1;
        while (j < text.length) {
          if (text[j] === '\\') { j += 2; continue; }
          if (text[j] === '"') { j++; break; }
          j++;
        }
        out += text.slice(i, j);
        i = j;
        continue;
      }
      if (ch === ';' || (ch === '/' && text[i + 1] === '/')) {
        flush();
        out += text.slice(i);
        return out;
      }
      buf += ch;
      i++;
    }
    flush();
    return out;
  }

  /* ============================================================
   * 五、運算式：詞法分析
   * 數字：123、$7F、0x7F、%1010、0b1010、'A'、'\n'
   * 符號：name、@local；$（後面不是十六進位數字）= 目前位址
   * 運算子：+ - * / % << >> & | ^ ~ ! < > <= >= == != && || ? :
   * ============================================================ */

  function isDigit(ch) { return ch >= '0' && ch <= '9'; }
  function isHexDigit(ch) {
    return isDigit(ch) || (ch >= 'A' && ch <= 'F') || (ch >= 'a' && ch <= 'f');
  }
  function isIdentStart(ch) {
    return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_';
  }
  function isIdentChar(ch) { return isIdentStart(ch) || isDigit(ch); }

  // token: {type:'num'|'sym'|'local'|'pc'|'op'|'lparen'|'rparen'|'comma', value, col}
  function tokenizeExpr(text) {
    var tokens = [];
    var i = 0;
    // 追蹤「下一個 token 是否應為 operand」，用來區分 %binary 與取餘數、
    // 以及 $hex 與目前位址 $
    function expectOperand() {
      if (!tokens.length) return true;
      var last = tokens[tokens.length - 1];
      return last.type === 'op' || last.type === 'lparen' || last.type === 'comma';
    }
    while (i < text.length) {
      var ch = text[i];
      if (ch === ' ' || ch === '\t' || ch === '\r') { i++; continue; }
      var col = i;

      // $hex 或目前位址 $
      if (ch === '$') {
        if (isHexDigit(text[i + 1] || '')) {
          var j = i + 1, hexStr = '';
          while (j < text.length && (isHexDigit(text[j]) || text[j] === '_')) {
            if (text[j] !== '_') hexStr += text[j];
            j++;
          }
          tokens.push({ type: 'num', value: parseInt(hexStr, 16), col: col });
          i = j;
        } else {
          tokens.push({ type: 'pc', value: '$', col: col });
          i++;
        }
        continue;
      }

      // %binary（operand 位置）或取餘數運算子
      if (ch === '%' && expectOperand() &&
          (text[i + 1] === '0' || text[i + 1] === '1')) {
        var k = i + 1, binStr = '';
        while (k < text.length && (text[k] === '0' || text[k] === '1' || text[k] === '_')) {
          if (text[k] !== '_') binStr += text[k];
          k++;
        }
        tokens.push({ type: 'num', value: parseInt(binStr, 2), col: col });
        i = k;
        continue;
      }

      // 字元字面值 'A'、'\n'、'\x41'
      if (ch === "'") {
        var m = /^'((?:\\.)|[^'])'/.exec(text.slice(i));
        if (!m) fail('字元字面值格式錯誤（應為 \'A\' 這種形式）', col);
        var decoded = decodeEscapes(m[1]);
        if (decoded.length !== 1) fail('字元字面值只能包含一個字元', col);
        tokens.push({ type: 'num', value: decoded.charCodeAt(0) & 0xFF, col: col });
        i += m[0].length;
        continue;
      }

      // 數字：0x / 0b / 十進位（可含底線分隔）
      if (isDigit(ch)) {
        if (ch === '0' && (text[i + 1] === 'x' || text[i + 1] === 'X')) {
          var hx = '', p = i + 2;
          while (p < text.length && (isHexDigit(text[p]) || text[p] === '_')) {
            if (text[p] !== '_') hx += text[p];
            p++;
          }
          if (!hx) fail('0x 後面需要十六進位數字', col);
          tokens.push({ type: 'num', value: parseInt(hx, 16), col: col });
          i = p;
          continue;
        }
        if (ch === '0' && (text[i + 1] === 'b' || text[i + 1] === 'B')) {
          var bn = '', q = i + 2;
          while (q < text.length && (text[q] === '0' || text[q] === '1' || text[q] === '_')) {
            if (text[q] !== '_') bn += text[q];
            q++;
          }
          if (!bn) fail('0b 後面需要二進位數字', col);
          tokens.push({ type: 'num', value: parseInt(bn, 2), col: col });
          i = q;
          continue;
        }
        var dec = '', r = i;
        while (r < text.length && (isDigit(text[r]) || text[r] === '_')) {
          if (text[r] !== '_') dec += text[r];
          r++;
        }
        tokens.push({ type: 'num', value: parseInt(dec, 10), col: col });
        i = r;
        continue;
      }

      // 區域標籤 @name
      if (ch === '@') {
        if (!isIdentStart(text[i + 1] || '')) {
          fail('@ 後面需要區域標籤名稱', col);
        }
        var s = i + 1, lname = '';
        while (s < text.length && isIdentChar(text[s])) { lname += text[s]; s++; }
        tokens.push({ type: 'local', value: lname, col: col });
        i = s;
        continue;
      }

      // 符號名稱
      if (isIdentStart(ch)) {
        var t = i, name = '';
        while (t < text.length && isIdentChar(text[t])) { name += text[t]; t++; }
        tokens.push({ type: 'sym', value: name, col: col });
        i = t;
        continue;
      }

      // 括號與逗號
      if (ch === '(') { tokens.push({ type: 'lparen', value: '(', col: col }); i++; continue; }
      if (ch === ')') { tokens.push({ type: 'rparen', value: ')', col: col }); i++; continue; }
      if (ch === ',') { tokens.push({ type: 'comma', value: ',', col: col }); i++; continue; }

      // 雙字元運算子
      var two = text.substr(i, 2);
      if (two === '<<' || two === '>>' || two === '<=' || two === '>=' ||
          two === '==' || two === '!=' || two === '&&' || two === '||') {
        tokens.push({ type: 'op', value: two, col: col });
        i += 2;
        continue;
      }

      // 單字元運算子
      if ('+-*/%&|^~!<>=?:'.indexOf(ch) >= 0) {
        tokens.push({ type: 'op', value: ch, col: col });
        i++;
        continue;
      }

      fail('運算式中有無法辨識的字元「' + ch + '」', col);
    }
    return tokens;
  }

  /* ============================================================
   * 六、運算式：語法分析（Pratt / 優先序爬升）
   * AST 節點：{kind:'num'|'sym'|'local'|'pc'|'unary'|'binary'|'call'|'cond', ...}
   * ============================================================ */

  var BINARY_PRECEDENCE = {
    '||': 1, '&&': 2,
    '==': 3, '!=': 3,
    '<': 4, '>': 4, '<=': 4, '>=': 4,
    '|': 5, '^': 6, '&': 7,
    '<<': 8, '>>': 8,
    '+': 9, '-': 9,
    '*': 10, '/': 10, '%': 10
  };

  var EXPR_FUNCTIONS = {
    lo: 1, low: 1, lobyte: 1,
    hi: 1, high: 1, hibyte: 1,
    abs: 1, defined: 1,
    min: -1, max: -1, clamp: 3
  };

  function parseExprText(text) {
    var tokens = tokenizeExpr(text);
    if (!tokens.length) fail('運算式是空的', 0);
    var pos = 0;

    function peek() { return tokens[pos] || null; }
    function next() { return tokens[pos++]; }

    function parsePrimary() {
      var tok = next();
      if (!tok) fail('運算式未完成（缺少 operand）', text.length);
      if (tok.type === 'num') return { kind: 'num', value: tok.value, col: tok.col };
      if (tok.type === 'pc') return { kind: 'pc', col: tok.col };
      if (tok.type === 'local') return { kind: 'local', name: tok.value, col: tok.col };
      if (tok.type === 'sym') {
        var after = peek();
        if (after && after.type === 'lparen') {
          var fname = tok.value.toLowerCase();
          if (!hasOwn(EXPR_FUNCTIONS, fname)) {
            fail('不認識的運算式函式「' + tok.value +
              '」（支援 lo/hi/abs/min/max/clamp/defined）', tok.col);
          }
          next(); // 吃掉 (
          var args = [];
          if (!(peek() && peek().type === 'rparen')) {
            args.push(parseTernary());
            while (peek() && peek().type === 'comma') {
              next();
              args.push(parseTernary());
            }
          }
          var close = next();
          if (!close || close.type !== 'rparen') {
            fail('函式 ' + tok.value + ' 缺少結束括號 )', tok.col);
          }
          var arity = EXPR_FUNCTIONS[fname];
          if (arity >= 0 && args.length !== arity) {
            fail('函式 ' + tok.value + ' 需要 ' + arity + ' 個引數，收到 ' +
              args.length + ' 個', tok.col);
          }
          if (arity < 0 && args.length < 1) {
            fail('函式 ' + tok.value + ' 至少需要 1 個引數', tok.col);
          }
          return { kind: 'call', name: fname, args: args, col: tok.col };
        }
        return { kind: 'sym', name: tok.value, col: tok.col };
      }
      if (tok.type === 'lparen') {
        var inner = parseTernary();
        var closeTok = next();
        if (!closeTok || closeTok.type !== 'rparen') {
          fail('缺少結束括號 )', tok.col);
        }
        return inner;
      }
      fail('運算式語法錯誤：不預期的「' + tok.value + '」', tok.col);
      return null;
    }

    function parseUnary() {
      var tok = peek();
      if (tok && tok.type === 'op') {
        if (tok.value === '-' || tok.value === '+' || tok.value === '~' ||
            tok.value === '!' || tok.value === '<' || tok.value === '>') {
          next();
          return {
            kind: 'unary', op: tok.value,
            operand: parseUnary(), col: tok.col
          };
        }
        if (tok.value === '*') {
          // 一元位置的 * 代表目前位址（部分組譯器慣例，如 JMP *）
          next();
          return { kind: 'pc', col: tok.col };
        }
      }
      return parsePrimary();
    }

    function parseBinary(minPrec) {
      var left = parseUnary();
      for (;;) {
        var tok = peek();
        if (!tok || tok.type !== 'op') break;
        var prec = BINARY_PRECEDENCE[tok.value];
        if (prec == null || prec < minPrec) break;
        next();
        var right = parseBinary(prec + 1);
        left = {
          kind: 'binary', op: tok.value,
          left: left, right: right, col: tok.col
        };
      }
      return left;
    }

    function parseTernary() {
      var cond = parseBinary(1);
      var tok = peek();
      if (tok && tok.type === 'op' && tok.value === '?') {
        next();
        var thenPart = parseTernary();
        var colon = next();
        if (!colon || colon.type !== 'op' || colon.value !== ':') {
          fail('條件運算式 ?: 缺少冒號', tok.col);
        }
        var elsePart = parseTernary();
        return {
          kind: 'cond', cond: cond,
          then: thenPart, otherwise: elsePart, col: tok.col
        };
      }
      return cond;
    }

    var ast = parseTernary();
    if (pos < tokens.length) {
      fail('運算式尾端有多餘內容「' + tokens[pos].value + '」', tokens[pos].col);
    }
    return ast;
  }

  /* ============================================================
   * 七、運算式求值（支援前向參照：未知符號回報 known:false）
   * ctx: {symbols, scope, pc, builtins}
   * 回傳 {known, value, unknown:[名稱...]}
   * ============================================================ */

  function localSymbolKey(scope, name) {
    return (scope ? scope : '') + '.@' + name;
  }

  function lookupSymbol(ctx, name) {
    if (ctx.symbols && hasOwn(ctx.symbols, name)) {
      return { known: true, value: ctx.symbols[name] };
    }
    var builtins = ctx.builtins || emu.ASM_BUILTINS;
    if (builtins && hasOwn(builtins, name)) {
      return { known: true, value: builtins[name] };
    }
    return { known: false, value: 0 };
  }

  function evalExpr(node, ctx) {
    switch (node.kind) {
      case 'num':
        return { known: true, value: node.value, unknown: [] };
      case 'pc':
        if (ctx.pc == null) return { known: false, value: 0, unknown: ['$'] };
        return { known: true, value: ctx.pc, unknown: [] };
      case 'sym': {
        var hit = lookupSymbol(ctx, node.name);
        if (hit.known) return { known: true, value: hit.value, unknown: [] };
        return { known: false, value: 0, unknown: [node.name] };
      }
      case 'local': {
        var key = localSymbolKey(ctx.scope, node.name);
        if (ctx.symbols && hasOwn(ctx.symbols, key)) {
          return { known: true, value: ctx.symbols[key], unknown: [] };
        }
        return { known: false, value: 0, unknown: ['@' + node.name] };
      }
      case 'unary': {
        var sub = evalExpr(node.operand, ctx);
        if (!sub.known) return sub;
        var v = sub.value;
        switch (node.op) {
          case '-': return { known: true, value: -v, unknown: [] };
          case '+': return { known: true, value: v, unknown: [] };
          case '~': return { known: true, value: ~v, unknown: [] };
          case '!': return { known: true, value: v ? 0 : 1, unknown: [] };
          case '<': return { known: true, value: v & 0xFF, unknown: [] };
          case '>': return { known: true, value: (v >> 8) & 0xFF, unknown: [] };
        }
        fail('不支援的一元運算子「' + node.op + '」', node.col);
        break;
      }
      case 'binary': {
        // && / || 短路：左邊已決定結果時不要求右邊已知
        var left = evalExpr(node.left, ctx);
        if (node.op === '&&' && left.known && !left.value) {
          return { known: true, value: 0, unknown: [] };
        }
        if (node.op === '||' && left.known && left.value) {
          return { known: true, value: 1, unknown: [] };
        }
        var right = evalExpr(node.right, ctx);
        if (!left.known || !right.known) {
          return {
            known: false, value: 0,
            unknown: left.unknown.concat(right.unknown)
          };
        }
        var a = left.value, b = right.value;
        switch (node.op) {
          case '+': return knownVal(a + b);
          case '-': return knownVal(a - b);
          case '*': return knownVal(a * b);
          case '/':
            if (b === 0) fail('運算式除以零', node.col);
            return knownVal(Math.trunc(a / b));
          case '%':
            if (b === 0) fail('運算式對零取餘數', node.col);
            return knownVal(a % b);
          case '<<': return knownVal(a << (b & 31));
          case '>>': return knownVal(a >> (b & 31));
          case '&': return knownVal(a & b);
          case '|': return knownVal(a | b);
          case '^': return knownVal(a ^ b);
          case '==': case '=': return knownVal(a === b ? 1 : 0);
          case '!=': return knownVal(a !== b ? 1 : 0);
          case '<': return knownVal(a < b ? 1 : 0);
          case '>': return knownVal(a > b ? 1 : 0);
          case '<=': return knownVal(a <= b ? 1 : 0);
          case '>=': return knownVal(a >= b ? 1 : 0);
          case '&&': return knownVal(a && b ? 1 : 0);
          case '||': return knownVal(a || b ? 1 : 0);
        }
        fail('不支援的運算子「' + node.op + '」', node.col);
        break;
      }
      case 'call': {
        if (node.name === 'defined') {
          var arg = node.args[0];
          if (arg.kind === 'sym') {
            return knownVal(lookupSymbol(ctx, arg.name).known ? 1 : 0);
          }
          if (arg.kind === 'local') {
            var lk = localSymbolKey(ctx.scope, arg.name);
            return knownVal(ctx.symbols && hasOwn(ctx.symbols, lk) ? 1 : 0);
          }
          fail('defined() 的引數必須是符號名稱', node.col);
        }
        var values = [], unknownAll = [], allKnown = true;
        node.args.forEach(function (argNode) {
          var r = evalExpr(argNode, ctx);
          values.push(r.value);
          if (!r.known) { allKnown = false; unknownAll = unknownAll.concat(r.unknown); }
        });
        if (!allKnown) return { known: false, value: 0, unknown: unknownAll };
        switch (node.name) {
          case 'lo': case 'low': case 'lobyte':
            return knownVal(values[0] & 0xFF);
          case 'hi': case 'high': case 'hibyte':
            return knownVal((values[0] >> 8) & 0xFF);
          case 'abs': return knownVal(Math.abs(values[0]));
          case 'min': return knownVal(Math.min.apply(null, values));
          case 'max': return knownVal(Math.max.apply(null, values));
          case 'clamp':
            return knownVal(clampInt(values[0], values[1], values[2]));
        }
        fail('不認識的運算式函式「' + node.name + '」', node.col);
        break;
      }
      case 'cond': {
        var c = evalExpr(node.cond, ctx);
        if (!c.known) return c;
        return evalExpr(c.value ? node.then : node.otherwise, ctx);
      }
    }
    fail('運算式節點損毀（kind=' + node.kind + '）', node.col || 0);
    return null;
  }

  function knownVal(v) { return { known: true, value: v, unknown: [] }; }

  // 便利包裝：解析並求值一段運算式文字
  function evalExprText(text, ctx) {
    return evalExpr(parseExprText(text), ctx);
  }

  // 收集運算式參照的符號名稱（未使用符號警告、相依分析用）
  function collectExprSymbols(node, out) {
    out = out || [];
    if (!node) return out;
    if (node.kind === 'sym') out.push(node.name);
    else if (node.kind === 'local') out.push('@' + node.name);
    else if (node.kind === 'unary') collectExprSymbols(node.operand, out);
    else if (node.kind === 'binary') {
      collectExprSymbols(node.left, out);
      collectExprSymbols(node.right, out);
    } else if (node.kind === 'call') {
      node.args.forEach(function (a) { collectExprSymbols(a, out); });
    } else if (node.kind === 'cond') {
      collectExprSymbols(node.cond, out);
      collectExprSymbols(node.then, out);
      collectExprSymbols(node.otherwise, out);
    }
    return out;
  }

  /* ============================================================
   * 八、前置處理：巨集、.rept、條件組譯、.define 追蹤
   * 輸入原始碼 -> 展開後的行陣列 [{text, line}]
   * （line 為原始行號，巨集展開行沿用呼叫處行號以便報錯）
   * ============================================================ */

  var DIRECTIVE_RE = /^\.([A-Za-z]+)\b\s*(.*)$/;
  var LABEL_PREFIX_RE = /^(@?[A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/;
  var CONST_ASSIGN_RE = /^([A-Za-z_][A-Za-z0-9_]*)\s*(:=|=)\s*(.+)$/;
  var IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

  function directiveOf(code) {
    var m = DIRECTIVE_RE.exec(code);
    if (!m) return null;
    return { name: m[1].toLowerCase(), arg: trim(m[2]) };
  }

  // 前置處理上下文：巨集表、條件式可用常數、錯誤收集
  function createPreprocessContext(errors, warnings) {
    return {
      macros: {},          // NAME(大寫) -> {name, params:[{name,def}], body:[{text,line}], line}
      condSymbols: {},     // .if 可用的常數（依出現順序累積）
      defines: {},         // .define 過的名稱（.ifdef 用）
      errors: errors,
      warnings: warnings,
      out: [],
      uniqueId: 0,
      depth: 0
    };
  }

  function ppError(ctx, line, msg) {
    ctx.errors.push({ line: line, col: 0, msg: msg });
  }
  function ppWarn(ctx, line, msg) {
    ctx.warnings.push({ line: line, col: 0, msg: msg });
  }

  // 以目前 condSymbols 求值條件運算式；未知符號視為錯誤
  function evalCondition(ctx, text, line) {
    try {
      var result = evalExprText(text, {
        symbols: ctx.condSymbols, scope: '', pc: null,
        builtins: emu.ASM_BUILTINS
      });
      if (!result.known) {
        ppError(ctx, line, '條件式使用了尚未定義的符號「' +
          result.unknown.join('、') +
          '」（.if 只能使用此前已定義的常數）');
        return false;
      }
      return result.value !== 0;
    } catch (e) {
      ppError(ctx, line, '條件式錯誤：' + e.message);
      return false;
    }
  }

  function isDefinedName(ctx, name) {
    return hasOwn(ctx.condSymbols, name) || hasOwn(ctx.defines, name) ||
      hasOwn(ctx.macros, name.toUpperCase()) ||
      hasOwn(emu.ASM_BUILTINS, name);
  }

  // 記錄常數定義到 condSymbols（若當下可求值），供後續 .if 使用
  function trackConstant(ctx, name, exprText) {
    if (exprText == null || trim(exprText) === '') {
      ctx.condSymbols[name] = 1;
      return;
    }
    try {
      var result = evalExprText(exprText, {
        symbols: ctx.condSymbols, scope: '', pc: null,
        builtins: emu.ASM_BUILTINS
      });
      if (result.known) ctx.condSymbols[name] = result.value;
    } catch (e) {
      // 求值失敗留待組譯階段正式報錯，前置處理不重複報告
    }
  }

  // 解析 .macro 參數列：a, b=預設值, c
  function parseMacroParams(argText, ctx, line) {
    var params = [];
    if (!trim(argText)) return params;
    splitTopLevel(argText).forEach(function (part) {
      part = trim(part);
      if (!part) return;
      var eq = findTopLevel(part, '=');
      if (eq >= 0) {
        var pname = trim(part.slice(0, eq));
        var pdef = trim(part.slice(eq + 1));
        if (!IDENT_RE.test(pname)) {
          ppError(ctx, line, '巨集參數名稱不合法：「' + pname + '」');
          return;
        }
        params.push({ name: pname, def: pdef });
      } else {
        if (!IDENT_RE.test(part)) {
          ppError(ctx, line, '巨集參數名稱不合法：「' + part + '」');
          return;
        }
        params.push({ name: part, def: null });
      }
    });
    return params;
  }

  // 巨集本體代換：\@ 唯一編號、\參數名、\1..\9 位置參數、
  // @區域標籤自動改名（避免多次展開互相衝突）
  function substituteMacroBody(bodyLines, argMap, positional, uniqueId) {
    return bodyLines.map(function (bodyLine) {
      var text = bodyLine.text;
      text = text.replace(/\\@/g, '__m' + uniqueId);
      text = text.replace(/\\([A-Za-z_][A-Za-z0-9_]*)/g, function (whole, name) {
        return hasOwn(argMap, name) ? argMap[name] : whole;
      });
      text = text.replace(/\\([1-9])/g, function (whole, digit) {
        var idx = Number(digit) - 1;
        return idx < positional.length ? positional[idx] : whole;
      });
      text = mapOutsideStrings(text, function (segment) {
        return segment.replace(/@([A-Za-z_][A-Za-z0-9_]*)/g,
          '@$1__m' + uniqueId);
      });
      return { text: text, line: bodyLine.line, macroLine: true };
    });
  }

  // 展開一次巨集呼叫
  function expandMacro(ctx, macro, argText, callLine) {
    if (ctx.depth >= MAX_MACRO_DEPTH) {
      ppError(ctx, callLine,
        '巨集展開巢狀過深（超過 ' + MAX_MACRO_DEPTH + ' 層，可能無限遞迴）：' +
        macro.name);
      return;
    }
    var rawArgs = trim(argText) === '' ? [] : splitTopLevel(argText).map(trim);
    if (rawArgs.length > macro.params.length) {
      ppError(ctx, callLine, '巨集 ' + macro.name + ' 需要 ' +
        macro.params.length + ' 個引數，卻收到 ' + rawArgs.length + ' 個');
      return;
    }
    var argMap = {}, positional = [];
    for (var i = 0; i < macro.params.length; i++) {
      var param = macro.params[i];
      var value = i < rawArgs.length ? rawArgs[i] : param.def;
      if (value == null || value === '') {
        ppError(ctx, callLine, '巨集 ' + macro.name + ' 的參數「' +
          param.name + '」缺少引數且無預設值');
        value = '0';
      }
      argMap[param.name] = value;
      positional.push(value);
    }
    var uniqueId = ++ctx.uniqueId;
    var expanded = substituteMacroBody(macro.body, argMap, positional, uniqueId);
    // 展開行的行號改記呼叫處，錯誤訊息才指得到呼叫點
    expanded.forEach(function (l) { l.line = callLine; });
    ctx.depth++;
    processLines(ctx, expanded);
    ctx.depth--;
  }

  // 展開 .rept 區塊
  function expandRept(ctx, argText, bodyLines, reptLine) {
    if (ctx.depth >= MAX_MACRO_DEPTH) {
      ppError(ctx, reptLine, '.rept 巢狀過深（超過 ' + MAX_MACRO_DEPTH + ' 層）');
      return;
    }
    // 語法：.rept 次數 [, 索引變數]  或  .rept 次數 索引變數
    var countText = argText, indexVar = null;
    var commaPos = findTopLevel(argText, ',');
    if (commaPos >= 0) {
      countText = trim(argText.slice(0, commaPos));
      indexVar = trim(argText.slice(commaPos + 1));
    } else {
      var spaceMatch = /^(\S+)\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(trim(argText));
      if (spaceMatch) {
        countText = spaceMatch[1];
        indexVar = spaceMatch[2];
      }
    }
    if (indexVar != null && indexVar !== '' && !IDENT_RE.test(indexVar)) {
      ppError(ctx, reptLine, '.rept 索引變數名稱不合法：「' + indexVar + '」');
      indexVar = null;
    }
    var count;
    try {
      var result = evalExprText(countText, {
        symbols: ctx.condSymbols, scope: '', pc: null,
        builtins: emu.ASM_BUILTINS
      });
      if (!result.known) {
        ppError(ctx, reptLine, '.rept 次數使用了尚未定義的符號「' +
          result.unknown.join('、') + '」');
        return;
      }
      count = result.value;
    } catch (e) {
      ppError(ctx, reptLine, '.rept 次數運算式錯誤：' + e.message);
      return;
    }
    if (count < 0 || count > 100000) {
      ppError(ctx, reptLine, '.rept 次數超出合理範圍（0-100000）：' + count);
      return;
    }
    for (var iter = 0; iter < count; iter++) {
      var uniqueId = ++ctx.uniqueId;
      var argMap = {};
      if (indexVar) argMap[indexVar] = String(iter);
      var expanded = substituteMacroBody(bodyLines, argMap, [], uniqueId);
      if (indexVar) {
        // 索引變數也可不加反斜線直接使用（整字代換，避開字串內容）
        var varRe = new RegExp('\\b' + indexVar + '\\b', 'g');
        expanded = expanded.map(function (l) {
          return {
            text: mapOutsideStrings(l.text, function (seg) {
              return seg.replace(varRe, String(iter));
            }),
            line: l.line, macroLine: true
          };
        });
      }
      expanded.forEach(function (l) { l.line = reptLine; });
      ctx.depth++;
      processLines(ctx, expanded);
      ctx.depth--;
      if (ctx.out.length > MAX_EXPANDED_LINES) {
        ppError(ctx, reptLine, '展開後行數超過上限（' + MAX_EXPANDED_LINES +
          ' 行），可能 .rept/.macro 造成過度膨脹');
        return;
      }
    }
  }

  // 收集區塊本體（.macro/.rept），處理巢狀同類區塊
  // 回傳 {body, nextIndex}；找不到結束指示詞時回傳 null 並報錯
  function collectBlock(ctx, lines, startIndex, openNames, closeNames, desc, openLine) {
    var body = [], depth = 1, i = startIndex;
    while (i < lines.length) {
      var code = trim(stripComment(lines[i].text));
      var dir = directiveOf(code);
      if (dir && openNames.indexOf(dir.name) >= 0) depth++;
      else if (dir && closeNames.indexOf(dir.name) >= 0) {
        depth--;
        if (depth === 0) return { body: body, nextIndex: i + 1 };
      }
      body.push(lines[i]);
      i++;
    }
    ppError(ctx, openLine, desc + ' 缺少結束指示詞（' +
      closeNames.map(function (n) { return '.' + n; }).join(' / ') + '）');
    return null;
  }

  // 條件組譯堆疊框：{parentActive, branchTaken, active, seenElse, line}
  function condIsActive(stack) {
    return stack.length === 0 || stack[stack.length - 1].active;
  }

  // 主前置處理迴圈（巨集/.rept 展開時遞迴呼叫）
  function processLines(ctx, lines) {
    var condStack = [];
    var i = 0;
    while (i < lines.length) {
      var lineObj = lines[i];
      var code = trim(stripComment(lineObj.text));
      var dir = directiveOf(code);
      var active = condIsActive(condStack);

      // 標籤前綴 + 前置處理指示詞（如 start: .rept 2）：
      // 先輸出標籤，再以指示詞本身繼續處理
      if (!dir) {
        var ppLabelMatch = LABEL_PREFIX_RE.exec(code);
        if (ppLabelMatch) {
          var ppRest = trim(ppLabelMatch[2]);
          var ppDir = directiveOf(ppRest);
          var ppNames = ['macro', 'rept', 'repeat', 'if', 'ifdef',
            'ifndef', 'elseif', 'else', 'endif', 'define', 'undef',
            'include', 'endmacro', 'endr', 'endrepeat'];
          if (ppDir && ppNames.indexOf(ppDir.name) >= 0) {
            if (active && ppDir.name !== 'else' && ppDir.name !== 'endif' &&
                ppDir.name !== 'elseif') {
              ctx.out.push({
                text: ppLabelMatch[1] + ':', line: lineObj.line
              });
            }
            code = ppRest;
            dir = ppDir;
            lineObj = { text: ppRest, line: lineObj.line };
          }
        }
      }

      // ---- 條件組譯指示詞（不論目前是否啟用都要追蹤巢狀）----
      if (dir && (dir.name === 'if' || dir.name === 'ifdef' || dir.name === 'ifndef')) {
        var frame = {
          parentActive: active, branchTaken: false,
          active: false, seenElse: false, line: lineObj.line
        };
        if (active) {
          var condValue;
          if (dir.name === 'if') {
            condValue = evalCondition(ctx, dir.arg, lineObj.line);
          } else {
            var defName = trim(dir.arg.split(/\s+/)[0] || '');
            if (!IDENT_RE.test(defName)) {
              ppError(ctx, lineObj.line, '.' + dir.name + ' 需要一個符號名稱');
              condValue = false;
            } else {
              condValue = isDefinedName(ctx, defName);
              if (dir.name === 'ifndef') condValue = !condValue;
            }
          }
          frame.active = condValue;
          frame.branchTaken = condValue;
        }
        condStack.push(frame);
        i++;
        continue;
      }
      if (dir && dir.name === 'elseif') {
        if (!condStack.length) {
          ppError(ctx, lineObj.line, '.elseif 沒有對應的 .if');
        } else {
          var ef = condStack[condStack.length - 1];
          if (ef.seenElse) {
            ppError(ctx, lineObj.line, '.elseif 出現在 .else 之後');
            ef.active = false;
          } else if (!ef.parentActive || ef.branchTaken) {
            ef.active = false;
          } else {
            ef.active = evalCondition(ctx, dir.arg, lineObj.line);
            ef.branchTaken = ef.active;
          }
        }
        i++;
        continue;
      }
      if (dir && dir.name === 'else') {
        if (!condStack.length) {
          ppError(ctx, lineObj.line, '.else 沒有對應的 .if');
        } else {
          var lf = condStack[condStack.length - 1];
          if (lf.seenElse) ppError(ctx, lineObj.line, '同一個 .if 有多個 .else');
          lf.seenElse = true;
          lf.active = lf.parentActive && !lf.branchTaken;
          lf.branchTaken = true;
        }
        i++;
        continue;
      }
      if (dir && dir.name === 'endif') {
        if (!condStack.length) {
          ppError(ctx, lineObj.line, '.endif 沒有對應的 .if');
        } else {
          condStack.pop();
        }
        i++;
        continue;
      }

      // ---- 區塊型指示詞：停用分支中也要正確跳過本體 ----
      if (dir && dir.name === 'macro') {
        var macroBlock = collectBlock(ctx, lines, i + 1,
          ['macro'], ['endmacro'], '.macro', lineObj.line);
        if (!macroBlock) break;
        if (active) {
          var headerMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*(.*)$/.exec(dir.arg);
          if (!headerMatch) {
            ppError(ctx, lineObj.line, '.macro 需要巨集名稱');
          } else {
            var macroName = headerMatch[1];
            var key = macroName.toUpperCase();
            if (hasOwn(ctx.macros, key)) {
              ppWarn(ctx, lineObj.line, '巨集「' + macroName + '」重複定義，採用新定義');
            }
            ctx.macros[key] = {
              name: macroName,
              params: parseMacroParams(headerMatch[2], ctx, lineObj.line),
              body: macroBlock.body,
              line: lineObj.line
            };
          }
        }
        i = macroBlock.nextIndex;
        continue;
      }
      if (dir && (dir.name === 'rept' || dir.name === 'repeat')) {
        var reptBlock = collectBlock(ctx, lines, i + 1,
          ['rept', 'repeat'], ['endr', 'endrepeat'], '.rept', lineObj.line);
        if (!reptBlock) break;
        if (active) expandRept(ctx, dir.arg, reptBlock.body, lineObj.line);
        i = reptBlock.nextIndex;
        continue;
      }
      if (dir && (dir.name === 'endmacro' || dir.name === 'endr' ||
                  dir.name === 'endrepeat')) {
        ppError(ctx, lineObj.line, '.' + dir.name + ' 沒有對應的開始指示詞');
        i++;
        continue;
      }

      if (!active) { i++; continue; }

      // ---- .include：明確不支援，給清楚錯誤 ----
      if (dir && dir.name === 'include') {
        ppError(ctx, lineObj.line,
          '.include 不支援：KC-8 組譯器只處理單一原始碼，請把被包含的內容直接貼進來');
        i++;
        continue;
      }

      // ---- .define / .undef：記錄並往下傳給組譯階段 ----
      if (dir && dir.name === 'define') {
        var defMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*(.*)$/.exec(dir.arg);
        if (!defMatch) {
          ppError(ctx, lineObj.line, '.define 需要常數名稱');
        } else {
          ctx.defines[defMatch[1]] = true;
          trackConstant(ctx, defMatch[1], defMatch[2]);
          ctx.out.push(lineObj);
        }
        i++;
        continue;
      }
      if (dir && dir.name === 'undef') {
        var undefName = trim(dir.arg.split(/\s+/)[0] || '');
        delete ctx.defines[undefName];
        delete ctx.condSymbols[undefName];
        ctx.out.push(lineObj);
        i++;
        continue;
      }

      // ---- 巨集呼叫（可帶標籤前綴：start: MACRO args）----
      var rest = code, labelPrefix = null;
      var labelMatch = LABEL_PREFIX_RE.exec(code);
      if (labelMatch && !/^(z|a)$/i.test(labelMatch[1])) {
        // 標籤後面若是巨集名才拆；否則整行照常輸出
        var afterLabel = trim(labelMatch[2]);
        var wordAfter = /^([A-Za-z_][A-Za-z0-9_]*)\b\s*(.*)$/.exec(afterLabel);
        if (wordAfter && hasOwn(ctx.macros, wordAfter[1].toUpperCase())) {
          labelPrefix = labelMatch[1];
          rest = afterLabel;
        }
      }
      var callMatch = /^([A-Za-z_][A-Za-z0-9_]*)\b\s*(.*)$/.exec(rest);
      if (callMatch && hasOwn(ctx.macros, callMatch[1].toUpperCase()) &&
          !CONST_ASSIGN_RE.test(code)) {
        if (labelPrefix) {
          ctx.out.push({ text: labelPrefix + ':', line: lineObj.line });
        }
        expandMacro(ctx, ctx.macros[callMatch[1].toUpperCase()],
          callMatch[2], lineObj.line);
        i++;
        continue;
      }

      // ---- 一般行：記錄常數供 .if 使用後輸出 ----
      var constMatch = CONST_ASSIGN_RE.exec(code);
      if (constMatch) trackConstant(ctx, constMatch[1], constMatch[3]);
      ctx.out.push(lineObj);
      if (ctx.out.length > MAX_EXPANDED_LINES) {
        ppError(ctx, lineObj.line, '展開後行數超過上限（' + MAX_EXPANDED_LINES + ' 行）');
        break;
      }
      i++;
    }
    if (condStack.length) {
      ppError(ctx, condStack[condStack.length - 1].line,
        '.if 缺少對應的 .endif');
    }
  }

  // 前置處理入口
  function preprocess(source, errors, warnings) {
    var rawLines = String(source).split(/\r\n|\r|\n/);
    var cleaned = stripBlockComments(rawLines);
    var lines = cleaned.map(function (text, idx) {
      return { text: text, line: idx + 1 };
    });
    var ctx = createPreprocessContext(errors, warnings);
    processLines(ctx, lines);
    return ctx.out;
  }

  /* ============================================================
   * 九、operand 語法分析與定址模式選擇
   * 語法形式 form：
   *   none   （無 operand）        acc    A
   *   imm    #expr                 addr   expr
   *   addrX  expr,X                addrY  expr,Y
   *   indx   (expr,X)              indy   (expr),Y
   *   ind    (expr)
   * 強制修飾：<expr / z:expr 強制 zero page；
   *           >expr / a:expr 強制 absolute
   * ============================================================ */

  function parseOperandSyntax(operandText) {
    var text = trim(operandText);
    var result = {
      form: 'none', exprText: null,
      forceZp: false, forceAbs: false, raw: operandText
    };
    if (text === '') return result;

    // 累加器（單獨的 A / a）
    if (/^[Aa]$/.test(text)) {
      result.form = 'acc';
      return result;
    }

    // 立即值 #expr（#<expr、#>expr 由運算式的一元運算子處理）
    if (text[0] === '#') {
      result.form = 'imm';
      result.exprText = trim(text.slice(1));
      if (!result.exprText) fail('# 後面需要立即值運算式', 0);
      return result;
    }

    // 強制修飾字首（可出現在位址或括號形式之前）
    var rest = text;
    var prefixMatch = /^(z:|a:|<|>)\s*(.+)$/i.exec(rest);
    if (prefixMatch) {
      var prefix = prefixMatch[1].toLowerCase();
      // 注意：單獨的 <expr 也可能是「取低位元組」；在位址 operand
      // 位置依慣例視為強制 zero page，運算式本身不再套用低位元組。
      result.forceZp = (prefix === 'z:' || prefix === '<');
      result.forceAbs = (prefix === 'a:' || prefix === '>');
      rest = trim(prefixMatch[2]);
    }

    // 括號形式：(expr,X) / (expr),Y / (expr)
    if (rest[0] === '(') {
      // 找出與開頭 ( 配對的 )
      var depth = 0, closePos = -1;
      for (var i = 0; i < rest.length; i++) {
        if (rest[i] === '(') depth++;
        else if (rest[i] === ')') {
          depth--;
          if (depth === 0) { closePos = i; break; }
        }
      }
      if (closePos < 0) fail('operand 括號沒有配對：' + text, 0);
      var inside = trim(rest.slice(1, closePos));
      var tail = trim(rest.slice(closePos + 1));
      if (tail === '') {
        // (expr,X) 或 (expr)
        var commaPos = findTopLevel(inside, ',');
        if (commaPos >= 0) {
          var regPart = trim(inside.slice(commaPos + 1));
          if (!/^[Xx]$/.test(regPart)) {
            fail('(位址,暫存器) 形式只支援 X 暫存器，收到「' + regPart + '」', 0);
          }
          result.form = 'indx';
          result.exprText = trim(inside.slice(0, commaPos));
        } else {
          result.form = 'ind';
          result.exprText = inside;
        }
      } else if (/^,\s*[Yy]$/.test(tail)) {
        result.form = 'indy';
        result.exprText = inside;
      } else {
        fail('無法辨識的 operand 形式：' + text +
          '（支援 (addr,X)、(addr),Y、(addr)）', 0);
      }
      if (!result.exprText) fail('operand 括號內需要位址運算式', 0);
      return result;
    }

    // expr,X / expr,Y（頂層逗號）
    var topComma = findTopLevel(rest, ',');
    if (topComma >= 0) {
      var regText = trim(rest.slice(topComma + 1));
      if (/^[Xx]$/.test(regText)) result.form = 'addrX';
      else if (/^[Yy]$/.test(regText)) result.form = 'addrY';
      else {
        fail('位址後只能接 ,X 或 ,Y，收到「,' + regText + '」', topComma);
      }
      result.exprText = trim(rest.slice(0, topComma));
      if (!result.exprText) fail('逗號前需要位址運算式', 0);
      return result;
    }

    result.form = 'addr';
    result.exprText = rest;
    return result;
  }

  // 依語法形式與可用模式挑選定址模式。
  // valueInfo: {known, value}；未知值時先保留 absolute 長度，
  // 待後續輪次符號確定後再收斂（多輪組譯處理）。
  // 回傳模式字串；不支援時 throw AsmError。
  function selectMode(mnemonic, modes, syntax, valueInfo) {
    function requireMode(mode, desc) {
      if (!modes[mode]) {
        fail('指令 ' + mnemonic + ' 不支援' + desc +
          '（支援模式：' + Object.keys(modes).join('、') + '）', 0);
      }
      return mode;
    }
    switch (syntax.form) {
      case 'none':
        if (modes.imp) return 'imp';
        if (modes.acc) return 'acc'; // 如 ASL 未寫 A 時視為累加器
        fail('指令 ' + mnemonic + ' 需要 operand（支援模式：' +
          Object.keys(modes).join('、') + '）', 0);
        break;
      case 'acc':
        return requireMode('acc', '累加器定址');
      case 'imm':
        return requireMode('imm', '立即定址');
      case 'indx':
        return requireMode('indx', '(zero page,X) 間接定址');
      case 'indy':
        return requireMode('indy', '(zero page),Y 間接定址');
      case 'ind':
        return requireMode('ind', '(absolute) 間接定址');
      case 'addr': case 'addrX': case 'addrY': {
        // 分支指令：addr 形式即相對分支
        if (syntax.form === 'addr' && modes.rel) return 'rel';
        var pair = ADDR_MODE_PAIRS[syntax.form];
        var zpMode = pair[0], absMode = pair[1];
        var hasZp = !!modes[zpMode], hasAbs = !!modes[absMode];
        if (!hasZp && !hasAbs) {
          fail('指令 ' + mnemonic + ' 不支援此位址定址形式' +
            '（支援模式：' + Object.keys(modes).join('、') + '）', 0);
        }
        if (syntax.forceZp) {
          if (!hasZp) {
            fail('指令 ' + mnemonic + ' 沒有 zero page 模式，無法以 < 強制', 0);
          }
          if (valueInfo.known && (valueInfo.value < 0 || valueInfo.value > 0xFF)) {
            fail('強制 zero page，但位址 ' + hex16(valueInfo.value & 0xFFFF) +
              ' 超出 $00-$FF 範圍', 0);
          }
          return zpMode;
        }
        if (syntax.forceAbs) {
          if (!hasAbs) {
            fail('指令 ' + mnemonic + ' 沒有 absolute 模式，無法以 > 強制', 0);
          }
          return absMode;
        }
        if (valueInfo.known && valueInfo.value >= 0 &&
            valueInfo.value < 0x100 && hasZp) {
          return zpMode;
        }
        if (hasAbs) return absMode;
        return zpMode;
      }
    }
    fail('無法辨識的 operand 形式', 0);
    return null;
  }

  // 檢查 operand 數值範圍並回傳要編碼的位元組陣列（不含 opcode）
  function encodeOperand(mode, valueInfo, pc, mnemonic, isFinal) {
    var value = valueInfo.value;
    switch (mode) {
      case 'imp': case 'acc':
        return [];
      case 'imm':
        if (valueInfo.known && (value < -128 || value > 0xFF)) {
          fail('立即值 ' + value + ' 超出範圍（-128 到 255）；' +
            '取標籤位址請用 #<標籤 / #>標籤', 0);
        }
        return [value & 0xFF];
      case 'zp': case 'zpx': case 'zpy': case 'indx': case 'indy':
        if (valueInfo.known && (value < 0 || value > 0xFF)) {
          fail('zero page 位址 ' + hex16(value & 0xFFFF) +
            ' 超出 $00-$FF 範圍', 0);
        }
        return [value & 0xFF];
      case 'abs': case 'absx': case 'absy': case 'ind':
        if (valueInfo.known && (value < 0 || value > 0xFFFF)) {
          fail('位址 ' + value + ' 超出 $0000-$FFFF 範圍', 0);
        }
        return [value & 0xFF, (value >> 8) & 0xFF];
      case 'rel': {
        if (!valueInfo.known) return [0];
        var offset = value - (pc + 2);
        if (offset < -128 || offset > 127) {
          if (isFinal) {
            fail('分支目標 ' + hex16(value & 0xFFFF) + ' 距離太遠（' +
              offset + ' bytes，分支只能跳 -128 到 +127）；' +
              '請改用反向條件分支跳過 JMP', 0);
          }
          return [offset & 0xFF];
        }
        return [offset & 0xFF];
      }
    }
    fail('不認識的定址模式「' + mode + '」', 0);
    return [];
  }

  /* ============================================================
   * 十、組譯器主體：狀態、多輪收斂、位元組輸出
   * ------------------------------------------------------------
   * 策略：符號表跨輪保留；每輪重新走過展開後的行，
   * 依目前已知符號決定 zero page / absolute 長度。
   * 任一標籤位址或指令長度改變即標記 changed，再跑一輪，
   * 直到穩定為止，最後一輪才收集錯誤、清單與正式輸出。
   * 這同時處理前向參照與 zp/abs 長度收斂問題。
   * ============================================================ */

  function createAssemblyState(opts, opcodeIndex) {
    var mem = emu.MEM || {};
    return {
      opts: opts,
      opcodeIndex: opcodeIndex,
      origin: opts.origin != null ? opts.origin : (mem.ROM_START || 0x8000),
      bankSize: opts.bankSize || mem.ROM_BANK_SIZE || 0x4000,
      romStart: mem.ROM_START || 0x8000,
      romEnd: mem.ROM_END || 0xBFFF,
      symbols: {},        // 跨輪保留：名稱 -> 數值
      symbolKind: {},     // 名稱 -> 'label' | 'const' | 'local'
      symbolLine: {},     // 名稱 -> 定義行號
      referenced: {},     // 被參照過的符號（未使用警告用）
      lineSizes: {},      // 展開行索引 -> 上一輪指令長度
      changed: true,
      passes: 0
    };
  }

  // 每輪重置的執行狀態
  function createPassState(state, isFinal) {
    return {
      isFinal: isFinal,
      pc: state.origin,
      bank: 0,
      bankPcs: {},                 // bank -> 該 bank 上次的 pc
      banks: [new Uint8Array(state.bankSize)],
      written: [new Uint8Array(state.bankSize)], // 重疊偵測遮罩
      scope: '',                   // 目前全域標籤（區域標籤隸屬）
      definedThisPass: {},
      listing: [],
      errors: [],
      warnings: [],
      messages: [],
      pattern: null,               // Uint8Array(4096) 或 null
      patternPtr: 0,               // 下一張圖磚寫入位置（byte offset）
      tileExpect: null,            // {rows:[], remaining, line}
      palette: null,
      entryRecord: null,           // {exprText, scope, line}
      nmiRecord: null,
      irqRecord: null,
      firstRomPc: null,            // 第一個 ROM 輸出位址（預設進入點）
      bytesEmitted: 0,
      instructionCount: 0,
      ended: false
    };
  }

  function passError(pass, line, msg, col) {
    if (pass.isFinal) {
      pass.errors.push({ line: line, col: col || 0, msg: msg });
    }
  }
  function passWarn(pass, line, msg) {
    if (pass.isFinal) {
      pass.warnings.push({ line: line, col: 0, msg: msg });
    }
  }

  function ensureBank(state, pass, bankIndex) {
    while (pass.banks.length <= bankIndex) {
      pass.banks.push(new Uint8Array(state.bankSize));
      pass.written.push(new Uint8Array(state.bankSize));
    }
  }

  function isRomAddress(state, addr) {
    return addr >= state.romStart && addr <= state.romEnd;
  }

  // 輸出位元組：ROM 位址寫入目前 bank，RAM 位址只推進 pc（資料標籤區）
  // listingText 非 null 時記錄一筆清單
  function emitBytes(state, pass, bytes, lineObj, listingText) {
    var startAddr = pass.pc;
    if (bytes.length && isRomAddress(state, startAddr) &&
        pass.firstRomPc == null) {
      pass.firstRomPc = startAddr;
    }
    for (var i = 0; i < bytes.length; i++) {
      var addr = pass.pc;
      if (isRomAddress(state, addr)) {
        var offset = addr - state.romStart;
        if (offset >= state.bankSize) {
          passError(pass, lineObj.line,
            '輸出超出 ROM bank 範圍（位址 ' + hex16(addr) + '）');
        } else {
          ensureBank(state, pass, pass.bank);
          if (pass.written[pass.bank][offset] &&
              pass.banks[pass.bank][offset] !== (bytes[i] & 0xFF)) {
            passError(pass, lineObj.line,
              '位址 ' + hex16(addr) + '（bank ' + pass.bank +
              '）重複輸出且內容不同（.org 區段重疊？）');
          }
          pass.written[pass.bank][offset] = 1;
          pass.banks[pass.bank][offset] = bytes[i] & 0xFF;
        }
      } else if (addr > state.romEnd) {
        passError(pass, lineObj.line,
          '輸出位址 ' + hex16(addr & 0xFFFF) +
          ' 超出 ROM 範圍（' + hex16(state.romStart) + '-' +
          hex16(state.romEnd) + '），請檢查 .org');
      }
      pass.pc++;
      pass.bytesEmitted++;
    }
    if (listingText != null && pass.isFinal) {
      pass.listing.push({
        addr: startAddr,
        bytes: bytes.slice(),
        text: listingText,
        line: lineObj.line,
        bank: pass.bank
      });
    }
    return startAddr;
  }

  // 只推進 pc 不輸出（RAM 保留區、.res 於 RAM 等）
  function advancePc(state, pass, count, lineObj, listingText, fillByte) {
    if (isRomAddress(state, pass.pc)) {
      var bytes = [];
      for (var i = 0; i < count; i++) bytes.push(fillByte || 0);
      return emitBytes(state, pass, bytes, lineObj, listingText);
    }
    var startAddr = pass.pc;
    pass.pc += count;
    if (listingText != null && pass.isFinal) {
      pass.listing.push({
        addr: startAddr, bytes: [], text: listingText,
        line: lineObj.line, bank: pass.bank, reserved: count
      });
    }
    return startAddr;
  }

  // 定義符號（標籤/常數）：偵測重複定義與跨輪變化
  function defineSymbol(state, pass, key, value, kind, line, displayName) {
    if (hasOwn(pass.definedThisPass, key)) {
      if (state.symbols[key] !== value) {
        passError(pass, line, '符號「' + displayName + '」重複定義' +
          '（先前定義於第 ' + (state.symbolLine[key] || '?') + ' 行）');
      }
      return;
    }
    pass.definedThisPass[key] = true;
    if (!hasOwn(state.symbols, key) || state.symbols[key] !== value) {
      state.changed = true;
    }
    state.symbols[key] = value;
    state.symbolKind[key] = kind;
    state.symbolLine[key] = line;
  }

  // 在目前 pass 脈絡求值運算式文字；記錄參照符號
  function evalInPass(state, pass, exprText, line, pcOverride) {
    var ast = parseExprText(exprText);
    collectExprSymbols(ast).forEach(function (name) {
      state.referenced[name] = true;
    });
    return evalExpr(ast, {
      symbols: state.symbols, scope: pass.scope,
      pc: pcOverride != null ? pcOverride : pass.pc,
      builtins: emu.ASM_BUILTINS
    });
  }

  // 求值並要求已知；最終輪未知時報未定義符號錯誤
  function evalRequired(state, pass, exprText, line, whatDesc) {
    var result = evalInPass(state, pass, exprText, line);
    if (!result.known && pass.isFinal) {
      passError(pass, line, (whatDesc || '運算式') + '使用了未定義的符號「' +
        result.unknown.join('、') + '」');
    }
    return result;
  }

  /* ============================================================
   * 十一、單行處理：標籤、常數、指令
   * ============================================================ */

  // 處理一行開頭的標籤（可多個：a: b: LDA ...）
  // 回傳去除標籤後的剩餘文字；同時更新 pass.scope
  function consumeLabels(state, pass, code, lineObj) {
    var rest = code;
    for (;;) {
      var m = LABEL_PREFIX_RE.exec(rest);
      if (!m) break;
      var name = m[1];
      var after = trim(m[2]);
      // z: / a: 是 operand 強制修飾，不是標籤（只在行首誤判時防呆）
      if (/^(z|a)$/i.test(name) && after && !/^[A-Za-z_.]/.test(after)) break;
      if (name[0] === '@') {
        var localName = name.slice(1);
        if (!pass.scope) {
          passError(pass, lineObj.line,
            '區域標籤 @' + localName + ' 出現在任何全域標籤之前');
        }
        defineSymbol(state, pass, localSymbolKey(pass.scope, localName),
          pass.pc, 'local', lineObj.line, '@' + localName);
      } else {
        pass.scope = name;
        defineSymbol(state, pass, name, pass.pc, 'label',
          lineObj.line, name);
      }
      rest = after;
      if (!rest) break;
      // 標籤後若是常數賦值或指示詞，交給後續處理
      if (rest[0] === '.' || CONST_ASSIGN_RE.test(rest)) break;
    }
    return rest;
  }

  // 常數賦值 NAME = expr / NAME := expr
  function handleConstantAssign(state, pass, match, lineObj, code) {
    var name = match[1], exprText = match[3];
    try {
      var result = evalInPass(state, pass, exprText, lineObj.line);
      if (result.known) {
        defineSymbol(state, pass, name, result.value, 'const',
          lineObj.line, name);
      } else if (pass.isFinal) {
        passError(pass, lineObj.line, '常數 ' + name +
          ' 的運算式使用了未定義的符號「' + result.unknown.join('、') + '」');
      }
    } catch (e) {
      passError(pass, lineObj.line, '常數 ' + name + ' 定義錯誤：' + e.message, e.col);
    }
    if (pass.isFinal) {
      pass.listing.push({
        addr: pass.pc, bytes: [], text: code,
        line: lineObj.line, bank: pass.bank
      });
    }
  }

  // 指令組譯：查 opcode 表、選模式、編碼、輸出
  function assembleInstruction(state, pass, mnemonic, operandText, lineObj, code, expandedIndex) {
    var modes = state.opcodeIndex.byMnemonic[mnemonic];
    if (!modes) {
      var suggestion = nearestName(mnemonic, state.opcodeIndex.mnemonics);
      passError(pass, lineObj.line, '不認識的指令或巨集「' + mnemonic + '」' +
        (suggestion ? '（你是不是要打 ' + suggestion + '？）' : ''));
      return;
    }
    var syntax;
    try {
      syntax = parseOperandSyntax(operandText);
    } catch (e) {
      passError(pass, lineObj.line, e.message, e.col);
      return;
    }

    // 求值 operand（隱含/累加器無運算式）
    var valueInfo = { known: true, value: 0, unknown: [] };
    if (syntax.exprText != null) {
      try {
        valueInfo = evalInPass(state, pass, syntax.exprText, lineObj.line);
      } catch (e) {
        passError(pass, lineObj.line,
          'operand 運算式錯誤：' + e.message, e.col);
        return;
      }
      if (!valueInfo.known && pass.isFinal) {
        passError(pass, lineObj.line, '使用了未定義的符號「' +
          valueInfo.unknown.join('、') + '」');
      }
    }

    var mode;
    try {
      mode = selectMode(mnemonic, modes, syntax, valueInfo);
    } catch (e) {
      passError(pass, lineObj.line, e.message, e.col);
      return;
    }
    var entry = modes[mode];

    var operandBytes;
    try {
      operandBytes = encodeOperand(mode, valueInfo, pass.pc, mnemonic, pass.isFinal);
    } catch (e) {
      passError(pass, lineObj.line, e.message, e.col);
      // 錯誤時仍以正確長度推進，避免後續標籤位址全錯
      operandBytes = [];
      for (var i = 1; i < entry.size; i++) operandBytes.push(0);
    }

    // 長度變化偵測（zp/abs 收斂）
    if (state.lineSizes[expandedIndex] !== entry.size) {
      if (state.lineSizes[expandedIndex] != null) state.changed = true;
      state.lineSizes[expandedIndex] = entry.size;
    }

    if (!isRomAddress(state, pass.pc) && pass.pc <= state.romEnd) {
      passWarn(pass, lineObj.line,
        '指令位於 RAM 區（' + hex16(pass.pc) + '），不會寫入 ROM bank；' +
        '若這是資料標籤區請改用 .byte/.res');
    }
    pass.instructionCount++;
    emitBytes(state, pass, [entry.opcode].concat(operandBytes), lineObj, code);
  }

  /* ============================================================
   * 十二、指示詞處理
   * ============================================================ */

  var KNOWN_DIRECTIVES = [
    'org', 'bank', 'byte', 'db', 'word', 'dw', 'text', 'ascii', 'asciiz',
    'fill', 'res', 'ds', 'align', 'entry', 'nmi', 'irq', 'palette',
    'tile', 'tileat', 'define', 'undef', 'macro', 'endmacro', 'rept',
    'repeat', 'endr', 'endrepeat', 'if', 'ifdef', 'ifndef', 'elseif',
    'else', 'endif', 'include', 'assert', 'error', 'warning', 'print',
    'end', 'global', 'export', 'lobyte', 'hibyte', 'segment', 'zeropage',
    'code', 'data', 'bss'
  ];

  // 解析資料清單項目：字串或運算式，回傳位元組陣列
  // kind: 'byte' | 'word' | 'lobyte' | 'hibyte'
  function parseDataList(state, pass, argText, lineObj, kind, directiveName) {
    var bytes = [];
    if (!trim(argText)) {
      passError(pass, lineObj.line, '.' + directiveName + ' 需要至少一個值');
      return bytes;
    }
    var items = splitTopLevel(argText);
    items.forEach(function (item) {
      item = trim(item);
      if (!item) {
        passError(pass, lineObj.line, '.' + directiveName + ' 清單中有空項目（逗號多打了？）');
        return;
      }
      if (item[0] === '"') {
        try {
          var parsed = parseStringAt(item, 0);
          if (trim(item.slice(parsed.end)) !== '') {
            passError(pass, lineObj.line, '字串後面有多餘內容：「' +
              trim(item.slice(parsed.end)) + '」');
          }
          for (var ci = 0; ci < parsed.value.length; ci++) {
            var codePoint = parsed.value.charCodeAt(ci);
            if (codePoint > 0xFF) {
              passWarn(pass, lineObj.line, '字元「' + parsed.value[ci] +
                '」超出 ASCII 範圍，以低位元組 ' + hex8(codePoint) + ' 輸出');
            }
            if (kind === 'word') {
              bytes.push(codePoint & 0xFF, (codePoint >> 8) & 0xFF);
            } else if (kind === 'hibyte') {
              bytes.push((codePoint >> 8) & 0xFF);
            } else {
              bytes.push(codePoint & 0xFF);
            }
          }
        } catch (e) {
          passError(pass, lineObj.line, e.message, e.col);
        }
        return;
      }
      try {
        // $ 在資料清單中代表該項目本身的輸出位址
        var result = evalInPass(state, pass, item, lineObj.line,
          pass.pc + bytes.length);
        if (!result.known) {
          if (pass.isFinal) {
            passError(pass, lineObj.line, '.' + directiveName +
              ' 使用了未定義的符號「' + result.unknown.join('、') + '」');
          }
          // 未知值先以 0 佔位，長度固定不影響收斂
          if (kind === 'word') bytes.push(0, 0);
          else bytes.push(0);
          return;
        }
        var v = result.value;
        if (kind === 'byte') {
          if (v < -128 || v > 0xFF) {
            passError(pass, lineObj.line, '.byte 值 ' + v +
              ' 超出範圍（-128 到 255）');
          }
          bytes.push(v & 0xFF);
        } else if (kind === 'word') {
          if (v < -32768 || v > 0xFFFF) {
            passError(pass, lineObj.line, '.word 值 ' + v +
              ' 超出範圍（-32768 到 65535）');
          }
          bytes.push(v & 0xFF, (v >> 8) & 0xFF);
        } else if (kind === 'lobyte') {
          bytes.push(v & 0xFF);
        } else if (kind === 'hibyte') {
          bytes.push((v >> 8) & 0xFF);
        }
      } catch (e) {
        passError(pass, lineObj.line,
          '.' + directiveName + ' 運算式錯誤：' + e.message, e.col);
        if (kind === 'word') bytes.push(0, 0);
        else bytes.push(0);
      }
    });
    return bytes;
  }

  // .text / .ascii / .asciiz：字串與數值混合清單
  function parseTextList(state, pass, argText, lineObj, directiveName) {
    var bytes = parseDataList(state, pass, argText, lineObj, 'byte', directiveName);
    if (directiveName === 'asciiz') bytes.push(0);
    return bytes;
  }

  // 圖磚寫入 pattern buffer（用核心 tileFromStrings，缺席時自行編碼）
  function writeTile(state, pass, rows, lineObj) {
    if (!pass.pattern) pass.pattern = new Uint8Array(PATTERN_SIZE);
    if (pass.patternPtr + 16 > PATTERN_SIZE) {
      passError(pass, lineObj.line,
        'pattern table 已滿（256 張圖磚），無法再加入 .tile');
      return;
    }
    var tileBytes;
    if (typeof emu.tileFromStrings === 'function') {
      tileBytes = emu.tileFromStrings(rows);
    } else {
      tileBytes = new Uint8Array(16);
      for (var y = 0; y < 8; y++) {
        var lo = 0, hi = 0, row = rows[y] || '';
        for (var x = 0; x < 8; x++) {
          var ch = row[x] || '.';
          var v = (ch >= '1' && ch <= '3') ? ch.charCodeAt(0) - 48 : 0;
          if (v & 1) lo |= 1 << (7 - x);
          if (v & 2) hi |= 1 << (7 - x);
        }
        tileBytes[y] = lo;
        tileBytes[y + 8] = hi;
      }
    }
    pass.pattern.set(tileBytes, pass.patternPtr);
    pass.patternPtr += 16;
  }

  // 驗證一列圖磚字串（8 字元，字元集 . 0 1 2 3 與空白）
  function validateTileRow(pass, row, lineObj) {
    if (row.length > 8) {
      passError(pass, lineObj.line,
        '圖磚列超過 8 個字元（「' + row + '」共 ' + row.length + ' 字元）');
      return row.slice(0, 8);
    }
    for (var i = 0; i < row.length; i++) {
      if ('.0123 '.indexOf(row[i]) < 0) {
        passError(pass, lineObj.line, '圖磚列有不合法字元「' + row[i] +
          '」（只能用 . 1 2 3）');
        break;
      }
    }
    var padded = row;
    while (padded.length < 8) padded += '.';
    return padded;
  }

  // .tile / .tileat：同行給 8 個字串，或接下來 8 行各一個字串
  function handleTileDirective(state, pass, dir, lineObj, code) {
    var arg = dir.arg;
    if (dir.name === 'tileat') {
      var commaPos = findTopLevel(arg, ',');
      var indexText = commaPos >= 0 ? trim(arg.slice(0, commaPos)) : trim(arg);
      var restArg = commaPos >= 0 ? trim(arg.slice(commaPos + 1)) : '';
      try {
        var idxResult = evalRequired(state, pass, indexText, lineObj.line,
          '.tileat 索引');
        if (idxResult.known) {
          if (idxResult.value < 0 || idxResult.value > 255) {
            passError(pass, lineObj.line, '.tileat 索引 ' + idxResult.value +
              ' 超出範圍（0-255）');
          } else {
            pass.patternPtr = idxResult.value * 16;
          }
        }
      } catch (e) {
        passError(pass, lineObj.line, '.tileat 索引錯誤：' + e.message, e.col);
      }
      arg = restArg;
    }
    var rows = [];
    if (trim(arg)) {
      splitTopLevel(arg).forEach(function (item) {
        item = trim(item);
        if (!item) return;
        if (item[0] !== '"') {
          passError(pass, lineObj.line,
            '.tile 的每一列必須是字串（如 "....11.."），收到「' + item + '」');
          return;
        }
        try {
          rows.push(validateTileRow(pass, parseStringAt(item, 0).value, lineObj));
        } catch (e) {
          passError(pass, lineObj.line, e.message, e.col);
        }
      });
    }
    if (rows.length > 8) {
      passError(pass, lineObj.line, '.tile 最多 8 列，收到 ' + rows.length + ' 列');
      rows = rows.slice(0, 8);
    }
    if (rows.length === 8) {
      writeTile(state, pass, rows, lineObj);
      if (pass.isFinal) {
        pass.listing.push({
          addr: pass.pc, bytes: [], text: code,
          line: lineObj.line, bank: pass.bank
        });
      }
    } else {
      // 不足 8 列：接下來幾行補齊
      pass.tileExpect = {
        rows: rows, remaining: 8 - rows.length, line: lineObj.line
      };
      if (pass.isFinal) {
        pass.listing.push({
          addr: pass.pc, bytes: [], text: code,
          line: lineObj.line, bank: pass.bank
        });
      }
    }
  }

  // 補齊 .tile 的後續列（每行一個字串）
  function consumeTileRow(state, pass, code, lineObj) {
    var text = trim(code);
    if (!text) return; // 空行略過
    if (text[0] !== '"') {
      passError(pass, lineObj.line,
        '.tile 還缺 ' + pass.tileExpect.remaining +
        ' 列圖磚字串，卻遇到「' + text + '」');
      pass.tileExpect = null;
      return;
    }
    try {
      var row = validateTileRow(pass, parseStringAt(text, 0).value, lineObj);
      pass.tileExpect.rows.push(row);
      pass.tileExpect.remaining--;
      if (pass.isFinal) {
        pass.listing.push({
          addr: pass.pc, bytes: [], text: code,
          line: lineObj.line, bank: pass.bank
        });
      }
      if (pass.tileExpect.remaining === 0) {
        writeTile(state, pass, pass.tileExpect.rows, lineObj);
        pass.tileExpect = null;
      }
    } catch (e) {
      passError(pass, lineObj.line, e.message, e.col);
      pass.tileExpect = null;
    }
  }

  // .palette：32 個主色盤索引
  function handlePalette(state, pass, dir, lineObj, code) {
    var items = splitTopLevel(dir.arg).map(trim).filter(function (s) { return s; });
    var values = [];
    items.forEach(function (item) {
      try {
        var result = evalInPass(state, pass, item, lineObj.line);
        if (!result.known) {
          if (pass.isFinal) {
            passError(pass, lineObj.line, '.palette 使用了未定義的符號「' +
              result.unknown.join('、') + '」');
          }
          values.push(0);
          return;
        }
        if (result.value < 0 || result.value > 63) {
          passError(pass, lineObj.line, '.palette 色號 ' + result.value +
            ' 超出主色盤範圍（0-63）');
        }
        values.push(result.value & 0x3F);
      } catch (e) {
        passError(pass, lineObj.line, '.palette 運算式錯誤：' + e.message, e.col);
        values.push(0);
      }
    });
    if (values.length !== 32) {
      passError(pass, lineObj.line, '.palette 需要恰好 32 個色號，收到 ' +
        values.length + ' 個');
    }
    while (values.length < 32) values.push(0);
    pass.palette = values.slice(0, 32);
    if (pass.isFinal) {
      pass.listing.push({
        addr: pass.pc, bytes: [], text: code,
        line: lineObj.line, bank: pass.bank
      });
    }
  }

  // 指示詞分派
  function handleDirective(state, pass, dir, lineObj, code) {
    var name = dir.name, arg = dir.arg;
    switch (name) {
      case 'org': {
        var orgParts = splitTopLevel(arg);
        try {
          var orgResult = evalRequired(state, pass, trim(orgParts[0]),
            lineObj.line, '.org 位址');
          if (orgResult.known) {
            var addr = orgResult.value;
            if (addr < 0 || addr > state.romEnd) {
              passError(pass, lineObj.line, '.org 位址 ' + hex16(addr & 0xFFFF) +
                ' 超出範圍（RAM $0000-$7FFF 或 ROM ' + hex16(state.romStart) +
                '-' + hex16(state.romEnd) + '）');
            } else {
              pass.pc = addr;
              pass.bankPcs[pass.bank] = addr;
            }
          }
          if (orgParts.length > 1) {
            var bankResult = evalRequired(state, pass, trim(orgParts[1]),
              lineObj.line, '.org bank');
            if (bankResult.known) switchBank(state, pass, bankResult.value, lineObj);
          }
        } catch (e) {
          passError(pass, lineObj.line, '.org 錯誤：' + e.message, e.col);
        }
        break;
      }
      case 'bank': {
        try {
          var bankRes = evalRequired(state, pass, arg, lineObj.line, '.bank 編號');
          if (bankRes.known) switchBank(state, pass, bankRes.value, lineObj);
        } catch (e) {
          passError(pass, lineObj.line, '.bank 錯誤：' + e.message, e.col);
        }
        break;
      }
      case 'zeropage':
        pass.pc = 0x0000;
        break;
      case 'code':
        pass.pc = state.origin;
        break;
      case 'data':
        pass.pc = 0x0200;
        break;
      case 'bss':
        pass.pc = 0x0400;
        break;
      case 'segment': {
        // .segment "CODE"/"ZEROPAGE"/"DATA"/"BSS" 簡化對應
        var segName = trim(arg).replace(/^"|"$/g, '').toUpperCase();
        if (segName === 'CODE' || segName === 'ROM') pass.pc = state.origin;
        else if (segName === 'ZEROPAGE' || segName === 'ZP') pass.pc = 0x0000;
        else if (segName === 'DATA') pass.pc = 0x0200;
        else if (segName === 'BSS') pass.pc = 0x0400;
        else {
          passError(pass, lineObj.line, '不認識的 .segment「' + segName +
            '」（支援 CODE/ZEROPAGE/DATA/BSS，或改用 .org）');
        }
        break;
      }
      case 'byte': case 'db':
        emitBytes(state, pass,
          parseDataList(state, pass, arg, lineObj, 'byte', name), lineObj, code);
        break;
      case 'word': case 'dw':
        emitBytes(state, pass,
          parseDataList(state, pass, arg, lineObj, 'word', name), lineObj, code);
        break;
      case 'lobyte':
        emitBytes(state, pass,
          parseDataList(state, pass, arg, lineObj, 'lobyte', name), lineObj, code);
        break;
      case 'hibyte':
        emitBytes(state, pass,
          parseDataList(state, pass, arg, lineObj, 'hibyte', name), lineObj, code);
        break;
      case 'text': case 'ascii': case 'asciiz':
        emitBytes(state, pass,
          parseTextList(state, pass, arg, lineObj, name), lineObj, code);
        break;
      case 'fill': case 'res': case 'ds': {
        var fillParts = splitTopLevel(arg);
        try {
          var countRes = evalInPass(state, pass, trim(fillParts[0]), lineObj.line);
          if (!countRes.known) {
            if (pass.isFinal) {
              passError(pass, lineObj.line, '.' + name +
                ' 數量使用了未定義的符號「' + countRes.unknown.join('、') + '」');
            }
            break;
          }
          var count = countRes.value;
          if (count < 0 || count > 0x10000) {
            passError(pass, lineObj.line, '.' + name + ' 數量 ' + count +
              ' 超出合理範圍（0-65536）');
            break;
          }
          var fillValue = 0;
          if (fillParts.length > 1 && trim(fillParts[1])) {
            var fillRes = evalInPass(state, pass, trim(fillParts[1]), lineObj.line);
            if (fillRes.known) fillValue = fillRes.value & 0xFF;
            else if (pass.isFinal) {
              passError(pass, lineObj.line, '.' + name +
                ' 填值使用了未定義的符號「' + fillRes.unknown.join('、') + '」');
            }
          }
          if (name === 'fill' || fillParts.length > 1) {
            advancePc(state, pass, count, lineObj, code, fillValue);
          } else {
            advancePc(state, pass, count, lineObj, code, 0);
          }
        } catch (e) {
          passError(pass, lineObj.line, '.' + name + ' 錯誤：' + e.message, e.col);
        }
        break;
      }
      case 'align': {
        var alignParts = splitTopLevel(arg);
        try {
          var alignRes = evalRequired(state, pass, trim(alignParts[0]),
            lineObj.line, '.align 對齊值');
          if (alignRes.known) {
            var alignment = alignRes.value;
            if (alignment <= 0 || alignment > 0x4000) {
              passError(pass, lineObj.line, '.align 對齊值 ' + alignment +
                ' 不合理（應為 1-16384）');
              break;
            }
            var alignFill = 0;
            if (alignParts.length > 1 && trim(alignParts[1])) {
              var afRes = evalInPass(state, pass, trim(alignParts[1]), lineObj.line);
              if (afRes.known) alignFill = afRes.value & 0xFF;
            }
            var remainder = pass.pc % alignment;
            var padCount = remainder === 0 ? 0 : alignment - remainder;
            advancePc(state, pass, padCount, lineObj, code, alignFill);
          }
        } catch (e) {
          passError(pass, lineObj.line, '.align 錯誤：' + e.message, e.col);
        }
        break;
      }
      case 'entry': case 'nmi': case 'irq': {
        var record = { exprText: arg, scope: pass.scope, line: lineObj.line };
        if (!trim(arg)) {
          passError(pass, lineObj.line, '.' + name + ' 需要標籤或位址');
          break;
        }
        if (name === 'entry') pass.entryRecord = record;
        else if (name === 'nmi') pass.nmiRecord = record;
        else pass.irqRecord = record;
        if (pass.isFinal) {
          pass.listing.push({
            addr: pass.pc, bytes: [], text: code,
            line: lineObj.line, bank: pass.bank
          });
        }
        break;
      }
      case 'palette':
        handlePalette(state, pass, dir, lineObj, code);
        break;
      case 'tile': case 'tileat':
        handleTileDirective(state, pass, dir, lineObj, code);
        break;
      case 'define': {
        var defMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*(.*)$/.exec(arg);
        if (!defMatch) {
          passError(pass, lineObj.line, '.define 需要常數名稱');
          break;
        }
        if (!trim(defMatch[2])) {
          defineSymbol(state, pass, defMatch[1], 1, 'const',
            lineObj.line, defMatch[1]);
        } else {
          handleConstantAssign(state, pass,
            [null, defMatch[1], '=', defMatch[2]], lineObj, code);
        }
        break;
      }
      case 'undef': {
        var undefName = trim(arg.split(/\s+/)[0] || '');
        if (undefName) {
          delete state.symbols[undefName];
          delete pass.definedThisPass[undefName];
        }
        break;
      }
      case 'assert': {
        var assertParts = splitTopLevel(arg);
        try {
          var assertRes = evalInPass(state, pass, trim(assertParts[0]), lineObj.line);
          if (pass.isFinal) {
            if (!assertRes.known) {
              passError(pass, lineObj.line, '.assert 使用了未定義的符號「' +
                assertRes.unknown.join('、') + '」');
            } else if (!assertRes.value) {
              var assertMsg = '斷言失敗：' + trim(assertParts[0]);
              if (assertParts.length > 1 && trim(assertParts[1])[0] === '"') {
                try {
                  assertMsg = parseStringAt(trim(assertParts[1]), 0).value;
                } catch (e2) { /* 保留預設訊息 */ }
              }
              passError(pass, lineObj.line, assertMsg);
            }
          }
        } catch (e) {
          passError(pass, lineObj.line, '.assert 錯誤：' + e.message, e.col);
        }
        break;
      }
      case 'error': case 'warning': case 'print': {
        if (!pass.isFinal) break;
        var messageText = trim(arg);
        if (messageText[0] === '"') {
          try { messageText = parseStringAt(messageText, 0).value; }
          catch (e) { /* 保留原文 */ }
        } else if (messageText) {
          try {
            var printRes = evalInPass(state, pass, messageText, lineObj.line);
            if (printRes.known) {
              messageText = messageText + ' = ' + printRes.value +
                '（' + hex16(printRes.value & 0xFFFF) + '）';
            }
          } catch (e) { /* 保留原文 */ }
        }
        if (name === 'error') passError(pass, lineObj.line, messageText || '.error');
        else if (name === 'warning') passWarn(pass, lineObj.line, messageText);
        else pass.messages.push({ line: lineObj.line, msg: messageText });
        break;
      }
      case 'global': case 'export': {
        // 所有符號本來就全數匯出，此指示詞僅作文件用途
        if (pass.isFinal) {
          pass.listing.push({
            addr: pass.pc, bytes: [], text: code,
            line: lineObj.line, bank: pass.bank
          });
        }
        break;
      }
      case 'end':
        pass.ended = true;
        break;
      case 'include':
        passError(pass, lineObj.line,
          '.include 不支援：KC-8 組譯器只處理單一原始碼，請把被包含的內容直接貼進來');
        break;
      case 'macro': case 'endmacro': case 'rept': case 'repeat':
      case 'endr': case 'endrepeat': case 'if': case 'ifdef':
      case 'ifndef': case 'elseif': case 'else': case 'endif':
        passError(pass, lineObj.line,
          '.' + name + ' 出現在不預期的位置（前置處理未配對）');
        break;
      default: {
        var suggestion = nearestName(name, KNOWN_DIRECTIVES);
        passError(pass, lineObj.line, '不認識的指示詞「.' + name + '」' +
          (suggestion ? '（你是不是要打 .' + suggestion + '？）' : ''));
      }
    }
  }

  // 切換輸出 bank（各自記住 pc）
  function switchBank(state, pass, bankIndex, lineObj) {
    if (bankIndex < 0 || bankIndex >= MAX_BANKS) {
      passError(pass, lineObj.line, '.bank 編號 ' + bankIndex +
        ' 超出範圍（0-' + (MAX_BANKS - 1) + '）');
      return;
    }
    pass.bankPcs[pass.bank] = pass.pc;
    pass.bank = bankIndex;
    ensureBank(state, pass, bankIndex);
    pass.pc = hasOwn(pass.bankPcs, bankIndex)
      ? pass.bankPcs[bankIndex] : state.origin;
  }

  /* ============================================================
   * 十三、單輪組譯與 assemble() 入口
   * ============================================================ */

  function runPass(state, lines, isFinal) {
    var pass = createPassState(state, isFinal);
    state.changed = false;
    for (var idx = 0; idx < lines.length; idx++) {
      if (pass.ended) break;
      var lineObj = lines[idx];
      var code = trim(stripComment(lineObj.text));

      // .tile 後續列優先消費
      if (pass.tileExpect) {
        consumeTileRow(state, pass, code, lineObj);
        continue;
      }
      if (!code) continue;

      // 標籤（可能多個）
      var rest = consumeLabels(state, pass, code, lineObj);
      if (!rest) {
        if (pass.isFinal) {
          pass.listing.push({
            addr: pass.pc, bytes: [], text: code,
            line: lineObj.line, bank: pass.bank
          });
        }
        continue;
      }

      // 指示詞
      var dir = directiveOf(rest);
      if (dir) {
        handleDirective(state, pass, dir, lineObj, code);
        continue;
      }

      // 常數賦值
      var constMatch = CONST_ASSIGN_RE.exec(rest);
      if (constMatch) {
        handleConstantAssign(state, pass, constMatch, lineObj, code);
        continue;
      }

      // 指令：助記碼 + operand
      var instrMatch = /^([A-Za-z][A-Za-z0-9]*)\b\s*(.*)$/.exec(rest);
      if (!instrMatch) {
        passError(pass, lineObj.line, '無法辨識的敘述：「' + code + '」');
        continue;
      }
      assembleInstruction(state, pass, instrMatch[1].toUpperCase(),
        instrMatch[2], lineObj, code, idx);
    }
    if (pass.tileExpect) {
      passError(pass, pass.tileExpect.line,
        '.tile 圖磚列不足 8 列（還缺 ' + pass.tileExpect.remaining + ' 列）');
      pass.tileExpect = null;
    }
    return pass;
  }

  // 解析 .entry/.nmi/.irq 記錄為位址
  function resolveVectorRecord(state, pass, record, directiveName) {
    if (!record) return null;
    try {
      var ast = parseExprText(record.exprText);
      var result = evalExpr(ast, {
        symbols: state.symbols, scope: record.scope, pc: state.origin,
        builtins: emu.ASM_BUILTINS
      });
      if (!result.known) {
        pass.errors.push({
          line: record.line, col: 0,
          msg: '.' + directiveName + ' 使用了未定義的符號「' +
            result.unknown.join('、') + '」'
        });
        return null;
      }
      if (result.value < 0 || result.value > 0xFFFF) {
        pass.errors.push({
          line: record.line, col: 0,
          msg: '.' + directiveName + ' 位址 ' + result.value +
            ' 超出 $0000-$FFFF 範圍'
        });
        return null;
      }
      return result.value;
    } catch (e) {
      pass.errors.push({
        line: record.line, col: e.col || 0,
        msg: '.' + directiveName + ' 錯誤：' + e.message
      });
      return null;
    }
  }

  // 組織對外 symbols：全域符號原名、區域標籤以「全域.@區域」呈現，
  // 若區域名稱全域唯一，額外提供「@區域」別名方便查詢
  function buildResultSymbols(state) {
    var symbols = {};
    var localCounts = {};
    Object.keys(state.symbols).forEach(function (key) {
      symbols[key] = state.symbols[key];
      var dotAt = key.indexOf('.@');
      if (dotAt >= 0) {
        var localName = key.slice(dotAt + 1); // 含 @
        localCounts[localName] = (localCounts[localName] || 0) + 1;
      }
    });
    Object.keys(state.symbols).forEach(function (key) {
      var dotAt = key.indexOf('.@');
      if (dotAt >= 0) {
        var localName = key.slice(dotAt + 1);
        if (localCounts[localName] === 1 && !hasOwn(symbols, localName)) {
          symbols[localName] = state.symbols[key];
        }
      }
    });
    return symbols;
  }

  function dedupeDiagnostics(list) {
    var seen = {}, out = [];
    list.forEach(function (d) {
      var key = d.line + '|' + d.col + '|' + d.msg;
      if (!seen[key]) { seen[key] = true; out.push(d); }
    });
    out.sort(function (a, b) { return a.line - b.line || a.col - b.col; });
    return out;
  }

  /**
   * 組譯 KC-8 原始碼。
   * @param {string} source 組合語言原始碼
   * @param {object} [opts] {origin=0x8000, bankSize, entry}
   * @returns {{ok, errors, warnings, banks, entry, nmi, irq,
   *            symbols, listing, pattern, palette, messages, stats}}
   */
  emu.assemble = function (source, opts) {
    opts = opts || {};
    var errors = [], warnings = [];
    var opcodeIndex = buildOpcodeIndex();
    var bankSize = opts.bankSize ||
      (emu.MEM && emu.MEM.ROM_BANK_SIZE) || 0x4000;
    var origin = opts.origin != null ? opts.origin
      : ((emu.MEM && emu.MEM.ROM_START) || 0x8000);

    function emptyResult(extraErrors) {
      return {
        ok: false,
        errors: dedupeDiagnostics(errors.concat(extraErrors || [])),
        warnings: dedupeDiagnostics(warnings),
        banks: [new Uint8Array(bankSize)],
        entry: origin, nmi: 0, irq: 0,
        symbols: {}, listing: [],
        pattern: null, palette: null, messages: [],
        stats: { passes: 0, expandedLines: 0, bytesEmitted: 0, instructions: 0 }
      };
    }

    if (typeof source !== 'string') {
      errors.push({ line: 0, col: 0, msg: '組譯原始碼必須是字串' });
      return emptyResult();
    }
    if (!opcodeIndex.ok) {
      opcodeIndex.problems.forEach(function (p) {
        errors.push({ line: 0, col: 0, msg: p });
      });
      return emptyResult();
    }
    opcodeIndex.problems.forEach(function (p) {
      warnings.push({ line: 0, col: 0, msg: 'opcode 表注意：' + p });
    });

    // 前置處理（巨集/.rept/條件組譯）
    var expandedLines = preprocess(source, errors, warnings);

    // 多輪收斂
    var state = createAssemblyState(
      { origin: origin, bankSize: bankSize }, opcodeIndex);
    var pass = null;
    var maxPasses = opts.maxPasses || MAX_ASSEMBLY_PASSES;
    for (var iter = 0; iter < maxPasses; iter++) {
      pass = runPass(state, expandedLines, false);
      state.passes++;
      if (!state.changed && iter >= 1) break;
    }
    if (state.changed) {
      warnings.push({
        line: 0, col: 0,
        msg: '組譯在 ' + maxPasses + ' 輪內未完全收斂（標籤位址仍在變動），' +
          '結果可能不正確，請檢查 zero page/absolute 邊界附近的標籤'
      });
    }

    // 最終輪：收集錯誤、清單與正式輸出
    var finalPass = runPass(state, expandedLines, true);
    state.passes++;
    errors = errors.concat(finalPass.errors);
    warnings = warnings.concat(finalPass.warnings);

    // 中斷/進入點向量
    var entry = resolveVectorRecord(state, finalPass,
      finalPass.entryRecord, 'entry');
    var nmi = resolveVectorRecord(state, finalPass, finalPass.nmiRecord, 'nmi');
    var irq = resolveVectorRecord(state, finalPass, finalPass.irqRecord, 'irq');
    if (entry == null) {
      entry = opts.entry != null ? opts.entry
        : (finalPass.firstRomPc != null ? finalPass.firstRomPc : origin);
    }
    if (nmi == null) nmi = 0;
    if (irq == null) irq = 0;

    // 未使用符號提示（僅常數與標籤，區域標籤不提示以免吵雜）
    if (opts.warnUnused) {
      Object.keys(state.symbols).forEach(function (key) {
        if (state.symbolKind[key] === 'local') return;
        if (!state.referenced[key] &&
            key !== 'start' && key !== 'main' && key !== 'reset') {
          warnings.push({
            line: state.symbolLine[key] || 0, col: 0,
            msg: '符號「' + key + '」已定義但從未被參照'
          });
        }
      });
    }

    errors = dedupeDiagnostics(errors);
    warnings = dedupeDiagnostics(warnings);

    return {
      ok: errors.length === 0,
      errors: errors,
      warnings: warnings,
      banks: finalPass.banks,
      entry: entry,
      nmi: nmi,
      irq: irq,
      symbols: buildResultSymbols(state),
      listing: finalPass.listing,
      pattern: finalPass.pattern,
      palette: finalPass.palette,
      messages: finalPass.messages,
      stats: {
        passes: state.passes,
        expandedLines: expandedLines.length,
        bytesEmitted: finalPass.bytesEmitted,
        instructions: finalPass.instructionCount
      }
    };
  };

  // 便利包裝：組譯並直接打包成卡帶物件（需核心 cartFromAssembly）
  emu.assembleToCart = function (source, meta, opts) {
    var result = emu.assemble(source, opts);
    if (!result.ok) return { ok: false, result: result, cart: null };
    var cart = null;
    if (typeof emu.cartFromAssembly === 'function') {
      cart = emu.cartFromAssembly(result, meta || {});
    } else {
      cart = {
        title: (meta && meta.title) || '未命名卡帶',
        author: (meta && meta.author) || 'WhiskyBoss',
        desc: (meta && meta.desc) || '',
        version: (meta && meta.version) || 1,
        entry: result.entry, nmi: result.nmi, irq: result.irq,
        banks: result.banks, pattern: result.pattern,
        palette: result.palette
      };
    }
    return { ok: true, result: result, cart: cart };
  };

  /* ============================================================
   * 十四、組譯清單格式化
   * ============================================================ */

  function formatBytesColumn(bytes, maxShow) {
    maxShow = maxShow || 8;
    var parts = [];
    for (var i = 0; i < Math.min(bytes.length, maxShow); i++) {
      parts.push(hexN(bytes[i] & 0xFF, 2));
    }
    var text = parts.join(' ');
    if (bytes.length > maxShow) text += ' …（共 ' + bytes.length + ' bytes）';
    return text;
  }

  emu.formatListing = function (result, opts) {
    opts = opts || {};
    if (!result || !isArray(result.listing)) return '（無組譯清單）';
    var lines = [];
    lines.push('KC-8 組譯清單');
    lines.push('進入點 ' + hex16(result.entry || 0) +
      '　NMI ' + hex16(result.nmi || 0) +
      '　IRQ ' + hex16(result.irq || 0) +
      '　bank 數 ' + (result.banks ? result.banks.length : 0));
    lines.push(repeatChar('-', 72));
    lines.push(padRight('行號', 6) + padRight('位址', 8) +
      padRight('機器碼', 26) + '原始碼');
    lines.push(repeatChar('-', 72));

    var currentBank = null;
    result.listing.forEach(function (entry) {
      if (entry.bank != null && entry.bank !== currentBank &&
          result.banks && result.banks.length > 1) {
        currentBank = entry.bank;
        lines.push('--- bank ' + currentBank + ' ---');
      }
      var bytesText = entry.bytes && entry.bytes.length
        ? formatBytesColumn(entry.bytes)
        : (entry.reserved ? '（保留 ' + entry.reserved + ' bytes）' : '');
      lines.push(
        padLeft(String(entry.line), 5) + ' ' +
        padRight(hex16(entry.addr & 0xFFFF), 7) + ' ' +
        padRight(bytesText, 25) + ' ' +
        entry.text
      );
    });

    if (opts.symbols !== false && result.symbols) {
      var names = Object.keys(result.symbols).sort();
      if (names.length) {
        lines.push(repeatChar('-', 72));
        lines.push('符號表（' + names.length + ' 個）');
        names.forEach(function (name) {
          lines.push('  ' + padRight(name, 28) +
            hex16(result.symbols[name] & 0xFFFF) +
            '  (' + result.symbols[name] + ')');
        });
      }
    }

    if (result.errors && result.errors.length) {
      lines.push(repeatChar('-', 72));
      lines.push('錯誤（' + result.errors.length + ' 個）');
      result.errors.forEach(function (e) {
        lines.push('  第 ' + e.line + ' 行：' + e.msg);
      });
    }
    if (result.warnings && result.warnings.length) {
      lines.push(repeatChar('-', 72));
      lines.push('警告（' + result.warnings.length + ' 個）');
      result.warnings.forEach(function (w) {
        lines.push('  第 ' + w.line + ' 行：' + w.msg);
      });
    }
    if (result.stats) {
      lines.push(repeatChar('-', 72));
      lines.push('統計：' + result.stats.instructions + ' 道指令、輸出 ' +
        result.stats.bytesEmitted + ' bytes、組譯 ' +
        result.stats.passes + ' 輪、展開後 ' +
        result.stats.expandedLines + ' 行');
    }
    return lines.join('\n');
  };

  function repeatChar(ch, count) {
    var out = '';
    for (var i = 0; i < count; i++) out += ch;
    return out;
  }

  /* ============================================================
   * 十五、反組譯器
   * operand 格式與組譯器語法一致，保證往返（roundtrip）：
   *   #$12、$12、$1234、$12,X、($12,X)、($12),Y、($1234)、A
   * 分支顯示目標位址 $XXXX；absolute 但數值 <$100 時加上 > 前綴
   * 強制 absolute，避免重新組譯時被自動縮成 zero page。
   * 未知 opcode 輸出 .byte $XX。
   * ============================================================ */

  // 依模式格式化 operand 文字
  function formatOperand(mode, operandValue, addr, size, opts) {
    opts = opts || {};
    var symbolName = null;
    if (opts.symbolsByAddr) {
      var targetForSymbol = mode === 'rel'
        ? (addr + size + toSigned8(operandValue)) & 0xFFFF
        : operandValue;
      symbolName = opts.symbolsByAddr[targetForSymbol] || null;
    }
    switch (mode) {
      case 'imp': return '';
      case 'acc': return 'A';
      case 'imm': return '#' + hex8(operandValue);
      case 'zp': return symbolName || hex8(operandValue);
      case 'zpx': return (symbolName || hex8(operandValue)) + ',X';
      case 'zpy': return (symbolName || hex8(operandValue)) + ',Y';
      case 'abs':
        if (symbolName) return symbolName;
        // 數值雖小但編碼為 absolute：加 > 強制，避免往返時縮短
        return operandValue < 0x100
          ? '>' + hex16(operandValue) : hex16(operandValue);
      case 'absx':
        if (symbolName) return symbolName + ',X';
        return (operandValue < 0x100
          ? '>' + hex16(operandValue) : hex16(operandValue)) + ',X';
      case 'absy':
        if (symbolName) return symbolName + ',Y';
        return (operandValue < 0x100
          ? '>' + hex16(operandValue) : hex16(operandValue)) + ',Y';
      case 'indx': return '(' + hex8(operandValue) + ',X)';
      case 'indy': return '(' + hex8(operandValue) + '),Y';
      case 'ind': return '(' + (symbolName || hex16(operandValue)) + ')';
      case 'rel': {
        var target = (addr + size + toSigned8(operandValue)) & 0xFFFF;
        return symbolName || hex16(target);
      }
    }
    return hex8(operandValue);
  }

  function toSigned8(v) {
    v &= 0xFF;
    return v >= 128 ? v - 256 : v;
  }

  // 建立位址 -> 符號名對照（給反組譯標籤顯示）
  function buildSymbolsByAddr(symbols) {
    if (!symbols) return null;
    var map = {};
    Object.keys(symbols).forEach(function (name) {
      if (name.indexOf('.@') >= 0 || name[0] === '@') return;
      var addr = symbols[name] & 0xFFFF;
      if (!hasOwn(map, addr)) map[addr] = name;
    });
    return map;
  }

  /**
   * 反組譯單道指令。
   * @param {function|Uint8Array|Array} readFn 讀取函式 readFn(addr)->byte，
   *        或位元組陣列（以 addr 為索引）
   * @param {number} addr 指令位址
   * @param {object} [opts] {symbols, lowercase}
   * @returns {{addr, bytes, text, size, mn, mode, operand, cycles}}
   */
  emu.disassembleOne = function (readFn, addr, opts) {
    opts = opts || {};
    addr = addr & 0xFFFF;
    function readByte(a) {
      var v;
      if (typeof readFn === 'function') v = readFn(a & 0xFFFF);
      else if (readFn && typeof readFn.length === 'number') v = readFn[a];
      else v = 0;
      return (v == null ? 0 : v) & 0xFF;
    }
    var opcode = readByte(addr);
    var table = emu.OPCODES;
    var raw = table && table[opcode];
    if (!raw || !raw.mn || !hasOwn(MODE_SIZE, raw.mode)) {
      return {
        addr: addr, bytes: [opcode],
        text: '.byte ' + hex8(opcode),
        size: 1, mn: null, mode: null, operand: opcode, cycles: 0
      };
    }
    var mn = String(raw.mn).toUpperCase();
    var mode = raw.mode;
    var size = MODE_SIZE[mode];
    var bytes = [opcode];
    var operand = 0;
    if (size >= 2) {
      bytes.push(readByte(addr + 1));
      operand = bytes[1];
    }
    if (size >= 3) {
      bytes.push(readByte(addr + 2));
      operand = bytes[1] | (bytes[2] << 8);
    }
    var operandText = formatOperand(mode, operand, addr, size, {
      symbolsByAddr: opts.symbolsByAddr || buildSymbolsByAddr(opts.symbols)
    });
    var text = operandText ? mn + ' ' + operandText : mn;
    if (opts.lowercase) text = text.toLowerCase();
    return {
      addr: addr, bytes: bytes, text: text, size: size,
      mn: mn, mode: mode, operand: operand,
      cycles: raw.cycles != null ? raw.cycles : 0
    };
  };

  /**
   * 反組譯一段位元組。
   * @param {Uint8Array|Array} bytes
   * @param {number} startAddr 起始位址
   * @param {object} [opts] {count 最大指令數, symbols, lowercase}
   * @returns {Array<{addr, bytes, text, size, mn, mode, operand}>}
   */
  emu.disassemble = function (bytes, startAddr, opts) {
    opts = opts || {};
    startAddr = (startAddr || 0) & 0xFFFF;
    var data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    var symbolsByAddr = buildSymbolsByAddr(opts.symbols);
    var out = [];
    var offset = 0;
    var maxCount = opts.count != null ? opts.count : Infinity;
    while (offset < data.length && out.length < maxCount) {
      var addr = (startAddr + offset) & 0xFFFF;
      var remaining = data.length - offset;
      var opcode = data[offset];
      var raw = emu.OPCODES && emu.OPCODES[opcode];
      var size = raw && hasOwn(MODE_SIZE, raw.mode) ? MODE_SIZE[raw.mode] : 1;
      if (size > remaining) {
        // 尾端截斷的指令：逐 byte 以 .byte 呈現，保證往返不遺失
        for (var i = 0; i < remaining; i++) {
          out.push({
            addr: (startAddr + offset + i) & 0xFFFF,
            bytes: [data[offset + i]],
            text: '.byte ' + hex8(data[offset + i]),
            size: 1, mn: null, mode: null, operand: data[offset + i],
            cycles: 0, truncated: true
          });
        }
        break;
      }
      var one = emu.disassembleOne(function (a) {
        var rel = (a - startAddr) & 0xFFFF;
        return rel < data.length ? data[rel] : 0;
      }, addr, { symbolsByAddr: symbolsByAddr, lowercase: opts.lowercase });
      out.push(one);
      offset += one.size;
    }
    return out;
  };

  // 反組譯並輸出可直接重新組譯的原始碼（含 .org）
  emu.disassembleToSource = function (bytes, startAddr, opts) {
    opts = opts || {};
    var lines = [];
    lines.push('; KC-8 反組譯輸出（起始位址 ' + hex16(startAddr || 0) + '）');
    lines.push('        .org ' + hex16(startAddr || 0));
    if (opts.entry != null) {
      lines.push('        .entry ' + hex16(opts.entry));
    }
    var dis = emu.disassemble(bytes, startAddr, opts);
    // 若有符號表，在對應位址前插入標籤
    var labelAt = {};
    if (opts.symbols) {
      Object.keys(opts.symbols).forEach(function (name) {
        if (name.indexOf('.@') >= 0 || name[0] === '@') return;
        labelAt[opts.symbols[name] & 0xFFFF] = name;
      });
    }
    dis.forEach(function (insn) {
      if (labelAt[insn.addr]) lines.push(labelAt[insn.addr] + ':');
      var comment = '  ; ' + hex16(insn.addr) + '  ' +
        insn.bytes.map(function (b) { return hexN(b, 2); }).join(' ');
      lines.push('        ' + padRight(insn.text, 18) + comment);
    });
    return lines.join('\n') + '\n';
  };

  // 格式化反組譯清單（位址 + 機器碼 + 指令）
  emu.formatDisassembly = function (disList) {
    if (!isArray(disList)) return '（無反組譯結果）';
    return disList.map(function (insn) {
      return hex16(insn.addr) + '  ' +
        padRight(insn.bytes.map(function (b) { return hexN(b, 2); }).join(' '), 9) +
        ' ' + insn.text +
        (insn.cycles ? '    ; ' + insn.cycles + ' cycles' : '');
    }).join('\n');
  };

  /* ============================================================
   * 十六、指示詞說明資料（編輯器提示 / 說明頁共用）
   * ============================================================ */

  emu.ASM_DIRECTIVES = [
    { name: '.org', syntax: '.org 位址 [, bank]',
      desc: '設定輸出位址（RAM $0000-$7FFF 為資料標籤區，ROM $8000-$BFFF 寫入 bank）' },
    { name: '.bank', syntax: '.bank 編號',
      desc: '切換輸出 ROM bank（自動擴充 banks 陣列，各 bank 記住自己的 pc）' },
    { name: '.byte', syntax: '.byte 值, 值, "字串"',
      desc: '輸出位元組資料（別名 .db），字串逐字輸出 ASCII' },
    { name: '.word', syntax: '.word 值, 標籤',
      desc: '輸出 16 位元資料（小端序，別名 .dw），常用於位址表' },
    { name: '.lobyte', syntax: '.lobyte 運算式, ...',
      desc: '輸出每個運算式的低位元組（跳躍表低位址用）' },
    { name: '.hibyte', syntax: '.hibyte 運算式, ...',
      desc: '輸出每個運算式的高位元組（跳躍表高位址用）' },
    { name: '.text', syntax: '.text "HELLO", 0',
      desc: '輸出 ASCII 文字（可與數值混合，別名 .ascii）' },
    { name: '.asciiz', syntax: '.asciiz "HELLO"',
      desc: '輸出 ASCII 文字並在結尾加上 0（C 風格字串）' },
    { name: '.fill', syntax: '.fill 數量 [, 填值]',
      desc: '輸出指定數量的填值位元組（預設 0）' },
    { name: '.res', syntax: '.res 數量 [, 填值]',
      desc: '保留空間：ROM 區填值、RAM 區只推進位址（別名 .ds）' },
    { name: '.align', syntax: '.align 對齊值 [, 填值]',
      desc: '將 pc 對齊到指定倍數，不足處填值' },
    { name: '.entry', syntax: '.entry 標籤',
      desc: '設定卡帶進入點（未設定時用第一個 ROM 輸出位址）' },
    { name: '.nmi', syntax: '.nmi 標籤',
      desc: '設定 NMI（vblank 中斷）處理常式位址' },
    { name: '.irq', syntax: '.irq 標籤',
      desc: '設定 IRQ 處理常式位址' },
    { name: '.palette', syntax: '.palette 色號 x32',
      desc: '設定卡帶色盤 RAM 初始值（32 個主色盤索引 0-63）' },
    { name: '.tile', syntax: '.tile 後接 8 列字串',
      desc: '定義一張 8x8 圖磚（字元 . 1 2 3），依序附加到 pattern table' },
    { name: '.tileat', syntax: '.tileat 索引 後接 8 列字串',
      desc: '在指定圖磚索引（0-255）定義圖磚' },
    { name: '.define', syntax: '.define 名稱 [運算式]',
      desc: '定義常數（省略運算式時值為 1，供 .ifdef 判斷）' },
    { name: '.undef', syntax: '.undef 名稱',
      desc: '取消常數定義' },
    { name: '.macro', syntax: '.macro 名稱 參數, 參數=預設值',
      desc: '定義巨集，以 .endmacro 結束；本體用 \\參數 代換、\\@ 唯一編號' },
    { name: '.endmacro', syntax: '.endmacro',
      desc: '結束巨集定義' },
    { name: '.rept', syntax: '.rept 次數 [, 索引變數]',
      desc: '重複展開區塊，以 .endr 結束；索引變數由 0 起算' },
    { name: '.endr', syntax: '.endr',
      desc: '結束 .rept 區塊' },
    { name: '.if', syntax: '.if 運算式',
      desc: '條件組譯（只能用此前已定義的常數），配 .elseif/.else/.endif' },
    { name: '.ifdef', syntax: '.ifdef 名稱',
      desc: '若名稱已定義（常數/巨集/內建）則組譯此區塊' },
    { name: '.ifndef', syntax: '.ifndef 名稱',
      desc: '若名稱未定義則組譯此區塊' },
    { name: '.else', syntax: '.else',
      desc: '條件組譯的否則分支' },
    { name: '.endif', syntax: '.endif',
      desc: '結束條件組譯區塊' },
    { name: '.assert', syntax: '.assert 運算式 [, "訊息"]',
      desc: '組譯期斷言，運算式為 0 時報錯' },
    { name: '.error', syntax: '.error "訊息"',
      desc: '主動產生組譯錯誤（常與 .if 搭配）' },
    { name: '.warning', syntax: '.warning "訊息"',
      desc: '產生組譯警告' },
    { name: '.print', syntax: '.print 運算式或 "訊息"',
      desc: '組譯期輸出訊息到 result.messages' },
    { name: '.global', syntax: '.global 名稱',
      desc: '標記符號為全域（本組譯器所有符號皆匯出，僅文件用途）' },
    { name: '.segment', syntax: '.segment "CODE"',
      desc: '切換區段（CODE/ZEROPAGE/DATA/BSS 的簡化對應）' },
    { name: '.zeropage', syntax: '.zeropage',
      desc: 'pc 移到 zero page 起始（$0000）宣告變數' },
    { name: '.code', syntax: '.code',
      desc: 'pc 回到 ROM 起始位址' },
    { name: '.end', syntax: '.end',
      desc: '結束組譯，之後的行忽略' },
    { name: '.include', syntax: '.include "檔案"',
      desc: '不支援（單一原始碼組譯器），使用時給出明確錯誤' }
  ];

  // 組譯器語法說明（純文字，給編輯器說明面板）
  emu.ASM_HELP = [
    'KC-8 組合語言語法說明',
    '',
    '【基本】',
    '  註解：; 或 // 之後整行忽略；/* */ 區塊註解可跨行',
    '  標籤：name:（全域）、@name:（區域，隸屬上一個全域標籤）',
    '  常數：NAME = 運算式，或 .define NAME 運算式',
    '  指令大小寫不分；標籤與常數名稱區分大小寫',
    '',
    '【數字與運算式】',
    '  十進位 123、十六進位 $7F / 0x7F、二進位 %1010 / 0b1010、字元 \'A\'',
    '  運算子：+ - * / % << >> & | ^ ~ !、比較 == != < > <= >=、',
    '          邏輯 && ||、條件 ?:、括號',
    '  <運算式 取低位元組、>運算式 取高位元組（例：LDA #<msg / LDA #>msg）',
    '  $ 代表目前位址（例：JMP $ 無限迴圈、.word $+2）',
    '  函式：lo(x) hi(x) abs(x) min(...) max(...) clamp(x,lo,hi) defined(NAME)',
    '',
    '【定址模式】',
    '  #值        立即值          LDA #$12',
    '  位址       自動選 zp/abs   LDA $12（zp）/ LDA $1234（abs）',
    '  <位址      強制 zero page  LDA <ptr',
    '  >位址      強制 absolute   LDA >$0012（別名 a:$0012）',
    '  位址,X/Y   索引定址        LDA table,X',
    '  (位址,X)   間接索引        LDA (ptr,X)',
    '  (位址),Y   索引間接        LDA (ptr),Y',
    '  (位址)     間接（JMP）     JMP (vector)',
    '  A          累加器          ASL A',
    '  分支指令直接給標籤或位址，位移自動計算（範圍 -128..+127）',
    '',
    '【內建符號】',
    '  PPUCTRL PPUMASK PPUSTATUS SCROLLX SCROLLY JOYPAD1 JOYPAD2',
    '  TILEMAP PALMAP ATTRMAP OAM PALRAM PATTERN（記憶體映射位址）',
    '  JOY_A JOY_B JOY_SELECT JOY_START JOY_UP JOY_DOWN JOY_LEFT JOY_RIGHT',
    '  PPU_NMI PPU_SPRITES PPU_BG 等位元常數（自訂同名符號優先）',
    '',
    '【巨集與重複】',
    '  .macro 名稱 參數1, 參數2=預設值 ... .endmacro',
    '  呼叫：名稱 引數1, 引數2；本體以 \\參數1 代換、\\@ 為唯一編號',
    '  巨集內的 @區域標籤會自動改名，多次呼叫不衝突',
    '  .rept 次數, 索引變數 ... .endr（索引由 0 起算）',
    '',
    '【條件組譯】',
    '  .if 運算式 / .elseif / .else / .endif',
    '  .ifdef 名稱 / .ifndef 名稱（.if 只能用此前定義的常數）',
    '',
    '【圖磚與色盤】',
    '  .tile 後接 8 列字串（字元 . 1 2 3），依序填入 pattern table',
    '  .tileat 索引 指定圖磚編號；.palette 後接 32 個色號',
    '',
    '【指示詞一覽】'
  ].concat(emu.ASM_DIRECTIVES.map(function (d) {
    return '  ' + padRight(d.syntax, 34) + d.desc;
  })).join('\n');

  /* ============================================================
   * 十七、內建範例程式
   * 只使用文件化語法與 emu-core 的 IO/記憶體映射。
   * 字型圖磚由主機以 emu.installFont 安裝（tile 編號 = ASCII 碼），
   * 因此範例可直接把字元碼寫入 TILEMAP 顯示文字。
   * ============================================================ */

  var EXAMPLE_HELLO = [
    '; ============================================',
    '; 範例一：Hello 文字顯示',
    '; 把字串寫入圖磚地圖、設定色盤、開啟背景顯示',
    '; 字型圖磚由主機安裝（tile 編號 = ASCII 碼）',
    '; ============================================',
    '',
    'TEXT_ROW   = 10              ; 文字所在列',
    'TEXT_COL   = 9               ; 文字所在欄',
    'TEXT_POS   = TILEMAP + TEXT_ROW * 32 + TEXT_COL',
    '',
    '        .org $8000',
    '        .entry start',
    '        .nmi nmi_handler',
    '',
    'start:',
    '        SEI                  ; 關閉 IRQ',
    '        CLD                  ; 清除十進位模式',
    '        LDX #$FF',
    '        TXS                  ; 設定堆疊指標',
    '',
    '; 等待 vblank，確保 PPU 穩定',
    '@wait_vblank:',
    '        BIT PPUSTATUS',
    '        BPL @wait_vblank',
    '',
    '; 複製色盤到 PALRAM',
    '        LDX #0',
    '@copy_pal:',
    '        LDA palette_data,X',
    '        STA PALRAM,X',
    '        INX',
    '        CPX #32',
    '        BNE @copy_pal',
    '',
    '; 把訊息字串寫入圖磚地圖（0 結尾）',
    '        LDX #0',
    '@copy_text:',
    '        LDA message,X',
    '        BEQ @done',
    '        STA TEXT_POS,X',
    '        INX',
    '        JMP @copy_text',
    '@done:',
    '',
    '; 設定捲動歸零並開啟背景 + NMI',
    '        LDA #0',
    '        STA SCROLLX',
    '        STA SCROLLY',
    '        LDA #PPU_NMI | PPU_BG',
    '        STA PPUCTRL',
    '',
    'main_loop:',
    '        JMP main_loop        ; 主迴圈待機，畫面由 PPU 顯示',
    '',
    'nmi_handler:',
    '        RTI                  ; vblank 中斷：什麼都不做',
    '',
    'message:',
    '        .asciiz "HELLO, WHISKYBOSS!"',
    '',
    'palette_data:',
    '        .byte $0F,$00,$10,$30, $0F,$01,$11,$21',
    '        .byte $0F,$06,$16,$27, $0F,$09,$19,$2A',
    '        .byte $0F,$16,$27,$30, $0F,$11,$21,$30',
    '        .byte $0F,$19,$2A,$30, $0F,$14,$24,$30'
  ].join('\n');

  var EXAMPLE_COUNTER = [
    '; ============================================',
    '; 範例二：迴圈計數器',
    '; 每秒（60 幀）計數加一，以十六進位顯示在畫面上',
    '; 示範 zero page 變數、vblank 同步、查表轉字元',
    '; ============================================',
    '',
    '; ---- zero page 變數 ----',
    '        .org $0000',
    'frame_count: .res 1          ; 幀計數（0-59）',
    'counter:     .res 1          ; 秒計數（0-255 環繞）',
    '',
    'LABEL_POS = TILEMAP + 5 * 32 + 8',
    'VALUE_POS = TILEMAP + 5 * 32 + 17',
    '',
    '        .org $8000',
    '        .entry start',
    '',
    'start:',
    '        SEI',
    '        CLD',
    '        LDX #$FF',
    '        TXS',
    '        LDA #0',
    '        STA frame_count',
    '        STA counter',
    '',
    '; 寫入標籤文字 "COUNT:"',
    '        LDX #0',
    '@copy_label:',
    '        LDA label_text,X',
    '        BEQ @label_done',
    '        STA LABEL_POS,X',
    '        INX',
    '        JMP @copy_label',
    '@label_done:',
    '',
    '; 開啟背景顯示',
    '        LDA #0',
    '        STA SCROLLX',
    '        STA SCROLLY',
    '        LDA #PPU_BG',
    '        STA PPUCTRL',
    '',
    'main_loop:',
    '; 等待 vblank 開始',
    '@wait_vblank:',
    '        BIT PPUSTATUS',
    '        BPL @wait_vblank',
    '',
    '; 幀計數加一，滿 60 幀時秒計數加一',
    '        INC frame_count',
    '        LDA frame_count',
    '        CMP #60',
    '        BNE @draw',
    '        LDA #0',
    '        STA frame_count',
    '        INC counter',
    '',
    '@draw:',
    '; 高四位元轉十六進位字元',
    '        LDA counter',
    '        LSR A',
    '        LSR A',
    '        LSR A',
    '        LSR A',
    '        TAX',
    '        LDA hex_digits,X',
    '        STA VALUE_POS',
    '; 低四位元轉十六進位字元',
    '        LDA counter',
    '        AND #$0F',
    '        TAX',
    '        LDA hex_digits,X',
    '        STA VALUE_POS + 1',
    '        JMP main_loop',
    '',
    'label_text:',
    '        .asciiz "COUNT:"',
    'hex_digits:',
    '        .text "0123456789ABCDEF"'
  ].join('\n');

  var EXAMPLE_SPRITE = [
    '; ============================================',
    '; 範例三：精靈移動',
    '; 用手把方向鍵移動一顆精靈，示範 .tile/.palette、',
    '; OAM 寫入與 JOYPAD1 讀取',
    '; ============================================',
    '',
    '; ---- zero page 變數 ----',
    '        .org $0000',
    'sprite_x: .res 1',
    'sprite_y: .res 1',
    'joy_state: .res 1',
    '',
    'SPRITE_TILE = 1',
    'SPEED = 2',
    '',
    '; ---- 圖磚：0 號空白、1 號精靈圖案 ----',
    '        .tileat 0',
    '        "........"',
    '        "........"',
    '        "........"',
    '        "........"',
    '        "........"',
    '        "........"',
    '        "........"',
    '        "........"',
    '        .tile',
    '        "...11..."',
    '        "..1221.."',
    '        ".122221."',
    '        "12233221"',
    '        "12233221"',
    '        ".122221."',
    '        "..1221.."',
    '        "...11..."',
    '',
    '; ---- 色盤（背景 4 組 + 精靈 4 組）----',
    '        .palette $0F,$00,$10,$30, $0F,$01,$11,$21, $0F,$06,$16,$27, $0F,$09,$19,$2A, $0F,$16,$27,$30, $0F,$11,$21,$30, $0F,$19,$2A,$30, $0F,$14,$24,$30',
    '',
    '        .org $8000',
    '        .entry start',
    '        .nmi nmi_handler',
    '',
    'start:',
    '        SEI',
    '        CLD',
    '        LDX #$FF',
    '        TXS',
    '        LDA #120',
    '        STA sprite_x',
    '        LDA #100',
    '        STA sprite_y',
    '',
    '; 清除圖磚地圖（全部填 0 號空白圖磚）',
    '        LDA #0',
    '        LDX #0',
    '@clear_map:',
    '        STA TILEMAP,X',
    '        STA TILEMAP + $100,X',
    '        STA TILEMAP + $200,X',
    '        STA TILEMAP + $300,X',
    '        INX',
    '        BNE @clear_map',
    '',
    '; 開啟背景與精靈顯示 + NMI',
    '        LDA #PPU_NMI | PPU_SPRITES | PPU_BG',
    '        STA PPUCTRL',
    '',
    'main_loop:',
    '; 等待 vblank',
    '@wait_vblank:',
    '        BIT PPUSTATUS',
    '        BPL @wait_vblank',
    '',
    '; 讀取手把 1',
    '        LDA JOYPAD1',
    '        STA joy_state',
    '',
    '; 左：x -= SPEED',
    '        AND #JOY_LEFT',
    '        BEQ @check_right',
    '        LDA sprite_x',
    '        SEC',
    '        SBC #SPEED',
    '        STA sprite_x',
    '@check_right:',
    '        LDA joy_state',
    '        AND #JOY_RIGHT',
    '        BEQ @check_up',
    '        LDA sprite_x',
    '        CLC',
    '        ADC #SPEED',
    '        STA sprite_x',
    '@check_up:',
    '        LDA joy_state',
    '        AND #JOY_UP',
    '        BEQ @check_down',
    '        LDA sprite_y',
    '        SEC',
    '        SBC #SPEED',
    '        STA sprite_y',
    '@check_down:',
    '        LDA joy_state',
    '        AND #JOY_DOWN',
    '        BEQ @update_oam',
    '        LDA sprite_y',
    '        CLC',
    '        ADC #SPEED',
    '        STA sprite_y',
    '',
    '@update_oam:',
    '; OAM 精靈 0：[y, x, tile, attr]',
    '        LDA sprite_y',
    '        STA OAM + 0',
    '        LDA sprite_x',
    '        STA OAM + 1',
    '        LDA #SPRITE_TILE',
    '        STA OAM + 2',
    '        LDA #0               ; 色盤 0、不翻轉',
    '        STA OAM + 3',
    '        JMP main_loop',
    '',
    'nmi_handler:',
    '        RTI'
  ].join('\n');

  emu.ASM_EXAMPLES = [
    {
      id: 'hello', title: 'Hello 文字顯示',
      desc: '把字串寫入圖磚地圖、複製色盤、開啟背景與 NMI',
      source: EXAMPLE_HELLO
    },
    {
      id: 'counter', title: '迴圈計數器',
      desc: 'vblank 同步、每秒計數、十六進位查表顯示',
      source: EXAMPLE_COUNTER
    },
    {
      id: 'sprite', title: '精靈移動',
      desc: '.tile/.palette 定義圖磚色盤、手把移動精靈、OAM 更新',
      source: EXAMPLE_SPRITE
    }
  ];

  /* ============================================================
   * 十八、測試用內部介面與模組資訊
   * ============================================================ */

  emu._asmInternals = {
    tokenizeExpr: tokenizeExpr,
    parseExprText: parseExprText,
    evalExpr: evalExpr,
    parseOperandSyntax: parseOperandSyntax,
    buildOpcodeIndex: buildOpcodeIndex,
    stripComment: stripComment,
    splitTopLevel: splitTopLevel,
    preprocess: preprocess,
    MODE_SIZE: MODE_SIZE
  };

  emu.ASM_VERSION = '1.0.0';
})(typeof globalThis !== 'undefined' ? globalThis : this);
