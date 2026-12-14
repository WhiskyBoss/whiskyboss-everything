var KOS = globalThis.KOS || (globalThis.KOS = {});
/* WhiskyBoss Sheet 圖表：長條圖 / 折線圖 / 圓餅圖（canvas）與插入圖表對話框。
   資料慣例：範圍第一列若為文字視為數列名稱，第一欄若為文字視為類別標籤。 */
(function () {
  'use strict';
  var PALETTE = ['#2f7ed8', '#f28e2b', '#59a14f', '#e15759', '#b07aa1', '#76b7b2',
    '#edc948', '#ff9da7', '#9c755f', '#4e79a7', '#bab0ac', '#86bcb6'];
  var INK = '#333333', MUTED = '#777777', GRID = '#e3e3e3', AXIS = '#b5b5b5';
  var FONT = 'system-ui, "Microsoft JhengHei", sans-serif';

  function colIndexOf(name) {
    if (KOS.sheet && typeof KOS.sheet.colIndex === 'function') {
      try { return KOS.sheet.colIndex(name); } catch (e) { /* fall through */ }
    }
    var n = 0; name = String(name).toUpperCase();
    for (var i = 0; i < name.length; i++) n = n * 26 + (name.charCodeAt(i) - 64);
    return n - 1;
  }
  function colNameOf(i) {
    if (KOS.sheet && typeof KOS.sheet.colName === 'function') {
      try { return KOS.sheet.colName(i); } catch (e) { /* fall through */ }
    }
    var s = ''; i += 1;
    while (i > 0) { var m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
    return s;
  }
  function refName(col, row) { return colNameOf(col) + (row + 1); }

  /* 解析 'A1:B9' / 'B12' / '工作表2!A1:B9' -> {c1,r1,c2,r2}（0-based），失敗回 null */
  function parseRange(str) {
    if (!str) return null;
    var s = String(str).trim(), bang = s.lastIndexOf('!');
    if (bang >= 0) s = s.slice(bang + 1);
    var m = /^\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?(\d+))?$/.exec(s);
    if (!m) return null;
    var c1 = colIndexOf(m[1]), r1 = parseInt(m[2], 10) - 1;
    var c2 = m[3] ? colIndexOf(m[3]) : c1, r2 = m[4] ? parseInt(m[4], 10) - 1 : r1;
    if (r1 < 0 || r2 < 0) return null;
    return { c1: Math.min(c1, c2), r1: Math.min(r1, r2), c2: Math.max(c1, c2), r2: Math.max(r1, r2) };
  }
  function cellValue(sheet, col, row) {
    if (!sheet) return null;
    var ref = refName(col, row), v = null;
    try {
      if (typeof sheet.get === 'function') v = sheet.get(ref);
      else if (sheet.cells && typeof sheet.cells.get === 'function') {
        var cell = sheet.cells.get(ref);
        v = cell ? cell.value : null;
      }
    } catch (e) { v = null; }
    if (v && typeof v === 'object') return null; /* 錯誤值視為缺值 */
    return v === undefined ? null : v;
  }
  function cellFmt(sheet, col, row) {
    try {
      if (sheet && typeof sheet.getCell === 'function') {
        var cell = sheet.getCell(refName(col, row));
        return (cell && cell.fmt) || null;
      }
    } catch (e) { /* ignore */ }
    return null;
  }
  function isNum(v) {
    if (typeof v === 'number') return isFinite(v);
    return typeof v === 'string' && v.trim() !== '' && isFinite(Number(v));
  }
  function toNum(v) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    return isNum(v) ? Number(v) : null;
  }
  function isText(v) { return typeof v === 'string' && v.trim() !== '' && !isNum(v); }
  function trimNum(v) { return isFinite(v) ? String(Math.round(v * 10000) / 10000) : String(v); }
  function compactNum(v) {
    var a = Math.abs(v);
    if (a >= 1e8) return trimNum(v / 1e8) + '億';
    if (a >= 1e4) return trimNum(v / 1e4) + '萬';
    if (a !== 0 && a < 0.001) return v.toExponential(1);
    return trimNum(v);
  }
  function labelText(sheet, col, row, v) {
    if (v === null || v === undefined || v === '') return '';
    var fmt = cellFmt(sheet, col, row);
    if (typeof v === 'number' && fmt && fmt.numFmt && /date|yyyy|mm|dd/i.test(String(fmt.numFmt)) &&
        KOS.sheet && typeof KOS.sheet.formatValue === 'function') {
      try { return String(KOS.sheet.formatValue(v, fmt.numFmt)); } catch (e) { /* ignore */ }
    }
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return typeof v === 'number' ? trimNum(v) : String(v);
  }

  /* 把圖表範圍整理成 {labels:[], series:[{name, values:[]}]}。
     偵測標題列與標籤欄；labelsRange 明確指定時優先。 */
  function chartData(chart, sheet) {
    var empty = { labels: [], series: [] };
    if (!chart || !sheet) return empty;
    var rg = parseRange(chart.range);
    if (!rg) return empty;
    var rows = rg.r2 - rg.r1 + 1; var cols = rg.c2 - rg.c1 + 1;
    if (rows > 1000 || cols > 100) return empty;
    var grid = [];
    var r, c;
    for (r = 0; r < rows; r++) {
      var line = [];
      for (c = 0; c < cols; c++) line.push(cellValue(sheet, rg.c1 + c, rg.r1 + r));
      grid.push(line);
    }
    var explicitLabels = null;
    if (chart.labelsRange) {
      var lr = parseRange(chart.labelsRange);
      if (lr) {
        explicitLabels = [];
        for (r = lr.r1; r <= lr.r2; r++) {
          explicitLabels.push(labelText(sheet, lr.c1, r, cellValue(sheet, lr.c1, r)));
        }
      }
    }
    /* 標題列：第一列有文字，且下方有數值（或只有一列文字+數值混排時不算） */
    var hasHeader = false;
    if (rows >= 2) {
      var firstText = grid[0].some(isText); var belowNum = false;
      for (r = 1; r < rows && !belowNum; r++) belowNum = grid[r].some(isNum);
      hasHeader = firstText && belowNum;
    }
    var dataStartRow = hasHeader ? 1 : 0;
    /* 標籤欄：第一欄（標題列以下）多為文字，且其餘欄有數值；
       或標題列左上角為空（常見的「類別 | 數列」版式）。 */
    var hasLabelCol = false;
    if (!explicitLabels && cols >= 2) {
      var textCount = 0, bodyCount = 0, restNum = false;
      for (r = dataStartRow; r < rows; r++) {
        var v0 = grid[r][0];
        if (v0 !== null && v0 !== '') { bodyCount++; if (isText(v0)) textCount++; }
        for (c = 1; c < cols; c++) if (isNum(grid[r][c])) restNum = true;
      }
      var cornerEmpty = hasHeader && (grid[0][0] === null || grid[0][0] === '');
      hasLabelCol = restNum && (cornerEmpty || (bodyCount > 0 && textCount >= Math.ceil(bodyCount / 2)));
    }
    var dataStartCol = hasLabelCol ? 1 : 0; var labels = [];
    var n = rows - dataStartRow;
    for (r = 0; r < n; r++) {
      if (explicitLabels) labels.push(explicitLabels[r] !== undefined ? explicitLabels[r] : String(r + 1));
      else if (hasLabelCol) {
        var lt = labelText(sheet, rg.c1, rg.r1 + dataStartRow + r, grid[dataStartRow + r][0]);
        labels.push(lt === '' ? String(r + 1) : lt);
      } else labels.push(String(r + 1));
    }
    var series = [];
    for (c = dataStartCol; c < cols; c++) {
      var name = null;
      if (hasHeader) {
        var hv = grid[0][c];
        if (hv !== null && hv !== '') name = labelText(sheet, rg.c1 + c, rg.r1, hv);
      }
      if (!name) name = '數列' + (series.length + 1);
      var values = [];
      for (r = 0; r < n; r++) values.push(toNum(grid[dataStartRow + r][c]));
      series.push({ name: name, values: values });
    }
    if (!series.length) return empty;
    return { labels: labels, series: series };
  }

  function niceTicks(min, max, target) {
    if (min === max) { min -= 1; max += 1; }
    var span = max - min; var rawStep = span / Math.max(2, target || 5);
    var mag = Math.pow(10, Math.floor(Math.log10(rawStep))); var norm = rawStep / mag;
    var step = (norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10) * mag;
    var lo = Math.floor(min / step) * step; var hi = Math.ceil(max / step) * step;
    var ticks = [];
    for (var v = lo; v <= hi + step * 0.5; v += step) ticks.push(Math.round(v / step) * step);
    return { lo: lo, hi: hi, step: step, ticks: ticks };
  }

  function setupCanvas(canvas, chart) {
    var cssW = canvas.clientWidth || (chart && chart.w) || 480; var cssH = canvas.clientHeight || (chart && chart.h) || 320;
    cssW = Math.max(120, cssW);
    cssH = Math.max(90, cssH);
    var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    var pw = Math.round(cssW * dpr), ph = Math.round(cssH * dpr);
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
    var ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cssW, cssH);
    ctx.strokeStyle = '#d9d9d9'; ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, cssW - 1, cssH - 1);
    return { ctx: ctx, w: cssW, h: cssH };
  }

  function drawTitle(ctx, w, title) {
    if (!title) return 10;
    ctx.fillStyle = INK; ctx.font = 'bold 15px ' + FONT;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillText(String(title), w / 2, 10, w - 24);
    return 36;
  }

  function drawLegend(ctx, w, top, names) {
    if (!names.length) return top;
    ctx.font = '12px ' + FONT;
    var widths = names.map(function (n) { return 16 + ctx.measureText(n).width + 14; });
    var rows = [[]], rowW = 0;
    names.forEach(function (n, i) {
      if (rowW + widths[i] > w - 20 && rows[rows.length - 1].length) { rows.push([]); rowW = 0; }
      rows[rows.length - 1].push(i);
      rowW += widths[i];
    });
    rows.slice(0, 2).forEach(function (row, ri) {
      var tw = row.reduce(function (a, i) { return a + widths[i]; }, 0);
      var x = (w - tw) / 2; var y = top + ri * 18;
      row.forEach(function (i) {
        ctx.fillStyle = PALETTE[i % PALETTE.length];
        ctx.fillRect(x, y + 2, 12, 12);
        ctx.fillStyle = INK; ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(names[i], x + 16, y + 1);
        x += widths[i];
      });
    });
    return top + Math.min(rows.length, 2) * 18 + 6;
  }

  function drawEmpty(ctx, w, h, top) {
    ctx.fillStyle = MUTED; ctx.font = '14px ' + FONT;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('無可繪製的數值資料', w / 2, top + (h - top) / 2);
    ctx.font = '12px ' + FONT;
    ctx.fillText('請確認圖表範圍包含數值儲存格', w / 2, top + (h - top) / 2 + 22);
  }

  function renderBarLine(ctx, w, h, chart, data, isLine) {
    var top = drawTitle(ctx, w, chart.title);
    top = drawLegend(ctx, w, top, data.series.map(function (s) { return s.name; }));
    var min = Infinity, max = -Infinity, any = false;
    data.series.forEach(function (s) {
      s.values.forEach(function (v) {
        if (v !== null) { any = true; if (v < min) min = v; if (v > max) max = v; }
      });
    });
    if (!any) { drawEmpty(ctx, w, h, top); return; }
    if (!isLine) { min = Math.min(min, 0); max = Math.max(max, 0); }
    else {
      var pad = (max - min) * 0.12 || Math.abs(max) * 0.1 || 1;
      min -= pad; max += pad;
      if (min > 0 && min < pad * 2) min = 0;
    }
    var tk = niceTicks(min, max, 5);
    ctx.font = '11px system-ui, sans-serif';
    var labelW = 0;
    tk.ticks.forEach(function (t) {
      labelW = Math.max(labelW, ctx.measureText(compactNum(t)).width);
    });
    var labels = data.labels;
    var longest = labels.reduce(function (a, l) { return Math.max(a, String(l).length); }, 0);
    var rotate = longest > 6 || labels.length > 12; var left = labelW + 16;
    var right = w - 14; var bottom = h - (rotate ? 52 : 30);
    var plotW = Math.max(40, right - left); var plotH = Math.max(40, bottom - top);
    function yOf(v) { return top + plotH - (v - tk.lo) / (tk.hi - tk.lo) * plotH; }
    /* 格線與 Y 軸標籤 */
    ctx.textBaseline = 'middle';
    tk.ticks.forEach(function (t) {
      var y = yOf(t);
      ctx.strokeStyle = t === 0 ? AXIS : GRID; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke();
      ctx.fillStyle = MUTED; ctx.textAlign = 'right';
      ctx.fillText(compactNum(t), left - 6, y);
    });
    ctx.strokeStyle = AXIS;
    ctx.beginPath(); ctx.moveTo(left, top); ctx.lineTo(left, bottom); ctx.stroke();
    var n = labels.length; var slot = plotW / Math.max(1, n);
    function xCenter(i) { return left + slot * (i + 0.5); }
    /* X 軸標籤（過多時抽樣） */
    var maxLabels = Math.max(2, Math.floor(plotW / (rotate ? 34 : 52)));
    var stride = Math.ceil(n / maxLabels);
    ctx.fillStyle = MUTED; ctx.font = '11px ' + FONT;
    for (var i = 0; i < n; i += stride) {
      var text = String(labels[i]);
      if (text.length > 14) text = text.slice(0, 13) + '…';
      if (rotate) {
        ctx.save();
        ctx.translate(xCenter(i), bottom + 6);
        ctx.rotate(-Math.PI / 6);
        ctx.textAlign = 'right'; ctx.textBaseline = 'top';
        ctx.fillText(text, 0, 0);
        ctx.restore();
      } else {
        ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        ctx.fillText(text, xCenter(i), bottom + 6, slot + 18);
      }
    }
    var zeroY = yOf(Math.max(tk.lo, Math.min(tk.hi, 0)));
    if (!isLine) {
      var groupW = slot * 0.72; var barW = Math.max(2, groupW / data.series.length);
      data.series.forEach(function (s, si) {
        ctx.fillStyle = PALETTE[si % PALETTE.length];
        s.values.forEach(function (v, vi) {
          if (v === null) return;
          var x = xCenter(vi) - groupW / 2 + si * barW; var y = yOf(v);
          var yTop = Math.min(y, zeroY); var bh = Math.max(1, Math.abs(zeroY - y));
          ctx.fillRect(x + 0.5, yTop, Math.max(1, barW - 1), bh);
          if (barW >= 26 && n * data.series.length <= 60) {
            ctx.fillStyle = INK; ctx.font = '10px system-ui, sans-serif';
            ctx.textAlign = 'center'; ctx.textBaseline = v >= 0 ? 'bottom' : 'top';
            ctx.fillText(compactNum(v), x + barW / 2, v >= 0 ? yTop - 2 : yTop + bh + 2);
            ctx.fillStyle = PALETTE[si % PALETTE.length];
          }
        });
      });
    } else {
      data.series.forEach(function (s, si) {
        var color = PALETTE[si % PALETTE.length];
        /* 單數列時加淡色面積 */
        if (data.series.length === 1) {
          ctx.beginPath();
          var started = false;
          s.values.forEach(function (v, vi) {
            if (v === null) return;
            if (!started) { ctx.moveTo(xCenter(vi), yOf(v)); started = true; }
            else ctx.lineTo(xCenter(vi), yOf(v));
          });
          if (started) {
            ctx.lineTo(xCenter(s.values.length - 1), zeroY);
            ctx.lineTo(xCenter(0), zeroY);
            ctx.closePath();
            ctx.globalAlpha = 0.14; ctx.fillStyle = color;
            ctx.fill();
            ctx.globalAlpha = 1;
          }
        }
        ctx.strokeStyle = color; ctx.lineWidth = 2.2;
        ctx.lineJoin = 'round';
        ctx.beginPath();
        var pen = false;
        s.values.forEach(function (v, vi) {
          if (v === null) { pen = false; return; }
          if (!pen) { ctx.moveTo(xCenter(vi), yOf(v)); pen = true; }
          else ctx.lineTo(xCenter(vi), yOf(v));
        });
        ctx.stroke();
        s.values.forEach(function (v, vi) {
          if (v === null) return;
          ctx.beginPath();
          ctx.arc(xCenter(vi), yOf(v), 3.2, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.strokeStyle = color; ctx.lineWidth = 2;
          ctx.stroke();
          if (n <= 20 && data.series.length <= 3) {
            ctx.fillStyle = INK; ctx.font = '10px system-ui, sans-serif';
            ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
            ctx.fillText(compactNum(v), xCenter(vi), yOf(v) - 6);
          }
        });
      });
    }
  }

  function renderPie(ctx, w, h, chart, data) {
    var top = drawTitle(ctx, w, chart.title); var s = data.series[0];
    var items = [];
    if (s) {
      s.values.forEach(function (v, i) {
        if (v !== null && v > 0) {
          items.push({ label: String(data.labels[i] !== undefined ? data.labels[i] : i + 1), value: v });
        }
      });
    }
    if (!items.length) { drawEmpty(ctx, w, h, top); return; }
    var total = items.reduce(function (a, it) { return a + it.value; }, 0);
    /* 右側圖例寬度 */
    ctx.font = '12px ' + FONT;
    var legendW = 0;
    items.forEach(function (it) {
      var pct = (it.value / total * 100).toFixed(1) + '%';
      legendW = Math.max(legendW, 18 + ctx.measureText(it.label + ' ' + pct).width + 10);
    });
    legendW = Math.min(legendW, w * 0.42);
    var availW = w - legendW - 24; var availH = h - top - 16;
    var radius = Math.max(30, Math.min(availW, availH) / 2 - 14); var cx = 12 + availW / 2;
    var cy = top + availH / 2; var angle = -Math.PI / 2;
    items.forEach(function (it, i) {
      var sweep = it.value / total * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, radius, angle, angle + sweep);
      ctx.closePath();
      ctx.fillStyle = PALETTE[i % PALETTE.length];
      ctx.fill();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2;
      ctx.stroke();
      it.mid = angle + sweep / 2;
      it.pct = it.value / total;
      angle += sweep;
    });
    /* 百分比標籤（太小的切片略過，圖例仍有） */
    ctx.font = 'bold 11px system-ui, sans-serif';
    items.forEach(function (it) {
      if (it.pct < 0.035) return;
      var lx = cx + Math.cos(it.mid) * radius * 0.68; var ly = cy + Math.sin(it.mid) * radius * 0.68;
      ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((it.pct * 100).toFixed(1) + '%', lx, ly);
    });
    /* 圖例 */
    var ly0 = Math.max(top + 6, cy - items.length * 19 / 2);
    ctx.font = '12px ' + FONT;
    items.slice(0, 16).forEach(function (it, i) {
      var y = ly0 + i * 19;
      if (y > h - 18) return;
      ctx.fillStyle = PALETTE[i % PALETTE.length];
      ctx.fillRect(w - legendW, y + 1, 12, 12);
      ctx.fillStyle = INK; ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      var text = it.label + '  ' + (it.pct * 100).toFixed(1) + '%';
      ctx.fillText(text, w - legendW + 17, y, legendW - 20);
    });
    if (s && s.name && !/^數列/.test(s.name)) {
      ctx.fillStyle = MUTED; ctx.font = '11px ' + FONT;
      ctx.textAlign = 'center';
      ctx.fillText(s.name + '（合計 ' + compactNum(total) + '）', cx, h - 16, availW);
    }
  }

  function renderChart(canvas, chart, sheet) {
    if (!canvas || typeof canvas.getContext !== 'function') return;
    var env = setupCanvas(canvas, chart || {});
    if (!env) return;
    var data = chartData(chart || {}, sheet);
    try {
      if (!data.series.length) {
        var top = drawTitle(env.ctx, env.w, chart && chart.title);
        drawEmpty(env.ctx, env.w, env.h, top);
      } else if (chart && chart.type === 'pie') {
        renderPie(env.ctx, env.w, env.h, chart, data);
      } else if (chart && chart.type === 'line') {
        renderBarLine(env.ctx, env.w, env.h, chart, data, true);
      } else {
        renderBarLine(env.ctx, env.w, env.h, chart || {}, data, false);
      }
    } catch (e) {
      drawEmpty(env.ctx, env.w, env.h, 40);
    }
  }

  /* ---------- 插入 / 編輯圖表對話框 ---------- */
  function sampleSheet() {
    var vals = { A1: '', B1: '甲', C1: '乙', A2: '一月', B2: 42, C2: 28, A3: '二月', B3: 65, C3: 40,
      A4: '三月', B4: 38, C4: 55, A5: '四月', B5: 80, C5: 62 };
    return { get: function (ref) { return ref in vals ? vals[ref] : null; } };
  }
  function mk(tag, css, text, parent) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text !== undefined && text !== null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  var BTN = 'padding:8px 18px;border:1px solid var(--kos-border,#ccc);border-radius:7px;' +
    'background:var(--kos-surface,#fff);color:inherit;cursor:pointer;font-size:13px;';
  var LBL = 'font-size:12px;color:var(--kos-muted,#666);';

  function openChartDialog(opts) {
    opts = opts || {};
    if (typeof document === 'undefined') return null;
    var sheet = opts.sheet, existing = opts.chart || null;
    var state = {
      type: (existing && existing.type) || 'bar',
      title: (existing && existing.title) || '',
      range: (existing && existing.range) || opts.initialRange || 'A1:B9',
      labelsRange: (existing && existing.labelsRange) || ''
    };
    var overlay = mk('div', (opts.container ? 'position:absolute;' : 'position:fixed;') +
      'inset:0;background:rgba(20,24,32,.45);z-index:1200;display:flex;align-items:center;' +
      'justify-content:center;padding:16px;box-sizing:border-box;' +
      'font-family:system-ui,"Microsoft JhengHei",sans-serif;');
    overlay.className = 'ksh-chart-overlay';
    if (opts.container && !opts.container.style.position) opts.container.style.position = 'relative';
    var panel = mk('div', 'background:var(--kos-bg,#fff);color:var(--kos-text,#222);border-radius:10px;' +
      'box-shadow:0 18px 50px rgba(0,0,0,.35);width:min(720px,96vw);max-height:94%;overflow:auto;' +
      'padding:16px 18px;box-sizing:border-box;', null, overlay);
    var head = mk('div', 'display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;', null, panel);
    mk('div', 'font-size:16px;font-weight:700;', existing ? '編輯圖表' : '插入圖表', head);
    var closeX = mk('button', 'border:0;background:transparent;font-size:15px;cursor:pointer;color:inherit;padding:4px 8px;', '✕', head);
    closeX.type = 'button'; closeX.title = '取消';
    var body = mk('div', 'display:flex;gap:16px;flex-wrap:wrap;', null, panel);
    var left = mk('div', 'flex:0 0 218px;display:flex;flex-direction:column;gap:10px;', null, body);
    var right = mk('div', 'flex:1 1 340px;min-width:280px;', null, body);

    mk('div', LBL, '圖表類型', left);
    var typeRow = mk('div', 'display:flex;gap:8px;', null, left);
    var typeBtns = {};
    [['bar', '長條圖'], ['line', '折線圖'], ['pie', '圓餅圖']].forEach(function (pair) {
      var btn = mk('button', 'flex:1;padding:6px 2px 4px;border:2px solid var(--kos-border,#ccc);' +
        'border-radius:8px;background:var(--kos-surface,#fff);color:inherit;cursor:pointer;font-size:12px;', null, typeRow);
      btn.type = 'button';
      var mini = mk('canvas', 'width:100%;height:44px;display:block;pointer-events:none;', null, btn);
      mk('div', 'margin-top:3px;pointer-events:none;', pair[1], btn);
      btn.addEventListener('click', function () { state.type = pair[0]; refresh(); });
      typeBtns[pair[0]] = { btn: btn, mini: mini };
    });
    function field(labelText, placeholder, value) {
      var wrap = mk('label', 'display:flex;flex-direction:column;gap:4px;' + LBL, null, left);
      mk('span', '', labelText, wrap);
      var input = mk('input', 'padding:7px 9px;border:1px solid var(--kos-border,#ccc);border-radius:6px;' +
        'background:var(--kos-surface,#fff);color:var(--kos-text,#222);font-size:13px;box-sizing:border-box;width:100%;', null, wrap);
      input.type = 'text'; input.placeholder = placeholder; input.value = value; input.spellcheck = false;
      return input;
    }
    var titleInput = field('圖表標題', '（選填）例如：每月銷售額', state.title);
    var rangeInput = field('資料範圍（第一列數列名稱、第一欄類別）', '例如 A1:B9', state.range);
    var labelsInput = field('類別標籤範圍', '（選填）例如 A2:A9', state.labelsRange);
    mk('div', LBL + 'line-height:1.55;',
      '圓餅圖只使用第一個數列。範圍可跨多欄形成多數列，空白或文字儲存格會視為缺值。', left);
    var warn = mk('div', 'font-size:12px;color:#c62828;min-height:16px;', '', left);
    mk('div', LBL + 'margin-bottom:4px;', '預覽', right);
    var preview = mk('canvas', 'width:100%;height:300px;display:block;border-radius:6px;', null, right);
    var footer = mk('div', 'display:flex;justify-content:flex-end;gap:8px;margin-top:16px;', null, panel);
    var cancelBtn = mk('button', BTN, '取消', footer); cancelBtn.type = 'button';
    var okBtn = mk('button', 'padding:8px 20px;border:0;border-radius:7px;background:#2f7ed8;color:#fff;' +
      'cursor:pointer;font-size:13px;font-weight:600;', existing ? '套用' : '插入', footer);
    okBtn.type = 'button';

    function currentConfig() {
      return {
        id: (existing && existing.id) || ('chart-' + Date.now().toString(36) +
          Math.floor(Math.random() * 1e6).toString(36)),
        type: state.type, title: state.title.trim(),
        range: state.range.trim().toUpperCase(),
        labelsRange: state.labelsRange.trim() ? state.labelsRange.trim().toUpperCase() : undefined,
        x: existing && typeof existing.x === 'number' ? existing.x : 0,
        y: existing && typeof existing.y === 'number' ? existing.y : 0,
        w: (existing && existing.w) || 480, h: (existing && existing.h) || 320
      };
    }
    function refresh() {
      Object.keys(typeBtns).forEach(function (t) {
        typeBtns[t].btn.style.borderColor = t === state.type ? '#2f7ed8' : '';
        typeBtns[t].btn.style.background = t === state.type ? 'rgba(47,126,216,.10)' : '';
      });
      state.title = titleInput.value; state.range = rangeInput.value; state.labelsRange = labelsInput.value;
      var rg = parseRange(state.range);
      var data = rg ? chartData(currentConfig(), sheet) : { series: [] };
      var hasNum = data.series.some(function (s) { return s.values.some(function (v) { return v !== null; }); });
      warn.textContent = !rg ? '資料範圍格式不正確，請輸入如 A1:B9。'
        : !hasNum ? '此範圍沒有數值資料，仍可插入，之後填入數值即會顯示。' : '';
      okBtn.disabled = !rg;
      okBtn.style.opacity = rg ? '1' : '.45';
      renderChart(preview, currentConfig(), sheet);
    }
    [titleInput, rangeInput, labelsInput].forEach(function (input) {
      input.addEventListener('input', refresh);
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !okBtn.disabled) { e.preventDefault(); confirm(); }
        e.stopPropagation();
      });
    });
    var closed = false;
    function close() {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey, true);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }
    function cancel() { close(); if (typeof opts.onCancel === 'function') opts.onCancel(); }
    function confirm() {
      if (!parseRange(state.range)) return;
      var cfg = currentConfig();
      close();
      if (typeof opts.onDone === 'function') opts.onDone(cfg);
    }
    function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); } }
    document.addEventListener('keydown', onKey, true);
    closeX.addEventListener('click', cancel);
    cancelBtn.addEventListener('click', cancel);
    okBtn.addEventListener('click', confirm);
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) cancel(); });
    (opts.container || document.body).appendChild(overlay);
    var demo = sampleSheet();
    Object.keys(typeBtns).forEach(function (t) {
      renderChart(typeBtns[t].mini, { type: t, title: '', range: 'A1:C5' }, demo);
    });
    refresh();
    setTimeout(function () { try { rangeInput.focus(); rangeInput.select(); } catch (e) { /* ignore */ } }, 0);
    return { el: overlay, close: close };
  }

  KOS.sheetCharts = {
    renderChart: renderChart,
    chartData: chartData,
    openChartDialog: openChartDialog,
    parseRange: parseRange
  };
})();
