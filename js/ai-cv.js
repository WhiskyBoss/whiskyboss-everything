/*
 * WhiskyBoss Everything — AI 實驗室：電腦視覺（KOS.ai.CV）
 * ------------------------------------------------------------
 * 純邏輯、零 DOM 相依的影像處理核心，可在瀏覽器與 Node vm 中執行。
 *
 * 影像表示法（plain object）：
 *   RGBA 影像：{ w, h, channels:4, data:Uint8ClampedArray }  // 每像素 R,G,B,A
 *   灰階影像：{ w, h, channels:1, data:Uint8ClampedArray }  // 每像素 0..255
 *             亦接受 Float32Array / 一般 Array（值域 0..255）
 * 多數函式不修改輸入影像，回傳新影像；名稱含 InPlace 者除外。
 * 標示「示意」的功能（OCR-lite、人臉偵測示意、Canny-lite 等）為教學近似，
 * 不是生產級辨識器；合成場景產生器供 demo 與測試產生已知真值的影像。
 */
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  KOS.ai = KOS.ai || {};

  /* ============================================================
   * 0. 基礎工具：夾值、種子亂數、影像型別判斷
   * ============================================================ */

  function clamp(v, lo, hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  function clamp255(v) {
    if (v < 0) return 0;
    if (v > 255) return 255;
    return v;
  }

  function isFiniteNumber(v) {
    return typeof v === 'number' && isFinite(v);
  }

  // mulberry32：小型種子亂數產生器，相同種子必得相同序列（測試可重現）
  function makeRng(seed) {
    var state = (seed == null ? 123456789 : seed) >>> 0;
    if (state === 0) state = 0x9e3779b9;
    function next() {
      state = (state + 0x6d2b79f5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    next.range = function (lo, hi) { return lo + next() * (hi - lo); };
    next.int = function (lo, hi) { return lo + Math.floor(next() * (hi - lo + 1)); };
    next.pick = function (arr) { return arr[Math.floor(next() * arr.length)]; };
    // Box–Muller 高斯亂數（平均 0、標準差 1）
    var spare = null;
    next.gaussian = function () {
      if (spare !== null) { var s = spare; spare = null; return s; }
      var u = 0, v = 0, r = 0;
      do {
        u = next() * 2 - 1;
        v = next() * 2 - 1;
        r = u * u + v * v;
      } while (r >= 1 || r === 0);
      var mul = Math.sqrt(-2 * Math.log(r) / r);
      spare = v * mul;
      return u * mul;
    };
    return next;
  }

  function channelsOf(img) {
    if (!img || !img.data) throw new Error('CV: 影像缺少 data');
    if (img.channels === 1 || img.channels === 3 || img.channels === 4) return img.channels;
    var px = img.w * img.h;
    if (px <= 0) throw new Error('CV: 影像尺寸不合法');
    var ch = img.data.length / px;
    if (ch !== 1 && ch !== 3 && ch !== 4) throw new Error('CV: 無法推斷影像通道數');
    return ch;
  }

  function isGray(img) { return channelsOf(img) === 1; }
  function isRGBA(img) { return channelsOf(img) === 4; }

  function assertImage(img, name) {
    if (!img || typeof img.w !== 'number' || typeof img.h !== 'number' || !img.data) {
      throw new Error('CV: ' + (name || 'img') + ' 不是合法影像');
    }
    if (img.w <= 0 || img.h <= 0) throw new Error('CV: 影像寬高必須為正');
    channelsOf(img);
    return img;
  }

  function assertSameSize(a, b) {
    assertImage(a, 'a');
    assertImage(b, 'b');
    if (a.w !== b.w || a.h !== b.h) throw new Error('CV: 兩張影像尺寸不一致');
  }

  function idx(img, x, y) { return y * img.w + x; }

  function inBounds(img, x, y) {
    return x >= 0 && y >= 0 && x < img.w && y < img.h;
  }

  // 邊界取樣：夾到邊緣（replicate），卷積/濾波預設策略
  function sampleGrayClamped(img, x, y) {
    var cx = clamp(x, 0, img.w - 1);
    var cy = clamp(y, 0, img.h - 1);
    return img.data[cy * img.w + cx];
  }

  /* ============================================================
   * 1. 影像建立 / 複製 / 像素存取
   * ============================================================ */

  function createGray(w, h, fill) {
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    var data = new Uint8ClampedArray(w * h);
    if (fill) data.fill(clamp255(fill));
    return { w: w, h: h, channels: 1, data: data };
  }

  function createRGBA(w, h, r, g, b, a) {
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    var data = new Uint8ClampedArray(w * h * 4);
    var R = r == null ? 0 : clamp255(r);
    var G = g == null ? 0 : clamp255(g);
    var B = b == null ? 0 : clamp255(b);
    var A = a == null ? 255 : clamp255(a);
    for (var i = 0; i < data.length; i += 4) {
      data[i] = R; data[i + 1] = G; data[i + 2] = B; data[i + 3] = A;
    }
    return { w: w, h: h, channels: 4, data: data };
  }

  // create(w,h) 灰階；create(w,h,[r,g,b,a]) RGBA；create(w,h,value) 灰階填值
  function create(w, h, fill) {
    if (Array.isArray(fill)) {
      return createRGBA(w, h, fill[0], fill[1], fill[2], fill[3]);
    }
    return createGray(w, h, fill || 0);
  }

  function clone(img) {
    assertImage(img);
    var ch = channelsOf(img);
    var data;
    if (img.data instanceof Float32Array) data = new Float32Array(img.data);
    else if (img.data instanceof Float64Array) data = new Float64Array(img.data);
    else data = new Uint8ClampedArray(img.data);
    return { w: img.w, h: img.h, channels: ch, data: data };
  }

  function getPixel(img, x, y) {
    assertImage(img);
    if (!inBounds(img, x, y)) return null;
    var ch = channelsOf(img);
    var i = (y * img.w + x) * ch;
    if (ch === 1) return img.data[i];
    var out = [];
    for (var c = 0; c < ch; c++) out.push(img.data[i + c]);
    return out;
  }

  function setPixel(img, x, y, value) {
    if (!inBounds(img, x, y)) return img;
    var ch = channelsOf(img);
    var i = (y * img.w + x) * ch;
    if (ch === 1) {
      img.data[i] = Array.isArray(value) ? value[0] : value;
    } else if (Array.isArray(value)) {
      for (var c = 0; c < ch; c++) img.data[i + c] = value[c] == null ? (c === 3 ? 255 : 0) : value[c];
    } else {
      img.data[i] = value; img.data[i + 1] = value; img.data[i + 2] = value;
      if (ch === 4) img.data[i + 3] = 255;
    }
    return img;
  }

  function fillRect(img, x, y, w, h, value) {
    var x0 = Math.max(0, Math.round(x));
    var y0 = Math.max(0, Math.round(y));
    var x1 = Math.min(img.w, Math.round(x + w));
    var y1 = Math.min(img.h, Math.round(y + h));
    for (var yy = y0; yy < y1; yy++) {
      for (var xx = x0; xx < x1; xx++) setPixel(img, xx, yy, value);
    }
    return img;
  }

  // 由二維陣列建立灰階影像（測試/小圖示意常用）
  function fromRows(rows) {
    if (!rows || !rows.length || !rows[0].length) throw new Error('CV: fromRows 需要非空二維陣列');
    var h = rows.length;
    var w = rows[0].length;
    var img = createGray(w, h, 0);
    for (var y = 0; y < h; y++) {
      if (rows[y].length !== w) throw new Error('CV: fromRows 每列長度須一致');
      for (var x = 0; x < w; x++) img.data[y * w + x] = rows[y][x];
    }
    return img;
  }

  function toRows(img) {
    var gray = toGray(img);
    var rows = [];
    for (var y = 0; y < gray.h; y++) {
      var row = [];
      for (var x = 0; x < gray.w; x++) row.push(gray.data[y * gray.w + x]);
      rows.push(row);
    }
    return rows;
  }

  /* ============================================================
   * 2. 灰階轉換與點運算（point operations）
   * ============================================================ */

  // mode: 'luma'(BT.601) | 'bt709' | 'average' | 'lightness' | 'max' | 'min'
  function toGray(img, mode) {
    assertImage(img);
    var ch = channelsOf(img);
    if (ch === 1) {
      var copy = createGray(img.w, img.h, 0);
      for (var i = 0; i < img.data.length; i++) copy.data[i] = img.data[i];
      return copy;
    }
    var out = createGray(img.w, img.h, 0);
    var d = img.data;
    var o = out.data;
    var n = img.w * img.h;
    for (var p = 0; p < n; p++) {
      var j = p * ch;
      var r = d[j], g = d[j + 1], b = d[j + 2];
      var v;
      switch (mode) {
        case 'average': v = (r + g + b) / 3; break;
        case 'bt709': v = 0.2126 * r + 0.7152 * g + 0.0722 * b; break;
        case 'lightness': v = (Math.max(r, g, b) + Math.min(r, g, b)) / 2; break;
        case 'max': v = Math.max(r, g, b); break;
        case 'min': v = Math.min(r, g, b); break;
        case 'red': v = r; break;
        case 'green': v = g; break;
        case 'blue': v = b; break;
        default: v = 0.299 * r + 0.587 * g + 0.114 * b; break;
      }
      o[p] = v;
    }
    return out;
  }

  function grayToRGBA(img, alpha) {
    var gray = toGray(img);
    var out = createRGBA(gray.w, gray.h, 0, 0, 0, alpha == null ? 255 : alpha);
    for (var i = 0, j = 0; i < gray.data.length; i++, j += 4) {
      var v = gray.data[i];
      out.data[j] = v; out.data[j + 1] = v; out.data[j + 2] = v;
    }
    return out;
  }

  // 通用逐像素映射：fn(value, x, y, channel) -> 新值；alpha 通道不處理
  function mapPixels(img, fn) {
    assertImage(img);
    var ch = channelsOf(img);
    var out = clone(img);
    if (!(out.data instanceof Uint8ClampedArray)) out.data = new Uint8ClampedArray(out.data);
    for (var y = 0; y < img.h; y++) {
      for (var x = 0; x < img.w; x++) {
        var base = (y * img.w + x) * ch;
        var limit = ch === 4 ? 3 : ch;
        for (var c = 0; c < limit; c++) {
          out.data[base + c] = fn(img.data[base + c], x, y, c);
        }
      }
    }
    return out;
  }

  function invert(img) {
    return mapPixels(img, function (v) { return 255 - v; });
  }

  // brightness: -255..255；contrast: -100..100（百分比式）或直接給 factor
  function brightnessContrast(img, brightness, contrast) {
    var b = brightness || 0;
    var c = contrast || 0;
    var factor;
    if (Math.abs(c) <= 1 && c !== 0 && arguments.length > 2 && Math.abs(c) < 1) {
      factor = 1 + c; // 小數視為相對調整，例如 0.2 = +20%
    } else {
      var cc = clamp(c, -100, 100);
      factor = (259 * (cc + 255)) / (255 * (259 - cc)) / 1; // 經典對比公式縮放
      // 上式在 cc=0 時為 1；cc 增大 factor 增大
      if (cc === 0) factor = 1;
    }
    return mapPixels(img, function (v) {
      return clamp255(factor * (v - 128) + 128 + b);
    });
  }

  function gammaCorrect(img, gamma) {
    var g = gamma == null ? 1 : gamma;
    if (g <= 0) throw new Error('CV: gamma 必須為正');
    var lut = new Uint8ClampedArray(256);
    for (var i = 0; i < 256; i++) {
      lut[i] = clamp255(255 * Math.pow(i / 255, g));
    }
    return mapPixels(img, function (v) { return lut[clamp(Math.round(v), 0, 255)]; });
  }

  // 綜合調整：{brightness, contrast, gamma, saturation?（僅 RGBA）}
  function adjust(img, opts) {
    opts = opts || {};
    var out = img;
    if (opts.brightness || opts.contrast) {
      out = brightnessContrast(out, opts.brightness || 0, opts.contrast || 0);
    }
    if (opts.gamma && opts.gamma !== 1) out = gammaCorrect(out, opts.gamma);
    if (opts.saturation != null && opts.saturation !== 1 && channelsOf(out) >= 3) {
      var s = opts.saturation;
      var gray = toGray(out);
      var ch = channelsOf(out);
      var res = clone(out);
      for (var p = 0; p < gray.data.length; p++) {
        var j = p * ch;
        for (var c = 0; c < 3; c++) {
          res.data[j + c] = clamp255(gray.data[p] + (out.data[j + c] - gray.data[p]) * s);
        }
      }
      out = res;
    }
    return out === img ? clone(img) : out;
  }

  function posterize(img, levels) {
    var lv = Math.max(2, Math.round(levels || 4));
    var step = 255 / (lv - 1);
    return mapPixels(img, function (v) {
      return clamp255(Math.round(v / step) * step);
    });
  }

  function solarize(img, threshold) {
    var t = threshold == null ? 128 : threshold;
    return mapPixels(img, function (v) { return v > t ? 255 - v : v; });
  }

  function sepia(img) {
    assertImage(img);
    if (channelsOf(img) === 1) img = grayToRGBA(img);
    var out = clone(img);
    var ch = channelsOf(img);
    for (var i = 0; i < img.data.length; i += ch) {
      var r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
      out.data[i] = clamp255(0.393 * r + 0.769 * g + 0.189 * b);
      out.data[i + 1] = clamp255(0.349 * r + 0.686 * g + 0.168 * b);
      out.data[i + 2] = clamp255(0.272 * r + 0.534 * g + 0.131 * b);
    }
    return out;
  }

  // 兩影像混合：alpha 為 b 的權重 0..1
  function blend(a, b, alpha) {
    assertSameSize(a, b);
    var t = clamp(alpha == null ? 0.5 : alpha, 0, 1);
    if (channelsOf(a) !== channelsOf(b)) {
      a = channelsOf(a) === 1 ? grayToRGBA(a) : a;
      b = channelsOf(b) === 1 ? grayToRGBA(b) : b;
    }
    var out = clone(a);
    for (var i = 0; i < a.data.length; i++) {
      out.data[i] = a.data[i] * (1 - t) + b.data[i] * t;
    }
    return out;
  }

  function addImages(a, b, scaleA, scaleB) {
    assertSameSize(a, b);
    var sa = scaleA == null ? 1 : scaleA;
    var sb = scaleB == null ? 1 : scaleB;
    var ga = toGray(a);
    var gb = toGray(b);
    var out = createGray(a.w, a.h, 0);
    for (var i = 0; i < out.data.length; i++) {
      out.data[i] = clamp255(ga.data[i] * sa + gb.data[i] * sb);
    }
    return out;
  }

  function absDiff(a, b) {
    assertSameSize(a, b);
    var ga = toGray(a);
    var gb = toGray(b);
    var out = createGray(a.w, a.h, 0);
    for (var i = 0; i < out.data.length; i++) {
      out.data[i] = Math.abs(ga.data[i] - gb.data[i]);
    }
    return out;
  }

  /* ============================================================
   * 3. 直方圖、統計、等化
   * ============================================================ */

  function histogram(img, channel) {
    assertImage(img);
    var ch = channelsOf(img);
    var hist = new Array(256);
    for (var i = 0; i < 256; i++) hist[i] = 0;
    if (ch === 1 || channel == null) {
      var gray = ch === 1 ? img : toGray(img);
      for (var p = 0; p < gray.data.length; p++) {
        hist[clamp(Math.round(gray.data[p]), 0, 255)]++;
      }
    } else {
      var c = clamp(channel, 0, ch - 1);
      for (var q = c; q < img.data.length; q += ch) {
        hist[clamp(Math.round(img.data[q]), 0, 255)]++;
      }
    }
    return hist;
  }

  function histogramRGB(img) {
    if (channelsOf(img) === 1) {
      var h = histogram(img);
      return { r: h.slice(), g: h.slice(), b: h.slice() };
    }
    return {
      r: histogram(img, 0),
      g: histogram(img, 1),
      b: histogram(img, 2)
    };
  }

  function normalizedHistogram(img, channel) {
    var hist = histogram(img, channel);
    var total = 0;
    for (var i = 0; i < 256; i++) total += hist[i];
    if (total === 0) return hist;
    for (var j = 0; j < 256; j++) hist[j] /= total;
    return hist;
  }

  function imageStats(img) {
    var gray = toGray(img);
    var n = gray.data.length;
    var sum = 0, min = 255, max = 0;
    var hist = histogram(gray);
    for (var i = 0; i < n; i++) {
      var v = gray.data[i];
      sum += v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    var mean = sum / n;
    var varSum = 0;
    for (var j = 0; j < n; j++) {
      var d = gray.data[j] - mean;
      varSum += d * d;
    }
    var variance = varSum / n;
    var entropy = 0;
    for (var k = 0; k < 256; k++) {
      if (hist[k] > 0) {
        var p = hist[k] / n;
        entropy -= p * (Math.log(p) / Math.LN2);
      }
    }
    // 中位數由累積直方圖求得
    var median = 0, acc = 0;
    for (var m = 0; m < 256; m++) {
      acc += hist[m];
      if (acc >= n / 2) { median = m; break; }
    }
    return {
      mean: mean,
      variance: variance,
      std: Math.sqrt(variance),
      min: min,
      max: max,
      median: median,
      entropy: entropy,
      count: n
    };
  }

  // 直方圖等化（灰階；RGBA 則等化亮度並等比縮放色彩，近似作法）
  function equalizeHistogram(img) {
    var gray = toGray(img);
    var hist = histogram(gray);
    var n = gray.data.length;
    var cdf = new Array(256);
    var acc = 0;
    var cdfMin = -1;
    for (var i = 0; i < 256; i++) {
      acc += hist[i];
      cdf[i] = acc;
      if (cdfMin < 0 && acc > 0) cdfMin = acc;
    }
    var lut = new Uint8ClampedArray(256);
    var denom = Math.max(1, n - cdfMin);
    for (var v = 0; v < 256; v++) {
      lut[v] = clamp255(((cdf[v] - cdfMin) / denom) * 255);
    }
    if (channelsOf(img) === 1) {
      var out = createGray(img.w, img.h, 0);
      for (var p = 0; p < n; p++) out.data[p] = lut[gray.data[p]];
      return out;
    }
    var ch = channelsOf(img);
    var res = clone(img);
    for (var q = 0; q < n; q++) {
      var oldV = gray.data[q];
      var newV = lut[oldV];
      var ratio = oldV > 0 ? newV / oldV : 0;
      var base = q * ch;
      if (oldV === 0) {
        res.data[base] = newV; res.data[base + 1] = newV; res.data[base + 2] = newV;
      } else {
        res.data[base] = clamp255(img.data[base] * ratio);
        res.data[base + 1] = clamp255(img.data[base + 1] * ratio);
        res.data[base + 2] = clamp255(img.data[base + 2] * ratio);
      }
    }
    return res;
  }

  // 對比拉伸：把 [lo,hi] 線性映射到 [0,255]，未給則用實際 min/max
  function contrastStretch(img, lo, hi) {
    var stats = imageStats(img);
    var a = lo == null ? stats.min : lo;
    var b = hi == null ? stats.max : hi;
    if (b <= a) return clone(img);
    return mapPixels(img, function (v) {
      return clamp255(((v - a) / (b - a)) * 255);
    });
  }

  // CLAHE-lite 示意：分 tile 各自等化後雙線性混合 tile 之間的 LUT
  function claheLite(img, tilesX, tilesY, clipLimit) {
    var gray = toGray(img);
    var tx = Math.max(1, tilesX || 4);
    var ty = Math.max(1, tilesY || 4);
    var clip = clipLimit || 40;
    var tileW = gray.w / tx;
    var tileH = gray.h / ty;
    var luts = [];
    for (var tyi = 0; tyi < ty; tyi++) {
      luts.push([]);
      for (var txi = 0; txi < tx; txi++) {
        var x0 = Math.floor(txi * tileW), x1 = Math.floor((txi + 1) * tileW);
        var y0 = Math.floor(tyi * tileH), y1 = Math.floor((tyi + 1) * tileH);
        var hist = new Array(256).fill(0);
        var count = 0;
        for (var y = y0; y < y1; y++) {
          for (var x = x0; x < x1; x++) { hist[gray.data[y * gray.w + x]]++; count++; }
        }
        // 裁剪過高 bin 並均勻重分配（簡化版）
        var excess = 0;
        var limit = Math.max(1, Math.round((clip / 100) * count));
        for (var i = 0; i < 256; i++) {
          if (hist[i] > limit) { excess += hist[i] - limit; hist[i] = limit; }
        }
        var add = excess / 256;
        var cdf = 0;
        var lut = new Uint8ClampedArray(256);
        for (var v = 0; v < 256; v++) {
          cdf += hist[v] + add;
          lut[v] = clamp255((cdf / Math.max(1, count)) * 255);
        }
        luts[tyi].push(lut);
      }
    }
    var out = createGray(gray.w, gray.h, 0);
    for (var yy = 0; yy < gray.h; yy++) {
      for (var xx = 0; xx < gray.w; xx++) {
        var fx = clamp(xx / tileW - 0.5, 0, tx - 1);
        var fy = clamp(yy / tileH - 0.5, 0, ty - 1);
        var ix = Math.min(tx - 2 < 0 ? 0 : tx - 2, Math.floor(fx));
        var iy = Math.min(ty - 2 < 0 ? 0 : ty - 2, Math.floor(fy));
        var dx = tx > 1 ? fx - ix : 0;
        var dy = ty > 1 ? fy - iy : 0;
        var ix2 = Math.min(tx - 1, ix + 1);
        var iy2 = Math.min(ty - 1, iy + 1);
        var val = gray.data[yy * gray.w + xx];
        var top = luts[iy][ix][val] * (1 - dx) + luts[iy][ix2][val] * dx;
        var bot = luts[iy2][ix][val] * (1 - dx) + luts[iy2][ix2][val] * dx;
        out.data[yy * gray.w + xx] = clamp255(top * (1 - dy) + bot * dy);
      }
    }
    return out;
  }

  /* ============================================================
   * 4. 二值化：固定門檻、Otsu、自適應
   * ============================================================ */

  function threshold(img, t, opts) {
    opts = opts || {};
    var gray = toGray(img);
    var thr = t == null ? 128 : t;
    var maxVal = opts.maxVal == null ? 255 : opts.maxVal;
    var out = createGray(gray.w, gray.h, 0);
    for (var i = 0; i < gray.data.length; i++) {
      var v = gray.data[i];
      var on;
      if (opts.mode === 'binaryInv') on = v <= thr;
      else if (opts.mode === 'trunc') { out.data[i] = v > thr ? thr : v; continue; }
      else if (opts.mode === 'toZero') { out.data[i] = v > thr ? v : 0; continue; }
      else if (opts.mode === 'toZeroInv') { out.data[i] = v <= thr ? v : 0; continue; }
      else on = v > thr;
      out.data[i] = on ? maxVal : 0;
    }
    return out;
  }

  // Otsu：最大化類間變異數，回傳最佳門檻（0..255）
  function otsuThreshold(img) {
    var gray = toGray(img);
    var hist = histogram(gray);
    var total = gray.data.length;
    var sumAll = 0;
    for (var i = 0; i < 256; i++) sumAll += i * hist[i];
    var sumB = 0, wB = 0, best = 0, bestVar = -1;
    for (var t = 0; t < 256; t++) {
      wB += hist[t];
      if (wB === 0) continue;
      var wF = total - wB;
      if (wF === 0) break;
      sumB += t * hist[t];
      var mB = sumB / wB;
      var mF = (sumAll - sumB) / wF;
      var between = wB * wF * (mB - mF) * (mB - mF);
      if (between > bestVar) { bestVar = between; best = t; }
    }
    return best;
  }

  function otsu(img, opts) {
    var t = otsuThreshold(img);
    return { threshold: t, image: threshold(img, t, opts) };
  }

  // 積分影像（integral image）：(w+1)x(h+1) Float64，rectSum O(1)
  function integralImage(img) {
    var gray = toGray(img);
    var W = gray.w + 1;
    var H = gray.h + 1;
    var data = new Float64Array(W * H);
    for (var y = 0; y < gray.h; y++) {
      var rowSum = 0;
      for (var x = 0; x < gray.w; x++) {
        rowSum += gray.data[y * gray.w + x];
        data[(y + 1) * W + (x + 1)] = data[y * W + (x + 1)] + rowSum;
      }
    }
    return { w: gray.w, h: gray.h, stride: W, data: data };
  }

  // 矩形 [x,x+w) x [y,y+h) 像素總和，自動夾邊界
  function rectSum(integral, x, y, w, h) {
    var x0 = clamp(Math.round(x), 0, integral.w);
    var y0 = clamp(Math.round(y), 0, integral.h);
    var x1 = clamp(Math.round(x + w), 0, integral.w);
    var y1 = clamp(Math.round(y + h), 0, integral.h);
    if (x1 <= x0 || y1 <= y0) return 0;
    var S = integral.stride;
    var d = integral.data;
    return d[y1 * S + x1] - d[y0 * S + x1] - d[y1 * S + x0] + d[y0 * S + x0];
  }

  function rectMean(integral, x, y, w, h) {
    var x0 = clamp(Math.round(x), 0, integral.w);
    var y0 = clamp(Math.round(y), 0, integral.h);
    var x1 = clamp(Math.round(x + w), 0, integral.w);
    var y1 = clamp(Math.round(y + h), 0, integral.h);
    var area = Math.max(1, (x1 - x0) * (y1 - y0));
    return rectSum(integral, x, y, w, h) / area;
  }

  // 自適應門檻：局部平均（積分影像）或高斯加權近似，減去常數 C
  function adaptiveThreshold(img, opts) {
    opts = opts || {};
    var gray = toGray(img);
    var block = opts.blockSize || 15;
    if (block % 2 === 0) block += 1;
    var half = Math.floor(block / 2);
    var C = opts.C == null ? 10 : opts.C;
    var invertOut = !!opts.invert;
    var out = createGray(gray.w, gray.h, 0);
    if (opts.method === 'gaussian') {
      var blurred = gaussianBlur(gray, Math.max(0.8, block / 6));
      for (var i = 0; i < gray.data.length; i++) {
        var onG = gray.data[i] > blurred.data[i] - C;
        out.data[i] = (invertOut ? !onG : onG) ? 255 : 0;
      }
      return out;
    }
    var integral = integralImage(gray);
    for (var y = 0; y < gray.h; y++) {
      for (var x = 0; x < gray.w; x++) {
        var mean = rectMean(integral, x - half, y - half, block, block);
        var on = gray.data[y * gray.w + x] > mean - C;
        out.data[y * gray.w + x] = (invertOut ? !on : on) ? 255 : 0;
      }
    }
    return out;
  }

  // 雙門檻（hysteresis 式種子擴散的簡化版回傳三值圖）：強=255 弱=128 背景=0
  function doubleThreshold(img, low, high) {
    var gray = toGray(img);
    var out = createGray(gray.w, gray.h, 0);
    for (var i = 0; i < gray.data.length; i++) {
      var v = gray.data[i];
      out.data[i] = v >= high ? 255 : (v >= low ? 128 : 0);
    }
    return out;
  }

  function inRange(img, lo, hi) {
    var gray = toGray(img);
    var out = createGray(gray.w, gray.h, 0);
    for (var i = 0; i < gray.data.length; i++) {
      var v = gray.data[i];
      out.data[i] = (v >= lo && v <= hi) ? 255 : 0;
    }
    return out;
  }

  function countNonZero(img) {
    var gray = toGray(img);
    var n = 0;
    for (var i = 0; i < gray.data.length; i++) if (gray.data[i] !== 0) n++;
    return n;
  }

  /* ============================================================
   * 5. 幾何變換：縮放、裁切、翻轉、旋轉、平移
   * ============================================================ */

  function resize(img, newW, newH, method) {
    assertImage(img);
    newW = Math.max(1, Math.round(newW));
    newH = Math.max(1, Math.round(newH));
    var ch = channelsOf(img);
    var out = ch === 1 ? createGray(newW, newH, 0) : createRGBA(newW, newH, 0, 0, 0, 255);
    var scaleX = img.w / newW;
    var scaleY = img.h / newH;
    for (var y = 0; y < newH; y++) {
      for (var x = 0; x < newW; x++) {
        var dst = (y * newW + x) * ch;
        if (method === 'nearest') {
          var sx = clamp(Math.floor((x + 0.5) * scaleX), 0, img.w - 1);
          var sy = clamp(Math.floor((y + 0.5) * scaleY), 0, img.h - 1);
          var src = (sy * img.w + sx) * ch;
          for (var c = 0; c < ch; c++) out.data[dst + c] = img.data[src + c];
        } else {
          // 雙線性（bilinear），像素中心對齊
          var fx = (x + 0.5) * scaleX - 0.5;
          var fy = (y + 0.5) * scaleY - 0.5;
          var x0 = Math.floor(fx), y0 = Math.floor(fy);
          var dx = fx - x0, dy = fy - y0;
          var xa = clamp(x0, 0, img.w - 1), xb = clamp(x0 + 1, 0, img.w - 1);
          var ya = clamp(y0, 0, img.h - 1), yb = clamp(y0 + 1, 0, img.h - 1);
          for (var cc = 0; cc < ch; cc++) {
            var v00 = img.data[(ya * img.w + xa) * ch + cc];
            var v10 = img.data[(ya * img.w + xb) * ch + cc];
            var v01 = img.data[(yb * img.w + xa) * ch + cc];
            var v11 = img.data[(yb * img.w + xb) * ch + cc];
            var top = v00 * (1 - dx) + v10 * dx;
            var bot = v01 * (1 - dx) + v11 * dx;
            out.data[dst + cc] = top * (1 - dy) + bot * dy;
          }
        }
      }
    }
    return out;
  }

  function resizeScale(img, scale, method) {
    return resize(img, img.w * scale, img.h * scale, method);
  }

  function crop(img, x, y, w, h) {
    assertImage(img);
    var x0 = clamp(Math.round(x), 0, img.w - 1);
    var y0 = clamp(Math.round(y), 0, img.h - 1);
    var cw = clamp(Math.round(w), 1, img.w - x0);
    var chh = clamp(Math.round(h), 1, img.h - y0);
    var ch = channelsOf(img);
    var out = ch === 1 ? createGray(cw, chh, 0) : createRGBA(cw, chh, 0, 0, 0, 255);
    for (var yy = 0; yy < chh; yy++) {
      for (var xx = 0; xx < cw; xx++) {
        var src = ((y0 + yy) * img.w + (x0 + xx)) * ch;
        var dst = (yy * cw + xx) * ch;
        for (var c = 0; c < ch; c++) out.data[dst + c] = img.data[src + c];
      }
    }
    return out;
  }

  function pad(img, left, top, right, bottom, value) {
    assertImage(img);
    var ch = channelsOf(img);
    var nw = img.w + left + right;
    var nh = img.h + top + bottom;
    var out;
    if (ch === 1) out = createGray(nw, nh, value || 0);
    else {
      var v = Array.isArray(value) ? value : [value || 0, value || 0, value || 0, 255];
      out = createRGBA(nw, nh, v[0], v[1], v[2], v[3]);
    }
    for (var y = 0; y < img.h; y++) {
      for (var x = 0; x < img.w; x++) {
        var src = (y * img.w + x) * ch;
        var dst = ((y + top) * nw + (x + left)) * ch;
        for (var c = 0; c < ch; c++) out.data[dst + c] = img.data[src + c];
      }
    }
    return out;
  }

  function flipHorizontal(img) {
    assertImage(img);
    var ch = channelsOf(img);
    var out = clone(img);
    for (var y = 0; y < img.h; y++) {
      for (var x = 0; x < img.w; x++) {
        var src = (y * img.w + x) * ch;
        var dst = (y * img.w + (img.w - 1 - x)) * ch;
        for (var c = 0; c < ch; c++) out.data[dst + c] = img.data[src + c];
      }
    }
    return out;
  }

  function flipVertical(img) {
    assertImage(img);
    var ch = channelsOf(img);
    var out = clone(img);
    for (var y = 0; y < img.h; y++) {
      for (var x = 0; x < img.w; x++) {
        var src = (y * img.w + x) * ch;
        var dst = ((img.h - 1 - y) * img.w + x) * ch;
        for (var c = 0; c < ch; c++) out.data[dst + c] = img.data[src + c];
      }
    }
    return out;
  }

  function flip(img, axis) {
    if (axis === 'v' || axis === 'vertical' || axis === 'y') return flipVertical(img);
    if (axis === 'both' || axis === 'hv') return flipVertical(flipHorizontal(img));
    return flipHorizontal(img);
  }

  // 90 度倍數旋轉（無插值損失）；times 可為負
  function rotate90(img, times) {
    assertImage(img);
    var t = ((times == null ? 1 : times) % 4 + 4) % 4;
    var cur = clone(img);
    for (var k = 0; k < t; k++) {
      var ch = channelsOf(cur);
      var nw = cur.h, nh = cur.w;
      var out = ch === 1 ? createGray(nw, nh, 0) : createRGBA(nw, nh, 0, 0, 0, 255);
      for (var y = 0; y < cur.h; y++) {
        for (var x = 0; x < cur.w; x++) {
          var src = (y * cur.w + x) * ch;
          // 順時針：(x,y) -> (h-1-y, x)
          var dst = (x * nw + (cur.h - 1 - y)) * ch;
          for (var c = 0; c < ch; c++) out.data[dst + c] = cur.data[src + c];
        }
      }
      cur = out;
    }
    return cur;
  }

  function transpose(img) {
    assertImage(img);
    var ch = channelsOf(img);
    var out = ch === 1 ? createGray(img.h, img.w, 0) : createRGBA(img.h, img.w, 0, 0, 0, 255);
    for (var y = 0; y < img.h; y++) {
      for (var x = 0; x < img.w; x++) {
        var src = (y * img.w + x) * ch;
        var dst = (x * img.h + y) * ch;
        for (var c = 0; c < ch; c++) out.data[dst + c] = img.data[src + c];
      }
    }
    return out;
  }

  function sampleBilinear(img, fx, fy, channel) {
    var ch = channelsOf(img);
    var c = channel || 0;
    var x0 = Math.floor(fx), y0 = Math.floor(fy);
    var dx = fx - x0, dy = fy - y0;
    var xa = clamp(x0, 0, img.w - 1), xb = clamp(x0 + 1, 0, img.w - 1);
    var ya = clamp(y0, 0, img.h - 1), yb = clamp(y0 + 1, 0, img.h - 1);
    var v00 = img.data[(ya * img.w + xa) * ch + c];
    var v10 = img.data[(ya * img.w + xb) * ch + c];
    var v01 = img.data[(yb * img.w + xa) * ch + c];
    var v11 = img.data[(yb * img.w + xb) * ch + c];
    return (v00 * (1 - dx) + v10 * dx) * (1 - dy) +
           (v01 * (1 - dx) + v11 * dx) * dy;
  }

  // 任意角度旋轉（度，正值順時針，影像座標 y 向下）；expand 擴大畫布
  function rotate(img, angleDeg, opts) {
    opts = opts || {};
    assertImage(img);
    var ch = channelsOf(img);
    var rad = (angleDeg * Math.PI) / 180;
    var cos = Math.cos(rad), sin = Math.sin(rad);
    var nw = img.w, nh = img.h;
    if (opts.expand) {
      nw = Math.ceil(Math.abs(img.w * cos) + Math.abs(img.h * sin));
      nh = Math.ceil(Math.abs(img.w * sin) + Math.abs(img.h * cos));
    }
    var fill = opts.fill == null ? 0 : opts.fill;
    var out = ch === 1 ? createGray(nw, nh, fill)
      : createRGBA(nw, nh, fill, fill, fill, 255);
    var cxSrc = (img.w - 1) / 2, cySrc = (img.h - 1) / 2;
    var cxDst = (nw - 1) / 2, cyDst = (nh - 1) / 2;
    for (var y = 0; y < nh; y++) {
      for (var x = 0; x < nw; x++) {
        var dx = x - cxDst, dy = y - cyDst;
        // 逆映射：目標座標旋回來源座標
        var sx = dx * cos + dy * sin + cxSrc;
        var sy = -dx * sin + dy * cos + cySrc;
        if (sx < -0.5 || sy < -0.5 || sx > img.w - 0.5 || sy > img.h - 0.5) continue;
        var dst = (y * nw + x) * ch;
        if (opts.method === 'nearest') {
          var ix = clamp(Math.round(sx), 0, img.w - 1);
          var iy = clamp(Math.round(sy), 0, img.h - 1);
          var src = (iy * img.w + ix) * ch;
          for (var c = 0; c < ch; c++) out.data[dst + c] = img.data[src + c];
        } else {
          for (var cc = 0; cc < ch; cc++) {
            out.data[dst + cc] = sampleBilinear(img, sx, sy, cc);
          }
        }
      }
    }
    return out;
  }

  function translate(img, dx, dy, fill) {
    assertImage(img);
    var ch = channelsOf(img);
    var out = ch === 1 ? createGray(img.w, img.h, fill || 0)
      : createRGBA(img.w, img.h, fill || 0, fill || 0, fill || 0, 255);
    var idx_ = Math.round(dx), idy = Math.round(dy);
    for (var y = 0; y < img.h; y++) {
      for (var x = 0; x < img.w; x++) {
        var sx = x - idx_, sy = y - idy;
        if (!inBounds(img, sx, sy)) continue;
        var src = (sy * img.w + sx) * ch;
        var dst = (y * img.w + x) * ch;
        for (var c = 0; c < ch; c++) out.data[dst + c] = img.data[src + c];
      }
    }
    return out;
  }

  /* ============================================================
   * 6. 卷積引擎與濾波器
   * ============================================================ */

  // kernel: 二維陣列或 {w,h,data}；opts: {divisor, offset, flip(真卷積翻核)}
  function convolve(img, kernel, opts) {
    opts = opts || {};
    var gray = toGray(img);
    var kw, kh, kdata;
    if (Array.isArray(kernel)) {
      kh = kernel.length;
      kw = kernel[0].length;
      kdata = [];
      for (var r = 0; r < kh; r++) for (var c = 0; c < kw; c++) kdata.push(kernel[r][c]);
    } else {
      kw = kernel.w; kh = kernel.h; kdata = kernel.data;
    }
    var divisor = opts.divisor;
    if (divisor == null) {
      if (opts.normalize) {
        var sum = 0;
        for (var s = 0; s < kdata.length; s++) sum += kdata[s];
        divisor = sum === 0 ? 1 : sum;
      } else divisor = 1;
    }
    var offset = opts.offset || 0;
    var halfX = Math.floor(kw / 2), halfY = Math.floor(kh / 2);
    var raw = opts.raw; // raw=true 回傳 Float32Array 未夾值（梯度用）
    var outData = raw ? new Float32Array(gray.w * gray.h)
      : new Uint8ClampedArray(gray.w * gray.h);
    for (var y = 0; y < gray.h; y++) {
      for (var x = 0; x < gray.w; x++) {
        var acc = 0;
        for (var ky = 0; ky < kh; ky++) {
          var sy = clamp(y + ky - halfY, 0, gray.h - 1);
          for (var kx = 0; kx < kw; kx++) {
            var sx = clamp(x + kx - halfX, 0, gray.w - 1);
            var kv = opts.flip
              ? kdata[(kh - 1 - ky) * kw + (kw - 1 - kx)]
              : kdata[ky * kw + kx];
            acc += gray.data[sy * gray.w + sx] * kv;
          }
        }
        var v = acc / divisor + offset;
        outData[y * gray.w + x] = raw ? v : clamp255(v);
      }
    }
    return { w: gray.w, h: gray.h, channels: 1, data: outData };
  }

  function convolveRGBA(img, kernel, opts) {
    opts = opts || {};
    if (channelsOf(img) === 1) return convolve(img, kernel, opts);
    var ch = channelsOf(img);
    var out = clone(img);
    for (var c = 0; c < 3; c++) {
      var plane = createGray(img.w, img.h, 0);
      for (var p = 0; p < plane.data.length; p++) plane.data[p] = img.data[p * ch + c];
      var filtered = convolve(plane, kernel, opts);
      for (var q = 0; q < plane.data.length; q++) out.data[q * ch + c] = filtered.data[q];
    }
    return out;
  }

  // 可分離卷積：先水平一維核再垂直一維核，O(w*h*(kw+kh))
  function convolveSeparable(img, kernelX, kernelY, opts) {
    opts = opts || {};
    var gray = toGray(img);
    var tmp = new Float32Array(gray.w * gray.h);
    var halfX = Math.floor(kernelX.length / 2);
    var halfY = Math.floor(kernelY.length / 2);
    for (var y = 0; y < gray.h; y++) {
      for (var x = 0; x < gray.w; x++) {
        var acc = 0;
        for (var k = 0; k < kernelX.length; k++) {
          var sx = clamp(x + k - halfX, 0, gray.w - 1);
          acc += gray.data[y * gray.w + sx] * kernelX[k];
        }
        tmp[y * gray.w + x] = acc;
      }
    }
    var out = createGray(gray.w, gray.h, 0);
    var rawData = opts.raw ? new Float32Array(gray.w * gray.h) : null;
    for (var yy = 0; yy < gray.h; yy++) {
      for (var xx = 0; xx < gray.w; xx++) {
        var acc2 = 0;
        for (var kk = 0; kk < kernelY.length; kk++) {
          var sy = clamp(yy + kk - halfY, 0, gray.h - 1);
          acc2 += tmp[sy * gray.w + xx] * kernelY[kk];
        }
        if (rawData) rawData[yy * gray.w + xx] = acc2;
        out.data[yy * gray.w + xx] = clamp255(acc2);
      }
    }
    if (rawData) return { w: gray.w, h: gray.h, channels: 1, data: rawData };
    return out;
  }

  function gaussianKernel1D(sigma, radius) {
    var r = radius == null ? Math.max(1, Math.ceil(sigma * 3)) : radius;
    var kernel = [];
    var sum = 0;
    for (var i = -r; i <= r; i++) {
      var v = Math.exp(-(i * i) / (2 * sigma * sigma));
      kernel.push(v);
      sum += v;
    }
    for (var j = 0; j < kernel.length; j++) kernel[j] /= sum;
    return kernel;
  }

  function gaussianBlur(img, sigma) {
    var s = sigma == null ? 1.5 : Math.max(0.1, sigma);
    var kernel = gaussianKernel1D(s);
    if (channelsOf(img) >= 3) {
      var ch = channelsOf(img);
      var out = clone(img);
      for (var c = 0; c < 3; c++) {
        var plane = createGray(img.w, img.h, 0);
        for (var p = 0; p < plane.data.length; p++) plane.data[p] = img.data[p * ch + c];
        var blurred = convolveSeparable(plane, kernel, kernel);
        for (var q = 0; q < plane.data.length; q++) out.data[q * ch + c] = blurred.data[q];
      }
      return out;
    }
    return convolveSeparable(img, kernel, kernel);
  }

  // 方框模糊：積分影像 O(1)/像素（與半徑無關）
  function boxBlur(img, radius) {
    var r = Math.max(1, Math.round(radius == null ? 2 : radius));
    if (channelsOf(img) >= 3) {
      var ch = channelsOf(img);
      var out = clone(img);
      for (var c = 0; c < 3; c++) {
        var plane = createGray(img.w, img.h, 0);
        for (var p = 0; p < plane.data.length; p++) plane.data[p] = img.data[p * ch + c];
        var blurred = boxBlur(plane, r);
        for (var q = 0; q < plane.data.length; q++) out.data[q * ch + c] = blurred.data[q];
      }
      return out;
    }
    var gray = toGray(img);
    var integral = integralImage(gray);
    var size = r * 2 + 1;
    var outG = createGray(gray.w, gray.h, 0);
    for (var y = 0; y < gray.h; y++) {
      for (var x = 0; x < gray.w; x++) {
        outG.data[y * gray.w + x] = rectMean(integral, x - r, y - r, size, size);
      }
    }
    return outG;
  }

  function medianBlur(img, radius) {
    var r = Math.max(1, Math.round(radius == null ? 1 : radius));
    var gray = toGray(img);
    var out = createGray(gray.w, gray.h, 0);
    var window = [];
    for (var y = 0; y < gray.h; y++) {
      for (var x = 0; x < gray.w; x++) {
        window.length = 0;
        for (var dy = -r; dy <= r; dy++) {
          for (var dx = -r; dx <= r; dx++) {
            window.push(sampleGrayClamped(gray, x + dx, y + dy));
          }
        }
        window.sort(function (a, b) { return a - b; });
        out.data[y * gray.w + x] = window[Math.floor(window.length / 2)];
      }
    }
    if (channelsOf(img) >= 3) return grayToRGBA(out);
    return out;
  }

  function sharpen(img, amount) {
    var a = amount == null ? 1 : amount;
    var kernel = [
      [0, -a, 0],
      [-a, 1 + 4 * a, -a],
      [0, -a, 0]
    ];
    return channelsOf(img) >= 3 ? convolveRGBA(img, kernel) : convolve(img, kernel);
  }

  function unsharpMask(img, sigma, amount) {
    var blurred = gaussianBlur(img, sigma == null ? 2 : sigma);
    var k = amount == null ? 1 : amount;
    if (channelsOf(img) >= 3) {
      var out = clone(img);
      var ch = channelsOf(img);
      for (var i = 0; i < img.data.length; i++) {
        if (ch === 4 && i % 4 === 3) continue;
        out.data[i] = clamp255(img.data[i] + k * (img.data[i] - blurred.data[i]));
      }
      return out;
    }
    var gray = toGray(img);
    var outG = createGray(gray.w, gray.h, 0);
    for (var p = 0; p < gray.data.length; p++) {
      outG.data[p] = clamp255(gray.data[p] + k * (gray.data[p] - blurred.data[p]));
    }
    return outG;
  }

  function emboss(img) {
    var kernel = [
      [-2, -1, 0],
      [-1, 1, 1],
      [0, 1, 2]
    ];
    return convolve(img, kernel, { offset: 128 });
  }

  // 雙邊濾波 lite：空間高斯 × 值域高斯，保邊去噪（小半徑教學版）
  function bilateralLite(img, radius, sigmaSpace, sigmaColor) {
    var r = Math.max(1, Math.round(radius == null ? 2 : radius));
    var ss = sigmaSpace == null ? 2 : sigmaSpace;
    var sc = sigmaColor == null ? 30 : sigmaColor;
    var gray = toGray(img);
    var out = createGray(gray.w, gray.h, 0);
    for (var y = 0; y < gray.h; y++) {
      for (var x = 0; x < gray.w; x++) {
        var center = gray.data[y * gray.w + x];
        var acc = 0, wSum = 0;
        for (var dy = -r; dy <= r; dy++) {
          for (var dx = -r; dx <= r; dx++) {
            var v = sampleGrayClamped(gray, x + dx, y + dy);
            var spatial = Math.exp(-(dx * dx + dy * dy) / (2 * ss * ss));
            var dv = v - center;
            var range = Math.exp(-(dv * dv) / (2 * sc * sc));
            var w = spatial * range;
            acc += v * w;
            wSum += w;
          }
        }
        out.data[y * gray.w + x] = wSum > 0 ? acc / wSum : center;
      }
    }
    return out;
  }

  function motionBlur(img, length, angleDeg) {
    var len = Math.max(1, Math.round(length || 5));
    var rad = ((angleDeg || 0) * Math.PI) / 180;
    var gray = toGray(img);
    var out = createGray(gray.w, gray.h, 0);
    var half = Math.floor(len / 2);
    for (var y = 0; y < gray.h; y++) {
      for (var x = 0; x < gray.w; x++) {
        var acc = 0;
        for (var i = -half; i <= half; i++) {
          var sx = Math.round(x + i * Math.cos(rad));
          var sy = Math.round(y + i * Math.sin(rad));
          acc += sampleGrayClamped(gray, sx, sy);
        }
        out.data[y * gray.w + x] = acc / (half * 2 + 1);
      }
    }
    return out;
  }

  /* ============================================================
   * 7. 梯度與邊緣：Sobel / Prewitt / Laplacian / Canny-lite
   * ============================================================ */

  var SOBEL_X = [[-1, 0, 1], [-2, 0, 2], [-1, 0, 1]];
  var SOBEL_Y = [[-1, -2, -1], [0, 0, 0], [1, 2, 1]];
  var PREWITT_X = [[-1, 0, 1], [-1, 0, 1], [-1, 0, 1]];
  var PREWITT_Y = [[-1, -1, -1], [0, 0, 0], [1, 1, 1]];
  var SCHARR_X = [[-3, 0, 3], [-10, 0, 10], [-3, 0, 3]];
  var SCHARR_Y = [[-3, -10, -3], [0, 0, 0], [3, 10, 3]];

  // 回傳 {gx, gy, magnitude(Float32), direction(弧度), magnitudeImage(0..255)}
  function gradient(img, operator) {
    var kx = SOBEL_X, ky = SOBEL_Y;
    if (operator === 'prewitt') { kx = PREWITT_X; ky = PREWITT_Y; }
    else if (operator === 'scharr') { kx = SCHARR_X; ky = SCHARR_Y; }
    var gxImg = convolve(img, kx, { raw: true });
    var gyImg = convolve(img, ky, { raw: true });
    var n = gxImg.data.length;
    var mag = new Float32Array(n);
    var dir = new Float32Array(n);
    var magImg = createGray(gxImg.w, gxImg.h, 0);
    var maxMag = 0;
    for (var i = 0; i < n; i++) {
      var gx = gxImg.data[i], gy = gyImg.data[i];
      var m = Math.sqrt(gx * gx + gy * gy);
      mag[i] = m;
      dir[i] = Math.atan2(gy, gx);
      if (m > maxMag) maxMag = m;
    }
    for (var j = 0; j < n; j++) {
      magImg.data[j] = maxMag > 0 ? clamp255((mag[j] / maxMag) * 255) : 0;
    }
    return {
      gx: gxImg, gy: gyImg,
      magnitude: mag, direction: dir,
      magnitudeImage: magImg, maxMagnitude: maxMag,
      w: gxImg.w, h: gxImg.h
    };
  }

  function sobel(img) { return gradient(img, 'sobel'); }
  function prewitt(img) { return gradient(img, 'prewitt'); }
  function scharr(img) { return gradient(img, 'scharr'); }

  function sobelMagnitude(img) { return sobel(img).magnitudeImage; }

  // Laplacian：二階微分，opts.kernel '4'|'8'，回傳偏移 128 的顯示圖與 raw
  function laplacian(img, opts) {
    opts = opts || {};
    var kernel = opts.kernel === '8'
      ? [[1, 1, 1], [1, -8, 1], [1, 1, 1]]
      : [[0, 1, 0], [1, -4, 1], [0, 1, 0]];
    var raw = convolve(img, kernel, { raw: true });
    var display = createGray(raw.w, raw.h, 0);
    var absImg = createGray(raw.w, raw.h, 0);
    for (var i = 0; i < raw.data.length; i++) {
      display.data[i] = clamp255(raw.data[i] + 128);
      absImg.data[i] = clamp255(Math.abs(raw.data[i]));
    }
    return { raw: raw, image: display, absImage: absImg };
  }

  function laplacianOfGaussian(img, sigma) {
    var blurred = gaussianBlur(img, sigma == null ? 1.5 : sigma);
    return laplacian(blurred, { kernel: '8' });
  }

  // 非極大值抑制：沿梯度方向比較兩鄰居，保留局部最大
  function nonMaxSuppression(magnitude, direction, w, h) {
    var out = new Float32Array(w * h);
    for (var y = 1; y < h - 1; y++) {
      for (var x = 1; x < w - 1; x++) {
        var i = y * w + x;
        var angle = direction[i] * 180 / Math.PI;
        if (angle < 0) angle += 180;
        var n1, n2;
        if (angle < 22.5 || angle >= 157.5) {
          n1 = magnitude[i - 1]; n2 = magnitude[i + 1];
        } else if (angle < 67.5) {
          n1 = magnitude[i - w + 1]; n2 = magnitude[i + w - 1];
        } else if (angle < 112.5) {
          n1 = magnitude[i - w]; n2 = magnitude[i + w];
        } else {
          n1 = magnitude[i - w - 1]; n2 = magnitude[i + w + 1];
        }
        out[i] = (magnitude[i] >= n1 && magnitude[i] >= n2) ? magnitude[i] : 0;
      }
    }
    return out;
  }

  // 遲滯門檻：強邊緣為種子，弱邊緣僅在與強邊緣連通時保留（BFS）
  function hysteresis(magnitude, w, h, low, high) {
    var out = createGray(w, h, 0);
    var visited = new Uint8Array(w * h);
    var stack = [];
    for (var i = 0; i < w * h; i++) {
      if (magnitude[i] >= high) {
        out.data[i] = 255;
        visited[i] = 1;
        stack.push(i);
      }
    }
    while (stack.length) {
      var cur = stack.pop();
      var cx = cur % w, cy = Math.floor(cur / w);
      for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
          var nx = cx + dx, ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          var ni = ny * w + nx;
          if (visited[ni]) continue;
          if (magnitude[ni] >= low) {
            visited[ni] = 1;
            out.data[ni] = 255;
            stack.push(ni);
          }
        }
      }
    }
    return out;
  }

  // Canny-lite 示意：高斯平滑 → Sobel 梯度 → NMS → 雙門檻遲滯
  function cannyLite(img, opts) {
    opts = opts || {};
    var sigma = opts.sigma == null ? 1.4 : opts.sigma;
    var blurred = sigma > 0 ? gaussianBlur(img, sigma) : toGray(img);
    var grad = gradient(blurred, 'sobel');
    var suppressed = nonMaxSuppression(grad.magnitude, grad.direction, grad.w, grad.h);
    var maxMag = 0;
    for (var i = 0; i < suppressed.length; i++) {
      if (suppressed[i] > maxMag) maxMag = suppressed[i];
    }
    var high = opts.high != null ? opts.high : maxMag * 0.25;
    var low = opts.low != null ? opts.low : high * 0.4;
    var edges = hysteresis(suppressed, grad.w, grad.h, low, high);
    return {
      edges: edges,
      magnitude: grad.magnitude,
      direction: grad.direction,
      suppressed: suppressed,
      low: low, high: high,
      w: grad.w, h: grad.h
    };
  }

  function canny(img, opts) { return cannyLite(img, opts).edges; }

  function edgeDensity(edgeImg) {
    var gray = toGray(edgeImg);
    return countNonZero(gray) / Math.max(1, gray.data.length);
  }

  /* ============================================================
   * 8. 角點：Harris、FAST-lite、峰值挑選
   * ============================================================ */

  // 通用峰值挑選：response 為 Float32Array，minDistance 內只留最強
  function pickPeaks(response, w, h, opts) {
    opts = opts || {};
    var thresholdValue = opts.threshold == null ? 0 : opts.threshold;
    var minDist = opts.minDistance == null ? 5 : opts.minDistance;
    var maxCount = opts.maxCount || 500;
    var candidates = [];
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var v = response[y * w + x];
        if (v > thresholdValue) candidates.push({ x: x, y: y, score: v });
      }
    }
    candidates.sort(function (a, b) { return b.score - a.score; });
    var picked = [];
    var minDist2 = minDist * minDist;
    for (var i = 0; i < candidates.length && picked.length < maxCount; i++) {
      var cand = candidates[i];
      var ok = true;
      for (var j = 0; j < picked.length; j++) {
        var dx = cand.x - picked[j].x;
        var dy = cand.y - picked[j].y;
        if (dx * dx + dy * dy < minDist2) { ok = false; break; }
      }
      if (ok) picked.push(cand);
    }
    return picked;
  }

  // Harris 角點：結構張量 M=[[Ixx,Ixy],[Ixy,Iyy]]，R=det-k*trace^2
  function harrisResponse(img, opts) {
    opts = opts || {};
    var k = opts.k == null ? 0.04 : opts.k;
    var sigma = opts.sigma == null ? 1.5 : opts.sigma;
    var blurred = gaussianBlur(img, sigma);
    var grad = gradient(blurred, 'sobel');
    var w = grad.w, h = grad.h;
    var ixx = { w: w, h: h, channels: 1, data: new Float32Array(w * h) };
    var iyy = { w: w, h: h, channels: 1, data: new Float32Array(w * h) };
    var ixy = { w: w, h: h, channels: 1, data: new Float32Array(w * h) };
    for (var i = 0; i < w * h; i++) {
      var gx = grad.gx.data[i], gy = grad.gy.data[i];
      ixx.data[i] = gx * gx;
      iyy.data[i] = gy * gy;
      ixy.data[i] = gx * gy;
    }
    // 張量分量再平滑（以可分離卷積處理 Float 圖：先正規化縮放避免溢位顯示問題，
    // 此處直接用 box 近似：對 Float 資料做 3x3 平均）
    function smoothFloat(src) {
      var dst = new Float32Array(w * h);
      for (var y = 0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          var acc = 0, cnt = 0;
          for (var dy = -1; dy <= 1; dy++) {
            for (var dx = -1; dx <= 1; dx++) {
              var nx = clamp(x + dx, 0, w - 1);
              var ny = clamp(y + dy, 0, h - 1);
              acc += src[ny * w + nx];
              cnt++;
            }
          }
          dst[y * w + x] = acc / cnt;
        }
      }
      return dst;
    }
    var sxx = smoothFloat(ixx.data);
    var syy = smoothFloat(iyy.data);
    var sxy = smoothFloat(ixy.data);
    var response = new Float32Array(w * h);
    var maxR = 0;
    for (var j = 0; j < w * h; j++) {
      var det = sxx[j] * syy[j] - sxy[j] * sxy[j];
      var trace = sxx[j] + syy[j];
      var r = det - k * trace * trace;
      response[j] = r;
      if (r > maxR) maxR = r;
    }
    return { response: response, maxResponse: maxR, w: w, h: h };
  }

  function harrisCorners(img, opts) {
    opts = opts || {};
    var result = harrisResponse(img, opts);
    var rel = opts.relativeThreshold == null ? 0.01 : opts.relativeThreshold;
    var thr = opts.threshold != null ? opts.threshold : result.maxResponse * rel;
    return pickPeaks(result.response, result.w, result.h, {
      threshold: thr,
      minDistance: opts.minDistance == null ? 6 : opts.minDistance,
      maxCount: opts.maxCount || 200
    });
  }

  // FAST-lite 示意：半徑 3 圓周 16 點，連續 N 點皆亮/皆暗即角點
  var FAST_CIRCLE = [
    [0, -3], [1, -3], [2, -2], [3, -1], [3, 0], [3, 1], [2, 2], [1, 3],
    [0, 3], [-1, 3], [-2, 2], [-3, 1], [-3, 0], [-3, -1], [-2, -2], [-1, -3]
  ];

  function fastCorners(img, opts) {
    opts = opts || {};
    var gray = toGray(img);
    var t = opts.threshold == null ? 20 : opts.threshold;
    var need = opts.consecutive == null ? 9 : opts.consecutive;
    var response = new Float32Array(gray.w * gray.h);
    for (var y = 3; y < gray.h - 3; y++) {
      for (var x = 3; x < gray.w - 3; x++) {
        var center = gray.data[y * gray.w + x];
        var states = [];
        for (var i = 0; i < 16; i++) {
          var v = gray.data[(y + FAST_CIRCLE[i][1]) * gray.w + (x + FAST_CIRCLE[i][0])];
          states.push(v > center + t ? 1 : (v < center - t ? -1 : 0));
        }
        // 檢查環狀連續段（複製一倍處理跨界）
        var bestRun = 0, bestScore = 0;
        for (var sign = -1; sign <= 1; sign += 2) {
          var run = 0;
          for (var j = 0; j < 32; j++) {
            if (states[j % 16] === sign) {
              run++;
              if (run > bestRun) bestRun = run;
            } else run = 0;
          }
          if (bestRun >= need) bestScore = bestRun;
        }
        if (bestScore >= need) response[y * gray.w + x] = bestScore;
      }
    }
    return pickPeaks(response, gray.w, gray.h, {
      threshold: need - 0.5,
      minDistance: opts.minDistance == null ? 4 : opts.minDistance,
      maxCount: opts.maxCount || 300
    });
  }

  /* ============================================================
   * 9. 形態學：侵蝕 / 膨脹 / 開 / 閉 / 梯度 / 骨架化 lite
   * ============================================================ */

  function structuringElement(shape, size) {
    var s = Math.max(1, Math.round(size || 3));
    if (s % 2 === 0) s += 1;
    var half = Math.floor(s / 2);
    var points = [];
    for (var y = -half; y <= half; y++) {
      for (var x = -half; x <= half; x++) {
        var include = false;
        if (shape === 'cross') include = (x === 0 || y === 0);
        else if (shape === 'disk' || shape === 'ellipse') {
          include = (x * x + y * y) <= half * half + 0.5;
        } else if (shape === 'diamond') include = Math.abs(x) + Math.abs(y) <= half;
        else if (shape === 'hline') include = y === 0;
        else if (shape === 'vline') include = x === 0;
        else include = true; // rect
        if (include) points.push([x, y]);
      }
    }
    return points;
  }

  function erode(img, opts) {
    opts = opts || {};
    var gray = toGray(img);
    var points = opts.element || structuringElement(opts.shape || 'rect', opts.size || 3);
    var iterations = opts.iterations || 1;
    var cur = gray;
    for (var it = 0; it < iterations; it++) {
      var out = createGray(cur.w, cur.h, 0);
      for (var y = 0; y < cur.h; y++) {
        for (var x = 0; x < cur.w; x++) {
          var min = 255;
          for (var p = 0; p < points.length; p++) {
            var v = sampleGrayClamped(cur, x + points[p][0], y + points[p][1]);
            if (v < min) min = v;
          }
          out.data[y * cur.w + x] = min;
        }
      }
      cur = out;
    }
    return cur;
  }

  function dilate(img, opts) {
    opts = opts || {};
    var gray = toGray(img);
    var points = opts.element || structuringElement(opts.shape || 'rect', opts.size || 3);
    var iterations = opts.iterations || 1;
    var cur = gray;
    for (var it = 0; it < iterations; it++) {
      var out = createGray(cur.w, cur.h, 0);
      for (var y = 0; y < cur.h; y++) {
        for (var x = 0; x < cur.w; x++) {
          var max = 0;
          for (var p = 0; p < points.length; p++) {
            var v = sampleGrayClamped(cur, x + points[p][0], y + points[p][1]);
            if (v > max) max = v;
          }
          out.data[y * cur.w + x] = max;
        }
      }
      cur = out;
    }
    return cur;
  }

  function morphOpen(img, opts) {
    return dilate(erode(img, opts), opts);
  }

  function morphClose(img, opts) {
    return erode(dilate(img, opts), opts);
  }

  function morphGradient(img, opts) {
    return absDiff(dilate(img, opts), erode(img, opts));
  }

  function topHat(img, opts) {
    var gray = toGray(img);
    var opened = morphOpen(gray, opts);
    var out = createGray(gray.w, gray.h, 0);
    for (var i = 0; i < gray.data.length; i++) {
      out.data[i] = clamp255(gray.data[i] - opened.data[i]);
    }
    return out;
  }

  function blackHat(img, opts) {
    var gray = toGray(img);
    var closed = morphClose(gray, opts);
    var out = createGray(gray.w, gray.h, 0);
    for (var i = 0; i < gray.data.length; i++) {
      out.data[i] = clamp255(closed.data[i] - gray.data[i]);
    }
    return out;
  }

  // Zhang–Suen 細化（骨架化）lite：二值圖反覆剝除邊界像素
  function skeletonize(img, maxIterations) {
    var binary = threshold(img, 127);
    var w = binary.w, h = binary.h;
    var data = new Uint8Array(w * h);
    for (var i = 0; i < data.length; i++) data[i] = binary.data[i] > 0 ? 1 : 0;
    var limit = maxIterations || 200;
    function neighbours(x, y) {
      return [
        data[(y - 1) * w + x], data[(y - 1) * w + x + 1],
        data[y * w + x + 1], data[(y + 1) * w + x + 1],
        data[(y + 1) * w + x], data[(y + 1) * w + x - 1],
        data[y * w + x - 1], data[(y - 1) * w + x - 1]
      ]; // P2..P9 順時針
    }
    for (var iter = 0; iter < limit; iter++) {
      var changed = false;
      for (var step = 0; step < 2; step++) {
        var toRemove = [];
        for (var y = 1; y < h - 1; y++) {
          for (var x = 1; x < w - 1; x++) {
            if (!data[y * w + x]) continue;
            var p = neighbours(x, y);
            var sum = 0;
            for (var a = 0; a < 8; a++) sum += p[a];
            if (sum < 2 || sum > 6) continue;
            var transitions = 0;
            for (var b = 0; b < 8; b++) {
              if (p[b] === 0 && p[(b + 1) % 8] === 1) transitions++;
            }
            if (transitions !== 1) continue;
            var cond1, cond2;
            if (step === 0) {
              cond1 = p[0] * p[2] * p[4];
              cond2 = p[2] * p[4] * p[6];
            } else {
              cond1 = p[0] * p[2] * p[6];
              cond2 = p[0] * p[4] * p[6];
            }
            if (cond1 === 0 && cond2 === 0) toRemove.push(y * w + x);
          }
        }
        if (toRemove.length) changed = true;
        for (var r = 0; r < toRemove.length; r++) data[toRemove[r]] = 0;
      }
      if (!changed) break;
    }
    var out = createGray(w, h, 0);
    for (var j = 0; j < data.length; j++) out.data[j] = data[j] ? 255 : 0;
    return out;
  }

  // 距離轉換 lite：兩遍 chamfer 近似（到最近背景像素的距離）
  function distanceTransform(img) {
    var binary = threshold(img, 127);
    var w = binary.w, h = binary.h;
    var dist = new Float32Array(w * h);
    var INF = 1e9;
    for (var i = 0; i < dist.length; i++) dist[i] = binary.data[i] > 0 ? INF : 0;
    var d1 = 1, d2 = Math.SQRT2;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var idx0 = y * w + x;
        if (dist[idx0] === 0) continue;
        var best = dist[idx0];
        if (x > 0) best = Math.min(best, dist[idx0 - 1] + d1);
        if (y > 0) best = Math.min(best, dist[idx0 - w] + d1);
        if (x > 0 && y > 0) best = Math.min(best, dist[idx0 - w - 1] + d2);
        if (x < w - 1 && y > 0) best = Math.min(best, dist[idx0 - w + 1] + d2);
        dist[idx0] = best;
      }
    }
    for (var yy = h - 1; yy >= 0; yy--) {
      for (var xx = w - 1; xx >= 0; xx--) {
        var id2 = yy * w + xx;
        if (dist[id2] === 0) continue;
        var best2 = dist[id2];
        if (xx < w - 1) best2 = Math.min(best2, dist[id2 + 1] + d1);
        if (yy < h - 1) best2 = Math.min(best2, dist[id2 + w] + d1);
        if (xx < w - 1 && yy < h - 1) best2 = Math.min(best2, dist[id2 + w + 1] + d2);
        if (xx > 0 && yy < h - 1) best2 = Math.min(best2, dist[id2 + w - 1] + d2);
        dist[id2] = best2;
      }
    }
    var maxD = 0;
    for (var k = 0; k < dist.length; k++) if (dist[k] > maxD && dist[k] < INF) maxD = dist[k];
    var image = createGray(w, h, 0);
    for (var m = 0; m < dist.length; m++) {
      image.data[m] = maxD > 0 ? clamp255((dist[m] / maxD) * 255) : 0;
    }
    return { distance: dist, maxDistance: maxD, image: image, w: w, h: h };
  }

  /* ============================================================
   * 10. 連通元件標記、blob 統計、輪廓追蹤 lite
   * ============================================================ */

  // connectivity: 4 或 8；前景定義 value > thresholdValue（預設 127）
  function connectedComponents(img, opts) {
    opts = opts || {};
    var gray = toGray(img);
    var w = gray.w, h = gray.h;
    var thr = opts.threshold == null ? 127 : opts.threshold;
    var connectivity = opts.connectivity === 4 ? 4 : 8;
    var labels = new Int32Array(w * h);
    var parent = [0]; // union-find，標籤從 1 起
    function find(a) {
      var root = a;
      while (parent[root] !== root) root = parent[root];
      while (parent[a] !== root) { var nxt = parent[a]; parent[a] = root; a = nxt; }
      return root;
    }
    function union(a, b) {
      var ra = find(a), rb = find(b);
      if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
    }
    function isFg(x, y) { return gray.data[y * w + x] > thr; }
    // 第一遍：掃描並合併已標記鄰居
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        if (!isFg(x, y)) continue;
        var neighbourLabels = [];
        var dirs = connectivity === 8
          ? [[-1, -1], [0, -1], [1, -1], [-1, 0]]
          : [[0, -1], [-1, 0]];
        for (var d = 0; d < dirs.length; d++) {
          var nx = x + dirs[d][0], ny = y + dirs[d][1];
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          var lab = labels[ny * w + nx];
          if (lab > 0) neighbourLabels.push(lab);
        }
        if (!neighbourLabels.length) {
          parent.push(parent.length);
          labels[y * w + x] = parent.length - 1;
        } else {
          var minLab = Math.min.apply(null, neighbourLabels);
          labels[y * w + x] = minLab;
          for (var u = 0; u < neighbourLabels.length; u++) union(minLab, neighbourLabels[u]);
        }
      }
    }
    // 第二遍：壓縮標籤為連續編號並統計
    var remap = {};
    var blobs = [];
    for (var yy = 0; yy < h; yy++) {
      for (var xx = 0; xx < w; xx++) {
        var i = yy * w + xx;
        if (!labels[i]) continue;
        var root = find(labels[i]);
        if (remap[root] == null) {
          remap[root] = blobs.length + 1;
          blobs.push({
            id: blobs.length + 1, area: 0,
            sumX: 0, sumY: 0, sumValue: 0,
            minX: xx, maxX: xx, minY: yy, maxY: yy,
            pixels: opts.collectPixels ? [] : null
          });
        }
        var id = remap[root];
        labels[i] = id;
        var blob = blobs[id - 1];
        blob.area++;
        blob.sumX += xx;
        blob.sumY += yy;
        blob.sumValue += gray.data[i];
        if (xx < blob.minX) blob.minX = xx;
        if (xx > blob.maxX) blob.maxX = xx;
        if (yy < blob.minY) blob.minY = yy;
        if (yy > blob.maxY) blob.maxY = yy;
        if (blob.pixels) blob.pixels.push([xx, yy]);
      }
    }
    for (var b = 0; b < blobs.length; b++) {
      var bl = blobs[b];
      bl.centroid = { x: bl.sumX / bl.area, y: bl.sumY / bl.area };
      bl.bbox = {
        x: bl.minX, y: bl.minY,
        w: bl.maxX - bl.minX + 1, h: bl.maxY - bl.minY + 1
      };
      bl.meanValue = bl.sumValue / bl.area;
      bl.extent = bl.area / (bl.bbox.w * bl.bbox.h);
      bl.aspectRatio = bl.bbox.w / bl.bbox.h;
      delete bl.sumX; delete bl.sumY; delete bl.sumValue;
      delete bl.minX; delete bl.maxX; delete bl.minY; delete bl.maxY;
    }
    var minArea = opts.minArea || 1;
    var filtered = blobs.filter(function (bl2) { return bl2.area >= minArea; });
    return {
      labels: labels, count: blobs.length,
      blobs: filtered, allBlobs: blobs, w: w, h: h
    };
  }

  function filterBlobs(blobs, criteria) {
    criteria = criteria || {};
    return blobs.filter(function (b) {
      if (criteria.minArea != null && b.area < criteria.minArea) return false;
      if (criteria.maxArea != null && b.area > criteria.maxArea) return false;
      if (criteria.minWidth != null && b.bbox.w < criteria.minWidth) return false;
      if (criteria.maxWidth != null && b.bbox.w > criteria.maxWidth) return false;
      if (criteria.minHeight != null && b.bbox.h < criteria.minHeight) return false;
      if (criteria.maxHeight != null && b.bbox.h > criteria.maxHeight) return false;
      if (criteria.minExtent != null && b.extent < criteria.minExtent) return false;
      if (criteria.maxAspect != null && b.aspectRatio > criteria.maxAspect) return false;
      if (criteria.minAspect != null && b.aspectRatio < criteria.minAspect) return false;
      return true;
    });
  }

  // 把標籤圖著色（種子決定顏色，方便 demo 檢視）
  function colorizeLabels(cc, seed) {
    var rng = makeRng(seed == null ? 42 : seed);
    var palette = [[0, 0, 0]];
    for (var i = 0; i < cc.count; i++) {
      palette.push([
        60 + Math.floor(rng() * 196),
        60 + Math.floor(rng() * 196),
        60 + Math.floor(rng() * 196)
      ]);
    }
    var out = createRGBA(cc.w, cc.h, 0, 0, 0, 255);
    for (var p = 0; p < cc.labels.length; p++) {
      var col = palette[cc.labels[p]] || [0, 0, 0];
      out.data[p * 4] = col[0];
      out.data[p * 4 + 1] = col[1];
      out.data[p * 4 + 2] = col[2];
    }
    return out;
  }

  // Moore 邊界追蹤 lite：追單一連通元件的外輪廓（labels 圖 + 目標 id）
  function traceContour(labels, w, h, targetId, start) {
    var dirs = [
      [1, 0], [1, 1], [0, 1], [-1, 1],
      [-1, 0], [-1, -1], [0, -1], [1, -1]
    ]; // 順時針（y 向下）
    function isTarget(x, y) {
      return x >= 0 && y >= 0 && x < w && y < h && labels[y * w + x] === targetId;
    }
    var sx = start.x, sy = start.y;
    var contour = [{ x: sx, y: sy }];
    var cx = sx, cy = sy;
    var backDir = 4; // 假設由左方進入
    var guard = w * h * 4 + 16;
    while (guard-- > 0) {
      var found = false;
      // 從回溯方向的下一個方向開始順時針搜尋
      for (var step = 1; step <= 8; step++) {
        var dir = (backDir + step) % 8;
        var nx = cx + dirs[dir][0];
        var ny = cy + dirs[dir][1];
        if (isTarget(nx, ny)) {
          if (nx === sx && ny === sy && contour.length > 2) {
            return contour;
          }
          contour.push({ x: nx, y: ny });
          backDir = (dir + 4) % 8;
          cx = nx; cy = ny;
          found = true;
          break;
        }
      }
      if (!found) break; // 孤立像素
    }
    return contour;
  }

  function findContours(img, opts) {
    opts = opts || {};
    var cc = connectedComponents(img, opts);
    var contours = [];
    for (var b = 0; b < cc.allBlobs.length; b++) {
      var blob = cc.allBlobs[b];
      if (blob.area < (opts.minArea || 1)) continue;
      // 找該 blob 最上列最左像素作為追蹤起點
      var start = null;
      for (var y = blob.bbox.y; y < blob.bbox.y + blob.bbox.h && !start; y++) {
        for (var x = blob.bbox.x; x < blob.bbox.x + blob.bbox.w; x++) {
          if (cc.labels[y * cc.w + x] === blob.id) { start = { x: x, y: y }; break; }
        }
      }
      if (!start) continue;
      var points = traceContour(cc.labels, cc.w, cc.h, blob.id, start);
      contours.push({
        id: blob.id, points: points, blob: blob,
        area: polygonArea(points),
        perimeter: polygonPerimeter(points),
        bbox: blob.bbox, centroid: blob.centroid
      });
    }
    return contours;
  }

  function polygonArea(points) {
    if (!points || points.length < 3) return 0;
    var sum = 0;
    for (var i = 0; i < points.length; i++) {
      var a = points[i];
      var b = points[(i + 1) % points.length];
      sum += a.x * b.y - b.x * a.y;
    }
    return Math.abs(sum) / 2;
  }

  function polygonPerimeter(points) {
    if (!points || points.length < 2) return 0;
    var sum = 0;
    for (var i = 0; i < points.length; i++) {
      var a = points[i];
      var b = points[(i + 1) % points.length];
      sum += Math.sqrt((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y));
    }
    return sum;
  }

  // Douglas–Peucker 輪廓簡化 lite（封閉輪廓先拆成兩條鏈）
  function approxPolygon(points, epsilon) {
    if (!points || points.length < 3) return points ? points.slice() : [];
    var eps = epsilon == null ? 2 : epsilon;
    function distToLine(p, a, b) {
      var dx = b.x - a.x, dy = b.y - a.y;
      var len = Math.sqrt(dx * dx + dy * dy);
      if (len === 0) return Math.sqrt((p.x - a.x) * (p.x - a.x) + (p.y - a.y) * (p.y - a.y));
      return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len;
    }
    function simplify(chain) {
      if (chain.length < 3) return chain;
      var maxDist = 0, maxIdx = 0;
      for (var i = 1; i < chain.length - 1; i++) {
        var d = distToLine(chain[i], chain[0], chain[chain.length - 1]);
        if (d > maxDist) { maxDist = d; maxIdx = i; }
      }
      if (maxDist <= eps) return [chain[0], chain[chain.length - 1]];
      var left = simplify(chain.slice(0, maxIdx + 1));
      var right = simplify(chain.slice(maxIdx));
      return left.slice(0, -1).concat(right);
    }
    // 找離起點最遠的點作為第二錨點
    var farIdx = 0, farDist = -1;
    for (var i = 0; i < points.length; i++) {
      var dx = points[i].x - points[0].x;
      var dy = points[i].y - points[0].y;
      var d2 = dx * dx + dy * dy;
      if (d2 > farDist) { farDist = d2; farIdx = i; }
    }
    var chainA = points.slice(0, farIdx + 1);
    var chainB = points.slice(farIdx).concat([points[0]]);
    var simpA = simplify(chainA);
    var simpB = simplify(chainB);
    return simpA.slice(0, -1).concat(simpB.slice(0, -1));
  }

  // 影像矩與 Hu 矩 lite（形狀描述子，示意）
  function imageMoments(img, opts) {
    opts = opts || {};
    var gray = toGray(img);
    var binary = opts.binary !== false;
    var thr = opts.threshold == null ? 127 : opts.threshold;
    var m00 = 0, m10 = 0, m01 = 0;
    for (var y = 0; y < gray.h; y++) {
      for (var x = 0; x < gray.w; x++) {
        var v = binary ? (gray.data[y * gray.w + x] > thr ? 1 : 0) : gray.data[y * gray.w + x] / 255;
        m00 += v; m10 += x * v; m01 += y * v;
      }
    }
    if (m00 === 0) return { m00: 0, centroid: { x: 0, y: 0 }, hu: [0, 0, 0, 0, 0, 0, 0] };
    var cx = m10 / m00, cy = m01 / m00;
    var mu = { '20': 0, '02': 0, '11': 0, '30': 0, '03': 0, '21': 0, '12': 0 };
    for (var yy = 0; yy < gray.h; yy++) {
      for (var xx = 0; xx < gray.w; xx++) {
        var vv = binary ? (gray.data[yy * gray.w + xx] > thr ? 1 : 0) : gray.data[yy * gray.w + xx] / 255;
        if (!vv) continue;
        var dx = xx - cx, dy = yy - cy;
        mu['20'] += dx * dx * vv;
        mu['02'] += dy * dy * vv;
        mu['11'] += dx * dy * vv;
        mu['30'] += dx * dx * dx * vv;
        mu['03'] += dy * dy * dy * vv;
        mu['21'] += dx * dx * dy * vv;
        mu['12'] += dx * dy * dy * vv;
      }
    }
    function eta(p, q) {
      return mu[String(p) + String(q)] / Math.pow(m00, 1 + (p + q) / 2);
    }
    var e20 = eta(2, 0), e02 = eta(0, 2), e11 = eta(1, 1);
    var e30 = eta(3, 0), e03 = eta(0, 3), e21 = eta(2, 1), e12 = eta(1, 2);
    var hu = [
      e20 + e02,
      (e20 - e02) * (e20 - e02) + 4 * e11 * e11,
      Math.pow(e30 - 3 * e12, 2) + Math.pow(3 * e21 - e03, 2),
      Math.pow(e30 + e12, 2) + Math.pow(e21 + e03, 2),
      (e30 - 3 * e12) * (e30 + e12) * (Math.pow(e30 + e12, 2) - 3 * Math.pow(e21 + e03, 2)) +
        (3 * e21 - e03) * (e21 + e03) * (3 * Math.pow(e30 + e12, 2) - Math.pow(e21 + e03, 2)),
      (e20 - e02) * (Math.pow(e30 + e12, 2) - Math.pow(e21 + e03, 2)) +
        4 * e11 * (e30 + e12) * (e21 + e03),
      (3 * e21 - e03) * (e30 + e12) * (Math.pow(e30 + e12, 2) - 3 * Math.pow(e21 + e03, 2)) -
        (e30 - 3 * e12) * (e21 + e03) * (3 * Math.pow(e30 + e12, 2) - Math.pow(e21 + e03, 2))
    ];
    return { m00: m00, centroid: { x: cx, y: cy }, central: mu, hu: hu };
  }

  /* ============================================================
   * 11. Hough 轉換：直線與圓（lite）
   * ============================================================ */

  // 直線 Hough：rho = x*cos(theta) + y*sin(theta)，theta 0..180 度
  function houghLines(edgeImg, opts) {
    opts = opts || {};
    var gray = toGray(edgeImg);
    var thetaStep = opts.thetaStep == null ? 1 : opts.thetaStep; // 度
    var rhoStep = opts.rhoStep == null ? 1 : opts.rhoStep;
    var numTheta = Math.round(180 / thetaStep);
    var diag = Math.ceil(Math.sqrt(gray.w * gray.w + gray.h * gray.h));
    var numRho = Math.floor((2 * diag) / rhoStep) + 1;
    var accumulator = new Int32Array(numTheta * numRho);
    var cosTable = new Float64Array(numTheta);
    var sinTable = new Float64Array(numTheta);
    for (var t = 0; t < numTheta; t++) {
      var rad = (t * thetaStep * Math.PI) / 180;
      cosTable[t] = Math.cos(rad);
      sinTable[t] = Math.sin(rad);
    }
    var edgeThreshold = opts.edgeThreshold == null ? 127 : opts.edgeThreshold;
    var edgeCount = 0;
    for (var y = 0; y < gray.h; y++) {
      for (var x = 0; x < gray.w; x++) {
        if (gray.data[y * gray.w + x] <= edgeThreshold) continue;
        edgeCount++;
        for (var ti = 0; ti < numTheta; ti++) {
          var rho = x * cosTable[ti] + y * sinTable[ti];
          var rhoIdx = Math.round((rho + diag) / rhoStep);
          if (rhoIdx >= 0 && rhoIdx < numRho) accumulator[ti * numRho + rhoIdx]++;
        }
      }
    }
    // 峰值挑選：票數排序 + (theta,rho) 鄰域抑制
    var minVotes = opts.minVotes == null ? Math.max(10, edgeCount * 0.15) : opts.minVotes;
    var maxLines = opts.maxLines || 10;
    var suppressTheta = opts.suppressTheta == null ? 8 : opts.suppressTheta;
    var suppressRho = opts.suppressRho == null ? 8 : opts.suppressRho;
    var candidates = [];
    for (var tt = 0; tt < numTheta; tt++) {
      for (var rr = 0; rr < numRho; rr++) {
        var votes = accumulator[tt * numRho + rr];
        if (votes >= minVotes) candidates.push({ thetaIdx: tt, rhoIdx: rr, votes: votes });
      }
    }
    candidates.sort(function (a, b) { return b.votes - a.votes; });
    var lines = [];
    for (var ci = 0; ci < candidates.length && lines.length < maxLines; ci++) {
      var cand = candidates[ci];
      var suppressed = false;
      for (var li = 0; li < lines.length; li++) {
        var dTheta = Math.abs(cand.thetaIdx - lines[li].thetaIdx);
        dTheta = Math.min(dTheta, numTheta - dTheta);
        var dRho = Math.abs(cand.rhoIdx - lines[li].rhoIdx);
        // theta 跨 0/180 時 rho 符號翻轉，近似以大 dRho 視為不同線
        if (dTheta <= suppressTheta / thetaStep && dRho <= suppressRho / rhoStep) {
          suppressed = true;
          break;
        }
      }
      if (suppressed) continue;
      var thetaDeg = cand.thetaIdx * thetaStep;
      var thetaRad = (thetaDeg * Math.PI) / 180;
      var rhoVal = cand.rhoIdx * rhoStep - diag;
      var cosT = Math.cos(thetaRad), sinT = Math.sin(thetaRad);
      var x0 = rhoVal * cosT, y0 = rhoVal * sinT;
      // 線方向向量 (-sin, cos)，端點延伸到影像對角長
      var extent = diag;
      lines.push({
        rho: rhoVal,
        theta: thetaRad,
        thetaDeg: thetaDeg,
        // 直線本身與 x 軸夾角（法線角 + 90，取 0..180）
        angleDeg: (thetaDeg + 90) % 180,
        votes: cand.votes,
        thetaIdx: cand.thetaIdx,
        rhoIdx: cand.rhoIdx,
        x1: x0 - extent * sinT, y1: y0 + extent * cosT,
        x2: x0 + extent * sinT, y2: y0 - extent * cosT,
        point: { x: x0, y: y0 }
      });
    }
    return {
      lines: lines, accumulator: accumulator,
      numTheta: numTheta, numRho: numRho,
      thetaStep: thetaStep, rhoStep: rhoStep,
      diag: diag, edgeCount: edgeCount
    };
  }

  // 由邊緣圖自動跑 Canny-lite 再 Hough（demo 便利函式）
  function detectLines(img, opts) {
    opts = opts || {};
    var edges = opts.edges || cannyLite(img, opts.canny || {}).edges;
    var result = houghLines(edges, opts);
    result.edges = edges;
    return result;
  }

  // 圓 Hough lite 示意：邊緣點對候選圓心投票（限定半徑範圍，步進取樣）
  function houghCirclesLite(edgeImg, opts) {
    opts = opts || {};
    var gray = toGray(edgeImg);
    var minR = opts.minRadius || 10;
    var maxR = opts.maxRadius || 40;
    var radiusStep = opts.radiusStep || 4;
    var angleStep = opts.angleStep || 12; // 度
    var edgePoints = [];
    for (var y = 0; y < gray.h; y++) {
      for (var x = 0; x < gray.w; x++) {
        if (gray.data[y * gray.w + x] > 127) edgePoints.push([x, y]);
      }
    }
    var radii = [];
    for (var r = minR; r <= maxR; r += radiusStep) radii.push(r);
    var candidates = [];
    for (var ri = 0; ri < radii.length; ri++) {
      var radius = radii[ri];
      var votes = new Int32Array(gray.w * gray.h);
      for (var pi = 0; pi < edgePoints.length; pi++) {
        var ex = edgePoints[pi][0], ey = edgePoints[pi][1];
        for (var a = 0; a < 360; a += angleStep) {
          var rad = (a * Math.PI) / 180;
          var cx = Math.round(ex + radius * Math.cos(rad));
          var cy = Math.round(ey + radius * Math.sin(rad));
          if (cx >= 0 && cy >= 0 && cx < gray.w && cy < gray.h) {
            votes[cy * gray.w + cx]++;
          }
        }
      }
      // 該半徑的局部峰值（3x3 最大且票數達圓周取樣的一定比例）
      var expected = (2 * Math.PI * radius) / Math.max(1, angleStep * radius * Math.PI / 180);
      var minVotes = opts.minVotes || Math.max(8, expected * 0.35);
      for (var yy = 1; yy < gray.h - 1; yy++) {
        for (var xx = 1; xx < gray.w - 1; xx++) {
          var v = votes[yy * gray.w + xx];
          if (v < minVotes) continue;
          var isMax = true;
          for (var dy = -1; dy <= 1 && isMax; dy++) {
            for (var dx = -1; dx <= 1; dx++) {
              if (votes[(yy + dy) * gray.w + (xx + dx)] > v) { isMax = false; break; }
            }
          }
          if (isMax) candidates.push({ x: xx, y: yy, r: radius, votes: v });
        }
      }
    }
    candidates.sort(function (a, b) { return b.votes - a.votes; });
    var picked = [];
    var maxCircles = opts.maxCircles || 5;
    for (var ci = 0; ci < candidates.length && picked.length < maxCircles; ci++) {
      var cand = candidates[ci];
      var overlap = false;
      for (var pj = 0; pj < picked.length; pj++) {
        var ddx = cand.x - picked[pj].x;
        var ddy = cand.y - picked[pj].y;
        if (Math.sqrt(ddx * ddx + ddy * ddy) < Math.max(cand.r, picked[pj].r) * 0.6) {
          overlap = true;
          break;
        }
      }
      if (!overlap) picked.push(cand);
    }
    return picked;
  }

  /* ============================================================
   * 12. 模板匹配：SSD / NCC / 多尺度 lite
   * ============================================================ */

  // method: 'ssd'（越小越好）| 'ncc'（正規化互相關，越大越好，-1..1）
  // 回傳 {scores:Float32Array, w,h（分數圖尺寸）, best:{x,y,score}, method}
  function matchTemplate(img, template, opts) {
    opts = opts || {};
    var gray = toGray(img);
    var tpl = toGray(template);
    var method = opts.method || 'ncc';
    if (tpl.w > gray.w || tpl.h > gray.h) {
      throw new Error('CV: 模板不可大於影像');
    }
    var outW = gray.w - tpl.w + 1;
    var outH = gray.h - tpl.h + 1;
    var scores = new Float32Array(outW * outH);
    // 模板統計（NCC 用）
    var tplMean = 0;
    for (var i = 0; i < tpl.data.length; i++) tplMean += tpl.data[i];
    tplMean /= tpl.data.length;
    var tplVar = 0;
    for (var j = 0; j < tpl.data.length; j++) {
      var dv = tpl.data[j] - tplMean;
      tplVar += dv * dv;
    }
    var tplStd = Math.sqrt(tplVar);
    var integral = integralImage(gray);
    var integralSq = null;
    if (method === 'ncc') {
      var squared = createGray(gray.w, gray.h, 0);
      // 平方值超出 255，改用 Float 圖手算積分
      var sqData = new Float64Array((gray.w + 1) * (gray.h + 1));
      var stride = gray.w + 1;
      for (var sy = 0; sy < gray.h; sy++) {
        var rowSum = 0;
        for (var sx = 0; sx < gray.w; sx++) {
          var val = gray.data[sy * gray.w + sx];
          rowSum += val * val;
          sqData[(sy + 1) * stride + (sx + 1)] = sqData[sy * stride + (sx + 1)] + rowSum;
        }
      }
      integralSq = { w: gray.w, h: gray.h, stride: stride, data: sqData };
      void squared;
    }
    var best = null;
    for (var y = 0; y < outH; y++) {
      for (var x = 0; x < outW; x++) {
        var score;
        if (method === 'ssd' || method === 'sad') {
          var acc = 0;
          for (var ty = 0; ty < tpl.h; ty++) {
            var rowBase = (y + ty) * gray.w + x;
            var tplBase = ty * tpl.w;
            for (var tx = 0; tx < tpl.w; tx++) {
              var diff = gray.data[rowBase + tx] - tpl.data[tplBase + tx];
              acc += method === 'ssd' ? diff * diff : Math.abs(diff);
            }
          }
          score = acc / tpl.data.length;
          if (!best || score < best.score) best = { x: x, y: y, score: score };
        } else {
          var patchSum = rectSum(integral, x, y, tpl.w, tpl.h);
          var patchMean = patchSum / tpl.data.length;
          var patchSqSum = rectSum(integralSq, x, y, tpl.w, tpl.h);
          var patchVar = patchSqSum - tpl.data.length * patchMean * patchMean;
          var patchStd = Math.sqrt(Math.max(0, patchVar));
          var cross = 0;
          for (var ty2 = 0; ty2 < tpl.h; ty2++) {
            var rb = (y + ty2) * gray.w + x;
            var tb = ty2 * tpl.w;
            for (var tx2 = 0; tx2 < tpl.w; tx2++) {
              cross += (gray.data[rb + tx2] - patchMean) * (tpl.data[tb + tx2] - tplMean);
            }
          }
          var denom = patchStd * tplStd;
          score = denom > 0 ? cross / denom : 0;
          if (!best || score > best.score) best = { x: x, y: y, score: score };
        }
        scores[y * outW + x] = score;
      }
    }
    if (best) {
      best.center = { x: best.x + tpl.w / 2, y: best.y + tpl.h / 2 };
      best.w = tpl.w;
      best.h = tpl.h;
    }
    return { scores: scores, w: outW, h: outH, best: best, method: method };
  }

  // 多尺度模板匹配 lite：在多個縮放比例下各跑一次，取最佳（示意）
  function matchTemplateMultiScale(img, template, scales, opts) {
    opts = opts || {};
    var scaleList = scales && scales.length ? scales : [0.5, 0.75, 1, 1.25, 1.5];
    var results = [];
    var bestOverall = null;
    for (var i = 0; i < scaleList.length; i++) {
      var scale = scaleList[i];
      var tpl = scale === 1 ? template
        : resize(template, template.w * scale, template.h * scale, 'bilinear');
      if (tpl.w > img.w || tpl.h > img.h || tpl.w < 2 || tpl.h < 2) continue;
      var result = matchTemplate(img, tpl, opts);
      var entry = {
        scale: scale, best: result.best, method: result.method,
        templateW: tpl.w, templateH: tpl.h
      };
      results.push(entry);
      if (!bestOverall) bestOverall = entry;
      else if (result.method === 'ncc' && entry.best.score > bestOverall.best.score) bestOverall = entry;
      else if (result.method !== 'ncc' && entry.best.score < bestOverall.best.score) bestOverall = entry;
    }
    return { best: bestOverall, results: results };
  }

  /* ============================================================
   * 13. 特徵描述子：HOG-lite、LBP、直方圖比較
   * ============================================================ */

  // HOG-lite 示意：cell 方向直方圖（無符號梯度 0..180），block 正規化可選
  function hogDescriptor(img, opts) {
    opts = opts || {};
    var cellSize = opts.cellSize || 8;
    var bins = opts.bins || 9;
    var gray = toGray(img);
    var grad = gradient(gray, 'sobel');
    var cellsX = Math.floor(gray.w / cellSize);
    var cellsY = Math.floor(gray.h / cellSize);
    if (cellsX < 1 || cellsY < 1) throw new Error('CV: 影像小於一個 HOG cell');
    var cellHist = new Float32Array(cellsX * cellsY * bins);
    var binWidth = 180 / bins;
    for (var y = 0; y < cellsY * cellSize; y++) {
      for (var x = 0; x < cellsX * cellSize; x++) {
        var i = y * gray.w + x;
        var mag = grad.magnitude[i];
        if (mag === 0) continue;
        var angle = grad.direction[i] * 180 / Math.PI;
        if (angle < 0) angle += 180;
        if (angle >= 180) angle -= 180;
        // 線性插值分票到相鄰 bin（環狀）
        var pos = angle / binWidth - 0.5;
        var bin0 = Math.floor(pos);
        var frac = pos - bin0;
        var b0 = ((bin0 % bins) + bins) % bins;
        var b1 = (b0 + 1) % bins;
        var cellIdx = (Math.floor(y / cellSize) * cellsX + Math.floor(x / cellSize)) * bins;
        cellHist[cellIdx + b0] += mag * (1 - frac);
        cellHist[cellIdx + b1] += mag * frac;
      }
    }
    var descriptor;
    if (opts.blockNormalize !== false && cellsX >= 2 && cellsY >= 2) {
      // 2x2 cell block，L2 正規化（eps 防除零）
      var blocks = [];
      for (var by = 0; by < cellsY - 1; by++) {
        for (var bx = 0; bx < cellsX - 1; bx++) {
          var blockVec = [];
          var norm = 0;
          for (var cy = 0; cy < 2; cy++) {
            for (var cx = 0; cx < 2; cx++) {
              var base = ((by + cy) * cellsX + (bx + cx)) * bins;
              for (var b = 0; b < bins; b++) {
                blockVec.push(cellHist[base + b]);
                norm += cellHist[base + b] * cellHist[base + b];
              }
            }
          }
          norm = Math.sqrt(norm + 1e-6);
          for (var v = 0; v < blockVec.length; v++) blocks.push(blockVec[v] / norm);
        }
      }
      descriptor = new Float32Array(blocks);
    } else {
      descriptor = cellHist;
    }
    return {
      descriptor: descriptor,
      cellsX: cellsX, cellsY: cellsY,
      cellSize: cellSize, bins: bins,
      cellHistograms: cellHist
    };
  }

  function descriptorDistance(a, b) {
    var da = a.descriptor || a;
    var db = b.descriptor || b;
    var n = Math.min(da.length, db.length);
    var sum = 0;
    for (var i = 0; i < n; i++) {
      var d = da[i] - db[i];
      sum += d * d;
    }
    return Math.sqrt(sum);
  }

  function cosineSimilarity(a, b) {
    var da = a.descriptor || a;
    var db = b.descriptor || b;
    var n = Math.min(da.length, db.length);
    var dot = 0, na = 0, nb = 0;
    for (var i = 0; i < n; i++) {
      dot += da[i] * db[i];
      na += da[i] * da[i];
      nb += db[i] * db[i];
    }
    var denom = Math.sqrt(na) * Math.sqrt(nb);
    return denom > 0 ? dot / denom : 0;
  }

  // LBP：8 鄰居二值碼（鄰居 >= 中心記 1），回傳碼圖
  function lbpImage(img) {
    var gray = toGray(img);
    var out = createGray(gray.w, gray.h, 0);
    var offsets = [
      [-1, -1], [0, -1], [1, -1], [1, 0],
      [1, 1], [0, 1], [-1, 1], [-1, 0]
    ];
    for (var y = 1; y < gray.h - 1; y++) {
      for (var x = 1; x < gray.w - 1; x++) {
        var center = gray.data[y * gray.w + x];
        var code = 0;
        for (var i = 0; i < 8; i++) {
          var v = gray.data[(y + offsets[i][1]) * gray.w + (x + offsets[i][0])];
          if (v >= center) code |= (1 << i);
        }
        out.data[y * gray.w + x] = code;
      }
    }
    return out;
  }

  function lbpHistogram(img, opts) {
    opts = opts || {};
    var lbp = lbpImage(img);
    var hist = new Array(256).fill(0);
    for (var y = 1; y < lbp.h - 1; y++) {
      for (var x = 1; x < lbp.w - 1; x++) hist[lbp.data[y * lbp.w + x]]++;
    }
    if (opts.normalize !== false) {
      var total = 0;
      for (var i = 0; i < 256; i++) total += hist[i];
      if (total > 0) for (var j = 0; j < 256; j++) hist[j] /= total;
    }
    return hist;
  }

  // 直方圖比較：method 'chisquare'|'intersection'|'correlation'|'bhattacharyya'
  function compareHistograms(h1, h2, method) {
    var n = Math.min(h1.length, h2.length);
    var i;
    if (method === 'intersection') {
      var inter = 0;
      for (i = 0; i < n; i++) inter += Math.min(h1[i], h2[i]);
      return inter;
    }
    if (method === 'correlation') {
      var m1 = 0, m2 = 0;
      for (i = 0; i < n; i++) { m1 += h1[i]; m2 += h2[i]; }
      m1 /= n; m2 /= n;
      var num = 0, d1 = 0, d2 = 0;
      for (i = 0; i < n; i++) {
        num += (h1[i] - m1) * (h2[i] - m2);
        d1 += (h1[i] - m1) * (h1[i] - m1);
        d2 += (h2[i] - m2) * (h2[i] - m2);
      }
      var denom = Math.sqrt(d1 * d2);
      return denom > 0 ? num / denom : 0;
    }
    if (method === 'bhattacharyya') {
      var bc = 0;
      for (i = 0; i < n; i++) bc += Math.sqrt(h1[i] * h2[i]);
      return Math.sqrt(Math.max(0, 1 - bc));
    }
    // 預設 chi-square（越小越相似）
    var chi = 0;
    for (i = 0; i < n; i++) {
      var sum = h1[i] + h2[i];
      if (sum > 0) {
        var diff = h1[i] - h2[i];
        chi += (diff * diff) / sum;
      }
    }
    return chi;
  }

  /* ============================================================
   * 14. 繪圖原語（合成場景與標註用，皆直接修改傳入影像）
   * ============================================================ */

  function drawLine(img, x0, y0, x1, y1, value, thickness) {
    var t = Math.max(1, Math.round(thickness || 1));
    var half = Math.floor(t / 2);
    var dx = x1 - x0, dy = y1 - y0;
    var steps = Math.max(Math.abs(dx), Math.abs(dy), 1);
    for (var i = 0; i <= steps; i++) {
      var x = Math.round(x0 + (dx * i) / steps);
      var y = Math.round(y0 + (dy * i) / steps);
      for (var oy = -half; oy <= half; oy++) {
        for (var ox = -half; ox <= half; ox++) {
          setPixel(img, x + ox, y + oy, value);
        }
      }
    }
    return img;
  }

  function drawRect(img, x, y, w, h, value, filled, thickness) {
    if (filled) return fillRect(img, x, y, w, h, value);
    var t = thickness || 1;
    drawLine(img, x, y, x + w - 1, y, value, t);
    drawLine(img, x, y + h - 1, x + w - 1, y + h - 1, value, t);
    drawLine(img, x, y, x, y + h - 1, value, t);
    drawLine(img, x + w - 1, y, x + w - 1, y + h - 1, value, t);
    return img;
  }

  function drawCircle(img, cx, cy, r, value, filled) {
    if (filled) {
      for (var y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
        for (var x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
          var dx = x - cx, dy = y - cy;
          if (dx * dx + dy * dy <= r * r) setPixel(img, x, y, value);
        }
      }
      return img;
    }
    var steps = Math.max(16, Math.ceil(2 * Math.PI * r));
    for (var i = 0; i < steps; i++) {
      var angle = (i / steps) * 2 * Math.PI;
      setPixel(img, Math.round(cx + r * Math.cos(angle)),
        Math.round(cy + r * Math.sin(angle)), value);
    }
    return img;
  }

  function drawEllipse(img, cx, cy, rx, ry, value, filled) {
    if (filled) {
      for (var y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
        for (var x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
          var nx = (x - cx) / rx, ny = (y - cy) / ry;
          if (nx * nx + ny * ny <= 1) setPixel(img, x, y, value);
        }
      }
      return img;
    }
    var steps = Math.max(24, Math.ceil(2 * Math.PI * Math.max(rx, ry)));
    for (var i = 0; i < steps; i++) {
      var angle = (i / steps) * 2 * Math.PI;
      setPixel(img, Math.round(cx + rx * Math.cos(angle)),
        Math.round(cy + ry * Math.sin(angle)), value);
    }
    return img;
  }

  function drawTriangle(img, p1, p2, p3, value, filled) {
    if (!filled) {
      drawLine(img, p1.x, p1.y, p2.x, p2.y, value);
      drawLine(img, p2.x, p2.y, p3.x, p3.y, value);
      drawLine(img, p3.x, p3.y, p1.x, p1.y, value);
      return img;
    }
    var minX = Math.floor(Math.min(p1.x, p2.x, p3.x));
    var maxX = Math.ceil(Math.max(p1.x, p2.x, p3.x));
    var minY = Math.floor(Math.min(p1.y, p2.y, p3.y));
    var maxY = Math.ceil(Math.max(p1.y, p2.y, p3.y));
    function edge(ax, ay, bx, by, px, py) {
      return (px - ax) * (by - ay) - (py - ay) * (bx - ax);
    }
    var area = edge(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
    if (area === 0) return img;
    for (var y = minY; y <= maxY; y++) {
      for (var x = minX; x <= maxX; x++) {
        var w0 = edge(p2.x, p2.y, p3.x, p3.y, x, y) / area;
        var w1 = edge(p3.x, p3.y, p1.x, p1.y, x, y) / area;
        var w2 = edge(p1.x, p1.y, p2.x, p2.y, x, y) / area;
        if (w0 >= 0 && w1 >= 0 && w2 >= 0) setPixel(img, x, y, value);
      }
    }
    return img;
  }

  function floodFill(img, startX, startY, value, tolerance) {
    var gray = toGray(img);
    var tol = tolerance || 0;
    if (!inBounds(gray, startX, startY)) return clone(img);
    var target = gray.data[startY * gray.w + startX];
    var out = clone(img);
    var visited = new Uint8Array(gray.w * gray.h);
    var stack = [[startX, startY]];
    var filledCount = 0;
    while (stack.length) {
      var cur = stack.pop();
      var x = cur[0], y = cur[1];
      if (!inBounds(gray, x, y)) continue;
      var i = y * gray.w + x;
      if (visited[i]) continue;
      if (Math.abs(gray.data[i] - target) > tol) continue;
      visited[i] = 1;
      setPixel(out, x, y, value);
      filledCount++;
      stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }
    out.filledCount = filledCount;
    return out;
  }

  /* ============================================================
   * 15. OCR-lite 示意：5x7 筆畫字型、文字渲染、分割、辨識
   *     僅辨識本模組渲染（或近似）的印刷體大寫英數，非通用 OCR。
   * ============================================================ */

  var FONT_5X7 = {
    '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
    '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
    '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
    '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
    '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
    '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
    '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
    '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
    '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
    '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
    'A': ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
    'B': ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
    'C': ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
    'D': ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
    'E': ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
    'F': ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
    'G': ['01110', '10001', '10000', '10111', '10001', '10001', '01111'],
    'H': ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
    'I': ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
    'J': ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
    'K': ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
    'L': ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
    'M': ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
    'N': ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
    'O': ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
    'P': ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
    'Q': ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
    'R': ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
    'S': ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
    'T': ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
    'U': ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
    'V': ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
    'W': ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
    'X': ['10001', '01010', '00100', '00100', '00100', '01010', '10001'],
    'Y': ['10001', '01010', '00100', '00100', '00100', '00100', '00100'],
    'Z': ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
    '-': ['00000', '00000', '00000', '01110', '00000', '00000', '00000'],
    '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
    ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
    '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
    '+': ['00000', '00100', '00100', '01110', '00100', '00100', '00000'],
    '=': ['00000', '00000', '01110', '00000', '01110', '00000', '00000'],
    '?': ['01110', '10001', '00001', '00010', '00100', '00000', '00100'],
    ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000']
  };

  function glyphFor(ch) {
    var key = String(ch).toUpperCase();
    return FONT_5X7[key] || FONT_5X7['?'];
  }

  function measureText(text, scale, spacing) {
    var s = scale || 2;
    var lines = String(text).split('\n');
    var maxLen = 0;
    for (var i = 0; i < lines.length; i++) maxLen = Math.max(maxLen, lines[i].length);
    var charAdvance = 5 * s + (spacing == null ? s : spacing);
    return {
      w: maxLen === 0 ? 0 : maxLen * charAdvance - (spacing == null ? s : spacing),
      h: lines.length * 7 * s + (lines.length - 1) * 2 * s,
      lines: lines.length
    };
  }

  // 渲染文字為灰階影像（預設白底黑字）；opts: scale/fg/bg/padding/spacing
  function renderText(text, opts) {
    opts = opts || {};
    var scale = Math.max(1, Math.round(opts.scale || 3));
    var fg = opts.fg == null ? 0 : opts.fg;
    var bg = opts.bg == null ? 255 : opts.bg;
    var padding = opts.padding == null ? scale * 2 : opts.padding;
    var spacing = opts.spacing == null ? scale : opts.spacing;
    var lineSpacing = opts.lineSpacing == null ? scale * 2 : opts.lineSpacing;
    var lines = String(text).split('\n');
    var size = measureText(text, scale, spacing);
    var w = size.w + padding * 2;
    var h = lines.length * 7 * scale + (lines.length - 1) * lineSpacing + padding * 2;
    var img = createGray(Math.max(1, w), Math.max(1, h), bg);
    for (var li = 0; li < lines.length; li++) {
      var line = lines[li];
      var baseY = padding + li * (7 * scale + lineSpacing);
      for (var ci = 0; ci < line.length; ci++) {
        var glyph = glyphFor(line[ci]);
        var baseX = padding + ci * (5 * scale + spacing);
        for (var gy = 0; gy < 7; gy++) {
          for (var gx = 0; gx < 5; gx++) {
            if (glyph[gy][gx] === '1') {
              fillRect(img, baseX + gx * scale, baseY + gy * scale, scale, scale, fg);
            }
          }
        }
      }
    }
    return img;
  }

  // 在既有影像上畫字（直接修改），回傳影像
  function drawText(img, text, x, y, opts) {
    opts = opts || {};
    var scale = Math.max(1, Math.round(opts.scale || 2));
    var value = opts.value == null ? 255 : opts.value;
    var spacing = opts.spacing == null ? scale : opts.spacing;
    var lines = String(text).split('\n');
    for (var li = 0; li < lines.length; li++) {
      var baseY = y + li * (7 * scale + scale * 2);
      for (var ci = 0; ci < lines[li].length; ci++) {
        var glyph = glyphFor(lines[li][ci]);
        var baseX = x + ci * (5 * scale + spacing);
        for (var gy = 0; gy < 7; gy++) {
          for (var gx = 0; gx < 5; gx++) {
            if (glyph[gy][gx] === '1') {
              fillRect(img, baseX + gx * scale, baseY + gy * scale, scale, scale, value);
            }
          }
        }
      }
    }
    return img;
  }

  // 文字二值化：以邊框平均判斷極性，前景一律轉成白（255）
  function binarizeText(img, opts) {
    opts = opts || {};
    var gray = toGray(img);
    if (opts.invert != null) {
      var t0 = otsuThreshold(gray);
      var base0 = threshold(gray, t0);
      return opts.invert ? invert(base0) : base0;
    }
    var borderSum = 0, borderCount = 0;
    for (var x = 0; x < gray.w; x++) {
      borderSum += gray.data[x] + gray.data[(gray.h - 1) * gray.w + x];
      borderCount += 2;
    }
    for (var y = 0; y < gray.h; y++) {
      borderSum += gray.data[y * gray.w] + gray.data[y * gray.w + gray.w - 1];
      borderCount += 2;
    }
    var borderMean = borderSum / Math.max(1, borderCount);
    var t = otsuThreshold(gray);
    var binary = threshold(gray, t);
    // 邊框偏亮代表白底黑字：前景（字）是暗部，需反相
    return borderMean > 127 ? invert(binary) : binary;
  }

  // 字元分割：連通元件 + x 區間重疊者合併（如冒號、等號的上下兩塊）
  function segmentCharacters(img, opts) {
    opts = opts || {};
    var binary = opts.binary ? toGray(img) : binarizeText(img, opts);
    var cc = connectedComponents(binary, { connectivity: 8 });
    var blobs = cc.allBlobs.filter(function (b) {
      return b.area >= (opts.minArea || 2);
    });
    // 濾掉相對過小的雜訊（面積小於最大字元的 2% 且高度過小）
    if (blobs.length > 1 && opts.filterNoise !== false) {
      var maxArea = Math.max.apply(null, blobs.map(function (b) { return b.area; }));
      var maxH = Math.max.apply(null, blobs.map(function (b) { return b.bbox.h; }));
      blobs = blobs.filter(function (b) {
        return !(b.area < maxArea * 0.02 && b.bbox.h < maxH * 0.25);
      });
    }
    blobs.sort(function (a, b) { return a.bbox.x - b.bbox.x || a.bbox.y - b.bbox.y; });
    var groups = [];
    for (var i = 0; i < blobs.length; i++) {
      var blob = blobs[i];
      var merged = false;
      for (var g = 0; g < groups.length; g++) {
        var group = groups[g];
        var overlapX = blob.bbox.x <= group.bbox.x + group.bbox.w - 1 &&
          group.bbox.x <= blob.bbox.x + blob.bbox.w - 1;
        var yNear = Math.abs((blob.bbox.y + blob.bbox.h / 2) -
          (group.bbox.y + group.bbox.h / 2)) < Math.max(blob.bbox.h, group.bbox.h) * 1.2;
        if (overlapX && yNear) {
          var x0 = Math.min(group.bbox.x, blob.bbox.x);
          var y0 = Math.min(group.bbox.y, blob.bbox.y);
          var x1 = Math.max(group.bbox.x + group.bbox.w, blob.bbox.x + blob.bbox.w);
          var y1 = Math.max(group.bbox.y + group.bbox.h, blob.bbox.y + blob.bbox.h);
          group.bbox = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
          group.area += blob.area;
          group.parts.push(blob);
          merged = true;
          break;
        }
      }
      if (!merged) {
        groups.push({
          bbox: { x: blob.bbox.x, y: blob.bbox.y, w: blob.bbox.w, h: blob.bbox.h },
          area: blob.area, parts: [blob]
        });
      }
    }
    // 每組裁出二值小圖（前景白）
    for (var gi = 0; gi < groups.length; gi++) {
      var bb = groups[gi].bbox;
      groups[gi].image = crop(binary, bb.x, bb.y, bb.w, bb.h);
      groups[gi].centroid = { x: bb.x + bb.w / 2, y: bb.y + bb.h / 2 };
    }
    return { characters: groups, binary: binary };
  }

  // 把字元小圖正規化為固定尺寸二值向量（預設 10x14）
  function normalizeGlyph(img, w, h) {
    var resized = resize(img, w || 10, h || 14, 'nearest');
    var vec = new Float32Array(resized.data.length);
    for (var i = 0; i < resized.data.length; i++) {
      vec[i] = resized.data[i] > 127 ? 1 : 0;
    }
    return vec;
  }

  var glyphTemplateCache = null;
  function glyphTemplates() {
    if (glyphTemplateCache) return glyphTemplateCache;
    var templates = [];
    var chars = Object.keys(FONT_5X7);
    for (var i = 0; i < chars.length; i++) {
      var ch = chars[i];
      if (ch === ' ') continue;
      var rendered = renderText(ch, { scale: 4, padding: 0, fg: 255, bg: 0 });
      var seg = segmentCharacters(rendered, { binary: true, filterNoise: false });
      if (!seg.characters.length) continue;
      var glyphImg = seg.characters[0].image;
      // 多塊字元（: =）合併後 bbox 已含全部部分
      if (seg.characters.length > 1) {
        var x0 = Math.min.apply(null, seg.characters.map(function (c) { return c.bbox.x; }));
        var y0 = Math.min.apply(null, seg.characters.map(function (c) { return c.bbox.y; }));
        var x1 = Math.max.apply(null, seg.characters.map(function (c) { return c.bbox.x + c.bbox.w; }));
        var y1 = Math.max.apply(null, seg.characters.map(function (c) { return c.bbox.y + c.bbox.h; }));
        glyphImg = crop(rendered, x0, y0, x1 - x0, y1 - y0);
      }
      templates.push({
        char: ch,
        vector: normalizeGlyph(glyphImg, 10, 14),
        aspect: glyphImg.w / glyphImg.h,
        width: glyphImg.w, height: glyphImg.h
      });
    }
    glyphTemplateCache = templates;
    return templates;
  }

  // 單字元辨識：Hamming 相似度 + 長寬比懲罰，回傳排序候選
  function recognizeCharacter(charImg, opts) {
    opts = opts || {};
    var vec = normalizeGlyph(charImg, 10, 14);
    var aspect = charImg.w / charImg.h;
    var templates = glyphTemplates();
    var charset = opts.charset ? String(opts.charset).toUpperCase() : null;
    var candidates = [];
    for (var i = 0; i < templates.length; i++) {
      var tpl = templates[i];
      if (charset && charset.indexOf(tpl.char) < 0) continue;
      var diff = 0;
      for (var j = 0; j < vec.length; j++) {
        if (vec[j] !== tpl.vector[j]) diff++;
      }
      var similarity = 1 - diff / vec.length;
      var aspectPenalty = Math.abs(Math.log(aspect / tpl.aspect)) * 0.08;
      candidates.push({
        char: tpl.char,
        score: similarity - aspectPenalty,
        similarity: similarity,
        aspectPenalty: aspectPenalty
      });
    }
    candidates.sort(function (a, b) { return b.score - a.score; });
    return candidates;
  }

  // 投影特徵（列/行墨水比例），供分類器式比對的第二意見
  function projectionFeatures(charImg) {
    var vec = normalizeGlyph(charImg, 10, 14);
    var rows = new Array(14).fill(0);
    var cols = new Array(10).fill(0);
    var total = 0;
    for (var y = 0; y < 14; y++) {
      for (var x = 0; x < 10; x++) {
        var v = vec[y * 10 + x];
        rows[y] += v;
        cols[x] += v;
        total += v;
      }
    }
    return {
      rows: rows.map(function (v) { return v / 10; }),
      cols: cols.map(function (v) { return v / 14; }),
      density: total / vec.length,
      aspect: charImg.w / charImg.h
    };
  }

  // OCR-lite 主入口示意：分割 → 分行 → 逐字辨識 → 依間距補空白
  function ocrLite(img, opts) {
    opts = opts || {};
    var seg = segmentCharacters(img, opts);
    var chars = seg.characters;
    if (!chars.length) return { text: '', lines: [], characters: [], binary: seg.binary };
    var heights = chars.map(function (c) { return c.bbox.h; }).sort(function (a, b) { return a - b; });
    var medianH = heights[Math.floor(heights.length / 2)] || 10;
    // 依 y 中心分行
    var sorted = chars.slice().sort(function (a, b) {
      return a.centroid.y - b.centroid.y || a.bbox.x - b.bbox.x;
    });
    var lineGroups = [];
    for (var i = 0; i < sorted.length; i++) {
      var ch = sorted[i];
      var placed = false;
      for (var li = 0; li < lineGroups.length; li++) {
        var line = lineGroups[li];
        if (Math.abs(ch.centroid.y - line.centerY) < medianH * 0.6) {
          line.chars.push(ch);
          line.centerY = line.chars.reduce(function (s, c) { return s + c.centroid.y; }, 0) / line.chars.length;
          placed = true;
          break;
        }
      }
      if (!placed) lineGroups.push({ centerY: ch.centroid.y, chars: [ch] });
    }
    lineGroups.sort(function (a, b) { return a.centerY - b.centerY; });
    var recognized = [];
    var lineTexts = [];
    for (var l = 0; l < lineGroups.length; l++) {
      var lineChars = lineGroups[l].chars.sort(function (a, b) { return a.bbox.x - b.bbox.x; });
      var widths = lineChars.map(function (c) { return c.bbox.w; });
      var avgW = widths.reduce(function (s, v) { return s + v; }, 0) / Math.max(1, widths.length);
      var text = '';
      var prev = null;
      for (var ci = 0; ci < lineChars.length; ci++) {
        var item = lineChars[ci];
        if (prev) {
          var gap = item.bbox.x - (prev.bbox.x + prev.bbox.w);
          if (gap > avgW * 0.9) text += ' ';
        }
        var candidates = recognizeCharacter(item.image, opts);
        var best = candidates[0] || { char: '?', score: 0 };
        text += best.char;
        recognized.push({
          char: best.char, score: best.score,
          bbox: item.bbox, candidates: candidates.slice(0, 3), line: l
        });
        prev = item;
      }
      lineTexts.push(text);
    }
    return {
      text: lineTexts.join('\n'),
      lines: lineTexts,
      characters: recognized,
      binary: seg.binary
    };
  }

  /* ============================================================
   * 16. Haar-like 特徵、積分影像人臉偵測示意、膚色分割
   *     示意：以合成臉部圖案（亮額/暗眼帶/亮頰/暗嘴）評分滑動窗，
   *     不是真實人臉偵測器，勿用於真人照片判讀。
   * ============================================================ */

  // Haar-like 特徵值：type edge-x/edge-y/line-x/line-y/center-surround/diagonal
  function haarFeature(integral, x, y, w, h, type) {
    var hw = Math.floor(w / 2), hh = Math.floor(h / 2);
    function mean(rx, ry, rw, rh) { return rectMean(integral, rx, ry, rw, rh); }
    switch (type) {
      case 'edge-x':
        return mean(x + hw, y, w - hw, h) - mean(x, y, hw, h);
      case 'edge-y':
        return mean(x, y + hh, w, h - hh) - mean(x, y, w, hh);
      case 'line-x': {
        var third = Math.floor(w / 3);
        return mean(x + third, y, third, h) -
          (mean(x, y, third, h) + mean(x + 2 * third, y, w - 2 * third, h)) / 2;
      }
      case 'line-y': {
        var thirdY = Math.floor(h / 3);
        return mean(x, y + thirdY, w, thirdY) -
          (mean(x, y, w, thirdY) + mean(x, y + 2 * thirdY, w, h - 2 * thirdY)) / 2;
      }
      case 'center-surround': {
        var cw = Math.floor(w / 2), chh = Math.floor(h / 2);
        var center = mean(x + Math.floor((w - cw) / 2), y + Math.floor((h - chh) / 2), cw, chh);
        var whole = mean(x, y, w, h);
        var surround = (whole * w * h - center * cw * chh) / Math.max(1, w * h - cw * chh);
        return center - surround;
      }
      case 'diagonal': {
        var tl = mean(x, y, hw, hh);
        var br = mean(x + hw, y + hh, w - hw, h - hh);
        var tr = mean(x + hw, y, w - hw, hh);
        var bl = mean(x, y + hh, hw, h - hh);
        return (tl + br) / 2 - (tr + bl) / 2;
      }
      default:
        throw new Error('CV: 未知 Haar 特徵型別 ' + type);
    }
  }

  function haarFeatures(img, x, y, w, h) {
    var integral = integralImage(img);
    var types = ['edge-x', 'edge-y', 'line-x', 'line-y', 'center-surround', 'diagonal'];
    var out = {};
    for (var i = 0; i < types.length; i++) {
      out[types[i]] = haarFeature(integral, x, y, w, h, types[i]);
    }
    return out;
  }

  // 合成臉部圖案示意：膚色亮底、深髮、暗眼帶雙眼、鼻影、暗嘴
  function makeFacePattern(size, opts) {
    opts = opts || {};
    var s = Math.max(24, Math.round(size || 96));
    var skin = opts.skin == null ? 205 : opts.skin;
    var hair = opts.hair == null ? 45 : opts.hair;
    var img = createGray(s, s, opts.background == null ? 120 : opts.background);
    var cx = s / 2;
    // 臉部橢圓
    drawEllipse(img, cx, s * 0.54, s * 0.34, s * 0.42, skin, true);
    // 頭髮：上半部弧形帶
    for (var y = 0; y < s * 0.30; y++) {
      for (var x = 0; x < s; x++) {
        var nx = (x - cx) / (s * 0.36);
        var ny = (y - s * 0.54) / (s * 0.44);
        if (nx * nx + ny * ny <= 1 && y < s * 0.30 - Math.abs(x - cx) * 0.08) {
          img.data[y * s + x] = hair;
        }
      }
    }
    // 眉毛與眼睛（暗）
    var eyeY = Math.round(s * 0.44);
    var eyeDX = Math.round(s * 0.15);
    var eyeW = Math.max(3, Math.round(s * 0.11));
    var eyeH = Math.max(2, Math.round(s * 0.05));
    fillRect(img, cx - eyeDX - eyeW / 2, eyeY - eyeH * 1.6, eyeW, Math.max(2, eyeH * 0.6), 60);
    fillRect(img, cx + eyeDX - eyeW / 2, eyeY - eyeH * 1.6, eyeW, Math.max(2, eyeH * 0.6), 60);
    fillRect(img, cx - eyeDX - eyeW / 2, eyeY, eyeW, eyeH, 25);
    fillRect(img, cx + eyeDX - eyeW / 2, eyeY, eyeW, eyeH, 25);
    // 鼻影（中線略暗）
    fillRect(img, cx - Math.max(1, s * 0.015), s * 0.50, Math.max(2, s * 0.03), s * 0.16, skin - 45);
    // 嘴巴（暗色橫條）
    var mouthY = Math.round(s * 0.74);
    fillRect(img, cx - s * 0.13, mouthY, s * 0.26, Math.max(2, s * 0.035), 80);
    // 臉頰微亮
    drawEllipse(img, cx - s * 0.18, s * 0.62, s * 0.09, s * 0.07, Math.min(255, skin + 18), true);
    drawEllipse(img, cx + s * 0.18, s * 0.62, s * 0.09, s * 0.07, Math.min(255, skin + 18), true);
    return img;
  }

  // 合成場景：背景上貼一張臉圖案，回傳影像與臉部真值框（示意）
  function makeFaceScene(w, h, faceSize, faceX, faceY, seed) {
    var rng = makeRng(seed == null ? 7 : seed);
    var img = createGray(w || 200, h || 160, 110);
    for (var i = 0; i < img.data.length; i++) {
      img.data[i] = clamp255(110 + rng.gaussian() * 6);
    }
    var face = makeFacePattern(faceSize || 80, { background: 110 });
    var fx = faceX == null ? Math.round((img.w - face.w) / 2) : faceX;
    var fy = faceY == null ? Math.round((img.h - face.h) / 2) : faceY;
    for (var y = 0; y < face.h; y++) {
      for (var x = 0; x < face.w; x++) {
        setPixel(img, fx + x, fy + y, face.data[y * face.w + x]);
      }
    }
    return {
      image: img,
      faceBox: { x: fx, y: fy, w: face.w, h: face.h }
    };
  }

  // 臉部窗口評分示意：額頭亮、眼帶暗、臉頰亮、嘴暗、左右對稱
  function faceWindowScore(integral, x, y, size) {
    function regionMean(rx, ry, rw, rh) {
      return rectMean(integral,
        x + Math.round(rx * size), y + Math.round(ry * size),
        Math.max(1, Math.round(rw * size)), Math.max(1, Math.round(rh * size)));
    }
    var hairBand = regionMean(0.30, 0.06, 0.40, 0.16);
    var forehead = regionMean(0.38, 0.30, 0.24, 0.10);
    var eyeBand = regionMean(0.20, 0.40, 0.60, 0.13);
    var leftEye = regionMean(0.24, 0.41, 0.20, 0.11);
    var rightEye = regionMean(0.56, 0.41, 0.20, 0.11);
    var noseBridge = regionMean(0.44, 0.40, 0.12, 0.20);
    var cheeks = regionMean(0.22, 0.58, 0.56, 0.14);
    var mouth = regionMean(0.34, 0.72, 0.32, 0.08);
    var chin = regionMean(0.36, 0.82, 0.28, 0.10);
    var leftHalf = regionMean(0.16, 0.22, 0.34, 0.66);
    var rightHalf = regionMean(0.50, 0.22, 0.34, 0.66);
    var score = 0;
    score += (forehead - hairBand) * 0.9;
    score += (forehead - eyeBand) * 1.4;
    score += (cheeks - eyeBand) * 1.0;
    score += (cheeks - mouth) * 0.7;
    score += (chin - mouth) * 0.4;
    score += (noseBridge - (leftEye + rightEye) / 2) * 0.6;
    score -= Math.abs(leftEye - rightEye) * 0.8;
    score -= Math.abs(leftHalf - rightHalf) * 0.8;
    return {
      score: score,
      features: {
        hairBand: hairBand, forehead: forehead, eyeBand: eyeBand,
        leftEye: leftEye, rightEye: rightEye,
        cheeks: cheeks, mouth: mouth, chin: chin
      }
    };
  }

  // 滑動窗人臉偵測示意：多尺度掃描 + 分數門檻 + 重疊抑制
  function detectFacesLite(img, opts) {
    opts = opts || {};
    var gray = toGray(img);
    var integral = integralImage(gray);
    var minSize = opts.minSize || 36;
    var maxSize = opts.maxSize || Math.min(gray.w, gray.h);
    var scaleFactor = opts.scaleFactor || 1.2;
    var thresholdScore = opts.threshold == null ? 55 : opts.threshold;
    var candidates = [];
    for (var size = minSize; size <= maxSize; size = Math.round(size * scaleFactor)) {
      var step = Math.max(2, Math.round(size * 0.08));
      for (var y = 0; y + size <= gray.h; y += step) {
        for (var x = 0; x + size <= gray.w; x += step) {
          var result = faceWindowScore(integral, x, y, size);
          if (result.score >= thresholdScore) {
            candidates.push({
              x: x, y: y, w: size, h: size,
              score: result.score, features: result.features
            });
          }
          if (x + size < gray.w && x + step + size > gray.w) x = gray.w - size - step;
        }
        if (y + size < gray.h && y + step + size > gray.h) y = gray.h - size - step;
      }
      if (size >= maxSize) break;
    }
    candidates.sort(function (a, b) { return b.score - a.score; });
    var picked = [];
    var maxFaces = opts.maxFaces || 5;
    for (var i = 0; i < candidates.length && picked.length < maxFaces; i++) {
      var cand = candidates[i];
      var overlap = false;
      for (var j = 0; j < picked.length; j++) {
        var p = picked[j];
        var ix = Math.max(0, Math.min(cand.x + cand.w, p.x + p.w) - Math.max(cand.x, p.x));
        var iy = Math.max(0, Math.min(cand.y + cand.h, p.y + p.h) - Math.max(cand.y, p.y));
        var inter = ix * iy;
        var unionArea = cand.w * cand.h + p.w * p.h - inter;
        var smallerArea = Math.min(cand.w * cand.h, p.w * p.h);
        if ((unionArea > 0 && inter / unionArea > 0.3) ||
            (smallerArea > 0 && inter / smallerArea > 0.5)) {
          overlap = true; break;
        }
      }
      if (!overlap) picked.push(cand);
    }
    return picked;
  }

  function rgbToYCbCr(r, g, b) {
    return {
      y: 0.299 * r + 0.587 * g + 0.114 * b,
      cb: 128 - 0.168736 * r - 0.331264 * g + 0.5 * b,
      cr: 128 + 0.5 * r - 0.418688 * g - 0.081312 * b
    };
  }

  // 膚色分割示意：YCbCr 經典範圍（Cb 77..127、Cr 133..173），光線敏感
  function skinMask(img, opts) {
    opts = opts || {};
    if (channelsOf(img) === 1) throw new Error('CV: 膚色分割需要彩色影像');
    var ch = channelsOf(img);
    var cbLo = opts.cbLo == null ? 77 : opts.cbLo;
    var cbHi = opts.cbHi == null ? 127 : opts.cbHi;
    var crLo = opts.crLo == null ? 133 : opts.crLo;
    var crHi = opts.crHi == null ? 173 : opts.crHi;
    var out = createGray(img.w, img.h, 0);
    var skinCount = 0;
    for (var p = 0; p < img.w * img.h; p++) {
      var i = p * ch;
      var conv = rgbToYCbCr(img.data[i], img.data[i + 1], img.data[i + 2]);
      var isSkin = conv.cb >= cbLo && conv.cb <= cbHi &&
        conv.cr >= crLo && conv.cr <= crHi;
      out.data[p] = isSkin ? 255 : 0;
      if (isSkin) skinCount++;
    }
    return {
      mask: out,
      skinRatio: skinCount / Math.max(1, img.w * img.h),
      skinCount: skinCount
    };
  }

  /* ============================================================
   * 17. 動態偵測：幀差、背景相減（running average）、質心追蹤
   * ============================================================ */

  function frameDifference(prev, curr, thresholdValue) {
    assertSameSize(prev, curr);
    var diff = absDiff(prev, curr);
    var thr = thresholdValue == null ? 25 : thresholdValue;
    var mask = threshold(diff, thr);
    var changed = countNonZero(mask);
    return {
      diff: diff, mask: mask,
      changedPixels: changed,
      changedRatio: changed / Math.max(1, mask.data.length)
    };
  }

  // 背景模型：Float32 平均圖 + 學習率 alpha 更新
  function createBackgroundModel(firstFrame, opts) {
    opts = opts || {};
    var gray = toGray(firstFrame);
    var bg = new Float32Array(gray.data.length);
    for (var i = 0; i < gray.data.length; i++) bg[i] = gray.data[i];
    return {
      w: gray.w, h: gray.h, background: bg,
      alpha: opts.alpha == null ? 0.05 : opts.alpha,
      threshold: opts.threshold == null ? 30 : opts.threshold,
      framesSeen: 1
    };
  }

  function updateBackground(model, frame, alpha) {
    var gray = toGray(frame);
    if (gray.w !== model.w || gray.h !== model.h) {
      throw new Error('CV: 背景模型尺寸不一致');
    }
    var a = alpha == null ? model.alpha : alpha;
    for (var i = 0; i < model.background.length; i++) {
      model.background[i] += a * (gray.data[i] - model.background[i]);
    }
    model.framesSeen++;
    return model;
  }

  function backgroundImage(model) {
    var out = createGray(model.w, model.h, 0);
    for (var i = 0; i < model.background.length; i++) {
      out.data[i] = clamp255(model.background[i]);
    }
    return out;
  }

  // 背景相減：回傳前景遮罩與 blob；opts.update=true 時順便更新背景
  function backgroundSubtract(model, frame, opts) {
    opts = opts || {};
    var gray = toGray(frame);
    if (gray.w !== model.w || gray.h !== model.h) {
      throw new Error('CV: 背景模型尺寸不一致');
    }
    var thr = opts.threshold == null ? model.threshold : opts.threshold;
    var mask = createGray(model.w, model.h, 0);
    var diff = createGray(model.w, model.h, 0);
    for (var i = 0; i < gray.data.length; i++) {
      var d = Math.abs(gray.data[i] - model.background[i]);
      diff.data[i] = clamp255(d);
      mask.data[i] = d > thr ? 255 : 0;
    }
    var cleaned = mask;
    if (opts.clean !== false) {
      cleaned = morphOpen(mask, { shape: 'cross', size: 3 });
      cleaned = morphClose(cleaned, { shape: 'cross', size: 3 });
    }
    var cc = connectedComponents(cleaned, { minArea: opts.minArea || 20 });
    if (opts.update) updateBackground(model, frame, opts.alpha);
    return {
      mask: cleaned, rawMask: mask, diff: diff,
      blobs: cc.blobs, background: backgroundImage(model)
    };
  }

  // 質心追蹤器 lite：以最大 blob 質心為目標，估計速度並預測下一位置
  function createTracker(opts) {
    opts = opts || {};
    return {
      position: null, velocity: { x: 0, y: 0 },
      bbox: null, area: 0, lostFrames: 0,
      history: [],
      smoothing: opts.smoothing == null ? 0.6 : opts.smoothing,
      maxLost: opts.maxLost == null ? 10 : opts.maxLost
    };
  }

  function updateTracker(tracker, mask, opts) {
    opts = opts || {};
    var cc = connectedComponents(mask, { minArea: opts.minArea || 10 });
    var best = null;
    if (cc.blobs.length) {
      if (tracker.position && opts.nearest !== false) {
        // 選離預測位置最近且面積夠大的 blob，避免跳到其他物體
        var predicted = {
          x: tracker.position.x + tracker.velocity.x,
          y: tracker.position.y + tracker.velocity.y
        };
        var bestScore = Infinity;
        for (var i = 0; i < cc.blobs.length; i++) {
          var b = cc.blobs[i];
          var dx = b.centroid.x - predicted.x;
          var dy = b.centroid.y - predicted.y;
          var score = Math.sqrt(dx * dx + dy * dy) - Math.min(30, b.area * 0.01);
          if (score < bestScore) { bestScore = score; best = b; }
        }
      } else {
        best = cc.blobs.slice().sort(function (a, b2) { return b2.area - a.area; })[0];
      }
    }
    if (!best) {
      tracker.lostFrames++;
      return {
        found: false, position: tracker.position,
        velocity: tracker.velocity, lostFrames: tracker.lostFrames,
        predicted: tracker.position ? {
          x: tracker.position.x + tracker.velocity.x,
          y: tracker.position.y + tracker.velocity.y
        } : null
      };
    }
    var newPos = { x: best.centroid.x, y: best.centroid.y };
    if (tracker.position) {
      var rawVx = newPos.x - tracker.position.x;
      var rawVy = newPos.y - tracker.position.y;
      var s = tracker.smoothing;
      tracker.velocity = {
        x: tracker.velocity.x * (1 - s) + rawVx * s,
        y: tracker.velocity.y * (1 - s) + rawVy * s
      };
    }
    tracker.position = newPos;
    tracker.bbox = best.bbox;
    tracker.area = best.area;
    tracker.lostFrames = 0;
    tracker.history.push({ x: newPos.x, y: newPos.y });
    if (tracker.history.length > 500) tracker.history.shift();
    return {
      found: true, position: newPos, velocity: tracker.velocity,
      bbox: best.bbox, area: best.area, blob: best,
      predicted: {
        x: newPos.x + tracker.velocity.x,
        y: newPos.y + tracker.velocity.y
      }
    };
  }

  // 一次追蹤整段影格序列（灰階圖陣列），回傳每幀位置
  function trackSequence(frames, opts) {
    opts = opts || {};
    if (!frames || !frames.length) return [];
    var model = createBackgroundModel(frames[0], opts);
    var tracker = createTracker(opts);
    var results = [];
    for (var i = 0; i < frames.length; i++) {
      var sub = backgroundSubtract(model, frames[i], {
        threshold: opts.threshold, minArea: opts.minArea, update: false
      });
      var tracked = updateTracker(tracker, sub.mask, opts);
      results.push({
        frame: i, found: tracked.found,
        position: tracked.position, bbox: tracked.bbox || null,
        area: tracked.area || 0
      });
      // 前景外區域才更新背景的簡化版：整體小 alpha 更新
      updateBackground(model, frames[i], opts.alpha == null ? 0.02 : opts.alpha);
    }
    return results;
  }

  /* ============================================================
   * 18. 色彩：HSV/HSL 轉換、k-means 量化、主色萃取
   * ============================================================ */

  function rgbToHsv(r, g, b) {
    var rn = r / 255, gn = g / 255, bn = b / 255;
    var max = Math.max(rn, gn, bn);
    var min = Math.min(rn, gn, bn);
    var delta = max - min;
    var h = 0;
    if (delta > 0) {
      if (max === rn) h = 60 * (((gn - bn) / delta) % 6);
      else if (max === gn) h = 60 * ((bn - rn) / delta + 2);
      else h = 60 * ((rn - gn) / delta + 4);
    }
    if (h < 0) h += 360;
    return {
      h: h,
      s: max === 0 ? 0 : delta / max,
      v: max
    };
  }

  function hsvToRgb(h, s, v) {
    var hue = ((h % 360) + 360) % 360;
    var c = v * s;
    var x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
    var m = v - c;
    var r, g, b;
    if (hue < 60) { r = c; g = x; b = 0; }
    else if (hue < 120) { r = x; g = c; b = 0; }
    else if (hue < 180) { r = 0; g = c; b = x; }
    else if (hue < 240) { r = 0; g = x; b = c; }
    else if (hue < 300) { r = x; g = 0; b = c; }
    else { r = c; g = 0; b = x; }
    return {
      r: Math.round((r + m) * 255),
      g: Math.round((g + m) * 255),
      b: Math.round((b + m) * 255)
    };
  }

  function rgbToHsl(r, g, b) {
    var rn = r / 255, gn = g / 255, bn = b / 255;
    var max = Math.max(rn, gn, bn);
    var min = Math.min(rn, gn, bn);
    var delta = max - min;
    var l = (max + min) / 2;
    var h = 0, s = 0;
    if (delta > 0) {
      s = delta / (1 - Math.abs(2 * l - 1));
      if (max === rn) h = 60 * (((gn - bn) / delta) % 6);
      else if (max === gn) h = 60 * ((bn - rn) / delta + 2);
      else h = 60 * ((rn - gn) / delta + 4);
      if (h < 0) h += 360;
    }
    return { h: h, s: clamp(s, 0, 1), l: l };
  }

  function hslToRgb(h, s, l) {
    var hue = ((h % 360) + 360) % 360;
    var c = (1 - Math.abs(2 * l - 1)) * s;
    var x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
    var m = l - c / 2;
    var r, g, b;
    if (hue < 60) { r = c; g = x; b = 0; }
    else if (hue < 120) { r = x; g = c; b = 0; }
    else if (hue < 180) { r = 0; g = c; b = x; }
    else if (hue < 240) { r = 0; g = x; b = c; }
    else if (hue < 300) { r = x; g = 0; b = c; }
    else { r = c; g = 0; b = x; }
    return {
      r: Math.round((r + m) * 255),
      g: Math.round((g + m) * 255),
      b: Math.round((b + m) * 255)
    };
  }

  // 整圖轉 HSV 三平面（Float32，h 0..360、s/v 0..1）
  function imageToHsv(img) {
    if (channelsOf(img) === 1) throw new Error('CV: HSV 轉換需要彩色影像');
    var ch = channelsOf(img);
    var n = img.w * img.h;
    var hPlane = new Float32Array(n);
    var sPlane = new Float32Array(n);
    var vPlane = new Float32Array(n);
    for (var p = 0; p < n; p++) {
      var i = p * ch;
      var hsv = rgbToHsv(img.data[i], img.data[i + 1], img.data[i + 2]);
      hPlane[p] = hsv.h;
      sPlane[p] = hsv.s;
      vPlane[p] = hsv.v;
    }
    return { h: hPlane, s: sPlane, v: vPlane, w: img.w, hgt: img.h };
  }

  function hsvPlanesToImage(planes) {
    var out = createRGBA(planes.w, planes.hgt, 0, 0, 0, 255);
    for (var p = 0; p < planes.w * planes.hgt; p++) {
      var rgb = hsvToRgb(planes.h[p], planes.s[p], planes.v[p]);
      out.data[p * 4] = rgb.r;
      out.data[p * 4 + 1] = rgb.g;
      out.data[p * 4 + 2] = rgb.b;
    }
    return out;
  }

  function hueRotate(img, degrees) {
    var planes = imageToHsv(img);
    for (var i = 0; i < planes.h.length; i++) planes.h[i] += degrees;
    return hsvPlanesToImage(planes);
  }

  // 依 HSV 範圍取遮罩（色相可跨 360）
  function hsvInRange(img, lower, upper) {
    var planes = imageToHsv(img);
    var out = createGray(img.w, img.h, 0);
    for (var p = 0; p < planes.h.length; p++) {
      var hue = planes.h[p];
      var hueOk;
      if (lower.h <= upper.h) hueOk = hue >= lower.h && hue <= upper.h;
      else hueOk = hue >= lower.h || hue <= upper.h;
      var ok = hueOk &&
        planes.s[p] >= (lower.s || 0) && planes.s[p] <= (upper.s == null ? 1 : upper.s) &&
        planes.v[p] >= (lower.v || 0) && planes.v[p] <= (upper.v == null ? 1 : upper.v);
      out.data[p] = ok ? 255 : 0;
    }
    return out;
  }

  function colorDistanceSq(r1, g1, b1, r2, g2, b2) {
    var dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
    return dr * dr + dg * dg + db * db;
  }

  // k-means 色彩量化：k-means++ 種子初始化 + Lloyd 迭代（種子可重現）
  function quantizeColors(img, k, opts) {
    opts = opts || {};
    if (channelsOf(img) === 1) img = grayToRGBA(img);
    var ch = channelsOf(img);
    var clusters = Math.max(1, Math.round(k || 8));
    var maxIter = opts.maxIterations || 30;
    var rng = makeRng(opts.seed == null ? 1234 : opts.seed);
    var n = img.w * img.h;
    // 取樣像素加速（大圖最多取 20000 點訓練）
    var sampleStep = Math.max(1, Math.floor(n / (opts.maxSamples || 20000)));
    var samples = [];
    for (var p = 0; p < n; p += sampleStep) {
      var i = p * ch;
      samples.push([img.data[i], img.data[i + 1], img.data[i + 2]]);
    }
    // k-means++ 初始化
    var centers = [samples[Math.floor(rng() * samples.length)].slice()];
    while (centers.length < clusters) {
      var dists = new Float64Array(samples.length);
      var total = 0;
      for (var s = 0; s < samples.length; s++) {
        var minD = Infinity;
        for (var c = 0; c < centers.length; c++) {
          var d = colorDistanceSq(samples[s][0], samples[s][1], samples[s][2],
            centers[c][0], centers[c][1], centers[c][2]);
          if (d < minD) minD = d;
        }
        dists[s] = minD;
        total += minD;
      }
      if (total === 0) {
        centers.push(samples[Math.floor(rng() * samples.length)].slice());
        continue;
      }
      var pick = rng() * total;
      var acc = 0, chosen = samples.length - 1;
      for (var q = 0; q < samples.length; q++) {
        acc += dists[q];
        if (acc >= pick) { chosen = q; break; }
      }
      centers.push(samples[chosen].slice());
    }
    var assignments = new Int32Array(samples.length);
    var iterations = 0;
    for (var iter = 0; iter < maxIter; iter++) {
      iterations++;
      var changed = false;
      for (var si = 0; si < samples.length; si++) {
        var bestIdx = 0, bestD = Infinity;
        for (var ci = 0; ci < clusters; ci++) {
          var dd = colorDistanceSq(samples[si][0], samples[si][1], samples[si][2],
            centers[ci][0], centers[ci][1], centers[ci][2]);
          if (dd < bestD) { bestD = dd; bestIdx = ci; }
        }
        if (assignments[si] !== bestIdx) { assignments[si] = bestIdx; changed = true; }
      }
      var sums = [];
      var counts = new Array(clusters).fill(0);
      for (var z = 0; z < clusters; z++) sums.push([0, 0, 0]);
      for (var sj = 0; sj < samples.length; sj++) {
        var a = assignments[sj];
        sums[a][0] += samples[sj][0];
        sums[a][1] += samples[sj][1];
        sums[a][2] += samples[sj][2];
        counts[a]++;
      }
      var moved = 0;
      for (var cj = 0; cj < clusters; cj++) {
        if (counts[cj] === 0) {
          // 空群集：重新播種到隨機樣本
          centers[cj] = samples[Math.floor(rng() * samples.length)].slice();
          moved++;
          continue;
        }
        var nr = sums[cj][0] / counts[cj];
        var ng = sums[cj][1] / counts[cj];
        var nb = sums[cj][2] / counts[cj];
        moved += Math.abs(nr - centers[cj][0]) + Math.abs(ng - centers[cj][1]) +
          Math.abs(nb - centers[cj][2]);
        centers[cj] = [nr, ng, nb];
      }
      if (!changed || moved < 0.5) break;
    }
    // 套用到全圖並統計每色佔比
    var out = createRGBA(img.w, img.h, 0, 0, 0, 255);
    var labels = new Int32Array(n);
    var fullCounts = new Array(clusters).fill(0);
    for (var fp = 0; fp < n; fp++) {
      var fi = fp * ch;
      var bestC = 0, bestDist = Infinity;
      for (var fc = 0; fc < clusters; fc++) {
        var fd = colorDistanceSq(img.data[fi], img.data[fi + 1], img.data[fi + 2],
          centers[fc][0], centers[fc][1], centers[fc][2]);
        if (fd < bestDist) { bestDist = fd; bestC = fc; }
      }
      labels[fp] = bestC;
      fullCounts[bestC]++;
      out.data[fp * 4] = centers[bestC][0];
      out.data[fp * 4 + 1] = centers[bestC][1];
      out.data[fp * 4 + 2] = centers[bestC][2];
      out.data[fp * 4 + 3] = ch === 4 ? img.data[fi + 3] : 255;
    }
    var palette = centers.map(function (center, idx2) {
      return {
        r: Math.round(center[0]), g: Math.round(center[1]), b: Math.round(center[2]),
        count: fullCounts[idx2],
        ratio: fullCounts[idx2] / n,
        hex: rgbToHex(center[0], center[1], center[2])
      };
    }).sort(function (a, b) { return b.count - a.count; });
    return {
      image: out, palette: palette, labels: labels,
      centers: centers, iterations: iterations, k: clusters
    };
  }

  function rgbToHex(r, g, b) {
    function part(v) {
      var s = clamp(Math.round(v), 0, 255).toString(16);
      return s.length === 1 ? '0' + s : s;
    }
    return '#' + part(r) + part(g) + part(b);
  }

  // 主色萃取（色票）：量化後取佔比最高的前 count 色
  function dominantColors(img, count, opts) {
    var result = quantizeColors(img, Math.max(count || 5, (count || 5) + 3), opts);
    return result.palette.slice(0, count || 5);
  }

  function countUniqueColors(img) {
    if (channelsOf(img) === 1) {
      var seenGray = {};
      var grayCount = 0;
      for (var i = 0; i < img.data.length; i++) {
        if (!seenGray[img.data[i]]) { seenGray[img.data[i]] = 1; grayCount++; }
      }
      return grayCount;
    }
    var ch = channelsOf(img);
    var seen = {};
    var count = 0;
    for (var p = 0; p < img.w * img.h; p++) {
      var j = p * ch;
      var key = (img.data[j] << 16) | (img.data[j + 1] << 8) | img.data[j + 2];
      if (!seen[key]) { seen[key] = 1; count++; }
    }
    return count;
  }

  /* ============================================================
   * 19. 合成場景產生器（demo / 測試真值）與噪聲
   * ============================================================ */

  function addNoise(img, opts) {
    opts = opts || {};
    var rng = makeRng(opts.seed == null ? 99 : opts.seed);
    var type = opts.type || 'gaussian';
    var amount = opts.amount == null ? 15 : opts.amount;
    var out = clone(img);
    if (!(out.data instanceof Uint8ClampedArray)) out.data = new Uint8ClampedArray(out.data);
    var ch = channelsOf(img);
    for (var p = 0; p < img.w * img.h; p++) {
      var noiseValue = 0;
      var impulse = -1;
      if (type === 'gaussian') noiseValue = rng.gaussian() * amount;
      else if (type === 'uniform') noiseValue = (rng() * 2 - 1) * amount;
      else if (type === 'salt-pepper' || type === 'saltPepper') {
        var r = rng();
        if (r < amount / 200) impulse = 255;
        else if (r < amount / 100) impulse = 0;
      }
      var base = p * ch;
      var limit = ch === 4 ? 3 : ch;
      for (var c = 0; c < limit; c++) {
        out.data[base + c] = impulse >= 0 ? impulse
          : clamp255(img.data[base + c] + noiseValue);
      }
    }
    return out;
  }

  function makeNoisyImage(w, h, opts) {
    opts = opts || {};
    var base = opts.base || makeShapesScene(w, h, opts).image;
    return addNoise(base, opts);
  }

  function makeGradientImage(w, h, direction) {
    var img = createGray(w, h, 0);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var t;
        if (direction === 'vertical') t = h <= 1 ? 0 : y / (h - 1);
        else if (direction === 'diagonal') t = (x + y) / Math.max(1, w + h - 2);
        else if (direction === 'radial') {
          var dx = x - w / 2, dy = y - h / 2;
          t = Math.sqrt(dx * dx + dy * dy) / Math.max(1, Math.sqrt(w * w + h * h) / 2);
        } else t = w <= 1 ? 0 : x / (w - 1);
        img.data[y * w + x] = clamp255(t * 255);
      }
    }
    return img;
  }

  function makeCheckerboard(w, h, cellSize, c1, c2) {
    var cell = cellSize || 16;
    var img = createGray(w, h, 0);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var odd = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 1;
        img.data[y * w + x] = odd ? (c2 == null ? 255 : c2) : (c1 == null ? 0 : c1);
      }
    }
    return img;
  }

  // 形狀場景：隨機矩形/圓/三角形/直線，回傳影像與物件真值清單
  function makeShapesScene(w, h, opts) {
    opts = opts || {};
    var width = w || 200, height = h || 150;
    var rng = makeRng(opts.seed == null ? 2024 : opts.seed);
    var color = !!opts.color;
    var bg = opts.background == null ? 30 : opts.background;
    var img = color
      ? createRGBA(width, height, bg, bg, bg, 255)
      : createGray(width, height, bg);
    var count = opts.count || 6;
    var objects = [];
    var palette = [
      [230, 80, 60], [60, 180, 90], [70, 120, 240],
      [240, 200, 60], [190, 90, 220], [60, 210, 210]
    ];
    for (var i = 0; i < count; i++) {
      var type = ['rect', 'circle', 'triangle', 'line'][i % 4];
      var value = color ? palette[i % palette.length] : 120 + Math.floor(rng() * 130);
      if (type === 'rect') {
        var rw = rng.int(24, 60), rh = rng.int(20, 50);
        var rx = rng.int(4, Math.max(5, width - rw - 4));
        var ry = rng.int(4, Math.max(5, height - rh - 4));
        drawRect(img, rx, ry, rw, rh, value, true);
        objects.push({ type: type, x: rx, y: ry, w: rw, h: rh, value: value });
      } else if (type === 'circle') {
        var r = rng.int(12, 30);
        var cx = rng.int(r + 2, Math.max(r + 3, width - r - 2));
        var cy = rng.int(r + 2, Math.max(r + 3, height - r - 2));
        drawCircle(img, cx, cy, r, value, true);
        objects.push({ type: type, cx: cx, cy: cy, r: r, value: value });
      } else if (type === 'triangle') {
        var p1 = { x: rng.int(5, width - 5), y: rng.int(5, height - 5) };
        var p2 = { x: clamp(p1.x + rng.int(-50, 50), 2, width - 3), y: clamp(p1.y + rng.int(20, 55), 2, height - 3) };
        var p3 = { x: clamp(p1.x + rng.int(-50, 50), 2, width - 3), y: clamp(p1.y + rng.int(20, 55), 2, height - 3) };
        drawTriangle(img, p1, p2, p3, value, true);
        objects.push({ type: type, points: [p1, p2, p3], value: value });
      } else {
        var x0 = rng.int(4, width - 5), y0 = rng.int(4, height - 5);
        var x1 = rng.int(4, width - 5), y1 = rng.int(4, height - 5);
        drawLine(img, x0, y0, x1, y1, value, 2);
        var angleDeg = Math.atan2(y1 - y0, x1 - x0) * 180 / Math.PI;
        if (angleDeg < 0) angleDeg += 180;
        objects.push({
          type: type, x1: x0, y1: y0, x2: x1, y2: y1,
          angleDeg: angleDeg, value: value
        });
      }
    }
    return { image: img, objects: objects };
  }

  function makeTextImage(text, opts) {
    return renderText(text == null ? 'WHISKYBOSS 1002' : text, opts || { scale: 4 });
  }

  function makeBimodalImage(w, h, opts) {
    opts = opts || {};
    var rng = makeRng(opts.seed == null ? 5 : opts.seed);
    var img = createGray(w || 100, h || 80, 0);
    var dark = opts.dark == null ? 40 : opts.dark;
    var bright = opts.bright == null ? 210 : opts.bright;
    var spread = opts.spread == null ? 12 : opts.spread;
    for (var y = 0; y < img.h; y++) {
      for (var x = 0; x < img.w; x++) {
        var base = x < img.w / 2 ? dark : bright;
        img.data[y * img.w + x] = clamp255(base + rng.gaussian() * spread);
      }
    }
    return img;
  }

  /* ============================================================
   * 20. 影像品質指標與金字塔
   * ============================================================ */

  function mse(a, b) {
    assertSameSize(a, b);
    var ga = toGray(a), gb = toGray(b);
    var sum = 0;
    for (var i = 0; i < ga.data.length; i++) {
      var d = ga.data[i] - gb.data[i];
      sum += d * d;
    }
    return sum / ga.data.length;
  }

  function mae(a, b) {
    assertSameSize(a, b);
    var ga = toGray(a), gb = toGray(b);
    var sum = 0;
    for (var i = 0; i < ga.data.length; i++) sum += Math.abs(ga.data[i] - gb.data[i]);
    return sum / ga.data.length;
  }

  function psnr(a, b) {
    var value = mse(a, b);
    if (value === 0) return Infinity;
    return 10 * (Math.log((255 * 255) / value) / Math.LN10);
  }

  // SSIM-lite 示意：全域統計版（非滑動窗），值域約 -1..1，相同圖為 1
  function ssimLite(a, b) {
    assertSameSize(a, b);
    var ga = toGray(a), gb = toGray(b);
    var statsA = imageStats(ga);
    var statsB = imageStats(gb);
    var cov = 0;
    for (var i = 0; i < ga.data.length; i++) {
      cov += (ga.data[i] - statsA.mean) * (gb.data[i] - statsB.mean);
    }
    cov /= ga.data.length;
    var c1 = Math.pow(0.01 * 255, 2);
    var c2 = Math.pow(0.03 * 255, 2);
    var numerator = (2 * statsA.mean * statsB.mean + c1) * (2 * cov + c2);
    var denominator = (statsA.mean * statsA.mean + statsB.mean * statsB.mean + c1) *
      (statsA.variance + statsB.variance + c2);
    return denominator === 0 ? 1 : numerator / denominator;
  }

  function downsample2x(img) {
    var gray = toGray(img);
    var nw = Math.max(1, Math.floor(gray.w / 2));
    var nh = Math.max(1, Math.floor(gray.h / 2));
    var blurred = gaussianBlur(gray, 1);
    return resize(blurred, nw, nh, 'bilinear');
  }

  function gaussianPyramid(img, levels) {
    var count = Math.max(1, levels || 4);
    var pyramid = [toGray(img)];
    for (var i = 1; i < count; i++) {
      var prev = pyramid[i - 1];
      if (prev.w <= 2 || prev.h <= 2) break;
      pyramid.push(downsample2x(prev));
    }
    return pyramid;
  }

  function laplacianPyramid(img, levels) {
    var gauss = gaussianPyramid(img, levels);
    var lap = [];
    for (var i = 0; i < gauss.length - 1; i++) {
      var up = resize(gauss[i + 1], gauss[i].w, gauss[i].h, 'bilinear');
      var diff = createGray(gauss[i].w, gauss[i].h, 0);
      for (var p = 0; p < diff.data.length; p++) {
        diff.data[p] = clamp255(gauss[i].data[p] - up.data[p] + 128);
      }
      lap.push(diff);
    }
    lap.push(gauss[gauss.length - 1]);
    return lap;
  }

  /* ============================================================
   * 21. ImageData 相容轉換（plain object，無 DOM 相依）
   * ============================================================ */

  // 轉成 {width,height,data:Uint8ClampedArray}，可直接餵給 canvas ImageData 建構子
  function toImageDataLike(img) {
    var rgba = channelsOf(img) === 4 ? clone(img) : grayToRGBA(img);
    return { width: rgba.w, height: rgba.h, data: new Uint8ClampedArray(rgba.data) };
  }

  function fromImageDataLike(imageData) {
    if (!imageData || !imageData.data) throw new Error('CV: 需要 ImageData-like 物件');
    var w = imageData.width || imageData.w;
    var h = imageData.height || imageData.h;
    if (!w || !h) throw new Error('CV: ImageData-like 缺少寬高');
    return {
      w: w, h: h, channels: 4,
      data: new Uint8ClampedArray(imageData.data)
    };
  }

  function toPlain(img) {
    return {
      w: img.w, h: img.h, channels: channelsOf(img),
      data: Array.prototype.slice.call(img.data)
    };
  }

  function fromPlain(plain) {
    if (!plain || !plain.data) throw new Error('CV: fromPlain 需要 data');
    return {
      w: plain.w, h: plain.h,
      channels: plain.channels || (plain.data.length / (plain.w * plain.h)),
      data: new Uint8ClampedArray(plain.data)
    };
  }

  // 分離 / 合併通道
  function splitChannels(img) {
    var ch = channelsOf(img);
    var planes = [];
    for (var c = 0; c < ch; c++) {
      var plane = createGray(img.w, img.h, 0);
      for (var p = 0; p < plane.data.length; p++) plane.data[p] = img.data[p * ch + c];
      planes.push(plane);
    }
    return planes;
  }

  function mergeChannels(planes) {
    if (!planes || !planes.length) throw new Error('CV: mergeChannels 需要平面陣列');
    var w = planes[0].w, h = planes[0].h;
    if (planes.length === 1) return toGray(planes[0]);
    var out = createRGBA(w, h, 0, 0, 0, 255);
    for (var p = 0; p < w * h; p++) {
      for (var c = 0; c < Math.min(4, planes.length); c++) {
        out.data[p * 4 + c] = planes[c].data[p];
      }
    }
    return out;
  }

  // 標註工具：回傳複本並畫上框（demo 顯示偵測結果用）
  function drawBoxes(img, boxes, value, thickness) {
    var out = channelsOf(img) === 1 ? grayToRGBA(img) : clone(img);
    var color = value || [255, 60, 60, 255];
    for (var i = 0; i < boxes.length; i++) {
      var b = boxes[i];
      drawRect(out, Math.round(b.x), Math.round(b.y),
        Math.round(b.w), Math.round(b.h), color, false, thickness || 2);
    }
    return out;
  }

  function drawPoints(img, points, value, radius) {
    var out = channelsOf(img) === 1 ? grayToRGBA(img) : clone(img);
    var color = value || [255, 220, 0, 255];
    var r = radius || 3;
    for (var i = 0; i < points.length; i++) {
      drawCircle(out, points[i].x, points[i].y, r, color, true);
    }
    return out;
  }

  /* ============================================================
   * 22. 公開 API
   * ============================================================ */

  KOS.ai.CV = {
    version: '1.0.0',
    // 基礎
    makeRng: makeRng,
    clamp: clamp,
    channelsOf: channelsOf,
    isGray: isGray,
    isRGBA: isRGBA,
    create: create,
    createGray: createGray,
    createRGBA: createRGBA,
    clone: clone,
    getPixel: getPixel,
    setPixel: setPixel,
    fillRect: fillRect,
    fromRows: fromRows,
    toRows: toRows,
    // 點運算與直方圖
    toGray: toGray,
    grayscale: toGray,
    grayToRGBA: grayToRGBA,
    mapPixels: mapPixels,
    invert: invert,
    brightnessContrast: brightnessContrast,
    gammaCorrect: gammaCorrect,
    adjust: adjust,
    posterize: posterize,
    solarize: solarize,
    sepia: sepia,
    blend: blend,
    addImages: addImages,
    absDiff: absDiff,
    histogram: histogram,
    histogramRGB: histogramRGB,
    normalizedHistogram: normalizedHistogram,
    imageStats: imageStats,
    equalizeHistogram: equalizeHistogram,
    histogramEqualization: equalizeHistogram,
    contrastStretch: contrastStretch,
    claheLite: claheLite,
    // 二值化與積分影像
    threshold: threshold,
    otsuThreshold: otsuThreshold,
    otsu: otsu,
    adaptiveThreshold: adaptiveThreshold,
    doubleThreshold: doubleThreshold,
    inRange: inRange,
    countNonZero: countNonZero,
    integralImage: integralImage,
    rectSum: rectSum,
    rectMean: rectMean,
    // 幾何
    resize: resize,
    resizeScale: resizeScale,
    crop: crop,
    pad: pad,
    flip: flip,
    flipHorizontal: flipHorizontal,
    flipVertical: flipVertical,
    rotate: rotate,
    rotate90: rotate90,
    transpose: transpose,
    translate: translate,
    sampleBilinear: sampleBilinear,
    // 卷積與濾波
    convolve: convolve,
    convolveRGBA: convolveRGBA,
    convolveSeparable: convolveSeparable,
    gaussianKernel1D: gaussianKernel1D,
    gaussianBlur: gaussianBlur,
    boxBlur: boxBlur,
    medianBlur: medianBlur,
    sharpen: sharpen,
    unsharpMask: unsharpMask,
    emboss: emboss,
    bilateralLite: bilateralLite,
    motionBlur: motionBlur,
    // 邊緣與角點
    gradient: gradient,
    sobel: sobel,
    prewitt: prewitt,
    scharr: scharr,
    sobelMagnitude: sobelMagnitude,
    laplacian: laplacian,
    laplacianOfGaussian: laplacianOfGaussian,
    nonMaxSuppression: nonMaxSuppression,
    hysteresis: hysteresis,
    cannyLite: cannyLite,
    canny: canny,
    edgeDensity: edgeDensity,
    pickPeaks: pickPeaks,
    harrisResponse: harrisResponse,
    harrisCorners: harrisCorners,
    fastCorners: fastCorners,
    // 形態學
    structuringElement: structuringElement,
    erode: erode,
    dilate: dilate,
    morphOpen: morphOpen,
    morphClose: morphClose,
    morphGradient: morphGradient,
    topHat: topHat,
    blackHat: blackHat,
    skeletonize: skeletonize,
    distanceTransform: distanceTransform,
    // 連通元件與輪廓
    connectedComponents: connectedComponents,
    filterBlobs: filterBlobs,
    colorizeLabels: colorizeLabels,
    traceContour: traceContour,
    findContours: findContours,
    polygonArea: polygonArea,
    polygonPerimeter: polygonPerimeter,
    approxPolygon: approxPolygon,
    imageMoments: imageMoments,
    // Hough
    houghLines: houghLines,
    detectLines: detectLines,
    houghCirclesLite: houghCirclesLite,
    // 模板匹配
    matchTemplate: matchTemplate,
    matchTemplateMultiScale: matchTemplateMultiScale,
    // 描述子
    hogDescriptor: hogDescriptor,
    descriptorDistance: descriptorDistance,
    cosineSimilarity: cosineSimilarity,
    lbpImage: lbpImage,
    lbpHistogram: lbpHistogram,
    compareHistograms: compareHistograms,
    // 繪圖原語
    drawLine: drawLine,
    drawRect: drawRect,
    drawCircle: drawCircle,
    drawEllipse: drawEllipse,
    drawTriangle: drawTriangle,
    floodFill: floodFill,
    drawText: drawText,
    drawBoxes: drawBoxes,
    drawPoints: drawPoints,
    // OCR-lite 示意
    FONT_5X7: FONT_5X7,
    measureText: measureText,
    renderText: renderText,
    binarizeText: binarizeText,
    segmentCharacters: segmentCharacters,
    normalizeGlyph: normalizeGlyph,
    glyphTemplates: glyphTemplates,
    recognizeCharacter: recognizeCharacter,
    projectionFeatures: projectionFeatures,
    ocrLite: ocrLite,
    // Haar / 人臉示意 / 膚色
    haarFeature: haarFeature,
    haarFeatures: haarFeatures,
    makeFacePattern: makeFacePattern,
    makeFaceScene: makeFaceScene,
    faceWindowScore: faceWindowScore,
    detectFacesLite: detectFacesLite,
    rgbToYCbCr: rgbToYCbCr,
    skinMask: skinMask,
    // 動態
    frameDifference: frameDifference,
    createBackgroundModel: createBackgroundModel,
    updateBackground: updateBackground,
    backgroundImage: backgroundImage,
    backgroundSubtract: backgroundSubtract,
    createTracker: createTracker,
    updateTracker: updateTracker,
    trackSequence: trackSequence,
    // 色彩
    rgbToHsv: rgbToHsv,
    hsvToRgb: hsvToRgb,
    rgbToHsl: rgbToHsl,
    hslToRgb: hslToRgb,
    imageToHsv: imageToHsv,
    hsvPlanesToImage: hsvPlanesToImage,
    hueRotate: hueRotate,
    hsvInRange: hsvInRange,
    quantizeColors: quantizeColors,
    dominantColors: dominantColors,
    countUniqueColors: countUniqueColors,
    rgbToHex: rgbToHex,
    // 合成場景與噪聲
    addNoise: addNoise,
    makeNoisyImage: makeNoisyImage,
    makeGradientImage: makeGradientImage,
    makeCheckerboard: makeCheckerboard,
    makeShapesScene: makeShapesScene,
    makeTextImage: makeTextImage,
    makeBimodalImage: makeBimodalImage,
    // 指標與金字塔
    mse: mse,
    mae: mae,
    psnr: psnr,
    ssimLite: ssimLite,
    downsample2x: downsample2x,
    gaussianPyramid: gaussianPyramid,
    laplacianPyramid: laplacianPyramid,
    // ImageData 相容
    toImageDataLike: toImageDataLike,
    fromImageDataLike: fromImageDataLike,
    toPlain: toPlain,
    fromPlain: fromPlain,
    splitChannels: splitChannels,
    mergeChannels: mergeChannels
  };
})();
