// WhiskyBoss 主機 KC-8 — 精靈／圖磚編輯器 + 關卡編輯器
// 模型層（TileSet / SpriteSheet / Level / Project）完全不依賴 DOM，
// 可在 Node vm 中載入 emu-core.js 後直接測試；UI 層 mountEditor()
// 只在瀏覽器環境啟用。所有記憶體位址、色盤、圖磚編解碼都引用
// emu-core.js 的共用契約，不自行更改數值。
(function (global) {
  'use strict';
  var KOS = global.KOS = global.KOS || {};
  var emu = KOS.emu = KOS.emu || {};
  var Editor = emu.Editor = emu.Editor || {};

  Editor.VERSION = '1.0.0';
  Editor.TILE_COUNT = emu.TILE_COUNT || 256;
  Editor.TILE_W = emu.TILE_W || 8;
  Editor.TILE_H = emu.TILE_H || 8;
  Editor.PALETTE_COUNT = emu.PALETTE_COUNT || 8;
  Editor.COLORS_PER_PALETTE = emu.COLORS_PER_PALETTE || 4;
  Editor.MAX_LEVEL_W = 128;
  Editor.MAX_LEVEL_H = 64;
  Editor.DEFAULT_LEVEL_W = 32;
  Editor.DEFAULT_LEVEL_H = 30;
  Editor.HISTORY_LIMIT = 100;

  /* ============================================================
   * 共用小工具
   * ============================================================ */
  function clamp(v, lo, hi) {
    v = Number(v);
    if (!isFinite(v)) v = lo;
    return v < lo ? lo : (v > hi ? hi : v);
  }
  function clampInt(v, lo, hi) { return Math.round(clamp(v, lo, hi)); }
  function isArrayLike(v) {
    return !!v && typeof v.length === 'number' && typeof v !== 'string';
  }
  function toArray(v) {
    var out = [];
    if (!isArrayLike(v)) return out;
    for (var i = 0; i < v.length; i++) out.push(v[i]);
    return out;
  }
  function clonePlain(v) {
    if (v === null || typeof v !== 'object') return v;
    if (v instanceof Uint8Array) return new Uint8Array(v);
    if (Array.isArray(v)) {
      var arr = [];
      for (var i = 0; i < v.length; i++) arr.push(clonePlain(v[i]));
      return arr;
    }
    var obj = {};
    for (var k in v) {
      if (Object.prototype.hasOwnProperty.call(v, k)) obj[k] = clonePlain(v[k]);
    }
    return obj;
  }
  function pad2(v) {
    var s = (v & 0xFF).toString(16).toUpperCase();
    return s.length < 2 ? '0' + s : s;
  }
  function hexByte(v) { return '$' + pad2(v); }
  function hexWord(v) {
    var s = (v & 0xFFFF).toString(16).toUpperCase();
    while (s.length < 4) s = '0' + s;
    return '$' + s;
  }
  // 組譯標籤只能用英數與底線；中文名稱轉成穩定的雜湊後綴避免碰撞。
  function sanitizeLabel(name, fallback) {
    var s = String(name == null ? '' : name).trim();
    var out = '';
    var i;
    for (i = 0; i < s.length; i++) {
      var ch = s[i];
      if (/[A-Za-z0-9_]/.test(ch)) out += ch;
      else if (ch === ' ' || ch === '-' || ch === '.') out += '_';
    }
    out = out.replace(/_+/g, '_').replace(/^_+|_+$/g, '');
    if (out && /[^\x00-\x7F]/.test(s)) {
      // 原名含中文等非 ASCII 字元被剝除時，補雜湊後綴避免標籤碰撞。
      var hh = 0x811C9DC5;
      for (i = 0; i < s.length; i++) {
        hh ^= s.charCodeAt(i) & 0xFF;
        hh = Math.imul(hh, 0x01000193) >>> 0;
      }
      out = out + '_' + hh.toString(16).toUpperCase().slice(0, 6);
    }
    if (!out) {
      var h = 0x811C9DC5;
      for (i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i) & 0xFF;
        h = Math.imul(h, 0x01000193) >>> 0;
      }
      out = (fallback || 'data') + '_' + h.toString(16).toUpperCase();
    }
    if (/^[0-9]/.test(out)) out = '_' + out;
    return out;
  }
  function commentSafe(text) {
    return String(text == null ? '' : text).replace(/[\r\n]+/g, ' ');
  }
  function nowIso() {
    try { return new Date().toISOString(); } catch (e) { return ''; }
  }
  function bytesToB64(bytes) {
    if (emu.bytesToBase64) return emu.bytesToBase64(bytes);
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i] & 0xFF);
    if (typeof btoa === 'function') return btoa(bin);
    throw new Error('此環境不支援 base64 編碼');
  }
  function b64ToBytes(text) {
    if (emu.base64ToBytes) return emu.base64ToBytes(text);
    if (typeof atob === 'function') {
      var bin = atob(String(text || ''));
      var out = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) & 0xFF;
      return out;
    }
    throw new Error('此環境不支援 base64 解碼');
  }
  // 簡單 RLE：[值, 連續數] 配對，連續數 1-255。地圖大多是重複圖磚，
  // 壓縮效果很好，序列化檔案不會被 128x64 的原始陣列撐爆。
  function rleEncode(bytes) {
    var out = [];
    var i = 0;
    while (i < bytes.length) {
      var v = bytes[i] & 0xFF;
      var run = 1;
      while (i + run < bytes.length && (bytes[i + run] & 0xFF) === v && run < 255) run++;
      out.push(v, run);
      i += run;
    }
    return new Uint8Array(out);
  }
  function rleDecode(bytes, expectedLength) {
    var out = [];
    for (var i = 0; i + 1 < bytes.length; i += 2) {
      var v = bytes[i] & 0xFF;
      var run = bytes[i + 1] & 0xFF;
      for (var j = 0; j < run; j++) out.push(v);
    }
    var result = new Uint8Array(expectedLength || out.length);
    result.set(out.slice(0, result.length));
    return result;
  }
  function fnvHash(bytes) {
    if (emu.checksum) return emu.checksum(bytes);
    var h = 0x811C9DC5;
    for (var i = 0; i < bytes.length; i++) {
      h ^= bytes[i];
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }
  // 把位元組陣列格式化成組譯 .byte 列（每列 perRow 個）。
  function asmByteLines(bytes, perRow, indent) {
    perRow = perRow || 16;
    indent = indent == null ? '  ' : indent;
    var lines = [];
    for (var i = 0; i < bytes.length; i += perRow) {
      var parts = [];
      for (var j = i; j < Math.min(i + perRow, bytes.length); j++) {
        parts.push(hexByte(bytes[j]));
      }
      lines.push(indent + '.byte ' + parts.join(','));
    }
    if (!lines.length) lines.push(indent + '.byte $00');
    return lines;
  }
  function parseAsmBytes(text) {
    // 從組譯原始碼撈出所有 .byte 後面的數字（$XX、0xXX、十進位）。
    var out = [];
    var lines = String(text || '').split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].replace(/;.*$/, '');
      var m = line.match(/\.byte\s+(.+)$/i);
      if (!m) continue;
      var parts = m[1].split(',');
      for (var j = 0; j < parts.length; j++) {
        var tok = parts[j].trim();
        if (!tok) continue;
        var v;
        if (tok[0] === '$') v = parseInt(tok.slice(1), 16);
        else if (/^0x/i.test(tok)) v = parseInt(tok, 16);
        else if (/^-?\d+$/.test(tok)) v = parseInt(tok, 10);
        else continue;
        if (isFinite(v)) out.push(v & 0xFF);
      }
    }
    return new Uint8Array(out);
  }

  /* ============================================================
   * 顏色工具（主色盤 64 色）
   * ============================================================ */
  Editor.masterColorCss = function (index) {
    if (emu.colorToCss) return emu.colorToCss(index);
    var rgb = (emu.MASTER_PALETTE || [])[index & 0x3F] || 0;
    var s = rgb.toString(16).toUpperCase();
    while (s.length < 6) s = '0' + s;
    return '#' + s;
  };
  Editor.masterColorRgb = function (index) {
    var rgb = (emu.MASTER_PALETTE || [])[index & 0x3F] || 0;
    return { r: (rgb >> 16) & 0xFF, g: (rgb >> 8) & 0xFF, b: rgb & 0xFF };
  };
  Editor.nearestMasterColor = function (r, g, b) {
    var pal = emu.MASTER_PALETTE || [];
    var best = 0;
    var bestDist = Infinity;
    for (var i = 0; i < pal.length; i++) {
      // 主色盤有重複的黑/白（硬體保留位），跳過靠後的重複項，
      // 讓量化結果落在 canonical 索引上。
      var dup = false;
      for (var k = 0; k < i; k++) if (pal[k] === pal[i]) { dup = true; break; }
      if (dup) continue;
      var c = Editor.masterColorRgb(i);
      // 加權距離近似人眼敏感度（紅綠權重較高）。
      var dr = r - c.r, dg = g - c.g, db = b - c.b;
      var dist = dr * dr * 3 + dg * dg * 4 + db * db * 2;
      if (dist < bestDist) { bestDist = dist; best = i; }
    }
    return best;
  };
  Editor.colorDistance = function (indexA, indexB) {
    var a = Editor.masterColorRgb(indexA);
    var b = Editor.masterColorRgb(indexB);
    var dr = a.r - b.r, dg = a.g - b.g, db = a.b - b.b;
    return Math.sqrt(dr * dr * 3 + dg * dg * 4 + db * db * 2);
  };
  Editor.defaultPalettes = function () {
    var ram = emu.DEFAULT_PALRAM || [];
    var out = [];
    for (var p = 0; p < Editor.PALETTE_COUNT; p++) {
      var row = [];
      for (var c = 0; c < Editor.COLORS_PER_PALETTE; c++) {
        row.push((ram[p * 4 + c] || 0) & 0x3F);
      }
      out.push(row);
    }
    return out;
  };
  Editor.normalizePalettes = function (input) {
    var out = Editor.defaultPalettes();
    if (!isArrayLike(input)) return out;
    // 接受 8x4 二維陣列，或扁平的 32 個色盤 RAM 值。
    var flat = input.length && !isArrayLike(input[0]);
    for (var p = 0; p < Editor.PALETTE_COUNT; p++) {
      for (var c = 0; c < Editor.COLORS_PER_PALETTE; c++) {
        var v = flat ? input[p * 4 + c] : (input[p] ? input[p][c] : undefined);
        if (v != null && isFinite(v)) out[p][c] = clampInt(v, 0, 63);
      }
    }
    return out;
  };

  /* ============================================================
   * 通用 undo/redo 歷史（快照式，有上限）
   * snapshotFn 必須回傳可獨立保存的深拷貝；restoreFn 把快照套回。
   * beginBatch/endBatch 讓一筆連續筆觸只佔一個歷史格。
   * ============================================================ */
  function createHistory(limit, snapshotFn, restoreFn) {
    var undoStack = [];
    var redoStack = [];
    var batchDepth = 0;
    var batchPushed = false;
    limit = clampInt(limit || Editor.HISTORY_LIMIT, 1, 1000);
    var history = {
      limit: limit,
      push: function (label) {
        if (batchDepth > 0) {
          if (batchPushed) return false;
          batchPushed = true;
        }
        undoStack.push({ label: label || '', state: snapshotFn() });
        while (undoStack.length > limit) undoStack.shift();
        redoStack.length = 0;
        return true;
      },
      beginBatch: function () {
        if (batchDepth === 0) batchPushed = false;
        batchDepth++;
      },
      endBatch: function () {
        if (batchDepth > 0) batchDepth--;
        if (batchDepth === 0) batchPushed = false;
      },
      inBatch: function () { return batchDepth > 0; },
      undo: function () {
        if (!undoStack.length) return false;
        var entry = undoStack.pop();
        redoStack.push({ label: entry.label, state: snapshotFn() });
        restoreFn(entry.state);
        return true;
      },
      redo: function () {
        if (!redoStack.length) return false;
        var entry = redoStack.pop();
        undoStack.push({ label: entry.label, state: snapshotFn() });
        restoreFn(entry.state);
        return true;
      },
      canUndo: function () { return undoStack.length > 0; },
      canRedo: function () { return redoStack.length > 0; },
      undoLabel: function () {
        return undoStack.length ? undoStack[undoStack.length - 1].label : '';
      },
      redoLabel: function () {
        return redoStack.length ? redoStack[redoStack.length - 1].label : '';
      },
      clear: function () {
        undoStack.length = 0;
        redoStack.length = 0;
        batchDepth = 0;
        batchPushed = false;
      },
      depth: function () {
        return { undo: undoStack.length, redo: redoStack.length };
      }
    };
    return history;
  }
  Editor._createHistory = createHistory;

  /* ============================================================
   * 幾何工具：Bresenham 直線、矩形、橢圓、泛洪
   * 全部以 callback(x,y) 回報格子，tile 與 level 共用。
   * ============================================================ */
  function linePoints(x0, y0, x1, y1) {
    var points = [];
    var dx = Math.abs(x1 - x0);
    var dy = Math.abs(y1 - y0);
    var sx = x0 < x1 ? 1 : -1;
    var sy = y0 < y1 ? 1 : -1;
    var err = dx - dy;
    var x = x0, y = y0;
    var guard = 0;
    while (guard++ < 100000) {
      points.push({ x: x, y: y });
      if (x === x1 && y === y1) break;
      var e2 = 2 * err;
      if (e2 > -dy) { err -= dy; x += sx; }
      if (e2 < dx) { err += dx; y += sy; }
    }
    return points;
  }
  Editor.linePoints = linePoints;
  function rectPoints(x0, y0, x1, y1, filled) {
    var points = [];
    var xa = Math.min(x0, x1), xb = Math.max(x0, x1);
    var ya = Math.min(y0, y1), yb = Math.max(y0, y1);
    for (var y = ya; y <= yb; y++) {
      for (var x = xa; x <= xb; x++) {
        if (filled || x === xa || x === xb || y === ya || y === yb) {
          points.push({ x: x, y: y });
        }
      }
    }
    return points;
  }
  Editor.rectPoints = rectPoints;
  function ellipsePoints(cx, cy, rx, ry, filled) {
    var points = [];
    var seen = {};
    function add(x, y) {
      var key = x + ',' + y;
      if (!seen[key]) { seen[key] = true; points.push({ x: x, y: y }); }
    }
    if (filled) {
      for (var y = -ry; y <= ry; y++) {
        for (var x = -rx; x <= rx; x++) {
          var nx = rx === 0 ? 0 : x / rx;
          var ny = ry === 0 ? 0 : y / ry;
          if (nx * nx + ny * ny <= 1.0001) add(cx + x, cy + y);
        }
      }
      return points;
    }
    // 中點橢圓演算法
    var rx2 = rx * rx, ry2 = ry * ry;
    var px = 0, py = ry;
    var d1 = ry2 - rx2 * ry + 0.25 * rx2;
    var dx = 2 * ry2 * px, dy = 2 * rx2 * py;
    while (dx < dy) {
      add(cx + px, cy + py); add(cx - px, cy + py);
      add(cx + px, cy - py); add(cx - px, cy - py);
      if (d1 < 0) { px++; dx += 2 * ry2; d1 += dx + ry2; }
      else { px++; py--; dx += 2 * ry2; dy -= 2 * rx2; d1 += dx - dy + ry2; }
    }
    var d2 = ry2 * (px + 0.5) * (px + 0.5) + rx2 * (py - 1) * (py - 1) - rx2 * ry2;
    while (py >= 0) {
      add(cx + px, cy + py); add(cx - px, cy + py);
      add(cx + px, cy - py); add(cx - px, cy - py);
      if (d2 > 0) { py--; dy -= 2 * rx2; d2 += rx2 - dy; }
      else { py--; px++; dx += 2 * ry2; dy -= 2 * rx2; d2 += dx - dy + rx2; }
    }
    return points;
  }
  Editor.ellipsePoints = ellipsePoints;
  // 泛洪收集：get(x,y) 回傳比對值，inBounds(x,y) 判斷範圍。
  // 回傳與起點同值且四連通的格子清單（不直接修改資料）。
  function floodRegion(sx, sy, get, inBounds, diagonal) {
    if (!inBounds(sx, sy)) return [];
    var target = get(sx, sy);
    var seen = {};
    var region = [];
    var stack = [{ x: sx, y: sy }];
    var dirs = diagonal
      ? [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]
      : [[1, 0], [-1, 0], [0, 1], [0, -1]];
    while (stack.length) {
      var cur = stack.pop();
      var key = cur.x + ',' + cur.y;
      if (seen[key]) continue;
      if (!inBounds(cur.x, cur.y)) continue;
      if (get(cur.x, cur.y) !== target) continue;
      seen[key] = true;
      region.push(cur);
      for (var i = 0; i < dirs.length; i++) {
        stack.push({ x: cur.x + dirs[i][0], y: cur.y + dirs[i][1] });
      }
    }
    return region;
  }
  Editor.floodRegion = floodRegion;

  /* ============================================================
   * TileSet 圖磚集模型
   * 256 張 8x8 圖磚，每像素 0-3（色盤內索引），8 組 4 色色盤
   * （主色盤索引）。像素以 Uint8Array(64) 列優先保存，編碼成
   * pattern bytes 時走 emu.encodeTile 的 2bpp 契約。
   * ============================================================ */
  function emptyTile() { return new Uint8Array(64); }
  function normalizePixels(input) {
    var out = emptyTile();
    if (!isArrayLike(input)) return out;
    for (var i = 0; i < 64 && i < input.length; i++) out[i] = input[i] & 3;
    return out;
  }
  function tileIsEmpty(pixels) {
    for (var i = 0; i < 64; i++) if (pixels[i]) return false;
    return true;
  }
  function pixelsFromStrings(rows) {
    var out = emptyTile();
    if (!isArrayLike(rows)) return out;
    for (var y = 0; y < 8; y++) {
      var row = rows[y];
      if (typeof row !== 'string') continue;
      for (var x = 0; x < 8 && x < row.length; x++) {
        var ch = row[x];
        if (ch === '.' || ch === '0' || ch === ' ') out[y * 8 + x] = 0;
        else if (ch >= '1' && ch <= '3') out[y * 8 + x] = ch.charCodeAt(0) - 48;
        else if (ch === '#') out[y * 8 + x] = 3;
        else if (ch === '+' || ch === 'o' || ch === 'O') out[y * 8 + x] = 2;
        else if (ch === '-' || ch === ':') out[y * 8 + x] = 1;
        else out[y * 8 + x] = 0;
      }
    }
    return out;
  }
  Editor.pixelsFromStrings = pixelsFromStrings;
  function pixelsToStrings(pixels) {
    var chars = ['.', '1', '2', '3'];
    var rows = [];
    for (var y = 0; y < 8; y++) {
      var row = '';
      for (var x = 0; x < 8; x++) row += chars[pixels[y * 8 + x] & 3];
      rows.push(row);
    }
    return rows;
  }
  Editor.pixelsToStrings = pixelsToStrings;

  Editor.createTileSet = function (opts) {
    opts = opts || {};
    var tiles = [];
    var i;
    for (i = 0; i < Editor.TILE_COUNT; i++) tiles.push(emptyTile());
    var tileNames = [];
    for (i = 0; i < Editor.TILE_COUNT; i++) tileNames.push('');

    var ts = {
      name: opts.name || '未命名圖磚集',
      tiles: tiles,
      palettes: Editor.normalizePalettes(opts.palettes),
      tileNames: tileNames,
      meta: clonePlain(opts.meta || {})
    };

    function snapshot() {
      var copy = [];
      for (var j = 0; j < tiles.length; j++) copy.push(new Uint8Array(tiles[j]));
      return {
        tiles: copy,
        palettes: clonePlain(ts.palettes),
        tileNames: tileNames.slice(),
        name: ts.name
      };
    }
    function restore(state) {
      for (var j = 0; j < tiles.length; j++) tiles[j].set(state.tiles[j]);
      ts.palettes = clonePlain(state.palettes);
      for (var k = 0; k < tileNames.length; k++) tileNames[k] = state.tileNames[k] || '';
      ts.name = state.name;
    }
    var history = createHistory(opts.historyLimit, snapshot, restore);
    ts.history = history;
    function push(label, callOpts) {
      if (callOpts && callOpts.noHistory) return;
      history.push(label);
    }
    ts.beginBatch = function () { history.beginBatch(); };
    ts.endBatch = function () { history.endBatch(); };
    ts.undo = function () { return history.undo(); };
    ts.redo = function () { return history.redo(); };
    ts.canUndo = function () { return history.canUndo(); };
    ts.canRedo = function () { return history.canRedo(); };
    ts.clearHistory = function () { history.clear(); };

    function validTile(tile) {
      return Number.isInteger(tile) && tile >= 0 && tile < Editor.TILE_COUNT;
    }
    ts.validTile = validTile;
    function requireTile(tile) {
      if (!validTile(tile)) throw new Error('圖磚編號超出範圍：' + tile);
      return tile;
    }
    function inTile(x, y) { return x >= 0 && x < 8 && y >= 0 && y < 8; }
    ts.inTile = inTile;

    // getTile 回傳拷貝，外部改動不會污染模型；需要直接參照用 getTileRef。
    ts.getTile = function (tile) {
      requireTile(tile);
      return new Uint8Array(tiles[tile]);
    };
    ts.getTileRef = function (tile) {
      requireTile(tile);
      return tiles[tile];
    };
    ts.setTile = function (tile, pixels, callOpts) {
      requireTile(tile);
      push('設定圖磚 ' + tile, callOpts);
      tiles[tile].set(normalizePixels(pixels));
      return ts;
    };
    ts.getPixel = function (tile, x, y) {
      requireTile(tile);
      if (!inTile(x, y)) return 0;
      return tiles[tile][y * 8 + x] & 3;
    };
    ts.setPixel = function (tile, x, y, value, callOpts) {
      requireTile(tile);
      if (!inTile(x, y)) return false;
      var v = value & 3;
      if (tiles[tile][y * 8 + x] === v) return false;
      push('繪製像素', callOpts);
      tiles[tile][y * 8 + x] = v;
      return true;
    };
    // 筆刷：size 為邊長（1/2/3），以 (x,y) 為左上角。
    ts.brush = function (tile, x, y, value, size, callOpts) {
      requireTile(tile);
      size = clampInt(size || 1, 1, 8);
      var changed = 0;
      history.beginBatch();
      for (var dy = 0; dy < size; dy++) {
        for (var dx = 0; dx < size; dx++) {
          if (ts.setPixel(tile, x + dx, y + dy, value, callOpts)) changed++;
        }
      }
      history.endBatch();
      return changed;
    };
    ts.fillTile = function (tile, value, callOpts) {
      requireTile(tile);
      push('填滿圖磚 ' + tile, callOpts);
      tiles[tile].fill(value & 3);
      return ts;
    };
    ts.clearTile = function (tile, callOpts) {
      return ts.fillTile(tile, 0, callOpts);
    };
    ts.clearAll = function (callOpts) {
      push('清除全部圖磚', callOpts);
      for (var j = 0; j < tiles.length; j++) tiles[j].fill(0);
      return ts;
    };
    ts.copyTile = function (from, to, callOpts) {
      requireTile(from); requireTile(to);
      if (from === to) return ts;
      push('複製圖磚 ' + from + ' → ' + to, callOpts);
      tiles[to].set(tiles[from]);
      tileNames[to] = tileNames[from];
      return ts;
    };
    ts.swapTiles = function (a, b, callOpts) {
      requireTile(a); requireTile(b);
      if (a === b) return ts;
      push('交換圖磚 ' + a + ' ↔ ' + b, callOpts);
      var tmp = new Uint8Array(tiles[a]);
      tiles[a].set(tiles[b]);
      tiles[b].set(tmp);
      var nameTmp = tileNames[a];
      tileNames[a] = tileNames[b];
      tileNames[b] = nameTmp;
      return ts;
    };
    function transformTile(tile, label, fn, callOpts) {
      requireTile(tile);
      var src = new Uint8Array(tiles[tile]);
      var dst = emptyTile();
      for (var y = 0; y < 8; y++) {
        for (var x = 0; x < 8; x++) {
          var p = fn(x, y);
          if (p && inTile(p.x, p.y)) dst[p.y * 8 + p.x] = src[y * 8 + x];
        }
      }
      push(label, callOpts);
      tiles[tile].set(dst);
      return ts;
    }
    ts.flipTileH = function (tile, callOpts) {
      return transformTile(tile, '水平翻轉圖磚 ' + tile, function (x, y) {
        return { x: 7 - x, y: y };
      }, callOpts);
    };
    ts.flipTileV = function (tile, callOpts) {
      return transformTile(tile, '垂直翻轉圖磚 ' + tile, function (x, y) {
        return { x: x, y: 7 - y };
      }, callOpts);
    };
    // dir: 1 順時針 90°，-1 逆時針，2 旋轉 180°。
    ts.rotateTile = function (tile, dir, callOpts) {
      dir = dir == null ? 1 : dir;
      if (dir === 2 || dir === -2) {
        return transformTile(tile, '旋轉圖磚 ' + tile + ' 180°', function (x, y) {
          return { x: 7 - x, y: 7 - y };
        }, callOpts);
      }
      if (dir < 0) {
        return transformTile(tile, '逆時針旋轉圖磚 ' + tile, function (x, y) {
          return { x: y, y: 7 - x };
        }, callOpts);
      }
      return transformTile(tile, '順時針旋轉圖磚 ' + tile, function (x, y) {
        return { x: 7 - y, y: x };
      }, callOpts);
    };
    ts.shiftTile = function (tile, dx, dy, wrap, callOpts) {
      requireTile(tile);
      dx = clampInt(dx || 0, -7, 7);
      dy = clampInt(dy || 0, -7, 7);
      var src = new Uint8Array(tiles[tile]);
      var dst = emptyTile();
      for (var y = 0; y < 8; y++) {
        for (var x = 0; x < 8; x++) {
          var nx = x + dx, ny = y + dy;
          if (wrap) {
            nx = ((nx % 8) + 8) % 8;
            ny = ((ny % 8) + 8) % 8;
          }
          if (inTile(nx, ny)) dst[ny * 8 + nx] = src[y * 8 + x];
        }
      }
      push('位移圖磚 ' + tile, callOpts);
      tiles[tile].set(dst);
      return ts;
    };
    ts.invertTile = function (tile, callOpts) {
      requireTile(tile);
      push('反轉圖磚 ' + tile, callOpts);
      for (var j = 0; j < 64; j++) tiles[tile][j] = 3 - tiles[tile][j];
      return ts;
    };
    ts.replaceColor = function (tile, from, to, callOpts) {
      requireTile(tile);
      from &= 3; to &= 3;
      if (from === to) return 0;
      var changed = 0;
      for (var j = 0; j < 64; j++) if (tiles[tile][j] === from) changed++;
      if (!changed) return 0;
      push('替換顏色 ' + from + ' → ' + to, callOpts);
      for (var k = 0; k < 64; k++) {
        if (tiles[tile][k] === from) tiles[tile][k] = to;
      }
      return changed;
    };
    // 把兩種顏色互換（replaceColor 連做兩次會互相吃掉，這裡一次完成）。
    ts.swapColors = function (tile, a, b, callOpts) {
      requireTile(tile);
      a &= 3; b &= 3;
      if (a === b) return 0;
      push('互換顏色 ' + a + ' ↔ ' + b, callOpts);
      var changed = 0;
      for (var j = 0; j < 64; j++) {
        if (tiles[tile][j] === a) { tiles[tile][j] = b; changed++; }
        else if (tiles[tile][j] === b) { tiles[tile][j] = a; changed++; }
      }
      return changed;
    };
    // 顏色循環位移：0→1→2→3→0（steps 可負）。
    ts.cycleColors = function (tile, steps, callOpts) {
      requireTile(tile);
      steps = ((clampInt(steps == null ? 1 : steps, -3, 3) % 4) + 4) % 4;
      if (!steps) return ts;
      push('循環顏色圖磚 ' + tile, callOpts);
      for (var j = 0; j < 64; j++) tiles[tile][j] = (tiles[tile][j] + steps) & 3;
      return ts;
    };
    ts.floodFill = function (tile, x, y, value, callOpts) {
      requireTile(tile);
      if (!inTile(x, y)) return 0;
      var v = value & 3;
      if (tiles[tile][y * 8 + x] === v) return 0;
      var region = floodRegion(x, y, function (px, py) {
        return tiles[tile][py * 8 + px];
      }, inTile, !!(callOpts && callOpts.diagonal));
      push('填色圖磚 ' + tile, callOpts);
      for (var j = 0; j < region.length; j++) {
        tiles[tile][region[j].y * 8 + region[j].x] = v;
      }
      return region.length;
    };
    ts.drawLine = function (tile, x0, y0, x1, y1, value, callOpts) {
      requireTile(tile);
      var points = linePoints(x0, y0, x1, y1);
      var changed = 0;
      history.beginBatch();
      for (var j = 0; j < points.length; j++) {
        if (ts.setPixel(tile, points[j].x, points[j].y, value, callOpts)) changed++;
      }
      history.endBatch();
      return changed;
    };
    ts.drawRect = function (tile, x0, y0, x1, y1, value, filled, callOpts) {
      requireTile(tile);
      var points = rectPoints(x0, y0, x1, y1, !!filled);
      var changed = 0;
      history.beginBatch();
      for (var j = 0; j < points.length; j++) {
        if (ts.setPixel(tile, points[j].x, points[j].y, value, callOpts)) changed++;
      }
      history.endBatch();
      return changed;
    };
    ts.drawEllipse = function (tile, cx, cy, rx, ry, value, filled, callOpts) {
      requireTile(tile);
      var points = ellipsePoints(cx, cy, Math.abs(rx), Math.abs(ry), !!filled);
      var changed = 0;
      history.beginBatch();
      for (var j = 0; j < points.length; j++) {
        if (ts.setPixel(tile, points[j].x, points[j].y, value, callOpts)) changed++;
      }
      history.endBatch();
      return changed;
    };
    // 對稱繪製：畫一點同時鏡射到其他象限（做花紋/圖示很好用）。
    ts.symmetryPixel = function (tile, x, y, value, mode, callOpts) {
      requireTile(tile);
      mode = mode || 'both';
      var points = [{ x: x, y: y }];
      if (mode === 'h' || mode === 'both' || mode === 'quad') {
        points.push({ x: 7 - x, y: y });
      }
      if (mode === 'v' || mode === 'both' || mode === 'quad') {
        points.push({ x: x, y: 7 - y });
      }
      if (mode === 'both' || mode === 'quad') {
        points.push({ x: 7 - x, y: 7 - y });
      }
      var changed = 0;
      history.beginBatch();
      for (var j = 0; j < points.length; j++) {
        if (ts.setPixel(tile, points[j].x, points[j].y, value, callOpts)) changed++;
      }
      history.endBatch();
      return changed;
    };
    // 描邊：非透明像素周圍的透明像素填上 outline 色。
    ts.outlineTile = function (tile, value, callOpts) {
      requireTile(tile);
      var src = new Uint8Array(tiles[tile]);
      var v = value & 3;
      var changed = 0;
      var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      push('描邊圖磚 ' + tile, callOpts);
      for (var y = 0; y < 8; y++) {
        for (var x = 0; x < 8; x++) {
          if (src[y * 8 + x] !== 0) continue;
          for (var d = 0; d < 4; d++) {
            var nx = x + dirs[d][0], ny = y + dirs[d][1];
            if (inTile(nx, ny) && src[ny * 8 + nx] !== 0) {
              tiles[tile][y * 8 + x] = v;
              changed++;
              break;
            }
          }
        }
      }
      return changed;
    };
    // 抖動填色：棋盤格交錯兩色，模擬中間色。
    ts.ditherTile = function (tile, colorA, colorB, callOpts) {
      requireTile(tile);
      push('抖動填色圖磚 ' + tile, callOpts);
      for (var y = 0; y < 8; y++) {
        for (var x = 0; x < 8; x++) {
          tiles[tile][y * 8 + x] = ((x + y) % 2 === 0 ? colorA : colorB) & 3;
        }
      }
      return ts;
    };
    ts.gradientTile = function (tile, direction, callOpts) {
      requireTile(tile);
      direction = direction || 'v';
      push('漸層圖磚 ' + tile, callOpts);
      for (var y = 0; y < 8; y++) {
        for (var x = 0; x < 8; x++) {
          var t = direction === 'h' ? x : (direction === 'd' ? (x + y) / 2 : y);
          tiles[tile][y * 8 + x] = clampInt(Math.floor(t / 2), 0, 3);
        }
      }
      return ts;
    };
    // 可種子隨機雜訊（做岩石/星空紋理），density 0-1。
    ts.noiseTile = function (tile, seed, density, colors, callOpts) {
      requireTile(tile);
      var rng = emu.createRng ? emu.createRng(seed || 1) : null;
      var rand = rng ? function () { return rng.float(); }
        : function () { return Math.random(); };
      density = clamp(density == null ? 0.5 : density, 0, 1);
      colors = isArrayLike(colors) && colors.length ? toArray(colors) : [1, 2, 3];
      push('雜訊圖磚 ' + tile, callOpts);
      for (var j = 0; j < 64; j++) {
        tiles[tile][j] = rand() < density
          ? (colors[Math.floor(rand() * colors.length)] & 3) : 0;
      }
      return ts;
    };

    /* ---- 色盤操作 ---- */
    ts.getPalette = function (palette) {
      palette = clampInt(palette, 0, Editor.PALETTE_COUNT - 1);
      return ts.palettes[palette].slice();
    };
    ts.setPalette = function (palette, colors, callOpts) {
      palette = clampInt(palette, 0, Editor.PALETTE_COUNT - 1);
      push('設定色盤 ' + palette, callOpts);
      for (var c = 0; c < 4; c++) {
        if (colors && colors[c] != null) {
          ts.palettes[palette][c] = clampInt(colors[c], 0, 63);
        }
      }
      return ts;
    };
    ts.getPaletteColor = function (palette, slot) {
      palette = clampInt(palette, 0, Editor.PALETTE_COUNT - 1);
      slot = clampInt(slot, 0, 3);
      return ts.palettes[palette][slot];
    };
    ts.setPaletteColor = function (palette, slot, masterIndex, callOpts) {
      palette = clampInt(palette, 0, Editor.PALETTE_COUNT - 1);
      slot = clampInt(slot, 0, 3);
      var v = clampInt(masterIndex, 0, 63);
      if (ts.palettes[palette][slot] === v) return false;
      push('設定色盤顏色', callOpts);
      ts.palettes[palette][slot] = v;
      // 硬體上每組第 0 色共用底色：同步全部色盤的 slot 0，
      // 避免預覽與實機不一致（可用 opts.noSyncBackdrop 關閉）。
      if (slot === 0 && !(callOpts && callOpts.noSyncBackdrop)) {
        for (var p = 0; p < Editor.PALETTE_COUNT; p++) ts.palettes[p][0] = v;
      }
      return true;
    };
    ts.paletteRam = function () {
      var out = [];
      for (var p = 0; p < Editor.PALETTE_COUNT; p++) {
        for (var c = 0; c < 4; c++) out.push(ts.palettes[p][c] & 0x3F);
      }
      return out;
    };
    ts.setPaletteRam = function (ram, callOpts) {
      push('設定色盤 RAM', callOpts);
      ts.palettes = Editor.normalizePalettes(ram);
      return ts;
    };
    ts.resetPalettes = function (callOpts) {
      push('重設色盤', callOpts);
      ts.palettes = Editor.defaultPalettes();
      return ts;
    };
    // 把某組色盤整體換成最接近的灰階（檢查明暗對比用）。
    ts.grayscalePalette = function (palette, callOpts) {
      palette = clampInt(palette, 0, Editor.PALETTE_COUNT - 1);
      var grays = [0x0F, 0x00, 0x10, 0x30];
      var colors = [];
      for (var c = 0; c < 4; c++) {
        var rgb = Editor.masterColorRgb(ts.palettes[palette][c]);
        var lum = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
        var best = grays[0], bestDiff = Infinity;
        for (var g = 0; g < grays.length; g++) {
          var grgb = Editor.masterColorRgb(grays[g]);
          var diff = Math.abs(grgb.r - lum);
          if (diff < bestDiff) { bestDiff = diff; best = grays[g]; }
        }
        colors.push(best);
      }
      return ts.setPalette(palette, colors, callOpts);
    };

    /* ---- 查詢與統計 ---- */
    ts.isEmptyTile = function (tile) {
      requireTile(tile);
      return tileIsEmpty(tiles[tile]);
    };
    ts.usedTileIndices = function () {
      var out = [];
      for (var j = 0; j < tiles.length; j++) {
        if (!tileIsEmpty(tiles[j])) out.push(j);
      }
      return out;
    };
    ts.countUsed = function () { return ts.usedTileIndices().length; };
    ts.firstEmptyTile = function () {
      for (var j = 0; j < tiles.length; j++) {
        if (tileIsEmpty(tiles[j])) return j;
      }
      return -1;
    };
    ts.colorHistogram = function (tile) {
      var hist = [0, 0, 0, 0];
      if (tile != null) {
        requireTile(tile);
        for (var j = 0; j < 64; j++) hist[tiles[tile][j] & 3]++;
        return hist;
      }
      for (var t = 0; t < tiles.length; t++) {
        for (var k = 0; k < 64; k++) hist[tiles[t][k] & 3]++;
      }
      return hist;
    };
    ts.findDuplicates = function () {
      var seen = {};
      var dupes = [];
      for (var j = 0; j < tiles.length; j++) {
        if (tileIsEmpty(tiles[j])) continue;
        var key = fnvHash(tiles[j]) + ':' + tiles[j].join(',');
        if (seen[key] != null) dupes.push({ tile: j, duplicateOf: seen[key] });
        else seen[key] = j;
      }
      return dupes;
    };
    ts.findTile = function (pixels) {
      var target = normalizePixels(pixels);
      for (var j = 0; j < tiles.length; j++) {
        var same = true;
        for (var k = 0; k < 64; k++) {
          if (tiles[j][k] !== target[k]) { same = false; break; }
        }
        if (same) return j;
      }
      return -1;
    };
    ts.stats = function () {
      return {
        name: ts.name,
        usedTiles: ts.countUsed(),
        emptyTiles: Editor.TILE_COUNT - ts.countUsed(),
        duplicates: ts.findDuplicates().length,
        histogram: ts.colorHistogram(),
        patternBytes: Editor.TILE_COUNT * (emu.TILE_BYTES || 16),
        checksum: fnvHash(ts.toPatternBytes())
      };
    };
    ts.setTileName = function (tile, name, callOpts) {
      requireTile(tile);
      push('命名圖磚 ' + tile, callOpts);
      tileNames[tile] = String(name || '');
      return ts;
    };
    ts.getTileName = function (tile) {
      requireTile(tile);
      return tileNames[tile] || '';
    };
    ts.clone = function () {
      var copy = Editor.createTileSet({ name: ts.name, meta: ts.meta });
      copy.deserialize(ts.serialize());
      copy.clearHistory();
      return copy;
    };
    ts.equals = function (other) {
      if (!other || !other.toPatternBytes) return false;
      var a = ts.toPatternBytes();
      var b = other.toPatternBytes();
      if (a.length !== b.length) return false;
      for (var j = 0; j < a.length; j++) if (a[j] !== b[j]) return false;
      var pa = ts.paletteRam(), pb = other.paletteRam();
      for (var k = 0; k < pa.length; k++) if (pa[k] !== pb[k]) return false;
      return true;
    };

    /* ---- pattern bytes（2bpp，與 emu-core 契約一致） ---- */
    ts.toPatternBytes = function () {
      var tileBytes = emu.TILE_BYTES || 16;
      var out = new Uint8Array(Editor.TILE_COUNT * tileBytes);
      for (var j = 0; j < tiles.length; j++) {
        var encoded = emu.encodeTile
          ? emu.encodeTile(tiles[j])
          : Editor._encodeTileFallback(tiles[j]);
        out.set(encoded, j * tileBytes);
      }
      return out;
    };
    ts.fromPatternBytes = function (bytes, callOpts) {
      if (!isArrayLike(bytes)) throw new Error('pattern 資料不是位元組陣列');
      var tileBytes = emu.TILE_BYTES || 16;
      push('匯入 pattern 資料', callOpts);
      for (var j = 0; j < tiles.length; j++) {
        var offset = j * tileBytes;
        if (offset >= bytes.length) { tiles[j].fill(0); continue; }
        var decoded = emu.decodeTile
          ? emu.decodeTile(bytes, offset)
          : Editor._decodeTileFallback(bytes, offset);
        tiles[j].set(decoded);
      }
      return ts;
    };
    ts.tileToBytes = function (tile) {
      requireTile(tile);
      return emu.encodeTile
        ? emu.encodeTile(tiles[tile])
        : Editor._encodeTileFallback(tiles[tile]);
    };
    ts.tileFromBytes = function (tile, bytes, offset, callOpts) {
      requireTile(tile);
      var decoded = emu.decodeTile
        ? emu.decodeTile(bytes, offset || 0)
        : Editor._decodeTileFallback(bytes, offset || 0);
      push('匯入圖磚 ' + tile, callOpts);
      tiles[tile].set(decoded);
      return ts;
    };

    /* ---- 字串圖案匯入/匯出 ---- */
    // rowsArray 接受三種形狀：
    //  1. [ [8 行字串], [8 行字串], ... ]      每個元素一張圖磚
    //  2. [ '........', ... 共 8*n 行 ]        扁平字串陣列
    //  3. { 名稱: [8 行字串], ... }            物件（名稱記入 tileNames）
    ts.importFromStrings = function (rowsArray, startTile, callOpts) {
      startTile = clampInt(startTile || 0, 0, Editor.TILE_COUNT - 1);
      var entries = [];
      if (Array.isArray(rowsArray)) {
        if (rowsArray.length && typeof rowsArray[0] === 'string') {
          for (var i = 0; i + 7 < rowsArray.length + 1 && i < rowsArray.length; i += 8) {
            entries.push({ name: '', rows: rowsArray.slice(i, i + 8) });
            if (i + 8 >= rowsArray.length) break;
          }
        } else {
          for (var j = 0; j < rowsArray.length; j++) {
            entries.push({ name: '', rows: rowsArray[j] });
          }
        }
      } else if (rowsArray && typeof rowsArray === 'object') {
        for (var key in rowsArray) {
          if (Object.prototype.hasOwnProperty.call(rowsArray, key)) {
            entries.push({ name: key, rows: rowsArray[key] });
          }
        }
      } else {
        throw new Error('importFromStrings 需要字串陣列或物件');
      }
      push('匯入字串圖案', callOpts);
      var written = 0;
      for (var e = 0; e < entries.length; e++) {
        var index = startTile + e;
        if (index >= Editor.TILE_COUNT) break;
        tiles[index].set(pixelsFromStrings(entries[e].rows));
        if (entries[e].name) tileNames[index] = entries[e].name;
        written++;
      }
      return written;
    };
    ts.exportToStrings = function (onlyUsed) {
      var out = [];
      for (var j = 0; j < tiles.length; j++) {
        if (onlyUsed && tileIsEmpty(tiles[j])) continue;
        out.push(pixelsToStrings(tiles[j]));
      }
      return out;
    };
    ts.tileToStrings = function (tile) {
      requireTile(tile);
      return pixelsToStrings(tiles[tile]);
    };
    // 用內建字型把一段文字的 glyph 塞進圖磚（tile 32 起對應 ASCII）。
    ts.importFont = function (baseTile, fg, callOpts) {
      if (!emu.fontTile) throw new Error('emu-core 字型不可用');
      baseTile = baseTile || 0;
      push('匯入內建字型', callOpts);
      var written = 0;
      for (var code = 32; code < 128; code++) {
        var index = (baseTile + code) & 0xFF;
        var bytes = emu.fontTile(code, fg == null ? 3 : fg);
        tiles[index].set(emu.decodeTile(bytes, 0));
        written++;
      }
      return written;
    };

    /* ---- 序列化 ---- */
    ts.serialize = function () {
      return JSON.stringify({
        magic: 'KC8TILE1',
        version: 1,
        name: ts.name,
        meta: ts.meta,
        palettes: ts.palettes,
        tileNames: tileNames,
        pattern: bytesToB64(ts.toPatternBytes())
      });
    };
    ts.deserialize = function (text, callOpts) {
      var obj = typeof text === 'string' ? JSON.parse(text) : text;
      if (!obj || (obj.magic && obj.magic !== 'KC8TILE1')) {
        throw new Error('不是有效的 KC-8 圖磚集檔案');
      }
      push('載入圖磚集', callOpts);
      ts.name = obj.name || ts.name;
      ts.meta = clonePlain(obj.meta || {});
      ts.palettes = Editor.normalizePalettes(obj.palettes);
      if (Array.isArray(obj.tileNames)) {
        for (var j = 0; j < tileNames.length; j++) {
          tileNames[j] = String(obj.tileNames[j] || '');
        }
      }
      if (obj.pattern) {
        // 直接解碼避免 fromPatternBytes 再推一層歷史。
        var bytes = b64ToBytes(obj.pattern);
        var tileBytes = emu.TILE_BYTES || 16;
        for (var t = 0; t < tiles.length; t++) {
          var offset = t * tileBytes;
          if (offset >= bytes.length) { tiles[t].fill(0); continue; }
          tiles[t].set(emu.decodeTile
            ? emu.decodeTile(bytes, offset)
            : Editor._decodeTileFallback(bytes, offset));
        }
      } else if (Array.isArray(obj.tiles)) {
        for (var u = 0; u < tiles.length; u++) {
          tiles[u].set(normalizePixels(obj.tiles[u]));
        }
      }
      return ts;
    };

    /* ---- 組譯匯出 ---- */
    // 產出組譯器可吃的資料段：
    //   label:
    //     .palette $0F,$00,...        （32 個色盤 RAM 值）
    //     .tileat 0                   （指定 pattern 寫入位置）
    //     .byte $.., ...              （16 bytes 2bpp）
    ts.toAsm = function (asmOpts) {
      asmOpts = asmOpts || {};
      var label = sanitizeLabel(asmOpts.label || ts.name, 'tileset');
      var lines = [];
      lines.push('; 圖磚集：' + commentSafe(ts.name) +
        '（使用中 ' + ts.countUsed() + '/256 張）');
      lines.push(label + ':');
      if (asmOpts.includePalette !== false) {
        lines.push(label + '_palette:');
        lines.push('  .palette ' + ts.paletteRam().map(hexByte).join(','));
      }
      var indices = asmOpts.onlyUsed ? ts.usedTileIndices()
        : (function () {
            var all = [];
            for (var j = 0; j < Editor.TILE_COUNT; j++) all.push(j);
            return all;
          })();
      var range = asmOpts.range;
      if (range) {
        indices = indices.filter(function (idx) {
          return idx >= (range[0] || 0) && idx <= (range[1] == null ? 255 : range[1]);
        });
      }
      lines.push(label + '_pattern:');
      for (var n = 0; n < indices.length; n++) {
        var index = indices[n];
        var nameNote = tileNames[index]
          ? ' ; ' + commentSafe(tileNames[index]) : '';
        lines.push('  .tileat ' + index + nameNote);
        var byteLines = asmByteLines(ts.tileToBytes(index), 16);
        for (var b = 0; b < byteLines.length; b++) lines.push(byteLines[b]);
      }
      if (!indices.length) lines.push('  ; （沒有使用中的圖磚）');
      return lines.join('\n') + '\n';
    };
    // 從組譯原始碼回讀 .byte 資料（.tileat 決定圖磚位置；沒有就依序填）。
    ts.fromAsm = function (text, callOpts) {
      var lines = String(text || '').split(/\r?\n/);
      var current = 0;
      var buffer = [];
      var written = 0;
      function flush() {
        while (buffer.length >= 16 && current < Editor.TILE_COUNT) {
          var chunk = new Uint8Array(buffer.slice(0, 16));
          tiles[current].set(emu.decodeTile
            ? emu.decodeTile(chunk, 0)
            : Editor._decodeTileFallback(chunk, 0));
          buffer = buffer.slice(16);
          current++;
          written++;
        }
      }
      push('從組譯匯入圖磚', callOpts);
      for (var i = 0; i < lines.length; i++) {
        var clean = lines[i].replace(/;.*$/, '');
        var tileAt = clean.match(/\.tileat\s+(\d+)/i);
        if (tileAt) { flush(); buffer = []; current = clampInt(+tileAt[1], 0, 255); continue; }
        var pal = clean.match(/\.palette\s+(.+)$/i);
        if (pal) {
          var palBytes = parseAsmBytes('.byte ' + pal[1]);
          if (palBytes.length) ts.palettes = Editor.normalizePalettes(toArray(palBytes));
          continue;
        }
        if (/\.byte\s+/i.test(clean)) {
          var bytes = parseAsmBytes(clean);
          for (var j = 0; j < bytes.length; j++) buffer.push(bytes[j]);
          flush();
        }
      }
      flush();
      return written;
    };
    // PPM（P3）文字匯出：整張圖磚表攤成 128x128 像素圖，方便外部工具看。
    ts.toPpm = function (palette) {
      palette = clampInt(palette || 0, 0, 7);
      var lines = ['P3', '128 128', '255'];
      for (var ty = 0; ty < 16; ty++) {
        for (var y = 0; y < 8; y++) {
          var row = [];
          for (var tx = 0; tx < 16; tx++) {
            var tile = tiles[ty * 16 + tx];
            for (var x = 0; x < 8; x++) {
              var master = ts.palettes[palette][tile[y * 8 + x] & 3];
              var rgb = Editor.masterColorRgb(master);
              row.push(rgb.r + ' ' + rgb.g + ' ' + rgb.b);
            }
          }
          lines.push(row.join(' '));
        }
      }
      return lines.join('\n') + '\n';
    };
    // 把 RGBA 像素（例如 canvas ImageData）量化成圖磚：
    // 每張圖磚在指定色盤的 4 色中找最近色。回傳寫入張數。
    ts.importPixels = function (rgba, width, height, importOpts) {
      importOpts = importOpts || {};
      if (!isArrayLike(rgba)) throw new Error('importPixels 需要 RGBA 陣列');
      var startTile = clampInt(importOpts.startTile || 0, 0, 255);
      var palette = clampInt(importOpts.palette || 0, 0, 7);
      var transparentBelow = importOpts.transparentBelow == null
        ? 128 : importOpts.transparentBelow;
      var tilesX = Math.floor(width / 8);
      var tilesY = Math.floor(height / 8);
      push('匯入像素圖', importOpts);
      var written = 0;
      for (var ty = 0; ty < tilesY; ty++) {
        for (var tx = 0; tx < tilesX; tx++) {
          var index = startTile + ty * tilesX + tx;
          if (index >= Editor.TILE_COUNT) break;
          var pixels = emptyTile();
          for (var y = 0; y < 8; y++) {
            for (var x = 0; x < 8; x++) {
              var src = ((ty * 8 + y) * width + (tx * 8 + x)) * 4;
              var alpha = rgba[src + 3];
              if (alpha != null && alpha < transparentBelow) {
                pixels[y * 8 + x] = 0;
                continue;
              }
              var nearest = Editor.nearestMasterColor(
                rgba[src] || 0, rgba[src + 1] || 0, rgba[src + 2] || 0);
              var bestSlot = 0, bestDist = Infinity;
              for (var slot = 0; slot < 4; slot++) {
                var dist = Editor.colorDistance(nearest, ts.palettes[palette][slot]);
                if (dist < bestDist) { bestDist = dist; bestSlot = slot; }
              }
              pixels[y * 8 + x] = bestSlot;
            }
          }
          tiles[index].set(pixels);
          written++;
        }
      }
      return written;
    };

    if (opts.pattern) ts.fromPatternBytes(opts.pattern, { noHistory: true });
    if (opts.tiles) {
      for (i = 0; i < Math.min(opts.tiles.length, tiles.length); i++) {
        tiles[i].set(normalizePixels(opts.tiles[i]));
      }
    }
    if (opts.tileNames) {
      for (i = 0; i < Math.min(opts.tileNames.length, tileNames.length); i++) {
        tileNames[i] = String(opts.tileNames[i] || '');
      }
    }
    history.clear();
    return ts;
  };

  // emu-core 不在場時的備援編解碼（與契約相同的 2bpp 版面）。
  Editor._encodeTileFallback = function (pixels) {
    var out = new Uint8Array(16);
    for (var y = 0; y < 8; y++) {
      var lo = 0, hi = 0;
      for (var x = 0; x < 8; x++) {
        var v = pixels[y * 8 + x] & 3;
        if (v & 1) lo |= (1 << (7 - x));
        if (v & 2) hi |= (1 << (7 - x));
      }
      out[y] = lo;
      out[y + 8] = hi;
    }
    return out;
  };
  Editor._decodeTileFallback = function (bytes, offset) {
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
  Editor.deserializeTileSet = function (text) {
    var ts = Editor.createTileSet();
    ts.deserialize(text, { noHistory: true });
    ts.clearHistory();
    return ts;
  };

  /* ============================================================
   * SpriteSheet 精靈動畫模型
   * animations: [{name, frames:[{tile, attr, duration}], loop}]
   * duration 以遊戲幀（tick，60fps）計；attr 沿用 OAM 屬性位元
   * （bit0-1 色盤、bit5 背景之後、bit6 水平翻轉、bit7 垂直翻轉）。
   * metaSprites: 多圖磚組成的複合精靈（parts 相對座標）。
   * ============================================================ */
  function normalizeFrame(frame) {
    frame = frame || {};
    return {
      tile: clampInt(frame.tile || 0, 0, 255),
      attr: (frame.attr || 0) & 0xFF,
      duration: clampInt(frame.duration == null ? 8 : frame.duration, 1, 65535),
      dx: clampInt(frame.dx || 0, -128, 127),
      dy: clampInt(frame.dy || 0, -128, 127)
    };
  }
  Editor.normalizeFrame = normalizeFrame;
  function normalizeAnimation(anim) {
    anim = anim || {};
    var frames = [];
    var src = Array.isArray(anim.frames) ? anim.frames : [];
    for (var i = 0; i < src.length; i++) frames.push(normalizeFrame(src[i]));
    return {
      name: String(anim.name || '未命名動畫'),
      frames: frames,
      loop: anim.loop !== false,
      pingPong: !!anim.pingPong
    };
  }

  Editor.createSpriteSheet = function (tileset, opts) {
    opts = opts || {};
    var sheet = {
      name: opts.name || '未命名精靈表',
      tileset: tileset || null,
      animations: [],
      metaSprites: []
    };
    function snapshot() {
      return {
        name: sheet.name,
        animations: clonePlain(sheet.animations),
        metaSprites: clonePlain(sheet.metaSprites)
      };
    }
    function restore(state) {
      sheet.name = state.name;
      sheet.animations = clonePlain(state.animations);
      sheet.metaSprites = clonePlain(state.metaSprites);
    }
    var history = createHistory(opts.historyLimit, snapshot, restore);
    sheet.history = history;
    function push(label, callOpts) {
      if (callOpts && callOpts.noHistory) return;
      history.push(label);
    }
    sheet.beginBatch = function () { history.beginBatch(); };
    sheet.endBatch = function () { history.endBatch(); };
    sheet.undo = function () { return history.undo(); };
    sheet.redo = function () { return history.redo(); };
    sheet.canUndo = function () { return history.canUndo(); };
    sheet.canRedo = function () { return history.canRedo(); };
    sheet.clearHistory = function () { history.clear(); };

    // 動畫參照可以是索引、名稱或動畫物件本身。
    sheet.resolveAnimation = function (ref) {
      if (ref == null) return null;
      if (typeof ref === 'number') return sheet.animations[ref] || null;
      if (typeof ref === 'string') {
        for (var i = 0; i < sheet.animations.length; i++) {
          if (sheet.animations[i].name === ref) return sheet.animations[i];
        }
        return null;
      }
      return sheet.animations.indexOf(ref) >= 0 ? ref : null;
    };
    sheet.animationIndex = function (ref) {
      var anim = sheet.resolveAnimation(ref);
      return anim ? sheet.animations.indexOf(anim) : -1;
    };
    function requireAnimation(ref) {
      var anim = sheet.resolveAnimation(ref);
      if (!anim) throw new Error('找不到動畫：' + ref);
      return anim;
    }
    sheet.addAnimation = function (name, frames, animOpts, callOpts) {
      animOpts = animOpts || {};
      var base = String(name || '動畫' + (sheet.animations.length + 1));
      var unique = base;
      var suffix = 2;
      while (sheet.resolveAnimation(unique)) unique = base + '_' + (suffix++);
      push('新增動畫 ' + unique, callOpts);
      var anim = normalizeAnimation({
        name: unique,
        frames: frames || [],
        loop: animOpts.loop,
        pingPong: animOpts.pingPong
      });
      sheet.animations.push(anim);
      return anim;
    };
    sheet.createAnimation = sheet.addAnimation;
    sheet.removeAnimation = function (ref, callOpts) {
      var index = sheet.animationIndex(ref);
      if (index < 0) return false;
      push('刪除動畫 ' + sheet.animations[index].name, callOpts);
      sheet.animations.splice(index, 1);
      return true;
    };
    sheet.renameAnimation = function (ref, newName, callOpts) {
      var anim = requireAnimation(ref);
      push('重新命名動畫', callOpts);
      anim.name = String(newName || anim.name);
      return anim;
    };
    sheet.duplicateAnimation = function (ref, callOpts) {
      var anim = requireAnimation(ref);
      var copy = sheet.addAnimation(anim.name + ' 複本',
        clonePlain(anim.frames),
        { loop: anim.loop, pingPong: anim.pingPong }, callOpts);
      return copy;
    };
    sheet.setLoop = function (ref, loop, pingPong, callOpts) {
      var anim = requireAnimation(ref);
      push('設定動畫循環', callOpts);
      anim.loop = !!loop;
      if (pingPong != null) anim.pingPong = !!pingPong;
      return anim;
    };
    sheet.addFrame = function (ref, frame, atIndex, callOpts) {
      var anim = requireAnimation(ref);
      var normalized = normalizeFrame(frame);
      push('新增影格', callOpts);
      if (atIndex == null || atIndex >= anim.frames.length) {
        anim.frames.push(normalized);
        return anim.frames.length - 1;
      }
      var index = clampInt(atIndex, 0, anim.frames.length);
      anim.frames.splice(index, 0, normalized);
      return index;
    };
    sheet.removeFrame = function (ref, frameIndex, callOpts) {
      var anim = requireAnimation(ref);
      if (frameIndex < 0 || frameIndex >= anim.frames.length) return false;
      push('刪除影格', callOpts);
      anim.frames.splice(frameIndex, 1);
      return true;
    };
    sheet.moveFrame = function (ref, from, to, callOpts) {
      var anim = requireAnimation(ref);
      if (from < 0 || from >= anim.frames.length) return false;
      to = clampInt(to, 0, anim.frames.length - 1);
      if (from === to) return true;
      push('移動影格', callOpts);
      var frame = anim.frames.splice(from, 1)[0];
      anim.frames.splice(to, 0, frame);
      return true;
    };
    sheet.setFrame = function (ref, frameIndex, patch, callOpts) {
      var anim = requireAnimation(ref);
      if (frameIndex < 0 || frameIndex >= anim.frames.length) return null;
      push('修改影格', callOpts);
      var merged = clonePlain(anim.frames[frameIndex]);
      for (var k in (patch || {})) {
        if (Object.prototype.hasOwnProperty.call(patch, k)) merged[k] = patch[k];
      }
      anim.frames[frameIndex] = normalizeFrame(merged);
      return anim.frames[frameIndex];
    };
    sheet.setFrameDuration = function (ref, frameIndex, duration, callOpts) {
      return sheet.setFrame(ref, frameIndex, { duration: duration }, callOpts);
    };
    sheet.duplicateFrame = function (ref, frameIndex, callOpts) {
      var anim = requireAnimation(ref);
      if (frameIndex < 0 || frameIndex >= anim.frames.length) return -1;
      return sheet.addFrame(anim, clonePlain(anim.frames[frameIndex]),
        frameIndex + 1, callOpts);
    };
    // 把一串連號圖磚一次變成動畫（walk cycle 最常見的建法）。
    sheet.addFrameRange = function (ref, startTile, count, duration, attr, callOpts) {
      var anim = requireAnimation(ref);
      history.beginBatch();
      push('新增連號影格', callOpts);
      for (var i = 0; i < count; i++) {
        anim.frames.push(normalizeFrame({
          tile: (startTile + i) & 0xFF, duration: duration, attr: attr
        }));
      }
      history.endBatch();
      return anim.frames.length;
    };
    sheet.totalDuration = function (ref) {
      var anim = requireAnimation(ref);
      var total = 0;
      for (var i = 0; i < anim.frames.length; i++) total += anim.frames[i].duration;
      return total;
    };
    // pingPong 播放順序：0,1,2,1,0,1...（不重複端點）。
    function playbackOrder(anim) {
      var order = [];
      var i;
      for (i = 0; i < anim.frames.length; i++) order.push(i);
      if (anim.pingPong && anim.frames.length > 2) {
        for (i = anim.frames.length - 2; i >= 1; i--) order.push(i);
      }
      return order;
    }
    sheet.playbackOrder = function (ref) {
      return playbackOrder(requireAnimation(ref));
    };
    // 依 tick 查目前影格。回傳 {tile, attr, duration, dx, dy,
    // index/frameIndex, tickInFrame, finished, loopCount}。
    sheet.frameAtTime = function (ref, ticks) {
      var anim = sheet.resolveAnimation(ref);
      if (!anim || !anim.frames.length) return null;
      var order = playbackOrder(anim);
      var cycle = 0;
      var i;
      for (i = 0; i < order.length; i++) cycle += anim.frames[order[i]].duration;
      if (cycle <= 0) cycle = 1;
      var t = Math.max(0, Math.floor(ticks || 0));
      var loopCount = Math.floor(t / cycle);
      var finished = false;
      if (!anim.loop && t >= cycle) {
        finished = true;
        t = cycle - 1;
        loopCount = 0;
      } else {
        t = t % cycle;
      }
      var acc = 0;
      for (i = 0; i < order.length; i++) {
        var frame = anim.frames[order[i]];
        if (t < acc + frame.duration) {
          return {
            tile: frame.tile,
            attr: frame.attr,
            duration: frame.duration,
            dx: frame.dx,
            dy: frame.dy,
            index: order[i],
            frameIndex: order[i],
            orderIndex: i,
            tickInFrame: t - acc,
            finished: finished,
            loopCount: loopCount
          };
        }
        acc += frame.duration;
      }
      var last = anim.frames[order[order.length - 1]];
      return {
        tile: last.tile, attr: last.attr, duration: last.duration,
        dx: last.dx, dy: last.dy,
        index: order[order.length - 1],
        frameIndex: order[order.length - 1],
        orderIndex: order.length - 1,
        tickInFrame: last.duration - 1,
        finished: finished, loopCount: loopCount
      };
    };
    sheet.frameAtMs = function (ref, ms) {
      return sheet.frameAtTime(ref, Math.floor((ms || 0) * (emu.FPS || 60) / 1000));
    };
    // 播放器小物件：給遊戲/預覽共用，tick() 推進一幀。
    sheet.createPlayer = function (ref) {
      var anim = requireAnimation(ref);
      var player = {
        animation: anim,
        ticks: 0,
        playing: true,
        speed: 1,
        current: function () { return sheet.frameAtTime(anim, player.ticks); },
        tick: function (steps) {
          if (player.playing) {
            player.ticks += Math.max(0, Math.round((steps == null ? 1 : steps) * player.speed));
          }
          return player.current();
        },
        reset: function () { player.ticks = 0; return player.current(); },
        seek: function (ticks) {
          player.ticks = Math.max(0, Math.floor(ticks || 0));
          return player.current();
        },
        isFinished: function () {
          var cur = player.current();
          return !!(cur && cur.finished);
        }
      };
      return player;
    };

    /* ---- 複合精靈（metasprite） ---- */
    sheet.addMetaSprite = function (name, parts, callOpts) {
      push('新增複合精靈', callOpts);
      var meta = {
        name: String(name || '複合精靈' + (sheet.metaSprites.length + 1)),
        parts: (parts || []).map(function (part) {
          return {
            tile: clampInt(part.tile || 0, 0, 255),
            attr: (part.attr || 0) & 0xFF,
            dx: clampInt(part.dx || 0, -128, 127),
            dy: clampInt(part.dy || 0, -128, 127)
          };
        })
      };
      sheet.metaSprites.push(meta);
      return meta;
    };
    // 由左上角圖磚自動拼 w x h 的複合精靈（圖磚在表中連號排列）。
    sheet.addMetaSpriteGrid = function (name, startTile, w, h, attr, callOpts) {
      var parts = [];
      for (var y = 0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          parts.push({
            tile: (startTile + y * 16 + x) & 0xFF,
            attr: attr || 0, dx: x * 8, dy: y * 8
          });
        }
      }
      return sheet.addMetaSprite(name, parts, callOpts);
    };
    sheet.removeMetaSprite = function (name, callOpts) {
      for (var i = 0; i < sheet.metaSprites.length; i++) {
        if (sheet.metaSprites[i].name === name) {
          push('刪除複合精靈', callOpts);
          sheet.metaSprites.splice(i, 1);
          return true;
        }
      }
      return false;
    };
    // 把複合精靈寫進 OAM（mem 的 0xE000 起），回傳寫入的精靈數。
    sheet.writeMetaSpriteToOam = function (mem, metaName, x, y, startSlot) {
      var meta = null;
      for (var i = 0; i < sheet.metaSprites.length; i++) {
        if (sheet.metaSprites[i].name === metaName) meta = sheet.metaSprites[i];
      }
      if (!meta || !mem) return 0;
      var oam = (emu.MEM && emu.MEM.OAM_START) || 0xE000;
      var slot = clampInt(startSlot || 0, 0, 63);
      var written = 0;
      for (var p = 0; p < meta.parts.length && slot + p < 64; p++) {
        var part = meta.parts[p];
        var addr = oam + (slot + p) * 4;
        mem[addr] = (y + part.dy) & 0xFF;
        mem[addr + 1] = (x + part.dx) & 0xFF;
        mem[addr + 2] = part.tile & 0xFF;
        mem[addr + 3] = part.attr & 0xFF;
        written++;
      }
      return written;
    };

    sheet.validate = function () {
      var warnings = [];
      var i, j;
      if (!sheet.animations.length) {
        warnings.push({ severity: 'info', code: 'no-animations',
          message: '尚未建立任何動畫' });
      }
      for (i = 0; i < sheet.animations.length; i++) {
        var anim = sheet.animations[i];
        if (!anim.frames.length) {
          warnings.push({ severity: 'warning', code: 'empty-animation',
            message: '動畫「' + anim.name + '」沒有影格' });
        }
        for (j = 0; j < anim.frames.length; j++) {
          var frame = anim.frames[j];
          if (sheet.tileset && sheet.tileset.isEmptyTile(frame.tile)) {
            warnings.push({ severity: 'info', code: 'empty-frame-tile',
              message: '動畫「' + anim.name + '」影格 ' + j +
                ' 使用空白圖磚 ' + frame.tile });
          }
          if (frame.duration > 600) {
            warnings.push({ severity: 'info', code: 'long-frame',
              message: '動畫「' + anim.name + '」影格 ' + j +
                ' 持續 ' + frame.duration + ' 幀（超過 10 秒）' });
          }
        }
      }
      var oamParts = 0;
      for (i = 0; i < sheet.metaSprites.length; i++) {
        oamParts += sheet.metaSprites[i].parts.length;
      }
      if (oamParts > 64) {
        warnings.push({ severity: 'warning', code: 'oam-overflow',
          message: '複合精靈零件共 ' + oamParts + ' 個，超過 OAM 上限 64' });
      }
      return warnings;
    };
    sheet.stats = function () {
      var frames = 0;
      var usedTiles = {};
      for (var i = 0; i < sheet.animations.length; i++) {
        frames += sheet.animations[i].frames.length;
        for (var j = 0; j < sheet.animations[i].frames.length; j++) {
          usedTiles[sheet.animations[i].frames[j].tile] = true;
        }
      }
      return {
        animations: sheet.animations.length,
        frames: frames,
        metaSprites: sheet.metaSprites.length,
        distinctTiles: Object.keys(usedTiles).length
      };
    };
    sheet.clone = function () {
      var copy = Editor.createSpriteSheet(sheet.tileset, { name: sheet.name });
      copy.deserialize(sheet.serialize(), { noHistory: true });
      copy.clearHistory();
      return copy;
    };

    /* ---- 序列化與組譯 ---- */
    sheet.serialize = function () {
      return JSON.stringify({
        magic: 'KC8SPR1',
        version: 1,
        name: sheet.name,
        animations: sheet.animations,
        metaSprites: sheet.metaSprites
      });
    };
    sheet.deserialize = function (text, callOpts) {
      var obj = typeof text === 'string' ? JSON.parse(text) : text;
      if (!obj || (obj.magic && obj.magic !== 'KC8SPR1')) {
        throw new Error('不是有效的 KC-8 精靈表檔案');
      }
      push('載入精靈表', callOpts);
      sheet.name = obj.name || sheet.name;
      sheet.animations = (obj.animations || []).map(normalizeAnimation);
      sheet.metaSprites = clonePlain(obj.metaSprites || []);
      return sheet;
    };
    // 組譯格式：
    //   anim_<name>: .byte 影格數, 循環旗標(1=loop,2=pingpong)
    //     每影格 .byte tile, attr, durationLo, durationHi
    //   anim_table: .word anim_a, anim_b, ...
    sheet.toAsm = function (asmOpts) {
      asmOpts = asmOpts || {};
      var prefix = sanitizeLabel(asmOpts.label || sheet.name, 'sprites');
      var lines = [];
      lines.push('; 精靈動畫表：' + commentSafe(sheet.name) +
        '（' + sheet.animations.length + ' 組動畫）');
      var labels = [];
      for (var i = 0; i < sheet.animations.length; i++) {
        var anim = sheet.animations[i];
        var label = prefix + '_anim_' + sanitizeLabel(anim.name, 'anim' + i);
        labels.push(label);
        var flags = (anim.loop ? 1 : 0) | (anim.pingPong ? 2 : 0);
        lines.push(label + ': ; ' + commentSafe(anim.name) +
          '，共 ' + sheet.totalDuration(anim) + ' 幀');
        lines.push('  .byte ' + anim.frames.length + ',' + flags);
        for (var j = 0; j < anim.frames.length; j++) {
          var f = anim.frames[j];
          lines.push('  .byte ' + hexByte(f.tile) + ',' + hexByte(f.attr) +
            ',' + hexByte(f.duration & 0xFF) + ',' +
            hexByte((f.duration >> 8) & 0xFF) + ' ; 影格 ' + j);
        }
      }
      for (var m = 0; m < sheet.metaSprites.length; m++) {
        var meta = sheet.metaSprites[m];
        var metaLabel = prefix + '_meta_' + sanitizeLabel(meta.name, 'meta' + m);
        lines.push(metaLabel + ': ; 複合精靈 ' + commentSafe(meta.name));
        lines.push('  .byte ' + meta.parts.length);
        for (var p = 0; p < meta.parts.length; p++) {
          var part = meta.parts[p];
          lines.push('  .byte ' + hexByte(part.tile) + ',' + hexByte(part.attr) +
            ',' + hexByte(part.dx & 0xFF) + ',' + hexByte(part.dy & 0xFF));
        }
      }
      lines.push(prefix + '_anim_table:');
      if (labels.length) lines.push('  .word ' + labels.join(','));
      else lines.push('  .word $0000');
      lines.push(prefix + '_anim_count:');
      lines.push('  .byte ' + sheet.animations.length);
      return lines.join('\n') + '\n';
    };

    if (Array.isArray(opts.animations)) {
      sheet.animations = opts.animations.map(normalizeAnimation);
    }
    if (Array.isArray(opts.metaSprites)) {
      sheet.metaSprites = clonePlain(opts.metaSprites);
    }
    history.clear();
    return sheet;
  };
  Editor.deserializeSpriteSheet = function (text, tileset) {
    var sheet = Editor.createSpriteSheet(tileset || null);
    sheet.deserialize(text, { noHistory: true });
    sheet.clearHistory();
    return sheet;
  };

  /* ============================================================
   * Level 關卡／地圖模型
   * 四層：bg 圖磚層、palette 色盤層（低 2 bit）、attr 屬性層
   * （bit0 水平翻轉、bit1 垂直翻轉、bit2 背景之後、bit3 實心，
   * 與 emu.TILE_ATTR 一致）、object 物件層（玩家起點、敵人、
   * 金幣、終點…）。尺寸 1x1 到 128x64（圖磚）。
   * ============================================================ */
  Editor.OBJECT_TYPES = {
    player:     { code: 1,  label: '玩家起點', color: '#3FBFFF', tile: 0x80, unique: true },
    enemy:      { code: 2,  label: '敵人',     color: '#FF7763', tile: 0x90 },
    coin:       { code: 3,  label: '金幣',     color: '#F3BF3F', tile: 0xA0 },
    goal:       { code: 4,  label: '終點',     color: '#4FDF4B', tile: 0xB0, unique: true },
    checkpoint: { code: 5,  label: '檢查點',   color: '#58F898', tile: 0xA1 },
    door:       { code: 6,  label: '門',       color: '#FF9B3B', tile: 0xB1 },
    key:        { code: 7,  label: '鑰匙',     color: '#FFE7A3', tile: 0xA2 },
    spike:      { code: 8,  label: '尖刺',     color: '#BCBCBC', tile: 0xC0 },
    spring:     { code: 9,  label: '彈簧',     color: '#F77BFF', tile: 0xC1 },
    sign:       { code: 10, label: '告示牌',   color: '#CB4F0F', tile: 0xD0 },
    npc:        { code: 11, label: 'NPC',      color: '#A78BFD', tile: 0x91 },
    spawn:      { code: 12, label: '敵人生成點', color: '#E7005B', tile: 0x92 },
    powerup:    { code: 13, label: '強化道具', color: '#00EBDB', tile: 0xA3 },
    switch:     { code: 14, label: '開關',     color: '#83D313', tile: 0xD1 },
    warp:       { code: 15, label: '傳送點',   color: '#5F73FF', tile: 0xB2 }
  };
  Editor.objectTypeByCode = function (code) {
    for (var key in Editor.OBJECT_TYPES) {
      if (Editor.OBJECT_TYPES[key].code === code) return key;
    }
    return null;
  };
  function solidBit() {
    return (emu.TILE_ATTR && emu.TILE_ATTR.SOLID) || 0x08;
  }
  function normalizeObject(obj) {
    obj = obj || {};
    var type = Editor.OBJECT_TYPES[obj.type] ? obj.type : 'enemy';
    return {
      type: type,
      x: clampInt(obj.x || 0, -64, 4096),
      y: clampInt(obj.y || 0, -64, 4096),
      props: clonePlain(obj.props || {})
    };
  }
  Editor.normalizeObject = normalizeObject;

  Editor.createLevel = function (levelOpts) {
    levelOpts = levelOpts || {};
    var w = clampInt(levelOpts.w || Editor.DEFAULT_LEVEL_W, 1, Editor.MAX_LEVEL_W);
    var h = clampInt(levelOpts.h || Editor.DEFAULT_LEVEL_H, 1, Editor.MAX_LEVEL_H);
    var level = {
      name: levelOpts.name || '未命名關卡',
      w: w,
      h: h,
      tiles: new Uint8Array(w * h),
      palMap: new Uint8Array(w * h),
      attrMap: new Uint8Array(w * h),
      objects: [],
      meta: clonePlain(levelOpts.meta || {}),
      clipboard: null
    };
    // layers 別名與主欄位保持同一參照，resize 時一併更新。
    function syncLayers() {
      level.layers = {
        bg: level.tiles,
        palette: level.palMap,
        attr: level.attrMap,
        objects: level.objects
      };
    }
    syncLayers();

    function snapshot() {
      return {
        name: level.name, w: level.w, h: level.h,
        tiles: new Uint8Array(level.tiles),
        palMap: new Uint8Array(level.palMap),
        attrMap: new Uint8Array(level.attrMap),
        objects: clonePlain(level.objects)
      };
    }
    function restore(state) {
      level.name = state.name;
      level.w = state.w;
      level.h = state.h;
      level.tiles = new Uint8Array(state.tiles);
      level.palMap = new Uint8Array(state.palMap);
      level.attrMap = new Uint8Array(state.attrMap);
      level.objects = clonePlain(state.objects);
      syncLayers();
    }
    var history = createHistory(levelOpts.historyLimit, snapshot, restore);
    level.history = history;
    function push(label, callOpts) {
      if (callOpts && callOpts.noHistory) return;
      history.push(label);
    }
    level.beginBatch = function () { history.beginBatch(); };
    level.endBatch = function () { history.endBatch(); };
    level.undo = function () { return history.undo(); };
    level.redo = function () { return history.redo(); };
    level.canUndo = function () { return history.canUndo(); };
    level.canRedo = function () { return history.canRedo(); };
    level.clearHistory = function () { history.clear(); };

    level.inBounds = function (x, y) {
      return x >= 0 && x < level.w && y >= 0 && y < level.h;
    };
    level.index = function (x, y) { return y * level.w + x; };
    level.cellCount = function () { return level.w * level.h; };

    /* ---- 格子存取 ---- */
    level.getCell = function (x, y) {
      if (!level.inBounds(x, y)) return null;
      var i = level.index(x, y);
      return {
        x: x, y: y,
        tile: level.tiles[i],
        palette: level.palMap[i] & 3,
        attr: level.attrMap[i],
        solid: !!(level.attrMap[i] & solidBit()),
        flipX: !!(level.attrMap[i] & ((emu.TILE_ATTR && emu.TILE_ATTR.FLIP_X) || 1)),
        flipY: !!(level.attrMap[i] & ((emu.TILE_ATTR && emu.TILE_ATTR.FLIP_Y) || 2))
      };
    };
    // cell 可為數字（只設圖磚）或 {tile, palette, attr, solid, flipX, flipY}。
    level.setCell = function (x, y, cell, callOpts) {
      if (!level.inBounds(x, y)) return false;
      var i = level.index(x, y);
      var nextTile = level.tiles[i];
      var nextPal = level.palMap[i];
      var nextAttr = level.attrMap[i];
      if (typeof cell === 'number') {
        nextTile = cell & 0xFF;
      } else if (cell && typeof cell === 'object') {
        if (cell.tile != null) nextTile = cell.tile & 0xFF;
        if (cell.palette != null) nextPal = cell.palette & 3;
        if (cell.attr != null) nextAttr = cell.attr & 0xFF;
        if (cell.solid != null) {
          nextAttr = cell.solid ? (nextAttr | solidBit())
            : (nextAttr & ~solidBit());
        }
        if (cell.flipX != null) {
          var fx = (emu.TILE_ATTR && emu.TILE_ATTR.FLIP_X) || 1;
          nextAttr = cell.flipX ? (nextAttr | fx) : (nextAttr & ~fx);
        }
        if (cell.flipY != null) {
          var fy = (emu.TILE_ATTR && emu.TILE_ATTR.FLIP_Y) || 2;
          nextAttr = cell.flipY ? (nextAttr | fy) : (nextAttr & ~fy);
        }
      }
      if (nextTile === level.tiles[i] && nextPal === level.palMap[i] &&
          nextAttr === level.attrMap[i]) {
        return false;
      }
      push('編輯地圖格', callOpts);
      level.tiles[i] = nextTile;
      level.palMap[i] = nextPal;
      level.attrMap[i] = nextAttr;
      return true;
    };
    level.getTile = function (x, y) {
      return level.inBounds(x, y) ? level.tiles[level.index(x, y)] : 0;
    };
    level.setTile = function (x, y, tile, callOpts) {
      return level.setCell(x, y, { tile: tile }, callOpts);
    };
    level.getPalette = function (x, y) {
      return level.inBounds(x, y) ? (level.palMap[level.index(x, y)] & 3) : 0;
    };
    level.setPalette = function (x, y, palette, callOpts) {
      return level.setCell(x, y, { palette: palette }, callOpts);
    };
    level.getAttr = function (x, y) {
      return level.inBounds(x, y) ? level.attrMap[level.index(x, y)] : 0;
    };
    level.setAttr = function (x, y, attr, callOpts) {
      return level.setCell(x, y, { attr: attr }, callOpts);
    };
    level.isSolid = function (x, y) {
      // 地圖外視為實心，避免 BFS/物理跑出世界。
      if (!level.inBounds(x, y)) return true;
      return !!(level.attrMap[level.index(x, y)] & solidBit());
    };
    level.setSolid = function (x, y, solid, callOpts) {
      return level.setCell(x, y, { solid: !!solid }, callOpts);
    };
    level.eraseCell = function (x, y, callOpts) {
      return level.setCell(x, y, { tile: 0, palette: 0, attr: 0 }, callOpts);
    };
    level.clear = function (callOpts) {
      push('清除關卡', callOpts);
      level.tiles.fill(0);
      level.palMap.fill(0);
      level.attrMap.fill(0);
      if (!callOpts || !callOpts.keepObjects) level.objects = [];
      syncLayers();
      return level;
    };
    level.fillAll = function (cell, callOpts) {
      push('填滿關卡', callOpts);
      var tile = typeof cell === 'number' ? cell : (cell && cell.tile) || 0;
      var pal = cell && cell.palette != null ? cell.palette & 3 : 0;
      var attr = cell && cell.attr != null ? cell.attr & 0xFF : 0;
      if (cell && cell.solid) attr |= solidBit();
      level.tiles.fill(tile & 0xFF);
      level.palMap.fill(pal);
      level.attrMap.fill(attr);
      return level;
    };

    /* ---- 繪圖工具 ---- */
    function applyPoints(points, cell, label, callOpts) {
      var changed = 0;
      history.beginBatch();
      push(label, callOpts);
      for (var i = 0; i < points.length; i++) {
        if (level.setCell(points[i].x, points[i].y, cell,
            { noHistory: true })) changed++;
      }
      history.endBatch();
      return changed;
    }
    level.rectFill = function (x0, y0, x1, y1, cell, callOpts) {
      return applyPoints(rectPoints(x0, y0, x1, y1, true), cell,
        '矩形填滿', callOpts);
    };
    level.rectOutline = function (x0, y0, x1, y1, cell, callOpts) {
      return applyPoints(rectPoints(x0, y0, x1, y1, false), cell,
        '矩形邊框', callOpts);
    };
    level.lineDraw = function (x0, y0, x1, y1, cell, callOpts) {
      return applyPoints(linePoints(x0, y0, x1, y1), cell, '畫線', callOpts);
    };
    level.line = level.lineDraw;
    level.ellipseDraw = function (cx, cy, rx, ry, cell, filled, callOpts) {
      return applyPoints(ellipsePoints(cx, cy, Math.abs(rx), Math.abs(ry),
        !!filled), cell, '橢圓', callOpts);
    };
    // 泛洪：以圖磚編號為比對基準（opts.match: 'tile'|'palette'|'attr'|'solid'）。
    level.floodFill = function (x, y, cell, callOpts) {
      callOpts = callOpts || {};
      if (!level.inBounds(x, y)) return 0;
      var match = callOpts.match || 'tile';
      function keyAt(px, py) {
        var i = level.index(px, py);
        if (match === 'palette') return level.palMap[i] & 3;
        if (match === 'attr') return level.attrMap[i];
        if (match === 'solid') return level.attrMap[i] & solidBit() ? 1 : 0;
        return level.tiles[i];
      }
      var region = floodRegion(x, y, keyAt, level.inBounds,
        !!callOpts.diagonal);
      return applyPoints(region, cell, '泛洪填色', callOpts);
    };
    // 筆刷蓋章：size x size 區塊一次塗上同一格內容。
    level.brush = function (x, y, cell, size, callOpts) {
      size = clampInt(size || 1, 1, 16);
      return level.rectFill(x, y, x + size - 1, y + size - 1, cell, callOpts);
    };
    level.replaceTile = function (from, to, callOpts) {
      from &= 0xFF; to &= 0xFF;
      if (from === to) return 0;
      var changed = 0;
      var i;
      for (i = 0; i < level.tiles.length; i++) {
        if (level.tiles[i] === from) changed++;
      }
      if (!changed) return 0;
      push('替換圖磚 ' + from + ' → ' + to, callOpts);
      for (i = 0; i < level.tiles.length; i++) {
        if (level.tiles[i] === from) level.tiles[i] = to;
      }
      return changed;
    };
    level.remapPalettes = function (mapping, callOpts) {
      push('重對應色盤層', callOpts);
      var changed = 0;
      for (var i = 0; i < level.palMap.length; i++) {
        var cur = level.palMap[i] & 3;
        var next = mapping && mapping[cur] != null ? mapping[cur] & 3 : cur;
        if (next !== cur) { level.palMap[i] = next; changed++; }
      }
      return changed;
    };
    // 依圖磚編號表批次設定實心（例如磚牆類圖磚全部標實心）。
    level.markSolidTiles = function (tileList, solid, callOpts) {
      var set = {};
      (tileList || []).forEach(function (t) { set[t & 0xFF] = true; });
      push('標記實心圖磚', callOpts);
      var changed = 0;
      for (var i = 0; i < level.tiles.length; i++) {
        if (!set[level.tiles[i]]) continue;
        var before = level.attrMap[i];
        level.attrMap[i] = solid === false
          ? (before & ~solidBit()) : (before | solidBit());
        if (level.attrMap[i] !== before) changed++;
      }
      return changed;
    };

    /* ---- 區域複製 / 剪下 / 貼上 / 蓋章 ---- */
    level.copyRegion = function (x0, y0, x1, y1) {
      var xa = Math.min(x0, x1), xb = Math.max(x0, x1);
      var ya = Math.min(y0, y1), yb = Math.max(y0, y1);
      var rw = xb - xa + 1, rh = yb - ya + 1;
      var region = {
        w: rw, h: rh,
        tiles: new Uint8Array(rw * rh),
        palMap: new Uint8Array(rw * rh),
        attrMap: new Uint8Array(rw * rh),
        objects: []
      };
      for (var y = 0; y < rh; y++) {
        for (var x = 0; x < rw; x++) {
          var sx = xa + x, sy = ya + y;
          if (!level.inBounds(sx, sy)) continue;
          var si = level.index(sx, sy);
          var di = y * rw + x;
          region.tiles[di] = level.tiles[si];
          region.palMap[di] = level.palMap[si];
          region.attrMap[di] = level.attrMap[si];
        }
      }
      for (var i = 0; i < level.objects.length; i++) {
        var obj = level.objects[i];
        if (obj.x >= xa && obj.x <= xb && obj.y >= ya && obj.y <= yb) {
          var copy = clonePlain(obj);
          copy.x -= xa;
          copy.y -= ya;
          region.objects.push(copy);
        }
      }
      level.clipboard = region;
      return region;
    };
    level.cutRegion = function (x0, y0, x1, y1, callOpts) {
      var region = level.copyRegion(x0, y0, x1, y1);
      history.beginBatch();
      push('剪下區域', callOpts);
      level.rectFill(x0, y0, x1, y1, { tile: 0, palette: 0, attr: 0 },
        { noHistory: true });
      var xa = Math.min(x0, x1), xb = Math.max(x0, x1);
      var ya = Math.min(y0, y1), yb = Math.max(y0, y1);
      level.objects = level.objects.filter(function (obj) {
        return !(obj.x >= xa && obj.x <= xb && obj.y >= ya && obj.y <= yb);
      });
      syncLayers();
      history.endBatch();
      return region;
    };
    // stamp：把 region 貼到 (x,y)。opts.transparentTile 指定跳過的圖磚
    // （常用 0），opts.flipH/flipV 鏡射，opts.includeObjects 連物件一起貼。
    level.stamp = function (region, x, y, stampOpts, callOpts) {
      if (!region || !region.tiles) return 0;
      stampOpts = stampOpts || {};
      var changed = 0;
      history.beginBatch();
      push('蓋章貼上', callOpts || stampOpts);
      for (var ry = 0; ry < region.h; ry++) {
        for (var rx = 0; rx < region.w; rx++) {
          var si = ry * region.w + rx;
          var tile = region.tiles[si];
          if (stampOpts.transparentTile != null &&
              tile === (stampOpts.transparentTile & 0xFF)) continue;
          var dx = stampOpts.flipH ? (region.w - 1 - rx) : rx;
          var dy = stampOpts.flipV ? (region.h - 1 - ry) : ry;
          var attr = region.attrMap ? region.attrMap[si] : 0;
          if (stampOpts.flipH) attr ^= ((emu.TILE_ATTR && emu.TILE_ATTR.FLIP_X) || 1);
          if (stampOpts.flipV) attr ^= ((emu.TILE_ATTR && emu.TILE_ATTR.FLIP_Y) || 2);
          if (level.setCell(x + dx, y + dy, {
            tile: tile,
            palette: region.palMap ? region.palMap[si] : 0,
            attr: attr
          }, { noHistory: true })) changed++;
        }
      }
      if (stampOpts.includeObjects && region.objects) {
        for (var i = 0; i < region.objects.length; i++) {
          var obj = clonePlain(region.objects[i]);
          obj.x += x;
          obj.y += y;
          level.objects.push(normalizeObject(obj));
        }
        syncLayers();
      }
      history.endBatch();
      return changed;
    };
    level.paste = function (x, y, stampOpts, callOpts) {
      if (!level.clipboard) return 0;
      return level.stamp(level.clipboard, x, y, stampOpts, callOpts);
    };
    // 從另一張關卡複製一塊過來（跨關卡蓋章）。
    level.stampFromLevel = function (other, sx, sy, sw, sh, x, y, stampOpts) {
      if (!other || !other.copyRegion) return 0;
      var region = other.copyRegion(sx, sy, sx + sw - 1, sy + sh - 1);
      return level.stamp(region, x, y, stampOpts);
    };

    /* ---- 尺寸與整體變換 ---- */
    // anchor: 'nw'|'n'|'ne'|'w'|'center'|'e'|'sw'|'s'|'se'，
    // 決定舊內容在新尺寸中的對齊位置；超出部分裁掉，空白補 0。
    level.resize = function (newW, newH, anchor, callOpts) {
      newW = clampInt(newW, 1, Editor.MAX_LEVEL_W);
      newH = clampInt(newH, 1, Editor.MAX_LEVEL_H);
      if (newW === level.w && newH === level.h) return level;
      anchor = anchor || 'nw';
      var offsetX = 0, offsetY = 0;
      if (anchor.indexOf('e') >= 0 && anchor !== 'center') {
        offsetX = newW - level.w;
      } else if (anchor === 'center' || anchor === 'n' || anchor === 's') {
        offsetX = Math.floor((newW - level.w) / 2);
      }
      if (anchor.indexOf('s') >= 0) {
        offsetY = newH - level.h;
      } else if (anchor === 'center' || anchor === 'w' || anchor === 'e') {
        offsetY = Math.floor((newH - level.h) / 2);
      }
      push('調整關卡尺寸 ' + newW + 'x' + newH, callOpts);
      var tiles = new Uint8Array(newW * newH);
      var palMap = new Uint8Array(newW * newH);
      var attrMap = new Uint8Array(newW * newH);
      for (var y = 0; y < level.h; y++) {
        for (var x = 0; x < level.w; x++) {
          var nx = x + offsetX, ny = y + offsetY;
          if (nx < 0 || nx >= newW || ny < 0 || ny >= newH) continue;
          var si = y * level.w + x;
          var di = ny * newW + nx;
          tiles[di] = level.tiles[si];
          palMap[di] = level.palMap[si];
          attrMap[di] = level.attrMap[si];
        }
      }
      level.w = newW;
      level.h = newH;
      level.tiles = tiles;
      level.palMap = palMap;
      level.attrMap = attrMap;
      level.objects = level.objects.map(function (obj) {
        var copy = clonePlain(obj);
        copy.x += offsetX;
        copy.y += offsetY;
        return copy;
      }).filter(function (obj) {
        return obj.x >= 0 && obj.x < newW && obj.y >= 0 && obj.y < newH;
      });
      syncLayers();
      return level;
    };
    level.shift = function (dx, dy, wrap, callOpts) {
      dx = clampInt(dx || 0, -level.w, level.w);
      dy = clampInt(dy || 0, -level.h, level.h);
      if (!dx && !dy) return level;
      push('平移關卡', callOpts);
      var tiles = new Uint8Array(level.w * level.h);
      var palMap = new Uint8Array(level.w * level.h);
      var attrMap = new Uint8Array(level.w * level.h);
      for (var y = 0; y < level.h; y++) {
        for (var x = 0; x < level.w; x++) {
          var nx = x + dx, ny = y + dy;
          if (wrap) {
            nx = ((nx % level.w) + level.w) % level.w;
            ny = ((ny % level.h) + level.h) % level.h;
          }
          if (!level.inBounds(nx, ny)) continue;
          var si = y * level.w + x;
          var di = ny * level.w + nx;
          tiles[di] = level.tiles[si];
          palMap[di] = level.palMap[si];
          attrMap[di] = level.attrMap[si];
        }
      }
      level.tiles = tiles;
      level.palMap = palMap;
      level.attrMap = attrMap;
      level.objects = level.objects.map(function (obj) {
        var copy = clonePlain(obj);
        copy.x += dx;
        copy.y += dy;
        if (wrap) {
          copy.x = ((copy.x % level.w) + level.w) % level.w;
          copy.y = ((copy.y % level.h) + level.h) % level.h;
        }
        return copy;
      }).filter(function (obj) { return level.inBounds(obj.x, obj.y); });
      syncLayers();
      return level;
    };
    level.mirrorH = function (callOpts) {
      push('水平鏡射關卡', callOpts);
      var fx = (emu.TILE_ATTR && emu.TILE_ATTR.FLIP_X) || 1;
      for (var y = 0; y < level.h; y++) {
        for (var x = 0; x < Math.floor(level.w / 2); x++) {
          var a = y * level.w + x;
          var b = y * level.w + (level.w - 1 - x);
          var tmpT = level.tiles[a]; level.tiles[a] = level.tiles[b]; level.tiles[b] = tmpT;
          var tmpP = level.palMap[a]; level.palMap[a] = level.palMap[b]; level.palMap[b] = tmpP;
          var tmpA = level.attrMap[a] ^ fx;
          level.attrMap[a] = level.attrMap[b] ^ fx;
          level.attrMap[b] = tmpA;
        }
        if (level.w % 2 === 1) {
          var mid = y * level.w + Math.floor(level.w / 2);
          level.attrMap[mid] ^= fx;
        }
      }
      level.objects.forEach(function (obj) { obj.x = level.w - 1 - obj.x; });
      return level;
    };
    level.mirrorV = function (callOpts) {
      push('垂直鏡射關卡', callOpts);
      var fy = (emu.TILE_ATTR && emu.TILE_ATTR.FLIP_Y) || 2;
      for (var y = 0; y < Math.floor(level.h / 2); y++) {
        for (var x = 0; x < level.w; x++) {
          var a = y * level.w + x;
          var b = (level.h - 1 - y) * level.w + x;
          var tmpT = level.tiles[a]; level.tiles[a] = level.tiles[b]; level.tiles[b] = tmpT;
          var tmpP = level.palMap[a]; level.palMap[a] = level.palMap[b]; level.palMap[b] = tmpP;
          var tmpA = level.attrMap[a] ^ fy;
          level.attrMap[a] = level.attrMap[b] ^ fy;
          level.attrMap[b] = tmpA;
        }
      }
      if (level.h % 2 === 1) {
        var midY = Math.floor(level.h / 2);
        for (var mx = 0; mx < level.w; mx++) level.attrMap[midY * level.w + mx] ^= fy;
      }
      level.objects.forEach(function (obj) { obj.y = level.h - 1 - obj.y; });
      return level;
    };
    // 依內容裁掉四周全空的列/欄（保留 margin 格邊界）。
    level.trim = function (margin, callOpts) {
      margin = clampInt(margin || 0, 0, 16);
      var minX = level.w, maxX = -1, minY = level.h, maxY = -1;
      var x, y;
      for (y = 0; y < level.h; y++) {
        for (x = 0; x < level.w; x++) {
          var i = y * level.w + x;
          if (level.tiles[i] || level.attrMap[i]) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      level.objects.forEach(function (obj) {
        if (obj.x < minX) minX = obj.x;
        if (obj.x > maxX) maxX = obj.x;
        if (obj.y < minY) minY = obj.y;
        if (obj.y > maxY) maxY = obj.y;
      });
      if (maxX < 0) return level;
      minX = Math.max(0, minX - margin);
      minY = Math.max(0, minY - margin);
      maxX = Math.min(level.w - 1, maxX + margin);
      maxY = Math.min(level.h - 1, maxY + margin);
      var region = level.copyRegion(minX, minY, maxX, maxY);
      push('裁切關卡', callOpts);
      level.w = region.w;
      level.h = region.h;
      level.tiles = region.tiles;
      level.palMap = region.palMap;
      level.attrMap = region.attrMap;
      level.objects = region.objects.map(normalizeObject);
      syncLayers();
      return level;
    };

    /* ---- 物件層 ---- */
    level.addObject = function (type, x, y, props, callOpts) {
      var obj = normalizeObject({ type: type, x: x, y: y, props: props });
      var def = Editor.OBJECT_TYPES[obj.type];
      push('放置' + (def ? def.label : '物件'), callOpts);
      if (def && def.unique) {
        // 唯一物件（玩家起點/終點）重放時取代舊的。
        level.objects = level.objects.filter(function (o) {
          return o.type !== obj.type;
        });
      }
      level.objects.push(obj);
      syncLayers();
      return obj;
    };
    level.removeObject = function (ref, callOpts) {
      var index = typeof ref === 'number' ? ref : level.objects.indexOf(ref);
      if (index < 0 || index >= level.objects.length) return false;
      push('刪除物件', callOpts);
      level.objects.splice(index, 1);
      syncLayers();
      return true;
    };
    level.removeObjectsAt = function (x, y, callOpts) {
      var before = level.objects.length;
      var kept = level.objects.filter(function (o) {
        return !(o.x === x && o.y === y);
      });
      if (kept.length === before) return 0;
      push('刪除格上物件', callOpts);
      level.objects = kept;
      syncLayers();
      return before - kept.length;
    };
    level.objectsAt = function (x, y) {
      return level.objects.filter(function (o) { return o.x === x && o.y === y; });
    };
    level.findObjects = function (type) {
      return level.objects.filter(function (o) { return o.type === type; });
    };
    level.playerStart = function () {
      var found = level.findObjects('player');
      return found.length ? found[0] : null;
    };
    level.goal = function () {
      var found = level.findObjects('goal');
      return found.length ? found[0] : null;
    };
    level.moveObject = function (ref, x, y, callOpts) {
      var obj = typeof ref === 'number' ? level.objects[ref] : ref;
      if (!obj || level.objects.indexOf(obj) < 0) return false;
      push('移動物件', callOpts);
      obj.x = clampInt(x, -64, 4096);
      obj.y = clampInt(y, -64, 4096);
      return true;
    };
    level.setObjectProps = function (ref, props, callOpts) {
      var obj = typeof ref === 'number' ? level.objects[ref] : ref;
      if (!obj || level.objects.indexOf(obj) < 0) return false;
      push('修改物件屬性', callOpts);
      for (var k in (props || {})) {
        if (Object.prototype.hasOwnProperty.call(props, k)) obj.props[k] = props[k];
      }
      return true;
    };
    level.clearObjects = function (type, callOpts) {
      push('清除物件', callOpts);
      level.objects = type
        ? level.objects.filter(function (o) { return o.type !== type; })
        : [];
      syncLayers();
      return level;
    };

    /* ---- 可達性（BFS）與路徑 ---- */
    // 從起點出發，在非實心格上四連通擴散。opts.allowDiagonal 八連通，
    // opts.passable(x,y) 自訂可通行判斷（覆寫實心檢查）。
    level.reachableFrom = function (sx, sy, bfsOpts) {
      bfsOpts = bfsOpts || {};
      var visited = new Uint8Array(level.w * level.h);
      var distance = new Int32Array(level.w * level.h);
      var i;
      for (i = 0; i < distance.length; i++) distance[i] = -1;
      if (!level.inBounds(sx, sy)) {
        return { visited: visited, distance: distance, count: 0 };
      }
      var passable = bfsOpts.passable || function (x, y) {
        return !level.isSolid(x, y);
      };
      var dirs = bfsOpts.allowDiagonal
        ? [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]
        : [[1, 0], [-1, 0], [0, 1], [0, -1]];
      var queue = [{ x: sx, y: sy }];
      var head = 0;
      var startIndex = level.index(sx, sy);
      visited[startIndex] = 1;
      distance[startIndex] = 0;
      var count = 0;
      while (head < queue.length) {
        var cur = queue[head++];
        count++;
        for (var d = 0; d < dirs.length; d++) {
          var nx = cur.x + dirs[d][0];
          var ny = cur.y + dirs[d][1];
          if (!level.inBounds(nx, ny)) continue;
          var ni = level.index(nx, ny);
          if (visited[ni]) continue;
          if (!passable(nx, ny)) continue;
          visited[ni] = 1;
          distance[ni] = distance[level.index(cur.x, cur.y)] + 1;
          queue.push({ x: nx, y: ny });
        }
      }
      return { visited: visited, distance: distance, count: count };
    };
    level.isReachable = function (sx, sy, tx, ty, bfsOpts) {
      if (!level.inBounds(tx, ty)) return false;
      var result = level.reachableFrom(sx, sy, bfsOpts);
      return !!result.visited[level.index(tx, ty)];
    };
    // BFS 最短路徑（回傳格子清單，含起訖；無路回傳 null）。
    level.findPath = function (sx, sy, tx, ty, bfsOpts) {
      bfsOpts = bfsOpts || {};
      if (!level.inBounds(sx, sy) || !level.inBounds(tx, ty)) return null;
      var passable = bfsOpts.passable || function (x, y) {
        return !level.isSolid(x, y);
      };
      if (!passable(tx, ty) && !(sx === tx && sy === ty)) return null;
      var prev = new Int32Array(level.w * level.h);
      var i;
      for (i = 0; i < prev.length; i++) prev[i] = -2;
      var queue = [{ x: sx, y: sy }];
      var head = 0;
      prev[level.index(sx, sy)] = -1;
      var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      while (head < queue.length) {
        var cur = queue[head++];
        if (cur.x === tx && cur.y === ty) break;
        for (var d = 0; d < dirs.length; d++) {
          var nx = cur.x + dirs[d][0];
          var ny = cur.y + dirs[d][1];
          if (!level.inBounds(nx, ny)) continue;
          var ni = level.index(nx, ny);
          if (prev[ni] !== -2) continue;
          if (!passable(nx, ny)) continue;
          prev[ni] = level.index(cur.x, cur.y);
          queue.push({ x: nx, y: ny });
        }
      }
      var targetIndex = level.index(tx, ty);
      if (prev[targetIndex] === -2) return null;
      var path = [];
      var cursor = targetIndex;
      while (cursor !== -1) {
        path.push({ x: cursor % level.w, y: Math.floor(cursor / level.w) });
        cursor = prev[cursor];
      }
      path.reverse();
      return path;
    };
    // 找出所有被實心牆隔開的非實心「房間」，回傳每間的大小與代表點。
    level.findRooms = function () {
      var seen = new Uint8Array(level.w * level.h);
      var rooms = [];
      for (var y = 0; y < level.h; y++) {
        for (var x = 0; x < level.w; x++) {
          var i = level.index(x, y);
          if (seen[i] || level.isSolid(x, y)) continue;
          var result = level.reachableFrom(x, y);
          for (var j = 0; j < seen.length; j++) {
            if (result.visited[j]) seen[j] = 1;
          }
          rooms.push({ x: x, y: y, size: result.count });
        }
      }
      rooms.sort(function (a, b) { return b.size - a.size; });
      return rooms;
    };

    /* ---- 自動拼貼（autotile） ---- */
    // 鄰居位元遮罩：北=1、東=2、南=4、西=8，bit 為 1 表示該側
    // 也是「同類實心」。16 種組合對應 baseTile 起的 16 張 blob 圖磚。
    level.neighborMask = function (x, y, isMember) {
      var mask = 0;
      if (isMember(x, y - 1)) mask |= 1;
      if (isMember(x + 1, y)) mask |= 2;
      if (isMember(x, y + 1)) mask |= 4;
      if (isMember(x - 1, y)) mask |= 8;
      return mask;
    };
    // rules: {baseTile, mapping:[16 個圖磚編號], source:'solid'|'tiles',
    //         solidTiles:[...], palette, keepPalette, setSolid}
    // 只改寫成員格的圖磚編號；回傳變更格數。
    level.autoTile = function (rules, callOpts) {
      rules = rules || {};
      var baseTile = clampInt(rules.baseTile || 0, 0, 255);
      var mapping = [];
      var i;
      for (i = 0; i < 16; i++) {
        mapping.push(rules.mapping && rules.mapping[i] != null
          ? (rules.mapping[i] & 0xFF) : ((baseTile + i) & 0xFF));
      }
      var memberTiles = null;
      if (rules.source === 'tiles' && Array.isArray(rules.solidTiles)) {
        memberTiles = {};
        rules.solidTiles.forEach(function (t) { memberTiles[t & 0xFF] = true; });
      }
      function isMember(x, y) {
        if (!level.inBounds(x, y)) {
          // 地圖邊界外視為同類，讓邊緣牆面不會露出內側邊。
          return rules.edgeAsMember !== false;
        }
        if (memberTiles) return !!memberTiles[level.tiles[level.index(x, y)]];
        return level.isSolid(x, y);
      }
      // 先算完所有遮罩再套用，避免改圖磚影響後續判斷（source=tiles 時）。
      var plan = [];
      for (var y = 0; y < level.h; y++) {
        for (var x = 0; x < level.w; x++) {
          if (!isMember(x, y)) continue;
          var mask = level.neighborMask(x, y, isMember);
          plan.push({ x: x, y: y, tile: mapping[mask], mask: mask });
        }
      }
      push('自動拼貼', callOpts);
      var changed = 0;
      for (i = 0; i < plan.length; i++) {
        var cell = { tile: plan[i].tile };
        if (rules.palette != null && !rules.keepPalette) {
          cell.palette = rules.palette;
        }
        if (rules.setSolid !== false && !memberTiles) cell.solid = true;
        if (level.setCell(plan[i].x, plan[i].y, cell,
            { noHistory: true })) changed++;
      }
      return changed;
    };
    // 預覽 autotile 結果（不修改），回傳 [{x,y,tile,mask}]。
    level.autoTilePreview = function (rules) {
      var copy = level.clone();
      copy.autoTile(rules, { noHistory: true });
      var plan = [];
      for (var y = 0; y < level.h; y++) {
        for (var x = 0; x < level.w; x++) {
          var i = level.index(x, y);
          if (copy.tiles[i] !== level.tiles[i]) {
            plan.push({ x: x, y: y, tile: copy.tiles[i] });
          }
        }
      }
      return plan;
    };
    // 對角補角：blob 16 圖磚之外，內凹角需要額外圖磚時的輔助判斷。
    level.cornerMask = function (x, y, isMember) {
      var mask = 0;
      if (isMember(x + 1, y - 1)) mask |= 1; // 東北
      if (isMember(x + 1, y + 1)) mask |= 2; // 東南
      if (isMember(x - 1, y + 1)) mask |= 4; // 西南
      if (isMember(x - 1, y - 1)) mask |= 8; // 西北
      return mask;
    };

    /* ---- 驗證 ---- */
    level.validate = function (validateOpts) {
      validateOpts = validateOpts || {};
      var warnings = [];
      function warn(severity, code, message, x, y) {
        warnings.push({
          severity: severity, code: code, message: message,
          x: x == null ? null : x, y: y == null ? null : y
        });
      }
      var players = level.findObjects('player');
      var goals = level.findObjects('goal');
      if (!players.length) {
        warn('error', 'no-player-start', '關卡缺少玩家起點');
      }
      if (players.length > 1) {
        warn('warning', 'multiple-player-starts',
          '玩家起點有 ' + players.length + ' 個，通常只需要一個',
          players[1].x, players[1].y);
      }
      if (!goals.length && !validateOpts.allowNoGoal) {
        warn('warning', 'no-goal', '關卡缺少終點');
      }
      if (goals.length > 1) {
        warn('warning', 'multiple-goals',
          '終點有 ' + goals.length + ' 個', goals[1].x, goals[1].y);
      }
      var i;
      for (i = 0; i < level.objects.length; i++) {
        var obj = level.objects[i];
        var def = Editor.OBJECT_TYPES[obj.type];
        var label = def ? def.label : obj.type;
        if (!level.inBounds(obj.x, obj.y)) {
          warn('error', 'object-out-of-bounds',
            label + ' 位於地圖外（' + obj.x + ',' + obj.y + '）', obj.x, obj.y);
        } else if (level.isSolid(obj.x, obj.y)) {
          warn('warning', 'object-in-solid',
            label + ' 埋在實心格內（' + obj.x + ',' + obj.y + '）', obj.x, obj.y);
        }
      }
      var solidCount = 0;
      var tileUsed = {};
      for (i = 0; i < level.tiles.length; i++) {
        if (level.attrMap[i] & solidBit()) solidCount++;
        if (level.tiles[i]) tileUsed[level.tiles[i]] = true;
      }
      if (Object.keys(tileUsed).length === 0 && !level.objects.length) {
        warn('info', 'empty-level', '關卡是空的');
      }
      if (solidCount === level.tiles.length) {
        warn('error', 'all-solid', '整張關卡都是實心格，玩家無處可站');
      }
      // 可達性：以玩家起點 BFS，檢查終點與收集物。
      if (players.length) {
        var start = players[0];
        if (level.inBounds(start.x, start.y) && level.isSolid(start.x, start.y)) {
          warn('error', 'player-in-solid', '玩家起點在實心格內',
            start.x, start.y);
        } else if (level.inBounds(start.x, start.y)) {
          var reach = level.reachableFrom(start.x, start.y, validateOpts);
          for (i = 0; i < goals.length; i++) {
            var goal = goals[i];
            if (level.inBounds(goal.x, goal.y) &&
                !reach.visited[level.index(goal.x, goal.y)]) {
              warn('error', 'goal-unreachable',
                '終點無法從玩家起點抵達（被實心牆隔開）', goal.x, goal.y);
            }
          }
          var collectTypes = validateOpts.collectTypes ||
            ['coin', 'key', 'powerup', 'checkpoint'];
          for (i = 0; i < level.objects.length; i++) {
            var item = level.objects[i];
            if (collectTypes.indexOf(item.type) < 0) continue;
            if (!level.inBounds(item.x, item.y)) continue;
            if (!reach.visited[level.index(item.x, item.y)]) {
              var itemDef = Editor.OBJECT_TYPES[item.type];
              warn('warning', 'collectible-unreachable',
                (itemDef ? itemDef.label : item.type) +
                ' 無法抵達（' + item.x + ',' + item.y + '）', item.x, item.y);
            }
          }
          var rooms = level.findRooms();
          if (rooms.length > 1) {
            warn('info', 'multiple-rooms',
              '地圖被實心牆分成 ' + rooms.length + ' 個互不相通的區域');
          }
          if (validateOpts.requireKeysForDoors) {
            var doors = level.findObjects('door').length;
            var keys = level.findObjects('key').length;
            if (doors > keys) {
              warn('warning', 'not-enough-keys',
                '門有 ' + doors + ' 扇但鑰匙只有 ' + keys + ' 把');
            }
          }
        }
      }
      return warnings;
    };
    level.stats = function () {
      var solid = 0;
      var used = {};
      var palettesUsed = {};
      for (var i = 0; i < level.tiles.length; i++) {
        if (level.attrMap[i] & solidBit()) solid++;
        if (level.tiles[i]) used[level.tiles[i]] = true;
        palettesUsed[level.palMap[i] & 3] = true;
      }
      var byType = {};
      level.objects.forEach(function (o) {
        byType[o.type] = (byType[o.type] || 0) + 1;
      });
      return {
        name: level.name,
        w: level.w, h: level.h,
        cells: level.tiles.length,
        solidCells: solid,
        openCells: level.tiles.length - solid,
        distinctTiles: Object.keys(used).length,
        palettesUsed: Object.keys(palettesUsed).length,
        objects: level.objects.length,
        objectsByType: byType,
        checksum: fnvHash(level.tiles)
      };
    };
    level.clone = function () {
      var copy = Editor.createLevel({
        name: level.name, w: level.w, h: level.h, meta: level.meta
      });
      copy.deserialize(level.serialize(), { noHistory: true });
      copy.clearHistory();
      return copy;
    };
    level.equals = function (other) {
      if (!other || other.w !== level.w || other.h !== level.h) return false;
      var i;
      for (i = 0; i < level.tiles.length; i++) {
        if (level.tiles[i] !== other.tiles[i]) return false;
        if (level.palMap[i] !== other.palMap[i]) return false;
        if (level.attrMap[i] !== other.attrMap[i]) return false;
      }
      return level.objects.length === other.objects.length;
    };
    // 文字地圖匯出：# 實心、. 空地、物件以字母標示，方便快速檢視。
    level.toTextMap = function () {
      var glyphs = {
        player: 'P', enemy: 'E', coin: 'c', goal: 'G', checkpoint: 'K',
        door: 'D', key: 'k', spike: '^', spring: 'S', sign: '!',
        npc: 'N', spawn: 'e', powerup: '*', switch: 's', warp: 'W'
      };
      var grid = [];
      var x, y;
      for (y = 0; y < level.h; y++) {
        var row = [];
        for (x = 0; x < level.w; x++) {
          row.push(level.isSolid(x, y) ? '#' : (level.getTile(x, y) ? '+' : '.'));
        }
        grid.push(row);
      }
      level.objects.forEach(function (obj) {
        if (level.inBounds(obj.x, obj.y)) {
          grid[obj.y][obj.x] = glyphs[obj.type] || '?';
        }
      });
      return grid.map(function (row) { return row.join(''); }).join('\n');
    };
    // 從文字地圖匯入（# 實心牆、. 空地、P/G/c 等物件字母）。
    level.fromTextMap = function (text, importOpts, callOpts) {
      importOpts = importOpts || {};
      var wallTile = importOpts.wallTile == null ? 1 : importOpts.wallTile;
      var floorTile = importOpts.floorTile == null ? 0 : importOpts.floorTile;
      var lines = String(text || '').replace(/\r/g, '').split('\n')
        .filter(function (line, idx, arr) {
          return line.length || (idx > 0 && idx < arr.length - 1);
        });
      if (!lines.length) return level;
      var newW = 0;
      lines.forEach(function (line) { newW = Math.max(newW, line.length); });
      push('匯入文字地圖', callOpts);
      level.w = clampInt(newW, 1, Editor.MAX_LEVEL_W);
      level.h = clampInt(lines.length, 1, Editor.MAX_LEVEL_H);
      level.tiles = new Uint8Array(level.w * level.h);
      level.palMap = new Uint8Array(level.w * level.h);
      level.attrMap = new Uint8Array(level.w * level.h);
      level.objects = [];
      var glyphToType = {
        P: 'player', E: 'enemy', c: 'coin', G: 'goal', K: 'checkpoint',
        D: 'door', k: 'key', '^': 'spike', S: 'spring', '!': 'sign',
        N: 'npc', e: 'spawn', '*': 'powerup', s: 'switch', W: 'warp'
      };
      for (var y = 0; y < level.h; y++) {
        var line = lines[y] || '';
        for (var x = 0; x < level.w && x < line.length; x++) {
          var ch = line[x];
          var i = level.index(x, y);
          if (ch === '#') {
            level.tiles[i] = wallTile & 0xFF;
            level.attrMap[i] = solidBit();
          } else if (ch === '+') {
            level.tiles[i] = floorTile & 0xFF;
          } else if (glyphToType[ch]) {
            level.objects.push(normalizeObject({
              type: glyphToType[ch], x: x, y: y
            }));
          }
        }
      }
      syncLayers();
      return level;
    };

    /* ---- 程序化生成（迷宮 / 房間） ---- */
    // 遞迴分割迷宮：牆圖磚 wallTile，通道保持空地。
    level.generateMaze = function (genOpts, callOpts) {
      genOpts = genOpts || {};
      var wallTile = genOpts.wallTile == null ? 1 : genOpts.wallTile;
      var rng = emu.createRng ? emu.createRng(genOpts.seed || 1) : null;
      var rand = rng ? function () { return rng.float(); }
        : function () { return Math.random(); };
      push('生成迷宮', callOpts);
      level.clear({ noHistory: true });
      level.fillAll({ tile: wallTile, solid: true }, { noHistory: true });
      // 以奇數座標為通道節點做 DFS 挖牆。
      var stack = [{ x: 1, y: 1 }];
      level.setCell(1, 1, { tile: 0, attr: 0 }, { noHistory: true });
      var dirs = [[2, 0], [-2, 0], [0, 2], [0, -2]];
      while (stack.length) {
        var cur = stack[stack.length - 1];
        var options = [];
        for (var d = 0; d < dirs.length; d++) {
          var nx = cur.x + dirs[d][0];
          var ny = cur.y + dirs[d][1];
          if (nx > 0 && nx < level.w - 1 && ny > 0 && ny < level.h - 1 &&
              level.isSolid(nx, ny)) {
            options.push({ x: nx, y: ny, wx: cur.x + dirs[d][0] / 2,
              wy: cur.y + dirs[d][1] / 2 });
          }
        }
        if (!options.length) { stack.pop(); continue; }
        var next = options[Math.floor(rand() * options.length)];
        level.setCell(next.wx, next.wy, { tile: 0, attr: 0 },
          { noHistory: true });
        level.setCell(next.x, next.y, { tile: 0, attr: 0 },
          { noHistory: true });
        stack.push({ x: next.x, y: next.y });
      }
      if (genOpts.placePlayer !== false) {
        level.addObject('player', 1, 1, {}, { noHistory: true });
      }
      if (genOpts.placeGoal !== false) {
        var gx = level.w - 2, gy = level.h - 2;
        if (gx % 2 === 0) gx--;
        if (gy % 2 === 0) gy--;
        level.addObject('goal', Math.max(1, gx), Math.max(1, gy), {},
          { noHistory: true });
      }
      return level;
    };
    // 隨機房間 + 走廊（roguelike 風格），房間之間以 L 型走廊連接。
    level.generateRooms = function (genOpts, callOpts) {
      genOpts = genOpts || {};
      var wallTile = genOpts.wallTile == null ? 1 : genOpts.wallTile;
      var roomCount = clampInt(genOpts.rooms || 8, 1, 64);
      var rng = emu.createRng ? emu.createRng(genOpts.seed || 7) : null;
      var rand = rng ? function () { return rng.float(); }
        : function () { return Math.random(); };
      push('生成房間地圖', callOpts);
      level.clear({ noHistory: true });
      level.fillAll({ tile: wallTile, solid: true }, { noHistory: true });
      var rooms = [];
      var attempts = 0;
      while (rooms.length < roomCount && attempts++ < roomCount * 30) {
        var rw = 3 + Math.floor(rand() * 6);
        var rh = 3 + Math.floor(rand() * 5);
        var rx = 1 + Math.floor(rand() * Math.max(1, level.w - rw - 2));
        var ry = 1 + Math.floor(rand() * Math.max(1, level.h - rh - 2));
        var overlap = false;
        for (var i = 0; i < rooms.length; i++) {
          var r = rooms[i];
          if (rx < r.x + r.w + 1 && rx + rw + 1 > r.x &&
              ry < r.y + r.h + 1 && ry + rh + 1 > r.y) {
            overlap = true;
            break;
          }
        }
        if (overlap) continue;
        rooms.push({ x: rx, y: ry, w: rw, h: rh,
          cx: rx + Math.floor(rw / 2), cy: ry + Math.floor(rh / 2) });
        level.rectFill(rx, ry, rx + rw - 1, ry + rh - 1,
          { tile: 0, attr: 0 }, { noHistory: true });
      }
      for (var c = 1; c < rooms.length; c++) {
        var a = rooms[c - 1], b = rooms[c];
        level.lineDraw(a.cx, a.cy, b.cx, a.cy, { tile: 0, attr: 0 },
          { noHistory: true });
        level.lineDraw(b.cx, a.cy, b.cx, b.cy, { tile: 0, attr: 0 },
          { noHistory: true });
      }
      if (rooms.length && genOpts.placePlayer !== false) {
        level.addObject('player', rooms[0].cx, rooms[0].cy, {},
          { noHistory: true });
      }
      if (rooms.length > 1 && genOpts.placeGoal !== false) {
        var last = rooms[rooms.length - 1];
        level.addObject('goal', last.cx, last.cy, {}, { noHistory: true });
      }
      return rooms;
    };

    /* ---- 序列化 ---- */
    level.serialize = function () {
      return JSON.stringify({
        magic: 'KC8LEVEL1',
        version: 1,
        name: level.name,
        w: level.w,
        h: level.h,
        meta: level.meta,
        tiles: bytesToB64(rleEncode(level.tiles)),
        palMap: bytesToB64(rleEncode(level.palMap)),
        attrMap: bytesToB64(rleEncode(level.attrMap)),
        objects: level.objects
      });
    };
    level.deserialize = function (text, callOpts) {
      var obj = typeof text === 'string' ? JSON.parse(text) : text;
      if (!obj || (obj.magic && obj.magic !== 'KC8LEVEL1')) {
        throw new Error('不是有效的 KC-8 關卡檔案');
      }
      push('載入關卡', callOpts);
      level.name = obj.name || level.name;
      level.w = clampInt(obj.w || Editor.DEFAULT_LEVEL_W, 1, Editor.MAX_LEVEL_W);
      level.h = clampInt(obj.h || Editor.DEFAULT_LEVEL_H, 1, Editor.MAX_LEVEL_H);
      level.meta = clonePlain(obj.meta || {});
      var cells = level.w * level.h;
      function decodeLayer(value) {
        if (typeof value === 'string') {
          return rleDecode(b64ToBytes(value), cells);
        }
        if (Array.isArray(value)) {
          var out = new Uint8Array(cells);
          for (var i = 0; i < Math.min(cells, value.length); i++) {
            out[i] = value[i] & 0xFF;
          }
          return out;
        }
        return new Uint8Array(cells);
      }
      level.tiles = decodeLayer(obj.tiles);
      level.palMap = decodeLayer(obj.palMap);
      level.attrMap = decodeLayer(obj.attrMap);
      level.objects = (obj.objects || []).map(normalizeObject);
      syncLayers();
      return level;
    };

    /* ---- 組譯匯出 ---- */
    // label_header: .byte w,h,物件數
    // label_tilemap / _palmap / _attrmap: 每列一組 .byte
    // label_objects: 每物件 .byte 類型碼,x,y,props低位元組
    level.toAsm = function (asmOpts) {
      asmOpts = asmOpts || {};
      var label = sanitizeLabel(asmOpts.label || level.name, 'level');
      var lines = [];
      lines.push('; 關卡：' + commentSafe(level.name) + '（' +
        level.w + 'x' + level.h + ' 圖磚，' + level.objects.length + ' 個物件）');
      lines.push(label + '_header:');
      lines.push('  .byte ' + level.w + ',' + level.h + ',' +
        level.objects.length);
      function layerLines(layerName, data, mask) {
        lines.push(label + '_' + layerName + ':');
        for (var y = 0; y < level.h; y++) {
          var row = [];
          for (var x = 0; x < level.w; x++) {
            row.push(hexByte(data[y * level.w + x] & mask));
          }
          // 太寬的列切成每段 32 個，避免單行過長。
          for (var s = 0; s < row.length; s += 32) {
            lines.push('  .byte ' + row.slice(s, s + 32).join(','));
          }
        }
      }
      layerLines('tilemap', level.tiles, 0xFF);
      layerLines('palmap', level.palMap, 0x03);
      layerLines('attrmap', level.attrMap, 0xFF);
      lines.push(label + '_objects:');
      if (!level.objects.length) {
        lines.push('  .byte $00 ; 無物件');
      }
      for (var i = 0; i < level.objects.length; i++) {
        var obj = level.objects[i];
        var def = Editor.OBJECT_TYPES[obj.type];
        var propByte = 0;
        if (obj.props) {
          if (obj.props.palette != null) propByte |= obj.props.palette & 3;
          if (obj.props.flipX) propByte |= 0x40;
          if (obj.props.flipY) propByte |= 0x80;
          if (obj.props.value != null) propByte = obj.props.value & 0xFF;
        }
        lines.push('  .byte ' + hexByte(def ? def.code : 0) + ',' +
          hexByte(obj.x) + ',' + hexByte(obj.y) + ',' + hexByte(propByte) +
          ' ; ' + (def ? def.label : obj.type));
      }
      return lines.join('\n') + '\n';
    };

    /* ---- 寫入主機記憶體（預覽） ---- */
    // mem 可為 Uint8Array(65536) 或具 write(addr,value) 的物件。
    // opts: {camX, camY（圖磚座標）, wrap, writePattern, writePalette,
    //        writeObjects, enableDisplay, scrollX, scrollY}
    level.renderToMem = function (mem, tileset, renderOpts) {
      renderOpts = renderOpts || {};
      if (!mem) throw new Error('renderToMem 需要記憶體物件');
      var MEM = emu.MEM || {};
      var patternStart = MEM.PATTERN_START || 0xC000;
      var tilemapStart = MEM.TILEMAP_START || 0xD000;
      var palmapStart = MEM.PALMAP_START || 0xD400;
      var attrmapStart = MEM.ATTRMAP_START || 0xD800;
      var oamStart = MEM.OAM_START || 0xE000;
      var palramStart = MEM.PALRAM_START || 0xE100;
      var mapW = emu.MAP_W || 32;
      var mapH = emu.MAP_H || 32;
      function write(addr, value) {
        if (typeof mem.write === 'function') mem.write(addr, value & 0xFF);
        else mem[addr] = value & 0xFF;
      }
      var summary = {
        patternBytes: 0, tilemapCells: 0, palmapCells: 0,
        attrmapCells: 0, paletteBytes: 0, sprites: 0
      };
      if (tileset && renderOpts.writePattern !== false) {
        var pattern = tileset.toPatternBytes();
        for (var i = 0; i < pattern.length; i++) {
          write(patternStart + i, pattern[i]);
        }
        summary.patternBytes = pattern.length;
      }
      if (tileset && renderOpts.writePalette !== false) {
        var ram = tileset.paletteRam();
        for (var p = 0; p < ram.length; p++) write(palramStart + p, ram[p]);
        summary.paletteBytes = ram.length;
      }
      var camX = clampInt(renderOpts.camX || 0, -level.w, level.w);
      var camY = clampInt(renderOpts.camY || 0, -level.h, level.h);
      for (var ty = 0; ty < mapH; ty++) {
        for (var tx = 0; tx < mapW; tx++) {
          var sx = camX + tx;
          var sy = camY + ty;
          if (renderOpts.wrap) {
            sx = ((sx % level.w) + level.w) % level.w;
            sy = ((sy % level.h) + level.h) % level.h;
          }
          var index = ty * mapW + tx;
          var tile = 0, pal = 0, attr = 0;
          if (level.inBounds(sx, sy)) {
            var si = level.index(sx, sy);
            tile = level.tiles[si];
            pal = level.palMap[si] & 3;
            attr = level.attrMap[si];
          }
          write(tilemapStart + index, tile);
          write(palmapStart + index, pal);
          write(attrmapStart + index, attr);
          summary.tilemapCells++;
          summary.palmapCells++;
          summary.attrmapCells++;
        }
      }
      if (renderOpts.writeObjects !== false) {
        var slot = 0;
        for (var o = 0; o < level.objects.length && slot < 64; o++) {
          var obj = level.objects[o];
          var px = (obj.x - camX) * 8;
          var py = (obj.y - camY) * 8;
          if (px < -8 || px > 255 || py < -8 || py > 239) continue;
          var def = Editor.OBJECT_TYPES[obj.type];
          var objTile = obj.props && obj.props.tile != null
            ? obj.props.tile : (def ? def.tile : 0);
          var objAttr = 0;
          if (obj.props) {
            if (obj.props.palette != null) objAttr |= obj.props.palette & 3;
            if (obj.props.flipX) objAttr |= 0x40;
            if (obj.props.flipY) objAttr |= 0x80;
            if (obj.props.behind) objAttr |= 0x20;
          }
          write(oamStart + slot * 4, py & 0xFF);
          write(oamStart + slot * 4 + 1, px & 0xFF);
          write(oamStart + slot * 4 + 2, objTile & 0xFF);
          write(oamStart + slot * 4 + 3, objAttr & 0xFF);
          slot++;
        }
        summary.sprites = slot;
        // 其餘 OAM 槽位藏到畫面外（y=240 不顯示）。
        for (var s = slot; s < 64; s++) {
          write(oamStart + s * 4, 240);
          write(oamStart + s * 4 + 1, 0);
          write(oamStart + s * 4 + 2, 0);
          write(oamStart + s * 4 + 3, 0);
        }
      }
      if (renderOpts.enableDisplay !== false && emu.IO) {
        var ctrl = (emu.PPUCTRL_BITS ? emu.PPUCTRL_BITS.BG : 0x20) |
          (emu.PPUCTRL_BITS ? emu.PPUCTRL_BITS.SPRITES : 0x40);
        write(emu.IO.PPUCTRL, ctrl);
        write(emu.IO.SCROLLX, (renderOpts.scrollX || 0) & 0xFF);
        write(emu.IO.SCROLLY, (renderOpts.scrollY || 0) & 0xFF);
      }
      return summary;
    };

    if (Array.isArray(levelOpts.objects)) {
      level.objects = levelOpts.objects.map(normalizeObject);
      syncLayers();
    }
    if (levelOpts.tiles) {
      for (var ti = 0; ti < Math.min(levelOpts.tiles.length, level.tiles.length); ti++) {
        level.tiles[ti] = levelOpts.tiles[ti] & 0xFF;
      }
    }
    history.clear();
    return level;
  };
  Editor.deserializeLevel = function (text) {
    var level = Editor.createLevel();
    level.deserialize(text, { noHistory: true });
    level.clearHistory();
    return level;
  };

/* ============================================================
* 內建範例圖磚（程序化繪製，非資料表）
* 磚牆、草地、木板、水面、主角/敵人/金幣等，給新專案起步用。
* ============================================================ */
Editor.PRESET_TILES = {
brick: 1, grass: 2, dirt: 3, wood: 4, water: 5, stone: 6,
sand: 7, lava: 8, cloud: 9, bush: 10, trunk: 11, leaves: 12,
roof: 13, door: 14, window: 15, coin: 0xA0, heart: 0xA1,
key: 0xA2, player: 0x80, enemy: 0x90, goalFlag: 0xB0
};
Editor.paintPresetTiles = function (tileset) {
if (!tileset) throw new Error('paintPresetTiles 需要圖磚集');
var P = Editor.PRESET_TILES;
var noHist = { noHistory: true};
tileset.beginBatch();
// 磚牆：錯縫磚塊
tileset.fillTile(P.brick, 2, noHist);
for (var y = 0; y < 8; y += 2) {
for (var x = 0; x < 8; x++) tileset.setPixel(P.brick, x, y, 1, noHist);
}
[0, 4].forEach(function (x) {
tileset.setPixel(P.brick, x, 1, 1, noHist);
});
[2, 6].forEach(function (x) {
tileset.setPixel(P.brick, x, 3, 1, noHist);
tileset.setPixel(P.brick, x, 7, 1, noHist);
});
[0, 4].forEach(function (x) {
tileset.setPixel(P.brick, x, 5, 1, noHist);
});
// 草地：上半草葉、下半泥土
tileset.fillTile(P.grass, 3, noHist);
tileset.drawRect(P.grass, 0, 4, 7, 7, 1, true, noHist);
[0, 2, 5, 7].forEach(function (x) {
tileset.setPixel(P.grass, x, 4, 3, noHist);
});
tileset.setPixel(P.grass, 1, 6, 2, noHist);
tileset.setPixel(P.grass, 5, 5, 2, noHist);
// 泥土：雜訊點
tileset.fillTile(P.dirt, 1, noHist);
tileset.noiseTile(P.dirt, 42, 0.35, [2], noHist);
for (var dx = 0; dx < 8; dx++) {
for (var dy = 0; dy < 8; dy++) {
if (tileset.getPixel(P.dirt, dx, dy) === 0) {
tileset.setPixel(P.dirt, dx, dy, 1, noHist);
}
}
}
// 木板：橫紋
tileset.fillTile(P.wood, 2, noHist);
[0, 3, 6].forEach(function (row) {
for (var x2 = 0; x2 < 8; x2++) tileset.setPixel(P.wood, x2, row, 1, noHist);
});
tileset.setPixel(P.wood, 6, 1, 3, noHist);
tileset.setPixel(P.wood, 2, 4, 3, noHist);
// 水面：波紋
tileset.fillTile(P.water, 2, noHist);
tileset.drawLine(P.water, 0, 1, 3, 1, 3, noHist);
tileset.drawLine(P.water, 4, 4, 7, 4, 3, noHist);
tileset.drawLine(P.water, 1, 6, 4, 6, 1, noHist);
// 石頭：邊框 + 裂紋
tileset.fillTile(P.stone, 2, noHist);
tileset.drawRect(P.stone, 0, 0, 7, 7, 1, false, noHist);
tileset.drawLine(P.stone, 2, 2, 4, 4, 1, noHist);
tileset.drawLine(P.stone, 4, 4, 3, 6, 1, noHist);
tileset.setPixel(P.stone, 6, 2, 3, noHist);
// 沙地
tileset.fillTile(P.sand, 3, noHist);
tileset.noiseTile(P.sand, 99, 0.2, [2], noHist);
for (var sx = 0; sx < 8; sx++) {
for (var sy = 0; sy < 8; sy++) {
if (tileset.getPixel(P.sand, sx, sy) === 0) {
tileset.setPixel(P.sand, sx, sy, 3, noHist);
}
}
}
// 熔岩：亮點氣泡
tileset.fillTile(P.lava, 2, noHist);
tileset.drawEllipse(P.lava, 2, 2, 1, 1, 3, true, noHist);
tileset.drawEllipse(P.lava, 5, 5, 2, 1, 3, true, noHist);
tileset.setPixel(P.lava, 7, 1, 1, noHist);
// 雲
tileset.clearTile(P.cloud, noHist);
tileset.drawEllipse(P.cloud, 3, 4, 3, 2, 3, true, noHist);
tileset.drawEllipse(P.cloud, 5, 3, 2, 2, 3, true, noHist);
// 灌木與樹
tileset.clearTile(P.bush, noHist);
tileset.drawEllipse(P.bush, 3, 5, 3, 2, 2, true, noHist);
tileset.setPixel(P.bush, 2, 4, 3, noHist);
tileset.setPixel(P.bush, 5, 5, 3, noHist);
tileset.clearTile(P.trunk, noHist);
tileset.drawRect(P.trunk, 3, 0, 4, 7, 1, true, noHist);
tileset.clearTile(P.leaves, noHist);
tileset.drawEllipse(P.leaves, 3, 3, 3, 3, 2, true, noHist);
tileset.setPixel(P.leaves, 2, 2, 3, noHist);
tileset.setPixel(P.leaves, 5, 4, 3, noHist);
// 屋頂 / 門 / 窗
tileset.fillTile(P.roof, 2, noHist);
tileset.drawLine(P.roof, 0, 7, 3, 0, 1, noHist);
tileset.drawLine(P.roof, 7, 7, 4, 0, 1, noHist);
tileset.clearTile(P.door, noHist);
tileset.drawRect(P.door, 1, 0, 6, 7, 1, true, noHist);
tileset.drawRect(P.door, 2, 1, 5, 6, 2, true, noHist);
tileset.setPixel(P.door, 5, 4, 3, noHist);
tileset.clearTile(P.window, noHist);
tileset.drawRect(P.window, 1, 1, 6, 6, 3, true, noHist);
tileset.drawLine(P.window, 3, 1, 3, 6, 1, noHist);
tileset.drawLine(P.window, 1, 3, 6, 3, 1, noHist);
tileset.drawRect(P.window, 1, 1, 6, 6, 1, false, noHist);
// 金幣 / 愛心 / 鑰匙
tileset.clearTile(P.coin, noHist);
tileset.drawEllipse(P.coin, 3, 3, 3, 3, 3, true, noHist);
tileset.drawEllipse(P.coin, 3, 3, 3, 3, 1, false, noHist);
tileset.setPixel(P.coin, 3, 2, 2, noHist);
tileset.setPixel(P.coin, 3, 4, 2, noHist);
tileset.clearTile(P.heart, noHist);
tileset.importFromStrings([[
'.11..11.', '13311331', '13333331', '13333331',
'.133331.', '..1331..', '...11...', '........'
]], P.heart, noHist);
tileset.clearTile(P.key, noHist);
tileset.drawEllipse(P.key, 2, 2, 2, 2, 3, false, noHist);
tileset.drawLine(P.key, 4, 4, 7, 7, 3, noHist);
tileset.setPixel(P.key, 7, 5, 3, noHist);
tileset.setPixel(P.key, 5, 7, 3, noHist);
// 主角（兩幀走路：0x80 站立、0x81 跨步）
tileset.importFromStrings([
[
'..333...', '.33333..', '.31313..', '..333...',
'.22222..', '2.222.2.', '..2.2...', '.22.22..'
],
[
'..333...', '.33333..', '.31313..', '..333...',
'.22222..', '2.222.2.', '.2...2..', '22....22'
]
], P.player, noHist);
// 敵人（兩幀）
tileset.importFromStrings([
[
'.11111..', '12222221', '12313221', '12222221',
'.122221.', '..1..1..', '.11..11.', '........'
],
[
'.11111..', '12222221', '12313221', '12222221',
'.122221.', '.1....1.', '11....11', '........'
]
], P.enemy, noHist);
// 終點旗
tileset.clearTile(P.goalFlag, noHist);
tileset.drawLine(P.goalFlag, 1, 0, 1, 7, 1, noHist);
tileset.drawRect(P.goalFlag, 2, 0, 6, 3, 3, true, noHist);
tileset.setPixel(P.goalFlag, 2, 0, 2, noHist);
tileset.setPixel(P.goalFlag, 4, 1, 2, noHist);
tileset.setPixel(P.goalFlag, 6, 2, 2, noHist);
tileset.setTileName(P.brick, '磚牆', noHist);
tileset.setTileName(P.grass, '草地', noHist);
tileset.setTileName(P.player, '主角', noHist);
tileset.setTileName(P.enemy, '敵人', noHist);
tileset.setTileName(P.coin, '金幣', noHist);
tileset.endBatch();
return tileset;
};

/* ============================================================
* Project 專案模型（.kproj）
* 一個專案 = 圖磚集 + 精靈表 + 多張關卡 + 中繼資料。
* ============================================================ */
Editor.createProject = function (projectOpts) {
projectOpts = projectOpts || {};
var project = {
title: projectOpts.title || '未命名專案',
author: projectOpts.author || '',
desc: projectOpts.desc || '',
version: projectOpts.version || 1,
created: projectOpts.created || nowIso(),
modified: projectOpts.modified || nowIso(),
tileset: projectOpts.tileset ||
Editor.createTileSet({ name: (projectOpts.title || '專案') + '圖磚'}),
sprites: null,
levels: [],
activeLevel: 0,
meta: clonePlain(projectOpts.meta || {})
};
project.sprites = projectOpts.sprites ||
Editor.createSpriteSheet(project.tileset, { name: project.title + '精靈'});
if (project.sprites &&!project.sprites.tileset) {
project.sprites.tileset = project.tileset;
}
// palette 別名：專案層級直接存取色盤 RAM。
Object.defineProperty(project, 'palette', {
enumerable: true,
get: function () { return project.tileset.paletteRam();},
set: function (ram) { project.tileset.setPaletteRam(ram);}
});

project.touch = function () { project.modified = nowIso();};
project.addLevel = function (levelOrOpts) {
var level = levelOrOpts && levelOrOpts.serialize
? levelOrOpts
: Editor.createLevel(levelOrOpts || {
name: '關卡 ' + (project.levels.length + 1)
});
project.levels.push(level);
project.touch();
return level;
};
project.removeLevel = function (index) {
if (index < 0 || index >= project.levels.length) return false;
project.levels.splice(index, 1);
if (project.activeLevel >= project.levels.length) {
project.activeLevel = Math.max(0, project.levels.length - 1);
}
project.touch();
return true;
};
project.duplicateLevel = function (index) {
var src = project.levels[index];
if (!src) return null;
var copy = src.clone();
copy.name = src.name + ' 複本';
project.levels.splice(index + 1, 0, copy);
project.touch();
return copy;
};
project.moveLevel = function (from, to) {
if (from < 0 || from >= project.levels.length) return false;
to = clampInt(to, 0, project.levels.length - 1);
var level = project.levels.splice(from, 1)[0];
project.levels.splice(to, 0, level);
project.touch();
return true;
};
project.getLevel = function (index) {
return project.levels[index == null? project.activeLevel: index] || null;
};
project.setActiveLevel = function (index) {
if (index < 0 || index >= project.levels.length) return false;
project.activeLevel = index;
return true;
};
project.renameLevel = function (index, name) {
var level = project.levels[index];
if (!level) return false;
level.name = String(name || level.name);
project.touch();
return true;
};
project.validate = function () {
var warnings = [];
if (!project.levels.length) {
warnings.push({ severity: 'warning', code: 'no-levels',
message: '專案還沒有任何關卡', source: 'project'});
}
project.levels.forEach(function (level) {
level.validate().forEach(function (w) {
warnings.push({
severity: w.severity, code: w.code,
message: '' + w.message,
x: w.x, y: w.y, source: level.name
});
});
});
project.sprites.validate().forEach(function (w) {
warnings.push({
severity: w.severity, code: w.code, message: w.message,
source: 'sprites'
});
});
if (project.tileset.countUsed() === 0) {
warnings.push({ severity: 'info', code: 'empty-tileset',
message: '圖磚集是空的', source: 'tileset'});
}
return warnings;
};
project.stats = function () {
var objects = 0;
var cells = 0;
project.levels.forEach(function (level) {
objects += level.objects.length;
cells += level.w * level.h;
});
return {
title: project.title,
levels: project.levels.length,
totalCells: cells,
totalObjects: objects,
tiles: project.tileset.stats(),
sprites: project.sprites.stats(),
warnings: project.validate().length
};
};
project.serialize = function () {
return JSON.stringify({
magic: 'KC8PROJ1',
format: 'kproj',
version: 1,
title: project.title,
author: project.author,
desc: project.desc,
projectVersion: project.version,
created: project.created,
modified: nowIso(),
activeLevel: project.activeLevel,
meta: project.meta,
tileset: JSON.parse(project.tileset.serialize()),
sprites: JSON.parse(project.sprites.serialize()),
levels: project.levels.map(function (level) {
return JSON.parse(level.serialize());
})
});
};
project.deserialize = function (text) {
var obj = typeof text === 'string'? JSON.parse(text): text;
if (!obj || (obj.magic && obj.magic!== 'KC8PROJ1')) {
throw new Error('不是有效的.kproj 專案檔案');
}
project.title = obj.title || project.title;
project.author = obj.author || '';
project.desc = obj.desc || '';
project.version = obj.projectVersion || obj.version || 1;
project.created = obj.created || project.created;
project.modified = obj.modified || nowIso();
project.meta = clonePlain(obj.meta || {});
if (obj.tileset) {
project.tileset.deserialize(obj.tileset, { noHistory: true});
project.tileset.clearHistory();
}
if (obj.sprites) {
project.sprites.deserialize(obj.sprites, { noHistory: true});
project.sprites.tileset = project.tileset;
project.sprites.clearHistory();
}
project.levels = (obj.levels || []).map(function (levelObj) {
var level = Editor.createLevel();
level.deserialize(levelObj, { noHistory: true});
level.clearHistory();
return level;
});
project.activeLevel = clampInt(obj.activeLevel || 0, 0,
Math.max(0, project.levels.length - 1));
return project;
};
project.clone = function () {
var copy = Editor.createProject({ title: project.title});
copy.deserialize(project.serialize());
return copy;
};
// 組譯資料包：圖磚 + 精靈動畫 + 全部關卡，附索引表。
project.exportAsmBundle = function (bundleOpts) {
bundleOpts = bundleOpts || {};
var lines = [];
lines.push('; ============================================');
lines.push('; KC-8 專案資料包：' + commentSafe(project.title));
if (project.author) lines.push('; 作者：' + commentSafe(project.author));
lines.push('; 匯出時間：' + nowIso());
lines.push('; 圖磚 ' + project.tileset.countUsed() + '/256，關卡 ' +
project.levels.length + ' 張，動畫 ' +
project.sprites.animations.length + ' 組');
lines.push('; ============================================');
lines.push('');
lines.push(project.tileset.toAsm({
label: bundleOpts.tilesetLabel || 'tileset',
onlyUsed:!!bundleOpts.onlyUsedTiles
}));
lines.push(project.sprites.toAsm({
label: bundleOpts.spritesLabel || 'sprites'
}));
var levelLabels = [];
project.levels.forEach(function (level, index) {
var label = 'level_' + (index + 1) + '_' +
sanitizeLabel(level.name, 'level' + (index + 1));
levelLabels.push(label);
lines.push(level.toAsm({ label: label}));
});
lines.push('level_table:');
if (levelLabels.length) {
lines.push('.word ' + levelLabels.map(function (l) {
return l + '_header';
}).join(','));
} else {
lines.push('.word $0000');
}
lines.push('level_count:');
lines.push('.byte ' + project.levels.length);
lines.push('project_title:');
var titleBytes = [];
var title = String(project.title || '');
for (var i = 0; i < title.length && i < 32; i++) {
var code = title.charCodeAt(i);
titleBytes.push(code >= 32 && code < 127? code: 63);
}
titleBytes.push(0);
lines.push('.byte ' + titleBytes.map(hexByte).join(','));
return lines.join('\n') + '\n';
};
// 組裝卡帶：需要組譯器模組（emu.assemble）與主程式原始碼。
// 資料包會自動附加在主程式之後（opts.includeData=false 可關閉）。
project.buildCart = function (asmSource, buildOpts) {
buildOpts = buildOpts || {};
if (typeof emu.assemble!== 'function') {
throw new Error('組譯器模組尚未載入（emu.assemble 不可用），' +
'無法組裝卡帶；可先用 exportAsmBundle() 匯出資料包');
}
if (!asmSource || typeof asmSource!== 'string') {
throw new Error('buildCart 需要主程式組譯原始碼');
}
var source = asmSource;
if (buildOpts.includeData!== false) {
source = asmSource + '\n' + project.exportAsmBundle(buildOpts);
}
var asm = emu.assemble(source, buildOpts.assembleOpts || {});
if (asm && asm.ok === false) {
var messages = (asm.errors || []).map(function (e) {
return typeof e === 'string'? e
: ('第 ' + (e.line || '?') + ' 行：' + (e.message || e));
});
var err = new Error('組譯失敗：' + messages.join('；'));
err.errors = asm.errors || [];
throw err;
}
if (!asm ||!asm.banks) {
throw new Error('組譯器未回傳 ROM bank 資料');
}
// 圖磚集的 pattern / 色盤優先於組譯結果，確保編輯器所見即所得。
if (buildOpts.useEditorPattern!== false) {
asm.pattern = project.tileset.toPatternBytes();
}
var meta = {
title: buildOpts.title || project.title,
author: buildOpts.author || project.author || 'WhiskyBoss',
desc: buildOpts.desc || project.desc || '',
version: buildOpts.version || project.version || 1,
palette: project.tileset.paletteRam()
};
if (typeof emu.cartFromAssembly === 'function') {
return emu.cartFromAssembly(asm, meta);
}
return {
title: meta.title, author: meta.author, desc: meta.desc,
version: meta.version, entry: asm.entry, nmi: asm.nmi || 0,
irq: asm.irq || 0, banks: asm.banks,
pattern: asm.pattern || null, palette: meta.palette
};
};
// 直接產出.kcart 文字（buildCart + packCart）。
project.buildCartText = function (asmSource, buildOpts) {
var cart = project.buildCart(asmSource, buildOpts);
if (typeof emu.packCart!== 'function') {
throw new Error('emu.packCart 不可用，無法封裝卡帶');
}
return emu.packCart(cart);
};

if (Array.isArray(projectOpts.levels)) {
projectOpts.levels.forEach(function (level) { project.addLevel(level);});
}
return project;
};
Editor.deserializeProject = function (text) {
var project = Editor.createProject();
project.deserialize(text);
return project;
};

// 示範專案：預置圖磚 + 一張可玩的平台關卡 + 走路動畫。
Editor.createDemoProject = function () {
var project = Editor.createProject({
title: 'KC-8 示範專案',
author: 'WhiskyBoss',
desc: '圖磚、動畫與關卡編輯器示範'
});
Editor.paintPresetTiles(project.tileset);
project.tileset.clearHistory();
var P = Editor.PRESET_TILES;
project.sprites.addAnimation('主角走路', [
{ tile: P.player, attr: 0, duration: 10},
{ tile: P.player + 1, attr: 0, duration: 10}
], { loop: true}, { noHistory: true});
project.sprites.addAnimation('敵人巡邏', [
{ tile: P.enemy, attr: 1, duration: 14},
{ tile: P.enemy + 1, attr: 1, duration: 14}
], { loop: true, pingPong: true}, { noHistory: true});
project.sprites.addAnimation('金幣閃爍', [
{ tile: P.coin, attr: 2, duration: 8},
{ tile: P.coin, attr: 2 | 0x40, duration: 8}
], { loop: true}, { noHistory: true});
project.sprites.clearHistory();
var level = project.addLevel({ name: '第一關', w: 32, h: 30});
// 地面與平台
level.rectFill(0, 26, 31, 29, { tile: P.grass, palette: 3, solid: true},
{ noHistory: true});
level.rectFill(0, 27, 31, 29, { tile: P.dirt, palette: 2, solid: true},
{ noHistory: true});
level.rectFill(4, 21, 9, 21, { tile: P.wood, palette: 2, solid: true},
{ noHistory: true});
level.rectFill(13, 17, 18, 17, { tile: P.brick, palette: 2, solid: true},
{ noHistory: true});
level.rectFill(22, 13, 27, 13, { tile: P.stone, palette: 0, solid: true},
{ noHistory: true});
level.rectFill(28, 22, 31, 25, { tile: P.brick, palette: 2, solid: true},
{ noHistory: true});
// 裝飾
level.setCell(2, 3, { tile: P.cloud, palette: 0}, { noHistory: true});
level.setCell(3, 3, { tile: P.cloud, palette: 0}, { noHistory: true});
level.setCell(24, 4, { tile: P.cloud, palette: 0}, { noHistory: true});
level.setCell(11, 24, { tile: P.leaves, palette: 3}, { noHistory: true});
level.setCell(11, 25, { tile: P.trunk, palette: 2}, { noHistory: true});
level.addObject('player', 1, 25, {}, { noHistory: true});
level.addObject('enemy', 15, 25, {}, { noHistory: true});
level.addObject('coin', 6, 20, {}, { noHistory: true});
level.addObject('coin', 15, 16, {}, { noHistory: true});
level.addObject('coin', 24, 12, {}, { noHistory: true});
level.addObject('goal', 30, 21, {}, { noHistory: true});
level.clearHistory();
var maze = project.addLevel({ name: '迷宮', w: 31, h: 29});
maze.generateMaze({ seed: 1234, wallTile: P.brick},
{ noHistory: true});
maze.clearHistory();
project.activeLevel = 0;
return project;
};

  /* ============================================================
   * UI 層（瀏覽器限定）
   * mountEditor(container, opts) 建立分頁式編輯器：
   * 圖磚像素編輯 / 關卡地圖編輯 / 動畫預覽 / 專案匯入匯出。
   * 樣式全部 inline（class 前綴 emu-ed-），不依賴外部 CSS。
   * opts: {project, onExport(text, filename), onImportRequest(),
   *        onChange(project)}
   * 回傳 {destroy, getProject, setProject, refresh, getState}
   * ============================================================ */
  var UI_COLORS = {
    bg: '#1b1e2a', panel: '#232736', panelAlt: '#2a2f45',
    border: '#3a4060', text: '#e8eaf2', muted: '#9aa1b8',
    accent: '#f3bf3f', accentText: '#1b1e2a', danger: '#ff7763',
    ok: '#4fdf4b'
  };
  function uiEl(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }
  function styleNode(node, css) {
    node.style.cssText = css;
    return node;
  }
  function uiButton(label, title, onClick) {
    var btn = uiEl('button', 'emu-ed-btn', label);
    if (title) btn.title = title;
    styleNode(btn,
      'background:' + UI_COLORS.panelAlt + ';color:' + UI_COLORS.text +
      ';border:1px solid ' + UI_COLORS.border + ';border-radius:4px;' +
      'padding:4px 9px;margin:2px;cursor:pointer;font-size:12px;' +
      'font-family:inherit;line-height:1.4');
    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      onClick(ev);
    });
    return btn;
  }
  function uiLabel(text) {
    var node = uiEl('span', 'emu-ed-label', text);
    styleNode(node, 'color:' + UI_COLORS.muted + ';font-size:12px;margin:0 4px');
    return node;
  }
  function uiSelect(options, value, onChange) {
    var select = uiEl('select', 'emu-ed-select');
    styleNode(select,
      'background:' + UI_COLORS.panelAlt + ';color:' + UI_COLORS.text +
      ';border:1px solid ' + UI_COLORS.border + ';border-radius:4px;' +
      'padding:3px 6px;margin:2px;font-size:12px;font-family:inherit');
    options.forEach(function (opt) {
      var option = uiEl('option', null, opt.label);
      option.value = opt.value;
      select.appendChild(option);
    });
    if (value != null) select.value = String(value);
    select.addEventListener('change', function () { onChange(select.value); });
    return select;
  }
  function uiNumberInput(value, min, max, onChange) {
    var input = uiEl('input', 'emu-ed-number');
    input.type = 'number';
    input.value = value;
    input.min = min;
    input.max = max;
    styleNode(input,
      'width:56px;background:' + UI_COLORS.bg + ';color:' + UI_COLORS.text +
      ';border:1px solid ' + UI_COLORS.border + ';border-radius:4px;' +
      'padding:3px 5px;margin:2px;font-size:12px;font-family:inherit');
    input.addEventListener('change', function () {
      onChange(clampInt(parseInt(input.value, 10) || min, min, max));
    });
    return input;
  }
  function uiTextInput(value, placeholder, onChange) {
    var input = uiEl('input', 'emu-ed-text');
    input.type = 'text';
    input.value = value || '';
    input.placeholder = placeholder || '';
    styleNode(input,
      'background:' + UI_COLORS.bg + ';color:' + UI_COLORS.text +
      ';border:1px solid ' + UI_COLORS.border + ';border-radius:4px;' +
      'padding:4px 7px;margin:2px;font-size:12px;font-family:inherit');
    input.addEventListener('change', function () { onChange(input.value); });
    return input;
  }
  function uiCheckbox(label, checked, onChange) {
    var wrap = uiEl('label', 'emu-ed-check');
    styleNode(wrap,
      'color:' + UI_COLORS.text + ';font-size:12px;margin:2px 6px 2px 2px;' +
      'cursor:pointer;display:inline-flex;align-items:center;gap:3px');
    var box = uiEl('input');
    box.type = 'checkbox';
    box.checked = !!checked;
    box.addEventListener('change', function () { onChange(box.checked); });
    wrap.appendChild(box);
    wrap.appendChild(document.createTextNode(label));
    wrap._box = box;
    return wrap;
  }
  function uiSection(title) {
    var section = uiEl('div', 'emu-ed-section');
    styleNode(section,
      'background:' + UI_COLORS.panel + ';border:1px solid ' +
      UI_COLORS.border + ';border-radius:6px;padding:8px;margin:6px 0');
    var head = uiEl('div', 'emu-ed-section-title', title);
    styleNode(head,
      'color:' + UI_COLORS.accent + ';font-size:13px;font-weight:bold;' +
      'margin-bottom:6px');
    section.appendChild(head);
    return section;
  }
  function canvasPos(canvas, ev) {
    var rect = canvas.getBoundingClientRect();
    var scaleX = canvas.width / Math.max(1, rect.width);
    var scaleY = canvas.height / Math.max(1, rect.height);
    return {
      x: (ev.clientX - rect.left) * scaleX,
      y: (ev.clientY - rect.top) * scaleY
    };
  }
  // 把一張圖磚畫到 canvas（scale 為每像素大小）。
  function drawTileTo(ctx, tileset, tile, dx, dy, scale, palette, flipX, flipY) {
    var pixels = tileset.getTileRef(tile & 0xFF);
    var colors = tileset.palettes[clampInt(palette || 0, 0, 7)];
    for (var y = 0; y < 8; y++) {
      for (var x = 0; x < 8; x++) {
        var sx = flipX ? 7 - x : x;
        var sy = flipY ? 7 - y : y;
        var value = pixels[sy * 8 + sx] & 3;
        ctx.fillStyle = Editor.masterColorCss(colors[value]);
        ctx.fillRect(dx + x * scale, dy + y * scale, scale, scale);
      }
    }
  }
  Editor._drawTileTo = drawTileTo;

  Editor.mountEditor = function (container, opts) {
    if (typeof document === 'undefined' || !container) {
      throw new Error('mountEditor 需要瀏覽器 DOM 環境');
    }
    opts = opts || {};
    var project = opts.project || Editor.createDemoProject();
    var state = {
      tab: 'tile',
      tile: 1,
      color: 3,
      palette: 0,
      paletteSlot: 3,
      tool: 'pencil',
      brushSize: 1,
      symmetry: 'none',
      levelTool: 'paint',
      objectType: 'coin',
      stampPalette: 0,
      stampSolid: false,
      zoom: 24,
      scrollX: 0,
      scrollY: 0,
      showGrid: true,
      showSolid: true,
      showObjects: true,
      showPaletteTint: false,
      animIndex: 0,
      frameIndex: 0,
      animPlaying: false,
      animTicks: 0,
      destroyed: false
    };
    var timers = [];
    var cleanups = [];
    function on(target, event, handler) {
      target.addEventListener(event, handler);
      cleanups.push(function () {
        target.removeEventListener(event, handler);
      });
    }
    function notifyChange() {
      project.touch();
      if (typeof opts.onChange === 'function') {
        try { opts.onChange(project); } catch (e) { /* 忽略回呼錯誤 */ }
      }
    }
    function currentLevel() {
      if (!project.levels.length) project.addLevel();
      return project.getLevel();
    }
    function exportText(text, filename) {
      if (typeof opts.onExport === 'function') {
        opts.onExport(text, filename);
        setStatus('已匯出 ' + filename);
        return;
      }
      // 無回呼時走瀏覽器下載。
      try {
        var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var link = uiEl('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        setStatus('已下載 ' + filename);
      } catch (e) {
        setStatus('匯出失敗：' + e.message, true);
      }
    }

    /* ---- 外框 ---- */
    container.innerHTML = '';
    var root = uiEl('div', 'emu-ed-root');
    root.tabIndex = 0;
    styleNode(root,
      'background:' + UI_COLORS.bg + ';color:' + UI_COLORS.text +
      ';font-family:"Noto Sans TC",system-ui,sans-serif;padding:10px;' +
      'border-radius:8px;outline:none;box-sizing:border-box;' +
      'width:100%;height:100%;overflow:auto');
    container.appendChild(root);
    var header = uiEl('div', 'emu-ed-header');
    styleNode(header,
      'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' +
      'margin-bottom:8px');
    var titleNode = uiEl('div', 'emu-ed-title', 'KC-8 圖磚／關卡編輯器');
    styleNode(titleNode, 'font-size:17px;font-weight:bold');
    header.appendChild(titleNode);
    var projectTitle = uiEl('span', 'emu-ed-project-title');
    styleNode(projectTitle, 'color:' + UI_COLORS.muted + ';font-size:13px');
    header.appendChild(projectTitle);
    var statusNode = uiEl('span', 'emu-ed-status');
    styleNode(statusNode,
      'margin-left:auto;font-size:12px;color:' + UI_COLORS.muted);
    header.appendChild(statusNode);
    root.appendChild(header);
    function setStatus(text, isError) {
      statusNode.textContent = text;
      statusNode.style.color = isError ? UI_COLORS.danger : UI_COLORS.muted;
    }

    var tabBar = uiEl('div', 'emu-ed-tabs');
    styleNode(tabBar, 'display:flex;gap:4px;margin-bottom:6px;flex-wrap:wrap');
    root.appendChild(tabBar);
    var panels = {};
    var tabButtons = {};
    [
      { id: 'tile', label: '圖磚編輯' },
      { id: 'level', label: '關卡編輯' },
      { id: 'anim', label: '精靈動畫' },
      { id: 'project', label: '專案／預覽' }
    ].forEach(function (tab) {
      var btn = uiButton(tab.label, '', function () { showTab(tab.id); });
      tabButtons[tab.id] = btn;
      tabBar.appendChild(btn);
      var panel = uiEl('div', 'emu-ed-panel emu-ed-panel-' + tab.id);
      panels[tab.id] = panel;
      root.appendChild(panel);
    });
    function showTab(id) {
      state.tab = id;
      for (var key in panels) {
        panels[key].style.display = key === id ? 'block' : 'none';
        tabButtons[key].style.background = key === id
          ? UI_COLORS.accent : UI_COLORS.panelAlt;
        tabButtons[key].style.color = key === id
          ? UI_COLORS.accentText : UI_COLORS.text;
      }
      refreshAll();
    }

    /* ========================================================
     * 圖磚分頁
     * ======================================================== */
    var tilePanel = panels.tile;
    var tileLayout = uiEl('div');
    styleNode(tileLayout, 'display:flex;gap:12px;flex-wrap:wrap');
    tilePanel.appendChild(tileLayout);
    var tileLeft = uiEl('div');
    var tileRight = uiEl('div');
    styleNode(tileRight, 'flex:1;min-width:280px');
    tileLayout.appendChild(tileLeft);
    tileLayout.appendChild(tileRight);

    var pixelCanvas = uiEl('canvas', 'emu-ed-pixel-canvas');
    pixelCanvas.width = 256;
    pixelCanvas.height = 256;
    styleNode(pixelCanvas,
      'border:1px solid ' + UI_COLORS.border + ';border-radius:4px;' +
      'cursor:crosshair;image-rendering:pixelated;background:#000;' +
      'touch-action:none');
    tileLeft.appendChild(pixelCanvas);
    var tileInfo = uiEl('div', 'emu-ed-tile-info');
    styleNode(tileInfo,
      'font-size:12px;color:' + UI_COLORS.muted + ';margin:4px 0');
    tileLeft.appendChild(tileInfo);

    var toolSection = uiSection('工具（B 鉛筆 / G 填色 / L 直線 / R 矩形 / I 吸色 / E 橡皮擦）');
    tileRight.appendChild(toolSection);
    var toolButtons = {};
    [
      { id: 'pencil', label: '鉛筆' },
      { id: 'fill', label: '填色' },
      { id: 'line', label: '直線' },
      { id: 'rect', label: '矩形' },
      { id: 'rectFill', label: '實心矩形' },
      { id: 'ellipse', label: '橢圓' },
      { id: 'picker', label: '吸色' },
      { id: 'eraser', label: '橡皮擦' }
    ].forEach(function (tool) {
      var btn = uiButton(tool.label, '', function () {
        state.tool = tool.id;
        refreshToolButtons();
      });
      toolButtons[tool.id] = btn;
      toolSection.appendChild(btn);
    });
    toolSection.appendChild(uiLabel('筆刷'));
    toolSection.appendChild(uiSelect([
      { value: 1, label: '1x1' }, { value: 2, label: '2x2' },
      { value: 3, label: '3x3' }
    ], 1, function (v) { state.brushSize = parseInt(v, 10); }));
    toolSection.appendChild(uiLabel('對稱'));
    toolSection.appendChild(uiSelect([
      { value: 'none', label: '無' }, { value: 'h', label: '左右' },
      { value: 'v', label: '上下' }, { value: 'both', label: '四象限' }
    ], 'none', function (v) { state.symmetry = v; }));
    function refreshToolButtons() {
      for (var key in toolButtons) {
        var active = key === state.tool;
        toolButtons[key].style.background = active
          ? UI_COLORS.accent : UI_COLORS.panelAlt;
        toolButtons[key].style.color = active
          ? UI_COLORS.accentText : UI_COLORS.text;
      }
    }

    var paletteSection = uiSection('色盤（點色格選繪圖色，點主色盤改色）');
    tileRight.appendChild(paletteSection);
    paletteSection.appendChild(uiLabel('色盤組'));
    var paletteSelect = uiSelect(
      [0, 1, 2, 3, 4, 5, 6, 7].map(function (i) {
        return { value: i, label: (i < 4 ? '背景 ' : '精靈 ') + i };
      }), 0, function (v) {
        state.palette = parseInt(v, 10);
        refreshTilePanel();
      });
    paletteSection.appendChild(paletteSelect);
    var slotRow = uiEl('div', 'emu-ed-slots');
    styleNode(slotRow, 'display:flex;gap:6px;margin:6px 0');
    paletteSection.appendChild(slotRow);
    var slotButtons = [];
    for (var slotIndex = 0; slotIndex < 4; slotIndex++) {
      (function (slot) {
        var btn = uiEl('button', 'emu-ed-slot');
        styleNode(btn,
          'width:52px;height:40px;border:2px solid ' + UI_COLORS.border +
          ';border-radius:4px;cursor:pointer;color:#fff;' +
          'text-shadow:0 1px 2px #000;font-size:12px');
        btn.addEventListener('click', function () {
          state.color = slot;
          state.paletteSlot = slot;
          refreshTilePanel();
        });
        slotButtons.push(btn);
        slotRow.appendChild(btn);
      })(slotIndex);
    }
    var masterGrid = uiEl('div', 'emu-ed-master-palette');
    styleNode(masterGrid,
      'display:grid;grid-template-columns:repeat(16,1fr);gap:2px;' +
      'max-width:480px');
    paletteSection.appendChild(masterGrid);
    var masterButtons = [];
    for (var masterIndex = 0; masterIndex < 64; masterIndex++) {
      (function (index) {
        var btn = uiEl('button', 'emu-ed-master-color');
        btn.title = '主色盤 $' + pad2(index);
        styleNode(btn,
          'height:20px;border:1px solid rgba(255,255,255,0.15);' +
          'border-radius:2px;cursor:pointer;padding:0;background:' +
          Editor.masterColorCss(index));
        btn.addEventListener('click', function () {
          project.tileset.setPaletteColor(state.palette,
            state.paletteSlot, index);
          notifyChange();
          refreshAll();
          setStatus('色盤 ' + state.palette + ' 第 ' + state.paletteSlot +
            ' 色 → $' + pad2(index));
        });
        masterButtons.push(btn);
        masterGrid.appendChild(btn);
      })(masterIndex);
    }
    paletteSection.appendChild(uiButton('重設色盤', '', function () {
      project.tileset.resetPalettes();
      notifyChange();
      refreshAll();
    }));

    var transformSection = uiSection('圖磚操作');
    tileRight.appendChild(transformSection);
    [
      { label: '水平翻轉', fn: function () { project.tileset.flipTileH(state.tile); } },
      { label: '垂直翻轉', fn: function () { project.tileset.flipTileV(state.tile); } },
      { label: '順時針旋轉', fn: function () { project.tileset.rotateTile(state.tile, 1); } },
      { label: '逆時針旋轉', fn: function () { project.tileset.rotateTile(state.tile, -1); } },
      { label: '反轉顏色', fn: function () { project.tileset.invertTile(state.tile); } },
      { label: '描邊', fn: function () { project.tileset.outlineTile(state.tile, state.color); } },
      { label: '清空', fn: function () { project.tileset.clearTile(state.tile); } },
      { label: '填滿目前色', fn: function () { project.tileset.fillTile(state.tile, state.color); } }
    ].forEach(function (action) {
      transformSection.appendChild(uiButton(action.label, '', function () {
        action.fn();
        notifyChange();
        refreshAll();
      }));
    });
    var shiftRow = uiEl('div');
    shiftRow.appendChild(uiLabel('位移（環繞）'));
    [
      { label: '←', dx: -1, dy: 0 }, { label: '→', dx: 1, dy: 0 },
      { label: '↑', dx: 0, dy: -1 }, { label: '↓', dx: 0, dy: 1 }
    ].forEach(function (dir) {
      shiftRow.appendChild(uiButton(dir.label, '', function () {
        project.tileset.shiftTile(state.tile, dir.dx, dir.dy, true);
        notifyChange();
        refreshAll();
      }));
    });
    transformSection.appendChild(shiftRow);
    var tileClipboard = null;
    var copyRow = uiEl('div');
    copyRow.appendChild(uiButton('複製圖磚', 'Ctrl+C', function () {
      tileClipboard = project.tileset.getTile(state.tile);
      setStatus('已複製圖磚 ' + state.tile);
    }));
    copyRow.appendChild(uiButton('貼上圖磚', 'Ctrl+V', function () {
      if (!tileClipboard) { setStatus('剪貼簿是空的', true); return; }
      project.tileset.setTile(state.tile, tileClipboard);
      notifyChange();
      refreshAll();
    }));
    copyRow.appendChild(uiButton('復原', 'Ctrl+Z', function () {
      if (project.tileset.undo()) { notifyChange(); refreshAll(); }
    }));
    copyRow.appendChild(uiButton('重做', 'Ctrl+Y', function () {
      if (project.tileset.redo()) { notifyChange(); refreshAll(); }
    }));
    copyRow.appendChild(uiButton('載入範例圖磚', '', function () {
      Editor.paintPresetTiles(project.tileset);
      notifyChange();
      refreshAll();
      setStatus('已載入範例圖磚');
    }));
    transformSection.appendChild(copyRow);
    var tileNameInput = uiTextInput('', '圖磚名稱', function (value) {
      project.tileset.setTileName(state.tile, value);
      notifyChange();
      refreshTilePanel();
    });
    transformSection.appendChild(uiLabel('名稱'));
    transformSection.appendChild(tileNameInput);

    var gridSection = uiSection('圖磚表（16x16，點選編輯）');
    tilePanel.appendChild(gridSection);
    var gridCanvas = uiEl('canvas', 'emu-ed-tile-grid');
    gridCanvas.width = 512;
    gridCanvas.height = 512;
    styleNode(gridCanvas,
      'border:1px solid ' + UI_COLORS.border + ';border-radius:4px;' +
      'cursor:pointer;image-rendering:pixelated;max-width:100%;' +
      'background:#000');
    gridSection.appendChild(gridCanvas);
    on(gridCanvas, 'click', function (ev) {
      var pos = canvasPos(gridCanvas, ev);
      var tx = clampInt(Math.floor(pos.x / 32), 0, 15);
      var ty = clampInt(Math.floor(pos.y / 32), 0, 15);
      state.tile = ty * 16 + tx;
      refreshTilePanel();
    });

    // 像素畫布繪製互動：鉛筆/橡皮擦連續描繪，直線/矩形/橢圓拖曳預覽。
    var dragStart = null;
    var dragCurrent = null;
    var drawing = false;
    function pixelAt(ev) {
      var pos = canvasPos(pixelCanvas, ev);
      return {
        x: clampInt(Math.floor(pos.x / 32), 0, 7),
        y: clampInt(Math.floor(pos.y / 32), 0, 7)
      };
    }
    function paintPixel(x, y, value) {
      if (state.symmetry !== 'none' && state.brushSize === 1) {
        project.tileset.symmetryPixel(state.tile, x, y, value,
          state.symmetry);
      } else {
        project.tileset.brush(state.tile, x, y, value, state.brushSize);
      }
    }
    on(pixelCanvas, 'mousedown', function (ev) {
      ev.preventDefault();
      root.focus();
      var p = pixelAt(ev);
      var value = ev.button === 2 || state.tool === 'eraser' ? 0 : state.color;
      if (state.tool === 'picker') {
        state.color = project.tileset.getPixel(state.tile, p.x, p.y);
        state.paletteSlot = state.color;
        refreshTilePanel();
        return;
      }
      if (state.tool === 'fill') {
        project.tileset.floodFill(state.tile, p.x, p.y, value);
        notifyChange();
        refreshAll();
        return;
      }
      drawing = true;
      dragStart = p;
      dragCurrent = p;
      project.tileset.beginBatch();
      if (state.tool === 'pencil' || state.tool === 'eraser') {
        paintPixel(p.x, p.y, value);
        refreshTilePanel();
      }
    });
    on(pixelCanvas, 'mousemove', function (ev) {
      if (!drawing) return;
      var p = pixelAt(ev);
      dragCurrent = p;
      if (state.tool === 'pencil' || state.tool === 'eraser') {
        var value = state.tool === 'eraser' ? 0 : state.color;
        // 補上兩點之間的線，避免快速移動斷線。
        var points = linePoints(dragStart.x, dragStart.y, p.x, p.y);
        points.forEach(function (pt) { paintPixel(pt.x, pt.y, value); });
        dragStart = p;
      }
      refreshTilePanel();
    });
    function finishPixelDrag() {
      if (!drawing) return;
      drawing = false;
      if (dragStart && dragCurrent &&
          (state.tool === 'line' || state.tool === 'rect' ||
           state.tool === 'rectFill' || state.tool === 'ellipse')) {
        var value = state.color;
        if (state.tool === 'line') {
          project.tileset.drawLine(state.tile, dragStart.x, dragStart.y,
            dragCurrent.x, dragCurrent.y, value);
        } else if (state.tool === 'ellipse') {
          var cx = Math.round((dragStart.x + dragCurrent.x) / 2);
          var cy = Math.round((dragStart.y + dragCurrent.y) / 2);
          var rx = Math.abs(dragCurrent.x - dragStart.x) / 2;
          var ry = Math.abs(dragCurrent.y - dragStart.y) / 2;
          project.tileset.drawEllipse(state.tile, cx, cy,
            Math.round(rx), Math.round(ry), value, false);
        } else {
          project.tileset.drawRect(state.tile, dragStart.x, dragStart.y,
            dragCurrent.x, dragCurrent.y, value, state.tool === 'rectFill');
        }
      }
      project.tileset.endBatch();
      dragStart = null;
      dragCurrent = null;
      notifyChange();
      refreshAll();
    }
    on(pixelCanvas, 'mouseup', finishPixelDrag);
    on(pixelCanvas, 'mouseleave', finishPixelDrag);
    on(pixelCanvas, 'contextmenu', function (ev) { ev.preventDefault(); });

    function refreshTilePanel() {
      var ctx = pixelCanvas.getContext('2d');
      if (!ctx) return;
      ctx.imageSmoothingEnabled = false;
      drawTileTo(ctx, project.tileset, state.tile, 0, 0, 32, state.palette);
      // 棋盤提示透明色（slot 0）位置
      var pixels = project.tileset.getTileRef(state.tile);
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      for (var y = 0; y < 8; y++) {
        for (var x = 0; x < 8; x++) {
          if (pixels[y * 8 + x] === 0 && (x + y) % 2 === 0) {
            ctx.fillRect(x * 32, y * 32, 32, 32);
          }
        }
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.25)';
      ctx.lineWidth = 1;
      for (var g = 0; g <= 8; g++) {
        ctx.beginPath();
        ctx.moveTo(g * 32 + 0.5, 0);
        ctx.lineTo(g * 32 + 0.5, 256);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, g * 32 + 0.5);
        ctx.lineTo(256, g * 32 + 0.5);
        ctx.stroke();
      }
      if (drawing && dragStart && dragCurrent &&
          (state.tool === 'line' || state.tool === 'rect' ||
           state.tool === 'rectFill' || state.tool === 'ellipse')) {
        ctx.strokeStyle = UI_COLORS.accent;
        ctx.lineWidth = 2;
        var x0 = Math.min(dragStart.x, dragCurrent.x) * 32;
        var y0 = Math.min(dragStart.y, dragCurrent.y) * 32;
        var wpx = (Math.abs(dragCurrent.x - dragStart.x) + 1) * 32;
        var hpx = (Math.abs(dragCurrent.y - dragStart.y) + 1) * 32;
        if (state.tool === 'line') {
          ctx.beginPath();
          ctx.moveTo(dragStart.x * 32 + 16, dragStart.y * 32 + 16);
          ctx.lineTo(dragCurrent.x * 32 + 16, dragCurrent.y * 32 + 16);
          ctx.stroke();
        } else if (state.tool === 'ellipse') {
          ctx.beginPath();
          ctx.ellipse(x0 + wpx / 2, y0 + hpx / 2, wpx / 2, hpx / 2,
            0, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          ctx.strokeRect(x0, y0, wpx, hpx);
        }
      }
      var name = project.tileset.getTileName(state.tile);
      tileInfo.textContent = '圖磚 #' + state.tile + '（$' + pad2(state.tile) +
        '）' + (name ? '「' + name + '」' : '') + '，使用中 ' +
        project.tileset.countUsed() + '/256';
      if (document.activeElement !== tileNameInput) {
        tileNameInput.value = name;
      }
      for (var s = 0; s < 4; s++) {
        var master = project.tileset.getPaletteColor(state.palette, s);
        slotButtons[s].style.background = Editor.masterColorCss(master);
        slotButtons[s].style.borderColor = s === state.color
          ? UI_COLORS.accent : UI_COLORS.border;
        slotButtons[s].textContent = s + ' · $' + pad2(master);
      }
      var currentMaster = project.tileset.getPaletteColor(
        state.palette, state.paletteSlot);
      masterButtons.forEach(function (btn, index) {
        btn.style.outline = index === currentMaster
          ? '2px solid ' + UI_COLORS.accent : 'none';
      });
      refreshToolButtons();
      // 圖磚表
      var gctx = gridCanvas.getContext('2d');
      if (gctx) {
        gctx.imageSmoothingEnabled = false;
        gctx.fillStyle = '#000';
        gctx.fillRect(0, 0, 512, 512);
        for (var ty = 0; ty < 16; ty++) {
          for (var tx = 0; tx < 16; tx++) {
            drawTileTo(gctx, project.tileset, ty * 16 + tx,
              tx * 32, ty * 32, 4, state.palette);
          }
        }
        gctx.strokeStyle = 'rgba(255,255,255,0.12)';
        for (var line = 0; line <= 16; line++) {
          gctx.beginPath();
          gctx.moveTo(line * 32 + 0.5, 0);
          gctx.lineTo(line * 32 + 0.5, 512);
          gctx.stroke();
          gctx.beginPath();
          gctx.moveTo(0, line * 32 + 0.5);
          gctx.lineTo(512, line * 32 + 0.5);
          gctx.stroke();
        }
        var selX = (state.tile % 16) * 32;
        var selY = Math.floor(state.tile / 16) * 32;
        gctx.strokeStyle = UI_COLORS.accent;
        gctx.lineWidth = 3;
        gctx.strokeRect(selX + 1, selY + 1, 30, 30);
      }
    }

    /* ========================================================
     * 關卡分頁
     * ======================================================== */
    var levelPanel = panels.level;
    var levelToolbar = uiSection('關卡工具');
    levelPanel.appendChild(levelToolbar);
    var levelSelect = uiSelect([], 0, function (v) {
      project.setActiveLevel(parseInt(v, 10));
      state.scrollX = 0;
      state.scrollY = 0;
      refreshAll();
    });
    levelToolbar.appendChild(uiLabel('關卡'));
    levelToolbar.appendChild(levelSelect);
    levelToolbar.appendChild(uiButton('新增關卡', '', function () {
      var level = project.addLevel();
      project.setActiveLevel(project.levels.length - 1);
      setStatus('已新增「' + level.name + '」');
      notifyChange();
      refreshAll();
    }));
    levelToolbar.appendChild(uiButton('複製關卡', '', function () {
      project.duplicateLevel(project.activeLevel);
      notifyChange();
      refreshAll();
    }));
    levelToolbar.appendChild(uiButton('刪除關卡', '', function () {
      if (project.levels.length <= 1) {
        setStatus('至少保留一張關卡', true);
        return;
      }
      project.removeLevel(project.activeLevel);
      notifyChange();
      refreshAll();
    }));
    var levelToolButtons = {};
    var levelToolRow = uiEl('div');
    [
      { id: 'paint', label: '蓋圖磚' },
      { id: 'erase', label: '橡皮擦' },
      { id: 'fill', label: '泛洪' },
      { id: 'rect', label: '矩形' },
      { id: 'line', label: '直線' },
      { id: 'picker', label: '吸圖磚' },
      { id: 'object', label: '放物件' },
      { id: 'solid', label: '切換實心' },
      { id: 'pan', label: '平移視圖' }
    ].forEach(function (tool) {
      var btn = uiButton(tool.label, '', function () {
        state.levelTool = tool.id;
        refreshLevelToolbar();
      });
      levelToolButtons[tool.id] = btn;
      levelToolRow.appendChild(btn);
    });
    levelToolbar.appendChild(levelToolRow);
    var stampRow = uiEl('div');
    stampRow.appendChild(uiLabel('目前圖磚'));
    var stampPreview = uiEl('canvas');
    stampPreview.width = 32;
    stampPreview.height = 32;
    styleNode(stampPreview,
      'border:1px solid ' + UI_COLORS.border + ';vertical-align:middle;' +
      'image-rendering:pixelated;background:#000');
    stampRow.appendChild(stampPreview);
    var stampInfo = uiEl('span');
    styleNode(stampInfo, 'font-size:12px;margin:0 6px');
    stampRow.appendChild(stampInfo);
    stampRow.appendChild(uiLabel('色盤'));
    stampRow.appendChild(uiSelect([0, 1, 2, 3].map(function (i) {
      return { value: i, label: '背景 ' + i };
    }), 0, function (v) { state.stampPalette = parseInt(v, 10); }));
    var solidCheck = uiCheckbox('蓋章同時標實心', false, function (checked) {
      state.stampSolid = checked;
    });
    stampRow.appendChild(solidCheck);
    stampRow.appendChild(uiLabel('物件'));
    stampRow.appendChild(uiSelect(
      Object.keys(Editor.OBJECT_TYPES).map(function (key) {
        return { value: key, label: Editor.OBJECT_TYPES[key].label };
      }), state.objectType, function (v) { state.objectType = v; }));
    stampRow.appendChild(uiLabel('縮放'));
    stampRow.appendChild(uiSelect([
      { value: 12, label: '12px' }, { value: 16, label: '16px' },
      { value: 24, label: '24px' }, { value: 32, label: '32px' },
      { value: 48, label: '48px' }
    ], state.zoom, function (v) {
      state.zoom = parseInt(v, 10);
      refreshLevelPanel();
    }));
    levelToolbar.appendChild(stampRow);
    var layerRow = uiEl('div');
    layerRow.appendChild(uiLabel('圖層'));
    layerRow.appendChild(uiCheckbox('格線', state.showGrid, function (c) {
      state.showGrid = c; refreshLevelPanel();
    }));
    layerRow.appendChild(uiCheckbox('實心覆蓋', state.showSolid, function (c) {
      state.showSolid = c; refreshLevelPanel();
    }));
    layerRow.appendChild(uiCheckbox('物件', state.showObjects, function (c) {
      state.showObjects = c; refreshLevelPanel();
    }));
    layerRow.appendChild(uiCheckbox('色盤染色', state.showPaletteTint,
      function (c) { state.showPaletteTint = c; refreshLevelPanel(); }));
    layerRow.appendChild(uiButton('復原', 'Ctrl+Z', function () {
      if (currentLevel().undo()) { notifyChange(); refreshAll(); }
    }));
    layerRow.appendChild(uiButton('重做', 'Ctrl+Y', function () {
      if (currentLevel().redo()) { notifyChange(); refreshAll(); }
    }));
    levelToolbar.appendChild(layerRow);
    var sizeRow = uiEl('div');
    sizeRow.appendChild(uiLabel('尺寸（圖磚）'));
    var levelWInput = uiNumberInput(32, 1, Editor.MAX_LEVEL_W, function () {});
    var levelHInput = uiNumberInput(30, 1, Editor.MAX_LEVEL_H, function () {});
    sizeRow.appendChild(levelWInput);
    sizeRow.appendChild(uiLabel('x'));
    sizeRow.appendChild(levelHInput);
    var anchorSelect = uiSelect([
      { value: 'nw', label: '左上對齊' }, { value: 'center', label: '置中' },
      { value: 'se', label: '右下對齊' }
    ], 'nw', function () {});
    sizeRow.appendChild(anchorSelect);
    sizeRow.appendChild(uiButton('調整尺寸', '', function () {
      currentLevel().resize(
        clampInt(parseInt(levelWInput.value, 10) || 32, 1, Editor.MAX_LEVEL_W),
        clampInt(parseInt(levelHInput.value, 10) || 30, 1, Editor.MAX_LEVEL_H),
        anchorSelect.value);
      notifyChange();
      refreshAll();
    }));
    sizeRow.appendChild(uiButton('清除關卡', '', function () {
      currentLevel().clear();
      notifyChange();
      refreshAll();
    }));
    sizeRow.appendChild(uiButton('生成迷宮', '', function () {
      currentLevel().generateMaze({
        seed: Math.floor(Math.random() * 100000),
        wallTile: state.tile || 1
      });
      notifyChange();
      refreshAll();
    }));
    sizeRow.appendChild(uiButton('生成房間', '', function () {
      currentLevel().generateRooms({
        seed: Math.floor(Math.random() * 100000),
        wallTile: state.tile || 1, rooms: 8
      });
      notifyChange();
      refreshAll();
    }));
    levelToolbar.appendChild(sizeRow);
    var autoRow = uiEl('div');
    autoRow.appendChild(uiLabel('自動拼貼基底圖磚'));
    var autoBaseInput = uiNumberInput(16, 0, 240, function () {});
    autoRow.appendChild(autoBaseInput);
    autoRow.appendChild(uiButton('套用 autotile（實心層）', '', function () {
      var changed = currentLevel().autoTile({
        baseTile: clampInt(parseInt(autoBaseInput.value, 10) || 0, 0, 240),
        palette: state.stampPalette
      });
      setStatus('自動拼貼更新 ' + changed + ' 格');
      notifyChange();
      refreshAll();
    }));
    autoRow.appendChild(uiButton('驗證關卡', '', function () {
      refreshValidation();
    }));
    levelToolbar.appendChild(autoRow);

    var levelCanvas = uiEl('canvas', 'emu-ed-level-canvas');
    levelCanvas.width = 768;
    levelCanvas.height = 480;
    styleNode(levelCanvas,
      'border:1px solid ' + UI_COLORS.border + ';border-radius:4px;' +
      'cursor:crosshair;image-rendering:pixelated;max-width:100%;' +
      'background:#10121c;touch-action:none');
    levelPanel.appendChild(levelCanvas);
    var scrollRow = uiEl('div');
    styleNode(scrollRow, 'display:flex;align-items:center;gap:6px;margin:4px 0');
    scrollRow.appendChild(uiLabel('捲動 X'));
    var scrollXInput = uiEl('input');
    scrollXInput.type = 'range';
    scrollXInput.min = 0;
    scrollXInput.max = 100;
    scrollXInput.value = 0;
    styleNode(scrollXInput, 'flex:1');
    scrollRow.appendChild(scrollXInput);
    scrollRow.appendChild(uiLabel('Y'));
    var scrollYInput = uiEl('input');
    scrollYInput.type = 'range';
    scrollYInput.min = 0;
    scrollYInput.max = 100;
    scrollYInput.value = 0;
    styleNode(scrollYInput, 'flex:1');
    scrollRow.appendChild(scrollYInput);
    levelPanel.appendChild(scrollRow);
    on(scrollXInput, 'input', function () {
      var level = currentLevel();
      var maxScroll = Math.max(0, level.w * state.zoom - levelCanvas.width);
      state.scrollX = maxScroll * (parseInt(scrollXInput.value, 10) / 100);
      refreshLevelPanel();
    });
    on(scrollYInput, 'input', function () {
      var level = currentLevel();
      var maxScroll = Math.max(0, level.h * state.zoom - levelCanvas.height);
      state.scrollY = maxScroll * (parseInt(scrollYInput.value, 10) / 100);
      refreshLevelPanel();
    });
    var levelInfo = uiEl('div', 'emu-ed-level-info');
    styleNode(levelInfo, 'font-size:12px;color:' + UI_COLORS.muted);
    levelPanel.appendChild(levelInfo);
    var validationBox = uiEl('div', 'emu-ed-validation');
    styleNode(validationBox,
      'font-size:12px;margin:6px 0;padding:8px;border:1px solid ' +
      UI_COLORS.border + ';border-radius:6px;background:' + UI_COLORS.panel +
      ';white-space:pre-wrap');
    levelPanel.appendChild(validationBox);

    function refreshLevelToolbar() {
      for (var key in levelToolButtons) {
        var active = key === state.levelTool;
        levelToolButtons[key].style.background = active
          ? UI_COLORS.accent : UI_COLORS.panelAlt;
        levelToolButtons[key].style.color = active
          ? UI_COLORS.accentText : UI_COLORS.text;
      }
      var ctx = stampPreview.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = false;
        drawTileTo(ctx, project.tileset, state.tile, 0, 0, 4,
          state.stampPalette);
      }
      var name = project.tileset.getTileName(state.tile);
      stampInfo.textContent = '#' + state.tile + (name ? ' ' + name : '');
      // 關卡下拉選單重建（保留目前選擇）
      var active = project.activeLevel;
      levelSelect.innerHTML = '';
      project.levels.forEach(function (level, index) {
        var option = uiEl('option', null,
          (index + 1) + '. ' + level.name + '（' + level.w + 'x' +
          level.h + '）');
        option.value = index;
        levelSelect.appendChild(option);
      });
      levelSelect.value = String(clampInt(active, 0,
        Math.max(0, project.levels.length - 1)));
    }
    function refreshValidation() {
      var warnings = currentLevel().validate();
      if (!warnings.length) {
        validationBox.textContent = '驗證通過：沒有警告。';
        validationBox.style.color = UI_COLORS.ok;
        return;
      }
      validationBox.style.color = UI_COLORS.text;
      validationBox.textContent = warnings.map(function (w) {
        var mark = w.severity === 'error' ? '✗' :
          (w.severity === 'warning' ? '⚠' : 'ℹ');
        return mark + ' ' + w.message;
      }).join('\n');
    }
    function clampScroll() {
      var level = currentLevel();
      state.scrollX = clamp(state.scrollX, 0,
        Math.max(0, level.w * state.zoom - levelCanvas.width));
      state.scrollY = clamp(state.scrollY, 0,
        Math.max(0, level.h * state.zoom - levelCanvas.height));
    }
    function refreshLevelPanel() {
      refreshLevelToolbar();
      clampScroll();
      var level = currentLevel();
      var ctx = levelCanvas.getContext('2d');
      if (!ctx) return;
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = '#10121c';
      ctx.fillRect(0, 0, levelCanvas.width, levelCanvas.height);
      var zoom = state.zoom;
      var startTx = Math.floor(state.scrollX / zoom);
      var startTy = Math.floor(state.scrollY / zoom);
      var endTx = Math.min(level.w - 1,
        Math.ceil((state.scrollX + levelCanvas.width) / zoom));
      var endTy = Math.min(level.h - 1,
        Math.ceil((state.scrollY + levelCanvas.height) / zoom));
      var paletteTints = ['rgba(63,191,255,0.18)', 'rgba(255,119,99,0.18)',
        'rgba(243,191,63,0.18)', 'rgba(79,223,75,0.18)'];
      for (var ty = startTy; ty <= endTy; ty++) {
        for (var tx = startTx; tx <= endTx; tx++) {
          var cell = level.getCell(tx, ty);
          var dx = tx * zoom - state.scrollX;
          var dy = ty * zoom - state.scrollY;
          drawTileTo(ctx, project.tileset, cell.tile, dx, dy, zoom / 8,
            cell.palette, cell.flipX, cell.flipY);
          if (state.showPaletteTint) {
            ctx.fillStyle = paletteTints[cell.palette];
            ctx.fillRect(dx, dy, zoom, zoom);
          }
          if (state.showSolid && cell.solid) {
            ctx.fillStyle = 'rgba(255,60,60,0.28)';
            ctx.fillRect(dx, dy, zoom, zoom);
            ctx.strokeStyle = 'rgba(255,60,60,0.7)';
            ctx.strokeRect(dx + 0.5, dy + 0.5, zoom - 1, zoom - 1);
          }
        }
      }
      if (state.showGrid) {
        ctx.strokeStyle = 'rgba(255,255,255,0.10)';
        ctx.lineWidth = 1;
        for (var gx = startTx; gx <= endTx + 1; gx++) {
          var px = gx * zoom - state.scrollX;
          ctx.beginPath();
          ctx.moveTo(px + 0.5, 0);
          ctx.lineTo(px + 0.5, levelCanvas.height);
          ctx.stroke();
        }
        for (var gy = startTy; gy <= endTy + 1; gy++) {
          var py = gy * zoom - state.scrollY;
          ctx.beginPath();
          ctx.moveTo(0, py + 0.5);
          ctx.lineTo(levelCanvas.width, py + 0.5);
          ctx.stroke();
        }
      }
      if (state.showObjects) {
        level.objects.forEach(function (obj) {
          var dx = obj.x * zoom - state.scrollX;
          var dy = obj.y * zoom - state.scrollY;
          if (dx < -zoom || dy < -zoom ||
              dx > levelCanvas.width || dy > levelCanvas.height) return;
          var def = Editor.OBJECT_TYPES[obj.type] || {};
          ctx.fillStyle = def.color || '#fff';
          ctx.globalAlpha = 0.85;
          ctx.beginPath();
          ctx.arc(dx + zoom / 2, dy + zoom / 2, zoom * 0.36, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
          ctx.fillStyle = '#10121c';
          ctx.font = 'bold ' + Math.max(9, zoom * 0.45) + 'px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText((def.label || '?')[0], dx + zoom / 2, dy + zoom / 2);
        });
      }
      if (levelDrag && levelDrag.start && levelDrag.current &&
          (state.levelTool === 'rect' || state.levelTool === 'line')) {
        ctx.strokeStyle = UI_COLORS.accent;
        ctx.lineWidth = 2;
        var ax = levelDrag.start.x * zoom - state.scrollX;
        var ay = levelDrag.start.y * zoom - state.scrollY;
        var bx = levelDrag.current.x * zoom - state.scrollX;
        var by = levelDrag.current.y * zoom - state.scrollY;
        if (state.levelTool === 'line') {
          ctx.beginPath();
          ctx.moveTo(ax + zoom / 2, ay + zoom / 2);
          ctx.lineTo(bx + zoom / 2, by + zoom / 2);
          ctx.stroke();
        } else {
          ctx.strokeRect(Math.min(ax, bx), Math.min(ay, by),
            Math.abs(bx - ax) + zoom, Math.abs(by - ay) + zoom);
        }
      }
      var stats = level.stats();
      levelInfo.textContent = level.name + '：' + level.w + 'x' + level.h +
        '，實心 ' + stats.solidCells + ' 格，物件 ' + stats.objects +
        ' 個，使用圖磚 ' + stats.distinctTiles + ' 種。' +
        '（在圖磚分頁選圖磚，回到這裡蓋章）';
      if (document.activeElement !== levelWInput) levelWInput.value = level.w;
      if (document.activeElement !== levelHInput) levelHInput.value = level.h;
    }

    var levelDrag = null;
    function levelCellAt(ev) {
      var pos = canvasPos(levelCanvas, ev);
      return {
        x: Math.floor((pos.x + state.scrollX) / state.zoom),
        y: Math.floor((pos.y + state.scrollY) / state.zoom),
        px: pos.x, py: pos.y
      };
    }
    function stampCell() {
      return {
        tile: state.tile,
        palette: state.stampPalette,
        solid: state.stampSolid
      };
    }
    on(levelCanvas, 'mousedown', function (ev) {
      ev.preventDefault();
      root.focus();
      var level = currentLevel();
      var cell = levelCellAt(ev);
      if (state.levelTool === 'pan' || ev.button === 1) {
        levelDrag = { panning: true, startPx: cell.px, startPy: cell.py,
          scrollX: state.scrollX, scrollY: state.scrollY };
        return;
      }
      if (!level.inBounds(cell.x, cell.y)) return;
      if (state.levelTool === 'picker') {
        var picked = level.getCell(cell.x, cell.y);
        state.tile = picked.tile;
        state.stampPalette = picked.palette;
        setStatus('吸取圖磚 #' + picked.tile);
        refreshAll();
        return;
      }
      if (state.levelTool === 'object') {
        if (ev.button === 2 || ev.altKey) {
          level.removeObjectsAt(cell.x, cell.y);
        } else {
          level.addObject(state.objectType, cell.x, cell.y);
        }
        notifyChange();
        refreshAll();
        return;
      }
      if (state.levelTool === 'solid') {
        level.setSolid(cell.x, cell.y, !level.isSolid(cell.x, cell.y));
        notifyChange();
        refreshAll();
        return;
      }
      if (state.levelTool === 'fill') {
        var fillCell = ev.button === 2
          ? { tile: 0, palette: 0, attr: 0 } : stampCell();
        level.floodFill(cell.x, cell.y, fillCell);
        notifyChange();
        refreshAll();
        return;
      }
      levelDrag = { start: cell, current: cell, button: ev.button };
      level.beginBatch();
      if (state.levelTool === 'paint' || state.levelTool === 'erase') {
        level.setCell(cell.x, cell.y,
          state.levelTool === 'erase' || ev.button === 2
            ? { tile: 0, palette: 0, attr: 0 } : stampCell());
        refreshLevelPanel();
      }
    });
    on(levelCanvas, 'mousemove', function (ev) {
      if (!levelDrag) return;
      var level = currentLevel();
      var cell = levelCellAt(ev);
      if (levelDrag.panning) {
        state.scrollX = levelDrag.scrollX - (cell.px - levelDrag.startPx);
        state.scrollY = levelDrag.scrollY - (cell.py - levelDrag.startPy);
        refreshLevelPanel();
        return;
      }
      levelDrag.current = cell;
      if (state.levelTool === 'paint' || state.levelTool === 'erase') {
        var points = linePoints(levelDrag.start.x, levelDrag.start.y,
          cell.x, cell.y);
        points.forEach(function (pt) {
          level.setCell(pt.x, pt.y,
            state.levelTool === 'erase' || levelDrag.button === 2
              ? { tile: 0, palette: 0, attr: 0 } : stampCell());
        });
        levelDrag.start = cell;
      }
      refreshLevelPanel();
    });
    function finishLevelDrag() {
      if (!levelDrag) return;
      var level = currentLevel();
      if (!levelDrag.panning && levelDrag.start && levelDrag.current) {
        if (state.levelTool === 'rect') {
          level.rectFill(levelDrag.start.x, levelDrag.start.y,
            levelDrag.current.x, levelDrag.current.y,
            levelDrag.button === 2
              ? { tile: 0, palette: 0, attr: 0 } : stampCell());
        } else if (state.levelTool === 'line') {
          level.lineDraw(levelDrag.start.x, levelDrag.start.y,
            levelDrag.current.x, levelDrag.current.y,
            levelDrag.button === 2
              ? { tile: 0, palette: 0, attr: 0 } : stampCell());
        }
        level.endBatch();
        notifyChange();
      }
      levelDrag = null;
      refreshAll();
    }
    on(levelCanvas, 'mouseup', finishLevelDrag);
    on(levelCanvas, 'mouseleave', finishLevelDrag);
    on(levelCanvas, 'contextmenu', function (ev) { ev.preventDefault(); });
    on(levelCanvas, 'wheel', function (ev) {
      ev.preventDefault();
      if (ev.ctrlKey) {
        state.zoom = clampInt(state.zoom + (ev.deltaY < 0 ? 4 : -4), 8, 64);
      } else if (ev.shiftKey) {
        state.scrollX += ev.deltaY;
      } else {
        state.scrollY += ev.deltaY;
        state.scrollX += ev.deltaX;
      }
      refreshLevelPanel();
    });

    /* ========================================================
     * 動畫分頁
     * ======================================================== */
    var animPanel = panels.anim;
    var animLayout = uiEl('div');
    styleNode(animLayout, 'display:flex;gap:12px;flex-wrap:wrap');
    animPanel.appendChild(animLayout);
    var animLeft = uiEl('div');
    var animRight = uiEl('div');
    styleNode(animRight, 'flex:1;min-width:300px');
    animLayout.appendChild(animLeft);
    animLayout.appendChild(animRight);
    var animPreview = uiEl('canvas', 'emu-ed-anim-preview');
    animPreview.width = 192;
    animPreview.height = 192;
    styleNode(animPreview,
      'border:1px solid ' + UI_COLORS.border + ';border-radius:4px;' +
      'image-rendering:pixelated;background:' +
      'repeating-conic-gradient(#2a2f45 0% 25%, #232736 0% 50%) 0 0/24px 24px');
    animLeft.appendChild(animPreview);
    var animPlayRow = uiEl('div');
    styleNode(animPlayRow, 'margin:6px 0');
    var playButton = uiButton('播放', '', function () {
      state.animPlaying = !state.animPlaying;
      playButton.textContent = state.animPlaying ? '暫停' : '播放';
    });
    animPlayRow.appendChild(playButton);
    animPlayRow.appendChild(uiButton('重播', '', function () {
      state.animTicks = 0;
      refreshAnimPanel();
    }));
    animLeft.appendChild(animPlayRow);
    var animInfo = uiEl('div');
    styleNode(animInfo, 'font-size:12px;color:' + UI_COLORS.muted);
    animLeft.appendChild(animInfo);

    var animSection = uiSection('動畫清單');
    animRight.appendChild(animSection);
    var animSelect = uiSelect([], 0, function (v) {
      state.animIndex = parseInt(v, 10);
      state.frameIndex = 0;
      state.animTicks = 0;
      refreshAnimPanel();
    });
    animSection.appendChild(animSelect);
    animSection.appendChild(uiButton('新增動畫', '', function () {
      var anim = project.sprites.addAnimation(
        '動畫' + (project.sprites.animations.length + 1),
        [{ tile: state.tile, duration: 10 }]);
      state.animIndex = project.sprites.animationIndex(anim);
      notifyChange();
      refreshAll();
    }));
    animSection.appendChild(uiButton('複製', '', function () {
      var anim = currentAnimation();
      if (!anim) return;
      var copy = project.sprites.duplicateAnimation(anim);
      state.animIndex = project.sprites.animationIndex(copy);
      notifyChange();
      refreshAll();
    }));
    animSection.appendChild(uiButton('刪除', '', function () {
      var anim = currentAnimation();
      if (!anim) return;
      project.sprites.removeAnimation(anim);
      state.animIndex = Math.max(0, state.animIndex - 1);
      notifyChange();
      refreshAll();
    }));
    var animNameInput = uiTextInput('', '動畫名稱', function (value) {
      var anim = currentAnimation();
      if (anim && value) {
        project.sprites.renameAnimation(anim, value);
        notifyChange();
        refreshAll();
      }
    });
    animSection.appendChild(uiLabel('名稱'));
    animSection.appendChild(animNameInput);
    var loopCheck = uiCheckbox('循環', true, function (checked) {
      var anim = currentAnimation();
      if (anim) {
        project.sprites.setLoop(anim, checked, anim.pingPong);
        notifyChange();
      }
    });
    var pingPongCheck = uiCheckbox('來回播放', false, function (checked) {
      var anim = currentAnimation();
      if (anim) {
        project.sprites.setLoop(anim, anim.loop, checked);
        notifyChange();
      }
    });
    animSection.appendChild(loopCheck);
    animSection.appendChild(pingPongCheck);

    var frameSection = uiSection('影格（點選編輯）');
    animRight.appendChild(frameSection);
    var frameStrip = uiEl('canvas', 'emu-ed-frame-strip');
    frameStrip.width = 640;
    frameStrip.height = 64;
    styleNode(frameStrip,
      'border:1px solid ' + UI_COLORS.border + ';border-radius:4px;' +
      'image-rendering:pixelated;max-width:100%;background:#10121c;' +
      'cursor:pointer');
    frameSection.appendChild(frameStrip);
    on(frameStrip, 'click', function (ev) {
      var anim = currentAnimation();
      if (!anim) return;
      var pos = canvasPos(frameStrip, ev);
      var index = Math.floor(pos.x / 64);
      if (index >= 0 && index < anim.frames.length) {
        state.frameIndex = index;
        refreshAnimPanel();
      }
    });
    var frameRow = uiEl('div');
    frameRow.appendChild(uiButton('以目前圖磚新增影格', '', function () {
      var anim = currentAnimation();
      if (!anim) { setStatus('先新增一組動畫', true); return; }
      project.sprites.addFrame(anim,
        { tile: state.tile, attr: state.palette & 3, duration: 10 });
      state.frameIndex = anim.frames.length - 1;
      notifyChange();
      refreshAll();
    }));
    frameRow.appendChild(uiButton('套用目前圖磚到影格', '', function () {
      var anim = currentAnimation();
      if (!anim || !anim.frames[state.frameIndex]) return;
      project.sprites.setFrame(anim, state.frameIndex, { tile: state.tile });
      notifyChange();
      refreshAll();
    }));
    frameRow.appendChild(uiButton('刪除影格', '', function () {
      var anim = currentAnimation();
      if (!anim) return;
      project.sprites.removeFrame(anim, state.frameIndex);
      state.frameIndex = Math.max(0,
        Math.min(state.frameIndex, anim.frames.length - 1));
      notifyChange();
      refreshAll();
    }));
    frameRow.appendChild(uiButton('影格左移', '', function () {
      var anim = currentAnimation();
      if (!anim) return;
      if (project.sprites.moveFrame(anim, state.frameIndex,
          state.frameIndex - 1)) state.frameIndex--;
      notifyChange();
      refreshAll();
    }));
    frameRow.appendChild(uiButton('影格右移', '', function () {
      var anim = currentAnimation();
      if (!anim) return;
      if (project.sprites.moveFrame(anim, state.frameIndex,
          state.frameIndex + 1)) state.frameIndex++;
      notifyChange();
      refreshAll();
    }));
    frameSection.appendChild(frameRow);
    var framePropRow = uiEl('div');
    framePropRow.appendChild(uiLabel('持續幀數'));
    var durationInput = uiNumberInput(10, 1, 600, function (value) {
      var anim = currentAnimation();
      if (anim && anim.frames[state.frameIndex]) {
        project.sprites.setFrameDuration(anim, state.frameIndex, value);
        notifyChange();
        refreshAnimPanel();
      }
    });
    framePropRow.appendChild(durationInput);
    framePropRow.appendChild(uiLabel('精靈色盤'));
    var framePaletteSelect = uiSelect([0, 1, 2, 3].map(function (i) {
      return { value: i, label: '精靈 ' + (i + 4) };
    }), 0, function (v) {
      var anim = currentAnimation();
      if (!anim || !anim.frames[state.frameIndex]) return;
      var attr = anim.frames[state.frameIndex].attr;
      project.sprites.setFrame(anim, state.frameIndex, {
        attr: (attr & ~3) | (parseInt(v, 10) & 3)
      });
      notifyChange();
      refreshAnimPanel();
    });
    framePropRow.appendChild(framePaletteSelect);
    var flipXCheck = uiCheckbox('水平翻轉', false, function (checked) {
      var anim = currentAnimation();
      if (!anim || !anim.frames[state.frameIndex]) return;
      var attr = anim.frames[state.frameIndex].attr;
      project.sprites.setFrame(anim, state.frameIndex, {
        attr: checked ? (attr | 0x40) : (attr & ~0x40)
      });
      notifyChange();
      refreshAnimPanel();
    });
    var flipYCheck = uiCheckbox('垂直翻轉', false, function (checked) {
      var anim = currentAnimation();
      if (!anim || !anim.frames[state.frameIndex]) return;
      var attr = anim.frames[state.frameIndex].attr;
      project.sprites.setFrame(anim, state.frameIndex, {
        attr: checked ? (attr | 0x80) : (attr & ~0x80)
      });
      notifyChange();
      refreshAnimPanel();
    });
    framePropRow.appendChild(flipXCheck);
    framePropRow.appendChild(flipYCheck);
    frameSection.appendChild(framePropRow);

    function currentAnimation() {
      return project.sprites.animations[state.animIndex] || null;
    }
    function refreshAnimPanel() {
      // 動畫下拉選單
      animSelect.innerHTML = '';
      project.sprites.animations.forEach(function (anim, index) {
        var option = uiEl('option', null,
          anim.name + '（' + anim.frames.length + ' 格）');
        option.value = index;
        animSelect.appendChild(option);
      });
      if (project.sprites.animations.length) {
        state.animIndex = clampInt(state.animIndex, 0,
          project.sprites.animations.length - 1);
        animSelect.value = String(state.animIndex);
      }
      var anim = currentAnimation();
      var ctx = animPreview.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = false;
        ctx.clearRect(0, 0, 192, 192);
        if (anim && anim.frames.length) {
          var frame = state.animPlaying
            ? project.sprites.frameAtTime(anim, state.animTicks)
            : (anim.frames[state.frameIndex]
              ? {
                  tile: anim.frames[state.frameIndex].tile,
                  attr: anim.frames[state.frameIndex].attr,
                  index: state.frameIndex
                }
              : project.sprites.frameAtTime(anim, state.animTicks));
          if (frame) {
            drawTileTo(ctx, project.tileset, frame.tile, 32, 32, 16,
              4 + (frame.attr & 3), !!(frame.attr & 0x40),
              !!(frame.attr & 0x80));
            animInfo.textContent = anim.name + '：影格 ' +
              (frame.index + 1) + '/' + anim.frames.length + '，圖磚 #' +
              frame.tile + '，總長 ' +
              project.sprites.totalDuration(anim) + ' 幀';
          }
        } else {
          ctx.fillStyle = UI_COLORS.muted;
          ctx.font = '14px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('尚無動畫', 96, 96);
          animInfo.textContent = '按「新增動畫」開始。';
        }
      }
      if (anim) {
        if (document.activeElement !== animNameInput) {
          animNameInput.value = anim.name;
        }
        loopCheck._box.checked = anim.loop;
        pingPongCheck._box.checked = anim.pingPong;
        state.frameIndex = clampInt(state.frameIndex, 0,
          Math.max(0, anim.frames.length - 1));
        var frame = anim.frames[state.frameIndex];
        if (frame) {
          if (document.activeElement !== durationInput) {
            durationInput.value = frame.duration;
          }
          framePaletteSelect.value = String(frame.attr & 3);
          flipXCheck._box.checked = !!(frame.attr & 0x40);
          flipYCheck._box.checked = !!(frame.attr & 0x80);
        }
      }
      var sctx = frameStrip.getContext('2d');
      if (sctx) {
        sctx.imageSmoothingEnabled = false;
        sctx.fillStyle = '#10121c';
        sctx.fillRect(0, 0, frameStrip.width, frameStrip.height);
        if (anim) {
          anim.frames.forEach(function (frame, index) {
            var dx = index * 64;
            if (dx > frameStrip.width) return;
            drawTileTo(sctx, project.tileset, frame.tile, dx + 8, 4, 6,
              4 + (frame.attr & 3), !!(frame.attr & 0x40),
              !!(frame.attr & 0x80));
            sctx.fillStyle = UI_COLORS.muted;
            sctx.font = '10px sans-serif';
            sctx.textAlign = 'center';
            sctx.fillText('#' + frame.tile + ' · ' + frame.duration + 'f',
              dx + 32, 60);
            if (index === state.frameIndex) {
              sctx.strokeStyle = UI_COLORS.accent;
              sctx.lineWidth = 2;
              sctx.strokeRect(dx + 1, 1, 62, 62);
            }
          });
        }
      }
    }
    var animTimer = setInterval(function () {
      if (state.destroyed || !state.animPlaying || state.tab !== 'anim') return;
      state.animTicks++;
      refreshAnimPanel();
    }, 1000 / 60);
    timers.push(animTimer);

    /* ========================================================
     * 專案分頁：中繼資料、匯入匯出、即時預覽
     * ======================================================== */
    var projectPanel = panels.project;
    var projectLayout = uiEl('div');
    styleNode(projectLayout, 'display:flex;gap:12px;flex-wrap:wrap');
    projectPanel.appendChild(projectLayout);
    var projectLeft = uiEl('div');
    styleNode(projectLeft, 'flex:1;min-width:320px');
    var projectRight = uiEl('div');
    projectLayout.appendChild(projectLeft);
    projectLayout.appendChild(projectRight);

    var metaSection = uiSection('專案資訊');
    projectLeft.appendChild(metaSection);
    var titleInput = uiTextInput(project.title, '專案標題', function (value) {
      project.title = value || project.title;
      notifyChange();
      refreshProjectPanel();
    });
    var authorInput = uiTextInput(project.author, '作者', function (value) {
      project.author = value;
      notifyChange();
    });
    var descInput = uiTextInput(project.desc, '簡介', function (value) {
      project.desc = value;
      notifyChange();
    });
    metaSection.appendChild(uiLabel('標題'));
    metaSection.appendChild(titleInput);
    metaSection.appendChild(uiLabel('作者'));
    metaSection.appendChild(authorInput);
    metaSection.appendChild(uiLabel('簡介'));
    metaSection.appendChild(descInput);
    var statsBox = uiEl('pre', 'emu-ed-stats');
    styleNode(statsBox,
      'font-size:12px;color:' + UI_COLORS.muted + ';white-space:pre-wrap;' +
      'margin:8px 0;font-family:inherit');
    metaSection.appendChild(statsBox);

    var exportSection = uiSection('匯出');
    projectLeft.appendChild(exportSection);
    function fileBase() {
      return sanitizeLabel(project.title, 'kc8-project');
    }
    [
      { label: '專案 .kproj', fn: function () {
          exportText(project.serialize(), fileBase() + '.kproj');
        } },
      { label: '組譯資料包 .asm', fn: function () {
          exportText(project.exportAsmBundle(), fileBase() + '.asm');
        } },
      { label: '圖磚集 JSON', fn: function () {
          exportText(project.tileset.serialize(), fileBase() + '-tiles.json');
        } },
      { label: '圖磚集組譯', fn: function () {
          exportText(project.tileset.toAsm({ onlyUsed: true }),
            fileBase() + '-tiles.asm');
        } },
      { label: '目前關卡 JSON', fn: function () {
          exportText(currentLevel().serialize(),
            fileBase() + '-level' + (project.activeLevel + 1) + '.json');
        } },
      { label: '目前關卡組譯', fn: function () {
          exportText(currentLevel().toAsm(),
            fileBase() + '-level' + (project.activeLevel + 1) + '.asm');
        } },
      { label: '文字地圖', fn: function () {
          exportText(currentLevel().toTextMap(), fileBase() + '-map.txt');
        } },
      { label: '圖磚表 PPM', fn: function () {
          exportText(project.tileset.toPpm(state.palette),
            fileBase() + '-tiles.ppm');
        } }
    ].forEach(function (action) {
      exportSection.appendChild(uiButton(action.label, '', action.fn));
    });
    var buildRow = uiEl('div');
    var mainAsmInput = uiEl('textarea', 'emu-ed-main-asm');
    mainAsmInput.placeholder = '主程式組譯原始碼（組裝卡帶時資料包會自動附加）';
    styleNode(mainAsmInput,
      'width:100%;height:90px;background:' + UI_COLORS.bg + ';color:' +
      UI_COLORS.text + ';border:1px solid ' + UI_COLORS.border +
      ';border-radius:4px;padding:6px;font-size:12px;' +
      'font-family:monospace;box-sizing:border-box');
    buildRow.appendChild(mainAsmInput);
    buildRow.appendChild(uiButton('組裝卡帶 .kcart', '', function () {
      try {
        var text = project.buildCartText(mainAsmInput.value);
        exportText(text, fileBase() + '.kcart');
      } catch (e) {
        setStatus(e.message, true);
      }
    }));
    exportSection.appendChild(buildRow);

    var importSection = uiSection('匯入（貼上 .kproj / 圖磚集 / 關卡 JSON，或選檔案）');
    projectLeft.appendChild(importSection);
    var importInput = uiEl('textarea', 'emu-ed-import');
    importInput.placeholder = '貼上 JSON 內容…';
    styleNode(importInput,
      'width:100%;height:90px;background:' + UI_COLORS.bg + ';color:' +
      UI_COLORS.text + ';border:1px solid ' + UI_COLORS.border +
      ';border-radius:4px;padding:6px;font-size:12px;' +
      'font-family:monospace;box-sizing:border-box');
    importSection.appendChild(importInput);
    function importText(text) {
      var obj;
      try { obj = JSON.parse(text); } catch (e) {
        setStatus('JSON 解析失敗：' + e.message, true);
        return;
      }
      try {
        if (obj.magic === 'KC8PROJ1') {
          project.deserialize(obj);
          setStatus('已載入專案「' + project.title + '」');
        } else if (obj.magic === 'KC8TILE1') {
          project.tileset.deserialize(obj);
          setStatus('已載入圖磚集');
        } else if (obj.magic === 'KC8LEVEL1') {
          var level = Editor.createLevel();
          level.deserialize(obj, { noHistory: true });
          project.levels[project.activeLevel] = level;
          setStatus('已載入關卡「' + level.name + '」');
        } else if (obj.magic === 'KC8SPR1') {
          project.sprites.deserialize(obj);
          setStatus('已載入精靈表');
        } else {
          setStatus('無法辨識的檔案格式（缺少 KC-8 magic）', true);
          return;
        }
        state.animIndex = 0;
        state.frameIndex = 0;
        state.scrollX = 0;
        state.scrollY = 0;
        notifyChange();
        refreshAll();
      } catch (e) {
        setStatus('匯入失敗：' + e.message, true);
      }
    }
    importSection.appendChild(uiButton('匯入貼上內容', '', function () {
      importText(importInput.value);
    }));
    var fileInput = uiEl('input');
    fileInput.type = 'file';
    fileInput.accept = '.kproj,.json,.txt';
    styleNode(fileInput, 'font-size:12px;margin:2px');
    on(fileInput, 'change', function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () { importText(String(reader.result || '')); };
      reader.onerror = function () { setStatus('讀取檔案失敗', true); };
      reader.readAsText(file);
    });
    importSection.appendChild(fileInput);
    if (typeof opts.onImportRequest === 'function') {
      importSection.appendChild(uiButton('從主機檔案載入', '', function () {
        var result = opts.onImportRequest();
        if (result && typeof result.then === 'function') {
          result.then(function (text) {
            if (text) importText(text);
          }).catch(function (e) {
            setStatus('載入失敗：' + (e && e.message), true);
          });
        } else if (typeof result === 'string' && result) {
          importText(result);
        }
      }));
    }
    importSection.appendChild(uiButton('重設為示範專案', '', function () {
      project = Editor.createDemoProject();
      state.animIndex = 0;
      state.frameIndex = 0;
      notifyChange();
      refreshAll();
      setStatus('已重設為示範專案');
    }));

    var previewSection = uiSection('即時預覽（256x240）');
    projectRight.appendChild(previewSection);
    var previewCanvas = uiEl('canvas', 'emu-ed-preview');
    previewCanvas.width = 256;
    previewCanvas.height = 240;
    styleNode(previewCanvas,
      'border:1px solid ' + UI_COLORS.border + ';border-radius:4px;' +
      'image-rendering:pixelated;width:512px;max-width:100%;' +
      'background:#000');
    previewSection.appendChild(previewCanvas);
    var previewRow = uiEl('div');
    previewRow.appendChild(uiLabel('預覽捲動（圖磚）'));
    var previewCamX = uiNumberInput(0, 0, 96, function () {
      refreshPreview();
    });
    var previewCamY = uiNumberInput(0, 0, 32, function () {
      refreshPreview();
    });
    previewRow.appendChild(previewCamX);
    previewRow.appendChild(previewCamY);
    previewRow.appendChild(uiButton('重新整理預覽', '', refreshPreview));
    previewSection.appendChild(previewRow);
    var previewNote = uiEl('div');
    styleNode(previewNote, 'font-size:12px;color:' + UI_COLORS.muted);
    previewSection.appendChild(previewNote);

    // 預覽優先走 emu.PPU（若 PPU 模組已載入），否則用編輯器內建
    // 軟體渲染（圖磚/色盤/翻轉/物件標記），確保永遠有畫面。
    function refreshPreview() {
      var level = currentLevel();
      var camX = clampInt(parseInt(previewCamX.value, 10) || 0, 0, 96);
      var camY = clampInt(parseInt(previewCamY.value, 10) || 0, 0, 32);
      var ctx = previewCanvas.getContext('2d');
      if (!ctx) return;
      ctx.imageSmoothingEnabled = false;
      var mem = new Uint8Array(65536);
      try {
        level.renderToMem(mem, project.tileset,
          { camX: camX, camY: camY });
      } catch (e) {
        previewNote.textContent = '寫入預覽記憶體失敗：' + e.message;
        return;
      }
      var usedPpu = false;
      try {
        var ppu = null;
        if (typeof emu.createPPU === 'function') ppu = emu.createPPU(mem);
        else if (emu.PPU && typeof emu.PPU.create === 'function') {
          ppu = emu.PPU.create(mem);
        } else if (typeof emu.PPU === 'function') ppu = new emu.PPU(mem);
        if (ppu) {
          var fb = emu.makeFramebuffer ? emu.makeFramebuffer()
            : new Uint32Array(256 * 240);
          if (typeof ppu.renderFrame === 'function') ppu.renderFrame(fb);
          else if (typeof ppu.render === 'function') ppu.render(fb);
          else if (typeof ppu.drawFrame === 'function') ppu.drawFrame(fb);
          else ppu = null;
          if (ppu) {
            var image = ctx.createImageData(256, 240);
            for (var i = 0; i < fb.length; i++) {
              var argb = fb[i] >>> 0;
              image.data[i * 4] = (argb >> 16) & 0xFF;
              image.data[i * 4 + 1] = (argb >> 8) & 0xFF;
              image.data[i * 4 + 2] = argb & 0xFF;
              image.data[i * 4 + 3] = (argb >> 24) & 0xFF || 255;
            }
            ctx.putImageData(image, 0, 0);
            usedPpu = true;
          }
        }
      } catch (e) {
        usedPpu = false;
      }
      if (!usedPpu) {
        ctx.fillStyle = Editor.masterColorCss(
          project.tileset.getPaletteColor(0, 0));
        ctx.fillRect(0, 0, 256, 240);
        for (var ty = 0; ty < 30; ty++) {
          for (var tx = 0; tx < 32; tx++) {
            var sx = camX + tx, sy = camY + ty;
            if (!level.inBounds(sx, sy)) continue;
            var cell = level.getCell(sx, sy);
            drawTileTo(ctx, project.tileset, cell.tile, tx * 8, ty * 8, 1,
              cell.palette, cell.flipX, cell.flipY);
          }
        }
        level.objects.forEach(function (obj) {
          var px = (obj.x - camX) * 8;
          var py = (obj.y - camY) * 8;
          if (px < -8 || px > 255 || py < -8 || py > 239) return;
          var def = Editor.OBJECT_TYPES[obj.type] || {};
          var objTile = obj.props && obj.props.tile != null
            ? obj.props.tile : (def.tile || 0);
          drawTileTo(ctx, project.tileset, objTile, px, py, 1, 4);
          ctx.strokeStyle = def.color || '#fff';
          ctx.strokeRect(px + 0.5, py + 0.5, 7, 7);
        });
      }
      previewNote.textContent = usedPpu
        ? '以 emu.PPU 渲染（pattern/tilemap/palmap/attrmap/OAM 已寫入記憶體）。'
        : 'PPU 模組未載入，以編輯器軟體渲染預覽（示意）；' +
          '資料已驗證可寫入 $C000/$D000/$D400/$D800/$E000/$E100。';
    }
    function refreshProjectPanel() {
      projectTitle.textContent = '專案：' + project.title;
      if (document.activeElement !== titleInput) titleInput.value = project.title;
      if (document.activeElement !== authorInput) {
        authorInput.value = project.author || '';
      }
      if (document.activeElement !== descInput) {
        descInput.value = project.desc || '';
      }
      var stats = project.stats();
      var warnings = project.validate();
      statsBox.textContent =
        '關卡 ' + stats.levels + ' 張，共 ' + stats.totalCells + ' 格，物件 ' +
        stats.totalObjects + ' 個\n' +
        '圖磚使用中 ' + stats.tiles.usedTiles + '/256，動畫 ' +
        stats.sprites.animations + ' 組（' + stats.sprites.frames + ' 影格）\n' +
        '驗證警告 ' + warnings.length + ' 項' +
        (warnings.length
          ? '\n' + warnings.slice(0, 8).map(function (w) {
              return '・' + w.message;
            }).join('\n')
          : '，全部通過。');
      refreshPreview();
    }

    /* ---- 鍵盤快捷鍵 ---- */
    function onKeyDown(ev) {
      if (state.destroyed) return;
      var target = ev.target;
      var tag = target && target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        if (!(ev.ctrlKey || ev.metaKey)) return;
      }
      var key = String(ev.key || '').toLowerCase();
      if ((ev.ctrlKey || ev.metaKey) && key === 'z' && !ev.shiftKey) {
        ev.preventDefault();
        var undone = state.tab === 'level'
          ? currentLevel().undo()
          : (state.tab === 'anim'
            ? project.sprites.undo() : project.tileset.undo());
        if (undone) { notifyChange(); refreshAll(); }
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) &&
          (key === 'y' || (key === 'z' && ev.shiftKey))) {
        ev.preventDefault();
        var redone = state.tab === 'level'
          ? currentLevel().redo()
          : (state.tab === 'anim'
            ? project.sprites.redo() : project.tileset.redo());
        if (redone) { notifyChange(); refreshAll(); }
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && key === 's') {
        ev.preventDefault();
        exportText(project.serialize(), fileBase() + '.kproj');
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && key === 'c' && state.tab === 'tile') {
        tileClipboard = project.tileset.getTile(state.tile);
        setStatus('已複製圖磚 ' + state.tile);
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && key === 'v' && state.tab === 'tile') {
        if (tileClipboard) {
          project.tileset.setTile(state.tile, tileClipboard);
          notifyChange();
          refreshAll();
        }
        return;
      }
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      var toolKeys = {
        b: 'pencil', g: 'fill', l: 'line', r: 'rect',
        i: 'picker', e: 'eraser'
      };
      if (state.tab === 'tile' && toolKeys[key]) {
        state.tool = toolKeys[key];
        refreshToolButtons();
        return;
      }
      if (key >= '1' && key <= '4') {
        state.color = parseInt(key, 10) - 1;
        state.paletteSlot = state.color;
        refreshTilePanel();
        return;
      }
      if (key === '[') {
        state.tile = (state.tile + 255) & 0xFF;
        refreshAll();
        return;
      }
      if (key === ']') {
        state.tile = (state.tile + 1) & 0xFF;
        refreshAll();
        return;
      }
      if (key === 'h' && state.tab === 'tile') {
        project.tileset.flipTileH(state.tile);
        notifyChange();
        refreshAll();
        return;
      }
      if (key === 'v' && state.tab === 'tile') {
        project.tileset.flipTileV(state.tile);
        notifyChange();
        refreshAll();
        return;
      }
      if (key === '+' || key === '=') {
        state.zoom = clampInt(state.zoom + 4, 8, 64);
        refreshLevelPanel();
        return;
      }
      if (key === '-') {
        state.zoom = clampInt(state.zoom - 4, 8, 64);
        refreshLevelPanel();
        return;
      }
      if (key.indexOf('arrow') === 0) {
        ev.preventDefault();
        var step = ev.shiftKey ? state.zoom * 4 : state.zoom;
        if (key === 'arrowleft') state.scrollX -= step;
        if (key === 'arrowright') state.scrollX += step;
        if (key === 'arrowup') state.scrollY -= step;
        if (key === 'arrowdown') state.scrollY += step;
        if (state.tab === 'level') refreshLevelPanel();
      }
    }
    on(root, 'keydown', onKeyDown);

    function refreshAll() {
      if (state.destroyed) return;
      projectTitle.textContent = '專案：' + project.title;
      refreshTilePanel();
      refreshLevelPanel();
      refreshAnimPanel();
      if (state.tab === 'project') refreshProjectPanel();
      if (state.tab === 'level') refreshValidation();
    }

    showTab(opts.tab || 'tile');
    setStatus('就緒。快捷鍵：Ctrl+Z 復原、Ctrl+S 匯出專案、[ ] 切換圖磚。');

    return {
      destroy: function () {
        state.destroyed = true;
        timers.forEach(function (timer) { clearInterval(timer); });
        cleanups.forEach(function (fn) {
          try { fn(); } catch (e) { /* 忽略 */ }
        });
        container.innerHTML = '';
      },
      getProject: function () { return project; },
      setProject: function (next) {
        if (!next || !next.tileset) {
          throw new Error('setProject 需要有效的專案物件');
        }
        project = next;
        state.animIndex = 0;
        state.frameIndex = 0;
        state.scrollX = 0;
        state.scrollY = 0;
        refreshAll();
      },
      refresh: refreshAll,
      showTab: showTab,
      getState: function () { return clonePlain(state); }
    };
  };

})(typeof globalThis !== 'undefined' ? globalThis : this);
