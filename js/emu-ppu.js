// WhiskyBoss 主機 KC-8 — PPU（圖形處理器）
// 256x240、8x8 2bpp 圖磚、32x32 可捲動圖磚地圖、64 精靈、
// 8 組 4 色色盤、掃描線特效（raster effects）、sprite0 hit / overflow。
// 記憶體映射與 IO 定義見 emu-core.js，本檔不自行更改任何數值。
// 核心不依賴 DOM：可在 Node vm 中 headless 載入（emu-core 之後）。
// 唯一的 DOM 相關功能是 createCanvasRenderer，且有 typeof document 守衛。
(function (global) {
  'use strict';
  var KOS = global.KOS = global.KOS || {};
  var emu = KOS.emu = KOS.emu || {};

  /* ============================================================
   * 常數（全部取自 emu-core，缺失時用規格預設值，方便單獨測試）
   * ============================================================ */
  var SCREEN_W = emu.SCREEN_W || 256;
  var SCREEN_H = emu.SCREEN_H || 240;
  var MAP_W = emu.MAP_W || 32;
  var MAP_H = emu.MAP_H || 32;
  var TILE_COUNT = emu.TILE_COUNT || 256;
  var TILE_BYTES = emu.TILE_BYTES || 16;
  var SPRITE_COUNT = emu.SPRITE_COUNT || 64;
  var MEM = emu.MEM || {
    PATTERN_START: 0xC000, TILEMAP_START: 0xD000, PALMAP_START: 0xD400,
    ATTRMAP_START: 0xD800, OAM_START: 0xE000, PALRAM_START: 0xE100
  };
  var IO = emu.IO || {
    PPUCTRL: 0xF000, PPUMASK: 0xF001, PPUSTATUS: 0xF002,
    SCROLLX: 0xF003, SCROLLY: 0xF004
  };
  var CTRL = emu.PPUCTRL_BITS || {
    NMI: 0x80, SPRITES: 0x40, BG: 0x20, SPRITE_8X16: 0x10,
    SCANLINE_IRQ: 0x08, BG_BANK: 0x04
  };
  var MASK = emu.PPUMASK_BITS || {
    GRAYSCALE: 0x01, EMPH_R: 0x02, EMPH_G: 0x04, EMPH_B: 0x08,
    SHOW_LEFT_BG: 0x10, SHOW_LEFT_SPR: 0x20
  };
  var STATUS = emu.STATUS_BITS || { VBLANK: 0x80, SPRITE0: 0x40, OVERFLOW: 0x20 };
  var SPR_ATTR = emu.SPR_ATTR || { PALETTE: 0x03, BEHIND: 0x20, FLIP_X: 0x40, FLIP_Y: 0x80 };
  var TILE_ATTR = emu.TILE_ATTR || { FLIP_X: 0x01, FLIP_Y: 0x02, BEHIND: 0x04, SOLID: 0x08 };

  var PATTERN = MEM.PATTERN_START;
  var TILEMAP = MEM.TILEMAP_START;
  var PALMAP = MEM.PALMAP_START;
  var ATTRMAP = MEM.ATTRMAP_START;
  var OAM = MEM.OAM_START;
  var PALRAM = MEM.PALRAM_START;
  var MAX_SPRITES_PER_LINE = 8;
  var HIDDEN_Y = 240;

  /* ============================================================
   * 小工具
   * ============================================================ */
  function clamp(v, lo, hi) {
    v = +v || 0;
    return v < lo ? lo : (v > hi ? hi : v);
  }
  function clampInt(v, lo, hi) {
    return clamp(Math.round(+v || 0), lo, hi);
  }
  function mod(n, m) {
    return ((n % m) + m) % m;
  }
  function isArrayLike(v) {
    return !!v && typeof v.length === 'number';
  }
  function assertMem(mem) {
    if (!isArrayLike(mem) || mem.length < 0x10000) {
      throw new Error('PPU 需要 64KB 記憶體（Uint8Array(65536)）');
    }
    return mem;
  }
  function assertFramebuffer(fb) {
    if (!isArrayLike(fb) || fb.length < SCREEN_W * SCREEN_H) {
      throw new Error('framebuffer 需要至少 ' + (SCREEN_W * SCREEN_H) + ' 個像素');
    }
    return fb;
  }
  function byte(v) { return v & 0xFF; }
  function tileAddr(tile) { return PATTERN + (tile & 0xFF) * TILE_BYTES; }
  function mapIndex(tx, ty) { return mod(ty, MAP_H) * MAP_W + mod(tx, MAP_W); }
  function inMap(tx, ty) { return tx >= 0 && tx < MAP_W && ty >= 0 && ty < MAP_H; }
  function masterColor(index, mask) {
    if (emu.masterColor) return emu.masterColor(index & 0x3F, mask || 0);
    var rgb = (emu.MASTER_PALETTE || [])[index & 0x3F] || 0;
    return (0xFF000000 | rgb) >>> 0;
  }
  function masterRgb(index) {
    var rgb = (emu.MASTER_PALETTE || [])[index & 0x3F] || 0;
    return { r: (rgb >> 16) & 0xFF, g: (rgb >> 8) & 0xFF, b: rgb & 0xFF, rgb: rgb };
  }
  function luminance(r, g, b) {
    return 0.299 * r + 0.587 * g + 0.114 * b;
  }
  function argbToRgb(argb) {
    return {
      a: (argb >>> 24) & 0xFF,
      r: (argb >> 16) & 0xFF,
      g: (argb >> 8) & 0xFF,
      b: argb & 0xFF
    };
  }
  function rgbToArgb(r, g, b, a) {
    return (((a == null ? 0xFF : a) & 0xFF) << 24 |
      (clampInt(r, 0, 255) << 16) |
      (clampInt(g, 0, 255) << 8) |
      clampInt(b, 0, 255)) >>> 0;
  }
  function copyBytes(src, dst, dstOffset) {
    var n = Math.min(src.length, dst.length - (dstOffset || 0));
    for (var i = 0; i < n; i++) dst[(dstOffset || 0) + i] = src[i] & 0xFF;
    return n;
  }

  /* 位元反轉表：水平翻轉圖磚列時用 */
  var BIT_REVERSE = new Uint8Array(256);
  (function buildBitReverse() {
    for (var i = 0; i < 256; i++) {
      var v = i, r = 0;
      for (var b = 0; b < 8; b++) {
        r = (r << 1) | (v & 1);
        v >>= 1;
      }
      BIT_REVERSE[i] = r;
    }
  })();

  /* 圖磚列解碼快取：key = (plane1<<8)|plane0。
   * 解碼結果只取決於這兩個 byte，與圖磚編號無關，
   * 所以 pattern 被中途改寫（掃描線 hook）也不會讀到舊資料，
   * 不需要任何失效（invalidation）邏輯。 */
  var rowCache = new Array(65536);
  function decodeRow(lo, hi) {
    var key = ((hi & 0xFF) << 8) | (lo & 0xFF);
    var row = rowCache[key];
    if (row) return row;
    row = new Uint8Array(8);
    for (var x = 0; x < 8; x++) {
      var bit = 7 - x;
      row[x] = (((hi >> bit) & 1) << 1) | ((lo >> bit) & 1);
    }
    rowCache[key] = row;
    return row;
  }
  function rowCacheSize() {
    var n = 0;
    for (var i = 0; i < rowCache.length; i++) if (rowCache[i]) n++;
    return n;
  }
  function clearRowCache() {
    rowCache = new Array(65536);
  }

  /* ============================================================
   * 圖磚像素存取（pattern table）
   * ============================================================ */
  function tilePixel(mem, tile, x, y) {
    assertMem(mem);
    x = clampInt(x, 0, 7);
    y = clampInt(y, 0, 7);
    var base = tileAddr(tile) + y;
    var bit = 7 - x;
    return (((mem[base + 8] >> bit) & 1) << 1) | ((mem[base] >> bit) & 1);
  }

  function setTilePixel(mem, tile, x, y, value) {
    assertMem(mem);
    if (x < 0 || x > 7 || y < 0 || y > 7) return false;
    value &= 3;
    var base = tileAddr(tile) + y;
    var bit = 1 << (7 - x);
    if (value & 1) mem[base] |= bit; else mem[base] &= ~bit;
    if (value & 2) mem[base + 8] |= bit; else mem[base + 8] &= ~bit;
    return true;
  }

  function getTilePixels(mem, tile) {
    assertMem(mem);
    var out = new Uint8Array(64);
    var base = tileAddr(tile);
    for (var y = 0; y < 8; y++) {
      var row = decodeRow(mem[base + y], mem[base + y + 8]);
      for (var x = 0; x < 8; x++) out[y * 8 + x] = row[x];
    }
    return out;
  }

  function setTilePixels(mem, tile, pixels) {
    assertMem(mem);
    if (!isArrayLike(pixels)) throw new Error('pixels 需要 64 個 0-3 的值');
    var base = tileAddr(tile);
    for (var y = 0; y < 8; y++) {
      var lo = 0, hi = 0;
      for (var x = 0; x < 8; x++) {
        var v = (pixels[y * 8 + x] || 0) & 3;
        var bit = 7 - x;
        if (v & 1) lo |= (1 << bit);
        if (v & 2) hi |= (1 << bit);
      }
      mem[base + y] = lo;
      mem[base + y + 8] = hi;
    }
    return tile & 0xFF;
  }

  function getTileBytes(mem, tile) {
    assertMem(mem);
    var base = tileAddr(tile);
    var out = new Uint8Array(TILE_BYTES);
    for (var i = 0; i < TILE_BYTES; i++) out[i] = mem[base + i];
    return out;
  }

  function setTileBytes(mem, tile, bytes) {
    assertMem(mem);
    copyBytes(bytes, mem, tileAddr(tile));
    return tile & 0xFF;
  }

  function clearTile(mem, tile, value) {
    var pixels = new Uint8Array(64);
    var v = (value || 0) & 3;
    for (var i = 0; i < 64; i++) pixels[i] = v;
    return setTilePixels(mem, tile, pixels);
  }

  function tileIsBlank(mem, tile) {
    assertMem(mem);
    var base = tileAddr(tile);
    for (var i = 0; i < TILE_BYTES; i++) if (mem[base + i]) return false;
    return true;
  }

  function tilePixelCounts(mem, tile) {
    var pixels = getTilePixels(mem, tile);
    var counts = [0, 0, 0, 0];
    for (var i = 0; i < 64; i++) counts[pixels[i]]++;
    return counts;
  }

  function copyTile(mem, srcTile, dstTile) {
    assertMem(mem);
    var s = tileAddr(srcTile), d = tileAddr(dstTile);
    for (var i = 0; i < TILE_BYTES; i++) mem[d + i] = mem[s + i];
    return dstTile & 0xFF;
  }

  function swapTiles(mem, a, b) {
    assertMem(mem);
    var tmp = getTileBytes(mem, a);
    setTileBytes(mem, a, getTileBytes(mem, b));
    setTileBytes(mem, b, tmp);
  }

  /* ---- 圖磚變形：翻轉 / 旋轉 / 位移 / 反色 / 換色 ---- */
  function transformTile(mem, tile, fn) {
    var src = getTilePixels(mem, tile);
    var dst = new Uint8Array(64);
    for (var y = 0; y < 8; y++) {
      for (var x = 0; x < 8; x++) {
        var p = fn(x, y, src[y * 8 + x]);
        if (p && p.x >= 0 && p.x < 8 && p.y >= 0 && p.y < 8) {
          dst[p.y * 8 + p.x] = (p.value == null ? src[y * 8 + x] : p.value) & 3;
        }
      }
    }
    setTilePixels(mem, tile, dst);
    return dst;
  }

  function flipTileX(mem, tile) {
    return transformTile(mem, tile, function (x, y) { return { x: 7 - x, y: y }; });
  }
  function flipTileY(mem, tile) {
    return transformTile(mem, tile, function (x, y) { return { x: x, y: 7 - y }; });
  }
  function rotateTile(mem, tile, turns) {
    var t = mod(turns == null ? 1 : turns, 4);
    var result = getTilePixels(mem, tile);
    for (var i = 0; i < t; i++) {
      result = transformTile(mem, tile, function (x, y) { return { x: 7 - y, y: x }; });
    }
    return result;
  }
  function shiftTile(mem, tile, dx, dy, wrap) {
    return transformTile(mem, tile, function (x, y) {
      var nx = x + dx, ny = y + dy;
      if (wrap) { nx = mod(nx, 8); ny = mod(ny, 8); }
      return { x: nx, y: ny };
    });
  }
  function invertTile(mem, tile, keepTransparent) {
    var src = getTilePixels(mem, tile);
    for (var i = 0; i < 64; i++) {
      if (keepTransparent && src[i] === 0) continue;
      src[i] = 3 - src[i];
      if (keepTransparent && src[i] === 0) src[i] = 1;
    }
    setTilePixels(mem, tile, src);
    return src;
  }
  function remapTileColors(mem, tile, map) {
    var src = getTilePixels(mem, tile);
    for (var i = 0; i < 64; i++) src[i] = (map[src[i]] || 0) & 3;
    setTilePixels(mem, tile, src);
    return src;
  }
  function outlineTile(mem, tile, outlineValue) {
    var src = getTilePixels(mem, tile);
    var dst = new Uint8Array(src);
    var v = outlineValue == null ? 1 : outlineValue & 3;
    for (var y = 0; y < 8; y++) {
      for (var x = 0; x < 8; x++) {
        if (src[y * 8 + x] !== 0) continue;
        var near = false;
        var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
        for (var d = 0; d < 4; d++) {
          var nx = x + dirs[d][0], ny = y + dirs[d][1];
          if (nx >= 0 && nx < 8 && ny >= 0 && ny < 8 && src[ny * 8 + nx] !== 0) near = true;
        }
        if (near) dst[y * 8 + x] = v;
      }
    }
    setTilePixels(mem, tile, dst);
    return dst;
  }

  /* ---- 圖磚繪圖原語（給 tile/sprite 編輯器用） ---- */
  function tileLine(mem, tile, x0, y0, x1, y1, value) {
    var dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    var sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    var err = dx + dy, guard = 0;
    while (guard++ < 64) {
      setTilePixel(mem, tile, x0, y0, value);
      if (x0 === x1 && y0 === y1) break;
      var e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }
  function tileRect(mem, tile, x, y, w, h, value, filled) {
    for (var yy = y; yy < y + h; yy++) {
      for (var xx = x; xx < x + w; xx++) {
        if (filled || xx === x || yy === y || xx === x + w - 1 || yy === y + h - 1) {
          setTilePixel(mem, tile, xx, yy, value);
        }
      }
    }
  }
  function tileEllipse(mem, tile, cx, cy, rx, ry, value, filled) {
    for (var y = 0; y < 8; y++) {
      for (var x = 0; x < 8; x++) {
        var nx = rx === 0 ? 0 : (x - cx) / rx;
        var ny = ry === 0 ? 0 : (y - cy) / ry;
        var d = nx * nx + ny * ny;
        if (filled ? d <= 1 : (d <= 1 && d >= 0.55)) {
          setTilePixel(mem, tile, x, y, value);
        }
      }
    }
  }
  function tileFloodFill(mem, tile, x, y, value) {
    if (x < 0 || x > 7 || y < 0 || y > 7) return 0;
    var target = tilePixel(mem, tile, x, y);
    value &= 3;
    if (target === value) return 0;
    var stack = [[x, y]];
    var seen = {};
    var filled = 0;
    while (stack.length) {
      var p = stack.pop();
      var key = p[1] * 8 + p[0];
      if (seen[key]) continue;
      seen[key] = true;
      if (p[0] < 0 || p[0] > 7 || p[1] < 0 || p[1] > 7) continue;
      if (tilePixel(mem, tile, p[0], p[1]) !== target) continue;
      setTilePixel(mem, tile, p[0], p[1], value);
      filled++;
      stack.push([p[0] + 1, p[1]], [p[0] - 1, p[1]], [p[0], p[1] + 1], [p[0], p[1] - 1]);
    }
    return filled;
  }

  /* Bayer 有序抖動矩陣（4x4），把連續階調量化成 0-3 */
  var BAYER4 = [
    [0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]
  ];
  function ditherValue(level, x, y) {
    // level: 0..1 連續亮度 -> 0..3，含抖動
    var scaled = clamp(level, 0, 1) * 3;
    var base = Math.floor(scaled);
    var frac = scaled - base;
    var threshold = (BAYER4[mod(y, 4)][mod(x, 4)] + 0.5) / 16;
    return clampInt(base + (frac > threshold ? 1 : 0), 0, 3);
  }
  function tileFromFunction(mem, tile, fn) {
    var pixels = new Uint8Array(64);
    for (var y = 0; y < 8; y++) {
      for (var x = 0; x < 8; x++) {
        pixels[y * 8 + x] = fn(x, y) & 3;
      }
    }
    setTilePixels(mem, tile, pixels);
    return pixels;
  }
  function gradientTile(mem, tile, direction, phase) {
    phase = phase || 0;
    return tileFromFunction(mem, tile, function (x, y) {
      var t;
      if (direction === 'x') t = x / 7;
      else if (direction === 'diag') t = (x + y) / 14;
      else if (direction === 'radial') {
        var dx = x - 3.5, dy = y - 3.5;
        t = 1 - Math.sqrt(dx * dx + dy * dy) / 5;
      } else t = y / 7;
      return ditherValue(mod(t + phase, 1), x, y);
    });
  }

  /* ---- 程序化圖磚產生器（示範場景、編輯器筆刷、遊戲地形） ---- */
  var PROCEDURAL_TILES = {
    solid: function (mem, tile, opts) {
      clearTile(mem, tile, (opts && opts.value) == null ? 3 : opts.value);
    },
    checker: function (mem, tile, opts) {
      var a = opts && opts.a != null ? opts.a : 1;
      var b = opts && opts.b != null ? opts.b : 2;
      var size = (opts && opts.size) || 2;
      tileFromFunction(mem, tile, function (x, y) {
        return ((Math.floor(x / size) + Math.floor(y / size)) % 2 === 0) ? a : b;
      });
    },
    brick: function (mem, tile) {
      tileFromFunction(mem, tile, function (x, y) {
        var row = Math.floor(y / 4);
        var offset = row % 2 === 0 ? 0 : 4;
        if (y % 4 === 3) return 1;
        if ((x + offset) % 8 === 7) return 1;
        return y % 4 === 0 ? 3 : 2;
      });
    },
    planks: function (mem, tile) {
      tileFromFunction(mem, tile, function (x, y) {
        if (y % 4 === 3) return 1;
        if ((x + (Math.floor(y / 4) % 2) * 5) % 8 === 0) return 1;
        return (x + y) % 5 === 0 ? 3 : 2;
      });
    },
    stone: function (mem, tile, opts) {
      var rng = emu.createRng ? emu.createRng((opts && opts.seed) || 12345) : null;
      var noise = [];
      for (var i = 0; i < 64; i++) noise.push(rng ? rng.float() : Math.random());
      tileFromFunction(mem, tile, function (x, y) {
        if (x === 0 || y === 0) return 3;
        if (x === 7 || y === 7) return 1;
        return noise[y * 8 + x] > 0.78 ? 3 : (noise[y * 8 + x] < 0.18 ? 1 : 2);
      });
    },
    grass: function (mem, tile, opts) {
      var rng = emu.createRng ? emu.createRng((opts && opts.seed) || 777) : null;
      tileFromFunction(mem, tile, function (x, y) {
        var r = rng ? rng.float() : Math.random();
        if (y < 2) return r > 0.35 ? 3 : 2;
        return r > 0.85 ? 3 : (r < 0.25 ? 1 : 2);
      });
    },
    water: function (mem, tile, opts) {
      var phase = (opts && opts.phase) || 0;
      tileFromFunction(mem, tile, function (x, y) {
        var wave = Math.sin((x + phase * 2) * 0.9 + y * 1.7);
        if (wave > 0.72) return 3;
        if (wave < -0.72) return 1;
        return 2;
      });
    },
    sand: function (mem, tile, opts) {
      var rng = emu.createRng ? emu.createRng((opts && opts.seed) || 4242) : null;
      tileFromFunction(mem, tile, function () {
        var r = rng ? rng.float() : Math.random();
        return r > 0.88 ? 3 : (r < 0.12 ? 1 : 2);
      });
    },
    stars: function (mem, tile, opts) {
      var rng = emu.createRng ? emu.createRng((opts && opts.seed) || 99) : null;
      clearTile(mem, tile, 0);
      var count = (opts && opts.count) || 7;
      for (var i = 0; i < count; i++) {
        var x = rng ? rng.range(8) : Math.floor(Math.random() * 8);
        var y = rng ? rng.range(8) : Math.floor(Math.random() * 8);
        setTilePixel(mem, tile, x, y, rng && rng.float() > 0.6 ? 3 : 2);
      }
    },
    cloud: function (mem, tile) {
      tileFromFunction(mem, tile, function (x, y) {
        var dx1 = x - 2.5, dy1 = y - 4;
        var dx2 = x - 5.5, dy2 = y - 3.5;
        var d = Math.min(dx1 * dx1 + dy1 * dy1 * 1.8, dx2 * dx2 + dy2 * dy2 * 1.8);
        if (d < 3.2) return y < 3 ? 3 : 2;
        if (d < 5.2) return 2;
        return 0;
      });
    },
    heart: function (mem, tile) {
      var rows = [
        '.##..##.', '########', '########', '########',
        '.######.', '..####..', '...##...', '........'
      ];
      tileFromFunction(mem, tile, function (x, y) {
        if (rows[y][x] !== '#') return 0;
        return (x === 1 && y === 1) ? 3 : 2;
      });
    },
    coin: function (mem, tile) {
      tileFromFunction(mem, tile, function (x, y) {
        var dx = x - 3.5, dy = y - 3.5;
        var d = dx * dx + dy * dy;
        if (d > 12.5) return 0;
        if (d > 8.5) return 1;
        if (x >= 3 && x <= 4 && y >= 2 && y <= 5) return 1;
        return 3;
      });
    },
    spikes: function (mem, tile) {
      tileFromFunction(mem, tile, function (x, y) {
        var local = x % 4;
        var height = [1, 4, 7, 4][local];
        if (y >= 8 - height) return local === 2 ? 3 : 2;
        return 0;
      });
    },
    door: function (mem, tile) {
      tileFromFunction(mem, tile, function (x, y) {
        if (x === 0 || x === 7 || y === 0) return 1;
        if (x === 5 && y === 4) return 3;
        return (x % 3 === 0) ? 1 : 2;
      });
    },
    window: function (mem, tile) {
      tileFromFunction(mem, tile, function (x, y) {
        if (x === 0 || x === 7 || y === 0 || y === 7) return 1;
        if (x === 3 || x === 4 || y === 3 || y === 4) return 1;
        return (x + y) % 4 === 0 ? 3 : 2;
      });
    },
    pipe: function (mem, tile) {
      tileFromFunction(mem, tile, function (x, y) {
        if (y === 0 || y === 7) return 1;
        if (x <= 1) return 3;
        if (x >= 6) return 1;
        return 2;
      });
    },
    question: function (mem, tile) {
      tileFromFunction(mem, tile, function (x, y) {
        if (x === 0 || x === 7 || y === 0 || y === 7) return 1;
        var q = ['.####.', '#....#', '....#.', '...#..', '..#...', '......', '..#...'];
        if (x >= 1 && x <= 6 && y >= 1 && y <= 6 && q[y - 1][x - 1] === '#') return 3;
        return 2;
      });
    },
    lava: function (mem, tile, opts) {
      var phase = (opts && opts.phase) || 0;
      tileFromFunction(mem, tile, function (x, y) {
        var v = Math.sin(x * 1.3 + phase) + Math.cos(y * 1.9 - phase);
        if (v > 1.15) return 3;
        if (v < -1.15) return 1;
        return 2;
      });
    },
    snow: function (mem, tile, opts) {
      var rng = emu.createRng ? emu.createRng((opts && opts.seed) || 31337) : null;
      tileFromFunction(mem, tile, function (x, y) {
        var r = rng ? rng.float() : Math.random();
        if (y > 5) return 2;
        return r > 0.8 ? 3 : 2;
      });
    },
    circuit: function (mem, tile) {
      tileFromFunction(mem, tile, function (x, y) {
        if (y === 3 && x > 0 && x < 7) return 3;
        if (x === 6 && y >= 3) return 3;
        if ((x === 1 && y === 3) || (x === 6 && y === 6)) return 2;
        if ((x + y) % 7 === 0) return 1;
        return 0;
      });
    }
  };
  function proceduralTile(mem, tile, kind, opts) {
    var fn = PROCEDURAL_TILES[kind];
    if (!fn) throw new Error('未知的程序化圖磚種類：' + kind);
    fn(mem, tile & 0xFF, opts || {});
    return tile & 0xFF;
  }
  function proceduralTileKinds() {
    return Object.keys(PROCEDURAL_TILES).sort();
  }

  /* 把一組字串圖案寫入圖磚（'.' 透明、'1'..'3' 像素值） */
  function tileFromStrings(mem, tile, rows) {
    var pixels = new Uint8Array(64);
    for (var y = 0; y < 8; y++) {
      var row = rows[y] || '';
      for (var x = 0; x < 8; x++) {
        var ch = row[x] || '.';
        pixels[y * 8 + x] = (ch >= '1' && ch <= '3') ? ch.charCodeAt(0) - 48 : 0;
      }
    }
    setTilePixels(mem, tile, pixels);
    return tile & 0xFF;
  }
  function tileToStrings(mem, tile) {
    var pixels = getTilePixels(mem, tile);
    var rows = [];
    for (var y = 0; y < 8; y++) {
      var row = '';
      for (var x = 0; x < 8; x++) {
        row += pixels[y * 8 + x] === 0 ? '.' : String(pixels[y * 8 + x]);
      }
      rows.push(row);
    }
    return rows;
  }

  /* ============================================================
   * 圖磚地圖（tilemap / palmap / attrmap）存取與操作
   * ============================================================ */
  function getTileAt(mem, tx, ty) {
    assertMem(mem);
    var idx = mapIndex(tx, ty);
    return {
      tx: mod(tx, MAP_W),
      ty: mod(ty, MAP_H),
      tile: mem[TILEMAP + idx],
      palette: mem[PALMAP + idx] & 3,
      attr: mem[ATTRMAP + idx],
      flipX: !!(mem[ATTRMAP + idx] & TILE_ATTR.FLIP_X),
      flipY: !!(mem[ATTRMAP + idx] & TILE_ATTR.FLIP_Y),
      behind: !!(mem[ATTRMAP + idx] & TILE_ATTR.BEHIND),
      solid: !!(mem[ATTRMAP + idx] & TILE_ATTR.SOLID)
    };
  }

  function setTile(mem, tx, ty, tile, palette, attr) {
    assertMem(mem);
    if (!inMap(tx, ty)) return false;
    var idx = ty * MAP_W + tx;
    mem[TILEMAP + idx] = tile & 0xFF;
    if (palette != null) mem[PALMAP + idx] = palette & 3;
    if (attr != null) mem[ATTRMAP + idx] = attr & 0xFF;
    return true;
  }

  function setTileAttr(mem, tx, ty, attr) {
    assertMem(mem);
    if (!inMap(tx, ty)) return false;
    mem[ATTRMAP + ty * MAP_W + tx] = attr & 0xFF;
    return true;
  }
  function setTilePalette(mem, tx, ty, palette) {
    assertMem(mem);
    if (!inMap(tx, ty)) return false;
    mem[PALMAP + ty * MAP_W + tx] = palette & 3;
    return true;
  }

  function clearTilemap(mem, tile, palette, attr) {
    assertMem(mem);
    for (var i = 0; i < MAP_W * MAP_H; i++) {
      mem[TILEMAP + i] = (tile || 0) & 0xFF;
      mem[PALMAP + i] = (palette || 0) & 3;
      mem[ATTRMAP + i] = (attr || 0) & 0xFF;
    }
  }

  function fillTileRect(mem, tx, ty, w, h, tile, palette, attr) {
    var count = 0;
    for (var y = ty; y < ty + h; y++) {
      for (var x = tx; x < tx + w; x++) {
        if (setTile(mem, x, y, tile, palette, attr)) count++;
      }
    }
    return count;
  }

  function tileRectBorder(mem, tx, ty, w, h, tile, palette, attr) {
    var count = 0;
    for (var y = ty; y < ty + h; y++) {
      for (var x = tx; x < tx + w; x++) {
        if (x === tx || y === ty || x === tx + w - 1 || y === ty + h - 1) {
          if (setTile(mem, x, y, tile, palette, attr)) count++;
        }
      }
    }
    return count;
  }

  function blitTiles(mem, tx, ty, rows2d, palette, attr) {
    assertMem(mem);
    if (!Array.isArray(rows2d)) throw new Error('rows2d 需要二維陣列');
    var written = 0;
    for (var y = 0; y < rows2d.length; y++) {
      var row = rows2d[y] || [];
      for (var x = 0; x < row.length; x++) {
        var cell = row[x];
        if (cell == null || cell < 0) continue;
        var pal = palette, at = attr, tile = cell;
        if (typeof cell === 'object') {
          tile = cell.tile;
          if (cell.palette != null) pal = cell.palette;
          if (cell.attr != null) at = cell.attr;
        }
        if (setTile(mem, tx + x, ty + y, tile, pal, at)) written++;
      }
    }
    return written;
  }

  function copyTileRegion(mem, tx, ty, w, h) {
    assertMem(mem);
    var region = { w: w, h: h, tiles: [], palettes: [], attrs: [] };
    for (var y = 0; y < h; y++) {
      var tRow = [], pRow = [], aRow = [];
      for (var x = 0; x < w; x++) {
        var cell = getTileAt(mem, tx + x, ty + y);
        tRow.push(cell.tile);
        pRow.push(cell.palette);
        aRow.push(cell.attr);
      }
      region.tiles.push(tRow);
      region.palettes.push(pRow);
      region.attrs.push(aRow);
    }
    return region;
  }

  function pasteTileRegion(mem, tx, ty, region, opts) {
    assertMem(mem);
    opts = opts || {};
    var written = 0;
    for (var y = 0; y < region.h; y++) {
      for (var x = 0; x < region.w; x++) {
        var sx = opts.flipX ? region.w - 1 - x : x;
        var sy = opts.flipY ? region.h - 1 - y : y;
        var tile = region.tiles[sy][sx];
        if (opts.skipTile != null && tile === opts.skipTile) continue;
        var attr = region.attrs[sy][sx];
        if (opts.flipX) attr ^= TILE_ATTR.FLIP_X;
        if (opts.flipY) attr ^= TILE_ATTR.FLIP_Y;
        if (setTile(mem, tx + x, ty + y, tile, region.palettes[sy][sx], attr)) written++;
      }
    }
    return written;
  }

  function scrollTilemapRegion(mem, tx, ty, w, h, dx, dy, wrap) {
    var region = copyTileRegion(mem, tx, ty, w, h);
    var moved = { w: w, h: h, tiles: [], palettes: [], attrs: [] };
    for (var y = 0; y < h; y++) {
      var tRow = [], pRow = [], aRow = [];
      for (var x = 0; x < w; x++) {
        var sx = x - dx, sy = y - dy;
        if (wrap) { sx = mod(sx, w); sy = mod(sy, h); }
        if (sx < 0 || sx >= w || sy < 0 || sy >= h) {
          tRow.push(0); pRow.push(0); aRow.push(0);
        } else {
          tRow.push(region.tiles[sy][sx]);
          pRow.push(region.palettes[sy][sx]);
          aRow.push(region.attrs[sy][sx]);
        }
      }
      moved.tiles.push(tRow);
      moved.palettes.push(pRow);
      moved.attrs.push(aRow);
    }
    return pasteTileRegion(mem, tx, ty, moved);
  }

  function floodFillTilemap(mem, tx, ty, tile, palette, attr) {
    assertMem(mem);
    if (!inMap(tx, ty)) return 0;
    var target = getTileAt(mem, tx, ty).tile;
    if (target === (tile & 0xFF)) return 0;
    var stack = [[tx, ty]];
    var seen = new Uint8Array(MAP_W * MAP_H);
    var filled = 0;
    while (stack.length) {
      var p = stack.pop();
      var x = p[0], y = p[1];
      if (!inMap(x, y)) continue;
      var idx = y * MAP_W + x;
      if (seen[idx]) continue;
      seen[idx] = 1;
      if (mem[TILEMAP + idx] !== target) continue;
      setTile(mem, x, y, tile, palette, attr);
      filled++;
      stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }
    return filled;
  }

  function patternFillTilemap(mem, tx, ty, w, h, patternRows, palette) {
    if (!patternRows.length || !patternRows[0].length) return 0;
    var written = 0;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var tile = patternRows[mod(y, patternRows.length)][mod(x, patternRows[0].length)];
        if (setTile(mem, tx + x, ty + y, tile, palette)) written++;
      }
    }
    return written;
  }

  function replaceTileEverywhere(mem, fromTile, toTile) {
    assertMem(mem);
    var count = 0;
    for (var i = 0; i < MAP_W * MAP_H; i++) {
      if (mem[TILEMAP + i] === (fromTile & 0xFF)) {
        mem[TILEMAP + i] = toTile & 0xFF;
        count++;
      }
    }
    return count;
  }

  /* 自動圖磚（autotile）：依上下左右鄰居是否同類，選 16 種邊緣變體。
   * baseTile 起連續 16 張圖磚，索引 bit0=上 bit1=右 bit2=下 bit3=左
   * 表示該方向有同類鄰居。編輯器畫地形時非常好用。 */
  function autotileMask(mem, tx, ty, isSame) {
    var mask = 0;
    if (isSame(tx, ty - 1)) mask |= 1;
    if (isSame(tx + 1, ty)) mask |= 2;
    if (isSame(tx, ty + 1)) mask |= 4;
    if (isSame(tx - 1, ty)) mask |= 8;
    return mask;
  }
  function applyAutotile(mem, opts) {
    assertMem(mem);
    opts = opts || {};
    var baseTile = opts.baseTile || 0;
    var palette = opts.palette || 0;
    var solid = opts.solid !== false;
    var isSolidCell = opts.isSolid || function (tx, ty) {
      if (!inMap(tx, ty)) return true;
      return !!(mem[ATTRMAP + ty * MAP_W + tx] & TILE_ATTR.SOLID);
    };
    var changed = 0;
    var masks = new Uint8Array(MAP_W * MAP_H);
    var x, y;
    for (y = 0; y < MAP_H; y++) {
      for (x = 0; x < MAP_W; x++) {
        if (isSolidCell(x, y)) masks[y * MAP_W + x] = autotileMask(mem, x, y, isSolidCell);
      }
    }
    for (y = 0; y < MAP_H; y++) {
      for (x = 0; x < MAP_W; x++) {
        if (!isSolidCell(x, y)) continue;
        var attr = solid ? TILE_ATTR.SOLID : 0;
        setTile(mem, x, y, (baseTile + masks[y * MAP_W + x]) & 0xFF, palette, attr);
        changed++;
      }
    }
    return changed;
  }
  function generateAutotileSet(mem, baseTile, kind, opts) {
    // 依鄰居遮罩產生 16 張帶邊緣高光的地形圖磚
    for (var mask = 0; mask < 16; mask++) {
      var tile = (baseTile + mask) & 0xFF;
      if (kind && PROCEDURAL_TILES[kind]) proceduralTile(mem, tile, kind, opts);
      else clearTile(mem, tile, 2);
      (function (m, t) {
        for (var i = 0; i < 8; i++) {
          if (!(m & 1)) setTilePixel(mem, t, i, 0, 3);
          if (!(m & 4)) setTilePixel(mem, t, i, 7, 1);
          if (!(m & 8)) setTilePixel(mem, t, 0, i, 3);
          if (!(m & 2)) setTilePixel(mem, t, 7, i, 1);
        }
      })(mask, tile);
    }
    return baseTile & 0xFF;
  }

  /* 碰撞查詢：像素座標 -> 是否實心（考慮捲動環繞） */
  function tileAtPixel(mem, px, py) {
    return getTileAt(mem, Math.floor(mod(px, 256) / 8), Math.floor(mod(py, 256) / 8));
  }
  function solidAtPixel(mem, px, py) {
    return tileAtPixel(mem, px, py).solid;
  }
  function solidRect(mem, px, py, w, h) {
    var points = [
      [px, py], [px + w - 1, py], [px, py + h - 1], [px + w - 1, py + h - 1],
      [px + Math.floor(w / 2), py], [px + Math.floor(w / 2), py + h - 1]
    ];
    for (var i = 0; i < points.length; i++) {
      if (solidAtPixel(mem, points[i][0], points[i][1])) return true;
    }
    return false;
  }
  function collisionMap(mem) {
    assertMem(mem);
    var rows = [];
    for (var y = 0; y < MAP_H; y++) {
      var row = '';
      for (var x = 0; x < MAP_W; x++) {
        row += (mem[ATTRMAP + y * MAP_W + x] & TILE_ATTR.SOLID) ? '#' : '.';
      }
      rows.push(row);
    }
    return rows;
  }

  /* ============================================================
   * 文字與視窗（tilemap 層級）
   * 字型慣例：emu.installFont 把 ASCII 32-127 放進 tile 32-127，
   * emu.writeText 以 tile = baseTile + ASCII 碼寫入。
   * ============================================================ */
  function drawText(mem, tx, ty, text, palette, opts) {
    assertMem(mem);
    opts = opts || {};
    text = String(text == null ? '' : text);
    if (emu.writeText) {
      emu.writeText(mem, tx, ty, text, {
        baseTile: opts.baseTile || 0,
        palette: palette || 0
      });
    } else {
      for (var i = 0; i < text.length; i++) {
        setTile(mem, tx + i, ty, (opts.baseTile || 0) + text.charCodeAt(i), palette || 0);
      }
    }
    if (opts.attr != null) {
      for (var j = 0; j < text.length; j++) setTileAttr(mem, tx + j, ty, opts.attr);
    }
    return text.length;
  }

  function drawTextCentered(mem, ty, text, palette, opts) {
    var tx = Math.max(0, Math.floor((MAP_W - String(text).length) / 2));
    return drawText(mem, tx, ty, text, palette, opts);
  }

  function drawTextRight(mem, ty, text, palette, opts) {
    var tx = Math.max(0, MAP_W - String(text).length);
    return drawText(mem, tx, ty, text, palette, opts);
  }

  function wrapText(text, width) {
    var words = String(text).split(/\s+/).filter(Boolean);
    var lines = [];
    var line = '';
    words.forEach(function (word) {
      while (word.length > width) {
        if (line) { lines.push(line); line = ''; }
        lines.push(word.slice(0, width));
        word = word.slice(width);
      }
      if (!line) line = word;
      else if (line.length + 1 + word.length <= width) line += ' ' + word;
      else { lines.push(line); line = word; }
    });
    if (line) lines.push(line);
    return lines;
  }

  function drawTextWrap(mem, tx, ty, text, width, palette, opts) {
    opts = opts || {};
    var lines = wrapText(text, width || (MAP_W - tx));
    var maxLines = opts.maxLines || lines.length;
    for (var i = 0; i < Math.min(lines.length, maxLines); i++) {
      drawText(mem, tx, ty + i, lines[i], palette, opts);
    }
    return Math.min(lines.length, maxLines);
  }

  function drawNumber(mem, tx, ty, value, digits, palette, opts) {
    var s = String(Math.floor(Math.abs(value)));
    if (digits) {
      while (s.length < digits) s = '0' + s;
    }
    if (value < 0) s = '-' + s;
    drawText(mem, tx, ty, s, palette, opts);
    return s;
  }

  function drawHex(mem, tx, ty, value, digits, palette, opts) {
    var s = (value >>> 0).toString(16).toUpperCase();
    digits = digits || 2;
    while (s.length < digits) s = '0' + s;
    drawText(mem, tx, ty, s, palette, opts);
    return s;
  }

  function drawScore(mem, tx, ty, label, value, palette, opts) {
    var text = label + ' ' + value;
    drawText(mem, tx, ty, text, palette, opts);
    return text;
  }

  /* 九宮格視窗框：tileset 可為
   * {tl,t,tr,l,c,r,bl,b,br} 或陣列 [tl,t,tr,l,c,r,bl,b,br]，
   * 也可只給單一 tile 編號（全部同磚）。 */
  function normalizeTileset(tileset) {
    if (typeof tileset === 'number') {
      return {
        tl: tileset, t: tileset, tr: tileset,
        l: tileset, c: tileset, r: tileset,
        bl: tileset, b: tileset, br: tileset
      };
    }
    if (Array.isArray(tileset)) {
      return {
        tl: tileset[0], t: tileset[1], tr: tileset[2],
        l: tileset[3], c: tileset[4], r: tileset[5],
        bl: tileset[6], b: tileset[7], br: tileset[8]
      };
    }
    tileset = tileset || {};
    var c = tileset.c == null ? 0 : tileset.c;
    return {
      tl: tileset.tl == null ? c : tileset.tl,
      t: tileset.t == null ? c : tileset.t,
      tr: tileset.tr == null ? c : tileset.tr,
      l: tileset.l == null ? c : tileset.l,
      c: c,
      r: tileset.r == null ? c : tileset.r,
      bl: tileset.bl == null ? c : tileset.bl,
      b: tileset.b == null ? c : tileset.b,
      br: tileset.br == null ? c : tileset.br
    };
  }

  function drawBox(mem, tx, ty, w, h, tileset, palette, opts) {
    assertMem(mem);
    opts = opts || {};
    if (w < 2 || h < 2) return 0;
    var ts = normalizeTileset(tileset);
    var written = 0;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var tile;
        var top = y === 0, bottom = y === h - 1;
        var left = x === 0, right = x === w - 1;
        if (top && left) tile = ts.tl;
        else if (top && right) tile = ts.tr;
        else if (bottom && left) tile = ts.bl;
        else if (bottom && right) tile = ts.br;
        else if (top) tile = ts.t;
        else if (bottom) tile = ts.b;
        else if (left) tile = ts.l;
        else if (right) tile = ts.r;
        else tile = ts.c;
        if (tile == null || tile < 0) continue;
        if (!top && !bottom && !left && !right && opts.hollow) continue;
        if (setTile(mem, tx + x, ty + y, tile, palette || 0, opts.attr)) written++;
      }
    }
    if (opts.title) {
      drawText(mem, tx + 2, ty, ' ' + opts.title + ' ', palette || 0, opts);
    }
    return written;
  }

  /* 產生一組視窗框圖磚（寫入 pattern），回傳 tileset 物件 */
  function makeBoxTileset(mem, baseTile) {
    var defs = {
      tl: ['33333333', '32222222', '32111111', '321.....', '321.....', '321.....', '321.....', '321.....'],
      t: ['33333333', '22222222', '11111111', '........', '........', '........', '........', '........'],
      tr: ['33333333', '22222223', '11111123', '.....123', '.....123', '.....123', '.....123', '.....123'],
      l: ['321.....', '321.....', '321.....', '321.....', '321.....', '321.....', '321.....', '321.....'],
      c: ['........', '........', '........', '........', '........', '........', '........', '........'],
      r: ['.....123', '.....123', '.....123', '.....123', '.....123', '.....123', '.....123', '.....123'],
      bl: ['321.....', '321.....', '321.....', '321.....', '321.....', '321.....', '32222222', '33333333'],
      b: ['........', '........', '........', '........', '........', '........', '22222222', '33333333'],
      br: ['.....123', '.....123', '.....123', '.....123', '.....123', '.....123', '22222223', '33333333']
    };
    var keys = ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'];
    var tileset = {};
    keys.forEach(function (key, i) {
      var tile = (baseTile + i) & 0xFF;
      tileFromStrings(mem, tile, defs[key]);
      tileset[key] = tile;
    });
    return tileset;
  }

  /* 進度條（tilemap）：full/empty 圖磚各一，寬度以圖磚計 */
  function drawBar(mem, tx, ty, widthTiles, fraction, tiles, palette) {
    tiles = tiles || {};
    var full = tiles.full == null ? 0xDB : tiles.full;
    var empty = tiles.empty == null ? 0xB0 : tiles.empty;
    var filled = Math.round(clamp(fraction, 0, 1) * widthTiles);
    for (var i = 0; i < widthTiles; i++) {
      setTile(mem, tx + i, ty, i < filled ? full : empty, palette || 0);
    }
    return filled;
  }

  /* ============================================================
   * 精靈（OAM）存取與操作
   * OAM 每精靈 4 bytes：[y, x, tile, attr]；y>=240 不顯示。
   * attr bit0-1 色盤、bit5 背景之後、bit6 水平翻轉、bit7 垂直翻轉。
   * ============================================================ */
  function getSprite(mem, i) {
    assertMem(mem);
    i = mod(i, SPRITE_COUNT);
    var base = OAM + i * 4;
    var attr = mem[base + 3];
    return {
      index: i,
      y: mem[base],
      x: mem[base + 1],
      tile: mem[base + 2],
      attr: attr,
      palette: attr & SPR_ATTR.PALETTE,
      behind: !!(attr & SPR_ATTR.BEHIND),
      flipX: !!(attr & SPR_ATTR.FLIP_X),
      flipY: !!(attr & SPR_ATTR.FLIP_Y),
      visible: mem[base] < HIDDEN_Y
    };
  }

  function setSprite(mem, i, x, y, tile, attr) {
    assertMem(mem);
    if (i < 0 || i >= SPRITE_COUNT) return false;
    var base = OAM + i * 4;
    mem[base] = byte(y);
    mem[base + 1] = byte(x);
    mem[base + 2] = byte(tile);
    mem[base + 3] = byte(attr || 0);
    return true;
  }

  function hideSprite(mem, i) {
    assertMem(mem);
    if (i < 0 || i >= SPRITE_COUNT) return false;
    mem[OAM + i * 4] = 0xFF;
    return true;
  }

  function hideAllSprites(mem) {
    assertMem(mem);
    for (var i = 0; i < SPRITE_COUNT; i++) mem[OAM + i * 4] = 0xFF;
  }

  function moveSprite(mem, i, dx, dy) {
    var spr = getSprite(mem, i);
    return setSprite(mem, i, byte(spr.x + dx), byte(spr.y + dy), spr.tile, spr.attr);
  }

  function setSpritePosition(mem, i, x, y) {
    var spr = getSprite(mem, i);
    return setSprite(mem, i, x, y, spr.tile, spr.attr);
  }

  function findFreeSprite(mem, startAt) {
    assertMem(mem);
    for (var n = 0; n < SPRITE_COUNT; n++) {
      var i = mod((startAt || 0) + n, SPRITE_COUNT);
      if (mem[OAM + i * 4] >= HIDDEN_Y) return i;
    }
    return -1;
  }

  function countVisibleSprites(mem) {
    assertMem(mem);
    var count = 0;
    for (var i = 0; i < SPRITE_COUNT; i++) {
      if (mem[OAM + i * 4] < HIDDEN_Y) count++;
    }
    return count;
  }

  function spriteHeight(mem) {
    assertMem(mem);
    return (mem[IO.PPUCTRL] & CTRL.SPRITE_8X16) ? 16 : 8;
  }

  /* 某一掃描線上的精靈評估（與渲染器相同的規則）：
   * 依 OAM 順序取前 8 個與該線相交的精靈，超過則 overflow。 */
  function evaluateScanlineSprites(mem, y, heightOverride) {
    assertMem(mem);
    var height = heightOverride || spriteHeight(mem);
    var found = [];
    var overflow = false;
    for (var i = 0; i < SPRITE_COUNT; i++) {
      var sprY = mem[OAM + i * 4];
      if (sprY >= HIDDEN_Y) continue;
      if (y < sprY || y >= sprY + height) continue;
      if (found.length >= MAX_SPRITES_PER_LINE) {
        overflow = true;
        break;
      }
      found.push(i);
    }
    return { sprites: found, overflow: overflow, height: height };
  }

  function spritesPerScanline(mem) {
    assertMem(mem);
    var height = spriteHeight(mem);
    var counts = new Uint8Array(SCREEN_H);
    for (var i = 0; i < SPRITE_COUNT; i++) {
      var sprY = mem[OAM + i * 4];
      if (sprY >= HIDDEN_Y) continue;
      for (var y = sprY; y < Math.min(SCREEN_H, sprY + height); y++) counts[y]++;
    }
    return counts;
  }

  function overflowScanlines(mem) {
    var counts = spritesPerScanline(mem);
    var lines = [];
    for (var y = 0; y < SCREEN_H; y++) {
      if (counts[y] > MAX_SPRITES_PER_LINE) lines.push(y);
    }
    return lines;
  }

  /* 精靈閃爍輪替：把 OAM 順序每幀輪轉，讓 overflow 時
   * 被丟棄的精靈輪流不同（經典 8-bit 閃爍技巧）。 */
  function rotateOam(mem, amount) {
    assertMem(mem);
    amount = mod(amount == null ? 1 : amount, SPRITE_COUNT);
    if (!amount) return;
    var copy = new Uint8Array(SPRITE_COUNT * 4);
    for (var i = 0; i < copy.length; i++) copy[i] = mem[OAM + i];
    for (var s = 0; s < SPRITE_COUNT; s++) {
      var src = mod(s + amount, SPRITE_COUNT) * 4;
      for (var b = 0; b < 4; b++) mem[OAM + s * 4 + b] = copy[src + b];
    }
  }

  /* ---- Metasprite：多個 8x8 精靈拼成大角色 ---- */
  function defineMetasprite(parts) {
    // parts: [{dx, dy, tile, attr}, ...]，回傳正規化定義（含包圍盒）
    var normalized = (parts || []).map(function (p) {
      return {
        dx: p.dx || 0, dy: p.dy || 0,
        tile: (p.tile || 0) & 0xFF, attr: (p.attr || 0) & 0xFF
      };
    });
    var minX = 0, minY = 0, maxX = 8, maxY = 8;
    normalized.forEach(function (p) {
      minX = Math.min(minX, p.dx);
      minY = Math.min(minY, p.dy);
      maxX = Math.max(maxX, p.dx + 8);
      maxY = Math.max(maxY, p.dy + 8);
    });
    return {
      parts: normalized,
      width: maxX - minX,
      height: maxY - minY,
      minX: minX,
      minY: minY
    };
  }

  function metaspriteFromGrid(tileRows, palette) {
    // tileRows: 二維 tile 編號（-1 表示空格），拼成 metasprite
    var parts = [];
    for (var y = 0; y < tileRows.length; y++) {
      for (var x = 0; x < tileRows[y].length; x++) {
        var tile = tileRows[y][x];
        if (tile == null || tile < 0) continue;
        parts.push({ dx: x * 8, dy: y * 8, tile: tile, attr: (palette || 0) & 3 });
      }
    }
    return defineMetasprite(parts);
  }

  function drawMetasprite(mem, startIndex, x, y, metasprite, opts) {
    assertMem(mem);
    opts = opts || {};
    var written = 0;
    var parts = metasprite.parts || metasprite;
    for (var i = 0; i < parts.length; i++) {
      var index = startIndex + i;
      if (index >= SPRITE_COUNT) break;
      var part = parts[i];
      var dx = part.dx, dy = part.dy;
      var attr = part.attr;
      if (opts.flipX) {
        dx = (metasprite.width || 8) - 8 - dx;
        attr ^= SPR_ATTR.FLIP_X;
      }
      if (opts.flipY) {
        dy = (metasprite.height || 8) - 8 - dy;
        attr ^= SPR_ATTR.FLIP_Y;
      }
      if (opts.palette != null) {
        attr = (attr & ~SPR_ATTR.PALETTE) | (opts.palette & 3);
      }
      if (opts.behind) attr |= SPR_ATTR.BEHIND;
      var sx = x + dx, sy = y + dy;
      if (sy < 0 || sy >= HIDDEN_Y || sx < -7 || sx > 255) {
        hideSprite(mem, index);
        continue;
      }
      setSprite(mem, index, byte(sx), byte(sy), part.tile, attr);
      written++;
    }
    return written;
  }

  /* ---- 精靈動畫控制器 ---- */
  function createAnimator(frames, opts) {
    opts = opts || {};
    var animator = {
      frames: frames.slice(),
      frameDuration: opts.frameDuration || 6,
      mode: opts.mode || 'loop', // loop | once | pingpong
      index: 0,
      timer: 0,
      direction: 1,
      finished: false,
      playing: true,
      update: function (ticks) {
        if (!this.playing || this.finished || this.frames.length < 2) return this.current();
        this.timer += ticks == null ? 1 : ticks;
        while (this.timer >= this.frameDuration) {
          this.timer -= this.frameDuration;
          this.advance();
          if (this.finished) break;
        }
        return this.current();
      },
      advance: function () {
        if (this.mode === 'pingpong') {
          this.index += this.direction;
          if (this.index >= this.frames.length - 1) {
            this.index = this.frames.length - 1;
            this.direction = -1;
          } else if (this.index <= 0) {
            this.index = 0;
            this.direction = 1;
          }
        } else if (this.mode === 'once') {
          if (this.index < this.frames.length - 1) this.index++;
          else this.finished = true;
        } else {
          this.index = (this.index + 1) % this.frames.length;
        }
        return this.current();
      },
      current: function () { return this.frames[this.index]; },
      reset: function () {
        this.index = 0;
        this.timer = 0;
        this.direction = 1;
        this.finished = false;
        this.playing = true;
      },
      setFrames: function (newFrames) {
        this.frames = newFrames.slice();
        this.reset();
      },
      applyToSprite: function (mem, spriteIndex) {
        var spr = getSprite(mem, spriteIndex);
        setSprite(mem, spriteIndex, spr.x, spr.y, this.current(), spr.attr);
      }
    };
    return animator;
  }

  /* ---- 精靈碰撞 ---- */
  function spritesOverlap(mem, a, b, heightOverride) {
    var sa = getSprite(mem, a), sb = getSprite(mem, b);
    if (!sa.visible || !sb.visible) return false;
    var h = heightOverride || spriteHeight(mem);
    return sa.x < sb.x + 8 && sb.x < sa.x + 8 &&
      sa.y < sb.y + h && sb.y < sa.y + h;
  }

  function spritePixelAt(mem, spriteIndex, px, py, heightOverride) {
    var spr = getSprite(mem, spriteIndex);
    if (!spr.visible) return 0;
    var height = heightOverride || spriteHeight(mem);
    var localX = px - spr.x;
    var localY = py - spr.y;
    if (localX < 0 || localX > 7 || localY < 0 || localY >= height) return 0;
    var tile = spr.tile;
    var rowInTile = localY;
    if (height === 16) {
      var half = localY >= 8 ? 1 : 0;
      if (spr.flipY) half = 1 - half;
      tile = (spr.tile & 0xFE) + half;
      rowInTile = localY % 8;
    }
    var sampleX = spr.flipX ? 7 - localX : localX;
    var sampleY = spr.flipY ? 7 - rowInTile : rowInTile;
    return tilePixel(mem, tile, sampleX, sampleY);
  }

  function spritesPixelCollide(mem, a, b, heightOverride) {
    var sa = getSprite(mem, a), sb = getSprite(mem, b);
    if (!spritesOverlap(mem, a, b, heightOverride)) return false;
    var height = heightOverride || spriteHeight(mem);
    var x0 = Math.max(sa.x, sb.x), x1 = Math.min(sa.x + 8, sb.x + 8);
    var y0 = Math.max(sa.y, sb.y), y1 = Math.min(sa.y + height, sb.y + height);
    for (var y = y0; y < y1; y++) {
      for (var x = x0; x < x1; x++) {
        if (spritePixelAt(mem, a, x, y, height) !== 0 &&
            spritePixelAt(mem, b, x, y, height) !== 0) {
          return true;
        }
      }
    }
    return false;
  }

  function spriteHitsSolid(mem, spriteIndex, scrollX, scrollY) {
    var spr = getSprite(mem, spriteIndex);
    if (!spr.visible) return false;
    var height = spriteHeight(mem);
    var points = [
      [spr.x, spr.y], [spr.x + 7, spr.y],
      [spr.x, spr.y + height - 1], [spr.x + 7, spr.y + height - 1]
    ];
    for (var i = 0; i < points.length; i++) {
      if (solidAtPixel(mem, points[i][0] + (scrollX || 0), points[i][1] + (scrollY || 0))) {
        return true;
      }
    }
    return false;
  }

  /* ============================================================
   * 色盤（palram）工具
   * palram 32 entries：0-15 背景 4 組、16-31 精靈 4 組，
   * 值為主色盤索引 0-63。每組第 0 色透明，底色 = palram[0]。
   * ============================================================ */
  function getPaletteEntry(mem, index) {
    assertMem(mem);
    return mem[PALRAM + (index & 31)] & 0x3F;
  }
  function setPaletteEntry(mem, index, masterIndex) {
    assertMem(mem);
    mem[PALRAM + (index & 31)] = masterIndex & 0x3F;
  }
  function getPalette(mem, paletteIndex, isSprite) {
    assertMem(mem);
    var base = PALRAM + (isSprite ? 16 : 0) + (paletteIndex & 3) * 4;
    return [mem[base] & 0x3F, mem[base + 1] & 0x3F, mem[base + 2] & 0x3F, mem[base + 3] & 0x3F];
  }
  function setPalette(mem, paletteIndex, colors, isSprite) {
    assertMem(mem);
    var base = PALRAM + (isSprite ? 16 : 0) + (paletteIndex & 3) * 4;
    for (var i = 0; i < 4; i++) {
      if (colors[i] != null) mem[base + i] = colors[i] & 0x3F;
    }
  }
  function getAllPalettes(mem) {
    assertMem(mem);
    var out = [];
    for (var i = 0; i < 32; i++) out.push(mem[PALRAM + i] & 0x3F);
    return out;
  }
  function setAllPalettes(mem, colors) {
    assertMem(mem);
    for (var i = 0; i < Math.min(32, colors.length); i++) {
      mem[PALRAM + i] = colors[i] & 0x3F;
    }
  }
  function loadDefaultPalettes(mem) {
    var defaults = emu.DEFAULT_PALRAM || [
      0x0F, 0x00, 0x10, 0x30, 0x0F, 0x01, 0x11, 0x21,
      0x0F, 0x06, 0x16, 0x27, 0x0F, 0x09, 0x19, 0x2A,
      0x0F, 0x16, 0x27, 0x30, 0x0F, 0x11, 0x21, 0x30,
      0x0F, 0x19, 0x2A, 0x30, 0x0F, 0x14, 0x24, 0x30
    ];
    setAllPalettes(mem, defaults);
    return defaults.slice();
  }
  function backdropIndex(mem) {
    assertMem(mem);
    return mem[PALRAM] & 0x3F;
  }
  function setBackdrop(mem, masterIndex) {
    assertMem(mem);
    mem[PALRAM] = masterIndex & 0x3F;
    // 同步其他組的第 0 色，維持「透明色一致」的慣例
    [4, 8, 12, 16, 20, 24, 28].forEach(function (i) {
      mem[PALRAM + i] = masterIndex & 0x3F;
    });
  }

  /* 由 RGB 找最接近的主色盤索引（加權距離，接近人眼感知） */
  function nearestMasterColor(r, g, b) {
    var best = 0, bestDist = Infinity;
    for (var i = 0; i < 64; i++) {
      var c = masterRgb(i);
      var dr = c.r - r, dg = c.g - g, db = c.b - b;
      var dist = dr * dr * 0.30 + dg * dg * 0.59 + db * db * 0.11;
      // 主色盤有重複色（多個黑、兩個白）：同距離時偏好正規索引
      // 0x0F（黑）與 0x30（白），讓淡入淡出結果穩定。
      var canonical = (i === 0x0F || i === 0x30);
      if (dist < bestDist || (dist === bestDist && canonical)) {
        bestDist = dist;
        best = i;
      }
    }
    return best;
  }
  function colorDistance(indexA, indexB) {
    var a = masterRgb(indexA), b = masterRgb(indexB);
    var dr = a.r - b.r, dg = a.g - b.g, db = a.b - b.b;
    return Math.sqrt(dr * dr * 0.30 + dg * dg * 0.59 + db * db * 0.11);
  }
  function blendMasterColors(indexA, indexB, t) {
    var a = masterRgb(indexA), b = masterRgb(indexB);
    t = clamp(t, 0, 1);
    return nearestMasterColor(
      a.r + (b.r - a.r) * t,
      a.g + (b.g - a.g) * t,
      a.b + (b.b - a.b) * t
    );
  }
  function shiftBrightness(index, steps) {
    // 主色盤每 16 色一列、明度分層：同色相換列即變亮/變暗
    var column = index & 0x0F;
    var row = (index >> 4) & 3;
    row = clampInt(row + steps, 0, 3);
    var result = row * 16 + column;
    // 黑色欄（0x0D-0x0F 等）保持黑
    if (masterRgb(result).rgb === 0 && column >= 0x0D) return 0x0F;
    return result;
  }
  function grayscaleMasterIndex(index) {
    var c = masterRgb(index);
    var gray = Math.round(luminance(c.r, c.g, c.b));
    return nearestMasterColor(gray, gray, gray);
  }

  /* 色盤淡入淡出：把目前 palram 朝目標（或黑色）插值。
   * 回傳控制器，遊戲每幀呼叫 step() 即可。 */
  function createPaletteFader(mem, targetPalettes, durationFrames) {
    assertMem(mem);
    var start = getAllPalettes(mem);
    var target = targetPalettes.slice(0, 32);
    while (target.length < 32) target.push(start[target.length]);
    var duration = Math.max(1, durationFrames || 30);
    var frame = 0;
    return {
      step: function () {
        frame++;
        var t = clamp(frame / duration, 0, 1);
        for (var i = 0; i < 32; i++) {
          mem[PALRAM + i] = blendMasterColors(start[i], target[i], t);
        }
        return t >= 1;
      },
      progress: function () { return clamp(frame / duration, 0, 1); },
      done: function () { return frame >= duration; },
      finish: function () {
        frame = duration;
        setAllPalettes(mem, target);
      }
    };
  }
  function fadeToBlack(mem, durationFrames) {
    var black = [];
    for (var i = 0; i < 32; i++) black.push(0x0F);
    return createPaletteFader(mem, black, durationFrames);
  }
  function fadeFromBlack(mem, targetPalettes, durationFrames) {
    var black = [];
    for (var i = 0; i < 32; i++) black.push(0x0F);
    setAllPalettes(mem, black);
    return createPaletteFader(mem, targetPalettes, durationFrames);
  }
  function flashPalette(mem, masterIndex, frames) {
    // 受擊閃白等效果：暫時把所有非底色換成同一色，之後還原
    var saved = getAllPalettes(mem);
    for (var i = 1; i < 32; i++) {
      if (i % 4 !== 0) mem[PALRAM + i] = masterIndex & 0x3F;
    }
    var remaining = frames || 4;
    return {
      step: function () {
        remaining--;
        if (remaining <= 0) {
          setAllPalettes(mem, saved);
          return true;
        }
        return false;
      }
    };
  }

  /* 色盤循環動畫（瀑布、熔岩流動等經典技巧） */
  function cyclePalette(mem, paletteIndex, isSprite, positions) {
    assertMem(mem);
    positions = positions || [1, 2, 3];
    var base = PALRAM + (isSprite ? 16 : 0) + (paletteIndex & 3) * 4;
    var values = positions.map(function (p) { return mem[base + (p & 3)]; });
    positions.forEach(function (p, i) {
      mem[base + (p & 3)] = values[mod(i - 1, values.length)];
    });
  }
  function createPaletteCycler(mem, paletteIndex, isSprite, intervalFrames, positions) {
    var timer = 0;
    var interval = Math.max(1, intervalFrames || 8);
    return {
      update: function (ticks) {
        timer += ticks == null ? 1 : ticks;
        var cycles = 0;
        while (timer >= interval) {
          timer -= interval;
          cyclePalette(mem, paletteIndex, isSprite, positions);
          cycles++;
        }
        return cycles;
      }
    };
  }

  /* 預設色盤組（場景氛圍） */
  var PALETTE_PRESETS = {
    classic: null, // 使用 DEFAULT_PALRAM
    night: [
      0x0F, 0x00, 0x01, 0x11, 0x0F, 0x02, 0x12, 0x22,
      0x0F, 0x03, 0x13, 0x23, 0x0F, 0x0C, 0x1C, 0x2C,
      0x0F, 0x16, 0x26, 0x36, 0x0F, 0x11, 0x21, 0x31,
      0x0F, 0x19, 0x29, 0x39, 0x0F, 0x14, 0x24, 0x34
    ],
    sunset: [
      0x06, 0x07, 0x17, 0x27, 0x06, 0x16, 0x26, 0x36,
      0x06, 0x05, 0x15, 0x25, 0x06, 0x08, 0x18, 0x28,
      0x06, 0x16, 0x27, 0x30, 0x06, 0x11, 0x21, 0x30,
      0x06, 0x19, 0x2A, 0x30, 0x06, 0x14, 0x24, 0x30
    ],
    ocean: [
      0x01, 0x0C, 0x1C, 0x2C, 0x01, 0x02, 0x12, 0x22,
      0x01, 0x01, 0x11, 0x21, 0x01, 0x0B, 0x1B, 0x2B,
      0x01, 0x16, 0x27, 0x30, 0x01, 0x11, 0x21, 0x30,
      0x01, 0x19, 0x2A, 0x30, 0x01, 0x14, 0x24, 0x30
    ],
    forest: [
      0x0A, 0x09, 0x19, 0x2A, 0x0A, 0x08, 0x18, 0x28,
      0x0A, 0x0B, 0x1B, 0x2B, 0x0A, 0x07, 0x17, 0x27,
      0x0A, 0x16, 0x27, 0x30, 0x0A, 0x11, 0x21, 0x30,
      0x0A, 0x19, 0x2A, 0x30, 0x0A, 0x14, 0x24, 0x30
    ],
    mono: [
      0x0F, 0x00, 0x10, 0x30, 0x0F, 0x00, 0x10, 0x30,
      0x0F, 0x00, 0x10, 0x30, 0x0F, 0x00, 0x10, 0x30,
      0x0F, 0x00, 0x10, 0x30, 0x0F, 0x00, 0x10, 0x30,
      0x0F, 0x00, 0x10, 0x30, 0x0F, 0x00, 0x10, 0x30
    ],
    candy: [
      0x24, 0x25, 0x35, 0x30, 0x24, 0x14, 0x24, 0x34,
      0x24, 0x15, 0x25, 0x35, 0x24, 0x1C, 0x2C, 0x3C,
      0x24, 0x16, 0x27, 0x30, 0x24, 0x11, 0x21, 0x30,
      0x24, 0x19, 0x2A, 0x30, 0x24, 0x14, 0x24, 0x30
    ],
    lava: [
      0x0F, 0x06, 0x16, 0x27, 0x0F, 0x07, 0x17, 0x28,
      0x0F, 0x05, 0x15, 0x26, 0x0F, 0x08, 0x18, 0x27,
      0x0F, 0x16, 0x27, 0x30, 0x0F, 0x11, 0x21, 0x30,
      0x0F, 0x19, 0x2A, 0x30, 0x0F, 0x14, 0x24, 0x30
    ],
    ice: [
      0x21, 0x31, 0x3C, 0x30, 0x21, 0x32, 0x3D - 1, 0x30,
      0x21, 0x2C, 0x3C, 0x30, 0x21, 0x21, 0x31, 0x30,
      0x21, 0x16, 0x27, 0x30, 0x21, 0x11, 0x21, 0x30,
      0x21, 0x19, 0x2A, 0x30, 0x21, 0x14, 0x24, 0x30
    ]
  };
  function applyPalettePreset(mem, name) {
    assertMem(mem);
    if (name === 'classic' || !PALETTE_PRESETS[name]) {
      if (name !== 'classic') throw new Error('未知的色盤預設：' + name);
      return loadDefaultPalettes(mem);
    }
    setAllPalettes(mem, PALETTE_PRESETS[name]);
    return PALETTE_PRESETS[name].slice();
  }
  function palettePresetNames() {
    return Object.keys(PALETTE_PRESETS);
  }

  /* 由兩個主色產生 4 色漸層色盤 */
  function gradientPalette(fromIndex, toIndex) {
    return [
      fromIndex & 0x3F,
      blendMasterColors(fromIndex, toIndex, 1 / 3),
      blendMasterColors(fromIndex, toIndex, 2 / 3),
      toIndex & 0x3F
    ];
  }
  function huePalette(column) {
    // 同色相欄的四層明度
    column = column & 0x0F;
    return [column, 16 + column, 32 + column, 48 + column];
  }

  /* ============================================================
   * PPU 本體
   * ============================================================ */
  function createPPU(opts) {
    opts = opts || {};
    var ppu = {
      width: SCREEN_W,
      height: SCREEN_H,
      sprite0Hit: false,
      overflow: false,
      status: 0,
      frameCount: 0,
      scanlineScroll: null,      // [{x,y}, ...] 每掃描線捲動覆寫
      scanlineMask: null,        // [mask, ...] 每掃描線 mask 覆寫
      scanlinePaletteShift: null,// [n, ...] 每掃描線主色盤索引位移
      scanlinePalette: null,     // [[32 色], ...] 每掃描線 palram 覆寫
      _hook: null,
      _lastMem: null,
      _bgVal: new Uint8Array(SCREEN_W),
      _bgPal: new Uint8Array(SCREEN_W),
      _bgBehind: new Uint8Array(SCREEN_W),
      _sprVal: new Uint8Array(SCREEN_W),
      _sprPal: new Uint8Array(SCREEN_W),
      _sprBehind: new Uint8Array(SCREEN_W),
      _sprIndex: new Int16Array(SCREEN_W)
    };

    ppu.reset = function () {
      ppu.sprite0Hit = false;
      ppu.overflow = false;
      ppu.status = 0;
      ppu.frameCount = 0;
      ppu.scanlineScroll = null;
      ppu.scanlineMask = null;
      ppu.scanlinePaletteShift = null;
      ppu.scanlinePalette = null;
      ppu._hook = null;
      if (ppu._lastMem) writeStatus(ppu._lastMem);
    };

    ppu.setScanlineHook = function (fn) {
      ppu._hook = typeof fn === 'function' ? fn : null;
      return ppu;
    };
    ppu.getScanlineHook = function () { return ppu._hook; };

    ppu.clearRasterEffects = function () {
      ppu.scanlineScroll = null;
      ppu.scanlineMask = null;
      ppu.scanlinePaletteShift = null;
      ppu.scanlinePalette = null;
      return ppu;
    };

    function writeStatus(mem) {
      // 保留 vblank bit（由主機時序控制），更新 sprite0 / overflow
      var vblank = mem[IO.PPUSTATUS] & STATUS.VBLANK;
      ppu.status = vblank |
        (ppu.sprite0Hit ? STATUS.SPRITE0 : 0) |
        (ppu.overflow ? STATUS.OVERFLOW : 0);
      mem[IO.PPUSTATUS] = ppu.status;
    }
    ppu._writeStatus = writeStatus;

    /* 預先算好本掃描線的 32 色 ARGB 表（+底色）。
     * hook 可能在掃描線之間改 palram/mask，所以每線重算；
     * 32 次 masterColor 遠比逐像素查表便宜。 */
    var palCache = { key: null, argb: new Uint32Array(33), indexed: new Uint8Array(33) };
    function buildLinePalette(mem, mask, paletteShift, paletteOverride, indexed) {
      // 快取：palram/mask/shift/override 未變時整幀共用同一張表，
      // hook 改了色盤才會重算（逐 byte 比對 32 個值）。
      var key = palCache.key;
      var hit = key !== null && key.mask === mask && key.shift === paletteShift;
      if (hit) {
        for (var k = 0; k < 32; k++) {
          var current = paletteOverride && paletteOverride[k] != null
            ? paletteOverride[k] : mem[PALRAM + k];
          if (key.bytes[k] !== current) { hit = false; break; }
        }
      }
      if (hit) return indexed ? palCache.indexed : palCache.argb;
      var bytes = new Uint8Array(32);
      for (var b = 0; b < 32; b++) {
        bytes[b] = paletteOverride && paletteOverride[b] != null
          ? paletteOverride[b] : mem[PALRAM + b];
      }
      palCache.key = {
        mask: mask, shift: paletteShift, override: paletteOverride, bytes: bytes
      };
      var table = palCache.argb;
      var idxTable = palCache.indexed;
      for (var i = 0; i < 32; i++) {
        var master = paletteOverride && paletteOverride[i] != null
          ? paletteOverride[i]
          : mem[PALRAM + i];
        master = (master + paletteShift) & 0x3F;
        idxTable[i] = master;
        table[i] = masterColor(master, mask);
      }
      var backdropMaster = paletteOverride && paletteOverride[0] != null
        ? paletteOverride[0]
        : mem[PALRAM];
      backdropMaster = (backdropMaster + paletteShift) & 0x3F;
      idxTable[32] = backdropMaster;
      table[32] = masterColor(backdropMaster, mask);
      return indexed ? idxTable : table;
    }

    /* 背景掃描線：把 256 個像素的像素值/色盤/優先權填入緩衝。
     * 以圖磚為單位跳躍（span），處理捲動造成的首尾部分圖磚。 */
    function renderBgLine(mem, y, ctrl, mask, scrollX, scrollY) {
      var bgVal = ppu._bgVal, bgPal = ppu._bgPal, bgBehind = ppu._bgBehind;
      var x;
      for (x = 0; x < SCREEN_W; x++) {
        bgVal[x] = 0;
        bgPal[x] = 0;
        bgBehind[x] = 0;
      }
      if (!(ctrl & CTRL.BG)) return;
      var worldY = (y + scrollY) & 0xFF;
      var tileY = worldY >> 3;
      var rowInTile = worldY & 7;
      var bankOffset = (ctrl & CTRL.BG_BANK) ? 128 : 0;
      var showLeft = !!(mask & MASK.SHOW_LEFT_BG);
      var screenX = 0;
      var worldX = scrollX & 0xFF;
      while (screenX < SCREEN_W) {
        var tileX = worldX >> 3;
        var colInTile = worldX & 7;
        var idx = tileY * MAP_W + tileX;
        var tile = (mem[TILEMAP + idx] + bankOffset) & 0xFF;
        var palette = mem[PALMAP + idx] & 3;
        var attr = mem[ATTRMAP + idx];
        var sampleRow = (attr & TILE_ATTR.FLIP_Y) ? 7 - rowInTile : rowInTile;
        var base = PATTERN + tile * TILE_BYTES + sampleRow;
        var lo = mem[base], hi = mem[base + 8];
        if (attr & TILE_ATTR.FLIP_X) {
          lo = BIT_REVERSE[lo];
          hi = BIT_REVERSE[hi];
        }
        var row = decodeRow(lo, hi);
        var behind = (attr & TILE_ATTR.BEHIND) ? 1 : 0;
        var span = Math.min(8 - colInTile, SCREEN_W - screenX);
        for (var i = 0; i < span; i++) {
          var sx = screenX + i;
          if (sx < 8 && !showLeft) continue;
          bgVal[sx] = row[colInTile + i];
          bgPal[sx] = palette;
          bgBehind[sx] = behind;
        }
        screenX += span;
        worldX = (worldX + span) & 0xFF;
      }
    }

    /* 精靈掃描線評估 + 繪製到線緩衝。
     * 依 OAM 順序，前 8 個相交精靈參與；第 9 個起觸發 overflow。
     * 線緩衝只保留最前面（索引最小）的不透明像素，
     * 之後再與背景做優先權合成。 */
    function renderSpriteLine(mem, y, ctrl, mask) {
      var sprVal = ppu._sprVal, sprPal = ppu._sprPal;
      var sprBehind = ppu._sprBehind, sprIndex = ppu._sprIndex;
      var x;
      for (x = 0; x < SCREEN_W; x++) {
        sprVal[x] = 0;
        sprPal[x] = 0;
        sprBehind[x] = 0;
        sprIndex[x] = -1;
      }
      var result = { overflow: false, evaluated: 0 };
      if (!(ctrl & CTRL.SPRITES)) return result;
      var tall = !!(ctrl & CTRL.SPRITE_8X16);
      var height = tall ? 16 : 8;
      var showLeft = !!(mask & MASK.SHOW_LEFT_SPR);
      var drawn = 0;
      for (var i = 0; i < SPRITE_COUNT; i++) {
        var base = OAM + i * 4;
        var sprY = mem[base];
        if (sprY >= HIDDEN_Y) continue;
        if (y < sprY || y >= sprY + height) continue;
        if (drawn >= MAX_SPRITES_PER_LINE) {
          result.overflow = true;
          break;
        }
        drawn++;
        result.evaluated = drawn;
        var sprX = mem[base + 1];
        var tile = mem[base + 2];
        var attr = mem[base + 3];
        var localY = y - sprY;
        var rowInTile = localY & 7;
        var sampleTile = tile;
        if (tall) {
          var half = localY >= 8 ? 1 : 0;
          if (attr & SPR_ATTR.FLIP_Y) half = 1 - half;
          sampleTile = (tile & 0xFE) + half;
        }
        var sampleRow = (attr & SPR_ATTR.FLIP_Y) ? 7 - rowInTile : rowInTile;
        var tileBase = PATTERN + sampleTile * TILE_BYTES + sampleRow;
        var lo = mem[tileBase], hi = mem[tileBase + 8];
        if (attr & SPR_ATTR.FLIP_X) {
          lo = BIT_REVERSE[lo];
          hi = BIT_REVERSE[hi];
        }
        var row = decodeRow(lo, hi);
        var palette = attr & SPR_ATTR.PALETTE;
        var behind = (attr & SPR_ATTR.BEHIND) ? 1 : 0;
        for (var px = 0; px < 8; px++) {
          var sx = sprX + px;
          if (sx >= SCREEN_W) break;
          if (sx < 8 && !showLeft) continue;
          if (sprVal[sx] !== 0) continue; // 已有更高優先權精靈
          var v = row[px];
          if (v === 0) continue; // 透明
          sprVal[sx] = v;
          sprPal[sx] = palette;
          sprBehind[sx] = behind;
          sprIndex[sx] = i;
        }
      }
      return result;
    }

    /* 單條掃描線核心。out 為 Uint32Array（ARGB）或
     * Uint8Array（主色盤索引，indexed=true）。
     * 每線重新讀取 ctrl/mask/scroll/palram，
     * 因此 scanline hook 改 mem 會即時生效。 */
    function renderLine(mem, out, y, scrollOverride, indexed) {
      var ctrl = mem[IO.PPUCTRL];
      var mask = mem[IO.PPUMASK];
      var scrollX = mem[IO.SCROLLX];
      var scrollY = mem[IO.SCROLLY];

      if (ppu.scanlineScroll && ppu.scanlineScroll[y]) {
        var entry = ppu.scanlineScroll[y];
        if (entry.x != null) scrollX = entry.x;
        if (entry.y != null) scrollY = entry.y;
      }
      if (scrollOverride) {
        if (scrollOverride.x != null) scrollX = scrollOverride.x;
        if (scrollOverride.y != null) scrollY = scrollOverride.y;
      }
      if (ppu.scanlineMask && ppu.scanlineMask[y] != null) {
        mask = ppu.scanlineMask[y];
      }
      var paletteShift = 0;
      if (ppu.scanlinePaletteShift && ppu.scanlinePaletteShift[y] != null) {
        paletteShift = ppu.scanlinePaletteShift[y];
      }
      var paletteOverride = null;
      if (ppu.scanlinePalette && ppu.scanlinePalette[y]) {
        paletteOverride = ppu.scanlinePalette[y];
      }

      var table = buildLinePalette(mem, mask, paletteShift, paletteOverride, indexed);
      var backdrop = table[32];

      renderBgLine(mem, y, ctrl, mask, scrollX & 0xFF, scrollY & 0xFF);
      var spriteResult = renderSpriteLine(mem, y, ctrl, mask);
      if (spriteResult.overflow) ppu.overflow = true;

      var bgEnabled = !!(ctrl & CTRL.BG);
      var sprEnabled = !!(ctrl & CTRL.SPRITES);
      var offset = y * SCREEN_W;
      var bgVal = ppu._bgVal, bgPal = ppu._bgPal, bgBehind = ppu._bgBehind;
      var sprVal = ppu._sprVal, sprPal = ppu._sprPal;
      var sprBehind = ppu._sprBehind, sprIndex = ppu._sprIndex;

      for (var x = 0; x < SCREEN_W; x++) {
        var bv = bgVal[x];
        var sv = sprVal[x];
        var color;
        if (sv !== 0 && bv !== 0) {
          // sprite0 hit：兩者皆不透明、皆致能、x != 255，
          // 左側 8px 被 mask 裁掉的像素不會走到這裡（值為 0）
          if (sprIndex[x] === 0 && bgEnabled && sprEnabled && x !== 255) {
            ppu.sprite0Hit = true;
          }
          // 優先權：精靈 behind bit 讓背景在前；
          // 圖磚 behind bit 讓該圖磚在精靈之後（精靈在前），
          // 兩者同時設定時圖磚 bit 勝出（逐圖磚覆寫）。
          var spriteInFront = !sprBehind[x] || !!bgBehind[x];
          color = spriteInFront
            ? table[16 + sprPal[x] * 4 + sv]
            : table[bgPal[x] * 4 + bv];
        } else if (sv !== 0) {
          color = table[16 + sprPal[x] * 4 + sv];
        } else if (bv !== 0) {
          color = table[bgPal[x] * 4 + bv];
        } else {
          color = backdrop;
        }
        out[offset + x] = color;
      }
      return spriteResult;
    }

    /* 公開的單線渲染。旗標以 OR 累積（手動逐線組幀時
     * 先呼叫 reset() 或自行清 sprite0Hit/overflow）。 */
    ppu.renderScanline = function (mem, fb, y, scrollOverride) {
      assertMem(mem);
      assertFramebuffer(fb);
      y = clampInt(y, 0, SCREEN_H - 1);
      ppu._lastMem = mem;
      if (ppu._hook) ppu._hook(y, ppu);
      var result = renderLine(mem, fb, y, scrollOverride, false);
      writeStatus(mem);
      return result;
    };

    ppu.renderFrame = function (mem, fb) {
      assertMem(mem);
      assertFramebuffer(fb);
      ppu._lastMem = mem;
      ppu.sprite0Hit = false;
      ppu.overflow = false;
      for (var y = 0; y < SCREEN_H; y++) {
        if (ppu._hook) ppu._hook(y, ppu);
        renderLine(mem, fb, y, null, false);
      }
      ppu.frameCount++;
      writeStatus(mem);
      return fb;
    };

    /* 索引模式：輸出主色盤索引（0-63），不套灰階/強調，
     * 供測試、截圖工具與色盤分析使用。旗標行為同 renderFrame。 */
    ppu.renderIndexed = function (mem, out) {
      assertMem(mem);
      out = out || new Uint8Array(SCREEN_W * SCREEN_H);
      if (out.length < SCREEN_W * SCREEN_H) {
        throw new Error('indexed 輸出緩衝太小');
      }
      ppu._lastMem = mem;
      ppu.sprite0Hit = false;
      ppu.overflow = false;
      for (var y = 0; y < SCREEN_H; y++) {
        if (ppu._hook) ppu._hook(y, ppu);
        renderLine(mem, out, y, null, true);
      }
      ppu.frameCount++;
      writeStatus(mem);
      return out;
    };

    /* 只渲染背景或只渲染精靈（除錯圖層檢視） */
    ppu.renderLayer = function (mem, fb, layer) {
      assertMem(mem);
      assertFramebuffer(fb);
      var savedCtrl = mem[IO.PPUCTRL];
      if (layer === 'bg') mem[IO.PPUCTRL] = (savedCtrl | CTRL.BG) & ~CTRL.SPRITES;
      else if (layer === 'sprites') mem[IO.PPUCTRL] = (savedCtrl | CTRL.SPRITES) & ~CTRL.BG;
      else throw new Error('layer 必須是 bg 或 sprites');
      try {
        return ppu.renderFrame(mem, fb);
      } finally {
        mem[IO.PPUCTRL] = savedCtrl;
      }
    };

    /* 方便方法：委派給模組層級 helpers */
    ppu.tilePixel = function (mem, tile, x, y) { return tilePixel(mem, tile, x, y); };
    ppu.getTileAt = function (mem, tx, ty) { return getTileAt(mem, tx, ty); };
    ppu.setTile = function (mem, tx, ty, tile, palette, attr) {
      return setTile(mem, tx, ty, tile, palette, attr);
    };
    ppu.setSprite = function (mem, i, x, y, tile, attr) {
      return setSprite(mem, i, x, y, tile, attr);
    };
    ppu.hideAllSprites = function (mem) { hideAllSprites(mem); };
    ppu.clearTilemap = function (mem, tile) { clearTilemap(mem, tile); };
    ppu.drawText = function (mem, tx, ty, text, palette) {
      return drawText(mem, tx, ty, text, palette);
    };
    ppu.drawBox = function (mem, tx, ty, w, h, tileset) {
      return drawBox(mem, tx, ty, w, h, tileset);
    };
    ppu.blitTiles = function (mem, tx, ty, rows2d, palette) {
      return blitTiles(mem, tx, ty, rows2d, palette);
    };
    ppu.analyzeFrame = function (mem) { return analyzeFrame(mem); };

    if (opts.scanlineHook) ppu.setScanlineHook(opts.scanlineHook);
    return ppu;
  }

  /* ============================================================
   * Raster 特效建構器：產生 scanlineScroll / scanlinePalette 表
   * ============================================================ */
  function makeScrollTable(fn) {
    var table = new Array(SCREEN_H);
    for (var y = 0; y < SCREEN_H; y++) table[y] = fn(y);
    return table;
  }
  function sineWaveScroll(baseX, baseY, amplitude, wavelength, phase, yRange) {
    var table = new Array(SCREEN_H);
    var y0 = yRange ? yRange[0] : 0;
    var y1 = yRange ? yRange[1] : SCREEN_H - 1;
    for (var y = 0; y < SCREEN_H; y++) {
      if (y < y0 || y > y1) {
        table[y] = { x: baseX & 0xFF, y: baseY & 0xFF };
      } else {
        var offset = Math.round(Math.sin((y / wavelength) * Math.PI * 2 + (phase || 0)) * amplitude);
        table[y] = { x: (baseX + offset) & 0xFF, y: baseY & 0xFF };
      }
    }
    return table;
  }
  function splitScreenScroll(splitY, topScroll, bottomScroll) {
    return makeScrollTable(function (y) {
      var s = y < splitY ? topScroll : bottomScroll;
      return { x: (s.x || 0) & 0xFF, y: (s.y || 0) & 0xFF };
    });
  }
  function parallaxScroll(bands, cameraX, cameraY) {
    // bands: [{untilY, factorX, factorY, offsetX, offsetY}, ...] 由上而下
    return makeScrollTable(function (y) {
      var band = bands[bands.length - 1];
      for (var i = 0; i < bands.length; i++) {
        if (y <= bands[i].untilY) { band = bands[i]; break; }
      }
      return {
        x: Math.round(cameraX * (band.factorX == null ? 1 : band.factorX) + (band.offsetX || 0)) & 0xFF,
        y: Math.round((cameraY || 0) * (band.factorY == null ? 1 : band.factorY) + (band.offsetY || 0)) & 0xFF
      };
    });
  }
  function shakeScroll(baseX, baseY, magnitude, seed) {
    var rng = emu.createRng ? emu.createRng(seed || 1) : null;
    return makeScrollTable(function () {
      var dx = rng ? rng.range(magnitude * 2 + 1) - magnitude : 0;
      var dy = rng ? rng.range(magnitude * 2 + 1) - magnitude : 0;
      return { x: (baseX + dx) & 0xFF, y: (baseY + dy) & 0xFF };
    });
  }
  function gradientPaletteBands(mem, bands) {
    // bands: [{untilY, backdrop}] 逐段換底色（天空漸層經典做法）
    var base = getAllPalettes(mem);
    var table = new Array(SCREEN_H);
    for (var y = 0; y < SCREEN_H; y++) {
      var band = bands[bands.length - 1];
      for (var i = 0; i < bands.length; i++) {
        if (y <= bands[i].untilY) { band = bands[i]; break; }
      }
      var entry = base.slice();
      if (band.backdrop != null) {
        [0, 4, 8, 12, 16, 20, 24, 28].forEach(function (idx) {
          entry[idx] = band.backdrop & 0x3F;
        });
      }
      if (band.palette) {
        for (var j = 0; j < 32; j++) {
          if (band.palette[j] != null) entry[j] = band.palette[j] & 0x3F;
        }
      }
      table[y] = entry;
    }
    return table;
  }
  function skyGradientBands(topIndex, bottomIndex, horizonY) {
    var bands = [];
    var steps = 12;
    for (var i = 0; i < steps; i++) {
      bands.push({
        untilY: Math.floor((i + 1) / steps * horizonY),
        backdrop: blendMasterColors(topIndex, bottomIndex, i / (steps - 1))
      });
    }
    bands.push({ untilY: SCREEN_H - 1, backdrop: bottomIndex });
    return bands;
  }
  function wobbleMaskTable(baseMask, period) {
    // 交替灰階/強調的逐線 mask（示範用特效）
    var table = new Array(SCREEN_H);
    for (var y = 0; y < SCREEN_H; y++) {
      var phase = Math.floor(y / (period || 16)) % 4;
      table[y] = baseMask | [0, MASK.EMPH_R, MASK.EMPH_G, MASK.EMPH_B][phase];
    }
    return table;
  }

  /* ============================================================
   * Framebuffer 後處理（純函式，可 headless 測試）
   * ============================================================ */
  function applyScanlines(fb, strength, every) {
    assertFramebuffer(fb);
    strength = strength == null ? 0.72 : clamp(strength, 0, 1);
    every = every || 2;
    for (var y = 0; y < SCREEN_H; y++) {
      if (y % every !== every - 1) continue;
      for (var x = 0; x < SCREEN_W; x++) {
        var c = argbToRgb(fb[y * SCREEN_W + x]);
        fb[y * SCREEN_W + x] = rgbToArgb(c.r * strength, c.g * strength, c.b * strength, c.a);
      }
    }
    return fb;
  }
  function applyGrayscale(fb) {
    assertFramebuffer(fb);
    for (var i = 0; i < SCREEN_W * SCREEN_H; i++) {
      var c = argbToRgb(fb[i]);
      var gray = Math.round(luminance(c.r, c.g, c.b));
      fb[i] = rgbToArgb(gray, gray, gray, c.a);
    }
    return fb;
  }
  function applyInvert(fb) {
    assertFramebuffer(fb);
    for (var i = 0; i < SCREEN_W * SCREEN_H; i++) {
      var c = argbToRgb(fb[i]);
      fb[i] = rgbToArgb(255 - c.r, 255 - c.g, 255 - c.b, c.a);
    }
    return fb;
  }
  function applySepia(fb) {
    assertFramebuffer(fb);
    for (var i = 0; i < SCREEN_W * SCREEN_H; i++) {
      var c = argbToRgb(fb[i]);
      fb[i] = rgbToArgb(
        c.r * 0.393 + c.g * 0.769 + c.b * 0.189,
        c.r * 0.349 + c.g * 0.686 + c.b * 0.168,
        c.r * 0.272 + c.g * 0.534 + c.b * 0.131,
        c.a
      );
    }
    return fb;
  }
  function applyBrightness(fb, factor) {
    assertFramebuffer(fb);
    factor = factor == null ? 1 : factor;
    for (var i = 0; i < SCREEN_W * SCREEN_H; i++) {
      var c = argbToRgb(fb[i]);
      fb[i] = rgbToArgb(c.r * factor, c.g * factor, c.b * factor, c.a);
    }
    return fb;
  }
  function applyVignette(fb, strength) {
    assertFramebuffer(fb);
    strength = strength == null ? 0.45 : clamp(strength, 0, 1);
    var cx = SCREEN_W / 2, cy = SCREEN_H / 2;
    var maxDist = Math.sqrt(cx * cx + cy * cy);
    for (var y = 0; y < SCREEN_H; y++) {
      for (var x = 0; x < SCREEN_W; x++) {
        var dx = x - cx, dy = y - cy;
        var dist = Math.sqrt(dx * dx + dy * dy) / maxDist;
        var factor = 1 - strength * dist * dist;
        var c = argbToRgb(fb[y * SCREEN_W + x]);
        fb[y * SCREEN_W + x] = rgbToArgb(c.r * factor, c.g * factor, c.b * factor, c.a);
      }
    }
    return fb;
  }
  function applyPaletteLimit(fb) {
    // 把任意 ARGB 量化回 64 色主色盤（截圖風格化）
    assertFramebuffer(fb);
    for (var i = 0; i < SCREEN_W * SCREEN_H; i++) {
      var c = argbToRgb(fb[i]);
      fb[i] = masterColor(nearestMasterColor(c.r, c.g, c.b), 0);
    }
    return fb;
  }
  function blendFrames(fbA, fbB, t, out) {
    assertFramebuffer(fbA);
    assertFramebuffer(fbB);
    out = out || new Uint32Array(SCREEN_W * SCREEN_H);
    t = clamp(t, 0, 1);
    for (var i = 0; i < SCREEN_W * SCREEN_H; i++) {
      var a = argbToRgb(fbA[i]), b = argbToRgb(fbB[i]);
      out[i] = rgbToArgb(
        a.r + (b.r - a.r) * t,
        a.g + (b.g - a.g) * t,
        a.b + (b.b - a.b) * t,
        0xFF
      );
    }
    return out;
  }
  function diffFrames(fbA, fbB) {
    assertFramebuffer(fbA);
    assertFramebuffer(fbB);
    var changed = 0;
    var minX = SCREEN_W, minY = SCREEN_H, maxX = -1, maxY = -1;
    for (var y = 0; y < SCREEN_H; y++) {
      for (var x = 0; x < SCREEN_W; x++) {
        if (fbA[y * SCREEN_W + x] !== fbB[y * SCREEN_W + x]) {
          changed++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    return {
      changedPixels: changed,
      totalPixels: SCREEN_W * SCREEN_H,
      ratio: changed / (SCREEN_W * SCREEN_H),
      bounds: changed ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null
    };
  }
  function frameChecksum(fb) {
    assertFramebuffer(fb);
    var bytes = new Uint8Array(fb.buffer, fb.byteOffset || 0, SCREEN_W * SCREEN_H * 4);
    if (emu.checksum) return emu.checksum(bytes);
    var h = 0x811C9DC5;
    for (var i = 0; i < bytes.length; i++) {
      h ^= bytes[i];
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }
  function upscaleFramebuffer(fb, scale, out) {
    assertFramebuffer(fb);
    scale = Math.max(1, Math.floor(scale || 1));
    var w = SCREEN_W * scale, h = SCREEN_H * scale;
    out = out || new Uint32Array(w * h);
    for (var y = 0; y < h; y++) {
      var srcRow = Math.floor(y / scale) * SCREEN_W;
      for (var x = 0; x < w; x++) {
        out[y * w + x] = fb[srcRow + Math.floor(x / scale)];
      }
    }
    return { data: out, width: w, height: h, scale: scale };
  }
  function framebufferToRgba(fb, out) {
    assertFramebuffer(fb);
    out = out || new Uint8ClampedArray(SCREEN_W * SCREEN_H * 4);
    for (var i = 0; i < SCREEN_W * SCREEN_H; i++) {
      var c = argbToRgb(fb[i]);
      out[i * 4] = c.r;
      out[i * 4 + 1] = c.g;
      out[i * 4 + 2] = c.b;
      out[i * 4 + 3] = c.a;
    }
    return out;
  }
  function framebufferToPpm(fb) {
    // 二進位 PPM（P6），方便匯出截圖給外部工具
    assertFramebuffer(fb);
    var header = 'P6\n' + SCREEN_W + ' ' + SCREEN_H + '\n255\n';
    var out = new Uint8Array(header.length + SCREEN_W * SCREEN_H * 3);
    for (var i = 0; i < header.length; i++) out[i] = header.charCodeAt(i);
    for (var p = 0; p < SCREEN_W * SCREEN_H; p++) {
      var c = argbToRgb(fb[p]);
      out[header.length + p * 3] = c.r;
      out[header.length + p * 3 + 1] = c.g;
      out[header.length + p * 3 + 2] = c.b;
    }
    return out;
  }

  /* ============================================================
   * Canvas 呈現（唯一 DOM 相關部分，完整守衛）
   * ============================================================ */
  function createCanvasRenderer(canvas, opts) {
    if (typeof document === 'undefined' || !canvas || !canvas.getContext) {
      return null;
    }
    opts = opts || {};
    var scale = Math.max(1, Math.floor(opts.scale || 2));
    var offscreen = document.createElement('canvas');
    offscreen.width = SCREEN_W;
    offscreen.height = SCREEN_H;
    var offCtx = offscreen.getContext('2d');
    var ctx = canvas.getContext('2d');
    canvas.width = SCREEN_W * scale;
    canvas.height = SCREEN_H * scale;
    var imageData = offCtx.createImageData(SCREEN_W, SCREEN_H);
    var renderer = {
      canvas: canvas,
      scale: scale,
      setScale: function (newScale) {
        renderer.scale = Math.max(1, Math.floor(newScale || 1));
        canvas.width = SCREEN_W * renderer.scale;
        canvas.height = SCREEN_H * renderer.scale;
      },
      present: function (fb, presentOpts) {
        presentOpts = presentOpts || {};
        framebufferToRgba(fb, imageData.data);
        offCtx.putImageData(imageData, 0, 0);
        ctx.imageSmoothingEnabled = !!presentOpts.smooth;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(offscreen, 0, 0, canvas.width, canvas.height);
        if (presentOpts.scanlines) {
          ctx.fillStyle = 'rgba(0,0,0,0.18)';
          for (var y = renderer.scale - 1; y < canvas.height; y += renderer.scale * 2) {
            ctx.fillRect(0, y, canvas.width, 1);
          }
        }
      }
    };
    return renderer;
  }

  /* ============================================================
   * 分析與除錯檢視
   * ============================================================ */
  function patternUsage(mem) {
    assertMem(mem);
    var used = new Array(TILE_COUNT).fill(false);
    var bankOffset = (mem[IO.PPUCTRL] & CTRL.BG_BANK) ? 128 : 0;
    var i;
    for (i = 0; i < MAP_W * MAP_H; i++) {
      used[(mem[TILEMAP + i] + bankOffset) & 0xFF] = true;
    }
    var tall = !!(mem[IO.PPUCTRL] & CTRL.SPRITE_8X16);
    for (i = 0; i < SPRITE_COUNT; i++) {
      if (mem[OAM + i * 4] >= HIDDEN_Y) continue;
      var tile = mem[OAM + i * 4 + 2];
      if (tall) {
        used[tile & 0xFE] = true;
        used[(tile & 0xFE) + 1] = true;
      } else {
        used[tile] = true;
      }
    }
    return used;
  }

  function analyzeFrame(mem) {
    assertMem(mem);
    var usage = patternUsage(mem);
    var tilesUsed = 0;
    var blankTiles = 0;
    var i;
    for (i = 0; i < TILE_COUNT; i++) {
      if (usage[i]) tilesUsed++;
      if (tileIsBlank(mem, i)) blankTiles++;
    }
    var tileHistogram = {};
    for (i = 0; i < MAP_W * MAP_H; i++) {
      var t = mem[TILEMAP + i];
      tileHistogram[t] = (tileHistogram[t] || 0) + 1;
    }
    var mostUsedTile = -1, mostUsedCount = 0;
    Object.keys(tileHistogram).forEach(function (key) {
      if (tileHistogram[key] > mostUsedCount) {
        mostUsedCount = tileHistogram[key];
        mostUsedTile = +key;
      }
    });
    var solidCount = 0, flipCount = 0;
    var paletteUse = [0, 0, 0, 0];
    for (i = 0; i < MAP_W * MAP_H; i++) {
      if (mem[ATTRMAP + i] & TILE_ATTR.SOLID) solidCount++;
      if (mem[ATTRMAP + i] & (TILE_ATTR.FLIP_X | TILE_ATTR.FLIP_Y)) flipCount++;
      paletteUse[mem[PALMAP + i] & 3]++;
    }
    var colors = {};
    for (i = 0; i < 32; i++) colors[mem[PALRAM + i] & 0x3F] = true;
    var spritesOnScreen = 0, spritesBehind = 0, spritesFlipped = 0;
    var spritePalettes = [0, 0, 0, 0];
    for (i = 0; i < SPRITE_COUNT; i++) {
      var spr = getSprite(mem, i);
      if (!spr.visible) continue;
      spritesOnScreen++;
      if (spr.behind) spritesBehind++;
      if (spr.flipX || spr.flipY) spritesFlipped++;
      spritePalettes[spr.palette]++;
    }
    var counts = spritesPerScanline(mem);
    var maxPerLine = 0, overflowLines = 0;
    for (i = 0; i < SCREEN_H; i++) {
      if (counts[i] > maxPerLine) maxPerLine = counts[i];
      if (counts[i] > MAX_SPRITES_PER_LINE) overflowLines++;
    }
    var ctrl = mem[IO.PPUCTRL];
    return {
      bgEnabled: !!(ctrl & CTRL.BG),
      spritesEnabled: !!(ctrl & CTRL.SPRITES),
      spriteSize: (ctrl & CTRL.SPRITE_8X16) ? '8x16' : '8x8',
      bgBankOffset: (ctrl & CTRL.BG_BANK) ? 128 : 0,
      scrollX: mem[IO.SCROLLX],
      scrollY: mem[IO.SCROLLY],
      mask: mem[IO.PPUMASK],
      grayscale: !!(mem[IO.PPUMASK] & MASK.GRAYSCALE),
      tilesUsed: tilesUsed,
      tilesUnused: TILE_COUNT - tilesUsed,
      blankTiles: blankTiles,
      distinctMapTiles: Object.keys(tileHistogram).length,
      mostUsedTile: mostUsedTile,
      mostUsedTileCount: mostUsedCount,
      solidTiles: solidCount,
      flippedTiles: flipCount,
      bgPaletteUse: paletteUse,
      colorsUsed: Object.keys(colors).length,
      backdrop: backdropIndex(mem),
      spritesOnScreen: spritesOnScreen,
      spritesHidden: SPRITE_COUNT - spritesOnScreen,
      spritesBehindBg: spritesBehind,
      spritesFlipped: spritesFlipped,
      spritePaletteUse: spritePalettes,
      maxSpritesPerScanline: maxPerLine,
      overflowScanlineCount: overflowLines
    };
  }

  function colorHistogram(indexed) {
    var hist = new Array(64).fill(0);
    for (var i = 0; i < indexed.length; i++) hist[indexed[i] & 0x3F]++;
    return hist;
  }
  function dominantColors(indexed, topN) {
    var hist = colorHistogram(indexed);
    var entries = [];
    for (var i = 0; i < 64; i++) {
      if (hist[i] > 0) entries.push({ index: i, count: hist[i], css: emu.colorToCss ? emu.colorToCss(i) : '' });
    }
    entries.sort(function (a, b) { return b.count - a.count; });
    return entries.slice(0, topN || 8);
  }

  /* 除錯檢視：pattern table 全圖（16x16 圖磚 -> 128x128 ARGB） */
  function renderPatternTable(mem, paletteIndex, isSprite, mask) {
    assertMem(mem);
    var size = 16 * 8;
    var out = new Uint32Array(size * size);
    var palette = getPalette(mem, paletteIndex || 0, !!isSprite);
    var backdrop = masterColor(backdropIndex(mem), mask || 0);
    for (var tile = 0; tile < TILE_COUNT; tile++) {
      var tx = (tile % 16) * 8;
      var ty = Math.floor(tile / 16) * 8;
      var pixels = getTilePixels(mem, tile);
      for (var y = 0; y < 8; y++) {
        for (var x = 0; x < 8; x++) {
          var v = pixels[y * 8 + x];
          out[(ty + y) * size + tx + x] = v === 0
            ? backdrop
            : masterColor(palette[v], mask || 0);
        }
      }
    }
    return { data: out, width: size, height: size };
  }

  /* 除錯檢視：完整 256x256 tilemap（不捲動） */
  function renderFullTilemap(mem, mask) {
    assertMem(mem);
    var size = 256;
    var out = new Uint32Array(size * size);
    var bankOffset = (mem[IO.PPUCTRL] & CTRL.BG_BANK) ? 128 : 0;
    var backdrop = masterColor(backdropIndex(mem), mask || 0);
    for (var ty = 0; ty < MAP_H; ty++) {
      for (var tx = 0; tx < MAP_W; tx++) {
        var cell = getTileAt(mem, tx, ty);
        var palette = getPalette(mem, cell.palette, false);
        var pixels = getTilePixels(mem, (cell.tile + bankOffset) & 0xFF);
        for (var y = 0; y < 8; y++) {
          for (var x = 0; x < 8; x++) {
            var sx = cell.flipX ? 7 - x : x;
            var sy = cell.flipY ? 7 - y : y;
            var v = pixels[sy * 8 + sx];
            out[(ty * 8 + y) * size + tx * 8 + x] = v === 0
              ? backdrop
              : masterColor(palette[v], mask || 0);
          }
        }
      }
    }
    return { data: out, width: size, height: size };
  }

  /* 除錯檢視：色盤色票（8 組 x 4 色，每格 16x16） */
  function renderPaletteSwatches(mem, cellSize, mask) {
    assertMem(mem);
    cellSize = cellSize || 16;
    var w = 4 * cellSize, h = 8 * cellSize;
    var out = new Uint32Array(w * h);
    for (var row = 0; row < 8; row++) {
      for (var col = 0; col < 4; col++) {
        var color = masterColor(mem[PALRAM + row * 4 + col], mask || 0);
        for (var y = 0; y < cellSize; y++) {
          for (var x = 0; x < cellSize; x++) {
            var border = x === 0 || y === 0;
            out[(row * cellSize + y) * w + col * cellSize + x] = border ? 0xFF000000 : color;
          }
        }
      }
    }
    return { data: out, width: w, height: h };
  }

  /* 除錯檢視：OAM 精靈表（8x8 格，每格畫精靈圖磚） */
  function renderSpriteSheet(mem, mask) {
    assertMem(mem);
    var cell = 16;
    var size = 8 * cell;
    var out = new Uint32Array(size * size);
    var backdrop = masterColor(backdropIndex(mem), mask || 0);
    for (var i = 0; i < out.length; i++) out[i] = backdrop;
    var tall = !!(mem[IO.PPUCTRL] & CTRL.SPRITE_8X16);
    for (var s = 0; s < SPRITE_COUNT; s++) {
      var spr = getSprite(mem, s);
      var ox = (s % 8) * cell + 4;
      var oy = Math.floor(s / 8) * cell + (tall ? 0 : 4);
      var palette = getPalette(mem, spr.palette, true);
      var halves = tall ? 2 : 1;
      for (var half = 0; half < halves; half++) {
        var tile = tall ? (spr.tile & 0xFE) + half : spr.tile;
        var pixels = getTilePixels(mem, tile);
        for (var y = 0; y < 8; y++) {
          for (var x = 0; x < 8; x++) {
            var v = pixels[y * 8 + x];
            if (v === 0) continue;
            out[(oy + half * 8 + y) * size + ox + x] = masterColor(palette[v], mask || 0);
          }
        }
      }
    }
    return { data: out, width: size, height: size };
  }

  function validateScene(mem) {
    assertMem(mem);
    var warnings = [];
    var stats = analyzeFrame(mem);
    if (!stats.bgEnabled && !stats.spritesEnabled) {
      warnings.push('背景與精靈皆未致能，畫面只會顯示底色');
    }
    if (stats.overflowScanlineCount > 0) {
      warnings.push(stats.overflowScanlineCount + ' 條掃描線精靈超過 8 個，將發生 overflow');
    }
    if (stats.spritesOnScreen === SPRITE_COUNT) {
      warnings.push('64 個精靈全數使用中，沒有空位給新精靈');
    }
    if (stats.tilesUsed > 240) {
      warnings.push('pattern table 使用率過高（' + stats.tilesUsed + '/256）');
    }
    var spr0 = getSprite(mem, 0);
    if (spr0.visible && !stats.bgEnabled) {
      warnings.push('sprite0 可見但背景未致能，sprite0 hit 永遠不會觸發');
    }
    if ((mem[IO.PPUMASK] & (MASK.SHOW_LEFT_BG | MASK.SHOW_LEFT_SPR)) === 0 &&
        (stats.bgEnabled || stats.spritesEnabled)) {
      warnings.push('PPUMASK 左側 8px 顯示位元皆為 0，左緣將被裁切');
    }
    return { ok: warnings.length === 0, warnings: warnings, stats: stats };
  }

  function dumpVramHex(mem, start, length) {
    assertMem(mem);
    var lines = [];
    for (var offset = 0; offset < length; offset += 16) {
      var addr = start + offset;
      var hexPart = '';
      var asciiPart = '';
      for (var i = 0; i < 16 && offset + i < length; i++) {
        var v = mem[addr + i];
        hexPart += (v < 16 ? '0' : '') + v.toString(16).toUpperCase() + ' ';
        asciiPart += (v >= 32 && v < 127) ? String.fromCharCode(v) : '.';
      }
      var addrStr = addr.toString(16).toUpperCase();
      while (addrStr.length < 4) addrStr = '0' + addrStr;
      lines.push('$' + addrStr + '  ' + hexPart + ' ' + asciiPart);
    }
    return lines.join('\n');
  }

  /* VRAM 快照序列化（存檔/編輯器匯出用） */
  function snapshotVram(mem) {
    assertMem(mem);
    function slice(start, length) {
      var out = new Uint8Array(length);
      for (var i = 0; i < length; i++) out[i] = mem[start + i];
      return emu.bytesToBase64 ? emu.bytesToBase64(out) : Array.from(out);
    }
    return {
      format: 'KC8-VRAM1',
      pattern: slice(PATTERN, 0x1000),
      tilemap: slice(TILEMAP, 0x400),
      palmap: slice(PALMAP, 0x400),
      attrmap: slice(ATTRMAP, 0x400),
      oam: slice(OAM, 0x100),
      palram: slice(PALRAM, 32),
      ctrl: mem[IO.PPUCTRL],
      mask: mem[IO.PPUMASK],
      scrollX: mem[IO.SCROLLX],
      scrollY: mem[IO.SCROLLY]
    };
  }
  function restoreVram(mem, snapshot) {
    assertMem(mem);
    if (!snapshot || snapshot.format !== 'KC8-VRAM1') {
      throw new Error('不是有效的 KC8-VRAM1 快照');
    }
    function load(data, start) {
      var bytes = typeof data === 'string'
        ? (emu.base64ToBytes ? emu.base64ToBytes(data) : new Uint8Array(0))
        : new Uint8Array(data);
      copyBytes(bytes, mem, start);
    }
    load(snapshot.pattern, PATTERN);
    load(snapshot.tilemap, TILEMAP);
    load(snapshot.palmap, PALMAP);
    load(snapshot.attrmap, ATTRMAP);
    load(snapshot.oam, OAM);
    load(snapshot.palram, PALRAM);
    mem[IO.PPUCTRL] = snapshot.ctrl || 0;
    mem[IO.PPUMASK] = snapshot.mask || 0;
    mem[IO.SCROLLX] = snapshot.scrollX || 0;
    mem[IO.SCROLLY] = snapshot.scrollY || 0;
    return true;
  }
  function exportTilemapJson(mem) {
    assertMem(mem);
    var tiles = [], palettes = [], attrs = [];
    for (var y = 0; y < MAP_H; y++) {
      var tRow = [], pRow = [], aRow = [];
      for (var x = 0; x < MAP_W; x++) {
        var idx = y * MAP_W + x;
        tRow.push(mem[TILEMAP + idx]);
        pRow.push(mem[PALMAP + idx] & 3);
        aRow.push(mem[ATTRMAP + idx]);
      }
      tiles.push(tRow);
      palettes.push(pRow);
      attrs.push(aRow);
    }
    return JSON.stringify({
      format: 'KC8-TILEMAP1', width: MAP_W, height: MAP_H,
      tiles: tiles, palettes: palettes, attrs: attrs
    });
  }
  function importTilemapJson(mem, text) {
    assertMem(mem);
    var obj = typeof text === 'string' ? JSON.parse(text) : text;
    if (!obj || obj.format !== 'KC8-TILEMAP1') {
      throw new Error('不是有效的 KC8-TILEMAP1 資料');
    }
    for (var y = 0; y < Math.min(MAP_H, obj.tiles.length); y++) {
      for (var x = 0; x < Math.min(MAP_W, obj.tiles[y].length); x++) {
        setTile(mem, x, y, obj.tiles[y][x],
          obj.palettes ? obj.palettes[y][x] : 0,
          obj.attrs ? obj.attrs[y][x] : 0);
      }
    }
    return true;
  }

  /* ============================================================
   * 示範場景：無卡帶時 UI 顯示的彩色測試圖案。
   * 全部圖磚程序化產生，不依賴任何外部資源。
   * 圖磚配置：
   *   0      空白
   *   1-8    漸層磚（不同相位）
   *   9      棋盤、10 磚牆、11 草地、12 水面、13 星星、14 雲
   *   15     愛心、16 金幣、17 尖刺、18 石頭、19 沙地、20 木板
   *   21-29  視窗框九宮格
   *   32-127 字型（ASCII）
   *   160-167 角色精靈（2 幀 x 上下身）與敵人
   *   168    星星精靈、169 金幣精靈、170 愛心精靈
   * ============================================================ */
  var DEMO_TILES = {
    BLANK: 0, GRADIENT_BASE: 1, CHECKER: 9, BRICK: 10, GRASS: 11,
    WATER: 12, STARS: 13, CLOUD: 14, HEART: 15, COIN: 16,
    SPIKES: 17, STONE: 18, SAND: 19, PLANKS: 20, BOX_BASE: 21,
    HERO_A_TOP: 160, HERO_A_BOT: 161, HERO_B_TOP: 162, HERO_B_BOT: 163,
    ENEMY_TOP: 164, ENEMY_BOT: 165, STAR_SPR: 168, COIN_SPR: 169, HEART_SPR: 170
  };

  function buildDemoTiles(mem) {
    clearTile(mem, DEMO_TILES.BLANK, 0);
    for (var i = 0; i < 8; i++) {
      gradientTile(mem, DEMO_TILES.GRADIENT_BASE + i, 'y', i / 8);
    }
    proceduralTile(mem, DEMO_TILES.CHECKER, 'checker', { a: 1, b: 3, size: 2 });
    proceduralTile(mem, DEMO_TILES.BRICK, 'brick');
    proceduralTile(mem, DEMO_TILES.GRASS, 'grass', { seed: 11 });
    proceduralTile(mem, DEMO_TILES.WATER, 'water', { phase: 0 });
    proceduralTile(mem, DEMO_TILES.STARS, 'stars', { seed: 7, count: 9 });
    proceduralTile(mem, DEMO_TILES.CLOUD, 'cloud');
    proceduralTile(mem, DEMO_TILES.HEART, 'heart');
    proceduralTile(mem, DEMO_TILES.COIN, 'coin');
    proceduralTile(mem, DEMO_TILES.SPIKES, 'spikes');
    proceduralTile(mem, DEMO_TILES.STONE, 'stone', { seed: 5 });
    proceduralTile(mem, DEMO_TILES.SAND, 'sand', { seed: 9 });
    proceduralTile(mem, DEMO_TILES.PLANKS, 'planks');

    // 主角（16x16，兩張圖磚上下拼，兩幀走路動畫）
    tileFromStrings(mem, DEMO_TILES.HERO_A_TOP, [
      '..3333..', '.333333.', '.322223.', '.321123.',
      '..3223..', '.333333.', '3.3333.3', '3.3113.3'
    ]);
    tileFromStrings(mem, DEMO_TILES.HERO_A_BOT, [
      '..3113..', '..3113..', '.33..33.', '.3....3.',
      '.3....3.', '33....33', '........', '........'
    ]);
    tileFromStrings(mem, DEMO_TILES.HERO_B_TOP, [
      '..3333..', '.333333.', '.322223.', '.321123.',
      '..3223..', '.333333.', '.333333.', '..3113..'
    ]);
    tileFromStrings(mem, DEMO_TILES.HERO_B_BOT, [
      '..3113..', '..3113..', '..3333..', '..3..3..',
      '.33..33.', '.3....3.', '33....33', '........'
    ]);
    // 敵人（圓滾滾的史萊姆）
    tileFromStrings(mem, DEMO_TILES.ENEMY_TOP, [
      '........', '...22...', '..2222..', '.222222.',
      '.231132.', '22222222', '22222222', '22222222'
    ]);
    tileFromStrings(mem, DEMO_TILES.ENEMY_BOT, [
      '22222222', '22222222', '32222223', '33333333',
      '........', '........', '........', '........'
    ]);
    // 星星精靈
    tileFromStrings(mem, DEMO_TILES.STAR_SPR, [
      '...33...', '...33...', '.333333.', '33333333',
      '.333333.', '..3333..', '.33..33.', '33....33'
    ]);
    copyTile(mem, DEMO_TILES.COIN, DEMO_TILES.COIN_SPR);
    copyTile(mem, DEMO_TILES.HEART, DEMO_TILES.HEART_SPR);
    return makeBoxTileset(mem, DEMO_TILES.BOX_BASE);
  }

  function demoScene(mem) {
    assertMem(mem);
    var boxTileset = buildDemoTiles(mem);
    if (emu.installFont) emu.installFont(mem, 0, 3);
    loadDefaultPalettes(mem);
    // 底色深藍夜空；背景色盤微調讓漸層更鮮豔
    setBackdrop(mem, 0x01);
    setPalette(mem, 0, [0x01, 0x11, 0x21, 0x30], false);
    setPalette(mem, 1, [0x01, 0x16, 0x27, 0x30], false);
    setPalette(mem, 2, [0x01, 0x09, 0x19, 0x2A], false);
    setPalette(mem, 3, [0x01, 0x14, 0x24, 0x30], false);

    clearTilemap(mem, DEMO_TILES.BLANK, 0, 0);
    hideAllSprites(mem);

    // 夜空星星 + 雲
    var rng = emu.createRng ? emu.createRng(20261215) : null;
    var x, y, i;
    for (y = 0; y < 12; y++) {
      for (x = 0; x < MAP_W; x++) {
        var r = rng ? rng.float() : Math.random();
        if (r > 0.82) setTile(mem, x, y, DEMO_TILES.STARS, 0);
      }
    }
    [[3, 2], [12, 1], [21, 3], [27, 2], [7, 5], [24, 6]].forEach(function (pos) {
      setTile(mem, pos[0], pos[1], DEMO_TILES.CLOUD, 0);
      setTile(mem, pos[0] + 1, pos[1], DEMO_TILES.CLOUD, 0, TILE_ATTR.FLIP_X);
    });

    // 彩虹漸層橫帶（標題下方）
    for (x = 0; x < MAP_W; x++) {
      setTile(mem, x, 6, DEMO_TILES.GRADIENT_BASE + (x % 8), x % 4);
    }

    // 標題與副標題
    drawTextCentered(mem, 2, 'WHISKYBOSS KC-8', 0);
    drawTextCentered(mem, 4, '8-BIT RETRO CONSOLE', 1);
    drawTextCentered(mem, 8, 'INSERT CARTRIDGE', 3);
    drawTextCentered(mem, 9, 'OR PRESS START', 2);

    // 資訊視窗
    drawBox(mem, 4, 11, 24, 7, boxTileset, 0, { title: 'PPU DEMO' });
    drawText(mem, 6, 13, '256X240  64 SPRITES', 0);
    drawText(mem, 6, 14, '32X32 TILEMAP SCROLL', 0);
    drawText(mem, 6, 15, 'RASTER FX + SPRITE0', 0);
    drawBar(mem, 6, 16, 16, 0.75, { full: DEMO_TILES.CHECKER, empty: DEMO_TILES.BLANK }, 2);

    // 地面：草地 + 泥土（磚）+ 水池
    for (x = 0; x < MAP_W; x++) {
      setTile(mem, x, 24, DEMO_TILES.GRASS, 2, TILE_ATTR.SOLID);
      setTile(mem, x, 25, DEMO_TILES.BRICK, 1, TILE_ATTR.SOLID);
      setTile(mem, x, 26, DEMO_TILES.BRICK, 1, TILE_ATTR.SOLID);
      setTile(mem, x, 27, DEMO_TILES.STONE, 0, TILE_ATTR.SOLID);
      setTile(mem, x, 28, DEMO_TILES.STONE, 0, TILE_ATTR.SOLID);
      setTile(mem, x, 29, DEMO_TILES.STONE, 0, TILE_ATTR.SOLID);
    }
    for (x = 20; x < 27; x++) {
      setTile(mem, x, 24, DEMO_TILES.WATER, 0);
      setTile(mem, x, 25, DEMO_TILES.WATER, 0);
    }
    // 平台與裝飾
    for (x = 3; x < 9; x++) setTile(mem, x, 20, DEMO_TILES.PLANKS, 1, TILE_ATTR.SOLID);
    for (x = 12; x < 16; x++) setTile(mem, x, 21, DEMO_TILES.SAND, 1, TILE_ATTR.SOLID);
    setTile(mem, 5, 19, DEMO_TILES.COIN, 1);
    setTile(mem, 6, 19, DEMO_TILES.COIN, 1);
    setTile(mem, 13, 20, DEMO_TILES.HEART, 1);
    setTile(mem, 29, 23, DEMO_TILES.SPIKES, 0);
    setTile(mem, 30, 23, DEMO_TILES.SPIKES, 0);

    // 精靈：主角、敵人、星星、金幣、愛心
    setSprite(mem, 0, 40, 176, DEMO_TILES.HERO_A_TOP, 0);
    setSprite(mem, 1, 40, 184, DEMO_TILES.HERO_A_BOT, 0);
    setSprite(mem, 2, 150, 180, DEMO_TILES.ENEMY_TOP, 2);
    setSprite(mem, 3, 150, 188, DEMO_TILES.ENEMY_BOT, 2);
    for (i = 0; i < 6; i++) {
      setSprite(mem, 4 + i, 24 + i * 38, 56 + (i % 3) * 10, DEMO_TILES.STAR_SPR, i % 4);
    }
    setSprite(mem, 10, 104, 152, DEMO_TILES.COIN_SPR, 0);
    setSprite(mem, 11, 112, 152, DEMO_TILES.COIN_SPR, 0);
    setSprite(mem, 12, 200, 120, DEMO_TILES.HEART_SPR, 0);

    mem[IO.PPUCTRL] = CTRL.BG | CTRL.SPRITES | CTRL.NMI;
    mem[IO.PPUMASK] = MASK.SHOW_LEFT_BG | MASK.SHOW_LEFT_SPR;
    mem[IO.SCROLLX] = 0;
    mem[IO.SCROLLY] = 0;
    return mem;
  }

  /* 示範場景動畫步進：主角走路、星星上下漂浮、水面色盤循環。
   * UI 無卡帶時每幀呼叫 updateDemo(mem, frame) 再 renderFrame。 */
  function createDemoAnimator() {
    var heroAnim = createAnimator(
      [DEMO_TILES.HERO_A_TOP, DEMO_TILES.HERO_B_TOP],
      { frameDuration: 12, mode: 'loop' }
    );
    var heroBotAnim = createAnimator(
      [DEMO_TILES.HERO_A_BOT, DEMO_TILES.HERO_B_BOT],
      { frameDuration: 12, mode: 'loop' }
    );
    var waterCycler = null;
    return {
      update: function (mem, frame) {
        heroAnim.update(1);
        heroBotAnim.update(1);
        var heroX = 40 + Math.round(Math.sin(frame / 45) * 28);
        var heroY = 176 + Math.round(Math.abs(Math.sin(frame / 9)) * -3);
        var flip = Math.cos(frame / 45) < 0 ? SPR_ATTR.FLIP_X : 0;
        setSprite(mem, 0, heroX, heroY, heroAnim.current(), flip);
        setSprite(mem, 1, heroX, heroY + 8, heroBotAnim.current(), flip);
        var enemyX = 150 + Math.round(Math.sin(frame / 30 + 2) * 18);
        var squash = Math.round(Math.sin(frame / 6) * 1.5);
        setSprite(mem, 2, enemyX, 180 + squash, DEMO_TILES.ENEMY_TOP, 2);
        setSprite(mem, 3, enemyX, 188, DEMO_TILES.ENEMY_BOT, 2);
        for (var i = 0; i < 6; i++) {
          var starY = 56 + (i % 3) * 10 + Math.round(Math.sin(frame / 14 + i * 1.3) * 4);
          setSprite(mem, 4 + i, 24 + i * 38, starY, DEMO_TILES.STAR_SPR, (i + Math.floor(frame / 20)) % 4);
        }
        if (!waterCycler) waterCycler = createPaletteCycler(mem, 0, false, 10, [1, 2, 3]);
        waterCycler.update(1);
        mem[IO.SCROLLX] = Math.round(Math.sin(frame / 90) * 6) & 0xFF;
      }
    };
  }

  /* 測試圖案場景（校準用）：色條、棋盤、十字、邊框 */
  function testPatternScene(mem) {
    assertMem(mem);
    buildDemoTiles(mem);
    if (emu.installFont) emu.installFont(mem, 0, 3);
    loadDefaultPalettes(mem);
    setBackdrop(mem, 0x0F);
    clearTilemap(mem, DEMO_TILES.BLANK, 0, 0);
    hideAllSprites(mem);
    var x, y;
    // 四組色盤色條
    for (y = 0; y < 4; y++) {
      for (x = 0; x < MAP_W; x++) {
        setTile(mem, x, 2 + y * 2, DEMO_TILES.GRADIENT_BASE + (x % 8), y);
        setTile(mem, x, 3 + y * 2, DEMO_TILES.CHECKER, y);
      }
    }
    drawTextCentered(mem, 0, 'KC-8 TEST PATTERN', 0);
    // 邊框（檢查 overscan / 左側裁切）
    tileRectBorder(mem, 0, 11, MAP_W, 18, DEMO_TILES.CHECKER, 0);
    // 中央十字
    for (x = 0; x < MAP_W; x++) setTile(mem, x, 20, DEMO_TILES.GRADIENT_BASE, 1);
    for (y = 11; y < 29; y++) setTile(mem, 16, y, DEMO_TILES.GRADIENT_BASE, 1);
    drawTextCentered(mem, 13, 'SPRITE0 HIT TEST', 3);
    // sprite0 放在十字中心，必定與背景重疊
    setSprite(mem, 0, 124, 156, DEMO_TILES.STAR_SPR, 0);
    mem[IO.PPUCTRL] = CTRL.BG | CTRL.SPRITES;
    mem[IO.PPUMASK] = MASK.SHOW_LEFT_BG | MASK.SHOW_LEFT_SPR;
    mem[IO.SCROLLX] = 0;
    mem[IO.SCROLLY] = 0;
    return mem;
  }

  /* ============================================================
   * 公開 API
   * ============================================================ */
  emu.PPU = {
    create: createPPU,
    demoScene: demoScene,
    testPatternScene: testPatternScene,
    createDemoAnimator: createDemoAnimator,
    DEMO_TILES: DEMO_TILES,
    MAX_SPRITES_PER_LINE: MAX_SPRITES_PER_LINE,

    // 圖磚
    tilePixel: tilePixel,
    setTilePixel: setTilePixel,
    getTilePixels: getTilePixels,
    setTilePixels: setTilePixels,
    getTileBytes: getTileBytes,
    setTileBytes: setTileBytes,
    clearTile: clearTile,
    tileIsBlank: tileIsBlank,
    tilePixelCounts: tilePixelCounts,
    copyTile: copyTile,
    swapTiles: swapTiles,
    flipTileX: flipTileX,
    flipTileY: flipTileY,
    rotateTile: rotateTile,
    shiftTile: shiftTile,
    invertTile: invertTile,
    remapTileColors: remapTileColors,
    outlineTile: outlineTile,
    tileLine: tileLine,
    tileRect: tileRect,
    tileEllipse: tileEllipse,
    tileFloodFill: tileFloodFill,
    ditherValue: ditherValue,
    gradientTile: gradientTile,
    proceduralTile: proceduralTile,
    proceduralTileKinds: proceduralTileKinds,
    tileFromStrings: tileFromStrings,
    tileToStrings: tileToStrings,
    decodeRow: decodeRow,
    rowCacheSize: rowCacheSize,
    clearRowCache: clearRowCache,

    // 圖磚地圖
    getTileAt: getTileAt,
    setTile: setTile,
    setTileAttr: setTileAttr,
    setTilePalette: setTilePalette,
    clearTilemap: clearTilemap,
    fillTileRect: fillTileRect,
    tileRectBorder: tileRectBorder,
    blitTiles: blitTiles,
    copyTileRegion: copyTileRegion,
    pasteTileRegion: pasteTileRegion,
    scrollTilemapRegion: scrollTilemapRegion,
    floodFillTilemap: floodFillTilemap,
    patternFillTilemap: patternFillTilemap,
    replaceTileEverywhere: replaceTileEverywhere,
    autotileMask: autotileMask,
    applyAutotile: applyAutotile,
    generateAutotileSet: generateAutotileSet,
    tileAtPixel: tileAtPixel,
    solidAtPixel: solidAtPixel,
    solidRect: solidRect,
    collisionMap: collisionMap,

    // 文字與視窗
    drawText: drawText,
    drawTextCentered: drawTextCentered,
    drawTextRight: drawTextRight,
    wrapText: wrapText,
    drawTextWrap: drawTextWrap,
    drawNumber: drawNumber,
    drawHex: drawHex,
    drawScore: drawScore,
    drawBox: drawBox,
    makeBoxTileset: makeBoxTileset,
    drawBar: drawBar,

    // 精靈
    getSprite: getSprite,
    setSprite: setSprite,
    hideSprite: hideSprite,
    hideAllSprites: hideAllSprites,
    moveSprite: moveSprite,
    setSpritePosition: setSpritePosition,
    findFreeSprite: findFreeSprite,
    countVisibleSprites: countVisibleSprites,
    spriteHeight: spriteHeight,
    evaluateScanlineSprites: evaluateScanlineSprites,
    spritesPerScanline: spritesPerScanline,
    overflowScanlines: overflowScanlines,
    rotateOam: rotateOam,
    defineMetasprite: defineMetasprite,
    metaspriteFromGrid: metaspriteFromGrid,
    drawMetasprite: drawMetasprite,
    createAnimator: createAnimator,
    spritesOverlap: spritesOverlap,
    spritePixelAt: spritePixelAt,
    spritesPixelCollide: spritesPixelCollide,
    spriteHitsSolid: spriteHitsSolid,

    // 色盤
    getPaletteEntry: getPaletteEntry,
    setPaletteEntry: setPaletteEntry,
    getPalette: getPalette,
    setPalette: setPalette,
    getAllPalettes: getAllPalettes,
    setAllPalettes: setAllPalettes,
    loadDefaultPalettes: loadDefaultPalettes,
    backdropIndex: backdropIndex,
    setBackdrop: setBackdrop,
    nearestMasterColor: nearestMasterColor,
    colorDistance: colorDistance,
    blendMasterColors: blendMasterColors,
    shiftBrightness: shiftBrightness,
    grayscaleMasterIndex: grayscaleMasterIndex,
    createPaletteFader: createPaletteFader,
    fadeToBlack: fadeToBlack,
    fadeFromBlack: fadeFromBlack,
    flashPalette: flashPalette,
    cyclePalette: cyclePalette,
    createPaletteCycler: createPaletteCycler,
    applyPalettePreset: applyPalettePreset,
    palettePresetNames: palettePresetNames,
    gradientPalette: gradientPalette,
    huePalette: huePalette,

    // Raster 特效
    makeScrollTable: makeScrollTable,
    sineWaveScroll: sineWaveScroll,
    splitScreenScroll: splitScreenScroll,
    parallaxScroll: parallaxScroll,
    shakeScroll: shakeScroll,
    gradientPaletteBands: gradientPaletteBands,
    skyGradientBands: skyGradientBands,
    wobbleMaskTable: wobbleMaskTable,

    // 後處理
    applyScanlines: applyScanlines,
    applyGrayscale: applyGrayscale,
    applyInvert: applyInvert,
    applySepia: applySepia,
    applyBrightness: applyBrightness,
    applyVignette: applyVignette,
    applyPaletteLimit: applyPaletteLimit,
    blendFrames: blendFrames,
    diffFrames: diffFrames,
    frameChecksum: frameChecksum,
    upscaleFramebuffer: upscaleFramebuffer,
    framebufferToRgba: framebufferToRgba,
    framebufferToPpm: framebufferToPpm,
    createCanvasRenderer: createCanvasRenderer,

    // 分析與除錯
    patternUsage: patternUsage,
    analyzeFrame: analyzeFrame,
    colorHistogram: colorHistogram,
    dominantColors: dominantColors,
    renderPatternTable: renderPatternTable,
    renderFullTilemap: renderFullTilemap,
    renderPaletteSwatches: renderPaletteSwatches,
    renderSpriteSheet: renderSpriteSheet,
    validateScene: validateScene,
    dumpVramHex: dumpVramHex,
    snapshotVram: snapshotVram,
    restoreVram: restoreVram,
    exportTilemapJson: exportTilemapJson,
    importTilemapJson: importTilemapJson
  };

})(typeof globalThis !== 'undefined' ? globalThis : this);
