/* WhiskyBoss Everything — os2-core.js
   Shared foundation for all os2 modules: defensive wrappers, DOM helpers,
   date/number/color/text/data utilities, validation, 示意 crypto, a settings
   schema helper and the os2 app registry. Exposes KOS.os2.core plus
   KOS.os2.register / KOS.os2.listApps, and registers the os2-launcher app.
   Plain script, no modules, no external dependencies, zh-TW UI.
   Loads headlessly in Node with a stub KOS={} (no document/storage/fs/bus):
   pure logic is exposed first, app registration is guarded at the bottom. */
var KOS = globalThis.KOS || (globalThis.KOS = {});

(function () {
  'use strict';

  KOS.os2 = KOS.os2 || {};
  var os2 = KOS.os2;
  if (!os2.appIds) os2.appIds = [];
  if (!os2._registry) os2._registry = {};

  function isFn(v) { return typeof v === 'function'; }
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function noop() {}

  /* ------------------------------------------------------------------ */
  /* Defensive wrappers: storage (prefix 'os2:')                         */
  /* ------------------------------------------------------------------ */

  var memStore = {}; /* headless fallback when KOS.storage is absent */

  function storeBackend() {
    try {
      if (KOS.storage && isFn(KOS.storage.get) && isFn(KOS.storage.set)) {
        return KOS.storage;
      }
    } catch (e) { /* fall through to memory */ }
    return null;
  }

  var store = {
    prefix: 'os2:',
    get: function (key, fallback) {
      var full = 'os2:' + key;
      var backend = storeBackend();
      try {
        if (backend) {
          var v = backend.get(full, undefined);
          return v === undefined ? fallback : v;
        }
      } catch (e) { /* use memory below */ }
      return hasOwn(memStore, full) ? deepClone(memStore[full]) : fallback;
    },
    set: function (key, value) {
      var full = 'os2:' + key;
      var backend = storeBackend();
      try {
        if (backend) { backend.set(full, value); return true; }
      } catch (e) { /* quota / unavailable: keep a memory copy */ }
      memStore[full] = deepClone(value);
      return false;
    },
    remove: function (key) {
      var full = 'os2:' + key;
      var backend = storeBackend();
      try { if (backend && isFn(backend.remove)) backend.remove(full); }
      catch (e) { /* ignore */ }
      delete memStore[full];
    },
    has: function (key) {
      var sentinel = { __os2_missing: true };
      return store.get(key, sentinel) !== sentinel;
    },
    keys: function () {
      var backend = storeBackend();
      var out = [];
      try {
        if (backend && isFn(backend.keys)) {
          var all = backend.keys() || [];
          for (var i = 0; i < all.length; i++) {
            var k = String(all[i]);
            if (k.indexOf('os2:') === 0) out.push(k.slice(4));
          }
          return out;
        }
      } catch (e) { /* memory below */ }
      for (var m in memStore) {
        if (hasOwn(memStore, m) && m.indexOf('os2:') === 0) out.push(m.slice(4));
      }
      return out;
    },
    clear: function () {
      var ks = store.keys();
      for (var i = 0; i < ks.length; i++) store.remove(ks[i]);
      return ks.length;
    },
    /* Read-modify-write helper; fn receives current value, returns next. */
    update: function (key, fallback, fn) {
      var next = fn(store.get(key, fallback));
      store.set(key, next);
      return next;
    }
  };

  /* ------------------------------------------------------------------ */
  /* Defensive wrappers: virtual filesystem                              */
  /* ------------------------------------------------------------------ */

  function fsBackend() {
    try { return (KOS.fs && isFn(KOS.fs.read)) ? KOS.fs : null; }
    catch (e) { return null; }
  }

  function normalizePath(path) {
    var p = String(path == null ? '/' : path).replace(/\\/g, '/');
    if (p.charAt(0) !== '/') p = '/' + p;
    var parts = p.split('/');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var seg = parts[i];
      if (seg === '' || seg === '.') continue;
      if (seg === '..') { out.pop(); continue; }
      out.push(seg);
    }
    return '/' + out.join('/');
  }

  function baseName(path) {
    var p = normalizePath(path);
    if (p === '/') return '';
    return p.slice(p.lastIndexOf('/') + 1);
  }

  function dirName(path) {
    var p = normalizePath(path);
    var i = p.lastIndexOf('/');
    return i <= 0 ? '/' : p.slice(0, i);
  }

  function extName(path) {
    var name = baseName(path);
    var i = name.lastIndexOf('.');
    return i > 0 ? name.slice(i + 1).toLowerCase() : '';
  }

  function joinPath() {
    var parts = [];
    for (var i = 0; i < arguments.length; i++) {
      if (arguments[i] != null && arguments[i] !== '') parts.push(String(arguments[i]));
    }
    return normalizePath(parts.join('/'));
  }

  var fsx = {
    available: function () { return !!fsBackend(); },
    normalizePath: normalizePath,
    baseName: baseName,
    dirName: dirName,
    extName: extName,
    joinPath: joinPath,
    existsSafe: function (path) {
      var f = fsBackend();
      if (!f) return false;
      try { return !!f.exists(normalizePath(path)); } catch (e) { return false; }
    },
    statSafe: function (path) {
      var f = fsBackend();
      if (!f || !isFn(f.stat)) return null;
      try { return f.stat(normalizePath(path)) || null; } catch (e) { return null; }
    },
    isDir: function (path) {
      var st = fsx.statSafe(path);
      if (!st) return false;
      return st.type === 'dir' || st.isDir === true || st.kind === 'dir';
    },
    readText: function (path, fallback) {
      var f = fsBackend();
      if (!f) return fallback === undefined ? null : fallback;
      try {
        var v = f.read(normalizePath(path));
        return v == null ? (fallback === undefined ? null : fallback) : String(v);
      } catch (e) {
        return fallback === undefined ? null : fallback;
      }
    },
    writeText: function (path, content) {
      var f = fsBackend();
      if (!f || !isFn(f.write)) return false;
      try {
        fsx.ensureDir(dirName(path));
        f.write(normalizePath(path), String(content == null ? '' : content));
        return true;
      } catch (e) { return false; }
    },
    readJSON: function (path, fallback) {
      var text = fsx.readText(path, null);
      if (text == null || text === '') return fallback;
      try { return JSON.parse(text); } catch (e) { return fallback; }
    },
    writeJSON: function (path, value, pretty) {
      var text;
      try { text = JSON.stringify(value, null, pretty === false ? 0 : 2); }
      catch (e) { return false; }
      return fsx.writeText(path, text + '\n');
    },
    ensureDir: function (path) {
      var f = fsBackend();
      if (!f || !isFn(f.mkdir)) return false;
      var p = normalizePath(path);
      if (p === '/') return true;
      var parts = p.split('/').filter(Boolean);
      var cur = '';
      for (var i = 0; i < parts.length; i++) {
        cur += '/' + parts[i];
        if (!fsx.existsSafe(cur)) {
          try { f.mkdir(cur); } catch (e) { /* race or already exists */ }
        }
      }
      return fsx.existsSafe(p);
    },
    /* Always returns an array of {name, path, type, size, mtime} entries,
       whatever shape the underlying fs.list happens to return. */
    listSafe: function (path) {
      var f = fsBackend();
      var dir = normalizePath(path || '/home/user');
      if (!f || !isFn(f.list)) return [];
      var raw;
      try { raw = f.list(dir) || []; } catch (e) { return []; }
      var out = [];
      for (var i = 0; i < raw.length; i++) {
        var item = raw[i];
        if (typeof item === 'string') {
          var full = joinPath(dir, item);
          var st = fsx.statSafe(full) || {};
          out.push({
            name: item, path: full,
            type: st.type || (fsx.isDir(full) ? 'dir' : 'file'),
            size: st.size || 0, mtime: st.mtime || st.modified || null
          });
        } else if (item && typeof item === 'object') {
          var name = item.name || baseName(item.path || '');
          out.push({
            name: name,
            path: item.path ? normalizePath(item.path) : joinPath(dir, name),
            type: item.type || item.kind || (item.isDir ? 'dir' : 'file'),
            size: item.size || 0,
            mtime: item.mtime || item.modified || null
          });
        }
      }
      out.sort(function (a, b) {
        if ((a.type === 'dir') !== (b.type === 'dir')) return a.type === 'dir' ? -1 : 1;
        return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
      });
      return out;
    },
    removeSafe: function (path) {
      var f = fsBackend();
      if (!f) return false;
      try {
        if (isFn(f.remove)) { f.remove(normalizePath(path)); return true; }
        if (isFn(f.unlink)) { f.unlink(normalizePath(path)); return true; }
      } catch (e) { return false; }
      return false;
    },
    /* /home/user/筆記.txt -> /home/user/筆記 (2).txt when taken. */
    uniquePath: function (path) {
      var p = normalizePath(path);
      if (!fsx.existsSafe(p)) return p;
      var dir = dirName(p);
      var name = baseName(p);
      var ext = extName(p);
      var stem = ext ? name.slice(0, name.length - ext.length - 1) : name;
      for (var n = 2; n < 1000; n++) {
        var cand = joinPath(dir, stem + ' (' + n + ')' + (ext ? '.' + ext : ''));
        if (!fsx.existsSafe(cand)) return cand;
      }
      return joinPath(dir, stem + '-' + Date.now() + (ext ? '.' + ext : ''));
    }
  };

  /* ------------------------------------------------------------------ */
  /* Defensive wrappers: notifications + event bus                       */
  /* ------------------------------------------------------------------ */

  function notifySafe(title, body, icon) {
    try {
      if (isFn(KOS.notify)) { KOS.notify(title, body, icon); return true; }
    } catch (e) { /* ignore */ }
    return false;
  }

  /* Local fallback emitter so os2 modules can talk headlessly too. */
  var localListeners = {};

  function localOn(evt, fn) {
    if (!localListeners[evt]) localListeners[evt] = [];
    localListeners[evt].push(fn);
    return function () { localOff(evt, fn); };
  }
  function localOff(evt, fn) {
    var list = localListeners[evt];
    if (!list) return;
    var i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  function localEmit(evt, data) {
    var list = (localListeners[evt] || []).slice();
    for (var i = 0; i < list.length; i++) {
      try { list[i](data); } catch (e) { /* listener errors stay local */ }
    }
    return list.length;
  }

  var busSafe = {
    on: function (evt, fn) {
      if (!isFn(fn)) return noop;
      try {
        if (KOS.bus && isFn(KOS.bus.on)) {
          var off = KOS.bus.on(evt, fn);
          if (isFn(off)) return off;
          return function () {
            try { if (isFn(KOS.bus.off)) KOS.bus.off(evt, fn); } catch (e) { /* ignore */ }
          };
        }
      } catch (e) { /* fall back */ }
      return localOn(evt, fn);
    },
    once: function (evt, fn) {
      var off = busSafe.on(evt, function (data) { off(); fn(data); });
      return off;
    },
    off: function (evt, fn) {
      try { if (KOS.bus && isFn(KOS.bus.off)) KOS.bus.off(evt, fn); }
      catch (e) { /* ignore */ }
      localOff(evt, fn);
    },
    emit: function (evt, data) {
      var delivered = 0;
      try {
        if (KOS.bus && isFn(KOS.bus.emit)) { KOS.bus.emit(evt, data); delivered++; }
      } catch (e) { /* ignore */ }
      delivered += localEmit(evt, data);
      return delivered;
    }
  };

  function openAppSafe(id, args) {
    try {
      if (isFn(KOS.openApp)) { KOS.openApp(id, args || {}); return true; }
    } catch (e) { /* ignore */ }
    notifySafe('無法開啟應用程式', '應用程式尚未就緒：' + id, '⚠️');
    return false;
  }

  /* ------------------------------------------------------------------ */
  /* DOM helpers (only touch document when it exists)                    */
  /* ------------------------------------------------------------------ */

  var hasDom = typeof document !== 'undefined' && !!document.createElement;

  var TOOLBAR = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' +
    'padding:7px 9px;border-bottom:1px solid rgba(128,128,128,.3);flex:0 0 auto;';
  var STATUSBAR = 'display:flex;align-items:center;gap:14px;flex-wrap:wrap;' +
    'padding:5px 10px;border-top:1px solid rgba(128,128,128,.3);' +
    'font-size:12px;opacity:.85;flex:0 0 auto;';
  var BTN = 'padding:5px 10px;border:1px solid rgba(128,128,128,.45);' +
    'border-radius:6px;background:rgba(128,128,128,.12);color:inherit;' +
    'cursor:pointer;font-size:13px;line-height:1.2;white-space:nowrap;' +
    'font-family:inherit;';
  var BTN_PRIMARY = BTN + 'background:#2f6fed;color:#fff;border-color:#2f6fed;';
  var BTN_DANGER = BTN + 'background:rgba(220,60,60,.14);border-color:rgba(220,60,60,.55);';
  var BTN_ON = BTN_PRIMARY;
  var BTN_GHOST = BTN + 'background:transparent;border-color:transparent;';
  var INPUT = 'padding:5px 8px;border:1px solid rgba(128,128,128,.45);' +
    'border-radius:6px;background:rgba(128,128,128,.08);color:inherit;' +
    'font-size:13px;box-sizing:border-box;font-family:inherit;';
  var CARD = 'border:1px solid rgba(128,128,128,.32);border-radius:10px;' +
    'background:rgba(128,128,128,.07);padding:12px;box-sizing:border-box;';
  var LABEL = 'display:block;font-size:12px;font-weight:600;margin:0 0 4px;opacity:.9;';
  var HINT = 'font-size:12px;opacity:.68;line-height:1.5;';
  var BADGE = 'display:inline-block;padding:1px 8px;border-radius:999px;' +
    'background:rgba(47,111,237,.18);border:1px solid rgba(47,111,237,.45);' +
    'font-size:11px;line-height:1.6;white-space:nowrap;';
  var CHIP = 'display:inline-flex;align-items:center;gap:4px;padding:3px 10px;' +
    'border-radius:999px;border:1px solid rgba(128,128,128,.45);' +
    'background:rgba(128,128,128,.1);font-size:12px;cursor:pointer;' +
    'color:inherit;font-family:inherit;white-space:nowrap;';
  var CHIP_ON = CHIP + 'background:#2f6fed;color:#fff;border-color:#2f6fed;';
  var SECTION_TITLE = 'font-size:13px;font-weight:700;margin:14px 0 8px;' +
    'letter-spacing:.02em;';
  var ROOT = 'display:flex;flex-direction:column;height:100%;overflow:hidden;' +
    'position:relative;font-size:14px;';
  var SCROLL = 'flex:1 1 auto;overflow:auto;padding:12px;box-sizing:border-box;';

  function h(tag, style, text, parent) {
    if (!hasDom) return null;
    var el = document.createElement(tag);
    if (style) el.setAttribute('style', style);
    if (text != null) el.textContent = text;
    if (parent) parent.appendChild(el);
    return el;
  }

  function clearEl(el) {
    if (el) while (el.firstChild) el.removeChild(el.firstChild);
    return el;
  }

  function btn(label, parent, onClick, opts) {
    opts = opts || {};
    var style = opts.primary ? BTN_PRIMARY
      : opts.danger ? BTN_DANGER
      : opts.ghost ? BTN_GHOST
      : opts.on ? BTN_ON : BTN;
    if (opts.style) style += opts.style;
    var b = h('button', style, label, parent);
    if (!b) return null;
    b.type = 'button';
    if (opts.title) b.title = opts.title;
    if (opts.disabled) { b.disabled = true; b.style.opacity = '.5'; }
    if (isFn(onClick)) b.addEventListener('click', onClick);
    return b;
  }

  function inputEl(parent, opts) {
    opts = opts || {};
    var el = h('input', INPUT + (opts.style || ''), null, parent);
    if (!el) return null;
    el.type = opts.type || 'text';
    if (opts.value != null) el.value = opts.value;
    if (opts.placeholder) el.placeholder = opts.placeholder;
    if (opts.min != null) el.min = opts.min;
    if (opts.max != null) el.max = opts.max;
    if (opts.step != null) el.step = opts.step;
    if (opts.maxLength) el.maxLength = opts.maxLength;
    if (opts.disabled) el.disabled = true;
    if (isFn(opts.onInput)) el.addEventListener('input', function () { opts.onInput(el.value, el); });
    if (isFn(opts.onChange)) el.addEventListener('change', function () { opts.onChange(el.value, el); });
    if (isFn(opts.onEnter)) {
      el.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') opts.onEnter(el.value, el);
      });
    }
    return el;
  }

  function textareaEl(parent, opts) {
    opts = opts || {};
    var el = h('textarea', INPUT + 'resize:vertical;line-height:1.55;' + (opts.style || ''),
      null, parent);
    if (!el) return null;
    el.rows = opts.rows || 6;
    if (opts.value != null) el.value = opts.value;
    if (opts.placeholder) el.placeholder = opts.placeholder;
    if (isFn(opts.onInput)) el.addEventListener('input', function () { opts.onInput(el.value, el); });
    return el;
  }

  /* options: [{value,label}] or plain strings. Returns the <select>. */
  function selectEl(parent, options, opts) {
    opts = opts || {};
    var el = h('select', INPUT + (opts.style || ''), null, parent);
    if (!el) return null;
    (options || []).forEach(function (opt) {
      var o = document.createElement('option');
      if (isObj(opt)) { o.value = opt.value; o.textContent = opt.label; }
      else { o.value = opt; o.textContent = opt; }
      el.appendChild(o);
    });
    if (opts.value != null) el.value = opts.value;
    if (isFn(opts.onChange)) el.addEventListener('change', function () { opts.onChange(el.value, el); });
    return el;
  }

  /* Returns {el, input, get(), set(v)} — a labelled checkbox row. */
  function checkbox(parent, label, checked, onChange) {
    var wrap = h('label',
      'display:inline-flex;align-items:center;gap:6px;cursor:pointer;' +
      'font-size:13px;padding:3px 0;', null, parent);
    if (!wrap) return null;
    var box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !!checked;
    wrap.appendChild(box);
    h('span', null, label, wrap);
    if (isFn(onChange)) {
      box.addEventListener('change', function () { onChange(box.checked); });
    }
    return {
      el: wrap, input: box,
      get: function () { return box.checked; },
      set: function (v) { box.checked = !!v; }
    };
  }

  /* Returns {el, input, valueEl, get(), set(v)} — labelled range slider. */
  function slider(parent, opts) {
    opts = opts || {};
    var wrap = h('div', 'display:flex;align-items:center;gap:8px;padding:3px 0;', null, parent);
    if (!wrap) return null;
    if (opts.label) h('span', 'font-size:13px;min-width:64px;', opts.label, wrap);
    var el = document.createElement('input');
    el.type = 'range';
    el.min = opts.min == null ? 0 : opts.min;
    el.max = opts.max == null ? 100 : opts.max;
    el.step = opts.step == null ? 1 : opts.step;
    el.value = opts.value == null ? el.min : opts.value;
    el.style.flex = '1 1 auto';
    wrap.appendChild(el);
    var valueEl = h('span', 'font-size:12px;min-width:44px;text-align:right;' +
      'font-variant-numeric:tabular-nums;', '', wrap);
    function render() {
      var v = Number(el.value);
      valueEl.textContent = opts.format ? opts.format(v) : String(v);
    }
    render();
    el.addEventListener('input', function () {
      render();
      if (isFn(opts.onInput)) opts.onInput(Number(el.value));
    });
    if (isFn(opts.onChange)) {
      el.addEventListener('change', function () { opts.onChange(Number(el.value)); });
    }
    return {
      el: wrap, input: el, valueEl: valueEl,
      get: function () { return Number(el.value); },
      set: function (v) { el.value = v; render(); }
    };
  }

  function field(parent, label, control, hint) {
    var wrap = h('div', 'margin:0 0 12px;', null, parent);
    if (!wrap) return null;
    if (label) h('label', LABEL, label, wrap);
    if (control) wrap.appendChild(control);
    if (hint) h('div', HINT + 'margin-top:4px;', hint, wrap);
    return wrap;
  }

  function badge(parent, text, color) {
    var style = BADGE;
    if (color) {
      style += 'background:' + color + '2e;border-color:' + color + '88;';
    }
    return h('span', style, text, parent);
  }

  function progressBar(parent, value, opts) {
    opts = opts || {};
    var outer = h('div',
      'height:' + (opts.height || 8) + 'px;border-radius:999px;overflow:hidden;' +
      'background:rgba(128,128,128,.25);' + (opts.style || ''), null, parent);
    if (!outer) return null;
    var inner = h('div',
      'height:100%;border-radius:999px;transition:width .25s;' +
      'background:' + (opts.color || '#2f6fed') + ';width:0%;', null, outer);
    var api = {
      el: outer,
      set: function (v) {
        var pct = clamp(Number(v) || 0, 0, 1) * 100;
        inner.style.width = pct.toFixed(1) + '%';
        return api;
      }
    };
    api.set(value || 0);
    return api;
  }

  function emptyState(parent, icon, title, body) {
    var wrap = h('div',
      'display:flex;flex-direction:column;align-items:center;justify-content:center;' +
      'gap:6px;padding:36px 16px;text-align:center;opacity:.85;', null, parent);
    if (!wrap) return null;
    h('div', 'font-size:36px;line-height:1;', icon || '📭', wrap);
    h('div', 'font-size:15px;font-weight:700;', title || '目前沒有內容', wrap);
    if (body) h('div', HINT + 'max-width:360px;', body, wrap);
    return wrap;
  }

  function rootBox(win) {
    if (!win || !win.body) return null;
    var body = win.body;
    body.innerHTML = '';
    body.setAttribute('style', ROOT);
    return body;
  }

  /* Tabs: defs = [{id, label, icon?, render(panelEl)}].
     Returns {el, bar, panel, activate(id), activeId()}. Panels are rebuilt
     on each activation so render() always sees fresh state. */
  function tabs(parent, defs, opts) {
    opts = opts || {};
    var wrap = h('div', 'display:flex;flex-direction:column;flex:1 1 auto;min-height:0;',
      null, parent);
    if (!wrap) return null;
    var bar = h('div',
      'display:flex;gap:2px;flex-wrap:wrap;padding:6px 8px 0;' +
      'border-bottom:1px solid rgba(128,128,128,.3);flex:0 0 auto;', null, wrap);
    var panel = h('div', 'flex:1 1 auto;overflow:auto;min-height:0;' +
      (opts.panelStyle || 'padding:12px;'), null, wrap);
    var buttons = {};
    var current = null;
    function activate(id) {
      var def = null;
      defs.forEach(function (d) { if (d.id === id) def = d; });
      if (!def) def = defs[0];
      if (!def) return;
      current = def.id;
      defs.forEach(function (d) {
        var b = buttons[d.id];
        if (!b) return;
        var on = d.id === current;
        b.setAttribute('style',
          'padding:6px 12px;border:1px solid rgba(128,128,128,.35);' +
          'border-bottom:none;border-radius:8px 8px 0 0;cursor:pointer;' +
          'font-size:13px;font-family:inherit;color:inherit;' +
          (on ? 'background:rgba(47,111,237,.22);font-weight:700;'
              : 'background:rgba(128,128,128,.08);opacity:.8;'));
      });
      clearEl(panel);
      if (isFn(def.render)) def.render(panel);
      if (isFn(opts.onChange)) opts.onChange(current);
    }
    defs.forEach(function (d) {
      var b = h('button', '', (d.icon ? d.icon + ' ' : '') + d.label, bar);
      b.type = 'button';
      b.addEventListener('click', function () { activate(d.id); });
      buttons[d.id] = b;
    });
    activate(opts.active || (defs[0] && defs[0].id));
    return {
      el: wrap, bar: bar, panel: panel, activate: activate,
      activeId: function () { return current; }
    };
  }

  /* Modal overlay inside a window body (or document.body as fallback).
     opts: {title, icon, width, onClose, dismissable}
     Returns {el, body, footer, close(), setTitle(t)}. */
  function modal(parent, opts) {
    opts = opts || {};
    if (!hasDom) return null;
    var host = parent || document.body;
    var overlay = h('div',
      'position:absolute;inset:0;z-index:60;display:flex;align-items:center;' +
      'justify-content:center;background:rgba(0,0,0,.45);padding:16px;' +
      'box-sizing:border-box;', null, host);
    var box = h('div',
      'width:' + (opts.width || 420) + 'px;max-width:100%;max-height:100%;' +
      'display:flex;flex-direction:column;border-radius:12px;overflow:hidden;' +
      'background:var(--kos-window-bg,#23262e);color:inherit;' +
      'border:1px solid rgba(128,128,128,.45);' +
      'box-shadow:0 18px 50px rgba(0,0,0,.5);', null, overlay);
    var head = h('div',
      'display:flex;align-items:center;gap:8px;padding:11px 14px;' +
      'border-bottom:1px solid rgba(128,128,128,.3);flex:0 0 auto;', null, box);
    if (opts.icon) h('span', 'font-size:16px;', opts.icon, head);
    var titleEl = h('span', 'font-weight:700;font-size:15px;flex:1 1 auto;',
      opts.title || '對話框', head);
    var closed = false;
    function close() {
      if (closed) return;
      closed = true;
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      document.removeEventListener('keydown', onKey, true);
      if (isFn(opts.onClose)) opts.onClose();
    }
    function onKey(ev) {
      if (ev.key === 'Escape' && opts.dismissable !== false) {
        ev.stopPropagation();
        close();
      }
    }
    document.addEventListener('keydown', onKey, true);
    var x = btn('✕', head, close, { ghost: true, title: '關閉' });
    x.style.padding = '2px 8px';
    var body = h('div', 'padding:14px;overflow:auto;flex:1 1 auto;', null, box);
    var footer = h('div',
      'display:flex;justify-content:flex-end;gap:8px;padding:11px 14px;' +
      'border-top:1px solid rgba(128,128,128,.3);flex:0 0 auto;', null, box);
    overlay.addEventListener('mousedown', function (ev) {
      if (ev.target === overlay && opts.dismissable !== false) close();
    });
    return {
      el: overlay, box: box, body: body, footer: footer, close: close,
      setTitle: function (t) { titleEl.textContent = t; },
      isClosed: function () { return closed; }
    };
  }

  /* Confirm dialog; onResult(true/false). */
  function confirmDialog(parent, opts, onResult) {
    opts = opts || {};
    var m = modal(parent, {
      title: opts.title || '請確認', icon: opts.icon || '❓', width: 380,
      onClose: function () { if (!answered && isFn(onResult)) onResult(false); }
    });
    if (!m) { if (isFn(onResult)) onResult(false); return null; }
    var answered = false;
    h('div', 'line-height:1.65;font-size:14px;white-space:pre-wrap;',
      opts.message || '確定要執行這個操作嗎？', m.body);
    btn(opts.cancelLabel || '取消', m.footer, function () {
      answered = true; m.close(); if (isFn(onResult)) onResult(false);
    });
    btn(opts.okLabel || '確定', m.footer, function () {
      answered = true; m.close(); if (isFn(onResult)) onResult(true);
    }, { primary: !opts.danger, danger: !!opts.danger });
    return m;
  }

  /* Prompt dialog with one text field; onResult(value|null). */
  function promptDialog(parent, opts, onResult) {
    opts = opts || {};
    var m = modal(parent, {
      title: opts.title || '請輸入', icon: opts.icon || '✏️', width: 400,
      onClose: function () { if (!answered && isFn(onResult)) onResult(null); }
    });
    if (!m) { if (isFn(onResult)) onResult(null); return null; }
    var answered = false;
    if (opts.message) {
      h('div', 'line-height:1.6;margin-bottom:10px;', opts.message, m.body);
    }
    var fieldEl = inputEl(m.body, {
      value: opts.value || '', placeholder: opts.placeholder || '',
      style: 'width:100%;',
      onEnter: function () { submit(); }
    });
    function submit() {
      var v = fieldEl.value;
      if (isFn(opts.validate)) {
        var err = opts.validate(v);
        if (err) { toast(m.box, err, { icon: '⚠️' }); return; }
      }
      answered = true; m.close();
      if (isFn(onResult)) onResult(v);
    }
    btn('取消', m.footer, function () {
      answered = true; m.close(); if (isFn(onResult)) onResult(null);
    });
    btn(opts.okLabel || '確定', m.footer, submit, { primary: true });
    setTimeout(function () { try { fieldEl.focus(); fieldEl.select(); } catch (e) { /* ignore */ } }, 30);
    return m;
  }

  /* Transient toast stacked at the bottom-right of `parent`.
     opts: {icon, ms, kind:'info'|'ok'|'warn'|'error'} */
  function toast(parent, message, opts) {
    opts = opts || {};
    if (!hasDom) { notifySafe('WhiskyBoss', message, opts.icon); return null; }
    var host = parent || document.body;
    var stack = null;
    var children = host.children || [];
    for (var i = 0; i < children.length; i++) {
      if (children[i].getAttribute && children[i].getAttribute('data-os2-toasts')) {
        stack = children[i];
        break;
      }
    }
    if (!stack) {
      stack = h('div',
        'position:absolute;right:12px;bottom:12px;z-index:80;display:flex;' +
        'flex-direction:column;gap:8px;align-items:flex-end;pointer-events:none;',
        null, host);
      stack.setAttribute('data-os2-toasts', '1');
    }
    var colors = { info: '#2f6fed', ok: '#2e9e5b', warn: '#d9930d', error: '#d64545' };
    var accent = colors[opts.kind] || colors.info;
    var item = h('div',
      'pointer-events:auto;max-width:320px;display:flex;gap:8px;align-items:flex-start;' +
      'padding:10px 12px;border-radius:10px;font-size:13px;line-height:1.5;' +
      'background:var(--kos-window-bg,#23262e);color:inherit;' +
      'border:1px solid rgba(128,128,128,.45);border-left:4px solid ' + accent + ';' +
      'box-shadow:0 10px 30px rgba(0,0,0,.4);', null, stack);
    if (opts.icon) h('span', 'flex:0 0 auto;', opts.icon, item);
    h('span', 'flex:1 1 auto;white-space:pre-wrap;', message, item);
    var timer = setTimeout(dismiss, opts.ms || 3200);
    function dismiss() {
      clearTimeout(timer);
      if (item.parentNode) item.parentNode.removeChild(item);
    }
    item.addEventListener('click', dismiss);
    return { el: item, dismiss: dismiss };
  }

  /* Table builder. columns: [{key,label,width?,align?,format?(v,row),
     sortable?}] rows: array of objects. opts: {onRowClick, emptyText,
     zebra, sortKey, sortDir}. Clicking a sortable header re-sorts. */
  function table(parent, columns, rows, opts) {
    opts = opts || {};
    var wrap = h('div', 'overflow:auto;border:1px solid rgba(128,128,128,.3);' +
      'border-radius:10px;', null, parent);
    if (!wrap) return null;
    var data = (rows || []).slice();
    var sortKey = opts.sortKey || null;
    var sortDir = opts.sortDir === 'desc' ? -1 : 1;

    function render() {
      clearEl(wrap);
      var tbl = h('table',
        'width:100%;border-collapse:collapse;font-size:13px;', null, wrap);
      var thead = h('thead', null, null, tbl);
      var headRow = h('tr', null, null, thead);
      columns.forEach(function (col) {
        var th = h('th',
          'text-align:' + (col.align || 'left') + ';padding:8px 10px;' +
          'border-bottom:1px solid rgba(128,128,128,.4);white-space:nowrap;' +
          'background:rgba(128,128,128,.12);font-weight:700;' +
          (col.width ? 'width:' + col.width + ';' : '') +
          (col.sortable ? 'cursor:pointer;user-select:none;' : ''),
          col.label + (sortKey === col.key ? (sortDir > 0 ? ' ▲' : ' ▼') : ''),
          headRow);
        if (col.sortable) {
          th.title = '點擊排序';
          th.addEventListener('click', function () {
            if (sortKey === col.key) sortDir = -sortDir;
            else { sortKey = col.key; sortDir = 1; }
            data = sortBy(data, col.key, sortDir < 0);
            render();
          });
        }
      });
      var tbody = h('tbody', null, null, tbl);
      if (!data.length) {
        var tr = h('tr', null, null, tbody);
        var td = h('td', 'padding:18px;text-align:center;opacity:.7;',
          opts.emptyText || '沒有資料', tr);
        td.colSpan = columns.length;
        return;
      }
      data.forEach(function (row, idx) {
        var tr = h('tr',
          (opts.zebra !== false && idx % 2 ? 'background:rgba(128,128,128,.06);' : '') +
          (isFn(opts.onRowClick) ? 'cursor:pointer;' : ''), null, tbody);
        columns.forEach(function (col) {
          var raw = isFn(col.value) ? col.value(row) : row[col.key];
          var text = isFn(col.format) ? col.format(raw, row)
            : (raw == null ? '—' : String(raw));
          var td = h('td',
            'padding:7px 10px;border-bottom:1px solid rgba(128,128,128,.18);' +
            'text-align:' + (col.align || 'left') + ';vertical-align:top;',
            null, tr);
          if (col.html) td.innerHTML = text;
          else td.textContent = text;
        });
        if (isFn(opts.onRowClick)) {
          tr.addEventListener('click', function () { opts.onRowClick(row, idx); });
        }
      });
    }
    if (sortKey) data = sortBy(data, sortKey, sortDir < 0);
    render();
    return {
      el: wrap,
      setRows: function (next) { data = (next || []).slice(); render(); },
      refresh: render
    };
  }

  /* Search box with clear button; onQuery debounced by opts.ms (default 120). */
  function searchBox(parent, opts) {
    opts = opts || {};
    var wrap = h('div',
      'display:flex;align-items:center;gap:4px;flex:1 1 180px;min-width:140px;' +
      INPUT + 'padding:2px 6px;', null, parent);
    if (!wrap) return null;
    h('span', 'opacity:.65;font-size:13px;', '🔍', wrap);
    var el = document.createElement('input');
    el.type = 'search';
    el.placeholder = opts.placeholder || '搜尋…';
    el.setAttribute('style',
      'flex:1 1 auto;border:none;outline:none;background:transparent;' +
      'color:inherit;font-size:13px;font-family:inherit;min-width:0;');
    if (opts.value) el.value = opts.value;
    wrap.appendChild(el);
    var clear = btn('✕', wrap, function () {
      el.value = '';
      fire();
      el.focus();
    }, { ghost: true, title: '清除搜尋' });
    clear.style.padding = '1px 6px';
    clear.style.display = el.value ? '' : 'none';
    var fire = debounce(function () {
      clear.style.display = el.value ? '' : 'none';
      if (isFn(opts.onQuery)) opts.onQuery(el.value.trim());
    }, opts.ms == null ? 120 : opts.ms);
    el.addEventListener('input', fire);
    el.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { el.value = ''; fire(); }
    });
    return {
      el: wrap, input: el,
      get: function () { return el.value.trim(); },
      set: function (v) { el.value = v || ''; fire(); },
      focus: function () { el.focus(); }
    };
  }

  function card(parent, opts) {
    opts = opts || {};
    var el = h('div', CARD + (opts.style || ''), null, parent);
    if (!el) return null;
    if (opts.title) {
      h('div', 'font-weight:700;font-size:14px;margin-bottom:6px;',
        (opts.icon ? opts.icon + ' ' : '') + opts.title, el);
    }
    if (opts.body) h('div', 'line-height:1.6;font-size:13px;', opts.body, el);
    return el;
  }

  function divider(parent, label) {
    if (!label) {
      return h('div', 'height:1px;background:rgba(128,128,128,.3);margin:12px 0;',
        null, parent);
    }
    var wrap = h('div', 'display:flex;align-items:center;gap:10px;margin:14px 0 10px;',
      null, parent);
    if (!wrap) return null;
    h('div', 'flex:1 1 auto;height:1px;background:rgba(128,128,128,.3);', null, wrap);
    h('span', 'font-size:12px;opacity:.7;', label, wrap);
    h('div', 'flex:1 1 auto;height:1px;background:rgba(128,128,128,.3);', null, wrap);
    return wrap;
  }

  /* Copy text via clipboard API with a textarea fallback. cb(ok). */
  function copyText(text, cb) {
    function done(ok) { if (isFn(cb)) cb(ok); }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard &&
          isFn(navigator.clipboard.writeText)) {
        navigator.clipboard.writeText(String(text)).then(
          function () { done(true); }, function () { done(false); });
        return;
      }
    } catch (e) { /* fallback below */ }
    if (!hasDom) { done(false); return; }
    try {
      var ta = document.createElement('textarea');
      ta.value = String(text);
      ta.setAttribute('style', 'position:fixed;opacity:0;');
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      done(!!ok);
    } catch (e) { done(false); }
  }

  /* Trigger a browser download of generated text (export helper). */
  function downloadText(filename, text, mime) {
    if (!hasDom || typeof URL === 'undefined' || !URL.createObjectURL) return false;
    try {
      var blob = new Blob([String(text)], { type: mime || 'text/plain;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename || 'download.txt';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 800);
      return true;
    } catch (e) { return false; }
  }

  /* ------------------------------------------------------------------ */
  /* Date / time utilities                                               */
  /* ------------------------------------------------------------------ */

  var WEEKDAYS_ZH = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  var WEEKDAYS_SHORT = ['日', '一', '二', '三', '四', '五', '六'];
  var MONTHS_ZH = ['一月', '二月', '三月', '四月', '五月', '六月',
    '七月', '八月', '九月', '十月', '十一月', '十二月'];

  function pad2(n) { n = Math.abs(Math.floor(n)); return (n < 10 ? '0' : '') + n; }

  function isDateLike(v) {
    return !!v && typeof v === 'object' && isFn(v.getTime) && isFn(v.getFullYear);
  }

  function toDate(v) {
    /* Duck-typed so Dates from another realm (Node vm tests) still work. */
    if (isDateLike(v)) return new Date(v.getTime());
    if (typeof v === 'number') return new Date(v);
    if (typeof v === 'string') {
      var m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
      if (m) {
        return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
      }
      var parsed = new Date(v);
      return isNaN(parsed.getTime()) ? null : parsed;
    }
    return null;
  }

  function isValidDate(v) {
    var d = toDate(v);
    return !!d && !isNaN(d.getTime());
  }

  /* fmtDate(d) -> 2026/12/15; opts {weekday:true, iso:true, zh:true} */
  function fmtDate(v, opts) {
    opts = opts || {};
    var d = toDate(v);
    if (!d || isNaN(d.getTime())) return '—';
    var y = d.getFullYear(), mo = d.getMonth() + 1, da = d.getDate();
    var base;
    if (opts.iso) base = y + '-' + pad2(mo) + '-' + pad2(da);
    else if (opts.zh) base = y + ' 年 ' + mo + ' 月 ' + da + ' 日';
    else base = y + '/' + pad2(mo) + '/' + pad2(da);
    if (opts.weekday) base += '（' + WEEKDAYS_ZH[d.getDay()] + '）';
    else if (opts.weekdayShort) base += '（' + WEEKDAYS_SHORT[d.getDay()] + '）';
    return base;
  }

  /* fmtTime(d) -> 14:05; opts {seconds:true, hour12:true} */
  function fmtTime(v, opts) {
    opts = opts || {};
    var d = toDate(v);
    if (!d || isNaN(d.getTime())) return '—';
    var hh = d.getHours();
    var suffix = '';
    if (opts.hour12) {
      suffix = hh < 12 ? ' 上午' : ' 下午';
      hh = hh % 12;
      if (hh === 0) hh = 12;
    }
    var out = (opts.hour12 ? hh : pad2(hh)) + ':' + pad2(d.getMinutes());
    if (opts.seconds) out += ':' + pad2(d.getSeconds());
    return out + suffix;
  }

  function fmtDateTime(v, opts) {
    opts = opts || {};
    var d = toDate(v);
    if (!d || isNaN(d.getTime())) return '—';
    return fmtDate(d, opts) + ' ' + fmtTime(d, opts);
  }

  function fmtDuration(totalSeconds) {
    var sec = Math.max(0, Math.round(Number(totalSeconds) || 0));
    var days = Math.floor(sec / 86400);
    var hh = Math.floor((sec % 86400) / 3600);
    var mm = Math.floor((sec % 3600) / 60);
    var ss = sec % 60;
    if (days > 0) return days + ' 天 ' + hh + ' 小時';
    if (hh > 0) return hh + ' 小時 ' + mm + ' 分';
    if (mm > 0) return mm + ' 分 ' + ss + ' 秒';
    return ss + ' 秒';
  }

  function fmtClock(totalSeconds) {
    var sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    var hh = Math.floor(sec / 3600);
    var mm = Math.floor((sec % 3600) / 60);
    var ss = sec % 60;
    return (hh > 0 ? hh + ':' + pad2(mm) : String(mm)) + ':' + pad2(ss);
  }

  /* 剛剛 / 5 分鐘前 / 3 小時前 / 昨天 / 2 週前 / 2026/01/02 */
  function relativeTime(v, now) {
    var d = toDate(v);
    if (!d || isNaN(d.getTime())) return '—';
    var ref = now ? toDate(now) : new Date();
    var diffMs = ref.getTime() - d.getTime();
    var future = diffMs < 0;
    var sec = Math.abs(diffMs) / 1000;
    var text;
    if (sec < 45) text = '剛剛';
    else if (sec < 3600) text = Math.max(1, Math.round(sec / 60)) + ' 分鐘';
    else if (sec < 86400) text = Math.round(sec / 3600) + ' 小時';
    else if (sec < 86400 * 2) text = future ? '明天' : '昨天';
    else if (sec < 86400 * 7) text = Math.round(sec / 86400) + ' 天';
    else if (sec < 86400 * 30) text = Math.round(sec / (86400 * 7)) + ' 週';
    else if (sec < 86400 * 365) text = Math.round(sec / (86400 * 30)) + ' 個月';
    else return fmtDate(d);
    if (text === '剛剛' || text === '昨天' || text === '明天') return text;
    return text + (future ? '後' : '前');
  }

  function startOfDay(v) {
    var d = toDate(v) || new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }
  function endOfDay(v) {
    var d = startOfDay(v);
    return new Date(d.getTime() + 86400000 - 1);
  }
  /* weekStartsOn: 0=週日 (default, Taiwan calendars) or 1=週一 */
  function startOfWeek(v, weekStartsOn) {
    var d = startOfDay(v);
    var start = weekStartsOn == null ? 0 : weekStartsOn;
    var delta = (d.getDay() - start + 7) % 7;
    return addDays(d, -delta);
  }
  function startOfMonth(v) {
    var d = toDate(v) || new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  }
  function endOfMonth(v) {
    var d = toDate(v) || new Date();
    return new Date(d.getFullYear(), d.getMonth() + 1, 0);
  }
  function daysInMonth(year, month) { /* month: 1-12 */
    return new Date(year, month, 0).getDate();
  }
  function isLeapYear(year) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  }
  function dayOfYear(v) {
    var d = startOfDay(v);
    var jan1 = new Date(d.getFullYear(), 0, 1);
    return Math.round((d - jan1) / 86400000) + 1;
  }

  function addDays(v, n) {
    var d = toDate(v) || new Date();
    var out = new Date(d.getTime());
    out.setDate(out.getDate() + (Number(n) || 0));
    return out;
  }
  function addMonths(v, n) {
    var d = toDate(v) || new Date();
    var day = d.getDate();
    var out = new Date(d.getFullYear(), d.getMonth() + (Number(n) || 0), 1,
      d.getHours(), d.getMinutes(), d.getSeconds());
    var last = daysInMonth(out.getFullYear(), out.getMonth() + 1);
    out.setDate(Math.min(day, last));
    return out;
  }
  function addYears(v, n) { return addMonths(v, (Number(n) || 0) * 12); }

  function diffDays(a, b) {
    return Math.round((startOfDay(b) - startOfDay(a)) / 86400000);
  }
  function sameDay(a, b) {
    var da = toDate(a), db = toDate(b);
    if (!da || !db) return false;
    return da.getFullYear() === db.getFullYear() &&
      da.getMonth() === db.getMonth() && da.getDate() === db.getDate();
  }
  function isToday(v) { return sameDay(v, new Date()); }
  function isWeekend(v) {
    var d = toDate(v);
    return !!d && (d.getDay() === 0 || d.getDay() === 6);
  }

  /* Fixed-date Taiwan holidays + common festivals. Lunar holidays
     （春節/端午/中秋） move every year and are intentionally not faked here;
     actual 放假日以行政院人事行政總處公告為準. */
  var HOLIDAYS = [
    { month: 1, day: 1, name: '元旦', holiday: true },
    { month: 2, day: 14, name: '西洋情人節', holiday: false },
    { month: 2, day: 28, name: '和平紀念日', holiday: true },
    { month: 3, day: 8, name: '婦女節', holiday: false },
    { month: 3, day: 12, name: '植樹節', holiday: false },
    { month: 4, day: 4, name: '兒童節', holiday: true },
    { month: 4, day: 5, name: '清明節（約）', holiday: true },
    { month: 5, day: 1, name: '勞動節', holiday: true },
    { month: 8, day: 8, name: '父親節', holiday: false },
    { month: 9, day: 28, name: '教師節', holiday: false },
    { month: 10, day: 10, name: '國慶日', holiday: true },
    { month: 10, day: 31, name: '萬聖節', holiday: false },
    { month: 12, day: 25, name: '聖誕節', holiday: false },
    { month: 12, day: 31, name: '跨年夜', holiday: false }
  ];

  function nthWeekdayOfMonth(year, month, weekday, n) {
    var first = new Date(year, month - 1, 1);
    var delta = (weekday - first.getDay() + 7) % 7;
    return new Date(year, month - 1, 1 + delta + (n - 1) * 7);
  }

  function holidayOn(v) {
    var d = toDate(v);
    if (!d || isNaN(d.getTime())) return null;
    var mo = d.getMonth() + 1, da = d.getDate();
    for (var i = 0; i < HOLIDAYS.length; i++) {
      if (HOLIDAYS[i].month === mo && HOLIDAYS[i].day === da) {
        return { name: HOLIDAYS[i].name, holiday: HOLIDAYS[i].holiday, date: startOfDay(d) };
      }
    }
    /* 母親節：五月第二個星期日 */
    if (mo === 5 && sameDay(d, nthWeekdayOfMonth(d.getFullYear(), 5, 0, 2))) {
      return { name: '母親節', holiday: false, date: startOfDay(d) };
    }
    return null;
  }

  function holidaysInMonth(year, month) {
    var out = [];
    var total = daysInMonth(year, month);
    for (var da = 1; da <= total; da++) {
      var hit = holidayOn(new Date(year, month - 1, da));
      if (hit) out.push(hit);
    }
    return out;
  }

  function nextHoliday(from, onlyPublic) {
    var start = startOfDay(from || new Date());
    for (var i = 0; i < 400; i++) {
      var d = addDays(start, i);
      var hit = holidayOn(d);
      if (hit && (!onlyPublic || hit.holiday)) {
        hit.daysAway = i;
        return hit;
      }
    }
    return null;
  }

  function isBusinessDay(v) {
    return !isWeekend(v) && !(holidayOn(v) && holidayOn(v).holiday);
  }

  function addBusinessDays(v, n) {
    var d = startOfDay(v);
    var step = n >= 0 ? 1 : -1;
    var remaining = Math.abs(Math.round(n));
    while (remaining > 0) {
      d = addDays(d, step);
      if (isBusinessDay(d)) remaining--;
    }
    return d;
  }

  function businessDaysBetween(a, b) {
    var from = startOfDay(a), to = startOfDay(b);
    if (to < from) return -businessDaysBetween(to, from);
    var count = 0;
    var cur = from;
    while (cur < to) {
      cur = addDays(cur, 1);
      if (isBusinessDay(cur)) count++;
    }
    return count;
  }

  /* 6 rows x 7 cols calendar grid. month: 1-12.
     Cell: {date, day, month, year, weekday, inMonth, isToday, isWeekend, holiday} */
  function monthGrid(year, month, opts) {
    opts = opts || {};
    var first = new Date(year, month - 1, 1);
    var gridStart = startOfWeek(first, opts.weekStartsOn);
    var today = new Date();
    var rows = [];
    for (var r = 0; r < 6; r++) {
      var row = [];
      for (var c = 0; c < 7; c++) {
        var d = addDays(gridStart, r * 7 + c);
        row.push({
          date: d,
          day: d.getDate(),
          month: d.getMonth() + 1,
          year: d.getFullYear(),
          weekday: d.getDay(),
          inMonth: d.getMonth() === month - 1 && d.getFullYear() === year,
          isToday: sameDay(d, today),
          isWeekend: d.getDay() === 0 || d.getDay() === 6,
          holiday: holidayOn(d)
        });
      }
      rows.push(row);
    }
    return rows;
  }

  /* Age breakdown on a given date (default today). */
  function ageOn(birth, on) {
    var b = toDate(birth);
    var ref = on ? toDate(on) : new Date();
    if (!b || !ref || ref < b) return null;
    var years = ref.getFullYear() - b.getFullYear();
    var anchor = addYears(b, years);
    if (anchor > ref) { years--; anchor = addYears(b, years); }
    var months = 0;
    while (addMonths(anchor, months + 1) <= ref && months < 11) months++;
    var monthAnchor = addMonths(anchor, months);
    var days = diffDays(monthAnchor, ref);
    var nextBirthday = addYears(b, years + 1);
    return {
      years: years, months: months, days: days,
      totalDays: diffDays(b, ref),
      totalMonths: years * 12 + months,
      nextBirthday: nextBirthday,
      daysToBirthday: diffDays(ref, nextBirthday),
      zodiac: zodiacSign(b)
    };
  }

  var ZODIAC = [
    { until: [1, 19], name: '摩羯座' }, { until: [2, 18], name: '水瓶座' },
    { until: [3, 20], name: '雙魚座' }, { until: [4, 19], name: '牡羊座' },
    { until: [5, 20], name: '金牛座' }, { until: [6, 21], name: '雙子座' },
    { until: [7, 22], name: '巨蟹座' }, { until: [8, 22], name: '獅子座' },
    { until: [9, 22], name: '處女座' }, { until: [10, 23], name: '天秤座' },
    { until: [11, 22], name: '天蠍座' }, { until: [12, 21], name: '射手座' },
    { until: [12, 31], name: '摩羯座' }
  ];
  function zodiacSign(v) {
    var d = toDate(v);
    if (!d) return null;
    var mo = d.getMonth() + 1, da = d.getDate();
    for (var i = 0; i < ZODIAC.length; i++) {
      if (mo < ZODIAC[i].until[0] ||
          (mo === ZODIAC[i].until[0] && da <= ZODIAC[i].until[1])) {
        return ZODIAC[i].name;
      }
    }
    return '摩羯座';
  }

  var LUNAR_ANIMALS = ['鼠', '牛', '虎', '兔', '龍', '蛇', '馬', '羊', '猴', '雞', '狗', '豬'];
  function lunarAnimal(year) {
    /* 2024 = 龍年 (index 4); 以西曆年粗估，春節前出生者屬前一年（示意）. */
    var idx = ((year - 2024) % 12 + 12 + 4) % 12;
    return LUNAR_ANIMALS[idx];
  }

  /* Countdown breakdown to a target instant. */
  function countdown(target, now) {
    var t = toDate(target);
    var ref = now ? toDate(now) : new Date();
    if (!t || !ref) return null;
    var diffMs = t.getTime() - ref.getTime();
    var past = diffMs < 0;
    var totalSec = Math.floor(Math.abs(diffMs) / 1000);
    var days = Math.floor(totalSec / 86400);
    var hours = Math.floor((totalSec % 86400) / 3600);
    var minutes = Math.floor((totalSec % 3600) / 60);
    var seconds = totalSec % 60;
    var parts = [];
    if (days) parts.push(days + ' 天');
    if (hours || days) parts.push(hours + ' 小時');
    if (minutes || hours || days) parts.push(minutes + ' 分');
    parts.push(seconds + ' 秒');
    return {
      past: past, totalMs: diffMs, totalSeconds: totalSec,
      days: days, hours: hours, minutes: minutes, seconds: seconds,
      text: parts.join(' ') + (past ? '前' : '')
    };
  }

  /* Major-city timezone table. offset = standard-time UTC offset in hours
     (daylight saving not applied — 示意；cityTime() prefers Intl when the
     runtime supports IANA zones, which does handle DST). */
  var TIMEZONES = [
    { city: '台北', en: 'Taipei', tz: 'Asia/Taipei', offset: 8 },
    { city: '東京', en: 'Tokyo', tz: 'Asia/Tokyo', offset: 9 },
    { city: '首爾', en: 'Seoul', tz: 'Asia/Seoul', offset: 9 },
    { city: '上海', en: 'Shanghai', tz: 'Asia/Shanghai', offset: 8 },
    { city: '香港', en: 'Hong Kong', tz: 'Asia/Hong_Kong', offset: 8 },
    { city: '新加坡', en: 'Singapore', tz: 'Asia/Singapore', offset: 8 },
    { city: '曼谷', en: 'Bangkok', tz: 'Asia/Bangkok', offset: 7 },
    { city: '雅加達', en: 'Jakarta', tz: 'Asia/Jakarta', offset: 7 },
    { city: '孟買', en: 'Mumbai', tz: 'Asia/Kolkata', offset: 5.5 },
    { city: '杜拜', en: 'Dubai', tz: 'Asia/Dubai', offset: 4 },
    { city: '莫斯科', en: 'Moscow', tz: 'Europe/Moscow', offset: 3 },
    { city: '柏林', en: 'Berlin', tz: 'Europe/Berlin', offset: 1 },
    { city: '巴黎', en: 'Paris', tz: 'Europe/Paris', offset: 1 },
    { city: '倫敦', en: 'London', tz: 'Europe/London', offset: 0 },
    { city: '紐約', en: 'New York', tz: 'America/New_York', offset: -5 },
    { city: '芝加哥', en: 'Chicago', tz: 'America/Chicago', offset: -6 },
    { city: '丹佛', en: 'Denver', tz: 'America/Denver', offset: -7 },
    { city: '洛杉磯', en: 'Los Angeles', tz: 'America/Los_Angeles', offset: -8 },
    { city: '溫哥華', en: 'Vancouver', tz: 'America/Vancouver', offset: -8 },
    { city: '雪梨', en: 'Sydney', tz: 'Australia/Sydney', offset: 10 },
    { city: '奧克蘭', en: 'Auckland', tz: 'Pacific/Auckland', offset: 12 },
    { city: '檀香山', en: 'Honolulu', tz: 'Pacific/Honolulu', offset: -10 },
    { city: '世界協調時間', en: 'UTC', tz: 'UTC', offset: 0 }
  ];

  function findTimezone(query) {
    if (!query) return null;
    var q = String(query).toLowerCase();
    for (var i = 0; i < TIMEZONES.length; i++) {
      var z = TIMEZONES[i];
      if (z.city === query || z.en.toLowerCase() === q || z.tz.toLowerCase() === q) return z;
    }
    return null;
  }

  function formatOffset(offsetHours) {
    var sign = offsetHours < 0 ? '-' : '+';
    var abs = Math.abs(offsetHours);
    var hh = Math.floor(abs);
    var mm = Math.round((abs - hh) * 60);
    return 'UTC' + sign + pad2(hh) + ':' + pad2(mm);
  }

  /* Wall-clock time in a city for an instant. Returns a Date whose local
     getters read as that city's wall time, plus formatted strings. */
  function cityTime(v, query) {
    var zone = isObj(query) ? query : findTimezone(query);
    var d = toDate(v) || new Date();
    if (!zone) return null;
    try {
      if (typeof Intl !== 'undefined' && Intl.DateTimeFormat) {
        var parts = new Intl.DateTimeFormat('en-US', {
          timeZone: zone.tz, year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
        }).formatToParts(d);
        var bag = {};
        parts.forEach(function (p) { bag[p.type] = p.value; });
        var wall = new Date(+bag.year, +bag.month - 1, +bag.day,
          +bag.hour % 24, +bag.minute, +bag.second);
        return {
          zone: zone, date: wall,
          dateText: fmtDate(wall, { weekdayShort: true }),
          timeText: fmtTime(wall, { seconds: true }),
          offsetText: formatOffset(zone.offset)
        };
      }
    } catch (e) { /* fall through to offset math */ }
    var utcMs = d.getTime() + d.getTimezoneOffset() * 60000;
    var wall2 = new Date(utcMs + zone.offset * 3600000);
    return {
      zone: zone, date: wall2,
      dateText: fmtDate(wall2, { weekdayShort: true }),
      timeText: fmtTime(wall2, { seconds: true }),
      offsetText: formatOffset(zone.offset)
    };
  }

  /* Convert a wall time expressed at fromOffset to the same instant read
     at toOffset (hours). Returns a Date with local getters = target wall. */
  function convertOffsetTime(v, fromOffset, toOffset) {
    var d = toDate(v);
    if (!d) return null;
    var shiftMs = ((Number(toOffset) || 0) - (Number(fromOffset) || 0)) * 3600000;
    return new Date(d.getTime() + shiftMs);
  }

  /* ------------------------------------------------------------------ */
  /* Number / formatting utilities                                       */
  /* ------------------------------------------------------------------ */

  function clamp(v, lo, hi) {
    v = Number(v);
    if (isNaN(v)) return lo;
    return v < lo ? lo : (v > hi ? hi : v);
  }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function inverseLerp(a, b, v) {
    if (a === b) return 0;
    return (v - a) / (b - a);
  }
  function mapRange(v, inLo, inHi, outLo, outHi, doClamp) {
    var t = inverseLerp(inLo, inHi, v);
    if (doClamp) t = clamp(t, 0, 1);
    return lerp(outLo, outHi, t);
  }
  function roundTo(v, places) {
    var factor = Math.pow(10, places == null ? 2 : places);
    return Math.round(Number(v) * factor) / factor;
  }
  function floorTo(v, step) {
    step = step || 1;
    return Math.floor(Number(v) / step) * step;
  }
  function ceilTo(v, step) {
    step = step || 1;
    return Math.ceil(Number(v) / step) * step;
  }
  function percent(part, whole, places) {
    if (!whole) return '—';
    return (part / whole * 100).toFixed(places == null ? 1 : places) + '%';
  }
  function signText(v, places) {
    var n = Number(v) || 0;
    var text = places == null ? String(n) : n.toFixed(places);
    return (n > 0 ? '+' : '') + text;
  }

  function fmtBytes(n, opts) {
    opts = opts || {};
    if (n == null || !isFinite(n)) return '—';
    var neg = n < 0;
    var v = Math.abs(Number(n));
    var base = opts.si ? 1000 : 1024;
    var units = opts.si
      ? ['B', 'kB', 'MB', 'GB', 'TB', 'PB']
      : ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    var i = 0;
    while (v >= base && i < units.length - 1) { v /= base; i++; }
    var text = i === 0 ? String(Math.round(v))
      : (v >= 100 ? v.toFixed(0) : v.toFixed(1));
    return (neg ? '-' : '') + text + ' ' + units[i];
  }

  function fmtInt(n) {
    if (n == null || !isFinite(n)) return '—';
    var neg = n < 0;
    var digits = String(Math.round(Math.abs(Number(n))));
    var out = '';
    while (digits.length > 3) {
      out = ',' + digits.slice(-3) + out;
      digits = digits.slice(0, -3);
    }
    return (neg ? '-' : '') + digits + out;
  }

  /* Chinese magnitude units: 12345 -> 1.2萬, 3.4e8 -> 3.4億 */
  function fmtNumber(n, opts) {
    opts = opts || {};
    if (n == null || !isFinite(n)) return '—';
    var v = Number(n);
    var abs = Math.abs(v);
    var units = [
      { limit: 1e12, suffix: '兆' },
      { limit: 1e8, suffix: '億' },
      { limit: 1e4, suffix: '萬' }
    ];
    for (var i = 0; i < units.length; i++) {
      if (abs >= units[i].limit) {
        var scaled = v / units[i].limit;
        var places = opts.places == null ? (Math.abs(scaled) >= 100 ? 0 : 1) : opts.places;
        return scaled.toFixed(places) + units[i].suffix;
      }
    }
    if (opts.int || Math.floor(v) === v) return fmtInt(v);
    return String(roundTo(v, opts.places == null ? 2 : opts.places));
  }

  var CURRENCIES = {
    TWD: { symbol: 'NT$', name: '新台幣', places: 0 },
    USD: { symbol: 'US$', name: '美元', places: 2 },
    JPY: { symbol: '¥', name: '日圓', places: 0 },
    EUR: { symbol: '€', name: '歐元', places: 2 },
    GBP: { symbol: '£', name: '英鎊', places: 2 },
    CNY: { symbol: '¥', name: '人民幣', places: 2 },
    HKD: { symbol: 'HK$', name: '港幣', places: 2 },
    KRW: { symbol: '₩', name: '韓元', places: 0 }
  };

  function fmtCurrency(amount, code, opts) {
    opts = opts || {};
    var cur = CURRENCIES[String(code || 'TWD').toUpperCase()] || CURRENCIES.TWD;
    if (amount == null || !isFinite(amount)) return '—';
    var places = opts.places == null ? cur.places : opts.places;
    var neg = amount < 0;
    var fixed = Math.abs(Number(amount)).toFixed(places);
    var dot = fixed.indexOf('.');
    var intPart = dot >= 0 ? fixed.slice(0, dot) : fixed;
    var fracPart = dot >= 0 ? fixed.slice(dot) : '';
    return (neg ? '-' : '') + cur.symbol + ' ' + fmtInt(Number(intPart)) + fracPart;
  }

  /* Parse user amounts: "10萬", "1.5億", "NT$ 1,200", "3k", "2.5m" */
  function parseAmount(text) {
    if (typeof text === 'number') return text;
    if (text == null) return NaN;
    var s = String(text).trim().replace(/,/g, '')
      .replace(/^(NT\$|US\$|\$|¥|€|£)\s*/i, '')
      .replace(/\s*(元|塊)$/, '');
    var mult = 1;
    var suffixes = [
      [/兆$/, 1e12], [/億$/, 1e8], [/萬$/, 1e4], [/千$/, 1e3],
      [/[kK]$/, 1e3], [/[mM]$/, 1e6], [/[bB]$/, 1e9]
    ];
    for (var i = 0; i < suffixes.length; i++) {
      if (suffixes[i][0].test(s)) {
        mult = suffixes[i][1];
        s = s.replace(suffixes[i][0], '');
        break;
      }
    }
    var n = parseFloat(s);
    return isNaN(n) ? NaN : n * mult;
  }

  function sum(list) {
    var total = 0;
    (list || []).forEach(function (v) { total += Number(v) || 0; });
    return total;
  }
  function avg(list) {
    return list && list.length ? sum(list) / list.length : NaN;
  }
  function median(list) {
    if (!list || !list.length) return NaN;
    var sorted = list.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }
  function stdev(list, sample) {
    if (!list || list.length < (sample ? 2 : 1)) return NaN;
    var mean = avg(list);
    var acc = 0;
    list.forEach(function (v) { acc += (v - mean) * (v - mean); });
    return Math.sqrt(acc / (list.length - (sample ? 1 : 0)));
  }
  function minOf(list) {
    return list && list.length ? Math.min.apply(null, list) : NaN;
  }
  function maxOf(list) {
    return list && list.length ? Math.max.apply(null, list) : NaN;
  }
  function gcd(a, b) {
    a = Math.abs(Math.round(a)); b = Math.abs(Math.round(b));
    while (b) { var t = a % b; a = b; b = t; }
    return a;
  }
  function lcm(a, b) {
    if (!a || !b) return 0;
    return Math.abs(a * b) / gcd(a, b);
  }
  function isPrime(n) {
    n = Math.floor(Number(n));
    if (n < 2) return false;
    if (n % 2 === 0) return n === 2;
    for (var i = 3; i * i <= n; i += 2) if (n % i === 0) return false;
    return true;
  }
  function toRoman(num) {
    var n = Math.floor(Number(num));
    if (n <= 0 || n >= 4000) return '';
    var table = [
      [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'],
      [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'],
      [5, 'V'], [4, 'IV'], [1, 'I']
    ];
    var out = '';
    table.forEach(function (pair) {
      while (n >= pair[0]) { out += pair[1]; n -= pair[0]; }
    });
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Seeded RNG, hashing, ids                                            */
  /* ------------------------------------------------------------------ */

  /* FNV-1a 32-bit */
  function hashString(str) {
    var s = String(str == null ? '' : str);
    var hash = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      hash ^= s.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
  }
  /* djb2 */
  function hashDjb2(str) {
    var s = String(str == null ? '' : str);
    var hash = 5381;
    for (var i = 0; i < s.length; i++) {
      hash = ((hash << 5) + hash + s.charCodeAt(i)) | 0;
    }
    return hash >>> 0;
  }
  function hashHex(str, length) {
    var a = hashString(str).toString(16);
    var b = hashDjb2(str + '#os2').toString(16);
    var joined = ('00000000' + a).slice(-8) + ('00000000' + b).slice(-8);
    return joined.slice(0, length || 8);
  }

  /* mulberry32: tiny deterministic PRNG, seed is a 32-bit integer. */
  function mulberry32(seed) {
    var state = (Number(seed) || 0) >>> 0;
    return function () {
      state = (state + 0x6D2B79F5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function rngFromString(str) { return mulberry32(hashString(str)); }

  function randInt(rng, lo, hi) {
    var r = isFn(rng) ? rng() : Math.random();
    if (hi == null) { hi = lo; lo = 0; }
    return lo + Math.floor(r * (hi - lo + 1));
  }
  function randFloat(rng, lo, hi) {
    var r = isFn(rng) ? rng() : Math.random();
    if (hi == null) { hi = lo == null ? 1 : lo; lo = 0; }
    return lo + r * (hi - lo);
  }
  function chance(rng, probability) {
    var r = isFn(rng) ? rng() : Math.random();
    return r < (probability == null ? 0.5 : probability);
  }
  function pick(rng, list) {
    if (!list || !list.length) return undefined;
    return list[randInt(rng, 0, list.length - 1)];
  }
  function shuffle(list, rng) {
    var out = (list || []).slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = randInt(rng, 0, i);
      var t = out[i]; out[i] = out[j]; out[j] = t;
    }
    return out;
  }
  function sample(list, count, rng) {
    return shuffle(list, rng).slice(0, Math.max(0, count || 0));
  }
  /* items: [{value, weight}] or parallel weights array. */
  function weightedPick(rng, items, weights) {
    if (!items || !items.length) return undefined;
    var total = 0;
    var ws = items.map(function (item, i) {
      var w = weights ? Number(weights[i]) : Number(item && item.weight);
      if (isNaN(w) || w < 0) w = 0;
      total += w;
      return w;
    });
    if (total <= 0) return pick(rng, items);
    var roll = (isFn(rng) ? rng() : Math.random()) * total;
    for (var i = 0; i < items.length; i++) {
      roll -= ws[i];
      if (roll < 0) return weights ? items[i] : items[i].value;
    }
    var last = items[items.length - 1];
    return weights ? last : last.value;
  }

  var idCounter = 0;
  function uuid() {
    try {
      if (typeof crypto !== 'undefined' && isFn(crypto.randomUUID)) {
        return crypto.randomUUID();
      }
    } catch (e) { /* fallback below */ }
    var rng = mulberry32((Date.now() ^ (++idCounter * 2654435761)) >>> 0);
    var hex = '0123456789abcdef';
    var out = '';
    for (var i = 0; i < 36; i++) {
      if (i === 8 || i === 13 || i === 18 || i === 23) out += '-';
      else if (i === 14) out += '4';
      else if (i === 19) out += hex[(Math.floor(rng() * 4) + 8)];
      else out += hex[Math.floor(rng() * 16)];
    }
    return out;
  }
  function shortId(prefix, length) {
    var alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
    var rng = mulberry32(hashString(Date.now() + ':' + (++idCounter) + ':' + Math.random()));
    var out = '';
    var len = length || 8;
    for (var i = 0; i < len; i++) out += alphabet[Math.floor(rng() * alphabet.length)];
    return (prefix ? prefix + '-' : '') + out;
  }

  /* ------------------------------------------------------------------ */
  /* Color utilities                                                     */
  /* ------------------------------------------------------------------ */

  function hexToRgb(hex) {
    if (typeof hex !== 'string') return null;
    var s = hex.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{3}$/.test(s)) {
      s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
    }
    if (/^[0-9a-fA-F]{4}$/.test(s)) {
      s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
    }
    if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(s)) return null;
    return {
      r: parseInt(s.slice(0, 2), 16),
      g: parseInt(s.slice(2, 4), 16),
      b: parseInt(s.slice(4, 6), 16),
      a: s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1
    };
  }
  function rgbToHex(r, g, b) {
    if (isObj(r)) { b = r.b; g = r.g; r = r.r; }
    function part(v) {
      var n = clamp(Math.round(Number(v) || 0), 0, 255).toString(16);
      return n.length === 1 ? '0' + n : n;
    }
    return '#' + part(r) + part(g) + part(b);
  }
  function rgbToHsl(r, g, b) {
    if (isObj(r)) { b = r.b; g = r.g; r = r.r; }
    r /= 255; g /= 255; b /= 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var l = (max + min) / 2;
    var hDeg = 0, s = 0;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) hDeg = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) hDeg = (b - r) / d + 2;
      else hDeg = (r - g) / d + 4;
      hDeg *= 60;
    }
    return { h: Math.round(hDeg), s: roundTo(s * 100, 1), l: roundTo(l * 100, 1) };
  }
  function hslToRgb(hDeg, s, l) {
    if (isObj(hDeg)) { l = hDeg.l; s = hDeg.s; hDeg = hDeg.h; }
    hDeg = ((Number(hDeg) % 360) + 360) % 360 / 360;
    s = clamp(Number(s) / 100, 0, 1);
    l = clamp(Number(l) / 100, 0, 1);
    if (s === 0) {
      var gray = Math.round(l * 255);
      return { r: gray, g: gray, b: gray, a: 1 };
    }
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    function hue2rgb(t) {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    return {
      r: Math.round(hue2rgb(hDeg + 1 / 3) * 255),
      g: Math.round(hue2rgb(hDeg) * 255),
      b: Math.round(hue2rgb(hDeg - 1 / 3) * 255),
      a: 1
    };
  }
  function hslToHex(hDeg, s, l) { return rgbToHex(hslToRgb(hDeg, s, l)); }
  function hexToHsl(hex) {
    var rgb = hexToRgb(hex);
    return rgb ? rgbToHsl(rgb) : null;
  }
  function adjustHsl(hex, dh, ds, dl) {
    var hsl = hexToHsl(hex);
    if (!hsl) return hex;
    return hslToHex(hsl.h + (dh || 0),
      clamp(hsl.s + (ds || 0), 0, 100),
      clamp(hsl.l + (dl || 0), 0, 100));
  }
  function lighten(hex, amount) { return adjustHsl(hex, 0, 0, amount == null ? 10 : amount); }
  function darken(hex, amount) { return adjustHsl(hex, 0, 0, -(amount == null ? 10 : amount)); }
  function saturate(hex, amount) { return adjustHsl(hex, 0, amount == null ? 10 : amount, 0); }
  function desaturate(hex, amount) { return adjustHsl(hex, 0, -(amount == null ? 10 : amount), 0); }
  function rotateHue(hex, degrees) { return adjustHsl(hex, degrees || 0, 0, 0); }
  function complement(hex) { return rotateHue(hex, 180); }

  function mix(hexA, hexB, t) {
    var a = hexToRgb(hexA), b = hexToRgb(hexB);
    if (!a || !b) return hexA;
    var k = clamp(t == null ? 0.5 : t, 0, 1);
    return rgbToHex(lerp(a.r, b.r, k), lerp(a.g, b.g, k), lerp(a.b, b.b, k));
  }
  function withAlpha(hex, alpha) {
    var rgb = hexToRgb(hex);
    if (!rgb) return hex;
    return 'rgba(' + rgb.r + ',' + rgb.g + ',' + rgb.b + ',' +
      clamp(alpha == null ? 1 : alpha, 0, 1) + ')';
  }

  /* WCAG relative luminance + contrast ratio. */
  function luminance(hex) {
    var rgb = hexToRgb(hex);
    if (!rgb) return 0;
    function channel(v) {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
  }
  function contrastRatio(hexA, hexB) {
    var la = luminance(hexA), lb = luminance(hexB);
    var hi = Math.max(la, lb), lo = Math.min(la, lb);
    return roundTo((hi + 0.05) / (lo + 0.05), 2);
  }
  function bestTextOn(hex) {
    return contrastRatio(hex, '#ffffff') >= contrastRatio(hex, '#111111')
      ? '#ffffff' : '#111111';
  }
  function isDark(hex) { return luminance(hex) < 0.22; }

  /* palette(base, 'complementary'|'analogous'|'triadic'|'split'|
     'tetradic'|'monochromatic'|'shades', count) -> [hex, ...] */
  function palette(base, kind, count) {
    var hsl = hexToHsl(base);
    if (!hsl) return [];
    var n = count || 5;
    var out = [];
    var i;
    switch (kind) {
      case 'complementary':
        out = [base, complement(base), lighten(base, 16), darken(base, 16),
          lighten(complement(base), 16)];
        break;
      case 'triadic':
        out = [base, rotateHue(base, 120), rotateHue(base, 240),
          lighten(base, 18), darken(rotateHue(base, 120), 12)];
        break;
      case 'split':
        out = [base, rotateHue(base, 150), rotateHue(base, 210),
          lighten(base, 18), darken(base, 14)];
        break;
      case 'tetradic':
        out = [base, rotateHue(base, 90), rotateHue(base, 180), rotateHue(base, 270)];
        break;
      case 'monochromatic':
        for (i = 0; i < n; i++) {
          out.push(hslToHex(hsl.h, hsl.s, clamp(18 + i * (64 / Math.max(1, n - 1)), 4, 96)));
        }
        break;
      case 'shades':
        for (i = 0; i < n; i++) out.push(mix(base, '#000000', i / Math.max(1, n - 1) * 0.8));
        break;
      case 'tints':
        for (i = 0; i < n; i++) out.push(mix(base, '#ffffff', i / Math.max(1, n - 1) * 0.8));
        break;
      case 'analogous':
      default:
        var spread = 30;
        for (i = 0; i < n; i++) {
          var offset = n === 1 ? 0 : -spread + (2 * spread * i) / (n - 1);
          out.push(rotateHue(base, offset));
        }
        break;
    }
    return out.slice(0, Math.max(n, out.length)).map(function (c) {
      return rgbToHex(hexToRgb(c));
    });
  }

  function gradientCss(colors, angle, kind) {
    var list = (colors || []).filter(function (c) { return !!hexToRgb(c); });
    if (!list.length) return 'transparent';
    if (list.length === 1) return list[0];
    if (kind === 'radial') return 'radial-gradient(circle, ' + list.join(', ') + ')';
    return 'linear-gradient(' + (angle == null ? 135 : angle) + 'deg, ' +
      list.join(', ') + ')';
  }

  /* Deterministic pleasant color for a string (avatars, tags). */
  function colorFromString(str, opts) {
    opts = opts || {};
    var hue = hashString(str) % 360;
    return hslToHex(hue, opts.saturation == null ? 62 : opts.saturation,
      opts.lightness == null ? 52 : opts.lightness);
  }

  var COLOR_PRESETS = [
    { name: 'WhiskyBoss 藍', hex: '#2f6fed' }, { name: '威士忌琥珀', hex: '#c47b2a' },
    { name: '抹茶綠', hex: '#5d8a4a' }, { name: '櫻花粉', hex: '#e58bb1' },
    { name: '葡萄紫', hex: '#7c4dbd' }, { name: '珊瑚紅', hex: '#e4572e' },
    { name: '海洋青', hex: '#1791a8' }, { name: '石墨灰', hex: '#5a6270' },
    { name: '芥末黃', hex: '#d9a514' }, { name: '薄荷綠', hex: '#3bb08f' }
  ];

  /* ------------------------------------------------------------------ */
  /* Text utilities                                                      */
  /* ------------------------------------------------------------------ */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function slugify(text, opts) {
    opts = opts || {};
    var s = String(text == null ? '' : text).trim().toLowerCase();
    /* Keep CJK characters (valid in ids/anchors), drop punctuation. */
    s = s.replace(/[\s_]+/g, '-')
      .replace(/[^a-z0-9\-\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g, '')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!s) s = opts.fallback || 'untitled';
    if (opts.maxLength && s.length > opts.maxLength) {
      s = s.slice(0, opts.maxLength).replace(/-+$/, '');
    }
    return s;
  }

  function truncate(text, maxLength, ellipsis) {
    var s = String(text == null ? '' : text);
    var max = maxLength == null ? 80 : maxLength;
    var chars = Array.from(s);
    if (chars.length <= max) return s;
    var tail = ellipsis == null ? '…' : ellipsis;
    return chars.slice(0, Math.max(0, max - Array.from(tail).length)).join('') + tail;
  }

  function truncateMiddle(text, maxLength) {
    var s = String(text == null ? '' : text);
    var chars = Array.from(s);
    var max = maxLength == null ? 40 : maxLength;
    if (chars.length <= max) return s;
    var keep = Math.max(2, max - 1);
    var head = Math.ceil(keep / 2);
    var tail = Math.floor(keep / 2);
    return chars.slice(0, head).join('') + '…' + chars.slice(chars.length - tail).join('');
  }

  var CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g;

  /* CJK-aware counts: each CJK character counts as one "word". */
  function wordCount(text) {
    var s = String(text == null ? '' : text);
    var cjkMatches = s.match(CJK_RE);
    var cjk = cjkMatches ? cjkMatches.length : 0;
    var rest = s.replace(CJK_RE, ' ');
    var words = rest.split(/\s+/).filter(function (w) { return /[0-9A-Za-z]/.test(w); });
    var lines = s === '' ? 0 : s.split(/\n/).length;
    var paragraphs = s.split(/\n\s*\n/).filter(function (p) { return p.trim(); }).length;
    return {
      chars: Array.from(s).length,
      charsNoSpace: Array.from(s.replace(/\s/g, '')).length,
      cjk: cjk,
      words: words.length,
      total: cjk + words.length,
      lines: lines,
      paragraphs: paragraphs,
      sentences: (s.match(/[。！？!?\.]+/g) || []).length
    };
  }

  /* Minutes to read; ~400 CJK chars/min, ~200 Latin words/min. */
  function readingTime(text) {
    var counts = wordCount(text);
    var minutes = counts.cjk / 400 + counts.words / 200;
    return {
      minutes: roundTo(minutes, 2),
      seconds: Math.round(minutes * 60),
      text: minutes < 1 ? '不到 1 分鐘' : '約 ' + Math.ceil(minutes) + ' 分鐘',
      counts: counts
    };
  }

  function extractTags(text) {
    var s = String(text == null ? '' : text);
    var out = [];
    var re = /#([^\s#.,;:!?，。；：！？、()\[\]{}<>"']+)/g;
    var m;
    while ((m = re.exec(s)) !== null) {
      var tag = m[1].replace(/[.,;:!?，。；：！？、]+$/, '');
      if (tag && out.indexOf(tag) < 0) out.push(tag);
    }
    return out;
  }

  function extractMentions(text) {
    var s = String(text == null ? '' : text);
    var out = [];
    var re = /@([A-Za-z0-9_\-\u3400-\u9fff]+)/g;
    var m;
    while ((m = re.exec(s)) !== null) {
      if (out.indexOf(m[1]) < 0) out.push(m[1]);
    }
    return out;
  }

  function extractUrls(text) {
    var s = String(text == null ? '' : text);
    var matches = s.match(/https?:\/\/[^\s<>"'）】」』]+/g) || [];
    return unique(matches.map(function (u) {
      return u.replace(/[.,;:!?，。；：！？、]+$/, '');
    }));
  }

  /* Escape text, then wrap case-insensitive matches of query in <mark>. */
  function highlight(text, query) {
    var s = String(text == null ? '' : text);
    var q = String(query == null ? '' : query).trim();
    if (!q) return esc(s);
    var lower = s.toLowerCase();
    var needle = q.toLowerCase();
    var out = '';
    var pos = 0;
    while (pos < s.length) {
      var idx = lower.indexOf(needle, pos);
      if (idx < 0) { out += esc(s.slice(pos)); break; }
      out += esc(s.slice(pos, idx)) + '<mark>' +
        esc(s.slice(idx, idx + needle.length)) + '</mark>';
      pos = idx + needle.length;
    }
    return out;
  }

  function titleCase(text) {
    return String(text == null ? '' : text).toLowerCase()
      .replace(/(^|[\s\-_/])([a-z])/g, function (m, pre, ch) {
        return pre + ch.toUpperCase();
      });
  }

  function initials(name, max) {
    var s = String(name == null ? '' : name).trim();
    if (!s) return '?';
    var cjk = s.match(CJK_RE);
    if (cjk && cjk.length === Array.from(s.replace(/\s/g, '')).length) {
      return Array.from(s).slice(-(max || 2)).join('');
    }
    return s.split(/\s+/).slice(0, max || 2)
      .map(function (w) { return w.charAt(0).toUpperCase(); }).join('');
  }

  function countOccurrences(text, needle) {
    var s = String(text == null ? '' : text);
    var n = String(needle == null ? '' : needle);
    if (!n) return 0;
    var count = 0, pos = 0;
    while (true) {
      var idx = s.indexOf(n, pos);
      if (idx < 0) return count;
      count++;
      pos = idx + n.length;
    }
  }

  function dedupeLines(text) {
    var seen = {};
    return String(text == null ? '' : text).split('\n').filter(function (line) {
      if (hasOwn(seen, line)) return false;
      seen[line] = true;
      return true;
    }).join('\n');
  }

  function sortLines(text, opts) {
    opts = opts || {};
    var lines = String(text == null ? '' : text).split('\n');
    lines.sort(function (a, b) {
      var cmp = opts.numeric
        ? (parseFloat(a) || 0) - (parseFloat(b) || 0)
        : (a < b ? -1 : (a > b ? 1 : 0));
      return opts.desc ? -cmp : cmp;
    });
    return lines.join('\n');
  }

  function stripMarkdown(md) {
    return String(md == null ? '' : md)
      .replace(/```[^\n]*\n([\s\S]*?)```/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/^>\s?/gm, '')
      .replace(/^\s*[-*+]\s+/gm, '')
      .replace(/^\s*\d+[.)]\s+/gm, '')
      .replace(/(\*\*|__)(.*?)\1/g, '$2')
      .replace(/(\*|_)(.*?)\1/g, '$2')
      .replace(/~~(.*?)~~/g, '$1')
      .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, '')
      .replace(/\|/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /* ------------------------------------------------------------------ */
  /* Markdown-lite renderer (headings/bold/italic/code/lists/links/      */
  /* blockquote/table/hr). Input is HTML-escaped before inline markup,   */
  /* and link/image URLs are restricted to safe protocols.               */
  /* ------------------------------------------------------------------ */

  function safeUrl(url) {
    var u = String(url == null ? '' : url).trim();
    if (/^(https?:|mailto:|#|\/|\.\/|\.\.\/)/i.test(u)) return u;
    if (/^[A-Za-z0-9_\-\.\/]+$/.test(u)) return u; /* relative path */
    return '#';
  }

  function mdInline(escaped) {
    var codeSpans = [];
    var s = escaped.replace(/`([^`]+)`/g, function (m, code) {
      codeSpans.push('<code style="background:rgba(128,128,128,.2);' +
        'padding:1px 5px;border-radius:4px;font-size:.92em;">' + code + '</code>');
      return '\u0000' + (codeSpans.length - 1) + '\u0000';
    });
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, function (m, alt, url) {
      return '<img alt="' + alt + '" src="' + esc(safeUrl(url)) +
        '" style="max-width:100%;border-radius:8px;">';
    });
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (m, label, url) {
      return '<a href="' + esc(safeUrl(url)) + '" target="_blank" ' +
        'rel="noopener noreferrer" style="color:#5b93ff;">' + label + '</a>';
    });
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^_])_([^_\n]+)_/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]+)/g, function (m, pre, url) {
      var clean = url.replace(/[.,;:!?，。；：！？、]+$/, '');
      var tail = url.slice(clean.length);
      return pre + '<a href="' + clean + '" target="_blank" ' +
        'rel="noopener noreferrer" style="color:#5b93ff;">' + clean + '</a>' + tail;
    });
    s = s.replace(/\u0000(\d+)\u0000/g, function (m, i) {
      return codeSpans[Number(i)] || '';
    });
    return s;
  }

  function splitTableRow(line) {
    var s = line.trim();
    if (s.charAt(0) === '|') s = s.slice(1);
    if (s.charAt(s.length - 1) === '|') s = s.slice(0, -1);
    return s.split('|').map(function (cell) { return cell.trim(); });
  }

  function isTableSeparator(line) {
    return /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.indexOf('-') >= 0 &&
      line.indexOf('|') >= 0;
  }

  function renderMarkdown(md, opts) {
    opts = opts || {};
    var lines = String(md == null ? '' : md).replace(/\r\n?/g, '\n').split('\n');
    var html = [];
    var i = 0;

    function renderList(start, ordered) {
      var items = [];
      var j = start;
      var itemRe = ordered ? /^(\s*)\d+[.)]\s+(.*)$/ : /^(\s*)[-*+]\s+(.*)$/;
      while (j < lines.length) {
        var m = lines[j].match(itemRe);
        if (!m) break;
        var indent = m[1].replace(/\t/g, '  ').length;
        var text = m[2];
        var checked = null;
        var task = text.match(/^\[([ xX])\]\s+(.*)$/);
        if (task) { checked = task[1].toLowerCase() === 'x'; text = task[2]; }
        items.push({ indent: indent, text: text, checked: checked });
        j++;
      }
      var tag = ordered ? 'ol' : 'ul';
      var out = ['<' + tag + ' style="margin:6px 0;padding-left:24px;line-height:1.65;">'];
      var baseIndent = items.length ? items[0].indent : 0;
      items.forEach(function (item) {
        var level = Math.min(3, Math.floor((item.indent - baseIndent) / 2));
        var box = item.checked === null ? ''
          : '<input type="checkbox" disabled' + (item.checked ? ' checked' : '') + '> ';
        out.push('<li style="margin:2px 0;margin-left:' + (level * 18) + 'px;' +
          (item.checked === null ? '' : 'list-style:none;margin-left:' +
            (level * 18 - 20) + 'px;') + '">' + box +
          mdInline(esc(item.text)) + '</li>');
      });
      out.push('</' + tag + '>');
      return { html: out.join(''), next: j };
    }

    while (i < lines.length) {
      var line = lines[i];
      var trimmed = line.trim();

      if (trimmed === '') { i++; continue; }

      var fence = trimmed.match(/^```(\S*)\s*$/);
      if (fence) {
        var codeLines = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
          codeLines.push(lines[i]);
          i++;
        }
        i++; /* closing fence */
        html.push('<pre style="background:rgba(0,0,0,.32);padding:12px;' +
          'border-radius:8px;overflow:auto;line-height:1.55;font-size:13px;">' +
          '<code' + (fence[1] ? ' data-lang="' + esc(fence[1]) + '"' : '') + '>' +
          esc(codeLines.join('\n')) + '</code></pre>');
        continue;
      }

      var heading = trimmed.match(/^(#{1,6})\s+(.*)$/);
      if (heading) {
        var level = heading[1].length;
        var sizes = [26, 22, 19, 16, 15, 14];
        html.push('<h' + level + ' style="font-size:' + sizes[level - 1] +
          'px;margin:16px 0 8px;line-height:1.35;">' +
          mdInline(esc(heading[2].replace(/\s+#+\s*$/, ''))) + '</h' + level + '>');
        i++;
        continue;
      }

      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        html.push('<hr style="border:none;border-top:1px solid ' +
          'rgba(128,128,128,.4);margin:16px 0;">');
        i++;
        continue;
      }

      if (/^>\s?/.test(trimmed)) {
        var quoteLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
          quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
          i++;
        }
        html.push('<blockquote style="margin:10px 0;padding:8px 14px;' +
          'border-left:4px solid rgba(47,111,237,.6);' +
          'background:rgba(128,128,128,.08);border-radius:0 8px 8px 0;' +
          'line-height:1.65;">' +
          renderMarkdown(quoteLines.join('\n'), opts) + '</blockquote>');
        continue;
      }

      if (trimmed.indexOf('|') >= 0 && i + 1 < lines.length &&
          isTableSeparator(lines[i + 1])) {
        var headers = splitTableRow(line);
        var aligns = splitTableRow(lines[i + 1]).map(function (cell) {
          if (/^:-+:$/.test(cell)) return 'center';
          if (/^-+:$/.test(cell)) return 'right';
          return 'left';
        });
        i += 2;
        var bodyRows = [];
        while (i < lines.length && lines[i].trim() !== '' &&
               lines[i].indexOf('|') >= 0) {
          bodyRows.push(splitTableRow(lines[i]));
          i++;
        }
        var t = ['<div style="overflow:auto;margin:10px 0;">' +
          '<table style="border-collapse:collapse;font-size:13px;width:100%;">'];
        t.push('<thead><tr>');
        headers.forEach(function (cell, c) {
          t.push('<th style="border:1px solid rgba(128,128,128,.4);' +
            'padding:7px 10px;background:rgba(128,128,128,.14);text-align:' +
            (aligns[c] || 'left') + ';">' + mdInline(esc(cell)) + '</th>');
        });
        t.push('</tr></thead><tbody>');
        bodyRows.forEach(function (row) {
          t.push('<tr>');
          headers.forEach(function (unused, c) {
            t.push('<td style="border:1px solid rgba(128,128,128,.3);' +
              'padding:7px 10px;text-align:' + (aligns[c] || 'left') + ';">' +
              mdInline(esc(row[c] == null ? '' : row[c])) + '</td>');
          });
          t.push('</tr>');
        });
        t.push('</tbody></table></div>');
        html.push(t.join(''));
        continue;
      }

      if (/^\s*[-*+]\s+/.test(line)) {
        var ul = renderList(i, false);
        html.push(ul.html);
        i = ul.next;
        continue;
      }
      if (/^\s*\d+[.)]\s+/.test(line)) {
        var ol = renderList(i, true);
        html.push(ol.html);
        i = ol.next;
        continue;
      }

      var para = [trimmed];
      i++;
      while (i < lines.length) {
        var next = lines[i];
        var nextTrim = next.trim();
        if (nextTrim === '' || /^#{1,6}\s/.test(nextTrim) ||
            /^>\s?/.test(nextTrim) || /^```/.test(nextTrim) ||
            /^\s*[-*+]\s+/.test(next) || /^\s*\d+[.)]\s+/.test(next) ||
            /^(-{3,}|\*{3,}|_{3,})$/.test(nextTrim)) break;
        para.push(nextTrim);
        i++;
      }
      html.push('<p style="margin:8px 0;line-height:1.75;">' +
        para.map(function (p) { return mdInline(esc(p)); }).join('<br>') + '</p>');
    }
    return html.join('\n');
  }

  /* ------------------------------------------------------------------ */
  /* Data utilities                                                      */
  /* ------------------------------------------------------------------ */

  function deepClone(value, seen) {
    if (value === null || typeof value !== 'object') return value;
    seen = seen || [];
    for (var s = 0; s < seen.length; s++) {
      if (seen[s].from === value) return seen[s].to;
    }
    if (isDateLike(value)) return new Date(value.getTime());
    if (value && typeof value.source === 'string' && isFn(value.test) &&
        typeof value.flags === 'string') {
      return new RegExp(value.source, value.flags);
    }
    var out;
    if (Array.isArray(value)) out = [];
    else if (typeof Map !== 'undefined' && value instanceof Map) out = new Map();
    else if (typeof Set !== 'undefined' && value instanceof Set) out = new Set();
    else out = {};
    seen.push({ from: value, to: out });
    if (out instanceof Map) {
      value.forEach(function (v, k) { out.set(deepClone(k, seen), deepClone(v, seen)); });
    } else if (out instanceof Set) {
      value.forEach(function (v) { out.add(deepClone(v, seen)); });
    } else {
      for (var key in value) {
        if (hasOwn(value, key)) out[key] = deepClone(value[key], seen);
      }
    }
    return out;
  }

  function deepEqual(a, b) {
    if (a === b) return true;
    if (typeof a === 'number' && typeof b === 'number' && isNaN(a) && isNaN(b)) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
      return false;
    }
    if (isDateLike(a) || isDateLike(b)) {
      return isDateLike(a) && isDateLike(b) && a.getTime() === b.getTime();
    }
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    var keysA = Object.keys(a), keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (var i = 0; i < keysA.length; i++) {
      var key = keysA[i];
      if (!hasOwn(b, key) || !deepEqual(a[key], b[key])) return false;
    }
    return true;
  }

  function keyOf(item, key) {
    if (isFn(key)) return key(item);
    if (key == null) return item;
    return item == null ? undefined : item[key];
  }

  function groupBy(list, key) {
    var out = {};
    (list || []).forEach(function (item) {
      var k = String(keyOf(item, key));
      if (!out[k]) out[k] = [];
      out[k].push(item);
    });
    return out;
  }

  function countBy(list, key) {
    var out = {};
    (list || []).forEach(function (item) {
      var k = String(keyOf(item, key));
      out[k] = (out[k] || 0) + 1;
    });
    return out;
  }

  /* Stable sort; key is a property name or fn. Numbers sort numerically,
     strings by code point, null/undefined always last. */
  function sortBy(list, key, desc) {
    var decorated = (list || []).map(function (item, index) {
      return { item: item, index: index, value: keyOf(item, key) };
    });
    decorated.sort(function (a, b) {
      var va = a.value, vb = b.value;
      if (va == null && vb == null) return a.index - b.index;
      if (va == null) return 1;
      if (vb == null) return -1;
      var cmp;
      if (typeof va === 'number' && typeof vb === 'number') cmp = va - vb;
      else if (isDateLike(va) && isDateLike(vb)) cmp = va.getTime() - vb.getTime();
      else cmp = String(va) < String(vb) ? -1 : (String(va) > String(vb) ? 1 : 0);
      if (cmp === 0) return a.index - b.index;
      return desc ? -cmp : cmp;
    });
    return decorated.map(function (d) { return d.item; });
  }

  function unique(list, key) {
    var seen = {};
    var out = [];
    (list || []).forEach(function (item) {
      var k = keyOf(item, key);
      var id = typeof k + ':' + String(k);
      if (!hasOwn(seen, id)) { seen[id] = true; out.push(item); }
    });
    return out;
  }

  function chunk(list, size) {
    var n = Math.max(1, Math.floor(size) || 1);
    var out = [];
    var arr = list || [];
    for (var i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
    return out;
  }

  function flatten(list, depth) {
    var maxDepth = depth == null ? 1 : depth;
    var out = [];
    (list || []).forEach(function (item) {
      if (Array.isArray(item) && maxDepth > 0) {
        out = out.concat(flatten(item, maxDepth - 1));
      } else out.push(item);
    });
    return out;
  }

  function range(start, end, step) {
    if (end == null) { end = start; start = 0; }
    step = step || (end >= start ? 1 : -1);
    var out = [];
    if (step > 0) for (var i = start; i < end; i += step) out.push(i);
    else for (var j = start; j > end; j += step) out.push(j);
    return out;
  }

  function zip() {
    var lists = Array.prototype.slice.call(arguments);
    var length = lists.length ? Math.min.apply(null, lists.map(function (l) {
      return l ? l.length : 0;
    })) : 0;
    var out = [];
    for (var i = 0; i < length; i++) {
      out.push(lists.map(function (l) { return l[i]; }));
    }
    return out;
  }

  function pickKeys(obj, keys) {
    var out = {};
    (keys || []).forEach(function (k) {
      if (obj && hasOwn(obj, k)) out[k] = obj[k];
    });
    return out;
  }

  function omitKeys(obj, keys) {
    var skip = {};
    (keys || []).forEach(function (k) { skip[k] = true; });
    var out = {};
    for (var k in obj) {
      if (hasOwn(obj, k) && !skip[k]) out[k] = obj[k];
    }
    return out;
  }

  function getPath(obj, path, fallback) {
    if (obj == null || !path) return fallback;
    var parts = String(path).split('.');
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (cur == null || typeof cur !== 'object') return fallback;
      cur = cur[parts[i]];
    }
    return cur === undefined ? fallback : cur;
  }

  function setPath(obj, path, value) {
    if (!isObj(obj) && !Array.isArray(obj)) return obj;
    var parts = String(path).split('.');
    var cur = obj;
    for (var i = 0; i < parts.length - 1; i++) {
      if (!isObj(cur[parts[i]]) && !Array.isArray(cur[parts[i]])) cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
    return obj;
  }

  function debounce(fn, wait, opts) {
    opts = opts || {};
    var timer = null;
    var lastArgs = null;
    var lastThis = null;
    function invoke() {
      timer = null;
      var args = lastArgs, self = lastThis;
      lastArgs = lastThis = null;
      return fn.apply(self, args);
    }
    function debounced() {
      lastArgs = Array.prototype.slice.call(arguments);
      lastThis = this;
      if (opts.leading && timer === null) {
        timer = setTimeout(function () { timer = null; }, wait || 0);
        return invoke();
      }
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(invoke, wait || 0);
      return undefined;
    }
    debounced.cancel = function () {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      lastArgs = lastThis = null;
    };
    debounced.flush = function () {
      if (timer === null || !lastArgs) return undefined;
      clearTimeout(timer);
      return invoke();
    };
    debounced.pending = function () { return timer !== null && !!lastArgs; };
    return debounced;
  }

  function throttle(fn, wait) {
    var lastRun = 0;
    var timer = null;
    var pendingArgs = null;
    var pendingThis = null;
    function throttled() {
      var now = Date.now();
      var remaining = (wait || 0) - (now - lastRun);
      pendingArgs = Array.prototype.slice.call(arguments);
      pendingThis = this;
      if (remaining <= 0) {
        if (timer !== null) { clearTimeout(timer); timer = null; }
        lastRun = now;
        var args = pendingArgs, self = pendingThis;
        pendingArgs = pendingThis = null;
        return fn.apply(self, args);
      }
      if (timer === null) {
        timer = setTimeout(function () {
          timer = null;
          lastRun = Date.now();
          if (pendingArgs) {
            var args = pendingArgs, self = pendingThis;
            pendingArgs = pendingThis = null;
            fn.apply(self, args);
          }
        }, remaining);
      }
      return undefined;
    }
    throttled.cancel = function () {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      pendingArgs = pendingThis = null;
    };
    return throttled;
  }

  function memoize(fn, keyFn, maxSize) {
    var cache = {};
    var order = [];
    var limit = maxSize || 128;
    function memoized() {
      var args = Array.prototype.slice.call(arguments);
      var key = isFn(keyFn) ? String(keyFn.apply(null, args))
        : JSON.stringify(args);
      if (hasOwn(cache, key)) return cache[key];
      var value = fn.apply(this, args);
      cache[key] = value;
      order.push(key);
      if (order.length > limit) delete cache[order.shift()];
      return value;
    }
    memoized.clear = function () { cache = {}; order = []; };
    memoized.size = function () { return order.length; };
    return memoized;
  }

  function once(fn) {
    var called = false;
    var result;
    return function () {
      if (!called) {
        called = true;
        result = fn.apply(this, arguments);
      }
      return result;
    };
  }

  /* ---------------- CSV ---------------- */

  /* RFC-4180-ish parser: quoted fields, embedded commas/newlines, CRLF.
     opts: {delimiter, headers:true -> array of objects} */
  function parseCsv(text, opts) {
    opts = opts || {};
    var delimiter = opts.delimiter || ',';
    var s = String(text == null ? '' : text).replace(/^\uFEFF/, '');
    var rows = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    var i = 0;
    function endField() { row.push(field); field = ''; }
    function endRow() { endField(); rows.push(row); row = []; }
    while (i < s.length) {
      var ch = s[i];
      if (inQuotes) {
        if (ch === '"') {
          if (s[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQuotes = false;
          i++;
          continue;
        }
        field += ch;
        i++;
        continue;
      }
      if (ch === '"' && field === '') { inQuotes = true; i++; continue; }
      if (ch === delimiter) { endField(); i++; continue; }
      if (ch === '\r') {
        if (s[i + 1] === '\n') i++;
        endRow();
        i++;
        continue;
      }
      if (ch === '\n') { endRow(); i++; continue; }
      field += ch;
      i++;
    }
    if (field !== '' || row.length) endRow();
    rows = rows.filter(function (r) {
      return !(r.length === 1 && r[0] === '');
    });
    if (!opts.headers) return rows;
    if (!rows.length) return [];
    var headers = rows[0].map(function (hcell) { return hcell.trim(); });
    return rows.slice(1).map(function (r) {
      var obj = {};
      headers.forEach(function (header, idx) {
        obj[header] = r[idx] === undefined ? '' : r[idx];
      });
      return obj;
    });
  }

  function csvEscape(value, delimiter) {
    var s = value == null ? '' : String(value);
    if (s.indexOf(delimiter) >= 0 || s.indexOf('"') >= 0 ||
        s.indexOf('\n') >= 0 || s.indexOf('\r') >= 0) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  /* rows: array of arrays, or array of objects (headers from first row
     keys unless opts.columns given). */
  function stringifyCsv(rows, opts) {
    opts = opts || {};
    var delimiter = opts.delimiter || ',';
    var list = rows || [];
    if (!list.length) return '';
    var lines = [];
    if (isObj(list[0])) {
      var columns = opts.columns || Object.keys(list[0]);
      if (opts.headers !== false) {
        lines.push(columns.map(function (c) { return csvEscape(c, delimiter); })
          .join(delimiter));
      }
      list.forEach(function (row) {
        lines.push(columns.map(function (c) {
          return csvEscape(row[c], delimiter);
        }).join(delimiter));
      });
    } else {
      list.forEach(function (row) {
        lines.push((row || []).map(function (cell) {
          return csvEscape(cell, delimiter);
        }).join(delimiter));
      });
    }
    return lines.join(opts.crlf ? '\r\n' : '\n') + '\n';
  }

  /* ---------------- INI ---------------- */

  function iniValue(raw) {
    var s = raw.trim();
    if (/^".*"$/.test(s) || /^'.*'$/.test(s)) return s.slice(1, -1);
    if (/^(true|yes|on)$/i.test(s)) return true;
    if (/^(false|no|off)$/i.test(s)) return false;
    if (/^-?\d+$/.test(s)) return parseInt(s, 10);
    if (/^-?\d*\.\d+$/.test(s)) return parseFloat(s);
    return s;
  }

  function parseIni(text) {
    var out = {};
    var section = out;
    String(text == null ? '' : text).split(/\r?\n/).forEach(function (rawLine) {
      var line = rawLine.trim();
      if (!line || line[0] === ';' || line[0] === '#') return;
      var sectionMatch = line.match(/^\[(.+)\]$/);
      if (sectionMatch) {
        var name = sectionMatch[1].trim();
        if (!isObj(out[name])) out[name] = {};
        section = out[name];
        return;
      }
      var eq = line.indexOf('=');
      var colon = line.indexOf(':');
      var splitAt = eq >= 0 ? eq : colon;
      if (splitAt < 0) { section[line] = true; return; }
      var key = line.slice(0, splitAt).trim();
      var value = line.slice(splitAt + 1).replace(/\s+[;#].*$/, '');
      section[key] = iniValue(value);
    });
    return out;
  }

  function stringifyIni(obj) {
    var lines = [];
    var sections = [];
    Object.keys(obj || {}).forEach(function (key) {
      var value = obj[key];
      if (isObj(value)) sections.push(key);
      else lines.push(key + ' = ' + iniScalar(value));
    });
    sections.forEach(function (name) {
      if (lines.length) lines.push('');
      lines.push('[' + name + ']');
      Object.keys(obj[name]).forEach(function (key) {
        lines.push(key + ' = ' + iniScalar(obj[name][key]));
      });
    });
    return lines.join('\n') + '\n';
  }
  function iniScalar(value) {
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    var s = String(value == null ? '' : value);
    return /[;#\n]/.test(s) ? '"' + s.replace(/"/g, '\\"') + '"' : s;
  }

  /* ---------------- Template ---------------- */

  /* {{name}} escaped, {{{name}}} raw, {{user.name}} paths,
     {{#if flag}}...{{else}}...{{/if}}, {{#each items}}{{this}}{{/each}}
     with {{@index}} inside each. Missing values render as ''. */
  function renderTemplate(template, data) {
    var s = String(template == null ? '' : template);
    data = data || {};

    s = s.replace(/\{\{#each\s+([\w.]+)\}\}([\s\S]*?)\{\{\/each\}\}/g,
      function (m, path, inner) {
        var list = getPath(data, path, []);
        if (!Array.isArray(list)) return '';
        return list.map(function (item, index) {
          var scope = isObj(item)
            ? Object.assign({}, data, item, { this: item, '@index': index })
            : Object.assign({}, data, { this: item, '@index': index });
          return renderTemplate(inner, scope);
        }).join('');
      });

    s = s.replace(/\{\{#if\s+([\w.@]+)\}\}([\s\S]*?)(?:\{\{else\}\}([\s\S]*?))?\{\{\/if\}\}/g,
      function (m, path, yes, no) {
        var value = path === 'this' ? data.this : getPath(data, path, undefined);
        var truthy = !!value && !(Array.isArray(value) && value.length === 0);
        return renderTemplate(truthy ? yes : (no || ''), data);
      });

    s = s.replace(/\{\{\{\s*([\w.@]+)\s*\}\}\}/g, function (m, path) {
      var value = path === 'this' ? data.this : getPath(data, path, '');
      return value == null ? '' : String(value);
    });

    s = s.replace(/\{\{\s*([\w.@]+)\s*\}\}/g, function (m, path) {
      var value = path === 'this' ? data.this : getPath(data, path, '');
      return esc(value == null ? '' : value);
    });

    return s;
  }

  /* ---------------- Line diff (LCS) ---------------- */

  /* Returns ops: [{type:'same'|'add'|'del', text, oldLine, newLine}].
     Falls back to a coarse whole-block diff for very large inputs so the
     O(n*m) table never blows up. */
  function diffLines(oldText, newText, opts) {
    opts = opts || {};
    var a = String(oldText == null ? '' : oldText).split('\n');
    var b = String(newText == null ? '' : newText).split('\n');
    var limit = opts.limit || 2000;
    if (a.length > limit || b.length > limit) {
      var coarse = [];
      a.forEach(function (line, i) {
        coarse.push({ type: 'del', text: line, oldLine: i + 1, newLine: null });
      });
      b.forEach(function (line, i) {
        coarse.push({ type: 'add', text: line, oldLine: null, newLine: i + 1 });
      });
      return coarse;
    }
    var n = a.length, m = b.length;
    var dp = [];
    var i, j;
    for (i = 0; i <= n; i++) dp.push(new Array(m + 1).fill(0));
    for (i = n - 1; i >= 0; i--) {
      for (j = m - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    var ops = [];
    i = 0; j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        ops.push({ type: 'same', text: a[i], oldLine: i + 1, newLine: j + 1 });
        i++; j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: 'del', text: a[i], oldLine: i + 1, newLine: null });
        i++;
      } else {
        ops.push({ type: 'add', text: b[j], oldLine: null, newLine: j + 1 });
        j++;
      }
    }
    while (i < n) {
      ops.push({ type: 'del', text: a[i], oldLine: i + 1, newLine: null });
      i++;
    }
    while (j < m) {
      ops.push({ type: 'add', text: b[j], oldLine: null, newLine: j + 1 });
      j++;
    }
    return ops;
  }

  function diffStats(ops) {
    var stats = { added: 0, removed: 0, unchanged: 0 };
    (ops || []).forEach(function (op) {
      if (op.type === 'add') stats.added++;
      else if (op.type === 'del') stats.removed++;
      else stats.unchanged++;
    });
    return stats;
  }

  /* Unified-diff-flavoured text rendering of diffLines ops. */
  function formatDiff(ops, opts) {
    opts = opts || {};
    var context = opts.context == null ? 3 : opts.context;
    var keep = {};
    (ops || []).forEach(function (op, idx) {
      if (op.type !== 'same') {
        for (var k = idx - context; k <= idx + context; k++) keep[k] = true;
      }
    });
    var lines = [];
    var skipping = false;
    (ops || []).forEach(function (op, idx) {
      if (!keep[idx]) {
        if (!skipping) lines.push('  ⋯');
        skipping = true;
        return;
      }
      skipping = false;
      var prefix = op.type === 'add' ? '+ ' : op.type === 'del' ? '- ' : '  ';
      lines.push(prefix + op.text);
    });
    return lines.join('\n');
  }

  /* ---------------- Fuzzy matching ---------------- */

  function levenshtein(a, b) {
    var s = String(a == null ? '' : a);
    var t = String(b == null ? '' : b);
    if (s === t) return 0;
    if (!s.length) return t.length;
    if (!t.length) return s.length;
    var prev = range(0, t.length + 1);
    var cur = new Array(t.length + 1);
    for (var i = 1; i <= s.length; i++) {
      cur[0] = i;
      for (var j = 1; j <= t.length; j++) {
        var cost = s[i - 1] === t[j - 1] ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      var swap = prev; prev = cur; cur = swap;
    }
    return prev[t.length];
  }

  function similarity(a, b) {
    var s = String(a == null ? '' : a);
    var t = String(b == null ? '' : b);
    var maxLen = Math.max(s.length, t.length);
    if (maxLen === 0) return 1;
    return roundTo(1 - levenshtein(s, t) / maxLen, 4);
  }

  /* Subsequence fuzzy score: higher is better, -Infinity when the query
     is not a subsequence. Bonuses for word starts and consecutive runs. */
  function fuzzyMatch(query, target) {
    var q = String(query == null ? '' : query).toLowerCase();
    var t = String(target == null ? '' : target);
    if (!q) return { score: 0, positions: [] };
    var lower = t.toLowerCase();
    var positions = [];
    var score = 0;
    var searchFrom = 0;
    var prevPos = -2;
    for (var i = 0; i < q.length; i++) {
      var idx = lower.indexOf(q[i], searchFrom);
      if (idx < 0) return { score: -Infinity, positions: [] };
      positions.push(idx);
      score += 10;
      if (idx === prevPos + 1) score += 15;                 /* consecutive */
      if (idx === 0 || /[\s\-_/]/.test(t[idx - 1])) score += 12; /* word start */
      if (t[idx] === String(query)[i]) score += 2;          /* exact case */
      score -= Math.min(8, idx - searchFrom);               /* gap penalty */
      prevPos = idx;
      searchFrom = idx + 1;
    }
    if (lower.indexOf(q) >= 0) score += 40;                 /* substring */
    if (lower === q) score += 100;
    score -= Math.max(0, t.length - q.length) * 0.1;
    return { score: roundTo(score, 2), positions: positions };
  }

  /* Rank items by fuzzy score against key(item); drops non-matches. */
  function fuzzySearch(query, items, key, opts) {
    opts = opts || {};
    var q = String(query == null ? '' : query).trim();
    var list = items || [];
    if (!q) return list.slice(0, opts.limit || list.length);
    var scored = [];
    list.forEach(function (item) {
      var text = key ? String(keyOf(item, key) == null ? '' : keyOf(item, key))
        : String(item);
      var result = fuzzyMatch(q, text);
      if (result.score > -Infinity) {
        scored.push({ item: item, score: result.score, positions: result.positions });
      }
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    var out = scored.map(function (entry) {
      return opts.withScore ? entry : entry.item;
    });
    return opts.limit ? out.slice(0, opts.limit) : out;
  }

  /* ------------------------------------------------------------------ */
  /* Validation                                                          */
  /* ------------------------------------------------------------------ */

  function isEmail(value) {
    var s = String(value == null ? '' : value).trim();
    if (s.length < 3 || s.length > 254) return false;
    return /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(s);
  }

  function isUrl(value, opts) {
    opts = opts || {};
    var s = String(value == null ? '' : value).trim();
    if (!s || /\s/.test(s)) return false;
    try {
      if (typeof URL !== 'undefined') {
        var parsed = new URL(s);
        var protocols = opts.protocols || ['http:', 'https:'];
        return protocols.indexOf(parsed.protocol) >= 0 && !!parsed.hostname;
      }
    } catch (e) { return false; }
    return /^https?:\/\/[^\s.]+\.[^\s]+$/.test(s);
  }

  function isPhoneTW(value) {
    var s = String(value == null ? '' : value).replace(/[\s\-()]/g, '');
    if (/^\+8869\d{8}$/.test(s)) return true;        /* +886 mobile */
    if (/^09\d{8}$/.test(s)) return true;            /* 09xx mobile */
    if (/^0[2-8]\d{7,8}$/.test(s)) return true;      /* landline */
    return false;
  }

  function isHexColor(value) {
    return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
      .test(String(value == null ? '' : value).trim());
  }

  function isIPv4(value) {
    var parts = String(value == null ? '' : value).trim().split('.');
    if (parts.length !== 4) return false;
    return parts.every(function (part) {
      if (!/^\d{1,3}$/.test(part)) return false;
      if (part.length > 1 && part[0] === '0') return false;
      var n = Number(part);
      return n >= 0 && n <= 255;
    });
  }

  var COMMON_PASSWORDS = ['password', '123456', '12345678', 'qwerty', 'abc123',
    '111111', '123123', 'admin', 'letmein', 'iloveyou', '000000', 'password1'];

  /* Score 0-4 with zh-TW feedback. Heuristic only — 示意. */
  function passwordStrength(password) {
    var s = String(password == null ? '' : password);
    var feedback = [];
    var score = 0;
    if (!s) {
      return { score: 0, label: '未輸入', feedback: ['請輸入密碼'] };
    }
    if (s.length >= 8) score++;
    else feedback.push('至少使用 8 個字元');
    if (s.length >= 12) score++;
    else if (s.length >= 8) feedback.push('12 個字元以上更安全');
    var classes = 0;
    if (/[a-z]/.test(s)) classes++;
    if (/[A-Z]/.test(s)) classes++;
    if (/\d/.test(s)) classes++;
    if (/[^A-Za-z0-9]/.test(s)) classes++;
    if (classes >= 3) score++;
    else feedback.push('混合大小寫字母、數字與符號');
    if (classes === 4 && s.length >= 10) score++;
    if (COMMON_PASSWORDS.indexOf(s.toLowerCase()) >= 0) {
      score = 0;
      feedback.push('這是常見弱密碼，請換一個');
    }
    if (/^(.)\1+$/.test(s)) {
      score = Math.min(score, 1);
      feedback.push('不要全部使用相同字元');
    }
    if (/(012|123|234|345|456|567|678|789|abc|bcd|cde)/i.test(s)) {
      feedback.push('避免連續的數字或字母');
      score = Math.max(0, score - 1);
    }
    score = clamp(score, 0, 4);
    var labels = ['非常弱', '弱', '普通', '強', '非常強'];
    return { score: score, label: labels[score], feedback: feedback };
  }

  /* Username: 3-20 chars, letters/digits/underscore/dot/dash, must start
     with a letter or CJK char, no consecutive dots, not reserved. */
  var RESERVED_USERNAMES = ['admin', 'root', 'system', 'kos', 'kavalan',
    'support', 'help', 'null', 'undefined', 'guest', 'user'];
  function validateUsername(value) {
    var s = String(value == null ? '' : value).trim();
    var errors = [];
    var chars = Array.from(s);
    if (chars.length < 3) errors.push('至少需要 3 個字元');
    if (chars.length > 20) errors.push('最多 20 個字元');
    if (s && !/^[A-Za-z\u3400-\u9fff]/.test(s)) {
      errors.push('必須以英文字母或中文開頭');
    }
    if (s && !/^[A-Za-z0-9_.\-\u3400-\u9fff]+$/.test(s)) {
      errors.push('只能使用英文字母、數字、底線、點、連字號或中文');
    }
    if (/\.\./.test(s)) errors.push('不能有連續的點');
    if (/[.\-]$/.test(s)) errors.push('不能以點或連字號結尾');
    if (RESERVED_USERNAMES.indexOf(s.toLowerCase()) >= 0) {
      errors.push('這個名稱已被系統保留');
    }
    return { ok: errors.length === 0, errors: errors, value: s };
  }

  function validateRequired(value, label) {
    var empty = value == null ||
      (typeof value === 'string' && value.trim() === '') ||
      (Array.isArray(value) && value.length === 0);
    return empty ? (label || '此欄位') + '為必填' : null;
  }

  /* ------------------------------------------------------------------ */
  /* Crypto-ish helpers — 僅供示意/教學，不是真正的加密                  */
  /* ------------------------------------------------------------------ */

  var B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  function utf8Bytes(str) {
    var s = String(str == null ? '' : str);
    var bytes = [];
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      if (code < 0x80) bytes.push(code);
      else if (code < 0x800) {
        bytes.push(0xC0 | (code >> 6), 0x80 | (code & 0x3F));
      } else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < s.length) {
        var next = s.charCodeAt(i + 1);
        if (next >= 0xDC00 && next <= 0xDFFF) {
          var cp = 0x10000 + ((code - 0xD800) << 10) + (next - 0xDC00);
          bytes.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3F),
            0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F));
          i++;
          continue;
        }
        bytes.push(0xEF, 0xBF, 0xBD);
      } else {
        bytes.push(0xE0 | (code >> 12), 0x80 | ((code >> 6) & 0x3F),
          0x80 | (code & 0x3F));
      }
    }
    return bytes;
  }

  function utf8Decode(bytes) {
    var out = '';
    var i = 0;
    while (i < bytes.length) {
      var b = bytes[i];
      if (b < 0x80) { out += String.fromCharCode(b); i++; }
      else if ((b & 0xE0) === 0xC0 && i + 1 < bytes.length) {
        out += String.fromCharCode(((b & 0x1F) << 6) | (bytes[i + 1] & 0x3F));
        i += 2;
      } else if ((b & 0xF0) === 0xE0 && i + 2 < bytes.length) {
        out += String.fromCharCode(
          ((b & 0x0F) << 12) | ((bytes[i + 1] & 0x3F) << 6) | (bytes[i + 2] & 0x3F));
        i += 3;
      } else if ((b & 0xF8) === 0xF0 && i + 3 < bytes.length) {
        var cp = ((b & 0x07) << 18) | ((bytes[i + 1] & 0x3F) << 12) |
          ((bytes[i + 2] & 0x3F) << 6) | (bytes[i + 3] & 0x3F);
        cp -= 0x10000;
        out += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
        i += 4;
      } else { out += '\uFFFD'; i++; }
    }
    return out;
  }

  function bytesToBase64(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var a = bytes[i];
      var b = i + 1 < bytes.length ? bytes[i + 1] : 0;
      var c = i + 2 < bytes.length ? bytes[i + 2] : 0;
      out += B64_ALPHABET[a >> 2];
      out += B64_ALPHABET[((a & 3) << 4) | (b >> 4)];
      out += i + 1 < bytes.length ? B64_ALPHABET[((b & 15) << 2) | (c >> 6)] : '=';
      out += i + 2 < bytes.length ? B64_ALPHABET[c & 63] : '=';
    }
    return out;
  }

  function base64ToBytes(text) {
    var s = String(text == null ? '' : text).replace(/\s/g, '');
    var bytes = [];
    var buffer = 0;
    var bits = 0;
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (ch === '=') break;
      var value = B64_ALPHABET.indexOf(ch);
      if (value < 0) continue;
      buffer = (buffer << 6) | value;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        bytes.push((buffer >> bits) & 0xFF);
      }
    }
    return bytes;
  }

  function base64Encode(text) { return bytesToBase64(utf8Bytes(text)); }
  function base64Decode(text) { return utf8Decode(base64ToBytes(text)); }

  /* XOR with a repeating key stream derived from the key hash.
     示意用途：可逆混淆，不是安全加密。Output is base64. */
  function xorCipher(text, key) {
    var keyBytes = utf8Bytes(key || 'kavalan');
    if (!keyBytes.length) keyBytes = [0x5A];
    var rng = mulberry32(hashString(String(key || 'kavalan')));
    var plain = utf8Bytes(text);
    var out = plain.map(function (byte, i) {
      var stream = keyBytes[i % keyBytes.length] ^ Math.floor(rng() * 256);
      return byte ^ stream;
    });
    return bytesToBase64(out);
  }
  function xorDecipher(encoded, key) {
    var keyBytes = utf8Bytes(key || 'kavalan');
    if (!keyBytes.length) keyBytes = [0x5A];
    var rng = mulberry32(hashString(String(key || 'kavalan')));
    var cipher = base64ToBytes(encoded);
    var out = cipher.map(function (byte, i) {
      var stream = keyBytes[i % keyBytes.length] ^ Math.floor(rng() * 256);
      return byte ^ stream;
    });
    return utf8Decode(out);
  }

  function caesar(text, shift) {
    var k = ((Math.round(Number(shift) || 0) % 26) + 26) % 26;
    return String(text == null ? '' : text).replace(/[A-Za-z]/g, function (ch) {
      var base = ch <= 'Z' ? 65 : 97;
      return String.fromCharCode(base + (ch.charCodeAt(0) - base + k) % 26);
    });
  }
  function rot13(text) { return caesar(text, 13); }

  function vigenere(text, key, decode) {
    var keyLetters = String(key == null ? '' : key).toLowerCase()
      .replace(/[^a-z]/g, '');
    if (!keyLetters) return String(text == null ? '' : text);
    var keyIndex = 0;
    return String(text == null ? '' : text).replace(/[A-Za-z]/g, function (ch) {
      var shift = keyLetters.charCodeAt(keyIndex % keyLetters.length) - 97;
      keyIndex++;
      return caesar(ch, decode ? -shift : shift);
    });
  }

  /* Simple checksums for display/dedup — 示意，非密碼學雜湊。 */
  function checksum(text) {
    var bytes = utf8Bytes(text);
    var sum = 0;
    bytes.forEach(function (b) { sum = (sum + b) % 65536; });
    return {
      fnv: hashHex(text, 8),
      djb2: ('00000000' + hashDjb2(text).toString(16)).slice(-8),
      sum16: ('0000' + sum.toString(16)).slice(-4),
      bytes: bytes.length
    };
  }

  var MORSE = {
    A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.',
    H: '....', I: '..', J: '.---', K: '-.-', L: '.-..', M: '--', N: '-.',
    O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-',
    V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
    '0': '-----', '1': '.----', '2': '..---', '3': '...--', '4': '....-',
    '5': '.....', '6': '-....', '7': '--...', '8': '---..', '9': '----.',
    '.': '.-.-.-', ',': '--..--', '?': '..--..', '!': '-.-.--', '/': '-..-.'
  };
  var MORSE_REVERSE = {};
  Object.keys(MORSE).forEach(function (k) { MORSE_REVERSE[MORSE[k]] = k; });

  function morseEncode(text) {
    return String(text == null ? '' : text).toUpperCase().split(/\s+/)
      .filter(Boolean)
      .map(function (word) {
        return Array.from(word).map(function (ch) {
          return MORSE[ch] || '';
        }).filter(Boolean).join(' ');
      })
      .filter(Boolean)
      .join(' / ');
  }
  function morseDecode(code) {
    return String(code == null ? '' : code).split(/\s*\/\s*/)
      .map(function (word) {
        return word.trim().split(/\s+/).filter(Boolean)
          .map(function (symbol) { return MORSE_REVERSE[symbol] || '?'; })
          .join('');
      })
      .filter(Boolean)
      .join(' ');
  }

  /* ------------------------------------------------------------------ */
  /* Settings schema helper                                              */
  /* ------------------------------------------------------------------ */

  /* schema: { key: {label, type:'string'|'number'|'boolean'|'select'|
     'color', default, options?, min?, max?, hint?} }
     Values persist through store under `prefix` (default 'settings'). */
  function createSettings(schema, prefix) {
    var storeKey = prefix || 'settings';
    var defs = schema || {};

    function defaults() {
      var out = {};
      Object.keys(defs).forEach(function (key) {
        out[key] = deepClone(defs[key].default);
      });
      return out;
    }

    function validateValue(key, value) {
      var def = defs[key];
      if (!def) return { ok: false, error: '未知的設定項目：' + key };
      switch (def.type) {
        case 'boolean':
          if (typeof value !== 'boolean') {
            return { ok: false, error: (def.label || key) + ' 必須是開/關' };
          }
          return { ok: true, value: value };
        case 'number': {
          var n = Number(value);
          if (isNaN(n)) return { ok: false, error: (def.label || key) + ' 必須是數字' };
          if (def.min != null) n = Math.max(def.min, n);
          if (def.max != null) n = Math.min(def.max, n);
          if (def.step) n = roundTo(n, 6);
          return { ok: true, value: n };
        }
        case 'select': {
          var options = (def.options || []).map(function (o) {
            return isObj(o) ? o.value : o;
          });
          if (options.indexOf(value) < 0) {
            return { ok: false, error: (def.label || key) + ' 不是有效選項' };
          }
          return { ok: true, value: value };
        }
        case 'color':
          if (!isHexColor(value)) {
            return { ok: false, error: (def.label || key) + ' 必須是 #rrggbb 色碼' };
          }
          return { ok: true, value: rgbToHex(hexToRgb(value)) };
        case 'string':
        default: {
          var s = String(value == null ? '' : value);
          if (def.maxLength && s.length > def.maxLength) {
            s = s.slice(0, def.maxLength);
          }
          if (def.pattern && !(new RegExp(def.pattern)).test(s)) {
            return { ok: false, error: (def.label || key) + ' 格式不正確' };
          }
          return { ok: true, value: s };
        }
      }
    }

    function readAll() {
      var saved = store.get(storeKey, null);
      var out = defaults();
      if (isObj(saved)) {
        Object.keys(defs).forEach(function (key) {
          if (hasOwn(saved, key)) {
            var checked = validateValue(key, saved[key]);
            if (checked.ok) out[key] = checked.value;
          }
        });
      }
      return out;
    }

    var api = {
      schema: defs,
      defaults: defaults,
      all: readAll,
      get: function (key) {
        var all = readAll();
        return hasOwn(all, key) ? all[key] : undefined;
      },
      /* Returns {ok, value?, error?}; emits os2:settings on success. */
      set: function (key, value) {
        var checked = validateValue(key, value);
        if (!checked.ok) return checked;
        var all = readAll();
        var previous = all[key];
        all[key] = checked.value;
        store.set(storeKey, all);
        busSafe.emit('os2:settings', {
          key: key, value: checked.value, previous: previous, prefix: storeKey
        });
        return { ok: true, value: checked.value };
      },
      setMany: function (patch) {
        var results = {};
        Object.keys(patch || {}).forEach(function (key) {
          results[key] = api.set(key, patch[key]);
        });
        return results;
      },
      reset: function (key) {
        if (key) return api.set(key, deepClone(defs[key] && defs[key].default));
        store.remove(storeKey);
        busSafe.emit('os2:settings', { key: null, prefix: storeKey, reset: true });
        return { ok: true, value: defaults() };
      },
      validate: validateValue,
      describe: function () {
        var all = readAll();
        return Object.keys(defs).map(function (key) {
          var def = defs[key];
          return {
            key: key, label: def.label || key, type: def.type || 'string',
            value: all[key], default: def.default,
            options: def.options || null, min: def.min, max: def.max,
            hint: def.hint || ''
          };
        });
      },
      onChange: function (fn) {
        return busSafe.on('os2:settings', function (evt) {
          if (evt && evt.prefix === storeKey) fn(evt);
        });
      }
    };
    return api;
  }

  var OS2_PREFS_SCHEMA = {
    accent: { label: '強調色', type: 'color', default: '#2f6fed' },
    density: {
      label: '介面密度', type: 'select', default: 'comfortable',
      options: [
        { value: 'compact', label: '緊湊' },
        { value: 'comfortable', label: '舒適' },
        { value: 'spacious', label: '寬鬆' }
      ]
    },
    animations: { label: '介面動畫', type: 'boolean', default: true },
    sounds: { label: '操作音效', type: 'boolean', default: false },
    launcherView: {
      label: '應用程式庫檢視', type: 'select', default: 'grid',
      options: [
        { value: 'grid', label: '格狀' },
        { value: 'list', label: '列表' }
      ]
    },
    recentLimit: {
      label: '最近使用顯示數量', type: 'number', default: 8, min: 0, max: 24
    },
    userName: {
      label: '顯示名稱', type: 'string', default: '使用者', maxLength: 24
    }
  };

  /* ------------------------------------------------------------------ */
  /* os2 app registry                                                    */
  /* ------------------------------------------------------------------ */

  /* KOS.os2.register(def): id must start with 'os2-'. Tracks the app in
     KOS.os2.appIds / _registry and forwards to KOS.registerApp when the
     host provides it. Duplicate ids are rejected (first wins) so load
     order mistakes surface instead of silently replacing apps. */
  function os2Register(def) {
    if (!isObj(def) || !def.id) {
      return { ok: false, error: '應用程式定義缺少 id' };
    }
    if (String(def.id).indexOf('os2-') !== 0) {
      return { ok: false, error: 'os2 應用程式 id 必須以 os2- 開頭：' + def.id };
    }
    if (os2.appIds.indexOf(def.id) >= 0) {
      return { ok: false, error: '重複註冊的 os2 應用程式：' + def.id, duplicate: true };
    }
    var normalized = {
      id: def.id,
      name: def.name || def.id,
      icon: def.icon || '🧩',
      category: def.category || '工具',
      width: def.width || 760,
      height: def.height || 540,
      single: !!def.single,
      description: def.description || '',
      keywords: def.keywords || '',
      open: def.open
    };
    os2.appIds.push(def.id);
    os2._registry[def.id] = normalized;
    var forwarded = false;
    try {
      if (isFn(KOS.registerApp)) { KOS.registerApp(normalized); forwarded = true; }
    } catch (e) { /* host rejected it; registry copy still tracked */ }
    busSafe.emit('os2:app-registered', { id: def.id, app: normalized });
    return { ok: true, id: def.id, forwarded: forwarded };
  }

  /* All os2 apps: registry entries plus any os2-* apps that were
     registered directly through KOS.registerApp by other modules. */
  function os2ListApps() {
    var seen = {};
    var out = [];
    os2.appIds.forEach(function (id) {
      if (os2._registry[id] && !seen[id]) {
        seen[id] = true;
        out.push(os2._registry[id]);
      }
    });
    try {
      var hostApps = KOS.apps || {};
      Object.keys(hostApps).forEach(function (id) {
        if (id.indexOf('os2-') === 0 && !seen[id]) {
          seen[id] = true;
          out.push(hostApps[id]);
        }
      });
    } catch (e) { /* host registry unavailable */ }
    return out;
  }

  function baseApps() {
    var out = [];
    try {
      var hostApps = KOS.apps || {};
      Object.keys(hostApps).forEach(function (id) {
        if (id.indexOf('os2-') !== 0) out.push(hostApps[id]);
      });
    } catch (e) { /* ignore */ }
    return sortBy(out, 'name');
  }

  os2.register = os2Register;
  os2.listApps = os2ListApps;
  os2.prefs = createSettings(OS2_PREFS_SCHEMA, 'prefs');

  /* ------------------------------------------------------------------ */
  /* Public core surface                                                 */
  /* ------------------------------------------------------------------ */

  var core = {
    version: '2.0.0',

    /* defensive wrappers */
    store: store,
    fs: fsx,
    notifySafe: notifySafe,
    busSafe: busSafe,
    openAppSafe: openAppSafe,

    /* DOM helpers + style constants */
    hasDom: hasDom,
    h: h, clearEl: clearEl, btn: btn, input: inputEl, textarea: textareaEl,
    select: selectEl, checkbox: checkbox, slider: slider, field: field,
    badge: badge, progressBar: progressBar, emptyState: emptyState,
    rootBox: rootBox, tabs: tabs, modal: modal,
    confirmDialog: confirmDialog, promptDialog: promptDialog,
    toast: toast, table: table, searchBox: searchBox, card: card,
    divider: divider, copyText: copyText, downloadText: downloadText,
    styles: {
      TOOLBAR: TOOLBAR, STATUSBAR: STATUSBAR, BTN: BTN,
      BTN_PRIMARY: BTN_PRIMARY, BTN_DANGER: BTN_DANGER, BTN_ON: BTN_ON,
      BTN_GHOST: BTN_GHOST, INPUT: INPUT, CARD: CARD, LABEL: LABEL,
      HINT: HINT, BADGE: BADGE, CHIP: CHIP, CHIP_ON: CHIP_ON,
      SECTION_TITLE: SECTION_TITLE, ROOT: ROOT, SCROLL: SCROLL
    },
    TOOLBAR: TOOLBAR, STATUSBAR: STATUSBAR, BTN: BTN,
    BTN_PRIMARY: BTN_PRIMARY, BTN_DANGER: BTN_DANGER, BTN_ON: BTN_ON,
    INPUT: INPUT, CARD: CARD,

    /* date / time */
    WEEKDAYS_ZH: WEEKDAYS_ZH, WEEKDAYS_SHORT: WEEKDAYS_SHORT,
    MONTHS_ZH: MONTHS_ZH, HOLIDAYS: HOLIDAYS, TIMEZONES: TIMEZONES,
    pad2: pad2, toDate: toDate, isDateLike: isDateLike, isValidDate: isValidDate,
    fmtDate: fmtDate, fmtTime: fmtTime, fmtDateTime: fmtDateTime,
    fmtDuration: fmtDuration, fmtClock: fmtClock, relativeTime: relativeTime,
    startOfDay: startOfDay, endOfDay: endOfDay, startOfWeek: startOfWeek,
    startOfMonth: startOfMonth, endOfMonth: endOfMonth,
    daysInMonth: daysInMonth, isLeapYear: isLeapYear, dayOfYear: dayOfYear,
    addDays: addDays, addMonths: addMonths, addYears: addYears,
    diffDays: diffDays, sameDay: sameDay, isToday: isToday,
    isWeekend: isWeekend, holidayOn: holidayOn,
    holidaysInMonth: holidaysInMonth, nextHoliday: nextHoliday,
    isBusinessDay: isBusinessDay, addBusinessDays: addBusinessDays,
    businessDaysBetween: businessDaysBetween, monthGrid: monthGrid,
    ageOn: ageOn, zodiacSign: zodiacSign, lunarAnimal: lunarAnimal,
    countdown: countdown, findTimezone: findTimezone,
    formatOffset: formatOffset, cityTime: cityTime,
    convertOffsetTime: convertOffsetTime,

    /* number / format */
    clamp: clamp, lerp: lerp, inverseLerp: inverseLerp, mapRange: mapRange,
    roundTo: roundTo, floorTo: floorTo, ceilTo: ceilTo, percent: percent,
    signText: signText, fmtBytes: fmtBytes, fmtInt: fmtInt,
    fmtNumber: fmtNumber, fmtCurrency: fmtCurrency, CURRENCIES: CURRENCIES,
    parseAmount: parseAmount, sum: sum, avg: avg, median: median,
    stdev: stdev, minOf: minOf, maxOf: maxOf, gcd: gcd, lcm: lcm,
    isPrime: isPrime, toRoman: toRoman,

    /* rng / hash / ids */
    hashString: hashString, hashDjb2: hashDjb2, hashHex: hashHex,
    mulberry32: mulberry32, rngFromString: rngFromString,
    randInt: randInt, randFloat: randFloat, chance: chance, pick: pick,
    shuffle: shuffle, sample: sample, weightedPick: weightedPick,
    uuid: uuid, shortId: shortId,

    /* color */
    hexToRgb: hexToRgb, rgbToHex: rgbToHex, rgbToHsl: rgbToHsl,
    hslToRgb: hslToRgb, hslToHex: hslToHex, hexToHsl: hexToHsl,
    lighten: lighten, darken: darken, saturate: saturate,
    desaturate: desaturate, rotateHue: rotateHue, complement: complement,
    mix: mix, withAlpha: withAlpha, luminance: luminance,
    contrastRatio: contrastRatio, bestTextOn: bestTextOn, isDark: isDark,
    palette: palette, gradientCss: gradientCss,
    colorFromString: colorFromString, COLOR_PRESETS: COLOR_PRESETS,

    /* text / markdown */
    esc: esc, slugify: slugify, truncate: truncate,
    truncateMiddle: truncateMiddle, wordCount: wordCount,
    readingTime: readingTime, extractTags: extractTags,
    extractMentions: extractMentions, extractUrls: extractUrls,
    highlight: highlight, titleCase: titleCase, initials: initials,
    countOccurrences: countOccurrences, dedupeLines: dedupeLines,
    sortLines: sortLines, stripMarkdown: stripMarkdown,
    renderMarkdown: renderMarkdown, safeUrl: safeUrl,

    /* data */
    deepClone: deepClone, deepEqual: deepEqual, groupBy: groupBy,
    countBy: countBy, sortBy: sortBy, unique: unique, chunk: chunk,
    flatten: flatten, range: range, zip: zip, pickKeys: pickKeys,
    omitKeys: omitKeys, getPath: getPath, setPath: setPath,
    debounce: debounce, throttle: throttle, memoize: memoize, once: once,
    parseCsv: parseCsv, stringifyCsv: stringifyCsv,
    parseIni: parseIni, stringifyIni: stringifyIni,
    renderTemplate: renderTemplate,
    diffLines: diffLines, diffStats: diffStats, formatDiff: formatDiff,
    levenshtein: levenshtein, similarity: similarity,
    fuzzyMatch: fuzzyMatch, fuzzySearch: fuzzySearch,

    /* validation */
    isEmail: isEmail, isUrl: isUrl, isPhoneTW: isPhoneTW,
    isHexColor: isHexColor, isIPv4: isIPv4,
    passwordStrength: passwordStrength, validateUsername: validateUsername,
    validateRequired: validateRequired,

    /* crypto-ish （示意） */
    base64Encode: base64Encode, base64Decode: base64Decode,
    xorCipher: xorCipher, xorDecipher: xorDecipher,
    caesar: caesar, rot13: rot13, vigenere: vigenere,
    checksum: checksum, morseEncode: morseEncode, morseDecode: morseDecode,

    /* settings + registry */
    createSettings: createSettings, OS2_PREFS_SCHEMA: OS2_PREFS_SCHEMA,
    register: os2Register, listApps: os2ListApps, baseApps: baseApps
  };

  os2.core = core;

  /* ------------------------------------------------------------------ */
  /* App: os2-launcher 應用程式庫                                        */
  /* ------------------------------------------------------------------ */

  if (typeof document === 'undefined' || !KOS.registerApp) return;

  var CATEGORY_ICONS = {
    '系統': '🛠️', '工具': '🧰', '生產力': '📝', '創意': '🎨', '媒體': '🎵',
    '遊戲': '🎮', '網路': '🌐', '教育': '📚', '生活': '🏠', '財務': '💰',
    '開發': '💻', '其他': '🧩'
  };

  function launcherFavorites() {
    var favs = store.get('launcher:favorites', []);
    return Array.isArray(favs) ? favs : [];
  }
  function launcherRecent() {
    var recent = store.get('launcher:recent', []);
    return Array.isArray(recent) ? recent : [];
  }
  function recordLaunch(id) {
    var recent = launcherRecent().filter(function (x) { return x !== id; });
    recent.unshift(id);
    store.set('launcher:recent', recent.slice(0, 24));
  }
  function toggleFavorite(id) {
    var favs = launcherFavorites();
    var idx = favs.indexOf(id);
    if (idx >= 0) favs.splice(idx, 1);
    else favs.push(id);
    store.set('launcher:favorites', favs);
    return idx < 0;
  }

  function openLauncher(args, win) {
    var root = rootBox(win);
    if (!root) return;
    var accent = os2.prefs.get('accent') || '#2f6fed';
    var view = os2.prefs.get('launcherView') || 'grid';
    var query = '';
    var activeCategory = '全部';
    var sortMode = store.get('launcher:sort', 'category');

    var toolbar = h('div', TOOLBAR, null, root);
    h('span', 'font-size:17px;', '🗂️', toolbar);
    h('strong', 'font-size:15px;', '應用程式庫', toolbar);
    var search = searchBox(toolbar, {
      placeholder: '搜尋應用程式名稱、分類或關鍵字…',
      onQuery: function (q) { query = q; render(); }
    });
    var viewBtn = btn(view === 'grid' ? '☰ 列表' : '▦ 格狀', toolbar, function () {
      view = view === 'grid' ? 'list' : 'grid';
      os2.prefs.set('launcherView', view);
      viewBtn.textContent = view === 'grid' ? '☰ 列表' : '▦ 格狀';
      render();
    }, { title: '切換檢視方式' });
    var sortSelect = selectEl(toolbar, [
      { value: 'category', label: '依分類' },
      { value: 'name', label: '依名稱' },
      { value: 'recent', label: '最近使用' }
    ], {
      value: sortMode,
      onChange: function (v) {
        sortMode = v;
        store.set('launcher:sort', v);
        render();
      }
    });
    sortSelect.title = '排序方式';
    btn('↻ 重新整理', toolbar, function () { render(); },
      { title: '重新讀取已註冊的應用程式' });

    var chipsBar = h('div',
      'display:flex;gap:6px;flex-wrap:wrap;padding:9px 12px 2px;flex:0 0 auto;',
      null, root);
    var scroll = h('div', SCROLL, null, root);
    var status = h('div', STATUSBAR, null, root);

    function allApps() {
      return os2ListApps().concat(baseApps());
    }
    function appMatches(app) {
      if (activeCategory !== '全部' && (app.category || '其他') !== activeCategory) {
        return false;
      }
      if (!query) return true;
      var haystack = [app.name, app.id, app.category, app.description,
        app.keywords].join(' ');
      return fuzzyMatch(query, haystack).score > -Infinity ||
        haystack.toLowerCase().indexOf(query.toLowerCase()) >= 0;
    }
    function launch(app) {
      recordLaunch(app.id);
      openAppSafe(app.id);
      renderStatus();
    }

    function renderChips(apps) {
      clearEl(chipsBar);
      var counts = countBy(apps, function (app) { return app.category || '其他'; });
      var categories = ['全部'].concat(sortBy(Object.keys(counts), null));
      if (categories.indexOf(activeCategory) < 0) activeCategory = '全部';
      categories.forEach(function (category) {
        var label = category === '全部'
          ? '全部（' + apps.length + '）'
          : (CATEGORY_ICONS[category] || '🧩') + ' ' + category +
            '（' + counts[category] + '）';
        var chip = btn(label, chipsBar, function () {
          activeCategory = category;
          render();
        });
        chip.setAttribute('style',
          activeCategory === category ? CHIP_ON : CHIP);
      });
    }

    function appCard(app, parent) {
      var favs = launcherFavorites();
      var isFav = favs.indexOf(app.id) >= 0;
      var isOs2 = app.id.indexOf('os2-') === 0;
      var cardEl = h('div',
        CARD + 'display:flex;flex-direction:column;gap:5px;cursor:pointer;' +
        'position:relative;min-height:104px;',
        null, parent);
      cardEl.title = '開啟「' + app.name + '」（' + app.id + '）';
      var top = h('div', 'display:flex;align-items:flex-start;gap:8px;', null, cardEl);
      h('span',
        'font-size:26px;line-height:1;width:44px;height:44px;flex:0 0 auto;' +
        'display:flex;align-items:center;justify-content:center;border-radius:11px;' +
        'background:' + withAlpha(colorFromString(app.id), 0.18) + ';',
        app.icon || '🧩', top);
      var nameWrap = h('div', 'flex:1 1 auto;min-width:0;', null, top);
      var nameEl = h('div',
        'font-weight:700;font-size:14px;white-space:nowrap;overflow:hidden;' +
        'text-overflow:ellipsis;', null, nameWrap);
      nameEl.innerHTML = highlight(app.name || app.id, query);
      h('div', HINT, (app.category || '其他') + (isOs2 ? ' · OS 2.0' : ' · 內建'),
        nameWrap);
      var star = btn(isFav ? '★' : '☆', top, function (ev) {
        ev.stopPropagation();
        var nowFav = toggleFavorite(app.id);
        toast(root, nowFav ? '已加入我的最愛：' + app.name
          : '已移除我的最愛：' + app.name, { icon: '⭐', ms: 1800 });
        render();
      }, { ghost: true, title: isFav ? '移除我的最愛' : '加入我的最愛' });
      star.style.color = isFav ? '#e8b10e' : 'inherit';
      star.style.fontSize = '16px';
      star.style.padding = '0 4px';
      if (app.description) {
        h('div', HINT + 'display:-webkit-box;-webkit-line-clamp:2;' +
          '-webkit-box-orient:vertical;overflow:hidden;',
          truncate(app.description, 90), cardEl);
      }
      cardEl.addEventListener('click', function () { launch(app); });
      cardEl.addEventListener('mouseenter', function () {
        cardEl.style.borderColor = accent;
      });
      cardEl.addEventListener('mouseleave', function () {
        cardEl.style.borderColor = '';
      });
      return cardEl;
    }

    function appRow(app, parent) {
      var favs = launcherFavorites();
      var isFav = favs.indexOf(app.id) >= 0;
      var row = h('div',
        'display:flex;align-items:center;gap:10px;padding:8px 10px;' +
        'border-bottom:1px solid rgba(128,128,128,.18);cursor:pointer;',
        null, parent);
      h('span', 'font-size:20px;width:30px;text-align:center;flex:0 0 auto;',
        app.icon || '🧩', row);
      var nameEl = h('span', 'font-weight:600;flex:0 1 220px;min-width:0;' +
        'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', null, row);
      nameEl.innerHTML = highlight(app.name || app.id, query);
      badge(row, app.category || '其他',
        app.id.indexOf('os2-') === 0 ? accent : '#8a8f98');
      h('span', HINT + 'flex:1 1 auto;white-space:nowrap;overflow:hidden;' +
        'text-overflow:ellipsis;', app.description || app.id, row);
      var star = btn(isFav ? '★' : '☆', row, function (ev) {
        ev.stopPropagation();
        toggleFavorite(app.id);
        render();
      }, { ghost: true, title: isFav ? '移除我的最愛' : '加入我的最愛' });
      star.style.color = isFav ? '#e8b10e' : 'inherit';
      row.addEventListener('click', function () { launch(app); });
      return row;
    }

    function renderGroup(title, icon, apps) {
      if (!apps.length) return;
      var heading = h('div', SECTION_TITLE, null, scroll);
      heading.textContent = (icon ? icon + ' ' : '') + title +
        '（' + apps.length + '）';
      if (view === 'grid') {
        var grid = h('div',
          'display:grid;grid-template-columns:repeat(auto-fill,minmax(205px,1fr));' +
          'gap:10px;', null, scroll);
        apps.forEach(function (app) { appCard(app, grid); });
      } else {
        var list = h('div',
          'border:1px solid rgba(128,128,128,.28);border-radius:10px;overflow:hidden;',
          null, scroll);
        apps.forEach(function (app) { appRow(app, list); });
      }
    }

    function renderStatus() {
      var os2Count = os2ListApps().length;
      var baseCount = baseApps().length;
      var favCount = launcherFavorites().length;
      var recentCount = launcherRecent().length;
      clearEl(status);
      h('span', null, 'OS 2.0 應用程式 ' + os2Count + ' 個', status);
      h('span', null, '內建應用程式 ' + baseCount + ' 個', status);
      h('span', null, '⭐ 我的最愛 ' + favCount, status);
      h('span', null, '🕘 最近使用 ' + recentCount, status);
      h('span', 'margin-left:auto;', fmtDate(new Date(), { weekday: true }), status);
    }

    function render() {
      var apps = allApps();
      renderChips(apps);
      clearEl(scroll);
      var visible = apps.filter(appMatches);
      if (!visible.length) {
        emptyState(scroll, '🔍', '找不到符合的應用程式',
          query ? '沒有名稱或關鍵字包含「' + query + '」的應用程式，換個關鍵字試試。'
            : '目前沒有已註冊的應用程式。');
        renderStatus();
        return;
      }

      var byId = {};
      visible.forEach(function (app) { byId[app.id] = app; });

      if (!query && activeCategory === '全部') {
        var favApps = launcherFavorites()
          .map(function (id) { return byId[id]; })
          .filter(Boolean);
        renderGroup('我的最愛', '⭐', favApps);

        var limit = os2.prefs.get('recentLimit');
        if (limit == null) limit = 8;
        var recentApps = launcherRecent()
          .map(function (id) { return byId[id]; })
          .filter(Boolean)
          .slice(0, limit);
        renderGroup('最近使用', '🕘', recentApps);
      }

      if (sortMode === 'name') {
        renderGroup('全部應用程式', '🗂️', sortBy(visible, 'name'));
      } else if (sortMode === 'recent') {
        var recentOrder = launcherRecent();
        var sorted = visible.slice().sort(function (a, b) {
          var ia = recentOrder.indexOf(a.id);
          var ib = recentOrder.indexOf(b.id);
          if (ia < 0 && ib < 0) return a.name < b.name ? -1 : 1;
          if (ia < 0) return 1;
          if (ib < 0) return -1;
          return ia - ib;
        });
        renderGroup('依最近使用排序', '🕘', sorted);
      } else {
        var os2Visible = visible.filter(function (app) {
          return app.id.indexOf('os2-') === 0;
        });
        var baseVisible = visible.filter(function (app) {
          return app.id.indexOf('os2-') !== 0;
        });
        var grouped = groupBy(os2Visible, function (app) {
          return app.category || '其他';
        });
        sortBy(Object.keys(grouped), null).forEach(function (category) {
          renderGroup('OS 2.0 · ' + category,
            CATEGORY_ICONS[category] || '🧩',
            sortBy(grouped[category], 'name'));
        });
        if (baseVisible.length) {
          var baseGrouped = groupBy(baseVisible, function (app) {
            return app.category || '其他';
          });
          sortBy(Object.keys(baseGrouped), null).forEach(function (category) {
            renderGroup('內建 · ' + category,
              CATEGORY_ICONS[category] || '🧩',
              sortBy(baseGrouped[category], 'name'));
          });
        }
      }
      renderStatus();
    }

    var offRegistered = busSafe.on('os2:app-registered', function () { render(); });
    var offHost = busSafe.on('app:registered', function () { render(); });
    if (win && isFn(win.onClose)) {
      win.onClose(function () { offRegistered(); offHost(); });
    }

    render();
    setTimeout(function () { search.focus(); }, 60);
  }

  os2Register({
    id: 'os2-launcher',
    name: '應用程式庫',
    icon: '🗂️',
    category: '系統',
    width: 860,
    height: 600,
    single: true,
    description: '瀏覽、搜尋並開啟所有 OS 2.0 與內建應用程式，支援我的最愛與最近使用。',
    keywords: 'launcher apps 應用程式 啟動器 程式庫',
    open: openLauncher
  });
})();
