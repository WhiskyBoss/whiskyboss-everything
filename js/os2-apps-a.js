/* WhiskyBoss Everything — os2-apps-a.js
   Productivity suite A: calendar, contacts, mail (local demo), notes Pro.
   Plain script, no modules, no external dependencies, zh-TW UI.
   Pure logic is exposed as KOS.os2.appsA.{calendar,contacts,mail,notes}
   and is safe to load headlessly in Node vm with a stub KOS = {}. */
var KOS = globalThis.KOS || (globalThis.KOS = {});

(function () {
  'use strict';

  /* ============================ shared helpers ============================ */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function pad2(n) { n = Math.floor(Math.abs(n)); return (n < 10 ? '0' : '') + n; }
  function isArr(v) { return Object.prototype.toString.call(v) === '[object Array]'; }
  function isDate(v) {
    return !!v && typeof v.getTime === 'function' && !isNaN(v.getTime());
  }
  function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }
  function trim(s) { return String(s == null ? '' : s).replace(/^\s+|\s+$/g, ''); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  var uidCounter = 0;
  function uid(prefix) {
    uidCounter += 1;
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' +
      uidCounter.toString(36) + '-' + Math.floor(Math.random() * 1679616).toString(36);
  }
  function hashStr(s) {
    var h = 5381, i;
    s = String(s || '');
    for (i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return Math.abs(h);
  }
  function uniq(list) {
    var seen = {}, out = [], i;
    for (i = 0; i < (list || []).length; i++) {
      var k = String(list[i]);
      if (!seen[k]) { seen[k] = true; out.push(list[i]); }
    }
    return out;
  }
  function containsCI(hay, needle) {
    if (!needle) return true;
    return String(hay == null ? '' : hay).toLowerCase()
      .indexOf(String(needle).toLowerCase()) >= 0;
  }

  /* Defensive wrappers: storage/fs/notify may be absent in tests. */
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
  function fsExists(path) {
    try { return !!(KOS.fs && KOS.fs.exists && KOS.fs.exists(path)); }
    catch (e) { return false; }
  }
  function fsWrite(path, content) {
    if (!KOS.fs || !KOS.fs.write) throw new Error('虛擬檔案系統不可用');
    return KOS.fs.write(path, content);
  }
  function ensureDir(path) {
    if (!KOS.fs || !KOS.fs.mkdir) return;
    var parts = String(path).split('/').filter(Boolean), cur = '', i;
    for (i = 0; i < parts.length; i++) {
      cur += '/' + parts[i];
      if (!fsExists(cur)) { try { KOS.fs.mkdir(cur); } catch (e) { /* race */ } }
    }
  }
  function safeFileName(name, fallback) {
    var s = trim(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .replace(/\s+/g, ' ').slice(0, 60);
    return s || fallback || 'untitled';
  }

  /* ============================ date utilities ============================ */

  var WEEKDAY_ZH = ['日', '一', '二', '三', '四', '五', '六'];
  var MONTH_ZH = ['1月', '2月', '3月', '4月', '5月', '6月',
    '7月', '8月', '9月', '10月', '11月', '12月'];

  function parseDateStr(s) {
    if (isDate(s)) return new Date(s.getTime());
    var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(s || ''));
    if (!m) return null;
    var d = new Date(+m[1], +m[2] - 1, +m[3]);
    if (d.getFullYear() !== +m[1] || d.getMonth() !== +m[2] - 1 ||
        d.getDate() !== +m[3]) return null;
    return d;
  }
  function isValidDateStr(s) { return !!parseDateStr(s); }
  function fmtDate(d) {
    if (!isDate(d)) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function todayStr(now) { return fmtDate(isDate(now) ? now : new Date()); }
  function addDays(d, n) {
    var r = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    r.setDate(r.getDate() + n);
    return r;
  }
  function addDaysStr(dateStr, n) {
    var d = parseDateStr(dateStr);
    return d ? fmtDate(addDays(d, n)) : '';
  }
  function daysInMonth(year, month0) { return new Date(year, month0 + 1, 0).getDate(); }
  /* Add months keeping the original day-of-month, clamped to month end.
     Jan 31 +1mo -> Feb 28/29, but +2mo computed from Jan 31 -> Mar 31. */
  function addMonthsClamp(d, n) {
    var total = d.getFullYear() * 12 + d.getMonth() + n;
    var y = Math.floor(total / 12), m = total - y * 12;
    var day = Math.min(d.getDate(), daysInMonth(y, m));
    return new Date(y, m, day);
  }
  function addYearsClamp(d, n) { return addMonthsClamp(d, n * 12); }
  function diffDays(a, b) { /* b - a in whole days, date-only */
    var da = parseDateStr(a), db = parseDateStr(b);
    if (!da || !db) return NaN;
    var ua = Date.UTC(da.getFullYear(), da.getMonth(), da.getDate());
    var ub = Date.UTC(db.getFullYear(), db.getMonth(), db.getDate());
    return Math.round((ub - ua) / 86400000);
  }
  function startOfWeek(d) { /* Monday-based */
    var r = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    var shift = (r.getDay() + 6) % 7;
    r.setDate(r.getDate() - shift);
    return r;
  }
  function startOfMonth(d) { return new Date(d.getFullYear(), d.getMonth(), 1); }
  function timeToMin(t) {
    var m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
    if (!m) return null;
    var hh = +m[1], mm = +m[2];
    if (hh > 23 || mm > 59) return null;
    return hh * 60 + mm;
  }
  function minToTime(min) {
    min = clamp(Math.round(min || 0), 0, 23 * 60 + 59);
    return pad2(Math.floor(min / 60)) + ':' + pad2(min % 60);
  }
  function fmtDateZh(dateStr) {
    var d = parseDateStr(dateStr);
    if (!d) return String(dateStr || '');
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() +
      '日（週' + WEEKDAY_ZH[d.getDay()] + '）';
  }
  function fmtDateShort(dateStr) {
    var d = parseDateStr(dateStr);
    if (!d) return String(dateStr || '');
    return (d.getMonth() + 1) + '/' + d.getDate() + '（' + WEEKDAY_ZH[d.getDay()] + '）';
  }
  function fmtDateTimeZh(ts) {
    var d = isDate(ts) ? ts : new Date(ts);
    if (isNaN(d.getTime())) return '';
    return fmtDate(d) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function relativeDayLabel(dateStr, now) {
    var diff = diffDays(todayStr(now), dateStr);
    if (diff === 0) return '今天';
    if (diff === 1) return '明天';
    if (diff === 2) return '後天';
    if (diff === -1) return '昨天';
    if (diff > 2 && diff <= 7) return diff + ' 天後';
    if (diff < -1 && diff >= -7) return (-diff) + ' 天前';
    return fmtDateShort(dateStr);
  }

  /* ============================ DOM helpers ============================ */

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
  var BTN_PRIMARY = BTN + 'background:#2563eb;border-color:#2563eb;color:#fff;font-weight:600;';
  var BTN_DANGER = BTN + 'background:rgba(220,38,38,.12);border-color:rgba(220,38,38,.5);color:#dc2626;';
  var INPUT = 'padding:6px 8px;border:1px solid rgba(128,128,128,.45);' +
    'border-radius:6px;background:rgba(128,128,128,.06);color:inherit;' +
    'font-size:13px;box-sizing:border-box;';
  var LABEL = 'display:block;font-size:12px;opacity:.75;margin:8px 0 3px;';
  var PANEL = 'border:1px solid rgba(128,128,128,.3);border-radius:8px;' +
    'padding:10px;background:rgba(128,128,128,.05);';
  var CHIP = 'display:inline-block;padding:1px 7px;border-radius:999px;' +
    'font-size:11px;border:1px solid rgba(128,128,128,.4);margin:1px 2px 1px 0;';

  function mkBtn(parent, text, style, onClick, title) {
    var b = h('button', style || BTN, text, parent);
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function mkInput(parent, type, value, style, placeholder) {
    var el = h('input', style || INPUT, null, parent);
    el.type = type || 'text';
    if (value != null) el.value = value;
    if (placeholder) el.placeholder = placeholder;
    return el;
  }
  function mkSelect(parent, options, value, style) {
    var el = h('select', style || INPUT, null, parent);
    options.forEach(function (o) {
      var opt = h('option', null, o.label, el);
      opt.value = o.value;
    });
    if (value != null) el.value = value;
    return el;
  }
  function mkField(parent, labelText) {
    h('label', LABEL, labelText, parent);
    return parent;
  }
  function clearEl(el) { while (el && el.firstChild) el.removeChild(el.firstChild); }
  function emptyHint(parent, text) {
    return h('div', 'padding:18px;text-align:center;opacity:.6;font-size:13px;',
      text, parent);
  }
  /* Modal sheet inside the window body; returns {box, close}. */
  function openSheet(win, titleText) {
    var overlay = h('div',
      'position:absolute;inset:0;background:rgba(0,0,0,.45);z-index:50;' +
      'display:flex;align-items:center;justify-content:center;padding:14px;' +
      'box-sizing:border-box;', null, win.body);
    var box = h('div',
      'background:var(--kos-window-bg,#1f2430);color:inherit;border-radius:10px;' +
      'border:1px solid rgba(128,128,128,.4);max-width:560px;width:100%;' +
      'max-height:92%;overflow:auto;padding:14px;box-sizing:border-box;' +
      'box-shadow:0 12px 40px rgba(0,0,0,.5);', null, overlay);
    var head = h('div', 'display:flex;align-items:center;gap:8px;margin-bottom:6px;',
      null, box);
    h('div', 'font-weight:700;font-size:15px;flex:1;', titleText, head);
    var api = { box: box, overlay: overlay };
    api.close = function () {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    };
    mkBtn(head, '✕', BTN, api.close, '關閉');
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) api.close();
    });
    return api;
  }
  function downloadText(filename, text, mime) {
    try {
      var blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
      return true;
    } catch (e) { return false; }
  }

  /* ====================================================================== */
  /* 1. CALENDAR — logic                                                    */
  /* ====================================================================== */

  var CAL_KEY = 'os2:calendarEvents';
  var CAL_CATEGORIES = ['工作', '個人', '家庭', '健康', '學習', '社交', '其他'];
  var CAL_COLORS = ['#2563eb', '#16a34a', '#dc2626', '#9333ea', '#ea580c',
    '#0891b2', '#db2777', '#65a30d', '#4f46e5', '#78716c'];
  var REPEAT_LABELS = { none: '不重複', daily: '每天', weekly: '每週',
    monthly: '每月', yearly: '每年' };
  /* Taiwan fixed-date holidays (solar calendar only; lunar festivals such
     as 春節/端午/中秋 move every year and are intentionally not listed). */
  var HOLIDAYS_TW = [
    { month: 1, day: 1, name: '元旦' },
    { month: 2, day: 28, name: '和平紀念日' },
    { month: 4, day: 4, name: '兒童節' },
    { month: 5, day: 1, name: '勞動節' },
    { month: 9, day: 28, name: '教師節' },
    { month: 10, day: 10, name: '國慶日' },
    { month: 10, day: 25, name: '光復節' },
    { month: 12, day: 25, name: '行憲紀念日' }
  ];
  function holidaysOn(dateStr) {
    var d = parseDateStr(dateStr);
    if (!d) return [];
    return HOLIDAYS_TW.filter(function (x) {
      return x.month === d.getMonth() + 1 && x.day === d.getDate();
    }).map(function (x) { return x.name; });
  }
  function holidaysInRange(rangeStart, rangeEnd) {
    var out = [], cur = parseDateStr(rangeStart), end = parseDateStr(rangeEnd);
    if (!cur || !end) return out;
    var guard = 0;
    while (cur <= end && guard < 800) {
      holidaysOn(fmtDate(cur)).forEach(function (name) {
        out.push({ date: fmtDate(cur), name: name });
      });
      cur = addDays(cur, 1); guard += 1;
    }
    return out;
  }

  function normalizeEvent(raw) {
    raw = raw || {};
    var date = isValidDateStr(raw.date) ? fmtDate(parseDateStr(raw.date))
      : todayStr();
    var start = timeToMin(raw.start) != null ? minToTime(timeToMin(raw.start)) : '09:00';
    var end = timeToMin(raw.end) != null ? minToTime(timeToMin(raw.end)) : '10:00';
    if (!raw.allDay && timeToMin(end) <= timeToMin(start)) {
      end = minToTime(Math.min(timeToMin(start) + 60, 23 * 60 + 59));
    }
    var repeat = REPEAT_LABELS[raw.repeat] ? raw.repeat : 'none';
    return {
      id: raw.id || uid('evt'),
      title: trim(raw.title) || '（無標題）',
      date: date, start: start, end: end,
      allDay: !!raw.allDay,
      category: CAL_CATEGORIES.indexOf(raw.category) >= 0 ? raw.category : '其他',
      color: /^#[0-9a-fA-F]{6}$/.test(raw.color || '') ? raw.color : CAL_COLORS[0],
      location: trim(raw.location), notes: String(raw.notes || ''),
      reminderMin: raw.reminderMin == null || raw.reminderMin === '' ? null
        : clamp(Math.round(+raw.reminderMin) || 0, 0, 60 * 24 * 7),
      repeat: repeat,
      repeatUntil: repeat !== 'none' && isValidDateStr(raw.repeatUntil)
        ? fmtDate(parseDateStr(raw.repeatUntil)) : ''
    };
  }
  function validateEvent(raw) {
    var errors = [];
    if (!trim(raw && raw.title)) errors.push('標題不可空白');
    if (!isValidDateStr(raw && raw.date)) errors.push('日期格式錯誤（需 YYYY-MM-DD）');
    if (raw && !raw.allDay) {
      if (timeToMin(raw.start) == null) errors.push('開始時間格式錯誤');
      if (timeToMin(raw.end) == null) errors.push('結束時間格式錯誤');
      if (timeToMin(raw.start) != null && timeToMin(raw.end) != null &&
          timeToMin(raw.end) <= timeToMin(raw.start)) {
        errors.push('結束時間必須晚於開始時間');
      }
    }
    if (raw && raw.repeat && raw.repeat !== 'none' && raw.repeatUntil) {
      if (!isValidDateStr(raw.repeatUntil)) errors.push('重複截止日期格式錯誤');
      else if (diffDays(raw.date, raw.repeatUntil) < 0) {
        errors.push('重複截止日期不可早於開始日期');
      }
    }
    return errors;
  }

  /* Expand recurring events into occurrences inside [rangeStart, rangeEnd]
     (inclusive date strings). Monthly/yearly occurrences are always computed
     from the original anchor date, so Jan 31 monthly -> Feb 28 -> Mar 31. */
  function expandEvents(events, rangeStart, rangeEnd) {
    var rs = parseDateStr(rangeStart), re = parseDateStr(rangeEnd);
    if (!rs || !re || re < rs) return [];
    var out = [];
    (events || []).forEach(function (raw) {
      var ev = normalizeEvent(raw);
      var anchor = parseDateStr(ev.date);
      var until = ev.repeatUntil ? parseDateStr(ev.repeatUntil) : null;
      var hardEnd = until && until < re ? until : re;
      if (ev.repeat === 'none') {
        if (anchor >= rs && anchor <= re) out.push(makeOccurrence(ev, anchor, 0));
        return;
      }
      var k = 0, guard = 0;
      /* Fast-forward daily/weekly series that started long before range. */
      if (anchor < rs && (ev.repeat === 'daily' || ev.repeat === 'weekly')) {
        var stepDays = ev.repeat === 'daily' ? 1 : 7;
        k = Math.max(0, Math.floor(diffDays(ev.date, rangeStart) / stepDays));
      } else if (anchor < rs && ev.repeat === 'monthly') {
        k = Math.max(0, (rs.getFullYear() - anchor.getFullYear()) * 12 +
          (rs.getMonth() - anchor.getMonth()) - 1);
      } else if (anchor < rs && ev.repeat === 'yearly') {
        k = Math.max(0, rs.getFullYear() - anchor.getFullYear() - 1);
      }
      while (guard < 2000) {
        guard += 1;
        var occ;
        if (ev.repeat === 'daily') occ = addDays(anchor, k);
        else if (ev.repeat === 'weekly') occ = addDays(anchor, k * 7);
        else if (ev.repeat === 'monthly') occ = addMonthsClamp(anchor, k);
        else occ = addYearsClamp(anchor, k);
        if (occ > hardEnd) break;
        if (occ >= rs) out.push(makeOccurrence(ev, occ, k));
        k += 1;
      }
    });
    out.sort(function (a, b) {
      if (a.occDate !== b.occDate) return a.occDate < b.occDate ? -1 : 1;
      if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
      return timeToMin(a.start) - timeToMin(b.start);
    });
    return out;
  }
  function makeOccurrence(ev, occDateObj, index) {
    var occ = clone(ev);
    occ.masterId = ev.id;
    occ.occDate = fmtDate(occDateObj);
    occ.occIndex = index;
    occ.isRecurring = ev.repeat !== 'none';
    return occ;
  }
  function eventsOnDate(events, dateStr) {
    return expandEvents(events, dateStr, dateStr);
  }
  function searchEvents(events, query) {
    var q = trim(query).toLowerCase();
    if (!q) return (events || []).slice();
    return (events || []).filter(function (e) {
      return containsCI(e.title, q) || containsCI(e.location, q) ||
        containsCI(e.notes, q) || containsCI(e.category, q);
    });
  }
  /* Overlapping timed occurrences on the same day. All-day events never
     conflict (they are background markers). Accepts raw events + range,
     or pre-expanded occurrences when range is omitted. */
  function findConflicts(events, rangeStart, rangeEnd) {
    var occs = rangeStart ? expandEvents(events, rangeStart, rangeEnd)
      : (events || []).map(function (e) {
          return e.occDate ? e : makeOccurrence(normalizeEvent(e),
            parseDateStr(e.date) || new Date(), 0);
        });
    var timed = occs.filter(function (o) { return !o.allDay; });
    var pairs = [], i, j;
    for (i = 0; i < timed.length; i++) {
      for (j = i + 1; j < timed.length; j++) {
        var a = timed[i], b = timed[j];
        if (a.occDate !== b.occDate) continue;
        if (a.masterId === b.masterId && a.occIndex === b.occIndex) continue;
        var overlap = Math.min(timeToMin(a.end), timeToMin(b.end)) -
          Math.max(timeToMin(a.start), timeToMin(b.start));
        if (overlap > 0) pairs.push({ a: a, b: b, date: a.occDate,
          overlapMin: overlap });
      }
    }
    return pairs;
  }
  function conflictsForCandidate(events, candidate) {
    var cand = normalizeEvent(candidate);
    var rangeEnd = cand.repeatUntil || addDaysStr(cand.date, 366);
    var others = (events || []).filter(function (e) { return e.id !== cand.id; });
    var occs = expandEvents(others.concat([cand]), cand.date, rangeEnd);
    return findConflicts(occs).filter(function (p) {
      return p.a.masterId === cand.id || p.b.masterId === cand.id;
    });
  }
  function eventDurationMin(occ) {
    if (occ.allDay) return 0;
    return Math.max(0, timeToMin(occ.end) - timeToMin(occ.start));
  }
  function calendarStats(events, anchorDateStr) {
    var anchor = parseDateStr(anchorDateStr) || new Date();
    var weekStart = startOfWeek(anchor), weekEnd = addDays(weekStart, 6);
    var occs = expandEvents(events, fmtDate(weekStart), fmtDate(weekEnd));
    var byCategory = {}, byDay = {}, totalMin = 0, allDayCount = 0;
    CAL_CATEGORIES.forEach(function (c) { byCategory[c] = 0; });
    occs.forEach(function (o) {
      var mins = eventDurationMin(o);
      byCategory[o.category] = (byCategory[o.category] || 0) + mins;
      byDay[o.occDate] = (byDay[o.occDate] || 0) + mins;
      totalMin += mins;
      if (o.allDay) allDayCount += 1;
    });
    var busiestDay = null, busiestMin = -1;
    Object.keys(byDay).forEach(function (d) {
      if (byDay[d] > busiestMin) { busiestMin = byDay[d]; busiestDay = d; }
    });
    var monthStart = startOfMonth(anchor);
    var monthEnd = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
    var monthOccs = expandEvents(events, fmtDate(monthStart), fmtDate(monthEnd));
    return {
      weekStart: fmtDate(weekStart), weekEnd: fmtDate(weekEnd),
      weekCount: occs.length, weekBusyMin: totalMin,
      weekBusyHours: Math.round(totalMin / 6) / 10,
      byCategoryMin: byCategory, byDayMin: byDay,
      busiestDay: busiestDay, busiestDayMin: Math.max(0, busiestMin),
      allDayCount: allDayCount,
      monthCount: monthOccs.length,
      conflictsThisWeek: findConflicts(occs).length
    };
  }
  /* Occurrences whose reminder fires within [now, now+withinMin], plus any
     already-due reminder for an event that has not started yet. */
  function remindersDue(events, now, withinMin) {
    now = isDate(now) ? now : new Date();
    withinMin = withinMin == null ? 60 : withinMin;
    var from = addDaysStr(todayStr(now), -1);
    var to = addDaysStr(todayStr(now), Math.ceil(withinMin / 1440) + 1);
    var occs = expandEvents(events, from, to);
    var out = [];
    occs.forEach(function (o) {
      if (o.reminderMin == null) return;
      var d = parseDateStr(o.occDate);
      var startMin = o.allDay ? 9 * 60 : timeToMin(o.start);
      var startTs = new Date(d.getFullYear(), d.getMonth(), d.getDate(),
        Math.floor(startMin / 60), startMin % 60).getTime();
      var remindTs = startTs - o.reminderMin * 60000;
      var horizon = now.getTime() + withinMin * 60000;
      if (remindTs <= horizon && startTs >= now.getTime() - 60000) {
        out.push({ event: o, startTs: startTs, remindTs: remindTs,
          minutesUntilStart: Math.round((startTs - now.getTime()) / 60000),
          due: remindTs <= now.getTime() });
      }
    });
    out.sort(function (a, b) { return a.startTs - b.startTs; });
    return out;
  }
  function nextUpcoming(events, now, limit) {
    now = isDate(now) ? now : new Date();
    var occs = expandEvents(events, todayStr(now), addDaysStr(todayStr(now), 60));
    var out = [];
    occs.forEach(function (o) {
      var d = parseDateStr(o.occDate);
      var startMin = o.allDay ? 0 : timeToMin(o.start);
      var ts = new Date(d.getFullYear(), d.getMonth(), d.getDate(),
        Math.floor(startMin / 60), startMin % 60).getTime();
      if (ts >= now.getTime() - (o.allDay ? 86400000 : 0)) {
        out.push({ event: o, startTs: ts });
      }
    });
    out.sort(function (a, b) { return a.startTs - b.startTs; });
    return out.slice(0, limit || 5);
  }

  /* ---- iCalendar (.ics) generate / parse (subset) ---- */
  function icsEscape(s) {
    return String(s == null ? '' : s).replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;').replace(/,/g, '\\,')
      .replace(/\r\n|\r|\n/g, '\\n');
  }
  function icsUnescape(s) {
    return String(s == null ? '' : s).replace(/\\n/gi, '\n')
      .replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
  }
  function icsFold(line) {
    var out = [], rest = String(line);
    while (rest.length > 73) { out.push(rest.slice(0, 73)); rest = ' ' + rest.slice(73); }
    out.push(rest);
    return out.join('\r\n');
  }
  function icsDateTime(dateStr, timeStr) {
    var d = parseDateStr(dateStr);
    if (!d) return '';
    var base = '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate());
    if (!timeStr) return base;
    return base + 'T' + timeStr.replace(':', '') + '00';
  }
  function generateICS(events, now) {
    now = isDate(now) ? now : new Date();
    var stamp = '' + now.getUTCFullYear() + pad2(now.getUTCMonth() + 1) +
      pad2(now.getUTCDate()) + 'T' + pad2(now.getUTCHours()) +
      pad2(now.getUTCMinutes()) + pad2(now.getUTCSeconds()) + 'Z';
    var lines = ['BEGIN:VCALENDAR', 'VERSION:2.0',
      'PRODID:-//WhiskyBoss Everything//os2-calendar//ZH-TW', 'CALSCALE:GREGORIAN'];
    (events || []).forEach(function (raw) {
      var ev = normalizeEvent(raw);
      lines.push('BEGIN:VEVENT');
      lines.push('UID:' + ev.id + '@kavalan-everything');
      lines.push('DTSTAMP:' + stamp);
      if (ev.allDay) {
        lines.push('DTSTART;VALUE=DATE:' + icsDateTime(ev.date));
        lines.push('DTEND;VALUE=DATE:' + icsDateTime(addDaysStr(ev.date, 1)));
      } else {
        lines.push('DTSTART:' + icsDateTime(ev.date, ev.start));
        lines.push('DTEND:' + icsDateTime(ev.date, ev.end));
      }
      lines.push('SUMMARY:' + icsEscape(ev.title));
      if (ev.location) lines.push('LOCATION:' + icsEscape(ev.location));
      if (ev.notes) lines.push('DESCRIPTION:' + icsEscape(ev.notes));
      lines.push('CATEGORIES:' + icsEscape(ev.category));
      if (ev.repeat !== 'none') {
        var freq = { daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY',
          yearly: 'YEARLY' }[ev.repeat];
        var rrule = 'RRULE:FREQ=' + freq;
        if (ev.repeatUntil) {
          rrule += ';UNTIL=' + (ev.allDay
            ? icsDateTime(ev.repeatUntil)
            : icsDateTime(ev.repeatUntil, '23:59'));
        }
        lines.push(rrule);
      }
      if (ev.reminderMin != null) {
        lines.push('BEGIN:VALARM', 'ACTION:DISPLAY',
          'TRIGGER:-PT' + ev.reminderMin + 'M',
          'DESCRIPTION:' + icsEscape(ev.title), 'END:VALARM');
      }
      lines.push('END:VEVENT');
    });
    lines.push('END:VCALENDAR');
    return lines.map(icsFold).join('\r\n') + '\r\n';
  }
  function parseICSDateValue(v) {
    var m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?)?/.exec(trim(v));
    if (!m) return null;
    return { date: m[1] + '-' + m[2] + '-' + m[3],
      time: m[4] ? m[4] + ':' + m[5] : null };
  }
  function parseICS(text) {
    var unfolded = String(text || '').replace(/\r\n[ \t]/g, '')
      .replace(/\n[ \t]/g, '');
    var lines = unfolded.split(/\r\n|\r|\n/);
    var events = [], cur = null, inAlarm = false;
    lines.forEach(function (line) {
      if (!line) return;
      var idx = line.indexOf(':');
      if (idx < 0) return;
      var namePart = line.slice(0, idx), value = line.slice(idx + 1);
      var name = namePart.split(';')[0].toUpperCase();
      if (name === 'BEGIN' && value.toUpperCase() === 'VEVENT') {
        cur = { title: '', date: '', start: '09:00', end: '10:00',
          allDay: false, location: '', notes: '', category: '其他',
          reminderMin: null, repeat: 'none', repeatUntil: '', color: CAL_COLORS[0] };
        return;
      }
      if (name === 'BEGIN' && value.toUpperCase() === 'VALARM') { inAlarm = true; return; }
      if (name === 'END' && value.toUpperCase() === 'VALARM') { inAlarm = false; return; }
      if (name === 'END' && value.toUpperCase() === 'VEVENT') {
        if (cur && cur.date) events.push(normalizeEvent(cur));
        cur = null; return;
      }
      if (!cur) return;
      if (inAlarm) {
        if (name === 'TRIGGER') {
          var tm = /-?P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/.exec(value);
          if (tm) cur.reminderMin = (+(tm[1] || 0)) * 1440 +
            (+(tm[2] || 0)) * 60 + (+(tm[3] || 0));
        }
        return;
      }
      switch (name) {
        case 'UID': cur.id = value.replace(/@kavalan-everything$/, ''); break;
        case 'SUMMARY': cur.title = icsUnescape(value); break;
        case 'LOCATION': cur.location = icsUnescape(value); break;
        case 'DESCRIPTION': cur.notes = icsUnescape(value); break;
        case 'CATEGORIES':
          var cat = icsUnescape(value.split(',')[0]);
          if (CAL_CATEGORIES.indexOf(cat) >= 0) cur.category = cat;
          break;
        case 'DTSTART': {
          var s = parseICSDateValue(value);
          if (s) {
            cur.date = s.date;
            if (s.time) cur.start = s.time; else cur.allDay = true;
          }
          break;
        }
        case 'DTEND': {
          var e = parseICSDateValue(value);
          if (e && e.time) cur.end = e.time;
          break;
        }
        case 'RRULE': {
          var parts = {};
          value.split(';').forEach(function (p) {
            var kv = p.split('='); parts[kv[0].toUpperCase()] = kv[1] || '';
          });
          var freqMap = { DAILY: 'daily', WEEKLY: 'weekly',
            MONTHLY: 'monthly', YEARLY: 'yearly' };
          if (freqMap[parts.FREQ]) cur.repeat = freqMap[parts.FREQ];
          if (parts.UNTIL) {
            var u = parseICSDateValue(parts.UNTIL);
            if (u) cur.repeatUntil = u.date;
          }
          break;
        }
      }
    });
    return events;
  }

  function seedEvents(now) {
    var t = todayStr(now);
    function mk(offset, title, start, end, cat, color, extra) {
      var e = { id: uid('evt'), title: title, date: addDaysStr(t, offset),
        start: start, end: end, allDay: false, category: cat, color: color,
        location: '', notes: '', reminderMin: 15, repeat: 'none', repeatUntil: '' };
      if (extra) Object.keys(extra).forEach(function (k) { e[k] = extra[k]; });
      return normalizeEvent(e);
    }
    return [
      mk(0, '團隊晨會', '09:30', '10:00', '工作', CAL_COLORS[0],
        { location: '會議室 A', repeat: 'weekly',
          repeatUntil: addDaysStr(t, 7 * 12), notes: '同步本週進度與阻塞事項。' }),
      mk(0, '午餐：和朋友吃牛肉麵', '12:15', '13:00', '社交', CAL_COLORS[6]),
      mk(1, '牙醫回診', '15:00', '15:40', '健康', CAL_COLORS[4],
        { location: '安和牙醫診所', reminderMin: 60 }),
      mk(2, '專案里程碑檢視', '14:00', '16:00', '工作', CAL_COLORS[0],
        { notes: '準備 demo 與風險清單。', reminderMin: 30 }),
      mk(3, '慢跑 5 公里', '06:30', '07:15', '健康', CAL_COLORS[1],
        { repeat: 'weekly', repeatUntil: addDaysStr(t, 7 * 20) }),
      mk(5, '家庭聚餐', '18:30', '20:30', '家庭', CAL_COLORS[3],
        { location: '爸媽家' }),
      mk(-2, '繳交報告', '17:00', '17:30', '學習', CAL_COLORS[8]),
      mk(7, '讀書會：《深度工作》', '19:00', '20:30', '學習', CAL_COLORS[5],
        { repeat: 'monthly', repeatUntil: addDaysStr(t, 180) }),
      normalizeEvent({ id: uid('evt'), title: '媽媽生日', date: addDaysStr(t, 10),
        allDay: true, category: '家庭', color: CAL_COLORS[6],
        reminderMin: 1440, repeat: 'yearly', notes: '記得訂蛋糕。' })
    ];
  }
  function loadEvents() {
    var stored = sGet(CAL_KEY, null);
    if (isArr(stored)) return stored.map(normalizeEvent);
    var seeded = seedEvents();
    sSet(CAL_KEY, seeded);
    return seeded;
  }
  function saveEvents(events) {
    sSet(CAL_KEY, (events || []).map(normalizeEvent));
    emit('os2:calendar:changed', { count: (events || []).length });
  }

  /* ---- Calendar UI ---- */
  function openCalendar(args, win) {
    var events = loadEvents();
    var state = {
      view: 'month',
      cursor: parseDateStr((args && args.date) || todayStr()) || new Date(),
      query: '', showHolidays: true, categoryFilter: '全部'
    };
    win.body.style.position = 'relative';
    win.body.style.display = 'flex';
    win.body.style.flexDirection = 'column';
    win.body.style.overflow = 'hidden';
    win.body.style.fontSize = '13px';

    var toolbar = h('div',
      'display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:8px;' +
      'border-bottom:1px solid rgba(128,128,128,.3);', null, win.body);
    var titleEl = h('div', 'font-weight:700;font-size:16px;min-width:170px;',
      '', toolbar);
    mkBtn(toolbar, '‹', BTN, function () { move(-1); }, '上一個');
    mkBtn(toolbar, '今天', BTN, function () {
      state.cursor = new Date(); render();
    });
    mkBtn(toolbar, '›', BTN, function () { move(1); }, '下一個');
    var viewBtns = {};
    [['month', '月'], ['week', '週'], ['day', '日'], ['agenda', '議程']]
      .forEach(function (pair) {
        viewBtns[pair[0]] = mkBtn(toolbar, pair[1], BTN, function () {
          state.view = pair[0]; render();
        });
      });
    var searchInput = mkInput(toolbar, 'search', '',
      INPUT + 'width:150px;', '搜尋行程…');
    searchInput.addEventListener('input', function () {
      state.query = searchInput.value;
      if (trim(state.query)) state.view = 'agenda';
      render();
    });
    var catSelect = mkSelect(toolbar,
      [{ value: '全部', label: '全部類別' }].concat(CAL_CATEGORIES.map(
        function (c) { return { value: c, label: c }; })),
      '全部', INPUT);
    catSelect.addEventListener('change', function () {
      state.categoryFilter = catSelect.value; render();
    });
    var holLabel = h('label',
      'display:flex;gap:4px;align-items:center;cursor:pointer;', null, toolbar);
    var holCheck = mkInput(holLabel, 'checkbox', null, 'margin:0;');
    holCheck.checked = true;
    h('span', null, '台灣假日', holLabel);
    holCheck.addEventListener('change', function () {
      state.showHolidays = holCheck.checked; render();
    });
    h('div', 'flex:1;', null, toolbar);
    mkBtn(toolbar, '＋ 新增行程', BTN_PRIMARY, function () {
      editEvent(null, fmtDate(state.cursor));
    });
    mkBtn(toolbar, '匯出 .ics', BTN, exportICS);
    mkBtn(toolbar, '匯入 .ics', BTN, importICS);
    mkBtn(toolbar, '統計', BTN, showStats);

    var main = h('div', 'flex:1;overflow:auto;padding:8px;box-sizing:border-box;',
      null, win.body);
    var statusBar = h('div',
      'padding:5px 10px;border-top:1px solid rgba(128,128,128,.3);' +
      'font-size:12px;opacity:.85;', '', win.body);

    function move(dir) {
      if (state.view === 'month') {
        state.cursor = addMonthsClamp(startOfMonth(state.cursor), dir);
      } else if (state.view === 'week') {
        state.cursor = addDays(state.cursor, dir * 7);
      } else if (state.view === 'agenda') {
        state.cursor = addDays(state.cursor, dir * 30);
      } else {
        state.cursor = addDays(state.cursor, dir);
      }
      render();
    }
    function visibleEvents() {
      var list = searchEvents(events, state.query);
      if (state.categoryFilter !== '全部') {
        list = list.filter(function (e) {
          return e.category === state.categoryFilter;
        });
      }
      return list;
    }
    function persist() { saveEvents(events); }
    function upsert(ev) {
      var found = false;
      events = events.map(function (e) {
        if (e.id === ev.id) { found = true; return ev; }
        return e;
      });
      if (!found) events.push(ev);
      persist(); render();
    }
    function removeEvent(id) {
      events = events.filter(function (e) { return e.id !== id; });
      persist(); render();
    }

    function render() {
      Object.keys(viewBtns).forEach(function (k) {
        viewBtns[k].style.background = k === state.view
          ? '#2563eb' : 'rgba(128,128,128,.12)';
        viewBtns[k].style.color = k === state.view ? '#fff' : 'inherit';
      });
      clearEl(main);
      if (state.view === 'month') renderMonth();
      else if (state.view === 'week') renderWeek();
      else if (state.view === 'day') renderDay();
      else renderAgenda();
      renderStatus();
    }
    function renderStatus() {
      var stats = calendarStats(events, fmtDate(state.cursor));
      var upcoming = nextUpcoming(events, new Date(), 1)[0];
      statusBar.textContent = '共 ' + events.length + ' 個行程（本週 ' +
        stats.weekCount + ' 次、忙碌 ' + stats.weekBusyHours + ' 小時）' +
        (stats.conflictsThisWeek
          ? '　⚠️ 本週有 ' + stats.conflictsThisWeek + ' 組時間衝突' : '') +
        (upcoming ? '　下一個：' + upcoming.event.title + '（' +
          relativeDayLabel(upcoming.event.occDate) +
          (upcoming.event.allDay ? ' 全天' : ' ' + upcoming.event.start) + '）' : '');
    }
    function eventChip(parent, occ, compact) {
      var chip = h('div',
        'background:' + occ.color + ';color:#fff;border-radius:4px;' +
        'padding:1px 5px;margin:1px 0;font-size:11px;cursor:pointer;' +
        'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
        (occ.allDay ? '全天 ' : occ.start + ' ') + occ.title +
        (occ.isRecurring ? ' ↻' : ''), parent);
      chip.title = occ.title + '\n' + fmtDateZh(occ.occDate) +
        (occ.allDay ? ' 全天' : ' ' + occ.start + '–' + occ.end) +
        (occ.location ? '\n📍 ' + occ.location : '');
      chip.addEventListener('click', function (e) {
        e.stopPropagation();
        editEvent(occ.masterId, occ.occDate);
      });
      if (!compact) chip.style.fontSize = '12px';
      return chip;
    }
    function holidayBadge(parent, dateStr) {
      if (!state.showHolidays) return;
      holidaysOn(dateStr).forEach(function (name) {
        h('div', 'font-size:10px;color:#dc2626;font-weight:600;', '🎌 ' + name,
          parent);
      });
    }

    function renderMonth() {
      var first = startOfMonth(state.cursor);
      titleEl.textContent = first.getFullYear() + ' 年 ' +
        MONTH_ZH[first.getMonth()];
      var gridStart = startOfWeek(first);
      var occs = expandEvents(visibleEvents(), fmtDate(gridStart),
        fmtDate(addDays(gridStart, 41)));
      var byDate = {};
      occs.forEach(function (o) {
        (byDate[o.occDate] = byDate[o.occDate] || []).push(o);
      });
      var head = h('div',
        'display:grid;grid-template-columns:repeat(7,1fr);gap:2px;' +
        'font-weight:600;text-align:center;padding:2px 0;', null, main);
      ['一', '二', '三', '四', '五', '六', '日'].forEach(function (d) {
        h('div', null, '週' + d, head);
      });
      var grid = h('div',
        'display:grid;grid-template-columns:repeat(7,1fr);gap:2px;', null, main);
      var today = todayStr();
      for (var i = 0; i < 42; i++) {
        (function (cellDate) {
          var ds = fmtDate(cellDate);
          var inMonth = cellDate.getMonth() === first.getMonth();
          var cell = h('div',
            'min-height:86px;border:1px solid rgba(128,128,128,.25);' +
            'border-radius:6px;padding:3px;box-sizing:border-box;cursor:pointer;' +
            'opacity:' + (inMonth ? '1' : '.45') + ';' +
            (ds === today
              ? 'outline:2px solid #2563eb;background:rgba(37,99,235,.08);' : ''),
            null, grid);
          var numRow = h('div',
            'display:flex;justify-content:space-between;align-items:center;',
            null, cell);
          h('span', 'font-weight:' + (ds === today ? '800' : '600') + ';',
            String(cellDate.getDate()), numRow);
          var addBtn = h('span', 'opacity:.4;font-size:12px;', '＋', numRow);
          addBtn.title = '在此日新增行程';
          addBtn.addEventListener('click', function (e) {
            e.stopPropagation(); editEvent(null, ds);
          });
          holidayBadge(cell, ds);
          var dayOccs = byDate[ds] || [];
          dayOccs.slice(0, 4).forEach(function (o) { eventChip(cell, o, true); });
          if (dayOccs.length > 4) {
            h('div', 'font-size:11px;opacity:.7;',
              '…還有 ' + (dayOccs.length - 4) + ' 個', cell);
          }
          cell.addEventListener('click', function () {
            state.cursor = cellDate; state.view = 'day'; render();
          });
        })(addDays(gridStart, i));
      }
      h('div', 'font-size:11px;opacity:.6;margin-top:6px;',
        '點日期看日檢視、點 ＋ 新增、點行程編輯。假日為固定日期示意，' +
        '農曆節日（春節/端午/中秋）未列入。', main);
    }

    function renderWeek() {
      var ws = startOfWeek(state.cursor), we = addDays(ws, 6);
      titleEl.textContent = fmtDateShort(fmtDate(ws)) + ' – ' +
        fmtDateShort(fmtDate(we)) + '（' + ws.getFullYear() + '）';
      var occs = expandEvents(visibleEvents(), fmtDate(ws), fmtDate(we));
      var conflicts = findConflicts(occs);
      if (conflicts.length) {
        h('div', PANEL + 'margin-bottom:8px;color:#dc2626;',
          '⚠️ 本週 ' + conflicts.length + ' 組時間衝突：' +
          conflicts.slice(0, 3).map(function (p) {
            return fmtDateShort(p.date) + '「' + p.a.title + '」與「' +
              p.b.title + '」重疊 ' + p.overlapMin + ' 分鐘';
          }).join('；'), main);
      }
      var cols = h('div',
        'display:grid;grid-template-columns:repeat(7,minmax(120px,1fr));' +
        'gap:4px;overflow-x:auto;', null, main);
      for (var i = 0; i < 7; i++) {
        (function (d) {
          var ds = fmtDate(d);
          var col = h('div',
            'border:1px solid rgba(128,128,128,.25);border-radius:6px;' +
            'padding:5px;min-height:220px;box-sizing:border-box;' +
            (ds === todayStr() ? 'background:rgba(37,99,235,.08);' : ''),
            null, cols);
          var headRow = h('div',
            'display:flex;justify-content:space-between;font-weight:700;' +
            'margin-bottom:4px;cursor:pointer;', null, col);
          h('span', null, '週' + WEEKDAY_ZH[d.getDay()] + ' ' +
            (d.getMonth() + 1) + '/' + d.getDate(), headRow);
          h('span', 'opacity:.4;', '＋', headRow)
            .addEventListener('click', function (e) {
              e.stopPropagation(); editEvent(null, ds);
            });
          headRow.addEventListener('click', function () {
            state.cursor = d; state.view = 'day'; render();
          });
          holidayBadge(col, ds);
          var dayOccs = occs.filter(function (o) { return o.occDate === ds; });
          if (!dayOccs.length) {
            h('div', 'opacity:.45;font-size:12px;', '（無行程）', col);
          }
          dayOccs.forEach(function (o) {
            var box = h('div',
              'border-left:4px solid ' + o.color + ';padding:3px 6px;' +
              'margin:3px 0;background:rgba(128,128,128,.08);' +
              'border-radius:0 5px 5px 0;cursor:pointer;', null, col);
            h('div', 'font-weight:600;font-size:12px;',
              o.title + (o.isRecurring ? ' ↻' : ''), box);
            h('div', 'font-size:11px;opacity:.75;',
              o.allDay ? '全天' : o.start + '–' + o.end, box);
            if (o.location) {
              h('div', 'font-size:11px;opacity:.75;', '📍 ' + o.location, box);
            }
            box.addEventListener('click', function () {
              editEvent(o.masterId, o.occDate);
            });
          });
          var busy = dayOccs.reduce(function (s, o) {
            return s + eventDurationMin(o);
          }, 0);
          if (busy) {
            h('div', 'font-size:11px;opacity:.6;margin-top:4px;',
              '忙碌 ' + (Math.round(busy / 6) / 10) + ' 小時', col);
          }
        })(addDays(ws, i));
      }
    }

    function renderDay() {
      var ds = fmtDate(state.cursor);
      titleEl.textContent = fmtDateZh(ds);
      holidayBadge(main, ds);
      var occs = eventsOnDate(visibleEvents(), ds);
      var allDay = occs.filter(function (o) { return o.allDay; });
      var timed = occs.filter(function (o) { return !o.allDay; });
      if (allDay.length) {
        var adRow = h('div', PANEL + 'margin-bottom:8px;', null, main);
        h('div', 'font-weight:700;margin-bottom:4px;', '全天行程', adRow);
        allDay.forEach(function (o) { eventChip(adRow, o, false); });
      }
      var conflicts = findConflicts(occs);
      if (conflicts.length) {
        h('div', PANEL + 'margin-bottom:8px;color:#dc2626;',
          '⚠️ 今日衝突：' + conflicts.map(function (p) {
            return '「' + p.a.title + '」×「' + p.b.title + '」重疊 ' +
              p.overlapMin + ' 分鐘';
          }).join('；'), main);
      }
      if (!timed.length) emptyHint(main, '這天沒有定時行程，點下方時段即可新增。');
      for (var hour = 0; hour < 24; hour++) {
        (function (hr) {
          var row = h('div',
            'display:flex;gap:8px;border-top:1px solid rgba(128,128,128,.18);' +
            'min-height:34px;padding:2px 0;', null, main);
          h('div', 'width:48px;text-align:right;opacity:.6;font-size:12px;' +
            'padding-top:2px;', pad2(hr) + ':00', row);
          var slot = h('div', 'flex:1;cursor:pointer;', null, row);
          slot.title = '點此在 ' + pad2(hr) + ':00 新增行程';
          slot.addEventListener('click', function (e) {
            if (e.target === slot) {
              editEvent(null, ds, pad2(hr) + ':00', pad2(Math.min(hr + 1, 23)) + ':00');
            }
          });
          timed.filter(function (o) {
            return Math.floor(timeToMin(o.start) / 60) === hr;
          }).forEach(function (o) {
            var box = h('div',
              'background:' + o.color + ';color:#fff;border-radius:5px;' +
              'padding:4px 8px;margin:2px 0;cursor:pointer;', null, slot);
            h('div', 'font-weight:600;',
              o.start + '–' + o.end + '　' + o.title +
              (o.isRecurring ? ' ↻' : ''), box);
            if (o.location || o.notes) {
              h('div', 'font-size:12px;opacity:.9;',
                [o.location ? '📍 ' + o.location : '', o.notes]
                  .filter(Boolean).join('　'), box);
            }
            box.addEventListener('click', function (e) {
              e.stopPropagation(); editEvent(o.masterId, o.occDate);
            });
          });
        })(hour);
      }
    }

    function renderAgenda() {
      var from = trim(state.query) ? addDaysStr(todayStr(), -90)
        : fmtDate(state.cursor);
      var to = addDaysStr(from, trim(state.query) ? 455 : 60);
      titleEl.textContent = trim(state.query)
        ? '搜尋結果：「' + state.query + '」'
        : '議程（' + fmtDateShort(from) + ' 起 60 天）';
      var occs = expandEvents(visibleEvents(), from, to);
      if (!occs.length) {
        emptyHint(main, '這段期間沒有行程。');
        return;
      }
      var lastDate = '';
      occs.slice(0, 300).forEach(function (o) {
        if (o.occDate !== lastDate) {
          lastDate = o.occDate;
          var dh = h('div',
            'font-weight:700;margin:12px 0 4px;display:flex;gap:8px;' +
            'align-items:center;', null, main);
          h('span', null, fmtDateZh(o.occDate) +
            '（' + relativeDayLabel(o.occDate) + '）', dh);
          if (state.showHolidays) {
            holidaysOn(o.occDate).forEach(function (n) {
              h('span', 'color:#dc2626;font-size:12px;', '🎌 ' + n, dh);
            });
          }
        }
        var row = h('div',
          'display:flex;gap:10px;align-items:center;padding:6px 8px;' +
          'border:1px solid rgba(128,128,128,.22);border-radius:6px;' +
          'margin:3px 0;cursor:pointer;', null, main);
        h('span', 'width:12px;height:12px;border-radius:3px;flex:none;' +
          'background:' + o.color + ';', null, row);
        h('span', 'width:110px;flex:none;opacity:.8;',
          o.allDay ? '全天' : o.start + '–' + o.end, row);
        var mid = h('div', 'flex:1;min-width:0;', null, row);
        h('div', 'font-weight:600;', o.title + (o.isRecurring ? ' ↻' : ''), mid);
        if (o.location || o.notes) {
          h('div', 'font-size:12px;opacity:.7;overflow:hidden;' +
            'text-overflow:ellipsis;white-space:nowrap;',
            [o.location, o.notes].filter(Boolean).join('　'), mid);
        }
        h('span', CHIP, o.category, row);
        row.addEventListener('click', function () {
          editEvent(o.masterId, o.occDate);
        });
      });
      if (occs.length > 300) {
        h('div', 'opacity:.6;font-size:12px;margin-top:6px;',
          '僅顯示前 300 筆，共 ' + occs.length + ' 筆。', main);
      }
    }

    function editEvent(id, presetDate, presetStart, presetEnd) {
      var existing = id ? events.filter(function (e) { return e.id === id; })[0]
        : null;
      var draft = existing ? clone(existing) : normalizeEvent({
        title: '', date: presetDate || todayStr(),
        start: presetStart || '09:00', end: presetEnd || '10:00'
      });
      if (!existing) draft.title = '';
      var sheet = openSheet(win, existing ? '編輯行程' : '新增行程');
      var box = sheet.box;
      if (existing && existing.repeat !== 'none') {
        h('div', PANEL + 'margin-bottom:6px;font-size:12px;',
          '↻ 這是重複行程（' + REPEAT_LABELS[existing.repeat] +
          '），編輯或刪除將套用到整個系列。', box);
      }
      mkField(box, '標題 *');
      var titleIn = mkInput(box, 'text', draft.title, INPUT + 'width:100%;',
        '例如：產品會議');
      var row1 = h('div', 'display:flex;gap:8px;', null, box);
      var c1 = h('div', 'flex:1;', null, row1);
      mkField(c1, '日期 *');
      var dateIn = mkInput(c1, 'date', draft.date, INPUT + 'width:100%;');
      var c2 = h('div', 'flex:1;', null, row1);
      mkField(c2, '類別');
      var catIn = mkSelect(c2, CAL_CATEGORIES.map(function (c) {
        return { value: c, label: c };
      }), draft.category, INPUT + 'width:100%;');
      var allDayLabel = h('label',
        'display:flex;gap:6px;align-items:center;margin-top:10px;cursor:pointer;',
        null, box);
      var allDayIn = mkInput(allDayLabel, 'checkbox', null, 'margin:0;');
      allDayIn.checked = draft.allDay;
      h('span', null, '全天行程', allDayLabel);
      var row2 = h('div', 'display:flex;gap:8px;', null, box);
      var c3 = h('div', 'flex:1;', null, row2);
      mkField(c3, '開始時間');
      var startIn = mkInput(c3, 'time', draft.start, INPUT + 'width:100%;');
      var c4 = h('div', 'flex:1;', null, row2);
      mkField(c4, '結束時間');
      var endIn = mkInput(c4, 'time', draft.end, INPUT + 'width:100%;');
      function syncAllDay() {
        startIn.disabled = endIn.disabled = allDayIn.checked;
        startIn.style.opacity = endIn.style.opacity = allDayIn.checked ? '.4' : '1';
      }
      allDayIn.addEventListener('change', syncAllDay); syncAllDay();
      var row3 = h('div', 'display:flex;gap:8px;', null, box);
      var c5 = h('div', 'flex:1;', null, row3);
      mkField(c5, '重複');
      var repeatIn = mkSelect(c5, Object.keys(REPEAT_LABELS).map(function (k) {
        return { value: k, label: REPEAT_LABELS[k] };
      }), draft.repeat, INPUT + 'width:100%;');
      var c6 = h('div', 'flex:1;', null, row3);
      mkField(c6, '重複截止日（可空）');
      var untilIn = mkInput(c6, 'date', draft.repeatUntil, INPUT + 'width:100%;');
      var c7 = h('div', 'flex:1;', null, row3);
      mkField(c7, '提醒');
      var remindIn = mkSelect(c7, [
        { value: '', label: '不提醒' }, { value: '0', label: '準時' },
        { value: '5', label: '5 分鐘前' }, { value: '15', label: '15 分鐘前' },
        { value: '30', label: '30 分鐘前' }, { value: '60', label: '1 小時前' },
        { value: '1440', label: '1 天前' }
      ], draft.reminderMin == null ? '' : String(draft.reminderMin),
        INPUT + 'width:100%;');
      mkField(box, '地點');
      var locIn = mkInput(box, 'text', draft.location, INPUT + 'width:100%;',
        '例如：台北 101 / 線上會議');
      mkField(box, '顏色');
      var colorRow = h('div', 'display:flex;gap:6px;flex-wrap:wrap;', null, box);
      var chosenColor = draft.color;
      CAL_COLORS.forEach(function (c) {
        var sw = h('button',
          'width:26px;height:26px;border-radius:50%;cursor:pointer;' +
          'background:' + c + ';border:3px solid ' +
          (c === chosenColor ? '#fff' : 'transparent') + ';' +
          'box-shadow:0 0 0 1px rgba(128,128,128,.6);', null, colorRow);
        sw.title = c;
        sw.addEventListener('click', function () {
          chosenColor = c;
          Array.prototype.forEach.call(colorRow.children, function (el, i) {
            el.style.borderColor = CAL_COLORS[i] === c ? '#fff' : 'transparent';
          });
        });
      });
      mkField(box, '備註');
      var notesIn = h('textarea', INPUT + 'width:100%;min-height:64px;resize:vertical;',
        null, box);
      notesIn.value = draft.notes;
      var warnEl = h('div', 'color:#dc2626;font-size:12px;margin-top:8px;' +
        'white-space:pre-line;', '', box);
      function collect() {
        return {
          id: draft.id, title: titleIn.value, date: dateIn.value,
          start: startIn.value, end: endIn.value, allDay: allDayIn.checked,
          category: catIn.value, color: chosenColor, location: locIn.value,
          notes: notesIn.value,
          reminderMin: remindIn.value === '' ? null : +remindIn.value,
          repeat: repeatIn.value, repeatUntil: untilIn.value
        };
      }
      function checkConflicts() {
        var cand = collect();
        if (validateEvent(cand).length || cand.allDay) { warnEl.textContent = ''; return; }
        var conf = conflictsForCandidate(events, cand);
        warnEl.textContent = conf.length
          ? '⚠️ 與既有行程衝突（' + conf.length + ' 組）：' +
            conf.slice(0, 3).map(function (p) {
              var other = p.a.masterId === cand.id ? p.b : p.a;
              return fmtDateShort(other.occDate) + '「' + other.title + '」';
            }).join('、')
          : '';
      }
      [titleIn, dateIn, startIn, endIn, repeatIn, untilIn].forEach(function (el) {
        el.addEventListener('change', checkConflicts);
        el.addEventListener('input', checkConflicts);
      });
      allDayIn.addEventListener('change', checkConflicts);
      checkConflicts();
      var btnRow = h('div',
        'display:flex;gap:8px;margin-top:14px;justify-content:flex-end;', null, box);
      if (existing) {
        mkBtn(btnRow, '刪除', BTN_DANGER, function () {
          removeEvent(existing.id);
          notify('行事曆', '已刪除「' + existing.title + '」', '📅');
          sheet.close();
        });
        h('div', 'flex:1;', null, btnRow);
      }
      mkBtn(btnRow, '取消', BTN, sheet.close);
      mkBtn(btnRow, existing ? '儲存' : '新增', BTN_PRIMARY, function () {
        var cand = collect();
        var errors = validateEvent(cand);
        if (errors.length) { warnEl.textContent = errors.join('\n'); return; }
        upsert(normalizeEvent(cand));
        notify('行事曆', '已儲存「' + trim(cand.title) + '」', '📅');
        sheet.close();
      });
      setTimeout(function () { titleIn.focus(); }, 30);
    }

    function exportICS() {
      var text = generateICS(events);
      var path = '/home/user/Documents/calendar.ics';
      var saved = false;
      try { ensureDir('/home/user/Documents'); fsWrite(path, text); saved = true; }
      catch (e) { /* fall through to download */ }
      downloadText('calendar.ics', text, 'text/calendar;charset=utf-8');
      notify('行事曆', '已匯出 ' + events.length + ' 個行程' +
        (saved ? '至 ' + path + ' 並下載 .ics' : '（下載 .ics）'), '📅');
    }
    function importICS() {
      var sheet = openSheet(win, '匯入 .ics');
      h('div', 'font-size:12px;opacity:.8;margin-bottom:6px;',
        '貼上 iCalendar 內容（支援 VEVENT、RRULE、VALARM 子集），' +
        '匯入的行程會加入現有行事曆（同 ID 覆蓋）。', sheet.box);
      var ta = h('textarea', INPUT + 'width:100%;min-height:180px;' +
        'font-family:monospace;font-size:12px;', null, sheet.box);
      ta.placeholder = 'BEGIN:VCALENDAR\nBEGIN:VEVENT\n…';
      var msg = h('div', 'font-size:12px;margin-top:6px;', '', sheet.box);
      var row = h('div', 'display:flex;gap:8px;justify-content:flex-end;' +
        'margin-top:10px;', null, sheet.box);
      mkBtn(row, '取消', BTN, sheet.close);
      mkBtn(row, '匯入', BTN_PRIMARY, function () {
        var parsed = parseICS(ta.value);
        if (!parsed.length) {
          msg.textContent = '⚠️ 解析不到任何 VEVENT，請檢查格式。';
          msg.style.color = '#dc2626';
          return;
        }
        parsed.forEach(function (ev) {
          var idx = -1;
          events.forEach(function (e, i) { if (e.id === ev.id) idx = i; });
          if (idx >= 0) events[idx] = ev; else events.push(ev);
        });
        persist(); render();
        notify('行事曆', '已匯入 ' + parsed.length + ' 個行程', '📅');
        sheet.close();
      });
    }
    function showStats() {
      var stats = calendarStats(events, fmtDate(state.cursor));
      var sheet = openSheet(win, '行事曆統計');
      var box = sheet.box;
      h('div', 'font-size:13px;line-height:1.7;',
        '本週（' + fmtDateShort(stats.weekStart) + ' – ' +
        fmtDateShort(stats.weekEnd) + '）：' + stats.weekCount + ' 次行程、' +
        '忙碌 ' + stats.weekBusyHours + ' 小時、全天 ' + stats.allDayCount +
        ' 個、衝突 ' + stats.conflictsThisWeek + ' 組。', box);
      h('div', 'font-size:13px;line-height:1.7;',
        '本月共 ' + stats.monthCount + ' 次行程' +
        (stats.busiestDay ? '；本週最忙：' + fmtDateZh(stats.busiestDay) +
          '（' + (Math.round(stats.busiestDayMin / 6) / 10) + ' 小時）' : '') +
        '。', box);
      h('div', 'font-weight:700;margin:10px 0 4px;', '本週忙碌時數（依類別）', box);
      var maxMin = Math.max.apply(null, CAL_CATEGORIES.map(function (c) {
        return stats.byCategoryMin[c] || 0;
      }).concat([1]));
      CAL_CATEGORIES.forEach(function (c) {
        var mins = stats.byCategoryMin[c] || 0;
        var row = h('div', 'display:flex;gap:8px;align-items:center;margin:3px 0;',
          null, box);
        h('span', 'width:44px;', c, row);
        var barWrap = h('div', 'flex:1;background:rgba(128,128,128,.18);' +
          'border-radius:4px;height:14px;overflow:hidden;', null, row);
        h('div', 'height:100%;background:#2563eb;width:' +
          Math.round(mins / maxMin * 100) + '%;', null, barWrap);
        h('span', 'width:74px;text-align:right;opacity:.8;',
          (Math.round(mins / 6) / 10) + ' 小時', row);
      });
      var due = remindersDue(events, new Date(), 24 * 60);
      h('div', 'font-weight:700;margin:12px 0 4px;', '未來 24 小時提醒', box);
      if (!due.length) h('div', 'opacity:.65;font-size:13px;', '（無）', box);
      due.forEach(function (r) {
        h('div', 'font-size:13px;padding:2px 0;',
          '⏰ ' + r.event.title + ' — ' + relativeDayLabel(r.event.occDate) +
          (r.event.allDay ? ' 全天' : ' ' + r.event.start) +
          '（' + (r.minutesUntilStart >= 0
            ? r.minutesUntilStart + ' 分鐘後開始' : '已開始') + '）', box);
      });
    }

    /* Reminder polling while the window is open. */
    var notifiedKeys = {};
    function checkReminders() {
      remindersDue(events, new Date(), 0).forEach(function (r) {
        if (!r.due) return;
        var key = r.event.masterId + '@' + r.event.occDate + '@' + r.remindTs;
        if (notifiedKeys[key]) return;
        notifiedKeys[key] = true;
        notify('⏰ 行程提醒：' + r.event.title,
          (r.event.allDay ? '今天全天' : r.event.start + ' 開始') +
          (r.event.location ? '，地點：' + r.event.location : ''), '📅');
      });
    }
    checkReminders();
    var timer = setInterval(checkReminders, 60000);
    if (win.onClose) win.onClose(function () { clearInterval(timer); });

    render();
  }

  /* ====================================================================== */
  /* 2. CONTACTS — logic                                                    */
  /* ====================================================================== */

  var CONTACTS_KEY = 'os2:contacts';
  var GROUPS_KEY = 'os2:contactGroups';
  var AVATAR_COLORS = ['#2563eb', '#16a34a', '#dc2626', '#9333ea', '#ea580c',
    '#0891b2', '#db2777', '#65a30d', '#4f46e5', '#b45309'];

  function avatarColorFor(name) {
    return AVATAR_COLORS[hashStr(name || '?') % AVATAR_COLORS.length];
  }
  function normalizeContact(raw) {
    raw = raw || {};
    var tags = isArr(raw.tags) ? raw.tags
      : String(raw.tags || '').split(/[,，、]/);
    tags = uniq(tags.map(trim).filter(Boolean));
    return {
      id: raw.id || uid('contact'),
      name: trim(raw.name) || '（未命名）',
      phone: trim(raw.phone), email: trim(raw.email).toLowerCase(),
      company: trim(raw.company), title: trim(raw.title),
      birthday: isValidDateStr(raw.birthday)
        ? fmtDate(parseDateStr(raw.birthday)) : '',
      tags: tags, notes: String(raw.notes || ''),
      favorite: !!raw.favorite,
      avatarColor: /^#[0-9a-fA-F]{6}$/.test(raw.avatarColor || '')
        ? raw.avatarColor : avatarColorFor(raw.name),
      createdAt: raw.createdAt || Date.now(),
      updatedAt: raw.updatedAt || Date.now()
    };
  }
  function validateEmail(email) {
    if (!trim(email)) return true; /* optional field */
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trim(email));
  }
  /* Taiwan numbers: mobile 09xx-xxx-xxx, landline 0x(x)-xxxx-xxxx,
     +886 prefix accepted and normalized to leading 0. */
  function normalizePhoneTW(phone) {
    var p = String(phone || '').replace(/[\s\-()]/g, '');
    if (p.indexOf('+886') === 0) p = '0' + p.slice(4);
    else if (p.indexOf('886') === 0 && p.length >= 11) p = '0' + p.slice(3);
    return p;
  }
  function validatePhoneTW(phone) {
    if (!trim(phone)) return true; /* optional field */
    var p = normalizePhoneTW(phone);
    if (/^09\d{8}$/.test(p)) return true;            /* mobile */
    if (/^0[2-8]\d{7,8}$/.test(p)) return true;      /* landline */
    if (/^0800\d{6}$/.test(p)) return true;          /* toll-free */
    return false;
  }
  function phoneKindTW(phone) {
    var p = normalizePhoneTW(phone);
    if (/^09\d{8}$/.test(p)) return '手機';
    if (/^0800/.test(p)) return '免付費';
    if (/^0[2-8]/.test(p)) return '市話';
    return '其他';
  }
  function formatPhoneTW(phone) {
    var p = normalizePhoneTW(phone);
    if (/^09\d{8}$/.test(p)) {
      return p.slice(0, 4) + '-' + p.slice(4, 7) + '-' + p.slice(7);
    }
    if (/^02\d{8}$/.test(p)) {
      return '(02) ' + p.slice(2, 6) + '-' + p.slice(6);
    }
    return String(phone || '');
  }
  function validateContact(raw) {
    var errors = [];
    if (!trim(raw && raw.name)) errors.push('姓名不可空白');
    if (raw && raw.email && !validateEmail(raw.email)) {
      errors.push('Email 格式錯誤');
    }
    if (raw && raw.phone && !validatePhoneTW(raw.phone)) {
      errors.push('電話格式錯誤（台灣手機 09xx-xxx-xxx 或市話）');
    }
    if (raw && raw.birthday && !isValidDateStr(raw.birthday)) {
      errors.push('生日格式錯誤（需 YYYY-MM-DD）');
    }
    return errors;
  }
  function searchContacts(contacts, query) {
    var q = trim(query).toLowerCase();
    if (!q) return (contacts || []).slice();
    var qDigits = q.replace(/\D/g, '');
    return (contacts || []).filter(function (c) {
      if (containsCI(c.name, q) || containsCI(c.email, q) ||
          containsCI(c.company, q) || containsCI(c.title, q) ||
          containsCI(c.notes, q)) return true;
      if ((c.tags || []).some(function (t) { return containsCI(t, q); })) {
        return true;
      }
      if (qDigits && normalizePhoneTW(c.phone).indexOf(qDigits) >= 0) return true;
      return false;
    });
  }
  function filterContacts(contacts, opts) {
    opts = opts || {};
    var list = searchContacts(contacts, opts.query || '');
    if (opts.tag) {
      list = list.filter(function (c) {
        return (c.tags || []).indexOf(opts.tag) >= 0;
      });
    }
    if (opts.favoriteOnly) list = list.filter(function (c) { return c.favorite; });
    if (opts.groupMembers) {
      var memberSet = {};
      opts.groupMembers.forEach(function (id) { memberSet[id] = true; });
      list = list.filter(function (c) { return memberSet[c.id]; });
    }
    return sortContacts(list, opts.sort || 'name');
  }
  function sortContacts(contacts, mode) {
    var list = (contacts || []).slice();
    function byName(a, b) {
      /* char-code order (roughly 注音/筆畫-agnostic but stable for zh names) */
      var an = a.name, bn = b.name, i = 0;
      while (i < an.length && i < bn.length) {
        var d = an.charCodeAt(i) - bn.charCodeAt(i);
        if (d) return d;
        i += 1;
      }
      return an.length - bn.length;
    }
    list.sort(function (a, b) {
      if (mode === 'favorite') {
        if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
        return byName(a, b);
      }
      if (mode === 'company') {
        var d = String(a.company || '￿').localeCompare(String(b.company || '￿'));
        return d || byName(a, b);
      }
      if (mode === 'recent') return (b.updatedAt || 0) - (a.updatedAt || 0);
      if (mode === 'birthday') {
        var ba = nextBirthday(a.birthday), bb = nextBirthday(b.birthday);
        var da = ba ? ba.daysUntil : 9999, db = bb ? bb.daysUntil : 9999;
        return da - db || byName(a, b);
      }
      return byName(a, b);
    });
    return list;
  }
  function allContactTags(contacts) {
    var counts = {};
    (contacts || []).forEach(function (c) {
      (c.tags || []).forEach(function (t) { counts[t] = (counts[t] || 0) + 1; });
    });
    return Object.keys(counts).sort().map(function (t) {
      return { tag: t, count: counts[t] };
    });
  }
  /* Next birthday occurrence; Feb 29 birthdays observed on Feb 28 in
     non-leap years. Returns {date, daysUntil, ageTurning} or null. */
  function nextBirthday(birthday, today) {
    var b = parseDateStr(birthday);
    if (!b) return null;
    var t = parseDateStr(todayStr(isDate(today) ? today
      : (today ? parseDateStr(today) : new Date())));
    if (!t) t = new Date();
    function occurrenceIn(year) {
      var day = Math.min(b.getDate(), daysInMonth(year, b.getMonth()));
      return new Date(year, b.getMonth(), day);
    }
    var occ = occurrenceIn(t.getFullYear());
    if (diffDays(fmtDate(t), fmtDate(occ)) < 0) occ = occurrenceIn(t.getFullYear() + 1);
    return {
      date: fmtDate(occ),
      daysUntil: diffDays(fmtDate(t), fmtDate(occ)),
      ageTurning: occ.getFullYear() - b.getFullYear()
    };
  }
  function upcomingBirthdays(contacts, withinDays, today) {
    withinDays = withinDays == null ? 30 : withinDays;
    var out = [];
    (contacts || []).forEach(function (c) {
      var nb = nextBirthday(c.birthday, today);
      if (nb && nb.daysUntil <= withinDays) {
        out.push({ contact: c, date: nb.date, daysUntil: nb.daysUntil,
          ageTurning: nb.ageTurning });
      }
    });
    out.sort(function (a, b) { return a.daysUntil - b.daysUntil; });
    return out;
  }
  /* Duplicate groups: contacts sharing a normalized phone or email. */
  function findDuplicates(contacts) {
    var byPhone = {}, byEmail = {};
    (contacts || []).forEach(function (c) {
      var p = normalizePhoneTW(c.phone);
      if (p) (byPhone[p] = byPhone[p] || []).push(c);
      var e = trim(c.email).toLowerCase();
      if (e) (byEmail[e] = byEmail[e] || []).push(c);
    });
    var groups = [], seenPairs = {};
    function addGroups(map, reason) {
      Object.keys(map).forEach(function (key) {
        var list = map[key];
        if (list.length < 2) return;
        var sig = list.map(function (c) { return c.id; }).sort().join('|');
        if (seenPairs[sig]) return;
        seenPairs[sig] = true;
        groups.push({ reason: reason, key: key, contacts: list.slice() });
      });
    }
    addGroups(byPhone, '相同電話');
    addGroups(byEmail, '相同 Email');
    return groups;
  }
  /* Merge b into a: keep a's non-empty fields, fill gaps from b,
     union tags, favorite if either is. Returns a new contact. */
  function mergeContacts(a, b) {
    var out = normalizeContact(clone(a));
    var other = normalizeContact(clone(b));
    ['phone', 'email', 'company', 'title', 'birthday'].forEach(function (f) {
      if (!out[f] && other[f]) out[f] = other[f];
    });
    if (other.notes && out.notes.indexOf(other.notes) < 0) {
      out.notes = out.notes ? out.notes + '\n' + other.notes : other.notes;
    }
    out.tags = uniq(out.tags.concat(other.tags));
    out.favorite = out.favorite || other.favorite;
    out.createdAt = Math.min(out.createdAt || Date.now(),
      other.createdAt || Date.now());
    out.updatedAt = Date.now();
    return out;
  }
  /* ---- groups (pure list ops) ---- */
  function normalizeGroup(raw) {
    raw = raw || {};
    return { id: raw.id || uid('group'), name: trim(raw.name) || '未命名群組',
      members: uniq(isArr(raw.members) ? raw.members : []) };
  }
  function addGroup(groups, name) {
    var g = normalizeGroup({ name: name });
    return { groups: (groups || []).concat([g]), group: g };
  }
  function removeGroup(groups, id) {
    return (groups || []).filter(function (g) { return g.id !== id; });
  }
  function setGroupMember(groups, groupId, contactId, isMember) {
    return (groups || []).map(function (g) {
      if (g.id !== groupId) return g;
      var members = g.members.filter(function (id) { return id !== contactId; });
      if (isMember) members.push(contactId);
      return normalizeGroup({ id: g.id, name: g.name, members: members });
    });
  }
  function pruneGroups(groups, contacts) {
    var alive = {};
    (contacts || []).forEach(function (c) { alive[c.id] = true; });
    return (groups || []).map(function (g) {
      return normalizeGroup({ id: g.id, name: g.name,
        members: g.members.filter(function (id) { return alive[id]; }) });
    });
  }
  function contactStats(contacts, groups) {
    var byTag = {}, companies = {}, favorites = 0, withBirthday = 0;
    (contacts || []).forEach(function (c) {
      if (c.favorite) favorites += 1;
      if (c.birthday) withBirthday += 1;
      if (c.company) companies[c.company] = true;
      (c.tags || []).forEach(function (t) { byTag[t] = (byTag[t] || 0) + 1; });
    });
    return { total: (contacts || []).length, favorites: favorites,
      withBirthday: withBirthday, companyCount: Object.keys(companies).length,
      tagCounts: byTag, groupCount: (groups || []).length,
      duplicateGroups: findDuplicates(contacts).length };
  }

  /* ---- vCard 3.0 generate / parse ---- */
  function vcardEscape(s) {
    return String(s == null ? '' : s).replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;').replace(/,/g, '\\,')
      .replace(/\r\n|\r|\n/g, '\\n');
  }
  function contactToVCard(c) {
    c = normalizeContact(c);
    var lines = ['BEGIN:VCARD', 'VERSION:3.0',
      'UID:' + c.id + '@kavalan-everything',
      'FN:' + vcardEscape(c.name),
      'N:' + vcardEscape(c.name) + ';;;;'];
    if (c.phone) {
      lines.push('TEL;TYPE=' + (phoneKindTW(c.phone) === '手機' ? 'CELL' : 'WORK') +
        ':' + vcardEscape(c.phone));
    }
    if (c.email) lines.push('EMAIL;TYPE=INTERNET:' + vcardEscape(c.email));
    if (c.company) lines.push('ORG:' + vcardEscape(c.company));
    if (c.title) lines.push('TITLE:' + vcardEscape(c.title));
    if (c.birthday) lines.push('BDAY:' + c.birthday.replace(/-/g, ''));
    if (c.tags.length) {
      lines.push('CATEGORIES:' + c.tags.map(vcardEscape).join(','));
    }
    if (c.notes) lines.push('NOTE:' + vcardEscape(c.notes));
    lines.push('END:VCARD');
    return lines.join('\r\n');
  }
  function contactsToVCard(contacts) {
    return (contacts || []).map(contactToVCard).join('\r\n') + '\r\n';
  }
  function parseVCards(text) {
    var unfolded = String(text || '').replace(/\r\n[ \t]/g, '')
      .replace(/\n[ \t]/g, '');
    var lines = unfolded.split(/\r\n|\r|\n/);
    var out = [], cur = null;
    lines.forEach(function (line) {
      if (!line) return;
      var idx = line.indexOf(':');
      if (idx < 0) return;
      var name = line.slice(0, idx).split(';')[0].toUpperCase();
      var value = line.slice(idx + 1);
      if (name === 'BEGIN' && value.toUpperCase() === 'VCARD') {
        cur = { name: '', phone: '', email: '', company: '', title: '',
          birthday: '', tags: [], notes: '', favorite: false };
        return;
      }
      if (name === 'END' && value.toUpperCase() === 'VCARD') {
        if (cur && trim(cur.name)) out.push(normalizeContact(cur));
        cur = null; return;
      }
      if (!cur) return;
      var v = icsUnescape(value);
      switch (name) {
        case 'UID': cur.id = value.replace(/@kavalan-everything$/, ''); break;
        case 'FN': cur.name = v; break;
        case 'N':
          if (!cur.name) cur.name = v.split(';').filter(Boolean).join('');
          break;
        case 'TEL': if (!cur.phone) cur.phone = v; break;
        case 'EMAIL': if (!cur.email) cur.email = v; break;
        case 'ORG': cur.company = v.split(';')[0]; break;
        case 'TITLE': cur.title = v; break;
        case 'BDAY': {
          var m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(v);
          if (m) cur.birthday = m[1] + '-' + m[2] + '-' + m[3];
          break;
        }
        case 'CATEGORIES':
          cur.tags = value.split(',').map(function (t) {
            return icsUnescape(t);
          }).filter(Boolean);
          break;
        case 'NOTE': cur.notes = v; break;
      }
    });
    return out;
  }

  function seedContacts() {
    var rows = [
      ['王小明', '0912-345-678', 'ming.wang@example.com', '噶瑪蘭科技', '產品經理',
        '1990-05-12', ['同事', '產品'], true, '喜歡威士忌與登山。'],
      ['陳美玲', '0922-876-543', 'meiling.chen@example.com', '噶瑪蘭科技', '設計師',
        '1992-11-03', ['同事', '設計'], true, ''],
      ['林志豪', '0933-111-222', 'zhihao.lin@example.com', '北海物流', '業務經理',
        '1988-02-29', ['客戶'], false, '閏年生日，記得提前祝賀。'],
      ['張雅婷', '0955-222-333', 'yating.chang@example.com', '', '自由接案攝影師',
        '1995-07-21', ['朋友', '攝影'], true, ''],
      ['李建國', '(02) 2700-1234', 'jianguo.lee@example.com', '建國建設', '董事長',
        '1965-01-30', ['客戶', '重要'], false, '秘書轉接。'],
      ['黃淑芬', '0966-333-444', 'shufen.huang@example.com', '市立醫院', '護理師',
        '1991-09-15', ['朋友'], false, ''],
      ['吳俊傑', '0977-444-555', 'junjie.wu@example.com', '噶瑪蘭科技', '工程師',
        '1993-04-08', ['同事', '工程'], false, '負責後端與資料庫。'],
      ['蔡宜蓁', '0988-555-666', 'yizhen.tsai@example.com', '晨光出版社', '編輯',
        '1989-12-25', ['朋友', '出版'], false, ''],
      ['劉冠廷', '0911-666-777', 'guanting.liu@example.com', '南島航空', '機師',
        '1987-06-18', ['朋友', '飛行'], true, '常飛日本線。'],
      ['鄭心怡', '0928-777-888', 'xinyi.zheng@example.com', '噶瑪蘭科技', '人資專員',
        '1994-03-02', ['同事', '人資'], false, ''],
      ['謝承恩', '0939-888-999', 'chengen.xie@example.com', '', '咖啡店老闆',
        '1985-10-10', ['朋友', '咖啡'], false, '店在迪化街。'],
      ['許庭瑄', '0951-999-000', 'tingxuan.xu@example.com', '星野旅行社', '導遊',
        '1996-08-27', ['朋友', '旅遊'], false, '']
    ];
    var now = Date.now();
    return rows.map(function (r, i) {
      return normalizeContact({
        id: uid('contact'), name: r[0], phone: r[1], email: r[2],
        company: r[3], title: r[4], birthday: r[5], tags: r[6],
        favorite: r[7], notes: r[8],
        createdAt: now - (rows.length - i) * 86400000,
        updatedAt: now - i * 3600000
      });
    });
  }
  function loadContacts() {
    var stored = sGet(CONTACTS_KEY, null);
    if (isArr(stored)) return stored.map(normalizeContact);
    var seeded = seedContacts();
    sSet(CONTACTS_KEY, seeded);
    return seeded;
  }
  function saveContacts(contacts) {
    sSet(CONTACTS_KEY, (contacts || []).map(normalizeContact));
    emit('os2:contacts:changed', { count: (contacts || []).length });
  }
  function loadGroups(contacts) {
    var stored = sGet(GROUPS_KEY, null);
    if (isArr(stored)) return pruneGroups(stored.map(normalizeGroup), contacts);
    var seeded = [
      normalizeGroup({ name: '同事', members: (contacts || [])
        .filter(function (c) { return c.tags.indexOf('同事') >= 0; })
        .map(function (c) { return c.id; }) }),
      normalizeGroup({ name: '朋友', members: (contacts || [])
        .filter(function (c) { return c.tags.indexOf('朋友') >= 0; })
        .map(function (c) { return c.id; }) })
    ];
    sSet(GROUPS_KEY, seeded);
    return seeded;
  }
  function saveGroups(groups) { sSet(GROUPS_KEY, (groups || []).map(normalizeGroup)); }

  /* ---- Contacts UI ---- */
  function openContacts(args, win) {
    var contacts = loadContacts();
    var groups = loadGroups(contacts);
    var state = { query: '', tag: '', favoriteOnly: false, groupId: '',
      sort: 'name', selectedId: null, editing: false };
    win.body.style.position = 'relative';
    win.body.style.display = 'flex';
    win.body.style.flexDirection = 'column';
    win.body.style.overflow = 'hidden';
    win.body.style.fontSize = '13px';

    var toolbar = h('div',
      'display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:8px;' +
      'border-bottom:1px solid rgba(128,128,128,.3);', null, win.body);
    h('div', 'font-weight:700;font-size:16px;', '👤 通訊錄', toolbar);
    var searchIn = mkInput(toolbar, 'search', '', INPUT + 'width:170px;',
      '搜尋姓名/電話/公司…');
    searchIn.addEventListener('input', function () {
      state.query = searchIn.value; renderList();
    });
    var sortSel = mkSelect(toolbar, [
      { value: 'name', label: '依姓名排序' },
      { value: 'favorite', label: '最愛優先' },
      { value: 'company', label: '依公司排序' },
      { value: 'birthday', label: '依生日接近度' },
      { value: 'recent', label: '最近更新' }
    ], 'name', INPUT);
    sortSel.addEventListener('change', function () {
      state.sort = sortSel.value; renderList();
    });
    var favLabel = h('label',
      'display:flex;gap:4px;align-items:center;cursor:pointer;', null, toolbar);
    var favCheck = mkInput(favLabel, 'checkbox', null, 'margin:0;');
    h('span', null, '只看最愛 ★', favLabel);
    favCheck.addEventListener('change', function () {
      state.favoriteOnly = favCheck.checked; renderList();
    });
    h('div', 'flex:1;', null, toolbar);
    mkBtn(toolbar, '🎂 近期生日', BTN, showBirthdays);
    mkBtn(toolbar, '重複檢查', BTN, showDuplicates);
    mkBtn(toolbar, '匯出 vCard', BTN, exportVCard);
    mkBtn(toolbar, '匯入 vCard', BTN, importVCard);
    mkBtn(toolbar, '＋ 新增聯絡人', BTN_PRIMARY, function () {
      state.selectedId = null; state.editing = true; renderDetail();
    });

    var bodyRow = h('div', 'flex:1;display:flex;min-height:0;', null, win.body);
    var left = h('div',
      'width:290px;flex:none;border-right:1px solid rgba(128,128,128,.3);' +
      'display:flex;flex-direction:column;min-height:0;', null, bodyRow);
    var filterBar = h('div', 'padding:6px 8px;border-bottom:1px solid ' +
      'rgba(128,128,128,.2);', null, left);
    var listEl = h('div', 'flex:1;overflow:auto;padding:6px;', null, left);
    var detailEl = h('div', 'flex:1;overflow:auto;padding:14px;min-width:0;',
      null, bodyRow);
    var statusBar = h('div',
      'padding:5px 10px;border-top:1px solid rgba(128,128,128,.3);' +
      'font-size:12px;opacity:.85;', '', win.body);

    function persist() {
      saveContacts(contacts);
      groups = pruneGroups(groups, contacts);
      saveGroups(groups);
    }
    function selected() {
      return contacts.filter(function (c) {
        return c.id === state.selectedId;
      })[0] || null;
    }
    function avatarEl(parent, c, size) {
      var av = h('div',
        'width:' + size + 'px;height:' + size + 'px;border-radius:50%;' +
        'background:' + c.avatarColor + ';color:#fff;flex:none;' +
        'display:flex;align-items:center;justify-content:center;' +
        'font-weight:700;font-size:' + Math.round(size * 0.42) + 'px;',
        (c.name || '?').slice(0, 1), parent);
      return av;
    }
    function renderFilters() {
      clearEl(filterBar);
      var tagRow = h('div', 'display:flex;flex-wrap:wrap;gap:2px;', null, filterBar);
      function tagChip(label, value) {
        var chip = mkBtn(tagRow, label,
          BTN + 'padding:2px 8px;font-size:12px;' +
          (state.tag === value && !state.groupId
            ? 'background:#2563eb;color:#fff;border-color:#2563eb;' : ''),
          function () { state.tag = value; state.groupId = ''; renderAll(); });
        return chip;
      }
      tagChip('全部', '');
      allContactTags(contacts).forEach(function (t) {
        tagChip(t.tag + ' ' + t.count, t.tag);
      });
      var groupRow = h('div',
        'display:flex;flex-wrap:wrap;gap:2px;margin-top:5px;align-items:center;',
        null, filterBar);
      h('span', 'font-size:12px;opacity:.7;', '群組：', groupRow);
      groups.forEach(function (g) {
        mkBtn(groupRow, g.name + ' ' + g.members.length,
          BTN + 'padding:2px 8px;font-size:12px;' +
          (state.groupId === g.id
            ? 'background:#9333ea;color:#fff;border-color:#9333ea;' : ''),
          function () {
            state.groupId = state.groupId === g.id ? '' : g.id;
            state.tag = ''; renderAll();
          });
      });
      mkBtn(groupRow, '＋群組', BTN + 'padding:2px 8px;font-size:12px;',
        function () {
          var sheet = openSheet(win, '新增群組');
          mkField(sheet.box, '群組名稱');
          var nameIn = mkInput(sheet.box, 'text', '', INPUT + 'width:100%;',
            '例如：大學同學');
          var row = h('div', 'display:flex;gap:8px;justify-content:flex-end;' +
            'margin-top:12px;', null, sheet.box);
          mkBtn(row, '取消', BTN, sheet.close);
          mkBtn(row, '建立', BTN_PRIMARY, function () {
            if (!trim(nameIn.value)) return;
            var res = addGroup(groups, nameIn.value);
            groups = res.groups; saveGroups(groups);
            state.groupId = res.group.id;
            sheet.close(); renderAll();
          });
          setTimeout(function () { nameIn.focus(); }, 30);
        });
      if (state.groupId) {
        mkBtn(groupRow, '刪除此群組', BTN_DANGER + 'padding:2px 8px;font-size:12px;',
          function () {
            groups = removeGroup(groups, state.groupId);
            state.groupId = ''; saveGroups(groups); renderAll();
          });
      }
    }
    function visibleContacts() {
      var group = groups.filter(function (g) {
        return g.id === state.groupId;
      })[0];
      return filterContacts(contacts, {
        query: state.query, tag: state.tag,
        favoriteOnly: state.favoriteOnly, sort: state.sort,
        groupMembers: group ? group.members : null
      });
    }
    function renderList() {
      clearEl(listEl);
      var list = visibleContacts();
      if (!list.length) emptyHint(listEl, '沒有符合的聯絡人。');
      list.forEach(function (c) {
        var row = h('div',
          'display:flex;gap:9px;align-items:center;padding:7px 8px;' +
          'border-radius:8px;cursor:pointer;margin:2px 0;' +
          (c.id === state.selectedId
            ? 'background:rgba(37,99,235,.16);outline:1px solid rgba(37,99,235,.5);'
            : ''),
          null, listEl);
        avatarEl(row, c, 36);
        var mid = h('div', 'flex:1;min-width:0;', null, row);
        h('div', 'font-weight:600;overflow:hidden;text-overflow:ellipsis;' +
          'white-space:nowrap;', c.name + (c.favorite ? ' ★' : ''), mid);
        h('div', 'font-size:12px;opacity:.7;overflow:hidden;' +
          'text-overflow:ellipsis;white-space:nowrap;',
          [c.company, c.title, c.phone ? formatPhoneTW(c.phone) : '']
            .filter(Boolean).join(' · ') || c.email, mid);
        var nb = nextBirthday(c.birthday);
        if (nb && nb.daysUntil <= 14) {
          h('span', CHIP + 'color:#db2777;border-color:#db2777;',
            '🎂 ' + (nb.daysUntil === 0 ? '今天' : nb.daysUntil + ' 天後'), row);
        }
        row.addEventListener('click', function () {
          state.selectedId = c.id; state.editing = false;
          renderList(); renderDetail();
        });
      });
      var stats = contactStats(contacts, groups);
      statusBar.textContent = '共 ' + stats.total + ' 位聯絡人（顯示 ' +
        list.length + '）· 最愛 ' + stats.favorites + ' · 公司 ' +
        stats.companyCount + ' 家 · 群組 ' + stats.groupCount +
        (stats.duplicateGroups
          ? '　⚠️ ' + stats.duplicateGroups + ' 組疑似重複' : '');
    }
    function detailRow(parent, icon, label, value) {
      if (!value) return;
      var row = h('div', 'display:flex;gap:10px;padding:5px 0;' +
        'border-bottom:1px solid rgba(128,128,128,.15);', null, parent);
      h('span', 'width:86px;flex:none;opacity:.7;', icon + ' ' + label, row);
      h('span', 'flex:1;word-break:break-all;', value, row);
    }
    function renderDetail() {
      clearEl(detailEl);
      if (state.editing) { renderEditor(selected()); return; }
      var c = selected();
      if (!c) {
        emptyHint(detailEl, '從左側選擇一位聯絡人，或新增聯絡人。');
        var up = upcomingBirthdays(contacts, 30);
        if (up.length) {
          h('div', 'font-weight:700;margin:8px 0 4px;', '🎂 未來 30 天生日',
            detailEl);
          up.forEach(function (u) {
            h('div', 'padding:3px 0;font-size:13px;',
              fmtDateShort(u.date) + '　' + u.contact.name + '（' +
              (u.daysUntil === 0 ? '今天' : u.daysUntil + ' 天後') +
              '，滿 ' + u.ageTurning + ' 歲）', detailEl);
          });
        }
        return;
      }
      var head = h('div', 'display:flex;gap:14px;align-items:center;' +
        'margin-bottom:10px;', null, detailEl);
      avatarEl(head, c, 64);
      var headMid = h('div', 'flex:1;min-width:0;', null, head);
      h('div', 'font-size:20px;font-weight:800;',
        c.name + (c.favorite ? ' ★' : ''), headMid);
      h('div', 'opacity:.75;',
        [c.company, c.title].filter(Boolean).join(' · ') || '（無公司/職稱）',
        headMid);
      var btnRow = h('div', 'display:flex;gap:6px;flex-wrap:wrap;', null, head);
      mkBtn(btnRow, c.favorite ? '☆ 取消最愛' : '★ 加入最愛', BTN, function () {
        c.favorite = !c.favorite; c.updatedAt = Date.now();
        persist(); renderAll();
      });
      mkBtn(btnRow, '編輯', BTN_PRIMARY, function () {
        state.editing = true; renderDetail();
      });
      mkBtn(btnRow, '刪除', BTN_DANGER, function () {
        contacts = contacts.filter(function (x) { return x.id !== c.id; });
        state.selectedId = null; persist(); renderAll();
        notify('通訊錄', '已刪除「' + c.name + '」', '👤');
      });
      detailRow(detailEl, '📞', '電話', c.phone
        ? formatPhoneTW(c.phone) + '（' + phoneKindTW(c.phone) + '）' : '');
      detailRow(detailEl, '✉️', 'Email', c.email);
      detailRow(detailEl, '🏢', '公司', c.company);
      detailRow(detailEl, '💼', '職稱', c.title);
      if (c.birthday) {
        var nb = nextBirthday(c.birthday);
        detailRow(detailEl, '🎂', '生日', c.birthday + (nb
          ? '（下次 ' + fmtDateShort(nb.date) + '，' +
            (nb.daysUntil === 0 ? '就是今天！' : '還有 ' + nb.daysUntil + ' 天') +
            '，滿 ' + nb.ageTurning + ' 歲）' : ''));
      }
      if (c.tags.length) {
        var tagRow = h('div', 'padding:6px 0;', null, detailEl);
        h('span', 'opacity:.7;', '🏷️ 標籤　', tagRow);
        c.tags.forEach(function (t) {
          var chip = h('span', CHIP + 'cursor:pointer;', t, tagRow);
          chip.addEventListener('click', function () {
            state.tag = t; state.groupId = ''; renderAll();
          });
        });
      }
      if (c.notes) {
        h('div', 'font-weight:700;margin:10px 0 4px;', '備註', detailEl);
        h('div', PANEL + 'white-space:pre-wrap;', c.notes, detailEl);
      }
      h('div', 'font-weight:700;margin:14px 0 4px;', '所屬群組', detailEl);
      if (!groups.length) {
        h('div', 'opacity:.6;font-size:12px;', '尚無群組，可在左側新增。', detailEl);
      }
      groups.forEach(function (g) {
        var label = h('label',
          'display:flex;gap:6px;align-items:center;padding:2px 0;cursor:pointer;',
          null, detailEl);
        var check = mkInput(label, 'checkbox', null, 'margin:0;');
        check.checked = g.members.indexOf(c.id) >= 0;
        h('span', null, g.name + '（' + g.members.length + ' 人）', label);
        check.addEventListener('change', function () {
          groups = setGroupMember(groups, g.id, c.id, check.checked);
          saveGroups(groups); renderFilters(); renderDetail();
        });
      });
      var actRow = h('div', 'display:flex;gap:6px;margin-top:14px;flex-wrap:wrap;',
        null, detailEl);
      if (c.email) {
        mkBtn(actRow, '✉️ 寄信給他/她', BTN, function () {
          if (KOS.openApp) {
            KOS.openApp('os2-mail', { composeTo: c.email, composeName: c.name });
          } else notify('通訊錄', '郵件 app 尚未載入', '✉️');
        });
      }
      mkBtn(actRow, '匯出此人 vCard', BTN, function () {
        downloadText(safeFileName(c.name, 'contact') + '.vcf',
          contactToVCard(c) + '\r\n', 'text/vcard;charset=utf-8');
      });
      h('div', 'font-size:11px;opacity:.55;margin-top:12px;',
        '建立於 ' + fmtDateTimeZh(c.createdAt) + '，最後更新 ' +
        fmtDateTimeZh(c.updatedAt), detailEl);
    }
    function renderEditor(existing) {
      var draft = existing ? clone(existing) : normalizeContact({});
      if (!existing) draft.name = '';
      h('div', 'font-size:16px;font-weight:700;margin-bottom:4px;',
        existing ? '編輯聯絡人' : '新增聯絡人', detailEl);
      var form = h('div', 'max-width:520px;', null, detailEl);
      mkField(form, '姓名 *');
      var nameIn = mkInput(form, 'text', draft.name, INPUT + 'width:100%;');
      var r1 = h('div', 'display:flex;gap:8px;', null, form);
      var c1 = h('div', 'flex:1;', null, r1);
      mkField(c1, '電話（台灣格式）');
      var phoneIn = mkInput(c1, 'tel', draft.phone, INPUT + 'width:100%;',
        '0912-345-678');
      var c2 = h('div', 'flex:1;', null, r1);
      mkField(c2, 'Email');
      var emailIn = mkInput(c2, 'email', draft.email, INPUT + 'width:100%;',
        'name@example.com');
      var r2 = h('div', 'display:flex;gap:8px;', null, form);
      var c3 = h('div', 'flex:1;', null, r2);
      mkField(c3, '公司');
      var companyIn = mkInput(c3, 'text', draft.company, INPUT + 'width:100%;');
      var c4 = h('div', 'flex:1;', null, r2);
      mkField(c4, '職稱');
      var titleIn = mkInput(c4, 'text', draft.title, INPUT + 'width:100%;');
      var r3 = h('div', 'display:flex;gap:8px;', null, form);
      var c5 = h('div', 'flex:1;', null, r3);
      mkField(c5, '生日');
      var bdayIn = mkInput(c5, 'date', draft.birthday, INPUT + 'width:100%;');
      var c6 = h('div', 'flex:1;', null, r3);
      mkField(c6, '標籤（逗號分隔）');
      var tagsIn = mkInput(c6, 'text', draft.tags.join(', '),
        INPUT + 'width:100%;', '同事, 朋友');
      mkField(form, '頭像顏色');
      var colorRow = h('div', 'display:flex;gap:6px;flex-wrap:wrap;', null, form);
      var chosenColor = draft.avatarColor;
      AVATAR_COLORS.forEach(function (col) {
        var sw = h('button',
          'width:26px;height:26px;border-radius:50%;cursor:pointer;' +
          'background:' + col + ';border:3px solid ' +
          (col === chosenColor ? '#fff' : 'transparent') + ';' +
          'box-shadow:0 0 0 1px rgba(128,128,128,.6);', null, colorRow);
        sw.addEventListener('click', function () {
          chosenColor = col;
          Array.prototype.forEach.call(colorRow.children, function (el, i) {
            el.style.borderColor = AVATAR_COLORS[i] === col ? '#fff' : 'transparent';
          });
        });
      });
      var favLabel2 = h('label',
        'display:flex;gap:6px;align-items:center;margin-top:10px;cursor:pointer;',
        null, form);
      var favIn = mkInput(favLabel2, 'checkbox', null, 'margin:0;');
      favIn.checked = draft.favorite;
      h('span', null, '★ 加入最愛', favLabel2);
      mkField(form, '備註');
      var notesIn = h('textarea', INPUT + 'width:100%;min-height:70px;resize:vertical;',
        null, form);
      notesIn.value = draft.notes;
      var warn = h('div', 'color:#dc2626;font-size:12px;margin-top:8px;' +
        'white-space:pre-line;', '', form);
      var btnRow = h('div', 'display:flex;gap:8px;margin-top:14px;' +
        'justify-content:flex-end;', null, form);
      mkBtn(btnRow, '取消', BTN, function () {
        state.editing = false; renderDetail();
      });
      mkBtn(btnRow, '儲存', BTN_PRIMARY, function () {
        var cand = {
          id: draft.id, name: nameIn.value, phone: phoneIn.value,
          email: emailIn.value, company: companyIn.value, title: titleIn.value,
          birthday: bdayIn.value, tags: tagsIn.value, notes: notesIn.value,
          favorite: favIn.checked, avatarColor: chosenColor,
          createdAt: draft.createdAt, updatedAt: Date.now()
        };
        var errors = validateContact(cand);
        if (errors.length) { warn.textContent = errors.join('\n'); return; }
        var dupWarnings = [];
        contacts.forEach(function (c) {
          if (c.id === cand.id) return;
          if (cand.phone && normalizePhoneTW(c.phone) ===
              normalizePhoneTW(cand.phone)) {
            dupWarnings.push('電話與「' + c.name + '」相同');
          }
          if (cand.email && c.email === trim(cand.email).toLowerCase()) {
            dupWarnings.push('Email 與「' + c.name + '」相同');
          }
        });
        var saved = normalizeContact(cand);
        var found = false;
        contacts = contacts.map(function (c) {
          if (c.id === saved.id) { found = true; return saved; }
          return c;
        });
        if (!found) contacts.push(saved);
        state.selectedId = saved.id; state.editing = false;
        persist(); renderAll();
        notify('通訊錄', '已儲存「' + saved.name + '」' +
          (dupWarnings.length ? '（⚠️ ' + dupWarnings.join('；') + '）' : ''), '👤');
      });
      setTimeout(function () { nameIn.focus(); }, 30);
    }
    function showBirthdays() {
      var sheet = openSheet(win, '🎂 近期生日（60 天內）');
      var up = upcomingBirthdays(contacts, 60);
      if (!up.length) emptyHint(sheet.box, '未來 60 天沒有人生日。');
      up.forEach(function (u) {
        var row = h('div', 'display:flex;gap:10px;align-items:center;' +
          'padding:6px 0;border-bottom:1px solid rgba(128,128,128,.15);' +
          'cursor:pointer;', null, sheet.box);
        avatarEl(row, u.contact, 34);
        h('span', 'flex:1;font-weight:600;', u.contact.name, row);
        h('span', 'opacity:.8;', fmtDateZh(u.date), row);
        h('span', CHIP, u.daysUntil === 0 ? '🎉 今天' : u.daysUntil + ' 天後', row);
        h('span', 'opacity:.7;', '滿 ' + u.ageTurning + ' 歲', row);
        row.addEventListener('click', function () {
          state.selectedId = u.contact.id; state.editing = false;
          sheet.close(); renderAll();
        });
      });
    }
    function showDuplicates() {
      var sheet = openSheet(win, '重複聯絡人檢查');
      var dupGroups = findDuplicates(contacts);
      if (!dupGroups.length) {
        emptyHint(sheet.box, '✅ 沒有發現相同電話或 Email 的重複聯絡人。');
        return;
      }
      dupGroups.forEach(function (g) {
        var box = h('div', PANEL + 'margin-bottom:10px;', null, sheet.box);
        h('div', 'font-weight:700;margin-bottom:6px;',
          '⚠️ ' + g.reason + '：' + g.key, box);
        g.contacts.forEach(function (c) {
          h('div', 'padding:2px 0;',
            '• ' + c.name + '（' +
            [c.phone, c.email, c.company].filter(Boolean).join(' · ') + '）', box);
        });
        mkBtn(box, '合併為一筆（保留第一筆）',
          BTN_PRIMARY + 'margin-top:8px;', function () {
            var merged = g.contacts[0];
            for (var i = 1; i < g.contacts.length; i++) {
              merged = mergeContacts(merged, g.contacts[i]);
            }
            var removeIds = {};
            g.contacts.slice(1).forEach(function (c) { removeIds[c.id] = true; });
            contacts = contacts.filter(function (c) {
              return !removeIds[c.id];
            }).map(function (c) {
              return c.id === merged.id ? merged : c;
            });
            state.selectedId = merged.id; state.editing = false;
            persist(); sheet.close(); renderAll();
            notify('通訊錄', '已合併為「' + merged.name + '」', '👤');
          });
      });
    }
    function exportVCard() {
      var text = contactsToVCard(contacts);
      var path = '/home/user/Documents/contacts.vcf';
      var saved = false;
      try { ensureDir('/home/user/Documents'); fsWrite(path, text); saved = true; }
      catch (e) { /* download only */ }
      downloadText('contacts.vcf', text, 'text/vcard;charset=utf-8');
      notify('通訊錄', '已匯出 ' + contacts.length + ' 位聯絡人' +
        (saved ? '至 ' + path : ''), '👤');
    }
    function importVCard() {
      var sheet = openSheet(win, '匯入 vCard');
      h('div', 'font-size:12px;opacity:.8;margin-bottom:6px;',
        '貼上 vCard 內容，可包含多筆 BEGIN:VCARD…END:VCARD；同 ID 會覆蓋。',
        sheet.box);
      var ta = h('textarea', INPUT + 'width:100%;min-height:180px;' +
        'font-family:monospace;font-size:12px;', null, sheet.box);
      var msg = h('div', 'font-size:12px;margin-top:6px;', '', sheet.box);
      var row = h('div', 'display:flex;gap:8px;justify-content:flex-end;' +
        'margin-top:10px;', null, sheet.box);
      mkBtn(row, '取消', BTN, sheet.close);
      mkBtn(row, '匯入', BTN_PRIMARY, function () {
        var parsed = parseVCards(ta.value);
        if (!parsed.length) {
          msg.textContent = '⚠️ 解析不到任何聯絡人，請檢查格式。';
          msg.style.color = '#dc2626';
          return;
        }
        parsed.forEach(function (c) {
          var idx = -1;
          contacts.forEach(function (x, i) { if (x.id === c.id) idx = i; });
          if (idx >= 0) contacts[idx] = c; else contacts.push(c);
        });
        persist(); sheet.close(); renderAll();
        notify('通訊錄', '已匯入 ' + parsed.length + ' 位聯絡人', '👤');
      });
    }
    function renderAll() { renderFilters(); renderList(); renderDetail(); }
    if (args && args.contactId) state.selectedId = args.contactId;
    renderAll();
  }

  /* ====================================================================== */
  /* 3. MAIL — logic (local demo mailbox, no real sending)                  */
  /* ====================================================================== */

  var MAIL_KEY = 'os2:mail';
  var MAIL_RULES_KEY = 'os2:mailRules';
  var MAIL_SIG_KEY = 'os2:mailSignature';
  var MAIL_FOLDERS = [
    { id: 'inbox', name: '收件匣', icon: '📥' },
    { id: 'starred', name: '已加星號', icon: '⭐' },
    { id: 'sent', name: '寄件備份', icon: '📤' },
    { id: 'drafts', name: '草稿', icon: '📝' },
    { id: 'spam', name: '垃圾郵件', icon: '🚫' },
    { id: 'trash', name: '垃圾桶', icon: '🗑️' }
  ];
  var MAIL_LABELS = ['工作', '重要', '帳單', '旅遊', '訂閱', '個人'];

  function normalizeMessage(raw) {
    raw = raw || {};
    var folderIds = MAIL_FOLDERS.map(function (f) { return f.id; });
    return {
      id: raw.id || uid('mail'),
      folder: folderIds.indexOf(raw.folder) >= 0 && raw.folder !== 'starred'
        ? raw.folder : 'inbox',
      from: trim(raw.from), fromName: trim(raw.fromName),
      to: trim(raw.to), cc: trim(raw.cc),
      subject: String(raw.subject || '（無主旨）'),
      body: String(raw.body || ''),
      ts: typeof raw.ts === 'number' ? raw.ts : Date.now(),
      read: !!raw.read, starred: !!raw.starred,
      labels: uniq((isArr(raw.labels) ? raw.labels : []).map(trim).filter(Boolean)),
      attachments: isArr(raw.attachments) ? raw.attachments.slice() : []
    };
  }
  function folderMessages(messages, folder) {
    var list = (messages || []).filter(function (m) {
      if (folder === 'starred') return m.starred && m.folder !== 'trash';
      return m.folder === folder;
    });
    list.sort(function (a, b) { return b.ts - a.ts; });
    return list;
  }
  function unreadCounts(messages) {
    var counts = {};
    MAIL_FOLDERS.forEach(function (f) { counts[f.id] = 0; });
    (messages || []).forEach(function (m) {
      if (m.read) return;
      if (counts[m.folder] != null) counts[m.folder] += 1;
      if (m.starred && m.folder !== 'trash') counts.starred += 1;
    });
    return counts;
  }
  function searchMail(messages, query) {
    var q = trim(query).toLowerCase();
    if (!q) return (messages || []).slice();
    return (messages || []).filter(function (m) {
      return containsCI(m.subject, q) || containsCI(m.body, q) ||
        containsCI(m.from, q) || containsCI(m.fromName, q) ||
        containsCI(m.to, q) ||
        (m.labels || []).some(function (l) { return containsCI(l, q); });
    });
  }
  function normalizeSubject(subject) {
    var s = String(subject || '');
    var changed = true;
    while (changed) {
      var before = s;
      s = s.replace(/^\s*(re|fw|fwd|回覆|轉寄|答复)\s*[:：]\s*/i, '');
      s = s.replace(/^\s*\[[^\]]{1,20}\]\s*/, '');
      changed = s !== before;
    }
    return trim(s).toLowerCase() || '（無主旨）';
  }
  /* Group messages into conversation threads by normalized subject. */
  function groupThreads(messages) {
    var map = {}, order = [];
    (messages || []).forEach(function (m) {
      var key = normalizeSubject(m.subject);
      if (!map[key]) {
        map[key] = { key: key, subject: m.subject, messages: [],
          latestTs: 0, unread: 0 };
        order.push(key);
      }
      map[key].messages.push(m);
      if (m.ts > map[key].latestTs) {
        map[key].latestTs = m.ts;
        map[key].subject = m.subject;
      }
      if (!m.read) map[key].unread += 1;
    });
    var threads = order.map(function (k) {
      map[k].messages.sort(function (a, b) { return a.ts - b.ts; });
      return map[k];
    });
    threads.sort(function (a, b) { return b.latestTs - a.latestTs; });
    return threads;
  }
  var SPAM_KEYWORDS = [
    ['免費領取', 18], ['中獎', 22], ['恭喜您獲得', 20], ['限時優惠', 10],
    ['立即點擊', 16], ['帳戶異常', 18], ['驗證您的帳戶', 20],
    ['匯款', 14], ['投資保證獲利', 26], ['穩賺不賠', 24], ['加賴', 12],
    ['free money', 22], ['winner', 18], ['lottery', 20],
    ['click here', 14], ['verify your account', 20], ['urgent action', 14],
    ['crypto giveaway', 24], ['work from home', 8], ['viagra', 24]
  ];
  /* Heuristic spam score 0..100 with human-readable reasons. */
  function spamScore(msg) {
    msg = msg || {};
    var score = 0, reasons = [];
    var subject = String(msg.subject || '');
    var body = String(msg.body || '');
    var text = (subject + '\n' + body).toLowerCase();
    SPAM_KEYWORDS.forEach(function (pair) {
      if (text.indexOf(pair[0].toLowerCase()) >= 0) {
        score += pair[1];
        reasons.push('含可疑詞彙「' + pair[0] + '」');
      }
    });
    var exclamations = (subject.match(/[!！]/g) || []).length;
    if (exclamations >= 3) { score += 10; reasons.push('主旨驚嘆號過多'); }
    var letters = subject.replace(/[^A-Za-z]/g, '');
    if (letters.length >= 8 &&
        letters.replace(/[^A-Z]/g, '').length / letters.length > 0.8) {
      score += 10; reasons.push('主旨幾乎全大寫');
    }
    var links = (body.match(/https?:\/\/[^\s]+/gi) || []).length;
    if (links >= 4) { score += 12; reasons.push('內文連結過多（' + links + ' 個）'); }
    else if (links >= 1 && body.length < 120) {
      score += 8; reasons.push('短內文夾帶連結');
    }
    if (/bit\.ly|tinyurl|goo\.gl|reurl\.cc/i.test(body)) {
      score += 12; reasons.push('使用短網址');
    }
    var from = String(msg.from || '');
    if (from && !validateEmail(from)) {
      score += 15; reasons.push('寄件者地址格式異常');
    }
    if (/\d{4,}.*(元|NT\$|美元|USD)/.test(text) &&
        /(領取|獲得|獎金|匯)/.test(text)) {
      score += 12; reasons.push('提及大額金錢領取');
    }
    if (/(密碼|password|otp|驗證碼)/i.test(text) &&
        /(提供|輸入|回覆|share|send)/i.test(text)) {
      score += 18; reasons.push('疑似索取密碼/驗證碼');
    }
    if (trim(body).length < 10) { score += 5; reasons.push('內文異常短'); }
    score = clamp(Math.round(score), 0, 100);
    return { score: score, reasons: reasons,
      verdict: score >= 60 ? '疑似垃圾郵件' : (score >= 30 ? '需留意' : '正常') };
  }
  /* ---- filter rules ---- */
  function normalizeRule(raw) {
    raw = raw || {};
    var fields = ['from', 'subject', 'body'];
    var actions = ['tag', 'move', 'star', 'markRead'];
    return {
      id: raw.id || uid('rule'),
      field: fields.indexOf(raw.field) >= 0 ? raw.field : 'from',
      contains: trim(raw.contains),
      action: actions.indexOf(raw.action) >= 0 ? raw.action : 'tag',
      value: trim(raw.value),
      enabled: raw.enabled !== false
    };
  }
  function ruleMatches(rule, msg) {
    if (!rule.enabled || !rule.contains) return false;
    var hay = rule.field === 'from'
      ? (msg.from + ' ' + msg.fromName)
      : (rule.field === 'subject' ? msg.subject : msg.body);
    return containsCI(hay, rule.contains);
  }
  /* Apply rules in order; returns {messages, changed} without mutating input. */
  function applyRules(messages, rules) {
    var changed = 0;
    var out = (messages || []).map(function (m) {
      var copy = normalizeMessage(clone(m));
      var touched = false;
      (rules || []).map(normalizeRule).forEach(function (rule) {
        if (!ruleMatches(rule, copy)) return;
        if (rule.action === 'tag' && rule.value &&
            copy.labels.indexOf(rule.value) < 0) {
          copy.labels.push(rule.value); touched = true;
        } else if (rule.action === 'move' && rule.value &&
            ['inbox', 'spam', 'trash', 'drafts', 'sent'].indexOf(rule.value) >= 0 &&
            copy.folder !== rule.value) {
          copy.folder = rule.value; touched = true;
        } else if (rule.action === 'star' && !copy.starred) {
          copy.starred = true; touched = true;
        } else if (rule.action === 'markRead' && !copy.read) {
          copy.read = true; touched = true;
        }
      });
      if (touched) changed += 1;
      return copy;
    });
    return { messages: out, changed: changed };
  }
  function parseRecipients(text) {
    return String(text || '').split(/[,;，；]/).map(trim).filter(Boolean)
      .map(function (part) {
        var m = /^(.*?)<([^>]+)>$/.exec(part);
        if (m) return { name: trim(m[1]), email: trim(m[2]).toLowerCase() };
        return { name: '', email: part.toLowerCase() };
      });
  }
  function validateRecipients(text) {
    var list = parseRecipients(text);
    if (!list.length) return ['收件者不可空白'];
    var bad = list.filter(function (r) { return !validateEmail(r.email); });
    return bad.map(function (r) { return '收件者格式錯誤：' + r.email; });
  }
  function quoteBody(msg) {
    var when = fmtDateTimeZh(msg.ts);
    var who = (msg.fromName || msg.from || '寄件者');
    var lines = String(msg.body || '').split('\n')
      .map(function (l) { return '> ' + l; }).join('\n');
    return '\n\n----- 原始郵件 -----\n寄件者：' + who +
      (msg.from ? ' <' + msg.from + '>' : '') + '\n日期：' + when +
      '\n主旨：' + msg.subject + '\n\n' + lines;
  }
  function buildReply(msg, signature) {
    var subject = /^re\s*[:：]/i.test(msg.subject)
      ? msg.subject : 'Re: ' + msg.subject;
    return {
      to: msg.from || '', subject: subject,
      body: '\n' + (signature ? '\n' + signature : '') + quoteBody(msg)
    };
  }
  function buildForward(msg, signature) {
    var subject = /^(fw|fwd|轉寄)\s*[:：]/i.test(msg.subject)
      ? msg.subject : 'Fwd: ' + msg.subject;
    return {
      to: '', subject: subject,
      body: '\n' + (signature ? '\n' + signature : '') + quoteBody(msg)
    };
  }
  function appendSignature(body, signature) {
    if (!trim(signature)) return body;
    if (String(body).indexOf(signature) >= 0) return body;
    return String(body || '').replace(/\s+$/, '') + '\n\n' + signature;
  }
  /* Deterministic simulated auto-reply (local demo only). */
  function makeSimulatedReply(sentMsg, nowTs) {
    var templates = [
      '收到，謝謝你！我看完後再回覆你細節。',
      '好的，已收到。我這邊確認一下時間，再跟你約。',
      '感謝來信，內容我都看到了，晚點整理回覆。',
      '收到！這件事我來處理，有進度會再通知你。',
      '謝謝你的訊息，我先存起來，明天回覆你。'
    ];
    var idx = hashStr(sentMsg.subject + sentMsg.to) % templates.length;
    var recipient = parseRecipients(sentMsg.to)[0] || { email: sentMsg.to, name: '' };
    return normalizeMessage({
      id: uid('mail'), folder: 'inbox',
      from: recipient.email, fromName: recipient.name || recipient.email,
      to: 'me@kavalan.local',
      subject: /^re\s*[:：]/i.test(sentMsg.subject)
        ? sentMsg.subject : 'Re: ' + sentMsg.subject,
      body: templates[idx] + '\n\n（本機示意：這是模擬自動回覆，並非真實郵件。）' +
        quoteBody(sentMsg),
      ts: nowTs || Date.now(), read: false, labels: []
    });
  }
  function exportMbox(messages) {
    return (messages || []).map(function (raw) {
      var m = normalizeMessage(raw);
      var d = new Date(m.ts);
      var fromLine = 'From ' + (m.from || 'unknown@kavalan.local') + ' ' +
        d.toUTCString();
      var headers = [
        'From: ' + (m.fromName ? m.fromName + ' <' + m.from + '>' : m.from),
        'To: ' + m.to,
        m.cc ? 'Cc: ' + m.cc : null,
        'Subject: ' + m.subject.replace(/\n/g, ' '),
        'Date: ' + d.toUTCString(),
        'X-WhiskyBoss-Folder: ' + m.folder,
        m.labels.length ? 'X-WhiskyBoss-Labels: ' + m.labels.join(', ') : null,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8'
      ].filter(Boolean).join('\n');
      var body = String(m.body || '').split('\n').map(function (l) {
        return /^From /.test(l) ? '>' + l : l;
      }).join('\n');
      return fromLine + '\n' + headers + '\n\n' + body + '\n';
    }).join('\n');
  }
  function mailStats(messages) {
    var counts = {}, labelCounts = {};
    MAIL_FOLDERS.forEach(function (f) { counts[f.id] = 0; });
    (messages || []).forEach(function (m) {
      if (counts[m.folder] != null) counts[m.folder] += 1;
      if (m.starred && m.folder !== 'trash') counts.starred += 1;
      (m.labels || []).forEach(function (l) {
        labelCounts[l] = (labelCounts[l] || 0) + 1;
      });
    });
    return { total: (messages || []).length, folders: counts,
      unread: unreadCounts(messages), labels: labelCounts,
      threads: groupThreads(messages).length };
  }

  function seedMail(nowTs) {
    var now = nowTs || Date.now();
    var H = 3600000, D = 24 * H;
    function mk(folder, from, fromName, to, subject, body, agoMs, extra) {
      var m = { id: uid('mail'), folder: folder, from: from, fromName: fromName,
        to: to, cc: '', subject: subject, body: body, ts: now - agoMs,
        read: true, starred: false, labels: [], attachments: [] };
      if (extra) Object.keys(extra).forEach(function (k) { m[k] = extra[k]; });
      return normalizeMessage(m);
    }
    var me = 'me@kavalan.local';
    return [
      mk('inbox', 'ming.wang@example.com', '王小明', me,
        '本週產品會議改到週四',
        '大家好，\n\n本週產品會議改到週四下午兩點，地點一樣在會議室 A。\n' +
        '請先看過附件的議程，特別是里程碑檢視那一段。\n\n小明',
        2 * H, { read: false, starred: true, labels: ['工作', '重要'] }),
      mk('inbox', 'meiling.chen@example.com', '陳美玲', me,
        '新版介面設計稿 v3',
        '嗨，\n\n新版介面設計稿 v3 已經上傳，首頁與設定頁都改完了。\n' +
        '麻煩你有空看一下配色，週五前給我意見即可。\n\n美玲',
        5 * H, { read: false, labels: ['工作'] }),
      mk('inbox', 'billing@power.example.com', '電力公司帳單通知', me,
        '您的電費帳單已產生',
        '親愛的用戶您好，\n\n本期電費帳單金額為 NT$ 1,248，繳費期限為本月 25 日。\n' +
        '可至超商或使用行動支付繳納，謝謝。',
        1 * D, { labels: ['帳單'] }),
      mk('inbox', 'tingxuan.xu@example.com', '許庭瑄', me,
        '宜蘭兩天一夜行程建議',
        '上次聊到的宜蘭行，我排了一個兩天一夜版本：\n\n' +
        '第一天：礁溪溫泉 → 渭水之丘 → 羅東夜市\n' +
        '第二天：太平山蹦蹦車 → 鳩之澤溫泉\n\n你覺得如何？庭瑄',
        1 * D + 3 * H, { read: false, labels: ['旅遊', '個人'] }),
      mk('inbox', 'newsletter@techweekly.example.com', '科技週報', me,
        '本週科技週報：瀏覽器裡的作業系統',
        '本期重點：\n\n1. 在瀏覽器裡跑完整作業系統，效能如何？\n' +
        '2. 本地優先（local-first）軟體的崛起\n3. 專訪獨立開發者社群\n\n' +
        '閱讀全文請至官網。',
        2 * D, { labels: ['訂閱'] }),
      mk('inbox', 'junjie.wu@example.com', '吳俊傑', me,
        'Re: 資料庫備份排程',
        '備份排程我改成每天凌晨三點，保留最近 14 份。\n' +
        '還原演練下週二做，到時候再一起看結果。\n\n俊傑',
        2 * D + 4 * H, { labels: ['工作'] }),
      mk('inbox', 'guanting.liu@example.com', '劉冠廷', me,
        '下個月飛東京，要幫你帶什麼嗎？',
        '我下個月排到東京線，有兩天空檔。\n' +
        '需要幫你帶威士忌或什麼伴手禮嗎？先說好，行李箱空間有限！\n\n冠廷',
        3 * D, { starred: true, labels: ['個人'] }),
      mk('spam', 'winner@lottery-prize.example.com', '幸運抽獎中心', me,
        '恭喜您獲得大獎！！！立即點擊領取',
        '恭喜您獲得 NT$ 500,000 獎金！免費領取，限時優惠，' +
        '立即點擊連結驗證您的帳戶並匯款手續費：https://bit.ly/example-prize',
        4 * D, { read: false }),
      mk('inbox', 'xinyi.zheng@example.com', '鄭心怡', me,
        '新人報到流程更新',
        '各位主管好，\n\n新人報到流程已更新，請使用新版檢核表。\n' +
        '重點：帳號開通提前到報到前一天。\n\n人資 心怡',
        4 * D + 2 * H, { labels: ['工作'] }),
      mk('inbox', 'bank@security.example.com', '銀行安全通知', me,
        '帳戶異常登入提醒',
        '我們偵測到您的帳戶有異常登入嘗試。\n' +
        '若非本人操作，請立即透過官方 App 變更密碼，' +
        '切勿點擊郵件中的連結或提供驗證碼給任何人。',
        5 * D, { read: false, labels: ['重要'] }),
      mk('sent', me, '我', 'ming.wang@example.com',
        'Re: 本週產品會議改到週四',
        '收到，週四下午兩點見。議程我會先看完。\n\n謝謝通知！',
        1 * H, {}),
      mk('sent', me, '我', 'yating.chang@example.com',
        '照片集連結',
        '雅婷，\n\n上次外拍的照片整理好了，連結在雲端相簿，密碼另外傳給你。\n\n' +
        '有幾張光線特別好，你一定喜歡。',
        2 * D + 6 * H, { labels: ['個人'] }),
      mk('drafts', me, '我', 'zhihao.lin@example.com',
        '報價單草稿',
        '志豪你好，\n\n附上這次的報價明細（草稿，數字還沒確認）：\n' +
        '- 項目 A：待確認\n- 項目 B：待確認',
        6 * H, {}),
      mk('trash', 'promo@shop.example.com', '購物促銷', me,
        '限時優惠最後一天',
        '全館五折起，限時優惠只到今晚，快來搶購！',
        7 * D, { labels: ['訂閱'] })
    ];
  }
  function loadMail() {
    var stored = sGet(MAIL_KEY, null);
    if (isArr(stored)) return stored.map(normalizeMessage);
    var seeded = seedMail();
    sSet(MAIL_KEY, seeded);
    return seeded;
  }
  function saveMail(messages) {
    sSet(MAIL_KEY, (messages || []).map(normalizeMessage));
    emit('os2:mail:changed', { unread: unreadCounts(messages).inbox });
  }
  function loadMailRules() {
    var stored = sGet(MAIL_RULES_KEY, null);
    if (isArr(stored)) return stored.map(normalizeRule);
    var seeded = [normalizeRule({ field: 'from', contains: 'newsletter@',
      action: 'tag', value: '訂閱' })];
    sSet(MAIL_RULES_KEY, seeded);
    return seeded;
  }
  function saveMailRules(rules) {
    sSet(MAIL_RULES_KEY, (rules || []).map(normalizeRule));
  }

  /* ---- Mail UI (local demo; nothing leaves this machine) ---- */
  var mailRefreshers = [];
  function openMail(args, win) {
    var messages = loadMail();
    var rules = loadMailRules();
    var signature = sGet(MAIL_SIG_KEY, '—\n祝好\n（WhiskyBoss Mail 本機示意）');
    var state = { folder: 'inbox', query: '', selectedId: null,
      threadView: false, composing: null };
    win.body.style.position = 'relative';
    win.body.style.display = 'flex';
    win.body.style.flexDirection = 'column';
    win.body.style.overflow = 'hidden';
    win.body.style.fontSize = '13px';

    var toolbar = h('div',
      'display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:8px;' +
      'border-bottom:1px solid rgba(128,128,128,.3);', null, win.body);
    h('div', 'font-weight:700;font-size:16px;', '✉️ 郵件', toolbar);
    h('span', CHIP + 'color:#b45309;border-color:#b45309;',
      '本機示意 · 不會真的寄出', toolbar);
    var searchIn = mkInput(toolbar, 'search', '', INPUT + 'width:190px;',
      '全文搜尋主旨/內文/寄件者…');
    searchIn.addEventListener('input', function () {
      state.query = searchIn.value; renderList();
    });
    var threadLabel = h('label',
      'display:flex;gap:4px;align-items:center;cursor:pointer;', null, toolbar);
    var threadCheck = mkInput(threadLabel, 'checkbox', null, 'margin:0;');
    h('span', null, '對話串檢視', threadLabel);
    threadCheck.addEventListener('change', function () {
      state.threadView = threadCheck.checked; renderList();
    });
    h('div', 'flex:1;', null, toolbar);
    mkBtn(toolbar, '篩選規則', BTN, showRules);
    mkBtn(toolbar, '簽名檔', BTN, editSignature);
    mkBtn(toolbar, '匯出 mbox', BTN, exportAll);
    mkBtn(toolbar, '✏️ 撰寫郵件', BTN_PRIMARY, function () {
      startCompose({ to: '', subject: '', body: '' }, null);
    });

    var bodyRow = h('div', 'flex:1;display:flex;min-height:0;', null, win.body);
    var sideEl = h('div',
      'width:168px;flex:none;border-right:1px solid rgba(128,128,128,.3);' +
      'padding:8px;overflow:auto;box-sizing:border-box;', null, bodyRow);
    var listEl = h('div',
      'width:320px;flex:none;border-right:1px solid rgba(128,128,128,.3);' +
      'overflow:auto;padding:6px;box-sizing:border-box;', null, bodyRow);
    var readEl = h('div', 'flex:1;overflow:auto;padding:14px;min-width:0;',
      null, bodyRow);
    var statusBar = h('div',
      'padding:5px 10px;border-top:1px solid rgba(128,128,128,.3);' +
      'font-size:12px;opacity:.85;', '', win.body);

    function persist() { saveMail(messages); }
    function selected() {
      return messages.filter(function (m) {
        return m.id === state.selectedId;
      })[0] || null;
    }
    function fmtMailTime(ts) {
      var d = new Date(ts), now = new Date();
      if (fmtDate(d) === fmtDate(now)) {
        return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
      }
      if (d.getFullYear() === now.getFullYear()) {
        return (d.getMonth() + 1) + '/' + d.getDate();
      }
      return fmtDate(d);
    }
    function renderSide() {
      clearEl(sideEl);
      var unread = unreadCounts(messages);
      MAIL_FOLDERS.forEach(function (f) {
        var row = h('div',
          'display:flex;gap:7px;align-items:center;padding:7px 9px;' +
          'border-radius:7px;cursor:pointer;margin:2px 0;' +
          (state.folder === f.id
            ? 'background:rgba(37,99,235,.16);font-weight:700;' : ''),
          null, sideEl);
        h('span', null, f.icon, row);
        h('span', 'flex:1;', f.name, row);
        if (unread[f.id]) {
          h('span', 'background:#2563eb;color:#fff;border-radius:999px;' +
            'padding:0 7px;font-size:11px;font-weight:700;',
            String(unread[f.id]), row);
        }
        row.addEventListener('click', function () {
          state.folder = f.id; state.selectedId = null;
          state.composing = null; renderAll();
        });
      });
      h('div', 'font-weight:700;margin:14px 0 4px;font-size:12px;opacity:.8;',
        '標籤', sideEl);
      var stats = mailStats(messages);
      Object.keys(stats.labels).sort().forEach(function (label) {
        var row = h('div',
          'display:flex;gap:7px;padding:4px 9px;cursor:pointer;' +
          'border-radius:6px;font-size:12px;', null, sideEl);
        h('span', null, '🏷️', row);
        h('span', 'flex:1;', label, row);
        h('span', 'opacity:.65;', String(stats.labels[label]), row);
        row.addEventListener('click', function () {
          searchIn.value = label; state.query = label; renderList();
        });
      });
      if (state.folder === 'trash' || state.folder === 'spam') {
        mkBtn(sideEl, '清空此資料夾',
          BTN_DANGER + 'margin-top:14px;width:100%;', function () {
            messages = messages.filter(function (m) {
              return m.folder !== state.folder;
            });
            state.selectedId = null; persist(); renderAll();
          });
      }
    }
    function visibleMessages() {
      var base = trim(state.query)
        ? searchMail(messages.filter(function (m) {
            return m.folder !== 'trash';
          }), state.query)
        : folderMessages(messages, state.folder);
      return base.slice().sort(function (a, b) { return b.ts - a.ts; });
    }
    function messageRow(parent, m, indent) {
      var row = h('div',
        'padding:8px 9px;border-radius:8px;cursor:pointer;margin:2px 0;' +
        'margin-left:' + (indent ? '18px' : '0') + ';' +
        (m.id === state.selectedId
          ? 'background:rgba(37,99,235,.16);outline:1px solid rgba(37,99,235,.5);'
          : '') +
        (m.read ? 'opacity:.82;' : ''),
        null, parent);
      var top = h('div', 'display:flex;gap:6px;align-items:center;', null, row);
      var star = h('span', 'cursor:pointer;flex:none;',
        m.starred ? '⭐' : '☆', top);
      star.title = m.starred ? '取消星號' : '加星號';
      star.addEventListener('click', function (e) {
        e.stopPropagation();
        m.starred = !m.starred; persist(); renderAll();
      });
      h('span', 'flex:1;font-weight:' + (m.read ? '500' : '800') + ';' +
        'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
        m.folder === 'sent' || m.folder === 'drafts'
          ? '收件者：' + (m.to || '（未填）')
          : (m.fromName || m.from), top);
      h('span', 'font-size:11px;opacity:.65;flex:none;', fmtMailTime(m.ts), top);
      h('div', 'font-weight:' + (m.read ? '400' : '700') + ';overflow:hidden;' +
        'text-overflow:ellipsis;white-space:nowrap;margin-top:1px;',
        m.subject, row);
      h('div', 'font-size:12px;opacity:.62;overflow:hidden;' +
        'text-overflow:ellipsis;white-space:nowrap;',
        trim(m.body.replace(/\s+/g, ' ')).slice(0, 80), row);
      if (m.labels.length) {
        var lr = h('div', 'margin-top:3px;', null, row);
        m.labels.forEach(function (l) { h('span', CHIP, l, lr); });
      }
      row.addEventListener('click', function () {
        state.selectedId = m.id; state.composing = null;
        if (!m.read) { m.read = true; persist(); }
        renderAll();
      });
      return row;
    }
    function renderList() {
      clearEl(listEl);
      var list = visibleMessages();
      var folderName = trim(state.query)
        ? '搜尋結果' : (MAIL_FOLDERS.filter(function (f) {
            return f.id === state.folder;
          })[0] || {}).name;
      h('div', 'font-weight:700;padding:4px 6px 8px;',
        folderName + '（' + list.length + '）', listEl);
      if (!list.length) emptyHint(listEl, '這個資料夾是空的。');
      if (state.threadView && !trim(state.query)) {
        groupThreads(list).forEach(function (thread) {
          if (thread.messages.length === 1) {
            messageRow(listEl, thread.messages[0], false);
            return;
          }
          var head = h('div',
            'padding:7px 9px;font-weight:700;background:rgba(128,128,128,.1);' +
            'border-radius:7px;margin-top:6px;',
            '🧵 ' + normalizeSubject(thread.subject) +
            '（' + thread.messages.length + ' 封' +
            (thread.unread ? '，' + thread.unread + ' 未讀' : '') + '）', listEl);
          head.title = thread.subject;
          thread.messages.slice().reverse().forEach(function (m) {
            messageRow(listEl, m, true);
          });
        });
      } else {
        list.forEach(function (m) { messageRow(listEl, m, false); });
      }
      var stats = mailStats(messages);
      statusBar.textContent = '共 ' + stats.total + ' 封 · 未讀 ' +
        stats.unread.inbox + ' · 對話串 ' + stats.threads +
        ' · 本機示意信箱，寄出後會收到模擬回覆';
    }
    function renderRead() {
      clearEl(readEl);
      if (state.composing) { renderCompose(); return; }
      var m = selected();
      if (!m) {
        emptyHint(readEl, '從左側選擇一封郵件閱讀，或撰寫新郵件。');
        return;
      }
      h('div', 'font-size:18px;font-weight:800;margin-bottom:8px;',
        m.subject, readEl);
      var meta = h('div', PANEL + 'margin-bottom:10px;font-size:13px;', null, readEl);
      function metaRow(label, value) {
        if (!value) return;
        var row = h('div', 'display:flex;gap:10px;padding:2px 0;', null, meta);
        h('span', 'width:64px;flex:none;opacity:.7;', label, row);
        h('span', 'flex:1;word-break:break-all;', value, row);
      }
      metaRow('寄件者', (m.fromName ? m.fromName + ' ' : '') +
        (m.from ? '<' + m.from + '>' : ''));
      metaRow('收件者', m.to);
      metaRow('副本', m.cc);
      metaRow('日期', fmtDateTimeZh(m.ts));
      metaRow('資料夾', (MAIL_FOLDERS.filter(function (f) {
        return f.id === m.folder;
      })[0] || {}).name || m.folder);
      var spam = spamScore(m);
      var spamRow = h('div', 'display:flex;gap:10px;padding:2px 0;', null, meta);
      h('span', 'width:64px;flex:none;opacity:.7;', '垃圾分數', spamRow);
      var spamVal = h('span', 'flex:1;', spam.score + ' / 100（' +
        spam.verdict + '）' +
        (spam.reasons.length ? '：' + spam.reasons.join('；') : ''), spamRow);
      spamVal.style.color = spam.score >= 60 ? '#dc2626'
        : (spam.score >= 30 ? '#b45309' : '#16a34a');
      if (m.labels.length) {
        var lr = h('div', 'margin-bottom:8px;', null, readEl);
        m.labels.forEach(function (l) {
          var chip = h('span', CHIP + 'cursor:pointer;', '🏷️ ' + l + ' ✕', lr);
          chip.title = '移除標籤';
          chip.addEventListener('click', function () {
            m.labels = m.labels.filter(function (x) { return x !== l; });
            persist(); renderAll();
          });
        });
      }
      var labelSel = mkSelect(readEl, [{ value: '', label: '＋ 加標籤…' }]
        .concat(MAIL_LABELS.map(function (l) { return { value: l, label: l }; })),
        '', INPUT + 'margin-bottom:10px;');
      labelSel.addEventListener('change', function () {
        if (labelSel.value && m.labels.indexOf(labelSel.value) < 0) {
          m.labels.push(labelSel.value); persist(); renderAll();
        }
      });
      h('div', 'white-space:pre-wrap;line-height:1.65;font-size:14px;',
        m.body, readEl);
      var act = h('div', 'display:flex;gap:6px;flex-wrap:wrap;margin-top:16px;' +
        'border-top:1px solid rgba(128,128,128,.25);padding-top:12px;', null, readEl);
      if (m.folder === 'drafts') {
        mkBtn(act, '✏️ 繼續編輯', BTN_PRIMARY, function () {
          startCompose({ to: m.to, subject: m.subject, body: m.body }, m.id);
        });
      } else {
        mkBtn(act, '↩️ 回覆', BTN_PRIMARY, function () {
          startCompose(buildReply(m, signature), null);
        });
        mkBtn(act, '↪️ 轉寄', BTN, function () {
          startCompose(buildForward(m, signature), null);
        });
      }
      mkBtn(act, m.read ? '標為未讀' : '標為已讀', BTN, function () {
        m.read = !m.read; persist(); renderAll();
      });
      mkBtn(act, m.starred ? '☆ 取消星號' : '⭐ 加星號', BTN, function () {
        m.starred = !m.starred; persist(); renderAll();
      });
      if (m.folder !== 'spam' && m.folder !== 'sent') {
        mkBtn(act, '🚫 回報垃圾郵件', BTN, function () {
          m.folder = 'spam'; persist(); renderAll();
          notify('郵件', '已移至垃圾郵件', '🚫');
        });
      }
      if (m.folder === 'spam' || m.folder === 'trash') {
        mkBtn(act, '📥 移回收件匣', BTN, function () {
          m.folder = 'inbox'; persist(); renderAll();
        });
      }
      if (m.folder !== 'trash') {
        mkBtn(act, '🗑️ 刪除', BTN_DANGER, function () {
          m.folder = 'trash'; state.selectedId = null;
          persist(); renderAll();
        });
      } else {
        mkBtn(act, '永久刪除', BTN_DANGER, function () {
          messages = messages.filter(function (x) { return x.id !== m.id; });
          state.selectedId = null; persist(); renderAll();
        });
      }
    }
    function startCompose(draft, draftId) {
      state.composing = { to: draft.to || '', cc: draft.cc || '',
        subject: draft.subject || '', body: draft.body || '',
        draftId: draftId || null };
      renderRead();
    }
    function renderCompose() {
      var draft = state.composing;
      h('div', 'font-size:16px;font-weight:700;margin-bottom:4px;',
        draft.draftId ? '編輯草稿' : '撰寫郵件', readEl);
      h('div', 'font-size:12px;opacity:.7;margin-bottom:8px;',
        '本機示意：寄出後存入「寄件備份」，稍後會收到一封模擬回覆。', readEl);
      mkField(readEl, '收件者 *（多位以逗號分隔）');
      var toIn = mkInput(readEl, 'text', draft.to, INPUT + 'width:100%;',
        'name@example.com');
      mkField(readEl, '副本');
      var ccIn = mkInput(readEl, 'text', draft.cc, INPUT + 'width:100%;');
      mkField(readEl, '主旨');
      var subjIn = mkInput(readEl, 'text', draft.subject, INPUT + 'width:100%;');
      mkField(readEl, '內文');
      var bodyIn = h('textarea',
        INPUT + 'width:100%;min-height:220px;resize:vertical;line-height:1.6;',
        null, readEl);
      bodyIn.value = draft.body;
      var warn = h('div', 'color:#dc2626;font-size:12px;margin-top:6px;' +
        'white-space:pre-line;', '', readEl);
      function collect() {
        return { to: toIn.value, cc: ccIn.value, subject: subjIn.value,
          body: bodyIn.value };
      }
      var row = h('div', 'display:flex;gap:8px;margin-top:12px;' +
        'justify-content:flex-end;flex-wrap:wrap;', null, readEl);
      mkBtn(row, '捨棄', BTN_DANGER, function () {
        state.composing = null; renderRead();
      });
      mkBtn(row, '存為草稿', BTN, function () {
        var c = collect();
        saveDraft(c);
        state.composing = null; state.folder = 'drafts'; renderAll();
        notify('郵件', '草稿已儲存', '📝');
      });
      mkBtn(row, '📤 寄出（示意）', BTN_PRIMARY, function () {
        var c = collect();
        var errors = validateRecipients(c.to);
        if (c.cc) errors = errors.concat(validateRecipients(c.cc)
          .map(function (e) { return '副本' + e; }));
        if (!trim(c.subject) && !trim(c.body)) {
          errors.push('主旨與內文不可同時空白');
        }
        if (errors.length) { warn.textContent = errors.join('\n'); return; }
        sendMail(c);
      });
      setTimeout(function () { (draft.to ? subjIn : toIn).focus(); }, 30);
    }
    function saveDraft(c) {
      var draftId = state.composing && state.composing.draftId;
      var msg = normalizeMessage({
        id: draftId || uid('mail'), folder: 'drafts',
        from: 'me@kavalan.local', fromName: '我',
        to: c.to, cc: c.cc, subject: c.subject || '（無主旨）',
        body: c.body, ts: Date.now(), read: true
      });
      var found = false;
      messages = messages.map(function (m) {
        if (m.id === msg.id) { found = true; return msg; }
        return m;
      });
      if (!found) messages.unshift(msg);
      persist();
      return msg;
    }
    function sendMail(c) {
      var draftId = state.composing && state.composing.draftId;
      var sent = normalizeMessage({
        id: uid('mail'), folder: 'sent',
        from: 'me@kavalan.local', fromName: '我',
        to: c.to, cc: c.cc, subject: c.subject || '（無主旨）',
        body: appendSignature(c.body, signature),
        ts: Date.now(), read: true
      });
      if (draftId) {
        messages = messages.filter(function (m) { return m.id !== draftId; });
      }
      messages.unshift(sent);
      persist();
      state.composing = null;
      state.folder = 'sent';
      state.selectedId = sent.id;
      renderAll();
      notify('郵件', '已寄出（本機示意）：' + sent.subject, '✉️');
      var delay = 3500 + (hashStr(sent.subject) % 4000);
      setTimeout(function () {
        var reply = makeSimulatedReply(sent, Date.now());
        var applied = applyRules([reply], rules);
        var fresh = loadMail();
        fresh.unshift(applied.messages[0]);
        saveMail(fresh);
        messages = fresh;
        notify('📥 新郵件（模擬回覆）', reply.subject, '✉️');
        mailRefreshers.slice().forEach(function (fn) {
          try { fn(); } catch (e) { /* window closed */ }
        });
      }, delay);
    }
    function showRules() {
      var sheet = openSheet(win, '篩選規則');
      h('div', 'font-size:12px;opacity:.8;margin-bottom:8px;',
        '規則依序套用於新郵件（模擬回覆）與手動「套用到全部」。' +
        '例：寄件者含 newsletter@ → 加標籤「訂閱」。', sheet.box);
      var listBox = h('div', null, null, sheet.box);
      function renderRules() {
        clearEl(listBox);
        if (!rules.length) emptyHint(listBox, '尚無規則。');
        rules.forEach(function (rule) {
          var row = h('div', PANEL + 'margin-bottom:6px;display:flex;gap:8px;' +
            'align-items:center;flex-wrap:wrap;', null, listBox);
          var check = mkInput(row, 'checkbox', null, 'margin:0;');
          check.checked = rule.enabled;
          check.addEventListener('change', function () {
            rule.enabled = check.checked; saveMailRules(rules);
          });
          var fieldLabel = { from: '寄件者', subject: '主旨', body: '內文' }[rule.field];
          var actionLabel = { tag: '加標籤', move: '移至', star: '加星號',
            markRead: '標為已讀' }[rule.action];
          h('span', 'flex:1;', fieldLabel + '含「' + rule.contains + '」→ ' +
            actionLabel + (rule.value ? '「' + rule.value + '」' : ''), row);
          mkBtn(row, '刪除', BTN_DANGER, function () {
            rules = rules.filter(function (r) { return r.id !== rule.id; });
            saveMailRules(rules); renderRules();
          });
        });
      }
      renderRules();
      h('div', 'font-weight:700;margin:12px 0 4px;', '新增規則', sheet.box);
      var formRow = h('div', 'display:flex;gap:6px;flex-wrap:wrap;', null, sheet.box);
      var fieldSel = mkSelect(formRow, [
        { value: 'from', label: '寄件者含' },
        { value: 'subject', label: '主旨含' },
        { value: 'body', label: '內文含' }
      ], 'from', INPUT);
      var containsIn = mkInput(formRow, 'text', '', INPUT + 'flex:1;min-width:120px;',
        '關鍵字');
      var actionSel = mkSelect(formRow, [
        { value: 'tag', label: '加標籤' },
        { value: 'move', label: '移至資料夾' },
        { value: 'star', label: '加星號' },
        { value: 'markRead', label: '標為已讀' }
      ], 'tag', INPUT);
      var valueIn = mkInput(formRow, 'text', '', INPUT + 'width:110px;',
        '標籤/資料夾 id');
      var btnRow = h('div', 'display:flex;gap:8px;justify-content:flex-end;' +
        'margin-top:12px;flex-wrap:wrap;', null, sheet.box);
      mkBtn(btnRow, '套用到全部郵件', BTN, function () {
        var result = applyRules(messages, rules);
        messages = result.messages; persist(); renderAll();
        notify('郵件', '規則套用完成，' + result.changed + ' 封郵件被調整', '✉️');
        sheet.close();
      });
      mkBtn(btnRow, '新增規則', BTN_PRIMARY, function () {
        if (!trim(containsIn.value)) return;
        rules.push(normalizeRule({ field: fieldSel.value,
          contains: containsIn.value, action: actionSel.value,
          value: valueIn.value }));
        saveMailRules(rules); renderRules();
        containsIn.value = ''; valueIn.value = '';
      });
    }
    function editSignature() {
      var sheet = openSheet(win, '簽名檔設定');
      h('div', 'font-size:12px;opacity:.8;margin-bottom:6px;',
        '寄出時自動附加在內文結尾（若內文已有簽名則不重複附加）。', sheet.box);
      var ta = h('textarea', INPUT + 'width:100%;min-height:110px;', null, sheet.box);
      ta.value = signature;
      var row = h('div', 'display:flex;gap:8px;justify-content:flex-end;' +
        'margin-top:10px;', null, sheet.box);
      mkBtn(row, '取消', BTN, sheet.close);
      mkBtn(row, '儲存', BTN_PRIMARY, function () {
        signature = ta.value;
        sSet(MAIL_SIG_KEY, signature);
        sheet.close();
        notify('郵件', '簽名檔已儲存', '✉️');
      });
    }
    function exportAll() {
      var text = exportMbox(messages);
      var path = '/home/user/Documents/mailbox.mbox';
      var saved = false;
      try { ensureDir('/home/user/Documents'); fsWrite(path, text); saved = true; }
      catch (e) { /* download only */ }
      downloadText('mailbox.mbox', text, 'text/plain;charset=utf-8');
      notify('郵件', '已匯出 ' + messages.length + ' 封郵件（mbox 格式）' +
        (saved ? '至 ' + path : ''), '✉️');
    }
    function renderAll() { renderSide(); renderList(); renderRead(); }
    var refresher = function () {
      messages = loadMail();
      renderAll();
    };
    mailRefreshers.push(refresher);
    if (win.onClose) {
      win.onClose(function () {
        mailRefreshers = mailRefreshers.filter(function (f) {
          return f !== refresher;
        });
      });
    }
    if (args && args.composeTo) {
      state.composing = {
        to: args.composeName
          ? args.composeName + ' <' + args.composeTo + '>' : args.composeTo,
        cc: '', subject: args.composeSubject || '', body: '', draftId: null
      };
    }
    renderAll();
  }

  /* ====================================================================== */
  /* 4. NOTES PRO — logic                                                   */
  /* ====================================================================== */

  var NOTES_KEY = 'os2:notes';
  var NOTE_COLORS = ['#fef9c3', '#dbeafe', '#dcfce7', '#fce7f3', '#ffedd5',
    '#ede9fe', '#e0e7ff', '#f1f5f9'];
  var NOTE_VERSION_CAP = 20;

  function normalizeNote(raw) {
    raw = raw || {};
    var now = Date.now();
    var versions = isArr(raw.versions) ? raw.versions.slice(0, NOTE_VERSION_CAP)
      .map(function (v) {
        return { ts: v.ts || now, title: String(v.title || ''),
          body: String(v.body || '') };
      }) : [];
    return {
      id: raw.id || uid('note'),
      title: trim(raw.title) || '（無標題）',
      body: String(raw.body || ''),
      tags: uniq((isArr(raw.tags) ? raw.tags
        : String(raw.tags || '').split(/[,，、]/)).map(trim).filter(Boolean)),
      pinned: !!raw.pinned,
      color: NOTE_COLORS.indexOf(raw.color) >= 0 ? raw.color : NOTE_COLORS[0],
      created: raw.created || now,
      updated: raw.updated || now,
      deletedAt: raw.deletedAt || null,
      versions: versions
    };
  }
  function activeNotes(notes) {
    return (notes || []).filter(function (n) { return !n.deletedAt; });
  }
  function trashedNotes(notes) {
    return (notes || []).filter(function (n) { return !!n.deletedAt; });
  }
  function sortNotes(notes) {
    return (notes || []).slice().sort(function (a, b) {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return (b.updated || 0) - (a.updated || 0);
    });
  }
  function searchNotes(notes, query, tag) {
    var q = trim(query).toLowerCase();
    var list = (notes || []).filter(function (n) {
      if (tag && (n.tags || []).indexOf(tag) < 0) return false;
      if (!q) return true;
      return containsCI(n.title, q) || containsCI(n.body, q) ||
        (n.tags || []).some(function (t) { return containsCI(t, q); });
    });
    return sortNotes(list);
  }
  function allNoteTags(notes) {
    var counts = {};
    activeNotes(notes).forEach(function (n) {
      (n.tags || []).forEach(function (t) { counts[t] = (counts[t] || 0) + 1; });
    });
    return Object.keys(counts).sort().map(function (t) {
      return { tag: t, count: counts[t] };
    });
  }
  /* Word count that makes sense for zh-TW: CJK chars count individually,
     latin/digit runs count as words. */
  function wordCount(text) {
    var s = String(text || '');
    var cjk = (s.match(/[一-鿿぀-ヿ가-힯]/g) || []).length;
    var latin = (s.replace(/[一-鿿぀-ヿ가-힯]/g, ' ')
      .match(/[A-Za-z0-9]+(?:['-][A-Za-z0-9]+)*/g) || []).length;
    return { total: cjk + latin, cjk: cjk, latin: latin,
      chars: s.length, lines: s ? s.split('\n').length : 0,
      readingMin: Math.max(1, Math.round((cjk + latin) / 400)) };
  }
  function extractHashtags(body) {
    var found = String(body || '').match(/#([^\s#，。、；：！？,.!?;:]{1,20})/g) || [];
    return uniq(found.map(function (t) { return t.slice(1); }));
  }
  function noteExcerpt(note, maxLen) {
    var text = String(note.body || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/[#>*`\-|\[\]()]/g, ' ')
      .replace(/\s+/g, ' ');
    text = trim(text);
    maxLen = maxLen || 90;
    return text.length > maxLen ? text.slice(0, maxLen) + '…' : text;
  }
  /* Snapshot current title/body into version history (capped). */
  function pushVersion(note, ts) {
    var copy = normalizeNote(clone(note));
    var last = copy.versions[0];
    if (last && last.title === copy.title && last.body === copy.body) {
      return copy; /* no change, skip duplicate snapshot */
    }
    copy.versions.unshift({ ts: ts || Date.now(), title: copy.title,
      body: copy.body });
    copy.versions = copy.versions.slice(0, NOTE_VERSION_CAP);
    return copy;
  }
  function restoreVersion(note, index) {
    var copy = normalizeNote(clone(note));
    var version = copy.versions[index];
    if (!version) return copy;
    copy = pushVersion(copy); /* keep current state recoverable */
    copy.title = version.title;
    copy.body = version.body;
    copy.updated = Date.now();
    return copy;
  }
  /* Line-level diff summary via LCS (inputs capped for safety). */
  function diffSummary(oldText, newText) {
    var a = String(oldText || '').split('\n').slice(0, 400);
    var b = String(newText || '').split('\n').slice(0, 400);
    var dp = [], i, j;
    for (i = 0; i <= a.length; i++) dp.push(new Array(b.length + 1).fill(0));
    for (i = a.length - 1; i >= 0; i--) {
      for (j = b.length - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    var common = dp[0][0];
    return { added: b.length - common, removed: a.length - common,
      unchanged: common };
  }
  function trashNote(note, ts) {
    var copy = normalizeNote(clone(note));
    copy.deletedAt = ts || Date.now();
    return copy;
  }
  function restoreNote(note) {
    var copy = normalizeNote(clone(note));
    copy.deletedAt = null;
    copy.updated = Date.now();
    return copy;
  }
  function purgeOldTrash(notes, nowTs, maxAgeDays) {
    var cutoff = (nowTs || Date.now()) - (maxAgeDays || 30) * 86400000;
    return (notes || []).filter(function (n) {
      return !n.deletedAt || n.deletedAt > cutoff;
    });
  }
  function noteStats(notes) {
    var active = activeNotes(notes);
    var totalWords = 0, pinned = 0;
    active.forEach(function (n) {
      totalWords += wordCount(n.body).total;
      if (n.pinned) pinned += 1;
    });
    return { total: active.length, trashed: trashedNotes(notes).length,
      pinned: pinned, totalWords: totalWords,
      tags: allNoteTags(notes).length };
  }

  /* ---- Markdown-lite renderer (own implementation) ----
     Blocks: headings, hr, blockquote, fenced code, tables, lists
     (ul/ol/checklist, one nesting level via indent), paragraphs.
     Inline: code, bold, italic, strikethrough, links, images.
     All raw HTML is escaped first; link hrefs are allow-listed. */
  function mdInline(text) {
    var placeholders = [];
    function stash(html) {
      placeholders.push(html);
      return '\u0001' + (placeholders.length - 1) + '\u0002';
    }
    var s = esc(text);
    s = s.replace(/`([^`\n]+)`/g, function (m, code) {
      return stash('<code style="background:rgba(128,128,128,.22);' +
        'padding:1px 5px;border-radius:4px;font-family:monospace;' +
        'font-size:.92em;">' + code + '</code>');
    });
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, function (m, alt, url) {
      if (!/^https?:\/\//i.test(url)) return m;
      return stash('<img alt="' + alt + '" src="' + url +
        '" style="max-width:100%;border-radius:6px;">');
    });
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (m, label, url) {
      if (!/^(https?:\/\/|mailto:|#|\/)/i.test(url)) return label;
      return stash('<a href="' + url + '" target="_blank" rel="noopener" ' +
        'style="color:#2563eb;">' + mdInlineEmphasis(label) + '</a>');
    });
    s = mdInlineEmphasis(s);
    s = s.replace(/\u0001(\d+)\u0002/g, function (m, i) {
      return placeholders[+i] || '';
    });
    return s;
  }
  function mdInlineEmphasis(s) {
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^_])_([^_\n]+)_/g, '$1<em>$2</em>');
    return s;
  }
  function isTableSeparator(line) {
    return /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.indexOf('-') >= 0 &&
      line.indexOf('|') >= 0;
  }
  function splitTableRow(line) {
    var s = trim(line);
    if (s.charAt(0) === '|') s = s.slice(1);
    if (s.charAt(s.length - 1) === '|') s = s.slice(0, -1);
    return s.split('|').map(trim);
  }
  function renderMarkdown(md) {
    var lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
    var html = [], i = 0;
    function isBlank(l) { return /^\s*$/.test(l); }
    while (i < lines.length) {
      var line = lines[i];
      if (isBlank(line)) { i += 1; continue; }
      /* fenced code */
      var fence = /^\s*```(\w*)\s*$/.exec(line);
      if (fence) {
        var codeLines = [];
        i += 1;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
          codeLines.push(lines[i]); i += 1;
        }
        i += 1; /* closing fence */
        html.push('<pre style="background:rgba(128,128,128,.16);' +
          'padding:10px;border-radius:7px;overflow:auto;' +
          'font-family:monospace;font-size:12.5px;line-height:1.5;">' +
          (fence[1] ? '<div style="opacity:.55;font-size:11px;">' +
            esc(fence[1]) + '</div>' : '') +
          esc(codeLines.join('\n')) + '</pre>');
        continue;
      }
      /* heading */
      var heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        var level = heading[1].length;
        var sizes = { 1: 24, 2: 20, 3: 17, 4: 15, 5: 14, 6: 13 };
        html.push('<h' + level + ' style="font-size:' + sizes[level] +
          'px;margin:14px 0 6px;line-height:1.3;">' +
          mdInline(heading[2]) + '</h' + level + '>');
        i += 1; continue;
      }
      /* horizontal rule */
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
        html.push('<hr style="border:none;border-top:1px solid ' +
          'rgba(128,128,128,.4);margin:14px 0;">');
        i += 1; continue;
      }
      /* table */
      if (line.indexOf('|') >= 0 && i + 1 < lines.length &&
          isTableSeparator(lines[i + 1])) {
        var headCells = splitTableRow(line);
        var aligns = splitTableRow(lines[i + 1]).map(function (c) {
          if (/^:-+:$/.test(c)) return 'center';
          if (/^-+:$/.test(c)) return 'right';
          return 'left';
        });
        i += 2;
        var rows = [];
        while (i < lines.length && lines[i].indexOf('|') >= 0 &&
               !isBlank(lines[i])) {
          rows.push(splitTableRow(lines[i])); i += 1;
        }
        var table = '<table style="border-collapse:collapse;margin:10px 0;' +
          'font-size:13px;"><thead><tr>';
        headCells.forEach(function (c, idx) {
          table += '<th style="border:1px solid rgba(128,128,128,.4);' +
            'padding:5px 9px;background:rgba(128,128,128,.14);text-align:' +
            (aligns[idx] || 'left') + ';">' + mdInline(c) + '</th>';
        });
        table += '</tr></thead><tbody>';
        rows.forEach(function (row) {
          table += '<tr>';
          headCells.forEach(function (unused, idx) {
            table += '<td style="border:1px solid rgba(128,128,128,.4);' +
              'padding:5px 9px;text-align:' + (aligns[idx] || 'left') + ';">' +
              mdInline(row[idx] || '') + '</td>';
          });
          table += '</tr>';
        });
        table += '</tbody></table>';
        html.push(table);
        continue;
      }
      /* blockquote */
      if (/^\s*>\s?/.test(line)) {
        var quoteLines = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, '')); i += 1;
        }
        html.push('<blockquote style="border-left:4px solid ' +
          'rgba(128,128,128,.55);margin:10px 0;padding:4px 12px;' +
          'opacity:.88;">' + renderMarkdown(quoteLines.join('\n')) +
          '</blockquote>');
        continue;
      }
      /* lists (ul / ol / checklist, indent = nesting level) */
      if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
        var items = [];
        while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
          var m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
          var check = /^\[( |x|X)\]\s+(.*)$/.exec(m[3]);
          items.push({
            indent: m[1].replace(/\t/g, '  ').length,
            ordered: /\d/.test(m[2]),
            checked: check ? check[1].toLowerCase() === 'x' : null,
            text: check ? check[2] : m[3]
          });
          i += 1;
        }
        html.push(renderListItems(items, 0, items[0].indent).html);
        continue;
      }
      /* paragraph: gather until blank or another block starts */
      var para = [line];
      i += 1;
      while (i < lines.length && !isBlank(lines[i]) &&
             !/^(#{1,6})\s+/.test(lines[i]) &&
             !/^\s*```/.test(lines[i]) &&
             !/^\s*>\s?/.test(lines[i]) &&
             !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) &&
             !(lines[i].indexOf('|') >= 0 && i + 1 < lines.length &&
               isTableSeparator(lines[i + 1]))) {
        para.push(lines[i]); i += 1;
      }
      html.push('<p style="margin:7px 0;line-height:1.65;">' +
        para.map(mdInline).join('<br>') + '</p>');
    }
    return html.join('\n');
  }
  function renderListItems(items, start, baseIndent) {
    var ordered = items[start].ordered;
    var tag = ordered ? 'ol' : 'ul';
    var html = '<' + tag + ' style="margin:6px 0;padding-left:22px;' +
      'line-height:1.6;">';
    var i = start;
    while (i < items.length && items[i].indent >= baseIndent) {
      if (items[i].indent > baseIndent) {
        var sub = renderListItems(items, i, items[i].indent);
        html = html.replace(/<\/li>$/, '') + sub.html + '</li>';
        i = sub.next;
        continue;
      }
      var item = items[i];
      if (item.checked !== null) {
        html += '<li style="list-style:none;margin-left:-18px;">' +
          '<input type="checkbox" disabled' + (item.checked ? ' checked' : '') +
          '> <span' + (item.checked
            ? ' style="text-decoration:line-through;opacity:.6;"' : '') + '>' +
          mdInline(item.text) + '</span></li>';
      } else {
        html += '<li>' + mdInline(item.text) + '</li>';
      }
      i += 1;
    }
    html += '</' + tag + '>';
    return { html: html, next: i };
  }

  var NOTE_TEMPLATES = [
    { id: 'meeting', name: '會議記錄', icon: '🤝',
      title: function (d) { return '會議記錄 ' + d; },
      body: function (d) {
        return '# 會議記錄\n\n- 日期：' + d + '\n- 與會者：\n- 主持：\n\n' +
          '## 議程\n\n1. \n2. \n\n## 討論重點\n\n- \n\n' +
          '## 決議\n\n- \n\n## 待辦事項\n\n- [ ] （負責人）事項，期限：\n- [ ] \n';
      } },
    { id: 'diary', name: '日記', icon: '📔',
      title: function (d) { return '日記 ' + d; },
      body: function (d) {
        return '# ' + d + ' 日記\n\n## 今天發生的事\n\n\n\n' +
          '## 心情\n\n（1-10 分）：\n\n## 感謝的三件事\n\n1. \n2. \n3. \n\n' +
          '## 明天的重點\n\n- [ ] \n';
      } },
    { id: 'todo', name: '待辦清單', icon: '✅',
      title: function (d) { return '待辦清單 ' + d; },
      body: function () {
        return '# 待辦清單\n\n## 🔥 重要且緊急\n\n- [ ] \n- [ ] \n\n' +
          '## 📌 重要不緊急\n\n- [ ] \n\n## 🧺 其他\n\n- [ ] \n\n' +
          '> 完成後打勾，週末回顧一次。\n';
      } },
    { id: 'reading', name: '讀書筆記', icon: '📚',
      title: function () { return '讀書筆記：《》'; },
      body: function (d) {
        return '# 《書名》讀書筆記\n\n- 作者：\n- 閱讀日期：' + d +
          '\n- 評分：★★★★☆\n\n## 一句話總結\n\n\n\n## 重點摘錄\n\n' +
          '> 引文……\n\n## 我的想法\n\n- \n\n## 行動清單\n\n- [ ] \n';
      } },
    { id: 'blank', name: '空白筆記', icon: '📄',
      title: function () { return '未命名筆記'; },
      body: function () { return ''; } }
  ];
  function noteFromTemplate(templateId, dateStr) {
    var tpl = NOTE_TEMPLATES.filter(function (t) {
      return t.id === templateId;
    })[0] || NOTE_TEMPLATES[NOTE_TEMPLATES.length - 1];
    var d = dateStr || todayStr();
    return normalizeNote({ title: tpl.title(d), body: tpl.body(d),
      tags: [tpl.name] });
  }
  function noteToMarkdown(note) {
    var n = normalizeNote(note);
    var front = ['---', 'title: ' + n.title,
      'tags: [' + n.tags.join(', ') + ']',
      'created: ' + fmtDateTimeZh(n.created),
      'updated: ' + fmtDateTimeZh(n.updated), '---', ''].join('\n');
    var body = n.body;
    if (!/^#\s/.test(body)) body = '# ' + n.title + '\n\n' + body;
    return front + body + (body.endsWith('\n') ? '' : '\n');
  }
  function parseImportedMarkdown(text, fallbackTitle) {
    var s = String(text || '');
    var title = '', tags = [];
    var fm = /^---\n([\s\S]*?)\n---\n?/.exec(s);
    if (fm) {
      fm[1].split('\n').forEach(function (line) {
        var kv = /^(\w+):\s*(.*)$/.exec(line);
        if (!kv) return;
        if (kv[1] === 'title') title = trim(kv[2]);
        if (kv[1] === 'tags') {
          tags = kv[2].replace(/^\[|\]$/g, '').split(',')
            .map(trim).filter(Boolean);
        }
      });
      s = s.slice(fm[0].length);
    }
    if (!title) {
      var heading = /^#\s+(.+)$/m.exec(s);
      title = heading ? trim(heading[1]) : (fallbackTitle || '匯入的筆記');
    }
    return normalizeNote({ title: title, body: s.replace(/^\n+/, ''),
      tags: tags });
  }
  function seedNotes(nowTs) {
    var now = nowTs || Date.now(), D = 86400000;
    var welcome = normalizeNote({
      title: '歡迎使用筆記 Pro', pinned: true, color: NOTE_COLORS[1],
      tags: ['教學'],
      body: '# 歡迎使用筆記 Pro 🗒️\n\n這是支援 **Markdown** 的筆記 app，' +
        '左邊寫、右邊即時預覽。\n\n## 支援語法\n\n' +
        '- **粗體**、*斜體*、~~刪除線~~、`行內程式碼`\n' +
        '- [連結](https://example.com)\n- 清單與巢狀清單\n' +
        '  - 像這樣縮排\n- [x] 已完成的待辦\n- [ ] 還沒完成的待辦\n\n' +
        '> 引用區塊長這樣。\n\n' +
        '| 功能 | 說明 |\n|---|---|\n| 版本歷史 | 每篇保留 20 份快照 |\n' +
        '| 匯出 | 存成 .md 到 Documents |\n\n' +
        '```js\nconst hello = "WhiskyBoss";\n```\n',
      created: now - 3 * D, updated: now - 2 * 3600000
    });
    var trip = normalizeNote({
      title: '宜蘭週末小旅行計畫', color: NOTE_COLORS[2], tags: ['旅遊', '計畫'],
      body: '# 宜蘭週末小旅行\n\n## 第一天\n\n- [ ] 礁溪溫泉公園泡腳\n' +
        '- [ ] 渭水之丘看海\n- [x] 訂好羅東民宿\n\n## 第二天\n\n' +
        '- [ ] 太平山蹦蹦車（早點去排隊）\n- [ ] 鳩之澤溫泉煮蛋\n\n' +
        '> 記得帶泳衣與毛巾。\n',
      created: now - 2 * D, updated: now - 5 * 3600000
    });
    var meeting = noteFromTemplate('meeting', todayStr());
    meeting.body = meeting.body
      .replace('- 與會者：', '- 與會者：王小明、陳美玲、吳俊傑')
      .replace('## 決議\n\n- ', '## 決議\n\n- 週四里程碑檢視照常舉行');
    meeting.created = now - D; meeting.updated = now - D;
    var reading = noteFromTemplate('reading', todayStr());
    reading.title = '讀書筆記：《深度工作》';
    reading.body = reading.body.replace('《書名》', '《深度工作》')
      .replace('- 作者：', '- 作者：Cal Newport');
    reading.created = now - 5 * D; reading.updated = now - 4 * D;
    return [welcome, trip, meeting, reading];
  }
  function loadNotes() {
    var stored = sGet(NOTES_KEY, null);
    if (isArr(stored)) return purgeOldTrash(stored.map(normalizeNote));
    var seeded = seedNotes();
    sSet(NOTES_KEY, seeded);
    return seeded;
  }
  function saveNotes(notes) {
    sSet(NOTES_KEY, (notes || []).map(normalizeNote));
    emit('os2:notes:changed', { count: activeNotes(notes).length });
  }

  /* ---- Notes UI ---- */
  function openNotes(args, win) {
    var notes = loadNotes();
    var state = { query: '', tag: '', showTrash: false, selectedId: null,
      previewMode: 'split' };
    var saveTimer = null;
    win.body.style.position = 'relative';
    win.body.style.display = 'flex';
    win.body.style.flexDirection = 'column';
    win.body.style.overflow = 'hidden';
    win.body.style.fontSize = '13px';

    var toolbar = h('div',
      'display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:8px;' +
      'border-bottom:1px solid rgba(128,128,128,.3);', null, win.body);
    h('div', 'font-weight:700;font-size:16px;', '🗒️ 筆記 Pro', toolbar);
    var searchIn = mkInput(toolbar, 'search', '', INPUT + 'width:170px;',
      '搜尋標題/內容/標籤…');
    searchIn.addEventListener('input', function () {
      state.query = searchIn.value; renderList();
    });
    var templateSel = mkSelect(toolbar,
      [{ value: '', label: '＋ 從範本新增…' }].concat(
        NOTE_TEMPLATES.map(function (t) {
          return { value: t.id, label: t.icon + ' ' + t.name };
        })), '', INPUT);
    templateSel.addEventListener('change', function () {
      if (!templateSel.value) return;
      var note = noteFromTemplate(templateSel.value);
      notes.unshift(note);
      state.selectedId = note.id; state.showTrash = false;
      templateSel.value = '';
      persist(); renderAll();
    });
    var trashBtn = mkBtn(toolbar, '🗑️ 垃圾桶', BTN, function () {
      state.showTrash = !state.showTrash;
      state.selectedId = null;
      renderAll();
    });
    h('div', 'flex:1;', null, toolbar);
    mkBtn(toolbar, '匯入 .md', BTN, importNote);
    mkBtn(toolbar, '＋ 新增筆記', BTN_PRIMARY, function () {
      var note = normalizeNote({ title: '未命名筆記', body: '' });
      notes.unshift(note);
      state.selectedId = note.id; state.showTrash = false;
      persist(); renderAll();
    });

    var bodyRow = h('div', 'flex:1;display:flex;min-height:0;', null, win.body);
    var left = h('div',
      'width:272px;flex:none;border-right:1px solid rgba(128,128,128,.3);' +
      'display:flex;flex-direction:column;min-height:0;', null, bodyRow);
    var tagBar = h('div', 'padding:6px 8px;border-bottom:1px solid ' +
      'rgba(128,128,128,.2);display:flex;flex-wrap:wrap;gap:2px;', null, left);
    var listEl = h('div', 'flex:1;overflow:auto;padding:6px;', null, left);
    var editorEl = h('div', 'flex:1;display:flex;flex-direction:column;' +
      'min-width:0;min-height:0;', null, bodyRow);
    var statusBar = h('div',
      'padding:5px 10px;border-top:1px solid rgba(128,128,128,.3);' +
      'font-size:12px;opacity:.85;', '', win.body);

    function persist() { saveNotes(notes); }
    function selected() {
      return notes.filter(function (n) { return n.id === state.selectedId; })[0]
        || null;
    }
    function replaceNote(updated) {
      notes = notes.map(function (n) {
        return n.id === updated.id ? updated : n;
      });
    }
    function renderTags() {
      clearEl(tagBar);
      function chip(label, value) {
        mkBtn(tagBar, label,
          BTN + 'padding:2px 8px;font-size:12px;' +
          (state.tag === value
            ? 'background:#2563eb;color:#fff;border-color:#2563eb;' : ''),
          function () { state.tag = value; renderAll(); });
      }
      chip('全部標籤', '');
      allNoteTags(notes).forEach(function (t) {
        chip(t.tag + ' ' + t.count, t.tag);
      });
      trashBtn.textContent = state.showTrash
        ? '← 回到筆記' : '🗑️ 垃圾桶（' + trashedNotes(notes).length + '）';
      trashBtn.style.background = state.showTrash
        ? '#dc2626' : 'rgba(128,128,128,.12)';
      trashBtn.style.color = state.showTrash ? '#fff' : 'inherit';
    }
    function renderList() {
      clearEl(listEl);
      var pool = state.showTrash ? trashedNotes(notes) : activeNotes(notes);
      var list = searchNotes(pool, state.query, state.showTrash ? '' : state.tag);
      if (!list.length) {
        emptyHint(listEl, state.showTrash
          ? '垃圾桶是空的。刪除的筆記會保留 30 天。' : '沒有符合的筆記。');
      }
      list.forEach(function (n) {
        var card = h('div',
          'border-radius:8px;padding:9px 10px;margin:5px 0;cursor:pointer;' +
          'color:#1f2937;background:' + n.color + ';' +
          (n.id === state.selectedId
            ? 'outline:2px solid #2563eb;' : 'outline:1px solid rgba(0,0,0,.12);'),
          null, listEl);
        h('div', 'font-weight:700;overflow:hidden;text-overflow:ellipsis;' +
          'white-space:nowrap;',
          (n.pinned ? '📌 ' : '') + n.title, card);
        var excerpt = noteExcerpt(n);
        if (excerpt) {
          h('div', 'font-size:12px;opacity:.72;margin-top:2px;overflow:hidden;' +
            'display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;',
            excerpt, card);
        }
        var meta = h('div', 'font-size:11px;opacity:.65;margin-top:5px;' +
          'display:flex;gap:6px;flex-wrap:wrap;', null, card);
        h('span', null, fmtDateTimeZh(n.deletedAt || n.updated), meta);
        h('span', null, wordCount(n.body).total + ' 字', meta);
        n.tags.forEach(function (t) { h('span', null, '#' + t, meta); });
        card.addEventListener('click', function () {
          flushSave();
          state.selectedId = n.id;
          renderList(); renderEditor();
        });
      });
      var stats = noteStats(notes);
      statusBar.textContent = '共 ' + stats.total + ' 篇筆記（釘選 ' +
        stats.pinned + '）· 總字數 ' + stats.totalWords + ' · 標籤 ' +
        stats.tags + ' 個 · 垃圾桶 ' + stats.trashed + ' 篇';
    }
    var editorRefs = null;
    function flushSave() {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      if (editorRefs) editorRefs.save(false);
    }
    function renderEditor() {
      clearEl(editorEl);
      editorRefs = null;
      var note = selected();
      if (!note) {
        emptyHint(editorEl, state.showTrash
          ? '選擇一篇已刪除的筆記以還原或永久刪除。'
          : '從左側選擇筆記，或新增一篇。');
        return;
      }
      var head = h('div',
        'display:flex;gap:6px;align-items:center;padding:8px 10px;' +
        'border-bottom:1px solid rgba(128,128,128,.25);flex-wrap:wrap;',
        null, editorEl);
      var titleIn = mkInput(head, 'text', note.title,
        INPUT + 'flex:1;min-width:160px;font-size:16px;font-weight:700;' +
        'border-color:transparent;background:transparent;');
      titleIn.placeholder = '筆記標題';
      var modeBtns = {};
      [['edit', '編輯'], ['split', '分割'], ['preview', '預覽']]
        .forEach(function (pair) {
          modeBtns[pair[0]] = mkBtn(head, pair[1], BTN, function () {
            state.previewMode = pair[0]; renderEditor();
          });
        });
      Object.keys(modeBtns).forEach(function (k) {
        if (k === state.previewMode) {
          modeBtns[k].style.background = '#2563eb';
          modeBtns[k].style.color = '#fff';
        }
      });
      if (state.showTrash) {
        mkBtn(head, '↩️ 還原', BTN_PRIMARY, function () {
          replaceNote(restoreNote(note));
          state.showTrash = false; persist(); renderAll();
          notify('筆記 Pro', '已還原「' + note.title + '」', '🗒️');
        });
        mkBtn(head, '永久刪除', BTN_DANGER, function () {
          notes = notes.filter(function (n) { return n.id !== note.id; });
          state.selectedId = null; persist(); renderAll();
        });
      } else {
        mkBtn(head, note.pinned ? '📌 取消釘選' : '📌 釘選', BTN, function () {
          flushSave();
          var cur = selected();
          cur.pinned = !cur.pinned;
          persist(); renderAll();
        });
        mkBtn(head, '🕘 版本歷史', BTN, function () { showHistory(note.id); });
        mkBtn(head, '匯出 .md', BTN, function () { exportNote(note.id); });
        mkBtn(head, '🗑️ 刪除', BTN_DANGER, function () {
          flushSave();
          replaceNote(trashNote(selected()));
          state.selectedId = null; persist(); renderAll();
          notify('筆記 Pro', '已移至垃圾桶（保留 30 天）', '🗑️');
        });
      }
      var metaRow = h('div',
        'display:flex;gap:6px;align-items:center;padding:6px 10px;' +
        'border-bottom:1px solid rgba(128,128,128,.18);flex-wrap:wrap;',
        null, editorEl);
      h('span', 'font-size:12px;opacity:.7;', '標籤', metaRow);
      var tagsIn = mkInput(metaRow, 'text', note.tags.join(', '),
        INPUT + 'width:200px;padding:4px 7px;', '逗號分隔');
      h('span', 'font-size:12px;opacity:.7;margin-left:6px;', '顏色', metaRow);
      NOTE_COLORS.forEach(function (col) {
        var sw = h('button',
          'width:20px;height:20px;border-radius:50%;cursor:pointer;' +
          'background:' + col + ';border:2px solid ' +
          (col === note.color ? '#2563eb' : 'rgba(128,128,128,.5)') + ';',
          null, metaRow);
        sw.addEventListener('click', function () {
          flushSave();
          selected().color = col;
          persist(); renderAll();
        });
      });
      var wordEl = h('span', 'font-size:12px;opacity:.7;margin-left:auto;',
        '', metaRow);

      var mdBar = h('div',
        'display:flex;gap:4px;flex-wrap:wrap;padding:5px 10px;' +
        'border-bottom:1px solid rgba(128,128,128,.18);', null, editorEl);
      var panes = h('div', 'flex:1;display:flex;min-height:0;', null, editorEl);
      var editPane = h('div', 'flex:1;display:flex;min-width:0;', null, panes);
      var bodyIn = h('textarea',
        'flex:1;resize:none;border:none;outline:none;padding:12px;' +
        'font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13.5px;' +
        'line-height:1.65;background:transparent;color:inherit;' +
        'box-sizing:border-box;', null, editPane);
      bodyIn.value = note.body;
      bodyIn.placeholder = '用 Markdown 寫點什麼…（# 標題、**粗體**、- [ ] 待辦）';
      bodyIn.readOnly = state.showTrash;
      var previewPane = h('div',
        'flex:1;overflow:auto;padding:6px 16px;min-width:0;' +
        'border-left:1px solid rgba(128,128,128,.25);' +
        'background:rgba(128,128,128,.04);box-sizing:border-box;', null, panes);
      function syncPanes() {
        editPane.style.display = state.previewMode === 'preview' ? 'none' : 'flex';
        previewPane.style.display = state.previewMode === 'edit' ? 'none' : 'block';
        previewPane.innerHTML = renderMarkdown(bodyIn.value) ||
          '<p style="opacity:.5;">（預覽區：開始輸入後即時顯示）</p>';
        var wc = wordCount(bodyIn.value);
        wordEl.textContent = wc.total + ' 字 · ' + wc.lines + ' 行 · 閱讀約 ' +
          wc.readingMin + ' 分鐘';
      }
      function insertAround(before, after, placeholder) {
        var start = bodyIn.selectionStart, end = bodyIn.selectionEnd;
        var sel = bodyIn.value.slice(start, end) || placeholder;
        bodyIn.value = bodyIn.value.slice(0, start) + before + sel + after +
          bodyIn.value.slice(end);
        bodyIn.focus();
        bodyIn.selectionStart = start + before.length;
        bodyIn.selectionEnd = start + before.length + sel.length;
        onEdit();
      }
      function insertLinePrefix(prefix) {
        var start = bodyIn.selectionStart;
        var lineStart = bodyIn.value.lastIndexOf('\n', start - 1) + 1;
        bodyIn.value = bodyIn.value.slice(0, lineStart) + prefix +
          bodyIn.value.slice(lineStart);
        bodyIn.focus();
        bodyIn.selectionStart = bodyIn.selectionEnd = start + prefix.length;
        onEdit();
      }
      [['H2', function () { insertLinePrefix('## '); }, '二級標題'],
       ['B', function () { insertAround('**', '**', '粗體'); }, '粗體'],
       ['I', function () { insertAround('*', '*', '斜體'); }, '斜體'],
       ['S', function () { insertAround('~~', '~~', '刪除線'); }, '刪除線'],
       ['</>', function () { insertAround('`', '`', 'code'); }, '行內程式碼'],
       ['🔗', function () { insertAround('[', '](https://)', '連結文字'); }, '連結'],
       ['• 清單', function () { insertLinePrefix('- '); }, '項目清單'],
       ['1. 清單', function () { insertLinePrefix('1. '); }, '編號清單'],
       ['☑ 待辦', function () { insertLinePrefix('- [ ] '); }, '待辦事項'],
       ['❝ 引用', function () { insertLinePrefix('> '); }, '引用'],
       ['表格', function () {
          insertAround('\n| 欄位 A | 欄位 B |\n|---|---|\n| ', ' |  |\n', '內容');
        }, '插入表格'],
       ['程式碼區塊', function () {
          insertAround('\n```\n', '\n```\n', 'code');
        }, '程式碼區塊'],
       ['分隔線', function () { insertAround('\n---\n', '', ''); }, '分隔線']
      ].forEach(function (pair) {
        mkBtn(mdBar, pair[0], BTN + 'padding:3px 8px;font-size:12px;',
          pair[1], pair[2]);
      });
      mkBtn(mdBar, '📸 立即存版本快照', BTN + 'padding:3px 8px;font-size:12px;',
        function () {
          flushSave();
          var cur = selected();
          var snapped = pushVersion(cur);
          replaceNote(snapped);
          persist(); renderList();
          notify('筆記 Pro', '已儲存版本快照（共 ' + snapped.versions.length +
            ' 份）', '🗒️');
        });

      var dirty = false;
      function save(snapshotIfChanged) {
        if (!dirty && !snapshotIfChanged) return;
        var cur = selected();
        if (!cur) return;
        var changed = cur.title !== trim(titleIn.value) ||
          cur.body !== bodyIn.value;
        if (changed && snapshotIfChanged) {
          replaceNote(pushVersion(cur));
          cur = selected();
        }
        cur.title = trim(titleIn.value) || '（無標題）';
        cur.body = bodyIn.value;
        cur.tags = uniq(tagsIn.value.split(/[,，、]/).map(trim).filter(Boolean)
          .concat(extractHashtags(bodyIn.value).filter(function (t) {
            return t.length <= 12;
          })));
        cur.updated = Date.now();
        dirty = false;
        persist();
        renderList();
      }
      function onEdit() {
        dirty = true;
        syncPanes();
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(function () { save(true); }, 1200);
      }
      titleIn.addEventListener('input', onEdit);
      tagsIn.addEventListener('input', onEdit);
      bodyIn.addEventListener('input', onEdit);
      bodyIn.addEventListener('keydown', function (e) {
        if (e.key === 'Tab') {
          e.preventDefault();
          insertAround('  ', '', '');
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          save(true);
          notify('筆記 Pro', '已儲存', '🗒️');
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
          e.preventDefault();
          insertAround('**', '**', '粗體');
        }
      });
      editorRefs = { save: save };
      syncPanes();
    }
    function showHistory(noteId) {
      flushSave();
      var note = notes.filter(function (n) { return n.id === noteId; })[0];
      if (!note) return;
      var sheet = openSheet(win, '🕘 版本歷史：' + note.title);
      h('div', 'font-size:12px;opacity:.8;margin-bottom:8px;',
        '自動儲存變更前會留下快照，最多保留 ' + NOTE_VERSION_CAP +
        ' 份。還原前目前版本也會先存成快照。', sheet.box);
      if (!note.versions.length) {
        emptyHint(sheet.box, '尚無版本快照。編輯並等待自動儲存，或按「立即存版本快照」。');
        return;
      }
      note.versions.forEach(function (v, idx) {
        var diff = diffSummary(v.body, note.body);
        var row = h('div', PANEL + 'margin-bottom:8px;', null, sheet.box);
        var top = h('div', 'display:flex;gap:8px;align-items:center;', null, row);
        h('span', 'font-weight:700;flex:1;', fmtDateTimeZh(v.ts), top);
        h('span', 'font-size:12px;opacity:.75;',
          '與目前相比：+' + diff.added + ' / -' + diff.removed + ' 行', top);
        mkBtn(top, '還原此版本', BTN_PRIMARY, function () {
          var cur = notes.filter(function (n) { return n.id === noteId; })[0];
          replaceNote(restoreVersion(cur, idx));
          persist(); sheet.close(); renderAll();
          notify('筆記 Pro', '已還原至 ' + fmtDateTimeZh(v.ts) + ' 的版本', '🗒️');
        });
        h('div', 'font-size:12px;opacity:.75;margin-top:4px;white-space:pre-wrap;' +
          'max-height:90px;overflow:auto;',
          (v.title ? '標題：' + v.title + '\n' : '') +
          v.body.slice(0, 400) + (v.body.length > 400 ? '…' : ''), row);
      });
    }
    function exportNote(noteId) {
      flushSave();
      var note = notes.filter(function (n) { return n.id === noteId; })[0];
      if (!note) return;
      var text = noteToMarkdown(note);
      var filename = safeFileName(note.title, 'note') + '.md';
      var path = '/home/user/Documents/' + filename;
      var saved = false;
      try { ensureDir('/home/user/Documents'); fsWrite(path, text); saved = true; }
      catch (e) { /* download only */ }
      downloadText(filename, text, 'text/markdown;charset=utf-8');
      notify('筆記 Pro', '已匯出 ' + filename +
        (saved ? ' 至 ' + path : ''), '🗒️');
    }
    function importNote() {
      var sheet = openSheet(win, '匯入 Markdown 筆記');
      h('div', 'font-size:12px;opacity:.8;margin-bottom:6px;',
        '貼上 .md 內容（支援 front-matter 的 title/tags，' +
        '或以第一個 # 標題作為筆記標題）。', sheet.box);
      mkField(sheet.box, '備用標題（內容無標題時使用）');
      var titleIn = mkInput(sheet.box, 'text', '', INPUT + 'width:100%;');
      mkField(sheet.box, 'Markdown 內容');
      var ta = h('textarea', INPUT + 'width:100%;min-height:180px;' +
        'font-family:monospace;font-size:12px;', null, sheet.box);
      var msg = h('div', 'font-size:12px;margin-top:6px;color:#dc2626;', '',
        sheet.box);
      var row = h('div', 'display:flex;gap:8px;justify-content:flex-end;' +
        'margin-top:10px;', null, sheet.box);
      mkBtn(row, '取消', BTN, sheet.close);
      mkBtn(row, '匯入', BTN_PRIMARY, function () {
        if (!trim(ta.value)) { msg.textContent = '內容不可空白。'; return; }
        var note = parseImportedMarkdown(ta.value, trim(titleIn.value));
        notes.unshift(note);
        state.selectedId = note.id; state.showTrash = false;
        persist(); sheet.close(); renderAll();
        notify('筆記 Pro', '已匯入「' + note.title + '」', '🗒️');
      });
    }
    function renderAll() { renderTags(); renderList(); renderEditor(); }
    if (win.onClose) win.onClose(function () { flushSave(); });
    var first = sortNotes(activeNotes(notes))[0];
    if (args && args.noteId) state.selectedId = args.noteId;
    else if (first) state.selectedId = first.id;
    renderAll();
  }

  /* ============================ exports ============================ */

  KOS.os2 = KOS.os2 || {};
  KOS.os2.appsA = {
    calendar: {
      CATEGORIES: CAL_CATEGORIES, COLORS: CAL_COLORS,
      REPEAT_LABELS: REPEAT_LABELS, HOLIDAYS_TW: HOLIDAYS_TW,
      holidaysOn: holidaysOn, holidaysInRange: holidaysInRange,
      normalizeEvent: normalizeEvent, validateEvent: validateEvent,
      expandEvents: expandEvents, eventsOnDate: eventsOnDate,
      searchEvents: searchEvents, findConflicts: findConflicts,
      conflictsForCandidate: conflictsForCandidate,
      calendarStats: calendarStats, remindersDue: remindersDue,
      nextUpcoming: nextUpcoming,
      generateICS: generateICS, parseICS: parseICS,
      seedEvents: seedEvents, loadEvents: loadEvents, saveEvents: saveEvents,
      open: openCalendar
    },
    contacts: {
      normalizeContact: normalizeContact, validateContact: validateContact,
      validateEmail: validateEmail, validatePhoneTW: validatePhoneTW,
      normalizePhoneTW: normalizePhoneTW, formatPhoneTW: formatPhoneTW,
      phoneKindTW: phoneKindTW,
      searchContacts: searchContacts, filterContacts: filterContacts,
      sortContacts: sortContacts, allContactTags: allContactTags,
      nextBirthday: nextBirthday, upcomingBirthdays: upcomingBirthdays,
      findDuplicates: findDuplicates, mergeContacts: mergeContacts,
      normalizeGroup: normalizeGroup, addGroup: addGroup,
      removeGroup: removeGroup, setGroupMember: setGroupMember,
      pruneGroups: pruneGroups, contactStats: contactStats,
      contactToVCard: contactToVCard, contactsToVCard: contactsToVCard,
      parseVCards: parseVCards,
      seedContacts: seedContacts, loadContacts: loadContacts,
      saveContacts: saveContacts, loadGroups: loadGroups,
      saveGroups: saveGroups, open: openContacts
    },
    mail: {
      FOLDERS: MAIL_FOLDERS, LABELS: MAIL_LABELS,
      normalizeMessage: normalizeMessage, folderMessages: folderMessages,
      unreadCounts: unreadCounts, searchMail: searchMail,
      normalizeSubject: normalizeSubject, groupThreads: groupThreads,
      spamScore: spamScore,
      normalizeRule: normalizeRule, ruleMatches: ruleMatches,
      applyRules: applyRules,
      parseRecipients: parseRecipients, validateRecipients: validateRecipients,
      buildReply: buildReply, buildForward: buildForward,
      appendSignature: appendSignature,
      makeSimulatedReply: makeSimulatedReply, exportMbox: exportMbox,
      mailStats: mailStats,
      seedMail: seedMail, loadMail: loadMail, saveMail: saveMail,
      loadMailRules: loadMailRules, saveMailRules: saveMailRules,
      open: openMail
    },
    notes: {
      COLORS: NOTE_COLORS, TEMPLATES: NOTE_TEMPLATES,
      VERSION_CAP: NOTE_VERSION_CAP,
      normalizeNote: normalizeNote, activeNotes: activeNotes,
      trashedNotes: trashedNotes, sortNotes: sortNotes,
      searchNotes: searchNotes, allNoteTags: allNoteTags,
      wordCount: wordCount, extractHashtags: extractHashtags,
      noteExcerpt: noteExcerpt,
      pushVersion: pushVersion, restoreVersion: restoreVersion,
      diffSummary: diffSummary,
      trashNote: trashNote, restoreNote: restoreNote,
      purgeOldTrash: purgeOldTrash, noteStats: noteStats,
      renderMarkdown: renderMarkdown,
      noteFromTemplate: noteFromTemplate,
      noteToMarkdown: noteToMarkdown,
      parseImportedMarkdown: parseImportedMarkdown,
      seedNotes: seedNotes, loadNotes: loadNotes, saveNotes: saveNotes,
      open: openNotes
    },
    utils: {
      parseDateStr: parseDateStr, fmtDate: fmtDate, addDaysStr: addDaysStr,
      addMonthsClamp: addMonthsClamp, diffDays: diffDays,
      timeToMin: timeToMin, minToTime: minToTime, esc: esc, uid: uid
    }
  };

  /* ============================ registration ============================ */

  if (typeof document !== 'undefined' && KOS.registerApp) {
    KOS.registerApp({
      id: 'os2-calendar', name: '行事曆', icon: '📅', category: '生產力',
      width: 980, height: 680, single: true,
      open: function (args, win) { openCalendar(args || {}, win); }
    });
    KOS.registerApp({
      id: 'os2-contacts', name: '通訊錄', icon: '👤', category: '生產力',
      width: 920, height: 640, single: true,
      open: function (args, win) { openContacts(args || {}, win); }
    });
    KOS.registerApp({
      id: 'os2-mail', name: '郵件', icon: '✉️', category: '生產力',
      width: 1020, height: 660, single: true,
      open: function (args, win) { openMail(args || {}, win); }
    });
    KOS.registerApp({
      id: 'os2-notes', name: '筆記 Pro', icon: '🗒️', category: '生產力',
      width: 1020, height: 680, single: true,
      open: function (args, win) { openNotes(args || {}, win); }
    });
  }
})();
