// WhiskyBoss 主機 KC-8 — 核心常數與共用工具
// 自製 8 位元復古主機：64KB 位址空間、256x240 畫面、2bpp 圖磚、
// 64 精靈、4 聲道音效晶片、可抽換卡帶（.kcart）。
// 本檔是所有 emu-* 模組的共同契約：記憶體映射、IO 暫存器、
// 主色盤、卡帶格式都定義在這裡，其他模組不得自行更改數值。
(function (global) {
  'use strict';
  var KOS = global.KOS = global.KOS || {};
  var emu = KOS.emu = KOS.emu || {};

  /* ============================================================
   * 主機規格總覽（KC-8）
   * ------------------------------------------------------------
   * CPU   : 8 位元，A/X/Y 暫存器、SP、PC、旗標 N V D I Z C，
   *         約 60 個助記碼、多種定址模式（見 emu-cpu.js OPCODES）
   * 記憶體: 64KB，映射見 MEM
   * PPU   : 256x240，8x8 2bpp 圖磚，32x32 圖磚地圖（可捲動），
   *         64 個精靈，8 組 4 色色盤（背景 4 + 精靈 4），
   *         64 色主色盤，掃描線特效（見 emu-ppu.js）
   * APU   : 方波 x2、三角波、噪音（見 emu-sound.js）
   * 卡帶  : 16KB ROM bank 視窗，可多 bank 切換（.kcart JSON）
   * 輸入  : 兩支手把，每支 8 鍵（見 JOY）
   * ============================================================ */

  emu.VERSION = '1.0.0';
  emu.CONSOLE_NAME = 'WhiskyBoss 主機 KC-8';

  /* ---------------- 畫面與圖磚 ---------------- */
  emu.SCREEN_W = 256;
  emu.SCREEN_H = 240;
  emu.TILE_W = 8;
  emu.TILE_H = 8;
  emu.MAP_W = 32;          // 圖磚地圖寬（圖磚數）
  emu.MAP_H = 32;          // 圖磚地圖高（可見 30 列，捲動環繞）
  emu.TILE_COUNT = 256;    // pattern table 圖磚數
  emu.TILE_BYTES = 16;     // 每圖磚 16 bytes（2 個 bitplane）
  emu.SPRITE_COUNT = 64;
  emu.PALETTE_COUNT = 8;   // 背景 4 + 精靈 4
  emu.COLORS_PER_PALETTE = 4;
  emu.FPS = 60;
  emu.CYCLES_PER_FRAME = 29780; // 約 1.79MHz / 60
  emu.CYCLES_PER_SCANLINE = 114;

  /* ---------------- 記憶體映射 ----------------
   * 0x0000-0x7FFF  RAM 32KB（0x0000-0x00FF zero page，
   *                0x0100-0x01FF 硬體堆疊）
   * 0x8000-0xBFFF  卡帶 ROM bank 視窗 16KB（唯讀，BANK 暫存器切換）
   * 0xC000-0xCFFF  Pattern table（256 圖磚 x 16B，可寫）
   * 0xD000-0xD3FF  圖磚地圖 32x32
   * 0xD400-0xD7FF  圖磚色盤地圖 32x32（低 2 bit = 背景色盤編號）
   * 0xD800-0xDBFF  圖磚屬性地圖 32x32（bit0 水平翻轉、bit1 垂直翻轉、
   *                bit2 優先權在精靈之後、bit3 碰撞實心標記）
   * 0xDC00-0xDFFF  保留（讀 0，寫忽略）
   * 0xE000-0xE0FF  OAM 精靈表 64 x 4B：[y, x, tile, attr]
   *                attr bit0-1 色盤、bit5 在背景之後、
   *                bit6 水平翻轉、bit7 垂直翻轉；y>=240 不顯示
   * 0xE100-0xE11F  色盤 RAM 32B：0-15 背景、16-31 精靈，
   *                值 = 主色盤索引（0-63），每組第 0 色為透明/底色
   * 0xE120-0xEFFF  保留
   * 0xF000-0xF0FF  IO 暫存器（見 IO）
   * 0xF100-0xFFFF  保留（讀 0xFF）
   */
  emu.MEM = {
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

  /* ---------------- IO 暫存器 ----------------
   * PPUCTRL  (W) bit7 NMI 致能、bit6 精靈顯示、bit5 背景顯示、
   *              bit4 精靈 8x16 模式（tile 偶數起兩張上下拼）、
   *              bit3 掃描線中斷致能、bit2 背景 pattern bank
   *              （0=圖磚 0-127 區…實際上 pattern 只有一份，
   *               此 bit 讓 tile 編號 +128 偏移，方便換頁）
   * PPUMASK  (W) bit0 灰階、bit1 強調紅、bit2 強調綠、bit3 強調藍、
   *              bit4 顯示左側 8px 背景、bit5 顯示左側 8px 精靈
   * PPUSTATUS(R) bit7 vblank 中、bit6 sprite0 hit、bit5 精靈溢位；
   *              讀取清除 vblank 與待處理 NMI
   * SCROLLX/Y(W) 背景捲動像素（0-255，環繞）
   * JOYPAD1/2(R) 按鍵位元見 JOY
   * BANK     (W) ROM bank 編號（對 bank 數取餘）
   * FRAMELO/HI(R) 幀計數器低/高位元組
   * RNG      (R) 讀取回傳偽隨機位元組並推進狀態
   * SCANLINE (R) 目前掃描線（0-261，240+ 為 vblank）
   * IRQCTRL  (W) bit0 計時器 IRQ 致能、bit1 掃描線 IRQ 致能
   * TIMERLO/HI(W) 計時器倒數週期數，歸零觸發 IRQ（若致能）
   * IRQACK   (W) 寫任意值清除待處理 IRQ
   * SOUND    0xF010-0xF02F 見 emu-sound.js 的暫存器表
   */
  emu.IO = {
    PPUCTRL: 0xF000,
    PPUMASK: 0xF001,
    PPUSTATUS: 0xF002,
    SCROLLX: 0xF003,
    SCROLLY: 0xF004,
    JOYPAD1: 0xF005,
    JOYPAD2: 0xF006,
    BANK: 0xF007,
    FRAMELO: 0xF008,
    FRAMEHI: 0xF009,
    RNG: 0xF00A,
    SCANLINE: 0xF00B,
    IRQCTRL: 0xF00C,
    TIMERLO: 0xF00D,
    TIMERHI: 0xF00E,
    IRQACK: 0xF00F,
    SOUND_START: 0xF010,
    SOUND_END: 0xF02F
  };

  emu.PPUCTRL_BITS = {
    NMI: 0x80, SPRITES: 0x40, BG: 0x20, SPRITE_8X16: 0x10,
    SCANLINE_IRQ: 0x08, BG_BANK: 0x04
  };
  emu.PPUMASK_BITS = {
    GRAYSCALE: 0x01, EMPH_R: 0x02, EMPH_G: 0x04, EMPH_B: 0x08,
    SHOW_LEFT_BG: 0x10, SHOW_LEFT_SPR: 0x20
  };
  emu.STATUS_BITS = { VBLANK: 0x80, SPRITE0: 0x40, OVERFLOW: 0x20 };

  /* 手把按鍵位元 */
  emu.JOY = {
    A: 0x01, B: 0x02, SELECT: 0x04, START: 0x08,
    UP: 0x10, DOWN: 0x20, LEFT: 0x40, RIGHT: 0x80
  };
  emu.JOY_NAMES = ['A', 'B', 'Select', 'Start', '上', '下', '左', '右'];

  /* CPU 旗標位元 */
  emu.FLAG = { C: 0x01, Z: 0x02, I: 0x04, D: 0x08, B: 0x10, U: 0x20, V: 0x40, N: 0x80 };

  /* 精靈屬性位元 */
  emu.SPR_ATTR = { PALETTE: 0x03, BEHIND: 0x20, FLIP_X: 0x40, FLIP_Y: 0x80 };
  /* 圖磚屬性位元 */
  emu.TILE_ATTR = { FLIP_X: 0x01, FLIP_Y: 0x02, BEHIND: 0x04, SOLID: 0x08 };

  /* ---------------- 64 色主色盤 ----------------
   * 0xRRGGBB。索引佈局：每 16 色一列，色相漸進、明度分層，
   * 0x0D 為黑、0x30 為白，仿經典 8 位元主機色盤精神（自製配色）。
   */
  emu.MASTER_PALETTE = [
    0x6B6B6B, 0x001B8F, 0x0000AB, 0x47009F, 0x8F0077, 0xAB0013, 0xA70000, 0x7F0B00,
    0x432F00, 0x004700, 0x005100, 0x003F17, 0x1B3F5F, 0x000000, 0x000000, 0x000000,
    0xBCBCBC, 0x0073EF, 0x233BEF, 0x8300F3, 0xBF00BF, 0xE7005B, 0xDB2B00, 0xCB4F0F,
    0x8B7300, 0x009700, 0x00AB00, 0x00933B, 0x00838B, 0x000000, 0x000000, 0x000000,
    0xFFFFFF, 0x3FBFFF, 0x5F73FF, 0xA78BFD, 0xF77BFF, 0xFF77B7, 0xFF7763, 0xFF9B3B,
    0xF3BF3F, 0x83D313, 0x4FDF4B, 0x58F898, 0x00EBDB, 0x000000, 0x000000, 0x000000,
    0xFFFFFF, 0xABE7FF, 0xC7D7FF, 0xD7CBFF, 0xFFC7FF, 0xFFC7DB, 0xFFBFB3, 0xFFDBAB,
    0xFFE7A3, 0xE3FFA3, 0xABF3BF, 0xB3FFCF, 0x9FFFF3, 0x000000, 0x000000, 0x000000
  ];

  /* 預設色盤 RAM（開機值）：背景 4 組 + 精靈 4 組 */
  emu.DEFAULT_PALRAM = [
    0x0F, 0x00, 0x10, 0x30,   // 背景0 灰階
    0x0F, 0x01, 0x11, 0x21,   // 背景1 藍
    0x0F, 0x06, 0x16, 0x27,   // 背景2 紅橙
    0x0F, 0x09, 0x19, 0x2A,   // 背景3 綠
    0x0F, 0x16, 0x27, 0x30,   // 精靈0
    0x0F, 0x11, 0x21, 0x30,   // 精靈1
    0x0F, 0x19, 0x2A, 0x30,   // 精靈2
    0x0F, 0x14, 0x24, 0x30    // 精靈3
  ];

  /* ---------------- 小工具 ---------------- */
  emu.clamp = function (v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); };
  emu.hex = function (v, width) {
    var s = (v >>> 0).toString(16).toUpperCase();
    while (s.length < (width || 2)) s = '0' + s;
    return s;
  };
  emu.hex8 = function (v) { return '$' + emu.hex(v & 0xFF, 2); };
  emu.hex16 = function (v) { return '$' + emu.hex(v & 0xFFFF, 4); };
  emu.toSigned8 = function (v) { v &= 0xFF; return v >= 128 ? v - 256 : v; };

  /* 可種子化的偽隨機（xorshift32），主機 RNG 與遊戲共用 */
  emu.createRng = function (seed) {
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
  };

  /* ---------------- base64（位元組陣列） ---------------- */
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var B64_REV = {};
  for (var bi = 0; bi < B64.length; bi++) B64_REV[B64[bi]] = bi;

  emu.bytesToBase64 = function (bytes) {
    var out = '';
    var i = 0;
    var n = bytes.length;
    for (; i + 2 < n; i += 3) {
      var v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      out += B64[(v >> 18) & 63] + B64[(v >> 12) & 63] + B64[(v >> 6) & 63] + B64[v & 63];
    }
    var rem = n - i;
    if (rem === 1) {
      var v1 = bytes[i] << 16;
      out += B64[(v1 >> 18) & 63] + B64[(v1 >> 12) & 63] + '==';
    } else if (rem === 2) {
      var v2 = (bytes[i] << 16) | (bytes[i + 1] << 8);
      out += B64[(v2 >> 18) & 63] + B64[(v2 >> 12) & 63] + B64[(v2 >> 6) & 63] + '=';
    }
    return out;
  };

  emu.base64ToBytes = function (str) {
    if (typeof str !== 'string') throw new Error('base64 內容不是字串');
    var clean = str.replace(/[^A-Za-z0-9+/=]/g, '');
    var out = [];
    var i = 0;
    for (; i + 3 < clean.length; i += 4) {
      var a = B64_REV[clean[i]], b = B64_REV[clean[i + 1]];
      var c = clean[i + 2] === '=' ? 0 : B64_REV[clean[i + 2]];
      var d = clean[i + 3] === '=' ? 0 : B64_REV[clean[i + 3]];
      if (a === undefined || b === undefined || c === undefined || d === undefined) {
        throw new Error('base64 內容損毀');
      }
      var v = (a << 18) | (b << 12) | (c << 6) | d;
      out.push((v >> 16) & 0xFF);
      if (clean[i + 2] !== '=') out.push((v >> 8) & 0xFF);
      if (clean[i + 3] !== '=') out.push(v & 0xFF);
    }
    return new Uint8Array(out);
  };

  /* FNV-1a 檢查碼（卡帶完整性） */
  emu.checksum = function (bytes) {
    var h = 0x811C9DC5;
    for (var i = 0; i < bytes.length; i++) {
      h ^= bytes[i];
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  };

  /* ---------------- 卡帶格式 .kcart ----------------
   * JSON 物件：
   * { magic:'KCART1', title, author, desc, version,
   *   entry, nmi, irq,            // 進入點位址（0 表示無中斷處理）
   *   banks:[base64,...],         // 每 bank 16KB ROM
   *   pattern: base64|null,       // 開機載入的 pattern table（4KB）
   *   palette: [32 個主色盤索引]|null,
   *   checksum: number }          // 所有 bank 位元組的 FNV-1a
   */
  emu.CART_MAGIC = 'KCART1';

  emu.packCart = function (cart) {
    if (!cart || !cart.banks || !cart.banks.length) {
      throw new Error('卡帶至少需要一個 ROM bank');
    }
    var banksB64 = [];
    var all = [];
    for (var i = 0; i < cart.banks.length; i++) {
      var bank = cart.banks[i];
      if (!(bank instanceof Uint8Array)) bank = new Uint8Array(bank);
      if (bank.length !== emu.MEM.ROM_BANK_SIZE) {
        var padded = new Uint8Array(emu.MEM.ROM_BANK_SIZE);
        padded.set(bank.subarray(0, emu.MEM.ROM_BANK_SIZE));
        bank = padded;
      }
      banksB64.push(emu.bytesToBase64(bank));
      for (var j = 0; j < bank.length; j++) all.push(bank[j]);
    }
    var out = {
      magic: emu.CART_MAGIC,
      title: cart.title || '未命名卡帶',
      author: cart.author || 'WhiskyBoss',
      desc: cart.desc || '',
      version: cart.version || 1,
      entry: cart.entry != null ? cart.entry : emu.MEM.ROM_START,
      nmi: cart.nmi || 0,
      irq: cart.irq || 0,
      banks: banksB64,
      pattern: cart.pattern ? emu.bytesToBase64(
        cart.pattern instanceof Uint8Array ? cart.pattern : new Uint8Array(cart.pattern)) : null,
      palette: cart.palette ? Array.prototype.slice.call(cart.palette) : null,
      checksum: emu.checksum(new Uint8Array(all))
    };
    return JSON.stringify(out);
  };

  emu.unpackCart = function (text) {
    var obj = typeof text === 'string' ? JSON.parse(text) : text;
    if (!obj || obj.magic !== emu.CART_MAGIC) {
      throw new Error('不是有效的 .kcart 卡帶檔案');
    }
    if (!Array.isArray(obj.banks) || !obj.banks.length) {
      throw new Error('卡帶缺少 ROM bank');
    }
    var banks = obj.banks.map(function (b) {
      var bytes = emu.base64ToBytes(b);
      if (bytes.length !== emu.MEM.ROM_BANK_SIZE) {
        var padded = new Uint8Array(emu.MEM.ROM_BANK_SIZE);
        padded.set(bytes.subarray(0, emu.MEM.ROM_BANK_SIZE));
        bytes = padded;
      }
      return bytes;
    });
    var all = [];
    banks.forEach(function (bank) { for (var i = 0; i < bank.length; i++) all.push(bank[i]); });
    var sum = emu.checksum(new Uint8Array(all));
    return {
      title: obj.title || '未命名卡帶',
      author: obj.author || 'WhiskyBoss',
      desc: obj.desc || '',
      version: obj.version || 1,
      entry: obj.entry != null ? obj.entry : emu.MEM.ROM_START,
      nmi: obj.nmi || 0,
      irq: obj.irq || 0,
      banks: banks,
      pattern: obj.pattern ? emu.base64ToBytes(obj.pattern) : null,
      palette: obj.palette || null,
      checksum: obj.checksum,
      checksumOk: obj.checksum === sum
    };
  };

  /* 由組譯結果直接建立卡帶物件（供遊戲與編輯器使用） */
  emu.cartFromAssembly = function (asm, meta) {
    meta = meta || {};
    return {
      title: meta.title || '未命名卡帶',
      author: meta.author || 'WhiskyBoss',
      desc: meta.desc || '',
      version: meta.version || 1,
      entry: asm.entry,
      nmi: asm.nmi || 0,
      irq: asm.irq || 0,
      banks: asm.banks,
      pattern: asm.pattern || null,
      palette: meta.palette || asm.palette || null
    };
  };

  /* ---------------- 圖磚編解碼（2bpp） ----------------
   * 每圖磚 8 列，每列 2 bytes：plane0（低位元）8 bytes 在前，
   * plane1（高位元）8 bytes 在後。像素值 0-3。
   */
  emu.encodeTile = function (pixels) {
    // pixels: 64 個 0-3（列優先）
    var out = new Uint8Array(emu.TILE_BYTES);
    for (var y = 0; y < 8; y++) {
      var lo = 0, hi = 0;
      for (var x = 0; x < 8; x++) {
        var v = pixels[y * 8 + x] & 3;
        var bit = 7 - x;
        if (v & 1) lo |= (1 << bit);
        if (v & 2) hi |= (1 << bit);
      }
      out[y] = lo;
      out[y + 8] = hi;
    }
    return out;
  };

  emu.decodeTile = function (bytes, offset) {
    offset = offset || 0;
    var out = new Uint8Array(64);
    for (var y = 0; y < 8; y++) {
      var lo = bytes[offset + y] || 0;
      var hi = bytes[offset + y + 8] || 0;
      for (var x = 0; x < 8; x++) {
        var bit = 7 - x;
        out[y * 8 + x] = (((hi >> bit) & 1) << 1) | ((lo >> bit) & 1);
      }
    }
    return out;
  };

  /* 由字串圖案建立圖磚：8 行字串，字元 . 1 2 3（或 0-3） */
  emu.tileFromStrings = function (rows) {
    var pixels = new Uint8Array(64);
    for (var y = 0; y < 8; y++) {
      var row = rows[y] || '';
      for (var x = 0; x < 8; x++) {
        var ch = row[x] || '.';
        pixels[y * 8 + x] = (ch === '.' || ch === '0' || ch === ' ') ? 0
          : (ch >= '1' && ch <= '3') ? (ch.charCodeAt(0) - 48) : 0;
      }
    }
    return emu.encodeTile(pixels);
  };

  /* 主色盤索引 -> 0xAARRGGBB（framebuffer 格式） */
  emu.masterColor = function (index, mask) {
    var rgb = emu.MASTER_PALETTE[index & 0x3F] || 0;
    var r = (rgb >> 16) & 0xFF, g = (rgb >> 8) & 0xFF, b = rgb & 0xFF;
    if (mask) {
      if (mask & emu.PPUMASK_BITS.GRAYSCALE) {
        var gray = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
        r = g = b = gray;
      }
      if (mask & emu.PPUMASK_BITS.EMPH_R) r = Math.min(255, Math.round(r * 1.25));
      if (mask & emu.PPUMASK_BITS.EMPH_G) g = Math.min(255, Math.round(g * 1.25));
      if (mask & emu.PPUMASK_BITS.EMPH_B) b = Math.min(255, Math.round(b * 1.25));
    }
    return (0xFF000000 | (r << 16) | (g << 8) | b) >>> 0;
  };

  emu.colorToCss = function (index) {
    var rgb = emu.MASTER_PALETTE[index & 0x3F] || 0;
    return '#' + emu.hex(rgb, 6);
  };

  emu.makeFramebuffer = function () {
    return new Uint32Array(emu.SCREEN_W * emu.SCREEN_H);
  };

  /* 內建 8x8 字型（ASCII 32-127，每字元 8 bytes 1bpp，MSB 在左）。
   * 供 PPU 文字模式、BASIC、編輯器共用；轉 2bpp 時用 fontTile()。
   * 字型為自製簡化點陣（示意），重點是可讀。 */
  emu.FONT_8X8 = (function () {
    // 每字元以 8 個字串列定義，# 為亮點。只定義常用字元，
    // 其餘以方框代替（見 fontGlyph）。
    var glyphs = {
      ' ': ['........','........','........','........','........','........','........','........'],
      '!': ['...##...','...##...','...##...','...##...','...##...','........','...##...','........'],
      '"': ['..#..#..','..#..#..','..#..#..','........','........','........','........','........'],
      '#': ['..#..#..','..#..#..','.######.','..#..#..','.######.','..#..#..','..#..#..','........'],
      '$': ['...#....','..#####.','.#.#....','..###...','...#.#..','.####...','...#....','........'],
      '%': ['.##...#.','.##..#..','....#...','...#....','..#.....','.#..##..','#...##..','........'],
      '&': ['..##....','.#..#...','.#.#....','..#.....','.#.#.#..','#..#....','.##.#...','........'],
      "'": ['...##...','...##...','...#....','........','........','........','........','........'],
      '(': ['.....##.','....#...','...#....','...#....','...#....','....#...','.....##.','........'],
      ')': ['.##.....','...#....','....#...','....#...','....#...','...#....','.##.....','........'],
      '*': ['........','#..#..#.','.#.#.#..','..###...','.#.#.#..','#..#..#.','........','........'],
      '+': ['........','...#....','...#....','.#####..','...#....','...#....','........','........'],
      ',': ['........','........','........','........','........','...##...','...##...','..#.....'],
      '-': ['........','........','........','.#####..','........','........','........','........'],
      '.': ['........','........','........','........','........','........','...##...','........'],
      '/': ['.......#','......#.','.....#..','....#...','...#....','..#.....','.#......','........'],
      '0': ['..####..','.#....#.','.#...##.','.#..#.#.','.#.#..#.','.##...#.','..####..','........'],
      '1': ['...#....','..##....','.#.#....','...#....','...#....','...#....','.#####..','........'],
      '2': ['..####..','.#....#.','......#.','....##..','...#....','..#.....','.######.','........'],
      '3': ['..####..','.#....#.','......#.','...###..','......#.','.#....#.','..####..','........'],
      '4': ['....##..','...#.#..','..#..#..','.#...#..','.######.','.....#..','.....#..','........'],
      '5': ['.######.','.#......','.#####..','......#.','......#.','.#....#.','..####..','........'],
      '6': ['..####..','.#....#.','.#......','.#####..','.#....#.','.#....#.','..####..','........'],
      '7': ['.######.','......#.','.....#..','....#...','...#....','...#....','...#....','........'],
      '8': ['..####..','.#....#.','.#....#.','..####..','.#....#.','.#....#.','..####..','........'],
      '9': ['..####..','.#....#.','.#....#.','..#####.','......#.','.#....#.','..####..','........'],
      ':': ['........','...##...','...##...','........','........','...##...','...##...','........'],
      ';': ['........','...##...','...##...','........','........','...##...','...##...','..#.....'],
      '<': ['.....#..','....#...','...#....','..#.....','...#....','....#...','.....#..','........'],
      '=': ['........','........','.#####..','........','.#####..','........','........','........'],
      '>': ['..#.....','...#....','....#...','.....#..','....#...','...#....','..#.....','........'],
      '?': ['..####..','.#....#.','......#.','....##..','...#....','........','...#....','........'],
      '@': ['..####..','.#....#.','.#.####.','.#.#..#.','.#.####.','.#......','..####..','........'],
      'A': ['..####..','.#....#.','.#....#.','.######.','.#....#.','.#....#.','.#....#.','........'],
      'B': ['.#####..','.#....#.','.#....#.','.#####..','.#....#.','.#....#.','.#####..','........'],
      'C': ['..####..','.#....#.','.#......','.#......','.#......','.#....#.','..####..','........'],
      'D': ['.####...','.#...#..','.#....#.','.#....#.','.#....#.','.#...#..','.####...','........'],
      'E': ['.######.','.#......','.#......','.#####..','.#......','.#......','.######.','........'],
      'F': ['.######.','.#......','.#......','.#####..','.#......','.#......','.#......','........'],
      'G': ['..####..','.#....#.','.#......','.#..###.','.#....#.','.#....#.','..###.#.','........'],
      'H': ['.#....#.','.#....#.','.#....#.','.######.','.#....#.','.#....#.','.#....#.','........'],
      'I': ['.#####..','...#....','...#....','...#....','...#....','...#....','.#####..','........'],
      'J': ['.######.','......#.','......#.','......#.','......#.','.#....#.','..####..','........'],
      'K': ['.#....#.','.#...#..','.#..#...','.###....','.#..#...','.#...#..','.#....#.','........'],
      'L': ['.#......','.#......','.#......','.#......','.#......','.#......','.######.','........'],
      'M': ['.#....#.','.##..##.','.#.##.#.','.#.##.#.','.#....#.','.#....#.','.#....#.','........'],
      'N': ['.#....#.','.##...#.','.#.#..#.','.#..#.#.','.#...##.','.#....#.','.#....#.','........'],
      'O': ['..####..','.#....#.','.#....#.','.#....#.','.#....#.','.#....#.','..####..','........'],
      'P': ['.#####..','.#....#.','.#....#.','.#####..','.#......','.#......','.#......','........'],
      'Q': ['..####..','.#....#.','.#....#.','.#....#.','.#.#..#.','.#..#.#.','..##.#..','........'],
      'R': ['.#####..','.#....#.','.#....#.','.#####..','.#..#...','.#...#..','.#....#.','........'],
      'S': ['..####..','.#....#.','.#......','..####..','......#.','.#....#.','..####..','........'],
      'T': ['.######.','...#....','...#....','...#....','...#....','...#....','...#....','........'],
      'U': ['.#....#.','.#....#.','.#....#.','.#....#.','.#....#.','.#....#.','..####..','........'],
      'V': ['.#....#.','.#....#.','.#....#.','.#....#.','.#....#.','..#..#..','...##...','........'],
      'W': ['.#....#.','.#....#.','.#....#.','.#.##.#.','.#.##.#.','.##..##.','.#....#.','........'],
      'X': ['.#....#.','..#..#..','...##...','...##...','..#..#..','.#....#.','.#....#.','........'],
      'Y': ['.#....#.','.#....#.','..#..#..','...##...','...#....','...#....','...#....','........'],
      'Z': ['.######.','......#.','.....#..','....#...','...#....','..#.....','.######.','........'],
      '[': ['..#####.','..#.....','..#.....','..#.....','..#.....','..#.....','..#####.','........'],
      '\\': ['.#......','..#.....','...#....','....#...','.....#..','......#.','.......#','........'],
      ']': ['.#####..','.....#..','.....#..','.....#..','.....#..','.....#..','.#####..','........'],
      '^': ['...#....','..#.#...','.#...#..','........','........','........','........','........'],
      '_': ['........','........','........','........','........','........','.######.','........'],
      '`': ['...##...','...##...','....#...','........','........','........','........','........'],
      'a': ['........','........','..#####.','......#.','..#####.','.#....#.','..###.#.','........'],
      'b': ['.#......','.#......','.#####..','.#....#.','.#....#.','.#....#.','.#####..','........'],
      'c': ['........','........','..####..','.#....#.','.#......','.#....#.','..####..','........'],
      'd': ['......#.','......#.','..#####.','.#....#.','.#....#.','.#....#.','..#####.','........'],
      'e': ['........','........','..####..','.#....#.','.######.','.#......','..####..','........'],
      'f': ['...###..','..#.....','..#.....','.#####..','..#.....','..#.....','..#.....','........'],
      'g': ['........','........','..#####.','.#....#.','.#....#.','..#####.','......#.','..####..'],
      'h': ['.#......','.#......','.#####..','.#....#.','.#....#.','.#....#.','.#....#.','........'],
      'i': ['...#....','........','..##....','...#....','...#....','...#....','.#####..','........'],
      'j': ['......#.','........','.....##.','......#.','......#.','......#.','.#....#.','..####..'],
      'k': ['.#......','.#......','.#...#..','.#..#...','.###....','.#..#...','.#...#..','........'],
      'l': ['..##....','...#....','...#....','...#....','...#....','...#....','.#####..','........'],
      'm': ['........','........','.##.#...','.#.#.#..','.#.#.#..','.#.#.#..','.#.#.#..','........'],
      'n': ['........','........','.#####..','.#....#.','.#....#.','.#....#.','.#....#.','........'],
      'o': ['........','........','..####..','.#....#.','.#....#.','.#....#.','..####..','........'],
      'p': ['........','........','.#####..','.#....#.','.#....#.','.#####..','.#......','.#......'],
      'q': ['........','........','..#####.','.#....#.','.#....#.','..#####.','......#.','......#.'],
      'r': ['........','........','.#.###..','.##...#.','.#......','.#......','.#......','........'],
      's': ['........','........','..#####.','.#......','..####..','......#.','.#####..','........'],
      't': ['..#.....','..#.....','.#####..','..#.....','..#.....','..#..#..','...##...','........'],
      'u': ['........','........','.#....#.','.#....#.','.#....#.','.#...##.','..###.#.','........'],
      'v': ['........','........','.#....#.','.#....#.','.#....#.','..#..#..','...##...','........'],
      'w': ['........','........','.#....#.','.#.#.#..','.#.#.#..','.#.#.#..','..#.#...','........'],
      'x': ['........','........','.#....#.','..#..#..','...##...','..#..#..','.#....#.','........'],
      'y': ['........','........','.#....#.','.#....#.','.#....#.','..#####.','......#.','..####..'],
      'z': ['........','........','.######.','.....#..','....#...','...#....','.######.','........'],
      '{': ['....###.','...#....','...#....','..##....','...#....','...#....','....###.','........'],
      '|': ['...#....','...#....','...#....','...#....','...#....','...#....','...#....','........'],
      '}': ['.###....','....#...','....#...','....##..','....#...','....#...','.###....','........'],
      '~': ['........','........','..##..#.','.#..##..','........','........','........','........']
    };
    var table = new Uint8Array(96 * 8);
    var box = ['.######.','.#....#.','.#....#.','.#....#.','.#....#.','.#....#.','.######.','........'];
    for (var code = 32; code < 128; code++) {
      var rows = glyphs[String.fromCharCode(code)] || box;
      for (var y = 0; y < 8; y++) {
        var byte = 0;
        var row = rows[y] || '';
        for (var x = 0; x < 8; x++) {
          if (row[x] === '#') byte |= (1 << (7 - x));
        }
        table[(code - 32) * 8 + y] = byte;
      }
    }
    return table;
  })();

  /* 字元 -> 2bpp 圖磚（fg 為像素值 1-3，bg 為 0） */
  emu.fontTile = function (ch, fg) {
    var code = typeof ch === 'string' ? ch.charCodeAt(0) : ch;
    if (code < 32 || code > 127) code = 63; // '?'
    fg = fg == null ? 3 : (fg & 3);
    var pixels = new Uint8Array(64);
    for (var y = 0; y < 8; y++) {
      var byte = emu.FONT_8X8[(code - 32) * 8 + y];
      for (var x = 0; x < 8; x++) {
        pixels[y * 8 + x] = (byte >> (7 - x)) & 1 ? fg : 0;
      }
    }
    return emu.encodeTile(pixels);
  };

  /* 把字型整批寫入 pattern table（tile 32 起對應 ASCII，方便文字輸出） */
  emu.installFont = function (mem, baseTile, fg) {
    baseTile = baseTile || 0;
    for (var code = 32; code < 128; code++) {
      var tile = emu.fontTile(code, fg);
      var addr = emu.MEM.PATTERN_START + ((baseTile + code) & 0xFF) * emu.TILE_BYTES;
      for (var i = 0; i < emu.TILE_BYTES; i++) mem[addr + i] = tile[i];
    }
  };

  /* 文字寫入 tilemap（tile 編號 = baseTile + ASCII 碼） */
  emu.writeText = function (mem, tx, ty, text, opts) {
    opts = opts || {};
    var baseTile = opts.baseTile || 0;
    var palette = opts.palette || 0;
    for (var i = 0; i < text.length; i++) {
      var x = tx + i;
      if (x < 0 || x >= emu.MAP_W || ty < 0 || ty >= emu.MAP_H) continue;
      var idx = ty * emu.MAP_W + x;
      mem[emu.MEM.TILEMAP_START + idx] = (baseTile + text.charCodeAt(i)) & 0xFF;
      mem[emu.MEM.PALMAP_START + idx] = palette & 3;
    }
  };

  /* 存檔狀態序列化輔助（主機 save state / rewind 共用） */
  emu.serializeState = function (state) {
    return JSON.stringify(state, function (key, value) {
      if (value instanceof Uint8Array || value instanceof Uint32Array) {
        return { __u8: emu.bytesToBase64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) };
      }
      return value;
    });
  };
  emu.deserializeState = function (text) {
    return JSON.parse(text, function (key, value) {
      if (value && typeof value === 'object' && typeof value.__u8 === 'string') {
        return emu.base64ToBytes(value.__u8);
      }
      return value;
    });
  };

})(typeof globalThis !== 'undefined' ? globalThis : this);
