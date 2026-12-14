// WhiskyBoss 主機 KC-8 — 主機介面（emu-ui.js）
// 分頁：主機 / 除錯器 / 組譯器 / BASIC / 編輯器 / 音樂。
// 其他 emu-* 模組平行開發中，本檔對所有外部 API 做防禦性呼叫：
// 缺少 createConsole 時退回示範主機、缺少 BASIC 時退回迷你直譯器、
// 缺少反組譯時退回位元組傾印，介面永遠能開啟。
// 純邏輯輔助函式掛在 emu.UI，可在 Node 無 DOM 環境測試。
(function (global) {
  'use strict';
  var KOS = global.KOS = global.KOS || {};
  var emu = KOS.emu = KOS.emu || {};
  var UI = emu.UI = emu.UI || {};

  var SCREEN_W = emu.SCREEN_W || 256;
  var SCREEN_H = emu.SCREEN_H || 240;
  var JOY = emu.JOY || { A: 1, B: 2, SELECT: 4, START: 8, UP: 16, DOWN: 32, LEFT: 64, RIGHT: 128 };
  var FLAG = emu.FLAG || { C: 1, Z: 2, I: 4, D: 8, B: 16, U: 32, V: 64, N: 128 };
  var MEM = emu.MEM || {
    PATTERN_START: 0xC000, TILEMAP_START: 0xD000, PALMAP_START: 0xD400,
    ATTRMAP_START: 0xD800, OAM_START: 0xE000, PALRAM_START: 0xE100,
    ROM_START: 0x8000, STACK_PAGE: 0x0100
  };

  /* ============================================================
   * 純輔助函式（headless 可測）
   * ============================================================ */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  UI.clamp = clamp;

  function hex(v, width) {
    if (emu.hex) return emu.hex(v, width);
    var s = (v >>> 0).toString(16).toUpperCase();
    while (s.length < (width || 2)) s = '0' + s;
    return s;
  }
  UI.hex = hex;
  UI.hex8 = function (v) { return '$' + hex(v & 0xFF, 2); };
  UI.hex16 = function (v) { return '$' + hex(v & 0xFFFF, 4); };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  UI.escapeHtml = esc;

  /* ---------------- 按鍵對應 ----------------
   * keymap: { 按鍵名稱(小寫) -> 手把位元 }。
   * 預設：方向鍵 / WASD 移動，Z=A、X=B、Enter=Start、Shift=Select，
   * 另加 J/K 作為 A/B 備用、空白鍵 = A（方便單手）。
   */
  UI.DEFAULT_KEYMAP = {
    arrowup: JOY.UP, arrowdown: JOY.DOWN, arrowleft: JOY.LEFT, arrowright: JOY.RIGHT,
    w: JOY.UP, s: JOY.DOWN, a: JOY.LEFT, d: JOY.RIGHT,
    z: JOY.A, x: JOY.B, j: JOY.A, k: JOY.B, ' ': JOY.A,
    enter: JOY.START, shift: JOY.SELECT
  };

  UI.JOY_BUTTONS = [
    { bit: JOY.UP, name: '上', label: '▲' },
    { bit: JOY.DOWN, name: '下', label: '▼' },
    { bit: JOY.LEFT, name: '左', label: '◀' },
    { bit: JOY.RIGHT, name: '右', label: '▶' },
    { bit: JOY.A, name: 'A', label: 'A' },
    { bit: JOY.B, name: 'B', label: 'B' },
    { bit: JOY.START, name: 'Start', label: 'Start' },
    { bit: JOY.SELECT, name: 'Select', label: 'Select' }
  ];

  /* 正規化 KeyboardEvent.key：小寫、別名統一（esc/space/return…） */
  UI.normalizeKey = function (key) {
    if (key == null) return '';
    var k = String(key).toLowerCase();
    var aliases = {
      ' ': ' ', spacebar: ' ', space: ' ',
      esc: 'escape', return: 'enter',
      shiftleft: 'shift', shiftright: 'shift',
      controlleft: 'control', controlright: 'control',
      altleft: 'alt', altright: 'alt',
      up: 'arrowup', down: 'arrowdown', left: 'arrowleft', right: 'arrowright'
    };
    return aliases[k] || k;
  };

  UI.keyToJoy = function (key, keymap) {
    var map = keymap || UI.DEFAULT_KEYMAP;
    var k = UI.normalizeKey(key);
    var bit = map[k];
    return typeof bit === 'number' ? bit : 0;
  };

  /* 合併使用者自訂 keymap（只接受合法位元與字串鍵） */
  UI.mergeKeymap = function (custom) {
    var out = {};
    var k;
    for (k in UI.DEFAULT_KEYMAP) out[k] = UI.DEFAULT_KEYMAP[k];
    if (custom && typeof custom === 'object') {
      for (k in custom) {
        if (!Object.prototype.hasOwnProperty.call(custom, k)) continue;
        var bit = custom[k];
        if (typeof bit === 'number' && bit > 0 && bit <= 255) {
          out[UI.normalizeKey(k)] = bit;
        }
      }
    }
    return out;
  };

  /* 把某個手把位元重新綁到新按鍵：移除該位元舊綁定（保留方向鍵備用除外由呼叫端決定） */
  UI.remapKey = function (keymap, bit, newKey, keepOthers) {
    var out = {};
    var k;
    for (k in keymap) {
      if (!keepOthers && keymap[k] === bit) continue;
      out[k] = keymap[k];
    }
    out[UI.normalizeKey(newKey)] = bit;
    return out;
  };

  UI.keysForBit = function (keymap, bit) {
    var names = [];
    for (var k in keymap) if (keymap[k] === bit) names.push(k);
    return names.sort();
  };

  UI.prettyKey = function (key) {
    var map = {
      ' ': '空白鍵', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→',
      enter: 'Enter', shift: 'Shift', escape: 'Esc', control: 'Ctrl', alt: 'Alt'
    };
    var k = UI.normalizeKey(key);
    return map[k] || k.toUpperCase();
  };

  UI.joyBitsToNames = function (bits) {
    var names = [];
    UI.JOY_BUTTONS.forEach(function (b) { if (bits & b.bit) names.push(b.name); });
    return names;
  };

  /* 標準 gamepad 對應：buttons 0=A? KC-8 慣例 B 在左、A 在右，
   * 標準手把 buttons[0] 為下鍵（Xbox A / 任天堂 B 位置），
   * 這裡採位置對應：0->B、1->A、2->B、3->A、8=Select、9=Start、
   * 12-15 方向鍵，並合併左類比搖桿（死區 0.45）。 */
  UI.gamepadToJoy = function (pad) {
    if (!pad) return 0;
    var bits = 0;
    var btn = function (i) {
      var b = pad.buttons && pad.buttons[i];
      return !!(b && (b.pressed || b.value > 0.5));
    };
    if (btn(0) || btn(2)) bits |= JOY.B;
    if (btn(1) || btn(3)) bits |= JOY.A;
    if (btn(4) || btn(6)) bits |= JOY.B;
    if (btn(5) || btn(7)) bits |= JOY.A;
    if (btn(8)) bits |= JOY.SELECT;
    if (btn(9)) bits |= JOY.START;
    if (btn(12)) bits |= JOY.UP;
    if (btn(13)) bits |= JOY.DOWN;
    if (btn(14)) bits |= JOY.LEFT;
    if (btn(15)) bits |= JOY.RIGHT;
    var ax = pad.axes || [];
    var x = ax[0] || 0, y = ax[1] || 0;
    if (x < -0.45) bits |= JOY.LEFT;
    if (x > 0.45) bits |= JOY.RIGHT;
    if (y < -0.45) bits |= JOY.UP;
    if (y > 0.45) bits |= JOY.DOWN;
    return bits;
  };

  /* ---------------- 暫存器 / 旗標格式化 ---------------- */
  UI.formatFlags = function (p) {
    p = p || 0;
    var order = [['N', FLAG.N], ['V', FLAG.V], ['U', FLAG.U], ['B', FLAG.B],
      ['D', FLAG.D], ['I', FLAG.I], ['Z', FLAG.Z], ['C', FLAG.C]];
    return order.map(function (pair) {
      return (p & pair[1]) ? pair[0] : pair[0].toLowerCase();
    }).join('');
  };

  UI.formatRegs = function (cpu) {
    cpu = cpu || {};
    return 'A=' + UI.hex8(cpu.a || 0) + ' X=' + UI.hex8(cpu.x || 0) +
      ' Y=' + UI.hex8(cpu.y || 0) + ' SP=' + UI.hex8(cpu.sp || 0) +
      ' PC=' + UI.hex16(cpu.pc || 0) + ' P=' + UI.hex8(cpu.p || 0) +
      ' [' + UI.formatFlags(cpu.p || 0) + ']' +
      ' 週期=' + (cpu.cycles || 0);
  };

  UI.regRows = function (cpu) {
    cpu = cpu || {};
    return [
      { name: 'A', value: cpu.a || 0, hex: UI.hex8(cpu.a || 0), dec: cpu.a || 0 },
      { name: 'X', value: cpu.x || 0, hex: UI.hex8(cpu.x || 0), dec: cpu.x || 0 },
      { name: 'Y', value: cpu.y || 0, hex: UI.hex8(cpu.y || 0), dec: cpu.y || 0 },
      { name: 'SP', value: cpu.sp || 0, hex: UI.hex8(cpu.sp || 0), dec: cpu.sp || 0 },
      { name: 'PC', value: cpu.pc || 0, hex: UI.hex16(cpu.pc || 0), dec: cpu.pc || 0 },
      { name: 'P', value: cpu.p || 0, hex: UI.hex8(cpu.p || 0), dec: cpu.p || 0 }
    ];
  };

  /* 解析位址輸入：$C000、0xC000、C000h、十進位、或符號名稱 */
  UI.parseAddr = function (text, symbols) {
    if (text == null) return null;
    var t = String(text).trim();
    if (!t) return null;
    if (symbols && Object.prototype.hasOwnProperty.call(symbols, t)) {
      return symbols[t] & 0xFFFF;
    }
    if (symbols) {
      var lower = t.toLowerCase();
      for (var name in symbols) {
        if (name.toLowerCase() === lower) return symbols[name] & 0xFFFF;
      }
    }
    var m;
    if ((m = t.match(/^\$([0-9a-fA-F]{1,4})$/))) return parseInt(m[1], 16);
    if ((m = t.match(/^0x([0-9a-fA-F]{1,4})$/i))) return parseInt(m[1], 16);
    if ((m = t.match(/^([0-9a-fA-F]{1,4})h$/i))) return parseInt(m[1], 16);
    if ((m = t.match(/^%([01]{1,16})$/))) return parseInt(m[1], 2);
    if ((m = t.match(/^\d+$/))) return parseInt(m[0], 10) & 0xFFFF;
    if ((m = t.match(/^[0-9a-fA-F]{1,4}$/)) && /[a-fA-F]/.test(t)) {
      return parseInt(m[0], 16);
    }
    return null;
  };

  UI.parseByte = function (text) {
    var v = UI.parseAddr(text, null);
    return v == null ? null : (v & 0xFF);
  };

  /* ---------------- 倒轉緩衝（rewind ring buffer） ---------------- */
  function RewindBuffer(capacity) {
    this.capacity = Math.max(1, capacity || 600);
    this.items = [];
  }
  RewindBuffer.prototype.push = function (state) {
    if (state == null) return this.items.length;
    this.items.push(state);
    while (this.items.length > this.capacity) this.items.shift();
    return this.items.length;
  };
  RewindBuffer.prototype.pop = function () {
    return this.items.length ? this.items.pop() : null;
  };
  RewindBuffer.prototype.peek = function () {
    return this.items.length ? this.items[this.items.length - 1] : null;
  };
  RewindBuffer.prototype.oldest = function () {
    return this.items.length ? this.items[0] : null;
  };
  RewindBuffer.prototype.size = function () { return this.items.length; };
  RewindBuffer.prototype.isEmpty = function () { return this.items.length === 0; };
  RewindBuffer.prototype.clear = function () { this.items.length = 0; };
  RewindBuffer.prototype.drop = function (n) {
    n = Math.min(n || 0, this.items.length);
    this.items.splice(this.items.length - n, n);
    return this.items.length;
  };
  RewindBuffer.prototype.setCapacity = function (cap) {
    this.capacity = Math.max(1, cap || 1);
    while (this.items.length > this.capacity) this.items.shift();
    return this.capacity;
  };
  RewindBuffer.prototype.toArray = function () { return this.items.slice(); };
  /* 倒轉一步：取出最新狀態並回傳（呼叫端 loadState） */
  RewindBuffer.prototype.rewind = function () { return this.pop(); };
  UI.RewindBuffer = RewindBuffer;
  UI.createRewindBuffer = function (cap) { return new RewindBuffer(cap); };

  /* ---------------- FPS 計數器 ---------------- */
  function FpsCounter(windowMs) {
    this.windowMs = windowMs || 1000;
    this.stamps = [];
    this.fps = 0;
  }
  FpsCounter.prototype.tick = function (now) {
    now = now == null ? Date.now() : now;
    this.stamps.push(now);
    while (this.stamps.length && now - this.stamps[0] > this.windowMs) {
      this.stamps.shift();
    }
    this.fps = this.stamps.length * (1000 / this.windowMs);
    return this.fps;
  };
  FpsCounter.prototype.reset = function () { this.stamps.length = 0; this.fps = 0; };
  UI.FpsCounter = FpsCounter;

  /* 速度控制：依經過時間與倍速算出本幀應跑幾幀主機畫面。
   * 回傳 {frames, remainder}，remainder 為累積器剩餘毫秒。 */
  UI.framesDue = function (elapsedMs, speed, accumulatorMs, maxFrames) {
    var frameMs = 1000 / 60;
    var cap = maxFrames || 8;
    if (speed === 'turbo' || speed === Infinity) {
      return { frames: cap, remainder: 0 };
    }
    var rate = typeof speed === 'number' && speed > 0 ? speed : 1;
    var total = (accumulatorMs || 0) + Math.max(0, elapsedMs || 0) * rate;
    var frames = Math.floor(total / frameMs);
    if (frames > cap) frames = cap;
    var remainder = total - frames * frameMs;
    if (remainder > frameMs * cap) remainder = 0; // 落後太多直接丟棄，避免螺旋
    return { frames: frames, remainder: remainder };
  };

  UI.SPEEDS = [
    { value: 0.5, label: '0.5×' },
    { value: 1, label: '1×' },
    { value: 2, label: '2×' },
    { value: 4, label: '4×' },
    { value: 'turbo', label: 'Turbo' }
  ];

  /* ---------------- 記憶體檢視輔助 ---------------- */
  function readByte(readFn, addr) {
    try {
      var v = typeof readFn === 'function' ? readFn(addr & 0xFFFF)
        : (readFn ? readFn[addr & 0xFFFF] : 0);
      return (v || 0) & 0xFF;
    } catch (e) { return 0; }
  }
  UI.readByte = readByte;

  UI.hexDumpRows = function (readFn, startAddr, rows, perRow) {
    rows = rows || 16;
    perRow = perRow || 16;
    var out = [];
    for (var r = 0; r < rows; r++) {
      var addr = (startAddr + r * perRow) & 0xFFFF;
      var bytes = [];
      var ascii = '';
      for (var i = 0; i < perRow; i++) {
        var b = readByte(readFn, addr + i);
        bytes.push(b);
        ascii += (b >= 32 && b < 127) ? String.fromCharCode(b) : '·';
      }
      out.push({ addr: addr, bytes: bytes, ascii: ascii });
    }
    return out;
  };

  UI.hexDumpText = function (readFn, startAddr, rows, perRow) {
    return UI.hexDumpRows(readFn, startAddr, rows, perRow).map(function (row) {
      return UI.hex16(row.addr) + '  ' +
        row.bytes.map(function (b) { return hex(b, 2); }).join(' ') +
        '  ' + row.ascii;
    }).join('\n');
  };

  UI.MEM_REGIONS = [
    { name: 'Zero Page', addr: 0x0000 },
    { name: '堆疊', addr: 0x0100 },
    { name: 'RAM', addr: 0x0200 },
    { name: 'ROM Bank', addr: 0x8000 },
    { name: 'Pattern', addr: MEM.PATTERN_START },
    { name: 'Tilemap', addr: MEM.TILEMAP_START },
    { name: 'Palmap', addr: MEM.PALMAP_START },
    { name: 'Attrmap', addr: MEM.ATTRMAP_START },
    { name: 'OAM', addr: MEM.OAM_START },
    { name: '色盤 RAM', addr: MEM.PALRAM_START },
    { name: 'IO 暫存器', addr: 0xF000 }
  ];

  UI.regionName = function (addr) {
    addr &= 0xFFFF;
    if (addr < 0x0100) return 'Zero Page';
    if (addr < 0x0200) return '堆疊';
    if (addr < 0x8000) return 'RAM';
    if (addr < 0xC000) return 'ROM';
    if (addr < 0xD000) return 'Pattern';
    if (addr < 0xD400) return 'Tilemap';
    if (addr < 0xD800) return 'Palmap';
    if (addr < 0xDC00) return 'Attrmap';
    if (addr < 0xE000) return '保留';
    if (addr < 0xE100) return 'OAM';
    if (addr < 0xE120) return '色盤 RAM';
    if (addr < 0xF000) return '保留';
    if (addr < 0xF100) return 'IO';
    return '保留';
  };

  /* 由堆疊頁猜測呼叫鏈：掃描 SP 之上的位元組，找落在 ROM 區的
   * 16 位元小端值，視為可能的返回位址（示意，僅供除錯參考）。 */
  UI.guessCallStack = function (readFn, sp, limit) {
    var out = [];
    limit = limit || 16;
    var top = 0x0100 + ((sp == null ? 0xFF : sp) & 0xFF);
    for (var addr = top + 1; addr < 0x01FF && out.length < limit; addr++) {
      var lo = readByte(readFn, addr);
      var hi = readByte(readFn, addr + 1);
      var value = lo | (hi << 8);
      if (value >= 0x8000 && value < 0xC000) {
        out.push({ stackAddr: addr, returnAddr: (value + 1) & 0xFFFF, raw: value });
        addr++; // 跳過高位元組，避免重疊誤判
      }
    }
    return out;
  };

  /* ---------------- 圖磚 / 色盤 / OAM 解碼（檢視器用） ---------------- */
  UI.tilePixels = function (mem, tile) {
    var base = MEM.PATTERN_START + ((tile & 0xFF) * 16);
    if (emu.decodeTile && mem) {
      try { return emu.decodeTile(mem, base); } catch (e) { /* fallthrough */ }
    }
    var out = new Uint8Array(64);
    for (var y = 0; y < 8; y++) {
      var lo = mem ? mem[base + y] || 0 : 0;
      var hi = mem ? mem[base + y + 8] || 0 : 0;
      for (var x = 0; x < 8; x++) {
        var bit = 7 - x;
        out[y * 8 + x] = (((hi >> bit) & 1) << 1) | ((lo >> bit) & 1);
      }
    }
    return out;
  };

  UI.paletteColors = function (mem) {
    var palettes = [];
    for (var p = 0; p < 8; p++) {
      var colors = [];
      for (var c = 0; c < 4; c++) {
        var idx = mem ? (mem[MEM.PALRAM_START + p * 4 + c] || 0) & 0x3F
          : ((emu.DEFAULT_PALRAM || [])[p * 4 + c] || 0);
        colors.push({
          index: idx,
          css: emu.colorToCss ? emu.colorToCss(idx) : '#000000',
          argb: emu.masterColor ? emu.masterColor(idx) : 0xFF000000
        });
      }
      palettes.push(colors);
    }
    return palettes;
  };

  UI.oamEntries = function (mem) {
    var out = [];
    for (var i = 0; i < 64; i++) {
      var base = MEM.OAM_START + i * 4;
      var y = mem ? mem[base] || 0 : 0;
      var x = mem ? mem[base + 1] || 0 : 0;
      var tile = mem ? mem[base + 2] || 0 : 0;
      var attr = mem ? mem[base + 3] || 0 : 0;
      out.push({
        index: i, y: y, x: x, tile: tile, attr: attr,
        palette: attr & 3,
        behind: !!(attr & 0x20),
        flipX: !!(attr & 0x40),
        flipY: !!(attr & 0x80),
        visible: y < SCREEN_H
      });
    }
    return out;
  };

  UI.tilemapCell = function (mem, tx, ty) {
    var idx = (ty & 31) * 32 + (tx & 31);
    return {
      tile: mem ? mem[MEM.TILEMAP_START + idx] || 0 : 0,
      palette: mem ? (mem[MEM.PALMAP_START + idx] || 0) & 3 : 0,
      attr: mem ? mem[MEM.ATTRMAP_START + idx] || 0 : 0
    };
  };

  /* framebuffer（0xAARRGGBB）轉 ImageData 用的 0xAABBGGRR */
  UI.argbToImageDataWord = function (c) {
    return ((c & 0xFF000000) | ((c & 0xFF) << 16) | (c & 0xFF00) |
      ((c >> 16) & 0xFF)) >>> 0;
  };

  /* ---------------- 檔案 / 卡帶輔助 ---------------- */
  UI.safeFileName = function (title, ext) {
    var base = String(title || 'cart').trim()
      .replace(/[\\/:*?"<>|]/g, '_')
      .replace(/\s+/g, '-')
      .slice(0, 48) || 'cart';
    return ext ? base + '.' + ext.replace(/^\./, '') : base;
  };

  UI.screenshotName = function (title, frame) {
    return UI.safeFileName(title || 'kc8', null) +
      '-frame' + (frame || 0) + '.png';
  };

  UI.slotKey = function (cartId, slot) {
    return 'emu:slot:' + String(cartId || 'none') + ':' + slot;
  };

  UI.fileKind = function (path) {
    var ext = String(path || '').split('.').pop().toLowerCase();
    if (ext === 'kcart') return 'cart';
    if (ext === 'kasm' || ext === 'asm' || ext === 's') return 'asm';
    if (ext === 'bas' || ext === 'basic') return 'basic';
    if (ext === 'json' || ext === 'ksong') return 'song';
    return 'other';
  };

  UI.normalizeCrt = function (crt) {
    crt = crt || {};
    return {
      enabled: crt.enabled !== false,
      scanlines: crt.scanlines !== false,
      grille: crt.grille !== false,
      vignette: crt.vignette !== false,
      flicker: !!crt.flicker,
      barrel: crt.barrel !== false
    };
  };

  UI.normalizeSettings = function (raw) {
    raw = raw || {};
    return {
      volume: clamp(typeof raw.volume === 'number' ? raw.volume : 0.7, 0, 1),
      muted: !!raw.muted,
      speed: raw.speed === 'turbo' ? 'turbo'
        : (typeof raw.speed === 'number' && raw.speed > 0 ? raw.speed : 1),
      crt: UI.normalizeCrt(raw.crt),
      lastCartId: raw.lastCartId || null,
      keymap: UI.mergeKeymap(raw.keymap),
      scale: raw.scale === 'big' ? 'big' : 'fit',
      tab: ['console', 'debug', 'asm', 'basic', 'editor', 'music'].indexOf(raw.tab) >= 0
        ? raw.tab : 'console'
    };
  };

  /* ---------------- 音樂輔助 ---------------- */
  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  UI.noteName = function (midi) {
    if (midi == null || midi < 0) return '---';
    return NOTE_NAMES[midi % 12] + (Math.floor(midi / 12) - 1);
  };
  UI.midiFreq = function (midi) {
    return 440 * Math.pow(2, ((midi || 69) - 69) / 12);
  };

  /* 把各種可能的 song 形狀正規化成 pattern 列陣列：
   * song.patterns[i] 可能是列陣列、{rows:[...]}，每列可能是
   * 陣列（每聲道一格）或物件；格子可能是數字、字串或 {note,...}。 */
  UI.patternRows = function (song, patternIndex) {
    if (!song) return [];
    var patterns = song.patterns || song.pattern || [];
    var pat = patterns[patternIndex || 0];
    if (!pat && song.rows) pat = song.rows;
    if (!pat) return [];
    var rows = Array.isArray(pat) ? pat : (pat.rows || pat.steps || []);
    return rows.map(function (row) {
      var cells = Array.isArray(row) ? row
        : (row && (row.cells || row.channels || row.notes)) || [];
      return cells.map(function (cell) {
        if (cell == null) return { note: null, text: '···' };
        if (typeof cell === 'number') {
          return { note: cell, text: cell > 0 ? UI.noteName(cell) : '···' };
        }
        if (typeof cell === 'string') return { note: null, text: cell || '···' };
        var note = cell.note != null ? cell.note : (cell.midi != null ? cell.midi : null);
        return {
          note: note,
          text: cell.text || (note != null && note > 0 ? UI.noteName(note) : '···'),
          instrument: cell.instrument, volume: cell.volume, effect: cell.effect
        };
      });
    });
  };

  UI.songTitle = function (song, index) {
    if (!song) return '未命名歌曲';
    return song.title || song.name || ('歌曲 ' + ((index || 0) + 1));
  };

  UI.sfxNames = function () {
    var apu = emu.APU || {};
    var names = apu.SFX_NAMES || apu.SFX || (emu.SFX_NAMES);
    if (Array.isArray(names) && names.length) {
      return names.map(function (n) {
        return typeof n === 'string' ? n : (n && (n.id || n.name)) || 'sfx';
      });
    }
    if (names && typeof names === 'object') return Object.keys(names);
    return ['coin', 'jump', 'laser', 'explosion', 'powerup', 'hit', 'blip', 'gameover'];
  };

  UI.SFX_LABELS = {
    coin: '金幣', jump: '跳躍', laser: '雷射', explosion: '爆炸',
    powerup: '強化', hit: '受擊', blip: '嗶聲', gameover: '遊戲結束',
    select: '選擇', confirm: '確認', cancel: '取消', shoot: '射擊'
  };

  /* ---------------- 反組譯防禦包裝 ---------------- */
  UI.disassembleAround = function (con, startAddr, count) {
    count = count || 32;
    var lines = [];
    var addr = startAddr & 0xFFFF;
    var readFn = con && con.read ? function (a) { return con.read(a); }
      : function (a) { return con && con.mem ? con.mem[a & 0xFFFF] : 0; };
    for (var i = 0; i < count; i++) {
      var line = null;
      if (emu.disassembleOne) {
        try { line = emu.disassembleOne(readFn, addr); } catch (e) { line = null; }
      }
      if (!line && emu.disassemble) {
        try {
          var bytes = [];
          for (var b = 0; b < 3; b++) bytes.push(readByte(readFn, addr + b));
          var res = emu.disassemble(new Uint8Array(bytes), addr);
          if (res && res[0]) line = res[0];
        } catch (e2) { line = null; }
      }
      if (!line) {
        var byte = readByte(readFn, addr);
        line = { addr: addr, bytes: [byte], text: '.byte ' + UI.hex8(byte) };
      }
      var len = (line.bytes && line.bytes.length) || line.length || line.size || 1;
      lines.push({
        addr: line.addr != null ? line.addr & 0xFFFF : addr,
        bytes: line.bytes || [],
        text: line.text || line.mnemonic || '???',
        length: len
      });
      addr = (addr + Math.max(1, len)) & 0xFFFF;
    }
    return lines;
  };

  /* 從 PC 往前找一個合理的反組譯起點（示意：往回退 N bytes，
   * 讓 PC 行落在畫面中段；精確對齊由 disassembleOne 決定）。 */
  UI.disasmStart = function (pc, backBytes) {
    return ((pc || 0) - (backBytes == null ? 12 : backBytes)) & 0xFFFF;
  };

  /* ---------------- BASIC 繪圖畫布（純邏輯，可測） ----------------
   * 256x240 framebuffer + plot/line/rect/circle/text/sprite，
   * 供 BASIC 分頁的 env 使用；sprite 從主機 pattern table 取圖。 */
  function BasicCanvas(width, height) {
    this.width = width || SCREEN_W;
    this.height = height || SCREEN_H;
    this.fb = new Uint32Array(this.width * this.height);
    this.colorIndex = 0x30;
    this.bgIndex = 0x0F;
    this.clear();
  }
  BasicCanvas.prototype.argb = function (index) {
    return emu.masterColor ? emu.masterColor(index & 0x3F) : 0xFF000000;
  };
  BasicCanvas.prototype.setColor = function (index) {
    this.colorIndex = index & 0x3F;
    return this.colorIndex;
  };
  BasicCanvas.prototype.clear = function (index) {
    if (index != null) this.bgIndex = index & 0x3F;
    var c = this.argb(this.bgIndex);
    for (var i = 0; i < this.fb.length; i++) this.fb[i] = c;
  };
  BasicCanvas.prototype.plot = function (x, y, index) {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return false;
    this.fb[y * this.width + x] = this.argb(index == null ? this.colorIndex : index);
    return true;
  };
  BasicCanvas.prototype.getPixel = function (x, y) {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return 0;
    return this.fb[y * this.width + x];
  };
  BasicCanvas.prototype.line = function (x0, y0, x1, y1, index) {
    x0 = Math.round(x0); y0 = Math.round(y0);
    x1 = Math.round(x1); y1 = Math.round(y1);
    var dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    var sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    var err = dx + dy;
    for (;;) {
      this.plot(x0, y0, index);
      if (x0 === x1 && y0 === y1) break;
      var e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  };
  BasicCanvas.prototype.rect = function (x, y, w, h, index, filled) {
    x = Math.round(x); y = Math.round(y);
    w = Math.round(w); h = Math.round(h);
    if (filled) {
      for (var yy = y; yy < y + h; yy++) {
        for (var xx = x; xx < x + w; xx++) this.plot(xx, yy, index);
      }
    } else {
      this.line(x, y, x + w - 1, y, index);
      this.line(x, y + h - 1, x + w - 1, y + h - 1, index);
      this.line(x, y, x, y + h - 1, index);
      this.line(x + w - 1, y, x + w - 1, y + h - 1, index);
    }
  };
  BasicCanvas.prototype.circle = function (cx, cy, r, index, filled) {
    cx = Math.round(cx); cy = Math.round(cy); r = Math.abs(Math.round(r));
    if (filled) {
      for (var y = cy - r; y <= cy + r; y++) {
        for (var x = cx - r; x <= cx + r; x++) {
          if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r) {
            this.plot(x, y, index);
          }
        }
      }
      return;
    }
    var px = r, py = 0, err = 0;
    while (px >= py) {
      var pts = [[cx + px, cy + py], [cx + py, cy + px], [cx - py, cy + px],
        [cx - px, cy + py], [cx - px, cy - py], [cx - py, cy - px],
        [cx + py, cy - px], [cx + px, cy - py]];
      for (var i = 0; i < pts.length; i++) this.plot(pts[i][0], pts[i][1], index);
      py++;
      if (err <= 0) err += 2 * py + 1;
      if (err > 0) { px--; err -= 2 * px + 1; }
    }
  };
  BasicCanvas.prototype.text = function (x, y, str, index) {
    var s = String(str == null ? '' : str);
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      if (code < 32 || code > 127) code = 63;
      if (!emu.FONT_8X8) break;
      for (var row = 0; row < 8; row++) {
        var byte = emu.FONT_8X8[(code - 32) * 8 + row];
        for (var col = 0; col < 8; col++) {
          if ((byte >> (7 - col)) & 1) {
            this.plot(x + i * 8 + col, y + row, index);
          }
        }
      }
    }
  };
  BasicCanvas.prototype.sprite = function (mem, x, y, tile, palette, flipX, flipY) {
    var pixels = UI.tilePixels(mem, tile);
    var palettes = UI.paletteColors(mem);
    var pal = palettes[4 + ((palette || 0) & 3)] || palettes[0];
    for (var row = 0; row < 8; row++) {
      for (var col = 0; col < 8; col++) {
        var sx = flipX ? 7 - col : col;
        var sy = flipY ? 7 - row : row;
        var v = pixels[sy * 8 + sx];
        if (v === 0) continue;
        this.plot(x + col, y + row, pal[v].index);
      }
    }
  };
  UI.BasicCanvas = BasicCanvas;
  UI.createBasicCanvas = function (w, h) { return new BasicCanvas(w, h); };

  /* ---------------- 迷你 BASIC（emu.BASIC 缺席時的備援） ----------------
   * 支援 PRINT / LET / FOR-NEXT / IF-THEN / GOTO / REM / CLS /
   * COLOR / PLOT / LINE / RECT / CIRCLE / TEXT / BEEP 與簡單運算式。
   * 正式 BASIC 模組存在時不會用到這裡。 */
  UI.fallbackBasicRun = function (src, env) {
    env = env || {};
    var output = [];
    var print = env.print || function (s) { output.push(String(s)); };
    var vars = {};
    var lines = String(src || '').split(/\r?\n/);
    var program = [];
    var labels = {};
    lines.forEach(function (raw) {
      var m = raw.match(/^\s*(\d+)\s+(.*)$/);
      var body = m ? m[2] : raw.trim();
      var num = m ? parseInt(m[1], 10) : null;
      if (num != null) labels[num] = program.length;
      if (body) program.push({ num: num, body: body });
    });

    function evalExpr(expr) {
      var e = String(expr).trim();
      if (/^".*"$/.test(e)) return e.slice(1, -1);
      e = e.replace(/"([^"]*)"/g, function (_, s) {
        return JSON.stringify(s);
      });
      e = e.replace(/\b([A-Za-z_][A-Za-z0-9_]*\$?)\b/g, function (name) {
        var up = name.toUpperCase();
        if (up === 'RND') return 'Math.random()';
        if (up === 'INT') return 'Math.floor';
        if (up === 'ABS') return 'Math.abs';
        if (up === 'SIN') return 'Math.sin';
        if (up === 'COS') return 'Math.cos';
        if (up === 'SQR') return 'Math.sqrt';
        var v = vars[up];
        return v == null ? '0' : (typeof v === 'string' ? JSON.stringify(v) : String(v));
      });
      if (!/^[-+*/%()., 0-9a-zA-Z_"$<>=!&|?:]+$/.test(e)) {
        throw new Error('運算式不合法：' + expr);
      }
      /* eslint-disable-next-line no-new-func */
      return Function('"use strict"; return (' + e + ');')();
    }
    function argsOf(rest) {
      var parts = [], depth = 0, cur = '', inStr = false;
      for (var i = 0; i < rest.length; i++) {
        var ch = rest[i];
        if (ch === '"') inStr = !inStr;
        if (!inStr && ch === '(') depth++;
        if (!inStr && ch === ')') depth--;
        if (!inStr && depth === 0 && (ch === ',' || ch === ';')) {
          parts.push(cur); cur = '';
        } else cur += ch;
      }
      if (cur.trim()) parts.push(cur);
      return parts.map(function (p) { return evalExpr(p); });
    }

    var loops = [];
    var steps = 0;
    var pc = 0;
    try {
      while (pc < program.length) {
        if (++steps > 200000) throw new Error('執行步數超過上限（可能無窮迴圈）');
        var stmt = program[pc].body;
        var upper = stmt.toUpperCase();
        var jump = null;
        if (/^REM\b/.test(upper) || stmt[0] === "'") {
          // 註解
        } else if (/^PRINT\b/.test(upper)) {
          var rest = stmt.slice(5).trim();
          print(rest ? argsOf(rest).join(' ') : '');
        } else if (/^CLS\b/.test(upper)) {
          if (env.cls) env.cls();
        } else if (/^COLOR\b/.test(upper)) {
          if (env.color) env.color(argsOf(stmt.slice(5))[0]);
        } else if (/^PLOT\b/.test(upper)) {
          var pa = argsOf(stmt.slice(4));
          if (env.plot) env.plot(pa[0], pa[1], pa[2]);
        } else if (/^LINE\b/.test(upper)) {
          var la = argsOf(stmt.slice(4));
          if (env.line) env.line(la[0], la[1], la[2], la[3], la[4]);
        } else if (/^RECT\b/.test(upper)) {
          var ra = argsOf(stmt.slice(4));
          if (env.rect) env.rect(ra[0], ra[1], ra[2], ra[3], ra[4], ra[5]);
        } else if (/^CIRCLE\b/.test(upper)) {
          var ca = argsOf(stmt.slice(6));
          if (env.circle) env.circle(ca[0], ca[1], ca[2], ca[3], ca[4]);
        } else if (/^TEXT\b/.test(upper)) {
          var ta = argsOf(stmt.slice(4));
          if (env.text) env.text(ta[0], ta[1], ta[2], ta[3]);
        } else if (/^BEEP\b/.test(upper)) {
          var ba = argsOf(stmt.slice(4));
          if (env.beep) env.beep(ba[0], ba[1]);
        } else if (/^GOTO\b/.test(upper)) {
          jump = parseInt(stmt.slice(4), 10);
        } else if (/^IF\b/.test(upper)) {
          var im = stmt.match(/^IF\s+(.+?)\s+THEN\s+(.+)$/i);
          if (!im) throw new Error('IF 語法錯誤：' + stmt);
          var cond = im[1].replace(/<>/g, '!==').replace(/([^<>!])=([^=])/g, '$1===$2');
          if (evalExpr(cond)) {
            if (/^\d+$/.test(im[2].trim())) jump = parseInt(im[2], 10);
            else program.splice(pc + 1, 0, { num: null, body: im[2].trim() });
          }
        } else if (/^FOR\b/.test(upper)) {
          var fm = stmt.match(/^FOR\s+([A-Za-z_]\w*)\s*=\s*(.+?)\s+TO\s+(.+?)(?:\s+STEP\s+(.+))?$/i);
          if (!fm) throw new Error('FOR 語法錯誤：' + stmt);
          var fv = fm[1].toUpperCase();
          vars[fv] = evalExpr(fm[2]);
          loops.push({
            varName: fv, end: evalExpr(fm[3]),
            step: fm[4] ? evalExpr(fm[4]) : 1, startPc: pc
          });
        } else if (/^NEXT\b/.test(upper)) {
          var loop = loops[loops.length - 1];
          if (!loop) throw new Error('NEXT 沒有對應的 FOR');
          vars[loop.varName] += loop.step;
          var done = loop.step >= 0
            ? vars[loop.varName] > loop.end
            : vars[loop.varName] < loop.end;
          if (done) loops.pop();
          else pc = loop.startPc;
        } else if (/^END\b/.test(upper)) {
          break;
        } else {
          var am = stmt.match(/^(?:LET\s+)?([A-Za-z_]\w*\$?)\s*=\s*(.+)$/i);
          if (!am) throw new Error('無法辨識的敘述：' + stmt);
          vars[am[1].toUpperCase()] = evalExpr(am[2]);
        }
        if (jump != null) {
          if (!(jump in labels)) throw new Error('找不到行號 ' + jump);
          pc = labels[jump];
        } else {
          pc++;
        }
      }
      return { ok: true, output: output.join('\n'), error: null, vars: vars };
    } catch (err) {
      return { ok: false, output: output.join('\n'), error: err.message, vars: vars };
    }
  };

  /* ---------------- 示範主機（createConsole 缺席時的備援） ----------------
   * 實作與正式主機相同的介面子集：mem/read/write/stepFrame/
   * framebuffer/saveState/loadState/breakpoints。畫面用 PPU
   * demoScene（若有）或內建漸層 + 字型繪製，僅供介面驗證。 */
  UI.createFallbackConsole = function (opts) {
    opts = opts || {};
    var mem = new Uint8Array(65536);
    var fb = emu.makeFramebuffer ? emu.makeFramebuffer()
      : new Uint32Array(SCREEN_W * SCREEN_H);
    var cpu = { a: 0, x: 0, y: 0, sp: 0xFD, pc: MEM.ROM_START, p: 0x24, cycles: 0 };
    var con = {
      cpu: cpu, mem: mem, framebuffer: fb, frame: 0,
      breakpoints: new Set(), cart: opts.cart || null,
      joy1: 0, joy2: 0, isFallback: true
    };
    function paintDemo() {
      if (emu.PPU && emu.PPU.demoScene && emu.PPU.create) {
        try {
          if (!con._ppu) con._ppu = emu.PPU.create();
          emu.PPU.demoScene(mem);
          con._ppu.renderFrame(mem, fb);
          return;
        } catch (e) { /* 落到內建繪圖 */ }
      }
      var canvas = new BasicCanvas(SCREEN_W, SCREEN_H);
      canvas.clear(0x01);
      for (var y = 0; y < SCREEN_H; y += 16) {
        canvas.rect(0, y, SCREEN_W, 8, 0x11 + ((y / 16) % 4) * 0x10, true);
      }
      canvas.text(56, 96, 'WHISKYBOSS KC-8', 0x30);
      canvas.text(40, 116, 'NO CART LOADED', 0x27);
      canvas.text(24, 136, 'CPU MODULE PENDING', 0x2A);
      fb.set(canvas.fb);
    }
    con.read = function (addr) { return mem[addr & 0xFFFF]; };
    con.write = function (addr, value) {
      addr &= 0xFFFF;
      if (addr >= 0x8000 && addr < 0xC000) return; // ROM 唯讀
      mem[addr] = value & 0xFF;
    };
    con.loadCart = function (cart) {
      con.cart = cart;
      con.reset();
    };
    con.reset = function () {
      cpu.a = cpu.x = cpu.y = 0;
      cpu.sp = 0xFD;
      cpu.pc = con.cart && con.cart.entry ? con.cart.entry : MEM.ROM_START;
      cpu.p = 0x24;
      cpu.cycles = 0;
      con.frame = 0;
      for (var i = 0; i < mem.length; i++) mem[i] = 0;
      if (con.cart && con.cart.banks && con.cart.banks[0]) {
        mem.set(con.cart.banks[0].subarray(0, 0x4000), MEM.ROM_START);
      }
      if (con.cart && con.cart.pattern) {
        mem.set(con.cart.pattern.subarray(0, 0x1000), MEM.PATTERN_START);
      }
      var pal = (con.cart && con.cart.palette) || emu.DEFAULT_PALRAM || [];
      for (var p = 0; p < Math.min(32, pal.length); p++) {
        mem[MEM.PALRAM_START + p] = pal[p];
      }
      paintDemo();
    };
    con.setJoypad = function (a, b) {
      if (a === 1 || a === 2) { if (a === 1) con.joy1 = b || 0; else con.joy2 = b || 0; }
      else { con.joy1 = a || 0; con.joy2 = b || 0; }
    };
    con.stepInstruction = function () {
      cpu.cycles += 2;
      cpu.pc = (cpu.pc + 1) & 0xFFFF;
      return { cycles: 2 };
    };
    con.stepFrame = function (j1, j2) {
      con.setJoypad(j1, j2);
      con.frame++;
      cpu.cycles += emu.CYCLES_PER_FRAME || 29780;
      paintDemo();
      return {};
    };
    con.saveState = function () {
      return {
        cpu: { a: cpu.a, x: cpu.x, y: cpu.y, sp: cpu.sp, pc: cpu.pc, p: cpu.p, cycles: cpu.cycles },
        mem: new Uint8Array(mem), frame: con.frame
      };
    };
    con.loadState = function (state) {
      if (!state) return false;
      if (state.cpu) {
        cpu.a = state.cpu.a; cpu.x = state.cpu.x; cpu.y = state.cpu.y;
        cpu.sp = state.cpu.sp; cpu.pc = state.cpu.pc; cpu.p = state.cpu.p;
        cpu.cycles = state.cpu.cycles || 0;
      }
      if (state.mem) mem.set(state.mem.subarray ? state.mem.subarray(0, 65536) : state.mem);
      con.frame = state.frame || 0;
      paintDemo();
      return true;
    };
    con.reset();
    return con;
  };

  UI.createConsoleSafe = function (opts) {
    if (emu.createConsole) {
      try { return emu.createConsole(opts || {}); } catch (e) { /* 備援 */ }
    }
    return UI.createFallbackConsole(opts);
  };

  /* 存檔狀態 <-> 可持久化字串（優先用 emu.serializeState） */
  UI.serializeSaveState = function (state) {
    if (emu.serializeState) {
      try { return emu.serializeState(state); } catch (e) { /* fallthrough */ }
    }
    return JSON.stringify(state, function (key, value) {
      if (value instanceof Uint8Array || value instanceof Uint32Array) {
        return { __u8: emu.bytesToBase64
          ? emu.bytesToBase64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
          : Array.prototype.slice.call(value) };
      }
      return value;
    });
  };
  UI.deserializeSaveState = function (text) {
    if (typeof text !== 'string') return text;
    if (emu.deserializeState) {
      try { return emu.deserializeState(text); } catch (e) { /* fallthrough */ }
    }
    return JSON.parse(text, function (key, value) {
      if (value && typeof value === 'object' && typeof value.__u8 === 'string' &&
          emu.base64ToBytes) {
        return emu.base64ToBytes(value.__u8);
      }
      return value;
    });
  };

  UI.DEFAULT_ASM_EXAMPLE = [
    '; KC-8 範例：把畫面塗成藍色並顯示文字',
    '.entry start',
    '',
    'start:',
    '    SEI',
    '    LDX #$FF',
    '    TXS',
    '    LDA #$1E',
    '    STA $F000        ; PPUCTRL：開啟背景',
    'loop:',
    '    JMP loop',
    ''
  ].join('\n');

  UI.DEFAULT_BASIC_EXAMPLE = [
    '10 REM KC-8 BASIC 範例',
    '20 CLS',
    '30 COLOR 0x21',
    '40 FOR I = 0 TO 20',
    '50   CIRCLE 128, 110, I * 4, 0x21 + I, 0',
    '60 NEXT I',
    '70 TEXT 9, 25, "HELLO KC-8", 0',
    '80 PRINT "完成！"',
    ''
  ].join('\n');

  /* ---------------- 輸入影片（TAS 錄影 / 回放） ----------------
   * 每幀記錄 joy1 位元組，RLE 壓縮後可存成 JSON 分享；
   * 回放時逐幀餵給主機，配合相同種子可重現遊玩過程。 */
  function InputMovie() {
    this.frames = [];
    this.recording = false;
    this.playing = false;
    this.playIndex = 0;
    this.title = '';
    this.cartId = null;
  }
  InputMovie.prototype.startRecording = function (meta) {
    meta = meta || {};
    this.frames = [];
    this.recording = true;
    this.playing = false;
    this.title = meta.title || '';
    this.cartId = meta.cartId || null;
    return this;
  };
  InputMovie.prototype.stopRecording = function () {
    this.recording = false;
    return this.frames.length;
  };
  InputMovie.prototype.recordFrame = function (joy) {
    if (!this.recording) return this.frames.length;
    this.frames.push(joy & 0xFF);
    return this.frames.length;
  };
  InputMovie.prototype.startPlayback = function () {
    this.playing = this.frames.length > 0;
    this.playIndex = 0;
    this.recording = false;
    return this.playing;
  };
  InputMovie.prototype.stopPlayback = function () {
    this.playing = false;
    return this.playIndex;
  };
  /* 回放下一幀的輸入；播完回傳 null 並自動停止 */
  InputMovie.prototype.nextJoy = function () {
    if (!this.playing || this.playIndex >= this.frames.length) {
      this.playing = false;
      return null;
    }
    return this.frames[this.playIndex++];
  };
  InputMovie.prototype.progress = function () {
    return {
      index: this.playIndex,
      total: this.frames.length,
      ratio: this.frames.length ? this.playIndex / this.frames.length : 0
    };
  };
  InputMovie.prototype.encode = function () {
    var rle = [];
    for (var i = 0; i < this.frames.length; i++) {
      var joy = this.frames[i];
      var run = 1;
      while (i + run < this.frames.length &&
             this.frames[i + run] === joy && run < 65535) run++;
      rle.push([joy, run]);
      i += run - 1;
    }
    return JSON.stringify({
      magic: 'KMOVIE1',
      title: this.title,
      cartId: this.cartId,
      frames: this.frames.length,
      rle: rle
    });
  };
  InputMovie.decode = function (text) {
    var obj = typeof text === 'string' ? JSON.parse(text) : text;
    if (!obj || obj.magic !== 'KMOVIE1' || !Array.isArray(obj.rle)) {
      throw new Error('不是有效的 .kmovie 輸入影片');
    }
    var movie = new InputMovie();
    movie.title = obj.title || '';
    movie.cartId = obj.cartId || null;
    obj.rle.forEach(function (pair) {
      var joy = pair[0] & 0xFF;
      var run = Math.max(0, Math.min(pair[1] || 0, 1000000));
      for (var i = 0; i < run; i++) movie.frames.push(joy);
    });
    return movie;
  };
  UI.InputMovie = InputMovie;

  /* ---------------- 金手指（每幀 poke） ----------------
   * 格式：$0010=FF 或 0010:255，每行一條，# 開頭為註解。 */
  UI.parseCheats = function (text) {
    var cheats = [];
    var errors = [];
    String(text || '').split(/\r?\n/).forEach(function (raw, idx) {
      var line = raw.trim();
      if (!line || line[0] === '#' || line[0] === ';') return;
      var m = line.match(/^(.+?)\s*[=:]\s*(.+)$/);
      if (!m) {
        errors.push({ line: idx + 1, message: '格式應為 位址=值' });
        return;
      }
      var addr = UI.parseAddr(m[1].trim(), null);
      var value = UI.parseByte(m[2].trim());
      if (addr == null || value == null) {
        errors.push({ line: idx + 1, message: '位址或值無法解析：' + line });
        return;
      }
      cheats.push({ addr: addr, value: value, enabled: true, raw: line });
    });
    return { cheats: cheats, errors: errors };
  };
  UI.applyCheats = function (con, cheats) {
    if (!con || !cheats) return 0;
    var applied = 0;
    cheats.forEach(function (cheat) {
      if (!cheat.enabled) return;
      try {
        if (con.write) con.write(cheat.addr, cheat.value);
        else if (con.mem) con.mem[cheat.addr] = cheat.value;
        applied++;
      } catch (e) { /* ignore */ }
    });
    return applied;
  };

  /* ---------------- 記憶體搜尋 ---------------- */
  UI.parseBytePattern = function (text) {
    var parts = String(text || '').trim().split(/[\s,]+/).filter(Boolean);
    var bytes = [];
    for (var i = 0; i < parts.length; i++) {
      if (parts[i] === '??' || parts[i] === '*') { bytes.push(null); continue; }
      var token = parts[i].replace(/^\$/, '').replace(/^0x/i, '');
      var v = /^[0-9a-fA-F]{1,2}$/.test(token) ? parseInt(token, 16) : null;
      if (v == null) return null;
      bytes.push(v);
    }
    return bytes.length ? bytes : null;
  };
  UI.searchMemory = function (readFn, pattern, startAddr, endAddr, limit) {
    var hits = [];
    if (!pattern || !pattern.length) return hits;
    startAddr = startAddr || 0;
    endAddr = endAddr == null ? 0xFFFF : endAddr;
    limit = limit || 64;
    for (var addr = startAddr; addr <= endAddr - pattern.length + 1; addr++) {
      var match = true;
      for (var i = 0; i < pattern.length; i++) {
        if (pattern[i] != null &&
            readByte(readFn, addr + i) !== pattern[i]) {
          match = false;
          break;
        }
      }
      if (match) {
        hits.push(addr);
        if (hits.length >= limit) break;
      }
    }
    return hits;
  };
  /* 數值變化搜尋：找出與上一份快照相比符合條件的位址（找血量用） */
  UI.diffMemory = function (before, after, mode, limit) {
    var hits = [];
    limit = limit || 256;
    var n = Math.min(before.length, after.length);
    for (var addr = 0; addr < n && hits.length < limit; addr++) {
      var b = before[addr], a = after[addr];
      var ok = mode === 'changed' ? a !== b
        : mode === 'increased' ? a > b
        : mode === 'decreased' ? a < b
        : mode === 'same' ? a === b
        : false;
      if (ok) hits.push({ addr: addr, before: b, after: a });
    }
    return hits;
  };

  /* ---------------- 卡帶資訊 ---------------- */
  UI.cartInfo = function (cart) {
    if (!cart) return null;
    var bankBytes = 0;
    (cart.banks || []).forEach(function (bank) {
      bankBytes += bank.length || 0;
    });
    return {
      title: cart.title || '未命名卡帶',
      author: cart.author || 'WhiskyBoss',
      desc: cart.desc || '',
      version: cart.version || 1,
      banks: (cart.banks || []).length,
      romKB: Math.round(bankBytes / 1024),
      entry: cart.entry != null ? cart.entry : MEM.ROM_START,
      nmi: cart.nmi || 0,
      irq: cart.irq || 0,
      hasPattern: !!cart.pattern,
      hasPalette: !!cart.palette,
      checksumOk: cart.checksumOk
    };
  };
  UI.formatCartInfo = function (cart) {
    var info = UI.cartInfo(cart);
    if (!info) return '未插入卡帶';
    var lines = [
      info.title + '（' + info.author + '，v' + info.version + '）',
      'ROM ' + info.banks + ' bank / ' + info.romKB + 'KB',
      '進入點 ' + UI.hex16(info.entry) +
        (info.nmi ? '・NMI ' + UI.hex16(info.nmi) : '') +
        (info.irq ? '・IRQ ' + UI.hex16(info.irq) : ''),
      'Pattern ' + (info.hasPattern ? '有' : '無') +
        '・色盤 ' + (info.hasPalette ? '自訂' : '預設')
    ];
    if (info.desc) lines.push(info.desc);
    if (info.checksumOk === false) lines.push('⚠️ 檢查碼不符');
    return lines.join('\n');
  };

  /* ---------------- BASIC 行號重編 ---------------- */
  UI.renumberBasic = function (src, start, step) {
    start = start || 10;
    step = step || 10;
    var lines = String(src || '').split(/\r?\n/);
    var mapping = {};
    var numbered = [];
    var next = start;
    lines.forEach(function (raw) {
      var m = raw.match(/^\s*(\d+)\s+(.*)$/);
      if (m) {
        mapping[m[1]] = next;
        numbered.push({ num: next, body: m[2] });
        next += step;
      } else if (raw.trim()) {
        numbered.push({ num: next, body: raw.trim() });
        next += step;
      }
    });
    return numbered.map(function (line) {
      var body = line.body.replace(/\b(GOTO|GOSUB|THEN)\s+(\d+)\b/gi,
        function (whole, kw, target) {
          return kw + ' ' + (mapping[target] != null ? mapping[target] : target);
        });
      return line.num + ' ' + body;
    }).join('\n') + '\n';
  };

  /* ---------------- 組譯碼格式化 ----------------
   * 標籤靠左、指令縮排、註解對齊到固定欄位（不改語意）。 */
  UI.formatAsm = function (src) {
    return String(src || '').split(/\r?\n/).map(function (raw) {
      var line = raw.replace(/\t/g, '    ');
      var commentIdx = line.indexOf(';');
      var code = commentIdx >= 0 ? line.slice(0, commentIdx) : line;
      var comment = commentIdx >= 0 ? line.slice(commentIdx).trim() : '';
      var trimmed = code.trim();
      if (!trimmed) return comment ? '    ' + comment : '';
      var isLabel = /^[A-Za-z_][\w.]*:/.test(trimmed);
      var isDirective = trimmed[0] === '.';
      var body = (isLabel || isDirective) ? trimmed : '    ' + trimmed;
      if (comment) {
        var pad = Math.max(2, 32 - body.length);
        body += new Array(pad + 1).join(' ') + comment;
      }
      return body;
    }).join('\n');
  };

  /* ---------------- 圖磚 / 色盤工具 ---------------- */
  UI.tileToAscii = function (mem, tile) {
    var pixels = UI.tilePixels(mem, tile);
    var chars = ['.', '1', '2', '3'];
    var rows = [];
    for (var y = 0; y < 8; y++) {
      var row = '';
      for (var x = 0; x < 8; x++) row += chars[pixels[y * 8 + x]];
      rows.push(row);
    }
    return rows.join('\n');
  };
  UI.nearestMasterColor = function (r, g, b) {
    var palette = emu.MASTER_PALETTE || [];
    var best = 0, bestDist = Infinity;
    for (var i = 0; i < palette.length; i++) {
      var rgb = palette[i];
      var dr = r - ((rgb >> 16) & 0xFF);
      var dg = g - ((rgb >> 8) & 0xFF);
      var db = b - (rgb & 0xFF);
      var dist = dr * dr + dg * dg + db * db;
      if (dist < bestDist) { bestDist = dist; best = i; }
    }
    return best;
  };
  UI.masterPaletteGrid = function () {
    var rows = [];
    for (var r = 0; r < 4; r++) {
      var row = [];
      for (var c = 0; c < 16; c++) {
        var index = r * 16 + c;
        row.push({
          index: index,
          css: emu.colorToCss ? emu.colorToCss(index) : '#000'
        });
      }
      rows.push(row);
    }
    return rows;
  };

  /* ---------------- 存檔槽摘要 / 時間格式 ---------------- */
  UI.formatTimestamp = function (ts) {
    if (!ts) return '—';
    var d = new Date(ts);
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '/' + pad(d.getMonth() + 1) + '/' +
      pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  };
  UI.formatDuration = function (frames) {
    var seconds = Math.floor((frames || 0) / 60);
    var m = Math.floor(seconds / 60);
    var s = seconds % 60;
    return m + ':' + String(s).padStart(2, '0');
  };
  UI.inputDisplayRow = function (history, width) {
    /* 把最近輸入歷史壓成一列位元遮罩，供輸入顯示條繪製 */
    var out = [];
    var start = Math.max(0, history.length - (width || 120));
    for (var i = start; i < history.length; i++) out.push(history[i] & 0xFF);
    return out;
  };

  /* ============================================================
   * 以下為 DOM 介面（無 document 時不執行）
   * ============================================================ */
  if (typeof document === 'undefined') {
    if (typeof module !== 'undefined' && module.exports) module.exports = UI;
    return;
  }

  /* ---------------- KOS 服務防禦包裝 ---------------- */
  function sGet(key, fallback) {
    try {
      if (KOS.storage && KOS.storage.get) return KOS.storage.get(key, fallback);
    } catch (e) { /* ignore */ }
    return fallback;
  }
  function sSet(key, value) {
    try {
      if (KOS.storage && KOS.storage.set) return KOS.storage.set(key, value);
    } catch (e) { /* ignore */ }
    return false;
  }
  function sRemove(key) {
    try {
      if (KOS.storage && KOS.storage.remove) KOS.storage.remove(key);
    } catch (e) { /* ignore */ }
  }
  function notify(title, body) {
    try { if (KOS.notify) KOS.notify(title, body, '🕹️'); } catch (e) { /* ignore */ }
  }
  function fs() { return KOS.fs || null; }
  function fsExists(path) {
    try { return !!(fs() && fs().exists(path)); } catch (e) { return false; }
  }
  function fsList(path) {
    try { return (fs() && fs().list(path)) || []; } catch (e) { return []; }
  }
  function fsRead(path) { return fs().read(path); }
  function fsWrite(path, content) { return fs().write(path, content); }
  function ensureDir(path) {
    var f = fs();
    if (!f) return false;
    try {
      if (!f.exists(path)) f.mkdir(path, true);
      return true;
    } catch (e) {
      try { f.mkdir(path); return true; } catch (e2) { return fsExists(path); }
    }
  }
  function homeDir() {
    return (fs() && fs().HOME) || '/home/user';
  }
  function gamesDir() { return homeDir() + '/Games'; }
  function baseName(path) {
    var p = String(path || '').replace(/\/+$/, '');
    var i = p.lastIndexOf('/');
    return i >= 0 ? p.slice(i + 1) : p;
  }
  function dirName(path) {
    var p = String(path || '').replace(/\/+$/, '');
    var i = p.lastIndexOf('/');
    return i <= 0 ? '/' : p.slice(0, i);
  }
  function joinPath(dir, name) {
    return (dir === '/' ? '' : dir.replace(/\/+$/, '')) + '/' + name;
  }

  /* 首次開啟時把內建遊戲原始碼種進 ~/Games（只做一次） */
  function seedGamesFolder() {
    try {
      if (!fs() || !emu.GAMES || !emu.GAMES.length) return;
      if (sGet('emu:seeded', false)) return;
      ensureDir(gamesDir());
      emu.GAMES.forEach(function (game) {
        if (!game || !game.source) return;
        var name = UI.safeFileName(game.id || game.title, 'kasm');
        var path = joinPath(gamesDir(), name);
        if (!fsExists(path)) {
          try { fsWrite(path, game.source); } catch (e) { /* ignore */ }
        }
      });
      sSet('emu:seeded', true);
    } catch (e) { /* 種子失敗不阻擋開啟 */ }
  }

  /* ---------------- DOM 小工具 ---------------- */
  function el(tag, cls, text, parent) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    if (parent) parent.appendChild(node);
    return node;
  }
  function btn(label, cls, parent, onClick, title) {
    var b = el('button', 'emu-btn ' + (cls || ''), label, parent);
    b.type = 'button';
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function labeled(parent, labelText, control) {
    var wrap = el('label', 'emu-field', null, parent);
    el('span', 'emu-field-label', labelText, wrap);
    wrap.appendChild(control);
    return wrap;
  }
  function textInput(cls, value, placeholder) {
    var input = el('input', 'emu-input ' + (cls || ''));
    input.type = 'text';
    if (value != null) input.value = value;
    if (placeholder) input.placeholder = placeholder;
    input.spellcheck = false;
    return input;
  }
  function selectBox(cls, options, value) {
    var sel = el('select', 'emu-select ' + (cls || ''));
    options.forEach(function (opt) {
      var o = el('option', null, opt.label, sel);
      o.value = String(opt.value);
      if (String(opt.value) === String(value)) o.selected = true;
    });
    return sel;
  }
  function checkBox(labelText, checked, onChange) {
    var wrap = el('label', 'emu-check');
    var box = el('input', null, null, wrap);
    box.type = 'checkbox';
    box.checked = !!checked;
    el('span', null, labelText, wrap);
    if (onChange) {
      box.addEventListener('change', function () { onChange(box.checked); });
    }
    wrap.box = box;
    return wrap;
  }
  function section(parent, title) {
    var sec = el('section', 'emu-section', null, parent);
    if (title) el('h3', 'emu-section-title', title, sec);
    return sec;
  }
  function isFormTarget(target) {
    if (!target) return false;
    var tag = (target.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' ||
      target.isContentEditable;
  }

  /* ============================================================
   * 應用程式本體：每個視窗一個獨立實例
   * ============================================================ */
  var instanceSeq = 0;

  function createInstance(args, win) {
    args = args || {};
    instanceSeq++;
    var settings = UI.normalizeSettings(sGet('emu:settings', null));
    var state = {
      id: instanceSeq,
      win: win,
      settings: settings,
      con: null,
      cart: null,
      cartId: null,
      cartTitle: '未插入卡帶',
      symbols: {},
      power: true,
      paused: false,
      speed: settings.speed,
      joyKeys: 0,        // 鍵盤
      joyTouch: 0,       // 觸控
      joyPad: 0,         // 實體手把
      joy2: 0,
      rewinding: false,
      rewind: new RewindBuffer(600),
      fps: new FpsCounter(1000),
      rafId: null,
      lastTs: 0,
      accumulator: 0,
      frameCount: 0,
      apu: null,
      audioOut: null,
      audioStarted: false,
      trackerPlayer: null,
      trackerSong: null,
      trackerPlaying: false,
      channelMutes: [false, false, false, false],
      breakpoints: new Set(),
      watches: [],
      memAddr: 0x0000,
      memFollowPc: false,
      disasmAddr: null,
      editorHandle: null,
      editorMounted: false,
      basicCanvas: new BasicCanvas(SCREEN_W, SCREEN_H),
      basicRunning: false,
      asmResult: null,
      asmPath: null,
      basicPath: null,
      remapTarget: null,
      closed: false,
      listeners: [],
      timers: [],
      tab: settings.tab || 'console',
      lastDebugRefresh: 0,
      lastTrackerRefresh: 0,
      gamepadName: null,
      cheats: [],
      movie: new InputMovie(),
      inputHistory: [],
      memSnapshot: null
    };

    function persistSettings() {
      settings.volume = state.volume;
      settings.muted = state.muted;
      settings.speed = state.speed;
      settings.lastCartId = state.cartId;
      settings.tab = state.tab;
      sSet('emu:settings', settings);
    }
    state.volume = settings.volume;
    state.muted = settings.muted;
    state.persistSettings = persistSettings;

    function on(target, type, fn, opts) {
      target.addEventListener(type, fn, opts);
      state.listeners.push({ target: target, type: type, fn: fn, opts: opts });
    }
    state.on = on;

    /* ---------- 版面骨架 ---------- */
    var root = el('div', 'emu-root');
    root.tabIndex = 0;
    if (win && win.body) win.body.appendChild(root);

    var header = el('div', 'emu-header', null, root);
    var logo = el('div', 'emu-logo', null, header);
    el('span', 'emu-logo-mark', 'KC-8', logo);
    el('span', 'emu-logo-text', 'WhiskyBoss 主機', logo);
    var headerStatus = el('div', 'emu-header-status', '就緒', header);
    var headerFps = el('div', 'emu-header-fps', '— FPS', header);

    var tabBar = el('div', 'emu-tabs', null, root);
    var tabDefs = [
      { id: 'console', label: '🕹️ 主機' },
      { id: 'debug', label: '🐞 除錯器' },
      { id: 'asm', label: '⌨️ 組譯器' },
      { id: 'basic', label: '🔤 BASIC' },
      { id: 'editor', label: '🎨 編輯器' },
      { id: 'music', label: '🎵 音樂' }
    ];
    var tabButtons = {};
    var panes = {};
    tabDefs.forEach(function (def) {
      var b = btn(def.label, 'emu-tab', tabBar, function () { switchTab(def.id); });
      b.dataset.tab = def.id;
      tabButtons[def.id] = b;
    });
    var paneWrap = el('div', 'emu-panes', null, root);
    tabDefs.forEach(function (def) {
      panes[def.id] = el('div', 'emu-pane emu-pane-' + def.id, null, paneWrap);
    });

    var statusBar = el('div', 'emu-statusbar', null, root);
    var statusText = el('span', 'emu-status-text', '歡迎來到 WhiskyBoss 主機 KC-8', statusBar);
    var statusRight = el('span', 'emu-status-right', '', statusBar);

    function setStatus(text) { statusText.textContent = text; }
    function setHeaderStatus(text) { headerStatus.textContent = text; }
    state.setStatus = setStatus;

    function switchTab(id) {
      state.tab = id;
      tabDefs.forEach(function (def) {
        tabButtons[def.id].classList.toggle('emu-tab-active', def.id === id);
        panes[def.id].classList.toggle('emu-pane-active', def.id === id);
      });
      if (id === 'debug') refreshDebugger(true);
      if (id === 'editor') mountEditorTab();
      if (id === 'music') refreshTrackerGrid(true);
      persistSettings();
    }
    state.switchTab = switchTab;

    /* ---------- 通用檔案對話框（VFS） ---------- */
    var modal = el('div', 'emu-modal-backdrop emu-hidden', null, root);
    var modalBox = el('div', 'emu-modal', null, modal);
    var modalTitle = el('div', 'emu-modal-title', '開啟檔案', modalBox);
    var modalPath = el('div', 'emu-modal-path', '', modalBox);
    var modalList = el('div', 'emu-modal-list', null, modalBox);
    var modalNameRow = el('div', 'emu-modal-namerow', null, modalBox);
    var modalName = textInput('emu-modal-name', '', '檔名');
    modalNameRow.appendChild(modalName);
    var modalActions = el('div', 'emu-modal-actions', null, modalBox);
    var modalState = null;

    function closeModal() {
      modal.classList.add('emu-hidden');
      modalState = null;
      root.focus();
    }
    function renderModalList() {
      modalList.innerHTML = '';
      modalPath.textContent = modalState.dir;
      var parent = dirName(modalState.dir);
      if (parent !== modalState.dir) {
        var up = btn('⬆ 上一層（' + parent + '）', 'emu-modal-item', modalList,
          function () { modalState.dir = parent; renderModalList(); });
        up.classList.add('emu-modal-dir');
      }
      if (!fs()) {
        el('div', 'emu-empty', '虛擬檔案系統不可用', modalList);
        return;
      }
      var entries = fsList(modalState.dir);
      var shown = 0;
      entries.forEach(function (entry) {
        var isDir = entry.type === 'dir';
        if (!isDir && modalState.exts && modalState.exts.length) {
          var ext = entry.name.split('.').pop().toLowerCase();
          if (modalState.exts.indexOf(ext) < 0) return;
        }
        shown++;
        var item = btn((isDir ? '📁 ' : '📄 ') + entry.name,
          'emu-modal-item' + (isDir ? ' emu-modal-dir' : ''), modalList,
          function () {
            if (isDir) {
              modalState.dir = entry.path;
              renderModalList();
            } else if (modalState.mode === 'open') {
              var cb = modalState.onPick;
              closeModal();
              if (cb) cb(entry.path);
            } else {
              modalName.value = entry.name;
            }
          });
        if (!isDir && entry.size != null) {
          el('span', 'emu-modal-size',
            entry.size >= 1024 ? (entry.size / 1024).toFixed(1) + ' KB'
              : entry.size + ' B', item);
        }
      });
      if (!shown) {
        el('div', 'emu-empty', '此資料夾沒有符合的檔案', modalList);
      }
    }
    function openFileDialog(opts) {
      opts = opts || {};
      if (!fs()) {
        setStatus('虛擬檔案系統不可用，無法開啟檔案');
        notify('WhiskyBoss 主機', '虛擬檔案系統不可用');
        return;
      }
      modalState = {
        mode: opts.mode || 'open',
        dir: opts.dir && fsExists(opts.dir) ? opts.dir
          : (fsExists(gamesDir()) ? gamesDir() : homeDir()),
        exts: opts.exts || null,
        onPick: opts.onPick || null
      };
      modalTitle.textContent = opts.title ||
        (modalState.mode === 'save' ? '儲存檔案' : '開啟檔案');
      modalNameRow.style.display = modalState.mode === 'save' ? '' : 'none';
      modalName.value = opts.initialName || '';
      modalActions.innerHTML = '';
      if (modalState.mode === 'save') {
        btn('💾 儲存', 'emu-btn-primary', modalActions, function () {
          var name = modalName.value.trim();
          if (!name) { setStatus('請輸入檔名'); return; }
          var path = joinPath(modalState.dir, name);
          var cb = modalState.onPick;
          closeModal();
          if (cb) cb(path);
        });
      }
      btn('取消', '', modalActions, closeModal);
      modal.classList.remove('emu-hidden');
      renderModalList();
      if (modalState.mode === 'save') modalName.focus();
    }
    modal.addEventListener('click', function (ev) {
      if (ev.target === modal) closeModal();
    });
    state.openFileDialog = openFileDialog;

    function saveTextToVfs(path, content, okMessage) {
      try {
        ensureDir(dirName(path));
        fsWrite(path, content);
        setStatus(okMessage || ('已儲存 ' + path));
        notify('WhiskyBoss 主機', '已儲存 ' + baseName(path));
        return true;
      } catch (err) {
        setStatus('儲存失敗：' + err.message);
        return false;
      }
    }
    state.saveTextToVfs = saveTextToVfs;

    function downloadBlob(blob, filename) {
      try {
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
        return true;
      } catch (e) { return false; }
    }
    state.downloadBlob = downloadBlob;

    /* ============================================================
     * 分頁 1：主機
     * ============================================================ */
    var consolePane = panes.console;
    var consoleLayout = el('div', 'emu-console-layout', null, consolePane);
    var screenColumn = el('div', 'emu-screen-column', null, consoleLayout);
    var sideColumn = el('div', 'emu-side-column', null, consoleLayout);

    var screenFrame = el('div', 'emu-screen-frame', null, screenColumn);
    var screenWrap = el('div', 'emu-screen-wrap', null, screenFrame);
    var screenCanvas = el('canvas', 'emu-screen', null, screenWrap);
    screenCanvas.width = SCREEN_W;
    screenCanvas.height = SCREEN_H;
    var overlayScan = el('div', 'emu-crt emu-crt-scanlines', null, screenWrap);
    var overlayGrille = el('div', 'emu-crt emu-crt-grille', null, screenWrap);
    var overlayVignette = el('div', 'emu-crt emu-crt-vignette', null, screenWrap);
    var overlayFlicker = el('div', 'emu-crt emu-crt-flicker', null, screenWrap);
    var powerOverlay = el('div', 'emu-power-overlay emu-hidden', null, screenWrap);
    el('div', 'emu-power-text', '電源關閉', powerOverlay);
    el('div', 'emu-power-sub', '按下電源鍵開機', powerOverlay);
    var pausedBadge = el('div', 'emu-paused-badge emu-hidden', '⏸ 已暫停', screenWrap);
    var rewindBadge = el('div', 'emu-rewind-badge emu-hidden', '⏪ 倒轉中', screenWrap);
    var screenCtx = screenCanvas.getContext('2d');
    var screenImage = screenCtx.createImageData(SCREEN_W, SCREEN_H);
    var screenWords = new Uint32Array(screenImage.data.buffer);

    var transport = el('div', 'emu-transport', null, screenColumn);
    var powerBtn = btn('⏻ 電源', 'emu-btn-power emu-on', transport, function () {
      setPower(!state.power);
    }, '開 / 關電源');
    var resetBtn = btn('↺ 重置', '', transport, function () {
      resetConsole();
    }, '重置主機');
    var pauseBtn = btn('⏸ 暫停', '', transport, function () {
      setPaused(!state.paused);
    }, '暫停 / 繼續（P）');
    btn('⏭ 單幀', '', transport, function () {
      setPaused(true);
      stepOneFrame();
      renderScreen();
      refreshDebugger(true);
    }, '前進一幀');
    var rewindBtn = btn('⏪ 倒轉', '', transport, null, '按住倒轉（R）');
    btn('📸 截圖', '', transport, takeScreenshot, '下載 PNG 截圖');
    btn('⛶ 放大', '', transport, toggleBigScreen, '放大畫面（F）');

    var screenInfo = el('div', 'emu-screen-info', null, screenColumn);
    var cartLabel = el('span', 'emu-cart-label', '未插入卡帶', screenInfo);
    var frameLabel = el('span', 'emu-frame-label', '幀 0', screenInfo);
    var joyLabel = el('span', 'emu-joy-label', '手把：—', screenInfo);

    /* 觸控控制（小螢幕顯示，CSS 控制） */
    var touchPad = el('div', 'emu-touchpad', null, screenColumn);
    var dpad = el('div', 'emu-dpad', null, touchPad);
    var touchMid = el('div', 'emu-touch-mid', null, touchPad);
    var abPad = el('div', 'emu-abpad', null, touchPad);
    function touchButton(parent, label, bit, cls) {
      var b = btn(label, 'emu-touch-btn ' + (cls || ''), parent, null);
      var press = function (ev) {
        ev.preventDefault();
        state.joyTouch |= bit;
        b.classList.add('emu-touch-active');
        ensureAudio();
      };
      var release = function (ev) {
        ev.preventDefault();
        state.joyTouch &= ~bit;
        b.classList.remove('emu-touch-active');
      };
      b.addEventListener('pointerdown', press);
      b.addEventListener('pointerup', release);
      b.addEventListener('pointerleave', release);
      b.addEventListener('pointercancel', release);
      b.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
      return b;
    }
    el('div', 'emu-dpad-cell', null, dpad);
    touchButton(dpad, '▲', JOY.UP, 'emu-dpad-up');
    el('div', 'emu-dpad-cell', null, dpad);
    touchButton(dpad, '◀', JOY.LEFT, 'emu-dpad-left');
    el('div', 'emu-dpad-center', '✚', dpad);
    touchButton(dpad, '▶', JOY.RIGHT, 'emu-dpad-right');
    el('div', 'emu-dpad-cell', null, dpad);
    touchButton(dpad, '▼', JOY.DOWN, 'emu-dpad-down');
    el('div', 'emu-dpad-cell', null, dpad);
    touchButton(touchMid, 'Select', JOY.SELECT, 'emu-touch-small');
    touchButton(touchMid, 'Start', JOY.START, 'emu-touch-small');
    touchButton(abPad, 'B', JOY.B, 'emu-touch-b');
    touchButton(abPad, 'A', JOY.A, 'emu-touch-a');
    ['pointerdown', 'pointerup', 'pointerleave', 'pointercancel'].forEach(function (type) {
      rewindBtn.addEventListener(type, function (ev) {
        ev.preventDefault();
        setRewinding(type === 'pointerdown');
      });
    });

    /* ---- 側欄：卡帶庫 ---- */
    var libSection = section(sideColumn, '💾 卡帶庫');
    var libList = el('div', 'emu-cart-list', null, libSection);
    var libActions = el('div', 'emu-row', null, libSection);
    btn('📂 從檔案載入…', '', libActions, function () {
      openFileDialog({
        title: '載入卡帶（.kcart）', exts: ['kcart', 'json'],
        onPick: function (path) { loadCartFromPath(path); }
      });
    });
    btn('💾 儲存目前卡帶', '', libActions, function () {
      if (!state.cart) { setStatus('目前沒有卡帶可儲存'); return; }
      openFileDialog({
        mode: 'save', title: '儲存卡帶',
        initialName: UI.safeFileName(state.cartTitle, 'kcart'),
        onPick: function (path) {
          try {
            var text = emu.packCart ? emu.packCart(state.cart)
              : JSON.stringify(state.cart);
            saveTextToVfs(path, text, '卡帶已儲存到 ' + path);
          } catch (err) {
            setStatus('打包卡帶失敗：' + err.message);
          }
        }
      });
    });
    btn('⏏ 退出卡帶', '', libActions, function () { ejectCart(); });

    function renderLibrary() {
      libList.innerHTML = '';
      var games = emu.GAMES || [];
      if (!games.length) {
        el('div', 'emu-empty',
          '內建遊戲模組尚未載入；可從檔案載入 .kcart，或到組譯器自己寫一款。',
          libList);
        return;
      }
      games.forEach(function (game) {
        var item = el('div', 'emu-cart-item', null, libList);
        if (state.cartId === game.id) item.classList.add('emu-cart-active');
        var main = el('div', 'emu-cart-main', null, item);
        el('div', 'emu-cart-title', game.title || game.id, main);
        if (game.desc) el('div', 'emu-cart-desc', game.desc, main);
        var meta = [];
        if (game.author) meta.push('作者：' + game.author);
        if (game.controls) meta.push('操作：' + game.controls);
        if (meta.length) el('div', 'emu-cart-meta', meta.join('　'), main);
        btn('▶ 遊玩', 'emu-btn-primary emu-cart-play', item, function () {
          loadGame(game);
        });
        if (game.source) {
          btn('原始碼', 'emu-btn-ghost', item, function () {
            asmEditor.value = game.source;
            state.asmPath = null;
            updateLineNumbers();
            switchTab('asm');
            setStatus('已載入「' + (game.title || game.id) + '」原始碼到組譯器');
          });
        }
      });
    }

    /* ---- 側欄：顯示與聲音 ---- */
    var avSection = section(sideColumn, '📺 顯示與聲音');
    var crt = settings.crt;
    function applyCrt() {
      overlayScan.style.display = crt.enabled && crt.scanlines ? '' : 'none';
      overlayGrille.style.display = crt.enabled && crt.grille ? '' : 'none';
      overlayVignette.style.display = crt.enabled && crt.vignette ? '' : 'none';
      overlayFlicker.style.display = crt.enabled && crt.flicker ? '' : 'none';
      screenWrap.classList.toggle('emu-crt-barrel', crt.enabled && crt.barrel);
      settings.crt = crt;
      persistSettings();
    }
    var crtRow = el('div', 'emu-check-row', null, avSection);
    crtRow.appendChild(checkBox('CRT 效果', crt.enabled, function (v) {
      crt.enabled = v; applyCrt();
    }));
    crtRow.appendChild(checkBox('掃描線', crt.scanlines, function (v) {
      crt.scanlines = v; applyCrt();
    }));
    crtRow.appendChild(checkBox('光柵格', crt.grille, function (v) {
      crt.grille = v; applyCrt();
    }));
    crtRow.appendChild(checkBox('暗角', crt.vignette, function (v) {
      crt.vignette = v; applyCrt();
    }));
    crtRow.appendChild(checkBox('弧面', crt.barrel, function (v) {
      crt.barrel = v; applyCrt();
    }));
    crtRow.appendChild(checkBox('閃爍', crt.flicker, function (v) {
      crt.flicker = v; applyCrt();
    }));

    var speedRow = el('div', 'emu-row', null, avSection);
    el('span', 'emu-field-label', '速度', speedRow);
    var speedButtons = {};
    UI.SPEEDS.forEach(function (sp) {
      var b = btn(sp.label, 'emu-speed-btn', speedRow, function () {
        setSpeed(sp.value);
      });
      speedButtons[String(sp.value)] = b;
    });
    function setSpeed(value) {
      state.speed = value;
      state.accumulator = 0;
      Object.keys(speedButtons).forEach(function (k) {
        speedButtons[k].classList.toggle('emu-speed-active', k === String(value));
      });
      persistSettings();
      setStatus('速度：' + (value === 'turbo' ? 'Turbo' : value + '×'));
    }

    var volumeRow = el('div', 'emu-row', null, avSection);
    el('span', 'emu-field-label', '音量', volumeRow);
    var volumeSlider = el('input', 'emu-slider', null, volumeRow);
    volumeSlider.type = 'range';
    volumeSlider.min = '0';
    volumeSlider.max = '100';
    volumeSlider.value = String(Math.round(state.volume * 100));
    var muteBtn = btn(state.muted ? '🔇' : '🔊', 'emu-btn-ghost', volumeRow,
      function () { setMuted(!state.muted); }, '靜音（M）');
    volumeSlider.addEventListener('input', function () {
      state.volume = clamp(Number(volumeSlider.value) / 100, 0, 1);
      applyVolume();
      persistSettings();
    });
    function setMuted(muted) {
      state.muted = muted;
      muteBtn.textContent = muted ? '🔇' : '🔊';
      applyVolume();
      persistSettings();
    }
    function applyVolume() {
      var v = state.muted ? 0 : state.volume;
      try {
        if (state.audioOut && state.audioOut.setVolume) {
          state.audioOut.setVolume(v);
        }
      } catch (e) { /* ignore */ }
      try {
        if (state.apu && state.apu.setMasterVolume) {
          state.apu.setMasterVolume(1);
        }
        if (state.apu && state.apu.setMuted) state.apu.setMuted(state.muted);
      } catch (e2) { /* ignore */ }
    }

    /* ---- 側欄：存檔槽 ---- */
    var slotSection = section(sideColumn, '💿 即時存檔（4 槽）');
    var slotGrid = el('div', 'emu-slot-grid', null, slotSection);
    var slotLabels = [];
    for (var slotIdx = 1; slotIdx <= 4; slotIdx++) {
      (function (slot) {
        var cell = el('div', 'emu-slot', null, slotGrid);
        el('div', 'emu-slot-title', '槽 ' + slot, cell);
        var label = el('div', 'emu-slot-label', '（空）', cell);
        slotLabels[slot] = label;
        var row = el('div', 'emu-row emu-row-tight', null, cell);
        btn('存', '', row, function () { saveSlot(slot); });
        btn('讀', '', row, function () { loadSlot(slot); });
        btn('刪', 'emu-btn-ghost', row, function () {
          sRemove(UI.slotKey(state.cartId || state.cartTitle, slot));
          refreshSlots();
          setStatus('已刪除存檔槽 ' + slot);
        });
      })(slotIdx);
    }
    el('div', 'emu-hint',
      '快捷鍵：F5–F8 存檔、Shift+F5–F8 讀檔。存檔依卡帶分開保存。', slotSection);

    function refreshSlots() {
      for (var slot = 1; slot <= 4; slot++) {
        var raw = sGet(UI.slotKey(state.cartId || state.cartTitle, slot), null);
        if (raw && raw.ts) {
          var d = new Date(raw.ts);
          slotLabels[slot].textContent =
            (d.getMonth() + 1) + '/' + d.getDate() + ' ' +
            String(d.getHours()).padStart(2, '0') + ':' +
            String(d.getMinutes()).padStart(2, '0') +
            '・幀 ' + (raw.frame || 0);
        } else {
          slotLabels[slot].textContent = '（空）';
        }
      }
    }
    function saveSlot(slot) {
      if (!state.con || !state.con.saveState) {
        setStatus('主機不支援即時存檔');
        return;
      }
      try {
        var snapshot = state.con.saveState();
        var ok = sSet(UI.slotKey(state.cartId || state.cartTitle, slot), {
          ts: Date.now(),
          frame: state.con.frame || state.frameCount,
          cartTitle: state.cartTitle,
          state: UI.serializeSaveState(snapshot)
        });
        refreshSlots();
        setStatus(ok === false ? '存檔失敗（儲存空間不足？）'
          : '已存到槽 ' + slot + '（幀 ' + (state.con.frame || 0) + '）');
      } catch (err) {
        setStatus('存檔失敗：' + err.message);
      }
    }
    function loadSlot(slot) {
      var raw = sGet(UI.slotKey(state.cartId || state.cartTitle, slot), null);
      if (!raw || !raw.state) {
        setStatus('存檔槽 ' + slot + ' 是空的');
        return;
      }
      try {
        var snapshot = UI.deserializeSaveState(raw.state);
        if (state.con && state.con.loadState) state.con.loadState(snapshot);
        state.rewind.clear();
        renderScreen();
        refreshDebugger(true);
        setStatus('已讀取存檔槽 ' + slot);
      } catch (err) {
        setStatus('讀檔失敗：' + err.message);
      }
    }

    /* ---- 側欄：操作說明與按鍵重綁 ---- */
    var ctrlSection = section(sideColumn, '🎮 操作');
    el('div', 'emu-hint',
      '方向鍵 / WASD 移動，Z = A，X = B，Enter = Start，Shift = Select。' +
      'P 暫停、R 按住倒轉、F 放大、M 靜音。支援實體手把（標準對應）。',
      ctrlSection);
    var padStatus = el('div', 'emu-pad-status', '實體手把：未偵測到', ctrlSection);
    var keymapGrid = el('div', 'emu-keymap-grid', null, ctrlSection);
    function renderKeymap() {
      keymapGrid.innerHTML = '';
      UI.JOY_BUTTONS.forEach(function (button) {
        var row = el('div', 'emu-keymap-row', null, keymapGrid);
        el('span', 'emu-keymap-name', button.name, row);
        var keys = UI.keysForBit(settings.keymap, button.bit)
          .map(UI.prettyKey).join(' / ') || '（未綁定）';
        el('span', 'emu-keymap-keys', keys, row);
        btn(state.remapTarget === button.bit ? '請按鍵…' : '重綁',
          'emu-btn-ghost emu-keymap-btn', row, function () {
            state.remapTarget = button.bit;
            renderKeymap();
            root.focus();
            setStatus('請按下要綁定到「' + button.name + '」的按鍵（Esc 取消）');
          });
      });
      var resetRow = el('div', 'emu-row', null, keymapGrid);
      btn('恢復預設按鍵', 'emu-btn-ghost', resetRow, function () {
        settings.keymap = UI.mergeKeymap(null);
        state.remapTarget = null;
        persistSettings();
        renderKeymap();
        setStatus('已恢復預設按鍵');
      });
    }

    /* ---- 側欄：卡帶資訊與輸入顯示 ---- */
    var infoSection = section(sideColumn, 'ℹ️ 卡帶資訊');
    var cartInfoBox = el('pre', 'emu-cart-info', '未插入卡帶', infoSection);
    el('div', 'emu-viewer-label', '輸入顯示（最近 2 秒）', infoSection);
    var inputCanvas = el('canvas', 'emu-input-display', null, infoSection);
    inputCanvas.width = 240;
    inputCanvas.height = 32;
    var inputTimer = setInterval(function () {
      if (state.closed || state.tab !== 'console') return;
      cartInfoBox.textContent = UI.formatCartInfo(state.cart) +
        '\n遊玩時間 ' + UI.formatDuration(
          state.con ? state.con.frame : state.frameCount);
      drawInputDisplay();
    }, 500);
    state.timers.push(inputTimer);
    function drawInputDisplay() {
      var ctx = inputCanvas.getContext('2d');
      ctx.fillStyle = '#101018';
      ctx.fillRect(0, 0, 240, 32);
      var rows = [
        { bit: JOY.UP, color: '#4fdc4f' }, { bit: JOY.DOWN, color: '#4fdc4f' },
        { bit: JOY.LEFT, color: '#4fdc4f' }, { bit: JOY.RIGHT, color: '#4fdc4f' },
        { bit: JOY.A, color: '#ff5252' }, { bit: JOY.B, color: '#ffd23f' },
        { bit: JOY.START, color: '#5f73ff' }, { bit: JOY.SELECT, color: '#bf00bf' }
      ];
      var history = UI.inputDisplayRow(state.inputHistory, 240);
      rows.forEach(function (row, r) {
        ctx.fillStyle = row.color;
        for (var x = 0; x < history.length; x++) {
          if (history[x] & row.bit) ctx.fillRect(x, r * 4, 1, 3);
        }
      });
    }

    /* ---- 側欄：輸入影片 ---- */
    var movieSection = section(sideColumn, '🎬 輸入影片（TAS）');
    var movieStatus = el('div', 'emu-hint', '尚未錄製', movieSection);
    var movieRow = el('div', 'emu-row emu-row-wrap', null, movieSection);
    var movieRecordBtn = btn('⏺ 錄製', '', movieRow, function () {
      if (state.movie.recording) {
        state.movie.stopRecording();
        setStatus('錄製完成，共 ' + state.movie.frames.length + ' 幀');
      } else {
        state.movie.startRecording({
          title: state.cartTitle, cartId: state.cartId
        });
        resetConsole();
        setPaused(false);
        setStatus('開始錄製輸入（主機已重置）');
      }
      refreshMovieUi();
    });
    var moviePlayBtn = btn('▶ 回放', '', movieRow, function () {
      if (state.movie.playing) {
        state.movie.stopPlayback();
      } else if (state.movie.frames.length) {
        resetConsole();
        state.movie.startPlayback();
        setPaused(false);
        setStatus('回放輸入影片（' + state.movie.frames.length + ' 幀）');
      } else {
        setStatus('沒有可回放的影片');
      }
      refreshMovieUi();
    });
    btn('💾 存影片', 'emu-btn-ghost', movieRow, function () {
      if (!state.movie.frames.length) {
        setStatus('沒有影片可儲存');
        return;
      }
      openFileDialog({
        mode: 'save', title: '儲存輸入影片',
        initialName: UI.safeFileName(state.cartTitle, 'kmovie'),
        onPick: function (path) {
          saveTextToVfs(path, state.movie.encode(),
            '影片已儲存到 ' + path);
        }
      });
    });
    btn('📂 載影片', 'emu-btn-ghost', movieRow, function () {
      openFileDialog({
        title: '載入輸入影片', exts: ['kmovie', 'json'],
        onPick: function (path) {
          try {
            state.movie = InputMovie.decode(fsRead(path));
            refreshMovieUi();
            setStatus('已載入影片（' + state.movie.frames.length +
              ' 幀），按回放開始');
          } catch (err) {
            setStatus('載入影片失敗：' + err.message);
          }
        }
      });
    });
    function refreshMovieUi() {
      var movie = state.movie;
      movieRecordBtn.textContent = movie.recording ? '⏹ 停止錄製' : '⏺ 錄製';
      movieRecordBtn.classList.toggle('emu-btn-active', movie.recording);
      moviePlayBtn.textContent = movie.playing ? '⏹ 停止回放' : '▶ 回放';
      moviePlayBtn.classList.toggle('emu-btn-active', movie.playing);
      var prog = movie.progress();
      movieStatus.textContent = movie.recording
        ? '錄製中… ' + movie.frames.length + ' 幀（' +
          UI.formatDuration(movie.frames.length) + '）'
        : movie.playing
          ? '回放中 ' + prog.index + ' / ' + prog.total + ' 幀'
          : movie.frames.length
            ? '已備妥 ' + movie.frames.length + ' 幀（' +
              UI.formatDuration(movie.frames.length) + '）' +
              (movie.title ? '・' + movie.title : '')
            : '尚未錄製';
    }

    /* ---- 側欄：金手指 ---- */
    var cheatSection = section(sideColumn, '🃏 金手指');
    el('div', 'emu-hint',
      '每行一條 位址=值（每幀寫入），例如 $0010=$FF。# 開頭為註解。',
      cheatSection);
    var cheatEditor = el('textarea', 'emu-cheat-editor', null, cheatSection);
    cheatEditor.spellcheck = false;
    cheatEditor.placeholder = '$0010=$FF\n$0020=99';
    cheatEditor.value = sGet('emu:cheats', '') || '';
    var cheatRow = el('div', 'emu-row', null, cheatSection);
    var cheatStatus = el('span', 'emu-hint', '', cheatRow);
    btn('套用', 'emu-btn-primary', cheatRow, applyCheatText);
    btn('清除', 'emu-btn-ghost', cheatRow, function () {
      cheatEditor.value = '';
      applyCheatText();
    });
    function applyCheatText() {
      var parsed = UI.parseCheats(cheatEditor.value);
      state.cheats = parsed.cheats;
      sSet('emu:cheats', cheatEditor.value);
      cheatStatus.textContent = parsed.errors.length
        ? '⚠️ ' + parsed.errors.length + ' 行格式錯誤'
        : state.cheats.length
          ? '✅ ' + state.cheats.length + ' 條生效中'
          : '無金手指';
      setStatus(cheatStatus.textContent);
    }
    if (cheatEditor.value) applyCheatText();

    /* ---------- 主機生命週期 ---------- */
    function createApu() {
      state.apu = null;
      state.audioOut = null;
      state.audioStarted = false;
      if (emu.APU && emu.APU.create) {
        try { state.apu = emu.APU.create(); } catch (e) { state.apu = null; }
      }
    }
    function ensureAudio() {
      if (!state.apu) createApu();
      if (!state.apu || state.audioStarted) { applyVolume(); return; }
      if (emu.APU && emu.APU.createAudioOutput) {
        try {
          state.audioOut = emu.APU.createAudioOutput(state.apu, { driveTiming: true });
          if (state.audioOut && state.audioOut.start) state.audioOut.start();
          state.audioStarted = true;
        } catch (e) {
          state.audioOut = null;
        }
      }
      applyVolume();
    }
    state.ensureAudio = ensureAudio;

    function newConsole(cart) {
      var prevApu = state.apu;
      state.con = UI.createConsoleSafe({
        cart: cart || null,
        seed: (Date.now() % 2147483647) || 1,
        apu: state.apu || undefined
      });
      if (state.con && !state.con.breakpoints) {
        try { state.con.breakpoints = state.breakpoints; } catch (e) { /* ignore */ }
      } else if (state.con && state.con.breakpoints) {
        state.breakpoints = state.con.breakpoints;
      }
      /* 主機內建 APU 才是遊戲聲音來源：音訊輸出改掛到它身上 */
      if (state.con && state.con.apu && state.con.apu !== prevApu) {
        if (state.audioOut && state.audioOut.stop) {
          try { state.audioOut.stop(); } catch (e) { /* ignore */ }
        }
        state.audioOut = null;
        state.audioStarted = false;
        state.apu = state.con.apu;
        if (state.trackerPlaying) stopTracker();
      }
      state.rewind.clear();
      state.frameCount = 0;
    }

    function loadCartObject(cart, cartId, title) {
      createApu();
      state.cart = cart;
      state.cartId = cartId || null;
      state.cartTitle = title || (cart && cart.title) || '未命名卡帶';
      newConsole(cart);
      if (state.con && state.con.loadCart && cart) {
        try { state.con.loadCart(cart); } catch (e) { /* createConsole 已載入 */ }
      }
      state.power = true;
      powerBtn.classList.add('emu-on');
      powerOverlay.classList.add('emu-hidden');
      setPaused(false);
      cartLabel.textContent = '🎴 ' + state.cartTitle;
      if (win && win.setTitle) win.setTitle('WhiskyBoss 主機 — ' + state.cartTitle);
      renderLibrary();
      refreshSlots();
      renderScreen();
      refreshDebugger(true);
      persistSettings();
      setHeaderStatus('遊玩中：' + state.cartTitle);
      setStatus('已載入卡帶「' + state.cartTitle + '」');
      ensureAudio();
      root.focus();
    }
    state.loadCartObject = loadCartObject;

    function loadGame(game) {
      if (!game) return;
      try {
        var cart = null;
        if (emu.buildGameCart) cart = emu.buildGameCart(game);
        else if (game.cart) cart = game.cart;
        else if (game.source && emu.assemble) {
          var asm = emu.assemble(game.source);
          if (!asm.ok) {
            setStatus('遊戲組譯失敗：' +
              ((asm.errors && asm.errors[0] && (asm.errors[0].message || asm.errors[0].msg)) || '未知錯誤'));
            return;
          }
          cart = emu.cartFromAssembly
            ? emu.cartFromAssembly(asm, { title: game.title, author: game.author })
            : { title: game.title, banks: asm.banks, entry: asm.entry,
                nmi: asm.nmi, irq: asm.irq, pattern: asm.pattern,
                palette: asm.palette };
          state.symbols = asm.symbols || {};
        }
        if (!cart) {
          setStatus('無法建立「' + (game.title || game.id) + '」卡帶（遊戲模組未就緒）');
          return;
        }
        loadCartObject(cart, game.id, game.title || game.id);
      } catch (err) {
        setStatus('載入遊戲失敗：' + err.message);
      }
    }
    state.loadGame = loadGame;

    function loadCartFromPath(path) {
      try {
        var text = fsRead(path);
        var cart = emu.unpackCart ? emu.unpackCart(text) : JSON.parse(text);
        if (cart && cart.checksumOk === false) {
          setStatus('警告：卡帶檢查碼不符，仍嘗試載入');
        }
        loadCartObject(cart, 'file:' + path,
          (cart && cart.title) || baseName(path));
        switchTab('console');
      } catch (err) {
        setStatus('載入卡帶失敗：' + err.message);
      }
    }
    state.loadCartFromPath = loadCartFromPath;

    function ejectCart() {
      state.cart = null;
      state.cartId = null;
      state.cartTitle = '未插入卡帶';
      newConsole(null);
      cartLabel.textContent = '未插入卡帶';
      if (win && win.setTitle) win.setTitle('WhiskyBoss 主機');
      renderLibrary();
      refreshSlots();
      renderScreen();
      refreshDebugger(true);
      persistSettings();
      setHeaderStatus('未插入卡帶');
      setStatus('已退出卡帶');
    }

    function setPower(on) {
      state.power = on;
      powerBtn.classList.toggle('emu-on', on);
      powerOverlay.classList.toggle('emu-hidden', on);
      if (on) {
        resetConsole();
        ensureAudio();
        setStatus('電源開啟');
      } else {
        setStatus('電源關閉');
        setHeaderStatus('電源關閉');
      }
    }
    function resetConsole() {
      if (state.con && state.con.reset) {
        try { state.con.reset(); } catch (e) { /* ignore */ }
      } else {
        newConsole(state.cart);
      }
      state.rewind.clear();
      state.frameCount = 0;
      renderScreen();
      refreshDebugger(true);
      setStatus('主機已重置');
    }
    function setPaused(paused) {
      state.paused = paused;
      pauseBtn.textContent = paused ? '▶ 繼續' : '⏸ 暫停';
      pausedBadge.classList.toggle('emu-hidden', !paused || !state.power);
      if (paused) refreshDebugger(true);
    }
    state.setPaused = setPaused;
    function setRewinding(active) {
      state.rewinding = active && state.power;
      rewindBadge.classList.toggle('emu-hidden', !state.rewinding);
      rewindBtn.classList.toggle('emu-btn-active', state.rewinding);
    }
    function toggleBigScreen() {
      var big = root.classList.toggle('emu-big');
      settings.scale = big ? 'big' : 'fit';
      persistSettings();
      try {
        if (big && screenFrame.requestFullscreen) {
          var p = screenFrame.requestFullscreen();
          if (p && p.catch) p.catch(function () { /* 僅放大版面 */ });
        } else if (!big && document.fullscreenElement &&
            document.exitFullscreen) {
          document.exitFullscreen();
        }
      } catch (e) { /* 全螢幕不可用時只放大版面 */ }
    }
    function takeScreenshot() {
      renderScreen();
      var name = UI.screenshotName(state.cartTitle,
        state.con ? state.con.frame : state.frameCount);
      if (screenCanvas.toBlob) {
        screenCanvas.toBlob(function (blob) {
          if (blob && downloadBlob(blob, name)) {
            setStatus('截圖已下載：' + name);
          } else {
            setStatus('截圖失敗');
          }
        }, 'image/png');
      } else {
        setStatus('此瀏覽器不支援截圖下載');
      }
    }

    /* ---------- 畫面渲染 ---------- */
    var fallbackFb = new Uint32Array(SCREEN_W * SCREEN_H);
    function renderScreen() {
      var fb = state.con && state.con.framebuffer;
      if (!fb && state.con && state.con.mem && emu.PPU && emu.PPU.create) {
        try {
          if (!state._ppu) state._ppu = emu.PPU.create();
          state._ppu.renderFrame(state.con.mem, fallbackFb);
          fb = fallbackFb;
        } catch (e) { fb = null; }
      }
      if (fb) {
        var n = Math.min(fb.length, screenWords.length);
        for (var i = 0; i < n; i++) {
          screenWords[i] = UI.argbToImageDataWord(fb[i]);
        }
      } else {
        for (var j = 0; j < screenWords.length; j++) {
          screenWords[j] = 0xFF000000;
        }
      }
      screenCtx.putImageData(screenImage, 0, 0);
      frameLabel.textContent = '幀 ' +
        (state.con ? (state.con.frame || state.frameCount) : state.frameCount) +
        '・倒轉緩衝 ' + state.rewind.size() + '/' + state.rewind.capacity;
    }
    state.renderScreen = renderScreen;

    function currentJoy1() {
      return (state.joyKeys | state.joyTouch | state.joyPad) & 0xFF;
    }

    function stepOneFrame() {
      if (!state.con) return null;
      var result = null;
      var joy = currentJoy1();
      if (state.movie.playing) {
        var movieJoy = state.movie.nextJoy();
        if (movieJoy == null) {
          setStatus('輸入影片播放完畢');
          refreshMovieUi();
        } else {
          joy = movieJoy;
        }
      } else if (state.movie.recording) {
        state.movie.recordFrame(joy);
        if (state.movie.frames.length % 60 === 0) refreshMovieUi();
      }
      state.inputHistory.push(joy);
      if (state.inputHistory.length > 240) state.inputHistory.shift();
      try {
        if (state.con.setJoypad) {
          state.con.setJoypad(1, joy);
          state.con.setJoypad(2, state.joy2);
        }
        result = state.con.stepFrame
          ? state.con.stepFrame(joy, state.joy2)
          : null;
        if (state.cheats.length) UI.applyCheats(state.con, state.cheats);
      } catch (err) {
        setPaused(true);
        setStatus('主機執行錯誤：' + err.message);
        return null;
      }
      state.frameCount++;
      /* APU 由主機逐週期推進、audio output 拉取樣本，此處不重複 step */
      /* 倒轉緩衝：每幀存一份狀態 */
      try {
        if (state.con.saveState) state.rewind.push(state.con.saveState());
      } catch (e2) { /* 存狀態失敗不中斷遊戲 */ }
      var hit = result && (result.hitBreakpoint != null || result.breakpoint);
      if (hit) {
        setPaused(true);
        switchTab('debug');
        setStatus('命中中斷點 ' +
          UI.hex16(state.con.cpu ? state.con.cpu.pc : 0));
        notify('WhiskyBoss 主機', '命中中斷點');
      }
      return result;
    }
    state.stepOneFrame = stepOneFrame;

    function rewindStep() {
      var snapshot = state.rewind.pop();
      if (!snapshot) {
        setRewinding(false);
        setStatus('倒轉緩衝已空');
        return;
      }
      /* 一次退兩幀，手感較快；最後一幀保留顯示 */
      var second = state.rewind.pop();
      try {
        if (state.con && state.con.loadState) {
          state.con.loadState(second || snapshot);
        }
      } catch (e) { /* ignore */ }
      renderScreen();
    }

    /* ============================================================
     * 分頁 2：除錯器
     * ============================================================ */
    var debugPane = panes.debug;
    var debugToolbar = el('div', 'emu-toolbar', null, debugPane);
    btn('⏸ 暫停', '', debugToolbar, function () { setPaused(true); });
    btn('▶ 執行', 'emu-btn-primary', debugToolbar, function () {
      setPaused(false);
      switchTab('console');
    });
    btn('👣 單步指令', '', debugToolbar, function () {
      setPaused(true);
      stepInstruction();
    });
    btn('⏭ 單幀', '', debugToolbar, function () {
      setPaused(true);
      stepOneFrame();
      renderScreen();
      refreshDebugger(true);
    });
    btn('🎯 跑到中斷點', '', debugToolbar, runToBreakpoint);
    btn('↺ 重置', '', debugToolbar, resetConsole);
    var debugStats = el('span', 'emu-debug-stats', '', debugToolbar);

    var debugLayout = el('div', 'emu-debug-layout', null, debugPane);
    var debugLeft = el('div', 'emu-debug-col', null, debugLayout);
    var debugMid = el('div', 'emu-debug-col emu-debug-col-wide', null, debugLayout);
    var debugRight = el('div', 'emu-debug-col', null, debugLayout);

    /* 暫存器 */
    var regSection = section(debugLeft, '🧮 暫存器');
    var regGrid = el('div', 'emu-reg-grid', null, regSection);
    var regCells = {};
    ['A', 'X', 'Y', 'SP', 'PC', 'P'].forEach(function (name) {
      var cell = el('div', 'emu-reg-cell', null, regGrid);
      el('div', 'emu-reg-name', name, cell);
      regCells[name] = el('div', 'emu-reg-value', '$00', cell);
    });
    var flagsRow = el('div', 'emu-flags-row', null, regSection);
    var flagCells = {};
    [['N', FLAG.N, '負'], ['V', FLAG.V, '溢位'], ['U', FLAG.U, '未用'],
     ['B', FLAG.B, '中斷'], ['D', FLAG.D, '十進位'], ['I', FLAG.I, '遮罩'],
     ['Z', FLAG.Z, '零'], ['C', FLAG.C, '進位']].forEach(function (def) {
      var cell = el('div', 'emu-flag-cell', null, flagsRow);
      cell.title = def[2];
      el('div', 'emu-flag-name', def[0], cell);
      flagCells[def[0]] = { el: cell, bit: def[1] };
    });
    var cpuStats = el('div', 'emu-cpu-stats', '', regSection);

    /* 呼叫堆疊猜測 */
    var stackSection = section(debugLeft, '📚 呼叫堆疊（猜測）');
    var stackList = el('div', 'emu-stack-list', null, stackSection);
    el('div', 'emu-hint', '由堆疊頁掃描落在 ROM 區的位址推測，僅供參考。',
      stackSection);

    /* 監視清單 */
    var watchSection = section(debugLeft, '👀 監視清單');
    var watchRow = el('div', 'emu-row', null, watchSection);
    var watchInput = textInput('emu-watch-input', '', '位址或標籤，如 $0010');
    watchRow.appendChild(watchInput);
    btn('加入', '', watchRow, addWatch);
    watchInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') addWatch();
    });
    var watchList = el('div', 'emu-watch-list', null, watchSection);
    function addWatch() {
      var text = watchInput.value.trim();
      if (!text) return;
      var addr = UI.parseAddr(text, state.symbols);
      if (addr == null) {
        setStatus('無法解析監視位址：' + text);
        return;
      }
      state.watches.push({ label: text, addr: addr });
      watchInput.value = '';
      refreshWatches();
    }
    function refreshWatches() {
      watchList.innerHTML = '';
      if (!state.watches.length) {
        el('div', 'emu-empty', '尚無監視項目', watchList);
        return;
      }
      state.watches.forEach(function (watch, index) {
        var row = el('div', 'emu-watch-row', null, watchList);
        el('span', 'emu-watch-label', watch.label, row);
        el('span', 'emu-watch-addr', UI.hex16(watch.addr), row);
        var value = state.con ? UI.readByte(state.con.read || state.con.mem, watch.addr) : 0;
        var word = state.con
          ? value | (UI.readByte(state.con.read || state.con.mem, watch.addr + 1) << 8)
          : 0;
        el('span', 'emu-watch-value',
          UI.hex8(value) + ' (' + value + ')・字 ' + UI.hex16(word), row);
        btn('✕', 'emu-btn-ghost emu-watch-remove', row, function () {
          state.watches.splice(index, 1);
          refreshWatches();
        });
      });
    }

    /* 反組譯 */
    var disasmSection = section(debugMid, '📜 反組譯（點行切換中斷點）');
    var disasmControls = el('div', 'emu-row', null, disasmSection);
    var disasmAddrInput = textInput('emu-addr-input', '', '起始位址');
    disasmControls.appendChild(disasmAddrInput);
    btn('跳至', '', disasmControls, function () {
      var addr = UI.parseAddr(disasmAddrInput.value, state.symbols);
      if (addr == null) { setStatus('位址格式錯誤'); return; }
      state.disasmAddr = addr;
      refreshDisasm();
    });
    btn('跟隨 PC', '', disasmControls, function () {
      state.disasmAddr = null;
      refreshDisasm();
    });
    var bpInput = textInput('emu-addr-input', '', '中斷點位址');
    disasmControls.appendChild(bpInput);
    btn('加中斷點', '', disasmControls, function () {
      var addr = UI.parseAddr(bpInput.value, state.symbols);
      if (addr == null) { setStatus('位址格式錯誤'); return; }
      toggleBreakpoint(addr, true);
      bpInput.value = '';
    });
    btn('清除全部', 'emu-btn-ghost', disasmControls, function () {
      state.breakpoints.clear();
      refreshDisasm();
      refreshBreakpoints();
      setStatus('已清除所有中斷點');
    });
    var disasmList = el('div', 'emu-disasm-list', null, disasmSection);
    var bpList = el('div', 'emu-bp-list', null, disasmSection);

    function toggleBreakpoint(addr, forceAdd) {
      addr &= 0xFFFF;
      if (state.breakpoints.has(addr) && !forceAdd) {
        state.breakpoints.delete(addr);
        setStatus('已移除中斷點 ' + UI.hex16(addr));
      } else {
        state.breakpoints.add(addr);
        setStatus('已設定中斷點 ' + UI.hex16(addr));
      }
      refreshDisasm();
      refreshBreakpoints();
    }
    function refreshBreakpoints() {
      bpList.innerHTML = '';
      if (!state.breakpoints.size) {
        el('span', 'emu-hint', '中斷點：無', bpList);
        return;
      }
      el('span', 'emu-hint', '中斷點：', bpList);
      Array.from(state.breakpoints).sort(function (a, b) { return a - b; })
        .forEach(function (addr) {
          var chip = btn('🔴 ' + UI.hex16(addr), 'emu-bp-chip', bpList,
            function () { toggleBreakpoint(addr); });
          chip.title = '點擊移除';
        });
    }
    function symbolNameAt(addr) {
      for (var name in state.symbols) {
        if ((state.symbols[name] & 0xFFFF) === addr) return name;
      }
      return null;
    }
    function refreshDisasm() {
      if (!state.con) return;
      var pc = state.con.cpu ? state.con.cpu.pc : 0;
      var start = state.disasmAddr != null
        ? state.disasmAddr
        : UI.disasmStart(pc, 12);
      var lines = UI.disassembleAround(state.con, start, 36);
      disasmList.innerHTML = '';
      lines.forEach(function (line) {
        var row = el('div', 'emu-disasm-row', null, disasmList);
        if (line.addr === pc) row.classList.add('emu-disasm-pc');
        if (state.breakpoints.has(line.addr)) {
          row.classList.add('emu-disasm-bp');
        }
        el('span', 'emu-disasm-marker',
          state.breakpoints.has(line.addr) ? '🔴'
            : (line.addr === pc ? '▶' : '　'), row);
        el('span', 'emu-disasm-addr', UI.hex16(line.addr), row);
        el('span', 'emu-disasm-bytes',
          (line.bytes || []).map(function (b) { return hex(b, 2); }).join(' '),
          row);
        var sym = symbolNameAt(line.addr);
        el('span', 'emu-disasm-text',
          (sym ? sym + ': ' : '') + line.text, row);
        row.title = '點擊切換中斷點 ' + UI.hex16(line.addr);
        row.addEventListener('click', function () {
          toggleBreakpoint(line.addr);
        });
      });
    }

    function stepInstruction() {
      if (!state.con) return;
      try {
        if (state.con.stepInstruction) state.con.stepInstruction();
        else stepOneFrame();
      } catch (err) {
        setStatus('單步錯誤：' + err.message);
      }
      renderScreen();
      refreshDebugger(true);
    }
    function runToBreakpoint() {
      if (!state.breakpoints.size) {
        setStatus('尚未設定中斷點');
        return;
      }
      setPaused(false);
      setStatus('執行中，等待中斷點…（主機分頁可暫停）');
      switchTab('console');
    }

    /* 記憶體檢視 */
    var memSection = section(debugMid, '🧠 記憶體');
    var memControls = el('div', 'emu-row emu-row-wrap', null, memSection);
    UI.MEM_REGIONS.forEach(function (region) {
      btn(region.name, 'emu-btn-ghost emu-region-btn', memControls, function () {
        state.memAddr = region.addr;
        state.memFollowPc = false;
        refreshMemory();
      });
    });
    var memRow = el('div', 'emu-row', null, memSection);
    var memAddrInput = textInput('emu-addr-input', '$0000', '位址');
    memRow.appendChild(memAddrInput);
    btn('跳至', '', memRow, function () {
      var addr = UI.parseAddr(memAddrInput.value, state.symbols);
      if (addr == null) { setStatus('位址格式錯誤'); return; }
      state.memAddr = addr & 0xFFF0;
      state.memFollowPc = false;
      refreshMemory();
    });
    btn('⬆ 頁', 'emu-btn-ghost', memRow, function () {
      state.memAddr = (state.memAddr - 0x100) & 0xFFFF;
      refreshMemory();
    });
    btn('⬇ 頁', 'emu-btn-ghost', memRow, function () {
      state.memAddr = (state.memAddr + 0x100) & 0xFFFF;
      refreshMemory();
    });
    var followPcCheck = checkBox('跟隨 PC', false, function (v) {
      state.memFollowPc = v;
      refreshMemory();
    });
    memRow.appendChild(followPcCheck);
    var memGrid = el('div', 'emu-mem-grid', null, memSection);
    var memEditRow = el('div', 'emu-row emu-hidden', null, memSection);
    var memEditLabel = el('span', 'emu-field-label', '', memEditRow);
    var memEditInput = textInput('emu-addr-input', '', '新值，如 $FF');
    memEditRow.appendChild(memEditInput);
    var memEditAddr = null;
    btn('寫入', 'emu-btn-primary', memEditRow, function () {
      var value = UI.parseByte(memEditInput.value);
      if (value == null || memEditAddr == null) {
        setStatus('值格式錯誤');
        return;
      }
      try {
        if (state.con && state.con.write) state.con.write(memEditAddr, value);
        else if (state.con && state.con.mem) state.con.mem[memEditAddr] = value;
        setStatus('已寫入 ' + UI.hex16(memEditAddr) + ' = ' + UI.hex8(value));
      } catch (err) {
        setStatus('寫入失敗：' + err.message);
      }
      memEditRow.classList.add('emu-hidden');
      refreshMemory();
      renderScreen();
    });
    btn('取消', 'emu-btn-ghost', memEditRow, function () {
      memEditRow.classList.add('emu-hidden');
    });
    el('div', 'emu-hint', '點位元組可編輯（ROM 區唯讀）。', memSection);

    function refreshMemory() {
      if (!state.con) return;
      if (state.memFollowPc && state.con.cpu) {
        state.memAddr = state.con.cpu.pc & 0xFFF0;
      }
      memAddrInput.value = UI.hex16(state.memAddr);
      var readFn = state.con.read || state.con.mem;
      var rows = UI.hexDumpRows(readFn, state.memAddr, 16, 16);
      var pc = state.con.cpu ? state.con.cpu.pc : -1;
      var spAddr = 0x0100 + (state.con.cpu ? state.con.cpu.sp : 0);
      memGrid.innerHTML = '';
      var head = el('div', 'emu-mem-row emu-mem-head', null, memGrid);
      el('span', 'emu-mem-addr', '位址', head);
      for (var c = 0; c < 16; c++) {
        el('span', 'emu-mem-byte emu-mem-colhead', hex(c, 1), head);
      }
      el('span', 'emu-mem-ascii', 'ASCII', head);
      rows.forEach(function (row) {
        var rowEl = el('div', 'emu-mem-row', null, memGrid);
        el('span', 'emu-mem-addr',
          UI.hex16(row.addr) + ' ' + UI.regionName(row.addr), rowEl);
        row.bytes.forEach(function (byte, i) {
          var addr = (row.addr + i) & 0xFFFF;
          var cell = el('span', 'emu-mem-byte', hex(byte, 2), rowEl);
          if (addr === pc) cell.classList.add('emu-mem-pc');
          if (addr === spAddr) cell.classList.add('emu-mem-sp');
          if (state.breakpoints.has(addr)) cell.classList.add('emu-mem-bp');
          cell.title = UI.hex16(addr) + ' = ' + UI.hex8(byte) +
            '（' + byte + '）點擊編輯';
          cell.addEventListener('click', function () {
            memEditAddr = addr;
            memEditLabel.textContent = '編輯 ' + UI.hex16(addr) + '：';
            memEditInput.value = UI.hex8(byte);
            memEditRow.classList.remove('emu-hidden');
            memEditInput.focus();
            memEditInput.select();
          });
        });
        el('span', 'emu-mem-ascii', row.ascii, rowEl);
      });
    }

    /* 圖形檢視器 */
    var gfxSection = section(debugRight, '🎨 圖形檢視');
    el('div', 'emu-viewer-label', 'Pattern Table（256 圖磚）', gfxSection);
    var patternCanvas = el('canvas', 'emu-viewer-canvas', null, gfxSection);
    patternCanvas.width = 128;
    patternCanvas.height = 128;
    el('div', 'emu-viewer-label', 'Tilemap（32×32）', gfxSection);
    var tilemapCanvas = el('canvas', 'emu-viewer-canvas emu-viewer-wide',
      null, gfxSection);
    tilemapCanvas.width = 256;
    tilemapCanvas.height = 256;
    el('div', 'emu-viewer-label', '色盤（背景 4 + 精靈 4）', gfxSection);
    var paletteBox = el('div', 'emu-palette-box', null, gfxSection);
    el('div', 'emu-viewer-label', 'OAM 精靈（可見）', gfxSection);
    var oamList = el('div', 'emu-oam-list', null, gfxSection);
    btn('重新整理檢視器', '', gfxSection, function () {
      refreshGraphicsViewers();
    });

    function drawTile(ctx, mem, tile, palette, dx, dy, scale) {
      var pixels = UI.tilePixels(mem, tile);
      var palettes = UI.paletteColors(mem);
      var pal = palettes[palette & 7] || palettes[0];
      for (var y = 0; y < 8; y++) {
        for (var x = 0; x < 8; x++) {
          var v = pixels[y * 8 + x];
          ctx.fillStyle = pal[v].css;
          ctx.fillRect(dx + x * scale, dy + y * scale, scale, scale);
        }
      }
    }
    function refreshGraphicsViewers() {
      if (!state.con || !state.con.mem) return;
      var mem = state.con.mem;
      var pctx = patternCanvas.getContext('2d');
      pctx.fillStyle = '#000';
      pctx.fillRect(0, 0, 128, 128);
      for (var t = 0; t < 256; t++) {
        drawTile(pctx, mem, t, 0, (t % 16) * 8, Math.floor(t / 16) * 8, 1);
      }
      var tctx = tilemapCanvas.getContext('2d');
      tctx.fillStyle = '#000';
      tctx.fillRect(0, 0, 256, 256);
      for (var ty = 0; ty < 32; ty++) {
        for (var tx = 0; tx < 32; tx++) {
          var cell = UI.tilemapCell(mem, tx, ty);
          drawTile(tctx, mem, cell.tile, cell.palette, tx * 8, ty * 8, 1);
        }
      }
      /* 捲動位置框 */
      var scrollX = mem[0xF003] || 0;
      var scrollY = mem[0xF004] || 0;
      tctx.strokeStyle = '#ffd23f';
      tctx.lineWidth = 1;
      tctx.strokeRect(scrollX + 0.5, scrollY + 0.5, 255, 239);
      paletteBox.innerHTML = '';
      UI.paletteColors(mem).forEach(function (pal, p) {
        var row = el('div', 'emu-palette-row', null, paletteBox);
        el('span', 'emu-palette-name',
          (p < 4 ? '背景' + p : '精靈' + (p - 4)), row);
        pal.forEach(function (color) {
          var sw = el('span', 'emu-swatch', null, row);
          sw.style.background = color.css;
          sw.title = '主色盤 ' + UI.hex8(color.index) + ' ' + color.css;
          el('span', 'emu-swatch-label', hex(color.index, 2), sw);
        });
      });
      oamList.innerHTML = '';
      var visible = UI.oamEntries(mem).filter(function (s) { return s.visible; });
      if (!visible.length) {
        el('div', 'emu-empty', '沒有可見精靈', oamList);
      }
      visible.slice(0, 24).forEach(function (spr) {
        el('div', 'emu-oam-row',
          '#' + spr.index + ' (' + spr.x + ',' + spr.y + ') 圖磚 ' +
          UI.hex8(spr.tile) + ' 色盤' + spr.palette +
          (spr.flipX ? ' 水平翻' : '') + (spr.flipY ? ' 垂直翻' : '') +
          (spr.behind ? ' 背景後' : ''),
          oamList);
      });
      if (visible.length > 24) {
        el('div', 'emu-hint', '…共 ' + visible.length + ' 個可見精靈', oamList);
      }
    }

    /* 記憶體搜尋與變化追蹤 */
    var searchSection = section(debugRight, '🔎 記憶體搜尋');
    var searchRow = el('div', 'emu-row', null, searchSection);
    var searchInput = textInput('emu-search-input', '',
      '位元組序列，如 FF 00 ?? 42');
    searchRow.appendChild(searchInput);
    btn('搜尋', '', searchRow, function () {
      var pattern = UI.parseBytePattern(searchInput.value);
      if (!pattern) {
        setStatus('搜尋格式錯誤（例：FF 00 ?? 42）');
        return;
      }
      var hits = UI.searchMemory(
        state.con ? (state.con.read || state.con.mem) : null,
        pattern, 0, 0x7FFF, 32);
      renderSearchHits(hits.map(function (addr) { return { addr: addr }; }),
        '找到 ' + hits.length + ' 處');
    });
    var diffRow = el('div', 'emu-row emu-row-wrap', null, searchSection);
    btn('📸 拍快照', 'emu-btn-ghost', diffRow, function () {
      if (!state.con || !state.con.mem) return;
      state.memSnapshot = new Uint8Array(state.con.mem.subarray(0, 0x8000));
      setStatus('已拍記憶體快照（RAM 32KB）');
    });
    [['變大', 'increased'], ['變小', 'decreased'],
     ['有變', 'changed'], ['沒變', 'same']].forEach(function (def) {
      btn(def[0], 'emu-btn-ghost', diffRow, function () {
        if (!state.memSnapshot || !state.con || !state.con.mem) {
          setStatus('請先拍快照');
          return;
        }
        var hits = UI.diffMemory(state.memSnapshot,
          state.con.mem.subarray(0, 0x8000), def[1], 32);
        renderSearchHits(hits, def[0] + '的位址 ' + hits.length + ' 處');
      });
    });
    el('div', 'emu-hint',
      '找血量/金錢：拍快照 → 讓數值變化 → 按「變大/變小」篩選，點結果跳至記憶體。',
      searchSection);
    var searchResults = el('div', 'emu-search-results', null, searchSection);
    function renderSearchHits(hits, summary) {
      searchResults.innerHTML = '';
      el('div', 'emu-hint', summary, searchResults);
      hits.forEach(function (hit) {
        var row = btn(UI.hex16(hit.addr) +
          (hit.before != null
            ? '：' + UI.hex8(hit.before) + ' → ' + UI.hex8(hit.after)
            : ''),
          'emu-search-hit', searchResults, function () {
            state.memAddr = hit.addr & 0xFFF0;
            state.memFollowPc = false;
            refreshMemory();
          });
        row.title = '跳至 ' + UI.hex16(hit.addr);
      });
      if (!hits.length) {
        el('div', 'emu-empty', '沒有符合的位址', searchResults);
      }
    }

    /* 圖磚檢視：點 pattern 圖磚看 ASCII 與位元組 */
    var tileInfo = el('pre', 'emu-tile-info',
      '點上方 Pattern 圖磚查看細節', gfxSection);
    patternCanvas.classList.add('emu-clickable');
    patternCanvas.addEventListener('click', function (ev) {
      if (!state.con || !state.con.mem) return;
      var rect = patternCanvas.getBoundingClientRect();
      var tx = Math.floor((ev.clientX - rect.left) / rect.width * 16);
      var ty = Math.floor((ev.clientY - rect.top) / rect.height * 16);
      var tile = clamp(ty, 0, 15) * 16 + clamp(tx, 0, 15);
      var base = MEM.PATTERN_START + tile * 16;
      var bytes = [];
      for (var i = 0; i < 16; i++) {
        bytes.push(hex(state.con.mem[base + i] || 0, 2));
      }
      tileInfo.textContent = '圖磚 ' + UI.hex8(tile) + ' @ ' +
        UI.hex16(base) + '\n' + UI.tileToAscii(state.con.mem, tile) +
        '\n' + bytes.join(' ');
    });

    /* 色盤編輯：點色票開啟主色盤選擇 */
    var palettePicker = el('div', 'emu-palette-picker emu-hidden', null,
      gfxSection);
    var paletteEditTarget = null;
    el('div', 'emu-hint', '點色票可修改色盤 RAM（即時生效）。', gfxSection);
    paletteBox.addEventListener('click', function (ev) {
      var swatch = ev.target.closest ? ev.target.closest('.emu-swatch') : null;
      if (!swatch || !state.con) return;
      var rows = Array.prototype.slice.call(
        paletteBox.querySelectorAll('.emu-palette-row'));
      var rowEl = swatch.parentNode;
      var p = rows.indexOf(rowEl);
      var swatches = Array.prototype.slice.call(
        rowEl.querySelectorAll('.emu-swatch'));
      var c = swatches.indexOf(swatch);
      if (p < 0 || c < 0) return;
      paletteEditTarget = MEM.PALRAM_START + p * 4 + c;
      renderPalettePicker();
    });
    function renderPalettePicker() {
      palettePicker.innerHTML = '';
      palettePicker.classList.remove('emu-hidden');
      el('div', 'emu-viewer-label',
        '選擇主色盤顏色 → ' + UI.hex16(paletteEditTarget), palettePicker);
      UI.masterPaletteGrid().forEach(function (row) {
        var rowEl = el('div', 'emu-palette-picker-row', null, palettePicker);
        row.forEach(function (color) {
          var cell = el('button', 'emu-palette-picker-cell', null, rowEl);
          cell.type = 'button';
          cell.style.background = color.css;
          cell.title = UI.hex8(color.index) + ' ' + color.css;
          cell.addEventListener('click', function () {
            try {
              if (state.con.write) {
                state.con.write(paletteEditTarget, color.index);
              } else if (state.con.mem) {
                state.con.mem[paletteEditTarget] = color.index;
              }
            } catch (e) { /* ignore */ }
            palettePicker.classList.add('emu-hidden');
            refreshGraphicsViewers();
            renderScreen();
            setStatus('色盤 ' + UI.hex16(paletteEditTarget) +
              ' = ' + UI.hex8(color.index));
          });
        });
      });
      btn('取消', 'emu-btn-ghost', palettePicker, function () {
        palettePicker.classList.add('emu-hidden');
      });
    }

    function refreshDebugger(force) {
      if (!state.con) return;
      var now = Date.now();
      if (!force && now - state.lastDebugRefresh < 250) return;
      state.lastDebugRefresh = now;
      var cpu = state.con.cpu || {};
      UI.regRows(cpu).forEach(function (row) {
        regCells[row.name].textContent = row.hex;
        regCells[row.name].title = row.name + ' = ' + row.dec;
      });
      Object.keys(flagCells).forEach(function (name) {
        flagCells[name].el.classList.toggle('emu-flag-on',
          !!((cpu.p || 0) & flagCells[name].bit));
      });
      cpuStats.textContent =
        '週期 ' + (cpu.cycles || 0).toLocaleString() +
        '・幀 ' + (state.con.frame || state.frameCount) +
        '・' + UI.formatRegs(cpu);
      debugStats.textContent = state.paused ? '⏸ 已暫停' : '▶ 執行中';
      stackList.innerHTML = '';
      var stack = UI.guessCallStack(state.con.read || state.con.mem, cpu.sp, 12);
      if (!stack.length) {
        el('div', 'emu-empty', '堆疊中沒有明顯的返回位址', stackList);
      }
      stack.forEach(function (frame, i) {
        var sym = symbolNameAt(frame.returnAddr);
        el('div', 'emu-stack-row',
          '#' + i + ' 返回 ' + UI.hex16(frame.returnAddr) +
          (sym ? ' (' + sym + ')' : '') +
          ' ← 堆疊 ' + UI.hex16(frame.stackAddr), stackList);
      });
      refreshDisasm();
      refreshBreakpoints();
      refreshMemory();
      refreshWatches();
      refreshGraphicsViewers();
    }
    state.refreshDebugger = refreshDebugger;

    /* ============================================================
     * 分頁 3：組譯器 IDE
     * ============================================================ */
    var asmPane = panes.asm;
    var asmToolbar = el('div', 'emu-toolbar', null, asmPane);
    var asmExampleSelect = selectBox('emu-example-select',
      [{ value: '', label: '範例…' }], '');
    asmToolbar.appendChild(asmExampleSelect);
    btn('🔨 組譯', 'emu-btn-primary', asmToolbar, assembleCurrent,
      '組譯（Ctrl+Enter）');
    btn('▶ 組譯並執行', '', asmToolbar, function () {
      if (assembleCurrent()) runAssembled();
    });
    btn('📂 開啟 .kasm', '', asmToolbar, function () {
      openFileDialog({
        title: '開啟組譯原始碼', exts: ['kasm', 'asm', 's', 'txt'],
        onPick: function (path) { loadAsmFromPath(path); }
      });
    });
    btn('💾 儲存 .kasm', '', asmToolbar, function () {
      openFileDialog({
        mode: 'save', title: '儲存組譯原始碼',
        initialName: state.asmPath ? baseName(state.asmPath) : 'program.kasm',
        onPick: function (path) {
          if (saveTextToVfs(path, asmEditor.value)) state.asmPath = path;
        }
      });
    });
    btn('📦 匯出 .kcart', '', asmToolbar, function () {
      if (!state.asmResult || !state.asmResult.ok) {
        if (!assembleCurrent()) return;
      }
      openFileDialog({
        mode: 'save', title: '匯出卡帶',
        initialName: UI.safeFileName(asmTitleInput.value || 'program', 'kcart'),
        onPick: function (path) {
          try {
            var cart = cartFromAsmResult();
            var text = emu.packCart ? emu.packCart(cart) : JSON.stringify(cart);
            saveTextToVfs(path, text, '卡帶已匯出到 ' + path);
          } catch (err) {
            setStatus('匯出失敗：' + err.message);
          }
        }
      });
    });
    btn('✨ 格式化', 'emu-btn-ghost', asmToolbar, function () {
      asmEditor.value = UI.formatAsm(asmEditor.value);
      updateLineNumbers();
      setStatus('已格式化組譯碼');
    });
    btn('🧹 清空', 'emu-btn-ghost', asmToolbar, function () {
      asmEditor.value = '';
      state.asmPath = null;
      updateLineNumbers();
    });
    var asmMetaRow = el('div', 'emu-row', null, asmPane);
    el('span', 'emu-field-label', '卡帶標題', asmMetaRow);
    var asmTitleInput = textInput('emu-meta-input', '我的遊戲', '標題');
    asmMetaRow.appendChild(asmTitleInput);
    el('span', 'emu-field-label', '作者', asmMetaRow);
    var asmAuthorInput = textInput('emu-meta-input', 'WhiskyBoss', '作者');
    asmMetaRow.appendChild(asmAuthorInput);
    var asmStatus = el('span', 'emu-asm-status', '', asmMetaRow);

    var asmLayout = el('div', 'emu-ide-layout', null, asmPane);
    var asmEditorWrap = el('div', 'emu-editor-wrap', null, asmLayout);
    var asmGutter = el('div', 'emu-gutter', '1', asmEditorWrap);
    var asmEditor = el('textarea', 'emu-code-editor', null, asmEditorWrap);
    asmEditor.spellcheck = false;
    asmEditor.value = UI.DEFAULT_ASM_EXAMPLE;
    var asmSide = el('div', 'emu-ide-side', null, asmLayout);
    var asmErrorsSection = section(asmSide, '⚠️ 錯誤');
    var asmErrorList = el('div', 'emu-error-list', null, asmErrorsSection);
    el('div', 'emu-empty', '尚未組譯', asmErrorList);
    var asmSymbolsSection = section(asmSide, '🏷️ 符號表');
    var asmSymbolList = el('div', 'emu-symbol-list', null, asmSymbolsSection);
    el('div', 'emu-empty', '組譯後顯示符號', asmSymbolList);
    var asmListingSection = section(asmSide, '📋 Listing');
    var asmListing = el('pre', 'emu-listing', '（尚無）', asmListingSection);

    function updateLineNumbers() {
      var count = asmEditor.value.split('\n').length;
      var nums = [];
      for (var i = 1; i <= count; i++) nums.push(i);
      asmGutter.textContent = nums.join('\n');
      asmGutter.scrollTop = asmEditor.scrollTop;
    }
    asmEditor.addEventListener('input', updateLineNumbers);
    asmEditor.addEventListener('scroll', function () {
      asmGutter.scrollTop = asmEditor.scrollTop;
    });
    asmEditor.addEventListener('keydown', function (ev) {
      if (ev.key === 'Tab') {
        ev.preventDefault();
        insertAtCursor(asmEditor, '    ');
        updateLineNumbers();
      } else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        assembleCurrent();
      } else if ((ev.key === 's' || ev.key === 'S') &&
          (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        if (state.asmPath) saveTextToVfs(state.asmPath, asmEditor.value);
        else setStatus('尚未指定路徑，請用「儲存 .kasm」');
      }
    });
    function insertAtCursor(textarea, text) {
      var start = textarea.selectionStart;
      var end = textarea.selectionEnd;
      textarea.value = textarea.value.slice(0, start) + text +
        textarea.value.slice(end);
      textarea.selectionStart = textarea.selectionEnd = start + text.length;
    }
    function jumpToLine(textarea, line) {
      var lines = textarea.value.split('\n');
      var pos = 0;
      for (var i = 0; i < Math.min(line - 1, lines.length); i++) {
        pos += lines[i].length + 1;
      }
      textarea.focus();
      textarea.setSelectionRange(pos, pos + (lines[line - 1] || '').length);
      var lineHeight = 18;
      textarea.scrollTop = Math.max(0, (line - 4) * lineHeight);
    }

    function refreshAsmExamples() {
      var examples = emu.ASM_EXAMPLES || [];
      asmExampleSelect.innerHTML = '';
      var placeholder = el('option', null, '範例…', asmExampleSelect);
      placeholder.value = '';
      if (Array.isArray(examples)) {
        examples.forEach(function (ex, i) {
          var o = el('option', null,
            ex.title || ex.name || ('範例 ' + (i + 1)), asmExampleSelect);
          o.value = String(i);
        });
      } else if (examples && typeof examples === 'object') {
        Object.keys(examples).forEach(function (name) {
          var o = el('option', null, name, asmExampleSelect);
          o.value = name;
        });
      }
      (emu.GAMES || []).forEach(function (game) {
        if (!game.source) return;
        var o = el('option', null, '🎮 ' + (game.title || game.id),
          asmExampleSelect);
        o.value = 'game:' + game.id;
      });
    }
    asmExampleSelect.addEventListener('change', function () {
      var value = asmExampleSelect.value;
      if (!value) return;
      var source = null;
      var title = null;
      if (value.indexOf('game:') === 0) {
        var game = (emu.GAMES || []).filter(function (g) {
          return g.id === value.slice(5);
        })[0];
        if (game) { source = game.source; title = game.title; }
      } else if (Array.isArray(emu.ASM_EXAMPLES)) {
        var ex = emu.ASM_EXAMPLES[Number(value)];
        if (ex) {
          source = typeof ex === 'string' ? ex : (ex.source || ex.code);
          title = ex.title || ex.name;
        }
      } else if (emu.ASM_EXAMPLES && typeof emu.ASM_EXAMPLES === 'object') {
        var item = emu.ASM_EXAMPLES[value];
        source = typeof item === 'string' ? item : (item && (item.source || item.code));
        title = value;
      }
      if (source != null) {
        asmEditor.value = source;
        if (title) asmTitleInput.value = title;
        state.asmPath = null;
        updateLineNumbers();
        setStatus('已載入範例「' + (title || value) + '」');
      }
      asmExampleSelect.value = '';
    });

    function cartFromAsmResult() {
      var asm = state.asmResult;
      var meta = {
        title: asmTitleInput.value.trim() || '未命名卡帶',
        author: asmAuthorInput.value.trim() || 'WhiskyBoss'
      };
      if (emu.cartFromAssembly) return emu.cartFromAssembly(asm, meta);
      return {
        title: meta.title, author: meta.author, desc: '', version: 1,
        entry: asm.entry, nmi: asm.nmi || 0, irq: asm.irq || 0,
        banks: asm.banks, pattern: asm.pattern || null,
        palette: asm.palette || null
      };
    }

    function assembleCurrent() {
      if (!emu.assemble) {
        asmStatus.textContent = '組譯器模組尚未載入';
        asmErrorList.innerHTML = '';
        el('div', 'emu-error-row',
          'emu.assemble 不可用（組譯器模組平行開發中）', asmErrorList);
        setStatus('組譯器模組尚未載入');
        return false;
      }
      var result;
      try {
        result = emu.assemble(asmEditor.value);
      } catch (err) {
        result = { ok: false, errors: [{ message: err.message }] };
      }
      state.asmResult = result;
      asmErrorList.innerHTML = '';
      var errors = result.errors || [];
      if (result.ok && !errors.length) {
        el('div', 'emu-ok-row', '✅ 組譯成功，沒有錯誤', asmErrorList);
      } else if (!errors.length) {
        el('div', 'emu-error-row', '組譯失敗（無詳細錯誤）', asmErrorList);
      }
      errors.forEach(function (error) {
        var line = error.line || error.lineno || null;
        var row = el('div', 'emu-error-row', null, asmErrorList);
        el('span', 'emu-error-line', line ? '第 ' + line + ' 行' : '錯誤', row);
        el('span', 'emu-error-msg',
          error.message || error.msg || error.text || String(error), row);
        if (line) {
          row.classList.add('emu-clickable');
          row.title = '點擊跳到該行';
          row.addEventListener('click', function () {
            jumpToLine(asmEditor, line);
          });
        }
      });
      /* 符號表 */
      asmSymbolList.innerHTML = '';
      state.symbols = result.symbols || {};
      var names = Object.keys(state.symbols).sort();
      if (!names.length) {
        el('div', 'emu-empty', '沒有符號', asmSymbolList);
      }
      names.forEach(function (name) {
        var row = el('div', 'emu-symbol-row emu-clickable', null, asmSymbolList);
        el('span', 'emu-symbol-name', name, row);
        el('span', 'emu-symbol-addr', UI.hex16(state.symbols[name]), row);
        row.title = '點擊加入監視清單';
        row.addEventListener('click', function () {
          state.watches.push({ label: name, addr: state.symbols[name] & 0xFFFF });
          refreshWatches();
          setStatus('已監視符號 ' + name);
        });
      });
      /* Listing */
      if (result.listing) {
        asmListing.textContent = typeof result.listing === 'string'
          ? result.listing
          : result.listing.map(function (l) {
              return typeof l === 'string' ? l
                : (UI.hex16(l.addr || 0) + '  ' + (l.text || ''));
            }).join('\n');
      } else {
        asmListing.textContent = '（組譯器未提供 listing）';
      }
      asmStatus.textContent = result.ok
        ? '✅ 成功・' + ((result.banks || []).length) + ' bank・進入點 ' +
          UI.hex16(result.entry || 0) +
          (result.nmi ? '・NMI ' + UI.hex16(result.nmi) : '') +
          (result.irq ? '・IRQ ' + UI.hex16(result.irq) : '')
        : '❌ 失敗・' + errors.length + ' 個錯誤';
      setStatus(result.ok ? '組譯成功' : '組譯失敗：' + errors.length + ' 個錯誤');
      return !!result.ok;
    }
    state.assembleCurrent = assembleCurrent;

    function runAssembled() {
      if (!state.asmResult || !state.asmResult.ok) return;
      var cart = cartFromAsmResult();
      loadCartObject(cart, 'asm:' + cart.title, cart.title);
      switchTab('console');
    }

    function loadAsmFromPath(path) {
      try {
        asmEditor.value = fsRead(path);
        state.asmPath = path;
        asmTitleInput.value = baseName(path).replace(/\.[^.]+$/, '');
        updateLineNumbers();
        switchTab('asm');
        setStatus('已開啟 ' + path);
      } catch (err) {
        setStatus('開啟失敗：' + err.message);
      }
    }
    state.loadAsmFromPath = loadAsmFromPath;

    /* ============================================================
     * 分頁 4：BASIC
     * ============================================================ */
    var basicPane = panes.basic;
    var basicToolbar = el('div', 'emu-toolbar', null, basicPane);
    var basicExampleSelect = selectBox('emu-example-select',
      [{ value: '', label: '範例…' }], '');
    basicToolbar.appendChild(basicExampleSelect);
    btn('▶ 執行', 'emu-btn-primary', basicToolbar, runBasic, '執行（Ctrl+Enter）');
    btn('🧹 清除輸出', '', basicToolbar, function () {
      basicOutput.textContent = '';
      state.basicCanvas.clear();
      renderBasicCanvas();
    });
    btn('📂 開啟 .bas', '', basicToolbar, function () {
      openFileDialog({
        title: '開啟 BASIC 程式', exts: ['bas', 'basic', 'txt'],
        onPick: function (path) { loadBasicFromPath(path); }
      });
    });
    btn('💾 儲存 .bas', '', basicToolbar, function () {
      openFileDialog({
        mode: 'save', title: '儲存 BASIC 程式',
        initialName: state.basicPath ? baseName(state.basicPath) : 'program.bas',
        onPick: function (path) {
          if (saveTextToVfs(path, basicEditor.value)) state.basicPath = path;
        }
      });
    });
    var helpToggle = btn('❓ 說明', '', basicToolbar, function () {
      basicHelp.classList.toggle('emu-hidden');
      if (!basicHelp.dataset.loaded) {
        basicHelp.dataset.loaded = '1';
        var text = null;
        try {
          if (emu.BASIC && emu.BASIC.help) text = emu.BASIC.help();
        } catch (e) { text = null; }
        if (Array.isArray(text)) {
          text = text.map(function (entry) {
            return (entry.syntax || entry.name) + ' — ' + (entry.desc || '');
          }).join('\n');
        }
        basicHelp.textContent = text ||
          'BASIC 說明模組尚未載入。常用指令：PRINT、FOR/NEXT、IF/THEN、' +
          'CLS、COLOR、PLOT、LINE、RECT、CIRCLE、TEXT、BEEP。';
      }
    });
    helpToggle.title = '顯示 / 隱藏 BASIC 說明';
    btn('🔢 重編行號', 'emu-btn-ghost', basicToolbar, function () {
      basicEditor.value = UI.renumberBasic(basicEditor.value, 10, 10);
      updateBasicLineNumbers();
      setStatus('已重編 BASIC 行號（10 起、間隔 10）');
    });
    btn('📋 列印程式', 'emu-btn-ghost', basicToolbar, function () {
      basicOutput.textContent = basicEditor.value;
      setStatus('已列出程式');
    });

    var basicLayout = el('div', 'emu-ide-layout', null, basicPane);
    var basicEditorWrap = el('div', 'emu-editor-wrap', null, basicLayout);
    var basicGutter = el('div', 'emu-gutter', '1', basicEditorWrap);
    var basicEditor = el('textarea', 'emu-code-editor', null, basicEditorWrap);
    basicEditor.spellcheck = false;
    basicEditor.value = UI.DEFAULT_BASIC_EXAMPLE;
    var basicSide = el('div', 'emu-ide-side', null, basicLayout);
    var basicCanvasSection = section(basicSide, '🖼️ 繪圖畫布');
    var basicCanvasEl = el('canvas', 'emu-basic-canvas', null, basicCanvasSection);
    basicCanvasEl.width = SCREEN_W;
    basicCanvasEl.height = SCREEN_H;
    var basicCtx = basicCanvasEl.getContext('2d');
    var basicImage = basicCtx.createImageData(SCREEN_W, SCREEN_H);
    var basicWords = new Uint32Array(basicImage.data.buffer);
    var basicOutputSection = section(basicSide, '🖨️ 輸出');
    var basicOutput = el('pre', 'emu-basic-output', '', basicOutputSection);
    var basicHelp = el('pre', 'emu-basic-help emu-hidden', '', basicPane);

    function updateBasicLineNumbers() {
      var count = basicEditor.value.split('\n').length;
      var nums = [];
      for (var i = 1; i <= count; i++) nums.push(i);
      basicGutter.textContent = nums.join('\n');
      basicGutter.scrollTop = basicEditor.scrollTop;
    }
    basicEditor.addEventListener('input', updateBasicLineNumbers);
    basicEditor.addEventListener('scroll', function () {
      basicGutter.scrollTop = basicEditor.scrollTop;
    });
    basicEditor.addEventListener('keydown', function (ev) {
      if (ev.key === 'Tab') {
        ev.preventDefault();
        insertAtCursor(basicEditor, '    ');
        updateBasicLineNumbers();
      } else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        runBasic();
      }
    });

    function refreshBasicExamples() {
      var examples = (emu.BASIC && emu.BASIC.EXAMPLES) || [];
      basicExampleSelect.innerHTML = '';
      var placeholder = el('option', null, '範例…', basicExampleSelect);
      placeholder.value = '';
      if (Array.isArray(examples)) {
        examples.forEach(function (ex, i) {
          var o = el('option', null,
            (ex && (ex.title || ex.name)) || ('範例 ' + (i + 1)),
            basicExampleSelect);
          o.value = String(i);
        });
      } else if (examples && typeof examples === 'object') {
        Object.keys(examples).forEach(function (name) {
          var o = el('option', null, name, basicExampleSelect);
          o.value = name;
        });
      }
    }
    basicExampleSelect.addEventListener('change', function () {
      var value = basicExampleSelect.value;
      if (!value) return;
      var examples = (emu.BASIC && emu.BASIC.EXAMPLES) || [];
      var item = Array.isArray(examples) ? examples[Number(value)] : examples[value];
      var source = typeof item === 'string' ? item
        : item && (item.source || item.code || item.program);
      if (source != null) {
        basicEditor.value = source;
        state.basicPath = null;
        updateBasicLineNumbers();
        setStatus('已載入 BASIC 範例');
      }
      basicExampleSelect.value = '';
    });

    function renderBasicCanvas() {
      var fb = state.basicCanvas.fb;
      for (var i = 0; i < fb.length; i++) {
        basicWords[i] = UI.argbToImageDataWord(fb[i]);
      }
      basicCtx.putImageData(basicImage, 0, 0);
    }

    function basicEnv() {
      var canvas = state.basicCanvas;
      var lines = [];
      var env = {
        print: function () {
          var text = Array.prototype.map.call(arguments, String).join(' ');
          lines.push(text);
        },
        input: function (promptText) {
          try {
            return global.prompt ? global.prompt(promptText || '輸入：', '') : '';
          } catch (e) { return ''; }
        },
        cls: function () { canvas.clear(); renderBasicCanvas(); },
        clear: function () { canvas.clear(); renderBasicCanvas(); },
        color: function (index) { canvas.setColor(index); },
        plot: function (x, y, c) { canvas.plot(x, y, c); renderBasicCanvas(); },
        pset: function (x, y, c) { canvas.plot(x, y, c); renderBasicCanvas(); },
        line: function (x0, y0, x1, y1, c) {
          canvas.line(x0, y0, x1, y1, c); renderBasicCanvas();
        },
        rect: function (x, y, w, h, c, filled) {
          canvas.rect(x, y, w, h, c, filled); renderBasicCanvas();
        },
        circle: function (x, y, r, c, filled) {
          canvas.circle(x, y, r, c, filled); renderBasicCanvas();
        },
        text: function (x, y, str, c) {
          canvas.text(x, y, str, c); renderBasicCanvas();
        },
        sprite: function (x, y, tile, palette) {
          canvas.sprite(state.con ? state.con.mem : null, x, y, tile, palette);
          renderBasicCanvas();
        },
        beep: function (freq, ms) { playBeep(freq, ms); },
        note: function (midi, ms) {
          playBeep(UI.midiFreq(midi), ms);
        },
        joy: function () { return currentJoy1(); },
        joypad: function (n) { return n === 2 ? state.joy2 : currentJoy1(); },
        printChunk: function (text, newline) {
          env._printed = true;
          basicOutput.textContent += String(text) + (newline ? '\n' : '');
          basicOutput.scrollTop = basicOutput.scrollHeight;
        },
        textAt: function (tx, ty, str, palette) {
          var palettes = UI.paletteColors(state.con ? state.con.mem : null);
          var pal = palettes[(palette || 0) & 7] || palettes[0];
          canvas.text(tx * 8, ty * 8, str, pal[3].index);
          renderBasicCanvas();
        },
        setTile: function (tx, ty, tile, palette) {
          canvas.sprite(state.con ? state.con.mem : null,
            tx * 8, ty * 8, tile, (palette || 0) & 3);
          renderBasicCanvas();
        },
        setSprite: function (id, x, y, tile, attr) {
          canvas.sprite(state.con ? state.con.mem : null, x, y, tile,
            (attr || 0) & 3, !!((attr || 0) & 0x40), !!((attr || 0) & 0x80));
          renderBasicCanvas();
        },
        scroll: function () { /* BASIC 畫布不捲動 */ },
        palette: function (index, color) {
          try {
            if (state.con && state.con.write) {
              state.con.write(MEM.PALRAM_START + (index & 31), color & 0x3F);
            }
          } catch (e) { /* ignore */ }
        },
        sound: function (channel, freq, vol) {
          ensureAudio();
          try {
            if (state.apu && state.apu.noteOn && freq > 0) {
              var midi = Math.round(69 + 12 * Math.log2(freq / 440));
              state.apu.noteOn(channel & 3, clamp(midi, 0, 127),
                clamp(vol == null ? 12 : vol, 0, 15), { length: 30 });
            } else if (state.apu && state.apu.noteOff) {
              state.apu.noteOff(channel & 3);
            }
          } catch (e) { /* ignore */ }
        },
        noise: function (vol) {
          ensureAudio();
          try {
            if (state.apu && state.apu.noteOn) {
              state.apu.noteOn(3, 60, clamp(vol == null ? 10 : vol, 0, 15),
                { length: 15 });
            }
          } catch (e) { /* ignore */ }
        },
        musicNote: function (channel, midi, freq, vol) {
          ensureAudio();
          try {
            if (state.apu && state.apu.noteOn) {
              state.apu.noteOn(channel & 3, midi,
                clamp(vol == null ? 12 : vol, 0, 15), { length: 30 });
            }
          } catch (e) { /* ignore */ }
        },
        peek: function (addr) {
          return state.con ? UI.readByte(state.con.read || state.con.mem, addr) : 0;
        },
        poke: function (addr, value) {
          try {
            if (state.con && state.con.write) state.con.write(addr, value);
          } catch (e) { /* ignore */ }
        },
        locate: function () { /* 文字游標由輸出區呈現 */ },
        rnd: function (n) {
          return n ? Math.floor(Math.random() * n) : Math.random();
        },
        width: SCREEN_W,
        height: SCREEN_H,
        canvas: canvas,
        console: state.con,
        _lines: lines
      };
      return env;
    }

    function playBeep(freq, ms) {
      ensureAudio();
      try {
        if (state.apu && state.apu.noteOn) {
          var midi = Math.round(69 + 12 *
            Math.log2((freq || 440) / 440));
          state.apu.noteOn(0, clamp(midi, 0, 127), 12,
            { length: Math.max(1, Math.round((ms || 200) / 16.7)) });
          return;
        }
        if (state.apu && state.apu.playSfx) {
          state.apu.playSfx('blip');
          return;
        }
      } catch (e) { /* 落到 WebAudio 直出 */ }
      try {
        var AC = global.AudioContext || global.webkitAudioContext;
        if (!AC) return;
        if (!state._beepCtx) state._beepCtx = new AC();
        var ctx = state._beepCtx;
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = 'square';
        osc.frequency.value = freq || 440;
        gain.gain.value = (state.muted ? 0 : state.volume) * 0.12;
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + (ms || 200) / 1000);
      } catch (e2) { /* 無聲 */ }
    }
    state.playBeep = playBeep;

    function runBasic() {
      if (state.basicRunning) return;
      state.basicRunning = true;
      basicOutput.textContent = '';
      state.basicCanvas.clear();
      renderBasicCanvas();
      var env = basicEnv();
      var result = null;
      try {
        if (emu.BASIC && emu.BASIC.create) {
          var interp = emu.BASIC.create(env);
          result = interp && interp.run
            ? interp.run(basicEditor.value)
            : null;
        }
        if (!result) {
          result = UI.fallbackBasicRun(basicEditor.value, env);
          if (!(emu.BASIC && emu.BASIC.create)) {
            basicOutput.textContent +=
              '（使用內建迷你 BASIC，正式模組尚未載入）\n';
          }
        }
      } catch (err) {
        result = { ok: false, error: err.message };
      }
      state.basicRunning = false;
      renderBasicCanvas();
      if (result) {
        var out = result.output;
        if (Array.isArray(out)) out = out.join('\n');
        if (out && !env._printed && env._lines.join('\n') !== out) {
          basicOutput.textContent += String(out) +
            (String(out).slice(-1) === '\n' ? '' : '\n');
        }
        if (result.ok === false || result.error) {
          var errObj = result.error;
          var errText = errObj && typeof errObj === 'object'
            ? ((errObj.line ? '第 ' + errObj.line + ' 行：' : '') +
               (errObj.msg || errObj.message || '執行失敗'))
            : (errObj || '執行失敗');
          basicOutput.textContent += '❌ 錯誤：' + errText + '\n';
          setStatus('BASIC 執行錯誤');
        } else {
          setStatus('BASIC 執行完成');
        }
      }
      basicOutput.scrollTop = basicOutput.scrollHeight;
    }
    state.runBasic = runBasic;

    function loadBasicFromPath(path) {
      try {
        basicEditor.value = fsRead(path);
        state.basicPath = path;
        updateBasicLineNumbers();
        switchTab('basic');
        setStatus('已開啟 ' + path);
      } catch (err) {
        setStatus('開啟失敗：' + err.message);
      }
    }
    state.loadBasicFromPath = loadBasicFromPath;

    /* ============================================================
     * 分頁 5：編輯器（圖磚 / 地圖 / 精靈）
     * ============================================================ */
    var editorPane = panes.editor;
    var editorToolbar = el('div', 'emu-toolbar', null, editorPane);
    btn('💾 匯出專案 JSON', '', editorToolbar, function () {
      var project = getEditorProject();
      if (!project) return;
      openFileDialog({
        mode: 'save', title: '匯出編輯器專案',
        initialName: 'project.kproj.json',
        onPick: function (path) {
          saveTextToVfs(path, JSON.stringify(project, null, 2),
            '專案已匯出到 ' + path);
        }
      });
    });
    btn('📂 載入專案', '', editorToolbar, function () {
      openFileDialog({
        title: '載入編輯器專案', exts: ['json'],
        onPick: function (path) {
          try {
            var project = JSON.parse(fsRead(path));
            if (state.editorHandle && state.editorHandle.setProject) {
              state.editorHandle.setProject(project);
              setStatus('已載入專案 ' + baseName(path));
            } else {
              setStatus('編輯器尚未掛載，無法載入專案');
            }
          } catch (err) {
            setStatus('載入專案失敗：' + err.message);
          }
        }
      });
    });
    btn('⌨️ 匯出組譯碼', '', editorToolbar, function () {
      var source = editorAsmSource();
      if (source == null) {
        setStatus('編輯器未提供組譯碼匯出');
        return;
      }
      openFileDialog({
        mode: 'save', title: '匯出組譯原始碼',
        initialName: 'editor-export.kasm',
        onPick: function (path) {
          saveTextToVfs(path, source, '組譯碼已匯出到 ' + path);
        }
      });
    });
    btn('📦 匯出卡帶', '', editorToolbar, function () {
      var cart = editorCart();
      if (!cart) {
        setStatus('編輯器未提供卡帶匯出（可先匯出組譯碼再組譯）');
        return;
      }
      openFileDialog({
        mode: 'save', title: '匯出卡帶',
        initialName: UI.safeFileName(cart.title || 'editor-game', 'kcart'),
        onPick: function (path) {
          try {
            saveTextToVfs(path,
              emu.packCart ? emu.packCart(cart) : JSON.stringify(cart),
              '卡帶已匯出到 ' + path);
          } catch (err) {
            setStatus('匯出失敗：' + err.message);
          }
        }
      });
    });
    btn('▶ 匯出並遊玩', 'emu-btn-primary', editorToolbar, function () {
      var cart = editorCart();
      if (cart) {
        loadCartObject(cart, 'editor:' + (cart.title || 'game'),
          cart.title || '編輯器遊戲');
        switchTab('console');
        return;
      }
      var source = editorAsmSource();
      if (source != null && emu.assemble) {
        var asm = emu.assemble(source);
        if (!asm.ok) {
          setStatus('編輯器組譯碼組譯失敗');
          return;
        }
        state.asmResult = asm;
        state.symbols = asm.symbols || {};
        var built = cartFromAsmResult();
        loadCartObject(built, 'editor:asm', built.title);
        switchTab('console');
        return;
      }
      setStatus('編輯器尚未提供可遊玩的匯出');
    });
    btn('↻ 重新掛載', 'emu-btn-ghost', editorToolbar, function () {
      unmountEditorTab();
      mountEditorTab();
    });
    var editorHost = el('div', 'emu-editor-host', null, editorPane);

    function getEditorProject() {
      if (!state.editorHandle) {
        setStatus('編輯器尚未掛載');
        return null;
      }
      try {
        if (state.editorHandle.getProject) {
          return state.editorHandle.getProject();
        }
      } catch (err) {
        setStatus('取得專案失敗：' + err.message);
      }
      setStatus('編輯器未提供 getProject');
      return null;
    }
    function editorAsmSource() {
      var ed = emu.Editor || {};
      var project = null;
      try {
        if (state.editorHandle && state.editorHandle.exportAsm) {
          return state.editorHandle.exportAsm();
        }
        if (ed.exportAsm) {
          project = getEditorProject();
          if (project) return ed.exportAsm(project);
        }
        project = project || getEditorProject();
        if (project) {
          if (typeof project.source === 'string') return project.source;
          if (typeof project.asm === 'string') return project.asm;
          if (typeof project.code === 'string') return project.code;
        }
      } catch (err) {
        setStatus('匯出組譯碼失敗：' + err.message);
      }
      return null;
    }
    function editorCart() {
      var ed = emu.Editor || {};
      try {
        if (state.editorHandle && state.editorHandle.exportCart) {
          return state.editorHandle.exportCart();
        }
        if (state.editorHandle && state.editorHandle.buildCart) {
          return state.editorHandle.buildCart();
        }
        if (ed.exportCart) {
          var project = getEditorProject();
          if (project) return ed.exportCart(project);
        }
        if (ed.buildCart) {
          var proj2 = getEditorProject();
          if (proj2) return ed.buildCart(proj2);
        }
      } catch (err) {
        setStatus('匯出卡帶失敗：' + err.message);
      }
      return null;
    }
    function mountEditorTab() {
      if (state.editorMounted) return;
      editorHost.innerHTML = '';
      if (emu.Editor && emu.Editor.mountEditor) {
        try {
          var project = null;
          if (emu.Editor.createProject) {
            try { project = emu.Editor.createProject(); } catch (e) { project = null; }
          }
          state.editorHandle = emu.Editor.mountEditor(editorHost, {
            project: project,
            console: state.con,
            onChange: function () { /* 編輯器自行管理狀態 */ },
            notify: function (msg) { setStatus(String(msg)); }
          });
          state.editorMounted = true;
          setStatus('編輯器已掛載');
          return;
        } catch (err) {
          editorHost.innerHTML = '';
          el('div', 'emu-placeholder',
            '編輯器掛載失敗：' + err.message, editorHost);
          return;
        }
      }
      var placeholder = el('div', 'emu-placeholder', null, editorHost);
      el('div', 'emu-placeholder-icon', '🎨', placeholder);
      el('div', 'emu-placeholder-title', '圖磚 / 地圖編輯器尚未載入', placeholder);
      el('div', 'emu-placeholder-text',
        '編輯器模組（emu.Editor）平行開發中。掛載後這裡會出現圖磚、' +
        '地圖與精靈編輯工具，並可匯出專案、組譯碼與卡帶到虛擬檔案系統。' +
        '在此之前，可先用組譯器分頁手寫程式，或用除錯器的圖形檢視器查看目前卡帶的圖磚與地圖。',
        placeholder);
      btn('前往除錯器圖形檢視', '', placeholder, function () {
        switchTab('debug');
      });
    }
    function unmountEditorTab() {
      if (state.editorHandle && state.editorHandle.destroy) {
        try { state.editorHandle.destroy(); } catch (e) { /* ignore */ }
      }
      state.editorHandle = null;
      state.editorMounted = false;
      editorHost.innerHTML = '';
    }

    /* ============================================================
     * 分頁 6：音樂（Tracker）
     * ============================================================ */
    var musicPane = panes.music;
    var musicLayout = el('div', 'emu-music-layout', null, musicPane);
    var musicLeft = el('div', 'emu-music-col', null, musicLayout);
    var musicRight = el('div', 'emu-music-col emu-music-col-wide', null, musicLayout);

    var songSection = section(musicLeft, '🎼 內建歌曲');
    var songList = el('div', 'emu-song-list', null, songSection);
    var songActions = el('div', 'emu-row', null, songSection);
    var trackerPlayBtn = btn('▶ 播放', 'emu-btn-primary', songActions,
      toggleTrackerPlay);
    btn('⏹ 停止', '', songActions, stopTracker);
    btn('📂 載入歌曲檔', '', songActions, function () {
      openFileDialog({
        title: '載入歌曲（.ksong / .json）', exts: ['ksong', 'json'],
        onPick: function (path) { loadSongFromPath(path); }
      });
    });
    btn('💾 儲存歌曲', '', songActions, function () {
      if (!state.trackerSong) {
        setStatus('尚未選擇歌曲');
        return;
      }
      openFileDialog({
        mode: 'save', title: '儲存歌曲',
        initialName: UI.safeFileName(
          UI.songTitle(state.trackerSong), 'ksong'),
        onPick: function (path) {
          try {
            var text = emu.Tracker && emu.Tracker.serializeSong
              ? emu.Tracker.serializeSong(state.trackerSong)
              : JSON.stringify(state.trackerSong, null, 2);
            saveTextToVfs(path, typeof text === 'string'
              ? text : JSON.stringify(text, null, 2),
              '歌曲已儲存到 ' + path);
          } catch (err) {
            setStatus('儲存歌曲失敗：' + err.message);
          }
        }
      });
    });
    var trackerInfo = el('div', 'emu-tracker-info', '尚未選擇歌曲', songSection);

    var channelSection = section(musicLeft, '🔊 聲道');
    var channelNames = ['方波 1', '方波 2', '三角波', '噪音'];
    var channelRows = [];
    channelNames.forEach(function (name, ch) {
      var row = el('div', 'emu-channel-row', null, channelSection);
      el('span', 'emu-channel-name', name, row);
      var meter = el('div', 'emu-channel-meter', null, row);
      var meterFill = el('div', 'emu-channel-fill', null, meter);
      var mute = btn('靜音', 'emu-btn-ghost emu-channel-mute', row,
        function () { setChannelMute(ch, !state.channelMutes[ch]); });
      channelRows.push({ meterFill: meterFill, muteBtn: mute });
    });
    function setChannelMute(ch, muted) {
      state.channelMutes[ch] = muted;
      channelRows[ch].muteBtn.classList.toggle('emu-btn-active', muted);
      channelRows[ch].muteBtn.textContent = muted ? '已靜音' : '靜音';
      try {
        if (state.trackerPlayer && state.trackerPlayer.setChannelMuted) {
          state.trackerPlayer.setChannelMuted(ch, muted);
        } else if (state.trackerPlayer && state.trackerPlayer.setMute) {
          state.trackerPlayer.setMute(ch, muted);
        } else if (state.trackerPlayer && state.trackerPlayer.setChannelMute) {
          state.trackerPlayer.setChannelMute(ch, muted);
        } else if (state.apu && state.apu.setMute) {
          state.apu.setMute(ch, muted);
        } else if (state.apu && state.apu.setChannelMute) {
          state.apu.setChannelMute(ch, muted);
        }
      } catch (e) { /* 不支援時僅記錄狀態 */ }
    }

    var sfxSection = section(musicLeft, '🔔 音效測試');
    var sfxGrid = el('div', 'emu-sfx-grid', null, sfxSection);
    function renderSfxButtons() {
      sfxGrid.innerHTML = '';
      UI.sfxNames().forEach(function (name) {
        btn(UI.SFX_LABELS[name] || name, 'emu-sfx-btn', sfxGrid, function () {
          playSfx(name);
        }, name);
      });
    }
    function playSfx(name) {
      ensureAudio();
      try {
        if (state.apu && state.apu.playSfx) {
          state.apu.playSfx(name);
          setStatus('播放音效：' + (UI.SFX_LABELS[name] || name));
          return;
        }
      } catch (e) { /* 落到嗶聲 */ }
      var pitches = {
        coin: 988, jump: 523, laser: 1568, explosion: 98,
        powerup: 784, hit: 196, blip: 880, gameover: 262
      };
      playBeep(pitches[name] || 660, name === 'explosion' ? 400 : 160);
      setStatus('播放音效（備援嗶聲）：' + (UI.SFX_LABELS[name] || name));
    }

    var pianoSection = section(musicLeft, '🎹 試音鍵盤');
    var pianoRow = el('div', 'emu-piano', null, pianoSection);
    [60, 62, 64, 65, 67, 69, 71, 72].forEach(function (midi) {
      var key = btn(UI.noteName(midi), 'emu-piano-key', pianoRow, function () {
        ensureAudio();
        try {
          if (state.apu && state.apu.noteOn) {
            state.apu.noteOn(0, midi, 12, { length: 20 });
            return;
          }
        } catch (e) { /* fallthrough */ }
        playBeep(UI.midiFreq(midi), 300);
      });
      key.title = UI.noteName(midi) + ' ' +
        Math.round(UI.midiFreq(midi)) + 'Hz';
    });
    el('div', 'emu-hint', 'C4–C5 白鍵試音，走方波聲道 1。', pianoSection);

    var patternSection = section(musicRight, '🎛️ Pattern');
    var patternControls = el('div', 'emu-row', null, patternSection);
    el('span', 'emu-field-label', 'Pattern', patternControls);
    var patternSelect = selectBox('emu-pattern-select',
      [{ value: '0', label: '0' }], '0');
    patternControls.appendChild(patternSelect);
    var patternPosLabel = el('span', 'emu-pattern-pos', '', patternControls);
    patternSelect.addEventListener('change', function () {
      refreshTrackerGrid(true);
    });
    var patternGrid = el('div', 'emu-pattern-grid', null, patternSection);
    el('div', 'emu-empty', '選擇歌曲後顯示 pattern', patternGrid);

    function demoSongs() {
      return (emu.Tracker && emu.Tracker.DEMO_SONGS) || [];
    }
    function renderSongList() {
      songList.innerHTML = '';
      var songs = demoSongs();
      if (!songs.length) {
        el('div', 'emu-empty',
          '音樂模組尚未載入（emu.Tracker.DEMO_SONGS 為空）；' +
          '仍可測試音效與試音鍵盤，或載入歌曲檔。', songList);
        return;
      }
      songs.forEach(function (song, i) {
        var item = el('div', 'emu-song-item', null, songList);
        if (state.trackerSong === song) item.classList.add('emu-song-active');
        var main = el('div', 'emu-song-main', null, item);
        el('div', 'emu-song-title', UI.songTitle(song, i), main);
        var meta = [];
        if (song.author) meta.push(song.author);
        if (song.tempo || song.bpm) meta.push((song.tempo || song.bpm) + ' BPM');
        if (song.patterns) meta.push(song.patterns.length + ' patterns');
        if (meta.length) el('div', 'emu-song-meta', meta.join('・'), main);
        btn('▶', 'emu-btn-primary', item, function () {
          selectSong(song);
          startTracker();
        });
        btn('選擇', 'emu-btn-ghost', item, function () { selectSong(song); });
      });
    }
    function selectSong(song) {
      stopTracker();
      state.trackerSong = song;
      trackerInfo.textContent = '已選擇：' + UI.songTitle(song) +
        (song && (song.tempo || song.bpm)
          ? '・' + (song.tempo || song.bpm) + ' BPM' : '');
      var count = song && song.patterns ? song.patterns.length : 1;
      patternSelect.innerHTML = '';
      for (var i = 0; i < count; i++) {
        var o = el('option', null, String(i), patternSelect);
        o.value = String(i);
      }
      renderSongList();
      refreshTrackerGrid(true);
    }
    function loadSongFromPath(path) {
      try {
        var text = fsRead(path);
        var song = emu.Tracker && emu.Tracker.parseSong
          ? emu.Tracker.parseSong(text)
          : JSON.parse(text);
        selectSong(song);
        switchTab('music');
        setStatus('已載入歌曲 ' + baseName(path));
      } catch (err) {
        setStatus('載入歌曲失敗：' + err.message);
      }
    }
    state.loadSongFromPath = loadSongFromPath;

    function startTracker() {
      if (!state.trackerSong) {
        var songs = demoSongs();
        if (songs.length) selectSong(songs[0]);
        else { setStatus('沒有可播放的歌曲'); return; }
      }
      ensureAudio();
      if (!state.apu) createApu();
      stopTrackerPlayerOnly();
      if (emu.Tracker && emu.Tracker.createPlayer && state.apu) {
        try {
          state.trackerPlayer = emu.Tracker.createPlayer(
            state.apu, state.trackerSong, { driveApu: false });
          if (state.trackerPlayer.play) state.trackerPlayer.play();
          else if (state.trackerPlayer.start) state.trackerPlayer.start();
          state.trackerPlaying = true;
        } catch (err) {
          setStatus('播放器建立失敗：' + err.message);
          state.trackerPlayer = null;
        }
      } else {
        setStatus('Tracker 播放器尚未載入，無法播放');
      }
      trackerPlayBtn.textContent = state.trackerPlaying ? '⏸ 暫停' : '▶ 播放';
      if (state.trackerPlaying) {
        setStatus('播放中：' + UI.songTitle(state.trackerSong));
      }
    }
    function stopTrackerPlayerOnly() {
      if (state.trackerPlayer) {
        try {
          if (state.trackerPlayer.stop) state.trackerPlayer.stop();
          else if (state.trackerPlayer.pause) state.trackerPlayer.pause();
        } catch (e) { /* ignore */ }
      }
      state.trackerPlayer = null;
      state.trackerPlaying = false;
    }
    function stopTracker() {
      stopTrackerPlayerOnly();
      trackerPlayBtn.textContent = '▶ 播放';
      patternPosLabel.textContent = '';
      refreshTrackerGrid(true);
    }
    function toggleTrackerPlay() {
      if (state.trackerPlaying && state.trackerPlayer) {
        try {
          if (state.trackerPlayer.pause) {
            state.trackerPlayer.pause();
            state.trackerPlaying = false;
            trackerPlayBtn.textContent = '▶ 繼續';
            return;
          }
        } catch (e) { /* fallthrough */ }
        stopTracker();
        return;
      }
      if (!state.trackerPlaying && state.trackerPlayer &&
          state.trackerPlayer.play) {
        ensureAudio();
        try {
          state.trackerPlayer.play();
          state.trackerPlaying = true;
          trackerPlayBtn.textContent = '⏸ 暫停';
          return;
        } catch (e) { /* fallthrough */ }
      }
      startTracker();
    }

    function trackerPosition() {
      var player = state.trackerPlayer;
      if (!player) return null;
      try {
        if (typeof player.getPosition === 'function') {
          return player.getPosition();
        }
        if (player.position) return player.position;
        if (player.row != null || player.pattern != null) {
          return { row: player.row || 0, pattern: player.pattern || 0 };
        }
        if (player.currentRow != null) {
          return {
            row: player.currentRow,
            pattern: player.currentPattern || 0
          };
        }
      } catch (e) { /* ignore */ }
      return null;
    }

    function refreshTrackerGrid(force) {
      var now = Date.now();
      if (!force && now - state.lastTrackerRefresh < 120) return;
      state.lastTrackerRefresh = now;
      var song = state.trackerSong;
      patternGrid.innerHTML = '';
      if (!song) {
        el('div', 'emu-empty', '選擇歌曲後顯示 pattern', patternGrid);
        return;
      }
      var pos = trackerPosition();
      var patternIndex = pos && pos.pattern != null
        ? pos.pattern
        : Number(patternSelect.value || 0);
      if (String(patternIndex) !== patternSelect.value &&
          patternSelect.options[patternIndex]) {
        patternSelect.value = String(patternIndex);
      }
      var rows = UI.patternRows(song, patternIndex);
      if (!rows.length) {
        el('div', 'emu-empty',
          '此歌曲沒有可顯示的 pattern 資料（示意）', patternGrid);
        return;
      }
      var channelCount = Math.max.apply(null,
        rows.map(function (r) { return r.length; }).concat([4]));
      var table = el('table', 'emu-pattern-table', null, patternGrid);
      var thead = el('thead', null, null, table);
      var headRow = el('tr', null, null, thead);
      el('th', null, '列', headRow);
      for (var ch = 0; ch < channelCount; ch++) {
        el('th', null, channelNames[ch] || ('聲道 ' + (ch + 1)), headRow);
      }
      var tbody = el('tbody', null, null, table);
      rows.forEach(function (cells, rowIndex) {
        var tr = el('tr', null, null, tbody);
        if (pos && pos.row === rowIndex) tr.classList.add('emu-pattern-current');
        if (rowIndex % 4 === 0) tr.classList.add('emu-pattern-beat');
        el('td', 'emu-pattern-rownum', hex(rowIndex, 2), tr);
        for (var c = 0; c < channelCount; c++) {
          var cell = cells[c];
          var td = el('td', 'emu-pattern-cell',
            cell ? cell.text : '···', tr);
          if (cell && cell.note != null && cell.note > 0) {
            td.classList.add('emu-pattern-note');
          }
          if (state.channelMutes[c]) td.classList.add('emu-pattern-muted');
        }
      });
      patternPosLabel.textContent = pos
        ? 'Pattern ' + patternIndex + '・列 ' + (pos.row || 0)
        : 'Pattern ' + patternIndex + '（唯讀檢視）';
      /* 聲道電平（示意：播放時依列位置跳動） */
      channelRows.forEach(function (row, ch2) {
        var level = 0;
        if (state.trackerPlaying && pos && rows[pos.row]) {
          var cell2 = rows[pos.row][ch2];
          level = cell2 && cell2.note ? 55 + ((pos.row * 7 + ch2 * 13) % 40) : 8;
        }
        if (state.channelMutes[ch2]) level = 0;
        row.meterFill.style.width = level + '%';
      });
    }
    state.refreshTrackerGrid = refreshTrackerGrid;

    /* ============================================================
     * 輸入：鍵盤 / 實體手把
     * ============================================================ */
    var pressedKeys = {};
    function recomputeJoyKeys() {
      var bits = 0;
      Object.keys(pressedKeys).forEach(function (key) {
        if (pressedKeys[key]) bits |= UI.keyToJoy(key, settings.keymap);
      });
      state.joyKeys = bits;
    }
    function rootHasFocus() {
      var active = document.activeElement;
      return active === root || root.contains(active) ||
        state.pointerInside;
    }
    on(root, 'pointerdown', function () {
      state.pointerInside = true;
      if (!isFormTarget(document.activeElement)) root.focus();
    });
    on(root, 'pointerenter', function () { state.pointerInside = true; });
    on(root, 'pointerleave', function () {
      state.pointerInside = false;
      pressedKeys = {};
      recomputeJoyKeys();
      setRewinding(false);
    });

    on(document, 'keydown', function (ev) {
      if (state.closed || !rootHasFocus()) return;
      var key = UI.normalizeKey(ev.key);
      /* 按鍵重綁擷取 */
      if (state.remapTarget != null) {
        ev.preventDefault();
        if (key !== 'escape') {
          settings.keymap = UI.remapKey(settings.keymap,
            state.remapTarget, key, false);
          persistSettings();
          setStatus('已綁定 ' + UI.prettyKey(key));
        } else {
          setStatus('取消重綁');
        }
        state.remapTarget = null;
        renderKeymap();
        return;
      }
      if (isFormTarget(ev.target)) return;
      /* 存檔槽快捷鍵 */
      var slotMatch = key.match(/^f([5-8])$/);
      if (slotMatch) {
        ev.preventDefault();
        var slot = Number(slotMatch[1]) - 4;
        if (ev.shiftKey) loadSlot(slot);
        else saveSlot(slot);
        return;
      }
      var joyBit = UI.keyToJoy(key, settings.keymap);
      if (joyBit) {
        ev.preventDefault();
        pressedKeys[key] = true;
        recomputeJoyKeys();
        ensureAudio();
        return;
      }
      switch (key) {
        case 'p':
          ev.preventDefault();
          setPaused(!state.paused);
          break;
        case 'r':
          ev.preventDefault();
          setRewinding(true);
          break;
        case 'f':
          ev.preventDefault();
          toggleBigScreen();
          break;
        case 'm':
          ev.preventDefault();
          setMuted(!state.muted);
          break;
        case '+':
        case '=':
          ev.preventDefault();
          cycleSpeed(1);
          break;
        case '-':
        case '_':
          ev.preventDefault();
          cycleSpeed(-1);
          break;
        case '1': case '2': case '3':
        case '4': case '5': case '6':
          if (ev.altKey) {
            ev.preventDefault();
            switchTab(tabDefs[Number(key) - 1].id);
          }
          break;
        default:
          break;
      }
    });
    on(document, 'keyup', function (ev) {
      var key = UI.normalizeKey(ev.key);
      if (pressedKeys[key]) {
        pressedKeys[key] = false;
        recomputeJoyKeys();
      }
      if (key === 'r') setRewinding(false);
    });
    on(global, 'blur', function () {
      pressedKeys = {};
      recomputeJoyKeys();
      setRewinding(false);
    });
    function cycleSpeed(dir) {
      var values = UI.SPEEDS.map(function (s) { return s.value; });
      var idx = values.indexOf(state.speed);
      idx = clamp(idx + dir, 0, values.length - 1);
      setSpeed(values[idx]);
    }

    function pollGamepad() {
      state.joyPad = 0;
      var name = null;
      try {
        if (navigator.getGamepads) {
          var pads = navigator.getGamepads();
          for (var i = 0; i < pads.length; i++) {
            if (pads[i] && pads[i].connected) {
              state.joyPad = UI.gamepadToJoy(pads[i]);
              name = pads[i].id;
              break;
            }
          }
        }
      } catch (e) { /* ignore */ }
      if (name !== state.gamepadName) {
        state.gamepadName = name;
        padStatus.textContent = name
          ? '實體手把：' + name.slice(0, 48)
          : '實體手把：未偵測到';
      }
    }
    on(global, 'gamepadconnected', function (ev) {
      setStatus('手把已連接：' + (ev.gamepad ? ev.gamepad.id.slice(0, 40) : ''));
      ensureAudio();
    });
    on(global, 'gamepaddisconnected', function () {
      setStatus('手把已斷開');
    });

    /* ============================================================
     * 主迴圈
     * ============================================================ */
    function mainLoop(ts) {
      if (state.closed) return;
      state.rafId = global.requestAnimationFrame(mainLoop);
      var elapsed = state.lastTs ? ts - state.lastTs : 16.7;
      state.lastTs = ts;
      pollGamepad();
      var joy = currentJoy1();
      var joyNames = UI.joyBitsToNames(joy);
      joyLabel.textContent = '手把：' + (joyNames.length ? joyNames.join(' ') : '—');

      if (state.power && state.rewinding) {
        rewindStep();
        state.fps.tick(ts);
      } else if (state.power && !state.paused) {
        var due = UI.framesDue(elapsed, state.speed, state.accumulator, 8);
        state.accumulator = due.remainder;
        for (var i = 0; i < due.frames; i++) {
          stepOneFrame();
          if (state.paused) break; // 中斷點命中
        }
        if (due.frames > 0) {
          renderScreen();
          state.fps.tick(ts);
        }
      }

      /* Tracker 逐幀推進（若播放器需要外部 tick） */
      if (state.trackerPlaying && state.trackerPlayer) {
        try {
          if (state.trackerPlayer.stepFrame) {
            if (!state.trackerPlayer.stepFrame()) {
              state.trackerPlaying = false;
              trackerPlayBtn.textContent = '▶ 播放';
            }
          } else if (state.trackerPlayer.update) {
            state.trackerPlayer.update(elapsed / 1000);
          }
        } catch (e) { /* ignore */ }
        if (state.tab === 'music') refreshTrackerGrid(false);
      }

      if (state.tab === 'debug' && !state.paused) {
        refreshDebugger(false);
      }
      headerFps.textContent = state.power && !state.paused
        ? Math.round(state.fps.fps) + ' FPS'
        : '— FPS';
      statusRight.textContent =
        (state.con && state.con.isFallback ? '示範主機・' : '') +
        '幀 ' + (state.con ? (state.con.frame || 0) : 0) +
        '・速度 ' + (state.speed === 'turbo' ? 'Turbo' : state.speed + '×');
    }

    /* ============================================================
     * 初始化與參數處理
     * ============================================================ */
    function openArgFile(path) {
      if (!path || !fs()) return false;
      var kind = UI.fileKind(path);
      try {
        if (kind === 'cart') {
          loadCartFromPath(path);
          return true;
        }
        if (kind === 'asm') {
          loadAsmFromPath(path);
          return true;
        }
        if (kind === 'basic') {
          loadBasicFromPath(path);
          return true;
        }
        if (kind === 'song') {
          loadSongFromPath(path);
          return true;
        }
        /* 未知副檔名：試著當卡帶解析 */
        var text = fsRead(path);
        if (text && text.indexOf('KCART1') >= 0) {
          loadCartFromPath(path);
          return true;
        }
      } catch (err) {
        setStatus('開啟檔案失敗：' + err.message);
      }
      return false;
    }

    function init() {
      seedGamesFolder();
      createApu();
      newConsole(null);
      renderLibrary();
      renderKeymap();
      renderSfxButtons();
      renderSongList();
      refreshAsmExamples();
      refreshBasicExamples();
      updateLineNumbers();
      updateBasicLineNumbers();
      applyCrt();
      setSpeed(state.speed);
      if (settings.scale === 'big') root.classList.add('emu-big');
      refreshSlots();
      renderBasicCanvas();
      switchTab(state.tab);
      renderScreen();
      refreshDebugger(true);

      var argPath = args.file || args.path || null;
      var opened = argPath ? openArgFile(argPath) : false;
      if (!opened && settings.lastCartId && emu.GAMES) {
        var last = emu.GAMES.filter(function (g) {
          return g.id === settings.lastCartId;
        })[0];
        if (last) {
          loadGame(last);
          setStatus('已還原上次遊玩的卡帶「' +
            (last.title || last.id) + '」');
        }
      }
      if (!state.cart) {
        setHeaderStatus('選擇一款卡帶開始遊玩');
      }
      state.rafId = global.requestAnimationFrame(mainLoop);
      setTimeout(function () { root.focus(); }, 0);
    }

    function cleanup() {
      if (state.closed) return;
      state.closed = true;
      if (state.rafId != null && global.cancelAnimationFrame) {
        global.cancelAnimationFrame(state.rafId);
      }
      state.rafId = null;
      stopTrackerPlayerOnly();
      try {
        if (state.audioOut && state.audioOut.stop) state.audioOut.stop();
      } catch (e) { /* ignore */ }
      try {
        if (state._beepCtx && state._beepCtx.close) state._beepCtx.close();
      } catch (e2) { /* ignore */ }
      unmountEditorTab();
      state.listeners.forEach(function (entry) {
        try {
          entry.target.removeEventListener(entry.type, entry.fn, entry.opts);
        } catch (e3) { /* ignore */ }
      });
      state.listeners.length = 0;
      state.timers.forEach(function (t) { clearTimeout(t); clearInterval(t); });
      persistSettings();
    }
    state.cleanup = cleanup;
    if (win && win.onClose) {
      win.onClose(function () { cleanup(); });
    }

    init();
    return state;
  }

  UI.createInstance = createInstance;
  UI.seedGamesFolder = seedGamesFolder;

  /* ---------------- 註冊應用程式 ---------------- */
  if (KOS.registerApp) {
    KOS.registerApp({
      id: 'emu',
      name: 'WhiskyBoss 主機',
      icon: '🕹️',
      category: '遊戲',
      width: 980,
      height: 680,
      open: function (args, win) {
        return createInstance(args || {}, win);
      }
    });
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = UI;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
