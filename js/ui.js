var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';

  var PALETTE = [
    '#4da3ff', '#ffb84d', '#5fd68a', '#ff6b81', '#b78bff', '#4dd0d8',
    '#ffd94d', '#ff8a5c', '#7ee08a', '#f78ad3', '#8aa8ff', '#c0c8d4'
  ];

  // ---------- 基本 DOM 輔助 ----------
  function el(tag, cls, text) {
    var node = document.createElement(tag || 'div');
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    if (!node) return node;
    while (node.firstChild) node.removeChild(node.firstChild);
    return node;
  }

  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function clampNum(v, lo, hi) {
    if (hi < lo) hi = lo;
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function shade(hex, pct) {
    var h = String(hex || '#888888').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var num = parseInt(h, 16);
    if (isNaN(num)) return '#888888';
    var amt = Math.round(2.55 * (pct || 0));
    var r = clampNum((num >> 16) + amt, 0, 255);
    var g = clampNum(((num >> 8) & 0xff) + amt, 0, 255);
    var b = clampNum((num & 0xff) + amt, 0, 255);
    return '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
  }

  function withAlpha(hex, alpha) {
    var h = String(hex || '#888888').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var num = parseInt(h, 16);
    if (isNaN(num)) return 'rgba(136,136,136,' + alpha + ')';
    return 'rgba(' + (num >> 16) + ',' + ((num >> 8) & 0xff) + ',' + (num & 0xff) + ',' + alpha + ')';
  }

  // ---------- 格式化 ----------
  var fmt = {
    number: function (n, digits) {
      if (n === null || n === undefined || isNaN(Number(n))) return '—';
      var opts = {};
      if (typeof digits === 'number') {
        opts.minimumFractionDigits = digits;
        opts.maximumFractionDigits = digits;
      } else {
        opts.maximumFractionDigits = 2;
      }
      try { return Number(n).toLocaleString('zh-TW', opts); }
      catch (e) { return String(n); }
    },
    bytes: function (n) {
      n = Number(n) || 0;
      if (n < 1024) return n + ' B';
      var units = ['KB', 'MB', 'GB', 'TB'];
      var v = n, i = -1;
      do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
      return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' ' + units[i];
    },
    date: function (ts) {
      var d = new Date(ts);
      if (isNaN(d.getTime())) return '—';
      try {
        return d.toLocaleDateString('zh-TW', {
          year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short'
        });
      } catch (e) { return d.toDateString(); }
    },
    time: function (ts) {
      var d = new Date(ts);
      if (isNaN(d.getTime())) return '—';
      var pad = function (v) { return (v < 10 ? '0' : '') + v; };
      return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    },
    datetime: function (ts) {
      return fmt.date(ts) + ' ' + fmt.time(ts);
    },
    money: function (n) {
      if (n === null || n === undefined || isNaN(Number(n))) return '—';
      var sign = Number(n) < 0 ? '-' : '';
      return sign + 'NT$ ' + fmt.number(Math.abs(Number(n)), 0);
    },
    percent: function (ratio, digits) {
      if (ratio === null || ratio === undefined || isNaN(Number(ratio))) return '—';
      return (Number(ratio) * 100).toFixed(typeof digits === 'number' ? digits : 1) + '%';
    },
    duration: function (sec) {
      sec = Math.max(0, Math.round(Number(sec) || 0));
      var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
      var pad = function (v) { return (v < 10 ? '0' : '') + v; };
      return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : pad(m) + ':' + pad(s);
    }
  };

  // ---------- 右鍵選單 ----------
  var openMenuClose = null;

  function menu(x, y, items) {
    if (openMenuClose) openMenuClose();
    items = Array.isArray(items) ? items : [];

    var root = el('div', 'kos-menu');
    root.setAttribute('role', 'menu');
    root.style.position = 'fixed';
    root.style.zIndex = '10050';
    root.style.minWidth = '190px';
    root.style.boxSizing = 'border-box';

    var closed = false;
    var submenuEl = null;
    var submenuTimer = null;
    var activeIndex = -1;
    var itemEls = [];

    function close() {
      if (closed) return;
      closed = true;
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
      if (submenuTimer) clearTimeout(submenuTimer);
      if (submenuEl && submenuEl.parentNode) submenuEl.parentNode.removeChild(submenuEl);
      submenuEl = null;
      if (root.parentNode) root.parentNode.removeChild(root);
      if (openMenuClose === close) openMenuClose = null;
    }

    function onOutside(e) {
      if (root.contains(e.target)) return;
      if (submenuEl && submenuEl.contains(e.target)) return;
      close();
    }

    function setActive(i) {
      activeIndex = i;
      itemEls.forEach(function (entry, j) {
        entry.node.classList.toggle('active', j === i && !entry.item.disabled);
      });
    }

    function movableIndexes() {
      var out = [];
      itemEls.forEach(function (entry, j) {
        if (!entry.item.sep && !entry.item.disabled) out.push(j);
      });
      return out;
    }

    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      var idxs = movableIndexes();
      if (!idxs.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        var pos = idxs.indexOf(activeIndex);
        if (e.key === 'ArrowDown') pos = pos < 0 ? 0 : (pos + 1) % idxs.length;
        else pos = pos < 0 ? idxs.length - 1 : (pos - 1 + idxs.length) % idxs.length;
        setActive(idxs[pos]);
        hideSubmenu();
      } else if (e.key === 'Enter' || e.key === ' ') {
        if (activeIndex >= 0) {
          e.preventDefault();
          activate(itemEls[activeIndex].item, itemEls[activeIndex].node);
        }
      } else if (e.key === 'ArrowRight' && activeIndex >= 0) {
        var item = itemEls[activeIndex].item;
        if (item.submenu && item.submenu.length) {
          e.preventDefault();
          showSubmenu(item, itemEls[activeIndex].node);
        }
      } else if (e.key === 'ArrowLeft') {
        hideSubmenu();
      }
    }

    function hideSubmenu() {
      if (submenuTimer) { clearTimeout(submenuTimer); submenuTimer = null; }
      if (submenuEl && submenuEl.parentNode) submenuEl.parentNode.removeChild(submenuEl);
      submenuEl = null;
    }

    function buildItems(container, list, isSub) {
      list.forEach(function (item) {
        if (!item) return;
        if (item.sep) {
          container.appendChild(el('div', 'kos-menu-sep'));
          if (!isSub) itemEls.push({ item: item, node: container.lastChild });
          return;
        }
        var row = el('div', 'kos-menu-item' +
          (item.disabled ? ' disabled' : '') +
          (item.danger ? ' danger' : '') +
          (item.checked ? ' checked' : ''));
        row.setAttribute('role', 'menuitem');
        row.style.display = 'flex';
        row.style.alignItems = 'center';
        row.style.gap = '8px';
        if (item.disabled) row.style.opacity = '0.45';

        var check = el('span', 'kos-menu-check', item.checked ? '✓' : '');
        check.style.width = '14px';
        check.style.flex = '0 0 auto';
        check.style.textAlign = 'center';
        var icon = el('span', 'kos-menu-icon', item.icon || '');
        icon.style.width = '20px';
        icon.style.flex = '0 0 auto';
        icon.style.textAlign = 'center';
        var label = el('span', 'kos-menu-label', item.label || '');
        label.style.flex = '1 1 auto';
        label.style.whiteSpace = 'nowrap';
        row.appendChild(check);
        row.appendChild(icon);
        row.appendChild(label);
        if (item.shortcut) {
          var sc = el('span', 'kos-menu-shortcut', item.shortcut);
          sc.style.opacity = '0.6';
          sc.style.fontSize = '0.85em';
          sc.style.marginLeft = '16px';
          row.appendChild(sc);
        }
        if (item.submenu && item.submenu.length) {
          row.appendChild(el('span', 'kos-menu-arrow', '▸'));
        }
        container.appendChild(row);
        if (!isSub) itemEls.push({ item: item, node: row });

        row.addEventListener('pointerenter', function () {
          if (!isSub) setActive(itemEls.findIndex(function (en) { return en.node === row; }));
          if (submenuTimer) { clearTimeout(submenuTimer); submenuTimer = null; }
          if (item.submenu && item.submenu.length && !item.disabled) {
            submenuTimer = setTimeout(function () { showSubmenu(item, row); }, 160);
          } else if (!isSub) {
            submenuTimer = setTimeout(hideSubmenu, 220);
          }
        });
        row.addEventListener('click', function (e) {
          e.stopPropagation();
          if (item.disabled) return;
          if (item.submenu && item.submenu.length) { showSubmenu(item, row); return; }
          activate(item, row);
        });
      });
    }

    function activate(item, row) {
      if (item.disabled) return;
      if (item.submenu && item.submenu.length) { showSubmenu(item, row); return; }
      close();
      if (typeof item.onClick === 'function') {
        try { item.onClick(); } catch (e) { /* app 錯誤不往外拋 */ }
      }
    }

    function showSubmenu(item, anchorRow) {
      hideSubmenu();
      submenuEl = el('div', 'kos-menu kos-submenu');
      submenuEl.setAttribute('role', 'menu');
      submenuEl.style.position = 'fixed';
      submenuEl.style.zIndex = '10051';
      submenuEl.style.minWidth = '180px';
      submenuEl.style.boxSizing = 'border-box';
      buildItems(submenuEl, item.submenu, true);
      document.body.appendChild(submenuEl);
      var a = anchorRow.getBoundingClientRect();
      var sw = submenuEl.offsetWidth, sh = submenuEl.offsetHeight;
      var sx = a.right - 2;
      if (sx + sw > window.innerWidth - 4) sx = a.left - sw + 2;
      var sy = clampNum(a.top - 4, 4, Math.max(4, window.innerHeight - sh - 4));
      submenuEl.style.left = Math.max(4, sx) + 'px';
      submenuEl.style.top = sy + 'px';
      // 子選單內的點擊也算選單內部
      submenuEl.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    }

    buildItems(root, items, false);
    document.body.appendChild(root);
    var mw = root.offsetWidth, mh = root.offsetHeight;
    root.style.left = clampNum(x, 4, Math.max(4, window.innerWidth - mw - 4)) + 'px';
    root.style.top = clampNum(y, 4, Math.max(4, window.innerHeight - mh - 4)) + 'px';

    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    openMenuClose = close;
    return close;
  }

  function attachContextMenu(target, itemsFn) {
    if (!target || !target.addEventListener) return function () {};
    function handler(e) {
      var items = typeof itemsFn === 'function' ? itemsFn(e) : itemsFn;
      if (!items || !items.length) return;
      e.preventDefault();
      e.stopPropagation();
      menu(e.clientX, e.clientY, items);
    }
    target.addEventListener('contextmenu', handler);
    return function detach() { target.removeEventListener('contextmenu', handler); };
  }

  // ---------- 對話框 ----------
  function dialog(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var overlay = el('div', 'kos-dialog-overlay');
      overlay.style.position = 'fixed';
      overlay.style.inset = '0';
      overlay.style.zIndex = '10100';
      overlay.style.display = 'flex';
      overlay.style.alignItems = 'center';
      overlay.style.justifyContent = 'center';
      overlay.style.padding = '16px';
      overlay.style.boxSizing = 'border-box';

      var box = el('div', 'kos-dialog');
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      box.style.boxSizing = 'border-box';
      box.style.width = (opts.width ? opts.width + 'px' : '420px');
      box.style.maxWidth = 'calc(100vw - 32px)';
      box.style.maxHeight = 'calc(100vh - 48px)';
      box.style.display = 'flex';
      box.style.flexDirection = 'column';

      var titleEl = el('div', 'kos-dialog-title', opts.title || '訊息');
      var bodyEl = el('div', 'kos-dialog-body');
      bodyEl.style.overflow = 'auto';
      if (opts.body instanceof HTMLElement) bodyEl.appendChild(opts.body);
      else if (opts.body !== undefined && opts.body !== null) {
        var p = el('div', '', String(opts.body));
        p.style.whiteSpace = 'pre-wrap';
        p.style.lineHeight = '1.6';
        bodyEl.appendChild(p);
      }

      var btnsEl = el('div', 'kos-dialog-btns');
      btnsEl.style.display = 'flex';
      btnsEl.style.gap = '8px';
      btnsEl.style.justifyContent = 'flex-end';
      btnsEl.style.flexWrap = 'wrap';

      var buttons = (opts.buttons && opts.buttons.length)
        ? opts.buttons
        : [{ label: '確定', kind: 'primary', value: true }];

      var settled = false;
      var previouslyFocused = document.activeElement;

      function finish(value) {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKey, true);
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        if (previouslyFocused && previouslyFocused.focus) {
          try { previouslyFocused.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
        }
        resolve(value);
      }

      var primaryBtn = null;
      buttons.forEach(function (b) {
        var cls = 'kos-btn' +
          (b.kind === 'primary' ? ' kos-btn-primary' : '') +
          (b.kind === 'danger' ? ' kos-btn-danger' : '');
        var btn = el('button', cls, b.label || '確定');
        btn.type = 'button';
        if (b.kind === 'primary') primaryBtn = btn;
        btn.addEventListener('click', function () {
          var v = b.value !== undefined ? b.value : b.label;
          if (typeof opts.onButton === 'function') {
            var r;
            try { r = opts.onButton(v, bodyEl); } catch (e) { r = undefined; }
            if (r === false) return; // 驗證未過，保持開啟
          }
          finish(v);
        });
        btnsEl.appendChild(btn);
      });

      function focusables() {
        return Array.prototype.slice.call(box.querySelectorAll(
          'input, select, textarea, button, [tabindex]:not([tabindex="-1"])'
        )).filter(function (n) { return !n.disabled && n.offsetParent !== null; });
      }

      function onKey(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        } else if (e.key === 'Enter') {
          var tag = document.activeElement && document.activeElement.tagName;
          if (tag === 'TEXTAREA' || tag === 'SELECT') return;
          if (tag === 'BUTTON') return; // 讓按鈕本身處理
          if (primaryBtn) {
            e.preventDefault();
            primaryBtn.click();
          }
        } else if (e.key === 'Tab') {
          // 輕量焦點圈：Tab 不離開對話框
          var list = focusables();
          if (!list.length) return;
          var first = list[0], last = list[list.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault(); last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault(); first.focus();
          }
        }
      }

      overlay.addEventListener('pointerdown', function (e) {
        if (e.target === overlay && opts.dismissOnOverlay !== false) finish(null);
      });
      document.addEventListener('keydown', onKey, true);

      box.appendChild(titleEl);
      box.appendChild(bodyEl);
      box.appendChild(btnsEl);
      overlay.appendChild(box);
      document.body.appendChild(overlay);

      // 初始焦點：第一個輸入欄，否則主要按鈕
      var firstInput = bodyEl.querySelector('input, select, textarea');
      var target = firstInput || primaryBtn || btnsEl.querySelector('button');
      if (target) {
        try { target.focus({ preventScroll: true }); } catch (e) { target.focus(); }
        if (target.select && target.tagName === 'INPUT') target.select();
      }
    });
  }

  function alertBox(title, msg) {
    return dialog({
      title: title || '提示',
      body: msg === undefined ? '' : String(msg),
      buttons: [{ label: '確定', kind: 'primary', value: true }]
    }).then(function () { return true; });
  }

  function confirmBox(title, msg, opts) {
    opts = opts || {};
    return dialog({
      title: title || '確認',
      body: msg === undefined ? '' : String(msg),
      buttons: [
        { label: opts.cancelLabel || '取消', kind: 'default', value: false },
        { label: opts.okLabel || '確定', kind: opts.danger ? 'danger' : 'primary', value: true }
      ]
    }).then(function (v) { return v === true; });
  }

  function promptBox(title, label, initial) {
    var wrap = el('div');
    if (label) {
      var lab = el('label', '', label);
      lab.style.display = 'block';
      lab.style.marginBottom = '8px';
      wrap.appendChild(lab);
    }
    var input = el('input', 'kos-input');
    input.type = 'text';
    input.value = initial === undefined || initial === null ? '' : String(initial);
    input.style.width = '100%';
    input.style.boxSizing = 'border-box';
    wrap.appendChild(input);
    return dialog({
      title: title || '輸入',
      body: wrap,
      buttons: [
        { label: '取消', kind: 'default', value: null },
        { label: '確定', kind: 'primary', value: '__ok__' }
      ]
    }).then(function (v) {
      return v === '__ok__' ? input.value : null;
    });
  }

  function formDialog(opts) {
    opts = opts || {};
    var fields = opts.fields || [];
    var wrap = el('div', 'kos-form');
    var inputs = {};
    var errorEl = el('div', 'kos-form-error', '');
    errorEl.style.color = '#ff6b81';
    errorEl.style.minHeight = '1.2em';
    errorEl.style.marginTop = '6px';
    errorEl.style.fontSize = '0.9em';

    fields.forEach(function (f) {
      var row = el('div', 'kos-form-row');
      row.style.display = 'flex';
      row.style.alignItems = 'center';
      row.style.gap = '10px';
      row.style.marginBottom = '10px';
      var lab = el('label', '', f.label || f.key);
      lab.style.flex = '0 0 34%';
      lab.style.textAlign = 'right';
      row.appendChild(lab);

      var input;
      var type = f.type || 'text';
      if (type === 'select') {
        input = el('select', 'kos-input');
        (f.options || []).forEach(function (o) {
          var opt = document.createElement('option');
          if (o !== null && typeof o === 'object') {
            opt.value = String(o.value);
            opt.textContent = String(o.label !== undefined ? o.label : o.value);
          } else {
            opt.value = String(o);
            opt.textContent = String(o);
          }
          input.appendChild(opt);
        });
        if (f.value !== undefined) input.value = String(f.value);
      } else if (type === 'checkbox') {
        input = el('input');
        input.type = 'checkbox';
        input.checked = !!f.value;
      } else if (type === 'range') {
        var rangeWrap = el('div');
        rangeWrap.style.display = 'flex';
        rangeWrap.style.alignItems = 'center';
        rangeWrap.style.gap = '8px';
        rangeWrap.style.flex = '1 1 auto';
        input = el('input', 'kos-input');
        input.type = 'range';
        if (f.min !== undefined) input.min = f.min;
        if (f.max !== undefined) input.max = f.max;
        if (f.step !== undefined) input.step = f.step;
        input.value = f.value !== undefined ? f.value : (f.min || 0);
        input.style.flex = '1 1 auto';
        var readout = el('span', '', String(input.value));
        readout.style.minWidth = '36px';
        readout.style.textAlign = 'right';
        input.addEventListener('input', function () { readout.textContent = input.value; });
        rangeWrap.appendChild(input);
        rangeWrap.appendChild(readout);
        row.appendChild(rangeWrap);
        inputs[f.key] = { input: input, field: f };
        wrap.appendChild(row);
        return;
      } else {
        input = el('input', 'kos-input');
        input.type = type === 'color' ? 'color' : (type === 'number' ? 'number' : 'text');
        if (f.min !== undefined) input.min = f.min;
        if (f.max !== undefined) input.max = f.max;
        if (f.step !== undefined) input.step = f.step;
        if (f.placeholder) input.placeholder = f.placeholder;
        input.value = f.value !== undefined && f.value !== null ? String(f.value) : '';
      }
      if (type !== 'checkbox') {
        input.style.flex = '1 1 auto';
        input.style.boxSizing = 'border-box';
        input.style.minWidth = '0';
      }
      row.appendChild(input);
      inputs[f.key] = { input: input, field: f };
      wrap.appendChild(row);
    });
    wrap.appendChild(errorEl);

    function collect() {
      var values = {};
      for (var key in inputs) {
        if (!Object.prototype.hasOwnProperty.call(inputs, key)) continue;
        var entry = inputs[key];
        var f = entry.field, input = entry.input;
        var type = f.type || 'text';
        if (type === 'checkbox') {
          values[key] = !!input.checked;
        } else if (type === 'number' || type === 'range') {
          var n = Number(input.value);
          if (input.value === '' || isNaN(n)) {
            return { error: '「' + (f.label || key) + '」必須是數字' };
          }
          if (f.min !== undefined && n < f.min) {
            return { error: '「' + (f.label || key) + '」不可小於 ' + f.min };
          }
          if (f.max !== undefined && n > f.max) {
            return { error: '「' + (f.label || key) + '」不可大於 ' + f.max };
          }
          values[key] = n;
        } else {
          values[key] = input.value;
          if (f.required && String(input.value).trim() === '') {
            return { error: '「' + (f.label || key) + '」不可空白' };
          }
        }
      }
      return { values: values };
    }

    var result = null;
    return dialog({
      title: opts.title || '表單',
      body: wrap,
      width: opts.width,
      buttons: [
        { label: opts.cancelLabel || '取消', kind: 'default', value: null },
        { label: opts.submitLabel || '確定', kind: 'primary', value: '__submit__' }
      ],
      onButton: function (v) {
        if (v !== '__submit__') return true;
        var collected = collect();
        if (collected.error) {
          errorEl.textContent = '⚠️ ' + collected.error;
          return false;
        }
        errorEl.textContent = '';
        result = collected.values;
        return true;
      }
    }).then(function (v) {
      return v === '__submit__' ? result : null;
    });
  }

  // ---------- Toast ----------
  function toastWrap() {
    var wrap = document.querySelector('.kos-toast-wrap');
    if (!wrap) {
      wrap = el('div', 'kos-toast-wrap');
      wrap.style.position = 'fixed';
      wrap.style.top = '14px';
      wrap.style.right = '14px';
      wrap.style.zIndex = '10200';
      wrap.style.display = 'flex';
      wrap.style.flexDirection = 'column';
      wrap.style.gap = '8px';
      wrap.style.maxWidth = 'min(340px, calc(100vw - 28px))';
      document.body.appendChild(wrap);
    }
    return wrap;
  }

  function toast(title, body, icon) {
    var wrap = toastWrap();
    var node = el('div', 'kos-toast');
    node.setAttribute('role', 'status');
    node.style.display = 'flex';
    node.style.gap = '10px';
    node.style.alignItems = 'flex-start';
    node.style.cursor = 'pointer';
    node.style.boxSizing = 'border-box';
    node.style.opacity = '0';
    node.style.transform = 'translateX(24px)';
    node.style.transition = 'opacity 200ms ease, transform 200ms ease';

    var iconEl = el('span', 'kos-toast-icon', icon || '🔔');
    iconEl.style.fontSize = '20px';
    iconEl.style.flex = '0 0 auto';
    var textWrap = el('div');
    textWrap.style.flex = '1 1 auto';
    textWrap.style.minWidth = '0';
    var titleEl = el('div', 'kos-toast-title', title || '');
    titleEl.style.fontWeight = '700';
    textWrap.appendChild(titleEl);
    if (body) {
      var bodyEl = el('div', 'kos-toast-body', String(body));
      bodyEl.style.opacity = '0.85';
      bodyEl.style.fontSize = '0.92em';
      bodyEl.style.lineHeight = '1.45';
      bodyEl.style.wordBreak = 'break-word';
      textWrap.appendChild(bodyEl);
    }
    var closeBtn = el('span', 'kos-toast-close', '✕');
    closeBtn.style.opacity = '0.6';
    closeBtn.style.flex = '0 0 auto';
    node.appendChild(iconEl);
    node.appendChild(textWrap);
    node.appendChild(closeBtn);
    wrap.appendChild(node);

    // 同時最多顯示 5 則，舊的先移除
    while (wrap.children.length > 5) wrap.removeChild(wrap.firstChild);

    var dismissed = false;
    var timer = null;
    function dismiss() {
      if (dismissed) return;
      dismissed = true;
      if (timer) clearTimeout(timer);
      node.style.opacity = '0';
      node.style.transform = 'translateX(24px)';
      setTimeout(function () {
        if (node.parentNode) node.parentNode.removeChild(node);
      }, 210);
    }
    node.addEventListener('click', dismiss);
    requestAnimationFrame(function () {
      node.style.opacity = '1';
      node.style.transform = 'translateX(0)';
    });
    timer = setTimeout(dismiss, 4500);
    return dismiss;
  }

  // ---------- Tooltip ----------
  var tooltipEl = null;
  var tooltipTimer = null;

  function hideTooltip() {
    if (tooltipTimer) { clearTimeout(tooltipTimer); tooltipTimer = null; }
    if (tooltipEl && tooltipEl.parentNode) tooltipEl.parentNode.removeChild(tooltipEl);
    tooltipEl = null;
  }

  function tooltip(target, text) {
    if (!target || !target.addEventListener) return function () {};
    function show() {
      hideTooltip();
      tooltipTimer = setTimeout(function () {
        tooltipEl = el('div', 'kos-tooltip', text);
        tooltipEl.style.position = 'fixed';
        tooltipEl.style.zIndex = '10300';
        tooltipEl.style.pointerEvents = 'none';
        tooltipEl.style.maxWidth = '280px';
        document.body.appendChild(tooltipEl);
        var r = target.getBoundingClientRect();
        var tw = tooltipEl.offsetWidth, th = tooltipEl.offsetHeight;
        var tx = clampNum(r.left + r.width / 2 - tw / 2, 6, Math.max(6, window.innerWidth - tw - 6));
        var ty = r.top - th - 8;
        if (ty < 6) ty = r.bottom + 8;
        tooltipEl.style.left = tx + 'px';
        tooltipEl.style.top = ty + 'px';
      }, 450);
    }
    target.addEventListener('pointerenter', show);
    target.addEventListener('pointerleave', hideTooltip);
    target.addEventListener('pointerdown', hideTooltip);
    target.addEventListener('focus', show);
    target.addEventListener('blur', hideTooltip);
    return function detach() {
      target.removeEventListener('pointerenter', show);
      target.removeEventListener('pointerleave', hideTooltip);
      target.removeEventListener('pointerdown', hideTooltip);
      target.removeEventListener('focus', show);
      target.removeEventListener('blur', hideTooltip);
      hideTooltip();
    };
  }

  // ---------- Canvas 圖表 ----------
  function setupCanvas(canvas) {
    var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    var cssW = canvas.clientWidth || canvas.width || 480;
    var cssH = canvas.clientHeight || canvas.height || 300;
    if (!canvas.style.width && canvas.width) cssW = canvas.width;
    if (!canvas.style.height && canvas.height) cssH = canvas.height;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    var ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx: ctx, w: cssW, h: cssH, dpr: dpr };
  }

  function niceCeil(v) {
    if (v <= 0) return 1;
    var pow = Math.pow(10, Math.floor(Math.log10(v)));
    var n = v / pow;
    var nice = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
    return nice * pow;
  }

  function chartTextColor() {
    // 依主題猜測文字色：讀 body 計算色，失敗用灰
    try {
      var c = getComputedStyle(document.body).color;
      if (c) return c;
    } catch (e) { /* ignore */ }
    return '#c8d0dc';
  }

  function chart(canvas, opts) {
    opts = opts || {};
    if (!canvas || !canvas.getContext) return;
    var type = opts.type || 'bar';
    var data = (opts.data || []).map(function (d, i) {
      if (typeof d === 'number') return { label: String(i + 1), value: d };
      return {
        label: d.label !== undefined ? String(d.label) : String(i + 1),
        value: Number(d.value) || 0,
        color: d.color
      };
    });
    var colors = opts.colors && opts.colors.length ? opts.colors : PALETTE;
    data.forEach(function (d, i) { if (!d.color) d.color = colors[i % colors.length]; });

    var s = setupCanvas(canvas);
    if (!s) return;
    var ctx = s.ctx, W = s.w, H = s.h;
    var fg = chartTextColor();
    var grid = withAlpha('#8a97a8', 0.25);
    ctx.clearRect(0, 0, W, H);
    ctx.font = '12px system-ui, "Noto Sans TC", sans-serif';
    ctx.fillStyle = fg;

    var titleH = opts.title ? 26 : 8;
    if (opts.title) {
      ctx.font = 'bold 15px system-ui, "Noto Sans TC", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(opts.title), W / 2, 14);
      ctx.font = '12px system-ui, "Noto Sans TC", sans-serif';
    }

    var hasData = data.length > 0 && data.some(function (d) { return d.value !== 0; });
    if (!data.length) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.globalAlpha = 0.65;
      ctx.fillText('（無資料）', W / 2, H / 2);
      ctx.globalAlpha = 1;
      return;
    }

    if (type === 'pie') {
      drawPie(ctx, data, W, H, titleH, fg, hasData);
      return;
    }

    // bar / line 共用座標系
    var padL = 52, padR = 14, padT = titleH + 8, padB = 34;
    var plotW = Math.max(40, W - padL - padR);
    var plotH = Math.max(40, H - padT - padB);
    var maxV = Math.max.apply(null, data.map(function (d) { return d.value; }).concat([0]));
    var minV = Math.min.apply(null, data.map(function (d) { return d.value; }).concat([0]));
    var top = niceCeil(maxV);
    var bottom = minV < 0 ? -niceCeil(-minV) : 0;
    if (top === bottom) top = bottom + 1;
    var yFor = function (v) { return padT + plotH - ((v - bottom) / (top - bottom)) * plotH; };
    var zeroY = yFor(0);

    // 格線 + Y 軸刻度
    var ticks = 5;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (var t = 0; t <= ticks; t++) {
      var v = bottom + (top - bottom) * t / ticks;
      var y = yFor(v);
      ctx.strokeStyle = grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.fillStyle = fg;
      ctx.globalAlpha = 0.75;
      ctx.fillText(fmt.number(v), padL - 6, y);
      ctx.globalAlpha = 1;
    }
    // 零線加粗
    ctx.strokeStyle = withAlpha('#8a97a8', 0.7);
    ctx.beginPath();
    ctx.moveTo(padL, zeroY);
    ctx.lineTo(padL + plotW, zeroY);
    ctx.stroke();

    if (opts.yLabel) {
      ctx.save();
      ctx.translate(14, padT + plotH / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = 'center';
      ctx.globalAlpha = 0.8;
      ctx.fillText(String(opts.yLabel), 0, 0);
      ctx.restore();
      ctx.globalAlpha = 1;
    }

    var slot = plotW / data.length;
    var labelEvery = Math.ceil(data.length / Math.max(1, Math.floor(plotW / 46)));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    if (type === 'bar') {
      var barW = Math.max(3, Math.min(56, slot * 0.62));
      data.forEach(function (d, i) {
        var cx = padL + slot * i + slot / 2;
        var yv = yFor(d.value);
        var yTop = Math.min(yv, zeroY);
        var bh = Math.max(1, Math.abs(zeroY - yv));
        ctx.fillStyle = d.color;
        ctx.fillRect(cx - barW / 2, yTop, barW, bh);
        ctx.fillStyle = shade(d.color, -18);
        ctx.fillRect(cx - barW / 2, yTop, barW, Math.min(3, bh));
        // 數值標籤
        ctx.fillStyle = fg;
        ctx.textBaseline = d.value >= 0 ? 'bottom' : 'top';
        ctx.fillText(fmt.number(d.value), cx, d.value >= 0 ? yTop - 2 : yTop + bh + 2);
        ctx.textBaseline = 'top';
        if (i % labelEvery === 0) {
          ctx.globalAlpha = 0.85;
          ctx.fillText(truncateLabel(d.label, slot), cx, padT + plotH + 6);
          ctx.globalAlpha = 1;
        }
      });
    } else { // line
      var pts = data.map(function (d, i) {
        return {
          x: data.length === 1 ? padL + plotW / 2 : padL + (plotW * i) / (data.length - 1),
          y: yFor(d.value),
          d: d
        };
      });
      var lineColor = (opts.colors && opts.colors[0]) || data[0].color || PALETTE[0];
      // 面積填色
      ctx.beginPath();
      pts.forEach(function (p, i) { if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); });
      ctx.lineTo(pts[pts.length - 1].x, zeroY);
      ctx.lineTo(pts[0].x, zeroY);
      ctx.closePath();
      ctx.fillStyle = withAlpha(lineColor, 0.18);
      ctx.fill();
      // 折線
      ctx.beginPath();
      pts.forEach(function (p, i) { if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); });
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = 2.2;
      ctx.lineJoin = 'round';
      ctx.stroke();
      // 點 + 標籤
      pts.forEach(function (p, i) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3.4, 0, Math.PI * 2);
        ctx.fillStyle = p.d.color;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        if (i % labelEvery === 0 || i === pts.length - 1) {
          ctx.fillStyle = fg;
          ctx.globalAlpha = 0.85;
          ctx.fillText(truncateLabel(p.d.label, Math.max(slot, 40)), p.x, padT + plotH + 6);
          ctx.globalAlpha = 1;
        }
      });
    }
  }

  function truncateLabel(label, slotPx) {
    var maxChars = Math.max(2, Math.floor(slotPx / 11));
    label = String(label);
    return label.length > maxChars ? label.slice(0, maxChars - 1) + '…' : label;
  }

  function drawPie(ctx, data, W, H, titleH, fg, hasData) {
    var legendW = Math.min(170, Math.max(110, W * 0.34));
    var cx = (W - legendW) / 2;
    var cy = titleH + (H - titleH) / 2;
    var radius = Math.max(30, Math.min((W - legendW) / 2, (H - titleH) / 2) - 14);
    var total = data.reduce(function (sum, d) { return sum + Math.max(0, d.value); }, 0);
    if (!hasData || total <= 0) {
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.strokeStyle = withAlpha('#8a97a8', 0.5);
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.globalAlpha = 0.65;
      ctx.fillText('（無資料）', cx, cy);
      ctx.globalAlpha = 1;
      return;
    }
    var angle = -Math.PI / 2;
    data.forEach(function (d) {
      var sweep = (Math.max(0, d.value) / total) * Math.PI * 2;
      if (sweep <= 0) return;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, radius, angle, angle + sweep);
      ctx.closePath();
      ctx.fillStyle = d.color;
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.25)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      // 佔比夠大才在扇形上標百分比
      var pct = d.value / total;
      if (pct >= 0.06) {
        var mid = angle + sweep / 2;
        var lx = cx + Math.cos(mid) * radius * 0.66;
        var ly = cy + Math.sin(mid) * radius * 0.66;
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = 'bold 12px system-ui, sans-serif';
        ctx.fillText(Math.round(pct * 100) + '%', lx, ly);
        ctx.font = '12px system-ui, "Noto Sans TC", sans-serif';
      }
      angle += sweep;
    });
    // 圖例
    var lx0 = W - legendW + 10;
    var ly0 = titleH + 12;
    var rowH = 20;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    data.forEach(function (d, i) {
      var y = ly0 + i * rowH;
      if (y > H - 10) return;
      ctx.fillStyle = d.color;
      ctx.fillRect(lx0, y - 6, 12, 12);
      ctx.fillStyle = fg;
      var pctTxt = total > 0 ? ' (' + Math.round((d.value / total) * 100) + '%)' : '';
      ctx.fillText(truncateLabel(d.label, legendW - 70) + ' ' + fmt.number(d.value) + pctTxt, lx0 + 18, y);
    });
  }

  function sparkline(canvas, values, color) {
    if (!canvas || !canvas.getContext) return;
    values = (values || []).map(function (v) { return Number(v) || 0; });
    var s = setupCanvas(canvas);
    if (!s) return;
    var ctx = s.ctx, W = s.w, H = s.h;
    ctx.clearRect(0, 0, W, H);
    if (values.length < 2) {
      ctx.strokeStyle = withAlpha(color || PALETTE[0], 0.5);
      ctx.beginPath();
      ctx.moveTo(0, H / 2);
      ctx.lineTo(W, H / 2);
      ctx.stroke();
      return;
    }
    var max = Math.max.apply(null, values);
    var min = Math.min.apply(null, values);
    if (max === min) { max += 1; min -= 1; }
    var pad = 2;
    var pts = values.map(function (v, i) {
      return {
        x: pad + (W - pad * 2) * i / (values.length - 1),
        y: pad + (H - pad * 2) * (1 - (v - min) / (max - min))
      };
    });
    var c = color || PALETTE[0];
    ctx.beginPath();
    pts.forEach(function (p, i) { if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); });
    ctx.lineTo(pts[pts.length - 1].x, H - pad);
    ctx.lineTo(pts[0].x, H - pad);
    ctx.closePath();
    ctx.fillStyle = withAlpha(c, 0.2);
    ctx.fill();
    ctx.beginPath();
    pts.forEach(function (p, i) { if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); });
    ctx.strokeStyle = c;
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    ctx.stroke();
    var last = pts[pts.length - 1];
    ctx.beginPath();
    ctx.arc(last.x, last.y, 2.4, 0, Math.PI * 2);
    ctx.fillStyle = c;
    ctx.fill();
  }

  // ---------- 表格 / 分頁 / 工具列 / 進度 ----------
  function table(cols, rows) {
    var tbl = el('table', 'kos-table');
    tbl.style.borderCollapse = 'collapse';
    tbl.style.width = '100%';
    var thead = el('thead');
    var hrow = el('tr');
    (cols || []).forEach(function (c) {
      var label = (c !== null && typeof c === 'object') ? (c.label || c.key || '') : c;
      var th = el('th', '', String(label));
      th.style.textAlign = (c && c.align) || 'left';
      th.style.padding = '6px 10px';
      th.style.borderBottom = '2px solid rgba(138,151,168,0.45)';
      th.style.whiteSpace = 'nowrap';
      hrow.appendChild(th);
    });
    thead.appendChild(hrow);
    tbl.appendChild(thead);
    var tbody = el('tbody');
    (rows || []).forEach(function (row, ri) {
      var tr = el('tr');
      if (ri % 2 === 1) tr.style.background = 'rgba(138,151,168,0.08)';
      (cols || []).forEach(function (c, ci) {
        var value;
        if (Array.isArray(row)) value = row[ci];
        else if (c !== null && typeof c === 'object' && c.key) value = row[c.key];
        else value = row[c];
        var td = el('td');
        td.style.padding = '5px 10px';
        td.style.borderBottom = '1px solid rgba(138,151,168,0.22)';
        td.style.textAlign = (c && c.align) || (typeof value === 'number' ? 'right' : 'left');
        if (value instanceof HTMLElement) td.appendChild(value);
        else td.textContent = value === undefined || value === null ? '' : String(value);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    if (!rows || !rows.length) {
      var emptyTr = el('tr');
      var emptyTd = el('td', '', '（無資料）');
      emptyTd.colSpan = Math.max(1, (cols || []).length);
      emptyTd.style.textAlign = 'center';
      emptyTd.style.opacity = '0.6';
      emptyTd.style.padding = '14px';
      emptyTr.appendChild(emptyTd);
      tbody.appendChild(emptyTr);
    }
    tbl.appendChild(tbody);
    return tbl;
  }

  function tabs(container, tabDefs, onSelect) {
    var bar = el('div', 'kos-tabs');
    bar.style.display = 'flex';
    bar.style.gap = '2px';
    bar.style.flexWrap = 'wrap';
    var buttons = {};
    var current = null;
    function select(id, silent) {
      current = id;
      Object.keys(buttons).forEach(function (k) {
        buttons[k].classList.toggle('active', k === id);
        buttons[k].setAttribute('aria-selected', k === id ? 'true' : 'false');
      });
      if (!silent && typeof onSelect === 'function') onSelect(id);
    }
    (tabDefs || []).forEach(function (t) {
      var btn = el('button', 'kos-tab');
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.textContent = (t.icon ? t.icon + ' ' : '') + (t.label || t.id);
      btn.addEventListener('click', function () { select(t.id); });
      buttons[t.id] = btn;
      bar.appendChild(btn);
    });
    if (container) container.appendChild(bar);
    if (tabDefs && tabDefs.length) select(tabDefs[0].id, true);
    return {
      el: bar,
      select: function (id) { select(id); },
      current: function () { return current; }
    };
  }

  function toolbar(container, buttons) {
    var bar = el('div', 'kos-toolbar');
    bar.style.display = 'flex';
    bar.style.gap = '6px';
    bar.style.alignItems = 'center';
    bar.style.flexWrap = 'wrap';
    (buttons || []).forEach(function (b) {
      if (!b) return;
      if (b.sep) {
        var sep = el('span', 'kos-toolbar-sep');
        sep.style.width = '1px';
        sep.style.alignSelf = 'stretch';
        sep.style.background = 'rgba(138,151,168,0.4)';
        sep.style.margin = '2px 2px';
        bar.appendChild(sep);
        return;
      }
      if (b.el instanceof HTMLElement) { bar.appendChild(b.el); return; }
      var btn = el('button', 'kos-btn' + (b.kind === 'primary' ? ' kos-btn-primary' : '') +
        (b.kind === 'danger' ? ' kos-btn-danger' : '') + (b.active ? ' active' : ''));
      btn.type = 'button';
      btn.textContent = (b.icon ? b.icon + ' ' : '') + (b.label || '');
      if (b.title) { btn.title = b.title; tooltip(btn, b.title); }
      if (b.disabled) btn.disabled = true;
      btn.addEventListener('click', function () {
        if (typeof b.onClick === 'function') b.onClick(btn);
      });
      bar.appendChild(btn);
    });
    if (container) container.appendChild(bar);
    return bar;
  }

  function progressBar() {
    var wrap = el('div', 'kos-progress');
    wrap.style.position = 'relative';
    wrap.style.height = '18px';
    wrap.style.borderRadius = '9px';
    wrap.style.background = 'rgba(138,151,168,0.25)';
    wrap.style.overflow = 'hidden';
    wrap.style.minWidth = '120px';
    var fill = el('div', 'kos-progress-fill');
    fill.style.height = '100%';
    fill.style.width = '0%';
    fill.style.background = PALETTE[0];
    fill.style.borderRadius = '9px';
    fill.style.transition = 'width 180ms ease';
    var label = el('div', 'kos-progress-label', '');
    label.style.position = 'absolute';
    label.style.inset = '0';
    label.style.display = 'flex';
    label.style.alignItems = 'center';
    label.style.justifyContent = 'center';
    label.style.fontSize = '11px';
    label.style.fontWeight = '600';
    label.style.textShadow = '0 1px 2px rgba(0,0,0,0.45)';
    wrap.appendChild(fill);
    wrap.appendChild(label);
    return {
      el: wrap,
      set: function (pct, text) {
        var p = clampNum(Number(pct) || 0, 0, 100);
        fill.style.width = p + '%';
        fill.style.background = p >= 100 ? PALETTE[2] : (p >= 85 ? PALETTE[1] : PALETTE[0]);
        label.textContent = text !== undefined ? String(text) : Math.round(p) + '%';
      }
    };
  }

  function spinner(text) {
    var wrap = el('div', 'kos-spinner-wrap');
    wrap.style.display = 'flex';
    wrap.style.alignItems = 'center';
    wrap.style.gap = '10px';
    wrap.style.padding = '12px';
    var ring = el('div', 'kos-spinner');
    ring.style.width = '22px';
    ring.style.height = '22px';
    ring.style.flex = '0 0 auto';
    ring.style.borderRadius = '50%';
    ring.style.border = '3px solid rgba(138,151,168,0.35)';
    ring.style.borderTopColor = PALETTE[0];
    if (typeof ring.animate === 'function') {
      ring.animate(
        [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
        { duration: 800, iterations: Infinity }
      );
    }
    wrap.appendChild(ring);
    wrap.appendChild(el('span', '', text || '載入中…'));
    return wrap;
  }

  KOS.ui = {
    el: el,
    clear: clear,
    esc: esc,
    menu: menu,
    attachContextMenu: attachContextMenu,
    closeMenu: function () { if (openMenuClose) openMenuClose(); },
    dialog: dialog,
    alert: alertBox,
    confirm: confirmBox,
    prompt: promptBox,
    formDialog: formDialog,
    toast: toast,
    tooltip: tooltip,
    chart: chart,
    sparkline: sparkline,
    table: table,
    tabs: tabs,
    toolbar: toolbar,
    progressBar: progressBar,
    spinner: spinner,
    fmt: fmt,
    PALETTE: PALETTE,
    shade: shade
  };
})();
