var KOS = globalThis.KOS || (globalThis.KOS = {});
/* WhiskyBoss OS — Shell（終端機指令解譯器 + 終端機 App）
 * 純邏輯部分不依賴 DOM，可在 Node 載入測試；UI 註冊以 document 守衛。
 * 指令回傳 { out: string, err?: string, code: number }：
 *   out 是標準輸出（管線傳遞用），err 直接送到 io.printErr（不進管線）。
 */
(function () {
  'use strict'; var HOME_DIR = '/home/user';
  var HOSTNAME = 'kavalan';

  /* ---------------- 基本工具 ---------------- */
  function isObj(v) { return v !== null && typeof v === 'object'; }
  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function repeatStr(s, n) { var r = ''; for (var i = 0; i < n; i++) r += s; return r; }
  function padRight(s, w) { s = String(s); while (displayWidth(s) < w) s += ' '; return s; }
  function padLeft(s, w) { s = String(s); while (displayWidth(s) < w) s = ' ' + s; return s; }
  /* 粗略顯示寬度：CJK / 全形字元算 2，其餘算 1（給 cowsay、表格對齊用） */
  function displayWidth(s) {
    var w = 0; s = String(s);
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if ((c >= 0x1100 && c <= 0x115F) || (c >= 0x2E80 && c <= 0xA4CF) ||
          (c >= 0xAC00 && c <= 0xD7A3) || (c >= 0xF900 && c <= 0xFAFF) ||
          (c >= 0xFE30 && c <= 0xFE6F) || (c >= 0xFF00 && c <= 0xFF60) ||
          (c >= 0xFFE0 && c <= 0xFFE6)) w += 2;
      else w += 1;
    } return w;
  }
  function formatSize(bytes) {
    if (typeof bytes !== 'number' || !isFinite(bytes) || bytes < 0) bytes = 0;
    if (bytes < 1024) return bytes + ' B'; var units = ['KB', 'MB', 'GB', 'TB'];
    var v = bytes / 1024, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' ' + units[i];
  }
  function formatDateTime(ms) {
    if (!ms && ms !== 0) return '---- -- -- --:--'; var d = new Date(ms);
    if (isNaN(d.getTime())) return '---- -- -- --:--';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function formatDuration(ms) {
    if (typeof ms !== 'number' || ms < 0) return '未知'; var sec = Math.floor(ms / 1000);
    var d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600);
    var m = Math.floor((sec % 3600) / 60), s = sec % 60; var parts = [];
    if (d) parts.push(d + ' 天'); if (h) parts.push(h + ' 小時');
    if (m) parts.push(m + ' 分'); parts.push(s + ' 秒');
    return parts.join(' ');
  }
  function levenshtein(a, b) {
    var m = a.length, n = b.length; if (!m) return n;
    if (!n) return m; var prev = [], cur = [], i, j;
    for (j = 0; j <= n; j++) prev[j] = j; for (i = 1; i <= m; i++) {
      cur[0] = i; for (j = 1; j <= n; j++) {
        var cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      } var tmp = prev; prev = cur; cur = tmp;
    } return prev[n];
  }
  function nearestCommand(name, names) {
    var best = null, bestDist = Infinity; for (var i = 0; i < names.length; i++) {
      var d = levenshtein(name.toLowerCase(), names[i].toLowerCase());
      if (d < bestDist) { bestDist = d; best = names[i]; }
    }
    var limit = Math.max(2, Math.floor(name.length / 2)); return bestDist <= limit ? best : null;
  }
  function globToRegExp(pattern) {
    var re = '^'; for (var i = 0; i < pattern.length; i++) {
      var ch = pattern.charAt(i); if (ch === '*') re += '.*';
      else if (ch === '?') re += '.';
      else if ('\\^$.|+()[]{}'.indexOf(ch) >= 0) re += '\\' + ch;
      else re += ch;
    } return new RegExp(re + '$');
  }
  function splitLines(text) {
    if (text === '' || text === null || text === undefined) return [];
    var lines = String(text).split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines;
  }
  function ensureTrailingNewline(text) {
    if (text && text.charAt(text.length - 1) !== '\n') return text + '\n';
    return text || '';
  }
  function countWords(text) {
    var m = String(text).match(/\S+/g); return m ? m.length : 0;
  }
  function byteLengthUtf8(text) {
    var n = 0; for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i); if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xD800 && c <= 0xDBFF) { n += 4; i++; }
      else n += 3;
    } return n;
  }
  /* UTF-8 安全的 base64（不依賴 Buffer / atob / btoa，瀏覽器與 Node 通用） */
  var B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function utf8Encode(text) {
    var bytes = []; for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF && i + 1 < text.length) {
        var c2 = text.charCodeAt(i + 1); if (c2 >= 0xDC00 && c2 <= 0xDFFF) {
          c = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00); i++;
        }
      } if (c < 0x80) bytes.push(c);
      else if (c < 0x800) bytes.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
      else if (c < 0x10000) bytes.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
      else bytes.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 0x3F), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
    } return bytes;
  }
  function utf8Decode(bytes) {
    var out = '', i = 0; while (i < bytes.length) {
      var b = bytes[i]; var cp, extra;
      if (b < 0x80) { cp = b; extra = 0; }
      else if ((b & 0xE0) === 0xC0) { cp = b & 0x1F; extra = 1; }
      else if ((b & 0xF0) === 0xE0) { cp = b & 0x0F; extra = 2; }
      else if ((b & 0xF8) === 0xF0) { cp = b & 0x07; extra = 3; }
      else throw new Error('無效的 UTF-8 位元組');
      if (i + extra >= bytes.length && extra > 0) throw new Error('UTF-8 序列不完整');
      for (var j = 1; j <= extra; j++) {
        var cb = bytes[i + j];
        if ((cb & 0xC0) !== 0x80) throw new Error('無效的 UTF-8 位元組');
        cp = (cp << 6) | (cb & 0x3F);
      }
      i += extra + 1; if (cp > 0xFFFF) {
        cp -= 0x10000;
        out += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
      } else out += String.fromCharCode(cp);
    } return out;
  }
  function base64Encode(text) {
    var bytes = utf8Encode(text), out = ''; for (var i = 0; i < bytes.length; i += 3) {
      var b0 = bytes[i], b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
      var b2 = i + 2 < bytes.length ? bytes[i + 2] : 0; out += B64_ALPHABET.charAt(b0 >> 2);
      out += B64_ALPHABET.charAt(((b0 & 0x03) << 4) | (b1 >> 4));
      out += i + 1 < bytes.length ? B64_ALPHABET.charAt(((b1 & 0x0F) << 2) | (b2 >> 6)) : '=';
      out += i + 2 < bytes.length ? B64_ALPHABET.charAt(b2 & 0x3F) : '=';
    } return out;
  }
  function base64Decode(text) {
    var clean = String(text).replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) {
      throw new Error('不是有效的 base64 字串');
    } var bytes = [], buf = 0, bits = 0;
    for (var i = 0; i < clean.length; i++) {
      var ch = clean.charAt(i); if (ch === '=') break;
      var v = B64_ALPHABET.indexOf(ch); if (v < 0) throw new Error('不是有效的 base64 字串');
      buf = (buf << 6) | v; bits += 6;
      if (bits >= 8) { bits -= 8; bytes.push((buf >> bits) & 0xFF); }
    } return utf8Decode(bytes);
  }

  /* ---------------- 與 KOS 其他模組的介面（全部防禦性存取） ---------------- */
  function getFs() { return isObj(KOS.fs) ? KOS.fs : null; }
  function getUsername() {
    try {
      if (isObj(KOS.settings) && typeof KOS.settings.get === 'function') {
        var u = KOS.settings.get('username'); if (u) return String(u);
      }
    } catch (e) { /* 設定模組異常時退回預設 */ }
    return 'user';
  }
  function getVersion() { return KOS.version ? String(KOS.version) : '1.0.0'; }
  function getApps() {
    if (Array.isArray(KOS.apps)) return KOS.apps.slice(); if (isObj(KOS.apps)) {
      return Object.keys(KOS.apps).map(function (id) {
        var def = KOS.apps[id] || {};
        return { id: def.id || id, name: def.name || id, icon: def.icon || '',
                 category: def.category || '' };
      });
    } return null;
  }
  function getWindows() {
    try {
      if (isObj(KOS.wm) && typeof KOS.wm.windows === 'function') {
        var wins = KOS.wm.windows(); if (Array.isArray(wins)) return wins;
      }
    } catch (e) { /* WM 尚未就緒 */ }
    return null;
  }
  function windowTitle(win) {
    try {
      if (win.title) return String(win.title);
      if (win.titleEl && win.titleEl.textContent) return String(win.titleEl.textContent);
    } catch (e) { /* 忽略 */ }
    return win.appId ? String(win.appId) : '(無標題)';
  }
  /* 路徑正規化：優先用 KOS.fs.resolve，否則自己處理 . / .. / ~ */
  function normalizePath(path) {
    var parts = String(path).split('/'), out = []; for (var i = 0; i < parts.length; i++) {
      var p = parts[i]; if (p === '' || p === '.') continue;
      if (p === '..') out.pop();
      else out.push(p);
    } return '/' + out.join('/');
  }
  function resolvePath(session, path) {
    var p = String(path === undefined || path === null ? '' : path);
    if (p === '~') p = HOME_DIR;
    else if (p.indexOf('~/') === 0) p = HOME_DIR + p.slice(1); var fs = getFs();
    if (fs && typeof fs.resolve === 'function') {
      try {
        var r = fs.resolve(p, session ? session.cwd : HOME_DIR);
        if (typeof r === 'string' && r) return r;
      } catch (e) { /* 退回手動正規化 */ }
    }
    if (p.charAt(0) !== '/') p = (session ? session.cwd : HOME_DIR) + '/' + p;
    return normalizePath(p);
  }
  function parentPath(path) {
    var idx = path.lastIndexOf('/'); return idx <= 0 ? '/' : path.slice(0, idx);
  }
  function baseName(path) {
    var p = String(path).replace(/\/+$/, ''); var idx = p.lastIndexOf('/');
    return idx >= 0 ? p.slice(idx + 1) : p;
  }
  function shortenHome(path) {
    if (path === HOME_DIR) return '~';
    if (path.indexOf(HOME_DIR + '/') === 0) return '~' + path.slice(HOME_DIR.length);
    return path;
  }
  function fsStat(path) {
    var fs = getFs();
    if (!fs || typeof fs.stat !== 'function') return null;
    try { return fs.stat(path) || null; } catch (e) { return null; }
  }
  function fsExists(path) {
    var fs = getFs(); if (fs && typeof fs.exists === 'function') {
      try { return !!fs.exists(path); } catch (e) { return false; }
    } return !!fsStat(path);
  }
  function fsList(path) {
    var fs = getFs();
    if (!fs || typeof fs.list !== 'function') return null; var entries = fs.list(path);
    return Array.isArray(entries) ? entries : [];
  }
  function fsRead(path) {
    var fs = getFs();
    if (!fs || typeof fs.read !== 'function') throw new Error('檔案系統尚未就緒');
    return String(fs.read(path));
  }
  function fsErrorText(cmd, path, err) {
    var code = err && err.code ? String(err.code) : '';
    if (code === 'ENOENT') return cmd + ': ' + path + ': 沒有這個檔案或目錄';
    if (code === 'EISDIR') return cmd + ': ' + path + ': 是目錄';
    if (code === 'ENOTDIR') return cmd + ': ' + path + ': 不是目錄';
    if (code === 'EEXIST') return cmd + ': ' + path + ': 已存在';
    if (code === 'ENOTEMPTY') return cmd + ': ' + path + ': 目錄不是空的';
    var msg = err && err.message ? String(err.message) : String(err || '未知錯誤');
    return cmd + ': ' + path + ': ' + msg;
  }
  function ok(out) { return { out: out || '', code: 0 }; }
  function fail(err, code) { return { out: '', err: err, code: code || 1 }; }
  function noFs(cmd) { return fail(cmd + ': 檔案系統尚未就緒（KOS.fs 不可用）'); }
  /* 旗標解析：spec = { bool: 'la', value: 'n' }，支援 -la、-n 5、-n5、--、--help */
  function parseFlags(cmd, args, spec) {
    var boolFlags = (spec && spec.bool) || ''; var valueFlags = (spec && spec.value) || '';
    var flags = {}, opts = {}, rest = [], i, j; for (i = 0; i < args.length; i++) {
      var arg = args[i];
      if (arg === '--') { rest = rest.concat(args.slice(i + 1)); break; }
      if (arg === '--help' || arg === '-h' && boolFlags.indexOf('h') < 0 && valueFlags.indexOf('h') < 0) {
        flags.help = true; continue;
      }
      if (arg.length > 1 && arg.charAt(0) === '-' && arg !== '-' && !/^-\d+$/.test(arg)) {
        var chars = arg.slice(1); var consumedNext = false;
        for (j = 0; j < chars.length; j++) {
          var ch = chars.charAt(j);
          if (boolFlags.indexOf(ch) >= 0) { flags[ch] = true; continue; }
          if (valueFlags.indexOf(ch) >= 0) {
            var inline = chars.slice(j + 1); if (inline) opts[ch] = inline;
            else if (i + 1 < args.length) { opts[ch] = args[i + 1]; consumedNext = true; }
            else return { error: cmd + ': 選項 -' + ch + ' 需要參數' };
            break;
          }
          return { error: cmd + ': 不支援的選項 -' + ch + '（輸入 help ' + cmd + ' 查看用法）' };
        } if (consumedNext) i++;
        continue;
      }
      rest.push(arg);
    } return { flags: flags, opts: opts, rest: rest };
  }

  /* ---------------- 詞法分析 ----------------
   * token: { type:'word', segments:[{text, quote:'none'|'single'|'double'}] }
   *        { type:'op', op:'|'|'||'|'&&'|';'|'>'|'>>'|'&' }
   * 變數展開延後到每個指令執行前，讓 `export A=1; echo $A` 正確運作。
   */
  function tokenize(line) {
    var tokens = [];
    var segments = null;      /* 目前累積中的 word */
    var buf = '';             /* 目前 segment 的文字 */
    var bufQuote = 'none'; var i = 0, n = line.length;
    function flushSegment() {
      if (buf !== '' || bufQuote !== 'none') {
        if (!segments) segments = []; segments.push({ text: buf, quote: bufQuote });
      }
      buf = ''; bufQuote = 'none';
    }
    function flushWord() {
      flushSegment();
      if (segments) { tokens.push({ type: 'word', segments: segments }); segments = null; }
    }
    function pushOp(op) { flushWord(); tokens.push({ type: 'op', op: op }); }
    while (i < n) {
      var ch = line.charAt(i);
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
        flushWord(); i++; continue;
      }
      if (ch === '#' && !segments && buf === '') break;   /* 註解到行尾 */
      if (ch === "'") {
        flushSegment(); var endS = line.indexOf("'", i + 1);
        if (endS < 0) return { error: 'shell: 單引號未閉合' }; if (!segments) segments = [];
        segments.push({ text: line.slice(i + 1, endS), quote: 'single' });
        i = endS + 1; continue;
      } if (ch === '"') {
        flushSegment(); var j = i + 1, text = '', closed = false;
        while (j < n) {
          var cj = line.charAt(j); if (cj === '"') { closed = true; break; }
          if (cj === '\\' && j + 1 < n) {
            var nx = line.charAt(j + 1); if (nx === 'n') text += '\n';
            else if (nx === 't') text += '\t';
            else if (nx === '"' || nx === '\\' || nx === '$') text += '\\' + nx;
            else text += '\\' + nx; j += 2; continue;
          }
          text += cj; j++;
        } if (!closed) return { error: 'shell: 雙引號未閉合' };
        if (!segments) segments = []; segments.push({ text: text, quote: 'double' });
        i = j + 1; continue;
      } if (ch === '\\') {
        if (i + 1 < n) { buf += line.charAt(i + 1); i += 2; }
        else i++; continue;
      }
      if (ch === '|' && line.charAt(i + 1) === '|') { pushOp('||'); i += 2; continue; }
      if (ch === '&' && line.charAt(i + 1) === '&') { pushOp('&&'); i += 2; continue; }
      if (ch === '>' && line.charAt(i + 1) === '>') { pushOp('>>'); i += 2; continue; }
      if (ch === '|' || ch === ';' || ch === '>' || ch === '&') { pushOp(ch); i++; continue; }
      buf += ch; i++;
    }
    flushWord(); return { tokens: tokens };
  }
  function expandSegmentText(text, session) {
    return text.replace(/\\(\$|"|\\|\n)/g, function (m, c) { return '\u0001' + c; })
      .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)|\$\?/g,
        function (m, braced, plain) {
          if (m === '$?') return String(session.lastCode || 0);
          var name = braced || plain;
          return hasOwn(session.env, name) ? String(session.env[name]) : '';
        })
      .replace(/\u0001/g, '');
  }
  function expandWord(word, session) {
    var out = ''; for (var i = 0; i < word.segments.length; i++) {
      var seg = word.segments[i]; var text = seg.text;
      if (seg.quote === 'single') { out += text; continue; } if (i === 0 && seg.quote === 'none') {
        if (text === '~') text = HOME_DIR;
        else if (text.indexOf('~/') === 0) text = HOME_DIR + text.slice(1);
      }
      out += expandSegmentText(text, session);
    } return out;
  }

  /* ---------------- 語法分析 ----------------
   * sequence: [{ connector:null|';'|'&&'|'||', pipeline:[stage...] }]
   * stage: { words:[wordToken...], redirect:{pathWord, append}|null }
   */
  function parseLine(line) {
    var lexed = tokenize(line); if (lexed.error) return lexed;
    var tokens = lexed.tokens; var sequence = [];
    var connector = null; var pipeline = [];
    var stage = { words: [], redirect: null }; var stageHasContent = false;
    var background = false; function endStage() {
      pipeline.push(stage); stage = { words: [], redirect: null };
      stageHasContent = false;
    }
    function endPipeline() {
      endStage();
      sequence.push({ connector: connector, pipeline: pipeline });
      pipeline = [];
    } for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      if (tok.type === 'word') { stage.words.push(tok); stageHasContent = true; continue; }
      if (tok.op === '|' ) {
        if (!stageHasContent) return { error: 'shell: 管線 | 前缺少指令' };
        endStage(); continue;
      } if (tok.op === '>' || tok.op === '>>') {
        var next = tokens[i + 1]; if (!next || next.type !== 'word') {
          return { error: 'shell: 重新導向 ' + tok.op + ' 後缺少檔案路徑' };
        }
        stage.redirect = { pathWord: next, append: tok.op === '>>' };
        stageHasContent = true; i++; continue;
      } if (tok.op === '&') {
        if (i === tokens.length - 1) { background = true; continue; }
        if (!stageHasContent && pipeline.length === 0) return { error: 'shell: & 前缺少指令' };
        endPipeline(); connector = ';'; continue;
      }
      /* ; && || */
      if (!stageHasContent && pipeline.length === 0) {
        if (sequence.length === 0 && tok.op === ';') continue;
        return { error: 'shell: ' + tok.op + ' 前缺少指令' };
      }
      endPipeline(); connector = tok.op;
    } if (stageHasContent || pipeline.length) {
      if (!stageHasContent) return { error: 'shell: 管線 | 後缺少指令' };
      endPipeline();
    } else if (connector === '&&' || connector === '||') {
      return { error: 'shell: ' + connector + ' 後缺少指令' };
    }
    return { sequence: sequence, background: background };
  }

  /* ---------------- 執行引擎 ---------------- */
  function runStage(stage, stdin, session, io) {
    var words = stage.words.map(function (w) { return expandWord(w, session); });
    /* 純賦值：FOO=bar（可多個） */
    if (words.length && words.every(function (w) { return /^[A-Za-z_][A-Za-z0-9_]*=/.test(w); })) {
      words.forEach(function (w) {
        var eq = w.indexOf('='); session.env[w.slice(0, eq)] = w.slice(eq + 1);
      }); return ok('');
    }
    if (!words.length) return ok('');   /* 只有重新導向的 stage，由外層處理 */
    var name = words[0]; var args = words.slice(1);
    var def = COMMANDS[name]; if (!def) {
      var suggestion = nearestCommand(name, Object.keys(COMMANDS));
      var msg = name + ': 找不到指令';
      if (suggestion) msg += '（你是不是想輸入「' + suggestion + '」？）'; msg += '，輸入 help 查看可用指令';
      return fail(msg, 127);
    }
    try {
      var result = def.run(args, stdin, session, io) || ok('');
      if (typeof result === 'string') result = ok(result);
      if (typeof result.code !== 'number') result.code = 0;
      if (typeof result.out !== 'string') result.out = result.out == null ? '' : String(result.out);
      return result;
    } catch (err) {
      return fail(name + ': ' + (err && err.message ? err.message : String(err)));
    }
  }
  function writeRedirect(session, redirect, content) {
    var fs = getFs();
    if (!fs || typeof fs.write !== 'function') return 'shell: 檔案系統尚未就緒，無法重新導向';
    var path = resolvePath(session, expandWord(redirect.pathWord, session));
    var parent = parentPath(path); var parentStat = fsStat(parent);
    if (!parentStat) return 'shell: ' + path + ': 上層目錄不存在';
    if (parentStat.type !== 'dir') return 'shell: ' + parent + ': 不是目錄';
    var existing = fsStat(path);
    if (existing && existing.type === 'dir') return 'shell: ' + path + ': 是目錄';
    try {
      var finalContent = content; if (redirect.append && existing) {
        finalContent = fsRead(path) + content;
      }
      fs.write(path, finalContent); return null;
    } catch (err) {
      return fsErrorText('shell', path, err);
    }
  }
  function runPipeline(pipeline, session, io) {
    var stdin = ''; var code = 0;
    for (var i = 0; i < pipeline.length; i++) {
      var stage = pipeline[i]; var isLast = i === pipeline.length - 1;
      var result = runStage(stage, stdin, session, io); code = result.code;
      if (result.err) io.printErr(result.err); if (stage.redirect) {
        var errText = writeRedirect(session, stage.redirect,
          result.raw ? result.out : (result.out ? ensureTrailingNewline(result.out) : ''));
        if (errText) { io.printErr(errText); code = 1; }
        stdin = ''; continue;
      } if (isLast) {
        if (result.out !== '') {
          io.print(result.out.replace(/\n$/, ''));
        }
      } else {
        stdin = result.raw ? result.out : (result.out ? ensureTrailingNewline(result.out) : '');
      }
    } return code;
  }
  function runReplLine(line, session, io) {
    var trimmed = line.trim(); if (trimmed === 'exit' || trimmed === 'quit') {
      session.mode = null; io.print('已離開 WhiskyBoss REPL。');
      return 0;
    } if (!trimmed) return 0;
    if (!isObj(KOS.lang) || typeof KOS.lang.run !== 'function') {
      io.printErr('kv: WhiskyBoss 語言執行環境尚未載入'); session.mode = null;
      return 1;
    } var result;
    try { result = KOS.lang.run(line, { args: [] }); }
    catch (err) {
      io.printErr('kv: ' + (err && err.message ? err.message : String(err)));
      return 1;
    }
    return printLangResult(result, io, true);
  }
  function langErrorText(error) {
    if (!error) return 'kv: 執行失敗';
    if (typeof error === 'string') return 'kv: ' + error;
    var msg = error.message || error.msg || String(error);
    var line = error.line || error.lineNumber || error.lineno;
    var col = error.column || error.col;
    var where = '';
    if (line) where = '（第 ' + line + ' 行' + (col ? '，第 ' + col + ' 欄' : '') + '）';
    return 'kv: 錯誤' + where + '：' + msg;
  }
  function printLangResult(result, io, isRepl) {
    if (!isObj(result)) { io.printErr('kv: 語言執行環境回傳了無法辨識的結果'); return 1; }
    var printed = false;
    if (Array.isArray(result.output)) {
      result.output.forEach(function (line) { io.print(String(line)); printed = true; });
    } else if (typeof result.output === 'string' && result.output !== '') {
      io.print(result.output.replace(/\n$/, ''));
      printed = true;
    }
    if (result.ok === false || result.error) {
      io.printErr(langErrorText(result.error));
      return 1;
    }
    if (isRepl && result.value !== undefined && result.value !== null && !printed) {
      io.print(typeof result.value === 'string' ? result.value : JSON.stringify(result.value));
    }
    return 0;
  }
  /* kv run 用：把語言輸出收集成 {out, err, code}，讓管線與重新導向也能運作 */
  function collectLangResult(result) {
    if (!isObj(result)) return fail('kv: 語言執行環境回傳了無法辨識的結果');
    var lines = [];
    if (Array.isArray(result.output)) {
      result.output.forEach(function (line) { lines.push(String(line)); });
    } else if (typeof result.output === 'string' && result.output !== '') {
      lines.push(result.output.replace(/\n$/, ''));
    }
    if (result.ok === false || result.error) {
      return { out: lines.join('\n'), err: langErrorText(result.error), code: 1 };
    }
    return ok(lines.join('\n'));
  }

  /* ---------------- Session ---------------- */
  function createSession() {
    var session = {
      cwd: HOME_DIR,
      env: {
        HOME: HOME_DIR,
        USER: getUsername(),
        HOSTNAME: HOSTNAME,
        PATH: '/usr/local/bin:/usr/bin:/bin',
        SHELL: '/bin/kvsh',
        LANG: 'zh_TW.UTF-8',
        PWD: HOME_DIR,
        TERM: 'kavalan-terminal'
      },
      history: [],
      mode: null,          /* null | 'repl' */
      exited: false,
      lastCode: 0
    };
    session.exec = function (line, io) {
      io = normalizeIo(io);
      var text = String(line === undefined || line === null ? '' : line);
      var trimmed = text.trim();
      if (trimmed) session.history.push(text);
      if (!trimmed) return session.lastCode = 0;
      if (session.mode === 'repl') {
        return session.lastCode = runReplLine(text, session, io);
      }
      var parsed = parseLine(text);
      if (parsed.error) {
        io.printErr(parsed.error);
        return session.lastCode = 2;
      }
      var code = 0;
      for (var i = 0; i < parsed.sequence.length; i++) {
        var item = parsed.sequence[i];
        if (item.connector === '&&' && code !== 0) continue;
        if (item.connector === '||' && code === 0) continue;
        code = runPipeline(item.pipeline, session, io);
        session.lastCode = code;
        if (session.exited) break;
      }
      session.env.PWD = session.cwd;
      return session.lastCode = code;
    };
    session.complete = function (partial) {
      return completeLine(session, String(partial || ''));
    };
    session.prompt = function () {
      if (session.mode === 'repl') return 'kv> ';
      return session.env.USER + '@' + HOSTNAME + ':' + shortenHome(session.cwd) + '$ ';
    };
    return session;
  }
  function normalizeIo(io) {
    io = isObj(io) ? io : {};
    return {
      print: typeof io.print === 'function' ? io.print : function () {},
      printErr: typeof io.printErr === 'function' ? io.printErr
        : (typeof io.print === 'function' ? io.print : function () {}),
      clear: typeof io.clear === 'function' ? io.clear : function () {},
      onExit: typeof io.onExit === 'function' ? io.onExit : null
    };
  }

  /* ---------------- Tab 補全 ---------------- */
  function commonPrefix(strings) {
    if (!strings.length) return '';
    var prefix = strings[0];
    for (var i = 1; i < strings.length; i++) {
      while (strings[i].indexOf(prefix) !== 0) {
        prefix = prefix.slice(0, -1);
        if (!prefix) return '';
      }
    }
    return prefix;
  }
  function completeLine(session, partial) {
    /* 找出正在輸入的最後一個詞（粗略切分即可，不需完整詞法分析） */
    var match = partial.match(/(^|[\s|;&>])([^\s|;&>]*)$/);
    var word = match ? match[2] : '';
    var before = partial.slice(0, partial.length - word.length);
    var isFirstWord = before.replace(/[\s;|&]/g, '') === '' ||
      /[;|&]\s*$/.test(before) || /&&\s*$/.test(before) || /\|\|\s*$/.test(before);
    if (word.charAt(0) === '$') {
      var varPrefix = word.slice(1);
      return Object.keys(session.env)
        .filter(function (k) { return k.indexOf(varPrefix) === 0; })
        .map(function (k) { return '$' + k; })
        .sort();
    }
    if (isFirstWord && word.indexOf('/') < 0) {
      return Object.keys(COMMANDS)
        .filter(function (name) { return name.indexOf(word) === 0; })
        .sort();
    }
    /* 路徑補全 */
    var slash = word.lastIndexOf('/');
    var dirPart = slash >= 0 ? word.slice(0, slash + 1) : '';
    var basePart = slash >= 0 ? word.slice(slash + 1) : word;
    var dirPath = dirPart ? resolvePath(session, dirPart) : session.cwd;
    var entries;
    try { entries = fsList(dirPath); } catch (e) { entries = null; }
    if (!entries) return [];
    var showHidden = basePart.charAt(0) === '.';
    return entries
      .filter(function (e) {
        return e && e.name && e.name.indexOf(basePart) === 0 &&
          (showHidden || e.name.charAt(0) !== '.');
      })
      .map(function (e) {
        return dirPart + e.name + (e.type === 'dir' ? '/' : '');
      })
      .sort();
  }

