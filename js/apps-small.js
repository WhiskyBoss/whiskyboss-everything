/* WhiskyBoss OS — apps-small.js
   Eight built-in applications: editor, paint, calculator, music,
   minesweeper, sysmon, settings, about.
   Plain script, no modules, no external dependencies.
   Safe to load in Node without a DOM (registrations are guarded). */
var KOS = globalThis.KOS || (globalThis.KOS = {});

(function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Small shared helpers                                                */
  /* ------------------------------------------------------------------ */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function fmtBytes(n) {
    if (n == null || !isFinite(n)) return '—';
    if (n < 1024) return n + ' B';
    var units = ['KB', 'MB', 'GB', 'TB'];
    var v = n / 1024, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' ' + units[i];
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    return Math.floor(sec / 60) + ':' + pad2(sec % 60);
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* Defensive wrappers around contracts owned by other teams. */
  function sGet(key, fallback) {
    try {
      if (KOS.storage && KOS.storage.get) return KOS.storage.get(key, fallback);
    } catch (e) { /* storage unavailable */ }
    return fallback;
  }
  function sSet(key, value) {
    try { if (KOS.storage && KOS.storage.set) KOS.storage.set(key, value); }
    catch (e) { /* ignore */ }
  }
  function notify(title, body, icon) {
    try { if (KOS.notify) KOS.notify(title, body, icon); } catch (e) { /* ignore */ }
  }
  function emit(name, data) {
    try { if (KOS.bus && KOS.bus.emit) KOS.bus.emit(name, data); } catch (e) { /* ignore */ }
  }
  function settingGet(key, fallback) {
    try {
      if (KOS.settings && KOS.settings.get) {
        var v = KOS.settings.get(key);
        return v === undefined || v === null ? fallback : v;
      }
    } catch (e) { /* ignore */ }
    return fallback;
  }
  function settingSet(key, value) {
    try { if (KOS.settings && KOS.settings.set) KOS.settings.set(key, value); }
    catch (e) { /* ignore */ }
    emit('settings:changed', { key: key, value: value });
  }
  function fs() { return KOS.fs || null; }
  function fsList(path) {
    try { return (fs() && fs().list(path)) || []; } catch (e) { return []; }
  }
  function fsExists(path) {
    try { return !!(fs() && fs().exists(path)); } catch (e) { return false; }
  }
  function fsRead(path) {
    return fs().read(path);
  }
  function fsWrite(path, content) {
    return fs().write(path, content);
  }
  function ensureDir(path) {
    var f = fs();
    if (!f) return;
    var parts = path.split('/').filter(Boolean);
    var cur = '';
    for (var i = 0; i < parts.length; i++) {
      cur += '/' + parts[i];
      if (!fsExists(cur)) { try { f.mkdir(cur); } catch (e) { /* race */ } }
    }
  }
  function baseName(path) {
    if (!path) return '';
    var p = String(path).replace(/\/+$/, '');
    var i = p.lastIndexOf('/');
    return i >= 0 ? p.slice(i + 1) : p;
  }
  function dirName(path) {
    if (!path) return '/';
    var p = String(path).replace(/\/+$/, '');
    var i = p.lastIndexOf('/');
    return i <= 0 ? '/' : p.slice(0, i);
  }
  function joinPath(dir, name) {
    return (dir === '/' ? '' : dir.replace(/\/+$/, '')) + '/' + name;
  }

  /* DOM helpers (only called inside open(), i.e. in a browser). */
  function h(tag, style, text, parent) {
    var el = document.createElement(tag);
    if (style) el.setAttribute('style', style);
    if (text != null) el.textContent = text;
    if (parent) parent.appendChild(el);
    return el;
  }

  var BTN = 'padding:5px 10px;border:1px solid rgba(128,128,128,.45);' +
    'border-radius:6px;background:rgba(128,128,128,.12);color:inherit;' +
    'cursor:pointer;font-size:13px;line-height:1.2;white-space:nowrap;';
  var BTN_ON = BTN + 'background:#2f6fed;color:#fff;border-color:#2f6fed;';
  var INPUT = 'padding:5px 8px;border:1px solid rgba(128,128,128,.45);' +
    'border-radius:6px;background:rgba(128,128,128,.08);color:inherit;' +
    'font-size:13px;box-sizing:border-box;';
  var TOOLBAR = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' +
    'padding:7px 9px;border-bottom:1px solid rgba(128,128,128,.3);' +
    'flex:0 0 auto;';
  var STATUSBAR = 'display:flex;align-items:center;gap:14px;flex-wrap:wrap;' +
    'padding:5px 10px;border-top:1px solid rgba(128,128,128,.3);' +
    'font-size:12px;opacity:.85;flex:0 0 auto;';

  function btn(label, parent, onClick, title) {
    var b = h('button', BTN, label, parent);
    b.type = 'button';
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function sep(parent) {
    return h('span', 'width:1px;height:20px;background:rgba(128,128,128,.4);margin:0 2px;', null, parent);
  }
  function rootBox(win) {
    var body = win.body;
    body.innerHTML = '';
    body.style.display = 'flex';
    body.style.flexDirection = 'column';
    body.style.height = '100%';
    body.style.overflow = 'hidden';
    if (!body.style.position) body.style.position = 'relative';
    return body;
  }

  /* ------------------------------------------------------------------ */
  /* Shared file picker (modal inside the window body)                   */
  /* opts: {title, folder, mode:'open'|'save', exts:[], initialName,     */
  /*        onPick(path)}                                                */
  /* ------------------------------------------------------------------ */
  function filePicker(win, opts) {
    opts = opts || {};
    var folder = opts.folder || '/home/user/Documents';
    var mode = opts.mode || 'open';
    var exts = opts.exts || null;
    var overlay = h('div',
      'position:absolute;inset:0;background:rgba(0,0,0,.45);z-index:60;' +
      'display:flex;align-items:center;justify-content:center;padding:14px;' +
      'box-sizing:border-box;', null, win.body);
    var card = h('div',
      'width:min(520px,100%);max-height:100%;display:flex;flex-direction:column;' +
      'background:var(--kos-window-bg,#23262d);color:var(--kos-text,#eee);' +
      'border:1px solid rgba(128,128,128,.5);border-radius:10px;' +
      'box-shadow:0 18px 50px rgba(0,0,0,.5);overflow:hidden;', null, overlay);
    var head = h('div', TOOLBAR, null, card);
    h('strong', 'font-size:14px;margin-right:auto;',
      opts.title || (mode === 'save' ? '另存新檔' : '開啟檔案'), head);
    var closeBtn = btn('✕', head, close, '取消');
    closeBtn.style.padding = '3px 8px';

    var pathRow = h('div', 'display:flex;gap:6px;padding:8px 10px 0;', null, card);
    var upBtn = btn('⬆ 上層', pathRow, function () {
      folder = dirName(folder);
      render();
    });
    var pathInput = h('input', INPUT + 'flex:1;min-width:0;', null, pathRow);
    pathInput.setAttribute('list', '');
    pathInput.placeholder = '輸入完整路徑，或在下方點選';
    pathInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') confirm();
      e.stopPropagation();
    });

    var list = h('div',
      'flex:1;overflow:auto;margin:8px 10px;border:1px solid rgba(128,128,128,.35);' +
      'border-radius:8px;min-height:140px;', null, card);

    var foot = h('div',
      'display:flex;gap:6px;justify-content:flex-end;padding:0 10px 10px;', null, card);
    btn('取消', foot, close);
    var okBtn = btn(mode === 'save' ? '儲存' : '開啟', foot, confirm);
    okBtn.style.background = '#2f6fed';
    okBtn.style.color = '#fff';
    okBtn.style.borderColor = '#2f6fed';

    var selected = null;

    function close() { overlay.remove(); }

    function matchesExt(name) {
      if (!exts || !exts.length) return true;
      var lower = name.toLowerCase();
      for (var i = 0; i < exts.length; i++) {
        if (lower.endsWith(exts[i].toLowerCase())) return true;
      }
      return false;
    }

    function render() {
      list.innerHTML = '';
      if (!selected) pathInput.value = folder + '/';
      var entries = fsList(folder).slice();
      entries.sort(function (a, b) {
        if ((a.type === 'dir') !== (b.type === 'dir')) return a.type === 'dir' ? -1 : 1;
        return String(a.name).localeCompare(String(b.name), 'zh-Hant');
      });
      if (!entries.length) {
        h('div', 'padding:16px;opacity:.65;font-size:13px;',
          fs() ? '（此資料夾是空的）' : '（檔案系統尚未就緒）', list);
      }
      entries.forEach(function (entry) {
        var isDir = entry.type === 'dir';
        if (!isDir && mode === 'open' && !matchesExt(entry.name)) return;
        var row = h('div',
          'display:flex;align-items:center;gap:8px;padding:7px 10px;cursor:pointer;' +
          'font-size:13px;border-bottom:1px solid rgba(128,128,128,.15);' +
          (selected === joinPath(folder, entry.name)
            ? 'background:rgba(47,111,237,.28);' : ''), null, list);
        h('span', null, isDir ? '📁' : '📄', row);
        h('span', 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;' +
          'white-space:nowrap;', entry.name, row);
        if (!isDir) {
          h('span', 'opacity:.6;font-size:12px;', fmtBytes(entry.size), row);
        }
        row.addEventListener('click', function () {
          if (isDir) {
            folder = joinPath(folder, entry.name);
            selected = null;
            render();
          } else {
            selected = joinPath(folder, entry.name);
            pathInput.value = selected;
            render();
          }
        });
        row.addEventListener('dblclick', function () {
          if (!isDir) { selected = joinPath(folder, entry.name); confirm(); }
        });
      });
      upBtn.disabled = folder === '/';
      upBtn.style.opacity = folder === '/' ? '.45' : '1';
    }

    function confirm() {
      var path = (pathInput.value || '').trim();
      if (!path || path.endsWith('/')) {
        if (mode === 'save' && opts.initialName && path) {
          path = path + opts.initialName;
        } else {
          notify('請選擇檔案', '請點選檔案，或輸入完整路徑。', '📁');
          return;
        }
      }
      if (path.charAt(0) === '~') path = '/home/user' + path.slice(1);
      if (path.charAt(0) !== '/') path = joinPath(folder, path);
      if (mode === 'open' && !fsExists(path)) {
        notify('找不到檔案', path + ' 不存在。', '⚠️');
        return;
      }
      if (mode === 'save' && fsExists(path)) {
        var st = null;
        try { st = fs() && fs().stat(path); } catch (e) { st = null; }
        if (st && st.type === 'dir') {
          notify('無法儲存', path + ' 是資料夾。', '⚠️');
          return;
        }
        if (!window.confirm('檔案已存在，要覆寫嗎？\n' + path)) return;
      }
      close();
      if (opts.onPick) opts.onPick(path);
    }

    if (mode === 'save' && opts.initialName) {
      pathInput.value = joinPath(folder, opts.initialName);
    }
    render();
    setTimeout(function () { pathInput.focus(); pathInput.select(); }, 0);
    return overlay;
  }

  if (typeof document === 'undefined' || !KOS.registerApp) return;

  /* ================================================================== */
  /* 1. 文字編輯器                                                       */
  /* ================================================================== */
  KOS.registerApp({
    id: 'editor',
    name: '文字編輯器',
    icon: '📝',
    category: '生產力',
    width: 760,
    height: 520,
    open: function (args, win) {
      args = args || {};
      var body = rootBox(win);
      var currentPath = null;
      var dirty = false;
      var fontSize = clamp(sGet('editor:fontSize', 14) || 14, 10, 28);
      var wrap = sGet('editor:wrap', true) !== false;
      var draftTimer = null;
      var findIndex = -1;
      var matches = [];

      var bar = h('div', TOOLBAR, null, body);
      btn('📂 開啟', bar, openDialog, '開啟檔案');
      btn('💾 儲存', bar, function () { save(false); }, '儲存 (Ctrl+S)');
      btn('另存新檔', bar, function () { save(true); });
      sep(bar);
      btn('🔍 尋找/取代', bar, toggleFind, '尋找與取代 (Ctrl+F)');
      var wrapBtn = btn('自動換行', bar, function () {
        wrap = !wrap;
        sSet('editor:wrap', wrap);
        applyView();
      });
      btn('A−', bar, function () { setFont(fontSize - 1); }, '縮小字體');
      var fontLabel = h('span', 'font-size:12px;min-width:38px;text-align:center;', '', bar);
      btn('A＋', bar, function () { setFont(fontSize + 1); }, '放大字體');
      h('span', 'flex:1;', null, bar);
      var pathLabel = h('span',
        'font-size:12px;opacity:.7;max-width:260px;overflow:hidden;' +
        'text-overflow:ellipsis;white-space:nowrap;', '未命名', bar);

      /* Find & replace bar (hidden until toggled). */
      var findBar = h('div', TOOLBAR + 'display:none;', null, body);
      var findInput = h('input', INPUT + 'width:170px;', null, findBar);
      findInput.placeholder = '尋找…';
      var countLabel = h('span', 'font-size:12px;min-width:64px;', '', findBar);
      btn('⬆ 上一個', findBar, function () { jumpMatch(-1); });
      btn('⬇ 下一個', findBar, function () { jumpMatch(1); });
      var replaceInput = h('input', INPUT + 'width:150px;', null, findBar);
      replaceInput.placeholder = '取代為…';
      btn('取代', findBar, replaceOne);
      btn('全部取代', findBar, replaceAll);
      var caseBox = h('label',
        'display:flex;align-items:center;gap:4px;font-size:12px;cursor:pointer;',
        null, findBar);
      var caseCheck = h('input', null, null, caseBox);
      caseCheck.type = 'checkbox';
      h('span', null, '區分大小寫', caseBox);
      btn('✕', findBar, toggleFind, '關閉尋找列');

      var main = h('div', 'flex:1;display:flex;min-height:0;position:relative;', null, body);
      var gutter = h('div',
        'flex:0 0 auto;overflow:hidden;text-align:right;padding:10px 8px 10px 12px;' +
        'font-family:ui-monospace,Menlo,Consolas,monospace;color:rgba(140,150,170,.9);' +
        'border-right:1px solid rgba(128,128,128,.3);user-select:none;' +
        'background:rgba(128,128,128,.06);', null, main);
      var area = h('textarea',
        'flex:1;min-width:0;resize:none;border:0;outline:none;padding:10px 12px;' +
        'background:transparent;color:inherit;' +
        'font-family:ui-monospace,Menlo,Consolas,monospace;', null, main);
      area.spellcheck = false;
      area.placeholder = '在這裡輸入文字…（Ctrl+S 儲存，Ctrl+F 尋找）';

      var status = h('div', STATUSBAR, null, body);
      var statCount = h('span', null, '', status);
      var statCursor = h('span', null, '', status);
      var statSaved = h('span', 'margin-left:auto;', '', status);

      function setFont(n) {
        fontSize = clamp(n, 10, 28);
        sSet('editor:fontSize', fontSize);
        applyView();
      }

      function applyView() {
        var lh = Math.round(fontSize * 1.55);
        area.style.fontSize = fontSize + 'px';
        area.style.lineHeight = lh + 'px';
        gutter.style.fontSize = fontSize + 'px';
        gutter.style.lineHeight = lh + 'px';
        area.style.whiteSpace = wrap ? 'pre-wrap' : 'pre';
        area.wrap = wrap ? 'soft' : 'off';
        wrapBtn.setAttribute('style', wrap ? BTN_ON : BTN);
        fontLabel.textContent = fontSize + 'px';
        syncGutter();
      }

      function syncGutter() {
        var lines = area.value.split('\n').length;
        var nums = [];
        for (var i = 1; i <= lines; i++) nums.push(i);
        gutter.textContent = nums.join('\n');
        gutter.style.whiteSpace = 'pre';
        gutter.scrollTop = area.scrollTop;
      }

      function updateTitle() {
        var name = currentPath ? baseName(currentPath) : '未命名文件';
        win.setTitle((dirty ? '● ' : '') + name + ' — 文字編輯器');
        pathLabel.textContent = currentPath || '尚未儲存';
        pathLabel.title = currentPath || '';
        statSaved.textContent = dirty ? '● 未儲存的變更（草稿已自動保存）' : '✓ 已儲存';
      }

      function updateCounts() {
        var text = area.value;
        var words = (text.match(/[\u4e00-\u9fff]|[A-Za-z0-9_]+/g) || []).length;
        statCount.textContent =
          '字數 ' + words + '　字元 ' + text.length +
          '　行數 ' + text.split('\n').length;
        var upto = text.slice(0, area.selectionStart || 0);
        var line = upto.split('\n').length;
        var col = upto.length - upto.lastIndexOf('\n');
        statCursor.textContent = '第 ' + line + ' 行，第 ' + col + ' 欄';
      }

      function draftKey() {
        return 'editor:draft:' + (currentPath || '(untitled)');
      }

      function scheduleDraft() {
        if (draftTimer) clearTimeout(draftTimer);
        draftTimer = setTimeout(function () {
          sSet(draftKey(), { text: area.value, at: Date.now() });
        }, 600);
      }

      function markDirty() {
        dirty = true;
        updateTitle();
        updateCounts();
        syncGutter();
        scheduleDraft();
        if (findBar.style.display !== 'none') computeMatches(false);
      }

      function setContent(text, path, isDirty) {
        area.value = text == null ? '' : String(text);
        currentPath = path || null;
        dirty = !!isDirty;
        findIndex = -1;
        matches = [];
        countLabel.textContent = '';
        applyView();
        updateTitle();
        updateCounts();
        area.scrollTop = 0;
        gutter.scrollTop = 0;
      }

      function maybeRestoreDraft(path, fileText) {
        var draft = sGet('editor:draft:' + (path || '(untitled)'), null);
        if (draft && typeof draft.text === 'string' && draft.text !== fileText) {
          var when = draft.at ? new Date(draft.at).toLocaleString('zh-TW') : '';
          if (window.confirm(
            '找到一份未儲存的草稿' + (when ? '（' + when + '）' : '') +
            '，內容與檔案不同。\n要還原草稿嗎？（取消 = 使用檔案內容）')) {
            setContent(draft.text, path, true);
            return true;
          }
        }
        return false;
      }

      function loadPath(path) {
        var text;
        try {
          text = fsRead(path);
        } catch (e) {
          notify('開啟失敗', '無法讀取 ' + path + '：' + (e && e.message || e), '⚠️');
          return;
        }
        if (!maybeRestoreDraft(path, text)) setContent(text, path, false);
        notify('已開啟', baseName(path), '📝');
      }

      function openDialog() {
        if (dirty && !window.confirm('目前文件有未儲存的變更，仍要開啟其他檔案嗎？')) return;
        ensureDir('/home/user/Documents');
        filePicker(win, {
          title: '開啟檔案',
          folder: currentPath ? dirName(currentPath) : '/home/user/Documents',
          mode: 'open',
          onPick: loadPath
        });
      }

      function writeTo(path) {
        ensureDir(dirName(path));
        try {
          fsWrite(path, area.value);
        } catch (e) {
          notify('儲存失敗', (e && e.message) || String(e), '⚠️');
          return false;
        }
        currentPath = path;
        dirty = false;
        sSet(draftKey(), null);
        updateTitle();
        notify('已儲存', path, '💾');
        return true;
      }

      function save(forceDialog) {
        if (!fs()) { notify('檔案系統尚未就緒', '無法儲存。', '⚠️'); return; }
        if (currentPath && !forceDialog) { writeTo(currentPath); return; }
        ensureDir('/home/user/Documents');
        filePicker(win, {
          title: '另存新檔',
          folder: currentPath ? dirName(currentPath) : '/home/user/Documents',
          mode: 'save',
          initialName: currentPath ? baseName(currentPath) : '未命名.txt',
          onPick: writeTo
        });
      }

      /* ---- find & replace ---- */
      function toggleFind() {
        var show = findBar.style.display === 'none';
        findBar.style.display = show ? 'flex' : 'none';
        if (show) {
          var sel = area.value.slice(area.selectionStart, area.selectionEnd);
          if (sel && sel.indexOf('\n') < 0) findInput.value = sel;
          computeMatches(false);
          findInput.focus();
          findInput.select();
        } else {
          area.focus();
        }
      }

      function computeMatches(keepIndex) {
        matches = [];
        var q = findInput.value;
        if (q) {
          var hay = caseCheck.checked ? area.value : area.value.toLowerCase();
          var needle = caseCheck.checked ? q : q.toLowerCase();
          var at = 0;
          while (true) {
            var found = hay.indexOf(needle, at);
            if (found < 0) break;
            matches.push(found);
            at = found + Math.max(1, needle.length);
          }
        }
        if (!keepIndex) findIndex = matches.length ? 0 : -1;
        findIndex = clamp(findIndex, -1, matches.length - 1);
        countLabel.textContent = q
          ? (matches.length
              ? (findIndex + 1) + ' / ' + matches.length + ' 處'
              : '找不到')
          : '';
      }

      function showMatch() {
        if (findIndex < 0 || !matches.length) return;
        var start = matches[findIndex];
        area.focus();
        area.setSelectionRange(start, start + findInput.value.length);
        var line = area.value.slice(0, start).split('\n').length - 1;
        var lh = Math.round(fontSize * 1.55);
        area.scrollTop = Math.max(0, line * lh - area.clientHeight / 3);
        gutter.scrollTop = area.scrollTop;
        updateCounts();
        computeMatches(true);
      }

      function jumpMatch(dir) {
        computeMatches(true);
        if (!matches.length) { countLabel.textContent = '找不到'; return; }
        findIndex = (findIndex + dir + matches.length) % matches.length;
        showMatch();
      }

      function replaceOne() {
        computeMatches(true);
        if (findIndex < 0 || !matches.length) return;
        var start = matches[findIndex];
        area.value = area.value.slice(0, start) + replaceInput.value +
          area.value.slice(start + findInput.value.length);
        markDirty();
        computeMatches(true);
        if (matches.length) showMatch();
      }

      function replaceAll() {
        var q = findInput.value;
        if (!q) return;
        computeMatches(false);
        var n = matches.length;
        if (!n) { countLabel.textContent = '找不到'; return; }
        var out = '';
        var last = 0;
        matches.forEach(function (start) {
          out += area.value.slice(last, start) + replaceInput.value;
          last = start + q.length;
        });
        out += area.value.slice(last);
        area.value = out;
        markDirty();
        computeMatches(false);
        notify('取代完成', '共取代 ' + n + ' 處。', '🔍');
      }

      findInput.addEventListener('input', function () { computeMatches(false); });
      findInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); jumpMatch(e.shiftKey ? -1 : 1); }
        if (e.key === 'Escape') toggleFind();
        e.stopPropagation();
      });
      replaceInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); replaceOne(); }
        e.stopPropagation();
      });
      caseCheck.addEventListener('change', function () { computeMatches(false); });

      area.addEventListener('input', markDirty);
      area.addEventListener('scroll', function () {
        gutter.scrollTop = area.scrollTop;
      });
      ['click', 'keyup', 'select'].forEach(function (ev) {
        area.addEventListener(ev, updateCounts);
      });
      area.addEventListener('keydown', function (e) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          save(false);
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
          e.preventDefault();
          if (findBar.style.display === 'none') toggleFind();
          else { findInput.focus(); findInput.select(); }
        } else if (e.key === 'Tab') {
          e.preventDefault();
          var start = area.selectionStart;
          var end = area.selectionEnd;
          area.setRangeText('    ', start, end, 'end');
          markDirty();
        }
        e.stopPropagation();
      });

      if (win.onBeforeClose) {
        win.onBeforeClose(function () {
          if (dirty) sSet(draftKey(), { text: area.value, at: Date.now() });
          return true;
        });
      }
      win.onClose(function () {
        if (draftTimer) clearTimeout(draftTimer);
        if (dirty) sSet(draftKey(), { text: area.value, at: Date.now() });
      });

      if (args.path) {
        loadPath(args.path);
      } else if (!maybeRestoreDraft(null, '')) {
        setContent('', null, false);
      }
      applyView();
      setTimeout(function () { area.focus(); }, 0);
    }
  });

  /* ================================================================== */
  /* 2. 小畫家                                                           */
  /* ================================================================== */
  KOS.registerApp({
    id: 'paint',
    name: '小畫家',
    icon: '🎨',
    category: '創意',
    width: 880,
    height: 600,
    open: function (args, win) {
      args = args || {};
      var body = rootBox(win);
      var W = 960, H = 600;
      var tool = 'pencil';
      var color = '#1f2937';
      var size = 4;
      var drawing = false;
      var startPt = null;
      var lastPt = null;
      var snapshot = null;
      var undoStack = [];
      var redoStack = [];
      var currentPath = null;
      var dirty = false;

      var TOOLS = [
        ['pencil', '✏️ 鉛筆'], ['brush', '🖌️ 筆刷'], ['line', '📏 直線'],
        ['rect', '▭ 矩形'], ['ellipse', '⬭ 橢圓'], ['fill', '🪣 填滿'],
        ['eraser', '🧽 橡皮擦'], ['eyedropper', '💧 滴管'], ['text', '🔤 文字']
      ];
      var PALETTE = [
        '#000000', '#374151', '#6b7280', '#9ca3af', '#d1d5db', '#ffffff',
        '#7f1d1d', '#dc2626', '#f97316', '#f59e0b', '#facc15', '#a3e635',
        '#22c55e', '#059669', '#14b8a6', '#06b6d4', '#0ea5e9', '#2563eb',
        '#4f46e5', '#7c3aed', '#c026d3', '#ec4899', '#92400e', '#fde68a'
      ];

      var bar = h('div', TOOLBAR, null, body);
      var toolBtns = {};
      TOOLS.forEach(function (t) {
        toolBtns[t[0]] = btn(t[1], bar, function () { setTool(t[0]); });
      });
      sep(bar);
      btn('↩ 復原', bar, undo, '復原 (Ctrl+Z)');
      btn('↪ 重做', bar, redo, '重做 (Ctrl+Y)');
      btn('🗑 清除', bar, clearCanvas);

      var bar2 = h('div', TOOLBAR, null, body);
      var swatches = h('div',
        'display:flex;gap:3px;flex-wrap:wrap;align-items:center;', null, bar2);
      PALETTE.forEach(function (c) {
        var sw = h('button',
          'width:22px;height:22px;border-radius:5px;cursor:pointer;padding:0;' +
          'border:2px solid rgba(128,128,128,.5);background:' + c + ';', null, swatches);
        sw.type = 'button';
        sw.title = c;
        sw.addEventListener('click', function () { setColor(c); });
      });
      var custom = h('input', 'width:38px;height:26px;padding:0;border:0;' +
        'background:none;cursor:pointer;', null, bar2);
      custom.type = 'color';
      custom.value = color;
      custom.title = '自訂顏色';
      custom.addEventListener('input', function () { setColor(custom.value, true); });
      var currentSwatch = h('span',
        'width:26px;height:26px;border-radius:6px;display:inline-block;' +
        'border:2px solid rgba(128,128,128,.7);background:' + color + ';', null, bar2);
      h('span', 'font-size:12px;margin-left:6px;', '筆刷粗細', bar2);
      var sizeSlider = h('input', 'width:110px;', null, bar2);
      sizeSlider.type = 'range';
      sizeSlider.min = '1';
      sizeSlider.max = '40';
      sizeSlider.value = String(size);
      var sizeLabel = h('span', 'font-size:12px;min-width:34px;', size + 'px', bar2);
      sizeSlider.addEventListener('input', function () {
        size = parseInt(sizeSlider.value, 10) || 1;
        sizeLabel.textContent = size + 'px';
      });

      var bar3 = h('div', TOOLBAR, null, body);
      btn('📂 開啟繪圖', bar3, openDrawing);
      btn('💾 儲存繪圖', bar3, function () { saveDrawing(false); });
      btn('另存新檔', bar3, function () { saveDrawing(true); });
      btn('⬇ 匯出 PNG', bar3, exportPng);
      h('span', 'font-size:12px;opacity:.75;',
        '存檔為 .json 繪圖檔（存於 Pictures），可匯出 PNG 圖片。', bar3);

      var stage = h('div',
        'flex:1;min-height:0;overflow:auto;display:flex;align-items:center;' +
        'justify-content:center;padding:12px;background:rgba(128,128,128,.14);',
        null, body);
      var canvas = h('canvas',
        'background:#fff;box-shadow:0 6px 24px rgba(0,0,0,.35);border-radius:4px;' +
        'max-width:100%;max-height:100%;touch-action:none;cursor:crosshair;',
        null, stage);
      canvas.width = W;
      canvas.height = H;
      var ctx = canvas.getContext('2d');

      var status = h('div', STATUSBAR, null, body);
      var statTool = h('span', null, '', status);
      var statPos = h('span', null, '座標 —', status);
      var statFile = h('span', 'margin-left:auto;', '尚未儲存', status);

      function blank() {
        ctx.save();
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
      }
      blank();

      function setTool(t) {
        tool = t;
        TOOLS.forEach(function (pair) {
          toolBtns[pair[0]].setAttribute('style',
            pair[0] === tool ? BTN_ON : BTN);
        });
        canvas.style.cursor =
          t === 'text' ? 'text' : (t === 'eyedropper' ? 'copy' : 'crosshair');
        statTool.textContent = '工具：' +
          TOOLS.filter(function (p) { return p[0] === tool; })[0][1];
      }

      function setColor(c, fromCustom) {
        color = c;
        currentSwatch.style.background = c;
        if (!fromCustom && /^#[0-9a-f]{6}$/i.test(c)) custom.value = c;
      }

      function updateTitle() {
        win.setTitle((dirty ? '● ' : '') +
          (currentPath ? baseName(currentPath) : '未命名繪圖') + ' — 小畫家');
        statFile.textContent = currentPath || '尚未儲存';
      }

      function pushUndo() {
        try {
          undoStack.push(ctx.getImageData(0, 0, W, H));
          if (undoStack.length > 30) undoStack.shift();
        } catch (e) { /* canvas tainted; ignore */ }
        redoStack.length = 0;
      }

      function undo() {
        if (!undoStack.length) return;
        try { redoStack.push(ctx.getImageData(0, 0, W, H)); } catch (e) { return; }
        ctx.putImageData(undoStack.pop(), 0, 0);
        dirty = true;
        updateTitle();
      }

      function redo() {
        if (!redoStack.length) return;
        try { undoStack.push(ctx.getImageData(0, 0, W, H)); } catch (e) { return; }
        ctx.putImageData(redoStack.pop(), 0, 0);
        dirty = true;
        updateTitle();
      }

      function clearCanvas() {
        if (!window.confirm('確定要清除整張畫布嗎？（可復原）')) return;
        pushUndo();
        blank();
        dirty = true;
        updateTitle();
      }

      function posOf(e) {
        var r = canvas.getBoundingClientRect();
        return {
          x: clamp((e.clientX - r.left) * W / r.width, 0, W - 1),
          y: clamp((e.clientY - r.top) * H / r.height, 0, H - 1)
        };
      }

      function strokeStyle() {
        ctx.strokeStyle = tool === 'eraser' ? '#ffffff' : color;
        ctx.fillStyle = tool === 'eraser' ? '#ffffff' : color;
        ctx.lineWidth = tool === 'pencil' ? Math.max(1, size / 2)
          : tool === 'eraser' ? size * 3 : size;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
      }

      function drawShape(from, to) {
        strokeStyle();
        ctx.beginPath();
        if (tool === 'line') {
          ctx.moveTo(from.x, from.y);
          ctx.lineTo(to.x, to.y);
          ctx.stroke();
        } else if (tool === 'rect') {
          ctx.strokeRect(from.x, from.y, to.x - from.x, to.y - from.y);
        } else if (tool === 'ellipse') {
          ctx.ellipse((from.x + to.x) / 2, (from.y + to.y) / 2,
            Math.abs(to.x - from.x) / 2, Math.abs(to.y - from.y) / 2,
            0, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      function hexToRgba(hex) {
        var m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
        if (!m) return [0, 0, 0, 255];
        var n = parseInt(m[1], 16);
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
      }

      function floodFill(sx, sy) {
        var img = ctx.getImageData(0, 0, W, H);
        var data = img.data;
        var si = (Math.floor(sy) * W + Math.floor(sx)) * 4;
        var target = [data[si], data[si + 1], data[si + 2], data[si + 3]];
        var fill = hexToRgba(color);
        if (target[0] === fill[0] && target[1] === fill[1] &&
            target[2] === fill[2] && target[3] === fill[3]) return;
        function same(i) {
          return Math.abs(data[i] - target[0]) < 12 &&
            Math.abs(data[i + 1] - target[1]) < 12 &&
            Math.abs(data[i + 2] - target[2]) < 12 &&
            Math.abs(data[i + 3] - target[3]) < 12;
        }
        var stack = [[Math.floor(sx), Math.floor(sy)]];
        var seen = new Uint8Array(W * H);
        while (stack.length) {
          var pt = stack.pop();
          var x = pt[0], y = pt[1];
          if (x < 0 || y < 0 || x >= W || y >= H) continue;
          var idx = y * W + x;
          if (seen[idx]) continue;
          seen[idx] = 1;
          var i = idx * 4;
          if (!same(i)) continue;
          data[i] = fill[0]; data[i + 1] = fill[1];
          data[i + 2] = fill[2]; data[i + 3] = fill[3];
          stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
        }
        ctx.putImageData(img, 0, 0);
      }

      function pickColor(pt) {
        var d = ctx.getImageData(Math.floor(pt.x), Math.floor(pt.y), 1, 1).data;
        var hex = '#' + [d[0], d[1], d[2]].map(function (v) {
          return pad2(v.toString(16)).slice(-2);
        }).join('');
        setColor(hex);
        notify('已取色', hex, '💧');
      }

      canvas.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        canvas.setPointerCapture(e.pointerId);
        var pt = posOf(e);
        if (tool === 'eyedropper') { pickColor(pt); return; }
        if (tool === 'text') {
          var text = window.prompt('輸入要放上畫布的文字：', '');
          if (!text) return;
          pushUndo();
          ctx.fillStyle = color;
          ctx.font = 'bold ' + Math.max(14, size * 6) + 'px sans-serif';
          ctx.textBaseline = 'top';
          ctx.fillText(text, pt.x, pt.y);
          dirty = true;
          updateTitle();
          return;
        }
        pushUndo();
        if (tool === 'fill') {
          floodFill(pt.x, pt.y);
          dirty = true;
          updateTitle();
          return;
        }
        drawing = true;
        startPt = pt;
        lastPt = pt;
        snapshot = null;
        if (tool === 'line' || tool === 'rect' || tool === 'ellipse') {
          try { snapshot = ctx.getImageData(0, 0, W, H); } catch (err) { snapshot = null; }
        } else {
          strokeStyle();
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, ctx.lineWidth / 2, 0, Math.PI * 2);
          ctx.fill();
        }
      });

      canvas.addEventListener('pointermove', function (e) {
        var pt = posOf(e);
        statPos.textContent = '座標 ' + Math.round(pt.x) + ', ' + Math.round(pt.y);
        if (!drawing) return;
        if (snapshot) {
          ctx.putImageData(snapshot, 0, 0);
          drawShape(startPt, pt);
        } else {
          strokeStyle();
          ctx.beginPath();
          ctx.moveTo(lastPt.x, lastPt.y);
          ctx.lineTo(pt.x, pt.y);
          ctx.stroke();
        }
        lastPt = pt;
      });

      function endStroke() {
        if (!drawing) return;
        drawing = false;
        snapshot = null;
        dirty = true;
        updateTitle();
      }
      canvas.addEventListener('pointerup', endStroke);
      canvas.addEventListener('pointercancel', endStroke);

      body.addEventListener('keydown', function (e) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
          e.preventDefault(); undo();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
          e.preventDefault(); redo();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault(); saveDrawing(false);
        }
      });
      body.tabIndex = 0;

      function serialize() {
        return JSON.stringify({
          app: 'kavalan-paint',
          version: 1,
          width: W,
          height: H,
          savedAt: new Date().toISOString(),
          data: canvas.toDataURL('image/png')
        });
      }

      function writeTo(path) {
        if (!/\.json$/i.test(path)) path += '.json';
        ensureDir(dirName(path));
        try {
          fsWrite(path, serialize());
        } catch (e) {
          notify('儲存失敗', (e && e.message) || String(e), '⚠️');
          return;
        }
        currentPath = path;
        dirty = false;
        updateTitle();
        notify('繪圖已儲存', path, '🎨');
      }

      function saveDrawing(forceDialog) {
        if (!fs()) { notify('檔案系統尚未就緒', '無法儲存。', '⚠️'); return; }
        if (currentPath && !forceDialog) { writeTo(currentPath); return; }
        ensureDir('/home/user/Pictures');
        filePicker(win, {
          title: '儲存繪圖（.json）',
          folder: currentPath ? dirName(currentPath) : '/home/user/Pictures',
          mode: 'save',
          initialName: currentPath ? baseName(currentPath) : '我的繪圖.json',
          onPick: writeTo
        });
      }

      function loadPath(path) {
        var raw;
        try { raw = fsRead(path); } catch (e) {
          notify('開啟失敗', (e && e.message) || String(e), '⚠️');
          return;
        }
        var obj;
        try { obj = JSON.parse(raw); } catch (e) { obj = null; }
        if (!obj || obj.app !== 'kavalan-paint' || !obj.data) {
          notify('格式不符', '這不是 WhiskyBoss 小畫家的 .json 繪圖檔。', '⚠️');
          return;
        }
        var img = new Image();
        img.onload = function () {
          pushUndo();
          blank();
          ctx.drawImage(img, 0, 0, W, H);
          currentPath = path;
          dirty = false;
          updateTitle();
          notify('繪圖已開啟', baseName(path), '🎨');
        };
        img.onerror = function () {
          notify('開啟失敗', '繪圖資料損壞。', '⚠️');
        };
        img.src = obj.data;
      }

      function openDrawing() {
        ensureDir('/home/user/Pictures');
        filePicker(win, {
          title: '開啟繪圖（.json）',
          folder: '/home/user/Pictures',
          mode: 'open',
          exts: ['.json'],
          onPick: loadPath
        });
      }

      function exportPng() {
        var a = document.createElement('a');
        a.href = canvas.toDataURL('image/png');
        a.download = (currentPath
          ? baseName(currentPath).replace(/\.json$/i, '')
          : 'kavalan-paint') + '.png';
        document.body.appendChild(a);
        a.click();
        a.remove();
        notify('已匯出 PNG', a.download, '⬇');
      }

      setTool('pencil');
      setColor(color);
      updateTitle();
      if (args.path) loadPath(args.path);
    }
  });

  /* ================================================================== */
  /* 3. 小算盤 — 手寫 tokenizer + 遞迴下降 parser（不用 eval）           */
  /* ================================================================== */

  function calcTokenize(src) {
    var tokens = [];
    var i = 0;
    var s = String(src).replace(/×/g, '*').replace(/÷/g, '/')
      .replace(/−/g, '-').replace(/π/g, 'pi');
    while (i < s.length) {
      var c = s[i];
      if (c === ' ' || c === '\t') { i++; continue; }
      if (/[0-9.]/.test(c)) {
        var num = '';
        var dots = 0;
        while (i < s.length && /[0-9.]/.test(s[i])) {
          if (s[i] === '.') dots++;
          num += s[i++];
        }
        if (dots > 1 || num === '.') throw new Error('數字格式錯誤');
        tokens.push({ type: 'num', value: parseFloat(num) });
        continue;
      }
      if (/[a-zA-Z]/.test(c)) {
        var name = '';
        while (i < s.length && /[a-zA-Z]/.test(s[i])) name += s[i++];
        tokens.push({ type: 'name', value: name.toLowerCase() });
        continue;
      }
      if ('+-*/^%!()'.indexOf(c) >= 0) {
        tokens.push({ type: 'op', value: c });
        i++;
        continue;
      }
      throw new Error('無法辨識的字元：' + c);
    }
    return tokens;
  }

  function factorial(n) {
    if (n < 0 || Math.floor(n) !== n) throw new Error('階乘只接受非負整數');
    if (n > 170) throw new Error('數字太大');
    var r = 1;
    for (var i = 2; i <= n; i++) r *= i;
    return r;
  }

  /* Grammar:
     expr    := term (('+'|'-') term)*
     term    := factor (('*'|'/'| implicit) factor)*
     factor  := unary ('^' factor)?          (right associative)
     unary   := ('-'|'+') unary | postfix
     postfix := primary ('!'|'%')*
     primary := number | const | func '(' expr ')' | '(' expr ')'   */
  function calcEvaluate(src) {
    var tokens = calcTokenize(src);
    if (!tokens.length) throw new Error('請輸入算式');
    var pos = 0;

    function peek() { return tokens[pos] || null; }
    function next() { return tokens[pos++]; }
    function isOp(v) {
      var t = peek();
      return t && t.type === 'op' && t.value === v;
    }
    function expectOp(v) {
      if (!isOp(v)) throw new Error('缺少 ' + v);
      pos++;
    }

    function parseExpr() {
      var v = parseTerm();
      while (isOp('+') || isOp('-')) {
        var op = next().value;
        var rhs = parseTerm();
        v = op === '+' ? v + rhs : v - rhs;
      }
      return v;
    }

    function parseTerm() {
      var v = parseFactor();
      while (true) {
        if (isOp('*') || isOp('/')) {
          var op = next().value;
          var rhs = parseFactor();
          if (op === '/') {
            if (rhs === 0) throw new Error('除以零');
            v = v / rhs;
          } else {
            v = v * rhs;
          }
        } else {
          var t = peek();
          if (t && (t.type === 'num' || t.type === 'name' ||
              (t.type === 'op' && t.value === '('))) {
            v = v * parseFactor(); /* implicit multiplication: 2π, 3(1+2) */
          } else {
            break;
          }
        }
      }
      return v;
    }

    function parseFactor() {
      var base = parseUnary();
      if (isOp('^')) {
        next();
        var exp = parseFactor();
        return Math.pow(base, exp);
      }
      return base;
    }

    function parseUnary() {
      if (isOp('-')) { next(); return -parseUnary(); }
      if (isOp('+')) { next(); return parseUnary(); }
      return parsePostfix();
    }

    function parsePostfix() {
      var v = parsePrimary();
      while (isOp('!') || isOp('%')) {
        var op = next().value;
        v = op === '!' ? factorial(v) : v / 100;
      }
      return v;
    }

    var FUNCS = {
      sin: function (x) { return Math.sin(x * Math.PI / 180); },
      cos: function (x) { return Math.cos(x * Math.PI / 180); },
      tan: function (x) { return Math.tan(x * Math.PI / 180); },
      asin: function (x) { return Math.asin(x) * 180 / Math.PI; },
      acos: function (x) { return Math.acos(x) * 180 / Math.PI; },
      atan: function (x) { return Math.atan(x) * 180 / Math.PI; },
      log: function (x) {
        if (x <= 0) throw new Error('log 需為正數');
        return Math.log10(x);
      },
      ln: function (x) {
        if (x <= 0) throw new Error('ln 需為正數');
        return Math.log(x);
      },
      sqrt: function (x) {
        if (x < 0) throw new Error('負數不能開平方根');
        return Math.sqrt(x);
      },
      abs: Math.abs,
      exp: Math.exp
    };

    function parsePrimary() {
      var t = next();
      if (!t) throw new Error('算式不完整');
      if (t.type === 'num') return t.value;
      if (t.type === 'op' && t.value === '(') {
        var v = parseExpr();
        expectOp(')');
        return v;
      }
      if (t.type === 'name') {
        if (t.value === 'pi') return Math.PI;
        if (t.value === 'e') return Math.E;
        if (t.value === 'tau') return Math.PI * 2;
        var fn = FUNCS[t.value];
        if (!fn) throw new Error('未知函數：' + t.value);
        expectOp('(');
        var arg = parseExpr();
        expectOp(')');
        return fn(arg);
      }
      throw new Error('算式格式錯誤');
    }

    var result = parseExpr();
    if (pos < tokens.length) throw new Error('算式有多餘內容');
    if (typeof result !== 'number' || isNaN(result)) throw new Error('結果未定義');
    if (!isFinite(result)) throw new Error('結果超出範圍');
    return result;
  }

  function fmtNumber(n) {
    if (Object.is(n, -0)) n = 0;
    if (Math.abs(n) >= 1e15 || (n !== 0 && Math.abs(n) < 1e-9)) {
      return n.toExponential(8).replace(/\.?0+e/, 'e');
    }
    var rounded = Math.round(n * 1e10) / 1e10;
    return String(rounded);
  }

  KOS.registerApp({
    id: 'calculator',
    name: '小算盤',
    icon: '🧮',
    category: '工具',
    width: 340,
    height: 520,
    open: function (args, win) {
      var body = rootBox(win);
      var expr = '';
      var justEvaluated = false;
      var memory = 0;
      var hasMemory = false;
      var scientific = sGet('calculator:scientific', false) === true;
      var history = sGet('calculator:history', []) || [];
      if (!Array.isArray(history)) history = [];

      var display = h('div',
        'padding:14px 14px 10px;text-align:right;border-bottom:' +
        '1px solid rgba(128,128,128,.3);flex:0 0 auto;', null, body);
      var exprEl = h('div',
        'min-height:22px;font-size:15px;opacity:.75;word-break:break-all;' +
        'font-family:ui-monospace,Consolas,monospace;', ' ', display);
      var resultEl = h('div',
        'font-size:36px;font-weight:600;line-height:1.15;word-break:break-all;' +
        'font-family:ui-monospace,Consolas,monospace;', '0', display);
      var memEl = h('div', 'font-size:12px;opacity:.7;min-height:16px;', '', display);

      var memBar = h('div',
        'display:flex;gap:5px;padding:7px 9px 0;flex:0 0 auto;', null, body);
      ['MC', 'MR', 'M+', 'M−'].forEach(function (label) {
        var b = btn(label, memBar, function () { memoryOp(label); });
        b.style.flex = '1';
        b.style.fontSize = '12px';
      });
      var sciBtn = btn('科學型', memBar, function () {
        scientific = !scientific;
        sSet('calculator:scientific', scientific);
        renderKeys();
      }, '切換科學型按鍵');
      sciBtn.style.flex = '1.4';
      sciBtn.style.fontSize = '12px';

      var keys = h('div',
        'display:grid;gap:6px;padding:9px;flex:0 0 auto;', null, body);

      var histWrap = h('div',
        'flex:1;min-height:0;display:flex;flex-direction:column;' +
        'border-top:1px solid rgba(128,128,128,.3);', null, body);
      var histHead = h('div',
        'display:flex;align-items:center;padding:6px 10px 2px;', null, histWrap);
      h('strong', 'font-size:12px;margin-right:auto;opacity:.8;', '計算紀錄', histHead);
      var clearHist = btn('清除紀錄', histHead, function () {
        history = [];
        sSet('calculator:history', history);
        renderHistory();
      });
      clearHist.style.fontSize = '12px';
      clearHist.style.padding = '3px 8px';
      var histList = h('div', 'flex:1;overflow:auto;padding:4px 10px 10px;', null, histWrap);

      function renderDisplay(preview) {
        exprEl.textContent = expr || ' ';
        if (preview != null) resultEl.textContent = preview;
        memEl.textContent = hasMemory ? 'M = ' + fmtNumber(memory) : '';
        sciBtn.setAttribute('style',
          (scientific ? BTN_ON : BTN) + 'flex:1.4;font-size:12px;');
      }

      function preview() {
        if (!expr) { renderDisplay('0'); return; }
        try {
          renderDisplay(fmtNumber(calcEvaluate(expr)));
        } catch (e) {
          renderDisplay('…');
        }
      }

      function input(token) {
        if (justEvaluated && /^[0-9.πe(]/.test(token)) expr = '';
        justEvaluated = false;
        expr += token;
        preview();
      }

      function backspace() {
        justEvaluated = false;
        /* Remove a whole function name like "sin(" in one press. */
        var m = /(sin|cos|tan|asin|acos|atan|log|ln|sqrt|abs)\($/.exec(expr);
        expr = m ? expr.slice(0, expr.length - m[0].length) : expr.slice(0, -1);
        preview();
      }

      function clearAll() {
        expr = '';
        justEvaluated = false;
        renderDisplay('0');
      }

      function equals() {
        if (!expr) return;
        try {
          var value = calcEvaluate(expr);
          var text = fmtNumber(value);
          history.unshift({ expr: expr, result: text, at: Date.now() });
          history = history.slice(0, 50);
          sSet('calculator:history', history);
          renderHistory();
          exprEl.textContent = expr + ' =';
          resultEl.textContent = text;
          expr = text;
          justEvaluated = true;
          memEl.textContent = hasMemory ? 'M = ' + fmtNumber(memory) : '';
        } catch (e) {
          resultEl.textContent = '錯誤';
          exprEl.textContent = expr + ' — ' + (e.message || e);
          justEvaluated = false;
        }
      }

      function negate() {
        if (!expr) return;
        try {
          var value = calcEvaluate(expr);
          expr = fmtNumber(-value);
          justEvaluated = true;
          preview();
        } catch (e) {
          expr = expr.charAt(0) === '-' ? expr.slice(1) : '-(' + expr + ')';
          preview();
        }
      }

      function currentValue() {
        if (!expr) return 0;
        return calcEvaluate(expr);
      }

      function memoryOp(op) {
        try {
          if (op === 'MC') { memory = 0; hasMemory = false; }
          if (op === 'MR' && hasMemory) {
            if (justEvaluated) expr = '';
            justEvaluated = false;
            expr += '(' + fmtNumber(memory) + ')';
            preview();
            return;
          }
          if (op === 'M+') { memory += currentValue(); hasMemory = true; }
          if (op === 'M−') { memory -= currentValue(); hasMemory = true; }
        } catch (e) {
          resultEl.textContent = '錯誤';
          return;
        }
        renderDisplay(resultEl.textContent);
      }

      function key(label, action, style) {
        var b = h('button',
          'padding:11px 0;font-size:16px;border-radius:8px;cursor:pointer;' +
          'border:1px solid rgba(128,128,128,.4);color:inherit;' +
          'background:rgba(128,128,128,.10);' + (style || ''), label, keys);
        b.type = 'button';
        b.addEventListener('click', action);
        return b;
      }

      function renderKeys() {
        keys.innerHTML = '';
        keys.style.gridTemplateColumns = scientific
          ? 'repeat(5,1fr)' : 'repeat(4,1fr)';
        var fnStyle = 'font-size:13px;background:rgba(47,111,237,.14);';
        var opStyle = 'background:rgba(245,158,11,.20);font-weight:600;';
        var eqStyle = 'background:#2f6fed;color:#fff;border-color:#2f6fed;font-weight:700;';
        var rows;
        if (scientific) {
          rows = [
            [['sin', 'sin('], ['cos', 'cos('], ['tan', 'tan('], ['(', '('], [')', ')']],
            [['log', 'log('], ['ln', 'ln('], ['√', 'sqrt('], ['x²', '^2'], ['xʸ', '^']],
            [['π', 'π'], ['e', 'e'], ['x!', '!'], ['1/x', 'inv'], ['|x|', 'abs(']],
            [['C', 'C'], ['⌫', 'back'], ['%', '%'], ['÷', '/'], ['×', '*']],
            [['7', '7'], ['8', '8'], ['9', '9'], ['−', '-'], ['+/−', 'neg']],
            [['4', '4'], ['5', '5'], ['6', '6'], ['+', '+'], ['=', 'eq']],
            [['1', '1'], ['2', '2'], ['3', '3'], ['0', '0'], ['.', '.']]
          ];
        } else {
          rows = [
            [['C', 'C'], ['⌫', 'back'], ['%', '%'], ['÷', '/']],
            [['7', '7'], ['8', '8'], ['9', '9'], ['×', '*']],
            [['4', '4'], ['5', '5'], ['6', '6'], ['−', '-']],
            [['1', '1'], ['2', '2'], ['3', '3'], ['+', '+']],
            [['+/−', 'neg'], ['0', '0'], ['.', '.'], ['=', 'eq']]
          ];
        }
        rows.forEach(function (row) {
          row.forEach(function (pair) {
            var label = pair[0], token = pair[1];
            var style = '';
            if ('+-*/'.indexOf(token) >= 0) style = opStyle;
            if (token === 'eq') style = eqStyle;
            if (/^(sin|cos|tan|log|ln|sqrt|abs)/.test(token) ||
                ['π', 'e', '!', '^', '^2', 'inv'].indexOf(token) >= 0) style = fnStyle;
            key(label, function () {
              if (token === 'C') clearAll();
              else if (token === 'back') backspace();
              else if (token === 'eq') equals();
              else if (token === 'neg') negate();
              else if (token === 'inv') {
                expr = expr ? '1/(' + expr + ')' : '1/';
                justEvaluated = false;
                preview();
              } else input(token);
            }, style);
          });
        });
        renderDisplay(resultEl.textContent);
      }

      function renderHistory() {
        histList.innerHTML = '';
        if (!history.length) {
          h('div', 'font-size:12px;opacity:.6;padding:4px 0;',
            '尚無紀錄。按下 = 後會出現在這裡，點一下可重用。', histList);
          return;
        }
        history.forEach(function (item) {
          var row = h('div',
            'display:flex;gap:8px;align-items:baseline;padding:5px 6px;' +
            'border-radius:6px;cursor:pointer;font-size:13px;' +
            'font-family:ui-monospace,Consolas,monospace;', null, histList);
          h('span', 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;' +
            'white-space:nowrap;opacity:.75;', item.expr, row);
          h('strong', null, '= ' + item.result, row);
          row.title = '點一下重用結果';
          row.addEventListener('click', function () {
            expr = item.result;
            justEvaluated = true;
            preview();
          });
          row.addEventListener('dblclick', function () {
            expr = item.expr;
            justEvaluated = false;
            preview();
          });
        });
      }

      body.tabIndex = 0;
      body.addEventListener('keydown', function (e) {
        var k = e.key;
        if (/^[0-9.+\-*/^%()!]$/.test(k)) { input(k); e.preventDefault(); }
        else if (k === 'Enter' || k === '=') { equals(); e.preventDefault(); }
        else if (k === 'Backspace') { backspace(); e.preventDefault(); }
        else if (k === 'Escape') { clearAll(); e.preventDefault(); }
        else if (k === 'p' || k === 'P') input('π');
        else return;
        e.stopPropagation();
      });
      body.addEventListener('mousedown', function () { body.focus(); });

      renderKeys();
      renderHistory();
      renderDisplay('0');
      setTimeout(function () { body.focus(); }, 0);
    }
  });

  /* ================================================================== */
  /* 4. 音樂播放器 — WebAudio 程序化 chiptune                            */
  /* ================================================================== */

  /* Melody tokens: semitone offset from root, '.' = rest.
     One token = one eighth note; 32 tokens = 4 bars, looped twice
     (melody repeats over the same 4-chord progression). */
  var MUSIC_TRACKS = [
    {
      title: '海港夜曲', artist: 'WhiskyBoss 晶片樂團', bpm: 92, root: 57,
      wave: 'triangle', bassWave: 'sine', chords: [0, -4, 5, -2],
      minor: true,
      melody: '12 . 10 12 15 . 12 10 8 . 10 12 . . 7 . ' +
              '12 . 10 12 15 17 15 12 10 . 8 7 8 . . .'
    },
    {
      title: '晶圓廠之歌', artist: '無塵室合唱團', bpm: 132, root: 60,
      wave: 'square', bassWave: 'triangle', chords: [0, 7, 9, 5],
      minor: false,
      melody: '0 4 7 12 7 4 7 12 14 12 11 12 9 7 4 7 ' +
              '12 12 14 16 14 12 11 9 7 9 11 12 . . . .'
    },
    {
      title: '夜市霓虹', artist: '鹽酥雞 DJ', bpm: 118, root: 62,
      wave: 'square', bassWave: 'square', chords: [0, 5, -3, 7],
      minor: false,
      melody: '7 . 7 9 12 . 9 7 4 . 4 7 9 . . . ' +
              '7 . 7 9 14 . 12 9 11 9 7 4 2 . . .'
    },
    {
      title: '阿里山雲海', artist: '日出列車', bpm: 76, root: 55,
      wave: 'sine', bassWave: 'sine', chords: [0, 9, 5, 7],
      minor: false,
      melody: '12 . . 11 12 . . 14 16 . . 14 12 . . . ' +
              '11 . . 9 11 . . 12 9 . . 7 4 . . .'
    },
    {
      title: '太魯閣峽谷', artist: '大理石回聲', bpm: 104, root: 53,
      wave: 'sawtooth', bassWave: 'triangle', chords: [0, 3, 8, 10],
      minor: true,
      melody: '0 . 3 7 12 . 10 7 8 . 7 3 5 . . . ' +
              '0 . 3 7 15 . 12 10 12 10 8 7 3 . . .'
    },
    {
      title: '蘭嶼飛魚季', artist: '拼板舟樂隊', bpm: 112, root: 59,
      wave: 'triangle', bassWave: 'triangle', chords: [0, 7, 5, 7],
      minor: false,
      melody: '4 7 12 7 4 7 12 14 12 7 4 7 9 . 7 . ' +
              '4 7 12 16 14 12 11 9 7 9 11 12 . . . .'
    },
    {
      title: '淡水夕照', artist: '河岸微風', bpm: 84, root: 58,
      wave: 'triangle', bassWave: 'sine', chords: [0, -2, 5, 7],
      minor: false,
      melody: '9 . 12 14 12 . 9 7 5 . 7 9 . . . . ' +
              '9 . 12 14 17 . 14 12 11 . 9 7 5 . . .'
    },
    {
      title: '玉山登頂', artist: '高山症候群', bpm: 140, root: 61,
      wave: 'square', bassWave: 'sawtooth', chords: [0, 5, 7, 12],
      minor: false,
      melody: '0 0 7 7 12 12 16 19 16 12 14 16 12 . . . ' +
              '0 0 7 7 12 12 19 24 19 16 14 12 7 . . .'
    }
  ];

  function trackSteps(track) {
    return track.melody.trim().split(/\s+/).length * 2;
  }
  function trackDuration(track) {
    return trackSteps(track) * (60 / track.bpm / 2);
  }
  function midiHz(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  KOS.registerApp({
    id: 'music',
    name: '音樂播放器',
    icon: '🎵',
    category: '媒體',
    width: 640,
    height: 480,
    open: function (args, win) {
      var body = rootBox(win);
      var AC = window.AudioContext || window.webkitAudioContext;
      var ctx = null;
      var master = null;
      var analyser = null;
      var timer = null;
      var raf = 0;
      var closed = false;

      var index = clamp(sGet('music:index', 0) || 0, 0, MUSIC_TRACKS.length - 1);
      var playing = false;
      var loop = sGet('music:loop', false) === true;
      var shuffle = sGet('music:shuffle', false) === true;
      var volume = clamp(sGet('music:volume', 0.7), 0, 1);
      if (typeof volume !== 'number' || isNaN(volume)) volume = 0.7;

      /* Scheduler state. anchorStep/anchorTime map audio time -> step. */
      var nextStep = 0;
      var nextTime = 0;
      var anchorStep = 0;
      var anchorTime = 0;
      var pausedStep = 0;

      var nowBox = h('div',
        'padding:14px 16px 8px;text-align:center;flex:0 0 auto;', null, body);
      var disc = h('div',
        'font-size:44px;line-height:1;display:inline-block;', '💿', nowBox);
      var titleEl = h('div', 'font-size:20px;font-weight:700;margin-top:6px;', '', nowBox);
      var artistEl = h('div', 'font-size:13px;opacity:.7;', '', nowBox);
      var metaEl = h('div', 'font-size:12px;opacity:.6;margin-top:2px;', '', nowBox);

      var canvas = h('canvas',
        'width:100%;height:74px;display:block;flex:0 0 auto;', null, body);
      canvas.width = 640;
      canvas.height = 148;
      var cctx = canvas.getContext('2d');

      var progRow = h('div',
        'display:flex;align-items:center;gap:8px;padding:4px 16px;flex:0 0 auto;',
        null, body);
      var curLabel = h('span', 'font-size:12px;min-width:34px;text-align:right;', '0:00', progRow);
      var progress = h('input', 'flex:1;', null, progRow);
      progress.type = 'range';
      progress.min = '0';
      progress.max = '1000';
      progress.value = '0';
      var durLabel = h('span', 'font-size:12px;min-width:34px;', '0:00', progRow);

      var controls = h('div',
        'display:flex;align-items:center;justify-content:center;gap:8px;' +
        'padding:6px 12px;flex:0 0 auto;flex-wrap:wrap;', null, body);
      var shuffleBtn = btn('🔀 隨機', controls, function () {
        shuffle = !shuffle;
        sSet('music:shuffle', shuffle);
        renderToggles();
      });
      btn('⏮ 上一首', controls, function () { select(index - 1, playing); });
      var playBtn = btn('▶ 播放', controls, togglePlay);
      playBtn.style.fontSize = '15px';
      playBtn.style.padding = '8px 18px';
      btn('⏹ 停止', controls, stop);
      btn('⏭ 下一首', controls, function () { select(index + 1, playing); });
      var loopBtn = btn('🔁 循環', controls, function () {
        loop = !loop;
        sSet('music:loop', loop);
        renderToggles();
      });
      h('span', 'font-size:13px;margin-left:6px;', '🔊', controls);
      var volSlider = h('input', 'width:90px;', null, controls);
      volSlider.type = 'range';
      volSlider.min = '0';
      volSlider.max = '100';
      volSlider.value = String(Math.round(volume * 100));
      volSlider.addEventListener('input', function () {
        volume = (parseInt(volSlider.value, 10) || 0) / 100;
        sSet('music:volume', volume);
        if (master) master.gain.value = volume;
      });

      var listWrap = h('div',
        'flex:1;min-height:0;overflow:auto;border-top:' +
        '1px solid rgba(128,128,128,.3);padding:6px 10px;', null, body);
      h('div', 'font-size:12px;opacity:.65;padding:2px 4px 6px;',
        '播放清單（程序化 chiptune，即時合成、無音檔）', listWrap);
      var listEl = h('div', null, null, listWrap);

      function track() { return MUSIC_TRACKS[index]; }
      function stepDur() { return 60 / track().bpm / 2; }
      function totalSteps() { return trackSteps(track()); }

      function ensureAudio() {
        if (!AC) {
          notify('無法播放', '此瀏覽器不支援 WebAudio。', '⚠️');
          return false;
        }
        if (!ctx) {
          ctx = new AC();
          master = ctx.createGain();
          master.gain.value = volume;
          analyser = ctx.createAnalyser();
          analyser.fftSize = 128;
          master.connect(analyser);
          analyser.connect(ctx.destination);
        }
        if (ctx.state === 'suspended') ctx.resume();
        return true;
      }

      function note(midi, time, dur, wave, gainVal) {
        var osc = ctx.createOscillator();
        var g = ctx.createGain();
        osc.type = wave;
        osc.frequency.value = midiHz(midi);
        g.gain.setValueAtTime(0, time);
        g.gain.linearRampToValueAtTime(gainVal, time + 0.01);
        g.gain.exponentialRampToValueAtTime(0.001, time + dur);
        osc.connect(g);
        g.connect(master);
        osc.start(time);
        osc.stop(time + dur + 0.05);
      }

      function scheduleStep(step, time) {
        var t = track();
        var tokens = t.melody.trim().split(/\s+/);
        var token = tokens[step % tokens.length];
        var bar = Math.floor((step % 32) / 8) % t.chords.length;
        var chordRoot = t.root + t.chords[bar];
        var dur = stepDur();
        if (token !== '.') {
          note(t.root + 12 + parseInt(token, 10), time, dur * 1.8, t.wave, 0.16);
        }
        /* Bass on beats, fifth on off-beats. */
        if (step % 4 === 0) {
          note(chordRoot - 12, time, dur * 3.4, t.bassWave, 0.20);
        } else if (step % 4 === 2) {
          note(chordRoot - 5, time, dur * 1.6, t.bassWave, 0.12);
        }
        /* Arpeggio over chord tones. */
        var tones = t.minor ? [0, 3, 7, 12] : [0, 4, 7, 12];
        var arpMidi = chordRoot + 12 + tones[step % tones.length];
        note(arpMidi, time, dur * 0.9, 'square', 0.035);
        /* Noise-free hat: short high square tick on off-beats. */
        if (step % 2 === 1) note(96, time, 0.03, 'square', 0.015);
      }

      function scheduler() {
        while (nextTime < ctx.currentTime + 0.14) {
          if (nextStep >= totalSteps()) {
            if (loop) {
              nextStep = 0;
              anchorStep = 0;
              anchorTime = nextTime;
            } else {
              var endAt = nextTime;
              var delay = Math.max(0, (endAt - ctx.currentTime) * 1000);
              stopScheduler();
              setTimeout(function () {
                if (closed || playing) return;
                advance();
              }, delay + 30);
              playing = false;
              pausedStep = 0;
              renderPlayState();
              return;
            }
          }
          scheduleStep(nextStep, nextTime);
          nextStep++;
          nextTime += stepDur();
        }
      }

      function startScheduler(fromStep) {
        stopScheduler();
        nextStep = Math.floor(fromStep);
        nextTime = ctx.currentTime + 0.06;
        anchorStep = nextStep;
        anchorTime = nextTime;
        timer = setInterval(scheduler, 25);
        scheduler();
      }

      function stopScheduler() {
        if (timer) { clearInterval(timer); timer = null; }
      }

      function currentStep() {
        if (!ctx || !playing) return pausedStep;
        return clamp(anchorStep + (ctx.currentTime - anchorTime) / stepDur(),
          0, totalSteps());
      }

      function play(fromStep) {
        if (!ensureAudio()) return;
        playing = true;
        startScheduler(fromStep == null ? pausedStep : fromStep);
        renderPlayState();
      }

      function pause() {
        pausedStep = currentStep();
        playing = false;
        stopScheduler();
        renderPlayState();
      }

      function stop() {
        playing = false;
        pausedStep = 0;
        stopScheduler();
        renderPlayState();
        renderProgress();
      }

      function togglePlay() {
        if (playing) pause();
        else play();
      }

      function advance() {
        if (shuffle) {
          var n = index;
          while (MUSIC_TRACKS.length > 1 && n === index) {
            n = Math.floor(Math.random() * MUSIC_TRACKS.length);
          }
          select(n, true);
        } else if (index < MUSIC_TRACKS.length - 1) {
          select(index + 1, true);
        } else {
          stop();
          notify('播放完畢', '播放清單已結束。', '🎵');
        }
      }

      function select(i, autoplay) {
        index = ((i % MUSIC_TRACKS.length) + MUSIC_TRACKS.length) %
          MUSIC_TRACKS.length;
        sSet('music:index', index);
        pausedStep = 0;
        stopScheduler();
        playing = false;
        renderTrack();
        if (autoplay) play(0);
        else renderPlayState();
      }

      function renderTrack() {
        var t = track();
        titleEl.textContent = t.title;
        artistEl.textContent = t.artist;
        metaEl.textContent = t.bpm + ' BPM・' + t.wave + ' 波形・全長 ' +
          fmtClock(trackDuration(t));
        durLabel.textContent = fmtClock(trackDuration(t));
        win.setTitle(t.title + ' — 音樂播放器');
        renderPlaylist();
        renderProgress();
      }

      function renderPlaylist() {
        listEl.innerHTML = '';
        MUSIC_TRACKS.forEach(function (t, i) {
          var row = h('div',
            'display:flex;align-items:center;gap:10px;padding:8px 10px;' +
            'border-radius:8px;cursor:pointer;font-size:14px;' +
            (i === index ? 'background:rgba(47,111,237,.22);font-weight:600;' : ''),
            null, listEl);
          h('span', 'width:22px;text-align:center;',
            i === index && playing ? '🔊' : String(i + 1), row);
          h('span', 'flex:1;min-width:0;', t.title, row);
          h('span', 'opacity:.65;font-size:12px;', t.artist, row);
          h('span', 'opacity:.65;font-size:12px;',
            fmtClock(trackDuration(t)), row);
          row.addEventListener('click', function () { select(i, true); });
        });
      }

      function renderPlayState() {
        playBtn.textContent = playing ? '⏸ 暫停' : '▶ 播放';
        disc.style.transform = playing ? 'rotate(20deg)' : '';
        renderPlaylist();
      }

      function renderToggles() {
        shuffleBtn.setAttribute('style', shuffle ? BTN_ON : BTN);
        loopBtn.setAttribute('style', loop ? BTN_ON : BTN);
      }

      function renderProgress() {
        var step = currentStep();
        var secs = step * stepDur();
        curLabel.textContent = fmtClock(secs);
        if (document.activeElement !== progress) {
          progress.value = String(Math.round(
            totalSteps() ? step / totalSteps() * 1000 : 0));
        }
      }

      progress.addEventListener('input', function () {
        var frac = (parseInt(progress.value, 10) || 0) / 1000;
        var target = frac * totalSteps();
        curLabel.textContent = fmtClock(target * stepDur());
      });
      progress.addEventListener('change', function () {
        var frac = (parseInt(progress.value, 10) || 0) / 1000;
        var target = Math.floor(frac * totalSteps());
        if (playing && ensureAudio()) {
          startScheduler(target);
        } else {
          pausedStep = target;
        }
        renderProgress();
      });

      /* Visualizer + progress via rAF. */
      function draw() {
        if (closed) return;
        raf = requestAnimationFrame(draw);
        var w = canvas.width, hgt = canvas.height;
        cctx.clearRect(0, 0, w, hgt);
        var bars = 48;
        var bw = w / bars;
        var data = null;
        if (analyser && playing) {
          data = new Uint8Array(analyser.frequencyBinCount);
          analyser.getByteFrequencyData(data);
        }
        for (var i = 0; i < bars; i++) {
          var v;
          if (data) {
            v = data[Math.floor(i / bars * data.length * 0.75)] / 255;
          } else {
            v = 0.05 + 0.03 * Math.sin(Date.now() / 600 + i * 0.6);
          }
          var bh = Math.max(3, v * (hgt - 14));
          var grad = cctx.createLinearGradient(0, hgt - bh, 0, hgt);
          grad.addColorStop(0, '#f59e0b');
          grad.addColorStop(1, '#2f6fed');
          cctx.fillStyle = grad;
          cctx.fillRect(i * bw + 2, hgt - bh, bw - 4, bh);
        }
        if (playing) renderProgress();
      }

      win.onClose(function () {
        closed = true;
        stopScheduler();
        if (raf) cancelAnimationFrame(raf);
        if (ctx) {
          try { ctx.close(); } catch (e) { /* already closed */ }
          ctx = null;
        }
      });

      if (!AC) {
        metaEl.textContent = '⚠️ 此瀏覽器不支援 WebAudio，無法播放。';
      }
      renderToggles();
      renderTrack();
      renderPlayState();
      draw();
    }
  });

  /* ================================================================== */
  /* 5. 踩地雷                                                           */
  /* ================================================================== */
  KOS.registerApp({
    id: 'minesweeper',
    name: '踩地雷',
    icon: '💣',
    category: '遊戲',
    width: 480,
    height: 560,
    open: function (args, win) {
      var body = rootBox(win);
      var LEVELS = {
        easy: { label: '初級', cols: 9, rows: 9, mines: 10 },
        medium: { label: '中級', cols: 16, rows: 16, mines: 40 },
        hard: { label: '高級', cols: 30, rows: 16, mines: 99 }
      };
      var NUM_COLORS = ['', '#2563eb', '#16a34a', '#dc2626', '#1e3a8a',
        '#7f1d1d', '#0e7490', '#111827', '#6b7280'];

      var levelKey = sGet('minesweeper:level', 'easy');
      if (!LEVELS[levelKey]) levelKey = 'easy';
      var flagMode = false;
      var cells = [];
      var started = false;
      var over = false;
      var flags = 0;
      var revealed = 0;
      var seconds = 0;
      var timerId = null;

      var bar = h('div', TOOLBAR, null, body);
      var levelBtns = {};
      Object.keys(LEVELS).forEach(function (key) {
        levelBtns[key] = btn(LEVELS[key].label, bar, function () {
          levelKey = key;
          sSet('minesweeper:level', key);
          newGame();
        });
      });
      var flagBtn = btn('🚩 插旗模式', bar, function () {
        flagMode = !flagMode;
        renderFlagBtn();
      }, '開啟後，點格子 = 插旗（觸控適用）');
      h('span', 'flex:1;', null, bar);
      btn('↻ 新遊戲', bar, newGame);

      var head = h('div',
        'display:flex;align-items:center;justify-content:space-between;' +
        'padding:10px 16px;flex:0 0 auto;', null, body);
      var mineCounter = h('div',
        'font-family:ui-monospace,Consolas,monospace;font-size:24px;' +
        'background:#111827;color:#f87171;border-radius:6px;padding:2px 10px;' +
        'min-width:64px;text-align:center;', '010', head);
      var faceBtn = h('button',
        'font-size:30px;width:52px;height:52px;border-radius:50%;cursor:pointer;' +
        'border:2px solid rgba(128,128,128,.5);background:rgba(128,128,128,.12);',
        '🙂', head);
      faceBtn.type = 'button';
      faceBtn.title = '新遊戲';
      faceBtn.addEventListener('click', newGame);
      var timeCounter = h('div',
        'font-family:ui-monospace,Consolas,monospace;font-size:24px;' +
        'background:#111827;color:#f87171;border-radius:6px;padding:2px 10px;' +
        'min-width:64px;text-align:center;', '000', head);

      var stage = h('div',
        'flex:1;min-height:0;overflow:auto;display:flex;align-items:flex-start;' +
        'justify-content:center;padding:6px;', null, body);
      var grid = h('div', 'display:grid;gap:2px;user-select:none;', null, stage);

      var status = h('div', STATUSBAR, null, body);
      var statMsg = h('span', null, '', status);
      var statBest = h('span', 'margin-left:auto;', '', status);

      function level() { return LEVELS[levelKey]; }
      function idx(x, y) { return y * level().cols + x; }
      function inBounds(x, y) {
        return x >= 0 && y >= 0 && x < level().cols && y < level().rows;
      }
      function neighbors(x, y) {
        var out = [];
        for (var dy = -1; dy <= 1; dy++) {
          for (var dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            if (inBounds(x + dx, y + dy)) out.push(cells[idx(x + dx, y + dy)]);
          }
        }
        return out;
      }

      function renderFlagBtn() {
        flagBtn.setAttribute('style', flagMode ? BTN_ON : BTN);
      }

      function bestKey() { return 'minesweeper:best:' + levelKey; }
      function renderBest() {
        var best = sGet(bestKey(), null);
        statBest.textContent = best == null
          ? level().label + '最佳：尚無紀錄'
          : level().label + '最佳：' + best + ' 秒';
      }

      function renderCounters() {
        var left = level().mines - flags;
        mineCounter.textContent = left < 0
          ? '-' + pad2(Math.min(99, -left))
          : ('00' + left).slice(-3);
        timeCounter.textContent = ('00' + Math.min(999, seconds)).slice(-3);
      }

      function cellStyle(cell) {
        var base = 'display:flex;align-items:center;justify-content:center;' +
          'font-weight:700;border-radius:3px;cursor:pointer;box-sizing:border-box;' +
          'font-family:ui-monospace,Consolas,monospace;';
        if (cell.revealed) {
          if (cell.mine) {
            return base + 'background:' +
              (cell.exploded ? '#dc2626' : 'rgba(128,128,128,.35)') + ';';
          }
          return base + 'background:rgba(128,128,128,.14);cursor:default;color:' +
            NUM_COLORS[cell.count] + ';';
        }
        return base + 'background:linear-gradient(145deg,#5b8def,#2f6fed);' +
          'box-shadow:inset 0 1px 0 rgba(255,255,255,.45);color:#fff;';
      }

      function renderCell(cell) {
        cell.el.setAttribute('style', cellStyle(cell) +
          'width:' + cell.size + 'px;height:' + cell.size + 'px;' +
          'font-size:' + Math.round(cell.size * 0.55) + 'px;');
        if (cell.revealed) {
          cell.el.textContent = cell.mine ? '💣'
            : (cell.count ? String(cell.count) : '');
          if (cell.wrongFlag) cell.el.textContent = '❌';
        } else {
          cell.el.textContent = cell.flagged ? '🚩' : '';
        }
      }

      function plantMines(safeX, safeY) {
        var lv = level();
        var safe = {};
        for (var dy = -1; dy <= 1; dy++) {
          for (var dx = -1; dx <= 1; dx++) {
            if (inBounds(safeX + dx, safeY + dy)) {
              safe[idx(safeX + dx, safeY + dy)] = true;
            }
          }
        }
        var placed = 0;
        while (placed < lv.mines) {
          var i = Math.floor(Math.random() * cells.length);
          if (cells[i].mine || safe[i]) continue;
          cells[i].mine = true;
          placed++;
        }
        cells.forEach(function (cell) {
          cell.count = neighbors(cell.x, cell.y)
            .filter(function (n) { return n.mine; }).length;
        });
      }

      function startTimer() {
        stopTimer();
        timerId = setInterval(function () {
          seconds++;
          renderCounters();
        }, 1000);
      }
      function stopTimer() {
        if (timerId) { clearInterval(timerId); timerId = null; }
      }

      function reveal(cell) {
        if (cell.revealed || cell.flagged) return;
        cell.revealed = true;
        revealed++;
        renderCell(cell);
        if (cell.count === 0 && !cell.mine) {
          neighbors(cell.x, cell.y).forEach(reveal);
        }
      }

      function checkWin() {
        var lv = level();
        if (revealed !== lv.cols * lv.rows - lv.mines) return false;
        over = true;
        stopTimer();
        faceBtn.textContent = '😎';
        cells.forEach(function (cell) {
          if (cell.mine && !cell.flagged) {
            cell.flagged = true;
            flags++;
            renderCell(cell);
          }
        });
        renderCounters();
        var best = sGet(bestKey(), null);
        var isRecord = best == null || seconds < best;
        if (isRecord) sSet(bestKey(), seconds);
        renderBest();
        statMsg.textContent = '🎉 勝利！用時 ' + seconds + ' 秒' +
          (isRecord ? '，新紀錄！' : '。');
        notify('踩地雷勝利', lv.label + '用時 ' + seconds + ' 秒。', '💣');
        return true;
      }

      function lose(cell) {
        over = true;
        stopTimer();
        faceBtn.textContent = '😵';
        cell.exploded = true;
        cells.forEach(function (c) {
          if (c.mine && !c.flagged) { c.revealed = true; renderCell(c); }
          if (!c.mine && c.flagged) {
            c.revealed = true;
            c.wrongFlag = true;
            renderCell(c);
          }
        });
        renderCell(cell);
        statMsg.textContent = '💥 踩到地雷了！按笑臉再來一局。';
      }

      function openCell(cell) {
        if (over || cell.flagged) return;
        if (!started) {
          started = true;
          plantMines(cell.x, cell.y);
          startTimer();
        }
        if (cell.revealed) { chord(cell); return; }
        if (cell.mine) {
          cell.revealed = true;
          lose(cell);
          return;
        }
        faceBtn.textContent = '🙂';
        reveal(cell);
        checkWin();
      }

      function chord(cell) {
        if (!cell.revealed || !cell.count) return;
        var around = neighbors(cell.x, cell.y);
        var flagCount = around.filter(function (n) { return n.flagged; }).length;
        if (flagCount !== cell.count) return;
        for (var i = 0; i < around.length; i++) {
          var n = around[i];
          if (n.revealed || n.flagged) continue;
          if (n.mine) {
            n.revealed = true;
            lose(n);
            return;
          }
          reveal(n);
        }
        checkWin();
      }

      function toggleFlag(cell) {
        if (over || cell.revealed) return;
        cell.flagged = !cell.flagged;
        flags += cell.flagged ? 1 : -1;
        renderCell(cell);
        renderCounters();
      }

      function newGame() {
        var lv = level();
        stopTimer();
        cells = [];
        started = false;
        over = false;
        flags = 0;
        revealed = 0;
        seconds = 0;
        faceBtn.textContent = '🙂';
        Object.keys(LEVELS).forEach(function (key) {
          levelBtns[key].setAttribute('style', key === levelKey ? BTN_ON : BTN);
        });
        var size = lv.cols <= 9 ? 34 : (lv.cols <= 16 ? 26 : 20);
        grid.innerHTML = '';
        grid.style.gridTemplateColumns =
          'repeat(' + lv.cols + ',' + size + 'px)';
        for (var y = 0; y < lv.rows; y++) {
          for (var x = 0; x < lv.cols; x++) {
            (function (cx, cy) {
              var el = h('div', null, '', grid);
              var cell = {
                x: cx, y: cy, el: el, size: size,
                mine: false, count: 0,
                revealed: false, flagged: false,
                exploded: false, wrongFlag: false
              };
              cells.push(cell);
              renderCell(cell);
              el.addEventListener('click', function () {
                if (flagMode) toggleFlag(cell);
                else openCell(cell);
              });
              el.addEventListener('contextmenu', function (e) {
                e.preventDefault();
                toggleFlag(cell);
              });
              el.addEventListener('mousedown', function () {
                if (!over && !cell.revealed) faceBtn.textContent = '😮';
              });
              el.addEventListener('mouseup', function () {
                if (!over) faceBtn.textContent = '🙂';
              });
            })(x, y);
          }
        }
        statMsg.textContent = lv.label + ' ' + lv.cols + '×' + lv.rows +
          '，' + lv.mines + ' 顆雷。左鍵翻開、右鍵插旗、點數字可快速展開。';
        renderCounters();
        renderBest();
        renderFlagBtn();
      }

      win.onClose(stopTimer);
      newGame();
    }
  });

  /* ================================================================== */
  /* 6. 系統監視器（示意數據 + 真實訊號混合，皆有標示）                    */
  /* ================================================================== */
  KOS.registerApp({
    id: 'sysmon',
    name: '系統監視器',
    icon: '📈',
    category: '系統',
    width: 720,
    height: 500,
    open: function (args, win) {
      var body = rootBox(win);
      var closed = false;
      var raf = 0;
      var interval = null;
      var frames = 0;
      var fps = 0;
      var lastFpsAt = performance.now();
      var cpuHist = [];
      var memHist = [];
      var cpuSim = 24;
      var memSim = 41;
      var HIST = 90;

      var bar = h('div', TOOLBAR, null, body);
      h('strong', 'font-size:14px;', '📈 系統監視器', bar);
      h('span',
        'font-size:12px;padding:2px 8px;border-radius:999px;' +
        'background:rgba(245,158,11,.25);',
        'CPU／記憶體為示意模擬；視窗數、FPS、儲存用量為真實訊號', bar);

      var cards = h('div',
        'display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));' +
        'gap:8px;padding:10px;flex:0 0 auto;', null, body);
      function card(label) {
        var box = h('div',
          'border:1px solid rgba(128,128,128,.35);border-radius:10px;' +
          'padding:9px 11px;background:rgba(128,128,128,.07);', null, cards);
        h('div', 'font-size:11px;opacity:.65;', label, box);
        return h('div', 'font-size:19px;font-weight:700;margin-top:2px;', '—', box);
      }
      var cpuCard = card('CPU 使用率（示意）');
      var memCard = card('記憶體（示意）');
      var fpsCard = card('畫面 FPS（真實）');
      var winCard = card('開啟視窗（真實）');
      var upCard = card('運行時間（真實）');
      var appCard = card('累計開啟程式（真實）');

      var graphWrap = h('div', 'padding:0 10px;flex:0 0 auto;', null, body);
      var canvas = h('canvas',
        'width:100%;height:150px;display:block;border-radius:10px;' +
        'border:1px solid rgba(128,128,128,.35);background:rgba(0,0,0,.22);',
        null, graphWrap);
      canvas.width = 680;
      canvas.height = 300;
      var legend = h('div',
        'display:flex;gap:16px;font-size:12px;padding:5px 2px 0;opacity:.85;',
        null, graphWrap);
      h('span', 'color:#38bdf8;', '━ CPU（示意）', legend);
      h('span', 'color:#a78bfa;', '━ 記憶體（示意）', legend);

      var storeWrap = h('div', 'padding:8px 10px 2px;flex:0 0 auto;', null, body);
      var storeLabel = h('div', 'font-size:12px;margin-bottom:4px;', '虛擬檔案系統用量', storeWrap);
      var storeTrack = h('div',
        'height:14px;border-radius:999px;overflow:hidden;' +
        'background:rgba(128,128,128,.25);', null, storeWrap);
      var storeFill = h('div',
        'height:100%;width:0%;border-radius:999px;' +
        'background:linear-gradient(90deg,#2f6fed,#38bdf8);' +
        'transition:width .5s;', null, storeTrack);

      var procHead = h('div',
        'display:flex;align-items:center;padding:10px 12px 4px;flex:0 0 auto;',
        null, body);
      h('strong', 'font-size:13px;margin-right:auto;', '執行中的程式（視窗）', procHead);
      h('span', 'font-size:12px;opacity:.65;', '每秒更新', procHead);
      var procList = h('div',
        'flex:1;min-height:0;overflow:auto;padding:2px 10px 10px;', null, body);

      function windowList() {
        try {
          return (KOS.wm && KOS.wm.windows && KOS.wm.windows()) || [];
        } catch (e) { return []; }
      }

      function uptimeText() {
        var boot = KOS.stats && KOS.stats.bootTime;
        if (!boot) return '—';
        var sec = Math.max(0, Math.floor((Date.now() - boot) / 1000));
        var hh = Math.floor(sec / 3600);
        var mm = Math.floor((sec % 3600) / 60);
        var ss = sec % 60;
        return (hh ? hh + ' 小時 ' : '') + mm + ' 分 ' + pad2(ss) + ' 秒';
      }

      function drawGraph() {
        var c = canvas.getContext('2d');
        var w = canvas.width, hgt = canvas.height;
        c.clearRect(0, 0, w, hgt);
        c.strokeStyle = 'rgba(128,140,160,.25)';
        c.lineWidth = 1;
        for (var g = 1; g < 4; g++) {
          c.beginPath();
          c.moveTo(0, hgt * g / 4);
          c.lineTo(w, hgt * g / 4);
          c.stroke();
        }
        function line(hist, color, fill) {
          if (hist.length < 2) return;
          c.beginPath();
          hist.forEach(function (v, i) {
            var x = i / (HIST - 1) * w;
            var y = hgt - clamp(v, 0, 100) / 100 * (hgt - 16) - 8;
            if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
          });
          c.strokeStyle = color;
          c.lineWidth = 3;
          c.stroke();
          c.lineTo((hist.length - 1) / (HIST - 1) * w, hgt);
          c.lineTo(0, hgt);
          c.closePath();
          c.fillStyle = fill;
          c.fill();
        }
        line(cpuHist, '#38bdf8', 'rgba(56,189,248,.16)');
        line(memHist, '#a78bfa', 'rgba(167,139,250,.16)');
      }

      function renderProcesses(wins) {
        procList.innerHTML = '';
        if (!wins.length) {
          h('div', 'font-size:13px;opacity:.65;padding:8px 2px;',
            '目前沒有開啟的視窗。', procList);
          return;
        }
        wins.forEach(function (w) {
          var row = h('div',
            'display:flex;align-items:center;gap:10px;padding:7px 9px;' +
            'border:1px solid rgba(128,128,128,.28);border-radius:8px;' +
            'margin-bottom:6px;font-size:13px;', null, procList);
          h('span', 'font-size:16px;', w.icon || '🪟', row);
          var mid = h('div', 'flex:1;min-width:0;', null, row);
          h('div', 'font-weight:600;overflow:hidden;text-overflow:ellipsis;' +
            'white-space:nowrap;', w.title || w.appId || '視窗', mid);
          h('div', 'font-size:11px;opacity:.65;',
            'appId：' + (w.appId || '—') + '　視窗 id：' + (w.id != null ? w.id : '—') +
            (w.minimized ? '　（已最小化）' : ''), mid);
          var kill = btn('結束', row, function () {
            try {
              if (w.close) w.close();
              else if (KOS.wm && KOS.wm.close) KOS.wm.close(w.id);
            } catch (e) { /* ignore */ }
            setTimeout(refresh, 120);
          }, '關閉此視窗');
          kill.style.color = '#f87171';
        });
      }

      function refresh() {
        if (closed) return;
        var wins = windowList();
        /* Simulated load, nudged by real signals (window count, FPS). */
        var loadBias = clamp(wins.length * 4, 0, 36) +
          (fps && fps < 30 ? 14 : 0);
        cpuSim = clamp(cpuSim + (Math.random() - 0.5) * 14 +
          (26 + loadBias - cpuSim) * 0.08, 3, 97);
        memSim = clamp(memSim + (Math.random() - 0.5) * 3 +
          (38 + wins.length * 2.2 - memSim) * 0.05, 12, 94);
        cpuHist.push(cpuSim);
        memHist.push(memSim);
        if (cpuHist.length > HIST) cpuHist.shift();
        if (memHist.length > HIST) memHist.shift();

        cpuCard.textContent = Math.round(cpuSim) + '%';
        memCard.textContent = Math.round(memSim) + '%';
        fpsCard.textContent = fps ? String(fps) : '—';
        winCard.textContent = String(wins.length);
        upCard.textContent = uptimeText();
        appCard.textContent = KOS.stats && KOS.stats.appsOpened != null
          ? String(KOS.stats.appsOpened) : '—';

        var used = null;
        try { used = fs() && fs().du ? fs().du('/') : null; }
        catch (e) { used = null; }
        var quota = 5 * 1024 * 1024; /* nominal localStorage-scale quota */
        if (used == null) {
          storeLabel.textContent = '虛擬檔案系統用量：—';
          storeFill.style.width = '0%';
        } else {
          var pct = clamp(used / quota * 100, 0, 100);
          storeLabel.textContent = '虛擬檔案系統用量：' + fmtBytes(used) +
            ' / 約 ' + fmtBytes(quota) + '（' + pct.toFixed(1) + '%）';
          storeFill.style.width = pct + '%';
        }

        drawGraph();
        renderProcesses(wins);
      }

      function fpsLoop(now) {
        if (closed) return;
        raf = requestAnimationFrame(fpsLoop);
        frames++;
        if (now - lastFpsAt >= 1000) {
          fps = Math.round(frames * 1000 / (now - lastFpsAt));
          frames = 0;
          lastFpsAt = now;
        }
      }

      win.onClose(function () {
        closed = true;
        if (interval) clearInterval(interval);
        if (raf) cancelAnimationFrame(raf);
      });

      refresh();
      interval = setInterval(refresh, 1000);
      raf = requestAnimationFrame(fpsLoop);
    }
  });

  /* ================================================================== */
  /* 7. 設定                                                             */
  /* ================================================================== */

  var WALLPAPERS = [
    ['深海藍', 'linear-gradient(135deg,#0f2a5c,#1466b8 55%,#38bdf8)'],
    ['日落橘', 'linear-gradient(135deg,#7c2d12,#ea580c 55%,#fbbf24)'],
    ['森林綠', 'linear-gradient(135deg,#052e16,#15803d 55%,#86efac)'],
    ['葡萄紫', 'linear-gradient(135deg,#2e1065,#7c3aed 55%,#e879f9)'],
    ['櫻花粉', 'linear-gradient(135deg,#831843,#ec4899 55%,#fbcfe8)'],
    ['石墨黑', 'linear-gradient(135deg,#030712,#1f2937 55%,#4b5563)'],
    ['海洋青', 'linear-gradient(135deg,#042f2e,#0d9488 55%,#5eead4)'],
    ['威士忌琥珀', 'linear-gradient(135deg,#451a03,#b45309 55%,#f59e0b)']
  ];
  var ACCENTS = [
    ['天空藍', '#2f6fed'], ['琥珀金', '#d97706'], ['翡翠綠', '#059669'],
    ['櫻花粉', '#db2777'], ['葡萄紫', '#7c3aed'], ['珊瑚紅', '#dc2626'],
    ['海洋青', '#0891b2'], ['石墨灰', '#4b5563']
  ];

  KOS.registerApp({
    id: 'settings',
    name: '設定',
    icon: '⚙️',
    category: '系統',
    width: 680,
    height: 520,
    open: function (args, win) {
      var body = rootBox(win);
      var scroll = h('div', 'flex:1;overflow:auto;padding:14px 16px;', null, body);

      function section(title, icon) {
        var box = h('section',
          'border:1px solid rgba(128,128,128,.32);border-radius:12px;' +
          'padding:13px 15px;margin-bottom:13px;background:rgba(128,128,128,.05);',
          null, scroll);
        h('h3', 'margin:0 0 10px;font-size:15px;', icon + ' ' + title, box);
        return box;
      }
      function row(parent, label, hint) {
        var r = h('div',
          'display:flex;align-items:center;gap:10px;padding:7px 0;' +
          'border-top:1px solid rgba(128,128,128,.16);', null, parent);
        var mid = h('div', 'flex:1;min-width:0;', null, r);
        h('div', 'font-size:14px;font-weight:600;', label, mid);
        if (hint) h('div', 'font-size:12px;opacity:.65;', hint, mid);
        return r;
      }

      /* ---- 個人化 ---- */
      var personal = section('個人化', '🎨');
      h('div', 'font-size:13px;opacity:.8;margin-bottom:8px;', '桌布', personal);
      var wpGrid = h('div',
        'display:grid;grid-template-columns:repeat(auto-fill,minmax(118px,1fr));' +
        'gap:9px;', null, personal);
      var currentWallpaper = settingGet('wallpaper', WALLPAPERS[0][1]);
      var wpTiles = [];
      WALLPAPERS.forEach(function (pair) {
        var tile = h('button',
          'height:64px;border-radius:10px;cursor:pointer;color:#fff;' +
          'font-size:13px;font-weight:600;text-shadow:0 1px 4px rgba(0,0,0,.6);' +
          'background:' + pair[1] + ';border:3px solid transparent;',
          pair[0], wpGrid);
        tile.type = 'button';
        tile.addEventListener('click', function () {
          currentWallpaper = pair[1];
          settingSet('wallpaper', pair[1]);
          renderWallpapers();
          notify('桌布已更換', pair[0], '🖼️');
        });
        wpTiles.push({ el: tile, value: pair[1] });
      });
      function renderWallpapers() {
        wpTiles.forEach(function (t) {
          t.el.style.borderColor =
            t.value === currentWallpaper ? '#fff' : 'transparent';
          t.el.style.outline = t.value === currentWallpaper
            ? '2px solid #2f6fed' : 'none';
        });
      }
      renderWallpapers();

      h('div', 'font-size:13px;opacity:.8;margin:14px 0 8px;',
        '主題強調色', personal);
      var accentRow = h('div',
        'display:flex;gap:9px;flex-wrap:wrap;align-items:center;', null, personal);
      var currentTheme = settingGet('theme', ACCENTS[0][1]);
      var accentTiles = [];
      ACCENTS.forEach(function (pair) {
        var tile = h('button',
          'width:40px;height:40px;border-radius:50%;cursor:pointer;' +
          'background:' + pair[1] + ';border:3px solid transparent;',
          null, accentRow);
        tile.type = 'button';
        tile.title = pair[0];
        tile.addEventListener('click', function () {
          currentTheme = pair[1];
          settingSet('theme', pair[1]);
          renderAccents();
          notify('主題色已更換', pair[0], '🎨');
        });
        accentTiles.push({ el: tile, value: pair[1] });
      });
      function renderAccents() {
        accentTiles.forEach(function (t) {
          t.el.style.borderColor = t.value === currentTheme ? '#fff' : 'transparent';
          t.el.style.outline = t.value === currentTheme
            ? '2px solid ' + t.value : 'none';
        });
      }
      renderAccents();

      /* ---- 使用者 ---- */
      var userBox = section('使用者', '👤');
      var userRow = row(userBox, '使用者名稱', '顯示於登入畫面與開始功能表');
      var nameInput = h('input', INPUT + 'width:190px;', null, userRow);
      nameInput.value = settingGet('username', '使用者') || '使用者';
      nameInput.maxLength = 24;
      btn('儲存', userRow, function () {
        var name = nameInput.value.trim();
        if (!name) {
          notify('名稱不能空白', '請輸入使用者名稱。', '⚠️');
          nameInput.value = settingGet('username', '使用者') || '使用者';
          return;
        }
        settingSet('username', name);
        notify('使用者名稱已更新', name, '👤');
      });

      /* ---- 系統 ---- */
      var sysBox = section('系統', '🖥️');
      var clockRow = row(sysBox, '時鐘格式', '工作列時鐘的顯示方式');
      var clockBtns = {};
      [['12', '12 小時制'], ['24', '24 小時制']].forEach(function (pair) {
        clockBtns[pair[0]] = btn(pair[1], clockRow, function () {
          settingSet('clockFormat', pair[0]);
          renderClock();
          notify('時鐘格式', pair[1], '🕐');
        });
      });
      function renderClock() {
        var fmt = String(settingGet('clockFormat', '24'));
        Object.keys(clockBtns).forEach(function (k) {
          clockBtns[k].setAttribute('style', k === fmt ? BTN_ON : BTN);
        });
      }
      renderClock();

      var storeRow = row(sysBox, '儲存空間', '虛擬檔案系統目前用量');
      var storeVal = h('span', 'font-size:14px;font-weight:600;', '—', storeRow);
      function renderStorage() {
        var used = null;
        try { used = fs() && fs().du ? fs().du('/') : null; }
        catch (e) { used = null; }
        storeVal.textContent = used == null ? '—' : fmtBytes(used);
      }
      renderStorage();
      btn('重新整理', storeRow, renderStorage);

      var aboutRow = row(sysBox, '關於 WhiskyBoss OS',
        '版本 ' + (KOS.version || '—') + '・第 1001 個網站');
      btn('開啟關於', aboutRow, function () {
        if (KOS.openApp) KOS.openApp('about');
      });

      var resetRow = row(sysBox, '回復原廠設定',
        '清除虛擬檔案系統與所有設定，無法復原');
      var resetBtn = btn('⚠️ 回復原廠設定', resetRow, factoryReset);
      resetBtn.style.color = '#f87171';
      resetBtn.style.borderColor = 'rgba(248,113,113,.6)';

      function factoryReset() {
        if (!window.confirm(
          '確定要回復原廠設定嗎？\n虛擬檔案系統中的所有檔案將被清除。')) return;
        if (!window.confirm(
          '再次確認：此操作無法復原。\n真的要清除一切並重新開始嗎？')) return;
        try { if (fs() && fs().reset) fs().reset(); } catch (e) { /* ignore */ }
        ['wallpaper', 'theme', 'username', 'clockFormat'].forEach(function (k) {
          try {
            if (KOS.settings && KOS.settings.set) KOS.settings.set(k, null);
          } catch (e) { /* ignore */ }
        });
        emit('settings:changed', { key: '*', value: null });
        currentWallpaper = WALLPAPERS[0][1];
        currentTheme = ACCENTS[0][1];
        nameInput.value = '使用者';
        renderWallpapers();
        renderAccents();
        renderClock();
        renderStorage();
        notify('已回復原廠設定', '建議重新整理頁面以完整套用。', '⚙️');
        if (window.confirm('已回復原廠設定。要立即重新整理頁面嗎？')) {
          window.location.reload();
        }
      }

      h('div', 'font-size:12px;opacity:.6;text-align:center;padding:2px 0 8px;',
        '所有設定皆儲存於此瀏覽器的本機儲存空間，不會上傳。', scroll);
    }
  });

  /* ================================================================== */
  /* 8. 關於 WhiskyBoss OS                                                  */
  /* ================================================================== */
  KOS.registerApp({
    id: 'about',
    name: '關於 WhiskyBoss OS',
    icon: 'ℹ️',
    category: '系統',
    width: 560,
    height: 520,
    single: true,
    open: function (args, win) {
      var body = rootBox(win);
      var scroll = h('div',
        'flex:1;overflow:auto;padding:22px 24px;text-align:center;', null, body);

      h('div', 'font-size:64px;line-height:1;', '🥃', scroll);
      h('h2', 'margin:10px 0 2px;font-size:28px;letter-spacing:.5px;',
        'WhiskyBoss OS', scroll);
      h('div', 'font-size:14px;opacity:.75;',
        '在瀏覽器裡運行的作業系統・第 1001 個網站', scroll);

      var info = h('div',
        'display:grid;grid-template-columns:1fr 1fr;gap:9px;margin:18px 0;' +
        'text-align:left;', null, scroll);
      function infoCard(label, value) {
        var box = h('div',
          'border:1px solid rgba(128,128,128,.32);border-radius:10px;' +
          'padding:10px 12px;background:rgba(128,128,128,.06);', null, info);
        h('div', 'font-size:11px;opacity:.65;', label, box);
        h('div', 'font-size:16px;font-weight:700;margin-top:2px;', value, box);
      }
      infoCard('版本', String(KOS.version || '—'));
      infoCard('程式碼行數',
        KOS.BUILD_LINES != null
          ? Number(KOS.BUILD_LINES).toLocaleString('zh-TW') + ' 行'
          : '—');
      infoCard('網站編號', '第 1001 個');
      infoCard('作者', 'WhiskyBoss');

      var feat = h('div', 'text-align:left;margin:6px 0 4px;', null, scroll);
      h('h3', 'font-size:15px;margin:0 0 8px;', '✨ 內建功能', feat);
      var features = [
        ['🖥️ WhiskyBoss OS', '視窗管理、虛擬檔案系統、開始功能表與工作列'],
        ['💻 WhiskyBoss Lang', '自製程式語言與直譯器，可在 OS 內寫程式'],
        ['📊 試算表', '公式計算、圖表與多工作表'],
        ['🏙️ 城市模擬', '在 OS 裡建造與經營一座小城市'],
        ['📝 日常應用', '文字編輯器、小畫家、小算盤、音樂播放器、踩地雷'],
        ['📈 系統工具', '系統監視器、設定與個人化桌布']
      ];
      features.forEach(function (pair) {
        var r = h('div',
          'display:flex;gap:10px;padding:7px 9px;border-radius:8px;' +
          'background:rgba(128,128,128,.06);margin-bottom:6px;', null, feat);
        h('strong', 'font-size:13px;white-space:nowrap;', pair[0], r);
        h('span', 'font-size:13px;opacity:.8;', pair[1], r);
      });

      var bigApps = h('div',
        'display:flex;gap:8px;justify-content:center;flex-wrap:wrap;' +
        'margin:14px 0 4px;', null, scroll);
      [['💻 開啟 WhiskyBoss Lang', 'lang'],
       ['📊 開啟試算表', 'sheet'],
       ['🏙️ 開啟城市模擬', 'city']].forEach(function (pair) {
        var b = btn(pair[0], bigApps, function () {
          if (KOS.openApp) KOS.openApp(pair[1]);
          else notify('無法開啟', '程式尚未就緒。', '⚠️');
        });
        b.style.padding = '8px 14px';
      });

      var links = h('div',
        'display:flex;gap:14px;justify-content:center;flex-wrap:wrap;' +
        'margin:14px 0 4px;font-size:13px;', null, scroll);
      [['🌐 千站入口 Portal',
        'https://whiskyboss.github.io/kavalan-portal/'],
       ['🌌 網站星系 Galaxy',
        'https://whiskyboss.github.io/site-galaxy/'],
       ['🎉 第 1000 站',
        'https://whiskyboss.github.io/kavalan-1000/']].forEach(function (pair) {
        var a = h('a', 'color:#5b9bff;text-decoration:none;', pair[0], links);
        a.href = pair[1];
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      });

      h('div',
        'font-size:12px;opacity:.65;line-height:1.7;margin-top:16px;' +
        'border-top:1px solid rgba(128,128,128,.25);padding-top:12px;',
        '免責聲明：本網站為非營利、教育與資訊用途的個人作品。' +
        '系統監視器等處的模擬數據皆標示「示意」，不代表真實硬體狀態。' +
        '本站不販售任何酒類；未滿十八歲禁止飲酒，酒後請勿駕車。',
        scroll);
      h('div', 'font-size:12px;opacity:.55;margin-top:8px;',
        '© WhiskyBoss・以純 HTML / CSS / JavaScript 打造，無外部相依。',
        scroll);
    }
  });

})();
