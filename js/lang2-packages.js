// WhiskyBoss Lang 2.0 — 套件管理與模組系統（lang2-packages）
// Registry 為本機模擬（示意）：所有套件、版本、下載數皆為虛構示意資料，
// 不會連線到任何真實 registry。安裝會把套件檔案寫入 VFS
// /home/user/.kavalan/packages/<name>/，並維護 kavalan-lock.json。
// Headless 安全：無 DOM 需求；KOS.fs / KOS.lang 不存在時自動降級
// （記憶體 FS / 回傳 bundle 原始碼），可在 Node vm 中直接載入測試。
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';

  KOS.lang2 = KOS.lang2 || {};

  var REGISTRY_LABEL = 'WhiskyBoss Registry（本機模擬，示意）';
  var PACKAGES_ROOT = '/home/user/.kavalan/packages';
  var LOCK_PATH = '/home/user/.kavalan/kavalan-lock.json';
  var LOCKFILE_VERSION = 1;

  /* ================================================================
   * 小工具
   * ================================================================ */

  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }
  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function keysOf(o) { return o ? Object.keys(o) : []; }
  function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  function nowIso() { return new Date().toISOString(); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  // FNV-1a 32-bit，兩輪不同種子拼成 16 hex，作為示意 integrity 雜湊。
  function hashString(str) {
    var s = String(str);
    function round(seed) {
      var h = seed >>> 0;
      for (var i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i) & 0xff;
        h = Math.imul(h, 0x01000193) >>> 0;
        h ^= (s.charCodeAt(i) >> 8) & 0xff;
        h = Math.imul(h, 0x01000193) >>> 0;
      }
      return ('00000000' + h.toString(16)).slice(-8);
    }
    return round(0x811c9dc5) + round(0x01000193 ^ 0x9e3779b9);
  }
  function integrityOf(text) { return 'fnv1a-' + hashString(text); }

  function byteLength(str) {
    var s = String(str), n = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; }
      else n += 3;
    }
    return n;
  }
  function formatBytes(n) {
    if (!isFinite(n) || n < 0) return '未知';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }
  function formatDownloads(n) {
    if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + ' 萬';
    return String(n);
  }

  /* ================================================================
   * 路徑工具（POSIX 風格，與 VFS 一致）
   * ================================================================ */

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
  function joinPath() {
    var parts = [];
    for (var i = 0; i < arguments.length; i++) {
      if (arguments[i] == null || arguments[i] === '') continue;
      parts.push(String(arguments[i]));
    }
    return normalizePath(parts.join('/'));
  }
  function dirname(path) {
    var p = normalizePath(path);
    if (p === '/') return '/';
    var idx = p.lastIndexOf('/');
    return idx <= 0 ? '/' : p.slice(0, idx);
  }
  function basename(path) {
    var p = normalizePath(path);
    if (p === '/') return '/';
    return p.slice(p.lastIndexOf('/') + 1);
  }
  function extname(path) {
    var b = basename(path);
    var idx = b.lastIndexOf('.');
    return idx <= 0 ? '' : b.slice(idx);
  }
  // 相對路徑解析：resolveRelative('/a/b/main.kv', './lib.kv') -> '/a/b/lib.kv'
  function resolveRelative(fromFile, spec) {
    return normalizePath(dirname(fromFile) + '/' + spec);
  }
  function isSubPath(parent, child) {
    var p = normalizePath(parent), c = normalizePath(child);
    return c === p || c.indexOf(p === '/' ? '/' : p + '/') === 0;
  }

  /* ================================================================
   * 記憶體 FS（KOS.fs 不存在時的 fallback，介面對齊 VFS）
   * ================================================================ */

  function fsError(code, message) {
    var e = new Error(message);
    e.code = code;
    return e;
  }

  function createMemoryFS(seedFiles) {
    var nodes = {}; // path -> {type:'dir'|'file', content, mtime}
    nodes['/'] = { type: 'dir', content: '', mtime: Date.now() };
    nodes['/home'] = { type: 'dir', content: '', mtime: Date.now() };
    nodes['/home/user'] = { type: 'dir', content: '', mtime: Date.now() };

    function ensureParents(path) {
      var dir = dirname(path);
      if (dir === '/') return;
      var parts = dir.split('/').filter(Boolean);
      var cur = '';
      for (var i = 0; i < parts.length; i++) {
        cur += '/' + parts[i];
        if (!nodes[cur]) nodes[cur] = { type: 'dir', content: '', mtime: Date.now() };
        else if (nodes[cur].type !== 'dir') throw fsError('ENOTDIR', '不是目錄：' + cur);
      }
    }
    function statOf(path) {
      var node = nodes[path];
      if (!node) return null;
      return {
        path: path, name: basename(path), type: node.type,
        size: node.type === 'file' ? byteLength(node.content) : 0,
        mtime: node.mtime
      };
    }

    var api = {
      isMemoryFS: true,
      exists: function (path) { return !!nodes[normalizePath(path)]; },
      stat: function (path) { return statOf(normalizePath(path)); },
      read: function (path) {
        var p = normalizePath(path);
        var node = nodes[p];
        if (!node) throw fsError('ENOENT', '檔案不存在：' + p);
        if (node.type === 'dir') throw fsError('EISDIR', '是目錄，無法讀取：' + p);
        return node.content;
      },
      write: function (path, content) {
        var p = normalizePath(path);
        if (p === '/') throw fsError('EISDIR', '無法寫入根目錄');
        if (nodes[p] && nodes[p].type === 'dir') throw fsError('EISDIR', '是目錄，無法寫入：' + p);
        ensureParents(p);
        nodes[p] = { type: 'file', content: content == null ? '' : String(content), mtime: Date.now() };
        return statOf(p);
      },
      mkdir: function (path, parents) {
        var p = normalizePath(path);
        if (nodes[p]) throw fsError('EEXIST', '路徑已存在：' + p);
        if (parents) ensureParents(p + '/.keep');
        else if (!nodes[dirname(p)]) throw fsError('ENOENT', '父目錄不存在：' + dirname(p));
        nodes[p] = { type: 'dir', content: '', mtime: Date.now() };
        return statOf(p);
      },
      list: function (path) {
        var p = normalizePath(path == null ? '/home/user' : path);
        var node = nodes[p];
        if (!node) throw fsError('ENOENT', '目錄不存在：' + p);
        if (node.type !== 'dir') throw fsError('ENOTDIR', '不是目錄：' + p);
        var prefix = p === '/' ? '/' : p + '/';
        var seen = {}, entries = [];
        keysOf(nodes).forEach(function (k) {
          if (k === p || k.indexOf(prefix) !== 0) return;
          var rest = k.slice(prefix.length);
          var first = rest.split('/')[0];
          if (!first || seen[first]) return;
          seen[first] = true;
          var childPath = prefix + first;
          var child = nodes[childPath];
          entries.push({
            name: first, type: child ? child.type : 'dir',
            size: child && child.type === 'file' ? byteLength(child.content) : 0,
            mtime: child ? child.mtime : 0, path: childPath
          });
        });
        entries.sort(function (a, b) {
          if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
          return a.name < b.name ? -1 : 1;
        });
        return entries;
      },
      rm: function (path, recursive) {
        var p = normalizePath(path);
        if (p === '/') throw fsError('EINVAL', '拒絕刪除根目錄');
        if (!nodes[p]) throw fsError('ENOENT', '路徑不存在：' + p);
        var prefix = p + '/';
        var children = keysOf(nodes).filter(function (k) { return k.indexOf(prefix) === 0; });
        if (nodes[p].type === 'dir' && children.length && !recursive) {
          throw fsError('ENOTEMPTY', '目錄不是空的（需要 recursive）：' + p);
        }
        children.forEach(function (k) { delete nodes[k]; });
        delete nodes[p];
        return true;
      },
      // 測試/除錯用：傾印全部檔案路徑
      dumpPaths: function () {
        return keysOf(nodes).sort();
      }
    };

    if (isPlainObject(seedFiles)) {
      keysOf(seedFiles).forEach(function (p) { api.write(p, seedFiles[p]); });
    }
    return api;
  }

  var memoryFS = createMemoryFS();
  var forcedFS = null;

  // 取得可用 FS：opts.fs > setFS 指定的 > KOS.fs > 記憶體 fallback。
  function getFS(opts) {
    if (opts && opts.fs) return opts.fs;
    if (forcedFS) return forcedFS;
    var fs = KOS.fs;
    if (fs && typeof fs.read === 'function' && typeof fs.write === 'function' &&
        typeof fs.exists === 'function') {
      try {
        fs.exists('/');
        return fs;
      } catch (e) { /* KOS.fs 尚未就緒，降級記憶體 FS */ }
    }
    return memoryFS;
  }
  function setFS(fs) { forcedFS = fs || null; return getFS(); }
  function usingMemoryFS(opts) { return getFS(opts) === memoryFS; }

  /* ---- FS 介面正規化（容忍不同實作的差異） ---- */

  function fsExists(fs, path) {
    try { return !!fs.exists(path); } catch (e) { return false; }
  }
  function fsStat(fs, path) {
    if (typeof fs.stat !== 'function') return fsExists(fs, path) ? { path: path, type: 'file' } : null;
    try { return fs.stat(path); } catch (e) { return null; }
  }
  function fsEnsureDir(fs, path) {
    var p = normalizePath(path);
    if (p === '/' || fsExists(fs, p)) return p;
    if (typeof fs.mkdir === 'function') {
      try { fs.mkdir(p, true); return p; } catch (e) {
        if (fsExists(fs, p)) return p;
        // parents 參數不被支援時逐層建立
        var parts = p.split('/').filter(Boolean);
        var cur = '';
        for (var i = 0; i < parts.length; i++) {
          cur += '/' + parts[i];
          if (!fsExists(fs, cur)) fs.mkdir(cur);
        }
        return p;
      }
    }
    return p;
  }
  function fsWriteFile(fs, path, content) {
    var p = normalizePath(path);
    fsEnsureDir(fs, dirname(p));
    return fs.write(p, String(content));
  }
  function fsReadFile(fs, path) {
    return fs.read(normalizePath(path));
  }
  function fsReadMaybe(fs, path) {
    var p = normalizePath(path);
    if (!fsExists(fs, p)) return null;
    try { return fs.read(p); } catch (e) { return null; }
  }
  function fsList(fs, path) {
    if (typeof fs.list !== 'function') return [];
    try {
      var entries = fs.list(path) || [];
      return entries.map(function (e) {
        if (typeof e === 'string') return { name: e, type: 'file', path: joinPath(path, e) };
        return {
          name: e.name, type: e.type || 'file', size: e.size || 0,
          mtime: e.mtime || 0, path: e.path || joinPath(path, e.name)
        };
      });
    } catch (e) { return []; }
  }
  function fsRemoveRecursive(fs, path) {
    var p = normalizePath(path);
    if (!fsExists(fs, p)) return false;
    if (typeof fs.rm === 'function') {
      try { fs.rm(p, true); return true; } catch (e) { /* 落到逐檔刪除 */ }
    }
    var st = fsStat(fs, p);
    if (st && st.type === 'dir') {
      fsList(fs, p).forEach(function (e) { fsRemoveRecursive(fs, e.path); });
    }
    if (typeof fs.rm === 'function') fs.rm(p, true);
    else if (typeof fs.unlink === 'function') fs.unlink(p);
    else if (typeof fs.remove === 'function') fs.remove(p);
    return !fsExists(fs, p);
  }
  function fsWalk(fs, root, out) {
    out = out || [];
    var st = fsStat(fs, root);
    if (!st) return out;
    if (st.type !== 'dir') { out.push(normalizePath(root)); return out; }
    fsList(fs, root).forEach(function (e) {
      if (e.type === 'dir') fsWalk(fs, e.path, out);
      else out.push(e.path);
    });
    return out;
  }

  /* ================================================================
   * Semver：解析、比較、範圍（^ ~ >= <= > < =、hyphen、x-range、||）
   * 遵循 semver.org 與 npm 的 prerelease 規則：
   * 帶 prerelease 的版本只會被「同 [major,minor,patch] 且比較子本身
   * 帶 prerelease」的範圍接受（除非 includePrerelease）。
   * ================================================================ */

  var SEMVER_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

  function parseSemver(input) {
    if (isPlainObject(input) && typeof input.major === 'number') return input;
    if (typeof input !== 'string') return null;
    var m = SEMVER_RE.exec(input.trim());
    if (!m) return null;
    return {
      major: parseInt(m[1], 10),
      minor: parseInt(m[2], 10),
      patch: parseInt(m[3], 10),
      prerelease: m[4] ? m[4].split('.').map(function (id) {
        return /^\d+$/.test(id) ? parseInt(id, 10) : id;
      }) : [],
      build: m[5] ? m[5].split('.') : [],
      raw: input.trim()
    };
  }
  function isValidSemver(input) { return parseSemver(input) !== null; }
  function formatSemver(v) {
    var p = parseSemver(v);
    if (!p) return null;
    var s = p.major + '.' + p.minor + '.' + p.patch;
    if (p.prerelease.length) s += '-' + p.prerelease.join('.');
    if (p.build && p.build.length) s += '+' + p.build.join('.');
    return s;
  }
  // 寬鬆解析："1.2" -> 1.2.0、"v1" -> 1.0.0（coerce 用途）
  function coerceSemver(input) {
    if (typeof input !== 'string') return null;
    var m = /v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9a-zA-Z.-]+))?/.exec(input.trim());
    if (!m) return null;
    return {
      major: parseInt(m[1], 10),
      minor: m[2] ? parseInt(m[2], 10) : 0,
      patch: m[3] ? parseInt(m[3], 10) : 0,
      prerelease: m[4] ? m[4].split('.').map(function (id) {
        return /^\d+$/.test(id) ? parseInt(id, 10) : id;
      }) : [],
      build: [], raw: input.trim()
    };
  }

  function comparePrerelease(a, b) {
    var pa = a.prerelease, pb = b.prerelease;
    if (!pa.length && !pb.length) return 0;
    if (!pa.length) return 1;   // 正式版 > prerelease
    if (!pb.length) return -1;
    var len = Math.max(pa.length, pb.length);
    for (var i = 0; i < len; i++) {
      if (i >= pa.length) return -1; // 較短者較小（前綴相同時）
      if (i >= pb.length) return 1;
      var x = pa[i], y = pb[i];
      if (x === y) continue;
      var xNum = typeof x === 'number', yNum = typeof y === 'number';
      if (xNum && yNum) return x < y ? -1 : 1;
      if (xNum) return -1; // 數字識別碼 < 字串識別碼
      if (yNum) return 1;
      return x < y ? -1 : 1; // ASCII 排序
    }
    return 0;
  }
  function compareSemver(a, b) {
    var pa = parseSemver(a), pb = parseSemver(b);
    if (!pa || !pb) throw new Error('無法比較無效版本：' + a + ' vs ' + b);
    if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
    if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
    if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
    return comparePrerelease(pa, pb); // build metadata 不參與排序
  }
  function semverEq(a, b) { return compareSemver(a, b) === 0; }
  function semverGt(a, b) { return compareSemver(a, b) > 0; }
  function semverGte(a, b) { return compareSemver(a, b) >= 0; }
  function semverLt(a, b) { return compareSemver(a, b) < 0; }
  function semverLte(a, b) { return compareSemver(a, b) <= 0; }
  function semverNeq(a, b) { return compareSemver(a, b) !== 0; }
  function sortSemver(versions, descending) {
    var list = (versions || []).filter(isValidSemver).slice();
    list.sort(compareSemver);
    if (descending) list.reverse();
    return list;
  }
  function incrementSemver(version, kind, prereleaseId) {
    var p = parseSemver(version);
    if (!p) return null;
    var v = { major: p.major, minor: p.minor, patch: p.patch, prerelease: [], build: [] };
    switch (kind) {
      case 'major': v.major++; v.minor = 0; v.patch = 0; break;
      case 'minor': v.minor++; v.patch = 0; break;
      case 'patch': v.patch++; break;
      case 'premajor': v.major++; v.minor = 0; v.patch = 0; v.prerelease = [prereleaseId || 'alpha', 0]; break;
      case 'preminor': v.minor++; v.patch = 0; v.prerelease = [prereleaseId || 'alpha', 0]; break;
      case 'prepatch': v.patch++; v.prerelease = [prereleaseId || 'alpha', 0]; break;
      case 'prerelease':
        if (p.prerelease.length) {
          v.prerelease = p.prerelease.slice();
          var last = v.prerelease[v.prerelease.length - 1];
          if (typeof last === 'number') v.prerelease[v.prerelease.length - 1] = last + 1;
          else v.prerelease.push(0);
        } else {
          v.patch++;
          v.prerelease = [prereleaseId || 'alpha', 0];
        }
        break;
      default: return null;
    }
    return formatSemver(v);
  }
  function diffSemver(a, b) {
    var pa = parseSemver(a), pb = parseSemver(b);
    if (!pa || !pb) return null;
    if (compareSemver(pa, pb) === 0) return null;
    var hi = compareSemver(pa, pb) > 0 ? pa : pb;
    var lo = hi === pa ? pb : pa;
    if (hi.major !== lo.major) return hi.prerelease.length ? 'premajor' : 'major';
    if (hi.minor !== lo.minor) return hi.prerelease.length ? 'preminor' : 'minor';
    if (hi.patch !== lo.patch) return hi.prerelease.length ? 'prepatch' : 'patch';
    return 'prerelease';
  }

  /* ---- 範圍解析 ---- */

  function makeVersion(major, minor, patch, prerelease) {
    return {
      major: major, minor: minor, patch: patch,
      prerelease: prerelease || [], build: [], raw: null
    };
  }
  function comparator(op, version, raw) {
    return { op: op, version: version, raw: raw || (op + formatSemver(version)) };
  }
  var ANY_COMPARATOR = function () { return comparator('>=', makeVersion(0, 0, 0), '*'); };

  // 單一比較子展開成 1~2 個基本比較子；回傳 null 表示格式錯誤。
  function expandComparator(token) {
    var t = token.trim();
    if (t === '' || t === '*' || t === 'x' || t === 'X') return [ANY_COMPARATOR()];
    var m = /^(>=|<=|>|<|=|\^|~)?\s*v?(\d+|x|X|\*)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?(?:-([0-9a-zA-Z.-]+))?(?:\+[0-9a-zA-Z.-]+)?$/.exec(t);
    if (!m) return null;
    var op = m[1] || '';
    var isX = function (s) { return s === undefined || s === 'x' || s === 'X' || s === '*'; };
    var majorX = isX(m[2]), minorX = isX(m[3]), patchX = isX(m[4]);
    var major = majorX ? 0 : parseInt(m[2], 10);
    var minor = minorX ? 0 : parseInt(m[3], 10);
    var patch = patchX ? 0 : parseInt(m[4], 10);
    var pre = m[5] ? m[5].split('.').map(function (id) {
      return /^\d+$/.test(id) ? parseInt(id, 10) : id;
    }) : [];
    var base = makeVersion(major, minor, patch, pre);

    if (majorX) {
      // *、x、>=* 等；<* 依 npm 語意永遠不成立，用 <0.0.0-0 表達
      if (op === '<' || op === '>') {
        return [comparator('<', makeVersion(0, 0, 0, [0]), t)];
      }
      return [ANY_COMPARATOR()];
    }

    if (op === '^') {
      // ^1.2.3 <2.0.0；^0.2.3 <0.3.0；^0.0.3 <0.0.4；缺位視同 x
      var upper;
      if (minorX) upper = makeVersion(major + 1, 0, 0);
      else if (patchX) upper = major === 0 ? makeVersion(0, minor + 1, 0) : makeVersion(major + 1, 0, 0);
      else if (major > 0) upper = makeVersion(major + 1, 0, 0);
      else if (minor > 0) upper = makeVersion(0, minor + 1, 0);
      else upper = makeVersion(0, 0, patch + 1);
      return [comparator('>=', base, t), comparator('<', upper)];
    }
    if (op === '~') {
      var tildeUpper = minorX ? makeVersion(major + 1, 0, 0) : makeVersion(major, minor + 1, 0);
      return [comparator('>=', base, t), comparator('<', tildeUpper)];
    }
    if (minorX || patchX) {
      // x-range 與部分版本：1、1.x、1.2、=1.2.x、>=1.2、>1.2、<=1.2、<1.2
      var low = minorX ? makeVersion(major, 0, 0) : makeVersion(major, minor, 0);
      var high = minorX ? makeVersion(major + 1, 0, 0) : makeVersion(major, minor + 1, 0);
      switch (op) {
        case '': case '=': return [comparator('>=', low, t), comparator('<', high)];
        case '>=': return [comparator('>=', low, t)];
        case '>': return [comparator('>=', high, t)];
        case '<=': return [comparator('<', high, t)];
        case '<': return [comparator('<', low, t)];
      }
    }
    return [comparator(op === '' ? '=' : op, base, t)];
  }

  // hyphen range：1.2.3 - 2.3.4 / 1.2 - 2 / 1.2.3 - 2.3
  function expandHyphen(left, right) {
    var parsePartial = function (s) {
      var m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9a-zA-Z.-]+))?$/.exec(s.trim());
      if (!m) return null;
      return {
        major: parseInt(m[1], 10),
        minor: m[2] === undefined ? null : parseInt(m[2], 10),
        patch: m[3] === undefined ? null : parseInt(m[3], 10),
        prerelease: m[4] ? m[4].split('.').map(function (id) {
          return /^\d+$/.test(id) ? parseInt(id, 10) : id;
        }) : []
      };
    };
    var lo = parsePartial(left), hi = parsePartial(right);
    if (!lo || !hi) return null;
    var out = [comparator('>=',
      makeVersion(lo.major, lo.minor || 0, lo.patch || 0, lo.prerelease), left + ' - ' + right)];
    if (hi.minor === null) out.push(comparator('<', makeVersion(hi.major + 1, 0, 0)));
    else if (hi.patch === null) out.push(comparator('<', makeVersion(hi.major, hi.minor + 1, 0)));
    else out.push(comparator('<=', makeVersion(hi.major, hi.minor, hi.patch, hi.prerelease)));
    return out;
  }

  // 解析完整範圍 -> { raw, sets: [[comparator...], ...] }（sets 之間 OR）
  function parseRange(range) {
    if (range == null) range = '*';
    var raw = String(range).trim();
    if (raw === '' || raw === 'latest') raw = '*';
    var setStrings = raw.split('||');
    var sets = [];
    for (var i = 0; i < setStrings.length; i++) {
      var s = setStrings[i].trim();
      if (s === '') { sets.push([ANY_COMPARATOR()]); continue; }
      var comparators = [];
      var hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(s);
      if (hyphen) {
        var expanded = expandHyphen(hyphen[1], hyphen[2]);
        if (!expanded) return null;
        comparators = expanded;
      } else {
        // 允許 ">= 1.2.3" 這種運算子與版本間有空白的寫法
        var tokens = s.replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1').split(/\s+/);
        for (var j = 0; j < tokens.length; j++) {
          var ex = expandComparator(tokens[j]);
          if (!ex) return null;
          comparators = comparators.concat(ex);
        }
      }
      sets.push(comparators.length ? comparators : [ANY_COMPARATOR()]);
    }
    return { raw: String(range), sets: sets };
  }
  function isValidRange(range) { return parseRange(range) !== null; }
  function formatRange(range) {
    var parsed = parseRange(range);
    if (!parsed) return null;
    return parsed.sets.map(function (set) {
      return set.map(function (c) {
        return c.raw === '*' ? '*' : c.op + formatSemver(c.version);
      }).join(' ');
    }).join(' || ');
  }

  function testComparator(version, comp) {
    var cmp = compareSemver(version, comp.version);
    switch (comp.op) {
      case '=': return cmp === 0;
      case '>': return cmp > 0;
      case '>=': return cmp >= 0;
      case '<': return cmp < 0;
      case '<=': return cmp <= 0;
    }
    return false;
  }

  function satisfies(version, range, opts) {
    var v = parseSemver(version);
    if (!v) return false;
    var parsed = isPlainObject(range) && range.sets ? range : parseRange(range);
    if (!parsed) return false;
    var includePre = !!(opts && opts.includePrerelease);
    for (var i = 0; i < parsed.sets.length; i++) {
      var set = parsed.sets[i];
      var all = true;
      for (var j = 0; j < set.length; j++) {
        if (!testComparator(v, set[j])) { all = false; break; }
      }
      if (!all) continue;
      if (v.prerelease.length && !includePre) {
        // npm prerelease 規則：集合中需有同 tuple 且帶 prerelease 的比較子
        var allowed = set.some(function (c) {
          return c.version.prerelease.length > 0 &&
            c.version.major === v.major &&
            c.version.minor === v.minor &&
            c.version.patch === v.patch;
        });
        if (!allowed) continue;
      }
      return true;
    }
    return false;
  }
  function maxSatisfying(versions, range, opts) {
    var best = null;
    (versions || []).forEach(function (v) {
      if (satisfies(v, range, opts) && (best === null || compareSemver(v, best) > 0)) best = v;
    });
    return best;
  }
  function minSatisfying(versions, range, opts) {
    var best = null;
    (versions || []).forEach(function (v) {
      if (satisfies(v, range, opts) && (best === null || compareSemver(v, best) < 0)) best = v;
    });
    return best;
  }
  function filterSatisfying(versions, range, opts) {
    return sortSemver((versions || []).filter(function (v) {
      return satisfies(v, range, opts);
    }));
  }
  // 把範圍翻成中文說明，給 UI / 衝突訊息用
  function explainRange(range) {
    var parsed = parseRange(range);
    if (!parsed) return '無效的版本範圍：「' + range + '」';
    var raw = String(range).trim();
    if (raw === '*' || raw === '' || raw === 'latest') return '任意版本（不含 prerelease）';
    return parsed.sets.map(function (set) {
      return set.map(function (c) {
        var v = formatSemver(c.version);
        switch (c.op) {
          case '>=': return c.raw === '*' ? '任意版本' : '大於等於 ' + v;
          case '>': return '大於 ' + v;
          case '<': return '小於 ' + v;
          case '<=': return '小於等於 ' + v;
          case '=': return '恰好 ' + v;
          default: return c.op + v;
        }
      }).join(' 且 ');
    }).join('，或 ');
  }
  // 兩個範圍是否有交集（以候選版本實測；無候選時用邊界粗估）
  function rangesIntersect(rangeA, rangeB, candidateVersions) {
    if (candidateVersions && candidateVersions.length) {
      return candidateVersions.some(function (v) {
        return satisfies(v, rangeA, { includePrerelease: true }) &&
               satisfies(v, rangeB, { includePrerelease: true });
      });
    }
    var a = parseRange(rangeA), b = parseRange(rangeB);
    if (!a || !b) return false;
    // 收集所有邊界版本及其相鄰版本當探針
    var probes = {};
    [a, b].forEach(function (r) {
      r.sets.forEach(function (set) {
        set.forEach(function (c) {
          probes[formatSemver(c.version)] = true;
          var up = incrementSemver(formatSemver(c.version), 'patch');
          if (up) probes[up] = true;
        });
      });
    });
    probes['0.0.0'] = true;
    probes['999.0.0'] = true;
    return keysOf(probes).some(function (v) {
      return satisfies(v, a, { includePrerelease: true }) &&
             satisfies(v, b, { includePrerelease: true });
    });
  }

