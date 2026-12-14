var KOS = globalThis.KOS || (globalThis.KOS = {});
/* WhiskyBoss Sheet 網格 UI：虛擬化渲染（52 欄 x 200 列）、選取/編輯/填滿把手、
   格式化、條件格式、凍結窗格、排序/篩選、圖表疊加、CSV、復原/重做、VFS 存讀。
   所有狀態都在 open() closure 內，支援多視窗實例。 */
(function () {
  'use strict'; var COLS = 52, ROWS = 200; var DEF_COL_W = 88, DEF_ROW_H = 22, HEAD_W = 48, HEAD_H = 24;
  var NUM_FORMATS = [
    ['general', '一般'], ['#,##0.00', '數字'], ['NT$#,##0', '貨幣 NT$'],
    ['0.00%', '百分比'], ['yyyy-mm-dd', '日期'], ['scientific', '科學記號']
  ];
  function injectStyle() {
    if (typeof document === 'undefined' || document.getElementById('kos-sheet-style')) return;
    var st = document.createElement('style'); st.id = 'kos-sheet-style';
    st.textContent = [
      '.ksh-root{display:flex;flex-direction:column;height:100%;min-height:0;position:relative;',
      'font:13px system-ui,"Microsoft JhengHei",sans-serif;color:var(--kos-text,#222);', 'background:var(--kos-bg,#f3f3f3);outline:none;overflow:hidden}',
      '.ksh-root *{box-sizing:border-box}', '.ksh-bar{display:flex;align-items:center;gap:4px;padding:5px 8px;flex-wrap:wrap;',
      'background:var(--kos-surface,#fafafa);border-bottom:1px solid var(--kos-border,#ddd)}', '.ksh-btn{border:1px solid transparent;background:transparent;color:inherit;cursor:pointer;',
      'padding:4px 8px;border-radius:5px;font-size:13px;line-height:1.25;white-space:nowrap}', '.ksh-btn:hover{background:rgba(47,126,216,.12)}',
      '.ksh-btn.on{background:rgba(47,126,216,.22);border-color:#2f7ed8}', '.ksh-btn:disabled{opacity:.4;cursor:default}',
      '.ksh-sep{width:1px;height:20px;background:var(--kos-border,#ddd);margin:0 3px;flex:0 0 auto}', '.ksh-select,.ksh-input{padding:4px 6px;border:1px solid var(--kos-border,#ccc);border-radius:5px;',
      'background:var(--kos-surface,#fff);color:var(--kos-text,#222);font-size:13px}', '.ksh-color{width:30px;height:26px;padding:1px;border:1px solid var(--kos-border,#ccc);',
      'border-radius:5px;background:var(--kos-surface,#fff);cursor:pointer}', '.ksh-clabel{font-size:11px;color:var(--kos-muted,#666);display:flex;align-items:center;gap:2px}',
      '.ksh-formulabar{display:flex;align-items:center;gap:6px;padding:4px 8px;',
      'background:var(--kos-surface,#fff);border-bottom:1px solid var(--kos-border,#ddd)}', '.ksh-namebox{width:86px;text-align:center;font-weight:600}',
      '.ksh-fx{font-style:italic;color:var(--kos-muted,#888);font-family:Georgia,serif}', '.ksh-formula{flex:1;min-width:60px}', '.ksh-main{flex:1;min-height:0;display:grid;grid-template-columns:48px 1fr;',
      'grid-template-rows:24px 1fr;position:relative;background:var(--kos-surface,#fff)}', '.ksh-corner{background:var(--kos-surface-muted,#f0f0f0);border-right:1px solid #c9c9c9;',
      'border-bottom:1px solid #c9c9c9;cursor:pointer;position:relative;z-index:40}', '.ksh-corner:hover{background:rgba(47,126,216,.18)}',
      '.ksh-colhead,.ksh-rowhead{overflow:hidden;position:relative;', 'background:var(--kos-surface-muted,#f0f0f0);z-index:35}',
      '.ksh-colhead{border-bottom:1px solid #c9c9c9}', '.ksh-rowhead{border-right:1px solid #c9c9c9}',
      '.ksh-headinner{position:absolute;left:0;top:0;will-change:transform}', '.ksh-hcell{position:absolute;display:flex;align-items:center;justify-content:center;',
      'font-size:12px;color:var(--kos-muted,#555);user-select:none;overflow:hidden;', 'border-right:1px solid #d5d5d5;border-bottom:1px solid #d5d5d5;cursor:pointer}',
      '.ksh-hcell.sel{background:rgba(47,126,216,.28);color:var(--kos-text,#222);font-weight:700}',
      '.ksh-scroll{overflow:auto;position:relative;background:var(--kos-surface,#fff)}', '.ksh-spacer{position:relative}',
      '.ksh-cell{position:absolute;overflow:hidden;white-space:nowrap;padding:2px 5px;', 'border-right:1px solid #e2e2e2;border-bottom:1px solid #e2e2e2;',
      'background:var(--kos-surface,#fff);line-height:1.35;cursor:cell;user-select:none}', '.ksh-cell.sel{background:rgba(47,126,216,.14)}',
      '.ksh-cell.err{color:#c62828;font-weight:600}', '.ksh-cell.bordered{border:1px solid #8a8a8a}',
      '.ksh-selrect{position:absolute;border:2px solid #2f7ed8;pointer-events:none;z-index:12;', 'background:rgba(47,126,216,.06)}',
      '.ksh-fillhandle{position:absolute;width:9px;height:9px;background:#2f7ed8;', 'border:1.5px solid #fff;cursor:crosshair;z-index:14}',
      '.ksh-fillpreview{position:absolute;border:1.5px dashed #2f7ed8;pointer-events:none;z-index:13;', 'background:rgba(47,126,216,.10);display:none}',
      '.ksh-editor{position:absolute;z-index:60;border:2px solid #2f7ed8;padding:2px 5px;', 'font:13px system-ui,"Microsoft JhengHei",sans-serif;background:#fff;color:#222;outline:none}',
      '.ksh-frozen{position:absolute;overflow:hidden;z-index:30;background:var(--kos-surface,#fff)}', '.ksh-frozen-rows{box-shadow:0 2px 4px rgba(0,0,0,.14)}',
      '.ksh-frozen-cols{box-shadow:2px 0 4px rgba(0,0,0,.14)}', '.ksh-chart{position:absolute;z-index:20;background:#fff;border:1px solid #c9c9c9;',
      'box-shadow:0 3px 12px rgba(0,0,0,.18);cursor:move}', '.ksh-chart.sel{outline:2px solid #2f7ed8;outline-offset:1px}',
      '.ksh-chart canvas{display:block;width:100%;height:100%}', '.ksh-chart-resize{position:absolute;right:-5px;bottom:-5px;width:13px;height:13px;',
      'background:#2f7ed8;border:2px solid #fff;border-radius:50%;cursor:nwse-resize;z-index:2}', '.ksh-filterbtn{position:absolute;right:1px;top:1px;border:1px solid #bbb;background:#f4f4f4;',
      'border-radius:3px;font-size:9px;line-height:1;padding:2px 3px;cursor:pointer;color:#333;z-index:3}', '.ksh-filterbtn.active{background:#2f7ed8;color:#fff;border-color:#2f7ed8}',
      '.ksh-bottom{display:flex;align-items:stretch;gap:6px;padding:0 8px;min-height:32px;', 'background:var(--kos-surface,#fafafa);border-top:1px solid var(--kos-border,#ddd)}',
      '.ksh-tabs{display:flex;align-items:flex-end;gap:2px;overflow-x:auto;max-width:46%}', '.ksh-tab{border:1px solid var(--kos-border,#ccc);border-bottom:0;background:var(--kos-surface-muted,#eee);',
      'padding:5px 12px;border-radius:7px 7px 0 0;cursor:pointer;white-space:nowrap;color:inherit;', 'font-size:13px;display:flex;gap:6px;align-items:center}',
      '.ksh-tab.on{background:var(--kos-surface,#fff);font-weight:700;box-shadow:inset 0 2px 0 #2f7ed8}', '.ksh-tabx{border:0;background:transparent;cursor:pointer;color:var(--kos-muted,#888);padding:0 1px}',
      '.ksh-status{flex:1;display:flex;align-items:center;gap:14px;justify-content:flex-end;', 'font-size:12px;color:var(--kos-muted,#666);white-space:nowrap;overflow:hidden}',
      '.ksh-modal-overlay{position:absolute;inset:0;background:rgba(20,24,32,.45);z-index:200;', 'display:flex;align-items:center;justify-content:center;padding:14px}',
      '.ksh-modal{background:var(--kos-bg,#fff);color:var(--kos-text,#222);border-radius:10px;',
      'box-shadow:0 18px 50px rgba(0,0,0,.35);width:min(560px,96%);max-height:92%;overflow:auto;padding:16px 18px}', '.ksh-modal h3{margin:0 0 12px;font-size:16px}',
      '.ksh-modal .row{display:flex;gap:8px;align-items:center;margin:8px 0;flex-wrap:wrap}', '.ksh-modal label{font-size:12px;color:var(--kos-muted,#666)}',
      '.ksh-list{border:1px solid var(--kos-border,#ccc);border-radius:7px;max-height:260px;overflow:auto}', '.ksh-listitem{padding:7px 10px;cursor:pointer;display:flex;justify-content:space-between;gap:10px}',
      '.ksh-listitem:hover,.ksh-listitem.sel{background:rgba(47,126,216,.14)}', '.ksh-primary{background:#2f7ed8!important;color:#fff!important;border-color:#2f7ed8!important;font-weight:600}',
      '.ksh-danger{background:#c62828!important;color:#fff!important;border-color:#c62828!important}', '.ksh-findpanel{position:absolute;top:96px;right:14px;z-index:150;width:320px;',
      'background:var(--kos-bg,#fff);color:var(--kos-text,#222);border:1px solid var(--kos-border,#ccc);', 'border-radius:10px;box-shadow:0 12px 34px rgba(0,0,0,.28);padding:12px 14px;display:none}',
      '.ksh-findpanel .row{display:flex;gap:6px;align-items:center;margin:7px 0}',
      '.ksh-findpanel input[type=text]{flex:1;min-width:0}'
    ].join('\n'); (document.head || document.documentElement).appendChild(st);
  }
  /* ---------- 無狀態小工具（引擎缺席時亦可運作） ---------- */
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function el(tag, cls, text, parent) {
    var e = document.createElement(tag); if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text; if (parent) parent.appendChild(e);
    return e;
  }
  function colName(i) {
    if (KOS.sheet && KOS.sheet.colName) { try { return KOS.sheet.colName(i); } catch (e) { /* fall */ } }
    var s = ''; i += 1;
    while (i > 0) { var m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
    return s;
  }
  function colIndex(name) {
    if (KOS.sheet && KOS.sheet.colIndex) { try { return KOS.sheet.colIndex(name); } catch (e) { /* fall */ } }
    var n = 0; name = String(name).toUpperCase(); for (var i = 0; i < name.length; i++) n = n * 26 + (name.charCodeAt(i) - 64);
    return n - 1;
  }
  function refName(c, r) { return colName(c) + (r + 1); }
  function parseRef(str) {
    if (KOS.sheet && KOS.sheet.parseRef) {
      try { var p = KOS.sheet.parseRef(str); if (p) return { col: p.col, row: p.row }; } catch (e) { /* fall */ }
    }
    var m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(String(str || '').trim());
    return m ? { col: colIndex(m[1]), row: parseInt(m[2], 10) - 1 } : null;
  }
  function parseRangeStr(str) {
    var parts = String(str || '').trim().split(':');
    if (parts.length === 1) {
      var p = parseRef(parts[0]);
      return p ? { c1: p.col, r1: p.row, c2: p.col, r2: p.row } : null;
    }
    if (parts.length !== 2) return null; var a = parseRef(parts[0]), b = parseRef(parts[1]); if (!a || !b) return null;
    return { c1: Math.min(a.col, b.col), r1: Math.min(a.row, b.row),
      c2: Math.max(a.col, b.col), r2: Math.max(a.row, b.row) };
  }
  function rangeStr(rg) {
    return rg.c1 === rg.c2 && rg.r1 === rg.r2
      ? refName(rg.c1, rg.r1) : refName(rg.c1, rg.r1) + ':' + refName(rg.c2, rg.r2);
  }
  function adjustFormula(raw, dCol, dRow) {
    if (KOS.sheet && KOS.sheet.adjustFormula) {
      try { return KOS.sheet.adjustFormula(raw, dCol, dRow); } catch (e) { /* fall */ }
    }
    if (!raw || raw.charAt(0) !== '=') return raw;
    return raw.replace(/(\$?)([A-Za-z]{1,3})(\$?)(\d+)(\()?/g,
      function (m, dc, col, dr, row, paren) {
        if (paren) return m; var c = colIndex(col) + (dc ? 0 : dCol);
        var r = parseInt(row, 10) - 1 + (dr ? 0 : dRow); if (c < 0 || r < 0) return '#REF!'; return dc + colName(c) + dr + (r + 1);
      });
  }
  function isErrorVal(v) { return !!(v && typeof v === 'object' && (v.isError || v.code)); }
  function trimNum(v) { return String(Math.round(v * 1e10) / 1e10); }
  function groupNum(v, dec) {
    var neg = v < 0, a = Math.abs(v).toFixed(dec), parts = a.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + parts.join('.');
  }
  function excelDate(v) {
    var ms = Date.UTC(1899, 11, 30) + Math.round(v) * 86400000; var d = new Date(ms);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
  }
  function ownFormat(value, numFmt) {
    if (value === null || value === undefined) return ''; if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
    if (typeof value !== 'number') return String(value); var f = String(numFmt || '').toLowerCase();
    if (!f || f === 'general' || f === '一般') return trimNum(value);
    if (f.indexOf('%') >= 0 || f === 'percent' || f === '百分比') return (value * 100).toFixed(2) + '%';
    if (f.indexOf('nt$') >= 0 || f === 'currency' || f === '貨幣') return 'NT$' + groupNum(value, 0);
    if (f.indexOf('yyyy') >= 0 || f === 'date' || f === '日期') return excelDate(value);
    if (f.indexOf('e+') >= 0 || f === 'scientific' || f === '科學記號') return value.toExponential(2).toUpperCase();
    if (f.indexOf('0.00') >= 0 || f === 'number' || f === '數字') return groupNum(value, 2);
    if (f.indexOf('#,##0') >= 0) return groupNum(value, 0); return trimNum(value);
  }
  function displayValue(value, numFmt) {
    if (isErrorVal(value)) return value.code || '#ERROR!'; if (value === null || value === undefined) return '';
    if (KOS.sheet && KOS.sheet.formatValue) {
      try {
        var out = KOS.sheet.formatValue(value, numFmt);
        if (out !== null && out !== undefined) {
          out = String(out);
          /* 引擎若不認得我們的格式碼會原樣回傳數字，此時改用自有格式化 */
          if (numFmt && typeof value === 'number' && out === String(value)) return ownFormat(value, numFmt);
          return out;
        }
      } catch (e) { /* fall */ }
    }
    return ownFormat(value, numFmt);
  }
  function cloneFmt(fmt) {
    var out = {};
    if (fmt) Object.keys(fmt).forEach(function (k) { out[k] = fmt[k]; });
    return out;
  }
  function fmtIsDefault(fmt) {
    if (!fmt) return true;
    return !fmt.bold && !fmt.italic && !fmt.underline && !fmt.color && !fmt.bg &&
      !fmt.align && (!fmt.numFmt || fmt.numFmt === 'general') && !fmt.border;
  }
  function csvEscape(s) {
    s = String(s === null || s === undefined ? '' : s); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function parseCSV(text) {
    var rows = [], row = [], cur = '', quoted = false, i, ch; text = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    for (i = 0; i < text.length; i++) {
      ch = text.charAt(i);
      if (quoted) {
        if (ch === '"') {
          if (text.charAt(i + 1) === '"') { cur += '"'; i++; } else quoted = false;
        } else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') { row.push(cur); cur = ''; }
      else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
      else cur += ch;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows;
  }
  /* 引擎未載入時的最小後備（正式環境由 sheet-engine 提供完整實作） */
  function basicSheet(name) {
    var sh = { name: name, cells: new Map(), colWidths: {}, rowHeights: {},
      charts: [], condFormats: [], freeze: { rows: 0, cols: 0 } };
    attachSheetMethods(sh); return sh;
  }
  function attachSheetMethods(sh) {
    if (!sh.cells || typeof sh.cells.get !== 'function') {
      var map = new Map();
      if (sh.cells) Object.keys(sh.cells).forEach(function (k) { map.set(k, sh.cells[k]); });
      sh.cells = map;
    }
    if (!sh.colWidths) sh.colWidths = {}; if (!sh.rowHeights) sh.rowHeights = {};
    if (!Array.isArray(sh.charts)) sh.charts = []; if (!Array.isArray(sh.condFormats)) sh.condFormats = [];
    if (!sh.freeze) sh.freeze = { rows: 0, cols: 0 };
    if (typeof sh.getCell !== 'function') {
      sh.getCell = function (ref) { return sh.cells.get(ref) || null; };
    }
    if (typeof sh.get !== 'function') {
      sh.get = function (ref) {
        var cell = sh.cells.get(ref); if (!cell) return null;
        if (cell.error) return { isError: true, code: cell.error };
        return cell.value === undefined ? null : cell.value;
      };
    }
    if (typeof sh.set !== 'function') {
      sh.set = function (ref, raw) {
        var old = sh.cells.get(ref);
        var cell = { raw: raw, fmt: old ? old.fmt : {}, value: null, error: null };
        if (raw === '' || raw === null || raw === undefined) cell.value = null;
        else if (typeof raw === 'number' || typeof raw === 'boolean') cell.value = raw;
        else if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(String(raw).trim())) cell.value = Number(raw);
        else if (/^(true|false)$/i.test(String(raw).trim())) cell.value = /^true$/i.test(String(raw).trim());
        else cell.value = String(raw);
        sh.cells.set(ref, cell);
      };
    }
    if (typeof sh.clear !== 'function') sh.clear = function (ref) { sh.cells.delete(ref); };
    if (typeof sh.recalc !== 'function') sh.recalc = function () { };
    return sh;
  }
  function attachWorkbookMethods(wb) {
    if (!Array.isArray(wb.sheets)) wb.sheets = []; wb.sheets.forEach(attachSheetMethods); if (typeof wb.active !== 'number') wb.active = 0;
    if (typeof wb.addSheet !== 'function') {
      wb.addSheet = function (name) {
        var sh = basicSheet(name || ('工作表' + (wb.sheets.length + 1))); wb.sheets.push(sh); return sh;
      };
    }
    if (typeof wb.removeSheet !== 'function') {
      wb.removeSheet = function (i) { wb.sheets.splice(i, 1); };
    }
    if (typeof wb.renameSheet !== 'function') {
      wb.renameSheet = function (i, name) { if (wb.sheets[i]) wb.sheets[i].name = name; };
    }
    if (typeof wb.getSheet !== 'function') {
      wb.getSheet = function (name) {
        for (var i = 0; i < wb.sheets.length; i++) if (wb.sheets[i].name === name) return wb.sheets[i];
        return null;
      };
    }
    if (typeof wb.recalc !== 'function') {
      wb.recalc = function () { wb.sheets.forEach(function (s) { if (s.recalc) s.recalc(); }); };
    }
    return wb;
  }
  function createWorkbook() {
    if (KOS.sheet && KOS.sheet.createWorkbook) {
      try { return attachWorkbookMethods(KOS.sheet.createWorkbook()); } catch (e) { /* fall */ }
    }
    var wb = { sheets: [basicSheet('工作表1')], active: 0 };
    return attachWorkbookMethods(wb);
  }
  function serializeWB(wb) {
    if (KOS.sheet && KOS.sheet.serialize) return KOS.sheet.serialize(wb);
    return JSON.stringify({
      app: 'kavalan-sheet', version: 1, active: wb.active,
      sheets: wb.sheets.map(function (sh) {
        var cells = {};
        sh.cells.forEach(function (cell, ref) {
          cells[ref] = { raw: cell.raw, fmt: cell.fmt || {} };
        });
        return { name: sh.name, cells: cells, colWidths: sh.colWidths,
          rowHeights: sh.rowHeights, charts: sh.charts,
          condFormats: sh.condFormats, freeze: sh.freeze };
      })
    });
  }
  function deserializeWB(str) {
    if (KOS.sheet && KOS.sheet.deserialize) return attachWorkbookMethods(KOS.sheet.deserialize(str));
    var data = JSON.parse(str);
    var wb = { sheets: [], active: data.active || 0 };
    (data.sheets || []).forEach(function (sd) {
      var sh = basicSheet(sd.name || '工作表1'); sh.colWidths = sd.colWidths || {}; sh.rowHeights = sd.rowHeights || {};
      sh.charts = sd.charts || []; sh.condFormats = sd.condFormats || [];
      sh.freeze = sd.freeze || { rows: 0, cols: 0 };
      Object.keys(sd.cells || {}).forEach(function (ref) {
        var cd = sd.cells[ref] || {}; sh.set(ref, cd.raw === undefined ? '' : cd.raw); var cell = sh.getCell(ref); if (cell) cell.fmt = cd.fmt || {};
      });
      wb.sheets.push(sh);
    });
    if (!wb.sheets.length) wb.sheets.push(basicSheet('工作表1')); return attachWorkbookMethods(wb);
  }
  function sheetToCSV(sh) {
    if (KOS.sheet && KOS.sheet.toCSV) {
      try { return KOS.sheet.toCSV(sh); } catch (e) { /* fall */ }
    }
    var maxC = -1, maxR = -1;
    sh.cells.forEach(function (cell, ref) {
      var p = parseRef(ref);
      if (p && cell.raw !== '' && cell.raw !== null && cell.raw !== undefined) {
        maxC = Math.max(maxC, p.col); maxR = Math.max(maxR, p.row);
      }
    });
    var lines = [];
    for (var r = 0; r <= maxR; r++) {
      var vals = [];
      for (var c = 0; c <= maxC; c++) {
        var v = null;
        try { v = sh.get(refName(c, r)); } catch (e) { v = null; }
        vals.push(csvEscape(isErrorVal(v) ? v.code : v));
      }
      lines.push(vals.join(','));
    }
    return lines.join('\n');
  }
  function sheetFromCSV(text, name) {
    if (KOS.sheet && KOS.sheet.fromCSV) {
      try {
        var sh = attachSheetMethods(KOS.sheet.fromCSV(text)); if (name) sh.name = name; return sh;
      } catch (e) { /* fall */ }
    }
    var out = basicSheet(name || '匯入資料');
    parseCSV(text).forEach(function (row, r) {
      row.forEach(function (v, c) { if (v !== '') out.set(refName(c, r), v); });
    });
    return out;
  }
  function notify(title, body) {
    if (KOS.notify) { try { KOS.notify(title, body, '📊'); } catch (e) { /* ignore */ } }
  }
  /* ================= App ================= */
  function open(args, win) {
    injectStyle(); args = args || {};
    if (typeof args === 'string') args = { path: args };
    var wb = createWorkbook(); var filePath = null, dirty = false, forceClose = false;
    if (args.path) {
      try {
        wb = deserializeWB(KOS.fs.read(args.path)); filePath = args.path;
      } catch (e) {
        notify('無法開啟檔案', args.path + '：' + (e && e.message ? e.message : e)); wb = createWorkbook();
      }
    }
    if (!wb.sheets.length) wb.addSheet('工作表1');
    if (!filePath && wb.sheets.length === 1 && /^Sheet\s*1$/i.test(wb.sheets[0].name || '')) {
      try { wb.renameSheet(0, '工作表1'); } catch (e) { wb.sheets[0].name = '工作表1'; }
    }
    wb.active = clamp(wb.active || 0, 0, wb.sheets.length - 1);
    /* ---- 狀態（全部在 closure 內，多實例互不干擾） ---- */
    var sel = { anchor: { c: 0, r: 0 }, focus: { c: 0, r: 0 } };
    var viewState = {};            /* sheetIndex -> {sel, scrollLeft, scrollTop} */
    var zoom = 1;
    var editing = null;            /* {c, r, input, original} */
    var clipboard = null;          /* {cells, cut, srcC, srcR, tsv} */
    var undoStack = [], redoStack = [];
    var filter = null;             /* {rg, criteria:{col:Set}, hidden:Set} */
    var selectedChartId = null; var dataVersion = 0, chartsRenderedVersion = -1, chartsGeomKey = '';
    var lastFind = null; var colX = [], colW = [], rowY = [], rowH = [], totalW = 0, totalH = 0; var renderQueued = false, lastWindowKey = '';
    function sheet() { return wb.sheets[wb.active]; }
    function selRange() {
      return { c1: Math.min(sel.anchor.c, sel.focus.c), r1: Math.min(sel.anchor.r, sel.focus.r),
        c2: Math.max(sel.anchor.c, sel.focus.c), r2: Math.max(sel.anchor.r, sel.focus.r) };
    }
    function activeRef() { return refName(sel.anchor.c, sel.anchor.r); }
    function cellAt(c, r) {
      try { return sheet().getCell(refName(c, r)); } catch (e) { return null; }
    }
    function valueAt(c, r) {
      try { return sheet().get(refName(c, r)); } catch (e) { return null; }
    }
    function rawAt(c, r) {
      var cell = cellAt(c, r); return cell && cell.raw !== null && cell.raw !== undefined ? String(cell.raw) : '';
    }
    function usedBounds(sh) {
      var b = null;
      (sh || sheet()).cells.forEach(function (cell, ref) {
        if (!cell || cell.raw === '' || cell.raw === null || cell.raw === undefined) return; var p = parseRef(ref);
        if (!p) return;
        if (!b) b = { c1: p.col, r1: p.row, c2: p.col, r2: p.row };
        else {
          b.c1 = Math.min(b.c1, p.col); b.r1 = Math.min(b.r1, p.row); b.c2 = Math.max(b.c2, p.col); b.r2 = Math.max(b.r2, p.row);
        }
      });
      return b;
    }
    /* ---- DOM 骨架 ---- */
    var root = el('div', 'ksh-root'); root.tabIndex = 0; win.body.appendChild(root); var bar1 = el('div', 'ksh-bar', null, root);
    var bar2 = el('div', 'ksh-bar', null, root); var formulaBar = el('div', 'ksh-formulabar', null, root);
    var nameBox = el('input', 'ksh-input ksh-namebox', null, formulaBar);
    nameBox.type = 'text'; nameBox.title = '名稱方塊：輸入儲存格或範圍（如 B12、A1:B9）後按 Enter'; nameBox.spellcheck = false;
    el('span', 'ksh-fx', 'fx', formulaBar); var formulaInput = el('input', 'ksh-input ksh-formula', null, formulaBar);
    formulaInput.type = 'text'; formulaInput.spellcheck = false; formulaInput.title = '公式列：編輯目前儲存格內容，Enter 確認、Esc 取消';
    var main = el('div', 'ksh-main', null, root); var corner = el('div', 'ksh-corner', null, main);
    corner.title = '選取全部'; var colHead = el('div', 'ksh-colhead', null, main);
    var colHeadInner = el('div', 'ksh-headinner', null, colHead); var rowHead = el('div', 'ksh-rowhead', null, main);
    var rowHeadInner = el('div', 'ksh-headinner', null, rowHead); var scroller = el('div', 'ksh-scroll', null, main);
    var spacer = el('div', 'ksh-spacer', null, scroller); var cellsLayer = el('div', '', null, spacer);
    var selRect = el('div', 'ksh-selrect', null, spacer); var fillPreview = el('div', 'ksh-fillpreview', null, spacer);
    var chartLayer = el('div', '', null, spacer); var fillHandle = el('div', 'ksh-fillhandle', null, spacer);
    fillHandle.title = '拖曳填滿（複製公式 / 數列）'; var frozenRowsEl = el('div', 'ksh-frozen ksh-frozen-rows', null, main);
    var frozenColsEl = el('div', 'ksh-frozen ksh-frozen-cols', null, main); var frozenCornerEl = el('div', 'ksh-frozen', null, main);
    var bottom = el('div', 'ksh-bottom', null, root); var tabsEl = el('div', 'ksh-tabs', null, bottom);
    var statusEl = el('div', 'ksh-status', null, bottom); var csvFileInput = el('input', '', null, root);
    csvFileInput.type = 'file'; csvFileInput.accept = '.csv,text/csv,text/plain'; csvFileInput.style.display = 'none';
    function btn(parent, label, title, fn, keepFocus) {
      var b = el('button', 'ksh-btn', label, parent); b.type = 'button'; if (title) b.title = title;
      if (keepFocus !== false) b.addEventListener('mousedown', function (e) { e.preventDefault(); });
      b.addEventListener('click', function (e) { fn(e); });
      return b;
    }
    function sep(parent) { el('span', 'ksh-sep', null, parent); }
    var btnOpen = btn(bar1, '📂 開啟', '開啟 .sheet 檔案', function () { openFileDialog(); });
    var btnSave = btn(bar1, '💾 儲存', '儲存 (Ctrl+S)', function () { saveWorkbook(); });
    btn(bar1, '另存新檔', '另存新檔', function () { saveAsDialog(); });
    sep(bar1);
    var btnUndo = btn(bar1, '↩ 復原', '復原 (Ctrl+Z)', function () { undo(); });
    var btnRedo = btn(bar1, '↪ 重做', '重做 (Ctrl+Y)', function () { redo(); });
    sep(bar1);
    btn(bar1, 'fx 函數', '插入函數', function () { functionPicker(); });
    btn(bar1, '📊 插入圖表', '以目前選取範圍插入圖表', function () { insertChart(); });
    btn(bar1, '🔍 尋找', '尋找與取代 (Ctrl+F)', function () { toggleFind(true); });
    sep(bar1);
    btn(bar1, '排序', '排序選取範圍', function () { sortDialog(); });
    var btnFilter = btn(bar1, '篩選', '切換自動篩選', function () { toggleFilter(); });
    var freezeSelect = el('select', 'ksh-select', null, bar1); freezeSelect.title = '凍結窗格';
    [['', '凍結窗格…'], ['row', '凍結首列'], ['col', '凍結首欄'],
     ['here', '凍結目前位置'], ['none', '取消凍結']].forEach(function (pair) {
      var o = el('option', '', pair[1], freezeSelect); o.value = pair[0];
    });
    freezeSelect.addEventListener('change', function () {
      applyFreeze(freezeSelect.value); freezeSelect.value = ''; root.focus();
    });
    btn(bar1, '條件格式', '條件式格式化', function () { condFormatDialog(); });
    sep(bar1);
    btn(bar1, 'CSV 匯入', '匯入 CSV 為新工作表', function () { csvFileInput.click(); });
    btn(bar1, 'CSV 匯出', '匯出目前工作表為 CSV', function () { exportCSV(); });
    void btnOpen; void btnSave;
    var btnBold = btn(bar2, 'B', '粗體 (Ctrl+B)', function () { toggleFmt('bold'); });
    btnBold.style.fontWeight = '800';
    var btnItalic = btn(bar2, 'I', '斜體 (Ctrl+I)', function () { toggleFmt('italic'); });
    btnItalic.style.fontStyle = 'italic';
    var btnUnderline = btn(bar2, 'U', '底線 (Ctrl+U)', function () { toggleFmt('underline'); });
    btnUnderline.style.textDecoration = 'underline'; sep(bar2);
    function colorControl(label, title, apply) {
      var wrap = el('label', 'ksh-clabel', label, bar2); var input = el('input', 'ksh-color', null, wrap);
      input.type = 'color'; input.title = title;
      input.addEventListener('change', function () { apply(input.value); root.focus(); });
      return input;
    }
    var fontColorInput = colorControl('字體', '字體顏色', function (v) { setFmt({ color: v }); });
    var bgColorInput = colorControl('背景', '背景顏色', function (v) { setFmt({ bg: v }); });
    btn(bar2, '清除格式', '清除選取範圍格式', function () { clearFormats(); });
    sep(bar2); var alignBtns = {};
    [['left', '⬅', '靠左對齊'], ['center', '↔', '置中對齊'], ['right', '➡', '靠右對齊']]
      .forEach(function (t) {
        alignBtns[t[0]] = btn(bar2, t[1], t[2], function () { setFmt({ align: t[0] }); });
      });
    sep(bar2); el('label', 'ksh-clabel', '數字格式', bar2); var numFmtSelect = el('select', 'ksh-select', null, bar2); numFmtSelect.title = '數字格式';
    NUM_FORMATS.forEach(function (pair) {
      var o = el('option', '', pair[1], numFmtSelect); o.value = pair[0];
    });
    numFmtSelect.addEventListener('change', function () {
      setFmt({ numFmt: numFmtSelect.value || null });
      root.focus();
    });
    var btnBorder = btn(bar2, '⊞ 框線', '切換框線', function () { toggleBorder(); });
    sep(bar2);
    btn(bar2, '清除內容', '清除選取內容 (Delete)', function () { clearSelection(); });
    /* ---- 狀態列（統計 + 縮放） ---- */
    var statsSpan = el('span', '', '', statusEl);
    btn(statusEl, '－', '縮小', function () { setZoom(zoom - 0.1); });
    var zoomLabel = el('span', '', '100%', statusEl);
    btn(statusEl, '＋', '放大', function () { setZoom(zoom + 0.1); });
    function setZoom(z) {
      zoom = clamp(Math.round(z * 10) / 10, 0.5, 2); zoomLabel.textContent = Math.round(zoom * 100) + '%';
      renderAll();
    }
    var colHeadFrozen = el('div', '', null, colHead);
    colHeadFrozen.style.cssText = 'position:absolute;left:0;top:0;z-index:5;background:var(--kos-surface-muted,#f0f0f0);';
    var rowHeadFrozen = el('div', '', null, rowHead);
    rowHeadFrozen.style.cssText = 'position:absolute;left:0;top:0;z-index:5;background:var(--kos-surface-muted,#f0f0f0);';
    var frozenRowsInner = el('div', 'ksh-headinner', null, frozenRowsEl); var frozenColsInner = el('div', 'ksh-headinner', null, frozenColsEl);
    var frozenCornerInner = el('div', 'ksh-headinner', null, frozenCornerEl); var cellEls = {}, colHeadEls = {}, rowHeadEls = {};
    /* ---- 幾何 ---- */
    function rebuildGeometry() {
      var sh = sheet(), widths = sh.colWidths || {}, heights = sh.rowHeights || {}; colX = [0]; colW = [];
      for (var c = 0; c < COLS; c++) {
        var w = widths[colName(c)]; if (w === undefined) w = widths[c];
        w = (typeof w === 'number' && w > 8 ? w : DEF_COL_W) * zoom; colW.push(w); colX.push(colX[c] + w);
      }
      rowY = [0]; rowH = [];
      for (var r = 0; r < ROWS; r++) {
        var h = heights[r + 1]; if (h === undefined) h = heights[r];
        h = (typeof h === 'number' && h > 4 ? h : DEF_ROW_H) * zoom; if (filter && filter.hidden.has(r)) h = 0;
        rowH.push(h); rowY.push(rowY[r] + h);
      }
      totalW = colX[COLS]; totalH = rowY[ROWS];
      (sh.charts || []).forEach(function (ch) {
        var cx = colX[clamp(ch.x || 0, 0, COLS - 1)] + (ch.w || 480) * zoom + 24;
        var cy = rowY[clamp(ch.y || 0, 0, ROWS - 1)] + (ch.h || 320) * zoom + 24; totalW = Math.max(totalW, cx); totalH = Math.max(totalH, cy);
      });
      spacer.style.width = totalW + 'px'; spacer.style.height = totalH + 'px';
      colHeadInner.style.width = totalW + 'px'; colHeadInner.style.height = HEAD_H + 'px';
      rowHeadInner.style.width = HEAD_W + 'px'; rowHeadInner.style.height = totalH + 'px';
    }
    function freezeOf() {
      var f = sheet().freeze || {};
      return { rows: clamp(f.rows || 0, 0, ROWS), cols: clamp(f.cols || 0, 0, COLS) };
    }
    function visibleWindow() {
      var vw = scroller.clientWidth || 900, vh = scroller.clientHeight || 520; var sl = scroller.scrollLeft, st = scroller.scrollTop;
      var c1 = 0, c2 = COLS - 1, r1 = 0, r2 = ROWS - 1, i;
      for (i = 0; i < COLS; i++) if (colX[i + 1] > sl) { c1 = i; break; }
      for (i = c1; i < COLS; i++) { c2 = i; if (colX[i] > sl + vw) break; }
      for (i = 0; i < ROWS; i++) if (rowY[i + 1] > st) { r1 = i; break; }
      for (i = r1; i < ROWS; i++) { r2 = i; if (rowY[i] > st + vh) break; }
      return { c1: Math.max(0, c1 - 1), c2: Math.min(COLS - 1, c2 + 1),
        r1: Math.max(0, r1 - 2), r2: Math.min(ROWS - 1, r2 + 2) };
    }
    function ensureVisible(c, r) {
      var f = freezeOf(); var frozenW = colX[f.cols], frozenH = rowY[f.rows]; var vw = scroller.clientWidth || 900, vh = scroller.clientHeight || 520;
      if (c >= f.cols) {
        if (colX[c] < scroller.scrollLeft + frozenW) scroller.scrollLeft = Math.max(0, colX[c] - frozenW);
        else if (colX[c + 1] > scroller.scrollLeft + vw) scroller.scrollLeft = colX[c + 1] - vw;
      }
      if (r >= f.rows) {
        if (rowY[r] < scroller.scrollTop + frozenH) scroller.scrollTop = Math.max(0, rowY[r] - frozenH);
        else if (rowY[r + 1] > scroller.scrollTop + vh) scroller.scrollTop = rowY[r + 1] - vh;
      }
    }
    /* ---- 條件格式評估 ---- */
    function condStyleFor(c, r, value) {
      var rules = sheet().condFormats || [], out = null;
      rules.forEach(function (rule) {
        if (!rule) return;
        if (rule.range) {
          var rg = parseRangeStr(rule.range); if (rg && (c < rg.c1 || c > rg.c2 || r < rg.r1 || r > rg.r2)) return;
        }
        var op = rule.op || rule.operator || '>'; var v1 = rule.value, v2 = rule.value2, ok = false;
        var num = typeof value === 'number' ? value : null; var n1 = Number(v1), n2 = Number(v2);
        if (op === 'contains') {
          ok = value !== null && value !== undefined &&
            String(value).toLowerCase().indexOf(String(v1).toLowerCase()) >= 0;
        } else if (num !== null && isFinite(n1)) {
          if (op === '>') ok = num > n1;
          else if (op === '<') ok = num < n1;
          else if (op === '>=') ok = num >= n1;
          else if (op === '<=') ok = num <= n1;
          else if (op === '=' || op === '==') ok = num === n1;
          else if (op === '!=' || op === '<>') ok = num !== n1;
          else if (op === 'between') ok = isFinite(n2) && num >= Math.min(n1, n2) && num <= Math.max(n1, n2);
        } else if ((op === '=' || op === '==') && value !== null && value !== undefined) {
          ok = String(value) === String(v1);
        }
        if (ok) out = { bg: rule.bg || '#fff2cc', color: rule.color || null };
      });
      return out;
    }
    /* ---- 儲存格 / 標題渲染 ---- */
    function makeCell(c, r, x, y) {
      var cell = cellAt(c, r); var fmt = (cell && cell.fmt) || {}; var value = valueAt(c, r); var div = el('div', 'ksh-cell');
      div.dataset.c = c; div.dataset.r = r; div.style.left = x + 'px'; div.style.top = y + 'px';
      div.style.width = colW[c] + 'px'; div.style.height = rowH[r] + 'px'; div.style.fontSize = Math.max(9, 13 * zoom) + 'px';
      var rg = selRange(); if (c >= rg.c1 && c <= rg.c2 && r >= rg.r1 && r <= rg.r2) div.classList.add('sel');
      if (fmt.bold) div.style.fontWeight = '700'; if (fmt.italic) div.style.fontStyle = 'italic';
      if (fmt.underline) div.style.textDecoration = 'underline'; if (fmt.color) div.style.color = fmt.color;
      if (fmt.bg) div.style.background = fmt.bg; if (fmt.border) div.classList.add('bordered'); var cond = condStyleFor(c, r, value);
      if (cond) {
        if (cond.bg) div.style.background = cond.bg; if (cond.color) div.style.color = cond.color;
      }
      div.style.textAlign = fmt.align ||
        (typeof value === 'number' ? 'right' : typeof value === 'boolean' ? 'center' : 'left');
      if (isErrorVal(value)) {
        div.classList.add('err'); div.textContent = value.code || '#ERROR!';
        div.title = '公式錯誤：' + div.textContent + (cell && cell.raw ? '（' + cell.raw + '）' : '');
      } else {
        div.textContent = displayValue(value, fmt.numFmt);
        if (cell && typeof cell.raw === 'string' && cell.raw.charAt(0) === '=') div.title = cell.raw;
      }
      if (filter && r === filter.rg.r1 && c >= filter.rg.c1 && c <= filter.rg.c2) {
        var fb = el('button', 'ksh-filterbtn' + (filter.criteria[c] ? ' active' : ''), '▼', div);
        fb.type = 'button'; fb.title = '篩選「' + colName(c) + '」欄'; fb.dataset.filterCol = c;
      }
      return div;
    }
    function makeHeadCell(text, x, y, w, h, selected, dataset) {
      var div = el('div', 'ksh-hcell' + (selected ? ' sel' : ''), text); div.style.left = x + 'px'; div.style.top = y + 'px';
      div.style.width = w + 'px'; div.style.height = h + 'px';
      Object.keys(dataset || {}).forEach(function (k) { div.dataset[k] = dataset[k]; });
      return div;
    }
    function syncHeaderTransforms() {
      colHeadInner.style.transform = 'translateX(' + (-scroller.scrollLeft) + 'px)';
      rowHeadInner.style.transform = 'translateY(' + (-scroller.scrollTop) + 'px)';
      frozenRowsInner.style.transform = 'translateX(' + (-scroller.scrollLeft) + 'px)';
      frozenColsInner.style.transform = 'translateY(' + (-scroller.scrollTop) + 'px)';
    }
    function renderGrid(force) {
      var win2 = visibleWindow(); var key = [win2.c1, win2.c2, win2.r1, win2.r2, zoom, wb.active].join(',');
      if (!force && key === lastWindowKey) { syncHeaderTransforms(); return; }
      lastWindowKey = key; var rg = selRange(), f = freezeOf(), c, r;
      /* 一般儲存格（只渲染可視窗格） */
      cellsLayer.innerHTML = ''; cellEls = {}; var frag = document.createDocumentFragment();
      for (r = win2.r1; r <= win2.r2; r++) {
        if (rowH[r] === 0) continue;
        for (c = win2.c1; c <= win2.c2; c++) {
          var cellEl = makeCell(c, r, colX[c], rowY[r]); cellEls[c + ',' + r] = cellEl; frag.appendChild(cellEl);
        }
      }
      cellsLayer.appendChild(frag);
      /* 欄 / 列標題 */
      colHeadInner.innerHTML = ''; colHeadEls = {};
      for (c = win2.c1; c <= win2.c2; c++) {
        var hc = makeHeadCell(colName(c), colX[c], 0, colW[c], HEAD_H,
          c >= rg.c1 && c <= rg.c2, { col: c });
        colHeadEls[c] = hc; colHeadInner.appendChild(hc);
      }
      rowHeadInner.innerHTML = ''; rowHeadEls = {};
      for (r = win2.r1; r <= win2.r2; r++) {
        if (rowH[r] === 0) continue;
        var hr = makeHeadCell(String(r + 1), 0, rowY[r], HEAD_W, rowH[r],
          r >= rg.r1 && r <= rg.r2, { row: r });
        rowHeadEls[r] = hr; rowHeadInner.appendChild(hr);
      }
      /* 凍結標題（不隨捲動） */
      colHeadFrozen.innerHTML = ''; colHeadFrozen.style.width = colX[f.cols] + 'px';
      colHeadFrozen.style.height = HEAD_H + 'px'; colHeadFrozen.style.display = f.cols ? 'block' : 'none';
      for (c = 0; c < f.cols; c++) {
        colHeadFrozen.appendChild(makeHeadCell(colName(c), colX[c], 0, colW[c], HEAD_H,
          c >= rg.c1 && c <= rg.c2, { col: c }));
      }
      rowHeadFrozen.innerHTML = ''; rowHeadFrozen.style.width = HEAD_W + 'px';
      rowHeadFrozen.style.height = rowY[f.rows] + 'px'; rowHeadFrozen.style.display = f.rows ? 'block' : 'none';
      for (r = 0; r < f.rows; r++) {
        if (rowH[r] === 0) continue;
        rowHeadFrozen.appendChild(makeHeadCell(String(r + 1), 0, rowY[r], HEAD_W, rowH[r],
          r >= rg.r1 && r <= rg.r2, { row: r }));
      }
      renderFrozen(win2, f); updateSelRect(); syncHeaderTransforms(); renderCharts();
    }
    function renderFrozen(win2, f) {
      var c, r; frozenRowsEl.style.display = f.rows ? 'block' : 'none';
      frozenColsEl.style.display = f.cols ? 'block' : 'none'; frozenCornerEl.style.display = f.rows && f.cols ? 'block' : 'none';
      if (f.rows) {
        frozenRowsEl.style.left = HEAD_W + 'px'; frozenRowsEl.style.top = HEAD_H + 'px';
        frozenRowsEl.style.right = '0'; frozenRowsEl.style.height = rowY[f.rows] + 'px'; frozenRowsInner.style.width = totalW + 'px';
        frozenRowsInner.style.height = rowY[f.rows] + 'px'; frozenRowsInner.innerHTML = '';
        for (r = 0; r < f.rows; r++) {
          if (rowH[r] === 0) continue;
          for (c = win2.c1; c <= win2.c2; c++) {
            frozenRowsInner.appendChild(makeCell(c, r, colX[c], rowY[r]));
          }
        }
      }
      if (f.cols) {
        frozenColsEl.style.left = HEAD_W + 'px'; frozenColsEl.style.top = HEAD_H + 'px';
        frozenColsEl.style.bottom = '0'; frozenColsEl.style.width = colX[f.cols] + 'px';
        frozenColsInner.style.width = colX[f.cols] + 'px'; frozenColsInner.style.height = totalH + 'px';
        frozenColsInner.innerHTML = '';
        for (r = win2.r1; r <= win2.r2; r++) {
          if (rowH[r] === 0) continue;
          for (c = 0; c < f.cols; c++) {
            frozenColsInner.appendChild(makeCell(c, r, colX[c], rowY[r]));
          }
        }
      }
      if (f.rows && f.cols) {
        frozenCornerEl.style.left = HEAD_W + 'px'; frozenCornerEl.style.top = HEAD_H + 'px';
        frozenCornerEl.style.width = colX[f.cols] + 'px'; frozenCornerEl.style.height = rowY[f.rows] + 'px';
        frozenCornerEl.style.zIndex = '32'; frozenCornerInner.innerHTML = '';
        for (r = 0; r < f.rows; r++) {
          if (rowH[r] === 0) continue;
          for (c = 0; c < f.cols; c++) {
            frozenCornerInner.appendChild(makeCell(c, r, colX[c], rowY[r]));
          }
        }
      }
    }
    function updateSelRect() {
      var rg = selRange(); var x = colX[rg.c1], y = rowY[rg.r1];
      var w = colX[rg.c2 + 1] - x, h = rowY[rg.r2 + 1] - y; selRect.style.left = x + 'px'; selRect.style.top = y + 'px';
      selRect.style.width = Math.max(0, w - 2) + 'px'; selRect.style.height = Math.max(0, h - 2) + 'px';
      selRect.style.display = editing ? 'none' : 'block'; fillHandle.style.left = (x + w - 6) + 'px';
      fillHandle.style.top = (y + h - 6) + 'px'; fillHandle.style.display = editing ? 'none' : 'block';
    }
    function updateSelectionVisual() {
      var rg = selRange();
      Object.keys(cellEls).forEach(function (k) {
        var parts = k.split(','), c = +parts[0], r = +parts[1];
        cellEls[k].classList.toggle('sel', c >= rg.c1 && c <= rg.c2 && r >= rg.r1 && r <= rg.r2);
      });
      Object.keys(colHeadEls).forEach(function (k) {
        colHeadEls[k].classList.toggle('sel', +k >= rg.c1 && +k <= rg.c2);
      });
      Object.keys(rowHeadEls).forEach(function (k) {
        rowHeadEls[k].classList.toggle('sel', +k >= rg.r1 && +k <= rg.r2);
      });
      /* 凍結區的選取底色需重繪才正確（數量少，直接重繪網格） */
      var f = freezeOf(); if (f.rows || f.cols) renderGrid(true); else updateSelRect(); syncFormulaBar(); updateToolbarState(); updateStatus();
    }
    function setSelection(anchor, focus, ensure) {
      sel.anchor = { c: clamp(anchor.c, 0, COLS - 1), r: clamp(anchor.r, 0, ROWS - 1) };
      sel.focus = focus
        ? { c: clamp(focus.c, 0, COLS - 1), r: clamp(focus.r, 0, ROWS - 1) }
        : { c: sel.anchor.c, r: sel.anchor.r };
      selectedChartId = null; if (ensure !== false) ensureVisible(sel.focus.c, sel.focus.r); renderGrid(false); updateSelectionVisual();
    }
    function syncFormulaBar() {
      if (document.activeElement !== nameBox) {
        var rg = selRange(); nameBox.value = (rg.c1 === rg.c2 && rg.r1 === rg.r2) ? activeRef() : rangeStr(rg);
      }
      if (document.activeElement !== formulaInput && !editing) {
        formulaInput.value = rawAt(sel.anchor.c, sel.anchor.r);
      }
    }
    function updateToolbarState() {
      var cell = cellAt(sel.anchor.c, sel.anchor.r); var fmt = (cell && cell.fmt) || {};
      btnBold.classList.toggle('on', !!fmt.bold); btnItalic.classList.toggle('on', !!fmt.italic);
      btnUnderline.classList.toggle('on', !!fmt.underline); btnBorder.classList.toggle('on', !!fmt.border);
      Object.keys(alignBtns).forEach(function (k) {
        alignBtns[k].classList.toggle('on', fmt.align === k);
      });
      var known = NUM_FORMATS.some(function (p) { return p[0] === (fmt.numFmt || 'general'); });
      numFmtSelect.value = known ? (fmt.numFmt || 'general') : 'general';
      if (/^#[0-9a-f]{6}$/i.test(fmt.color || '')) fontColorInput.value = fmt.color;
      if (/^#[0-9a-f]{6}$/i.test(fmt.bg || '')) bgColorInput.value = fmt.bg;
      btnUndo.disabled = !undoStack.length; btnRedo.disabled = !redoStack.length; btnFilter.classList.toggle('on', !!filter);
    }
    function updateStatus() {
      var rg = selRange(), sum = 0, count = 0, nonEmpty = 0;
      for (var r = rg.r1; r <= rg.r2; r++) {
        for (var c = rg.c1; c <= rg.c2; c++) {
          var v = valueAt(c, r); if (v !== null && v !== undefined && v !== '') nonEmpty++;
          if (typeof v === 'number') { sum += v; count++; }
        }
      }
      var parts = [activeRef()]; if (nonEmpty > 1 || count > 1) parts.push('已選取 ' + nonEmpty + ' 個儲存格');
      if (count) {
        parts.push('合計 ' + trimNum(Math.round(sum * 1e10) / 1e10));
        parts.push('平均 ' + trimNum(Math.round(sum / count * 1e10) / 1e10)); parts.push('數值計數 ' + count);
      }
      if (filter) parts.push('篩選中（隱藏 ' + filter.hidden.size + ' 列）'); statsSpan.textContent = parts.join('　');
    }
    function updateTitle() {
      var name = filePath ? filePath.split('/').pop() : '未命名.sheet'; win.setTitle('📊 ' + name + (dirty ? ' •' : '') + ' — WhiskyBoss Sheet');
    }
    function renderTabs() {
      tabsEl.innerHTML = '';
      wb.sheets.forEach(function (sh, i) {
        var tab = el('button', 'ksh-tab' + (i === wb.active ? ' on' : ''), null, tabsEl); tab.type = 'button';
        el('span', '', sh.name, tab); tab.title = '切換工作表（雙擊重新命名，右鍵刪除）';
        tab.addEventListener('click', function () { switchSheet(i); });
        tab.addEventListener('dblclick', function (e) { e.preventDefault(); renameSheetDialog(i); });
        tab.addEventListener('contextmenu', function (e) { e.preventDefault(); deleteSheetDialog(i); });
        if (i === wb.active && wb.sheets.length > 1) {
          var x = el('span', 'ksh-tabx', '✕', tab); x.title = '刪除此工作表';
          x.addEventListener('click', function (e) { e.stopPropagation(); deleteSheetDialog(i); });
        }
      });
      var add = el('button', 'ksh-btn', '＋', tabsEl); add.type = 'button'; add.title = '新增工作表';
      add.addEventListener('click', function () { addSheet(); });
    }
    function renderAll() {
      rebuildGeometry(); lastWindowKey = ''; renderGrid(true); renderTabs(); syncFormulaBar(); updateToolbarState(); updateStatus(); updateTitle();
    }
    scroller.addEventListener('scroll', function () {
      syncHeaderTransforms(); if (renderQueued) return; renderQueued = true;
      var raf = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame : function (fn) { setTimeout(fn, 16); };
      raf(function () { renderQueued = false; renderGrid(false); });
    });
    /* ---- 變更 / 復原 ---- */
    function pushUndo() {
      try {
        var snap = serializeWB(wb); if (undoStack.length && undoStack[undoStack.length - 1].data === snap) return;
        undoStack.push({ data: snap, active: wb.active });
        if (undoStack.length > 50) undoStack.shift(); redoStack = [];
      } catch (e) { /* 序列化失敗時不阻擋編輯 */ }
    }
    function afterChange() {
      try { if (wb.recalc) wb.recalc(); } catch (e) { /* 引擎錯誤以儲存格錯誤呈現 */ }
      dirty = true; dataVersion++; renderAll();
    }
    function mutate(fn) { pushUndo(); fn(); afterChange(); }
    function restoreSnapshot(entry, opposite) {
      try {
        opposite.push({ data: serializeWB(wb), active: wb.active });
        wb = deserializeWB(entry.data); if (!wb.sheets.length) wb.addSheet('工作表1');
        wb.active = clamp(entry.active || 0, 0, wb.sheets.length - 1); filter = null; selectedChartId = null; editing = null;
        sel.anchor.c = clamp(sel.anchor.c, 0, COLS - 1); sel.anchor.r = clamp(sel.anchor.r, 0, ROWS - 1);
        sel.focus = { c: sel.anchor.c, r: sel.anchor.r };
        dirty = true; dataVersion++; renderAll();
      } catch (e) { notify('復原失敗', String(e && e.message || e)); }
    }
    function undo() { if (undoStack.length) restoreSnapshot(undoStack.pop(), redoStack); }
    function redo() { if (redoStack.length) restoreSnapshot(redoStack.pop(), undoStack); }
    function blankCellObj(fmt) {
      return { raw: '', value: null, error: null, _kind: 'empty', _ast: null,
        _parseError: null, _callNames: [], fmt: fmt };
    }
    function defaultFmtObj() {
      return { bold: false, italic: false, underline: false, color: null, bg: null,
        align: null, numFmt: 'general', border: null };
    }
    /* 引擎 set() 只把 number/boolean 型別當數值/布林，字串一律是文字，
       故 UI 寫入前先轉型（'123 前置撇號強制文字，50% 轉 0.5 並套百分比格式） */
    function setCellRaw(c, r, raw, fmtOverride) {
      var sh = sheet(), ref = refName(c, r); var old = cellAt(c, r); var fmt = fmtOverride ? cloneFmt(fmtOverride) : cloneFmt(old && old.fmt);
      if (raw === '' || raw === null || raw === undefined) {
        try { sh.clear(ref); } catch (e) { /* ignore */ }
        if (!fmtIsDefault(fmt)) sh.cells.set(ref, blankCellObj(fmt)); return;
      }
      var toSet = raw;
      if (typeof raw === 'string') {
        var t = raw.trim(); if (raw.charAt(0) === "'" && raw.length > 1) toSet = raw.slice(1);
        else if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) toSet = Number(t);
        else if (/^(true|false)$/i.test(t)) toSet = /^true$/i.test(t);
        else if (/^[+-]?(\d+\.?\d*|\.\d+)%$/.test(t)) {
          toSet = Number(t.slice(0, -1)) / 100; if (!fmt.numFmt || fmt.numFmt === 'general') fmt.numFmt = '0.00%';
        }
      }
      sh.set(ref, toSet); var cell = cellAt(c, r); if (cell) cell.fmt = fmt;
    }
    /* 複製/排序/填滿時保留型別：文字型數字加前置撇號，避免轉成數值 */
    function typedRaw(c, r) {
      var cell = cellAt(c, r), raw = rawAt(c, r);
      if (cell && cell._kind === 's' &&
          (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(raw.trim()) ||
           /^(true|false)$/i.test(raw.trim()))) return "'" + raw;
      return raw;
    }
    function eachSelected(fn) {
      var rg = selRange(); for (var r = rg.r1; r <= rg.r2; r++) for (var c = rg.c1; c <= rg.c2; c++) fn(c, r);
    }
    function clearSelection() {
      mutate(function () { eachSelected(function (c, r) { setCellRaw(c, r, ''); }); });
    }
    /* ---- 儲存格編輯 ---- */
    function editorPos(c, r) {
      var f = freezeOf(); var x = HEAD_W + (c < f.cols ? colX[c] : colX[c] - scroller.scrollLeft);
      var y = HEAD_H + (r < f.rows ? rowY[r] : rowY[r] - scroller.scrollTop);
      return { x: x, y: y };
    }
    function startEdit(initial, cursorPos) {
      if (editing) commitEdit(null); var c = sel.anchor.c, r = sel.anchor.r;
      var original = rawAt(c, r); var input = el('input', 'ksh-editor', null, main);
      input.type = 'text'; input.spellcheck = false; input.value = initial !== undefined ? initial : original;
      var pos = editorPos(c, r); input.style.left = pos.x + 'px'; input.style.top = pos.y + 'px';
      input.style.width = Math.max(colW[c], Math.min(340, 60 + input.value.length * 9)) + 'px';
      input.style.height = Math.max(rowH[r], 24) + 'px'; input.style.fontSize = Math.max(11, 13 * zoom) + 'px';
      editing = { c: c, r: r, input: input, original: original, cancelled: false };
      updateSelRect();
      input.addEventListener('keydown', function (e) {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); commitEdit(e.shiftKey ? 'up' : 'down'); }
        else if (e.key === 'Tab') { e.preventDefault(); commitEdit(e.shiftKey ? 'left' : 'right'); }
        else if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
        else if (e.key === 'F2') e.preventDefault();
      });
      input.addEventListener('blur', function () {
        if (editing && editing.input === input && !editing.cancelled) commitEdit(null);
      });
      input.focus(); var cur = cursorPos !== undefined ? cursorPos : input.value.length;
      try { input.setSelectionRange(cur, cur); } catch (e) { /* ignore */ }
    }
    function endEditUI() {
      if (editing && editing.input.parentNode) editing.input.parentNode.removeChild(editing.input); editing = null;
    }
    function commitEdit(move) {
      if (!editing) return; var c = editing.c, r = editing.r, value = editing.input.value, original = editing.original;
      endEditUI();
      if (value !== original) {
        mutate(function () { setCellRaw(c, r, value); });
      } else renderAll();
      if (move === 'down') setSelection({ c: c, r: r + 1 });
      else if (move === 'up') setSelection({ c: c, r: r - 1 });
      else if (move === 'right') setSelection({ c: c + 1, r: r });
      else if (move === 'left') setSelection({ c: c - 1, r: r });
      root.focus();
    }
    function cancelEdit() {
      if (!editing) return; editing.cancelled = true; endEditUI(); renderAll(); root.focus();
    }
    formulaInput.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault(); var c = sel.anchor.c, r = sel.anchor.r, value = formulaInput.value;
        if (value !== rawAt(c, r)) mutate(function () { setCellRaw(c, r, value); });
        setSelection({ c: c, r: r + 1 });
        root.focus();
      } else if (e.key === 'Escape') { syncFormulaBar(); root.focus(); }
    });
    formulaInput.addEventListener('focus', function () {
      formulaInput.value = rawAt(sel.anchor.c, sel.anchor.r);
    });
    nameBox.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Escape') { syncFormulaBar(); root.focus(); return; }
      if (e.key !== 'Enter') return; e.preventDefault(); var text = nameBox.value.trim(); var bang = text.lastIndexOf('!');
      if (bang > 0) {
        var sheetName = text.slice(0, bang).replace(/^'|'$/g, '');
        var idx = wb.sheets.findIndex(function (s) { return s.name === sheetName; });
        if (idx >= 0) { switchSheet(idx); text = text.slice(bang + 1); }
      }
      var rg = parseRangeStr(text);
      if (rg && rg.c2 < COLS && rg.r2 < ROWS) {
        setSelection({ c: rg.c1, r: rg.r1 }, { c: rg.c2, r: rg.r2 });
      } else {
        notify('名稱方塊', '無法辨識「' + nameBox.value + '」，請輸入如 B12 或 A1:B9。'); syncFormulaBar();
      }
      root.focus();
    });
    /* ---- 鍵盤 ---- */
    function moveSel(dc, dr, extend) {
      if (extend) setSelection(sel.anchor, { c: sel.focus.c + dc, r: sel.focus.r + dr });
      else setSelection({ c: sel.anchor.c + dc, r: sel.anchor.r + dr });
    }
    function jumpEdge(dc, dr, extend) {
      var c = extend ? sel.focus.c : sel.anchor.c; var r = extend ? sel.focus.r : sel.anchor.r;
      var b = usedBounds(); if (dc < 0) c = b && c > b.c1 ? b.c1 : 0;
      if (dc > 0) c = b && c < b.c2 ? b.c2 : COLS - 1; if (dr < 0) r = b && r > b.r1 ? b.r1 : 0; if (dr > 0) r = b && r < b.r2 ? b.r2 : ROWS - 1;
      if (extend) setSelection(sel.anchor, { c: c, r: r });
      else setSelection({ c: c, r: r });
    }
    root.addEventListener('keydown', function (e) {
      var t = e.target; if (editing || (t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName))) return;
      if (root.querySelector('.ksh-modal-overlay')) return; var ctrl = e.ctrlKey || e.metaKey; var key = e.key;
      if (ctrl && !e.altKey) {
        var lk = key.toLowerCase();
        if (lk === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
        if (lk === 'y' || (lk === 'z' && e.shiftKey)) { e.preventDefault(); redo(); return; }
        if (lk === 's') { e.preventDefault(); saveWorkbook(); return; }
        if (lk === 'f') { e.preventDefault(); toggleFind(true); return; }
        if (lk === 'b') { e.preventDefault(); toggleFmt('bold'); return; }
        if (lk === 'i') { e.preventDefault(); toggleFmt('italic'); return; }
        if (lk === 'u') { e.preventDefault(); toggleFmt('underline'); return; }
        if (lk === 'a') { e.preventDefault(); setSelection({ c: 0, r: 0 }, { c: COLS - 1, r: ROWS - 1 }, false); return; }
        if (key === 'Home') { e.preventDefault(); setSelection({ c: 0, r: 0 }); return; }
        if (key === 'End') {
          e.preventDefault(); var b = usedBounds();
          setSelection(b ? { c: b.c2, r: b.r2 } : { c: 0, r: 0 });
          return;
        }
        if (key.indexOf('Arrow') === 0) {
          e.preventDefault();
          jumpEdge(key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0,
            key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0, e.shiftKey);
          return;
        }
        return; /* Ctrl+C/X/V 交給 clipboard 事件 */
      }
      var pageRows = Math.max(5, Math.floor((scroller.clientHeight || 520) / (DEF_ROW_H * zoom)));
      switch (key) {
        case 'ArrowLeft': e.preventDefault(); moveSel(-1, 0, e.shiftKey); break;
        case 'ArrowRight': e.preventDefault(); moveSel(1, 0, e.shiftKey); break;
        case 'ArrowUp': e.preventDefault(); moveSel(0, -1, e.shiftKey); break;
        case 'ArrowDown': e.preventDefault(); moveSel(0, 1, e.shiftKey); break;
        case 'PageDown': e.preventDefault(); moveSel(0, pageRows, e.shiftKey); break;
        case 'PageUp': e.preventDefault(); moveSel(0, -pageRows, e.shiftKey); break;
        case 'Home':
          e.preventDefault();
          if (e.shiftKey) setSelection(sel.anchor, { c: 0, r: sel.focus.r });
          else setSelection({ c: 0, r: sel.anchor.r });
          break;
        case 'End': {
          e.preventDefault(); var ub = usedBounds(); var endC = ub ? ub.c2 : COLS - 1;
          if (e.shiftKey) setSelection(sel.anchor, { c: endC, r: sel.focus.r });
          else setSelection({ c: endC, r: sel.anchor.r });
          break;
        }
        case 'Enter': e.preventDefault(); moveSel(0, e.shiftKey ? -1 : 1, false); break;
        case 'Tab': e.preventDefault(); moveSel(e.shiftKey ? -1 : 1, 0, false); break;
        case 'F2': e.preventDefault(); startEdit(); break;
        case 'Delete': case 'Backspace':
          e.preventDefault(); if (selectedChartId) deleteSelectedChart(); else clearSelection(); break;
        case 'Escape':
          if (clipboard) clipboard.cut = false; selectedChartId = null; renderCharts(); break;
        default:
          if (key.length === 1 && !e.altKey) { e.preventDefault(); startEdit(key); }
      }
    });

    /* ---- 滑鼠選取 / 欄寬列高調整 ---- */
    function posToCell(clientX, clientY) {
      var rect = main.getBoundingClientRect(); var f = freezeOf();
      var x = clientX - rect.left - HEAD_W, y = clientY - rect.top - HEAD_H; var px = x < colX[f.cols] ? x : x + scroller.scrollLeft;
      var py = y < rowY[f.rows] ? y : y + scroller.scrollTop; var c = COLS - 1, r = ROWS - 1, i;
      for (i = 0; i < COLS; i++) if (px < colX[i + 1]) { c = i; break; }
      for (i = 0; i < ROWS; i++) if (py < rowY[i + 1]) { r = i; break; }
      return { c: clamp(c, 0, COLS - 1), r: clamp(r, 0, ROWS - 1) };
    }
    function dragWith(onMove, onUp) {
      function mv(e) { onMove(e); }
      function up(e) {
        document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up); if (onUp) onUp(e);
      }
      document.addEventListener('mousemove', mv); document.addEventListener('mouseup', up);
    }
    function autoScroll(e) {
      var rect = scroller.getBoundingClientRect(), step = 34; if (e.clientX > rect.right - 24) scroller.scrollLeft += step;
      else if (e.clientX < rect.left + 24) scroller.scrollLeft -= step;
      if (e.clientY > rect.bottom - 24) scroller.scrollTop += step;
      else if (e.clientY < rect.top + 24) scroller.scrollTop -= step;
    }
    main.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return; var filterBtn = e.target.closest ? e.target.closest('.ksh-filterbtn') : null;
      if (filterBtn) { e.preventDefault(); e.stopPropagation(); filterChecklist(+filterBtn.dataset.filterCol); return; }
      if (e.target === fillHandle) return; /* 填滿把手另行處理 */
      if (e.target.closest && e.target.closest('.ksh-chart')) return; if (editing) commitEdit(null); root.focus();
      if (e.target === corner) {
        setSelection({ c: 0, r: 0 }, { c: COLS - 1, r: ROWS - 1 }, false);
        return;
      }
      var headEl = e.target.closest ? e.target.closest('.ksh-hcell') : null;
      if (headEl && headEl.dataset.col !== undefined) {
        var col = +headEl.dataset.col; var rect = headEl.getBoundingClientRect();
        if (e.clientX > rect.right - 6) { startColResize(col, e); return; }
        setSelection({ c: col, r: 0 }, { c: col, r: ROWS - 1 }, false);
        dragWith(function (ev) {
          autoScroll(ev); var p = posToCell(ev.clientX, ev.clientY);
          setSelection({ c: col, r: 0 }, { c: p.c, r: ROWS - 1 }, false);
        });
        return;
      }
      if (headEl && headEl.dataset.row !== undefined) {
        var row = +headEl.dataset.row; var rrect = headEl.getBoundingClientRect();
        if (e.clientY > rrect.bottom - 5) { startRowResize(row, e); return; }
        setSelection({ c: 0, r: row }, { c: COLS - 1, r: row }, false);
        dragWith(function (ev) {
          autoScroll(ev); var p = posToCell(ev.clientX, ev.clientY);
          setSelection({ c: 0, r: row }, { c: COLS - 1, r: p.r }, false);
        });
        return;
      }
      var cellEl = e.target.closest ? e.target.closest('.ksh-cell') : null;
      var pos = cellEl
        ? { c: +cellEl.dataset.c, r: +cellEl.dataset.r }
        : posToCell(e.clientX, e.clientY);
      e.preventDefault(); if (e.shiftKey) setSelection(sel.anchor, pos);
      else setSelection(pos, pos);
      var anchor = { c: sel.anchor.c, r: sel.anchor.r };
      dragWith(function (ev) {
        autoScroll(ev); setSelection(anchor, posToCell(ev.clientX, ev.clientY));
      });
    });
    main.addEventListener('dblclick', function (e) {
      if (e.target.closest && e.target.closest('.ksh-chart')) return;
      var cellEl = e.target.closest ? e.target.closest('.ksh-cell') : null; if (!cellEl) return;
      setSelection({ c: +cellEl.dataset.c, r: +cellEl.dataset.r });
      startEdit();
    });
    function startColResize(col, e) {
      pushUndo(); var startX = e.clientX; var startW = colW[col] / zoom;
      dragWith(function (ev) {
        var w = clamp(Math.round(startW + (ev.clientX - startX) / zoom), 24, 480); sheet().colWidths[colName(col)] = w;
        delete sheet().colWidths[col]; rebuildGeometry(); lastWindowKey = ''; renderGrid(true);
      }, function () { dirty = true; dataVersion++; renderAll(); root.focus(); });
    }
    function startRowResize(row, e) {
      pushUndo(); var startY = e.clientY; var startH = (rowH[row] || DEF_ROW_H * zoom) / zoom;
      dragWith(function (ev) {
        var h = clamp(Math.round(startH + (ev.clientY - startY) / zoom), 12, 240); sheet().rowHeights[row + 1] = h;
        rebuildGeometry(); lastWindowKey = ''; renderGrid(true);
      }, function () { dirty = true; dataVersion++; renderAll(); root.focus(); });
    }

    /* ---- 複製 / 剪下 / 貼上 ---- */
    function buildClipboard(cut) {
      var rg = selRange(), cells = [], tsvLines = [];
      for (var r = rg.r1; r <= rg.r2; r++) {
        var rowCells = [], vals = [];
        for (var c = rg.c1; c <= rg.c2; c++) {
          var cell = cellAt(c, r), v = valueAt(c, r);
          rowCells.push({ raw: typedRaw(c, r), fmt: cloneFmt(cell && cell.fmt), c: c, r: r });
          vals.push(isErrorVal(v) ? v.code : v === null || v === undefined ? ''
            : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v));
        }
        cells.push(rowCells); tsvLines.push(vals.join('\t'));
      }
      clipboard = { cells: cells, cut: cut, srcRg: rg, tsv: tsvLines.join('\n') };
      return clipboard;
    }
    function onCopyCut(cut) {
      return function (e) {
        var t = e.target; if (editing || (t && /^(INPUT|TEXTAREA)$/.test(t.tagName))) return; var cb = buildClipboard(cut); e.preventDefault();
        if (e.clipboardData) {
          try { e.clipboardData.setData('text/plain', cb.tsv); } catch (err) { /* ignore */ }
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(cb.tsv).catch(function () { });
        }
        updateStatus();
      };
    }
    root.addEventListener('copy', onCopyCut(false)); root.addEventListener('cut', onCopyCut(true));
    root.addEventListener('paste', function (e) {
      var t = e.target; if (editing || (t && /^(INPUT|TEXTAREA)$/.test(t.tagName))) return; e.preventDefault(); var text = '';
      if (e.clipboardData) {
        try { text = e.clipboardData.getData('text/plain') || ''; } catch (err) { text = ''; }
      }
      if (clipboard && (!text || text.replace(/\r\n/g, '\n') === clipboard.tsv)) pasteInternal();
      else if (text) pasteTSV(text);
      else if (navigator.clipboard && navigator.clipboard.readText) {
        navigator.clipboard.readText().then(function (txt) {
          if (txt) pasteTSV(txt); else if (clipboard) pasteInternal();
        }).catch(function () { if (clipboard) pasteInternal(); });
      } else if (clipboard) pasteInternal();
    });
    function pasteInternal() {
      if (!clipboard || !clipboard.cells.length) return;
      var cb = clipboard, target = { c: sel.anchor.c, r: sel.anchor.r };
      var rg = selRange(); var single = cb.cells.length === 1 && cb.cells[0].length === 1;
      mutate(function () {
        if (cb.cut) {
          for (var r = cb.srcRg.r1; r <= cb.srcRg.r2; r++) {
            for (var c = cb.srcRg.c1; c <= cb.srcRg.c2; c++) setCellRaw(c, r, '');
          }
        }
        if (single && (rg.c2 > rg.c1 || rg.r2 > rg.r1)) {
          var src = cb.cells[0][0];
          eachSelected(function (tc, tr) {
            setCellRaw(tc, tr, adjustFormula(src.raw, tc - src.c, tr - src.r), src.fmt);
          });
        } else {
          cb.cells.forEach(function (rowCells, dr) {
            rowCells.forEach(function (src) {
              var tc = target.c + (src.c - cb.srcRg.c1); var tr = target.r + (src.r - cb.srcRg.r1);
              if (tc < COLS && tr < ROWS) {
                setCellRaw(tc, tr, adjustFormula(src.raw, tc - src.c, tr - src.r), src.fmt);
              }
            });
          });
        }
      });
      if (cb.cut) clipboard = null;
    }
    function pasteTSV(text) {
      var lines = String(text).replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
      var target = { c: sel.anchor.c, r: sel.anchor.r };
      mutate(function () {
        lines.forEach(function (line, dr) {
          line.split('\t').forEach(function (v, dc) {
            var tc = target.c + dc, tr = target.r + dr; if (tc < COLS && tr < ROWS) setCellRaw(tc, tr, v);
          });
        });
      });
    }

    /* ---- 填滿把手 ---- */
    fillHandle.addEventListener('mousedown', function (e) {
      e.preventDefault(); e.stopPropagation(); if (editing) commitEdit(null); var src = selRange(), ext = null;
      dragWith(function (ev) {
        autoScroll(ev); var p = posToCell(ev.clientX, ev.clientY);
        var down = p.r - src.r2, up = src.r1 - p.r; var right = p.c - src.c2, left = src.c1 - p.c; var best = Math.max(down, up, right, left);
        if (best <= 0) { ext = null; fillPreview.style.display = 'none'; return; }
        if (best === down) ext = { dir: 'down', rg: { c1: src.c1, r1: src.r2 + 1, c2: src.c2, r2: p.r } };
        else if (best === up) ext = { dir: 'up', rg: { c1: src.c1, r1: p.r, c2: src.c2, r2: src.r1 - 1 } };
        else if (best === right) ext = { dir: 'right', rg: { c1: src.c2 + 1, r1: src.r1, c2: p.c, r2: src.r2 } };
        else ext = { dir: 'left', rg: { c1: p.c, r1: src.r1, c2: src.c1 - 1, r2: src.r2 } };
        fillPreview.style.display = 'block'; fillPreview.style.left = colX[ext.rg.c1] + 'px';
        fillPreview.style.top = rowY[ext.rg.r1] + 'px'; fillPreview.style.width = (colX[ext.rg.c2 + 1] - colX[ext.rg.c1]) + 'px';
        fillPreview.style.height = (rowY[ext.rg.r2 + 1] - rowY[ext.rg.r1]) + 'px';
      }, function () {
        fillPreview.style.display = 'none'; if (ext) applyFill(src, ext); root.focus();
      });
    });
    function fillLineInfo(cells) {
      /* cells: [{raw, fmt}] 依填滿方向排列；判斷是否為數字/日期數列 */
      var nums = cells.map(function (cell) {
        return cell.raw !== '' && cell.raw.charAt(0) !== '=' && isFinite(Number(cell.raw))
          ? Number(cell.raw) : null;
      });
      var allNum = nums.every(function (n) { return n !== null; });
      var isDate = cells.some(function (cell) {
        return cell.fmt && /date|yyyy/i.test(String(cell.fmt.numFmt || ''));
      });
      if (allNum && cells.length >= 2) {
        return { series: true, diff: nums[nums.length - 1] - nums[nums.length - 2], last: nums[nums.length - 1] };
      }
      if (allNum && cells.length === 1 && isDate) return { series: true, diff: 1, last: nums[0] };
      return { series: false };
    }
    function filledRaw(srcCell, info, step, dc, dr, singleSource) {
      if (info.series) return String(Math.round((info.last + info.diff * step) * 1e10) / 1e10); var raw = srcCell.raw;
      if (singleSource && raw.charAt(0) !== '=') {
        var m = /^(.*?)(\d+)$/.exec(raw); if (m) return m[1] + (parseInt(m[2], 10) + step);
      }
      return adjustFormula(raw, dc, dr);
    }
    function applyFill(src, ext) {
      var rg = ext.rg;
      mutate(function () {
        var c, r, step;
        if (ext.dir === 'down' || ext.dir === 'up') {
          var forward = ext.dir === 'down';
          for (c = src.c1; c <= src.c2; c++) {
            var line = [];
            for (r = forward ? src.r1 : src.r2; forward ? r <= src.r2 : r >= src.r1; r += forward ? 1 : -1) {
              var cell = cellAt(c, r);
              line.push({ raw: typedRaw(c, r), fmt: cloneFmt(cell && cell.fmt), c: c, r: r });
            }
            var info = fillLineInfo(line); var count = rg.r2 - rg.r1 + 1;
            for (step = 1; step <= count; step++) {
              var tr = forward ? src.r2 + step : src.r1 - step; var srcCell = line[(step - 1) % line.length];
              setCellRaw(c, tr,
                filledRaw(srcCell, info, step, 0, tr - srcCell.r, line.length === 1),
                info.series ? line[line.length - 1].fmt : srcCell.fmt);
            }
          }
        } else {
          var fwd = ext.dir === 'right';
          for (r = src.r1; r <= src.r2; r++) {
            var hline = [];
            for (c = fwd ? src.c1 : src.c2; fwd ? c <= src.c2 : c >= src.c1; c += fwd ? 1 : -1) {
              var hcell = cellAt(c, r);
              hline.push({ raw: typedRaw(c, r), fmt: cloneFmt(hcell && hcell.fmt), c: c, r: r });
            }
            var hinfo = fillLineInfo(hline); var hcount = rg.c2 - rg.c1 + 1;
            for (step = 1; step <= hcount; step++) {
              var tc = fwd ? src.c2 + step : src.c1 - step; var hsrc = hline[(step - 1) % hline.length];
              setCellRaw(tc, r,
                filledRaw(hsrc, hinfo, step, tc - hsrc.c, 0, hline.length === 1),
                hinfo.series ? hline[hline.length - 1].fmt : hsrc.fmt);
            }
          }
        }
      });
      var union = { c1: Math.min(src.c1, rg.c1), r1: Math.min(src.r1, rg.r1),
        c2: Math.max(src.c2, rg.c2), r2: Math.max(src.r2, rg.r2) };
      setSelection({ c: union.c1, r: union.r1 }, { c: union.c2, r: union.r2 }, false);
    }

    /* ---- 通用對話框 ---- */
    function showModal(title, build, buttons) {
      var overlay = el('div', 'ksh-modal-overlay', null, root); var panel = el('div', 'ksh-modal', null, overlay);
      el('h3', '', title, panel); var body = el('div', '', null, panel); var closed = false;
      function close() {
        if (closed) return; closed = true; document.removeEventListener('keydown', onKey, true);
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay); root.focus();
      }
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      }
      document.addEventListener('keydown', onKey, true);
      overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) close(); });
      if (build) build(body, close);
      if (buttons && buttons.length) {
        var footer = el('div', 'row', null, panel); footer.style.justifyContent = 'flex-end';
        buttons.forEach(function (b) {
          var btnEl = el('button', 'ksh-btn' + (b.cls ? ' ' + b.cls : ''), b.label, footer); btnEl.type = 'button';
          btnEl.addEventListener('click', function () { b.onClick(close); });
        });
      }
      var first = panel.querySelector('input,select,button');
      if (first) setTimeout(function () { try { first.focus(); if (first.select) first.select(); } catch (e) { /* ignore */ } }, 0);
      return close;
    }
    function confirmDialog(title, msg, buttons) {
      showModal(title, function (body) {
        var p = el('p', '', msg, body); p.style.cssText = 'margin:4px 0 8px;line-height:1.6;';
      }, buttons.map(function (b) {
        return { label: b.label, cls: b.cls, onClick: function (close) { close(); b.onClick(); } };
      }));
    }
    function promptDialog(title, label, initial, onOk) {
      var input;
      showModal(title, function (body) {
        var row = el('div', 'row', null, body); el('label', '', label, row);
        input = el('input', 'ksh-input', null, row); input.type = 'text'; input.value = initial || ''; input.style.flex = '1';
        input.addEventListener('keydown', function (e) {
          e.stopPropagation();
          if (e.key === 'Enter') { e.preventDefault(); submit(); }
        });
      }, [
        { label: '取消', onClick: function (close) { close(); } },
        { label: '確定', cls: 'ksh-primary', onClick: function () { submit(); } }
      ]);
      function submit() {
        var v = input.value.trim();
        if (!v) { input.focus(); return; }
        var overlay = root.querySelector('.ksh-modal-overlay'); if (overlay) overlay.parentNode.removeChild(overlay);
        onOk(v); root.focus();
      }
    }
    function modalField(body, label, control) {
      var row = el('div', 'row', null, body); var lab = el('label', '', label, row);
      lab.style.minWidth = '92px'; row.appendChild(control); return row;
    }

    /* ---- 格式化 ---- */
    function ensureCell(c, r) {
      var cell = cellAt(c, r);
      if (!cell) {
        cell = blankCellObj(defaultFmtObj()); sheet().cells.set(refName(c, r), cell);
      }
      if (!cell.fmt) cell.fmt = {}; return cell;
    }
    function setFmt(patch) {
      var rg = selRange(); var huge = (rg.c2 - rg.c1 + 1) * (rg.r2 - rg.r1 + 1) > 2000;
      mutate(function () {
        eachSelected(function (c, r) {
          if (huge && !cellAt(c, r) && !(c === sel.anchor.c && r === sel.anchor.r)) return; var cell = ensureCell(c, r);
          if (!cell) return;
          Object.keys(patch).forEach(function (k) {
            if (patch[k] === null || patch[k] === undefined || patch[k] === false) delete cell.fmt[k];
            else cell.fmt[k] = patch[k];
          });
        });
      });
      root.focus();
    }
    function toggleFmt(key) {
      var cell = cellAt(sel.anchor.c, sel.anchor.r); var patch = {}; patch[key] = !(cell && cell.fmt && cell.fmt[key]); setFmt(patch);
    }
    function toggleBorder() {
      var cell = cellAt(sel.anchor.c, sel.anchor.r);
      setFmt({ border: cell && cell.fmt && cell.fmt.border ? null : 'all' });
    }
    function clearFormats() {
      mutate(function () {
        eachSelected(function (c, r) {
          var cell = cellAt(c, r); if (cell) cell.fmt = defaultFmtObj();
        });
      });
      root.focus();
    }
    function applyFreeze(mode) {
      if (!mode) return;
      var f = { rows: 0, cols: 0 };
      if (mode === 'row') f.rows = 1;
      else if (mode === 'col') f.cols = 1;
      else if (mode === 'here') { f.rows = sel.anchor.r; f.cols = sel.anchor.c; }
      mutate(function () { sheet().freeze = f; });
      notify('凍結窗格', mode === 'none' ? '已取消凍結。'
        : '已凍結 ' + f.rows + ' 列、' + f.cols + ' 欄。');
    }
    function condFormatDialog() {
      var rg = selRange();
      showModal('條件式格式化', function (body, close) {
        var listWrap = el('div', '', null, body);
        function renderRules() {
          listWrap.innerHTML = ''; var rules = sheet().condFormats || [];
          if (!rules.length) {
            el('p', '', '尚無規則。在下方新增：符合條件的儲存格會套用指定顏色。', listWrap)
              .style.cssText = 'color:var(--kos-muted,#666);font-size:12px;';
          }
          rules.forEach(function (rule, i) {
            var row = el('div', 'row', null, listWrap); var swatch = el('span', '', '　', row);
            swatch.style.cssText = 'background:' + (rule.bg || '#fff2cc') + ';border:1px solid #ccc;border-radius:3px;';
            var desc = (rule.range || '全部') + '：值 ' + rule.op + ' ' + rule.value +
              (rule.op === 'between' ? ' ~ ' + rule.value2 : '');
            el('span', '', desc, row).style.flex = '1'; var del = el('button', 'ksh-btn', '刪除', row);
            del.type = 'button';
            del.addEventListener('click', function () {
              mutate(function () { sheet().condFormats.splice(i, 1); });
              renderRules();
            });
          });
        }
        renderRules(); var rangeInput = el('input', 'ksh-input'); rangeInput.type = 'text';
        rangeInput.value = rangeStr(rg); rangeInput.spellcheck = false; modalField(body, '套用範圍', rangeInput);
        var opSelect = el('select', 'ksh-select');
        [['>', '大於'], ['<', '小於'], ['>=', '大於等於'], ['<=', '小於等於'],
         ['=', '等於'], ['!=', '不等於'], ['between', '介於'], ['contains', '文字包含']]
          .forEach(function (p) { var o = el('option', '', p[1], opSelect); o.value = p[0]; });
        modalField(body, '條件', opSelect); var v1 = el('input', 'ksh-input'); v1.type = 'text'; v1.placeholder = '值';
        var v2 = el('input', 'ksh-input'); v2.type = 'text'; v2.placeholder = '上限（介於時）'; var vRow = modalField(body, '比較值', v1); vRow.appendChild(v2);
        var bgInput = el('input', 'ksh-color'); bgInput.type = 'color'; bgInput.value = '#fff2cc';
        var fgInput = el('input', 'ksh-color'); fgInput.type = 'color'; fgInput.value = '#7f6000';
        var useFg = el('input', ''); useFg.type = 'checkbox'; var cRow = modalField(body, '背景顏色', bgInput);
        cRow.appendChild(el('label', '', '同時設定字體顏色', cRow)); cRow.appendChild(useFg); cRow.appendChild(fgInput);
        var addBtn = el('button', 'ksh-btn ksh-primary', '新增規則', body); addBtn.type = 'button'; addBtn.style.marginTop = '8px';
        addBtn.addEventListener('click', function () {
          if (v1.value.trim() === '') { v1.focus(); return; }
          var rule = { range: rangeInput.value.trim().toUpperCase() || rangeStr(rg),
            op: opSelect.value, value: v1.value.trim(), value2: v2.value.trim(),
            bg: bgInput.value, color: useFg.checked ? fgInput.value : null };
          mutate(function () {
            if (!Array.isArray(sheet().condFormats)) sheet().condFormats = []; sheet().condFormats.push(rule);
          });
          renderRules();
        });
        void close;
      }, [{ label: '完成', cls: 'ksh-primary', onClick: function (close) { close(); } }]);
    }

    /* ---- 排序 ---- */
    function sortDialog() {
      var rg = selRange();
      if (rg.c1 === rg.c2 && rg.r1 === rg.r2) {
        var b = usedBounds(); if (b) rg = b;
      }
      if (rg.r2 <= rg.r1) { notify('排序', '請先選取至少兩列的範圍。'); return; }
      var firstRowText = false;
      for (var c = rg.c1; c <= rg.c2; c++) {
        if (typeof valueAt(c, rg.r1) === 'string' && valueAt(c, rg.r1) !== '') firstRowText = true;
      }
      var dirSelect, headerCheck;
      showModal('排序', function (body) {
        el('p', '', '範圍 ' + rangeStr(rg) + '，依第一欄（' + colName(rg.c1) + '）排序，整列一起移動。', body)
          .style.cssText = 'margin:0 0 6px;line-height:1.6;';
        dirSelect = el('select', 'ksh-select');
        [['asc', '遞增（小 → 大）'], ['desc', '遞減（大 → 小）']].forEach(function (p) {
          var o = el('option', '', p[1], dirSelect); o.value = p[0];
        });
        modalField(body, '方向', dirSelect);
        headerCheck = el('input', ''); headerCheck.type = 'checkbox'; headerCheck.checked = firstRowText;
        var row = modalField(body, '標題列', headerCheck); row.appendChild(el('label', '', '第一列是標題，不參與排序', row));
      }, [
        { label: '取消', onClick: function (close) { close(); } },
        { label: '排序', cls: 'ksh-primary', onClick: function (close) {
            close(); sortRange(rg, dirSelect.value, headerCheck.checked);
          } }
      ]);
    }
    function sortRange(rg, dir, hasHeader) {
      var startRow = rg.r1 + (hasHeader ? 1 : 0); if (rg.r2 <= startRow) return;
      mutate(function () {
        var rows = [];
        for (var r = startRow; r <= rg.r2; r++) {
          var cells = [];
          for (var c = rg.c1; c <= rg.c2; c++) {
            var cell = cellAt(c, r);
            cells.push({ raw: typedRaw(c, r), fmt: cloneFmt(cell && cell.fmt) });
          }
          rows.push({ cells: cells, key: valueAt(rg.c1, r), idx: r });
        }
        function rank(v) {
          return v === null || v === undefined || v === '' ? 4
            : typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2;
        }
        rows.sort(function (a, b) {
          var ra = rank(a.key), rb = rank(b.key); if (ra === 4 || rb === 4) return ra === rb ? a.idx - b.idx : ra === 4 ? 1 : -1;
          var cmp = 0; if (ra !== rb) cmp = ra - rb;
          else if (typeof a.key === 'number') cmp = a.key - b.key;
          else cmp = String(a.key).localeCompare(String(b.key), 'zh-Hant');
          if (dir === 'desc') cmp = -cmp; return cmp || a.idx - b.idx;
        });
        rows.forEach(function (rowData, i) {
          var tr = startRow + i;
          rowData.cells.forEach(function (cellData, dc) {
            setCellRaw(rg.c1 + dc, tr, cellData.raw, cellData.fmt);
          });
        });
      });
    }

    /* ---- 篩選 ---- */
    function toggleFilter() {
      if (filter) { filter = null; renderAll(); notify('篩選', '已清除篩選。'); return; }
      var rg = selRange();
      if (rg.r2 <= rg.r1) {
        var b = usedBounds(); if (b) rg = b;
      }
      if (rg.r2 <= rg.r1) { notify('篩選', '請先選取含標題列的資料範圍。'); return; }
      filter = { rg: rg, criteria: {}, hidden: new Set() };
      renderAll(); notify('篩選', '已啟用自動篩選，點標題列的 ▼ 選擇要顯示的值。');
    }
    function applyFilterCriteria() {
      filter.hidden = new Set();
      for (var r = filter.rg.r1 + 1; r <= filter.rg.r2; r++) {
        var hide = false;
        Object.keys(filter.criteria).forEach(function (colKey) {
          var v = valueAt(+colKey, r); var key = v === null || v === undefined ? '' : String(v); if (!filter.criteria[colKey].has(key)) hide = true;
        });
        if (hide) filter.hidden.add(r);
      }
    }
    function filterChecklist(col) {
      if (!filter) return; var seen = new Map();
      for (var r = filter.rg.r1 + 1; r <= filter.rg.r2; r++) {
        var v = valueAt(col, r); var key = v === null || v === undefined ? '' : String(v);
        if (!seen.has(key)) seen.set(key, { key: key, num: typeof v === 'number' ? v : null,
          label: key === '' ? '（空白）' : displayValue(v, (cellAt(col, r) || {}).fmt &&
            cellAt(col, r).fmt.numFmt) });
      }
      var items = Array.from(seen.values()).sort(function (a, b) {
        if (a.num !== null && b.num !== null) return a.num - b.num; if (a.num !== null) return -1;
        if (b.num !== null) return 1; return a.label.localeCompare(b.label, 'zh-Hant');
      });
      var current = filter.criteria[col]; var boxes = [];
      showModal('篩選「' + colName(col) + '」欄', function (body) {
        var tools = el('div', 'row', null, body);
        [['全選', true], ['全不選', false]].forEach(function (p) {
          var b = el('button', 'ksh-btn', p[0], tools); b.type = 'button';
          b.addEventListener('click', function () {
            boxes.forEach(function (box) { box.checked = p[1]; });
          });
        });
        var list = el('div', 'ksh-list', null, body);
        items.forEach(function (item) {
          var row = el('label', 'ksh-listitem', null, list); row.style.justifyContent = 'flex-start';
          var box = el('input', '', null, row); box.type = 'checkbox';
          box.checked = !current || current.has(item.key); box.dataset.key = item.key; boxes.push(box); el('span', '', item.label, row);
        });
        if (!items.length) el('div', 'ksh-listitem', '（無資料）', list);
      }, [
        { label: '清除此欄篩選', onClick: function (close) {
            delete filter.criteria[col]; applyFilterCriteria(); renderAll(); close();
          } },
        { label: '取消', onClick: function (close) { close(); } },
        { label: '套用', cls: 'ksh-primary', onClick: function (close) {
            var checked = boxes.filter(function (b) { return b.checked; })
              .map(function (b) { return b.dataset.key; });
            if (checked.length === items.length) delete filter.criteria[col];
            else filter.criteria[col] = new Set(checked);
            applyFilterCriteria(); renderAll(); close();
          } }
      ]);
    }

    /* ---- 尋找 / 取代 ---- */
    var findPanel = el('div', 'ksh-findpanel', null, root); var findTitle = el('div', 'row', null, findPanel);
    el('strong', '', '尋找與取代', findTitle).style.flex = '1'; var findClose = el('button', 'ksh-btn', '✕', findTitle); findClose.type = 'button';
    findClose.addEventListener('click', function () { toggleFind(false); });
    function findRow(label) {
      var row = el('div', 'row', null, findPanel); el('label', '', label, row).style.minWidth = '52px';
      var input = el('input', 'ksh-input', null, row); input.type = 'text'; input.spellcheck = false;
      return input;
    }
    var findInput = findRow('尋找'); var replaceInput = findRow('取代為');
    var findOpts = el('div', 'row', null, findPanel); var caseCheck = el('input', '', null, findOpts); caseCheck.type = 'checkbox';
    el('label', '', '區分大小寫', findOpts); var allSheetsCheck = el('input', '', null, findOpts); allSheetsCheck.type = 'checkbox';
    el('label', '', '所有工作表', findOpts); var findBtns = el('div', 'row', null, findPanel);
    var findMsg = el('div', '', '', findPanel); findMsg.style.cssText = 'font-size:12px;color:var(--kos-muted,#666);min-height:16px;';
    function findBtn(label, fn, primary) {
      var b = el('button', 'ksh-btn' + (primary ? ' ksh-primary' : ''), label, findBtns);
      b.type = 'button'; b.addEventListener('click', fn); return b;
    }
    findBtn('尋找下一個', function () { findNext(); }, true);
    findBtn('取代', function () { replaceOne(); });
    findBtn('全部取代', function () { replaceAll(); });
    [findInput, replaceInput].forEach(function (input) {
      input.addEventListener('keydown', function (e) {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); findNext(); }
        if (e.key === 'Escape') toggleFind(false);
      });
    });
    function toggleFind(show) {
      findPanel.style.display = show ? 'block' : 'none';
      if (show) {
        var raw = rawAt(sel.anchor.c, sel.anchor.r); if (raw && raw.charAt(0) !== '=') findInput.value = raw;
        setTimeout(function () { findInput.focus(); findInput.select(); }, 0);
      } else root.focus();
    }
    function matchText(text, needle) {
      if (!needle) return false;
      return caseCheck.checked ? text.indexOf(needle) >= 0
        : text.toLowerCase().indexOf(needle.toLowerCase()) >= 0;
    }
    function findCandidates() {
      var out = [];
      var sheetIdxs = allSheetsCheck.checked
        ? wb.sheets.map(function (_, i) { return i; }) : [wb.active];
      /* 從目前工作表開始，其餘依序 */
      sheetIdxs.sort(function (a, b) {
        return (a === wb.active ? -1 : 0) - (b === wb.active ? -1 : 0);
      });
      sheetIdxs.forEach(function (si) {
        var entries = [];
        wb.sheets[si].cells.forEach(function (cell, ref) {
          var p = parseRef(ref);
          if (p && cell && cell.raw !== '' && cell.raw !== null && cell.raw !== undefined) {
            entries.push({ si: si, c: p.col, r: p.row, cell: cell });
          }
        });
        entries.sort(function (a, b) { return a.r - b.r || a.c - b.c; });
        out = out.concat(entries);
      });
      return out;
    }
    function cellMatches(entry, needle) {
      var raw = String(entry.cell.raw); if (matchText(raw, needle)) return true; var v = null;
      try { v = wb.sheets[entry.si].get(refName(entry.c, entry.r)); } catch (e) { v = null; }
      return matchText(displayValue(v, entry.cell.fmt && entry.cell.fmt.numFmt), needle);
    }
    function findNext() {
      var needle = findInput.value;
      if (!needle) { findMsg.textContent = '請輸入要尋找的內容。'; return null; }
      var candidates = findCandidates().filter(function (e) { return cellMatches(e, needle); });
      if (!candidates.length) { findMsg.textContent = '找不到「' + needle + '」。'; lastFind = null; return null; }
      var startAfter = lastFind || { si: wb.active, c: sel.anchor.c, r: sel.anchor.r };
      var next = null;
      for (var i = 0; i < candidates.length; i++) {
        var e = candidates[i];
        var after = e.si !== startAfter.si ? e.si > startAfter.si || !allSheetsCheck.checked
          : e.r > startAfter.r || (e.r === startAfter.r && e.c > startAfter.c);
        if (after && !(lastFind && e.si === lastFind.si && e.c === lastFind.c && e.r === lastFind.r)) {
          next = e; break;
        }
      }
      if (!next) next = candidates[0]; lastFind = next; if (next.si !== wb.active) switchSheet(next.si);
      setSelection({ c: next.c, r: next.r });
      findMsg.textContent = '位於 ' + wb.sheets[next.si].name + '!' + refName(next.c, next.r) +
        '（共 ' + candidates.length + ' 處符合）';
      return next;
    }
    function replaceInRaw(raw, needle, replacement, all) {
      if (caseCheck.checked) {
        return all ? raw.split(needle).join(replacement) : raw.replace(needle, replacement);
      }
      var esc = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); return raw.replace(new RegExp(esc, all ? 'gi' : 'i'), replacement);
    }
    function replaceOne() {
      var needle = findInput.value; if (!needle) return; var c = sel.anchor.c, r = sel.anchor.r, raw = rawAt(c, r);
      if (matchText(raw, needle)) {
        var replaced = replaceInRaw(raw, needle, replaceInput.value, false);
        mutate(function () { setCellRaw(c, r, replaced); });
        findMsg.textContent = '已取代 ' + refName(c, r) + '。';
      }
      findNext();
    }
    function replaceAll() {
      var needle = findInput.value; if (!needle) return;
      var count = 0, cellsChanged = 0; var scope = allSheetsCheck.checked ? wb.sheets : [sheet()]; pushUndo();
      scope.forEach(function (sh) {
        var refs = [];
        sh.cells.forEach(function (cell, ref) {
          if (cell && typeof cell.raw === 'string' && matchText(cell.raw, needle)) refs.push(ref);
        });
        refs.forEach(function (ref) {
          var cell = sh.getCell(ref); var before = String(cell.raw); var after = replaceInRaw(before, needle, replaceInput.value, true);
          if (after !== before) {
            count += before.split(needle).length - 1 || 1; cellsChanged++; var fmt = cloneFmt(cell.fmt); sh.set(ref, after);
            var updated = sh.getCell(ref); if (updated) updated.fmt = fmt;
          }
        });
      });
      if (cellsChanged) afterChange(); else { undoStack.pop(); updateToolbarState(); }
      findMsg.textContent = cellsChanged
        ? '已在 ' + cellsChanged + ' 個儲存格中完成取代。'
        : '找不到可取代的內容（取代只作用於儲存格原始文字）。';
    }

    /* ---- 函數選擇器 ---- */
    function functionPicker() {
      var fns = (KOS.sheet && KOS.sheet.FUNCTIONS) || {}; var names = Object.keys(fns).sort();
      var selected = names[0] || null; var listEl, detailEl, searchInput;
      function insert(name) {
        if (!name) return;
        if (editing) {
          var input = editing.input; var start = input.selectionStart || input.value.length;
          var prefix = input.value.trim() === '' ? '=' : ''; var text = prefix + name + '()';
          input.value = input.value.slice(0, start) + text + input.value.slice(input.selectionEnd || start);
          input.focus(); var cur = start + text.length - 1;
          try { input.setSelectionRange(cur, cur); } catch (e) { /* ignore */ }
        } else {
          var raw = rawAt(sel.anchor.c, sel.anchor.r);
          if (raw.charAt(0) === '=') {
            startEdit(raw + name + '()', raw.length + name.length + 1);
          } else {
            startEdit('=' + name + '()', name.length + 2);
          }
        }
      }
      showModal('插入函數', function (body, close) {
        searchInput = el('input', 'ksh-input', null, body); searchInput.type = 'text';
        searchInput.placeholder = '搜尋函數名稱或說明…（共 ' + names.length + ' 個）'; searchInput.style.cssText = 'width:100%;margin-bottom:8px;';
        listEl = el('div', 'ksh-list', null, body); listEl.style.maxHeight = '300px'; detailEl = el('div', '', '', body);
        detailEl.style.cssText = 'font-size:12px;color:var(--kos-muted,#666);margin-top:8px;min-height:18px;line-height:1.5;';
        function renderList() {
          var q = searchInput.value.trim().toLowerCase(); listEl.innerHTML = '';
          var shown = names.filter(function (n) {
            if (!q) return true; var desc = (fns[n] && fns[n].desc) || '';
            return n.toLowerCase().indexOf(q) >= 0 || desc.toLowerCase().indexOf(q) >= 0;
          }).slice(0, 200);
          if (!shown.length) el('div', 'ksh-listitem', '找不到符合的函數', listEl);
          shown.forEach(function (n) {
            var item = el('div', 'ksh-listitem' + (n === selected ? ' sel' : ''), null, listEl);
            var nameEl = el('strong', '', n, item); nameEl.style.fontFamily = 'ui-monospace, monospace';
            var descEl = el('span', '', (fns[n] && fns[n].desc) || '', item);
            descEl.style.cssText = 'color:var(--kos-muted,#666);font-size:12px;text-align:right;';
            item.addEventListener('click', function () { selected = n; renderList(); });
            item.addEventListener('dblclick', function () { close(); insert(n); });
          });
          var info = fns[selected] || {};
          detailEl.textContent = selected
            ? selected + '：' + (info.desc || '') +
              (info.min !== undefined ? '（參數 ' + info.min + (info.max !== undefined && info.max !== info.min ? '–' + (info.max > 90 ? '多個' : info.max) : '') + ' 個）' : '')
            : '';
        }
        searchInput.addEventListener('input', renderList);
        searchInput.addEventListener('keydown', function (e) {
          e.stopPropagation();
          if (e.key === 'Enter' && selected) { e.preventDefault(); close(); insert(selected); }
        });
        renderList(); if (!names.length) detailEl.textContent = '函數庫尚未載入。';
      }, [
        { label: '取消', onClick: function (close) { close(); } },
        { label: '插入', cls: 'ksh-primary', onClick: function (close) { close(); insert(selected); } }
      ]);
    }

    /* ---- 圖表疊加 ---- */
    function chartGeomKey() {
      return [dataVersion, zoom, wb.active, selectedChartId, totalW, totalH,
        (sheet().charts || []).map(function (ch) {
          return ch.id + ':' + ch.x + ',' + ch.y + ',' + ch.w + 'x' + ch.h;
        }).join('|')].join('#');
    }
    function renderCharts() {
      var key = chartGeomKey(); if (key === chartsGeomKey) return;
      chartsGeomKey = key; chartsRenderedVersion = dataVersion; chartLayer.innerHTML = '';
      (sheet().charts || []).forEach(function (chart) {
        var div = el('div', 'ksh-chart' + (chart.id === selectedChartId ? ' sel' : ''), null, chartLayer);
        div.dataset.chartId = chart.id; div.style.left = colX[clamp(chart.x || 0, 0, COLS - 1)] + 'px';
        div.style.top = rowY[clamp(chart.y || 0, 0, ROWS - 1)] + 'px'; div.style.width = (chart.w || 480) * zoom + 'px';
        div.style.height = (chart.h || 320) * zoom + 'px'; div.title = '拖曳移動，雙擊編輯，Delete 刪除'; var canvas = el('canvas', '', null, div);
        if (chart.id === selectedChartId) {
          var handle = el('div', 'ksh-chart-resize', null, div);
          handle.addEventListener('mousedown', function (e) {
            e.preventDefault(); e.stopPropagation(); pushUndo();
            var startX = e.clientX, startY = e.clientY; var startW = chart.w || 480, startH = chart.h || 320;
            dragWith(function (ev) {
              chart.w = clamp(Math.round(startW + (ev.clientX - startX) / zoom), 240, 1400);
              chart.h = clamp(Math.round(startH + (ev.clientY - startY) / zoom), 160, 1000); div.style.width = chart.w * zoom + 'px';
              div.style.height = chart.h * zoom + 'px'; if (KOS.sheetCharts) KOS.sheetCharts.renderChart(canvas, chart, sheet());
            }, function () { dirty = true; dataVersion++; renderAll(); });
          });
        }
        div.addEventListener('mousedown', function (e) {
          if (e.button !== 0) return; e.preventDefault(); e.stopPropagation();
          if (editing) commitEdit(null); root.focus(); selectedChartId = chart.id;
          Array.prototype.forEach.call(chartLayer.children, function (child) {
            child.classList.toggle('sel', child.dataset.chartId === chart.id);
          });
          var startX = e.clientX, startY = e.clientY; var origLeft = parseFloat(div.style.left), origTop = parseFloat(div.style.top);
          var moved = false;
          dragWith(function (ev) {
            var dx = ev.clientX - startX, dy = ev.clientY - startY; if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
            div.style.left = Math.max(0, origLeft + dx) + 'px'; div.style.top = Math.max(0, origTop + dy) + 'px';
          }, function () {
            if (moved) {
              pushUndo(); var px = parseFloat(div.style.left), py = parseFloat(div.style.top); var c = 0, r = 0, i;
              for (i = 0; i < COLS; i++) if (Math.abs(colX[i] - px) < Math.abs(colX[c] - px)) c = i;
              for (i = 0; i < ROWS; i++) if (Math.abs(rowY[i] - py) < Math.abs(rowY[r] - py)) r = i;
              chart.x = c; chart.y = r; dirty = true; dataVersion++;
            }
            renderAll();
          });
        });
        div.addEventListener('dblclick', function (e) {
          e.preventDefault(); e.stopPropagation(); editChart(chart);
        });
        if (KOS.sheetCharts) KOS.sheetCharts.renderChart(canvas, chart, sheet());
      });
    }
    function insertChart() {
      if (!KOS.sheetCharts || !KOS.sheetCharts.openChartDialog) {
        notify('插入圖表', '圖表模組尚未載入。'); return;
      }
      var rg = selRange();
      if (rg.c1 === rg.c2 && rg.r1 === rg.r2) {
        var b = usedBounds(); if (b) rg = b;
      }
      KOS.sheetCharts.openChartDialog({
        sheet: sheet(), initialRange: rangeStr(rg), container: root,
        onDone: function (cfg) {
          cfg.x = rg.c1; cfg.y = clamp(rg.r2 + 2, 0, ROWS - 1);
          mutate(function () {
            if (!Array.isArray(sheet().charts)) sheet().charts = []; sheet().charts.push(cfg);
          });
          selectedChartId = cfg.id; renderCharts(); notify('插入圖表', '已插入' + (cfg.title ? '「' + cfg.title + '」' : '圖表') + '，可拖曳移動、雙擊編輯。');
        }
      });
    }
    function editChart(chart) {
      if (!KOS.sheetCharts) return;
      KOS.sheetCharts.openChartDialog({
        sheet: sheet(), chart: chart, container: root,
        onDone: function (cfg) {
          mutate(function () {
            var idx = sheet().charts.findIndex(function (ch) { return ch.id === chart.id; });
            if (idx >= 0) sheet().charts[idx] = cfg;
          });
          selectedChartId = cfg.id; renderCharts();
        }
      });
    }
    function deleteSelectedChart() {
      if (!selectedChartId) return; var id = selectedChartId; selectedChartId = null;
      mutate(function () {
        sheet().charts = (sheet().charts || []).filter(function (ch) { return ch.id !== id; });
      });
    }

    /* ---- 工作表分頁操作 ---- */
    function switchSheet(i) {
      if (i === wb.active || i < 0 || i >= wb.sheets.length) return; if (editing) commitEdit(null);
      viewState[wb.active] = {
        anchor: { c: sel.anchor.c, r: sel.anchor.r },
        focus: { c: sel.focus.c, r: sel.focus.r },
        scrollLeft: scroller.scrollLeft, scrollTop: scroller.scrollTop
      };
      wb.active = i; filter = null; selectedChartId = null; lastFind = null; var vs = viewState[i];
      sel.anchor = vs ? { c: vs.anchor.c, r: vs.anchor.r } : { c: 0, r: 0 };
      sel.focus = vs ? { c: vs.focus.c, r: vs.focus.r } : { c: 0, r: 0 };
      renderAll(); scroller.scrollLeft = vs ? vs.scrollLeft : 0;
      scroller.scrollTop = vs ? vs.scrollTop : 0; lastWindowKey = ''; renderGrid(true); root.focus();
    }
    function uniqueSheetName(base) {
      var name = base, n = 2;
      while (wb.sheets.some(function (s) { return s.name === name; })) {
        name = base + ' ' + n; n++;
      }
      return name;
    }
    function addSheet() {
      pushUndo(); var n = wb.sheets.length + 1;
      while (wb.sheets.some(function (s) { return s.name === '工作表' + n; })) n++;
      wb.addSheet('工作表' + n); wb.active = wb.sheets.length - 1;
      sel.anchor = { c: 0, r: 0 }; sel.focus = { c: 0, r: 0 };
      filter = null; selectedChartId = null; afterChange(); root.focus();
    }
    function renameSheetDialog(i) {
      promptDialog('重新命名工作表', '新名稱', wb.sheets[i].name, function (name) {
        if (wb.sheets.some(function (s, j) { return j !== i && s.name === name; })) {
          notify('重新命名', '已有同名工作表「' + name + '」。'); return;
        }
        mutate(function () {
          try { wb.renameSheet(i, name); } catch (e) { wb.sheets[i].name = name; }
        });
      });
    }
    function deleteSheetDialog(i) {
      if (wb.sheets.length <= 1) { notify('刪除工作表', '至少需保留一張工作表。'); return; }
      confirmDialog('刪除工作表',
        '確定要刪除「' + wb.sheets[i].name + '」嗎？此操作可復原（Ctrl+Z）。', [
          { label: '取消', onClick: function () { } },
          { label: '刪除', cls: 'ksh-danger', onClick: function () {
              mutate(function () {
                try { wb.removeSheet(i); } catch (e) { wb.sheets.splice(i, 1); }
                wb.active = clamp(wb.active, 0, wb.sheets.length - 1);
              });
              viewState = {}; filter = null; selectedChartId = null; renderAll();
            } }
        ]);
    }

    /* ---- 檔案存讀（VFS） ---- */
    var SHEETS_DIR = '/home/user/Sheets';
    function ensureDir(dir) {
      if (!KOS.fs) return;
      try { if (!KOS.fs.exists(dir)) KOS.fs.mkdir(dir, true); } catch (e) { /* ignore */ }
    }
    function listSheetFiles() {
      if (!KOS.fs) return []; ensureDir(SHEETS_DIR);
      try {
        return KOS.fs.list(SHEETS_DIR).filter(function (f) {
          return f.type !== 'dir' && /\.sheet$/i.test(f.name);
        }).sort(function (a, b) { return a.name.localeCompare(b.name, 'zh-Hant'); });
      } catch (e) { return []; }
    }
    function fileDialog(mode, afterSave) {
      var isSave = mode === 'save'; var nameInput;
      function confirm(close) {
        var name = nameInput.value.trim();
        if (!name) { nameInput.focus(); return; }
        var path = name.charAt(0) === '/' ? name : SHEETS_DIR + '/' + name; if (!/\.sheet$/i.test(path)) path += '.sheet';
        close();
        if (isSave) {
          var exists = false;
          try { exists = KOS.fs && KOS.fs.exists(path); } catch (e) { exists = false; }
          if (exists && path !== filePath) {
            confirmDialog('覆寫檔案', '「' + path.split('/').pop() + '」已存在，確定要覆寫嗎？', [
              { label: '取消', onClick: function () { } },
              { label: '覆寫', cls: 'ksh-danger', onClick: function () { doSave(path, afterSave); } }
            ]);
          } else doSave(path, afterSave);
        } else openPath(path);
      }
      showModal(isSave ? '另存新檔' : '開啟檔案', function (body, close) {
        el('p', '', '資料夾：' + SHEETS_DIR, body)
          .style.cssText = 'margin:0 0 8px;color:var(--kos-muted,#666);font-size:12px;';
        var list = el('div', 'ksh-list', null, body); var files = listSheetFiles();
        if (!files.length) el('div', 'ksh-listitem', '（此資料夾尚無 .sheet 檔案）', list);
        files.forEach(function (f) {
          var item = el('div', 'ksh-listitem', null, list); el('span', '', '📊 ' + f.name, item);
          var meta = el('span', '', f.size !== undefined ? Math.max(1, Math.round(f.size / 1024)) + ' KB' : '', item);
          meta.style.cssText = 'color:var(--kos-muted,#666);font-size:12px;';
          item.addEventListener('click', function () {
            nameInput.value = f.name;
            Array.prototype.forEach.call(list.children, function (ch) { ch.classList.remove('sel'); });
            item.classList.add('sel');
          });
          item.addEventListener('dblclick', function () { nameInput.value = f.name; confirm(close); });
        });
        nameInput = el('input', 'ksh-input'); nameInput.type = 'text'; nameInput.spellcheck = false;
        nameInput.value = isSave
          ? (filePath ? filePath.split('/').pop() : '未命名.sheet') : '';
        nameInput.placeholder = '檔名（例如 預算.sheet）'; modalField(body, '檔名', nameInput).style.marginTop = '10px';
        nameInput.style.flex = '1';
        nameInput.addEventListener('keydown', function (e) {
          e.stopPropagation();
          if (e.key === 'Enter') { e.preventDefault(); confirm(close); }
        });
      }, [
        { label: '取消', onClick: function (close) { close(); } },
        { label: isSave ? '儲存' : '開啟', cls: 'ksh-primary',
          onClick: function (close) { confirm(close); } }
      ]);
    }
    function openFileDialog() { fileDialog('open'); }
    function saveAsDialog(afterSave) { fileDialog('save', afterSave); }
    function openPath(path) {
      try {
        var loaded = deserializeWB(KOS.fs.read(path)); if (!loaded.sheets.length) loaded.addSheet('工作表1');
        wb = loaded; wb.active = clamp(wb.active || 0, 0, wb.sheets.length - 1);
        filePath = path; dirty = false; undoStack = []; redoStack = []; filter = null; selectedChartId = null;
        viewState = {}; sel.anchor = { c: 0, r: 0 }; sel.focus = { c: 0, r: 0 };
        scroller.scrollLeft = 0; scroller.scrollTop = 0; dataVersion++; renderAll(); notify('已開啟', path);
      } catch (e) {
        notify('無法開啟檔案', path + '：' + (e && e.message ? e.message : e));
      }
      root.focus();
    }
    function doSave(path, afterSave) {
      try {
        if (!KOS.fs) throw new Error('虛擬檔案系統尚未載入'); var parent = path.slice(0, path.lastIndexOf('/')) || '/';
        ensureDir(parent); KOS.fs.write(path, serializeWB(wb)); filePath = path; dirty = false; updateTitle();
        notify('已儲存', path); if (afterSave) afterSave();
      } catch (e) {
        notify('儲存失敗', path + '：' + (e && e.message ? e.message : e));
      }
    }
    function saveWorkbook(afterSave) {
      if (editing) commitEdit(null);
      if (!filePath) { saveAsDialog(afterSave); return; }
      doSave(filePath, afterSave);
    }

    /* ---- CSV ---- */
    csvFileInput.addEventListener('change', function () {
      var file = csvFileInput.files && csvFileInput.files[0]; csvFileInput.value = '';
      if (!file) return; var baseName = file.name.replace(/\.csv$/i, '') || '匯入資料';
      function done(text) {
        pushUndo(); var sh = sheetFromCSV(text, uniqueSheetName(baseName)); wb.sheets.push(sh); wb.active = wb.sheets.length - 1;
        sel.anchor = { c: 0, r: 0 }; sel.focus = { c: 0, r: 0 };
        filter = null; selectedChartId = null; afterChange(); notify('CSV 匯入', '已匯入為工作表「' + sh.name + '」。');
      }
      if (file.text) {
        file.text().then(done).catch(function (e) { notify('CSV 匯入失敗', String(e)); });
      } else if (typeof FileReader !== 'undefined') {
        var reader = new FileReader();
        reader.onload = function () { done(String(reader.result || '')); };
        reader.onerror = function () { notify('CSV 匯入失敗', '無法讀取檔案。'); };
        reader.readAsText(file);
      }
    });
    function exportCSV() {
      var csv = sheetToCSV(sheet()); var filename = sheet().name + '.csv';
      try {
        var blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
        var url = URL.createObjectURL(blob); var a = el('a', '', null, root); a.href = url; a.download = filename; a.click();
        setTimeout(function () {
          URL.revokeObjectURL(url); if (a.parentNode) a.parentNode.removeChild(a);
        }, 400);
        notify('CSV 匯出', '已匯出 ' + filename + '。');
      } catch (e) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(csv).catch(function () { });
          notify('CSV 匯出', '瀏覽器不支援下載，已把 CSV 複製到剪貼簿。');
        } else notify('CSV 匯出失敗', String(e && e.message || e));
      }
    }

    /* ---- 視窗生命週期 ---- */
    if (win.onResize) {
      win.onResize(function () {
        chartsGeomKey = ''; lastWindowKey = ''; renderGrid(true);
      });
    }
    if (typeof ResizeObserver !== 'undefined') {
      try {
        var ro = new ResizeObserver(function () { lastWindowKey = ''; renderGrid(false); });
        ro.observe(scroller);
      } catch (e) { /* ignore */ }
    }
    if (win.onClose) {
      win.onClose(function () {
        if (!dirty || forceClose) return true;
        confirmDialog('尚未儲存',
          '「' + (filePath ? filePath.split('/').pop() : '未命名.sheet') + '」有未儲存的變更，要先儲存嗎？', [
            { label: '取消', onClick: function () { } },
            { label: '不儲存', cls: 'ksh-danger', onClick: function () {
                forceClose = true; win.close();
              } },
            { label: '儲存', cls: 'ksh-primary', onClick: function () {
                saveWorkbook(function () { forceClose = true; win.close(); });
              } }
          ]);
        return false; /* 若 WM 支援 veto 則取消關閉，等待使用者選擇 */
      });
    }
    renderAll();
    setTimeout(function () { try { root.focus(); } catch (e) { /* ignore */ } }, 0);
    return { root: root, getWorkbook: function () { return wb; } };
  }

  KOS.sheetUI = { open: open };
  if (KOS.registerApp) {
    KOS.registerApp({
      id: 'sheet', name: 'WhiskyBoss Sheet', icon: '📊', category: '辦公',
      width: 980, height: 640, open: open
    });
  }
})();