/* ---------------- 指令註冊表 ---------------- */
var COMMANDS = {};
function def(name, desc, usage, run) {
COMMANDS[name] = { name: name, desc: desc, usage: usage, run: run};
}
function helpResult(cmd) {
var d = COMMANDS[cmd];
return ok(d.usage + '\n ' + d.desc);
}
function maybeHelp(cmd, parsed) {
return parsed && parsed.flags && parsed.flags.help? helpResult(cmd): null;
}
/* 遞迴走訪目錄；visit(path, stat) 回傳 false 可停止深入該目錄 */
function walkTree(rootPath, visit) {
var rootStat = fsStat(rootPath);
if (!rootStat) return false;
function recurse(path, stat, depth) {
var descend = visit(path, stat, depth);
if (descend === false || stat.type!== 'dir') return;
var entries;
try { entries = fsList(path) || [];} catch (e) { return;}
entries.slice().sort(function (a, b) { return a.name < b.name? -1: 1;})
.forEach(function (entry) {
var childPath = (path === '/'? '': path) + '/' + entry.name;
var childStat = fsStat(childPath) || entry;
recurse(childPath, childStat, depth + 1);
});
}
recurse(rootPath, rootStat, 0);
return true;
}
def('help', '顯示指令說明；help <指令> 查看單一指令用法', 'help [指令]', function (args) {
if (args.length) {
var name = args[0];
if (!COMMANDS[name]) {
var s = nearestCommand(name, Object.keys(COMMANDS));
return fail('help: 沒有「' + name + '」這個指令' +
(s? '（你是不是想輸入「' + s + '」？）': ''));
}
return helpResult(name);
}
var groups = [
['檔案與目錄', ['ls', 'cd', 'pwd', 'cat', 'mkdir', 'touch', 'rm', 'cp', 'mv',
'tree', 'find', 'stat', 'basename', 'dirname', 'du', 'df', 'open']],
['文字處理', ['echo', 'printf', 'grep', 'wc', 'head', 'tail', 'sort', 'uniq',
'rev', 'tee', 'base64', 'seq', 'yes']],
['系統資訊', ['date', 'cal', 'whoami', 'hostname', 'uname', 'env', 'export',
'unset', 'which', 'apps', 'ps', 'kill', 'neofetch', 'uptime', 'id', 'history']],
['WhiskyBoss 專屬', ['kv', 'sheet', 'city']],
['其他', ['clear', 'cowsay', 'fortune', 'chmod', 'sudo', 'sleep', 'true',
'false', 'man', 'exit', 'help']]
];
var lines = ['WhiskyBoss Shell — 可用指令（共 ' + Object.keys(COMMANDS).length + ' 個）',
'支援管線 |、重新導向 > >>、; 依序執行、&& / || 條件執行、$變數、~ 家目錄、# 註解。', ''];
groups.forEach(function (group) {
lines.push('');
group[1].forEach(function (name) {
if (COMMANDS[name]) lines.push(' ' + padRight(name, 12) + COMMANDS[name].desc);
});
lines.push('');
});
lines.push('輸入 help <指令> 或 man <指令> 查看詳細用法；按 Tab 可補全指令與路徑。');
return ok(lines.join('\n'));
});
def('man', '查看指令手冊（等同 help <指令>）', 'man <指令>', function (args) {
if (!args.length) return fail('man: 請指定要查詢的指令，例如 man ls');
return COMMANDS.help.run(args);
});
def('ls', '列出目錄內容（-l 詳細、-a 含隱藏檔）', 'ls [-la] [路徑...]', function (args, stdin, session) {
var parsed = parseFlags('ls', args, { bool: 'la'});
if (parsed.error) return fail(parsed.error);
var h = maybeHelp('ls', parsed); if (h) return h;
if (!getFs()) return noFs('ls');
var targets = parsed.rest.length? parsed.rest: ['.'];
var out = [], errors = [], code = 0;
targets.forEach(function (target) {
var path = resolvePath(session, target);
var stat = fsStat(path);
if (!stat) { errors.push('ls: ' + target + ': 沒有這個檔案或目錄'); code = 1; return;}
if (targets.length > 1) out.push(target + ':');
if (stat.type!== 'dir') {
out.push(formatLsEntry(baseName(path) || path, stat, parsed.flags.l));
return;
}
var entries;
try { entries = fsList(path) || [];}
catch (err) { errors.push(fsErrorText('ls', target, err)); code = 1; return;}
entries = entries.filter(function (e) {
return parsed.flags.a || e.name.charAt(0)!== '.';
}).sort(function (a, b) {
if (a.type!== b.type) return a.type === 'dir'? -1: 1;
return a.name < b.name? -1: a.name > b.name? 1: 0;
});
if (parsed.flags.l) out.push('總計 ' + entries.length + ' 個項目');
entries.forEach(function (entry) {
out.push(formatLsEntry(entry.name, entry, parsed.flags.l));
});
if (targets.length > 1) out.push('');
});
return { out: out.join('\n').replace(/\n+$/, ''), err: errors.join('\n') || undefined, code: code};
});
function formatLsEntry(name, stat, long) {
var isDir = stat.type === 'dir';
var display = name + (isDir? '/': '');
if (!long) return display;
var perms = isDir? 'drwxr-xr-x': '-rw-r--r--';
var size = isDir? 4096: (stat.size || 0);
return perms + ' ' + padLeft(String(size), 8) + ' ' +
formatDateTime(stat.mtime) + ' ' + display;
}
def('cd', '切換工作目錄（cd 回家、cd - 回上一個目錄）', 'cd [路徑]', function (args, stdin, session) {
if (!getFs()) return noFs('cd');
var target = args.length? args[0]: '~';
if (target === '-') {
if (!session.env.OLDPWD) return fail('cd: 還沒有上一個目錄');
target = session.env.OLDPWD;
}
var path = resolvePath(session, target);
var stat = fsStat(path);
if (!stat) return fail('cd: ' + target + ': 沒有這個目錄');
if (stat.type!== 'dir') return fail('cd: ' + target + ': 不是目錄');
session.env.OLDPWD = session.cwd;
session.cwd = path;
session.env.PWD = path;
return ok('');
});
def('pwd', '顯示目前工作目錄', 'pwd', function (args, stdin, session) {
return ok(session.cwd);
});
def('cat', '顯示檔案內容（無參數時讀取管線輸入）', 'cat [檔案...]', function (args, stdin, session) {
if (!args.length) return ok(stdin.replace(/\n$/, ''));
if (!getFs()) return noFs('cat');
var out = [], errors = [], code = 0;
args.forEach(function (arg) {
if (arg === '-') { out.push(stdin.replace(/\n$/, '')); return;}
var path = resolvePath(session, arg);
var stat = fsStat(path);
if (!stat) { errors.push('cat: ' + arg + ': 沒有這個檔案或目錄'); code = 1; return;}
if (stat.type === 'dir') { errors.push('cat: ' + arg + ': 是目錄'); code = 1; return;}
try { out.push(fsRead(path).replace(/\n$/, ''));}
catch (err) { errors.push(fsErrorText('cat', arg, err)); code = 1;}
});
return { out: out.join('\n'), err: errors.join('\n') || undefined, code: code};
});
def('echo', '印出文字（-n 不換行、-e 解讀跳脫字元）', 'echo [-n] [-e] [文字...]', function (args) {
var newline = true, interpret = false, i = 0;
while (i < args.length && /^-[ne]+$/.test(args[i])) {
if (args[i].indexOf('n') >= 0) newline = false;
if (args[i].indexOf('e') >= 0) interpret = true;
i++;
}
var text = args.slice(i).join(' ');
if (interpret) {
text = text.replace(/\\n/g, '\n').replace(/\\t/g, '\t')
.replace(/\\r/g, '\r').replace(/\\\\/g, '\\');
}
return newline ? ok(text) : { out: text, code: 0, raw: true };
});
def('printf', '格式化印出（支援 %s、%d、%% 與 \\n、\\t）',
"printf '格式' [參數...]", function (args) {
if (!args.length) return fail('printf: 需要格式字串');
var format = args[0], values = args.slice(1), idx = 0;
var out = format.replace(/%([sd%])/g, function (m, kind) {
if (kind === '%') return '%';
var v = idx < values.length? values[idx++]: '';
if (kind === 'd') {
var num = parseInt(v, 10);
return isNaN(num)? '0': String(num);
}
return v;
}).replace(/\\n/g, '\n').replace(/\\t/g, '\t');
return ok(out.replace(/\n$/, ''));
});
def('mkdir', '建立目錄（-p 連同上層目錄一起建立）', 'mkdir [-p] <目錄...>', function (args, stdin, session) {
var parsed = parseFlags('mkdir', args, { bool: 'p'});
if (parsed.error) return fail(parsed.error);
var h = maybeHelp('mkdir', parsed); if (h) return h;
if (!parsed.rest.length) return fail('mkdir: 請指定要建立的目錄名稱');
var fs = getFs(); if (!fs) return noFs('mkdir');
var errors = [], code = 0;
parsed.rest.forEach(function (arg) {
var path = resolvePath(session, arg);
if (fsExists(path)) {
if (!parsed.flags.p) { errors.push('mkdir: ' + arg + ': 已存在'); code = 1;}
return;
}
try { fs.mkdir(path,!!parsed.flags.p);}
catch (err) { errors.push(fsErrorText('mkdir', arg, err)); code = 1;}
});
return { out: '', err: errors.join('\n') || undefined, code: code};
});
def('touch', '建立空檔案，或更新檔案的修改時間', 'touch <檔案...>', function (args, stdin, session) {
var parsed = parseFlags('touch', args, {});
if (parsed.error) return fail(parsed.error);
if (!parsed.rest.length) return fail('touch: 請指定檔案名稱');
var fs = getFs(); if (!fs) return noFs('touch');
var errors = [], code = 0;
parsed.rest.forEach(function (arg) {
var path = resolvePath(session, arg);
try {
if (typeof fs.touch === 'function') fs.touch(path);
else if (!fsExists(path)) fs.write(path, '');
} catch (err) { errors.push(fsErrorText('touch', arg, err)); code = 1;}
});
return { out: '', err: errors.join('\n') || undefined, code: code};
});
def('rm', '刪除檔案或目錄（-r 遞迴、-f 忽略不存在）', 'rm [-r] [-f] <路徑...>', function (args, stdin, session) {
var parsed = parseFlags('rm', args, { bool: 'rf'});
if (parsed.error) return fail(parsed.error);
var h = maybeHelp('rm', parsed); if (h) return h;
if (!parsed.rest.length) return fail('rm: 請指定要刪除的檔案或目錄');
var fs = getFs(); if (!fs) return noFs('rm');
var errors = [], code = 0;
parsed.rest.forEach(function (arg) {
var path = resolvePath(session, arg);
if (path === '/' || path === HOME_DIR) {
errors.push('rm: 拒絕刪除 ' + path + '（這可是整個家目錄啊）'); code = 1; return;
}
var stat = fsStat(path);
if (!stat) {
if (!parsed.flags.f) { errors.push('rm: ' + arg + ': 沒有這個檔案或目錄'); code = 1;}
return;
}
if (stat.type === 'dir' &&!parsed.flags.r) {
errors.push('rm: ' + arg + ': 是目錄（加上 -r 才能遞迴刪除）'); code = 1; return;
}
try { fs.rm(path,!!parsed.flags.r);}
catch (err) { errors.push(fsErrorText('rm', arg, err)); code = 1;}
});
return { out: '', err: errors.join('\n') || undefined, code: code};
});
def('cp', '複製檔案或目錄（目錄需加 -r）', 'cp [-r] <來源> <目的>', function (args, stdin, session) {
var parsed = parseFlags('cp', args, { bool: 'r'});
if (parsed.error) return fail(parsed.error);
var h = maybeHelp('cp', parsed); if (h) return h;
if (parsed.rest.length < 2) return fail('cp: 用法 cp [-r] <來源> <目的>');
var fs = getFs(); if (!fs) return noFs('cp');
var srcArg = parsed.rest[0], dstArg = parsed.rest[1];
var src = resolvePath(session, srcArg);
var dst = resolvePath(session, dstArg);
var srcStat = fsStat(src);
if (!srcStat) return fail('cp: ' + srcArg + ': 沒有這個檔案或目錄');
if (srcStat.type === 'dir' &&!parsed.flags.r) {
return fail('cp: ' + srcArg + ': 是目錄（加上 -r 才能複製目錄）');
}
var dstStat = fsStat(dst);
if (dstStat && dstStat.type === 'dir') dst = (dst === '/'? '': dst) + '/' + baseName(src);
if (dst === src) return fail('cp: 來源與目的相同，不需要複製');
try {
if (typeof fs.cp === 'function') fs.cp(src, dst);
else if (srcStat.type === 'file') fs.write(dst, fsRead(src));
else return fail('cp: 檔案系統不支援複製目錄');
} catch (err) { return fail(fsErrorText('cp', srcArg, err));}
return ok('');
});
def('mv', '移動或重新命名檔案與目錄', 'mv <來源> <目的>', function (args, stdin, session) {
var parsed = parseFlags('mv', args, {});
if (parsed.error) return fail(parsed.error);
if (parsed.rest.length < 2) return fail('mv: 用法 mv <來源> <目的>');
var fs = getFs(); if (!fs) return noFs('mv');
var srcArg = parsed.rest[0], dstArg = parsed.rest[1];
var src = resolvePath(session, srcArg);
var dst = resolvePath(session, dstArg);
if (!fsExists(src)) return fail('mv: ' + srcArg + ': 沒有這個檔案或目錄');
var dstStat = fsStat(dst);
if (dstStat && dstStat.type === 'dir') dst = (dst === '/'? '': dst) + '/' + baseName(src);
if (dst === src) return fail('mv: 來源與目的相同');
if (dst.indexOf(src + '/') === 0) return fail('mv: 不能把目錄搬進它自己的子目錄裡');
try { fs.mv(src, dst);}
catch (err) { return fail(fsErrorText('mv', srcArg, err));}
if (session.cwd === src || session.cwd.indexOf(src + '/') === 0) {
session.cwd = dst + session.cwd.slice(src.length);
session.env.PWD = session.cwd;
}
return ok('');
});
def('tree', '以樹狀圖顯示目錄結構', 'tree [路徑] [深度]', function (args, stdin, session) {
var parsed = parseFlags('tree', args, { value: 'L'});
if (parsed.error) return fail(parsed.error);
if (!getFs()) return noFs('tree');
var target = '.', maxDepth = Infinity;
parsed.rest.forEach(function (arg) {
if (/^\d+$/.test(arg)) maxDepth = parseInt(arg, 10);
else target = arg;
});
if (parsed.opts.L) maxDepth = parseInt(parsed.opts.L, 10);
var root = resolvePath(session, target);
var rootStat = fsStat(root);
if (!rootStat) return fail('tree: ' + target + ': 沒有這個檔案或目錄');
if (rootStat.type!== 'dir') return ok(target + '\n\n0 個目錄，1 個檔案');
var lines = [shortenHome(root) === root && target!== '.'? target: shortenHome(root)];
var dirCount = 0, fileCount = 0;
function recurse(path, prefix, depth) {
if (depth > maxDepth) return;
var entries;
try { entries = fsList(path) || [];} catch (e) { return;}
entries = entries.slice().sort(function (a, b) {
if (a.type!== b.type) return a.type === 'dir'? -1: 1;
return a.name < b.name? -1: 1;
});
entries.forEach(function (entry, idx) {
var last = idx === entries.length - 1;
var isDir = entry.type === 'dir';
if (isDir) dirCount++; else fileCount++;
lines.push(prefix + (last? '└── ': '├── ') + entry.name + (isDir? '/': ''));
if (isDir) {
recurse((path === '/'? '': path) + '/' + entry.name,
prefix + (last? ' ': '│ '), depth + 1);
}
});
}
recurse(root, '', 1);
lines.push('', dirCount + ' 個目錄，' + fileCount + ' 個檔案');
return ok(lines.join('\n'));
});
def('find', '遞迴搜尋檔案（-name 樣式、-type f|d）',
'find [路徑] [-name 樣式] [-type f|d]', function (args, stdin, session) {
if (!getFs()) return noFs('find');
var target = '.', namePattern = null, typeFilter = null;
for (var i = 0; i < args.length; i++) {
if (args[i] === '-name' && i + 1 < args.length) namePattern = args[++i];
else if (args[i] === '-type' && i + 1 < args.length) typeFilter = args[++i];
else if (args[i].charAt(0) === '-') return fail('find: 不支援的選項 ' + args[i]);
else target = args[i];
}
if (typeFilter && typeFilter!== 'f' && typeFilter!== 'd') {
return fail('find: -type 只能是 f（檔案）或 d（目錄）');
}
var root = resolvePath(session, target);
if (!fsExists(root)) return fail('find: ' + target + ': 沒有這個檔案或目錄');
var regex = namePattern? globToRegExp(namePattern): null;
var out = [];
walkTree(root, function (path, stat) {
var name = baseName(path) || '/';
if (regex &&!regex.test(name)) return true;
if (typeFilter === 'f' && stat.type!== 'file') return true;
if (typeFilter === 'd' && stat.type!== 'dir') return true;
out.push(path);
return true;
});
return ok(out.join('\n'));
});
def('stat', '顯示檔案或目錄的詳細資訊', 'stat <路徑...>', function (args, stdin, session) {
if (!args.length) return fail('stat: 請指定路徑');
if (!getFs()) return noFs('stat');
var out = [], errors = [], code = 0;
args.forEach(function (arg) {
var path = resolvePath(session, arg);
var stat = fsStat(path);
if (!stat) { errors.push('stat: ' + arg + ': 沒有這個檔案或目錄'); code = 1; return;}
out.push(' 檔案：' + path);
out.push(' 類型：' + (stat.type === 'dir'? '目錄': '一般檔案'));
out.push(' 大小：' + (stat.size || 0) + ' 位元組（' + formatSize(stat.size || 0) + '）');
if (stat.ctime) out.push(' 建立：' + formatDateTime(stat.ctime));
if (stat.mtime) out.push(' 修改：' + formatDateTime(stat.mtime));
});
return { out: out.join('\n'), err: errors.join('\n') || undefined, code: code};
});
def('basename', '取出路徑最後一段名稱', 'basename <路徑> [後綴]', function (args) {
if (!args.length) return fail('basename: 請指定路徑');
var name = baseName(args[0]) || '/';
if (args[1] && name.length > args[1].length &&
name.slice(-args[1].length) === args[1]) {
name = name.slice(0, -args[1].length);
}
return ok(name);
});
def('dirname', '取出路徑的上層目錄', 'dirname <路徑>', function (args) {
if (!args.length) return fail('dirname: 請指定路徑');
var p = args[0].replace(/\/+$/, '');
if (!p) return ok('/');
var idx = p.lastIndexOf('/');
if (idx < 0) return ok('.');
if (idx === 0) return ok('/');
return ok(p.slice(0, idx));
});
def('open', '用對應的 App 開啟檔案', 'open <路徑>', function (args, stdin, session) {
if (!args.length) return fail('open: 請指定要開啟的檔案路徑');
var path = resolvePath(session, args[0]);
if (getFs() &&!fsExists(path)) return fail('open: ' + args[0] + ': 沒有這個檔案或目錄');
if (typeof KOS.openFile!== 'function') {
return fail('open: 檔案開啟功能尚未就緒（KOS.openFile 不可用）');
}
try { KOS.openFile(path);}
catch (err) { return fail('open: ' + (err && err.message? err.message: String(err)));}
return ok('正在開啟 ' + path + ' …');
});

  /* ---------------- 文字處理指令 ---------------- */
  function readInputs(cmd, files, stdin, session) {
    /* 回傳 { items:[{label, text}], errors:[], code }；無檔案時用 stdin */
    if (!files.length) return { items: [{ label: null, text: stdin }], errors: [], code: 0 };
    var items = [], errors = [], code = 0;
    files.forEach(function (arg) {
      if (arg === '-') { items.push({ label: null, text: stdin }); return; }
      var path = resolvePath(session, arg);
      var stat = fsStat(path);
      if (!stat) { errors.push(cmd + ': ' + arg + ': 沒有這個檔案或目錄'); code = 1; return; }
      if (stat.type === 'dir') { errors.push(cmd + ': ' + arg + ': 是目錄'); code = 1; return; }
      try { items.push({ label: arg, text: fsRead(path) }); }
      catch (err) { errors.push(fsErrorText(cmd, arg, err)); code = 1; }
    });
    return { items: items, errors: errors, code: code };
  }
  def('grep', '搜尋符合樣式的行（-i 忽略大小寫、-n 行號、-r 遞迴、-v 反選、-c 計數）',
    'grep [-inrvc] <樣式> [檔案...]', function (args, stdin, session) {
      var parsed = parseFlags('grep', args, { bool: 'inrvc' });
      if (parsed.error) return fail(parsed.error);
      var h = maybeHelp('grep', parsed); if (h) return h;
      if (!parsed.rest.length) return fail('grep: 請指定要搜尋的樣式');
      var pattern = parsed.rest[0];
      var files = parsed.rest.slice(1);
      var regex;
      try { regex = new RegExp(pattern, parsed.flags.i ? 'i' : ''); }
      catch (e) { regex = null; }
      function matches(line) {
        var hit = regex ? regex.test(line)
          : (parsed.flags.i
              ? line.toLowerCase().indexOf(pattern.toLowerCase()) >= 0
              : line.indexOf(pattern) >= 0);
        return parsed.flags.v ? !hit : hit;
      }
      var sources = [];   /* {label, text} */
      var errors = [], code = 0;
      if (!files.length) {
        sources.push({ label: null, text: stdin });
      } else {
        files.forEach(function (arg) {
          var path = resolvePath(session, arg);
          var stat = fsStat(path);
          if (!stat) { errors.push('grep: ' + arg + ': 沒有這個檔案或目錄'); code = 2; return; }
          if (stat.type === 'dir') {
            if (!parsed.flags.r) { errors.push('grep: ' + arg + ': 是目錄（加上 -r 可遞迴搜尋）'); code = 2; return; }
            walkTree(path, function (p, st) {
              if (st.type === 'file') {
                try { sources.push({ label: p, text: fsRead(p) }); } catch (e) { /* 跳過讀不到的檔案 */ }
              }
              return true;
            });
            return;
          }
          try { sources.push({ label: arg, text: fsRead(path) }); }
          catch (err) { errors.push(fsErrorText('grep', arg, err)); code = 2; }
        });
      }
      var showLabel = sources.length > 1 || !!parsed.flags.r;
      var out = [], totalMatches = 0;
      sources.forEach(function (src) {
        var count = 0;
        splitLines(src.text).forEach(function (line, idx) {
          if (!matches(line)) return;
          count++; totalMatches++;
          if (parsed.flags.c) return;
          var prefix = '';
          if (showLabel && src.label) prefix += src.label + ':';
          if (parsed.flags.n) prefix += (idx + 1) + ':';
          out.push(prefix + line);
        });
        if (parsed.flags.c) out.push((showLabel && src.label ? src.label + ':' : '') + count);
      });
      if (code === 0 && totalMatches === 0) code = 1;
      return { out: out.join('\n'), err: errors.join('\n') || undefined, code: code };
    });
  def('wc', '計算行數、字數、位元組數（-l 行、-w 字、-c 位元組）',
    'wc [-lwc] [檔案...]', function (args, stdin, session) {
      var parsed = parseFlags('wc', args, { bool: 'lwc' });
      if (parsed.error) return fail(parsed.error);
      var h = maybeHelp('wc', parsed); if (h) return h;
      var showAll = !parsed.flags.l && !parsed.flags.w && !parsed.flags.c;
      var input = readInputs('wc', parsed.rest, stdin, session);
      var totals = { l: 0, w: 0, c: 0 };
      var out = input.items.map(function (item) {
        var counts = {
          l: splitLines(item.text).length,
          w: countWords(item.text),
          c: byteLengthUtf8(item.text)
        };
        totals.l += counts.l; totals.w += counts.w; totals.c += counts.c;
        var parts = [];
        if (showAll || parsed.flags.l) parts.push(counts.l);
        if (showAll || parsed.flags.w) parts.push(counts.w);
        if (showAll || parsed.flags.c) parts.push(counts.c);
        return parts.join(' ') + (item.label ? ' ' + item.label : '');
      });
      if (input.items.length > 1) {
        var parts = [];
        if (showAll || parsed.flags.l) parts.push(totals.l);
        if (showAll || parsed.flags.w) parts.push(totals.w);
        if (showAll || parsed.flags.c) parts.push(totals.c);
        out.push(parts.join(' ') + ' 總計');
      }
      return { out: out.join('\n'), err: input.errors.join('\n') || undefined, code: input.code };
    });
  function headTail(cmd, args, stdin, session, fromHead) {
    var count = 10, files = [];
    for (var i = 0; i < args.length; i++) {
      var arg = args[i];
      if (arg === '-n' && i + 1 < args.length) count = parseInt(args[++i], 10);
      else if (/^-n\d+$/.test(arg)) count = parseInt(arg.slice(2), 10);
      else if (/^-\d+$/.test(arg)) count = parseInt(arg.slice(1), 10);
      else if (arg === '--help') return helpResult(cmd);
      else if (arg.charAt(0) === '-' && arg !== '-') return fail(cmd + ': 不支援的選項 ' + arg);
      else files.push(arg);
    }
    if (isNaN(count) || count < 0) return fail(cmd + ': 行數必須是非負整數');
    var input = readInputs(cmd, files, stdin, session);
    var out = [];
    input.items.forEach(function (item) {
      var lines = splitLines(item.text);
      var picked = fromHead ? lines.slice(0, count)
        : lines.slice(Math.max(0, lines.length - count));
      if (input.items.length > 1 && item.label) out.push('==> ' + item.label + ' <==');
      out = out.concat(picked);
    });
    return { out: out.join('\n'), err: input.errors.join('\n') || undefined, code: input.code };
  }
  def('head', '顯示開頭幾行（預設 10 行）', 'head [-n 行數] [檔案...]',
    function (args, stdin, session) { return headTail('head', args, stdin, session, true); });
  def('tail', '顯示結尾幾行（預設 10 行）', 'tail [-n 行數] [檔案...]',
    function (args, stdin, session) { return headTail('tail', args, stdin, session, false); });
  def('sort', '排序每一行（-r 反序、-n 數字、-u 去重）', 'sort [-rnu] [檔案...]',
    function (args, stdin, session) {
      var parsed = parseFlags('sort', args, { bool: 'rnu' });
      if (parsed.error) return fail(parsed.error);
      var input = readInputs('sort', parsed.rest, stdin, session);
      var lines = [];
      input.items.forEach(function (item) { lines = lines.concat(splitLines(item.text)); });
      lines.sort(function (a, b) {
        var cmp;
        if (parsed.flags.n) {
          var na = parseFloat(a), nb = parseFloat(b);
          cmp = (isNaN(na) ? 0 : na) - (isNaN(nb) ? 0 : nb);
          if (cmp === 0) cmp = a < b ? -1 : a > b ? 1 : 0;
        } else cmp = a < b ? -1 : a > b ? 1 : 0;
        return parsed.flags.r ? -cmp : cmp;
      });
      if (parsed.flags.u) {
        lines = lines.filter(function (line, idx) { return idx === 0 || line !== lines[idx - 1]; });
      }
      return { out: lines.join('\n'), err: input.errors.join('\n') || undefined, code: input.code };
    });
  def('uniq', '移除相鄰重複行（-c 顯示次數）', 'uniq [-c] [檔案...]',
    function (args, stdin, session) {
      var parsed = parseFlags('uniq', args, { bool: 'c' });
      if (parsed.error) return fail(parsed.error);
      var input = readInputs('uniq', parsed.rest, stdin, session);
      var out = [];
      input.items.forEach(function (item) {
        var lines = splitLines(item.text);
        for (var i = 0; i < lines.length;) {
          var j = i;
          while (j < lines.length && lines[j] === lines[i]) j++;
          out.push(parsed.flags.c ? padLeft(String(j - i), 4) + ' ' + lines[i] : lines[i]);
          i = j;
        }
      });
      return { out: out.join('\n'), err: input.errors.join('\n') || undefined, code: input.code };
    });
  def('rev', '把每一行左右反轉', 'rev [檔案...]', function (args, stdin, session) {
    var input = readInputs('rev', args, stdin, session);
    var out = [];
    input.items.forEach(function (item) {
      splitLines(item.text).forEach(function (line) {
        out.push(line.split('').reverse().join(''));
      });
    });
    return { out: out.join('\n'), err: input.errors.join('\n') || undefined, code: input.code };
  });
  def('tee', '把管線輸入同時寫入檔案並印出（-a 附加）', 'tee [-a] <檔案...>',
    function (args, stdin, session) {
      var parsed = parseFlags('tee', args, { bool: 'a' });
      if (parsed.error) return fail(parsed.error);
      if (!parsed.rest.length) return fail('tee: 請指定要寫入的檔案');
      var fs = getFs(); if (!fs) return noFs('tee');
      var errors = [], code = 0;
      var content = ensureTrailingNewline(stdin);
      parsed.rest.forEach(function (arg) {
        var path = resolvePath(session, arg);
        var parentStat = fsStat(parentPath(path));
        if (!parentStat || parentStat.type !== 'dir') {
          errors.push('tee: ' + arg + ': 上層目錄不存在'); code = 1; return;
        }
        try {
          var finalContent = content;
          if (parsed.flags.a && fsExists(path)) finalContent = fsRead(path) + content;
          fs.write(path, finalContent);
        } catch (err) { errors.push(fsErrorText('tee', arg, err)); code = 1; }
      });
      return { out: stdin.replace(/\n$/, ''), err: errors.join('\n') || undefined, code: code };
    });
  def('base64', 'base64 編碼（-d 解碼），支援 UTF-8 中文', 'base64 [-d] [文字...]',
    function (args, stdin) {
      var parsed = parseFlags('base64', args, { bool: 'd' });
      if (parsed.error) return fail(parsed.error);
      var text = parsed.rest.length ? parsed.rest.join(' ') : stdin.replace(/\n$/, '');
      try {
        return ok(parsed.flags.d ? base64Decode(text) : base64Encode(text));
      } catch (err) {
        return fail('base64: ' + err.message);
      }
    });
  def('seq', '印出數字序列', 'seq [起始] [間隔] <結束>', function (args) {
    var nums = args.map(function (a) { return parseFloat(a); });
    if (!nums.length || nums.some(function (n) { return isNaN(n); })) {
      return fail('seq: 用法 seq [起始] [間隔] <結束>');
    }
    var start = 1, step = 1, end;
    if (nums.length === 1) end = nums[0];
    else if (nums.length === 2) { start = nums[0]; end = nums[1]; }
    else { start = nums[0]; step = nums[1]; end = nums[2]; }
    if (step === 0) return fail('seq: 間隔不能是 0');
    var out = [], guard = 0;
    if (step > 0) { for (var v = start; v <= end && guard < 10000; v += step, guard++) out.push(trimNum(v)); }
    else { for (var w = start; w >= end && guard < 10000; w += step, guard++) out.push(trimNum(w)); }
    if (guard >= 10000) out.push('…（已截斷，最多印出 10000 個數字）');
    return ok(out.join('\n'));
  });
  function trimNum(v) {
    return String(Math.round(v * 1e10) / 1e10);
  }
  def('yes', '重複印出文字（安全上限 20 行，不會真的無限迴圈）', 'yes [文字...]',
    function (args) {
      var text = args.length ? args.join(' ') : 'y';
      var lines = [];
      for (var i = 0; i < 20; i++) lines.push(text);
      lines.push('…（yes 已達安全上限 20 行，自動停止）');
      return ok(lines.join('\n'));
    });

  /* ---------------- 系統資訊指令 ---------------- */
  var WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  def('date', '顯示目前日期與時間（可加 +格式，如 +%Y-%m-%d）', 'date [+格式]', function (args) {
    var now = new Date();
    if (args.length && args[0].charAt(0) === '+') {
      var fmt = args[0].slice(1);
      return ok(fmt
        .replace(/%Y/g, String(now.getFullYear()))
        .replace(/%m/g, pad2(now.getMonth() + 1))
        .replace(/%d/g, pad2(now.getDate()))
        .replace(/%H/g, pad2(now.getHours()))
        .replace(/%M/g, pad2(now.getMinutes()))
        .replace(/%S/g, pad2(now.getSeconds()))
        .replace(/%A/g, WEEKDAYS[now.getDay()])
        .replace(/%%/g, '%'));
    }
    return ok(now.getFullYear() + ' 年 ' + (now.getMonth() + 1) + ' 月 ' + now.getDate() +
      ' 日 ' + WEEKDAYS[now.getDay()] + ' ' + pad2(now.getHours()) + ':' +
      pad2(now.getMinutes()) + ':' + pad2(now.getSeconds()) + ' (zh_TW)');
  });
  def('cal', '顯示月曆', 'cal [月 年]', function (args) {
    var now = new Date();
    var month = now.getMonth() + 1, year = now.getFullYear();
    if (args.length === 1) {
      year = parseInt(args[0], 10);
      if (isNaN(year)) return fail('cal: 年份必須是數字');
      var blocks = [];
      for (var m = 1; m <= 12; m++) blocks.push(renderMonth(m, year));
      return ok(blocks.join('\n\n'));
    }
    if (args.length >= 2) {
      month = parseInt(args[0], 10);
      year = parseInt(args[1], 10);
      if (isNaN(month) || month < 1 || month > 12) return fail('cal: 月份必須介於 1 到 12');
      if (isNaN(year)) return fail('cal: 年份必須是數字');
    }
    return ok(renderMonth(month, year));
  });
  function renderMonth(month, year) {
    var first = new Date(year, month - 1, 1);
    var daysInMonth = new Date(year, month, 0).getDate();
    var title = year + ' 年 ' + month + ' 月';
    var lines = [padLeft(title, Math.floor((20 + displayWidth(title)) / 2)),
      '日 一 二 三 四 五 六'];
    var row = repeatStr('   ', first.getDay());
    for (var d = 1; d <= daysInMonth; d++) {
      row += padLeft(String(d), 2) + ' ';
      if ((first.getDay() + d) % 7 === 0 || d === daysInMonth) {
        lines.push(row.replace(/\s+$/, ''));
        row = '';
      }
    }
    return lines.join('\n');
  }
  def('whoami', '顯示目前使用者名稱', 'whoami', function (args, stdin, session) {
    return ok(session.env.USER);
  });
  def('hostname', '顯示主機名稱', 'hostname', function () { return ok(HOSTNAME); });
  def('id', '顯示使用者識別資訊', 'id', function (args, stdin, session) {
    var user = session.env.USER;
    return ok('uid=1000(' + user + ') gid=1000(' + user + ') 群組=1000(' + user + '),27(sudo)');
  });
  def('uname', '顯示系統資訊（-a 全部）', 'uname [-a]', function (args) {
    var parsed = parseFlags('uname', args, { bool: 'asr' });
    if (parsed.error) return fail(parsed.error);
    if (parsed.flags.a) {
      return ok('WhiskyBossOS ' + HOSTNAME + ' ' + getVersion() +
        ' kvsh 瀏覽器核心 zh_TW.UTF-8');
    }
    if (parsed.flags.r) return ok(getVersion());
    return ok('WhiskyBossOS');
  });
  def('uptime', '顯示系統開機至今的時間', 'uptime', function () {
    var boot = isObj(KOS.stats) ? KOS.stats.bootTime : null;
    if (!boot) return ok('系統運作時間：未知（開機時間未記錄）');
    return ok('系統已運作 ' + formatDuration(Date.now() - boot) +
      '，目前時間 ' + formatDateTime(Date.now()));
  });
  def('env', '列出所有環境變數', 'env', function (args, stdin, session) {
    return ok(Object.keys(session.env).sort().map(function (k) {
      return k + '=' + session.env[k];
    }).join('\n'));
  });
  def('export', '設定環境變數（export 名稱=值）', 'export [名稱=值...]', function (args, stdin, session) {
    if (!args.length) {
      return ok(Object.keys(session.env).sort().map(function (k) {
        return 'export ' + k + '="' + session.env[k] + '"';
      }).join('\n'));
    }
    var errors = [], code = 0;
    args.forEach(function (arg) {
      var m = arg.match(/^([A-Za-z_][A-Za-z0-9_]*)(=(.*))?$/);
      if (!m) { errors.push('export: 「' + arg + '」不是有效的變數名稱'); code = 1; return; }
      if (m[3] !== undefined) session.env[m[1]] = m[3];
      else if (!hasOwn(session.env, m[1])) session.env[m[1]] = '';
    });
    return { out: '', err: errors.join('\n') || undefined, code: code };
  });
  def('unset', '移除環境變數', 'unset <名稱...>', function (args, stdin, session) {
    if (!args.length) return fail('unset: 請指定要移除的變數名稱');
    args.forEach(function (name) { delete session.env[name]; });
    return ok('');
  });
  def('which', '查詢指令的位置', 'which <指令...>', function (args) {
    if (!args.length) return fail('which: 請指定指令名稱');
    var out = [], errors = [], code = 0;
    args.forEach(function (name) {
      if (COMMANDS[name]) out.push('/usr/bin/' + name);
      else { errors.push('which: 找不到 ' + name); code = 1; }
    });
    return { out: out.join('\n'), err: errors.join('\n') || undefined, code: code };
  });
  def('history', '顯示這個終端機的指令歷史', 'history', function (args, stdin, session) {
    if (!session.history.length) return ok('（尚無歷史紀錄）');
    return ok(session.history.map(function (line, idx) {
      return padLeft(String(idx + 1), 4) + '  ' + line;
    }).join('\n'));
  });
  def('clear', '清除畫面', 'clear', function (args, stdin, session, io) {
    if (io && typeof io.clear === 'function') io.clear();
    return ok('');
  });
  def('apps', '列出所有已安裝的 App', 'apps', function () {
    var apps = getApps();
    if (!apps) return fail('apps: App 註冊表尚未就緒（KOS.apps 不可用）');
    if (!apps.length) return ok('（目前沒有任何 App）');
    var lines = ['已安裝的 App（共 ' + apps.length + ' 個）：'];
    apps.slice().sort(function (a, b) {
      return String(a.category).localeCompare(String(b.category)) ||
        String(a.name).localeCompare(String(b.name));
    }).forEach(function (app) {
      lines.push('  ' + (app.icon ? app.icon + ' ' : '') + padRight(app.id, 16) +
        app.name + (app.category ? '（' + app.category + '）' : ''));
    });
    return ok(lines.join('\n'));
  });
  def('ps', '列出目前開啟的視窗（程序）', 'ps', function () {
    var wins = getWindows();
    if (!wins) return fail('ps: 視窗管理員尚未就緒（KOS.wm 不可用）');
    var lines = [padRight('PID', 8) + padRight('APP', 18) + '標題'];
    wins.forEach(function (win, idx) {
      lines.push(padRight(String(idx + 100), 8) +
        padRight(String(win.appId || '(未知)'), 18) + windowTitle(win));
    });
    if (!wins.length) lines.push('（目前沒有開啟的視窗）');
    return ok(lines.join('\n'));
  });
  def('kill', '關閉視窗（依 ps 顯示的 PID 或 App id）', 'kill <PID|App id>', function (args) {
    if (!args.length) return fail('kill: 請指定 PID 或 App id（用 ps 查看）');
    var wins = getWindows();
    if (!wins) return fail('kill: 視窗管理員尚未就緒（KOS.wm 不可用）');
    var target = args[0];
    var win = null;
    if (/^\d+$/.test(target)) win = wins[parseInt(target, 10) - 100] || null;
    if (!win) {
      for (var i = 0; i < wins.length; i++) {
        if (wins[i].appId === target) { win = wins[i]; break; }
      }
    }
    if (!win) return fail('kill: 找不到「' + target + '」對應的視窗（用 ps 查看目前的視窗）');
    try { if (typeof win.close === 'function') win.close(); }
    catch (err) { return fail('kill: 關閉視窗失敗：' + (err && err.message ? err.message : err)); }
    return ok('已關閉視窗：' + windowTitle(win));
  });
  def('df', '顯示儲存空間使用狀況（容量為示意值）', 'df', function () {
    var used = 0;
    var fs = getFs();
    if (fs && typeof fs.du === 'function') {
      try { used = fs.du('/') || 0; } catch (e) { used = 0; }
    }
    var total = 64 * 1024 * 1024;   /* 示意容量：64 MB */
    var pct = Math.min(100, Math.round(used / total * 100));
    var lines = [
      '檔案系統            容量      已用      可用   使用率  掛載點',
      padRight('kavalan-vfs', 18) + padLeft(formatSize(total), 8) +
        padLeft(formatSize(used), 10) + padLeft(formatSize(total - used), 10) +
        padLeft(pct + '%', 7) + '  /',
      '（容量為示意值；已用空間為虛擬檔案系統的實際用量）'
    ];
    return ok(lines.join('\n'));
  });
  def('du', '計算檔案或目錄佔用的空間（-h 人類可讀）', 'du [-h] [路徑...]',
    function (args, stdin, session) {
      var parsed = parseFlags('du', args, { bool: 'h' });
      if (parsed.error) return fail(parsed.error);
      var fs = getFs(); if (!fs) return noFs('du');
      var targets = parsed.rest.length ? parsed.rest : ['.'];
      var out = [], errors = [], code = 0;
      targets.forEach(function (target) {
        var path = resolvePath(session, target);
        if (!fsExists(path)) { errors.push('du: ' + target + ': 沒有這個檔案或目錄'); code = 1; return; }
        var bytes = 0;
        if (typeof fs.du === 'function') {
          try { bytes = fs.du(path) || 0; } catch (err) {
            errors.push(fsErrorText('du', target, err)); code = 1; return;
          }
        } else {
          walkTree(path, function (p, st) {
            if (st.type === 'file') bytes += st.size || 0;
            return true;
          });
        }
        out.push((parsed.flags.h ? formatSize(bytes) : String(bytes)) + '\t' + target);
      });
      return { out: out.join('\n'), err: errors.join('\n') || undefined, code: code };
    });

  /* ---------------- 趣味與系統指令 ---------------- */
  def('neofetch', '顯示系統資訊與 ASCII 圖騰', 'neofetch', function (args, stdin, session) {
    var apps = getApps();
    var used = null;
    var fs = getFs();
    if (fs && typeof fs.du === 'function') {
      try { used = fs.du('/'); } catch (e) { used = null; }
    }
    var boot = isObj(KOS.stats) ? KOS.stats.bootTime : null;
    var art = [
      '        _  __                    ', '       | |/ /  __ ___   __ _     ',
      '       | \' /  / _` \\ \\ / / _` |   ', '       | . \\ | (_| |\\ V / (_| |   ',
      '       |_|\\_\\ \\__,_| \\_/ \\__,_|   ', '       W H I S K Y B O S S       ',
      '   ~ WhiskyBoss · 瀏覽器作業系統 ~   '
    ];
    var info = [
      session.env.USER + '@' + HOSTNAME,
      repeatStr('-', displayWidth(session.env.USER + '@' + HOSTNAME)),
      '作業系統：WhiskyBoss OS ' + getVersion(),
      '主機：瀏覽器虛擬機器',
      '核心：kvsh ' + getVersion(),
      'Shell：WhiskyBoss Shell（' + Object.keys(COMMANDS).length + ' 個指令）',
      '已安裝 App：' + (apps ? apps.length + ' 個' : '未知'),
      '檔案系統用量：' + (used === null ? '未知' : formatSize(used)),
      '運作時間：' + (boot ? formatDuration(Date.now() - boot) : '未知'),
      '語言：zh_TW.UTF-8',
      '目前目錄：' + shortenHome(session.cwd)
    ];
    var lines = [];
    var rows = Math.max(art.length, info.length);
    for (var i = 0; i < rows; i++) {
      var left = art[i] || repeatStr(' ', 33);
      lines.push(padRight(left, 34) + (info[i] || ''));
    }
    return ok(lines.join('\n').replace(/\s+$/, ''));
  });
  def('cowsay', '讓一隻牛幫你說話', 'cowsay [文字...]', function (args, stdin) {
    var text = args.length ? args.join(' ') : (stdin.trim() || '哞～');
    var wrapped = wrapText(text, 38);
    var width = 0;
    wrapped.forEach(function (line) { width = Math.max(width, displayWidth(line)); });
    var lines = [' ' + repeatStr('_', width + 2)];
    if (wrapped.length === 1) {
      lines.push('< ' + padRight(wrapped[0], width) + ' >');
    } else {
      wrapped.forEach(function (line, idx) {
        var left = idx === 0 ? '/' : (idx === wrapped.length - 1 ? '\\' : '|');
        var right = idx === 0 ? '\\' : (idx === wrapped.length - 1 ? '/' : '|');
        lines.push(left + ' ' + padRight(line, width) + ' ' + right);
      });
    }
    lines.push(' ' + repeatStr('-', width + 2));
    lines.push('        \\   ^__^');
    lines.push('         \\  (oo)\\_______');
    lines.push('            (__)\\       )\\/\\');
    lines.push('                ||----w |');
    lines.push('                ||     ||');
    return ok(lines.join('\n'));
  });
  function wrapText(text, maxWidth) {
    var words = String(text).split(/\s+/).filter(Boolean);
    if (!words.length) return [''];
    var lines = [], current = '';
    words.forEach(function (word) {
      /* 超長的單一詞彙（常見於中文無空格）逐字切分 */
      while (displayWidth(word) > maxWidth) {
        var cut = 0, w = 0;
        while (cut < word.length && w + displayWidth(word.charAt(cut)) <= maxWidth) {
          w += displayWidth(word.charAt(cut)); cut++;
        }
        if (current) { lines.push(current); current = ''; }
        lines.push(word.slice(0, cut));
        word = word.slice(cut);
      }
      if (!current) current = word;
      else if (displayWidth(current) + 1 + displayWidth(word) <= maxWidth) current += ' ' + word;
      else { lines.push(current); current = word; }
    });
    if (current) lines.push(current);
    return lines;
  }
  var FORTUNES = [
    '今日宜寫程式，忌在週五下午部署。', '你找了三小時的 bug，其實少了一個分號。', '備份不是選項，是信仰。',
    '先讓它能跑，再讓它跑得快，最後讓它好看。', '文件寫得越清楚，半夜被叫醒的機率越低。', '重構之前，先寫測試；沒有測試的重構叫賭博。',
    '你的下一個好點子，藏在今天的錯誤訊息裡。', '快取是萬惡之源，也是效能之母。', '命名困難？代表你還沒想清楚它是什麼。',
    '與其猜測，不如量測。', '簡單的解法通常是對的解法。', '今天適合整理桌面，也適合整理腦袋。',
    '把大問題切小，小到你不好意思拖延。', '休息不是偷懶，是讓大腦背景執行。', '宜喝杯茶，忌連續開三個會議。',
    '你以為的捷徑，常常是最遠的路。', '版本控制救過每個人，只是你還沒遇到那一天。', '先問「為什麼」，再問「怎麼做」。',
    '完成比完美重要，但完成之後記得回來打磨。', '今天的你，會感謝昨天有寫註解的你。', '宜早睡，忌在睡前想新功能。',
    '小步快跑，勝過原地規劃。', '錯誤不可怕，可怕的是同一個錯誤犯三次。', '保持好奇心，世界比你的待辦清單大得多。'
  ];
  def('fortune', '隨機抽一句今日籤言', 'fortune', function () {
    return ok(FORTUNES[Math.floor(Math.random() * FORTUNES.length)]);
  });
  def('chmod', '更改檔案權限（在 WhiskyBoss OS 裡僅供娛樂）', 'chmod <模式> <檔案...>',
    function (args, stdin, session) {
      if (args.length < 2) return fail('chmod: 用法 chmod <模式> <檔案...>');
      var mode = args[0];
      if (!/^[0-7]{3,4}$/.test(mode) && !/^[ugoa]*[+-=][rwx]+$/.test(mode)) {
        return fail('chmod: 「' + mode + '」不是有效的權限模式（例如 755、+x）');
      }
      var missing = args.slice(1).filter(function (arg) {
        return getFs() && !fsExists(resolvePath(session, arg));
      });
      if (missing.length) return fail('chmod: ' + missing[0] + ': 沒有這個檔案或目錄');
      return ok('已將 ' + args.slice(1).join('、') + ' 的權限設為 ' + mode +
        '（心理作用版：WhiskyBoss OS 的檔案本來就人人可讀寫）');
    });
  def('sudo', '以管理員身分執行（僅供娛樂）', 'sudo <指令...>', function (args, stdin, session) {
    if (!args.length) return fail('sudo: 請指定要執行的指令');
    var jokes = [
      session.env.USER + ' 不在 sudoers 名單裡。此事件將被記錄並報告給……你自己。',
      '權限不足：這台瀏覽器裡你已經是最大的人了。', 'sudo 在 WhiskyBoss OS 只是個裝飾品，直接輸入指令就好。'
    ];
    return fail(jokes[Math.floor(Math.random() * jokes.length)]);
  });
  def('sleep', '暫停一段時間（示意版，不真的等待）', 'sleep <秒數>', function (args) {
    if (!args.length) return fail('sleep: 請指定秒數');
    var sec = parseFloat(args[0]);
    if (isNaN(sec) || sec < 0) return fail('sleep: 「' + args[0] + '」不是有效的秒數');
    return ok('（示意：假裝睡了 ' + sec + ' 秒，其實完全沒等）');
  });
  def('true', '什麼都不做，回傳成功（結束碼 0）', 'true', function () { return ok(''); });
  def('false', '什麼都不做，回傳失敗（結束碼 1）', 'false',
    function () { return { out: '', code: 1 }; });
  def('exit', '關閉終端機（在 REPL 中則離開 REPL）', 'exit [結束碼]',
    function (args, stdin, session, io) {
      if (session.mode === 'repl') {
        session.mode = null;
        return ok('已離開 WhiskyBoss REPL。');
      }
      var code = 0;
      if (args.length) {
        code = parseInt(args[0], 10);
        if (isNaN(code)) return fail('exit: 結束碼必須是數字');
      }
      session.exited = true;
      if (io && typeof io.onExit === 'function') io.onExit(code);
      return { out: '再見！', code: code };
    });

  /* ---------------- WhiskyBoss 專屬：kv / sheet / city ---------------- */
  function langReady() {
    return isObj(KOS.lang) && typeof KOS.lang.run === 'function';
  }
  def('kv', 'WhiskyBoss 語言：執行 .kv 檔案、進入 REPL、查看版本',
    'kv run <檔案.kv> [參數...] | kv repl | kv version | kv help',
    function (args, stdin, session, io) {
      var sub = args[0];
      if (!sub || sub === 'help' || sub === '--help') {
        var lines = [
          'WhiskyBoss 語言（.kv）— WhiskyBoss OS 內建的程式語言', '',
          '用法：', '  kv run <檔案.kv> [參數...]   執行程式，參數可由程式讀取',
          '  kv repl                      進入互動模式（輸入 exit 離開）', '  kv version                   顯示語言版本',
          '  kv examples                  列出範例程式（若有提供）', '  kv help                      顯示本說明'
        ];
        if (!langReady()) lines.push('', '注意：語言執行環境尚未載入，run / repl 目前無法使用。');
        return ok(lines.join('\n'));
      }
      if (sub === 'version' || sub === '--version' || sub === '-v') {
        var v = isObj(KOS.lang) && KOS.lang.version ? String(KOS.lang.version) : getVersion();
        return ok('WhiskyBoss 語言版本 ' + v + (langReady() ? '' : '（執行環境尚未載入）'));
      }
      if (sub === 'examples') {
        var examples = isObj(KOS.lang) ? KOS.lang.examples : null;
        if (!examples) return fail('kv: 目前沒有可用的範例程式');
        var names = Array.isArray(examples)
          ? examples.map(function (e) { return typeof e === 'string' ? e : (e.name || e.title || '(未命名)'); })
          : Object.keys(examples);
        return ok('範例程式：\n' + names.map(function (n) { return '  ' + n; }).join('\n'));
      }
      if (sub === 'repl') {
        if (!langReady()) {
          return fail('kv: WhiskyBoss 語言執行環境尚未載入，無法進入 REPL（請確認語言模組已啟動）');
        }
        session.mode = 'repl';
        return ok('WhiskyBoss REPL — 輸入程式碼逐行執行，輸入 exit 離開。');
      }
      if (sub === 'run') {
        if (!args[1]) return fail('kv: 用法 kv run <檔案.kv> [參數...]');
        if (!langReady()) {
          return fail('kv: WhiskyBoss 語言執行環境尚未載入，無法執行 ' + args[1] +
            '（請確認語言模組已啟動）');
        }
        var path = resolvePath(session, args[1]);
        var stat = fsStat(path);
        if (getFs() && !stat) return fail('kv: ' + args[1] + ': 沒有這個檔案');
        if (stat && stat.type === 'dir') return fail('kv: ' + args[1] + ': 是目錄');
        var source;
        try { source = fsRead(path); }
        catch (err) { return fail(fsErrorText('kv', args[1], err)); }
        var result;
        try {
          result = KOS.lang.run(source, { args: args.slice(2), filename: path });
        } catch (err) {
          return fail(langErrorText(err));
        }
        return collectLangResult(result);
      }
      return fail('kv: 不明的子指令「' + sub + '」（輸入 kv help 查看用法）');
    });
  function openAppByCandidates(candidates, args) {
    if (typeof KOS.openApp !== 'function') return false;
    var apps = getApps();
    var id = null;
    if (apps) {
      for (var i = 0; i < candidates.length; i++) {
        var found = apps.some(function (a) { return a.id === candidates[i]; });
        if (found) { id = candidates[i]; break; }
      }
    } else id = candidates[0];
    if (!id) return false;
    try { KOS.openApp(id, args); return true; } catch (e) { return false; }
  }
  def('sheet', 'WhiskyBoss 試算表資訊（sheet open [檔案] 開啟）', 'sheet [open [檔案]]',
    function (args, stdin, session) {
      if (args[0] === 'open') {
        if (args[1] && typeof KOS.openFile === 'function') {
          var path = resolvePath(session, args[1]);
          if (getFs() && !fsExists(path)) return fail('sheet: ' + args[1] + ': 沒有這個檔案');
          try { KOS.openFile(path); return ok('正在開啟試算表 ' + path + ' …'); }
          catch (err) { return fail('sheet: ' + (err && err.message ? err.message : err)); }
        }
        if (openAppByCandidates(['sheet', 'spreadsheet', 'sheets'], {})) {
          return ok('正在開啟試算表 …');
        }
        return fail('sheet: 試算表 App 尚未就緒');
      }
      var ready = isObj(KOS.sheet);
      var lines = [
        'WhiskyBoss 試算表 — 內建電子試算表引擎',
        '狀態：' + (ready ? '已載入' : '尚未載入'),
        '功能：公式計算、函數庫、圖表、CSV 匯入匯出', '用法：sheet open            開啟試算表',
        '      sheet open <檔案>     開啟指定的試算表檔案'
      ];
      return ok(lines.join('\n'));
    });
  def('city', 'WhiskyBoss 城市模擬資訊（city open 開啟）', 'city [open]',
    function (args) {
      if (args[0] === 'open') {
        if (openAppByCandidates(['city', 'city-sim', 'citysim'], {})) {
          return ok('正在開啟城市模擬 …');
        }
        return fail('city: 城市模擬 App 尚未就緒');
      }
      var ready = isObj(KOS.city);
      var lines = [
        'WhiskyBoss 城市 — 城市建造與模擬',
        '狀態：' + (ready ? '已載入' : '尚未載入'),
        '功能：分區規劃、道路、預算、人口與交通模擬', '用法：city open             開啟城市模擬'
      ];
      return ok(lines.join('\n'));
    });
  KOS.shell = {
    createSession: createSession,
    commands: function () { return Object.keys(COMMANDS).sort(); }
  };

  /* ---------------- 終端機 UI（僅在瀏覽器環境註冊） ---------------- */
  function registerTerminalApp() {
    KOS.registerApp({
      id: 'terminal',
      name: '終端機',
      icon: '💻',
      category: '系統',
      width: 760,
      height: 480,
      open: function (args, win) { openTerminal(args, win); }
    });
  }
  function openTerminal(args, win) {
    var session = createSession();
    if (isObj(args) && args.cwd) {
      var cwdPath = resolvePath(session, String(args.cwd));
      var cwdStat = fsStat(cwdPath);
      if (cwdStat && cwdStat.type === 'dir') {
        session.cwd = cwdPath;
        session.env.PWD = cwdPath;
      }
    }
    var root = document.createElement('div');
    root.className = 'kos-terminal';
    root.style.cssText = 'display:flex;flex-direction:column;height:100%;' +
      'background:#0d1117;color:#e6edf3;' +
      'font-family:"SF Mono",Consolas,"Noto Sans Mono CJK TC",monospace;' +
      'font-size:13px;line-height:1.55;overflow:hidden;';
    var scrollback = document.createElement('div');
    scrollback.className = 'kos-terminal-scrollback';
    scrollback.style.cssText = 'flex:1;overflow-y:auto;padding:10px 12px 4px;' +
      'white-space:pre-wrap;word-break:break-word;user-select:text;';
    var inputRow = document.createElement('div');
    inputRow.style.cssText = 'display:flex;align-items:baseline;gap:6px;' +
      'padding:2px 12px 10px;';
    var promptEl = document.createElement('span');
    promptEl.className = 'kos-terminal-prompt';
    promptEl.style.cssText = 'color:#3fb950;font-weight:600;white-space:nowrap;';
    var input = document.createElement('input');
    input.className = 'kos-terminal-input';
    input.type = 'text';
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('aria-label', '終端機指令輸入');
    input.style.cssText = 'flex:1;min-width:0;background:transparent;border:none;' +
      'outline:none;color:#e6edf3;font:inherit;caret-color:#3fb950;padding:0;';
    inputRow.appendChild(promptEl);
    inputRow.appendChild(input);
    root.appendChild(scrollback);
    root.appendChild(inputRow);
    win.body.appendChild(root);
    var historyIndex = null;   /* null = 正在輸入新的一行 */
    var draft = '';
    function scrollToBottom() {
      scrollback.scrollTop = scrollback.scrollHeight;
    }
    function appendLine(text, color) {
      String(text).split('\n').forEach(function (line) {
        var div = document.createElement('div');
        div.textContent = line === '' ? ' ' : line;
        if (color) div.style.color = color;
        scrollback.appendChild(div);
      });
      /* 限制捲動區行數，避免長時間使用吃光記憶體 */
      while (scrollback.childNodes.length > 2000) {
        scrollback.removeChild(scrollback.firstChild);
      }
      scrollToBottom();
    }
    function appendCommandEcho(line) {
      var div = document.createElement('div');
      var promptSpan = document.createElement('span');
      promptSpan.textContent = session.prompt();
      promptSpan.style.cssText = 'color:#3fb950;font-weight:600;';
      var textSpan = document.createElement('span');
      textSpan.textContent = line;
      div.appendChild(promptSpan);
      div.appendChild(textSpan);
      scrollback.appendChild(div);
      scrollToBottom();
    }
    function refreshPrompt() {
      promptEl.textContent = session.prompt();
      if (typeof win.setTitle === 'function') {
        win.setTitle('終端機 — ' + shortenHome(session.cwd));
      }
    }
    var io = {
      print: function (text) { appendLine(text, null); },
      printErr: function (text) { appendLine(text, '#f85149'); },
      clear: function () { scrollback.innerHTML = ''; },
      onExit: function () { if (typeof win.close === 'function') win.close(); }
    };
    function execute(line) {
      appendCommandEcho(line);
      session.exec(line, io);
      refreshPrompt();
      scrollToBottom();
    }
    appendLine('WhiskyBoss OS ' + getVersion() + ' — 終端機（kvsh）', '#79c0ff');
    appendLine('輸入 help 查看可用指令，Tab 補全，↑/↓ 翻歷史，Ctrl+L 清畫面。', '#8b949e');
    appendLine('');
    refreshPrompt();
    if (isObj(args) && typeof args.command === 'string' && args.command) {
      execute(args.command);
    }
    input.addEventListener('keydown', function (event) {
      if (event.isComposing) return;   /* 中文輸入法選字中不攔截 */
      var key = event.key;
      if (key === 'Enter') {
        event.preventDefault();
        var line = input.value;
        input.value = '';
        historyIndex = null;
        draft = '';
        execute(line);
        return;
      }
      if (key === 'ArrowUp') {
        event.preventDefault();
        if (!session.history.length) return;
        if (historyIndex === null) {
          draft = input.value;
          historyIndex = session.history.length - 1;
        } else if (historyIndex > 0) historyIndex--;
        input.value = session.history[historyIndex];
        moveCaretToEnd();
        return;
      }
      if (key === 'ArrowDown') {
        event.preventDefault();
        if (historyIndex === null) return;
        if (historyIndex < session.history.length - 1) {
          historyIndex++;
          input.value = session.history[historyIndex];
        } else {
          historyIndex = null;
          input.value = draft;
        }
        moveCaretToEnd();
        return;
      }
      if (key === 'Tab') {
        event.preventDefault();
        handleTab();
        return;
      }
      if (event.ctrlKey && (key === 'l' || key === 'L')) {
        event.preventDefault();
        io.clear();
        return;
      }
      if (event.ctrlKey && (key === 'c' || key === 'C')) {
        event.preventDefault();
        appendCommandEcho(input.value + '^C');
        input.value = '';
        historyIndex = null;
        draft = '';
        refreshPrompt();
        return;
      }
      if (event.ctrlKey && (key === 'u' || key === 'U')) {
        event.preventDefault();
        input.value = '';
        return;
      }
      if (event.ctrlKey && (key === 'a' || key === 'A')) {
        event.preventDefault();
        input.setSelectionRange(0, 0);
        return;
      }
      if (event.ctrlKey && (key === 'e' || key === 'E')) {
        event.preventDefault();
        moveCaretToEnd();
      }
    });
    function moveCaretToEnd() {
      var len = input.value.length;
      try { input.setSelectionRange(len, len); } catch (e) { /* 忽略 */ }
    }
    function handleTab() {
      var value = input.value;
      var candidates = session.complete(value);
      if (!candidates.length) return;
      var match = value.match(/([^\s|;&>]*)$/);
      var word = match ? match[1] : '';
      var before = value.slice(0, value.length - word.length);
      if (candidates.length === 1) {
        var only = candidates[0];
        input.value = before + only + (only.slice(-1) === '/' ? '' : ' ');
        moveCaretToEnd();
        return;
      }
      var prefix = commonPrefix(candidates);
      if (prefix.length > word.length) {
        input.value = before + prefix;
        moveCaretToEnd();
      }
      appendCommandEcho(value);
      appendLine(candidates.join('   '), '#8b949e');
      refreshPrompt();
    }
    root.addEventListener('click', function () { input.focus(); });
    if (typeof win.onResize === 'function') {
      win.onResize(function () { scrollToBottom(); });
    }
    if (typeof win.focus === 'function') win.focus();
    setTimeout(function () { input.focus(); }, 0);
  }
  if (typeof document !== 'undefined' && typeof KOS.registerApp === 'function') {
    registerTerminalApp();
  }
})();