/* ================================================================
* 套件目錄（示意 registry）：≥40 個虛構套件。
* 每列：[名稱, 版本清單, 最新版相依(name@range,...), 中文說明, 作者,
* 關鍵字, index.kv 的核心匯出程式碼]
* 較舊大版本自動把相依的 ^N 降為 ^(N-1)，讓解析器有真實的回溯空間。
* ================================================================ */

var CATALOG_ROWS = [
['kavalan-core', '1.0.0,1.1.0,1.2.0,2.0.0-beta.1,2.0.0', '', 'WhiskyBoss 標準核心輔助：型別判斷與斷言基礎', 'kavalan-team', 'core,util,基礎', 'export fn isNil(v) { return v == nil;}\nexport fn ensure(cond, msg) { if (!cond) { print("錯誤：" + msg); return false;} return true;}'],
['string-kit', '1.0.0,1.3.0,2.0.0,2.1.0', 'kavalan-core@^2.0.0', '字串工具：重複、補齊、截斷與大小寫轉換', 'bozo', 'string,字串,text', 'export fn repeat(s, n) { let out = ""; for (let i = 0; i < n; i += 1) { out += s;} return out;}\nexport fn padLeft(s, width, ch) { let out = s; while (len(out) < width) { out = ch + out;} return out;}'],
['array-kit', '1.0.0,1.1.0,2.0.0', 'kavalan-core@^2.0.0', '陣列工具：加總、最大值、去重與分組', 'bozo', 'array,陣列,list', 'export fn sum(xs) { let t = 0; for (let x of xs) { t += x;} return t;}\nexport fn maxOf(xs) { let m = xs[0]; for (let x of xs) { if (x > m) { m = x;}} return m;}'],
['math-kit', '1.0.0,1.2.0,1.5.0,2.0.0', '', '數學工具：夾值、線性插值與統計摘要', 'mathlab-tw', 'math,數學,統計', 'export fn clamp(x, lo, hi) { if (x < lo) { return lo;} if (x > hi) { return hi;} return x;}\nexport fn lerp(a, b, t) { return a + (b - a) * t;}'],
['date-kit', '1.0.0,1.1.0,2.0.0', 'kavalan-core@^2.0.0', '日期工具：民國年換算、星期與格式化', 'taipei-dev', 'date,日期,民國', 'export fn toRocYear(year) { return year - 1911;}\nexport fn isLeap(year) { return (year % 4 == 0 && year % 100!= 0) || year % 400 == 0;}'],
['json-kit', '1.0.0,1.4.0,2.0.0', 'string-kit@^2.0.0', 'JSON 輔助：深層複製概念與路徑取值（示意）', 'bozo', 'json,序列化', 'export fn pick(obj, key, fallback) { let v = obj[key]; if (v == nil) { return fallback;} return v;}'],
['path-kit', '1.0.0,1.1.0', 'string-kit@^2.0.0', '路徑工具：副檔名、目錄與檔名拆解', 'kavalan-team', 'path,路徑,file', 'export fn extOf(p) { let dot = -1; for (let i = 0; i < len(p); i += 1) { if (p[i] == ".") { dot = i;}} if (dot < 0) { return "";} let out = ""; for (let i = dot; i < len(p); i += 1) { out += p[i];} return out;}'],
['fs-utils', '1.0.0,1.2.0,2.0.0', 'path-kit@^1.0.0', 'VFS 輔助：樹狀列印與檔案大小格式化', 'kavalan-team', 'fs,檔案,vfs', 'export fn humanSize(n) { if (n < 1024) { return str(n) + " B";} return str(n / 1024) + " KB";}'],
['url-kit', '1.0.0,1.1.0,2.0.0', 'string-kit@^2.0.0', 'URL 工具：查詢字串組裝與編碼（示意）', 'web-tw', 'url,web,查詢', 'export fn queryString(pairs) { let out = ""; let first = true; for (let p of pairs) { if (!first) { out += "&";} out += p[0] + "=" + p[1]; first = false;} return out;}'],
['http-client', '1.0.0,1.1.0,2.0.0', 'url-kit@^2.0.0,json-kit@^2.0.0', 'HTTP 用戶端介面（示意，不實際連線）', 'web-tw', 'http,網路,api', 'export fn buildRequest(method, url) { return {method: method, url: url, headers: {}};}'],
['assert-kit', '1.0.0,1.1.0', 'kavalan-core@^1.0.0', '斷言工具：相等、真值與例外檢查', 'test-tw', 'assert,測試,test', 'export fn assertEq(a, b, label) { if (a == b) { print("通過：" + label); return true;} print("失敗：" + label); return false;}'],
['test-kit', '1.0.0,1.2.0,2.0.0', 'assert-kit@^1.0.0,string-kit@^2.0.0', '微型測試框架：describe 與結果彙總', 'test-tw', 'test,測試,框架', 'export fn runSuite(name, total, passed) { print(name + "：" + str(passed) + "/" + str(total) + " 通過"); return passed == total;}'],
['color-kit', '1.0.0,1.1.0,2.0.0', 'math-kit@^1.0.0', '色彩工具：RGB 夾值與亮度估計', 'design-tw', 'color,色彩,rgb', 'export fn luminance(r, g, b) { return 0.299 * r + 0.587 * g + 0.114 * b;}'],
['cli-kit', '1.0.0,1.3.0,2.0.0', 'string-kit@^2.0.0,color-kit@^2.0.0', '命令列輔助：旗標解析與說明排版', 'bozo', 'cli,命令列,terminal', 'export fn hasFlag(args, flag) { for (let a of args) { if (a == flag) { return true;}} return false;}'],
['log-kit', '1.0.0,1.1.0,2.0.0', 'color-kit@^2.0.0,date-kit@^2.0.0', '日誌工具：等級、時間戳與格式化輸出', 'ops-tw', 'log,日誌,debug', 'export fn formatLog(level, msg) { return "[" + level + "] " + msg;}'],
['config-kit', '1.0.0,1.1.0,2.0.0', 'json-kit@^2.0.0,fs-utils@^2.0.0', '設定檔載入與預設值合併（示意）', 'ops-tw', 'config,設定', 'export fn withDefault(cfg, key, fallback) { if (cfg[key] == nil) { cfg[key] = fallback;} return cfg[key];}'],
['csv-kit', '1.0.0,1.2.0', 'string-kit@^2.0.0,array-kit@^2.0.0', 'CSV 產生與欄位跳脫', 'data-tw', 'csv,資料,表格', 'export fn csvRow(cells) { let out = ""; let first = true; for (let c of cells) { if (!first) { out += ",";} out += c; first = false;} return out;}'],
['chart-kit', '1.0.0,1.5.0,2.0.0,2.2.0', 'math-kit@^2.0.0,array-kit@^2.0.0', '圖表工具：正規化、刻度與長條長度計算', 'data-tw', 'chart,圖表,視覺化', 'export fn barLength(value, maxValue, width) { if (maxValue == 0) { return 0;} return value / maxValue * width;}'],
['geo-kit', '1.0.0,1.1.0', 'math-kit@^1.0.0', '地理工具：經緯度距離粗估（示意）', 'geo-tw', 'geo,地理,地圖', 'export fn roughKm(lat1, lon1, lat2, lon2) { let dLat = (lat2 - lat1) * 111; let dLon = (lon2 - lon1) * 102; return (dLat * dLat + dLon * dLon) ** 0.5;}'],
['tw-weather', '1.0.0,1.1.0,2.0.0', 'http-client@^2.0.0,date-kit@^2.0.0', '台灣天氣資料介面（示意資料，非官方預報）', 'taipei-dev', 'weather,天氣,台灣', 'export fn describeTemp(c) { if (c >= 30) { return "炎熱";} if (c >= 20) { return "舒適";} return "涼爽";}'],
['tw-stock', '1.0.0,1.2.0,2.0.0', 'http-client@^2.0.0,chart-kit@^2.0.0', '台股報價介面（示意資料，非投資建議）', 'fin-tw', 'stock,股票,台股', 'export fn changePct(prev, now) { if (prev == 0) { return 0;} return (now - prev) / prev * 100;}'],
['whisky-notes', '1.0.0,1.1.0', 'date-kit@^1.0.0', '威士忌品飲筆記範本（未滿十八歲禁止飲酒）', 'bozo', 'whisky,筆記,品飲', 'export fn noteTitle(distillery, year) { return distillery + " " + str(year);}'],
['event-kit', '1.0.0,1.1.0,2.0.0', 'kavalan-core@^2.0.0', '事件匯流排：訂閱、發射與取消訂閱概念', 'kavalan-team', 'event,事件,pubsub', 'export fn makeBus() { let handlers = {}; return {on: fn(name, f) { handlers[name] = f;}, emit: fn(name, v) { let f = handlers[name]; if (f!= nil) { f(v);}}};}'],
['state-kit', '1.0.0,1.2.0', 'event-kit@^2.0.0', '狀態容器：get、set 與訂閱通知', 'web-tw', 'state,狀態,store', 'export fn makeStore(initial) { let value = initial; return {get: fn() { return value;}, set: fn(v) { value = v; return value;}};}'],
['queue-kit', '1.0.0,1.1.0', 'array-kit@^1.0.0', '佇列與優先佇列基礎', 'algo-tw', 'queue,佇列,資料結構', 'export fn enqueue(q, item) { q[len(q)] = item; return q;}'],
['cache-kit', '1.0.0,1.1.0,2.0.0', 'date-kit@^2.0.0', '快取工具：TTL 判斷與命中統計', 'ops-tw', 'cache,快取,ttl', 'export fn isFresh(savedAt, now, ttl) { return now - savedAt < ttl;}'],
['crypto-kit', '1.0.0,1.1.0', 'string-kit@^1.0.0', '雜湊示意工具（非密碼學安全，僅教學）', 'sec-tw', 'crypto,雜湊,hash', 'export fn simpleHash(s) { let h = 0; for (let i = 0; i < len(s); i += 1) { h = (h * 31 + i) % 1000000007;} return h;}'],
['uuid-kit', '1.0.0,1.1.0', 'crypto-kit@^1.0.0', '識別碼產生（示意，非 RFC 4122）', 'sec-tw', 'uuid,id,識別碼', 'export fn makeId(seed) { return "kv-" + str(seed * 7919 % 1000000);}'],
['validate-kit', '1.0.0,1.2.0,2.0.0', 'string-kit@^2.0.0,regex-kit@^1.0.0', '輸入驗證：必填、長度與範圍檢查', 'web-tw', 'validate,驗證,表單', 'export fn inRange(n, lo, hi) { return n >= lo && n <= hi;}'],
['regex-kit', '1.0.0,1.1.0', 'string-kit@^2.0.0', '樣式比對輔助：前綴、後綴與包含', 'algo-tw', 'regex,樣式,比對', 'export fn startsWith(s, prefix) { if (len(prefix) > len(s)) { return false;} for (let i = 0; i < len(prefix); i += 1) { if (s[i]!= prefix[i]) { return false;}} return true;}'],
['sort-kit', '1.0.0,1.1.0', 'array-kit@^1.0.0,math-kit@^1.0.0', '排序演算法教學：氣泡與插入排序', 'algo-tw', 'sort,排序,演算法', 'export fn bubbleSort(xs) { let n = len(xs); for (let i = 0; i < n; i += 1) { for (let j = 0; j + 1 < n - i; j += 1) { if (xs[j] > xs[j + 1]) { let t = xs[j]; xs[j] = xs[j + 1]; xs[j + 1] = t;}}} return xs;}'],
['graph-kit', '1.0.0,1.2.0,2.0.0', 'array-kit@^2.0.0,queue-kit@^1.0.0', '圖論工具：BFS 層級與節點計數', 'algo-tw', 'graph,圖論,bfs', 'export fn nodeCount(adj) { return len(keys(adj));}'],
['tree-kit', '1.0.0,1.1.0', 'array-kit@^1.0.0', '樹狀結構：深度與節點總數', 'algo-tw', 'tree,樹,資料結構', 'export fn depth(node) { if (node == nil) { return 0;} let best = 0; for (let c of node.children) { let d = depth(c); if (d > best) { best = d;}} return best + 1;}'],
['physics-kit', '1.0.0,1.1.0', 'math-kit@^1.0.0', '物理小工具：等加速度運動公式', 'game-tw', 'physics,物理,模擬', 'export fn distance(v0, a, t) { return v0 * t + 0.5 * a * t * t;}'],
['game-engine', '1.0.0,1.4.0,2.0.0', 'math-kit@^2.0.0,array-kit@^2.0.0,event-kit@^2.0.0', '2D 遊戲引擎核心概念：實體與更新迴圈', 'game-tw', 'game,遊戲,引擎', 'export fn makeEntity(x, y) { return {x: x, y: y, vx: 0, vy: 0};}'],
['audio-kit', '1.0.0,1.1.0', 'math-kit@^1.0.0', '音訊工具：頻率與音名換算', 'music-tw', 'audio,音訊,音樂', 'export fn freqOf(semitonesFromA4) { return 440 * (2 ** (semitonesFromA4 / 12));}'],
['image-kit', '1.0.0,1.2.0', 'color-kit@^1.0.0,math-kit@^1.0.0', '影像工具：像素灰階與尺寸縮放計算', 'design-tw', 'image,影像,像素', 'export fn gray(r, g, b) { return (r + g + b) / 3;}'],
['markdown-kit', '1.0.0,1.1.0,2.0.0', 'string-kit@^2.0.0', 'Markdown 輔助：標題與清單產生', 'docs-tw', 'markdown,文件', 'export fn heading(level, text) { let marks = ""; for (let i = 0; i < level; i += 1) { marks += "#";} return marks + " " + text;}'],
['template-kit', '1.0.0,1.1.0', 'string-kit@^2.0.0', '樣板字串組裝與佔位符概念', 'docs-tw', 'template,樣板', 'export fn greet(name, place) { return "你好，" + name + "，歡迎來到" + place + "！";}'],
['router-kit', '1.0.0,1.1.0', 'url-kit@^1.0.0', '路由比對：路徑段拆解', 'web-tw', 'router,路由,web', 'export fn segments(path) { let out = []; let cur = ""; for (let i = 0; i < len(path); i += 1) { if (path[i] == "/") { if (len(cur) > 0) { out[len(out)] = cur; cur = "";}} else { cur += path[i];}} if (len(cur) > 0) { out[len(out)] = cur;} return out;}'],
['i18n-kit', '1.0.0,1.1.0,2.0.0', 'string-kit@^2.0.0,config-kit@^2.0.0', '多語系字典與 fallback 查詢', 'taipei-dev', 'i18n,多語系,翻譯', 'export fn translate(dict, key, fallback) { let v = dict[key]; if (v == nil) { return fallback;} return v;}'],
['db-kit', '1.0.0,1.3.0,2.0.0', 'json-kit@^2.0.0,fs-utils@^2.0.0', '文件型資料庫概念（示意，存於 VFS）', 'data-tw', 'db,資料庫,儲存', 'export fn makeTable(name) { return {name: name, rows: []};}'],
['orm-kit', '1.0.0,1.1.0', 'db-kit@^1.0.0,validate-kit@^1.0.0', '模型定義與欄位驗證概念', 'data-tw', 'orm,模型,資料庫', 'export fn defineModel(name, fields) { return {name: name, fields: fields};}'],
['auth-kit', '1.0.0,1.1.0', 'crypto-kit@^1.0.0,config-kit@^1.0.0', '登入流程概念（示意，非安全實作）', 'sec-tw', 'auth,登入,權限', 'export fn isLoggedIn(session) { return session!= nil && session.user!= nil;}'],
['session-kit', '1.0.0,1.1.0', 'auth-kit@^1.0.0,cache-kit@^1.0.0', '工作階段管理概念（示意）', 'sec-tw', 'session,工作階段', 'export fn makeSession(user) { return {user: user, createdAt: 0};}'],
['ws-kit', '1.0.0,1.1.0', 'event-kit@^1.0.0,json-kit@^1.0.0', 'WebSocket 訊息封裝概念（示意，不連線）', 'web-tw', 'websocket,即時', 'export fn frame(type, payload) { return {type: type, payload: payload};}'],
['ai-kit', '1.0.0,1.2.0,2.0.0', 'math-kit@^2.0.0,array-kit@^2.0.0', 'AI 入門：感知器與加權和', 'ai-tw', 'ai,機器學習,神經網路', 'export fn weightedSum(xs, ws) { let t = 0; for (let i = 0; i < len(xs); i += 1) { t += xs[i] * ws[i];} return t;}'],
['nlp-tw', '1.0.0,1.1.0', 'string-kit@^2.0.0,regex-kit@^1.0.0', '繁體中文文字處理：字數與標點統計', 'ai-tw', 'nlp,中文,文字', 'export fn charCount(s) { return len(s);}'],
['legacy-report', '1.0.0,1.1.0', 'chart-kit@^1.0.0,csv-kit@^1.0.0', '舊版報表產生器（鎖定 chart-kit 1.x）', 'data-tw', 'report,報表,舊版', 'export fn reportTitle(year, month) { return str(year) + " 年 " + str(month) + " 月報表";}'],
['modern-dashboard', '1.0.0,1.1.0', 'chart-kit@^2.0.0,state-kit@^1.0.0', '新版儀表板（需要 chart-kit 2.x）', 'data-tw', 'dashboard,儀表板', 'export fn widgetTitle(name) { return "";}']
];

