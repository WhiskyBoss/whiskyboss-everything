/* WhiskyBoss Everything — os2-users.js (site #1002, OS 2.0 team)
   User accounts, login, lock screen, groups, ACL permissions, audit log.
   Pure logic lives on KOS.os2.users and loads headlessly in Node (vm stub);
   app registration is guarded behind a document check at the bottom.
   Password hashing is a real pure-JS SHA-256 with per-user salt and
   iteration, but this is a client-side-only demo (示意): anyone with
   access to the browser storage can read the hashes. No server exists. */
var KOS = globalThis.KOS || (globalThis.KOS = {});

(function () {
  'use strict';

  KOS.os2 = KOS.os2 || {};

  /* ================================================================== */
  /* Defensive wrappers: storage / settings / bus / notify / fs          */
  /* ================================================================== */

  // In-memory fallback so the module works (and is testable) with a bare
  // stub KOS = {} that has no storage backend at all.
  var memStore = {};

  function sGet(key, fallback) {
    try {
      if (KOS.storage && KOS.storage.get) {
        var v = KOS.storage.get(key, undefined);
        if (v !== undefined && v !== null) return v;
      }
    } catch (e) { /* fall through to memory */ }
    if (Object.prototype.hasOwnProperty.call(memStore, key)) {
      return clone(memStore[key]);
    }
    return fallback;
  }
  function sSet(key, value) {
    memStore[key] = clone(value);
    try {
      if (KOS.storage && KOS.storage.set) KOS.storage.set(key, value);
    } catch (e) { /* memory copy already kept */ }
  }
  function sRemove(key) {
    delete memStore[key];
    try {
      if (KOS.storage && KOS.storage.remove) KOS.storage.remove(key);
    } catch (e) { /* ignore */ }
  }
  function settingSet(key, value) {
    try { if (KOS.settings && KOS.settings.set) KOS.settings.set(key, value); }
    catch (e) { /* ignore */ }
  }
  function settingGet(key, fallback) {
    try {
      if (KOS.settings && KOS.settings.get) {
        var v = KOS.settings.get(key);
        if (v !== undefined && v !== null) return v;
      }
    } catch (e) { /* ignore */ }
    return fallback;
  }
  function notify(title, body, icon) {
    try { if (KOS.notify) KOS.notify(title, body, icon); } catch (e) { /* ignore */ }
  }
  function emit(name, data) {
    try { if (KOS.bus && KOS.bus.emit) KOS.bus.emit(name, data); } catch (e) { /* ignore */ }
  }
  function fsList(path) {
    try {
      if (KOS.fs && KOS.fs.list) return KOS.fs.list(path) || [];
    } catch (e) { /* missing dir etc. */ }
    return [];
  }
  function fsExists(path) {
    try { return !!(KOS.fs && KOS.fs.exists && KOS.fs.exists(path)); }
    catch (e) { return false; }
  }
  function fsWrite(path, content) {
    if (!KOS.fs || !KOS.fs.write) throw new Error('檔案系統不可用');
    return KOS.fs.write(path, content);
  }

  /* ================================================================== */
  /* Small generic helpers                                               */
  /* ================================================================== */

  function clone(v) {
    if (v === null || v === undefined) return v;
    return JSON.parse(JSON.stringify(v));
  }
  function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function trim(s) { return String(s == null ? '' : s).replace(/^\s+|\s+$/g, ''); }
  function lower(s) { return trim(s).toLowerCase(); }
  function has(obj, key) {
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  }
  function nowMs() {
    if (clockFn) return clockFn();
    return Date.now();
  }
  // Injectable clock: lets tests exercise lockout / expiry deterministically.
  var clockFn = null;
  function setClock(fn) { clockFn = (typeof fn === 'function') ? fn : null; }

  function fmtDateTime(ts) {
    if (!ts) return '—';
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    return d.getFullYear() + '/' + pad2(d.getMonth() + 1) + '/' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  function fmtDate(ts) {
    if (!ts) return '—';
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    return d.getFullYear() + '/' + pad2(d.getMonth() + 1) + '/' + pad2(d.getDate());
  }
  function fmtDuration(ms) {
    ms = Math.max(0, Math.floor(ms || 0));
    var sec = Math.ceil(ms / 1000);
    if (sec < 60) return sec + ' 秒';
    var min = Math.floor(sec / 60);
    if (min < 60) return min + ' 分 ' + pad2(sec % 60) + ' 秒';
    var hr = Math.floor(min / 60);
    if (hr < 24) return hr + ' 小時 ' + (min % 60) + ' 分';
    return Math.floor(hr / 24) + ' 天 ' + (hr % 24) + ' 小時';
  }
  function timeAgo(ts) {
    if (!ts) return '從未';
    var diff = nowMs() - ts;
    if (diff < 0) return '未來';
    if (diff < 60000) return '剛剛';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' 分鐘前';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小時前';
    return Math.floor(diff / 86400000) + ' 天前';
  }

  var idCounter = 0;
  function makeId(prefix) {
    idCounter++;
    return prefix + '-' + nowMs().toString(36) + '-' + idCounter.toString(36) +
      '-' + Math.floor(Math.random() * 0xffffff).toString(36);
  }
  function randomHex(bytes) {
    var out = '';
    var arr = null;
    try {
      if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
        arr = new Uint8Array(bytes);
        crypto.getRandomValues(arr);
      }
    } catch (e) { arr = null; }
    for (var i = 0; i < bytes; i++) {
      var b = arr ? arr[i] : Math.floor(Math.random() * 256);
      out += (b < 16 ? '0' : '') + b.toString(16);
    }
    return out;
  }
  function timingSafeEqual(a, b) {
    a = String(a || ''); b = String(b || '');
    var diff = a.length ^ b.length;
    var len = Math.max(a.length, b.length);
    for (var i = 0; i < len; i++) {
      diff |= (a.charCodeAt(i % (a.length || 1)) || 0) ^
              (b.charCodeAt(i % (b.length || 1)) || 0);
    }
    return diff === 0 && a.length === b.length;
  }

  /* ================================================================== */
  /* SHA-256 (pure JS, FIPS 180-4)                                       */
  /* ================================================================== */

  var SHA_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
    0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
    0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  var SHA_H0 = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ];

  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  // Encode a JS string as UTF-8 bytes (handles surrogate pairs).
  function utf8Bytes(str) {
    var bytes = [];
    var s = String(str == null ? '' : str);
    for (var i = 0; i < s.length; i++) {
      var cp = s.charCodeAt(i);
      if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < s.length) {
        var lo = s.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) {
          cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
          i++;
        }
      }
      if (cp < 0x80) {
        bytes.push(cp);
      } else if (cp < 0x800) {
        bytes.push(0xc0 | (cp >> 6));
        bytes.push(0x80 | (cp & 0x3f));
      } else if (cp < 0x10000) {
        bytes.push(0xe0 | (cp >> 12));
        bytes.push(0x80 | ((cp >> 6) & 0x3f));
        bytes.push(0x80 | (cp & 0x3f));
      } else {
        bytes.push(0xf0 | (cp >> 18));
        bytes.push(0x80 | ((cp >> 12) & 0x3f));
        bytes.push(0x80 | ((cp >> 6) & 0x3f));
        bytes.push(0x80 | (cp & 0x3f));
      }
    }
    return bytes;
  }

  function sha256Bytes(inputBytes) {
    var bytes = inputBytes.slice();
    var bitLenHi = Math.floor(bytes.length / 0x20000000);
    var bitLenLo = (bytes.length << 3) >>> 0;
    // Padding: 0x80, zeros until length ≡ 56 (mod 64), then 64-bit length.
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    bytes.push((bitLenHi >>> 24) & 0xff, (bitLenHi >>> 16) & 0xff,
               (bitLenHi >>> 8) & 0xff, bitLenHi & 0xff);
    bytes.push((bitLenLo >>> 24) & 0xff, (bitLenLo >>> 16) & 0xff,
               (bitLenLo >>> 8) & 0xff, bitLenLo & 0xff);

    var H = SHA_H0.slice();
    var w = new Array(64);
    for (var block = 0; block < bytes.length; block += 64) {
      var t;
      for (t = 0; t < 16; t++) {
        var j = block + t * 4;
        w[t] = ((bytes[j] << 24) | (bytes[j + 1] << 16) |
                (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
      }
      for (t = 16; t < 64; t++) {
        var s0 = (rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3)) >>> 0;
        var s1 = (rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10)) >>> 0;
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3];
      var e = H[4], f = H[5], g = H[6], hh = H[7];
      for (t = 0; t < 64; t++) {
        var S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
        var ch = ((e & f) ^ (~e & g)) >>> 0;
        var temp1 = (hh + S1 + ch + SHA_K[t] + w[t]) >>> 0;
        var S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
        var maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        var temp2 = (S0 + maj) >>> 0;
        hh = g; g = f; f = e;
        e = (d + temp1) >>> 0;
        d = c; c = b; b = a;
        a = (temp1 + temp2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
      H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
      H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + hh) >>> 0;
    }
    var out = [];
    for (var i = 0; i < 8; i++) {
      out.push((H[i] >>> 24) & 0xff, (H[i] >>> 16) & 0xff,
               (H[i] >>> 8) & 0xff, H[i] & 0xff);
    }
    return out;
  }

  function bytesToHex(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) {
      s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    }
    return s;
  }
  function sha256Hex(str) { return bytesToHex(sha256Bytes(utf8Bytes(str))); }

  var DEFAULT_ITERATIONS = 4096;
  // Salted, iterated hashing: h0 = SHA256(salt:pw), hi = SHA256(h(i-1):salt).
  function hashPassword(password, salt, iterations) {
    var rounds = clamp(Math.floor(iterations || DEFAULT_ITERATIONS), 1, 200000);
    var h = sha256Hex(String(salt) + ':' + String(password));
    for (var i = 1; i < rounds; i++) {
      h = sha256Hex(h + ':' + String(salt));
    }
    return h;
  }
  function makeCredential(password) {
    var salt = randomHex(16);
    return {
      salt: salt,
      hash: hashPassword(password, salt, DEFAULT_ITERATIONS),
      iterations: DEFAULT_ITERATIONS
    };
  }
  function verifyCredential(password, cred) {
    if (!cred || !cred.hash || !cred.salt) return false;
    var h = hashPassword(password, cred.salt, cred.iterations);
    return timingSafeEqual(h, cred.hash);
  }

  /* ================================================================== */
  /* Constants: roles, permissions, palettes, policy                     */
  /* ================================================================== */

  var ROLES = {
    admin: { id: 'admin', label: '管理員', icon: '👑', desc: '擁有全部權限，可管理使用者與 ACL' },
    user:  { id: 'user',  label: '一般使用者', icon: '🧑', desc: '可讀寫自己的檔案，受 ACL 限制' },
    guest: { id: 'guest', label: '訪客', icon: '👀', desc: '唯讀訪客，僅能瀏覽公開區域' }
  };
  var ROLE_IDS = ['admin', 'user', 'guest'];

  var PERM = { read: 4, write: 2, execute: 1, admin: 8 };
  var PERM_ACTIONS = ['read', 'write', 'execute', 'admin'];
  var PERM_LABEL = { read: '讀取', write: '寫入', execute: '執行', admin: '管理' };
  var PERM_CHAR = { read: 'r', write: 'w', execute: 'x', admin: 'a' };
  // Role defaults when no ACL entry covers a path.
  var ROLE_DEFAULT_PERMS = {
    admin: 'rwxa',
    user: 'rwx',
    guest: 'r'
  };

  var AVATARS = ['🧑', '👩', '👨', '🧙', '🦊', '🐱', '🐼', '🦉', '🐳', '🌸',
                 '🍵', '🥃', '✈️', '🚀', '🎮', '🎧', '📚', '⚽', '🌙', '🔥',
                 '🍀', '🦄', '🐢', '🦁'];
  var COLORS = ['#4f8cff', '#ff7a59', '#37b24d', '#9775fa', '#f59f00',
                '#e64980', '#15aabf', '#748ffc', '#a9e34b', '#ff8787',
                '#63e6be', '#ffa8a8'];
  var RESERVED_USERNAMES = ['root', 'system', 'kos', 'kavalan', 'administrator',
                            'null', 'undefined', 'everyone', 'other', 'owner'];
  var USERNAME_RE = /^[a-z][a-z0-9_-]{1,31}$/;
  var GROUPNAME_RE = /^[a-z][a-z0-9_-]{1,31}$/;
  var SYSTEM_GROUPS = ['admins', 'users', 'guests'];

  var KEYS = {
    users: 'os2:users',
    groups: 'os2:groups',
    acls: 'os2:acls',
    audit: 'os2:audit',
    history: 'os2:loginHistory',
    session: 'os2:session',
    policy: 'os2:policy',
    lock: 'os2:lockState'
  };

  var DEFAULT_POLICY = {
    maxFailedAttempts: 5,      // failures before lockout
    lockoutMinutes: 5,         // lockout duration
    sessionHours: 12,          // session lifetime
    passwordExpiryDays: 90,    // 0 = never expires
    minPasswordLength: 4,      // demo-friendly; UI warns it is 示意
    autoLockMinutes: 0,        // 0 = auto-lock off
    guestEnabled: true,
    auditCap: 500,
    historyCap: 100
  };

  function getPolicy() {
    var saved = sGet(KEYS.policy, null);
    var p = clone(DEFAULT_POLICY);
    if (isPlainObject(saved)) {
      for (var k in DEFAULT_POLICY) {
        if (has(saved, k)) p[k] = saved[k];
      }
    }
    return p;
  }
  function setPolicy(patch) {
    if (!isPlainObject(patch)) return { ok: false, error: '政策格式不正確' };
    var p = getPolicy();
    var numeric = ['maxFailedAttempts', 'lockoutMinutes', 'sessionHours',
                   'passwordExpiryDays', 'minPasswordLength',
                   'autoLockMinutes', 'auditCap', 'historyCap'];
    for (var i = 0; i < numeric.length; i++) {
      var key = numeric[i];
      if (has(patch, key)) {
        var v = Number(patch[key]);
        if (!isFinite(v) || v < 0) return { ok: false, error: key + ' 必須是非負數字' };
        p[key] = Math.floor(v);
      }
    }
    if (has(patch, 'guestEnabled')) p.guestEnabled = !!patch.guestEnabled;
    p.maxFailedAttempts = clamp(p.maxFailedAttempts, 1, 50);
    p.lockoutMinutes = clamp(p.lockoutMinutes, 1, 1440);
    p.sessionHours = clamp(p.sessionHours, 1, 24 * 30);
    p.minPasswordLength = clamp(p.minPasswordLength, 1, 64);
    p.autoLockMinutes = clamp(p.autoLockMinutes, 0, 24 * 60);
    sSet(KEYS.policy, p);
    recordAudit('policy.change', actorName(), '更新安全政策');
    scheduleAutoLock();
    return { ok: true, policy: clone(p) };
  }

  /* ================================================================== */
  /* User store: seed, load, save                                        */
  /* ================================================================== */

  function seedUser(username, displayName, role, password, avatar, color) {
    var cred = password ? makeCredential(password)
                        : { salt: '', hash: '', iterations: 0 };
    var t = nowMs();
    return {
      id: makeId('u'),
      username: username,
      displayName: displayName,
      role: role,
      avatar: avatar,
      color: color,
      salt: cred.salt,
      hash: cred.hash,
      iterations: cred.iterations,
      pinSalt: '',
      pinHash: '',
      pinIterations: 0,
      enabled: true,
      createdAt: t,
      updatedAt: t,
      passwordChangedAt: password ? t : 0,
      lastLoginAt: 0,
      loginCount: 0,
      failedAttempts: 0,
      lockedUntil: 0,
      mustChangePassword: false,
      note: ''
    };
  }

  function seedUsers() {
    return [
      seedUser('admin', '管理員', 'admin', 'admin', '👑', '#f59f00'),
      seedUser('user', '一般使用者', 'user', 'user', '🧑', '#4f8cff'),
      seedUser('guest', '訪客', 'guest', '', '👀', '#868e96')
    ];
  }
  function seedGroups() {
    return [
      { id: makeId('g'), name: 'admins', label: '管理員群組', members: ['admin'],
        system: true, createdAt: nowMs(), desc: '系統管理員' },
      { id: makeId('g'), name: 'users', label: '一般使用者群組',
        members: ['admin', 'user'], system: true, createdAt: nowMs(),
        desc: '所有正式使用者' },
      { id: makeId('g'), name: 'guests', label: '訪客群組', members: ['guest'],
        system: true, createdAt: nowMs(), desc: '唯讀訪客' },
      { id: makeId('g'), name: 'family', label: '家人', members: ['user'],
        system: false, createdAt: nowMs(), desc: '範例自訂群組' }
    ];
  }
  function seedAcls() {
    var acls = {};
    acls['/home/user'] = {
      path: '/home/user', owner: 'user', group: 'users',
      mode: 'rwxr-x---', perms: {}, groupPerms: {},
      updatedAt: nowMs(), updatedBy: 'system'
    };
    acls['/home/user/Public'] = {
      path: '/home/user/Public', owner: 'user', group: 'users',
      mode: 'rwxr-xr-x', perms: {}, groupPerms: {},
      updatedAt: nowMs(), updatedBy: 'system'
    };
    acls['/home/user/Documents'] = {
      path: '/home/user/Documents', owner: 'user', group: 'family',
      mode: 'rwxrwx---', perms: {}, groupPerms: { family: 'rwx' },
      updatedAt: nowMs(), updatedBy: 'system'
    };
    acls['/home/user/Private'] = {
      path: '/home/user/Private', owner: 'user', group: 'users',
      mode: 'rwx------', perms: { admin: 'rwx' }, groupPerms: {},
      updatedAt: nowMs(), updatedBy: 'system'
    };
    acls['/etc'] = {
      path: '/etc', owner: 'admin', group: 'admins',
      mode: 'rwxr-xr-x', perms: {}, groupPerms: {},
      updatedAt: nowMs(), updatedBy: 'system'
    };
    return acls;
  }

  var storeCache = null;
  function loadStore() {
    if (storeCache) return storeCache;
    var users = sGet(KEYS.users, null);
    var groups = sGet(KEYS.groups, null);
    var acls = sGet(KEYS.acls, null);
    var fresh = false;
    if (!Array.isArray(users) || users.length === 0) { users = seedUsers(); fresh = true; }
    if (!Array.isArray(groups)) { groups = seedGroups(); fresh = true; }
    if (!isPlainObject(acls)) { acls = seedAcls(); fresh = true; }
    storeCache = { users: users, groups: groups, acls: acls };
    if (fresh) saveStore();
    return storeCache;
  }
  function saveStore() {
    if (!storeCache) return;
    sSet(KEYS.users, storeCache.users);
    sSet(KEYS.groups, storeCache.groups);
    sSet(KEYS.acls, storeCache.acls);
  }
  // Drop the in-memory cache and re-read from storage (tests / other tabs).
  function reload() {
    storeCache = null;
    sessionCache = undefined;
    return loadStore();
  }
  function resetAll() {
    storeCache = { users: seedUsers(), groups: seedGroups(), acls: seedAcls() };
    saveStore();
    sRemove(KEYS.session);
    sRemove(KEYS.audit);
    sRemove(KEYS.history);
    sRemove(KEYS.lock);
    sessionCache = null;
    lockCache = null;
    recordAudit('system.reset', actorName(), '重設使用者資料為預設值');
    return { ok: true };
  }

  function findUserRaw(username) {
    var name = lower(username);
    var users = loadStore().users;
    for (var i = 0; i < users.length; i++) {
      if (users[i].username === name) return users[i];
    }
    return null;
  }
  function findUserById(id) {
    var users = loadStore().users;
    for (var i = 0; i < users.length; i++) {
      if (users[i].id === id) return users[i];
    }
    return null;
  }
  function resolveUser(userOrName) {
    if (!userOrName) return null;
    if (typeof userOrName === 'string') return findUserRaw(userOrName);
    if (userOrName.username) return findUserRaw(userOrName.username) || userOrName;
    if (userOrName.id) return findUserById(userOrName.id);
    return null;
  }
  // Public view: never expose hash / salt / PIN material.
  function publicUser(u) {
    if (!u) return null;
    return {
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      role: u.role,
      roleLabel: ROLES[u.role] ? ROLES[u.role].label : u.role,
      avatar: u.avatar,
      color: u.color,
      enabled: u.enabled !== false,
      hasPassword: !!u.hash,
      hasPin: !!u.pinHash,
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
      passwordChangedAt: u.passwordChangedAt,
      lastLoginAt: u.lastLoginAt,
      loginCount: u.loginCount || 0,
      failedAttempts: u.failedAttempts || 0,
      lockedUntil: u.lockedUntil || 0,
      isLockedOut: (u.lockedUntil || 0) > nowMs(),
      mustChangePassword: !!u.mustChangePassword,
      note: u.note || '',
      groups: groupsOf(u.username)
    };
  }
  function actorName() {
    var cur = currentUser();
    return cur ? cur.username : 'system';
  }

  /* ================================================================== */
  /* Validation & password strength                                      */
  /* ================================================================== */

  function validateUsername(username) {
    var name = lower(username);
    if (!name) return { ok: false, error: '使用者名稱不可空白' };
    if (name.length < 2) return { ok: false, error: '使用者名稱至少 2 個字元' };
    if (name.length > 32) return { ok: false, error: '使用者名稱最多 32 個字元' };
    if (!USERNAME_RE.test(name)) {
      return { ok: false, error: '使用者名稱須以小寫英文字母開頭，只能含小寫字母、數字、_ 與 -' };
    }
    if (RESERVED_USERNAMES.indexOf(name) >= 0) {
      return { ok: false, error: '「' + name + '」是保留名稱，不可使用' };
    }
    return { ok: true, username: name };
  }

  var COMMON_PASSWORDS = ['password', '123456', '12345678', 'qwerty', 'abc123',
    '111111', 'admin', 'user', 'guest', 'kavalan', 'letmein', 'iloveyou',
    '123456789', 'password1', '000000', 'taiwan'];
  function passwordStrength(password, username) {
    var pw = String(password || '');
    var tips = [];
    var score = 0;
    if (pw.length >= 4) score += 1;
    if (pw.length >= 8) score += 1; else tips.push('至少 8 個字元較安全');
    if (pw.length >= 12) score += 1;
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score += 1;
    else tips.push('混合大小寫字母');
    if (/\d/.test(pw)) score += 1; else tips.push('加入數字');
    if (/[^A-Za-z0-9]/.test(pw)) score += 1; else tips.push('加入符號（如 !@#）');
    if (COMMON_PASSWORDS.indexOf(pw.toLowerCase()) >= 0) {
      score = Math.min(score, 1);
      tips.push('這是常見弱密碼，請更換');
    }
    if (username && pw.toLowerCase() === lower(username)) {
      score = 0;
      tips.push('密碼不可與使用者名稱相同');
    }
    if (/^(.)\1+$/.test(pw)) { score = Math.min(score, 1); tips.push('避免全部相同字元'); }
    if (/0123|1234|2345|3456|4567|5678|6789|abcd|qwer/.test(pw.toLowerCase())) {
      score = Math.max(0, score - 1);
      tips.push('避免連續序列');
    }
    score = clamp(score, 0, 6);
    var labels = ['非常弱', '弱', '偏弱', '普通', '良好', '強', '非常強'];
    return {
      score: score, max: 6, label: labels[score],
      percent: Math.round(score / 6 * 100), tips: tips
    };
  }
  function validatePassword(password, username, opts) {
    opts = opts || {};
    var pw = String(password == null ? '' : password);
    var policy = getPolicy();
    if (!pw) {
      if (opts.allowEmpty) return { ok: true, strength: passwordStrength('') };
      return { ok: false, error: '密碼不可空白' };
    }
    if (pw.length < policy.minPasswordLength) {
      return { ok: false, error: '密碼至少 ' + policy.minPasswordLength + ' 個字元' };
    }
    if (pw.length > 128) return { ok: false, error: '密碼最多 128 個字元' };
    if (username && pw.toLowerCase() === lower(username) && !opts.allowUsernamePassword) {
      return { ok: false, error: '密碼不可與使用者名稱相同' };
    }
    return { ok: true, strength: passwordStrength(pw, username) };
  }
  function validatePin(pin) {
    var p = String(pin == null ? '' : pin);
    if (!/^\d{4,6}$/.test(p)) return { ok: false, error: 'PIN 須為 4–6 位數字' };
    if (/^(\d)\1+$/.test(p)) return { ok: false, error: 'PIN 不可全部相同數字' };
    if ('0123456789'.indexOf(p) >= 0 || '9876543210'.indexOf(p) >= 0) {
      return { ok: false, error: 'PIN 不可為連續數字' };
    }
    return { ok: true, pin: p };
  }

  /* ================================================================== */
  /* User CRUD                                                           */
  /* ================================================================== */

  function listUsers(opts) {
    opts = opts || {};
    var users = loadStore().users.map(publicUser);
    if (opts.role) users = users.filter(function (u) { return u.role === opts.role; });
    if (opts.enabledOnly) users = users.filter(function (u) { return u.enabled; });
    if (opts.search) {
      var q = lower(opts.search);
      users = users.filter(function (u) {
        return u.username.indexOf(q) >= 0 ||
               lower(u.displayName).indexOf(q) >= 0;
      });
    }
    users.sort(function (a, b) {
      var rank = { admin: 0, user: 1, guest: 2 };
      if (rank[a.role] !== rank[b.role]) return rank[a.role] - rank[b.role];
      return a.username < b.username ? -1 : 1;
    });
    return users;
  }
  function getUser(username) {
    var u = findUserRaw(username);
    return u ? publicUser(u) : null;
  }
  function countAdmins(enabledOnly) {
    return loadStore().users.filter(function (u) {
      return u.role === 'admin' && (!enabledOnly || u.enabled !== false);
    }).length;
  }

  function createUser(spec) {
    spec = spec || {};
    var v = validateUsername(spec.username);
    if (!v.ok) return { ok: false, error: v.error, code: 'bad-username' };
    if (findUserRaw(v.username)) {
      return { ok: false, error: '使用者名稱「' + v.username + '」已被使用', code: 'exists' };
    }
    var role = ROLE_IDS.indexOf(spec.role) >= 0 ? spec.role : 'user';
    var password = spec.password == null ? '' : String(spec.password);
    if (role !== 'guest' || password) {
      var pv = validatePassword(password, v.username,
        { allowEmpty: role === 'guest' });
      if (!pv.ok) return { ok: false, error: pv.error, code: 'bad-password' };
    }
    if (spec.confirmPassword != null && String(spec.confirmPassword) !== password) {
      return { ok: false, error: '兩次輸入的密碼不一致', code: 'mismatch' };
    }
    var displayName = trim(spec.displayName) || v.username;
    if (displayName.length > 40) {
      return { ok: false, error: '顯示名稱最多 40 個字元', code: 'bad-display' };
    }
    var avatar = trim(spec.avatar) ||
      AVATARS[loadStore().users.length % AVATARS.length];
    var color = /^#[0-9a-fA-F]{6}$/.test(spec.color || '')
      ? spec.color : COLORS[loadStore().users.length % COLORS.length];
    var user = seedUser(v.username, displayName, role, password, avatar, color);
    user.note = trim(spec.note).slice(0, 200);
    user.mustChangePassword = !!spec.mustChangePassword;
    loadStore().users.push(user);
    // Join the role's system group automatically.
    var sysGroup = role === 'admin' ? 'admins' : (role === 'guest' ? 'guests' : 'users');
    addToGroupInternal(sysGroup, user.username);
    if (Array.isArray(spec.groups)) {
      spec.groups.forEach(function (g) { addToGroupInternal(g, user.username); });
    }
    saveStore();
    recordAudit('user.create', actorName(),
      '建立使用者 ' + user.username + '（' + ROLES[role].label + '）');
    emit('os2:user-created', { username: user.username });
    return { ok: true, user: publicUser(user) };
  }

  function updateUser(username, patch) {
    var u = findUserRaw(username);
    if (!u) return { ok: false, error: '找不到使用者「' + username + '」', code: 'not-found' };
    patch = patch || {};
    var changes = [];
    if (has(patch, 'displayName')) {
      var dn = trim(patch.displayName);
      if (!dn) return { ok: false, error: '顯示名稱不可空白' };
      if (dn.length > 40) return { ok: false, error: '顯示名稱最多 40 個字元' };
      if (dn !== u.displayName) { u.displayName = dn; changes.push('顯示名稱'); }
    }
    if (has(patch, 'avatar')) {
      var av = trim(patch.avatar);
      if (!av || av.length > 8) return { ok: false, error: '頭像格式不正確' };
      if (av !== u.avatar) { u.avatar = av; changes.push('頭像'); }
    }
    if (has(patch, 'color')) {
      if (!/^#[0-9a-fA-F]{6}$/.test(patch.color || '')) {
        return { ok: false, error: '顏色須為 #rrggbb 格式' };
      }
      if (patch.color !== u.color) { u.color = patch.color; changes.push('顏色'); }
    }
    if (has(patch, 'note')) {
      u.note = trim(patch.note).slice(0, 200);
      changes.push('備註');
    }
    if (has(patch, 'role') && patch.role !== u.role) {
      var r = setRoleInternal(u, patch.role);
      if (!r.ok) return r;
      changes.push('角色→' + ROLES[u.role].label);
    }
    if (has(patch, 'enabled') && !!patch.enabled !== (u.enabled !== false)) {
      var e = setEnabledInternal(u, !!patch.enabled);
      if (!e.ok) return e;
      changes.push(patch.enabled ? '啟用' : '停用');
    }
    u.updatedAt = nowMs();
    saveStore();
    if (changes.length) {
      recordAudit('user.update', actorName(),
        '更新使用者 ' + u.username + '：' + changes.join('、'));
      emit('os2:user-updated', { username: u.username });
    }
    return { ok: true, user: publicUser(u), changes: changes };
  }

  // Rename = change username. Updates groups, ACLs, session references.
  function renameUser(oldName, newName) {
    var u = findUserRaw(oldName);
    if (!u) return { ok: false, error: '找不到使用者「' + oldName + '」' };
    var v = validateUsername(newName);
    if (!v.ok) return { ok: false, error: v.error };
    if (v.username === u.username) return { ok: true, user: publicUser(u) };
    if (findUserRaw(v.username)) {
      return { ok: false, error: '使用者名稱「' + v.username + '」已被使用' };
    }
    var before = u.username;
    u.username = v.username;
    u.updatedAt = nowMs();
    loadStore().groups.forEach(function (g) {
      g.members = g.members.map(function (m) { return m === before ? v.username : m; });
    });
    var acls = loadStore().acls;
    Object.keys(acls).forEach(function (path) {
      var acl = acls[path];
      if (acl.owner === before) acl.owner = v.username;
      if (acl.perms && has(acl.perms, before)) {
        acl.perms[v.username] = acl.perms[before];
        delete acl.perms[before];
      }
    });
    var sess = rawSession();
    if (sess && sess.username === before) {
      sess.username = v.username;
      saveSession(sess);
      settingSet('username', v.username);
    }
    saveStore();
    recordAudit('user.rename', actorName(), '使用者 ' + before + ' 更名為 ' + v.username);
    emit('os2:user-updated', { username: v.username, previous: before });
    return { ok: true, user: publicUser(u) };
  }

  function deleteUser(username, opts) {
    opts = opts || {};
    var u = findUserRaw(username);
    if (!u) return { ok: false, error: '找不到使用者「' + username + '」' };
    if (u.role === 'admin' && countAdmins(false) <= 1) {
      return { ok: false, error: '不可刪除最後一位管理員', code: 'last-admin' };
    }
    var cur = currentUser();
    if (cur && cur.username === u.username && !opts.force) {
      return { ok: false, error: '不可刪除目前登入中的使用者（請先登出）', code: 'self' };
    }
    var store = loadStore();
    store.users = store.users.filter(function (x) { return x.id !== u.id; });
    store.groups.forEach(function (g) {
      g.members = g.members.filter(function (m) { return m !== u.username; });
    });
    Object.keys(store.acls).forEach(function (path) {
      var acl = store.acls[path];
      if (acl.perms) delete acl.perms[u.username];
      if (acl.owner === u.username) acl.owner = 'admin';
    });
    saveStore();
    var sess = rawSession();
    if (sess && sess.username === u.username) clearSession();
    recordAudit('user.delete', actorName(), '刪除使用者 ' + u.username);
    emit('os2:user-deleted', { username: u.username });
    return { ok: true, username: u.username };
  }

  function setRoleInternal(u, role) {
    if (ROLE_IDS.indexOf(role) < 0) return { ok: false, error: '角色不正確' };
    if (u.role === 'admin' && role !== 'admin' && countAdmins(true) <= 1 &&
        u.enabled !== false) {
      return { ok: false, error: '不可降級最後一位啟用中的管理員', code: 'last-admin' };
    }
    u.role = role;
    return { ok: true };
  }
  function setRole(username, role) {
    var u = findUserRaw(username);
    if (!u) return { ok: false, error: '找不到使用者「' + username + '」' };
    var before = u.role;
    var r = setRoleInternal(u, role);
    if (!r.ok) return r;
    u.updatedAt = nowMs();
    saveStore();
    recordAudit('user.role', actorName(),
      u.username + ' 角色 ' + before + ' → ' + role);
    emit('os2:user-updated', { username: u.username });
    return { ok: true, user: publicUser(u) };
  }
  function setEnabledInternal(u, enabled) {
    if (!enabled && u.role === 'admin' && countAdmins(true) <= 1) {
      return { ok: false, error: '不可停用最後一位啟用中的管理員', code: 'last-admin' };
    }
    u.enabled = !!enabled;
    if (!enabled) {
      var sess = rawSession();
      if (sess && sess.username === u.username) clearSession();
    }
    return { ok: true };
  }
  function setEnabled(username, enabled) {
    var u = findUserRaw(username);
    if (!u) return { ok: false, error: '找不到使用者「' + username + '」' };
    var r = setEnabledInternal(u, enabled);
    if (!r.ok) return r;
    u.updatedAt = nowMs();
    saveStore();
    recordAudit(enabled ? 'user.enable' : 'user.disable', actorName(),
      (enabled ? '啟用' : '停用') + '使用者 ' + u.username);
    emit('os2:user-updated', { username: u.username });
    return { ok: true, user: publicUser(u) };
  }

  function setPassword(username, newPassword, opts) {
    opts = opts || {};
    var u = findUserRaw(username);
    if (!u) return { ok: false, error: '找不到使用者「' + username + '」' };
    if (u.hash && !opts.skipOldCheck) {
      if (!verifyCredential(String(opts.oldPassword || ''),
            { salt: u.salt, hash: u.hash, iterations: u.iterations })) {
        recordAudit('user.password-failed', u.username, '變更密碼時舊密碼錯誤');
        return { ok: false, error: '舊密碼不正確', code: 'bad-old' };
      }
    }
    var pw = String(newPassword == null ? '' : newPassword);
    if (opts.confirmPassword != null && String(opts.confirmPassword) !== pw) {
      return { ok: false, error: '兩次輸入的新密碼不一致', code: 'mismatch' };
    }
    var pv = validatePassword(pw, u.username, { allowEmpty: u.role === 'guest' });
    if (!pv.ok) return { ok: false, error: pv.error, code: 'bad-password' };
    if (pw && u.hash && verifyCredential(pw,
          { salt: u.salt, hash: u.hash, iterations: u.iterations }) &&
        !opts.allowSame) {
      return { ok: false, error: '新密碼不可與舊密碼相同', code: 'same' };
    }
    var cred = pw ? makeCredential(pw) : { salt: '', hash: '', iterations: 0 };
    u.salt = cred.salt; u.hash = cred.hash; u.iterations = cred.iterations;
    u.passwordChangedAt = pw ? nowMs() : 0;
    u.mustChangePassword = false;
    u.failedAttempts = 0;
    u.lockedUntil = 0;
    u.updatedAt = nowMs();
    saveStore();
    recordAudit('user.password', actorName(), '變更 ' + u.username + ' 的密碼');
    emit('os2:user-updated', { username: u.username });
    return { ok: true, user: publicUser(u), strength: pv.strength };
  }
  // Admin reset: no old-password check, optional forced change on next login.
  function resetPassword(username, newPassword, opts) {
    opts = opts || {};
    var r = setPassword(username, newPassword,
      { skipOldCheck: true, allowSame: true, confirmPassword: opts.confirmPassword });
    if (!r.ok) return r;
    if (opts.mustChange) {
      var u = findUserRaw(username);
      if (u) { u.mustChangePassword = true; saveStore(); r.user = publicUser(u); }
    }
    recordAudit('user.password-reset', actorName(), '重設 ' + lower(username) + ' 的密碼');
    return r;
  }
  function verifyPassword(username, password) {
    var u = findUserRaw(username);
    if (!u) return false;
    if (!u.hash) return String(password || '') === '';
    return verifyCredential(String(password || ''),
      { salt: u.salt, hash: u.hash, iterations: u.iterations });
  }
  function unlockAccount(username) {
    var u = findUserRaw(username);
    if (!u) return { ok: false, error: '找不到使用者「' + username + '」' };
    u.failedAttempts = 0;
    u.lockedUntil = 0;
    saveStore();
    recordAudit('user.unlock', actorName(), '解除 ' + u.username + ' 的登入鎖定');
    return { ok: true, user: publicUser(u) };
  }

  /* ================================================================== */
  /* Audit log & login history                                           */
  /* ================================================================== */

  var AUDIT_LABELS = {
    'login.success': '登入成功', 'login.failed': '登入失敗',
    'login.locked': '帳號鎖定', 'login.guest': '訪客登入',
    'login.pin': 'PIN 登入', 'logout': '登出',
    'lock': '鎖定畫面', 'unlock': '解除鎖定', 'unlock.failed': '解鎖失敗',
    'user.create': '建立使用者', 'user.update': '更新使用者',
    'user.delete': '刪除使用者', 'user.rename': '使用者更名',
    'user.role': '變更角色', 'user.enable': '啟用使用者',
    'user.disable': '停用使用者', 'user.password': '變更密碼',
    'user.password-reset': '重設密碼', 'user.password-failed': '密碼驗證失敗',
    'user.unlock': '解除帳號鎖定', 'user.pin': '設定 PIN',
    'group.create': '建立群組', 'group.delete': '刪除群組',
    'group.add': '加入群組', 'group.remove': '移出群組',
    'acl.set': '設定 ACL', 'acl.remove': '移除 ACL',
    'acl.chmod': 'chmod', 'acl.chown': 'chown',
    'policy.change': '變更安全政策', 'system.reset': '系統重設',
    'audit.clear': '清除稽核紀錄', 'session.expired': '工作階段過期'
  };

  function loadAudit() {
    var a = sGet(KEYS.audit, []);
    return Array.isArray(a) ? a : [];
  }
  function recordAudit(type, actor, detail) {
    var policy = getPolicy();
    var log = loadAudit();
    log.push({
      id: makeId('a'),
      ts: nowMs(),
      type: type,
      label: AUDIT_LABELS[type] || type,
      actor: actor || 'system',
      detail: String(detail || '')
    });
    var cap = clamp(policy.auditCap || 500, 10, 10000);
    if (log.length > cap) log = log.slice(log.length - cap);
    sSet(KEYS.audit, log);
    return log[log.length - 1];
  }
  function queryAudit(filter) {
    filter = filter || {};
    var log = loadAudit().slice().reverse(); // newest first
    if (filter.type) {
      log = log.filter(function (e) {
        return e.type === filter.type || e.type.indexOf(filter.type) === 0;
      });
    }
    if (filter.actor) {
      var actor = lower(filter.actor);
      log = log.filter(function (e) { return lower(e.actor) === actor; });
    }
    if (filter.since) log = log.filter(function (e) { return e.ts >= filter.since; });
    if (filter.until) log = log.filter(function (e) { return e.ts <= filter.until; });
    if (filter.search) {
      var q = lower(filter.search);
      log = log.filter(function (e) {
        return lower(e.type + ' ' + e.label + ' ' + e.actor + ' ' + e.detail)
          .indexOf(q) >= 0;
      });
    }
    var limit = clamp(Math.floor(filter.limit || 200), 1, 5000);
    return log.slice(0, limit);
  }
  function auditStats() {
    var log = loadAudit();
    var byType = {};
    log.forEach(function (e) { byType[e.type] = (byType[e.type] || 0) + 1; });
    return { total: log.length, byType: byType,
             oldest: log.length ? log[0].ts : 0,
             newest: log.length ? log[log.length - 1].ts : 0 };
  }
  function exportAuditText(filter) {
    var rows = queryAudit(filter || { limit: 5000 }).slice().reverse();
    var lines = ['WhiskyBoss Everything — 稽核紀錄匯出（示意，僅本機）',
                 '匯出時間：' + fmtDateTime(nowMs()),
                 '共 ' + rows.length + ' 筆', ''];
    rows.forEach(function (e) {
      lines.push('[' + fmtDateTime(e.ts) + '] ' + e.type +
                 ' actor=' + e.actor + ' ' + e.detail);
    });
    return lines.join('\n') + '\n';
  }
  function clearAudit() {
    sSet(KEYS.audit, []);
    recordAudit('audit.clear', actorName(), '清除稽核紀錄');
    return { ok: true };
  }

  function loadHistory() {
    var hst = sGet(KEYS.history, []);
    return Array.isArray(hst) ? hst : [];
  }
  function recordHistory(username, success, method, reason) {
    var policy = getPolicy();
    var hst = loadHistory();
    hst.push({
      id: makeId('h'), ts: nowMs(), username: username,
      success: !!success, method: method || 'password',
      reason: reason || ''
    });
    var cap = clamp(policy.historyCap || 100, 10, 5000);
    if (hst.length > cap) hst = hst.slice(hst.length - cap);
    sSet(KEYS.history, hst);
  }
  function listLoginHistory(opts) {
    opts = opts || {};
    var hst = loadHistory().slice().reverse();
    if (opts.username) {
      var name = lower(opts.username);
      hst = hst.filter(function (e) { return e.username === name; });
    }
    if (opts.successOnly) hst = hst.filter(function (e) { return e.success; });
    if (opts.failedOnly) hst = hst.filter(function (e) { return !e.success; });
    return hst.slice(0, clamp(Math.floor(opts.limit || 100), 1, 5000));
  }
  function clearLoginHistory() {
    sSet(KEYS.history, []);
    return { ok: true };
  }
  function lastSuccessfulLogin(username) {
    var rows = listLoginHistory({ username: username, successOnly: true, limit: 1 });
    return rows.length ? rows[0] : null;
  }

  /* ================================================================== */
  /* Sessions & authentication                                           */
  /* ================================================================== */

  var sessionCache; // undefined = not loaded yet
  function rawSession() {
    if (sessionCache === undefined) {
      var s = sGet(KEYS.session, null);
      sessionCache = isPlainObject(s) ? s : null;
    }
    return sessionCache;
  }
  function saveSession(sess) {
    sessionCache = sess;
    if (sess) sSet(KEYS.session, sess); else sRemove(KEYS.session);
  }
  function clearSession() { saveSession(null); }

  function sessionExpired(sess) {
    return !sess || !sess.expiresAt || sess.expiresAt <= nowMs();
  }
  function currentSession() {
    var sess = rawSession();
    if (!sess) return null;
    if (sessionExpired(sess)) {
      recordAudit('session.expired', sess.username, '工作階段已過期，自動登出');
      clearSession();
      return null;
    }
    return clone(sess);
  }
  function currentUser() {
    var sess = currentSession();
    if (!sess) return null;
    var u = findUserById(sess.userId) || findUserRaw(sess.username);
    if (!u || u.enabled === false) return null;
    return publicUser(u);
  }
  function isLoggedIn() { return !!currentUser(); }
  function isAdmin(username) {
    var u = username ? findUserRaw(username) : resolveUser(currentUser());
    return !!u && u.role === 'admin' && u.enabled !== false;
  }
  function touchSession() {
    var sess = rawSession();
    if (!sess || sessionExpired(sess)) return { ok: false, error: '尚無有效工作階段' };
    var policy = getPolicy();
    sess.lastActivityAt = nowMs();
    sess.expiresAt = nowMs() + policy.sessionHours * 3600000;
    saveSession(sess);
    noteActivity();
    return { ok: true, session: clone(sess) };
  }

  function lockoutStatus(username) {
    var u = findUserRaw(username);
    if (!u) return { locked: false, remainingMs: 0, failedAttempts: 0 };
    var remaining = (u.lockedUntil || 0) - nowMs();
    return {
      locked: remaining > 0,
      remainingMs: Math.max(0, remaining),
      lockedUntil: u.lockedUntil || 0,
      failedAttempts: u.failedAttempts || 0,
      maxFailedAttempts: getPolicy().maxFailedAttempts
    };
  }

  function startSession(u, method) {
    var policy = getPolicy();
    var t = nowMs();
    var sess = {
      userId: u.id,
      username: u.username,
      token: randomHex(24),
      method: method || 'password',
      loginAt: t,
      lastActivityAt: t,
      expiresAt: t + policy.sessionHours * 3600000
    };
    saveSession(sess);
    u.lastLoginAt = t;
    u.loginCount = (u.loginCount || 0) + 1;
    u.failedAttempts = 0;
    u.lockedUntil = 0;
    saveStore();
    settingSet('username', u.username);
    setLockState(false, u.username);
    noteActivity();
    return sess;
  }

  function failedLogin(u, username, method, reason) {
    var policy = getPolicy();
    recordHistory(username, false, method, reason);
    if (u) {
      u.failedAttempts = (u.failedAttempts || 0) + 1;
      if (u.failedAttempts >= policy.maxFailedAttempts) {
        u.lockedUntil = nowMs() + policy.lockoutMinutes * 60000;
        u.failedAttempts = 0;
        saveStore();
        recordAudit('login.locked', username,
          '連續失敗達 ' + policy.maxFailedAttempts + ' 次，鎖定 ' +
          policy.lockoutMinutes + ' 分鐘');
        recordHistory(username, false, method, '帳號鎖定');
        return {
          ok: false, code: 'locked-out',
          error: '失敗次數過多，帳號已鎖定 ' + policy.lockoutMinutes + ' 分鐘',
          lockedUntil: u.lockedUntil,
          remainingMs: u.lockedUntil - nowMs()
        };
      }
      saveStore();
    }
    recordAudit('login.failed', username, reason);
    var left = u ? policy.maxFailedAttempts - (u.failedAttempts || 0) : null;
    return {
      ok: false, code: 'bad-credentials', error: reason,
      attemptsLeft: left
    };
  }

  function login(username, password, opts) {
    opts = opts || {};
    var name = lower(username);
    var u = findUserRaw(name);
    if (!u) {
      recordHistory(name, false, 'password', '使用者不存在');
      recordAudit('login.failed', name || '(空白)', '使用者不存在');
      return { ok: false, code: 'not-found', error: '使用者名稱或密碼不正確' };
    }
    if (u.enabled === false) {
      recordHistory(name, false, 'password', '帳號已停用');
      recordAudit('login.failed', name, '帳號已停用');
      return { ok: false, code: 'disabled', error: '此帳號已被停用，請聯絡管理員' };
    }
    var lock = lockoutStatus(name);
    if (lock.locked) {
      recordHistory(name, false, 'password', '帳號鎖定中');
      return {
        ok: false, code: 'locked-out',
        error: '帳號鎖定中，請於 ' + fmtDuration(lock.remainingMs) + ' 後再試',
        lockedUntil: lock.lockedUntil, remainingMs: lock.remainingMs
      };
    }
    if (!verifyPassword(name, password)) {
      return failedLogin(u, name, 'password', '密碼不正確');
    }
    var sess = startSession(u, 'password');
    recordHistory(name, true, 'password', '');
    recordAudit('login.success', name, u.displayName + ' 登入成功');
    emit('os2:login', { username: name, user: publicUser(u), session: clone(sess) });
    if (!opts.silent) notify('歡迎回來，' + u.displayName, '已登入 WhiskyBoss Everything', u.avatar);
    var pwStatus = passwordStatus(name);
    return {
      ok: true, session: clone(sess), user: publicUser(u),
      mustChangePassword: !!u.mustChangePassword,
      passwordExpired: pwStatus.expired,
      passwordStatus: pwStatus
    };
  }

  function loginGuest(opts) {
    opts = opts || {};
    var policy = getPolicy();
    if (!policy.guestEnabled) {
      return { ok: false, code: 'guest-disabled', error: '訪客登入已被管理員停用' };
    }
    var u = findUserRaw('guest');
    if (!u) return { ok: false, code: 'not-found', error: '訪客帳號不存在' };
    if (u.enabled === false) {
      return { ok: false, code: 'disabled', error: '訪客帳號已被停用' };
    }
    var sess = startSession(u, 'guest');
    recordHistory('guest', true, 'guest', '');
    recordAudit('login.guest', 'guest', '訪客登入（唯讀）');
    emit('os2:login', { username: 'guest', user: publicUser(u), session: clone(sess) });
    if (!opts.silent) notify('訪客模式', '你正以唯讀訪客身分瀏覽', '👀');
    return { ok: true, session: clone(sess), user: publicUser(u) };
  }

  function loginWithPin(username, pin, opts) {
    opts = opts || {};
    var name = lower(username);
    var u = findUserRaw(name);
    if (!u) return { ok: false, code: 'not-found', error: '使用者名稱或 PIN 不正確' };
    if (u.enabled === false) {
      return { ok: false, code: 'disabled', error: '此帳號已被停用' };
    }
    var lock = lockoutStatus(name);
    if (lock.locked) {
      return { ok: false, code: 'locked-out',
               error: '帳號鎖定中，請於 ' + fmtDuration(lock.remainingMs) + ' 後再試',
               lockedUntil: lock.lockedUntil, remainingMs: lock.remainingMs };
    }
    if (!u.pinHash) {
      return { ok: false, code: 'no-pin', error: '此使用者尚未設定 PIN' };
    }
    if (!verifyPin(name, pin)) {
      return failedLogin(u, name, 'pin', 'PIN 不正確');
    }
    var sess = startSession(u, 'pin');
    recordHistory(name, true, 'pin', '');
    recordAudit('login.pin', name, u.displayName + ' 以 PIN 登入');
    emit('os2:login', { username: name, user: publicUser(u), session: clone(sess) });
    if (!opts.silent) notify('歡迎回來，' + u.displayName, '已以 PIN 登入', u.avatar);
    return { ok: true, session: clone(sess), user: publicUser(u) };
  }

  function logout(opts) {
    opts = opts || {};
    var sess = rawSession();
    var name = sess ? sess.username : null;
    clearSession();
    setLockState(false, name);
    if (name) {
      recordAudit('logout', name, '登出');
      emit('os2:logout', { username: name });
      if (!opts.silent) notify('已登出', name + ' 已登出 WhiskyBoss Everything', '👋');
    }
    settingSet('username', settingGet('username', 'user'));
    return { ok: true, username: name };
  }

  function passwordStatus(username) {
    var u = findUserRaw(username);
    var policy = getPolicy();
    if (!u) return { exists: false, expired: false };
    if (!u.hash) {
      return { exists: true, hasPassword: false, expired: false,
               ageDays: 0, daysLeft: null, expiryDays: policy.passwordExpiryDays };
    }
    var ageMs = nowMs() - (u.passwordChangedAt || u.createdAt || nowMs());
    var ageDays = Math.floor(ageMs / 86400000);
    if (!policy.passwordExpiryDays) {
      return { exists: true, hasPassword: true, expired: false,
               ageDays: ageDays, daysLeft: null, expiryDays: 0,
               changedAt: u.passwordChangedAt };
    }
    var daysLeft = policy.passwordExpiryDays - ageDays;
    return {
      exists: true, hasPassword: true,
      expired: daysLeft < 0 || !!u.mustChangePassword,
      expiringSoon: daysLeft >= 0 && daysLeft <= 7,
      ageDays: ageDays, daysLeft: daysLeft,
      expiryDays: policy.passwordExpiryDays,
      changedAt: u.passwordChangedAt,
      mustChangePassword: !!u.mustChangePassword
    };
  }

  /* ================================================================== */
  /* PIN                                                                 */
  /* ================================================================== */

  function setPin(username, pin, opts) {
    opts = opts || {};
    var u = findUserRaw(username);
    if (!u) return { ok: false, error: '找不到使用者「' + username + '」' };
    if (u.role === 'guest') return { ok: false, error: '訪客帳號不可設定 PIN' };
    if (u.hash && !opts.skipPasswordCheck) {
      if (!verifyPassword(u.username, opts.password || '')) {
        return { ok: false, error: '密碼不正確，無法設定 PIN', code: 'bad-password' };
      }
    }
    var v = validatePin(pin);
    if (!v.ok) return { ok: false, error: v.error, code: 'bad-pin' };
    if (opts.confirmPin != null && String(opts.confirmPin) !== v.pin) {
      return { ok: false, error: '兩次輸入的 PIN 不一致', code: 'mismatch' };
    }
    var cred = makeCredential(v.pin);
    u.pinSalt = cred.salt; u.pinHash = cred.hash; u.pinIterations = cred.iterations;
    u.updatedAt = nowMs();
    saveStore();
    recordAudit('user.pin', actorName(), '為 ' + u.username + ' 設定 PIN');
    emit('os2:user-updated', { username: u.username });
    return { ok: true, user: publicUser(u) };
  }
  function clearPin(username) {
    var u = findUserRaw(username);
    if (!u) return { ok: false, error: '找不到使用者「' + username + '」' };
    u.pinSalt = ''; u.pinHash = ''; u.pinIterations = 0;
    u.updatedAt = nowMs();
    saveStore();
    recordAudit('user.pin', actorName(), '移除 ' + u.username + ' 的 PIN');
    return { ok: true, user: publicUser(u) };
  }
  function verifyPin(username, pin) {
    var u = findUserRaw(username);
    if (!u || !u.pinHash) return false;
    return verifyCredential(String(pin || ''),
      { salt: u.pinSalt, hash: u.pinHash, iterations: u.pinIterations });
  }
  function hasPin(username) {
    var u = findUserRaw(username);
    return !!u && !!u.pinHash;
  }

  /* ================================================================== */
  /* Lock screen state machine + auto-lock                               */
  /* ================================================================== */

  var lockCache = null;
  var lastActivityAt = nowMs();
  var autoLockTimer = null;

  function loadLockState() {
    if (lockCache) return lockCache;
    var s = sGet(KEYS.lock, null);
    lockCache = isPlainObject(s)
      ? s : { locked: false, lockedAt: 0, username: null, reason: '' };
    return lockCache;
  }
  function setLockState(locked, username, reason) {
    lockCache = {
      locked: !!locked,
      lockedAt: locked ? nowMs() : 0,
      username: username || (loadLockState().username || null),
      reason: reason || ''
    };
    sSet(KEYS.lock, lockCache);
    return clone(lockCache);
  }
  function isLocked() { return !!loadLockState().locked; }
  function lockInfo() {
    var s = loadLockState();
    var policy = getPolicy();
    return {
      locked: !!s.locked, lockedAt: s.lockedAt, username: s.username,
      reason: s.reason || '', autoLockMinutes: policy.autoLockMinutes,
      lastActivityAt: lastActivityAt,
      idleMs: nowMs() - lastActivityAt
    };
  }
  function lock(reason) {
    var cur = currentUser();
    if (!cur) return { ok: false, error: '尚未登入，無需鎖定' };
    if (isLocked()) return { ok: true, alreadyLocked: true, info: lockInfo() };
    setLockState(true, cur.username, reason || 'manual');
    recordAudit('lock', cur.username, '鎖定畫面' + (reason ? '（' + reason + '）' : ''));
    emit('os2:lock', { username: cur.username, reason: reason || 'manual' });
    return { ok: true, info: lockInfo() };
  }
  // Unlock with the current user's password or PIN (auto-detected, or
  // forced via opts.method = 'password' | 'pin').
  function unlock(secret, opts) {
    opts = opts || {};
    var state = loadLockState();
    var sess = rawSession();
    var name = (sess && sess.username) || state.username;
    if (!name) return { ok: false, error: '沒有可解鎖的工作階段，請重新登入' };
    var u = findUserRaw(name);
    if (!u) return { ok: false, error: '使用者不存在，請重新登入' };
    var lockSt = lockoutStatus(name);
    if (lockSt.locked) {
      return { ok: false, code: 'locked-out',
               error: '帳號鎖定中，請於 ' + fmtDuration(lockSt.remainingMs) + ' 後再試',
               remainingMs: lockSt.remainingMs };
    }
    var value = String(secret == null ? '' : secret);
    var ok = false;
    var method = opts.method || 'auto';
    if (method === 'pin') ok = verifyPin(name, value);
    else if (method === 'password') ok = verifyPassword(name, value);
    else ok = verifyPassword(name, value) || verifyPin(name, value);
    if (!ok) {
      var r = failedLogin(u, name, 'unlock', '解鎖密碼/PIN 不正確');
      recordAudit('unlock.failed', name, '解鎖失敗');
      return { ok: false, code: r.code, error: r.error,
               attemptsLeft: r.attemptsLeft, remainingMs: r.remainingMs };
    }
    u.failedAttempts = 0;
    u.lockedUntil = 0;
    saveStore();
    setLockState(false, name);
    noteActivity();
    recordAudit('unlock', name, '解除鎖定');
    emit('os2:unlock', { username: name });
    return { ok: true, user: publicUser(u) };
  }
  function noteActivity() {
    lastActivityAt = nowMs();
    scheduleAutoLock();
  }
  function scheduleAutoLock() {
    if (autoLockTimer) { clearTimeout(autoLockTimer); autoLockTimer = null; }
    var minutes = getPolicy().autoLockMinutes;
    if (!minutes || typeof setTimeout === 'undefined') return;
    if (!rawSession() || isLocked()) return;
    autoLockTimer = setTimeout(function () {
      autoLockTimer = null;
      checkAutoLock();
    }, minutes * 60000);
    if (autoLockTimer && autoLockTimer.unref) autoLockTimer.unref();
  }
  function checkAutoLock() {
    var minutes = getPolicy().autoLockMinutes;
    if (!minutes || isLocked() || !currentUser()) return false;
    if (nowMs() - lastActivityAt >= minutes * 60000) {
      lock('auto');
      return true;
    }
    scheduleAutoLock();
    return false;
  }
  function setAutoLock(minutes) {
    return setPolicy({ autoLockMinutes: minutes });
  }

  /* ================================================================== */
  /* Groups                                                              */
  /* ================================================================== */

  function findGroup(name) {
    var n = lower(name);
    var groups = loadStore().groups;
    for (var i = 0; i < groups.length; i++) {
      if (groups[i].name === n) return groups[i];
    }
    return null;
  }
  function publicGroup(g) {
    return {
      id: g.id, name: g.name, label: g.label || g.name,
      desc: g.desc || '', system: !!g.system,
      members: g.members.slice(), memberCount: g.members.length,
      createdAt: g.createdAt
    };
  }
  function listGroups() {
    return loadStore().groups.map(publicGroup).sort(function (a, b) {
      if (a.system !== b.system) return a.system ? -1 : 1;
      return a.name < b.name ? -1 : 1;
    });
  }
  function getGroup(name) {
    var g = findGroup(name);
    return g ? publicGroup(g) : null;
  }
  function groupsOf(username) {
    var name = lower(username);
    return loadStore().groups
      .filter(function (g) { return g.members.indexOf(name) >= 0; })
      .map(function (g) { return g.name; });
  }
  function membersOf(groupName) {
    var g = findGroup(groupName);
    return g ? g.members.slice() : [];
  }
  function isInGroup(username, groupName) {
    var g = findGroup(groupName);
    return !!g && g.members.indexOf(lower(username)) >= 0;
  }
  function validateGroupName(name) {
    var n = lower(name);
    if (!n) return { ok: false, error: '群組名稱不可空白' };
    if (!GROUPNAME_RE.test(n)) {
      return { ok: false, error: '群組名稱須以小寫英文字母開頭，只能含小寫字母、數字、_ 與 -' };
    }
    return { ok: true, name: n };
  }
  function createGroup(spec) {
    spec = spec || {};
    var v = validateGroupName(spec.name);
    if (!v.ok) return { ok: false, error: v.error };
    if (findGroup(v.name)) return { ok: false, error: '群組「' + v.name + '」已存在' };
    var members = [];
    if (Array.isArray(spec.members)) {
      spec.members.forEach(function (m) {
        var name = lower(m);
        if (findUserRaw(name) && members.indexOf(name) < 0) members.push(name);
      });
    }
    var g = {
      id: makeId('g'), name: v.name,
      label: trim(spec.label) || v.name,
      desc: trim(spec.desc).slice(0, 200),
      members: members, system: false, createdAt: nowMs()
    };
    loadStore().groups.push(g);
    saveStore();
    recordAudit('group.create', actorName(), '建立群組 ' + g.name);
    emit('os2:group-changed', { group: g.name });
    return { ok: true, group: publicGroup(g) };
  }
  function deleteGroup(name) {
    var g = findGroup(name);
    if (!g) return { ok: false, error: '找不到群組「' + name + '」' };
    if (g.system || SYSTEM_GROUPS.indexOf(g.name) >= 0) {
      return { ok: false, error: '系統群組不可刪除', code: 'system-group' };
    }
    var store = loadStore();
    store.groups = store.groups.filter(function (x) { return x.id !== g.id; });
    Object.keys(store.acls).forEach(function (path) {
      var acl = store.acls[path];
      if (acl.groupPerms) delete acl.groupPerms[g.name];
      if (acl.group === g.name) acl.group = 'users';
    });
    saveStore();
    recordAudit('group.delete', actorName(), '刪除群組 ' + g.name);
    emit('os2:group-changed', { group: g.name });
    return { ok: true, name: g.name };
  }
  function addToGroupInternal(groupName, username) {
    var g = findGroup(groupName);
    if (!g) return false;
    var name = lower(username);
    if (g.members.indexOf(name) >= 0) return false;
    g.members.push(name);
    g.members.sort();
    return true;
  }
  function addToGroup(groupName, username) {
    var g = findGroup(groupName);
    if (!g) return { ok: false, error: '找不到群組「' + groupName + '」' };
    var u = findUserRaw(username);
    if (!u) return { ok: false, error: '找不到使用者「' + username + '」' };
    if (!addToGroupInternal(g.name, u.username)) {
      return { ok: false, error: u.username + ' 已在群組 ' + g.name + ' 中' };
    }
    saveStore();
    recordAudit('group.add', actorName(), u.username + ' 加入群組 ' + g.name);
    emit('os2:group-changed', { group: g.name, username: u.username });
    return { ok: true, group: publicGroup(g) };
  }
  function removeFromGroup(groupName, username) {
    var g = findGroup(groupName);
    if (!g) return { ok: false, error: '找不到群組「' + groupName + '」' };
    var name = lower(username);
    if (g.members.indexOf(name) < 0) {
      return { ok: false, error: name + ' 不在群組 ' + g.name + ' 中' };
    }
    var u = findUserRaw(name);
    // Keep role/system-group membership coherent for the seeded accounts.
    if (g.name === 'admins' && u && u.role === 'admin' &&
        g.members.length <= 1) {
      return { ok: false, error: '不可移除 admins 群組的最後一位管理員' };
    }
    g.members = g.members.filter(function (m) { return m !== name; });
    saveStore();
    recordAudit('group.remove', actorName(), name + ' 移出群組 ' + g.name);
    emit('os2:group-changed', { group: g.name, username: name });
    return { ok: true, group: publicGroup(g) };
  }
  function setGroupMembers(groupName, members) {
    var g = findGroup(groupName);
    if (!g) return { ok: false, error: '找不到群組「' + groupName + '」' };
    var clean = [];
    (members || []).forEach(function (m) {
      var name = lower(m);
      if (findUserRaw(name) && clean.indexOf(name) < 0) clean.push(name);
    });
    clean.sort();
    g.members = clean;
    saveStore();
    recordAudit('group.add', actorName(),
      '設定群組 ' + g.name + ' 成員：' + (clean.join(', ') || '（無）'));
    emit('os2:group-changed', { group: g.name });
    return { ok: true, group: publicGroup(g) };
  }

  /* ================================================================== */
  /* Permissions: parsing, chmod conversions                             */
  /* ================================================================== */

  // Normalise any perm representation to a canonical 'rwxa' subset string
  // in r,w,x,a order. Accepts 'rwx', 'r-x', 'rw-', 7, '7', bitmask numbers
  // with the admin bit (8), or arrays like ['read','write'].
  function parsePerms(input) {
    var bits = 0;
    if (input == null) return '';
    if (Array.isArray(input)) {
      input.forEach(function (a) { if (PERM[a]) bits |= PERM[a]; });
    } else if (typeof input === 'number') {
      bits = input & 15;
    } else {
      var s = String(input).trim().toLowerCase();
      if (/^[0-7]$/.test(s)) {
        bits = parseInt(s, 8);
      } else {
        for (var i = 0; i < s.length; i++) {
          var ch = s[i];
          if (ch === 'r') bits |= PERM.read;
          else if (ch === 'w') bits |= PERM.write;
          else if (ch === 'x') bits |= PERM.execute;
          else if (ch === 'a') bits |= PERM.admin;
          else if (ch === '-' || ch === ' ' || ch === ',') { /* separator */ }
          else return null; // invalid character
        }
      }
    }
    return bitsToPerms(bits);
  }
  function bitsToPerms(bits) {
    var s = '';
    if (bits & PERM.read) s += 'r';
    if (bits & PERM.write) s += 'w';
    if (bits & PERM.execute) s += 'x';
    if (bits & PERM.admin) s += 'a';
    return s;
  }
  function permsToBits(perms) {
    var p = parsePerms(perms);
    if (p === null) return 0;
    var bits = 0;
    if (p.indexOf('r') >= 0) bits |= PERM.read;
    if (p.indexOf('w') >= 0) bits |= PERM.write;
    if (p.indexOf('x') >= 0) bits |= PERM.execute;
    if (p.indexOf('a') >= 0) bits |= PERM.admin;
    return bits;
  }
  function hasPerm(perms, action) {
    return (permsToBits(perms) & (PERM[action] || 0)) !== 0;
  }
  function formatPerms(perms) {
    var p = parsePerms(perms) || '';
    return (p.indexOf('r') >= 0 ? 'r' : '-') +
           (p.indexOf('w') >= 0 ? 'w' : '-') +
           (p.indexOf('x') >= 0 ? 'x' : '-') +
           (p.indexOf('a') >= 0 ? 'a' : '-');
  }
  function permsLabel(perms) {
    var p = parsePerms(perms) || '';
    var parts = [];
    PERM_ACTIONS.forEach(function (a) {
      if (p.indexOf(PERM_CHAR[a]) >= 0) parts.push(PERM_LABEL[a]);
    });
    return parts.length ? parts.join('、') : '無權限';
  }

  // chmod conversions between octal modes and 9-char symbolic strings.
  function numericToSymbolic(mode) {
    var n;
    if (typeof mode === 'string') {
      if (!/^[0-7]{3,4}$/.test(mode.trim())) return null;
      n = parseInt(mode.trim(), 8);
    } else if (typeof mode === 'number' && isFinite(mode)) {
      n = Math.floor(mode);
      if (n < 0 || n > 0o7777) return null;
    } else return null;
    var out = '';
    var shifts = [6, 3, 0];
    for (var i = 0; i < 3; i++) {
      var triplet = (n >> shifts[i]) & 7;
      out += (triplet & 4) ? 'r' : '-';
      out += (triplet & 2) ? 'w' : '-';
      out += (triplet & 1) ? 'x' : '-';
    }
    return out;
  }
  function symbolicToNumeric(symbolic) {
    var s = String(symbolic || '').trim();
    if (s.length === 10) s = s.slice(1); // tolerate leading file-type char
    if (!/^[r-][w-][x-][r-][w-][x-][r-][w-][x-]$/.test(s)) return null;
    var value = 0;
    for (var i = 0; i < 3; i++) {
      var triplet = 0;
      if (s[i * 3] === 'r') triplet |= 4;
      if (s[i * 3 + 1] === 'w') triplet |= 2;
      if (s[i * 3 + 2] === 'x') triplet |= 1;
      value = (value << 3) | triplet;
    }
    return value;
  }
  function modeToOctalString(mode) {
    var n = typeof mode === 'string' && /^[rwx-]{9,10}$/.test(mode.trim())
      ? symbolicToNumeric(mode)
      : (typeof mode === 'string' && /^[0-7]{3,4}$/.test(mode.trim())
          ? parseInt(mode.trim(), 8) : mode);
    if (typeof n !== 'number' || !isFinite(n)) return null;
    var s = Math.floor(n).toString(8);
    while (s.length < 3) s = '0' + s;
    return s;
  }
  function normalizeMode(mode, fallback) {
    if (mode == null) return fallback || 'rwxr-x---';
    var s = String(mode).trim();
    if (/^[0-7]{3,4}$/.test(s)) return numericToSymbolic(s);
    if (/^[rwx-]{9,10}$/.test(s)) {
      var sym = s.length === 10 ? s.slice(1) : s;
      return symbolicToNumeric(sym) === null ? null : sym;
    }
    return null;
  }
  function modeTriplet(mode, who) {
    var m = normalizeMode(mode);
    if (!m) return '';
    var start = who === 'owner' ? 0 : (who === 'group' ? 3 : 6);
    return parsePerms(m.slice(start, start + 3)) || '';
  }

  /* ================================================================== */
  /* ACL store & resolution                                              */
  /* ================================================================== */

  function normalizePath(path) {
    var p = String(path == null ? '' : path).trim();
    if (!p) return '/';
    if (p[0] !== '/') p = '/home/user/' + p;
    p = p.replace(/\/{2,}/g, '/');
    // Resolve '.' and '..' segments textually.
    var parts = [];
    p.split('/').forEach(function (seg) {
      if (!seg || seg === '.') return;
      if (seg === '..') parts.pop();
      else parts.push(seg);
    });
    return '/' + parts.join('/');
  }
  function parentPath(path) {
    var p = normalizePath(path);
    if (p === '/') return '/';
    var i = p.lastIndexOf('/');
    return i <= 0 ? '/' : p.slice(0, i);
  }
  function isUnderPath(path, ancestor) {
    var p = normalizePath(path);
    var a = normalizePath(ancestor);
    return p === a || p.indexOf(a === '/' ? '/' : a + '/') === 0;
  }

  function listAcls() {
    var acls = loadStore().acls;
    return Object.keys(acls).sort().map(function (path) {
      return clone(acls[path]);
    });
  }
  // Exact entry, or the nearest ancestor entry (inheritance).
  function findAcl(path) {
    var acls = loadStore().acls;
    var p = normalizePath(path);
    var cur = p;
    while (true) {
      if (has(acls, cur)) {
        return { acl: clone(acls[cur]), aclPath: cur, inherited: cur !== p };
      }
      if (cur === '/') return null;
      cur = parentPath(cur);
    }
  }
  function getAcl(path) {
    var found = findAcl(path);
    return found ? found.acl : null;
  }
  function getAclExact(path) {
    var acls = loadStore().acls;
    var p = normalizePath(path);
    return has(acls, p) ? clone(acls[p]) : null;
  }

  function actorCanManageAcl(actor, acl) {
    if (!actor) return true; // headless setup / system call
    var u = resolveUser(actor);
    if (!u) return false;
    if (u.role === 'admin') return true;
    return !!acl && acl.owner === u.username;
  }

  function setAcl(path, patch, actor) {
    var p = normalizePath(path);
    patch = patch || {};
    var store = loadStore();
    var existing = store.acls[p] || null;
    if (actor && !actorCanManageAcl(actor, existing || { owner: patch.owner })) {
      return { ok: false, error: '只有管理員或檔案擁有者可修改 ACL', code: 'forbidden' };
    }
    var acl = existing ? clone(existing) : {
      path: p, owner: 'user', group: 'users', mode: 'rwxr-x---',
      perms: {}, groupPerms: {}
    };
    acl.path = p;
    if (has(patch, 'owner')) {
      if (!findUserRaw(patch.owner)) {
        return { ok: false, error: '擁有者「' + patch.owner + '」不存在' };
      }
      acl.owner = lower(patch.owner);
    }
    if (has(patch, 'group')) {
      if (!findGroup(patch.group)) {
        return { ok: false, error: '群組「' + patch.group + '」不存在' };
      }
      acl.group = lower(patch.group);
    }
    if (has(patch, 'mode')) {
      var mode = normalizeMode(patch.mode);
      if (!mode) return { ok: false, error: 'mode 格式不正確（需 755 或 rwxr-xr-x）' };
      acl.mode = mode;
    }
    if (has(patch, 'perms')) {
      if (!isPlainObject(patch.perms)) return { ok: false, error: 'perms 格式不正確' };
      var cleanPerms = {};
      for (var user in patch.perms) {
        if (!has(patch.perms, user)) continue;
        var parsed = parsePerms(patch.perms[user]);
        if (parsed === null) {
          return { ok: false, error: '使用者 ' + user + ' 的權限字串不正確' };
        }
        if (parsed) cleanPerms[lower(user)] = parsed;
      }
      acl.perms = cleanPerms;
    }
    if (has(patch, 'groupPerms')) {
      if (!isPlainObject(patch.groupPerms)) {
        return { ok: false, error: 'groupPerms 格式不正確' };
      }
      var cleanGroup = {};
      for (var grp in patch.groupPerms) {
        if (!has(patch.groupPerms, grp)) continue;
        var gp = parsePerms(patch.groupPerms[grp]);
        if (gp === null) {
          return { ok: false, error: '群組 ' + grp + ' 的權限字串不正確' };
        }
        if (gp) cleanGroup[lower(grp)] = gp;
      }
      acl.groupPerms = cleanGroup;
    }
    acl.updatedAt = nowMs();
    acl.updatedBy = actor ? lower(actor.username || actor) : actorName();
    store.acls[p] = acl;
    saveStore();
    recordAudit('acl.set', acl.updatedBy,
      p + ' owner=' + acl.owner + ' group=' + acl.group + ' mode=' + acl.mode);
    emit('os2:acl-changed', { path: p, acl: clone(acl) });
    return { ok: true, acl: clone(acl) };
  }
  function removeAcl(path, actor) {
    var p = normalizePath(path);
    var store = loadStore();
    if (!has(store.acls, p)) return { ok: false, error: '此路徑沒有 ACL 設定' };
    if (actor && !actorCanManageAcl(actor, store.acls[p])) {
      return { ok: false, error: '只有管理員或檔案擁有者可移除 ACL', code: 'forbidden' };
    }
    delete store.acls[p];
    saveStore();
    recordAudit('acl.remove', actor ? lower(actor.username || actor) : actorName(),
      '移除 ' + p + ' 的 ACL');
    emit('os2:acl-changed', { path: p, acl: null });
    return { ok: true, path: p };
  }
  function chmod(path, mode, actor) {
    var p = normalizePath(path);
    var normalized = normalizeMode(mode);
    if (!normalized) {
      return { ok: false, error: 'mode 格式不正確（需 755 或 rwxr-xr-x）' };
    }
    var existing = getAclExact(p) || getAcl(p);
    var base = existing || { owner: 'user', group: 'users', perms: {}, groupPerms: {} };
    var r = setAcl(p, {
      owner: base.owner, group: base.group, mode: normalized,
      perms: base.perms || {}, groupPerms: base.groupPerms || {}
    }, actor);
    if (!r.ok) return r;
    recordAudit('acl.chmod', actor ? lower(actor.username || actor) : actorName(),
      'chmod ' + modeToOctalString(normalized) + ' ' + p + ' (' + normalized + ')');
    return { ok: true, acl: r.acl, mode: normalized,
             octal: modeToOctalString(normalized) };
  }
  function chown(path, owner, group, actor) {
    var p = normalizePath(path);
    if (actor) {
      var a = resolveUser(actor);
      if (!a || a.role !== 'admin') {
        return { ok: false, error: '只有管理員可變更擁有者', code: 'forbidden' };
      }
    }
    var existing = getAclExact(p) || getAcl(p);
    var base = existing || { mode: 'rwxr-x---', perms: {}, groupPerms: {} };
    var patch = { mode: base.mode, perms: base.perms || {},
                  groupPerms: base.groupPerms || {} };
    if (owner) patch.owner = owner;
    if (group) patch.group = group;
    if (!patch.owner && !patch.group) {
      return { ok: false, error: '請指定新的擁有者或群組' };
    }
    if (!patch.owner) patch.owner = base.owner || 'user';
    if (!patch.group) patch.group = base.group || 'users';
    var r = setAcl(p, patch, actor);
    if (!r.ok) return r;
    recordAudit('acl.chown', actor ? lower(actor.username || actor) : actorName(),
      'chown ' + r.acl.owner + ':' + r.acl.group + ' ' + p);
    return { ok: true, acl: r.acl };
  }
  // Grant / revoke a single user's explicit perms on a path.
  function grantPerm(path, username, perms, actor) {
    var existing = getAclExact(path) || getAcl(path) ||
      { owner: 'user', group: 'users', mode: 'rwxr-x---', perms: {}, groupPerms: {} };
    var next = clone(existing.perms || {});
    var parsed = parsePerms(perms);
    if (parsed === null) return { ok: false, error: '權限字串不正確' };
    if (parsed) next[lower(username)] = parsed;
    else delete next[lower(username)];
    return setAcl(path, {
      owner: existing.owner, group: existing.group, mode: existing.mode,
      perms: next, groupPerms: existing.groupPerms || {}
    }, actor);
  }
  function grantGroupPerm(path, groupName, perms, actor) {
    var existing = getAclExact(path) || getAcl(path) ||
      { owner: 'user', group: 'users', mode: 'rwxr-x---', perms: {}, groupPerms: {} };
    var next = clone(existing.groupPerms || {});
    var parsed = parsePerms(perms);
    if (parsed === null) return { ok: false, error: '權限字串不正確' };
    if (parsed) next[lower(groupName)] = parsed;
    else delete next[lower(groupName)];
    return setAcl(path, {
      owner: existing.owner, group: existing.group, mode: existing.mode,
      perms: existing.perms || {}, groupPerms: next
    }, actor);
  }

  /* ------------------------------------------------------------------ */
  /* can() resolution                                                    */
  /* Order: disabled -> admin override -> guest hard restrictions ->     */
  /* explicit per-user entry -> owner bits -> group (primary group bits  */
  /* or groupPerms, most permissive) -> other bits -> role default when  */
  /* no ACL covers the path.                                             */
  /* ------------------------------------------------------------------ */
  function explain(userOrName, path, action) {
    var p = normalizePath(path);
    var act = PERM[action] ? action : 'read';
    var u = userOrName ? resolveUser(userOrName) : resolveUser(currentUser());
    if (!u) {
      return { allowed: false, user: null, path: p, action: act,
               reason: '尚未登入', source: 'anonymous', perms: '' };
    }
    var base = { user: u.username, role: u.role, path: p, action: act };
    if (u.enabled === false) {
      base.allowed = false; base.source = 'disabled'; base.perms = '';
      base.reason = '帳號已被停用';
      return base;
    }
    if (u.role === 'admin') {
      base.allowed = true; base.source = 'admin-override'; base.perms = 'rwxa';
      base.reason = '管理員擁有全部權限';
      var foundAdmin = findAcl(p);
      base.aclPath = foundAdmin ? foundAdmin.aclPath : null;
      return base;
    }
    // Guest hard restrictions apply no matter what the ACL says:
    // never write/admin, and read/execute only under /home/user.
    if (u.role === 'guest') {
      if (act === 'write' || act === 'admin') {
        base.allowed = false; base.source = 'guest-restriction'; base.perms = 'r';
        base.reason = '訪客為唯讀，不可' + PERM_LABEL[act];
        return base;
      }
      if (!isUnderPath(p, '/home/user')) {
        base.allowed = false; base.source = 'guest-restriction'; base.perms = '';
        base.reason = '訪客只能存取 /home/user 底下的公開區域';
        return base;
      }
    }
    var found = findAcl(p);
    if (!found) {
      var defaults = ROLE_DEFAULT_PERMS[u.role] || '';
      base.perms = defaults;
      base.source = 'role-default';
      base.aclPath = null;
      base.allowed = hasPerm(defaults, act);
      base.reason = base.allowed
        ? '無 ACL 設定，依' + ROLES[u.role].label + '預設權限允許'
        : '無 ACL 設定，' + ROLES[u.role].label + '預設權限不含' + PERM_LABEL[act];
      return base;
    }
    var acl = found.acl;
    base.aclPath = found.aclPath;
    base.inherited = found.inherited;
    base.owner = acl.owner;
    base.group = acl.group;
    base.mode = acl.mode;
    var effective = null;
    var source = null;
    if (acl.perms && has(acl.perms, u.username)) {
      effective = parsePerms(acl.perms[u.username]) || '';
      source = 'explicit-user';
    } else if (acl.owner === u.username) {
      effective = modeTriplet(acl.mode, 'owner');
      source = 'owner';
    } else {
      var myGroups = groupsOf(u.username);
      var groupPerms = null;
      if (acl.groupPerms) {
        myGroups.forEach(function (g) {
          if (has(acl.groupPerms, g)) {
            var gp = parsePerms(acl.groupPerms[g]) || '';
            groupPerms = groupPerms === null
              ? gp : bitsToPerms(permsToBits(groupPerms) | permsToBits(gp));
          }
        });
      }
      if (myGroups.indexOf(acl.group) >= 0) {
        var primary = modeTriplet(acl.mode, 'group');
        groupPerms = groupPerms === null
          ? primary : bitsToPerms(permsToBits(groupPerms) | permsToBits(primary));
      }
      if (groupPerms !== null) {
        effective = groupPerms;
        source = 'group';
      } else {
        effective = modeTriplet(acl.mode, 'other');
        source = 'other';
      }
    }
    // The 'a' (admin) bit is never granted by mode triplets; only an
    // explicit per-user entry can carry it for non-admins.
    base.perms = effective;
    base.source = source;
    base.allowed = hasPerm(effective, act);
    var sourceLabel = {
      'explicit-user': 'ACL 個人設定', 'owner': '擁有者權限',
      'group': '群組權限', 'other': '其他人權限'
    }[source] || source;
    base.reason = base.allowed
      ? '依' + sourceLabel + '（' + formatPerms(effective) + '）允許' + PERM_LABEL[act]
      : '依' + sourceLabel + '（' + formatPerms(effective) + '）不含' + PERM_LABEL[act] + '權限';
    if (found.inherited) base.reason += '；繼承自 ' + found.aclPath;
    return base;
  }
  function can(userOrName, path, action) {
    return explain(userOrName, path, action).allowed;
  }
  function effectivePerms(userOrName, path) {
    return explain(userOrName, path, 'read').perms;
  }
  // Helper other os2 apps call before touching a path.
  function guardPath(path, action, userOrName) {
    var info = explain(userOrName || null, path, action || 'read');
    return {
      ok: info.allowed,
      allowed: info.allowed,
      reason: info.reason,
      user: info.user, path: info.path, action: info.action,
      perms: info.perms, source: info.source, aclPath: info.aclPath || null
    };
  }
  function requirePerm(path, action, userOrName) {
    var g = guardPath(path, action, userOrName);
    if (!g.ok) {
      var err = new Error('權限不足：' + g.reason);
      err.code = 'EACCES';
      err.guard = g;
      throw err;
    }
    return g;
  }

  /* ================================================================== */
  /* Stats, export / import                                              */
  /* ================================================================== */

  function userStats() {
    var users = loadStore().users;
    var byRole = { admin: 0, user: 0, guest: 0 };
    var enabled = 0, lockedOut = 0, withPin = 0, totalLogins = 0;
    users.forEach(function (u) {
      if (has(byRole, u.role)) byRole[u.role]++;
      if (u.enabled !== false) enabled++;
      if ((u.lockedUntil || 0) > nowMs()) lockedOut++;
      if (u.pinHash) withPin++;
      totalLogins += u.loginCount || 0;
    });
    var hst = loadHistory();
    var failed = hst.filter(function (e) { return !e.success; }).length;
    return {
      totalUsers: users.length, byRole: byRole, enabled: enabled,
      disabled: users.length - enabled, lockedOut: lockedOut,
      withPin: withPin, totalLogins: totalLogins,
      groups: loadStore().groups.length,
      acls: Object.keys(loadStore().acls).length,
      auditEntries: loadAudit().length,
      historyEntries: hst.length, failedLogins: failed,
      currentUser: currentUser() ? currentUser().username : null,
      locked: isLocked()
    };
  }
  // Export without credential material by default; hashes only on request
  // (and the UI warns that the file then contains password hashes).
  function exportUsers(opts) {
    opts = opts || {};
    var store = loadStore();
    var data = {
      app: 'kavalan-everything/os2-users', version: 1,
      exportedAt: new Date(nowMs()).toISOString(),
      includesHashes: !!opts.includeHashes,
      users: store.users.map(function (u) {
        var row = publicUser(u);
        if (opts.includeHashes) {
          row.salt = u.salt; row.hash = u.hash; row.iterations = u.iterations;
          row.pinSalt = u.pinSalt; row.pinHash = u.pinHash;
          row.pinIterations = u.pinIterations;
        }
        return row;
      }),
      groups: listGroups(),
      acls: listAcls(),
      policy: getPolicy()
    };
    return JSON.stringify(data, null, 2);
  }
  function importUsers(json, opts) {
    opts = opts || {};
    var data;
    try { data = typeof json === 'string' ? JSON.parse(json) : json; }
    catch (e) { return { ok: false, error: 'JSON 解析失敗' }; }
    if (!isPlainObject(data) || !Array.isArray(data.users)) {
      return { ok: false, error: '匯入格式不正確（缺少 users 陣列）' };
    }
    var created = 0, skipped = 0, errors = [];
    data.users.forEach(function (row) {
      if (!row || !row.username || findUserRaw(row.username)) { skipped++; return; }
      var r = createUser({
        username: row.username, displayName: row.displayName,
        role: row.role, avatar: row.avatar, color: row.color,
        // Without exported hashes there is no credential to restore, so
        // non-guest accounts get a random temporary password and must
        // change it on first login (admin resets it via 帳號管理).
        password: row.role === 'guest' && !row.hash
          ? '' : 'imported-' + randomHex(6),
        mustChangePassword: !row.hash && row.role !== 'guest',
        note: row.note
      });
      if (!r.ok) { errors.push(row.username + '：' + r.error); skipped++; return; }
      if (row.hash && row.salt) {
        var u = findUserRaw(row.username);
        u.salt = row.salt; u.hash = row.hash;
        u.iterations = row.iterations || DEFAULT_ITERATIONS;
        u.pinSalt = row.pinSalt || ''; u.pinHash = row.pinHash || '';
        u.pinIterations = row.pinIterations || 0;
        saveStore();
      }
      created++;
    });
    if (Array.isArray(data.groups)) {
      data.groups.forEach(function (g) {
        if (g && g.name && !findGroup(g.name)) {
          createGroup({ name: g.name, label: g.label, desc: g.desc,
                        members: g.members });
        }
      });
    }
    if (Array.isArray(data.acls) && opts.importAcls) {
      data.acls.forEach(function (acl) {
        if (acl && acl.path) setAcl(acl.path, acl);
      });
    }
    recordAudit('user.create', actorName(),
      '匯入使用者：新增 ' + created + '、略過 ' + skipped);
    return { ok: true, created: created, skipped: skipped, errors: errors };
  }

  /* ================================================================== */
  /* Public API                                                          */
  /* ================================================================== */

  KOS.os2.users = {
    // crypto
    sha256: sha256Hex,
    sha256Bytes: sha256Bytes,
    utf8Bytes: utf8Bytes,
    hashPassword: hashPassword,
    // constants
    ROLES: ROLES, ROLE_IDS: ROLE_IDS, PERM: PERM,
    PERM_ACTIONS: PERM_ACTIONS, PERM_LABEL: PERM_LABEL,
    AVATARS: AVATARS, COLORS: COLORS, KEYS: KEYS,
    DEFAULT_POLICY: clone(DEFAULT_POLICY),
    // policy
    getPolicy: getPolicy, setPolicy: setPolicy,
    // validation
    validateUsername: validateUsername,
    validatePassword: validatePassword,
    passwordStrength: passwordStrength,
    validatePin: validatePin,
    // CRUD
    listUsers: listUsers, getUser: getUser,
    createUser: createUser, updateUser: updateUser,
    renameUser: renameUser, deleteUser: deleteUser,
    setRole: setRole, setEnabled: setEnabled,
    setPassword: setPassword, resetPassword: resetPassword,
    verifyPassword: verifyPassword, unlockAccount: unlockAccount,
    countAdmins: countAdmins, passwordStatus: passwordStatus,
    // auth / session
    login: login, loginGuest: loginGuest, loginWithPin: loginWithPin,
    logout: logout, currentUser: currentUser,
    currentSession: currentSession, isLoggedIn: isLoggedIn,
    isAdmin: isAdmin, touchSession: touchSession,
    lockoutStatus: lockoutStatus,
    // PIN & lock screen
    setPin: setPin, clearPin: clearPin, verifyPin: verifyPin, hasPin: hasPin,
    lock: lock, unlock: unlock, isLocked: isLocked, lockInfo: lockInfo,
    noteActivity: noteActivity, checkAutoLock: checkAutoLock,
    setAutoLock: setAutoLock,
    // groups
    listGroups: listGroups, getGroup: getGroup, createGroup: createGroup,
    deleteGroup: deleteGroup, addToGroup: addToGroup,
    removeFromGroup: removeFromGroup, setGroupMembers: setGroupMembers,
    groupsOf: groupsOf, membersOf: membersOf, isInGroup: isInGroup,
    // permissions / ACL
    parsePerms: parsePerms, permsToBits: permsToBits, bitsToPerms: bitsToPerms,
    hasPerm: hasPerm, formatPerms: formatPerms, permsLabel: permsLabel,
    numericToSymbolic: numericToSymbolic, symbolicToNumeric: symbolicToNumeric,
    modeToOctalString: modeToOctalString, normalizeMode: normalizeMode,
    normalizePath: normalizePath, parentPath: parentPath,
    isUnderPath: isUnderPath,
    listAcls: listAcls, getAcl: getAcl, getAclExact: getAclExact,
    findAcl: findAcl, setAcl: setAcl, removeAcl: removeAcl,
    chmod: chmod, chown: chown,
    grantPerm: grantPerm, grantGroupPerm: grantGroupPerm,
    can: can, explain: explain, effectivePerms: effectivePerms,
    guardPath: guardPath, requirePerm: requirePerm,
    // audit & history
    recordAudit: recordAudit, queryAudit: queryAudit,
    auditStats: auditStats, exportAuditText: exportAuditText,
    clearAudit: clearAudit, AUDIT_LABELS: AUDIT_LABELS,
    listLoginHistory: listLoginHistory,
    clearLoginHistory: clearLoginHistory,
    lastSuccessfulLogin: lastSuccessfulLogin,
    // misc
    userStats: userStats, exportUsers: exportUsers, importUsers: importUsers,
    reload: reload, resetAll: resetAll, _setClock: setClock,
    fmtDateTime: fmtDateTime, fmtDuration: fmtDuration, timeAgo: timeAgo
  };

  // Warm the store so seeds exist even before any app opens.
  try { loadStore(); } catch (e) { /* storage unavailable; lazy retry */ }

  /* ================================================================== */
  /* Apps (browser only)                                                 */
  /* ================================================================== */

  if (typeof document==='undefined' || !KOS.registerApp) return;

  var U = KOS.os2.users;

  function h(tag, style, text, parent) {
    var el = document.createElement(tag);
    if (style) el.setAttribute('style', style);
    if (text != null) el.textContent = text;
    if (parent) parent.appendChild(el);
    return el;
  }
  var BTN = 'padding:5px 11px;border:1px solid rgba(128,128,128,.45);' +
    'border-radius:7px;background:rgba(128,128,128,.13);color:inherit;' +
    'cursor:pointer;font-size:13px;line-height:1.25;white-space:nowrap;';
  var BTN_PRIMARY = BTN + 'background:#4f8cff;border-color:#4f8cff;color:#fff;font-weight:600;';
  var BTN_DANGER = BTN + 'background:rgba(224,49,49,.14);border-color:rgba(224,49,49,.55);color:#e03131;';
  var INPUT = 'padding:6px 9px;border:1px solid rgba(128,128,128,.45);' +
    'border-radius:7px;background:rgba(128,128,128,.08);color:inherit;' +
    'font-size:13px;box-sizing:border-box;';
  var CARD = 'border:1px solid rgba(128,128,128,.32);border-radius:10px;' +
    'padding:12px;background:rgba(128,128,128,.06);';
  var MUTED = 'opacity:.68;font-size:12px;';
  var LABEL = 'display:block;font-size:12px;opacity:.75;margin:8px 0 3px;';

  function btn(text, parent, onClick, style, title) {
    var b = h('button', style || BTN, text, parent);
    b.type = 'button';
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function textInput(parent, placeholder, value, type) {
    var i = h('input', INPUT + 'width:100%;', null, parent);
    i.type = type || 'text';
    if (placeholder) i.placeholder = placeholder;
    if (value != null) i.value = value;
    return i;
  }
  function selectInput(parent, options, value) {
    var s = h('select', INPUT + 'width:100%;', null, parent);
    options.forEach(function (o) {
      var opt = h('option', null, o.label, s);
      opt.value = o.value;
      if (o.value === value) opt.selected = true;
    });
    return s;
  }
  function checkInput(parent, labelText, checked) {
    var wrap = h('label',
      'display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;margin:6px 0;',
      null, parent);
    var c = h('input', null, null, wrap);
    c.type = 'checkbox';
    c.checked = !!checked;
    h('span', null, labelText, wrap);
    return c;
  }
  function avatarBadge(parent, user, size) {
    size = size || 40;
    var el = h('div',
      'width:' + size + 'px;height:' + size + 'px;border-radius:50%;flex:none;' +
      'display:flex;align-items:center;justify-content:center;' +
      'font-size:' + Math.round(size * 0.52) + 'px;background:' +
      (user.color || '#4f8cff') + '33;border:2px solid ' + (user.color || '#4f8cff') + ';',
      user.avatar || '🧑', parent);
    return el;
  }
  function roleBadge(parent, role) {
    var colors = { admin: '#f59f00', user: '#4f8cff', guest: '#868e96' };
    return h('span',
      'font-size:11px;padding:1px 7px;border-radius:99px;color:#fff;background:' +
      (colors[role] || '#868e96') + ';',
      (ROLES[role] ? ROLES[role].icon + ' ' + ROLES[role].label : role), parent);
  }
  function permBadges(parent, perms) {
    PERM_ACTIONS.forEach(function (a) {
      var on = hasPerm(perms, a);
      h('span',
        'font-size:11px;padding:1px 6px;border-radius:5px;margin-right:3px;' +
        'font-family:monospace;' + (on
          ? 'background:rgba(55,178,77,.2);color:#2b8a3e;'
          : 'background:rgba(128,128,128,.14);opacity:.55;'),
        PERM_CHAR[a] + ' ' + PERM_LABEL[a], parent);
    });
  }
  function msgBox(parent) {
    var el = h('div', 'display:none;margin:8px 0;padding:8px 11px;border-radius:8px;font-size:13px;', null, parent);
    return {
      show: function (text, ok) {
        el.style.display = 'block';
        el.textContent = text;
        el.style.background = ok ? 'rgba(55,178,77,.16)' : 'rgba(224,49,49,.14)';
        el.style.color = ok ? '#2b8a3e' : '#e03131';
      },
      hide: function () { el.style.display = 'none'; }
    };
  }
  function rootBox(win) {
    var body = win.body;
    body.innerHTML = '';
    body.setAttribute('style',
      'display:flex;flex-direction:column;height:100%;overflow:hidden;' +
      'font-size:14px;box-sizing:border-box;');
    return body;
  }
  function downloadText(filename, text) {
    try {
      var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
      return true;
    } catch (e) { return false; }
  }
  function strengthMeter(parent, getPassword, getUsername) {
    var wrap = h('div', 'margin-top:5px;', null, parent);
    var barOuter = h('div',
      'height:7px;border-radius:99px;background:rgba(128,128,128,.2);overflow:hidden;',
      null, wrap);
    var bar = h('div', 'height:100%;width:0%;border-radius:99px;transition:width .2s;', null, barOuter);
    var text = h('div', MUTED + 'margin-top:3px;', '', wrap);
    var colors = ['#e03131', '#e03131', '#f08c00', '#f59f00', '#94d82d', '#37b24d', '#2b8a3e'];
    function update() {
      var s = passwordStrength(getPassword(), getUsername ? getUsername() : '');
      bar.style.width = s.percent + '%';
      bar.style.background = colors[s.score];
      text.textContent = getPassword()
        ? '強度：' + s.label + (s.tips.length ? '（' + s.tips.join('；') + '）' : '')
        : '';
    }
    update();
    return update;
  }
  function confirmInline(parent, text, confirmLabel, onConfirm) {
    parent.innerHTML = '';
    h('div', 'font-size:13px;margin-bottom:8px;', text, parent);
    var row = h('div', 'display:flex;gap:8px;', null, parent);
    btn(confirmLabel, row, onConfirm, BTN_DANGER);
    return row;
  }

  /* ================================================================== */
  /* App 1: 使用者帳號 (os2-accounts)                                     */
  /* ================================================================== */

  KOS.registerApp({
    id: 'os2-accounts',
    name: '使用者帳號',
    icon: '👥',
    category: '系統',
    width: 920,
    height: 640,
    open: function (args, win) {
      args = args || {};
      var body = rootBox(win);
      var state = {
        tab: args.tab || 'users',
        selectedUser: null,
        aclPath: '/home/user',
        auditType: '',
        auditSearch: '',
        historyUser: '',
        fileRoot: '/home/user',
        expanded: { '/home/user': true }
      };

      var header = h('div',
        'display:flex;align-items:center;gap:10px;padding:12px 16px 8px;flex-wrap:wrap;',
        null, body);
      h('div', 'font-size:20px;font-weight:700;', '👥 使用者帳號與權限', header);
      var whoLabel = h('span', MUTED, '', header);
      h('span', 'flex:1;', null, header);
      btn('🔐 登入畫面', header, function () { KOS.openApp('os2-login'); });
      btn('🔒 鎖定', header, function () {
        var r = U.lock('manual');
        if (r.ok) KOS.openApp('os2-lock');
        else notify('無法鎖定', r.error, '🔒');
      });
      btn('登出', header, function () {
        U.logout();
        render();
      });

      var statsBar = h('div',
        'display:flex;gap:8px;padding:0 16px 8px;flex-wrap:wrap;', null, body);
      var tabBar = h('div',
        'display:flex;gap:6px;padding:0 16px 10px;flex-wrap:wrap;' +
        'border-bottom:1px solid rgba(128,128,128,.3);', null, body);
      var content = h('div',
        'flex:1;overflow:auto;padding:14px 16px;box-sizing:border-box;', null, body);

      var TABS = [
        { id: 'users', label: '👤 使用者' },
        { id: 'groups', label: '👨‍👩‍👧 群組' },
        { id: 'acl', label: '🛡️ 權限 ACL' },
        { id: 'files', label: '📁 檔案權限' },
        { id: 'audit', label: '📜 稽核紀錄' },
        { id: 'history', label: '🕘 登入紀錄' },
        { id: 'policy', label: '⚙️ 安全政策' }
      ];

      function renderHeader() {
        var cur = U.currentUser();
        whoLabel.textContent = cur
          ? '目前登入：' + cur.avatar + ' ' + cur.displayName +
            '（' + cur.username + '，' + cur.roleLabel + '）' +
            (U.isLocked() ? '・已鎖定' : '')
          : '目前未登入（示意：帳號資料僅存於本機瀏覽器）';
        statsBar.innerHTML = '';
        var st = U.userStats();
        [
          ['使用者', st.totalUsers], ['管理員', st.byRole.admin],
          ['群組', st.groups], ['ACL 規則', st.acls],
          ['稽核紀錄', st.auditEntries], ['失敗登入', st.failedLogins],
          ['鎖定中帳號', st.lockedOut]
        ].forEach(function (pair) {
          var chip = h('div',
            'padding:4px 10px;border-radius:99px;font-size:12px;' +
            'background:rgba(128,128,128,.12);', null, statsBar);
          h('b', null, String(pair[1]), chip);
          h('span', 'opacity:.7;', ' ' + pair[0], chip);
        });
        tabBar.innerHTML = '';
        TABS.forEach(function (t) {
          var active = state.tab === t.id;
          btn(t.label, tabBar, function () { state.tab = t.id; render(); },
            BTN + (active ? 'background:#4f8cff;color:#fff;border-color:#4f8cff;font-weight:600;' : ''));
        });
      }

      /* ---------------- Users tab ---------------- */
      function renderUsers() {
        content.innerHTML = '';
        var layout = h('div',
          'display:grid;grid-template-columns:minmax(300px,1fr) minmax(320px,1.15fr);gap:14px;align-items:start;',
          null, content);
        var left = h('div', null, null, layout);
        var right = h('div', null, null, layout);
        var msg = msgBox(left);

        var searchRow = h('div', 'display:flex;gap:8px;margin-bottom:10px;', null, left);
        var search = textInput(searchRow, '🔍 搜尋使用者…');
        search.style.flex = '1';
        btn('＋ 新增使用者', searchRow, function () {
          state.selectedUser = '__new__';
          render();
        }, BTN_PRIMARY);

        var listBox = h('div', 'display:flex;flex-direction:column;gap:8px;', null, left);
        function renderList() {
          listBox.innerHTML = '';
          var users = U.listUsers({ search: search.value });
          if (!users.length) {
            h('div', MUTED + 'padding:14px;text-align:center;', '找不到符合的使用者', listBox);
          }
          users.forEach(function (u) {
            var card = h('div',
              CARD + 'display:flex;gap:11px;align-items:center;cursor:pointer;' +
              (state.selectedUser === u.username
                ? 'border-color:#4f8cff;box-shadow:0 0 0 1px #4f8cff;' : '') +
              (u.enabled ? '' : 'opacity:.55;'),
              null, listBox);
            avatarBadge(card, u, 44);
            var mid = h('div', 'flex:1;min-width:0;', null, card);
            var nameRow = h('div', 'display:flex;gap:7px;align-items:center;flex-wrap:wrap;', null, mid);
            h('b', null, u.displayName, nameRow);
            h('span', 'font-family:monospace;font-size:12px;opacity:.7;', u.username, nameRow);
            roleBadge(nameRow, u.role);
            if (!u.enabled) h('span', 'font-size:11px;color:#e03131;', '已停用', nameRow);
            if (u.isLockedOut) h('span', 'font-size:11px;color:#e03131;', '🔒 鎖定中', nameRow);
            var cur = U.currentUser();
            if (cur && cur.username === u.username) {
              h('span', 'font-size:11px;color:#2b8a3e;', '● 目前登入', nameRow);
            }
            h('div', MUTED,
              '群組：' + (u.groups.join(', ') || '—') +
              '・登入 ' + u.loginCount + ' 次・上次 ' + timeAgo(u.lastLoginAt) +
              (u.hasPin ? '・PIN ✓' : '') + (u.hasPassword ? '' : '・無密碼'),
              mid);
            card.addEventListener('click', function () {
              state.selectedUser = u.username;
              render();
            });
          });
        }
        search.addEventListener('input', renderList);
        renderList();

        if (state.selectedUser === '__new__') renderCreateForm(right, msg);
        else if (state.selectedUser && U.getUser(state.selectedUser)) {
          renderEditForm(right, U.getUser(state.selectedUser), msg);
        } else {
          var hint = h('div', CARD + 'text-align:center;padding:28px 16px;', null, right);
          h('div', 'font-size:34px;', '👈', hint);
          h('div', MUTED + 'margin-top:6px;',
            '點選左側使用者以編輯，或按「＋ 新增使用者」建立帳號。', hint);
          h('div', MUTED + 'margin-top:10px;',
            '預設帳號（示意）：admin / admin、管理員；user / user；guest 無密碼。', hint);
        }
      }

      function avatarColorPicker(parent, initialAvatar, initialColor) {
        var picked = { avatar: initialAvatar || '🧑', color: initialColor || COLORS[0] };
        h('label', LABEL, '頭像', parent);
        var avatarRow = h('div', 'display:flex;gap:4px;flex-wrap:wrap;', null, parent);
        function paintAvatars() {
          avatarRow.innerHTML = '';
          AVATARS.forEach(function (a) {
            var b = btn(a, avatarRow, function () {
              picked.avatar = a; paintAvatars();
            }, 'width:34px;height:34px;padding:0;font-size:17px;border-radius:50%;' +
               'border:2px solid ' + (picked.avatar === a ? picked.color : 'transparent') +
               ';background:rgba(128,128,128,.1);cursor:pointer;');
            b.title = a;
          });
        }
        h('label', LABEL, '代表色', parent);
        var colorRow = h('div', 'display:flex;gap:5px;flex-wrap:wrap;', null, parent);
        function paintColors() {
          colorRow.innerHTML = '';
          COLORS.forEach(function (c) {
            btn('', colorRow, function () {
              picked.color = c; paintColors(); paintAvatars();
            }, 'width:26px;height:26px;padding:0;border-radius:50%;background:' + c +
               ';border:3px solid ' + (picked.color === c ? 'rgba(128,128,128,.9)' : 'transparent') +
               ';cursor:pointer;');
          });
        }
        paintAvatars();
        paintColors();
        return picked;
      }

      function renderCreateForm(parent, msg) {
        parent.innerHTML = '';
        var card = h('div', CARD, null, parent);
        h('div', 'font-size:16px;font-weight:700;', '＋ 新增使用者', card);
        h('label', LABEL, '使用者名稱（小寫英文字母開頭）', card);
        var username = textInput(card, '例如：mei-ling');
        h('label', LABEL, '顯示名稱', card);
        var displayName = textInput(card, '例如：美玲');
        h('label', LABEL, '角色', card);
        var role = selectInput(card, ROLE_IDS.map(function (r) {
          return { value: r, label: ROLES[r].icon + ' ' + ROLES[r].label + ' — ' + ROLES[r].desc };
        }), 'user');
        h('label', LABEL, '密碼（訪客可留空）', card);
        var password = textInput(card, '輸入密碼', '', 'password');
        var updateMeter = strengthMeter(card,
          function () { return password.value; },
          function () { return username.value; });
        password.addEventListener('input', updateMeter);
        username.addEventListener('input', updateMeter);
        h('label', LABEL, '確認密碼', card);
        var confirm = textInput(card, '再次輸入密碼', '', 'password');
        var picked = avatarColorPicker(card, '🦊', COLORS[1]);
        var mustChange = checkInput(card, '首次登入時強制變更密碼', false);
        var formMsg = msgBox(card);
        var row = h('div', 'display:flex;gap:8px;margin-top:12px;', null, card);
        btn('建立使用者', row, function () {
          var r = U.createUser({
            username: username.value, displayName: displayName.value,
            role: role.value, password: password.value,
            confirmPassword: confirm.value,
            avatar: picked.avatar, color: picked.color,
            mustChangePassword: mustChange.checked
          });
          if (!r.ok) { formMsg.show(r.error, false); return; }
          state.selectedUser = r.user.username;
          notify('使用者已建立', r.user.displayName + '（' + r.user.username + '）', r.user.avatar);
          render();
        }, BTN_PRIMARY);
        btn('取消', row, function () { state.selectedUser = null; render(); });
        h('div', MUTED + 'margin-top:10px;',
          '密碼以加鹽迭代 SHA-256 儲存（示意：純前端，無伺服器驗證）。', card);
        setTimeout(function () { username.focus(); }, 0);
      }

      function renderEditForm(parent, user, msg) {
        parent.innerHTML = '';
        var card = h('div', CARD, null, parent);
        var head = h('div', 'display:flex;gap:12px;align-items:center;', null, card);
        avatarBadge(head, user, 54);
        var headText = h('div', 'flex:1;', null, head);
        h('div', 'font-size:17px;font-weight:700;', user.displayName, headText);
        h('div', MUTED,
          user.username + '・建立於 ' + fmtDate(user.createdAt) +
          '・登入 ' + user.loginCount + ' 次', headText);
        roleBadge(head, user.role);
        var formMsg = msgBox(card);

        h('label', LABEL, '顯示名稱', card);
        var displayName = textInput(card, '', user.displayName);
        h('label', LABEL, '角色', card);
        var role = selectInput(card, ROLE_IDS.map(function (r) {
          return { value: r, label: ROLES[r].icon + ' ' + ROLES[r].label };
        }), user.role);
        var picked = avatarColorPicker(card, user.avatar, user.color);
        h('label', LABEL, '備註', card);
        var note = textInput(card, '（選填）', user.note);
        var enabled = checkInput(card, '啟用此帳號', user.enabled);
        var saveRow = h('div', 'display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;', null, card);
        btn('💾 儲存變更', saveRow, function () {
          var r = U.updateUser(user.username, {
            displayName: displayName.value, role: role.value,
            avatar: picked.avatar, color: picked.color,
            note: note.value, enabled: enabled.checked
          });
          if (!r.ok) { formMsg.show(r.error, false); return; }
          formMsg.show('已儲存' + (r.changes.length ? '：' + r.changes.join('、') : '（無變更）'), true);
          renderHeader();
          setTimeout(render, 450);
        }, BTN_PRIMARY);
        if (user.isLockedOut || user.failedAttempts > 0) {
          btn('🔓 解除登入鎖定', saveRow, function () {
            var r = U.unlockAccount(user.username);
            formMsg.show(r.ok ? '已解除鎖定並清除失敗次數' : r.error, r.ok);
            setTimeout(render, 450);
          });
        }

        var pwStatus = U.passwordStatus(user.username);
        h('div', 'border-top:1px solid rgba(128,128,128,.3);margin:14px 0 4px;', null, card);
        h('div', 'font-weight:700;', '🔑 密碼', card);
        h('div', MUTED,
          user.hasPassword
            ? '上次變更：' + fmtDateTime(user.passwordChangedAt) +
              '（' + pwStatus.ageDays + ' 天前）' +
              (pwStatus.daysLeft != null
                ? '・' + (pwStatus.expired ? '已過期！' : pwStatus.daysLeft + ' 天後過期')
                : '・永不過期')
            : '此帳號目前沒有密碼。', card);
        h('label', LABEL, '新密碼（管理員重設，免舊密碼）', card);
        var newPw = textInput(card, '輸入新密碼', '', 'password');
        var meter = strengthMeter(card, function () { return newPw.value; },
          function () { return user.username; });
        newPw.addEventListener('input', meter);
        h('label', LABEL, '確認新密碼', card);
        var newPw2 = textInput(card, '再次輸入', '', 'password');
        var mustChange = checkInput(card, '要求下次登入變更密碼', user.mustChangePassword);
        btn('重設密碼', card, function () {
          var r = U.resetPassword(user.username, newPw.value, {
            confirmPassword: newPw2.value, mustChange: mustChange.checked
          });
          formMsg.show(r.ok ? '密碼已重設' : r.error, r.ok);
          if (r.ok) { newPw.value = ''; newPw2.value = ''; meter(); }
        });

        h('div', 'border-top:1px solid rgba(128,128,128,.3);margin:14px 0 4px;', null, card);
        h('div', 'font-weight:700;', '🔢 PIN 解鎖', card);
        h('div', MUTED, user.hasPin ? '已設定 PIN，可用於鎖定畫面快速解鎖。'
                                    : '尚未設定 PIN（4–6 位數字）。', card);
        var pinRow = h('div', 'display:flex;gap:8px;margin-top:6px;', null, card);
        var pinInput = textInput(pinRow, '4–6 位數字', '', 'password');
        pinInput.style.flex = '1';
        pinInput.inputMode = 'numeric';
        btn(user.hasPin ? '變更 PIN' : '設定 PIN', pinRow, function () {
          var r = U.setPin(user.username, pinInput.value, { skipPasswordCheck: true });
          formMsg.show(r.ok ? 'PIN 已設定' : r.error, r.ok);
          if (r.ok) setTimeout(render, 450);
        });
        if (user.hasPin) {
          btn('移除 PIN', pinRow, function () {
            var r = U.clearPin(user.username);
            formMsg.show(r.ok ? 'PIN 已移除' : r.error, r.ok);
            if (r.ok) setTimeout(render, 450);
          }, BTN_DANGER);
        }

        h('div', 'border-top:1px solid rgba(128,128,128,.3);margin:14px 0 4px;', null, card);
        h('div', 'font-weight:700;', '👨‍👩‍👧 所屬群組', card);
        var groupBox = h('div', 'display:flex;flex-direction:column;', null, card);
        U.listGroups().forEach(function (g) {
          var c = checkInput(groupBox,
            g.label + '（' + g.name + '）' + (g.system ? '・系統' : ''),
            g.members.indexOf(user.username) >= 0);
          c.addEventListener('change', function () {
            var r = c.checked ? U.addToGroup(g.name, user.username)
                              : U.removeFromGroup(g.name, user.username);
            if (!r.ok) { formMsg.show(r.error, false); c.checked = !c.checked; }
            else formMsg.show('群組成員已更新', true);
          });
        });

        h('div', 'border-top:1px solid rgba(128,128,128,.3);margin:14px 0 4px;', null, card);
        h('div', 'font-weight:700;color:#e03131;', '⚠️ 危險區', card);
        var danger = h('div', 'margin-top:8px;', null, card);
        btn('🗑️ 刪除此使用者', danger, function () {
          confirmInline(danger,
            '確定要刪除「' + user.displayName + '（' + user.username +
            '）」嗎？群組成員與 ACL 個人設定將一併移除，此操作無法復原。',
            '確定刪除', function () {
              var r = U.deleteUser(user.username);
              if (!r.ok) { formMsg.show(r.error, false); render(); return; }
              state.selectedUser = null;
              notify('使用者已刪除', user.username, '🗑️');
              render();
            });
          btn('取消', danger.lastChild, render);
        }, BTN_DANGER);
      }

      /* ---------------- Groups tab ---------------- */
      function renderGroups() {
        content.innerHTML = '';
        var layout = h('div',
          'display:grid;grid-template-columns:minmax(320px,1.3fr) minmax(280px,1fr);gap:14px;align-items:start;',
          null, content);
        var left = h('div', 'display:flex;flex-direction:column;gap:10px;', null, layout);
        var right = h('div', null, null, layout);

        U.listGroups().forEach(function (g) {
          var card = h('div', CARD, null, left);
          var head = h('div', 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;', null, card);
          h('b', 'font-size:15px;', '👨‍👩‍👧 ' + g.label, head);
          h('span', 'font-family:monospace;font-size:12px;opacity:.7;', g.name, head);
          if (g.system) h('span', 'font-size:11px;opacity:.6;', '系統群組', head);
          h('span', 'flex:1;', null, head);
          h('span', MUTED, g.memberCount + ' 位成員', head);
          if (g.desc) h('div', MUTED + 'margin-top:2px;', g.desc, card);
          var memberBox = h('div',
            'display:flex;gap:5px;flex-wrap:wrap;margin-top:8px;', null, card);
          if (!g.members.length) h('span', MUTED, '（無成員）', memberBox);
          g.members.forEach(function (m) {
            var u = U.getUser(m);
            var chip = h('span',
              'display:inline-flex;gap:5px;align-items:center;padding:2px 4px 2px 9px;' +
              'border-radius:99px;background:rgba(128,128,128,.14);font-size:12px;',
              (u ? u.avatar + ' ' : '') + m, memberBox);
            var x = btn('✕', chip, function () {
              var r = U.removeFromGroup(g.name, m);
              if (!r.ok) notify('無法移除', r.error, '👨‍👩‍👧');
              render();
            }, 'border:none;background:transparent;cursor:pointer;color:inherit;padding:0 4px;font-size:11px;');
            x.title = '移出群組';
          });
          var addRow = h('div', 'display:flex;gap:8px;margin-top:10px;', null, card);
          var candidates = U.listUsers().filter(function (u) {
            return g.members.indexOf(u.username) < 0;
          });
          var picker = selectInput(addRow,
            [{ value: '', label: candidates.length ? '選擇要加入的使用者…' : '所有使用者都已加入' }]
              .concat(candidates.map(function (u) {
                return { value: u.username, label: u.avatar + ' ' + u.displayName + '（' + u.username + '）' };
              })), '');
          picker.style.flex = '1';
          btn('＋ 加入', addRow, function () {
            if (!picker.value) return;
            var r = U.addToGroup(g.name, picker.value);
            if (!r.ok) notify('加入失敗', r.error, '👨‍👩‍👧');
            render();
          });
          if (!g.system) {
            btn('🗑️ 刪除群組', addRow, function () {
              var r = U.deleteGroup(g.name);
              if (!r.ok) notify('刪除失敗', r.error, '👨‍👩‍👧');
              render();
            }, BTN_DANGER);
          }
        });

        var form = h('div', CARD, null, right);
        h('div', 'font-size:16px;font-weight:700;', '＋ 新增群組', form);
        h('label', LABEL, '群組名稱（英文小寫）', form);
        var gName = textInput(form, '例如：design-team');
        h('label', LABEL, '顯示名稱', form);
        var gLabel = textInput(form, '例如：設計團隊');
        h('label', LABEL, '說明', form);
        var gDesc = textInput(form, '（選填）');
        h('label', LABEL, '初始成員', form);
        var checks = {};
        U.listUsers().forEach(function (u) {
          checks[u.username] = checkInput(form,
            u.avatar + ' ' + u.displayName + '（' + u.username + '）', false);
        });
        var formMsg = msgBox(form);
        btn('建立群組', form, function () {
          var members = Object.keys(checks).filter(function (name) {
            return checks[name].checked;
          });
          var r = U.createGroup({
            name: gName.value, label: gLabel.value,
            desc: gDesc.value, members: members
          });
          if (!r.ok) { formMsg.show(r.error, false); return; }
          notify('群組已建立', r.group.label + '（' + r.group.name + '）', '👨‍👩‍👧');
          render();
        }, BTN_PRIMARY + 'margin-top:10px;');
        h('div', MUTED + 'margin-top:10px;',
          '群組權限會在 ACL 解析時生效：成員取得該路徑的群組權限（見「權限 ACL」分頁）。', form);
      }

      /* ---------------- ACL tab ---------------- */
      function permCheckboxes(parent, initialPerms) {
        var boxes = {};
        var row = h('div', 'display:flex;gap:12px;flex-wrap:wrap;', null, parent);
        PERM_ACTIONS.forEach(function (a) {
          boxes[a] = checkInput(row, PERM_CHAR[a] + ' ' + PERM_LABEL[a],
            hasPerm(initialPerms || '', a));
        });
        return {
          get: function () {
            var s = '';
            PERM_ACTIONS.forEach(function (a) {
              if (boxes[a].checked) s += PERM_CHAR[a];
            });
            return s;
          },
          set: function (perms) {
            PERM_ACTIONS.forEach(function (a) {
              boxes[a].checked = hasPerm(perms || '', a);
            });
          }
        };
      }

      function renderAcl() {
        content.innerHTML = '';
        var layout = h('div',
          'display:grid;grid-template-columns:minmax(340px,1.25fr) minmax(320px,1fr);gap:14px;align-items:start;',
          null, content);
        var left = h('div', null, null, layout);
        var right = h('div', null, null, layout);

        h('div', 'font-weight:700;margin-bottom:8px;', '🛡️ ACL 規則（子路徑自動繼承最近的父規則）', left);
        var table = h('div', 'display:flex;flex-direction:column;gap:8px;', null, left);
        U.listAcls().forEach(function (acl) {
          var card = h('div',
            CARD + 'cursor:pointer;' +
            (state.aclPath === acl.path ? 'border-color:#4f8cff;box-shadow:0 0 0 1px #4f8cff;' : ''),
            null, table);
          var head = h('div', 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;', null, card);
          h('b', 'font-family:monospace;font-size:13px;', acl.path, head);
          h('span', 'flex:1;', null, head);
          h('span', 'font-family:monospace;font-size:12px;',
            acl.mode + ' (' + modeToOctalString(acl.mode) + ')', head);
          h('div', MUTED + 'margin-top:3px;',
            '擁有者 ' + acl.owner + '・群組 ' + acl.group +
            '・更新 ' + timeAgo(acl.updatedAt) + ' by ' + (acl.updatedBy || '—'), card);
          var detail = [];
          Object.keys(acl.perms || {}).forEach(function (u) {
            detail.push(u + ':' + formatPerms(acl.perms[u]));
          });
          Object.keys(acl.groupPerms || {}).forEach(function (g) {
            detail.push('@' + g + ':' + formatPerms(acl.groupPerms[g]));
          });
          if (detail.length) {
            h('div', 'font-family:monospace;font-size:12px;margin-top:3px;',
              detail.join('　'), card);
          }
          card.addEventListener('click', function () {
            state.aclPath = acl.path;
            render();
          });
        });

        // chmod converter
        var conv = h('div', CARD + 'margin-top:12px;', null, left);
        h('div', 'font-weight:700;', '🔢 chmod 轉換器', conv);
        var convRow = h('div', 'display:flex;gap:8px;align-items:center;margin-top:8px;', null, conv);
        var octalIn = textInput(convRow, '755');
        octalIn.style.width = '80px';
        h('span', null, '⇄', convRow);
        var symIn = textInput(convRow, 'rwxr-xr-x');
        symIn.style.flex = '1';
        symIn.style.fontFamily = 'monospace';
        var convMsg = h('div', MUTED + 'margin-top:5px;', '輸入任一邊即時轉換。', conv);
        octalIn.addEventListener('input', function () {
          var sym = numericToSymbolic(octalIn.value.trim());
          if (sym) { symIn.value = sym; convMsg.textContent = '擁有者 rwx／群組 r-x／其他 r-x 依此類推。'; }
          else convMsg.textContent = '八進位模式須為 3–4 位 0–7 數字。';
        });
        symIn.addEventListener('input', function () {
          var n = symbolicToNumeric(symIn.value.trim());
          if (n !== null) {
            octalIn.value = modeToOctalString(n);
            convMsg.textContent = '轉換成功。';
          } else convMsg.textContent = '符號模式須為 9 字元，如 rwxr-x---。';
        });

        // Editor for selected path
        var acl = U.getAclExact(state.aclPath) || U.getAcl(state.aclPath) || {
          path: state.aclPath, owner: 'user', group: 'users',
          mode: 'rwxr-x---', perms: {}, groupPerms: {}
        };
        var inherited = !U.getAclExact(state.aclPath) && !!U.getAcl(state.aclPath);
        var editor = h('div', CARD, null, right);
        h('div', 'font-size:16px;font-weight:700;', '✏️ 編輯 ACL', editor);
        if (inherited) {
          h('div', MUTED + 'margin-top:3px;',
            '此路徑目前繼承父層規則，儲存後將建立專屬規則。', editor);
        }
        h('label', LABEL, '路徑', editor);
        var pathIn = textInput(editor, '/home/user/Documents', state.aclPath);
        pathIn.style.fontFamily = 'monospace';
        h('label', LABEL, '擁有者（owner）', editor);
        var ownerSel = selectInput(editor, U.listUsers().map(function (u) {
          return { value: u.username, label: u.avatar + ' ' + u.displayName + '（' + u.username + '）' };
        }), acl.owner);
        h('label', LABEL, '群組（group）', editor);
        var groupSel = selectInput(editor, U.listGroups().map(function (g) {
          return { value: g.name, label: g.label + '（' + g.name + '）' };
        }), acl.group);
        h('label', LABEL, '模式 mode（755 或 rwxr-xr-x）', editor);
        var modeIn = textInput(editor, 'rwxr-x---', acl.mode);
        modeIn.style.fontFamily = 'monospace';
        var modePreview = h('div', MUTED + 'margin-top:3px;', '', editor);
        function paintMode() {
          var m = normalizeMode(modeIn.value);
          modePreview.textContent = m
            ? m + ' = ' + modeToOctalString(m) +
              '（擁有者 ' + modeTriplet(m, 'owner') +
              '／群組 ' + modeTriplet(m, 'group') +
              '／其他 ' + modeTriplet(m, 'other') + '）'
            : '⚠️ mode 格式不正確';
        }
        modeIn.addEventListener('input', paintMode);
        paintMode();

        h('label', LABEL, '個人權限（覆寫 mode，含 a=管理）', editor);
        var userPermRows = {};
        U.listUsers().forEach(function (u) {
          var row = h('div',
            'display:flex;gap:8px;align-items:center;padding:3px 0;', null, editor);
          h('span', 'width:130px;font-size:13px;',
            u.avatar + ' ' + u.username, row);
          userPermRows[u.username] = permCheckboxes(row, (acl.perms || {})[u.username] || '');
        });
        h('label', LABEL, '群組權限（groupPerms）', editor);
        var groupPermRows = {};
        U.listGroups().forEach(function (g) {
          var row = h('div',
            'display:flex;gap:8px;align-items:center;padding:3px 0;', null, editor);
          h('span', 'width:130px;font-size:13px;', '@' + g.name, row);
          groupPermRows[g.name] = permCheckboxes(row, (acl.groupPerms || {})[g.name] || '');
        });
        var formMsg = msgBox(editor);
        var btnRow = h('div', 'display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;', null, editor);
        btn('💾 儲存 ACL', btnRow, function () {
          var perms = {};
          Object.keys(userPermRows).forEach(function (name) {
            var p = userPermRows[name].get();
            if (p) perms[name] = p;
          });
          var groupPerms = {};
          Object.keys(groupPermRows).forEach(function (name) {
            var p = groupPermRows[name].get();
            if (p) groupPerms[name] = p;
          });
          var cur = U.currentUser();
          var r = U.setAcl(pathIn.value, {
            owner: ownerSel.value, group: groupSel.value,
            mode: modeIn.value, perms: perms, groupPerms: groupPerms
          }, cur ? cur.username : null);
          if (!r.ok) { formMsg.show(r.error, false); return; }
          state.aclPath = r.acl.path;
          notify('ACL 已更新', r.acl.path + ' → ' + r.acl.mode, '🛡️');
          render();
        }, BTN_PRIMARY);
        if (U.getAclExact(state.aclPath)) {
          btn('🗑️ 移除此規則', btnRow, function () {
            var cur = U.currentUser();
            var r = U.removeAcl(state.aclPath, cur ? cur.username : null);
            if (!r.ok) { formMsg.show(r.error, false); return; }
            render();
          }, BTN_DANGER);
        }
        btn('📁 在檔案權限中檢視', btnRow, function () {
          state.tab = 'files';
          render();
        });

        // Effective-permission tester
        var tester = h('div', CARD + 'margin-top:12px;', null, right);
        h('div', 'font-weight:700;', '🧪 權限測試 can(user, path, action)', tester);
        h('label', LABEL, '使用者', tester);
        var testUser = selectInput(tester, U.listUsers().map(function (u) {
          return { value: u.username, label: u.avatar + ' ' + u.displayName + '（' + u.roleLabel + '）' };
        }), (U.currentUser() || {}).username || 'user');
        h('label', LABEL, '路徑', tester);
        var testPath = textInput(tester, '/home/user/Private', state.aclPath);
        testPath.style.fontFamily = 'monospace';
        var testResult = h('div', 'margin-top:9px;', null, tester);
        function runTest() {
          testResult.innerHTML = '';
          PERM_ACTIONS.forEach(function (a) {
            var info = U.explain(testUser.value, testPath.value, a);
            var row = h('div',
              'display:flex;gap:8px;align-items:baseline;padding:2px 0;font-size:13px;',
              null, testResult);
            h('span', null, info.allowed ? '✅' : '⛔', row);
            h('b', 'width:64px;', PERM_LABEL[a], row);
            h('span', MUTED, info.reason, row);
          });
        }
        testUser.addEventListener('change', runTest);
        testPath.addEventListener('input', runTest);
        runTest();
      }

      /* ---------------- Files tab (browser-lite with lock icons) ---------------- */
      function renderFiles() {
        content.innerHTML = '';
        var cur = U.currentUser();
        var bar = h('div', 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px;', null, content);
        h('b', null, '📁 檔案權限瀏覽', bar);
        h('span', MUTED,
          cur ? '以 ' + cur.displayName + '（' + cur.username + '）身分檢視'
              : '尚未登入，權限以匿名計算（全部拒絕）', bar);
        h('span', 'flex:1;', null, bar);
        var rootIn = textInput(bar, '/home/user', state.fileRoot);
        rootIn.style.width = '210px';
        rootIn.style.fontFamily = 'monospace';
        btn('前往', bar, function () {
          state.fileRoot = U.normalizePath(rootIn.value);
          state.expanded[state.fileRoot] = true;
          render();
        });
        btn('🏠 /home/user', bar, function () {
          state.fileRoot = '/home/user';
          render();
        });
        h('div', MUTED + 'margin-bottom:8px;',
          '🔓 可讀寫　👁️ 唯讀　🔒 無法讀取　點路徑可跳到 ACL 編輯器。此為權限示意瀏覽器，不會開啟檔案。',
          content);

        var tree = h('div', CARD + 'padding:8px 10px;', null, content);
        if (!fsExists(state.fileRoot)) {
          h('div', MUTED + 'padding:12px;',
            '路徑 ' + state.fileRoot + ' 不存在於虛擬檔案系統，仍可在此檢視 ACL 繼承結果：', tree);
          renderFileRow(tree, state.fileRoot, state.fileRoot.split('/').pop() || '/', true, 0);
          return;
        }
        renderFileRow(tree, state.fileRoot,
          state.fileRoot === '/' ? '/' : state.fileRoot.split('/').pop(), true, 0);
        renderChildren(tree, state.fileRoot, 1);
      }
      function renderFileRow(parent, path, name, isDir, depth) {
        var cur = U.currentUser();
        var who = cur ? cur.username : null;
        var canRead = who ? U.can(who, path, 'read') : false;
        var canWrite = who ? U.can(who, path, 'write') : false;
        var perms = who ? U.effectivePerms(who, path) : '';
        var acl = U.getAcl(path);
        var row = h('div',
          'display:flex;gap:8px;align-items:center;padding:4px 6px;border-radius:7px;' +
          'margin-left:' + (depth * 20) + 'px;cursor:pointer;' +
          (state.aclPath === path ? 'background:rgba(79,140,255,.14);' : ''),
          null, parent);
        var lockIcon = !canRead ? '🔒' : (canWrite ? '🔓' : '👁️');
        if (isDir) {
          var toggle = btn(state.expanded[path] ? '▾' : '▸', row, function (ev) {
            ev.stopPropagation();
            state.expanded[path] = !state.expanded[path];
            render();
          }, 'border:none;background:transparent;cursor:pointer;color:inherit;padding:0 2px;');
          toggle.title = '展開/收合';
        } else {
          h('span', 'width:16px;', '', row);
        }
        h('span', null, isDir ? '📁' : '📄', row);
        h('span', 'font-size:13px;' + (canRead ? '' : 'opacity:.55;'), name, row);
        h('span', null, lockIcon, row);
        permBadges(row, perms);
        h('span', 'flex:1;', null, row);
        h('span', 'font-family:monospace;font-size:11px;opacity:.6;',
          acl ? acl.owner + ':' + acl.group + ' ' + acl.mode : '（角色預設）', row);
        row.title = path + '\n' + (who ? U.explain(who, path, 'read').reason : '尚未登入');
        row.addEventListener('click', function () {
          state.aclPath = path;
          state.tab = 'acl';
          render();
        });
        return row;
      }
      function renderChildren(parent, dir, depth) {
        if (!state.expanded[dir] || depth > 6) return;
        var entries = fsList(dir);
        if (!entries.length) {
          h('div', MUTED + 'margin-left:' + (depth * 20 + 24) + 'px;padding:2px 0;',
            '（空資料夾）', parent);
          return;
        }
        entries.forEach(function (entry) {
          var path = (dir === '/' ? '' : dir) + '/' + entry.name;
          var isDir = entry.type === 'dir';
          renderFileRow(parent, path, entry.name, isDir, depth);
          if (isDir) renderChildren(parent, path, depth + 1);
        });
      }

      /* ---------------- Audit tab ---------------- */
      function renderAudit() {
        content.innerHTML = '';
        var bar = h('div', 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px;', null, content);
        h('b', null, '📜 稽核紀錄', bar);
        var typeSel = selectInput(bar,
          [{ value: '', label: '全部類型' }].concat(
            Object.keys(AUDIT_LABELS).map(function (t) {
              return { value: t, label: AUDIT_LABELS[t] + ' (' + t + ')' };
            })), state.auditType);
        typeSel.style.width = '230px';
        var search = textInput(bar, '🔍 搜尋內容…', state.auditSearch);
        search.style.width = '200px';
        h('span', 'flex:1;', null, bar);
        btn('⬇️ 匯出文字', bar, function () {
          var text = U.exportAuditText({
            type: state.auditType || undefined,
            search: state.auditSearch || undefined, limit: 5000
          });
          if (downloadText('kavalan-audit-log.txt', text)) {
            notify('已匯出', '稽核紀錄已下載', '📜');
          }
        });
        btn('💾 存到 /home/user', bar, function () {
          try {
            var path = '/home/user/audit-log.txt';
            var guard = U.guardPath(path, 'write');
            if (!guard.ok) { notify('權限不足', guard.reason, '🔒'); return; }
            fsWrite(path, U.exportAuditText({ limit: 5000 }));
            notify('已儲存', path, '💾');
          } catch (e) { notify('儲存失敗', String(e.message || e), '⚠️'); }
        });
        btn('🗑️ 清除', bar, function () {
          U.clearAudit();
          render();
        }, BTN_DANGER);
        typeSel.addEventListener('change', function () {
          state.auditType = typeSel.value; render();
        });
        search.addEventListener('input', function () {
          state.auditSearch = search.value; renderAuditList();
        });

        var stats = U.auditStats();
        h('div', MUTED + 'margin-bottom:8px;',
          '共 ' + stats.total + ' 筆・最舊 ' + fmtDateTime(stats.oldest) +
          '・最新 ' + fmtDateTime(stats.newest) + '（上限由安全政策 auditCap 控制）',
          content);
        var listBox = h('div', null, null, content);
        function renderAuditList() {
          listBox.innerHTML = '';
          var rows = U.queryAudit({
            type: state.auditType || undefined,
            search: state.auditSearch || undefined, limit: 300
          });
          if (!rows.length) {
            h('div', MUTED + 'padding:16px;text-align:center;', '沒有符合的紀錄', listBox);
            return;
          }
          rows.forEach(function (e) {
            var row = h('div',
              'display:flex;gap:10px;padding:6px 8px;border-bottom:1px solid rgba(128,128,128,.18);font-size:13px;align-items:baseline;',
              null, listBox);
            h('span', 'font-family:monospace;font-size:11px;opacity:.65;white-space:nowrap;',
              fmtDateTime(e.ts), row);
            h('span',
              'font-size:11px;padding:1px 7px;border-radius:99px;white-space:nowrap;' +
              'background:' + (e.type.indexOf('failed') >= 0 || e.type === 'login.locked'
                ? 'rgba(224,49,49,.16);color:#e03131;'
                : 'rgba(79,140,255,.16);'),
              e.label, row);
            h('b', 'white-space:nowrap;', e.actor, row);
            h('span', 'opacity:.85;', e.detail, row);
          });
        }
        renderAuditList();
      }

      /* ---------------- History tab ---------------- */
      function renderHistory() {
        content.innerHTML = '';
        var bar = h('div', 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px;', null, content);
        h('b', null, '🕘 登入紀錄', bar);
        var userSel = selectInput(bar,
          [{ value: '', label: '全部使用者' }].concat(U.listUsers().map(function (u) {
            return { value: u.username, label: u.avatar + ' ' + u.username };
          })), state.historyUser);
        userSel.style.width = '190px';
        h('span', 'flex:1;', null, bar);
        btn('🗑️ 清除紀錄', bar, function () { U.clearLoginHistory(); render(); }, BTN_DANGER);
        userSel.addEventListener('change', function () {
          state.historyUser = userSel.value; render();
        });
        var rows = U.listLoginHistory({
          username: state.historyUser || undefined, limit: 200
        });
        var okCount = rows.filter(function (r) { return r.success; }).length;
        h('div', MUTED + 'margin-bottom:8px;',
          '顯示 ' + rows.length + ' 筆（成功 ' + okCount + '・失敗 ' +
          (rows.length - okCount) + '），上限由安全政策 historyCap 控制。', content);
        if (!rows.length) {
          h('div', MUTED + 'padding:16px;text-align:center;', '尚無登入紀錄', content);
          return;
        }
        rows.forEach(function (e) {
          var row = h('div',
            'display:flex;gap:10px;padding:6px 8px;border-bottom:1px solid rgba(128,128,128,.18);font-size:13px;align-items:baseline;',
            null, content);
          h('span', null, e.success ? '✅' : '❌', row);
          h('span', 'font-family:monospace;font-size:11px;opacity:.65;white-space:nowrap;',
            fmtDateTime(e.ts), row);
          h('b', null, e.username, row);
          h('span', MUTED, { password: '密碼', pin: 'PIN', guest: '訪客', unlock: '解鎖' }[e.method] || e.method, row);
          if (e.reason) h('span', 'color:#e03131;font-size:12px;', e.reason, row);
          h('span', 'flex:1;', null, row);
          h('span', MUTED, timeAgo(e.ts), row);
        });
      }

      /* ---------------- Policy tab ---------------- */
      function renderPolicy() {
        content.innerHTML = '';
        var policy = U.getPolicy();
        var layout = h('div',
          'display:grid;grid-template-columns:minmax(320px,1fr) minmax(300px,1fr);gap:14px;align-items:start;',
          null, content);
        var card = h('div', CARD, null, layout);
        h('div', 'font-size:16px;font-weight:700;', '⚙️ 安全政策', card);
        h('div', MUTED + 'margin-top:3px;',
          '示意：所有政策僅在本機瀏覽器生效，沒有伺服器強制執行。', card);
        var fields = [
          ['maxFailedAttempts', '登入失敗鎖定門檻（次）'],
          ['lockoutMinutes', '帳號鎖定時間（分鐘）'],
          ['sessionHours', '工作階段有效時間（小時）'],
          ['passwordExpiryDays', '密碼有效天數（0 = 永不過期）'],
          ['minPasswordLength', '密碼最短長度'],
          ['autoLockMinutes', '閒置自動鎖定（分鐘，0 = 關閉）'],
          ['auditCap', '稽核紀錄保留上限（筆）'],
          ['historyCap', '登入紀錄保留上限（筆）']
        ];
        var inputs = {};
        fields.forEach(function (f) {
          h('label', LABEL, f[1], card);
          var i = textInput(card, '', String(policy[f[0]]), 'number');
          i.min = '0';
          inputs[f[0]] = i;
        });
        var guestEnabled = checkInput(card, '允許訪客登入', policy.guestEnabled);
        var formMsg = msgBox(card);
        btn('💾 儲存政策', card, function () {
          var patch = { guestEnabled: guestEnabled.checked };
          fields.forEach(function (f) { patch[f[0]] = Number(inputs[f[0]].value); });
          var r = U.setPolicy(patch);
          formMsg.show(r.ok ? '安全政策已更新' : r.error, r.ok);
          if (r.ok) renderHeader();
        }, BTN_PRIMARY + 'margin-top:10px;');

        var side = h('div', 'display:flex;flex-direction:column;gap:12px;', null, layout);
        var exportCard = h('div', CARD, null, side);
        h('div', 'font-weight:700;', '📦 匯出 / 匯入使用者資料', exportCard);
        h('div', MUTED + 'margin:4px 0 8px;',
          '預設匯出不含密碼雜湊；勾選後檔案將包含雜湊值，請妥善保管。', exportCard);
        var includeHashes = checkInput(exportCard, '包含密碼/PIN 雜湊（敏感）', false);
        var exportRow = h('div', 'display:flex;gap:8px;flex-wrap:wrap;', null, exportCard);
        btn('⬇️ 下載 JSON', exportRow, function () {
          downloadText('kavalan-users.json',
            U.exportUsers({ includeHashes: includeHashes.checked }));
        });
        btn('💾 存到 /home/user/users.json', exportRow, function () {
          try {
            fsWrite('/home/user/users.json',
              U.exportUsers({ includeHashes: includeHashes.checked }));
            notify('已儲存', '/home/user/users.json', '💾');
          } catch (e) { notify('儲存失敗', String(e.message || e), '⚠️'); }
        });
        h('label', LABEL, '匯入 JSON（貼上內容，已存在的使用者會略過）', exportCard);
        var importArea = h('textarea', INPUT + 'width:100%;height:90px;font-family:monospace;font-size:11px;', null, exportCard);
        var importAcls = checkInput(exportCard, '同時匯入 ACL 規則', false);
        var importMsg = msgBox(exportCard);
        btn('⬆️ 匯入', exportCard, function () {
          var r = U.importUsers(importArea.value, { importAcls: importAcls.checked });
          importMsg.show(r.ok
            ? '匯入完成：新增 ' + r.created + '、略過 ' + r.skipped +
              (r.errors.length ? '；錯誤：' + r.errors.join('；') : '')
            : r.error, r.ok);
          if (r.ok) setTimeout(render, 600);
        });

        var dangerCard = h('div', CARD, null, side);
        h('div', 'font-weight:700;color:#e03131;', '⚠️ 重設', dangerCard);
        h('div', MUTED + 'margin:4px 0 8px;',
          '將使用者、群組、ACL、紀錄全部還原為預設值（admin/user/guest）。', dangerCard);
        var dangerBox = h('div', null, null, dangerCard);
        btn('↩️ 重設所有帳號資料', dangerBox, function () {
          confirmInline(dangerBox, '確定要重設嗎？自訂使用者與權限將全部消失。',
            '確定重設', function () {
              U.resetAll();
              state.selectedUser = null;
              notify('已重設', '帳號資料已還原為預設值', '↩️');
              render();
            });
          btn('取消', dangerBox.lastChild, render);
        }, BTN_DANGER);
      }

      function render() {
        renderHeader();
        if (state.tab === 'groups') renderGroups();
        else if (state.tab === 'acl') renderAcl();
        else if (state.tab === 'files') renderFiles();
        else if (state.tab === 'audit') renderAudit();
        else if (state.tab === 'history') renderHistory();
        else if (state.tab === 'policy') renderPolicy();
        else renderUsers();
      }
      render();
    }
  });

  /* ================================================================== */
  /* Shared login / lock visuals                                         */
  /* ================================================================== */

  var WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  function bigClock(parent, small) {
    var wrap = h('div', 'text-align:center;color:#fff;', null, parent);
    var time = h('div',
      'font-size:' + (small ? 44 : 72) + 'px;font-weight:200;letter-spacing:2px;' +
      'text-shadow:0 2px 18px rgba(0,0,0,.45);line-height:1.05;', '', wrap);
    var date = h('div',
      'font-size:' + (small ? 14 : 17) + 'px;opacity:.92;text-shadow:0 1px 8px rgba(0,0,0,.5);',
      '', wrap);
    function tick() {
      var d = new Date();
      time.textContent = pad2(d.getHours()) + ':' + pad2(d.getMinutes()) +
        ':' + pad2(d.getSeconds());
      date.textContent = d.getFullYear() + ' 年 ' + (d.getMonth() + 1) + ' 月 ' +
        d.getDate() + ' 日　' + WEEKDAYS[d.getDay()];
    }
    tick();
    var timer = setInterval(tick, 1000);
    return {
      stop: function () { clearInterval(timer); }
    };
  }
  function gradientBackdrop(body) {
    body.innerHTML = '';
    body.setAttribute('style',
      'height:100%;overflow:auto;box-sizing:border-box;color:#fff;' +
      'background:linear-gradient(150deg,#1b2a4a 0%,#2b4c7e 38%,#4f8cff 72%,#9775fa 100%);' +
      'font-size:14px;');
    return body;
  }
  function glassCard(parent, width) {
    return h('div',
      'width:min(' + (width || 420) + 'px,92vw);margin:18px auto;padding:24px 26px;' +
      'border-radius:18px;background:rgba(10,18,36,.55);' +
      'border:1px solid rgba(255,255,255,.28);backdrop-filter:blur(10px);' +
      'box-shadow:0 18px 50px rgba(0,0,0,.4);box-sizing:border-box;',
      null, parent);
  }
  var GLASS_INPUT = 'width:100%;padding:10px 13px;border-radius:10px;' +
    'border:1px solid rgba(255,255,255,.4);background:rgba(255,255,255,.13);' +
    'color:#fff;font-size:15px;box-sizing:border-box;outline:none;';
  var GLASS_BTN = 'padding:10px 16px;border-radius:10px;border:1px solid rgba(255,255,255,.45);' +
    'background:rgba(255,255,255,.16);color:#fff;cursor:pointer;font-size:14px;';
  var GLASS_PRIMARY = GLASS_BTN + 'background:#4f8cff;border-color:#4f8cff;font-weight:700;';

  // Numeric PIN pad; calls onChange(value) and onSubmit() at max length/enter.
  function pinPad(parent, onChange, onSubmit) {
    var value = '';
    var dots = h('div',
      'display:flex;gap:10px;justify-content:center;margin:12px 0;min-height:16px;',
      null, parent);
    function paint() {
      dots.innerHTML = '';
      var count = Math.max(4, value.length);
      for (var i = 0; i < count; i++) {
        h('span',
          'width:14px;height:14px;border-radius:50%;border:2px solid rgba(255,255,255,.75);' +
          'background:' + (i < value.length ? '#fff' : 'transparent') + ';',
          null, dots);
      }
      onChange(value);
    }
    var grid = h('div',
      'display:grid;grid-template-columns:repeat(3,64px);gap:9px;justify-content:center;',
      null, parent);
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'].forEach(function (key) {
      var b = btn(key, grid, function () {
        if (key === 'C') value = '';
        else if (key === '⌫') value = value.slice(0, -1);
        else if (value.length < 6) value += key;
        paint();
      }, 'height:52px;border-radius:50%;border:1px solid rgba(255,255,255,.4);' +
         'background:rgba(255,255,255,.13);color:#fff;font-size:19px;cursor:pointer;');
      b.title = key === 'C' ? '清除' : (key === '⌫' ? '刪除一位' : key);
    });
    paint();
    return {
      get: function () { return value; },
      clear: function () { value = ''; paint(); }
    };
  }

  /* ================================================================== */
  /* App 2: 登入畫面 (os2-login)                                          */
  /* ================================================================== */

  KOS.registerApp({
    id: 'os2-login',
    name: '登入畫面',
    icon: '🔐',
    category: '系統',
    width: 720,
    height: 680,
    single: true,
    open: function (args, win) {
      args = args || {};
      var body = gradientBackdrop(win.body);
      var top = h('div', 'padding:26px 16px 0;', null, body);
      var clock = bigClock(top, true);
      var card = glassCard(body, 460);
      var timers = [];
      if (win.onClose) {
        win.onClose(function () {
          clock.stop();
          timers.forEach(clearInterval);
        });
      }

      var users = U.listUsers({ enabledOnly: true });
      var current = U.currentUser();
      var selected = args.username ||
        (current && current.username) ||
        (users.filter(function (u) { return u.role !== 'guest'; })[0] || {}).username ||
        'user';
      var mode = 'password'; // 'password' | 'pin'

      function selectedUser() {
        return U.getUser(selected) || users[0] || null;
      }

      function render() {
        users = U.listUsers({ enabledOnly: true });
        card.innerHTML = '';
        timers.forEach(clearInterval);
        timers = [];
        var user = selectedUser();
        if (!user) {
          h('div', 'text-align:center;', '沒有可登入的使用者。', card);
          return;
        }
        selected = user.username;

        if (current && current.username === user.username && !args.force) {
          var already = h('div', 'text-align:center;', null, card);
          avatarBadge(already, current, 76).style.margin = '0 auto';
          h('div', 'font-size:20px;font-weight:700;margin-top:10px;',
            '已登入為 ' + current.displayName, already);
          h('div', 'opacity:.8;font-size:13px;margin-top:3px;',
            current.username + '・' + current.roleLabel, already);
          var row = h('div',
            'display:flex;gap:9px;justify-content:center;margin-top:18px;flex-wrap:wrap;',
            null, already);
          btn('👥 管理帳號', row, function () { KOS.openApp('os2-accounts'); }, GLASS_BTN);
          btn('🔒 鎖定畫面', row, function () {
            U.lock('manual');
            if (win.close) win.close();
            KOS.openApp('os2-lock');
          }, GLASS_BTN);
          btn('登出', row, function () {
            U.logout();
            current = null;
            render();
          }, GLASS_BTN);
          h('div', 'opacity:.65;font-size:12px;margin-top:16px;',
            '或在下方切換其他使用者登入：', already);
        }

        h('div', 'text-align:center;font-size:13px;opacity:.85;margin:6px 0 10px;',
          '選擇使用者', card);
        var picker = h('div',
          'display:flex;gap:12px;justify-content:center;flex-wrap:wrap;', null, card);
        users.forEach(function (u) {
          var cell = h('button',
            'background:transparent;border:none;color:#fff;cursor:pointer;' +
            'display:flex;flex-direction:column;align-items:center;gap:5px;' +
            'padding:7px 9px;border-radius:14px;opacity:' +
            (u.username === selected ? '1' : '.62') + ';' +
            (u.username === selected
              ? 'background:rgba(255,255,255,.16);box-shadow:inset 0 0 0 1px rgba(255,255,255,.45);'
              : ''),
            null, picker);
          cell.type = 'button';
          avatarBadge(cell, u, 58);
          h('span', 'font-size:13px;font-weight:' +
            (u.username === selected ? '700' : '400') + ';', u.displayName, cell);
          h('span', 'font-size:11px;opacity:.75;', u.roleLabel, cell);
          cell.addEventListener('click', function () {
            selected = u.username;
            mode = 'password';
            render();
          });
        });

        var form = h('div', 'margin-top:18px;', null, card);
        var msg = h('div',
          'display:none;margin-bottom:10px;padding:9px 12px;border-radius:9px;' +
          'background:rgba(224,49,49,.28);border:1px solid rgba(255,135,135,.6);font-size:13px;',
          null, form);
        function showError(text) {
          msg.style.display = 'block';
          msg.textContent = text;
          card.animate && card.animate(
            [{ transform: 'translateX(0)' }, { transform: 'translateX(-7px)' },
             { transform: 'translateX(7px)' }, { transform: 'translateX(0)' }],
            { duration: 260 });
        }

        var lock = U.lockoutStatus(user.username);
        if (lock.locked) {
          var lockBox = h('div',
            'text-align:center;padding:16px 8px;', null, form);
          h('div', 'font-size:36px;', '🔒', lockBox);
          var countdown = h('div', 'font-size:15px;margin-top:6px;', '', lockBox);
          function paintCountdown() {
            var st = U.lockoutStatus(user.username);
            if (!st.locked) { render(); return; }
            countdown.textContent = '「' + user.displayName + '」因登入失敗次數過多已鎖定，' +
              fmtDuration(st.remainingMs) + ' 後可再試。';
          }
          paintCountdown();
          timers.push(setInterval(paintCountdown, 1000));
          return;
        }

        if (user.role === 'guest') {
          h('div', 'text-align:center;opacity:.88;font-size:13px;margin-bottom:12px;',
            '訪客模式為唯讀：可瀏覽公開區域，不可寫入或管理。', form);
          btn('👀 以訪客身分進入', form, function () {
            var r = U.loginGuest();
            if (!r.ok) { showError(r.error); return; }
            succeed(r);
          }, GLASS_PRIMARY + 'width:100%;');
          return;
        }

        var modeRow = h('div',
          'display:flex;gap:8px;justify-content:center;margin-bottom:12px;', null, form);
        btn('🔑 密碼', modeRow, function () { mode = 'password'; render(); },
          GLASS_BTN + (mode === 'password' ? 'background:#4f8cff;border-color:#4f8cff;font-weight:700;' : ''));
        var pinBtn = btn('🔢 PIN', modeRow, function () {
          if (!user.hasPin) {
            showError('此使用者尚未設定 PIN，請先以密碼登入後到「使用者帳號」設定。');
            return;
          }
          mode = 'pin';
          render();
        }, GLASS_BTN + (mode === 'pin' ? 'background:#4f8cff;border-color:#4f8cff;font-weight:700;' : ''));
        if (!user.hasPin) pinBtn.style.opacity = '.55';

        if (mode === 'pin') {
          var pad = pinPad(form, function () {}, function () {});
          btn('以 PIN 登入', form, function () {
            var r = U.loginWithPin(user.username, pad.get());
            if (!r.ok) { showError(r.error); pad.clear(); maybeLockout(r); return; }
            succeed(r);
          }, GLASS_PRIMARY + 'width:100%;margin-top:14px;');
        } else {
          var pw = h('input', GLASS_INPUT, null, form);
          pw.type = 'password';
          pw.placeholder = user.hasPassword ? '輸入 ' + user.displayName + ' 的密碼' : '此帳號無密碼，直接登入';
          pw.autocomplete = 'current-password';
          var showRow = h('label',
            'display:flex;gap:6px;align-items:center;font-size:12px;opacity:.85;margin-top:8px;cursor:pointer;',
            null, form);
          var showCheck = h('input', null, null, showRow);
          showCheck.type = 'checkbox';
          h('span', null, '顯示密碼', showRow);
          showCheck.addEventListener('change', function () {
            pw.type = showCheck.checked ? 'text' : 'password';
            pw.focus();
          });
          function submit() {
            var r = U.login(user.username, pw.value);
            if (!r.ok) {
              showError(r.error + (r.attemptsLeft != null && r.attemptsLeft > 0
                ? '（還可嘗試 ' + r.attemptsLeft + ' 次）' : ''));
              pw.value = '';
              pw.focus();
              maybeLockout(r);
              return;
            }
            succeed(r);
          }
          pw.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter') submit();
          });
          btn('登入 →', form, submit, GLASS_PRIMARY + 'width:100%;margin-top:13px;');
          setTimeout(function () { pw.focus(); }, 60);
        }

        function maybeLockout(r) {
          if (r && r.code === 'locked-out') setTimeout(render, 900);
        }
        function succeed(r) {
          current = r.user;
          settingSet('username', r.user.username);
          if (r.mustChangePassword || r.passwordExpired) {
            notify('密碼需要更新',
              r.mustChangePassword ? '管理員要求你變更密碼' : '你的密碼已過期，請盡快變更',
              '🔑');
          }
          if (args.returnTo) KOS.openApp(args.returnTo);
          if (win.close) win.close();
        }

        var policy = U.getPolicy();
        if (policy.guestEnabled && user.role !== 'guest') {
          btn('👀 訪客進入（唯讀）', form, function () {
            var r = U.loginGuest();
            if (!r.ok) { showError(r.error); return; }
            succeed(r);
          }, GLASS_BTN + 'width:100%;margin-top:9px;');
        }
        h('div', 'text-align:center;opacity:.6;font-size:11px;margin-top:15px;',
          '示意：帳號與密碼雜湊僅存於本機瀏覽器，無伺服器驗證。' +
          '預設 admin/admin、user/user。', form);
      }
      render();
    }
  });

  /* ================================================================== */
  /* App 3: 鎖定畫面 (os2-lock)                                           */
  /* ================================================================== */

  KOS.registerApp({
    id: 'os2-lock',
    name: '鎖定畫面',
    icon: '🔒',
    category: '系統',
    width: 720,
    height: 680,
    single: true,
    open: function (args, win) {
      args = args || {};
      var body = gradientBackdrop(win.body);
      var top = h('div', 'padding:34px 16px 0;', null, body);
      var clock = bigClock(top, false);
      var card = glassCard(body, 430);
      var timers = [];
      if (win.onClose) {
        win.onClose(function () {
          clock.stop();
          timers.forEach(clearInterval);
        });
      }

      // Opening the lock app locks the session (unless already locked).
      var cur = U.currentUser();
      if (cur && !U.isLocked()) U.lock(args.reason || 'manual');

      var mode = 'password';

      function render() {
        card.innerHTML = '';
        timers.forEach(clearInterval);
        timers = [];
        cur = U.currentUser();
        var info = U.lockInfo();
        var user = cur || (info.username ? U.getUser(info.username) : null);

        if (!user) {
          h('div', 'text-align:center;font-size:34px;', '🔐', card);
          h('div', 'text-align:center;margin:10px 0 16px;',
            '目前沒有登入中的工作階段。', card);
          btn('前往登入畫面', card, function () {
            if (win.close) win.close();
            KOS.openApp('os2-login');
          }, GLASS_PRIMARY + 'width:100%;');
          return;
        }

        var head = h('div', 'text-align:center;', null, card);
        avatarBadge(head, user, 84).style.margin = '0 auto';
        h('div', 'font-size:21px;font-weight:700;margin-top:11px;',
          user.displayName, head);
        h('div', 'opacity:.82;font-size:13px;margin-top:2px;',
          user.username + '・' + user.roleLabel +
          (info.lockedAt ? '・鎖定於 ' + fmtDateTime(info.lockedAt) : ''), head);
        if (info.autoLockMinutes) {
          h('div', 'opacity:.65;font-size:12px;margin-top:3px;',
            '閒置自動鎖定：' + info.autoLockMinutes + ' 分鐘', head);
        }

        var form = h('div', 'margin-top:18px;', null, card);
        var msg = h('div',
          'display:none;margin-bottom:10px;padding:9px 12px;border-radius:9px;' +
          'background:rgba(224,49,49,.28);border:1px solid rgba(255,135,135,.6);font-size:13px;',
          null, form);
        function showError(text) {
          msg.style.display = 'block';
          msg.textContent = text;
          card.animate && card.animate(
            [{ transform: 'translateX(0)' }, { transform: 'translateX(-7px)' },
             { transform: 'translateX(7px)' }, { transform: 'translateX(0)' }],
            { duration: 260 });
        }
        function succeed() {
          notify('已解除鎖定', '歡迎回來，' + user.displayName, '🔓');
          if (win.close) win.close();
        }

        var lock = U.lockoutStatus(user.username);
        if (lock.locked) {
          var lockBox = h('div', 'text-align:center;padding:14px 6px;', null, form);
          h('div', 'font-size:34px;', '⏳', lockBox);
          var countdown = h('div', 'margin-top:6px;', '', lockBox);
          function paintCountdown() {
            var st = U.lockoutStatus(user.username);
            if (!st.locked) { render(); return; }
            countdown.textContent = '嘗試次數過多，' + fmtDuration(st.remainingMs) +
              ' 後可再解鎖。';
          }
          paintCountdown();
          timers.push(setInterval(paintCountdown, 1000));
        } else if (user.role === 'guest') {
          h('div', 'text-align:center;opacity:.88;margin-bottom:12px;',
            '訪客工作階段已鎖定。', form);
          btn('👀 繼續以訪客身分瀏覽', form, function () {
            var r = U.unlock('');
            if (!r.ok) { showError(r.error); return; }
            succeed();
          }, GLASS_PRIMARY + 'width:100%;');
        } else {
          var modeRow = h('div',
            'display:flex;gap:8px;justify-content:center;margin-bottom:12px;', null, form);
          btn('🔑 密碼', modeRow, function () { mode = 'password'; render(); },
            GLASS_BTN + (mode === 'password' ? 'background:#4f8cff;border-color:#4f8cff;font-weight:700;' : ''));
          var pinBtn = btn('🔢 PIN', modeRow, function () {
            if (!user.hasPin) {
              showError('此使用者尚未設定 PIN，請以密碼解鎖。');
              return;
            }
            mode = 'pin';
            render();
          }, GLASS_BTN + (mode === 'pin' ? 'background:#4f8cff;border-color:#4f8cff;font-weight:700;' : ''));
          if (!user.hasPin) pinBtn.style.opacity = '.55';

          if (mode === 'pin') {
            var pad = pinPad(form, function () {}, function () {});
            btn('🔓 以 PIN 解鎖', form, function () {
              var r = U.unlock(pad.get(), { method: 'pin' });
              if (!r.ok) {
                showError(r.error + (r.attemptsLeft != null && r.attemptsLeft > 0
                  ? '（還可嘗試 ' + r.attemptsLeft + ' 次）' : ''));
                pad.clear();
                if (r.code === 'locked-out') setTimeout(render, 900);
                return;
              }
              succeed();
            }, GLASS_PRIMARY + 'width:100%;margin-top:14px;');
          } else {
            var pw = h('input', GLASS_INPUT, null, form);
            pw.type = 'password';
            pw.placeholder = '輸入密碼以解鎖';
            pw.autocomplete = 'current-password';
            function submit() {
              var r = U.unlock(pw.value, { method: 'password' });
              if (!r.ok) {
                showError(r.error + (r.attemptsLeft != null && r.attemptsLeft > 0
                  ? '（還可嘗試 ' + r.attemptsLeft + ' 次）' : ''));
                pw.value = '';
                pw.focus();
                if (r.code === 'locked-out') setTimeout(render, 900);
                return;
              }
              succeed();
            }
            pw.addEventListener('keydown', function (ev) {
              if (ev.key === 'Enter') submit();
            });
            btn('🔓 解鎖', form, submit, GLASS_PRIMARY + 'width:100%;margin-top:13px;');
            setTimeout(function () { pw.focus(); }, 60);
          }
        }

        var switchRow = h('div',
          'display:flex;gap:9px;justify-content:center;margin-top:16px;flex-wrap:wrap;',
          null, card);
        btn('🔄 切換使用者', switchRow, function () {
          if (win.close) win.close();
          KOS.openApp('os2-login', { force: true });
        }, GLASS_BTN);
        btn('登出', switchRow, function () {
          U.logout();
          if (win.close) win.close();
          KOS.openApp('os2-login');
        }, GLASS_BTN);
        h('div', 'text-align:center;opacity:.6;font-size:11px;margin-top:14px;',
          '示意鎖定畫面：僅遮蔽此視窗，其他視窗仍可操作（純前端限制）。', card);
      }
      render();
    }
  });
})();
