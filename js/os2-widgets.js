/* WhiskyBoss Everything — os2-widgets.js
   Desktop widgets: registry, persisted instances, drag/resize overlay,
   fifteen widget types, layout presets, and a manager app.
   Weather / system / battery figures are 示意 (simulated, deterministic).
   Plain script, no modules, no external dependencies.
   Safe to load in Node without a DOM (registration is guarded). */
var KOS = globalThis.KOS || (globalThis.KOS = {});

(function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Small shared helpers                                                */
  /* ------------------------------------------------------------------ */

  function clamp(v, lo, hi) {
    v = Number(v);
    if (!isFinite(v)) v = lo;
    return v < lo ? lo : (v > hi ? hi : v);
  }
  function pad2(n) { n = Math.floor(Math.abs(n)); return (n < 10 ? '0' : '') + n; }
  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  /* Cross-realm safe (vm tests pass host Dates into this realm). */
  function isDate(v) {
    return !!v && typeof v.getTime === 'function' &&
      typeof v.getFullYear === 'function';
  }
  function clone(v) {
    if (v == null) return v;
    try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function trim(s) { return String(s == null ? '' : s).replace(/^\s+|\s+$/g, ''); }
  function round1(v) { return Math.round(v * 10) / 10; }
  function pct(v) { return Math.round(clamp(v, 0, 100)) + '%'; }

  function sGet(key, fallback) {
    try {
      if (KOS.storage && KOS.storage.get) {
        var v = KOS.storage.get(key, fallback);
        return v === undefined ? fallback : v;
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
  function openApp(id, args) {
    try { if (KOS.openApp) return KOS.openApp(id, args || {}); } catch (e) { /* ignore */ }
    return null;
  }
  function inBrowser() {
    return typeof document !== 'undefined' && !!document && !!document.createElement;
  }

  /* DOM helpers (only called in a browser). */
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
  var INPUT = 'padding:5px 8px;border:1px solid rgba(128,128,128,.45);' +
    'border-radius:6px;background:rgba(128,128,128,.08);color:inherit;' +
    'font-size:13px;box-sizing:border-box;';
  var TOOLBAR = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' +
    'padding:7px 9px;border-bottom:1px solid rgba(128,128,128,.3);flex:0 0 auto;';
  var STATUSBAR = 'display:flex;align-items:center;gap:14px;flex-wrap:wrap;' +
    'padding:5px 10px;border-top:1px solid rgba(128,128,128,.3);' +
    'font-size:12px;opacity:.85;flex:0 0 auto;';
  var CARD = 'border:1px solid rgba(128,128,128,.35);border-radius:10px;' +
    'padding:10px;background:rgba(128,128,128,.07);box-sizing:border-box;';
  var GLASS = 'background:rgba(24,28,38,.78);color:#f2f4f8;' +
    'border:1px solid rgba(255,255,255,.22);border-radius:14px;' +
    'box-shadow:0 10px 30px rgba(0,0,0,.35);backdrop-filter:blur(8px);' +
    '-webkit-backdrop-filter:blur(8px);box-sizing:border-box;overflow:hidden;';
  var MUTED = 'opacity:.72;font-size:12px;';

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
  function barRow(parent, label, value, color) {
    var row = h('div', 'display:flex;align-items:center;gap:6px;margin:3px 0;font-size:12px;', null, parent);
    h('span', 'width:44px;flex:0 0 auto;opacity:.8;', label, row);
    var track = h('div', 'flex:1;height:8px;border-radius:4px;background:rgba(128,128,128,.3);overflow:hidden;', null, row);
    h('div', 'height:100%;width:' + clamp(value, 0, 100) + '%;background:' +
      (color || '#4da3ff') + ';border-radius:4px;transition:width .4s;', null, track);
    h('span', 'width:42px;text-align:right;flex:0 0 auto;', pct(value), row);
    return row;
  }

  /* ------------------------------------------------------------------ */
  /* Deterministic randomness (seeded; weather / quotes / stats)         */
  /* ------------------------------------------------------------------ */

  function hashString(str) {
    var s = String(str == null ? '' : str);
    var hash = 2166136261;
    for (var i = 0; i < s.length; i++) {
      hash ^= s.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function seededRng(key) { return mulberry32(hashString(key)); }
  function rngRange(rng, lo, hi) { return lo + rng() * (hi - lo); }
  function rngInt(rng, lo, hi) { return Math.floor(rngRange(rng, lo, hi + 1)); }
  function rngPick(rng, arr) { return arr[Math.floor(rng() * arr.length) % arr.length]; }

  /* ------------------------------------------------------------------ */
  /* Date helpers                                                        */
  /* ------------------------------------------------------------------ */

  var WEEKDAYS_ZH = ['日', '一', '二', '三', '四', '五', '六'];
  var WEEKDAYS_FULL = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  var MONTHS_ZH = ['1月', '2月', '3月', '4月', '5月', '6月',
    '7月', '8月', '9月', '10月', '11月', '12月'];

  function dateKey(d) {
    d = isDate(d) ? d : new Date(d);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function parseDateKey(key) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trim(key));
    if (!m) return null;
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 ||
        d.getDate() !== Number(m[3])) return null;
    return d;
  }
  function addDays(d, n) {
    var out = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n,
      d.getHours(), d.getMinutes(), d.getSeconds());
    return out;
  }
  function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function daysInMonth(year, month) { return new Date(year, month + 1, 0).getDate(); }
  function isLeapYear(year) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  }
  function dayOfYear(d) {
    var start = new Date(d.getFullYear(), 0, 0);
    return Math.floor((startOfDay(d) - start) / 86400000);
  }
  function formatDateZh(d) {
    return d.getFullYear() + ' 年 ' + (d.getMonth() + 1) + ' 月 ' + d.getDate() +
      ' 日 ' + WEEKDAYS_FULL[d.getDay()];
  }
  function formatTime(d, withSeconds, hour12) {
    var hh = d.getHours();
    var suffix = '';
    if (hour12) {
      suffix = hh < 12 ? ' 上午' : ' 下午';
      hh = hh % 12;
      if (hh === 0) hh = 12;
    }
    var out = pad2(hh) + ':' + pad2(d.getMinutes());
    if (withSeconds) out += ':' + pad2(d.getSeconds());
    return out + suffix;
  }
  function relativeDayLabel(targetKey, today) {
    var t = parseDateKey(targetKey);
    if (!t) return '';
    var diff = Math.round((startOfDay(t) - startOfDay(today || new Date())) / 86400000);
    if (diff === 0) return '今天';
    if (diff === 1) return '明天';
    if (diff === 2) return '後天';
    if (diff === -1) return '昨天';
    if (diff > 0) return diff + ' 天後';
    return (-diff) + ' 天前';
  }

  /* Month grid: array of weeks, each 7 cells {date,key,day,inMonth,today}. */
  function monthGrid(year, month, weekStart, today) {
    year = Math.floor(clamp(year, 1970, 2100));
    month = Math.floor(clamp(month, 0, 11));
    weekStart = ((Math.floor(weekStart || 0) % 7) + 7) % 7;
    var first = new Date(year, month, 1);
    var lead = (first.getDay() - weekStart + 7) % 7;
    var total = daysInMonth(year, month);
    var cells = Math.ceil((lead + total) / 7) * 7;
    var todayKey = dateKey(today || new Date());
    var weeks = [];
    for (var i = 0; i < cells; i++) {
      var d = new Date(year, month, 1 - lead + i);
      var cell = {
        date: d, key: dateKey(d), day: d.getDate(),
        inMonth: d.getMonth() === month, weekday: d.getDay(),
        isToday: dateKey(d) === todayKey,
        isWeekend: d.getDay() === 0 || d.getDay() === 6
      };
      if (i % 7 === 0) weeks.push([]);
      weeks[weeks.length - 1].push(cell);
    }
    return {
      year: year, month: month, weekStart: weekStart,
      title: year + ' 年 ' + MONTHS_ZH[month],
      weekdays: WEEKDAYS_ZH.slice(weekStart).concat(WEEKDAYS_ZH.slice(0, weekStart)),
      weeks: weeks, daysInMonth: total
    };
  }
  function shiftMonth(year, month, delta) {
    var total = year * 12 + month + Math.floor(delta || 0);
    return { year: Math.floor(total / 12), month: ((total % 12) + 12) % 12 };
  }

  /* Calendar events from another module's storage, defensively. Accepted
     shapes: array of {date|start|day, title|name, time?, color?}, or an
     object keyed by YYYY-MM-DD -> array / single event. */
  function normalizeCalendarEvents(raw) {
    var out = {};
    function push(key, ev) {
      if (!parseDateKey(key) || !ev) return;
      var title = trim(isObj(ev) ? (ev.title || ev.name || ev.summary || '') : ev);
      if (!title) return;
      if (!out[key]) out[key] = [];
      var time = isObj(ev) ? trim(ev.time || ev.startTime || '') : '';
      if (!time && isObj(ev) && ev.start) {
        var startDate = new Date(ev.start);
        if (!isNaN(startDate.getTime()) &&
            (startDate.getHours() || startDate.getMinutes())) {
          time = pad2(startDate.getHours()) + ':' + pad2(startDate.getMinutes());
        }
      }
      out[key].push({
        title: title,
        time: time,
        color: isObj(ev) && ev.color ? String(ev.color) : '#4da3ff',
        id: isObj(ev) && ev.id != null ? String(ev.id) : key + ':' + out[key].length
      });
    }
    if (Array.isArray(raw)) {
      raw.forEach(function (ev) {
        if (!isObj(ev)) return;
        var key = trim(ev.date || ev.day || '');
        if (!key && ev.start) key = dateKey(new Date(ev.start));
        push(key, ev);
      });
    } else if (isObj(raw)) {
      Object.keys(raw).forEach(function (key) {
        var v = raw[key];
        if (Array.isArray(v)) v.forEach(function (ev) { push(key, ev); });
        else push(key, v);
      });
    }
    Object.keys(out).forEach(function (key) {
      out[key].sort(function (a, b) { return a.time < b.time ? -1 : (a.time > b.time ? 1 : 0); });
    });
    return out;
  }
  function calendarEvents() {
    return normalizeCalendarEvents(sGet('os2:calendarEvents', null));
  }
  function eventsOn(events, key) {
    return (events && Array.isArray(events[key])) ? events[key] : [];
  }
  function upcomingEvents(events, fromDate, limit) {
    var from = dateKey(fromDate || new Date());
    var keys = Object.keys(events || {}).filter(function (k) { return k >= from; }).sort();
    var out = [];
    for (var i = 0; i < keys.length && out.length < (limit || 5); i++) {
      var list = events[keys[i]];
      for (var j = 0; j < list.length && out.length < (limit || 5); j++) {
        out.push({ key: keys[i], title: list[j].title, time: list[j].time, color: list[j].color });
      }
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Clock math                                                          */
  /* ------------------------------------------------------------------ */

  /* Hand angles in degrees clockwise from 12 o'clock, smooth motion. */
  function analogAngles(date) {
    var d = isDate(date) ? date : new Date(date);
    var ms = d.getMilliseconds();
    var sec = d.getSeconds() + ms / 1000;
    var min = d.getMinutes() + sec / 60;
    var hr = (d.getHours() % 12) + min / 60;
    return {
      hourDeg: hr * 30, minuteDeg: min * 6, secondDeg: sec * 6,
      hourRad: hr * 30 * Math.PI / 180,
      minuteRad: min * 6 * Math.PI / 180,
      secondRad: sec * 6 * Math.PI / 180
    };
  }
  function handEndpoint(cx, cy, length, deg) {
    var rad = (deg - 90) * Math.PI / 180;
    return { x: cx + length * Math.cos(rad), y: cy + length * Math.sin(rad) };
  }
  function dayProgress(date) {
    var d = isDate(date) ? date : new Date(date);
    var secs = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
    return clamp(secs / 86400, 0, 1);
  }

  var WORLD_CITIES = [
    { id: 'taipei', name: '台北', zone: 'Asia/Taipei', offset: 8, flag: '🇹🇼' },
    { id: 'tokyo', name: '東京', zone: 'Asia/Tokyo', offset: 9, flag: '🇯🇵' },
    { id: 'seoul', name: '首爾', zone: 'Asia/Seoul', offset: 9, flag: '🇰🇷' },
    { id: 'hongkong', name: '香港', zone: 'Asia/Hong_Kong', offset: 8, flag: '🇭🇰' },
    { id: 'singapore', name: '新加坡', zone: 'Asia/Singapore', offset: 8, flag: '🇸🇬' },
    { id: 'bangkok', name: '曼谷', zone: 'Asia/Bangkok', offset: 7, flag: '🇹🇭' },
    { id: 'sydney', name: '雪梨', zone: 'Australia/Sydney', offset: 10, flag: '🇦🇺' },
    { id: 'london', name: '倫敦', zone: 'Europe/London', offset: 0, flag: '🇬🇧' },
    { id: 'paris', name: '巴黎', zone: 'Europe/Paris', offset: 1, flag: '🇫🇷' },
    { id: 'newyork', name: '紐約', zone: 'America/New_York', offset: -5, flag: '🇺🇸' },
    { id: 'chicago', name: '芝加哥', zone: 'America/Chicago', offset: -6, flag: '🇺🇸' },
    { id: 'losangeles', name: '洛杉磯', zone: 'America/Los_Angeles', offset: -8, flag: '🇺🇸' },
    { id: 'honolulu', name: '檀香山', zone: 'Pacific/Honolulu', offset: -10, flag: '🇺🇸' },
    { id: 'auckland', name: '奧克蘭', zone: 'Pacific/Auckland', offset: 12, flag: '🇳🇿' },
    { id: 'dubai', name: '杜拜', zone: 'Asia/Dubai', offset: 4, flag: '🇦🇪' },
    { id: 'mumbai', name: '孟買', zone: 'Asia/Kolkata', offset: 5.5, flag: '🇮🇳' }
  ];
  function worldCity(id) {
    for (var i = 0; i < WORLD_CITIES.length; i++) {
      if (WORLD_CITIES[i].id === id) return WORLD_CITIES[i];
    }
    return WORLD_CITIES[0];
  }
  /* Time in a city. Prefers Intl timeZone (handles DST); falls back to a
     fixed-offset calculation from UTC so headless tests stay stable. */
  function timeInCity(city, date) {
    var c = typeof city === 'string' ? worldCity(city) : city;
    var d = isDate(date) ? date : new Date(date == null ? Date.now() : date);
    try {
      if (typeof Intl !== 'undefined' && Intl.DateTimeFormat && c.zone) {
        var parts = new Intl.DateTimeFormat('en-US', {
          timeZone: c.zone, hour12: false, year: 'numeric', month: '2-digit',
          day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
          weekday: 'short'
        }).formatToParts(d);
        var bag = {};
        parts.forEach(function (p) { bag[p.type] = p.value; });
        var hour = Number(bag.hour) % 24;
        var wdMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
        return {
          city: c, hour: hour, minute: Number(bag.minute), second: Number(bag.second),
          year: Number(bag.year), month: Number(bag.month), day: Number(bag.day),
          weekday: wdMap[bag.weekday] == null ? d.getDay() : wdMap[bag.weekday],
          text: pad2(hour) + ':' + pad2(Number(bag.minute)),
          viaIntl: true
        };
      }
    } catch (e) { /* fall through to offset math */ }
    var utc = d.getTime() + d.getTimezoneOffset() * 60000;
    var shifted = new Date(utc + c.offset * 3600000);
    return {
      city: c, hour: shifted.getHours(), minute: shifted.getMinutes(),
      second: shifted.getSeconds(), year: shifted.getFullYear(),
      month: shifted.getMonth() + 1, day: shifted.getDate(),
      weekday: shifted.getDay(),
      text: pad2(shifted.getHours()) + ':' + pad2(shifted.getMinutes()),
      viaIntl: false
    };
  }
  function offsetLabel(offset) {
    var sign = offset < 0 ? '-' : '+';
    var abs = Math.abs(offset);
    var hh = Math.floor(abs);
    var mm = Math.round((abs - hh) * 60);
    return 'UTC' + sign + hh + (mm ? ':' + pad2(mm) : '');
  }

  /* ------------------------------------------------------------------ */
  /* Countdown                                                           */
  /* ------------------------------------------------------------------ */

  function countdownTo(target, now) {
    var t = isDate(target) ? target.getTime()
      : (typeof target === 'number' ? target : new Date(target).getTime());
    var n = isDate(now) ? now.getTime()
      : (typeof now === 'number' ? now : Date.now());
    if (!isFinite(t)) {
      return { valid: false, past: false, totalMs: 0, days: 0, hours: 0,
        minutes: 0, seconds: 0, text: '日期無效' };
    }
    var diff = t - n;
    var past = diff < 0;
    var abs = Math.abs(diff);
    var days = Math.floor(abs / 86400000);
    var hours = Math.floor(abs % 86400000 / 3600000);
    var minutes = Math.floor(abs % 3600000 / 60000);
    var seconds = Math.floor(abs % 60000 / 1000);
    var text = (days > 0 ? days + ' 天 ' : '') + pad2(hours) + ':' +
      pad2(minutes) + ':' + pad2(seconds);
    return {
      valid: true, past: past, totalMs: diff, days: days, hours: hours,
      minutes: minutes, seconds: seconds, text: text,
      label: past ? '已過 ' + text : '還剩 ' + text
    };
  }
  function nextAnnual(month, day, now) {
    var n = now || new Date();
    var candidate = new Date(n.getFullYear(), month - 1, day);
    if (startOfDay(candidate) < startOfDay(n)) {
      candidate = new Date(n.getFullYear() + 1, month - 1, day);
    }
    return candidate;
  }

  /* ------------------------------------------------------------------ */
  /* Weather 示意 — deterministic from (city, date)                       */
  /* ------------------------------------------------------------------ */

  var WEATHER_CITIES = [
    { id: 'taipei', name: '台北', lat: 25.03, base: 23.5, amp: 7.5, rain: 0.42 },
    { id: 'newtaipei', name: '新北', lat: 25.01, base: 23.3, amp: 7.4, rain: 0.43 },
    { id: 'taoyuan', name: '桃園', lat: 24.99, base: 23.0, amp: 7.8, rain: 0.40 },
    { id: 'hsinchu', name: '新竹', lat: 24.80, base: 23.2, amp: 7.6, rain: 0.30 },
    { id: 'taichung', name: '台中', lat: 24.14, base: 23.6, amp: 7.2, rain: 0.28 },
    { id: 'tainan', name: '台南', lat: 22.99, base: 25.0, amp: 6.4, rain: 0.24 },
    { id: 'kaohsiung', name: '高雄', lat: 22.62, base: 25.4, amp: 5.8, rain: 0.22 },
    { id: 'keelung', name: '基隆', lat: 25.13, base: 22.8, amp: 7.0, rain: 0.55 },
    { id: 'yilan', name: '宜蘭', lat: 24.70, base: 22.9, amp: 7.0, rain: 0.50 },
    { id: 'hualien', name: '花蓮', lat: 23.97, base: 23.8, amp: 6.2, rain: 0.38 },
    { id: 'taitung', name: '台東', lat: 22.76, base: 24.6, amp: 5.6, rain: 0.30 },
    { id: 'penghu', name: '澎湖', lat: 23.57, base: 24.2, amp: 5.2, rain: 0.20 },
    { id: 'kinmen', name: '金門', lat: 24.43, base: 22.4, amp: 8.0, rain: 0.26 },
    { id: 'matsu', name: '馬祖', lat: 26.16, base: 20.8, amp: 8.6, rain: 0.30 },
    { id: 'alishan', name: '阿里山', lat: 23.51, base: 13.5, amp: 6.0, rain: 0.36 },
    { id: 'kenting', name: '墾丁', lat: 21.95, base: 26.2, amp: 4.8, rain: 0.24 }
  ];
  var CONDITIONS = [
    { id: 'sunny', name: '晴', icon: '☀️', cloud: 0.05 },
    { id: 'mostly-sunny', name: '晴時多雲', icon: '🌤️', cloud: 0.3 },
    { id: 'cloudy', name: '多雲', icon: '⛅', cloud: 0.55 },
    { id: 'overcast', name: '陰', icon: '☁️', cloud: 0.85 },
    { id: 'drizzle', name: '毛毛雨', icon: '🌦️', cloud: 0.8 },
    { id: 'rain', name: '雨', icon: '🌧️', cloud: 0.95 },
    { id: 'thunder', name: '雷陣雨', icon: '⛈️', cloud: 1 }
  ];
  function weatherCity(id) {
    for (var i = 0; i < WEATHER_CITIES.length; i++) {
      if (WEATHER_CITIES[i].id === id) return WEATHER_CITIES[i];
    }
    return WEATHER_CITIES[0];
  }
  function conditionById(id) {
    for (var i = 0; i < CONDITIONS.length; i++) {
      if (CONDITIONS[i].id === id) return CONDITIONS[i];
    }
    return CONDITIONS[2];
  }
  function uvLabel(uv) {
    if (uv < 3) return '低';
    if (uv < 6) return '中';
    if (uv < 8) return '高';
    if (uv < 11) return '很高';
    return '極高';
  }
  function aqiLabel(aqi) {
    if (aqi <= 50) return '良好';
    if (aqi <= 100) return '普通';
    if (aqi <= 150) return '對敏感族群不健康';
    if (aqi <= 200) return '對所有族群不健康';
    return '非常不健康';
  }
  function windLabel(kmh) {
    if (kmh < 6) return '微風';
    if (kmh < 20) return '和風';
    if (kmh < 39) return '強風';
    if (kmh < 62) return '疾風';
    return '烈風';
  }
  /* One deterministic day. Same (city, dateKey) always yields same values. */
  function weatherDay(cityId, date) {
    var city = weatherCity(cityId);
    var d = isDate(date) ? date : (parseDateKey(date) || new Date());
    var key = dateKey(d);
    var rng = seededRng('weather:' + city.id + ':' + key);
    var doy = dayOfYear(d);
    var seasonal = Math.sin((doy - 105) / 365 * Math.PI * 2) * city.amp;
    var mean = city.base + seasonal + rngRange(rng, -2.4, 2.4);
    var diurnal = rngRange(rng, 3.2, 6.4);
    var roll = rng();
    var cond;
    var summerBoost = (d.getMonth() >= 5 && d.getMonth() <= 8) ? 0.08 : 0;
    var rainChance = clamp(city.rain + summerBoost, 0.02, 0.85);
    if (roll < rainChance * 0.16) cond = CONDITIONS[6];
    else if (roll < rainChance * 0.55) cond = CONDITIONS[5];
    else if (roll < rainChance) cond = CONDITIONS[4];
    else if (roll < rainChance + 0.18) cond = CONDITIONS[3];
    else if (roll < rainChance + 0.42) cond = CONDITIONS[2];
    else if (roll < rainChance + 0.68) cond = CONDITIONS[1];
    else cond = CONDITIONS[0];
    var high = mean + diurnal / 2 - cond.cloud * 1.6;
    var low = mean - diurnal / 2 + cond.cloud * 0.7;
    var hourly = [];
    for (var hr = 0; hr < 24; hr++) {
      var curve = Math.sin((hr - 9) / 24 * Math.PI * 2);
      var temp = mean + curve * (diurnal / 2) - cond.cloud * 1.2 * Math.max(0, curve);
      hourly.push({
        hour: hr, temp: round1(temp),
        precip: Math.round(clamp(
          (cond.id === 'rain' || cond.id === 'thunder' ? 55 :
            cond.id === 'drizzle' ? 32 : cond.cloud * 22) +
          Math.sin(hr / 24 * Math.PI * 2 + rng() * 0.4) * 14, 0, 98))
      });
    }
    var humidity = Math.round(clamp(52 + cond.cloud * 34 + rngRange(rng, -8, 8), 28, 98));
    var windKmh = round1(clamp(6 + rng() * 22 + (cond.id === 'thunder' ? 14 : 0), 1, 68));
    var windDirDeg = Math.floor(rng() * 360);
    var dirs = ['北', '東北', '東', '東南', '南', '西南', '西', '西北'];
    var uvPeak = clamp(Math.round((9.5 - cond.cloud * 6.5) *
      (0.72 + 0.28 * Math.sin((doy - 80) / 365 * Math.PI * 2)) + rngRange(rng, -0.6, 0.6)), 0, 13);
    var aqi = Math.round(clamp(28 + rng() * 78 - (cond.cloud > 0.7 ? 16 : 0), 8, 190));
    var sunriseMin = Math.round(360 - Math.sin((doy - 80) / 365 * Math.PI * 2) * 34 + rngRange(rng, -4, 4));
    var sunsetMin = Math.round(1085 + Math.sin((doy - 80) / 365 * Math.PI * 2) * 38 + rngRange(rng, -4, 4));
    return {
      city: city, dateKey: key, weekday: d.getDay(),
      condition: cond, high: round1(high), low: round1(low), mean: round1(mean),
      hourly: hourly, humidity: humidity, windKmh: windKmh,
      windDir: dirs[Math.round(windDirDeg / 45) % 8], windDirDeg: windDirDeg,
      uv: uvPeak, uvLabel: uvLabel(uvPeak), aqi: aqi, aqiLabel: aqiLabel(aqi),
      precipChance: Math.max.apply(null, hourly.map(function (x) { return x.precip; })),
      sunrise: pad2(Math.floor(sunriseMin / 60)) + ':' + pad2(sunriseMin % 60),
      sunset: pad2(Math.floor(sunsetMin / 60)) + ':' + pad2(sunsetMin % 60),
      simulated: true
    };
  }
  function weatherForecast(cityId, fromDate, days) {
    var start = isDate(fromDate) ? fromDate : new Date();
    var n = Math.floor(clamp(days == null ? 7 : days, 1, 14));
    var out = [];
    for (var i = 0; i < n; i++) out.push(weatherDay(cityId, addDays(start, i)));
    return out;
  }
  function tempAtHour(day, hour) {
    var hr = ((Math.floor(hour) % 24) + 24) % 24;
    return day.hourly[hr].temp;
  }
  function feelsLike(temp, humidity, windKmh) {
    var heat = temp + Math.max(0, humidity - 55) * 0.045 * Math.max(0, temp - 24) / 8;
    var chill = temp - Math.max(0, windKmh - 8) * 0.05 * Math.max(0, 18 - temp) / 10;
    return round1(temp >= 24 ? heat : chill);
  }

  /* ------------------------------------------------------------------ */
  /* System stats 示意 sampler with EMA smoothing                         */
  /* ------------------------------------------------------------------ */

  function ema(prev, next, alpha) {
    if (prev == null || !isFinite(prev)) return next;
    return prev + alpha * (next - prev);
  }
  function smoothSeries(values, alpha) {
    var out = [];
    var cur = null;
    (values || []).forEach(function (v) {
      cur = ema(cur, Number(v) || 0, alpha == null ? 0.35 : alpha);
      out.push(round1(cur));
    });
    return out;
  }
  /* A sampler is a small state machine: call next(tMs) for one sample.
     Targets wander via seeded noise; displayed values are EMA-smoothed,
     so spikes never jump discontinuously. Series keep the last N points. */
  function createStatsSampler(seedKey, historyLength) {
    var rng = seededRng('stats:' + (seedKey || 'default'));
    var cap = Math.floor(clamp(historyLength || 48, 8, 240));
    var state = {
      cpu: 24, mem: 46, disk: 61, netDown: 12, netUp: 3,
      cpuTarget: 30, memTarget: 48, tick: 0,
      series: { cpu: [], mem: [], netDown: [], netUp: [] }
    };
    function push(name, value) {
      state.series[name].push(round1(value));
      while (state.series[name].length > cap) state.series[name].shift();
    }
    function next(nowMs) {
      state.tick++;
      if (state.tick % 6 === 1) {
        state.cpuTarget = clamp(18 + rng() * 62 + (rng() < 0.14 ? 26 : 0), 3, 97);
        state.memTarget = clamp(state.memTarget + rngRange(rng, -6, 6), 28, 88);
      }
      var wave = Math.sin(state.tick / 5.2) * 7 + Math.sin(state.tick / 1.7) * 3;
      var rawCpu = clamp(state.cpuTarget + wave + rngRange(rng, -9, 9), 1, 99);
      var rawMem = clamp(state.memTarget + Math.sin(state.tick / 11) * 2.5 +
        rngRange(rng, -1.6, 1.6), 8, 97);
      state.cpu = ema(state.cpu, rawCpu, 0.34);
      state.mem = ema(state.mem, rawMem, 0.22);
      state.disk = clamp(state.disk + rngRange(rng, -0.01, 0.03), 5, 98);
      var burst = rng() < 0.18 ? rng() * 90 : 0;
      state.netDown = ema(state.netDown, clamp(4 + rng() * 38 + burst, 0, 240), 0.4);
      state.netUp = ema(state.netUp, clamp(1 + rng() * 12 + burst * 0.22, 0, 80), 0.4);
      push('cpu', state.cpu);
      push('mem', state.mem);
      push('netDown', state.netDown);
      push('netUp', state.netUp);
      return {
        at: nowMs == null ? state.tick : nowMs, tick: state.tick,
        cpu: round1(state.cpu), mem: round1(state.mem), disk: round1(state.disk),
        netDown: round1(state.netDown), netUp: round1(state.netUp),
        cpuCores: coreLoads(state.cpu, state.tick),
        simulated: true
      };
    }
    function coreLoads(total, tick) {
      var cores = [];
      for (var i = 0; i < 8; i++) {
        var v = total + Math.sin(tick / 3 + i * 1.9) * 16 +
          Math.sin(tick / 7 + i) * 8;
        cores.push(Math.round(clamp(v, 1, 99)));
      }
      return cores;
    }
    return {
      next: next,
      series: function () { return clone(state.series); },
      snapshot: function () {
        return { cpu: round1(state.cpu), mem: round1(state.mem),
          disk: round1(state.disk), netDown: round1(state.netDown),
          netUp: round1(state.netUp), tick: state.tick };
      },
      reset: function () {
        state.tick = 0;
        state.series = { cpu: [], mem: [], netDown: [], netUp: [] };
      }
    };
  }
  /* Map a value series to canvas polyline points (pure; used by sparkline). */
  function sparklinePoints(values, width, height, min, max) {
    var vals = (values || []).map(function (v) { return Number(v) || 0; });
    if (!vals.length) return [];
    var lo = min == null ? Math.min.apply(null, vals) : min;
    var hi = max == null ? Math.max.apply(null, vals) : max;
    if (hi <= lo) hi = lo + 1;
    var pad = 2;
    return vals.map(function (v, i) {
      var x = vals.length === 1 ? width / 2
        : pad + i / (vals.length - 1) * (width - pad * 2);
      var y = height - pad - (clamp(v, lo, hi) - lo) / (hi - lo) * (height - pad * 2);
      return { x: round1(x), y: round1(y), value: v };
    });
  }
  function seriesStats(values) {
    var vals = (values || []).map(function (v) { return Number(v) || 0; });
    if (!vals.length) return { min: 0, max: 0, avg: 0, last: 0, count: 0 };
    var sum = vals.reduce(function (a, b) { return a + b; }, 0);
    return {
      min: round1(Math.min.apply(null, vals)),
      max: round1(Math.max.apply(null, vals)),
      avg: round1(sum / vals.length),
      last: round1(vals[vals.length - 1]), count: vals.length
    };
  }

  /* ------------------------------------------------------------------ */
  /* Daily quote — deterministic pick                                    */
  /* ------------------------------------------------------------------ */

  var QUOTES = [
    { text: '路雖遠，行則將至；事雖難，做則必成。', from: '《荀子》' },
    { text: '不積跬步，無以至千里；不積小流，無以成江海。', from: '《荀子》' },
    { text: '學而不思則罔，思而不學則殆。', from: '孔子' },
    { text: '三人行，必有我師焉。', from: '孔子' },
    { text: '知之為知之，不知為不知，是知也。', from: '孔子' },
    { text: '千里之行，始於足下。', from: '老子' },
    { text: '上善若水，水善利萬物而不爭。', from: '老子' },
    { text: '知人者智，自知者明。', from: '老子' },
    { text: '吾生也有涯，而知也無涯。', from: '莊子' },
    { text: '山重水複疑無路，柳暗花明又一村。', from: '陸游' },
    { text: '欲窮千里目，更上一層樓。', from: '王之渙' },
    { text: '海內存知己，天涯若比鄰。', from: '王勃' },
    { text: '長風破浪會有時，直掛雲帆濟滄海。', from: '李白' },
    { text: '天生我材必有用，千金散盡還復來。', from: '李白' },
    { text: '會當凌絕頂，一覽眾山小。', from: '杜甫' },
    { text: '讀書破萬卷，下筆如有神。', from: '杜甫' },
    { text: '不識廬山真面目，只緣身在此山中。', from: '蘇軾' },
    { text: '竹杖芒鞋輕勝馬，誰怕？一蓑煙雨任平生。', from: '蘇軾' },
    { text: '紙上得來終覺淺，絕知此事要躬行。', from: '陸游' },
    { text: '問渠那得清如許，為有源頭活水來。', from: '朱熹' },
    { text: '少年易老學難成，一寸光陰不可輕。', from: '朱熹' },
    { text: '莫等閒，白了少年頭，空悲切。', from: '岳飛' },
    { text: '人生自古誰無死，留取丹心照汗青。', from: '文天祥' },
    { text: '落紅不是無情物，化作春泥更護花。', from: '龔自珍' },
    { text: '寶劍鋒從磨礪出，梅花香自苦寒來。', from: '佚名' },
    { text: '書山有路勤為徑，學海無涯苦作舟。', from: '韓愈' },
    { text: '業精於勤，荒於嬉；行成於思，毀於隨。', from: '韓愈' },
    { text: '不畏浮雲遮望眼，自緣身在最高層。', from: '王安石' },
    { text: '春風又綠江南岸，明月何時照我還。', from: '王安石' },
    { text: '黑髮不知勤學早，白首方悔讀書遲。', from: '顏真卿' },
    { text: '三更燈火五更雞，正是男兒讀書時。', from: '顏真卿' },
    { text: '只要功夫深，鐵杵磨成針。', from: '民間諺語' },
    { text: '一年之計在於春，一日之計在於晨。', from: '民間諺語' },
    { text: '滿招損，謙受益。', from: '《尚書》' },
    { text: '天行健，君子以自強不息。', from: '《周易》' },
    { text: '地勢坤，君子以厚德載物。', from: '《周易》' },
    { text: '窮則變，變則通，通則久。', from: '《周易》' },
    { text: '己所不欲，勿施於人。', from: '孔子' },
    { text: '工欲善其事，必先利其器。', from: '孔子' },
    { text: '敏而好學，不恥下問。', from: '孔子' },
    { text: '歲寒，然後知松柏之後凋也。', from: '孔子' },
    { text: '逝者如斯夫，不舍晝夜。', from: '孔子' },
    { text: '大道之行也，天下為公。', from: '《禮記》' },
    { text: '玉不琢，不成器；人不學，不知道。', from: '《禮記》' }
  ];
  function quoteOfDay(date) {
    var d = isDate(date) ? date : new Date(date == null ? Date.now() : date);
    var idx = hashString('quote:' + dateKey(d)) % QUOTES.length;
    var q = QUOTES[idx];
    return { text: q.text, from: q.from, index: idx, dateKey: dateKey(d), total: QUOTES.length };
  }
  function quoteAt(index) {
    var i = ((Math.floor(index) % QUOTES.length) + QUOTES.length) % QUOTES.length;
    return { text: QUOTES[i].text, from: QUOTES[i].from, index: i, total: QUOTES.length };
  }

  /* ------------------------------------------------------------------ */
  /* Todo / habits — defensive reads of sibling storage                  */
  /* ------------------------------------------------------------------ */

  function normalizeTodos(raw) {
    var list = [];
    if (Array.isArray(raw)) list = raw;
    else if (isObj(raw) && Array.isArray(raw.items)) list = raw.items;
    else if (isObj(raw) && Array.isArray(raw.todos)) list = raw.todos;
    else if (isObj(raw) && Array.isArray(raw.tasks)) list = raw.tasks;
    return list.filter(isObj).map(function (t, i) {
      return {
        id: t.id != null ? String(t.id) : 'todo-' + i,
        title: trim(t.title || t.text || t.name || t.content || '（無標題）'),
        done: !!(t.done || t.completed || t.checked || t.status === 'done'),
        due: trim(t.due || t.dueDate || t.date || ''),
        priority: trim(t.priority || ''),
        list: trim(t.list || t.project || t.category || '')
      };
    }).filter(function (t) { return t.title; });
  }
  function todoSummary(raw, today) {
    var todos = normalizeTodos(raw);
    var todayKey = dateKey(today || new Date());
    var open = todos.filter(function (t) { return !t.done; });
    var done = todos.filter(function (t) { return t.done; });
    var overdue = open.filter(function (t) { return t.due && t.due < todayKey; });
    var dueToday = open.filter(function (t) { return t.due === todayKey; });
    var upcoming = open.filter(function (t) { return t.due && t.due > todayKey; })
      .sort(function (a, b) { return a.due < b.due ? -1 : 1; });
    var noDue = open.filter(function (t) { return !t.due; });
    var next = overdue.concat(dueToday, upcoming, noDue).slice(0, 5);
    return {
      total: todos.length, open: open.length, done: done.length,
      overdue: overdue.length, dueToday: dueToday.length,
      rate: todos.length ? Math.round(done.length / todos.length * 100) : 0,
      next: next, all: todos
    };
  }
  function readTodoSummary(today) {
    return todoSummary(sGet('os2:todo', null), today);
  }

  function normalizeHabits(raw) {
    var list = [];
    if (Array.isArray(raw)) list = raw;
    else if (isObj(raw) && Array.isArray(raw.habits)) list = raw.habits;
    else if (isObj(raw) && Array.isArray(raw.items)) list = raw.items;
    return list.filter(isObj).map(function (hb, i) {
      var checks = {};
      if (isObj(hb.checks)) checks = hb.checks;
      else if (isObj(hb.done)) checks = hb.done;
      else if (isObj(hb.history)) checks = hb.history;
      else if (Array.isArray(hb.dates)) {
        hb.dates.forEach(function (k) { checks[String(k)] = true; });
      }
      var clean = {};
      Object.keys(checks).forEach(function (k) {
        if (parseDateKey(k) && checks[k]) clean[k] = true;
      });
      return {
        id: hb.id != null ? String(hb.id) : 'habit-' + i,
        name: trim(hb.name || hb.title || '習慣 ' + (i + 1)),
        icon: trim(hb.icon || '✅'),
        color: trim(hb.color || '#34c759'),
        checks: clean
      };
    }).filter(function (hb) { return hb.name; });
  }
  function habitStreak(habit, today) {
    var d = startOfDay(today || new Date());
    if (!habit.checks[dateKey(d)]) d = addDays(d, -1);
    var streak = 0;
    while (habit.checks[dateKey(d)]) { streak++; d = addDays(d, -1); }
    return streak;
  }
  function habitWeek(habit, today) {
    var base = today || new Date();
    var out = [];
    for (var i = 6; i >= 0; i--) {
      var d = addDays(base, -i);
      out.push({ key: dateKey(d), weekday: d.getDay(), done: !!habit.checks[dateKey(d)] });
    }
    return out;
  }
  function toggleHabitCheck(habits, habitId, key) {
    var changed = false;
    var out = (habits || []).map(function (hb) {
      if (hb.id !== habitId) return hb;
      var checks = clone(hb.checks) || {};
      if (checks[key]) delete checks[key]; else checks[key] = true;
      changed = true;
      return { id: hb.id, name: hb.name, icon: hb.icon, color: hb.color, checks: checks };
    });
    return { habits: out, changed: changed };
  }
  function readHabits() { return normalizeHabits(sGet('os2:habits', null)); }

  /* ------------------------------------------------------------------ */
  /* Battery 示意 drain model                                            */
  /* ------------------------------------------------------------------ */

  /* Level after elapsed minutes at a load factor (1 = normal use).
     Charging approaches 100 asymptotically; discharging is near-linear
     with a gentle knee below 20%. Pure and monotonic in elapsed time. */
  function batteryLevel(startLevel, elapsedMin, opts) {
    opts = opts || {};
    var start = clamp(startLevel, 0, 100);
    var mins = Math.max(0, Number(elapsedMin) || 0);
    if (opts.charging) {
      var rate = clamp(opts.chargeRate == null ? 1.4 : opts.chargeRate, 0.1, 5);
      return round1(clamp(100 - (100 - start) * Math.exp(-mins * rate / 100), 0, 100));
    }
    var load = clamp(opts.load == null ? 1 : opts.load, 0.2, 3);
    var drainPerMin = 0.16 * load;
    var level = start - drainPerMin * mins;
    if (level < 20 && start >= 20) {
      var minsTo20 = (start - 20) / drainPerMin;
      level = 20 - drainPerMin * 0.72 * Math.max(0, mins - minsTo20);
    } else if (start < 20) {
      level = start - drainPerMin * 0.72 * mins;
    }
    return round1(clamp(level, 0, 100));
  }
  function batteryEstimate(level, opts) {
    opts = opts || {};
    var load = clamp(opts.load == null ? 1 : opts.load, 0.2, 3);
    if (opts.charging) {
      var rate = clamp(opts.chargeRate == null ? 1.4 : opts.chargeRate, 0.1, 5);
      if (level >= 99.5) return { minutes: 0, label: '已充滿（示意）' };
      var mins = -Math.log((100 - 99) / Math.max(0.1, 100 - level)) * 100 / rate;
      return { minutes: Math.round(mins), label: '約 ' + fmtDuration(mins) + ' 充滿（示意）' };
    }
    var drain = 0.16 * load;
    var usable = level > 20 ? (level - 20) / drain + 20 / (drain * 0.72)
      : level / (drain * 0.72);
    return { minutes: Math.round(usable), label: '約可使用 ' + fmtDuration(usable) + '（示意）' };
  }
  function fmtDuration(mins) {
    mins = Math.max(0, Math.round(mins));
    if (mins < 60) return mins + ' 分鐘';
    var hh = Math.floor(mins / 60);
    var mm = mins % 60;
    return hh + ' 小時' + (mm ? ' ' + mm + ' 分' : '');
  }
  function batteryHealth(seedKey) {
    var rng = seededRng('battery:' + (seedKey || 'device'));
    return {
      health: Math.round(rngRange(rng, 86, 99)),
      cycles: rngInt(rng, 80, 640),
      tempC: round1(rngRange(rng, 27, 36))
    };
  }

  /* ------------------------------------------------------------------ */
  /* App search                                                          */
  /* ------------------------------------------------------------------ */

  function appList() {
    var apps = KOS.apps;
    var out = [];
    if (Array.isArray(apps)) out = apps.slice();
    else if (isObj(apps)) {
      Object.keys(apps).forEach(function (id) { out.push(apps[id]); });
    }
    return out.filter(function (a) { return a && a.id; }).map(function (a) {
      return {
        id: String(a.id), name: String(a.name || a.id),
        icon: String(a.icon || '▫️'), category: String(a.category || '')
      };
    });
  }
  function matchApps(query, apps) {
    var q = trim(query).toLowerCase();
    var list = apps || appList();
    if (!q) return list.slice(0, 8);
    var scored = [];
    list.forEach(function (a) {
      var name = a.name.toLowerCase();
      var id = a.id.toLowerCase();
      var cat = (a.category || '').toLowerCase();
      var score = -1;
      if (name === q || id === q) score = 100;
      else if (name.indexOf(q) === 0 || id.indexOf(q) === 0) score = 80;
      else if (name.indexOf(q) >= 0) score = 60;
      else if (id.indexOf(q) >= 0) score = 50;
      else if (cat.indexOf(q) >= 0) score = 30;
      else {
        /* subsequence match, e.g. "wdg" -> "widgets" */
        var qi = 0;
        for (var i = 0; i < id.length && qi < q.length; i++) {
          if (id[i] === q[qi]) qi++;
        }
        if (qi === q.length) score = 15;
      }
      if (score >= 0) scored.push({ app: a, score: score });
    });
    scored.sort(function (a, b) {
      return b.score - a.score || (a.app.name < b.app.name ? -1 : 1);
    });
    return scored.map(function (s) { return s.app; }).slice(0, 10);
  }

  /* ------------------------------------------------------------------ */
  /* Generated melodies for the mini music widget                         */
  /* ------------------------------------------------------------------ */

  /* Notes as [midi, beats]; 0 = rest. Original short loops. */
  var MELODIES = [
    { id: 'morning', name: '晨光小步', bpm: 112, wave: 'triangle', notes: [
      [72, 1], [76, 1], [79, 1], [76, 1], [74, 1], [72, 1], [74, 2],
      [72, 1], [76, 1], [79, 1], [81, 1], [79, 1], [76, 1], [74, 2],
      [72, 1], [74, 1], [76, 1], [74, 1], [72, 1], [69, 1], [67, 2],
      [69, 1], [72, 1], [74, 1], [72, 2], [0, 2]] },
    { id: 'rainy', name: '雨後窗邊', bpm: 84, wave: 'sine', notes: [
      [69, 2], [72, 1], [71, 1], [69, 2], [65, 2], [67, 2], [69, 4],
      [69, 2], [74, 1], [72, 1], [71, 2], [69, 2], [67, 2], [64, 4]] },
    { id: 'arcade', name: '像素冒險', bpm: 140, wave: 'square', notes: [
      [76, 0.5], [79, 0.5], [84, 0.5], [79, 0.5], [81, 0.5], [79, 0.5], [76, 1],
      [74, 0.5], [76, 0.5], [79, 0.5], [76, 0.5], [72, 1], [0, 1],
      [76, 0.5], [79, 0.5], [84, 0.5], [86, 0.5], [84, 0.5], [79, 0.5], [81, 2]] },
    { id: 'harbor', name: '港邊晚風', bpm: 96, wave: 'triangle', notes: [
      [67, 1.5], [71, 0.5], [74, 2], [72, 1], [71, 1], [69, 2], [67, 2],
      [65, 1.5], [69, 0.5], [72, 2], [71, 1], [69, 1], [67, 4]] },
    { id: 'study', name: '專注迴圈', bpm: 72, wave: 'sine', notes: [
      [60, 2], [64, 2], [67, 2], [64, 2], [62, 2], [65, 2], [69, 2], [65, 2],
      [60, 2], [64, 2], [67, 2], [71, 2], [69, 4], [0, 2]] }
  ];
  function midiFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }
  function melodyDuration(track) {
    var beats = track.notes.reduce(function (a, n) { return a + n[1]; }, 0);
    return beats * 60 / track.bpm;
  }
  function melodyById(id) {
    for (var i = 0; i < MELODIES.length; i++) {
      if (MELODIES[i].id === id) return MELODIES[i];
    }
    return MELODIES[0];
  }
  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  function noteName(midi) {
    if (!midi) return '休止';
    return NOTE_NAMES[midi % 12] + (Math.floor(midi / 12) - 1);
  }

  /* ------------------------------------------------------------------ */
  /* Layout geometry: snap, clamp, overlap, collision nudge              */
  /* ------------------------------------------------------------------ */

  var GRID = 8;
  var MIN_W = 120;
  var MIN_H = 72;
  var DEFAULT_BOUNDS = { width: 1280, height: 800 };

  function snap(value, grid) {
    var g = grid || GRID;
    return Math.round((Number(value) || 0) / g) * g;
  }
  function clampRect(rect, bounds) {
    var b = bounds || DEFAULT_BOUNDS;
    var w = clamp(snap(rect.w), MIN_W, Math.max(MIN_W, b.width));
    var hgt = clamp(snap(rect.h), MIN_H, Math.max(MIN_H, b.height));
    return {
      x: clamp(snap(rect.x), 0, Math.max(0, b.width - w)),
      y: clamp(snap(rect.y), 0, Math.max(0, b.height - hgt)),
      w: w, h: hgt
    };
  }
  function rectsOverlap(a, b, gap) {
    var g = gap || 0;
    return a.x < b.x + b.w + g && a.x + a.w + g > b.x &&
      a.y < b.y + b.h + g && a.y + a.h + g > b.y;
  }
  function overlapArea(a, b) {
    var w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    var hgt = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return (w > 0 && hgt > 0) ? w * hgt : 0;
  }
  /* Nudge `rect` until it no longer overlaps `others`: try pushing right,
     then down, then scan a coarse grid for the nearest free slot. Always
     returns a clamped rect; if the desktop is full, returns the clamped
     original (overlap tolerated rather than losing the widget). */
  function resolveCollision(rect, others, bounds) {
    var b = bounds || DEFAULT_BOUNDS;
    var cur = clampRect(rect, b);
    var list = (others || []).filter(function (o) { return o && o.visible !== false; });
    function hits(r) {
      return list.some(function (o) { return rectsOverlap(r, o, 4); });
    }
    if (!hits(cur)) return cur;
    var attempts = [];
    list.forEach(function (o) {
      if (!rectsOverlap(cur, o, 4)) return;
      attempts.push({ x: o.x + o.w + GRID, y: cur.y, w: cur.w, h: cur.h });
      attempts.push({ x: cur.x, y: o.y + o.h + GRID, w: cur.w, h: cur.h });
      attempts.push({ x: o.x - cur.w - GRID, y: cur.y, w: cur.w, h: cur.h });
      attempts.push({ x: cur.x, y: o.y - cur.h - GRID, w: cur.w, h: cur.h });
    });
    for (var i = 0; i < attempts.length; i++) {
      var cand = clampRect(attempts[i], b);
      if (!hits(cand)) return cand;
    }
    var best = null;
    var bestDist = Infinity;
    for (var y = 0; y + cur.h <= b.height; y += GRID * 2) {
      for (var x = 0; x + cur.w <= b.width; x += GRID * 2) {
        var slot = { x: x, y: y, w: cur.w, h: cur.h };
        if (hits(slot)) continue;
        var dist = Math.abs(x - cur.x) + Math.abs(y - cur.y);
        if (dist < bestDist) { bestDist = dist; best = slot; }
      }
    }
    return best || cur;
  }
  function findFreeSpot(size, others, bounds, origin) {
    var o = origin || { x: 24, y: 24 };
    return resolveCollision(
      { x: o.x, y: o.y, w: size.w, h: size.h }, others, bounds);
  }
  function layoutStats(instances, bounds) {
    var b = bounds || DEFAULT_BOUNDS;
    var visible = (instances || []).filter(function (i) { return i.visible !== false; });
    var area = visible.reduce(function (a, i) { return a + i.w * i.h; }, 0);
    var overlaps = 0;
    for (var i = 0; i < visible.length; i++) {
      for (var j = i + 1; j < visible.length; j++) {
        if (rectsOverlap(visible[i], visible[j])) overlaps++;
      }
    }
    return {
      total: (instances || []).length, visible: visible.length,
      hidden: (instances || []).length - visible.length,
      coveragePct: Math.round(area / Math.max(1, b.width * b.height) * 100),
      overlappingPairs: overlaps
    };
  }

  /* ------------------------------------------------------------------ */
  /* Widget registry + instances                                         */
  /* ------------------------------------------------------------------ */

  var STORAGE_KEY = 'os2:widgets';
  var META_KEY = 'os2:widgets:meta';
  var widgetTypes = {};       /* type -> definition */
  var widgetTypeOrder = [];
  var instances = [];         /* [{uid,type,x,y,w,h,config,visible}] */
  var meta = { showAll: true, editMode: false, preset: '' };
  var uidCounter = 0;
  var loaded = false;

  function nextUid() {
    uidCounter++;
    return 'w' + Date.now().toString(36) + '-' + uidCounter.toString(36) + '-' +
      Math.floor(Math.random() * 46656).toString(36);
  }
  function defineWidget(def) {
    if (!isObj(def) || !def.type || typeof def.render !== 'function') {
      throw new Error('defineWidget 需要 type 與 render(el, config, api)');
    }
    var size = def.defaultSize || {};
    var normalized = {
      type: String(def.type),
      name: String(def.name || def.type),
      icon: String(def.icon || '🧩'),
      description: String(def.description || ''),
      category: String(def.category || '一般'),
      defaultSize: {
        w: clamp(size.w || 220, MIN_W, 900),
        h: clamp(size.h || 160, MIN_H, 700)
      },
      defaultConfig: isObj(def.defaultConfig) ? clone(def.defaultConfig) : {},
      configSchema: Array.isArray(def.configSchema) ? def.configSchema : [],
      refreshMs: def.refreshMs == null ? 0 : Math.max(0, Math.floor(def.refreshMs)),
      render: def.render
    };
    if (!widgetTypes[normalized.type]) widgetTypeOrder.push(normalized.type);
    widgetTypes[normalized.type] = normalized;
    return normalized;
  }
  function getWidgetType(type) { return widgetTypes[type] || null; }
  function listWidgetTypes() {
    return widgetTypeOrder.map(function (t) { return widgetTypes[t]; });
  }
  function defaultConfigFor(type) {
    var def = widgetTypes[type];
    var cfg = def ? clone(def.defaultConfig) : {};
    if (def) {
      def.configSchema.forEach(function (field) {
        if (cfg[field.key] === undefined && field.default !== undefined) {
          cfg[field.key] = clone(field.default);
        }
      });
    }
    return cfg;
  }
  function normalizeInstance(raw, bounds) {
    if (!isObj(raw) || !widgetTypes[raw.type]) return null;
    var def = widgetTypes[raw.type];
    var rect = clampRect({
      x: raw.x == null ? 24 : raw.x, y: raw.y == null ? 24 : raw.y,
      w: raw.w == null ? def.defaultSize.w : raw.w,
      h: raw.h == null ? def.defaultSize.h : raw.h
    }, bounds);
    var config = defaultConfigFor(raw.type);
    if (isObj(raw.config)) {
      Object.keys(raw.config).forEach(function (k) { config[k] = raw.config[k]; });
    }
    return {
      uid: raw.uid ? String(raw.uid) : nextUid(),
      type: raw.type, x: rect.x, y: rect.y, w: rect.w, h: rect.h,
      config: config, visible: raw.visible !== false
    };
  }
  function normalizeLayout(raw, bounds) {
    var list = Array.isArray(raw) ? raw
      : (isObj(raw) && Array.isArray(raw.widgets) ? raw.widgets : []);
    var seen = {};
    var out = [];
    list.forEach(function (item) {
      var inst = normalizeInstance(item, bounds);
      if (!inst) return;
      if (seen[inst.uid]) inst.uid = nextUid();
      seen[inst.uid] = true;
      out.push(inst);
    });
    return out;
  }
  function persist() {
    sSet(STORAGE_KEY, clone(instances));
    sSet(META_KEY, clone(meta));
    emit('os2:widgets:changed', {
      count: instances.length, showAll: meta.showAll, editMode: meta.editMode
    });
  }
  function loadInstances(bounds) {
    instances = normalizeLayout(sGet(STORAGE_KEY, []), bounds || currentBounds());
    var savedMeta = sGet(META_KEY, null);
    if (isObj(savedMeta)) {
      meta.showAll = savedMeta.showAll !== false;
      meta.editMode = !!savedMeta.editMode;
      meta.preset = String(savedMeta.preset || '');
    }
    loaded = true;
    return instances;
  }
  function ensureLoaded() {
    if (!loaded) loadInstances();
  }
  function currentBounds() {
    if (inBrowser() && typeof window !== 'undefined' && window.innerWidth) {
      return {
        width: Math.max(360, window.innerWidth),
        height: Math.max(320, window.innerHeight - 48)
      };
    }
    return clone(DEFAULT_BOUNDS);
  }
  function getInstances() {
    ensureLoaded();
    return clone(instances);
  }
  function findInstance(uid) {
    ensureLoaded();
    for (var i = 0; i < instances.length; i++) {
      if (instances[i].uid === uid) return instances[i];
    }
    return null;
  }
  function addInstance(type, opts) {
    ensureLoaded();
    opts = opts || {};
    var def = widgetTypes[type];
    if (!def) return null;
    var bounds = opts.bounds || currentBounds();
    var size = {
      w: opts.w || def.defaultSize.w, h: opts.h || def.defaultSize.h
    };
    var rect;
    if (opts.x != null && opts.y != null) {
      rect = clampRect({ x: opts.x, y: opts.y, w: size.w, h: size.h }, bounds);
      if (opts.avoidCollision !== false) {
        rect = resolveCollision(rect, instances, bounds);
      }
    } else {
      rect = findFreeSpot(size, instances, bounds, opts.origin);
    }
    var config = defaultConfigFor(type);
    if (isObj(opts.config)) {
      Object.keys(opts.config).forEach(function (k) { config[k] = opts.config[k]; });
    }
    var inst = {
      uid: nextUid(), type: type, x: rect.x, y: rect.y, w: rect.w, h: rect.h,
      config: config, visible: opts.visible !== false
    };
    instances.push(inst);
    persist();
    refreshOverlay();
    return clone(inst);
  }
  function removeInstance(uid) {
    ensureLoaded();
    var before = instances.length;
    instances = instances.filter(function (i) { return i.uid !== uid; });
    if (instances.length === before) return false;
    persist();
    refreshOverlay();
    return true;
  }
  function duplicateInstance(uid, bounds) {
    var src = findInstance(uid);
    if (!src) return null;
    return addInstance(src.type, {
      x: src.x + 24, y: src.y + 24, w: src.w, h: src.h,
      config: clone(src.config), bounds: bounds
    });
  }
  function moveInstance(uid, x, y, opts) {
    opts = opts || {};
    var inst = findInstance(uid);
    if (!inst) return null;
    var bounds = opts.bounds || currentBounds();
    var rect = clampRect({ x: x, y: y, w: inst.w, h: inst.h }, bounds);
    if (opts.avoidCollision) {
      rect = resolveCollision(rect,
        instances.filter(function (i) { return i.uid !== uid; }), bounds);
    }
    inst.x = rect.x;
    inst.y = rect.y;
    if (opts.persist !== false) persist();
    return clone(inst);
  }
  function resizeInstance(uid, w, hgt, opts) {
    opts = opts || {};
    var inst = findInstance(uid);
    if (!inst) return null;
    var bounds = opts.bounds || currentBounds();
    var rect = clampRect({ x: inst.x, y: inst.y, w: w, h: hgt }, bounds);
    inst.w = rect.w;
    inst.h = rect.h;
    inst.x = rect.x;
    inst.y = rect.y;
    if (opts.persist !== false) persist();
    return clone(inst);
  }
  function updateConfig(uid, patch) {
    var inst = findInstance(uid);
    if (!inst || !isObj(patch)) return null;
    Object.keys(patch).forEach(function (k) { inst.config[k] = patch[k]; });
    persist();
    return clone(inst);
  }
  function setInstanceVisible(uid, visible) {
    var inst = findInstance(uid);
    if (!inst) return false;
    inst.visible = !!visible;
    persist();
    refreshOverlay();
    return true;
  }
  function clearInstances() {
    ensureLoaded();
    var n = instances.length;
    instances = [];
    meta.preset = '';
    persist();
    refreshOverlay();
    return n;
  }
  function setShowAll(show) {
    ensureLoaded();
    meta.showAll = !!show;
    persist();
    refreshOverlay();
    return meta.showAll;
  }
  function toggleShowAll() { return setShowAll(!meta.showAll); }
  function setEditMode(on) {
    ensureLoaded();
    meta.editMode = !!on;
    persist();
    refreshOverlay();
    return meta.editMode;
  }
  function getMeta() { ensureLoaded(); return clone(meta); }

  /* Layout presets: named arrangements placed relative to the bounds. */
  var PRESETS = {
    work: {
      id: 'work', name: '工作', icon: '💼',
      description: '時鐘、月曆、待辦與系統狀態，專注模式。',
      items: [
        { type: 'digital-clock', x: 24, y: 24 },
        { type: 'calendar', x: 24, y: 176 },
        { type: 'todo-summary', x: 296, y: 24 },
        { type: 'system-stats', x: 296, y: 240 },
        { type: 'sticky-note', x: 568, y: 24 },
        { type: 'notifications', x: 568, y: 248 }
      ]
    },
    leisure: {
      id: 'leisure', name: '休閒', icon: '🌿',
      description: '天氣、音樂、每日一句與世界時鐘，放鬆一下。',
      items: [
        { type: 'analog-clock', x: 24, y: 24 },
        { type: 'weather', x: 232, y: 24 },
        { type: 'daily-quote', x: 24, y: 264 },
        { type: 'music-mini', x: 320, y: 264 },
        { type: 'world-clock', x: 568, y: 24 },
        { type: 'habits', x: 568, y: 264 }
      ]
    },
    minimal: {
      id: 'minimal', name: '極簡', icon: '◐',
      description: '只留時鐘與搜尋，桌面乾乾淨淨。',
      items: [
        { type: 'digital-clock', x: 24, y: 24 },
        { type: 'app-search', x: 24, y: 176 }
      ]
    }
  };
  function listPresets() {
    return Object.keys(PRESETS).map(function (k) { return PRESETS[k]; });
  }
  function buildPreset(presetId, bounds) {
    var preset = PRESETS[presetId];
    if (!preset) return null;
    var b = bounds || currentBounds();
    var placed = [];
    preset.items.forEach(function (item) {
      var def = widgetTypes[item.type];
      if (!def) return;
      var rect = resolveCollision({
        x: item.x, y: item.y,
        w: item.w || def.defaultSize.w, h: item.h || def.defaultSize.h
      }, placed, b);
      placed.push({
        uid: nextUid(), type: item.type, x: rect.x, y: rect.y,
        w: rect.w, h: rect.h,
        config: Object.assign(defaultConfigFor(item.type), clone(item.config || {})),
        visible: true
      });
    });
    return placed;
  }
  function applyPreset(presetId, bounds) {
    var built = buildPreset(presetId, bounds);
    if (!built) return null;
    ensureLoaded();
    instances = built;
    meta.preset = presetId;
    meta.showAll = true;
    persist();
    refreshOverlay();
    return clone(instances);
  }
  function exportLayout() {
    ensureLoaded();
    return JSON.stringify({
      app: 'kavalan-everything', kind: 'os2-widgets-layout', version: 1,
      exportedAt: new Date().toISOString(),
      meta: { showAll: meta.showAll, preset: meta.preset },
      widgets: clone(instances)
    }, null, 2);
  }
  function importLayout(json, bounds) {
    var parsed;
    try {
      parsed = typeof json === 'string' ? JSON.parse(json) : json;
    } catch (e) {
      return { ok: false, error: 'JSON 解析失敗：' + e.message, count: 0 };
    }
    if (!isObj(parsed) && !Array.isArray(parsed)) {
      return { ok: false, error: '版面格式不正確', count: 0 };
    }
    var normalized = normalizeLayout(parsed, bounds || currentBounds());
    var rawCount = Array.isArray(parsed) ? parsed.length
      : (Array.isArray(parsed.widgets) ? parsed.widgets.length : 0);
    ensureLoaded();
    instances = normalized;
    if (isObj(parsed.meta)) {
      meta.showAll = parsed.meta.showAll !== false;
      meta.preset = String(parsed.meta.preset || '');
    }
    persist();
    refreshOverlay();
    return {
      ok: true, count: normalized.length,
      skipped: Math.max(0, rawCount - normalized.length)
    };
  }

  /* ------------------------------------------------------------------ */
  /* Desktop overlay (browser only)                                      */
  /* ------------------------------------------------------------------ */

  var overlayEl = null;
  var liveWidgets = {};       /* uid -> {el, body, timer, cleanup} */
  var openMenuEl = null;
  var openConfigEl = null;

  function ensureOverlay() {
    if (!inBrowser() || !document.body) return null;
    if (overlayEl && overlayEl.parentNode) return overlayEl;
    overlayEl = h('div',
      'position:fixed;inset:0;z-index:40;pointer-events:none;' +
      'font-family:inherit;', null, document.body);
    overlayEl.id = 'os2-widgets-overlay';
    overlayEl.setAttribute('aria-label', '桌面小工具');
    return overlayEl;
  }
  function closeMenu() {
    if (openMenuEl && openMenuEl.parentNode) openMenuEl.parentNode.removeChild(openMenuEl);
    openMenuEl = null;
  }
  function closeConfig() {
    if (openConfigEl && openConfigEl.parentNode) {
      openConfigEl.parentNode.removeChild(openConfigEl);
    }
    openConfigEl = null;
  }
  function teardownLive(uid) {
    var live = liveWidgets[uid];
    if (!live) return;
    if (live.timer) clearInterval(live.timer);
    if (typeof live.cleanup === 'function') {
      try { live.cleanup(); } catch (e) { /* widget cleanup */ }
    }
    if (live.el && live.el.parentNode) live.el.parentNode.removeChild(live.el);
    delete liveWidgets[uid];
  }
  function teardownAllLive() {
    Object.keys(liveWidgets).forEach(teardownLive);
    closeMenu();
    closeConfig();
  }
  function widgetApi(inst) {
    return {
      uid: inst.uid,
      type: inst.type,
      getConfig: function () {
        var cur = findInstance(inst.uid);
        return cur ? clone(cur.config) : clone(inst.config);
      },
      updateConfig: function (patch, rerender) {
        updateConfig(inst.uid, patch);
        if (rerender) refreshOverlay();
      },
      refresh: function () { refreshOverlay(); },
      remove: function () { removeInstance(inst.uid); },
      openApp: openApp,
      notify: notify,
      storage: { get: sGet, set: sSet },
      editMode: function () { return meta.editMode; }
    };
  }
  function renderInstance(inst, parent) {
    var def = widgetTypes[inst.type];
    if (!def) return;
    var el = h('section', GLASS + 'position:absolute;pointer-events:auto;' +
      'left:' + inst.x + 'px;top:' + inst.y + 'px;width:' + inst.w +
      'px;height:' + inst.h + 'px;display:flex;flex-direction:column;' +
      (meta.editMode ? 'outline:2px dashed rgba(77,163,255,.85);outline-offset:2px;' : ''),
      null, parent);
    el.dataset.uid = inst.uid;
    el.dataset.type = inst.type;

    var header = h('div',
      'display:flex;align-items:center;gap:6px;padding:6px 10px;flex:0 0 auto;' +
      'cursor:' + (meta.editMode ? 'move' : 'grab') + ';user-select:none;' +
      'touch-action:none;border-bottom:1px solid rgba(255,255,255,.12);', null, el);
    h('span', 'font-size:14px;', def.icon, header);
    h('span', 'font-size:12px;font-weight:600;letter-spacing:.04em;flex:1;' +
      'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', def.name, header);
    var menuBtn = h('button',
      'border:none;background:transparent;color:inherit;cursor:pointer;' +
      'font-size:15px;line-height:1;padding:2px 4px;border-radius:5px;',
      '⋯', header);
    menuBtn.type = 'button';
    menuBtn.title = '小工具選項';
    menuBtn.addEventListener('pointerdown', function (ev) { ev.stopPropagation(); });
    menuBtn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      showContextMenu(inst, el);
    });
    if (meta.editMode) {
      var removeBtn = h('button',
        'border:none;background:rgba(220,60,60,.85);color:#fff;cursor:pointer;' +
        'font-size:12px;line-height:1;padding:3px 7px;border-radius:10px;',
        '✕', header);
      removeBtn.type = 'button';
      removeBtn.title = '移除小工具';
      removeBtn.addEventListener('pointerdown', function (ev) { ev.stopPropagation(); });
      removeBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        removeInstance(inst.uid);
        notify('小工具', '已移除「' + def.name + '」', def.icon);
      });
    }

    var body = h('div',
      'flex:1;min-height:0;overflow:auto;padding:10px;box-sizing:border-box;',
      null, el);
    var live = { el: el, body: body, timer: null, cleanup: null };
    liveWidgets[inst.uid] = live;

    var result = null;
    try {
      result = def.render(body, clone(inst.config), widgetApi(inst));
    } catch (err) {
      body.innerHTML = '';
      h('div', 'color:#ffb3b3;font-size:12px;',
        '小工具載入失敗：' + (err && err.message ? err.message : err), body);
    }
    if (typeof result === 'function') live.cleanup = result;
    else if (isObj(result)) {
      if (typeof result.destroy === 'function') live.cleanup = result.destroy;
      if (typeof result.update === 'function') {
        var interval = result.interval || def.refreshMs;
        if (interval > 0) {
          live.timer = setInterval(function () {
            try { result.update(); } catch (e) { /* keep ticking */ }
          }, interval);
        }
      }
    } else if (def.refreshMs > 0 && typeof result !== 'function') {
      /* Widgets that only render once but declare refreshMs get a soft
         re-render, skipped while the user is typing inside them. */
      live.timer = setInterval(function () {
        if (body.contains(document.activeElement) &&
            /TEXTAREA|INPUT|SELECT/.test(document.activeElement.tagName)) return;
        var cur = findInstance(inst.uid);
        if (!cur || !liveWidgets[inst.uid]) return;
        body.innerHTML = '';
        try {
          var again = def.render(body, clone(cur.config), widgetApi(cur));
          if (typeof again === 'function') live.cleanup = again;
        } catch (e) { /* ignore transient render errors */ }
      }, def.refreshMs);
    }

    attachDrag(inst, el, header);
    attachResize(inst, el);
    el.addEventListener('contextmenu', function (ev) {
      ev.preventDefault();
      showContextMenu(inst, el);
    });
  }
  function refreshOverlay() {
    if (!inBrowser() || !document.body) return;
    ensureLoaded();
    var overlay = ensureOverlay();
    if (!overlay) return;
    teardownAllLive();
    overlay.innerHTML = '';
    overlay.style.display = meta.showAll ? 'block' : 'none';
    if (!meta.showAll) return;
    instances.forEach(function (inst) {
      if (inst.visible) renderInstance(inst, overlay);
    });
    if (meta.editMode) renderEditBanner(overlay);
  }
  function renderEditBanner(overlay) {
    var banner = h('div',
      'position:absolute;left:50%;bottom:64px;transform:translateX(-50%);' +
      'pointer-events:auto;display:flex;align-items:center;gap:10px;' +
      'padding:8px 14px;border-radius:999px;background:rgba(20,24,34,.92);' +
      'color:#fff;font-size:13px;box-shadow:0 8px 24px rgba(0,0,0,.4);' +
      'border:1px solid rgba(255,255,255,.25);',
      null, overlay);
    h('span', null, '✏️ 編輯模式：拖曳標題移動、拖右下角縮放（8px 格線）', banner);
    var done = h('button',
      'border:none;border-radius:999px;padding:5px 14px;cursor:pointer;' +
      'background:#2f6fed;color:#fff;font-size:13px;', '完成', banner);
    done.type = 'button';
    done.addEventListener('click', function () { setEditMode(false); });
    var add = h('button',
      'border:1px solid rgba(255,255,255,.4);border-radius:999px;padding:5px 14px;' +
      'cursor:pointer;background:transparent;color:#fff;font-size:13px;',
      '＋ 新增', banner);
    add.type = 'button';
    add.addEventListener('click', function () { openApp('os2-widgets'); });
  }

  /* Dragging: pointer capture on the header, 8px snap, bounds clamp.
     Position persists on release; live element moves without re-render. */
  function attachDrag(inst, el, handle) {
    handle.addEventListener('pointerdown', function (ev) {
      if (ev.button != null && ev.button !== 0) return;
      if (ev.target && ev.target.tagName === 'BUTTON') return;
      var cur = findInstance(inst.uid);
      if (!cur) return;
      ev.preventDefault();
      var startX = ev.clientX;
      var startY = ev.clientY;
      var origX = cur.x;
      var origY = cur.y;
      var moved = false;
      try { handle.setPointerCapture(ev.pointerId); } catch (e) { /* older engines */ }
      function onMove(moveEv) {
        var bounds = currentBounds();
        var rect = clampRect({
          x: origX + moveEv.clientX - startX,
          y: origY + moveEv.clientY - startY,
          w: cur.w, h: cur.h
        }, bounds);
        moved = moved || rect.x !== origX || rect.y !== origY;
        el.style.left = rect.x + 'px';
        el.style.top = rect.y + 'px';
        el.dataset.dragX = rect.x;
        el.dataset.dragY = rect.y;
      }
      function onUp() {
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
        handle.removeEventListener('pointercancel', onUp);
        if (!moved) return;
        var finalX = Number(el.dataset.dragX);
        var finalY = Number(el.dataset.dragY);
        var placed = moveInstance(inst.uid, finalX, finalY,
          { avoidCollision: meta.editMode });
        if (placed) {
          el.style.left = placed.x + 'px';
          el.style.top = placed.y + 'px';
        }
      }
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
      handle.addEventListener('pointercancel', onUp);
    });
  }
  function attachResize(inst, el) {
    var grip = h('div',
      'position:absolute;right:0;bottom:0;width:20px;height:20px;' +
      'cursor:nwse-resize;touch-action:none;z-index:2;' +
      'background:linear-gradient(135deg,transparent 55%,' +
      'rgba(255,255,255,.45) 55%,rgba(255,255,255,.45) 65%,transparent 65%,' +
      'transparent 75%,rgba(255,255,255,.45) 75%);',
      null, el);
    grip.title = '拖曳調整大小';
    grip.addEventListener('pointerdown', function (ev) {
      if (ev.button != null && ev.button !== 0) return;
      var cur = findInstance(inst.uid);
      if (!cur) return;
      ev.preventDefault();
      ev.stopPropagation();
      var startX = ev.clientX;
      var startY = ev.clientY;
      var origW = cur.w;
      var origH = cur.h;
      try { grip.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      function onMove(moveEv) {
        var rect = clampRect({
          x: cur.x, y: cur.y,
          w: origW + moveEv.clientX - startX,
          h: origH + moveEv.clientY - startY
        }, currentBounds());
        el.style.width = rect.w + 'px';
        el.style.height = rect.h + 'px';
        el.dataset.dragW = rect.w;
        el.dataset.dragH = rect.h;
      }
      function onUp() {
        grip.removeEventListener('pointermove', onMove);
        grip.removeEventListener('pointerup', onUp);
        grip.removeEventListener('pointercancel', onUp);
        var w = Number(el.dataset.dragW);
        var hgt = Number(el.dataset.dragH);
        if (w && hgt && (w !== origW || hgt !== origH)) {
          resizeInstance(inst.uid, w, hgt);
          refreshOverlay();
        }
      }
      grip.addEventListener('pointermove', onMove);
      grip.addEventListener('pointerup', onUp);
      grip.addEventListener('pointercancel', onUp);
    });
  }

  function showContextMenu(inst, anchorEl) {
    closeMenu();
    closeConfig();
    var def = widgetTypes[inst.type];
    var rect = anchorEl.getBoundingClientRect();
    var menu = h('div',
      'position:fixed;z-index:60;min-width:168px;padding:5px;pointer-events:auto;' +
      'background:rgba(28,32,44,.97);color:#f2f4f8;border-radius:10px;' +
      'border:1px solid rgba(255,255,255,.22);box-shadow:0 12px 32px rgba(0,0,0,.45);' +
      'font-size:13px;', null, document.body);
    menu.style.left = clamp(rect.left, 8, window.innerWidth - 188) + 'px';
    menu.style.top = clamp(rect.bottom + 6, 8, window.innerHeight - 220) + 'px';
    openMenuEl = menu;
    function item(label, fn, danger) {
      var row = h('button',
        'display:block;width:100%;text-align:left;border:none;cursor:pointer;' +
        'padding:7px 10px;border-radius:7px;background:transparent;' +
        'color:' + (danger ? '#ff9d9d' : 'inherit') + ';font-size:13px;',
        label, menu);
      row.type = 'button';
      row.addEventListener('mouseenter', function () {
        row.style.background = 'rgba(255,255,255,.12)';
      });
      row.addEventListener('mouseleave', function () {
        row.style.background = 'transparent';
      });
      row.addEventListener('click', function () { closeMenu(); fn(); });
      return row;
    }
    item('⚙️ 設定…', function () { showConfigPanel(inst, anchorEl); });
    item('⧉ 複製一份', function () {
      var copy = duplicateInstance(inst.uid);
      if (copy) notify('小工具', '已複製「' + def.name + '」', def.icon);
    });
    item(meta.editMode ? '✔ 離開編輯模式' : '✏️ 編輯桌面', function () {
      setEditMode(!meta.editMode);
    });
    item('🙈 隱藏這個小工具', function () { setInstanceVisible(inst.uid, false); });
    item('🗑️ 移除', function () {
      removeInstance(inst.uid);
      notify('小工具', '已移除「' + def.name + '」', def.icon);
    }, true);
    setTimeout(function () {
      document.addEventListener('pointerdown', function dismiss(ev) {
        if (openMenuEl && !openMenuEl.contains(ev.target)) {
          closeMenu();
          document.removeEventListener('pointerdown', dismiss);
        }
      });
    }, 0);
  }

  /* Config panel generated from the widget's configSchema. Field types:
     text, textarea, number, select, color, date, checkbox. */
  function showConfigPanel(inst, anchorEl) {
    closeConfig();
    closeMenu();
    var def = widgetTypes[inst.type];
    var cur = findInstance(inst.uid) || inst;
    var rect = anchorEl.getBoundingClientRect();
    var panel = h('div',
      'position:fixed;z-index:61;width:264px;max-height:70vh;overflow:auto;' +
      'padding:12px;pointer-events:auto;background:rgba(28,32,44,.98);' +
      'color:#f2f4f8;border-radius:12px;border:1px solid rgba(255,255,255,.22);' +
      'box-shadow:0 14px 36px rgba(0,0,0,.5);font-size:13px;box-sizing:border-box;',
      null, document.body);
    panel.style.left = clamp(rect.left, 8, window.innerWidth - 280) + 'px';
    panel.style.top = clamp(rect.bottom + 6, 8, window.innerHeight - 320) + 'px';
    openConfigEl = panel;
    var titleRow = h('div', 'display:flex;align-items:center;gap:6px;margin-bottom:8px;', null, panel);
    h('span', 'flex:1;font-weight:700;', def.icon + ' ' + def.name + ' 設定', titleRow);
    var closeBtn = h('button',
      'border:none;background:transparent;color:inherit;cursor:pointer;font-size:15px;',
      '✕', titleRow);
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', closeConfig);

    var draft = clone(cur.config);
    if (!def.configSchema.length) {
      h('div', MUTED, '這個小工具沒有可調整的設定。', panel);
    }
    def.configSchema.forEach(function (field) {
      var wrap = h('label', 'display:block;margin:8px 0;', null, panel);
      h('span', 'display:block;margin-bottom:3px;opacity:.85;', field.label || field.key, wrap);
      var input;
      var value = draft[field.key];
      if (field.type === 'select') {
        input = h('select', INPUT + 'width:100%;background:rgba(255,255,255,.08);', null, wrap);
        (field.options || []).forEach(function (opt) {
          var o = h('option', null,
            isObj(opt) ? opt.label : String(opt), input);
          o.value = isObj(opt) ? opt.value : String(opt);
          if (String(o.value) === String(value)) o.selected = true;
        });
        input.addEventListener('change', function () { draft[field.key] = input.value; });
      } else if (field.type === 'textarea') {
        input = h('textarea', INPUT + 'width:100%;min-height:64px;resize:vertical;', null, wrap);
        input.value = value == null ? '' : String(value);
        input.addEventListener('input', function () { draft[field.key] = input.value; });
      } else if (field.type === 'checkbox') {
        input = h('input', 'width:18px;height:18px;vertical-align:middle;', null, wrap);
        input.type = 'checkbox';
        input.checked = !!value;
        input.addEventListener('change', function () { draft[field.key] = input.checked; });
      } else if (field.type === 'color') {
        input = h('input', 'width:100%;height:34px;border:none;background:none;cursor:pointer;', null, wrap);
        input.type = 'color';
        input.value = /^#[0-9a-f]{6}$/i.test(String(value || '')) ? value : '#ffd60a';
        input.addEventListener('input', function () { draft[field.key] = input.value; });
      } else if (field.type === 'number') {
        input = h('input', INPUT + 'width:100%;', null, wrap);
        input.type = 'number';
        if (field.min != null) input.min = field.min;
        if (field.max != null) input.max = field.max;
        if (field.step != null) input.step = field.step;
        input.value = value == null ? '' : value;
        input.addEventListener('input', function () {
          draft[field.key] = input.value === '' ? null : Number(input.value);
        });
      } else if (field.type === 'date') {
        input = h('input', INPUT + 'width:100%;color-scheme:dark;', null, wrap);
        input.type = 'date';
        input.value = value || '';
        input.addEventListener('change', function () { draft[field.key] = input.value; });
      } else {
        input = h('input', INPUT + 'width:100%;', null, wrap);
        input.type = 'text';
        input.value = value == null ? '' : String(value);
        if (field.placeholder) input.placeholder = field.placeholder;
        input.addEventListener('input', function () { draft[field.key] = input.value; });
      }
      if (field.help) h('span', MUTED + 'display:block;margin-top:2px;', field.help, wrap);
    });

    var actions = h('div', 'display:flex;gap:6px;margin-top:12px;', null, panel);
    var save = btn('套用', actions, function () {
      updateConfig(inst.uid, draft);
      closeConfig();
      refreshOverlay();
      notify('小工具', '「' + def.name + '」設定已套用', def.icon);
    });
    save.style.cssText = BTN_ON + 'flex:1;';
    btn('重設預設', actions, function () {
      updateConfig(inst.uid, defaultConfigFor(inst.type));
      closeConfig();
      refreshOverlay();
    });
    btn('取消', actions, closeConfig);
  }

  /* ------------------------------------------------------------------ */
  /* Widget definitions                                                  */
  /* ------------------------------------------------------------------ */

  function drawAnalogClock(canvas, date, config) {
    var size = canvas.width;
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    var cx = size / 2;
    var cy = size / 2;
    var r = size / 2 - 6;
    ctx.clearRect(0, 0, size, size);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = config.face || 'rgba(255,255,255,.08)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(255,255,255,.5)';
    ctx.stroke();
    for (var i = 0; i < 60; i++) {
      var major = i % 5 === 0;
      var outer = handEndpoint(cx, cy, r - 3, i * 6);
      var inner = handEndpoint(cx, cy, r - (major ? 13 : 8), i * 6);
      ctx.beginPath();
      ctx.moveTo(inner.x, inner.y);
      ctx.lineTo(outer.x, outer.y);
      ctx.lineWidth = major ? 2.4 : 1;
      ctx.strokeStyle = major ? 'rgba(255,255,255,.9)' : 'rgba(255,255,255,.35)';
      ctx.stroke();
    }
    if (config.showNumbers !== false) {
      ctx.fillStyle = '#f2f4f8';
      ctx.font = '600 ' + Math.max(10, r * 0.17) + 'px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (var n = 1; n <= 12; n++) {
        var p = handEndpoint(cx, cy, r * 0.72, n * 30);
        ctx.fillText(String(n), p.x, p.y);
      }
    }
    var angles = analogAngles(date);
    function hand(deg, len, width, color) {
      var end = handEndpoint(cx, cy, len, deg);
      var tail = handEndpoint(cx, cy, -len * 0.16, deg);
      ctx.beginPath();
      ctx.moveTo(tail.x, tail.y);
      ctx.lineTo(end.x, end.y);
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.strokeStyle = color;
      ctx.stroke();
    }
    hand(angles.hourDeg, r * 0.5, Math.max(3, r * 0.055), '#f2f4f8');
    hand(angles.minuteDeg, r * 0.74, Math.max(2, r * 0.04), '#cfe3ff');
    if (config.showSecond !== false) {
      hand(angles.secondDeg, r * 0.84, 1.6, config.accent || '#ff9f0a');
    }
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(3, r * 0.05), 0, Math.PI * 2);
    ctx.fillStyle = config.accent || '#ff9f0a';
    ctx.fill();
  }

  defineWidget({
    type: 'analog-clock', name: '類比時鐘', icon: '🕰️', category: '時間',
    description: '平滑移動的指針時鐘，可選錶面與秒針。',
    defaultSize: { w: 192, h: 232 },
    defaultConfig: { showSecond: true, showNumbers: true, accent: '#ff9f0a' },
    configSchema: [
      { key: 'showSecond', label: '顯示秒針', type: 'checkbox', default: true },
      { key: 'showNumbers', label: '顯示數字', type: 'checkbox', default: true },
      { key: 'accent', label: '秒針顏色', type: 'color', default: '#ff9f0a' }
    ],
    render: function (el, config) {
      el.style.display = 'flex';
      el.style.flexDirection = 'column';
      el.style.alignItems = 'center';
      var canvas = h('canvas', 'display:block;', null, el);
      var label = h('div', 'margin-top:4px;font-size:13px;opacity:.85;', '', el);
      function fit() {
        var side = Math.max(90, Math.min(el.clientWidth - 8, el.clientHeight - 34));
        if (canvas.width !== side) { canvas.width = side; canvas.height = side; }
      }
      function update() {
        fit();
        var now = new Date();
        drawAnalogClock(canvas, now, config);
        label.textContent = formatDateZh(now);
      }
      update();
      return { update: update, interval: 250 };
    }
  });

  defineWidget({
    type: 'digital-clock', name: '數位時鐘', icon: '🕐', category: '時間',
    description: '大字時間、日期與今日進度條。',
    defaultSize: { w: 248, h: 136 },
    defaultConfig: { showSeconds: true, hour12: false, showProgress: true },
    configSchema: [
      { key: 'showSeconds', label: '顯示秒數', type: 'checkbox', default: true },
      { key: 'hour12', label: '12 小時制', type: 'checkbox', default: false },
      { key: 'showProgress', label: '今日進度條', type: 'checkbox', default: true }
    ],
    render: function (el, config) {
      var time = h('div',
        'font-size:42px;font-weight:700;letter-spacing:.02em;line-height:1.05;' +
        'font-variant-numeric:tabular-nums;', '', el);
      var date = h('div', 'font-size:13px;opacity:.82;margin-top:2px;', '', el);
      var track = null;
      var fill = null;
      if (config.showProgress !== false) {
        track = h('div',
          'height:6px;border-radius:3px;background:rgba(255,255,255,.18);' +
          'margin-top:10px;overflow:hidden;', null, el);
        fill = h('div', 'height:100%;background:#4da3ff;border-radius:3px;', null, track);
      }
      function update() {
        var now = new Date();
        time.textContent = formatTime(now, config.showSeconds !== false, !!config.hour12);
        date.textContent = formatDateZh(now) + ' · 第 ' + dayOfYear(now) + ' 天';
        if (fill) fill.style.width = (dayProgress(now) * 100).toFixed(1) + '%';
      }
      update();
      return { update: update, interval: 500 };
    }
  });

  defineWidget({
    type: 'calendar', name: '月曆', icon: '📅', category: '時間',
    description: '月曆格線，標示今天與行事曆事件（若有）。',
    defaultSize: { w: 256, h: 288 },
    defaultConfig: { weekStart: '0', showEvents: true },
    configSchema: [
      { key: 'weekStart', label: '每週起始', type: 'select', default: '0',
        options: [{ value: '0', label: '星期日' }, { value: '1', label: '星期一' }] },
      { key: 'showEvents', label: '顯示事件標記', type: 'checkbox', default: true }
    ],
    render: function (el, config) {
      var now = new Date();
      var view = { year: now.getFullYear(), month: now.getMonth() };
      var selectedKey = dateKey(now);
      function draw() {
        el.innerHTML = '';
        var grid = monthGrid(view.year, view.month, Number(config.weekStart || 0), new Date());
        var events = config.showEvents === false ? {} : calendarEvents();
        var head = h('div', 'display:flex;align-items:center;gap:4px;margin-bottom:6px;', null, el);
        var prev = btn('‹', head, function () {
          view = shiftMonth(view.year, view.month, -1); draw();
        }, '上個月');
        prev.style.cssText = BTN + 'padding:2px 9px;';
        h('div', 'flex:1;text-align:center;font-weight:700;font-size:14px;', grid.title, head);
        var todayBtn = btn('今天', head, function () {
          var t = new Date();
          view = { year: t.getFullYear(), month: t.getMonth() };
          selectedKey = dateKey(t);
          draw();
        });
        todayBtn.style.cssText = BTN + 'padding:2px 8px;font-size:12px;';
        var next = btn('›', head, function () {
          view = shiftMonth(view.year, view.month, 1); draw();
        }, '下個月');
        next.style.cssText = BTN + 'padding:2px 9px;';

        var table = h('div',
          'display:grid;grid-template-columns:repeat(7,1fr);gap:2px;text-align:center;',
          null, el);
        grid.weekdays.forEach(function (wd, idx) {
          var weekend = (idx + grid.weekStart) % 7 === 0 || (idx + grid.weekStart) % 7 === 6;
          h('div', 'font-size:11px;padding:2px 0;opacity:.75;' +
            (weekend ? 'color:#ff9d9d;' : ''), wd, table);
        });
        grid.weeks.forEach(function (week) {
          week.forEach(function (cell) {
            var dayEvents = eventsOn(events, cell.key);
            var style = 'position:relative;padding:5px 0 8px;border-radius:7px;' +
              'font-size:12.5px;cursor:pointer;border:1px solid transparent;' +
              (cell.inMonth ? '' : 'opacity:.32;') +
              (cell.isWeekend && cell.inMonth ? 'color:#ffb3b3;' : '') +
              (cell.isToday ? 'background:#2f6fed;color:#fff;font-weight:700;' : '') +
              (cell.key === selectedKey && !cell.isToday
                ? 'border-color:rgba(255,255,255,.55);' : '');
            var cellEl = h('div', style, String(cell.day), table);
            cellEl.title = cell.key +
              (dayEvents.length ? '\n' + dayEvents.map(function (e) {
                return (e.time ? e.time + ' ' : '') + e.title;
              }).join('\n') : '');
            if (dayEvents.length) {
              var dots = h('div',
                'position:absolute;left:0;right:0;bottom:2px;display:flex;' +
                'justify-content:center;gap:2px;', null, cellEl);
              dayEvents.slice(0, 3).forEach(function (ev) {
                h('span', 'width:4px;height:4px;border-radius:50%;background:' +
                  esc(ev.color) + ';', null, dots);
              });
            }
            cellEl.addEventListener('click', function () {
              selectedKey = cell.key;
              if (!cell.inMonth) {
                view = { year: cell.date.getFullYear(), month: cell.date.getMonth() };
              }
              draw();
            });
          });
        });
        var selEvents = eventsOn(events, selectedKey);
        var foot = h('div', 'margin-top:7px;font-size:12px;min-height:16px;', null, el);
        if (selEvents.length) {
          foot.textContent = relativeDayLabel(selectedKey) + '：' +
            selEvents.map(function (e) {
              return (e.time ? e.time + ' ' : '') + e.title;
            }).join('、');
        } else {
          var upcoming = upcomingEvents(events, new Date(), 1);
          foot.style.opacity = '.72';
          foot.textContent = upcoming.length
            ? '下一個事件：' + upcoming[0].key + ' ' + upcoming[0].title
            : selectedKey + '（' + relativeDayLabel(selectedKey) + '）無事件';
        }
      }
      draw();
      return { update: draw, interval: 60000 };
    }
  });

  defineWidget({
    type: 'weather', name: '天氣（示意）', icon: '🌤️', category: '資訊',
    description: '依城市與日期決定的示意天氣，含逐時與七日預報。',
    defaultSize: { w: 272, h: 264 },
    defaultConfig: { city: 'taipei', showForecast: true },
    configSchema: [
      { key: 'city', label: '城市', type: 'select', default: 'taipei',
        options: WEATHER_CITIES.map(function (c) {
          return { value: c.id, label: c.name };
        }) },
      { key: 'showForecast', label: '七日預報', type: 'checkbox', default: true }
    ],
    render: function (el, config, api) {
      function draw() {
        el.innerHTML = '';
        var now = new Date();
        var day = weatherDay(config.city || 'taipei', now);
        var current = tempAtHour(day, now.getHours());
        var head = h('div', 'display:flex;align-items:flex-start;gap:8px;', null, el);
        var left = h('div', 'flex:1;', null, head);
        var citySelect = h('select',
          'background:transparent;border:none;color:inherit;font-size:15px;' +
          'font-weight:700;cursor:pointer;padding:0;', null, left);
        WEATHER_CITIES.forEach(function (c) {
          var o = h('option', 'color:#111;', c.name, citySelect);
          o.value = c.id;
          if (c.id === day.city.id) o.selected = true;
        });
        citySelect.title = '切換城市（示意資料）';
        citySelect.addEventListener('change', function () {
          config.city = citySelect.value;
          api.updateConfig({ city: citySelect.value });
          draw();
        });
        h('div', MUTED, day.condition.name + ' · 示意資料，非即時天氣', left);
        h('div', 'font-size:38px;line-height:1;', day.condition.icon, head);
        var tempRow = h('div', 'display:flex;align-items:baseline;gap:8px;margin-top:2px;', null, el);
        h('span', 'font-size:40px;font-weight:700;line-height:1;',
          Math.round(current) + '°', tempRow);
        h('span', MUTED, '體感 ' + Math.round(feelsLike(current, day.humidity, day.windKmh)) +
          '° · 高 ' + Math.round(day.high) + '° / 低 ' + Math.round(day.low) + '°', tempRow);

        var grid = h('div',
          'display:grid;grid-template-columns:1fr 1fr;gap:3px 12px;margin-top:8px;font-size:12px;',
          null, el);
        [
          ['💧 濕度', day.humidity + '%'],
          ['🌬️ 風', day.windDir + '風 ' + day.windKmh + ' km/h（' + windLabel(day.windKmh) + '）'],
          ['☀️ 紫外線', day.uv + '（' + day.uvLabel + '）'],
          ['🍃 AQI 示意', day.aqi + '（' + day.aqiLabel + '）'],
          ['☔ 降雨機率', day.precipChance + '%'],
          ['🌅 日出/日落', day.sunrise + ' / ' + day.sunset]
        ].forEach(function (pair) {
          var cell = h('div', 'display:flex;justify-content:space-between;gap:6px;', null, grid);
          h('span', 'opacity:.75;', pair[0], cell);
          h('span', 'text-align:right;', pair[1], cell);
        });

        var hourly = h('div',
          'display:flex;gap:2px;margin-top:9px;align-items:flex-end;height:44px;', null, el);
        var temps = day.hourly.map(function (x) { return x.temp; });
        var lo = Math.min.apply(null, temps);
        var hi = Math.max.apply(null, temps);
        day.hourly.forEach(function (slot) {
          var col = h('div',
            'flex:1;display:flex;flex-direction:column;align-items:center;gap:2px;height:100%;' +
            'justify-content:flex-end;', null, hourly);
          col.title = pad2(slot.hour) + ':00 ' + slot.temp + '°C，降雨 ' + slot.precip + '%';
          var barH = 6 + (slot.temp - lo) / Math.max(1, hi - lo) * 26;
          h('div', 'width:100%;height:' + barH.toFixed(0) + 'px;border-radius:2px 2px 0 0;' +
            'background:' + (slot.hour === now.getHours() ? '#ff9f0a' : 'rgba(77,163,255,.75)') + ';',
            null, col);
          if (slot.hour % 6 === 0) {
            h('span', 'font-size:9px;opacity:.65;', pad2(slot.hour), col);
          }
        });

        if (config.showForecast !== false) {
          var fc = h('div', 'margin-top:8px;border-top:1px solid rgba(255,255,255,.14);' +
            'padding-top:6px;', null, el);
          weatherForecast(day.city.id, now, 7).forEach(function (d, idx) {
            var row = h('div',
              'display:flex;align-items:center;gap:7px;font-size:12px;padding:1.5px 0;',
              null, fc);
            h('span', 'width:34px;opacity:.85;',
              idx === 0 ? '今天' : '週' + WEEKDAYS_ZH[d.weekday], row);
            h('span', null, d.condition.icon, row);
            h('span', 'flex:1;opacity:.75;', d.condition.name, row);
            h('span', 'opacity:.75;', '☔' + d.precipChance + '%', row);
            h('span', 'font-variant-numeric:tabular-nums;',
              Math.round(d.low) + '° – ' + Math.round(d.high) + '°', row);
          });
        }
      }
      draw();
      return { update: draw, interval: 300000 };
    }
  });

  var STICKY_COLORS = ['#ffd60a', '#ff9f0a', '#ff6482', '#64d2ff', '#30d158', '#bf5af2'];
  defineWidget({
    type: 'sticky-note', name: '便利貼', icon: '🗒️', category: '生產力',
    description: '可直接編輯、自動儲存的彩色便利貼。',
    defaultSize: { w: 224, h: 208 },
    defaultConfig: { text: '在這裡寫下想法…', color: '#ffd60a', fontSize: 15 },
    configSchema: [
      { key: 'color', label: '顏色', type: 'color', default: '#ffd60a' },
      { key: 'fontSize', label: '字體大小', type: 'number', default: 15, min: 11, max: 26 }
    ],
    render: function (el, config, api) {
      var color = config.color || '#ffd60a';
      el.style.background = color;
      el.style.color = '#26220a';
      el.style.borderRadius = '4px';
      el.style.margin = '-10px';
      el.style.padding = '10px';
      el.style.height = 'calc(100% + 20px)';
      el.style.display = 'flex';
      el.style.flexDirection = 'column';
      el.style.boxSizing = 'border-box';
      var area = h('textarea',
        'flex:1;width:100%;border:none;background:transparent;resize:none;' +
        'color:inherit;font-family:inherit;line-height:1.55;outline:none;' +
        'font-size:' + clamp(config.fontSize || 15, 11, 26) + 'px;box-sizing:border-box;',
        null, el);
      area.value = config.text || '';
      area.placeholder = '寫點什麼…';
      var foot = h('div',
        'display:flex;align-items:center;gap:5px;padding-top:6px;' +
        'border-top:1px solid rgba(0,0,0,.14);', null, el);
      STICKY_COLORS.forEach(function (c) {
        var dot = h('button',
          'width:16px;height:16px;border-radius:50%;cursor:pointer;padding:0;' +
          'background:' + c + ';border:2px solid ' +
          (c === color ? 'rgba(0,0,0,.65)' : 'rgba(0,0,0,.18)') + ';', null, foot);
        dot.type = 'button';
        dot.title = '換顏色';
        dot.addEventListener('click', function () {
          api.updateConfig({ color: c, text: area.value }, true);
        });
      });
      var count = h('span', 'margin-left:auto;font-size:11px;opacity:.65;', '', foot);
      function showCount() { count.textContent = area.value.length + ' 字'; }
      showCount();
      var saveTimer = null;
      area.addEventListener('input', function () {
        showCount();
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(function () {
          api.updateConfig({ text: area.value });
        }, 350);
      });
      area.addEventListener('blur', function () {
        api.updateConfig({ text: area.value });
      });
      return function () {
        if (saveTimer) clearTimeout(saveTimer);
        api.updateConfig({ text: area.value });
      };
    }
  });

  defineWidget({
    type: 'system-stats', name: '系統狀態（示意）', icon: '📊', category: '系統',
    description: 'CPU／記憶體走勢圖與網路速率（示意數據）。',
    defaultSize: { w: 264, h: 224 },
    defaultConfig: { showCores: true },
    configSchema: [
      { key: 'showCores', label: '顯示各核心', type: 'checkbox', default: true }
    ],
    render: function (el, config, api) {
      var sampler = createStatsSampler(api.uid, 56);
      for (var i = 0; i < 24; i++) sampler.next(i);
      var head = h('div', 'display:flex;gap:12px;font-size:12px;margin-bottom:4px;', null, el);
      var cpuText = h('span', null, '', head);
      var memText = h('span', null, '', head);
      var canvas = h('canvas', 'display:block;width:100%;', null, el);
      var legend = h('div', MUTED + 'margin-top:2px;',
        '— CPU　— 記憶體（示意）', el);
      legend.style.color = '#9ecbff';
      var bars = h('div', 'margin-top:6px;', null, el);
      var cores = h('div',
        'display:grid;grid-template-columns:repeat(8,1fr);gap:3px;margin-top:6px;',
        null, el);
      function drawChart() {
        var w = Math.max(160, el.clientWidth - 4);
        var hgt = 64;
        if (canvas.width !== w) canvas.width = w;
        if (canvas.height !== hgt) canvas.height = hgt;
        var ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, w, hgt);
        ctx.strokeStyle = 'rgba(255,255,255,.14)';
        ctx.lineWidth = 1;
        [0.25, 0.5, 0.75].forEach(function (f) {
          ctx.beginPath();
          ctx.moveTo(0, hgt * f);
          ctx.lineTo(w, hgt * f);
          ctx.stroke();
        });
        var series = sampler.series();
        function line(values, color, fill) {
          var pts = sparklinePoints(values, w, hgt, 0, 100);
          if (pts.length < 2) return;
          if (fill) {
            ctx.beginPath();
            ctx.moveTo(pts[0].x, hgt);
            pts.forEach(function (p) { ctx.lineTo(p.x, p.y); });
            ctx.lineTo(pts[pts.length - 1].x, hgt);
            ctx.closePath();
            ctx.fillStyle = fill;
            ctx.fill();
          }
          ctx.beginPath();
          pts.forEach(function (p, idx) {
            if (idx === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
          });
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.8;
          ctx.stroke();
        }
        line(series.mem, '#30d158', 'rgba(48,209,88,.14)');
        line(series.cpu, '#4da3ff', 'rgba(77,163,255,.16)');
      }
      function update() {
        var s = sampler.next(Date.now());
        cpuText.textContent = 'CPU ' + Math.round(s.cpu) + '%';
        memText.textContent = '記憶體 ' + Math.round(s.mem) + '%';
        drawChart();
        bars.innerHTML = '';
        barRow(bars, '磁碟', s.disk, '#bf5af2');
        var net = h('div', 'font-size:12px;margin-top:3px;opacity:.9;', null, bars);
        net.textContent = '網路 ↓ ' + s.netDown + ' Mbps　↑ ' + s.netUp + ' Mbps（示意）';
        cores.innerHTML = '';
        if (config.showCores !== false) {
          s.cpuCores.forEach(function (load, idx) {
            var cell = h('div', 'text-align:center;', null, cores);
            cell.title = '核心 ' + (idx + 1) + '：' + load + '%';
            var track = h('div',
              'height:26px;border-radius:3px;background:rgba(255,255,255,.14);' +
              'display:flex;align-items:flex-end;overflow:hidden;', null, cell);
            h('div', 'width:100%;height:' + load + '%;background:' +
              (load > 85 ? '#ff453a' : load > 60 ? '#ff9f0a' : '#4da3ff') + ';',
              null, track);
            h('div', 'font-size:9px;opacity:.65;margin-top:1px;', String(idx + 1), cell);
          });
        }
      }
      update();
      return { update: update, interval: 1000 };
    }
  });

  defineWidget({
    type: 'world-clock', name: '世界時鐘', icon: '🌍', category: '時間',
    description: '四個城市的即時時間，含日夜標示。',
    defaultSize: { w: 256, h: 216 },
    defaultConfig: { cities: 'taipei,tokyo,london,newyork' },
    configSchema: [
      { key: 'cities', label: '城市代碼（逗號分隔）', type: 'text',
        default: 'taipei,tokyo,london,newyork',
        help: '可用：' + WORLD_CITIES.map(function (c) { return c.id; }).join(', ') }
    ],
    render: function (el, config) {
      function cityIds() {
        var ids = String(config.cities || '')
          .split(',').map(trim).filter(function (id) {
            return WORLD_CITIES.some(function (c) { return c.id === id; });
          });
        return (ids.length ? ids : ['taipei', 'tokyo', 'london', 'newyork']).slice(0, 6);
      }
      function update() {
        el.innerHTML = '';
        var now = new Date();
        cityIds().forEach(function (id) {
          var t = timeInCity(id, now);
          var isDay = t.hour >= 6 && t.hour < 18;
          var row = h('div',
            'display:flex;align-items:center;gap:8px;padding:6px 2px;' +
            'border-bottom:1px solid rgba(255,255,255,.1);', null, el);
          h('span', 'font-size:17px;', t.city.flag, row);
          var mid = h('div', 'flex:1;min-width:0;', null, row);
          h('div', 'font-size:13.5px;font-weight:600;', t.city.name, mid);
          h('div', MUTED, '週' + WEEKDAYS_ZH[t.weekday] + ' ' + t.month + '/' + t.day +
            ' · ' + offsetLabel(t.city.offset), mid);
          h('span', null, isDay ? '☀️' : '🌙', row);
          h('span', 'font-size:19px;font-weight:700;font-variant-numeric:tabular-nums;',
            t.text, row);
        });
      }
      update();
      return { update: update, interval: 1000 };
    }
  });

  defineWidget({
    type: 'countdown', name: '倒數計時', icon: '⏳', category: '時間',
    description: '倒數到指定日期，附進度與里程碑提示。',
    defaultSize: { w: 248, h: 168 },
    defaultConfig: {
      title: '新年', target: '', annualMonth: 1, annualDay: 1
    },
    configSchema: [
      { key: 'title', label: '標題', type: 'text', default: '新年' },
      { key: 'target', label: '目標日期（留空＝每年固定日）', type: 'date', default: '' },
      { key: 'annualMonth', label: '每年月份', type: 'number', default: 1, min: 1, max: 12 },
      { key: 'annualDay', label: '每年日期', type: 'number', default: 1, min: 1, max: 31 }
    ],
    render: function (el, config) {
      var title = h('div', 'font-size:14px;font-weight:700;', '', el);
      var big = h('div',
        'font-size:34px;font-weight:700;line-height:1.15;' +
        'font-variant-numeric:tabular-nums;', '', el);
      var sub = h('div', MUTED, '', el);
      var track = h('div',
        'height:6px;border-radius:3px;background:rgba(255,255,255,.18);' +
        'margin-top:10px;overflow:hidden;', null, el);
      var fill = h('div', 'height:100%;background:#ff9f0a;border-radius:3px;', null, track);
      function targetDate(now) {
        var parsed = parseDateKey(config.target || '');
        if (parsed) return parsed;
        return nextAnnual(
          clamp(config.annualMonth || 1, 1, 12),
          clamp(config.annualDay || 1, 1, 31), now);
      }
      function update() {
        var now = new Date();
        var target = targetDate(now);
        var cd = countdownTo(target, now);
        title.textContent = '⏳ ' + (config.title || '倒數');
        if (cd.past) {
          big.textContent = '🎉 已到達';
          sub.textContent = formatDateZh(target) + ' · ' + cd.label;
          fill.style.width = '100%';
          return;
        }
        big.textContent = cd.days > 0 ? cd.days + ' 天' : cd.text;
        sub.textContent = formatDateZh(target) + '（' +
          relativeDayLabel(dateKey(target), now) + '）· ' + cd.text;
        var windowMs = 365 * 86400000;
        var progress = clamp(1 - cd.totalMs / windowMs, 0, 1);
        fill.style.width = (progress * 100).toFixed(1) + '%';
      }
      update();
      return { update: update, interval: 1000 };
    }
  });

  defineWidget({
    type: 'daily-quote', name: '每日一句', icon: '📜', category: '資訊',
    description: '依日期決定的每日名言，可翻閱與複製。',
    defaultSize: { w: 264, h: 168 },
    defaultConfig: { offset: 0 },
    configSchema: [
      { key: 'offset', label: '偏移（天）', type: 'number', default: 0, min: -365, max: 365 }
    ],
    render: function (el, config, api) {
      var offset = Math.floor(config.offset || 0);
      function draw() {
        el.innerHTML = '';
        var q = quoteOfDay(addDays(new Date(), offset));
        h('div', 'font-size:22px;line-height:1;opacity:.5;', '“', el);
        h('div', 'font-size:16.5px;line-height:1.65;font-weight:600;', q.text, el);
        h('div', MUTED + 'margin-top:6px;text-align:right;',
          '— ' + q.from + (offset ? '（' + (offset > 0 ? '+' : '') + offset + ' 天）' : ''), el);
        var row = h('div', 'display:flex;gap:6px;margin-top:10px;', null, el);
        var prev = btn('‹ 前一句', row, function () {
          offset--; api.updateConfig({ offset: offset }); draw();
        });
        prev.style.cssText = BTN + 'font-size:12px;padding:3px 9px;';
        var copy = btn('複製', row, function () {
          var text = q.text + ' — ' + q.from;
          if (typeof navigator !== 'undefined' && navigator.clipboard) {
            navigator.clipboard.writeText(text).then(function () {
              api.notify('每日一句', '已複製到剪貼簿', '📜');
            }, function () { api.notify('每日一句', text, '📜'); });
          } else {
            api.notify('每日一句', text, '📜');
          }
        });
        copy.style.cssText = BTN + 'font-size:12px;padding:3px 9px;';
        var next = btn('下一句 ›', row, function () {
          offset++; api.updateConfig({ offset: offset }); draw();
        });
        next.style.cssText = BTN + 'font-size:12px;padding:3px 9px;';
        if (offset !== 0) {
          var back = btn('回到今天', row, function () {
            offset = 0; api.updateConfig({ offset: 0 }); draw();
          });
          back.style.cssText = BTN + 'font-size:12px;padding:3px 9px;';
        }
      }
      draw();
      return { update: draw, interval: 3600000 };
    }
  });

  defineWidget({
    type: 'todo-summary', name: '待辦摘要', icon: '✔️', category: '生產力',
    description: '彙整待辦事項：逾期、今天與接下來要做的事。',
    defaultSize: { w: 248, h: 232 },
    defaultConfig: { showDone: true },
    configSchema: [
      { key: 'showDone', label: '顯示完成率', type: 'checkbox', default: true }
    ],
    render: function (el, config, api) {
      function draw() {
        el.innerHTML = '';
        var summary = readTodoSummary(new Date());
        if (!summary.total) {
          h('div', 'font-size:28px;text-align:center;margin-top:8px;', '🎉', el);
          h('div', 'text-align:center;margin-top:4px;', '目前沒有待辦事項', el);
          h('div', MUTED + 'text-align:center;margin-top:3px;',
            '在待辦 App 新增後會顯示在這裡', el);
          return;
        }
        var stats = h('div', 'display:flex;gap:6px;margin-bottom:8px;', null, el);
        [
          ['未完成', summary.open, '#4da3ff'],
          ['今天', summary.dueToday, '#ff9f0a'],
          ['逾期', summary.overdue, '#ff453a']
        ].forEach(function (item) {
          var cell = h('div',
            'flex:1;text-align:center;border-radius:9px;padding:6px 2px;' +
            'background:rgba(255,255,255,.09);', null, stats);
          h('div', 'font-size:19px;font-weight:700;color:' + item[2] + ';',
            String(item[1]), cell);
          h('div', 'font-size:11px;opacity:.75;', item[0], cell);
        });
        if (config.showDone !== false) {
          barRow(el, '完成率', summary.rate, '#30d158');
        }
        var list = h('div', 'margin-top:7px;', null, el);
        summary.next.forEach(function (todo) {
          var row = h('div',
            'display:flex;align-items:center;gap:7px;padding:4.5px 2px;' +
            'border-bottom:1px solid rgba(255,255,255,.09);font-size:13px;', null, list);
          var box = h('button',
            'width:17px;height:17px;flex:0 0 auto;border-radius:5px;cursor:pointer;' +
            'border:1.5px solid rgba(255,255,255,.55);background:transparent;padding:0;',
            '', row);
          box.type = 'button';
          box.title = '標記完成';
          box.addEventListener('click', function () {
            var raw = sGet('os2:todo', null);
            var items = Array.isArray(raw) ? raw
              : (isObj(raw) && Array.isArray(raw.items) ? raw.items : null);
            if (!items) {
              api.notify('待辦摘要', '找不到可更新的待辦資料', '✔️');
              return;
            }
            var hit = false;
            items.forEach(function (t) {
              if (isObj(t) && String(t.id) === todo.id) {
                t.done = true;
                t.completed = true;
                hit = true;
              }
            });
            if (hit) {
              sSet('os2:todo', raw);
              api.notify('待辦摘要', '完成：' + todo.title, '🎉');
              draw();
            }
          });
          h('span', 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;' +
            'white-space:nowrap;', todo.title, row);
          if (todo.due) {
            var overdue = todo.due < dateKey(new Date());
            h('span', 'font-size:11px;flex:0 0 auto;color:' +
              (overdue ? '#ff9d9d' : 'inherit') + ';opacity:.85;',
              relativeDayLabel(todo.due), row);
          }
        });
        if (summary.open > summary.next.length) {
          h('div', MUTED + 'margin-top:5px;',
            '還有 ' + (summary.open - summary.next.length) + ' 件未完成…', el);
        }
      }
      draw();
      return { update: draw, interval: 30000 };
    }
  });

  /* Mini music: WebAudio synth loops. One shared context; each widget
     owns its scheduler timers and stops cleanly on teardown. */
  var sharedAudioCtx = null;
  function audioCtx() {
    if (typeof window === 'undefined') return null;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!sharedAudioCtx) sharedAudioCtx = new AC();
    if (sharedAudioCtx.state === 'suspended') sharedAudioCtx.resume();
    return sharedAudioCtx;
  }
  defineWidget({
    type: 'music-mini', name: '音樂播放器', icon: '🎵', category: '媒體',
    description: 'WebAudio 合成的原創旋律迴圈播放器。',
    defaultSize: { w: 264, h: 216 },
    defaultConfig: { track: 'morning', volume: 60, loop: true },
    configSchema: [
      { key: 'track', label: '曲目', type: 'select', default: 'morning',
        options: MELODIES.map(function (m) { return { value: m.id, label: m.name }; }) },
      { key: 'volume', label: '音量（0–100）', type: 'number', default: 60, min: 0, max: 100 },
      { key: 'loop', label: '循環播放', type: 'checkbox', default: true }
    ],
    render: function (el, config, api) {
      var track = melodyById(config.track);
      var playing = false;
      var noteIndex = 0;
      var timer = null;
      var startedAt = 0;
      var elapsedBefore = 0;
      var master = null;

      var title = h('div', 'font-size:15px;font-weight:700;', '', el);
      var sub = h('div', MUTED, '', el);
      var progressTrack = h('div',
        'height:6px;border-radius:3px;background:rgba(255,255,255,.18);' +
        'margin:10px 0 4px;overflow:hidden;', null, el);
      var progressFill = h('div',
        'height:100%;width:0%;background:#bf5af2;border-radius:3px;', null, progressTrack);
      var timeRow = h('div',
        'display:flex;justify-content:space-between;font-size:11px;opacity:.75;', null, el);
      var elapsedText = h('span', null, '0:00', timeRow);
      var noteText = h('span', null, '', timeRow);
      var totalText = h('span', null, '', timeRow);
      var controls = h('div',
        'display:flex;align-items:center;gap:7px;margin-top:9px;', null, el);
      var prevBtn = btn('⏮', controls, function () { stepTrack(-1); }, '上一首');
      var playBtn = btn('▶', controls, function () { toggle(); }, '播放／暫停');
      playBtn.style.cssText = BTN_ON + 'font-size:16px;padding:7px 18px;border-radius:999px;';
      var nextBtn = btn('⏭', controls, function () { stepTrack(1); }, '下一首');
      var vol = h('input', 'flex:1;min-width:50px;', null, controls);
      vol.type = 'range';
      vol.min = 0;
      vol.max = 100;
      vol.value = clamp(config.volume == null ? 60 : config.volume, 0, 100);
      vol.title = '音量';
      vol.addEventListener('input', function () {
        config.volume = Number(vol.value);
        api.updateConfig({ volume: config.volume });
        if (master) master.gain.value = config.volume / 100 * 0.5;
      });
      var listEl = h('div', 'margin-top:9px;', null, el);

      function fmtSec(sec) {
        sec = Math.max(0, Math.floor(sec));
        return Math.floor(sec / 60) + ':' + pad2(sec % 60);
      }
      function drawMeta() {
        title.textContent = '🎵 ' + track.name;
        sub.textContent = track.bpm + ' BPM · ' + track.notes.length +
          ' 個音符 · 合成音色（' + track.wave + '）';
        totalText.textContent = fmtSec(melodyDuration(track));
        listEl.innerHTML = '';
        MELODIES.forEach(function (m) {
          var row = h('button',
            'display:flex;width:100%;align-items:center;gap:7px;text-align:left;' +
            'border:none;cursor:pointer;padding:5px 8px;border-radius:7px;' +
            'font-size:12.5px;color:inherit;background:' +
            (m.id === track.id ? 'rgba(191,90,242,.28)' : 'transparent') + ';',
            null, listEl);
          row.type = 'button';
          h('span', null, m.id === track.id && playing ? '🔊' : '🎧', row);
          h('span', 'flex:1;', m.name, row);
          h('span', MUTED, fmtSec(melodyDuration(m)), row);
          row.addEventListener('click', function () { selectTrack(m.id, true); });
        });
      }
      function ensureMaster(ctx) {
        if (!master) {
          master = ctx.createGain();
          master.gain.value = clamp(config.volume == null ? 60 : config.volume, 0, 100) / 100 * 0.5;
          master.connect(ctx.destination);
        }
        return master;
      }
      function playNote(midi, beats) {
        var ctx = audioCtx();
        if (!ctx || !midi) return;
        var dur = beats * 60 / track.bpm;
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = track.wave;
        osc.frequency.value = midiFreq(midi);
        var t = ctx.currentTime;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.9, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.08, dur * 0.92));
        osc.connect(gain);
        gain.connect(ensureMaster(ctx));
        osc.start(t);
        osc.stop(t + dur);
      }
      function scheduleNext() {
        if (!playing) return;
        if (noteIndex >= track.notes.length) {
          if (config.loop === false) { stop(true); return; }
          noteIndex = 0;
          elapsedBefore = 0;
          startedAt = Date.now();
        }
        var note = track.notes[noteIndex];
        playNote(note[0], note[1]);
        noteText.textContent = noteName(note[0]);
        noteIndex++;
        var waitMs = note[1] * 60 / track.bpm * 1000;
        timer = setTimeout(scheduleNext, waitMs);
      }
      function toggle() {
        if (playing) pause();
        else play();
      }
      function play() {
        var ctx = audioCtx();
        if (!ctx) {
          api.notify('音樂播放器', '此瀏覽器不支援 WebAudio', '🎵');
          return;
        }
        playing = true;
        startedAt = Date.now();
        playBtn.textContent = '⏸';
        drawMeta();
        scheduleNext();
      }
      function pause() {
        playing = false;
        elapsedBefore += (Date.now() - startedAt) / 1000;
        if (timer) clearTimeout(timer);
        timer = null;
        playBtn.textContent = '▶';
        drawMeta();
      }
      function stop(reset) {
        playing = false;
        if (timer) clearTimeout(timer);
        timer = null;
        if (reset) {
          noteIndex = 0;
          elapsedBefore = 0;
          progressFill.style.width = '0%';
          elapsedText.textContent = '0:00';
          noteText.textContent = '';
        }
        playBtn.textContent = '▶';
        drawMeta();
      }
      function selectTrack(id, autoplay) {
        var wasPlaying = playing;
        stop(true);
        track = melodyById(id);
        config.track = track.id;
        api.updateConfig({ track: track.id });
        drawMeta();
        if (autoplay || wasPlaying) play();
      }
      function stepTrack(delta) {
        var idx = MELODIES.indexOf(track);
        var next = MELODIES[(idx + delta + MELODIES.length) % MELODIES.length];
        selectTrack(next.id, playing);
      }
      var progressTimer = setInterval(function () {
        if (!playing) return;
        var elapsed = elapsedBefore + (Date.now() - startedAt) / 1000;
        var total = melodyDuration(track);
        var frac = total > 0 ? clamp(elapsed / total, 0, 1) : 0;
        progressFill.style.width = (frac * 100).toFixed(1) + '%';
        elapsedText.textContent = fmtSec(elapsed);
      }, 250);
      drawMeta();
      return function () {
        stop(false);
        clearInterval(progressTimer);
        if (master) {
          try { master.disconnect(); } catch (e) { /* already gone */ }
          master = null;
        }
      };
    }
  });

  defineWidget({
    type: 'battery', name: '電池（示意）', icon: '🔋', category: '系統',
    description: '示意電量模型，可切換充電與負載。',
    defaultSize: { w: 232, h: 184 },
    defaultConfig: { charging: false, load: '1' },
    configSchema: [
      { key: 'charging', label: '充電中', type: 'checkbox', default: false },
      { key: 'load', label: '負載', type: 'select', default: '1',
        options: [
          { value: '0.5', label: '省電（0.5×）' },
          { value: '1', label: '一般（1×）' },
          { value: '1.8', label: '高效能（1.8×）' }
        ] }
    ],
    render: function (el, config, api) {
      var health = batteryHealth(api.uid);
      var startLevel = 72;
      var startedAt = Date.now();
      var charging = !!config.charging;
      function levelNow() {
        return batteryLevel(startLevel, (Date.now() - startedAt) / 60000, {
          charging: charging, load: Number(config.load || 1)
        });
      }
      function draw() {
        el.innerHTML = '';
        var level = levelNow();
        var color = level <= 15 ? '#ff453a' : level <= 35 ? '#ff9f0a' : '#30d158';
        var row = h('div', 'display:flex;align-items:center;gap:10px;', null, el);
        var shell = h('div',
          'position:relative;width:104px;height:46px;border:2.5px solid ' +
          'rgba(255,255,255,.75);border-radius:9px;padding:3px;box-sizing:border-box;',
          null, row);
        h('div', 'height:100%;width:' + level + '%;background:' + color +
          ';border-radius:5px;transition:width .6s;', null, shell);
        h('div', 'position:absolute;right:-9px;top:13px;width:5px;height:16px;' +
          'border-radius:0 3px 3px 0;background:rgba(255,255,255,.75);', null, shell);
        if (charging) {
          h('div', 'position:absolute;inset:0;display:flex;align-items:center;' +
            'justify-content:center;font-size:19px;text-shadow:0 1px 3px rgba(0,0,0,.6);',
            '⚡', shell);
        }
        var info = h('div', null, null, row);
        h('div', 'font-size:30px;font-weight:700;line-height:1;',
          Math.round(level) + '%', info);
        h('div', MUTED, charging ? '充電中（示意）' : '使用中（示意）', info);
        var estimate = batteryEstimate(level, {
          charging: charging, load: Number(config.load || 1)
        });
        h('div', 'font-size:12.5px;margin-top:9px;', estimate.label, el);
        var grid = h('div',
          'display:grid;grid-template-columns:1fr 1fr 1fr;gap:5px;margin-top:8px;' +
          'text-align:center;', null, el);
        [
          ['健康度', health.health + '%'],
          ['循環次數', String(health.cycles)],
          ['溫度', health.tempC + '°C']
        ].forEach(function (pair) {
          var cell = h('div',
            'background:rgba(255,255,255,.09);border-radius:8px;padding:5px 2px;', null, grid);
          h('div', 'font-size:13px;font-weight:700;', pair[1], cell);
          h('div', 'font-size:10.5px;opacity:.72;', pair[0], cell);
        });
        var toggle = btn(charging ? '🔌 拔掉充電器' : '⚡ 插上充電器', el, function () {
          startLevel = levelNow();
          startedAt = Date.now();
          charging = !charging;
          config.charging = charging;
          api.updateConfig({ charging: charging });
          draw();
        });
        toggle.style.cssText = BTN + 'margin-top:9px;font-size:12px;padding:4px 10px;';
      }
      draw();
      return { update: draw, interval: 15000 };
    }
  });

  defineWidget({
    type: 'app-search', name: '搜尋 App', icon: '🔍', category: '系統',
    description: '輸入關鍵字快速開啟任何 App。',
    defaultSize: { w: 264, h: 224 },
    defaultConfig: { placeholder: '搜尋 App…' },
    configSchema: [
      { key: 'placeholder', label: '提示文字', type: 'text', default: '搜尋 App…' }
    ],
    render: function (el, config, api) {
      var input = h('input', INPUT + 'width:100%;font-size:14px;padding:8px 11px;' +
        'border-radius:999px;background:rgba(255,255,255,.12);', null, el);
      input.type = 'search';
      input.placeholder = config.placeholder || '搜尋 App…';
      var results = h('div', 'margin-top:8px;', null, el);
      var activeIndex = 0;
      var current = [];
      function draw() {
        current = matchApps(input.value);
        activeIndex = clamp(activeIndex, 0, Math.max(0, current.length - 1));
        results.innerHTML = '';
        if (!current.length) {
          h('div', MUTED + 'text-align:center;padding:12px 0;',
            '找不到符合「' + input.value + '」的 App', results);
          return;
        }
        current.forEach(function (app, idx) {
          var row = h('button',
            'display:flex;width:100%;align-items:center;gap:8px;text-align:left;' +
            'border:none;cursor:pointer;padding:6px 9px;border-radius:8px;' +
            'font-size:13px;color:inherit;background:' +
            (idx === activeIndex ? 'rgba(77,163,255,.32)' : 'transparent') + ';',
            null, results);
          row.type = 'button';
          h('span', 'font-size:16px;', app.icon, row);
          h('span', 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;' +
            'white-space:nowrap;', app.name, row);
          if (app.category) h('span', MUTED, app.category, row);
          row.addEventListener('mouseenter', function () {
            activeIndex = idx;
            draw();
          });
          row.addEventListener('click', function () { launch(app); });
        });
      }
      function launch(app) {
        if (!app) return;
        api.openApp(app.id);
        input.value = '';
        activeIndex = 0;
        draw();
      }
      input.addEventListener('input', function () { activeIndex = 0; draw(); });
      input.addEventListener('keydown', function (ev) {
        if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          activeIndex = Math.min(current.length - 1, activeIndex + 1);
          draw();
        } else if (ev.key === 'ArrowUp') {
          ev.preventDefault();
          activeIndex = Math.max(0, activeIndex - 1);
          draw();
        } else if (ev.key === 'Enter') {
          launch(current[activeIndex]);
        } else if (ev.key === 'Escape') {
          input.value = '';
          draw();
        }
      });
      draw();
      return { update: draw, interval: 0 };
    }
  });

  function notificationList() {
    var raw = Array.isArray(KOS.notifications) ? KOS.notifications : [];
    return raw.slice().reverse().map(function (n, i) {
      if (!isObj(n)) return { id: 'n' + i, title: String(n), body: '', read: false, at: 0 };
      return {
        id: n.id != null ? String(n.id) : 'n' + i,
        title: trim(n.title || '通知'),
        body: trim(n.body || n.message || ''),
        icon: trim(n.icon || '🔔'),
        read: !!n.read,
        at: Number(n.at || n.time || n.timestamp || 0)
      };
    });
  }
  function timeAgo(at, now) {
    if (!at) return '';
    var diff = Math.max(0, (now || Date.now()) - at);
    if (diff < 60000) return '剛剛';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' 分鐘前';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小時前';
    return Math.floor(diff / 86400000) + ' 天前';
  }
  defineWidget({
    type: 'notifications', name: '通知摘要', icon: '🔔', category: '系統',
    description: '最近的系統通知與未讀數量。',
    defaultSize: { w: 264, h: 224 },
    defaultConfig: { limit: 5 },
    configSchema: [
      { key: 'limit', label: '顯示數量', type: 'number', default: 5, min: 1, max: 12 }
    ],
    render: function (el, config, api) {
      function draw() {
        el.innerHTML = '';
        var list = notificationList();
        var unread = list.filter(function (n) { return !n.read; }).length;
        var head = h('div', 'display:flex;align-items:center;gap:7px;margin-bottom:7px;', null, el);
        h('span', 'font-size:14px;font-weight:700;flex:1;',
          unread ? unread + ' 則未讀通知' : '通知', head);
        if (list.length) {
          var clear = btn('全部已讀', head, function () {
            try {
              if (KOS.markAllNotificationsRead) KOS.markAllNotificationsRead();
              else if (Array.isArray(KOS.notifications)) {
                KOS.notifications.forEach(function (n) {
                  if (isObj(n)) n.read = true;
                });
              }
            } catch (e) { /* ignore */ }
            draw();
          });
          clear.style.cssText = BTN + 'font-size:11.5px;padding:3px 8px;';
        }
        if (!list.length) {
          h('div', 'text-align:center;font-size:26px;margin-top:10px;', '🔕', el);
          h('div', MUTED + 'text-align:center;margin-top:4px;',
            '目前沒有通知，歲月靜好。', el);
          return;
        }
        list.slice(0, clamp(config.limit || 5, 1, 12)).forEach(function (n) {
          var row = h('div',
            'display:flex;gap:8px;padding:6px 4px;border-radius:8px;' +
            'border-bottom:1px solid rgba(255,255,255,.09);' +
            (n.read ? 'opacity:.62;' : ''), null, el);
          h('span', 'font-size:16px;', n.icon || '🔔', row);
          var mid = h('div', 'flex:1;min-width:0;', null, row);
          h('div', 'font-size:13px;font-weight:' + (n.read ? '400' : '700') + ';',
            n.title, mid);
          if (n.body) {
            h('div', 'font-size:12px;opacity:.8;overflow:hidden;' +
              'text-overflow:ellipsis;white-space:nowrap;', n.body, mid);
          }
          h('span', 'font-size:10.5px;opacity:.6;flex:0 0 auto;',
            timeAgo(n.at), row);
        });
        if (list.length > (config.limit || 5)) {
          h('div', MUTED + 'margin-top:5px;',
            '還有 ' + (list.length - (config.limit || 5)) + ' 則較早的通知', el);
        }
      }
      draw();
      var off = null;
      try {
        if (KOS.bus && KOS.bus.on) off = KOS.bus.on('notify', draw);
      } catch (e) { /* ignore */ }
      return {
        update: draw, interval: 30000,
        destroy: function () { if (typeof off === 'function') off(); }
      };
    }
  });

  defineWidget({
    type: 'habits', name: '習慣打卡', icon: '🌱', category: '生產力',
    description: '今日習慣打卡、連續天數與本週概覽。',
    defaultSize: { w: 256, h: 224 },
    defaultConfig: { showWeek: true },
    configSchema: [
      { key: 'showWeek', label: '顯示近七天', type: 'checkbox', default: true }
    ],
    render: function (el, config, api) {
      function draw() {
        el.innerHTML = '';
        var habits = readHabits();
        var todayKey = dateKey(new Date());
        if (!habits.length) {
          h('div', 'font-size:26px;text-align:center;margin-top:8px;', '🌱', el);
          h('div', 'text-align:center;margin-top:4px;', '尚未設定習慣', el);
          h('div', MUTED + 'text-align:center;margin-top:3px;',
            '在習慣 App 建立後會顯示在這裡', el);
          var seed = btn('建立範例習慣', el, function () {
            sSet('os2:habits', [
              { id: 'read', name: '閱讀 20 分鐘', icon: '📚', color: '#4da3ff', checks: {} },
              { id: 'exercise', name: '運動', icon: '🏃', color: '#30d158', checks: {} },
              { id: 'water', name: '喝水 2000ml', icon: '💧', color: '#64d2ff', checks: {} }
            ]);
            draw();
          });
          seed.style.cssText = BTN + 'display:block;margin:10px auto 0;';
          return;
        }
        var doneToday = habits.filter(function (hb) {
          return hb.checks[todayKey];
        }).length;
        var head = h('div', 'display:flex;align-items:baseline;gap:7px;margin-bottom:7px;', null, el);
        h('span', 'font-size:15px;font-weight:700;flex:1;',
          '今天完成 ' + doneToday + ' / ' + habits.length, head);
        h('span', MUTED, doneToday === habits.length ? '全部達成 🎉' : '加油！', head);
        barRow(el, '今日', habits.length ? doneToday / habits.length * 100 : 0, '#30d158');
        habits.forEach(function (hb) {
          var done = !!hb.checks[todayKey];
          var row = h('div',
            'display:flex;align-items:center;gap:8px;padding:6px 2px;' +
            'border-bottom:1px solid rgba(255,255,255,.09);', null, el);
          var check = h('button',
            'width:24px;height:24px;flex:0 0 auto;border-radius:50%;cursor:pointer;' +
            'font-size:13px;line-height:1;padding:0;color:#fff;' +
            'border:2px solid ' + esc(hb.color) + ';background:' +
            (done ? esc(hb.color) : 'transparent') + ';',
            done ? '✓' : '', row);
          check.type = 'button';
          check.title = done ? '取消今日打卡' : '今日打卡';
          check.addEventListener('click', function () {
            var result = toggleHabitCheck(readHabits(), hb.id, todayKey);
            if (result.changed) {
              sSet('os2:habits', result.habits);
              if (!done) api.notify('習慣打卡', hb.icon + ' ' + hb.name + ' 完成！', '🌱');
              draw();
            }
          });
          var mid = h('div', 'flex:1;min-width:0;', null, row);
          h('div', 'font-size:13.5px;' + (done ? 'text-decoration:line-through;opacity:.65;' : ''),
            hb.icon + ' ' + hb.name, mid);
          if (config.showWeek !== false) {
            var week = h('div', 'display:flex;gap:3px;margin-top:3px;', null, mid);
            habitWeek(hb, new Date()).forEach(function (day) {
              var dot = h('span',
                'width:15px;height:15px;border-radius:4px;font-size:9px;' +
                'display:flex;align-items:center;justify-content:center;' +
                'background:' + (day.done ? esc(hb.color) : 'rgba(255,255,255,.14)') +
                ';color:' + (day.done ? '#fff' : 'rgba(255,255,255,.6)') + ';',
                WEEKDAYS_ZH[day.weekday], week);
              dot.title = day.key + (day.done ? ' 已打卡' : ' 未打卡');
            });
          }
          var streak = habitStreak(hb, new Date());
          h('span', 'font-size:12px;flex:0 0 auto;opacity:.9;',
            streak > 0 ? '🔥 ' + streak + ' 天' : '—', row);
        });
      }
      draw();
      return { update: draw, interval: 60000 };
    }
  });

  /* ------------------------------------------------------------------ */
  /* Manager app: 小工具管理                                              */
  /* ------------------------------------------------------------------ */

  function openManager(args, win) {
    var body = rootBox(win);
    ensureLoaded();
    var filterText = '';
    var filterCategory = '全部';

    var toolbar = h('div', TOOLBAR, null, body);
    h('span', 'font-weight:700;font-size:15px;', '🧩 小工具管理', toolbar);
    sep(toolbar);
    var showBtn = btn('', toolbar, function () {
      setShowAll(!meta.showAll);
      draw();
    });
    var editBtn = btn('', toolbar, function () {
      setEditMode(!meta.editMode);
      draw();
    });
    sep(toolbar);
    listPresets().forEach(function (preset) {
      btn(preset.icon + ' ' + preset.name + '版面', toolbar, function () {
        applyPreset(preset.id);
        notify('小工具', '已套用「' + preset.name + '」版面', preset.icon);
        draw();
      }, preset.description);
    });
    var clearBtn = btn('清空桌面', toolbar, function () {
      if (!instances.length) return;
      var n = clearInstances();
      notify('小工具', '已移除 ' + n + ' 個小工具', '🧩');
      draw();
    });
    clearBtn.style.cssText = BTN_DANGER;

    var main = h('div', 'flex:1;min-height:0;overflow:auto;padding:12px;', null, body);
    var status = h('div', STATUSBAR, null, body);

    function sectionTitle(text, parent) {
      return h('h3', 'margin:14px 0 8px;font-size:14px;', text, parent);
    }
    function draw() {
      showBtn.textContent = meta.showAll ? '🙈 隱藏全部' : '👀 顯示全部';
      showBtn.style.cssText = meta.showAll ? BTN : BTN_ON;
      editBtn.textContent = meta.editMode ? '✔ 完成編輯' : '✏️ 編輯桌面';
      editBtn.style.cssText = meta.editMode ? BTN_ON : BTN;
      main.innerHTML = '';

      var stats = layoutStats(instances, currentBounds());
      var summary = h('div', CARD + 'display:flex;gap:16px;flex-wrap:wrap;', null, main);
      [
        ['桌面小工具', stats.total + ' 個（顯示 ' + stats.visible + '）'],
        ['覆蓋率', stats.coveragePct + '%'],
        ['重疊', stats.overlappingPairs + ' 組'],
        ['目前版面', meta.preset && PRESETS[meta.preset]
          ? PRESETS[meta.preset].name : '自訂']
      ].forEach(function (pair) {
        var cell = h('div', null, null, summary);
        h('div', 'font-size:16px;font-weight:700;', pair[1], cell);
        h('div', MUTED, pair[0], cell);
      });

      sectionTitle('小工具圖庫（點「加入桌面」放上桌面，可拖曳移動、右下角縮放）', main);
      var filterRow = h('div', 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:9px;', null, main);
      var search = h('input', INPUT + 'flex:1;min-width:160px;', null, filterRow);
      search.type = 'search';
      search.placeholder = '搜尋小工具…';
      search.value = filterText;
      search.addEventListener('input', function () {
        filterText = search.value;
        drawGallery();
      });
      var categories = ['全部'];
      listWidgetTypes().forEach(function (def) {
        if (categories.indexOf(def.category) < 0) categories.push(def.category);
      });
      categories.forEach(function (cat) {
        var chip = btn(cat, filterRow, function () {
          filterCategory = cat;
          draw();
        });
        chip.style.cssText = (cat === filterCategory ? BTN_ON : BTN) +
          'border-radius:999px;padding:4px 12px;';
      });
      var gallery = h('div',
        'display:grid;grid-template-columns:repeat(auto-fill,minmax(196px,1fr));gap:10px;',
        null, main);
      function drawGallery() {
        gallery.innerHTML = '';
        var q = trim(filterText).toLowerCase();
        var defs = listWidgetTypes().filter(function (def) {
          if (filterCategory !== '全部' && def.category !== filterCategory) return false;
          if (!q) return true;
          return (def.name + ' ' + def.type + ' ' + def.description)
            .toLowerCase().indexOf(q) >= 0;
        });
        if (!defs.length) {
          h('div', MUTED, '沒有符合的小工具。', gallery);
          return;
        }
        defs.forEach(function (def) {
          var card = h('div', CARD + 'display:flex;flex-direction:column;gap:5px;', null, gallery);
          var headRow = h('div', 'display:flex;align-items:center;gap:8px;', null, card);
          h('span', 'font-size:24px;', def.icon, headRow);
          var titles = h('div', 'flex:1;min-width:0;', null, headRow);
          h('div', 'font-weight:700;font-size:13.5px;', def.name, titles);
          h('div', MUTED, def.category + ' · ' +
            def.defaultSize.w + '×' + def.defaultSize.h, titles);
          h('div', 'font-size:12px;opacity:.82;flex:1;line-height:1.5;',
            def.description, card);
          var count = instances.filter(function (i) {
            return i.type === def.type;
          }).length;
          var foot = h('div', 'display:flex;align-items:center;gap:6px;', null, card);
          var add = btn('＋ 加入桌面', foot, function () {
            var inst = addInstance(def.type);
            if (inst) {
              if (!meta.showAll) setShowAll(true);
              notify('小工具', '已加入「' + def.name + '」到桌面', def.icon);
              draw();
            }
          });
          add.style.cssText = BTN_ON + 'flex:1;';
          if (count) h('span', MUTED, '桌面上 ' + count + ' 個', foot);
        });
      }
      drawGallery();

      sectionTitle('桌面上的小工具（' + instances.length + '）', main);
      if (!instances.length) {
        h('div', MUTED, '桌面是空的——從上方圖庫加入，或套用一個版面預設。', main);
      }
      instances.forEach(function (inst) {
        var def = widgetTypes[inst.type];
        var row = h('div',
          CARD + 'display:flex;align-items:center;gap:8px;padding:7px 10px;' +
          'margin-bottom:6px;' + (inst.visible ? '' : 'opacity:.55;'), null, main);
        h('span', 'font-size:19px;', def ? def.icon : '🧩', row);
        var mid = h('div', 'flex:1;min-width:0;', null, row);
        h('div', 'font-weight:600;font-size:13px;',
          (def ? def.name : inst.type) + (inst.visible ? '' : '（已隱藏）'), mid);
        h('div', MUTED, '位置 ' + inst.x + ', ' + inst.y +
          ' · 大小 ' + inst.w + '×' + inst.h, mid);
        btn(inst.visible ? '隱藏' : '顯示', row, function () {
          setInstanceVisible(inst.uid, !inst.visible);
          draw();
        });
        btn('設定', row, function () {
          var live = liveWidgets[inst.uid];
          if (live) showConfigPanel(inst, live.el);
          else notify('小工具', '先顯示這個小工具才能開啟設定', '🧩');
        });
        btn('複製', row, function () {
          duplicateInstance(inst.uid);
          draw();
        });
        var del = btn('移除', row, function () {
          removeInstance(inst.uid);
          draw();
        });
        del.style.cssText = BTN_DANGER;
      });

      sectionTitle('版面預設', main);
      var presetGrid = h('div',
        'display:grid;grid-template-columns:repeat(auto-fill,minmax(196px,1fr));gap:10px;',
        null, main);
      listPresets().forEach(function (preset) {
        var card = h('div', CARD, null, presetGrid);
        h('div', 'font-size:15px;font-weight:700;',
          preset.icon + ' ' + preset.name, card);
        h('div', 'font-size:12px;opacity:.82;margin:4px 0 8px;line-height:1.5;',
          preset.description, card);
        h('div', MUTED + 'margin-bottom:8px;',
          preset.items.map(function (item) {
            var d = widgetTypes[item.type];
            return d ? d.icon + d.name : item.type;
          }).join('、'), card);
        var apply = btn(meta.preset === preset.id ? '重新套用' : '套用此版面',
          card, function () {
            applyPreset(preset.id);
            notify('小工具', '已套用「' + preset.name + '」版面', preset.icon);
            draw();
          });
        apply.style.cssText = (meta.preset === preset.id ? BTN : BTN_ON) + 'width:100%;';
      });

      sectionTitle('匯出／匯入版面 JSON', main);
      var ioCard = h('div', CARD, null, main);
      var ioText = h('textarea',
        INPUT + 'width:100%;min-height:96px;resize:vertical;' +
        'font-family:ui-monospace,monospace;font-size:11.5px;', null, ioCard);
      ioText.placeholder = '匯出會把目前版面填到這裡；匯入時貼上 JSON 再按「匯入」。';
      var ioRow = h('div', 'display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;', null, ioCard);
      btn('⬆ 匯出到文字框', ioRow, function () {
        ioText.value = exportLayout();
        ioText.select();
      });
      btn('⬇ 從文字框匯入', ioRow, function () {
        var result = importLayout(ioText.value);
        if (result.ok) {
          notify('小工具', '已匯入 ' + result.count + ' 個小工具' +
            (result.skipped ? '（略過 ' + result.skipped + ' 個未知項目）' : ''), '🧩');
          draw();
        } else {
          notify('小工具', result.error, '⚠️');
        }
      });
      btn('💾 存到檔案系統', ioRow, function () {
        try {
          if (KOS.fs && KOS.fs.write) {
            var path = '/home/user/widgets-layout.json';
            KOS.fs.write(path, exportLayout());
            notify('小工具', '版面已存到 ' + path, '💾');
          } else {
            notify('小工具', '檔案系統不可用', '⚠️');
          }
        } catch (err) {
          notify('小工具', '存檔失敗：' + err.message, '⚠️');
        }
      });
      btn('📂 從檔案系統讀取', ioRow, function () {
        try {
          var path = '/home/user/widgets-layout.json';
          if (KOS.fs && KOS.fs.exists && KOS.fs.exists(path)) {
            ioText.value = KOS.fs.read(path);
            notify('小工具', '已讀入 ' + path + '，按「匯入」套用', '📂');
          } else {
            notify('小工具', '找不到 ' + path, '⚠️');
          }
        } catch (err) {
          notify('小工具', '讀檔失敗：' + err.message, '⚠️');
        }
      });

      status.innerHTML = '';
      h('span', null, '共 ' + listWidgetTypes().length + ' 種小工具', status);
      h('span', null, meta.showAll ? '桌面小工具顯示中' : '桌面小工具已隱藏', status);
      h('span', null, meta.editMode ? '編輯模式開啟' : '拖曳標題即可移動', status);
      h('span', null, '天氣／系統／電池為示意資料', status);
    }
    draw();
    var offChanged = null;
    try {
      if (KOS.bus && KOS.bus.on) {
        offChanged = KOS.bus.on('os2:widgets:changed', function () {
          if (body.isConnected) draw();
        });
      }
    } catch (e) { /* ignore */ }
    if (win.onClose) {
      win.onClose(function () {
        if (typeof offChanged === 'function') offChanged();
      });
    }
  }

  /* ------------------------------------------------------------------ */
  /* Public API + registration + boot                                    */
  /* ------------------------------------------------------------------ */

  KOS.os2 = KOS.os2 || {};
  KOS.os2.widgets = {
    /* registry + instances */
    defineWidget: defineWidget,
    getWidgetType: getWidgetType,
    listWidgetTypes: listWidgetTypes,
    getInstances: getInstances,
    findInstance: function (uid) {
      var inst = findInstance(uid);
      return inst ? clone(inst) : null;
    },
    addInstance: addInstance,
    removeInstance: removeInstance,
    duplicateInstance: duplicateInstance,
    moveInstance: moveInstance,
    resizeInstance: resizeInstance,
    updateConfig: updateConfig,
    setInstanceVisible: setInstanceVisible,
    clearInstances: clearInstances,
    setShowAll: setShowAll,
    toggleShowAll: toggleShowAll,
    setEditMode: setEditMode,
    getMeta: getMeta,
    listPresets: listPresets,
    buildPreset: buildPreset,
    applyPreset: applyPreset,
    exportLayout: exportLayout,
    importLayout: importLayout,
    loadInstances: loadInstances,
    refreshOverlay: refreshOverlay,
    /* pure helpers */
    snap: snap,
    clampRect: clampRect,
    rectsOverlap: rectsOverlap,
    overlapArea: overlapArea,
    resolveCollision: resolveCollision,
    findFreeSpot: findFreeSpot,
    layoutStats: layoutStats,
    normalizeLayout: normalizeLayout,
    analogAngles: analogAngles,
    handEndpoint: handEndpoint,
    dayProgress: dayProgress,
    monthGrid: monthGrid,
    shiftMonth: shiftMonth,
    daysInMonth: daysInMonth,
    isLeapYear: isLeapYear,
    dateKey: dateKey,
    parseDateKey: parseDateKey,
    addDays: addDays,
    formatDateZh: formatDateZh,
    formatTime: formatTime,
    relativeDayLabel: relativeDayLabel,
    normalizeCalendarEvents: normalizeCalendarEvents,
    calendarEvents: calendarEvents,
    upcomingEvents: upcomingEvents,
    weatherDay: weatherDay,
    weatherForecast: weatherForecast,
    tempAtHour: tempAtHour,
    feelsLike: feelsLike,
    uvLabel: uvLabel,
    aqiLabel: aqiLabel,
    windLabel: windLabel,
    WEATHER_CITIES: WEATHER_CITIES,
    CONDITIONS: CONDITIONS,
    createStatsSampler: createStatsSampler,
    smoothSeries: smoothSeries,
    sparklinePoints: sparklinePoints,
    seriesStats: seriesStats,
    countdownTo: countdownTo,
    nextAnnual: nextAnnual,
    WORLD_CITIES: WORLD_CITIES,
    timeInCity: timeInCity,
    offsetLabel: offsetLabel,
    QUOTES: QUOTES,
    quoteOfDay: quoteOfDay,
    quoteAt: quoteAt,
    normalizeTodos: normalizeTodos,
    todoSummary: todoSummary,
    readTodoSummary: readTodoSummary,
    normalizeHabits: normalizeHabits,
    habitStreak: habitStreak,
    habitWeek: habitWeek,
    toggleHabitCheck: toggleHabitCheck,
    readHabits: readHabits,
    batteryLevel: batteryLevel,
    batteryEstimate: batteryEstimate,
    batteryHealth: batteryHealth,
    fmtDuration: fmtDuration,
    matchApps: matchApps,
    appList: appList,
    MELODIES: MELODIES,
    midiFreq: midiFreq,
    melodyDuration: melodyDuration,
    melodyById: melodyById,
    noteName: noteName,
    notificationList: notificationList,
    timeAgo: timeAgo,
    hashString: hashString,
    STORAGE_KEY: STORAGE_KEY,
    GRID: GRID
  };

  if (inBrowser() && KOS.registerApp) {
    KOS.registerApp({
      id: 'os2-widgets',
      name: '小工具管理',
      icon: '🧩',
      category: '系統',
      width: 860,
      height: 640,
      open: openManager
    });
  }

  /* Auto-restore visible widgets + bus toggle (browser only). */
  var booted = false;
  function boot() {
    if (booted || !inBrowser() || !document.body) return;
    booted = true;
    loadInstances();
    refreshOverlay();
    try {
      if (KOS.bus && KOS.bus.on) {
        KOS.bus.on('os2:widgets:toggle', function (payload) {
          if (payload && typeof payload.show === 'boolean') setShowAll(payload.show);
          else toggleShowAll();
        });
        KOS.bus.on('os2:widgets:edit', function (payload) {
          setEditMode(payload && typeof payload.on === 'boolean'
            ? payload.on : !meta.editMode);
        });
      }
    } catch (e) { /* bus unavailable */ }
    var resizeTimer = null;
    window.addEventListener('resize', function () {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        var bounds = currentBounds();
        var changed = false;
        instances.forEach(function (inst) {
          var rect = clampRect(inst, bounds);
          if (rect.x !== inst.x || rect.y !== inst.y) {
            inst.x = rect.x;
            inst.y = rect.y;
            changed = true;
          }
        });
        if (changed) persist();
        refreshOverlay();
      }, 250);
    });
  }
  if (inBrowser()) {
    if (document.body) boot();
    else if (document.addEventListener) {
      document.addEventListener('DOMContentLoaded', boot);
    }
  }
})();