function parseDepSpec(spec) {
var deps = {};
if (!spec) return deps;
String(spec).split(',').forEach(function (part) {
var t = part.trim();
if (!t) return;
var at = t.lastIndexOf('@');
if (at <= 0) deps[t] = '*';
else deps[t.slice(0, at)] = t.slice(at + 1) || '*';
});
return deps;
}
// 較舊大版本把 ^N 降一階（下限 ^0 / ^1 維持），模擬真實 registry 的相依演進
function downgradeDeps(deps, steps) {
var out = {};
keysOf(deps).forEach(function (name) {
var range = deps[name];
var m = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range);
if (m && steps > 0) {
var origMajor = parseInt(m[1], 10);
        var major = Math.max(origMajor >= 1 ? 1 : 0, origMajor - steps);
out[name] = '^' + major + '.0.0';
} else out[name] = range;
});
return out;
}

function buildCatalog(rows) {
return rows.map(function (row) {
var name = row[0];
var versionStrings = row[1].split(',').map(function (s) { return s.trim();});
var latestDeps = parseDepSpec(row[2]);
var description = row[3];
var author = row[4];
var keywords = row[5].split(',').map(function (s) { return s.trim();}).filter(Boolean);
var snippet = row[6];
var sorted = sortSemver(versionStrings);
var latest = sorted[sorted.length - 1];
var latestMajor = parseSemver(latest).major;
var seed = parseInt(hashString(name).slice(0, 6), 16);

var versions = sorted.map(function (v) {
var parsed = parseSemver(v);
var deps = downgradeDeps(latestDeps, Math.max(0, latestMajor - parsed.major));
var indexSource =
'// ' + name + ' ' + v + ' — ' + description + '\n' +
'// 來自 ' + REGISTRY_LABEL + '，內容為示意範例程式碼。\n' +
'export let VERSION = "' + v + '";\n' +
snippet + '\n';
var readme =
'# ' + name + '\n\n' + description + '\n\n' +
'- 版本：' + v + '\n- 作者：' + author + '\n' +
'- 來源：' + REGISTRY_LABEL + '\n\n' +
'## 使用方式\n\n```kavalan\nimport * as pkg from "' + name + '";\nprint(pkg.VERSION);\n```\n';
var files = [
{ path: 'index.kv', content: indexSource},
{ path: 'README.md', content: readme}
];
var size = files.reduce(function (t, f) { return t + byteLength(f.content);}, 0);
return {
version: v,
dependencies: deps,
size: size,
integrity: integrityOf(indexSource + readme),
files: files,
deprecated: false
};
});

var latestEntry = versions[versions.length - 1];
return {
name: name,
description: description,
author: author,
keywords: keywords,
license: 'MIT（示意）',
homepage: 'kavalan-registry://' + name + '（示意）',
downloads: 1000 + (seed % 480000),
size: latestEntry.size,
latest: latest,
versions: versions,
dependencies: clone(latestEntry.dependencies),
files: latestEntry.files,
simulated: true
};
});
}

