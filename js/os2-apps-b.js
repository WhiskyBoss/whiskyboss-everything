/* WhiskyBoss Everything — os2-apps-b.js
   待辦與看板 / 番茄鐘 / 習慣追蹤 / 日記。
   Plain script, zero dependencies, zh-TW UI.
   Pure logic lives on KOS.os2.appsB and loads headlessly (vm stub KOS={});
   DOM registration is guarded behind document + KOS.registerApp. */
var KOS = globalThis.KOS || (globalThis.KOS = {});

(function () {
  'use strict';

  /* ================= shared helpers ================= */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, fallback) {
    var n = Number(v);
    return isFinite(n) ? n : (fallback || 0);
  }
  function int(v, fallback) { return Math.round(num(v, fallback || 0)); }
  function str(v) { return v == null ? '' : String(v); }
  function trim(v) { return str(v).replace(/^\s+|\s+$/g, ''); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function clone(o) {
    if (o == null || typeof o !== 'object') return o;
    return JSON.parse(JSON.stringify(o));
  }
  var uidCounter = 0;
  function uid(prefix) {
    uidCounter += 1;
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' +
      uidCounter.toString(36) + '-' +
      Math.floor(Math.random() * 0xffffff).toString(36);
  }
  function esc(s) {
    return str(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* Defensive wrappers: sibling modules may be absent in tests. */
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
    try { if (KOS.storage && KOS.storage.set) KOS.storage.set(key, value); }
    catch (e) { /* ignore */ }
  }
  function notify(title, body, icon) {
    try { if (KOS.notify) KOS.notify(title, body, icon); } catch (e) { /* ignore */ }
  }
  function emit(name, data) {
    try { if (KOS.bus && KOS.bus.emit) KOS.bus.emit(name, data); } catch (e) { /* ignore */ }
  }
  function fsWrite(path, content) {
    try {
      if (!KOS.fs || !KOS.fs.write) return false;
      var parts = path.split('/').filter(Boolean);
      var cur = '';
      for (var i = 0; i < parts.length - 1; i++) {
        cur += '/' + parts[i];
        if (KOS.fs.exists && !KOS.fs.exists(cur) && KOS.fs.mkdir) {
          try { KOS.fs.mkdir(cur); } catch (e) { /* race */ }
        }
      }
      KOS.fs.write(path, content);
      return true;
    } catch (e) { return false; }
  }

  /* ================= date helpers (local, YYYY-MM-DD keys) ================= */

  function dateKey(d) {
    d = d instanceof Date ? d : new Date(d);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function todayKey(now) { return dateKey(now == null ? new Date() : now); }
  function parseKey(key) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(key));
    if (!m) return null;
    var d = new Date(+m[1], +m[2] - 1, +m[3]);
    if (d.getFullYear() !== +m[1] || d.getMonth() !== +m[2] - 1 ||
        d.getDate() !== +m[3]) return null;
    return d;
  }
  function isKey(key) { return parseKey(key) !== null; }
  function addDaysKey(key, days) {
    var d = parseKey(key);
    if (!d) return key;
    d.setDate(d.getDate() + int(days));
    return dateKey(d);
  }
  function diffDays(fromKey, toKey) {
    var a = parseKey(fromKey), b = parseKey(toKey);
    if (!a || !b) return 0;
    return Math.round((b.getTime() - a.getTime()) / 86400000);
  }
  /* Monday = 0 ... Sunday = 6 */
  function weekdayMon(key) {
    var d = parseKey(key);
    return d ? (d.getDay() + 6) % 7 : 0;
  }
  function startOfWeekKey(key) { return addDaysKey(key, -weekdayMon(key)); }
  function monthKey(key) { return str(key).slice(0, 7); }
  function daysInMonth(year, month1) { return new Date(year, month1, 0).getDate(); }
  var WEEKDAY_ZH = ['一', '二', '三', '四', '五', '六', '日'];
  function fmtKeyZh(key) {
    var d = parseKey(key);
    if (!d) return str(key);
    return d.getFullYear() + '/' + pad2(d.getMonth() + 1) + '/' +
      pad2(d.getDate()) + '（週' + WEEKDAY_ZH[weekdayMon(key)] + '）';
  }
  function relativeDueLabel(due, today) {
    if (!isKey(due)) return '無期限';
    var d = diffDays(today, due);
    if (d < 0) return '逾期 ' + (-d) + ' 天';
    if (d === 0) return '今天到期';
    if (d === 1) return '明天到期';
    if (d <= 7) return d + ' 天後到期';
    return '到期 ' + due;
  }
  /* Deterministic string hash (FNV-1a 32-bit) for prompts / seeds / PIN. */
  function hashStr(s) {
    var h = 0x811c9dc5;
    s = str(s);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h * 0x01000193) >>> 0;
    }
    return h >>> 0;
  }
  function seededRand(seedStr) {
    var state = hashStr(seedStr) || 1;
    return function () {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 4294967296;
    };
  }

  /* ================= DOM helpers (browser only, called from open) ================= */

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
  var BTN_DANGER = BTN + 'color:#e5484d;border-color:rgba(229,72,77,.55);';
  var INPUT = 'padding:5px 8px;border:1px solid rgba(128,128,128,.45);' +
    'border-radius:6px;background:rgba(128,128,128,.08);color:inherit;' +
    'font-size:13px;box-sizing:border-box;min-width:0;';
  var TOOLBAR = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' +
    'padding:7px 9px;border-bottom:1px solid rgba(128,128,128,.3);flex:0 0 auto;';
  var STATUSBAR = 'display:flex;align-items:center;gap:14px;flex-wrap:wrap;' +
    'padding:5px 10px;border-top:1px solid rgba(128,128,128,.3);' +
    'font-size:12px;opacity:.9;flex:0 0 auto;';
  var CARD = 'border:1px solid rgba(128,128,128,.35);border-radius:10px;' +
    'padding:10px 12px;background:rgba(128,128,128,.07);box-sizing:border-box;';
  var BADGE = 'display:inline-block;padding:1px 7px;border-radius:999px;' +
    'font-size:11px;border:1px solid rgba(128,128,128,.45);white-space:nowrap;';

  function btn(label, parent, onClick, title, style) {
    var b = h('button', style || BTN, label, parent);
    b.type = 'button';
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function textInput(parent, placeholder, value, style) {
    var el = h('input', INPUT + (style || ''), null, parent);
    el.type = 'text';
    if (placeholder) el.placeholder = placeholder;
    if (value != null) el.value = value;
    return el;
  }
  function numberInput(parent, value, min, max, style) {
    var el = h('input', INPUT + 'width:74px;' + (style || ''), null, parent);
    el.type = 'number';
    if (min != null) el.min = min;
    if (max != null) el.max = max;
    el.value = value;
    return el;
  }
  function dateInput(parent, value) {
    var el = h('input', INPUT, null, parent);
    el.type = 'date';
    if (value) el.value = value;
    return el;
  }
  function selectInput(parent, options, value, style) {
    var el = h('select', INPUT + (style || ''), null, parent);
    options.forEach(function (o) {
      var opt = h('option', null, o.label, el);
      opt.value = o.value;
    });
    if (value != null) el.value = value;
    return el;
  }
  function checkInput(parent, label, checked) {
    var wrap = h('label',
      'display:inline-flex;align-items:center;gap:5px;font-size:13px;cursor:pointer;',
      null, parent);
    var el = h('input', null, null, wrap);
    el.type = 'checkbox';
    el.checked = !!checked;
    h('span', null, label, wrap);
    return el;
  }
  function field(parent, label, control, grow) {
    var wrap = h('label',
      'display:flex;flex-direction:column;gap:3px;font-size:12px;' +
      (grow ? 'flex:1 1 160px;' : 'flex:0 0 auto;'), null, parent);
    h('span', 'opacity:.8;', label, wrap);
    wrap.appendChild(control);
    return wrap;
  }
  function badge(parent, text, color) {
    var b = h('span', BADGE + (color ? 'color:' + color + ';border-color:' + color + ';' : ''),
      text, parent);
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
  function progressBar(parent, ratio, color, heightPx) {
    var outer = h('div',
      'height:' + (heightPx || 8) + 'px;border-radius:999px;overflow:hidden;' +
      'background:rgba(128,128,128,.25);', null, parent);
    h('div',
      'height:100%;width:' + (clamp(ratio, 0, 1) * 100).toFixed(1) + '%;' +
      'background:' + (color || '#2f6fed') + ';border-radius:999px;', null, outer);
    return outer;
  }
  function statCard(parent, label, value, sub) {
    var c = h('div', CARD + 'flex:1 1 130px;', null, parent);
    h('div', 'font-size:12px;opacity:.75;', label, c);
    h('div', 'font-size:22px;font-weight:700;line-height:1.25;', value, c);
    if (sub) h('div', 'font-size:12px;opacity:.75;', sub, c);
    return c;
  }
  function emptyNote(parent, text) {
    return h('div',
      'padding:26px 12px;text-align:center;opacity:.65;font-size:13px;',
      text, parent);
  }
  /* Canvas with device-pixel-ratio scaling; returns 2d ctx in CSS pixels. */
  function setupCanvas(canvas, cssW, cssH) {
    var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    var ctx = canvas.getContext('2d');
    if (ctx && ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }

  /* ================================================================ */
  /* 1. 待辦與看板 — pure logic                                        */
  /* ================================================================ */

  var TODO_STATUSES = ['todo', 'doing', 'done'];
  var TODO_STATUS_LABEL = { todo: '待辦', doing: '進行中', done: '已完成' };
  var TODO_PRIORITIES = [1, 2, 3, 4];
  var TODO_PRIORITY_LABEL = { 1: '低', 2: '普通', 3: '高', 4: '關鍵' };
  var TODO_PRIORITY_COLOR = { 1: '#8a8f98', 2: '#2f6fed', 3: '#f59e0b', 4: '#e5484d' };
  var TODO_RECURRENCES = ['none', 'daily', 'weekly'];
  var TODO_RECURRENCE_LABEL = { none: '不重複', daily: '每天', weekly: '每週' };

  function normalizeSubtasks(raw) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    raw.forEach(function (s) {
      if (typeof s === 'string') {
        if (trim(s)) out.push({ title: trim(s), done: false });
      } else if (s && trim(s.title)) {
        out.push({ title: trim(s.title), done: !!s.done });
      }
    });
    return out;
  }
  function normalizeTags(raw) {
    var list = Array.isArray(raw) ? raw : str(raw).split(/[,，、\s]+/);
    var seen = {}, out = [];
    list.forEach(function (t) {
      var tag = trim(t).replace(/^#/, '');
      if (tag && !seen[tag]) { seen[tag] = true; out.push(tag); }
    });
    return out;
  }
  function normalizeTask(raw, now) {
    raw = raw || {};
    var status = TODO_STATUSES.indexOf(raw.status) >= 0 ? raw.status : 'todo';
    var priority = clamp(int(raw.priority, 2), 1, 4);
    var recurrence = TODO_RECURRENCES.indexOf(raw.recurrence) >= 0
      ? raw.recurrence : 'none';
    return {
      id: str(raw.id) || uid('task'),
      title: trim(raw.title) || '（未命名任務）',
      notes: str(raw.notes),
      status: status,
      priority: priority,
      project: trim(raw.project),
      tags: normalizeTags(raw.tags),
      due: isKey(raw.due) ? raw.due : '',
      created: isNum(raw.created) ? raw.created
        : (now == null ? Date.now() : now),
      completedAt: status === 'done' && isNum(raw.completedAt)
        ? raw.completedAt : null,
      subtasks: normalizeSubtasks(raw.subtasks),
      estimateMin: clamp(int(raw.estimateMin, 0), 0, 100000),
      recurrence: recurrence
    };
  }
  function createTask(fields, now) {
    return normalizeTask(fields || {}, now);
  }
  function isOverdue(task, today) {
    return !!task && task.status !== 'done' && isKey(task.due) &&
      diffDays(today || todayKey(), task.due) < 0;
  }
  function daysUntilDue(task, today) {
    if (!task || !isKey(task.due)) return null;
    return diffDays(today || todayKey(), task.due);
  }
  /* Eisenhower: important = priority >= 3; urgent = due within 1 day
     (including overdue). No due date => not urgent. */
  function quadrant(task, today) {
    var important = !!task && int(task.priority, 2) >= 3;
    var d = daysUntilDue(task, today);
    var urgent = d !== null && d <= 1;
    if (important && urgent) {
      return { n: 1, key: 'do', label: '重要且緊急', action: '立刻做',
        important: true, urgent: true };
    }
    if (important && !urgent) {
      return { n: 2, key: 'schedule', label: '重要不緊急', action: '排程做',
        important: true, urgent: false };
    }
    if (!important && urgent) {
      return { n: 3, key: 'delegate', label: '緊急不重要', action: '快速處理／委派',
        important: false, urgent: true };
    }
    return { n: 4, key: 'eliminate', label: '不重要不緊急', action: '延後或刪除',
      important: false, urgent: false };
  }
  function subtaskProgress(task) {
    var subs = (task && task.subtasks) || [];
    var done = subs.filter(function (s) { return s.done; }).length;
    return { total: subs.length, done: done,
      ratio: subs.length ? done / subs.length : 0 };
  }
  function taskMatches(task, filter, today) {
    filter = filter || {};
    if (filter.status && filter.status !== 'all' && task.status !== filter.status) {
      return false;
    }
    if (filter.project && filter.project !== 'all') {
      var proj = filter.project === '__none__' ? '' : filter.project;
      if (task.project !== proj) return false;
    }
    if (filter.tag && task.tags.indexOf(filter.tag) < 0) return false;
    if (filter.onlyOverdue && !isOverdue(task, today)) return false;
    if (filter.hideDone && task.status === 'done') return false;
    var q = trim(filter.query).toLowerCase();
    if (q) {
      var hay = (task.title + '\n' + task.notes + '\n' + task.project +
        '\n' + task.tags.join(' ') + '\n' +
        task.subtasks.map(function (s) { return s.title; }).join(' '))
        .toLowerCase();
      var terms = q.split(/\s+/);
      for (var i = 0; i < terms.length; i++) {
        if (hay.indexOf(terms[i]) < 0) return false;
      }
    }
    return true;
  }
  function filterTasks(tasks, filter, today) {
    today = today || todayKey();
    return (tasks || []).filter(function (t) {
      return taskMatches(t, filter, today);
    });
  }
  function sortTasks(tasks, mode, today) {
    today = today || todayKey();
    var statusRank = { doing: 0, todo: 1, done: 2 };
    var arr = (tasks || []).slice();
    function dueVal(t) { return isKey(t.due) ? t.due : '9999-12-31'; }
    arr.sort(function (a, b) {
      if (mode === 'priority') {
        return (b.priority - a.priority) ||
          (dueVal(a) < dueVal(b) ? -1 : dueVal(a) > dueVal(b) ? 1 : 0) ||
          (a.created - b.created);
      }
      if (mode === 'created') return b.created - a.created;
      if (mode === 'title') return a.title.localeCompare(b.title, 'zh-Hant');
      if (mode === 'estimate') return (b.estimateMin || 0) - (a.estimateMin || 0);
      /* default 'due': open first, overdue first, then due, then priority */
      var sr = statusRank[a.status] - statusRank[b.status];
      if (sr) return sr;
      if (dueVal(a) !== dueVal(b)) return dueVal(a) < dueVal(b) ? -1 : 1;
      return (b.priority - a.priority) || (a.created - b.created);
    });
    return arr;
  }
  function groupByStatus(tasks) {
    var groups = { todo: [], doing: [], done: [] };
    (tasks || []).forEach(function (t) {
      if (groups[t.status]) groups[t.status].push(t);
    });
    return groups;
  }
  function groupByQuadrant(tasks, today) {
    var groups = { do: [], schedule: [], delegate: [], eliminate: [] };
    (tasks || []).forEach(function (t) {
      if (t.status === 'done') return;
      groups[quadrant(t, today).key].push(t);
    });
    return groups;
  }
  function deriveProjects(tasks, storedProjects) {
    var seen = {}, out = [];
    (storedProjects || []).forEach(function (p) {
      p = trim(p);
      if (p && !seen[p]) { seen[p] = true; out.push(p); }
    });
    (tasks || []).forEach(function (t) {
      if (t.project && !seen[t.project]) {
        seen[t.project] = true; out.push(t.project);
      }
    });
    return out.sort(function (a, b) { return a.localeCompare(b, 'zh-Hant'); });
  }
  function renameProject(tasks, projects, oldName, newName) {
    newName = trim(newName);
    if (!oldName || !newName || oldName === newName) {
      return { tasks: tasks, projects: projects, changed: 0 };
    }
    var changed = 0;
    var nextTasks = (tasks || []).map(function (t) {
      if (t.project !== oldName) return t;
      changed += 1;
      var c = clone(t); c.project = newName; return c;
    });
    var nextProjects = deriveProjects(nextTasks,
      (projects || []).map(function (p) { return p === oldName ? newName : p; }));
    return { tasks: nextTasks, projects: nextProjects, changed: changed };
  }
  function deleteProject(tasks, projects, name) {
    var changed = 0;
    var nextTasks = (tasks || []).map(function (t) {
      if (t.project !== name) return t;
      changed += 1;
      var c = clone(t); c.project = ''; return c;
    });
    var nextProjects = (projects || []).filter(function (p) { return p !== name; });
    return { tasks: nextTasks, projects: nextProjects, changed: changed };
  }
  /* Next due date for a recurring task completed on `today`.
     Advances from the old due date, skipping past occurrences so the
     spawned task is never already overdue. */
  function nextRecurrenceDue(task, today) {
    if (!task || task.recurrence === 'none') return '';
    var step = task.recurrence === 'daily' ? 1 : 7;
    var base = isKey(task.due) ? task.due : today;
    var next = addDaysKey(base, step);
    var guard = 0;
    /* Strictly after today: completing an overdue daily task spawns
       tomorrow's, not another one already due today. */
    while (diffDays(today, next) <= 0 && guard < 400) {
      next = addDaysKey(next, step);
      guard += 1;
    }
    return next;
  }
  function spawnRecurrence(task, today, now) {
    if (!task || !task.recurrence || task.recurrence === 'none') return null;
    var c = clone(task);
    c.id = uid('task');
    c.status = 'todo';
    c.completedAt = null;
    c.created = now == null ? Date.now() : now;
    c.due = nextRecurrenceDue(task, today);
    c.subtasks = (task.subtasks || []).map(function (s) {
      return { title: s.title, done: false };
    });
    return normalizeTask(c, c.created);
  }
  /* Complete (or reopen) a task. Returns {tasks, task, spawned}.
     Completing a recurring task spawns its next occurrence. */
  function setTaskStatus(tasks, id, status, today, now) {
    today = today || todayKey(now);
    now = now == null ? Date.now() : now;
    var spawned = null, changed = null;
    var next = (tasks || []).map(function (t) {
      if (t.id !== id) return t;
      var c = clone(t);
      var wasDone = c.status === 'done';
      c.status = TODO_STATUSES.indexOf(status) >= 0 ? status : c.status;
      if (c.status === 'done' && !wasDone) {
        c.completedAt = now;
        spawned = spawnRecurrence(c, today, now);
      } else if (c.status !== 'done') {
        c.completedAt = null;
      }
      changed = c;
      return c;
    });
    if (spawned) next.push(spawned);
    return { tasks: next, task: changed, spawned: spawned };
  }
  function toggleSubtask(tasks, id, index) {
    return (tasks || []).map(function (t) {
      if (t.id !== id || !t.subtasks[index]) return t;
      var c = clone(t);
      c.subtasks[index].done = !c.subtasks[index].done;
      return c;
    });
  }
  function todoStats(tasks, today) {
    today = today || todayKey();
    tasks = tasks || [];
    var weekStart = startOfWeekKey(today);
    var weekEnd = addDaysKey(weekStart, 6);
    var byStatus = { todo: 0, doing: 0, done: 0 };
    var byPriority = { 1: 0, 2: 0, 3: 0, 4: 0 };
    var projectMap = {};
    var overdue = 0, dueToday = 0, completedThisWeek = 0;
    var estimateRemainingMin = 0, estimateDoneMin = 0;
    tasks.forEach(function (t) {
      byStatus[t.status] = (byStatus[t.status] || 0) + 1;
      if (t.status !== 'done') {
        byPriority[t.priority] = (byPriority[t.priority] || 0) + 1;
        estimateRemainingMin += t.estimateMin || 0;
        if (isOverdue(t, today)) overdue += 1;
        if (t.due === today) dueToday += 1;
      } else {
        estimateDoneMin += t.estimateMin || 0;
        if (t.completedAt) {
          var ck = dateKey(t.completedAt);
          if (ck >= weekStart && ck <= weekEnd) completedThisWeek += 1;
        }
      }
      var name = t.project || '（未分類）';
      if (!projectMap[name]) {
        projectMap[name] = { project: name, total: 0, done: 0, open: 0, overdue: 0 };
      }
      var p = projectMap[name];
      p.total += 1;
      if (t.status === 'done') p.done += 1; else p.open += 1;
      if (isOverdue(t, today)) p.overdue += 1;
    });
    var byProject = Object.keys(projectMap).map(function (k) {
      var p = projectMap[k];
      p.rate = p.total ? p.done / p.total : 0;
      return p;
    }).sort(function (a, b) { return b.total - a.total; });
    var total = tasks.length;
    return {
      total: total,
      open: total - byStatus.done,
      done: byStatus.done,
      byStatus: byStatus,
      byPriority: byPriority,
      completionRate: total ? byStatus.done / total : 0,
      overdue: overdue,
      dueToday: dueToday,
      completedThisWeek: completedThisWeek,
      estimateRemainingMin: estimateRemainingMin,
      estimateDoneMin: estimateDoneMin,
      byProject: byProject,
      weekStart: weekStart,
      weekEnd: weekEnd
    };
  }
  function tasksToMarkdown(tasks, today, title) {
    today = today || todayKey();
    var lines = ['# ' + (title || '待辦清單'), '',
      '匯出日期：' + fmtKeyZh(today), ''];
    var groups = groupByStatus(sortTasks(tasks || [], 'due', today));
    TODO_STATUSES.forEach(function (status) {
      lines.push('## ' + TODO_STATUS_LABEL[status] +
        '（' + groups[status].length + '）', '');
      if (!groups[status].length) lines.push('_（無）_', '');
      groups[status].forEach(function (t) {
        var box = status === 'done' ? '[x]' : '[ ]';
        var meta = [];
        meta.push('優先級：' + TODO_PRIORITY_LABEL[t.priority]);
        if (t.project) meta.push('專案：' + t.project);
        if (t.due) meta.push('到期：' + t.due +
          (isOverdue(t, today) ? '（逾期）' : ''));
        if (t.estimateMin) meta.push('預估：' + t.estimateMin + ' 分鐘');
        if (t.recurrence !== 'none') {
          meta.push('重複：' + TODO_RECURRENCE_LABEL[t.recurrence]);
        }
        if (t.tags.length) {
          meta.push(t.tags.map(function (x) { return '#' + x; }).join(' '));
        }
        lines.push('- ' + box + ' ' + t.title + ' — ' + meta.join(' · '));
        if (trim(t.notes)) {
          trim(t.notes).split('\n').forEach(function (ln) {
            lines.push('  > ' + ln);
          });
        }
        t.subtasks.forEach(function (s) {
          lines.push('  - ' + (s.done ? '[x]' : '[ ]') + ' ' + s.title);
        });
      });
      lines.push('');
    });
    var st = todoStats(tasks || [], today);
    lines.push('---', '',
      '完成率：' + Math.round(st.completionRate * 100) + '%（' +
      st.done + '/' + st.total + '） · 逾期：' + st.overdue +
      ' · 本週完成：' + st.completedThisWeek, '');
    return lines.join('\n');
  }
  function seedTasks(today) {
    today = today || todayKey();
    var now = Date.now();
    return [
      createTask({ title: '整理本週會議紀錄', project: '工作', priority: 3,
        due: today, tags: ['會議'], estimateMin: 30,
        subtasks: [{ title: '彙整決議事項', done: true },
          { title: '寄出給與會者', done: false }] }, now),
      createTask({ title: '每日閱讀 20 分鐘', project: '個人成長', priority: 2,
        due: today, recurrence: 'daily', estimateMin: 20,
        tags: ['閱讀', '習慣'] }, now),
      createTask({ title: '規劃週末登山路線', project: '生活', priority: 2,
        due: addDaysKey(today, 3), estimateMin: 45,
        notes: '查天氣、交通與補給點。' }, now),
      createTask({ title: '繳交水電費', project: '生活', priority: 4,
        due: addDaysKey(today, -1), estimateMin: 10, tags: ['帳單'] }, now),
      createTask({ title: '每週回顧與下週規劃', project: '個人成長',
        priority: 3, due: addDaysKey(today, 2), recurrence: 'weekly',
        estimateMin: 40 }, now)
    ];
  }

  /* ================================================================ */
  /* 2. 番茄鐘 — pure logic (injected clock, testable transitions)     */
  /* ================================================================ */

  var POMO_PHASES = ['work', 'short', 'long'];
  var POMO_PHASE_LABEL = { work: '專注', short: '短休息', long: '長休息' };
  var POMO_PHASE_COLOR = { work: '#e5484d', short: '#30a46c', long: '#2f6fed' };
  var POMO_PRESETS = [
    { id: 'classic', label: '經典 25/5', workMin: 25, shortMin: 5, longMin: 15, cyclesBeforeLong: 4 },
    { id: 'deep', label: '深度 50/10', workMin: 50, shortMin: 10, longMin: 25, cyclesBeforeLong: 3 },
    { id: 'exam', label: '考試 90/15', workMin: 90, shortMin: 15, longMin: 30, cyclesBeforeLong: 2 },
    { id: 'sprint', label: '衝刺 15/3', workMin: 15, shortMin: 3, longMin: 10, cyclesBeforeLong: 4 }
  ];

  function normalizePomoSettings(raw) {
    raw = raw || {};
    return {
      workMin: clamp(int(raw.workMin, 25), 1, 240),
      shortMin: clamp(int(raw.shortMin, 5), 1, 120),
      longMin: clamp(int(raw.longMin, 15), 1, 180),
      cyclesBeforeLong: clamp(int(raw.cyclesBeforeLong, 4), 1, 12),
      autoStartBreak: raw.autoStartBreak !== false,
      autoStartWork: !!raw.autoStartWork,
      sound: raw.sound !== false,
      notify: raw.notify !== false
    };
  }
  function phaseDurationSec(settings, phase) {
    settings = normalizePomoSettings(settings);
    if (phase === 'short') return settings.shortMin * 60;
    if (phase === 'long') return settings.longMin * 60;
    return settings.workMin * 60;
  }
  function createPomoState(settings, now) {
    settings = normalizePomoSettings(settings);
    return {
      phase: 'work',
      running: false,
      remainingSec: phaseDurationSec(settings, 'work'),
      endsAt: null,
      cycle: 1,            /* current work round within the set */
      completedWork: 0,    /* total finished work phases (this state) */
      task: '',
      startedAt: null,     /* when current phase first started */
      updatedAt: now == null ? Date.now() : now
    };
  }
  function normalizePomoState(raw, settings) {
    var base = createPomoState(settings);
    if (!raw || typeof raw !== 'object') return base;
    var phase = POMO_PHASES.indexOf(raw.phase) >= 0 ? raw.phase : 'work';
    var total = phaseDurationSec(settings, phase);
    return {
      phase: phase,
      running: !!raw.running && isNum(raw.endsAt),
      remainingSec: clamp(num(raw.remainingSec, total), 0, total),
      endsAt: isNum(raw.endsAt) ? raw.endsAt : null,
      cycle: clamp(int(raw.cycle, 1), 1, 999),
      completedWork: Math.max(0, int(raw.completedWork, 0)),
      task: str(raw.task),
      startedAt: isNum(raw.startedAt) ? raw.startedAt : null,
      updatedAt: isNum(raw.updatedAt) ? raw.updatedAt : base.updatedAt
    };
  }
  function remainingAt(state, now) {
    if (!state) return 0;
    if (state.running && isNum(state.endsAt)) {
      return Math.max(0, Math.ceil((state.endsAt - now) / 1000));
    }
    return Math.max(0, Math.ceil(state.remainingSec || 0));
  }
  function pomoStart(state, settings, now) {
    var s = clone(state);
    if (s.running) return s;
    if (s.remainingSec <= 0) {
      s.remainingSec = phaseDurationSec(settings, s.phase);
      s.startedAt = now;
    }
    if (!s.startedAt) s.startedAt = now;
    s.running = true;
    s.endsAt = now + s.remainingSec * 1000;
    s.updatedAt = now;
    return s;
  }
  function pomoPause(state, now) {
    var s = clone(state);
    s.remainingSec = remainingAt(s, now);
    s.running = false;
    s.endsAt = null;
    s.updatedAt = now;
    return s;
  }
  function pomoReset(state, settings, now) {
    var s = createPomoState(settings, now);
    s.task = state ? str(state.task) : '';
    s.completedWork = state ? int(state.completedWork, 0) : 0;
    return s;
  }
  /* What phase follows `state.phase`, given how many work rounds are done. */
  function nextPomoPhase(state, settings) {
    settings = normalizePomoSettings(settings);
    if (state.phase !== 'work') return 'work';
    var doneAfter = int(state.completedWork, 0) + 1;
    return doneAfter % settings.cyclesBeforeLong === 0 ? 'long' : 'short';
  }
  function autoStarts(settings, nextPhase) {
    settings = normalizePomoSettings(settings);
    return nextPhase === 'work' ? settings.autoStartWork
      : settings.autoStartBreak;
  }
  /* Advance one phase. `finishedAt` is the wall time the phase ended.
     Returns {state, finished, logEntry|null}. Log entries are only made
     for naturally finished phases, not skips (opts.log=false). */
  function pomoAdvance(state, settings, finishedAt, opts) {
    opts = opts || {};
    settings = normalizePomoSettings(settings);
    var finished = state.phase;
    var next = nextPomoPhase(state, settings);
    var s = clone(state);
    if (finished === 'work') s.completedWork = int(s.completedWork, 0) + 1;
    if (next === 'work' && finished !== 'work') {
      s.cycle = finished === 'long' ? 1 : int(s.cycle, 1) + 1;
    }
    var logEntry = null;
    if (opts.log !== false) {
      logEntry = {
        date: dateKey(finishedAt),
        minutes: Math.round(phaseDurationSec(settings, finished) / 60),
        type: finished,
        task: trim(state.task),
        endedAt: finishedAt
      };
    }
    s.phase = next;
    s.remainingSec = phaseDurationSec(settings, next);
    s.startedAt = null;
    s.updatedAt = finishedAt;
    if (autoStarts(settings, next) && opts.auto !== false) {
      s.running = true;
      s.startedAt = finishedAt;
      s.endsAt = finishedAt + s.remainingSec * 1000;
    } else {
      s.running = false;
      s.endsAt = null;
    }
    return { state: s, finished: finished, next: next, logEntry: logEntry };
  }
  /* Tick with injected now. Handles long sleeps: if several phases
     elapsed while auto-starting, walk through them (capped) and emit
     one event per finished phase. Events: {finished,next,logEntry,at}. */
  function pomoTick(state, settings, now) {
    settings = normalizePomoSettings(settings);
    var s = clone(state);
    var events = [];
    var guard = 0;
    while (s.running && isNum(s.endsAt) && now >= s.endsAt && guard < 64) {
      var finishedAt = s.endsAt;
      var r = pomoAdvance(s, settings, finishedAt);
      s = r.state;
      events.push({ finished: r.finished, next: r.next,
        logEntry: r.logEntry, at: finishedAt });
      guard += 1;
      if (!s.running) break;
    }
    if (s.running) s.remainingSec = remainingAt(s, now);
    s.updatedAt = now;
    return { state: s, events: events };
  }
  function pomoSkip(state, settings, now) {
    return pomoAdvance(clone(state), settings, now, { log: false });
  }
  function formatMMSS(sec) {
    sec = Math.max(0, Math.ceil(num(sec, 0)));
    var m = Math.floor(sec / 60), s = sec % 60;
    return pad2(m) + ':' + pad2(s);
  }
  function pomoProgress(state, settings, now) {
    var total = phaseDurationSec(settings, state.phase);
    if (!total) return 0;
    return clamp(1 - remainingAt(state, now) / total, 0, 1);
  }

  function normalizePomoLog(raw) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    raw.forEach(function (e) {
      if (!e || !isKey(e.date)) return;
      out.push({
        date: e.date,
        minutes: clamp(num(e.minutes, 0), 0, 1440),
        type: POMO_PHASES.indexOf(e.type) >= 0 ? e.type : 'work',
        task: str(e.task),
        endedAt: isNum(e.endedAt) ? e.endedAt : null
      });
    });
    return out.sort(function (a, b) {
      return (a.endedAt || 0) - (b.endedAt || 0);
    });
  }
  function focusMinutesOn(log, key) {
    var sum = 0;
    (log || []).forEach(function (e) {
      if (e.type === 'work' && e.date === key) sum += e.minutes;
    });
    return sum;
  }
  function focusByDay(log) {
    var map = {};
    (log || []).forEach(function (e) {
      if (e.type !== 'work') return;
      map[e.date] = (map[e.date] || 0) + e.minutes;
    });
    return map;
  }
  function pomoStreak(log, today) {
    var byDay = focusByDay(log);
    var cursor = byDay[today] > 0 ? today : addDaysKey(today, -1);
    var streak = 0;
    while (byDay[cursor] > 0 && streak < 3650) {
      streak += 1;
      cursor = addDaysKey(cursor, -1);
    }
    return streak;
  }
  function pomoStats(log, today) {
    today = today || todayKey();
    log = normalizePomoLog(log);
    var weekStart = startOfWeekKey(today);
    var monthStart = monthKey(today) + '-01';
    var todayMin = 0, weekMin = 0, monthMin = 0, totalMin = 0;
    var sessions = 0, todaySessions = 0;
    var taskMap = {};
    log.forEach(function (e) {
      if (e.type !== 'work') return;
      totalMin += e.minutes;
      sessions += 1;
      if (e.date === today) { todayMin += e.minutes; todaySessions += 1; }
      if (e.date >= weekStart && e.date <= today) weekMin += e.minutes;
      if (e.date >= monthStart && e.date <= today) monthMin += e.minutes;
      var name = trim(e.task) || '（未標記）';
      taskMap[name] = (taskMap[name] || 0) + e.minutes;
    });
    var byTask = Object.keys(taskMap).map(function (k) {
      return { task: k, minutes: taskMap[k] };
    }).sort(function (a, b) { return b.minutes - a.minutes; });
    var last7 = [];
    for (var i = 6; i >= 0; i--) {
      var key = addDaysKey(today, -i);
      last7.push({ date: key, minutes: focusMinutesOn(log, key) });
    }
    return {
      todayMin: todayMin, weekMin: weekMin, monthMin: monthMin,
      totalMin: totalMin, sessions: sessions, todaySessions: todaySessions,
      streak: pomoStreak(log, today), byTask: byTask, last7: last7,
      weekStart: weekStart
    };
  }
  function heatLevel(minutes) {
    if (!minutes || minutes <= 0) return 0;
    if (minutes < 25) return 1;
    if (minutes < 50) return 2;
    if (minutes < 100) return 3;
    return 4;
  }
  /* Heatmap grid: `weeks` columns ending with the week containing
     endKey; each column is Mon..Sun cells {date, minutes, level, future}. */
  function heatmapData(log, endKey, weeks) {
    weeks = clamp(int(weeks, 12), 1, 53);
    var byDay = focusByDay(normalizePomoLog(log));
    var lastMonday = startOfWeekKey(endKey);
    var firstMonday = addDaysKey(lastMonday, -(weeks - 1) * 7);
    var columns = [];
    for (var w = 0; w < weeks; w++) {
      var col = [];
      for (var d = 0; d < 7; d++) {
        var key = addDaysKey(firstMonday, w * 7 + d);
        var minutes = byDay[key] || 0;
        col.push({ date: key, minutes: minutes,
          level: heatLevel(minutes), future: key > endKey });
      }
      columns.push(col);
    }
    return { columns: columns, start: firstMonday, end: endKey, weeks: weeks };
  }

  /* ================================================================ */
  /* 3. 習慣追蹤 — pure logic                                          */
  /* ================================================================ */

  var HABIT_COLORS = ['#30a46c', '#2f6fed', '#f59e0b', '#e5484d',
    '#8e4ec6', '#12a594', '#e93d82', '#6e56cf'];
  var HABIT_ICONS = ['🌱', '🏃', '📚', '💧', '🧘', '✍️', '🎸', '🥗',
    '😴', '🦷', '💪', '🗣️'];

  function normalizeHabitLog(raw) {
    var out = {};
    if (!raw || typeof raw !== 'object') return out;
    Object.keys(raw).forEach(function (k) {
      if (!isKey(k)) return;
      var c = clamp(int(raw[k], 0), 0, 999);
      if (c > 0) out[k] = c;
    });
    return out;
  }
  function normalizeHabit(raw, now) {
    raw = raw || {};
    return {
      id: str(raw.id) || uid('habit'),
      name: trim(raw.name) || '（未命名習慣）',
      icon: str(raw.icon) || '🌱',
      color: /^#[0-9a-fA-F]{6}$/.test(str(raw.color)) ? raw.color : '#30a46c',
      targetPerWeek: clamp(int(raw.targetPerWeek, 7), 1, 7),
      dailyTarget: clamp(int(raw.dailyTarget, 1), 1, 99),
      created: isKey(raw.created) ? raw.created : todayKey(now),
      reminder: /^\d{2}:\d{2}$/.test(str(raw.reminder)) ? raw.reminder : '',
      archived: !!raw.archived,
      log: normalizeHabitLog(raw.log)
    };
  }
  function createHabit(fields, now) { return normalizeHabit(fields || {}, now); }
  function habitCountOn(habit, key) {
    return (habit && habit.log && habit.log[key]) || 0;
  }
  function habitDoneOn(habit, key) {
    return habitCountOn(habit, key) >= ((habit && habit.dailyTarget) || 1);
  }
  function habitCheckIn(habit, key, delta) {
    var c = clone(habit);
    c.log = clone(habit.log || {});
    var next = clamp((c.log[key] || 0) + int(delta, 1), 0, 999);
    if (next > 0) c.log[key] = next; else delete c.log[key];
    return c;
  }
  function habitSetCount(habit, key, count) {
    var c = clone(habit);
    c.log = clone(habit.log || {});
    count = clamp(int(count, 0), 0, 999);
    if (count > 0) c.log[key] = count; else delete c.log[key];
    return c;
  }
  /* Current streak ending today (today not yet done does not break it).
     opts.grace = number of missed days tolerated inside the streak
     (they don't count, but don't reset it either). */
  function habitCurrentStreak(habit, today, opts) {
    var grace = clamp(int(opts && opts.grace, 0), 0, 30);
    var cursor = today;
    if (!habitDoneOn(habit, cursor)) cursor = addDaysKey(cursor, -1);
    var streak = 0, misses = 0, guard = 0;
    while (guard < 3650) {
      guard += 1;
      if (habitDoneOn(habit, cursor)) {
        streak += 1;
      } else {
        misses += 1;
        if (misses > grace) break;
      }
      cursor = addDaysKey(cursor, -1);
      if (cursor < habit.created && !habitDoneOn(habit, cursor)) break;
    }
    return streak;
  }
  function habitLongestStreak(habit, today) {
    var keys = Object.keys(habit.log || {}).filter(function (k) {
      return habitDoneOn(habit, k) && (!today || k <= today);
    }).sort();
    if (!keys.length) return 0;
    var best = 1, run = 1;
    for (var i = 1; i < keys.length; i++) {
      if (diffDays(keys[i - 1], keys[i]) === 1) {
        run += 1;
        if (run > best) best = run;
      } else {
        run = 1;
      }
    }
    return best;
  }
  function habitStreaks(habit, today, opts) {
    return {
      current: habitCurrentStreak(habit, today, opts),
      longest: habitLongestStreak(habit, today)
    };
  }
  function habitRateBetween(habit, fromKey, toKey) {
    var days = diffDays(fromKey, toKey) + 1;
    if (days <= 0) return { done: 0, days: 0, rate: 0 };
    var done = 0, total = 0;
    for (var i = 0; i < days; i++) {
      var key = addDaysKey(fromKey, i);
      total += habitCountOn(habit, key);
      if (habitDoneOn(habit, key)) done += 1;
    }
    return { done: done, days: days, total: total, rate: done / days };
  }
  function habitWeeklyProgress(habit, today) {
    var start = startOfWeekKey(today);
    var elapsed = diffDays(start, today) + 1;
    var r = habitRateBetween(habit, start, today);
    return {
      weekStart: start, doneDays: r.done, elapsedDays: elapsed,
      target: habit.targetPerWeek,
      ratio: clamp(r.done / habit.targetPerWeek, 0, 1),
      met: r.done >= habit.targetPerWeek
    };
  }
  function habitMonthlyRate(habit, today) {
    var start = monthKey(today) + '-01';
    var from = start < habit.created ? habit.created : start;
    return habitRateBetween(habit, from, today);
  }
  function habitCalendarMonth(habit, year, month1, today) {
    var first = year + '-' + pad2(month1) + '-01';
    var lead = weekdayMon(first);
    var count = daysInMonth(year, month1);
    var cells = [];
    var i, key;
    for (i = 0; i < lead; i++) cells.push(null);
    for (i = 1; i <= count; i++) {
      key = year + '-' + pad2(month1) + '-' + pad2(i);
      cells.push({
        date: key, day: i, count: habitCountOn(habit, key),
        done: habitDoneOn(habit, key),
        isToday: key === today, future: today ? key > today : false
      });
    }
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }
  /* Last `weeks` weeks as columns of Mon..Sun, like the pomo heatmap. */
  function habitHeatmap(habit, endKey, weeks) {
    weeks = clamp(int(weeks, 12), 1, 53);
    var firstMonday = addDaysKey(startOfWeekKey(endKey), -(weeks - 1) * 7);
    var columns = [];
    for (var w = 0; w < weeks; w++) {
      var col = [];
      for (var d = 0; d < 7; d++) {
        var key = addDaysKey(firstMonday, w * 7 + d);
        col.push({ date: key, count: habitCountOn(habit, key),
          done: habitDoneOn(habit, key), future: key > endKey });
      }
      columns.push(col);
    }
    return columns;
  }
  function habitReminderDue(habit, today, hhmm) {
    if (!habit || habit.archived || !habit.reminder) return false;
    if (habitDoneOn(habit, today)) return false;
    return str(hhmm) >= habit.reminder;
  }
  function habitsOverview(habits, today) {
    var active = (habits || []).filter(function (x) { return !x.archived; });
    var doneToday = active.filter(function (x) {
      return habitDoneOn(x, today);
    }).length;
    var weekMet = active.filter(function (x) {
      return habitWeeklyProgress(x, today).met;
    }).length;
    var bestStreak = 0, bestName = '';
    active.forEach(function (x) {
      var s = habitCurrentStreak(x, today);
      if (s > bestStreak) { bestStreak = s; bestName = x.name; }
    });
    var monthRates = active.map(function (x) {
      return habitMonthlyRate(x, today).rate;
    });
    var avgMonthRate = monthRates.length
      ? monthRates.reduce(function (a, b) { return a + b; }, 0) / monthRates.length
      : 0;
    return {
      active: active.length,
      archived: (habits || []).length - active.length,
      doneToday: doneToday,
      todayRate: active.length ? doneToday / active.length : 0,
      weekMet: weekMet,
      bestStreak: bestStreak,
      bestStreakName: bestName,
      avgMonthRate: avgMonthRate
    };
  }
  function csvCell(v) {
    var s = str(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function habitsToCSV(habits) {
    var lines = [['習慣', '日期', '次數', '每週目標', '已封存'].join(',')];
    (habits || []).forEach(function (habit) {
      var keys = Object.keys(habit.log || {}).sort();
      if (!keys.length) {
        lines.push([habit.name, '', 0, habit.targetPerWeek,
          habit.archived ? '是' : '否'].map(csvCell).join(','));
      }
      keys.forEach(function (k) {
        lines.push([habit.name, k, habit.log[k], habit.targetPerWeek,
          habit.archived ? '是' : '否'].map(csvCell).join(','));
      });
    });
    return lines.join('\n') + '\n';
  }
  /* Seed 4 habits with a deterministic generated past log （示意 seed). */
  function seedHabits(today) {
    today = today || todayKey();
    var defs = [
      { name: '晨間運動', icon: '🏃', color: '#30a46c', targetPerWeek: 5, p: 0.72, reminder: '07:00' },
      { name: '閱讀 20 分鐘', icon: '📚', color: '#2f6fed', targetPerWeek: 6, p: 0.8, reminder: '21:30' },
      { name: '喝水 2000ml', icon: '💧', color: '#12a594', targetPerWeek: 7, p: 0.66, reminder: '10:00' },
      { name: '寫日記', icon: '✍️', color: '#8e4ec6', targetPerWeek: 4, p: 0.55, reminder: '22:00' }
    ];
    return defs.map(function (def) {
      var rand = seededRand('habit-seed:' + def.name);
      var created = addDaysKey(today, -83);
      var log = {};
      for (var i = 83; i >= 1; i--) {
        var key = addDaysKey(today, -i);
        /* gentle weekly rhythm: weekends slightly less likely */
        var weekend = weekdayMon(key) >= 5;
        var p = def.p * (weekend ? 0.8 : 1);
        if (rand() < p) log[key] = 1;
      }
      return normalizeHabit({
        name: def.name, icon: def.icon, color: def.color,
        targetPerWeek: def.targetPerWeek, created: created,
        reminder: def.reminder, log: log
      });
    });
  }

  /* ================================================================ */
  /* 4. 日記 — pure logic                                              */
  /* ================================================================ */

  var MOODS = [
    { value: 1, emoji: '😞', label: '低落', color: '#e5484d' },
    { value: 2, emoji: '😐', label: '平淡', color: '#f59e0b' },
    { value: 3, emoji: '🙂', label: '還不錯', color: '#a3b18a' },
    { value: 4, emoji: '😊', label: '開心', color: '#30a46c' },
    { value: 5, emoji: '🤩', label: '超棒', color: '#2f6fed' }
  ];
  var WEATHERS = ['晴', '多雲', '陰', '雨', '雷陣雨', '雪', '霧', '未記錄'];
  var JOURNAL_PROMPTS = [
    '今天最讓你印象深刻的一個小瞬間是什麼？',
    '如果今天可以重來一次，你會改變哪一個決定？',
    '寫下三件今天值得感謝的小事。',
    '最近有什麼事一直佔據你的思緒？把它寫下來。',
    '今天你學到了什麼新東西，哪怕很小？',
    '描述一個今天讓你微笑的人或畫面。',
    '你現在最想對一個月前的自己說什麼？',
    '今天的身體感覺如何？它在提醒你什麼？',
    '有什麼目標你一直拖延？第一小步是什麼？',
    '寫一封短短的信給未來的自己。',
    '今天哪一刻你覺得最專注、最投入？',
    '最近一次感到平靜是什麼時候？當時在做什麼？',
    '你希望明天醒來時，心情是什麼樣的？為什麼？',
    '列出你目前生活中最珍惜的五樣東西。',
    '有什麼話你一直想說卻還沒說出口？',
    '今天你為別人做了什麼？感覺如何？',
    '描述你理想中的一個普通日子。',
    '最近有什麼煩惱，換個角度看會變成什麼？',
    '你小時候的夢想，現在還剩下多少？',
    '寫下一個你想培養的新習慣，以及原因。',
    '今天的天氣如何影響了你的心情？',
    '有什麼事你做得比上個月更好了？',
    '如果錢不是問題，你明天會做什麼？',
    '回想一個你克服困難的經驗，當時靠的是什麼？',
    '你最欣賞自己的一個特質是什麼？舉個例子。',
    '今天有沒有哪句話一直在你腦中迴盪？',
    '寫下你對「成功」現在的定義。',
    '最近讀到或聽到什麼讓你停下來思考？',
    '你想和誰多花一點時間？為什麼？',
    '描述一個你想去的地方，細節越具體越好。',
    '今天你放下了什麼，或想放下什麼？',
    '有什麼小小的快樂是你最近才發現的？',
    '如果今天是一本書的一章，標題會是什麼？',
    '你正在等待什麼？等待的感覺如何？',
    '寫下三件你希望今年結束前完成的事。',
    '最近一次大笑是什麼時候？發生了什麼？',
    '你覺得自己最近在哪方面成長了？',
    '有什麼決定你遲遲未做？利弊各寫三點。',
    '今天的你，想對今晚的自己說聲什麼？',
    '用五個詞形容你這一個月的生活。',
    '有什麼傳統或儀式讓你感到安定？',
    '如果可以問一位智者一個問題，你會問什麼？'
  ];

  function normalizeEntry(raw) {
    raw = raw || {};
    var gratitude = Array.isArray(raw.gratitude) ? raw.gratitude : [];
    return {
      date: isKey(raw.date) ? raw.date : todayKey(),
      mood: clamp(int(raw.mood, 3), 1, 5),
      weather: WEATHERS.indexOf(raw.weather) >= 0 ? raw.weather : '未記錄',
      title: trim(raw.title),
      body: str(raw.body),
      tags: normalizeTags(raw.tags),
      gratitude: [str(gratitude[0] || ''), str(gratitude[1] || ''),
        str(gratitude[2] || '')],
      updatedAt: isNum(raw.updatedAt) ? raw.updatedAt : null
    };
  }
  function normalizeEntries(raw) {
    if (!Array.isArray(raw)) return [];
    var byDate = {};
    raw.forEach(function (e) {
      if (!e || !isKey(e.date)) return;
      byDate[e.date] = normalizeEntry(e);
    });
    return Object.keys(byDate).sort().map(function (k) { return byDate[k]; });
  }
  function entryOn(entries, date) {
    var found = null;
    (entries || []).forEach(function (e) { if (e.date === date) found = e; });
    return found;
  }
  function upsertEntry(entries, entry, now) {
    var e = normalizeEntry(entry);
    e.updatedAt = now == null ? Date.now() : now;
    var rest = (entries || []).filter(function (x) { return x.date !== e.date; });
    rest.push(e);
    return rest.sort(function (a, b) {
      return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
    });
  }
  function deleteEntry(entries, date) {
    return (entries || []).filter(function (e) { return e.date !== date; });
  }
  /* Word count: CJK characters count 1 each; latin/digit runs count 1. */
  function wordCount(text) {
    var s = str(text);
    var cjk = s.match(/[㐀-鿿豈-﫿぀-ヿ가-힯]/g);
    var latin = s.replace(/[㐀-鿿豈-﫿぀-ヿ가-힯]/g, ' ')
      .match(/[A-Za-z0-9]+(?:['-][A-Za-z0-9]+)*/g);
    return (cjk ? cjk.length : 0) + (latin ? latin.length : 0);
  }
  function entryWordCount(entry) {
    if (!entry) return 0;
    return wordCount(entry.title) + wordCount(entry.body) +
      (entry.gratitude || []).reduce(function (sum, g) {
        return sum + wordCount(g);
      }, 0);
  }
  function searchEntries(entries, query) {
    var q = trim(query).toLowerCase();
    var sorted = (entries || []).slice().sort(function (a, b) {
      return a.date < b.date ? 1 : -1;
    });
    if (!q) return sorted;
    var terms = q.split(/\s+/);
    return sorted.filter(function (e) {
      var hay = (e.date + '\n' + e.title + '\n' + e.body + '\n' +
        e.tags.join(' ') + '\n' + e.gratitude.join(' ')).toLowerCase();
      return terms.every(function (t) { return hay.indexOf(t) >= 0; });
    });
  }
  function moodOf(value) {
    return MOODS[clamp(int(value, 3), 1, 5) - 1];
  }
  /* Daily mood series for the last `days` days ending at endKey,
     with a trailing 7-day rolling average over present entries. */
  function moodSeries(entries, endKey, days) {
    days = clamp(int(days, 30), 1, 366);
    var map = {};
    (entries || []).forEach(function (e) { map[e.date] = e.mood; });
    var series = [];
    for (var i = days - 1; i >= 0; i--) {
      var key = addDaysKey(endKey, -i);
      series.push({ date: key, mood: map[key] == null ? null : map[key] });
    }
    series.forEach(function (point, idx) {
      var sum = 0, n = 0;
      for (var j = Math.max(0, idx - 6); j <= idx; j++) {
        if (series[j].mood !== null) { sum += series[j].mood; n += 1; }
      }
      point.avg7 = n ? sum / n : null;
    });
    return series;
  }
  function moodStats(entries, endKey, days) {
    days = clamp(int(days, 30), 1, 366);
    var from = addDaysKey(endKey, -(days - 1));
    var inRange = (entries || []).filter(function (e) {
      return e.date >= from && e.date <= endKey;
    });
    var dist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    var sum = 0, words = 0;
    inRange.forEach(function (e) {
      dist[e.mood] += 1;
      sum += e.mood;
      words += entryWordCount(e);
    });
    var best = null, worst = null;
    inRange.forEach(function (e) {
      if (!best || e.mood > best.mood) best = e;
      if (!worst || e.mood < worst.mood) worst = e;
    });
    return {
      days: days, from: from, to: endKey,
      count: inRange.length,
      coverage: inRange.length / days,
      avg: inRange.length ? sum / inRange.length : null,
      distribution: dist,
      totalWords: words,
      avgWords: inRange.length ? words / inRange.length : 0,
      best: best, worst: worst,
      series: moodSeries(entries, endKey, days)
    };
  }
  function writingStreak(entries, today) {
    var set = {};
    (entries || []).forEach(function (e) { set[e.date] = true; });
    var cursor = set[today] ? today : addDaysKey(today, -1);
    var streak = 0;
    while (set[cursor] && streak < 3650) {
      streak += 1;
      cursor = addDaysKey(cursor, -1);
    }
    return streak;
  }
  function longestWritingStreak(entries) {
    var keys = (entries || []).map(function (e) { return e.date; }).sort();
    if (!keys.length) return 0;
    var best = 1, run = 1;
    for (var i = 1; i < keys.length; i++) {
      if (diffDays(keys[i - 1], keys[i]) === 1) {
        run += 1;
        if (run > best) best = run;
      } else if (keys[i] !== keys[i - 1]) {
        run = 1;
      }
    }
    return best;
  }
  function promptForDate(date) {
    var idx = hashStr('journal-prompt:' + date) % JOURNAL_PROMPTS.length;
    return { index: idx, text: JOURNAL_PROMPTS[idx] };
  }
  function onThisDay(entries, today) {
    var mmdd = str(today).slice(5);
    var year = int(str(today).slice(0, 4), 0);
    return (entries || []).filter(function (e) {
      return e.date.slice(5) === mmdd && int(e.date.slice(0, 4), 0) < year;
    }).sort(function (a, b) { return a.date < b.date ? 1 : -1; })
      .map(function (e) {
        return { entry: e, yearsAgo: year - int(e.date.slice(0, 4), 0) };
      });
  }
  function journalTagStats(entries) {
    var map = {};
    (entries || []).forEach(function (e) {
      e.tags.forEach(function (t) { map[t] = (map[t] || 0) + 1; });
    });
    return Object.keys(map).map(function (k) {
      return { tag: k, count: map[k] };
    }).sort(function (a, b) { return b.count - a.count; });
  }
  function journalCalendarMonth(entries, year, month1, today) {
    var map = {};
    (entries || []).forEach(function (e) { map[e.date] = e; });
    var first = year + '-' + pad2(month1) + '-01';
    var lead = weekdayMon(first);
    var count = daysInMonth(year, month1);
    var cells = [];
    var i;
    for (i = 0; i < lead; i++) cells.push(null);
    for (i = 1; i <= count; i++) {
      var key = year + '-' + pad2(month1) + '-' + pad2(i);
      var e = map[key] || null;
      cells.push({
        date: key, day: i, entry: e,
        mood: e ? e.mood : null,
        isToday: key === today, future: today ? key > today : false
      });
    }
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }
  function journalToMarkdown(entries, year) {
    var list = (entries || []).filter(function (e) {
      return !year || int(e.date.slice(0, 4), 0) === int(year, 0);
    }).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    var lines = ['# 日記' + (year ? ' ' + year : ''), '',
      '共 ' + list.length + ' 篇', ''];
    var currentMonth = '';
    list.forEach(function (e) {
      var mk = monthKey(e.date);
      if (mk !== currentMonth) {
        currentMonth = mk;
        lines.push('## ' + mk, '');
      }
      var mood = moodOf(e.mood);
      lines.push('### ' + e.date + ' ' + mood.emoji + ' ' + mood.label +
        (e.weather !== '未記錄' ? ' · ' + e.weather : '') +
        (e.title ? ' — ' + e.title : ''), '');
      if (trim(e.body)) lines.push(trim(e.body), '');
      var grat = e.gratitude.filter(function (g) { return trim(g); });
      if (grat.length) {
        lines.push('**感恩：**');
        grat.forEach(function (g) { lines.push('- ' + trim(g)); });
        lines.push('');
      }
      if (e.tags.length) {
        lines.push(e.tags.map(function (t) { return '#' + t; }).join(' '), '');
      }
    });
    return lines.join('\n');
  }
  /* Simple PIN hash （示意）: salted FNV-1a iterated. NOT real security —
     it only keeps casual eyes off the journal inside this toy OS. */
  function pinHash(pin, salt) {
    var s = str(salt || 'kavalan-journal') + ':' + str(pin);
    var h = hashStr(s);
    for (var i = 0; i < 1000; i++) {
      h = hashStr(h.toString(16) + ':' + s);
    }
    return 'pin1$' + h.toString(16);
  }
  function verifyPin(pin, storedHash, salt) {
    if (!storedHash) return true;
    return pinHash(pin, salt) === storedHash;
  }
  function isValidPin(pin) { return /^\d{4,8}$/.test(str(pin)); }
  function seedJournal(today) {
    today = today || todayKey();
    var rand = seededRand('journal-seed');
    var titles = ['平凡的一天', '小小的進步', '雨天的想法', '和朋友見面',
      '專注工作日', '週末散步', '新的嘗試', '整理思緒'];
    var bodies = [
      '今天把拖了很久的事情處理完了，心裡輕鬆不少。',
      '試了新的做法，雖然還不熟練，但方向是對的。',
      '天氣不太好，待在家裡讀書，反而很平靜。',
      '聊了很多近況，發現大家都在各自努力。',
      '專注了好幾個小時，完成的感覺很好。',
      '沿著河邊走了一圈，腦袋清楚多了。'
    ];
    var out = [];
    for (var i = 13; i >= 1; i--) {
      if (rand() < 0.25) continue;
      var key = addDaysKey(today, -i);
      out.push(normalizeEntry({
        date: key,
        mood: 2 + Math.floor(rand() * 4),
        weather: WEATHERS[Math.floor(rand() * 6)],
        title: titles[Math.floor(rand() * titles.length)],
        body: bodies[Math.floor(rand() * bodies.length)],
        tags: ['示意'],
        gratitude: ['一杯好咖啡', '順利的一天', '']
      }));
    }
    return out;
  }

  /* ================================================================ */
  /* 1. 待辦與看板 — UI                                                */
  /* ================================================================ */

  function openTodo(args, win) {
    var body = rootBox(win);
    var today = todayKey();
    var tasks = sGet('os2:todo', null);
    if (!Array.isArray(tasks)) {
      tasks = seedTasks(today);
      sSet('os2:todo', tasks);
    }
    tasks = tasks.map(function (t) { return normalizeTask(t); });
    var projects = deriveProjects(tasks, sGet('os2:todoProjects', []));
    var view = 'list';           /* list | kanban | matrix | stats */
    var query = '', projectFilter = 'all', sortMode = 'due';
    var onlyOverdue = false, hideDone = false;
    var editingId = null;        /* null = creating */
    var expanded = {};           /* task id -> subtasks visible */

    function persist() {
      sSet('os2:todo', tasks);
      sSet('os2:todoProjects', projects);
      emit('os2:todo:changed', { count: tasks.length });
    }
    function visibleTasks() {
      return sortTasks(filterTasks(tasks, {
        query: query, project: projectFilter,
        onlyOverdue: onlyOverdue, hideDone: hideDone
      }, today), sortMode, today);
    }
    function findTask(id) {
      var found = null;
      tasks.forEach(function (t) { if (t.id === id) found = t; });
      return found;
    }

    /* ---- toolbar ---- */
    var toolbar = h('div', TOOLBAR, null, body);
    h('strong', 'font-size:15px;margin-right:2px;', '✅ 待辦與看板', toolbar);
    var viewBtns = {};
    [['list', '清單'], ['kanban', '看板'], ['matrix', '四象限'], ['stats', '統計']]
      .forEach(function (pair) {
        viewBtns[pair[0]] = btn(pair[1], toolbar, function () {
          view = pair[0];
          render();
        });
      });
    var searchEl = textInput(toolbar, '搜尋標題／備註／標籤…', '',
      'flex:1 1 150px;');
    searchEl.addEventListener('input', function () {
      query = searchEl.value;
      renderMain();
    });
    var projectSel = h('select', INPUT, null, toolbar);
    projectSel.addEventListener('change', function () {
      projectFilter = projectSel.value;
      renderMain();
    });
    var sortSel = selectInput(toolbar, [
      { value: 'due', label: '依到期日' },
      { value: 'priority', label: '依優先級' },
      { value: 'created', label: '依建立時間' },
      { value: 'title', label: '依標題' },
      { value: 'estimate', label: '依預估時間' }
    ], sortMode);
    sortSel.addEventListener('change', function () {
      sortMode = sortSel.value;
      renderMain();
    });
    var overdueChk = checkInput(toolbar, '只看逾期', false);
    overdueChk.addEventListener('change', function () {
      onlyOverdue = overdueChk.checked;
      renderMain();
    });
    var hideDoneChk = checkInput(toolbar, '隱藏已完成', false);
    hideDoneChk.addEventListener('change', function () {
      hideDone = hideDoneChk.checked;
      renderMain();
    });
    btn('＋ 新任務', toolbar, function () { startEdit(null); }, null, BTN_ON);
    btn('匯出 Markdown', toolbar, exportMarkdown);

    /* ---- project management row ---- */
    var projectRow = h('div',
      'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' +
      'padding:6px 9px;border-bottom:1px solid rgba(128,128,128,.2);' +
      'font-size:12px;flex:0 0 auto;', null, body);
    function renderProjectRow() {
      projectRow.innerHTML = '';
      h('span', 'opacity:.75;', '專案：', projectRow);
      if (!projects.length) h('span', 'opacity:.6;', '（尚無）', projectRow);
      projects.forEach(function (p) {
        var count = tasks.filter(function (t) {
          return t.project === p && t.status !== 'done';
        }).length;
        var chip = btn(p + '（' + count + '）', projectRow, function () {
          projectFilter = projectFilter === p ? 'all' : p;
          syncProjectSelect();
          renderMain();
          renderProjectRow();
        }, '點按篩選此專案',
          projectFilter === p ? BTN_ON : BTN);
        chip.style.padding = '2px 8px';
        chip.style.fontSize = '12px';
      });
      var newProjEl = textInput(projectRow, '新專案名稱', '', 'width:120px;');
      var addBtn = btn('新增專案', projectRow, function () {
        var name = trim(newProjEl.value);
        if (!name) return;
        if (projects.indexOf(name) < 0) projects.push(name);
        projects = deriveProjects(tasks, projects);
        persist();
        syncProjectSelect();
        renderProjectRow();
        notify('專案已新增', name, '✅');
      });
      addBtn.style.padding = '2px 8px';
      if (projectFilter !== 'all' && projectFilter !== '__none__') {
        var renameEl = textInput(projectRow, '重新命名為…', '', 'width:120px;');
        var renameBtn = btn('重新命名', projectRow, function () {
          var r = renameProject(tasks, projects, projectFilter, renameEl.value);
          if (!r.changed && trim(renameEl.value) === projectFilter) return;
          tasks = r.tasks;
          projects = r.projects;
          projectFilter = trim(renameEl.value) || 'all';
          persist();
          syncProjectSelect();
          renderProjectRow();
          renderMain();
        });
        renameBtn.style.padding = '2px 8px';
        var delBtn = btn('刪除專案', projectRow, function () {
          var r = deleteProject(tasks, projects, projectFilter);
          tasks = r.tasks;
          projects = r.projects;
          projectFilter = 'all';
          persist();
          syncProjectSelect();
          renderProjectRow();
          renderMain();
          notify('專案已刪除', '其任務改為未分類', '✅');
        }, null, BTN_DANGER);
        delBtn.style.padding = '2px 8px';
      }
    }
    function syncProjectSelect() {
      projectSel.innerHTML = '';
      var all = h('option', null, '全部專案', projectSel);
      all.value = 'all';
      var none = h('option', null, '（未分類）', projectSel);
      none.value = '__none__';
      projects.forEach(function (p) {
        var o = h('option', null, p, projectSel);
        o.value = p;
      });
      projectSel.value = projectFilter;
      if (projectSel.value !== projectFilter) {
        projectFilter = 'all';
        projectSel.value = 'all';
      }
    }

    /* ---- editor panel ---- */
    var editorBox = h('div',
      'display:none;flex-direction:column;gap:8px;padding:10px 12px;' +
      'border-bottom:1px solid rgba(128,128,128,.3);' +
      'background:rgba(47,111,237,.06);flex:0 0 auto;', null, body);
    var edTitle = textInput(null, '任務標題（必填）', '', 'width:100%;');
    var edNotes = h('textarea', INPUT + 'width:100%;min-height:44px;resize:vertical;');
    edNotes.placeholder = '備註（可多行）';
    var edProject = textInput(null, '專案（可輸入新名稱）', '', 'width:150px;');
    var edPriority = selectInput(null, TODO_PRIORITIES.map(function (p) {
      return { value: String(p), label: '優先級：' + TODO_PRIORITY_LABEL[p] };
    }), '2');
    var edDue = dateInput(null, '');
    var edEstimate = numberInput(null, 0, 0, 100000);
    var edTags = textInput(null, '標籤，逗號分隔', '', 'width:170px;');
    var edRecurrence = selectInput(null, TODO_RECURRENCES.map(function (r) {
      return { value: r, label: '重複：' + TODO_RECURRENCE_LABEL[r] };
    }), 'none');
    var edStatus = selectInput(null, TODO_STATUSES.map(function (s) {
      return { value: s, label: TODO_STATUS_LABEL[s] };
    }), 'todo');
    var edSubtasks = h('textarea',
      INPUT + 'width:100%;min-height:52px;resize:vertical;');
    edSubtasks.placeholder = '子任務：一行一個（已完成的加 [x] 前綴）';
    (function buildEditor() {
      var row1 = h('div', 'display:flex;gap:8px;flex-wrap:wrap;', null, editorBox);
      field(row1, '標題', edTitle, true);
      field(row1, '狀態', edStatus);
      field(row1, '優先級', edPriority);
      var row2 = h('div', 'display:flex;gap:8px;flex-wrap:wrap;', null, editorBox);
      field(row2, '專案', edProject);
      field(row2, '到期日', edDue);
      field(row2, '預估（分鐘）', edEstimate);
      field(row2, '標籤', edTags);
      field(row2, '重複', edRecurrence);
      field(editorBox, '備註', edNotes, true);
      field(editorBox, '子任務', edSubtasks, true);
      var actions = h('div', 'display:flex;gap:6px;', null, editorBox);
      btn('儲存', actions, saveEditor, null, BTN_ON);
      btn('取消', actions, function () {
        editorBox.style.display = 'none';
        editingId = null;
      });
      btn('今天到期', actions, function () { edDue.value = today; });
      btn('清除到期日', actions, function () { edDue.value = ''; });
    })();
    function startEdit(task) {
      editingId = task ? task.id : null;
      edTitle.value = task ? task.title : '';
      edNotes.value = task ? task.notes : '';
      edProject.value = task ? task.project : '';
      edPriority.value = String(task ? task.priority : 2);
      edDue.value = task ? task.due : '';
      edEstimate.value = task ? task.estimateMin : 0;
      edTags.value = task ? task.tags.join(', ') : '';
      edRecurrence.value = task ? task.recurrence : 'none';
      edStatus.value = task ? task.status : 'todo';
      edSubtasks.value = task ? task.subtasks.map(function (s) {
        return (s.done ? '[x] ' : '') + s.title;
      }).join('\n') : '';
      editorBox.style.display = 'flex';
      edTitle.focus();
    }
    function parseSubtaskLines(text) {
      return str(text).split('\n').map(function (ln) {
        var m = /^\s*\[x\]\s*(.*)$/i.exec(ln);
        if (m) return { title: trim(m[1]), done: true };
        return { title: trim(ln), done: false };
      }).filter(function (s) { return s.title; });
    }
    function saveEditor() {
      var title = trim(edTitle.value);
      if (!title) {
        notify('待辦', '請先輸入任務標題', '✅');
        edTitle.focus();
        return;
      }
      var fields = {
        title: title,
        notes: edNotes.value,
        project: trim(edProject.value),
        priority: int(edPriority.value, 2),
        due: edDue.value,
        estimateMin: int(edEstimate.value, 0),
        tags: edTags.value,
        recurrence: edRecurrence.value,
        status: edStatus.value,
        subtasks: parseSubtaskLines(edSubtasks.value)
      };
      if (editingId) {
        var existing = findTask(editingId);
        if (existing) {
          fields.id = existing.id;
          fields.created = existing.created;
          fields.completedAt = existing.completedAt;
          var updated = normalizeTask(fields);
          tasks = tasks.map(function (t) {
            return t.id === editingId ? updated : t;
          });
          if (updated.status === 'done' && existing.status !== 'done') {
            var r = setTaskStatus(tasks, updated.id, 'done', today, Date.now());
            /* setTaskStatus sees already-done; handle spawn manually */
            if (!r.spawned && updated.recurrence !== 'none') {
              var spawned = spawnRecurrence(updated, today, Date.now());
              if (spawned) tasks.push(spawned);
            } else {
              tasks = r.tasks;
            }
          }
        }
      } else {
        var created = createTask(fields);
        tasks.push(created);
        if (created.status === 'done' && created.recurrence !== 'none') {
          var next = spawnRecurrence(created, today, Date.now());
          if (next) tasks.push(next);
        }
      }
      projects = deriveProjects(tasks, projects);
      editingId = null;
      editorBox.style.display = 'none';
      persist();
      syncProjectSelect();
      renderProjectRow();
      renderMain();
    }

    function exportMarkdown() {
      var md = tasksToMarkdown(tasks, today, '待辦清單');
      var path = '/home/user/Documents/todo-' + today + '.md';
      if (fsWrite(path, md)) {
        notify('已匯出', path, '✅');
        statusEl.textContent = '已匯出 Markdown 至 ' + path;
      } else {
        notify('匯出失敗', '虛擬檔案系統不可用', '✅');
      }
    }
    function changeStatus(id, status) {
      var r = setTaskStatus(tasks, id, status, today, Date.now());
      tasks = r.tasks;
      persist();
      renderProjectRow();
      renderMain();
      if (r.spawned) {
        notify('重複任務', '已產生下一次：' + r.spawned.title +
          '（到期 ' + (r.spawned.due || '未定') + '）', '✅');
      }
    }
    function deleteTask(id) {
      tasks = tasks.filter(function (t) { return t.id !== id; });
      persist();
      renderProjectRow();
      renderMain();
    }

    /* ---- task card / row rendering ---- */
    function taskMeta(parent, task) {
      var meta = h('div',
        'display:flex;gap:5px;flex-wrap:wrap;align-items:center;margin-top:4px;',
        null, parent);
      badge(meta, TODO_PRIORITY_LABEL[task.priority],
        TODO_PRIORITY_COLOR[task.priority]);
      if (task.project) badge(meta, '📁 ' + task.project);
      if (task.due) {
        badge(meta, '📅 ' + task.due + ' · ' + relativeDueLabel(task.due, today),
          isOverdue(task, today) ? '#e5484d'
            : (task.due === today ? '#f59e0b' : null));
      }
      if (task.estimateMin) badge(meta, '⏱ ' + task.estimateMin + ' 分');
      if (task.recurrence !== 'none') {
        badge(meta, '🔁 ' + TODO_RECURRENCE_LABEL[task.recurrence]);
      }
      task.tags.forEach(function (t) { badge(meta, '#' + t); });
      var prog = subtaskProgress(task);
      if (prog.total) {
        badge(meta, '子任務 ' + prog.done + '/' + prog.total);
      }
      return meta;
    }
    function subtaskList(parent, task) {
      if (!task.subtasks.length) return;
      var box = h('div', 'margin:6px 0 2px 26px;display:flex;' +
        'flex-direction:column;gap:3px;', null, parent);
      task.subtasks.forEach(function (sub, idx) {
        var row = h('label',
          'display:flex;gap:6px;align-items:center;font-size:13px;cursor:pointer;',
          null, box);
        var cb = h('input', null, null, row);
        cb.type = 'checkbox';
        cb.checked = sub.done;
        cb.addEventListener('change', function () {
          tasks = toggleSubtask(tasks, task.id, idx);
          persist();
          renderMain();
        });
        h('span', sub.done ? 'text-decoration:line-through;opacity:.6;' : '',
          sub.title, row);
      });
      var prog = subtaskProgress(task);
      progressBar(box, prog.ratio, '#30a46c', 5);
    }
    function taskActions(parent, task, compact) {
      var actions = h('div',
        'display:flex;gap:4px;flex-wrap:wrap;margin-top:6px;', null, parent);
      TODO_STATUSES.forEach(function (s) {
        if (s === task.status) return;
        var b = btn('→ ' + TODO_STATUS_LABEL[s], actions, function () {
          changeStatus(task.id, s);
        });
        b.style.padding = '2px 7px';
        b.style.fontSize = '12px';
      });
      var editBtn = btn('編輯', actions, function () { startEdit(task); });
      editBtn.style.padding = '2px 7px';
      editBtn.style.fontSize = '12px';
      if (task.subtasks.length && !compact) {
        var subBtn = btn(expanded[task.id] ? '收合子任務' : '子任務', actions,
          function () {
            expanded[task.id] = !expanded[task.id];
            renderMain();
          });
        subBtn.style.padding = '2px 7px';
        subBtn.style.fontSize = '12px';
      }
      var delBtn = btn('刪除', actions, function () { deleteTask(task.id); },
        null, BTN_DANGER);
      delBtn.style.padding = '2px 7px';
      delBtn.style.fontSize = '12px';
      return actions;
    }
    function taskRow(parent, task) {
      var row = h('div', CARD + 'margin-bottom:8px;' +
        (isOverdue(task, today) ? 'border-color:rgba(229,72,77,.7);' : ''),
        null, parent);
      var head = h('div', 'display:flex;gap:8px;align-items:flex-start;', null, row);
      var cb = h('input', 'margin-top:3px;width:16px;height:16px;', null, head);
      cb.type = 'checkbox';
      cb.checked = task.status === 'done';
      cb.title = task.status === 'done' ? '重新開啟' : '標記完成';
      cb.addEventListener('change', function () {
        changeStatus(task.id, cb.checked ? 'done' : 'todo');
      });
      var main = h('div', 'flex:1;min-width:0;', null, head);
      h('div', 'font-size:14px;font-weight:600;word-break:break-word;' +
        (task.status === 'done' ? 'text-decoration:line-through;opacity:.6;' : ''),
        task.title, main);
      if (trim(task.notes)) {
        h('div', 'font-size:12px;opacity:.75;white-space:pre-wrap;' +
          'word-break:break-word;margin-top:2px;', task.notes, main);
      }
      taskMeta(main, task);
      if (expanded[task.id]) subtaskList(main, task);
      taskActions(main, task, false);
      return row;
    }
    function taskCard(parent, task) {
      var card = h('div', CARD + 'margin-bottom:8px;cursor:grab;' +
        (isOverdue(task, today) ? 'border-color:rgba(229,72,77,.7);' : ''),
        null, parent);
      card.draggable = true;
      card.addEventListener('dragstart', function (ev) {
        try {
          ev.dataTransfer.setData('text/plain', task.id);
          ev.dataTransfer.effectAllowed = 'move';
        } catch (e) { /* older browser */ }
        card.style.opacity = '.55';
      });
      card.addEventListener('dragend', function () {
        card.style.opacity = '';
      });
      h('div', 'font-size:13px;font-weight:600;word-break:break-word;' +
        (task.status === 'done' ? 'text-decoration:line-through;opacity:.6;' : ''),
        task.title, card);
      taskMeta(card, task);
      taskActions(card, task, true);
      return card;
    }

    /* ---- views ---- */
    var main = h('div', 'flex:1;overflow:auto;padding:12px;min-height:0;',
      null, body);
    var statusEl = h('div', STATUSBAR, '', body);

    function renderList() {
      var list = visibleTasks();
      if (!list.length) {
        emptyNote(main, '沒有符合條件的任務。點「＋ 新任務」新增一筆吧。');
        return;
      }
      var groups = groupByStatus(list);
      TODO_STATUSES.forEach(function (status) {
        if (!groups[status].length) return;
        h('h3', 'margin:10px 0 8px;font-size:14px;',
          TODO_STATUS_LABEL[status] + '（' + groups[status].length + '）', main);
        groups[status].forEach(function (t) { taskRow(main, t); });
      });
    }
    function renderKanban() {
      var list = visibleTasks();
      var groups = groupByStatus(list);
      var board = h('div',
        'display:grid;grid-template-columns:repeat(3,minmax(210px,1fr));' +
        'gap:10px;align-items:start;min-width:680px;', null, main);
      TODO_STATUSES.forEach(function (status) {
        var col = h('div',
          'border:1px solid rgba(128,128,128,.3);border-radius:10px;' +
          'padding:9px;background:rgba(128,128,128,.05);min-height:180px;',
          null, board);
        h('div', 'font-weight:700;font-size:14px;margin-bottom:8px;',
          TODO_STATUS_LABEL[status] + '（' + groups[status].length + '）', col);
        col.addEventListener('dragover', function (ev) {
          ev.preventDefault();
          col.style.outline = '2px dashed #2f6fed';
        });
        col.addEventListener('dragleave', function () {
          col.style.outline = '';
        });
        col.addEventListener('drop', function (ev) {
          ev.preventDefault();
          col.style.outline = '';
          var id = '';
          try { id = ev.dataTransfer.getData('text/plain'); } catch (e) { /* noop */ }
          var task = findTask(id);
          if (task && task.status !== status) changeStatus(id, status);
        });
        if (!groups[status].length) {
          h('div', 'opacity:.55;font-size:12px;padding:10px 2px;',
            '把卡片拖到這裡，或用卡片上的按鈕移動。', col);
        }
        groups[status].forEach(function (t) { taskCard(col, t); });
      });
    }
    function renderMatrix() {
      var groups = groupByQuadrant(visibleTasks(), today);
      h('div', 'font-size:12px;opacity:.75;margin-bottom:8px;',
        '艾森豪矩陣：重要 = 優先級高／關鍵；緊急 = 今天或明天到期（含逾期）。已完成任務不顯示。',
        main);
      var grid = h('div',
        'display:grid;grid-template-columns:1fr 1fr;gap:10px;align-items:start;',
        null, main);
      [['do', '① 重要且緊急', '立刻做', '#e5484d'],
       ['schedule', '② 重要不緊急', '排程做', '#2f6fed'],
       ['delegate', '③ 緊急不重要', '快速處理／委派', '#f59e0b'],
       ['eliminate', '④ 不重要不緊急', '延後或刪除', '#8a8f98']
      ].forEach(function (def) {
        var cell = h('div',
          'border:1px solid ' + def[3] + ';border-radius:10px;padding:9px;' +
          'background:rgba(128,128,128,.05);min-height:150px;', null, grid);
        var head = h('div',
          'display:flex;justify-content:space-between;align-items:center;' +
          'margin-bottom:8px;', null, cell);
        h('strong', 'font-size:13px;color:' + def[3] + ';', def[1], head);
        badge(head, def[2] + ' · ' + groups[def[0]].length + ' 件', def[3]);
        if (!groups[def[0]].length) {
          h('div', 'opacity:.55;font-size:12px;', '（空）', cell);
        }
        groups[def[0]].forEach(function (t) { taskCard(cell, t); });
      });
    }
    function renderStats() {
      var st = todoStats(tasks, today);
      var cards = h('div', 'display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px;',
        null, main);
      statCard(cards, '完成率', Math.round(st.completionRate * 100) + '%',
        st.done + ' / ' + st.total + ' 件');
      statCard(cards, '本週完成', String(st.completedThisWeek),
        st.weekStart + ' ～ ' + st.weekEnd);
      statCard(cards, '逾期中', String(st.overdue),
        '今天到期 ' + st.dueToday + ' 件');
      statCard(cards, '剩餘預估工時',
        Math.floor(st.estimateRemainingMin / 60) + ' 小時 ' +
        (st.estimateRemainingMin % 60) + ' 分',
        '已完成預估 ' + st.estimateDoneMin + ' 分鐘');
      var rateBox = h('div', CARD + 'margin-bottom:12px;', null, main);
      h('div', 'font-weight:700;margin-bottom:6px;', '整體進度', rateBox);
      progressBar(rateBox, st.completionRate, '#30a46c', 12);
      h('div', 'font-size:12px;opacity:.8;margin-top:6px;',
        '待辦 ' + st.byStatus.todo + ' · 進行中 ' + st.byStatus.doing +
        ' · 已完成 ' + st.byStatus.done +
        '｜未完成優先級：關鍵 ' + st.byPriority[4] + '、高 ' +
        st.byPriority[3] + '、普通 ' + st.byPriority[2] + '、低 ' +
        st.byPriority[1], rateBox);
      var chartBox = h('div', CARD, null, main);
      h('div', 'font-weight:700;margin-bottom:8px;', '各專案完成狀況', chartBox);
      if (!st.byProject.length) {
        emptyNote(chartBox, '尚無任務資料。');
        return;
      }
      var canvas = h('canvas', 'display:block;max-width:100%;', null, chartBox);
      var rows = st.byProject.slice(0, 12);
      var cssW = Math.max(420, Math.min(760, main.clientWidth - 60 || 640));
      var cssH = rows.length * 34 + 34;
      var ctx = setupCanvas(canvas, cssW, cssH);
      if (!ctx) return;
      var labelW = 130, barW = cssW - labelW - 90;
      var maxTotal = Math.max.apply(null, rows.map(function (p) {
        return p.total;
      }).concat([1]));
      ctx.font = '12px sans-serif';
      rows.forEach(function (p, i) {
        var y = 12 + i * 34;
        ctx.fillStyle = 'rgba(140,140,140,1)';
        ctx.textAlign = 'right';
        ctx.fillText(p.project.slice(0, 10), labelW - 8, y + 14);
        ctx.textAlign = 'left';
        ctx.fillStyle = 'rgba(128,128,128,.25)';
        ctx.fillRect(labelW, y, barW, 16);
        ctx.fillStyle = '#30a46c';
        ctx.fillRect(labelW, y, barW * (p.done / maxTotal), 16);
        ctx.fillStyle = '#2f6fed';
        ctx.fillRect(labelW + barW * (p.done / maxTotal), y,
          barW * (p.open / maxTotal), 16);
        if (p.overdue) {
          ctx.fillStyle = '#e5484d';
          ctx.fillRect(labelW + barW * ((p.done + p.open - p.overdue) / maxTotal),
            y + 12, barW * (p.overdue / maxTotal), 4);
        }
        ctx.fillStyle = 'rgba(140,140,140,1)';
        ctx.fillText(p.done + '/' + p.total + '（' +
          Math.round(p.rate * 100) + '%）', labelW + barW + 8, y + 14);
      });
      h('div', 'font-size:11px;opacity:.7;margin-top:6px;',
        '綠＝已完成、藍＝未完成、紅色底線＝逾期部分。', chartBox);
    }
    function renderMain() {
      today = todayKey();
      main.innerHTML = '';
      if (view === 'kanban') renderKanban();
      else if (view === 'matrix') renderMatrix();
      else if (view === 'stats') renderStats();
      else renderList();
      var st = todoStats(tasks, today);
      statusEl.textContent = '共 ' + st.total + ' 件 · 未完成 ' + st.open +
        ' · 逾期 ' + st.overdue + ' · 今天到期 ' + st.dueToday +
        ' · 完成率 ' + Math.round(st.completionRate * 100) + '%';
    }
    function render() {
      Object.keys(viewBtns).forEach(function (k) {
        viewBtns[k].setAttribute('style', k === view ? BTN_ON : BTN);
      });
      renderMain();
    }
    syncProjectSelect();
    renderProjectRow();
    render();
    if (args && args.newTask) startEdit(null);
  }

  /* ================================================================ */
  /* 2. 番茄鐘 — UI                                                    */
  /* ================================================================ */

  function beepSequence(kind) {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      var ctx = beepSequence._ctx || (beepSequence._ctx = new AC());
      if (ctx.state === 'suspended' && ctx.resume) ctx.resume();
      var notes = kind === 'work-done' ? [880, 880, 1320] : [660, 880];
      notes.forEach(function (freq, i) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        var t0 = ctx.currentTime + i * 0.22;
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(0.18, t0 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.2);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + 0.22);
      });
    } catch (e) { /* audio unavailable */ }
  }

  function openPomodoro(args, win) {
    var body = rootBox(win);
    var settings = normalizePomoSettings(sGet('os2:pomodoroSettings', null));
    var log = normalizePomoLog(sGet('os2:pomodoroLog', []));
    var state = normalizePomoState(sGet('os2:pomodoroState', null), settings);
    var timerId = null;

    function persistSettings() { sSet('os2:pomodoroSettings', settings); }
    function persistLog() { sSet('os2:pomodoroLog', log); }
    function persistState() {
      var snapshot = clone(state);
      snapshot.remainingSec = remainingAt(state, Date.now());
      sSet('os2:pomodoroState', snapshot);
    }

    var toolbar = h('div', TOOLBAR, null, body);
    h('strong', 'font-size:15px;margin-right:2px;', '🍅 番茄鐘', toolbar);
    POMO_PRESETS.forEach(function (preset) {
      btn(preset.label, toolbar, function () { applyPreset(preset); },
        '套用預設：專注 ' + preset.workMin + ' 分、短休息 ' +
        preset.shortMin + ' 分、長休息 ' + preset.longMin + ' 分');
    });
    var spacer = h('span', 'flex:1;', null, toolbar);
    spacer.textContent = '';
    btn('清除紀錄', toolbar, function () {
      log = [];
      persistLog();
      renderStats();
      notify('番茄鐘', '專注紀錄已清除', '🍅');
    }, null, BTN_DANGER);

    var layout = h('div',
      'flex:1;display:flex;gap:14px;padding:14px;overflow:auto;min-height:0;' +
      'flex-wrap:wrap;align-items:flex-start;', null, body);
    var left = h('div',
      'flex:0 0 300px;display:flex;flex-direction:column;align-items:center;' +
      'gap:10px;', null, layout);
    var right = h('div',
      'flex:1 1 360px;display:flex;flex-direction:column;gap:12px;min-width:300px;',
      null, layout);

    var ring = h('canvas', 'display:block;', null, left);
    var phaseEl = h('div', 'font-size:16px;font-weight:700;', '', left);
    var cycleEl = h('div', 'font-size:13px;opacity:.8;text-align:center;', '', left);
    var taskEl = textInput(left, '這顆番茄要做什麼？（任務標籤）', state.task,
      'width:100%;text-align:center;');
    taskEl.addEventListener('input', function () {
      state.task = taskEl.value;
      persistState();
    });
    var controls = h('div',
      'display:flex;gap:6px;flex-wrap:wrap;justify-content:center;', null, left);
    var startBtn = btn('▶ 開始', controls, toggleRun, null, BTN_ON);
    btn('↺ 重置', controls, function () {
      state = pomoReset(state, settings, Date.now());
      taskEl.value = state.task;
      persistState();
      draw();
    });
    btn('⏭ 跳過', controls, function () {
      var r = pomoSkip(state, settings, Date.now());
      state = r.state;
      persistState();
      announce(r.finished, r.next, true);
      draw();
    });
    var hintEl = h('div',
      'font-size:12px;opacity:.7;text-align:center;line-height:1.6;', '', left);

    /* settings card */
    var setCard = h('div', CARD, null, right);
    h('div', 'font-weight:700;margin-bottom:8px;', '設定', setCard);
    var setGrid = h('div', 'display:flex;gap:10px;flex-wrap:wrap;', null, setCard);
    var workEl = numberInput(null, settings.workMin, 1, 240);
    var shortEl = numberInput(null, settings.shortMin, 1, 120);
    var longEl = numberInput(null, settings.longMin, 1, 180);
    var cyclesEl = numberInput(null, settings.cyclesBeforeLong, 1, 12);
    field(setGrid, '專注（分鐘）', workEl);
    field(setGrid, '短休息（分鐘）', shortEl);
    field(setGrid, '長休息（分鐘）', longEl);
    field(setGrid, '幾顆後長休息', cyclesEl);
    var toggleRow = h('div',
      'display:flex;gap:14px;flex-wrap:wrap;margin-top:10px;', null, setCard);
    var autoBreakEl = checkInput(toggleRow, '自動開始休息', settings.autoStartBreak);
    var autoWorkEl = checkInput(toggleRow, '自動開始專注', settings.autoStartWork);
    var soundEl = checkInput(toggleRow, '提示音', settings.sound);
    var notifyEl = checkInput(toggleRow, '系統通知', settings.notify);
    function readSettings() {
      settings = normalizePomoSettings({
        workMin: int(workEl.value, 25),
        shortMin: int(shortEl.value, 5),
        longMin: int(longEl.value, 15),
        cyclesBeforeLong: int(cyclesEl.value, 4),
        autoStartBreak: autoBreakEl.checked,
        autoStartWork: autoWorkEl.checked,
        sound: soundEl.checked,
        notify: notifyEl.checked
      });
      persistSettings();
      if (!state.running) {
        state.remainingSec = Math.min(state.remainingSec,
          phaseDurationSec(settings, state.phase));
        if (state.remainingSec <= 0) {
          state.remainingSec = phaseDurationSec(settings, state.phase);
        }
      }
      persistState();
      draw();
    }
    [workEl, shortEl, longEl, cyclesEl].forEach(function (el) {
      el.addEventListener('change', readSettings);
    });
    [autoBreakEl, autoWorkEl, soundEl, notifyEl].forEach(function (el) {
      el.addEventListener('change', readSettings);
    });
    function applyPreset(preset) {
      workEl.value = preset.workMin;
      shortEl.value = preset.shortMin;
      longEl.value = preset.longMin;
      cyclesEl.value = preset.cyclesBeforeLong;
      readSettings();
      if (!state.running) {
        state.remainingSec = phaseDurationSec(settings, state.phase);
        persistState();
        draw();
      }
      notify('番茄鐘', '已套用「' + preset.label + '」預設', '🍅');
    }

    var statsBox = h('div', null, null, right);
    var statusEl = h('div', STATUSBAR, '', body);

    function announce(finished, next, skipped) {
      var title = skipped ? '已跳過' : POMO_PHASE_LABEL[finished] + '結束';
      var bodyText = '接下來：' + POMO_PHASE_LABEL[next] +
        (state.task && next === 'work' ? ' — ' + state.task : '');
      if (settings.notify) notify('🍅 ' + title, bodyText, '🍅');
      if (settings.sound && !skipped) {
        beepSequence(finished === 'work' ? 'work-done' : 'break-done');
      }
      emit('os2:pomodoro:phase', { finished: finished, next: next });
    }
    function toggleRun() {
      var now = Date.now();
      if (state.running) {
        state = pomoPause(state, now);
      } else {
        state.task = taskEl.value;
        state = pomoStart(state, settings, now);
      }
      persistState();
      draw();
    }
    function onTick() {
      var now = Date.now();
      if (state.running) {
        var r = pomoTick(state, settings, now);
        if (r.events.length) {
          state = r.state;
          r.events.forEach(function (ev) {
            if (ev.logEntry) log.push(ev.logEntry);
          });
          log = normalizePomoLog(log);
          persistLog();
          var last = r.events[r.events.length - 1];
          announce(last.finished, last.next, false);
          renderStats();
        } else {
          state = r.state;
        }
        persistState();
      }
      draw();
    }
    function drawRing(now) {
      var size = 240;
      var ctx = setupCanvas(ring, size, size);
      if (!ctx) return;
      var cx = size / 2, cy = size / 2, radius = 104;
      var progress = pomoProgress(state, settings, now);
      var color = POMO_PHASE_COLOR[state.phase];
      ctx.lineWidth = 14;
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(128,128,128,.25)';
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();
      if (progress > 0) {
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, -Math.PI / 2,
          -Math.PI / 2 + progress * Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = color;
      ctx.font = '700 46px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(formatMMSS(remainingAt(state, now)), cx, cy - 12);
      ctx.font = '14px sans-serif';
      ctx.fillStyle = 'rgba(140,140,140,1)';
      ctx.fillText(POMO_PHASE_LABEL[state.phase] +
        (state.running ? '' : '（暫停）'), cx, cy + 26);
      ctx.font = '22px sans-serif';
      ctx.fillText(state.phase === 'work' ? '🍅' : '☕', cx, cy + 54);
    }
    function draw() {
      var now = Date.now();
      drawRing(now);
      phaseEl.textContent = POMO_PHASE_LABEL[state.phase] +
        ' · ' + formatMMSS(remainingAt(state, now));
      phaseEl.style.color = POMO_PHASE_COLOR[state.phase];
      var dots = '';
      for (var i = 0; i < settings.cyclesBeforeLong; i++) {
        var doneInSet = state.completedWork % settings.cyclesBeforeLong;
        dots += i < doneInSet ? '●' : '○';
      }
      cycleEl.textContent = '第 ' + state.cycle + ' 輪 · 本組進度 ' + dots +
        ' · 累計完成 ' + state.completedWork + ' 顆';
      startBtn.textContent = state.running ? '⏸ 暫停' : '▶ 開始';
      hintEl.textContent = '專注 ' + settings.workMin + ' 分 → 短休息 ' +
        settings.shortMin + ' 分；每 ' + settings.cyclesBeforeLong +
        ' 顆後長休息 ' + settings.longMin + ' 分。' +
        (state.running ? '計時中，關閉視窗後重新開啟會接續。' : '');
      var st = pomoStats(log, todayKey());
      statusEl.textContent = '今日專注 ' + st.todayMin + ' 分鐘（' +
        st.todaySessions + ' 顆）· 本週 ' + st.weekMin +
        ' 分鐘 · 連續 ' + st.streak + ' 天';
    }
    function renderStats() {
      statsBox.innerHTML = '';
      var today = todayKey();
      var st = pomoStats(log, today);
      var cards = h('div',
        'display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px;',
        null, statsBox);
      statCard(cards, '今日專注', st.todayMin + ' 分', st.todaySessions + ' 顆番茄');
      statCard(cards, '本週專注', st.weekMin + ' 分', '自 ' + st.weekStart + ' 起');
      statCard(cards, '連續天數', st.streak + ' 天', '有專注紀錄的日子');
      statCard(cards, '累計', Math.floor(st.totalMin / 60) + ' 小時 ' +
        (st.totalMin % 60) + ' 分', '共 ' + st.sessions + ' 顆');

      var weekCard = h('div', CARD + 'margin-bottom:12px;', null, statsBox);
      h('div', 'font-weight:700;margin-bottom:8px;', '最近 7 天', weekCard);
      var maxMin = Math.max.apply(null, st.last7.map(function (d) {
        return d.minutes;
      }).concat([25]));
      st.last7.forEach(function (d) {
        var row = h('div',
          'display:flex;align-items:center;gap:8px;margin-bottom:4px;font-size:12px;',
          null, weekCard);
        h('span', 'width:86px;opacity:.8;',
          d.date.slice(5) + ' 週' + WEEKDAY_ZH[weekdayMon(d.date)], row);
        var barWrap = h('div', 'flex:1;', null, row);
        progressBar(barWrap, d.minutes / maxMin, '#e5484d', 10);
        h('span', 'width:56px;text-align:right;', d.minutes + ' 分', row);
      });

      var heatCard = h('div', CARD + 'margin-bottom:12px;', null, statsBox);
      h('div', 'font-weight:700;margin-bottom:8px;',
        '專注熱力圖（最近 12 週）', heatCard);
      var heat = heatmapData(log, today, 12);
      var cell = 15, gap = 3;
      var heatCanvas = h('canvas', 'display:block;max-width:100%;', null, heatCard);
      var hw = heat.columns.length * (cell + gap) + 28;
      var hh = 7 * (cell + gap) + 22;
      var hctx = setupCanvas(heatCanvas, hw, hh);
      if (hctx) {
        var levelColors = ['rgba(128,128,128,.18)', '#f3b8ba', '#ef8a8e',
          '#e5484d', '#b81f26'];
        hctx.font = '10px sans-serif';
        hctx.fillStyle = 'rgba(140,140,140,1)';
        WEEKDAY_ZH.forEach(function (label, i) {
          if (i % 2 === 0) hctx.fillText(label, 0, 18 + i * (cell + gap));
        });
        heat.columns.forEach(function (col, w) {
          col.forEach(function (c, d) {
            if (c.future) return;
            hctx.fillStyle = levelColors[c.level];
            var x = 24 + w * (cell + gap), y = 8 + d * (cell + gap);
            hctx.beginPath();
            if (hctx.roundRect) hctx.roundRect(x, y, cell, cell, 3);
            else hctx.rect(x, y, cell, cell);
            hctx.fill();
            if (c.date === today) {
              hctx.strokeStyle = '#2f6fed';
              hctx.lineWidth = 1.5;
              hctx.strokeRect(x - 1, y - 1, cell + 2, cell + 2);
            }
          });
        });
      }
      h('div', 'font-size:11px;opacity:.7;margin-top:6px;',
        '顏色越深代表當天專注分鐘越多（0／<25／<50／<100／≥100）。藍框為今天。',
        heatCard);

      if (st.byTask.length) {
        var taskCard = h('div', CARD + 'margin-bottom:12px;', null, statsBox);
        h('div', 'font-weight:700;margin-bottom:8px;', '依任務標籤', taskCard);
        var maxTask = st.byTask[0].minutes || 1;
        st.byTask.slice(0, 8).forEach(function (t) {
          var row = h('div',
            'display:flex;align-items:center;gap:8px;margin-bottom:4px;font-size:12px;',
            null, taskCard);
          h('span', 'width:130px;overflow:hidden;text-overflow:ellipsis;' +
            'white-space:nowrap;', t.task, row);
          var barWrap = h('div', 'flex:1;', null, row);
          progressBar(barWrap, t.minutes / maxTask, '#f59e0b', 10);
          h('span', 'width:56px;text-align:right;', t.minutes + ' 分', row);
        });
      }

      var logCard = h('div', CARD, null, statsBox);
      h('div', 'font-weight:700;margin-bottom:8px;', '最近紀錄', logCard);
      var recent = log.slice(-10).reverse();
      if (!recent.length) {
        h('div', 'opacity:.65;font-size:13px;',
          '尚無紀錄。完成一顆番茄後會出現在這裡。', logCard);
      }
      recent.forEach(function (e) {
        h('div', 'font-size:12px;padding:3px 0;' +
          'border-bottom:1px solid rgba(128,128,128,.15);',
          e.date + ' · ' + POMO_PHASE_LABEL[e.type] + ' ' + e.minutes +
          ' 分鐘' + (e.task ? ' · ' + e.task : ''), logCard);
      });
    }

    /* Resume a running timer that may have finished while closed. */
    if (state.running) {
      var resumed = pomoTick(state, settings, Date.now());
      state = resumed.state;
      if (resumed.events.length) {
        resumed.events.forEach(function (ev) {
          if (ev.logEntry) log.push(ev.logEntry);
        });
        log = normalizePomoLog(log);
        persistLog();
      }
      persistState();
    }
    renderStats();
    draw();
    timerId = setInterval(onTick, 250);
    if (win.onClose) {
      win.onClose(function () {
        if (timerId) clearInterval(timerId);
        timerId = null;
        persistState();
      });
    }
    if (args && args.task) {
      state.task = str(args.task);
      taskEl.value = state.task;
      persistState();
    }
  }

  /* ================================================================ */
  /* 3. 習慣追蹤 — UI                                                  */
  /* ================================================================ */

  function openHabits(args, win) {
    var body = rootBox(win);
    var today = todayKey();
    var habits = sGet('os2:habits', null);
    if (!Array.isArray(habits)) {
      habits = seedHabits(today);
      sSet('os2:habits', habits);
    }
    habits = habits.map(function (x) { return normalizeHabit(x); });
    var showArchived = false;
    var editingId = null;
    var grace = !!sGet('os2:habitsGrace', false);

    function persist() {
      sSet('os2:habits', habits);
      emit('os2:habits:changed', { count: habits.length });
    }
    function findHabit(id) {
      var found = null;
      habits.forEach(function (x) { if (x.id === id) found = x; });
      return found;
    }
    function replaceHabit(updated) {
      habits = habits.map(function (x) {
        return x.id === updated.id ? updated : x;
      });
      persist();
      render();
    }

    var toolbar = h('div', TOOLBAR, null, body);
    h('strong', 'font-size:15px;margin-right:2px;', '🌱 習慣追蹤', toolbar);
    btn('＋ 新習慣', toolbar, function () { startEdit(null); }, null, BTN_ON);
    var archivedChk = checkInput(toolbar, '顯示已封存', false);
    archivedChk.addEventListener('change', function () {
      showArchived = archivedChk.checked;
      render();
    });
    var graceChk = checkInput(toolbar, '連續天數容許漏 1 天', grace);
    graceChk.addEventListener('change', function () {
      grace = graceChk.checked;
      sSet('os2:habitsGrace', grace);
      render();
    });
    btn('匯出 CSV', toolbar, function () {
      var path = '/home/user/Documents/habits-' + today + '.csv';
      if (fsWrite(path, habitsToCSV(habits))) {
        notify('已匯出', path, '🌱');
        statusEl.textContent = '已匯出 CSV 至 ' + path;
      } else {
        notify('匯出失敗', '虛擬檔案系統不可用', '🌱');
      }
    });
    btn('還原示意種子', toolbar, function () {
      habits = seedHabits(todayKey());
      persist();
      render();
      notify('習慣追蹤', '已還原 4 個示意習慣（含過去 12 週示意紀錄）', '🌱');
    });

    /* editor */
    var editorBox = h('div',
      'display:none;flex-direction:column;gap:8px;padding:10px 12px;' +
      'border-bottom:1px solid rgba(128,128,128,.3);' +
      'background:rgba(48,164,108,.07);flex:0 0 auto;', null, body);
    var edName = textInput(null, '習慣名稱（必填）', '', 'width:190px;');
    var edIcon = selectInput(null, HABIT_ICONS.map(function (icon) {
      return { value: icon, label: icon };
    }), '🌱');
    var edColor = h('input', INPUT + 'width:52px;padding:2px;');
    edColor.type = 'color';
    edColor.value = '#30a46c';
    var edTarget = numberInput(null, 7, 1, 7);
    var edDaily = numberInput(null, 1, 1, 99);
    var edReminder = h('input', INPUT);
    edReminder.type = 'time';
    (function buildEditor() {
      var row = h('div', 'display:flex;gap:10px;flex-wrap:wrap;align-items:end;',
        null, editorBox);
      field(row, '名稱', edName);
      field(row, '圖示', edIcon);
      field(row, '顏色', edColor);
      field(row, '每週目標（天）', edTarget);
      field(row, '每日目標（次）', edDaily);
      field(row, '提醒時間', edReminder);
      var actions = h('div', 'display:flex;gap:6px;', null, row);
      btn('儲存', actions, saveEditor, null, BTN_ON);
      btn('取消', actions, function () {
        editorBox.style.display = 'none';
        editingId = null;
      });
    })();
    function startEdit(habit) {
      editingId = habit ? habit.id : null;
      edName.value = habit ? habit.name : '';
      edIcon.value = habit && HABIT_ICONS.indexOf(habit.icon) >= 0
        ? habit.icon : '🌱';
      edColor.value = habit ? habit.color : '#30a46c';
      edTarget.value = habit ? habit.targetPerWeek : 7;
      edDaily.value = habit ? habit.dailyTarget : 1;
      edReminder.value = habit ? habit.reminder : '';
      editorBox.style.display = 'flex';
      edName.focus();
    }
    function saveEditor() {
      var name = trim(edName.value);
      if (!name) {
        notify('習慣追蹤', '請先輸入習慣名稱', '🌱');
        edName.focus();
        return;
      }
      var fields = {
        name: name, icon: edIcon.value, color: edColor.value,
        targetPerWeek: int(edTarget.value, 7),
        dailyTarget: int(edDaily.value, 1),
        reminder: edReminder.value
      };
      if (editingId) {
        var existing = findHabit(editingId);
        if (existing) {
          fields.id = existing.id;
          fields.created = existing.created;
          fields.archived = existing.archived;
          fields.log = existing.log;
          var updated = normalizeHabit(fields);
          habits = habits.map(function (x) {
            return x.id === editingId ? updated : x;
          });
        }
      } else {
        fields.created = todayKey();
        habits.push(normalizeHabit(fields));
      }
      editingId = null;
      editorBox.style.display = 'none';
      persist();
      render();
    }

    var main = h('div', 'flex:1;overflow:auto;padding:12px;min-height:0;',
      null, body);
    var statusEl = h('div', STATUSBAR, '', body);

    function heatGrid(parent, habit) {
      var columns = habitHeatmap(habit, today, 12);
      var wrap = h('div', 'display:flex;gap:3px;margin-top:8px;', null, parent);
      columns.forEach(function (col) {
        var colEl = h('div', 'display:flex;flex-direction:column;gap:3px;',
          null, wrap);
        col.forEach(function (cell) {
          var bg = 'rgba(128,128,128,.18)';
          if (cell.done) bg = habit.color;
          else if (cell.count > 0) bg = habit.color + '88';
          var el = h('div',
            'width:13px;height:13px;border-radius:3px;background:' + bg + ';' +
            (cell.date === today
              ? 'outline:2px solid #2f6fed;outline-offset:0;' : '') +
            (cell.future ? 'opacity:.25;' : ''), null, colEl);
          el.title = cell.date + '：' + cell.count + ' 次' +
            (cell.done ? '（達標）' : '');
          if (!cell.future) {
            el.style.cursor = 'pointer';
            el.addEventListener('click', function () {
              var current = findHabit(habit.id);
              if (!current) return;
              var next = habitDoneOn(current, cell.date)
                ? habitSetCount(current, cell.date, 0)
                : habitSetCount(current, cell.date, current.dailyTarget);
              replaceHabit(next);
            });
          }
        });
      });
      h('div', 'font-size:11px;opacity:.65;margin-top:4px;',
        '最近 12 週（每欄一週，週一至週日）；點格子可補打卡／取消。', parent);
    }
    function habitCard(parent, habit) {
      var card = h('div', CARD + (habit.archived ? 'opacity:.65;' : ''),
        null, parent);
      var head = h('div',
        'display:flex;align-items:center;gap:8px;', null, card);
      h('span', 'font-size:24px;', habit.icon, head);
      var titleBox = h('div', 'flex:1;min-width:0;', null, head);
      h('div', 'font-weight:700;font-size:15px;word-break:break-word;',
        habit.name + (habit.archived ? '（已封存）' : ''), titleBox);
      var streaks = habitStreaks(habit, today, { grace: grace ? 1 : 0 });
      h('div', 'font-size:12px;opacity:.8;',
        '🔥 連續 ' + streaks.current + ' 天 · 最長 ' + streaks.longest +
        ' 天 · 每週目標 ' + habit.targetPerWeek + ' 天' +
        (habit.dailyTarget > 1 ? ' · 每日 ' + habit.dailyTarget + ' 次' : '') +
        (habit.reminder ? ' · ⏰ ' + habit.reminder : ''), titleBox);
      var countToday = habitCountOn(habit, today);
      var doneToday = habitDoneOn(habit, today);
      var checkBtn = btn(doneToday ? '✓ 今天完成' : '打卡',
        head, function () {
          var current = findHabit(habit.id);
          if (!current) return;
          replaceHabit(habitCheckIn(current, today,
            doneToday ? -countToday : habit.dailyTarget - countToday));
          if (!doneToday) {
            notify('打卡成功', habit.icon + ' ' + habit.name +
              '，連續 ' + (streaks.current + (countToday ? 0 : 1)) + ' 天', '🌱');
          }
        }, '切換今天的打卡狀態',
        doneToday ? BTN_ON : BTN);
      checkBtn.style.background = doneToday ? habit.color : '';
      checkBtn.style.borderColor = doneToday ? habit.color : '';

      var counterRow = h('div',
        'display:flex;align-items:center;gap:6px;margin-top:8px;font-size:13px;',
        null, card);
      h('span', 'opacity:.8;', '今天次數：', counterRow);
      var minus = btn('－', counterRow, function () {
        replaceHabit(habitCheckIn(findHabit(habit.id), today, -1));
      });
      minus.style.padding = '1px 9px';
      h('strong', 'min-width:24px;text-align:center;', String(countToday),
        counterRow);
      var plus = btn('＋', counterRow, function () {
        replaceHabit(habitCheckIn(findHabit(habit.id), today, 1));
      });
      plus.style.padding = '1px 9px';
      var yesterday = addDaysKey(today, -1);
      var yBtn = btn(habitDoneOn(habit, yesterday) ? '昨天 ✓' : '補昨天',
        counterRow, function () {
          var current = findHabit(habit.id);
          replaceHabit(habitDoneOn(current, yesterday)
            ? habitSetCount(current, yesterday, 0)
            : habitSetCount(current, yesterday, current.dailyTarget));
        });
      yBtn.style.padding = '1px 8px';
      yBtn.style.fontSize = '12px';

      var week = habitWeeklyProgress(habit, today);
      var weekRow = h('div', 'margin-top:9px;', null, card);
      h('div', 'font-size:12px;opacity:.85;margin-bottom:3px;',
        '本週 ' + week.doneDays + ' / ' + week.target + ' 天' +
        (week.met ? '（已達標 🎉）' : '（本週已過 ' + week.elapsedDays + ' 天）'),
        weekRow);
      progressBar(weekRow, week.ratio, habit.color, 8);
      var month = habitMonthlyRate(habit, today);
      var last30 = habitRateBetween(habit, addDaysKey(today, -29), today);
      h('div', 'font-size:12px;opacity:.85;margin-top:7px;',
        '本月完成率 ' + Math.round(month.rate * 100) + '%（' + month.done +
        '/' + month.days + ' 天）· 近 30 天 ' +
        Math.round(last30.rate * 100) + '%（' + last30.done + '/30 天）',
        card);
      heatGrid(card, habit);

      var actions = h('div',
        'display:flex;gap:5px;flex-wrap:wrap;margin-top:9px;', null, card);
      var editBtn = btn('編輯', actions, function () { startEdit(habit); });
      editBtn.style.padding = '2px 8px';
      editBtn.style.fontSize = '12px';
      var archiveBtn = btn(habit.archived ? '取消封存' : '封存', actions,
        function () {
          var current = clone(findHabit(habit.id));
          current.archived = !current.archived;
          replaceHabit(normalizeHabit(current));
        });
      archiveBtn.style.padding = '2px 8px';
      archiveBtn.style.fontSize = '12px';
      var delBtn = btn('刪除', actions, function () {
        habits = habits.filter(function (x) { return x.id !== habit.id; });
        persist();
        render();
      }, null, BTN_DANGER);
      delBtn.style.padding = '2px 8px';
      delBtn.style.fontSize = '12px';
      return card;
    }
    function render() {
      today = todayKey();
      main.innerHTML = '';
      var overview = habitsOverview(habits, today);
      var cards = h('div',
        'display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px;', null, main);
      statCard(cards, '今日完成', overview.doneToday + ' / ' + overview.active,
        '完成率 ' + Math.round(overview.todayRate * 100) + '%');
      statCard(cards, '本週達標', overview.weekMet + ' 個習慣',
        '共 ' + overview.active + ' 個進行中');
      statCard(cards, '最長連續中', overview.bestStreak + ' 天',
        overview.bestStreakName || '—');
      statCard(cards, '本月平均完成率',
        Math.round(overview.avgMonthRate * 100) + '%',
        '已封存 ' + overview.archived + ' 個');
      var nowTime = pad2(new Date().getHours()) + ':' +
        pad2(new Date().getMinutes());
      var dueReminders = habits.filter(function (x) {
        return habitReminderDue(x, today, nowTime);
      });
      if (dueReminders.length) {
        var remindBox = h('div',
          CARD + 'margin-bottom:12px;border-color:rgba(245,158,11,.7);',
          null, main);
        h('div', 'font-weight:700;', '⏰ 今天還沒打卡（已過提醒時間）',
          remindBox);
        h('div', 'font-size:13px;margin-top:4px;',
          dueReminders.map(function (x) {
            return x.icon + ' ' + x.name + '（' + x.reminder + '）';
          }).join('、'), remindBox);
      }
      var visible = habits.filter(function (x) {
        return showArchived || !x.archived;
      });
      if (!visible.length) {
        emptyNote(main, showArchived
          ? '尚無習慣。點「＋ 新習慣」建立第一個。'
          : '沒有進行中的習慣。點「＋ 新習慣」建立，或勾選顯示已封存。');
      } else {
        var grid = h('div',
          'display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));' +
          'gap:12px;align-items:start;', null, main);
        visible.forEach(function (habit) { habitCard(grid, habit); });
      }
      statusEl.textContent = fmtKeyZh(today) + ' · 今日 ' +
        overview.doneToday + '/' + overview.active + ' 完成' +
        (grace ? ' · 連續天數容許漏 1 天' : '');
    }
    render();
    if (args && args.newHabit) startEdit(null);
  }

/* ================================================================ */
/* 4. 日記 — UI */
/* ================================================================ */

function openJournal(args, win) {
var body = rootBox(win);
var today = todayKey();
var entries = sGet('os2:journal', null);
if (!Array.isArray(entries)) {
entries = seedJournal(today);
sSet('os2:journal', entries);
}
entries = normalizeEntries(entries);
var pinStored = sGet('os2:journalPin', '');
var unlocked =!pinStored;
var selectedDate = today;
var calYear = int(today.slice(0, 4), 2026);
var calMonth = int(today.slice(5, 7), 1);
var moodValue = 3;
var query = '';

function persist() {
sSet('os2:journal', entries);
emit('os2:journal:changed', { count: entries.length});
}

/* ---- PIN lock screen （示意） ---- */
if (!unlocked) {
var lockBox = h('div',
'flex:1;display:flex;flex-direction:column;align-items:center;' +
'justify-content:center;gap:12px;padding:20px;text-align:center;',
null, body);
h('div', 'font-size:44px;', '🔒', lockBox);
h('div', 'font-size:17px;font-weight:700;', '日記已上鎖', lockBox);
h('div', 'font-size:12px;opacity:.7;max-width:340px;line-height:1.6;',
'輸入 PIN 解鎖。此為示意鎖定（本機雜湊比對），' +
'並非真正的加密，請勿存放高度敏感內容。', lockBox);
var pinEl = h('input', INPUT + 'width:180px;text-align:center;' +
'font-size:18px;letter-spacing:4px;', null, lockBox);
pinEl.type = 'password';
pinEl.inputMode = 'numeric';
pinEl.placeholder = 'PIN';
var lockMsg = h('div', 'font-size:13px;color:#e5484d;min-height:18px;',
'', lockBox);
function tryUnlock() {
if (verifyPin(pinEl.value, pinStored)) {
unlocked = true;
body.innerHTML = '';
buildMain();
} else {
lockMsg.textContent = 'PIN 不正確，請再試一次。';
pinEl.value = '';
pinEl.focus();
}
}
btn('解鎖', lockBox, tryUnlock, null, BTN_ON);
pinEl.addEventListener('keydown', function (ev) {
if (ev.key === 'Enter') tryUnlock();
});
pinEl.focus();
return;
}
buildMain();

function buildMain() {
body.style.display = 'flex';
body.style.flexDirection = 'column';
var toolbar = h('div', TOOLBAR, null, body);
h('strong', 'font-size:15px;margin-right:2px;', '📔 日記', toolbar);
btn('寫今天', toolbar, function () { selectDate(todayKey());});
var searchEl = textInput(toolbar, '搜尋日記內容／標籤…', '',
'flex:1 1 150px;');
searchEl.addEventListener('input', function () {
query = searchEl.value;
renderList();
});
var yearEl = numberInput(toolbar, int(today.slice(0, 4), 2026),
1900, 2999);
yearEl.title = '匯出年份';
btn('匯出該年 Markdown', toolbar, function () {
var year = int(yearEl.value, int(today.slice(0, 4), 2026));
var path = '/home/user/Documents/journal-' + year + '.md';
if (fsWrite(path, journalToMarkdown(entries, year))) {
notify('已匯出', path, '📔');
statusEl.textContent = '已匯出 ' + year + ' 年日記至 ' + path;
} else {
notify('匯出失敗', '虛擬檔案系統不可用', '📔');
}
});
var pinInput = h('input', INPUT + 'width:110px;', null, toolbar);
pinInput.type = 'password';
pinInput.inputMode = 'numeric';
pinInput.placeholder = pinStored? '新 PIN': '設定 PIN';
pinInput.title = '4–8 位數字（示意鎖定）';
btn(pinStored? '變更 PIN': '設定 PIN', toolbar, function () {
if (!isValidPin(pinInput.value)) {
notify('日記', 'PIN 需為 4–8 位數字', '📔');
return;
}
pinStored = pinHash(pinInput.value);
sSet('os2:journalPin', pinStored);
pinInput.value = '';
notify('日記', 'PIN 已設定，下次開啟需解鎖（示意）', '📔');
statusEl.textContent = 'PIN 已設定（示意鎖定，非真正加密）';
});
if (pinStored) {
btn('移除 PIN', toolbar, function () {
pinStored = '';
sSet('os2:journalPin', '');
notify('日記', 'PIN 已移除', '📔');
statusEl.textContent = 'PIN 已移除';
}, null, BTN_DANGER);
}

var layout = h('div',
'flex:1;display:flex;gap:14px;padding:12px;overflow:auto;min-height:0;' +
'flex-wrap:wrap;align-items:flex-start;', null, body);
var left = h('div',
'flex:0 0 300px;display:flex;flex-direction:column;gap:12px;',
null, layout);
var right = h('div',
'flex:1 1 400px;display:flex;flex-direction:column;gap:12px;min-width:300px;',
null, layout);
var statusEl = h('div', STATUSBAR, '', body);

/* ---- left: calendar + streak + on-this-day ---- */
var calCard = h('div', CARD, null, left);
var calHead = h('div',
'display:flex;align-items:center;gap:6px;margin-bottom:8px;',
null, calCard);
btn('‹', calHead, function () { shiftMonth(-1);});
var calTitle = h('strong',
'flex:1;text-align:center;font-size:14px;', '', calHead);
btn('›', calHead, function () { shiftMonth(1);});
btn('本月', calHead, function () {
calYear = int(todayKey().slice(0, 4), 2026);
calMonth = int(todayKey().slice(5, 7), 1);
renderCalendar();
});
var calGrid = h('div', null, null, calCard);
h('div', 'font-size:11px;opacity:.65;margin-top:6px;',
'圓點顏色＝當天心情（紅低落 → 藍超棒）；藍框＝今天。', calCard);
var streakCard = h('div', CARD, null, left);
var onThisDayCard = h('div', CARD, null, left);
var trendCard = h('div', CARD, null, left);

function shiftMonth(delta) {
calMonth += delta;
if (calMonth < 1) { calMonth = 12; calYear -= 1;}
if (calMonth > 12) { calMonth = 1; calYear += 1;}
renderCalendar();
}
function renderCalendar() {
today = todayKey();
calTitle.textContent = calYear + ' 年 ' + calMonth + ' 月';
calGrid.innerHTML = '';
var head = h('div',
'display:grid;grid-template-columns:repeat(7,1fr);gap:3px;' +
'text-align:center;font-size:11px;opacity:.7;margin-bottom:3px;',
null, calGrid);
WEEKDAY_ZH.forEach(function (d) { h('div', null, d, head);});
var grid = h('div',
'display:grid;grid-template-columns:repeat(7,1fr);gap:3px;',
null, calGrid);
journalCalendarMonth(entries, calYear, calMonth, today)
.forEach(function (cell) {
if (!cell) {
h('div', 'aspect-ratio:1;', null, grid);
return;
}
var el = h('button',
'aspect-ratio:1;border-radius:8px;cursor:pointer;color:inherit;' +
'display:flex;flex-direction:column;align-items:center;' +
'justify-content:center;gap:1px;font-size:12px;padding:0;' +
'border:1px solid ' +
(cell.date === selectedDate? '#2f6fed'
: 'rgba(128,128,128,.25)') + ';' +
'background:' + (cell.date === selectedDate
? 'rgba(47,111,237,.16)': 'rgba(128,128,128,.05)') + ';' +
(cell.isToday? 'outline:2px solid #2f6fed;': '') +
(cell.future? 'opacity:.45;': ''), null, grid);
el.type = 'button';
h('span', cell.isToday? 'font-weight:700;': '',
String(cell.day), el);
h('span',
'width:7px;height:7px;border-radius:50%;background:' +
(cell.mood? moodOf(cell.mood).color: 'transparent') + ';',
null, el);
el.title = cell.date + (cell.entry
? '：' + moodOf(cell.mood).emoji + ' ' +
(cell.entry.title || '（無標題）')
: '：尚無日記');
el.addEventListener('click', function () {
selectDate(cell.date);
});
});
renderStreak();
renderOnThisDay();
renderTrend();
}
function renderStreak() {
var streak = writingStreak(entries, today);
var longest = longestWritingStreak(entries);
var stats30 = moodStats(entries, today, 30);
streakCard.innerHTML = '';
h('div', 'font-weight:700;margin-bottom:6px;', '寫作與心情', streakCard);
h('div', 'font-size:13px;line-height:1.8;',
'✍️ 連續寫作 ' + streak + ' 天（最長 ' + longest + ' 天）\n' +
'共 ' + entries.length + ' 篇 · 近 30 天 ' + stats30.count +
' 篇（覆蓋率 ' + Math.round(stats30.coverage * 100) + '%）\n' +
'近 30 天平均心情：' +
(stats30.avg === null? '—': stats30.avg.toFixed(2) + ' / 5') +
'\n近 30 天總字數：' + stats30.totalWords +
'（平均每篇 ' + Math.round(stats30.avgWords) + ' 字）',
streakCard).style.whiteSpace = 'pre-line';
var distRow = h('div',
'display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;', null, streakCard);
MOODS.forEach(function (m) {
badge(distRow, m.emoji + ' ' + m.label + ' × ' +
stats30.distribution[m.value], m.color);
});
var tags = journalTagStats(entries).slice(0, 8);
if (tags.length) {
var tagRow = h('div',
'display:flex;gap:5px;margin-top:8px;flex-wrap:wrap;',
null, streakCard);
tags.forEach(function (t) {
var chip = btn('#' + t.tag + '（' + t.count + '）', tagRow,
function () {
query = t.tag;
searchEl.value = t.tag;
renderList();
});
chip.style.padding = '1px 8px';
chip.style.fontSize = '12px';
});
}
}
function renderOnThisDay() {
onThisDayCard.innerHTML = '';
h('div', 'font-weight:700;margin-bottom:6px;',
'📜 去年今天（歷年同日）', onThisDayCard);
var hits = onThisDay(entries, today);
if (!hits.length) {
h('div', 'font-size:12px;opacity:.65;',
'歷年今天還沒有日記。從今天開始累積吧。', onThisDayCard);
return;
}
hits.forEach(function (hit) {
var e = hit.entry;
var item = h('button',
'display:block;width:100%;text-align:left;background:none;' +
'border:none;border-top:1px solid rgba(128,128,128,.2);' +
'padding:7px 2px;cursor:pointer;color:inherit;font-size:13px;',
null, onThisDayCard);
item.type = 'button';
item.textContent = hit.yearsAgo + ' 年前 · ' + e.date + ' ' +
moodOf(e.mood).emoji + ' ' + (e.title || '（無標題）');
item.addEventListener('click', function () {
calYear = int(e.date.slice(0, 4), calYear);
calMonth = int(e.date.slice(5, 7), calMonth);
selectDate(e.date);
});
});
}
function renderTrend() {
trendCard.innerHTML = '';
h('div', 'font-weight:700;margin-bottom:8px;',
'心情趨勢（近 30 天）', trendCard);
var series = moodSeries(entries, today, 30);
var canvas = h('canvas', 'display:block;max-width:100%;',
null, trendCard);
var cssW = 272, cssH = 130;
var ctx = setupCanvas(canvas, cssW, cssH);
if (!ctx) return;
var padL = 20, padR = 6, padT = 10, padB = 18;
var plotW = cssW - padL - padR, plotH = cssH - padT - padB;
function x(i) { return padL + plotW * (i / (series.length - 1));}
function y(mood) { return padT + plotH * (1 - (mood - 1) / 4);}
ctx.font = '10px sans-serif';
for (var m = 1; m <= 5; m++) {
ctx.strokeStyle = 'rgba(128,128,128,.22)';
ctx.beginPath();
ctx.moveTo(padL, y(m));
ctx.lineTo(cssW - padR, y(m));
ctx.stroke();
ctx.fillStyle = 'rgba(140,140,140,1)';
ctx.fillText(String(m), 6, y(m) + 3);
}
/* 7-day rolling average line */
ctx.strokeStyle = '#2f6fed';
ctx.lineWidth = 2;
ctx.beginPath();
var started = false;
series.forEach(function (point, i) {
if (point.avg7 === null) { started = false; return;}
if (!started) { ctx.moveTo(x(i), y(point.avg7)); started = true;}
else ctx.lineTo(x(i), y(point.avg7));
});
ctx.stroke();
/* daily dots */
series.forEach(function (point, i) {
if (point.mood === null) return;
ctx.fillStyle = moodOf(point.mood).color;
ctx.beginPath();
ctx.arc(x(i), y(point.mood), 3.2, 0, Math.PI * 2);
ctx.fill();
});
ctx.fillStyle = 'rgba(140,140,140,1)';
ctx.fillText(series[0].date.slice(5), padL, cssH - 4);
var lastLabel = series[series.length - 1].date.slice(5);
ctx.fillText(lastLabel, cssW - padR - 28, cssH - 4);
h('div', 'font-size:11px;opacity:.65;margin-top:4px;',
'點＝當天心情；藍線＝7 日滾動平均。', trendCard);
}

/* ---- right: editor + list ---- */
var editorCard = h('div', CARD, null, right);
var edHead = h('div',
'display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;',
null, editorCard);
var edDateLabel = h('strong', 'font-size:15px;', '', edHead);
var edDate = dateInput(edHead, selectedDate);
edDate.addEventListener('change', function () {
if (isKey(edDate.value)) selectDate(edDate.value);
});
btn('前一天', edHead, function () {
selectDate(addDaysKey(selectedDate, -1));
});
btn('後一天', edHead, function () {
selectDate(addDaysKey(selectedDate, 1));
});
var promptBox = h('div',
'border:1px dashed rgba(128,128,128,.5);border-radius:8px;' +
'padding:8px 10px;margin-bottom:10px;font-size:13px;line-height:1.6;',
null, editorCard);
var promptText = h('span', null, '', promptBox);
var promptActions = h('div',
'display:flex;gap:6px;margin-top:6px;', null, promptBox);
btn('換一題', promptActions, function () {
var idx = Math.floor(Math.random() * JOURNAL_PROMPTS.length);
promptText.textContent = '💡 ' + JOURNAL_PROMPTS[idx];
});
btn('插入內文', promptActions, function () {
var text = promptText.textContent.replace(/^💡\s*/, '');
bodyEl.value = (bodyEl.value? bodyEl.value + '\n\n': '') +
'\n';
updateWordCount();
bodyEl.focus();
});
var moodRow = h('div',
'display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px;',
null, editorCard);
h('span', 'font-size:13px;opacity:.85;', '心情：', moodRow);
var moodBtns = MOODS.map(function (m) {
var b = btn(m.emoji + ' ' + m.label, moodRow, function () {
moodValue = m.value;
syncMoodBtns();
});
return { mood: m, el: b};
});
function syncMoodBtns() {
moodBtns.forEach(function (pair) {
var on = pair.mood.value === moodValue;
pair.el.setAttribute('style', on
? BTN + 'background:' + pair.mood.color + ';color:#fff;' +
'border-color:' + pair.mood.color + ';'
: BTN);
});
}
var metaRow = h('div',
'display:flex;gap:10px;flex-wrap:wrap;margin-bottom:8px;',
null, editorCard);
var weatherEl = selectInput(null, WEATHERS.map(function (w) {
return { value: w, label: w + (w === '未記錄'? '': '（示意）')};
}), '未記錄');
field(metaRow, '天氣（手動記錄，示意）', weatherEl);
var titleEl = textInput(null, '標題', '', 'width:100%;');
field(metaRow, '標題', titleEl, true);
var bodyEl = h('textarea',
INPUT + 'width:100%;min-height:150px;resize:vertical;line-height:1.7;',
null, editorCard);
bodyEl.placeholder = '今天發生了什麼？慢慢寫，不用趕…';
var wordEl = h('div',
'font-size:12px;opacity:.7;text-align:right;margin:4px 0 8px;',
'', editorCard);
function currentDraft() {
return {
date: selectedDate, mood: moodValue, weather: weatherEl.value,
title: titleEl.value, body: bodyEl.value, tags: tagsEl.value,
gratitude: [gratEls[0].value, gratEls[1].value, gratEls[2].value]
};
}
function updateWordCount() {
wordEl.textContent = '字數：' + entryWordCount(
normalizeEntry(currentDraft()));
}
bodyEl.addEventListener('input', updateWordCount);
titleEl.addEventListener('input', updateWordCount);
var gratBox = h('div', 'margin-bottom:8px;', null, editorCard);
h('div', 'font-size:13px;font-weight:600;margin-bottom:5px;',
'🙏 今天感恩的三件事', gratBox);
var gratEls = [0, 1, 2].map(function (i) {
var input = textInput(gratBox, '第 ' + (i + 1) + ' 件', '',
'width:100%;margin-bottom:5px;display:block;');
input.addEventListener('input', updateWordCount);
return input;
});
var tagsEl = textInput(null, '標籤，逗號分隔', '', 'width:100%;');
field(editorCard, '標籤', tagsEl, true);
var edActions = h('div',
'display:flex;gap:6px;margin-top:10px;flex-wrap:wrap;',
null, editorCard);
btn('💾 儲存這天', edActions, saveEntry, null, BTN_ON);
var deleteBtn = btn('刪除這天', edActions, function () {
entries = deleteEntry(entries, selectedDate);
persist();
loadDate(selectedDate);
renderCalendar();
renderList();
notify('日記', '已刪除 ' + selectedDate + ' 的日記', '📔');
}, null, BTN_DANGER);
var saveHint = h('span', 'font-size:12px;opacity:.7;align-self:center;',
'', edActions);

function saveEntry() {
entries = upsertEntry(entries, currentDraft(), Date.now());
persist();
saveHint.textContent = '已儲存 ' + selectedDate + ' ✓';
renderCalendar();
renderList();
updateStatus();
}
function loadDate(date) {
selectedDate = date;
edDate.value = date;
edDateLabel.textContent = fmtKeyZh(date) +
(date === todayKey()? '（今天）': '');
var entry = entryOn(entries, date);
moodValue = entry? entry.mood: 3;
weatherEl.value = entry? entry.weather: '未記錄';
titleEl.value = entry? entry.title: '';
bodyEl.value = entry? entry.body: '';
tagsEl.value = entry? entry.tags.join(', '): '';
gratEls.forEach(function (el, i) {
el.value = entry? entry.gratitude[i]: '';
});
deleteBtn.style.display = entry? '': 'none';
saveHint.textContent = entry? '已載入這天的日記': '這天還沒有日記';
promptText.textContent = '💡 ' + promptForDate(date).text +
'（依日期決定，同一天同一題）';
syncMoodBtns();
updateWordCount();
}
function selectDate(date) {
if (!isKey(date)) return;
calYear = int(date.slice(0, 4), calYear);
calMonth = int(date.slice(5, 7), calMonth);
loadDate(date);
renderCalendar();
}

var listCard = h('div', CARD, null, right);
var listHead = h('div', 'font-weight:700;margin-bottom:8px;',
'所有日記', listCard);
var listBox = h('div', null, null, listCard);
function renderList() {
var results = searchEntries(entries, query);
listHead.textContent = query
? '搜尋結果（' + results.length + ' 篇）'
: '所有日記（' + results.length + ' 篇）';
listBox.innerHTML = '';
if (!results.length) {
emptyNote(listBox, query
? '找不到符合「' + query + '」的日記。'
: '尚無日記，從今天開始寫第一篇吧。');
return;
}
results.slice(0, 60).forEach(function (e) {
var item = h('button',
'display:block;width:100%;text-align:left;background:none;' +
'border:none;border-top:1px solid rgba(128,128,128,.2);' +
'padding:8px 2px;cursor:pointer;color:inherit;', null, listBox);
item.type = 'button';
var top = h('div',
'display:flex;gap:7px;align-items:center;font-size:13px;',
null, item);
h('span', null, moodOf(e.mood).emoji, top);
h('strong', null, e.date, top);
h('span', 'flex:1;overflow:hidden;text-overflow:ellipsis;' +
'white-space:nowrap;', e.title || '（無標題）', top);
h('span', 'opacity:.65;font-size:11px;',
entryWordCount(e) + ' 字', top);
if (trim(e.body)) {
h('div',
'font-size:12px;opacity:.7;margin-top:2px;overflow:hidden;' +
'text-overflow:ellipsis;white-space:nowrap;',
trim(e.body).replace(/\s+/g, ' '), item);
}
if (e.tags.length) {
h('div', 'font-size:11px;opacity:.6;margin-top:2px;',
e.tags.map(function (t) { return '#' + t;}).join(' '), item);
}
item.addEventListener('click', function () {
selectDate(e.date);
editorCard.scrollIntoView({ behavior: 'smooth', block: 'start'});
});
});
if (results.length > 60) {
h('div', 'font-size:12px;opacity:.65;padding:8px 2px;',
'僅顯示最近 60 篇，請用搜尋縮小範圍。', listBox);
}
}
function updateStatus() {
var streak = writingStreak(entries, todayKey());
statusEl.textContent = '共 ' + entries.length + ' 篇 · 連續寫作 ' +
streak + ' 天 · 目前編輯 ' + selectedDate;
}

loadDate(selectedDate);
renderCalendar();
renderList();
updateStatus();
if (args && isKey(args.date)) selectDate(args.date);
}
}

/* ================================================================ */
/* exports + registration */
/* ================================================================ */

KOS.os2 = KOS.os2 || {};
KOS.os2.appsB = {
util: {
clamp: clamp, pad2: pad2, uid: uid, esc: esc, clone: clone,
dateKey: dateKey, todayKey: todayKey, parseKey: parseKey,
isKey: isKey, addDaysKey: addDaysKey, diffDays: diffDays,
weekdayMon: weekdayMon, startOfWeekKey: startOfWeekKey,
monthKey: monthKey, daysInMonth: daysInMonth,
fmtKeyZh: fmtKeyZh, relativeDueLabel: relativeDueLabel,
hashStr: hashStr, seededRand: seededRand, csvCell: csvCell
},
todo: {
STATUSES: TODO_STATUSES, STATUS_LABEL: TODO_STATUS_LABEL,
PRIORITIES: TODO_PRIORITIES, PRIORITY_LABEL: TODO_PRIORITY_LABEL,
RECURRENCES: TODO_RECURRENCES,
normalizeTask: normalizeTask, createTask: createTask,
normalizeTags: normalizeTags, normalizeSubtasks: normalizeSubtasks,
isOverdue: isOverdue, daysUntilDue: daysUntilDue,
quadrant: quadrant, subtaskProgress: subtaskProgress,
filterTasks: filterTasks, sortTasks: sortTasks,
groupByStatus: groupByStatus, groupByQuadrant: groupByQuadrant,
deriveProjects: deriveProjects, renameProject: renameProject,
deleteProject: deleteProject,
nextRecurrenceDue: nextRecurrenceDue,
spawnRecurrence: spawnRecurrence, setTaskStatus: setTaskStatus,
toggleSubtask: toggleSubtask, todoStats: todoStats,
tasksToMarkdown: tasksToMarkdown, seedTasks: seedTasks,
open: openTodo
},
pomodoro: {
PHASES: POMO_PHASES, PHASE_LABEL: POMO_PHASE_LABEL,
PRESETS: POMO_PRESETS,
normalizeSettings: normalizePomoSettings,
phaseDurationSec: phaseDurationSec,
createState: createPomoState, normalizeState: normalizePomoState,
remainingAt: remainingAt, start: pomoStart, pause: pomoPause,
reset: pomoReset, nextPhase: nextPomoPhase,
advance: pomoAdvance, tick: pomoTick, skip: pomoSkip,
formatMMSS: formatMMSS, progress: pomoProgress,
normalizeLog: normalizePomoLog, focusMinutesOn: focusMinutesOn,
focusByDay: focusByDay, streak: pomoStreak, stats: pomoStats,
heatLevel: heatLevel, heatmapData: heatmapData,
open: openPomodoro
},
habits: {
COLORS: HABIT_COLORS, ICONS: HABIT_ICONS,
normalizeHabit: normalizeHabit, createHabit: createHabit,
countOn: habitCountOn, doneOn: habitDoneOn,
checkIn: habitCheckIn, setCount: habitSetCount,
currentStreak: habitCurrentStreak,
longestStreak: habitLongestStreak, streaks: habitStreaks,
rateBetween: habitRateBetween,
weeklyProgress: habitWeeklyProgress,
monthlyRate: habitMonthlyRate,
calendarMonth: habitCalendarMonth, heatmap: habitHeatmap,
reminderDue: habitReminderDue, overview: habitsOverview,
toCSV: habitsToCSV, seedHabits: seedHabits,
open: openHabits
},
journal: {
MOODS: MOODS, WEATHERS: WEATHERS, PROMPTS: JOURNAL_PROMPTS,
normalizeEntry: normalizeEntry, normalizeEntries: normalizeEntries,
entryOn: entryOn, upsertEntry: upsertEntry, deleteEntry: deleteEntry,
wordCount: wordCount, entryWordCount: entryWordCount,
searchEntries: searchEntries, moodOf: moodOf,
moodSeries: moodSeries, moodStats: moodStats,
writingStreak: writingStreak,
longestWritingStreak: longestWritingStreak,
promptForDate: promptForDate, onThisDay: onThisDay,
tagStats: journalTagStats, calendarMonth: journalCalendarMonth,
toMarkdown: journalToMarkdown,
pinHash: pinHash, verifyPin: verifyPin, isValidPin: isValidPin,
seedJournal: seedJournal,
open: openJournal
}
};

if (typeof document!== 'undefined' && KOS.registerApp) {
KOS.registerApp({
id: 'os2-todo', name: '待辦與看板', icon: '✅', category: '生產力',
width: 920, height: 640, open: openTodo
});
KOS.registerApp({
id: 'os2-pomodoro', name: '番茄鐘', icon: '🍅', category: '生產力',
width: 880, height: 640, single: true, open: openPomodoro
});
KOS.registerApp({
id: 'os2-habits', name: '習慣追蹤', icon: '🌱', category: '生活',
width: 920, height: 640, open: openHabits
});
KOS.registerApp({
id: 'os2-journal', name: '日記', icon: '📔', category: '生活',
width: 920, height: 660, open: openJournal
});
}
})();

