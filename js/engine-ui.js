/* WhiskyBoss Everything — engine-ui.js
   Canvas-drawn game UI for KOS.engine: widgets, HUD, dialogue, inventory.
   Logic cores are pure/headless-testable; every draw() guards its ctx.
   zh-TW labels. No external dependencies. */
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.engine = KOS.engine || {};
  var E = KOS.engine;

  /* ============================== helpers ============================== */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function clamp01(v) { return clamp(v, 0, 1); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, dflt) { return isNum(v) ? v : dflt; }
  function sign(v) { return v < 0 ? -1 : (v > 0 ? 1 : 0); }
  function wrapIndex(i, n) { if (n <= 0) return -1; return ((i % n) + n) % n; }
  function pad2(n) { n = Math.floor(Math.abs(n)); return (n < 10 ? '0' : '') + n; }

  function formatTime(sec) {
    sec = Math.max(0, Math.floor(num(sec, 0)));
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h > 0 ? h + ':' + pad2(m) + ':' + pad2(s) : m + ':' + pad2(s);
  }

  function formatNumber(n) {
    n = num(n, 0);
    var neg = n < 0; n = Math.abs(Math.round(n));
    var s = String(n), out = '';
    while (s.length > 3) { out = ',' + s.slice(-3) + out; s = s.slice(0, -3); }
    return (neg ? '-' : '') + s + out;
  }

  function formatCompact(n) {
    n = num(n, 0);
    var a = Math.abs(n);
    if (a >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (a >= 1e4) return (n / 1e3).toFixed(1) + 'K';
    return formatNumber(n);
  }

  var EASING = {
    linear: function (t) { return t; },
    easeInQuad: function (t) { return t * t; },
    easeOutQuad: function (t) { return 1 - (1 - t) * (1 - t); },
    easeInOutQuad: function (t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; },
    easeOutCubic: function (t) { return 1 - Math.pow(1 - t, 3); },
    easeInCubic: function (t) { return t * t * t; },
    easeOutBack: function (t) { var c = 1.70158; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); },
    easeOutBounce: function (t) {
      var n1 = 7.5625, d1 = 2.75;
      if (t < 1 / d1) return n1 * t * t;
      if (t < 2 / d1) return n1 * (t -= 1.5 / d1) * t + 0.75;
      if (t < 2.5 / d1) return n1 * (t -= 2.25 / d1) * t + 0.9375;
      return n1 * (t -= 2.625 / d1) * t + 0.984375;
    },
    easeOutElastic: function (t) {
      if (t === 0 || t === 1) return t;
      return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * (2 * Math.PI / 3)) + 1;
    }
  };
  function ease(name, t) {
    var fn = EASING[name] || EASING.linear;
    return fn(clamp01(t));
  }

  /* ============================== theme ================================ */

  var THEME = {
    font: '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif',
    fontMono: '"JetBrains Mono", Consolas, monospace',
    panel: 'rgba(18,22,34,0.92)',
    panelLight: 'rgba(34,42,64,0.95)',
    panelBorder: '#4a5a80',
    panelBorderDim: '#2c3752',
    text: '#eef2fb',
    textDim: '#9fb0cc',
    textFaint: '#64769a',
    accent: '#f5b942',
    accent2: '#4cc9f0',
    danger: '#ef476f',
    success: '#06d6a0',
    warning: '#ffd166',
    hp: '#e63950',
    hpGhost: '#ffb3c1',
    mp: '#3a86ff',
    stamina: '#80ed99',
    xp: '#b388ff',
    boss: '#c9184a',
    slot: 'rgba(255,255,255,0.06)',
    slotBorder: '#3d4c70',
    focusRing: '#ffd166',
    hover: 'rgba(255,255,255,0.10)',
    pressed: 'rgba(255,255,255,0.18)',
    disabled: 'rgba(120,130,155,0.45)',
    rarity: { common: '#c8d2e4', uncommon: '#06d6a0', rare: '#4cc9f0', epic: '#b388ff', legendary: '#f5b942', mythic: '#ef476f' }
  };
  var RARITY_LABEL = { common: '普通', uncommon: '優秀', rare: '稀有', epic: '史詩', legendary: '傳說', mythic: '神話' };
  function rarityColor(r) { return THEME.rarity[r] || THEME.rarity.common; }
  function rarityLabel(r) { return RARITY_LABEL[r] || '普通'; }

  /* ============================== rects ================================ */

  function rect(x, y, w, h) { return { x: num(x, 0), y: num(y, 0), w: Math.max(0, num(w, 0)), h: Math.max(0, num(h, 0)) }; }
  function rectContains(r, px, py) { return px >= r.x && py >= r.y && px < r.x + r.w && py < r.y + r.h; }
  function rectCenter(r) { return { x: r.x + r.w / 2, y: r.y + r.h / 2 }; }
  function rectInflate(r, dx, dy) {
    if (dy === undefined) dy = dx;
    return rect(r.x - dx, r.y - dy, r.w + dx * 2, r.h + dy * 2);
  }
  function rectInset(r, l, t, rr, b) {
    if (t === undefined) { t = l; rr = l; b = l; }
    else if (rr === undefined) { rr = l; b = t; }
    return rect(r.x + l, r.y + t, Math.max(0, r.w - l - rr), Math.max(0, r.h - t - b));
  }
  function rectIntersect(a, b) {
    var x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
    var r = Math.min(a.x + a.w, b.x + b.w), bt = Math.min(a.y + a.h, b.y + b.h);
    if (r <= x || bt <= y) return rect(x, y, 0, 0);
    return rect(x, y, r - x, bt - y);
  }
  function rectsOverlap(a, b) {
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  }
  function rectClampInside(r, outer) {
    var x = r.w >= outer.w ? outer.x : clamp(r.x, outer.x, outer.x + outer.w - r.w);
    var y = r.h >= outer.h ? outer.y : clamp(r.y, outer.y, outer.y + outer.h - r.h);
    return rect(x, y, r.w, r.h);
  }

  /* Anchor a box of size (w,h) inside `outer`.
     anchor: 'tl','tc','tr','ml','mc','mr','bl','bc','br' or {fx,fy} fractions. */
  function anchorRect(outer, w, h, anchor, marginX, marginY) {
    var fx = 0, fy = 0;
    if (typeof anchor === 'string') {
      fx = anchor.charAt(1) === 'c' ? 0.5 : (anchor.charAt(1) === 'r' ? 1 : 0);
      fy = anchor.charAt(0) === 'm' ? 0.5 : (anchor.charAt(0) === 'b' ? 1 : 0);
    } else if (anchor) { fx = num(anchor.fx, 0); fy = num(anchor.fy, 0); }
    var mx = num(marginX, 0), my = num(marginY, marginX || 0);
    var x = outer.x + (outer.w - w) * fx + (fx === 0 ? mx : (fx === 1 ? -mx : 0));
    var y = outer.y + (outer.h - h) * fy + (fy === 0 ? my : (fy === 1 ? -my : 0));
    return rect(x, y, w, h);
  }

  /* Stack boxes vertically (or horizontally) inside outer.
     sizes: array of heights (vertical) / widths (horizontal); -1 = flex share. */
  function stackLayout(outer, sizes, opts) {
    opts = opts || {};
    var vertical = opts.direction !== 'horizontal';
    var gap = num(opts.gap, 0), pad = num(opts.padding, 0);
    var inner = rectInset(outer, pad);
    var total = vertical ? inner.h : inner.w;
    var fixed = 0, flexCount = 0, i, s;
    for (i = 0; i < sizes.length; i++) {
      s = sizes[i];
      if (s < 0) flexCount++; else fixed += s;
    }
    var gaps = gap * Math.max(0, sizes.length - 1);
    var flexSize = flexCount > 0 ? Math.max(0, (total - fixed - gaps) / flexCount) : 0;
    var out = [], cursor = vertical ? inner.y : inner.x;
    for (i = 0; i < sizes.length; i++) {
      s = sizes[i] < 0 ? flexSize : sizes[i];
      out.push(vertical ? rect(inner.x, cursor, inner.w, s) : rect(cursor, inner.y, s, inner.h));
      cursor += s + gap;
    }
    return out;
  }

  /* Grid of cells; returns array of rects row-major. */
  function gridLayout(outer, cols, rows, opts) {
    opts = opts || {};
    cols = Math.max(1, Math.floor(cols) || 1);
    rows = Math.max(1, Math.floor(rows) || 1);
    var gapX = num(opts.gapX, num(opts.gap, 0)), gapY = num(opts.gapY, num(opts.gap, 0));
    var pad = num(opts.padding, 0);
    var inner = rectInset(outer, pad);
    var cw = opts.cellW ? opts.cellW : (inner.w - gapX * (cols - 1)) / cols;
    var ch = opts.cellH ? opts.cellH : (inner.h - gapY * (rows - 1)) / rows;
    var out = [];
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        out.push(rect(inner.x + c * (cw + gapX), inner.y + r * (ch + gapY), cw, ch));
      }
    }
    return out;
  }

  /* Row of fixed-width items with optional flex spacers (-1). */
  function rowLayout(outer, widths, gap) {
    return stackLayout(outer, widths, { direction: 'horizontal', gap: gap || 0 });
  }
  function columnLayout(outer, heights, gap) {
    return stackLayout(outer, heights, { direction: 'vertical', gap: gap || 0 });
  }

  /* Distribute `count` equal slots across width, returning x offsets. */
  function distribute(width, count, slotW, align) {
    if (count <= 0) return [];
    var total = slotW * count;
    var start = 0, step = slotW;
    if (align === 'center') start = (width - total) / 2;
    else if (align === 'end') start = width - total;
    else if (align === 'space-between' && count > 1) step = (width - slotW) / (count - 1);
    else if (align === 'space-around') { step = width / count; start = (step - slotW) / 2; }
    var out = [];
    for (var i = 0; i < count; i++) out.push(start + i * step);
    return out;
  }

  /* ============================ draw helpers =========================== */

  function roundRectPath(ctx, x, y, w, h, r) {
    r = Math.min(num(r, 6), w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r);
    ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h);
    ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
  }

  function fillRound(ctx, r, radius, color) {
    if (!ctx) return;
    ctx.save();
    ctx.fillStyle = color;
    roundRectPath(ctx, r.x, r.y, r.w, r.h, radius);
    ctx.fill();
    ctx.restore();
  }

  function strokeRound(ctx, r, radius, color, lineWidth) {
    if (!ctx) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = num(lineWidth, 1);
    roundRectPath(ctx, r.x, r.y, r.w, r.h, radius);
    ctx.stroke();
    ctx.restore();
  }

  function setFont(ctx, size, bold, mono) {
    ctx.font = (bold ? '700 ' : '') + size + 'px ' + (mono ? THEME.fontMono : THEME.font);
  }

  /* Measure text; headless fallback approximates CJK as full-width. */
  function measureText(ctx, text, size) {
    text = String(text == null ? '' : text);
    if (ctx && ctx.measureText) {
      if (size) setFont(ctx, size);
      return ctx.measureText(text).width;
    }
    var w = 0, s = num(size, 14);
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      w += code >= 0x2e80 ? s : s * 0.55;
    }
    return w;
  }

  function truncateText(ctx, text, maxW, size) {
    text = String(text == null ? '' : text);
    if (measureText(ctx, text, size) <= maxW) return text;
    var ell = '…';
    var lo = 0, hi = text.length;
    while (lo < hi) {
      var mid = Math.ceil((lo + hi) / 2);
      if (measureText(ctx, text.slice(0, mid) + ell, size) <= maxW) lo = mid;
      else hi = mid - 1;
    }
    return text.slice(0, lo) + ell;
  }

  /* Greedy word/char wrap. CJK chars may break anywhere. */
  function wrapText(ctx, text, maxW, size) {
    var lines = [];
    var paragraphs = String(text == null ? '' : text).split('\n');
    for (var p = 0; p < paragraphs.length; p++) {
      var para = paragraphs[p];
      if (para === '') { lines.push(''); continue; }
      var line = '';
      var tokens = para.match(/[A-Za-z0-9_]+|\s+|./g) || [];
      for (var i = 0; i < tokens.length; i++) {
        var tok = tokens[i];
        if (line !== '' && measureText(ctx, line + tok, size) > maxW) {
          lines.push(line.replace(/\s+$/, ''));
          line = /^\s+$/.test(tok) ? '' : tok;
        } else {
          line += tok;
        }
        while (line.length > 1 && measureText(ctx, line, size) > maxW) {
          var cut = line.length - 1;
          while (cut > 1 && measureText(ctx, line.slice(0, cut), size) > maxW) cut--;
          lines.push(line.slice(0, cut));
          line = line.slice(cut);
        }
      }
      lines.push(line.replace(/\s+$/, ''));
    }
    return lines;
  }

  function drawText(ctx, text, x, y, opts) {
    if (!ctx) return;
    opts = opts || {};
    ctx.save();
    setFont(ctx, num(opts.size, 14), !!opts.bold, !!opts.mono);
    ctx.fillStyle = opts.color || THEME.text;
    ctx.textAlign = opts.align || 'left';
    ctx.textBaseline = opts.baseline || 'middle';
    if (opts.shadow) { ctx.shadowColor = 'rgba(0,0,0,0.7)'; ctx.shadowBlur = 3; ctx.shadowOffsetY = 1; }
    var t = opts.maxW ? truncateText(ctx, text, opts.maxW, num(opts.size, 14)) : String(text == null ? '' : text);
    ctx.fillText(t, x, y);
    ctx.restore();
  }

  function drawPanelFrame(ctx, r, opts) {
    if (!ctx) return;
    opts = opts || {};
    var radius = num(opts.radius, 10);
    ctx.save();
    if (opts.shadow !== false) {
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 14;
      ctx.shadowOffsetY = 4;
    }
    ctx.fillStyle = opts.fill || THEME.panel;
    roundRectPath(ctx, r.x, r.y, r.w, r.h, radius);
    ctx.fill();
    ctx.restore();
    strokeRound(ctx, r, radius, opts.border || THEME.panelBorder, num(opts.borderWidth, 1.5));
    if (opts.innerLine !== false && r.w > 12 && r.h > 12) {
      strokeRound(ctx, rectInset(r, 3), Math.max(2, radius - 3), 'rgba(255,255,255,0.07)', 1);
    }
    if (opts.title) {
      var titleH = num(opts.titleH, 34);
      ctx.save();
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      roundRectPath(ctx, r.x, r.y, r.w, titleH, radius);
      ctx.fill();
      ctx.fillRect(r.x, r.y + titleH - radius, r.w, radius);
      ctx.restore();
      drawText(ctx, opts.title, r.x + 14, r.y + titleH / 2, { size: 15, bold: true, color: THEME.accent });
      ctx.save();
      ctx.strokeStyle = THEME.panelBorderDim;
      ctx.beginPath();
      ctx.moveTo(r.x + 8, r.y + titleH);
      ctx.lineTo(r.x + r.w - 8, r.y + titleH);
      ctx.stroke();
      ctx.restore();
    }
  }

  /* Nine-slice-ish frame: corners drawn as L brackets, edges as lines,
     centre filled. `slice` = corner length. Pure canvas, no image needed. */
  function drawNineSlice(ctx, r, slice, opts) {
    if (!ctx) return;
    opts = opts || {};
    slice = clamp(num(slice, 14), 4, Math.min(r.w, r.h) / 2);
    var border = opts.border || THEME.panelBorder;
    var lw = num(opts.borderWidth, 2);
    ctx.save();
    ctx.fillStyle = opts.fill || THEME.panel;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeStyle = border;
    ctx.lineWidth = lw;
    /* edges (between corners) */
    ctx.beginPath();
    ctx.moveTo(r.x + slice, r.y + lw / 2); ctx.lineTo(r.x + r.w - slice, r.y + lw / 2);
    ctx.moveTo(r.x + slice, r.y + r.h - lw / 2); ctx.lineTo(r.x + r.w - slice, r.y + r.h - lw / 2);
    ctx.moveTo(r.x + lw / 2, r.y + slice); ctx.lineTo(r.x + lw / 2, r.y + r.h - slice);
    ctx.moveTo(r.x + r.w - lw / 2, r.y + slice); ctx.lineTo(r.x + r.w - lw / 2, r.y + r.h - slice);
    ctx.stroke();
    /* corner brackets with accent dot */
    var corners = [
      [r.x, r.y, 1, 1], [r.x + r.w, r.y, -1, 1],
      [r.x, r.y + r.h, 1, -1], [r.x + r.w, r.y + r.h, -1, -1]
    ];
    ctx.strokeStyle = opts.corner || THEME.accent;
    ctx.lineWidth = lw + 1;
    for (var i = 0; i < corners.length; i++) {
      var cx = corners[i][0], cy = corners[i][1], sx = corners[i][2], sy = corners[i][3];
      ctx.beginPath();
      ctx.moveTo(cx + sx * slice, cy + sy * lw / 2);
      ctx.lineTo(cx + sx * lw / 2, cy + sy * lw / 2);
      ctx.lineTo(cx + sx * lw / 2, cy + sy * slice);
      ctx.stroke();
      ctx.fillStyle = opts.corner || THEME.accent;
      ctx.beginPath();
      ctx.arc(cx + sx * (lw + 3), cy + sy * (lw + 3), 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawFocusRing(ctx, r, radius, time) {
    if (!ctx) return;
    var pulse = 0.65 + 0.35 * Math.sin(num(time, 0) * 6);
    ctx.save();
    ctx.globalAlpha = pulse;
    strokeRound(ctx, rectInflate(r, 2), num(radius, 8) + 2, THEME.focusRing, 2);
    ctx.restore();
  }

  function drawKeyHint(ctx, key, x, y, opts) {
    if (!ctx) return 0;
    opts = opts || {};
    var size = num(opts.size, 11);
    var w = Math.max(20, measureText(ctx, key, size) + 12);
    var r = rect(x, y - 10, w, 20);
    fillRound(ctx, r, 5, 'rgba(255,255,255,0.10)');
    strokeRound(ctx, r, 5, THEME.panelBorder, 1);
    drawText(ctx, key, x + w / 2, y, { size: size, align: 'center', mono: true, color: THEME.textDim });
    return w;
  }

  /* ============================ Widget base ============================ */

  var nextWidgetId = 1;

  function Widget(opts) {
    opts = opts || {};
    this.id = opts.id || ('w' + (nextWidgetId++));
    this.bounds = rect(opts.x, opts.y, num(opts.w, 120), num(opts.h, 36));
    this.visible = opts.visible !== false;
    this.enabled = opts.enabled !== false;
    this.focusable = !!opts.focusable;
    this.hovered = false;
    this.pressed = false;
    this.focused = false;
    this.parent = null;
    this.children = [];
    this.tooltip = opts.tooltip || null;
    this.onActivate = opts.onActivate || null;
    this.onHover = opts.onHover || null;
    this.onFocus = opts.onFocus || null;
    this.onBlur = opts.onBlur || null;
    this.userData = opts.userData || null;
    this.time = 0;
  }
  Widget.prototype.setBounds = function (x, y, w, h) {
    if (x && typeof x === 'object') this.bounds = rect(x.x, x.y, x.w, x.h);
    else this.bounds = rect(x, y, w, h);
    this.layout();
    return this;
  };
  Widget.prototype.layout = function () {};
  Widget.prototype.containsPoint = function (px, py) {
    return this.visible && rectContains(this.bounds, px, py);
  };
  Widget.prototype.hitTest = function (px, py) {
    if (!this.visible || !rectContains(this.bounds, px, py)) return null;
    for (var i = this.children.length - 1; i >= 0; i--) {
      var hit = this.children[i].hitTest(px, py);
      if (hit) return hit;
    }
    return this;
  };
  Widget.prototype.addChild = function (child) {
    if (child.parent) child.parent.removeChild(child);
    child.parent = this;
    this.children.push(child);
    return child;
  };
  Widget.prototype.removeChild = function (child) {
    var i = this.children.indexOf(child);
    if (i >= 0) { this.children.splice(i, 1); child.parent = null; }
    return child;
  };
  Widget.prototype.clearChildren = function () {
    for (var i = 0; i < this.children.length; i++) this.children[i].parent = null;
    this.children = [];
  };
  Widget.prototype.collectFocusable = function (out) {
    out = out || [];
    if (!this.visible) return out;
    if (this.focusable && this.enabled) out.push(this);
    for (var i = 0; i < this.children.length; i++) this.children[i].collectFocusable(out);
    return out;
  };
  Widget.prototype.setHovered = function (v) {
    v = !!v && this.enabled;
    if (this.hovered !== v) {
      this.hovered = v;
      if (this.onHover) this.onHover(v, this);
    }
    if (!v) this.pressed = false;
  };
  Widget.prototype.setFocused = function (v) {
    v = !!v;
    if (this.focused === v) return;
    this.focused = v;
    if (v && this.onFocus) this.onFocus(this);
    if (!v && this.onBlur) this.onBlur(this);
  };
  /* Pointer events: {type:'move'|'down'|'up', x, y, button}. Returns true if consumed. */
  Widget.prototype.handlePointer = function (ev) {
    if (!this.visible) return false;
    for (var i = this.children.length - 1; i >= 0; i--) {
      if (this.children[i].handlePointer(ev)) return true;
    }
    if (!this.enabled) { this.setHovered(false); return false; }
    var inside = rectContains(this.bounds, ev.x, ev.y);
    if (ev.type === 'move') { this.setHovered(inside); return inside; }
    if (ev.type === 'down' && inside) { this.pressed = true; return true; }
    if (ev.type === 'up') {
      var was = this.pressed;
      this.pressed = false;
      if (was && inside) { this.activate(); return true; }
      return was;
    }
    return false;
  };
  Widget.prototype.activate = function () {
    if (!this.enabled) return false;
    if (this.onActivate) this.onActivate(this);
    return true;
  };
  /* Key events: {key:'ArrowDown'|'Enter'|...}. Returns true if consumed. */
  Widget.prototype.handleKey = function (ev) {
    if (!this.visible || !this.enabled) return false;
    if ((ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Spacebar') && this.focusable) {
      return this.activate();
    }
    return false;
  };
  Widget.prototype.update = function (dt) {
    this.time += num(dt, 0);
    for (var i = 0; i < this.children.length; i++) this.children[i].update(dt);
  };
  Widget.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    for (var i = 0; i < this.children.length; i++) this.children[i].draw(ctx);
  };
  Widget.prototype.drawStateOverlay = function (ctx, radius) {
    if (!ctx) return;
    if (this.pressed) fillRound(ctx, this.bounds, radius || 8, THEME.pressed);
    else if (this.hovered) fillRound(ctx, this.bounds, radius || 8, THEME.hover);
    if (this.focused) drawFocusRing(ctx, this.bounds, radius || 8, this.time);
    if (!this.enabled) fillRound(ctx, this.bounds, radius || 8, 'rgba(10,12,20,0.45)');
  };

  function inherit(Child, Parent) {
    Child.prototype = Object.create(Parent.prototype);
    Child.prototype.constructor = Child;
  }

  /* ========================= Focus navigation ========================== */
  /* Directional (keyboard arrows / gamepad d-pad) + linear (Tab) focus. */

  function FocusManager(root) {
    this.root = root || null;
    this.current = null;
    this.wrap = true;
  }
  FocusManager.prototype.setRoot = function (root) {
    this.root = root;
    if (this.current && root && root.collectFocusable().indexOf(this.current) < 0) {
      this.focus(null);
    }
  };
  FocusManager.prototype.focusables = function () {
    return this.root ? this.root.collectFocusable() : [];
  };
  FocusManager.prototype.focus = function (widget) {
    if (this.current && this.current !== widget) this.current.setFocused(false);
    this.current = widget || null;
    if (this.current) this.current.setFocused(true);
    return this.current;
  };
  FocusManager.prototype.focusFirst = function () {
    var list = this.focusables();
    return this.focus(list.length ? list[0] : null);
  };
  FocusManager.prototype.focusById = function (id) {
    var list = this.focusables();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return this.focus(list[i]);
    return null;
  };
  FocusManager.prototype.moveLinear = function (dir) {
    var list = this.focusables();
    if (!list.length) return null;
    var i = list.indexOf(this.current);
    if (i < 0) return this.focus(dir < 0 ? list[list.length - 1] : list[0]);
    var next = i + (dir < 0 ? -1 : 1);
    if (this.wrap) next = wrapIndex(next, list.length);
    else next = clamp(next, 0, list.length - 1);
    return this.focus(list[next]);
  };
  /* Pick the best candidate in a direction: must lie mostly that way,
     scored by primary-axis distance + 2.5x cross-axis misalignment. */
  FocusManager.prototype.moveDirectional = function (dx, dy) {
    var list = this.focusables();
    if (!list.length) return null;
    if (!this.current || list.indexOf(this.current) < 0) return this.focusFirst();
    var from = rectCenter(this.current.bounds);
    var best = null, bestScore = Infinity;
    for (var i = 0; i < list.length; i++) {
      var w = list[i];
      if (w === this.current) continue;
      var c = rectCenter(w.bounds);
      var vx = c.x - from.x, vy = c.y - from.y;
      var primary = vx * dx + vy * dy;
      if (primary <= 1) continue;
      var cross = Math.abs(vx * dy - vy * dx);
      var score = primary + cross * 2.5;
      if (score < bestScore) { bestScore = score; best = w; }
    }
    if (best) return this.focus(best);
    if (!this.wrap) return this.current;
    /* wrap: farthest widget in the opposite direction, nearest cross-axis */
    var wrapBest = null, wrapScore = Infinity;
    for (var j = 0; j < list.length; j++) {
      var w2 = list[j];
      if (w2 === this.current) continue;
      var c2 = rectCenter(w2.bounds);
      var primary2 = (c2.x - from.x) * dx + (c2.y - from.y) * dy;
      var cross2 = Math.abs((c2.x - from.x) * dy - (c2.y - from.y) * dx);
      var score2 = primary2 + cross2 * 2.5;
      if (score2 < wrapScore) { wrapScore = score2; wrapBest = w2; }
    }
    return wrapBest ? this.focus(wrapBest) : this.current;
  };
  FocusManager.prototype.handleKey = function (ev) {
    if (!ev) return false;
    switch (ev.key) {
      case 'ArrowUp': case 'w': case 'W': this.moveDirectional(0, -1); return true;
      case 'ArrowDown': case 's': case 'S': this.moveDirectional(0, 1); return true;
      case 'ArrowLeft': case 'a': case 'A': this.moveDirectional(-1, 0); return true;
      case 'ArrowRight': case 'd': case 'D': this.moveDirectional(1, 0); return true;
      case 'Tab': this.moveLinear(ev.shiftKey ? -1 : 1); return true;
      default: return false;
    }
  };
  /* Gamepad-style axes with deadzone -> directional step (edge triggered). */
  FocusManager.prototype.pollAxes = function (ax, ay, deadzone) {
    var dz = num(deadzone, 0.5);
    var dir = null;
    if (Math.abs(ax) > Math.abs(ay)) { if (Math.abs(ax) > dz) dir = [sign(ax), 0]; }
    else if (Math.abs(ay) > dz) dir = [0, sign(ay)];
    var key = dir ? dir.join(',') : null;
    if (key && key !== this._lastAxisKey) {
      this._lastAxisKey = key;
      this.moveDirectional(dir[0], dir[1]);
      return true;
    }
    if (!key) this._lastAxisKey = null;
    return false;
  };

  /* ============================== Label ================================ */

  function Label(opts) {
    opts = opts || {};
    Widget.call(this, opts);
    this.text = opts.text || '';
    this.size = num(opts.size, 14);
    this.bold = !!opts.bold;
    this.color = opts.color || THEME.text;
    this.align = opts.align || 'left';
  }
  inherit(Label, Widget);
  Label.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var b = this.bounds;
    var x = this.align === 'center' ? b.x + b.w / 2 : (this.align === 'right' ? b.x + b.w : b.x);
    drawText(ctx, this.text, x, b.y + b.h / 2, {
      size: this.size, bold: this.bold, color: this.enabled ? this.color : THEME.disabled,
      align: this.align, maxW: b.w
    });
  };

  /* ============================== Button =============================== */

  function Button(opts) {
    opts = opts || {};
    opts.focusable = opts.focusable !== false;
    Widget.call(this, opts);
    this.label = opts.label || '按鈕';
    this.icon = opts.icon || null;
    this.size = num(opts.size, 15);
    this.style = opts.style || 'normal'; /* normal | primary | danger | ghost */
    this.keyHint = opts.keyHint || null;
    this.badge = opts.badge != null ? String(opts.badge) : null;
  }
  inherit(Button, Widget);
  Button.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var b = this.bounds, r = 9;
    var fills = {
      normal: 'rgba(52,66,98,0.95)', primary: '#b97e14',
      danger: 'rgba(150,32,58,0.95)', ghost: 'rgba(255,255,255,0.04)'
    };
    fillRound(ctx, b, r, fills[this.style] || fills.normal);
    strokeRound(ctx, b, r, this.style === 'primary' ? THEME.accent : THEME.panelBorder, 1.2);
    this.drawStateOverlay(ctx, r);
    var label = (this.icon ? this.icon + ' ' : '') + this.label;
    drawText(ctx, label, b.x + b.w / 2, b.y + b.h / 2 + (this.pressed ? 1 : 0), {
      size: this.size, bold: this.style === 'primary',
      color: this.enabled ? THEME.text : THEME.disabled, align: 'center', maxW: b.w - 16, shadow: true
    });
    if (this.keyHint) drawKeyHint(ctx, this.keyHint, b.x + 8, b.y + b.h / 2);
    if (this.badge) {
      var bw = Math.max(20, measureText(ctx, this.badge, 11) + 10);
      var br = rect(b.x + b.w - bw - 6, b.y + 5, bw, 18);
      fillRound(ctx, br, 9, THEME.danger);
      drawText(ctx, this.badge, br.x + bw / 2, br.y + 9, { size: 11, bold: true, align: 'center' });
    }
  };

  /* ========================= Toggle / Checkbox ========================= */

  function Toggle(opts) {
    opts = opts || {};
    opts.focusable = opts.focusable !== false;
    Widget.call(this, opts);
    this.label = opts.label || '開關';
    this.value = !!opts.value;
    this.onChange = opts.onChange || null;
    this.anim = this.value ? 1 : 0;
  }
  inherit(Toggle, Widget);
  Toggle.prototype.setValue = function (v, silent) {
    v = !!v;
    if (this.value === v) return this.value;
    this.value = v;
    if (!silent && this.onChange) this.onChange(v, this);
    return v;
  };
  Toggle.prototype.activate = function () {
    if (!this.enabled) return false;
    this.setValue(!this.value);
    if (this.onActivate) this.onActivate(this);
    return true;
  };
  Toggle.prototype.handleKey = function (ev) {
    if (ev.key === 'ArrowLeft') { this.setValue(false); return true; }
    if (ev.key === 'ArrowRight') { this.setValue(true); return true; }
    return Widget.prototype.handleKey.call(this, ev);
  };
  Toggle.prototype.update = function (dt) {
    Widget.prototype.update.call(this, dt);
    var target = this.value ? 1 : 0;
    var step = num(dt, 0) * 10;
    this.anim = target > this.anim ? Math.min(target, this.anim + step) : Math.max(target, this.anim - step);
  };
  Toggle.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var b = this.bounds;
    drawText(ctx, this.label, b.x, b.y + b.h / 2, {
      size: 14, color: this.enabled ? THEME.text : THEME.disabled, maxW: b.w - 60
    });
    var tw = 46, th = 24;
    var track = rect(b.x + b.w - tw, b.y + (b.h - th) / 2, tw, th);
    fillRound(ctx, track, th / 2, this.anim > 0.5 ? 'rgba(6,214,160,0.75)' : 'rgba(255,255,255,0.14)');
    strokeRound(ctx, track, th / 2, THEME.panelBorder, 1);
    var knobX = track.x + 3 + (tw - th) * ease('easeInOutQuad', this.anim);
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(knobX + (th - 6) / 2, track.y + th / 2, (th - 6) / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    if (this.focused) drawFocusRing(ctx, track, th / 2, this.time);
  };

  function Checkbox(opts) {
    opts = opts || {};
    opts.focusable = opts.focusable !== false;
    Widget.call(this, opts);
    this.label = opts.label || '選項';
    this.value = !!opts.value;
    this.onChange = opts.onChange || null;
  }
  inherit(Checkbox, Widget);
  Checkbox.prototype.setValue = function (v, silent) {
    v = !!v;
    if (this.value === v) return v;
    this.value = v;
    if (!silent && this.onChange) this.onChange(v, this);
    return v;
  };
  Checkbox.prototype.activate = function () {
    if (!this.enabled) return false;
    this.setValue(!this.value);
    if (this.onActivate) this.onActivate(this);
    return true;
  };
  Checkbox.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var b = this.bounds, box = 20;
    var br = rect(b.x, b.y + (b.h - box) / 2, box, box);
    fillRound(ctx, br, 5, this.value ? 'rgba(245,185,66,0.9)' : 'rgba(255,255,255,0.08)');
    strokeRound(ctx, br, 5, this.value ? THEME.accent : THEME.panelBorder, 1.2);
    if (this.value) {
      ctx.save();
      ctx.strokeStyle = '#1a1405';
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(br.x + 4, br.y + box / 2);
      ctx.lineTo(br.x + box * 0.42, br.y + box - 5);
      ctx.lineTo(br.x + box - 4, br.y + 5);
      ctx.stroke();
      ctx.restore();
    }
    drawText(ctx, this.label, b.x + box + 10, b.y + b.h / 2, {
      size: 14, color: this.enabled ? THEME.text : THEME.disabled, maxW: b.w - box - 12
    });
    if (this.focused) drawFocusRing(ctx, rect(b.x - 2, b.y + 2, b.w + 4, b.h - 4), 7, this.time);
  };

  /* Radio group: options with single selection. */
  function RadioGroup(opts) {
    opts = opts || {};
    opts.focusable = opts.focusable !== false;
    Widget.call(this, opts);
    this.label = opts.label || '';
    this.options = (opts.options || []).map(function (o) {
      return typeof o === 'string' ? { value: o, label: o } : o;
    });
    this.index = clamp(Math.floor(num(opts.index, 0)), 0, Math.max(0, this.options.length - 1));
    this.onChange = opts.onChange || null;
    this.rowH = num(opts.rowH, 30);
  }
  inherit(RadioGroup, Widget);
  RadioGroup.prototype.value = function () {
    return this.options.length ? this.options[this.index].value : null;
  };
  RadioGroup.prototype.select = function (i, silent) {
    if (!this.options.length) return null;
    i = clamp(Math.floor(i), 0, this.options.length - 1);
    if (i === this.index) return this.value();
    this.index = i;
    if (!silent && this.onChange) this.onChange(this.value(), i, this);
    return this.value();
  };
  RadioGroup.prototype.selectValue = function (v, silent) {
    for (var i = 0; i < this.options.length; i++) {
      if (this.options[i].value === v) return this.select(i, silent);
    }
    return null;
  };
  RadioGroup.prototype.handleKey = function (ev) {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowRight') { this.select(wrapIndex(this.index + 1, this.options.length)); return true; }
    if (ev.key === 'ArrowUp' || ev.key === 'ArrowLeft') { this.select(wrapIndex(this.index - 1, this.options.length)); return true; }
    return false;
  };
  RadioGroup.prototype.handlePointer = function (ev) {
    if (!this.visible || !this.enabled) return false;
    var b = this.bounds;
    var top = b.y + (this.label ? 26 : 0);
    if (ev.type === 'down' && rectContains(b, ev.x, ev.y)) {
      var i = Math.floor((ev.y - top) / this.rowH);
      if (i >= 0 && i < this.options.length) { this.select(i); return true; }
    }
    return Widget.prototype.handlePointer.call(this, ev);
  };
  RadioGroup.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var b = this.bounds;
    var y = b.y;
    if (this.label) {
      drawText(ctx, this.label, b.x, y + 13, { size: 13, bold: true, color: THEME.textDim });
      y += 26;
    }
    for (var i = 0; i < this.options.length; i++) {
      var cy = y + i * this.rowH + this.rowH / 2;
      ctx.save();
      ctx.strokeStyle = i === this.index ? THEME.accent : THEME.panelBorder;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(b.x + 10, cy, 8, 0, Math.PI * 2);
      ctx.stroke();
      if (i === this.index) {
        ctx.fillStyle = THEME.accent;
        ctx.beginPath();
        ctx.arc(b.x + 10, cy, 4.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      drawText(ctx, this.options[i].label, b.x + 28, cy, {
        size: 14, color: i === this.index ? THEME.text : THEME.textDim, maxW: b.w - 30
      });
    }
    if (this.focused) drawFocusRing(ctx, b, 8, this.time);
  };

  /* ============================== Slider =============================== */

  function Slider(opts) {
    opts = opts || {};
    opts.focusable = opts.focusable !== false;
    Widget.call(this, opts);
    this.label = opts.label || '';
    this.min = num(opts.min, 0);
    this.max = num(opts.max, 1);
    if (this.max < this.min) { var t = this.min; this.min = this.max; this.max = t; }
    this.step = num(opts.step, 0);
    this.value = this._snap(clamp(num(opts.value, this.min), this.min, this.max));
    this.onChange = opts.onChange || null;
    this.format = opts.format || null;
    this.dragging = false;
    this.showValue = opts.showValue !== false;
  }
  inherit(Slider, Widget);
  Slider.prototype._snap = function (v) {
    v = clamp(v, this.min, this.max);
    if (this.step > 0) {
      v = this.min + Math.round((v - this.min) / this.step) * this.step;
      v = clamp(v, this.min, this.max);
      /* avoid 0.30000000004 artifacts */
      v = Math.round(v * 1e10) / 1e10;
    }
    return v;
  };
  Slider.prototype.setValue = function (v, silent) {
    var nv = this._snap(num(v, this.value));
    if (nv === this.value) return this.value;
    this.value = nv;
    if (!silent && this.onChange) this.onChange(nv, this);
    return nv;
  };
  Slider.prototype.fraction = function () {
    var span = this.max - this.min;
    return span <= 0 ? 0 : clamp01((this.value - this.min) / span);
  };
  Slider.prototype.setFraction = function (f, silent) {
    return this.setValue(this.min + clamp01(f) * (this.max - this.min), silent);
  };
  Slider.prototype.trackRect = function () {
    var b = this.bounds;
    var labelW = this.label ? Math.min(110, b.w * 0.32) : 0;
    var valueW = this.showValue ? 56 : 0;
    return rect(b.x + labelW, b.y + b.h / 2 - 4, Math.max(20, b.w - labelW - valueW), 8);
  };
  Slider.prototype.valueFromX = function (x) {
    var t = this.trackRect();
    return this.min + clamp01((x - t.x) / t.w) * (this.max - this.min);
  };
  Slider.prototype.nudge = function (dir, big) {
    var amount = this.step > 0 ? this.step : (this.max - this.min) / 20;
    if (big) amount *= 10;
    return this.setValue(this.value + dir * amount);
  };
  Slider.prototype.handleKey = function (ev) {
    switch (ev.key) {
      case 'ArrowLeft': case 'ArrowDown': this.nudge(-1, ev.shiftKey); return true;
      case 'ArrowRight': case 'ArrowUp': this.nudge(1, ev.shiftKey); return true;
      case 'Home': this.setValue(this.min); return true;
      case 'End': this.setValue(this.max); return true;
      case 'PageDown': this.nudge(-1, true); return true;
      case 'PageUp': this.nudge(1, true); return true;
      default: return false;
    }
  };
  Slider.prototype.handlePointer = function (ev) {
    if (!this.visible || !this.enabled) return false;
    var t = this.trackRect();
    var hit = rectInflate(t, 6, 12);
    if (ev.type === 'down' && rectContains(hit, ev.x, ev.y)) {
      this.dragging = true;
      this.pressed = true;
      this.setValue(this.valueFromX(ev.x));
      return true;
    }
    if (ev.type === 'move' && this.dragging) {
      this.setValue(this.valueFromX(ev.x));
      return true;
    }
    if (ev.type === 'up' && this.dragging) {
      this.dragging = false;
      this.pressed = false;
      return true;
    }
    if (ev.type === 'move') this.setHovered(rectContains(this.bounds, ev.x, ev.y));
    return false;
  };
  Slider.prototype.displayValue = function () {
    if (this.format) return this.format(this.value);
    if (this.max <= 1 && this.min >= 0) return Math.round(this.value * 100) + '%';
    return String(Math.round(this.value * 100) / 100);
  };
  Slider.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var b = this.bounds, t = this.trackRect();
    if (this.label) {
      drawText(ctx, this.label, b.x, b.y + b.h / 2, {
        size: 14, color: this.enabled ? THEME.text : THEME.disabled, maxW: t.x - b.x - 8
      });
    }
    fillRound(ctx, t, 4, 'rgba(255,255,255,0.13)');
    var fw = t.w * this.fraction();
    if (fw > 0) fillRound(ctx, rect(t.x, t.y, fw, t.h), 4, THEME.accent);
    if (this.step > 0) {
      var ticks = Math.floor((this.max - this.min) / this.step);
      if (ticks > 0 && ticks <= 40) {
        ctx.save();
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        for (var i = 1; i < ticks; i++) {
          ctx.fillRect(t.x + t.w * i / ticks - 0.5, t.y + 1, 1, t.h - 2);
        }
        ctx.restore();
      }
    }
    var kx = t.x + fw;
    ctx.save();
    ctx.fillStyle = this.dragging || this.hovered ? '#ffffff' : '#dbe4f5';
    ctx.strokeStyle = THEME.panelBorder;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(kx, t.y + t.h / 2, this.dragging ? 10 : 8.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    if (this.showValue) {
      drawText(ctx, this.displayValue(), b.x + b.w, b.y + b.h / 2, {
        size: 13, mono: true, align: 'right', color: THEME.textDim
      });
    }
    if (this.focused) drawFocusRing(ctx, rectInflate(t, 4, 8), 8, this.time);
  };

  /* Stepper: [-] value [+] numeric control. */
  function Stepper(opts) {
    opts = opts || {};
    opts.focusable = opts.focusable !== false;
    Widget.call(this, opts);
    this.label = opts.label || '';
    this.min = num(opts.min, 0);
    this.max = num(opts.max, 99);
    this.step = num(opts.step, 1);
    this.value = clamp(num(opts.value, this.min), this.min, this.max);
    this.onChange = opts.onChange || null;
    this.format = opts.format || null;
  }
  inherit(Stepper, Widget);
  Stepper.prototype.setValue = function (v, silent) {
    var nv = clamp(num(v, this.value), this.min, this.max);
    if (nv === this.value) return nv;
    this.value = nv;
    if (!silent && this.onChange) this.onChange(nv, this);
    return nv;
  };
  Stepper.prototype.inc = function () { return this.setValue(this.value + this.step); };
  Stepper.prototype.dec = function () { return this.setValue(this.value - this.step); };
  Stepper.prototype.handleKey = function (ev) {
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp' || ev.key === '+') { this.inc(); return true; }
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown' || ev.key === '-') { this.dec(); return true; }
    return false;
  };
  Stepper.prototype.handlePointer = function (ev) {
    if (!this.visible || !this.enabled || ev.type !== 'down') return false;
    var b = this.bounds;
    if (!rectContains(b, ev.x, ev.y)) return false;
    if (ev.x < b.x + b.w - 76) return false;
    if (ev.x < b.x + b.w - 48) this.dec(); else this.inc();
    return true;
  };
  Stepper.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var b = this.bounds;
    drawText(ctx, this.label, b.x, b.y + b.h / 2, { size: 14, maxW: b.w - 92 });
    var cy = b.y + b.h / 2;
    var minus = rect(b.x + b.w - 76, cy - 13, 26, 26);
    var plus = rect(b.x + b.w - 26, cy - 13, 26, 26);
    fillRound(ctx, minus, 6, 'rgba(255,255,255,0.08)');
    fillRound(ctx, plus, 6, 'rgba(255,255,255,0.08)');
    drawText(ctx, '−', minus.x + 13, cy, { size: 16, align: 'center' });
    drawText(ctx, '+', plus.x + 13, cy, { size: 16, align: 'center' });
    var txt = this.format ? this.format(this.value) : String(this.value);
    drawText(ctx, txt, b.x + b.w - 38, cy, { size: 14, mono: true, align: 'center' });
    if (this.focused) drawFocusRing(ctx, b, 8, this.time);
  };

  /* =============================== Tabs ================================ */

  function Tabs(opts) {
    opts = opts || {};
    opts.focusable = opts.focusable !== false;
    Widget.call(this, opts);
    this.tabs = (opts.tabs || []).map(function (t) {
      return typeof t === 'string' ? { id: t, label: t } : t;
    });
    this.index = clamp(Math.floor(num(opts.index, 0)), 0, Math.max(0, this.tabs.length - 1));
    this.onChange = opts.onChange || null;
    this.tabH = num(opts.tabH, 38);
    this._animFrom = this.index;
    this._animT = 1;
  }
  inherit(Tabs, Widget);
  Tabs.prototype.current = function () { return this.tabs[this.index] || null; };
  Tabs.prototype.select = function (i, silent) {
    if (!this.tabs.length) return null;
    i = wrapIndex(Math.floor(i), this.tabs.length);
    if (i === this.index) return this.current();
    this._animFrom = this.index;
    this._animT = 0;
    this.index = i;
    if (!silent && this.onChange) this.onChange(this.current(), i, this);
    return this.current();
  };
  Tabs.prototype.selectId = function (id, silent) {
    for (var i = 0; i < this.tabs.length; i++) {
      if (this.tabs[i].id === id) return this.select(i, silent);
    }
    return null;
  };
  Tabs.prototype.next = function () { return this.select(this.index + 1); };
  Tabs.prototype.prev = function () { return this.select(this.index - 1); };
  Tabs.prototype.tabRects = function () {
    var b = this.bounds;
    if (!this.tabs.length) return [];
    var w = b.w / this.tabs.length;
    var out = [];
    for (var i = 0; i < this.tabs.length; i++) out.push(rect(b.x + i * w, b.y, w, this.tabH));
    return out;
  };
  Tabs.prototype.contentRect = function () {
    var b = this.bounds;
    return rect(b.x, b.y + this.tabH, b.w, Math.max(0, b.h - this.tabH));
  };
  Tabs.prototype.handleKey = function (ev) {
    if (ev.key === 'ArrowRight' || ev.key === 'Tab' && ev.ctrlKey) { this.next(); return true; }
    if (ev.key === 'ArrowLeft') { this.prev(); return true; }
    if (/^[1-9]$/.test(ev.key || '')) {
      var i = parseInt(ev.key, 10) - 1;
      if (i < this.tabs.length) { this.select(i); return true; }
    }
    return false;
  };
  Tabs.prototype.handlePointer = function (ev) {
    if (!this.visible || !this.enabled) return false;
    var rects = this.tabRects();
    if (ev.type === 'move') {
      this._hoverTab = -1;
      for (var i = 0; i < rects.length; i++) if (rectContains(rects[i], ev.x, ev.y)) this._hoverTab = i;
      return this._hoverTab >= 0;
    }
    if (ev.type === 'down') {
      for (var j = 0; j < rects.length; j++) {
        if (rectContains(rects[j], ev.x, ev.y)) { this.select(j); return true; }
      }
    }
    return false;
  };
  Tabs.prototype.update = function (dt) {
    Widget.prototype.update.call(this, dt);
    if (this._animT < 1) this._animT = Math.min(1, this._animT + num(dt, 0) * 6);
  };
  Tabs.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var rects = this.tabRects();
    for (var i = 0; i < rects.length; i++) {
      var r = rects[i], active = i === this.index;
      fillRound(ctx, rectInset(r, 2, 2, 2, 0), 8,
        active ? 'rgba(245,185,66,0.20)' : (this._hoverTab === i ? THEME.hover : 'rgba(255,255,255,0.03)'));
      var label = (this.tabs[i].icon ? this.tabs[i].icon + ' ' : '') + this.tabs[i].label;
      drawText(ctx, label, r.x + r.w / 2, r.y + r.h / 2, {
        size: 14, bold: active, align: 'center', maxW: r.w - 10,
        color: active ? THEME.accent : THEME.textDim
      });
      if (this.tabs[i].badge != null) {
        drawText(ctx, String(this.tabs[i].badge), r.x + r.w - 14, r.y + 12, {
          size: 11, bold: true, align: 'center', color: THEME.danger
        });
      }
    }
    if (rects.length) {
      var from = rects[this._animFrom] || rects[this.index];
      var to = rects[this.index];
      var t = ease('easeOutCubic', this._animT);
      var ux = lerp(from.x, to.x, t), uw = lerp(from.w, to.w, t);
      ctx.save();
      ctx.fillStyle = THEME.accent;
      ctx.fillRect(ux + 10, this.bounds.y + this.tabH - 3, uw - 20, 3);
      ctx.restore();
    }
  };

  /* ============================ Menu / ListMenu ======================== */
  /* Items: {id,label,icon,hint,disabled,badge,submenu,checked,value}      */

  function normalizeItem(it) {
    if (typeof it === 'string') return { id: it, label: it };
    it = it || {};
    return {
      id: it.id != null ? it.id : it.label,
      label: it.label != null ? String(it.label) : String(it.id || ''),
      icon: it.icon || null,
      hint: it.hint || null,
      disabled: !!it.disabled,
      badge: it.badge != null ? String(it.badge) : null,
      checked: it.checked,
      value: it.value,
      submenu: it.submenu || null,
      danger: !!it.danger,
      separator: !!it.separator
    };
  }

  function Menu(opts) {
    opts = opts || {};
    opts.focusable = opts.focusable !== false;
    Widget.call(this, opts);
    this.items = (opts.items || []).map(normalizeItem);
    this.rowH = num(opts.rowH, 38);
    this.title = opts.title || null;
    this.wrap = opts.wrap !== false;
    this.onSelect = opts.onSelect || null;
    this.onCursor = opts.onCursor || null;
    this.cursor = this._firstEnabled(0, 1);
    this._typeBuffer = '';
    this._typeTime = -10;
    this._hoverIndex = -1;
    this.scrollTop = 0;
    this.cursorAnimY = null;
  }
  inherit(Menu, Widget);
  Menu.prototype._firstEnabled = function (from, dir) {
    var n = this.items.length;
    if (!n) return -1;
    for (var k = 0; k < n; k++) {
      var i = wrapIndex(from + dir * k, n);
      if (!this.items[i].disabled && !this.items[i].separator) return i;
    }
    return -1;
  };
  Menu.prototype.setItems = function (items) {
    this.items = (items || []).map(normalizeItem);
    if (this.cursor >= this.items.length || (this.items[this.cursor] && this.items[this.cursor].disabled)) {
      this.cursor = this._firstEnabled(0, 1);
    }
    this.scrollTop = 0;
    return this;
  };
  Menu.prototype.currentItem = function () {
    return this.cursor >= 0 ? this.items[this.cursor] || null : null;
  };
  Menu.prototype.setCursor = function (i, silent) {
    if (i < 0 || i >= this.items.length) return this.cursor;
    if (this.items[i].disabled || this.items[i].separator) return this.cursor;
    if (i !== this.cursor) {
      this.cursor = i;
      this._ensureVisible();
      if (!silent && this.onCursor) this.onCursor(this.currentItem(), i, this);
    }
    return this.cursor;
  };
  Menu.prototype.move = function (dir) {
    var n = this.items.length;
    if (!n) return -1;
    var start = this.cursor < 0 ? (dir > 0 ? -1 : 0) : this.cursor;
    for (var k = 1; k <= n; k++) {
      var i = start + dir * k;
      if (this.wrap) i = wrapIndex(i, n);
      else if (i < 0 || i >= n) return this.cursor;
      if (!this.items[i].disabled && !this.items[i].separator) {
        this.setCursor(i);
        return this.cursor;
      }
      if (!this.wrap && (start + dir * k < 0 || start + dir * k >= n)) return this.cursor;
    }
    return this.cursor;
  };
  Menu.prototype.pageMove = function (dir) {
    var visible = Math.max(1, Math.floor(this.viewHeight() / this.rowH));
    var target = clamp(this.cursor + dir * visible, 0, this.items.length - 1);
    var found = this._firstEnabled(target, dir);
    if (found >= 0) this.setCursor(found);
    else {
      found = this._firstEnabled(target, -dir);
      if (found >= 0) this.setCursor(found);
    }
    return this.cursor;
  };
  Menu.prototype.home = function () {
    var i = this._firstEnabled(0, 1);
    if (i >= 0) this.setCursor(i);
    return this.cursor;
  };
  Menu.prototype.end = function () {
    var i = this._firstEnabled(this.items.length - 1, -1);
    if (i >= 0) this.setCursor(i);
    return this.cursor;
  };
  /* Typeahead: typing letters jumps to next label with that prefix.
     Buffer resets after 0.8s; repeating same char cycles matches. */
  Menu.prototype.typeahead = function (ch, now) {
    if (!ch || ch.length !== 1) return -1;
    now = isNum(now) ? now : this.time;
    if (now - this._typeTime > 0.8) this._typeBuffer = '';
    this._typeTime = now;
    var repeated = this._typeBuffer.length > 0 &&
      this._typeBuffer.split('').every(function (c) { return c === ch; });
    this._typeBuffer = repeated ? ch : this._typeBuffer + ch;
    var query = this._typeBuffer.toLowerCase();
    var n = this.items.length;
    var start = repeated ? this.cursor + 1 : Math.max(0, this.cursor);
    for (var k = 0; k < n; k++) {
      var i = wrapIndex(start + k, n);
      var it = this.items[i];
      if (it.disabled || it.separator) continue;
      if (it.label.toLowerCase().indexOf(query) === 0) {
        this.setCursor(i);
        return i;
      }
    }
    /* fall back: contains match */
    for (var j = 0; j < n; j++) {
      var idx = wrapIndex(start + j, n);
      var item = this.items[idx];
      if (item.disabled || item.separator) continue;
      if (item.label.toLowerCase().indexOf(query) >= 0) {
        this.setCursor(idx);
        return idx;
      }
    }
    return -1;
  };
  Menu.prototype.viewHeight = function () {
    return this.bounds.h - (this.title ? 40 : 0) - 12;
  };
  Menu.prototype.contentHeight = function () {
    var h = 0;
    for (var i = 0; i < this.items.length; i++) h += this.items[i].separator ? 13 : this.rowH;
    return h;
  };
  Menu.prototype.itemY = function (index) {
    var y = 0;
    for (var i = 0; i < index && i < this.items.length; i++) {
      y += this.items[i].separator ? 13 : this.rowH;
    }
    return y;
  };
  Menu.prototype.maxScroll = function () {
    return Math.max(0, this.contentHeight() - this.viewHeight());
  };
  Menu.prototype._ensureVisible = function () {
    if (this.cursor < 0) return;
    var y = this.itemY(this.cursor);
    var vh = this.viewHeight();
    if (y < this.scrollTop) this.scrollTop = y;
    else if (y + this.rowH > this.scrollTop + vh) this.scrollTop = y + this.rowH - vh;
    this.scrollTop = clamp(this.scrollTop, 0, this.maxScroll());
  };
  Menu.prototype.scrollBy = function (dy) {
    this.scrollTop = clamp(this.scrollTop + dy, 0, this.maxScroll());
    return this.scrollTop;
  };
  Menu.prototype.indexAtPoint = function (px, py) {
    var b = this.bounds;
    if (!rectContains(b, px, py)) return -1;
    var localY = py - b.y - (this.title ? 40 : 6) + this.scrollTop;
    if (localY < 0) return -1;
    var y = 0;
    for (var i = 0; i < this.items.length; i++) {
      var h = this.items[i].separator ? 13 : this.rowH;
      if (localY >= y && localY < y + h) return this.items[i].separator ? -1 : i;
      y += h;
    }
    return -1;
  };
  Menu.prototype.activate = function () {
    var item = this.currentItem();
    if (!item || item.disabled || !this.enabled) return false;
    if (item.checked !== undefined) item.checked = !item.checked;
    if (this.onSelect) this.onSelect(item, this.cursor, this);
    if (this.onActivate) this.onActivate(this);
    return true;
  };
  Menu.prototype.handleKey = function (ev) {
    if (!this.enabled) return false;
    switch (ev.key) {
      case 'ArrowDown': case 'j': this.move(1); return true;
      case 'ArrowUp': case 'k': this.move(-1); return true;
      case 'PageDown': this.pageMove(1); return true;
      case 'PageUp': this.pageMove(-1); return true;
      case 'Home': this.home(); return true;
      case 'End': this.end(); return true;
      case 'Enter': case ' ': case 'z': case 'Z': return this.activate();
      default:
        if (ev.key && ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey) {
          return this.typeahead(ev.key) >= 0;
        }
        return false;
    }
  };
  Menu.prototype.handlePointer = function (ev) {
    if (!this.visible || !this.enabled) return false;
    if (ev.type === 'wheel') {
      if (rectContains(this.bounds, ev.x, ev.y)) { this.scrollBy(num(ev.deltaY, 0)); return true; }
      return false;
    }
    var idx = this.indexAtPoint(ev.x, ev.y);
    if (ev.type === 'move') {
      this._hoverIndex = idx;
      if (idx >= 0 && !this.items[idx].disabled) this.setCursor(idx);
      return idx >= 0;
    }
    if (ev.type === 'down' && idx >= 0) {
      if (!this.items[idx].disabled) {
        var wasCursor = this.cursor === idx;
        this.setCursor(idx);
        this.pressed = true;
        if (ev.doubleClick || wasCursor && ev.confirmOnSecondClick) this.activate();
      }
      return true;
    }
    if (ev.type === 'up') {
      var was = this.pressed;
      this.pressed = false;
      if (was && idx >= 0 && idx === this.cursor && ev.activateOnUp !== false) {
        this.activate();
        return true;
      }
      return was;
    }
    return false;
  };
  Menu.prototype.update = function (dt) {
    Widget.prototype.update.call(this, dt);
    if (this.cursor >= 0) {
      var target = this.itemY(this.cursor);
      if (this.cursorAnimY === null) this.cursorAnimY = target;
      var k = 1 - Math.pow(0.0001, num(dt, 0)); /* frame-rate independent */
      this.cursorAnimY += (target - this.cursorAnimY) * clamp01(k);
      if (Math.abs(target - this.cursorAnimY) < 0.5) this.cursorAnimY = target;
    }
  };
  Menu.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var b = this.bounds;
    drawPanelFrame(ctx, b, { title: this.title, radius: 10 });
    var top = b.y + (this.title ? 40 : 6);
    var vh = this.viewHeight();
    ctx.save();
    ctx.beginPath();
    ctx.rect(b.x + 4, top, b.w - 8, vh);
    ctx.clip();
    if (this.cursor >= 0 && this.cursorAnimY !== null) {
      var cy = top + this.cursorAnimY - this.scrollTop;
      fillRound(ctx, rect(b.x + 8, cy + 2, b.w - 16, this.rowH - 4), 8, 'rgba(245,185,66,0.20)');
      ctx.fillStyle = THEME.accent;
      ctx.fillRect(b.x + 8, cy + 6, 3, this.rowH - 12);
    }
    var y = top - this.scrollTop;
    for (var i = 0; i < this.items.length; i++) {
      var it = this.items[i];
      if (it.separator) {
        ctx.save();
        ctx.strokeStyle = THEME.panelBorderDim;
        ctx.beginPath();
        ctx.moveTo(b.x + 16, y + 6);
        ctx.lineTo(b.x + b.w - 16, y + 6);
        ctx.stroke();
        ctx.restore();
        y += 13;
        continue;
      }
      var midY = y + this.rowH / 2;
      if (midY > top - this.rowH && midY < top + vh + this.rowH) {
        var color = it.disabled ? THEME.disabled
          : (it.danger ? THEME.danger : (i === this.cursor ? THEME.text : THEME.textDim));
        var x = b.x + 22;
        if (it.checked !== undefined) {
          drawText(ctx, it.checked ? '☑' : '☐', x, midY, { size: 15, color: color });
          x += 24;
        }
        var label = (it.icon ? it.icon + ' ' : '') + it.label;
        drawText(ctx, label, x, midY, {
          size: 15, bold: i === this.cursor, color: color,
          maxW: b.w - (x - b.x) - 70
        });
        if (it.hint) {
          drawText(ctx, it.hint, b.x + b.w - 20, midY, {
            size: 12, align: 'right', color: THEME.textFaint, mono: true
          });
        }
        if (it.submenu) {
          drawText(ctx, '›', b.x + b.w - 18, midY, { size: 18, align: 'right', color: THEME.textDim });
        }
        if (it.badge) {
          var bw = Math.max(20, measureText(ctx, it.badge, 11) + 10);
          var br = rect(b.x + b.w - bw - 16, midY - 9, bw, 18);
          fillRound(ctx, br, 9, THEME.danger);
          drawText(ctx, it.badge, br.x + bw / 2, midY, { size: 11, bold: true, align: 'center' });
        }
      }
      y += this.rowH;
    }
    ctx.restore();
    drawScrollbar(ctx, rect(b.x + b.w - 10, top, 5, vh), this.scrollTop, vh, this.contentHeight());
    if (this.focused) drawFocusRing(ctx, b, 10, this.time);
  };
  var ListMenu = Menu;

  /* Scrollbar math + drawing, shared by Menu / ScrollList / dialogue. */
  function scrollbarMath(viewH, contentH, scrollTop, minThumb) {
    viewH = Math.max(0, num(viewH, 0));
    contentH = Math.max(0, num(contentH, 0));
    if (contentH <= viewH || viewH <= 0) {
      return { needed: false, thumbH: viewH, thumbY: 0, maxScroll: 0, ratio: 0 };
    }
    var maxScroll = contentH - viewH;
    var thumbH = Math.max(num(minThumb, 24), viewH * viewH / contentH);
    var ratio = clamp01(num(scrollTop, 0) / maxScroll);
    return {
      needed: true,
      thumbH: thumbH,
      thumbY: ratio * (viewH - thumbH),
      maxScroll: maxScroll,
      ratio: ratio
    };
  }
  function scrollFromThumbY(thumbY, viewH, contentH) {
    var m = scrollbarMath(viewH, contentH, 0);
    if (!m.needed) return 0;
    var travel = viewH - m.thumbH;
    return travel <= 0 ? 0 : clamp01(thumbY / travel) * m.maxScroll;
  }
  function drawScrollbar(ctx, track, scrollTop, viewH, contentH) {
    if (!ctx) return;
    var m = scrollbarMath(viewH, contentH, scrollTop);
    if (!m.needed) return;
    fillRound(ctx, track, track.w / 2, 'rgba(255,255,255,0.07)');
    fillRound(ctx, rect(track.x, track.y + m.thumbY, track.w, m.thumbH),
      track.w / 2, 'rgba(245,185,66,0.65)');
  }

  /* ============================= ScrollList ============================ */
  /* Generic virtualised list: renders only visible rows via drawRow.     */

  function ScrollList(opts) {
    opts = opts || {};
    opts.focusable = opts.focusable !== false;
    Widget.call(this, opts);
    this.items = opts.items || [];
    this.rowH = num(opts.rowH, 34);
    this.drawRow = opts.drawRow || null;
    this.labelOf = opts.labelOf || function (it) {
      return typeof it === 'string' ? it : (it && (it.label || it.name || it.id)) || '';
    };
    this.onSelect = opts.onSelect || null;
    this.onActivateItem = opts.onActivateItem || null;
    this.cursor = this.items.length ? 0 : -1;
    this.scrollTop = 0;
    this._dragThumb = false;
    this._dragOffset = 0;
  }
  inherit(ScrollList, Widget);
  ScrollList.prototype.setItems = function (items) {
    this.items = items || [];
    this.cursor = this.items.length ? clamp(this.cursor, 0, this.items.length - 1) : -1;
    this.scrollTop = clamp(this.scrollTop, 0, this.maxScroll());
    return this;
  };
  ScrollList.prototype.viewHeight = function () { return Math.max(0, this.bounds.h - 8); };
  ScrollList.prototype.contentHeight = function () { return this.items.length * this.rowH; };
  ScrollList.prototype.maxScroll = function () {
    return Math.max(0, this.contentHeight() - this.viewHeight());
  };
  ScrollList.prototype.visibleRange = function () {
    var first = Math.max(0, Math.floor(this.scrollTop / this.rowH));
    var count = Math.ceil(this.viewHeight() / this.rowH) + 1;
    return { first: first, last: Math.min(this.items.length - 1, first + count - 1) };
  };
  ScrollList.prototype.ensureVisible = function (index) {
    var y = index * this.rowH, vh = this.viewHeight();
    if (y < this.scrollTop) this.scrollTop = y;
    else if (y + this.rowH > this.scrollTop + vh) this.scrollTop = y + this.rowH - vh;
    this.scrollTop = clamp(this.scrollTop, 0, this.maxScroll());
  };
  ScrollList.prototype.move = function (dir) {
    if (!this.items.length) return -1;
    this.cursor = clamp(this.cursor + dir, 0, this.items.length - 1);
    this.ensureVisible(this.cursor);
    if (this.onSelect) this.onSelect(this.items[this.cursor], this.cursor, this);
    return this.cursor;
  };
  ScrollList.prototype.scrollBy = function (dy) {
    this.scrollTop = clamp(this.scrollTop + dy, 0, this.maxScroll());
    return this.scrollTop;
  };
  ScrollList.prototype.scrollToFraction = function (f) {
    this.scrollTop = clamp01(f) * this.maxScroll();
    return this.scrollTop;
  };
  ScrollList.prototype.indexAtPoint = function (px, py) {
    var b = this.bounds;
    if (!rectContains(b, px, py)) return -1;
    var i = Math.floor((py - b.y - 4 + this.scrollTop) / this.rowH);
    return i >= 0 && i < this.items.length ? i : -1;
  };
  ScrollList.prototype.handleKey = function (ev) {
    var page = Math.max(1, Math.floor(this.viewHeight() / this.rowH));
    switch (ev.key) {
      case 'ArrowDown': this.move(1); return true;
      case 'ArrowUp': this.move(-1); return true;
      case 'PageDown': this.cursor = clamp(this.cursor + page, 0, this.items.length - 1); this.ensureVisible(this.cursor); return true;
      case 'PageUp': this.cursor = clamp(this.cursor - page, 0, this.items.length - 1); this.ensureVisible(this.cursor); return true;
      case 'Home': this.cursor = 0; this.ensureVisible(0); return true;
      case 'End': this.cursor = this.items.length - 1; this.ensureVisible(this.cursor); return true;
      case 'Enter':
        if (this.cursor >= 0 && this.onActivateItem) this.onActivateItem(this.items[this.cursor], this.cursor, this);
        return true;
      default: return false;
    }
  };
  ScrollList.prototype.handlePointer = function (ev) {
    if (!this.visible || !this.enabled) return false;
    var b = this.bounds;
    var track = rect(b.x + b.w - 12, b.y + 4, 7, this.viewHeight());
    if (ev.type === 'wheel' && rectContains(b, ev.x, ev.y)) {
      this.scrollBy(num(ev.deltaY, 0));
      return true;
    }
    if (ev.type === 'down' && rectContains(rectInflate(track, 4, 0), ev.x, ev.y)) {
      var m = scrollbarMath(this.viewHeight(), this.contentHeight(), this.scrollTop);
      if (m.needed) {
        var thumbY = track.y + m.thumbY;
        if (ev.y >= thumbY && ev.y <= thumbY + m.thumbH) {
          this._dragThumb = true;
          this._dragOffset = ev.y - thumbY;
        } else {
          this.scrollTop = scrollFromThumbY(ev.y - track.y - m.thumbH / 2, this.viewHeight(), this.contentHeight());
          this._dragThumb = true;
          this._dragOffset = m.thumbH / 2;
        }
        return true;
      }
    }
    if (ev.type === 'move' && this._dragThumb) {
      this.scrollTop = scrollFromThumbY(ev.y - this._dragOffset - track.y, this.viewHeight(), this.contentHeight());
      return true;
    }
    if (ev.type === 'up' && this._dragThumb) { this._dragThumb = false; return true; }
    if (ev.type === 'down') {
      var idx = this.indexAtPoint(ev.x, ev.y);
      if (idx >= 0) {
        this.cursor = idx;
        if (this.onSelect) this.onSelect(this.items[idx], idx, this);
        if (ev.doubleClick && this.onActivateItem) this.onActivateItem(this.items[idx], idx, this);
        return true;
      }
    }
    return false;
  };
  ScrollList.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var b = this.bounds;
    drawPanelFrame(ctx, b, { radius: 9 });
    var range = this.visibleRange();
    ctx.save();
    ctx.beginPath();
    ctx.rect(b.x + 3, b.y + 4, b.w - 18, this.viewHeight());
    ctx.clip();
    for (var i = range.first; i <= range.last; i++) {
      var row = rect(b.x + 6, b.y + 4 + i * this.rowH - this.scrollTop, b.w - 24, this.rowH);
      if (i === this.cursor) fillRound(ctx, rectInset(row, 0, 1), 6, 'rgba(245,185,66,0.18)');
      else if (i % 2 === 1) fillRound(ctx, rectInset(row, 0, 1), 6, 'rgba(255,255,255,0.03)');
      if (this.drawRow) this.drawRow(ctx, this.items[i], row, i, i === this.cursor);
      else {
        drawText(ctx, this.labelOf(this.items[i]), row.x + 10, row.y + row.h / 2, {
          size: 14, color: i === this.cursor ? THEME.text : THEME.textDim, maxW: row.w - 16
        });
      }
    }
    if (!this.items.length) {
      drawText(ctx, '（沒有項目）', b.x + b.w / 2, b.y + b.h / 2, {
        size: 14, align: 'center', color: THEME.textFaint
      });
    }
    ctx.restore();
    drawScrollbar(ctx, rect(b.x + b.w - 12, b.y + 4, 7, this.viewHeight()),
      this.scrollTop, this.viewHeight(), this.contentHeight());
    if (this.focused) drawFocusRing(ctx, b, 9, this.time);
  };

  /* =============================== Panel =============================== */

  function Panel(opts) {
    opts = opts || {};
    Widget.call(this, opts);
    this.title = opts.title || null;
    this.style = opts.style || 'round'; /* round | nineslice */
    this.slice = num(opts.slice, 16);
    this.closeButton = !!opts.closeButton;
    this.onClose = opts.onClose || null;
    this.padding = num(opts.padding, 14);
    this._closeHovered = false;
  }
  inherit(Panel, Widget);
  Panel.prototype.contentRect = function () {
    var b = this.bounds;
    var top = this.title ? 42 : this.padding;
    return rect(b.x + this.padding, b.y + top,
      Math.max(0, b.w - this.padding * 2), Math.max(0, b.h - top - this.padding));
  };
  Panel.prototype.closeRect = function () {
    var b = this.bounds;
    return rect(b.x + b.w - 36, b.y + 7, 28, 28);
  };
  Panel.prototype.handlePointer = function (ev) {
    if (this.closeButton && this.visible) {
      var inside = rectContains(this.closeRect(), ev.x, ev.y);
      if (ev.type === 'move') this._closeHovered = inside;
      if (ev.type === 'down' && inside) {
        if (this.onClose) this.onClose(this);
        return true;
      }
      if (inside) return true;
    }
    return Widget.prototype.handlePointer.call(this, ev);
  };
  Panel.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    if (this.style === 'nineslice') drawNineSlice(ctx, this.bounds, this.slice, {});
    else drawPanelFrame(ctx, this.bounds, { title: this.title, radius: 12 });
    if (this.style === 'nineslice' && this.title) {
      drawText(ctx, this.title, this.bounds.x + 16, this.bounds.y + 20, {
        size: 15, bold: true, color: THEME.accent
      });
    }
    if (this.closeButton) {
      var cr = this.closeRect();
      fillRound(ctx, cr, 7, this._closeHovered ? 'rgba(239,71,111,0.85)' : 'rgba(255,255,255,0.08)');
      drawText(ctx, '✕', cr.x + cr.w / 2, cr.y + cr.h / 2, { size: 14, align: 'center' });
    }
    Widget.prototype.draw.call(this, ctx);
  };

  /* Separator line with optional centred label. */
  function Separator(opts) {
    opts = opts || {};
    Widget.call(this, opts);
    this.label = opts.label || null;
  }
  inherit(Separator, Widget);
  Separator.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var b = this.bounds, cy = b.y + b.h / 2;
    ctx.save();
    ctx.strokeStyle = THEME.panelBorderDim;
    ctx.beginPath();
    if (this.label) {
      var tw = measureText(ctx, this.label, 12) + 16;
      ctx.moveTo(b.x, cy); ctx.lineTo(b.x + (b.w - tw) / 2, cy);
      ctx.moveTo(b.x + (b.w + tw) / 2, cy); ctx.lineTo(b.x + b.w, cy);
    } else {
      ctx.moveTo(b.x, cy); ctx.lineTo(b.x + b.w, cy);
    }
    ctx.stroke();
    ctx.restore();
    if (this.label) {
      drawText(ctx, this.label, b.x + b.w / 2, cy, { size: 12, align: 'center', color: THEME.textFaint });
    }
  };

  /* ================================ HUD ================================ */

  /* Resource bar with animated "ghost" (recent damage) segment.
     - value drops instantly; ghostValue chases it after a delay.
     - healing: ghost snaps up immediately (no trailing heal ghost).
     Pure logic: setValue/update are headless-testable. */
  function Bar(opts) {
    opts = opts || {};
    Widget.call(this, opts);
    this.label = opts.label || '';
    this.max = Math.max(1, num(opts.max, 100));
    this.value = clamp(num(opts.value, this.max), 0, this.max);
    this.ghostValue = this.value;
    this.color = opts.color || THEME.hp;
    this.ghostColor = opts.ghostColor || THEME.hpGhost;
    this.showNumbers = opts.showNumbers !== false;
    this.ghostDelay = num(opts.ghostDelay, 0.45);
    this.ghostSpeed = num(opts.ghostSpeed, 0.55); /* fraction of max per second */
    this._ghostTimer = 0;
    this._flash = 0;
    this.segments = Math.floor(num(opts.segments, 0));
    this.lowThreshold = num(opts.lowThreshold, 0.25);
    this.icon = opts.icon || null;
  }
  inherit(Bar, Widget);
  Bar.prototype.fraction = function () { return clamp01(this.value / this.max); };
  Bar.prototype.ghostFraction = function () { return clamp01(this.ghostValue / this.max); };
  Bar.prototype.setMax = function (max, keepFraction) {
    var f = this.fraction();
    this.max = Math.max(1, num(max, this.max));
    if (keepFraction) {
      this.value = f * this.max;
      this.ghostValue = Math.max(this.ghostValue * (this.max / Math.max(1, this.max)), this.value);
      this.ghostValue = clamp(this.ghostValue, this.value, this.max);
    } else {
      this.value = clamp(this.value, 0, this.max);
      this.ghostValue = clamp(this.ghostValue, this.value, this.max);
    }
    return this.max;
  };
  Bar.prototype.setValue = function (v) {
    var nv = clamp(num(v, this.value), 0, this.max);
    if (nv < this.value) {
      /* damage: ghost stays behind, timer restarts */
      this._ghostTimer = this.ghostDelay;
      this._flash = 1;
    } else if (nv > this.value) {
      /* heal: ghost catches up instantly */
      this.ghostValue = Math.max(this.ghostValue, nv);
      if (this.ghostValue < nv) this.ghostValue = nv;
      this.ghostValue = nv;
      this._ghostTimer = 0;
    }
    this.value = nv;
    if (this.ghostValue < this.value) this.ghostValue = this.value;
    return this.value;
  };
  Bar.prototype.damage = function (amount) { return this.setValue(this.value - Math.abs(num(amount, 0))); };
  Bar.prototype.heal = function (amount) { return this.setValue(this.value + Math.abs(num(amount, 0))); };
  Bar.prototype.isLow = function () { return this.fraction() <= this.lowThreshold && this.value > 0; };
  Bar.prototype.isEmpty = function () { return this.value <= 0; };
  Bar.prototype.update = function (dt) {
    Widget.prototype.update.call(this, dt);
    dt = Math.max(0, num(dt, 0));
    if (this._flash > 0) this._flash = Math.max(0, this._flash - dt * 4);
    if (this.ghostValue > this.value) {
      if (this._ghostTimer > 0) {
        this._ghostTimer -= dt;
      } else {
        var drain = this.max * this.ghostSpeed * dt;
        /* ease: faster when the gap is large */
        drain += (this.ghostValue - this.value) * dt * 2.2;
        this.ghostValue = Math.max(this.value, this.ghostValue - drain);
      }
    }
  };
  Bar.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var b = this.bounds;
    var labelW = this.label || this.icon ? 26 : 0;
    if (this.icon) drawText(ctx, this.icon, b.x + 10, b.y + b.h / 2, { size: 15, align: 'center' });
    else if (this.label) drawText(ctx, this.label, b.x + 12, b.y + b.h / 2, { size: 12, bold: true, align: 'center', color: THEME.textDim });
    var track = rect(b.x + labelW, b.y, b.w - labelW, b.h);
    fillRound(ctx, track, Math.min(7, b.h / 2), 'rgba(8,10,18,0.78)');
    var inner = rectInset(track, 2);
    var ghostW = inner.w * this.ghostFraction();
    var valW = inner.w * this.fraction();
    if (ghostW > valW) {
      fillRound(ctx, rect(inner.x, inner.y, ghostW, inner.h), Math.min(5, inner.h / 2), this.ghostColor);
    }
    if (valW > 0) {
      var col = this.color;
      if (this.isLow() && Math.sin(this.time * 8) > 0) col = THEME.danger;
      fillRound(ctx, rect(inner.x, inner.y, valW, inner.h), Math.min(5, inner.h / 2), col);
      /* glossy highlight */
      fillRound(ctx, rect(inner.x, inner.y, valW, inner.h * 0.42), Math.min(5, inner.h / 2), 'rgba(255,255,255,0.22)');
    }
    if (this._flash > 0) {
      ctx.save();
      ctx.globalAlpha = this._flash * 0.5;
      fillRound(ctx, track, Math.min(7, b.h / 2), '#ffffff');
      ctx.restore();
    }
    if (this.segments > 1) {
      ctx.save();
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      for (var i = 1; i < this.segments; i++) {
        ctx.fillRect(inner.x + inner.w * i / this.segments - 1, inner.y, 2, inner.h);
      }
      ctx.restore();
    }
    strokeRound(ctx, track, Math.min(7, b.h / 2), 'rgba(255,255,255,0.25)', 1);
    if (this.showNumbers) {
      drawText(ctx, formatNumber(Math.ceil(this.value)) + ' / ' + formatNumber(this.max),
        track.x + track.w / 2, track.y + track.h / 2, {
          size: Math.min(13, b.h - 4), bold: true, align: 'center', shadow: true, mono: true
        });
    }
  };

  /* Convenience factories for the classic trio. */
  function healthBar(opts) {
    opts = opts || {};
    opts.color = opts.color || THEME.hp;
    opts.ghostColor = opts.ghostColor || THEME.hpGhost;
    opts.label = opts.label != null ? opts.label : 'HP';
    return new Bar(opts);
  }
  function manaBar(opts) {
    opts = opts || {};
    opts.color = opts.color || THEME.mp;
    opts.ghostColor = opts.ghostColor || '#a8c8ff';
    opts.label = opts.label != null ? opts.label : 'MP';
    return new Bar(opts);
  }
  function staminaBar(opts) {
    opts = opts || {};
    opts.color = opts.color || THEME.stamina;
    opts.ghostColor = opts.ghostColor || '#d3f9d8';
    opts.label = opts.label != null ? opts.label : 'SP';
    opts.showNumbers = opts.showNumbers === true;
    return new Bar(opts);
  }
  function xpBar(opts) {
    opts = opts || {};
    opts.color = opts.color || THEME.xp;
    opts.ghostColor = opts.ghostColor || '#e0ccff';
    opts.label = opts.label != null ? opts.label : 'XP';
    opts.ghostDelay = 0;
    return new Bar(opts);
  }

  /* Boss bar: wide bar, name, phase pips, enrage tint. */
  function BossBar(opts) {
    opts = opts || {};
    Widget.call(this, opts);
    this.name = opts.name || '未知頭目';
    this.title = opts.title || '';
    this.phases = Math.max(1, Math.floor(num(opts.phases, 1)));
    this.bar = new Bar({
      max: opts.max, value: opts.value, color: THEME.boss,
      ghostColor: '#ff8fab', showNumbers: false, segments: this.phases
    });
    this.enrageAt = num(opts.enrageAt, 0.2);
    this.visible = opts.visible !== false;
  }
  inherit(BossBar, Widget);
  BossBar.prototype.setValue = function (v) { return this.bar.setValue(v); };
  BossBar.prototype.damage = function (a) { return this.bar.damage(a); };
  BossBar.prototype.fraction = function () { return this.bar.fraction(); };
  BossBar.prototype.currentPhase = function () {
    var f = this.bar.fraction();
    if (f <= 0) return this.phases;
    return clamp(Math.ceil((1 - f) * this.phases) || 1, 1, this.phases);
  };
  BossBar.prototype.isEnraged = function () {
    return this.bar.fraction() <= this.enrageAt && this.bar.value > 0;
  };
  BossBar.prototype.update = function (dt) {
    Widget.prototype.update.call(this, dt);
    this.bar.update(dt);
  };
  BossBar.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var b = this.bounds;
    var name = this.title ? this.name + ' · ' + this.title : this.name;
    drawText(ctx, '☠ ' + name, b.x + b.w / 2, b.y + 11, {
      size: 16, bold: true, align: 'center', shadow: true,
      color: this.isEnraged() && Math.sin(this.time * 10) > 0 ? THEME.danger : THEME.text
    });
    if (this.isEnraged()) {
      drawText(ctx, '狂怒！', b.x + b.w - 4, b.y + 11, {
        size: 13, bold: true, align: 'right', color: THEME.danger, shadow: true
      });
    }
    this.bar.setBounds(rect(b.x, b.y + 24, b.w, Math.max(14, b.h - 24)));
    this.bar.draw(ctx);
    if (this.phases > 1) {
      for (var i = 0; i < this.phases; i++) {
        var px = b.x + b.w / 2 + (i - (this.phases - 1) / 2) * 18;
        ctx.save();
        ctx.fillStyle = i < this.currentPhase() ? THEME.accent : 'rgba(255,255,255,0.25)';
        ctx.beginPath();
        ctx.moveTo(px, b.y + b.h + 2);
        ctx.lineTo(px + 5, b.y + b.h + 8);
        ctx.lineTo(px, b.y + b.h + 14);
        ctx.lineTo(px - 5, b.y + b.h + 8);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }
  };

  /* Minimap frame: world->map projection, blips, player arrow, zoom. */
  function Minimap(opts) {
    opts = opts || {};
    Widget.call(this, opts);
    this.worldBounds = opts.worldBounds || rect(0, 0, 1000, 1000);
    this.player = opts.player || { x: 0, y: 0, angle: 0 };
    this.blips = []; /* {x,y,color,kind,label} world coords */
    this.zoom = clamp(num(opts.zoom, 1), 0.25, 8);
    this.follow = opts.follow !== false;
    this.round = !!opts.round;
    this.range = num(opts.range, 0); /* world units shown when following; 0 = whole world */
    this.northUp = opts.northUp !== false;
  }
  inherit(Minimap, Widget);
  Minimap.prototype.setPlayer = function (x, y, angle) {
    this.player.x = num(x, this.player.x);
    this.player.y = num(y, this.player.y);
    if (isNum(angle)) this.player.angle = angle;
  };
  Minimap.prototype.addBlip = function (blip) { this.blips.push(blip); return blip; };
  Minimap.prototype.clearBlips = function (kind) {
    this.blips = kind ? this.blips.filter(function (b) { return b.kind !== kind; }) : [];
  };
  Minimap.prototype.setZoom = function (z) { this.zoom = clamp(num(z, 1), 0.25, 8); return this.zoom; };
  /* Visible world rect centred on player (follow) or whole world. */
  Minimap.prototype.viewRect = function () {
    var b = this.bounds;
    var aspect = b.h > 0 ? b.w / b.h : 1;
    var viewW, viewH;
    if (this.follow && this.range > 0) {
      viewW = this.range / this.zoom;
      viewH = viewW / aspect;
    } else {
      viewW = this.worldBounds.w / this.zoom;
      viewH = viewW / aspect;
      if (viewH > this.worldBounds.h / this.zoom) {
        viewH = this.worldBounds.h / this.zoom;
        viewW = viewH * aspect;
      }
    }
    var cx = this.follow ? this.player.x : this.worldBounds.x + this.worldBounds.w / 2;
    var cy = this.follow ? this.player.y : this.worldBounds.y + this.worldBounds.h / 2;
    return rect(cx - viewW / 2, cy - viewH / 2, viewW, viewH);
  };
  Minimap.prototype.worldToMap = function (wx, wy) {
    var b = this.bounds, v = this.viewRect();
    var fx = v.w > 0 ? (wx - v.x) / v.w : 0.5;
    var fy = v.h > 0 ? (wy - v.y) / v.h : 0.5;
    return { x: b.x + fx * b.w, y: b.y + fy * b.h, inside: fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1, fx: fx, fy: fy };
  };
  Minimap.prototype.mapToWorld = function (mx, my) {
    var b = this.bounds, v = this.viewRect();
    return {
      x: v.x + (b.w > 0 ? (mx - b.x) / b.w : 0) * v.w,
      y: v.y + (b.h > 0 ? (my - b.y) / b.h : 0) * v.h
    };
  };
  /* Clamp an off-map blip to the edge (quest marker style). */
  Minimap.prototype.clampToEdge = function (p, margin) {
    var b = this.bounds, m = num(margin, 10);
    return {
      x: clamp(p.x, b.x + m, b.x + b.w - m),
      y: clamp(p.y, b.y + m, b.y + b.h - m),
      clamped: !p.inside
    };
  };
  Minimap.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var b = this.bounds;
    ctx.save();
    if (this.round) {
      ctx.beginPath();
      ctx.arc(b.x + b.w / 2, b.y + b.h / 2, Math.min(b.w, b.h) / 2, 0, Math.PI * 2);
      ctx.clip();
    } else {
      roundRectPath(ctx, b.x, b.y, b.w, b.h, 10);
      ctx.clip();
    }
    ctx.fillStyle = 'rgba(16,26,24,0.92)';
    ctx.fillRect(b.x, b.y, b.w, b.h);
    /* grid lines every 1/4 of view */
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1;
    for (var i = 1; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(b.x + b.w * i / 4, b.y); ctx.lineTo(b.x + b.w * i / 4, b.y + b.h);
      ctx.moveTo(b.x, b.y + b.h * i / 4); ctx.lineTo(b.x + b.w, b.y + b.h * i / 4);
      ctx.stroke();
    }
    if (this.drawTerrain) this.drawTerrain(ctx, this);
    for (var j = 0; j < this.blips.length; j++) {
      var blip = this.blips[j];
      var p = this.worldToMap(blip.x, blip.y);
      var edge = blip.clampEdge ? this.clampToEdge(p) : p;
      if (!p.inside && !blip.clampEdge) continue;
      var r = num(blip.radius, blip.kind === 'quest' ? 5 : 3.5);
      ctx.save();
      ctx.globalAlpha = edge.clamped ? 0.65 : 1;
      ctx.fillStyle = blip.color || THEME.accent;
      if (blip.kind === 'quest') {
        ctx.translate(edge.x, edge.y);
        ctx.rotate(Math.PI / 4);
        ctx.fillRect(-r * 0.8, -r * 0.8, r * 1.6, r * 1.6);
      } else {
        ctx.beginPath();
        ctx.arc(edge.x, edge.y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      if (blip.label && p.inside) {
        drawText(ctx, blip.label, edge.x, edge.y - r - 7, { size: 10, align: 'center', shadow: true });
      }
    }
    /* player arrow */
    var pp = this.worldToMap(this.player.x, this.player.y);
    ctx.save();
    ctx.translate(pp.x, pp.y);
    ctx.rotate(num(this.player.angle, 0));
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.beginPath();
    ctx.moveTo(9, 0); ctx.lineTo(-6, 5.5); ctx.lineTo(-3, 0); ctx.lineTo(-6, -5.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    ctx.restore();
    if (this.round) {
      ctx.save();
      ctx.strokeStyle = THEME.panelBorder;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(b.x + b.w / 2, b.y + b.h / 2, Math.min(b.w, b.h) / 2 - 1, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    } else {
      strokeRound(ctx, b, 10, THEME.panelBorder, 1.6);
    }
    drawText(ctx, 'N', b.x + b.w / 2, b.y + 11, { size: 11, bold: true, align: 'center', color: THEME.accent, shadow: true });
  };

  /* Compass strip: heading degrees, cardinal labels, markers. */
  var CARDINALS = [
    { deg: 0, label: '北' }, { deg: 45, label: '東北' }, { deg: 90, label: '東' },
    { deg: 135, label: '東南' }, { deg: 180, label: '南' }, { deg: 225, label: '西南' },
    { deg: 270, label: '西' }, { deg: 315, label: '西北' }
  ];
  function normalizeDegrees(d) { return ((num(d, 0) % 360) + 360) % 360; }
  function angleDeltaDeg(from, to) {
    var d = normalizeDegrees(to) - normalizeDegrees(from);
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    return d;
  }
  function cardinalLabel(deg) {
    var d = normalizeDegrees(deg);
    var best = CARDINALS[0], bestDiff = 999;
    for (var i = 0; i < CARDINALS.length; i++) {
      var diff = Math.abs(angleDeltaDeg(d, CARDINALS[i].deg));
      if (diff < bestDiff) { bestDiff = diff; best = CARDINALS[i]; }
    }
    return best.label;
  }
  function Compass(opts) {
    opts = opts || {};
    Widget.call(this, opts);
    this.heading = normalizeDegrees(opts.heading || 0);
    this.fov = clamp(num(opts.fov, 120), 30, 360);
    this.markers = opts.markers || []; /* {deg,label,color,icon} */
  }
  inherit(Compass, Widget);
  Compass.prototype.setHeading = function (deg) { this.heading = normalizeDegrees(deg); return this.heading; };
  Compass.prototype.addMarker = function (m) { this.markers.push(m); return m; };
  /* x position for a bearing, or null when outside the visible fov. */
  Compass.prototype.xForBearing = function (deg) {
    var delta = angleDeltaDeg(this.heading, deg);
    if (Math.abs(delta) > this.fov / 2) return null;
    var b = this.bounds;
    return b.x + b.w / 2 + (delta / this.fov) * b.w;
  };
  Compass.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var b = this.bounds;
    fillRound(ctx, b, 8, 'rgba(10,14,24,0.72)');
    strokeRound(ctx, b, 8, 'rgba(255,255,255,0.18)', 1);
    ctx.save();
    roundRectPath(ctx, b.x, b.y, b.w, b.h, 8);
    ctx.clip();
    for (var d = 0; d < 360; d += 15) {
      var x = this.xForBearing(d);
      if (x === null) continue;
      var major = d % 45 === 0;
      ctx.strokeStyle = major ? 'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.35)';
      ctx.beginPath();
      ctx.moveTo(x, b.y + b.h - (major ? 12 : 7));
      ctx.lineTo(x, b.y + b.h - 3);
      ctx.stroke();
    }
    for (var i = 0; i < CARDINALS.length; i++) {
      var cx = this.xForBearing(CARDINALS[i].deg);
      if (cx === null) continue;
      drawText(ctx, CARDINALS[i].label, cx, b.y + 13, {
        size: CARDINALS[i].deg % 90 === 0 ? 14 : 11,
        bold: CARDINALS[i].deg % 90 === 0, align: 'center',
        color: CARDINALS[i].deg === 0 ? THEME.danger : THEME.text, shadow: true
      });
    }
    for (var j = 0; j < this.markers.length; j++) {
      var m = this.markers[j];
      var mx = this.xForBearing(m.deg);
      if (mx === null) continue;
      drawText(ctx, m.icon || '◆', mx, b.y + b.h - 16, {
        size: 12, align: 'center', color: m.color || THEME.accent, shadow: true
      });
      if (m.label) drawText(ctx, m.label, mx, b.y + 13, { size: 10, align: 'center', color: m.color || THEME.accent });
    }
    ctx.restore();
    /* centre needle */
    ctx.save();
    ctx.fillStyle = THEME.accent;
    ctx.beginPath();
    ctx.moveTo(b.x + b.w / 2 - 6, b.y);
    ctx.lineTo(b.x + b.w / 2 + 6, b.y);
    ctx.lineTo(b.x + b.w / 2, b.y + 9);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  /* Objective tracker: quest list with progress + completion state. */
  function ObjectiveTracker(opts) {
    opts = opts || {};
    Widget.call(this, opts);
    this.title = opts.title || '任務目標';
    this.objectives = (opts.objectives || []).map(normalizeObjective);
    this.rowH = num(opts.rowH, 26);
  }
  function normalizeObjective(o) {
    o = o || {};
    return {
      id: o.id || o.label,
      label: o.label || '',
      current: num(o.current, 0),
      target: Math.max(0, num(o.target, 0)),
      done: !!o.done,
      optional: !!o.optional,
      hidden: !!o.hidden
    };
  }
  inherit(ObjectiveTracker, Widget);
  ObjectiveTracker.prototype.setObjectives = function (list) {
    this.objectives = (list || []).map(normalizeObjective);
    return this;
  };
  ObjectiveTracker.prototype.updateObjective = function (id, current, done) {
    for (var i = 0; i < this.objectives.length; i++) {
      if (this.objectives[i].id === id) {
        if (isNum(current)) this.objectives[i].current = current;
        if (done !== undefined) this.objectives[i].done = !!done;
        else if (this.objectives[i].target > 0 && this.objectives[i].current >= this.objectives[i].target) {
          this.objectives[i].done = true;
        }
        return this.objectives[i];
      }
    }
    return null;
  };
  ObjectiveTracker.prototype.allDone = function () {
    return this.objectives.filter(function (o) { return !o.optional && !o.hidden; })
      .every(function (o) { return o.done; });
  };
  ObjectiveTracker.prototype.progressFraction = function () {
    var main = this.objectives.filter(function (o) { return !o.optional && !o.hidden; });
    if (!main.length) return 1;
    return main.filter(function (o) { return o.done; }).length / main.length;
  };
  ObjectiveTracker.prototype.requiredHeight = function () {
    var visible = this.objectives.filter(function (o) { return !o.hidden; }).length;
    return 34 + visible * this.rowH + 8;
  };
  ObjectiveTracker.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var b = this.bounds;
    drawPanelFrame(ctx, rect(b.x, b.y, b.w, Math.min(b.h, this.requiredHeight())), { radius: 10 });
    drawText(ctx, '🎯 ' + this.title, b.x + 14, b.y + 18, { size: 14, bold: true, color: THEME.accent });
    var y = b.y + 40;
    for (var i = 0; i < this.objectives.length; i++) {
      var o = this.objectives[i];
      if (o.hidden) continue;
      var cy = y + this.rowH / 2;
      drawText(ctx, o.done ? '☑' : '☐', b.x + 16, cy, {
        size: 14, color: o.done ? THEME.success : THEME.textDim
      });
      var label = o.label + (o.optional ? '（可選）' : '');
      drawText(ctx, label, b.x + 38, cy, {
        size: 13.5, color: o.done ? THEME.textFaint : THEME.text, maxW: b.w - 110
      });
      if (o.done) {
        ctx.save();
        ctx.strokeStyle = THEME.textFaint;
        var tw = Math.min(measureText(ctx, label, 13.5), b.w - 110);
        ctx.beginPath();
        ctx.moveTo(b.x + 38, cy);
        ctx.lineTo(b.x + 38 + tw, cy);
        ctx.stroke();
        ctx.restore();
      }
      if (o.target > 0) {
        drawText(ctx, Math.min(o.current, o.target) + ' / ' + o.target, b.x + b.w - 14, cy, {
          size: 12.5, mono: true, align: 'right',
          color: o.done ? THEME.success : THEME.accent
        });
      }
      y += this.rowH;
    }
  };

  /* Hotbar: numbered slots, selection, cooldown sweep, counts. */
  function Hotbar(opts) {
    opts = opts || {};
    Widget.call(this, opts);
    this.slots = opts.slots || [];
    this.count = Math.max(1, Math.floor(num(opts.count, this.slots.length || 9)));
    while (this.slots.length < this.count) this.slots.push(null);
    this.selected = clamp(Math.floor(num(opts.selected, 0)), 0, this.count - 1);
    this.slotSize = num(opts.slotSize, 54);
    this.gap = num(opts.gap, 6);
    this.onSelect = opts.onSelect || null;
    this.onUse = opts.onUse || null;
  }
  inherit(Hotbar, Widget);
  Hotbar.prototype.totalWidth = function () {
    return this.count * this.slotSize + (this.count - 1) * this.gap;
  };
  Hotbar.prototype.slotRect = function (i) {
    var b = this.bounds;
    var startX = b.x + (b.w - this.totalWidth()) / 2;
    return rect(startX + i * (this.slotSize + this.gap), b.y + (b.h - this.slotSize) / 2,
      this.slotSize, this.slotSize);
  };
  Hotbar.prototype.select = function (i, silent) {
    i = wrapIndex(Math.floor(i), this.count);
    if (i !== this.selected) {
      this.selected = i;
      if (!silent && this.onSelect) this.onSelect(i, this.slots[i], this);
    }
    return this.selected;
  };
  Hotbar.prototype.cycle = function (dir) { return this.select(this.selected + sign(dir || 1)); };
  Hotbar.prototype.setSlot = function (i, item) {
    if (i >= 0 && i < this.count) this.slots[i] = item;
    return item;
  };
  Hotbar.prototype.useSelected = function () {
    var item = this.slots[this.selected];
    if (item && this.onUse) this.onUse(item, this.selected, this);
    return item;
  };
  Hotbar.prototype.handleKey = function (ev) {
    if (/^[1-9]$/.test(ev.key || '')) {
      var i = parseInt(ev.key, 10) - 1;
      if (i < this.count) { this.select(i); return true; }
    }
    if (ev.key === 'q' || ev.key === 'Q') { this.cycle(-1); return true; }
    if (ev.key === 'e' || ev.key === 'E') { this.cycle(1); return true; }
    return false;
  };
  Hotbar.prototype.handlePointer = function (ev) {
    if (!this.visible) return false;
    if (ev.type === 'wheel' && rectContains(this.bounds, ev.x, ev.y)) {
      this.cycle(num(ev.deltaY, 0) > 0 ? 1 : -1);
      return true;
    }
    if (ev.type === 'down') {
      for (var i = 0; i < this.count; i++) {
        if (rectContains(this.slotRect(i), ev.x, ev.y)) {
          if (this.selected === i) this.useSelected();
          else this.select(i);
          return true;
        }
      }
    }
    return false;
  };
  Hotbar.prototype.update = function (dt) {
    Widget.prototype.update.call(this, dt);
    for (var i = 0; i < this.slots.length; i++) {
      var s = this.slots[i];
      if (s && isNum(s.cooldown) && s.cooldown > 0) s.cooldown = Math.max(0, s.cooldown - num(dt, 0));
    }
  };
  Hotbar.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    for (var i = 0; i < this.count; i++) {
      var r = this.slotRect(i);
      var item = this.slots[i];
      var sel = i === this.selected;
      fillRound(ctx, r, 9, sel ? 'rgba(245,185,66,0.22)' : 'rgba(12,16,28,0.82)');
      strokeRound(ctx, r, 9, sel ? THEME.accent : THEME.slotBorder, sel ? 2.2 : 1.2);
      if (item) {
        if (item.rarity) strokeRound(ctx, rectInset(r, 2), 7, rarityColor(item.rarity), 1);
        drawText(ctx, item.icon || '◆', r.x + r.w / 2, r.y + r.h / 2 - 2, {
          size: 24, align: 'center', shadow: true
        });
        if (item.count != null && item.count > 1) {
          drawText(ctx, formatCompact(item.count), r.x + r.w - 5, r.y + r.h - 9, {
            size: 11.5, bold: true, align: 'right', shadow: true, mono: true
          });
        }
        if (isNum(item.cooldown) && item.cooldown > 0 && isNum(item.cooldownMax) && item.cooldownMax > 0) {
          var frac = clamp01(item.cooldown / item.cooldownMax);
          ctx.save();
          roundRectPath(ctx, r.x, r.y, r.w, r.h, 9);
          ctx.clip();
          ctx.fillStyle = 'rgba(0,0,0,0.62)';
          ctx.fillRect(r.x, r.y, r.w, r.h * frac);
          ctx.restore();
          drawText(ctx, item.cooldown >= 10 ? String(Math.ceil(item.cooldown)) : item.cooldown.toFixed(1),
            r.x + r.w / 2, r.y + r.h / 2, { size: 15, bold: true, align: 'center', shadow: true });
        }
        if (isNum(item.charges) && isNum(item.maxCharges) && item.maxCharges > 0) {
          for (var c = 0; c < item.maxCharges; c++) {
            ctx.save();
            ctx.fillStyle = c < item.charges ? THEME.accent2 : 'rgba(255,255,255,0.25)';
            ctx.beginPath();
            ctx.arc(r.x + 8 + c * 9, r.y + 8, 3, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
        }
      }
      drawText(ctx, String(i + 1), r.x + 8, r.y + 10, {
        size: 10.5, mono: true, color: sel ? THEME.accent : THEME.textFaint, shadow: true
      });
    }
  };

  /* Buff / debuff icon row with countdown timers and stacks. */
  function BuffRow(opts) {
    opts = opts || {};
    Widget.call(this, opts);
    this.buffs = []; /* {id,name,icon,duration,remaining,stacks,kind} */
    this.iconSize = num(opts.iconSize, 38);
    this.gap = num(opts.gap, 6);
    this.onExpire = opts.onExpire || null;
  }
  inherit(BuffRow, Widget);
  BuffRow.prototype.add = function (buff) {
    buff = buff || {};
    for (var i = 0; i < this.buffs.length; i++) {
      if (this.buffs[i].id === buff.id) {
        var b = this.buffs[i];
        b.remaining = num(buff.duration, b.duration);
        b.duration = num(buff.duration, b.duration);
        b.stacks = Math.min(num(buff.maxStacks, 99), (b.stacks || 1) + num(buff.stacks, 1) - (buff.refreshOnly ? 1 : 0));
        if (buff.refreshOnly) b.stacks = buff.stacks || b.stacks;
        return b;
      }
    }
    var entry = {
      id: buff.id || buff.name,
      name: buff.name || '',
      icon: buff.icon || '✦',
      duration: num(buff.duration, 10),
      remaining: num(buff.remaining, num(buff.duration, 10)),
      stacks: num(buff.stacks, 1),
      kind: buff.kind || 'buff'
    };
    this.buffs.push(entry);
    return entry;
  };
  BuffRow.prototype.remove = function (id) {
    var before = this.buffs.length;
    this.buffs = this.buffs.filter(function (b) { return b.id !== id; });
    return this.buffs.length !== before;
  };
  BuffRow.prototype.has = function (id) {
    return this.buffs.some(function (b) { return b.id === id; });
  };
  BuffRow.prototype.get = function (id) {
    for (var i = 0; i < this.buffs.length; i++) if (this.buffs[i].id === id) return this.buffs[i];
    return null;
  };
  BuffRow.prototype.update = function (dt) {
    Widget.prototype.update.call(this, dt);
    dt = Math.max(0, num(dt, 0));
    var expired = [];
    for (var i = 0; i < this.buffs.length; i++) {
      var b = this.buffs[i];
      if (b.duration > 0) {
        b.remaining -= dt;
        if (b.remaining <= 0) expired.push(b);
      }
    }
    if (expired.length) {
      var self = this;
      this.buffs = this.buffs.filter(function (b) { return expired.indexOf(b) < 0; });
      expired.forEach(function (b) { if (self.onExpire) self.onExpire(b, self); });
    }
  };
  BuffRow.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var b = this.bounds;
    var sorted = this.buffs.slice().sort(function (a, c) {
      if (a.kind !== c.kind) return a.kind === 'debuff' ? 1 : -1;
      return a.remaining - c.remaining;
    });
    for (var i = 0; i < sorted.length; i++) {
      var buff = sorted[i];
      var r = rect(b.x + i * (this.iconSize + this.gap), b.y, this.iconSize, this.iconSize);
      if (r.x + r.w > b.x + b.w + this.iconSize) break;
      var expiring = buff.duration > 0 && buff.remaining < 3;
      ctx.save();
      if (expiring && Math.sin(this.time * 10) > 0.3) ctx.globalAlpha = 0.45;
      fillRound(ctx, r, 8, 'rgba(12,16,28,0.85)');
      strokeRound(ctx, r, 8, buff.kind === 'debuff' ? THEME.danger : THEME.success, 1.6);
      drawText(ctx, buff.icon, r.x + r.w / 2, r.y + r.h / 2 - 4, { size: 19, align: 'center' });
      if (buff.duration > 0) {
        var frac = clamp01(buff.remaining / buff.duration);
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        ctx.fillRect(r.x + 3, r.y + r.h - 6, (r.w - 6) * frac, 3);
        drawText(ctx, buff.remaining >= 60 ? formatTime(buff.remaining) : String(Math.ceil(buff.remaining)),
          r.x + r.w / 2, r.y + r.h - 13, { size: 10, mono: true, align: 'center', shadow: true });
      }
      if (buff.stacks > 1) {
        drawText(ctx, '×' + buff.stacks, r.x + r.w - 3, r.y + 9, {
          size: 11, bold: true, align: 'right', color: THEME.accent, shadow: true
        });
      }
      ctx.restore();
    }
  };

/* ============================ DialogueBox ============================ */
/* Typewriter reveal: base chars/sec plus extra pauses after punctuation.
Reveal timing is precomputed per character, so progress at any t is a
pure function — fully headless-testable. */

var PUNCT_PAUSE = {
'。': 0.42, '！': 0.42, '？': 0.42, '…': 0.5, '、': 0.16, '，': 0.2,
'.': 0.35, '!': 0.35, '?': 0.35, ',': 0.16, ';': 0.2, ':': 0.2,
'；': 0.2, '：': 0.2, '」': 0.12, '）': 0.08, '\n': 0.25
};

function typewriterSchedule(text, charsPerSec) {
text = String(text == null? '': text);
var cps = Math.max(1, num(charsPerSec, 32));
var times = []; /* reveal time of each character */
var t = 0;
for (var i = 0; i < text.length; i++) {
times.push(t);
t += 1 / cps;
var pause = PUNCT_PAUSE[text.charAt(i)];
if (pause) t += pause;
}
return { text: text, times: times, total: text.length? t: 0, charsPerSec: cps};
}
function typewriterVisibleCount(schedule, elapsed) {
if (!schedule ||!schedule.times.length) return 0;
var lo = 0, hi = schedule.times.length;
while (lo < hi) {
var mid = Math.floor((lo + hi) / 2);
if (schedule.times[mid] <= elapsed) lo = mid + 1;
else hi = mid;
}
return lo;
}

function DialogueBox(opts) {
opts = opts || {};
opts.focusable = opts.focusable!== false;
Widget.call(this, opts);
this.charsPerSec = num(opts.charsPerSec, 32);
this.speaker = '';
this.speakerColor = THEME.accent;
this.portrait = null; /* emoji or {icon} */
this.fullText = '';
this.schedule = typewriterSchedule('', this.charsPerSec);
this.elapsed = 0;
this.revealing = false;
this.choices = [];
this.choiceCursor = 0;
this.showChoices = false;
this.backlog = []; /* {speaker,text} */
this.maxBacklog = Math.max(1, Math.floor(num(opts.maxBacklog, 100)));
this.queue = [];
this.onAdvance = opts.onAdvance || null;
this.onChoice = opts.onChoice || null;
this.onFinish = opts.onFinish || null;
this.blipEvery = Math.max(1, Math.floor(num(opts.blipEvery, 3)));
this.onBlip = opts.onBlip || null;
this._lastBlipChar = 0;
this.fontSize = num(opts.fontSize, 17);
this.lineHeight = num(opts.lineHeight, 26);
}
inherit(DialogueBox, Widget);
/* line: {speaker, text, color, portrait, choices:[{id,label}]} */
DialogueBox.prototype.say = function (line) {
line = line || {};
if (this.fullText) this._pushBacklog();
this.speaker = line.speaker || '';
this.speakerColor = line.color || THEME.accent;
this.portrait = line.portrait || null;
this.fullText = String(line.text == null? '': line.text);
this.schedule = typewriterSchedule(this.fullText, line.charsPerSec || this.charsPerSec);
this.elapsed = 0;
this.revealing = this.fullText.length > 0;
this.choices = (line.choices || []).map(function (c) {
return typeof c === 'string'? { id: c, label: c}: c;
});
this.choiceCursor = 0;
this.showChoices = false;
this._lastBlipChar = 0;
this.visible = true;
return this;
};
DialogueBox.prototype.enqueue = function (lines) {
var arr = Array.isArray(lines)? lines: [lines];
for (var i = 0; i < arr.length; i++) this.queue.push(arr[i]);
if (!this.fullText && this.queue.length) this.say(this.queue.shift());
return this.queue.length;
};
DialogueBox.prototype._pushBacklog = function () {
this.backlog.push({ speaker: this.speaker, text: this.fullText});
while (this.backlog.length > this.maxBacklog) this.backlog.shift();
};
DialogueBox.prototype.visibleCount = function () {
if (!this.revealing) return this.fullText.length;
return typewriterVisibleCount(this.schedule, this.elapsed);
};
DialogueBox.prototype.visibleText = function () {
return this.fullText.slice(0, this.visibleCount());
};
DialogueBox.prototype.isRevealing = function () { return this.revealing;};
DialogueBox.prototype.isComplete = function () {
return!this.revealing && this.fullText.length >= 0;
};
DialogueBox.prototype.progress = function () {
if (!this.fullText.length) return 1;
return this.visibleCount() / this.fullText.length;
};
DialogueBox.prototype.skipReveal = function () {
this.elapsed = this.schedule.total;
this.revealing = false;
if (this.choices.length) this.showChoices = true;
};
/* Advance input: first press completes reveal, second moves on.
Returns 'completed' | 'choice' | 'next' | 'finished' | 'none'. */
DialogueBox.prototype.advance = function () {
if (this.revealing) {
this.skipReveal();
return 'completed';
}
if (this.showChoices && this.choices.length) {
return this.confirmChoice();
}
if (this.queue.length) {
this.say(this.queue.shift());
if (this.onAdvance) this.onAdvance(this);
return 'next';
}
if (this.fullText) {
this._pushBacklog();
this.fullText = '';
this.speaker = '';
this.choices = [];
this.showChoices = false;
if (this.onFinish) this.onFinish(this);
return 'finished';
}
return 'none';
};
DialogueBox.prototype.moveChoice = function (dir) {
if (!this.choices.length) return -1;
this.choiceCursor = wrapIndex(this.choiceCursor + sign(dir || 1), this.choices.length);
return this.choiceCursor;
};
DialogueBox.prototype.confirmChoice = function () {
var choice = this.choices[this.choiceCursor];
if (!choice) return 'none';
this.showChoices = false;
this._pushBacklog();
this.backlog.push({ speaker: '▶ 選擇', text: choice.label});
this.choices = [];
this.fullText = '';
if (this.onChoice) this.onChoice(choice, this.choiceCursor, this);
if (this.queue.length) {
this.say(this.queue.shift());
return 'next';
}
return 'choice';
};
DialogueBox.prototype.update = function (dt) {
Widget.prototype.update.call(this, dt);
if (!this.revealing) return;
this.elapsed += Math.max(0, num(dt, 0));
var count = this.visibleCount();
if (this.onBlip && count - this._lastBlipChar >= this.blipEvery) {
var ch = this.fullText.charAt(count - 1);
if (ch && ch!== ' ' && ch!== '\n') this.onBlip(ch, this);
this._lastBlipChar = count;
}
if (this.elapsed >= this.schedule.total) {
this.revealing = false;
if (this.choices.length) this.showChoices = true;
}
};
DialogueBox.prototype.handleKey = function (ev) {
if (this.showChoices && this.choices.length) {
if (ev.key === 'ArrowDown' || ev.key === 'ArrowRight') { this.moveChoice(1); return true;}
if (ev.key === 'ArrowUp' || ev.key === 'ArrowLeft') { this.moveChoice(-1); return true;}
}
if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'z' || ev.key === 'Z') {
this.advance();
return true;
}
if (/^[1-9]$/.test(ev.key || '') && this.showChoices) {
var i = parseInt(ev.key, 10) - 1;
if (i < this.choices.length) {
this.choiceCursor = i;
this.confirmChoice();
return true;
}
}
return false;
};
DialogueBox.prototype.choiceRects = function () {
var b = this.bounds;
var out = [];
var w = Math.min(420, b.w - 80);
var startY = b.y - this.choices.length * 44 - 12;
for (var i = 0; i < this.choices.length; i++) {
out.push(rect(b.x + b.w - w - 16, startY + i * 44, w, 38));
}
return out;
};
DialogueBox.prototype.handlePointer = function (ev) {
if (!this.visible) return false;
if (this.showChoices && ev.type === 'down') {
var rects = this.choiceRects();
for (var i = 0; i < rects.length; i++) {
if (rectContains(rects[i], ev.x, ev.y)) {
this.choiceCursor = i;
this.confirmChoice();
return true;
}
}
}
if (this.showChoices && ev.type === 'move') {
var rs = this.choiceRects();
for (var j = 0; j < rs.length; j++) {
if (rectContains(rs[j], ev.x, ev.y)) { this.choiceCursor = j; return true;}
}
return false;
}
if (ev.type === 'down' && rectContains(this.bounds, ev.x, ev.y)) {
this.advance();
return true;
}
return false;
};
DialogueBox.prototype.draw = function (ctx) {
if (!ctx ||!this.visible) return;
var b = this.bounds;
drawPanelFrame(ctx, b, { radius: 14});
var textX = b.x + 22;
if (this.portrait) {
var pr = rect(b.x + 16, b.y + 16, 72, 72);
fillRound(ctx, pr, 10, 'rgba(255,255,255,0.07)');
strokeRound(ctx, pr, 10, this.speakerColor, 1.6);
var icon = typeof this.portrait === 'string'? this.portrait: (this.portrait.icon || '🙂');
drawText(ctx, icon, pr.x + pr.w / 2, pr.y + pr.h / 2, { size: 40, align: 'center'});
textX = b.x + 106;
}
var textY = b.y + 20;
if (this.speaker) {
var nameW = measureText(ctx, this.speaker, 15) + 26;
var plate = rect(textX, b.y - 13, nameW, 27);
fillRound(ctx, plate, 8, 'rgba(20,26,44,0.98)');
strokeRound(ctx, plate, 8, this.speakerColor, 1.4);
drawText(ctx, this.speaker, plate.x + nameW / 2, plate.y + 14, {
size: 15, bold: true, align: 'center', color: this.speakerColor
});
textY = b.y + 24;
}
var maxW = b.x + b.w - textX - 22;
var lines = wrapText(ctx, this.visibleText(), maxW, this.fontSize);
var maxLines = Math.max(1, Math.floor((b.h - (textY - b.y) - 26) / this.lineHeight));
for (var i = 0; i < Math.min(lines.length, maxLines); i++) {
drawText(ctx, lines[i], textX, textY + i * this.lineHeight + this.lineHeight / 2, {
size: this.fontSize, color: THEME.text
});
}
if (!this.revealing &&!this.showChoices && this.fullText) {
var bob = Math.sin(this.time * 5) * 3;
drawText(ctx, '▼', b.x + b.w - 26, b.y + b.h - 20 + bob, {
size: 14, align: 'center', color: THEME.accent
});
}
if (this.revealing) {
drawText(ctx, '點擊快轉', b.x + b.w - 16, b.y + b.h - 16, {
size: 11, align: 'right', color: THEME.textFaint
});
}
if (this.showChoices && this.choices.length) {
var rects = this.choiceRects();
for (var c = 0; c < rects.length; c++) {
var r = rects[c], sel = c === this.choiceCursor;
fillRound(ctx, r, 9, sel? 'rgba(245,185,66,0.25)': 'rgba(16,22,38,0.94)');
strokeRound(ctx, r, 9, sel? THEME.accent: THEME.panelBorder, sel? 2: 1.2);
drawText(ctx, (sel? '▶ ': '　') + this.choices[c].label, r.x + 16, r.y + r.h / 2, {
size: 15, bold: sel, color: sel? THEME.text: THEME.textDim, maxW: r.w - 44
});
drawText(ctx, String(c + 1), r.x + r.w - 16, r.y + r.h / 2, {
size: 11, mono: true, align: 'center', color: THEME.textFaint
});
}
}
};

/* Backlog viewer data -> ScrollList rows (pure formatting helper). */
function formatBacklog(backlog) {
return (backlog || []).map(function (entry) {
return (entry.speaker? '': '') + entry.text;
});
}

  /* ============================ InventoryGrid ========================== */
  /* Item: {id,name,icon,count,maxStack,rarity,type,slot,desc,stats,value,
            usable, keyItem}. Drag/drop is a pure state machine:
            idle -> dragging (beginDrag) -> dropOn / cancelDrag.            */

  var EQUIP_SLOTS = [
    { id: 'weapon', label: '武器', icon: '⚔️' },
    { id: 'shield', label: '盾牌', icon: '🛡️' },
    { id: 'helmet', label: '頭盔', icon: '⛑️' },
    { id: 'armor', label: '盔甲', icon: '🥋' },
    { id: 'boots', label: '靴子', icon: '🥾' },
    { id: 'ring', label: '戒指', icon: '💍' },
    { id: 'amulet', label: '護符', icon: '📿' },
    { id: 'accessory', label: '飾品', icon: '🎀' }
  ];
  var ITEM_TYPES = {
    weapon: '武器', armor: '防具', consumable: '消耗品', material: '素材',
    quest: '任務道具', key: '鑰匙', ammo: '彈藥', misc: '雜物', food: '食物',
    potion: '藥水', scroll: '卷軸', gem: '寶石'
  };

  function normalizeItemStack(item) {
    if (!item) return null;
    return {
      id: item.id,
      name: item.name || String(item.id || '物品'),
      icon: item.icon || '◆',
      count: Math.max(1, Math.floor(num(item.count, 1))),
      maxStack: Math.max(1, Math.floor(num(item.maxStack, 99))),
      rarity: item.rarity || 'common',
      type: item.type || 'misc',
      slot: item.slot || null,
      desc: item.desc || '',
      stats: item.stats || null,
      value: num(item.value, 0),
      usable: !!item.usable,
      keyItem: !!item.keyItem
    };
  }
  function cloneStack(item) {
    if (!item) return null;
    var c = normalizeItemStack(item);
    if (item.stats) {
      c.stats = {};
      for (var k in item.stats) if (Object.prototype.hasOwnProperty.call(item.stats, k)) c.stats[k] = item.stats[k];
    }
    return c;
  }
  function canStack(a, b) {
    return !!a && !!b && a.id === b.id && a.maxStack > 1;
  }

  function InventoryGrid(opts) {
    opts = opts || {};
    opts.focusable = opts.focusable !== false;
    Widget.call(this, opts);
    this.cols = Math.max(1, Math.floor(num(opts.cols, 8)));
    this.rows = Math.max(1, Math.floor(num(opts.rows, 5)));
    this.slotSize = num(opts.slotSize, 54);
    this.gap = num(opts.gap, 6);
    this.slots = [];
    for (var i = 0; i < this.cols * this.rows; i++) this.slots.push(null);
    if (opts.items) {
      for (var j = 0; j < opts.items.length; j++) if (opts.items[j]) this.addItem(opts.items[j]);
    }
    this.cursor = 0;
    this.drag = null; /* {fromIndex, item, x, y, split} */
    this.hoverIndex = -1;
    this.filterType = opts.filterType || null;
    this.onChange = opts.onChange || null;
    this.onUse = opts.onUse || null;
    this.onCursor = opts.onCursor || null;
  }
  inherit(InventoryGrid, Widget);
  InventoryGrid.prototype.capacity = function () { return this.cols * this.rows; };
  InventoryGrid.prototype._changed = function () { if (this.onChange) this.onChange(this); };
  InventoryGrid.prototype.get = function (index) { return this.slots[index] || null; };
  InventoryGrid.prototype.usedCount = function () {
    return this.slots.filter(function (s) { return !!s; }).length;
  };
  InventoryGrid.prototype.isFull = function () { return this.usedCount() >= this.capacity(); };
  InventoryGrid.prototype.countOf = function (id) {
    var total = 0;
    for (var i = 0; i < this.slots.length; i++) {
      if (this.slots[i] && this.slots[i].id === id) total += this.slots[i].count;
    }
    return total;
  };
  InventoryGrid.prototype.has = function (id, count) {
    return this.countOf(id) >= num(count, 1);
  };
  /* Add with stacking; returns leftover count that did not fit. */
  InventoryGrid.prototype.addItem = function (item) {
    var incoming = normalizeItemStack(item);
    if (!incoming) return 0;
    var remaining = incoming.count;
    var i, slot;
    if (incoming.maxStack > 1) {
      for (i = 0; i < this.slots.length && remaining > 0; i++) {
        slot = this.slots[i];
        if (slot && canStack(slot, incoming) && slot.count < slot.maxStack) {
          var move = Math.min(slot.maxStack - slot.count, remaining);
          slot.count += move;
          remaining -= move;
        }
      }
    }
    for (i = 0; i < this.slots.length && remaining > 0; i++) {
      if (!this.slots[i]) {
        var placed = cloneStack(incoming);
        placed.count = Math.min(incoming.maxStack, remaining);
        this.slots[i] = placed;
        remaining -= placed.count;
      }
    }
    if (remaining !== incoming.count) this._changed();
    return remaining;
  };
  /* Remove up to count of id across stacks; returns actually removed. */
  InventoryGrid.prototype.removeItem = function (id, count) {
    var want = Math.max(0, Math.floor(num(count, 1)));
    var removed = 0;
    for (var i = 0; i < this.slots.length && removed < want; i++) {
      var slot = this.slots[i];
      if (slot && slot.id === id) {
        var take = Math.min(slot.count, want - removed);
        slot.count -= take;
        removed += take;
        if (slot.count <= 0) this.slots[i] = null;
      }
    }
    if (removed) this._changed();
    return removed;
  };
  InventoryGrid.prototype.removeAt = function (index, count) {
    var slot = this.slots[index];
    if (!slot) return null;
    if (count === undefined || count >= slot.count) {
      this.slots[index] = null;
      this._changed();
      return slot;
    }
    var taken = cloneStack(slot);
    taken.count = Math.max(1, Math.floor(count));
    slot.count -= taken.count;
    this._changed();
    return taken;
  };
  InventoryGrid.prototype.setAt = function (index, item) {
    if (index < 0 || index >= this.capacity()) return null;
    this.slots[index] = item ? normalizeItemStack(item) : null;
    this._changed();
    return this.slots[index];
  };
  /* Split a stack: take `count` (default half, rounded up) into a new
     stack placed in the first empty slot. Returns new index or -1. */
  InventoryGrid.prototype.splitStack = function (index, count) {
    var slot = this.slots[index];
    if (!slot || slot.count < 2) return -1;
    var take = count === undefined ? Math.ceil(slot.count / 2) : Math.floor(count);
    take = clamp(take, 1, slot.count - 1);
    var empty = this.slots.indexOf(null);
    if (empty < 0) return -1;
    var part = cloneStack(slot);
    part.count = take;
    slot.count -= take;
    this.slots[empty] = part;
    this._changed();
    return empty;
  };
  /* Merge stack `from` into `to` (same id). Returns moved count. */
  InventoryGrid.prototype.mergeStacks = function (from, to) {
    var a = this.slots[from], b = this.slots[to];
    if (!a || !b || from === to || !canStack(a, b)) return 0;
    var move = Math.min(b.maxStack - b.count, a.count);
    if (move <= 0) return 0;
    b.count += move;
    a.count -= move;
    if (a.count <= 0) this.slots[from] = null;
    this._changed();
    return move;
  };
  /* Move/swap/merge between two slots. Returns action taken. */
  InventoryGrid.prototype.moveSlot = function (from, to) {
    if (from === to || from < 0 || to < 0 || from >= this.capacity() || to >= this.capacity()) return 'none';
    var a = this.slots[from], b = this.slots[to];
    if (!a) return 'none';
    if (!b) {
      this.slots[to] = a;
      this.slots[from] = null;
      this._changed();
      return 'move';
    }
    if (canStack(a, b) && b.count < b.maxStack) {
      var moved = this.mergeStacks(from, to);
      if (moved > 0 && !this.slots[from]) return 'merge';
      if (moved > 0) {
        /* partial merge: swap remainder with target for predictability */
        var tmp = this.slots[from];
        this.slots[from] = this.slots[to];
        this.slots[to] = tmp;
        this._changed();
        return 'merge-swap';
      }
    }
    this.slots[from] = b;
    this.slots[to] = a;
    this._changed();
    return 'swap';
  };
  /* ---- drag state machine ---- */
  InventoryGrid.prototype.beginDrag = function (index, opts) {
    opts = opts || {};
    var slot = this.slots[index];
    if (!slot || this.drag) return null;
    var count = opts.split ? Math.ceil(slot.count / 2) : (opts.count || slot.count);
    count = clamp(Math.floor(count), 1, slot.count);
    var carried = cloneStack(slot);
    carried.count = count;
    slot.count -= count;
    if (slot.count <= 0) this.slots[index] = null;
    this.drag = { fromIndex: index, item: carried, x: num(opts.x, 0), y: num(opts.y, 0), split: !!opts.split };
    return this.drag;
  };
  InventoryGrid.prototype.updateDrag = function (x, y) {
    if (!this.drag) return null;
    this.drag.x = x;
    this.drag.y = y;
    this.hoverIndex = this.indexAtPoint(x, y);
    return this.drag;
  };
  /* Drop onto a slot. Returns 'place'|'merge'|'swap'|'return'.
     On swap the displaced item becomes the new carried stack. */
  InventoryGrid.prototype.dropOn = function (index) {
    if (!this.drag) return 'none';
    var carried = this.drag.item;
    if (index < 0 || index >= this.capacity()) return this.cancelDrag();
    var target = this.slots[index];
    if (!target) {
      this.slots[index] = carried;
      this.drag = null;
      this._changed();
      return 'place';
    }
    if (canStack(carried, target) && target.count < target.maxStack) {
      var move = Math.min(target.maxStack - target.count, carried.count);
      target.count += move;
      carried.count -= move;
      this._changed();
      if (carried.count <= 0) { this.drag = null; return 'merge'; }
      return 'merge-partial'; /* still carrying the remainder */
    }
    this.slots[index] = carried;
    this.drag = { fromIndex: index, item: target, x: this.drag.x, y: this.drag.y, split: false };
    this._changed();
    return 'swap';
  };
  InventoryGrid.prototype.cancelDrag = function () {
    if (!this.drag) return 'none';
    var leftover = this.addItem(this.drag.item);
    /* addItem merges back; if somehow full, force into origin slot */
    if (leftover > 0) {
      var back = cloneStack(this.drag.item);
      back.count = leftover;
      if (!this.slots[this.drag.fromIndex]) this.slots[this.drag.fromIndex] = back;
      else {
        var empty = this.slots.indexOf(null);
        if (empty >= 0) this.slots[empty] = back;
      }
    }
    this.drag = null;
    this._changed();
    return 'return';
  };
  InventoryGrid.prototype.isDragging = function () { return !!this.drag; };
  /* ---- organisation ---- */
  var RARITY_RANK = { mythic: 5, legendary: 4, epic: 3, rare: 2, uncommon: 1, common: 0 };
  InventoryGrid.prototype.sort = function (by) {
    var items = this.slots.filter(function (s) { return !!s; });
    /* first consolidate stacks of the same id */
    var consolidated = [];
    items.forEach(function (it) {
      var rest = it.count;
      for (var i = 0; i < consolidated.length && rest > 0; i++) {
        if (canStack(consolidated[i], it) && consolidated[i].count < consolidated[i].maxStack) {
          var move = Math.min(consolidated[i].maxStack - consolidated[i].count, rest);
          consolidated[i].count += move;
          rest -= move;
        }
      }
      while (rest > 0) {
        var part = cloneStack(it);
        part.count = Math.min(it.maxStack, rest);
        consolidated.push(part);
        rest -= part.count;
      }
    });
    var cmp;
    if (by === 'rarity') {
      cmp = function (a, b) {
        return (RARITY_RANK[b.rarity] || 0) - (RARITY_RANK[a.rarity] || 0) ||
          a.name.localeCompare(b.name, 'zh-Hant');
      };
    } else if (by === 'value') {
      cmp = function (a, b) { return b.value * b.count - a.value * a.count; };
    } else if (by === 'count') {
      cmp = function (a, b) { return b.count - a.count || a.name.localeCompare(b.name, 'zh-Hant'); };
    } else { /* type then name */
      cmp = function (a, b) {
        return String(a.type).localeCompare(String(b.type)) ||
          a.name.localeCompare(b.name, 'zh-Hant');
      };
    }
    consolidated.sort(cmp);
    for (var i = 0; i < this.slots.length; i++) {
      this.slots[i] = consolidated[i] || null;
    }
    this._changed();
    return this;
  };
  InventoryGrid.prototype.filteredIndices = function (type) {
    var t = type || this.filterType;
    var out = [];
    for (var i = 0; i < this.slots.length; i++) {
      var s = this.slots[i];
      if (!t || (s && s.type === t)) out.push(i);
    }
    return out;
  };
  InventoryGrid.prototype.matchesFilter = function (index) {
    if (!this.filterType) return true;
    var s = this.slots[index];
    return !!s && s.type === this.filterType;
  };
  InventoryGrid.prototype.totalValue = function () {
    var total = 0;
    for (var i = 0; i < this.slots.length; i++) {
      if (this.slots[i]) total += this.slots[i].value * this.slots[i].count;
    }
    return total;
  };
  InventoryGrid.prototype.serialize = function () {
    return this.slots.map(function (s) { return s ? cloneStack(s) : null; });
  };
  InventoryGrid.prototype.deserialize = function (data) {
    for (var i = 0; i < this.slots.length; i++) {
      this.slots[i] = data && data[i] ? normalizeItemStack(data[i]) : null;
    }
    this._changed();
    return this;
  };
  /* ---- geometry / input ---- */
  InventoryGrid.prototype.slotRect = function (index) {
    var col = index % this.cols, row = Math.floor(index / this.cols);
    var b = this.bounds;
    return rect(b.x + col * (this.slotSize + this.gap), b.y + row * (this.slotSize + this.gap),
      this.slotSize, this.slotSize);
  };
  InventoryGrid.prototype.gridWidth = function () {
    return this.cols * this.slotSize + (this.cols - 1) * this.gap;
  };
  InventoryGrid.prototype.gridHeight = function () {
    return this.rows * this.slotSize + (this.rows - 1) * this.gap;
  };
  InventoryGrid.prototype.indexAtPoint = function (px, py) {
    var b = this.bounds;
    var col = Math.floor((px - b.x) / (this.slotSize + this.gap));
    var row = Math.floor((py - b.y) / (this.slotSize + this.gap));
    if (col < 0 || col >= this.cols || row < 0 || row >= this.rows) return -1;
    var r = this.slotRect(row * this.cols + col);
    return rectContains(r, px, py) ? row * this.cols + col : -1;
  };
  InventoryGrid.prototype.moveCursor = function (dx, dy) {
    var col = clamp((this.cursor % this.cols) + dx, 0, this.cols - 1);
    var row = clamp(Math.floor(this.cursor / this.cols) + dy, 0, this.rows - 1);
    this.cursor = row * this.cols + col;
    if (this.onCursor) this.onCursor(this.cursor, this.get(this.cursor), this);
    return this.cursor;
  };
  InventoryGrid.prototype.handleKey = function (ev) {
    switch (ev.key) {
      case 'ArrowLeft': this.moveCursor(-1, 0); return true;
      case 'ArrowRight': this.moveCursor(1, 0); return true;
      case 'ArrowUp': this.moveCursor(0, -1); return true;
      case 'ArrowDown': this.moveCursor(0, 1); return true;
      case 'Enter':
        if (this.drag) { this.dropOn(this.cursor); return true; }
        if (this.get(this.cursor)) { this.beginDrag(this.cursor, { split: !!ev.shiftKey }); return true; }
        return false;
      case 'Escape':
        if (this.drag) { this.cancelDrag(); return true; }
        return false;
      case 'u': case 'U':
        return this.useAt(this.cursor);
      default: return false;
    }
  };
  InventoryGrid.prototype.useAt = function (index) {
    var item = this.get(index);
    if (!item || !item.usable) return false;
    if (this.onUse) this.onUse(item, index, this);
    return true;
  };
  InventoryGrid.prototype.handlePointer = function (ev) {
    if (!this.visible || !this.enabled) return false;
    var idx = this.indexAtPoint(ev.x, ev.y);
    if (ev.type === 'move') {
      this.hoverIndex = idx;
      if (idx >= 0) this.cursor = idx;
      if (this.drag) this.updateDrag(ev.x, ev.y);
      return idx >= 0 || !!this.drag;
    }
    if (ev.type === 'down') {
      if (idx < 0) return false;
      this.cursor = idx;
      if (ev.button === 2) return this.useAt(idx);
      if (this.drag) { this.dropOn(idx); return true; }
      if (this.get(idx)) {
        this.beginDrag(idx, { split: !!ev.shiftKey, x: ev.x, y: ev.y });
        return true;
      }
      return true;
    }
    if (ev.type === 'up' && this.drag && ev.dragRelease) {
      if (idx >= 0 && idx !== this.drag.fromIndex) this.dropOn(idx);
      else if (idx < 0) this.cancelDrag();
      return true;
    }
    return false;
  };
  InventoryGrid.prototype.tooltipFor = function (index) {
    var item = this.get(index);
    return item ? itemTooltipData(item) : null;
  };
  InventoryGrid.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    for (var i = 0; i < this.capacity(); i++) {
      var r = this.slotRect(i);
      var item = this.slots[i];
      var dimmed = !this.matchesFilter(i);
      ctx.save();
      if (dimmed) ctx.globalAlpha = 0.35;
      fillRound(ctx, r, 8, 'rgba(12,16,28,0.82)');
      strokeRound(ctx, r, 8, item ? rarityColor(item.rarity) : THEME.slotBorder, item ? 1.6 : 1.1);
      if (item) drawItemIcon(ctx, item, r);
      if (i === this.cursor) drawFocusRing(ctx, r, 8, this.time);
      else if (i === this.hoverIndex) strokeRound(ctx, r, 8, 'rgba(255,255,255,0.45)', 1.4);
      ctx.restore();
    }
    if (this.drag) {
      var dr = rect(this.drag.x - this.slotSize / 2, this.drag.y - this.slotSize / 2,
        this.slotSize, this.slotSize);
      ctx.save();
      ctx.globalAlpha = 0.9;
      fillRound(ctx, dr, 8, 'rgba(30,40,66,0.95)');
      strokeRound(ctx, dr, 8, THEME.accent, 1.8);
      drawItemIcon(ctx, this.drag.item, dr);
      ctx.restore();
    }
  };

  function drawItemIcon(ctx, item, r) {
    if (!ctx || !item) return;
    drawText(ctx, item.icon || '◆', r.x + r.w / 2, r.y + r.h / 2 - 3, {
      size: Math.min(28, r.h * 0.52), align: 'center', shadow: true
    });
    if (item.count > 1) {
      drawText(ctx, formatCompact(item.count), r.x + r.w - 5, r.y + r.h - 10, {
        size: 12, bold: true, align: 'right', mono: true, shadow: true
      });
    }
    if (item.keyItem) {
      drawText(ctx, '🔑', r.x + 11, r.y + 11, { size: 11, align: 'center' });
    }
  }

  /* Tooltip content model (pure data; Tooltip widget renders it). */
  function itemTooltipData(item) {
    if (!item) return null;
    var lines = [];
    lines.push({ text: item.name, color: rarityColor(item.rarity), bold: true, size: 16 });
    var sub = rarityLabel(item.rarity) + ' · ' + (ITEM_TYPES[item.type] || item.type || '物品');
    if (item.slot) {
      var slotDef = EQUIP_SLOTS.filter(function (s) { return s.id === item.slot; })[0];
      sub += ' · ' + (slotDef ? slotDef.label : item.slot);
    }
    lines.push({ text: sub, color: THEME.textDim, size: 12 });
    if (item.stats) {
      for (var k in item.stats) {
        if (!Object.prototype.hasOwnProperty.call(item.stats, k)) continue;
        var v = item.stats[k];
        lines.push({
          text: statLabel(k) + ' ' + (isNum(v) && v > 0 ? '+' : '') + v,
          color: isNum(v) && v < 0 ? THEME.danger : THEME.success, size: 13
        });
      }
    }
    if (item.desc) lines.push({ text: item.desc, color: THEME.text, size: 13, wrap: true });
    var foot = [];
    if (item.count > 1) foot.push('數量 ×' + item.count);
    if (item.value > 0) foot.push('價值 ' + formatNumber(item.value) + ' 金');
    if (item.usable) foot.push('右鍵使用');
    if (item.keyItem) foot.push('重要物品');
    if (foot.length) lines.push({ text: foot.join('　'), color: THEME.textFaint, size: 11.5 });
    return { title: item.name, lines: lines, item: item };
  }
  var STAT_LABELS = {
    atk: '攻擊', def: '防禦', hp: '生命', mp: '魔力', spd: '速度',
    crit: '暴擊率', critDmg: '暴擊傷害', int: '智力', str: '力量',
    dex: '敏捷', vit: '體力', luk: '幸運', heal: '回復', resist: '抗性'
  };
  function statLabel(key) { return STAT_LABELS[key] || key; }

  /* Equipment slots: equip/unequip with slot-type validation. */
  function Equipment(opts) {
    opts = opts || {};
    Widget.call(this, opts);
    this.defs = opts.defs || EQUIP_SLOTS;
    this.equipped = {};
    var self = this;
    this.defs.forEach(function (d) { self.equipped[d.id] = null; });
    this.slotSize = num(opts.slotSize, 54);
    this.gap = num(opts.gap, 8);
    this.columns = Math.max(1, Math.floor(num(opts.columns, 2)));
    this.onChange = opts.onChange || null;
  }
  inherit(Equipment, Widget);
  Equipment.prototype.canEquip = function (item) {
    return !!item && !!item.slot && this.defs.some(function (d) { return d.id === item.slot; });
  };
  /* Equip item; returns previously equipped item (or null). */
  Equipment.prototype.equip = function (item) {
    if (!this.canEquip(item)) return undefined;
    var prev = this.equipped[item.slot];
    var copy = cloneStack(item);
    copy.count = 1;
    this.equipped[item.slot] = copy;
    if (this.onChange) this.onChange(item.slot, copy, prev, this);
    return prev;
  };
  Equipment.prototype.unequip = function (slotId) {
    var prev = this.equipped[slotId] || null;
    if (prev) {
      this.equipped[slotId] = null;
      if (this.onChange) this.onChange(slotId, null, prev, this);
    }
    return prev;
  };
  Equipment.prototype.get = function (slotId) { return this.equipped[slotId] || null; };
  Equipment.prototype.totalStats = function () {
    var totals = {};
    for (var slotId in this.equipped) {
      var item = this.equipped[slotId];
      if (!item || !item.stats) continue;
      for (var k in item.stats) {
        if (Object.prototype.hasOwnProperty.call(item.stats, k) && isNum(item.stats[k])) {
          totals[k] = (totals[k] || 0) + item.stats[k];
        }
      }
    }
    return totals;
  };
  Equipment.prototype.slotRect = function (index) {
    var col = index % this.columns, row = Math.floor(index / this.columns);
    return rect(this.bounds.x + col * (this.slotSize + this.gap + 44),
      this.bounds.y + row * (this.slotSize + this.gap), this.slotSize, this.slotSize);
  };
  Equipment.prototype.slotAtPoint = function (px, py) {
    for (var i = 0; i < this.defs.length; i++) {
      if (rectContains(this.slotRect(i), px, py)) return this.defs[i].id;
    }
    return null;
  };
  Equipment.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    for (var i = 0; i < this.defs.length; i++) {
      var def = this.defs[i];
      var r = this.slotRect(i);
      var item = this.equipped[def.id];
      fillRound(ctx, r, 8, 'rgba(12,16,28,0.82)');
      strokeRound(ctx, r, 8, item ? rarityColor(item.rarity) : THEME.slotBorder, item ? 1.6 : 1.1);
      if (item) drawItemIcon(ctx, item, r);
      else {
        ctx.save();
        ctx.globalAlpha = 0.35;
        drawText(ctx, def.icon, r.x + r.w / 2, r.y + r.h / 2, { size: 22, align: 'center' });
        ctx.restore();
      }
      drawText(ctx, def.label, r.x + r.w + 6, r.y + 14, { size: 12, color: THEME.textDim });
      drawText(ctx, item ? item.name : '（空）', r.x + r.w + 6, r.y + 34, {
        size: 12.5, color: item ? rarityColor(item.rarity) : THEME.textFaint, maxW: 44 + 60
      });
    }
  };

  /* =============================== Tooltip ============================= */

  function Tooltip(opts) {
    opts = opts || {};
    Widget.call(this, opts);
    this.data = null; /* {lines:[{text,color,bold,size,wrap}]} */
    this.anchorX = 0;
    this.anchorY = 0;
    this.screenW = num(opts.screenW, 1280);
    this.screenH = num(opts.screenH, 720);
    this.delay = num(opts.delay, 0.35);
    this._timer = 0;
    this._pending = null;
    this.maxWidth = num(opts.maxWidth, 320);
    this.opacity = 0;
  }
  inherit(Tooltip, Widget);
  Tooltip.prototype.show = function (data, x, y, immediate) {
    if (!data) { this.hide(); return; }
    if (typeof data === 'string') data = { lines: [{ text: data, size: 13.5 }] };
    this._pending = data;
    this.anchorX = num(x, this.anchorX);
    this.anchorY = num(y, this.anchorY);
    if (immediate) {
      this.data = data;
      this._timer = this.delay;
    } else if (this.data !== data) {
      this._timer = 0;
    }
  };
  Tooltip.prototype.hide = function () {
    this.data = null;
    this._pending = null;
    this._timer = 0;
  };
  Tooltip.prototype.moveTo = function (x, y) { this.anchorX = x; this.anchorY = y; };
  Tooltip.prototype.isVisible = function () { return !!this.data; };
  Tooltip.prototype.update = function (dt) {
    Widget.prototype.update.call(this, dt);
    if (this._pending && !this.data) {
      this._timer += num(dt, 0);
      if (this._timer >= this.delay) this.data = this._pending;
    }
    var target = this.data ? 1 : 0;
    this.opacity = clamp01(this.opacity + (target ? 1 : -1) * num(dt, 0) * 8);
  };
  /* Measure + place: prefers below-right of anchor, flips at screen edges. */
  Tooltip.prototype.measure = function (ctx) {
    if (!this.data) return { w: 0, h: 0, lines: [] };
    var padX = 14, padY = 10, w = 0, h = padY * 2, rendered = [];
    var lines = this.data.lines || [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var size = num(line.size, 13.5);
      var parts = line.wrap ? wrapText(ctx, line.text, this.maxWidth - padX * 2, size) : [line.text];
      for (var j = 0; j < parts.length; j++) {
        w = Math.max(w, measureText(ctx, parts[j], size));
        rendered.push({ text: parts[j], color: line.color, bold: line.bold, size: size });
        h += size + 7;
      }
    }
    return { w: Math.min(this.maxWidth, w + padX * 2), h: h, lines: rendered };
  };
  Tooltip.prototype.placement = function (ctx) {
    var m = this.measure(ctx);
    var x = this.anchorX + 18, y = this.anchorY + 22;
    if (x + m.w > this.screenW - 8) x = this.anchorX - m.w - 14;
    if (y + m.h > this.screenH - 8) y = this.anchorY - m.h - 14;
    x = clamp(x, 8, Math.max(8, this.screenW - m.w - 8));
    y = clamp(y, 8, Math.max(8, this.screenH - m.h - 8));
    return rect(x, y, m.w, m.h);
  };
  Tooltip.prototype.draw = function (ctx) {
    if (!ctx || !this.data || this.opacity <= 0) return;
    var m = this.measure(ctx);
    var r = this.placement(ctx);
    ctx.save();
    ctx.globalAlpha = this.opacity;
    drawPanelFrame(ctx, r, { radius: 9 });
    var y = r.y + 10;
    for (var i = 0; i < m.lines.length; i++) {
      var line = m.lines[i];
      drawText(ctx, line.text, r.x + 14, y + line.size / 2, {
        size: line.size, bold: !!line.bold, color: line.color || THEME.text, maxW: r.w - 28
      });
      y += line.size + 7;
    }
    ctx.restore();
  };

  /* ============================ Toast queue ============================ */

  var TOAST_KINDS = {
    info: { icon: 'ℹ️', color: '#4cc9f0' },
    success: { icon: '✅', color: '#06d6a0' },
    warning: { icon: '⚠️', color: '#ffd166' },
    error: { icon: '⛔', color: '#ef476f' },
    loot: { icon: '🎁', color: '#f5b942' },
    quest: { icon: '🎯', color: '#b388ff' },
    level: { icon: '⬆️', color: '#f5b942' }
  };

  function ToastQueue(opts) {
    opts = opts || {};
    Widget.call(this, opts);
    this.toasts = [];
    this.maxVisible = Math.max(1, Math.floor(num(opts.maxVisible, 4)));
    this.defaultDuration = num(opts.duration, 3.6);
    this.toastW = num(opts.toastW, 330);
    this.toastH = num(opts.toastH, 56);
    this.gap = num(opts.gap, 8);
    this.anchor = opts.anchor || 'br'; /* br | bl | tr | tl | tc */
  }
  inherit(ToastQueue, Widget);
  ToastQueue.prototype.push = function (title, body, kind, duration) {
    if (title && typeof title === 'object') {
      kind = title.kind; duration = title.duration; body = title.body; title = title.title;
    }
    var toast = {
      title: String(title || ''),
      body: body ? String(body) : '',
      kind: TOAST_KINDS[kind] ? kind : 'info',
      duration: num(duration, this.defaultDuration),
      age: 0,
      slide: 0
    };
    this.toasts.push(toast);
    /* cap backlog: drop oldest beyond 3x visible */
    while (this.toasts.length > this.maxVisible * 3) this.toasts.shift();
    return toast;
  };
  ToastQueue.prototype.clear = function () { this.toasts = []; };
  ToastQueue.prototype.activeCount = function () {
    return Math.min(this.toasts.length, this.maxVisible);
  };
  ToastQueue.prototype.update = function (dt) {
    Widget.prototype.update.call(this, dt);
    dt = Math.max(0, num(dt, 0));
    var visible = this.activeCount();
    for (var i = 0; i < visible; i++) {
      var t = this.toasts[i];
      t.age += dt;
      var inPhase = clamp01(t.age / 0.32);
      var outPhase = clamp01((t.duration - t.age) / 0.32);
      t.slide = ease('easeOutCubic', Math.min(inPhase, outPhase));
    }
    this.toasts = this.toasts.filter(function (t, idx) {
      return idx >= visible || t.age < t.duration;
    });
  };
  ToastQueue.prototype.toastRect = function (index, slide) {
    var b = this.bounds;
    var fromRight = this.anchor.charAt(1) === 'r';
    var fromTop = this.anchor.charAt(0) === 't';
    var baseX = this.anchor.charAt(1) === 'c'
      ? b.x + (b.w - this.toastW) / 2
      : (fromRight ? b.x + b.w - this.toastW - 14 : b.x + 14);
    var baseY = fromTop
      ? b.y + 14 + index * (this.toastH + this.gap)
      : b.y + b.h - 14 - (index + 1) * this.toastH - index * this.gap;
    var offset = (1 - clamp01(slide)) * (this.toastW + 30) * (fromRight ? 1 : -1);
    if (this.anchor.charAt(1) === 'c') offset = 0;
    var yOff = this.anchor.charAt(1) === 'c' ? (1 - clamp01(slide)) * -20 : 0;
    return rect(baseX + offset, baseY + yOff, this.toastW, this.toastH);
  };
  ToastQueue.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    var visible = this.activeCount();
    for (var i = 0; i < visible; i++) {
      var t = this.toasts[i];
      var meta = TOAST_KINDS[t.kind];
      var r = this.toastRect(i, t.slide);
      ctx.save();
      ctx.globalAlpha = clamp01(t.slide + 0.15);
      drawPanelFrame(ctx, r, { radius: 10 });
      ctx.fillStyle = meta.color;
      ctx.fillRect(r.x, r.y + 8, 4, r.h - 16);
      drawText(ctx, meta.icon, r.x + 26, r.y + r.h / 2, { size: 21, align: 'center' });
      drawText(ctx, t.title, r.x + 48, r.y + (t.body ? 19 : r.h / 2), {
        size: 14.5, bold: true, maxW: r.w - 60
      });
      if (t.body) {
        drawText(ctx, t.body, r.x + 48, r.y + 40, {
          size: 12.5, color: THEME.textDim, maxW: r.w - 60
        });
      }
      var remain = clamp01(1 - t.age / t.duration);
      ctx.fillStyle = meta.color;
      ctx.globalAlpha *= 0.55;
      ctx.fillRect(r.x + 10, r.y + r.h - 5, (r.w - 20) * remain, 2.5);
      ctx.restore();
    }
  };

  /* ========================== Damage numbers =========================== */

  var DAMAGE_KINDS = {
    normal: { color: '#ffffff', size: 18 },
    crit: { color: '#ffd166', size: 27 },
    player: { color: '#ef476f', size: 20 },
    heal: { color: '#06d6a0', size: 18, prefix: '+' },
    mana: { color: '#4cc9f0', size: 16, prefix: '+' },
    poison: { color: '#95d65c', size: 16 },
    fire: { color: '#ff8c42', size: 19 },
    ice: { color: '#a8dadc', size: 19 },
    miss: { color: '#9fb0cc', size: 15, text: 'MISS' },
    block: { color: '#c8d2e4', size: 15, text: '格擋' },
    xp: { color: '#b388ff', size: 15, prefix: '+', suffix: ' XP' },
    gold: { color: '#f5b942', size: 15, prefix: '+', suffix: ' 金' }
  };

  function DamageNumbers(opts) {
    opts = opts || {};
    Widget.call(this, opts);
    this.numbers = [];
    this.maxCount = Math.max(10, Math.floor(num(opts.maxCount, 120)));
    this.gravity = num(opts.gravity, 340);
    this.lifetime = num(opts.lifetime, 0.95);
    this._rng = opts.rng || Math.random;
  }
  inherit(DamageNumbers, Widget);
  DamageNumbers.prototype.spawn = function (x, y, amount, kind) {
    kind = DAMAGE_KINDS[kind] ? kind : 'normal';
    var meta = DAMAGE_KINDS[kind];
    var text = meta.text || ((meta.prefix || '') + formatNumber(amount) + (meta.suffix || ''));
    if (kind === 'crit') text += '!';
    var entry = {
      x: num(x, 0) + (this._rng() - 0.5) * 26,
      y: num(y, 0),
      vx: (this._rng() - 0.5) * 70,
      vy: -(150 + this._rng() * 70) * (kind === 'crit' ? 1.25 : 1),
      text: text,
      kind: kind,
      amount: num(amount, 0),
      age: 0,
      lifetime: this.lifetime * (kind === 'crit' ? 1.3 : 1),
      scale: kind === 'crit' ? 1.6 : 1
    };
    this.numbers.push(entry);
    while (this.numbers.length > this.maxCount) this.numbers.shift();
    return entry;
  };
  DamageNumbers.prototype.clear = function () { this.numbers = []; };
  DamageNumbers.prototype.count = function () { return this.numbers.length; };
  DamageNumbers.prototype.update = function (dt) {
    Widget.prototype.update.call(this, dt);
    dt = Math.max(0, num(dt, 0));
    for (var i = 0; i < this.numbers.length; i++) {
      var n = this.numbers[i];
      n.age += dt;
      n.vy += this.gravity * dt;
      n.x += n.vx * dt;
      n.y += n.vy * dt;
      n.vx *= Math.pow(0.12, dt); /* drag */
      if (n.scale > 1) n.scale = Math.max(1, n.scale - dt * 3.2);
    }
    var self = this;
    this.numbers = this.numbers.filter(function (n) { return n.age < n.lifetime; });
    void self;
  };
  DamageNumbers.prototype.alphaOf = function (entry) {
    var t = entry.age / entry.lifetime;
    if (t < 0.12) return clamp01(t / 0.12);
    if (t > 0.62) return clamp01(1 - (t - 0.62) / 0.38);
    return 1;
  };
  DamageNumbers.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    for (var i = 0; i < this.numbers.length; i++) {
      var n = this.numbers[i];
      var meta = DAMAGE_KINDS[n.kind];
      ctx.save();
      ctx.globalAlpha = this.alphaOf(n);
      drawText(ctx, n.text, n.x, n.y, {
        size: Math.round(meta.size * n.scale), bold: true, align: 'center',
        color: meta.color, shadow: true
      });
      ctx.restore();
    }
  };

  /* Floating combat text aggregator: merges rapid same-kind hits. */
  function DamageAggregator(manager, windowSec) {
    this.manager = manager;
    this.window = num(windowSec, 0.28);
    this.pending = {}; /* key -> {x,y,total,kind,timer} */
  }
  DamageAggregator.prototype.add = function (key, x, y, amount, kind) {
    var p = this.pending[key];
    if (p && p.kind === kind) {
      p.total += amount;
      p.x = x; p.y = y;
      p.timer = this.window;
    } else {
      if (p) this.flush(key);
      this.pending[key] = { x: x, y: y, total: amount, kind: kind, timer: this.window };
    }
  };
  DamageAggregator.prototype.flush = function (key) {
    var p = this.pending[key];
    if (!p) return;
    delete this.pending[key];
    this.manager.spawn(p.x, p.y, p.total, p.kind);
  };
  DamageAggregator.prototype.flushAll = function () {
    for (var k in this.pending) {
      if (Object.prototype.hasOwnProperty.call(this.pending, k)) this.flush(k);
    }
  };
  DamageAggregator.prototype.update = function (dt) {
    var keys = Object.keys(this.pending);
    for (var i = 0; i < keys.length; i++) {
      var p = this.pending[keys[i]];
      p.timer -= num(dt, 0);
      if (p.timer <= 0) this.flush(keys[i]);
    }
  };

  /* ========================= Screen transitions ======================== */
  /* Phases: idle -> out (cover) -> hold (callback) -> in (reveal) -> idle */

  function Transition(opts) {
    opts = opts || {};
    this.kind = opts.kind || 'fade'; /* fade | wipe | iris | slide | pixel */
    this.duration = Math.max(0.05, num(opts.duration, 0.45));
    this.color = opts.color || '#05070d';
    this.phase = 'idle';
    this.t = 0;
    this.onCovered = null;
    this.onDone = null;
    this.direction = opts.direction || 'right';
  }
  Transition.prototype.start = function (onCovered, onDone) {
    this.phase = 'out';
    this.t = 0;
    this.onCovered = onCovered || null;
    this.onDone = onDone || null;
    return this;
  };
  Transition.prototype.isActive = function () { return this.phase !== 'idle'; };
  /* 0 = fully revealed, 1 = fully covered. */
  Transition.prototype.coverage = function () {
    if (this.phase === 'idle') return 0;
    if (this.phase === 'hold') return 1;
    var f = clamp01(this.t / this.duration);
    return this.phase === 'out' ? ease('easeInOutQuad', f) : 1 - ease('easeInOutQuad', f);
  };
  Transition.prototype.update = function (dt) {
    if (this.phase === 'idle') return;
    this.t += Math.max(0, num(dt, 0));
    if (this.phase === 'out' && this.t >= this.duration) {
      this.phase = 'hold';
      this.t = 0;
      if (this.onCovered) this.onCovered();
      this.phase = 'in';
    } else if (this.phase === 'in' && this.t >= this.duration) {
      this.phase = 'idle';
      this.t = 0;
      var done = this.onDone;
      this.onDone = null;
      this.onCovered = null;
      if (done) done();
    }
  };
  Transition.prototype.skip = function () {
    if (this.phase === 'out') {
      this.phase = 'in';
      this.t = this.duration;
      if (this.onCovered) this.onCovered();
    }
    if (this.phase === 'in') {
      this.t = this.duration;
      this.update(0);
    }
  };
  Transition.prototype.draw = function (ctx, w, h) {
    if (!ctx || this.phase === 'idle') return;
    var c = this.coverage();
    if (c <= 0) return;
    ctx.save();
    ctx.fillStyle = this.color;
    if (this.kind === 'fade') {
      ctx.globalAlpha = c;
      ctx.fillRect(0, 0, w, h);
    } else if (this.kind === 'wipe' || this.kind === 'slide') {
      var edge = c * (w + 160);
      ctx.beginPath();
      if (this.direction === 'left') {
        ctx.moveTo(w, 0); ctx.lineTo(w - edge, 0);
        ctx.lineTo(w - edge + 120, h); ctx.lineTo(w, h);
      } else if (this.direction === 'down') {
        var edgeY = c * (h + 160);
        ctx.moveTo(0, 0); ctx.lineTo(w, 0);
        ctx.lineTo(w, edgeY - 120); ctx.lineTo(0, edgeY);
      } else if (this.direction === 'up') {
        var edgeY2 = c * (h + 160);
        ctx.moveTo(0, h); ctx.lineTo(w, h);
        ctx.lineTo(w, h - edgeY2 + 120); ctx.lineTo(0, h - edgeY2);
      } else {
        ctx.moveTo(0, 0); ctx.lineTo(edge, 0);
        ctx.lineTo(edge - 120, h); ctx.lineTo(0, h);
      }
      ctx.closePath();
      ctx.fill();
    } else if (this.kind === 'iris') {
      var maxR = Math.sqrt(w * w + h * h) / 2;
      var r = maxR * (1 - c);
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.arc(w / 2, h / 2, Math.max(0, r), 0, Math.PI * 2, true);
      ctx.fill('evenodd');
    } else if (this.kind === 'pixel') {
      var cell = 8 + c * 56;
      ctx.globalAlpha = clamp01(c * 1.4);
      for (var x = 0; x < w; x += cell) {
        for (var y = 0; y < h; y += cell) {
          var hash = Math.abs(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1;
          if (hash < c) ctx.fillRect(x, y, cell, cell);
        }
      }
    }
    ctx.restore();
  };

  /* Letterbox bars that slide in for cutscenes. */
  function Letterbox(opts) {
    opts = opts || {};
    this.barH = num(opts.barH, 64);
    this.amount = 0;
    this.target = 0;
    this.speed = num(opts.speed, 2.4);
  }
  Letterbox.prototype.show = function () { this.target = 1; };
  Letterbox.prototype.hide = function () { this.target = 0; };
  Letterbox.prototype.toggle = function () { this.target = this.target ? 0 : 1; };
  Letterbox.prototype.update = function (dt) {
    var step = this.speed * num(dt, 0);
    this.amount = this.target > this.amount
      ? Math.min(this.target, this.amount + step)
      : Math.max(this.target, this.amount - step);
  };
  Letterbox.prototype.draw = function (ctx, w, h) {
    if (!ctx || this.amount <= 0) return;
    var bh = this.barH * ease('easeInOutQuad', this.amount);
    ctx.save();
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, bh);
    ctx.fillRect(0, h - bh, w, bh);
    ctx.restore();
  };

  /* ===================== Menu builders (pause etc.) ==================== */

  function buildPauseMenu(opts) {
    opts = opts || {};
    var items = [
      { id: 'resume', label: '繼續遊戲', icon: '▶️', hint: 'Esc' },
      { id: 'save', label: '儲存遊戲', icon: '💾', disabled: opts.canSave === false },
      { id: 'load', label: '讀取遊戲', icon: '📂', disabled: opts.canLoad === false },
      { id: 'inventory', label: '背包', icon: '🎒' },
      { id: 'quests', label: '任務日誌', icon: '📜', badge: opts.questBadge || null },
      { id: 'map', label: '地圖', icon: '🗺️' },
      { separator: true },
      { id: 'settings', label: '設定', icon: '⚙️' },
      { id: 'help', label: '操作說明', icon: '❓' },
      { separator: true },
      { id: 'title', label: '回到標題畫面', icon: '🏠' },
      { id: 'quit', label: '離開遊戲', icon: '🚪', danger: true }
    ];
    if (opts.extraItems) items = items.concat(opts.extraItems);
    var menu = new Menu({
      x: opts.x, y: opts.y, w: num(opts.w, 340), h: num(opts.h, 520),
      title: opts.title || '暫停', items: items, rowH: num(opts.rowH, 40)
    });
    var handlers = opts.handlers || {};
    menu.onSelect = function (item) {
      if (handlers[item.id]) handlers[item.id](item, menu);
      else if (opts.onSelect) opts.onSelect(item, menu);
    };
    return menu;
  }

  /* Settings model + widget tree: 音量 / 全螢幕 / 按鍵 etc.
     Returns {panel, model, widgets, applyTo(target), loadFrom(source)}. */
  var DEFAULT_SETTINGS = {
    masterVolume: 0.8, musicVolume: 0.7, sfxVolume: 0.9, voiceVolume: 1,
    fullscreen: false, resolution: '1280x720', quality: 'high',
    screenShake: true, damageNumbers: true, subtitles: true,
    textSpeed: 32, invertY: false, mouseSensitivity: 1,
    language: 'zh-TW', colorblind: 'none', reduceFlash: false
  };
  var KEY_BINDINGS = [
    { action: 'up', label: '向上移動', key: 'W' },
    { action: 'down', label: '向下移動', key: 'S' },
    { action: 'left', label: '向左移動', key: 'A' },
    { action: 'right', label: '向右移動', key: 'D' },
    { action: 'confirm', label: '確認 / 互動', key: 'Enter' },
    { action: 'cancel', label: '取消 / 返回', key: 'Escape' },
    { action: 'attack', label: '攻擊', key: 'J' },
    { action: 'dodge', label: '閃避', key: 'K' },
    { action: 'skill', label: '技能', key: 'L' },
    { action: 'inventory', label: '背包', key: 'I' },
    { action: 'map', label: '地圖', key: 'M' },
    { action: 'pause', label: '暫停', key: 'P' }
  ];

  function buildSettingsMenu(opts) {
    opts = opts || {};
    var model = {};
    var src = opts.values || {};
    for (var k in DEFAULT_SETTINGS) {
      model[k] = src[k] !== undefined ? src[k] : DEFAULT_SETTINGS[k];
    }
    var bindings = (opts.bindings || KEY_BINDINGS).map(function (b) {
      return { action: b.action, label: b.label, key: b.key };
    });
    var panel = new Panel({
      x: opts.x, y: opts.y, w: num(opts.w, 560), h: num(opts.h, 620),
      title: '設定', closeButton: true, onClose: opts.onClose || null
    });
    var widgets = {};
    var content = panel.contentRect();
    var y = content.y + 4;
    var rowH = 42;
    function addRow(widget, height) {
      widget.setBounds(rect(content.x, y, content.w, height || rowH));
      panel.addChild(widget);
      y += (height || rowH) + 4;
      return widget;
    }
    function section(label) {
      addRow(new Separator({ label: label }), 24);
    }
    function volumeSlider(id, label) {
      var s = new Slider({
        label: label, min: 0, max: 1, step: 0.05, value: model[id],
        onChange: function (v) { model[id] = v; emit(id, v); }
      });
      widgets[id] = addRow(s);
      return s;
    }
    function toggleRow(id, label) {
      var t = new Toggle({
        label: label, value: !!model[id],
        onChange: function (v) { model[id] = v; emit(id, v); }
      });
      widgets[id] = addRow(t);
      return t;
    }
    function emit(id, value) {
      if (opts.onChange) opts.onChange(id, value, model);
    }

    section('音量');
    volumeSlider('masterVolume', '主音量');
    volumeSlider('musicVolume', '音樂音量');
    volumeSlider('sfxVolume', '音效音量');
    volumeSlider('voiceVolume', '語音音量');

    section('畫面');
    toggleRow('fullscreen', '全螢幕');
    var quality = new RadioGroup({
      label: '畫質', rowH: 28,
      options: [
        { value: 'low', label: '低（效能優先）' },
        { value: 'medium', label: '中' },
        { value: 'high', label: '高' },
        { value: 'ultra', label: '極致' }
      ],
      onChange: function (v) { model.quality = v; emit('quality', v); }
    });
    quality.selectValue(model.quality, true);
    widgets.quality = addRow(quality, 26 + 4 * 28);
    toggleRow('screenShake', '螢幕震動');
    toggleRow('damageNumbers', '顯示傷害數字');
    toggleRow('reduceFlash', '減少閃光效果');

    section('遊戲');
    var textSpeed = new Slider({
      label: '文字速度', min: 8, max: 90, step: 2, value: model.textSpeed,
      format: function (v) { return Math.round(v) + ' 字/秒'; },
      onChange: function (v) { model.textSpeed = v; emit('textSpeed', v); }
    });
    widgets.textSpeed = addRow(textSpeed);
    var sensitivity = new Slider({
      label: '滑鼠靈敏度', min: 0.2, max: 3, step: 0.1, value: model.mouseSensitivity,
      format: function (v) { return v.toFixed(1) + '×'; },
      onChange: function (v) { model.mouseSensitivity = v; emit('mouseSensitivity', v); }
    });
    widgets.mouseSensitivity = addRow(sensitivity);
    toggleRow('subtitles', '顯示字幕');
    toggleRow('invertY', '反轉 Y 軸');

    section('按鍵設定（點選後按下新按鍵）');
    var bindingWidgets = {};
    var rebinding = null;
    bindings.forEach(function (b) {
      var btn = new Button({
        label: b.label + '：' + b.key,
        onActivate: function () {
          rebinding = b;
          btn.label = b.label + '：請按下按鍵…（Esc 取消）';
          if (opts.onRebindStart) opts.onRebindStart(b);
        }
      });
      bindingWidgets[b.action] = addRow(btn, 34);
    });

    var footerY = panel.bounds.y + panel.bounds.h - 58;
    var resetBtn = new Button({
      label: '還原預設值', style: 'ghost',
      onActivate: function () { api.loadFrom(DEFAULT_SETTINGS); }
    });
    resetBtn.setBounds(rect(content.x, footerY, 150, 40));
    panel.addChild(resetBtn);
    var doneBtn = new Button({
      label: '完成', style: 'primary',
      onActivate: function () { if (opts.onDone) opts.onDone(model, bindings); }
    });
    doneBtn.setBounds(rect(content.x + content.w - 150, footerY, 150, 40));
    panel.addChild(doneBtn);
    widgets.reset = resetBtn;
    widgets.done = doneBtn;

    var api = {
      panel: panel,
      model: model,
      bindings: bindings,
      widgets: widgets,
      bindingWidgets: bindingWidgets,
      isRebinding: function () { return !!rebinding; },
      /* Feed raw key events here while rebinding. Returns true if consumed. */
      handleKey: function (ev) {
        if (!rebinding) return false;
        var target = rebinding;
        rebinding = null;
        if (ev.key !== 'Escape') {
          /* clear conflicts: another action with same key becomes unbound */
          bindings.forEach(function (b) {
            if (b !== target && b.key === ev.key) {
              b.key = '（未設定）';
              bindingWidgets[b.action].label = b.label + '：' + b.key;
            }
          });
          target.key = ev.key;
          emit('binding:' + target.action, ev.key);
        }
        bindingWidgets[target.action].label = target.label + '：' + target.key;
        return true;
      },
      bindingFor: function (action) {
        var found = bindings.filter(function (b) { return b.action === action; })[0];
        return found ? found.key : null;
      },
      actionForKey: function (key) {
        var found = bindings.filter(function (b) { return b.key === key; })[0];
        return found ? found.action : null;
      },
      applyTo: function (target) {
        target = target || {};
        for (var key in model) target[key] = model[key];
        target.bindings = bindings.map(function (b) {
          return { action: b.action, label: b.label, key: b.key };
        });
        return target;
      },
      loadFrom: function (source) {
        source = source || {};
        for (var key2 in DEFAULT_SETTINGS) {
          if (source[key2] !== undefined) model[key2] = source[key2];
        }
        ['masterVolume', 'musicVolume', 'sfxVolume', 'voiceVolume',
          'textSpeed', 'mouseSensitivity'].forEach(function (id) {
          if (widgets[id]) widgets[id].setValue(model[id], true);
        });
        ['fullscreen', 'screenShake', 'damageNumbers', 'reduceFlash',
          'subtitles', 'invertY'].forEach(function (id) {
          if (widgets[id]) widgets[id].setValue(!!model[id], true);
        });
        if (widgets.quality) widgets.quality.selectValue(model.quality, true);
        if (source.bindings) {
          source.bindings.forEach(function (sb) {
            bindings.forEach(function (b) {
              if (b.action === sb.action) {
                b.key = sb.key;
                bindingWidgets[b.action].label = b.label + '：' + b.key;
              }
            });
          });
        }
        return model;
      },
      validate: function () {
        var problems = [];
        ['masterVolume', 'musicVolume', 'sfxVolume', 'voiceVolume'].forEach(function (id) {
          if (model[id] < 0 || model[id] > 1) problems.push(id + ' 超出範圍');
        });
        var seen = {};
        bindings.forEach(function (b) {
          if (seen[b.key] && b.key !== '（未設定）') problems.push('按鍵衝突：' + b.key);
          seen[b.key] = true;
        });
        return problems;
      }
    };
    return api;
  }

  /* Save slot picker logic + rendering.
     Slot: {id, empty, title, subtitle, playtime, timestamp, level, location} */
  function SaveSlotPicker(opts) {
    opts = opts || {};
    opts.focusable = opts.focusable !== false;
    Widget.call(this, opts);
    this.mode = opts.mode || 'load'; /* load | save */
    this.slots = (opts.slots || []).map(normalizeSaveSlot);
    this.rowH = num(opts.rowH, 74);
    this.cursor = 0;
    this.onPick = opts.onPick || null;
    this.onDelete = opts.onDelete || null;
    this.confirmOverwrite = opts.confirmOverwrite !== false;
    this._pendingOverwrite = -1;
  }
  function normalizeSaveSlot(s, i) {
    s = s || {};
    return {
      id: s.id != null ? s.id : i,
      empty: s.empty !== false && !s.title,
      title: s.title || '',
      subtitle: s.subtitle || '',
      playtime: num(s.playtime, 0),
      timestamp: s.timestamp || null,
      level: s.level != null ? s.level : null,
      location: s.location || '',
      thumbnail: s.thumbnail || null
    };
  }
  inherit(SaveSlotPicker, Widget);
  SaveSlotPicker.prototype.setSlots = function (slots) {
    this.slots = (slots || []).map(normalizeSaveSlot);
    this.cursor = clamp(this.cursor, 0, Math.max(0, this.slots.length - 1));
    this._pendingOverwrite = -1;
    return this;
  };
  SaveSlotPicker.prototype.current = function () { return this.slots[this.cursor] || null; };
  SaveSlotPicker.prototype.canPick = function (index) {
    var slot = this.slots[index];
    if (!slot) return false;
    if (this.mode === 'load') return !slot.empty;
    return true; /* save: empty or overwrite */
  };
  SaveSlotPicker.prototype.pick = function (index) {
    if (index === undefined) index = this.cursor;
    if (!this.canPick(index)) return 'blocked';
    var slot = this.slots[index];
    if (this.mode === 'save' && !slot.empty && this.confirmOverwrite &&
        this._pendingOverwrite !== index) {
      this._pendingOverwrite = index;
      return 'confirm-overwrite';
    }
    this._pendingOverwrite = -1;
    if (this.onPick) this.onPick(slot, index, this);
    return 'picked';
  };
  SaveSlotPicker.prototype.move = function (dir) {
    if (!this.slots.length) return -1;
    this.cursor = wrapIndex(this.cursor + sign(dir || 1), this.slots.length);
    this._pendingOverwrite = -1;
    return this.cursor;
  };
  SaveSlotPicker.prototype.handleKey = function (ev) {
    switch (ev.key) {
      case 'ArrowDown': case 'ArrowRight': this.move(1); return true;
      case 'ArrowUp': case 'ArrowLeft': this.move(-1); return true;
      case 'Enter': case ' ': this.pick(); return true;
      case 'Delete': case 'Backspace': {
        var slot = this.current();
        if (slot && !slot.empty && this.onDelete) this.onDelete(slot, this.cursor, this);
        return true;
      }
      case 'Escape':
        if (this._pendingOverwrite >= 0) { this._pendingOverwrite = -1; return true; }
        return false;
      default: return false;
    }
  };
  SaveSlotPicker.prototype.slotRect = function (i) {
    var b = this.bounds;
    return rect(b.x, b.y + i * (this.rowH + 8), b.w, this.rowH);
  };
  SaveSlotPicker.prototype.handlePointer = function (ev) {
    if (!this.visible || !this.enabled) return false;
    for (var i = 0; i < this.slots.length; i++) {
      if (rectContains(this.slotRect(i), ev.x, ev.y)) {
        if (ev.type === 'move') { this.cursor = i; return true; }
        if (ev.type === 'down') {
          this.cursor = i;
          this.pick(i);
          return true;
        }
      }
    }
    return false;
  };
  SaveSlotPicker.prototype.draw = function (ctx) {
    if (!ctx || !this.visible) return;
    drawText(ctx, this.mode === 'save' ? '選擇儲存位置' : '選擇要讀取的存檔',
      this.bounds.x + 4, this.bounds.y - 16, { size: 16, bold: true, color: THEME.accent });
    for (var i = 0; i < this.slots.length; i++) {
      var slot = this.slots[i];
      var r = this.slotRect(i);
      var sel = i === this.cursor;
      var pending = this._pendingOverwrite === i;
      fillRound(ctx, r, 10, pending ? 'rgba(239,71,111,0.22)'
        : (sel ? 'rgba(245,185,66,0.16)' : 'rgba(16,22,38,0.9)'));
      strokeRound(ctx, r, 10, pending ? THEME.danger : (sel ? THEME.accent : THEME.panelBorderDim),
        sel || pending ? 2 : 1.2);
      drawText(ctx, '存檔 ' + (i + 1), r.x + 16, r.y + 20, {
        size: 13, bold: true, color: THEME.textDim
      });
      if (slot.empty) {
        drawText(ctx, '— 空的存檔欄位 —', r.x + r.w / 2, r.y + r.h / 2 + 6, {
          size: 15, align: 'center', color: THEME.textFaint
        });
      } else {
        drawText(ctx, slot.thumbnail || '🖼️', r.x + 44, r.y + r.h / 2 + 8, {
          size: 30, align: 'center'
        });
        drawText(ctx, slot.title, r.x + 84, r.y + 30, {
          size: 16, bold: true, maxW: r.w - 220
        });
        var meta = [];
        if (slot.level != null) meta.push('Lv.' + slot.level);
        if (slot.location) meta.push(slot.location);
        if (slot.subtitle) meta.push(slot.subtitle);
        drawText(ctx, meta.join('　'), r.x + 84, r.y + 54, {
          size: 12.5, color: THEME.textDim, maxW: r.w - 220
        });
        drawText(ctx, '遊玩 ' + formatTime(slot.playtime), r.x + r.w - 16, r.y + 30, {
          size: 12.5, mono: true, align: 'right', color: THEME.textDim
        });
        if (slot.timestamp) {
          drawText(ctx, formatTimestamp(slot.timestamp), r.x + r.w - 16, r.y + 54, {
            size: 12, mono: true, align: 'right', color: THEME.textFaint
          });
        }
      }
      if (pending) {
        drawText(ctx, '再按一次確認覆寫！', r.x + r.w / 2, r.y + r.h - 14, {
          size: 13, bold: true, align: 'center', color: THEME.danger
        });
      }
    }
  };
  function formatTimestamp(ts) {
    var d = ts instanceof Date ? ts : new Date(ts);
    if (isNaN(d.getTime())) return String(ts);
    return d.getFullYear() + '/' + pad2(d.getMonth() + 1) + '/' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  /* Confirm dialog (modal). */
  function ConfirmDialog(opts) {
    opts = opts || {};
    Widget.call(this, opts);
    this.title = opts.title || '確認';
    this.message = opts.message || '確定要執行嗎？';
    this.confirmLabel = opts.confirmLabel || '確定';
    this.cancelLabel = opts.cancelLabel || '取消';
    this.danger = !!opts.danger;
    this.onConfirm = opts.onConfirm || null;
    this.onCancel = opts.onCancel || null;
    this.cursor = opts.defaultCancel ? 1 : 0; /* 0 confirm, 1 cancel */
    this.open_ = false;
    this.screenW = num(opts.screenW, 1280);
    this.screenH = num(opts.screenH, 720);
    this._anim = 0;
  }
  inherit(ConfirmDialog, Widget);
  ConfirmDialog.prototype.open = function (message, onConfirm, onCancel) {
    if (message) this.message = message;
    if (onConfirm) this.onConfirm = onConfirm;
    if (onCancel) this.onCancel = onCancel;
    this.open_ = true;
    this.visible = true;
    this._anim = 0;
    return this;
  };
  ConfirmDialog.prototype.close = function () {
    this.open_ = false;
    this.visible = false;
  };
  ConfirmDialog.prototype.isOpen = function () { return this.open_; };
  ConfirmDialog.prototype.confirm = function () {
    if (!this.open_) return false;
    this.close();
    if (this.onConfirm) this.onConfirm(this);
    return true;
  };
  ConfirmDialog.prototype.cancel = function () {
    if (!this.open_) return false;
    this.close();
    if (this.onCancel) this.onCancel(this);
    return true;
  };
  ConfirmDialog.prototype.boxRect = function () {
    var w = Math.min(440, this.screenW - 40);
    var h = 210;
    return rect((this.screenW - w) / 2, (this.screenH - h) / 2, w, h);
  };
  ConfirmDialog.prototype.buttonRects = function () {
    var box = this.boxRect();
    var bw = (box.w - 48) / 2;
    return [
      rect(box.x + 16, box.y + box.h - 62, bw, 44),
      rect(box.x + 32 + bw, box.y + box.h - 62, bw, 44)
    ];
  };
  ConfirmDialog.prototype.handleKey = function (ev) {
    if (!this.open_) return false;
    switch (ev.key) {
      case 'ArrowLeft': case 'ArrowRight': case 'Tab':
        this.cursor = this.cursor === 0 ? 1 : 0;
        return true;
      case 'Enter': case ' ':
        if (this.cursor === 0) this.confirm(); else this.cancel();
        return true;
      case 'Escape': this.cancel(); return true;
      case 'y': case 'Y': this.confirm(); return true;
      case 'n': case 'N': this.cancel(); return true;
      default: return true; /* modal: swallow everything */
    }
  };
  ConfirmDialog.prototype.handlePointer = function (ev) {
    if (!this.open_) return false;
    var rects = this.buttonRects();
    if (ev.type === 'move') {
      for (var i = 0; i < 2; i++) if (rectContains(rects[i], ev.x, ev.y)) this.cursor = i;
      return true;
    }
    if (ev.type === 'down') {
      if (rectContains(rects[0], ev.x, ev.y)) { this.confirm(); return true; }
      if (rectContains(rects[1], ev.x, ev.y)) { this.cancel(); return true; }
      return true; /* modal backdrop swallows clicks */
    }
    return true;
  };
  ConfirmDialog.prototype.update = function (dt) {
    Widget.prototype.update.call(this, dt);
    if (this.open_ && this._anim < 1) this._anim = Math.min(1, this._anim + num(dt, 0) * 6);
  };
  ConfirmDialog.prototype.draw = function (ctx) {
    if (!ctx || !this.open_) return;
    ctx.save();
    ctx.fillStyle = 'rgba(4,6,12,0.62)';
    ctx.fillRect(0, 0, this.screenW, this.screenH);
    var box = this.boxRect();
    var scale = 0.92 + 0.08 * ease('easeOutBack', this._anim);
    ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
    ctx.scale(scale, scale);
    ctx.translate(-(box.x + box.w / 2), -(box.y + box.h / 2));
    drawPanelFrame(ctx, box, { radius: 14, title: (this.danger ? '⚠️ ' : '') + this.title });
    var lines = wrapText(ctx, this.message, box.w - 40, 15.5);
    for (var i = 0; i < Math.min(lines.length, 4); i++) {
      drawText(ctx, lines[i], box.x + box.w / 2, box.y + 74 + i * 24, {
        size: 15.5, align: 'center'
      });
    }
    var rects = this.buttonRects();
    var labels = [this.confirmLabel, this.cancelLabel];
    for (var j = 0; j < 2; j++) {
      var r = rects[j], sel = this.cursor === j;
      fillRound(ctx, r, 9, j === 0
        ? (this.danger ? 'rgba(180,36,66,0.95)' : 'rgba(185,126,20,0.95)')
        : 'rgba(52,66,98,0.95)');
      strokeRound(ctx, r, 9, sel ? THEME.focusRing : THEME.panelBorder, sel ? 2.2 : 1.2);
      drawText(ctx, labels[j], r.x + r.w / 2, r.y + r.h / 2, {
        size: 15, bold: sel, align: 'center', shadow: true
      });
    }
    ctx.restore();
  };

  /* ============================ UI manager ============================= */
  /* Root container: dispatch pointer/key, focus, tooltip, toasts, modal. */

  function UIManager(opts) {
    opts = opts || {};
    this.root = new Widget({ x: 0, y: 0, w: num(opts.w, 1280), h: num(opts.h, 720) });
    this.focus = new FocusManager(this.root);
    this.tooltip = new Tooltip({ screenW: this.root.bounds.w, screenH: this.root.bounds.h });
    this.toasts = new ToastQueue({ x: 0, y: 0, w: this.root.bounds.w, h: this.root.bounds.h });
    this.modal = null;
    this.time = 0;
  }
  UIManager.prototype.add = function (widget) { return this.root.addChild(widget); };
  UIManager.prototype.remove = function (widget) { return this.root.removeChild(widget); };
  UIManager.prototype.resize = function (w, h) {
    this.root.setBounds(0, 0, w, h);
    this.tooltip.screenW = w;
    this.tooltip.screenH = h;
    this.toasts.setBounds(0, 0, w, h);
    if (this.modal && this.modal.screenW !== undefined) {
      this.modal.screenW = w;
      this.modal.screenH = h;
    }
  };
  UIManager.prototype.openModal = function (widget) {
    this.modal = widget;
    if (widget && widget.open) widget.open();
    return widget;
  };
  UIManager.prototype.closeModal = function () {
    if (this.modal && this.modal.close) this.modal.close();
    this.modal = null;
  };
  UIManager.prototype.handlePointer = function (ev) {
    if (this.modal && this.modal.isOpen && this.modal.isOpen()) {
      return this.modal.handlePointer(ev);
    }
    var handled = this.root.handlePointer(ev);
    if (ev.type === 'move') {
      var hit = this.root.hitTest(ev.x, ev.y);
      if (hit && hit.tooltip) this.tooltip.show(hit.tooltip, ev.x, ev.y);
      else this.tooltip.hide();
      this.tooltip.moveTo(ev.x, ev.y);
    }
    if (ev.type === 'down') {
      var target = this.root.hitTest(ev.x, ev.y);
      if (target && target.focusable && target.enabled) this.focus.focus(target);
    }
    return handled;
  };
  UIManager.prototype.handleKey = function (ev) {
    if (this.modal && this.modal.isOpen && this.modal.isOpen()) {
      return this.modal.handleKey(ev);
    }
    var current = this.focus.current;
    /* focused widget gets first chance for arrows it consumes
       (sliders/menus), otherwise directional focus navigation */
    if (current && current.handleKey(ev)) return true;
    if (this.focus.handleKey(ev)) return true;
    return false;
  };
  UIManager.prototype.update = function (dt) {
    this.time += num(dt, 0);
    this.root.update(dt);
    this.tooltip.update(dt);
    this.toasts.update(dt);
    if (this.modal && this.modal.update) this.modal.update(dt);
  };
  UIManager.prototype.draw = function (ctx) {
    if (!ctx) return;
    this.root.draw(ctx);
    this.toasts.draw(ctx);
    this.tooltip.draw(ctx);
    if (this.modal && this.modal.draw) this.modal.draw(ctx);
  };

  /* ============================== exports ============================== */

  E.ui = {
    THEME: THEME,
    EASING: EASING,
    ease: ease,
    clamp: clamp,
    clamp01: clamp01,
    lerp: lerp,
    wrapIndex: wrapIndex,
    formatTime: formatTime,
    formatNumber: formatNumber,
    formatCompact: formatCompact,
    formatTimestamp: formatTimestamp,
    rarityColor: rarityColor,
    rarityLabel: rarityLabel,
    statLabel: statLabel,
    rect: rect,
    rectContains: rectContains,
    rectCenter: rectCenter,
    rectInflate: rectInflate,
    rectInset: rectInset,
    rectIntersect: rectIntersect,
    rectsOverlap: rectsOverlap,
    rectClampInside: rectClampInside,
    anchorRect: anchorRect,
    stackLayout: stackLayout,
    gridLayout: gridLayout,
    rowLayout: rowLayout,
    columnLayout: columnLayout,
    distribute: distribute,
    measureText: measureText,
    truncateText: truncateText,
    wrapText: wrapText,
    drawText: drawText,
    drawPanelFrame: drawPanelFrame,
    drawNineSlice: drawNineSlice,
    drawFocusRing: drawFocusRing,
    drawKeyHint: drawKeyHint,
    roundRectPath: roundRectPath,
    fillRound: fillRound,
    strokeRound: strokeRound,
    scrollbarMath: scrollbarMath,
    scrollFromThumbY: scrollFromThumbY,
    drawScrollbar: drawScrollbar,
    Widget: Widget,
    FocusManager: FocusManager,
    Label: Label,
    Button: Button,
    Toggle: Toggle,
    Checkbox: Checkbox,
    RadioGroup: RadioGroup,
    Slider: Slider,
    Stepper: Stepper,
    Tabs: Tabs,
    Menu: Menu,
    ListMenu: ListMenu,
    ScrollList: ScrollList,
    Panel: Panel,
    Separator: Separator,
    Bar: Bar,
    healthBar: healthBar,
    manaBar: manaBar,
    staminaBar: staminaBar,
    xpBar: xpBar,
    BossBar: BossBar,
    Minimap: Minimap,
    Compass: Compass,
    cardinalLabel: cardinalLabel,
    normalizeDegrees: normalizeDegrees,
    angleDeltaDeg: angleDeltaDeg,
    ObjectiveTracker: ObjectiveTracker,
    Hotbar: Hotbar,
    BuffRow: BuffRow,
    DialogueBox: DialogueBox,
    typewriterSchedule: typewriterSchedule,
    typewriterVisibleCount: typewriterVisibleCount,
    formatBacklog: formatBacklog,
    InventoryGrid: InventoryGrid,
    Equipment: Equipment,
    EQUIP_SLOTS: EQUIP_SLOTS,
    ITEM_TYPES: ITEM_TYPES,
    itemTooltipData: itemTooltipData,
    drawItemIcon: drawItemIcon,
    canStack: canStack,
    Tooltip: Tooltip,
    ToastQueue: ToastQueue,
    TOAST_KINDS: TOAST_KINDS,
    DamageNumbers: DamageNumbers,
    DamageAggregator: DamageAggregator,
    DAMAGE_KINDS: DAMAGE_KINDS,
    Transition: Transition,
    Letterbox: Letterbox,
    buildPauseMenu: buildPauseMenu,
    buildSettingsMenu: buildSettingsMenu,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    KEY_BINDINGS: KEY_BINDINGS,
    SaveSlotPicker: SaveSlotPicker,
    ConfirmDialog: ConfirmDialog,
    UIManager: UIManager
  };
})();
