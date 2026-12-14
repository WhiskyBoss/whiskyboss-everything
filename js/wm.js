var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';

  var TASKBAR_H = 48;
  var MIN_W = 320;
  var MIN_H = 220;
  var MOBILE_BP = 720;
  var SNAP_EDGE = 6;
  var ANIM_MS = 180;

  var wins = [];
  var nextId = 1;
  var zTop = 100;
  var focusedWin = null;
  var containerOverride = null;
  var snapPreviewEl = null;
  var resizeBound = false;
  var wasMobile = false;

  function emit(name, win) {
    if (KOS.bus && typeof KOS.bus.emit === 'function') {
      try { KOS.bus.emit(name, win); } catch (e) { /* 訂閱者錯誤不影響視窗管理 */ }
    }
  }

  function resolveContainer() {
    if (containerOverride && containerOverride.nodeType === 1) return containerOverride;
    if (typeof document === 'undefined') return null;
    return document.getElementById('kos-windows') || document.body;
  }

  function viewport() {
    var w = 1024, h = 768;
    if (typeof window !== 'undefined') {
      w = window.innerWidth || w;
      h = window.innerHeight || h;
    }
    return { w: w, h: h };
  }

  // 可用工作區：扣除底部工作列；若容器本身已扣除（高度明顯小於視窗），則以容器為準。
  function workArea() {
    var vp = viewport();
    var c = resolveContainer();
    var w = vp.w, h = vp.h - TASKBAR_H;
    if (c && c.clientWidth > 0) w = Math.min(c.clientWidth, vp.w) || w;
    if (c && c.clientHeight > 0 && c.clientHeight <= vp.h - 40) h = c.clientHeight;
    return { w: Math.max(200, w), h: Math.max(160, h), vw: vp.w, vh: vp.h };
  }

  function isMobile() {
    return viewport().w < MOBILE_BP;
  }

  function clampNum(v, lo, hi) {
    if (hi < lo) hi = lo;
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function getRect(win) {
    var el = win.el;
    return {
      x: parseFloat(el.style.left) || 0,
      y: parseFloat(el.style.top) || 0,
      w: parseFloat(el.style.width) || el.offsetWidth || MIN_W,
      h: parseFloat(el.style.height) || el.offsetHeight || MIN_H
    };
  }

  function setRect(win, r) {
    var el = win.el;
    el.style.left = Math.round(r.x) + 'px';
    el.style.top = Math.round(r.y) + 'px';
    el.style.width = Math.round(r.w) + 'px';
    el.style.height = Math.round(r.h) + 'px';
  }

  // 夾住位置，確保標題列永遠抓得到
  function clampRect(r) {
    var area = workArea();
    r.w = clampNum(r.w, Math.min(MIN_W, area.w), Math.max(MIN_W, area.w));
    r.h = clampNum(r.h, Math.min(MIN_H, area.h), Math.max(MIN_H, area.h));
    r.x = clampNum(r.x, -(r.w - 96), Math.max(0, area.w - 96));
    r.y = clampNum(r.y, 0, Math.max(0, area.h - 36));
    return r;
  }

  function fireResize(win) {
    var r = getRect(win);
    win._resizeCbs.slice().forEach(function (fn) {
      try { fn(r, win); } catch (e) { /* 忽略 app 回呼錯誤 */ }
    });
  }

  function animate(win, fn) {
    var el = win.el;
    el.classList.add('kos-animating');
    el.style.transition = 'left ' + ANIM_MS + 'ms ease, top ' + ANIM_MS + 'ms ease, ' +
      'width ' + ANIM_MS + 'ms ease, height ' + ANIM_MS + 'ms ease, ' +
      'transform ' + ANIM_MS + 'ms ease, opacity ' + ANIM_MS + 'ms ease';
    if (fn) fn();
    if (win._animTimer) clearTimeout(win._animTimer);
    win._animTimer = setTimeout(function () {
      el.classList.remove('kos-animating');
      el.style.transition = '';
      win._animTimer = null;
    }, ANIM_MS + 20);
  }

  function topmostVisible(except) {
    var best = null;
    wins.forEach(function (w) {
      if (w === except || w._minimized || w._closed) return;
      if (!best || w._z > best._z) best = w;
    });
    return best;
  }

  function setFocused(win) {
    var changed = focusedWin !== win;
    focusedWin = win;
    wins.forEach(function (w) {
      w.el.classList.toggle('focused', w === win);
    });
    if (win && changed) emit('wm:focus', win);
    if (!win && changed) emit('wm:focus', null);
  }

  function focusWindow(win) {
    if (!win || win._closed) return win;
    if (win._minimized) {
      restoreWindow(win);
      return win;
    }
    win._z = ++zTop;
    win.el.style.zIndex = String(win._z);
    setFocused(win);
    return win;
  }

  function applyMaximizedRect(win) {
    var area = workArea();
    setRect(win, { x: 0, y: 0, w: area.w, h: area.h });
  }

  function applySnappedRect(win, side) {
    var area = workArea();
    var half = Math.floor(area.w / 2);
    if (side === 'left') setRect(win, { x: 0, y: 0, w: half, h: area.h });
    else setRect(win, { x: area.w - half, y: 0, w: half, h: area.h });
  }

  function applyMobileRect(win) {
    var area = workArea();
    setRect(win, { x: 0, y: 0, w: area.w, h: area.h });
  }

  function maximizeWindow(win) {
    if (win._closed || isMobile()) return;
    if (win._minimized) unminimize(win, false);
    if (!win._maximized) {
      if (!win._snapped) win._prevRect = getRect(win);
      win._maximized = true;
      win._snapped = null;
      animate(win, function () { applyMaximizedRect(win); });
      updateMaxButton(win);
      fireResize(win);
    }
    focusWindow(win);
  }

  function restoreWindow(win) {
    if (win._closed) return;
    if (win._minimized) {
      unminimize(win, true);
      focusWindow(win);
      emit('wm:restore', win);
      return;
    }
    if (isMobile()) { focusWindow(win); return; }
    if (win._maximized || win._snapped) {
      var prev = win._prevRect || defaultRect(win);
      win._maximized = false;
      win._snapped = null;
      animate(win, function () { setRect(win, clampRect({ x: prev.x, y: prev.y, w: prev.w, h: prev.h })); });
      updateMaxButton(win);
      fireResize(win);
      emit('wm:restore', win);
    }
    focusWindow(win);
  }

  function unminimize(win, withAnim) {
    win._minimized = false;
    win.el.style.display = '';
    win.el.style.pointerEvents = '';
    win.el.removeAttribute('aria-hidden');
    if (withAnim) {
      animate(win, function () {
        win.el.style.transform = '';
        win.el.style.opacity = '';
      });
    } else {
      win.el.style.transform = '';
      win.el.style.opacity = '';
    }
    if (isMobile()) applyMobileRect(win);
    else if (win._maximized) applyMaximizedRect(win);
    else if (win._snapped) applySnappedRect(win, win._snapped);
  }

  function minimizeWindow(win) {
    if (win._closed || win._minimized) return;
    win._minimized = true;
    win.el.setAttribute('aria-hidden', 'true');
    win.el.style.pointerEvents = 'none';
    // 向底部工作列縮小淡出，動畫結束後才真正隱藏
    animate(win, function () {
      win.el.style.transform = 'translateY(48vh) scale(0.6)';
      win.el.style.opacity = '0';
    });
    if (win._minTimer) clearTimeout(win._minTimer);
    win._minTimer = setTimeout(function () {
      if (win._minimized && !win._closed) win.el.style.display = 'none';
      win._minTimer = null;
    }, ANIM_MS);
    emit('wm:minimize', win);
    if (focusedWin === win) {
      var next = topmostVisible(win);
      if (next) focusWindow(next);
      else setFocused(null);
    }
  }

  function updateMaxButton(win) {
    if (!win._maxBtn) return;
    var maxed = win._maximized;
    win._maxBtn.textContent = maxed ? '❐' : '▢';
    win._maxBtn.title = maxed ? '還原' : '最大化';
    win._maxBtn.setAttribute('aria-label', maxed ? '還原' : '最大化');
    win.el.classList.toggle('maximized', !!maxed);
    win.el.classList.toggle('snapped', !!win._snapped);
  }

  function defaultRect(win) {
    var area = workArea();
    var w = Math.min(win._reqW || 760, area.w);
    var h = Math.min(win._reqH || 520, area.h);
    return {
      x: Math.max(0, Math.round((area.w - w) / 2)),
      y: Math.max(0, Math.round((area.h - h) / 2)),
      w: w, h: h
    };
  }

  function closeWindow(win) {
    if (win._closed) return false;
    // onClose 回呼可否決關閉（回傳 false），例如編輯器未存檔檢查
    for (var i = 0; i < win._closeCbs.length; i++) {
      var verdict;
      try { verdict = win._closeCbs[i](win); } catch (e) { verdict = undefined; }
      if (verdict === false) return false;
    }
    win._closed = true;
    if (win._animTimer) clearTimeout(win._animTimer);
    if (win._minTimer) clearTimeout(win._minTimer);
    var idx = wins.indexOf(win);
    if (idx >= 0) wins.splice(idx, 1);
    if (win.el.parentNode) win.el.parentNode.removeChild(win.el);
    var wasFocused = focusedWin === win;
    if (wasFocused) focusedWin = null;
    emit('wm:close', win);
    if (wasFocused) {
      var next = topmostVisible(null);
      if (next) focusWindow(next);
      else setFocused(null);
    }
    return true;
  }

  function hideSnapPreview() {
    if (snapPreviewEl) snapPreviewEl.style.display = 'none';
  }

  function showSnapPreview(side) {
    var container = resolveContainer();
    if (!container) return;
    if (!snapPreviewEl || snapPreviewEl.parentNode !== container) {
      snapPreviewEl = document.createElement('div');
      snapPreviewEl.className = 'kos-snap-preview';
      snapPreviewEl.style.position = 'absolute';
      snapPreviewEl.style.pointerEvents = 'none';
      snapPreviewEl.style.zIndex = '9990';
      snapPreviewEl.style.boxSizing = 'border-box';
      container.appendChild(snapPreviewEl);
    }
    var area = workArea();
    var half = Math.floor(area.w / 2);
    var r;
    if (side === 'left') r = { x: 0, y: 0, w: half, h: area.h };
    else if (side === 'right') r = { x: area.w - half, y: 0, w: half, h: area.h };
    else r = { x: 0, y: 0, w: area.w, h: area.h }; // top = 最大化
    snapPreviewEl.style.display = 'block';
    snapPreviewEl.style.left = r.x + 'px';
    snapPreviewEl.style.top = r.y + 'px';
    snapPreviewEl.style.width = r.w + 'px';
    snapPreviewEl.style.height = r.h + 'px';
  }

  function snapSideForPointer(clientX, clientY) {
    var vp = viewport();
    if (clientY <= SNAP_EDGE) return 'top';
    if (clientX <= SNAP_EDGE) return 'left';
    if (clientX >= vp.w - SNAP_EDGE) return 'right';
    return null;
  }

  // ---------- 拖曳 ----------
  function startDrag(win, e) {
    if (isMobile() || win._minimized) return;
    if (e.button !== undefined && e.button !== 0) return;
    var container = resolveContainer();
    var cRect = container && container.getBoundingClientRect
      ? container.getBoundingClientRect() : { left: 0, top: 0 };
    var startX = e.clientX, startY = e.clientY;
    var startRect = getRect(win);
    var wasMaxOrSnap = win._maximized || !!win._snapped;
    var prevRect = win._prevRect;
    var dragging = false;
    var snapSide = null;
    var titlebar = win._titlebar;
    try { titlebar.setPointerCapture(e.pointerId); } catch (err) { /* 舊瀏覽器忽略 */ }

    function onMove(ev) {
      var dx = ev.clientX - startX;
      var dy = ev.clientY - startY;
      if (!dragging) {
        if (Math.abs(dx) + Math.abs(dy) < 4) return;
        dragging = true;
        win.el.classList.add('dragging');
        if (wasMaxOrSnap) {
          // 從最大化/吸附狀態拖出：還原原尺寸，依游標在標題列的比例定位
          var area = workArea();
          var ratio = clampNum((startX - cRect.left - startRect.x) / Math.max(1, startRect.w), 0.1, 0.9);
          var rw = prevRect ? prevRect.w : Math.min(win._reqW || 760, area.w);
          var rh = prevRect ? prevRect.h : Math.min(win._reqH || 520, area.h);
          win._maximized = false;
          win._snapped = null;
          updateMaxButton(win);
          startRect = {
            x: (ev.clientX - cRect.left) - rw * ratio,
            y: Math.max(0, ev.clientY - cRect.top - 18),
            w: rw, h: rh
          };
          startX = ev.clientX;
          startY = ev.clientY;
          dx = 0; dy = 0;
          setRect(win, clampRect({ x: startRect.x, y: startRect.y, w: rw, h: rh }));
          fireResize(win);
        }
      }
      var r = {
        x: startRect.x + dx,
        y: startRect.y + dy,
        w: startRect.w,
        h: startRect.h
      };
      r = clampRect(r);
      // 拖曳時不允許標題列跑到工作列下方
      var area2 = workArea();
      r.y = clampNum(r.y, 0, Math.max(0, area2.h - 36));
      setRect(win, r);
      snapSide = snapSideForPointer(ev.clientX, ev.clientY);
      if (snapSide) showSnapPreview(snapSide);
      else hideSnapPreview();
    }

    function onUp(ev) {
      titlebar.removeEventListener('pointermove', onMove);
      titlebar.removeEventListener('pointerup', onUp);
      titlebar.removeEventListener('pointercancel', onUp);
      win.el.classList.remove('dragging');
      hideSnapPreview();
      if (!dragging) return;
      if (snapSide === 'top') {
        win._prevRect = { x: startRect.x, y: Math.max(0, startRect.y), w: startRect.w, h: startRect.h };
        win._maximized = true;
        win._snapped = null;
        animate(win, function () { applyMaximizedRect(win); });
        updateMaxButton(win);
        fireResize(win);
      } else if (snapSide === 'left' || snapSide === 'right') {
        if (!wasMaxOrSnap) {
          win._prevRect = { x: startRect.x, y: startRect.y, w: startRect.w, h: startRect.h };
        }
        win._snapped = snapSide;
        win._maximized = false;
        animate(win, function () { applySnappedRect(win, snapSide); });
        updateMaxButton(win);
        fireResize(win);
      } else {
        var r = clampRect(getRect(win));
        setRect(win, r);
      }
      focusWindow(win);
    }

    titlebar.addEventListener('pointermove', onMove);
    titlebar.addEventListener('pointerup', onUp);
    titlebar.addEventListener('pointercancel', onUp);
  }

  // ---------- 縮放（8 向） ----------
  var HANDLE_DEFS = [
    { dir: 'n', cursor: 'ns-resize', style: 'left:10px;right:10px;top:-4px;height:8px;' },
    { dir: 's', cursor: 'ns-resize', style: 'left:10px;right:10px;bottom:-4px;height:8px;' },
    { dir: 'e', cursor: 'ew-resize', style: 'top:10px;bottom:10px;right:-4px;width:8px;' },
    { dir: 'w', cursor: 'ew-resize', style: 'top:10px;bottom:10px;left:-4px;width:8px;' },
    { dir: 'ne', cursor: 'nesw-resize', style: 'top:-5px;right:-5px;width:12px;height:12px;' },
    { dir: 'nw', cursor: 'nwse-resize', style: 'top:-5px;left:-5px;width:12px;height:12px;' },
    { dir: 'se', cursor: 'nwse-resize', style: 'bottom:-5px;right:-5px;width:12px;height:12px;' },
    { dir: 'sw', cursor: 'nesw-resize', style: 'bottom:-5px;left:-5px;width:12px;height:12px;' }
  ];

  function startResize(win, dir, e) {
    if (isMobile() || win._maximized || win._minimized) return;
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    focusWindow(win);
    var handle = e.currentTarget;
    try { handle.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    var startX = e.clientX, startY = e.clientY;
    var start = getRect(win);
    var area = workArea();
    // 手動縮放後解除吸附狀態（尺寸已改變）
    win._snapped = null;
    updateMaxButton(win);
    win.el.classList.add('resizing');

    function onMove(ev) {
      var dx = ev.clientX - startX;
      var dy = ev.clientY - startY;
      var r = { x: start.x, y: start.y, w: start.w, h: start.h };
      if (dir.indexOf('e') >= 0) r.w = start.w + dx;
      if (dir.indexOf('s') >= 0) r.h = start.h + dy;
      if (dir.indexOf('w') >= 0) { r.x = start.x + dx; r.w = start.w - dx; }
      if (dir.indexOf('n') >= 0) { r.y = start.y + dy; r.h = start.h - dy; }
      // 最小尺寸：從西/北縮放時要固定對邊
      if (r.w < MIN_W) {
        if (dir.indexOf('w') >= 0) r.x -= (MIN_W - r.w);
        r.w = MIN_W;
      }
      if (r.h < MIN_H) {
        if (dir.indexOf('n') >= 0) r.y -= (MIN_H - r.h);
        r.h = MIN_H;
      }
      // 不超出工作區（右/下邊）
      if (r.x + r.w > area.w) r.w = Math.max(MIN_W, area.w - r.x);
      if (r.y + r.h > area.h) r.h = Math.max(MIN_H, area.h - r.y);
      if (r.x < -(r.w - 96)) r.x = -(r.w - 96);
      if (r.y < 0) { r.h += r.y; r.y = 0; if (r.h < MIN_H) r.h = MIN_H; }
      setRect(win, r);
      fireResize(win);
    }
    function onUp() {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
      win.el.classList.remove('resizing');
      setRect(win, clampRect(getRect(win)));
      fireResize(win);
    }
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  }

  // ---------- 視窗建立 ----------
  function makeTitleButton(cls, label, title) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = label;
    b.title = title;
    b.setAttribute('aria-label', title);
    return b;
  }

  function createWindow(opts) {
    opts = opts || {};
    var container = resolveContainer();
    if (!container) throw new Error('KOS.wm: 找不到視窗容器（document 尚未就緒）');
    var area = workArea();
    var reqW = opts.width || 760;
    var reqH = opts.height || 520;

    var el = document.createElement('div');
    el.className = 'kos-window';
    el.tabIndex = -1;
    el.setAttribute('role', 'dialog');
    el.style.position = 'absolute';
    el.style.boxSizing = 'border-box';
    el.style.display = 'flex';
    el.style.flexDirection = 'column';
    el.style.outline = 'none';

    var titlebar = document.createElement('div');
    titlebar.className = 'kos-titlebar';
    titlebar.style.flex = '0 0 auto';
    titlebar.style.display = 'flex';
    titlebar.style.alignItems = 'center';
    titlebar.style.userSelect = 'none';
    titlebar.style.touchAction = 'none';

    var iconEl = document.createElement('span');
    iconEl.className = 'kos-title-icon';
    iconEl.textContent = opts.icon || '🪟';

    var titleEl = document.createElement('span');
    titleEl.className = 'kos-title-text';
    titleEl.textContent = opts.title || '未命名視窗';
    titleEl.style.flex = '1 1 auto';
    titleEl.style.overflow = 'hidden';
    titleEl.style.textOverflow = 'ellipsis';
    titleEl.style.whiteSpace = 'nowrap';

    var btns = document.createElement('div');
    btns.className = 'kos-title-btns';
    btns.style.display = 'flex';
    btns.style.flex = '0 0 auto';

    var btnMin = makeTitleButton('kos-btn-min', '─', '最小化');
    var btnMax = makeTitleButton('kos-btn-max', '▢', '最大化');
    var btnClose = makeTitleButton('kos-btn-close', '✕', '關閉');
    btns.appendChild(btnMin);
    btns.appendChild(btnMax);
    btns.appendChild(btnClose);

    titlebar.appendChild(iconEl);
    titlebar.appendChild(titleEl);
    titlebar.appendChild(btns);

    var body = document.createElement('div');
    body.className = 'kos-window-body';
    body.style.flex = '1 1 auto';
    body.style.minHeight = '0';
    body.style.position = 'relative';
    body.style.overflow = 'auto';

    el.appendChild(titlebar);
    el.appendChild(body);

    var win = {
      id: nextId++,
      appId: opts.appId || null,
      el: el,
      body: body,
      titleEl: titleEl,
      iconEl: iconEl,
      _titlebar: titlebar,
      _maxBtn: btnMax,
      _reqW: reqW,
      _reqH: reqH,
      _z: 0,
      _closed: false,
      _minimized: false,
      _maximized: false,
      _snapped: null,
      _prevRect: null,
      _closeCbs: [],
      _resizeCbs: [],
      _animTimer: null,
      _minTimer: null
    };
    el.dataset.winId = String(win.id);
    if (win.appId) el.dataset.appId = String(win.appId);
    el.setAttribute('aria-label', opts.title || '視窗');

    win.setTitle = function (t) {
      titleEl.textContent = t == null ? '' : String(t);
      el.setAttribute('aria-label', titleEl.textContent);
    };
    win.setIcon = function (i) { iconEl.textContent = i || '🪟'; };
    win.focus = function () { return focusWindow(win); };
    win.close = function () { return closeWindow(win); };
    win.minimize = function () { minimizeWindow(win); };
    win.maximize = function () { maximizeWindow(win); };
    win.restore = function () { restoreWindow(win); };
    win.toggleMaximize = function () {
      if (win._maximized || win._snapped) restoreWindow(win);
      else maximizeWindow(win);
    };
    win.onClose = function (fn) {
      if (typeof fn === 'function') win._closeCbs.push(fn);
      return win;
    };
    win.onResize = function (fn) {
      if (typeof fn === 'function') win._resizeCbs.push(fn);
      return win;
    };
    win.isMaximized = function () { return !!win._maximized; };
    win.isMinimized = function () { return !!win._minimized; };
    win.isSnapped = function () { return win._snapped; };
    win.rect = function () { return getRect(win); };

    // 8 向縮放把手
    HANDLE_DEFS.forEach(function (def) {
      var h = document.createElement('div');
      h.className = 'kos-resize-handle';
      h.dataset.dir = def.dir;
      h.style.cssText = 'position:absolute;z-index:20;touch-action:none;cursor:' +
        def.cursor + ';' + def.style;
      h.addEventListener('pointerdown', function (e) { startResize(win, def.dir, e); });
      el.appendChild(h);
    });

    // 事件綁定
    el.addEventListener('pointerdown', function () { focusWindow(win); }, true);
    titlebar.addEventListener('pointerdown', function (e) {
      if (e.target.closest && e.target.closest('.kos-title-btns')) return;
      focusWindow(win);
      startDrag(win, e);
    });
    titlebar.addEventListener('dblclick', function (e) {
      if (e.target.closest && e.target.closest('.kos-title-btns')) return;
      if (!isMobile()) win.toggleMaximize();
    });
    btnMin.addEventListener('click', function (e) { e.stopPropagation(); minimizeWindow(win); });
    btnMax.addEventListener('click', function (e) {
      e.stopPropagation();
      if (!isMobile()) win.toggleMaximize();
    });
    btnClose.addEventListener('click', function (e) { e.stopPropagation(); closeWindow(win); });
    [btnMin, btnMax, btnClose].forEach(function (b) {
      b.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    });
    titlebar.addEventListener('contextmenu', function (e) {
      if (KOS.ui && typeof KOS.ui.menu === 'function') {
        e.preventDefault();
        focusWindow(win);
        KOS.ui.menu(e.clientX, e.clientY, [
          { label: '還原', icon: '❐', disabled: !(win._maximized || win._snapped || win._minimized),
            onClick: function () { restoreWindow(win); } },
          { label: '最小化', icon: '─', onClick: function () { minimizeWindow(win); } },
          { label: win._maximized ? '還原大小' : '最大化', icon: '▢', disabled: isMobile(),
            onClick: function () { win.toggleMaximize(); } },
          { sep: true },
          { label: '靠左半屏', icon: '◧', disabled: isMobile(), onClick: function () { snapWindow(win, 'left'); } },
          { label: '靠右半屏', icon: '◨', disabled: isMobile(), onClick: function () { snapWindow(win, 'right'); } },
          { sep: true },
          { label: '關閉', icon: '✕', danger: true, shortcut: 'Alt+F4', onClick: function () { closeWindow(win); } }
        ]);
      }
    });

    // 初始位置：指定座標優先，否則置中 + 階梯偏移
    var w = clampNum(reqW, Math.min(MIN_W, area.w), Math.max(MIN_W, area.w));
    var h = clampNum(reqH, Math.min(MIN_H, area.h), Math.max(MIN_H, area.h));
    var cascade = (wins.length % 8) * 28;
    var x = (typeof opts.x === 'number') ? opts.x
      : Math.max(0, Math.round((area.w - w) / 2)) + cascade - 56;
    var y = (typeof opts.y === 'number') ? opts.y
      : Math.max(0, Math.round((area.h - h) / 2)) + cascade - 56;
    var rect = clampRect({ x: x, y: y, w: w, h: h });
    win._prevRect = { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
    setRect(win, rect);

    wins.push(win);
    container.appendChild(el);
    bindViewportResize();

    if (isMobile()) {
      win._mobile = true;
      applyMobileRect(win);
      el.classList.add('mobile');
    }

    // 開啟動畫：輕微放大淡入
    el.style.opacity = '0';
    el.style.transform = 'scale(0.97)';
    animate(win, function () {
      el.style.opacity = '';
      el.style.transform = '';
    });

    emit('wm:open', win);
    focusWindow(win);
    try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} }
    return win;
  }

  function snapWindow(win, side) {
    if (win._closed || isMobile()) return;
    if (win._minimized) unminimize(win, false);
    if (!win._snapped && !win._maximized) win._prevRect = getRect(win);
    win._snapped = side;
    win._maximized = false;
    animate(win, function () { applySnappedRect(win, side); });
    updateMaxButton(win);
    fireResize(win);
    focusWindow(win);
  }

  // ---------- 視窗尺寸變化 / 行動模式切換 ----------
  function onViewportResize() {
    var mobile = isMobile();
    var area = workArea();
    wins.forEach(function (win) {
      if (win._closed) return;
      if (mobile) {
        if (!win._mobile) {
          win._mobile = true;
          if (!win._maximized && !win._snapped) win._prevRect = getRect(win);
          win.el.classList.add('mobile');
        }
        if (!win._minimized) applyMobileRect(win);
      } else {
        if (win._mobile) {
          win._mobile = false;
          win.el.classList.remove('mobile');
          if (!win._minimized) {
            if (win._maximized) applyMaximizedRect(win);
            else if (win._snapped) applySnappedRect(win, win._snapped);
            else {
              var prev = win._prevRect || defaultRect(win);
              setRect(win, clampRect({ x: prev.x, y: prev.y, w: prev.w, h: prev.h }));
            }
          }
        } else if (!win._minimized) {
          if (win._maximized) applyMaximizedRect(win);
          else if (win._snapped) applySnappedRect(win, win._snapped);
          else setRect(win, clampRect(getRect(win)));
        }
      }
      if (!win._minimized) fireResize(win);
    });
    wasMobile = mobile;
    hideSnapPreview();
  }

  var resizeDebounce = null;
  function bindViewportResize() {
    if (resizeBound || typeof window === 'undefined') return;
    resizeBound = true;
    wasMobile = isMobile();
    window.addEventListener('resize', function () {
      if (resizeDebounce) clearTimeout(resizeDebounce);
      resizeDebounce = setTimeout(onViewportResize, 60);
    });
    window.addEventListener('orientationchange', function () {
      setTimeout(onViewportResize, 120);
    });
  }

  // ---------- 公開 API ----------
  KOS.wm = {
    create: createWindow,
    windows: function () { return wins.slice(); },
    focused: function () {
      if (focusedWin && !focusedWin._closed && !focusedWin._minimized) return focusedWin;
      return topmostVisible(null);
    },
    focusNext: function () {
      if (!wins.length) return null;
      // 依 z-order 由高到低排序，Alt+Tab 循環到下一個（最小化者還原）
      var ordered = wins.slice().sort(function (a, b) { return b._z - a._z; });
      var current = focusedWin && wins.indexOf(focusedWin) >= 0 ? focusedWin : ordered[0];
      var idx = ordered.indexOf(current);
      var next = ordered[(idx + 1) % ordered.length];
      if (next._minimized) restoreWindow(next);
      else focusWindow(next);
      try { next.el.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
      return next;
    },
    focusPrev: function () {
      if (!wins.length) return null;
      var ordered = wins.slice().sort(function (a, b) { return b._z - a._z; });
      var current = focusedWin && wins.indexOf(focusedWin) >= 0 ? focusedWin : ordered[0];
      var idx = ordered.indexOf(current);
      var prev = ordered[(idx - 1 + ordered.length) % ordered.length];
      if (prev._minimized) restoreWindow(prev);
      else focusWindow(prev);
      return prev;
    },
    closeAll: function () {
      var closed = 0;
      wins.slice().forEach(function (win) {
        if (closeWindow(win)) closed++;
      });
      return closed;
    },
    findByApp: function (appId) {
      return wins.filter(function (w) { return w.appId === appId && !w._closed; });
    },
    snap: snapWindow,
    isMobile: isMobile,
    workArea: workArea,
    TASKBAR_H: TASKBAR_H,
    MIN_W: MIN_W,
    MIN_H: MIN_H
  };

  Object.defineProperty(KOS.wm, 'container', {
    get: function () { return resolveContainer(); },
    set: function (v) {
      containerOverride = v || null;
      // 已開啟的視窗搬到新容器
      if (containerOverride && containerOverride.nodeType === 1) {
        wins.forEach(function (win) {
          if (win.el.parentNode !== containerOverride) containerOverride.appendChild(win.el);
        });
        if (snapPreviewEl && snapPreviewEl.parentNode !== containerOverride) {
          containerOverride.appendChild(snapPreviewEl);
        }
      }
    },
    enumerable: true,
    configurable: true
  });
})();
