/*!
 * Kavalan Everything — Site #1002
 * Copyright (c) 2026 Kavalan-Whisky. All Rights Reserved.
 * Unauthorized copying, modification, or redistribution is prohibited.
 * See LICENSE. Build fingerprint: KAVALAN-EVERYTHING-1002-0B1BAA61F0564A84
 */
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;

  KOS.version = '1.0.0';
  KOS.BUILD_LINES = 633774;
  KOS.COPYRIGHT = 'Copyright (c) 2026 Kavalan-Whisky. All Rights Reserved.';
  KOS.BUILD_FINGERPRINT = 'KAVALAN-EVERYTHING-1002-0B1BAA61F0564A84';
  KOS.apps = {};
  KOS.notifications = [];
  KOS.stats = { bootTime: 0, appsOpened: 0, bootedAt: 0 };
  KOS.booted = false;

  /* ---------------- event bus ---------------- */

  var listeners = {};

  function assertListener(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('事件監聽器必須是函式');
    }
  }

  KOS.bus = {
    on: function (evt, fn) {
      assertListener(fn);
      if (!listeners[evt]) listeners[evt] = [];
      if (listeners[evt].indexOf(fn) === -1) listeners[evt].push(fn);
      return function () { KOS.bus.off(evt, fn); };
    },
    once: function (evt, fn) {
      assertListener(fn);
      var wrapper = function (data) {
        KOS.bus.off(evt, wrapper);
        fn(data);
      };
      return KOS.bus.on(evt, wrapper);
    },
    off: function (evt, fn) {
      var list = listeners[evt];
      if (!list) return;
      var idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
      if (list.length === 0) delete listeners[evt];
    },
    emit: function (evt, data) {
      var list = listeners[evt];
      if (!list || list.length === 0) return 0;
      var snapshot = list.slice();
      var delivered = 0;
      for (var i = 0; i < snapshot.length; i++) {
        try {
          snapshot[i](data);
          delivered++;
        } catch (err) {
          if (typeof console !== 'undefined' && console.error) {
            console.error('[KOS.bus] 監聽器錯誤 (' + evt + '):', err);
          }
        }
      }
      return delivered;
    },
    listenerCount: function (evt) {
      if (evt === undefined) {
        var total = 0;
        for (var key in listeners) {
          if (Object.prototype.hasOwnProperty.call(listeners, key)) {
            total += listeners[key].length;
          }
        }
        return total;
      }
      return listeners[evt] ? listeners[evt].length : 0;
    },
    clear: function (evt) {
      if (evt === undefined) listeners = {};
      else delete listeners[evt];
    }
  };

  /* ---------------- storage ---------------- */

  var STORAGE_PREFIX = 'kos:';
  var memoryStore = {};
  var localStore = null;
  var localStoreChecked = false;

  function probeLocalStorage() {
    if (localStoreChecked) return localStore;
    localStoreChecked = true;
    try {
      if (typeof localStorage === 'undefined') {
        localStore = null;
        return null;
      }
      var probeKey = STORAGE_PREFIX + '__probe__';
      localStorage.setItem(probeKey, '1');
      localStorage.removeItem(probeKey);
      localStore = localStorage;
    } catch (err) {
      localStore = null;
    }
    return localStore;
  }

  KOS.storage = {
    get: function (key, fallback) {
      var fullKey = STORAGE_PREFIX + key;
      var store = probeLocalStorage();
      if (store) {
        try {
          var raw = store.getItem(fullKey);
          if (raw === null || raw === undefined) return fallback;
          return JSON.parse(raw);
        } catch (err) {
          return fallback;
        }
      }
      if (Object.prototype.hasOwnProperty.call(memoryStore, fullKey)) {
        try {
          return JSON.parse(memoryStore[fullKey]);
        } catch (err2) {
          return fallback;
        }
      }
      return fallback;
    },
    set: function (key, value) {
      var fullKey = STORAGE_PREFIX + key;
      var raw;
      try {
        raw = JSON.stringify(value);
      } catch (err) {
        return false;
      }
      if (raw === undefined) raw = 'null';
      var store = probeLocalStorage();
      if (store) {
        try {
          store.setItem(fullKey, raw);
          return true;
        } catch (err2) {
          memoryStore[fullKey] = raw;
          return false;
        }
      }
      memoryStore[fullKey] = raw;
      return true;
    },
    remove: function (key) {
      var fullKey = STORAGE_PREFIX + key;
      delete memoryStore[fullKey];
      var store = probeLocalStorage();
      if (store) {
        try {
          store.removeItem(fullKey);
        } catch (err) {
          /* 忽略移除失敗 */
        }
      }
    },
    has: function (key) {
      var fullKey = STORAGE_PREFIX + key;
      var store = probeLocalStorage();
      if (store) {
        try {
          return store.getItem(fullKey) !== null;
        } catch (err) {
          return false;
        }
      }
      return Object.prototype.hasOwnProperty.call(memoryStore, fullKey);
    },
    keys: function () {
      var result = [];
      var store = probeLocalStorage();
      if (store) {
        try {
          for (var i = 0; i < store.length; i++) {
            var k = store.key(i);
            if (k && k.indexOf(STORAGE_PREFIX) === 0) {
              result.push(k.slice(STORAGE_PREFIX.length));
            }
          }
          return result;
        } catch (err) {
          /* 落入記憶體清單 */
        }
      }
      for (var key in memoryStore) {
        if (Object.prototype.hasOwnProperty.call(memoryStore, key)) {
          result.push(key.slice(STORAGE_PREFIX.length));
        }
      }
      return result;
    },
    usage: function () {
      var bytes = 0;
      var keys = KOS.storage.keys();
      var store = probeLocalStorage();
      for (var i = 0; i < keys.length; i++) {
        var fullKey = STORAGE_PREFIX + keys[i];
        var value = '';
        if (store) {
          try { value = store.getItem(fullKey) || ''; } catch (err) { value = ''; }
        } else {
          value = memoryStore[fullKey] || '';
        }
        bytes += (fullKey.length + value.length) * 2;
      }
      return { keys: keys.length, bytes: bytes, persistent: !!store };
    },
    isPersistent: function () {
      return !!probeLocalStorage();
    }
  };

  /* ---------------- settings ---------------- */

  var SETTINGS_DEFAULTS = {
    wallpaper: 'aurora',
    theme: 'teal',
    username: 'user',
    clock24: true,
    accent: '#2dd4bf'
  };
  var settingsCache = null;

  function loadSettings() {
    if (settingsCache) return settingsCache;
    var saved = KOS.storage.get('settings', null);
    settingsCache = {};
    var key;
    for (key in SETTINGS_DEFAULTS) {
      if (Object.prototype.hasOwnProperty.call(SETTINGS_DEFAULTS, key)) {
        settingsCache[key] = SETTINGS_DEFAULTS[key];
      }
    }
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      for (key in saved) {
        if (Object.prototype.hasOwnProperty.call(saved, key)) {
          settingsCache[key] = saved[key];
        }
      }
    }
    if (typeof settingsCache.username !== 'string' || !settingsCache.username) {
      settingsCache.username = SETTINGS_DEFAULTS.username;
    }
    if (typeof settingsCache.clock24 !== 'boolean') {
      settingsCache.clock24 = SETTINGS_DEFAULTS.clock24;
    }
    return settingsCache;
  }

  function persistSettings() {
    KOS.storage.set('settings', loadSettings());
  }

  KOS.settings = {
    defaults: function () {
      var copy = {};
      for (var key in SETTINGS_DEFAULTS) {
        if (Object.prototype.hasOwnProperty.call(SETTINGS_DEFAULTS, key)) {
          copy[key] = SETTINGS_DEFAULTS[key];
        }
      }
      return copy;
    },
    get: function (key) {
      return loadSettings()[key];
    },
    set: function (key, value) {
      if (typeof key !== 'string' || !key) return false;
      var settings = loadSettings();
      var previous = settings[key];
      settings[key] = value;
      persistSettings();
      KOS.bus.emit('settings:change', { key: key, value: value, previous: previous });
      return true;
    },
    all: function () {
      var settings = loadSettings();
      var copy = {};
      for (var key in settings) {
        if (Object.prototype.hasOwnProperty.call(settings, key)) {
          copy[key] = settings[key];
        }
      }
      return copy;
    },
    reset: function () {
      settingsCache = null;
      KOS.storage.remove('settings');
      var settings = loadSettings();
      for (var key in settings) {
        if (Object.prototype.hasOwnProperty.call(settings, key)) {
          KOS.bus.emit('settings:change', { key: key, value: settings[key] });
        }
      }
      return KOS.settings.all();
    },
    reload: function () {
      settingsCache = null;
      return KOS.settings.all();
    }
  };

  /* ---------------- notifications ---------------- */

  var MAX_NOTIFICATIONS = 50;
  var notificationSeq = 0;

  KOS.notify = function (title, body, icon) {
    notificationSeq += 1;
    var note = {
      id: Date.now() * 1000 + (notificationSeq % 1000),
      title: title === undefined || title === null ? '' : String(title),
      body: body === undefined || body === null ? '' : String(body),
      icon: icon || '🔔',
      time: Date.now(),
      read: false
    };
    KOS.notifications.push(note);
    while (KOS.notifications.length > MAX_NOTIFICATIONS) {
      KOS.notifications.shift();
    }
    KOS.bus.emit('notify', note);
    return note;
  };

  KOS.unreadCount = function () {
    var count = 0;
    for (var i = 0; i < KOS.notifications.length; i++) {
      if (!KOS.notifications[i].read) count++;
    }
    return count;
  };

  KOS.markNotificationsRead = function (id) {
    var changed = 0;
    for (var i = 0; i < KOS.notifications.length; i++) {
      var note = KOS.notifications[i];
      if ((id === undefined || note.id === id) && !note.read) {
        note.read = true;
        changed++;
      }
    }
    if (changed > 0) KOS.bus.emit('notify:read', { id: id, changed: changed });
    return changed;
  };

  KOS.clearNotifications = function () {
    var removed = KOS.notifications.length;
    KOS.notifications.length = 0;
    if (removed > 0) KOS.bus.emit('notify:clear', { removed: removed });
    return removed;
  };

  KOS.removeNotification = function (id) {
    for (var i = 0; i < KOS.notifications.length; i++) {
      if (KOS.notifications[i].id === id) {
        KOS.notifications.splice(i, 1);
        KOS.bus.emit('notify:remove', { id: id });
        return true;
      }
    }
    return false;
  };

  /* ---------------- app registry ---------------- */

  var APP_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/i;

  function normalizeAppDef(def) {
    if (!def || typeof def !== 'object') {
      throw new TypeError('應用程式定義必須是物件');
    }
    if (typeof def.id !== 'string' || !APP_ID_PATTERN.test(def.id)) {
      throw new TypeError('應用程式 id 不合法：' + def.id);
    }
    if (typeof def.name !== 'string' || !def.name) {
      throw new TypeError('應用程式 ' + def.id + ' 缺少 name');
    }
    if (typeof def.open !== 'function') {
      throw new TypeError('應用程式 ' + def.id + ' 缺少 open 函式');
    }
    return {
      id: def.id,
      name: def.name,
      icon: def.icon || '📦',
      category: def.category || '其他',
      width: positiveNumber(def.width, 800),
      height: positiveNumber(def.height, 560),
      single: !!def.single,
      open: def.open,
      onBoot: typeof def.onBoot === 'function' ? def.onBoot : null
    };
  }

  function positiveNumber(value, fallback) {
    var n = Number(value);
    if (!isFinite(n) || n <= 0) return fallback;
    return Math.round(n);
  }

  KOS.registerApp = function (def) {
    var normalized = normalizeAppDef(def);
    var replacing = Object.prototype.hasOwnProperty.call(KOS.apps, normalized.id);
    KOS.apps[normalized.id] = normalized;
    KOS.bus.emit('app:registered', { id: normalized.id, app: normalized, replacing: replacing });
    return normalized;
  };

  KOS.unregisterApp = function (id) {
    if (!Object.prototype.hasOwnProperty.call(KOS.apps, id)) return false;
    delete KOS.apps[id];
    KOS.bus.emit('app:unregistered', { id: id });
    return true;
  };

  KOS.getApp = function (id) {
    return KOS.apps[id] || null;
  };

  KOS.listApps = function (category) {
    var result = [];
    for (var id in KOS.apps) {
      if (!Object.prototype.hasOwnProperty.call(KOS.apps, id)) continue;
      var app = KOS.apps[id];
      if (category === undefined || app.category === category) result.push(app);
    }
    result.sort(function (a, b) {
      if (a.category !== b.category) return a.category < b.category ? -1 : 1;
      return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
    });
    return result;
  };

  KOS.appCategories = function () {
    var seen = {};
    var result = [];
    var apps = KOS.listApps();
    for (var i = 0; i < apps.length; i++) {
      if (!seen[apps[i].category]) {
        seen[apps[i].category] = true;
        result.push(apps[i].category);
      }
    }
    return result;
  };

  function findWindowForApp(appId) {
    if (!KOS.wm || typeof KOS.wm.windows !== 'function') return null;
    var windows;
    try {
      windows = KOS.wm.windows() || [];
    } catch (err) {
      return null;
    }
    for (var i = 0; i < windows.length; i++) {
      if (windows[i] && windows[i].appId === appId) return windows[i];
    }
    return null;
  }

  KOS.openApp = function (id, args) {
    var def = KOS.apps[id];
    if (!def) {
      KOS.notify('找不到應用程式', '沒有已註冊的應用程式：' + id, '⚠️');
      return null;
    }
    if (def.single) {
      var existing = findWindowForApp(id);
      if (existing) {
        try {
          if (typeof existing.restore === 'function') existing.restore();
        } catch (err) { /* 還原失敗不阻擋聚焦 */ }
        try {
          if (typeof existing.focus === 'function') existing.focus();
        } catch (err2) { /* 聚焦失敗仍回傳視窗 */ }
        KOS.bus.emit('app:focused', { id: id, win: existing });
        return existing;
      }
    }
    if (!KOS.wm || typeof KOS.wm.create !== 'function') {
      KOS.notify('視窗管理員尚未就緒', '無法開啟「' + def.name + '」', '⚠️');
      return null;
    }
    var win;
    try {
      win = KOS.wm.create({
        appId: def.id,
        title: def.name,
        icon: def.icon,
        width: def.width,
        height: def.height
      });
    } catch (err3) {
      KOS.notify('開啟失敗', '無法建立「' + def.name + '」視窗：' + err3.message, '⚠️');
      return null;
    }
    KOS.stats.appsOpened += 1;
    try {
      def.open(args || {}, win);
    } catch (err4) {
      KOS.notify('應用程式錯誤', '「' + def.name + '」開啟時發生錯誤：' + err4.message, '⚠️');
      if (typeof console !== 'undefined' && console.error) {
        console.error('[KOS] app open failed:', id, err4);
      }
    }
    KOS.bus.emit('app:open', { id: id, win: win, args: args || {} });
    return win;
  };

  /* ---------------- file associations ---------------- */

  var FILE_ASSOCIATIONS = {
    kv: 'lang-ide',
    sheet: 'sheet',
    city: 'city',
    txt: 'editor',
    md: 'editor',
    json: 'editor',
    png: 'editor'
  };

  KOS.fileExtension = function (path) {
    if (typeof path !== 'string') return '';
    var base = path.split('/').pop() || '';
    var dot = base.lastIndexOf('.');
    if (dot <= 0) return '';
    return base.slice(dot + 1).toLowerCase();
  };

  KOS.appForFile = function (path) {
    var ext = KOS.fileExtension(path);
    return FILE_ASSOCIATIONS[ext] || 'editor';
  };

  KOS.openFile = function (path) {
    if (typeof path !== 'string' || !path) {
      KOS.notify('無法開啟檔案', '檔案路徑不合法', '⚠️');
      return null;
    }
    var appId = KOS.appForFile(path);
    if (!KOS.apps[appId]) {
      KOS.notify('無法開啟檔案', '處理此檔案的應用程式尚未註冊：' + appId, '⚠️');
      return null;
    }
    return KOS.openApp(appId, { path: path });
  };

  /* ---------------- small utilities ---------------- */

  KOS.formatBytes = function (n) {
    var value = Number(n);
    if (!isFinite(value) || value < 0) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit++;
    }
    var text;
    if (unit === 0) text = String(Math.round(value));
    else if (value >= 100) text = value.toFixed(0);
    else if (value >= 10) text = value.toFixed(1);
    else text = value.toFixed(2);
    if (text.indexOf('.') !== -1) {
      text = text.replace(/0+$/, '').replace(/\.$/, '');
    }
    return text + ' ' + units[unit];
  };

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  KOS.formatDate = function (ts, withTime) {
    var date = new Date(ts);
    if (isNaN(date.getTime())) return '—';
    var text = date.getFullYear() + '/' + pad2(date.getMonth() + 1) + '/' + pad2(date.getDate());
    if (withTime !== false) {
      text += ' ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds());
    }
    return text;
  };

  KOS.formatTime = function (ts) {
    var date = ts === undefined ? new Date() : new Date(ts);
    if (isNaN(date.getTime())) return '—';
    var hours = date.getHours();
    var minutes = pad2(date.getMinutes());
    if (KOS.settings.get('clock24')) {
      return pad2(hours) + ':' + minutes;
    }
    var suffix = hours < 12 ? '上午' : '下午';
    var hour12 = hours % 12;
    if (hour12 === 0) hour12 = 12;
    return suffix + ' ' + hour12 + ':' + minutes;
  };

  KOS.timeAgo = function (ts) {
    var diff = Date.now() - Number(ts);
    if (!isFinite(diff) || diff < 0) return '剛剛';
    var seconds = Math.floor(diff / 1000);
    if (seconds < 60) return '剛剛';
    var minutes = Math.floor(seconds / 60);
    if (minutes < 60) return minutes + ' 分鐘前';
    var hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + ' 小時前';
    var days = Math.floor(hours / 24);
    if (days < 30) return days + ' 天前';
    return KOS.formatDate(ts, false);
  };

  KOS.clamp = function (value, min, max) {
    var n = Number(value);
    if (!isFinite(n)) return min;
    if (n < min) return min;
    if (n > max) return max;
    return n;
  };

  var uidSeq = 0;
  KOS.uid = function (prefix) {
    uidSeq += 1;
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + uidSeq.toString(36);
  };

  KOS.debounce = function (fn, wait) {
    var timer = null;
    var debounced = function () {
      var args = arguments;
      var self = this;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(function () {
        timer = null;
        fn.apply(self, args);
      }, wait || 200);
    };
    debounced.cancel = function () {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    return debounced;
  };

  KOS.escapeHtml = function (text) {
    return String(text === undefined || text === null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  };

  /* ---------------- boot ---------------- */

  function nowMs() {
    if (typeof performance !== 'undefined' && performance && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  KOS.boot = function () {
    if (KOS.booted) return false;
    KOS.booted = true;
    var startedAt = nowMs();
    KOS.stats.bootedAt = Date.now();
    KOS.bus.emit('boot:start', { version: KOS.version });

    if (KOS.fs && typeof KOS.fs.init === 'function') {
      try {
        KOS.fs.init();
      } catch (err) {
        KOS.notify('檔案系統錯誤', '虛擬檔案系統初始化失敗：' + err.message, '⚠️');
        if (typeof console !== 'undefined' && console.error) console.error('[KOS.boot] fs', err);
      }
    }

    var apps = KOS.listApps();
    for (var i = 0; i < apps.length; i++) {
      if (typeof apps[i].onBoot === 'function') {
        try {
          apps[i].onBoot();
        } catch (err2) {
          if (typeof console !== 'undefined' && console.error) {
            console.error('[KOS.boot] onBoot failed:', apps[i].id, err2);
          }
        }
      }
    }

    if (KOS.desktop && typeof KOS.desktop.init === 'function') {
      try {
        KOS.desktop.init();
      } catch (err3) {
        KOS.notify('桌面錯誤', '桌面初始化失敗：' + err3.message, '⚠️');
        if (typeof console !== 'undefined' && console.error) console.error('[KOS.boot] desktop', err3);
      }
    }

    var finish = function () {
      KOS.stats.bootTime = Math.round(nowMs() - startedAt);
      KOS.bus.emit('boot:done', {
        version: KOS.version,
        bootTime: KOS.stats.bootTime,
        hasDocument: typeof document !== 'undefined'
      });
    };
    if (typeof setTimeout === 'function') {
      var timer = setTimeout(finish, 900);
      if (timer && typeof timer.unref === 'function') timer.unref();
    } else {
      finish();
    }
    return true;
  };

  if (typeof window !== 'undefined') {
    window.__app = KOS;
  }
})();
