// WhiskyBoss 主機 KC-8 — CPU 核心與主機本體（console）
// ------------------------------------------------------------
// 本檔負責：
//   1. emu.OPCODES        256 格指令表（組譯器／反組譯器共用契約）
//   2. emu.CPU            8 位元 CPU（85 個助記碼、13 種定址模式）
//   3. emu.createConsole  無頭（headless）完整主機：記憶體映射、
//                         IO 暫存器、掃描線時序、NMI/IRQ、計時器、
//                         存檔狀態、除錯器（中斷點／觀察點）、
//                         倒帶快照、輸入錄影、作弊碼搜尋
//   4. emu.disassemble    後備反組譯器（僅在其他模組未提供時安裝）
//   5. emu.cpuSelfTest    內建自我檢測（供 UI 診斷頁呼叫）
// 記憶體映射、IO 位址、旗標位元、JOY 位元全部取自 emu-core.js，
// 本檔不自行更改任何數值。核心不依賴 DOM，可在 Node vm 中載入。
(function (global) {
  'use strict';
  var KOS = global.KOS = global.KOS || {};
  var emu = KOS.emu = KOS.emu || {};

  /* ============================================================
   * 常數（取自 emu-core，缺失時用規格預設值，方便單獨測試）
   * ============================================================ */
  var MEM = emu.MEM || {
    RAM_START: 0x0000, RAM_END: 0x7FFF, RAM_SIZE: 0x8000,
    ZERO_PAGE: 0x0000, STACK_PAGE: 0x0100,
    ROM_START: 0x8000, ROM_END: 0xBFFF, ROM_BANK_SIZE: 0x4000,
    PATTERN_START: 0xC000, PATTERN_END: 0xCFFF,
    TILEMAP_START: 0xD000, TILEMAP_END: 0xD3FF,
    PALMAP_START: 0xD400, PALMAP_END: 0xD7FF,
    ATTRMAP_START: 0xD800, ATTRMAP_END: 0xDBFF,
    OAM_START: 0xE000, OAM_END: 0xE0FF,
    PALRAM_START: 0xE100, PALRAM_END: 0xE11F,
    IO_START: 0xF000, IO_END: 0xF0FF
  };
  var IO = emu.IO || {
    PPUCTRL: 0xF000, PPUMASK: 0xF001, PPUSTATUS: 0xF002,
    SCROLLX: 0xF003, SCROLLY: 0xF004, JOYPAD1: 0xF005,
    JOYPAD2: 0xF006, BANK: 0xF007, FRAMELO: 0xF008,
    FRAMEHI: 0xF009, RNG: 0xF00A, SCANLINE: 0xF00B,
    IRQCTRL: 0xF00C, TIMERLO: 0xF00D, TIMERHI: 0xF00E,
    IRQACK: 0xF00F, SOUND_START: 0xF010, SOUND_END: 0xF02F
  };
  var FLAG = emu.FLAG || {
    C: 0x01, Z: 0x02, I: 0x04, D: 0x08,
    B: 0x10, U: 0x20, V: 0x40, N: 0x80
  };
  var PPUCTRL_BITS = emu.PPUCTRL_BITS || {
    NMI: 0x80, SPRITES: 0x40, BG: 0x20, SPRITE_8X16: 0x10,
    SCANLINE_IRQ: 0x08, BG_BANK: 0x04
  };
  var STATUS_BITS = emu.STATUS_BITS || {
    VBLANK: 0x80, SPRITE0: 0x40, OVERFLOW: 0x20
  };
  var SCREEN_W = emu.SCREEN_W || 256;
  var SCREEN_H = emu.SCREEN_H || 240;
  var CYCLES_PER_FRAME = emu.CYCLES_PER_FRAME || 29780;
  var CYCLES_PER_SCANLINE = emu.CYCLES_PER_SCANLINE || 114;
  var TOTAL_SCANLINES = 262;      // 0-239 可見、240-261 vblank
  var VBLANK_SCANLINE = 240;
  var STACK_BASE = 0x0100;
  var DEFAULT_SEED = 0x9E3779B9;

  emu.CPU_VERSION = '1.0.0';
  emu.TOTAL_SCANLINES = TOTAL_SCANLINES;
  emu.VBLANK_SCANLINE = VBLANK_SCANLINE;

  /* ============================================================
   * 小工具
   * ============================================================ */
  function byte(v) {
    return v & 0xFF;
  }
  function word(v) {
    return v & 0xFFFF;
  }
  function clamp(v, lo, hi) {
    v = +v || 0;
    return v < lo ? lo : (v > hi ? hi : v);
  }
  function clampInt(v, lo, hi) {
    return clamp(Math.round(+v || 0), lo, hi);
  }
  function isArrayLike(v) {
    return !!v && typeof v.length === 'number';
  }
  function hex(v, width) {
    if (emu.hex) return emu.hex(v, width);
    var s = (v >>> 0).toString(16).toUpperCase();
    while (s.length < (width || 2)) s = '0' + s;
    return s;
  }
  function hex8(v) {
    return '$' + hex(v & 0xFF, 2);
  }
  function hex16(v) {
    return '$' + hex(v & 0xFFFF, 4);
  }
  function toSigned8(v) {
    v &= 0xFF;
    return v >= 128 ? v - 256 : v;
  }
  function pageCrossed(a, b) {
    return (a & 0xFF00) !== (b & 0xFF00);
  }
  function copyInto(src, dst, dstOffset) {
    var off = dstOffset || 0;
    var n = Math.min(src.length, dst.length - off);
    for (var i = 0; i < n; i++) {
      dst[off + i] = src[i] & 0xFF;
    }
    return n;
  }
  function sliceBytes(src, start, length) {
    var out = new Uint8Array(length);
    for (var i = 0; i < length; i++) {
      out[i] = src[start + i] & 0xFF;
    }
    return out;
  }
  function bytesEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if ((a[i] & 0xFF) !== (b[i] & 0xFF)) return false;
    }
    return true;
  }

  /* ============================================================
   * 定址模式資訊
   * size = 1 + operandBytes；組譯器依此計算指令長度，
   * 反組譯器依 syntax 格式化運算元。
   * ============================================================ */
  var ADDRESSING_MODES = {
    imp: {
      name: '隱含',
      operandBytes: 0,
      size: 1,
      syntax: '',
      example: 'NOP',
      desc: '無運算元，操作對象由指令本身決定'
    },
    acc: {
      name: '累加器',
      operandBytes: 0,
      size: 1,
      syntax: 'A',
      example: 'ASL A',
      desc: '直接操作累加器 A'
    },
    imm: {
      name: '立即值',
      operandBytes: 1,
      size: 2,
      syntax: '#$nn',
      example: 'LDA #$2A',
      desc: '運算元本身就是常數值'
    },
    zp: {
      name: '零頁',
      operandBytes: 1,
      size: 2,
      syntax: '$nn',
      example: 'LDA $10',
      desc: '零頁（$0000-$00FF）位址，較快且較短'
    },
    zpx: {
      name: '零頁 X 索引',
      operandBytes: 1,
      size: 2,
      syntax: '$nn,X',
      example: 'LDA $10,X',
      desc: '零頁位址加 X，結果在零頁內環繞'
    },
    zpy: {
      name: '零頁 Y 索引',
      operandBytes: 1,
      size: 2,
      syntax: '$nn,Y',
      example: 'LDX $10,Y',
      desc: '零頁位址加 Y，結果在零頁內環繞'
    },
    abs: {
      name: '絕對位址',
      operandBytes: 2,
      size: 3,
      syntax: '$nnnn',
      example: 'LDA $C000',
      desc: '完整的 16 位元位址（低位元組在前）'
    },
    absx: {
      name: '絕對 X 索引',
      operandBytes: 2,
      size: 3,
      syntax: '$nnnn,X',
      example: 'LDA $C000,X',
      desc: '絕對位址加 X，跨頁時多 1 週期（讀取類）'
    },
    absy: {
      name: '絕對 Y 索引',
      operandBytes: 2,
      size: 3,
      syntax: '$nnnn,Y',
      example: 'LDA $C000,Y',
      desc: '絕對位址加 Y，跨頁時多 1 週期（讀取類）'
    },
    indx: {
      name: '索引間接（X）',
      operandBytes: 1,
      size: 2,
      syntax: '($nn,X)',
      example: 'LDA ($10,X)',
      desc: '零頁位址加 X 後，讀取該處的 16 位元指標'
    },
    indy: {
      name: '間接索引（Y）',
      operandBytes: 1,
      size: 2,
      syntax: '($nn),Y',
      example: 'LDA ($10),Y',
      desc: '讀取零頁指標後再加 Y，跨頁多 1 週期（讀取類）'
    },
    rel: {
      name: '相對位移',
      operandBytes: 1,
      size: 2,
      syntax: '$nnnn',
      example: 'BNE loop',
      desc: '有號 8 位元位移，相對於下一條指令（-128..+127）'
    },
    ind: {
      name: '間接',
      operandBytes: 2,
      size: 3,
      syntax: '($nnnn)',
      example: 'JMP ($C000)',
      desc: '讀取指定位址的 16 位元指標作為目標（僅 JMP）'
    }
  };
  emu.ADDRESSING_MODES = ADDRESSING_MODES;
  emu.MODE_NAMES = Object.keys(ADDRESSING_MODES);

  /* 各定址模式的基礎週期（讀取類指令）；
   * 儲存／讀寫修改／特殊指令在建表時另行調整。 */
  var MODE_BASE_CYCLES = {
    imp: 2, acc: 2, imm: 2, zp: 3, zpx: 4, zpy: 4,
    abs: 4, absx: 4, absy: 4, indx: 6, indy: 5, rel: 2, ind: 5
  };

  /* ============================================================
   * 助記碼中繼資料：分類、中文說明、影響旗標
   * 旗標字串順序 N V D I Z C，'-' 表示不影響（文件用途，
   * 實際行為以 handler 為準；validateOpcodeTable 會檢查齊全）。
   * ============================================================ */
  var MNEMONIC_META = {
    LDA: ['載入', '把記憶體或立即值載入累加器 A', 'N----Z-'],
    LDX: ['載入', '把值載入索引暫存器 X', 'N----Z-'],
    LDY: ['載入', '把值載入索引暫存器 Y', 'N----Z-'],
    STA: ['儲存', '把累加器 A 存入記憶體', '------'],
    STX: ['儲存', '把索引暫存器 X 存入記憶體', '------'],
    STY: ['儲存', '把索引暫存器 Y 存入記憶體', '------'],
    STZ: ['儲存', '把 0 存入記憶體', '------'],
    TAX: ['傳送', 'A 傳送到 X', 'N----Z-'],
    TAY: ['傳送', 'A 傳送到 Y', 'N----Z-'],
    TXA: ['傳送', 'X 傳送到 A', 'N----Z-'],
    TYA: ['傳送', 'Y 傳送到 A', 'N----Z-'],
    TSX: ['傳送', '堆疊指標 SP 傳送到 X', 'N----Z-'],
    TXS: ['傳送', 'X 傳送到堆疊指標 SP', '------'],
    SWP: ['傳送', '交換 X 與 Y', 'N----Z-'],
    CLA: ['傳送', '清除累加器 A（A = 0）', 'N----Z-'],
    CLX: ['傳送', '清除索引暫存器 X（X = 0）', 'N----Z-'],
    CLY: ['傳送', '清除索引暫存器 Y（Y = 0）', 'N----Z-'],
    PHA: ['堆疊', '把 A 推入堆疊', '------'],
    PLA: ['堆疊', '從堆疊彈出到 A', 'N----Z-'],
    PHP: ['堆疊', '把旗標 P 推入堆疊（B 與 U 位元為 1）', '------'],
    PLP: ['堆疊', '從堆疊彈出旗標 P（B 忽略、U 恆為 1）', 'NVDI-ZC'],
    PHX: ['堆疊', '把 X 推入堆疊', '------'],
    PLX: ['堆疊', '從堆疊彈出到 X', 'N----Z-'],
    PHY: ['堆疊', '把 Y 推入堆疊', '------'],
    PLY: ['堆疊', '從堆疊彈出到 Y', 'N----Z-'],
    AND: ['邏輯', 'A 與運算元做 AND', 'N----Z-'],
    ORA: ['邏輯', 'A 與運算元做 OR', 'N----Z-'],
    EOR: ['邏輯', 'A 與運算元做 XOR', 'N----Z-'],
    BIT: ['邏輯', '測試位元：Z = (A & M)==0，記憶體模式另複製 N/V', 'NV---Z-'],
    TSB: ['邏輯', '測試並設定位元：Z = (A & M)==0，之後 M |= A', 'N----Z-'],
    TRB: ['邏輯', '測試並清除位元：Z = (A & M)==0，之後 M &= ~A', 'N----Z-'],
    CPL: ['邏輯', 'A 取一補數（A = ~A）', 'N----Z-'],
    ADC: ['算術', 'A 加運算元與進位 C（D 旗標時為 BCD 加法）', 'NV---ZC'],
    SBC: ['算術', 'A 減運算元與借位（D 旗標時為 BCD 減法）', 'NV---ZC'],
    MUL: ['算術', 'A 乘運算元：A = 低位元組、X = 高位元組', 'N----ZC'],
    DIV: ['算術', 'A 除以運算元：A = 商、X = 餘數，除以 0 時 C=1', 'N----ZC'],
    MOD: ['算術', 'A = A 對運算元取餘數，除以 0 時 C=1 且 A 不變', 'N----ZC'],
    RND: ['算術', 'A = 偽隨機值，運算元為模數（0 表示 0-255）', 'N----Z-'],
    NEG: ['算術', 'A 取二補數（A = -A），A 原為 0 時 C=1', 'N----ZC'],
    INA: ['算術', 'A 加 1', 'N----Z-'],
    DEA: ['算術', 'A 減 1', 'N----Z-'],
    CMP: ['比較', '比較 A 與運算元（只設旗標，不存結果）', 'N----ZC'],
    CPX: ['比較', '比較 X 與運算元', 'N----ZC'],
    CPY: ['比較', '比較 Y 與運算元', 'N----ZC'],
    INC: ['讀寫修改', '記憶體加 1', 'N----Z-'],
    DEC: ['讀寫修改', '記憶體減 1', 'N----Z-'],
    ASL: ['讀寫修改', '左移一位，最高位移入 C', 'N----ZC'],
    LSR: ['讀寫修改', '右移一位，最低位移入 C', 'N----ZC'],
    ROL: ['讀寫修改', '經由 C 左旋轉一位', 'N----ZC'],
    ROR: ['讀寫修改', '經由 C 右旋轉一位', 'N----ZC'],
    XCH: ['讀寫修改', '交換 A 與記憶體的值', 'N----Z-'],
    INX: ['算術', 'X 加 1', 'N----Z-'],
    INY: ['算術', 'Y 加 1', 'N----Z-'],
    DEX: ['算術', 'X 減 1', 'N----Z-'],
    DEY: ['算術', 'Y 減 1', 'N----Z-'],
    BCC: ['分支', 'C = 0 時分支（無號小於）', '------'],
    BCS: ['分支', 'C = 1 時分支（無號大於等於）', '------'],
    BEQ: ['分支', 'Z = 1 時分支（相等）', '------'],
    BNE: ['分支', 'Z = 0 時分支（不相等）', '------'],
    BMI: ['分支', 'N = 1 時分支（負數）', '------'],
    BPL: ['分支', 'N = 0 時分支（正數或零）', '------'],
    BVC: ['分支', 'V = 0 時分支（無溢位）', '------'],
    BVS: ['分支', 'V = 1 時分支（溢位）', '------'],
    BRA: ['分支', '無條件相對分支', '------'],
    BGE: ['分支', '有號大於等於時分支（N == V）', '------'],
    BLT: ['分支', '有號小於時分支（N != V）', '------'],
    BGT: ['分支', '有號大於時分支（Z = 0 且 N == V）', '------'],
    BLE: ['分支', '有號小於等於時分支（Z = 1 或 N != V）', '------'],
    BSR: ['分支', '相對呼叫子程式（推入返回位址後分支）', '------'],
    JMP: ['跳躍', '跳到指定位址', '------'],
    JSR: ['跳躍', '呼叫子程式（推入返回位址減 1）', '------'],
    RTS: ['跳躍', '從子程式返回', '------'],
    RTI: ['跳躍', '從中斷返回（彈出旗標與 PC）', 'NVDI-ZC'],
    CLC: ['旗標', '清除進位旗標 C', '-----C'],
    SEC: ['旗標', '設定進位旗標 C', '-----C'],
    CLI: ['旗標', '清除中斷遮罩 I（允許 IRQ）', '---I--'],
    SEI: ['旗標', '設定中斷遮罩 I（禁止 IRQ）', '---I--'],
    CLV: ['旗標', '清除溢位旗標 V', '-V----'],
    CLD: ['旗標', '清除十進位旗標 D（二進位算術）', '--D---'],
    SED: ['旗標', '設定十進位旗標 D（BCD 算術）', '--D---'],
    NOP: ['系統', '無操作（2 週期）', '------'],
    BRK: ['系統', '軟體中斷：推入 PC+2 與 P|B，跳 IRQ 向量', '---I--'],
    SWI: ['系統', '軟體中斷：推入 PC+1 與 P|B，跳 IRQ 向量', '---I--'],
    HLT: ['系統', '停機，直到 reset（除錯器可辨識）', '------'],
    WAI: ['系統', '等待中斷：CPU 閒置直到 NMI/IRQ 喚醒', '------']
  };

  var MNEMONIC_INFO = {};
  Object.keys(MNEMONIC_META).forEach(function (mn) {
    var meta = MNEMONIC_META[mn];
    MNEMONIC_INFO[mn] = {
      mnemonic: mn,
      category: meta[0],
      desc: meta[1],
      flags: meta[2],
      modes: []
    };
  });
  emu.MNEMONIC_INFO = MNEMONIC_INFO;
  emu.MNEMONICS = Object.keys(MNEMONIC_META).sort();

  emu.mnemonicInfo = function (mn) {
    if (!mn) return null;
    return MNEMONIC_INFO[String(mn).toUpperCase()] || null;
  };

  emu.mnemonicsByCategory = function () {
    var out = {};
    emu.MNEMONICS.forEach(function (mn) {
      var cat = MNEMONIC_INFO[mn].category;
      if (!out[cat]) out[cat] = [];
      out[cat].push(mn);
    });
    return out;
  };

  /* 旗標字串：例如 p = N|Z|U -> "N- U - - Z -" 的緊湊版 "N-U--Z-"；
   * 順序固定 N V U B D I Z C，未設定以 '-' 表示。 */
  emu.cpuFlagString = function (p) {
    p = p & 0xFF;
    var bits = [
      [FLAG.N, 'N'], [FLAG.V, 'V'], [FLAG.U, 'U'], [FLAG.B, 'B'],
      [FLAG.D, 'D'], [FLAG.I, 'I'], [FLAG.Z, 'Z'], [FLAG.C, 'C']
    ];
    var out = '';
    for (var i = 0; i < bits.length; i++) {
      out += (p & bits[i][0]) ? bits[i][1] : '-';
    }
    return out;
  };

  emu.flagNames = function (p) {
    p = p & 0xFF;
    var names = [];
    if (p & FLAG.N) names.push('負數 N');
    if (p & FLAG.V) names.push('溢位 V');
    if (p & FLAG.D) names.push('十進位 D');
    if (p & FLAG.I) names.push('中斷遮罩 I');
    if (p & FLAG.Z) names.push('零 Z');
    if (p & FLAG.C) names.push('進位 C');
    return names;
  };

  /* ============================================================
   * 指令表 emu.OPCODES
   * ------------------------------------------------------------
   * 以 opcode byte（0-255）索引，值為 null（非法）或
   * { mn, mode, cycles, size }。
   * 編碼方式：BRK 固定 $00、HLT 固定 $FF、WAI 固定 $FE，
   * 其餘依下方宣告順序由 $01 起依序分配（確定性編碼，
   * 組譯器／反組譯器一律查表，不假設 6502 相容編碼）。
   * cycles 為基礎週期；跨頁（讀取類 absx/absy/indy）與
   * 分支成立的額外週期由 CPU.step 動態加上。
   * ============================================================ */
  var OPCODES = new Array(256);
  for (var oi = 0; oi < 256; oi++) OPCODES[oi] = null;
  var nextOpcode = 0x01;
  var RESERVED_OPCODES = { 0x00: true, 0xFE: true, 0xFF: true };

  function defineOpcodeAt(opcode, mn, mode, cycles) {
    if (OPCODES[opcode]) {
      throw new Error('opcode 重複定義：' + hex8(opcode) +
        ' 已是 ' + OPCODES[opcode].mn + '，又定義 ' + mn);
    }
    var info = ADDRESSING_MODES[mode];
    if (!info) throw new Error('未知定址模式：' + mode);
    if (!MNEMONIC_INFO[mn]) throw new Error('未知助記碼：' + mn);
    OPCODES[opcode] = {
      mn: mn,
      mode: mode,
      cycles: cycles,
      size: info.size,
      opcode: opcode
    };
    MNEMONIC_INFO[mn].modes.push(mode);
    return opcode;
  }

  function allocOpcode(mn, mode, cycles) {
    while (nextOpcode <= 0xFF &&
           (RESERVED_OPCODES[nextOpcode] || OPCODES[nextOpcode])) {
      nextOpcode++;
    }
    if (nextOpcode > 0xFF) {
      throw new Error('opcode 空間不足，無法分配 ' + mn + ' ' + mode);
    }
    var opcode = nextOpcode;
    nextOpcode++;
    return defineOpcodeAt(opcode, mn, mode, cycles);
  }

  /* 依模式清單批次定義同一助記碼。
   * cycleDelta 可為數字（全部加減）或物件 {mode: 週期覆寫}。 */
  function defineMnemonic(mn, modes, cycleDelta) {
    modes.forEach(function (mode) {
      var cycles = MODE_BASE_CYCLES[mode];
      if (typeof cycleDelta === 'number') {
        cycles += cycleDelta;
      } else if (cycleDelta && typeof cycleDelta === 'object' &&
                 cycleDelta[mode] != null) {
        cycles = cycleDelta[mode];
      }
      allocOpcode(mn, mode, Math.max(1, cycles));
    });
  }

  var ALU_MODES = ['imm', 'zp', 'zpx', 'abs', 'absx', 'absy', 'indx', 'indy'];
  var STORE_MODES = ['zp', 'zpx', 'abs', 'absx', 'absy', 'indx', 'indy'];
  var RMW_MODES = ['zp', 'zpx', 'abs', 'absx'];
  var SHIFT_MODES = ['acc', 'zp', 'zpx', 'abs', 'absx'];
  /* 儲存類：absx/absy/indy 不享跨頁折扣，固定多 1 週期 */
  var STORE_CYCLES = { absx: 5, absy: 5, indy: 6 };
  /* 讀寫修改類：讀-改-寫，週期較高且 absx 固定 7 */
  var RMW_CYCLES = { zp: 5, zpx: 6, abs: 6, absx: 7 };
  var SHIFT_CYCLES = { acc: 2, zp: 5, zpx: 6, abs: 6, absx: 7 };

  /* ---- 載入 ---- */
  defineMnemonic('LDA', ALU_MODES);
  defineMnemonic('LDX', ['imm', 'zp', 'zpy', 'abs', 'absy']);
  defineMnemonic('LDY', ['imm', 'zp', 'zpx', 'abs', 'absx']);

  /* ---- 儲存 ---- */
  defineMnemonic('STA', STORE_MODES, STORE_CYCLES);
  defineMnemonic('STX', ['zp', 'zpy', 'abs'], STORE_CYCLES);
  defineMnemonic('STY', ['zp', 'zpx', 'abs'], STORE_CYCLES);
  defineMnemonic('STZ', RMW_MODES, { absx: 5 });

  /* ---- 邏輯與算術（ALU） ---- */
  defineMnemonic('AND', ALU_MODES);
  defineMnemonic('ORA', ALU_MODES);
  defineMnemonic('EOR', ALU_MODES);
  defineMnemonic('ADC', ALU_MODES);
  defineMnemonic('SBC', ALU_MODES);
  defineMnemonic('CMP', ALU_MODES);
  /* 乘除法較慢：基礎週期 +4（硬體乘法器示意） */
  defineMnemonic('MUL', ALU_MODES, 4);
  defineMnemonic('DIV', ALU_MODES, 8);
  defineMnemonic('MOD', ALU_MODES, 8);
  defineMnemonic('RND', ALU_MODES, 2);
  defineMnemonic('BIT', ['imm', 'zp', 'zpx', 'abs', 'absx']);
  defineMnemonic('TSB', ['zp', 'abs'], RMW_CYCLES);
  defineMnemonic('TRB', ['zp', 'abs'], RMW_CYCLES);
  defineMnemonic('CPX', ['imm', 'zp', 'abs']);
  defineMnemonic('CPY', ['imm', 'zp', 'abs']);

  /* ---- 讀寫修改 ---- */
  defineMnemonic('INC', RMW_MODES, RMW_CYCLES);
  defineMnemonic('DEC', RMW_MODES, RMW_CYCLES);
  defineMnemonic('ASL', SHIFT_MODES, SHIFT_CYCLES);
  defineMnemonic('LSR', SHIFT_MODES, SHIFT_CYCLES);
  defineMnemonic('ROL', SHIFT_MODES, SHIFT_CYCLES);
  defineMnemonic('ROR', SHIFT_MODES, SHIFT_CYCLES);
  defineMnemonic('XCH', STORE_MODES, {
    zp: 5, zpx: 6, abs: 6, absx: 7, absy: 7, indx: 8, indy: 8
  });

  /* ---- 分支（相對位移） ---- */
  ['BCC', 'BCS', 'BEQ', 'BNE', 'BMI', 'BPL', 'BVC', 'BVS',
   'BRA', 'BGE', 'BLT', 'BGT', 'BLE'].forEach(function (mn) {
    defineMnemonic(mn, ['rel']);
  });
  defineMnemonic('BSR', ['rel'], { rel: 4 });

  /* ---- 跳躍 ---- */
  defineMnemonic('JMP', ['abs'], { abs: 3 });
  defineMnemonic('JMP', ['ind'], { ind: 5 });
  defineMnemonic('JSR', ['abs'], { abs: 6 });

  /* ---- 隱含模式（暫存器／堆疊／旗標／系統） ---- */
  var IMPLIED = [
    'TAX', 'TAY', 'TXA', 'TYA', 'TSX', 'TXS', 'SWP',
    'CLA', 'CLX', 'CLY',
    'PHA', 'PHP', 'PHX', 'PHY',
    'INX', 'INY', 'DEX', 'DEY', 'INA', 'DEA', 'NEG', 'CPL',
    'CLC', 'SEC', 'CLI', 'SEI', 'CLV', 'CLD', 'SED',
    'NOP', 'SWI'
  ];
  IMPLIED.forEach(function (mn) {
    defineMnemonic(mn, ['imp']);
  });
  /* 彈出堆疊與返回類多 2 週期 */
  ['PLA', 'PLP', 'PLX', 'PLY'].forEach(function (mn) {
    defineMnemonic(mn, ['imp'], { imp: 4 });
  });
  defineMnemonic('RTS', ['imp'], { imp: 6 });
  defineMnemonic('RTI', ['imp'], { imp: 6 });

  /* ---- 保留編碼 ---- */
  defineOpcodeAt(0x00, 'BRK', 'imp', 7);
  defineOpcodeAt(0xFE, 'WAI', 'imp', 2);
  defineOpcodeAt(0xFF, 'HLT', 'imp', 2);

  emu.OPCODES = OPCODES;

  /* 反查表：'LDA:imm' -> opcode，供組譯器與測試使用 */
  var OPCODE_BY_MN_MODE = {};
  var OPCODE_COUNT = 0;
  OPCODES.forEach(function (op, opcode) {
    if (!op) return;
    OPCODE_COUNT++;
    OPCODE_BY_MN_MODE[op.mn + ':' + op.mode] = opcode;
  });
  emu.OPCODE_BY_MN_MODE = OPCODE_BY_MN_MODE;
  emu.OPCODE_COUNT = OPCODE_COUNT;
  emu.MNEMONIC_COUNT = emu.MNEMONICS.length;

  emu.findOpcode = function (mn, mode) {
    if (!mn || !mode) return -1;
    var key = String(mn).toUpperCase() + ':' + String(mode).toLowerCase();
    var opcode = OPCODE_BY_MN_MODE[key];
    return opcode == null ? -1 : opcode;
  };

  emu.opcodeInfo = function (opcode) {
    return OPCODES[opcode & 0xFF] || null;
  };

  /* 驗證指令表完整性：尺寸、重複、模式合法、handler 存在。
   * handler 檢查延後到 HANDLERS 定義後才有意義，
   * 因此本函式在呼叫當下讀取 HANDLERS（見下方）。 */
  emu.validateOpcodeTable = function () {
    var errors = [];
    var seen = {};
    var count = 0;
    for (var opcode = 0; opcode < 256; opcode++) {
      var op = OPCODES[opcode];
      if (!op) continue;
      count++;
      var info = ADDRESSING_MODES[op.mode];
      if (!info) {
        errors.push(hex8(opcode) + ' ' + op.mn + ' 模式不合法：' + op.mode);
        continue;
      }
      if (op.size !== info.size) {
        errors.push(hex8(opcode) + ' ' + op.mn + ' ' + op.mode +
          ' size=' + op.size + ' 應為 ' + info.size);
      }
      if (!(op.cycles >= 1 && op.cycles <= 20)) {
        errors.push(hex8(opcode) + ' ' + op.mn + ' cycles 異常：' + op.cycles);
      }
      var key = op.mn + ':' + op.mode;
      if (seen[key] != null) {
        errors.push(key + ' 重複定義於 ' + hex8(seen[key]) +
          ' 與 ' + hex8(opcode));
      }
      seen[key] = opcode;
      if (!MNEMONIC_INFO[op.mn]) {
        errors.push(hex8(opcode) + ' ' + op.mn + ' 缺中繼資料');
      }
      if (typeof HANDLERS !== 'undefined' && !HANDLERS[op.mn]) {
        errors.push(hex8(opcode) + ' ' + op.mn + ' 缺執行 handler');
      }
    }
    emu.MNEMONICS.forEach(function (mn) {
      if (!MNEMONIC_INFO[mn].modes.length) {
        errors.push(mn + ' 沒有任何定址模式');
      }
    });
    return {
      ok: errors.length === 0,
      errors: errors,
      opcodeCount: count,
      mnemonicCount: emu.MNEMONICS.length,
      illegalCount: 256 - count
    };
  };

  /* 人類可讀的指令表（供文件／除錯 UI 顯示） */
  emu.opcodeTableText = function () {
    var lines = [];
    lines.push('KC-8 指令表：' + OPCODE_COUNT + ' 個 opcode、' +
      emu.MNEMONICS.length + ' 個助記碼');
    emu.MNEMONICS.forEach(function (mn) {
      var parts = MNEMONIC_INFO[mn].modes.map(function (mode) {
        var opcode = OPCODE_BY_MN_MODE[mn + ':' + mode];
        var op = OPCODES[opcode];
        return mode + '=' + hex(opcode, 2) + '(' + op.cycles + 'cyc)';
      });
      lines.push(mn + '  ' + parts.join('  '));
    });
    return lines.join('\n');
  };

  /* ============================================================
   * CPU
   * ------------------------------------------------------------
   * bus 介面：{ read(addr)->byte, write(addr, byte) }
   * 選用 bus 欄位：
   *   nmiVector / irqVector：數字，或回傳數字的函式
   *   resetVector：數字或函式（reset 未給 entry 時使用）
   *   onBrk(cpu)：回傳 true 表示已處理、不跳向量
   *   rngByte()：提供 RND 指令的隨機來源（主機 RNG）
   * 若未提供向量，退回讀取記憶體 $FFFA（NMI）/$FFFE（IRQ），
   * 與傳統 8 位元主機的向量表習慣一致。
   * ============================================================ */
  function CPU(bus) {
    if (!bus || typeof bus.read !== 'function' ||
        typeof bus.write !== 'function') {
      throw new Error('CPU 需要 bus 物件 {read(addr), write(addr, byte)}');
    }
    this.bus = bus;
    this.a = 0;
    this.x = 0;
    this.y = 0;
    this.sp = 0xFD;
    this.pc = 0;
    this.p = FLAG.I | FLAG.U;
    this.cycles = 0;            // 累計週期（reset 時歸零）
    this.instructions = 0;      // 累計指令數
    this.halted = false;        // HLT 或非法 opcode 後為 true
    this.waiting = false;       // WAI 等待中斷中
    this.illegalOpcode = -1;    // 最近一次非法 opcode（-1 = 無）
    this.illegalPc = -1;
    this.lastOpcode = -1;
    this.lastMnemonic = '';
    this.nmiVector = null;      // 可由外部直接設定數字
    this.irqVector = null;
    this.onBrk = null;          // 可由外部直接設定函式
    this.onIllegal = null;      // 回傳 true 表示已處理
    this.rngState = DEFAULT_SEED;
    this._resolved = { addr: null, operand: 0, pageCrossed: false };
    this._readCache = null;
    var self = this;
    this._ctx = {
      op: null, mode: 'imp', addr: null, operand: 0,
      pageCrossed: false, pc: 0, nextPc: 0,
      extraCycles: 0, jumped: false,
      read: function () {
        if (self._readCache !== null) return self._readCache;
        var ctx = self._ctx;
        if (ctx.mode === 'imm') {
          self._readCache = ctx.operand & 0xFF;
        } else if (ctx.mode === 'acc') {
          self._readCache = self.a;
        } else {
          self._readCache = self.read(ctx.addr);
        }
        return self._readCache;
      },
      write: function (value) {
        value &= 0xFF;
        self._readCache = value;
        if (self._ctx.mode === 'acc') {
          self.a = value;
        } else {
          self.write(self._ctx.addr, value);
        }
      },
      jump: function (addr) {
        self.pc = addr & 0xFFFF;
        self._ctx.jumped = true;
      }
    };
    this.traceEnabled = false;
    this.traceLimit = 1024;
    this.trace = [];
    this.profileEnabled = false;
    this.profile = null;
    this.resetProfile();
  }

  /* ---------- 旗標 ---------- */
  CPU.prototype.getFlag = function (flag) {
    return (this.p & flag) !== 0;
  };
  CPU.prototype.setFlag = function (flag, on) {
    if (on) {
      this.p = (this.p | flag) & 0xFF;
    } else {
      this.p = (this.p & ~flag) & 0xFF;
    }
    this.p |= FLAG.U;
    return this.p;
  };
  CPU.prototype.setZN = function (value) {
    value &= 0xFF;
    this.setFlag(FLAG.Z, value === 0);
    this.setFlag(FLAG.N, (value & 0x80) !== 0);
    return value;
  };
  CPU.prototype.flagString = function () {
    return emu.cpuFlagString(this.p);
  };

  /* ---------- 記憶體存取（經 bus） ---------- */
  CPU.prototype.read = function (addr) {
    return this.bus.read(addr & 0xFFFF) & 0xFF;
  };
  CPU.prototype.write = function (addr, value) {
    this.bus.write(addr & 0xFFFF, value & 0xFF);
  };
  CPU.prototype.read16 = function (addr) {
    addr &= 0xFFFF;
    var lo = this.read(addr);
    var hi = this.read((addr + 1) & 0xFFFF);
    return lo | (hi << 8);
  };
  /* 零頁 16 位元讀取：高位元組在零頁內環繞 */
  CPU.prototype.read16Zp = function (addr) {
    addr &= 0xFF;
    var lo = this.read(addr);
    var hi = this.read((addr + 1) & 0xFF);
    return lo | (hi << 8);
  };

  /* ---------- 堆疊（$0100-$01FF） ---------- */
  CPU.prototype.push = function (value) {
    this.write(STACK_BASE + this.sp, value & 0xFF);
    this.sp = (this.sp - 1) & 0xFF;
  };
  CPU.prototype.pull = function () {
    this.sp = (this.sp + 1) & 0xFF;
    return this.read(STACK_BASE + this.sp);
  };
  CPU.prototype.push16 = function (value) {
    this.push((value >> 8) & 0xFF);
    this.push(value & 0xFF);
  };
  CPU.prototype.pull16 = function () {
    var lo = this.pull();
    var hi = this.pull();
    return lo | (hi << 8);
  };
  CPU.prototype.peekStack = function (depth) {
    depth = depth || 0;
    return this.read(STACK_BASE + ((this.sp + 1 + depth) & 0xFF));
  };
  CPU.prototype.stackDepth = function () {
    return (0xFD - this.sp) & 0xFF;
  };

  /* ---------- 向量解析 ---------- */
  CPU.prototype.resolveVector = function (kind) {
    var field = kind === 'nmi' ? 'nmiVector' : 'irqVector';
    var candidates = [this[field], this.bus[field]];
    for (var i = 0; i < candidates.length; i++) {
      var v = candidates[i];
      if (typeof v === 'function') v = v.call(this.bus, this);
      if (typeof v === 'number' && v !== 0) return v & 0xFFFF;
      if (typeof v === 'number' && v === 0) return 0;
    }
    /* 未提供向量：讀傳統向量表 */
    return this.read16(kind === 'nmi' ? 0xFFFA : 0xFFFE);
  };

  /* ---------- 重置 ---------- */
  CPU.prototype.reset = function (entry) {
    this.a = 0;
    this.x = 0;
    this.y = 0;
    this.sp = 0xFD;
    this.p = FLAG.I | FLAG.U;
    this.cycles = 0;
    this.instructions = 0;
    this.halted = false;
    this.waiting = false;
    this.illegalOpcode = -1;
    this.illegalPc = -1;
    this.lastOpcode = -1;
    this.lastMnemonic = '';
    if (entry == null) {
      var rv = this.bus.resetVector;
      if (typeof rv === 'function') rv = rv.call(this.bus, this);
      entry = typeof rv === 'number' ? rv : this.read16(0xFFFC);
    }
    this.pc = entry & 0xFFFF;
    this.clearTrace();
    return this.pc;
  };

  CPU.prototype.seedRng = function (seed) {
    this.rngState = (seed >>> 0) || DEFAULT_SEED;
    return this.rngState;
  };

  /* RND 指令的隨機來源：優先 bus.rngByte（主機 RNG），
   * 否則用 CPU 內建 xorshift32。 */
  CPU.prototype.randomByte = function () {
    if (typeof this.bus.rngByte === 'function') {
      return this.bus.rngByte() & 0xFF;
    }
    var s = this.rngState >>> 0;
    s ^= (s << 13) >>> 0; s >>>= 0;
    s ^= s >> 17;
    s ^= (s << 5) >>> 0; s >>>= 0;
    this.rngState = s || DEFAULT_SEED;
    return s & 0xFF;
  };

  /* ============================================================
   * 定址解析
   * 回傳 { addr, operand, pageCrossed }
   *   addr    有效位址（imm/acc/imp 為 null，rel 為分支目標）
   *   operand 原始運算元值（imm 的常數、zp 位址、abs 位址、
   *           rel 的有號位移）
   * pcAfter 為下一條指令位址（分支位移的基準）。
   * ============================================================ */
  CPU.prototype.resolveAddress = function (mode, pcAfter) {
    return this._resolveInto(mode, pcAfter,
      { addr: null, operand: 0, pageCrossed: false });
  };
  CPU.prototype._resolveInto = function (mode, pcAfter, out) {
    var b0 = this.read((this.pc + 1) & 0xFFFF);
    var b1 = this.read((this.pc + 2) & 0xFFFF);
    var wordOperand = b0 | (b1 << 8);
    out.pageCrossed = false;
    switch (mode) {
      case 'imp':
      case 'acc':
        out.addr = null; out.operand = 0;
        break;
      case 'imm':
        out.addr = null; out.operand = b0;
        break;
      case 'zp':
        out.addr = b0; out.operand = b0;
        break;
      case 'zpx':
        out.addr = (b0 + this.x) & 0xFF; out.operand = b0;
        break;
      case 'zpy':
        out.addr = (b0 + this.y) & 0xFF; out.operand = b0;
        break;
      case 'abs':
        out.addr = wordOperand; out.operand = wordOperand;
        break;
      case 'absx':
        out.addr = (wordOperand + this.x) & 0xFFFF;
        out.operand = wordOperand;
        out.pageCrossed = pageCrossed(wordOperand, out.addr);
        break;
      case 'absy':
        out.addr = (wordOperand + this.y) & 0xFFFF;
        out.operand = wordOperand;
        out.pageCrossed = pageCrossed(wordOperand, out.addr);
        break;
      case 'indx':
        out.addr = this.read16Zp((b0 + this.x) & 0xFF);
        out.operand = b0;
        break;
      case 'indy': {
        var base = this.read16Zp(b0);
        out.addr = (base + this.y) & 0xFFFF;
        out.operand = b0;
        out.pageCrossed = pageCrossed(base, out.addr);
        break;
      }
      case 'rel': {
        var offset = toSigned8(b0);
        out.addr = (pcAfter + offset) & 0xFFFF;
        out.operand = offset;
        out.pageCrossed = pageCrossed(pcAfter, out.addr);
        break;
      }
      case 'ind':
        /* 間接跳躍：正確讀取跨頁指標（不重現 6502 的頁界 bug） */
        out.addr = this.read16(wordOperand);
        out.operand = wordOperand;
        break;
      default:
        throw new Error('未知定址模式：' + mode);
    }
    return out;
  };

  /* ============================================================
   * 中斷
   * kind: 'nmi'（不可遮罩）| 'irq'（受 I 旗標遮罩）
   * 成功進入回傳 true 並消耗 7 週期；被遮罩或無向量回傳 false。
   * 推入 PC 與 P（B=0、U=1），設定 I，喚醒 WAI。
   * ============================================================ */
  CPU.prototype.interrupt = function (kind) {
    kind = String(kind || 'irq').toLowerCase();
    if (kind !== 'nmi' && kind !== 'irq') {
      throw new Error('中斷種類必須是 nmi 或 irq：' + kind);
    }
    if (this.halted) return false;
    if (kind === 'irq' && this.getFlag(FLAG.I)) {
      /* IRQ 被遮罩時不進入向量，但仍喚醒 WAI（65C02 行為）：
       * CPU 繼續執行 WAI 的下一條指令。 */
      if (this.waiting) this.waiting = false;
      return false;
    }
    var vector = this.resolveVector(kind);
    if (!vector) return false;
    this.push16(this.pc);
    this.push((this.p & ~FLAG.B) | FLAG.U);
    this.setFlag(FLAG.I, true);
    this.waiting = false;
    this.pc = vector;
    this.cycles += 7;
    return true;
  };

  CPU.prototype.wake = function () {
    var was = this.waiting;
    this.waiting = false;
    return was;
  };

  /* ============================================================
   * 追蹤（trace）與效能分析（profile）
   * ============================================================ */
  CPU.prototype.clearTrace = function () {
    this.trace.length = 0;
  };
  CPU.prototype.getTrace = function () {
    return this.trace.slice();
  };
  CPU.prototype.recordTrace = function (entry) {
    this.trace.push(entry);
    if (this.trace.length > this.traceLimit) {
      this.trace.splice(0, this.trace.length - this.traceLimit);
    }
  };
  CPU.prototype.resetProfile = function () {
    this.profile = {
      counts: {},        // 助記碼 -> 執行次數
      cyclesByMn: {},    // 助記碼 -> 累計週期
      opcodeCounts: new Uint32Array(256),
      totalInstructions: 0,
      totalCycles: 0
    };
  };
  CPU.prototype.getProfile = function () {
    var rows = [];
    var counts = this.profile.counts;
    var cyclesByMn = this.profile.cyclesByMn;
    Object.keys(counts).forEach(function (mn) {
      rows.push({
        mnemonic: mn,
        count: counts[mn],
        cycles: cyclesByMn[mn] || 0
      });
    });
    rows.sort(function (a, b) { return b.cycles - a.cycles; });
    return {
      rows: rows,
      totalInstructions: this.profile.totalInstructions,
      totalCycles: this.profile.totalCycles
    };
  };

  /* ============================================================
   * 狀態存取（存檔狀態用）
   * ============================================================ */
  CPU.prototype.getState = function () {
    return {
      a: this.a, x: this.x, y: this.y,
      sp: this.sp, pc: this.pc, p: this.p,
      cycles: this.cycles,
      instructions: this.instructions,
      halted: this.halted,
      waiting: this.waiting,
      rngState: this.rngState
    };
  };
  CPU.prototype.setState = function (state) {
    if (!state) throw new Error('CPU setState 需要狀態物件');
    this.a = state.a & 0xFF;
    this.x = state.x & 0xFF;
    this.y = state.y & 0xFF;
    this.sp = state.sp & 0xFF;
    this.pc = state.pc & 0xFFFF;
    this.p = (state.p & ~FLAG.B) | FLAG.U;
    this.cycles = state.cycles || 0;
    this.instructions = state.instructions || 0;
    this.halted = !!state.halted;
    this.waiting = !!state.waiting;
    if (state.rngState != null) {
      this.rngState = (state.rngState >>> 0) || DEFAULT_SEED;
    }
    return this;
  };
  CPU.prototype.describe = function () {
    return 'PC=' + hex16(this.pc) +
      ' A=' + hex8(this.a) + ' X=' + hex8(this.x) +
      ' Y=' + hex8(this.y) + ' SP=' + hex8(this.sp) +
      ' P=' + hex8(this.p) + ' [' + this.flagString() + ']' +
      (this.halted ? ' 已停機' : '') +
      (this.waiting ? ' 等待中斷' : '');
  };

  /* 若反組譯器已載入，用它顯示目前 PC 的指令（除錯器用） */
  CPU.prototype.disasmAt = function (addr) {
    addr = addr == null ? this.pc : (addr & 0xFFFF);
    if (typeof emu.disassemble === 'function') {
      try {
        var result = emu.disassemble(
          function (a) { return this.read(a); }.bind(this), addr);
        if (typeof result === 'string') return result;
        if (result && typeof result.text === 'string') return result.text;
        if (result && typeof result.mnemonic === 'string') {
          return result.mnemonic +
            (result.operandText ? ' ' + result.operandText : '');
        }
      } catch (err) {
        /* 反組譯器簽名不符時退回下方簡易格式 */
      }
    }
    var opcode = this.read(addr);
    var op = OPCODES[opcode];
    if (!op) return hex16(addr) + '  ??? ' + hex8(opcode) + '（非法）';
    return hex16(addr) + '  ' + op.mn + ' (' + op.mode + ')';
  };

  /* ============================================================
   * 指令執行
   * ctx 物件傳給 handler：
   *   op / mode / addr / operand / pageCrossed
   *   pc       本指令位址
   *   nextPc   下一條指令位址
   *   read()   讀取運算元值（imm 常數、acc 為 A、其餘讀記憶體；
   *            結果快取，避免 IO 副作用重複觸發）
   *   write(v) 寫回 acc 或記憶體
   *   jump(addr) 設定 PC 並標記已跳躍
   *   extraCycles handler 可累加額外週期（分支成立等）
   * ============================================================ */
  var PAGE_PENALTY_MN = {
    LDA: 1, LDX: 1, LDY: 1, AND: 1, ORA: 1, EOR: 1,
    ADC: 1, SBC: 1, CMP: 1, MUL: 1, DIV: 1, MOD: 1,
    RND: 1, BIT: 1
  };

  CPU.prototype.step = function () {
    if (this.halted) return 0;
    if (this.waiting) {
      /* WAI 閒置：每呼叫一次消耗 1 週期，直到中斷喚醒 */
      this.cycles += 1;
      return 1;
    }
    var pc = this.pc;
    var opcode = this.read(pc);
    var op = OPCODES[opcode];
    if (!op) {
      this.illegalOpcode = opcode;
      this.illegalPc = pc;
      this.lastOpcode = opcode;
      this.lastMnemonic = '???';
      var handled = false;
      var cb = this.onIllegal || this.bus.onIllegal;
      if (typeof cb === 'function') {
        handled = !!cb.call(this.bus, this, opcode, pc);
      }
      this.cycles += 2;
      this.instructions += 1;
      if (handled) {
        this.pc = (pc + 1) & 0xFFFF;
      } else {
        this.halted = true;
      }
      return 2;
    }

    var nextPc = (pc + op.size) & 0xFFFF;
    var resolved = this._resolveInto(op.mode, nextPc, this._resolved);
    var ctx = this._ctx;
    ctx.op = op;
    ctx.mode = op.mode;
    ctx.addr = resolved.addr;
    ctx.operand = resolved.operand;
    ctx.pageCrossed = resolved.pageCrossed;
    ctx.pc = pc;
    ctx.nextPc = nextPc;
    ctx.extraCycles = 0;
    ctx.jumped = false;
    this._readCache = null;

    if (this.traceEnabled) {
      this.recordTrace({
        pc: pc,
        opcode: opcode,
        mn: op.mn,
        mode: op.mode,
        a: this.a, x: this.x, y: this.y,
        sp: this.sp, p: this.p,
        cycles: this.cycles,
        text: this.disasmAt(pc)
      });
    }

    var handler = HANDLERS[op.mn];
    handler(this, ctx);

    if (!ctx.jumped) {
      this.pc = nextPc;
    }
    var used = op.cycles + ctx.extraCycles;
    if (resolved.pageCrossed && PAGE_PENALTY_MN[op.mn] &&
        (op.mode === 'absx' || op.mode === 'absy' || op.mode === 'indy')) {
      used += 1;
    }
    this.cycles += used;
    this.instructions += 1;
    this.lastOpcode = opcode;
    this.lastMnemonic = op.mn;
    if (this.profileEnabled) {
      var prof = this.profile;
      prof.counts[op.mn] = (prof.counts[op.mn] || 0) + 1;
      prof.cyclesByMn[op.mn] = (prof.cyclesByMn[op.mn] || 0) + used;
      prof.opcodeCounts[opcode]++;
      prof.totalInstructions += 1;
      prof.totalCycles += used;
    }
    return used;
  };

  /* 連續執行 n 條指令（或直到停機），回傳實際週期 */
  CPU.prototype.runInstructions = function (n) {
    var total = 0;
    for (var i = 0; i < n; i++) {
      if (this.halted) break;
      total += this.step();
    }
    return total;
  };

  /* 執行直到累計週期達到目標（或停機），回傳實際週期 */
  CPU.prototype.runCycles = function (target) {
    var total = 0;
    while (total < target && !this.halted) {
      var used = this.step();
      if (used === 0) break;
      total += used;
    }
    return total;
  };

  emu.CPU = CPU;
  emu.createCPU = function (bus) {
    return new CPU(bus);
  };

  /* ============================================================
   * 指令 handler
   * 每個助記碼一個函式；validateOpcodeTable 會確認齊全。
   * ============================================================ */
  var HANDLERS = {};

  /* ---------- 載入 ---------- */
  HANDLERS.LDA = function (cpu, ctx) {
    cpu.a = cpu.setZN(ctx.read());
  };
  HANDLERS.LDX = function (cpu, ctx) {
    cpu.x = cpu.setZN(ctx.read());
  };
  HANDLERS.LDY = function (cpu, ctx) {
    cpu.y = cpu.setZN(ctx.read());
  };

  /* ---------- 儲存 ---------- */
  HANDLERS.STA = function (cpu, ctx) {
    cpu.write(ctx.addr, cpu.a);
  };
  HANDLERS.STX = function (cpu, ctx) {
    cpu.write(ctx.addr, cpu.x);
  };
  HANDLERS.STY = function (cpu, ctx) {
    cpu.write(ctx.addr, cpu.y);
  };
  HANDLERS.STZ = function (cpu, ctx) {
    cpu.write(ctx.addr, 0);
  };

  /* ---------- 暫存器傳送 ---------- */
  HANDLERS.TAX = function (cpu) {
    cpu.x = cpu.setZN(cpu.a);
  };
  HANDLERS.TAY = function (cpu) {
    cpu.y = cpu.setZN(cpu.a);
  };
  HANDLERS.TXA = function (cpu) {
    cpu.a = cpu.setZN(cpu.x);
  };
  HANDLERS.TYA = function (cpu) {
    cpu.a = cpu.setZN(cpu.y);
  };
  HANDLERS.TSX = function (cpu) {
    cpu.x = cpu.setZN(cpu.sp);
  };
  HANDLERS.TXS = function (cpu) {
    cpu.sp = cpu.x & 0xFF;
  };
  HANDLERS.SWP = function (cpu) {
    var tmp = cpu.x;
    cpu.x = cpu.y;
    cpu.y = tmp;
    cpu.setZN(cpu.x);
  };
  HANDLERS.CLA = function (cpu) {
    cpu.a = cpu.setZN(0);
  };
  HANDLERS.CLX = function (cpu) {
    cpu.x = cpu.setZN(0);
  };
  HANDLERS.CLY = function (cpu) {
    cpu.y = cpu.setZN(0);
  };

  /* ---------- 堆疊 ---------- */
  HANDLERS.PHA = function (cpu) {
    cpu.push(cpu.a);
  };
  HANDLERS.PLA = function (cpu) {
    cpu.a = cpu.setZN(cpu.pull());
  };
  HANDLERS.PHP = function (cpu) {
    cpu.push(cpu.p | FLAG.B | FLAG.U);
  };
  HANDLERS.PLP = function (cpu) {
    cpu.p = (cpu.pull() & ~FLAG.B) | FLAG.U;
  };
  HANDLERS.PHX = function (cpu) {
    cpu.push(cpu.x);
  };
  HANDLERS.PLX = function (cpu) {
    cpu.x = cpu.setZN(cpu.pull());
  };
  HANDLERS.PHY = function (cpu) {
    cpu.push(cpu.y);
  };
  HANDLERS.PLY = function (cpu) {
    cpu.y = cpu.setZN(cpu.pull());
  };

  /* ---------- 邏輯 ---------- */
  HANDLERS.AND = function (cpu, ctx) {
    cpu.a = cpu.setZN(cpu.a & ctx.read());
  };
  HANDLERS.ORA = function (cpu, ctx) {
    cpu.a = cpu.setZN(cpu.a | ctx.read());
  };
  HANDLERS.EOR = function (cpu, ctx) {
    cpu.a = cpu.setZN(cpu.a ^ ctx.read());
  };
  HANDLERS.BIT = function (cpu, ctx) {
    var m = ctx.read();
    cpu.setFlag(FLAG.Z, (cpu.a & m) === 0);
    if (ctx.mode !== 'imm') {
      cpu.setFlag(FLAG.N, (m & 0x80) !== 0);
      cpu.setFlag(FLAG.V, (m & 0x40) !== 0);
    }
  };
  HANDLERS.TSB = function (cpu, ctx) {
    var m = ctx.read();
    cpu.setFlag(FLAG.Z, (cpu.a & m) === 0);
    ctx.write(m | cpu.a);
  };
  HANDLERS.TRB = function (cpu, ctx) {
    var m = ctx.read();
    cpu.setFlag(FLAG.Z, (cpu.a & m) === 0);
    ctx.write(m & ~cpu.a);
  };
  HANDLERS.CPL = function (cpu) {
    cpu.a = cpu.setZN(~cpu.a);
  };

  /* ---------- 加減法（含 BCD） ---------- */
  function adcBinary(cpu, m) {
    var carry = cpu.getFlag(FLAG.C) ? 1 : 0;
    var sum = cpu.a + m + carry;
    var result = sum & 0xFF;
    cpu.setFlag(FLAG.V,
      ((~(cpu.a ^ m)) & (cpu.a ^ result) & 0x80) !== 0);
    cpu.setFlag(FLAG.C, sum > 0xFF);
    cpu.a = cpu.setZN(result);
  }
  function adcDecimal(cpu, m) {
    var carry = cpu.getFlag(FLAG.C) ? 1 : 0;
    var binary = cpu.a + m + carry;
    cpu.setFlag(FLAG.V,
      ((~(cpu.a ^ m)) & (cpu.a ^ binary) & 0x80) !== 0);
    var lo = (cpu.a & 0x0F) + (m & 0x0F) + carry;
    if (lo > 9) lo += 6;
    var hi = (cpu.a >> 4) + (m >> 4) + (lo > 0x0F ? 1 : 0);
    if (hi > 9) hi += 6;
    var result = ((hi << 4) | (lo & 0x0F)) & 0xFF;
    cpu.setFlag(FLAG.C, hi > 0x0F);
    cpu.a = cpu.setZN(result);
  }
  HANDLERS.ADC = function (cpu, ctx) {
    var m = ctx.read();
    if (cpu.getFlag(FLAG.D)) {
      adcDecimal(cpu, m);
    } else {
      adcBinary(cpu, m);
    }
  };

  function sbcBinary(cpu, m) {
    var borrow = cpu.getFlag(FLAG.C) ? 0 : 1;
    var diff = cpu.a - m - borrow;
    var result = diff & 0xFF;
    cpu.setFlag(FLAG.V,
      (((cpu.a ^ m)) & (cpu.a ^ result) & 0x80) !== 0);
    cpu.setFlag(FLAG.C, diff >= 0);
    cpu.a = cpu.setZN(result);
  }
  function sbcDecimal(cpu, m) {
    var borrow = cpu.getFlag(FLAG.C) ? 0 : 1;
    var binary = cpu.a - m - borrow;
    cpu.setFlag(FLAG.V,
      (((cpu.a ^ m)) & (cpu.a ^ binary) & 0x80) !== 0);
    cpu.setFlag(FLAG.C, binary >= 0);
    var lo = (cpu.a & 0x0F) - (m & 0x0F) - borrow;
    var hi = (cpu.a >> 4) - (m >> 4);
    if (lo < 0) {
      lo -= 6;
      hi -= 1;
    }
    if (hi < 0) hi -= 6;
    var result = ((hi << 4) | (lo & 0x0F)) & 0xFF;
    cpu.a = cpu.setZN(result);
  }
  HANDLERS.SBC = function (cpu, ctx) {
    var m = ctx.read();
    if (cpu.getFlag(FLAG.D)) {
      sbcDecimal(cpu, m);
    } else {
      sbcBinary(cpu, m);
    }
  };

  /* ---------- 乘除法與隨機 ---------- */
  HANDLERS.MUL = function (cpu, ctx) {
    var product = cpu.a * ctx.read();
    cpu.a = product & 0xFF;
    cpu.x = (product >> 8) & 0xFF;
    cpu.setFlag(FLAG.C, product > 0xFF);
    cpu.setFlag(FLAG.Z, product === 0);
    cpu.setFlag(FLAG.N, (cpu.a & 0x80) !== 0);
  };
  HANDLERS.DIV = function (cpu, ctx) {
    var divisor = ctx.read();
    if (divisor === 0) {
      cpu.x = cpu.a;
      cpu.a = 0xFF;
      cpu.setFlag(FLAG.C, true);
      cpu.setFlag(FLAG.V, true);
      cpu.setZN(cpu.a);
      return;
    }
    var quotient = Math.floor(cpu.a / divisor);
    cpu.x = cpu.a % divisor;
    cpu.a = quotient & 0xFF;
    cpu.setFlag(FLAG.C, false);
    cpu.setZN(cpu.a);
  };
  HANDLERS.MOD = function (cpu, ctx) {
    var divisor = ctx.read();
    if (divisor === 0) {
      cpu.setFlag(FLAG.C, true);
      cpu.setZN(cpu.a);
      return;
    }
    cpu.a = cpu.a % divisor;
    cpu.setFlag(FLAG.C, false);
    cpu.setZN(cpu.a);
  };
  HANDLERS.RND = function (cpu, ctx) {
    var modulus = ctx.read();
    var value;
    if (modulus === 0) {
      value = cpu.randomByte();
    } else {
      /* 拒絕取樣避免取模偏差（modulus 為 2 的冪時一次命中） */
      var limit = 256 - (256 % modulus);
      var tries = 0;
      do {
        value = cpu.randomByte();
        tries++;
      } while (value >= limit && tries < 64);
      value = value % modulus;
    }
    cpu.a = cpu.setZN(value);
  };
  HANDLERS.NEG = function (cpu) {
    var original = cpu.a;
    cpu.a = cpu.setZN(-original);
    cpu.setFlag(FLAG.C, original === 0);
    cpu.setFlag(FLAG.V, original === 0x80);
  };
  HANDLERS.INA = function (cpu) {
    cpu.a = cpu.setZN(cpu.a + 1);
  };
  HANDLERS.DEA = function (cpu) {
    cpu.a = cpu.setZN(cpu.a - 1);
  };

  /* ---------- 比較 ---------- */
  function compare(cpu, reg, m) {
    var diff = (reg - m) & 0xFF;
    cpu.setFlag(FLAG.C, reg >= m);
    cpu.setZN(diff);
  }
  HANDLERS.CMP = function (cpu, ctx) {
    compare(cpu, cpu.a, ctx.read());
  };
  HANDLERS.CPX = function (cpu, ctx) {
    compare(cpu, cpu.x, ctx.read());
  };
  HANDLERS.CPY = function (cpu, ctx) {
    compare(cpu, cpu.y, ctx.read());
  };

  /* ---------- 讀寫修改與移位 ---------- */
  HANDLERS.INC = function (cpu, ctx) {
    var value = (ctx.read() + 1) & 0xFF;
    ctx.write(value);
    cpu.setZN(value);
  };
  HANDLERS.DEC = function (cpu, ctx) {
    var value = (ctx.read() - 1) & 0xFF;
    ctx.write(value);
    cpu.setZN(value);
  };
  HANDLERS.ASL = function (cpu, ctx) {
    var value = ctx.read();
    cpu.setFlag(FLAG.C, (value & 0x80) !== 0);
    value = (value << 1) & 0xFF;
    ctx.write(value);
    cpu.setZN(value);
  };
  HANDLERS.LSR = function (cpu, ctx) {
    var value = ctx.read();
    cpu.setFlag(FLAG.C, (value & 0x01) !== 0);
    value = (value >> 1) & 0xFF;
    ctx.write(value);
    cpu.setZN(value);
  };
  HANDLERS.ROL = function (cpu, ctx) {
    var value = ctx.read();
    var carryIn = cpu.getFlag(FLAG.C) ? 1 : 0;
    cpu.setFlag(FLAG.C, (value & 0x80) !== 0);
    value = ((value << 1) | carryIn) & 0xFF;
    ctx.write(value);
    cpu.setZN(value);
  };
  HANDLERS.ROR = function (cpu, ctx) {
    var value = ctx.read();
    var carryIn = cpu.getFlag(FLAG.C) ? 0x80 : 0;
    cpu.setFlag(FLAG.C, (value & 0x01) !== 0);
    value = ((value >> 1) | carryIn) & 0xFF;
    ctx.write(value);
    cpu.setZN(value);
  };
  HANDLERS.XCH = function (cpu, ctx) {
    var memValue = ctx.read();
    ctx.write(cpu.a);
    cpu.a = cpu.setZN(memValue);
  };

  /* ---------- 索引暫存器增減 ---------- */
  HANDLERS.INX = function (cpu) {
    cpu.x = cpu.setZN(cpu.x + 1);
  };
  HANDLERS.INY = function (cpu) {
    cpu.y = cpu.setZN(cpu.y + 1);
  };
  HANDLERS.DEX = function (cpu) {
    cpu.x = cpu.setZN(cpu.x - 1);
  };
  HANDLERS.DEY = function (cpu) {
    cpu.y = cpu.setZN(cpu.y - 1);
  };

  /* ---------- 分支 ---------- */
  function branchIf(cpu, ctx, condition) {
    if (!condition) return;
    ctx.extraCycles += 1;
    if (ctx.pageCrossed) ctx.extraCycles += 1;
    ctx.jump(ctx.addr);
  }
  HANDLERS.BCC = function (cpu, ctx) {
    branchIf(cpu, ctx, !cpu.getFlag(FLAG.C));
  };
  HANDLERS.BCS = function (cpu, ctx) {
    branchIf(cpu, ctx, cpu.getFlag(FLAG.C));
  };
  HANDLERS.BEQ = function (cpu, ctx) {
    branchIf(cpu, ctx, cpu.getFlag(FLAG.Z));
  };
  HANDLERS.BNE = function (cpu, ctx) {
    branchIf(cpu, ctx, !cpu.getFlag(FLAG.Z));
  };
  HANDLERS.BMI = function (cpu, ctx) {
    branchIf(cpu, ctx, cpu.getFlag(FLAG.N));
  };
  HANDLERS.BPL = function (cpu, ctx) {
    branchIf(cpu, ctx, !cpu.getFlag(FLAG.N));
  };
  HANDLERS.BVC = function (cpu, ctx) {
    branchIf(cpu, ctx, !cpu.getFlag(FLAG.V));
  };
  HANDLERS.BVS = function (cpu, ctx) {
    branchIf(cpu, ctx, cpu.getFlag(FLAG.V));
  };
  HANDLERS.BRA = function (cpu, ctx) {
    branchIf(cpu, ctx, true);
  };
  HANDLERS.BGE = function (cpu, ctx) {
    branchIf(cpu, ctx,
      cpu.getFlag(FLAG.N) === cpu.getFlag(FLAG.V));
  };
  HANDLERS.BLT = function (cpu, ctx) {
    branchIf(cpu, ctx,
      cpu.getFlag(FLAG.N) !== cpu.getFlag(FLAG.V));
  };
  HANDLERS.BGT = function (cpu, ctx) {
    branchIf(cpu, ctx,
      !cpu.getFlag(FLAG.Z) &&
      cpu.getFlag(FLAG.N) === cpu.getFlag(FLAG.V));
  };
  HANDLERS.BLE = function (cpu, ctx) {
    branchIf(cpu, ctx,
      cpu.getFlag(FLAG.Z) ||
      cpu.getFlag(FLAG.N) !== cpu.getFlag(FLAG.V));
  };
  HANDLERS.BSR = function (cpu, ctx) {
    /* 與 JSR 相同約定：推入返回位址減 1，RTS 彈出後加 1 */
    cpu.push16((ctx.nextPc - 1) & 0xFFFF);
    ctx.jump(ctx.addr);
  };

  /* ---------- 跳躍與子程式 ---------- */
  HANDLERS.JMP = function (cpu, ctx) {
    ctx.jump(ctx.addr);
  };
  HANDLERS.JSR = function (cpu, ctx) {
    /* 推入返回位址減 1（RTS 彈出後加 1），與 6502 習慣一致 */
    cpu.push16((ctx.nextPc - 1) & 0xFFFF);
    ctx.jump(ctx.addr);
  };
  HANDLERS.RTS = function (cpu, ctx) {
    ctx.jump((cpu.pull16() + 1) & 0xFFFF);
  };
  HANDLERS.RTI = function (cpu, ctx) {
    cpu.p = (cpu.pull() & ~FLAG.B) | FLAG.U;
    ctx.jump(cpu.pull16());
  };

  /* ---------- 旗標操作 ---------- */
  HANDLERS.CLC = function (cpu) {
    cpu.setFlag(FLAG.C, false);
  };
  HANDLERS.SEC = function (cpu) {
    cpu.setFlag(FLAG.C, true);
  };
  HANDLERS.CLI = function (cpu) {
    cpu.setFlag(FLAG.I, false);
  };
  HANDLERS.SEI = function (cpu) {
    cpu.setFlag(FLAG.I, true);
  };
  HANDLERS.CLV = function (cpu) {
    cpu.setFlag(FLAG.V, false);
  };
  HANDLERS.CLD = function (cpu) {
    cpu.setFlag(FLAG.D, false);
  };
  HANDLERS.SED = function (cpu) {
    cpu.setFlag(FLAG.D, true);
  };

  /* ---------- 系統 ---------- */
  HANDLERS.NOP = function () {
    /* 無操作 */
  };
  function softwareInterrupt(cpu, ctx, returnAddr) {
    var cb = cpu.onBrk || cpu.bus.onBrk;
    if (typeof cb === 'function' &&
        cb.call(cpu.bus, cpu, ctx.pc) === true) {
      /* 已由外部處理（例如除錯器中斷點），繼續下一條 */
      return;
    }
    var vector = cpu.resolveVector('irq');
    cpu.push16(returnAddr & 0xFFFF);
    cpu.push(cpu.p | FLAG.B | FLAG.U);
    cpu.setFlag(FLAG.I, true);
    if (!vector) {
      /* 無中斷處理程式：視為停機，方便除錯器定位 */
      cpu.halted = true;
      ctx.jump(returnAddr);
      return;
    }
    ctx.jump(vector);
  }
  HANDLERS.BRK = function (cpu, ctx) {
    /* BRK 為 1 byte 指令，但返回位址跳過後方 1 byte 簽名 */
    softwareInterrupt(cpu, ctx, (ctx.pc + 2) & 0xFFFF);
  };
  HANDLERS.SWI = function (cpu, ctx) {
    softwareInterrupt(cpu, ctx, ctx.nextPc);
  };
  HANDLERS.HLT = function (cpu) {
    cpu.halted = true;
  };
  HANDLERS.WAI = function (cpu) {
    cpu.waiting = true;
  };

  emu.HANDLERS = HANDLERS;

  /* ============================================================
   * 後備反組譯器
   * 組譯器團隊的 emu-asm.js 若已提供 emu.disassemble，
   * 本檔不覆寫；否則安裝此簡易版，讓除錯器隨時可用。
   * 簽名：disassemble(readFnOrMem, addr)
   *   -> { addr, opcode, mnemonic, mode, size, cycles,
   *        operand, operandText, bytes, text, target }
   * ============================================================ */
  function makeReader(source) {
    if (typeof source === 'function') {
      return function (addr) { return source(addr & 0xFFFF) & 0xFF; };
    }
    if (isArrayLike(source)) {
      return function (addr) { return source[addr & 0xFFFF] & 0xFF; };
    }
    if (source && typeof source.read === 'function') {
      return function (addr) { return source.read(addr & 0xFFFF) & 0xFF; };
    }
    throw new Error('disassemble 需要讀取函式、記憶體陣列或 bus 物件');
  }

  emu.formatOperand = function (op, operand, addr) {
    if (!op) return '';
    var lo = operand & 0xFF;
    switch (op.mode) {
      case 'imp': return '';
      case 'acc': return 'A';
      case 'imm': return '#$' + hex(lo, 2);
      case 'zp': return '$' + hex(lo, 2);
      case 'zpx': return '$' + hex(lo, 2) + ',X';
      case 'zpy': return '$' + hex(lo, 2) + ',Y';
      case 'abs': return '$' + hex(operand & 0xFFFF, 4);
      case 'absx': return '$' + hex(operand & 0xFFFF, 4) + ',X';
      case 'absy': return '$' + hex(operand & 0xFFFF, 4) + ',Y';
      case 'indx': return '($' + hex(lo, 2) + ',X)';
      case 'indy': return '($' + hex(lo, 2) + '),Y';
      case 'ind': return '($' + hex(operand & 0xFFFF, 4) + ')';
      case 'rel': {
        var target = ((addr + op.size) + toSigned8(lo)) & 0xFFFF;
        return '$' + hex(target, 4);
      }
      default: return '';
    }
  };

  function fallbackDisassemble(source, addr) {
    var read = makeReader(source);
    addr = addr & 0xFFFF;
    var opcode = read(addr);
    var op = OPCODES[opcode];
    if (!op) {
      return {
        addr: addr,
        opcode: opcode,
        mnemonic: '???',
        mode: 'imp',
        size: 1,
        cycles: 2,
        operand: 0,
        operandText: '$' + hex(opcode, 2),
        bytes: [opcode],
        target: null,
        text: hex16(addr) + '  ' + hex(opcode, 2) +
          '        ??? $' + hex(opcode, 2) + '  ; 非法 opcode'
      };
    }
    var bytes = [opcode];
    var operand = 0;
    if (op.size >= 2) {
      bytes.push(read((addr + 1) & 0xFFFF));
      operand = bytes[1];
    }
    if (op.size >= 3) {
      bytes.push(read((addr + 2) & 0xFFFF));
      operand = bytes[1] | (bytes[2] << 8);
    }
    var operandText = emu.formatOperand(op, operand, addr);
    var target = null;
    if (op.mode === 'rel') {
      target = ((addr + op.size) + toSigned8(operand)) & 0xFFFF;
    } else if (op.mode === 'abs' &&
               (op.mn === 'JMP' || op.mn === 'JSR')) {
      target = operand;
    }
    var byteText = bytes.map(function (b) {
      return hex(b, 2);
    }).join(' ');
    while (byteText.length < 8) byteText += ' ';
    var info = MNEMONIC_INFO[op.mn];
    return {
      addr: addr,
      opcode: opcode,
      mnemonic: op.mn,
      mode: op.mode,
      size: op.size,
      cycles: op.cycles,
      operand: operand,
      operandText: operandText,
      bytes: bytes,
      target: target,
      text: hex16(addr) + '  ' + byteText + '  ' + op.mn +
        (operandText ? ' ' + operandText : '') +
        (info ? '  ; ' + info.desc : '')
    };
  }

  if (typeof emu.disassemble !== 'function') {
    emu.disassemble = fallbackDisassemble;
    emu.disassembleIsFallback = true;
  }
  emu.fallbackDisassemble = fallbackDisassemble;

  /* 反組譯一段範圍：count 條指令，回傳物件陣列 */
  emu.disassembleRange = function (source, addr, count) {
    var read = makeReader(source);
    var out = [];
    var pc = addr & 0xFFFF;
    count = clampInt(count == null ? 16 : count, 1, 4096);
    for (var i = 0; i < count; i++) {
      var item = fallbackDisassemble(read, pc);
      out.push(item);
      pc = (pc + item.size) & 0xFFFF;
    }
    return out;
  };

  /* ============================================================
   * 獨立 bus（測試／教學用）：64KB RAM + 向量欄位
   * ============================================================ */
  emu.createBus = function (opts) {
    opts = opts || {};
    var mem = opts.mem || new Uint8Array(0x10000);
    if (mem.length < 0x10000) {
      throw new Error('createBus 的 mem 至少需要 65536 bytes');
    }
    var bus = {
      mem: mem,
      nmiVector: opts.nmiVector || 0,
      irqVector: opts.irqVector || 0,
      resetVector: opts.resetVector || 0,
      read: function (addr) {
        return mem[addr & 0xFFFF] & 0xFF;
      },
      write: function (addr, value) {
        mem[addr & 0xFFFF] = value & 0xFF;
      },
      load: function (addr, bytes) {
        for (var i = 0; i < bytes.length; i++) {
          mem[(addr + i) & 0xFFFF] = bytes[i] & 0xFF;
        }
        return bus;
      },
      fill: function (addr, length, value) {
        for (var i = 0; i < length; i++) {
          mem[(addr + i) & 0xFFFF] = value & 0xFF;
        }
        return bus;
      }
    };
    if (opts.program) {
      bus.load(opts.programAddr || 0x8000, opts.program);
    }
    return bus;
  };

  /* IO 暫存器說明表（除錯 UI 與文件共用） */
  emu.IO_REGISTER_INFO = [
    { addr: IO.PPUCTRL, name: 'PPUCTRL', access: 'W',
      desc: 'bit7 NMI 致能、bit6 精靈、bit5 背景、bit4 精靈 8x16、bit3 掃描線中斷、bit2 背景 pattern 偏移' },
    { addr: IO.PPUMASK, name: 'PPUMASK', access: 'W',
      desc: 'bit0 灰階、bit1-3 強調 R/G/B、bit4-5 左側 8px 顯示' },
    { addr: IO.PPUSTATUS, name: 'PPUSTATUS', access: 'R',
      desc: 'bit7 vblank、bit6 sprite0 hit、bit5 精靈溢位；讀取清除 vblank' },
    { addr: IO.SCROLLX, name: 'SCROLLX', access: 'W',
      desc: '背景水平捲動像素（0-255 環繞）' },
    { addr: IO.SCROLLY, name: 'SCROLLY', access: 'W',
      desc: '背景垂直捲動像素（0-255 環繞）' },
    { addr: IO.JOYPAD1, name: 'JOYPAD1', access: 'R',
      desc: '手把 1 按鍵位元（見 emu.JOY）' },
    { addr: IO.JOYPAD2, name: 'JOYPAD2', access: 'R',
      desc: '手把 2 按鍵位元（見 emu.JOY）' },
    { addr: IO.BANK, name: 'BANK', access: 'W',
      desc: 'ROM bank 編號（對 bank 數取餘）' },
    { addr: IO.FRAMELO, name: 'FRAMELO', access: 'R',
      desc: '幀計數器低位元組' },
    { addr: IO.FRAMEHI, name: 'FRAMEHI', access: 'R',
      desc: '幀計數器高位元組' },
    { addr: IO.RNG, name: 'RNG', access: 'R',
      desc: '讀取回傳偽隨機位元組並推進狀態' },
    { addr: IO.SCANLINE, name: 'SCANLINE', access: 'RW',
      desc: '讀取目前掃描線（0-261）；寫入設定掃描線中斷觸發行' },
    { addr: IO.IRQCTRL, name: 'IRQCTRL', access: 'W',
      desc: 'bit0 計時器 IRQ 致能、bit1 掃描線 IRQ 致能' },
    { addr: IO.TIMERLO, name: 'TIMERLO', access: 'W',
      desc: '計時器倒數週期低位元組' },
    { addr: IO.TIMERHI, name: 'TIMERHI', access: 'W',
      desc: '計時器倒數週期高位元組（寫入即啟動倒數）' },
    { addr: IO.IRQACK, name: 'IRQACK', access: 'W',
      desc: '寫任意值清除待處理 IRQ' },
    { addr: IO.SOUND_START, name: 'SOUND', access: 'W',
      desc: '$F010-$F02F 音效暫存器（見 emu-sound.js）' }
  ];

  emu.ioRegisterName = function (addr) {
    addr &= 0xFFFF;
    for (var i = 0; i < emu.IO_REGISTER_INFO.length; i++) {
      var reg = emu.IO_REGISTER_INFO[i];
      if (reg.name === 'SOUND') {
        if (addr >= IO.SOUND_START && addr <= IO.SOUND_END) {
          return 'SOUND+' + hex8(addr - IO.SOUND_START).slice(1);
        }
      } else if (reg.addr === addr) {
        return reg.name;
      }
    }
    return null;
  };

  /* 位址所屬區域名稱（除錯器記憶體檢視用） */
  emu.memoryRegionName = function (addr) {
    addr &= 0xFFFF;
    if (addr <= MEM.RAM_END) {
      if (addr <= 0x00FF) return '零頁 RAM';
      if (addr <= 0x01FF) return '堆疊 RAM';
      return 'RAM';
    }
    if (addr >= MEM.ROM_START && addr <= MEM.ROM_END) return '卡帶 ROM';
    if (addr >= MEM.PATTERN_START && addr <= MEM.PATTERN_END) {
      return 'Pattern table';
    }
    if (addr >= MEM.TILEMAP_START && addr <= MEM.TILEMAP_END) {
      return '圖磚地圖';
    }
    if (addr >= MEM.PALMAP_START && addr <= MEM.PALMAP_END) {
      return '色盤地圖';
    }
    if (addr >= MEM.ATTRMAP_START && addr <= MEM.ATTRMAP_END) {
      return '屬性地圖';
    }
    if (addr >= MEM.OAM_START && addr <= MEM.OAM_END) return 'OAM 精靈表';
    if (addr >= MEM.PALRAM_START && addr <= MEM.PALRAM_END) {
      return '色盤 RAM';
    }
    if (addr >= IO.SOUND_START && addr <= IO.SOUND_END) return '音效暫存器';
    if (addr >= MEM.IO_START && addr <= MEM.IO_END) return 'IO 暫存器';
    return '保留區';
  };

  /* ============================================================
   * 主機本體（console）
   * ------------------------------------------------------------
   * 一塊 64KB backing store（this.mem）+ ROM banks 陣列。
   * ROM 視窗（$8000-$BFFF）在 mem 中保持與目前 bank 同步，
   * 因此 PPU／除錯器直接讀 mem 也能看到正確內容；
   * CPU 讀取 ROM 時仍以 banks 為準，避免外部改寫 mem 污染 ROM。
   * ============================================================ */
  function normalizeBank(bank) {
    var bytes;
    if (typeof bank === 'string') {
      if (!emu.base64ToBytes) {
        throw new Error('bank 為 base64 字串但 emu-core 未載入');
      }
      bytes = emu.base64ToBytes(bank);
    } else if (isArrayLike(bank)) {
      bytes = bank;
    } else {
      throw new Error('ROM bank 必須是 Uint8Array、陣列或 base64 字串');
    }
    var out = new Uint8Array(MEM.ROM_BANK_SIZE);
    copyInto(bytes, out, 0);
    return out;
  }

  function normalizePattern(pattern) {
    if (!pattern) return null;
    var bytes = pattern;
    if (typeof pattern === 'string') {
      if (!emu.base64ToBytes) {
        throw new Error('pattern 為 base64 字串但 emu-core 未載入');
      }
      bytes = emu.base64ToBytes(pattern);
    }
    if (!isArrayLike(bytes)) {
      throw new Error('pattern 必須是 Uint8Array、陣列或 base64 字串');
    }
    var out = new Uint8Array(0x1000);
    copyInto(bytes, out, 0);
    return out;
  }

  /* 接受：null（空卡帶）、.kcart JSON 字串、
   * emu.unpackCart 的結果、或手組的 {banks, entry, nmi, irq,
   * pattern, palette, title...} 物件。 */
  emu.normalizeCart = function (input) {
    if (!input) {
      return {
        title: '無卡帶',
        author: 'WhiskyBoss',
        desc: '',
        version: 1,
        entry: MEM.ROM_START,
        nmi: 0,
        irq: 0,
        banks: [new Uint8Array(MEM.ROM_BANK_SIZE)],
        pattern: null,
        palette: null
      };
    }
    var obj = input;
    if (typeof input === 'string') {
      if (!emu.unpackCart) {
        throw new Error('卡帶為字串但 emu-core 未載入（缺 unpackCart）');
      }
      obj = emu.unpackCart(input);
    }
    if (!obj.banks || !obj.banks.length) {
      throw new Error('卡帶至少需要一個 ROM bank');
    }
    return {
      title: obj.title || '未命名卡帶',
      author: obj.author || 'WhiskyBoss',
      desc: obj.desc || '',
      version: obj.version || 1,
      entry: obj.entry != null ? (obj.entry & 0xFFFF) : MEM.ROM_START,
      nmi: obj.nmi ? (obj.nmi & 0xFFFF) : 0,
      irq: obj.irq ? (obj.irq & 0xFFFF) : 0,
      banks: Array.prototype.map.call(obj.banks, normalizeBank),
      pattern: normalizePattern(obj.pattern),
      palette: obj.palette ?
        Array.prototype.slice.call(obj.palette, 0, 32) : null,
      checksum: obj.checksum,
      checksumOk: obj.checksumOk
    };
  };

  function Console(opts) {
    opts = opts || {};
    this.mem = new Uint8Array(0x10000);
    this.framebuffer = emu.makeFramebuffer ?
      emu.makeFramebuffer() : new Uint32Array(SCREEN_W * SCREEN_H);
    this.seed = (opts.seed >>> 0) || DEFAULT_SEED;
    this.rng = emu.createRng ? emu.createRng(this.seed) : null;
    this.rngFallbackState = this.seed;
    this.cart = emu.normalizeCart(opts.cart || null);
    this.banks = this.cart.banks;
    this.bank = 0;
    this.frame = 0;
    this.scanline = 0;
    this.frameCyclePos = 0;     // 本幀已消耗週期（0..CYCLES_PER_FRAME）
    this.totalCycles = 0;
    this.joypads = [0, 0];
    this.io = {
      ppuctrl: 0, ppumask: 0,
      scrollx: 0, scrolly: 0,
      irqctrl: 0
    };
    this.vblank = false;
    this.sprite0Hit = false;
    this.spriteOverflow = false;
    this.nmiPending = false;
    this.irqPending = false;
    this.irqSource = '';        // 'timer' | 'scanline' | 'apu'
    this.timer = 0;
    this.timerReload = 0;
    this.scanlineIrqLine = clampInt(
      opts.scanlineIrqLine == null ? 128 : opts.scanlineIrqLine, 0, 261);
    this.soundRegs = new Uint8Array(0x20);
    this.breakpoints = new Set();
    this.watchpoints = new Map();
    this.watchHit = null;
    this.onBreakpoint = null;
    this.onWatchpoint = null;
    this._bpSkipPc = -1;
    this.cheats = [];
    this.snapshots = [];
    this.snapshotLimit = 0;     // 0 = 不自動倒帶快照
    this.recording = null;
    this.movie = null;
    this.movieIndex = 0;
    this.ppu = null;
    this.ppuError = null;
    this.apu = null;
    this.apuError = null;
    this.lastFrameResult = null;

    var self = this;
    this.bus = {
      read: function (addr) { return self.read(addr); },
      write: function (addr, value) { self.write(addr, value); },
      nmiVector: function () { return self.cart.nmi || 0; },
      irqVector: function () { return self.cart.irq || 0; },
      rngByte: function () { return self.nextRandomByte(); }
    };
    this.cpu = new CPU(this.bus);
    this.attachPpu();
    this.attachApu();
    this.reset();
  }

  /* ---------- PPU / APU 掛接（守衛式，容忍不同簽名） ---------- */
  Console.prototype.attachPpu = function () {
    this.ppu = null;
    this.ppuError = null;
    if (!emu.PPU) return null;
    try {
      if (typeof emu.PPU.create === 'function') {
        this.ppu = emu.PPU.create(this.mem, this.io) ||
          emu.PPU.create();
      } else if (typeof emu.PPU === 'function') {
        this.ppu = new emu.PPU(this.mem, this.io);
      }
      if (this.ppu) {
        try { this.ppu.mem = this.mem; } catch (e) { /* 唯讀屬性忽略 */ }
        try { this.ppu.framebuffer = this.framebuffer; } catch (e) { }
        try { this.ppu.io = this.io; } catch (e) { }
      }
    } catch (err) {
      this.ppu = null;
      this.ppuError = err;
    }
    return this.ppu;
  };

  Console.prototype.attachApu = function () {
    this.apu = null;
    this.apuError = null;
    if (!emu.APU) return null;
    try {
      if (typeof emu.APU.create === 'function') {
        this.apu = emu.APU.create() || null;
      } else if (typeof emu.APU === 'function') {
        this.apu = new emu.APU();
      }
    } catch (err) {
      this.apu = null;
      this.apuError = err;
    }
    return this.apu;
  };

  Console.prototype.apuWrite = function (addr, value) {
    this.soundRegs[addr - IO.SOUND_START] = value & 0xFF;
    if (!this.apu) return;
    try {
      if (typeof this.apu.writeReg === 'function') {
        this.apu.writeReg(addr, value);
      } else if (typeof this.apu.write === 'function') {
        this.apu.write(addr, value);
      } else if (typeof this.apu.poke === 'function') {
        this.apu.poke(addr, value);
      } else if (typeof this.apu.registerWrite === 'function') {
        this.apu.registerWrite(addr, value);
      }
    } catch (err) {
      this.apuError = err;
      this.apu = null;
    }
  };

  Console.prototype.apuStep = function (cycles) {
    if (!this.apu) return;
    try {
      if (typeof this.apu.step === 'function') {
        this.apu.step(cycles);
      } else if (typeof this.apu.tick === 'function') {
        this.apu.tick(cycles);
      } else if (typeof this.apu.advance === 'function') {
        this.apu.advance(cycles);
      }
      if (this.apu.irqPending) {
        this.apu.irqPending = false;
        this.raiseIrq('apu');
      }
    } catch (err) {
      this.apuError = err;
      this.apu = null;
    }
  };

  /* ---------- 隨機 ---------- */
  Console.prototype.nextRandomByte = function () {
    if (this.rng) return this.rng.byte();
    var s = this.rngFallbackState >>> 0;
    s ^= (s << 13) >>> 0; s >>>= 0;
    s ^= s >> 17;
    s ^= (s << 5) >>> 0; s >>>= 0;
    this.rngFallbackState = s || DEFAULT_SEED;
    return s & 0xFF;
  };
  Console.prototype.rngState = function () {
    return this.rng ? this.rng.getState() : this.rngFallbackState;
  };
  Console.prototype.setRngState = function (state) {
    if (this.rng) {
      this.rng.setState(state);
    } else {
      this.rngFallbackState = (state >>> 0) || DEFAULT_SEED;
    }
  };

  /* ---------- ROM bank ---------- */
  Console.prototype.syncRomWindow = function () {
    this.mem.set(this.banks[this.bank], MEM.ROM_START);
  };
  Console.prototype.setBank = function (bank) {
    var count = this.banks.length;
    this.bank = ((bank % count) + count) % count;
    this.syncRomWindow();
    return this.bank;
  };

  /* ============================================================
   * 記憶體讀取
   * sideEffects=false 時為除錯器 peek：不清除 vblank、
   * 不推進 RNG、不觸發觀察點。
   * ============================================================ */
  Console.prototype._read = function (addr, sideEffects) {
    addr &= 0xFFFF;
    var value;
    if (addr <= MEM.RAM_END) {
      value = this.mem[addr];
    } else if (addr >= MEM.ROM_START && addr <= MEM.ROM_END) {
      value = this.banks[this.bank][addr - MEM.ROM_START];
    } else if (addr >= MEM.PATTERN_START && addr <= MEM.ATTRMAP_END) {
      value = this.mem[addr];
    } else if (addr >= 0xDC00 && addr <= 0xDFFF) {
      value = 0;
    } else if (addr >= MEM.OAM_START && addr <= MEM.PALRAM_END) {
      value = this.mem[addr];
    } else if (addr >= 0xE120 && addr <= 0xEFFF) {
      value = 0;
    } else if (addr >= MEM.IO_START && addr <= MEM.IO_END) {
      value = this.readIo(addr, sideEffects);
    } else {
      value = 0xFF;
    }
    if (sideEffects && this.watchpoints.size) {
      this.checkWatchpoint(addr, 'read', value, value);
    }
    return value & 0xFF;
  };
  Console.prototype.read = function (addr) {
    return this._read(addr, true);
  };
  Console.prototype.peek = function (addr) {
    return this._read(addr, false);
  };
  Console.prototype.peek16 = function (addr) {
    return this.peek(addr) | (this.peek((addr + 1) & 0xFFFF) << 8);
  };

  Console.prototype.readIo = function (addr, sideEffects) {
    switch (addr) {
      case IO.PPUCTRL:
        return this.io.ppuctrl;
      case IO.PPUMASK:
        return this.io.ppumask;
      case IO.PPUSTATUS: {
        var status = 0;
        if (this.vblank) status |= STATUS_BITS.VBLANK;
        if (this.sprite0Hit) status |= STATUS_BITS.SPRITE0;
        if (this.spriteOverflow) status |= STATUS_BITS.OVERFLOW;
        if (sideEffects) {
          this.vblank = false;
          this.nmiPending = false;
        }
        return status;
      }
      case IO.SCROLLX:
        return this.io.scrollx;
      case IO.SCROLLY:
        return this.io.scrolly;
      case IO.JOYPAD1:
        return this.joypads[0];
      case IO.JOYPAD2:
        return this.joypads[1];
      case IO.BANK:
        return this.bank;
      case IO.FRAMELO:
        return this.frame & 0xFF;
      case IO.FRAMEHI:
        return (this.frame >> 8) & 0xFF;
      case IO.RNG:
        return sideEffects ?
          this.nextRandomByte() : (this.rngState() & 0xFF);
      case IO.SCANLINE:
        return this.scanline & 0xFF;
      case IO.IRQCTRL:
        return this.io.irqctrl;
      case IO.TIMERLO:
        return this.timer & 0xFF;
      case IO.TIMERHI:
        return (this.timer >> 8) & 0xFF;
      case IO.IRQACK:
        return this.irqPending ? 1 : 0;
      default:
        if (addr >= IO.SOUND_START && addr <= IO.SOUND_END) {
          if (this.apu && typeof this.apu.readReg === 'function') {
            try {
              return this.apu.readReg(addr) & 0xFF;
            } catch (err) {
              this.apuError = err;
              this.apu = null;
            }
          }
          return this.soundRegs[addr - IO.SOUND_START];
        }
        return 0;
    }
  };

  /* ============================================================
   * 記憶體寫入
   * ============================================================ */
  Console.prototype._write = function (addr, value, sideEffects) {
    addr &= 0xFFFF;
    value &= 0xFF;
    var oldValue = (sideEffects && this.watchpoints.size) ?
      this.peek(addr) : value;
    if (addr <= MEM.RAM_END) {
      this.mem[addr] = value;
    } else if (addr >= MEM.ROM_START && addr <= MEM.ROM_END) {
      /* ROM 唯讀：寫入忽略（bank 切換請寫 BANK 暫存器） */
      return;
    } else if (addr >= MEM.PATTERN_START && addr <= MEM.ATTRMAP_END) {
      this.mem[addr] = value;
    } else if (addr >= 0xDC00 && addr <= 0xDFFF) {
      return;
    } else if (addr >= MEM.OAM_START && addr <= MEM.OAM_END) {
      this.mem[addr] = value;
    } else if (addr >= MEM.PALRAM_START && addr <= MEM.PALRAM_END) {
      this.mem[addr] = value & 0x3F;
    } else if (addr >= 0xE120 && addr <= 0xEFFF) {
      return;
    } else if (addr >= MEM.IO_START && addr <= MEM.IO_END) {
      this.writeIo(addr, value);
    } else {
      return;
    }
    if (sideEffects && this.watchpoints.size) {
      this.checkWatchpoint(addr, 'write', oldValue, value);
    }
  };
  Console.prototype.write = function (addr, value) {
    this._write(addr, value, true);
  };
  /* 除錯器 poke：不觸發觀察點，但 IO 副作用照常發生 */
  Console.prototype.poke = function (addr, value) {
    this._write(addr, value, false);
  };
  Console.prototype.poke16 = function (addr, value) {
    this.poke(addr, value & 0xFF);
    this.poke((addr + 1) & 0xFFFF, (value >> 8) & 0xFF);
  };

  Console.prototype.writeIo = function (addr, value) {
    value &= 0xFF;
    switch (addr) {
      case IO.PPUCTRL: {
        var wasNmiEnabled = (this.io.ppuctrl & PPUCTRL_BITS.NMI) !== 0;
        this.io.ppuctrl = value;
        var nowNmiEnabled = (value & PPUCTRL_BITS.NMI) !== 0;
        /* vblank 期間開啟 NMI 會立即觸發（經典主機行為） */
        if (!wasNmiEnabled && nowNmiEnabled && this.vblank) {
          this.nmiPending = true;
        }
        break;
      }
      case IO.PPUMASK:
        this.io.ppumask = value;
        break;
      case IO.PPUSTATUS:
        /* 唯讀，忽略 */
        break;
      case IO.SCROLLX:
        this.io.scrollx = value;
        break;
      case IO.SCROLLY:
        this.io.scrolly = value;
        break;
      case IO.JOYPAD1:
      case IO.JOYPAD2:
        /* 手把為唯讀；寫入忽略（保留給未來 strobe 協定） */
        break;
      case IO.BANK:
        this.setBank(value);
        break;
      case IO.FRAMELO:
      case IO.FRAMEHI:
      case IO.RNG:
        /* 唯讀，忽略 */
        break;
      case IO.SCANLINE:
        /* 擴充：寫入 SCANLINE 設定掃描線中斷觸發行 */
        this.scanlineIrqLine = clampInt(value, 0, 261);
        break;
      case IO.IRQCTRL:
        this.io.irqctrl = value;
        break;
      case IO.TIMERLO:
        this.timerReload = (this.timerReload & 0xFF00) | value;
        this.timer = (this.timer & 0xFF00) | value;
        break;
      case IO.TIMERHI:
        this.timerReload = (this.timerReload & 0x00FF) | (value << 8);
        this.timer = this.timerReload;
        break;
      case IO.IRQACK:
        this.irqPending = false;
        this.irqSource = '';
        break;
      default:
        if (addr >= IO.SOUND_START && addr <= IO.SOUND_END) {
          this.apuWrite(addr, value);
        }
        break;
    }
  };

  /* ---------- 卡帶與重置 ---------- */
  Console.prototype.loadCart = function (cart) {
    this.cart = emu.normalizeCart(cart);
    this.banks = this.cart.banks;
    this.reset();
    return this.cart;
  };

  Console.prototype.reset = function () {
    this.mem.fill(0);
    if (this.cart.pattern) {
      copyInto(this.cart.pattern, this.mem, MEM.PATTERN_START);
    }
    var palette = this.cart.palette || emu.DEFAULT_PALRAM || [];
    for (var i = 0; i < 32; i++) {
      this.mem[MEM.PALRAM_START + i] = (palette[i] || 0) & 0x3F;
    }
    this.bank = 0;
    this.syncRomWindow();
    this.frame = 0;
    this.scanline = 0;
    this.frameCyclePos = 0;
    this.totalCycles = 0;
    this.joypads = [0, 0];
    this.io.ppuctrl = PPUCTRL_BITS.BG | PPUCTRL_BITS.SPRITES;
    this.io.ppumask = 0x30;   /* 預設顯示左側 8px 背景與精靈 */
    this.io.scrollx = 0;
    this.io.scrolly = 0;
    this.io.irqctrl = 0;
    this.vblank = false;
    this.sprite0Hit = false;
    this.spriteOverflow = false;
    this.nmiPending = false;
    this.irqPending = false;
    this.irqSource = '';
    this.timer = 0;
    this.timerReload = 0;
    this.soundRegs.fill(0);
    this.watchHit = null;
    this._bpSkipPc = -1;
    this.snapshots = [];
    this.setRngState(this.seed);
    if (this.apu && typeof this.apu.reset === 'function') {
      try {
        this.apu.reset();
      } catch (err) {
        this.apuError = err;
        this.apu = null;
      }
    }
    this.cpu.seedRng(this.seed);
    this.cpu.reset(this.cart.entry);
    this.render();
    return this;
  };
  Console.prototype.powerCycle = function () {
    return this.reset();
  };

  /* 手把編號 1/2（0 寬容視為手把 1） */
  Console.prototype.setJoypad = function (n, bits) {
    var index = n === 2 ? 1 : 0;
    this.joypads[index] = bits & 0xFF;
    return this.joypads[index];
  };
  Console.prototype.getJoypad = function (n) {
    return this.joypads[n === 2 ? 1 : 0];
  };
  Console.prototype.joypadNames = function (n) {
    var bits = this.getJoypad(n);
    var names = emu.JOY_NAMES ||
      ['A', 'B', 'Select', 'Start', '上', '下', '左', '右'];
    var out = [];
    for (var i = 0; i < 8; i++) {
      if (bits & (1 << i)) out.push(names[i]);
    }
    return out;
  };

  /* ---------- 中斷與時序 ---------- */
  Console.prototype.raiseIrq = function (source) {
    this.irqPending = true;
    this.irqSource = source || 'irq';
  };

  Console.prototype.enterVblank = function () {
    this.vblank = true;
    if (this.io.ppuctrl & PPUCTRL_BITS.NMI) {
      this.nmiPending = true;
    }
  };

  Console.prototype.maybeScanlineIrq = function () {
    if ((this.io.ppuctrl & PPUCTRL_BITS.SCANLINE_IRQ) ||
        (this.io.irqctrl & 0x02)) {
      this.raiseIrq('scanline');
    }
  };

  Console.prototype.onFrameEnd = function () {
    this.sprite0Hit = false;
    this.spriteOverflow = false;
    this.render();
    if (this.snapshotLimit > 0) {
      this.pushSnapshot();
    }
  };

  /* 推進主機時序：掃描線、vblank、掃描線中斷、計時器、APU。
   * 以事件門檻分段推進，確保跨越 vblank／中斷行／幀尾時
   * 事件在正確週期觸發，即使單條指令跨越多個門檻。 */
  Console.prototype.advanceCycles = function (cycles) {
    if (cycles <= 0) return;
    this.totalCycles += cycles;
    this.apuStep(cycles);
    if (this.timer > 0) {
      this.timer -= cycles;
      if (this.timer <= 0) {
        this.timer = 0;
        if (this.io.irqctrl & 0x01) {
          this.raiseIrq('timer');
        }
      }
    }
    var vblankAt = VBLANK_SCANLINE * CYCLES_PER_SCANLINE;
    var irqAtFast = this.scanlineIrqLine * CYCLES_PER_SCANLINE;
    var newPos = this.frameCyclePos + cycles;
    if (newPos < CYCLES_PER_FRAME &&
        (this.frameCyclePos >= vblankAt || newPos < vblankAt) &&
        (irqAtFast === 0 || this.frameCyclePos >= irqAtFast ||
         newPos < irqAtFast)) {
      /* 快速路徑：未跨越任何事件門檻 */
      this.frameCyclePos = newPos;
      this.scanline = Math.min(
        TOTAL_SCANLINES - 1,
        Math.floor(newPos / CYCLES_PER_SCANLINE));
      return;
    }
    var remaining = cycles;
    while (remaining > 0) {
      var pos = this.frameCyclePos;
      var irqAt = this.scanlineIrqLine * CYCLES_PER_SCANLINE;
      var next = CYCLES_PER_FRAME;
      if (irqAt > pos && irqAt < next) next = irqAt;
      if (vblankAt > pos && vblankAt < next) next = vblankAt;
      var step = Math.min(remaining, next - pos);
      if (step <= 0) step = remaining;
      this.frameCyclePos += step;
      remaining -= step;
      this.scanline = Math.min(
        TOTAL_SCANLINES - 1,
        Math.floor(this.frameCyclePos / CYCLES_PER_SCANLINE));
      if (this.frameCyclePos === vblankAt) {
        this.enterVblank();
      }
      if (this.frameCyclePos === irqAt && irqAt !== 0) {
        this.maybeScanlineIrq();
      }
      if (this.frameCyclePos >= CYCLES_PER_FRAME) {
        this.frameCyclePos -= CYCLES_PER_FRAME;
        this.frame += 1;
        this.scanline = 0;
        this.vblank = false;
        if (this.scanlineIrqLine === 0) {
          this.maybeScanlineIrq();
        }
        this.onFrameEnd();
      }
    }
  };

  /* 在指令邊界交付待處理中斷；回傳消耗週期（0 或 7） */
  Console.prototype.deliverInterrupts = function () {
    if (this.cpu.halted) return 0;
    if (this.nmiPending) {
      this.nmiPending = false;
      if (this.cart.nmi && this.cpu.interrupt('nmi')) {
        this.advanceCycles(7);
        return 7;
      }
      if (!this.cart.nmi && this.cpu.waiting) {
        this.cpu.wake();
      }
    }
    if (this.irqPending) {
      if (!this.cart.irq) {
        this.irqPending = false;
        this.irqSource = '';
        if (this.cpu.waiting) this.cpu.wake();
        return 0;
      }
      if (this.cpu.interrupt('irq')) {
        this.irqPending = false;
        this.irqSource = '';
        this.advanceCycles(7);
        return 7;
      }
      /* 被 I 旗標遮罩：保持 pending，CLI 後自動交付；
       * WAI 已在 cpu.interrupt 內被喚醒。 */
    }
    return 0;
  };

  /* ---------- 除錯器：中斷點與觀察點 ---------- */
  Console.prototype.addBreakpoint = function (addr) {
    this.breakpoints.add(addr & 0xFFFF);
    return this.breakpoints.size;
  };
  Console.prototype.removeBreakpoint = function (addr) {
    return this.breakpoints.delete(addr & 0xFFFF);
  };
  Console.prototype.clearBreakpoints = function () {
    this.breakpoints.clear();
  };
  Console.prototype.toggleBreakpoint = function (addr) {
    addr &= 0xFFFF;
    if (this.breakpoints.has(addr)) {
      this.breakpoints.delete(addr);
      return false;
    }
    this.breakpoints.add(addr);
    return true;
  };
  Console.prototype.addWatchpoint = function (addr, opts) {
    opts = opts || {};
    this.watchpoints.set(addr & 0xFFFF, {
      read: opts.read !== false,
      write: opts.write !== false
    });
    return this.watchpoints.size;
  };
  Console.prototype.removeWatchpoint = function (addr) {
    return this.watchpoints.delete(addr & 0xFFFF);
  };
  Console.prototype.clearWatchpoints = function () {
    this.watchpoints.clear();
  };
  Console.prototype.checkWatchpoint = function (addr, kind, oldValue, newValue) {
    if (!this.watchpoints.size || this.watchHit) return;
    var watch = this.watchpoints.get(addr & 0xFFFF);
    if (!watch || !watch[kind]) return;
    this.watchHit = {
      addr: addr & 0xFFFF,
      kind: kind,
      oldValue: oldValue & 0xFF,
      newValue: newValue & 0xFF,
      pc: this.cpu.pc,
      frame: this.frame,
      scanline: this.scanline
    };
    if (typeof this.onWatchpoint === 'function') {
      this.onWatchpoint(this.watchHit, this);
    }
  };

  /* 共用執行迴圈：stepFrame / runCycles / stepScanline 都走這裡 */
  Console.prototype.runLoop = function (targetCycles, opts) {
    opts = opts || {};
    var executed = 0;
    var result = {
      cycles: 0,
      frame: this.frame,
      halted: false,
      hitBreakpoint: null,
      hitWatchpoint: null
    };
    while (executed < targetCycles && !this.cpu.halted) {
      var pc = this.cpu.pc;
      if (pc === this._bpSkipPc) {
        this._bpSkipPc = -1;
      } else if (this.breakpoints.size && this.breakpoints.has(pc)) {
        this._bpSkipPc = pc;
        result.hitBreakpoint = pc;
        result.cycles = executed;
        result.frame = this.frame;
        if (typeof this.onBreakpoint === 'function') {
          this.onBreakpoint(pc, this);
        }
        return result;
      }
      if (this.nmiPending || this.irqPending) {
        var irqCycles = this.deliverInterrupts();
        if (irqCycles > 0) {
          executed += irqCycles;
          continue;
        }
      }
      if (this.cpu.waiting) {
        /* WAI 快轉：以掃描線為單位推進，及時交付 vblank NMI */
        var chunk = Math.min(
          targetCycles - executed, CYCLES_PER_SCANLINE);
        this.cpu.cycles += chunk;
        this.advanceCycles(chunk);
        executed += chunk;
        continue;
      }
      var used = this.cpu.step();
      if (used === 0) break;
      this.advanceCycles(used);
      executed += used;
      if (this.watchHit) {
        result.hitWatchpoint = this.watchHit;
        this.watchHit = null;
        if (opts.stopOnWatchpoint !== false) {
          result.cycles = executed;
          result.frame = this.frame;
          result.halted = this.cpu.halted;
          return result;
        }
      }
    }
    result.cycles = executed;
    result.frame = this.frame;
    result.halted = this.cpu.halted;
    return result;
  };

  /* 執行單條指令（除錯器單步；不檢查中斷點） */
  Console.prototype.stepInstruction = function () {
    var pcBefore = this.cpu.pc;
    var irqCycles = this.deliverInterrupts();
    var used = 0;
    if (!this.cpu.halted) {
      used = this.cpu.step();
      if (used > 0) this.advanceCycles(used);
    }
    var hit = this.watchHit;
    this.watchHit = null;
    return {
      pc: pcBefore,
      nextPc: this.cpu.pc,
      cycles: used + irqCycles,
      interruptCycles: irqCycles,
      halted: this.cpu.halted,
      hitWatchpoint: hit,
      text: this.cpu.disasmAt(pcBefore)
    };
  };

  /* 執行到下一個掃描線邊界 */
  Console.prototype.stepScanline = function () {
    var intoLine = this.frameCyclePos % CYCLES_PER_SCANLINE;
    var target = intoLine === 0 ?
      CYCLES_PER_SCANLINE : CYCLES_PER_SCANLINE - intoLine;
    return this.runLoop(target);
  };

  Console.prototype.runCycles = function (n) {
    return this.runLoop(Math.max(0, Math.floor(n) || 0));
  };

  /* 執行完整一幀（補齊目前幀的剩餘週期）。
   * joy1/joy2 省略時：若正在播放輸入錄影則用錄影值，
   * 否則沿用目前手把狀態。 */
  Console.prototype.stepFrame = function (joy1, joy2) {
    if (joy1 == null && this.movie &&
        this.movieIndex < this.movie.frames.length) {
      var recorded = this.movie.frames[this.movieIndex++];
      joy1 = recorded[0];
      joy2 = recorded[1];
      if (this.movieIndex >= this.movie.frames.length) {
        this.movie = null;
        this.movieIndex = 0;
      }
    }
    if (joy1 != null) this.setJoypad(1, joy1);
    if (joy2 != null) this.setJoypad(2, joy2);
    if (this.recording) {
      this.recording.frames.push([this.joypads[0], this.joypads[1]]);
    }
    this.applyCheats();
    var target = CYCLES_PER_FRAME - this.frameCyclePos;
    var result = this.runLoop(target);
    result.frame = this.frame;
    this.lastFrameResult = result;
    return result;
  };

  Console.prototype.runFrames = function (n, joyFn) {
    var summary = {
      framesRun: 0,
      cycles: 0,
      halted: false,
      hitBreakpoint: null,
      hitWatchpoint: null
    };
    for (var i = 0; i < n; i++) {
      var joy = typeof joyFn === 'function' ? joyFn(i, this) : null;
      var result = joy ?
        this.stepFrame(joy[0], joy[1]) : this.stepFrame();
      summary.framesRun++;
      summary.cycles += result.cycles;
      summary.halted = result.halted;
      if (result.hitBreakpoint != null) {
        summary.hitBreakpoint = result.hitBreakpoint;
        break;
      }
      if (result.hitWatchpoint) {
        summary.hitWatchpoint = result.hitWatchpoint;
        break;
      }
      if (result.halted) break;
    }
    return summary;
  };

  /* ---------- 繪圖 ---------- */
  Console.prototype.render = function () {
    this.io.frame = this.frame;
    this.io.scanline = this.scanline;
    this.io.vblank = this.vblank;
    /* PPU 契約由 mem 讀取 ctrl/mask/scroll：把 IO 狀態同步進 mem，
     * 否則遊戲寫入的 PPUCTRL 不會反映到畫面。 */
    this.mem[IO.PPUCTRL] = this.io.ppuctrl;
    this.mem[IO.PPUMASK] = this.io.ppumask;
    this.mem[IO.SCROLLX] = this.io.scrollx;
    this.mem[IO.SCROLLY] = this.io.scrolly;
    if (this.ppu) {
      try {
        var ppu = this.ppu;
        if (typeof ppu.renderFrame === 'function') {
          /* KC-8 PPU 契約：renderFrame(mem, framebuffer) */
          ppu.renderFrame(this.mem, this.framebuffer);
        } else if (typeof ppu.render === 'function') {
          ppu.render(this.mem, this.framebuffer);
        } else if (typeof ppu.draw === 'function') {
          ppu.draw(this.mem, this.framebuffer);
        } else if (typeof ppu.renderTo === 'function') {
          ppu.renderTo(this.mem, this.framebuffer);
        } else {
          throw new Error('PPU 實例缺少 render 方法');
        }
        if (typeof ppu.sprite0Hit === 'boolean') {
          this.sprite0Hit = ppu.sprite0Hit;
        }
        if (typeof ppu.spriteOverflow === 'boolean') {
          this.spriteOverflow = ppu.spriteOverflow;
        } else if (typeof ppu.overflow === 'boolean') {
          this.spriteOverflow = ppu.overflow;
        }
        return this.framebuffer;
      } catch (err) {
        /* PPU 介面不符或出錯：停用並退回內建繪圖器，
         * 錯誤保留在 ppuError 供 UI 顯示，不讓主機崩潰。 */
        this.ppuError = err;
        this.ppu = null;
      }
    }
    this.renderFallback();
    return this.framebuffer;
  };

  /* 內建後備繪圖器：背景圖磚（含捲動／翻轉／色盤）+ 精靈
   * （含 8x16、翻轉、優先權、sprite0 hit、溢位偵測）。
   * emu-ppu.js 載入後由其接手（含掃描線特效）。 */
  Console.prototype.renderFallback = function () {
    var mem = this.mem;
    var fb = this.framebuffer;
    var ctrl = this.io.ppuctrl;
    var mask = this.io.ppumask;
    var bgEnabled = (ctrl & PPUCTRL_BITS.BG) !== 0;
    var sprEnabled = (ctrl & PPUCTRL_BITS.SPRITES) !== 0;
    var backdrop = this.colorOf(mem[MEM.PALRAM_START]);
    var bgValues = new Uint8Array(SCREEN_W * SCREEN_H);
    var bgBehind = new Uint8Array(SCREEN_W * SCREEN_H);
    var x, y;

    for (y = 0; y < SCREEN_H; y++) {
      for (x = 0; x < SCREEN_W; x++) {
        fb[y * SCREEN_W + x] = backdrop;
      }
    }

    if (bgEnabled) {
      var tileOffset = (ctrl & PPUCTRL_BITS.BG_BANK) ? 128 : 0;
      var showLeftBg = (mask & 0x10) !== 0;
      for (y = 0; y < SCREEN_H; y++) {
        var worldY = (y + this.io.scrolly) & 0xFF;
        var tileY = worldY >> 3;
        var fineY = worldY & 7;
        for (x = 0; x < SCREEN_W; x++) {
          if (!showLeftBg && x < 8) continue;
          var worldX = (x + this.io.scrollx) & 0xFF;
          var tileX = worldX >> 3;
          var fineX = worldX & 7;
          var mapIndex = tileY * 32 + tileX;
          var tile = (mem[MEM.TILEMAP_START + mapIndex] +
            tileOffset) & 0xFF;
          var attr = mem[MEM.ATTRMAP_START + mapIndex];
          var srcX = (attr & 0x01) ? 7 - fineX : fineX;
          var srcY = (attr & 0x02) ? 7 - fineY : fineY;
          var patternAddr = MEM.PATTERN_START + tile * 16;
          var plane0 = mem[patternAddr + srcY];
          var plane1 = mem[patternAddr + srcY + 8];
          var bit = 7 - srcX;
          var value = (((plane1 >> bit) & 1) << 1) |
            ((plane0 >> bit) & 1);
          var pixelIndex = y * SCREEN_W + x;
          bgValues[pixelIndex] = value;
          bgBehind[pixelIndex] = (attr & 0x04) ? 1 : 0;
          if (value !== 0) {
            var palette = mem[MEM.PALMAP_START + mapIndex] & 3;
            fb[pixelIndex] = this.colorOf(
              mem[MEM.PALRAM_START + palette * 4 + value]);
          }
        }
      }
    }

    if (sprEnabled) {
      this.renderSpritesFallback(fb, bgValues, bgBehind);
    }
    return fb;
  };

  Console.prototype.colorOf = function (masterIndex) {
    if (emu.masterColor) {
      return emu.masterColor(masterIndex & 0x3F, this.io.ppumask);
    }
    var rgb = (emu.MASTER_PALETTE || [])[masterIndex & 0x3F] || 0;
    return (0xFF000000 | rgb) >>> 0;
  };

  Console.prototype.renderSpritesFallback = function (fb, bgValues, bgBehind) {
    var mem = this.mem;
    var mask = this.io.ppumask;
    var tall = (this.io.ppuctrl & PPUCTRL_BITS.SPRITE_8X16) !== 0;
    var showLeftSpr = (mask & 0x20) !== 0;
    var height = tall ? 16 : 8;

    /* 精靈溢位：任一掃描線超過 8 個精靈 */
    var lineCounts = new Uint8Array(SCREEN_H);
    var i, row;
    for (i = 0; i < 64; i++) {
      var sy = mem[MEM.OAM_START + i * 4];
      if (sy >= SCREEN_H) continue;
      for (row = 0; row < height && sy + row < SCREEN_H; row++) {
        lineCounts[sy + row]++;
        if (lineCounts[sy + row] > 8) this.spriteOverflow = true;
      }
    }

    /* 由後往前畫，編號小的精靈在最上層 */
    for (i = 63; i >= 0; i--) {
      var base = MEM.OAM_START + i * 4;
      var sprY = mem[base];
      var sprX = mem[base + 1];
      var tile = mem[base + 2];
      var attr = mem[base + 3];
      if (sprY >= SCREEN_H) continue;
      var palette = attr & 0x03;
      var behind = (attr & 0x20) !== 0;
      var flipX = (attr & 0x40) !== 0;
      var flipY = (attr & 0x80) !== 0;
      for (row = 0; row < height; row++) {
        var screenY = sprY + row;
        if (screenY >= SCREEN_H) break;
        var srcRow = flipY ? (height - 1 - row) : row;
        var tileIndex = tall ?
          ((tile & 0xFE) + (srcRow >= 8 ? 1 : 0)) : tile;
        var patternAddr = MEM.PATTERN_START +
          (tileIndex & 0xFF) * 16 + (srcRow & 7);
        var plane0 = mem[patternAddr];
        var plane1 = mem[patternAddr + 8];
        for (var col = 0; col < 8; col++) {
          var screenX = sprX + col;
          if (screenX >= SCREEN_W) break;
          if (!showLeftSpr && screenX < 8) continue;
          var srcCol = flipX ? 7 - col : col;
          var bit = 7 - srcCol;
          var value = (((plane1 >> bit) & 1) << 1) |
            ((plane0 >> bit) & 1);
          if (value === 0) continue;
          var pixelIndex = screenY * SCREEN_W + screenX;
          var bgValue = bgValues[pixelIndex];
          if (i === 0 && bgValue !== 0 &&
              (this.io.ppuctrl & PPUCTRL_BITS.BG)) {
            this.sprite0Hit = true;
          }
          if (behind && bgValue !== 0 && !bgBehind[pixelIndex]) {
            continue;
          }
          fb[pixelIndex] = this.colorOf(
            mem[MEM.PALRAM_START + 16 + palette * 4 + value]);
        }
      }
    }
  };

  /* ---------- 存檔狀態 ---------- */
  Console.prototype.saveState = function () {
    var apuState = null;
    if (this.apu && typeof this.apu.getState === 'function') {
      try {
        apuState = this.apu.getState();
      } catch (err) {
        this.apuError = err;
      }
    }
    return {
      version: 1,
      cartTitle: this.cart.title,
      cartChecksum: this.cart.checksum,
      cpu: this.cpu.getState(),
      ram: sliceBytes(this.mem, 0x0000, 0x8000),
      pattern: sliceBytes(this.mem, MEM.PATTERN_START, 0x1000),
      tilemap: sliceBytes(this.mem, MEM.TILEMAP_START, 0x400),
      palmap: sliceBytes(this.mem, MEM.PALMAP_START, 0x400),
      attrmap: sliceBytes(this.mem, MEM.ATTRMAP_START, 0x400),
      oam: sliceBytes(this.mem, MEM.OAM_START, 0x100),
      palram: sliceBytes(this.mem, MEM.PALRAM_START, 0x20),
      bank: this.bank,
      frame: this.frame,
      scanline: this.scanline,
      frameCyclePos: this.frameCyclePos,
      totalCycles: this.totalCycles,
      io: {
        ppuctrl: this.io.ppuctrl,
        ppumask: this.io.ppumask,
        scrollx: this.io.scrollx,
        scrolly: this.io.scrolly,
        irqctrl: this.io.irqctrl
      },
      joypads: [this.joypads[0], this.joypads[1]],
      vblank: this.vblank,
      sprite0Hit: this.sprite0Hit,
      spriteOverflow: this.spriteOverflow,
      nmiPending: this.nmiPending,
      irqPending: this.irqPending,
      irqSource: this.irqSource,
      timer: this.timer,
      timerReload: this.timerReload,
      scanlineIrqLine: this.scanlineIrqLine,
      soundRegs: sliceBytes(this.soundRegs, 0, 0x20),
      rngState: this.rngState(),
      apu: apuState
    };
  };

  Console.prototype.loadState = function (state) {
    if (!state || typeof state !== 'object') {
      throw new Error('loadState 需要存檔狀態物件');
    }
    function restore(src, dst, offset) {
      if (src && isArrayLike(src)) copyInto(src, dst, offset);
    }
    restore(state.ram, this.mem, 0x0000);
    restore(state.pattern, this.mem, MEM.PATTERN_START);
    restore(state.tilemap, this.mem, MEM.TILEMAP_START);
    restore(state.palmap, this.mem, MEM.PALMAP_START);
    restore(state.attrmap, this.mem, MEM.ATTRMAP_START);
    restore(state.oam, this.mem, MEM.OAM_START);
    restore(state.palram, this.mem, MEM.PALRAM_START);
    this.setBank(state.bank || 0);
    this.frame = state.frame || 0;
    this.scanline = state.scanline || 0;
    this.frameCyclePos = state.frameCyclePos || 0;
    this.totalCycles = state.totalCycles || 0;
    if (state.io) {
      this.io.ppuctrl = state.io.ppuctrl & 0xFF;
      this.io.ppumask = state.io.ppumask & 0xFF;
      this.io.scrollx = state.io.scrollx & 0xFF;
      this.io.scrolly = state.io.scrolly & 0xFF;
      this.io.irqctrl = state.io.irqctrl & 0xFF;
    }
    if (state.joypads) {
      this.joypads = [state.joypads[0] & 0xFF, state.joypads[1] & 0xFF];
    }
    this.vblank = !!state.vblank;
    this.sprite0Hit = !!state.sprite0Hit;
    this.spriteOverflow = !!state.spriteOverflow;
    this.nmiPending = !!state.nmiPending;
    this.irqPending = !!state.irqPending;
    this.irqSource = state.irqSource || '';
    this.timer = state.timer || 0;
    this.timerReload = state.timerReload || 0;
    if (state.scanlineIrqLine != null) {
      this.scanlineIrqLine = clampInt(state.scanlineIrqLine, 0, 261);
    }
    restore(state.soundRegs, this.soundRegs, 0);
    if (state.rngState != null) this.setRngState(state.rngState);
    if (state.cpu) this.cpu.setState(state.cpu);
    this.watchHit = null;
    this._bpSkipPc = -1;
    if (this.apu && state.apu &&
        typeof this.apu.setState === 'function') {
      try {
        this.apu.setState(state.apu);
      } catch (err) {
        this.apuError = err;
      }
    }
    this.render();
    return this;
  };

  Console.prototype.saveStateJSON = function () {
    var state = this.saveState();
    if (emu.serializeState) return emu.serializeState(state);
    return JSON.stringify(state, function (key, value) {
      if (value instanceof Uint8Array) {
        return { __u8: Array.prototype.slice.call(value) };
      }
      return value;
    });
  };
  Console.prototype.loadStateJSON = function (text) {
    var state;
    if (emu.deserializeState) {
      state = emu.deserializeState(text);
    } else {
      state = JSON.parse(text, function (key, value) {
        if (value && Array.isArray(value.__u8)) {
          return new Uint8Array(value.__u8);
        }
        return value;
      });
    }
    return this.loadState(state);
  };

  /* ---------- 倒帶快照 ---------- */
  Console.prototype.enableRewind = function (limit) {
    this.snapshotLimit = clampInt(limit == null ? 300 : limit, 0, 3600);
    return this.snapshotLimit;
  };
  Console.prototype.pushSnapshot = function () {
    this.snapshots.push(this.saveState());
    var limit = this.snapshotLimit > 0 ? this.snapshotLimit : 600;
    while (this.snapshots.length > limit) {
      this.snapshots.shift();
    }
    return this.snapshots.length;
  };
  Console.prototype.rewind = function (steps) {
    steps = clampInt(steps == null ? 1 : steps, 1, 3600);
    if (!this.snapshots.length) return false;
    var index = Math.max(0, this.snapshots.length - steps);
    var state = this.snapshots[index];
    this.snapshots.length = index;
    this.loadState(state);
    return true;
  };
  Console.prototype.clearSnapshots = function () {
    this.snapshots = [];
  };

  /* ---------- 輸入錄影（TAS 式） ---------- */
  Console.prototype.startRecording = function () {
    this.recording = {
      version: 1,
      cartTitle: this.cart.title,
      seed: this.seed,
      frames: []
    };
    return this.recording;
  };
  Console.prototype.stopRecording = function () {
    var movie = this.recording;
    this.recording = null;
    return movie;
  };
  Console.prototype.playMovie = function (movie) {
    if (!movie || !Array.isArray(movie.frames)) {
      throw new Error('playMovie 需要 {frames: [[joy1, joy2], ...]}');
    }
    this.movie = movie;
    this.movieIndex = 0;
    return movie.frames.length;
  };
  Console.prototype.stopMovie = function () {
    this.movie = null;
    this.movieIndex = 0;
  };
  Console.prototype.movieProgress = function () {
    if (!this.movie) return null;
    return {
      index: this.movieIndex,
      total: this.movie.frames.length
    };
  };

  /* ---------- 作弊碼與記憶體搜尋 ---------- */
  Console.prototype.addCheat = function (addr, value, label) {
    var cheat = {
      addr: addr & 0xFFFF,
      value: value & 0xFF,
      label: label || '',
      enabled: true
    };
    this.cheats.push(cheat);
    return cheat;
  };
  Console.prototype.removeCheat = function (index) {
    if (index < 0 || index >= this.cheats.length) return false;
    this.cheats.splice(index, 1);
    return true;
  };
  Console.prototype.clearCheats = function () {
    this.cheats = [];
  };
  Console.prototype.applyCheats = function () {
    for (var i = 0; i < this.cheats.length; i++) {
      var cheat = this.cheats[i];
      if (cheat.enabled) this.poke(cheat.addr, cheat.value);
    }
  };

  /* 經典作弊搜尋：先快照 RAM，再依條件逐步篩選候選位址 */
  Console.prototype.beginCheatSearch = function () {
    this._cheatSearch = {
      previous: sliceBytes(this.mem, 0, 0x8000),
      candidates: null
    };
    return this._cheatSearch;
  };
  Console.prototype.filterCheatSearch = function (predicate) {
    if (!this._cheatSearch) {
      throw new Error('請先呼叫 beginCheatSearch()');
    }
    var search = this._cheatSearch;
    var next = [];
    var pool = search.candidates;
    var i, addr;
    if (pool === null) {
      for (addr = 0; addr < 0x8000; addr++) {
        if (predicate(this.mem[addr], search.previous[addr], addr)) {
          next.push(addr);
        }
      }
    } else {
      for (i = 0; i < pool.length; i++) {
        addr = pool[i];
        if (predicate(this.mem[addr], search.previous[addr], addr)) {
          next.push(addr);
        }
      }
    }
    search.candidates = next;
    search.previous = sliceBytes(this.mem, 0, 0x8000);
    return next.slice();
  };
  Console.prototype.searchMemory = function (value, start, end) {
    start = start == null ? 0 : (start & 0xFFFF);
    end = end == null ? 0x7FFF : (end & 0xFFFF);
    var out = [];
    for (var addr = start; addr <= end; addr++) {
      if (this.peek(addr) === (value & 0xFF)) out.push(addr);
    }
    return out;
  };
  Console.prototype.searchBytes = function (bytes, start, end) {
    start = start == null ? 0 : (start & 0xFFFF);
    end = end == null ? 0xFFFF : (end & 0xFFFF);
    var out = [];
    if (!bytes || !bytes.length) return out;
    for (var addr = start; addr + bytes.length - 1 <= end; addr++) {
      var match = true;
      for (var i = 0; i < bytes.length; i++) {
        if (this.peek(addr + i) !== (bytes[i] & 0xFF)) {
          match = false;
          break;
        }
      }
      if (match) out.push(addr);
    }
    return out;
  };

  /* ---------- 記憶體工具與檢視 ---------- */
  Console.prototype.fill = function (addr, length, value) {
    for (var i = 0; i < length; i++) {
      this.poke((addr + i) & 0xFFFF, value);
    }
    return length;
  };
  Console.prototype.copy = function (src, dst, length) {
    var buffer = new Uint8Array(length);
    for (var i = 0; i < length; i++) {
      buffer[i] = this.peek((src + i) & 0xFFFF);
    }
    for (var j = 0; j < length; j++) {
      this.poke((dst + j) & 0xFFFF, buffer[j]);
    }
    return length;
  };
  Console.prototype.readBytes = function (addr, length) {
    var out = new Uint8Array(length);
    for (var i = 0; i < length; i++) {
      out[i] = this.peek((addr + i) & 0xFFFF);
    }
    return out;
  };
  Console.prototype.writeBytes = function (addr, bytes) {
    for (var i = 0; i < bytes.length; i++) {
      this.poke((addr + i) & 0xFFFF, bytes[i]);
    }
    return bytes.length;
  };
  Console.prototype.readString = function (addr, maxLength) {
    maxLength = maxLength == null ? 256 : maxLength;
    var out = '';
    for (var i = 0; i < maxLength; i++) {
      var ch = this.peek((addr + i) & 0xFFFF);
      if (ch === 0) break;
      out += String.fromCharCode(ch);
    }
    return out;
  };
  Console.prototype.writeString = function (addr, text, terminate) {
    for (var i = 0; i < text.length; i++) {
      this.poke((addr + i) & 0xFFFF, text.charCodeAt(i));
    }
    if (terminate !== false) {
      this.poke((addr + text.length) & 0xFFFF, 0);
    }
    return text.length;
  };

  /* 十六進位傾印：位址、16 bytes、ASCII 對照 */
  Console.prototype.dumpHex = function (addr, length) {
    addr = addr & 0xFFFF;
    length = clampInt(length == null ? 256 : length, 1, 65536);
    var lines = [];
    for (var offset = 0; offset < length; offset += 16) {
      var rowAddr = (addr + offset) & 0xFFFF;
      var hexPart = '';
      var asciiPart = '';
      for (var i = 0; i < 16; i++) {
        if (offset + i < length) {
          var value = this.peek((rowAddr + i) & 0xFFFF);
          hexPart += hex(value, 2) + ' ';
          asciiPart += (value >= 32 && value < 127) ?
            String.fromCharCode(value) : '.';
        } else {
          hexPart += '   ';
          asciiPart += ' ';
        }
      }
      lines.push(hex16(rowAddr) + '  ' + hexPart + ' |' +
        asciiPart + '|  ' + emu.memoryRegionName(rowAddr));
    }
    return lines.join('\n');
  };

  Console.prototype.disassembleRange = function (addr, count) {
    var self = this;
    return emu.disassembleRange(function (a) {
      return self.peek(a);
    }, addr == null ? this.cpu.pc : addr, count);
  };

  Console.prototype.info = function () {
    return {
      name: emu.CONSOLE_NAME || 'WhiskyBoss 主機 KC-8',
      cartTitle: this.cart.title,
      cartAuthor: this.cart.author,
      bank: this.bank,
      bankCount: this.banks.length,
      frame: this.frame,
      scanline: this.scanline,
      vblank: this.vblank,
      totalCycles: this.totalCycles,
      cpu: this.cpu.describe(),
      halted: this.cpu.halted,
      waiting: this.cpu.waiting,
      joypads: [this.joypads[0], this.joypads[1]],
      hasPpu: !!this.ppu,
      hasApu: !!this.apu,
      breakpointCount: this.breakpoints.size,
      watchpointCount: this.watchpoints.size,
      snapshotCount: this.snapshots.length
    };
  };

  emu.Console = Console;
  emu.createConsole = function (opts) {
    return new Console(opts);
  };

  /* ============================================================
   * 內建自我檢測（供 UI 診斷頁與開發測試呼叫）
   * 回傳 { passed, failed, failures: [名稱...], total }
   * ============================================================ */
  emu.cpuSelfTest = function () {
    var passed = 0;
    var failures = [];
    function check(name, condition) {
      if (condition) {
        passed++;
      } else {
        failures.push(name);
      }
    }
    function op(mn, mode) {
      var opcode = emu.findOpcode(mn, mode);
      if (opcode < 0) throw new Error('找不到 opcode：' + mn + ' ' + mode);
      var bytes = [opcode];
      for (var i = 2; i < arguments.length; i++) {
        bytes.push(arguments[i] & 0xFF);
      }
      return bytes;
    }
    function cat() {
      var out = [];
      for (var i = 0; i < arguments.length; i++) {
        out = out.concat(arguments[i]);
      }
      return out;
    }
    var HLT = [0xFF];
    function runProgram(bytes, opts) {
      opts = opts || {};
      var bus = emu.createBus(opts.bus || {});
      bus.load(0x8000, bytes);
      if (opts.setup) opts.setup(bus);
      var cpu = new CPU(bus);
      cpu.reset(opts.entry == null ? 0x8000 : opts.entry);
      var guard = opts.maxSteps || 10000;
      while (!cpu.halted && guard-- > 0) cpu.step();
      return { cpu: cpu, bus: bus };
    }
    function makeCart(program, extra) {
      var bank = new Uint8Array(MEM.ROM_BANK_SIZE);
      bank.set(program, 0);
      var cart = {
        title: '自我檢測卡帶',
        entry: 0x8000,
        banks: [bank]
      };
      if (extra) {
        Object.keys(extra).forEach(function (key) {
          cart[key] = extra[key];
        });
      }
      return cart;
    }

    /* ---- 指令表 ---- */
    var validation = emu.validateOpcodeTable();
    check('指令表驗證通過', validation.ok);
    check('助記碼至少 58 個', validation.mnemonicCount >= 58);
    check('BRK 編碼為 $00', OPCODES[0].mn === 'BRK');
    check('HLT 編碼為 $FF', OPCODES[0xFF].mn === 'HLT');
    check('WAI 編碼為 $FE', OPCODES[0xFE].mn === 'WAI');
    check('LDA imm 尺寸為 2',
      OPCODES[emu.findOpcode('LDA', 'imm')].size === 2);
    check('JMP abs 尺寸為 3',
      OPCODES[emu.findOpcode('JMP', 'abs')].size === 3);
    check('分支尺寸為 2',
      OPCODES[emu.findOpcode('BNE', 'rel')].size === 2);

    /* ---- ADC / SBC 旗標 ---- */
    var r = runProgram(cat(
      op('CLC', 'imp'), op('LDA', 'imm', 0x50),
      op('ADC', 'imm', 0x50), HLT));
    check('ADC 溢位 V=1', r.cpu.getFlag(FLAG.V));
    check('ADC 結果 $A0', r.cpu.a === 0xA0);
    check('ADC 無進位', !r.cpu.getFlag(FLAG.C));
    r = runProgram(cat(
      op('CLC', 'imp'), op('LDA', 'imm', 0xFF),
      op('ADC', 'imm', 0x01), HLT));
    check('ADC 進位 C=1', r.cpu.getFlag(FLAG.C));
    check('ADC 結果零 Z=1', r.cpu.a === 0 && r.cpu.getFlag(FLAG.Z));
    r = runProgram(cat(
      op('SEC', 'imp'), op('LDA', 'imm', 0x50),
      op('SBC', 'imm', 0xB0), HLT));
    check('SBC 溢位 V=1', r.cpu.getFlag(FLAG.V));
    check('SBC 借位 C=0', !r.cpu.getFlag(FLAG.C));
    r = runProgram(cat(
      op('SED', 'imp'), op('CLC', 'imp'),
      op('LDA', 'imm', 0x09), op('ADC', 'imm', 0x01),
      op('CLD', 'imp'), HLT));
    check('BCD ADC 09+01=10', r.cpu.a === 0x10);
    r = runProgram(cat(
      op('SED', 'imp'), op('SEC', 'imp'),
      op('LDA', 'imm', 0x10), op('SBC', 'imm', 0x01),
      op('CLD', 'imp'), HLT));
    check('BCD SBC 10-01=09', r.cpu.a === 0x09);

    /* ---- 邏輯與 BIT ---- */
    r = runProgram(cat(
      op('LDA', 'imm', 0x3C), op('AND', 'imm', 0x0F),
      op('ORA', 'imm', 0x80), op('EOR', 'imm', 0xFF), HLT));
    check('AND/ORA/EOR 結果', r.cpu.a === 0x73);
    r = runProgram(cat(
      op('LDA', 'imm', 0xFF), op('BIT', 'zp', 0x10), HLT),
      { setup: function (bus) { bus.mem[0x10] = 0xC0; } });
    check('BIT 複製 N/V', r.cpu.getFlag(FLAG.N) && r.cpu.getFlag(FLAG.V));
    check('BIT Z=0', !r.cpu.getFlag(FLAG.Z));

    /* ---- 移位與旋轉 ---- */
    r = runProgram(cat(
      op('LDA', 'imm', 0x81), op('ASL', 'acc'),
      op('ROL', 'acc'), HLT));
    check('ASL+ROL 經進位', r.cpu.a === 0x05);
    r = runProgram(cat(
      op('SEC', 'imp'), op('LDA', 'imm', 0x02),
      op('ROR', 'acc'), HLT));
    check('ROR 經進位', r.cpu.a === 0x81 && !r.cpu.getFlag(FLAG.C));
    r = runProgram(cat(
      op('LDA', 'imm', 0x03), op('LSR', 'acc'), HLT));
    check('LSR 進位', r.cpu.a === 0x01 && r.cpu.getFlag(FLAG.C));

    /* ---- 堆疊 ---- */
    r = runProgram(cat(
      op('LDA', 'imm', 0x42), op('PHA', 'imp'),
      op('LDA', 'imm', 0x00), op('PLA', 'imp'), HLT));
    check('PHA/PLA', r.cpu.a === 0x42);
    r = runProgram(cat(
      op('SEC', 'imp'), op('PHP', 'imp'), op('CLC', 'imp'),
      op('PLP', 'imp'), HLT));
    check('PHP/PLP 還原 C', r.cpu.getFlag(FLAG.C));

    /* ---- 分支與子程式 ---- */
    r = runProgram(cat(
      op('LDX', 'imm', 0x03),
      op('DEX', 'imp'),
      op('BNE', 'rel', 0xFD),
      HLT));
    check('DEX/BNE 迴圈', r.cpu.x === 0 && r.cpu.halted);
    var subProgram = cat(
      op('JSR', 'abs', 0x00, 0x90),
      op('STA', 'zp', 0x20),
      HLT);
    r = runProgram(subProgram, {
      setup: function (bus) {
        bus.load(0x9000, cat(op('LDA', 'imm', 0x77), op('RTS', 'imp')));
      }
    });
    check('JSR/RTS', r.bus.mem[0x20] === 0x77);
    r = runProgram(cat(
      op('BSR', 'rel', 0x03),
      op('STA', 'zp', 0x21),
      HLT,
      op('LDA', 'imm', 0x55),
      op('RTS', 'imp')));
    check('BSR/RTS', r.bus.mem[0x21] === 0x55);

    /* ---- 定址模式 ---- */
    r = runProgram(cat(
      op('LDX', 'imm', 0x04), op('LDA', 'indx', 0x10), HLT),
      { setup: function (bus) {
          bus.mem[0x14] = 0x00; bus.mem[0x15] = 0x90;
          bus.mem[0x9000] = 0x66;
        } });
    check('(zp,X) 間接', r.cpu.a === 0x66);
    r = runProgram(cat(
      op('LDY', 'imm', 0x05), op('LDA', 'indy', 0x10), HLT),
      { setup: function (bus) {
          bus.mem[0x10] = 0x00; bus.mem[0x11] = 0x90;
          bus.mem[0x9005] = 0x33;
        } });
    check('(zp),Y 間接', r.cpu.a === 0x33);
    r = runProgram(cat(
      op('LDX', 'imm', 0x20), op('LDA', 'zpx', 0xF0), HLT),
      { setup: function (bus) { bus.mem[0x10] = 0x99; } });
    check('零頁索引環繞', r.cpu.a === 0x99);
    r = runProgram(cat(op('JMP', 'ind', 0x00, 0x90)),
      { setup: function (bus) {
          bus.mem[0x9000] = 0x00; bus.mem[0x9001] = 0x91;
          bus.load(0x9100, cat(op('LDA', 'imm', 0x2A), HLT));
        } });
    check('JMP 間接', r.cpu.a === 0x2A);

    /* ---- 乘除法 ---- */
    r = runProgram(cat(
      op('LDA', 'imm', 0x10), op('MUL', 'imm', 0x10), HLT));
    check('MUL 16x16=256', r.cpu.a === 0 && r.cpu.x === 1);
    check('MUL 進位', r.cpu.getFlag(FLAG.C));
    r = runProgram(cat(
      op('LDA', 'imm', 100), op('DIV', 'imm', 7), HLT));
    check('DIV 100/7', r.cpu.a === 14 && r.cpu.x === 2);
    r = runProgram(cat(
      op('LDA', 'imm', 100), op('MOD', 'imm', 7), HLT));
    check('MOD 100%7', r.cpu.a === 2);
    r = runProgram(cat(
      op('LDA', 'imm', 5), op('DIV', 'imm', 0), HLT));
    check('DIV 除以零', r.cpu.a === 0xFF && r.cpu.getFlag(FLAG.C));
    r = runProgram(cat(op('RND', 'imm', 6), HLT));
    check('RND 模數範圍', r.cpu.a < 6);

    /* ---- 比較與傳送 ---- */
    r = runProgram(cat(
      op('LDA', 'imm', 0x10), op('CMP', 'imm', 0x20), HLT));
    check('CMP 小於 C=0 N=1',
      !r.cpu.getFlag(FLAG.C) && r.cpu.getFlag(FLAG.N));
    r = runProgram(cat(
      op('LDX', 'imm', 0x11), op('LDY', 'imm', 0x22),
      op('SWP', 'imp'), HLT));
    check('SWP 交換 X/Y', r.cpu.x === 0x22 && r.cpu.y === 0x11);
    r = runProgram(cat(
      op('LDA', 'imm', 0xAA), op('XCH', 'zp', 0x30), HLT),
      { setup: function (bus) { bus.mem[0x30] = 0xBB; } });
    check('XCH 交換', r.cpu.a === 0xBB && r.bus.mem[0x30] === 0xAA);

    /* ---- 中斷 ---- */
    var irqBus = emu.createBus({ irqVector: 0x9000 });
    irqBus.load(0x8000, cat(op('CLI', 'imp'), op('BRA', 'rel', 0xFE)));
    irqBus.load(0x9000, cat(
      op('INC', 'zp', 0x40), op('RTI', 'imp')));
    var irqCpu = new CPU(irqBus);
    irqCpu.reset(0x8000);
    irqCpu.step();
    check('IRQ 進入', irqCpu.interrupt('irq') === true);
    irqCpu.step(); irqCpu.step();
    check('IRQ handler 執行', irqBus.mem[0x40] === 1);
    irqCpu.setFlag(FLAG.I, true);
    check('IRQ 被遮罩', irqCpu.interrupt('irq') === false);
    check('NMI 不可遮罩', (function () {
      var bus2 = emu.createBus({ nmiVector: 0x9000 });
      bus2.load(0x8000, HLT);
      var cpu2 = new CPU(bus2);
      cpu2.reset(0x8000);
      cpu2.setFlag(FLAG.I, true);
      return cpu2.interrupt('nmi') === true && cpu2.pc === 0x9000;
    })());
    r = runProgram(cat(op('BRK', 'imp'), op('NOP', 'imp'), HLT), {
      bus: { irqVector: 0x9000 },
      setup: function (bus) {
        bus.load(0x9000, cat(op('INC', 'zp', 0x41), op('RTI', 'imp')));
      }
    });
    check('BRK/RTI', r.bus.mem[0x41] === 1 && r.cpu.halted);

    /* ---- 主機：記憶體映射與 bank ---- */
    var bank0 = new Uint8Array(MEM.ROM_BANK_SIZE);
    var bank1 = new Uint8Array(MEM.ROM_BANK_SIZE);
    bank0[0] = 0x11;
    bank1[0] = 0x22;
    var con = emu.createConsole({
      cart: { title: 'bank 測試', entry: 0x8000, banks: [bank0, bank1] }
    });
    check('ROM bank 0', con.peek(0x8000) === 0x11);
    con.write(IO.BANK, 1);
    check('ROM bank 切換', con.peek(0x8000) === 0x22 &&
      con.mem[0x8000] === 0x22);
    con.write(0x8000, 0x99);
    check('ROM 唯讀', con.peek(0x8000) === 0x22);
    check('保留區讀 0', con.peek(0xDC00) === 0);
    check('高位保留區讀 $FF', con.peek(0xF100) === 0xFF);
    con.setJoypad(1, emu.JOY ? emu.JOY.A : 0x01);
    check('JOYPAD1 讀取', (con.read(IO.JOYPAD1) & 0x01) !== 0);
    var rngBefore = con.rngState();
    con.read(IO.RNG);
    check('RNG 推進狀態', con.rngState() !== rngBefore);

    /* ---- 主機：vblank NMI ---- */
    var nmiProgram = cat(
      op('LDA', 'imm', 0xE0), op('STA', 'abs', 0x00, 0xF0),
      op('BRA', 'rel', 0xFE));
    var nmiCart = makeCart(nmiProgram, { nmi: 0x8100 });
    nmiCart.banks[0].set(cat(
      op('INC', 'zp', 0x10), op('RTI', 'imp')), 0x100);
    con = emu.createConsole({ cart: nmiCart });
    con.stepFrame();
    con.stepFrame();
    con.stepFrame();
    check('vblank NMI 每幀觸發', con.peek(0x10) >= 2);
    check('幀計數器', con.frame === 3);

    /* ---- 主機：計時器 IRQ ---- */
    var timerProgram = cat(
      op('CLI', 'imp'),
      op('LDA', 'imm', 0x01), op('STA', 'abs', 0x0C, 0xF0),
      op('LDA', 'imm', 100), op('STA', 'abs', 0x0D, 0xF0),
      op('LDA', 'imm', 0x00), op('STA', 'abs', 0x0E, 0xF0),
      op('BRA', 'rel', 0xFE));
    var timerCart = makeCart(timerProgram, { irq: 0x8100 });
    timerCart.banks[0].set(cat(
      op('INC', 'zp', 0x11),
      op('STA', 'abs', 0x0F, 0xF0),
      op('RTI', 'imp')), 0x100);
    con = emu.createConsole({ cart: timerCart });
    con.stepFrame();
    check('計時器 IRQ', con.peek(0x11) === 1);

    /* ---- 主機：掃描線 IRQ ---- */
    var scanProgram = cat(
      op('CLI', 'imp'),
      op('LDA', 'imm', 0x02), op('STA', 'abs', 0x0C, 0xF0),
      op('BRA', 'rel', 0xFE));
    var scanCart = makeCart(scanProgram, { irq: 0x8100 });
    scanCart.banks[0].set(cat(
      op('INC', 'zp', 0x12),
      op('STA', 'abs', 0x0F, 0xF0),
      op('RTI', 'imp')), 0x100);
    con = emu.createConsole({
      cart: scanCart, scanlineIrqLine: 10
    });
    con.stepFrame();
    check('掃描線 IRQ', con.peek(0x12) === 1);

    /* ---- 主機：存檔狀態往返 ---- */
    con = emu.createConsole({ cart: makeCart(cat(
      op('INC', 'zp', 0x30), op('BRA', 'rel', 0xFC))) });
    con.stepFrame();
    var savedValue = con.peek(0x30);
    var state = con.saveState();
    con.stepFrame();
    con.loadState(state);
    check('存檔狀態往返', con.peek(0x30) === savedValue);
    var json = con.saveStateJSON();
    con.poke(0x30, 0xEE);
    con.loadStateJSON(json);
    check('存檔 JSON 往返', con.peek(0x30) === savedValue);

    /* ---- 主機：中斷點與觀察點 ---- */
    con = emu.createConsole({ cart: makeCart(cat(
      op('LDA', 'imm', 0x01), op('STA', 'zp', 0x20), HLT)) });
    con.addBreakpoint(0x8002);
    var bpResult = con.stepFrame();
    check('中斷點命中', bpResult.hitBreakpoint === 0x8002 &&
      con.peek(0x20) === 0);
    con.stepFrame();
    check('中斷點續跑', con.peek(0x20) === 1 && con.cpu.halted);
    con = emu.createConsole({ cart: makeCart(cat(
      op('LDA', 'imm', 0x01), op('STA', 'zp', 0x20), HLT)) });
    con.addWatchpoint(0x20, { read: false, write: true });
    var watchResult = con.stepFrame();
    check('觀察點命中', !!watchResult.hitWatchpoint &&
      watchResult.hitWatchpoint.addr === 0x20);

    /* ---- 主機：後備繪圖器 ---- */
    con = emu.createConsole({ cart: makeCart(HLT) });
    for (var ti = 0; ti < 16; ti++) {
      con.poke(MEM.PATTERN_START + 16 + ti, 0xFF);
    }
    con.poke(MEM.TILEMAP_START, 1);
    con.poke(MEM.PALRAM_START + 3, 0x30);
    con.render();
    check('後備繪圖器像素',
      con.framebuffer[0] === con.colorOf(0x30));

    /* ---- 主機：作弊搜尋與輸入錄影 ---- */
    con = emu.createConsole({ cart: makeCart(cat(
      op('BRA', 'rel', 0xFE))) });
    con.poke(0x50, 5);
    con.beginCheatSearch();
    con.poke(0x50, 6);
    var candidates = con.filterCheatSearch(function (cur, prev) {
      return cur > prev;
    });
    check('作弊搜尋篩選', candidates.indexOf(0x50) >= 0);
    con.startRecording();
    con.stepFrame(0x01, 0);
    con.stepFrame(0x02, 0);
    var movie = con.stopRecording();
    check('輸入錄影', movie.frames.length === 2 &&
      movie.frames[1][0] === 0x02);
    con.playMovie(movie);
    con.stepFrame();
    check('錄影播放', con.getJoypad(1) === 0x01);

    return {
      passed: passed,
      failed: failures.length,
      failures: failures,
      total: passed + failures.length
    };
  };

})(typeof globalThis !== 'undefined' ? globalThis : this);
