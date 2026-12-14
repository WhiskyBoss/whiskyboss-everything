/* WhiskyBoss Everything — os2-packages.js
   Package manager + app store: catalog, semver, dependency resolver,
   install/uninstall/update transactions, VFS payloads, dynamic launchers.
   Plain script, no modules, no external dependencies.
   Safe to load in Node without a DOM (registrations are guarded). */
var KOS = globalThis.KOS || (globalThis.KOS = {});

(function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Small shared helpers                                                */
  /* ------------------------------------------------------------------ */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function has(obj, key) {
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  }
  function clone(v) {
    if (v === undefined) return undefined;
    return JSON.parse(JSON.stringify(v));
  }
  function keysOf(obj) {
    var out = [];
    if (!obj) return out;
    for (var k in obj) if (has(obj, k)) out.push(k);
    return out;
  }
  function uniq(list) {
    var seen = {}, out = [];
    (list || []).forEach(function (x) {
      if (!seen[x]) { seen[x] = true; out.push(x); }
    });
    return out;
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function fmtKB(kb) {
    kb = Number(kb) || 0;
    if (kb < 1) return Math.round(kb * 1024) + ' B';
    if (kb < 1024) return (kb >= 100 ? Math.round(kb) : kb.toFixed(1)) + ' KB';
    var mb = kb / 1024;
    if (mb < 1024) return (mb >= 100 ? Math.round(mb) : mb.toFixed(1)) + ' MB';
    return (mb / 1024).toFixed(2) + ' GB';
  }
  function fmtNum(n) {
    n = Number(n) || 0;
    if (n >= 100000000) return (n / 100000000).toFixed(1) + ' 億';
    if (n >= 10000) return (n / 10000).toFixed(1) + ' 萬';
    if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
    return String(Math.round(n));
  }
  function fmtDate(ts) {
    if (!ts) return '—';
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function fmtDay(ts) {
    if (!ts) return '—';
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function daysAgo(ts, now) {
    if (!ts) return null;
    return Math.max(0, Math.floor(((now || Date.now()) - ts) / 86400000));
  }
  function starsText(rating) {
    var r = clamp(Number(rating) || 0, 0, 5);
    var full = Math.floor(r);
    var half = (r - full) >= 0.4 && full < 5;
    var out = '';
    for (var i = 0; i < 5; i++) {
      if (i < full) out += '★';
      else if (i === full && half) out += '⯪';
      else out += '☆';
    }
    return out;
  }
  /* Deterministic string hash (FNV-1a) + seeded PRNG for stable pseudo data. */
  function hashString(s) {
    var h = 2166136261;
    s = String(s == null ? '' : s);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function rng(seed) {
    var a = (typeof seed === 'number' ? seed : hashString(seed)) >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function pick(rand, list) { return list[Math.floor(rand() * list.length) % list.length]; }
  function slugOk(id) { return typeof id === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(id); }

  /* Defensive wrappers around contracts owned by other teams. */
  function sGet(key, fallback) {
    try {
      if (KOS.storage && KOS.storage.get) {
        var v = KOS.storage.get(key, fallback);
        return v === undefined || v === null ? fallback : v;
      }
    } catch (e) { /* storage unavailable */ }
    return fallback;
  }
  function sSet(key, value) {
    try { if (KOS.storage && KOS.storage.set) return KOS.storage.set(key, value); }
    catch (e) { /* ignore */ }
    return false;
  }
  function sRemove(key) {
    try { if (KOS.storage && KOS.storage.remove) KOS.storage.remove(key); }
    catch (e) { /* ignore */ }
  }
  function notify(title, body, icon) {
    try { if (KOS.notify) KOS.notify(title, body, icon); } catch (e) { /* ignore */ }
  }
  function emit(name, data) {
    try { if (KOS.bus && KOS.bus.emit) KOS.bus.emit(name, data); } catch (e) { /* ignore */ }
  }
  function fs() { return KOS.fs || null; }
  function fsExists(path) {
    try { return !!(fs() && fs().exists(path)); } catch (e) { return false; }
  }
  function fsRead(path) {
    try { return fs() ? fs().read(path) : null; } catch (e) { return null; }
  }
  function fsWrite(path, content) {
    var f = fs();
    if (!f || !f.write) return false;
    try { f.write(path, content); return true; } catch (e) { return false; }
  }
  function fsList(path) {
    try { return (fs() && fs().list(path)) || []; } catch (e) { return []; }
  }
  function ensureDir(path) {
    var f = fs();
    if (!f || !f.mkdir) return false;
    if (fsExists(path)) return true;
    try { f.mkdir(path, true); if (fsExists(path)) return true; } catch (e) { /* stepwise */ }
    var parts = String(path).split('/').filter(Boolean);
    var cur = '';
    for (var i = 0; i < parts.length; i++) {
      cur += '/' + parts[i];
      if (!fsExists(cur)) {
        try { f.mkdir(cur); } catch (e2) { if (!fsExists(cur)) return false; }
      }
    }
    return fsExists(path);
  }
  function fsRemoveTree(path) {
    var f = fs();
    if (!f || !fsExists(path)) return false;
    var i, entries;
    try { if (f.rm) { f.rm(path, true); return !fsExists(path); } } catch (e) { /* fall through */ }
    try { if (f.remove) { f.remove(path); return !fsExists(path); } } catch (e2) { /* fall through */ }
    entries = fsList(path);
    for (i = 0; i < entries.length; i++) {
      var child = entries[i].path || (path.replace(/\/+$/, '') + '/' + entries[i].name);
      if (entries[i].type === 'dir') fsRemoveTree(child);
      else {
        try { if (f.rm) f.rm(child); } catch (e3) { /* ignore */ }
        try { if (f.remove) f.remove(child); } catch (e4) { /* ignore */ }
      }
    }
    try { if (f.rm) f.rm(path); } catch (e5) { /* ignore */ }
    try { if (f.remove) f.remove(path); } catch (e6) { /* ignore */ }
    return !fsExists(path);
  }
  function fsRemoveFile(path) {
    var f = fs();
    if (!f || !fsExists(path)) return false;
    try { if (f.rm) { f.rm(path); return true; } } catch (e) { /* try remove */ }
    try { if (f.remove) { f.remove(path); return true; } } catch (e2) { /* ignore */ }
    return false;
  }
  function settingSet(key, value) {
    try { if (KOS.settings && KOS.settings.set) KOS.settings.set(key, value); }
    catch (e) { /* ignore */ }
    emit('settings:changed', { key: key, value: value });
  }

  /* DOM helper (only called inside open(), i.e. in a browser). */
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
  var BTN_DANGER = BTN + 'background:rgba(220,60,60,.14);border-color:rgba(220,60,60,.55);';
  var BTN_GOOD = BTN + 'background:#1e9e57;color:#fff;border-color:#1e9e57;';
  var INPUT = 'padding:5px 8px;border:1px solid rgba(128,128,128,.45);' +
    'border-radius:6px;background:rgba(128,128,128,.08);color:inherit;' +
    'font-size:13px;box-sizing:border-box;';
  var TOOLBAR = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' +
    'padding:7px 9px;border-bottom:1px solid rgba(128,128,128,.3);flex:0 0 auto;';
  var STATUSBAR = 'display:flex;align-items:center;gap:14px;flex-wrap:wrap;' +
    'padding:5px 10px;border-top:1px solid rgba(128,128,128,.3);' +
    'font-size:12px;opacity:.85;flex:0 0 auto;';
  var CARD = 'border:1px solid rgba(128,128,128,.35);border-radius:10px;' +
    'padding:10px;background:rgba(128,128,128,.06);box-sizing:border-box;';
  var CHIP = 'display:inline-block;padding:1px 7px;border-radius:999px;' +
    'border:1px solid rgba(128,128,128,.45);font-size:11px;margin:1px 2px 1px 0;';
  function btn(label, parent, onClick, title, style) {
    var b = h('button', style || BTN, label, parent);
    b.type = 'button';
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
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
  function progressBar(parent) {
    var wrap = h('div', 'height:10px;border-radius:999px;overflow:hidden;' +
      'background:rgba(128,128,128,.25);display:none;', null, parent);
    var fill = h('div', 'height:100%;width:0%;background:#2f6fed;' +
      'transition:width .18s ease;', null, wrap);
    var label = h('div', 'font-size:12px;opacity:.85;margin-top:4px;display:none;', '', parent);
    return {
      show: function (pct, text) {
        wrap.style.display = 'block';
        label.style.display = 'block';
        fill.style.width = clamp(pct, 0, 100) + '%';
        label.textContent = text || (Math.round(pct) + '%');
      },
      hide: function () { wrap.style.display = 'none'; label.style.display = 'none'; }
    };
  }
  function confirmBox(win, title, message, confirmLabel, onYes) {
    var body = win.body;
    var overlay = h('div', 'position:absolute;inset:0;z-index:50;display:flex;' +
      'align-items:center;justify-content:center;background:rgba(0,0,0,.45);', null, body);
    var box = h('div', CARD + 'background:var(--kos-window,#222);max-width:420px;' +
      'width:calc(100% - 40px);box-shadow:0 12px 40px rgba(0,0,0,.4);', null, overlay);
    h('div', 'font-weight:700;font-size:15px;margin-bottom:6px;', title, box);
    h('div', 'font-size:13px;line-height:1.55;white-space:pre-wrap;', message, box);
    var row = h('div', 'display:flex;gap:8px;justify-content:flex-end;margin-top:14px;', null, box);
    btn('取消', row, function () { overlay.remove(); });
    btn(confirmLabel || '確定', row, function () { overlay.remove(); onYes(); }, null, BTN_DANGER);
    overlay.addEventListener('click', function (ev) { if (ev.target === overlay) overlay.remove(); });
    return overlay;
  }

  /* ------------------------------------------------------------------ */
  /* Semver                                                              */
  /* ------------------------------------------------------------------ */

  function parseVersion(v) {
    if (v && typeof v === 'object' && typeof v.major === 'number') {
      return {
        major: v.major | 0, minor: v.minor | 0, patch: v.patch | 0,
        prerelease: Array.isArray(v.prerelease) ? v.prerelease.slice() : []
      };
    }
    var s = String(v == null ? '' : v).trim().replace(/^v/i, '');
    if (!s) return null;
    var plus = s.indexOf('+');
    if (plus >= 0) s = s.slice(0, plus);
    var pre = [];
    var dash = s.indexOf('-');
    if (dash >= 0) {
      pre = s.slice(dash + 1).split('.').filter(function (x) { return x !== ''; });
      s = s.slice(0, dash);
    }
    var parts = s.split('.');
    if (parts.length > 3) return null;
    var nums = [0, 0, 0];
    for (var i = 0; i < parts.length; i++) {
      if (!/^\d+$/.test(parts[i])) return null;
      nums[i] = parseInt(parts[i], 10);
    }
    return { major: nums[0], minor: nums[1], patch: nums[2], prerelease: pre };
  }
  function isValidVersion(v) { return parseVersion(v) !== null; }
  function formatVersion(v) {
    var p = parseVersion(v);
    if (!p) return String(v == null ? '' : v);
    var out = p.major + '.' + p.minor + '.' + p.patch;
    if (p.prerelease.length) out += '-' + p.prerelease.join('.');
    return out;
  }
  function comparePrerelease(a, b) {
    if (!a.length && !b.length) return 0;
    if (!a.length) return 1;
    if (!b.length) return -1;
    var n = Math.max(a.length, b.length);
    for (var i = 0; i < n; i++) {
      if (i >= a.length) return -1;
      if (i >= b.length) return 1;
      var an = /^\d+$/.test(a[i]), bn = /^\d+$/.test(b[i]);
      if (an && bn) {
        var d = parseInt(a[i], 10) - parseInt(b[i], 10);
        if (d) return d < 0 ? -1 : 1;
      } else if (an !== bn) {
        return an ? -1 : 1;
      } else if (a[i] !== b[i]) {
        return a[i] < b[i] ? -1 : 1;
      }
    }
    return 0;
  }
  function compareVersions(a, b) {
    var pa = parseVersion(a), pb = parseVersion(b);
    if (!pa && !pb) return 0;
    if (!pa) return -1;
    if (!pb) return 1;
    if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
    if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
    if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
    return comparePrerelease(pa.prerelease, pb.prerelease);
  }
  function bumpVersion(v, kind) {
    var p = parseVersion(v) || { major: 0, minor: 0, patch: 0, prerelease: [] };
    if (kind === 'major') { p.major++; p.minor = 0; p.patch = 0; }
    else if (kind === 'minor') { p.minor++; p.patch = 0; }
    else if (kind === 'prerelease') {
      if (!p.prerelease.length) { p.patch++; p.prerelease = ['beta', '1']; }
      else {
        var last = p.prerelease[p.prerelease.length - 1];
        if (/^\d+$/.test(last)) p.prerelease[p.prerelease.length - 1] = String(parseInt(last, 10) + 1);
        else p.prerelease.push('1');
      }
      return formatVersion(p);
    } else { p.patch++; }
    p.prerelease = [];
    return formatVersion(p);
  }
  function versionDiffType(a, b) {
    var pa = parseVersion(a), pb = parseVersion(b);
    if (!pa || !pb) return 'unknown';
    if (compareVersions(a, b) === 0) return 'same';
    if (pa.major !== pb.major) return 'major';
    if (pa.minor !== pb.minor) return 'minor';
    if (pa.patch !== pb.patch) return 'patch';
    return 'prerelease';
  }
  function satisfiesComparator(version, token) {
    token = String(token || '').trim();
    if (!token || token === '*' || token === 'x' || token === 'X' || token === 'latest') return true;
    var m = token.match(/^(>=|<=|>|<|=|\^|~)?\s*(.+)$/);
    if (!m) return false;
    var op = m[1] || '=';
    var target = m[2].trim();
    if (/^[xX*](\.[xX*]){0,2}$/.test(target)) return true;
    var wildcard = target.match(/^(\d+)(?:\.([xX*]))?(?:\.([xX*]))?$/);
    if (wildcard && (wildcard[2] || wildcard[3])) {
      var p = parseVersion(version);
      if (!p) return false;
      if (p.major !== parseInt(wildcard[1], 10)) return false;
      return true;
    }
    var partialMinor = target.match(/^(\d+)\.(\d+)\.[xX*]$/);
    if (partialMinor) {
      var pv = parseVersion(version);
      return !!pv && pv.major === +partialMinor[1] && pv.minor === +partialMinor[2];
    }
    if (!isValidVersion(target)) return false;
    var cmp = compareVersions(version, target);
    var tp = parseVersion(target);
    if (op === '=') return cmp === 0;
    if (op === '>') return cmp > 0;
    if (op === '>=') return cmp >= 0;
    if (op === '<') return cmp < 0;
    if (op === '<=') return cmp <= 0;
    if (op === '^') {
      if (cmp < 0) return false;
      var upper = tp.major > 0
        ? (tp.major + 1) + '.0.0'
        : (tp.minor > 0 ? '0.' + (tp.minor + 1) + '.0' : '0.0.' + (tp.patch + 1));
      return compareVersions(version, upper) < 0;
    }
    if (op === '~') {
      if (cmp < 0) return false;
      return compareVersions(version, tp.major + '.' + (tp.minor + 1) + '.0') < 0;
    }
    return false;
  }
  function satisfies(version, range) {
    if (!isValidVersion(version)) return false;
    var r = String(range == null ? '*' : range).trim();
    if (!r || r === '*') return true;
    var orParts = r.split('||');
    for (var i = 0; i < orParts.length; i++) {
      var part = orParts[i].trim();
      var hyphen = part.match(/^(\S+)\s+-\s+(\S+)$/);
      if (hyphen) {
        if (compareVersions(version, hyphen[1]) >= 0 &&
            compareVersions(version, hyphen[2]) <= 0) return true;
        continue;
      }
      var tokens = part.split(/[\s,]+/).filter(Boolean);
      var ok = true;
      for (var j = 0; j < tokens.length; j++) {
        /* Merge a bare operator with the following version, e.g. ">= 1.2.0". */
        if (/^(>=|<=|>|<|=|\^|~)$/.test(tokens[j]) && j + 1 < tokens.length) {
          tokens[j] = tokens[j] + tokens[j + 1];
          tokens.splice(j + 1, 1);
        }
        if (!satisfiesComparator(version, tokens[j])) { ok = false; break; }
      }
      if (ok) return true;
    }
    return false;
  }
  function sortVersions(list, desc) {
    var out = (list || []).slice().filter(isValidVersion);
    out.sort(function (a, b) { return compareVersions(a, b) * (desc ? -1 : 1); });
    return out;
  }
  function maxSatisfying(list, range) {
    var ok = (list || []).filter(function (v) { return satisfies(v, range); });
    if (!ok.length) return null;
    return sortVersions(ok, true)[0];
  }
  function coerceVersion(v) {
    var p = parseVersion(v);
    return p ? formatVersion(p) : null;
  }

  /* ------------------------------------------------------------------ */
  /* Catalog (示意商店目錄；appId 對應 os2 應用，其餘為內容包)              */
  /* ------------------------------------------------------------------ */

  var CATEGORIES = ['生產力', '遊戲', '影音', '開發', '工具', '教育', '系統'];
  var KIND_LABELS = {
    app: '應用程式', library: '函式庫', wallpaper: '桌布包', font: '字型包',
    sound: '音效包', template: '範本包', theme: '主題包', data: '資料包'
  };

  function pkg(id, name, icon, category, kind, version, sizeKB, author, rating,
               downloads, deps, conflicts, tags, appId, featured, description) {
    return {
      id: id, name: name, icon: icon, category: category, kind: kind,
      version: version, sizeKB: sizeKB, author: author, rating: rating,
      downloads: downloads, deps: deps || [], conflicts: conflicts || [],
      tags: tags || [], appId: appId || null, featured: !!featured,
      description: description, license: kind === 'library' ? 'MIT' : 'WhiskyBoss Store（示意）',
      updatedDays: 2 + (hashString(id) % 60)
    };
  }

  var CATALOG = [
    /* 系統 / 函式庫 */
    pkg('kav-runtime', 'WhiskyBoss 核心執行環境', '🧩', '系統', 'library', '3.2.1', 1840, 'WhiskyBoss Core', 4.8, 98200, [], [], ['核心', 'runtime', '必備'], null, true, '所有 os2 應用共用的執行環境：事件迴圈、儲存抽象與錯誤回報。'),
    pkg('kav-ui-kit', 'WhiskyBoss UI 元件庫', '🎛️', '系統', 'library', '2.7.0', 920, 'WhiskyBoss Core', 4.7, 76400, ['kav-runtime'], [], ['UI', '元件', '主題'], null, false, '按鈕、清單、對話框與圖表外框等共用介面元件，支援深淺色主題。'),
    pkg('kav-audio-engine', 'WhiskyBoss 音訊引擎', '🔊', '系統', 'library', '1.9.4', 640, 'WhiskyBoss Core', 4.6, 52100, ['kav-runtime'], [], ['音訊', 'WebAudio', '合成器'], null, false, 'WebAudio 合成、混音與效果器核心，供音樂與遊戲類應用使用。'),
    pkg('kav-chart-lib', 'WhiskyBoss 圖表函式庫', '📊', '系統', 'library', '2.1.3', 480, 'DataWorks', 4.5, 41800, ['kav-ui-kit'], [], ['圖表', '視覺化', 'canvas'], null, false, '折線、長條、圓餅與散佈圖的 canvas 繪製函式庫，含座標軸與圖例。'),
    pkg('kav-sync-core', 'WhiskyBoss 同步核心', '🔄', '系統', 'library', '1.4.2', 390, 'WhiskyBoss Core', 4.4, 33700, ['kav-runtime'], [], ['同步', '備份', '衝突解決'], null, false, '本機資料的版本化同步與衝突解決邏輯（示意，不連外網）。'),
    pkg('os2-backup', '備份精靈', '💾', '系統', 'app', '1.6.0', 720, 'WhiskyBoss Core', 4.7, 28900, ['kav-sync-core', 'kav-ui-kit'], [], ['備份', '還原', '排程'], 'os2-backup', true, '把虛擬檔案系統打包成快照，支援排程、差異備份與一鍵還原。'),
    pkg('theme-aurora', '極光主題包', '🌌', '系統', 'theme', '2.0.1', 260, 'Nord Studio', 4.8, 61200, ['kav-ui-kit'], ['theme-neon'], ['主題', '桌布', '深色'], null, true, '北極光漸層桌布與深色介面配色，含 6 組色票與視窗邊框樣式。'),
    pkg('theme-neon', '霓虹主題包', '🪩', '系統', 'theme', '1.8.0', 240, 'RetroLab', 4.5, 39800, ['kav-ui-kit'], ['theme-aurora'], ['主題', '桌布', '復古'], null, false, '80 年代霓虹燈管風格主題，高對比配色與格線桌布。與極光主題互斥。'),
    /* 生產力 */
    pkg('os2-calendar', '行事曆 Pro', '📅', '生產力', 'app', '2.4.0', 860, 'TimeLab', 4.8, 73100, ['kav-ui-kit', 'kav-sync-core'], [], ['行事曆', '提醒', '排程'], 'os2-calendar', true, '月／週／日檢視、重複事件、提醒與農曆標示，資料存在虛擬檔案系統。'),
    pkg('os2-notes', '筆記本 Plus', '🗒️', '生產力', 'app', '3.0.2', 690, 'TimeLab', 4.7, 68500, ['kav-ui-kit'], [], ['筆記', 'Markdown', '標籤'], 'os2-notes', false, 'Markdown 筆記、標籤分類、全文搜尋與匯出成 .md 檔。'),
    pkg('os2-todo', '待辦清單', '✅', '生產力', 'app', '1.9.1', 420, 'FocusWorks', 4.6, 59400, ['kav-ui-kit'], [], ['待辦', 'GTD', '提醒'], 'os2-todo', false, '優先級、到期日、子任務與每日回顧的待辦清單。'),
    pkg('os2-kanban', '看板工作台', '🗂️', '生產力', 'app', '2.2.0', 980, 'FocusWorks', 4.5, 31200, ['kav-ui-kit', 'kav-chart-lib'], [], ['看板', '專案', '拖曳'], 'os2-kanban', false, '拖曳式看板、泳道、WIP 上限與燃盡圖，適合小團隊專案追蹤。'),
    pkg('os2-mindmap', '心智圖工坊', '🧠', '生產力', 'app', '1.5.3', 760, 'IdeaForge', 4.4, 19800, ['kav-ui-kit'], [], ['心智圖', '腦力激盪', '匯出'], 'os2-mindmap', false, '節點拖曳、自動佈局與匯出大綱的心智圖編輯器。'),
    pkg('os2-pomodoro-plus', '番茄鐘 Plus', '🍅', '生產力', 'app', '1.3.0', 310, 'FocusWorks', 4.6, 44600, ['kav-audio-engine'], [], ['專注', '計時', '統計'], 'os2-pomodoro-plus', false, '專注／休息循環、任務綁定與每週專注統計圖。'),
    pkg('template-office', '辦公範本包', '📑', '生產力', 'template', '1.2.0', 540, 'DocuLab', 4.3, 17600, [], [], ['範本', '文件', '會議'], null, false, '會議記錄、專案提案、週報與請假單等 12 份文件範本，安裝後可複製使用。'),
    pkg('font-noto-extra', '思源字型擴充包', '🔤', '生產力', 'font', '2.1.0', 3200, 'TypeFoundry', 4.7, 25900, [], ['font-kai'], ['字型', '中文', '排版'], null, false, '思源黑體／宋體多字重字型設定檔與排版範例（示意字型包）。'),
    /* 遊戲 */
    pkg('game-neon-snake', '霓虹貪食蛇', '🐍', '遊戲', 'app', '1.7.2', 380, 'RetroLab', 4.6, 81200, ['kav-audio-engine'], [], ['街機', '休閒', '排行榜'], 'os2-snake', true, '霓虹風貪食蛇：加速、障礙模式、雙人對戰與本機排行榜。'),
    pkg('game-block-master', '方塊大師', '🧱', '遊戲', 'app', '2.0.0', 450, 'RetroLab', 4.7, 77400, ['kav-audio-engine'], [], ['益智', '方塊', '連鎖'], 'os2-blocks', false, '落下方塊益智遊戲，含連鎖消除、幽靈方塊與挑戰模式。'),
    pkg('game-tower-front', '塔防前線', '🏰', '遊戲', 'app', '1.4.1', 1320, 'PixelForge', 4.5, 36900, ['kav-ui-kit', 'kav-audio-engine'], [], ['塔防', '策略', '波次'], 'os2-tower-defense', false, '多條路線、六種防禦塔與技能樹的塔防遊戲，共 20 關。'),
    pkg('game-poker-night', '撲克之夜', '🃏', '遊戲', 'app', '1.1.0', 520, 'CardHouse', 4.2, 21400, ['kav-ui-kit'], [], ['撲克', '紙牌', 'AI 對手'], 'os2-poker', false, '德州撲克練習場：AI 對手、勝率估算與籌碼管理（純娛樂，無真錢）。'),
    pkg('game-puzzle-pack', '益智拼圖集', '🧩', '遊戲', 'app', '1.6.0', 610, 'IdeaForge', 4.4, 28700, ['kav-ui-kit'], [], ['拼圖', '數獨', '益智'], 'os2-puzzles', false, '數獨、滑動拼圖、記憶配對與連連看四合一益智集。'),
    pkg('sound-arcade', '街機音效包', '🕹️', '遊戲', 'sound', '1.0.4', 880, 'RetroLab', 4.5, 19300, ['kav-audio-engine'], [], ['音效', '街機', '8-bit'], null, false, '8-bit 跳躍、金幣、爆炸等 24 組合成音效預設，可在檢視器試聽。'),
    pkg('wallpaper-game', '遊戲桌布包', '🎮', '遊戲', 'wallpaper', '1.3.0', 2100, 'PixelForge', 4.3, 15800, [], [], ['桌布', '像素', '遊戲'], null, false, '像素風遊戲場景桌布 8 張，含漸層色票定義檔。'),
    /* 影音 */
    pkg('os2-photo', '照片管理員', '🖼️', '影音', 'app', '2.3.1', 1150, 'LensWorks', 4.6, 42300, ['kav-ui-kit', 'kav-chart-lib'], [], ['照片', '相簿', '標籤'], 'os2-photo', true, '相簿、標籤、EXIF 示意資訊與批次重新命名工具。'),
    pkg('os2-video-player', '影音播放器', '🎬', '影音', 'app', '1.8.0', 940, 'LensWorks', 4.4, 35600, ['kav-audio-engine', 'kav-ui-kit'], [], ['影片', '播放清單', '字幕'], 'os2-video-player', false, '播放清單、倍速、字幕軌與畫面截圖的影音播放器（示意媒體）。'),
    pkg('os2-podcast', 'Podcast 訂閱', '🎙️', '影音', 'app', '1.2.2', 470, 'WaveCast', 4.5, 24100, ['kav-audio-engine', 'kav-sync-core'], [], ['Podcast', '訂閱', '離線'], 'os2-podcast', false, '節目訂閱、播放佇列與收聽進度同步（示意目錄）。'),
    pkg('wallpaper-nature', '自然桌布包', '🏔️', '影音', 'wallpaper', '2.0.0', 3400, 'LensWorks', 4.8, 52900, [], [], ['桌布', '自然', '山景'], null, true, '高山、湖泊與森林主題桌布 10 張，附漸層色票定義檔。'),
    pkg('wallpaper-city', '城市夜景桌布包', '🌃', '影音', 'wallpaper', '1.5.0', 2900, 'Nord Studio', 4.6, 31100, [], ['wallpaper-minimal'], ['桌布', '城市', '夜景'], null, false, '城市夜景與霓虹街道桌布 8 張。與極簡桌布包互斥（桌面主題槽位）。'),
    pkg('sound-lofi', 'Lo-fi 音效包', '🎧', '影音', 'sound', '1.1.1', 1240, 'WaveCast', 4.7, 27800, ['kav-audio-engine'], ['sound-nature'], ['音效', 'lo-fi', '放鬆'], null, false, '黑膠雜訊、雨聲與咖啡館環境音預設 12 組。與自然音效包互斥。'),
    pkg('font-display', '展示字型包', '✒️', '影音', 'font', '1.0.0', 1800, 'TypeFoundry', 4.2, 12400, [], [], ['字型', '標題', '設計'], null, false, '海報與標題用展示字型設定檔，附字體樣張檢視器。'),
    /* 開發 */
    pkg('os2-git-client', 'Git 用戶端', '🌿', '開發', 'app', '2.6.0', 1480, 'DevTools TW', 4.7, 38900, ['kav-ui-kit', 'kav-sync-core'], [], ['Git', '版本控制', 'diff'], 'os2-git-client', true, '分支圖、diff 檢視與提交歷史瀏覽的 Git 圖形介面（示意倉庫）。'),
    pkg('os2-api-tester', 'API 測試台', '🔌', '開發', 'app', '1.9.0', 720, 'DevTools TW', 4.6, 29400, ['kav-ui-kit'], [], ['API', 'HTTP', 'JSON'], 'os2-api-tester', false, '組裝請求、檢視回應與保存集合的 API 測試工具（示意回應）。'),
    pkg('os2-db-browser', '資料庫瀏覽器', '🗄️', '開發', 'app', '1.4.0', 890, 'DataWorks', 4.5, 18700, ['kav-ui-kit', 'kav-chart-lib'], [], ['SQL', '資料表', '查詢'], 'os2-db-browser', false, '瀏覽資料表、執行查詢與匯出 CSV 的資料庫工具（示意資料）。'),
    pkg('os2-regex-lab', '正則表達式實驗室', '🧪', '開發', 'app', '1.2.1', 360, 'DevTools TW', 4.8, 22600, ['kav-ui-kit'], [], ['Regex', '測試', '速查'], 'os2-regex-lab', false, '即時比對、擷取群組標示與常用樣式速查表。'),
    pkg('os2-snippets', '程式片段庫', '✂️', '開發', 'app', '1.0.3', 290, 'DevTools TW', 4.3, 14900, ['kav-ui-kit'], [], ['片段', '搜尋', '標籤'], 'os2-snippets', false, '保存與搜尋常用程式片段，依語言與標籤分類。'),
    pkg('template-web', '網頁專案範本包', '🌐', '開發', 'template', '2.2.0', 670, 'WebForge', 4.4, 20100, [], [], ['範本', 'HTML', 'CSS'], null, false, '登入頁、儀表板、部落格等 HTML/CSS 起始範本 8 份。'),
    pkg('data-dev-cheatsheet', '開發速查資料包', '📚', '開發', 'data', '3.1.0', 430, 'WebForge', 4.6, 26500, [], [], ['資料', '速查', '指令'], null, false, 'Git、HTTP 狀態碼、鍵盤快捷鍵等速查資料集，可在檢視器查詢。'),
    /* 工具 */
    pkg('os2-qr-tool', 'QR 工具箱', '🔳', '工具', 'app', '1.5.0', 330, 'UtilLab', 4.5, 31800, ['kav-ui-kit'], [], ['QR', '產生器', 'Wi-Fi'], 'os2-qr-tool', false, '產生文字、網址與 Wi-Fi 設定 QR 圖案（示意編碼）。'),
    pkg('os2-password-vault', '密碼保險箱', '🔐', '工具', 'app', '2.1.0', 580, 'UtilLab', 4.7, 27400, ['kav-ui-kit', 'kav-sync-core'], [], ['密碼', '安全', '產生器'], 'os2-password-vault', true, '本機加密保存帳密、強密碼產生器與外洩檢查示意。'),
    pkg('os2-file-dedup', '重複檔案清理', '🧹', '工具', 'app', '1.1.2', 440, 'UtilLab', 4.3, 13200, ['kav-ui-kit'], [], ['清理', '重複', '空間'], 'os2-file-dedup', false, '掃描虛擬檔案系統找重複檔案，釋放儲存空間。'),
    pkg('os2-screen-ruler', '螢幕尺規', '📏', '工具', 'app', '0.9.5', 180, 'DesignKit', 4.1, 8600, ['kav-ui-kit'], [], ['量測', '設計', '像素'], 'os2-screen-ruler', false, '像素量測、對齊線與色彩取樣的設計輔助工具。'),
    pkg('wallpaper-minimal', '極簡桌布包', '⬜', '工具', 'wallpaper', '1.0.0', 900, 'DesignKit', 4.4, 17300, [], ['wallpaper-city'], ['桌布', '極簡', '幾何'], null, false, '幾何極簡桌布 6 張。與城市夜景桌布包互斥（桌面主題槽位）。'),
    pkg('sound-nature', '自然音效包', '🌲', '工具', 'sound', '1.2.0', 1560, 'WaveCast', 4.6, 21900, ['kav-audio-engine'], ['sound-lofi'], ['音效', '自然', '白噪音'], null, false, '溪流、鳥鳴、雷雨等自然環境音預設 14 組。與 Lo-fi 音效包互斥。'),
    /* 教育 */
    pkg('os2-flashcards', '單字卡大師', '🃏', '教育', 'app', '2.0.1', 510, 'LearnLab', 4.7, 34700, ['kav-ui-kit'], [], ['單字', '間隔重複', '測驗'], 'os2-flashcards', true, '間隔重複演算法單字卡，支援自建牌組與學習統計。'),
    pkg('os2-typing-tutor', '打字練習場', '⌨️', '教育', 'app', '1.3.3', 390, 'LearnLab', 4.5, 23800, ['kav-ui-kit', 'kav-audio-engine'], [], ['打字', '速度', '課程'], 'os2-typing-tutor', false, '中英文打字課程、WPM 統計與錯誤分析。'),
    pkg('os2-astro-guide', '星空指南', '🔭', '教育', 'app', '1.6.0', 1120, 'SkyWorks', 4.8, 19600, ['kav-ui-kit', 'kav-chart-lib'], [], ['天文', '星座', '星圖'], 'os2-astro-guide', false, '星座辨識、行星位置示意與觀星日曆。'),
    pkg('data-tw-history', '台灣史資料包', '🏝️', '教育', 'data', '1.4.0', 780, 'LearnLab', 4.6, 15400, [], [], ['資料', '台灣', '歷史'], null, false, '台灣歷史年表與地名沿革資料集（教學示意，非官方資料）。'),
    pkg('template-study', '學習範本包', '🎒', '教育', 'template', '1.1.0', 350, 'LearnLab', 4.3, 11800, [], [], ['範本', '筆記', '讀書計畫'], null, false, '康乃爾筆記、讀書計畫與專題報告範本 6 份。'),
    pkg('font-kai', '楷書字型包', '🖋️', '教育', 'font', '1.2.0', 2400, 'TypeFoundry', 4.5, 14100, [], ['font-noto-extra'], ['字型', '楷書', '書法'], null, false, '楷書與仿宋字型設定檔，附筆順練習樣張（示意字型包）。')
  ];

  var catalogById = {};
  CATALOG.forEach(function (p) { catalogById[p.id] = p; });

  function getPackage(id, catalog) {
    if (catalog) {
      for (var i = 0; i < catalog.length; i++) if (catalog[i].id === id) return catalog[i];
      return null;
    }
    return catalogById[id] || null;
  }
  function listPackages() { return CATALOG.slice(); }
  function catalogCategories() {
    var counts = {};
    CATALOG.forEach(function (p) { counts[p.category] = (counts[p.category] || 0) + 1; });
    return CATEGORIES.filter(function (c) { return counts[c]; })
      .map(function (c) { return { name: c, count: counts[c] }; });
  }
  function catalogTags() {
    var counts = {};
    CATALOG.forEach(function (p) {
      p.tags.forEach(function (t) { counts[t] = (counts[t] || 0) + 1; });
    });
    return keysOf(counts).sort(function (a, b) { return counts[b] - counts[a]; })
      .map(function (t) { return { name: t, count: counts[t] }; });
  }
  function catalogStats() {
    var totalKB = 0, downloads = 0, ratingSum = 0;
    var byKind = {}, byCategory = {};
    CATALOG.forEach(function (p) {
      totalKB += p.sizeKB; downloads += p.downloads; ratingSum += p.rating;
      byKind[p.kind] = (byKind[p.kind] || 0) + 1;
      byCategory[p.category] = (byCategory[p.category] || 0) + 1;
    });
    return {
      count: CATALOG.length, totalKB: totalKB, downloads: downloads,
      avgRating: CATALOG.length ? ratingSum / CATALOG.length : 0,
      byKind: byKind, byCategory: byCategory
    };
  }
  function popularityScore(p) {
    return Math.log10((p.downloads || 0) + 10) * 20 + (p.rating || 0) * 12 -
      Math.min(10, (p.sizeKB || 0) / 800);
  }
  var SORTS = {
    popularity: { label: '熱門程度', fn: function (a, b) { return popularityScore(b) - popularityScore(a); } },
    rating: { label: '評分最高', fn: function (a, b) { return b.rating - a.rating || b.downloads - a.downloads; } },
    downloads: { label: '下載最多', fn: function (a, b) { return b.downloads - a.downloads; } },
    sizeAsc: { label: '容量最小', fn: function (a, b) { return a.sizeKB - b.sizeKB; } },
    sizeDesc: { label: '容量最大', fn: function (a, b) { return b.sizeKB - a.sizeKB; } },
    name: { label: '名稱', fn: function (a, b) { return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0); } },
    updated: { label: '最近更新', fn: function (a, b) { return a.updatedDays - b.updatedDays; } }
  };
  function searchPackages(opts) {
    opts = opts || {};
    var q = String(opts.query || '').trim().toLowerCase();
    var out = CATALOG.filter(function (p) {
      if (opts.category && opts.category !== '全部' && p.category !== opts.category) return false;
      if (opts.kind && p.kind !== opts.kind) return false;
      if (opts.tag && p.tags.indexOf(opts.tag) < 0) return false;
      if (opts.minRating && p.rating < opts.minRating) return false;
      if (opts.maxSizeKB && p.sizeKB > opts.maxSizeKB) return false;
      if (opts.featuredOnly && !p.featured) return false;
      if (opts.installedOnly && !isInstalled(p.id)) return false;
      if (opts.notInstalledOnly && isInstalled(p.id)) return false;
      if (q) {
        var hay = (p.id + ' ' + p.name + ' ' + p.author + ' ' + p.category + ' ' +
          p.description + ' ' + p.tags.join(' ')).toLowerCase();
        var terms = q.split(/\s+/);
        for (var i = 0; i < terms.length; i++) if (hay.indexOf(terms[i]) < 0) return false;
      }
      return true;
    });
    var sort = SORTS[opts.sort] || SORTS.popularity;
    out.sort(sort.fn);
    if (opts.limit) out = out.slice(0, opts.limit);
    return out;
  }
  function featuredPackages(limit) {
    var out = CATALOG.filter(function (p) { return p.featured; });
    out.sort(SORTS.popularity.fn);
    return limit ? out.slice(0, limit) : out;
  }
  function similarPackages(id, limit) {
    var base = getPackage(id);
    if (!base) return [];
    var scored = CATALOG.filter(function (p) { return p.id !== id; }).map(function (p) {
      var score = 0;
      if (p.category === base.category) score += 3;
      if (p.kind === base.kind) score += 2;
      if (p.author === base.author) score += 1;
      p.tags.forEach(function (t) { if (base.tags.indexOf(t) >= 0) score += 2; });
      score += p.rating / 5;
      return { pkg: p, score: score };
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    return scored.slice(0, limit || 4).map(function (s) { return s.pkg; });
  }
  function recommendations(limit) {
    var installed = installedList();
    var catWeight = {}, tagWeight = {}, authors = {};
    installed.forEach(function (entry) {
      var p = getPackage(entry.id);
      if (!p) return;
      catWeight[p.category] = (catWeight[p.category] || 0) + 2;
      authors[p.author] = (authors[p.author] || 0) + 1;
      p.tags.forEach(function (t) { tagWeight[t] = (tagWeight[t] || 0) + 1; });
    });
    var scored = CATALOG.filter(function (p) { return !isInstalled(p.id); }).map(function (p) {
      var score = popularityScore(p) / 10;
      score += (catWeight[p.category] || 0) * 3;
      score += (authors[p.author] || 0) * 1.5;
      p.tags.forEach(function (t) { score += (tagWeight[t] || 0) * 1.2; });
      if (p.featured) score += 2;
      var reasons = [];
      if (catWeight[p.category]) reasons.push('你常安裝「' + p.category + '」類');
      if (authors[p.author]) reasons.push('來自你已安裝的作者 ' + p.author);
      if (p.featured) reasons.push('編輯精選');
      if (!reasons.length) reasons.push('熱門推薦');
      return { pkg: p, score: score, reason: reasons[0] };
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    return scored.slice(0, limit || 6);
  }

  /* Deterministic changelog + reviews (示意內容，依版本種子產生). */
  var CHANGE_POOL = [
    '修正已知問題並提升穩定性', '改善啟動速度與記憶體用量', '新增鍵盤快捷鍵支援',
    '介面細節調整，支援深色模式', '強化資料備份與還原流程', '新增匯出／匯入功能',
    '修正特定情況下畫面閃爍的問題', '效能最佳化：大型資料載入更快', '新增搜尋與篩選選項',
    '更新內建資料集至最新版', '改善無障礙支援與字體縮放', '修正同步衝突處理邏輯',
    '新增統計圖表與報表', '修補安全性問題，建議所有使用者更新'
  ];
  function changelogFor(idOrPkg, count) {
    var p = typeof idOrPkg === 'string' ? getPackage(idOrPkg) : idOrPkg;
    if (!p) return [];
    var rand = rng('changelog:' + p.id);
    var version = p.version;
    var entries = [];
    var n = count || 4;
    for (var i = 0; i < n; i++) {
      var notes = [];
      var noteCount = 2 + Math.floor(rand() * 3);
      var used = {};
      while (notes.length < noteCount) {
        var note = pick(rand, CHANGE_POOL);
        if (used[note]) continue;
        used[note] = true;
        notes.push(note);
      }
      entries.push({
        version: version,
        daysAgo: p.updatedDays + i * (14 + Math.floor(rand() * 30)),
        notes: notes
      });
      var pv = parseVersion(version);
      if (pv.patch > 0) version = pv.major + '.' + pv.minor + '.' + (pv.patch - 1);
      else if (pv.minor > 0) version = pv.major + '.' + (pv.minor - 1) + '.' + (2 + Math.floor(rand() * 5));
      else if (pv.major > 1) version = (pv.major - 1) + '.' + Math.floor(rand() * 6) + '.' + Math.floor(rand() * 6);
      else break;
    }
    return entries;
  }
  var REVIEW_NAMES = ['小明', '阿哲', '小芬', '志豪', '怡君', '建宏', '美玲', '俊傑', '雅婷', '家豪', '淑芬', '宗翰'];
  var REVIEW_TEXTS = [
    '介面乾淨，功能比預期完整，推薦。', '安裝很快，更新後更穩定了。',
    '希望能再多一點自訂選項，整體不錯。', '每天都在用，已經是必備工具。',
    '第一次開啟有點慢，之後就很順。', '說明文件寫得很清楚，上手容易。',
    '和同類軟體比起來輕量很多。', '小缺點是設定藏得有點深，但功能很強。',
    '更新頻率穩定，作者很用心。', '在 WhiskyBoss OS 上跑起來非常流暢。'
  ];
  function reviewsFor(idOrPkg, count) {
    var p = typeof idOrPkg === 'string' ? getPackage(idOrPkg) : idOrPkg;
    if (!p) return [];
    var rand = rng('reviews:' + p.id);
    var out = [];
    var n = count || 3;
    for (var i = 0; i < n; i++) {
      var rating = clamp(Math.round(p.rating + (rand() * 2 - 1)), 1, 5);
      out.push({
        author: pick(rand, REVIEW_NAMES),
        rating: rating,
        daysAgo: 1 + Math.floor(rand() * 90),
        text: pick(rand, REVIEW_TEXTS)
      });
    }
    return out;
  }
  function screenshotPalettes(p) {
    var rand = rng('shots:' + p.id);
    var out = [];
    for (var i = 0; i < 3; i++) {
      var hue = Math.floor(rand() * 360);
      out.push({
        from: 'hsl(' + hue + ',70%,55%)',
        to: 'hsl(' + ((hue + 60 + Math.floor(rand() * 80)) % 360) + ',75%,35%)',
        label: ['主畫面', '功能展示', '設定頁'][i]
      });
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Installed state + transaction log + snapshot                        */
  /* ------------------------------------------------------------------ */

  var STORE_KEY = 'os2:packages';
  var LOG_KEY = 'os2:packages:log';
  var SNAPSHOT_KEY = 'os2:packages:snapshot';
  var APPS_ROOT = '/home/user/Apps';
  var QUOTA_KB = 512 * 1024;
  var memoryInstalled = null;
  var memoryLog = null;
  var memorySnapshot = null;
  var dynamicApps = {}; /* appId -> packageId, for launchers we registered */
  var dynamicAppOpen = {}; /* appId -> our open fn, to spot later replacement */

  function normalizeInstalled(raw) {
    var out = {};
    if (!isObj(raw)) return out;
    keysOf(raw).forEach(function (id) {
      var e = raw[id];
      if (!slugOk(id) || !isObj(e)) return;
      out[id] = {
        version: coerceVersion(e.version) || '0.0.0',
        installedAt: Number(e.installedAt) || 0,
        updatedAt: Number(e.updatedAt) || Number(e.installedAt) || 0,
        lastUsedAt: Number(e.lastUsedAt) || Number(e.installedAt) || 0,
        files: Array.isArray(e.files) ? e.files.filter(function (f) { return typeof f === 'string'; }) : [],
        sizeKB: Number(e.sizeKB) || (getPackage(id) ? getPackage(id).sizeKB : 0),
        auto: !!e.auto
      };
    });
    return out;
  }
  function loadInstalled() {
    var raw = sGet(STORE_KEY, null);
    if (raw !== null && raw !== undefined) {
      memoryInstalled = normalizeInstalled(raw);
      return clone(memoryInstalled);
    }
    if (!memoryInstalled) memoryInstalled = {};
    return clone(memoryInstalled);
  }
  function saveInstalled(state) {
    memoryInstalled = normalizeInstalled(state);
    sSet(STORE_KEY, memoryInstalled);
    return clone(memoryInstalled);
  }
  function isInstalled(id) { return has(loadInstalled(), id); }
  function installedEntry(id) { return loadInstalled()[id] || null; }
  function installedVersion(id) {
    var e = installedEntry(id);
    return e ? e.version : null;
  }
  function installedList() {
    var state = loadInstalled();
    return keysOf(state).sort().map(function (id) {
      var p = getPackage(id);
      var e = state[id];
      return {
        id: id, pkg: p, name: p ? p.name : id, icon: p ? p.icon : '📦',
        category: p ? p.category : '系統', kind: p ? p.kind : 'app',
        version: e.version, installedAt: e.installedAt, updatedAt: e.updatedAt,
        lastUsedAt: e.lastUsedAt, files: e.files.slice(),
        sizeKB: e.sizeKB || (p ? p.sizeKB : 0), auto: e.auto
      };
    });
  }
  function touchPackage(id, now) {
    var state = loadInstalled();
    if (!state[id]) return false;
    state[id].lastUsedAt = now || Date.now();
    saveInstalled(state);
    return true;
  }
  function loadLog() {
    var raw = sGet(LOG_KEY, null);
    if (Array.isArray(raw)) { memoryLog = raw; return clone(raw); }
    if (!memoryLog) memoryLog = [];
    return clone(memoryLog);
  }
  function appendLog(type, detail, now) {
    var log = loadLog();
    log.push({ at: now || Date.now(), type: type, detail: detail || {} });
    if (log.length > 200) log = log.slice(log.length - 200);
    memoryLog = log;
    sSet(LOG_KEY, log);
    emit('os2:packages:log', { type: type, detail: detail });
    return log[log.length - 1];
  }
  function clearLog() {
    memoryLog = [];
    sRemove(LOG_KEY);
    sSet(LOG_KEY, []);
  }
  function takeSnapshot(label, now) {
    var snap = { at: now || Date.now(), label: label || '操作前快照', state: loadInstalled() };
    memorySnapshot = snap;
    sSet(SNAPSHOT_KEY, snap);
    return clone(snap);
  }
  function loadSnapshot() {
    var raw = sGet(SNAPSHOT_KEY, null);
    if (isObj(raw) && isObj(raw.state)) { memorySnapshot = raw; return clone(raw); }
    return memorySnapshot ? clone(memorySnapshot) : null;
  }

  /* ------------------------------------------------------------------ */
  /* Dependency resolver                                                 */
  /* ------------------------------------------------------------------ */

  function catalogMap(catalog) {
    if (!catalog) return catalogById;
    var map = {};
    catalog.forEach(function (p) { map[p.id] = p; });
    return map;
  }
  function resolveInstall(ids, opts) {
    opts = opts || {};
    var map = catalogMap(opts.catalog);
    var installed = opts.installed || loadInstalled();
    var wanted = uniq(Array.isArray(ids) ? ids : [ids]);
    var order = [];
    var visited = {};   /* id -> 'visiting' | 'done' */
    var stack = [];
    var missing = [];
    var cycles = [];
    var alreadyInstalled = [];
    var errors = [];

    function visit(id, requiredBy) {
      var p = map[id];
      if (!p) {
        missing.push({ id: id, requiredBy: requiredBy || null });
        return;
      }
      if (visited[id] === 'done') return;
      if (visited[id] === 'visiting') {
        var idx = stack.indexOf(id);
        cycles.push(stack.slice(idx).concat([id]));
        return;
      }
      visited[id] = 'visiting';
      stack.push(id);
      (p.deps || []).forEach(function (dep) { visit(dep, id); });
      stack.pop();
      visited[id] = 'done';
      if (has(installed, id) && !opts.reinstall) {
        alreadyInstalled.push(id);
      } else {
        order.push(id);
      }
    }
    wanted.forEach(function (id) {
      if (!map[id]) errors.push('找不到套件：' + id);
      else visit(id, null);
    });

    /* Conflicts: within the plan, and against already-installed packages. */
    var conflicts = [];
    var inPlan = {};
    order.concat(alreadyInstalled).forEach(function (id) { inPlan[id] = true; });
    var seenPair = {};
    function noteConflict(a, b, where) {
      var key = [a, b].sort().join('|') + '|' + where;
      if (seenPair[key]) return;
      seenPair[key] = true;
      conflicts.push({ a: a, b: b, where: where });
    }
    keysOf(inPlan).forEach(function (id) {
      var p = map[id];
      if (!p) return;
      (p.conflicts || []).forEach(function (other) {
        if (inPlan[other]) noteConflict(id, other, 'plan');
        else if (has(installed, other) && !opts.reinstall) noteConflict(id, other, 'installed');
      });
    });
    keysOf(installed).forEach(function (id) {
      var p = map[id];
      if (!p || inPlan[id]) return;
      (p.conflicts || []).forEach(function (other) {
        if (inPlan[other] && order.indexOf(other) >= 0) noteConflict(id, other, 'installed');
      });
    });

    var totalSizeKB = 0;
    order.forEach(function (id) { totalSizeKB += map[id].sizeKB || 0; });
    var ok = !errors.length && !missing.length && !cycles.length &&
      (opts.allowConflicts || !conflicts.length);
    return {
      ok: ok, requested: wanted, order: order,
      alreadyInstalled: uniq(alreadyInstalled),
      missing: missing, cycles: cycles, conflicts: conflicts,
      errors: errors, totalSizeKB: totalSizeKB,
      downloadKB: Math.round(totalSizeKB * 0.82)
    };
  }
  function dependentsOf(id, opts) {
    opts = opts || {};
    var map = catalogMap(opts.catalog);
    var installed = opts.installed || loadInstalled();
    var scope = opts.installedOnly === false ? keysOf(map) : keysOf(installed);
    var direct = [];
    scope.forEach(function (other) {
      if (other === id) return;
      var p = map[other];
      if (p && (p.deps || []).indexOf(id) >= 0) direct.push(other);
    });
    return direct.sort();
  }
  function transitiveDependents(id, opts) {
    var seen = {}, out = [];
    var queue = dependentsOf(id, opts);
    while (queue.length) {
      var cur = queue.shift();
      if (seen[cur]) continue;
      seen[cur] = true;
      out.push(cur);
      dependentsOf(cur, opts).forEach(function (d) { if (!seen[d]) queue.push(d); });
    }
    return out.sort();
  }
  function dependenciesOf(id, opts) {
    opts = opts || {};
    var map = catalogMap(opts.catalog);
    var seen = {}, out = [];
    function walk(cur, depth) {
      var p = map[cur];
      if (!p) return;
      (p.deps || []).forEach(function (dep) {
        if (seen[dep]) return;
        seen[dep] = true;
        out.push({ id: dep, depth: depth, direct: depth === 1 });
        walk(dep, depth + 1);
      });
    }
    walk(id, 1);
    return out;
  }
  function uninstallPlan(id, opts) {
    opts = opts || {};
    var installed = opts.installed || loadInstalled();
    var p = getPackage(id, opts.catalog);
    if (!p) return { ok: false, errors: ['找不到套件：' + id], dependents: [], order: [] };
    if (!has(installed, id)) {
      return { ok: false, errors: ['套件尚未安裝：' + id], dependents: [], order: [], notInstalled: true };
    }
    var dependents = transitiveDependents(id, opts);
    var direct = dependentsOf(id, opts);
    var order = dependents.slice().reverse().concat([id]);
    var freedKB = 0;
    var files = [];
    order.forEach(function (oid) {
      var e = installed[oid];
      if (e) {
        freedKB += e.sizeKB || 0;
        files = files.concat(e.files || []);
      }
    });
    return {
      ok: true, id: id, dependents: dependents, directDependents: direct,
      order: order, freedKB: freedKB, files: files,
      warnings: dependents.length
        ? ['有 ' + dependents.length + ' 個已安裝套件依賴「' + p.name + '」：' +
           dependents.map(function (d) {
             var dp = getPackage(d, opts.catalog);
             return dp ? dp.name : d;
           }).join('、')]
        : []
    };
  }
  function dependencyTree(id, opts) {
    opts = opts || {};
    var map = catalogMap(opts.catalog);
    var installed = opts.installed || loadInstalled();
    function node(cur, seen) {
      var p = map[cur];
      if (!p) return { id: cur, name: cur, missing: true, children: [] };
      var entry = {
        id: cur, name: p.name, icon: p.icon, version: p.version,
        installed: has(installed, cur),
        installedVersion: installed[cur] ? installed[cur].version : null,
        cycle: !!seen[cur], children: []
      };
      if (seen[cur]) return entry;
      var next = clone(seen);
      next[cur] = true;
      entry.children = (p.deps || []).map(function (dep) { return node(dep, next); });
      return entry;
    }
    return node(id, {});
  }
  function renderTreeText(tree) {
    var lines = [];
    function walk(node, prefix, isLast, isRoot) {
      var mark = node.missing ? ' ✗缺少' : (node.cycle ? ' ↻循環' :
        (node.installed ? ' ✓' + (node.installedVersion || '') : ' ·未安裝'));
      var label = (node.icon ? node.icon + ' ' : '') + node.name +
        ' (' + node.id + (node.version ? '@' + node.version : '') + ')' + mark;
      lines.push(isRoot ? label : prefix + (isLast ? '└─ ' : '├─ ') + label);
      var childPrefix = isRoot ? '' : prefix + (isLast ? '   ' : '│  ');
      (node.children || []).forEach(function (child, i) {
        walk(child, childPrefix, i === node.children.length - 1, false);
      });
    }
    walk(tree, '', true, true);
    return lines.join('\n');
  }
  function reverseTreeText(id, opts) {
    opts = opts || {};
    var map = catalogMap(opts.catalog);
    var lines = [];
    function walk(cur, prefix, isLast, isRoot, seen) {
      var p = map[cur];
      var label = (p ? p.icon + ' ' + p.name : cur) + ' (' + cur + ')' +
        (seen[cur] ? ' ↻' : '');
      lines.push(isRoot ? label : prefix + (isLast ? '└─ ' : '├─ ') + label);
      if (seen[cur]) return;
      var next = clone(seen); next[cur] = true;
      var deps = dependentsOf(cur, opts);
      var childPrefix = isRoot ? '' : prefix + (isLast ? '   ' : '│  ');
      deps.forEach(function (d, i) { walk(d, childPrefix, i === deps.length - 1, false, next); });
    }
    walk(id, '', true, true, {});
    return lines.join('\n');
  }
  function validateCatalog(catalog) {
    var list = catalog || CATALOG;
    var map = catalogMap(list);
    var problems = [];
    var seen = {};
    list.forEach(function (p) {
      if (!slugOk(p.id)) problems.push('不合法 id：' + p.id);
      if (seen[p.id]) problems.push('重複 id：' + p.id);
      seen[p.id] = true;
      if (!isValidVersion(p.version)) problems.push(p.id + ' 版本不合法：' + p.version);
      if (CATEGORIES.indexOf(p.category) < 0) problems.push(p.id + ' 分類未知：' + p.category);
      if (!KIND_LABELS[p.kind]) problems.push(p.id + ' 類型未知：' + p.kind);
      if (!(p.sizeKB > 0)) problems.push(p.id + ' 容量必須為正數');
      if (p.rating < 0 || p.rating > 5) problems.push(p.id + ' 評分超出範圍');
      (p.deps || []).forEach(function (d) {
        if (!map[d]) problems.push(p.id + ' 依賴不存在的套件：' + d);
        if (d === p.id) problems.push(p.id + ' 依賴自己');
      });
      (p.conflicts || []).forEach(function (c) {
        if (!map[c]) problems.push(p.id + ' 衝突對象不存在：' + c);
        else if ((map[c].conflicts || []).indexOf(p.id) < 0) {
          problems.push('衝突未雙向宣告：' + p.id + ' / ' + c);
        }
      });
    });
    var plan = resolveInstall(list.map(function (p) { return p.id; }),
      { catalog: list, installed: {}, allowConflicts: true });
    plan.cycles.forEach(function (c) { problems.push('依賴循環：' + c.join(' → ')); });
    return { ok: problems.length === 0, problems: problems, count: list.length };
  }

  /* ------------------------------------------------------------------ */
  /* Payload generation: files written into /home/user/Apps/<id>/        */
  /* ------------------------------------------------------------------ */

  function packageDir(id) { return APPS_ROOT + '/' + id; }
  function manifestFor(p, version) {
    return {
      format: 'kavalan-package/1', id: p.id, name: p.name, icon: p.icon,
      version: version || p.version, category: p.category, kind: p.kind,
      author: p.author, license: p.license, sizeKB: p.sizeKB,
      appId: p.appId, deps: p.deps.slice(), conflicts: p.conflicts.slice(),
      tags: p.tags.slice(), description: p.description
    };
  }
  function readmeFor(p, version) {
    var lines = [
      '# ' + p.icon + ' ' + p.name, '',
      p.description, '',
      '- 套件 ID：`' + p.id + '`',
      '- 版本：' + (version || p.version),
      '- 分類：' + p.category + '／' + (KIND_LABELS[p.kind] || p.kind),
      '- 作者：' + p.author,
      '- 授權：' + p.license,
      '- 容量：' + fmtKB(p.sizeKB) + '（示意）',
      '- 標籤：' + p.tags.join('、'), ''
    ];
    if (p.deps.length) {
      lines.push('## 依賴套件', '');
      p.deps.forEach(function (d) {
        var dp = getPackage(d);
        lines.push('- ' + (dp ? dp.name : d) + ' (`' + d + '`)');
      });
      lines.push('');
    }
    if (p.conflicts.length) {
      lines.push('## 衝突套件', '');
      p.conflicts.forEach(function (c) {
        var cp = getPackage(c);
        lines.push('- ' + (cp ? cp.name : c) + ' (`' + c + '`)');
      });
      lines.push('');
    }
    lines.push('## 更新紀錄', '');
    changelogFor(p, 3).forEach(function (entry) {
      lines.push('### ' + entry.version + '（' + entry.daysAgo + ' 天前）', '');
      entry.notes.forEach(function (n) { lines.push('- ' + n); });
      lines.push('');
    });
    lines.push('---', '由 WhiskyBoss 應用程式商店安裝（示意套件）。');
    return lines.join('\n') + '\n';
  }
  var WALLPAPER_SCENES = ['晨霧山巒', '湖畔倒影', '城市霓虹', '海岸日落', '星空銀河', '幾何律動', '森林光影', '沙漠曲線', '雪原極光', '雨後街道'];
  function wallpaperPayload(p) {
    var rand = rng('wallpaper:' + p.id);
    var items = [];
    var count = 6 + Math.floor(rand() * 5);
    for (var i = 0; i < count; i++) {
      var hue = Math.floor(rand() * 360);
      items.push({
        name: WALLPAPER_SCENES[i % WALLPAPER_SCENES.length] + ' ' + (i + 1),
        gradient: ['hsl(' + hue + ',65%,55%)',
          'hsl(' + ((hue + 50) % 360) + ',70%,38%)',
          'hsl(' + ((hue + 110) % 360) + ',60%,22%)'],
        angle: Math.floor(rand() * 360)
      });
    }
    return { type: 'wallpaper-pack', package: p.id, wallpapers: items };
  }
  function fontPayload(p) {
    var families = {
      'font-noto-extra': ['Noto Sans TC', 'Noto Serif TC'],
      'font-display': ['WhiskyBoss Display', 'WhiskyBoss Poster'],
      'font-kai': ['DFKai-SB', 'WhiskyBoss Kai']
    }[p.id] || ['WhiskyBoss Sans'];
    return {
      type: 'font-pack', package: p.id,
      fonts: families.map(function (name, i) {
        return {
          family: name, weights: [300, 400, 500, 700, 900],
          specimen: '永和九年歲在癸丑，暮春之初，會於會稽山陰之蘭亭。',
          latinSpecimen: 'The quick brown fox jumps over the lazy dog 0123456789',
          note: i === 0 ? '主要字體（示意設定檔，非實際字型檔）' : '輔助字體（示意設定檔）'
        };
      })
    };
  }
  var SOUND_NAMES = {
    'sound-arcade': ['跳躍', '金幣', '爆炸', '升級', '受傷', '通關', '選單移動', '確認'],
    'sound-lofi': ['黑膠雜訊', '窗外雨聲', '咖啡館', '壁爐', '海浪', '夜晚蟲鳴', '鍵盤聲', '風鈴'],
    'sound-nature': ['溪流', '鳥鳴清晨', '雷雨', '海浪拍岸', '森林風聲', '瀑布', '蟬鳴', '雪地腳步']
  };
  function soundPayload(p) {
    var rand = rng('sound:' + p.id);
    var names = SOUND_NAMES[p.id] || ['預設音效 A', '預設音效 B', '預設音效 C', '預設音效 D'];
    var waves = ['sine', 'triangle', 'square', 'sawtooth'];
    return {
      type: 'sound-pack', package: p.id,
      presets: names.map(function (name) {
        return {
          name: name,
          wave: pick(rand, waves),
          freq: Math.round(160 + rand() * 720),
          durationMs: Math.round(180 + rand() * 1400),
          sweepTo: Math.round(120 + rand() * 900),
          gain: Math.round((0.08 + rand() * 0.2) * 100) / 100
        };
      })
    };
  }
  var TEMPLATE_BODIES = {
    'template-office': [
      ['會議記錄', '# 會議記錄\n\n日期：\n與會者：\n\n## 議題\n\n## 決議\n\n## 待辦事項\n- [ ] \n'],
      ['專案提案', '# 專案提案\n\n## 背景\n\n## 目標\n\n## 時程\n\n## 預算\n'],
      ['每週工作報告', '# 週報\n\n## 本週完成\n\n## 下週計畫\n\n## 需要協助\n'],
      ['請假申請', '# 請假申請\n\n姓名：\n假別：\n期間：\n事由：\n']
    ],
    'template-web': [
      ['登入頁', '<!DOCTYPE html>\n<html lang="zh-Hant"><head><meta charset="utf-8">\n<title>登入</title></head><body>\n<form><label>帳號 <input name="user"></label>\n<label>密碼 <input type="password" name="pass"></label>\n<button>登入</button></form>\n</body></html>\n'],
      ['儀表板', '<!DOCTYPE html>\n<html lang="zh-Hant"><head><meta charset="utf-8">\n<title>儀表板</title></head><body>\n<header>儀表板</header><main><!-- 圖表區 --></main>\n</body></html>\n'],
      ['部落格文章', '<!DOCTYPE html>\n<html lang="zh-Hant"><head><meta charset="utf-8">\n<title>文章</title></head><body>\n<article><h1>標題</h1><p>內文…</p></article>\n</body></html>\n']
    ],
    'template-study': [
      ['康乃爾筆記', '# 康乃爾筆記\n\n| 線索欄 | 筆記欄 |\n|---|---|\n|  |  |\n\n## 摘要\n'],
      ['讀書計畫', '# 讀書計畫\n\n## 目標\n\n## 每週安排\n- 週一：\n- 週三：\n- 週五：\n'],
      ['專題報告', '# 專題報告\n\n## 摘要\n\n## 研究方法\n\n## 結果\n\n## 結論\n']
    ]
  };
  function templatePayload(p) {
    var bodies = TEMPLATE_BODIES[p.id] || [['空白範本', '# 範本\n\n在此填寫內容。\n']];
    return bodies.map(function (pair) {
      var ext = pair[1].indexOf('<!DOCTYPE') === 0 ? '.html' : '.md';
      return { name: pair[0], file: 'templates/' + pair[0] + ext, content: pair[1] };
    });
  }
  var DATA_ROWS = {
    'data-dev-cheatsheet': [
      ['Git', 'git status', '查看工作區狀態'], ['Git', 'git log --oneline', '精簡提交歷史'],
      ['Git', 'git stash', '暫存未提交變更'], ['HTTP', '200 OK', '請求成功'],
      ['HTTP', '404 Not Found', '找不到資源'], ['HTTP', '500', '伺服器內部錯誤'],
      ['快捷鍵', 'Ctrl+Shift+P', '命令面板'], ['快捷鍵', 'Alt+Tab', '切換視窗']
    ],
    'data-tw-history': [
      ['1624', '荷蘭人建熱蘭遮城', '台南安平'], ['1661', '鄭成功來台', '台南'],
      ['1683', '清廷設台灣府', '隸屬福建省'], ['1885', '台灣建省', '劉銘傳首任巡撫'],
      ['1895', '馬關條約割台', '日本統治開始'], ['1945', '台灣光復', '中華民國接收'],
      ['1987', '解除戒嚴', '民主化進程'], ['1996', '首次總統直選', '李登輝當選']
    ]
  };
  function dataPayload(p) {
    var rows = DATA_ROWS[p.id] || [['分類', '項目', '說明']];
    return {
      type: 'data-pack', package: p.id,
      columns: p.id === 'data-tw-history' ? ['年份', '事件', '備註'] : ['分類', '項目', '說明'],
      rows: rows,
      note: '教學示意資料集，非官方資料。'
    };
  }
  function filesForPackage(p, version) {
    var dir = packageDir(p.id);
    var files = [
      { path: dir + '/manifest.json', content: JSON.stringify(manifestFor(p, version), null, 2) + '\n' },
      { path: dir + '/README.md', content: readmeFor(p, version) },
      {
        path: dir + '/data.json',
        content: JSON.stringify({
          package: p.id, version: version || p.version,
          rating: p.rating, downloads: p.downloads,
          changelog: changelogFor(p, 3)
        }, null, 2) + '\n'
      }
    ];
    if (p.kind === 'wallpaper' || p.kind === 'theme') {
      files.push({ path: dir + '/' + p.id + '.wallpaper.json',
        content: JSON.stringify(wallpaperPayload(p), null, 2) + '\n' });
    } else if (p.kind === 'font') {
      files.push({ path: dir + '/' + p.id + '.font.json',
        content: JSON.stringify(fontPayload(p), null, 2) + '\n' });
    } else if (p.kind === 'sound') {
      files.push({ path: dir + '/' + p.id + '.sound.json',
        content: JSON.stringify(soundPayload(p), null, 2) + '\n' });
    } else if (p.kind === 'template') {
      templatePayload(p).forEach(function (t) {
        files.push({ path: dir + '/' + t.file, content: t.content });
      });
    } else if (p.kind === 'data') {
      files.push({ path: dir + '/' + p.id + '.dataset.json',
        content: JSON.stringify(dataPayload(p), null, 2) + '\n' });
    } else if (p.kind === 'app') {
      files.push({ path: dir + '/' + p.id + '.app.json',
        content: JSON.stringify({
          type: 'app-entry', package: p.id, appId: p.appId,
          name: p.name, icon: p.icon, version: version || p.version,
          entry: '由 WhiskyBoss OS 應用程式註冊表啟動（示意）'
        }, null, 2) + '\n' });
      files.push({ path: dir + '/help.md',
        content: '# ' + p.name + ' 使用說明\n\n' + p.description +
          '\n\n## 快速開始\n\n1. 從開始選單或應用程式商店開啟「' + p.name + '」。\n' +
          '2. 資料會保存在虛擬檔案系統中。\n3. 可在套件管理員中更新或移除本套件。\n' });
    } else if (p.kind === 'library') {
      files.push({ path: dir + '/' + p.id + '.lib.json',
        content: JSON.stringify({
          type: 'library', package: p.id, version: version || p.version,
          exports: p.tags.map(function (t) { return 'kav.' + t; }),
          note: '函式庫套件，供其他應用依賴使用（示意）。'
        }, null, 2) + '\n' });
    }
    return files;
  }
  function writePackageFiles(p, version) {
    var files = filesForPackage(p, version);
    var written = [];
    var failed = [];
    ensureDir(APPS_ROOT);
    ensureDir(packageDir(p.id));
    files.forEach(function (f) {
      var parent = f.path.slice(0, f.path.lastIndexOf('/'));
      ensureDir(parent);
      if (fsWrite(f.path, f.content)) written.push(f.path);
      else failed.push(f.path);
    });
    return { files: written, failed: failed };
  }
  function removePackageFiles(id, entry) {
    var removed = [];
    var files = (entry && entry.files) || [];
    files.forEach(function (path) { if (fsRemoveFile(path)) removed.push(path); });
    fsRemoveTree(packageDir(id));
    return removed;
  }

  /* ------------------------------------------------------------------ */
  /* Dynamic launcher registration for content packs / missing apps      */
  /* ------------------------------------------------------------------ */

  function launcherAppId(p) {
    if (p.kind === 'app' || p.kind === 'library') return p.appId || null;
    return 'os2-pkg-' + p.id;
  }
  function registerLauncher(p) {
    if (!KOS.registerApp) return null;
    var appId = launcherAppId(p);
    if (!appId) return null;
    var existing = KOS.apps && KOS.apps[appId];
    if (existing && dynamicApps[appId] === p.id &&
        existing.open !== dynamicAppOpen[appId]) {
      /* A sibling module registered the real app over our placeholder. */
      delete dynamicApps[appId];
      delete dynamicAppOpen[appId];
      return null;
    }
    if (existing && !dynamicApps[appId]) return null; /* real app already there */
    if (existing && dynamicApps[appId] === p.id) return appId;
    var openFn = function (args, win) { openPackViewer(p.id, win); };
    try {
      KOS.registerApp({
        id: appId, name: p.name, icon: p.icon, category: p.category,
        width: 640, height: 520, single: true, open: openFn
      });
      dynamicApps[appId] = p.id;
      dynamicAppOpen[appId] = openFn;
      return appId;
    } catch (e) { return null; }
  }
  function unregisterLauncher(p) {
    var appId = launcherAppId(p);
    if (!appId || dynamicApps[appId] !== p.id) return false;
    var existing = KOS.apps && KOS.apps[appId];
    var ours = dynamicAppOpen[appId];
    delete dynamicApps[appId];
    delete dynamicAppOpen[appId];
    if (existing && ours && existing.open !== ours) return false; /* real app took over */
    try {
      if (KOS.unregisterApp) return !!KOS.unregisterApp(appId);
      if (KOS.apps) { delete KOS.apps[appId]; return true; }
    } catch (e) { /* ignore */ }
    return false;
  }
  function restoreLaunchers() {
    var restored = [];
    installedList().forEach(function (entry) {
      if (entry.pkg && registerLauncher(entry.pkg)) restored.push(entry.id);
    });
    return restored;
  }
  function openPackageApp(id) {
    var p = getPackage(id);
    if (!p) return false;
    touchPackage(id);
    var appId = launcherAppId(p);
    if (appId && KOS.apps && KOS.apps[appId] && KOS.openApp) {
      KOS.openApp(appId, { packageId: id });
      return true;
    }
    if (registerLauncher(p) && KOS.openApp) {
      KOS.openApp(launcherAppId(p), { packageId: id });
      return true;
    }
    notify('無法開啟', '「' + p.name + '」的應用程式尚未註冊。', '⚠️');
    return false;
  }

  /* ------------------------------------------------------------------ */
  /* Install / uninstall / update transactions                           */
  /* ------------------------------------------------------------------ */

  function installOne(p, version, now, auto) {
    var written = writePackageFiles(p, version);
    var state = loadInstalled();
    var prev = state[p.id];
    state[p.id] = {
      version: version || p.version,
      installedAt: prev ? prev.installedAt : now,
      updatedAt: now,
      lastUsedAt: prev ? prev.lastUsedAt : now,
      files: written.files,
      sizeKB: p.sizeKB,
      auto: !!auto && !prev
    };
    saveInstalled(state);
    registerLauncher(p);
    return { id: p.id, version: state[p.id].version, files: written.files, failed: written.failed };
  }
  function install(idOrIds, opts) {
    opts = opts || {};
    var now = opts.now || Date.now();
    var plan = resolveInstall(idOrIds, opts);
    if (!plan.ok) {
      appendLog('install-failed', { requested: plan.requested,
        errors: plan.errors, missing: plan.missing, cycles: plan.cycles,
        conflicts: plan.conflicts }, now);
      return { ok: false, plan: plan, installed: [],
        error: plan.errors[0] ||
          (plan.cycles.length ? '依賴循環：' + plan.cycles[0].join(' → ') : '') ||
          (plan.missing.length ? '缺少依賴：' + plan.missing.map(function (m) { return m.id; }).join('、') : '') ||
          (plan.conflicts.length ? '套件衝突：' + plan.conflicts.map(function (c) { return c.a + ' × ' + c.b; }).join('、') : '安裝失敗') };
    }
    if (!plan.order.length) {
      return { ok: true, plan: plan, installed: [], alreadyInstalled: plan.alreadyInstalled,
        message: '已安裝最新版本' };
    }
    if (!opts.skipSnapshot) takeSnapshot('安裝 ' + plan.requested.join('、') + ' 前', now);
    var requested = {};
    plan.requested.forEach(function (id) { requested[id] = true; });
    var results = [];
    plan.order.forEach(function (id) {
      var p = getPackage(id, opts.catalog);
      var version = (opts.versions && opts.versions[id]) ||
        (requested[id] && opts.version) || p.version;
      results.push(installOne(p, coerceVersion(version) || p.version, now, !requested[id]));
    });
    appendLog(opts.logType || 'install',
      { requested: plan.requested, installed: plan.order, totalSizeKB: plan.totalSizeKB }, now);
    plan.order.forEach(function (id) { emit('os2:packages:installed', { id: id }); });
    emit('os2:packages:changed', { action: 'install', ids: plan.order });
    if (!opts.quiet) {
      var main = getPackage(plan.requested[0]);
      notify('安裝完成', (main ? main.name : plan.requested[0]) +
        (plan.order.length > 1 ? '（含 ' + (plan.order.length - 1) + ' 個依賴）' : '') + ' 已安裝。',
        main ? main.icon : '📦');
    }
    return { ok: true, plan: plan, installed: plan.order, results: results };
  }
  function uninstallOne(id) {
    var state = loadInstalled();
    var entry = state[id];
    var p = getPackage(id);
    if (p) unregisterLauncher(p);
    var removedFiles = removePackageFiles(id, entry);
    delete state[id];
    saveInstalled(state);
    return { id: id, removedFiles: removedFiles };
  }
  function uninstall(id, opts) {
    opts = opts || {};
    var now = opts.now || Date.now();
    var plan = uninstallPlan(id, opts);
    if (!plan.ok) return { ok: false, plan: plan, removed: [], error: plan.errors[0] };
    if (plan.dependents.length && !opts.cascade && !opts.force) {
      return { ok: false, plan: plan, removed: [], blocked: true,
        error: plan.warnings[0] + '。請先移除依賴者，或使用連帶移除。' };
    }
    if (!opts.skipSnapshot) takeSnapshot('移除 ' + id + ' 前', now);
    var order = opts.force && !opts.cascade ? [id] : plan.order;
    var results = order.map(function (oid) { return uninstallOne(oid); });
    appendLog('uninstall', { requested: id, removed: order, freedKB: plan.freedKB }, now);
    order.forEach(function (oid) { emit('os2:packages:uninstalled', { id: oid }); });
    emit('os2:packages:changed', { action: 'uninstall', ids: order });
    if (!opts.quiet) {
      var p = getPackage(id);
      notify('已移除', (p ? p.name : id) + ' 已移除，釋放 ' + fmtKB(plan.freedKB) + '（示意）。', '🗑️');
    }
    return { ok: true, plan: plan, removed: order, results: results };
  }
  function latestVersionFor(id) {
    var p = getPackage(id);
    if (!p) return null;
    var installed = installedVersion(id);
    var rand = rng('update:' + id + '@' + p.version);
    var roll = rand();
    var candidate = p.version;
    if (roll < 0.22) candidate = bumpVersion(p.version, 'minor');
    else if (roll < 0.5) candidate = bumpVersion(bumpVersion(p.version, 'patch'),
      rand() < 0.4 ? 'patch' : 'prerelease');
    if (installed && compareVersions(candidate, installed) <= 0) return installed;
    return candidate;
  }
  function checkUpdates() {
    var updates = [];
    installedList().forEach(function (entry) {
      var latest = latestVersionFor(entry.id);
      if (latest && compareVersions(latest, entry.version) > 0) {
        updates.push({
          id: entry.id, name: entry.name, icon: entry.icon,
          from: entry.version, to: latest,
          type: versionDiffType(entry.version, latest),
          sizeKB: entry.sizeKB,
          changelog: changelogFor(entry.pkg || entry.id, 1)
        });
      }
    });
    updates.sort(function (a, b) { return a.name < b.name ? -1 : 1; });
    return updates;
  }
  function updatePackage(id, opts) {
    opts = opts || {};
    var now = opts.now || Date.now();
    var entry = installedEntry(id);
    var p = getPackage(id);
    if (!p) return { ok: false, error: '找不到套件：' + id };
    if (!entry) return { ok: false, error: '套件尚未安裝：' + id };
    var latest = opts.toVersion || latestVersionFor(id);
    if (!latest || compareVersions(latest, entry.version) <= 0) {
      return { ok: true, id: id, updated: false, version: entry.version, message: '已是最新版本' };
    }
    if (!opts.skipSnapshot) takeSnapshot('更新 ' + id + ' 前', now);
    var result = installOne(p, latest, now, entry.auto);
    appendLog('update', { id: id, from: entry.version, to: latest }, now);
    emit('os2:packages:updated', { id: id, from: entry.version, to: latest });
    emit('os2:packages:changed', { action: 'update', ids: [id] });
    if (!opts.quiet) notify('更新完成', p.name + ' 已更新至 ' + latest + '。', p.icon);
    return { ok: true, id: id, updated: true, from: entry.version, to: latest, result: result };
  }
  function updateAll(opts) {
    opts = opts || {};
    var now = opts.now || Date.now();
    var updates = checkUpdates();
    if (!updates.length) return { ok: true, updated: [], message: '所有套件皆為最新版本' };
    takeSnapshot('全部更新前', now);
    var done = [];
    updates.forEach(function (u) {
      var r = updatePackage(u.id, { skipSnapshot: true, quiet: true, now: now, toVersion: u.to });
      if (r.ok && r.updated) done.push({ id: u.id, from: u.from, to: u.to });
    });
    appendLog('update-all', { updated: done }, now);
    emit('os2:packages:changed', { action: 'update-all', ids: done.map(function (d) { return d.id; }) });
    if (!opts.quiet) notify('全部更新完成', '共更新 ' + done.length + ' 個套件。', '⬆️');
    return { ok: true, updated: done };
  }
  function updateHistory(limit) {
    return loadLog().filter(function (e) {
      return e.type === 'update' || e.type === 'update-all';
    }).slice(-(limit || 20)).reverse();
  }
  function rollback(opts) {
    opts = opts || {};
    var now = opts.now || Date.now();
    var snap = loadSnapshot();
    if (!snap) return { ok: false, error: '沒有可還原的快照' };
    var before = loadInstalled();
    var target = normalizeInstalled(snap.state);
    takeSnapshot('還原「' + snap.label + '」前（可再次還原）', now);
    var removed = [], restored = [];
    keysOf(before).forEach(function (id) {
      if (!has(target, id)) {
        var p = getPackage(id);
        if (p) unregisterLauncher(p);
        removePackageFiles(id, before[id]);
        removed.push(id);
      }
    });
    saveInstalled(target);
    keysOf(target).forEach(function (id) {
      var p = getPackage(id);
      if (!p) return;
      if (!has(before, id) || before[id].version !== target[id].version) {
        var written = writePackageFiles(p, target[id].version);
        var state = loadInstalled();
        if (state[id]) { state[id].files = written.files; saveInstalled(state); }
        restored.push(id);
      }
      registerLauncher(p);
    });
    appendLog('rollback', { label: snap.label, removed: removed, restored: restored }, now);
    emit('os2:packages:changed', { action: 'rollback', ids: removed.concat(restored) });
    if (!opts.quiet) notify('已還原', '已還原至快照：' + snap.label, '↩️');
    return { ok: true, label: snap.label, removed: removed, restored: restored,
      state: loadInstalled() };
  }
  /* Chunked progress simulation for the UI; core install stays synchronous. */
  function runProgressSteps(steps, onProgress, done) {
    var i = 0;
    function tick() {
      if (i >= steps.length) { done(); return; }
      var step = steps[i++];
      if (onProgress) onProgress(Math.round(i / steps.length * 100), step.label, step);
      if (step.run) step.run();
      if (typeof setTimeout === 'function') setTimeout(tick, step.delay == null ? 90 : step.delay);
      else tick();
    }
    tick();
  }
  function installWithProgress(id, onProgress, done, opts) {
    opts = opts || {};
    var plan = resolveInstall([id], opts);
    if (!plan.ok || !plan.order.length) {
      var immediate = install(id, opts);
      if (onProgress) onProgress(100, immediate.ok ? '已安裝' : (immediate.error || '安裝失敗'));
      if (done) done(immediate);
      return immediate;
    }
    takeSnapshot('安裝 ' + id + ' 前');
    var steps = [];
    plan.order.forEach(function (pid) {
      var p = getPackage(pid);
      steps.push({ label: '下載 ' + p.name + '（' + fmtKB(Math.round(p.sizeKB * 0.82)) + '）…', delay: 140 });
      steps.push({ label: '驗證 ' + p.name + ' 簽章與完整性…', delay: 70 });
      steps.push({
        label: '安裝 ' + p.name + ' ' + p.version + '…', delay: 90,
        run: function () { installOne(p, p.version, Date.now(), pid !== id); }
      });
    });
    steps.push({ label: '更新套件索引…', delay: 60 });
    runProgressSteps(steps, onProgress, function () {
      appendLog('install', { requested: [id], installed: plan.order, totalSizeKB: plan.totalSizeKB });
      plan.order.forEach(function (pid) { emit('os2:packages:installed', { id: pid }); });
      emit('os2:packages:changed', { action: 'install', ids: plan.order });
      var main = getPackage(id);
      notify('安裝完成', (main ? main.name : id) + ' 已安裝。', main ? main.icon : '📦');
      if (done) done({ ok: true, plan: plan, installed: plan.order });
    });
    return { ok: true, async: true, plan: plan };
  }
  function uninstallWithProgress(id, onProgress, done, opts) {
    opts = opts || {};
    var plan = uninstallPlan(id, opts);
    if (!plan.ok || (plan.dependents.length && !opts.cascade && !opts.force)) {
      var immediate = uninstall(id, opts);
      if (done) done(immediate);
      return immediate;
    }
    takeSnapshot('移除 ' + id + ' 前');
    var order = opts.force && !opts.cascade ? [id] : plan.order;
    var steps = order.map(function (oid) {
      var p = getPackage(oid);
      return {
        label: '移除 ' + (p ? p.name : oid) + '…', delay: 100,
        run: function () { uninstallOne(oid); }
      };
    });
    steps.push({ label: '清理殘留檔案…', delay: 60 });
    runProgressSteps(steps, onProgress, function () {
      appendLog('uninstall', { requested: id, removed: order, freedKB: plan.freedKB });
      order.forEach(function (oid) { emit('os2:packages:uninstalled', { id: oid }); });
      emit('os2:packages:changed', { action: 'uninstall', ids: order });
      notify('已移除', (getPackage(id) ? getPackage(id).name : id) + ' 已移除。', '🗑️');
      if (done) done({ ok: true, plan: plan, removed: order });
    });
    return { ok: true, async: true, plan: plan };
  }

  /* ------------------------------------------------------------------ */
  /* Storage accounting, verification, import / export                   */
  /* ------------------------------------------------------------------ */

  function storageReport(now) {
    now = now || Date.now();
    var list = installedList();
    var totalKB = 0;
    var byCategory = {}, byKind = {};
    list.forEach(function (e) {
      totalKB += e.sizeKB;
      byCategory[e.category] = (byCategory[e.category] || 0) + e.sizeKB;
      byKind[e.kind] = (byKind[e.kind] || 0) + e.sizeKB;
    });
    var largest = list.slice().sort(function (a, b) { return b.sizeKB - a.sizeKB; }).slice(0, 5);
    var oldestUnused = list.slice().sort(function (a, b) {
      return (a.lastUsedAt || a.installedAt) - (b.lastUsedAt || b.installedAt);
    }).slice(0, 5).map(function (e) {
      return { id: e.id, name: e.name, icon: e.icon, sizeKB: e.sizeKB,
        unusedDays: daysAgo(e.lastUsedAt || e.installedAt, now) };
    });
    var autoCount = list.filter(function (e) { return e.auto; }).length;
    return {
      count: list.length, totalKB: totalKB, quotaKB: QUOTA_KB,
      usedPct: QUOTA_KB ? Math.round(totalKB / QUOTA_KB * 1000) / 10 : 0,
      freeKB: Math.max(0, QUOTA_KB - totalKB),
      byCategory: byCategory, byKind: byKind,
      largest: largest.map(function (e) {
        return { id: e.id, name: e.name, icon: e.icon, sizeKB: e.sizeKB, category: e.category };
      }),
      oldestUnused: oldestUnused, autoInstalled: autoCount,
      note: '容量為示意配額，非實際磁碟空間。'
    };
  }
  function cleanupSuggestions(now) {
    now = now || Date.now();
    var suggestions = [];
    installedList().forEach(function (e) {
      var dependents = dependentsOf(e.id);
      var unusedDays = daysAgo(e.lastUsedAt || e.installedAt, now);
      if (e.sizeKB >= 1500 && !dependents.length) {
        suggestions.push({ id: e.id, name: e.name, icon: e.icon, sizeKB: e.sizeKB,
          reason: '容量較大（' + fmtKB(e.sizeKB) + '）且無其他套件依賴', score: e.sizeKB / 100 });
      } else if (unusedDays !== null && unusedDays >= 30 && !dependents.length) {
        suggestions.push({ id: e.id, name: e.name, icon: e.icon, sizeKB: e.sizeKB,
          reason: '已 ' + unusedDays + ' 天未使用', score: unusedDays / 10 + e.sizeKB / 500 });
      } else if (e.auto && !dependents.length && e.kind === 'library') {
        suggestions.push({ id: e.id, name: e.name, icon: e.icon, sizeKB: e.sizeKB,
          reason: '自動安裝的函式庫，目前無套件依賴它', score: 5 + e.sizeKB / 500 });
      }
    });
    suggestions.sort(function (a, b) { return b.score - a.score; });
    return suggestions;
  }
  function orphanLibraries() {
    return installedList().filter(function (e) {
      return e.kind === 'library' && dependentsOf(e.id).length === 0;
    }).map(function (e) { return e.id; });
  }
  function pruneOrphans(opts) {
    opts = opts || {};
    var orphans = orphanLibraries();
    if (!orphans.length) return { ok: true, removed: [], message: '沒有孤立的函式庫' };
    takeSnapshot('清理孤立函式庫前', opts.now);
    orphans.forEach(function (id) { uninstallOne(id); });
    appendLog('prune', { removed: orphans }, opts.now);
    emit('os2:packages:changed', { action: 'prune', ids: orphans });
    return { ok: true, removed: orphans };
  }
  function verifyInstalled() {
    var results = installedList().map(function (e) {
      var missingFiles = e.files.filter(function (path) { return !fsExists(path); });
      var manifestPath = packageDir(e.id) + '/manifest.json';
      var manifestOk = false, manifestVersion = null;
      var raw = fsRead(manifestPath);
      if (raw) {
        try {
          var parsed = JSON.parse(raw);
          manifestOk = parsed.id === e.id;
          manifestVersion = parsed.version || null;
        } catch (err) { manifestOk = false; }
      }
      var depsMissing = e.pkg ? e.pkg.deps.filter(function (d) { return !isInstalled(d); }) : [];
      return {
        id: e.id, name: e.name, version: e.version,
        ok: !missingFiles.length && manifestOk && !depsMissing.length,
        missingFiles: missingFiles, manifestOk: manifestOk,
        manifestVersion: manifestVersion, depsMissing: depsMissing,
        versionMismatch: manifestVersion !== null && manifestVersion !== e.version
      };
    });
    return {
      ok: results.every(function (r) { return r.ok; }),
      checked: results.length,
      broken: results.filter(function (r) { return !r.ok; }),
      results: results
    };
  }
  function repairPackage(id) {
    var p = getPackage(id);
    var entry = installedEntry(id);
    if (!p || !entry) return { ok: false, error: '套件未安裝或不存在：' + id };
    var written = writePackageFiles(p, entry.version);
    var state = loadInstalled();
    state[id].files = written.files;
    saveInstalled(state);
    var deps = p.deps.filter(function (d) { return !isInstalled(d); });
    var depResult = deps.length ? install(deps, { quiet: true, skipSnapshot: true }) : null;
    appendLog('repair', { id: id, files: written.files.length, depsInstalled: deps });
    emit('os2:packages:changed', { action: 'repair', ids: [id] });
    return { ok: true, id: id, files: written.files, depsInstalled: deps, depResult: depResult };
  }
  function exportList(opts) {
    opts = opts || {};
    var list = installedList();
    var data = {
      format: 'kavalan-packages/1',
      exportedAt: new Date(opts.now || Date.now()).toISOString(),
      os: 'WhiskyBoss Everything',
      packages: list.map(function (e) {
        return { id: e.id, version: e.version, auto: e.auto };
      })
    };
    return opts.asString === false ? data : JSON.stringify(data, null, 2);
  }
  function validateImport(data) {
    var errors = [], warnings = [], entries = [];
    var parsed = data;
    if (typeof data === 'string') {
      try { parsed = JSON.parse(data); }
      catch (e) { return { ok: false, errors: ['JSON 解析失敗：' + e.message], warnings: [], entries: [] }; }
    }
    if (Array.isArray(parsed)) parsed = { packages: parsed };
    if (!isObj(parsed) || !Array.isArray(parsed.packages)) {
      return { ok: false, errors: ['格式不正確：需要 { packages: [...] }'], warnings: [], entries: [] };
    }
    if (parsed.format && parsed.format !== 'kavalan-packages/1') {
      warnings.push('未知的 format 欄位：' + parsed.format + '（仍嘗試匯入）');
    }
    var seen = {};
    parsed.packages.forEach(function (item, i) {
      var id = typeof item === 'string' ? item : (item && item.id);
      var version = isObj(item) ? item.version : null;
      if (!id || !slugOk(id)) { errors.push('第 ' + (i + 1) + ' 項 id 不合法'); return; }
      if (seen[id]) { warnings.push('重複項目已略過：' + id); return; }
      seen[id] = true;
      var p = getPackage(id);
      if (!p) { errors.push('目錄中不存在的套件：' + id); return; }
      if (version && !isValidVersion(version)) {
        errors.push(id + ' 版本不合法：' + version);
        return;
      }
      if (version && compareVersions(version, p.version) > 0) {
        warnings.push(id + ' 指定版本 ' + version + ' 高於目錄版本 ' + p.version);
      }
      entries.push({ id: id, version: version ? coerceVersion(version) : p.version,
        auto: !!(isObj(item) && item.auto) });
    });
    var ids = entries.map(function (e) { return e.id; });
    ids.forEach(function (id) {
      var p = getPackage(id);
      p.conflicts.forEach(function (c) {
        if (ids.indexOf(c) >= 0 && id < c) errors.push('匯入清單內含衝突套件：' + id + ' × ' + c);
      });
    });
    return { ok: errors.length === 0, errors: errors, warnings: warnings, entries: entries };
  }
  function importList(data, opts) {
    opts = opts || {};
    var now = opts.now || Date.now();
    var validation = validateImport(data);
    if (!validation.ok) {
      return { ok: false, validation: validation, installed: [],
        error: validation.errors[0] || '匯入驗證失敗' };
    }
    var entries = validation.entries;
    if (!entries.length) return { ok: true, validation: validation, installed: [], message: '清單為空' };
    takeSnapshot('匯入套件清單前', now);
    var removed = [];
    if (opts.mode === 'replace') {
      var keep = {};
      entries.forEach(function (e) { keep[e.id] = true; });
      installedList().forEach(function (e) {
        if (!keep[e.id] && dependentsOf(e.id).every(function (d) { return !keep[d]; })) {
          removed.push(e.id);
        }
      });
      removed.forEach(function (id) { uninstallOne(id); });
    }
    var versions = {};
    entries.forEach(function (e) { versions[e.id] = e.version; });
    var result = install(entries.map(function (e) { return e.id; }),
      { versions: versions, skipSnapshot: true, quiet: true, now: now,
        reinstall: !!opts.reinstall, logType: 'import' });
    if (!result.ok) {
      return { ok: false, validation: validation, installed: [], removed: removed,
        error: result.error, plan: result.plan };
    }
    appendLog('import', { mode: opts.mode || 'merge',
      requested: entries.map(function (e) { return e.id; }),
      installed: result.installed, removed: removed }, now);
    emit('os2:packages:changed', { action: 'import', ids: result.installed });
    if (!opts.quiet) {
      notify('匯入完成', '已安裝 ' + result.installed.length + ' 個套件' +
        (removed.length ? '，移除 ' + removed.length + ' 個' : '') + '。', '📥');
    }
    return { ok: true, validation: validation, installed: result.installed,
      alreadyInstalled: result.plan.alreadyInstalled, removed: removed };
  }
  function lockfileText() {
    var lines = ['# WhiskyBoss packages lockfile（示意）',
      '# generated: ' + new Date().toISOString(), ''];
    installedList().forEach(function (e) {
      lines.push(e.id + '@' + e.version + '  # ' + e.name + ', ' +
        fmtKB(e.sizeKB) + (e.auto ? ', auto' : ''));
    });
    if (!installedList().length) lines.push('# （尚未安裝任何套件）');
    return lines.join('\n') + '\n';
  }
  function saveExportToFile(path) {
    var target = path || '/home/user/Documents/kavalan-packages.json';
    ensureDir(target.slice(0, target.lastIndexOf('/')));
    var ok = fsWrite(target, exportList() + '\n');
    return { ok: ok, path: target };
  }
  function loadImportFromFile(path) {
    var raw = fsRead(path || '/home/user/Documents/kavalan-packages.json');
    if (raw === null) return { ok: false, error: '找不到檔案：' + (path || 'kavalan-packages.json') };
    return validateImport(raw);
  }
  function packageSummary(id) {
    var p = getPackage(id);
    if (!p) return null;
    var entry = installedEntry(id);
    var plan = entry ? null : resolveInstall([id]);
    var latest = entry ? latestVersionFor(id) : p.version;
    return {
      pkg: p, installed: !!entry, installedVersion: entry ? entry.version : null,
      latestVersion: latest,
      updateAvailable: !!entry && compareVersions(latest, entry.version) > 0,
      installPlan: plan, dependents: dependentsOf(id),
      dependencies: dependenciesOf(id),
      changelog: changelogFor(p, 4), reviews: reviewsFor(p, 3),
      similar: similarPackages(id, 4)
    };
  }

  /* ------------------------------------------------------------------ */
  /* Content-pack viewer (dynamically registered launcher app)           */
  /* ------------------------------------------------------------------ */

  function readPackJson(p, suffix) {
    var raw = fsRead(packageDir(p.id) + '/' + p.id + suffix);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }
  function playPreset(preset) {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) { notify('無法播放', '此瀏覽器不支援 WebAudio。', '🔇'); return; }
      var ctx = playPreset._ctx || (playPreset._ctx = new Ctx());
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      var t = ctx.currentTime;
      var dur = Math.max(0.08, (preset.durationMs || 400) / 1000);
      osc.type = preset.wave || 'sine';
      osc.frequency.setValueAtTime(preset.freq || 440, t);
      if (preset.sweepTo) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(30, preset.sweepTo), t + dur);
      }
      gain.gain.setValueAtTime(preset.gain || 0.15, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(t); osc.stop(t + dur + 0.05);
    } catch (e) { notify('播放失敗', String(e && e.message || e), '🔇'); }
  }
  function openPackViewer(packageId, win) {
    var p = getPackage(packageId);
    var body = rootBox(win);
    if (!p) {
      h('div', 'padding:16px;', '找不到套件：' + packageId, body);
      return;
    }
    touchPackage(packageId);
    var head = h('div', TOOLBAR, null, body);
    h('span', 'font-size:26px;', p.icon, head);
    var titleBox = h('div', 'flex:1;min-width:160px;', null, head);
    h('div', 'font-weight:700;font-size:16px;', p.name, titleBox);
    h('div', 'font-size:12px;opacity:.75;',
      (KIND_LABELS[p.kind] || p.kind) + ' · ' + (installedVersion(p.id) || p.version) +
      ' · ' + p.author, titleBox);
    btn('🛍️ 在商店中查看', head, function () {
      if (KOS.openApp) KOS.openApp('os2-store', { packageId: p.id });
    });
    var main = h('div', 'flex:1;overflow:auto;padding:14px;', null, body);
    h('p', 'margin:0 0 12px;line-height:1.6;font-size:14px;', p.description, main);
    var entry = installedEntry(p.id);
    if (!entry) {
      h('div', CARD, '此套件尚未安裝。請從應用程式商店安裝後再開啟。', main);
    } else if (p.kind === 'wallpaper' || p.kind === 'theme') {
      renderWallpaperPack(p, main);
    } else if (p.kind === 'font') {
      renderFontPack(p, main);
    } else if (p.kind === 'sound') {
      renderSoundPack(p, main);
    } else if (p.kind === 'template') {
      renderTemplatePack(p, main);
    } else if (p.kind === 'data') {
      renderDataPack(p, main);
    } else {
      renderGenericPack(p, main);
    }
    var foot = h('div', STATUSBAR, null, body);
    h('span', null, '安裝位置：' + packageDir(p.id), foot);
    h('span', null, entry ? '檔案 ' + entry.files.length + ' 個' : '未安裝', foot);
    h('span', null, '容量 ' + fmtKB(p.sizeKB) + '（示意）', foot);
  }
  function renderWallpaperPack(p, main) {
    var data = readPackJson(p, '.wallpaper.json') || wallpaperPayload(p);
    h('h3', 'margin:0 0 8px;', '桌布預覽（點選套用漸層桌布，示意）', main);
    var grid = h('div', 'display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;', null, main);
    data.wallpapers.forEach(function (w) {
      var card = h('div', CARD + 'cursor:pointer;padding:8px;', null, grid);
      var preview = h('div', 'height:84px;border-radius:8px;background:linear-gradient(' +
        w.angle + 'deg,' + w.gradient.join(',') + ');', null, card);
      preview.title = w.name;
      h('div', 'font-size:13px;margin-top:6px;font-weight:600;', w.name, card);
      h('div', 'font-size:11px;opacity:.7;word-break:break-all;', w.gradient.join(' → '), card);
      card.addEventListener('click', function () {
        settingSet('wallpaperGradient', w.gradient);
        settingSet('wallpaper', 'custom-gradient');
        notify('桌布已套用', w.name + '（示意漸層桌布）', '🖼️');
      });
    });
  }
  function renderFontPack(p, main) {
    var data = readPackJson(p, '.font.json') || fontPayload(p);
    data.fonts.forEach(function (font) {
      var card = h('div', CARD + 'margin-bottom:12px;', null, main);
      h('div', 'font-weight:700;', font.family, card);
      h('div', 'font-size:12px;opacity:.75;margin-bottom:8px;',
        '字重 ' + font.weights.join(' / ') + ' · ' + font.note, card);
      [16, 22, 30].forEach(function (size) {
        h('div', 'font-size:' + size + 'px;line-height:1.5;font-family:"' +
          font.family + '",sans-serif;', font.specimen, card);
      });
      h('div', 'font-size:15px;opacity:.85;margin-top:6px;', font.latinSpecimen, card);
      btn('設為介面字體（示意）', card, function () {
        settingSet('fontFamily', font.family);
        notify('字體已設定', font.family, '🔤');
      }).style.marginTop = '8px';
    });
  }
  function renderSoundPack(p, main) {
    var data = readPackJson(p, '.sound.json') || soundPayload(p);
    h('h3', 'margin:0 0 8px;', '音效預設（點選試聽，WebAudio 合成）', main);
    var list = h('div', 'display:flex;flex-direction:column;gap:8px;', null, main);
    data.presets.forEach(function (preset) {
      var row = h('div', CARD + 'display:flex;align-items:center;gap:10px;padding:8px 10px;', null, list);
      h('span', 'font-size:18px;', '🎵', row);
      var info = h('div', 'flex:1;', null, row);
      h('div', 'font-weight:600;font-size:14px;', preset.name, info);
      h('div', 'font-size:12px;opacity:.75;',
        preset.wave + ' · ' + preset.freq + 'Hz → ' + preset.sweepTo + 'Hz · ' +
        preset.durationMs + 'ms', info);
      btn('▶ 試聽', row, function () { playPreset(preset); });
      btn('設為提示音', row, function () {
        settingSet('notificationSound', p.id + ':' + preset.name);
        notify('提示音已設定', preset.name, '🔔');
      });
    });
  }
  function renderTemplatePack(p, main) {
    var templates = templatePayload(p);
    h('h3', 'margin:0 0 8px;', '範本清單（可複製到文件資料夾）', main);
    templates.forEach(function (t) {
      var card = h('div', CARD + 'margin-bottom:10px;', null, main);
      var row = h('div', 'display:flex;align-items:center;gap:8px;', null, card);
      h('span', 'font-weight:700;flex:1;', '📄 ' + t.name, row);
      btn('複製到文件', row, function () {
        ensureDir('/home/user/Documents');
        var target = '/home/user/Documents/' + t.file.split('/').pop();
        if (fsWrite(target, t.content)) notify('已複製範本', target, '📄');
        else notify('複製失敗', '無法寫入 ' + target, '⚠️');
      });
      btn('在編輯器開啟', row, function () {
        var path = packageDir(p.id) + '/' + t.file;
        if (KOS.openFile) KOS.openFile(path);
        else notify('無法開啟', '檔案開啟功能尚未就緒。', '⚠️');
      });
      h('pre', 'margin:8px 0 0;font-size:12px;white-space:pre-wrap;opacity:.85;' +
        'max-height:140px;overflow:auto;', t.content, card);
    });
  }
  function renderDataPack(p, main) {
    var data = readPackJson(p, '.dataset.json') || dataPayload(p);
    var search = h('input', INPUT + 'width:100%;margin-bottom:10px;', null, main);
    search.type = 'search';
    search.placeholder = '搜尋資料集…';
    var tableWrap = h('div', null, null, main);
    function render(filter) {
      tableWrap.innerHTML = '';
      var table = h('table', 'width:100%;border-collapse:collapse;font-size:13px;', null, tableWrap);
      var thead = h('tr', null, null, table);
      data.columns.forEach(function (col) {
        h('th', 'text-align:left;padding:6px;border-bottom:2px solid rgba(128,128,128,.4);', col, thead);
      });
      var shown = 0;
      data.rows.forEach(function (row) {
        if (filter && row.join(' ').toLowerCase().indexOf(filter) < 0) return;
        shown++;
        var tr = h('tr', null, null, table);
        row.forEach(function (cell) {
          h('td', 'padding:6px;border-bottom:1px solid rgba(128,128,128,.25);', String(cell), tr);
        });
      });
      h('div', 'font-size:12px;opacity:.75;margin-top:8px;',
        '共 ' + shown + ' / ' + data.rows.length + ' 筆 · ' + (data.note || ''), tableWrap);
    }
    search.addEventListener('input', function () {
      render(search.value.trim().toLowerCase());
    });
    render('');
    btn('匯出 CSV 到文件', main, function () {
      ensureDir('/home/user/Documents');
      var csv = [data.columns.join(',')].concat(data.rows.map(function (row) {
        return row.map(function (c) { return '"' + String(c).replace(/"/g, '""') + '"'; }).join(',');
      })).join('\n');
      var target = '/home/user/Documents/' + p.id + '.csv';
      if (fsWrite(target, csv)) notify('已匯出 CSV', target, '📊');
      else notify('匯出失敗', target, '⚠️');
    }).style.marginTop = '10px';
  }
  function renderGenericPack(p, main) {
    var entry = installedEntry(p.id);
    var card = h('div', CARD, null, main);
    h('div', 'font-weight:700;margin-bottom:6px;', '套件資訊', card);
    var rows = [
      ['ID', p.id], ['版本', entry ? entry.version : p.version],
      ['分類', p.category], ['類型', KIND_LABELS[p.kind] || p.kind],
      ['作者', p.author], ['授權', p.license],
      ['依賴', p.deps.length ? p.deps.join('、') : '無'],
      ['安裝時間', entry ? fmtDate(entry.installedAt) : '—']
    ];
    rows.forEach(function (pair) {
      var row = h('div', 'display:flex;gap:10px;font-size:13px;padding:3px 0;', null, card);
      h('span', 'width:90px;opacity:.7;flex:0 0 auto;', pair[0], row);
      h('span', null, pair[1], row);
    });
    if (entry && entry.files.length) {
      h('div', 'font-weight:700;margin:12px 0 6px;', '已安裝檔案', main);
      entry.files.forEach(function (path) {
        var row = h('div', 'display:flex;gap:8px;align-items:center;font-size:12px;padding:3px 0;', null, main);
        h('code', 'flex:1;word-break:break-all;', path, row);
        btn('開啟', row, function () {
          if (KOS.openFile) KOS.openFile(path);
        });
      });
    }
    var readme = fsRead(packageDir(p.id) + '/README.md');
    if (readme) {
      h('div', 'font-weight:700;margin:12px 0 6px;', 'README', main);
      h('pre', 'white-space:pre-wrap;font-size:12px;line-height:1.55;' +
        'border:1px solid rgba(128,128,128,.3);border-radius:8px;padding:10px;', readme, main);
    }
  }

  /* ------------------------------------------------------------------ */
  /* App 1: 應用程式商店                                                  */
  /* ------------------------------------------------------------------ */

  function packageCard(p, parent, state, onSelect, onChanged) {
    var entry = installedEntry(p.id);
    var latest = entry ? latestVersionFor(p.id) : null;
    var hasUpdate = entry && latest && compareVersions(latest, entry.version) > 0;
    var card = h('div', CARD + 'cursor:pointer;display:flex;flex-direction:column;gap:4px;' +
      (state.selectedId === p.id ? 'outline:2px solid #2f6fed;' : ''), null, parent);
    var top = h('div', 'display:flex;gap:10px;align-items:flex-start;', null, card);
    var palettes = screenshotPalettes(p);
    h('div', 'width:52px;height:52px;border-radius:12px;flex:0 0 auto;display:flex;' +
      'align-items:center;justify-content:center;font-size:28px;background:linear-gradient(135deg,' +
      palettes[0].from + ',' + palettes[0].to + ');', p.icon, top);
    var info = h('div', 'flex:1;min-width:0;', null, top);
    h('div', 'font-weight:700;font-size:14px;white-space:nowrap;overflow:hidden;' +
      'text-overflow:ellipsis;', p.name, info);
    h('div', 'font-size:12px;opacity:.75;', p.author + ' · ' + p.category, info);
    h('div', 'font-size:12px;color:#e8a33d;', starsText(p.rating) + ' ' + p.rating.toFixed(1), info);
    h('div', 'font-size:12px;opacity:.85;line-height:1.45;min-height:34px;',
      p.description.length > 54 ? p.description.slice(0, 54) + '…' : p.description, card);
    var meta = h('div', 'display:flex;gap:8px;flex-wrap:wrap;font-size:11px;opacity:.75;', null, card);
    h('span', null, '⬇ ' + fmtNum(p.downloads), meta);
    h('span', null, '💾 ' + fmtKB(p.sizeKB), meta);
    h('span', null, 'v' + p.version, meta);
    h('span', null, KIND_LABELS[p.kind] || p.kind, meta);
    if (p.featured) h('span', 'color:#e8a33d;font-weight:700;', '★ 精選', meta);
    var actionRow = h('div', 'display:flex;gap:6px;margin-top:4px;', null, card);
    if (!entry) {
      btn('安裝', actionRow, function (ev) {
        ev.stopPropagation();
        quickInstall(p, card, onChanged);
      }, null, BTN_GOOD);
    } else if (hasUpdate) {
      btn('更新至 ' + latest, actionRow, function (ev) {
        ev.stopPropagation();
        updatePackage(p.id);
        onChanged();
      }, null, BTN_ON);
      btn('開啟', actionRow, function (ev) {
        ev.stopPropagation();
        openPackageApp(p.id);
      });
    } else {
      h('span', CHIP + 'color:#1e9e57;border-color:#1e9e57;', '✓ 已安裝 ' + entry.version, actionRow);
      btn('開啟', actionRow, function (ev) {
        ev.stopPropagation();
        openPackageApp(p.id);
      });
    }
    card.addEventListener('click', function () { onSelect(p.id); });
    return card;
  }
  function quickInstall(p, anchor, onChanged) {
    var plan = resolveInstall([p.id]);
    if (!plan.ok) {
      notify('無法安裝', plan.conflicts.length
        ? '與已安裝套件衝突：' + plan.conflicts.map(function (c) { return c.a + ' × ' + c.b; }).join('、')
        : '依賴解析失敗', '⚠️');
      return;
    }
    var barWrap = h('div', 'margin-top:6px;', null, anchor);
    var bar = progressBar(barWrap);
    installWithProgress(p.id, function (pct, label) { bar.show(pct, label); },
      function () { onChanged(); });
  }
  function renderDetail(p, parent, state, callbacks) {
    parent.innerHTML = '';
    if (!p) {
      h('div', 'padding:20px;opacity:.7;text-align:center;',
        '👈 點選左側套件查看詳細資訊', parent);
      return;
    }
    var entry = installedEntry(p.id);
    var latest = entry ? latestVersionFor(p.id) : p.version;
    var hasUpdate = entry && compareVersions(latest, entry.version) > 0;
    var palettes = screenshotPalettes(p);
    var hero = h('div', 'border-radius:12px;padding:16px;color:#fff;background:linear-gradient(120deg,' +
      palettes[0].from + ',' + palettes[0].to + ');', null, parent);
    var heroRow = h('div', 'display:flex;gap:12px;align-items:center;', null, hero);
    h('div', 'font-size:52px;line-height:1;', p.icon, heroRow);
    var heroInfo = h('div', 'flex:1;min-width:0;', null, heroRow);
    h('div', 'font-size:20px;font-weight:800;', p.name, heroInfo);
    h('div', 'font-size:13px;opacity:.9;', p.author + ' · ' + p.category + ' · ' +
      (KIND_LABELS[p.kind] || p.kind), heroInfo);
    h('div', 'font-size:13px;', starsText(p.rating) + ' ' + p.rating.toFixed(1) +
      ' · ⬇ ' + fmtNum(p.downloads) + ' 次下載', heroInfo);
    var shots = h('div', 'display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:12px 0;', null, parent);
    palettes.forEach(function (shot) {
      var el = h('div', 'height:74px;border-radius:10px;display:flex;align-items:flex-end;' +
        'padding:6px;color:#fff;font-size:11px;box-sizing:border-box;background:linear-gradient(135deg,' +
        shot.from + ',' + shot.to + ');', shot.label + '（示意）', shots);
      el.title = shot.label;
    });
    h('p', 'line-height:1.65;font-size:14px;margin:0 0 10px;', p.description, parent);
    var tagRow = h('div', 'margin-bottom:10px;', null, parent);
    p.tags.forEach(function (tag) {
      var chip = h('span', CHIP + 'cursor:pointer;', '#' + tag, tagRow);
      chip.addEventListener('click', function () { callbacks.onTag(tag); });
    });
    var metaCard = h('div', CARD + 'margin-bottom:12px;', null, parent);
    [
      ['版本', p.version + (entry ? '（已安裝 ' + entry.version + '）' : '')],
      ['容量', fmtKB(p.sizeKB) + '（示意）'],
      ['授權', p.license],
      ['更新', p.updatedDays + ' 天前'],
      ['安裝位置', packageDir(p.id)],
      ['應用程式 ID', launcherAppId(p) || '—（函式庫）']
    ].forEach(function (pair) {
      var row = h('div', 'display:flex;gap:10px;font-size:13px;padding:2px 0;', null, metaCard);
      h('span', 'width:96px;opacity:.7;flex:0 0 auto;', pair[0], row);
      h('span', 'word-break:break-all;', pair[1], row);
    });
    var progressHost = h('div', 'margin-bottom:10px;', null, parent);
    var bar = progressBar(progressHost);
    var actions = h('div', 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;', null, parent);
    if (!entry) {
      var plan = resolveInstall([p.id]);
      if (plan.ok) {
        var summary = '安裝計畫：' + plan.order.map(function (id) {
          var dp = getPackage(id);
          return (dp ? dp.name : id) + (id === p.id ? '' : '（依賴）');
        }).join(' → ') + '，共 ' + fmtKB(plan.totalSizeKB) +
          '（下載約 ' + fmtKB(plan.downloadKB) + '，示意）';
        h('div', 'font-size:12px;opacity:.85;width:100%;line-height:1.5;', summary, actions);
        btn('⬇ 安裝', actions, function () {
          installWithProgress(p.id, function (pct, label) { bar.show(pct, label); },
            function () { callbacks.onChanged(); });
        }, null, BTN_GOOD);
      } else {
        h('div', 'font-size:13px;color:#d9534f;width:100%;line-height:1.5;',
          '⚠️ 無法安裝：' + (plan.conflicts.length
            ? '與已安裝套件衝突（' + plan.conflicts.map(function (c) {
                var a = getPackage(c.a), b = getPackage(c.b);
                return (a ? a.name : c.a) + ' × ' + (b ? b.name : c.b);
              }).join('、') + '），請先移除衝突套件。'
            : '依賴解析失敗。'), actions);
      }
    } else {
      btn('▶ 開啟', actions, function () { openPackageApp(p.id); }, null, BTN_GOOD);
      if (hasUpdate) {
        btn('⬆ 更新至 ' + latest, actions, function () {
          updatePackage(p.id);
          callbacks.onChanged();
        }, null, BTN_ON);
      }
      btn('🗑️ 移除', actions, function () {
        var plan2 = uninstallPlan(p.id);
        var message = '確定要移除「' + p.name + '」嗎？將釋放 ' + fmtKB(plan2.freedKB) + '（示意）。';
        if (plan2.dependents.length) {
          message += '\n\n⚠️ 以下已安裝套件依賴它，連帶移除：' +
            plan2.dependents.map(function (d) {
              var dp = getPackage(d);
              return dp ? dp.name : d;
            }).join('、');
        }
        callbacks.confirm('移除套件', message, '移除', function () {
          uninstallWithProgress(p.id, function (pct, label) { bar.show(pct, label); },
            function () { callbacks.onChanged(); }, { cascade: true });
        });
      }, null, BTN_DANGER);
    }
    if (p.deps.length) {
      h('h3', 'margin:6px 0 6px;font-size:15px;', '依賴套件', parent);
      p.deps.forEach(function (depId) {
        var dep = getPackage(depId);
        if (!dep) return;
        var row = h('div', 'display:flex;gap:8px;align-items:center;font-size:13px;' +
          'padding:4px 0;cursor:pointer;', null, parent);
        h('span', null, dep.icon, row);
        h('span', 'flex:1;', dep.name + ' (' + dep.id + '@' + dep.version + ')', row);
        h('span', 'font-size:12px;' + (isInstalled(depId) ? 'color:#1e9e57;' : 'opacity:.6;'),
          isInstalled(depId) ? '✓ 已安裝' : '未安裝', row);
        row.addEventListener('click', function () { callbacks.onSelect(depId); });
      });
    }
    var dependents = dependentsOf(p.id);
    if (dependents.length) {
      h('h3', 'margin:12px 0 6px;font-size:15px;', '被以下已安裝套件依賴', parent);
      dependents.forEach(function (depId) {
        var dep = getPackage(depId);
        var row = h('div', 'font-size:13px;padding:3px 0;cursor:pointer;', null, parent);
        row.textContent = (dep ? dep.icon + ' ' + dep.name : depId);
        row.addEventListener('click', function () { callbacks.onSelect(depId); });
      });
    }
    if (p.conflicts.length) {
      h('div', 'font-size:13px;color:#d9534f;margin-top:10px;',
        '⚠️ 與以下套件衝突：' + p.conflicts.map(function (c) {
          var cp = getPackage(c);
          return cp ? cp.name : c;
        }).join('、'), parent);
    }
    h('h3', 'margin:16px 0 6px;font-size:15px;', '更新紀錄', parent);
    changelogFor(p, 4).forEach(function (entryLog) {
      var box = h('div', 'margin-bottom:8px;', null, parent);
      h('div', 'font-weight:700;font-size:13px;',
        entryLog.version + ' · ' + entryLog.daysAgo + ' 天前', box);
      var ul = h('ul', 'margin:4px 0;padding-left:20px;font-size:13px;line-height:1.55;', null, box);
      entryLog.notes.forEach(function (note) { h('li', null, note, ul); });
    });
    h('h3', 'margin:16px 0 6px;font-size:15px;', '使用者評論（示意）', parent);
    reviewsFor(p, 3).forEach(function (review) {
      var box = h('div', CARD + 'margin-bottom:8px;padding:8px 10px;', null, parent);
      h('div', 'font-size:13px;',
        review.author + ' · ' + starsText(review.rating) + ' · ' + review.daysAgo + ' 天前', box);
      h('div', 'font-size:13px;opacity:.9;margin-top:3px;line-height:1.5;', review.text, box);
    });
    var similar = similarPackages(p.id, 4);
    if (similar.length) {
      h('h3', 'margin:16px 0 6px;font-size:15px;', '相似套件', parent);
      var simRow = h('div', 'display:flex;gap:8px;flex-wrap:wrap;', null, parent);
      similar.forEach(function (sp) {
        var chip = btn(sp.icon + ' ' + sp.name, simRow, function () { callbacks.onSelect(sp.id); });
        chip.title = sp.description;
      });
    }
  }
  function openStore(args, win) {
    args = args || {};
    var body = rootBox(win);
    var state = {
      tab: args.tab || 'explore', query: '', category: '全部',
      tag: null, sort: 'popularity', selectedId: args.packageId || null
    };
    var head = h('div', TOOLBAR, null, body);
    h('span', 'font-size:22px;', '🛍️', head);
    h('span', 'font-weight:800;font-size:16px;', '應用程式商店', head);
    var search = h('input', INPUT + 'flex:1;min-width:140px;', null, head);
    search.type = 'search';
    search.placeholder = '搜尋套件、作者、標籤…（/ 快速聚焦）';
    var sortSelect = h('select', INPUT, null, head);
    keysOf(SORTS).forEach(function (key) {
      var opt = h('option', null, SORTS[key].label, sortSelect);
      opt.value = key;
    });
    sortSelect.value = state.sort;
    btn('📦 套件管理員', head, function () {
      if (KOS.openApp) KOS.openApp('os2-packages');
    });
    var tabBar = h('div', TOOLBAR + 'padding-top:0;', null, body);
    var tabButtons = {};
    var split = h('div', 'flex:1;display:flex;min-height:0;', null, body);
    var left = h('div', 'flex:1.25;overflow:auto;padding:12px;min-width:0;', null, split);
    var right = h('div', 'flex:1;overflow:auto;padding:14px;min-width:260px;' +
      'border-left:1px solid rgba(128,128,128,.3);', null, split);
    var foot = h('div', STATUSBAR, null, body);

    function callbacks() {
      return {
        onSelect: function (id) { state.selectedId = id; render(); },
        onTag: function (tag) {
          state.tag = tag; state.tab = 'explore'; render();
        },
        onChanged: function () { render(); },
        confirm: function (title, message, label, onYes) {
          confirmBox(win, title, message, label, onYes);
        }
      };
    }
    function renderTabs() {
      tabBar.innerHTML = '';
      var updates = checkUpdates();
      [['explore', '🧭 探索'], ['installed', '✓ 已安裝 (' + installedList().length + ')'],
       ['updates', '⬆ 更新' + (updates.length ? ' (' + updates.length + ')' : '')]
      ].forEach(function (pair) {
        var b = btn(pair[1], tabBar, function () { state.tab = pair[0]; render(); },
          null, state.tab === pair[0] ? BTN_ON : BTN);
        if (pair[0] === 'updates' && updates.length) {
          b.style.background = '#e8a33d';
          b.style.color = '#222';
          b.style.borderColor = '#e8a33d';
        }
        tabButtons[pair[0]] = b;
      });
      if (state.tag) {
        var chip = btn('標籤：#' + state.tag + ' ✕', tabBar, function () {
          state.tag = null; render();
        });
        chip.title = '清除標籤篩選';
      }
    }
    function renderExplore() {
      var chips = h('div', 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;', null, left);
      ['全部'].concat(CATEGORIES).forEach(function (cat) {
        btn(cat, chips, function () { state.category = cat; render(); }, null,
          state.category === cat ? BTN_ON : BTN);
      });
      var showFeatured = !state.query && state.category === '全部' && !state.tag;
      if (showFeatured) {
        h('h3', 'margin:2px 0 8px;', '⭐ 編輯精選', left);
        var featGrid = h('div', 'display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px;margin-bottom:18px;', null, left);
        featuredPackages(6).forEach(function (p) {
          packageCard(p, featGrid, state, callbacks().onSelect, render);
        });
        var recs = recommendations(4);
        if (recs.length) {
          h('h3', 'margin:2px 0 8px;', '💡 為你推薦', left);
          var recGrid = h('div', 'display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px;margin-bottom:18px;', null, left);
          recs.forEach(function (rec) {
            var wrap = h('div', null, null, recGrid);
            packageCard(rec.pkg, wrap, state, callbacks().onSelect, render);
            h('div', 'font-size:11px;opacity:.7;margin-top:3px;', '推薦理由：' + rec.reason, wrap);
          });
        }
      }
      var results = searchPackages({
        query: state.query, category: state.category,
        tag: state.tag, sort: state.sort
      });
      h('h3', 'margin:2px 0 8px;',
        (state.query || state.tag || state.category !== '全部' ? '搜尋結果' : '全部套件') +
        '（' + results.length + '）', left);
      if (!results.length) {
        h('div', CARD + 'text-align:center;padding:24px;opacity:.8;',
          '找不到符合條件的套件，試試其他關鍵字。', left);
        return;
      }
      var grid = h('div', 'display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px;', null, left);
      results.forEach(function (p) {
        packageCard(p, grid, state, callbacks().onSelect, render);
      });
    }
    function renderInstalled() {
      var list = installedList();
      var report = storageReport();
      var summary = h('div', CARD + 'margin-bottom:12px;', null, left);
      h('div', 'font-weight:700;', '已安裝 ' + report.count + ' 個套件 · 共 ' +
        fmtKB(report.totalKB) + '（示意配額 ' + fmtKB(report.quotaKB) + '，使用 ' +
        report.usedPct + '%）', summary);
      var quotaWrap = h('div', 'height:10px;border-radius:999px;background:rgba(128,128,128,.25);' +
        'overflow:hidden;margin-top:8px;', null, summary);
      h('div', 'height:100%;width:' + clamp(report.usedPct, 0, 100) +
        '%;background:#2f6fed;', null, quotaWrap);
      if (!list.length) {
        h('div', CARD + 'text-align:center;padding:24px;opacity:.8;',
          '尚未安裝任何套件，到「探索」分頁逛逛吧。', left);
        return;
      }
      var grid = h('div', 'display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px;', null, left);
      list.forEach(function (entry) {
        if (entry.pkg) packageCard(entry.pkg, grid, state, callbacks().onSelect, render);
      });
    }
    function renderUpdates() {
      var updates = checkUpdates();
      var headerRow = h('div', 'display:flex;align-items:center;gap:8px;margin-bottom:12px;', null, left);
      h('h3', 'margin:0;flex:1;',
        updates.length ? '有 ' + updates.length + ' 個可用更新' : '所有套件皆為最新版本 🎉', headerRow);
      btn('🔄 重新檢查', headerRow, render);
      if (updates.length) {
        btn('⬆ 全部更新', headerRow, function () {
          updateAll();
          render();
        }, null, BTN_ON);
      }
      updates.forEach(function (u) {
        var card = h('div', CARD + 'margin-bottom:10px;cursor:pointer;', null, left);
        var row = h('div', 'display:flex;align-items:center;gap:10px;', null, card);
        h('span', 'font-size:28px;', u.icon, row);
        var info = h('div', 'flex:1;', null, row);
        h('div', 'font-weight:700;', u.name, info);
        h('div', 'font-size:12px;opacity:.8;',
          u.from + ' → ' + u.to + '（' + u.type + '）· ' + fmtKB(u.sizeKB), info);
        btn('更新', row, function (ev) {
          ev.stopPropagation();
          updatePackage(u.id);
          render();
        }, null, BTN_ON);
        if (u.changelog && u.changelog[0]) {
          var ul = h('ul', 'margin:8px 0 0;padding-left:20px;font-size:13px;line-height:1.5;', null, card);
          u.changelog[0].notes.forEach(function (note) { h('li', null, note, ul); });
        }
        card.addEventListener('click', function () {
          state.selectedId = u.id; render();
        });
      });
      var history = updateHistory(8);
      if (history.length) {
        h('h3', 'margin:16px 0 8px;', '更新歷史', left);
        history.forEach(function (entry) {
          var text = fmtDate(entry.at) + ' · ';
          if (entry.type === 'update-all') {
            text += '全部更新 ' + ((entry.detail.updated || []).length) + ' 個套件';
          } else {
            var p = getPackage(entry.detail.id);
            text += (p ? p.name : entry.detail.id) + ' ' +
              entry.detail.from + ' → ' + entry.detail.to;
          }
          h('div', 'font-size:13px;padding:3px 0;opacity:.9;', text, left);
        });
      }
    }
    function render() {
      renderTabs();
      left.innerHTML = '';
      if (state.tab === 'installed') renderInstalled();
      else if (state.tab === 'updates') renderUpdates();
      else renderExplore();
      renderDetail(state.selectedId ? getPackage(state.selectedId) : null,
        right, state, callbacks());
      var report = storageReport();
      foot.innerHTML = '';
      h('span', null, '目錄共 ' + CATALOG.length + ' 個套件（示意商店）', foot);
      h('span', null, '已安裝 ' + report.count + ' 個 · ' + fmtKB(report.totalKB), foot);
      var updateCount = checkUpdates().length;
      h('span', updateCount ? 'color:#e8a33d;font-weight:700;' : null,
        updateCount ? '⬆ ' + updateCount + ' 個更新可用' : '✓ 無待更新', foot);
    }
    search.addEventListener('input', function () {
      state.query = search.value;
      if (state.tab !== 'explore') state.tab = 'explore';
      render();
      search.focus();
    });
    sortSelect.addEventListener('change', function () {
      state.sort = sortSelect.value;
      render();
    });
    body.addEventListener('keydown', function (ev) {
      if (ev.key === '/' && document.activeElement !== search &&
          !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName || '')) {
        ev.preventDefault();
        search.focus();
      }
    });
    var off = null;
    try {
      if (KOS.bus && KOS.bus.on) {
        off = KOS.bus.on('os2:packages:changed', function () { render(); });
      }
    } catch (e) { /* ignore */ }
    if (win.onClose && off) win.onClose(function () { off(); });
    render();
  }

  /* ------------------------------------------------------------------ */
  /* App 2: 套件管理員                                                    */
  /* ------------------------------------------------------------------ */

  function drawStorageChart(canvas, report) {
    var ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) return;
    var width = canvas.width, height = canvas.height;
    ctx.clearRect(0, 0, width, height);
    var cats = keysOf(report.byCategory).sort(function (a, b) {
      return report.byCategory[b] - report.byCategory[a];
    });
    if (!cats.length) {
      ctx.fillStyle = 'rgba(128,128,128,.8)';
      ctx.font = '13px sans-serif';
      ctx.fillText('尚未安裝任何套件', 12, 24);
      return;
    }
    var max = Math.max.apply(null, cats.map(function (c) { return report.byCategory[c]; }));
    var colors = ['#2f6fed', '#1e9e57', '#e8a33d', '#d9534f', '#8e5bd6', '#17a2b8', '#e05a9a'];
    var barH = Math.min(26, (height - 16) / cats.length - 8);
    cats.forEach(function (cat, i) {
      var y = 10 + i * (barH + 10);
      var value = report.byCategory[cat];
      var barW = Math.max(4, (width - 190) * value / max);
      ctx.fillStyle = 'rgba(128,128,128,.9)';
      ctx.font = '12px sans-serif';
      ctx.fillText(cat, 8, y + barH - 6);
      ctx.fillStyle = colors[i % colors.length];
      ctx.fillRect(64, y, barW, barH);
      ctx.fillStyle = 'rgba(128,128,128,.95)';
      ctx.fillText(fmtKB(value), 70 + barW, y + barH - 6);
    });
  }
  function openPackageManager(args, win) {
    args = args || {};
    var body = rootBox(win);
    var state = {
      query: '', sortKey: 'name', sortDesc: false,
      selectedId: args.packageId || null, checked: {},
      showImport: false, importText: '', importMessage: ''
    };
    var head = h('div', TOOLBAR, null, body);
    h('span', 'font-size:22px;', '📦', head);
    h('span', 'font-weight:800;font-size:16px;', '套件管理員', head);
    var search = h('input', INPUT + 'flex:1;min-width:120px;', null, head);
    search.type = 'search';
    search.placeholder = '篩選已安裝套件…';
    btn('🛍️ 商店', head, function () {
      if (KOS.openApp) KOS.openApp('os2-store');
    });
    var toolbar = h('div', TOOLBAR + 'padding-top:0;', null, body);
    var main = h('div', 'flex:1;overflow:auto;padding:12px;', null, body);
    var foot = h('div', STATUSBAR, null, body);

    function selectedIds() {
      return keysOf(state.checked).filter(function (id) {
        return state.checked[id] && isInstalled(id);
      });
    }
    function renderToolbar() {
      toolbar.innerHTML = '';
      var snap = loadSnapshot();
      var rollbackBtn = btn('↩️ 還原上一步', toolbar, function () {
        var current = loadSnapshot();
        if (!current) return;
        confirmBox(win, '還原快照',
          '確定要還原至「' + current.label + '」（' + fmtDate(current.at) + '）嗎？\n' +
          '還原前會再建立一份快照，可再次還原回來。', '還原', function () {
            rollback();
            state.checked = {};
            render();
          });
      }, snap ? snap.label + ' · ' + fmtDate(snap.at) : '沒有快照');
      rollbackBtn.disabled = !snap;
      if (!snap) rollbackBtn.style.opacity = '.45';
      btn('⬆ 檢查更新', toolbar, function () {
        var updates = checkUpdates();
        notify('更新檢查', updates.length
          ? '有 ' + updates.length + ' 個套件可更新。'
          : '所有套件皆為最新版本。', '⬆️');
        render();
      });
      btn('✅ 驗證完整性', toolbar, function () {
        var report = verifyInstalled();
        if (report.ok) {
          notify('驗證通過', '共檢查 ' + report.checked + ' 個套件，檔案完整。', '✅');
        } else {
          confirmBox(win, '發現損壞的套件',
            report.broken.map(function (r) {
              return '• ' + r.name + '：' +
                (r.missingFiles.length ? '缺少 ' + r.missingFiles.length + ' 個檔案 ' : '') +
                (r.depsMissing.length ? '缺少依賴 ' + r.depsMissing.join('、') : '');
            }).join('\n') + '\n\n要自動修復嗎？', '修復', function () {
              report.broken.forEach(function (r) { repairPackage(r.id); });
              notify('修復完成', '已修復 ' + report.broken.length + ' 個套件。', '🛠️');
              render();
            });
        }
      });
      btn('🧹 清理孤立函式庫', toolbar, function () {
        var orphans = orphanLibraries();
        if (!orphans.length) {
          notify('無需清理', '沒有孤立的函式庫套件。', '🧹');
          return;
        }
        confirmBox(win, '清理孤立函式庫',
          '將移除：' + orphans.map(function (id) {
            var p = getPackage(id);
            return p ? p.name : id;
          }).join('、'), '清理', function () {
            pruneOrphans();
            render();
          });
      });
      btn('📤 匯出清單', toolbar, function () {
        state.showImport = true;
        state.importText = exportList();
        var saved = saveExportToFile();
        state.importMessage = saved.ok
          ? '已匯出至 ' + saved.path + '，也可複製下方 JSON 分享你的安裝組合。'
          : '匯出檔案失敗，可複製下方 JSON。';
        render();
      });
      btn('📥 匯入清單', toolbar, function () {
        state.showImport = !state.showImport;
        state.importMessage = '貼上套件清單 JSON 後按「驗證」或「匯入」。';
        render();
      });
      var checked = selectedIds();
      if (checked.length) {
        btn('🗑️ 移除所選 (' + checked.length + ')', toolbar, function () {
          confirmBox(win, '批量移除',
            '確定要移除 ' + checked.length + ' 個套件嗎？依賴它們的套件也會連帶移除。',
            '移除', function () {
              takeSnapshot('批量移除前');
              checked.forEach(function (id) {
                uninstall(id, { cascade: true, skipSnapshot: true, quiet: true });
              });
              appendLog('bulk-uninstall', { ids: checked });
              state.checked = {};
              render();
            });
        }, null, BTN_DANGER);
      }
    }
    function renderSummary(parent) {
      var report = storageReport();
      var updates = checkUpdates();
      var row = h('div', 'display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:12px;', null, parent);
      [
        ['📦 已安裝', report.count + ' 個套件'],
        ['💾 總容量', fmtKB(report.totalKB) + ' / ' + fmtKB(report.quotaKB) + '（示意）'],
        ['⬆ 可用更新', updates.length + ' 個'],
        ['🧩 自動安裝', report.autoInstalled + ' 個依賴套件']
      ].forEach(function (pair) {
        var card = h('div', CARD, null, row);
        h('div', 'font-size:12px;opacity:.75;', pair[0], card);
        h('div', 'font-size:17px;font-weight:800;margin-top:3px;', pair[1], card);
      });
      var chartCard = h('div', CARD + 'margin-bottom:12px;', null, parent);
      h('div', 'font-weight:700;margin-bottom:6px;', '各分類容量（示意）', chartCard);
      var canvas = h('canvas', 'width:100%;max-width:640px;display:block;', null, chartCard);
      canvas.width = 640;
      canvas.height = Math.max(60, keysOf(report.byCategory).length * 38 + 16);
      drawStorageChart(canvas, report);
      if (report.largest.length) {
        h('div', 'font-size:12px;opacity:.8;margin-top:6px;',
          '最大套件：' + report.largest.map(function (e) {
            return e.icon + ' ' + e.name + ' ' + fmtKB(e.sizeKB);
          }).join(' · '), chartCard);
      }
    }
    function renderTable(parent) {
      var list = installedList().filter(function (e) {
        if (!state.query) return true;
        var q = state.query.toLowerCase();
        return (e.id + ' ' + e.name + ' ' + e.category).toLowerCase().indexOf(q) >= 0;
      });
      list.sort(function (a, b) {
        var va = a[state.sortKey], vb = b[state.sortKey];
        var cmp = typeof va === 'number' ? va - vb
          : (String(va) < String(vb) ? -1 : (String(va) > String(vb) ? 1 : 0));
        return state.sortDesc ? -cmp : cmp;
      });
      if (!list.length) {
        h('div', CARD + 'text-align:center;padding:26px;opacity:.85;',
          installedList().length ? '沒有符合篩選的套件。'
            : '尚未安裝任何套件。點右上角「商店」去逛逛吧。', parent);
        return;
      }
      var table = h('table', 'width:100%;border-collapse:collapse;font-size:13px;', null, parent);
      var thead = h('tr', null, null, table);
      h('th', 'padding:6px;border-bottom:2px solid rgba(128,128,128,.4);width:28px;', '', thead);
      [['name', '名稱'], ['version', '版本'], ['category', '分類'],
       ['sizeKB', '容量'], ['installedAt', '安裝時間'], ['lastUsedAt', '最後使用']
      ].forEach(function (col) {
        var th = h('th', 'text-align:left;padding:6px;cursor:pointer;' +
          'border-bottom:2px solid rgba(128,128,128,.4);white-space:nowrap;',
          col[1] + (state.sortKey === col[0] ? (state.sortDesc ? ' ▼' : ' ▲') : ''), thead);
        th.addEventListener('click', function () {
          if (state.sortKey === col[0]) state.sortDesc = !state.sortDesc;
          else { state.sortKey = col[0]; state.sortDesc = false; }
          render();
        });
      });
      h('th', 'padding:6px;border-bottom:2px solid rgba(128,128,128,.4);', '操作', thead);
      list.forEach(function (entry) {
        var latest = latestVersionFor(entry.id);
        var hasUpdate = latest && compareVersions(latest, entry.version) > 0;
        var tr = h('tr', 'cursor:pointer;' +
          (state.selectedId === entry.id ? 'background:rgba(47,111,237,.14);' : ''), null, table);
        var checkCell = h('td', 'padding:6px;border-bottom:1px solid rgba(128,128,128,.25);', null, tr);
        var checkbox = h('input', null, null, checkCell);
        checkbox.type = 'checkbox';
        checkbox.checked = !!state.checked[entry.id];
        checkbox.addEventListener('click', function (ev) { ev.stopPropagation(); });
        checkbox.addEventListener('change', function () {
          state.checked[entry.id] = checkbox.checked;
          render();
        });
        var nameCell = h('td', 'padding:6px;border-bottom:1px solid rgba(128,128,128,.25);', null, tr);
        h('span', null, entry.icon + ' ' + entry.name, nameCell);
        if (entry.auto) h('span', CHIP, '依賴', nameCell);
        if (hasUpdate) h('span', CHIP + 'color:#e8a33d;border-color:#e8a33d;', '⬆ ' + latest, nameCell);
        h('div', 'font-size:11px;opacity:.65;', entry.id, nameCell);
        [entry.version, entry.category, fmtKB(entry.sizeKB),
         fmtDay(entry.installedAt), fmtDay(entry.lastUsedAt)
        ].forEach(function (value) {
          h('td', 'padding:6px;border-bottom:1px solid rgba(128,128,128,.25);white-space:nowrap;',
            String(value), tr);
        });
        var ops = h('td', 'padding:6px;border-bottom:1px solid rgba(128,128,128,.25);white-space:nowrap;', null, tr);
        btn('開啟', ops, function (ev) {
          ev.stopPropagation();
          openPackageApp(entry.id);
        });
        if (hasUpdate) {
          btn('更新', ops, function (ev) {
            ev.stopPropagation();
            updatePackage(entry.id);
            render();
          }, null, BTN_ON);
        }
        btn('移除', ops, function (ev) {
          ev.stopPropagation();
          var plan = uninstallPlan(entry.id);
          var message = '確定要移除「' + entry.name + '」嗎？釋放 ' + fmtKB(plan.freedKB) + '（示意）。';
          if (plan.dependents.length) {
            message += '\n\n⚠️ 連帶移除依賴者：' + plan.dependents.map(function (d) {
              var dp = getPackage(d);
              return dp ? dp.name : d;
            }).join('、');
          }
          confirmBox(win, '移除套件', message, '移除', function () {
            uninstall(entry.id, { cascade: true });
            delete state.checked[entry.id];
            render();
          });
        }, null, BTN_DANGER);
        tr.addEventListener('click', function () {
          state.selectedId = entry.id;
          render();
        });
      });
    }
    function renderDetailPanel(parent) {
      var id = state.selectedId;
      if (!id || !isInstalled(id)) return;
      var p = getPackage(id);
      var entry = installedEntry(id);
      var card = h('div', CARD + 'margin-top:14px;', null, parent);
      h('div', 'font-weight:800;font-size:15px;margin-bottom:8px;',
        (p ? p.icon + ' ' + p.name : id) + ' · ' + entry.version, card);
      var cols = h('div', 'display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;', null, card);
      var leftCol = h('div', null, null, cols);
      h('div', 'font-weight:700;margin-bottom:4px;', '依賴樹', leftCol);
      h('pre', 'font-size:12px;line-height:1.55;margin:0;white-space:pre-wrap;',
        renderTreeText(dependencyTree(id)), leftCol);
      h('div', 'font-weight:700;margin:12px 0 4px;', '反向依賴（誰依賴我）', leftCol);
      h('pre', 'font-size:12px;line-height:1.55;margin:0;white-space:pre-wrap;',
        reverseTreeText(id), leftCol);
      var rightCol = h('div', null, null, cols);
      h('div', 'font-weight:700;margin-bottom:4px;', '已安裝檔案（' + entry.files.length + '）', rightCol);
      entry.files.forEach(function (path) {
        var row = h('div', 'display:flex;gap:6px;align-items:center;font-size:12px;padding:2px 0;', null, rightCol);
        h('code', 'flex:1;word-break:break-all;', path, row);
        h('span', fsExists(path) ? 'color:#1e9e57;' : 'color:#d9534f;',
          fsExists(path) ? '✓' : '✗ 缺少', row);
        btn('開啟', row, function () { if (KOS.openFile) KOS.openFile(path); });
      });
      var ops = h('div', 'display:flex;gap:6px;flex-wrap:wrap;margin-top:12px;', null, rightCol);
      btn('🛠️ 修復檔案', ops, function () {
        repairPackage(id);
        notify('修復完成', (p ? p.name : id) + ' 檔案已重新寫入。', '🛠️');
        render();
      });
      btn('🛍️ 在商店查看', ops, function () {
        if (KOS.openApp) KOS.openApp('os2-store', { packageId: id });
      });
      btn('📋 複製 lockfile', ops, function () {
        var text = lockfileText();
        ensureDir('/home/user/Documents');
        fsWrite('/home/user/Documents/kavalan-packages.lock', text);
        notify('已寫入 lockfile', '/home/user/Documents/kavalan-packages.lock', '📋');
      });
    }
    function renderCleanup(parent) {
      var suggestions = cleanupSuggestions();
      if (!suggestions.length) return;
      h('h3', 'margin:18px 0 8px;', '🧹 清理建議', parent);
      suggestions.slice(0, 5).forEach(function (s) {
        var row = h('div', CARD + 'display:flex;align-items:center;gap:10px;margin-bottom:8px;padding:8px 10px;', null, parent);
        h('span', 'font-size:20px;', s.icon, row);
        var info = h('div', 'flex:1;', null, row);
        h('div', 'font-weight:600;font-size:13px;', s.name + ' · ' + fmtKB(s.sizeKB), info);
        h('div', 'font-size:12px;opacity:.8;', s.reason, info);
        btn('移除', row, function () {
          confirmBox(win, '移除套件', '確定要移除「' + s.name + '」嗎？', '移除', function () {
            uninstall(s.id, { cascade: true });
            render();
          });
        }, null, BTN_DANGER);
      });
    }
    function renderImportExport(parent) {
      if (!state.showImport) return;
      var card = h('div', CARD + 'margin-top:14px;', null, parent);
      h('div', 'font-weight:700;margin-bottom:6px;', '匯入／匯出套件清單（JSON）', card);
      if (state.importMessage) {
        h('div', 'font-size:12px;opacity:.85;margin-bottom:8px;line-height:1.5;',
          state.importMessage, card);
      }
      var area = h('textarea', INPUT + 'width:100%;height:150px;font-family:monospace;' +
        'font-size:12px;resize:vertical;', null, card);
      area.value = state.importText;
      area.placeholder = '{"format":"kavalan-packages/1","packages":[{"id":"os2-calendar"}]}';
      area.addEventListener('input', function () { state.importText = area.value; });
      var row = h('div', 'display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;', null, card);
      btn('驗證', row, function () {
        var result = validateImport(state.importText);
        state.importMessage = result.ok
          ? '✅ 驗證通過：' + result.entries.length + ' 個套件' +
            (result.warnings.length ? '；警告：' + result.warnings.join('；') : '')
          : '❌ 驗證失敗：' + result.errors.join('；');
        render();
      });
      btn('📥 合併匯入', row, function () {
        var result = importList(state.importText, { mode: 'merge' });
        state.importMessage = result.ok
          ? '✅ 匯入完成，安裝 ' + result.installed.length + ' 個套件。'
          : '❌ 匯入失敗：' + result.error;
        render();
      }, null, BTN_GOOD);
      btn('♻️ 取代匯入', row, function () {
        confirmBox(win, '取代匯入',
          '將安裝清單中的套件，並移除清單外且無人依賴的套件。確定嗎？', '取代匯入',
          function () {
            var result = importList(state.importText, { mode: 'replace' });
            state.importMessage = result.ok
              ? '✅ 取代匯入完成，安裝 ' + result.installed.length +
                ' 個、移除 ' + result.removed.length + ' 個。'
              : '❌ 匯入失敗：' + result.error;
            render();
          });
      });
      btn('📤 重新產生匯出內容', row, function () {
        state.importText = exportList();
        render();
      });
      btn('關閉', row, function () { state.showImport = false; render(); });
    }
    function renderLog(parent) {
      var log = loadLog().slice(-12).reverse();
      h('h3', 'margin:18px 0 8px;', '交易紀錄', parent);
      if (!log.length) {
        h('div', 'font-size:13px;opacity:.75;', '尚無紀錄。安裝、移除、更新與還原都會記錄在這裡。', parent);
        return;
      }
      var labels = {
        install: '安裝', uninstall: '移除', update: '更新', 'update-all': '全部更新',
        rollback: '還原', import: '匯入', repair: '修復', prune: '清理',
        'install-failed': '安裝失敗', 'bulk-uninstall': '批量移除'
      };
      log.forEach(function (entry) {
        var detail = entry.detail || {};
        var summary = detail.requested
          ? (Array.isArray(detail.requested) ? detail.requested.join('、') : detail.requested)
          : (detail.id || detail.label || (detail.ids || []).join('、') || '');
        var row = h('div', 'display:flex;gap:10px;font-size:12px;padding:3px 0;' +
          'border-bottom:1px solid rgba(128,128,128,.2);', null, parent);
        h('span', 'opacity:.7;flex:0 0 auto;', fmtDate(entry.at), row);
        h('span', 'font-weight:700;flex:0 0 auto;', labels[entry.type] || entry.type, row);
        h('span', 'opacity:.9;word-break:break-all;', String(summary), row);
      });
      btn('清除紀錄', parent, function () { clearLog(); render(); }).style.marginTop = '8px';
    }
    function render() {
      renderToolbar();
      main.innerHTML = '';
      renderSummary(main);
      renderTable(main);
      renderDetailPanel(main);
      renderImportExport(main);
      renderCleanup(main);
      renderLog(main);
      var report = storageReport();
      foot.innerHTML = '';
      h('span', null, '已安裝 ' + report.count + ' 個 · ' + fmtKB(report.totalKB) +
        '（示意配額使用 ' + report.usedPct + '%）', foot);
      var snap = loadSnapshot();
      h('span', null, snap ? '快照：' + snap.label : '尚無快照', foot);
      h('span', null, '交易紀錄 ' + loadLog().length + ' 筆', foot);
    }
    search.addEventListener('input', function () {
      state.query = search.value;
      render();
      search.focus();
    });
    var off = null;
    try {
      if (KOS.bus && KOS.bus.on) {
        off = KOS.bus.on('os2:packages:changed', function () { render(); });
      }
    } catch (e) { /* ignore */ }
    if (win.onClose && off) win.onClose(function () { off(); });
    render();
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                          */
  /* ------------------------------------------------------------------ */

  KOS.os2 = KOS.os2 || {};
  KOS.os2.packages = {
    catalog: CATALOG,
    categories: CATEGORIES.slice(),
    kindLabels: clone(KIND_LABELS),
    sorts: keysOf(SORTS).map(function (key) { return { id: key, label: SORTS[key].label }; }),
    appsRoot: APPS_ROOT,
    quotaKB: QUOTA_KB,
    /* catalog queries */
    getPackage: getPackage,
    listPackages: listPackages,
    catalogCategories: catalogCategories,
    catalogTags: catalogTags,
    catalogStats: catalogStats,
    search: searchPackages,
    featured: featuredPackages,
    similar: similarPackages,
    recommendations: recommendations,
    popularityScore: popularityScore,
    changelogFor: changelogFor,
    reviewsFor: reviewsFor,
    screenshotPalettes: screenshotPalettes,
    validateCatalog: validateCatalog,
    packageSummary: packageSummary,
    /* semver */
    parseVersion: parseVersion,
    formatVersion: formatVersion,
    isValidVersion: isValidVersion,
    compareVersions: compareVersions,
    bumpVersion: bumpVersion,
    versionDiffType: versionDiffType,
    satisfies: satisfies,
    sortVersions: sortVersions,
    maxSatisfying: maxSatisfying,
    /* resolver */
    resolveInstall: resolveInstall,
    uninstallPlan: uninstallPlan,
    dependentsOf: dependentsOf,
    transitiveDependents: transitiveDependents,
    dependenciesOf: dependenciesOf,
    dependencyTree: dependencyTree,
    renderTreeText: renderTreeText,
    reverseTreeText: reverseTreeText,
    /* installed state + transactions */
    loadInstalled: loadInstalled,
    isInstalled: isInstalled,
    installedEntry: installedEntry,
    installedVersion: installedVersion,
    installedList: installedList,
    touchPackage: touchPackage,
    install: install,
    uninstall: uninstall,
    installWithProgress: installWithProgress,
    uninstallWithProgress: uninstallWithProgress,
    checkUpdates: checkUpdates,
    latestVersionFor: latestVersionFor,
    updatePackage: updatePackage,
    updateAll: updateAll,
    updateHistory: updateHistory,
    rollback: rollback,
    loadSnapshot: loadSnapshot,
    takeSnapshot: takeSnapshot,
    loadLog: loadLog,
    clearLog: clearLog,
    /* payloads + launchers */
    packageDir: packageDir,
    manifestFor: manifestFor,
    filesForPackage: filesForPackage,
    launcherAppId: launcherAppId,
    registerLauncher: registerLauncher,
    unregisterLauncher: unregisterLauncher,
    restoreLaunchers: restoreLaunchers,
    openPackageApp: openPackageApp,
    /* storage / maintenance / sharing */
    storageReport: storageReport,
    cleanupSuggestions: cleanupSuggestions,
    orphanLibraries: orphanLibraries,
    pruneOrphans: pruneOrphans,
    verifyInstalled: verifyInstalled,
    repairPackage: repairPackage,
    exportList: exportList,
    validateImport: validateImport,
    importList: importList,
    lockfileText: lockfileText,
    saveExportToFile: saveExportToFile,
    loadImportFromFile: loadImportFromFile,
    /* formatting helpers reused by other os2 modules */
    fmtKB: fmtKB,
    fmtNum: fmtNum,
    starsText: starsText
  };

  if (typeof document === 'undefined' || !KOS.registerApp) return;

  KOS.registerApp({
    id: 'os2-store',
    name: '應用程式商店',
    icon: '🛍️',
    category: '系統',
    width: 980,
    height: 640,
    single: true,
    open: openStore
  });
  KOS.registerApp({
    id: 'os2-packages',
    name: '套件管理員',
    icon: '📦',
    category: '系統',
    width: 920,
    height: 640,
    single: true,
    open: openPackageManager
  });
  /* Re-register launchers for content packs installed in a previous session. */
  restoreLaunchers();
})();
