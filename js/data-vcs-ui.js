/* WhiskyBoss Everything — data-vcs-ui.js
   版本控制（git-like VCS）圖形介面：工作區編輯、暫存、提交、分支、合併衝突
   處理、歷史圖（SVG lanes）、blame、stash、標籤、模擬遠端、VFS 同步與
   repo JSON 匯出／匯入。
   引擎由 KOS.data.vcs 提供（init/deserialize 與 repo 物件方法）；本檔對引擎
   回傳形狀做防禦性正規化，並在引擎缺席時內建一個相容的 fallback repo，
   使介面在任何 script 載入順序下都能運作。零外部相依、zh-TW 介面。
   樣式自給自足（注入 <style>，class 一律 data-vcs- 前綴），不依賴 css/data.css。
   可在 Node vm 以 stub KOS 載入（DOM／註冊有 guard）。 */
globalThis.KOS = globalThis.KOS || {};

(function () {
  'use strict';

  var KOS = globalThis.KOS;
  KOS.data = KOS.data || {};

  /* ================================================================== */
  /* 小工具                                                              */
  /* ================================================================== */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function isObj(v) { return v !== null && typeof v === 'object'; }
  function asArray(v) {
    if (Array.isArray(v)) return v;
    if (v == null) return [];
    if (isObj(v)) {
      var keys = ['items', 'list', 'entries', 'files', 'commits', 'nodes',
        'branches', 'tags', 'stashes', 'lines', 'ops', 'results'];
      for (var i = 0; i < keys.length; i++) {
        if (Array.isArray(v[keys[i]])) return v[keys[i]];
      }
      return Object.keys(v).map(function (k) {
        var val = v[k];
        if (isObj(val) && val.path === undefined && val.name === undefined) {
          var copy = {};
          for (var p in val) copy[p] = val[p];
          copy.path = k;
          return copy;
        }
        return val;
      });
    }
    return [v];
  }
  function str(v, fallback) {
    if (v == null) return fallback || '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    return fallback || '';
  }
  function pick(obj, names, fallback) {
    if (!isObj(obj)) return fallback;
    for (var i = 0; i < names.length; i++) {
      if (obj[names[i]] !== undefined && obj[names[i]] !== null) return obj[names[i]];
    }
    return fallback;
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function fmtDate(t) {
    if (t == null || t === '') return '—';
    var d = (t instanceof Date) ? t : new Date(typeof t === 'number' && t < 1e12 ? t * 1000 : t);
    if (isNaN(d.getTime())) return str(t, '—');
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function fmtRel(t) {
    if (t == null || t === '') return '';
    var ms = (t instanceof Date) ? t.getTime()
      : (typeof t === 'number' ? (t < 1e12 ? t * 1000 : t) : new Date(t).getTime());
    if (!isFinite(ms)) return '';
    var diff = Date.now() - ms;
    if (diff < 0) return '未來';
    var min = Math.floor(diff / 60000);
    if (min < 1) return '剛剛';
    if (min < 60) return min + ' 分鐘前';
    var hr = Math.floor(min / 60);
    if (hr < 24) return hr + ' 小時前';
    var day = Math.floor(hr / 24);
    if (day < 30) return day + ' 天前';
    var mon = Math.floor(day / 30);
    if (mon < 12) return mon + ' 個月前';
    return Math.floor(mon / 12) + ' 年前';
  }
  function fmtBytes(n) {
    if (n == null || !isFinite(n)) return '—';
    if (n < 1024) return n + ' B';
    var units = ['KB', 'MB', 'GB'];
    var v = n / 1024, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' ' + units[i];
  }
  function shortId(id) {
    var s = str(id);
    return s.length > 8 ? s.slice(0, 8) : (s || '—');
  }
  function hashHue(s) {
    var h = 0, strv = str(s);
    for (var i = 0; i < strv.length; i++) h = ((h << 5) - h + strv.charCodeAt(i)) | 0;
    return Math.abs(h) % 360;
  }
  function laneColor(lane) {
    var palette = ['#4da3ff', '#f0b429', '#3fb68b', '#e5534b', '#b083f0',
      '#39c5cf', '#f778ba', '#a5d6a7', '#ffb74d', '#90a4ae'];
    return palette[Math.abs(lane | 0) % palette.length];
  }
  function baseName(path) {
    var p = str(path).replace(/\/+$/, '');
    var idx = p.lastIndexOf('/');
    return idx >= 0 ? p.slice(idx + 1) : p;
  }
  function dirName(path) {
    var p = str(path);
    var idx = p.lastIndexOf('/');
    return idx >= 0 ? p.slice(0, idx) : '';
  }
  function cleanPath(path) {
    return str(path).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
      .replace(/\/{2,}/g, '/').trim();
  }
  function fileIcon(path) {
    var ext = (baseName(path).split('.').pop() || '').toLowerCase();
    var map = {
      js: '🟨', ts: '🟦', json: '🧩', md: '📝', txt: '📄', html: '🌐',
      css: '🎨', py: '🐍', rb: '💎', go: '🐹', rs: '🦀', java: '☕',
      c: '🔧', cpp: '🔧', h: '🔧', sh: '🐚', yml: '⚙️', yaml: '⚙️',
      toml: '⚙️', png: '🖼️', jpg: '🖼️', svg: '🖼️', gif: '🖼️',
      csv: '📊', sql: '🗄️', lock: '🔒', gitignore: '🙈'
    };
    if (baseName(path) === '.gitignore') return '🙈';
    return map[ext] || '📄';
  }
  function debounce(fn, ms) {
    var timer = null;
    return function () {
      var args = arguments, self = this;
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () { timer = null; fn.apply(self, args); }, ms);
    };
  }
  function safe(fn, fallback) {
    try {
      var v = fn();
      return v === undefined ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }
  function errMsg(e) {
    if (!e) return '未知錯誤';
    return str(e.message || e, '未知錯誤');
  }

  /* KOS 服務防禦性包裝 */
  function notify(title, body, icon) {
    try { if (KOS.notify) KOS.notify(title, body, icon || '🌿'); } catch (e) { /* ignore */ }
  }
  function storageGet(key, fallback) {
    try {
      if (KOS.storage && KOS.storage.get) {
        var v = KOS.storage.get(key, fallback);
        return v === undefined ? fallback : v;
      }
    } catch (e) { /* ignore */ }
    return fallback;
  }
  function storageSet(key, value) {
    try {
      if (KOS.storage && KOS.storage.set) { KOS.storage.set(key, value); return true; }
    } catch (e) { /* quota 等 */ }
    return false;
  }
  function storageRemove(key) {
    try { if (KOS.storage && KOS.storage.remove) KOS.storage.remove(key); }
    catch (e) { /* ignore */ }
  }
  function fs() { return KOS.fs || null; }
  function fsList(path) {
    return safe(function () { return (fs() && fs().list(path)) || []; }, []);
  }
  function fsExists(path) {
    return safe(function () { return !!(fs() && fs().exists(path)); }, false);
  }
  function fsRead(path) {
    if (!fs() || !fs().read) throw new Error('虛擬檔案系統不可用');
    return fs().read(path);
  }
  function fsWrite(path, content) {
    if (!fs() || !fs().write) throw new Error('虛擬檔案系統不可用');
    var dir = dirName(path);
    if (dir && !fsExists(dir) && fs().mkdir) {
      try { fs().mkdir(dir, true); } catch (e) { /* write 可能自行建目錄 */ }
    }
    return fs().write(path, content);
  }
  /* 遞迴掃描 VFS（深度與數量上限，避免失控） */
  function fsScan(root, maxDepth, maxItems) {
    var out = [];
    function walk(dir, depth) {
      if (depth > maxDepth || out.length >= maxItems) return;
      var entries = fsList(dir);
      for (var i = 0; i < entries.length && out.length < maxItems; i++) {
        var e = entries[i];
        var p = e.path || ((dir === '/' ? '' : dir) + '/' + e.name);
        out.push({ path: p, name: e.name, type: e.type, size: e.size });
        if (e.type === 'dir') walk(p, depth + 1);
      }
    }
    walk(root || '/home/user', 0);
    return out;
  }

  /* ================================================================== */
  /* 行差異（diff）— 引擎 KOS.data.diff 缺席時的自備實作                  */
  /* ================================================================== */

  function splitLines(text) {
    if (text == null) return [];
    var s = String(text);
    if (s === '') return [];
    var lines = s.split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines.map(function (l) { return l.replace(/\r$/, ''); });
  }
  /* LCS 動態規劃；過大輸入退化為前後綴修剪 + 整段增刪，避免 O(n²) 爆炸 */
  function diffLinesOwn(before, after) {
    var a = splitLines(before), b = splitLines(after);
    var ops = [];
    var start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    var endA = a.length, endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
    var i;
    for (i = 0; i < start; i++) {
      ops.push({ type: 'ctx', text: a[i], oldLine: i + 1, newLine: i + 1 });
    }
    var midA = a.slice(start, endA), midB = b.slice(start, endB);
    if (midA.length * midB.length > 400000) {
      midA.forEach(function (l, k) {
        ops.push({ type: 'del', text: l, oldLine: start + k + 1, newLine: null });
      });
      midB.forEach(function (l, k) {
        ops.push({ type: 'add', text: l, oldLine: null, newLine: start + k + 1 });
      });
    } else if (midA.length || midB.length) {
      var n = midA.length, m = midB.length;
      var dp = [];
      for (i = 0; i <= n; i++) { dp.push(new Array(m + 1).fill(0)); }
      for (i = n - 1; i >= 0; i--) {
        for (var j = m - 1; j >= 0; j--) {
          dp[i][j] = midA[i] === midB[j]
            ? dp[i + 1][j + 1] + 1
            : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      var x = 0, y = 0;
      while (x < n && y < m) {
        if (midA[x] === midB[y]) {
          ops.push({ type: 'ctx', text: midA[x], oldLine: start + x + 1, newLine: start + y + 1 });
          x++; y++;
        } else if (dp[x + 1][y] >= dp[x][y + 1]) {
          ops.push({ type: 'del', text: midA[x], oldLine: start + x + 1, newLine: null });
          x++;
        } else {
          ops.push({ type: 'add', text: midB[y], oldLine: null, newLine: start + y + 1 });
          y++;
        }
      }
      while (x < n) {
        ops.push({ type: 'del', text: midA[x], oldLine: start + x + 1, newLine: null });
        x++;
      }
      while (y < m) {
        ops.push({ type: 'add', text: midB[y], oldLine: null, newLine: start + y + 1 });
        y++;
      }
    }
    for (i = endA; i < a.length; i++) {
      ops.push({
        type: 'ctx', text: a[i], oldLine: i + 1,
        newLine: endB + (i - endA) + 1
      });
    }
    return ops;
  }
  function diffLines(before, after) {
    var engine = KOS.data && KOS.data.diff;
    if (engine && typeof engine.diffLines === 'function') {
      var got = safe(function () { return engine.diffLines(before, after); }, null);
      var norm = normalizeOps(got);
      if (norm) return norm;
    }
    return diffLinesOwn(before, after);
  }
  /* 把各種 diff 形狀（unified 字串 / ops 陣列 / hunks / {before,after}）
     正規化為 [{type:'add'|'del'|'ctx', text, oldLine, newLine}]；無法辨識回 null */
  function normalizeOps(raw) {
    if (raw == null) return null;
    if (typeof raw === 'string') return parseUnified(raw);
    if (isObj(raw) && !Array.isArray(raw)) {
      if (raw.before !== undefined || raw.after !== undefined) {
        return diffLinesOwn(raw.before || '', raw.after || '');
      }
      if (typeof raw.diff === 'string') return parseUnified(raw.diff);
      if (typeof raw.text === 'string' && /^(@@|diff |---|\+\+\+)/m.test(raw.text)) {
        return parseUnified(raw.text);
      }
      var inner = raw.ops || raw.lines || raw.hunks || raw.changes;
      if (inner) return normalizeOps(inner);
      return null;
    }
    if (!Array.isArray(raw)) return null;
    if (!raw.length) return [];
    /* hunks：[{lines:[...]}, ...] */
    if (isObj(raw[0]) && Array.isArray(raw[0].lines) && raw[0].type === undefined) {
      var flat = [];
      raw.forEach(function (h) {
        (h.lines || []).forEach(function (l) { flat.push(l); });
      });
      return normalizeOps(flat);
    }
    var ops = [];
    var oldNo = 1, newNo = 1;
    for (var i = 0; i < raw.length; i++) {
      var item = raw[i];
      if (typeof item === 'string') {
        var c = item.charAt(0);
        if (c === '+' && item.slice(0, 3) !== '+++') {
          ops.push({ type: 'add', text: item.slice(1), oldLine: null, newLine: newNo++ });
        } else if (c === '-' && item.slice(0, 3) !== '---') {
          ops.push({ type: 'del', text: item.slice(1), oldLine: oldNo++, newLine: null });
        } else if (c === '@') {
          var mm = /@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(item);
          if (mm) { oldNo = parseInt(mm[1], 10); newNo = parseInt(mm[2], 10); }
          ops.push({ type: 'hunk', text: item, oldLine: null, newLine: null });
        } else {
          ops.push({
            type: 'ctx', text: c === ' ' ? item.slice(1) : item,
            oldLine: oldNo++, newLine: newNo++
          });
        }
        continue;
      }
      if (!isObj(item)) continue;
      var t = str(pick(item, ['type', 'kind', 'op', 'action'], 'ctx')).toLowerCase();
      var type = 'ctx';
      if (t === 'add' || t === 'insert' || t === 'added' || t === '+' || t === 'ins') type = 'add';
      else if (t === 'del' || t === 'delete' || t === 'removed' || t === '-' || t === 'remove') type = 'del';
      else if (t === 'hunk' || t === 'header') type = 'hunk';
      var text = str(pick(item, ['text', 'line', 'content', 'value'], ''));
      var oLine = pick(item, ['oldLine', 'oldNo', 'old_line', 'aLine'], null);
      var nLine = pick(item, ['newLine', 'newNo', 'new_line', 'bLine'], null);
      if (type === 'add') {
        ops.push({ type: type, text: text, oldLine: null, newLine: nLine == null ? newNo : nLine });
        newNo = (nLine == null ? newNo : nLine) + 1;
      } else if (type === 'del') {
        ops.push({ type: type, text: text, oldLine: oLine == null ? oldNo : oLine, newLine: null });
        oldNo = (oLine == null ? oldNo : oLine) + 1;
      } else if (type === 'hunk') {
        ops.push({ type: type, text: text, oldLine: null, newLine: null });
      } else {
        ops.push({
          type: type, text: text,
          oldLine: oLine == null ? oldNo : oLine,
          newLine: nLine == null ? newNo : nLine
        });
        oldNo = (oLine == null ? oldNo : oLine) + 1;
        newNo = (nLine == null ? newNo : nLine) + 1;
      }
    }
    return ops;
  }
  function parseUnified(text) {
    var lines = String(text).split('\n');
    var ops = [];
    var oldNo = 1, newNo = 1, inHunk = false;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (/^@@/.test(line)) {
        var mm = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
        if (mm) { oldNo = parseInt(mm[1], 10); newNo = parseInt(mm[2], 10); }
        inHunk = true;
        ops.push({ type: 'hunk', text: line, oldLine: null, newLine: null });
        continue;
      }
      if (/^(diff |index |--- |\+\+\+ |new file|deleted file|similarity|rename )/.test(line)) {
        continue;
      }
      if (!inHunk && line === '') continue;
      var c = line.charAt(0);
      if (c === '+') {
        ops.push({ type: 'add', text: line.slice(1), oldLine: null, newLine: newNo++ });
      } else if (c === '-') {
        ops.push({ type: 'del', text: line.slice(1), oldLine: oldNo++, newLine: null });
      } else if (c === '\\') {
        ops.push({ type: 'hunk', text: line, oldLine: null, newLine: null });
      } else {
        ops.push({
          type: 'ctx', text: c === ' ' ? line.slice(1) : line,
          oldLine: oldNo++, newLine: newNo++
        });
      }
    }
    /* 去掉尾端空白 ctx（split 產生） */
    while (ops.length && ops[ops.length - 1].type === 'ctx' &&
           ops[ops.length - 1].text === '') ops.pop();
    return ops;
  }
  function opsStats(ops) {
    var add = 0, del = 0;
    (ops || []).forEach(function (o) {
      if (o.type === 'add') add++;
      else if (o.type === 'del') del++;
    });
    return { add: add, del: del };
  }
  /* 渲染彩色 diff；context 過長時摺疊（showAll 展開） */
  function renderOpsHTML(ops, opts) {
    opts = opts || {};
    var engine = KOS.data && KOS.data.diff;
    /* 預設自渲染（樣式自給自足）；opts.engine 時才委派引擎的 renderOpsHTML */
    if (opts.engine && engine && typeof engine.renderOpsHTML === 'function') {
      var html = safe(function () { return engine.renderOpsHTML(ops, opts); }, null);
      if (typeof html === 'string' && html) return html;
    }
    if (!ops || !ops.length) {
      return '<div class="data-vcs-empty">（無差異）</div>';
    }
    var stats = opsStats(ops);
    if (!stats.add && !stats.del) {
      return '<div class="data-vcs-empty">（內容相同，無增刪行）</div>';
    }
    var rows = [];
    var ctxRun = [];
    function flushCtx(isTail) {
      if (!ctxRun.length) return;
      var keep = opts.showAll ? ctxRun.length : 3;
      var head = isTail ? [] : ctxRun.slice(0, keep);
      var tail = isTail ? ctxRun.slice(-keep) : [];
      var hidden = ctxRun.length - head.length - tail.length;
      head.forEach(pushRow);
      if (hidden > 0) {
        rows.push('<tr class="data-vcs-diff-fold"><td colspan="4">⋯ 摺疊 ' +
          hidden + ' 行未變更內容 ⋯</td></tr>');
      }
      tail.forEach(pushRow);
      ctxRun = [];
    }
    function pushRow(o) {
      var sign = o.type === 'add' ? '+' : (o.type === 'del' ? '−' : ' ');
      var cls = 'data-vcs-diff-' + o.type;
      rows.push('<tr class="' + cls + '">' +
        '<td class="data-vcs-diff-no">' + (o.oldLine == null ? '' : o.oldLine) + '</td>' +
        '<td class="data-vcs-diff-no">' + (o.newLine == null ? '' : o.newLine) + '</td>' +
        '<td class="data-vcs-diff-sign">' + sign + '</td>' +
        '<td class="data-vcs-diff-text">' + (esc(o.text) || '&nbsp;') + '</td></tr>');
    }
    ops.forEach(function (o) {
      if (o.type === 'ctx') { ctxRun.push(o); return; }
      if (o.type === 'hunk') {
        flushCtx(false);
        rows.push('<tr class="data-vcs-diff-hunk"><td colspan="4">' +
          esc(o.text) + '</td></tr>');
        return;
      }
      flushCtx(false);
      pushRow(o);
    });
    flushCtx(true);
    return '<div class="data-vcs-diff-stats"><span class="data-vcs-add">+' +
      stats.add + '</span> <span class="data-vcs-del">−' + stats.del + '</span></div>' +
      '<table class="data-vcs-diff-table"><tbody>' + rows.join('') + '</tbody></table>';
  }

  /* ================================================================== */
  /* Fallback repo — KOS.data.vcs 缺席時使用的相容引擎                     */
  /* 快照式提交（tree: path→content）、index 暫存、三方合併、模擬遠端。   */
  /* ================================================================== */

  var fallbackCounter = 0;
  function makeId(seed) {
    fallbackCounter++;
    var base = str(seed) + '|' + Date.now() + '|' + fallbackCounter + '|' +
      Math.random().toString(36).slice(2);
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    for (var i = 0; i < base.length; i++) {
      h1 = Math.imul(h1 ^ base.charCodeAt(i), 0x01000193) >>> 0;
      h2 = Math.imul(h2 + base.charCodeAt(i) * (i + 7), 0x85ebca6b) >>> 0;
    }
    return ('0000000' + h1.toString(16)).slice(-8) +
      ('0000000' + h2.toString(16)).slice(-8) +
      ('0000' + (fallbackCounter % 65536).toString(16)).slice(-4);
  }
  function cloneTree(tree) {
    var out = {};
    Object.keys(tree || {}).forEach(function (k) { out[k] = tree[k]; });
    return out;
  }
  function treesEqual(a, b) {
    var ka = Object.keys(a || {}), kb = Object.keys(b || {});
    if (ka.length !== kb.length) return false;
    return ka.every(function (k) { return a[k] === b[k]; });
  }

  function createFallbackRepo(name) {
    var repo = {
      isFallback: true,
      name: str(name, '未命名儲存庫'),
      working: {},          /* path → content（工作區） */
      index: {},            /* path → content | null（已暫存，null=刪除） */
      commits: {},          /* id → commit */
      branchesMap: { main: null },
      head: 'main',
      tagsMap: {},          /* name → commitId */
      stashStack: [],
      remote: null,         /* {name,url,branchesMap,commits} 模擬遠端（示意） */
      pendingMerge: null,   /* {from, base, conflicts:{path:{base,ours,theirs}}} */
      authorName: 'WhiskyBoss 使用者',
      authorEmail: 'user@kavalan.local'
    };

    function headId() { return repo.branchesMap[repo.head] || null; }
    function headTree() {
      var id = headId();
      return id && repo.commits[id] ? cloneTree(repo.commits[id].tree) : {};
    }
    function ancestors(id) {
      var seen = {}, queue = id ? [id] : [], order = [];
      while (queue.length) {
        var cur = queue.shift();
        if (!cur || seen[cur] || !repo.commits[cur]) continue;
        seen[cur] = true;
        order.push(cur);
        (repo.commits[cur].parents || []).forEach(function (p) { queue.push(p); });
      }
      return order;
    }
    function isAncestor(maybeAnc, id) {
      return ancestors(id).indexOf(maybeAnc) >= 0;
    }
    function mergeBase(a, b) {
      var setA = {};
      ancestors(a).forEach(function (x) { setA[x] = true; });
      var queue = b ? [b] : [], seen = {};
      while (queue.length) {
        var cur = queue.shift();
        if (!cur || seen[cur]) continue;
        seen[cur] = true;
        if (setA[cur]) return cur;
        var c = repo.commits[cur];
        if (c) (c.parents || []).forEach(function (p) { queue.push(p); });
      }
      return null;
    }
    function makeCommit(message, author, parents, tree, time) {
      var commit = {
        id: makeId(message + '|' + (parents || []).join(',')),
        message: str(message, '（無訊息）'),
        authorName: (author && author.name) || repo.authorName,
        authorEmail: (author && author.email) || repo.authorEmail,
        time: time || Date.now(),
        parents: parents || [],
        tree: cloneTree(tree)
      };
      repo.commits[commit.id] = commit;
      return commit;
    }
    function applyTreeToWorking(tree) {
      repo.working = cloneTree(tree);
      repo.index = {};
    }

    repo.writeFile = function (path, content) {
      repo.working[cleanPath(path)] = str(content);
      return true;
    };
    repo.readFile = function (path) {
      var p = cleanPath(path);
      if (!(p in repo.working)) throw new Error('檔案不存在：' + p);
      return repo.working[p];
    };
    repo.deleteFile = function (path) {
      var p = cleanPath(path);
      if (!(p in repo.working)) throw new Error('檔案不存在：' + p);
      delete repo.working[p];
      return true;
    };
    repo.listFiles = function () {
      return Object.keys(repo.working).sort().map(function (p) {
        return { path: p, size: repo.working[p].length };
      });
    };
    repo.status = function () {
      var head = headTree();
      var staged = [], unstaged = [], untracked = [];
      var paths = {};
      [head, repo.working, repo.index].forEach(function (src) {
        Object.keys(src).forEach(function (p) { paths[p] = true; });
      });
      Object.keys(paths).sort().forEach(function (p) {
        var inHead = p in head, inWork = p in repo.working, inIndex = p in repo.index;
        var indexContent = inIndex ? repo.index[p] : (inHead ? head[p] : undefined);
        if (inIndex) {
          if (repo.index[p] === null && inHead) staged.push({ path: p, status: 'D' });
          else if (repo.index[p] !== null && !inHead) staged.push({ path: p, status: 'A' });
          else if (repo.index[p] !== null && repo.index[p] !== head[p]) {
            staged.push({ path: p, status: 'M' });
          }
        }
        if (indexContent === undefined && inWork) {
          untracked.push({ path: p, status: '?' });
        } else if (indexContent !== undefined && indexContent !== null && !inWork) {
          unstaged.push({ path: p, status: 'D' });
        } else if (inWork && indexContent !== undefined &&
                   indexContent !== null && repo.working[p] !== indexContent) {
          unstaged.push({ path: p, status: 'M' });
        } else if (inWork && indexContent === null) {
          untracked.push({ path: p, status: '?' });
        }
      });
      var conflicts = repo.pendingMerge
        ? Object.keys(repo.pendingMerge.conflicts).map(function (p) {
            return { path: p, status: '!' };
          })
        : [];
      return {
        branch: repo.head, staged: staged, unstaged: unstaged,
        untracked: untracked, conflicts: conflicts,
        clean: !staged.length && !unstaged.length && !untracked.length && !conflicts.length
      };
    };
    repo.stage = function (path) {
      var p = cleanPath(path);
      if (p in repo.working) repo.index[p] = repo.working[p];
      else if (p in headTree()) repo.index[p] = null;
      else throw new Error('無法暫存不存在的檔案：' + p);
      return true;
    };
    repo.unstage = function (path) {
      delete repo.index[cleanPath(path)];
      return true;
    };
    repo.discard = function (path) {
      var p = cleanPath(path);
      var indexContent = p in repo.index ? repo.index[p] : headTree()[p];
      if (indexContent === undefined || indexContent === null) {
        delete repo.working[p];
      } else {
        repo.working[p] = indexContent;
      }
      return true;
    };
    repo.stageAll = function () {
      var st = repo.status();
      st.unstaged.concat(st.untracked).forEach(function (e) { repo.stage(e.path); });
      return true;
    };
    repo.unstageAll = function () { repo.index = {}; return true; };
    repo.commit = function (message, author, opts) {
      opts = opts || {};
      if (isObj(message)) {
        opts = message;
        author = { name: message.authorName, email: message.authorEmail };
        message = message.message;
      }
      var st = repo.status();
      if (!st.staged.length && !opts.allowEmpty) {
        throw new Error('沒有已暫存的變更可提交');
      }
      var tree = headTree();
      Object.keys(repo.index).forEach(function (p) {
        if (repo.index[p] === null) delete tree[p];
        else tree[p] = repo.index[p];
      });
      var parents = [];
      if (headId()) parents.push(headId());
      if (repo.pendingMerge && repo.pendingMerge.fromId) {
        parents.push(repo.pendingMerge.fromId);
      }
      var commit = makeCommit(message, author, parents, tree, opts.time || opts.date);
      repo.branchesMap[repo.head] = commit.id;
      repo.index = {};
      repo.pendingMerge = null;
      return commit;
    };
    repo.log = function (limit) {
      var ids = ancestors(headId());
      var list = ids.map(function (id) { return repo.commits[id]; })
        .sort(function (a, b) { return b.time - a.time; });
      /* 拓撲微調：父提交不得排在子提交之前（同時間戳時） */
      var pos = {};
      list.forEach(function (c, i) { pos[c.id] = i; });
      var moved = true, guard = 0;
      while (moved && guard++ < 50) {
        moved = false;
        for (var i = 0; i < list.length; i++) {
          var parents = list[i].parents || [];
          for (var j = 0; j < parents.length; j++) {
            if (pos[parents[j]] !== undefined && pos[parents[j]] < i) {
              var tmp = list[pos[parents[j]]];
              list.splice(pos[parents[j]], 1);
              list.splice(i, 0, tmp);
              list.forEach(function (c, k) { pos[c.id] = k; });
              moved = true;
            }
          }
        }
      }
      return limit ? list.slice(0, limit) : list;
    };
    repo.branch = function (name) {
      var n = str(name).trim();
      if (!n) throw new Error('分支名稱不可為空');
      if (repo.branchesMap[n] !== undefined) throw new Error('分支已存在：' + n);
      repo.branchesMap[n] = headId();
      return n;
    };
    repo.branches = function () {
      return Object.keys(repo.branchesMap).sort().map(function (n) {
        return { name: n, current: n === repo.head, head: repo.branchesMap[n] };
      });
    };
    repo.currentBranch = function () { return repo.head; };
    repo.deleteBranch = function (name) {
      if (name === repo.head) throw new Error('不可刪除目前所在分支');
      if (repo.branchesMap[name] === undefined) throw new Error('分支不存在：' + name);
      delete repo.branchesMap[name];
      return true;
    };
    repo.checkout = function (name) {
      if (repo.branchesMap[name] === undefined) {
        /* 允許 checkout 標籤或提交 id（detached 以臨時分支表示） */
        var target = repo.tagsMap[name] || (repo.commits[name] ? name : null);
        if (!target) throw new Error('分支不存在：' + name);
        var tmp = 'detached-' + shortId(target);
        repo.branchesMap[tmp] = target;
        name = tmp;
      }
      var st = repo.status();
      if (st.staged.length || st.unstaged.length) {
        throw new Error('工作區有未提交變更，請先提交或 stash');
      }
      repo.head = name;
      var id = headId();
      applyTreeToWorking(id && repo.commits[id] ? repo.commits[id].tree : {});
      /* 保留未追蹤檔案 */
      st.untracked.forEach(function (e) {
        /* applyTree 已覆寫；未追蹤內容在 checkout 前需保存——見下方包裝 */
      });
      return repo.head;
    };
    /* checkout 保留未追蹤檔案的包裝 */
    var rawCheckout = repo.checkout;
    repo.checkout = function (name) {
      var st = repo.status();
      var keep = {};
      st.untracked.forEach(function (e) { keep[e.path] = repo.working[e.path]; });
      var result = rawCheckout(name);
      Object.keys(keep).forEach(function (p) {
        if (!(p in repo.working)) repo.working[p] = keep[p];
      });
      return result;
    };
    repo.merge = function (name) {
      var fromId = repo.branchesMap[name] || repo.tagsMap[name] ||
        (repo.commits[name] ? name : null);
      if (!fromId) throw new Error('找不到要合併的分支：' + name);
      var ourId = headId();
      if (!ourId) throw new Error('目前分支尚無提交');
      if (fromId === ourId || isAncestor(fromId, ourId)) {
        return { ok: true, upToDate: true, message: '已經是最新的（already up to date）' };
      }
      if (isAncestor(ourId, fromId)) {
        repo.branchesMap[repo.head] = fromId;
        applyTreeToWorking(repo.commits[fromId].tree);
        return { ok: true, fastForward: true, message: 'Fast-forward 到 ' + shortId(fromId) };
      }
      var baseId = mergeBase(ourId, fromId);
      var base = baseId ? repo.commits[baseId].tree : {};
      var ours = repo.commits[ourId].tree;
      var theirs = repo.commits[fromId].tree;
      var paths = {};
      [base, ours, theirs].forEach(function (t) {
        Object.keys(t).forEach(function (p) { paths[p] = true; });
      });
      var resultTree = {}, conflicts = {};
      Object.keys(paths).forEach(function (p) {
        var b = base[p], o = ours[p], t = theirs[p];
        if (o === t) { if (o !== undefined) resultTree[p] = o; }
        else if (b === o) { if (t !== undefined) resultTree[p] = t; }
        else if (b === t) { if (o !== undefined) resultTree[p] = o; }
        else {
          conflicts[p] = { path: p, base: b, ours: o, theirs: t };
          if (o !== undefined) resultTree[p] = o;
        }
      });
      repo.working = cloneTree(resultTree);
      /* 非衝突的合併結果直接進 index，方便完成合併提交 */
      repo.index = {};
      Object.keys(resultTree).forEach(function (p) {
        if (ours[p] !== resultTree[p] && !conflicts[p]) repo.index[p] = resultTree[p];
      });
      Object.keys(ours).forEach(function (p) {
        if (!(p in resultTree) && !conflicts[p]) repo.index[p] = null;
      });
      if (Object.keys(conflicts).length) {
        repo.pendingMerge = { from: name, fromId: fromId, base: baseId, conflicts: conflicts };
        return { ok: false, conflicts: Object.keys(conflicts).map(function (p) { return conflicts[p]; }) };
      }
      repo.pendingMerge = { from: name, fromId: fromId, base: baseId, conflicts: {} };
      var commit = repo.commit('Merge branch \'' + name + '\' into ' + repo.head,
        null, { allowEmpty: true });
      return { ok: true, merged: true, commit: commit };
    };
    repo.abortMerge = function () {
      repo.pendingMerge = null;
      applyTreeToWorking(headTree());
      return true;
    };
    repo.diffWorking = function (path) {
      var p = cleanPath(path);
      var st = repo.status();
      var indexContent = p in repo.index ? repo.index[p] : headTree()[p];
      return diffLinesOwn(indexContent || '', repo.working[p] || '');
    };
    repo.diffStaged = function (path) {
      var p = cleanPath(path);
      var stagedContent = p in repo.index ? repo.index[p] : headTree()[p];
      return diffLinesOwn(headTree()[p] || '', stagedContent || '');
    };
    repo.blame = function (path) {
      var p = cleanPath(path);
      var content = repo.working[p];
      if (content === undefined) throw new Error('檔案不存在：' + p);
      var lines = splitLines(content);
      var history = repo.log().filter(function (c) { return p in c.tree; });
      return lines.map(function (line, idx) {
        var owner = null;
        /* 由舊到新找第一個在該行位置出現相同內容的提交（近似 blame） */
        for (var i = history.length - 1; i >= 0; i--) {
          var cLines = splitLines(history[i].tree[p]);
          if (cLines[idx] === line) { owner = history[i]; break; }
          if (cLines.indexOf(line) >= 0 && !owner) owner = history[i];
        }
        if (!owner && history.length) owner = history[0];
        return {
          line: idx + 1, content: line,
          commit: owner ? owner.id : null,
          author: owner ? owner.authorName : '（未提交）',
          time: owner ? owner.time : null
        };
      });
    };
    repo.stash = function (message) {
      var st = repo.status();
      if (!st.staged.length && !st.unstaged.length && !st.untracked.length) {
        throw new Error('沒有可 stash 的變更');
      }
      var entry = {
        id: 'stash@{' + repo.stashStack.length + '}',
        message: str(message) || ('WIP on ' + repo.head),
        branch: repo.head, time: Date.now(),
        working: cloneTree(repo.working), index: cloneTree(repo.index)
      };
      repo.stashStack.unshift(entry);
      applyTreeToWorking(headTree());
      return entry;
    };
    repo.stashList = function () {
      return repo.stashStack.map(function (e, i) {
        return { id: 'stash@{' + i + '}', message: e.message, branch: e.branch, time: e.time };
      });
    };
    repo.stashPop = function (index) {
      var i = typeof index === 'number' ? index : 0;
      if (!repo.stashStack.length) throw new Error('stash 是空的');
      var entry = repo.stashStack.splice(i, 1)[0];
      repo.working = cloneTree(entry.working);
      repo.index = cloneTree(entry.index);
      return entry;
    };
    repo.stashDrop = function (index) {
      var i = typeof index === 'number' ? index : 0;
      if (!repo.stashStack[i]) throw new Error('stash 不存在');
      repo.stashStack.splice(i, 1);
      return true;
    };
    repo.tag = function (name, target) {
      var n = str(name).trim();
      if (!n) throw new Error('標籤名稱不可為空');
      var id = target && repo.commits[target] ? target : headId();
      if (!id) throw new Error('尚無提交可標記');
      repo.tagsMap[n] = id;
      return n;
    };
    repo.tags = function () {
      return Object.keys(repo.tagsMap).sort().map(function (n) {
        return { name: n, commit: repo.tagsMap[n] };
      });
    };
    repo.deleteTag = function (name) {
      if (!(name in repo.tagsMap)) throw new Error('標籤不存在：' + name);
      delete repo.tagsMap[name];
      return true;
    };
    repo.reset = function (mode, target) {
      var id = target && repo.commits[target] ? target
        : (repo.branchesMap[target] || repo.tagsMap[target] || headId());
      if (!id) throw new Error('找不到 reset 目標');
      repo.branchesMap[repo.head] = id;
      if (mode === 'hard') {
        applyTreeToWorking(repo.commits[id].tree);
      } else if (mode === 'mixed' || !mode) {
        repo.index = {};
      }
      /* soft：保留 index 與工作區 */
      repo.pendingMerge = null;
      return id;
    };
    repo.graph = function () {
      var commits = repo.log();
      var lanes = {}, nextLane = 0, nodes = [], edges = [];
      commits.forEach(function (c, row) {
        if (lanes[c.id] === undefined) lanes[c.id] = nextLane++;
        var lane = lanes[c.id];
        nodes.push({
          id: c.id, lane: lane, row: row, message: c.message,
          authorName: c.authorName, time: c.time, parents: c.parents.slice()
        });
        (c.parents || []).forEach(function (p, pi) {
          if (lanes[p] === undefined) {
            lanes[p] = pi === 0 ? lane : nextLane++;
          }
          edges.push({ from: c.id, to: p, fromLane: lane, toLane: lanes[p] });
        });
      });
      return { nodes: nodes, edges: edges };
    };
    repo.show = function (id) {
      var commit = repo.commits[id];
      if (!commit) throw new Error('提交不存在：' + id);
      var parent = commit.parents && commit.parents[0]
        ? repo.commits[commit.parents[0]] : null;
      var before = parent ? parent.tree : {};
      var paths = {};
      Object.keys(before).concat(Object.keys(commit.tree)).forEach(function (p) {
        paths[p] = true;
      });
      var files = Object.keys(paths).sort()
        .filter(function (p) { return before[p] !== commit.tree[p]; })
        .map(function (p) {
          return {
            path: p,
            status: !(p in before) ? 'A' : (!(p in commit.tree) ? 'D' : 'M'),
            before: before[p] || '', after: commit.tree[p] || ''
          };
        });
      return { commit: commit, files: files };
    };
    repo.revert = function (id, author) {
      if (author && author.author) author = author.author;
      var detail = repo.show(id);
      detail.files.forEach(function (f) {
        if (f.status === 'A') {
          delete repo.working[f.path];
          repo.index[f.path] = null;
        } else {
          repo.working[f.path] = f.before;
          repo.index[f.path] = f.before;
        }
      });
      return repo.commit('Revert "' + detail.commit.message.split('\n')[0] + '"',
        author, { allowEmpty: true });
    };
    repo.cherryPick = function (id, author) {
      if (author && author.author) author = author.author;
      var detail = repo.show(id);
      detail.files.forEach(function (f) {
        if (f.status === 'D') {
          delete repo.working[f.path];
          repo.index[f.path] = null;
        } else {
          repo.working[f.path] = f.after;
          repo.index[f.path] = f.after;
        }
      });
      return repo.commit(detail.commit.message, author, { allowEmpty: true });
    };
    repo.setRemote = function (url, remoteName) {
      repo.remote = {
        name: str(remoteName, 'origin'), url: str(url, 'https://example.invalid/repo.git'),
        branchesMap: {}, commits: {}
      };
      return repo.remote;
    };
    repo.aheadBehind = function () {
      if (!repo.remote) return { ahead: 0, behind: 0, hasRemote: false };
      var localId = headId();
      var remoteId = repo.remote.branchesMap[repo.head] || null;
      var localSet = {}, remoteSet = {};
      ancestors(localId).forEach(function (x) { localSet[x] = true; });
      /* 遠端祖先需在合併後的 commits 視圖計算 */
      var queue = remoteId ? [remoteId] : [], seen = {};
      while (queue.length) {
        var cur = queue.shift();
        if (!cur || seen[cur]) continue;
        seen[cur] = true;
        remoteSet[cur] = true;
        var c = repo.commits[cur] || repo.remote.commits[cur];
        if (c) (c.parents || []).forEach(function (p) { queue.push(p); });
      }
      var ahead = Object.keys(localSet).filter(function (x) { return !remoteSet[x]; }).length;
      var behind = Object.keys(remoteSet).filter(function (x) { return !localSet[x]; }).length;
      return { ahead: ahead, behind: behind, hasRemote: true };
    };
    repo.push = function () {
      if (!repo.remote) throw new Error('尚未設定遠端（remote）');
      var ab = repo.aheadBehind();
      if (ab.behind > 0) throw new Error('遠端有新提交，請先 pull（non-fast-forward）');
      Object.keys(repo.commits).forEach(function (id) {
        repo.remote.commits[id] = repo.commits[id];
      });
      repo.remote.branchesMap[repo.head] = headId();
      return { ok: true, pushed: ab.ahead, branch: repo.head };
    };
    repo.pull = function () {
      if (!repo.remote) throw new Error('尚未設定遠端（remote）');
      var remoteId = repo.remote.branchesMap[repo.head];
      if (!remoteId) return { ok: true, message: '遠端尚無此分支' };
      Object.keys(repo.remote.commits).forEach(function (id) {
        if (!repo.commits[id]) repo.commits[id] = repo.remote.commits[id];
      });
      var localId = headId();
      if (remoteId === localId || isAncestor(remoteId, localId)) {
        return { ok: true, upToDate: true, message: '已經是最新的' };
      }
      if (!localId || isAncestor(localId, remoteId)) {
        repo.branchesMap[repo.head] = remoteId;
        applyTreeToWorking(repo.commits[remoteId].tree);
        return { ok: true, fastForward: true, message: 'Fast-forward 到 ' + shortId(remoteId) };
      }
      var tmpName = '__remote_' + repo.head;
      repo.branchesMap[tmpName] = remoteId;
      var result = repo.merge(tmpName);
      delete repo.branchesMap[tmpName];
      return result;
    };
    /* 示意：模擬同事在遠端推了一個新提交 */
    repo.simulateRemoteCommit = function (message) {
      if (!repo.remote) repo.setRemote('https://example.invalid/' + repo.name + '.git');
      var remoteHead = repo.remote.branchesMap[repo.head] || headId();
      var baseTree = remoteHead && (repo.remote.commits[remoteHead] || repo.commits[remoteHead])
        ? cloneTree((repo.remote.commits[remoteHead] || repo.commits[remoteHead]).tree)
        : headTree();
      var notePath = 'docs/remote-notes.md';
      baseTree[notePath] = (baseTree[notePath] || '# 遠端筆記（示意）\n') +
        '- ' + fmtDate(Date.now()) + ' 遠端更新：' + str(message, '文件小修') + '\n';
      var commit = {
        id: makeId('remote|' + message),
        message: str(message, 'docs: 遠端文件更新（示意）'),
        authorName: '遠端同事（示意）', authorEmail: 'teammate@example.invalid',
        time: Date.now(), parents: remoteHead ? [remoteHead] : [], tree: baseTree
      };
      repo.remote.commits[commit.id] = commit;
      repo.remote.branchesMap[repo.head] = commit.id;
      return commit;
    };
    repo.clone = function (url) {
      var cloneName = isObj(url) ? str(url.name, 'cloned-repo')
        : baseName(str(url, 'cloned-repo')).replace(/\.git$/, '');
      var copy = createFallbackRepo(cloneName);
      copy.commits = JSON.parse(JSON.stringify(repo.commits));
      copy.branchesMap = JSON.parse(JSON.stringify(repo.branchesMap));
      copy.head = repo.head;
      copy.tagsMap = JSON.parse(JSON.stringify(repo.tagsMap));
      applyCloneWorking(copy);
      copy.setRemote(isObj(url) ? 'https://example.invalid/repo.git'
        : (url || 'https://example.invalid/repo.git'));
      copy.remote.branchesMap = JSON.parse(JSON.stringify(repo.branchesMap));
      copy.remote.commits = JSON.parse(JSON.stringify(repo.commits));
      return copy;
    };
    function applyCloneWorking(copy) {
      var id = copy.branchesMap[copy.head];
      copy.working = id && copy.commits[id] ? cloneTree(copy.commits[id].tree) : {};
      copy.index = {};
    }
    repo.syncToVFS = function (folder) {
      if (!fs()) throw new Error('虛擬檔案系統不可用');
      var count = 0;
      Object.keys(repo.working).forEach(function (p) {
        fsWrite(folder.replace(/\/+$/, '') + '/' + p, repo.working[p]);
        count++;
      });
      return { ok: true, files: count, folder: folder };
    };
    repo.syncFromVFS = function (folder) {
      if (!fs()) throw new Error('虛擬檔案系統不可用');
      var base = folder.replace(/\/+$/, '');
      var items = fsScan(base, 8, 500).filter(function (e) { return e.type === 'file'; });
      var count = 0;
      items.forEach(function (e) {
        var rel = e.path.slice(base.length + 1);
        if (rel && rel.indexOf('.kvcs') < 0) {
          repo.working[rel] = str(fsRead(e.path));
          count++;
        }
      });
      return { ok: true, files: count, folder: folder };
    };
    repo.serialize = function () {
      return JSON.stringify({
        format: 'kvcs', version: 1, fallback: true, name: repo.name,
        working: repo.working, index: repo.index, commits: repo.commits,
        branchesMap: repo.branchesMap, head: repo.head, tagsMap: repo.tagsMap,
        stashStack: repo.stashStack,
        remote: repo.remote ? {
          name: repo.remote.name, url: repo.remote.url,
          branchesMap: repo.remote.branchesMap, commits: repo.remote.commits
        } : null,
        authorName: repo.authorName, authorEmail: repo.authorEmail
      });
    };
    repo._restore = function (data) {
      repo.name = data.name || repo.name;
      repo.working = data.working || {};
      repo.index = data.index || {};
      repo.commits = data.commits || {};
      repo.branchesMap = data.branchesMap || { main: null };
      repo.head = data.head || 'main';
      repo.tagsMap = data.tagsMap || {};
      repo.stashStack = data.stashStack || [];
      repo.remote = data.remote || null;
      repo.authorName = data.authorName || repo.authorName;
      repo.authorEmail = data.authorEmail || repo.authorEmail;
      return repo;
    };
    return repo;
  }
  function deserializeFallback(data) {
    var obj = typeof data === 'string' ? JSON.parse(data) : data;
    if (!isObj(obj)) throw new Error('repo JSON 格式不正確');
    return createFallbackRepo(obj.name)._restore(obj);
  }

  /* ================================================================== */
  /* 引擎轉接層 — 統一 KOS.data.vcs 各種可能的簽名與回傳形狀               */
  /* ================================================================== */

  function vcsEngine() {
    var v = KOS.data && KOS.data.vcs;
    return (v && (typeof v.init === 'function' || typeof v.deserialize === 'function'))
      ? v : null;
  }
  function engineInit(name) {
    var engine = vcsEngine();
    if (!engine || typeof engine.init !== 'function') return createFallbackRepo(name);
    var repo = null;
    if (engine.init.length >= 1) {
      repo = safe(function () { return engine.init(name); }, null) ||
        safe(function () { return engine.init({ name: name }); }, null);
    } else {
      repo = safe(function () { return engine.init(); }, null);
    }
    if (!repo || typeof repo !== 'object') return createFallbackRepo(name);
    if (!repo.name) safe(function () { repo.name = name; });
    return repo;
  }
  function engineDeserialize(data) {
    /* fallback 格式直接還原，避免引擎誤讀 */
    var parsed = null;
    if (typeof data === 'string') {
      parsed = safe(function () { return JSON.parse(data); }, null);
    } else if (isObj(data)) parsed = data;
    if (parsed && parsed.fallback && parsed.format === 'kvcs') {
      return deserializeFallback(parsed);
    }
    var engine = vcsEngine();
    if (engine && typeof engine.deserialize === 'function') {
      var repo = safe(function () { return engine.deserialize(data); }, null);
      if (!repo && parsed) {
        repo = safe(function () { return engine.deserialize(parsed); }, null);
      }
      if (repo && typeof repo === 'object') return repo;
    }
    if (parsed && (parsed.commits || parsed.working)) return deserializeFallback(parsed);
    throw new Error('無法解析 repo JSON（引擎 deserialize 失敗）');
  }
  function repoSerialize(repo) {
    if (repo && typeof repo.serialize === 'function') {
      var out = repo.serialize();
      return typeof out === 'string' ? out : JSON.stringify(out, null, 2);
    }
    throw new Error('此 repo 不支援 serialize');
  }
  function repoName(repo, fallbackName) {
    return str(safe(function () { return repo.name; }, null) ||
      safe(function () { return repo.repoName; }, null), fallbackName || '未命名儲存庫');
  }
  function callFirst(repo, names, args) {
    for (var i = 0; i < names.length; i++) {
      if (repo && typeof repo[names[i]] === 'function') {
        return repo[names[i]].apply(repo, args || []);
      }
    }
    throw new Error('引擎不支援此操作（' + names.join(' / ') + '）');
  }
  function hasMethod(repo, names) {
    return names.some(function (n) { return repo && typeof repo[n] === 'function'; });
  }
  /* commit 簽名依函式 arity 判斷：(message, author) 或 ({message,...}) */
  function repoCommit(repo, message, author, opts) {
    opts = opts || {};
    if (typeof repo.setAuthor === 'function') {
      safe(function () { repo.setAuthor(author); });
    }
    if (repo.authorName !== undefined) safe(function () { repo.authorName = author.name; });
    if (repo.authorEmail !== undefined) safe(function () { repo.authorEmail = author.email; });
    if (repo.commit.length >= 2) {
      return repo.commit(message, author, opts);
    }
    return repo.commit({
      message: message, authorName: author.name, authorEmail: author.email,
      author: author, time: opts.time, date: opts.time, allowEmpty: opts.allowEmpty
    });
  }
  function repoReset(repo, mode, target) {
    if (typeof repo.reset !== 'function') throw new Error('引擎不支援 reset');
    if (repo.reset.length >= 2) {
      /* 本檔 fallback 為 reset(mode, target)；KOS.data.vcs 引擎為 reset(ref, mode) */
      return repo.isFallback ? repo.reset(mode, target) : repo.reset(target, mode);
    }
    return repo.reset({ mode: mode, target: target });
  }
  function repoTag(repo, name, target) {
    if (typeof repo.tag !== 'function') throw new Error('引擎不支援 tag');
    if (target && repo.tag.length >= 2) return repo.tag(name, target);
    return repo.tag(name);
  }
  function repoStashPush(repo, message) {
    return callFirst(repo, ['stash', 'stashPush', 'pushStash'], [message]);
  }
  function repoStashPop(repo, index) {
    return callFirst(repo, ['stashPop', 'popStash'], [index]);
  }

  /* ---- 狀態正規化 ---- */
  var STATUS_CODE = {
    m: 'M', modified: 'M', modify: 'M', changed: 'M',
    a: 'A', added: 'A', new: 'A', created: 'A',
    d: 'D', deleted: 'D', delete: 'D', removed: 'D',
    '?': '?', untracked: '?', u: '?',
    r: 'R', renamed: 'R', c: 'C', copied: 'C',
    '!': '!', conflict: '!', conflicted: '!', both: '!'
  };
  function statusCode(v) {
    if (v == null || v === '' || v === ' ' || v === '.') return null;
    var key = str(v).trim().toLowerCase();
    if (key === 'clean' || key === 'unmodified' || key === 'none') return null;
    return STATUS_CODE[key] || str(v).trim().charAt(0).toUpperCase();
  }
  function emptyStatusEntry(path) {
    return { path: path, staged: null, unstaged: null, conflict: false };
  }
  function normalizeStatus(raw) {
    var map = {};
    var branch = null;
    function entryFor(path) {
      var p = cleanPath(path);
      if (!p) return null;
      if (!map[p]) map[p] = emptyStatusEntry(p);
      return map[p];
    }
    function applyEntry(item, bucket) {
      if (typeof item === 'string') {
        var e0 = entryFor(item);
        if (!e0) return;
        if (bucket === 'staged') e0.staged = e0.staged || 'M';
        else if (bucket === 'untracked') e0.unstaged = '?';
        else if (bucket === 'conflicts') { e0.conflict = true; e0.unstaged = '!'; }
        else e0.unstaged = e0.unstaged || 'M';
        return;
      }
      if (!isObj(item)) return;
      var path = pick(item, ['path', 'file', 'name', 'filename'], null);
      var e = entryFor(path);
      if (!e) return;
      var code = pick(item, ['status', 'state', 'code', 'type'], null);
      var indexCode = pick(item, ['index', 'stagedStatus', 'indexStatus'], null);
      var workCode = pick(item, ['worktree', 'unstagedStatus', 'workTreeStatus', 'working'], null);
      if (typeof code === 'string' && code.length === 2 && !bucket &&
          /^[MADRCU?! ][MADRCU?! ]$/.test(code)) {
        e.staged = statusCode(code.charAt(0)) || e.staged;
        e.unstaged = statusCode(code.charAt(1)) || e.unstaged;
      } else if (bucket === 'staged') {
        e.staged = statusCode(code) || 'M';
      } else if (bucket === 'untracked') {
        e.unstaged = '?';
      } else if (bucket === 'conflicts') {
        e.conflict = true;
        e.unstaged = '!';
      } else if (bucket === 'unstaged' || bucket === 'modified' || bucket === 'deleted') {
        e.unstaged = statusCode(code) || (bucket === 'deleted' ? 'D' : 'M');
      } else {
        var sc = statusCode(code);
        if (item.staged === true) e.staged = sc || 'M';
        else if (sc === '?') e.unstaged = '?';
        else if (sc) e.unstaged = sc;
        if (item.untracked) e.unstaged = '?';
        if (item.conflict || item.conflicted) { e.conflict = true; e.unstaged = '!'; }
      }
      if (indexCode != null && typeof indexCode !== 'boolean') {
        e.staged = statusCode(indexCode) || e.staged;
      }
      if (workCode != null && typeof workCode !== 'boolean') {
        e.unstaged = statusCode(workCode) || e.unstaged;
      }
      if (item.staged && typeof item.staged === 'string') {
        e.staged = statusCode(item.staged) || e.staged;
      }
      if (item.unstaged && typeof item.unstaged === 'string') {
        e.unstaged = statusCode(item.unstaged) || e.unstaged;
      }
    }
    if (Array.isArray(raw)) {
      raw.forEach(function (item) { applyEntry(item, null); });
    } else if (isObj(raw)) {
      branch = str(pick(raw, ['branch', 'currentBranch', 'head'], '')) || null;
      ['staged', 'unstaged', 'untracked', 'modified', 'deleted', 'conflicts',
       'added', 'files', 'entries', 'changes'].forEach(function (bucket) {
        if (Array.isArray(raw[bucket])) {
          raw[bucket].forEach(function (item) {
            applyEntry(item, bucket === 'added' ? 'staged' : bucket);
          });
        }
      });
      if (isObj(raw.map)) {
        Object.keys(raw.map).forEach(function (p) {
          var v = raw.map[p];
          applyEntry(isObj(v) ? Object.assign({ path: p }, v) : { path: p, status: v }, null);
        });
      }
    }
    return { map: map, branch: branch };
  }
  function normalizeFileList(raw) {
    return asArray(raw).map(function (item) {
      if (typeof item === 'string') return { path: cleanPath(item), size: null };
      if (isObj(item)) {
        return {
          path: cleanPath(pick(item, ['path', 'file', 'name', 'filename'], '')),
          size: pick(item, ['size', 'bytes'], null),
          content: typeof item.content === 'string' ? item.content : null
        };
      }
      return null;
    }).filter(function (f) { return f && f.path; });
  }
  function normalizeAuthor(commit) {
    var author = pick(commit, ['author'], null);
    var name = pick(commit, ['authorName', 'author_name', 'committerName'], null);
    var email = pick(commit, ['authorEmail', 'author_email', 'email'], null);
    if (isObj(author)) {
      name = name || pick(author, ['name', 'authorName'], null);
      email = email || pick(author, ['email', 'authorEmail'], null);
    } else if (typeof author === 'string') {
      var m = /^(.*?)\s*<([^>]+)>$/.exec(author);
      if (m) { name = name || m[1]; email = email || m[2]; }
      else name = name || author;
    }
    return { name: str(name, '未知作者'), email: str(email, '') };
  }
  function normalizeCommit(raw) {
    if (!isObj(raw)) return null;
    var author = normalizeAuthor(raw);
    var parents = pick(raw, ['parents', 'parentIds'], null);
    if (!Array.isArray(parents)) {
      var single = pick(raw, ['parent', 'parentId'], null);
      parents = single ? [single] : [];
    }
    parents = parents.map(function (p) {
      return isObj(p) ? str(pick(p, ['id', 'hash', 'sha'], '')) : str(p);
    }).filter(Boolean);
    return {
      id: str(pick(raw, ['id', 'hash', 'sha', 'oid', 'commit'], '')),
      message: str(pick(raw, ['message', 'msg', 'subject', 'title'], '（無訊息）')),
      authorName: author.name,
      authorEmail: author.email,
      time: pick(raw, ['time', 'date', 'timestamp', 'createdAt', 'committedAt'], null),
      parents: parents,
      tree: isObj(raw.tree) ? raw.tree : (isObj(raw.snapshot) ? raw.snapshot : null),
      files: raw.files || raw.changes || null,
      raw: raw
    };
  }
  function normalizeLog(raw) {
    return asArray(raw).map(normalizeCommit).filter(function (c) { return c && c.id; });
  }
  function normalizeBranches(raw, current) {
    return asArray(raw).map(function (item) {
      if (typeof item === 'string') {
        return { name: item, current: item === current, head: null };
      }
      if (isObj(item)) {
        var name = str(pick(item, ['name', 'branch', 'ref'], ''));
        return {
          name: name,
          current: !!(item.current || item.isCurrent || item.active || name === current),
          head: pick(item, ['head', 'commit', 'id', 'hash', 'tip'], null)
        };
      }
      return null;
    }).filter(function (b) { return b && b.name; });
  }
  function normalizeTags(raw) {
    return asArray(raw).map(function (item) {
      if (typeof item === 'string') return { name: item, commit: null };
      if (isObj(item)) {
        return {
          name: str(pick(item, ['name', 'tag', 'ref'], '')),
          commit: pick(item, ['commit', 'id', 'hash', 'target', 'head'], null)
        };
      }
      return null;
    }).filter(function (t) { return t && t.name; });
  }
  function normalizeStash(raw) {
    return asArray(raw).map(function (item, i) {
      if (typeof item === 'string') {
        return { index: i, id: 'stash@{' + i + '}', message: item, branch: '', time: null };
      }
      if (isObj(item)) {
        return {
          index: typeof item.index === 'number' ? item.index : i,
          id: str(pick(item, ['id', 'ref', 'name'], 'stash@{' + i + '}')),
          message: str(pick(item, ['message', 'msg', 'description'], '（無訊息）')),
          branch: str(pick(item, ['branch'], '')),
          time: pick(item, ['time', 'date', 'timestamp'], null)
        };
      }
      return null;
    }).filter(Boolean);
  }
  function normalizeAheadBehind(raw) {
    if (!isObj(raw)) return { ahead: 0, behind: 0, hasRemote: false };
    return {
      ahead: Number(pick(raw, ['ahead', 'push', 'local'], 0)) || 0,
      behind: Number(pick(raw, ['behind', 'pull', 'remote'], 0)) || 0,
      hasRemote: raw.hasRemote !== false
    };
  }
  function normalizeBlame(raw) {
    var list = Array.isArray(raw) ? raw
      : (isObj(raw) ? (raw.lines || raw.blame || []) : []);
    return asArray(list).map(function (item, i) {
      if (typeof item === 'string') {
        return { line: i + 1, content: item, commit: null, author: '', time: null };
      }
      if (!isObj(item)) return null;
      var author = normalizeAuthor(item);
      var lineNo = pick(item, ['lineNo', 'lineNumber', 'number', 'no'], null);
      var content = pick(item, ['content', 'text', 'code'], null);
      if (content === null && typeof item.line === 'string') content = item.line;
      if (lineNo === null && typeof item.line === 'number') lineNo = item.line;
      return {
        line: lineNo == null ? i + 1 : lineNo,
        content: str(content, ''),
        commit: pick(item, ['commit', 'hash', 'id', 'sha', 'commitId'], null),
        author: str(pick(item, ['authorName'], null) || author.name, ''),
        time: pick(item, ['time', 'date', 'timestamp'], null)
      };
    }).filter(Boolean);
  }
  /* graph：{nodes,edges} 或節點陣列；缺 lane 時依 parents 自行指派 */
  function normalizeGraph(raw, log) {
    var nodesRaw = null, edgesRaw = [];
    if (Array.isArray(raw)) nodesRaw = raw;
    else if (isObj(raw)) {
      nodesRaw = raw.nodes || raw.commits || raw.vertices || null;
      edgesRaw = raw.edges || raw.links || [];
    }
    var logById = {};
    (log || []).forEach(function (c) { logById[c.id] = c; });
    var nodes;
    if (nodesRaw && nodesRaw.length) {
      nodes = asArray(nodesRaw).map(function (item, i) {
        if (!isObj(item)) return null;
        var id = str(pick(item, ['id', 'hash', 'sha', 'commit'], ''));
        var fromLog = logById[id] || {};
        var parents = pick(item, ['parents', 'parentIds'], null) || fromLog.parents || [];
        if (!Array.isArray(parents)) parents = [parents];
        return {
          id: id,
          lane: pick(item, ['lane', 'col', 'column', 'x'], null),
          row: pick(item, ['row', 'y', 'index'], i),
          message: str(pick(item, ['message', 'subject'], fromLog.message || '')),
          authorName: str(pick(item, ['authorName'], fromLog.authorName || '')),
          time: pick(item, ['time', 'date'], fromLog.time || null),
          parents: parents.map(function (p) {
            return isObj(p) ? str(pick(p, ['id', 'hash'], '')) : str(p);
          }).filter(Boolean)
        };
      }).filter(function (n) { return n && n.id; });
    } else {
      nodes = (log || []).map(function (c, i) {
        return {
          id: c.id, lane: null, row: i, message: c.message,
          authorName: c.authorName, time: c.time, parents: c.parents.slice()
        };
      });
    }
    nodes.sort(function (a, b) { return a.row - b.row; });
    nodes.forEach(function (n, i) { n.row = i; });
    var needLanes = nodes.some(function (n) { return n.lane == null; });
    if (needLanes) {
      var lanes = {}, nextLane = 0;
      nodes.forEach(function (n) {
        if (lanes[n.id] === undefined) lanes[n.id] = nextLane++;
        n.lane = lanes[n.id];
        (n.parents || []).forEach(function (p, pi) {
          if (lanes[p] === undefined) lanes[p] = pi === 0 ? n.lane : nextLane++;
        });
      });
    }
    var byId = {};
    nodes.forEach(function (n) { byId[n.id] = n; });
    var edges = [];
    if (Array.isArray(edgesRaw) && edgesRaw.length) {
      edgesRaw.forEach(function (e) {
        var from = null, to = null, fromLane = null, toLane = null;
        if (Array.isArray(e)) { from = e[0]; to = e[1]; }
        else if (isObj(e)) {
          from = pick(e, ['from', 'source', 'child', 'fromId'], null);
          to = pick(e, ['to', 'target', 'parent', 'toId'], null);
          fromLane = pick(e, ['fromLane', 'sourceLane'], null);
          toLane = pick(e, ['toLane', 'targetLane'], null);
        }
        from = isObj(from) ? str(pick(from, ['id', 'hash'], '')) : str(from);
        to = isObj(to) ? str(pick(to, ['id', 'hash'], '')) : str(to);
        if (byId[from] && byId[to]) {
          edges.push({
            from: from, to: to,
            fromLane: fromLane == null ? byId[from].lane : fromLane,
            toLane: toLane == null ? byId[to].lane : toLane
          });
        }
      });
    }
    if (!edges.length) {
      nodes.forEach(function (n) {
        (n.parents || []).forEach(function (p) {
          if (byId[p]) {
            edges.push({ from: n.id, to: p, fromLane: n.lane, toLane: byId[p].lane });
          }
        });
      });
    }
    var maxLane = nodes.reduce(function (mx, n) { return Math.max(mx, n.lane || 0); }, 0);
    return { nodes: nodes, edges: edges, maxLane: maxLane, byId: byId };
  }
  /* 提交的檔案變更：優先引擎 show/diffCommit，其次 commit.files / tree 對比 */
  function commitFiles(repo, commit, logById) {
    var detail = null;
    var methods = ['show', 'getCommit', 'commitDetail', 'diffCommit', 'changes'];
    for (var i = 0; i < methods.length && !detail; i++) {
      if (typeof repo[methods[i]] === 'function') {
        detail = safe(function () { return repo[methods[i]](commit.id); }, null);
      }
    }
    var rawFiles = null;
    if (isObj(detail)) {
      rawFiles = detail.changes || detail.diff || null;
      if (!rawFiles && Array.isArray(detail.files) &&
          detail.files.some(function (f) { return f && f.status; })) {
        rawFiles = detail.files;
      }
      if (!rawFiles && isObj(detail.commit)) {
        rawFiles = detail.commit.files || detail.commit.changes || null;
      }
    }
    if (!rawFiles && commit.files) rawFiles = commit.files;
    if (rawFiles) {
      var list = normalizeChangedFiles(rawFiles);
      if (list) return list;
    }
    var tree = commit.tree;
    if (!tree && isObj(detail) && isObj(detail.commit)) tree = detail.commit.tree;
    if (tree) {
      var parent = commit.parents && commit.parents[0]
        ? (logById || {})[commit.parents[0]] : null;
      var before = parent && parent.tree ? parent.tree : {};
      var paths = {};
      Object.keys(before).concat(Object.keys(tree)).forEach(function (p) { paths[p] = true; });
      return Object.keys(paths).sort()
        .filter(function (p) { return before[p] !== tree[p]; })
        .map(function (p) {
          return {
            path: p,
            status: !(p in before) ? 'A' : (!(p in tree) ? 'D' : 'M'),
            before: before[p] || '', after: tree[p] || '', ops: null
          };
        });
    }
    return null; /* 引擎未提供足夠資訊 */
  }
  function normalizeChangedFiles(raw) {
    if (isObj(raw) && !Array.isArray(raw)) {
      /* {path: {before,after}} 或 {path: 'M'} */
      return Object.keys(raw).sort().map(function (p) {
        var v = raw[p];
        if (isObj(v)) {
          return {
            path: p,
            status: statusCode(pick(v, ['status', 'type'], 'M')) || 'M',
            before: str(pick(v, ['before', 'old', 'oldContent'], '')),
            after: str(pick(v, ['after', 'new', 'newContent', 'content'], '')),
            ops: normalizeOps(v.ops || v.diff || null)
          };
        }
        return { path: p, status: statusCode(v) || 'M', before: '', after: '', ops: null };
      });
    }
    if (!Array.isArray(raw)) return null;
    return raw.map(function (item) {
      if (typeof item === 'string') {
        return { path: item, status: 'M', before: '', after: '', ops: null };
      }
      if (!isObj(item)) return null;
      return {
        path: cleanPath(pick(item, ['path', 'file', 'name'], '')),
        status: statusCode(pick(item, ['status', 'type', 'change'], 'M')) || 'M',
        before: str(pick(item, ['before', 'old', 'oldContent'], '')),
        after: str(pick(item, ['after', 'new', 'newContent', 'content'], '')),
        ops: normalizeOps(item.ops || item.diff || item.patch || item.lines || null)
      };
    }).filter(function (f) { return f && f.path; });
  }
  function normalizeConflicts(raw) {
    var list = null;
    if (Array.isArray(raw)) list = raw;
    else if (isObj(raw)) list = raw.conflicts || raw.conflicted || null;
    if (!list) return [];
    return asArray(list).map(function (item) {
      if (typeof item === 'string') {
        return { path: cleanPath(item), base: null, ours: null, theirs: null };
      }
      if (!isObj(item)) return null;
      return {
        path: cleanPath(pick(item, ['path', 'file', 'name'], '')),
        base: pick(item, ['base', 'ancestor'], null),
        ours: pick(item, ['ours', 'current', 'local', 'head'], null),
        theirs: pick(item, ['theirs', 'incoming', 'remote', 'other'], null),
        content: pick(item, ['content', 'merged', 'result'], null)
      };
    }).filter(function (c) { return c && c.path; });
  }

  /* ================================================================== */
  /* 示範儲存庫（示意資料）：含分支、合併、標籤與未提交變更                */
  /* ================================================================== */

  var DEMO_AUTHORS = {
    mei: { name: '林小梅', email: 'mei@example.invalid' },
    kai: { name: '陳大凱', email: 'kai@example.invalid' },
    bozo: { name: 'Bozo', email: 'bozo@example.invalid' }
  };
  function seedWrite(repo, path, content) { repo.writeFile(path, content); }
  function seedCommit(repo, message, author, time, paths) {
    (paths || []).forEach(function (p) {
      safe(function () { repo.stage(p); });
    });
    return repoCommit(repo, message, author, { time: time });
  }
  function buildDemoRepo() {
    var repo = engineInit('demo-tea-shop（示意）');
    var day = 86400000;
    var t0 = Date.now() - day * 21;
    var readmeV1 = [
      '# 茶香小舖 Tea Shop（示意專案）',
      '',
      '一個示範用的線上茶行小專案，用來展示版本控制介面。',
      '',
      '## 快速開始',
      '',
      '```sh',
      'npm install',
      'npm start',
      '```',
      ''
    ].join('\n');
    var pkgV1 = JSON.stringify({
      name: 'tea-shop', version: '0.1.0', private: true,
      scripts: { start: 'node src/app.js', test: 'node --test' }
    }, null, 2) + '\n';
    var appV1 = [
      "'use strict';",
      "const http = require('http');",
      '',
      'const teas = [',
      "  { id: 'oolong', name: '高山烏龍', price: 680 },",
      "  { id: 'assam', name: '日月潭紅茶', price: 520 },",
      "  { id: 'pouchong', name: '文山包種', price: 450 }",
      '];',
      '',
      'const server = http.createServer((req, res) => {',
      "  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });",
      '  res.end(JSON.stringify(teas));',
      '});',
      '',
      'server.listen(3000, () => console.log(\'茶香小舖啟動：http://localhost:3000\'));',
      ''
    ].join('\n');
    seedWrite(repo, 'README.md', readmeV1);
    seedWrite(repo, 'package.json', pkgV1);
    seedWrite(repo, 'src/app.js', appV1);
    seedWrite(repo, '.gitignore', 'node_modules/\n*.log\n.env\n');
    seedCommit(repo, 'feat: 初始化茶香小舖專案', DEMO_AUTHORS.mei, t0,
      ['README.md', 'package.json', 'src/app.js', '.gitignore']);

    var utilV1 = [
      "'use strict';",
      '',
      'function formatPrice(n) {',
      "  return 'NT$' + Number(n).toLocaleString('zh-TW');",
      '}',
      '',
      'function total(items) {',
      '  return items.reduce((sum, item) => sum + item.price * (item.qty || 1), 0);',
      '}',
      '',
      'module.exports = { formatPrice, total };',
      ''
    ].join('\n');
    seedWrite(repo, 'src/util.js', utilV1);
    seedCommit(repo, 'feat(util): 新增價格格式化與總計工具', DEMO_AUTHORS.kai,
      t0 + day * 2, ['src/util.js']);

    /* 功能分支：搜尋 */
    safe(function () { repo.branch('feature/search'); });
    safe(function () { repo.checkout('feature/search'); });
    var searchV1 = [
      "'use strict';",
      '',
      'function searchTeas(teas, keyword) {',
      "  const kw = String(keyword || '').trim().toLowerCase();",
      '  if (!kw) return teas.slice();',
      '  return teas.filter((tea) =>',
      '    tea.name.toLowerCase().includes(kw) || tea.id.includes(kw));',
      '}',
      '',
      'module.exports = { searchTeas };',
      ''
    ].join('\n');
    seedWrite(repo, 'src/search.js', searchV1);
    seedCommit(repo, 'feat(search): 茶品關鍵字搜尋', DEMO_AUTHORS.mei,
      t0 + day * 4, ['src/search.js']);
    var searchV2 = searchV1.replace(
      'module.exports = { searchTeas };',
      [
        'function searchByPrice(teas, maxPrice) {',
        '  return teas.filter((tea) => tea.price <= maxPrice);',
        '}',
        '',
        'module.exports = { searchTeas, searchByPrice };'
      ].join('\n'));
    seedWrite(repo, 'src/search.js', searchV2);
    seedCommit(repo, 'feat(search): 支援價格上限篩選', DEMO_AUTHORS.mei,
      t0 + day * 5, ['src/search.js']);

    /* 回到 main：文件與修正（與功能分支平行） */
    safe(function () { repo.checkout('main'); });
    var guide = [
      '# 使用指南（示意）',
      '',
      '## 訂購流程',
      '',
      '1. 瀏覽茶品列表',
      '2. 加入購物車',
      '3. 結帳並選擇取貨方式',
      '',
      '## 常見問題',
      '',
      '- 運費：滿 NT$1,000 免運',
      '- 保存：開封後請密封冷藏',
      ''
    ].join('\n');
    seedWrite(repo, 'docs/guide.md', guide);
    seedCommit(repo, 'docs: 新增使用指南', DEMO_AUTHORS.bozo,
      t0 + day * 6, ['docs/guide.md']);
    var appV2 = appV1.replace(
      "server.listen(3000, () => console.log('茶香小舖啟動：http://localhost:3000'));",
      [
        'const port = process.env.PORT || 3000;',
        "server.listen(port, () => console.log('茶香小舖啟動：http://localhost:' + port));"
      ].join('\n'));
    seedWrite(repo, 'src/app.js', appV2);
    seedCommit(repo, 'fix: 支援 PORT 環境變數', DEMO_AUTHORS.kai,
      t0 + day * 7, ['src/app.js']);

    /* 合併功能分支 */
    var mergeResult = safe(function () { return repo.merge('feature/search'); }, null);
    var conflicts = normalizeConflicts(mergeResult);
    if (conflicts.length) {
      conflicts.forEach(function (c) {
        if (c.ours != null) safe(function () { repo.writeFile(c.path, c.ours); });
        safe(function () { repo.stage(c.path); });
      });
      safe(function () {
        repoCommit(repo, "Merge branch 'feature/search'", DEMO_AUTHORS.mei,
          { time: t0 + day * 8, allowEmpty: true });
      });
    }
    safe(function () { repoTag(repo, 'v1.0.0', null); });

    /* 未合併的實驗分支 */
    safe(function () { repo.branch('experiment/dark-mode'); });
    safe(function () { repo.checkout('experiment/dark-mode'); });
    seedWrite(repo, 'src/theme.css', [
      '/* 深色模式實驗（示意） */',
      ':root { color-scheme: dark; }',
      'body { background: #14181d; color: #e8e8e8; }',
      '.card { background: #1d232b; border-radius: 12px; }',
      ''
    ].join('\n'));
    seedCommit(repo, 'experiment: 深色模式主題草稿', DEMO_AUTHORS.kai,
      t0 + day * 10, ['src/theme.css']);
    safe(function () { repo.checkout('main'); });

    var readmeV2 = readmeV1 + [
      '## 功能',
      '',
      '- 茶品列表與關鍵字搜尋',
      '- 價格上限篩選',
      '- 使用指南文件',
      '',
      '版本：v1.0.0（示意資料）',
      ''
    ].join('\n');
    seedWrite(repo, 'README.md', readmeV2);
    seedCommit(repo, 'docs: README 補上功能列表', DEMO_AUTHORS.mei,
      t0 + day * 12, ['README.md']);

    /* 模擬遠端（示意）並 push，讓 ahead/behind 有意義 */
    safe(function () {
      attachSimulatedRemote(repo, 'origin',
        'https://example.invalid/tea-shop.git');
    });
    safe(function () { if (typeof repo.push === 'function') repo.push(); });

    /* 留下未提交變更，展示狀態徽章：M（未暫存）、A（已暫存）、?（未追蹤） */
    var utilV2 = utilV1.replace(
      'module.exports = { formatPrice, total };',
      [
        'function discount(amount, rate) {',
        '  return Math.round(amount * (1 - rate));',
        '}',
        '',
        'module.exports = { formatPrice, total, discount };'
      ].join('\n'));
    seedWrite(repo, 'src/util.js', utilV2);
    seedWrite(repo, 'src/cart.js', [
      "'use strict';",
      '',
      'class Cart {',
      '  constructor() { this.items = new Map(); }',
      '  add(tea, qty) {',
      '    const prev = this.items.get(tea.id) || { tea, qty: 0 };',
      '    prev.qty += qty || 1;',
      '    this.items.set(tea.id, prev);',
      '  }',
      '  list() { return Array.from(this.items.values()); }',
      '}',
      '',
      'module.exports = { Cart };',
      ''
    ].join('\n'));
    safe(function () { repo.stage('src/cart.js'); });
    seedWrite(repo, 'notes/todo.txt', [
      '待辦（示意）：',
      '- [ ] 購物車結帳頁',
      '- [ ] 會員登入',
      '- [ ] 深色模式是否合併？',
      ''
    ].join('\n'));
    if (!repo.name) safe(function () { repo.name = 'demo-tea-shop（示意）'; });
    repo.__isDemo = true;
    return repo;
  }
  /* 模擬遠端：引擎 setRemote(otherRepo) 需要另一個 repo 物件；
     fallback 則接受 URL。回傳遠端 repo（fallback 為 null）。 */
  function attachSimulatedRemote(repo, remoteName, urlLabel) {
    if (typeof repo.setRemote !== 'function') return null;
    if (repo.isFallback) {
      repo.setRemote(urlLabel || 'https://example.invalid/repo.git',
        remoteName || 'origin');
      return null;
    }
    var remoteRepo = engineInit(repoName(repo, 'repo') + '-remote（示意）');
    repo.setRemote(remoteRepo, remoteName || 'origin');
    safe(function () { repo.__remoteRepo = remoteRepo; });
    safe(function () { repo.__remoteUrl = urlLabel; });
    return remoteRepo;
  }
  function buildEmptyRepo(name) {
    var repo = engineInit(name || 'my-project');
    seedWrite(repo, 'README.md', '# ' + (name || 'my-project') + '\n\n在此撰寫專案說明。\n');
    return repo;
  }

  /* ================================================================== */
  /* 樣式（自給自足，data-vcs- 前綴，不依賴 css/data.css）                 */
  /* ================================================================== */

  var STYLE_ID = 'data-vcs-style';
  var CSS_TEXT = [
    '.data-vcs-root{position:relative;display:flex;flex-direction:column;height:100%;',
    'font:13px/1.5 -apple-system,"Segoe UI","Microsoft JhengHei",sans-serif;',
    'color:#e6edf3;background:#0d1117;overflow:hidden}',
    '.data-vcs-root *{box-sizing:border-box}',
    '.data-vcs-root button{font:inherit;cursor:pointer}',
    '.data-vcs-topbar{display:flex;align-items:center;gap:8px;padding:8px 10px;',
    'background:#161b22;border-bottom:1px solid #30363d;flex-wrap:wrap}',
    '.data-vcs-title{font-weight:700;font-size:14px;white-space:nowrap}',
    '.data-vcs-repo-name{color:#7ee787;font-weight:600;max-width:260px;',
    'overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.data-vcs-badge{display:inline-block;padding:0 6px;border-radius:10px;',
    'font-size:11px;line-height:18px;background:#21262d;border:1px solid #30363d;color:#c9d1d9}',
    '.data-vcs-badge-demo{background:#3a2d04;border-color:#9e6a03;color:#f0b429}',
    '.data-vcs-btn{background:#21262d;color:#e6edf3;border:1px solid #30363d;',
    'border-radius:6px;padding:4px 10px;white-space:nowrap}',
    '.data-vcs-btn:hover:not(:disabled){background:#30363d}',
    '.data-vcs-btn:disabled{opacity:.45;cursor:not-allowed}',
    '.data-vcs-btn-primary{background:#238636;border-color:#2ea043;color:#fff}',
    '.data-vcs-btn-primary:hover:not(:disabled){background:#2ea043}',
    '.data-vcs-btn-danger{background:#3d1418;border-color:#8e2f36;color:#ff9d97}',
    '.data-vcs-btn-danger:hover:not(:disabled){background:#5a1d22}',
    '.data-vcs-btn-sm{padding:1px 7px;font-size:12px;border-radius:5px}',
    '.data-vcs-select,.data-vcs-input,.data-vcs-textarea{background:#0d1117;color:#e6edf3;',
    'border:1px solid #30363d;border-radius:6px;padding:4px 8px;font:inherit}',
    '.data-vcs-select:focus,.data-vcs-input:focus,.data-vcs-textarea:focus{',
    'outline:2px solid #1f6feb;outline-offset:-1px}',
    '.data-vcs-branchbar{display:flex;align-items:center;gap:8px;padding:6px 10px;',
    'background:#10151c;border-bottom:1px solid #21262d;flex-wrap:wrap}',
    '.data-vcs-branch-current{color:#7ee787;font-weight:700}',
    '.data-vcs-main{flex:1;display:flex;min-height:0}',
    '.data-vcs-sidebar{width:262px;min-width:200px;border-right:1px solid #21262d;',
    'display:flex;flex-direction:column;min-height:0;background:#0f141b}',
    '.data-vcs-rightbar{width:302px;min-width:240px;border-left:1px solid #21262d;',
    'overflow-y:auto;background:#0f141b}',
    '.data-vcs-center{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0}',
    '.data-vcs-panel{border-bottom:1px solid #21262d;padding:8px 10px}',
    '.data-vcs-panel-title{display:flex;align-items:center;gap:6px;font-weight:700;',
    'font-size:12px;letter-spacing:.04em;color:#9fb3c8;margin-bottom:6px;text-transform:none}',
    '.data-vcs-panel-title .data-vcs-spacer{flex:1}',
    '.data-vcs-spacer{flex:1}',
    '.data-vcs-scroll{overflow-y:auto;min-height:0}',
    '.data-vcs-tree{flex:1;overflow-y:auto;padding:4px 2px;min-height:80px}',
    '.data-vcs-tree-row{display:flex;align-items:center;gap:5px;padding:2px 6px;',
    'border-radius:5px;cursor:pointer;white-space:nowrap}',
    '.data-vcs-tree-row:hover{background:#1c2430}',
    '.data-vcs-tree-row.data-vcs-selected{background:#1f3a5f}',
    '.data-vcs-tree-dir{color:#9fb3c8;font-weight:600}',
    '.data-vcs-tree-name{overflow:hidden;text-overflow:ellipsis}',
    '.data-vcs-status-badge{margin-left:auto;font-size:11px;font-weight:700;',
    'min-width:16px;text-align:center;border-radius:4px;padding:0 3px}',
    '.data-vcs-st-M{color:#f0b429;background:#3a2d04}',
    '.data-vcs-st-A{color:#7ee787;background:#0f2d1a}',
    '.data-vcs-st-D{color:#ff9d97;background:#3d1418}',
    '.data-vcs-st-Q{color:#79c0ff;background:#12283f}',
    '.data-vcs-st-R{color:#d2a8ff;background:#2a1a45}',
    '.data-vcs-st-X{color:#fff;background:#b62324}',
    '.data-vcs-file-row{display:flex;align-items:center;gap:6px;padding:3px 4px;',
    'border-radius:5px;cursor:pointer}',
    '.data-vcs-file-row:hover{background:#1c2430}',
    '.data-vcs-file-path{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
    'font-family:ui-monospace,Consolas,monospace;font-size:12px}',
    '.data-vcs-empty{color:#8b949e;padding:10px;text-align:center;font-size:12px}',
    '.data-vcs-tabs{display:flex;gap:2px;padding:6px 8px 0;background:#10151c;',
    'border-bottom:1px solid #21262d;align-items:center;flex-wrap:wrap}',
    '.data-vcs-tab{background:transparent;border:1px solid transparent;border-bottom:none;',
    'color:#9fb3c8;padding:5px 12px;border-radius:7px 7px 0 0}',
    '.data-vcs-tab.data-vcs-active{background:#0d1117;color:#e6edf3;border-color:#21262d;',
    'font-weight:700}',
    '.data-vcs-editor-wrap{flex:1;display:flex;min-height:0;position:relative}',
    '.data-vcs-gutter{padding:10px 6px;text-align:right;color:#57606a;background:#0a0e13;',
    'font:12px/1.55 ui-monospace,Consolas,monospace;overflow:hidden;user-select:none;',
    'min-width:44px;border-right:1px solid #1c2430;white-space:pre}',
    '.data-vcs-editor{flex:1;resize:none;border:none;outline:none;background:#0d1117;',
    'color:#e6edf3;padding:10px 12px;font:12.5px/1.55 ui-monospace,Consolas,monospace;',
    'white-space:pre;overflow:auto}',
    '.data-vcs-pane{flex:1;overflow:auto;padding:10px 12px;min-height:0}',
    '.data-vcs-diff-table{border-collapse:collapse;width:100%;',
    'font:12px/1.5 ui-monospace,Consolas,monospace}',
    '.data-vcs-diff-table td{padding:0 6px;vertical-align:top}',
    '.data-vcs-diff-no{color:#57606a;text-align:right;user-select:none;width:38px;',
    'background:rgba(255,255,255,.02)}',
    '.data-vcs-diff-sign{width:16px;text-align:center;user-select:none;font-weight:700}',
    '.data-vcs-diff-text{white-space:pre-wrap;word-break:break-all}',
    '.data-vcs-diff-add{background:rgba(46,160,67,.16)}',
    '.data-vcs-diff-add .data-vcs-diff-sign{color:#7ee787}',
    '.data-vcs-diff-del{background:rgba(248,81,73,.14)}',
    '.data-vcs-diff-del .data-vcs-diff-sign{color:#ff9d97}',
    '.data-vcs-diff-ctx{color:#c9d1d9}',
    '.data-vcs-diff-hunk{color:#79c0ff;background:rgba(56,139,253,.12)}',
    '.data-vcs-diff-fold{color:#8b949e;text-align:center;background:#10151c;font-size:11px}',
    '.data-vcs-diff-stats{font-family:ui-monospace,Consolas,monospace;font-size:12px;',
    'margin:4px 0}',
    '.data-vcs-add{color:#7ee787}.data-vcs-del{color:#ff9d97}',
    '.data-vcs-history{border-top:1px solid #30363d;background:#0f141b;',
    'display:flex;flex-direction:column;max-height:46%}',
    '.data-vcs-history-body{display:flex;min-height:0;flex:1}',
    '.data-vcs-graph-scroll{flex:1.4;overflow:auto;min-width:0}',
    '.data-vcs-detail{flex:1;border-left:1px solid #21262d;overflow-y:auto;',
    'padding:8px 12px;min-width:260px}',
    '.data-vcs-commit-row{cursor:pointer}',
    '.data-vcs-commit-row:hover .data-vcs-commit-msg{color:#79c0ff}',
    '.data-vcs-commit-row.data-vcs-selected .data-vcs-commit-msg{color:#7ee787;font-weight:700}',
    '.data-vcs-hash{font-family:ui-monospace,Consolas,monospace;color:#f0b429;font-size:12px}',
    '.data-vcs-meta{color:#8b949e;font-size:12px}',
    '.data-vcs-statusbar{display:flex;gap:14px;align-items:center;padding:4px 10px;',
    'background:#161b22;border-top:1px solid #30363d;font-size:12px;color:#9fb3c8;',
    'flex-wrap:wrap}',
    '.data-vcs-modal-backdrop{position:absolute;inset:0;background:rgba(0,0,0,.55);',
    'display:flex;align-items:center;justify-content:center;z-index:50;padding:16px}',
    '.data-vcs-modal{background:#161b22;border:1px solid #30363d;border-radius:12px;',
    'padding:16px;width:min(560px,96%);max-height:92%;overflow-y:auto;',
    'box-shadow:0 18px 50px rgba(0,0,0,.55)}',
    '.data-vcs-modal h3{margin:0 0 10px;font-size:15px}',
    '.data-vcs-field{margin-bottom:10px}',
    '.data-vcs-field label{display:block;font-size:12px;color:#9fb3c8;margin-bottom:3px}',
    '.data-vcs-field input,.data-vcs-field textarea,.data-vcs-field select{width:100%}',
    '.data-vcs-modal-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:14px}',
    '.data-vcs-list-item{display:flex;align-items:center;gap:7px;padding:5px 6px;',
    'border-radius:6px}',
    '.data-vcs-list-item:hover{background:#1c2430}',
    '.data-vcs-blame-table{border-collapse:collapse;width:100%;',
    'font:12px/1.55 ui-monospace,Consolas,monospace}',
    '.data-vcs-blame-table td{padding:1px 7px;vertical-align:top;border-bottom:1px solid #161c24}',
    '.data-vcs-blame-meta{white-space:nowrap;color:#9fb3c8;font-size:11px}',
    '.data-vcs-blame-text{white-space:pre-wrap;word-break:break-all}',
    '.data-vcs-conflict-file{border:1px solid #8e2f36;border-radius:9px;padding:10px;',
    'margin-bottom:12px;background:#170d10}',
    '.data-vcs-conflict-cols{display:grid;grid-template-columns:1fr 1fr;gap:8px}',
    '.data-vcs-conflict-col pre{background:#0d1117;border:1px solid #30363d;border-radius:6px;',
    'padding:8px;max-height:180px;overflow:auto;white-space:pre-wrap;font-size:12px;margin:4px 0}',
    '.data-vcs-toast{position:absolute;right:12px;bottom:36px;z-index:60;background:#1c2430;',
    'border:1px solid #30363d;border-left:3px solid #2ea043;border-radius:8px;',
    'padding:8px 12px;max-width:380px;box-shadow:0 10px 30px rgba(0,0,0,.5)}',
    '.data-vcs-toast-error{border-left-color:#f85149}',
    '.data-vcs-kbd{background:#21262d;border:1px solid #30363d;border-bottom-width:2px;',
    'border-radius:4px;padding:0 5px;font-family:ui-monospace,Consolas,monospace;font-size:11px}',
    '.data-vcs-help-table{border-collapse:collapse;width:100%}',
    '.data-vcs-help-table td{padding:4px 8px;border-bottom:1px solid #21262d}',
    '@media (max-width:900px){.data-vcs-rightbar{display:none}',
    '.data-vcs-sidebar{width:200px}}'
  ].join('\n');
  function ensureStyle() {
    if (typeof document === 'undefined') return;
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS_TEXT;
    (document.head || document.documentElement).appendChild(style);
  }

  /* ================================================================== */
  /* 應用程式本體                                                        */
  /* ================================================================== */

  var STORAGE_REPO_KEY = 'data-vcs:repo';
  var STORAGE_META_KEY = 'data-vcs:meta';
  var STORAGE_SETTINGS_KEY = 'data-vcs:settings';
  var MAX_PERSIST_BYTES = 1500000;

  function openApp(args, win) {
    ensureStyle();
    args = args || {};
    var root = document.createElement('div');
    root.className = 'data-vcs-root';
    win.body.appendChild(root);

    var savedSettings = storageGet(STORAGE_SETTINGS_KEY, {}) || {};
    var state = {
      repo: null,
      repoLabel: '',
      isDemo: false,
      repos: [],               /* [{key,label,repo,isDemo,source}] */
      repoSeq: 0,
      snap: null,              /* 最近一次 snapshot */
      selectedPath: null,
      editorPath: null,
      editorLoaded: '',
      editorDirty: false,
      tab: 'editor',           /* editor | diff | blame */
      diffMode: 'working',     /* working | staged */
      diffShowAll: false,
      collapsedDirs: {},
      fileFilter: '',
      historyFilter: '',
      historyOpen: true,
      selectedCommit: null,
      commitDetail: null,
      conflicts: null,         /* {from, files:{path:{...resolution}}} */
      author: {
        name: str(savedSettings.authorName, 'WhiskyBoss 使用者'),
        email: str(savedSettings.authorEmail, 'user@kavalan.local')
      },
      remoteInfo: null,
      persistNote: '',
      busy: false
    };

    root.innerHTML = [
      '<div class="data-vcs-topbar">',
      '  <span class="data-vcs-title">🌿 版本控制</span>',
      '  <select class="data-vcs-select" data-ref="repoSelect" title="切換儲存庫"></select>',
      '  <span class="data-vcs-repo-name" data-ref="repoName"></span>',
      '  <span data-ref="demoBadge"></span>',
      '  <button class="data-vcs-btn" data-action="new-repo">＋ 新儲存庫</button>',
      '  <button class="data-vcs-btn" data-action="open-vfs">📂 開啟 .kvcs.json</button>',
      '  <button class="data-vcs-btn" data-action="demo">🎬 示範儲存庫（示意）</button>',
      '  <span class="data-vcs-spacer"></span>',
      '  <button class="data-vcs-btn" data-action="sync-to">⬆ 同步到 VFS</button>',
      '  <button class="data-vcs-btn" data-action="sync-from">⬇ 從 VFS 同步</button>',
      '  <button class="data-vcs-btn" data-action="export">匯出 JSON</button>',
      '  <button class="data-vcs-btn" data-action="import">匯入 JSON</button>',
      '  <button class="data-vcs-btn" data-action="help" title="說明與快捷鍵">？</button>',
      '</div>',
      '<div class="data-vcs-branchbar" data-ref="branchBar"></div>',
      '<div class="data-vcs-main">',
      '  <div class="data-vcs-sidebar">',
      '    <div class="data-vcs-panel" style="padding-bottom:4px">',
      '      <div class="data-vcs-panel-title">📁 檔案',
      '        <span class="data-vcs-spacer"></span>',
      '        <button class="data-vcs-btn data-vcs-btn-sm" data-action="new-file">＋ 檔案</button>',
      '        <button class="data-vcs-btn data-vcs-btn-sm" data-action="refresh" title="重新整理">↻</button>',
      '      </div>',
      '      <input class="data-vcs-input" data-ref="fileSearch" placeholder="搜尋檔案… (Ctrl+K)" style="width:100%">',
      '    </div>',
      '    <div class="data-vcs-tree" data-ref="tree"></div>',
      '    <div class="data-vcs-panel" style="max-height:44%;display:flex;flex-direction:column">',
      '      <div class="data-vcs-panel-title">🧺 暫存區（Staging）',
      '        <span class="data-vcs-spacer"></span>',
      '        <button class="data-vcs-btn data-vcs-btn-sm" data-action="stage-all">全部暫存</button>',
      '        <button class="data-vcs-btn data-vcs-btn-sm" data-action="unstage-all">全部取消</button>',
      '      </div>',
      '      <div class="data-vcs-scroll" data-ref="staging"></div>',
      '    </div>',
      '  </div>',
      '  <div class="data-vcs-center">',
      '    <div class="data-vcs-tabs">',
      '      <button class="data-vcs-tab" data-action="tab" data-tab="editor">✏️ 編輯器</button>',
      '      <button class="data-vcs-tab" data-action="tab" data-tab="diff">🔍 差異</button>',
      '      <button class="data-vcs-tab" data-action="tab" data-tab="blame">👤 Blame</button>',
      '      <span class="data-vcs-spacer"></span>',
      '      <span class="data-vcs-meta" data-ref="editorMeta"></span>',
      '      <button class="data-vcs-btn data-vcs-btn-sm" data-action="rename-file">重新命名</button>',
      '      <button class="data-vcs-btn data-vcs-btn-sm" data-action="duplicate-file">複製</button>',
      '      <button class="data-vcs-btn data-vcs-btn-sm data-vcs-btn-danger" data-action="delete-file">刪除</button>',
      '      <button class="data-vcs-btn data-vcs-btn-sm data-vcs-btn-primary" data-action="save-file">💾 儲存 (Ctrl+S)</button>',
      '    </div>',
      '    <div data-ref="findBar" style="display:none;gap:6px;padding:6px 10px;',
      '      background:#10151c;border-bottom:1px solid #21262d;align-items:center">',
      '      <input class="data-vcs-input" data-ref="findInput" placeholder="在檔案中尋找…" style="flex:1">',
      '      <button class="data-vcs-btn data-vcs-btn-sm" data-action="find-next">下一個</button>',
      '      <span class="data-vcs-meta" data-ref="findMeta"></span>',
      '      <button class="data-vcs-btn data-vcs-btn-sm" data-action="find-close">✕</button>',
      '    </div>',
      '    <div class="data-vcs-editor-wrap" data-ref="editorWrap">',
      '      <div class="data-vcs-gutter" data-ref="gutter">1</div>',
      '      <textarea class="data-vcs-editor" data-ref="editor" spellcheck="false"',
      '        placeholder="從左側選擇檔案開始編輯…"></textarea>',
      '    </div>',
      '    <div class="data-vcs-pane" data-ref="diffPane" style="display:none"></div>',
      '    <div class="data-vcs-pane" data-ref="blamePane" style="display:none"></div>',
      '  </div>',
      '  <div class="data-vcs-rightbar">',
      '    <div class="data-vcs-panel">',
      '      <div class="data-vcs-panel-title">✅ 提交（Commit）</div>',
      '      <textarea class="data-vcs-textarea" data-ref="commitMsg" rows="3"',
      '        placeholder="提交訊息，例如 feat: 新增購物車&#10;（Ctrl+Enter 快速提交）"',
      '        style="width:100%;resize:vertical"></textarea>',
      '      <div style="display:flex;gap:6px;margin-top:6px">',
      '        <input class="data-vcs-input" data-ref="authorName" placeholder="作者名稱" style="flex:1;min-width:0">',
      '        <input class="data-vcs-input" data-ref="authorEmail" placeholder="作者 email" style="flex:1.2;min-width:0">',
      '      </div>',
      '      <button class="data-vcs-btn data-vcs-btn-primary" data-action="commit"',
      '        data-ref="commitBtn" style="width:100%;margin-top:8px;padding:7px">提交已暫存變更</button>',
      '      <div class="data-vcs-meta" data-ref="commitHint" style="margin-top:4px"></div>',
      '    </div>',
      '    <div class="data-vcs-panel" data-ref="branchPanel"></div>',
      '    <div class="data-vcs-panel" data-ref="remotePanel"></div>',
      '    <div class="data-vcs-panel" data-ref="stashPanel"></div>',
      '    <div class="data-vcs-panel" data-ref="tagPanel"></div>',
      '  </div>',
      '</div>',
      '<div class="data-vcs-history" data-ref="historyPanel"></div>',
      '<div class="data-vcs-statusbar" data-ref="statusBar"></div>'
    ].join('\n');

    var refs = {};
    root.querySelectorAll('[data-ref]').forEach(function (el) {
      refs[el.getAttribute('data-ref')] = el;
    });
    refs.authorName.value = state.author.name;
    refs.authorEmail.value = state.author.email;

    /* ---------------- 通用 UI 元件 ---------------- */

    function toast(message, isError) {
      var old = root.querySelector('.data-vcs-toast');
      if (old) old.remove();
      var el = document.createElement('div');
      el.className = 'data-vcs-toast' + (isError ? ' data-vcs-toast-error' : '');
      el.textContent = message;
      root.appendChild(el);
      setTimeout(function () { if (el.parentNode) el.remove(); }, isError ? 6000 : 3600);
    }
    function fail(prefix, e) {
      var msg = prefix + '：' + errMsg(e);
      toast(msg, true);
      notify('版本控制', msg, '⚠️');
    }
    function showModal(options) {
      return new Promise(function (resolve) {
        var backdrop = document.createElement('div');
        backdrop.className = 'data-vcs-modal-backdrop';
        var actions = options.actions || [{ id: 'ok', label: '確定', primary: true }];
        backdrop.innerHTML =
          '<div class="data-vcs-modal" ' +
          (options.wide ? 'style="width:min(920px,98%)"' : '') + '>' +
          '<h3>' + esc(options.title || '') + '</h3>' +
          '<div data-modal-body>' + (options.bodyHTML || '') + '</div>' +
          '<div class="data-vcs-modal-actions">' +
          actions.map(function (a) {
            return '<button class="data-vcs-btn' +
              (a.primary ? ' data-vcs-btn-primary' : '') +
              (a.danger ? ' data-vcs-btn-danger' : '') +
              '" data-modal-action="' + esc(a.id) + '">' + esc(a.label) + '</button>';
          }).join('') +
          '</div></div>';
        root.appendChild(backdrop);
        var done = false;
        function finish(value) {
          if (done) return;
          done = true;
          backdrop.remove();
          resolve(value);
        }
        backdrop.addEventListener('click', function (ev) {
          if (ev.target === backdrop && options.dismissible !== false) finish(null);
          var btn = ev.target.closest ? ev.target.closest('[data-modal-action]') : null;
          if (btn) {
            var id = btn.getAttribute('data-modal-action');
            if (options.onAction) {
              var result = options.onAction(id, backdrop);
              if (result === false) return; /* 驗證未過，留在 modal */
              finish(result === undefined ? id : result);
            } else {
              finish(id);
            }
          }
        });
        backdrop.addEventListener('keydown', function (ev) {
          if (ev.key === 'Escape' && options.dismissible !== false) finish(null);
          if (ev.key === 'Enter' && options.enterAction &&
              ev.target.tagName !== 'TEXTAREA') {
            ev.preventDefault();
            var primary = backdrop.querySelector(
              '[data-modal-action="' + options.enterAction + '"]');
            if (primary) primary.click();
          }
        });
        var first = backdrop.querySelector('input,textarea,select');
        if (first) setTimeout(function () { first.focus(); first.select && first.select(); }, 30);
        if (options.onOpen) options.onOpen(backdrop, finish);
      });
    }
    function confirmModal(title, bodyHTML, okLabel, danger) {
      return showModal({
        title: title,
        bodyHTML: '<div>' + bodyHTML + '</div>',
        actions: [
          { id: 'cancel', label: '取消' },
          { id: 'ok', label: okLabel || '確定', primary: !danger, danger: !!danger }
        ],
        enterAction: 'ok'
      }).then(function (id) { return id === 'ok'; });
    }
    function formModal(title, fields, okLabel) {
      var body = fields.map(function (f) {
        var control;
        if (f.type === 'textarea') {
          control = '<textarea class="data-vcs-textarea" data-field="' + esc(f.key) +
            '" rows="' + (f.rows || 4) + '" placeholder="' + esc(f.placeholder || '') +
            '">' + esc(f.value || '') + '</textarea>';
        } else if (f.type === 'select') {
          control = '<select class="data-vcs-select" data-field="' + esc(f.key) + '">' +
            (f.options || []).map(function (o) {
              var val = isObj(o) ? o.value : o;
              var label = isObj(o) ? o.label : o;
              return '<option value="' + esc(val) + '"' +
                (String(val) === String(f.value) ? ' selected' : '') + '>' +
                esc(label) + '</option>';
            }).join('') + '</select>';
        } else {
          control = '<input class="data-vcs-input" data-field="' + esc(f.key) +
            '" type="' + esc(f.type || 'text') + '" value="' + esc(f.value || '') +
            '" placeholder="' + esc(f.placeholder || '') + '">';
        }
        return '<div class="data-vcs-field"><label>' + esc(f.label) + '</label>' +
          control +
          (f.hint ? '<div class="data-vcs-meta">' + esc(f.hint) + '</div>' : '') +
          '</div>';
      }).join('');
      return showModal({
        title: title, bodyHTML: body, enterAction: 'ok',
        actions: [
          { id: 'cancel', label: '取消' },
          { id: 'ok', label: okLabel || '確定', primary: true }
        ],
        onAction: function (id, backdrop) {
          if (id !== 'ok') return null;
          var values = {};
          var valid = true;
          fields.forEach(function (f) {
            var el = backdrop.querySelector('[data-field="' + f.key + '"]');
            values[f.key] = el ? el.value : '';
            if (f.required && !String(values[f.key]).trim()) {
              valid = false;
              if (el) el.style.borderColor = '#f85149';
            }
          });
          if (!valid) { toast('請填寫必填欄位', true); return false; }
          return values;
        }
      });
    }
    function infoModal(title, bodyHTML, wide) {
      return showModal({
        title: title, bodyHTML: bodyHTML, wide: wide,
        actions: [{ id: 'ok', label: '關閉', primary: true }]
      });
    }
    /* VFS 檔案／資料夾挑選器 */
    function vfsPicker(title, filterFn, manualLabel, manualValue) {
      var items = fs() ? fsScan('/home/user', 6, 800).filter(filterFn) : [];
      var listHTML = items.length
        ? items.map(function (e) {
            return '<div class="data-vcs-list-item" data-pick="' + esc(e.path) +
              '" style="cursor:pointer"><span>' +
              (e.type === 'dir' ? '📁' : fileIcon(e.path)) + '</span>' +
              '<span class="data-vcs-file-path">' + esc(e.path) + '</span>' +
              '<span class="data-vcs-meta">' +
              (e.type === 'dir' ? '' : fmtBytes(e.size)) + '</span></div>';
          }).join('')
        : '<div class="data-vcs-empty">VFS 中找不到符合的項目，可在下方手動輸入路徑</div>';
      return showModal({
        title: title, wide: true, enterAction: 'ok',
        bodyHTML:
          '<div style="max-height:320px;overflow-y:auto;border:1px solid #21262d;' +
          'border-radius:8px;padding:4px">' + listHTML + '</div>' +
          '<div class="data-vcs-field" style="margin-top:10px"><label>' +
          esc(manualLabel || '或手動輸入路徑') + '</label>' +
          '<input class="data-vcs-input" data-field="path" value="' +
          esc(manualValue || '') + '" placeholder="/home/user/…"></div>',
        actions: [
          { id: 'cancel', label: '取消' },
          { id: 'ok', label: '選擇', primary: true }
        ],
        onOpen: function (backdrop, finish) {
          backdrop.querySelectorAll('[data-pick]').forEach(function (el) {
            el.addEventListener('click', function () {
              finish(el.getAttribute('data-pick'));
            });
          });
        },
        onAction: function (id, backdrop) {
          if (id !== 'ok') return null;
          var input = backdrop.querySelector('[data-field="path"]');
          var value = input ? input.value.trim() : '';
          if (!value) { toast('請選擇或輸入路徑', true); return false; }
          return value;
        }
      });
    }

    /* ---------------- Snapshot：一次抓齊引擎狀態 ---------------- */

    function currentBranchName(statusBranch, branches) {
      var direct = safe(function () {
        return typeof state.repo.currentBranch === 'function'
          ? state.repo.currentBranch() : null;
      }, null);
      if (isObj(direct)) direct = pick(direct, ['name', 'branch'], null);
      if (direct) return str(direct);
      if (statusBranch) return statusBranch;
      var cur = (branches || []).filter(function (b) { return b.current; })[0];
      return cur ? cur.name : 'main';
    }
    function takeSnapshot() {
      var repo = state.repo;
      var statusRaw = safe(function () { return repo.status(); }, {});
      var status = normalizeStatus(statusRaw);
      var files = normalizeFileList(safe(function () { return repo.listFiles(); }, []));
      var fileMap = {};
      files.forEach(function (f) {
        fileMap[f.path] = {
          path: f.path, exists: true, size: f.size,
          staged: null, unstaged: null, conflict: false
        };
      });
      Object.keys(status.map).forEach(function (p) {
        var s = status.map[p];
        if (!fileMap[p]) {
          fileMap[p] = {
            path: p, exists: s.unstaged !== 'D' && s.staged !== 'D',
            size: null, staged: null, unstaged: null, conflict: false
          };
        }
        fileMap[p].staged = s.staged;
        fileMap[p].unstaged = s.unstaged;
        fileMap[p].conflict = !!s.conflict;
      });
      var branchesRaw = safe(function () { return repo.branches(); }, []);
      var branches = normalizeBranches(branchesRaw, status.branch);
      var current = currentBranchName(status.branch, branches);
      branches.forEach(function (b) { b.current = b.name === current; });
      if (!branches.length) branches = [{ name: current, current: true, head: null }];
      var log = normalizeLog(safe(function () { return repo.log(); }, []));
      var logById = {};
      log.forEach(function (c) { logById[c.id] = c; });
      var tags = normalizeTags(safe(function () { return repo.tags(); }, []));
      var stash = normalizeStash(safe(function () { return repo.stashList(); }, []));
      var aheadBehind = normalizeAheadBehind(
        safe(function () { return repo.aheadBehind(); }, null));
      var graph = normalizeGraph(
        safe(function () { return repo.graph(); }, null), log);
      var counts = { staged: 0, unstaged: 0, untracked: 0, conflicts: 0 };
      Object.keys(fileMap).forEach(function (p) {
        var f = fileMap[p];
        if (f.staged) counts.staged++;
        if (f.unstaged === '?') counts.untracked++;
        else if (f.unstaged && f.unstaged !== '!') counts.unstaged++;
        if (f.conflict) counts.conflicts++;
      });
      return {
        fileMap: fileMap,
        paths: Object.keys(fileMap).sort(),
        branches: branches, currentBranch: current,
        log: log, logById: logById, tags: tags, stash: stash,
        aheadBehind: aheadBehind, graph: graph, counts: counts,
        clean: !counts.staged && !counts.unstaged && !counts.untracked && !counts.conflicts
      };
    }
    function statusBadge(code, title) {
      if (!code) return '';
      var cls = code === '?' ? 'Q' : (code === '!' ? 'X' : code);
      return '<span class="data-vcs-status-badge data-vcs-st-' + cls +
        '" title="' + esc(title || '') + '">' + esc(code) + '</span>';
    }
    function statusLabel(code) {
      return { M: '已修改', A: '新增', D: '已刪除', '?': '未追蹤',
        R: '已重新命名', C: '已複製', '!': '衝突' }[code] || code || '';
    }

    /* ---------------- 渲染：頂列 / 分支列 / 檔案樹 / 暫存區 ---------------- */

    function renderTop() {
      refs.repoSelect.innerHTML = state.repos.map(function (r) {
        return '<option value="' + esc(r.key) + '"' +
          (r.repo === state.repo ? ' selected' : '') + '>' +
          esc(r.label) + '</option>';
      }).join('');
      refs.repoName.textContent = repoName(state.repo, state.repoLabel);
      refs.repoName.title = refs.repoName.textContent;
      refs.demoBadge.innerHTML = state.isDemo
        ? '<span class="data-vcs-badge data-vcs-badge-demo">示意資料</span>' : '';
      safe(function () {
        if (win.setTitle) win.setTitle('版本控制 — ' + refs.repoName.textContent);
      });
    }
    function renderBranchBar() {
      var snap = state.snap;
      var ab = snap.aheadBehind;
      var remoteText = state.remoteInfo || ab.hasRemote
        ? '☁️ 遠端（示意） ↑' + ab.ahead + ' ↓' + ab.behind
        : '☁️ 尚未設定遠端';
      refs.branchBar.innerHTML =
        '<span>🌿 目前分支：<span class="data-vcs-branch-current">' +
        esc(snap.currentBranch) + '</span></span>' +
        '<select class="data-vcs-select" data-ref-change="branchSelect" title="切換分支">' +
        snap.branches.map(function (b) {
          return '<option value="' + esc(b.name) + '"' +
            (b.current ? ' selected' : '') + '>' + esc(b.name) +
            (b.head ? ' (' + shortId(b.head) + ')' : '') + '</option>';
        }).join('') + '</select>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="new-branch">＋ 分支</button>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="merge">🔀 合併分支…</button>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="delete-branch">刪除分支</button>' +
        (state.conflicts
          ? '<span class="data-vcs-badge" style="background:#b62324;color:#fff">' +
            '⚠️ 合併衝突處理中</span>' +
            '<button class="data-vcs-btn data-vcs-btn-sm" data-action="show-conflicts">處理衝突</button>'
          : '') +
        '<span class="data-vcs-spacer"></span>' +
        '<span class="data-vcs-meta">' + esc(remoteText) + '</span>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="pull">⬇ Pull</button>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="push">⬆ Push</button>' +
        '<span class="data-vcs-badge">' +
        (snap.clean ? '✓ 工作區乾淨' :
          '已暫存 ' + snap.counts.staged + ' · 未暫存 ' + snap.counts.unstaged +
          ' · 未追蹤 ' + snap.counts.untracked) + '</span>';
    }
    function buildTree(paths) {
      var rootNode = { dirs: {}, files: [] };
      paths.forEach(function (p) {
        var parts = p.split('/');
        var node = rootNode;
        for (var i = 0; i < parts.length - 1; i++) {
          if (!node.dirs[parts[i]]) node.dirs[parts[i]] = { dirs: {}, files: [] };
          node = node.dirs[parts[i]];
        }
        node.files.push(p);
      });
      return rootNode;
    }
    function renderTree() {
      var snap = state.snap;
      var filter = state.fileFilter.trim().toLowerCase();
      var paths = snap.paths.filter(function (p) {
        return !filter || p.toLowerCase().indexOf(filter) >= 0;
      });
      if (!paths.length) {
        refs.tree.innerHTML = '<div class="data-vcs-empty">' +
          (filter ? '找不到符合「' + esc(filter) + '」的檔案' : '儲存庫尚無檔案') +
          '</div>';
        return;
      }
      var tree = buildTree(paths);
      var html = [];
      function dirStatus(prefix) {
        var worst = null;
        snap.paths.forEach(function (p) {
          if (p.indexOf(prefix + '/') !== 0) return;
          var f = snap.fileMap[p];
          var code = f.conflict ? '!' : (f.unstaged || f.staged);
          if (code && (!worst || code === '!')) worst = code;
        });
        return worst;
      }
      function walk(node, prefix, depth) {
        Object.keys(node.dirs).sort().forEach(function (dir) {
          var full = prefix ? prefix + '/' + dir : dir;
          var collapsed = !!state.collapsedDirs[full] && !filter;
          html.push(
            '<div class="data-vcs-tree-row data-vcs-tree-dir" data-action="toggle-dir" ' +
            'data-path="' + esc(full) + '" style="padding-left:' + (6 + depth * 14) + 'px">' +
            '<span>' + (collapsed ? '▸' : '▾') + '</span><span>📁</span>' +
            '<span class="data-vcs-tree-name">' + esc(dir) + '</span>' +
            statusBadge(dirStatus(full), '資料夾內有變更') + '</div>');
          if (!collapsed) walk(node.dirs[dir], full, depth + 1);
        });
        node.files.slice().sort().forEach(function (p) {
          var f = snap.fileMap[p];
          var badges = '';
          if (f.conflict) badges += statusBadge('!', '合併衝突');
          else {
            if (f.staged) badges += statusBadge(f.staged, '已暫存：' + statusLabel(f.staged));
            if (f.unstaged) badges += statusBadge(f.unstaged, statusLabel(f.unstaged));
          }
          html.push(
            '<div class="data-vcs-tree-row' +
            (p === state.selectedPath ? ' data-vcs-selected' : '') +
            '" data-action="open-file" data-path="' + esc(p) + '" title="' + esc(p) +
            '" style="padding-left:' + (6 + depth * 14 + 14) + 'px">' +
            '<span>' + fileIcon(p) + '</span>' +
            '<span class="data-vcs-tree-name"' +
            (f.exists ? '' : ' style="text-decoration:line-through;color:#8b949e"') +
            '>' + esc(baseName(p)) + '</span>' + badges + '</div>');
        });
      }
      walk(tree, '', 0);
      refs.tree.innerHTML = html.join('');
    }
    function stagingRow(f, kind) {
      var code = kind === 'staged' ? f.staged : f.unstaged;
      var buttons = kind === 'staged'
        ? '<button class="data-vcs-btn data-vcs-btn-sm" data-action="unstage" data-path="' +
          esc(f.path) + '" title="取消暫存">−</button>'
        : '<button class="data-vcs-btn data-vcs-btn-sm" data-action="stage" data-path="' +
          esc(f.path) + '" title="暫存此檔案">＋</button>' +
          (code === '?' || code === 'D'
            ? ''
            : '<button class="data-vcs-btn data-vcs-btn-sm" data-action="discard" data-path="' +
              esc(f.path) + '" title="捨棄工作區變更">↩</button>');
      return '<div class="data-vcs-file-row" data-action="staging-diff" data-path="' +
        esc(f.path) + '" data-kind="' + kind + '" title="' + esc(f.path) + '">' +
        statusBadge(code, statusLabel(code)) +
        '<span class="data-vcs-file-path">' + esc(f.path) + '</span>' + buttons + '</div>';
    }
    function renderStaging() {
      var snap = state.snap;
      var unstaged = snap.paths.map(function (p) { return snap.fileMap[p]; })
        .filter(function (f) { return f.unstaged && !f.conflict; });
      var staged = snap.paths.map(function (p) { return snap.fileMap[p]; })
        .filter(function (f) { return f.staged; });
      var conflicts = snap.paths.map(function (p) { return snap.fileMap[p]; })
        .filter(function (f) { return f.conflict; });
      var html = '';
      if (conflicts.length) {
        html += '<div class="data-vcs-meta" style="color:#ff9d97;font-weight:700">' +
          '⚠️ 衝突（' + conflicts.length + '）</div>' +
          conflicts.map(function (f) {
            return '<div class="data-vcs-file-row" data-action="show-conflicts">' +
              statusBadge('!', '合併衝突') +
              '<span class="data-vcs-file-path">' + esc(f.path) + '</span></div>';
          }).join('');
      }
      html += '<div class="data-vcs-meta" style="font-weight:700;margin-top:2px">' +
        '未暫存變更（' + unstaged.length + '）</div>';
      html += unstaged.length
        ? unstaged.map(function (f) { return stagingRow(f, 'unstaged'); }).join('')
        : '<div class="data-vcs-empty" style="padding:4px">無</div>';
      html += '<div class="data-vcs-meta" style="font-weight:700;margin-top:8px">' +
        '已暫存（' + staged.length + '）</div>';
      html += staged.length
        ? staged.map(function (f) { return stagingRow(f, 'staged'); }).join('')
        : '<div class="data-vcs-empty" style="padding:4px">無 — 暫存檔案後即可提交</div>';
      refs.staging.innerHTML = html;
      refs.commitBtn.disabled = !staged.length && !state.conflicts;
      refs.commitBtn.textContent = state.conflicts
        ? '完成合併提交（先處理衝突）'
        : '提交已暫存變更' + (staged.length ? '（' + staged.length + ' 個檔案）' : '');
      refs.commitHint.textContent = staged.length
        ? '將提交到分支 ' + snap.currentBranch + '，作者 ' +
          state.author.name + ' <' + state.author.email + '>'
        : '提示：點檔案列可看差異，＋ 暫存、− 取消暫存。';
    }

    /* ---------------- 渲染：右欄面板 ---------------- */

    function renderBranchPanel() {
      var snap = state.snap;
      refs.branchPanel.innerHTML =
        '<div class="data-vcs-panel-title">🌿 分支（' + snap.branches.length + '）' +
        '<span class="data-vcs-spacer"></span>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="new-branch">＋ 新分支</button></div>' +
        snap.branches.map(function (b) {
          return '<div class="data-vcs-list-item">' +
            '<span>' + (b.current ? '●' : '○') + '</span>' +
            '<span class="data-vcs-file-path" style="' +
            (b.current ? 'color:#7ee787;font-weight:700' : '') + '">' +
            esc(b.name) + '</span>' +
            (b.head ? '<span class="data-vcs-hash">' + shortId(b.head) + '</span>' : '') +
            (b.current ? '<span class="data-vcs-badge">目前</span>'
              : '<button class="data-vcs-btn data-vcs-btn-sm" data-action="checkout" data-branch="' +
                esc(b.name) + '">切換</button>' +
                '<button class="data-vcs-btn data-vcs-btn-sm" data-action="merge-branch" data-branch="' +
                esc(b.name) + '" title="合併到目前分支">🔀</button>' +
                '<button class="data-vcs-btn data-vcs-btn-sm data-vcs-btn-danger" ' +
                'data-action="delete-branch-name" data-branch="' + esc(b.name) +
                '" title="刪除分支">✕</button>') +
            '</div>';
        }).join('');
    }
    function renderRemotePanel() {
      var snap = state.snap;
      var ab = snap.aheadBehind;
      var info = state.remoteInfo;
      var hasRemote = !!info || ab.hasRemote;
      refs.remotePanel.innerHTML =
        '<div class="data-vcs-panel-title">☁️ 遠端（模擬，示意）</div>' +
        (hasRemote
          ? '<div class="data-vcs-meta">' + esc(info ? info.name : 'origin') + '：' +
            esc(info ? info.url : '（引擎管理）') + '</div>' +
            '<div style="margin:6px 0">領先 <b class="data-vcs-add">↑' + ab.ahead +
            '</b> 個提交 · 落後 <b class="data-vcs-del">↓' + ab.behind + '</b> 個提交</div>'
          : '<div class="data-vcs-meta">尚未設定遠端。遠端為記憶體內模擬（示意），' +
            '不會連線到真實伺服器。</div>') +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="set-remote">設定遠端</button>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="push">⬆ Push</button>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="pull">⬇ Pull</button>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="clone">Clone</button>' +
        (hasRemote
          ? '<button class="data-vcs-btn data-vcs-btn-sm" data-action="simulate-remote" ' +
            'title="模擬同事在遠端推了一個新提交（示意）">模擬遠端提交</button>'
          : '') +
        '</div>';
    }
    function renderStashPanel() {
      var snap = state.snap;
      refs.stashPanel.innerHTML =
        '<div class="data-vcs-panel-title">📦 Stash（' + snap.stash.length + '）' +
        '<span class="data-vcs-spacer"></span>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="stash-push">Stash 變更</button></div>' +
        (snap.stash.length
          ? snap.stash.map(function (s) {
              return '<div class="data-vcs-list-item">' +
                '<span class="data-vcs-hash">' + esc(s.id) + '</span>' +
                '<span class="data-vcs-file-path" title="' + esc(s.message) + '">' +
                esc(s.message) + '</span>' +
                '<button class="data-vcs-btn data-vcs-btn-sm" data-action="stash-pop" ' +
                'data-index="' + s.index + '">Pop</button>' +
                (hasMethod(state.repo, ['stashDrop', 'dropStash'])
                  ? '<button class="data-vcs-btn data-vcs-btn-sm data-vcs-btn-danger" ' +
                    'data-action="stash-drop" data-index="' + s.index + '">✕</button>'
                  : '') +
                '</div>' +
                (s.branch || s.time
                  ? '<div class="data-vcs-meta" style="padding-left:8px">' +
                    esc(s.branch ? '分支 ' + s.branch + ' · ' : '') +
                    esc(s.time ? fmtDate(s.time) : '') + '</div>'
                  : '');
            }).join('')
          : '<div class="data-vcs-empty" style="padding:4px">無 stash。切換分支前可先把未提交變更收起來。</div>');
    }
    function renderTagPanel() {
      var snap = state.snap;
      refs.tagPanel.innerHTML =
        '<div class="data-vcs-panel-title">🏷️ 標籤（' + snap.tags.length + '）' +
        '<span class="data-vcs-spacer"></span>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="new-tag">＋ 標籤</button></div>' +
        (snap.tags.length
          ? snap.tags.map(function (t) {
              return '<div class="data-vcs-list-item"><span>🏷️</span>' +
                '<span class="data-vcs-file-path">' + esc(t.name) + '</span>' +
                (t.commit ? '<span class="data-vcs-hash">' + shortId(t.commit) + '</span>' : '') +
                '<button class="data-vcs-btn data-vcs-btn-sm" data-action="checkout-tag" ' +
                'data-tag="' + esc(t.name) + '" title="切換到此標籤">切換</button>' +
                (hasMethod(state.repo, ['deleteTag', 'removeTag'])
                  ? '<button class="data-vcs-btn data-vcs-btn-sm data-vcs-btn-danger" ' +
                    'data-action="delete-tag" data-tag="' + esc(t.name) + '">✕</button>'
                  : '') +
                '</div>';
            }).join('')
          : '<div class="data-vcs-empty" style="padding:4px">無標籤。用標籤標記版本（如 v1.0.0）。</div>');
    }
    function renderStatusBar() {
      var snap = state.snap;
      var cursor = editorCursor();
      refs.statusBar.innerHTML =
        '<span>🌿 ' + esc(snap.currentBranch) + '</span>' +
        '<span>↑' + snap.aheadBehind.ahead + ' ↓' + snap.aheadBehind.behind + '</span>' +
        '<span>已暫存 ' + snap.counts.staged + ' · 未暫存 ' + snap.counts.unstaged +
        ' · 未追蹤 ' + snap.counts.untracked + '</span>' +
        '<span>' + snap.log.length + ' 個提交 · ' + snap.branches.length + ' 分支 · ' +
        snap.tags.length + ' 標籤</span>' +
        '<span class="data-vcs-spacer"></span>' +
        (state.editorPath
          ? '<span>' + esc(state.editorPath) + (state.editorDirty ? ' ● 未儲存' : '') +
            ' · 行 ' + cursor.line + '，欄 ' + cursor.col + '</span>'
          : '') +
        '<span>' + (state.repo && state.repo.isFallback ? '內建引擎' : 'KOS.data.vcs 引擎') +
        '</span>' +
        (state.persistNote ? '<span>' + esc(state.persistNote) + '</span>' : '');
    }

    /* ---------------- 編輯器 ---------------- */

    function editorCursor() {
      var el = refs.editor;
      var pos = el.selectionStart || 0;
      var before = el.value.slice(0, pos);
      var lines = before.split('\n');
      return { line: lines.length, col: lines[lines.length - 1].length + 1 };
    }
    function updateGutter() {
      var count = refs.editor.value.split('\n').length;
      var nums = [];
      for (var i = 1; i <= count; i++) nums.push(i);
      refs.gutter.textContent = nums.join('\n');
      refs.gutter.scrollTop = refs.editor.scrollTop;
      renderEditorMeta();
    }
    function renderEditorMeta() {
      var text = refs.editor.value;
      var lines = text === '' ? 0 : text.split('\n').length;
      refs.editorMeta.textContent = state.editorPath
        ? state.editorPath + (state.editorDirty ? ' ●' : '') +
          ' · ' + lines + ' 行 · ' + fmtBytes(text.length)
        : '未選擇檔案';
    }
    function setEditorContent(path, content) {
      state.editorPath = path;
      state.selectedPath = path;
      state.editorLoaded = content;
      state.editorDirty = false;
      refs.editor.value = content;
      refs.editor.disabled = !path;
      refs.editor.placeholder = path ? '' : '從左側選擇檔案開始編輯…';
      updateGutter();
    }
    function readRepoFileOf(repo, path) {
      var raw = repo.readFile(path);
      if (typeof raw === 'string') return raw;
      if (isObj(raw)) return str(pick(raw, ['content', 'text', 'data'], ''));
      return str(raw, '');
    }
    function readRepoFile(path) {
      var raw = state.repo.readFile(path);
      if (typeof raw === 'string') return raw;
      if (isObj(raw)) return str(pick(raw, ['content', 'text', 'data'], ''));
      return str(raw, '');
    }
    function loadFileIntoEditor(path) {
      var entry = state.snap && state.snap.fileMap[path];
      var content = '';
      if (entry && !entry.exists) {
        content = '';
        toast('「' + path + '」已從工作區刪除，儲存將重新建立它');
      } else {
        try {
          content = readRepoFile(path);
        } catch (e) {
          content = '';
          toast('讀取「' + path + '」失敗：' + errMsg(e), true);
        }
      }
      setEditorContent(path, content);
    }
    function confirmDiscardDirty() {
      if (!state.editorDirty) return Promise.resolve(true);
      return confirmModal('未儲存的變更',
        '「' + esc(state.editorPath) + '」有未儲存的變更，要捨棄嗎？' +
        '<br><span class="data-vcs-meta">按 Ctrl+S 可先儲存到工作區。</span>',
        '捨棄變更', true);
    }
    function openFile(path) {
      if (path === state.editorPath && state.tab === 'editor') return;
      confirmDiscardDirty().then(function (ok) {
        if (!ok) return;
        loadFileIntoEditor(path);
        switchTab('editor');
        renderTree();
        renderStatusBar();
      });
    }
    function saveEditor(silent) {
      if (!state.editorPath) {
        if (!silent) toast('尚未選擇檔案', true);
        return false;
      }
      try {
        state.repo.writeFile(state.editorPath, refs.editor.value);
      } catch (e) {
        fail('儲存失敗', e);
        return false;
      }
      state.editorLoaded = refs.editor.value;
      state.editorDirty = false;
      renderEditorMeta();
      if (!silent) toast('已儲存到工作區：' + state.editorPath);
      refresh({ keepEditor: true });
      persistSoon();
      return true;
    }
    function switchTab(tab) {
      state.tab = tab;
      root.querySelectorAll('[data-action="tab"]').forEach(function (btn) {
        btn.classList.toggle('data-vcs-active', btn.getAttribute('data-tab') === tab);
      });
      refs.editorWrap.style.display = tab === 'editor' ? 'flex' : 'none';
      refs.diffPane.style.display = tab === 'diff' ? 'block' : 'none';
      refs.blamePane.style.display = tab === 'blame' ? 'block' : 'none';
      if (tab === 'diff') renderDiffPane();
      if (tab === 'blame') renderBlamePane();
      if (tab === 'editor') updateGutter();
    }

    /* ---------------- 差異 / Blame 面板 ---------------- */

    function fileDiffOps(path, mode) {
      var repo = state.repo;
      var raw = null;
      try {
        raw = mode === 'staged' ? repo.diffStaged(path) : repo.diffWorking(path);
      } catch (e) {
        raw = null;
      }
      var ops = normalizeOps(raw);
      if (ops) return ops;
      /* 引擎 diff 不可用時：以目前內容對照空字串（僅能呈現新增） */
      var current = safe(function () { return readRepoFile(path); }, '');
      return diffLines('', current);
    }
    function renderDiffPane() {
      var path = state.selectedPath || state.editorPath;
      if (!path) {
        refs.diffPane.innerHTML = '<div class="data-vcs-empty">選擇檔案後在此查看差異</div>';
        return;
      }
      var entry = state.snap.fileMap[path];
      var ops = fileDiffOps(path, state.diffMode);
      var title = state.diffMode === 'staged'
        ? '已暫存差異（HEAD → index）' : '工作區差異（index → 工作區）';
      refs.diffPane.innerHTML =
        '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px">' +
        '<b>' + esc(path) + '</b>' +
        (entry ? statusBadge(entry.staged, '已暫存') + statusBadge(entry.unstaged, '工作區') : '') +
        '<span class="data-vcs-meta">' + title + '</span>' +
        '<span class="data-vcs-spacer"></span>' +
        '<button class="data-vcs-btn data-vcs-btn-sm' +
        (state.diffMode === 'working' ? ' data-vcs-btn-primary' : '') +
        '" data-action="diff-mode" data-mode="working">工作區</button>' +
        '<button class="data-vcs-btn data-vcs-btn-sm' +
        (state.diffMode === 'staged' ? ' data-vcs-btn-primary' : '') +
        '" data-action="diff-mode" data-mode="staged">已暫存</button>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="diff-toggle-all">' +
        (state.diffShowAll ? '摺疊未變更行' : '顯示全部行') + '</button>' +
        (entry && entry.unstaged
          ? '<button class="data-vcs-btn data-vcs-btn-sm" data-action="stage" data-path="' +
            esc(path) + '">＋ 暫存此檔案</button>' : '') +
        (entry && entry.staged
          ? '<button class="data-vcs-btn data-vcs-btn-sm" data-action="unstage" data-path="' +
            esc(path) + '">− 取消暫存</button>' : '') +
        '</div>' +
        renderOpsHTML(ops, { showAll: state.diffShowAll });
    }
    function renderBlamePane() {
      var path = state.selectedPath || state.editorPath;
      if (!path) {
        refs.blamePane.innerHTML = '<div class="data-vcs-empty">選擇檔案後在此查看 blame</div>';
        return;
      }
      var rows = null;
      var blameError = null;
      try {
        rows = normalizeBlame(state.repo.blame(path));
      } catch (e) {
        blameError = e;
      }
      if (!rows || !rows.length) {
        refs.blamePane.innerHTML =
          '<div style="margin-bottom:8px"><b>' + esc(path) + '</b></div>' +
          '<div class="data-vcs-empty">' +
          (blameError ? 'Blame 失敗：' + esc(errMsg(blameError))
            : '此檔案尚無 blame 資訊（可能尚未提交）') + '</div>';
        return;
      }
      var html = '<div style="margin-bottom:8px"><b>' + esc(path) + '</b> ' +
        '<span class="data-vcs-meta">每一行最後由誰、在哪個提交修改（近似）</span></div>' +
        '<table class="data-vcs-blame-table"><tbody>';
      var lastCommit = null;
      rows.forEach(function (r) {
        var hue = hashHue(r.commit || r.author);
        var sameAsPrev = r.commit && r.commit === lastCommit;
        lastCommit = r.commit;
        html += '<tr>' +
          '<td class="data-vcs-blame-meta" style="border-left:3px solid hsl(' +
          hue + ',60%,55%)">' +
          (sameAsPrev ? '' :
            '<span class="data-vcs-hash">' + shortId(r.commit) + '</span> ' +
            esc(r.author || '') +
            (r.time ? '<br>' + esc(fmtRel(r.time)) : '')) +
          '</td>' +
          '<td class="data-vcs-diff-no">' + r.line + '</td>' +
          '<td class="data-vcs-blame-text">' + (esc(r.content) || '&nbsp;') + '</td></tr>';
      });
      html += '</tbody></table>';
      refs.blamePane.innerHTML = html;
    }

    /* ---------------- 歷史圖（SVG lanes）與提交詳情 ---------------- */

    function commitLabels() {
      var labels = {};
      state.snap.branches.forEach(function (b) {
        if (!b.head) return;
        labels[b.head] = labels[b.head] || [];
        labels[b.head].push({ text: b.name, kind: b.current ? 'head' : 'branch' });
      });
      state.snap.tags.forEach(function (t) {
        if (!t.commit) return;
        labels[t.commit] = labels[t.commit] || [];
        labels[t.commit].push({ text: '🏷️ ' + t.name, kind: 'tag' });
      });
      return labels;
    }
    function renderHistory() {
      var snap = state.snap;
      var filter = state.historyFilter.trim().toLowerCase();
      var graph = snap.graph;
      var visibleIds = null;
      if (filter) {
        visibleIds = {};
        snap.log.forEach(function (c) {
          if (c.message.toLowerCase().indexOf(filter) >= 0 ||
              c.authorName.toLowerCase().indexOf(filter) >= 0 ||
              c.id.indexOf(filter) === 0) visibleIds[c.id] = true;
        });
      }
      var nodes = graph.nodes.filter(function (n) {
        return !visibleIds || visibleIds[n.id];
      });
      var header =
        '<div style="display:flex;gap:8px;align-items:center;padding:6px 10px;' +
        'border-bottom:1px solid #21262d;flex-wrap:wrap">' +
        '<b>🕘 歷史紀錄</b><span class="data-vcs-meta">' + snap.log.length +
        ' 個提交 · 分支 ' + esc(snap.currentBranch) + '</span>' +
        '<input class="data-vcs-input" data-ref-change="historySearch" ' +
        'placeholder="搜尋提交訊息／作者／hash…" value="' + esc(state.historyFilter) +
        '" style="width:230px">' +
        '<span class="data-vcs-spacer"></span>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="toggle-history">' +
        (state.historyOpen ? '收合 ▾' : '展開 ▸') + '</button></div>';
      if (!state.historyOpen) {
        refs.historyPanel.innerHTML = header;
        refs.historyPanel.style.height = 'auto';
        return;
      }
      refs.historyPanel.style.height = '258px';
      if (!nodes.length) {
        refs.historyPanel.innerHTML = header +
          '<div class="data-vcs-empty">' +
          (filter ? '找不到符合的提交' : '尚無提交 — 暫存檔案後建立第一個提交') + '</div>';
        return;
      }
      var rowH = 30, laneW = 18, padX = 16;
      var maxLane = nodes.reduce(function (mx, n) {
        return Math.max(mx, n.lane || 0);
      }, 0);
      var svgW = padX * 2 + (maxLane + 1) * laneW;
      var svgH = nodes.length * rowH;
      var rowOf = {}, laneOf = {};
      nodes.forEach(function (n, i) { rowOf[n.id] = i; laneOf[n.id] = n.lane || 0; });
      var svg = ['<svg width="' + svgW + '" height="' + svgH +
        '" style="display:block" role="img" aria-label="提交圖">'];
      graph.edges.forEach(function (e) {
        if (rowOf[e.from] === undefined || rowOf[e.to] === undefined) return;
        var x1 = padX + laneOf[e.from] * laneW + laneW / 2;
        var y1 = rowOf[e.from] * rowH + rowH / 2;
        var x2 = padX + laneOf[e.to] * laneW + laneW / 2;
        var y2 = rowOf[e.to] * rowH + rowH / 2;
        var color = laneColor(laneOf[e.to]);
        if (x1 === x2) {
          svg.push('<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' +
            y2 + '" stroke="' + color + '" stroke-width="2"/>');
        } else {
          var midY = y1 + Math.min(24, (y2 - y1) / 2);
          svg.push('<path d="M ' + x1 + ' ' + y1 + ' C ' + x1 + ' ' + midY +
            ', ' + x2 + ' ' + midY + ', ' + x2 + ' ' + y2 +
            '" fill="none" stroke="' + color + '" stroke-width="2"/>');
        }
      });
      nodes.forEach(function (n, i) {
        var cx = padX + (n.lane || 0) * laneW + laneW / 2;
        var cy = i * rowH + rowH / 2;
        var isMerge = (n.parents || []).length > 1;
        var selected = n.id === state.selectedCommit;
        svg.push('<circle cx="' + cx + '" cy="' + cy + '" r="' +
          (selected ? 7 : 5.5) + '" fill="' +
          (isMerge ? '#0d1117' : laneColor(n.lane)) + '" stroke="' +
          laneColor(n.lane) + '" stroke-width="2.5"/>');
        if (isMerge) {
          svg.push('<circle cx="' + cx + '" cy="' + cy + '" r="2" fill="' +
            laneColor(n.lane) + '"/>');
        }
      });
      svg.push('</svg>');
      var labels = commitLabels();
      var rowsHTML = nodes.map(function (n) {
        var commit = snap.logById[n.id] || n;
        var chips = (labels[n.id] || []).map(function (l) {
          var style = l.kind === 'head'
            ? 'background:#0f2d1a;border-color:#2ea043;color:#7ee787'
            : (l.kind === 'tag'
              ? 'background:#3a2d04;border-color:#9e6a03;color:#f0b429' : '');
          return '<span class="data-vcs-badge" style="' + style + '">' +
            esc(l.text) + '</span>';
        }).join(' ');
        return '<div class="data-vcs-commit-row' +
          (n.id === state.selectedCommit ? ' data-vcs-selected' : '') +
          '" data-action="select-commit" data-commit="' + esc(n.id) +
          '" style="height:' + rowH + 'px;display:flex;align-items:center;gap:8px;' +
          'padding:0 8px;white-space:nowrap;overflow:hidden">' +
          '<span class="data-vcs-hash">' + shortId(n.id) + '</span>' +
          chips +
          '<span class="data-vcs-commit-msg" style="overflow:hidden;' +
          'text-overflow:ellipsis">' + esc(str(commit.message).split('\n')[0]) + '</span>' +
          '<span class="data-vcs-spacer"></span>' +
          '<span class="data-vcs-meta">' + esc(commit.authorName || '') + '</span>' +
          '<span class="data-vcs-meta">' + esc(fmtRel(commit.time)) + '</span></div>';
      }).join('');
      refs.historyPanel.innerHTML = header +
        '<div class="data-vcs-history-body">' +
        '<div class="data-vcs-graph-scroll"><div style="display:flex">' +
        '<div style="flex:none">' + svg.join('') + '</div>' +
        '<div style="flex:1;min-width:0">' + rowsHTML + '</div>' +
        '</div></div>' +
        '<div class="data-vcs-detail" data-ref="commitDetail">' +
        commitDetailHTML() + '</div></div>';
    }
    function commitDetailHTML() {
      var id = state.selectedCommit;
      if (!id) {
        return '<div class="data-vcs-empty">點選左側提交查看詳情、檔案差異，' +
          '或進行 revert / cherry-pick</div>';
      }
      var commit = state.snap.logById[id];
      if (!commit) return '<div class="data-vcs-empty">找不到此提交</div>';
      var detail = state.commitDetail;
      var filesHTML = '';
      if (!detail || detail.id !== id) {
        filesHTML = '<div class="data-vcs-empty">載入中…</div>';
      } else if (detail.files === null) {
        filesHTML = '<div class="data-vcs-empty">引擎未提供此提交的檔案變更資訊</div>';
      } else if (!detail.files.length) {
        filesHTML = '<div class="data-vcs-empty">此提交未變更檔案（可能是合併提交）</div>';
      } else {
        filesHTML = detail.files.map(function (f, idx) {
          var ops = f.ops || diffLines(f.before, f.after);
          var stats = opsStats(ops);
          var open = detail.openFile === idx;
          return '<div style="border:1px solid #21262d;border-radius:8px;' +
            'margin-bottom:8px;overflow:hidden">' +
            '<div class="data-vcs-file-row" data-action="toggle-commit-file" ' +
            'data-index="' + idx + '">' + statusBadge(f.status, statusLabel(f.status)) +
            '<span class="data-vcs-file-path">' + esc(f.path) + '</span>' +
            '<span class="data-vcs-add">+' + stats.add + '</span>' +
            '<span class="data-vcs-del">−' + stats.del + '</span>' +
            '<span>' + (open ? '▾' : '▸') + '</span></div>' +
            (open
              ? '<div style="padding:6px 10px;border-top:1px solid #21262d">' +
                renderOpsHTML(ops, { showAll: false }) + '</div>'
              : '') +
            '</div>';
        }).join('');
      }
      var parentLinks = (commit.parents || []).map(function (p) {
        return '<a href="#" data-action="select-commit" data-commit="' + esc(p) +
          '" class="data-vcs-hash" style="text-decoration:none">' +
          shortId(p) + '</a>';
      }).join(' ');
      return '<div style="display:flex;gap:6px;align-items:baseline;flex-wrap:wrap">' +
        '<span class="data-vcs-hash" style="font-size:14px">' + shortId(commit.id) +
        '</span><span class="data-vcs-meta">' + esc(commit.id) + '</span></div>' +
        '<div style="font-weight:700;margin:4px 0;white-space:pre-wrap">' +
        esc(commit.message) + '</div>' +
        '<div class="data-vcs-meta">作者：' + esc(commit.authorName) +
        (commit.authorEmail ? ' &lt;' + esc(commit.authorEmail) + '&gt;' : '') +
        '<br>時間：' + esc(fmtDate(commit.time)) + '（' + esc(fmtRel(commit.time)) + '）' +
        (parentLinks ? '<br>父提交：' + parentLinks : '<br>根提交（無父提交）') +
        '</div>' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;margin:10px 0">' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="revert-commit" ' +
        'data-commit="' + esc(commit.id) + '">↩ Revert</button>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="cherry-pick" ' +
        'data-commit="' + esc(commit.id) + '">🍒 Cherry-pick</button>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="tag-commit" ' +
        'data-commit="' + esc(commit.id) + '">🏷️ 在此打標籤</button>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-action="checkout-commit" ' +
        'data-commit="' + esc(commit.id) + '">切換到此提交</button>' +
        '<button class="data-vcs-btn data-vcs-btn-sm data-vcs-btn-danger" ' +
        'data-action="reset-to" data-commit="' + esc(commit.id) + '">Reset 到此…</button>' +
        '</div>' +
        '<div class="data-vcs-panel-title">變更檔案</div>' + filesHTML;
    }
    function selectCommit(id) {
      state.selectedCommit = id;
      var commit = state.snap.logById[id];
      var files = commit
        ? safe(function () { return commitFiles(state.repo, commit, state.snap.logById); }, null)
        : null;
      state.commitDetail = { id: id, files: files, openFile: files && files.length ? 0 : -1 };
      renderHistory();
    }

    /* ---------------- 重新整理與持久化 ---------------- */

    function refresh(opts) {
      opts = opts || {};
      state.snap = takeSnapshot();
      /* 偵測引擎端既有的衝突狀態（例如重新開啟時） */
      if (!state.conflicts && state.snap.counts.conflicts > 0) {
        var pending = safe(function () { return state.repo.pendingMerge; }, null);
        if (pending && pending.conflicts) {
          beginConflictResolution(pending.from || '未知分支',
            normalizeConflicts(Object.keys(pending.conflicts).map(function (p) {
              return pending.conflicts[p];
            })), true);
        }
      }
      if (state.selectedCommit && !state.snap.logById[state.selectedCommit]) {
        state.selectedCommit = null;
        state.commitDetail = null;
      }
      if (!state.selectedCommit && state.snap.log.length) {
        state.selectedCommit = state.snap.log[0].id;
        var head = state.snap.log[0];
        state.commitDetail = {
          id: head.id,
          files: safe(function () {
            return commitFiles(state.repo, head, state.snap.logById);
          }, null),
          openFile: 0
        };
      }
      renderTop();
      renderBranchBar();
      renderTree();
      renderStaging();
      renderBranchPanel();
      renderRemotePanel();
      renderStashPanel();
      renderTagPanel();
      renderHistory();
      /* 編輯器：未編輯中則同步外部變更（切分支、pull、stash pop…） */
      if (!opts.keepEditor && state.editorPath && !state.editorDirty) {
        var entry = state.snap.fileMap[state.editorPath];
        if (entry && entry.exists) {
          var current = safe(function () { return readRepoFile(state.editorPath); }, null);
          if (current !== null && current !== refs.editor.value) {
            setEditorContent(state.editorPath, current);
          }
        } else if (!entry || !entry.exists) {
          if (state.snap.paths.length) {
            var first = state.snap.paths.filter(function (p) {
              return state.snap.fileMap[p].exists;
            })[0];
            if (first) loadFileIntoEditor(first);
          }
        }
      }
      if (state.tab === 'diff') renderDiffPane();
      if (state.tab === 'blame') renderBlamePane();
      renderEditorMeta();
      renderStatusBar();
    }
    function persistNow() {
      storageSet(STORAGE_SETTINGS_KEY, {
        authorName: state.author.name, authorEmail: state.author.email
      });
      if (!state.repo) return;
      var json = safe(function () { return repoSerialize(state.repo); }, null);
      if (!json) {
        state.persistNote = '無法序列化，未持久化';
        return;
      }
      if (json.length > MAX_PERSIST_BYTES) {
        state.persistNote = '儲存庫過大（' + fmtBytes(json.length) + '），未自動儲存';
        return;
      }
      var ok = storageSet(STORAGE_REPO_KEY, json);
      storageSet(STORAGE_META_KEY, {
        label: state.repoLabel, isDemo: state.isDemo, savedAt: Date.now()
      });
      state.persistNote = ok
        ? '已自動儲存 ' + fmtBytes(json.length)
        : '自動儲存失敗（儲存空間不足？）';
    }
    var persistSoon = debounce(function () {
      persistNow();
      renderStatusBar();
    }, 600);
    function afterMutation(message) {
      refresh();
      persistSoon();
      if (message) toast(message);
    }

    /* ---------------- 儲存庫切換 ---------------- */

    function addRepo(repo, label, source, isDemo) {
      var existing = state.repos.filter(function (r) { return r.repo === repo; })[0];
      if (existing) return existing;
      var entry = {
        key: 'repo-' + (++state.repoSeq),
        label: label || repoName(repo),
        repo: repo, source: source || '', isDemo: !!isDemo
      };
      state.repos.push(entry);
      return entry;
    }
    function activateRepo(repo, label, source, isDemo) {
      var entry = addRepo(repo, label, source, isDemo);
      state.repo = repo;
      state.repoLabel = entry.label;
      state.isDemo = !!isDemo || !!repo.__isDemo;
      state.selectedCommit = null;
      state.commitDetail = null;
      state.conflicts = null;
      state.remoteInfo = safe(function () {
        if (repo.remote) {
          return { name: repo.remote.name || 'origin', url: repo.remote.url || '' };
        }
        if (typeof repo.getRemote === 'function' && repo.getRemote()) {
          return {
            name: (typeof repo.remoteName === 'function' && repo.remoteName()) || 'origin',
            url: repo.__remoteUrl || 'kavalan://' +
              repoName(repo.getRemote(), 'remote') + '（示意）'
          };
        }
        return null;
      }, null);
      state.snap = takeSnapshot();
      var first = state.snap.paths.filter(function (p) {
        return state.snap.fileMap[p].exists;
      })[0];
      if (first) loadFileIntoEditor(first);
      else setEditorContent(null, '');
      switchTab('editor');
      refresh();
      persistSoon();
    }
    function switchToRepoKey(key) {
      var entry = state.repos.filter(function (r) { return r.key === key; })[0];
      if (!entry || entry.repo === state.repo) return;
      confirmDiscardDirty().then(function (ok) {
        if (!ok) { renderTop(); return; }
        activateRepo(entry.repo, entry.label, entry.source, entry.isDemo);
        toast('已切換到儲存庫：' + entry.label);
      });
    }
    function openDemoRepo() {
      confirmDiscardDirty().then(function (ok) {
        if (!ok) return;
        try {
          var repo = buildDemoRepo();
          activateRepo(repo, 'demo-tea-shop（示意）', 'demo', true);
          toast('已建立示範儲存庫（示意資料）：含分支、合併、標籤與未提交變更');
          notify('版本控制', '示範儲存庫已開啟（示意資料）', '🌿');
        } catch (e) {
          fail('建立示範儲存庫失敗', e);
        }
      });
    }
    function newRepoFlow() {
      formModal('＋ 新儲存庫', [
        { key: 'name', label: '儲存庫名稱', required: true, value: 'my-project',
          placeholder: '例如 my-project' },
        { key: 'template', label: '初始內容', type: 'select', value: 'readme',
          options: [
            { value: 'readme', label: 'README.md（未提交）' },
            { value: 'empty', label: '完全空白' },
            { value: 'demo', label: '示範專案歷史（示意）' }
          ] }
      ], '建立').then(function (values) {
        if (!values) return;
        confirmDiscardDirty().then(function (ok) {
          if (!ok) return;
          try {
            var repo;
            if (values.template === 'demo') {
              repo = buildDemoRepo();
              activateRepo(repo, values.name + '（示意）', 'new', true);
            } else if (values.template === 'empty') {
              repo = engineInit(values.name);
              activateRepo(repo, values.name, 'new', false);
            } else {
              repo = buildEmptyRepo(values.name);
              activateRepo(repo, values.name, 'new', false);
            }
            toast('已建立儲存庫：' + values.name);
          } catch (e) {
            fail('建立儲存庫失敗', e);
          }
        });
      });
    }
    function openFromVFSFlow() {
      if (!fs()) { toast('虛擬檔案系統不可用', true); return; }
      vfsPicker('📂 從 VFS 開啟儲存庫（.kvcs.json）', function (e) {
        return e.type === 'file' && /\.kvcs\.json$/i.test(e.name);
      }, '或輸入 .kvcs.json 路徑', '/home/user/repo.kvcs.json')
        .then(function (path) {
          if (!path) return;
          confirmDiscardDirty().then(function (ok) {
            if (!ok) return;
            try {
              var text = str(fsRead(path));
              var repo = engineDeserialize(text);
              activateRepo(repo, repoName(repo, baseName(path)), path, !!repo.__isDemo);
              toast('已開啟儲存庫：' + path);
            } catch (e) {
              fail('開啟儲存庫失敗', e);
            }
          });
        });
    }
    function exportFlow() {
      var json;
      try {
        json = repoSerialize(state.repo);
      } catch (e) {
        fail('匯出失敗', e);
        return;
      }
      var defaultPath = '/home/user/' +
        repoName(state.repo, 'repo').replace(/[^\w\-]+/g, '-') + '.kvcs.json';
      showModal({
        title: '匯出儲存庫 JSON', wide: true,
        bodyHTML:
          '<div class="data-vcs-meta" style="margin-bottom:6px">大小 ' +
          fmtBytes(json.length) + '。可儲存到 VFS（.kvcs.json）、下載，或複製下方內容。</div>' +
          '<textarea class="data-vcs-textarea" data-field="json" rows="12" ' +
          'style="width:100%;font-family:ui-monospace,Consolas,monospace;font-size:11px">' +
          esc(json) + '</textarea>' +
          '<div class="data-vcs-field" style="margin-top:10px"><label>VFS 儲存路徑</label>' +
          '<input class="data-vcs-input" data-field="path" value="' + esc(defaultPath) +
          '"></div>',
        actions: [
          { id: 'cancel', label: '關閉' },
          { id: 'download', label: '下載檔案' },
          { id: 'copy', label: '複製到剪貼簿' },
          { id: 'save', label: '儲存到 VFS', primary: true }
        ],
        onAction: function (id, backdrop) {
          var text = backdrop.querySelector('[data-field="json"]').value;
          if (id === 'save') {
            var path = backdrop.querySelector('[data-field="path"]').value.trim();
            try {
              fsWrite(path, text);
              toast('已儲存到 VFS：' + path);
              notify('版本控制', '儲存庫已匯出到 ' + path, '🌿');
            } catch (e) {
              fail('儲存到 VFS 失敗', e);
              return false;
            }
          } else if (id === 'copy') {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(text).then(function () {
                toast('已複製 repo JSON 到剪貼簿');
              }, function () { toast('複製失敗，請手動選取文字', true); });
            } else {
              toast('剪貼簿不可用，請手動選取文字', true);
              return false;
            }
          } else if (id === 'download') {
            try {
              var blob = new Blob([text], { type: 'application/json' });
              var url = URL.createObjectURL(blob);
              var a = document.createElement('a');
              a.href = url;
              a.download = baseName(defaultPath);
              document.body.appendChild(a);
              a.click();
              a.remove();
              setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
              toast('已開始下載 ' + a.download);
            } catch (e) {
              fail('下載失敗', e);
              return false;
            }
          }
          return id;
        }
      });
    }
    function importFlow() {
      showModal({
        title: '匯入儲存庫 JSON', wide: true,
        bodyHTML:
          '<div class="data-vcs-meta" style="margin-bottom:6px">' +
          '貼上先前匯出的 repo JSON，或從 VFS 選擇 .kvcs.json。</div>' +
          '<textarea class="data-vcs-textarea" data-field="json" rows="12" ' +
          'placeholder="在此貼上 repo JSON…" ' +
          'style="width:100%;font-family:ui-monospace,Consolas,monospace;font-size:11px">' +
          '</textarea>',
        actions: [
          { id: 'cancel', label: '取消' },
          { id: 'vfs', label: '從 VFS 選擇…' },
          { id: 'ok', label: '匯入', primary: true }
        ],
        onAction: function (id, backdrop) {
          if (id === 'vfs') {
            setTimeout(openFromVFSFlow, 0);
            return 'vfs';
          }
          if (id !== 'ok') return null;
          var text = backdrop.querySelector('[data-field="json"]').value.trim();
          if (!text) { toast('請先貼上 repo JSON', true); return false; }
          try {
            var repo = engineDeserialize(text);
            confirmDiscardDirty().then(function (ok) {
              if (!ok) return;
              activateRepo(repo, repoName(repo, '匯入的儲存庫'), 'import', !!repo.__isDemo);
              toast('已匯入儲存庫：' + repoName(repo));
            });
          } catch (e) {
            fail('匯入失敗', e);
            return false;
          }
          return 'ok';
        }
      });
    }
    function syncFlow(direction) {
      var isTo = direction === 'to';
      var defaultFolder = '/home/user/' +
        repoName(state.repo, 'repo').replace(/[^\w\-]+/g, '-');
      vfsPicker(isTo ? '⬆ 同步工作區到 VFS 資料夾' : '⬇ 從 VFS 資料夾同步到工作區',
        function (e) { return e.type === 'dir'; },
        'VFS 資料夾路徑', defaultFolder)
        .then(function (folder) {
          if (!folder) return;
          try {
            var result;
            if (isTo) {
              if (typeof state.repo.syncToVFS === 'function') {
                result = state.repo.syncToVFS(folder);
              } else {
                var count = 0;
                state.snap.paths.forEach(function (p) {
                  if (!state.snap.fileMap[p].exists) return;
                  fsWrite(folder.replace(/\/+$/, '') + '/' + p, readRepoFile(p));
                  count++;
                });
                result = { files: count };
              }
              toast('已同步 ' + (result && result.files != null ? result.files : '') +
                ' 個檔案到 ' + folder);
            } else {
              if (!fsExists(folder)) throw new Error('資料夾不存在：' + folder);
              if (typeof state.repo.syncFromVFS === 'function') {
                result = state.repo.syncFromVFS(folder);
              } else {
                var base = folder.replace(/\/+$/, '');
                var items = fsScan(base, 8, 500).filter(function (e) {
                  return e.type === 'file' && !/\.kvcs\.json$/i.test(e.name);
                });
                items.forEach(function (e) {
                  state.repo.writeFile(e.path.slice(base.length + 1), str(fsRead(e.path)));
                });
                result = { files: items.length };
              }
              afterMutation('已從 ' + folder + ' 同步 ' +
                (result && result.files != null ? result.files : '') +
                ' 個檔案到工作區（未自動暫存）');
            }
          } catch (e) {
            fail(isTo ? '同步到 VFS 失敗' : '從 VFS 同步失敗', e);
          }
        });
    }

    /* ---------------- 操作：提交 / 暫存 / 檔案 ---------------- */

    function syncAuthorFromInputs() {
      state.author.name = refs.authorName.value.trim() || 'WhiskyBoss 使用者';
      state.author.email = refs.authorEmail.value.trim() || 'user@kavalan.local';
      return state.author;
    }
    function doCommit() {
      if (state.conflicts) {
        showConflictModal();
        return;
      }
      var message = refs.commitMsg.value.trim();
      if (!message) {
        toast('請先輸入提交訊息', true);
        refs.commitMsg.focus();
        return;
      }
      if (!state.snap.counts.staged) {
        toast('沒有已暫存的變更 — 先把檔案加入暫存區', true);
        return;
      }
      try {
        var commit = repoCommit(state.repo, message, syncAuthorFromInputs(), {});
        refs.commitMsg.value = '';
        var id = typeof commit === 'string' ? commit
          : (isObj(commit) ? pick(commit, ['id', 'hash', 'sha'], '') : '');
        afterMutation('已提交' + (id ? ' ' + shortId(id) : '') + '：' +
          message.split('\n')[0]);
        notify('版本控制', '提交完成：' + message.split('\n')[0], '✅');
        state.selectedCommit = id || state.selectedCommit;
        refresh();
      } catch (e) {
        fail('提交失敗', e);
      }
    }
    function stagePath(path) {
      try {
        state.repo.stage(path);
        afterMutation('已暫存：' + path);
      } catch (e) { fail('暫存失敗', e); }
    }
    function unstagePath(path) {
      try {
        state.repo.unstage(path);
        afterMutation('已取消暫存：' + path);
      } catch (e) { fail('取消暫存失敗', e); }
    }
    function stageAll() {
      try {
        if (typeof state.repo.stageAll === 'function') state.repo.stageAll();
        else {
          state.snap.paths.forEach(function (p) {
            var f = state.snap.fileMap[p];
            if (f.unstaged && !f.conflict) safe(function () { state.repo.stage(p); });
          });
        }
        afterMutation('已暫存全部變更');
      } catch (e) { fail('全部暫存失敗', e); }
    }
    function unstageAll() {
      try {
        if (typeof state.repo.unstageAll === 'function') state.repo.unstageAll();
        else {
          state.snap.paths.forEach(function (p) {
            if (state.snap.fileMap[p].staged) {
              safe(function () { state.repo.unstage(p); });
            }
          });
        }
        afterMutation('已取消全部暫存');
      } catch (e) { fail('取消暫存失敗', e); }
    }
    function discardPath(path) {
      confirmModal('捨棄工作區變更',
        '確定要捨棄「' + esc(path) + '」未暫存的變更，回到 index／HEAD 的內容嗎？' +
        '<br><span class="data-vcs-meta">此操作無法復原。</span>',
        '捨棄', true).then(function (ok) {
        if (!ok) return;
        try {
          if (typeof state.repo.discard === 'function') state.repo.discard(path);
          else if (typeof state.repo.restore === 'function') state.repo.restore(path);
          else if (typeof state.repo.checkoutFile === 'function') {
            state.repo.checkoutFile(path);
          } else {
            /* 以 staged diff 反推 index 內容不可靠；改用 reset 語意說明 */
            throw new Error('引擎不支援捨棄單一檔案變更');
          }
          if (state.editorPath === path) state.editorDirty = false;
          afterMutation('已捨棄變更：' + path);
        } catch (e) { fail('捨棄失敗', e); }
      });
    }
    function newFileFlow() {
      formModal('＋ 新檔案', [
        { key: 'path', label: '檔案路徑（可用 / 建立資料夾）', required: true,
          placeholder: '例如 src/new-module.js' },
        { key: 'content', label: '初始內容', type: 'textarea', rows: 5, value: '' }
      ], '建立').then(function (values) {
        if (!values) return;
        var path = cleanPath(values.path);
        if (!path) { toast('路徑不合法', true); return; }
        if (state.snap.fileMap[path] && state.snap.fileMap[path].exists) {
          toast('檔案已存在：' + path, true);
          return;
        }
        try {
          state.repo.writeFile(path, values.content || '');
          afterMutation('已建立檔案：' + path);
          loadFileIntoEditor(path);
          switchTab('editor');
          renderTree();
        } catch (e) { fail('建立檔案失敗', e); }
      });
    }
    function renameFileFlow() {
      var path = state.selectedPath || state.editorPath;
      if (!path) { toast('尚未選擇檔案', true); return; }
      formModal('重新命名檔案', [
        { key: 'path', label: '新路徑', required: true, value: path }
      ], '重新命名').then(function (values) {
        if (!values) return;
        var next = cleanPath(values.path);
        if (!next || next === path) return;
        if (state.snap.fileMap[next] && state.snap.fileMap[next].exists) {
          toast('目標檔案已存在：' + next, true);
          return;
        }
        try {
          var content = state.editorPath === path && state.editorDirty
            ? refs.editor.value : readRepoFile(path);
          state.repo.writeFile(next, content);
          state.repo.deleteFile(path);
          state.editorDirty = false;
          afterMutation('已重新命名：' + path + ' → ' + next);
          loadFileIntoEditor(next);
          renderTree();
        } catch (e) { fail('重新命名失敗', e); }
      });
    }
    function duplicateFileFlow() {
      var path = state.selectedPath || state.editorPath;
      if (!path) { toast('尚未選擇檔案', true); return; }
      var dot = path.lastIndexOf('.');
      var suggestion = dot > path.lastIndexOf('/')
        ? path.slice(0, dot) + '-copy' + path.slice(dot)
        : path + '-copy';
      formModal('複製檔案', [
        { key: 'path', label: '副本路徑', required: true, value: suggestion }
      ], '複製').then(function (values) {
        if (!values) return;
        var next = cleanPath(values.path);
        try {
          state.repo.writeFile(next, readRepoFile(path));
          afterMutation('已複製：' + path + ' → ' + next);
          loadFileIntoEditor(next);
          renderTree();
        } catch (e) { fail('複製失敗', e); }
      });
    }
    function deleteFileFlow() {
      var path = state.selectedPath || state.editorPath;
      if (!path) { toast('尚未選擇檔案', true); return; }
      confirmModal('刪除檔案',
        '確定要從工作區刪除「' + esc(path) + '」嗎？' +
        '<br><span class="data-vcs-meta">刪除會顯示為 D，暫存並提交後才會記錄進歷史。</span>',
        '刪除', true).then(function (ok) {
        if (!ok) return;
        try {
          state.repo.deleteFile(path);
          if (state.editorPath === path) state.editorDirty = false;
          afterMutation('已刪除：' + path);
        } catch (e) { fail('刪除失敗', e); }
      });
    }

    /* ---------------- 操作：分支 / 合併 / 衝突 ---------------- */

    function validRefName(name) {
      return /^[^\s~^:?*\[\\]+$/.test(name) && name.indexOf('..') < 0 &&
        name.charAt(0) !== '-' && name.charAt(0) !== '/';
    }
    function newBranchFlow() {
      formModal('＋ 新分支', [
        { key: 'name', label: '分支名稱', required: true,
          placeholder: '例如 feature/login',
          hint: '從目前分支 ' + state.snap.currentBranch + ' 建立' },
        { key: 'checkout', label: '建立後', type: 'select', value: 'stay',
          options: [
            { value: 'stay', label: '留在目前分支' },
            { value: 'switch', label: '切換到新分支' }
          ] }
      ], '建立分支').then(function (values) {
        if (!values) return;
        var name = values.name.trim();
        if (!validRefName(name)) { toast('分支名稱不合法：' + name, true); return; }
        try {
          state.repo.branch(name);
          if (values.checkout === 'switch') state.repo.checkout(name);
          afterMutation('已建立分支：' + name);
        } catch (e) { fail('建立分支失敗', e); }
      });
    }
    function checkoutBranch(name) {
      if (name === state.snap.currentBranch) return;
      var dirty = state.snap.counts.staged + state.snap.counts.unstaged;
      var proceed = function () {
        try {
          state.repo.checkout(name);
          state.editorDirty = false;
          afterMutation('已切換到分支：' + name);
        } catch (e) { fail('切換分支失敗', e); }
      };
      if (dirty > 0 || state.editorDirty) {
        confirmModal('切換分支',
          '工作區有 ' + dirty + ' 個未提交變更' +
          (state.editorDirty ? '，編輯器也有未儲存內容' : '') +
          '。切換到「' + esc(name) + '」可能失敗或覆寫變更，建議先提交或 stash。',
          '仍要切換', false).then(function (ok) { if (ok) proceed(); });
      } else {
        proceed();
      }
    }
    function deleteBranchFlow(name) {
      var target = name || state.snap.currentBranch;
      if (target === state.snap.currentBranch && !name) {
        var others = state.snap.branches.filter(function (b) { return !b.current; });
        if (!others.length) { toast('沒有其他分支可刪除', true); return; }
        formModal('刪除分支', [
          { key: 'name', label: '要刪除的分支', type: 'select',
            options: others.map(function (b) { return b.name; }) }
        ], '下一步').then(function (values) {
          if (values) deleteBranchFlow(values.name);
        });
        return;
      }
      if (target === state.snap.currentBranch) {
        toast('不可刪除目前所在分支', true);
        return;
      }
      confirmModal('刪除分支',
        '確定要刪除分支「' + esc(target) + '」嗎？未合併的提交可能因此難以找回。',
        '刪除', true).then(function (ok) {
        if (!ok) return;
        try {
          callFirst(state.repo, ['deleteBranch', 'removeBranch', 'branchDelete'], [target]);
          afterMutation('已刪除分支：' + target);
        } catch (e) { fail('刪除分支失敗', e); }
      });
    }
    function mergeFlow(preselected) {
      var others = state.snap.branches.filter(function (b) { return !b.current; });
      if (!others.length) { toast('沒有其他分支可合併', true); return; }
      formModal('🔀 合併分支', [
        { key: 'name', label: '把哪個分支合併進 ' + state.snap.currentBranch + '？',
          type: 'select', value: preselected || others[0].name,
          options: others.map(function (b) { return b.name; }) }
      ], '開始合併').then(function (values) {
        if (values) doMerge(values.name);
      });
    }
    function doMerge(name) {
      var result = null, mergeError = null;
      try {
        result = state.repo.merge(name);
      } catch (e) {
        mergeError = e;
      }
      var conflicts = normalizeConflicts(result) ||
        normalizeConflicts(mergeError && mergeError.conflicts
          ? { conflicts: mergeError.conflicts } : null);
      if (!conflicts.length && mergeError) {
        /* 引擎可能以 status 呈現衝突 */
        var snap = takeSnapshot();
        if (snap.counts.conflicts > 0) {
          conflicts = snap.paths.filter(function (p) {
            return snap.fileMap[p].conflict;
          }).map(function (p) { return { path: p, base: null, ours: null, theirs: null }; });
        } else {
          fail('合併失敗', mergeError);
          refresh();
          return;
        }
      }
      if (conflicts.length) {
        beginConflictResolution(name, conflicts, false);
        refresh();
        toast('合併「' + name + '」發生 ' + conflicts.length + ' 個衝突，請逐檔解決', true);
        showConflictModal();
        return;
      }
      var message = isObj(result) && result.message
        ? result.message
        : '已合併分支「' + name + '」到 ' + state.snap.currentBranch;
      state.editorDirty = false;
      afterMutation(message);
      notify('版本控制', message, '🔀');
    }
    function beginConflictResolution(fromBranch, conflicts, silent) {
      var files = {};
      conflicts.forEach(function (c) {
        var ours = c.ours;
        var theirs = c.theirs;
        if (ours == null || theirs == null) {
          var marked = safe(function () { return readRepoFile(c.path); }, '');
          var parsed = parseConflictMarkers(marked);
          if (parsed) {
            if (ours == null) ours = parsed.ours;
            if (theirs == null) theirs = parsed.theirs;
            if (c.content == null) c = Object.assign({}, c, { content: marked });
          } else if (ours == null) {
            ours = marked;
          }
        }
        var initial = c.content != null ? c.content : ours;
        files[c.path] = {
          path: c.path, base: c.base, ours: ours, theirs: theirs,
          resolution: initial == null ? '' : str(initial),
          choice: c.content != null ? 'manual' : null,
          resolved: false, deleted: false
        };
      });
      state.conflicts = {
        from: fromBranch,
        message: 'Merge branch \'' + fromBranch + '\' into ' +
          (state.snap ? state.snap.currentBranch : 'main'),
        files: files
      };
      if (!silent) persistSoon();
    }
    function parseConflictMarkers(text) {
      if (!text || text.indexOf('<<<<<<<') < 0) return null;
      var ours = [], theirs = [], prefix = [], suffix = [];
      var section = 'prefix', found = false;
      String(text).split('\n').forEach(function (line) {
        if (/^<{7}( |$)/.test(line)) { section = 'ours'; found = true; }
        else if (/^={7}$/.test(line) && section === 'ours') section = 'theirs';
        else if (/^>{7}( |$)/.test(line)) section = 'suffix';
        else if (section === 'ours') ours.push(line);
        else if (section === 'theirs') theirs.push(line);
        else if (section === 'prefix') prefix.push(line);
        else suffix.push(line);
      });
      if (!found) return null;
      return {
        ours: prefix.concat(ours, suffix).join('\n'),
        theirs: prefix.concat(theirs, suffix).join('\n')
      };
    }
    function conflictFileHTML(f) {
      var oursText = f.ours == null ? '（此分支已刪除此檔案）' : str(f.ours);
      var theirsText = f.theirs == null
        ? '（引擎未提供對方內容，或對方已刪除此檔案）' : str(f.theirs);
      return '<div class="data-vcs-conflict-file" data-conflict="' + esc(f.path) + '">' +
        '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
        '<b>' + esc(f.path) + '</b>' +
        (f.resolved
          ? '<span class="data-vcs-badge" style="background:#0f2d1a;color:#7ee787">✓ 已解決（' +
            esc({ ours: '採用我方', theirs: '採用對方', manual: '手動編輯',
              delete: '刪除檔案' }[f.choice] || f.choice || '') + '）</span>'
          : '<span class="data-vcs-badge" style="background:#b62324;color:#fff">未解決</span>') +
        '</div>' +
        '<div class="data-vcs-conflict-cols">' +
        '<div><div class="data-vcs-meta">我方（目前分支）</div><pre>' +
        esc(oursText) + '</pre>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-conflict-action="ours" ' +
        'data-path="' + esc(f.path) + '">採用我方</button></div>' +
        '<div><div class="data-vcs-meta">對方（' + esc(state.conflicts.from) + '）</div><pre>' +
        esc(theirsText) + '</pre>' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-conflict-action="theirs" ' +
        'data-path="' + esc(f.path) + '"' +
        (f.theirs == null ? ' disabled title="引擎未提供對方內容"' : '') +
        '>採用對方</button></div>' +
        '</div>' +
        '<div class="data-vcs-field" style="margin-top:8px">' +
        '<label>手動編輯解決結果</label>' +
        '<textarea class="data-vcs-textarea" data-conflict-text="' + esc(f.path) +
        '" rows="7" style="width:100%;font-family:ui-monospace,Consolas,monospace;' +
        'font-size:12px">' + esc(f.resolution) + '</textarea></div>' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
        '<button class="data-vcs-btn data-vcs-btn-sm" data-conflict-action="manual" ' +
        'data-path="' + esc(f.path) + '">以手動編輯內容標記解決</button>' +
        '<button class="data-vcs-btn data-vcs-btn-sm data-vcs-btn-danger" ' +
        'data-conflict-action="delete" data-path="' + esc(f.path) + '">刪除此檔案</button>' +
        '</div></div>';
    }
    function showConflictModal() {
      if (!state.conflicts) { toast('目前沒有合併衝突'); return; }
      var files = Object.keys(state.conflicts.files).sort()
        .map(function (p) { return state.conflicts.files[p]; });
      showModal({
        title: '⚠️ 解決合併衝突（' + state.conflicts.from + ' → ' +
          state.snap.currentBranch + '）',
        wide: true, dismissible: true,
        bodyHTML:
          '<div class="data-vcs-meta" style="margin-bottom:10px">' +
          '逐檔選擇採用我方／對方，或手動編輯後標記解決；全部解決後完成合併提交。</div>' +
          '<div data-conflict-list>' + files.map(conflictFileHTML).join('') + '</div>' +
          '<div class="data-vcs-field"><label>合併提交訊息</label>' +
          '<input class="data-vcs-input" data-field="mergeMessage" value="' +
          esc(state.conflicts.message) + '"></div>',
        actions: [
          { id: 'abort', label: '中止合併', danger: true },
          { id: 'later', label: '稍後處理' },
          { id: 'complete', label: '完成合併提交', primary: true }
        ],
        onOpen: function (backdrop) {
          backdrop.addEventListener('click', function (ev) {
            var btn = ev.target.closest
              ? ev.target.closest('[data-conflict-action]') : null;
            if (!btn || btn.disabled) return;
            var path = btn.getAttribute('data-path');
            var action = btn.getAttribute('data-conflict-action');
            var f = state.conflicts.files[path];
            if (!f) return;
            var escaped = (typeof CSS !== 'undefined' && CSS.escape)
              ? CSS.escape(path) : path.replace(/"/g, '\\"');
            var textarea = backdrop.querySelector(
              '[data-conflict-text="' + escaped + '"]');
            if (action === 'ours') {
              f.choice = 'ours';
              f.deleted = f.ours == null;
              f.resolution = f.ours == null ? '' : str(f.ours);
            } else if (action === 'theirs') {
              f.choice = 'theirs';
              f.deleted = f.theirs == null;
              f.resolution = f.theirs == null ? '' : str(f.theirs);
            } else if (action === 'delete') {
              f.choice = 'delete';
              f.deleted = true;
              f.resolution = '';
            } else if (action === 'manual') {
              f.choice = 'manual';
              f.deleted = false;
              f.resolution = textarea ? textarea.value : f.resolution;
            }
            f.resolved = true;
            var container = backdrop.querySelector('[data-conflict-list]');
            container.innerHTML = Object.keys(state.conflicts.files).sort()
              .map(function (p) { return conflictFileHTML(state.conflicts.files[p]); })
              .join('');
          });
        },
        onAction: function (id, backdrop) {
          if (id === 'later') return 'later';
          if (id === 'abort') {
            setTimeout(abortMergeFlow, 0);
            return 'abort';
          }
          if (id === 'complete') {
            var unresolved = Object.keys(state.conflicts.files).filter(function (p) {
              return !state.conflicts.files[p].resolved;
            });
            if (unresolved.length) {
              toast('還有 ' + unresolved.length + ' 個檔案未解決：' +
                unresolved.join('、'), true);
              return false;
            }
            var msgInput = backdrop.querySelector('[data-field="mergeMessage"]');
            state.conflicts.message = msgInput ? msgInput.value.trim() : '';
            setTimeout(completeMerge, 0);
            return 'complete';
          }
          return id;
        }
      });
    }
    function completeMerge() {
      if (!state.conflicts) return;
      try {
        Object.keys(state.conflicts.files).forEach(function (p) {
          var f = state.conflicts.files[p];
          if (f.deleted) {
            safe(function () { state.repo.deleteFile(p); });
          } else {
            state.repo.writeFile(p, f.resolution);
          }
          state.repo.stage(p);
        });
        var message = state.conflicts.message ||
          'Merge branch \'' + state.conflicts.from + '\'';
        var done = false;
        if (hasMethod(state.repo, ['completeMerge', 'continueMerge'])) {
          done = safe(function () {
            callFirst(state.repo, ['completeMerge', 'continueMerge'],
              [message, syncAuthorFromInputs()]);
            return true;
          }, false);
        }
        if (!done) {
          repoCommit(state.repo, message, syncAuthorFromInputs(),
            { allowEmpty: true });
        }
        state.conflicts = null;
        state.editorDirty = false;
        afterMutation('合併完成：' + message);
        notify('版本控制', '合併衝突已解決並完成提交', '🔀');
      } catch (e) {
        fail('完成合併失敗', e);
        refresh();
      }
    }
    function abortMergeFlow() {
      confirmModal('中止合併',
        '確定要中止這次合併，回到合併前的狀態嗎？衝突解決進度將遺失。',
        '中止合併', true).then(function (ok) {
        if (!ok) return;
        try {
          if (hasMethod(state.repo, ['abortMerge', 'mergeAbort'])) {
            callFirst(state.repo, ['abortMerge', 'mergeAbort'], []);
          } else {
            repoReset(state.repo, 'hard', state.snap.currentBranch);
          }
          state.conflicts = null;
          state.editorDirty = false;
          afterMutation('已中止合併');
        } catch (e) { fail('中止合併失敗', e); }
      });
    }

    /* ---------------- 操作：Stash / 標籤 / 遠端 ---------------- */

    function stashPushFlow() {
      var counts = state.snap.counts;
      if (!counts.staged && !counts.unstaged && !counts.untracked) {
        toast('工作區乾淨，沒有可 stash 的變更', true);
        return;
      }
      formModal('📦 Stash 未提交變更', [
        { key: 'message', label: 'Stash 訊息', value: 'WIP on ' + state.snap.currentBranch,
          placeholder: '說明這包變更是什麼' }
      ], 'Stash').then(function (values) {
        if (!values) return;
        try {
          repoStashPush(state.repo, values.message.trim());
          state.editorDirty = false;
          afterMutation('已 stash 變更，工作區回到 HEAD');
        } catch (e) { fail('Stash 失敗', e); }
      });
    }
    function stashPopFlow(index) {
      try {
        repoStashPop(state.repo, index);
        state.editorDirty = false;
        afterMutation('已套用並移除 stash@{' + index + '}');
      } catch (e) { fail('Stash pop 失敗', e); }
    }
    function stashDropFlow(index) {
      confirmModal('刪除 Stash',
        '確定要刪除 stash@{' + index + '} 嗎？其中的變更將遺失。',
        '刪除', true).then(function (ok) {
        if (!ok) return;
        try {
          callFirst(state.repo, ['stashDrop', 'dropStash'], [index]);
          afterMutation('已刪除 stash@{' + index + '}');
        } catch (e) { fail('刪除 stash 失敗', e); }
      });
    }
    function newTagFlow(targetCommit) {
      formModal('🏷️ 新標籤', [
        { key: 'name', label: '標籤名稱', required: true, placeholder: '例如 v1.1.0',
          hint: targetCommit
            ? '標記提交 ' + shortId(targetCommit)
            : '標記目前分支 ' + state.snap.currentBranch + ' 的 HEAD' }
      ], '建立標籤').then(function (values) {
        if (!values) return;
        var name = values.name.trim();
        if (!validRefName(name)) { toast('標籤名稱不合法：' + name, true); return; }
        try {
          repoTag(state.repo, name, targetCommit || null);
          afterMutation('已建立標籤：' + name);
        } catch (e) { fail('建立標籤失敗', e); }
      });
    }
    function deleteTagFlow(name) {
      confirmModal('刪除標籤', '確定要刪除標籤「' + esc(name) + '」嗎？',
        '刪除', true).then(function (ok) {
        if (!ok) return;
        try {
          callFirst(state.repo, ['deleteTag', 'removeTag'], [name]);
          afterMutation('已刪除標籤：' + name);
        } catch (e) { fail('刪除標籤失敗', e); }
      });
    }
    function setRemoteFlow() {
      formModal('☁️ 設定遠端（模擬，示意）', [
        { key: 'name', label: '遠端名稱', value: state.remoteInfo ? state.remoteInfo.name : 'origin' },
        { key: 'url', label: '遠端 URL（示意，不會真的連線）', required: true,
          value: state.remoteInfo ? state.remoteInfo.url
            : 'https://example.invalid/' +
              repoName(state.repo, 'repo').replace(/[^\w\-]+/g, '-') + '.git' }
      ], '設定').then(function (values) {
        if (!values) return;
        try {
          if (typeof state.repo.setRemote !== 'function') {
            throw new Error('引擎不支援 setRemote');
          }
          attachSimulatedRemote(state.repo,
            values.name.trim() || 'origin', values.url.trim());
          state.remoteInfo = {
            name: values.name.trim() || 'origin', url: values.url.trim()
          };
          afterMutation('已設定模擬遠端（示意）：' + state.remoteInfo.url);
        } catch (e) { fail('設定遠端失敗', e); }
      });
    }
    function ensureRemote() {
      if (state.remoteInfo || state.snap.aheadBehind.hasRemote) return true;
      toast('尚未設定遠端，請先在右欄「遠端」面板設定（模擬，示意）', true);
      return false;
    }
    function pushFlow() {
      if (!ensureRemote()) return;
      try {
        var result = callFirst(state.repo, ['push'], []);
        if (isObj(result) && result.ok === false) {
          throw new Error(result.message || '遠端拒絕 push（可能需要先 pull）');
        }
        var pushed = isObj(result)
          ? pick(result, ['pushed', 'count', 'transferred'], null) : null;
        afterMutation('Push 完成（模擬遠端，示意）' +
          (pushed != null ? '：推送 ' + pushed + ' 個提交' : ''));
        notify('版本控制', 'Push 完成（示意遠端）', '⬆️');
      } catch (e) { fail('Push 失敗', e); }
    }
    function pullFlow() {
      if (!ensureRemote()) return;
      var result = null, pullError = null;
      try {
        result = callFirst(state.repo, ['pull'], []);
      } catch (e) {
        pullError = e;
      }
      var conflicts = normalizeConflicts(result);
      if (conflicts.length) {
        beginConflictResolution(
          (state.remoteInfo ? state.remoteInfo.name : 'origin') + '/' +
            state.snap.currentBranch, conflicts, false);
        refresh();
        toast('Pull 發生合併衝突，請逐檔解決', true);
        showConflictModal();
        return;
      }
      if (pullError) { fail('Pull 失敗', pullError); refresh(); return; }
      if (isObj(result) && result.ok === false) {
        fail('Pull 失敗', new Error(result.message || '無法 pull'));
        refresh();
        return;
      }
      state.editorDirty = false;
      afterMutation(isObj(result) && result.message
        ? 'Pull：' + result.message
        : 'Pull 完成（模擬遠端，示意）');
    }
    function cloneFlow() {
      formModal('Clone 儲存庫（模擬，示意）', [
        { key: 'url', label: '來源 URL（示意）', required: true,
          value: state.remoteInfo ? state.remoteInfo.url
            : 'https://example.invalid/tea-shop.git',
          hint: '將以目前儲存庫內容建立一份 clone（示意），並切換過去。' }
      ], 'Clone').then(function (values) {
        if (!values) return;
        confirmDiscardDirty().then(function (ok) {
          if (!ok) return;
          try {
            var cloned = null;
            if (typeof state.repo.clone === 'function') {
              cloned = state.repo.isFallback
                ? state.repo.clone(values.url.trim())
                : state.repo.clone({
                    name: baseName(values.url.trim()).replace(/\.git$/, '')
                  });
            }
            if (!cloned || typeof cloned !== 'object') {
              cloned = engineDeserialize(repoSerialize(state.repo));
              safe(function () {
                attachSimulatedRemote(cloned, 'origin', values.url.trim());
              });
            }
            var label = baseName(values.url.trim()).replace(/\.git$/, '') + '（clone）';
            activateRepo(cloned, label, 'clone', false);
            toast('已 clone 並切換到：' + label + '（示意）');
          } catch (e) { fail('Clone 失敗', e); }
        });
      });
    }
    function simulateRemoteFlow() {
      formModal('模擬遠端提交（示意）', [
        { key: 'message', label: '遠端提交訊息',
          value: 'docs: 遠端文件更新（示意）' }
      ], '在遠端建立提交').then(function (values) {
        if (!values) return;
        try {
          if (typeof state.repo.simulateRemoteCommit === 'function') {
            state.repo.simulateRemoteCommit(values.message.trim());
          } else {
            var remoteRepo = state.repo.__remoteRepo ||
              (typeof state.repo.getRemote === 'function'
                ? state.repo.getRemote() : null);
            if (!remoteRepo) throw new Error('尚未設定遠端');
            var branchName = state.snap.currentBranch;
            safe(function () { remoteRepo.checkout(branchName); });
            var notePath = 'docs/remote-notes.md';
            var prev = safe(function () { return readRepoFileOf(remoteRepo, notePath); }, '');
            remoteRepo.writeFile(notePath,
              (prev || '# 遠端筆記（示意）\n') + '- ' + fmtDate(Date.now()) +
              ' 遠端更新：' + values.message.trim() + '\n');
            remoteRepo.stage(notePath);
            repoCommit(remoteRepo, values.message.trim(),
              { name: '遠端同事（示意）', email: 'teammate@example.invalid' }, {});
          }
          if (!state.remoteInfo) {
            state.remoteInfo = { name: 'origin', url: 'https://example.invalid/repo.git' };
          }
          afterMutation('遠端已有新提交（示意），現在可以 Pull 了');
        } catch (e) { fail('模擬遠端提交失敗', e); }
      });
    }

    /* ---------------- 操作：歷史（revert / cherry-pick / reset） ---------------- */

    function applyCommitFiles(files, direction) {
      /* direction: 'forward' 套用 after；'reverse' 套用 before */
      files.forEach(function (f) {
        var content = direction === 'forward' ? f.after : f.before;
        var removes = direction === 'forward' ? f.status === 'D' : f.status === 'A';
        if (removes) {
          safe(function () { state.repo.deleteFile(f.path); });
        } else {
          state.repo.writeFile(f.path, content || '');
        }
        state.repo.stage(f.path);
      });
    }
    function revertFlow(commitId) {
      var commit = state.snap.logById[commitId];
      if (!commit) return;
      confirmModal('Revert 提交',
        '將建立一個新提交，撤銷「' + esc(commit.message.split('\n')[0]) +
        '」（' + shortId(commitId) + '）的變更。',
        'Revert', false).then(function (ok) {
        if (!ok) return;
        try {
          if (hasMethod(state.repo, ['revert'])) {
            callFirst(state.repo, ['revert'], [commitId, { author: syncAuthorFromInputs() }]);
          } else {
            var files = commitFiles(state.repo, commit, state.snap.logById);
            if (!files) throw new Error('引擎未提供此提交的檔案變更，無法 revert');
            applyCommitFiles(files, 'reverse');
            repoCommit(state.repo,
              'Revert "' + commit.message.split('\n')[0] + '"',
              syncAuthorFromInputs(), { allowEmpty: true });
          }
          state.editorDirty = false;
          afterMutation('已 revert ' + shortId(commitId));
        } catch (e) { fail('Revert 失敗', e); refresh(); }
      });
    }
    function cherryPickFlow(commitId) {
      var commit = state.snap.logById[commitId];
      if (!commit) return;
      confirmModal('Cherry-pick 提交',
        '把「' + esc(commit.message.split('\n')[0]) + '」（' + shortId(commitId) +
        '）的變更套用到目前分支 ' + esc(state.snap.currentBranch) + ' 並提交。',
        'Cherry-pick', false).then(function (ok) {
        if (!ok) return;
        try {
          if (hasMethod(state.repo, ['cherryPick', 'cherry_pick'])) {
            callFirst(state.repo, ['cherryPick', 'cherry_pick'],
              [commitId, { author: syncAuthorFromInputs() }]);
          } else {
            var files = commitFiles(state.repo, commit, state.snap.logById);
            if (!files) throw new Error('引擎未提供此提交的檔案變更，無法 cherry-pick');
            applyCommitFiles(files, 'forward');
            repoCommit(state.repo, commit.message, syncAuthorFromInputs(),
              { allowEmpty: true });
          }
          state.editorDirty = false;
          afterMutation('已 cherry-pick ' + shortId(commitId));
        } catch (e) { fail('Cherry-pick 失敗', e); refresh(); }
      });
    }
    function resetFlow(commitId) {
      var commit = state.snap.logById[commitId];
      formModal('Reset 目前分支到 ' + shortId(commitId), [
        { key: 'mode', label: '模式', type: 'select', value: 'mixed',
          options: [
            { value: 'soft', label: 'Soft — 保留暫存與工作區變更' },
            { value: 'mixed', label: 'Mixed — 保留工作區，清空暫存' },
            { value: 'hard', label: 'Hard — 捨棄所有未提交變更（危險）' }
          ],
          hint: commit ? '目標提交：' + commit.message.split('\n')[0] : '' }
      ], '下一步').then(function (values) {
        if (!values) return;
        var hard = values.mode === 'hard';
        confirmModal('確認 Reset',
          '把分支 ' + esc(state.snap.currentBranch) + ' reset（' +
          esc(values.mode) + '）到 ' + shortId(commitId) + '？' +
          (hard ? '<br><b style="color:#ff9d97">Hard 會捨棄所有未提交變更，無法復原。</b>' : ''),
          'Reset', hard).then(function (ok) {
          if (!ok) return;
          try {
            repoReset(state.repo, values.mode, commitId);
            state.editorDirty = false;
            afterMutation('已 reset（' + values.mode + '）到 ' + shortId(commitId));
          } catch (e) { fail('Reset 失敗', e); }
        });
      });
    }
    function checkoutCommitFlow(commitId) {
      confirmModal('切換到提交',
        '切換到提交 ' + shortId(commitId) + '（detached HEAD 狀態）。' +
        '<br><span class="data-vcs-meta">之後的新提交不會屬於任何分支，' +
        '建議先建立分支再提交。</span>',
        '切換', false).then(function (ok) {
        if (!ok) return;
        try {
          state.repo.checkout(commitId);
          state.editorDirty = false;
          afterMutation('已切換到提交 ' + shortId(commitId));
        } catch (e) { fail('切換失敗', e); }
      });
    }

    /* ---------------- 說明 / 尋找 ---------------- */

    function helpFlow() {
      infoModal('🌿 版本控制 — 使用說明',
        '<p>這是 WhiskyBoss Everything 的 git-like 版本控制介面。' +
        '示範儲存庫與模擬遠端皆為<b>示意資料</b>，不會連線到真實伺服器。</p>' +
        '<h4>基本流程</h4><ol>' +
        '<li>在左側檔案樹選擇檔案，於編輯器修改後按 Ctrl+S 儲存到工作區</li>' +
        '<li>在暫存區按 ＋ 把變更加入暫存（staging）</li>' +
        '<li>在右欄輸入提交訊息與作者，按 Ctrl+Enter 提交</li>' +
        '<li>用分支列建立／切換／合併分支；衝突時逐檔解決</li>' +
        '<li>下方歷史圖點選提交可看差異、revert、cherry-pick、reset</li></ol>' +
        '<h4>快捷鍵</h4><table class="data-vcs-help-table">' +
        '<tr><td><span class="data-vcs-kbd">Ctrl+S</span></td><td>儲存目前檔案到工作區</td></tr>' +
        '<tr><td><span class="data-vcs-kbd">Ctrl+Enter</span></td><td>提交已暫存變更</td></tr>' +
        '<tr><td><span class="data-vcs-kbd">Ctrl+K</span></td><td>聚焦檔案搜尋</td></tr>' +
        '<tr><td><span class="data-vcs-kbd">Ctrl+F</span></td><td>在目前檔案中尋找</td></tr>' +
        '<tr><td><span class="data-vcs-kbd">Alt+1/2/3</span></td><td>編輯器／差異／Blame 分頁</td></tr>' +
        '<tr><td><span class="data-vcs-kbd">Tab</span></td><td>編輯器內插入兩個空格</td></tr>' +
        '</table>' +
        '<h4>狀態徽章</h4><p>' +
        statusBadge('M', '') + ' 已修改　' + statusBadge('A', '') + ' 新增　' +
        statusBadge('D', '') + ' 已刪除　' + statusBadge('?', '') + ' 未追蹤　' +
        statusBadge('!', '') + ' 衝突<br>' +
        '左側徽章為已暫存狀態，右側為工作區狀態。</p>' +
        '<h4>持久化與互通</h4><p>目前儲存庫會自動存入 KOS.storage' +
        '（過大時略過並在狀態列提示）。可用「匯出 JSON」存成 .kvcs.json 到 VFS，' +
        '或「同步到 VFS」把工作區檔案寫到虛擬檔案系統供其他應用開啟。</p>', true);
    }
    function findNext() {
      var query = refs.findInput.value;
      if (!query) return;
      var text = refs.editor.value;
      var from = (refs.editor.selectionEnd || 0);
      var idx = text.toLowerCase().indexOf(query.toLowerCase(), from);
      if (idx < 0) idx = text.toLowerCase().indexOf(query.toLowerCase(), 0);
      if (idx < 0) {
        refs.findMeta.textContent = '找不到「' + query + '」';
        return;
      }
      var total = text.toLowerCase().split(query.toLowerCase()).length - 1;
      refs.findMeta.textContent = '共 ' + total + ' 處';
      refs.editor.focus();
      refs.editor.setSelectionRange(idx, idx + query.length);
      var line = text.slice(0, idx).split('\n').length;
      refs.editor.scrollTop = Math.max(0, (line - 4) * 19);
      updateGutter();
      renderStatusBar();
    }

    /* ---------------- 事件接線 ---------------- */

    root.addEventListener('click', function (ev) {
      var el = ev.target.closest ? ev.target.closest('[data-action]') : null;
      if (!el || el.disabled) return;
      var action = el.getAttribute('data-action');
      var path = el.getAttribute('data-path');
      var branch = el.getAttribute('data-branch');
      var commitId = el.getAttribute('data-commit');
      switch (action) {
        case 'new-repo': newRepoFlow(); break;
        case 'open-vfs': openFromVFSFlow(); break;
        case 'demo': openDemoRepo(); break;
        case 'export': exportFlow(); break;
        case 'import': importFlow(); break;
        case 'sync-to': syncFlow('to'); break;
        case 'sync-from': syncFlow('from'); break;
        case 'help': helpFlow(); break;
        case 'refresh': refresh(); toast('已重新整理'); break;
        case 'new-file': newFileFlow(); break;
        case 'rename-file': renameFileFlow(); break;
        case 'duplicate-file': duplicateFileFlow(); break;
        case 'delete-file': deleteFileFlow(); break;
        case 'save-file': saveEditor(false); break;
        case 'tab': switchTab(el.getAttribute('data-tab')); break;
        case 'toggle-dir': {
          state.collapsedDirs[path] = !state.collapsedDirs[path];
          renderTree();
          break;
        }
        case 'open-file': openFile(path); break;
        case 'staging-diff': {
          state.selectedPath = path;
          state.diffMode = el.getAttribute('data-kind') === 'staged'
            ? 'staged' : 'working';
          if (state.editorPath !== path && !state.editorDirty) {
            loadFileIntoEditor(path);
          }
          switchTab('diff');
          renderTree();
          break;
        }
        case 'stage': ev.stopPropagation(); stagePath(path); break;
        case 'unstage': ev.stopPropagation(); unstagePath(path); break;
        case 'discard': ev.stopPropagation(); discardPath(path); break;
        case 'stage-all': stageAll(); break;
        case 'unstage-all': unstageAll(); break;
        case 'commit': doCommit(); break;
        case 'diff-mode':
          state.diffMode = el.getAttribute('data-mode');
          renderDiffPane();
          break;
        case 'diff-toggle-all':
          state.diffShowAll = !state.diffShowAll;
          renderDiffPane();
          break;
        case 'new-branch': newBranchFlow(); break;
        case 'checkout': checkoutBranch(branch); break;
        case 'merge': mergeFlow(null); break;
        case 'merge-branch': mergeFlow(branch); break;
        case 'delete-branch': deleteBranchFlow(null); break;
        case 'delete-branch-name': deleteBranchFlow(branch); break;
        case 'show-conflicts': showConflictModal(); break;
        case 'stash-push': stashPushFlow(); break;
        case 'stash-pop': stashPopFlow(parseInt(el.getAttribute('data-index'), 10) || 0); break;
        case 'stash-drop': stashDropFlow(parseInt(el.getAttribute('data-index'), 10) || 0); break;
        case 'new-tag': newTagFlow(null); break;
        case 'delete-tag': deleteTagFlow(el.getAttribute('data-tag')); break;
        case 'checkout-tag': {
          var tagName = el.getAttribute('data-tag');
          try {
            state.repo.checkout(tagName);
            state.editorDirty = false;
            afterMutation('已切換到標籤：' + tagName);
          } catch (e) { fail('切換標籤失敗', e); }
          break;
        }
        case 'set-remote': setRemoteFlow(); break;
        case 'push': pushFlow(); break;
        case 'pull': pullFlow(); break;
        case 'clone': cloneFlow(); break;
        case 'simulate-remote': simulateRemoteFlow(); break;
        case 'toggle-history':
          state.historyOpen = !state.historyOpen;
          renderHistory();
          break;
        case 'select-commit':
          ev.preventDefault();
          selectCommit(commitId);
          break;
        case 'toggle-commit-file': {
          var idx = parseInt(el.getAttribute('data-index'), 10);
          if (state.commitDetail) {
            state.commitDetail.openFile =
              state.commitDetail.openFile === idx ? -1 : idx;
            renderHistory();
          }
          break;
        }
        case 'revert-commit': revertFlow(commitId); break;
        case 'cherry-pick': cherryPickFlow(commitId); break;
        case 'tag-commit': newTagFlow(commitId); break;
        case 'checkout-commit': checkoutCommitFlow(commitId); break;
        case 'reset-to': resetFlow(commitId); break;
        case 'find-next': findNext(); break;
        case 'find-close':
          refs.findBar.style.display = 'none';
          refs.editor.focus();
          break;
        default: break;
      }
    });
    root.addEventListener('change', function (ev) {
      var el = ev.target;
      if (el === refs.repoSelect) {
        switchToRepoKey(el.value);
        return;
      }
      var kind = el.getAttribute && el.getAttribute('data-ref-change');
      if (kind === 'branchSelect') checkoutBranch(el.value);
    });
    root.addEventListener('input', function (ev) {
      var el = ev.target;
      if (el === refs.fileSearch) {
        state.fileFilter = el.value;
        renderTree();
        return;
      }
      if (el.getAttribute && el.getAttribute('data-ref-change') === 'historySearch') {
        state.historyFilter = el.value;
        var pos = el.selectionStart;
        renderHistory();
        var next = root.querySelector('[data-ref-change="historySearch"]');
        if (next) {
          next.focus();
          safe(function () { next.setSelectionRange(pos, pos); });
        }
        return;
      }
      if (el === refs.authorName || el === refs.authorEmail) {
        syncAuthorFromInputs();
        persistSoon();
        renderStaging();
        return;
      }
      if (el === refs.findInput) {
        refs.findMeta.textContent = '';
      }
    });
    refs.editor.addEventListener('input', function () {
      state.editorDirty = refs.editor.value !== state.editorLoaded;
      updateGutter();
      renderStatusBar();
    });
    refs.editor.addEventListener('scroll', function () {
      refs.gutter.scrollTop = refs.editor.scrollTop;
    });
    refs.editor.addEventListener('keyup', renderStatusBar);
    refs.editor.addEventListener('click', renderStatusBar);
    refs.findInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); findNext(); }
      if (ev.key === 'Escape') {
        refs.findBar.style.display = 'none';
        refs.editor.focus();
      }
    });
    root.addEventListener('keydown', function (ev) {
      var mod = ev.ctrlKey || ev.metaKey;
      if (mod && (ev.key === 's' || ev.key === 'S')) {
        ev.preventDefault();
        saveEditor(false);
        return;
      }
      if (mod && ev.key === 'Enter') {
        ev.preventDefault();
        doCommit();
        return;
      }
      if (mod && (ev.key === 'k' || ev.key === 'K')) {
        ev.preventDefault();
        refs.fileSearch.focus();
        refs.fileSearch.select();
        return;
      }
      if (mod && (ev.key === 'f' || ev.key === 'F') &&
          document.activeElement === refs.editor) {
        ev.preventDefault();
        refs.findBar.style.display = 'flex';
        refs.findInput.focus();
        refs.findInput.select();
        return;
      }
      if (ev.altKey && ev.key === '1') { ev.preventDefault(); switchTab('editor'); }
      if (ev.altKey && ev.key === '2') { ev.preventDefault(); switchTab('diff'); }
      if (ev.altKey && ev.key === '3') { ev.preventDefault(); switchTab('blame'); }
      if (ev.key === 'Tab' && document.activeElement === refs.editor) {
        ev.preventDefault();
        var start = refs.editor.selectionStart;
        var end = refs.editor.selectionEnd;
        refs.editor.setRangeText('  ', start, end, 'end');
        state.editorDirty = refs.editor.value !== state.editorLoaded;
        updateGutter();
      }
    });
    if (win.onClose) {
      safe(function () {
        win.onClose(function () {
          persistNow();
          return true;
        });
      });
    }

    /* ---------------- 初始化：args / 還原 / 示範 ---------------- */

    function initFromArgs() {
      if (args.repo && typeof args.repo === 'object') {
        activateRepo(args.repo, args.label || repoName(args.repo), 'args', !!args.demo);
        return;
      }
      if (args.path && fs()) {
        try {
          var repoFromPath = engineDeserialize(str(fsRead(args.path)));
          activateRepo(repoFromPath, repoName(repoFromPath, baseName(args.path)),
            args.path, false);
          return;
        } catch (e) {
          toast('開啟 ' + args.path + ' 失敗：' + errMsg(e), true);
        }
      }
      if (args.demo) {
        activateRepo(buildDemoRepo(), 'demo-tea-shop（示意）', 'demo', true);
        return;
      }
      if (args.newRepo) {
        activateRepo(buildEmptyRepo(str(args.newRepo, 'my-project')),
          str(args.newRepo, 'my-project'), 'new', false);
        return;
      }
      var saved = storageGet(STORAGE_REPO_KEY, null);
      if (saved) {
        try {
          var restored = engineDeserialize(saved);
          var meta = storageGet(STORAGE_META_KEY, {}) || {};
          activateRepo(restored, meta.label || repoName(restored), 'storage',
            !!meta.isDemo);
          toast('已還原上次的儲存庫：' + (meta.label || repoName(restored)));
          return;
        } catch (e) {
          storageRemove(STORAGE_REPO_KEY);
          toast('還原儲存庫失敗，改開啟示範儲存庫（示意）', true);
        }
      }
      activateRepo(buildDemoRepo(), 'demo-tea-shop（示意）', 'demo', true);
    }
    initFromArgs();
    return root;
  }

  /* 對外 API（供測試與其他模組使用） */
  KOS.data.vcsUI = {
    open: openApp,
    createFallbackRepo: createFallbackRepo,
    deserializeFallback: deserializeFallback,
    buildDemoRepo: buildDemoRepo,
    diffLines: diffLines,
    normalizeOps: normalizeOps,
    renderOpsHTML: renderOpsHTML,
    normalizeStatus: normalizeStatus,
    normalizeLog: normalizeLog,
    normalizeBranches: normalizeBranches,
    normalizeGraph: normalizeGraph,
    normalizeBlame: normalizeBlame,
    normalizeConflicts: normalizeConflicts,
    commitFiles: commitFiles
  };

  if (typeof document === 'undefined' || !KOS.registerApp) return;

  KOS.registerApp({
    id: 'data-vcs',
    name: '版本控制',
    icon: '🌿',
    category: '開發',
    width: 1100,
    height: 720,
    open: function (args, win) { return openApp(args, win); }
  });
})();
