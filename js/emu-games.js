// WhiskyBoss 主機 KC-8 — 內建遊戲卡帶（emu-games.js）
//
// 本檔提供六款可直接遊玩的 KC-8 遊戲，全部以 KC-8 組合語言
// 原始碼字串形式存在，執行期由 emu.assemble 組譯成卡帶：
//   1. snake      貪吃蛇
//   2. breakout   打磚塊
//   3. platformer 平台跳躍（橫向捲動關卡）
//   4. shooter    太空射擊（波次、Boss、星空捲動）
//   5. sokoban    推箱子（六關、可復原）
//   6. pong       乒乓（1P 對 AI / 2P）
//
// 設計原則（為了讓組譯結果確定且可攜）：
// - 只使用最核心的組譯器功能：.org / .entry / .nmi / .irq /
//   .byte、標籤、區域標籤 @foo、NAME = expr 常數、6502 定址。
// - 圖磚、字型、色盤、文字全部以 .byte 資料放在 ROM，開機時
//   由共用函式庫複製到 pattern / palram，不依賴 .tile、
//   .palette、.text 等指令的細節語法。
// - 字型圖磚放在 tile 96 起（tile = ASCII + 64），遊戲圖磚
//   使用 tile 1..95，tile 0 為空白。print_text 直接把
//   ASCII 字串轉成圖磚編號寫入 tilemap。
// - 共用函式庫（COMMON_ASM）前置於每款遊戲：中斷處理、
//   清除記憶體/畫面、區塊複製、tilemap 存取、文字與數字
//   輸出、嗶聲/噪音、手把讀取（含按下邊緣偵測）、亂數取模、
//   精靈設定等。遊戲專屬變數使用 zero page $10-$DF，
//   共用變數保留 $E0-$FF，陣列使用 RAM $0200 起。
// - 所有變數開機清零（clear_ram 清除 $0000-$00FF 與
//   $0200-$1FFF，保留硬體堆疊頁 $0100），不讀未初始化 RAM。
// - 分支距離刻意控制在短距離內，遠距離跳轉一律用
//   「反向分支跳過 JMP」的 trampoline 寫法。
(function (global) {
  'use strict';
  var KOS = global.KOS = global.KOS || {};
  var emu = KOS.emu = KOS.emu || {};

  /* ==========================================================
   * 組譯原始碼產生工具（JS 端）
   * ========================================================== */

  // 把一張 8x8 圖磚（字串列，字元 . 1 2 3）轉成 2bpp .byte 列。
  // 格式與 emu-core 的 encodeTile 相同：plane0 八列在前，
  // plane1 八列在後，MSB 在左。
  function tileByteLines(name, rows) {
    var plane0 = [];
    var plane1 = [];
    for (var y = 0; y < 8; y++) {
      var lo = 0;
      var hi = 0;
      var row = rows[y] || '';
      for (var x = 0; x < 8; x++) {
        var ch = row[x] || '.';
        var v = (ch >= '1' && ch <= '3') ? (ch.charCodeAt(0) - 48) : 0;
        var bit = 7 - x;
        if (v & 1) lo |= (1 << bit);
        if (v & 2) hi |= (1 << bit);
      }
      plane0.push(lo);
      plane1.push(hi);
    }
    function fmt(bytes) {
      return bytes.map(function (b) {
        return '$' + ('0' + b.toString(16).toUpperCase()).slice(-2);
      }).join(',');
    }
    return '; tile ' + name + '\n' +
      '        .byte ' + fmt(plane0) + '\n' +
      '        .byte ' + fmt(plane1) + '\n';
  }

  // tiles: [[CONST_NAME, rows], ...]，編號由 1 起（0 為空白）。
  // 產生 TILE_xxx = n 常數宣告。
  function tileConstants(tiles) {
    var out = '';
    for (var i = 0; i < tiles.length; i++) {
      out += tiles[i][0] + ' = ' + (i + 1) + '\n';
    }
    return out;
  }

  // 產生 tile_data 資料區：先放空白 tile 0，再依序放遊戲圖磚。
  function tileDataAsm(tiles) {
    var out = '; ---- pattern data: tile 0 blank, then game tiles ----\n';
    out += 'tile_data:\n';
    out += tileByteLines('TILE_BLANK (0)', [
      '........', '........', '........', '........',
      '........', '........', '........', '........'
    ]);
    for (var i = 0; i < tiles.length; i++) {
      out += tileByteLines(tiles[i][0] + ' (' + (i + 1) + ')', tiles[i][1]);
    }
    return out;
  }

  function tileDataBytes(tiles) {
    return (tiles.length + 1) * 16;
  }

  // 文字字串 -> .byte ASCII 碼 + 結尾 0（print_text 用）。
  function textAsm(label, str) {
    var codes = [];
    for (var i = 0; i < str.length; i++) codes.push(str.charCodeAt(i));
    codes.push(0);
    return label + ': ; "' + str + '"\n' +
      '        .byte ' + codes.join(',') + '\n';
  }

  // 32 色色盤資料（背景 4 組 + 精靈 4 組，主色盤索引）。
  function paletteAsm(values) {
    var out = 'palette_data:\n';
    for (var g = 0; g < 8; g++) {
      var row = values.slice(g * 4, g * 4 + 4).map(function (b) {
        return '$' + ('0' + b.toString(16).toUpperCase()).slice(-2);
      });
      out += '        .byte ' + row.join(',') +
        (g < 4 ? ' ; bg palette ' + g : ' ; sprite palette ' + (g - 4)) + '\n';
    }
    return out;
  }

  // 位元組陣列 -> .byte 列（每列 perRow 個），附標籤。
  function bytesAsm(label, bytes, perRow) {
    perRow = perRow || 16;
    var out = label + ':\n';
    for (var i = 0; i < bytes.length; i += perRow) {
      out += '        .byte ' + bytes.slice(i, i + perRow).join(',') + '\n';
    }
    return out;
  }

  /* ==========================================================
   * 內建字型（ASCII 32-90，tile = ASCII + 64，前景像素值 3）
   * 每個字元 8 列點陣；未定義字元以空白代替。
   * ========================================================== */
  var FONT_GLYPHS = {
    ' ': ['........', '........', '........', '........', '........', '........', '........', '........'],
    '!': ['...##...', '...##...', '...##...', '...##...', '...##...', '........', '...##...', '........'],
    "'": ['...##...', '...##...', '...#....', '........', '........', '........', '........', '........'],
    '(': ['.....##.', '....#...', '...#....', '...#....', '...#....', '....#...', '.....##.', '........'],
    ')': ['.##.....', '...#....', '....#...', '....#...', '....#...', '...#....', '.##.....', '........'],
    '*': ['........', '#..#..#.', '.#.#.#..', '..###...', '.#.#.#..', '#..#..#.', '........', '........'],
    '+': ['........', '...#....', '...#....', '.#####..', '...#....', '...#....', '........', '........'],
    '-': ['........', '........', '........', '.#####..', '........', '........', '........', '........'],
    '.': ['........', '........', '........', '........', '........', '........', '...##...', '........'],
    '/': ['.......#', '......#.', '.....#..', '....#...', '...#....', '..#.....', '.#......', '........'],
    '0': ['..####..', '.#....#.', '.#...##.', '.#..#.#.', '.#.#..#.', '.##...#.', '..####..', '........'],
    '1': ['...#....', '..##....', '.#.#....', '...#....', '...#....', '...#....', '.#####..', '........'],
    '2': ['..####..', '.#....#.', '......#.', '....##..', '...#....', '..#.....', '.######.', '........'],
    '3': ['..####..', '.#....#.', '......#.', '...###..', '......#.', '.#....#.', '..####..', '........'],
    '4': ['....##..', '...#.#..', '..#..#..', '.#...#..', '.######.', '.....#..', '.....#..', '........'],
    '5': ['.######.', '.#......', '.#####..', '......#.', '......#.', '.#....#.', '..####..', '........'],
    '6': ['..####..', '.#....#.', '.#......', '.#####..', '.#....#.', '.#....#.', '..####..', '........'],
    '7': ['.######.', '......#.', '.....#..', '....#...', '...#....', '...#....', '...#....', '........'],
    '8': ['..####..', '.#....#.', '.#....#.', '..####..', '.#....#.', '.#....#.', '..####..', '........'],
    '9': ['..####..', '.#....#.', '.#....#.', '..#####.', '......#.', '.#....#.', '..####..', '........'],
    ':': ['........', '...##...', '...##...', '........', '........', '...##...', '...##...', '........'],
    '<': ['.....#..', '....#...', '...#....', '..#.....', '...#....', '....#...', '.....#..', '........'],
    '=': ['........', '........', '.#####..', '........', '.#####..', '........', '........', '........'],
    '>': ['..#.....', '...#....', '....#...', '.....#..', '....#...', '...#....', '..#.....', '........'],
    '?': ['..####..', '.#....#.', '......#.', '....##..', '...#....', '........', '...#....', '........'],
    'A': ['..####..', '.#....#.', '.#....#.', '.######.', '.#....#.', '.#....#.', '.#....#.', '........'],
    'B': ['.#####..', '.#....#.', '.#....#.', '.#####..', '.#....#.', '.#....#.', '.#####..', '........'],
    'C': ['..####..', '.#....#.', '.#......', '.#......', '.#......', '.#....#.', '..####..', '........'],
    'D': ['.####...', '.#...#..', '.#....#.', '.#....#.', '.#....#.', '.#...#..', '.####...', '........'],
    'E': ['.######.', '.#......', '.#......', '.#####..', '.#......', '.#......', '.######.', '........'],
    'F': ['.######.', '.#......', '.#......', '.#####..', '.#......', '.#......', '.#......', '........'],
    'G': ['..####..', '.#....#.', '.#......', '.#..###.', '.#....#.', '.#....#.', '..###.#.', '........'],
    'H': ['.#....#.', '.#....#.', '.#....#.', '.######.', '.#....#.', '.#....#.', '.#....#.', '........'],
    'I': ['.#####..', '...#....', '...#....', '...#....', '...#....', '...#....', '.#####..', '........'],
    'J': ['.######.', '......#.', '......#.', '......#.', '......#.', '.#....#.', '..####..', '........'],
    'K': ['.#....#.', '.#...#..', '.#..#...', '.###....', '.#..#...', '.#...#..', '.#....#.', '........'],
    'L': ['.#......', '.#......', '.#......', '.#......', '.#......', '.#......', '.######.', '........'],
    'M': ['.#....#.', '.##..##.', '.#.##.#.', '.#.##.#.', '.#....#.', '.#....#.', '.#....#.', '........'],
    'N': ['.#....#.', '.##...#.', '.#.#..#.', '.#..#.#.', '.#...##.', '.#....#.', '.#....#.', '........'],
    'O': ['..####..', '.#....#.', '.#....#.', '.#....#.', '.#....#.', '.#....#.', '..####..', '........'],
    'P': ['.#####..', '.#....#.', '.#....#.', '.#####..', '.#......', '.#......', '.#......', '........'],
    'Q': ['..####..', '.#....#.', '.#....#.', '.#....#.', '.#.#..#.', '.#..#.#.', '..##.#..', '........'],
    'R': ['.#####..', '.#....#.', '.#....#.', '.#####..', '.#..#...', '.#...#..', '.#....#.', '........'],
    'S': ['..####..', '.#....#.', '.#......', '..####..', '......#.', '.#....#.', '..####..', '........'],
    'T': ['.######.', '...#....', '...#....', '...#....', '...#....', '...#....', '...#....', '........'],
    'U': ['.#....#.', '.#....#.', '.#....#.', '.#....#.', '.#....#.', '.#....#.', '..####..', '........'],
    'V': ['.#....#.', '.#....#.', '.#....#.', '.#....#.', '.#....#.', '..#..#..', '...##...', '........'],
    'W': ['.#....#.', '.#....#.', '.#....#.', '.#.##.#.', '.#.##.#.', '.##..##.', '.#....#.', '........'],
    'X': ['.#....#.', '..#..#..', '...##...', '...##...', '..#..#..', '.#....#.', '.#....#.', '........'],
    'Y': ['.#....#.', '.#....#.', '..#..#..', '...##...', '...#....', '...#....', '...#....', '........'],
    'Z': ['.######.', '......#.', '.....#..', '....#...', '...#....', '..#.....', '.######.', '........']
  };

  // 產生 font_data：ASCII 32..90 共 59 張圖磚，前景像素值 3
  // （plane0 與 plane1 相同），複製到 pattern tile 96 起。
  function fontAsm() {
    var out = '; ---- font data: ASCII 32-90, tile = ASCII + 64 ----\n';
    out += 'font_data:\n';
    var blank = FONT_GLYPHS[' '];
    for (var code = 32; code <= 90; code++) {
      var ch = String.fromCharCode(code);
      var rows = FONT_GLYPHS[ch] || blank;
      var bytes = [];
      for (var y = 0; y < 8; y++) {
        var b = 0;
        for (var x = 0; x < 8; x++) {
          if (rows[y][x] === '#') b |= (1 << (7 - x));
        }
        bytes.push(b);
      }
      var fmt = bytes.map(function (v) {
        return '$' + ('0' + v.toString(16).toUpperCase()).slice(-2);
      }).join(',');
      out += '; char ' + code + (ch === ' ' ? ' (space)' : ' ' + ch) + '\n';
      out += '        .byte ' + fmt + '\n';
      out += '        .byte ' + fmt + '\n';
    }
    return out;
  }

  /* ==========================================================
   * 共用組合語言函式庫（前置於每款遊戲）
   *
   * 暫存器/變數約定：
   * - ptr_lo/hi  通用來源指標；dst_lo/hi 通用目的指標
   * - cnt_lo/hi  copy_block 長度
   * - tmp0..tmp3 子程式參數（各子程式文件註明）
   * - cell_x/y   tilemap 座標暫存
   * - joy        目前手把狀態；joy_pressed 本幀新按下
   * - frame_cnt  NMI 每幀遞增
   * 遊戲變數請用 $10-$DF，陣列用 $0200 起的 RAM。
   * ========================================================== */
  var COMMON_ASM = `
; ============================================================
; KC-8 shared game library
; Memory: RAM $0000-$7FFF, ROM $8000-$BFFF, pattern $C000,
; tilemap $D000, palmap $D400, attrmap $D800, OAM $E000,
; palram $E100, IO $F000. Screen 256x240, map 32x32.
; ============================================================
        .org $8000

; ---- IO registers ----
PPUCTRL = $F000
PPUMASK = $F001
PPUSTATUS = $F002
SCROLLX = $F003
SCROLLY = $F004
JOYPAD1 = $F005
JOYPAD2 = $F006
BANKREG = $F007
FRAMELO = $F008
FRAMEHI = $F009
RNGREG = $F00A
SQ1_LO = $F010
SQ1_HI = $F011
SQ1_VOL = $F012
NOISE_PER = $F01B
NOISE_VOL = $F01C

; ---- joypad bits ----
JOY_A = $01
JOY_B = $02
JOY_SELECT = $04
JOY_START = $08
JOY_UP = $10
JOY_DOWN = $20
JOY_LEFT = $40
JOY_RIGHT = $80
JOY_START_A = $09
JOY_A_UP = $11
JOY_DIRS = $F0

; ---- shared zero-page variables ($E0-$FF) ----
ptr_lo = $E0
ptr_hi = $E1
dst_lo = $E2
dst_hi = $E3
cnt_lo = $E4
cnt_hi = $E5
tmp0 = $E6
tmp1 = $E7
tmp2 = $E8
tmp3 = $E9
cell_x = $EA
cell_y = $EB
num_lo = $EC
num_hi = $ED
frame_cnt = $EE
joy = $EF
joy_prev = $F0
joy_pressed = $F1
snd_timer = $F2
noise_timer = $F3
save_a = $F4
save_x = $F5
save_y = $F6
rand_tmp = $F7

; ------------------------------------------------------------
; nmi_handler: runs once per frame (vblank). Advances the
; frame counter and counts down sound timers, switching the
; square / noise channels off when their time expires.
; ------------------------------------------------------------
nmi_handler:
        INC frame_cnt
        LDA snd_timer
        BEQ @noise
        DEC snd_timer
        BNE @noise
        LDA #0
        STA SQ1_HI
@noise:
        LDA noise_timer
        BEQ @done
        DEC noise_timer
        BNE @done
        LDA #0
        STA NOISE_VOL
@done:
        RTI

; irq_handler: unused by the built-in games.
irq_handler:
        RTI

; ------------------------------------------------------------
; init_common: set up stack, blank the display, clear RAM
; and screen, install the font. The game then copies its own
; tiles and palette and enables the PPU with #$E0.
; ------------------------------------------------------------
init_common:
        SEI
        ; preserve our return address across the stack reset
        PLA
        STA save_a
        PLA
        STA save_x
        LDX #$FF
        TXS
        LDA save_x
        PHA
        LDA save_a
        PHA
        LDA #0
        STA PPUCTRL
        STA PPUMASK
        STA SCROLLX
        STA SCROLLY
        JSR stop_sound
        JSR clear_ram
        JSR clear_screen
        JSR copy_font
        CLI
        RTS

; ------------------------------------------------------------
; clear_ram: zero zero-page and RAM pages $02-$1F.
; The hardware stack page $0100 is preserved because the
; return address of our caller lives there.
; ------------------------------------------------------------
clear_ram:
        LDA #0
        LDX #0
@zp:
        STA $00,X
        INX
        BNE @zp
        LDA #0
        STA ptr_lo
        LDA #$02
        STA ptr_hi
        LDX #$1E
@page:
        LDY #0
        LDA #0
@byte:
        STA (ptr_lo),Y
        INY
        BNE @byte
        INC ptr_hi
        DEX
        BNE @page
        RTS

; ------------------------------------------------------------
; clear_screen: zero tilemap+palmap+attrmap ($D000-$DBFF),
; hide all sprites, reset scroll.
; ------------------------------------------------------------
clear_screen:
        LDA #0
        STA ptr_lo
        LDA #$D0
        STA ptr_hi
        LDX #$0C
@page:
        LDY #0
        LDA #0
@byte:
        STA (ptr_lo),Y
        INY
        BNE @byte
        INC ptr_hi
        DEX
        BNE @page
        JSR hide_sprites
        LDA #0
        STA SCROLLX
        STA SCROLLY
        RTS

; hide_sprites: set every sprite Y to 240 (off-screen).
hide_sprites:
        LDX #0
        LDA #240
@loop:
        STA $E000,X
        INX
        INX
        INX
        INX
        BNE @loop
        RTS

; ------------------------------------------------------------
; copy_block: copy cnt_lo/hi bytes from (ptr) to (dst).
; Clobbers A, Y, ptr, dst, cnt.
; ------------------------------------------------------------
copy_block:
        LDY #0
@loop:
        LDA cnt_lo
        ORA cnt_hi
        BEQ @done
        LDA (ptr_lo),Y
        STA (dst_lo),Y
        INC ptr_lo
        BNE @src_ok
        INC ptr_hi
@src_ok:
        INC dst_lo
        BNE @dst_ok
        INC dst_hi
@dst_ok:
        LDA cnt_lo
        BNE @dec_lo
        DEC cnt_hi
@dec_lo:
        DEC cnt_lo
        JMP @loop
@done:
        RTS

; copy_font: install font tiles 96-154 (ASCII+64) at $C600.
copy_font:
        LDA #<font_data
        STA ptr_lo
        LDA #>font_data
        STA ptr_hi
        LDA #$00
        STA dst_lo
        LDA #$C6
        STA dst_hi
        LDA #$B0
        STA cnt_lo
        LDA #$03
        STA cnt_hi
        JMP copy_block

; copy_palette: copy the game's palette_data (32 bytes)
; into palette RAM at $E100.
copy_palette:
        LDA #<palette_data
        STA ptr_lo
        LDA #>palette_data
        STA ptr_hi
        LDA #$00
        STA dst_lo
        LDA #$E1
        STA dst_hi
        LDA #32
        STA cnt_lo
        LDA #0
        STA cnt_hi
        JMP copy_block

; ------------------------------------------------------------
; calc_map_addr: X = tile x (0-31), Y = tile y (0-31),
; tmp1 = map base high byte ($D0 tile, $D4 pal, $D8 attr).
; Result in dst_lo/hi. Preserves X, Y, tmp0, tmp2, tmp3.
; ------------------------------------------------------------
calc_map_addr:
        TXA
        STA dst_lo
        TYA
        LSR A
        LSR A
        LSR A
        CLC
        ADC tmp1
        STA dst_hi
        TYA
        ASL A
        ASL A
        ASL A
        ASL A
        ASL A
        CLC
        ADC dst_lo
        STA dst_lo
        BCC @done
        INC dst_hi
@done:
        RTS

; ------------------------------------------------------------
; set_cell: A = tile, X = x, Y = y, tmp0 = palette (0-3),
; tmp2 = attribute bits. Writes tilemap, palmap, attrmap.
; Preserves X, Y, tmp0, tmp2, ptr. Clobbers A, tmp1, tmp3.
; ------------------------------------------------------------
set_cell:
        STA tmp3
        STX cell_x
        STY cell_y
        LDA #$D0
        STA tmp1
        JSR calc_map_addr
        LDY #0
        LDA tmp3
        STA (dst_lo),Y
        LDX cell_x
        LDY cell_y
        LDA #$D4
        STA tmp1
        JSR calc_map_addr
        LDY #0
        LDA tmp0
        STA (dst_lo),Y
        LDX cell_x
        LDY cell_y
        LDA #$D8
        STA tmp1
        JSR calc_map_addr
        LDY #0
        LDA tmp2
        STA (dst_lo),Y
        LDX cell_x
        LDY cell_y
        RTS

; get_tile: X = x, Y = y -> A = tile index. Preserves X, Y.
get_tile:
        LDA #$D0
        STA tmp1
        JSR calc_map_addr
        STY save_y
        LDY #0
        LDA (dst_lo),Y
        LDY save_y
        RTS

; get_attr: X = x, Y = y -> A = attribute bits. Preserves X, Y.
get_attr:
        LDA #$D8
        STA tmp1
        JSR calc_map_addr
        STY save_y
        LDY #0
        LDA (dst_lo),Y
        LDY save_y
        RTS

; ------------------------------------------------------------
; print_text: ptr -> zero-terminated ASCII string,
; X = x, Y = y, tmp0 = palette. Tile index = ASCII + 64.
; Uppercase letters, digits and basic punctuation only.
; ------------------------------------------------------------
print_text:
        STX cell_x
        STY cell_y
        LDA #0
        STA tmp2
@loop:
        LDY #0
        LDA (ptr_lo),Y
        BEQ @done
        CLC
        ADC #64
        LDX cell_x
        LDY cell_y
        JSR set_cell
        INC cell_x
        INC ptr_lo
        BNE @loop
        INC ptr_hi
        JMP @loop
@done:
        RTS

; ------------------------------------------------------------
; print_dec8: A = value 0-255, X = x, Y = y, tmp0 = palette.
; Prints exactly three digits with leading zeros.
; ------------------------------------------------------------
print_dec8:
        STA num_lo
        STX cell_x
        STY cell_y
        LDA #0
        STA tmp2
        LDX #0
@hundreds:
        LDA num_lo
        CMP #100
        BCC @h_done
        SEC
        SBC #100
        STA num_lo
        INX
        JMP @hundreds
@h_done:
        TXA
        CLC
        ADC #112
        LDX cell_x
        LDY cell_y
        JSR set_cell
        INC cell_x
        LDX #0
@tens:
        LDA num_lo
        CMP #10
        BCC @t_done
        SEC
        SBC #10
        STA num_lo
        INX
        JMP @tens
@t_done:
        TXA
        CLC
        ADC #112
        LDX cell_x
        LDY cell_y
        JSR set_cell
        INC cell_x
        LDA num_lo
        CLC
        ADC #112
        LDX cell_x
        LDY cell_y
        JSR set_cell
        RTS

; ------------------------------------------------------------
; beep: A = square period low byte, X = duration in frames.
; The NMI handler switches the channel off when time is up.
; ------------------------------------------------------------
beep:
        STA SQ1_LO
        LDA #$0C
        STA SQ1_VOL
        LDA #$81
        STA SQ1_HI
        STX snd_timer
        RTS

; noise_hit: A = noise period, X = duration in frames.
noise_hit:
        STA NOISE_PER
        LDA #$8C
        STA NOISE_VOL
        STX noise_timer
        RTS

; stop_sound: silence both channels used by the games.
stop_sound:
        LDA #0
        STA SQ1_HI
        STA NOISE_VOL
        STA snd_timer
        STA noise_timer
        RTS

; ------------------------------------------------------------
; read_joy: sample joypad 1 into joy; joy_pressed holds the
; bits that went down this frame (edge detection).
; ------------------------------------------------------------
read_joy:
        LDA joy
        STA joy_prev
        LDA JOYPAD1
        STA joy
        EOR joy_prev
        AND joy
        STA joy_pressed
        RTS

; wait_frame: sleep until vblank (WAI), then read the pad.
; Requires NMI enabled in PPUCTRL (bit 7).
wait_frame:
        WAI
        JSR read_joy
        RTS

; delay_frames: X = frames to wait (X must be > 0).
delay_frames:
        WAI
        DEX
        BNE delay_frames
        RTS

; ------------------------------------------------------------
; rand_mod: A = modulus (>0) -> A = random value 0..mod-1.
; Uses the hardware RNG register.
; ------------------------------------------------------------
rand_mod:
        STA rand_tmp
        LDA RNGREG
@loop:
        CMP rand_tmp
        BCC @done
        SEC
        SBC rand_tmp
        JMP @loop
@done:
        RTS

; ------------------------------------------------------------
; set_sprite: A = sprite index 0-63, tmp0 = y, tmp1 = x,
; tmp2 = tile, tmp3 = attribute. OAM entry is [y,x,tile,attr].
; ------------------------------------------------------------
set_sprite:
        ASL A
        ASL A
        STA dst_lo
        LDA #$E0
        STA dst_hi
        LDY #0
        LDA tmp0
        STA (dst_lo),Y
        INY
        LDA tmp1
        STA (dst_lo),Y
        INY
        LDA tmp2
        STA (dst_lo),Y
        INY
        LDA tmp3
        STA (dst_lo),Y
        RTS

; fill_tilemap: A = tile; fill the whole 32x32 tilemap.
; Palmap and attrmap are left untouched.
fill_tilemap:
        STA tmp3
        LDA #0
        STA ptr_lo
        LDA #$D0
        STA ptr_hi
        LDX #4
@page:
        LDY #0
        LDA tmp3
@byte:
        STA (ptr_lo),Y
        INY
        BNE @byte
        INC ptr_hi
        DEX
        BNE @page
        RTS

; abs_a: A = signed byte -> A = absolute value.
; Carry set on return if the input was negative.
abs_a:
        CMP #$80
        BCC @positive
        EOR #$FF
        CLC
        ADC #1
        SEC
        RTS
@positive:
        CLC
        RTS

; neg_a: A = -A (two's complement).
neg_a:
        EOR #$FF
        CLC
        ADC #1
        RTS

${fontAsm()}
; ---- shared text strings ----
${textAsm('txt_score', 'SCORE')}
${textAsm('txt_hi', 'HI')}
${textAsm('txt_lives', 'LIVES')}
${textAsm('txt_level', 'LEVEL')}
${textAsm('txt_wave', 'WAVE')}
${textAsm('txt_moves', 'MOVES')}
${textAsm('txt_pushes', 'PUSH')}
${textAsm('txt_coins', 'COINS')}
${textAsm('txt_game_over', 'GAME OVER')}
${textAsm('txt_press_start', 'PRESS START')}
${textAsm('txt_paused', 'PAUSED')}
${textAsm('txt_ready', 'READY')}
${textAsm('txt_level_clear', 'LEVEL CLEAR')}
${textAsm('txt_you_win', 'YOU WIN')}
`;

  /* ==========================================================
   * 1. 貪吃蛇 SNAKE
   * 棋盤式移動：蛇身存於 RAM 陣列，畫在 tilemap 上。
   * 方向鍵轉向（不可直接反向），B 加速，Start 暫停。
   * 吃食物變長、加速；撞牆或撞到自己結束。
   * ========================================================== */
  var SNAKE_TILES = [
    ['TILE_BORDER', [
      '11111111',
      '12222221',
      '12333321',
      '12333321',
      '12333321',
      '12333321',
      '12222221',
      '11111111'
    ]],
    ['TILE_HEAD', [
      '.222222.',
      '22222222',
      '22122122',
      '22222222',
      '22233222',
      '22222222',
      '.222222.',
      '..3..3..'
    ]],
    ['TILE_BODY', [
      '.222222.',
      '23333332',
      '23222232',
      '23222232',
      '23222232',
      '23222232',
      '23333332',
      '.222222.'
    ]],
    ['TILE_FOOD', [
      '...33...',
      '..333...',
      '.222222.',
      '22322232',
      '22222222',
      '22222222',
      '.222222.',
      '..2222..'
    ]],
    ['TILE_TAIL', [
      '........',
      '..2222..',
      '.233332.',
      '.232232.',
      '.233332.',
      '..2222..',
      '...22...',
      '........'
    ]],
    ['TILE_STAR', [
      '...3....',
      '...3....',
      '.33333..',
      '..333...',
      '.33.33..',
      '3.....3.',
      '........',
      '........'
    ]],
    ['TILE_HEART', [
      '.33..33.',
      '33333333',
      '33333333',
      '.333333.',
      '..3333..',
      '...33...',
      '........',
      '........'
    ]]
  ];

  var SNAKE_ASM = `
; ============================================================
; SNAKE - eat apples, grow longer, do not bite yourself.
; Field interior: x 1-30, y 3-28. Body arrays at $0200/$0280.
; ============================================================
${tileConstants(SNAKE_TILES)}
; ---- zero-page variables ----
state = $10
dir = $11
pend_dir = $12
snake_len = $13
move_timer = $14
speed = $15
food_x = $16
food_y = $17
score = $18
hi_score = $19
blink = $1A
new_x = $1B
new_y = $1C
eating = $1D
idx = $1E
s_tmp = $1F
foods = $20
s_x = $21
s_y = $22
tries = $23
over_timer = $24
snake_x = $0200
snake_y = $0280
ST_TITLE = 0
ST_PLAY = 1
ST_OVER = 2
ST_PAUSE = 3
DIR_UP = 0
DIR_DOWN = 1
DIR_LEFT = 2
DIR_RIGHT = 3

        .entry game_entry
        .nmi nmi_handler
        .irq irq_handler

game_entry:
        JSR init_common
        LDA #<tile_data
        STA ptr_lo
        LDA #>tile_data
        STA ptr_hi
        LDA #$00
        STA dst_lo
        LDA #$C0
        STA dst_hi
        LDA #${tileDataBytes(SNAKE_TILES) & 255}
        STA cnt_lo
        LDA #${(tileDataBytes(SNAKE_TILES) >> 8) & 255}
        STA cnt_hi
        JSR copy_block
        JSR copy_palette
        LDA #$E0
        STA PPUCTRL
        JSR show_title
main_loop:
        JSR wait_frame
        LDA state
        CMP #ST_TITLE
        BEQ @title
        CMP #ST_PLAY
        BEQ @play
        CMP #ST_OVER
        BEQ @over
        JSR update_pause
        JMP main_loop
@title:
        JSR update_title
        JMP main_loop
@play:
        JSR update_play
        JMP main_loop
@over:
        JSR update_over
        JMP main_loop

; ------------------------------------------------------------
; show_title: title screen with a decorative snake, the
; rules, the high score and a blinking PRESS START.
; ------------------------------------------------------------
show_title:
        LDA #ST_TITLE
        STA state
        LDA #0
        STA blink
        JSR clear_screen
        LDA #0
        STA tmp0
        LDA #<txt_snake_title
        STA ptr_lo
        LDA #>txt_snake_title
        STA ptr_hi
        LDX #13
        LDY #5
        JSR print_text
        LDA #<txt_eat
        STA ptr_lo
        LDA #>txt_eat
        STA ptr_hi
        LDX #8
        LDY #7
        JSR print_text
        ; decorative snake: tail, body x5, head, then food
        LDA #2
        STA tmp0
        LDA #0
        STA tmp2
        LDX #8
        LDY #10
        LDA #TILE_TAIL
        JSR set_cell
        LDX #9
@deco_body:
        LDY #10
        LDA #TILE_BODY
        JSR set_cell
        INX
        CPX #14
        BNE @deco_body
        LDX #14
        LDY #10
        LDA #TILE_HEAD
        JSR set_cell
        LDA #3
        STA tmp0
        LDX #17
        LDY #10
        LDA #TILE_FOOD
        JSR set_cell
        LDX #20
        LDY #10
        LDA #TILE_HEART
        JSR set_cell
        ; instructions
        LDA #0
        STA tmp0
        LDA #<txt_arrows
        STA ptr_lo
        LDA #>txt_arrows
        STA ptr_hi
        LDX #10
        LDY #14
        JSR print_text
        LDA #<txt_boost
        STA ptr_lo
        LDA #>txt_boost
        STA ptr_hi
        LDX #12
        LDY #16
        JSR print_text
        LDA #<txt_pause_hint
        STA ptr_lo
        LDA #>txt_pause_hint
        STA ptr_hi
        LDX #10
        LDY #18
        JSR print_text
        LDA #<txt_hi
        STA ptr_lo
        LDA #>txt_hi
        STA ptr_hi
        LDX #12
        LDY #22
        JSR print_text
        LDA hi_score
        LDX #15
        LDY #22
        JSR print_dec8
        RTS

; update_title: blink PRESS START; any button starts.
update_title:
        INC blink
        LDA blink
        AND #31
        BNE @check_start
        LDA blink
        AND #32
        BEQ @show_press
        ; erase the prompt row
        LDA #0
        STA tmp0
        STA tmp2
        LDX #10
@erase:
        LDY #25
        LDA #0
        JSR set_cell
        INX
        CPX #22
        BNE @erase
        JMP @check_start
@show_press:
        LDA #0
        STA tmp0
        LDA #<txt_press_start
        STA ptr_lo
        LDA #>txt_press_start
        STA ptr_hi
        LDX #10
        LDY #25
        JSR print_text
@check_start:
        LDA joy_pressed
        BEQ @done
        JSR start_game
@done:
        RTS

; ------------------------------------------------------------
; start_game: reset score, snake, field and food.
; ------------------------------------------------------------
start_game:
        LDA #ST_PLAY
        STA state
        LDA #0
        STA score
        STA foods
        LDA #10
        STA speed
        STA move_timer
        LDA #DIR_RIGHT
        STA dir
        STA pend_dir
        JSR reset_snake
        JSR draw_field
        JSR draw_snake_all
        JSR place_food
        JSR draw_hud
        LDA #60
        LDX #8
        JSR beep
        RTS

; reset_snake: five segments at row 15, head at x=15.
reset_snake:
        LDA #5
        STA snake_len
        LDX #0
@loop:
        STX idx
        LDA #15
        SEC
        SBC idx
        STA snake_x,X
        LDA #15
        STA snake_y,X
        INX
        CPX #5
        BNE @loop
        RTS

; ------------------------------------------------------------
; draw_field: clear, draw the border walls and HUD labels.
; ------------------------------------------------------------
draw_field:
        JSR clear_screen
        LDA #1
        STA tmp0
        LDA #0
        STA tmp2
        LDX #0
        LDY #2
@top:
        LDA #TILE_BORDER
        JSR set_cell
        INX
        CPX #32
        BNE @top
        LDX #0
        LDY #29
@bottom:
        LDA #TILE_BORDER
        JSR set_cell
        INX
        CPX #32
        BNE @bottom
        LDY #3
@sides:
        LDX #0
        LDA #TILE_BORDER
        JSR set_cell
        LDX #31
        LDA #TILE_BORDER
        JSR set_cell
        INY
        CPY #29
        BNE @sides
        LDA #0
        STA tmp0
        LDA #<txt_score
        STA ptr_lo
        LDA #>txt_score
        STA ptr_hi
        LDX #1
        LDY #0
        JSR print_text
        LDA #<txt_hi
        STA ptr_lo
        LDA #>txt_hi
        STA ptr_hi
        LDX #12
        LDY #0
        JSR print_text
        LDA #<txt_len
        STA ptr_lo
        LDA #>txt_len
        STA ptr_hi
        LDX #21
        LDY #0
        JSR print_text
        RTS

; draw_hud: score, high score and length as 3-digit numbers.
draw_hud:
        LDA #0
        STA tmp0
        LDA score
        LDX #7
        LDY #0
        JSR print_dec8
        LDA hi_score
        LDX #15
        LDY #0
        JSR print_dec8
        LDA snake_len
        LDX #25
        LDY #0
        JSR print_dec8
        RTS

; draw_snake_all: draw every segment (head/body/tail tiles).
draw_snake_all:
        LDA #0
        STA idx
@loop:
        LDX idx
        LDA snake_x,X
        STA s_x
        LDX idx
        LDA snake_y,X
        STA s_y
        LDA #TILE_BODY
        STA s_tmp
        LDA idx
        BEQ @head
        LDA snake_len
        SEC
        SBC #1
        CMP idx
        BEQ @tail
        JMP @draw
@head:
        LDA #TILE_HEAD
        STA s_tmp
        JMP @draw
@tail:
        LDA #TILE_TAIL
        STA s_tmp
@draw:
        LDA #2
        STA tmp0
        LDA #0
        STA tmp2
        LDX s_x
        LDY s_y
        LDA s_tmp
        JSR set_cell
        INC idx
        LDA idx
        CMP snake_len
        BCC @loop
        RTS

; ------------------------------------------------------------
; place_food: pick a random empty cell inside the field.
; Retries while the cell is on the snake (bounded tries).
; ------------------------------------------------------------
place_food:
        LDA #200
        STA tries
@retry:
        LDA #30
        JSR rand_mod
        CLC
        ADC #1
        STA food_x
        LDA #26
        JSR rand_mod
        CLC
        ADC #3
        STA food_y
        JSR point_on_snake
        BEQ @place
        DEC tries
        BNE @retry
@place:
        LDA #3
        STA tmp0
        LDA #0
        STA tmp2
        LDX food_x
        LDY food_y
        LDA #TILE_FOOD
        JSR set_cell
        RTS

; point_on_snake: A=1 if (food_x,food_y) is a snake segment.
point_on_snake:
        LDX #0
@loop:
        LDA snake_x,X
        CMP food_x
        BNE @next
        LDA snake_y,X
        CMP food_y
        BEQ @hit
@next:
        INX
        CPX snake_len
        BCC @loop
        LDA #0
        RTS
@hit:
        LDA #1
        RTS

; ------------------------------------------------------------
; update_play: pause check, steering, move timer, food blink.
; ------------------------------------------------------------
update_play:
        LDA joy_pressed
        AND #JOY_START
        BEQ @no_pause
        LDA #ST_PAUSE
        STA state
        LDA #0
        STA tmp0
        LDA #<txt_paused
        STA ptr_lo
        LDA #>txt_paused
        STA ptr_hi
        LDX #13
        LDY #1
        JSR print_text
        LDA #90
        LDX #6
        JSR beep
        RTS
@no_pause:
        JSR read_dir_input
        LDA joy
        AND #JOY_B
        BEQ @no_boost
        LDA move_timer
        CMP #3
        BCC @no_boost
        LDA #2
        STA move_timer
@no_boost:
        DEC move_timer
        BNE @blink_food
        LDA speed
        STA move_timer
        JSR tick_snake
        LDA state
        CMP #ST_PLAY
        BNE @done
@blink_food:
        LDA frame_cnt
        AND #15
        BNE @done
        LDA frame_cnt
        AND #16
        BEQ @food_pal3
        LDA #2
        STA tmp0
        JMP @food_draw
@food_pal3:
        LDA #3
        STA tmp0
@food_draw:
        LDA #0
        STA tmp2
        LDX food_x
        LDY food_y
        LDA #TILE_FOOD
        JSR set_cell
@done:
        RTS

; ------------------------------------------------------------
; read_dir_input: queue a turn in pend_dir. Direct reversal
; of the current heading is rejected so the snake cannot
; fold back onto its own neck in one step.
; ------------------------------------------------------------
read_dir_input:
        LDA joy
        AND #JOY_UP
        BEQ @check_down
        LDA dir
        CMP #DIR_DOWN
        BEQ @check_down
        LDA #DIR_UP
        STA pend_dir
        RTS
@check_down:
        LDA joy
        AND #JOY_DOWN
        BEQ @check_left
        LDA dir
        CMP #DIR_UP
        BEQ @check_left
        LDA #DIR_DOWN
        STA pend_dir
        RTS
@check_left:
        LDA joy
        AND #JOY_LEFT
        BEQ @check_right
        LDA dir
        CMP #DIR_RIGHT
        BEQ @check_right
        LDA #DIR_LEFT
        STA pend_dir
        RTS
@check_right:
        LDA joy
        AND #JOY_RIGHT
        BEQ @done
        LDA dir
        CMP #DIR_LEFT
        BEQ @done
        LDA #DIR_RIGHT
        STA pend_dir
@done:
        RTS

; ------------------------------------------------------------
; tick_snake: advance one cell. Handles wall/self collision,
; eating (grow + score + speed up), tail erase and redraw.
; ------------------------------------------------------------
tick_snake:
        LDA pend_dir
        STA dir
        LDX dir
        LDA dir_dx,X
        CLC
        ADC snake_x
        STA new_x
        LDX dir
        LDA dir_dy,X
        CLC
        ADC snake_y
        STA new_y
        ; wall collision
        LDA new_x
        CMP #1
        BCC @die
        CMP #31
        BCS @die
        LDA new_y
        CMP #3
        BCC @die
        CMP #29
        BCS @die
        JMP @check_food
@die:
        JMP game_over
@check_food:
        LDA #0
        STA eating
        LDA new_x
        CMP food_x
        BNE @check_self
        LDA new_y
        CMP food_y
        BNE @check_self
        LDA #1
        STA eating
@check_self:
        ; scan segments 1..limit-1; the tail cell is excluded
        ; when not eating because it vacates this tick.
        LDA snake_len
        STA s_tmp
        LDA eating
        BNE @scan
        DEC s_tmp
@scan:
        LDX #1
@scan_loop:
        CPX s_tmp
        BCS @scan_done
        LDA snake_x,X
        CMP new_x
        BNE @scan_next
        LDA snake_y,X
        CMP new_y
        BEQ @die2
@scan_next:
        INX
        JMP @scan_loop
@die2:
        JMP game_over
@scan_done:
        LDA eating
        BNE @grow
        ; erase the tail cell
        LDX snake_len
        DEX
        LDA snake_x,X
        STA s_x
        LDX snake_len
        DEX
        LDA snake_y,X
        STA s_y
        LDA #0
        STA tmp0
        STA tmp2
        LDX s_x
        LDY s_y
        LDA #0
        JSR set_cell
        JMP @shift
@grow:
        LDA snake_len
        CMP #120
        BCS @shift
        INC snake_len
@shift:
        ; old head becomes a body segment
        LDA #2
        STA tmp0
        LDA #0
        STA tmp2
        LDX snake_x
        LDY snake_y
        LDA #TILE_BODY
        JSR set_cell
        ; shift body arrays one slot towards the tail
        LDX snake_len
@shift_loop:
        DEX
        LDA snake_x,X
        INX
        STA snake_x,X
        DEX
        LDA snake_y,X
        INX
        STA snake_y,X
        DEX
        BNE @shift_loop
        LDA new_x
        STA snake_x
        LDA new_y
        STA snake_y
        LDA #2
        STA tmp0
        LDA #0
        STA tmp2
        LDX new_x
        LDY new_y
        LDA #TILE_HEAD
        JSR set_cell
        LDA eating
        BEQ @done
        ; ate food: score, sound, speed, next apple
        LDA score
        CMP #255
        BCS @no_score
        INC score
@no_score:
        INC foods
        LDA #40
        LDX #7
        JSR beep
        LDA foods
        AND #3
        BNE @place
        LDA speed
        CMP #4
        BEQ @place
        DEC speed
@place:
        JSR place_food
        JSR draw_hud
@done:
        RTS

; ------------------------------------------------------------
; game_over: record high score, show message, wait for a
; fresh button press (after a short lockout) to restart.
; ------------------------------------------------------------
game_over:
        LDA #ST_OVER
        STA state
        LDA #45
        STA over_timer
        LDA score
        CMP hi_score
        BCC @show
        STA hi_score
@show:
        JSR draw_hud
        LDA #20
        LDX #24
        JSR noise_hit
        LDA #3
        STA tmp0
        LDA #<txt_game_over
        STA ptr_lo
        LDA #>txt_game_over
        STA ptr_hi
        LDX #11
        LDY #13
        JSR print_text
        LDA #0
        STA tmp0
        LDA #<txt_press_start
        STA ptr_lo
        LDA #>txt_press_start
        STA ptr_hi
        LDX #10
        LDY #16
        JSR print_text
        RTS

update_over:
        LDA over_timer
        BEQ @check
        DEC over_timer
        RTS
@check:
        LDA joy_pressed
        BEQ @done
        JSR start_game
@done:
        RTS

; update_pause: Start or A resumes; erase the PAUSED label.
update_pause:
        LDA joy_pressed
        AND #JOY_START_A
        BEQ @done
        LDA #ST_PLAY
        STA state
        LDA #0
        STA tmp0
        STA tmp2
        LDX #13
@erase:
        LDY #1
        LDA #0
        JSR set_cell
        INX
        CPX #19
        BNE @erase
        LDA #70
        LDX #5
        JSR beep
@done:
        RTS

; direction step tables: up, down, left, right
dir_dx:
        .byte 0,0,255,1
dir_dy:
        .byte 255,1,0,0

${textAsm('txt_snake_title', 'S N A K E')}
${textAsm('txt_eat', 'EAT THE APPLES')}
${textAsm('txt_arrows', 'ARROWS MOVE')}
${textAsm('txt_boost', 'B BOOST')}
${textAsm('txt_pause_hint', 'START PAUSE')}
${textAsm('txt_len', 'LEN')}
${paletteAsm([
    0x0F, 0x10, 0x00, 0x30,
    0x0F, 0x01, 0x11, 0x21,
    0x0F, 0x09, 0x19, 0x2A,
    0x0F, 0x06, 0x16, 0x27,
    0x0F, 0x19, 0x2A, 0x30,
    0x0F, 0x16, 0x27, 0x30,
    0x0F, 0x11, 0x21, 0x30,
    0x0F, 0x10, 0x00, 0x30
  ])}
${tileDataAsm(SNAKE_TILES)}
`;

  /* ==========================================================
   * 2. 打磚塊 BREAKOUT
   * 磚塊畫在 tilemap（每塊 2 格寬），球與擋板是精靈。
   * 磚塊血量隨關卡增加；球速隨擊破數上升；擋板擊球位置
   * 決定反彈角度。三條命，破關進下一關。
   * ========================================================== */
  var BREAKOUT_TILES = [
    ['TILE_WALL', [
      '11111111',
      '12222221',
      '12111121',
      '12111121',
      '12222221',
      '12111121',
      '12111121',
      '11111111'
    ]],
    ['TILE_BRICK_L', [
      '33333333',
      '32222222',
      '32111111',
      '32111111',
      '32111111',
      '32111111',
      '32222222',
      '33333333'
    ]],
    ['TILE_BRICK_R', [
      '33333333',
      '22222223',
      '11111123',
      '11111123',
      '11111123',
      '11111123',
      '22222223',
      '33333333'
    ]],
    ['TILE_BRICK_LC', [
      '33333333',
      '32222222',
      '32111311',
      '32113111',
      '32131111',
      '32111111',
      '32222222',
      '33333333'
    ]],
    ['TILE_BRICK_RC', [
      '33333333',
      '22222223',
      '11131123',
      '11113123',
      '11111323',
      '11111123',
      '22222223',
      '33333333'
    ]],
    ['TILE_PADDLE_L', [
      '........',
      '..333333',
      '.3222222',
      '32111111',
      '32111111',
      '.3222222',
      '..333333',
      '........'
    ]],
    ['TILE_PADDLE_M', [
      '........',
      '33333333',
      '22222222',
      '11111111',
      '11111111',
      '22222222',
      '33333333',
      '........'
    ]],
    ['TILE_PADDLE_R', [
      '........',
      '333333..',
      '2222222.',
      '11111123',
      '11111123',
      '2222222.',
      '333333..',
      '........'
    ]],
    ['TILE_BALL', [
      '..3333..',
      '.333333.',
      '33222333',
      '32222223',
      '32222223',
      '33222333',
      '.333333.',
      '..3333..'
    ]],
    ['TILE_HEART', [
      '.33..33.',
      '33333333',
      '33333333',
      '.333333.',
      '..3333..',
      '...33...',
      '........',
      '........'
    ]],
    ['TILE_STAR', [
      '...3....',
      '...3....',
      '.33333..',
      '..333...',
      '.33.33..',
      '3.....3.',
      '........',
      '........'
    ]]
  ];

  var BREAKOUT_ASM = `
; ============================================================
; BREAKOUT - bounce the ball, clear every brick.
; Bricks: 6 rows x 15, each 2 tiles wide, rows y=4..9.
; Brick hit points live in RAM at $0200 (90 bytes).
; Paddle y=216, ball and paddle are sprites.
; ============================================================
${tileConstants(BREAKOUT_TILES)}
state = $10
paddle_x = $11
ball_x = $12
ball_y = $13
ball_vx = $14
ball_vy = $15
prev_x = $16
prev_y = $17
lives = $18
score = $19
hi_score = $1A
level = $1B
bricks_left = $1C
blink = $1D
state_timer = $1E
hit_count = $1F
idx = $20
b_row = $21
b_col = $22
b_idx = $23
b_hp = $24
p_tmp = $25
last_move = $26
prev_state = $27
trail_timer = $28
trail_x0 = $29
trail_y0 = $2A
trail_x1 = $2B
trail_y1 = $2C
trail_x2 = $2D
trail_y2 = $2E
bricks = $0200
ST_TITLE = 0
ST_SERVE = 1
ST_PLAY = 2
ST_OVER = 3
ST_CLEAR = 4
ST_PAUSE = 5
PADDLE_Y = 216

        .entry game_entry
        .nmi nmi_handler
        .irq irq_handler

game_entry:
        JSR init_common
        LDA #<tile_data
        STA ptr_lo
        LDA #>tile_data
        STA ptr_hi
        LDA #$00
        STA dst_lo
        LDA #$C0
        STA dst_hi
        LDA #${tileDataBytes(BREAKOUT_TILES) & 255}
        STA cnt_lo
        LDA #${(tileDataBytes(BREAKOUT_TILES) >> 8) & 255}
        STA cnt_hi
        JSR copy_block
        JSR copy_palette
        LDA #$E0
        STA PPUCTRL
        JSR show_title
main_loop:
        JSR wait_frame
        LDA state
        CMP #ST_TITLE
        BEQ @title
        CMP #ST_SERVE
        BEQ @serve
        CMP #ST_PLAY
        BEQ @play
        CMP #ST_OVER
        BEQ @over
        CMP #ST_CLEAR
        BEQ @clear
        JSR update_pause
        JMP main_loop
@title:
        JSR update_title
        JMP main_loop
@serve:
        JSR update_serve
        JMP main_loop
@play:
        JSR update_play
        JMP main_loop
@over:
        JSR update_over
        JMP main_loop
@clear:
        JSR update_clear
        JMP main_loop

; ------------------------------------------------------------
; show_title: name, sample brick rows, rules, high score.
; ------------------------------------------------------------
show_title:
        LDA #ST_TITLE
        STA state
        LDA #0
        STA blink
        JSR clear_screen
        LDA #0
        STA tmp0
        LDA #<txt_breakout
        STA ptr_lo
        LDA #>txt_breakout
        STA ptr_hi
        LDX #11
        LDY #4
        JSR print_text
        ; three sample brick rows
        LDA #0
        STA b_row
@sample_row:
        LDA #0
        STA b_col
@sample_col:
        LDA #2
        STA b_hp
        JSR draw_brick_at
        INC b_col
        LDA b_col
        CMP #15
        BCC @sample_col
        INC b_row
        LDA b_row
        CMP #3
        BCC @sample_row
        LDA #0
        STA tmp0
        LDA #<txt_move_paddle
        STA ptr_lo
        LDA #>txt_move_paddle
        STA ptr_hi
        LDX #7
        LDY #13
        JSR print_text
        LDA #<txt_launch
        STA ptr_lo
        LDA #>txt_launch
        STA ptr_hi
        LDX #10
        LDY #15
        JSR print_text
        LDA #<txt_clear_bricks
        STA ptr_lo
        LDA #>txt_clear_bricks
        STA ptr_hi
        LDX #8
        LDY #17
        JSR print_text
        LDA #<txt_hi
        STA ptr_lo
        LDA #>txt_hi
        STA ptr_hi
        LDX #12
        LDY #20
        JSR print_text
        LDA hi_score
        LDX #15
        LDY #20
        JSR print_dec8
        RTS

update_title:
        INC blink
        LDA blink
        AND #31
        BNE @check
        LDA blink
        AND #32
        BEQ @show_press
        LDA #0
        STA tmp0
        STA tmp2
        LDX #10
@erase:
        LDY #24
        LDA #0
        JSR set_cell
        INX
        CPX #22
        BNE @erase
        JMP @check
@show_press:
        LDA #0
        STA tmp0
        LDA #<txt_press_start
        STA ptr_lo
        LDA #>txt_press_start
        STA ptr_hi
        LDX #10
        LDY #24
        JSR print_text
@check:
        LDA joy_pressed
        BEQ @done
        JSR start_game
@done:
        RTS

; start_game: fresh score/lives/level, then build level 1.
start_game:
        LDA #0
        STA score
        LDA #3
        STA lives
        LDA #1
        STA level
        JSR init_level
        LDA #60
        LDX #8
        JSR beep
        RTS

; ------------------------------------------------------------
; init_level: field, bricks, paddle and ball in serve pose.
; ------------------------------------------------------------
init_level:
        LDA #ST_SERVE
        STA state
        LDA #0
        STA hit_count
        LDA #112
        STA paddle_x
        LDA #240
        STA trail_y0
        STA trail_y1
        STA trail_y2
        JSR draw_field
        JSR init_bricks
        JSR draw_bricks_all
        JSR stick_ball
        JSR draw_hud
        JSR print_ready
        JSR update_sprites
        RTS

; draw_field: walls on left/right/top and HUD labels.
draw_field:
        JSR clear_screen
        LDA #3
        STA tmp0
        LDA #0
        STA tmp2
        LDX #0
        LDY #2
@top:
        LDA #TILE_WALL
        JSR set_cell
        INX
        CPX #32
        BNE @top
        LDY #3
@sides:
        LDX #0
        LDA #TILE_WALL
        JSR set_cell
        LDX #31
        LDA #TILE_WALL
        JSR set_cell
        INY
        CPY #30
        BNE @sides
        LDA #0
        STA tmp0
        LDA #<txt_score
        STA ptr_lo
        LDA #>txt_score
        STA ptr_hi
        LDX #1
        LDY #0
        JSR print_text
        LDA #<txt_hi
        STA ptr_lo
        LDA #>txt_hi
        STA ptr_hi
        LDX #12
        LDY #0
        JSR print_text
        LDA #<txt_level
        STA ptr_lo
        LDA #>txt_level
        STA ptr_hi
        LDX #20
        LDY #0
        JSR print_text
        RTS

; draw_hud: numbers plus one heart per remaining life.
draw_hud:
        LDA #0
        STA tmp0
        LDA score
        LDX #7
        LDY #0
        JSR print_dec8
        LDA hi_score
        LDX #15
        LDY #0
        JSR print_dec8
        LDA level
        LDX #26
        LDY #0
        JSR print_dec8
        LDX #0
@hearts:
        STX idx
        LDA #0
        STA tmp2
        CPX lives
        BCS @blank
        LDA #1
        STA tmp0
        LDX idx
        INX
        LDY #1
        LDA #TILE_HEART
        JSR set_cell
        JMP @next
@blank:
        LDA #0
        STA tmp0
        LDX idx
        INX
        LDY #1
        LDA #0
        JSR set_cell
@next:
        LDX idx
        INX
        CPX #5
        BCC @hearts
        RTS

print_ready:
        LDA #0
        STA tmp0
        LDA #<txt_ready
        STA ptr_lo
        LDA #>txt_ready
        STA ptr_hi
        LDX #13
        LDY #1
        JSR print_text
        RTS

erase_ready:
        LDA #0
        STA tmp0
        STA tmp2
        LDX #13
@loop:
        LDY #1
        LDA #0
        JSR set_cell
        INX
        CPX #18
        BNE @loop
        RTS

; ------------------------------------------------------------
; init_bricks: hit points by level. Level 1 all 1 HP;
; level 2 top rows 2 HP; level 3 checkerboard 2 HP;
; level 4+ top row 3 HP. bricks_left counts live bricks.
; ------------------------------------------------------------
init_bricks:
        LDA #0
        STA bricks_left
        STA idx
        STA b_row
@row:
        LDA #0
        STA b_col
@col:
        LDA #1
        STA b_hp
        LDA level
        CMP #2
        BCC @store
        LDA b_row
        CMP #2
        BCS @check3
        LDA #2
        STA b_hp
@check3:
        LDA level
        CMP #3
        BCC @check4
        LDA b_row
        CLC
        ADC b_col
        AND #1
        BNE @check4
        LDA #2
        STA b_hp
@check4:
        LDA level
        CMP #4
        BCC @store
        LDA b_row
        BNE @store
        LDA #3
        STA b_hp
@store:
        LDX idx
        LDA b_hp
        STA bricks,X
        INC bricks_left
        INC idx
        INC b_col
        LDA b_col
        CMP #15
        BCC @col
        INC b_row
        LDA b_row
        CMP #6
        BCC @row
        RTS

draw_bricks_all:
        LDA #0
        STA idx
        STA b_row
@row:
        LDA #0
        STA b_col
@col:
        LDX idx
        LDA bricks,X
        STA b_hp
        JSR draw_brick_at
        INC idx
        INC b_col
        LDA b_col
        CMP #15
        BCC @col
        INC b_row
        LDA b_row
        CMP #6
        BCC @row
        RTS

; ------------------------------------------------------------
; draw_brick_at: b_row/b_col/b_hp -> two tiles at
; x = 1 + col*2, y = 4 + row. HP 0 erases. Colour cycles
; through palettes 1-3 by row; 1-HP bricks look cracked
; once the level uses multi-HP bricks.
; ------------------------------------------------------------
draw_brick_at:
        LDX b_row
        LDA row_pal,X
        STA tmp0
        LDA #0
        STA tmp2
        LDA b_col
        ASL A
        CLC
        ADC #1
        STA p_tmp
        LDA b_hp
        BEQ @erase
        CMP #2
        BCS @solid
        LDA level
        CMP #2
        BCC @solid
        LDX p_tmp
        LDA b_row
        CLC
        ADC #4
        TAY
        LDA #TILE_BRICK_LC
        JSR set_cell
        LDX p_tmp
        INX
        LDA b_row
        CLC
        ADC #4
        TAY
        LDA #TILE_BRICK_RC
        JSR set_cell
        RTS
@solid:
        LDX p_tmp
        LDA b_row
        CLC
        ADC #4
        TAY
        LDA #TILE_BRICK_L
        JSR set_cell
        LDX p_tmp
        INX
        LDA b_row
        CLC
        ADC #4
        TAY
        LDA #TILE_BRICK_R
        JSR set_cell
        RTS
@erase:
        LDA #0
        STA tmp0
        LDX p_tmp
        LDA b_row
        CLC
        ADC #4
        TAY
        LDA #0
        JSR set_cell
        LDX p_tmp
        INX
        LDA b_row
        CLC
        ADC #4
        TAY
        LDA #0
        JSR set_cell
        RTS

; stick_ball: ball rests on the paddle centre.
stick_ball:
        LDA paddle_x
        CLC
        ADC #12
        STA ball_x
        LDA #208
        STA ball_y
        LDA #0
        STA ball_vx
        STA ball_vy
        RTS

; move_paddle: left/right at 4 px/frame, clamped to walls.
move_paddle:
        LDA #0
        STA last_move
        LDA joy
        AND #JOY_LEFT
        BEQ @right
        LDA paddle_x
        SEC
        SBC #4
        CMP #8
        BCS @left_ok
        LDA #8
@left_ok:
        STA paddle_x
        LDA #255
        STA last_move
@right:
        LDA joy
        AND #JOY_RIGHT
        BEQ @done
        LDA paddle_x
        CLC
        ADC #4
        CMP #217
        BCC @right_ok
        LDA #216
@right_ok:
        STA paddle_x
        LDA #1
        STA last_move
@done:
        RTS

; check_pause: Start toggles pause from serve/play.
check_pause:
        LDA joy_pressed
        AND #JOY_START
        BEQ @done
        LDA state
        STA prev_state
        LDA #ST_PAUSE
        STA state
        LDA #0
        STA tmp0
        LDA #<txt_paused
        STA ptr_lo
        LDA #>txt_paused
        STA ptr_hi
        LDX #13
        LDY #1
        JSR print_text
        LDA #90
        LDX #6
        JSR beep
@done:
        RTS

update_pause:
        LDA joy_pressed
        AND #JOY_START_A
        BEQ @done
        LDA prev_state
        STA state
        JSR erase_ready
        LDA state
        CMP #ST_SERVE
        BNE @done
        JSR print_ready
@done:
        RTS

; ------------------------------------------------------------
; update_serve: move paddle with ball attached; A/Up/Start
; launches. Launch angle follows paddle movement.
; ------------------------------------------------------------
update_serve:
        JSR check_pause
        LDA state
        CMP #ST_SERVE
        BNE @done
        JSR move_paddle
        JSR stick_ball
        LDA joy_pressed
        AND #JOY_A_UP
        BEQ @sprites
        LDA #ST_PLAY
        STA state
        LDA #253
        STA ball_vy
        LDA last_move
        BEQ @straight
        BMI @launch_left
        LDA #2
        STA ball_vx
        JMP @launched
@launch_left:
        LDA #254
        STA ball_vx
        JMP @launched
@straight:
        LDA #1
        STA ball_vx
@launched:
        JSR erase_ready
        LDA #50
        LDX #6
        JSR beep
@sprites:
        JSR update_sprites
@done:
        RTS

; ------------------------------------------------------------
; update_play: move ball, bounce off walls/paddle/bricks,
; lose a life at the bottom.
; ------------------------------------------------------------
update_play:
        JSR check_pause
        LDA state
        CMP #ST_PLAY
        BNE @done
        JSR move_paddle
        LDA ball_x
        STA prev_x
        LDA ball_y
        STA prev_y
        LDA ball_x
        CLC
        ADC ball_vx
        STA ball_x
        LDA ball_y
        CLC
        ADC ball_vy
        STA ball_y
        JSR bounce_walls
        JSR check_brick_hit
        LDA state
        CMP #ST_PLAY
        BNE @done
        JSR check_paddle_hit
        LDA ball_y
        CMP #233
        BCC @trail
        JSR lose_life
        RTS
@trail:
        JSR update_trail
        JSR update_sprites
@done:
        RTS

; bounce_walls: left x=8, right x=240, top y=24.
bounce_walls:
        LDA ball_x
        CMP #8
        BCS @check_right
        LDA #8
        STA ball_x
        LDA ball_vx
        JSR abs_a
        STA ball_vx
        JSR wall_beep
        JMP @check_top
@check_right:
        LDA ball_x
        CMP #241
        BCC @check_top
        LDA #240
        STA ball_x
        LDA ball_vx
        JSR abs_a
        JSR neg_a
        STA ball_vx
        JSR wall_beep
@check_top:
        LDA ball_y
        CMP #24
        BCS @done
        LDA #24
        STA ball_y
        LDA ball_vy
        JSR abs_a
        STA ball_vy
        JSR wall_beep
@done:
        RTS

wall_beep:
        LDA #110
        LDX #3
        JMP beep

; ------------------------------------------------------------
; check_brick_hit: test the ball centre against the brick
; grid. On a hit: damage the brick, add score, beep with a
; row-dependent pitch, bounce (vertical unless the ball
; entered from the side) and step back to the old position
; so the same brick is not hit twice.
; ------------------------------------------------------------
check_brick_hit:
        LDA ball_y
        CLC
        ADC #4
        LSR A
        LSR A
        LSR A
        CMP #4
        BCC @miss_early
        CMP #10
        BCS @miss_early
        SEC
        SBC #4
        STA b_row
        JMP @check_col
@miss_early:
        RTS
@check_col:
        LDA ball_x
        CLC
        ADC #4
        LSR A
        LSR A
        LSR A
        CMP #1
        BCC @miss_early
        CMP #31
        BCS @miss_early
        SEC
        SBC #1
        LSR A
        STA b_col
        LDA b_row
        ASL A
        ASL A
        ASL A
        ASL A
        SEC
        SBC b_row
        CLC
        ADC b_col
        STA b_idx
        LDX b_idx
        LDA bricks,X
        BEQ @miss_early
        SEC
        SBC #1
        STA b_hp
        STA bricks,X
        LDX b_row
        LDA row_points,X
        CLC
        ADC score
        BCC @score_ok
        LDA #255
@score_ok:
        STA score
        INC hit_count
        LDX b_row
        LDA row_beep,X
        LDX #5
        JSR beep
        LDA b_hp
        BNE @redraw
        DEC bricks_left
@redraw:
        JSR draw_brick_at
        JSR draw_hud
        ; bounce axis: compare previous centre row
        LDA prev_y
        CLC
        ADC #4
        LSR A
        LSR A
        LSR A
        SEC
        SBC #4
        CMP b_row
        BEQ @flip_x
        LDA ball_vy
        JSR neg_a
        STA ball_vy
        JMP @step_back
@flip_x:
        LDA ball_vx
        JSR neg_a
        STA ball_vx
@step_back:
        LDA prev_x
        STA ball_x
        LDA prev_y
        STA ball_y
        JSR maybe_speed_up
        LDA bricks_left
        BNE @done
        JSR level_clear
@done:
        RTS

; maybe_speed_up: every 15 brick hits, |vy| grows to max 4.
maybe_speed_up:
        LDA hit_count
        AND #15
        BNE @done
        LDA ball_vy
        JSR abs_a
        CMP #4
        BCS @done
        LDA ball_vy
        BMI @faster_up
        INC ball_vy
        RTS
@faster_up:
        DEC ball_vy
@done:
        RTS

; ------------------------------------------------------------
; check_paddle_hit: falling ball overlapping the paddle
; bounces up; horizontal speed depends on where it lands.
; ------------------------------------------------------------
check_paddle_hit:
        LDA ball_vy
        BMI @miss_early
        BEQ @miss_early
        JMP @check_y
@miss_early:
        RTS
@check_y:
        LDA ball_y
        CLC
        ADC #8
        CMP #PADDLE_Y
        BCC @miss_early
        LDA ball_y
        CMP #224
        BCS @miss_early
        LDA ball_x
        CLC
        ADC #8
        CMP paddle_x
        BCC @miss_early
        BEQ @miss_early
        LDA paddle_x
        CLC
        ADC #32
        STA p_tmp
        LDA ball_x
        CMP p_tmp
        BCS @miss_early
        LDA #208
        STA ball_y
        LDA ball_vy
        JSR abs_a
        JSR neg_a
        STA ball_vy
        ; offset = ball centre - paddle centre (signed)
        LDA ball_x
        CLC
        ADC #4
        SEC
        SBC paddle_x
        SEC
        SBC #16
        STA p_tmp
        BMI @hit_left
        CMP #13
        BCS @vx3
        CMP #7
        BCS @vx2
        CMP #2
        BCS @vx1
        JMP @vx_centre
@vx3:
        LDA #3
        STA ball_vx
        JMP @beep
@vx2:
        LDA #2
        STA ball_vx
        JMP @beep
@vx1:
        LDA #1
        STA ball_vx
        JMP @beep
@hit_left:
        LDA p_tmp
        JSR abs_a
        CMP #13
        BCS @vxm3
        CMP #7
        BCS @vxm2
        CMP #2
        BCS @vxm1
        JMP @vx_centre
@vxm3:
        LDA #253
        STA ball_vx
        JMP @beep
@vxm2:
        LDA #254
        STA ball_vx
        JMP @beep
@vxm1:
        LDA #255
        STA ball_vx
        JMP @beep
@vx_centre:
        LDA ball_vx
        BMI @vxm1
        JMP @vx1
@beep:
        LDA #80
        LDX #4
        JSR beep
@done:
        RTS

; lose_life: ball fell out. Serve again or game over.
lose_life:
        DEC lives
        LDA #24
        LDX #20
        JSR noise_hit
        JSR draw_hud
        LDA lives
        BEQ @over
        LDA #ST_SERVE
        STA state
        LDA #240
        STA trail_y0
        STA trail_y1
        STA trail_y2
        JSR stick_ball
        JSR print_ready
        JSR update_sprites
        RTS
@over:
        JMP game_over

; level_clear: bonus points, next level after a pause.
level_clear:
        LDA #ST_CLEAR
        STA state
        LDA #150
        STA state_timer
        LDA score
        CLC
        ADC #20
        BCC @score_ok
        LDA #255
@score_ok:
        STA score
        INC level
        JSR draw_hud
        LDA #0
        STA tmp0
        LDA #<txt_level_clear
        STA ptr_lo
        LDA #>txt_level_clear
        STA ptr_hi
        LDX #10
        LDY #14
        JSR print_text
        LDA #35
        LDX #18
        JSR beep
        JSR hide_sprites
        RTS

update_clear:
        LDA state_timer
        BEQ @next
        DEC state_timer
        LDA joy_pressed
        BEQ @done
@next:
        JSR init_level
@done:
        RTS

game_over:
        LDA #ST_OVER
        STA state
        LDA #60
        STA state_timer
        LDA score
        CMP hi_score
        BCC @show
        STA hi_score
@show:
        JSR draw_hud
        JSR hide_sprites
        LDA #1
        STA tmp0
        LDA #<txt_game_over
        STA ptr_lo
        LDA #>txt_game_over
        STA ptr_hi
        LDX #11
        LDY #14
        JSR print_text
        LDA #0
        STA tmp0
        LDA #<txt_press_start
        STA ptr_lo
        LDA #>txt_press_start
        STA ptr_hi
        LDX #10
        LDY #17
        JSR print_text
        RTS

update_over:
        LDA state_timer
        BEQ @check
        DEC state_timer
        RTS
@check:
        LDA joy_pressed
        BEQ @done
        JSR start_game
@done:
        RTS

; update_trail: shift the three ghost positions every
; fourth frame so the ball leaves a short star trail.
update_trail:
        INC trail_timer
        LDA trail_timer
        AND #3
        BNE @done
        LDA trail_x1
        STA trail_x2
        LDA trail_y1
        STA trail_y2
        LDA trail_x0
        STA trail_x1
        LDA trail_y0
        STA trail_y1
        LDA ball_x
        STA trail_x0
        LDA ball_y
        STA trail_y0
@done:
        RTS

; ------------------------------------------------------------
; update_sprites: paddle (4 sprites), ball, trail ghosts.
; ------------------------------------------------------------
update_sprites:
        LDA #PADDLE_Y
        STA tmp0
        LDA paddle_x
        STA tmp1
        LDA #TILE_PADDLE_L
        STA tmp2
        LDA #0
        STA tmp3
        LDA #0
        JSR set_sprite
        LDA paddle_x
        CLC
        ADC #8
        STA tmp1
        LDA #TILE_PADDLE_M
        STA tmp2
        LDA #1
        JSR set_sprite
        LDA paddle_x
        CLC
        ADC #16
        STA tmp1
        LDA #2
        JSR set_sprite
        LDA paddle_x
        CLC
        ADC #24
        STA tmp1
        LDA #TILE_PADDLE_R
        STA tmp2
        LDA #3
        JSR set_sprite
        LDA ball_y
        STA tmp0
        LDA ball_x
        STA tmp1
        LDA #TILE_BALL
        STA tmp2
        LDA #1
        STA tmp3
        LDA #4
        JSR set_sprite
        LDA trail_y0
        STA tmp0
        LDA trail_x0
        STA tmp1
        LDA #TILE_STAR
        STA tmp2
        LDA #2
        STA tmp3
        LDA #5
        JSR set_sprite
        LDA trail_y1
        STA tmp0
        LDA trail_x1
        STA tmp1
        LDA #6
        JSR set_sprite
        LDA trail_y2
        STA tmp0
        LDA trail_x2
        STA tmp1
        LDA #7
        JSR set_sprite
        RTS

row_pal:
        .byte 1,2,3,1,2,3
row_points:
        .byte 6,5,4,3,2,1
row_beep:
        .byte 40,55,70,85,100,115

${textAsm('txt_breakout', 'B R E A K O U T')}
${textAsm('txt_move_paddle', 'ARROWS MOVE PADDLE')}
${textAsm('txt_launch', 'A LAUNCH BALL')}
${textAsm('txt_clear_bricks', 'CLEAR ALL BRICKS')}
${paletteAsm([
    0x0F, 0x10, 0x00, 0x30,
    0x0F, 0x06, 0x16, 0x27,
    0x0F, 0x09, 0x19, 0x2A,
    0x0F, 0x01, 0x11, 0x21,
    0x0F, 0x11, 0x21, 0x2C,
    0x0F, 0x17, 0x27, 0x28,
    0x0F, 0x03, 0x13, 0x23,
    0x0F, 0x10, 0x00, 0x30
  ])}
${tileDataAsm(BREAKOUT_TILES)}
`;

  /* ==========================================================
   * 3. 平台跳躍 PLATFORM QUEST
   * 96 格寬的捲動關卡：關卡資料複製到 RAM 後可修改（金幣、
   * 問號磚、敵人生成點）。相機跟隨玩家，SCROLLX 捲動，
   * 新進入畫面的欄位即時重畫到環狀 tilemap。
   * 重力、跳躍緩衝、土狼時間、可變跳高、踩敵、尖刺、
   * 檢查點、旗幟終點。
   * ========================================================== */
  var PLATFORM_TILES = [
    ['TILE_GROUND', [
      '33333333',
      '22222222',
      '22122122',
      '11111111',
      '11121111',
      '11111111',
      '11211121',
      '11111111'
    ]],
    ['TILE_BRICK', [
      '11111111',
      '12222221',
      '11111111',
      '12211221',
      '11111111',
      '12222221',
      '11111111',
      '11111111'
    ]],
    ['TILE_PLATFORM', [
      '33333333',
      '22222222',
      '11111111',
      '.111111.',
      '..1111..',
      '........',
      '........',
      '........'
    ]],
    ['TILE_QBLOCK', [
      '33333333',
      '31111113',
      '31333313',
      '31311313',
      '31133113',
      '31111113',
      '31311313',
      '33333333'
    ]],
    ['TILE_COIN', [
      '..3333..',
      '.322223.',
      '32111323',
      '32111323',
      '32111323',
      '32111323',
      '.322223.',
      '..3333..'
    ]],
    ['TILE_SPIKE', [
      '...33...',
      '...33...',
      '..3333..',
      '..3333..',
      '.333333.',
      '.333333.',
      '33333333',
      '33333333'
    ]],
    ['TILE_FLAG', [
      '.1111111',
      '.1222222',
      '.1111111',
      '.1......',
      '.1......',
      '.1......',
      '.1......',
      '.1......'
    ]],
    ['TILE_CLOUD', [
      '........',
      '...333..',
      '.3333333',
      '33333333',
      '22222222',
      '........',
      '........',
      '........'
    ]],
    ['TILE_TRUNK', [
      '...11...',
      '...11...',
      '..1111..',
      '..1111..',
      '..1221..',
      '..1221..',
      '.112211.',
      '11111111'
    ]],
    ['TILE_LEAVES', [
      '.222222.',
      '23333332',
      '23222232',
      '22233222',
      '23222232',
      '23333332',
      '.222222.',
      '........'
    ]],
    ['TILE_STAR', [
      '...3....',
      '...3....',
      '.33333..',
      '..333...',
      '.33.33..',
      '3.....3.',
      '........',
      '........'
    ]],
    ['TILE_HERO_TL', [
      '...1111.',
      '..111111',
      '..333333',
      '..323333',
      '..333333',
      '...333..',
      '..22222.',
      '.2222222'
    ]],
    ['TILE_HERO_TR', [
      '1111....',
      '111111..',
      '333333..',
      '333323..',
      '333333..',
      '..333...',
      '.22222..',
      '2222222.'
    ]],
    ['TILE_HERO_BL', [
      '22222222',
      '22222222',
      '.222222.',
      '.222222.',
      '.222222.',
      '.111111.',
      '11111111',
      '1111111.'
    ]],
    ['TILE_HERO_BR', [
      '22222222',
      '22222222',
      '.222222.',
      '.222222.',
      '.222222.',
      '.111111.',
      '11111111',
      '.1111111'
    ]],
    ['TILE_RUN_BL', [
      '22222222',
      '22222222',
      '222222..',
      '22222...',
      '2222....',
      '1111....',
      '111111..',
      '........'
    ]],
    ['TILE_RUN_BR', [
      '22222222',
      '22222222',
      '..222222',
      '...22222',
      '....2222',
      '....1111',
      '..111111',
      '........'
    ]],
    ['TILE_ENEMY_TL', [
      '..111111',
      '.1111111',
      '11331111',
      '11111111',
      '11111111',
      '12222222',
      '12222222',
      '11111111'
    ]],
    ['TILE_ENEMY_TR', [
      '111111..',
      '1111111.',
      '11111331',
      '11111111',
      '11111111',
      '22222221',
      '22222221',
      '11111111'
    ]],
    ['TILE_ENEMY_BL', [
      '11111111',
      '11111111',
      '11111111',
      '.111111.',
      '.111111.',
      '.333333.',
      '33333333',
      '........'
    ]],
    ['TILE_ENEMY_BR', [
      '11111111',
      '11111111',
      '11111111',
      '.111111.',
      '.111111.',
      '.333333.',
      '33333333',
      '........'
    ]],
    ['TILE_HEART', [
      '.33..33.',
      '33333333',
      '33333333',
      '.333333.',
      '..3333..',
      '...33...',
      '........',
      '........'
    ]]
  ];

  // 關卡建造器：96x30 格。字元意義：
  // # 地面  B 磚塊  = 平台  ? 問號磚  o 金幣  X 尖刺
  // E 敵人生成點  G 旗幟  C 雲  T 樹幹  L 樹葉  . 空
  function buildPlatformLevel() {
    var W = 96;
    var H = 30;
    var grid = [];
    var x;
    var y;
    for (y = 0; y < H; y++) {
      var row = [];
      for (x = 0; x < W; x++) row.push('.');
      grid.push(row);
    }
    function set(cx, cy, ch) {
      if (cx >= 0 && cx < W && cy >= 0 && cy < H) grid[cy][cx] = ch;
    }
    function rect(cx, cy, w, h, ch) {
      for (var j = 0; j < h; j++) {
        for (var i = 0; i < w; i++) set(cx + i, cy + j, ch);
      }
    }
    function ground(cx, w) { rect(cx, 28, w, 2, '#'); }
    function platform(cx, cy, w) { rect(cx, cy, w, 1, '='); }
    function coins(cx, cy, n) { rect(cx, cy, n, 1, 'o'); }
    function spikes(cx, n) { rect(cx, 27, n, 1, 'X'); }
    function cloud(cx, cy) { set(cx, cy, 'C'); set(cx + 1, cy, 'C'); }
    function tree(cx) {
      set(cx, 24, 'L'); set(cx, 25, 'L');
      set(cx, 26, 'T'); set(cx, 27, 'T');
    }
    // 地面段與坑洞（坑寬 2-4 格，跳躍可越）
    ground(0, 14);
    ground(17, 14);
    ground(34, 14);
    ground(52, 14);
    ground(69, 14);
    ground(85, 11);
    // 平台階梯（每階上升不超過 4 格）
    platform(5, 24, 5);
    platform(11, 20, 5);
    platform(18, 24, 6);
    platform(25, 20, 5);
    platform(32, 24, 4);
    platform(37, 20, 5);
    platform(43, 16, 6);
    platform(50, 21, 4);
    platform(55, 24, 6);
    platform(61, 20, 5);
    platform(67, 24, 4);
    platform(72, 20, 6);
    platform(79, 24, 5);
    platform(85, 20, 5);
    platform(90, 24, 4);
    // 磚塊裝飾（不擋地面路線，避免玩家卡在平台下方）
    rect(21, 25, 3, 1, 'B');
    rect(58, 25, 3, 1, 'B');
    rect(82, 25, 2, 1, 'B');
    // 問號磚（由下方頂）
    set(13, 16, '?');
    set(45, 12, '?');
    set(63, 16, '?');
    set(87, 16, '?');
    // 金幣：平台上方、坑洞上方、地面
    coins(6, 23, 3);
    coins(12, 19, 3);
    coins(19, 23, 4);
    coins(26, 19, 3);
    coins(14, 25, 3);
    coins(38, 19, 3);
    coins(44, 15, 4);
    coins(48, 24, 4);
    coins(56, 23, 4);
    coins(62, 19, 3);
    coins(66, 25, 3);
    coins(73, 19, 4);
    coins(80, 23, 3);
    coins(86, 19, 3);
    coins(3, 27, 3);
    coins(53, 27, 2);
    // 尖刺
    spikes(20, 2);
    spikes(45, 2);
    spikes(59, 2);
    spikes(76, 2);
    // 敵人生成點（地面 y=26，平台上 y=平台-2）
    set(24, 26, 'E');
    set(38, 26, 'E');
    set(57, 22, 'E');
    set(64, 26, 'E');
    set(81, 26, 'E');
    set(88, 26, 'E');
    // 景物
    cloud(4, 4); cloud(16, 3); cloud(28, 5); cloud(41, 3);
    cloud(54, 4); cloud(66, 3); cloud(78, 5); cloud(90, 4);
    tree(2);
    tree(35);
    tree(70);
    // 終點旗幟
    set(92, 25, 'G');
    set(92, 26, 'G');
    set(92, 27, 'G');
    var bytes = [];
    for (y = 0; y < H; y++) {
      for (x = 0; x < W; x++) bytes.push(grid[y][x].charCodeAt(0));
    }
    return bytes;
  }

  var PLATFORM_ASM = `
; ============================================================
; PLATFORM QUEST - scrolling platformer, 96x30 tile level.
; Level copy in RAM at $1000 (2880 bytes) so coins, question
; blocks and enemy spawns can be edited at runtime.
; Player box 12x14 px, drawn as 4 sprites (16x16).
; Camera follows the player; SCROLLX scrolls the background
; and newly exposed columns are redrawn into the ring map.
; HUD is sprites because the background scrolls.
; ============================================================
${tileConstants(PLATFORM_TILES)}
state = $10
px_lo = $11
px_hi = $12
py = $13
vx = $14
vy = $15
on_ground = $16
face = $17
coyote = $18
jump_buf = $19
invincible = $1A
lives = $1B
coins = $1C
score = $1D
hi_score = $1E
cam_lo = $1F
cam_hi = $20
cam_tx = $21
blink = $22
state_timer = $23
anim_timer = $24
checkpoint = $25
level_num = $26
chk_tx = $27
chk_ty = $28
chk_char = $29
draw_tx = $2A
draw_ty = $2B
p_tile = $2C
p_pal = $2D
p_attr = $2E
p_tmp = $2F
p_tmp2 = $30
scr_x = $31
scr_hi = $32
idx = $33
enemy_count = $34
enemy_timer = $35
hud_h = $36
hud_t = $37
hud_o = $38
head_tx = $39
head_ty = $3A
e_xlo = $0200
e_xhi = $0210
e_y = $0220
e_dir = $0230
e_alive = $0240
level_ram = $1000
ST_TITLE = 0
ST_PLAY = 1
ST_OVER = 2
ST_CLEAR = 3
ST_PAUSE = 4

        .entry game_entry
        .nmi nmi_handler
        .irq irq_handler

game_entry:
        JSR init_common
        LDA #<tile_data
        STA ptr_lo
        LDA #>tile_data
        STA ptr_hi
        LDA #$00
        STA dst_lo
        LDA #$C0
        STA dst_hi
        LDA #${tileDataBytes(PLATFORM_TILES) & 255}
        STA cnt_lo
        LDA #${(tileDataBytes(PLATFORM_TILES) >> 8) & 255}
        STA cnt_hi
        JSR copy_block
        JSR copy_palette
        LDA #$E0
        STA PPUCTRL
        JSR show_title
main_loop:
        JSR wait_frame
        LDA state
        CMP #ST_TITLE
        BEQ @title
        CMP #ST_PLAY
        BEQ @play
        CMP #ST_OVER
        BEQ @over
        CMP #ST_CLEAR
        BEQ @clear
        JSR update_pause
        JMP main_loop
@title:
        JSR update_title
        JMP main_loop
@play:
        JSR update_play
        JMP main_loop
@over:
        JSR update_over
        JMP main_loop
@clear:
        JSR update_clear
        JMP main_loop

; ------------------------------------------------------------
; show_title: static screen (scroll reset), rules, deco.
; ------------------------------------------------------------
show_title:
        LDA #ST_TITLE
        STA state
        LDA #0
        STA blink
        STA SCROLLX
        STA SCROLLY
        STA PPUMASK
        JSR clear_screen
        LDA #0
        STA tmp0
        LDA #<txt_quest
        STA ptr_lo
        LDA #>txt_quest
        STA ptr_hi
        LDX #8
        LDY #5
        JSR print_text
        LDA #<txt_move_jump
        STA ptr_lo
        LDA #>txt_move_jump
        STA ptr_hi
        LDX #9
        LDY #9
        JSR print_text
        LDA #<txt_stomp
        STA ptr_lo
        LDA #>txt_stomp
        STA ptr_hi
        LDX #9
        LDY #11
        JSR print_text
        LDA #<txt_flag
        STA ptr_lo
        LDA #>txt_flag
        STA ptr_hi
        LDX #8
        LDY #13
        JSR print_text
        LDA #<txt_hi
        STA ptr_lo
        LDA #>txt_hi
        STA ptr_hi
        LDX #12
        LDY #17
        JSR print_text
        LDA hi_score
        LDX #15
        LDY #17
        JSR print_dec8
        ; deco ground, coin, flag
        LDA #2
        STA tmp0
        LDA #8
        STA tmp2
        LDX #0
        LDY #27
@ground:
        LDA #TILE_GROUND
        JSR set_cell
        INX
        CPX #32
        BNE @ground
        LDA #3
        STA tmp0
        LDA #0
        STA tmp2
        LDX #10
        LDY #25
        LDA #TILE_COIN
        JSR set_cell
        LDX #14
        LDY #25
        LDA #TILE_COIN
        JSR set_cell
        LDA #1
        STA tmp0
        LDX #20
        LDY #25
        LDA #TILE_FLAG
        JSR set_cell
        LDX #20
        LDY #26
        LDA #TILE_FLAG
        JSR set_cell
        RTS

update_title:
        INC blink
        LDA blink
        AND #31
        BNE @check
        LDA blink
        AND #32
        BEQ @show_press
        LDA #0
        STA tmp0
        STA tmp2
        LDX #10
@erase:
        LDY #21
        LDA #0
        JSR set_cell
        INX
        CPX #22
        BNE @erase
        JMP @check
@show_press:
        LDA #0
        STA tmp0
        LDA #<txt_press_start
        STA ptr_lo
        LDA #>txt_press_start
        STA ptr_hi
        LDX #10
        LDY #21
        JSR print_text
@check:
        LDA joy_pressed
        BEQ @done
        JSR start_game
@done:
        RTS

; start_game: fresh score/lives, then build the level.
start_game:
        LDA #0
        STA score
        STA checkpoint
        LDA #3
        STA lives
        LDA #1
        STA level_num
        JSR init_level
        LDA #45
        LDX #10
        JSR beep
        RTS

; ------------------------------------------------------------
; init_level: copy level ROM to RAM, spawn enemies from E
; markers, reset player/camera, draw the visible columns.
; ------------------------------------------------------------
init_level:
        LDA #ST_PLAY
        STA state
        LDA #0
        STA coins
        STA vx
        STA vy
        STA face
        STA coyote
        STA jump_buf
        STA invincible
        STA checkpoint
        STA cam_lo
        STA cam_hi
        STA cam_tx
        STA SCROLLX
        STA SCROLLY
        STA PPUMASK
        LDA #16
        STA px_lo
        LDA #0
        STA px_hi
        LDA #210
        STA py
        LDA #<level_data
        STA ptr_lo
        LDA #>level_data
        STA ptr_hi
        LDA #$00
        STA dst_lo
        LDA #$10
        STA dst_hi
        LDA #$40
        STA cnt_lo
        LDA #$0B
        STA cnt_hi
        JSR copy_block
        JSR spawn_enemies
        JSR clear_screen
        JSR draw_all_columns
        JSR update_sprites
        RTS

; ------------------------------------------------------------
; spawn_enemies: scan the level copy for E markers, record
; up to 8 walkers, erase the markers.
; ------------------------------------------------------------
spawn_enemies:
        LDA #0
        STA enemy_count
        STA chk_ty
@row:
        LDA #0
        STA chk_tx
@col:
        JSR char_at
        CMP #69
        BNE @next
        LDA enemy_count
        CMP #8
        BCS @erase
        LDX enemy_count
        LDA chk_tx
        ASL A
        ASL A
        ASL A
        STA e_xlo,X
        LDA chk_tx
        LSR A
        LSR A
        LSR A
        LSR A
        LSR A
        STA e_xhi,X
        LDA chk_ty
        ASL A
        ASL A
        ASL A
        STA e_y,X
        LDA #255
        STA e_dir,X
        LDA #1
        STA e_alive,X
        INC enemy_count
@erase:
        LDA #46
        JSR set_level_char
@next:
        INC chk_tx
        LDA chk_tx
        CMP #96
        BCC @col
        INC chk_ty
        LDA chk_ty
        CMP #30
        BCC @row
        RTS

; ------------------------------------------------------------
; calc_level_ptr: chk_tx/chk_ty -> ptr = $1000 + ty*96 + tx.
; ty*96 = ty*64 + ty*32, computed with 16-bit shifts.
; ------------------------------------------------------------
calc_level_ptr:
        LDA chk_ty
        STA num_lo
        LDA #0
        STA num_hi
        LDX #5
@shift32:
        ASL num_lo
        ROL num_hi
        DEX
        BNE @shift32
        LDA num_lo
        STA dst_lo
        LDA num_hi
        STA dst_hi
        ASL num_lo
        ROL num_hi
        LDA num_lo
        CLC
        ADC dst_lo
        STA num_lo
        LDA num_hi
        ADC dst_hi
        STA num_hi
        LDA num_lo
        CLC
        ADC chk_tx
        STA ptr_lo
        LDA num_hi
        ADC #$10
        STA ptr_hi
        RTS

; char_at: chk_tx/chk_ty -> A = level char. Out of the
; horizontal bounds reads as wall, below the level as empty.
char_at:
        LDA chk_tx
        CMP #96
        BCS @wall
        LDA chk_ty
        CMP #30
        BCS @empty
        JSR calc_level_ptr
        LDY #0
        LDA (ptr_lo),Y
        RTS
@wall:
        LDA #35
        RTS
@empty:
        LDA #46
        RTS

; set_level_char: A = char written at chk_tx/chk_ty.
set_level_char:
        STA p_tmp
        JSR calc_level_ptr
        LDY #0
        LDA p_tmp
        STA (ptr_lo),Y
        RTS

; solid_at: A=1 if chk cell is ground/brick/platform/?.
; The char itself is left in chk_char.
solid_at:
        JSR char_at
        STA chk_char
        CMP #35
        BEQ @yes
        CMP #66
        BEQ @yes
        CMP #61
        BEQ @yes
        CMP #63
        BEQ @yes
        LDA #0
        RTS
@yes:
        LDA #1
        RTS

; ------------------------------------------------------------
; draw_char_cell: A = char, draw_tx/draw_ty = world cell.
; Maps the char to a tile/palette/attribute and writes it
; at map column draw_tx & 31 (ring buffer for scrolling).
; ------------------------------------------------------------
draw_char_cell:
        STA chk_char
        LDA #0
        STA p_tile
        STA p_pal
        STA p_attr
        LDA chk_char
        CMP #35
        BEQ @ground
        CMP #66
        BEQ @brick
        CMP #61
        BEQ @platform
        CMP #63
        BEQ @qblock
        CMP #111
        BEQ @coin
        CMP #88
        BEQ @spike
        CMP #71
        BEQ @to_flag
        CMP #67
        BEQ @to_cloud
        CMP #84
        BEQ @to_trunk
        CMP #76
        BEQ @to_leaves
        JMP @sky
@to_flag:
        JMP @flag
@to_cloud:
        JMP @cloud
@to_trunk:
        JMP @trunk
@to_leaves:
        JMP @leaves
@ground:
        LDA #TILE_GROUND
        STA p_tile
        LDA #2
        STA p_pal
        LDA #8
        STA p_attr
        JMP @draw
@brick:
        LDA #TILE_BRICK
        STA p_tile
        LDA #1
        STA p_pal
        LDA #8
        STA p_attr
        JMP @draw
@platform:
        LDA #TILE_PLATFORM
        STA p_tile
        LDA #1
        STA p_pal
        LDA #8
        STA p_attr
        JMP @draw
@qblock:
        LDA #TILE_QBLOCK
        STA p_tile
        LDA #3
        STA p_pal
        LDA #8
        STA p_attr
        JMP @draw
@coin:
        LDA #TILE_COIN
        STA p_tile
        LDA #3
        STA p_pal
        JMP @draw
@spike:
        LDA #TILE_SPIKE
        STA p_tile
        LDA #0
        STA p_pal
        JMP @draw
@flag:
        LDA #TILE_FLAG
        STA p_tile
        LDA #1
        STA p_pal
        JMP @draw
@cloud:
        LDA #TILE_CLOUD
        STA p_tile
        LDA #0
        STA p_pal
        JMP @draw
@trunk:
        LDA #TILE_TRUNK
        STA p_tile
        LDA #1
        STA p_pal
        JMP @draw
@leaves:
        LDA #TILE_LEAVES
        STA p_tile
        LDA #2
        STA p_pal
        JMP @draw
@sky:
        ; sparse deterministic stars in the upper sky
        LDA draw_ty
        CMP #18
        BCS @draw
        LDA draw_tx
        CLC
        ADC draw_ty
        ADC draw_ty
        AND #15
        BNE @draw
        LDA #TILE_STAR
        STA p_tile
        LDA #3
        STA p_pal
@draw:
        LDA p_pal
        STA tmp0
        LDA p_attr
        STA tmp2
        LDA draw_tx
        AND #31
        TAX
        LDY draw_ty
        LDA p_tile
        JSR set_cell
        RTS

; draw_column: draw_tx = world column, all 30 rows.
draw_column:
        LDA #0
        STA draw_ty
@loop:
        LDA draw_tx
        STA chk_tx
        LDA draw_ty
        STA chk_ty
        JSR char_at
        JSR draw_char_cell
        INC draw_ty
        LDA draw_ty
        CMP #30
        BCC @loop
        RTS

; draw_all_columns: the 32 columns starting at cam_tx.
draw_all_columns:
        LDA cam_tx
        STA draw_tx
        LDA #32
        STA p_tmp
@loop:
        JSR draw_column
        INC draw_tx
        DEC p_tmp
        BNE @loop
        RTS

; redraw_world_cell: chk_tx/chk_ty cell redrawn in place
; (used after collecting a coin or bumping a ? block).
redraw_world_cell:
        LDA chk_tx
        STA draw_tx
        LDA chk_ty
        STA draw_ty
        JSR char_at
        JMP draw_char_cell

; ------------------------------------------------------------
; update_camera: cam = clamp(px - 112, 0, 512). When the
; left tile changes, draw the newly exposed column.
; ------------------------------------------------------------
update_camera:
        LDA px_lo
        SEC
        SBC #112
        STA cam_lo
        LDA px_hi
        SBC #0
        STA cam_hi
        BMI @clamp_lo
        LDA cam_hi
        CMP #2
        BCC @have_cam
        BNE @clamp_hi
        LDA cam_lo
        BEQ @have_cam
@clamp_hi:
        LDA #0
        STA cam_lo
        LDA #2
        STA cam_hi
        JMP @have_cam
@clamp_lo:
        LDA #0
        STA cam_lo
        STA cam_hi
@have_cam:
        LDA cam_lo
        STA SCROLLX
        LDA cam_hi
        ASL A
        ASL A
        ASL A
        ASL A
        ASL A
        STA p_tmp
        LDA cam_lo
        LSR A
        LSR A
        LSR A
        ORA p_tmp
        STA p_tmp
        CMP cam_tx
        BEQ @done
        BCS @moved_right
        LDA p_tmp
        STA cam_tx
        STA draw_tx
        JSR draw_column
        RTS
@moved_right:
        LDA p_tmp
        STA cam_tx
        CLC
        ADC #31
        STA draw_tx
        JSR draw_column
@done:
        RTS

; calc_px_tile: A = pixel offset from player left edge ->
; chk_tx = (px + offset) >> 3.
calc_px_tile:
        CLC
        ADC px_lo
        STA p_tmp
        LDA px_hi
        ADC #0
        ASL A
        ASL A
        ASL A
        ASL A
        ASL A
        STA chk_tx
        LDA p_tmp
        LSR A
        LSR A
        LSR A
        ORA chk_tx
        STA chk_tx
        RTS

; set_px_from_tx: A = tile x -> px = tile x * 8.
set_px_from_tx:
        STA p_tmp
        LSR A
        LSR A
        LSR A
        LSR A
        LSR A
        STA px_hi
        LDA p_tmp
        ASL A
        ASL A
        ASL A
        STA px_lo
        RTS

; add_score: A = points, score caps at 255.
add_score:
        CLC
        ADC score
        BCC @ok
        LDA #255
@ok:
        STA score
        RTS

; ------------------------------------------------------------
; update_play: input, physics, collisions, interactions,
; enemies, camera, sprites. Pause grayscales the screen.
; ------------------------------------------------------------
update_play:
        LDA joy_pressed
        AND #JOY_START
        BEQ @no_pause
        LDA #ST_PAUSE
        STA state
        LDA #1
        STA PPUMASK
        LDA #90
        LDX #6
        JSR beep
        RTS
@no_pause:
        JSR player_input
        JSR player_physics
        LDA state
        CMP #ST_PLAY
        BNE @done
        JSR player_interact
        LDA state
        CMP #ST_PLAY
        BNE @done
        JSR update_enemies
        LDA state
        CMP #ST_PLAY
        BNE @done
        JSR update_camera
        INC anim_timer
        LDA invincible
        BEQ @sprites
        DEC invincible
@sprites:
        JSR update_sprites
@done:
        RTS

update_pause:
        LDA joy_pressed
        AND #JOY_START_A
        BEQ @done
        LDA #ST_PLAY
        STA state
        LDA #0
        STA PPUMASK
@done:
        RTS

; ------------------------------------------------------------
; player_input: accelerate/friction, facing, jump buffer
; and coyote time bookkeeping.
; ------------------------------------------------------------
player_input:
        LDA joy
        AND #JOY_LEFT
        BEQ @check_right
        LDA vx
        CMP #253
        BEQ @face_left
        DEC vx
@face_left:
        LDA #1
        STA face
        JMP @jump_input
@check_right:
        LDA joy
        AND #JOY_RIGHT
        BEQ @friction
        LDA vx
        CMP #3
        BEQ @face_right
        INC vx
@face_right:
        LDA #0
        STA face
        JMP @jump_input
@friction:
        LDA vx
        BEQ @jump_input
        BMI @friction_neg
        DEC vx
        JMP @jump_input
@friction_neg:
        INC vx
@jump_input:
        LDA joy_pressed
        AND #JOY_A
        BEQ @buffer_tick
        LDA #6
        STA jump_buf
        JMP @coyote_tick
@buffer_tick:
        LDA jump_buf
        BEQ @coyote_tick
        DEC jump_buf
@coyote_tick:
        LDA on_ground
        BEQ @coyote_dec
        LDA #6
        STA coyote
        RTS
@coyote_dec:
        LDA coyote
        BEQ @done
        DEC coyote
@done:
        RTS

; ------------------------------------------------------------
; player_physics: jump, gravity, axis-separated movement
; with tile collision on both axes.
; ------------------------------------------------------------
player_physics:
        LDA jump_buf
        BEQ @no_jump
        LDA on_ground
        BNE @do_jump
        LDA coyote
        BEQ @no_jump
@do_jump:
        LDA #247
        STA vy
        LDA #0
        STA on_ground
        STA coyote
        STA jump_buf
        LDA #55
        LDX #7
        JSR beep
@no_jump:
        ; variable jump height: releasing A cuts the rise
        LDA joy
        AND #JOY_A
        BNE @gravity
        LDA vy
        BPL @gravity
        CMP #252
        BCS @gravity
        LDA #252
        STA vy
@gravity:
        LDA vy
        CMP #7
        BEQ @move_x
        INC vy
@move_x:
        JSR move_px_by_vx
        JSR collide_x
        JSR move_py_by_vy
        LDA state
        CMP #ST_PLAY
        BNE @done
        JSR collide_y
@done:
        RTS

; move_px_by_vx: px += vx (signed), clamped to the level.
move_px_by_vx:
        LDA vx
        BMI @negative
        LDA px_lo
        CLC
        ADC vx
        STA px_lo
        LDA px_hi
        ADC #0
        STA px_hi
        JMP @clamp
@negative:
        LDA px_lo
        CLC
        ADC vx
        STA px_lo
        LDA px_hi
        ADC #255
        STA px_hi
@clamp:
        LDA px_hi
        BMI @clamp_lo
        CMP #3
        BCC @done
        BNE @clamp_hi
        LDA px_lo
        CMP #241
        BCC @done
@clamp_hi:
        LDA #240
        STA px_lo
        LDA #2
        STA px_hi
        RTS
@clamp_lo:
        LDA #0
        STA px_lo
        STA px_hi
@done:
        RTS

; ------------------------------------------------------------
; collide_x: if the leading edge entered a solid tile,
; push the player back out and stop horizontal motion.
; ------------------------------------------------------------
collide_x:
        LDA vx
        BEQ @done
        BMI @moving_left
        LDA #11
        JSR calc_px_tile
        JMP @check_rows
@moving_left:
        LDA #0
        JSR calc_px_tile
@check_rows:
        LDA py
        CLC
        ADC #2
        LSR A
        LSR A
        LSR A
        STA chk_ty
        JSR solid_at
        BNE @hit
        LDA py
        CLC
        ADC #13
        LSR A
        LSR A
        LSR A
        STA chk_ty
        JSR solid_at
        BEQ @done
@hit:
        LDA vx
        BMI @push_right
        LDA chk_tx
        JSR set_px_from_tx
        LDA px_lo
        SEC
        SBC #12
        STA px_lo
        LDA px_hi
        SBC #0
        STA px_hi
        JMP @stop
@push_right:
        LDA chk_tx
        CLC
        ADC #1
        JSR set_px_from_tx
@stop:
        LDA #0
        STA vx
@done:
        RTS

; ------------------------------------------------------------
; move_py_by_vy: py += vy. Falling below the level hurts;
; rising past the top clamps.
; ------------------------------------------------------------
move_py_by_vy:
        LDA vy
        BMI @rising
        LDA py
        CLC
        ADC vy
        STA py
        BCS @fell
        CMP #234
        BCC @done
@fell:
        ; a pit always costs a life, even while invincible,
        ; otherwise the player would fall forever
        LDA #0
        STA invincible
        JSR hurt_player
        RTS
@rising:
        LDA py
        CLC
        ADC vy
        STA py
        BCS @done
        LDA #0
        STA py
        STA vy
@done:
        RTS

; ------------------------------------------------------------
; collide_y: landing on solid tiles sets on_ground; hitting
; a ceiling stops the rise and bumps ? blocks for a coin.
; ------------------------------------------------------------
collide_y:
        LDA vy
        BMI @head
        LDA py
        CLC
        ADC #14
        LSR A
        LSR A
        LSR A
        STA chk_ty
        LDA #1
        JSR calc_px_tile
        JSR solid_at
        BNE @land
        LDA #10
        JSR calc_px_tile
        JSR solid_at
        BEQ @airborne
@land:
        LDA chk_ty
        ASL A
        ASL A
        ASL A
        SEC
        SBC #14
        STA py
        LDA #0
        STA vy
        LDA #1
        STA on_ground
        RTS
@airborne:
        LDA #0
        STA on_ground
        RTS
@head:
        LDA py
        LSR A
        LSR A
        LSR A
        STA chk_ty
        STA head_ty
        LDA #1
        JSR calc_px_tile
        STA head_tx
        JSR solid_at
        BNE @bonk
        LDA #10
        JSR calc_px_tile
        STA head_tx
        JSR solid_at
        BEQ @done
@bonk:
        LDA head_ty
        CLC
        ADC #1
        ASL A
        ASL A
        ASL A
        STA py
        LDA #0
        STA vy
        ; ? block becomes brick and pays a coin
        LDA head_tx
        STA chk_tx
        LDA head_ty
        STA chk_ty
        JSR char_at
        CMP #63
        BNE @done
        LDA #66
        JSR set_level_char
        JSR redraw_world_cell
        INC coins
        LDA #5
        JSR add_score
        LDA #30
        LDX #9
        JSR beep
@done:
        RTS

; ------------------------------------------------------------
; player_interact: centre-tile pickups and hazards, plus
; the halfway checkpoint.
; ------------------------------------------------------------
player_interact:
        LDA px_hi
        CMP #2
        BCS @set_checkpoint
        CMP #1
        BNE @centre
        LDA px_lo
        CMP #128
        BCC @centre
@set_checkpoint:
        LDA #1
        STA checkpoint
@centre:
        LDA #6
        JSR calc_px_tile
        LDA py
        CLC
        ADC #7
        LSR A
        LSR A
        LSR A
        STA chk_ty
        JSR char_at
        CMP #111
        BEQ @coin
        CMP #88
        BEQ @spike
        CMP #71
        BEQ @goal
        RTS
@coin:
        LDA #46
        JSR set_level_char
        JSR redraw_world_cell
        INC coins
        LDA #2
        JSR add_score
        LDA #35
        LDX #6
        JSR beep
        RTS
@spike:
        JMP hurt_player
@goal:
        JMP level_clear

; ------------------------------------------------------------
; hurt_player: lose a life and respawn at the start or the
; checkpoint, briefly invincible. No lives left: game over.
; ------------------------------------------------------------
hurt_player:
        LDA invincible
        BNE @done
        DEC lives
        LDA #18
        LDX #22
        JSR noise_hit
        LDA lives
        BEQ @over
        LDA #120
        STA invincible
        LDA #0
        STA vx
        STA vy
        LDA checkpoint
        BEQ @respawn_start
        LDA #168
        STA px_lo
        LDA #1
        STA px_hi
        JMP @respawn_y
@respawn_start:
        LDA #16
        STA px_lo
        LDA #0
        STA px_hi
@respawn_y:
        LDA #210
        STA py
        JSR update_camera
        JSR draw_all_columns
        JSR update_sprites
@done:
        RTS
@over:
        JMP game_over

; level_clear: bonus, overlay screen, next loop is faster.
level_clear:
        LDA #ST_CLEAR
        STA state
        LDA #90
        STA state_timer
        LDA #50
        JSR add_score
        LDA score
        CMP hi_score
        BCC @show
        STA hi_score
@show:
        LDA #0
        STA SCROLLX
        JSR clear_screen
        LDA #0
        STA tmp0
        LDA #<txt_level_clear
        STA ptr_lo
        LDA #>txt_level_clear
        STA ptr_hi
        LDX #10
        LDY #10
        JSR print_text
        LDA #<txt_coins
        STA ptr_lo
        LDA #>txt_coins
        STA ptr_hi
        LDX #10
        LDY #13
        JSR print_text
        LDA coins
        LDX #16
        LDY #13
        JSR print_dec8
        LDA #<txt_score
        STA ptr_lo
        LDA #>txt_score
        STA ptr_hi
        LDX #10
        LDY #15
        JSR print_text
        LDA score
        LDX #16
        LDY #15
        JSR print_dec8
        LDA #<txt_press_start
        STA ptr_lo
        LDA #>txt_press_start
        STA ptr_hi
        LDX #10
        LDY #19
        JSR print_text
        LDA #30
        LDX #20
        JSR beep
        RTS

update_clear:
        LDA state_timer
        BEQ @check
        DEC state_timer
@check:
        LDA joy_pressed
        BEQ @done
        INC level_num
        LDA lives
        CMP #5
        BCS @next
        INC lives
@next:
        JSR init_level
@done:
        RTS

game_over:
        LDA #ST_OVER
        STA state
        LDA #60
        STA state_timer
        LDA score
        CMP hi_score
        BCC @show
        STA hi_score
@show:
        LDA #0
        STA SCROLLX
        STA PPUMASK
        JSR clear_screen
        LDA #1
        STA tmp0
        LDA #<txt_game_over
        STA ptr_lo
        LDA #>txt_game_over
        STA ptr_hi
        LDX #11
        LDY #11
        JSR print_text
        LDA #0
        STA tmp0
        LDA #<txt_score
        STA ptr_lo
        LDA #>txt_score
        STA ptr_hi
        LDX #10
        LDY #14
        JSR print_text
        LDA score
        LDX #16
        LDY #14
        JSR print_dec8
        LDA #<txt_press_start
        STA ptr_lo
        LDA #>txt_press_start
        STA ptr_hi
        LDX #10
        LDY #18
        JSR print_text
        RTS

update_over:
        LDA state_timer
        BEQ @check
        DEC state_timer
        RTS
@check:
        LDA joy_pressed
        BEQ @done
        JSR start_game
@done:
        RTS

; ------------------------------------------------------------
; update_enemies: patrol walkers. They turn at walls and
; ledges. Player contact: stomp kills, side touch hurts.
; Enemy speed rises with level_num (move every 2nd frame,
; then every frame).
; ------------------------------------------------------------
update_enemies:
        INC enemy_timer
        LDA level_num
        CMP #2
        BCS @move_all
        LDA enemy_timer
        AND #1
        BNE @collide
@move_all:
        LDA #0
        STA idx
@move_loop:
        LDA idx
        CMP enemy_count
        BCS @collide
        LDX idx
        LDA e_alive,X
        BEQ @move_next
        JSR move_one_enemy
@move_next:
        INC idx
        JMP @move_loop
@collide:
        LDA #0
        STA idx
@hit_loop:
        LDA idx
        CMP enemy_count
        BCS @done
        LDX idx
        LDA e_alive,X
        BEQ @hit_next
        JSR check_enemy_touch
        LDA state
        CMP #ST_PLAY
        BNE @done
@hit_next:
        INC idx
        JMP @hit_loop
@done:
        RTS

; move_one_enemy: idx selects the walker. Steps 1 px in
; e_dir, then probes ahead for wall / ledge and turns.
move_one_enemy:
        LDX idx
        LDA e_dir,X
        BMI @step_left
        INC e_xlo,X
        BNE @probe
        INC e_xhi,X
        JMP @probe
@step_left:
        LDA e_xlo,X
        BNE @dec_lo
        DEC e_xhi,X
@dec_lo:
        DEC e_xlo,X
@probe:
        ; ahead tile x
        LDX idx
        LDA e_xhi,X
        ASL A
        ASL A
        ASL A
        ASL A
        ASL A
        STA chk_tx
        LDA e_xlo,X
        LSR A
        LSR A
        LSR A
        ORA chk_tx
        STA chk_tx
        LDA e_dir,X
        BMI @ahead_left
        INC chk_tx
        INC chk_tx
        JMP @probe_rows
@ahead_left:
        DEC chk_tx
@probe_rows:
        LDA e_y,X
        LSR A
        LSR A
        LSR A
        STA chk_ty
        INC chk_ty
        JSR solid_at
        BNE @turn
        INC chk_ty
        JSR solid_at
        BNE @done
@turn:
        LDX idx
        LDA e_dir,X
        JSR neg_a
        STA e_dir,X
@done:
        RTS

; ------------------------------------------------------------
; check_enemy_touch: AABB test in screen space. Stomp when
; falling onto the top half; otherwise the player is hurt.
; ------------------------------------------------------------
check_enemy_touch:
        LDX idx
        LDA e_xlo,X
        SEC
        SBC cam_lo
        STA scr_x
        LDA e_xhi,X
        SBC cam_hi
        STA scr_hi
        BNE @done_early
        JMP @overlap
@done_early:
        RTS
@overlap:
        LDA px_lo
        SEC
        SBC cam_lo
        STA p_tmp
        ; horizontal overlap: scr_x < p_tmp+12 and p_tmp < scr_x+16
        LDA p_tmp
        CLC
        ADC #12
        CMP scr_x
        BCC @done
        BEQ @done
        LDA scr_x
        CLC
        ADC #16
        CMP p_tmp
        BCC @done
        BEQ @done
        LDX idx
        LDA e_y,X
        STA p_tmp2
        LDA py
        CLC
        ADC #14
        CMP p_tmp2
        BCC @done
        BEQ @done
        LDA p_tmp2
        CLC
        ADC #16
        CMP py
        BCC @done
        BEQ @done
        LDA vy
        BMI @hurt
        BEQ @hurt
        LDA py
        CLC
        ADC #14
        SEC
        SBC p_tmp2
        CMP #9
        BCS @hurt
        ; stomp!
        LDX idx
        LDA #0
        STA e_alive,X
        LDA #10
        JSR add_score
        LDA #250
        STA vy
        LDA #70
        LDX #8
        JSR beep
        RTS
@hurt:
        JSR hurt_player
@done:
        RTS

; ------------------------------------------------------------
; update_sprites: hero (4), enemies (4 each), HUD digits.
; Screen x = world x - cam; off-screen sprites are hidden.
; ------------------------------------------------------------
update_sprites:
        JSR draw_hero
        JSR draw_enemies
        JSR draw_hud_sprites
        RTS

draw_hero:
        LDA px_lo
        SEC
        SBC cam_lo
        STA scr_x
        LDA invincible
        AND #4
        BEQ @visible
        LDA #240
        STA tmp0
        LDA scr_x
        STA tmp1
        LDA #TILE_HERO_TL
        STA tmp2
        LDA #0
        STA tmp3
        JSR set_sprite
        LDA #1
        JSR set_sprite
        LDA #2
        JSR set_sprite
        LDA #3
        JSR set_sprite
        RTS
@visible:
        LDA py
        STA tmp0
        LDA scr_x
        STA tmp1
        LDA face
        BNE @face_left
        LDA #TILE_HERO_TL
        STA tmp2
        LDA #0
        STA tmp3
        LDA #0
        JSR set_sprite
        LDA scr_x
        CLC
        ADC #8
        STA tmp1
        LDA #TILE_HERO_TR
        STA tmp2
        LDA #1
        JSR set_sprite
        JMP @legs
@face_left:
        LDA #TILE_HERO_TR
        STA tmp2
        LDA #$40
        STA tmp3
        LDA #0
        JSR set_sprite
        LDA scr_x
        CLC
        ADC #8
        STA tmp1
        LDA #TILE_HERO_TL
        STA tmp2
        LDA #1
        JSR set_sprite
@legs:
        LDA py
        CLC
        ADC #8
        STA tmp0
        LDA scr_x
        STA tmp1
        LDA vx
        BEQ @stand
        LDA on_ground
        BEQ @stand
        LDA anim_timer
        AND #8
        BEQ @stand
        LDA #TILE_RUN_BL
        STA p_tile
        LDA #TILE_RUN_BR
        STA p_tmp
        JMP @draw_legs
@stand:
        LDA #TILE_HERO_BL
        STA p_tile
        LDA #TILE_HERO_BR
        STA p_tmp
@draw_legs:
        LDA face
        BNE @legs_left
        LDA p_tile
        STA tmp2
        LDA #0
        STA tmp3
        LDA #2
        JSR set_sprite
        LDA scr_x
        CLC
        ADC #8
        STA tmp1
        LDA p_tmp
        STA tmp2
        LDA #3
        JSR set_sprite
        RTS
@legs_left:
        LDA p_tmp
        STA tmp2
        LDA #$40
        STA tmp3
        LDA #2
        JSR set_sprite
        LDA scr_x
        CLC
        ADC #8
        STA tmp1
        LDA p_tile
        STA tmp2
        LDA #3
        JSR set_sprite
        RTS

draw_enemies:
        LDA #0
        STA idx
@loop:
        LDA idx
        CMP #8
        BCS @done
        JSR draw_one_enemy
        INC idx
        JMP @loop
@done:
        RTS

; draw_one_enemy: sprites 4+idx*4 .. +3.
draw_one_enemy:
        LDA idx
        ASL A
        ASL A
        CLC
        ADC #4
        STA p_tmp2
        JMP @check_alive
@hide_early:
        JMP @hide
@check_alive:
        LDX idx
        LDA e_alive,X
        BEQ @hide_early
        LDA idx
        CMP enemy_count
        BCS @hide_early
        LDX idx
        LDA e_xlo,X
        SEC
        SBC cam_lo
        STA scr_x
        LDA e_xhi,X
        SBC cam_hi
        BNE @hide
        LDA scr_x
        CMP #241
        BCS @hide_early
        LDX idx
        LDA e_y,X
        STA tmp0
        LDA scr_x
        STA tmp1
        LDA #TILE_ENEMY_TL
        STA tmp2
        LDA #1
        STA tmp3
        LDX idx
        LDA e_dir,X
        BMI @dir_ok
        LDA #$41
        STA tmp3
@dir_ok:
        LDA p_tmp2
        JSR set_sprite
        LDA scr_x
        CLC
        ADC #8
        STA tmp1
        LDA #TILE_ENEMY_TR
        STA tmp2
        LDA p_tmp2
        CLC
        ADC #1
        JSR set_sprite
        LDX idx
        LDA e_y,X
        CLC
        ADC #8
        STA tmp0
        LDA scr_x
        STA tmp1
        LDA #TILE_ENEMY_BL
        STA tmp2
        LDA p_tmp2
        CLC
        ADC #2
        JSR set_sprite
        LDA scr_x
        CLC
        ADC #8
        STA tmp1
        LDA #TILE_ENEMY_BR
        STA tmp2
        LDA p_tmp2
        CLC
        ADC #3
        JSR set_sprite
        RTS
@hide:
        LDA #240
        STA tmp0
        LDA #0
        STA tmp1
        STA tmp2
        STA tmp3
        LDA p_tmp2
        JSR set_sprite
        LDA p_tmp2
        CLC
        ADC #1
        JSR set_sprite
        LDA p_tmp2
        CLC
        ADC #2
        JSR set_sprite
        LDA p_tmp2
        CLC
        ADC #3
        JSR set_sprite
        RTS

; ------------------------------------------------------------
; draw_hud_sprites: coin icon + coin count, score digits,
; heart + lives, level digit. Digit tiles are ASCII+64.
; Sprite slots 40-49.
; ------------------------------------------------------------
draw_hud_sprites:
        LDA #8
        STA tmp0
        LDA #8
        STA tmp1
        LDA #TILE_COIN
        STA tmp2
        LDA #2
        STA tmp3
        LDA #40
        JSR set_sprite
        LDA coins
        JSR split_digits
        LDA #8
        STA tmp0
        LDA #20
        STA tmp1
        LDA hud_t
        CLC
        ADC #112
        STA tmp2
        LDA #0
        STA tmp3
        LDA #41
        JSR set_sprite
        LDA #28
        STA tmp1
        LDA hud_o
        CLC
        ADC #112
        STA tmp2
        LDA #42
        JSR set_sprite
        LDA score
        JSR split_digits
        LDA #8
        STA tmp0
        LDA #56
        STA tmp1
        LDA hud_h
        CLC
        ADC #112
        STA tmp2
        LDA #43
        JSR set_sprite
        LDA #64
        STA tmp1
        LDA hud_t
        CLC
        ADC #112
        STA tmp2
        LDA #44
        JSR set_sprite
        LDA #72
        STA tmp1
        LDA hud_o
        CLC
        ADC #112
        STA tmp2
        LDA #45
        JSR set_sprite
        LDA #8
        STA tmp0
        LDA #200
        STA tmp1
        LDA #TILE_HEART
        STA tmp2
        LDA #3
        STA tmp3
        LDA #46
        JSR set_sprite
        LDA #212
        STA tmp1
        LDA lives
        CLC
        ADC #112
        STA tmp2
        LDA #0
        STA tmp3
        LDA #47
        JSR set_sprite
        LDA #232
        STA tmp1
        LDA #76
        CLC
        ADC #64
        STA tmp2
        LDA #48
        JSR set_sprite
        LDA #240
        STA tmp1
        LDA level_num
        CMP #10
        BCC @level_ok
        LDA #9
@level_ok:
        CLC
        ADC #112
        STA tmp2
        LDA #49
        JSR set_sprite
        RTS

; split_digits: A = 0-255 -> hud_h/hud_t/hud_o.
split_digits:
        STA num_lo
        LDX #0
@hundreds:
        LDA num_lo
        CMP #100
        BCC @h_done
        SEC
        SBC #100
        STA num_lo
        INX
        JMP @hundreds
@h_done:
        STX hud_h
        LDX #0
@tens:
        LDA num_lo
        CMP #10
        BCC @t_done
        SEC
        SBC #10
        STA num_lo
        INX
        JMP @tens
@t_done:
        STX hud_t
        LDA num_lo
        STA hud_o
        RTS

${textAsm('txt_quest', 'PLATFORM QUEST')}
${textAsm('txt_move_jump', 'ARROWS + A JUMP')}
${textAsm('txt_stomp', 'STOMP ENEMIES')}
${textAsm('txt_flag', 'REACH THE FLAG')}
${bytesAsm('level_data', buildPlatformLevel(), 32)}
${paletteAsm([
    0x0F, 0x10, 0x00, 0x30,
    0x0F, 0x07, 0x17, 0x27,
    0x0F, 0x09, 0x19, 0x2A,
    0x0F, 0x17, 0x27, 0x28,
    0x0F, 0x01, 0x21, 0x27,
    0x0F, 0x06, 0x16, 0x30,
    0x0F, 0x17, 0x27, 0x28,
    0x0F, 0x16, 0x27, 0x30
  ])}
${tileDataAsm(PLATFORM_TILES)}
`;

  /* ==========================================================
   * 4. 太空射擊 STAR DEFENDER
   * 縱向捲動星空、五種敵人（直進/蛇行/俯衝/坦克/Boss）、
   * 敵彈、爆炸動畫、P 強化道具（三向射擊）、波次推進。
   * ========================================================== */
  var SHOOTER_TILES = [
    ['TILE_STAR1', [
      '........',
      '...3....',
      '..333...',
      '.33333..',
      '..333...',
      '...3....',
      '........',
      '........'
    ]],
    ['TILE_STAR2', [
      '........',
      '........',
      '...2....',
      '..222...',
      '...2....',
      '........',
      '........',
      '........'
    ]],
    ['TILE_SHIP_L', [
      '.......3',
      '......33',
      '.....323',
      '....3223',
      '...32223',
      '..322223',
      '.3222223',
      '33222223'
    ]],
    ['TILE_SHIP_R', [
      '3.......',
      '33......',
      '323.....',
      '3223....',
      '32223...',
      '322223..',
      '3222223.',
      '32222233'
    ]],
    ['TILE_BULLET', [
      '...33...',
      '...33...',
      '...33...',
      '...33...',
      '...33...',
      '...33...',
      '..3333..',
      '........'
    ]],
    ['TILE_DRONE', [
      '3......3',
      '33....33',
      '.333333.',
      '..3223..',
      '.322223.',
      '33222233',
      '3.3333.3',
      '........'
    ]],
    ['TILE_WEAVER', [
      '..3333..',
      '.322223.',
      '33222233',
      '32233223',
      '.322223.',
      '..3333..',
      '.33..33.',
      '3......3'
    ]],
    ['TILE_TANK', [
      '33333333',
      '32222223',
      '32111123',
      '32133123',
      '32111123',
      '32222223',
      '33333333',
      '.33..33.'
    ]],
    ['TILE_EBULLET', [
      '........',
      '..3333..',
      '.322223.',
      '.322223.',
      '..3333..',
      '........',
      '........',
      '........'
    ]],
    ['TILE_EXP1', [
      '........',
      '...33...',
      '..3333..',
      '.333333.',
      '.333333.',
      '..3333..',
      '...33...',
      '........'
    ]],
    ['TILE_EXP2', [
      '3..33..3',
      '.3.33.3.',
      '..3333..',
      '33322333',
      '33322333',
      '..3333..',
      '.3.33.3.',
      '3..33..3'
    ]],
    ['TILE_EXP3', [
      '3......3',
      '.3....3.',
      '..3..3..',
      '...33...',
      '...33...',
      '..3..3..',
      '.3....3.',
      '3......3'
    ]],
    ['TILE_POWER', [
      '.333333.',
      '32222223',
      '32333323',
      '323..323',
      '32333323',
      '323.....',
      '323.....',
      '.333333.'
    ]],
    ['TILE_HEART', [
      '.33..33.',
      '33333333',
      '33333333',
      '.333333.',
      '..3333..',
      '...33...',
      '........',
      '........'
    ]],
    ['TILE_BOSS_TL', [
      '33333333',
      '32222222',
      '32111111',
      '32133333',
      '32132222',
      '32132222',
      '32222222',
      '33333333'
    ]],
    ['TILE_BOSS_TR', [
      '33333333',
      '22222223',
      '11111123',
      '33333123',
      '22222323',
      '22222323',
      '22222223',
      '33333333'
    ]],
    ['TILE_BOSS_BL', [
      '33333333',
      '32222222',
      '32222222',
      '32111111',
      '32111111',
      '32222222',
      '33333333',
      '33....33'
    ]],
    ['TILE_BOSS_BR', [
      '33333333',
      '22222223',
      '22222223',
      '11111123',
      '11111123',
      '22222223',
      '33333333',
      '33....33'
    ]]
  ];

  var SHOOTER_ASM = `
; ============================================================
; STAR DEFENDER - vertical shooter.
; Starfield background scrolls down (SCROLLY), HUD is sprites.
; Arrays: bullets $0200, enemies $0240, enemy bullets $02B0,
; explosions $02F0. Enemy types: 0 drone, 1 weaver,
; 2 diver, 3 tank (shoots), 4 boss (every 5th wave).
; ============================================================
${tileConstants(SHOOTER_TILES)}
state = $10
ship_x = $11
ship_y = $12
fire_cd = $13
power_lv = $14
lives = $15
score = $16
hi_score = $17
wave = $18
spawn_timer = $19
wave_left = $1A
spawn_idx = $1B
invincible = $1C
blink = $1D
state_timer = $1E
scroll_y = $1F
idx = $20
jdx = $21
p_tmp = $22
p_tmp2 = $23
pow_x = $24
pow_y = $25
pow_active = $26
kills = $27
boss_dir = $28
exp_idx = $29
hud_h = $2A
hud_t = $2B
hud_o = $2C
b_x = $0200
b_y = $0210
b_vx = $0220
b_active = $0230
e_x = $0240
e_y = $0250
e_type = $0260
e_hp = $0270
e_active = $0280
e_timer = $0290
e_basex = $02A0
eb_x = $02B0
eb_y = $02C0
eb_vx = $02D0
eb_active = $02E0
x_x = $02F0
x_y = $0300
x_timer = $0310
ST_TITLE = 0
ST_PLAY = 1
ST_OVER = 2
ST_PAUSE = 3
ST_CLEAR = 4

        .entry game_entry
        .nmi nmi_handler
        .irq irq_handler

game_entry:
        JSR init_common
        LDA #<tile_data
        STA ptr_lo
        LDA #>tile_data
        STA ptr_hi
        LDA #$00
        STA dst_lo
        LDA #$C0
        STA dst_hi
        LDA #${tileDataBytes(SHOOTER_TILES) & 255}
        STA cnt_lo
        LDA #${(tileDataBytes(SHOOTER_TILES) >> 8) & 255}
        STA cnt_hi
        JSR copy_block
        JSR copy_palette
        LDA #$E0
        STA PPUCTRL
        JSR show_title
main_loop:
        JSR wait_frame
        LDA state
        CMP #ST_TITLE
        BEQ @title
        CMP #ST_PLAY
        BEQ @play
        CMP #ST_OVER
        BEQ @over
        CMP #ST_CLEAR
        BEQ @clear
        JSR update_pause
        JMP main_loop
@title:
        JSR update_title
        JMP main_loop
@play:
        JSR update_play
        JMP main_loop
@over:
        JSR update_over
        JMP main_loop
@clear:
        JSR update_clear
        JMP main_loop

; ------------------------------------------------------------
; init_stars: scatter 170 stars over the 32x32 map so the
; SCROLLY wrap always shows a continuous starfield.
; ------------------------------------------------------------
init_stars:
        JSR clear_screen
        LDA #170
        STA idx
@loop:
        LDA #32
        JSR rand_mod
        STA p_tmp
        LDA #32
        JSR rand_mod
        STA p_tmp2
        LDA #4
        JSR rand_mod
        STA tmp0
        LDA #0
        STA tmp2
        LDX p_tmp
        LDY p_tmp2
        LDA frame_cnt
        AND #1
        BEQ @star1
        LDA #TILE_STAR2
        JMP @draw
@star1:
        LDA #TILE_STAR1
@draw:
        JSR set_cell
        DEC idx
        BNE @loop
        RTS

show_title:
        LDA #ST_TITLE
        STA state
        LDA #0
        STA blink
        STA scroll_y
        STA SCROLLX
        STA SCROLLY
        STA PPUMASK
        JSR init_stars
        LDA #0
        STA tmp0
        LDA #<txt_defender
        STA ptr_lo
        LDA #>txt_defender
        STA ptr_hi
        LDX #7
        LDY #5
        JSR print_text
        LDA #<txt_move_fire
        STA ptr_lo
        LDA #>txt_move_fire
        STA ptr_hi
        LDX #8
        LDY #10
        JSR print_text
        LDA #<txt_collect_p
        STA ptr_lo
        LDA #>txt_collect_p
        STA ptr_hi
        LDX #7
        LDY #12
        JSR print_text
        LDA #<txt_boss_hint
        STA ptr_lo
        LDA #>txt_boss_hint
        STA ptr_hi
        LDX #6
        LDY #14
        JSR print_text
        LDA #<txt_hi
        STA ptr_lo
        LDA #>txt_hi
        STA ptr_hi
        LDX #12
        LDY #18
        JSR print_text
        LDA hi_score
        LDX #15
        LDY #18
        JSR print_dec8
        RTS

update_title:
        INC blink
        LDA blink
        AND #31
        BNE @check
        LDA blink
        AND #32
        BEQ @show_press
        LDA #0
        STA tmp0
        STA tmp2
        LDX #10
@erase:
        LDY #22
        LDA #0
        JSR set_cell
        INX
        CPX #22
        BNE @erase
        JMP @check
@show_press:
        LDA #0
        STA tmp0
        LDA #<txt_press_start
        STA ptr_lo
        LDA #>txt_press_start
        STA ptr_hi
        LDX #10
        LDY #22
        JSR print_text
@check:
        LDA joy_pressed
        BEQ @done
        JSR start_game
@done:
        RTS

; start_game: reset everything, wave 1.
start_game:
        LDA #0
        STA score
        STA kills
        STA pow_active
        LDA #3
        STA lives
        LDA #1
        STA power_lv
        STA wave
        JSR clear_entities
        JSR init_stars
        LDA #120
        STA ship_x
        LDA #200
        STA ship_y
        LDA #0
        STA invincible
        STA fire_cd
        STA scroll_y
        JSR start_wave
        LDA #40
        LDX #10
        JSR beep
        RTS

; clear_entities: deactivate bullets/enemies/etc.
clear_entities:
        LDX #0
        LDA #0
@loop:
        STA b_active,X
        STA e_active,X
        STA eb_active,X
        STA x_timer,X
        INX
        CPX #16
        BCC @loop
        RTS

; ------------------------------------------------------------
; start_wave: set the spawn queue. Every 5th wave is a boss
; with a few escorts; other waves grow with the wave number.
; ------------------------------------------------------------
start_wave:
        LDA #ST_PLAY
        STA state
        LDA #0
        STA spawn_idx
        LDA #30
        STA spawn_timer
        LDA wave
        STA p_tmp
@mod5:
        LDA p_tmp
        CMP #5
        BCC @check_boss
        SEC
        SBC #5
        STA p_tmp
        JMP @mod5
@check_boss:
        LDA p_tmp
        BNE @normal_wave
        LDA #120
        STA p_tmp
        LDA #4
        STA p_tmp2
        JSR spawn_enemy
        LDA #4
        STA wave_left
        RTS
@normal_wave:
        LDA wave
        ASL A
        CLC
        ADC #6
        CMP #21
        BCC @set_left
        LDA #20
@set_left:
        STA wave_left
        RTS

; ------------------------------------------------------------
; spawn_enemy: p_tmp = x, p_tmp2 = type. Finds a free slot.
; ------------------------------------------------------------
spawn_enemy:
        LDX #0
@find:
        LDA e_active,X
        BEQ @found
        INX
        CPX #10
        BCC @find
        RTS
@found:
        LDA #1
        STA e_active,X
        LDA p_tmp
        STA e_x,X
        STA e_basex,X
        LDA #4
        STA e_y,X
        LDA p_tmp2
        STA e_type,X
        TAY
        LDA type_hp,Y
        STA e_hp,X
        LDA #0
        STA e_timer,X
        LDA #1
        STA boss_dir
        RTS

; ------------------------------------------------------------
; update_spawning: trickle the wave queue in patterns:
; wave%4 = 0 rows, 1 weavers, 2 divers, 3 mixed with tanks.
; ------------------------------------------------------------
update_spawning:
        LDA wave_left
        BEQ @done_early
        LDA spawn_timer
        BEQ @spawn
        DEC spawn_timer
        RTS
@done_early:
        RTS
@spawn:
        LDA wave
        AND #3
        CMP #0
        BEQ @pattern_row
        CMP #1
        BEQ @pattern_weaver
        CMP #2
        BEQ @pattern_diver
        JMP @pattern_mixed
@pattern_row:
        LDA spawn_idx
        STA p_tmp
@row_mod:
        LDA p_tmp
        CMP #5
        BCC @row_x
        SEC
        SBC #5
        STA p_tmp
        JMP @row_mod
@row_x:
        LDA p_tmp
        ASL A
        ASL A
        ASL A
        ASL A
        ASL A
        CLC
        ADC #24
        STA p_tmp
        LDA #0
        STA p_tmp2
        LDA #36
        STA spawn_timer
        JMP @do_spawn
@pattern_weaver:
        LDA #180
        JSR rand_mod
        CLC
        ADC #32
        STA p_tmp
        LDA #1
        STA p_tmp2
        LDA #42
        STA spawn_timer
        JMP @do_spawn
@pattern_diver:
        LDA #200
        JSR rand_mod
        CLC
        ADC #24
        STA p_tmp
        LDA #2
        STA p_tmp2
        LDA #48
        STA spawn_timer
        JMP @do_spawn
@pattern_mixed:
        LDA #200
        JSR rand_mod
        CLC
        ADC #24
        STA p_tmp
        LDA spawn_idx
        STA p_tmp2
@mix_mod:
        LDA p_tmp2
        CMP #6
        BCC @mix_type
        SEC
        SBC #6
        STA p_tmp2
        JMP @mix_mod
@mix_type:
        LDA p_tmp2
        CMP #5
        BEQ @mix_tank
        AND #1
        STA p_tmp2
        JMP @mix_timer
@mix_tank:
        LDA #3
        STA p_tmp2
@mix_timer:
        LDA #44
        STA spawn_timer
@do_spawn:
        JSR spawn_enemy
        INC spawn_idx
        DEC wave_left
@done:
        RTS

; ------------------------------------------------------------
; update_play: scroll, ship, fire, entities, collisions,
; wave-clear check, sprites.
; ------------------------------------------------------------
update_play:
        LDA joy_pressed
        AND #JOY_START
        BEQ @no_pause
        LDA #ST_PAUSE
        STA state
        LDA #1
        STA PPUMASK
        LDA #90
        LDX #6
        JSR beep
        RTS
@no_pause:
        INC scroll_y
        LDA scroll_y
        STA SCROLLY
        JSR move_ship
        JSR update_fire
        JSR update_spawning
        JSR update_bullets
        JSR update_enemies
        LDA state
        CMP #ST_PLAY
        BNE @done
        JSR update_ebullets
        LDA state
        CMP #ST_PLAY
        BNE @done
        JSR update_explosions
        JSR update_powerup
        JSR check_bullet_hits
        JSR check_ship_hits
        LDA state
        CMP #ST_PLAY
        BNE @done
        LDA invincible
        BEQ @wave_check
        DEC invincible
@wave_check:
        JSR check_wave_clear
        LDA state
        CMP #ST_PLAY
        BNE @done
        JSR draw_sprites
@done:
        RTS

update_pause:
        LDA joy_pressed
        AND #JOY_START_A
        BEQ @done
        LDA #ST_PLAY
        STA state
        LDA #0
        STA PPUMASK
@done:
        RTS

; move_ship: 3 px/frame in four directions, clamped.
move_ship:
        LDA joy
        AND #JOY_LEFT
        BEQ @right
        LDA ship_x
        SEC
        SBC #3
        CMP #8
        BCS @left_ok
        LDA #8
@left_ok:
        STA ship_x
@right:
        LDA joy
        AND #JOY_RIGHT
        BEQ @up
        LDA ship_x
        CLC
        ADC #3
        CMP #233
        BCC @right_ok
        LDA #232
@right_ok:
        STA ship_x
@up:
        LDA joy
        AND #JOY_UP
        BEQ @down
        LDA ship_y
        SEC
        SBC #3
        CMP #80
        BCS @up_ok
        LDA #80
@up_ok:
        STA ship_y
@down:
        LDA joy
        AND #JOY_DOWN
        BEQ @done
        LDA ship_y
        CLC
        ADC #3
        CMP #217
        BCC @down_ok
        LDA #216
@down_ok:
        STA ship_y
@done:
        RTS

; ------------------------------------------------------------
; update_fire: hold A to shoot. Power 1 single, 2 twin,
; 3 twin plus diagonal spread.
; ------------------------------------------------------------
update_fire:
        LDA fire_cd
        BEQ @check
        DEC fire_cd
        RTS
@check:
        LDA joy
        AND #JOY_A
        BEQ @done
        LDA #9
        STA fire_cd
        LDA power_lv
        CMP #2
        BCS @twin
        LDA ship_x
        CLC
        ADC #6
        STA p_tmp
        LDA #0
        STA p_tmp2
        JSR spawn_bullet
        JMP @sound
@twin:
        LDA ship_x
        CLC
        ADC #1
        STA p_tmp
        LDA #0
        STA p_tmp2
        JSR spawn_bullet
        LDA ship_x
        CLC
        ADC #11
        STA p_tmp
        LDA #0
        STA p_tmp2
        JSR spawn_bullet
        LDA power_lv
        CMP #3
        BCC @sound
        LDA ship_x
        CLC
        ADC #6
        STA p_tmp
        LDA #255
        STA p_tmp2
        JSR spawn_bullet
        LDA ship_x
        CLC
        ADC #6
        STA p_tmp
        LDA #1
        STA p_tmp2
        JSR spawn_bullet
@sound:
        LDA #28
        LDX #2
        JSR beep
@done:
        RTS

; spawn_bullet: p_tmp = x, p_tmp2 = vx.
spawn_bullet:
        LDX #0
@find:
        LDA b_active,X
        BEQ @found
        INX
        CPX #8
        BCC @find
        RTS
@found:
        LDA #1
        STA b_active,X
        LDA p_tmp
        STA b_x,X
        LDA ship_y
        SEC
        SBC #8
        STA b_y,X
        LDA p_tmp2
        STA b_vx,X
        RTS

update_bullets:
        LDX #0
@loop:
        LDA b_active,X
        BEQ @next
        LDA b_y,X
        SEC
        SBC #6
        STA b_y,X
        CMP #8
        BCS @move_x
        LDA #0
        STA b_active,X
        JMP @next
@move_x:
        LDA b_x,X
        CLC
        ADC b_vx,X
        STA b_x,X
        CMP #4
        BCS @check_right
        LDA #0
        STA b_active,X
        JMP @next
@check_right:
        CMP #249
        BCC @next
        LDA #0
        STA b_active,X
@next:
        INX
        CPX #8
        BCC @loop
        RTS

; ------------------------------------------------------------
; update_enemies: per-type movement and shooting.
; ------------------------------------------------------------
update_enemies:
        LDA #0
        STA idx
@loop:
        LDA idx
        CMP #10
        BCC @body
        JMP @done
@next_early:
        JMP @next
@body:
        LDX idx
        LDA e_active,X
        BEQ @next_early
        INC e_timer,X
        LDA e_type,X
        CMP #0
        BEQ @drone
        CMP #1
        BEQ @weaver
        CMP #2
        BEQ @diver
        CMP #3
        BEQ @tank
        JSR update_boss
        JMP @bounds
@drone:
        LDX idx
        INC e_y,X
        JMP @bounds
@weaver:
        LDX idx
        INC e_y,X
        LDA e_timer,X
        LSR A
        LSR A
        AND #15
        TAY
        LDA sine_table,Y
        LDX idx
        CLC
        ADC e_basex,X
        STA e_x,X
        JMP @bounds
@diver:
        LDX idx
        INC e_y,X
        INC e_y,X
        LDA e_timer,X
        AND #1
        BNE @bounds
        LDA e_x,X
        CMP ship_x
        BEQ @bounds
        BCS @diver_left
        INC e_x,X
        JMP @bounds
@diver_left:
        DEC e_x,X
        JMP @bounds
@tank:
        LDX idx
        LDA e_timer,X
        AND #1
        BNE @tank_shoot
        INC e_y,X
@tank_shoot:
        LDA e_timer,X
        CMP #90
        BCC @bounds
        LDA #0
        STA e_timer,X
        JSR enemy_shoot
@bounds:
        LDX idx
        LDA e_y,X
        CMP #232
        BCC @next
        LDA e_type,X
        CMP #4
        BEQ @next
        LDA #0
        STA e_active,X
@next:
        INC idx
        JMP @loop
@done:
        RTS

; update_boss: descend to y=36, patrol sideways, spread shot.
update_boss:
        LDX idx
        LDA e_y,X
        CMP #36
        BCS @patrol
        INC e_y,X
        RTS
@patrol:
        LDA boss_dir
        BMI @boss_left
        INC e_x,X
        LDA e_x,X
        CMP #216
        BCC @boss_shoot
        LDA #255
        STA boss_dir
        JMP @boss_shoot
@boss_left:
        DEC e_x,X
        LDA e_x,X
        CMP #16
        BCS @boss_shoot
        LDA #1
        STA boss_dir
@boss_shoot:
        LDX idx
        LDA e_timer,X
        CMP #65
        BCC @done
        LDA #0
        STA e_timer,X
        JSR enemy_shoot
        LDA #255
        STA p_tmp2
        JSR spawn_ebullet_at_enemy
        LDA #1
        STA p_tmp2
        JSR spawn_ebullet_at_enemy
@done:
        RTS

; enemy_shoot: aimed shot from enemy idx (vx by ship side).
enemy_shoot:
        LDX idx
        LDA e_x,X
        CMP ship_x
        BEQ @straight
        BCS @aim_left
        LDA #1
        STA p_tmp2
        JMP spawn_ebullet_at_enemy
@aim_left:
        LDA #255
        STA p_tmp2
        JMP spawn_ebullet_at_enemy
@straight:
        LDA #0
        STA p_tmp2
        JMP spawn_ebullet_at_enemy

; spawn_ebullet_at_enemy: p_tmp2 = vx, from enemy idx.
spawn_ebullet_at_enemy:
        LDX #0
@find:
        LDA eb_active,X
        BEQ @found
        INX
        CPX #6
        BCC @find
        RTS
@found:
        LDA #1
        STA eb_active,X
        STX jdx
        LDX idx
        LDA e_x,X
        CLC
        ADC #6
        LDX jdx
        STA eb_x,X
        LDX idx
        LDA e_y,X
        CLC
        ADC #14
        LDX jdx
        STA eb_y,X
        LDA p_tmp2
        STA eb_vx,X
        RTS

update_ebullets:
        LDX #0
@loop:
        LDA eb_active,X
        BEQ @next
        LDA eb_y,X
        CLC
        ADC #3
        STA eb_y,X
        CMP #236
        BCS @kill
        LDA eb_x,X
        CLC
        ADC eb_vx,X
        STA eb_x,X
        CMP #4
        BCC @kill
        CMP #250
        BCC @next
@kill:
        LDA #0
        STA eb_active,X
@next:
        INX
        CPX #6
        BCC @loop
        RTS

; spawn_explosion: p_tmp = x, p_tmp2 = y.
spawn_explosion:
        LDX #0
@find:
        LDA x_timer,X
        BEQ @found
        INX
        CPX #4
        BCC @find
        RTS
@found:
        LDA p_tmp
        STA x_x,X
        LDA p_tmp2
        STA x_y,X
        LDA #24
        STA x_timer,X
        RTS

update_explosions:
        LDX #0
@loop:
        LDA x_timer,X
        BEQ @next
        DEC x_timer,X
@next:
        INX
        CPX #4
        BCC @loop
        RTS

; update_powerup: falls slowly; pickup raises power level.
update_powerup:
        LDA pow_active
        BEQ @done
        INC pow_y
        LDA pow_y
        CMP #232
        BCS @expire
        LDA pow_x
        CLC
        ADC #12
        CMP ship_x
        BCC @done
        LDA ship_x
        CLC
        ADC #16
        CMP pow_x
        BCC @done
        LDA pow_y
        CLC
        ADC #12
        CMP ship_y
        BCC @done
        LDA ship_y
        CLC
        ADC #16
        CMP pow_y
        BCC @done
        LDA #0
        STA pow_active
        LDA power_lv
        CMP #3
        BCS @bonus
        INC power_lv
@bonus:
        LDA #10
        JSR add_score
        LDA #25
        LDX #14
        JSR beep
        RTS
@expire:
        LDA #0
        STA pow_active
@done:
        RTS

; add_score: A = points, cap 255.
add_score:
        CLC
        ADC score
        BCC @ok
        LDA #255
@ok:
        STA score
        RTS

; ------------------------------------------------------------
; check_bullet_hits: every bullet against every enemy.
; ------------------------------------------------------------
check_bullet_hits:
        LDA #0
        STA idx
@bullet_loop:
        LDA idx
        CMP #8
        BCS @done
        LDX idx
        LDA b_active,X
        BEQ @next_bullet
        LDA #0
        STA jdx
@enemy_loop:
        LDA jdx
        CMP #10
        BCS @next_bullet
        LDX jdx
        LDA e_active,X
        BEQ @next_enemy
        JSR bullet_hits_enemy
        LDX idx
        LDA b_active,X
        BEQ @next_bullet
@next_enemy:
        INC jdx
        JMP @enemy_loop
@next_bullet:
        INC idx
        JMP @bullet_loop
@done:
        RTS

; bullet_hits_enemy: idx = bullet, jdx = enemy.
bullet_hits_enemy:
        LDX idx
        LDA b_x,X
        CLC
        ADC #6
        STA p_tmp
        LDX jdx
        LDA e_x,X
        CMP p_tmp
        BCS @miss
        LDA e_x,X
        CLC
        ADC #16
        STA p_tmp
        LDX idx
        LDA b_x,X
        CMP p_tmp
        BCS @miss
        LDA b_y,X
        STA p_tmp
        LDX jdx
        LDA e_y,X
        CLC
        ADC #16
        CMP p_tmp
        BCC @miss
        BEQ @miss
        LDA e_y,X
        STA p_tmp
        LDX idx
        LDA b_y,X
        CLC
        ADC #8
        CMP p_tmp
        BCC @miss
        BEQ @miss
        ; hit!
        LDX idx
        LDA #0
        STA b_active,X
        LDX jdx
        DEC e_hp,X
        BNE @wounded
        JSR kill_enemy
        RTS
@wounded:
        LDA #90
        LDX #3
        JSR beep
@miss:
        RTS

; kill_enemy: jdx = enemy. Explosion, score, power drop.
kill_enemy:
        LDX jdx
        LDA #0
        STA e_active,X
        LDA e_x,X
        STA p_tmp
        LDA e_y,X
        STA p_tmp2
        JSR spawn_explosion
        LDX jdx
        LDY e_type,X
        LDA type_score,Y
        JSR add_score
        LDA #16
        LDX #12
        JSR noise_hit
        INC kills
        LDA kills
        CMP #8
        BCC @done
        LDA #0
        STA kills
        LDA power_lv
        CMP #3
        BCS @done
        LDA pow_active
        BNE @done
        LDX jdx
        LDA e_x,X
        STA pow_x
        LDA e_y,X
        STA pow_y
        LDA #1
        STA pow_active
@done:
        RTS

; ------------------------------------------------------------
; check_ship_hits: enemy bodies and enemy bullets.
; ------------------------------------------------------------
check_ship_hits:
        LDA invincible
        BNE @done_early
        JMP @scan
@done_early:
        RTS
@scan:
        LDA #0
        STA idx
@enemy_loop:
        LDA idx
        CMP #10
        BCS @ebullets
        LDX idx
        LDA e_active,X
        BEQ @next_enemy
        LDA e_x,X
        CLC
        ADC #14
        CMP ship_x
        BCC @next_enemy
        LDA ship_x
        CLC
        ADC #14
        CMP e_x,X
        BCC @next_enemy
        LDA e_y,X
        CLC
        ADC #14
        CMP ship_y
        BCC @next_enemy
        LDA ship_y
        CLC
        ADC #14
        CMP e_y,X
        BCC @next_enemy
        LDX idx
        LDA #0
        STA e_active,X
        LDA e_x,X
        STA p_tmp
        LDA e_y,X
        STA p_tmp2
        JSR spawn_explosion
        JSR hurt_ship
        RTS
@next_enemy:
        INC idx
        JMP @enemy_loop
@ebullets:
        LDX #0
@eb_loop:
        LDA eb_active,X
        BEQ @next_eb
        LDA eb_x,X
        CLC
        ADC #6
        CMP ship_x
        BCC @next_eb
        LDA ship_x
        CLC
        ADC #14
        CMP eb_x,X
        BCC @next_eb
        LDA eb_y,X
        CLC
        ADC #6
        CMP ship_y
        BCC @next_eb
        LDA ship_y
        CLC
        ADC #14
        CMP eb_y,X
        BCC @next_eb
        LDA #0
        STA eb_active,X
        JSR hurt_ship
        RTS
@next_eb:
        INX
        CPX #6
        BCC @eb_loop
@done:
        RTS

; hurt_ship: lose a life, reset position/power, invincible.
hurt_ship:
        DEC lives
        LDA ship_x
        STA p_tmp
        LDA ship_y
        STA p_tmp2
        JSR spawn_explosion
        LDA #12
        LDX #28
        JSR noise_hit
        LDA lives
        BEQ @over
        LDA #1
        STA power_lv
        LDA #150
        STA invincible
        LDA #120
        STA ship_x
        LDA #200
        STA ship_y
        LDX #0
        LDA #0
@clear_eb:
        STA eb_active,X
        INX
        CPX #6
        BCC @clear_eb
        RTS
@over:
        JMP game_over

; check_wave_clear: queue empty and no live enemies.
check_wave_clear:
        LDA wave_left
        BNE @done_early
        LDX #0
@loop:
        LDA e_active,X
        BNE @done_early
        INX
        CPX #10
        BCC @loop
        JMP @clear_now
@done_early:
        RTS
@clear_now:
        LDA #ST_CLEAR
        STA state
        LDA #150
        STA state_timer
        LDA #15
        JSR add_score
        LDA score
        CMP hi_score
        BCC @show
        STA hi_score
@show:
        LDA #0
        STA SCROLLY
        JSR clear_screen
        JSR init_stars
        LDA #0
        STA tmp0
        LDA #<txt_wave_clear
        STA ptr_lo
        LDA #>txt_wave_clear
        STA ptr_hi
        LDX #10
        LDY #11
        JSR print_text
        LDA #<txt_wave
        STA ptr_lo
        LDA #>txt_wave
        STA ptr_hi
        LDX #10
        LDY #14
        JSR print_text
        LDA wave
        LDX #15
        LDY #14
        JSR print_dec8
        LDA #<txt_score
        STA ptr_lo
        LDA #>txt_score
        STA ptr_hi
        LDX #10
        LDY #16
        JSR print_text
        LDA score
        LDX #16
        LDY #16
        JSR print_dec8
        LDA #30
        LDX #18
        JSR beep
@done:
        RTS

update_clear:
        LDA state_timer
        BEQ @next
        DEC state_timer
        LDA joy_pressed
        BEQ @done
@next:
        INC wave
        JSR clear_entities
        JSR init_stars
        LDA #0
        STA scroll_y
        JSR start_wave
@done:
        RTS

game_over:
        LDA #ST_OVER
        STA state
        LDA #60
        STA state_timer
        LDA score
        CMP hi_score
        BCC @show
        STA hi_score
@show:
        LDA #0
        STA SCROLLY
        STA PPUMASK
        JSR init_stars
        LDA #1
        STA tmp0
        LDA #<txt_game_over
        STA ptr_lo
        LDA #>txt_game_over
        STA ptr_hi
        LDX #11
        LDY #11
        JSR print_text
        LDA #0
        STA tmp0
        LDA #<txt_score
        STA ptr_lo
        LDA #>txt_score
        STA ptr_hi
        LDX #10
        LDY #14
        JSR print_text
        LDA score
        LDX #16
        LDY #14
        JSR print_dec8
        LDA #<txt_press_start
        STA ptr_lo
        LDA #>txt_press_start
        STA ptr_hi
        LDX #10
        LDY #18
        JSR print_text
        RTS

update_over:
        LDA state_timer
        BEQ @check
        DEC state_timer
        RTS
@check:
        LDA joy_pressed
        BEQ @done
        JSR start_game
@done:
        RTS

; ------------------------------------------------------------
; draw_sprites: ship, bullets, enemies, enemy bullets,
; explosions, powerup, HUD. Slots: ship 0-1, bullets 2-9,
; enemies 10-19 (+boss extra 20-22), explosions 23-26,
; power 27, enemy bullets 28-33, HUD 40+.
; ------------------------------------------------------------
draw_sprites:
        JSR draw_ship
        JSR draw_bullets
        JSR draw_enemies
        JSR draw_ebullets
        JSR draw_explosions
        JSR draw_powerup
        JSR draw_hud_sprites
        RTS

draw_ship:
        LDA invincible
        AND #4
        BEQ @visible
        LDA #240
        STA tmp0
        LDA ship_x
        STA tmp1
        LDA #TILE_SHIP_L
        STA tmp2
        LDA #0
        STA tmp3
        JSR set_sprite
        LDA #1
        JSR set_sprite
        RTS
@visible:
        LDA ship_y
        STA tmp0
        LDA ship_x
        STA tmp1
        LDA #TILE_SHIP_L
        STA tmp2
        LDA #0
        STA tmp3
        JSR set_sprite
        LDA ship_x
        CLC
        ADC #8
        STA tmp1
        LDA #TILE_SHIP_R
        STA tmp2
        LDA #1
        JSR set_sprite
        RTS

draw_bullets:
        LDA #0
        STA idx
@loop:
        LDA idx
        CMP #8
        BCS @done
        LDX idx
        LDA b_active,X
        BEQ @hide
        LDA b_y,X
        STA tmp0
        LDA b_x,X
        STA tmp1
        LDA #TILE_BULLET
        STA tmp2
        LDA #1
        STA tmp3
        JMP @draw
@hide:
        LDA #240
        STA tmp0
        LDA #0
        STA tmp1
        STA tmp2
        STA tmp3
@draw:
        LDA idx
        CLC
        ADC #2
        JSR set_sprite
        INC idx
        JMP @loop
@done:
        RTS

draw_enemies:
        LDA #0
        STA idx
@loop:
        LDA idx
        CMP #10
        BCS @boss_extra
        LDX idx
        LDA e_active,X
        BEQ @hide
        LDA e_y,X
        STA tmp0
        LDA e_x,X
        STA tmp1
        LDY e_type,X
        LDA type_tile,Y
        STA tmp2
        LDA type_pal,Y
        STA tmp3
        JMP @draw
@hide:
        LDA #240
        STA tmp0
        LDA #0
        STA tmp1
        STA tmp2
        STA tmp3
@draw:
        LDA idx
        CLC
        ADC #10
        JSR set_sprite
        INC idx
        JMP @loop
@boss_extra:
        ; find a live boss for the extra three quadrants
        LDX #0
@find_boss:
        LDA e_active,X
        BEQ @boss_next
        LDA e_type,X
        CMP #4
        BEQ @draw_boss
@boss_next:
        INX
        CPX #10
        BCC @find_boss
        LDA #240
        STA tmp0
        LDA #0
        STA tmp1
        STA tmp2
        STA tmp3
        LDA #20
        JSR set_sprite
        LDA #21
        JSR set_sprite
        LDA #22
        JSR set_sprite
        RTS
@draw_boss:
        STX idx
        LDA e_y,X
        STA tmp0
        LDA e_x,X
        CLC
        ADC #8
        STA tmp1
        LDA #TILE_BOSS_TR
        STA tmp2
        LDA #3
        STA tmp3
        LDA #20
        JSR set_sprite
        LDX idx
        LDA e_y,X
        CLC
        ADC #8
        STA tmp0
        LDA e_x,X
        STA tmp1
        LDA #TILE_BOSS_BL
        STA tmp2
        LDA #21
        JSR set_sprite
        LDX idx
        LDA e_x,X
        CLC
        ADC #8
        STA tmp1
        LDA #TILE_BOSS_BR
        STA tmp2
        LDA #22
        JSR set_sprite
        RTS

draw_ebullets:
        LDA #0
        STA idx
@loop:
        LDA idx
        CMP #6
        BCS @done
        LDX idx
        LDA eb_active,X
        BEQ @hide
        LDA eb_y,X
        STA tmp0
        LDA eb_x,X
        STA tmp1
        LDA #TILE_EBULLET
        STA tmp2
        LDA #3
        STA tmp3
        JMP @draw
@hide:
        LDA #240
        STA tmp0
        LDA #0
        STA tmp1
        STA tmp2
        STA tmp3
@draw:
        LDA idx
        CLC
        ADC #28
        JSR set_sprite
        INC idx
        JMP @loop
@done:
        RTS

draw_explosions:
        LDA #0
        STA idx
@loop:
        LDA idx
        CMP #4
        BCS @done
        LDX idx
        LDA x_timer,X
        BEQ @hide
        LDA x_y,X
        STA tmp0
        LDA x_x,X
        STA tmp1
        LDA x_timer,X
        CMP #17
        BCS @exp1
        CMP #9
        BCS @exp2
        LDA #TILE_EXP3
        JMP @set_tile
@exp1:
        LDA #TILE_EXP1
        JMP @set_tile
@exp2:
        LDA #TILE_EXP2
@set_tile:
        STA tmp2
        LDA #1
        STA tmp3
        JMP @draw
@hide:
        LDA #240
        STA tmp0
        LDA #0
        STA tmp1
        STA tmp2
        STA tmp3
@draw:
        LDA idx
        CLC
        ADC #23
        JSR set_sprite
        INC idx
        JMP @loop
@done:
        RTS

draw_powerup:
        LDA pow_active
        BEQ @hide
        LDA frame_cnt
        AND #8
        BEQ @show
        LDA #240
        STA tmp0
        JMP @draw
@show:
        LDA pow_y
        STA tmp0
@draw:
        LDA pow_x
        STA tmp1
        LDA #TILE_POWER
        STA tmp2
        LDA #2
        STA tmp3
        LDA #27
        JSR set_sprite
        RTS
@hide:
        LDA #240
        STA tmp0
        LDA #0
        STA tmp1
        STA tmp2
        STA tmp3
        LDA #27
        JSR set_sprite
        RTS

; draw_hud_sprites: score, wave, power, lives hearts.
draw_hud_sprites:
        LDA score
        JSR split_digits
        LDA #6
        STA tmp0
        LDA #8
        STA tmp1
        LDA hud_h
        CLC
        ADC #112
        STA tmp2
        LDA #0
        STA tmp3
        LDA #40
        JSR set_sprite
        LDA #16
        STA tmp1
        LDA hud_t
        CLC
        ADC #112
        STA tmp2
        LDA #41
        JSR set_sprite
        LDA #24
        STA tmp1
        LDA hud_o
        CLC
        ADC #112
        STA tmp2
        LDA #42
        JSR set_sprite
        LDA #6
        STA tmp0
        LDA #64
        STA tmp1
        LDA #87
        CLC
        ADC #64
        STA tmp2
        LDA #43
        JSR set_sprite
        LDA #72
        STA tmp1
        LDA wave
        CMP #10
        BCC @wave_ok
        LDA #9
@wave_ok:
        CLC
        ADC #112
        STA tmp2
        LDA #44
        JSR set_sprite
        LDA #96
        STA tmp1
        LDA #80
        CLC
        ADC #64
        STA tmp2
        LDA #45
        JSR set_sprite
        LDA #104
        STA tmp1
        LDA power_lv
        CLC
        ADC #112
        STA tmp2
        LDA #46
        JSR set_sprite
        LDA #0
        STA idx
@hearts:
        LDA idx
        CMP #5
        BCS @done
        LDA #6
        STA tmp0
        LDA idx
        ASL A
        ASL A
        ASL A
        CLC
        ADC #200
        STA tmp1
        LDA idx
        CMP lives
        BCS @heart_hide
        LDA #TILE_HEART
        STA tmp2
        LDA #3
        STA tmp3
        JMP @heart_draw
@heart_hide:
        LDA #240
        STA tmp0
        LDA #0
        STA tmp2
        STA tmp3
@heart_draw:
        LDA idx
        CLC
        ADC #50
        JSR set_sprite
        INC idx
        JMP @hearts
@done:
        RTS

split_digits:
        STA num_lo
        LDX #0
@hundreds:
        LDA num_lo
        CMP #100
        BCC @h_done
        SEC
        SBC #100
        STA num_lo
        INX
        JMP @hundreds
@h_done:
        STX hud_h
        LDX #0
@tens:
        LDA num_lo
        CMP #10
        BCC @t_done
        SEC
        SBC #10
        STA num_lo
        INX
        JMP @tens
@t_done:
        STX hud_t
        LDA num_lo
        STA hud_o
        RTS

type_hp:
        .byte 1,1,1,5,30
type_score:
        .byte 5,8,10,20,100
type_tile:
        .byte TILE_DRONE,TILE_WEAVER,TILE_DRONE,TILE_TANK,TILE_BOSS_TL
type_pal:
        .byte 1,2,3,1,3
sine_table:
        .byte 0,6,11,15,16,15,11,6
        .byte 0,250,245,241,240,241,245,250

${textAsm('txt_defender', 'STAR DEFENDER')}
${textAsm('txt_move_fire', 'ARROWS + A FIRE')}
${textAsm('txt_collect_p', 'COLLECT P POWER')}
${textAsm('txt_boss_hint', 'BOSS EVERY 5 WAVES')}
${textAsm('txt_wave_clear', 'WAVE CLEAR')}
${paletteAsm([
    0x0F, 0x10, 0x00, 0x30,
    0x0F, 0x01, 0x11, 0x21,
    0x0F, 0x03, 0x13, 0x23,
    0x0F, 0x17, 0x27, 0x28,
    0x0F, 0x11, 0x21, 0x2C,
    0x0F, 0x06, 0x16, 0x27,
    0x0F, 0x09, 0x19, 0x2A,
    0x0F, 0x16, 0x27, 0x30
  ])}
${tileDataAsm(SHOOTER_TILES)}
`;

  /* ==========================================================
   * 5. 推箱子 SOKOBAN
   * 六關（皆經 BFS 求解驗證可解，最少推數 2/4/4/4/10/10）。
   * 每格 2x2 圖磚，玩家為 16x16 精靈並有滑動動畫；
   * B 復原一步，Select 重開本關，死角偵測警告。
   * ========================================================== */
  var SOKOBAN_LEVELS = [
    [
      '######',
      '#    #',
      '# $$ #',
      '# .. #',
      '#  @ #',
      '######'
    ],
    [
      '#######',
      '#     #',
      '# $ $ #',
      '#  #  #',
      '# . . #',
      '#  @  #',
      '#######'
    ],
    [
      '########',
      '#      #',
      '# $  $ #',
      '# .##. #',
      '# $  $ #',
      '# .@ . #',
      '########'
    ],
    [
      '#########',
      '#  #    #',
      '# $  $$ #',
      '#  # .. #',
      '# .  #  #',
      '#   @   #',
      '#########'
    ],
    [
      '#########',
      '#       #',
      '# $ # $ #',
      '#   .   #',
      '# #   # #',
      '# . $ . #',
      '#   @   #',
      '#########'
    ],
    [
      '##########',
      '#    #   #',
      '# $$   $ #',
      '#  ## #  #',
      '# .  . . #',
      '#   @    #',
      '##########'
    ]
  ];

  var SOKOBAN_TILES = [
    ['TILE_WALL', [
      '11111111',
      '12222221',
      '12111121',
      '11111111',
      '12211221',
      '12111121',
      '12222221',
      '11111111'
    ]],
    ['TILE_FLOOR', [
      '........',
      '........',
      '........',
      '...11...',
      '...11...',
      '........',
      '........',
      '........'
    ]],
    ['TILE_GOAL', [
      '........',
      '..3333..',
      '.322223.',
      '.32..23.',
      '.32..23.',
      '.322223.',
      '..3333..',
      '........'
    ]],
    ['TILE_BOX', [
      '33333333',
      '32222223',
      '32111123',
      '32122123',
      '32122123',
      '32111123',
      '32222223',
      '33333333'
    ]],
    ['TILE_BOXGOAL', [
      '33333333',
      '32222223',
      '32333323',
      '32322323',
      '32322323',
      '32333323',
      '32222223',
      '33333333'
    ]],
    ['TILE_PLAYER_TL', [
      '...3333.',
      '..333333',
      '..322223',
      '..323223',
      '..322223',
      '...333..',
      '..11111.',
      '.1111111'
    ]],
    ['TILE_PLAYER_TR', [
      '.3333...',
      '333333..',
      '322223..',
      '322323..',
      '322223..',
      '..333...',
      '.11111..',
      '1111111.'
    ]],
    ['TILE_PLAYER_BL', [
      '11111111',
      '11111111',
      '.222222.',
      '.222222.',
      '.222222.',
      '.333333.',
      '33333333',
      '........'
    ]],
    ['TILE_PLAYER_BR', [
      '11111111',
      '11111111',
      '.222222.',
      '.222222.',
      '.222222.',
      '.333333.',
      '33333333',
      '........'
    ]],
    ['TILE_STAR', [
      '...3....',
      '...3....',
      '.33333..',
      '..333...',
      '.33.33..',
      '3.....3.',
      '........',
      '........'
    ]]
  ];

  function sokobanLevelDataAsm() {
    var out = '; ---- level tables ----\n';
    out += 'level_ws:\n        .byte ' +
      SOKOBAN_LEVELS.map(function (l) { return l[0].length; }).join(',') + '\n';
    out += 'level_hs:\n        .byte ' +
      SOKOBAN_LEVELS.map(function (l) { return l.length; }).join(',') + '\n';
    out += 'level_ptrs:\n        .word ' +
      SOKOBAN_LEVELS.map(function (l, i) { return 'level_' + i; }).join(',') + '\n';
    SOKOBAN_LEVELS.forEach(function (rows, i) {
      var bytes = [];
      rows.forEach(function (row) {
        for (var x = 0; x < row.length; x++) bytes.push(row.charCodeAt(x));
      });
      out += '; level ' + (i + 1) + ' ' + rows[0].length + 'x' + rows.length + '\n';
      out += bytesAsm('level_' + i, bytes, rows[0].length);
    });
    return out;
  }

  var SOKOBAN_ASM = `
; ============================================================
; SOKOBAN - push every box onto a goal.
; Board in RAM at $0200, stride 16. Cell codes:
; 0 floor, 1 wall, 2 goal, 3 box, 4 box on goal.
; The player is not stored in the board. Undo history at
; $0400: one byte per move (dir 0-3, bit2 = pushed).
; Each board cell is drawn as 2x2 tiles; the player and a
; pushed box slide as sprites over 8 frames.
; ============================================================
${tileConstants(SOKOBAN_TILES)}
state = $10
level_idx = $11
sel_level = $12
board_w = $13
board_h = $14
board_ox = $15
board_oy = $16
player_x = $17
player_y = $18
face = $19
moves_lo = $1A
moves_hi = $1B
pushes = $1C
total_moves_lo = $1D
total_moves_hi = $1E
score = $1F
hist_len = $20
anim_timer = $21
anim_dx = $22
anim_dy = $23
spr_x = $24
spr_y = $25
box_spr_x = $26
box_spr_y = $27
box_anim = $28
box_dest_x = $29
box_dest_y = $2A
repeat_timer = $2B
blink = $2C
state_timer = $2D
cell_tx = $2E
cell_ty = $2F
p_tmp = $30
p_tmp2 = $31
dir_dx_v = $32
dir_dy_v = $33
target_x = $34
target_y = $35
beyond_x = $36
beyond_y = $37
idx = $38
boxes_total = $39
boxes_home = $3A
board = $0200
history = $0400
ST_TITLE = 0
ST_PLAY = 1
ST_CLEAR = 2
ST_ALLCLEAR = 3

        .entry game_entry
        .nmi nmi_handler
        .irq irq_handler

game_entry:
        JSR init_common
        LDA #<tile_data
        STA ptr_lo
        LDA #>tile_data
        STA ptr_hi
        LDA #$00
        STA dst_lo
        LDA #$C0
        STA dst_hi
        LDA #${tileDataBytes(SOKOBAN_TILES) & 255}
        STA cnt_lo
        LDA #${(tileDataBytes(SOKOBAN_TILES) >> 8) & 255}
        STA cnt_hi
        JSR copy_block
        JSR copy_palette
        LDA #$E0
        STA PPUCTRL
        JSR show_title
main_loop:
        JSR wait_frame
        LDA state
        CMP #ST_TITLE
        BEQ @title
        CMP #ST_PLAY
        BEQ @play
        CMP #ST_CLEAR
        BEQ @clear
        JSR update_allclear
        JMP main_loop
@title:
        JSR update_title
        JMP main_loop
@play:
        JSR update_play
        JMP main_loop
@clear:
        JSR update_clear
        JMP main_loop

; ------------------------------------------------------------
; show_title: name, rules, level select (left/right).
; ------------------------------------------------------------
show_title:
        LDA #ST_TITLE
        STA state
        LDA #0
        STA blink
        JSR clear_screen
        LDA #0
        STA tmp0
        LDA #<txt_sokoban
        STA ptr_lo
        LDA #>txt_sokoban
        STA ptr_hi
        LDX #11
        LDY #4
        JSR print_text
        LDA #<txt_push_boxes
        STA ptr_lo
        LDA #>txt_push_boxes
        STA ptr_hi
        LDX #7
        LDY #8
        JSR print_text
        LDA #<txt_undo_hint
        STA ptr_lo
        LDA #>txt_undo_hint
        STA ptr_hi
        LDX #9
        LDY #11
        JSR print_text
        LDA #<txt_restart_hint
        STA ptr_lo
        LDA #>txt_restart_hint
        STA ptr_hi
        LDX #8
        LDY #13
        JSR print_text
        LDA #<txt_select_level
        STA ptr_lo
        LDA #>txt_select_level
        STA ptr_hi
        LDX #7
        LDY #17
        JSR print_text
        JSR draw_sel_level
        ; deco row: wall box goal boxgoal
        LDA #1
        STA tmp0
        LDA #0
        STA tmp2
        LDX #10
        LDY #21
        LDA #TILE_WALL
        JSR set_cell
        LDA #2
        STA tmp0
        LDX #13
        LDY #21
        LDA #TILE_BOX
        JSR set_cell
        LDA #3
        STA tmp0
        LDX #16
        LDY #21
        LDA #TILE_GOAL
        JSR set_cell
        LDA #2
        STA tmp0
        LDX #19
        LDY #21
        LDA #TILE_BOXGOAL
        JSR set_cell
        RTS

draw_sel_level:
        LDA #0
        STA tmp0
        LDA sel_level
        CLC
        ADC #1
        LDX #21
        LDY #17
        JSR print_dec8
        RTS

update_title:
        LDA joy_pressed
        AND #JOY_LEFT
        BEQ @check_right
        LDA sel_level
        BEQ @done_early
        DEC sel_level
        JSR draw_sel_level
        LDA #80
        LDX #4
        JSR beep
        RTS
@done_early:
        RTS
@check_right:
        LDA joy_pressed
        AND #JOY_RIGHT
        BEQ @check_start
        LDA sel_level
        CMP #5
        BCS @done_early
        INC sel_level
        JSR draw_sel_level
        LDA #70
        LDX #4
        JSR beep
        RTS
@check_start:
        INC blink
        LDA blink
        AND #31
        BNE @check_button
        LDA blink
        AND #32
        BEQ @show_press
        LDA #0
        STA tmp0
        STA tmp2
        LDX #10
@erase:
        LDY #24
        LDA #0
        JSR set_cell
        INX
        CPX #22
        BNE @erase
        JMP @check_button
@show_press:
        LDA #0
        STA tmp0
        LDA #<txt_press_start
        STA ptr_lo
        LDA #>txt_press_start
        STA ptr_hi
        LDX #10
        LDY #24
        JSR print_text
@check_button:
        LDA joy_pressed
        AND #JOY_START_A
        BEQ @done
        LDA sel_level
        STA level_idx
        LDA #0
        STA score
        STA total_moves_lo
        STA total_moves_hi
        JSR load_level
        LDA #50
        LDX #8
        JSR beep
@done:
        RTS

; ------------------------------------------------------------
; load_level: decode level_idx from ROM into the board,
; reset counters/history, centre and draw everything.
; ------------------------------------------------------------
load_level:
        LDA #ST_PLAY
        STA state
        LDX level_idx
        LDA level_ws,X
        STA board_w
        LDA level_hs,X
        STA board_h
        LDA level_idx
        ASL A
        TAX
        LDA level_ptrs,X
        STA ptr_lo
        INX
        LDA level_ptrs,X
        STA ptr_hi
        LDA #0
        STA moves_lo
        STA moves_hi
        STA pushes
        STA hist_len
        STA anim_timer
        STA box_anim
        STA repeat_timer
        STA boxes_total
        ; board origin in tiles, centred
        LDA #32
        SEC
        SBC board_w
        SBC board_w
        LSR A
        STA board_ox
        LDA #30
        SEC
        SBC board_h
        SBC board_h
        LSR A
        CLC
        ADC #1
        STA board_oy
        ; decode cells
        LDA #0
        STA cell_ty
@row:
        LDA #0
        STA cell_tx
@col:
        LDY #0
        LDA (ptr_lo),Y
        STA p_tmp
        INC ptr_lo
        BNE @ptr_ok
        INC ptr_hi
@ptr_ok:
        JSR decode_cell
        INC cell_tx
        LDA cell_tx
        CMP board_w
        BCC @col
        INC cell_ty
        LDA cell_ty
        CMP board_h
        BCC @row
        JSR clear_screen
        JSR draw_hud
        JSR draw_board
        JSR snap_player_sprite
        JSR draw_sprites
        RTS

; decode_cell: p_tmp = level char at cell_tx/cell_ty.
decode_cell:
        LDA p_tmp
        CMP #35
        BEQ @wall
        CMP #46
        BEQ @goal
        CMP #36
        BEQ @box
        CMP #42
        BEQ @boxgoal
        CMP #64
        BEQ @player
        CMP #43
        BEQ @player_goal
        LDA #0
        JMP set_board
@wall:
        LDA #1
        JMP set_board
@goal:
        LDA #2
        JMP set_board
@box:
        INC boxes_total
        LDA #3
        JMP set_board
@boxgoal:
        INC boxes_total
        LDA #4
        JMP set_board
@player:
        LDA cell_tx
        STA player_x
        LDA cell_ty
        STA player_y
        LDA #0
        JMP set_board
@player_goal:
        LDA cell_tx
        STA player_x
        LDA cell_ty
        STA player_y
        LDA #2
        JMP set_board

; board_index: cell_tx/cell_ty -> X = ty*16+tx.
board_index:
        LDA cell_ty
        ASL A
        ASL A
        ASL A
        ASL A
        CLC
        ADC cell_tx
        TAX
        RTS

; get_board: cell_tx/cell_ty -> A = cell code.
get_board:
        JSR board_index
        LDA board,X
        RTS

; set_board: A = code stored at cell_tx/cell_ty.
set_board:
        STA p_tmp2
        JSR board_index
        LDA p_tmp2
        STA board,X
        RTS

; ------------------------------------------------------------
; draw_hud: LEVEL n, MOVES nnnn, PUSH nnn, score.
; ------------------------------------------------------------
draw_hud:
        LDA #0
        STA tmp0
        LDA #<txt_level
        STA ptr_lo
        LDA #>txt_level
        STA ptr_hi
        LDX #1
        LDY #0
        JSR print_text
        LDA level_idx
        CLC
        ADC #1
        LDX #7
        LDY #0
        JSR print_dec8
        LDA #<txt_moves
        STA ptr_lo
        LDA #>txt_moves
        STA ptr_hi
        LDX #12
        LDY #0
        JSR print_text
        JSR print_moves
        LDA #<txt_pushes
        STA ptr_lo
        LDA #>txt_pushes
        STA ptr_hi
        LDX #24
        LDY #0
        JSR print_text
        LDA pushes
        LDX #29
        LDY #0
        JSR print_dec8
        RTS

; print_moves: 16-bit move counter as 4 digits at (18,0).
print_moves:
        LDA moves_lo
        STA num_lo
        LDA moves_hi
        STA num_hi
        LDA #18
        STA cell_x
        LDA #0
        STA tmp0
        STA tmp2
        LDA #0
        STA cell_y
        ; thousands
        LDX #0
@thousands:
        LDA num_hi
        CMP #3
        BCC @th_done
        BNE @th_sub
        LDA num_lo
        CMP #232
        BCC @th_done
@th_sub:
        LDA num_lo
        SEC
        SBC #232
        STA num_lo
        LDA num_hi
        SBC #3
        STA num_hi
        INX
        JMP @thousands
@th_done:
        TXA
        CLC
        ADC #112
        LDX cell_x
        LDY #0
        JSR set_cell
        INC cell_x
        LDX #0
@hundreds:
        LDA num_hi
        BNE @h_sub
        LDA num_lo
        CMP #100
        BCC @h_done
@h_sub:
        LDA num_lo
        SEC
        SBC #100
        STA num_lo
        LDA num_hi
        SBC #0
        STA num_hi
        INX
        JMP @hundreds
@h_done:
        TXA
        CLC
        ADC #112
        LDX cell_x
        LDY #0
        JSR set_cell
        INC cell_x
        LDX #0
@tens:
        LDA num_lo
        CMP #10
        BCC @t_done
        SEC
        SBC #10
        STA num_lo
        INX
        JMP @tens
@t_done:
        TXA
        CLC
        ADC #112
        LDX cell_x
        LDY #0
        JSR set_cell
        INC cell_x
        LDA num_lo
        CLC
        ADC #112
        LDX cell_x
        LDY #0
        JSR set_cell
        RTS

; draw_board: every cell of the level.
draw_board:
        LDA #0
        STA cell_ty
@row:
        LDA #0
        STA cell_tx
@col:
        JSR draw_board_cell
        INC cell_tx
        LDA cell_tx
        CMP board_w
        BCC @col
        INC cell_ty
        LDA cell_ty
        CMP board_h
        BCC @row
        RTS

; ------------------------------------------------------------
; draw_board_cell: cell_tx/cell_ty drawn as 2x2 tiles at
; (board_ox + tx*2, board_oy + ty*2).
; ------------------------------------------------------------
draw_board_cell:
        JSR get_board
        TAY
        LDA cell_tile,Y
        STA p_tmp
        LDA cell_pal,Y
        STA tmp0
        LDA #0
        STA tmp2
        LDA cell_tx
        ASL A
        CLC
        ADC board_ox
        STA target_x
        LDA cell_ty
        ASL A
        CLC
        ADC board_oy
        STA target_y
        LDX target_x
        LDY target_y
        LDA p_tmp
        JSR set_cell
        LDX target_x
        INX
        LDY target_y
        LDA p_tmp
        JSR set_cell
        LDX target_x
        LDY target_y
        INY
        LDA p_tmp
        JSR set_cell
        LDX target_x
        INX
        LDY target_y
        INY
        LDA p_tmp
        JSR set_cell
        RTS

; snap_player_sprite: sprite pixel pos from cell pos.
snap_player_sprite:
        LDA player_x
        ASL A
        CLC
        ADC board_ox
        ASL A
        ASL A
        ASL A
        STA spr_x
        LDA player_y
        ASL A
        CLC
        ADC board_oy
        ASL A
        ASL A
        ASL A
        STA spr_y
        RTS

; ------------------------------------------------------------
; update_play: animation first, then undo/restart/input.
; ------------------------------------------------------------
update_play:
        LDA anim_timer
        BEQ @input
        LDA spr_x
        CLC
        ADC anim_dx
        STA spr_x
        LDA spr_y
        CLC
        ADC anim_dy
        STA spr_y
        LDA box_anim
        BEQ @anim_tick
        LDA box_spr_x
        CLC
        ADC anim_dx
        STA box_spr_x
        LDA box_spr_y
        CLC
        ADC anim_dy
        STA box_spr_y
@anim_tick:
        DEC anim_timer
        BNE @sprites
        JSR finish_animation
@sprites:
        JSR draw_sprites
        RTS
@input:
        LDA joy_pressed
        AND #JOY_B
        BEQ @check_restart
        JSR undo_move
        JSR draw_sprites
        RTS
@check_restart:
        LDA joy_pressed
        AND #JOY_SELECT
        BEQ @check_dir
        JSR load_level
        LDA #100
        LDX #6
        JSR beep
        RTS
@check_dir:
        LDA repeat_timer
        BEQ @read_dir
        DEC repeat_timer
        LDA joy
        AND #JOY_DIRS
        BNE @sprites2
        LDA #0
        STA repeat_timer
@sprites2:
        JSR draw_sprites
        RTS
@read_dir:
        LDA joy
        AND #JOY_UP
        BEQ @dir_down
        LDA #0
        STA p_tmp
        JMP @try_move
@dir_down:
        LDA joy
        AND #JOY_DOWN
        BEQ @dir_left
        LDA #1
        STA p_tmp
        JMP @try_move
@dir_left:
        LDA joy
        AND #JOY_LEFT
        BEQ @dir_right
        LDA #2
        STA p_tmp
        JMP @try_move
@dir_right:
        LDA joy
        AND #JOY_RIGHT
        BEQ @no_dir
        LDA #3
        STA p_tmp
        JMP @try_move
@no_dir:
        JSR draw_sprites
        RTS
@try_move:
        LDA #14
        STA repeat_timer
        JSR try_move
        JSR draw_sprites
        RTS

; ------------------------------------------------------------
; try_move: p_tmp = direction 0 up 1 down 2 left 3 right.
; Walks, pushes, or bumps. Records undo history.
; ------------------------------------------------------------
try_move:
        LDX p_tmp
        LDA dir_dx,X
        STA dir_dx_v
        LDA dir_dy,X
        STA dir_dy_v
        LDA dir_dx_v
        BEQ @face_done
        BMI @face_left
        LDA #0
        STA face
        JMP @face_done
@face_left:
        LDA #1
        STA face
@face_done:
        JMP @target
@bump_early:
        JMP @bump
@target:
        LDA player_x
        CLC
        ADC dir_dx_v
        STA target_x
        LDA player_y
        CLC
        ADC dir_dy_v
        STA target_y
        LDA target_x
        STA cell_tx
        LDA target_y
        STA cell_ty
        JSR get_board
        CMP #1
        BEQ @bump_early
        CMP #3
        BEQ @push
        CMP #4
        BEQ @push
        ; plain walk
        LDA p_tmp
        JSR record_history
        JSR begin_slide
        LDA target_x
        STA player_x
        LDA target_y
        STA player_y
        JSR count_move
        LDA #120
        LDX #2
        JSR beep
        RTS
@push:
        LDA target_x
        CLC
        ADC dir_dx_v
        STA beyond_x
        LDA target_y
        CLC
        ADC dir_dy_v
        STA beyond_y
        LDA beyond_x
        STA cell_tx
        LDA beyond_y
        STA cell_ty
        JSR get_board
        CMP #1
        BEQ @bump_early
        CMP #3
        BEQ @bump_early
        CMP #4
        BEQ @bump_early
        ; beyond is floor (0) or goal (2): box lands there
        STA p_tmp2
        LDA p_tmp
        ORA #4
        JSR record_history
        LDA beyond_x
        STA box_dest_x
        LDA beyond_y
        STA box_dest_y
        LDA beyond_x
        STA cell_tx
        LDA beyond_y
        STA cell_ty
        LDA p_tmp2
        CMP #2
        BEQ @box_home
        LDA #3
        JSR set_board
        JMP @box_moved
@box_home:
        LDA #4
        JSR set_board
@box_moved:
        LDA target_x
        STA cell_tx
        LDA target_y
        STA cell_ty
        JSR get_board
        CMP #4
        BEQ @was_home
        LDA #0
        JSR set_board
        JMP @player_moves
@was_home:
        LDA #2
        JSR set_board
@player_moves:
        JSR begin_slide
        LDA #1
        STA box_anim
        LDA target_x
        ASL A
        CLC
        ADC board_ox
        ASL A
        ASL A
        ASL A
        STA box_spr_x
        LDA target_y
        ASL A
        CLC
        ADC board_oy
        ASL A
        ASL A
        ASL A
        STA box_spr_y
        ; store the new player cell first: the draw routines
        ; below clobber target_x/target_y with tile coords
        LDA target_x
        STA player_x
        LDA target_y
        STA player_y
        ; hide the destination box cell until the slide ends
        LDA beyond_x
        STA cell_tx
        LDA beyond_y
        STA cell_ty
        JSR draw_floor_cell
        LDA player_x
        STA cell_tx
        LDA player_y
        STA cell_ty
        JSR draw_board_cell
        JSR count_move
        LDA pushes
        CMP #255
        BCS @push_sound
        INC pushes
@push_sound:
        JSR draw_hud
        LDA #90
        LDX #4
        JSR noise_hit
        RTS
@bump:
        LDA #140
        LDX #3
        JSR beep
        RTS

; draw_floor_cell: draw cell_tx/cell_ty as plain floor
; (used to mask a sliding box destination).
draw_floor_cell:
        LDA #0
        STA tmp0
        LDA #0
        STA tmp2
        LDA cell_tx
        ASL A
        CLC
        ADC board_ox
        STA target_x
        LDA cell_ty
        ASL A
        CLC
        ADC board_oy
        STA target_y
        LDX target_x
        LDY target_y
        LDA #TILE_FLOOR
        JSR set_cell
        LDX target_x
        INX
        LDY target_y
        LDA #TILE_FLOOR
        JSR set_cell
        LDX target_x
        LDY target_y
        INY
        LDA #TILE_FLOOR
        JSR set_cell
        LDX target_x
        INX
        LDY target_y
        INY
        LDA #TILE_FLOOR
        JSR set_cell
        RTS

; begin_slide: 8-frame slide, 2 px/frame in move direction.
begin_slide:
        LDA #8
        STA anim_timer
        LDA dir_dx_v
        ASL A
        STA anim_dx
        LDA dir_dy_v
        ASL A
        STA anim_dy
        LDA #0
        STA box_anim
        JSR erase_warning
        RTS

; record_history: A = dir | pushed<<2 appended if room.
record_history:
        STA save_a
        LDX hist_len
        CPX #255
        BCC @store
        ; history full: drop it rather than corrupt undo;
        ; moves from here on are recorded correctly again
        LDA #0
        STA hist_len
        LDX #0
@store:
        LDA save_a
        STA history,X
        INC hist_len
        RTS

count_move:
        INC moves_lo
        BNE @hud
        INC moves_hi
@hud:
        JSR draw_hud
        RTS

; ------------------------------------------------------------
; finish_animation: snap sprites, reveal the pushed box,
; deadlock warning, win check.
; ------------------------------------------------------------
finish_animation:
        JSR snap_player_sprite
        LDA box_anim
        BEQ @done
        LDA #0
        STA box_anim
        LDA box_dest_x
        STA cell_tx
        LDA box_dest_y
        STA cell_ty
        JSR draw_board_cell
        JSR check_deadlock
        JSR check_win
@done:
        RTS

; check_deadlock: pushed box in a corner off-goal warns.
check_deadlock:
        LDA box_dest_x
        STA cell_tx
        LDA box_dest_y
        STA cell_ty
        JSR get_board
        CMP #4
        BEQ @done
        LDA box_dest_x
        STA cell_tx
        LDA box_dest_y
        SEC
        SBC #1
        STA cell_ty
        JSR get_board
        CMP #1
        BEQ @vertical_wall
        LDA box_dest_y
        CLC
        ADC #1
        STA cell_ty
        JSR get_board
        CMP #1
        BNE @done
@vertical_wall:
        LDA box_dest_y
        STA cell_ty
        LDA box_dest_x
        SEC
        SBC #1
        STA cell_tx
        JSR get_board
        CMP #1
        BEQ @warn
        LDA box_dest_x
        CLC
        ADC #1
        STA cell_tx
        JSR get_board
        CMP #1
        BNE @done
@warn:
        LDA #1
        STA tmp0
        LDA #<txt_stuck
        STA ptr_lo
        LDA #>txt_stuck
        STA ptr_hi
        LDX #9
        LDY #1
        JSR print_text
        LDA #30
        LDX #16
        JSR noise_hit
@done:
        RTS

erase_warning:
        LDA #0
        STA tmp0
        STA tmp2
        LDX #9
@loop:
        LDY #1
        LDA #0
        JSR set_cell
        INX
        CPX #23
        BNE @loop
        RTS

; check_win: all boxes home -> level clear.
check_win:
        LDA #0
        STA boxes_home
        STA cell_ty
@row:
        LDA #0
        STA cell_tx
@col:
        JSR get_board
        CMP #4
        BNE @next
        INC boxes_home
@next:
        INC cell_tx
        LDA cell_tx
        CMP board_w
        BCC @col
        INC cell_ty
        LDA cell_ty
        CMP board_h
        BCC @row
        LDA boxes_home
        CMP boxes_total
        BNE @done
        LDA #ST_CLEAR
        STA state
        LDA #60
        STA state_timer
        LDA moves_lo
        CLC
        ADC total_moves_lo
        STA total_moves_lo
        LDA moves_hi
        ADC total_moves_hi
        STA total_moves_hi
        LDA score
        CLC
        ADC #50
        BCC @score_ok
        LDA #255
@score_ok:
        STA score
        LDA #0
        STA tmp0
        LDA #<txt_level_clear
        STA ptr_lo
        LDA #>txt_level_clear
        STA ptr_hi
        LDX #10
        LDY #1
        JSR print_text
        LDA #30
        LDX #20
        JSR beep
@done:
        RTS

update_clear:
        LDA state_timer
        BEQ @check
        DEC state_timer
@check:
        LDA joy_pressed
        BEQ @done
        INC level_idx
        LDA level_idx
        CMP #6
        BCS @all_clear
        JSR load_level
        RTS
@all_clear:
        JSR show_allclear
@done:
        RTS

show_allclear:
        LDA #ST_ALLCLEAR
        STA state
        LDA #60
        STA state_timer
        JSR clear_screen
        LDA #0
        STA tmp0
        LDA #<txt_you_win
        STA ptr_lo
        LDA #>txt_you_win
        STA ptr_hi
        LDX #12
        LDY #8
        JSR print_text
        LDA #<txt_all_levels
        STA ptr_lo
        LDA #>txt_all_levels
        STA ptr_hi
        LDX #8
        LDY #11
        JSR print_text
        LDA #<txt_score
        STA ptr_lo
        LDA #>txt_score
        STA ptr_hi
        LDX #10
        LDY #14
        JSR print_text
        LDA score
        LDX #16
        LDY #14
        JSR print_dec8
        LDA #<txt_press_start
        STA ptr_lo
        LDA #>txt_press_start
        STA ptr_hi
        LDX #10
        LDY #18
        JSR print_text
        RTS

update_allclear:
        LDA state_timer
        BEQ @check
        DEC state_timer
        RTS
@check:
        LDA joy_pressed
        BEQ @done
        JSR show_title
@done:
        RTS

; ------------------------------------------------------------
; undo_move: pop history and reverse the last move,
; pulling the box back if that move pushed one.
; ------------------------------------------------------------
undo_move:
        LDA hist_len
        BNE @have_hist
        RTS
@have_hist:
        DEC hist_len
        LDX hist_len
        LDA history,X
        STA p_tmp
        AND #3
        TAX
        LDA dir_dx,X
        STA dir_dx_v
        LDA dir_dy,X
        STA dir_dy_v
        LDA p_tmp
        AND #4
        BEQ @step_back
        ; box sits at player + dir; pull it to player cell
        LDA player_x
        CLC
        ADC dir_dx_v
        STA cell_tx
        LDA player_y
        CLC
        ADC dir_dy_v
        STA cell_ty
        JSR get_board
        CMP #4
        BEQ @box_was_home
        LDA #0
        JSR set_board
        JMP @box_back
@box_was_home:
        LDA #2
        JSR set_board
@box_back:
        LDA player_x
        STA cell_tx
        LDA player_y
        STA cell_ty
        JSR get_board
        CMP #2
        BEQ @box_home_again
        LDA #3
        JSR set_board
        JMP @redraw_box_cells
@box_home_again:
        LDA #4
        JSR set_board
@redraw_box_cells:
        LDA player_x
        CLC
        ADC dir_dx_v
        STA cell_tx
        LDA player_y
        CLC
        ADC dir_dy_v
        STA cell_ty
        JSR draw_board_cell
        LDA player_x
        STA cell_tx
        LDA player_y
        STA cell_ty
        JSR draw_board_cell
        LDA pushes
        BEQ @step_back
        DEC pushes
@step_back:
        LDA player_x
        SEC
        SBC dir_dx_v
        STA player_x
        LDA player_y
        SEC
        SBC dir_dy_v
        STA player_y
        LDA moves_lo
        BNE @dec_lo
        DEC moves_hi
@dec_lo:
        DEC moves_lo
        JSR erase_warning
        JSR draw_hud
        JSR snap_player_sprite
        LDA #100
        LDX #4
        JSR beep
@done:
        RTS

; ------------------------------------------------------------
; draw_sprites: player (0-3) and sliding box (4-7).
; ------------------------------------------------------------
draw_sprites:
        LDA spr_y
        STA tmp0
        LDA spr_x
        STA tmp1
        LDA face
        BNE @face_left
        LDA #TILE_PLAYER_TL
        STA tmp2
        LDA #0
        STA tmp3
        LDA #0
        JSR set_sprite
        LDA spr_x
        CLC
        ADC #8
        STA tmp1
        LDA #TILE_PLAYER_TR
        STA tmp2
        LDA #1
        JSR set_sprite
        JMP @legs
@face_left:
        LDA #TILE_PLAYER_TR
        STA tmp2
        LDA #$40
        STA tmp3
        LDA #0
        JSR set_sprite
        LDA spr_x
        CLC
        ADC #8
        STA tmp1
        LDA #TILE_PLAYER_TL
        STA tmp2
        LDA #1
        JSR set_sprite
@legs:
        LDA spr_y
        CLC
        ADC #8
        STA tmp0
        LDA spr_x
        STA tmp1
        LDA face
        BNE @legs_left
        LDA #TILE_PLAYER_BL
        STA tmp2
        LDA #0
        STA tmp3
        LDA #2
        JSR set_sprite
        LDA spr_x
        CLC
        ADC #8
        STA tmp1
        LDA #TILE_PLAYER_BR
        STA tmp2
        LDA #3
        JSR set_sprite
        JMP @box
@legs_left:
        LDA #TILE_PLAYER_BR
        STA tmp2
        LDA #$40
        STA tmp3
        LDA #2
        JSR set_sprite
        LDA spr_x
        CLC
        ADC #8
        STA tmp1
        LDA #TILE_PLAYER_BL
        STA tmp2
        LDA #3
        JSR set_sprite
@box:
        LDA box_anim
        BEQ @hide_box
        LDA box_spr_y
        STA tmp0
        LDA box_spr_x
        STA tmp1
        LDA #TILE_BOX
        STA tmp2
        LDA #1
        STA tmp3
        LDA #4
        JSR set_sprite
        LDA box_spr_x
        CLC
        ADC #8
        STA tmp1
        LDA #5
        JSR set_sprite
        LDA box_spr_y
        CLC
        ADC #8
        STA tmp0
        LDA box_spr_x
        STA tmp1
        LDA #6
        JSR set_sprite
        LDA box_spr_x
        CLC
        ADC #8
        STA tmp1
        LDA #7
        JSR set_sprite
        RTS
@hide_box:
        LDA #240
        STA tmp0
        LDA #0
        STA tmp1
        STA tmp2
        STA tmp3
        LDA #4
        JSR set_sprite
        LDA #5
        JSR set_sprite
        LDA #6
        JSR set_sprite
        LDA #7
        JSR set_sprite
        RTS

dir_dx:
        .byte 0,0,255,1
dir_dy:
        .byte 255,1,0,0
cell_tile:
        .byte TILE_FLOOR,TILE_WALL,TILE_GOAL,TILE_BOX,TILE_BOXGOAL
cell_pal:
        .byte 0,1,3,2,2

${textAsm('txt_sokoban', 'SOKOBAN')}
${textAsm('txt_push_boxes', 'PUSH BOXES TO GOALS')}
${textAsm('txt_undo_hint', 'B UNDO MOVE')}
${textAsm('txt_restart_hint', 'SELECT RESTART')}
${textAsm('txt_select_level', 'LEVEL < >')}
${textAsm('txt_stuck', 'STUCK! B UNDO')}
${textAsm('txt_all_levels', 'ALL LEVELS CLEAR')}
${sokobanLevelDataAsm()}
${paletteAsm([
    0x0F, 0x10, 0x00, 0x30,
    0x0F, 0x07, 0x17, 0x27,
    0x0F, 0x08, 0x18, 0x28,
    0x0F, 0x09, 0x19, 0x2A,
    0x0F, 0x11, 0x21, 0x27,
    0x0F, 0x08, 0x18, 0x28,
    0x0F, 0x19, 0x2A, 0x30,
    0x0F, 0x16, 0x27, 0x30
  ])}
${tileDataAsm(SOKOBAN_TILES)}
`;

  /* ==========================================================
   * 6. 乒乓 PONG（加贈）
   * 選單選 1P 對 CPU 或 2P；先得 7 分獲勝；球速隨來回
   * 次數上升，擋板擊球位置決定反彈角度。
   * ========================================================== */
  var PONG_TILES = [
    ['TILE_WALL', [
      '11111111',
      '12222221',
      '12111121',
      '12111121',
      '12222221',
      '12111121',
      '12111121',
      '11111111'
    ]],
    ['TILE_NET', [
      '...33...',
      '...33...',
      '...33...',
      '...33...',
      '........',
      '........',
      '........',
      '........'
    ]],
    ['TILE_PADDLE_T', [
      '..3333..',
      '.322223.',
      '32111123',
      '32111123',
      '32111123',
      '32111123',
      '32111123',
      '32111123'
    ]],
    ['TILE_PADDLE_M', [
      '32111123',
      '32111123',
      '32111123',
      '32111123',
      '32111123',
      '32111123',
      '32111123',
      '32111123'
    ]],
    ['TILE_PADDLE_B', [
      '32111123',
      '32111123',
      '32111123',
      '32111123',
      '32111123',
      '32111123',
      '.322223.',
      '..3333..'
    ]],
    ['TILE_BALL', [
      '..3333..',
      '.333333.',
      '33222333',
      '32222223',
      '32222223',
      '33222333',
      '.333333.',
      '..3333..'
    ]],
    ['TILE_STAR', [
      '...3....',
      '...3....',
      '.33333..',
      '..333...',
      '.33.33..',
      '3.....3.',
      '........',
      '........'
    ]]
  ];

  var PONG_ASM = `
; ============================================================
; PONG - first to 7. Left paddle x=16, right paddle x=232,
; paddles 32 px tall (4 sprites), field y 24..232.
; Mode 0: vs CPU. Mode 1: two players (pad2 or A/B keys).
; ============================================================
${tileConstants(PONG_TILES)}
state = $10
mode = $11
pad1_y = $12
pad2_y = $13
ball_x = $14
ball_y = $15
ball_vx = $16
ball_vy = $17
score1 = $18
score2 = $19
rally = $1A
serve_timer = $1B
serve_dir = $1C
ai_error = $1D
blink = $1E
state_timer = $1F
prev_state = $20
joy2 = $21
p_tmp = $22
idx = $23
ST_TITLE = 0
ST_SERVE = 1
ST_PLAY = 2
ST_OVER = 3
ST_PAUSE = 4

        .entry game_entry
        .nmi nmi_handler
        .irq irq_handler

game_entry:
        JSR init_common
        LDA #<tile_data
        STA ptr_lo
        LDA #>tile_data
        STA ptr_hi
        LDA #$00
        STA dst_lo
        LDA #$C0
        STA dst_hi
        LDA #${tileDataBytes(PONG_TILES) & 255}
        STA cnt_lo
        LDA #${(tileDataBytes(PONG_TILES) >> 8) & 255}
        STA cnt_hi
        JSR copy_block
        JSR copy_palette
        LDA #$E0
        STA PPUCTRL
        JSR show_title
main_loop:
        JSR wait_frame
        LDA JOYPAD2
        STA joy2
        LDA state
        CMP #ST_TITLE
        BEQ @title
        CMP #ST_SERVE
        BEQ @serve
        CMP #ST_PLAY
        BEQ @play
        CMP #ST_OVER
        BEQ @over
        JSR update_pause
        JMP main_loop
@title:
        JSR update_title
        JMP main_loop
@serve:
        JSR update_serve
        JMP main_loop
@play:
        JSR update_play
        JMP main_loop
@over:
        JSR update_over
        JMP main_loop

show_title:
        LDA #ST_TITLE
        STA state
        LDA #0
        STA blink
        JSR clear_screen
        LDA #0
        STA tmp0
        LDA #<txt_pong
        STA ptr_lo
        LDA #>txt_pong
        STA ptr_hi
        LDX #13
        LDY #5
        JSR print_text
        LDA #<txt_first_to
        STA ptr_lo
        LDA #>txt_first_to
        STA ptr_hi
        LDX #10
        LDY #8
        JSR print_text
        JSR draw_mode_menu
        LDA #<txt_p1_hint
        STA ptr_lo
        LDA #>txt_p1_hint
        STA ptr_hi
        LDX #8
        LDY #17
        JSR print_text
        LDA #<txt_p2_hint
        STA ptr_lo
        LDA #>txt_p2_hint
        STA ptr_hi
        LDX #7
        LDY #19
        JSR print_text
        RTS

; draw_mode_menu: two options with a > marker on the mode.
draw_mode_menu:
        LDA #0
        STA tmp0
        LDA #<txt_mode1
        STA ptr_lo
        LDA #>txt_mode1
        STA ptr_hi
        LDX #10
        LDY #12
        JSR print_text
        LDA #<txt_mode2
        STA ptr_lo
        LDA #>txt_mode2
        STA ptr_hi
        LDX #10
        LDY #14
        JSR print_text
        LDA #0
        STA tmp0
        STA tmp2
        LDX #8
        LDY #12
        LDA #0
        JSR set_cell
        LDX #8
        LDY #14
        LDA #0
        JSR set_cell
        LDA mode
        CLC
        ADC mode
        CLC
        ADC #12
        TAY
        LDX #8
        LDA #126
        JSR set_cell
        RTS

update_title:
        LDA joy_pressed
        AND #JOY_DIRS
        BEQ @check_start
        LDA mode
        EOR #1
        STA mode
        JSR draw_mode_menu
        LDA #80
        LDX #4
        JSR beep
        RTS
@check_start:
        INC blink
        LDA blink
        AND #31
        BNE @check_button
        LDA blink
        AND #32
        BEQ @show_press
        LDA #0
        STA tmp0
        STA tmp2
        LDX #10
@erase:
        LDY #23
        LDA #0
        JSR set_cell
        INX
        CPX #22
        BNE @erase
        JMP @check_button
@show_press:
        LDA #0
        STA tmp0
        LDA #<txt_press_start
        STA ptr_lo
        LDA #>txt_press_start
        STA ptr_hi
        LDX #10
        LDY #23
        JSR print_text
@check_button:
        LDA joy_pressed
        AND #JOY_START_A
        BEQ @done
        JSR start_game
@done:
        RTS

start_game:
        LDA #0
        STA score1
        STA score2
        LDA #104
        STA pad1_y
        STA pad2_y
        JSR draw_field
        JSR draw_scores
        LDA #1
        STA serve_dir
        JSR begin_serve
        LDA #50
        LDX #8
        JSR beep
        RTS

; draw_field: top/bottom walls and the dashed centre net.
draw_field:
        JSR clear_screen
        LDA #3
        STA tmp0
        LDA #0
        STA tmp2
        LDX #0
        LDY #2
@top:
        LDA #TILE_WALL
        JSR set_cell
        INX
        CPX #32
        BNE @top
        LDX #0
        LDY #29
@bottom:
        LDA #TILE_WALL
        JSR set_cell
        INX
        CPX #32
        BNE @bottom
        LDA #0
        STA tmp0
        LDY #3
@net:
        LDX #15
        LDA #TILE_NET
        JSR set_cell
        LDX #16
        LDA #TILE_NET
        JSR set_cell
        INY
        CPY #29
        BNE @net
        LDA #0
        STA tmp0
        LDA #<txt_p1
        STA ptr_lo
        LDA #>txt_p1
        STA ptr_hi
        LDX #4
        LDY #0
        JSR print_text
        LDA mode
        BNE @p2_label
        LDA #<txt_cpu
        STA ptr_lo
        LDA #>txt_cpu
        STA ptr_hi
        JMP @draw_label
@p2_label:
        LDA #<txt_p2
        STA ptr_lo
        LDA #>txt_p2
        STA ptr_hi
@draw_label:
        LDX #24
        LDY #0
        JSR print_text
        RTS

draw_scores:
        LDA #0
        STA tmp0
        LDA score1
        LDX #7
        LDY #0
        JSR print_dec8
        LDA score2
        LDX #21
        LDY #0
        JSR print_dec8
        RTS

; begin_serve: ball centred, countdown, then launch toward
; serve_dir (1 = right, 255 = left) with a random angle.
begin_serve:
        LDA #ST_SERVE
        STA state
        LDA #90
        STA serve_timer
        LDA #0
        STA rally
        LDA #124
        STA ball_x
        LDA #116
        STA ball_y
        LDA #17
        JSR rand_mod
        SEC
        SBC #8
        STA ai_error
        JSR draw_sprites
        RTS

update_serve:
        JSR check_pause
        LDA state
        CMP #ST_SERVE
        BNE @done
        JSR move_paddles
        DEC serve_timer
        BNE @sprites
        LDA #ST_PLAY
        STA state
        LDA serve_dir
        BMI @serve_left
        LDA #3
        STA ball_vx
        JMP @serve_vy
@serve_left:
        LDA #253
        STA ball_vx
@serve_vy:
        LDA #5
        JSR rand_mod
        SEC
        SBC #2
        STA ball_vy
        LDA #60
        LDX #6
        JSR beep
@sprites:
        JSR draw_sprites
@done:
        RTS

check_pause:
        LDA joy_pressed
        AND #JOY_START
        BEQ @done
        LDA state
        STA prev_state
        LDA #ST_PAUSE
        STA state
        LDA #1
        STA PPUMASK
        LDA #90
        LDX #6
        JSR beep
@done:
        RTS

update_pause:
        LDA joy_pressed
        AND #JOY_START_A
        BEQ @done
        LDA prev_state
        STA state
        LDA #0
        STA PPUMASK
@done:
        RTS

; ------------------------------------------------------------
; move_paddles: P1 up/down; P2 pad2 up/down or A/B on pad1;
; CPU tracks the ball with a per-serve aiming error.
; ------------------------------------------------------------
move_paddles:
        LDA joy
        AND #JOY_UP
        BEQ @p1_down
        LDA pad1_y
        SEC
        SBC #4
        CMP #24
        BCS @p1_up_ok
        LDA #24
@p1_up_ok:
        STA pad1_y
@p1_down:
        LDA joy
        AND #JOY_DOWN
        BEQ @p2
        LDA pad1_y
        CLC
        ADC #4
        CMP #201
        BCC @p1_down_ok
        LDA #200
@p1_down_ok:
        STA pad1_y
@p2:
        LDA mode
        BEQ @cpu
        LDA joy2
        AND #JOY_UP
        BNE @p2_up
        LDA joy
        AND #JOY_A
        BEQ @p2_down
@p2_up:
        LDA pad2_y
        SEC
        SBC #4
        CMP #24
        BCS @p2_up_ok
        LDA #24
@p2_up_ok:
        STA pad2_y
        JMP @done
@p2_down:
        LDA joy2
        AND #JOY_DOWN
        BNE @p2_down_go
        LDA joy
        AND #JOY_B
        BEQ @done
@p2_down_go:
        LDA pad2_y
        CLC
        ADC #4
        CMP #201
        BCC @p2_down_ok
        LDA #200
@p2_down_ok:
        STA pad2_y
        JMP @done
@cpu:
        LDA ball_vx
        BMI @cpu_centre
        LDA ball_x
        CMP #128
        BCC @cpu_centre
        LDA ball_y
        CLC
        ADC ai_error
        JMP @cpu_track
@cpu_centre:
        LDA #116
@cpu_track:
        STA p_tmp
        LDA pad2_y
        CLC
        ADC #12
        CMP p_tmp
        BEQ @done
        BCS @cpu_up
        LDA pad2_y
        CLC
        ADC #2
        CMP #201
        BCC @cpu_down_ok
        LDA #200
@cpu_down_ok:
        STA pad2_y
        JMP @done
@cpu_up:
        LDA pad2_y
        SEC
        SBC #2
        CMP #24
        BCS @cpu_up_ok
        LDA #24
@cpu_up_ok:
        STA pad2_y
@done:
        RTS

; ------------------------------------------------------------
; update_play: paddles, ball, walls, paddle bounces, goals.
; ------------------------------------------------------------
update_play:
        JSR check_pause
        LDA state
        CMP #ST_PLAY
        BNE @done
        JSR move_paddles
        LDA ball_x
        CLC
        ADC ball_vx
        STA ball_x
        LDA ball_y
        CLC
        ADC ball_vy
        STA ball_y
        JSR bounce_walls
        JSR check_paddle_hits
        LDA ball_x
        CMP #6
        BCC @goal_p2
        CMP #243
        BCS @goal_p1
        JSR draw_sprites
@done:
        RTS
@goal_p2:
        INC score2
        LDA #255
        STA serve_dir
        JSR after_goal
        RTS
@goal_p1:
        INC score1
        LDA #1
        STA serve_dir
        JSR after_goal
        RTS

bounce_walls:
        LDA ball_y
        CMP #24
        BCS @check_bottom
        LDA #24
        STA ball_y
        LDA ball_vy
        JSR abs_a
        STA ball_vy
        JSR wall_beep
        RTS
@check_bottom:
        LDA ball_y
        CMP #225
        BCC @done
        LDA #224
        STA ball_y
        LDA ball_vy
        JSR abs_a
        JSR neg_a
        STA ball_vy
        JSR wall_beep
@done:
        RTS

wall_beep:
        LDA #110
        LDX #3
        JMP beep

; ------------------------------------------------------------
; check_paddle_hits: overlap tests; bounce angle and speed
; grow with the rally. Beep pitch rises with rally length.
; ------------------------------------------------------------
check_paddle_hits:
        LDA ball_vx
        BMI @check_left
        LDA ball_x
        CMP #224
        BCC @done
        CMP #233
        BCS @done
        LDA ball_y
        CLC
        ADC #8
        CMP pad2_y
        BCC @done
        LDA pad2_y
        CLC
        ADC #32
        CMP ball_y
        BCC @done
        LDA #224
        STA ball_x
        LDA pad2_y
        STA p_tmp
        JSR paddle_bounce
        LDA ball_vx
        JSR abs_a
        JSR neg_a
        STA ball_vx
        RTS
@check_left:
        LDA ball_x
        CMP #24
        BCS @done
        CMP #15
        BCC @done
        LDA ball_y
        CLC
        ADC #8
        CMP pad1_y
        BCC @done
        LDA pad1_y
        CLC
        ADC #32
        CMP ball_y
        BCC @done
        LDA #24
        STA ball_x
        LDA pad1_y
        STA p_tmp
        JSR paddle_bounce
        LDA ball_vx
        JSR abs_a
        STA ball_vx
@done:
        RTS

; paddle_bounce: p_tmp = paddle y. Sets |vx| by rally and
; vy by hit offset. Direction sign fixed by the caller.
paddle_bounce:
        INC rally
        LDA rally
        LSR A
        LSR A
        LSR A
        CLC
        ADC #3
        CMP #7
        BCC @speed_ok
        LDA #6
@speed_ok:
        STA ball_vx
        LDA ball_y
        CLC
        ADC #4
        SEC
        SBC p_tmp
        SEC
        SBC #16
        STA p_tmp
        BMI @offset_neg
        CMP #16
        BCS @vy4
        CMP #11
        BCS @vy3
        CMP #6
        BCS @vy2
        CMP #2
        BCS @vy1
        JMP @vy0
@vy4:
        LDA #4
        STA ball_vy
        JMP @beep
@vy3:
        LDA #3
        STA ball_vy
        JMP @beep
@vy2:
        LDA #2
        STA ball_vy
        JMP @beep
@vy1:
        LDA #1
        STA ball_vy
        JMP @beep
@offset_neg:
        LDA p_tmp
        JSR abs_a
        CMP #16
        BCS @vym4
        CMP #11
        BCS @vym3
        CMP #6
        BCS @vym2
        CMP #2
        BCS @vym1
        JMP @vy0
@vym4:
        LDA #252
        STA ball_vy
        JMP @beep
@vym3:
        LDA #253
        STA ball_vy
        JMP @beep
@vym2:
        LDA #254
        STA ball_vy
        JMP @beep
@vym1:
        LDA #255
        STA ball_vy
        JMP @beep
@vy0:
        ; dead-centre hits still get a slight angle so a
        ; rally between two perfect paddles cannot stall
        LDA rally
        AND #1
        BEQ @vy_down
        LDA #255
        STA ball_vy
        JMP @beep
@vy_down:
        LDA #1
        STA ball_vy
@beep:
        LDA rally
        ASL A
        ASL A
        STA p_tmp
        LDA #100
        SEC
        SBC p_tmp
        LDX #4
        JSR beep
        RTS

; after_goal: update scores, check for a winner, re-serve.
after_goal:
        JSR draw_scores
        LDA #20
        LDX #18
        JSR noise_hit
        LDA score1
        CMP #7
        BCS @winner1
        LDA score2
        CMP #7
        BCS @winner2
        JSR begin_serve
        RTS
@winner1:
        LDA #1
        STA p_tmp
        JMP game_over
@winner2:
        LDA #2
        STA p_tmp
        JMP game_over

; game_over: p_tmp = winner (1 or 2).
game_over:
        LDA #ST_OVER
        STA state
        LDA #60
        STA state_timer
        JSR hide_sprites
        LDA #0
        STA tmp0
        LDA p_tmp
        CMP #2
        BEQ @winner2_text
        LDA #<txt_p1_wins
        STA ptr_lo
        LDA #>txt_p1_wins
        STA ptr_hi
        JMP @draw_winner
@winner2_text:
        LDA mode
        BNE @p2_wins
        LDA #<txt_cpu_wins
        STA ptr_lo
        LDA #>txt_cpu_wins
        STA ptr_hi
        JMP @draw_winner
@p2_wins:
        LDA #<txt_p2_wins
        STA ptr_lo
        LDA #>txt_p2_wins
        STA ptr_hi
@draw_winner:
        LDX #10
        LDY #13
        JSR print_text
        LDA #<txt_press_start
        STA ptr_lo
        LDA #>txt_press_start
        STA ptr_hi
        LDX #10
        LDY #17
        JSR print_text
        LDA #35
        LDX #22
        JSR beep
        RTS

update_over:
        LDA state_timer
        BEQ @check
        DEC state_timer
        RTS
@check:
        LDA joy_pressed
        BEQ @done
        JSR show_title
@done:
        RTS

; ------------------------------------------------------------
; draw_sprites: left paddle 0-3, right paddle 4-7, ball 8
; (ball blinks during the serve countdown).
; ------------------------------------------------------------
draw_sprites:
        LDA pad1_y
        STA p_tmp
        LDA #16
        STA idx
        LDA #0
        JSR draw_paddle
        LDA pad2_y
        STA p_tmp
        LDA #232
        STA idx
        LDA #4
        JSR draw_paddle
        LDA state
        CMP #ST_SERVE
        BNE @ball_show
        LDA serve_timer
        AND #8
        BNE @ball_hide
@ball_show:
        LDA ball_y
        STA tmp0
        JMP @ball_draw
@ball_hide:
        LDA #240
        STA tmp0
@ball_draw:
        LDA ball_x
        STA tmp1
        LDA #TILE_BALL
        STA tmp2
        LDA #1
        STA tmp3
        LDA #8
        JSR set_sprite
        RTS

; draw_paddle: A = first sprite slot, p_tmp = y, idx = x.
draw_paddle:
        STA blink
        LDA p_tmp
        STA tmp0
        LDA idx
        STA tmp1
        LDA #TILE_PADDLE_T
        STA tmp2
        LDA #0
        STA tmp3
        LDA blink
        JSR set_sprite
        LDA p_tmp
        CLC
        ADC #8
        STA tmp0
        LDA #TILE_PADDLE_M
        STA tmp2
        LDA blink
        CLC
        ADC #1
        JSR set_sprite
        LDA p_tmp
        CLC
        ADC #16
        STA tmp0
        LDA blink
        CLC
        ADC #2
        JSR set_sprite
        LDA p_tmp
        CLC
        ADC #24
        STA tmp0
        LDA #TILE_PADDLE_B
        STA tmp2
        LDA blink
        CLC
        ADC #3
        JSR set_sprite
        RTS

${textAsm('txt_pong', 'P O N G')}
${textAsm('txt_first_to', 'FIRST TO 7 WINS')}
${textAsm('txt_mode1', '1 PLAYER VS CPU')}
${textAsm('txt_mode2', '2 PLAYERS')}
${textAsm('txt_p1_hint', 'P1 ARROWS UP DOWN')}
${textAsm('txt_p2_hint', 'P2 PAD2 OR A B KEYS')}
${textAsm('txt_p1', 'P1')}
${textAsm('txt_p2', 'P2')}
${textAsm('txt_cpu', 'CPU')}
${textAsm('txt_p1_wins', 'PLAYER 1 WINS')}
${textAsm('txt_p2_wins', 'PLAYER 2 WINS')}
${textAsm('txt_cpu_wins', 'CPU WINS')}
${paletteAsm([
    0x0F, 0x10, 0x00, 0x30,
    0x0F, 0x11, 0x21, 0x2C,
    0x0F, 0x16, 0x27, 0x28,
    0x0F, 0x01, 0x11, 0x21,
    0x0F, 0x11, 0x21, 0x30,
    0x0F, 0x17, 0x27, 0x28,
    0x0F, 0x19, 0x2A, 0x30,
    0x0F, 0x14, 0x24, 0x30
  ])}
${tileDataAsm(PONG_TILES)}
`;

  /* ==========================================================
   * 遊戲清單與卡帶建立
   * ========================================================== */
  function makeGame(id, title, desc, controls, asm) {
    return {
      id: id,
      title: title,
      desc: desc,
      controls: controls,
      author: 'WhiskyBoss',
      source: COMMON_ASM + asm
    };
  }

  emu.GAMES = [
    makeGame(
      'snake',
      '貪吃蛇 Snake',
      '吃蘋果變長加速，撞牆或咬到自己就結束。最高分會保留在標題畫面。',
      '方向鍵轉向，B 加速，Start 暫停；標題/結束畫面按任意鍵開始。',
      SNAKE_ASM
    ),
    makeGame(
      'breakout',
      '打磚塊 Breakout',
      '用擋板反彈球清除所有磚塊。磚塊血量與球速隨關卡上升，三條命。',
      '左右鍵移動擋板，A/上發球，Start 暫停。',
      BREAKOUT_ASM
    ),
    makeGame(
      'platformer',
      '平台跳躍 Platform Quest',
      '96 格寬捲動關卡：收集金幣、頂問號磚、踩敵人、躲尖刺，抵達旗幟。',
      '左右鍵移動，A 跳躍（放開可變跳高），Start 暫停。',
      PLATFORM_ASM
    ),
    makeGame(
      'shooter',
      '太空射擊 Star Defender',
      '縱向射擊：五種敵人、敵彈、爆炸、P 強化三向射擊，每五波打 Boss。',
      '方向鍵移動，按住 A 射擊，Start 暫停。',
      SHOOTER_ASM
    ),
    makeGame(
      'sokoban',
      '推箱子 Sokoban',
      '六關推箱子，皆可解。可復原一步、死角警告、步數與推數統計。',
      '方向鍵移動/推箱，B 復原，Select 重開本關；標題左右選關。',
      SOKOBAN_ASM
    ),
    makeGame(
      'pong',
      '乒乓 Pong',
      '先得 7 分獲勝。1P 對 CPU 或 2P 對戰，球速隨來回上升。',
      '標題上下選模式，Start/A 開始；P1 上下鍵，P2 手把2或 A/B 鍵。',
      PONG_ASM
    )
  ];

  emu.GAME_IDS = emu.GAMES.map(function (g) { return g.id; });

  emu.getGame = function (id) {
    for (var i = 0; i < emu.GAMES.length; i++) {
      if (emu.GAMES[i].id === id) return emu.GAMES[i];
    }
    return null;
  };

  // 共用函式庫原始碼（供編輯器/測試檢視）。
  emu.GAME_COMMON_ASM = COMMON_ASM;

  // 由遊戲（物件或 id）組譯並建立卡帶物件。
  // 組譯器尚未載入時回傳 null，不丟例外。
  emu.buildGameCart = function (game) {
    if (typeof game === 'string') game = emu.getGame(game);
    if (!game || !game.source) return null;
    if (typeof emu.assemble !== 'function') return null;
    if (typeof emu.cartFromAssembly !== 'function') return null;
    var asm = emu.assemble(game.source);
    if (!asm) return null;
    if (asm.errors && asm.errors.length) {
      throw new Error('組譯失敗（' + game.id + '）：' +
        asm.errors.map(function (e) {
          return typeof e === 'string' ? e : (e.message || String(e));
        }).join('; '));
    }
    return emu.cartFromAssembly(asm, {
      title: game.title,
      author: game.author || 'WhiskyBoss',
      desc: game.desc || ''
    });
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