var PACKAGES = buildCatalog(CATALOG_ROWS);

function catalogIndex(catalog) {
var list = normalizeCatalog(catalog);
var index = {};
list.forEach(function (pkg) { index[pkg.name] = pkg;});
return index;
}
// 接受陣列、{name: pkg} 或 null（用內建目錄）；正規化 versions 形態
function normalizeCatalog(catalog) {
var list;
if (!catalog) list = PACKAGES;
else if (Array.isArray(catalog)) list = catalog;
else if (isPlainObject(catalog)) {
list = keysOf(catalog).map(function (name) {
var pkg = catalog[name];
return isPlainObject(pkg) && pkg.name? pkg: Object.assign({ name: name}, pkg);
});
} else list = PACKAGES;
return list.map(function (pkg) {
var versions = (pkg.versions || []).map(function (v) {
if (typeof v === 'string') {
return { version: v, dependencies: clone(pkg.dependencies || {}), files: pkg.files || []};
}
return {
version: v.version,
dependencies: clone(v.dependencies || v.deps || {}),
size: v.size, integrity: v.integrity,
files: v.files || pkg.files || [],
deprecated:!!v.deprecated
};
}).filter(function (v) { return isValidSemver(v.version);});
versions.sort(function (a, b) { return compareSemver(a.version, b.version);});
var latest = versions.length? versions[versions.length - 1].version: null;
return {
name: pkg.name,
description: pkg.description || '',
author: pkg.author || '未知',
keywords: pkg.keywords || [],
license: pkg.license || 'MIT（示意）',
homepage: pkg.homepage || '',
downloads: pkg.downloads || 0,
size: pkg.size || (versions.length? versions[versions.length - 1].size: 0),
latest: pkg.latest && isValidSemver(pkg.latest)? pkg.latest: latest,
versions: versions,
dependencies: pkg.dependencies || (versions.length? versions[versions.length - 1].dependencies: {}),
files: pkg.files || (versions.length? versions[versions.length - 1].files: []),
simulated: pkg.simulated!== false
};
});
}
function findPackage(name, catalog) {
var index = catalogIndex(catalog);
return index[name] || null;
}
function versionEntry(pkg, version) {
if (!pkg) return null;
for (var i = 0; i < pkg.versions.length; i++) {
if (pkg.versions[i].version === version) return pkg.versions[i];
}
return null;
}
function versionStrings(pkg) {
return pkg? pkg.versions.map(function (v) { return v.version;}): [];
}

  /* ================================================================
   * 相依解析器：回溯搜尋（MRV 啟發式）+ 中文衝突說明
   * resolve(deps, catalog, opts)
   *   deps: {name: range} | [{name, range}] | "name@range" | ["name@range"]
   *   成功 -> {ok:true, plan:[{name,version,dependencies}...]（相依在前）,
   *            resolved:{name:version}, stats}
   *   失敗 -> {ok:false, conflict:{package, constraints, available,...},
   *            message, explanation:[...], stats}
   * ================================================================ */

  function normalizeDepsInput(deps) {
    var out = {};
    if (!deps) return out;
    if (typeof deps === 'string') deps = [deps];
    if (Array.isArray(deps)) {
      deps.forEach(function (item) {
        if (typeof item === 'string') {
          var at = item.lastIndexOf('@');
          if (at > 0) out[item.slice(0, at)] = item.slice(at + 1) || '*';
          else out[item] = '*';
        } else if (isPlainObject(item) && item.name) {
          out[item.name] = item.range || item.version || '*';
        }
      });
      return out;
    }
    if (isPlainObject(deps)) {
      keysOf(deps).forEach(function (name) { out[name] = String(deps[name] || '*'); });
    }
    return out;
  }

  function constraintLabel(c) {
    return c.from === '(根需求)' ? '你的需求' : c.from;
  }
  function explainConflict(conflict) {
    var lines = [];
    if (!conflict) return lines;
    if (conflict.reason === 'not-found') {
      lines.push('找不到套件「' + conflict.package + '」（' + REGISTRY_LABEL + '中沒有這個名稱）。');
      conflict.constraints.forEach(function (c) {
        lines.push('  - ' + constraintLabel(c) + ' 需要 ' + conflict.package + '@' + c.range);
      });
      if (conflict.suggestions && conflict.suggestions.length) {
        lines.push('你是不是要找：' + conflict.suggestions.join('、') + '？');
      }
      return lines;
    }
    lines.push('套件「' + conflict.package + '」沒有任何版本能同時滿足所有需求：');
    conflict.constraints.forEach(function (c) {
      var chain = c.chain && c.chain.length > 1 ? '（經由 ' + c.chain.join(' → ') + '）' : '';
      lines.push('  - ' + constraintLabel(c) + ' 需要 ' + conflict.package + '@' + c.range +
        '（' + explainRange(c.range) + '）' + chain);
    });
    lines.push('可用版本：' + (conflict.available.length ? conflict.available.join('、') : '（無）'));
    conflict.constraints.forEach(function (c) {
      var okVersions = conflict.available.filter(function (v) { return satisfies(v, c.range); });
      lines.push('  - 符合 ' + c.range + ' 的版本：' + (okVersions.length ? okVersions.join('、') : '無'));
    });
    lines.push('建議：放寬其中一個版本範圍，或改用相容的大版本組合。');
    return lines;
  }

  function suggestNames(name, index) {
    var target = String(name).toLowerCase();
    return keysOf(index).map(function (candidate) {
      var score = 0;
      var c = candidate.toLowerCase();
      if (c.indexOf(target) >= 0 || target.indexOf(c) >= 0) score += 5;
      target.split('-').forEach(function (part) {
        if (part && c.indexOf(part) >= 0) score += 2;
      });
      return { name: candidate, score: score };
    }).filter(function (x) { return x.score > 0; })
      .sort(function (a, b) { return b.score - a.score; })
      .slice(0, 3)
      .map(function (x) { return x.name; });
  }

  function topoPlan(resolved, index) {
    // 相依在前、被相依者在後；循環相依時以造訪順序打破（記錄在 plan 旗標）
    var order = [];
    var state = {}; // name -> 1 造訪中 / 2 完成
    var cyclic = [];
    function visit(name, stack) {
      if (state[name] === 2) return;
      if (state[name] === 1) {
        cyclic.push(stack.concat([name]));
        return;
      }
      state[name] = 1;
      var pkg = index[name];
      var entry = pkg ? versionEntry(pkg, resolved[name]) : null;
      var deps = entry ? entry.dependencies : {};
      keysOf(deps).sort().forEach(function (dep) {
        if (hasOwn(resolved, dep)) visit(dep, stack.concat([name]));
      });
      state[name] = 2;
      order.push({
        name: name,
        version: resolved[name],
        dependencies: clone(deps),
        size: entry ? entry.size : 0,
        integrity: entry ? entry.integrity : null
      });
    }
    keysOf(resolved).sort().forEach(function (name) { visit(name, []); });
    return { plan: order, cyclicDependencies: cyclic };
  }

  function resolveDependencies(deps, catalog, opts) {
    opts = opts || {};
    var index = catalogIndex(catalog);
    var rootDeps = normalizeDepsInput(deps);
    var maxSteps = opts.maxSteps || 20000;
    var includePre = !!opts.includePrerelease;
    var stats = { steps: 0, backtracks: 0, candidatesTried: 0 };

    // constraints: name -> [{range, from, chain}]
    var constraints = {};
    var assignment = {}; // name -> version
    var bestConflict = null;
    var bestConflictDepth = -1;

    function addConstraint(name, range, from, chain) {
      if (!constraints[name]) constraints[name] = [];
      constraints[name].push({ range: String(range || '*'), from: from, chain: chain || [from] });
    }
    keysOf(rootDeps).forEach(function (name) {
      addConstraint(name, rootDeps[name], '(根需求)', ['(根需求)']);
    });

    function recordConflict(name, reason) {
      var depth = keysOf(assignment).length;
      if (depth < bestConflictDepth) return;
      var pkg = index[name];
      bestConflictDepth = depth;
      bestConflict = {
        package: name,
        reason: reason || (pkg ? 'version-conflict' : 'not-found'),
        constraints: clone(constraints[name] || []),
        available: pkg ? versionStrings(pkg) : [],
        suggestions: pkg ? [] : suggestNames(name, index),
        assigned: clone(assignment)
      };
    }

    function candidatesFor(name) {
      var pkg = index[name];
      if (!pkg) return null; // 套件不存在
      var list = constraints[name] || [];
      return versionStrings(pkg).filter(function (v) {
        return list.every(function (c) {
          return satisfies(v, c.range, { includePrerelease: includePre });
        });
      }).sort(function (a, b) { return compareSemver(b, a); }); // 新版優先
    }

    function pickNext() {
      // MRV：挑候選版本最少的未指派套件，提早暴露衝突
      var best = null, bestCandidates = null;
      var names = keysOf(constraints);
      for (var i = 0; i < names.length; i++) {
        var name = names[i];
        if (hasOwn(assignment, name)) continue;
        var cands = candidatesFor(name);
        if (cands === null) return { name: name, candidates: null };
        if (best === null || cands.length < bestCandidates.length) {
          best = name;
          bestCandidates = cands;
          if (cands.length === 0) break;
        }
      }
      return best === null ? null : { name: best, candidates: bestCandidates };
    }

    function search() {
      if (++stats.steps > maxSteps) return false;
      var next = pickNext();
      if (!next) return true; // 全部指派完成
      var name = next.name;
      if (next.candidates === null) { recordConflict(name, 'not-found'); return false; }
      if (!next.candidates.length) { recordConflict(name); return false; }

      for (var i = 0; i < next.candidates.length; i++) {
        var version = next.candidates[i];
        stats.candidatesTried++;
        var entry = versionEntry(index[name], version);
        var depMap = entry ? entry.dependencies : {};
        var added = []; // [depName, constraintCountBefore]
        var consistent = true;

        assignment[name] = version;
        var depNames = keysOf(depMap);
        for (var j = 0; j < depNames.length; j++) {
          var dep = depNames[j];
          var range = depMap[dep];
          added.push([dep, (constraints[dep] || []).length]);
          var parentChain = (constraints[name][0] && constraints[name][0].chain) || [];
          addConstraint(dep, range, name + '@' + version,
            parentChain.concat([name + '@' + version]));
          if (hasOwn(assignment, dep) &&
              !satisfies(assignment[dep], range, { includePrerelease: includePre })) {
            recordConflict(dep);
            consistent = false;
            break;
          }
          if (!index[dep]) {
            recordConflict(dep, 'not-found');
            consistent = false;
            break;
          }
        }

        if (consistent && search()) return true;

        // 回溯：撤銷本輪新增的約束與指派
        stats.backtracks++;
        delete assignment[name];
        added.forEach(function (pair) {
          var depName = pair[0], before = pair[1];
          if (constraints[depName]) {
            constraints[depName].length = before;
            if (before === 0) delete constraints[depName];
          }
        });
        if (stats.steps > maxSteps) return false;
      }
      return false;
    }

    var ok = search();
    if (!ok) {
      if (stats.steps > maxSteps && !bestConflict) {
        return {
          ok: false,
          conflict: null,
          message: '相依解析超過步數上限（' + maxSteps + '），請縮小需求範圍。',
          explanation: ['相依解析超過步數上限（' + maxSteps + '），請縮小需求範圍。'],
          stats: stats
        };
      }
      var explanation = explainConflict(bestConflict);
      return {
        ok: false,
        conflict: bestConflict,
        message: explanation[0] || '相依解析失敗。',
        explanation: explanation,
        stats: stats
      };
    }

    var resolved = clone(assignment);
    var topo = topoPlan(resolved, index);
    return {
      ok: true,
      resolved: resolved,
      plan: topo.plan,
      order: topo.plan.map(function (p) { return p.name; }),
      cyclicDependencies: topo.cyclicDependencies,
      totalSize: topo.plan.reduce(function (t, p) { return t + (p.size || 0); }, 0),
      stats: stats
    };
  }

  // 只解析單一套件（含其相依），等同 resolve({name: range})
  function resolveOne(name, range, catalog, opts) {
    var deps = {};
    deps[name] = range || '*';
    return resolveDependencies(deps, catalog, opts);
  }

  function formatPlan(result) {
    if (!result) return '（無解析結果）';
    if (!result.ok) return (result.explanation || [result.message]).join('\n');
    var lines = ['解析成功，共 ' + result.plan.length + ' 個套件（' + REGISTRY_LABEL + '）：'];
    result.plan.forEach(function (p, i) {
      var deps = keysOf(p.dependencies);
      lines.push('  ' + (i + 1) + '. ' + p.name + '@' + p.version +
        (p.size ? '（' + formatBytes(p.size) + '）' : '') +
        (deps.length ? ' ← 相依 ' + deps.map(function (d) {
          return d + '@' + p.dependencies[d];
        }).join('、') : ''));
    });
    lines.push('總大小：' + formatBytes(result.totalSize || 0));
    if (result.cyclicDependencies && result.cyclicDependencies.length) {
      lines.push('注意：偵測到循環相依：' + result.cyclicDependencies.map(function (c) {
        return c.join(' → ');
      }).join('；'));
    }
    return lines.join('\n');
  }

  // 相依樹（文字版），供 UI 顯示；seen 防止循環無限展開
  function dependencyTree(deps, catalog, opts) {
    var result = resolveDependencies(deps, catalog, opts);
    if (!result.ok) return { ok: false, text: formatPlan(result), result: result };
    var index = catalogIndex(catalog);
    var lines = [];
    function render(name, prefix, isLast, seen) {
      var version = result.resolved[name];
      lines.push(prefix + (prefix ? (isLast ? '└─ ' : '├─ ') : '') + name + '@' + version);
      if (seen[name]) {
        lines[lines.length - 1] += '（循環，略）';
        return;
      }
      var nextSeen = Object.assign({}, seen);
      nextSeen[name] = true;
      var entry = versionEntry(index[name], version);
      var depNames = entry ? keysOf(entry.dependencies).sort() : [];
      depNames.forEach(function (dep, i) {
        render(dep, prefix + (prefix ? (isLast ? '   ' : '│  ') : ''),
          i === depNames.length - 1, nextSeen);
      });
    }
    keysOf(normalizeDepsInput(deps)).sort().forEach(function (name, i, arr) {
      render(name, '', i === arr.length - 1, {});
    });
    return { ok: true, text: lines.join('\n'), result: result };
  }

  /* ================================================================
   * Registry 查詢：搜尋、資訊、反向相依、統計（皆為示意資料）
   * ================================================================ */

  function searchPackages(query, catalog, opts) {
    opts = opts || {};
    var list = normalizeCatalog(catalog);
    var q = String(query || '').trim().toLowerCase();
    var terms = q ? q.split(/\s+/) : [];
    var scored = list.map(function (pkg) {
      var score = 0;
      if (!terms.length) score = 1;
      terms.forEach(function (term) {
        var name = pkg.name.toLowerCase();
        if (name === term) score += 100;
        else if (name.indexOf(term) === 0) score += 50;
        else if (name.indexOf(term) >= 0) score += 30;
        if (pkg.keywords.some(function (k) { return k.toLowerCase() === term; })) score += 25;
        else if (pkg.keywords.some(function (k) { return k.toLowerCase().indexOf(term) >= 0; })) score += 12;
        if (pkg.description.toLowerCase().indexOf(term) >= 0) score += 10;
        if (pkg.author.toLowerCase().indexOf(term) >= 0) score += 6;
      });
      return { pkg: pkg, score: score };
    }).filter(function (x) { return x.score > 0; });
    scored.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return b.pkg.downloads - a.pkg.downloads;
    });
    var limit = opts.limit || 20;
    return scored.slice(0, limit).map(function (x) {
      return {
        name: x.pkg.name,
        version: x.pkg.latest,
        description: x.pkg.description,
        author: x.pkg.author,
        keywords: x.pkg.keywords.slice(),
        downloads: x.pkg.downloads,
        size: x.pkg.size,
        score: x.score,
        simulated: true
      };
    });
  }

  function dependentsOf(name, catalog) {
    var list = normalizeCatalog(catalog);
    var out = [];
    list.forEach(function (pkg) {
      pkg.versions.forEach(function (v) {
        if (hasOwn(v.dependencies, name)) {
          out.push({ name: pkg.name, version: v.version, range: v.dependencies[name] });
        }
      });
    });
    return out;
  }

  function packageInfo(name, catalog) {
    var pkg = findPackage(name, catalog);
    if (!pkg) return null;
    return {
      name: pkg.name,
      description: pkg.description,
      author: pkg.author,
      keywords: pkg.keywords.slice(),
      license: pkg.license,
      homepage: pkg.homepage,
      downloads: pkg.downloads,
      downloadsLabel: formatDownloads(pkg.downloads) + '（示意）',
      size: pkg.size,
      sizeLabel: formatBytes(pkg.size),
      latest: pkg.latest,
      versions: pkg.versions.map(function (v) {
        return {
          version: v.version,
          dependencies: clone(v.dependencies),
          size: v.size,
          integrity: v.integrity,
          files: (v.files || []).map(function (f) { return f.path; })
        };
      }),
      dependencies: clone(pkg.dependencies),
      dependents: dependentsOf(name, catalog),
      registry: REGISTRY_LABEL,
      simulated: true
    };
  }

  function formatInfo(info) {
    if (!info) return '找不到套件。';
    var lines = [
      info.name + '@' + info.latest + ' — ' + info.description,
      '作者：' + info.author + '｜授權：' + info.license +
        '｜下載：' + info.downloadsLabel + '｜大小：' + info.sizeLabel,
      '關鍵字：' + (info.keywords.join('、') || '（無）'),
      '版本：' + info.versions.map(function (v) { return v.version; }).join('、'),
      '相依：' + (keysOf(info.dependencies).length
        ? keysOf(info.dependencies).map(function (d) {
            return d + '@' + info.dependencies[d];
          }).join('、')
        : '（無）'),
      '被相依：' + (info.dependents.length
        ? info.dependents.map(function (d) { return d.name + '@' + d.version; }).join('、')
        : '（無）'),
      '來源：' + info.registry
    ];
    return lines.join('\n');
  }

  function formatSearchResults(results, query) {
    if (!results.length) {
      return '找不到符合「' + query + '」的套件（' + REGISTRY_LABEL + '）。';
    }
    var lines = ['找到 ' + results.length + ' 個套件（' + REGISTRY_LABEL + '）：'];
    results.forEach(function (r) {
      lines.push('  ' + r.name + '@' + r.version + ' — ' + r.description +
        '（下載 ' + formatDownloads(r.downloads) + '，示意）');
    });
    return lines.join('\n');
  }

  function registryStats(catalog) {
    var list = normalizeCatalog(catalog);
    var versionCount = 0, depEdges = 0, totalDownloads = 0;
    list.forEach(function (pkg) {
      versionCount += pkg.versions.length;
      totalDownloads += pkg.downloads;
      pkg.versions.forEach(function (v) { depEdges += keysOf(v.dependencies).length; });
    });
    return {
      packages: list.length,
      versions: versionCount,
      dependencyEdges: depEdges,
      totalDownloads: totalDownloads,
      label: REGISTRY_LABEL,
      simulated: true
    };
  }

  /* ================================================================
   * 安裝器：寫入 VFS /home/user/.kavalan/packages/<name>/ + lockfile
   * opts: {fs, root, lockPath, catalog, includePrerelease, force}
   * ================================================================ */

  function installRoot(opts) {
    return normalizePath((opts && opts.root) || PACKAGES_ROOT);
  }
  function lockPathOf(opts) {
    if (opts && opts.lockPath) return normalizePath(opts.lockPath);
    if (opts && opts.root) return joinPath(dirname(installRoot(opts)), 'kavalan-lock.json');
    return LOCK_PATH;
  }
  function packageDir(name, opts) {
    return joinPath(installRoot(opts), name);
  }

  function emptyLock() {
    return {
      lockfileVersion: LOCKFILE_VERSION,
      registry: REGISTRY_LABEL,
      generatedAt: nowIso(),
      packages: {}
    };
  }
  function readLock(opts) {
    var fs = getFS(opts);
    var text = fsReadMaybe(fs, lockPathOf(opts));
    if (!text) return emptyLock();
    try {
      var parsed = JSON.parse(text);
      if (!isPlainObject(parsed) || !isPlainObject(parsed.packages)) return emptyLock();
      parsed.lockfileVersion = parsed.lockfileVersion || LOCKFILE_VERSION;
      return parsed;
    } catch (e) {
      return emptyLock();
    }
  }
  function writeLock(lock, opts) {
    var fs = getFS(opts);
    lock.generatedAt = nowIso();
    lock.registry = REGISTRY_LABEL;
    fsWriteFile(fs, lockPathOf(opts), JSON.stringify(lock, null, 2) + '\n');
    return lock;
  }

  function safePackageFilePath(rel) {
    var p = String(rel || '').replace(/\\/g, '/');
    if (!p || p.charAt(0) === '/' || p.split('/').indexOf('..') >= 0) return null;
    return p;
  }

  // 把解析計畫實際寫入 FS；回傳寫入清單
  function writePlanToFS(plan, index, opts, requestedRanges) {
    var fs = getFS(opts);
    var root = installRoot(opts);
    fsEnsureDir(fs, root);
    var written = [];
    plan.forEach(function (item) {
      var pkg = index[item.name];
      var entry = versionEntry(pkg, item.version);
      var dir = joinPath(root, item.name);
      // 先清掉舊版本殘檔，避免升級後留下過期檔案
      if (fsExists(fs, dir)) fsRemoveRecursive(fs, dir);
      fsEnsureDir(fs, dir);
      var files = (entry && entry.files && entry.files.length)
        ? entry.files
        : [{ path: 'index.kv', content: '// ' + item.name + ' ' + item.version + '（示意）\nexport let VERSION = "' + item.version + '";\n' }];
      var writtenFiles = [];
      files.forEach(function (file) {
        var rel = safePackageFilePath(file.path);
        if (!rel) return;
        fsWriteFile(fs, joinPath(dir, rel), file.content == null ? '' : String(file.content));
        writtenFiles.push(rel);
      });
      var manifest = {
        name: item.name,
        version: item.version,
        description: pkg ? pkg.description : '',
        author: pkg ? pkg.author : '',
        license: pkg ? pkg.license : 'MIT（示意）',
        main: 'index.kv',
        dependencies: clone(item.dependencies || {}),
        registry: REGISTRY_LABEL,
        simulated: true
      };
      fsWriteFile(fs, joinPath(dir, 'kavalan.json'), JSON.stringify(manifest, null, 2) + '\n');
      writtenFiles.push('kavalan.json');
      written.push({
        name: item.name,
        version: item.version,
        dir: dir,
        files: writtenFiles,
        dependencies: clone(item.dependencies || {}),
        integrity: entry ? entry.integrity : integrityOf(item.name + '@' + item.version),
        requestedRange: requestedRanges && requestedRanges[item.name]
          ? requestedRanges[item.name] : null
      });
    });
    return written;
  }

  function installMany(deps, opts) {
    opts = opts || {};
    var requested = normalizeDepsInput(deps);
    if (!keysOf(requested).length) {
      return { ok: false, message: '沒有指定要安裝的套件。', explanation: ['沒有指定要安裝的套件。'] };
    }
    var catalog = opts.catalog;
    var index = catalogIndex(catalog);
    var lock = readLock(opts);

    // 既有「直接安裝」的套件釘住精確版本一起解析，避免新安裝弄壞舊套件；
    // 間接相依不釘住，讓它們能隨父套件升級一起移動（父套件的約束仍在，
    // 解析器會保證相容）。本次明確要求的套件以新範圍為準（升級語意）。
    var combined = {};
    if (!opts.ignoreExisting) {
      keysOf(lock.packages).forEach(function (name) {
        if (!hasOwn(requested, name) && lock.packages[name].direct) {
          combined[name] = lock.packages[name].version;
        }
      });
    }
    keysOf(requested).forEach(function (name) { combined[name] = requested[name]; });

    var result = resolveDependencies(combined, catalog, opts);
    if (!result.ok) {
      return {
        ok: false,
        conflict: result.conflict,
        message: result.message,
        explanation: result.explanation,
        stats: result.stats
      };
    }

    var alreadyCurrent = result.plan.every(function (item) {
      var locked = lock.packages[item.name];
      return locked && locked.version === item.version &&
        fsExists(getFS(opts), packageDir(item.name, opts));
    });
    var written = writePlanToFS(result.plan, index, opts, requested);

    var newLock = emptyLock();
    written.forEach(function (w) {
      var previous = lock.packages[w.name];
      newLock.packages[w.name] = {
        version: w.version,
        resolved: 'kavalan-registry://' + w.name + '@' + w.version + '（示意）',
        integrity: w.integrity,
        dependencies: w.dependencies,
        files: w.files,
        direct: hasOwn(requested, w.name) || !!(previous && previous.direct),
        requestedRange: w.requestedRange ||
          (previous ? previous.requestedRange : null) || null,
        installedAt: previous && previous.version === w.version
          ? previous.installedAt : nowIso()
      };
    });
    writeLock(newLock, opts);

    return {
      ok: true,
      installed: written.map(function (w) {
        return { name: w.name, version: w.version, dir: w.dir, files: w.files };
      }),
      resolved: result.resolved,
      plan: result.plan,
      totalSize: result.totalSize,
      alreadyCurrent: alreadyCurrent,
      lockPath: lockPathOf(opts),
      root: installRoot(opts),
      message: '已安裝 ' + written.length + ' 個套件到 ' + installRoot(opts) +
        '（' + REGISTRY_LABEL + '）。'
    };
  }

  function install(name, range, opts) {
    if (isPlainObject(range) && !opts) { opts = range; range = '*'; }
    if (!name || typeof name !== 'string') throw new TypeError('install 需要套件名稱字串');
    var deps = {};
    deps[name] = range || '*';
    return installMany(deps, opts);
  }

  function listInstalled(opts) {
    opts = opts || {};
    var lock = readLock(opts);
    var fs = getFS(opts);
    return keysOf(lock.packages).sort().map(function (name) {
      var entry = lock.packages[name];
      var dir = packageDir(name, opts);
      return {
        name: name,
        version: entry.version,
        direct: !!entry.direct,
        requestedRange: entry.requestedRange || null,
        dependencies: clone(entry.dependencies || {}),
        files: (entry.files || []).slice(),
        dir: dir,
        present: fsExists(fs, dir),
        installedAt: entry.installedAt || null
      };
    });
  }

  function isInstalled(name, opts) {
    var lock = readLock(opts || {});
    return hasOwn(lock.packages, name) &&
      fsExists(getFS(opts), packageDir(name, opts));
  }

  function uninstall(name, opts) {
    opts = opts || {};
    var lock = readLock(opts);
    if (!hasOwn(lock.packages, name)) {
      return { ok: false, message: '套件「' + name + '」並未安裝。' };
    }
    var dependents = keysOf(lock.packages).filter(function (other) {
      return other !== name &&
        hasOwn(lock.packages[other].dependencies || {}, name);
    });
    if (dependents.length && !opts.force) {
      return {
        ok: false,
        dependents: dependents,
        message: '無法移除「' + name + '」：仍被 ' + dependents.join('、') +
          ' 相依。加 {force:true} 可強制移除。'
      };
    }
    var fs = getFS(opts);
    var dir = packageDir(name, opts);
    if (fsExists(fs, dir)) fsRemoveRecursive(fs, dir);
    delete lock.packages[name];

    // 順手清掉不再被任何套件需要的間接相依（opts.prune 預設開啟）
    var pruned = [];
    if (opts.prune !== false) {
      var changed = true;
      while (changed) {
        changed = false;
        var needed = {};
        keysOf(lock.packages).forEach(function (n) {
          if (lock.packages[n].direct) needed[n] = true;
          keysOf(lock.packages[n].dependencies || {}).forEach(function (d) { needed[d] = true; });
        });
        keysOf(lock.packages).forEach(function (n) {
          if (!needed[n]) {
            var d = packageDir(n, opts);
            if (fsExists(fs, d)) fsRemoveRecursive(fs, d);
            delete lock.packages[n];
            pruned.push(n);
            changed = true;
          }
        });
      }
    }
    writeLock(lock, opts);
    return {
      ok: true,
      removed: name,
      pruned: pruned,
      message: '已移除「' + name + '」' +
        (pruned.length ? '，並清理孤兒相依：' + pruned.join('、') : '') + '。'
    };
  }

  function outdated(opts) {
    opts = opts || {};
    var index = catalogIndex(opts.catalog);
    return listInstalled(opts).map(function (item) {
      var pkg = index[item.name];
      if (!pkg) {
        return Object.assign({}, item, {
          wanted: null, latest: null, status: 'not-in-registry',
          statusLabel: '不在 registry 中（示意）'
        });
      }
      var versions = versionStrings(pkg);
      var wanted = item.requestedRange
        ? maxSatisfying(versions, item.requestedRange, opts)
        : maxSatisfying(versions, '*', opts);
      var latest = maxSatisfying(versions, '*', opts);
      var status = 'up-to-date';
      var statusLabel = '已是最新';
      if (wanted && compareSemver(wanted, item.version) > 0) {
        status = 'update-available';
        statusLabel = '可更新到 ' + wanted;
      } else if (latest && compareSemver(latest, item.version) > 0) {
        status = 'major-available';
        statusLabel = '有新大版本 ' + latest + '（超出目前範圍）';
      }
      return Object.assign({}, item, {
        wanted: wanted, latest: latest, status: status, statusLabel: statusLabel
      });
    });
  }

  function formatOutdated(rows) {
    if (!rows.length) return '尚未安裝任何套件。';
    var lines = ['已安裝套件狀態（' + REGISTRY_LABEL + '）：'];
    rows.forEach(function (r) {
      lines.push('  ' + r.name + ' 目前 ' + r.version +
        '｜範圍內最新 ' + (r.wanted || '—') +
        '｜整體最新 ' + (r.latest || '—') + '｜' + r.statusLabel);
    });
    return lines.join('\n');
  }

  function update(name, opts) {
    opts = opts || {};
    var lock = readLock(opts);
    if (name) {
      var entry = lock.packages[name];
      var range = opts.latest ? '*'
        : (entry && entry.requestedRange) || '*';
      return install(name, range, opts);
    }
    var deps = {};
    keysOf(lock.packages).forEach(function (n) {
      if (lock.packages[n].direct) {
        deps[n] = opts.latest ? '*' : (lock.packages[n].requestedRange || '*');
      }
    });
    if (!keysOf(deps).length) {
      return { ok: false, message: '沒有直接安裝的套件可更新。' };
    }
    return installMany(deps, opts);
  }

  // 驗證已安裝檔案與 lockfile 是否一致（檔案存在 + integrity 重算）
  function verifyInstalled(opts) {
    opts = opts || {};
    var fs = getFS(opts);
    var index = catalogIndex(opts.catalog);
    var problems = [];
    var checked = 0;
    listInstalled(opts).forEach(function (item) {
      checked++;
      if (!item.present) {
        problems.push({ name: item.name, problem: '目錄遺失：' + item.dir });
        return;
      }
      item.files.forEach(function (rel) {
        if (!fsExists(fs, joinPath(item.dir, rel))) {
          problems.push({ name: item.name, problem: '檔案遺失：' + rel });
        }
      });
      var pkg = index[item.name];
      var entry = pkg ? versionEntry(pkg, item.version) : null;
      if (entry && entry.files && entry.files.length >= 2) {
        var indexText = fsReadMaybe(fs, joinPath(item.dir, 'index.kv'));
        var readmeText = fsReadMaybe(fs, joinPath(item.dir, 'README.md'));
        if (indexText !== null && readmeText !== null &&
            integrityOf(indexText + readmeText) !== entry.integrity) {
          problems.push({ name: item.name, problem: 'integrity 不符，檔案可能被修改過' });
        }
      }
    });
    return {
      ok: problems.length === 0,
      checked: checked,
      problems: problems,
      message: problems.length
        ? '發現 ' + problems.length + ' 個問題。'
        : '全部 ' + checked + ' 個套件完整無缺。'
    };
  }

  // 從 lockfile 重新安裝（例如換機器、檔案遺失時）
  function installFromLock(opts) {
    opts = opts || {};
    var lock = readLock(opts);
    var deps = {};
    keysOf(lock.packages).forEach(function (name) {
      deps[name] = lock.packages[name].version; // 精確版本重現
    });
    if (!keysOf(deps).length) return { ok: false, message: 'lockfile 是空的，無可重現。' };
    return installMany(deps, Object.assign({}, opts, { ignoreExisting: true }));
  }

  /* ================================================================
   * 模組系統：解析 import/export、相依圖、循環偵測、打包（bundle）
   * 支援語法：
   *   import {a, b as c} from "./lib.kv";
   *   import * as m from "./lib.kv";
   *   import def from "./lib.kv";
   *   import def, {a} from "./lib.kv";
   *   import "./side-effect.kv";
   *   export fn foo() {} / export let x = 1;
   *   export {a, b as c};
   *   export {a} from "./lib.kv"; / export * from "./lib.kv";
   *   export default expr; / export default fn foo() {}
   * ================================================================ */

  // 把註解內容換成空白（保留長度與換行），避免註解裡的 import 被誤判；
  // 字串內容保留，因為 import 的路徑字串需要讀取。
  function maskComments(source) {
    var out = '';
    var i = 0, n = source.length;
    var state = 'code'; // code | line | block | string
    var quote = '';
    while (i < n) {
      var ch = source.charAt(i);
      var next = i + 1 < n ? source.charAt(i + 1) : '';
      if (state === 'code') {
        if (ch === '/' && next === '/') { state = 'line'; out += '  '; i += 2; }
        else if (ch === '/' && next === '*') { state = 'block'; out += '  '; i += 2; }
        else if (ch === '"' || ch === "'") { state = 'string'; quote = ch; out += ch; i++; }
        else { out += ch; i++; }
      } else if (state === 'line') {
        if (ch === '\n') { state = 'code'; out += ch; } else out += ' ';
        i++;
      } else if (state === 'block') {
        if (ch === '*' && next === '/') { state = 'code'; out += '  '; i += 2; }
        else { out += ch === '\n' ? '\n' : ' '; i++; }
      } else { // string
        out += ch;
        if (ch === '\\' && i + 1 < n) { out += source.charAt(i + 1); i += 2; }
        else if (ch === quote) { state = 'code'; i++; }
        else i++;
      }
    }
    return out;
  }

  function lineOf(source, index) {
    var line = 1;
    for (var i = 0; i < index && i < source.length; i++) {
      if (source.charAt(i) === '\n') line++;
    }
    return line;
  }

  function parseBindingList(text) {
    // "{a, b as c, default as d}" 內文 -> [{imported/local, local/exported}]
    return text.split(',').map(function (part) { return part.trim(); })
      .filter(Boolean)
      .map(function (part) {
        var m = /^([A-Za-z_$][\w$]*|default)(?:\s+as\s+([A-Za-z_$][\w$]*|default))?$/.exec(part);
        if (!m) return { name: part, alias: part, invalid: true };
        return { name: m[1], alias: m[2] || m[1] };
      });
  }

  function parseModule(source, path) {
    var src = String(source == null ? '' : source);
    var masked = maskComments(src);
    var imports = [];
    var exportsList = [];
    var statements = []; // {kind, start, end, ...} 供 bundle 改寫
    var errors = [];
    var claimed = []; // 已被某個 statement 佔據的 [start,end)

    function overlaps(start, end) {
      return claimed.some(function (span) { return start < span[1] && end > span[0]; });
    }
    function claim(start, end) { claimed.push([start, end]); }

    var IDENT = '[A-Za-z_$][\\w$]*';
    var SPEC = '["\']([^"\']+)["\']';
    var patterns = [
      {
        kind: 'import',
        re: new RegExp('^[ \\t]*import\\s+([\\s\\S]*?)\\s+from\\s+' + SPEC + '\\s*;?', 'gm'),
        handle: function (m) {
          var clause = m[1].trim();
          var imp = {
            specifier: m[2], defaultName: null, namespace: null,
            named: [], sideEffectOnly: false, line: lineOf(src, m.index)
          };
          var rest = clause;
          var nsMatch = new RegExp('^\\*\\s+as\\s+(' + IDENT + ')$').exec(rest);
          var namedMatch = /\{([\s\S]*)\}/.exec(rest);
          if (nsMatch) {
            imp.namespace = nsMatch[1];
          } else {
            if (namedMatch) {
              imp.named = parseBindingList(namedMatch[1]).map(function (b) {
                return { imported: b.name, local: b.alias };
              });
              rest = rest.replace(/\{[\s\S]*\}/, '').replace(/,\s*$/, '').trim();
            }
            if (rest) {
              var defMatch = new RegExp('^(' + IDENT + ')$').exec(rest.replace(/,$/, '').trim());
              if (defMatch) imp.defaultName = defMatch[1];
              else errors.push({ line: imp.line, message: '無法解析 import 子句：「' + clause + '」' });
            }
          }
          imports.push(imp);
          return imp;
        }
      },
      {
        kind: 'import-side-effect',
        re: new RegExp('^[ \\t]*import\\s+' + SPEC + '\\s*;?', 'gm'),
        handle: function (m) {
          var imp = {
            specifier: m[1], defaultName: null, namespace: null,
            named: [], sideEffectOnly: true, line: lineOf(src, m.index)
          };
          imports.push(imp);
          return imp;
        }
      },
      {
        kind: 'export-from',
        re: new RegExp('^[ \\t]*export\\s+(\\*|\\{[\\s\\S]*?\\})\\s+from\\s+' + SPEC + '\\s*;?', 'gm'),
        handle: function (m) {
          var isStar = m[1].trim() === '*';
          var named = isStar ? [] : parseBindingList(
            m[1].trim().replace(/^\{/, '').replace(/\}$/, '')
          ).map(function (b) { return { imported: b.name, exported: b.alias }; });
          var exp = {
            kind: 'reexport', specifier: m[2], star: isStar, named: named,
            line: lineOf(src, m.index)
          };
          exportsList.push(exp);
          // 同時視為相依，讓圖與 bundle 包含目標模組
          imports.push({
            specifier: m[2], defaultName: null, namespace: null, named: [],
            sideEffectOnly: false, reexport: true, line: exp.line
          });
          return exp;
        }
      },
      {
        kind: 'export-list',
        re: /^[ \t]*export\s*\{([\s\S]*?)\}\s*;?/gm,
        handle: function (m) {
          var named = parseBindingList(m[1]).map(function (b) {
            return { local: b.name, exported: b.alias };
          });
          var exp = { kind: 'list', named: named, line: lineOf(src, m.index) };
          exportsList.push(exp);
          return exp;
        }
      },
      {
        kind: 'export-default',
        re: /^[ \t]*export\s+default\s+/gm,
        handle: function (m) {
          // 判斷 default 後面是具名 fn 宣告還是一般運算式
          var after = masked.slice(m.index + m[0].length);
          var fnMatch = new RegExp('^fn\\s+(' + IDENT + ')\\s*\\(').exec(after);
          var exp = {
            kind: 'default',
            local: fnMatch ? fnMatch[1] : '__default',
            isDeclaration: !!fnMatch,
            line: lineOf(src, m.index)
          };
          exportsList.push(exp);
          return exp;
        },
        // 只改寫 "export default " 前綴，宣告/運算式本體保留
        spanOf: function (m, data) {
          return data.isDeclaration
            ? [m.index, m.index + m[0].length]
            : [m.index, m.index + m[0].length];
        }
      },
      {
        kind: 'export-decl',
        re: new RegExp('^[ \\t]*export\\s+(fn|let|const|var|class)\\s+(' + IDENT + ')', 'gm'),
        handle: function (m) {
          var exp = {
            kind: 'declaration', declKind: m[1],
            named: [{ local: m[2], exported: m[2] }],
            line: lineOf(src, m.index)
          };
          exportsList.push(exp);
          return exp;
        },
        // 只移除 "export " 關鍵字，宣告本體留在原地
        spanOf: function (m) {
          var exportEnd = m.index + m[0].indexOf(m[1]);
          return [m.index, exportEnd];
        }
      }
    ];

    patterns.forEach(function (pattern) {
      var m;
      pattern.re.lastIndex = 0;
      while ((m = pattern.re.exec(masked)) !== null) {
        var start = m.index;
        var end = m.index + m[0].length;
        if (overlaps(start, end)) continue;
        var data = pattern.handle(m);
        var span = pattern.spanOf ? pattern.spanOf(m, data) : [start, end];
        claim(start, end);
        statements.push({
          kind: pattern.kind, start: span[0], end: span[1],
          fullStart: start, fullEnd: end, data: data,
          line: lineOf(src, start)
        });
        if (m[0].length === 0) pattern.re.lastIndex++;
      }
    });

    statements.sort(function (a, b) { return a.start - b.start; });
    imports.sort(function (a, b) { return a.line - b.line; });

    // 匯出名稱總表（不含 export *，需圖解析後才知道）
    var exportNames = [];
    exportsList.forEach(function (exp) {
      if (exp.kind === 'default') exportNames.push('default');
      else if (exp.named) {
        exp.named.forEach(function (n) { exportNames.push(n.exported); });
      }
    });
    var seenExport = {};
    exportNames.forEach(function (name) {
      if (seenExport[name]) {
        errors.push({ line: null, message: '重複匯出名稱：「' + name + '」' });
      }
      seenExport[name] = true;
    });

    return {
      path: path || null,
      source: src,
      imports: imports,
      exports: exportsList,
      exportNames: exportNames,
      statements: statements,
      errors: errors
    };
  }

  function isRelativeSpecifier(spec) {
    return spec.indexOf('./') === 0 || spec.indexOf('../') === 0 ||
      spec === '.' || spec === '..';
  }
  function isAbsoluteSpecifier(spec) { return spec.charAt(0) === '/'; }

  // 把 import specifier 解析成候選檔案路徑（依序嘗試）
  function specifierCandidates(spec, fromPath, opts) {
    opts = opts || {};
    var candidates = [];
    function addWithExtensions(base) {
      candidates.push(base);
      if (!/\.kv$/.test(base)) candidates.push(base + '.kv');
      candidates.push(joinPath(base, 'index.kv'));
    }
    if (isRelativeSpecifier(spec)) {
      addWithExtensions(resolveRelative(fromPath || '/home/user/main.kv', spec));
    } else if (isAbsoluteSpecifier(spec)) {
      addWithExtensions(normalizePath(spec));
    } else {
      // 裸名稱 = 套件：<pkg> 或 <pkg>/sub/path
      var slash = spec.indexOf('/');
      var pkgName = slash >= 0 ? spec.slice(0, slash) : spec;
      var sub = slash >= 0 ? spec.slice(slash + 1) : '';
      var root = installRoot(opts);
      if (sub) addWithExtensions(joinPath(root, pkgName, sub));
      else {
        candidates.push(joinPath(root, pkgName, 'index.kv'));
        candidates.push(joinPath(root, pkgName, 'main.kv'));
      }
    }
    return candidates;
  }

  function makeFileReader(opts) {
    opts = opts || {};
    if (typeof opts.readFile === 'function') {
      return function (path) {
        var content = opts.readFile(path);
        return content == null ? null : String(content);
      };
    }
    if (isPlainObject(opts.files)) {
      var map = {};
      keysOf(opts.files).forEach(function (p) {
        map[normalizePath(p)] = String(opts.files[p]);
      });
      return function (path) {
        var p = normalizePath(path);
        return hasOwn(map, p) ? map[p] : null;
      };
    }
    var fs = getFS(opts);
    return function (path) { return fsReadMaybe(fs, path); };
  }

  function resolveSpecifier(spec, fromPath, opts, readFile) {
    var reader = readFile || makeFileReader(opts);
    var candidates = specifierCandidates(spec, fromPath, opts);
    for (var i = 0; i < candidates.length; i++) {
      if (reader(candidates[i]) !== null) return candidates[i];
    }
    return null;
  }

  /* ---- 相依圖建構、循環偵測（DFS + Tarjan SCC）、拓撲排序 ---- */

  function buildGraph(entry, opts) {
    opts = opts || {};
    var readFile = makeFileReader(opts);
    var entryPath = normalizePath(entry);
    var nodes = {};   // path -> {path, source, parsed, deps:[path], missing}
    var edges = [];   // {from, to, specifier}
    var missing = []; // {from, specifier, candidates}
    var cycles = [];
    var order = [];   // 拓撲序：相依在前、entry 最後
    var state = {};   // path -> 1 造訪中 / 2 完成
    var stack = [];

    function visit(path) {
      if (state[path] === 2) return;
      if (state[path] === 1) {
        var idx = stack.indexOf(path);
        cycles.push(stack.slice(idx).concat([path]));
        return;
      }
      var source = readFile(path);
      if (source === null) {
        nodes[path] = { path: path, source: null, parsed: null, deps: [], missing: true };
        state[path] = 2;
        return;
      }
      state[path] = 1;
      stack.push(path);
      var parsed = parseModule(source, path);
      var node = {
        path: path, source: source, parsed: parsed, deps: [], missing: false,
        depth: stack.length - 1
      };
      nodes[path] = node;
      parsed.imports.forEach(function (imp) {
        var resolved = resolveSpecifier(imp.specifier, path, opts, readFile);
        imp.resolved = resolved;
        if (!resolved) {
          var candidates = specifierCandidates(imp.specifier, path, opts);
          missing.push({ from: path, specifier: imp.specifier, candidates: candidates, line: imp.line });
          edges.push({ from: path, to: null, specifier: imp.specifier, missing: true });
          return;
        }
        if (node.deps.indexOf(resolved) < 0) node.deps.push(resolved);
        edges.push({ from: path, to: resolved, specifier: imp.specifier, missing: false });
        visit(resolved);
      });
      stack.pop();
      state[path] = 2;
      order.push(path);
    }

    visit(entryPath);

    // 去重循環（同一循環可能被多條邊觸發）
    var seenCycle = {};
    cycles = cycles.filter(function (cycle) {
      var key = cycle.slice(0, -1).slice().sort().join('|');
      if (seenCycle[key]) return false;
      seenCycle[key] = true;
      return true;
    });

    var parseErrors = [];
    keysOf(nodes).forEach(function (p) {
      var node = nodes[p];
      if (node.parsed) {
        node.parsed.errors.forEach(function (e) {
          parseErrors.push({ path: p, line: e.line, message: e.message });
        });
      }
    });

    return {
      entry: entryPath,
      nodes: nodes,
      edges: edges,
      order: order,
      cycles: cycles,
      missing: missing,
      parseErrors: parseErrors,
      ok: missing.length === 0 && cycles.length === 0 && parseErrors.length === 0 &&
        !(nodes[entryPath] && nodes[entryPath].missing),
      stats: {
        modules: keysOf(nodes).filter(function (p) { return !nodes[p].missing; }).length,
        edges: edges.length,
        maxDepth: keysOf(nodes).reduce(function (m, p) {
          return Math.max(m, nodes[p].depth || 0);
        }, 0)
      }
    };
  }

  // Tarjan 強連通分量：找出所有互相循環的模組群組
  function stronglyConnected(graph) {
    var index = 0;
    var indices = {}, lowlink = {}, onStack = {}, stack = [], result = [];
    function strongConnect(v) {
      indices[v] = index;
      lowlink[v] = index;
      index++;
      stack.push(v);
      onStack[v] = true;
      var node = graph.nodes[v];
      (node ? node.deps : []).forEach(function (w) {
        if (indices[w] === undefined) {
          strongConnect(w);
          lowlink[v] = Math.min(lowlink[v], lowlink[w]);
        } else if (onStack[w]) {
          lowlink[v] = Math.min(lowlink[v], indices[w]);
        }
      });
      if (lowlink[v] === indices[v]) {
        var component = [];
        var w;
        do {
          w = stack.pop();
          onStack[w] = false;
          component.push(w);
        } while (w !== v);
        if (component.length > 1) result.push(component.reverse());
        else if (node && node.deps.indexOf(v) >= 0) result.push(component); // 自我循環
      }
    }
    keysOf(graph.nodes).forEach(function (v) {
      if (indices[v] === undefined && !graph.nodes[v].missing) strongConnect(v);
    });
    return result;
  }

  function formatGraph(graph) {
    var lines = [];
    lines.push('模組圖：入口 ' + graph.entry + '，共 ' + graph.stats.modules +
      ' 個模組、' + graph.stats.edges + ' 條相依邊、最大深度 ' + graph.stats.maxDepth);
    lines.push('打包順序（相依在前）：');
    graph.order.forEach(function (p, i) {
      lines.push('  ' + (i + 1) + '. ' + p);
    });
    if (graph.cycles.length) {
      lines.push('循環相依：');
      graph.cycles.forEach(function (c) { lines.push('  ' + c.join(' → ')); });
    }
    if (graph.missing.length) {
      lines.push('找不到的模組：');
      graph.missing.forEach(function (m) {
        lines.push('  ' + m.from + ' 第 ' + m.line + ' 行 import "' + m.specifier + '"');
      });
    }
    if (graph.parseErrors.length) {
      lines.push('解析錯誤：');
      graph.parseErrors.forEach(function (e) {
        lines.push('  ' + e.path + (e.line ? ' 第 ' + e.line + ' 行' : '') + '：' + e.message);
      });
    }
    return lines.join('\n');
  }

  /* ---- 打包：每個模組包進閉包，回傳匯出 map；import 改成取值 ---- */

  function moduleVarName(index) { return '__mod_' + index; }

  function transformModule(node, varByPath, graph) {
    var parsed = node.parsed;
    var replacements = []; // {start, end, text}

    parsed.statements.forEach(function (stmt) {
      var data = stmt.data;
      if (stmt.kind === 'import' || stmt.kind === 'import-side-effect') {
        var imp = data;
        var targetVar = imp.resolved ? varByPath[imp.resolved] : null;
        var lines = [];
        if (!targetVar) {
          lines.push('// （找不到模組 "' + imp.specifier + '"，以空物件代替）');
          targetVar = '{}';
        }
        if (imp.namespace) lines.push('let ' + imp.namespace + ' = ' + targetVar + ';');
        if (imp.defaultName) lines.push('let ' + imp.defaultName + ' = ' + targetVar + '.default;');
        imp.named.forEach(function (n) {
          lines.push('let ' + n.local + ' = ' + targetVar + '.' + n.imported + ';');
        });
        if (imp.sideEffectOnly) lines.push('// side-effect import: ' + imp.specifier);
        replacements.push({ start: stmt.start, end: stmt.end, text: lines.join('\n') });
      } else if (stmt.kind === 'export-from' || stmt.kind === 'export-list') {
        replacements.push({ start: stmt.start, end: stmt.end, text: '' });
      } else if (stmt.kind === 'export-default') {
        replacements.push({
          start: stmt.start, end: stmt.end,
          text: data.isDeclaration ? '' : 'let __default = '
        });
      } else if (stmt.kind === 'export-decl') {
        replacements.push({ start: stmt.start, end: stmt.end, text: '' });
      }
    });

    var body = node.source;
    replacements.sort(function (a, b) { return b.start - a.start; })
      .forEach(function (r) {
        body = body.slice(0, r.start) + r.text + body.slice(r.end);
      });

    // 組匯出 map：具名、default、re-export、export *（展開目標匯出名）
    var entries = [];
    var seen = {};
    function addEntry(exported, expr) {
      if (seen[exported]) return;
      seen[exported] = true;
      entries.push(exported + ': ' + expr);
    }
    parsed.exports.forEach(function (exp) {
      if (exp.kind === 'declaration' || exp.kind === 'list') {
        exp.named.forEach(function (n) { addEntry(n.exported, n.local); });
      } else if (exp.kind === 'default') {
        addEntry('default', exp.local);
      } else if (exp.kind === 'reexport') {
        var imp = parsed.imports.filter(function (i) {
          return i.reexport && i.specifier === exp.specifier;
        })[0];
        var targetVar = imp && imp.resolved ? varByPath[imp.resolved] : '{}';
        if (exp.star) {
          var targetNode = imp && imp.resolved ? graph.nodes[imp.resolved] : null;
          var names = targetNode && targetNode.parsed
            ? targetNode.parsed.exportNames : [];
          names.forEach(function (name) {
            if (name !== 'default') addEntry(name, targetVar + '.' + name);
          });
        } else {
          exp.named.forEach(function (n) {
            addEntry(n.exported, targetVar + '.' + n.imported);
          });
        }
      }
    });

    var indented = body.replace(/\n+$/, '').split('\n').map(function (line) {
      return line ? '  ' + line : line;
    }).join('\n');
    return 'let ' + varByPath[node.path] + ' = (fn() {\n' + indented +
      '\n  return {' + entries.join(', ') + '};\n})();';
  }

  function bundle(entry, opts) {
    opts = opts || {};
    var graph = opts.graph || buildGraph(entry, opts);
    if (graph.nodes[graph.entry] && graph.nodes[graph.entry].missing) {
      throw new Error('找不到入口模組：' + graph.entry);
    }
    if (graph.missing.length && !opts.allowMissing) {
      throw new Error('打包失敗，找不到模組：' + graph.missing.map(function (m) {
        return '"' + m.specifier + '"（來自 ' + m.from + '）';
      }).join('、'));
    }
    if (graph.cycles.length && !opts.allowCycles) {
      throw new Error('打包失敗，偵測到循環相依：' +
        graph.cycles.map(function (c) { return c.join(' → '); }).join('；'));
    }
    var varByPath = {};
    graph.order.forEach(function (p, i) { varByPath[p] = moduleVarName(i); });
    var parts = [
      '// WhiskyBoss bundle — 入口：' + graph.entry,
      '// 模組數：' + graph.order.length + '（相依在前，入口最後）',
      '// 由 lang2-packages 產生；registry 套件為示意資料。'
    ];
    graph.order.forEach(function (p) {
      parts.push('// ---- 模組：' + p + ' ----');
      parts.push(transformModule(graph.nodes[p], varByPath, graph));
    });
    var entryVar = varByPath[graph.entry];
    parts.push('let __entry = ' + entryVar + ';');
    var source = parts.join('\n') + '\n';
    if (opts.returnGraph) {
      return { source: source, graph: graph, order: graph.order.slice(), entryVar: entryVar };
    }
    return source;
  }

  function runModule(entry, opts) {
    opts = opts || {};
    var bundled = bundle(entry, Object.assign({}, opts, { returnGraph: true }));
    var lang = KOS.lang;
    if (!lang || typeof lang.run !== 'function') {
      // 沒有語言執行環境時，依約定直接回傳 bundle 原始碼
      return bundled.source;
    }
    var result = lang.run(bundled.source, opts.runOptions || {});
    return {
      ok: !!(result && result.ok),
      output: result ? result.output : '',
      error: result ? result.error : null,
      value: result ? result.value : undefined,
      bundle: bundled.source,
      order: bundled.order,
      graph: bundled.graph
    };
  }

  /* ================================================================
   * 專案鷹架與發佈（模擬）
   * ================================================================ */

  var PACKAGE_NAME_RE = /^[a-z][a-z0-9-]{1,63}$/;
  var RESERVED_NAMES = ['kavalan', 'core', 'std', 'admin', 'registry', 'root', 'test'];

  function validatePackageName(name) {
    var errors = [];
    if (!name || typeof name !== 'string') errors.push('套件名稱必須是非空字串');
    else {
      if (!PACKAGE_NAME_RE.test(name)) {
        errors.push('名稱「' + name + '」不符合規則：小寫字母開頭，僅含小寫字母、數字與連字號，長度 2~64');
      }
      if (name.indexOf('--') >= 0) errors.push('名稱不可包含連續連字號');
      if (name.charAt(name.length - 1) === '-') errors.push('名稱不可用連字號結尾');
      if (RESERVED_NAMES.indexOf(name) >= 0) errors.push('名稱「' + name + '」為保留字');
    }
    return errors;
  }

  function initProject(name, opts) {
    opts = opts || {};
    var nameErrors = validatePackageName(name);
    if (nameErrors.length) {
      return { ok: false, errors: nameErrors, message: nameErrors.join('；') };
    }
    var fs = getFS(opts);
    var dir = normalizePath(opts.dir || joinPath('/home/user/projects', name));
    if (fsExists(fs, joinPath(dir, 'kavalan.json')) && !opts.force) {
      return {
        ok: false,
        message: '專案已存在：' + dir + '（加 {force:true} 可覆寫）'
      };
    }
    var manifest = {
      name: name,
      version: opts.version || '0.1.0',
      description: opts.description || (name + ' — WhiskyBoss 專案（示意鷹架）'),
      author: opts.author || 'bozo',
      license: 'MIT',
      main: 'src/main.kv',
      dependencies: clone(opts.dependencies || {}),
      scripts: {
        start: 'kv run src/main.kv',
        test: 'kv run tests/main.test.kv'
      },
      registry: REGISTRY_LABEL
    };
    var mainSource =
      '// ' + name + ' — 主程式\n' +
      '// 執行方式：在 WhiskyBoss IDE 開啟本檔，或用模組系統 runModule 打包執行。\n' +
      'import { greet } from "./lib.kv";\n\n' +
      'print(greet("' + name + '"));\n' +
      'print("專案鷹架建立完成，開始寫程式吧！");\n';
    var libSource =
      '// ' + name + ' 的共用函式庫\n' +
      'export fn greet(who) {\n' +
      '  return "你好，" + who + "！";\n' +
      '}\n\n' +
      'export let VERSION = "' + manifest.version + '";\n';
    var testSource =
      '// ' + name + ' 的煙霧測試（示意）\n' +
      'import { greet } from "../src/lib.kv";\n\n' +
      'let msg = greet("世界");\n' +
      'if (len(msg) > 0) { print("通過：greet 回傳非空字串"); }\n' +
      'else { print("失敗：greet 回傳空字串"); }\n';
    var readme =
      '# ' + name + '\n\n' + manifest.description + '\n\n' +
      '## 開始\n\n' +
      '1. 編輯 `src/main.kv`（主程式）與 `src/lib.kv`（共用函式）。\n' +
      '2. 用套件管理安裝相依（' + REGISTRY_LABEL + '），lockfile 為 `kavalan-lock.json`。\n' +
      '3. 在 `kavalan.json` 的 `dependencies` 宣告需要的套件與版本範圍。\n\n' +
      '## 結構\n\n' +
      '- `kavalan.json` — 專案清單\n' +
      '- `src/main.kv` — 入口模組\n' +
      '- `src/lib.kv` — 共用函式庫\n' +
      '- `tests/main.test.kv` — 煙霧測試\n';
    var files = [
      { path: 'kavalan.json', content: JSON.stringify(manifest, null, 2) + '\n' },
      { path: 'src/main.kv', content: mainSource },
      { path: 'src/lib.kv', content: libSource },
      { path: 'tests/main.test.kv', content: testSource },
      { path: 'README.md', content: readme },
      { path: '.gitignore', content: '.kavalan/\n*.log\n' }
    ];
    files.forEach(function (f) {
      fsWriteFile(fs, joinPath(dir, f.path), f.content);
    });
    return {
      ok: true,
      dir: dir,
      manifest: manifest,
      files: files.map(function (f) { return joinPath(dir, f.path); }),
      entry: joinPath(dir, 'src/main.kv'),
      message: '專案「' + name + '」已建立於 ' + dir + '。'
    };
  }

  function readProject(dir, opts) {
    var fs = getFS(opts);
    var manifestPath = joinPath(dir, 'kavalan.json');
    var text = fsReadMaybe(fs, manifestPath);
    if (!text) return null;
    try {
      var manifest = JSON.parse(text);
      manifest.__dir = normalizePath(dir);
      return manifest;
    } catch (e) {
      return null;
    }
  }

  function addDependency(dir, name, range, opts) {
    opts = opts || {};
    var manifest = readProject(dir, opts);
    if (!manifest) return { ok: false, message: '找不到專案清單：' + joinPath(dir, 'kavalan.json') };
    if (!isValidRange(range || '*')) {
      return { ok: false, message: '版本範圍無效：「' + range + '」' };
    }
    manifest.dependencies = manifest.dependencies || {};
    manifest.dependencies[name] = range || '*';
    var toWrite = clone(manifest);
    delete toWrite.__dir;
    fsWriteFile(getFS(opts), joinPath(dir, 'kavalan.json'),
      JSON.stringify(toWrite, null, 2) + '\n');
    var result = { ok: true, manifest: toWrite, message: '已把 ' + name + '@' + (range || '*') + ' 加入相依。' };
    if (opts.install) {
      result.install = install(name, range || '*', opts);
      result.ok = result.install.ok;
    }
    return result;
  }

  function installFromProject(dir, opts) {
    var manifest = readProject(dir, opts);
    if (!manifest) return { ok: false, message: '找不到專案清單：' + joinPath(dir, 'kavalan.json') };
    var deps = manifest.dependencies || {};
    if (!keysOf(deps).length) {
      return { ok: true, installed: [], message: '專案沒有宣告任何相依。' };
    }
    return installMany(deps, opts);
  }

  /* ---- 發佈模擬：驗證後加入本機目錄（示意，不上傳任何伺服器） ---- */

  function validatePackage(manifest, files, catalog) {
    var errors = [];
    var warnings = [];
    manifest = manifest || {};
    errors = errors.concat(validatePackageName(manifest.name));
    if (!isValidSemver(manifest.version || '')) {
      errors.push('版本「' + manifest.version + '」不是有效的 semver（例如 1.0.0）');
    }
    if (!manifest.description || String(manifest.description).trim().length < 10) {
      errors.push('說明太短：description 至少需要 10 個字');
    }
    if (!manifest.author) warnings.push('未填作者（author），建議補上');
    if (!manifest.license) warnings.push('未填授權（license），建議補上');
    if (manifest.keywords && !Array.isArray(manifest.keywords)) {
      errors.push('keywords 必須是陣列');
    }
    var deps = manifest.dependencies || {};
    var index = catalogIndex(catalog);
    keysOf(deps).forEach(function (dep) {
      if (dep === manifest.name) errors.push('套件不能相依自己');
      else if (!index[dep]) errors.push('相依套件「' + dep + '」不在 registry 中（示意）');
      if (!isValidRange(deps[dep])) {
        errors.push('相依「' + dep + '」的版本範圍無效：「' + deps[dep] + '」');
      }
    });

    var fileList = [];
    if (Array.isArray(files)) fileList = files;
    else if (isPlainObject(files)) {
      fileList = keysOf(files).map(function (p) { return { path: p, content: files[p] }; });
    }
    if (!fileList.length) errors.push('沒有任何檔案可發佈');
    var totalSize = 0;
    var hasIndex = false;
    fileList.forEach(function (f) {
      var rel = safePackageFilePath(f.path);
      if (!rel) {
        errors.push('檔案路徑不安全：「' + f.path + '」');
        return;
      }
      if (rel === 'index.kv' || rel === (manifest.main || '')) hasIndex = true;
      totalSize += byteLength(f.content == null ? '' : String(f.content));
      if (/\.kv$/.test(rel)) {
        var parsed = parseModule(String(f.content || ''), rel);
        parsed.errors.forEach(function (e) {
          errors.push(rel + ' 解析錯誤：' + e.message);
        });
      }
    });
    if (fileList.length && !hasIndex) {
      errors.push('缺少入口檔案 index.kv（或 manifest.main 指向的檔案）');
    }
    if (totalSize > 512 * 1024) {
      errors.push('套件太大：' + formatBytes(totalSize) + '，上限 512 KB（示意限制）');
    }
    var indexFile = fileList.filter(function (f) { return f.path === 'index.kv'; })[0];
    if (indexFile && parseModule(String(indexFile.content || '')).exportNames.length === 0) {
      warnings.push('index.kv 沒有任何 export，別人 import 後將拿不到東西');
    }
    return {
      ok: errors.length === 0,
      errors: errors,
      warnings: warnings,
      totalSize: totalSize,
      fileCount: fileList.length
    };
  }

  function publish(manifest, files, opts) {
    opts = opts || {};
    var catalog = opts.catalog || PACKAGES;
    var validation = validatePackage(manifest, files, catalog);
    if (!validation.ok) {
      return {
        ok: false,
        errors: validation.errors,
        warnings: validation.warnings,
        message: '發佈驗證失敗（示意）：' + validation.errors.join('；')
      };
    }
    var fileList = Array.isArray(files) ? files : keysOf(files).map(function (p) {
      return { path: p, content: files[p] };
    });
    fileList = fileList.map(function (f) {
      return { path: safePackageFilePath(f.path), content: String(f.content == null ? '' : f.content) };
    });
    if (!fileList.some(function (f) { return f.path === 'README.md'; })) {
      fileList.push({
        path: 'README.md',
        content: '# ' + manifest.name + '\n\n' + manifest.description +
          '\n\n（由 ' + REGISTRY_LABEL + ' 發佈模擬自動產生）\n'
      });
    }
    var size = fileList.reduce(function (t, f) { return t + byteLength(f.content); }, 0);
    var versionEntryNew = {
      version: manifest.version,
      dependencies: clone(manifest.dependencies || {}),
      size: size,
      integrity: integrityOf(fileList.map(function (f) { return f.content; }).join('')),
      files: fileList,
      deprecated: false
    };

    var existing = null;
    for (var i = 0; i < catalog.length; i++) {
      if (catalog[i].name === manifest.name) { existing = catalog[i]; break; }
    }
    if (existing) {
      var existingVersions = (existing.versions || []).map(function (v) {
        return typeof v === 'string' ? v : v.version;
      });
      if (existingVersions.indexOf(manifest.version) >= 0) {
        return {
          ok: false,
          errors: ['版本 ' + manifest.version + ' 已存在，registry 不允許覆寫（示意規則）'],
          warnings: validation.warnings,
          message: '發佈失敗：' + manifest.name + '@' + manifest.version + ' 已存在。'
        };
      }
      var highest = sortSemver(existingVersions).pop();
      if (highest && compareSemver(manifest.version, highest) < 0) {
        validation.warnings.push('新版本 ' + manifest.version +
          ' 低於目前最高版 ' + highest + '，latest 將維持不變');
      }
      existing.versions.push(versionEntryNew);
      existing.versions.sort(function (a, b) {
        return compareSemver(a.version || a, b.version || b);
      });
      var sortedVersions = sortSemver(existing.versions.map(function (v) {
        return typeof v === 'string' ? v : v.version;
      }));
      existing.latest = sortedVersions[sortedVersions.length - 1];
      if (existing.latest === manifest.version) {
        existing.description = manifest.description;
        existing.dependencies = clone(manifest.dependencies || {});
        existing.files = fileList;
        existing.size = size;
      }
    } else {
      catalog.push({
        name: manifest.name,
        description: manifest.description,
        author: manifest.author || '未知',
        keywords: manifest.keywords || [],
        license: manifest.license || 'MIT（示意）',
        homepage: 'kavalan-registry://' + manifest.name + '（示意）',
        downloads: 0,
        size: size,
        latest: manifest.version,
        versions: [versionEntryNew],
        dependencies: clone(manifest.dependencies || {}),
        files: fileList,
        simulated: true
      });
    }
    return {
      ok: true,
      name: manifest.name,
      version: manifest.version,
      size: size,
      integrity: versionEntryNew.integrity,
      warnings: validation.warnings,
      simulated: true,
      message: '已發佈 ' + manifest.name + '@' + manifest.version + ' 到 ' +
        REGISTRY_LABEL + '（僅本機模擬，未上傳）。'
    };
  }

  function deprecate(name, version, message, opts) {
    opts = opts || {};
    var catalog = opts.catalog || PACKAGES;
    for (var i = 0; i < catalog.length; i++) {
      if (catalog[i].name !== name) continue;
      var found = false;
      (catalog[i].versions || []).forEach(function (v) {
        if (isPlainObject(v) && (!version || v.version === version)) {
          v.deprecated = message || '此版本已棄用（示意）';
          found = true;
        }
      });
      return found
        ? { ok: true, message: '已標記 ' + name + (version ? '@' + version : '') + ' 為棄用（示意）。' }
        : { ok: false, message: '找不到版本：' + name + '@' + version };
    }
    return { ok: false, message: '找不到套件：「' + name + '」' };
  }

  /* ================================================================
   * 對外 API
   * ================================================================ */

  var semverApi = {
    parse: parseSemver,
    valid: isValidSemver,
    format: formatSemver,
    coerce: coerceSemver,
    compare: compareSemver,
    eq: semverEq, neq: semverNeq,
    gt: semverGt, gte: semverGte, lt: semverLt, lte: semverLte,
    sort: sortSemver,
    increment: incrementSemver,
    diff: diffSemver,
    parseRange: parseRange,
    validRange: isValidRange,
    formatRange: formatRange,
    explainRange: explainRange,
    satisfies: satisfies,
    maxSatisfying: maxSatisfying,
    minSatisfying: minSatisfying,
    filterSatisfying: filterSatisfying,
    rangesIntersect: rangesIntersect
  };

  KOS.lang2.PACKAGES = PACKAGES;
  KOS.lang2.semver = semverApi;
  KOS.lang2.packages = {
    REGISTRY_LABEL: REGISTRY_LABEL,
    PACKAGES_ROOT: PACKAGES_ROOT,
    LOCK_PATH: LOCK_PATH,
    catalog: PACKAGES,
    semver: semverApi,
    // registry 查詢（示意）
    search: searchPackages,
    info: packageInfo,
    formatInfo: formatInfo,
    formatSearchResults: formatSearchResults,
    dependents: dependentsOf,
    stats: registryStats,
    // 相依解析
    resolve: resolveDependencies,
    resolveOne: resolveOne,
    formatPlan: formatPlan,
    dependencyTree: dependencyTree,
    explainConflict: explainConflict,
    // 安裝管理
    install: install,
    installMany: installMany,
    uninstall: uninstall,
    listInstalled: listInstalled,
    isInstalled: isInstalled,
    outdated: outdated,
    formatOutdated: formatOutdated,
    update: update,
    verifyInstalled: verifyInstalled,
    installFromLock: installFromLock,
    readLock: readLock,
    writeLock: writeLock,
    packageDir: packageDir,
    // 專案與發佈（示意）
    initProject: initProject,
    readProject: readProject,
    addDependency: addDependency,
    installFromProject: installFromProject,
    validatePackage: validatePackage,
    validatePackageName: validatePackageName,
    publish: publish,
    deprecate: deprecate,
    // FS
    createMemoryFS: createMemoryFS,
    memoryFS: memoryFS,
    getFS: getFS,
    setFS: setFS,
    usingMemoryFS: usingMemoryFS,
    formatBytes: formatBytes
  };

  KOS.lang2.modules = {
    parseModule: parseModule,
    buildGraph: buildGraph,
    stronglyConnected: stronglyConnected,
    formatGraph: formatGraph,
    bundle: bundle,
    runModule: runModule,
    resolveSpecifier: resolveSpecifier,
    specifierCandidates: specifierCandidates,
    isRelativeSpecifier: isRelativeSpecifier,
    maskComments: maskComments
  };
})();
