var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var WALLPAPERS = [
    { id: 'aurora', name: '極光', icon: '🌌' }, { id: 'sunset', name: '晚霞', icon: '🌇' },
    { id: 'ocean', name: '海洋', icon: '🌊' }, { id: 'forest', name: '森林', icon: '🌲' },
    { id: 'mono', name: '黑白', icon: '◐' }, { id: 'whisky', name: '威士忌', icon: '🥃' }
  ];
  var PINNED = ['terminal', 'files', 'lang-ide', 'sheet', 'city'];
  var ACCENTS = {
    teal: '#14b8a6', blue: '#38bdf8', indigo: '#818cf8', purple: '#c084fc',
    pink: '#f472b6', orange: '#fb923c', amber: '#fbbf24', green: '#4ade80',
    red: '#f87171', whisky: '#d97706'
  };
  var BOOT_STEPS = [
    { pct: 16, text: '載入核心…' }, { pct: 42, text: '掛載檔案系統…' },
    { pct: 68, text: '啟動桌面…' }, { pct: 88, text: '載入應用程式…' },
    { pct: 100, text: '準備就緒' }
  ];
  var WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  var els = {}; var initialized = false;
  var booted = false; var clockTimer = null;
  var bootTimers = []; var selectedIconId = null;
  var lastIconClick = { id: null, time: 0 };
  var taskButtons = {}; // winKey -> { win, btn }
  var winSeq = 0; var minimizedByShowDesktop = [];
  var startFlat = []; // 目前開始選單可見的 app 清單（鍵盤導覽用）
  var startActive = -1; var fallbackMenus = [];
  var lastNotifyHandledAt = 0; var hintTimer = null;
  function $(id) { return document.getElementById(id); }
  function warn(msg, err) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[WhiskyBoss OS desktop] ' + msg, err || '');
    }
  }
  function h(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }
  function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  /* ---------- 設定存取（kernel 未就緒時退回預設值） ---------- */
  function settingGet(key, fallback) {
    try {
      if (KOS.settings && typeof KOS.settings.get === 'function') {
        var v = KOS.settings.get(key);
        if (v !== undefined && v !== null && v !== '') return v;
      }
      if (KOS.settings && typeof KOS.settings.all === 'function') {
        var all = KOS.settings.all() || {};
        if (all[key] !== undefined && all[key] !== null && all[key] !== '') return all[key];
      }
    } catch (err) { warn('讀取設定失敗：' + key, err); }
    return fallback;
  }
  function settingSet(key, value) {
    try {
      if (KOS.settings && typeof KOS.settings.set === 'function') {
        KOS.settings.set(key, value);
        return true;
      }
    } catch (err) { warn('寫入設定失敗：' + key, err); }
    return false;
  }
  function isClock24() {
    var v = settingGet('clock24', true);
    if (v === false || v === 'false' || v === '12' || v === 12) return false;
    return true;
  }
  function username() {
    var name = settingGet('username', 'user');
    return String(name).trim() || 'user';
  }
  function currentWallpaper() {
    var id = String(settingGet('wallpaper', 'aurora'));
    for (var i = 0; i < WALLPAPERS.length; i++) { if (WALLPAPERS[i].id === id) return id; }
    return 'aurora';
  }
  function accentColor() {
    var raw = String(settingGet('accent', '#14b8a6')).trim();
    if (ACCENTS[raw.toLowerCase()]) return ACCENTS[raw.toLowerCase()];
    if (/^#[0-9a-f]{3,8}$/i.test(raw)) return raw;
    if (/^(rgb|hsl)a?\([\d\s.,%]+\)$/i.test(raw)) return raw;
    return '#14b8a6';
  }
  /* ---------- App registry ---------- */
  function appsList() {
    var apps = [];
    var registry = KOS.apps || {};
    Object.keys(registry).forEach(function (id) {
      var def = registry[id];
      if (def && typeof def === 'object') {
        apps.push({
          id: def.id || id,
          name: def.name || id,
          icon: def.icon || '🧩',
          category: def.category || '應用程式',
          def: def
        });
      }
    });
    apps.sort(function (a, b) {
      var byCat = String(a.category).localeCompare(String(b.category), 'zh-Hant');
      if (byCat !== 0) return byCat;
      return String(a.name).localeCompare(String(b.name), 'zh-Hant');
    });
    return apps;
  }
  function appById(id) {
    var list = appsList();
    for (var i = 0; i < list.length; i++) { if (list[i].id === id) return list[i]; }
    return null;
  }
  function openApp(id, args) {
    closeStart();
    try {
      if (typeof KOS.openApp === 'function') {
        KOS.openApp(id, args);
        return true;
      }
    } catch (err) {
      warn('開啟 App 失敗：' + id, err);
      showToast('無法開啟應用程式', String((err && err.message) || err), '⚠️');
      return false;
    }
    warn('KOS.openApp 不存在，無法開啟：' + id);
    showToast('尚未就緒', '核心模組尚未載入完成，暫時無法開啟應用程式。', '⏳');
    return false;
  }
  function busOn(evt, fn) {
    try {
      if (KOS.bus && typeof KOS.bus.on === 'function') KOS.bus.on(evt, fn);
    } catch (err) { warn('訂閱事件失敗：' + evt, err); }
  }
  /* ---------- ui.js 介接（簽名不符或缺席時退回內建實作） ---------- */
  function showToast(title, body, icon) {
    var ui = KOS.ui || {};
    if (typeof ui.toast === 'function') {
      try {
        if (ui.toast.length <= 1) ui.toast({ title: title, body: body, icon: icon || '🥃' });
        else ui.toast(title, body, icon || '🥃');
        return;
      } catch (err) { warn('KOS.ui.toast 失敗，改用內建 toast', err); }
    }
    fallbackToast(title, body, icon);
  }
  function fallbackToast(title, body, icon) {
    var wrap = document.querySelector('.kos-toast-wrap');
    if (!wrap) {
      wrap = h('div', 'kos-toast-wrap');
      document.body.appendChild(wrap);
    }
    var toast = h('div', 'kos-toast');
    toast.setAttribute('role', 'status');
    toast.appendChild(h('div', 'kos-toast-icon', icon || '🥃'));
    var main = h('div', 'kos-toast-main');
    main.appendChild(h('div', 'kos-toast-title', title || '通知'));
    if (body) main.appendChild(h('div', 'kos-toast-body', body));
    toast.appendChild(main);
    wrap.appendChild(toast);
    while (wrap.children.length > 5) wrap.removeChild(wrap.firstChild);
    var dismiss = function () {
      toast.classList.add('kos-toast-leaving');
      setTimeout(function () { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 260);
    };
    toast.addEventListener('click', dismiss);
    setTimeout(dismiss, 5200);
  }
  function showMenu(x, y, items) {
    var ui = KOS.ui || {};
    if (typeof ui.menu === 'function') {
      var mapItem = function (item) {
        return {
          label: item.label, icon: item.icon, disabled: !!item.disabled,
          danger: !!item.danger, checked: !!item.checked,
          sep: !!item.separator, separator: !!item.separator,
          shortcut: item.shortcut,
          submenu: item.submenu ? item.submenu.map(mapItem) : undefined,
          action: item.action, onClick: item.action, click: item.action
        };
      };
      var uiItems = items.map(mapItem);
      try {
        if (ui.menu.length >= 3) ui.menu(x, y, uiItems);
        else if (ui.menu.length === 2) ui.menu(uiItems, { x: x, y: y });
        else ui.menu({ x: x, y: y, items: uiItems });
        return;
      } catch (err) { warn('KOS.ui.menu 失敗，改用內建選單', err); }
    }
    fallbackMenu(x, y, items, 0);
  }
  function closeFallbackMenus(fromDepth) {
    fallbackMenus = fallbackMenus.filter(function (entry) {
      if (entry.depth >= (fromDepth || 0)) {
        if (entry.el.parentNode) entry.el.parentNode.removeChild(entry.el);
        return false;
      }
      return true;
    });
  }
  function fallbackMenu(x, y, items, depth) {
    closeFallbackMenus(depth);
    var menu = h('div', 'kos-menu');
    menu.setAttribute('role', 'menu');
    items.forEach(function (item) {
      if (item.separator) {
        menu.appendChild(h('div', 'kos-menu-sep'));
        return;
      }
      var btn = h('button', 'kos-menu-item');
      btn.type = 'button';
      btn.setAttribute('role', 'menuitem');
      if (item.disabled) btn.classList.add('disabled');
      if (item.danger) btn.classList.add('danger');
      if (item.checked) btn.classList.add('checked');
      if (item.icon) btn.appendChild(h('span', 'kos-menu-icon', item.icon));
      btn.appendChild(h('span', 'kos-menu-label', item.label || ''));
      if (item.shortcut) btn.appendChild(h('span', 'kos-menu-shortcut', item.shortcut));
      if (item.submenu && item.submenu.length) {
        btn.appendChild(h('span', 'kos-menu-arrow', '▸'));
        var openSub = function () {
          var r = btn.getBoundingClientRect();
          fallbackMenu(r.right - 4, r.top - 5, item.submenu, depth + 1);
        };
        btn.addEventListener('mouseenter', openSub);
        btn.addEventListener('click', function (ev) { ev.stopPropagation(); openSub(); });
      } else {
        btn.addEventListener('mouseenter', function () { closeFallbackMenus(depth + 1); });
        btn.addEventListener('click', function () {
          if (item.disabled) return;
          closeFallbackMenus(0);
          if (typeof item.action === 'function') item.action();
        });
      }
      menu.appendChild(btn);
    });
    document.body.appendChild(menu);
    var rect = menu.getBoundingClientRect();
    var left = clamp(x, 6, Math.max(6, window.innerWidth - rect.width - 6));
    var top = clamp(y, 6, Math.max(6, window.innerHeight - rect.height - 6));
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
    fallbackMenus.push({ el: menu, depth: depth });
    return menu;
  }
  function showDialog(opts) {
    var ui = KOS.ui || {};
    if (typeof ui.dialog === 'function') {
      try {
        var srcButtons = opts.buttons && opts.buttons.length
          ? opts.buttons : [{ label: '確定', primary: true }];
        var buttons = srcButtons.map(function (b, i) {
          return {
            label: b.label, value: i,
            kind: b.danger ? 'danger' : (b.primary ? 'primary' : undefined),
            primary: !!b.primary, danger: !!b.danger,
            action: b.action, onClick: b.action, click: b.action
          };
        });
        var result;
        if (ui.dialog.length >= 2) result = ui.dialog(opts.title, opts.body, buttons);
        else result = ui.dialog({ title: opts.title, body: opts.body, icon: opts.icon, buttons: buttons });
        if (result && typeof result.then === 'function') {
          result.then(function (value) {
            var chosen = srcButtons[value];
            if (chosen && typeof chosen.action === 'function') chosen.action();
          });
        }
        return;
      } catch (err) { warn('KOS.ui.dialog 失敗，改用內建對話框', err); }
    }
    fallbackDialog(opts);
  }
  function fallbackDialog(opts) {
    var overlay = h('div', 'kos-dialog-overlay');
    var dialog = h('div', 'kos-dialog');
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');
    var title = h('div', 'kos-dialog-title');
    if (opts.icon) title.appendChild(h('span', '', opts.icon));
    title.appendChild(h('span', '', opts.title || ''));
    dialog.appendChild(title);
    var body = h('div', 'kos-dialog-body');
    String(opts.body || '').split('\n').forEach(function (line) {
      body.appendChild(h('p', '', line));
    });
    dialog.appendChild(body);
    var btns = h('div', 'kos-dialog-btns');
    var close = function () {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      document.removeEventListener('keydown', onKey, true);
    };
    var onKey = function (ev) {
      if (ev.key === 'Escape') { ev.stopPropagation(); close(); }
    };
    (opts.buttons && opts.buttons.length ? opts.buttons : [{ label: '確定', primary: true }])
      .forEach(function (b) {
        var btn = h('button', 'kos-btn' + (b.primary ? ' kos-btn-primary' : '') + (b.danger ? ' kos-btn-danger' : ''), b.label);
        btn.type = 'button';
        btn.addEventListener('click', function () {
          close();
          if (typeof b.action === 'function') b.action();
        });
        btns.appendChild(btn);
      });
    dialog.appendChild(btns);
    overlay.appendChild(dialog);
    overlay.addEventListener('pointerdown', function (ev) {
      if (ev.target === overlay) close();
    });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    var first = btns.querySelector('.kos-btn-primary, .kos-btn-danger, .kos-btn');
    if (first) first.focus();
  }
  function confirmDialog(title, body, confirmLabel, onConfirm) {
    showDialog({
      title: title, body: body, icon: '⚠️',
      buttons: [
        { label: '取消' },
        { label: confirmLabel, danger: true, action: onConfirm }
      ]
    });
  }
  /* ---------- 桌面圖示 ---------- */
  function selectIcon(id) {
    selectedIconId = id;
    if (!els.icons) return;
    Array.prototype.forEach.call(els.icons.querySelectorAll('.kos-icon'), function (node) {
      var on = node.getAttribute('data-app-id') === id;
      node.classList.toggle('selected', on);
      node.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }
  function aboutApp(app) {
    showDialog({
      title: app.icon + ' ' + app.name,
      body: '分類：' + app.category + '\n識別碼：' + app.id +
        '\n\n此應用程式為 WhiskyBoss OS 內建 App，可同時開啟多個視窗（除非該 App 設定為單一實例）。',
      buttons: [
        { label: '關閉' },
        { label: '開啟', primary: true, action: function () { openApp(app.id); } }
      ]
    });
  }
  function iconMenu(app, x, y) {
    showMenu(x, y, [
      { label: '開啟', icon: '▶', action: function () { openApp(app.id); } },
      { separator: true },
      { label: '關於此 App', icon: 'ℹ️', action: function () { aboutApp(app); } }
    ]);
  }
  function renderIcons() {
    if (!els.icons) return;
    els.icons.innerHTML = '';
    var apps = appsList();
    if (!apps.length) {
      var empty = h('div', 'kos-empty', '尚未有應用程式註冊。\n其他模組載入後，圖示會自動出現。');
      empty.style.gridColumn = '1 / -1';
      empty.style.whiteSpace = 'pre-line';
      els.icons.appendChild(empty);
      return;
    }
    apps.forEach(function (app) {
      var btn = h('button', 'kos-icon' + (app.id === selectedIconId ? ' selected' : ''));
      btn.type = 'button';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', app.id === selectedIconId ? 'true' : 'false');
      btn.setAttribute('data-app-id', app.id);
      btn.title = app.name + '（' + app.category + '）— 點兩下開啟';
      btn.appendChild(h('span', 'kos-icon-emoji', app.icon));
      btn.appendChild(h('span', 'kos-icon-name', app.name));
      btn.addEventListener('click', function () {
        var now = Date.now();
        var isSecond = lastIconClick.id === app.id && now - lastIconClick.time <= 400;
        selectIcon(app.id);
        if (isSecond) {
          lastIconClick = { id: null, time: 0 };
          openApp(app.id);
        } else { lastIconClick = { id: app.id, time: now }; }
      });
      btn.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          lastIconClick = { id: null, time: 0 };
          openApp(app.id);
        } else if (ev.key.indexOf('Arrow') === 0) {
          ev.preventDefault();
          moveIconFocus(btn, ev.key);
        }
      });
      btn.addEventListener('contextmenu', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        selectIcon(app.id);
        iconMenu(app, ev.clientX, ev.clientY);
      });
      els.icons.appendChild(btn);
    });
  }
  function moveIconFocus(current, key) {
    var nodes = Array.prototype.slice.call(els.icons.querySelectorAll('.kos-icon'));
    var idx = nodes.indexOf(current);
    if (idx < 0 || !nodes.length) return;
    var cols = Math.max(1, Math.floor(els.icons.clientWidth / 102));
    var next = idx;
    if (key === 'ArrowRight') next = idx + 1;
    if (key === 'ArrowLeft') next = idx - 1;
    if (key === 'ArrowDown') next = idx + cols;
    if (key === 'ArrowUp') next = idx - cols;
    next = clamp(next, 0, nodes.length - 1);
    nodes[next].focus();
    selectIcon(nodes[next].getAttribute('data-app-id'));
  }
  function refreshIcons() {
    renderIcons();
    renderPins();
    renderStart(els.startSearch ? els.startSearch.value : '');
  }
  /* ---------- 桌面右鍵選單 ---------- */
  function setWallpaper(id) {
    settingSet('wallpaper', id);
    applySettings();
    var found = WALLPAPERS.filter(function (w) { return w.id === id; })[0];
    showToast('桌布已更換', found ? '目前桌布：' + found.name : id, found ? found.icon : '🖼️');
  }
  function desktopMenu(x, y) {
    var current = currentWallpaper();
    showMenu(x, y, [
      {
        label: '重新整理圖示', icon: '↻',
        action: function () { refreshIcons(); }
      },
      {
        label: '更換桌布', icon: '🖼️',
        submenu: WALLPAPERS.map(function (w) {
          return {
            label: w.name, icon: w.icon, checked: w.id === current,
            action: function () { setWallpaper(w.id); }
          };
        })
      },
      { separator: true },
      { label: '顯示設定', icon: '⚙️', action: function () { openApp('settings'); } },
      { label: '關於 WhiskyBoss OS', icon: '🥃', action: function () { openApp('about'); } },
      { separator: true },
      {
        label: '重新啟動', icon: '⏻',
        action: function () { window.location.reload(); }
      }
    ]);
  }
  function dismissHint() {
    if (hintTimer) { clearTimeout(hintTimer); hintTimer = null; }
    if (els.hint && els.hint.parentNode) els.hint.parentNode.removeChild(els.hint);
    els.hint = null;
  }
  function showHint() {
    if (!els.desktop || els.hint) return;
    els.hint = h('div', 'kos-context-hint', '在桌面按右鍵開啟選單 · 按 Super 鍵開啟開始選單');
    els.desktop.appendChild(els.hint);
    hintTimer = setTimeout(dismissHint, 10000);
  }
  /* ---------- 工作列：釘選 ---------- */
  function renderPins() {
    if (!els.pins) return;
    els.pins.innerHTML = '';
    PINNED.forEach(function (id) {
      var app = appById(id);
      if (!app) return;
      var btn = h('button', 'kos-task-pin', app.icon);
      btn.type = 'button';
      btn.title = app.name;
      btn.setAttribute('aria-label', '開啟' + app.name);
      btn.addEventListener('click', function () { openApp(app.id); });
      btn.addEventListener('contextmenu', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        iconMenu(app, ev.clientX, ev.clientY);
      });
      els.pins.appendChild(btn);
    });
  }
  /* ---------- 工作列：執行中視窗 ---------- */
  function normalizeWin(data) {
    if (!data) return null;
    var win = data.win || data.window || data;
    if (win && typeof win === 'object' && (win.el || win.body || win.appId || win.id !== undefined)) {
      return win;
    }
    var id = (data && data.id !== undefined) ? data.id : data;
    var wins = wmWindows();
    for (var i = 0; i < wins.length; i++) { if (String(wins[i].id) === String(id)) return wins[i]; }
    return null;
  }
  function wmWindows() {
    try {
      if (KOS.wm && typeof KOS.wm.windows === 'function') { return KOS.wm.windows() || []; }
    } catch (err) { warn('讀取視窗清單失敗', err); }
    return Object.keys(taskButtons).map(function (k) { return taskButtons[k].win; });
  }
  function winKey(win) {
    if (win.id !== undefined && win.id !== null) return 'w' + win.id;
    if (!win.__kosDesktopKey) win.__kosDesktopKey = 'x' + (++winSeq);
    return win.__kosDesktopKey;
  }
  function winApp(win) { return win.appId ? appById(win.appId) : null; }
  function winTitle(win) {
    if (win.title) return String(win.title);
    if (win.titleEl && win.titleEl.textContent) return win.titleEl.textContent.trim();
    if (win.el) {
      var t = win.el.querySelector('.kos-title-text');
      if (t && t.textContent.trim()) return t.textContent.trim();
    }
    var app = winApp(win);
    return app ? app.name : '視窗';
  }
  function winIcon(win) {
    if (win.icon) return String(win.icon);
    if (win.iconEl && win.iconEl.textContent.trim()) return win.iconEl.textContent.trim();
    var app = winApp(win);
    return app ? app.icon : '🪟';
  }
  function winMinimized(win) {
    if (typeof win.isMinimized === 'function') {
      try { return !!win.isMinimized(); } catch (err) { /* 繼續往下判斷 */ }
    }
    if (win.minimized || win._minimized) return true;
    return !!(win.el && (win.el.classList.contains('minimized') || win.el.hidden));
  }
  function winFocused(win) {
    try {
      if (KOS.wm && typeof KOS.wm.focused === 'function') {
        var focused = KOS.wm.focused();
        if (focused) return focused === win || winKey(focused) === winKey(win);
      }
    } catch (err) { /* 改用 class 判斷 */ }
    return !!(win.el && win.el.classList.contains('focused'));
  }
  function callWin(win, method) {
    try {
      if (win && typeof win[method] === 'function') { win[method](); return true; }
    } catch (err) { warn('視窗操作失敗：' + method, err); }
    return false;
  }
  function toggleWindow(win) {
    if (winMinimized(win)) {
      if (!callWin(win, 'restore')) callWin(win, 'focus');
      callWin(win, 'focus');
    } else if (winFocused(win)) {
      callWin(win, 'minimize');
    } else { callWin(win, 'focus'); }
    scheduleSyncWindows();
  }
  function taskButtonFor(win) {
    var key = winKey(win);
    if (taskButtons[key]) {
      taskButtons[key].win = win;
      return taskButtons[key].btn;
    }
    var btn = h('button', 'kos-task-btn');
    btn.type = 'button';
    btn.appendChild(h('span', 'kos-task-btn-icon', winIcon(win)));
    btn.appendChild(h('span', 'kos-task-btn-text', winTitle(win)));
    btn.addEventListener('click', function () {
      toggleWindow(taskButtons[key] ? taskButtons[key].win : win);
    });
    btn.addEventListener('contextmenu', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var target = taskButtons[key] ? taskButtons[key].win : win;
      showMenu(ev.clientX, ev.clientY, [
        { label: '聚焦', icon: '◎', action: function () { toggleWindow(target); } },
        {
          label: winMinimized(target) ? '還原' : '最小化', icon: '—',
          action: function () {
            if (winMinimized(target)) { callWin(target, 'restore'); callWin(target, 'focus'); }
            else callWin(target, 'minimize');
            scheduleSyncWindows();
          }
        },
        {
          label: '最大化／還原', icon: '▢',
          action: function () {
            if (typeof target.isMaximized === 'function' && target.isMaximized()) callWin(target, 'restore');
            else callWin(target, 'maximize');
            scheduleSyncWindows();
          }
        },
        { separator: true },
        {
          label: '關閉視窗', icon: '✕', danger: true,
          action: function () { callWin(target, 'close'); scheduleSyncWindows(); }
        }
      ]);
    });
    taskButtons[key] = { win: win, btn: btn };
    if (els.taskWindows) els.taskWindows.appendChild(btn);
    return btn;
  }
  function syncWindows() {
    if (!els.taskWindows) return;
    var wins = wmWindows();
    var seen = {};
    wins.forEach(function (win) {
      if (!win) return;
      var key = winKey(win);
      seen[key] = true;
      var btn = taskButtonFor(win);
      var iconNode = btn.querySelector('.kos-task-btn-icon');
      var textNode = btn.querySelector('.kos-task-btn-text');
      if (iconNode) iconNode.textContent = winIcon(win);
      if (textNode) textNode.textContent = winTitle(win);
      btn.title = winTitle(win);
      btn.classList.toggle('active', winFocused(win) && !winMinimized(win));
      btn.classList.toggle('minimized', winMinimized(win));
    });
    Object.keys(taskButtons).forEach(function (key) {
      if (!seen[key]) {
        var entry = taskButtons[key];
        if (entry.btn.parentNode) entry.btn.parentNode.removeChild(entry.btn);
        delete taskButtons[key];
      }
    });
  }
  var syncQueued = false;
  function scheduleSyncWindows() {
    if (syncQueued) return;
    syncQueued = true;
    var run = function () { syncQueued = false; syncWindows(); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 0);
    setTimeout(syncWindows, 60);
  }
  function showDesktopToggle() {
    var wins = wmWindows();
    var visible = wins.filter(function (win) { return !winMinimized(win); });
    if (visible.length) {
      minimizedByShowDesktop = visible.slice();
      visible.forEach(function (win) { callWin(win, 'minimize'); });
    } else {
      var restore = minimizedByShowDesktop.length
        ? minimizedByShowDesktop
        : wins.filter(winMinimized);
      minimizedByShowDesktop = [];
      restore.forEach(function (win) { callWin(win, 'restore'); });
      if (restore.length) callWin(restore[restore.length - 1], 'focus');
    }
    scheduleSyncWindows();
  }
  /* ---------- 時鐘 ---------- */
  function formatTime(date) {
    var hh = date.getHours();
    var mm = pad2(date.getMinutes());
    if (isClock24()) return pad2(hh) + ':' + mm;
    var suffix = hh < 12 ? '上午' : '下午';
    var h12 = hh % 12;
    if (h12 === 0) h12 = 12;
    return suffix + ' ' + h12 + ':' + mm;
  }
  function updateClock() {
    var now = new Date();
    if (els.clockTime) els.clockTime.textContent = formatTime(now);
    if (els.clockDate) { els.clockDate.textContent = (now.getMonth() + 1) + '月' + now.getDate() + '日'; }
    if (els.clock) {
      els.clock.title = now.getFullYear() + ' 年 ' + (now.getMonth() + 1) + ' 月 ' +
        now.getDate() + ' 日 ' + WEEKDAYS[now.getDay()] + ' ' + formatTime(now) +
        '（點按開啟通知中心）';
    }
  }
  /* ---------- 開始選單 ---------- */
  function isStartOpen() { return !!(els.startMenu && !els.startMenu.hidden); }
  function openStart() {
    if (!els.startMenu) return;
    closeNotifyPanel();
    els.startMenu.hidden = false;
    if (els.startBtn) els.startBtn.setAttribute('aria-expanded', 'true');
    if (els.startSearch) els.startSearch.value = '';
    renderStart('');
    if (els.startSearch) { setTimeout(function () { els.startSearch.focus(); }, 30); }
  }
  function closeStart() {
    if (!els.startMenu || els.startMenu.hidden) return;
    els.startMenu.hidden = true;
    startActive = -1;
    if (els.startBtn) els.startBtn.setAttribute('aria-expanded', 'false');
  }
  function toggleStart(force) {
    if (force === true) { openStart(); return; }
    if (force === false) { closeStart(); return; }
    if (isStartOpen()) closeStart();
    else openStart();
  }
  function setStartActive(index) {
    if (!els.startGrid) return;
    var nodes = els.startGrid.querySelectorAll('.kos-start-app');
    startActive = nodes.length ? clamp(index, 0, nodes.length - 1) : -1;
    Array.prototype.forEach.call(nodes, function (node, i) {
      node.classList.toggle('kos-start-app-active', i === startActive);
    });
    if (startActive >= 0 && nodes[startActive]) { nodes[startActive].scrollIntoView({ block: 'nearest' }); }
  }
  function renderStart(query) {
    if (!els.startGrid) return;
    var q = String(query || '').trim().toLowerCase();
    var apps = appsList().filter(function (app) {
      if (!q) return true;
      return app.name.toLowerCase().indexOf(q) >= 0 ||
        app.id.toLowerCase().indexOf(q) >= 0 ||
        String(app.category).toLowerCase().indexOf(q) >= 0;
    });
    els.startGrid.innerHTML = '';
    startFlat = apps;
    startActive = -1;
    if (!apps.length) {
      els.startGrid.appendChild(h('div', 'kos-start-empty',
        q ? '找不到符合「' + query + '」的應用程式' : '尚未有應用程式註冊'));
      return;
    }
    var currentCategory = null;
    var grid = null;
    apps.forEach(function (app) {
      if (app.category !== currentCategory) {
        currentCategory = app.category;
        els.startGrid.appendChild(h('div', 'kos-start-category', currentCategory));
        grid = h('div', 'kos-start-apps');
        els.startGrid.appendChild(grid);
      }
      var btn = h('button', 'kos-start-app');
      btn.type = 'button';
      btn.setAttribute('role', 'option');
      btn.setAttribute('data-app-id', app.id);
      btn.title = app.name + '（' + app.id + '）';
      btn.appendChild(h('span', 'kos-start-app-icon', app.icon));
      btn.appendChild(h('span', 'kos-start-app-name', app.name));
      btn.addEventListener('click', function () { openApp(app.id); });
      btn.addEventListener('contextmenu', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        iconMenu(app, ev.clientX, ev.clientY);
      });
      grid.appendChild(btn);
    });
  }
  /* ---------- 通知中心 ---------- */
  function notifications() {
    if (!Array.isArray(KOS.notifications)) { try { KOS.notifications = []; } catch (err) { return []; } }
    return KOS.notifications;
  }
  function normalizeNotify(data) {
    if (typeof data === 'string') return { title: data, body: '', icon: '🥃' };
    data = data || {};
    return {
      id: data.id,
      title: data.title || data.heading || '通知',
      body: data.body || data.message || data.text || '',
      icon: data.icon || '🥃',
      time: data.time || data.timestamp || data.at || Date.now(),
      read: !!data.read,
      appId: data.appId || data.app || null,
      raw: data
    };
  }
  function unreadCount() { return notifications().filter(function (n) { return n && !n.read; }).length; }
  function updateBell() {
    var count = unreadCount();
    if (els.bell) {
      els.bell.classList.toggle('has-unread', count > 0);
      els.bell.setAttribute('aria-label', count > 0 ? '通知中心（' + count + ' 則未讀）' : '通知中心');
      els.bell.title = count > 0 ? '通知中心（' + count + ' 則未讀）' : '通知中心';
    }
    if (els.bellBadge) {
      els.bellBadge.hidden = count === 0;
      els.bellBadge.textContent = count > 99 ? '99+' : String(count);
    }
  }
  function formatNotifyTime(time) {
    var date = new Date(time);
    if (isNaN(date.getTime())) return '';
    var now = new Date();
    var sameDay = date.getFullYear() === now.getFullYear() &&
      date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
    if (sameDay) return formatTime(date);
    return (date.getMonth() + 1) + '/' + date.getDate() + ' ' + formatTime(date);
  }
  function renderNotifyPanel() {
    if (!els.notifyList) return;
    var list = notifications().slice().reverse();
    els.notifyList.innerHTML = '';
    if (els.notifyEmpty) els.notifyEmpty.hidden = list.length > 0;
    list.forEach(function (item) {
      if (!item) return;
      var btn = h('button', 'kos-notify-item' + (item.read ? '' : ' unread'));
      btn.type = 'button';
      btn.appendChild(h('span', 'kos-notify-icon', item.icon || '🥃'));
      var main = h('span', 'kos-notify-main');
      var titleRow = h('span', 'kos-notify-title');
      titleRow.appendChild(h('span', '', item.title || '通知'));
      titleRow.appendChild(h('span', 'kos-notify-time', formatNotifyTime(item.time || item.timestamp)));
      main.appendChild(titleRow);
      var bodyText = item.body || item.message || '';
      if (bodyText) main.appendChild(h('span', 'kos-notify-body', bodyText));
      btn.appendChild(main);
      if (!item.read) btn.appendChild(h('span', 'kos-notify-dot'));
      btn.addEventListener('click', function () {
        item.read = true;
        updateBell();
        renderNotifyPanel();
        var appId = item.appId || item.app;
        if (appId && appById(appId)) {
          closeNotifyPanel();
          openApp(appId);
        }
      });
      els.notifyList.appendChild(btn);
    });
  }
  function isNotifyOpen() { return !!(els.notifyPanel && !els.notifyPanel.hidden); }
  function openNotifyPanel() {
    if (!els.notifyPanel) return;
    closeStart();
    renderNotifyPanel();
    els.notifyPanel.hidden = false;
    if (els.bell) els.bell.setAttribute('aria-expanded', 'true');
    notifications().forEach(function (n) { if (n) n.read = true; });
    updateBell();
  }
  function closeNotifyPanel() {
    if (!els.notifyPanel || els.notifyPanel.hidden) return;
    els.notifyPanel.hidden = true;
    if (els.bell) els.bell.setAttribute('aria-expanded', 'false');
  }
  function toggleNotifyPanel(force) {
    if (force === true) { openNotifyPanel(); return; }
    if (force === false) { closeNotifyPanel(); return; }
    if (isNotifyOpen()) closeNotifyPanel();
    else openNotifyPanel();
  }
  function clearNotifications() {
    var list = notifications();
    list.length = 0;
    renderNotifyPanel();
    updateBell();
  }
  function handleNotify(data) {
    lastNotifyHandledAt = Date.now();
    var item = normalizeNotify(data);
    var list = notifications();
    var existing = null;
    list.forEach(function (n) {
      if (!n) return;
      if (n === data || (item.id != null && n.id === item.id)) existing = n;
    });
    if (!existing) {
      existing = {
        id: item.id != null ? item.id : 'n' + Date.now() + '-' + Math.floor(Math.random() * 1e6),
        title: item.title, body: item.body, icon: item.icon,
        time: item.time, read: false, appId: item.appId
      };
      list.push(existing);
    }
    if (list.length > 100) list.splice(0, list.length - 100);
    showToast(existing.title || item.title, existing.body || item.body, existing.icon || item.icon);
    updateBell();
    if (isNotifyOpen()) renderNotifyPanel();
  }
  function welcomeNotify() {
    var before = lastNotifyHandledAt;
    var title = '歡迎使用 WhiskyBoss OS';
    var body = username() + '，桌面已就緒。點兩下圖示開啟 App，或按 Super 鍵開啟開始選單。';
    if (typeof KOS.notify === 'function') {
      try {
        KOS.notify(title, body, '🥃');
        setTimeout(function () {
          if (lastNotifyHandledAt === before) handleNotify({ title: title, body: body, icon: '🥃' });
        }, 80);
        return;
      } catch (err) { warn('KOS.notify 失敗，改用內建通知', err); }
    }
    handleNotify({ title: title, body: body, icon: '🥃' });
  }
  /* ---------- 電源選單 ---------- */
  function showShutdown() {
    closeStart();
    closeNotifyPanel();
    if (document.querySelector('.kos-shutdown')) return;
    var overlay = h('div', 'kos-shutdown');
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-label', 'WhiskyBoss OS 已關機（示意）');
    overlay.appendChild(h('div', 'kos-shutdown-logo', '🥃'));
    overlay.appendChild(h('h2', '', 'WhiskyBoss OS 已關機'));
    overlay.appendChild(h('p', '',
      '這是示意畫面：瀏覽器分頁並未真的關閉，您的檔案仍安全保存在本機。' +
      '按下「開機」即可回到桌面，視窗與檔案都會保留。'));
    var btn = h('button', 'kos-btn kos-btn-primary', '⏻ 開機');
    btn.type = 'button';
    btn.addEventListener('click', function () {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      showToast('歡迎回來', 'WhiskyBoss OS 已重新開機（示意）。', '🥃');
    });
    overlay.appendChild(btn);
    document.body.appendChild(overlay);
    btn.focus();
  }
  function factoryReset() {
    confirmDialog(
      '恢復原廠設定？',
      '這將清除虛擬檔案系統中的所有檔案，並重設桌布、主色、使用者名稱等設定，' +
      '然後重新啟動 WhiskyBoss OS。此操作無法復原。',
      '清除並重新啟動',
      function () {
        try {
          if (KOS.fs && typeof KOS.fs.reset === 'function') KOS.fs.reset();
          else warn('KOS.fs.reset 不存在，僅清除設定');
        } catch (err) {
          warn('檔案系統重設失敗', err);
          showToast('重設失敗', String((err && err.message) || err), '⚠️');
          return;
        }
        try {
          if (KOS.settings && typeof KOS.settings.reset === 'function') KOS.settings.reset();
          else if (KOS.settings && typeof KOS.settings.clear === 'function') KOS.settings.clear();
          else {
            settingSet('wallpaper', 'aurora');
            settingSet('accent', '#14b8a6');
            settingSet('username', 'user');
            settingSet('clock24', true);
            if (typeof localStorage !== 'undefined') {
              Object.keys(localStorage).forEach(function (key) {
                if (key.indexOf('kos:settings') === 0 || key === 'kos:settings') {
                  localStorage.removeItem(key);
                }
              });
            }
          }
        } catch (err) { warn('清除設定失敗，仍將重新啟動', err); }
        setTimeout(function () { window.location.reload(); }, 60);
      }
    );
  }
  /* ---------- 套用設定 ---------- */
  function applySettings() {
    if (typeof document === 'undefined' || !document.body) return;
    document.body.setAttribute('data-wallpaper', currentWallpaper());
    document.documentElement.style.setProperty('--accent', accentColor());
    if (els.startUsername) els.startUsername.textContent = username();
    if (els.startAvatar) {
      var avatar = settingGet('avatar', '🥃');
      els.startAvatar.textContent = String(avatar || '🥃');
    }
    updateClock();
  }
  /* ---------- 鍵盤快捷鍵 ---------- */
  function cycleWindows(reverse) {
    try {
      if (KOS.wm && !reverse && typeof KOS.wm.focusNext === 'function') {
        KOS.wm.focusNext();
        scheduleSyncWindows();
        return;
      }
      if (KOS.wm && reverse && typeof KOS.wm.focusPrev === 'function') {
        KOS.wm.focusPrev();
        scheduleSyncWindows();
        return;
      }
    } catch (err) { warn('切換視窗失敗，改用內建循環', err); }
    var wins = wmWindows().filter(function (win) { return !winMinimized(win); });
    if (!wins.length) wins = wmWindows();
    if (!wins.length) return;
    var idx = -1;
    wins.forEach(function (win, i) { if (winFocused(win)) idx = i; });
    var next = wins[(idx + (reverse ? -1 : 1) + wins.length) % wins.length];
    callWin(next, 'restore');
    callWin(next, 'focus');
    scheduleSyncWindows();
  }
  function onKeyDown(ev) {
    if (ev.altKey && ev.key === 'Tab') {
      ev.preventDefault();
      cycleWindows(!!ev.shiftKey);
      return;
    }
    if (ev.key === 'Meta' || ev.key === 'OS' || ev.key === 'Super') {
      ev.preventDefault();
      toggleStart();
      return;
    }
    if (ev.ctrlKey && ev.key === 'Escape') {
      ev.preventDefault();
      toggleStart();
      return;
    }
    if (ev.key === 'Escape') {
      if (fallbackMenus.length) { closeFallbackMenus(0); return; }
      if (isStartOpen()) { closeStart(); return; }
      if (isNotifyOpen()) { closeNotifyPanel(); return; }
      if (selectedIconId) selectIcon(null);
    }
  }
  /* ---------- 全域事件 ---------- */
  function bindEvents() {
    if (els.startBtn) {
      els.startBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        toggleStart();
      });
      els.startBtn.addEventListener('contextmenu', function (ev) {
        ev.preventDefault();
        showMenu(ev.clientX, ev.clientY, [
          { label: '開啟開始選單', icon: '🥃', shortcut: 'Super', action: openStart },
          { label: '顯示桌面', icon: '🖥️', action: showDesktopToggle },
          { separator: true },
          { label: '重新啟動', icon: '↻', action: function () { window.location.reload(); } },
          { label: '關機（示意）', icon: '⏻', action: showShutdown }
        ]);
      });
    }
    if (els.startSearch) {
      els.startSearch.addEventListener('input', function () {
        renderStart(els.startSearch.value);
      });
      els.startSearch.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          var app = startFlat[startActive >= 0 ? startActive : 0];
          if (app) openApp(app.id);
        } else if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          setStartActive(startActive + 1);
        } else if (ev.key === 'ArrowUp') {
          ev.preventDefault();
          setStartActive(startActive <= 0 ? 0 : startActive - 1);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          closeStart();
          if (els.startBtn) els.startBtn.focus();
        }
      });
    }
    if (els.powerRestart) {
      els.powerRestart.addEventListener('click', function () { window.location.reload(); });
    }
    if (els.powerShutdown) { els.powerShutdown.addEventListener('click', showShutdown); }
    if (els.powerReset) {
      els.powerReset.addEventListener('click', function () {
        closeStart();
        factoryReset();
      });
    }
    if (els.bell) {
      els.bell.addEventListener('click', function (ev) {
        ev.stopPropagation();
        toggleNotifyPanel();
      });
    }
    if (els.notifyClear) { els.notifyClear.addEventListener('click', clearNotifications); }
    if (els.clock) {
      els.clock.addEventListener('click', function (ev) {
        ev.stopPropagation();
        toggleNotifyPanel();
      });
    }
    if (els.showDesktop) { els.showDesktop.addEventListener('click', showDesktopToggle); }
    if (els.desktop) {
      els.desktop.addEventListener('contextmenu', function (ev) {
        var blocked = ev.target.closest &&
          ev.target.closest('.kos-window, #kos-taskbar, #kos-startmenu, #kos-notify-panel, .kos-icon, .kos-menu, .kos-dialog-overlay');
        if (blocked) return;
        ev.preventDefault();
        dismissHint();
        desktopMenu(ev.clientX, ev.clientY);
      });
      els.desktop.addEventListener('pointerdown', function (ev) {
        if (ev.target === els.desktop || ev.target === els.icons || ev.target === els.windows) {
          selectIcon(null);
        }
      });
    }
    document.addEventListener('pointerdown', function (ev) {
      var t = ev.target;
      var inMenu = t.closest && t.closest('.kos-menu');
      if (!inMenu && fallbackMenus.length) closeFallbackMenus(0);
      if (isStartOpen() && !(t.closest && t.closest('#kos-startmenu, #kos-start-btn, .kos-menu, .kos-dialog-overlay'))) {
        closeStart();
      }
      if (isNotifyOpen() && !(t.closest && t.closest('#kos-notify-panel, #kos-bell, #kos-clock, .kos-menu, .kos-dialog-overlay'))) {
        closeNotifyPanel();
      }
    }, true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', function () {
      closeFallbackMenus(0);
      scheduleSyncWindows();
    });
    window.addEventListener('blur', function () { closeFallbackMenus(0); });
    busOn('app:registered', function () { refreshIcons(); });
    busOn('settings:change', function () { applySettings(); });
    busOn('notify', handleNotify);
    busOn('notification', handleNotify);
    ['wm:open', 'wm:close', 'wm:focus', 'wm:minimize', 'wm:restore', 'wm:maximize']
      .forEach(function (evt) {
        busOn(evt, function (data) {
          var win = normalizeWin(data);
          if (win && evt !== 'wm:close') taskButtonFor(win);
          scheduleSyncWindows();
        });
      });
  }
  /* ---------- 開機序列 ---------- */
  function finishBoot() {
    if (booted) return;
    booted = true;
    bootTimers.forEach(clearTimeout);
    bootTimers = [];
    if (els.bootBar) els.bootBar.style.width = '100%';
    if (els.bootStatus) els.bootStatus.textContent = '準備就緒';
    if (els.desktop) els.desktop.hidden = false;
    refreshIcons();
    syncWindows();
    updateBell();
    applySettings();
    showHint();
    if (els.boot) {
      els.boot.classList.add('kos-boot-done');
      setTimeout(function () { if (els.boot) els.boot.hidden = true; }, 500);
    }
    setTimeout(welcomeNotify, 260);
  }
  function bootSequence() {
    if (!els.boot || !els.bootBar) {
      if (els.desktop) els.desktop.hidden = false;
      finishBoot();
      return;
    }
    var reduced = false;
    try {
      reduced = window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (err) { reduced = false; }
    var total = reduced ? 160 : 900;
    var stepMs = total / BOOT_STEPS.length;
    els.bootBar.style.width = '4%';
    BOOT_STEPS.forEach(function (step, i) {
      bootTimers.push(setTimeout(function () {
        if (els.bootBar) els.bootBar.style.width = step.pct + '%';
        if (els.bootStatus) els.bootStatus.textContent = step.text;
        if (i === BOOT_STEPS.length - 1) { bootTimers.push(setTimeout(finishBoot, reduced ? 30 : 130)); }
      }, Math.round(stepMs * (i + 0.55))));
    });
    // 保險：任何情況下 2.5 秒內必定進入桌面
    bootTimers.push(setTimeout(finishBoot, 2500));
  }
  /* ---------- 初始化 ---------- */
  function cacheElements() {
    els = {
      boot: $('kos-boot'), bootBar: $('kos-boot-bar'),
      bootStatus: $('kos-boot-status'), desktop: $('kos-desktop'),
      icons: $('kos-icons'), windows: $('kos-windows'),
      taskbar: $('kos-taskbar'), startBtn: $('kos-start-btn'),
      pins: $('kos-task-pins'), taskWindows: $('kos-task-windows'),
      bell: $('kos-bell'), bellBadge: $('kos-bell-badge'),
      clock: $('kos-clock'), clockTime: $('kos-clock-time'),
      clockDate: $('kos-clock-date'), showDesktop: $('kos-show-desktop'),
      startMenu: $('kos-startmenu'), startSearch: $('kos-start-search'),
      startGrid: $('kos-start-grid'), startUsername: $('kos-start-username'),
      startAvatar: $('kos-start-avatar'), powerRestart: $('kos-power-restart'),
      powerShutdown: $('kos-power-shutdown'), powerReset: $('kos-power-reset'),
      notifyPanel: $('kos-notify-panel'), notifyList: $('kos-notify-list'),
      notifyEmpty: $('kos-notify-empty'), notifyClear: $('kos-notify-clear'),
      hint: null
    };
  }
  function init() {
    if (initialized) return;
    if (typeof document === 'undefined') {
      warn('無 DOM 環境，略過桌面初始化');
      return;
    }
    initialized = true;
    cacheElements();
    if (!els.desktop) {
      warn('#kos-desktop 不存在，桌面無法啟動');
      if (els.boot) els.boot.hidden = true;
      return;
    }
    if (!KOS.ui) warn('KOS.ui 未載入，使用內建選單／對話框／toast');
    if (!KOS.wm) warn('KOS.wm 未載入，工作列視窗同步將退回事件驅動模式');
    if (!KOS.openApp) warn('KOS.openApp 未載入，圖示暫時無法開啟 App');
    try {
      applySettings();
      renderIcons();
      renderPins();
      renderStart('');
      renderNotifyPanel();
      updateBell();
      updateClock();
      bindEvents();
      syncWindows();
    } catch (err) {
      warn('桌面初始化發生錯誤，仍嘗試顯示桌面外殼', err);
      els.desktop.hidden = false;
      if (els.boot) els.boot.hidden = true;
      booted = true;
      return;
    }
    if (clockTimer) clearInterval(clockTimer);
    clockTimer = setInterval(updateClock, 15000);
    bootSequence();
  }
  KOS.desktop = {
    init: init,
    refreshIcons: refreshIcons,
    toggleStart: toggleStart,
    openStart: openStart,
    closeStart: closeStart,
    toggleNotifyPanel: toggleNotifyPanel,
    applySettings: applySettings,
    // 額外公開（供設定 App / 除錯使用，不影響契約）
    wallpapers: WALLPAPERS,
    setWallpaper: setWallpaper,
    showShutdown: showShutdown
  };
})();
