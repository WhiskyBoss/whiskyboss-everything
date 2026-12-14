var KOS = globalThis.KOS || (globalThis.KOS = {});
/*
 * WhiskyBoss Lang IDE — 編輯器 / 語法高亮 / 自動完成 / 主控台 / 反組譯 / 除錯器。
 * 只依賴共享契約：KOS.registerApp、KOS.fs、KOS.lang、KOS.notify（皆於使用時
 * feature-check，缺席時降級而非崩潰）。所有 UI 狀態都在 open() 的 closure 內，
 * 因此可同時開啟多個 IDE 視窗互不干擾。Node 載入（無 DOM）不會碰 document。
 */
(function () {
  'use strict';

  var KEYWORDS = [
    'let', 'const', 'fn', 'return', 'if', 'else', 'while', 'for', 'of', 'in',
    'break', 'continue', 'class', 'extends', 'new', 'this', 'super', 'try',
    'catch', 'throw', 'true', 'false', 'nil', 'null', 'and', 'or', 'not',
    'import', 'export', 'switch', 'case', 'default', 'do', 'typeof'
  ];
  var BUILTINS = [
    'print', 'input', 'len', 'str', 'num', 'int', 'type', 'range', 'map',
    'filter', 'reduce', 'sort', 'keys', 'values', 'push', 'pop', 'shift',
    'sqrt', 'abs', 'floor', 'ceil', 'round', 'min', 'max', 'random', 'sin',
    'cos', 'tan', 'log', 'exp', 'pow', 'PI', 'E', 'clock', 'sleep', 'assert',
    'json_parse', 'json_stringify', 'read_file', 'write_file', 'args',
    'has', 'delete', 'upper', 'lower', 'split', 'join', 'trim', 'contains',
    'index_of', 'slice', 'char_at', 'to_string', 'is_nil', 'copy'
  ];
  var BUILTIN_SET = {};
  BUILTINS.forEach(function (n) { BUILTIN_SET[n] = true; });
  var KEYWORD_SET = {};
  KEYWORDS.forEach(function (n) { KEYWORD_SET[n] = true; });

  // Snippet: insert 為插入文字，cursor 為插入後游標相對插入起點的位移，
  // select 為 [起, 訖] 選取範圍（相對位移），方便直接覆寫佔位名稱。
  var SNIPPETS = [
    { label: 'fn 函式', kind: '片段', detail: 'fn name(args) { … }',
      insert: 'fn name(args) {\n  \n}', select: [3, 7] },
    { label: 'if 條件', kind: '片段', detail: 'if (cond) { … } else { … }',
      insert: 'if (cond) {\n  \n} else {\n  \n}', select: [4, 8] },
    { label: 'for 迴圈', kind: '片段', detail: 'for (let i = 0; i < n; i += 1) { … }',
      insert: 'for (let i = 0; i < n; i += 1) {\n  \n}', select: [17, 18] },
    { label: 'for-of 迭代', kind: '片段', detail: 'for (let x of xs) { … }',
      insert: 'for (let x of xs) {\n  print(x);\n}', select: [14, 16] },
    { label: 'while 迴圈', kind: '片段', detail: 'while (cond) { … }',
      insert: 'while (cond) {\n  \n}', select: [7, 11] },
    { label: 'class 類別', kind: '片段', detail: 'class Name { init() { … } }',
      insert: 'class Name {\n  init() {\n    \n  }\n}', select: [6, 10] },
    { label: 'try/catch', kind: '片段', detail: 'try { … } catch (e) { … }',
      insert: 'try {\n  \n} catch (e) {\n  print(e);\n}', cursor: 8 },
    { label: 'print 輸出', kind: '片段', detail: 'print(…);',
      insert: 'print();', cursor: 6 },
    { label: 'let 變數', kind: '片段', detail: 'let name = value;',
      insert: 'let name = value;', select: [4, 8] },
    { label: '陣列 map', kind: '片段', detail: 'map(xs, fn (x) { return x; })',
      insert: 'map(xs, fn (x) { return x; })', select: [4, 6] }
  ];

  var WELCOME = [
    '// 歡迎使用 WhiskyBoss Lang IDE！',
    '// 按 F5（或工具列「執行」）執行程式；點行號可設定中斷點再「除錯執行」。',
    '// Ctrl+Space 自動完成，Ctrl+S 儲存，Ctrl+O 開啟檔案。',
    '',
    'let name = "世界";',
    'print("你好，" + name + "！");',
    '',
    'fn fib(n) {',
    '  if (n < 2) { return n; }',
    '  return fib(n - 1) + fib(n - 2);',
    '}',
    '',
    'for (let i = 0; i < 10; i += 1) {',
    '  print("fib(" + str(i) + ") = " + str(fib(i)));',
    '}',
    ''
  ].join('\n');

  var MAX_STEPS = 2000000;
  var LINE_H = 20;
  var EDITOR_PAD = 12;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function basename(path) {
    if (!path) return '未命名.kv';
    var p = String(path).replace(/\/+$/, '');
    var i = p.lastIndexOf('/');
    return i >= 0 ? p.slice(i + 1) : p;
  }
  function dirname(path) {
    var p = String(path || '/');
    var i = p.lastIndexOf('/');
    return i <= 0 ? '/' : p.slice(0, i);
  }
  function joinPath(dir, name) {
    if (!dir || dir === '/') return '/' + name;
    return dir.replace(/\/+$/, '') + '/' + name;
  }
  function fmtBytes(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '—';
    if (n < 1024) return Math.round(n) + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(2) + ' MB';
  }
  function fmtNum(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '—';
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function fmtTime(ts) {
    if (!ts) return '';
    try {
      var d = new Date(ts);
      if (isNaN(d.getTime())) return '';
      function p(x) { return (x < 10 ? '0' : '') + x; }
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
        ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    } catch (e) { return ''; }
  }
  // CJK 等寬字元約為半形兩倍寬，用於游標定位與自動完成彈窗位置估算。
  function displayWidth(text) {
    var w = 0;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if (c === 9) w += 2;
      else if (c >= 0x1100 && (c <= 0x115f || c === 0x2329 || c === 0x232a ||
        (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) ||
        (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe6f) ||
        (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6))) w += 2;
      else w += 1;
    }
    return w;
  }
  function lineStarts(src) {
    var starts = [0];
    for (var i = 0; i < src.length; i++) {
      if (src.charCodeAt(i) === 10) starts.push(i + 1);
    }
    return starts;
  }
  function offsetToLineCol(src, offset) {
    offset = clamp(offset || 0, 0, src.length);
    var line = 1, lineStart = 0;
    for (var i = 0; i < offset; i++) {
      if (src.charCodeAt(i) === 10) { line++; lineStart = i + 1; }
    }
    return { line: line, col: offset - lineStart + 1, lineStart: lineStart };
  }
  function lineColToOffset(src, line, col) {
    var starts = lineStarts(src);
    line = clamp(line || 1, 1, starts.length);
    var start = starts[line - 1];
    var end = line < starts.length ? starts[line] - 1 : src.length;
    return clamp(start + Math.max(0, (col || 1) - 1), start, end);
  }

  /*
   * 註解掃描：tokenizer 會丟棄註解，所以高亮前先自己掃出 // 與 /* *\/ 的
   * 範圍再與 token 合併。掃描時跳過字串（含 ${} 內嵌表達式中的巢狀字串
   * 以簡化狀態機處理），避免把字串裡的 // 誤判為註解。
   */
  function scanComments(src) {
    var spans = [], i = 0, n = src.length;
    var state = 'code';           // code | str | line | block
    var interpDepth = [];         // 每層 ${} 的大括號深度
    var start = -1;
    while (i < n) {
      var c = src[i], c2 = i + 1 < n ? src[i + 1] : '';
      if (state === 'line') {
        if (c === '\n') { spans.push({ start: start, end: i }); state = 'code'; }
        i++; continue;
      }
      if (state === 'block') {
        if (c === '*' && c2 === '/') {
          spans.push({ start: start, end: i + 2 }); state = 'code'; i += 2;
        } else i++;
        continue;
      }
      if (state === 'str') {
        if (c === '\\') { i += 2; continue; }
        if (c === '$' && c2 === '{') {
          interpDepth.push(1); state = 'code'; i += 2; continue;
        }
        if (c === '"' || c === '\n') state = 'code';
        i++; continue;
      }
      // code
      if (c === '"') { state = 'str'; i++; continue; }
      if (c === '/' && c2 === '/') { state = 'line'; start = i; i += 2; continue; }
      if (c === '/' && c2 === '*') { state = 'block'; start = i; i += 2; continue; }
      if (interpDepth.length) {
        if (c === '{') interpDepth[interpDepth.length - 1]++;
        else if (c === '}') {
          interpDepth[interpDepth.length - 1]--;
          if (interpDepth[interpDepth.length - 1] === 0) {
            interpDepth.pop(); state = 'str';
          }
        }
      }
      i++;
    }
    if (state === 'line' || state === 'block') spans.push({ start: start, end: n });
    return spans;
  }

  // token.value 未必等於原始碼片段（字串可能已解碼跳脫），依型別推估原始長度。
  function tokenSourceLength(src, offset, tok, limit) {
    var value = tok.value == null ? '' : String(tok.value);
    var rest = src.slice(offset, limit);
    if (value && rest.indexOf(value) === 0 && tok.type !== 'str' &&
        tok.type !== 'interp_start' && tok.type !== 'interp_end') {
      return value.length;
    }
    var i;
    if (tok.type === 'str') {
      if (rest[0] === '"') {
        for (i = 1; i < rest.length; i++) {
          if (rest[i] === '\\') i++;
          else if (rest[i] === '"' || rest[i] === '\n') return Math.min(i + 1, rest.length);
        }
        return rest.length;
      }
      return Math.max(1, Math.min(value.length + 2, rest.length));
    }
    if (tok.type === 'interp_start') {
      // 形如 "文字 ${  — 掃到 ${ 為止（含）。
      var idx = rest.indexOf('${');
      if (idx >= 0) return idx + 2;
      return Math.max(1, Math.min(value.length, rest.length));
    }
    if (tok.type === 'interp_end') {
      // 形如 } 文字" 或 } 文字 ${ — 掃到收尾引號或下一個 ${。
      for (i = 0; i < rest.length; i++) {
        if (rest[i] === '\\') { i++; continue; }
        if (rest[i] === '"') return i + 1;
        if (rest[i] === '$' && rest[i + 1] === '{') return i + 2;
        if (rest[i] === '\n') return i;
      }
      return rest.length;
    }
    if (value && rest.indexOf(value) === 0) return value.length;
    var m = rest.match(/^[A-Za-z_$][A-Za-z0-9_$]*|^[0-9][0-9A-Za-z_.]*/);
    if (m) return m[0].length;
    return Math.max(1, Math.min(value.length || 1, rest.length));
  }

  function tokenClass(tok) {
    var v = tok.value == null ? '' : String(tok.value);
    switch (tok.type) {
      case 'kw': return 'kvide-tok-kw';
      case 'num': return 'kvide-tok-num';
      case 'str': return 'kvide-tok-str';
      case 'interp_start':
      case 'interp_end': return 'kvide-tok-interp';
      case 'ident':
        if (BUILTIN_SET[v]) return 'kvide-tok-builtin';
        if (/^[A-Z]/.test(v)) return 'kvide-tok-class';
        return '';
      case 'op': return 'kvide-tok-op';
      default: return '';
    }
  }

  /*
   * 以 KOS.lang.tokenize 產生高亮 HTML。任何例外都退回純文字，確保高亮
   * 永遠不會弄壞編輯。token 以 line/col 定位；註解 span 與 token 合併後
   * 依 offset 排序輸出，重疊者（理論上不應發生）跳過後者。
   */
  function highlightHTML(src) {
    try {
      if (!KOS.lang || typeof KOS.lang.tokenize !== 'function') return esc(src);
      var result = KOS.lang.tokenize(src);
      var tokens = (result && result.tokens) || [];
      var starts = lineStarts(src);
      var events = [];
      scanComments(src).forEach(function (sp) {
        events.push({ start: sp.start, end: sp.end, cls: 'kvide-tok-comment' });
      });
      tokens.forEach(function (tok) {
        if (!tok || tok.type === 'eof') return;
        var line = clamp(tok.line || 1, 1, starts.length);
        var offset = starts[line - 1] + Math.max(0, (tok.col || 1) - 1);
        if (offset >= src.length) return;
        events.push({ start: offset, tok: tok, cls: tokenClass(tok) });
      });
      events.sort(function (a, b) { return a.start - b.start; });
      var html = '', pos = 0;
      for (var i = 0; i < events.length; i++) {
        var ev = events[i];
        if (ev.start < pos) continue;
        var limit = i + 1 < events.length ? events[i + 1].start : src.length;
        var end = ev.end != null ? ev.end
          : ev.start + tokenSourceLength(src, ev.start, ev.tok, Math.max(limit, ev.start + 1));
        end = clamp(end, ev.start + 1, src.length);
        if (ev.start > pos) html += esc(src.slice(pos, ev.start));
        var text = esc(src.slice(ev.start, end));
        html += ev.cls ? '<span class="' + ev.cls + '">' + text + '</span>' : text;
        pos = end;
      }
      if (pos < src.length) html += esc(src.slice(pos));
      return html;
    } catch (e) {
      return esc(src);
    }
  }

  function identifiersIn(src) {
    var seen = {}, out = [];
    try {
      if (KOS.lang && typeof KOS.lang.tokenize === 'function') {
        var toks = KOS.lang.tokenize(src).tokens || [];
        toks.forEach(function (t) {
          if (t && t.type === 'ident' && t.value && !seen[t.value]) {
            seen[t.value] = true; out.push(String(t.value));
          }
        });
        return out;
      }
    } catch (e) { /* fall through to regex */ }
    var re = /[A-Za-z_$][A-Za-z0-9_$]*/g, m;
    while ((m = re.exec(src)) !== null) {
      if (!seen[m[0]] && !KEYWORD_SET[m[0]]) { seen[m[0]] = true; out.push(m[0]); }
    }
    return out;
  }

  var CSS = [
    '.kvide-root{display:flex;flex-direction:column;height:100%;min-height:0;',
    ' background:#1e1e2e;color:#cdd6f4;font:13px/1.45 system-ui,"Noto Sans TC",sans-serif;',
    ' box-sizing:border-box;overflow:hidden;position:relative}',
    '.kvide-root *{box-sizing:border-box}',
    '.kvide-toolbar{display:flex;align-items:center;gap:4px;flex-wrap:wrap;',
    ' padding:6px 8px;background:#181825;border-bottom:1px solid #313244;flex:0 0 auto}',
    '.kvide-btn{background:#313244;color:#cdd6f4;border:1px solid #45475a;',
    ' border-radius:6px;padding:4px 10px;font-size:12.5px;cursor:pointer;white-space:nowrap}',
    '.kvide-btn:hover:not(:disabled){background:#45475a}',
    '.kvide-btn:disabled{opacity:.38;cursor:default}',
    '.kvide-btn-primary{background:#2e7d4f;border-color:#3aa866;color:#fff}',
    '.kvide-btn-primary:hover:not(:disabled){background:#35965e}',
    '.kvide-btn-danger{background:#7d2e3a;border-color:#a83a4a;color:#fff}',
    '.kvide-btn-danger:hover:not(:disabled){background:#96384a}',
    '.kvide-btn-debug{background:#5b4a8a;border-color:#7a63b8;color:#fff}',
    '.kvide-btn-debug:hover:not(:disabled){background:#6b58a3}',
    '.kvide-sep{width:1px;height:20px;background:#45475a;margin:0 4px;flex:0 0 auto}',
    '.kvide-vm-badge{margin-left:auto;font-size:12px;color:#a6adc8;white-space:nowrap}',
    '.kvide-vm-badge b{color:#f9e2af;font-weight:600}',
    '.kvide-tabbar{display:flex;align-items:stretch;gap:2px;background:#11111b;',
    ' padding:4px 6px 0;overflow-x:auto;flex:0 0 auto;scrollbar-width:thin}',
    '.kvide-tab{display:flex;align-items:center;gap:6px;background:#1e1e2e;',
    ' color:#a6adc8;border:1px solid #313244;border-bottom:none;',
    ' border-radius:7px 7px 0 0;padding:5px 8px 5px 12px;cursor:pointer;',
    ' font-size:12.5px;white-space:nowrap;max-width:220px}',
    '.kvide-tab:hover{color:#cdd6f4}',
    '.kvide-tab-active{background:#26263a;color:#fff;border-color:#45475a;',
    ' box-shadow:inset 0 2px 0 #89b4fa}',
    '.kvide-tab-name{overflow:hidden;text-overflow:ellipsis}',
    '.kvide-tab-dirty{color:#f9e2af;font-size:10px}',
    '.kvide-tab-close{background:none;border:none;color:#a6adc8;cursor:pointer;',
    ' border-radius:4px;padding:0 4px;font-size:13px;line-height:1}',
    '.kvide-tab-close:hover{background:#45475a;color:#fff}',
    '.kvide-tab-new{background:none;border:1px dashed #45475a;color:#a6adc8;',
    ' border-radius:7px 7px 0 0;padding:4px 10px;cursor:pointer;font-size:14px}',
    '.kvide-tab-new:hover{color:#fff;border-color:#89b4fa}',
    '.kvide-main{display:flex;flex:1 1 auto;min-height:0;min-width:0}',
    '.kvide-root.kvide-narrow .kvide-main{flex-direction:column}',
    '.kvide-editor-pane{display:flex;flex-direction:column;min-width:0;min-height:0;',
    ' background:#1e1e2e}',
    '.kvide-findbar{display:none;align-items:center;gap:5px;padding:5px 8px;',
    ' background:#181825;border-bottom:1px solid #313244;flex-wrap:wrap}',
    '.kvide-findbar.kvide-open{display:flex}',
    '.kvide-input{background:#11111b;color:#cdd6f4;border:1px solid #45475a;',
    ' border-radius:6px;padding:4px 8px;font-size:12.5px;outline:none;min-width:0}',
    '.kvide-input:focus{border-color:#89b4fa}',
    '.kvide-find-count{color:#a6adc8;font-size:12px;min-width:64px}',
    '.kvide-editor-wrap{display:flex;flex:1 1 auto;min-height:0;position:relative}',
    '.kvide-gutter{flex:0 0 56px;background:#181825;border-right:1px solid #313244;',
    ' overflow:hidden;position:relative;user-select:none}',
    '.kvide-gutter-inner{position:absolute;top:0;left:0;right:0;padding-top:12px;',
    ' will-change:transform}',
    '.kvide-gutter-line{height:20px;line-height:20px;text-align:right;',
    ' padding-right:10px;color:#6c7086;font:13px/20px ui-monospace,Menlo,Consolas,monospace;',
    ' cursor:pointer;position:relative}',
    '.kvide-gutter-line:hover{color:#cdd6f4;background:#1e1e2e}',
    '.kvide-gutter-line.kvide-gutter-current{color:#f9e2af;background:#2a2a3e}',
    '.kvide-gutter-line.kvide-gutter-error{color:#f38ba8;background:#3a2230}',
    '.kvide-bp-dot{position:absolute;left:7px;top:5px;width:10px;height:10px;',
    ' border-radius:50%;background:#f38ba8;box-shadow:0 0 4px #f38ba8}',
    '.kvide-exec-arrow{position:absolute;left:20px;top:0;color:#f9e2af;font-size:11px}',
    '.kvide-code{flex:1 1 auto;position:relative;overflow:hidden;min-width:0;background:#1e1e2e}',
    '.kvide-linehl{position:absolute;left:0;right:0;height:20px;pointer-events:none;',
    ' display:none;z-index:0}',
    '.kvide-linehl-exec{background:rgba(249,226,175,.13);border-left:3px solid #f9e2af}',
    '.kvide-linehl-error{background:rgba(243,139,168,.14);border-left:3px solid #f38ba8}',
    '.kvide-highlight{position:absolute;top:0;left:0;margin:0;padding:12px;',
    ' min-width:100%;min-height:100%;pointer-events:none;z-index:1;',
    ' font:14px/20px ui-monospace,SFMono-Regular,Menlo,Consolas,"Noto Sans Mono CJK TC",monospace;',
    ' white-space:pre;tab-size:2;color:#cdd6f4;will-change:transform}',
    '.kvide-editor{position:absolute;inset:0;width:100%;height:100%;margin:0;',
    ' padding:12px;border:none;outline:none;resize:none;z-index:2;',
    ' background:transparent;color:transparent;caret-color:#f5e0dc;',
    ' font:14px/20px ui-monospace,SFMono-Regular,Menlo,Consolas,"Noto Sans Mono CJK TC",monospace;',
    ' white-space:pre;overflow:auto;tab-size:2}',
    '.kvide-editor::selection{background:rgba(137,180,250,.35);color:transparent}',
    '.kvide-tok-kw{color:#cba6f7;font-weight:600}',
    '.kvide-tok-str{color:#a6e3a1}',
    '.kvide-tok-num{color:#fab387}',
    '.kvide-tok-comment{color:#6c7086;font-style:italic}',
    '.kvide-tok-builtin{color:#89b4fa}',
    '.kvide-tok-class{color:#94e2d5}',
    '.kvide-tok-op{color:#89dceb}',
    '.kvide-tok-interp{color:#f5c2e7;font-weight:600}',
    '.kvide-splitter{flex:0 0 6px;background:#313244;cursor:col-resize;position:relative;z-index:3}',
    '.kvide-splitter:hover,.kvide-splitter.kvide-dragging{background:#89b4fa}',
    '.kvide-root.kvide-narrow .kvide-splitter{cursor:row-resize}',
    '.kvide-panel{display:flex;flex-direction:column;min-width:0;min-height:0;',
    ' background:#181825}',
    '.kvide-panel-tabs{display:flex;align-items:center;gap:2px;padding:4px 6px 0;',
    ' background:#11111b;border-bottom:1px solid #313244;flex:0 0 auto;flex-wrap:wrap}',
    '.kvide-panel-tab{background:none;border:1px solid transparent;border-bottom:none;',
    ' color:#a6adc8;padding:5px 12px;cursor:pointer;font-size:12.5px;',
    ' border-radius:7px 7px 0 0}',
    '.kvide-panel-tab:hover{color:#fff}',
    '.kvide-panel-tab-active{background:#181825;color:#fff;border-color:#313244}',
    '.kvide-panel-body{flex:1 1 auto;min-height:0;position:relative}',
    '.kvide-pane{position:absolute;inset:0;display:none;flex-direction:column;min-height:0}',
    '.kvide-pane-active{display:flex}',
    '.kvide-pane-head{display:flex;align-items:center;gap:5px;padding:5px 8px;',
    ' border-bottom:1px solid #26263a;flex-wrap:wrap;flex:0 0 auto}',
    '.kvide-pane-head .kvide-spacer{flex:1}',
    '.kvide-pane-title{color:#a6adc8;font-size:12px}',
    '.kvide-console{flex:1 1 auto;overflow:auto;padding:8px 10px;',
    ' font:13px/1.55 ui-monospace,Menlo,Consolas,"Noto Sans Mono CJK TC",monospace;',
    ' white-space:pre-wrap;word-break:break-word}',
    '.kvide-console-line{padding:1px 4px;border-radius:4px}',
    '.kvide-console-out{color:#cdd6f4}',
    '.kvide-console-info{color:#89b4fa}',
    '.kvide-console-ok{color:#a6e3a1}',
    '.kvide-console-warn{color:#f9e2af}',
    '.kvide-console-error{color:#f38ba8;background:rgba(243,139,168,.08)}',
    '.kvide-console-clickable{cursor:pointer;text-decoration:underline dotted}',
    '.kvide-console-clickable:hover{background:rgba(243,139,168,.18)}',
    '.kvide-disasm{flex:1 1 auto;overflow:auto;margin:0;padding:8px 10px;',
    ' font:12.5px/1.55 ui-monospace,Menlo,Consolas,monospace;color:#bac2de;white-space:pre}',
    '.kvide-debug{flex:1 1 auto;overflow:auto;padding:8px 10px}',
    '.kvide-debug h4{margin:10px 0 5px;font-size:12.5px;color:#89b4fa;font-weight:600}',
    '.kvide-debug h4:first-child{margin-top:0}',
    '.kvide-frame{display:flex;gap:8px;align-items:center;width:100%;text-align:left;',
    ' background:#1e1e2e;border:1px solid #313244;border-radius:6px;color:#cdd6f4;',
    ' padding:5px 9px;margin-bottom:4px;cursor:pointer;font-size:12.5px}',
    '.kvide-frame:hover{border-color:#89b4fa}',
    '.kvide-frame-active{border-color:#f9e2af;background:#2a2a3e}',
    '.kvide-frame-fn{font-family:ui-monospace,Menlo,Consolas,monospace;color:#94e2d5}',
    '.kvide-frame-line{margin-left:auto;color:#a6adc8}',
    '.kvide-table{width:100%;border-collapse:collapse;font-size:12.5px}',
    '.kvide-table td{border-bottom:1px solid #26263a;padding:3px 6px;vertical-align:top;',
    ' word-break:break-all}',
    '.kvide-table td:first-child{color:#89b4fa;font-family:ui-monospace,Menlo,Consolas,monospace;',
    ' width:38%}',
    '.kvide-empty{color:#6c7086;font-size:12.5px;padding:4px 2px}',
    '.kvide-heapbar{height:8px;background:#313244;border-radius:4px;overflow:hidden;margin:4px 0}',
    '.kvide-heapbar-fill{height:100%;background:linear-gradient(90deg,#89b4fa,#cba6f7);',
    ' transition:width .25s}',
    '.kvide-stack{font:12.5px/1.6 ui-monospace,Menlo,Consolas,monospace;color:#bac2de;',
    ' white-space:pre-wrap;word-break:break-all}',
    '.kvide-statusbar{display:flex;align-items:center;gap:14px;flex-wrap:wrap;',
    ' padding:4px 10px;background:#11111b;border-top:1px solid #313244;',
    ' color:#a6adc8;font-size:12px;flex:0 0 auto}',
    '.kvide-status-path{color:#cdd6f4;overflow:hidden;text-overflow:ellipsis;',
    ' white-space:nowrap;max-width:42%}',
    '.kvide-status-dirty{color:#f9e2af}',
    '.kvide-status-right{margin-left:auto;display:flex;gap:14px;flex-wrap:wrap}',
    '.kvide-menu{position:absolute;z-index:60;background:#26263a;border:1px solid #45475a;',
    ' border-radius:8px;box-shadow:0 10px 30px rgba(0,0,0,.5);padding:4px;',
    ' min-width:210px;max-width:320px;max-height:70%;overflow:auto}',
    '.kvide-menu-item{display:flex;gap:8px;align-items:baseline;width:100%;text-align:left;',
    ' background:none;border:none;color:#cdd6f4;padding:6px 9px;border-radius:5px;',
    ' cursor:pointer;font-size:12.5px}',
    '.kvide-menu-item:hover:not(:disabled){background:#45475a}',
    '.kvide-menu-item:disabled{opacity:.4;cursor:default}',
    '.kvide-menu-desc{color:#a6adc8;font-size:11.5px;overflow:hidden;',
    ' text-overflow:ellipsis;white-space:nowrap}',
    '.kvide-menu-sep{height:1px;background:#45475a;margin:4px 2px}',
    '.kvide-ac{position:absolute;z-index:55;background:#26263a;border:1px solid #45475a;',
    ' border-radius:8px;box-shadow:0 10px 30px rgba(0,0,0,.5);padding:3px;',
    ' min-width:230px;max-width:340px;max-height:264px;overflow:auto}',
    '.kvide-ac-item{display:flex;gap:8px;align-items:baseline;padding:4px 8px;',
    ' border-radius:5px;cursor:pointer;font-size:12.5px;color:#cdd6f4;white-space:nowrap}',
    '.kvide-ac-item.kvide-ac-active{background:#45475a}',
    '.kvide-ac-label{font-family:ui-monospace,Menlo,Consolas,monospace}',
    '.kvide-ac-kind{color:#cba6f7;font-size:11px;flex:0 0 auto}',
    '.kvide-ac-detail{color:#a6adc8;font-size:11.5px;overflow:hidden;text-overflow:ellipsis}',
    '.kvide-overlay{position:absolute;inset:0;z-index:70;background:rgba(10,10,18,.62);',
    ' display:flex;align-items:center;justify-content:center;padding:16px}',
    '.kvide-dialog{background:#26263a;border:1px solid #45475a;border-radius:10px;',
    ' box-shadow:0 16px 44px rgba(0,0,0,.55);width:min(520px,100%);',
    ' max-height:100%;display:flex;flex-direction:column;overflow:hidden}',
    '.kvide-dialog-head{padding:11px 14px;font-size:14px;font-weight:600;color:#fff;',
    ' border-bottom:1px solid #313244}',
    '.kvide-dialog-body{padding:12px 14px;overflow:auto;min-height:0}',
    '.kvide-dialog-foot{display:flex;justify-content:flex-end;gap:7px;',
    ' padding:10px 14px;border-top:1px solid #313244;flex-wrap:wrap}',
    '.kvide-dialog .kvide-input{width:100%;padding:7px 9px}',
    '.kvide-dialog-msg{color:#bac2de;font-size:13px;line-height:1.6;white-space:pre-wrap}',
    '.kvide-picker-path{display:flex;align-items:center;gap:5px;margin-bottom:8px;flex-wrap:wrap}',
    '.kvide-picker-crumb{background:#313244;border:1px solid #45475a;color:#cdd6f4;',
    ' border-radius:5px;padding:2px 8px;cursor:pointer;font-size:12px}',
    '.kvide-picker-crumb:hover{background:#45475a}',
    '.kvide-picker-list{border:1px solid #313244;border-radius:8px;overflow:auto;',
    ' max-height:300px;background:#1e1e2e}',
    '.kvide-picker-row{display:flex;gap:8px;align-items:center;width:100%;text-align:left;',
    ' background:none;border:none;border-bottom:1px solid #26263a;color:#cdd6f4;',
    ' padding:6px 10px;cursor:pointer;font-size:12.5px}',
    '.kvide-picker-row:hover{background:#313244}',
    '.kvide-picker-row.kvide-picker-selected{background:#3a3a55}',
    '.kvide-picker-meta{margin-left:auto;color:#6c7086;font-size:11.5px;white-space:nowrap}',
    '.kvide-check{display:flex;gap:6px;align-items:center;color:#a6adc8;font-size:12.5px;',
    ' margin-top:8px;cursor:pointer}',
    '@media (max-width:760px){.kvide-vm-badge{display:none}',
    ' .kvide-status-path{max-width:60%}.kvide-gutter{flex-basis:44px}}'
  ].join('\n');

  function injectStyle() {
    if (typeof document === 'undefined') return;
    if (document.getElementById('kvide-style')) return;
    var st = document.createElement('style');
    st.id = 'kvide-style';
    st.textContent = CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  function openIDE(args, win) {
    injectStyle();
    args = args || {};
    var doc = document;
    var els = {};
    var state = {
      tabs: [], activeId: null, nextId: 1,
      panel: 'console', split: 0.6, fontSize: 14, narrow: false,
      vm: null, vmStatus: 'idle', running: false, debugMode: false,
      stopRequested: false, chunk: null, debugTabId: null,
      execLine: null, errorLine: null, selectedFrame: 0,
      printedLines: 0, lastStats: null, closed: false,
      timers: [], menuEl: null, acTimer: null, hlTimer: null,
      ac: { open: false, items: [], index: 0, start: 0, word: '' },
      find: { query: '', index: -1 }
    };

    function h(tag, cls, text, parent) {
      var el = doc.createElement(tag);
      if (cls) el.className = cls;
      if (text != null) el.textContent = text;
      if (parent) parent.appendChild(el);
      return el;
    }
    function makeBtn(label, title, cls, parent, action) {
      var b = h('button', 'kvide-btn' + (cls ? ' ' + cls : ''), label, parent);
      b.type = 'button';
      if (title) b.title = title;
      if (action) b.setAttribute('data-action', action);
      return b;
    }
    function later(fn, ms) {
      var id = setTimeout(function () {
        state.timers = state.timers.filter(function (t) { return t !== id; });
        if (!state.closed) fn();
      }, ms || 0);
      state.timers.push(id);
      return id;
    }
    function notify(title, body, icon) {
      try {
        if (typeof KOS.notify === 'function') KOS.notify(title, body, icon || '⌨️');
      } catch (e) { /* 通知失敗不影響 IDE */ }
    }

    /* ---------- 版面 ---------- */
    var root = h('div', 'kvide-root');
    els.root = root;

    var toolbar = h('div', 'kvide-toolbar', null, root);
    els.toolbar = toolbar;
    els.btnNew = makeBtn('＋ 新檔', '新增分頁 (Ctrl+N)', '', toolbar, 'new');
    els.btnOpen = makeBtn('📂 開啟', '開啟檔案 (Ctrl+O)', '', toolbar, 'open');
    els.btnSave = makeBtn('💾 儲存', '儲存 (Ctrl+S)', '', toolbar, 'save');
    els.btnSaveAs = makeBtn('另存新檔', '另存新檔 (Ctrl+Shift+S)', '', toolbar, 'save-as');
    els.btnExamples = makeBtn('📚 範例 ▾', '開啟範例程式', '', toolbar, 'examples');
    h('div', 'kvide-sep', null, toolbar);
    els.btnRun = makeBtn('▶ 執行', '執行程式 (F5 / Ctrl+Enter)', 'kvide-btn-primary', toolbar, 'run');
    els.btnDebug = makeBtn('🐞 除錯執行', '以除錯模式執行，在中斷點暫停', 'kvide-btn-debug', toolbar, 'debug');
    els.btnStop = makeBtn('■ 停止', '停止執行', 'kvide-btn-danger', toolbar, 'stop');
    h('div', 'kvide-sep', null, toolbar);
    els.btnContinue = makeBtn('⏩ 繼續', '繼續執行到下一個中斷點', '', toolbar, 'continue');
    els.btnStep = makeBtn('⬇ 單步', '單步進入 (Step Into)', '', toolbar, 'step');
    els.btnStepOver = makeBtn('⤵ 跨步', '跨步跳過 (Step Over)', '', toolbar, 'step-over');
    h('div', 'kvide-sep', null, toolbar);
    els.btnDisasm = makeBtn('反組譯', '編譯並顯示 bytecode 反組譯', '', toolbar, 'disasm');
    els.btnFind = makeBtn('🔍 尋找', '尋找 / 取代 (Ctrl+F)', '', toolbar, 'find');
    els.btnMore = makeBtn('更多 ▾', '更多功能', '', toolbar, 'more');
    els.vmBadge = h('div', 'kvide-vm-badge', null, toolbar);

    els.tabbar = h('div', 'kvide-tabbar', null, root);

    var main = h('div', 'kvide-main', null, root);
    els.main = main;

    var editorPane = h('div', 'kvide-editor-pane', null, main);
    els.editorPane = editorPane;
    buildFindbar(editorPane);
    var editorWrap = h('div', 'kvide-editor-wrap', null, editorPane);
    els.editorWrap = editorWrap;
    els.gutter = h('div', 'kvide-gutter', null, editorWrap);
    els.gutterInner = h('div', 'kvide-gutter-inner', null, els.gutter);
    els.code = h('div', 'kvide-code', null, editorWrap);
    els.execHl = h('div', 'kvide-linehl kvide-linehl-exec', null, els.code);
    els.errorHl = h('div', 'kvide-linehl kvide-linehl-error', null, els.code);
    els.highlight = h('pre', 'kvide-highlight', null, els.code);
    els.highlight.setAttribute('aria-hidden', 'true');
    els.editor = h('textarea', 'kvide-editor', null, els.code);
    els.editor.setAttribute('spellcheck', 'false');
    els.editor.setAttribute('autocomplete', 'off');
    els.editor.setAttribute('autocapitalize', 'off');
    els.editor.setAttribute('aria-label', 'WhiskyBoss 程式碼編輯器');

    els.splitter = h('div', 'kvide-splitter', null, main);
    els.splitter.title = '拖曳調整編輯器與面板比例';

    var panel = h('div', 'kvide-panel', null, main);
    els.panel = panel;
    var panelTabs = h('div', 'kvide-panel-tabs', null, panel);
    els.panelTabBtns = {};
    [['console', '🖥 主控台 Console'], ['disasm', '🧩 反組譯 Disassembly'],
     ['debug', '🐞 除錯器 Debugger']].forEach(function (pair) {
      var b = h('button', 'kvide-panel-tab', pair[1], panelTabs);
      b.type = 'button';
      b.setAttribute('data-panel', pair[0]);
      b.addEventListener('click', function () { showPanel(pair[0]); });
      els.panelTabBtns[pair[0]] = b;
    });
    els.panelBody = h('div', 'kvide-panel-body', null, panel);
    buildConsolePane();
    buildDisasmPane();
    buildDebugPane();

    els.statusbar = h('div', 'kvide-statusbar', null, root);
    els.statusPath = h('span', 'kvide-status-path', '', els.statusbar);
    els.statusCursor = h('span', '', '', els.statusbar);
    var statusRight = h('span', 'kvide-status-right', null, els.statusbar);
    els.statusVM = h('span', '', '', statusRight);
    els.statusLang = h('span', '', 'WhiskyBoss Lang · UTF-8', statusRight);

    win.body.appendChild(root);

    function buildFindbar(parent) {
      var bar = h('div', 'kvide-findbar', null, parent);
      els.findbar = bar;
      h('span', 'kvide-pane-title', '尋找', bar);
      els.findInput = h('input', 'kvide-input', null, bar);
      els.findInput.type = 'text';
      els.findInput.placeholder = '要尋找的文字';
      els.findInput.style.width = '150px';
      els.findCount = h('span', 'kvide-find-count', '', bar);
      els.btnFindPrev = makeBtn('↑ 上一個', '上一個 (Shift+Enter)', '', bar, 'find-prev');
      els.btnFindNext = makeBtn('↓ 下一個', '下一個 (Enter)', '', bar, 'find-next');
      h('span', 'kvide-pane-title', '取代為', bar);
      els.replaceInput = h('input', 'kvide-input', null, bar);
      els.replaceInput.type = 'text';
      els.replaceInput.style.width = '130px';
      els.btnReplace = makeBtn('取代', '取代目前選取', '', bar, 'replace');
      els.btnReplaceAll = makeBtn('全部取代', '取代全部', '', bar, 'replace-all');
      els.btnFindClose = makeBtn('✕', '關閉尋找列 (Esc)', '', bar, 'find-close');
    }

    function buildConsolePane() {
      var pane = h('div', 'kvide-pane kvide-pane-console', null, els.panelBody);
      els.paneConsole = pane;
      var head = h('div', 'kvide-pane-head', null, pane);
      h('span', 'kvide-pane-title', '程式輸出與錯誤訊息', head);
      h('span', 'kvide-spacer', null, head);
      h('span', 'kvide-pane-title', '參數 args', head);
      els.argsInput = h('input', 'kvide-input', null, head);
      els.argsInput.type = 'text';
      els.argsInput.placeholder = '以空白分隔';
      els.argsInput.style.width = '130px';
      els.argsInput.title = '傳給程式 args() 的命令列參數';
      els.btnCopyConsole = makeBtn('複製', '複製主控台內容', '', head, 'copy-console');
      els.btnClearConsole = makeBtn('清除', '清除主控台', '', head, 'clear-console');
      els.console = h('div', 'kvide-console', null, pane);
      els.console.setAttribute('role', 'log');
    }

    function buildDisasmPane() {
      var pane = h('div', 'kvide-pane kvide-pane-disasm', null, els.panelBody);
      els.paneDisasm = pane;
      var head = h('div', 'kvide-pane-head', null, pane);
      els.disasmMeta = h('span', 'kvide-pane-title', '尚未編譯', head);
      h('span', 'kvide-spacer', null, head);
      els.btnRefreshDisasm = makeBtn('↻ 重新編譯', '重新編譯目前分頁', '', head, 'refresh-disasm');
      els.btnCopyDisasm = makeBtn('複製', '複製反組譯內容', '', head, 'copy-disasm');
      els.disasm = h('pre', 'kvide-disasm', '按工具列「反組譯」或執行程式後，這裡會顯示 bytecode。', pane);
    }

    function buildDebugPane() {
      var pane = h('div', 'kvide-pane kvide-pane-debug', null, els.panelBody);
      els.paneDebug = pane;
      var head = h('div', 'kvide-pane-head', null, pane);
      els.debugStatus = h('span', 'kvide-pane-title', 'VM 尚未啟動', head);
      h('span', 'kvide-spacer', null, head);
      els.btnDbgContinue = makeBtn('⏩ 繼續', '繼續執行', '', head, 'dbg-continue');
      els.btnDbgStep = makeBtn('⬇ 單步', '單步進入', '', head, 'dbg-step');
      els.btnDbgOver = makeBtn('⤵ 跨步', '跨步跳過', '', head, 'dbg-step-over');
      els.btnDbgStop = makeBtn('■ 停止', '停止除錯', 'kvide-btn-danger', head, 'dbg-stop');
      els.debugBody = h('div', 'kvide-debug', null, pane);
    }

    function showPanel(name) {
      state.panel = name;
      var panes = { console: els.paneConsole, disasm: els.paneDisasm, debug: els.paneDebug };
      Object.keys(panes).forEach(function (k) {
        panes[k].classList.toggle('kvide-pane-active', k === name);
        els.panelTabBtns[k].classList.toggle('kvide-panel-tab-active', k === name);
      });
    }

    /* ---------- 分頁 ---------- */
    function activeTab() {
      for (var i = 0; i < state.tabs.length; i++) {
        if (state.tabs[i].id === state.activeId) return state.tabs[i];
      }
      return null;
    }
    function tabById(id) {
      for (var i = 0; i < state.tabs.length; i++) {
        if (state.tabs[i].id === id) return state.tabs[i];
      }
      return null;
    }
    function tabByPath(path) {
      for (var i = 0; i < state.tabs.length; i++) {
        if (state.tabs[i].path === path) return state.tabs[i];
      }
      return null;
    }
    function makeTab(path, content, name) {
      return {
        id: state.nextId++, path: path || null,
        name: name || basename(path), content: content || '',
        dirty: false, breakpoints: new Set(),
        scrollTop: 0, scrollLeft: 0, cursor: 0, selEnd: 0
      };
    }
    function syncTabFromEditor() {
      var t = activeTab();
      if (!t) return;
      t.content = els.editor.value;
      t.scrollTop = els.editor.scrollTop;
      t.scrollLeft = els.editor.scrollLeft;
      t.cursor = els.editor.selectionStart || 0;
      t.selEnd = els.editor.selectionEnd || 0;
    }
    function renderTabs() {
      els.tabbar.innerHTML = '';
      state.tabs.forEach(function (t) {
        var el = h('div', 'kvide-tab' + (t.id === state.activeId ? ' kvide-tab-active' : ''),
          null, els.tabbar);
        el.title = t.path || (t.name + '（未儲存）');
        h('span', 'kvide-tab-name', t.name, el);
        if (t.dirty) h('span', 'kvide-tab-dirty', '●', el).title = '尚未儲存';
        var close = h('button', 'kvide-tab-close', '✕', el);
        close.type = 'button';
        close.title = '關閉分頁';
        close.addEventListener('click', function (ev) {
          ev.stopPropagation();
          closeTab(t.id);
        });
        el.addEventListener('click', function () { activateTab(t.id); });
        el.addEventListener('auxclick', function (ev) {
          if (ev.button === 1) closeTab(t.id);
        });
      });
      var add = h('button', 'kvide-tab-new', '＋', els.tabbar);
      add.type = 'button';
      add.title = '新增分頁';
      add.addEventListener('click', function () { newTab(); });
    }
    function activateTab(id, focusEditor) {
      var t = tabById(id);
      if (!t) return;
      if (state.activeId !== id) syncTabFromEditor();
      state.activeId = id;
      closeAutocomplete();
      els.editor.value = t.content;
      els.editor.scrollTop = t.scrollTop || 0;
      els.editor.scrollLeft = t.scrollLeft || 0;
      try {
        els.editor.setSelectionRange(t.cursor || 0, t.selEnd || t.cursor || 0);
      } catch (e) { /* jsdom / 未聚焦時忽略 */ }
      renderTabs();
      refreshEditor(true);
      updateStatus();
      updateWindowTitle();
      if (focusEditor !== false) {
        try { els.editor.focus(); } catch (e) { /* ignore */ }
      }
    }
    function newTab(content, name, path) {
      syncTabFromEditor();
      var t = makeTab(path || null, content != null ? content : '', name || null);
      if (!path && !name) {
        var n = 1, taken = {};
        state.tabs.forEach(function (x) { taken[x.name] = true; });
        while (taken['未命名' + (n > 1 ? n : '') + '.kv']) n++;
        t.name = '未命名' + (n > 1 ? n : '') + '.kv';
      }
      state.tabs.push(t);
      activateTab(t.id);
      return t;
    }
    function closeTab(id) {
      var t = tabById(id);
      if (!t) return;
      var doClose = function () {
        var idx = state.tabs.indexOf(t);
        state.tabs.splice(idx, 1);
        if (state.debugTabId === id) { state.execLine = null; }
        if (!state.tabs.length) {
          state.activeId = null;
          newTab(WELCOME, '未命名.kv');
          return;
        }
        if (state.activeId === id) {
          var next = state.tabs[Math.min(idx, state.tabs.length - 1)];
          state.activeId = null; // 避免 sync 已刪除分頁
          activateTab(next.id);
        } else {
          renderTabs();
        }
      };
      if (t.dirty) {
        confirmDialog('關閉分頁',
          '「' + t.name + '」有尚未儲存的修改，確定要捨棄並關閉嗎？',
          '捨棄並關閉', '取消').then(function (ok) { if (ok) doClose(); });
      } else {
        doClose();
      }
    }
    function updateWindowTitle() {
      var t = activeTab();
      try {
        win.setTitle('WhiskyBoss Lang IDE' + (t ? ' — ' + t.name + (t.dirty ? ' ●' : '') : ''));
      } catch (e) { /* ignore */ }
    }

    /* ---------- 編輯器渲染 ---------- */
    function refreshEditor(immediate) {
      var apply = function () {
        state.hlTimer = null;
        if (state.closed) return;
        var src = els.editor.value;
        // 結尾補換行，讓最後一行空白時 pre 與 textarea 高度一致。
        els.highlight.innerHTML = highlightHTML(src) + '\n';
        renderGutter();
        syncScroll();
        positionLineHighlights();
      };
      if (immediate) { apply(); return; }
      if (state.hlTimer) clearTimeout(state.hlTimer);
      state.hlTimer = setTimeout(apply, 40);
    }
    function renderGutter() {
      var t = activeTab();
      var count = els.editor.value.split('\n').length;
      var html = '';
      for (var i = 1; i <= count; i++) {
        var cls = 'kvide-gutter-line';
        if (state.execLine === i && t && state.debugTabId === t.id) cls += ' kvide-gutter-current';
        if (state.errorLine === i) cls += ' kvide-gutter-error';
        html += '<div class="' + cls + '" data-line="' + i + '" title="點一下切換中斷點">';
        if (t && t.breakpoints.has(i)) html += '<span class="kvide-bp-dot"></span>';
        if (state.execLine === i && t && state.debugTabId === t.id) {
          html += '<span class="kvide-exec-arrow">▶</span>';
        }
        html += i + '</div>';
      }
      els.gutterInner.innerHTML = html;
    }
    function syncScroll() {
      var st = els.editor.scrollTop, sl = els.editor.scrollLeft;
      els.highlight.style.transform = 'translate(' + (-sl) + 'px,' + (-st) + 'px)';
      els.gutterInner.style.transform = 'translateY(' + (-st) + 'px)';
      positionLineHighlights();
    }
    function positionLineHighlights() {
      var st = els.editor.scrollTop;
      var t = activeTab();
      function place(el, line, show) {
        if (!show || !line) { el.style.display = 'none'; return; }
        el.style.display = 'block';
        el.style.top = (EDITOR_PAD + (line - 1) * LINE_H - st) + 'px';
      }
      place(els.execHl, state.execLine,
        !!state.execLine && !!t && state.debugTabId === t.id);
      place(els.errorHl, state.errorLine, !!state.errorLine);
    }
    function setErrorLine(line) {
      state.errorLine = line || null;
      renderGutter();
      positionLineHighlights();
    }
    function jumpToLine(line, col) {
      var src = els.editor.value;
      var offset = lineColToOffset(src, line, col || 1);
      try {
        els.editor.focus();
        els.editor.setSelectionRange(offset, offset);
      } catch (e) { /* ignore */ }
      // 讓目標行落在可視範圍中央附近。
      var target = EDITOR_PAD + (line - 1) * LINE_H - els.code.clientHeight / 3;
      els.editor.scrollTop = Math.max(0, target);
      syncScroll();
      updateStatus();
    }
    function updateStatus() {
      var t = activeTab();
      var src = els.editor.value;
      var pos = offsetToLineCol(src, els.editor.selectionStart || 0);
      var selLen = Math.abs((els.editor.selectionEnd || 0) - (els.editor.selectionStart || 0));
      els.statusCursor.textContent = '行 ' + pos.line + '，欄 ' + pos.col +
        (selLen ? '（已選取 ' + selLen + ' 字元）' : '') +
        ' · 共 ' + src.split('\n').length + ' 行';
      if (t) {
        els.statusPath.innerHTML = esc(t.path || (t.name + '（未儲存）')) +
          (t.dirty ? ' <span class="kvide-status-dirty">● 未儲存</span>' : '');
      }
      var vmText = 'VM：' + vmStatusLabel();
      var stats = state.lastStats;
      if (stats) {
        if (typeof stats.steps === 'number') vmText += ' · 步數 ' + fmtNum(stats.steps);
        if (typeof stats.gcRuns === 'number') vmText += ' · GC ' + fmtNum(stats.gcRuns) + ' 次';
        if (typeof stats.heapObjects === 'number') {
          vmText += ' · Heap 物件 ' + fmtNum(stats.heapObjects);
        }
        if (typeof stats.heapBytes === 'number') vmText += ' / ' + fmtBytes(stats.heapBytes);
      }
      els.statusVM.textContent = vmText;
      els.vmBadge.innerHTML = 'VM <b>' + esc(vmStatusLabel()) + '</b>' +
        (stats && typeof stats.steps === 'number' ? ' · ' + fmtNum(stats.steps) + ' 步' : '');
      updateToolbarState();
    }
    function vmStatusLabel() {
      switch (state.vmStatus) {
        case 'running': return '執行中…';
        case 'paused': return '已暫停（中斷點）';
        case 'done': return '已完成';
        case 'error': return '發生錯誤';
        case 'stopped': return '已停止';
        default: return '就緒';
      }
    }
    function updateToolbarState() {
      var paused = state.vmStatus === 'paused' && !!state.vm;
      var busy = state.running;
      els.btnRun.disabled = busy;
      els.btnDebug.disabled = busy;
      els.btnStop.disabled = !(busy || paused);
      els.btnContinue.disabled = !paused || busy;
      els.btnStep.disabled = !paused || busy;
      els.btnStepOver.disabled = !paused || busy;
      els.btnDbgContinue.disabled = !paused || busy;
      els.btnDbgStep.disabled = !paused || busy;
      els.btnDbgOver.disabled = !paused || busy;
      els.btnDbgStop.disabled = !(busy || paused);
    }
    function markDirty() {
      var t = activeTab();
      if (t && !t.dirty) {
        t.dirty = true;
        renderTabs();
        updateWindowTitle();
      }
      if (t) t.content = els.editor.value;
    }

    /* ---------- 編輯操作 ---------- */
    function insertText(text, selectStart, selectEnd) {
      var ed = els.editor;
      var start = ed.selectionStart || 0;
      var inserted = false;
      try {
        if (doc.execCommand) inserted = doc.execCommand('insertText', false, text);
      } catch (e) { inserted = false; }
      if (!inserted) {
        var end = ed.selectionEnd || start;
        ed.value = ed.value.slice(0, start) + text + ed.value.slice(end);
        try { ed.setSelectionRange(start + text.length, start + text.length); } catch (e) {}
      }
      if (selectStart != null) {
        try {
          ed.setSelectionRange(start + selectStart,
            start + (selectEnd != null ? selectEnd : selectStart));
        } catch (e) { /* ignore */ }
      }
      onEditorChanged();
    }
    function replaceRange(start, end, text, cursorAt) {
      var ed = els.editor;
      try { ed.setSelectionRange(start, end); } catch (e) { /* ignore */ }
      insertText(text);
      if (cursorAt != null) {
        try { ed.setSelectionRange(cursorAt, cursorAt); } catch (e) { /* ignore */ }
      }
    }
    function onEditorChanged() {
      markDirty();
      refreshEditor(false);
      updateStatus();
      updateFindCount();
    }
    function indentSelection(outdent) {
      var ed = els.editor;
      var src = ed.value;
      var start = ed.selectionStart || 0, end = ed.selectionEnd || 0;
      var lineStart = src.lastIndexOf('\n', start - 1) + 1;
      var block = src.slice(lineStart, end);
      var lines = block.split('\n');
      var changed, firstDelta = 0;
      if (outdent) {
        changed = lines.map(function (ln, i) {
          var m = ln.match(/^ {1,2}|^\t/);
          var cut = m ? m[0].length : 0;
          if (i === 0) firstDelta = -Math.min(cut, start - lineStart);
          return ln.slice(cut);
        });
      } else {
        changed = lines.map(function (ln) { return '  ' + ln; });
        firstDelta = 2;
      }
      var newBlock = changed.join('\n');
      ed.value = src.slice(0, lineStart) + newBlock + src.slice(end);
      try {
        ed.setSelectionRange(Math.max(lineStart, start + firstDelta),
          lineStart + newBlock.length);
      } catch (e) { /* ignore */ }
      onEditorChanged();
    }
    function toggleComment() {
      var ed = els.editor;
      var src = ed.value;
      var start = ed.selectionStart || 0, end = ed.selectionEnd || 0;
      var lineStart = src.lastIndexOf('\n', start - 1) + 1;
      var lineEnd = src.indexOf('\n', end);
      if (lineEnd < 0) lineEnd = src.length;
      var lines = src.slice(lineStart, lineEnd).split('\n');
      var allCommented = lines.every(function (ln) {
        return !ln.trim() || /^\s*\/\//.test(ln);
      });
      var changed = lines.map(function (ln) {
        if (!ln.trim()) return ln;
        if (allCommented) return ln.replace(/^(\s*)\/\/ ?/, '$1');
        var m = ln.match(/^\s*/);
        return m[0] + '// ' + ln.slice(m[0].length);
      });
      var newBlock = changed.join('\n');
      ed.value = src.slice(0, lineStart) + newBlock + src.slice(lineEnd);
      try { ed.setSelectionRange(lineStart, lineStart + newBlock.length); } catch (e) {}
      onEditorChanged();
    }
    function moveLines(dir) {
      var ed = els.editor;
      var src = ed.value;
      var start = ed.selectionStart || 0;
      var lineStart = src.lastIndexOf('\n', start - 1) + 1;
      var lineEnd = src.indexOf('\n', start);
      if (lineEnd < 0) lineEnd = src.length;
      var line = src.slice(lineStart, lineEnd);
      if (dir < 0 && lineStart > 0) {
        var prevStart = src.lastIndexOf('\n', lineStart - 2) + 1;
        var prev = src.slice(prevStart, lineStart - 1);
        ed.value = src.slice(0, prevStart) + line + '\n' + prev + src.slice(lineEnd);
        var ns = prevStart + (start - lineStart);
        try { ed.setSelectionRange(ns, ns); } catch (e) {}
      } else if (dir > 0 && lineEnd < src.length) {
        var nextEnd = src.indexOf('\n', lineEnd + 1);
        if (nextEnd < 0) nextEnd = src.length;
        var next = src.slice(lineEnd + 1, nextEnd);
        ed.value = src.slice(0, lineStart) + next + '\n' + line + src.slice(nextEnd);
        var ns2 = lineStart + next.length + 1 + (start - lineStart);
        try { ed.setSelectionRange(ns2, ns2); } catch (e) {}
      } else return;
      onEditorChanged();
    }
    function duplicateLine() {
      var ed = els.editor;
      var src = ed.value;
      var start = ed.selectionStart || 0;
      var lineStart = src.lastIndexOf('\n', start - 1) + 1;
      var lineEnd = src.indexOf('\n', start);
      if (lineEnd < 0) lineEnd = src.length;
      var line = src.slice(lineStart, lineEnd);
      ed.value = src.slice(0, lineEnd) + '\n' + line + src.slice(lineEnd);
      var ns = start + line.length + 1;
      try { ed.setSelectionRange(ns, ns); } catch (e) {}
      onEditorChanged();
    }

    var PAIRS = { '(': ')', '[': ']', '{': '}', '"': '"' };
    var CLOSERS = { ')': '(', ']': '[', '}': '{' };
    function handleEditorKeydown(ev) {
      var ed = els.editor;
      var key = ev.key;
      var mod = ev.ctrlKey || ev.metaKey;

      if (state.ac.open) {
        if (key === 'ArrowDown' || key === 'ArrowUp') {
          ev.preventDefault();
          moveAutocomplete(key === 'ArrowDown' ? 1 : -1);
          return;
        }
        if (key === 'Enter' || key === 'Tab') {
          ev.preventDefault();
          acceptAutocomplete();
          return;
        }
        if (key === 'Escape') { ev.preventDefault(); closeAutocomplete(); return; }
      }
      if (key === 'F5') { ev.preventDefault(); runProgram(false); return; }
      if (mod && key === 'Enter') { ev.preventDefault(); runProgram(false); return; }
      if (mod && (key === 's' || key === 'S')) {
        ev.preventDefault();
        if (ev.shiftKey) saveAs(); else saveTab();
        return;
      }
      if (mod && (key === 'o' || key === 'O')) { ev.preventDefault(); openFilePicker(); return; }
      if (mod && (key === 'n' || key === 'N')) { ev.preventDefault(); newTab(); return; }
      if (mod && (key === 'f' || key === 'F')) { ev.preventDefault(); openFindbar(); return; }
      if (mod && (key === 'g' || key === 'G')) { ev.preventDefault(); gotoLineDialog(); return; }
      if (mod && key === ' ') { ev.preventDefault(); showAutocomplete(true); return; }
      if (mod && key === '/') { ev.preventDefault(); toggleComment(); return; }
      if (mod && (key === 'd' || key === 'D')) { ev.preventDefault(); duplicateLine(); return; }
      if (ev.altKey && key === 'ArrowUp') { ev.preventDefault(); moveLines(-1); return; }
      if (ev.altKey && key === 'ArrowDown') { ev.preventDefault(); moveLines(1); return; }
      if (key === 'Escape') { closeMenu(); return; }

      var start = ed.selectionStart || 0, end = ed.selectionEnd || 0;
      var src = ed.value;
      if (key === 'Tab') {
        ev.preventDefault();
        if (ev.shiftKey || src.slice(start, end).indexOf('\n') >= 0) {
          indentSelection(!!ev.shiftKey);
        } else {
          insertText('  ');
        }
        return;
      }
      if (key === 'Enter') {
        ev.preventDefault();
        var lineStart = src.lastIndexOf('\n', start - 1) + 1;
        var before = src.slice(lineStart, start);
        var indent = (before.match(/^\s*/) || [''])[0];
        var trimmed = before.replace(/\s+$/, '');
        var extra = /[{[(]$/.test(trimmed) ? '  ' : '';
        var after = src.slice(end);
        // 在 { | } 中間按 Enter：展開成三行，游標停在中間。
        if (extra && /^\s*[}\])]/.test(after)) {
          insertText('\n' + indent + extra + '\n' + indent,
            1 + indent.length + extra.length);
        } else {
          insertText('\n' + indent + extra);
        }
        return;
      }
      if (key === 'Backspace' && start === end && start > 0) {
        var prevCh = src[start - 1], nextCh = src[start];
        if (PAIRS[prevCh] && PAIRS[prevCh] === nextCh) {
          ev.preventDefault();
          replaceRange(start - 1, start + 1, '', start - 1);
          return;
        }
        // 一次刪掉一層縮排（2 個空格）。
        var ls = src.lastIndexOf('\n', start - 1) + 1;
        if (/^ +$/.test(src.slice(ls, start)) && (start - ls) % 2 === 0 && start > ls) {
          ev.preventDefault();
          replaceRange(start - 2, start, '', start - 2);
          return;
        }
      }
      if (key.length === 1 && !mod && !ev.altKey) {
        // 輸入右括號且右邊已有相同字元：直接跳過去。
        if ((CLOSERS[key] || key === '"') && src[start] === key && start === end) {
          ev.preventDefault();
          try { ed.setSelectionRange(start + 1, start + 1); } catch (e) {}
          updateStatus();
          return;
        }
        if (PAIRS[key]) {
          // 引號在識別字後面通常是收尾，不自動配對。
          if (key === '"' && /[A-Za-z0-9_$]/.test(src[start - 1] || '')) return;
          ev.preventDefault();
          if (start !== end) {
            var selected = src.slice(start, end);
            insertText(key + selected + PAIRS[key], 1, 1 + selected.length);
          } else {
            insertText(key + PAIRS[key], 1);
          }
        }
      }
    }

    /* ---------- 自動完成 ---------- */
    var charWidthCache = null;
    function charWidth() {
      if (charWidthCache) return charWidthCache;
      var w = state.fontSize * 0.6;
      try {
        var canvas = doc.createElement('canvas');
        var ctx = canvas.getContext && canvas.getContext('2d');
        if (ctx) {
          ctx.font = state.fontSize + 'px ui-monospace,Menlo,Consolas,monospace';
          var measured = ctx.measureText('MMMMMMMMMM').width / 10;
          if (measured > 2) w = measured;
        }
      } catch (e) { /* jsdom 無 canvas 時用估算值 */ }
      charWidthCache = w;
      return w;
    }
    function currentWord() {
      var ed = els.editor;
      var pos = ed.selectionStart || 0;
      var src = ed.value;
      var start = pos;
      while (start > 0 && /[A-Za-z0-9_$]/.test(src[start - 1])) start--;
      return { word: src.slice(start, pos), start: start, end: pos };
    }
    function inStringOrComment(src, pos) {
      var lineStart = src.lastIndexOf('\n', pos - 1) + 1;
      var before = src.slice(lineStart, pos);
      if (before.indexOf('//') >= 0) return true;
      var quotes = 0;
      for (var i = 0; i < before.length; i++) {
        if (before[i] === '\\') i++;
        else if (before[i] === '"') quotes++;
      }
      return quotes % 2 === 1;
    }
    function completionCandidates(word) {
      var lower = word.toLowerCase();
      var items = [], seen = {};
      function push(item) {
        var key = item.label.toLowerCase();
        if (seen[key]) return;
        seen[key] = true;
        items.push(item);
      }
      SNIPPETS.forEach(function (s) {
        if (!word || s.label.toLowerCase().indexOf(lower) === 0 ||
            s.insert.toLowerCase().indexOf(lower) === 0) {
          push({ label: s.label, kind: s.kind, detail: s.detail,
                 insert: s.insert, select: s.select, cursor: s.cursor, rank: 0 });
        }
      });
      KEYWORDS.forEach(function (k) {
        if (k.toLowerCase().indexOf(lower) === 0 && k !== word) {
          push({ label: k, kind: '關鍵字', detail: '', insert: k, rank: 1 });
        }
      });
      BUILTINS.forEach(function (b) {
        if (b.toLowerCase().indexOf(lower) === 0 && b !== word) {
          push({ label: b, kind: '內建', detail: 'stdlib', insert: b, rank: 2 });
        }
      });
      identifiersIn(els.editor.value).forEach(function (id) {
        if (id.toLowerCase().indexOf(lower) === 0 && id !== word &&
            !KEYWORD_SET[id] && !BUILTIN_SET[id]) {
          push({ label: id, kind: '識別字', detail: '本檔案', insert: id, rank: 3 });
        }
      });
      items.sort(function (a, b) {
        if (a.rank !== b.rank) return a.rank - b.rank;
        return a.label.length - b.label.length || (a.label < b.label ? -1 : 1);
      });
      return items.slice(0, 14);
    }
    function showAutocomplete(force) {
      var ed = els.editor;
      if ((ed.selectionStart || 0) !== (ed.selectionEnd || 0)) {
        closeAutocomplete(); return;
      }
      var w = currentWord();
      if (!force && w.word.length < 1) { closeAutocomplete(); return; }
      if (!force && /^[0-9]/.test(w.word)) { closeAutocomplete(); return; }
      if (inStringOrComment(ed.value, w.start)) { closeAutocomplete(); return; }
      var items = completionCandidates(w.word);
      if (!items.length) { closeAutocomplete(); return; }
      state.ac = { open: true, items: items, index: 0, start: w.start, word: w.word };
      renderAutocomplete();
    }
    function renderAutocomplete() {
      closeAutocompleteEl();
      var ac = state.ac;
      if (!ac.open) return;
      var box = h('div', 'kvide-ac', null, root);
      box.setAttribute('role', 'listbox');
      els.acBox = box;
      ac.items.forEach(function (item, i) {
        var row = h('div', 'kvide-ac-item' + (i === ac.index ? ' kvide-ac-active' : ''),
          null, box);
        h('span', 'kvide-ac-kind', item.kind, row);
        h('span', 'kvide-ac-label', item.label, row);
        if (item.detail) h('span', 'kvide-ac-detail', item.detail, row);
        row.addEventListener('mousedown', function (ev) {
          ev.preventDefault();
          ac.index = i;
          acceptAutocomplete();
        });
        row.addEventListener('mouseenter', function () {
          ac.index = i;
          renderAutocompleteSelection();
        });
      });
      positionAutocomplete(box);
    }
    function renderAutocompleteSelection() {
      if (!els.acBox) return;
      var rows = els.acBox.children;
      for (var i = 0; i < rows.length; i++) {
        rows[i].classList.toggle('kvide-ac-active', i === state.ac.index);
      }
      var active = rows[state.ac.index];
      if (active && active.scrollIntoView) {
        try { active.scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ }
      }
    }
    function positionAutocomplete(box) {
      var ed = els.editor;
      var pos = offsetToLineCol(ed.value, state.ac.start);
      var lineStart = ed.value.lastIndexOf('\n', state.ac.start - 1) + 1;
      var beforeText = ed.value.slice(lineStart, state.ac.start);
      var rootRect = root.getBoundingClientRect();
      var codeRect = els.code.getBoundingClientRect();
      var x = codeRect.left - rootRect.left + EDITOR_PAD +
        displayWidth(beforeText) * charWidth() - ed.scrollLeft;
      var y = codeRect.top - rootRect.top + EDITOR_PAD +
        pos.line * LINE_H - ed.scrollTop + 2;
      x = clamp(x, 4, Math.max(4, root.clientWidth - 250));
      // 靠近底部時改顯示在游標上方。
      if (y + 270 > root.clientHeight && y > 300) y -= 270;
      box.style.left = x + 'px';
      box.style.top = Math.max(4, y) + 'px';
    }
    function moveAutocomplete(delta) {
      var ac = state.ac;
      ac.index = (ac.index + delta + ac.items.length) % ac.items.length;
      renderAutocompleteSelection();
    }
    function acceptAutocomplete() {
      var ac = state.ac;
      var item = ac.items[ac.index];
      var start = ac.start;
      var end = els.editor.selectionStart || start;
      closeAutocomplete();
      if (!item) return;
      var insert = item.insert;
      // 函式類內建自動補上括號，游標停在括號內。
      var isCall = item.kind === '內建' && !/^[A-Z]+$/.test(item.label);
      if (isCall) insert = item.label + '()';
      replaceRange(start, end, insert);
      var base = start;
      try {
        if (item.select) {
          els.editor.setSelectionRange(base + item.select[0], base + item.select[1]);
        } else if (item.cursor != null) {
          els.editor.setSelectionRange(base + item.cursor, base + item.cursor);
        } else if (isCall) {
          els.editor.setSelectionRange(base + item.label.length + 1,
            base + item.label.length + 1);
        }
      } catch (e) { /* ignore */ }
      try { els.editor.focus(); } catch (e) { /* ignore */ }
      updateStatus();
    }
    function closeAutocompleteEl() {
      if (els.acBox && els.acBox.parentNode) els.acBox.parentNode.removeChild(els.acBox);
      els.acBox = null;
    }
    function closeAutocomplete() {
      state.ac.open = false;
      state.ac.items = [];
      closeAutocompleteEl();
    }

    /* ---------- 尋找 / 取代 ---------- */
    function openFindbar() {
      els.findbar.classList.add('kvide-open');
      var sel = els.editor.value.slice(els.editor.selectionStart || 0,
        els.editor.selectionEnd || 0);
      if (sel && sel.indexOf('\n') < 0) els.findInput.value = sel;
      updateFindCount();
      try { els.findInput.focus(); els.findInput.select(); } catch (e) { /* ignore */ }
    }
    function closeFindbar() {
      els.findbar.classList.remove('kvide-open');
      try { els.editor.focus(); } catch (e) { /* ignore */ }
    }
    function findMatches() {
      var q = els.findInput.value;
      if (!q) return [];
      var src = els.editor.value, out = [], i = 0;
      while (true) {
        var idx = src.indexOf(q, i);
        if (idx < 0) break;
        out.push(idx);
        i = idx + Math.max(1, q.length);
      }
      return out;
    }
    function updateFindCount() {
      if (!els.findbar.classList.contains('kvide-open')) return;
      var matches = findMatches();
      els.findCount.textContent = els.findInput.value
        ? '共 ' + matches.length + ' 處' : '';
    }
    function findStep(dir) {
      var q = els.findInput.value;
      if (!q) return;
      var matches = findMatches();
      if (!matches.length) {
        els.findCount.textContent = '找不到';
        return;
      }
      var cur = els.editor.selectionStart || 0;
      var target = null;
      if (dir > 0) {
        for (var i = 0; i < matches.length; i++) {
          if (matches[i] > cur) { target = matches[i]; break; }
        }
        if (target == null) target = matches[0];
      } else {
        for (var j = matches.length - 1; j >= 0; j--) {
          if (matches[j] < cur) { target = matches[j]; break; }
        }
        if (target == null) target = matches[matches.length - 1];
      }
      var nth = matches.indexOf(target) + 1;
      els.findCount.textContent = '第 ' + nth + ' / ' + matches.length + ' 處';
      try {
        els.editor.focus();
        els.editor.setSelectionRange(target, target + q.length);
      } catch (e) { /* ignore */ }
      var pos = offsetToLineCol(els.editor.value, target);
      var top = EDITOR_PAD + (pos.line - 1) * LINE_H;
      if (top < els.editor.scrollTop || top > els.editor.scrollTop + els.code.clientHeight - 40) {
        els.editor.scrollTop = Math.max(0, top - els.code.clientHeight / 3);
        syncScroll();
      }
      updateStatus();
    }
    function replaceCurrent() {
      var q = els.findInput.value;
      if (!q) return;
      var start = els.editor.selectionStart || 0, end = els.editor.selectionEnd || 0;
      if (els.editor.value.slice(start, end) === q) {
        replaceRange(start, end, els.replaceInput.value);
      }
      findStep(1);
    }
    function replaceAll() {
      var q = els.findInput.value;
      if (!q) return;
      var matches = findMatches();
      if (!matches.length) { els.findCount.textContent = '找不到'; return; }
      els.editor.value = els.editor.value.split(q).join(els.replaceInput.value);
      onEditorChanged();
      els.findCount.textContent = '已取代 ' + matches.length + ' 處';
      consoleLine('尋找取代：共取代 ' + matches.length + ' 處「' + q + '」。', 'info');
    }

    /* ---------- 主控台 ---------- */
    function consoleLine(text, kind, line) {
      var el = h('div', 'kvide-console-line kvide-console-' + (kind || 'out'),
        String(text == null ? '' : text), els.console);
      if (line) {
        el.classList.add('kvide-console-clickable');
        el.title = '點一下跳到第 ' + line + ' 行';
        el.setAttribute('data-line', String(line));
      }
      // 上限 2000 行，避免長時間輸出拖垮 DOM。
      while (els.console.children.length > 2000) {
        els.console.removeChild(els.console.firstChild);
      }
      els.console.scrollTop = els.console.scrollHeight;
      return el;
    }
    function consoleClear() { els.console.innerHTML = ''; }
    function copyText(text, what) {
      function done() { consoleLine('已複製' + what + '到剪貼簿。', 'info'); }
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard &&
            navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, function () {
            consoleLine('複製失敗：瀏覽器拒絕存取剪貼簿。', 'warn');
          });
          return;
        }
      } catch (e) { /* fall through */ }
      try {
        var ta = h('textarea', '', null, root);
        ta.value = text;
        ta.style.position = 'absolute';
        ta.style.opacity = '0';
        ta.select();
        doc.execCommand('copy');
        root.removeChild(ta);
        done();
      } catch (e) {
        consoleLine('複製失敗：此環境不支援剪貼簿。', 'warn');
      }
    }

    /* ---------- 對話框與選單 ---------- */
    function showDialog(title, buildBody, buttons) {
      return new Promise(function (resolve) {
        var overlay = h('div', 'kvide-overlay', null, root);
        var dialog = h('div', 'kvide-dialog', null, overlay);
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-label', title);
        h('div', 'kvide-dialog-head', title, dialog);
        var body = h('div', 'kvide-dialog-body', null, dialog);
        var foot = h('div', 'kvide-dialog-foot', null, dialog);
        var settled = false;
        function finish(value) {
          if (settled) return;
          settled = true;
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          resolve(value);
        }
        var ctx = { body: body, finish: finish };
        if (buildBody) buildBody(ctx);
        (buttons || []).forEach(function (b) {
          var btn = makeBtn(b.label, '', b.primary ? 'kvide-btn-primary' : '', foot);
          btn.addEventListener('click', function () {
            finish(typeof b.value === 'function' ? b.value(ctx) : b.value);
          });
          if (b.primary) ctx.primaryBtn = btn;
        });
        overlay.addEventListener('mousedown', function (ev) {
          if (ev.target === overlay) finish(null);
        });
        dialog.addEventListener('keydown', function (ev) {
          if (ev.key === 'Escape') { ev.preventDefault(); finish(null); }
          if (ev.key === 'Enter' && ctx.onEnter) {
            ev.preventDefault();
            ctx.onEnter();
          }
        });
        if (ctx.focusEl) {
          later(function () {
            try { ctx.focusEl.focus(); ctx.focusEl.select(); } catch (e) { /* ignore */ }
          }, 0);
        }
      });
    }
    function confirmDialog(title, message, okLabel, cancelLabel) {
      return showDialog(title, function (ctx) {
        h('div', 'kvide-dialog-msg', message, ctx.body);
      }, [
        { label: cancelLabel || '取消', value: false },
        { label: okLabel || '確定', value: true, primary: true }
      ]).then(function (v) { return v === true; });
    }
    function promptDialog(title, label, initial, placeholder) {
      var input = null;
      return showDialog(title, function (ctx) {
        if (label) h('div', 'kvide-dialog-msg', label, ctx.body);
        input = h('input', 'kvide-input', null, ctx.body);
        input.type = 'text';
        input.value = initial || '';
        if (placeholder) input.placeholder = placeholder;
        input.style.marginTop = label ? '8px' : '0';
        ctx.focusEl = input;
        ctx.onEnter = function () { ctx.finish(input.value); };
      }, [
        { label: '取消', value: null },
        { label: '確定', primary: true, value: function () { return input.value; } }
      ]);
    }
    function closeMenu() {
      if (state.menuEl && state.menuEl.parentNode) {
        state.menuEl.parentNode.removeChild(state.menuEl);
      }
      state.menuEl = null;
    }
    function showMenu(anchor, items) {
      closeMenu();
      closeAutocomplete();
      var menu = h('div', 'kvide-menu', null, root);
      state.menuEl = menu;
      items.forEach(function (item) {
        if (item.sep) { h('div', 'kvide-menu-sep', null, menu); return; }
        var b = h('button', 'kvide-menu-item', null, menu);
        b.type = 'button';
        h('span', '', item.label, b);
        if (item.desc) h('span', 'kvide-menu-desc', item.desc, b);
        b.disabled = !!item.disabled;
        b.addEventListener('click', function () {
          closeMenu();
          if (item.action) item.action();
        });
      });
      var rootRect = root.getBoundingClientRect();
      var aRect = anchor.getBoundingClientRect();
      var x = aRect.left - rootRect.left;
      var y = aRect.bottom - rootRect.top + 3;
      menu.style.left = clamp(x, 4, Math.max(4, root.clientWidth - 230)) + 'px';
      menu.style.top = y + 'px';
      // 超出底部時往上收。
      later(function () {
        if (state.menuEl !== menu) return;
        var hgt = menu.offsetHeight;
        if (y + hgt > root.clientHeight - 4) {
          menu.style.top = Math.max(4, root.clientHeight - hgt - 4) + 'px';
        }
      }, 0);
    }

    /* ---------- 檔案操作 ---------- */
    function fsAvailable() {
      return !!(KOS.fs && typeof KOS.fs.read === 'function' &&
        typeof KOS.fs.write === 'function' && typeof KOS.fs.list === 'function');
    }
    function openPath(path) {
      if (!fsAvailable()) {
        consoleLine('虛擬檔案系統（KOS.fs）尚未就緒，無法開啟 ' + path + '。', 'error');
        showPanel('console');
        return null;
      }
      var existing = tabByPath(path);
      if (existing) { activateTab(existing.id); return existing; }
      try {
        var content = KOS.fs.read(path);
        syncTabFromEditor();
        var t = makeTab(path, String(content == null ? '' : content));
        state.tabs.push(t);
        activateTab(t.id);
        consoleLine('已開啟 ' + path + '（' + fmtBytes(t.content.length) + '）。', 'info');
        return t;
      } catch (err) {
        consoleLine('開啟失敗：' + path + ' — ' + errorMessage(err), 'error');
        showPanel('console');
        notify('開啟失敗', path + '：' + errorMessage(err), '⚠️');
        return null;
      }
    }
    function saveTab() {
      var t = activeTab();
      if (!t) return Promise.resolve(false);
      syncTabFromEditor();
      if (!t.path) return saveAs();
      return writeTab(t, t.path);
    }
    function writeTab(t, path) {
      if (!fsAvailable()) {
        consoleLine('虛擬檔案系統（KOS.fs）尚未就緒，無法儲存。', 'error');
        showPanel('console');
        return Promise.resolve(false);
      }
      try {
        KOS.fs.write(path, t.content);
        t.path = path;
        t.name = basename(path);
        t.dirty = false;
        renderTabs();
        updateStatus();
        updateWindowTitle();
        consoleLine('已儲存 ' + path + '（' + fmtBytes(t.content.length) + '）。', 'ok');
        notify('已儲存', path, '💾');
        return Promise.resolve(true);
      } catch (err) {
        consoleLine('儲存失敗：' + path + ' — ' + errorMessage(err) +
          '。請確認目錄存在，或改用「另存新檔」選其他路徑。', 'error');
        showPanel('console');
        notify('儲存失敗', path + '：' + errorMessage(err), '⚠️');
        return Promise.resolve(false);
      }
    }
    function saveAs() {
      var t = activeTab();
      if (!t) return Promise.resolve(false);
      syncTabFromEditor();
      var initial = t.path || joinPath('/home/user/Programs', t.name);
      return promptDialog('另存新檔', '輸入完整路徑（目錄必須已存在）：', initial,
        '/home/user/Programs/未命名.kv').then(function (path) {
        if (!path || !String(path).trim()) return false;
        path = String(path).trim();
        if (path[0] !== '/') path = joinPath('/home/user/Programs', path);
        if (!/\.kv$/i.test(path)) path += '.kv';
        var other = tabByPath(path);
        if (other && other !== t) {
          consoleLine('已有分頁開啟 ' + path + '，請先關閉該分頁再另存。', 'warn');
          showPanel('console');
          return false;
        }
        var exists = false;
        try { exists = fsAvailable() && KOS.fs.exists(path); } catch (e) { exists = false; }
        if (exists && path !== t.path) {
          return confirmDialog('覆寫檔案',
            path + ' 已存在，確定要覆寫嗎？', '覆寫', '取消')
            .then(function (ok) { return ok ? writeTab(t, path) : false; });
        }
        return writeTab(t, path);
      });
    }
    function openFilePicker() {
      if (!fsAvailable()) {
        showDialog('開啟檔案', function (ctx) {
          h('div', 'kvide-dialog-msg',
            '虛擬檔案系統（KOS.fs）尚未就緒，目前無法瀏覽檔案。\n' +
            '你可以先用「範例」選單開啟範例程式，或新增分頁直接撰寫。', ctx.body);
        }, [{ label: '知道了', value: true, primary: true }]);
        return;
      }
      var t = activeTab();
      var startDir = t && t.path ? dirname(t.path) : '/home/user/Programs';
      var currentDir = startDir;
      var selectedPath = null;
      var showAll = false;
      var listEl = null, crumbEl = null, pathInput = null, openBtn = null;

      function renderPicker() {
        // 麵包屑
        crumbEl.innerHTML = '';
        var parts = currentDir.split('/').filter(Boolean);
        var acc = '';
        var rootBtn = h('button', 'kvide-picker-crumb', '/', crumbEl);
        rootBtn.type = 'button';
        rootBtn.addEventListener('click', function () { goto('/'); });
        parts.forEach(function (part) {
          acc += '/' + part;
          (function (target) {
            var b = h('button', 'kvide-picker-crumb', part, crumbEl);
            b.type = 'button';
            b.addEventListener('click', function () { goto(target); });
          })(acc);
        });
        // 清單
        listEl.innerHTML = '';
        var entries;
        try {
          entries = KOS.fs.list(currentDir) || [];
        } catch (err) {
          h('div', 'kvide-empty', '無法讀取目錄：' + errorMessage(err), listEl);
          return;
        }
        entries = entries.slice().sort(function (a, b) {
          if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
          return String(a.name).localeCompare(String(b.name), 'zh-Hant');
        });
        if (currentDir !== '/') {
          var up = h('button', 'kvide-picker-row', null, listEl);
          up.type = 'button';
          h('span', '', '📁 ..（上一層）', up);
          up.addEventListener('click', function () { goto(dirname(currentDir)); });
          up.addEventListener('dblclick', function () { goto(dirname(currentDir)); });
        }
        var shown = 0;
        entries.forEach(function (entry) {
          var isDir = entry.type === 'dir';
          if (!isDir && !showAll && !/\.kv$/i.test(entry.name)) return;
          shown++;
          var row = h('button', 'kvide-picker-row', null, listEl);
          row.type = 'button';
          h('span', '', (isDir ? '📁 ' : '⌨️ ') + entry.name, row);
          h('span', 'kvide-picker-meta',
            isDir ? '目錄' : (fmtBytes(entry.size) +
              (entry.mtime ? ' · ' + fmtTime(entry.mtime) : '')), row);
          var full = joinPath(currentDir, entry.name);
          row.addEventListener('click', function () {
            if (isDir) { goto(full); return; }
            selectedPath = full;
            pathInput.value = full;
            var rows = listEl.querySelectorAll('.kvide-picker-row');
            rows.forEach(function (r) { r.classList.remove('kvide-picker-selected'); });
            row.classList.add('kvide-picker-selected');
            if (openBtn) openBtn.disabled = false;
          });
          row.addEventListener('dblclick', function () {
            if (!isDir) { selectedPath = full; finishOpen(); }
          });
        });
        if (!shown) {
          h('div', 'kvide-empty',
            showAll ? '此目錄是空的。' : '此目錄沒有 .kv 檔案（可勾選「顯示所有檔案」）。',
            listEl);
        }
      }
      function goto(dir) {
        currentDir = dir;
        selectedPath = null;
        if (openBtn) openBtn.disabled = true;
        renderPicker();
      }
      var finishRef = null;
      function finishOpen() {
        var path = (pathInput && pathInput.value.trim()) || selectedPath;
        if (!path) return;
        if (finishRef) finishRef(path);
      }
      showDialog('開啟檔案', function (ctx) {
        finishRef = ctx.finish;
        crumbEl = h('div', 'kvide-picker-path', null, ctx.body);
        listEl = h('div', 'kvide-picker-list', null, ctx.body);
        var checkLabel = h('label', 'kvide-check', null, ctx.body);
        var check = h('input', '', null, checkLabel);
        check.type = 'checkbox';
        h('span', '', '顯示所有檔案（不限 .kv）', checkLabel);
        check.addEventListener('change', function () {
          showAll = check.checked;
          renderPicker();
        });
        pathInput = h('input', 'kvide-input', null, ctx.body);
        pathInput.type = 'text';
        pathInput.placeholder = '或直接輸入路徑，例如 /home/user/Programs/hello.kv';
        pathInput.style.marginTop = '8px';
        pathInput.addEventListener('input', function () {
          if (openBtn) openBtn.disabled = !pathInput.value.trim();
        });
        ctx.focusEl = pathInput;
        ctx.onEnter = finishOpen;
        renderPicker();
        later(function () {
          openBtn = root.querySelector('.kvide-overlay .kvide-btn-primary');
          if (openBtn) openBtn.disabled = true;
        }, 0);
      }, [
        { label: '取消', value: null },
        { label: '開啟', primary: true, value: function () {
            return (pathInput && pathInput.value.trim()) || selectedPath;
          } }
      ]).then(function (path) {
        if (path) openPath(String(path).trim());
      });
    }
    function errorMessage(err) {
      if (!err) return '未知錯誤';
      return err.message ? String(err.message) : String(err);
    }

    /* ---------- 範例與更多選單 ---------- */
    function showExamplesMenu() {
      var examples = (KOS.lang && Array.isArray(KOS.lang.examples))
        ? KOS.lang.examples : [];
      if (!examples.length) {
        showMenu(els.btnExamples, [
          { label: '（尚無範例）', desc: 'KOS.lang.examples 未就緒', disabled: true }
        ]);
        return;
      }
      showMenu(els.btnExamples, examples.map(function (ex, i) {
        return {
          label: '📄 ' + (ex.name || ('範例 ' + (i + 1))),
          desc: ex.desc || '',
          action: function () {
            var name = String(ex.name || ('範例' + (i + 1)));
            if (!/\.kv$/i.test(name)) name += '.kv';
            var t = newTab(String(ex.code || ''), name);
            t.dirty = false;
            renderTabs();
            updateStatus();
            consoleLine('已開啟範例「' + name + '」，按 F5 執行。', 'info');
          }
        };
      }));
    }
    function setFontSize(size) {
      state.fontSize = clamp(size, 11, 20);
      charWidthCache = null;
      [els.editor, els.highlight].forEach(function (el) {
        el.style.fontSize = state.fontSize + 'px';
      });
      consoleLine('編輯器字體大小：' + state.fontSize + 'px', 'info');
    }
    function downloadCurrent() {
      var t = activeTab();
      if (!t) return;
      syncTabFromEditor();
      try {
        var blob = new Blob([t.content], { type: 'text/plain;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = h('a', '', null, root);
        a.href = url;
        a.download = t.name;
        a.click();
        root.removeChild(a);
        later(function () { try { URL.revokeObjectURL(url); } catch (e) {} }, 1000);
        consoleLine('已下載 ' + t.name + '。', 'info');
      } catch (e) {
        consoleLine('下載失敗：' + errorMessage(e), 'error');
      }
    }
    function showMoreMenu() {
      var t = activeTab();
      showMenu(els.btnMore, [
        { label: '🔍 尋找 / 取代', desc: 'Ctrl+F', action: openFindbar },
        { label: '🧭 前往行…', desc: 'Ctrl+G', action: gotoLineDialog },
        { label: '💬 切換註解', desc: 'Ctrl+/', action: function () { toggleComment(); focusEditor(); } },
        { label: '⧉ 複製目前行', desc: 'Ctrl+D', action: function () { duplicateLine(); focusEditor(); } },
        { sep: true },
        { label: '🔠 字體放大', desc: '目前 ' + state.fontSize + 'px',
          action: function () { setFontSize(state.fontSize + 1); } },
        { label: '🔡 字體縮小', action: function () { setFontSize(state.fontSize - 1); } },
        { sep: true },
        { label: '📋 複製程式碼', action: function () {
            syncTabFromEditor();
            copyText(activeTab() ? activeTab().content : '', '程式碼');
          } },
        { label: '⬇ 下載 .kv 檔案', desc: t ? t.name : '', action: downloadCurrent },
        { sep: true },
        { label: '🧹 清除主控台', action: function () { consoleClear(); showPanel('console'); } },
        { label: '⌨️ 快捷鍵說明', action: showShortcuts }
      ]);
    }
    function focusEditor() {
      try { els.editor.focus(); } catch (e) { /* ignore */ }
    }
    function gotoLineDialog() {
      var total = els.editor.value.split('\n').length;
      promptDialog('前往行', '輸入行號（1–' + total + '）：', '', '例如 12')
        .then(function (v) {
          var n = parseInt(v, 10);
          if (!isNaN(n)) jumpToLine(clamp(n, 1, total), 1);
        });
    }
    function showShortcuts() {
      showDialog('快捷鍵說明', function (ctx) {
        h('div', 'kvide-dialog-msg', [
          'F5 / Ctrl+Enter　執行程式',
          'Ctrl+S　儲存　·　Ctrl+Shift+S　另存新檔',
          'Ctrl+O　開啟檔案　·　Ctrl+N　新增分頁',
          'Ctrl+Space　自動完成（↑↓ 選擇，Enter 接受）',
          'Ctrl+F　尋找 / 取代　·　Ctrl+G　前往行',
          'Ctrl+/　切換註解　·　Ctrl+D　複製目前行',
          'Tab / Shift+Tab　縮排 / 取消縮排',
          'Alt+↑ / Alt+↓　移動目前行',
          '點行號　設定 / 取消中斷點'
        ].join('\n'), ctx.body);
      }, [{ label: '知道了', value: true, primary: true }]);
    }

    /* ---------- 編譯 / 執行 / 除錯 ---------- */
    function normalizeErrors(errors) {
      if (!errors) return [];
      var list = Array.isArray(errors) ? errors : [errors];
      return list.map(function (e) {
        if (!e) return { message: '未知錯誤' };
        if (typeof e === 'string') return { message: e };
        return {
          message: e.message ? String(e.message) : '未知錯誤',
          line: typeof e.line === 'number' ? e.line : null,
          col: typeof e.col === 'number' ? e.col : null
        };
      });
    }
    function compileCurrent() {
      var t = activeTab();
      if (!t) return null;
      syncTabFromEditor();
      if (!KOS.lang || typeof KOS.lang.compile !== 'function') {
        consoleLine('WhiskyBoss Lang 編譯器（KOS.lang）尚未就緒，無法編譯。', 'error');
        showPanel('console');
        return null;
      }
      var result;
      try {
        result = KOS.lang.compile(t.content);
      } catch (err) {
        consoleLine('編譯器發生例外：' + errorMessage(err), 'error');
        showPanel('console');
        return null;
      }
      var errors = normalizeErrors(result && result.errors);
      if (errors.length || !result || !result.chunk) {
        if (!errors.length) errors = [{ message: '編譯失敗（未產生 bytecode）' }];
        consoleLine('── 編譯錯誤（' + t.name + '）──', 'error');
        errors.forEach(function (e) {
          var where = e.line ? '第 ' + e.line + ' 行' +
            (e.col ? '第 ' + e.col + ' 欄' : '') + '：' : '';
          consoleLine('✖ ' + where + e.message, 'error', e.line);
        });
        showPanel('console');
        if (errors[0].line) {
          setErrorLine(errors[0].line);
          jumpToLine(errors[0].line, errors[0].col || 1);
        }
        state.vmStatus = 'error';
        updateStatus();
        return null;
      }
      setErrorLine(null);
      state.chunk = result.chunk;
      updateDisassembly(result.chunk, t);
      return result.chunk;
    }
    function updateDisassembly(chunk, tab) {
      var text = null;
      try {
        if (KOS.lang && typeof KOS.lang.disassemble === 'function') {
          text = KOS.lang.disassemble(chunk);
        }
      } catch (err) {
        text = '反組譯失敗：' + errorMessage(err);
      }
      if (text == null) text = '（反組譯器 KOS.lang.disassemble 尚未就緒）';
      els.disasm.textContent = String(text);
      var lines = String(text).split('\n').length;
      els.disasmMeta.textContent = (tab ? tab.name : '') + ' · bytecode 共 ' +
        lines + ' 行 · ' + new Date().toLocaleTimeString('zh-TW');
    }
    function showDisassembly() {
      var chunk = compileCurrent();
      if (chunk) {
        showPanel('disasm');
        consoleLine('編譯成功，已更新反組譯面板。', 'ok');
      }
    }
    function parseArgs() {
      var raw = els.argsInput.value.trim();
      if (!raw) return [];
      var out = [], re = /"([^"]*)"|'([^']*)'|(\S+)/g, m;
      while ((m = re.exec(raw)) !== null) {
        out.push(m[1] != null ? m[1] : (m[2] != null ? m[2] : m[3]));
      }
      return out;
    }
    function vmPrint(value) {
      var text = value == null ? '' : String(value);
      var lines = text.split('\n');
      lines.forEach(function (ln) {
        consoleLine(ln, 'out');
        state.printedLines++;
      });
    }
    function vmInput(promptText) {
      try {
        if (typeof window !== 'undefined' && typeof window.prompt === 'function') {
          var answer = window.prompt(String(promptText || '請輸入：'), '');
          return answer == null ? '' : answer;
        }
      } catch (e) { /* ignore */ }
      consoleLine('程式要求輸入，但此環境無法顯示輸入框，回傳空字串。', 'warn');
      return '';
    }
    function runProgram(debug) {
      var t = activeTab();
      if (!t || state.running) return;
      closeMenu();
      closeAutocomplete();
      var chunk = compileCurrent();
      if (!chunk) return;
      if (!KOS.lang || typeof KOS.lang.createVM !== 'function') {
        consoleLine('WhiskyBoss VM（KOS.lang.createVM）尚未就緒，無法執行。', 'error');
        showPanel('console');
        return;
      }
      var vm;
      try {
        vm = KOS.lang.createVM({
          print: vmPrint,
          input: vmInput,
          maxSteps: MAX_STEPS,
          args: parseArgs()
        });
      } catch (err) {
        consoleLine('建立 VM 失敗：' + errorMessage(err), 'error');
        showPanel('console');
        return;
      }
      state.vm = vm;
      state.debugMode = !!debug;
      state.debugTabId = t.id;
      state.stopRequested = false;
      state.printedLines = 0;
      state.lastStats = null;
      state.execLine = null;
      state.selectedFrame = 0;
      applyBreakpoints(vm, t);
      showPanel(debug ? 'debug' : 'console');
      consoleLine('── ' + (debug ? '除錯執行' : '執行') + ' ' + t.name +
        (t.breakpoints.size ? '（中斷點：第 ' +
          Array.from(t.breakpoints).sort(function (a, b) { return a - b; }).join('、') +
          ' 行）' : '') + ' ──', 'info');
      executeVM(function () { return vm.run(chunk); }, true);
    }
    function applyBreakpoints(vm, tab) {
      try {
        if (typeof vm.clearBreakpoints === 'function') vm.clearBreakpoints();
        if (typeof vm.setBreakpoint === 'function') {
          tab.breakpoints.forEach(function (line) { vm.setBreakpoint(line); });
        }
      } catch (e) { /* 中斷點套用失敗不阻擋執行 */ }
    }
    /*
     * VM 以 setTimeout 分段驅動，讓 UI 先畫出「執行中」。
     * 注意（誠實說明）：單次 vm.run()/resume() 若進入無窮迴圈會同步阻塞，
     * 只能靠 maxSteps 上限（2,000,000）煞車；「停止」呼叫 vm.pause()，
     * 只會在分段之間生效，無法中斷正在同步執行的那一段。
     */
    function executeVM(fn, autoResume) {
      state.running = true;
      state.vmStatus = 'running';
      updateStatus();
      renderDebugger();
      later(function () {
        var result;
        try {
          result = fn();
        } catch (err) {
          result = { status: 'error', error: { message: errorMessage(err) } };
        }
        handleVMOutcome(result, autoResume);
      }, 30);
    }
    function vmState() {
      try {
        if (state.vm && typeof state.vm.state === 'function') {
          return state.vm.state() || {};
        }
      } catch (e) { /* ignore */ }
      return {};
    }
    function collectStats(result, st) {
      var stats = {};
      var rs = (result && result.stats) || {};
      var heap = st.heap || {};
      stats.steps = typeof rs.steps === 'number' ? rs.steps
        : (typeof st.steps === 'number' ? st.steps : undefined);
      stats.gcRuns = typeof rs.gcRuns === 'number' ? rs.gcRuns : heap.gcRuns;
      stats.heapObjects = typeof rs.heapObjects === 'number' ? rs.heapObjects : heap.objects;
      stats.heapBytes = heap.bytes;
      if (stats.steps !== undefined || stats.gcRuns !== undefined ||
          stats.heapObjects !== undefined) {
        state.lastStats = stats;
      }
      return stats;
    }
    function flushRemainingOutput(result) {
      var out = result && Array.isArray(result.output) ? result.output
        : (state.vm && Array.isArray(state.vm.output) ? state.vm.output : null);
      if (!out) return;
      for (var i = state.printedLines; i < out.length; i++) {
        consoleLine(String(out[i]), 'out');
      }
      if (out.length > state.printedLines) state.printedLines = out.length;
    }
    function handleVMOutcome(result, autoResume) {
      var st = vmState();
      var status = (result && result.status) ||
        (state.vm && state.vm.status) || st.status || 'done';
      var stats = collectStats(result, st);
      flushRemainingOutput(result);

      if (state.stopRequested && status === 'paused') {
        finishStopped();
        return;
      }
      if (status === 'paused') {
        var frames = st.frames || [];
        var line = frames.length ? frames[0].line : null;
        var tab = tabById(state.debugTabId);
        var atBreakpoint = !!(tab && line && tab.breakpoints.has(line));
        if (autoResume && !atBreakpoint && !state.debugMode) {
          // VM 主動分段暫停（非中斷點）：下一段繼續跑，讓停止鈕有機會介入。
          executeVM(function () { return state.vm.resume(); }, true);
          return;
        }
        state.running = false;
        state.vmStatus = 'paused';
        state.execLine = line || null;
        state.selectedFrame = 0;
        if (tab && state.activeId !== tab.id) activateTab(tab.id, false);
        renderGutter();
        positionLineHighlights();
        if (line) jumpToLine(line, 1);
        consoleLine('⏸ 已暫停' + (line ? '於第 ' + line + ' 行' : '') +
          (atBreakpoint ? '（中斷點）' : '') +
          '。可用「繼續 / 單步 / 跨步」控制。', 'warn', line);
        showPanel('debug');
        renderDebugger(st);
        updateStatus();
        return;
      }

      state.running = false;
      state.execLine = null;
      renderGutter();
      positionLineHighlights();
      if (status === 'error') {
        state.vmStatus = 'error';
        var err = (result && result.error) || (state.vm && state.vm.error) || {};
        var msg = err.message ? String(err.message) : '執行時發生未知錯誤';
        var errLine = typeof err.line === 'number' ? err.line : null;
        consoleLine('✖ 執行錯誤' + (errLine ? '（第 ' + errLine + ' 行）' : '') +
          '：' + msg, 'error', errLine);
        if (errLine) setErrorLine(errLine);
        showPanel('console');
        notify('執行錯誤', msg, '⚠️');
      } else if (status === 'stopped') {
        state.vmStatus = 'stopped';
        consoleLine('■ 已停止執行。', 'warn');
      } else {
        state.vmStatus = 'done';
        var value = result && 'value' in result ? result.value
          : (state.vm ? state.vm.resultValue : undefined);
        var summary = '✔ 執行完成';
        if (typeof stats.steps === 'number') summary += ' · 步數 ' + fmtNum(stats.steps);
        if (typeof stats.gcRuns === 'number') summary += ' · GC ' + fmtNum(stats.gcRuns) + ' 次';
        if (typeof stats.heapObjects === 'number') {
          summary += ' · Heap 物件 ' + fmtNum(stats.heapObjects);
        }
        consoleLine(summary + '。', 'ok');
        if (value !== undefined && value !== null) {
          consoleLine('回傳值：' + displayValue(value), 'info');
        }
        if (!state.debugMode) showPanel('console');
      }
      renderDebugger(st);
      updateStatus();
    }
    function displayValue(v) {
      if (typeof v === 'string') return v;
      try {
        var s = JSON.stringify(v);
        return s === undefined ? String(v) : s;
      } catch (e) { return String(v); }
    }
    function finishStopped() {
      state.running = false;
      state.vmStatus = 'stopped';
      state.execLine = null;
      state.vm = null;
      renderGutter();
      positionLineHighlights();
      consoleLine('■ 已停止執行。', 'warn');
      renderDebugger();
      updateStatus();
    }
    function stopProgram() {
      if (!state.vm) return;
      state.stopRequested = true;
      try {
        if (typeof state.vm.pause === 'function') state.vm.pause();
      } catch (e) { /* ignore */ }
      if (state.vmStatus === 'paused') {
        finishStopped();
      } else if (state.running) {
        consoleLine('已要求停止，將在目前分段結束後生效（同步迴圈靠步數上限煞車）。', 'warn');
      }
    }
    function continueProgram() {
      if (!state.vm || state.vmStatus !== 'paused' || state.running) return;
      state.stopRequested = false;
      consoleLine('⏩ 繼續執行…', 'info');
      executeVM(function () { return state.vm.resume(); }, true);
    }
    function stepProgram(over) {
      if (!state.vm || state.vmStatus !== 'paused' || state.running) return;
      state.stopRequested = false;
      var vm = state.vm;
      executeVM(function () {
        if (over && typeof vm.stepOver === 'function') return vm.stepOver();
        if (typeof vm.step === 'function') return vm.step();
        return vm.resume();
      }, false);
    }
    function toggleBreakpoint(line) {
      var t = activeTab();
      if (!t) return;
      if (t.breakpoints.has(line)) {
        t.breakpoints.delete(line);
        consoleLine('已移除第 ' + line + ' 行的中斷點。', 'info');
        try {
          if (state.vm && state.debugTabId === t.id &&
              typeof state.vm.clearBreakpoint === 'function') {
            state.vm.clearBreakpoint(line);
          }
        } catch (e) { /* ignore */ }
      } else {
        t.breakpoints.add(line);
        consoleLine('已在第 ' + line + ' 行設定中斷點。', 'info');
        try {
          if (state.vm && state.debugTabId === t.id &&
              typeof state.vm.setBreakpoint === 'function') {
            state.vm.setBreakpoint(line);
          }
        } catch (e) { /* ignore */ }
      }
      renderGutter();
      renderDebugger();
    }

    /* ---------- 除錯器面板 ---------- */
    function renderDebugger(st) {
      st = st || vmState();
      var body = els.debugBody;
      body.innerHTML = '';
      els.debugStatus.textContent = 'VM 狀態：' + vmStatusLabel() +
        (state.execLine ? ' · 目前第 ' + state.execLine + ' 行' : '');
      var frames = Array.isArray(st.frames) ? st.frames : [];
      var heap = st.heap || {};

      h('h4', '', '呼叫堆疊 Call Stack', body);
      if (!frames.length) {
        h('div', 'kvide-empty',
          state.vm ? '（目前沒有呼叫框架）'
            : '尚未執行。點行號設定中斷點，再按「除錯執行」。', body);
      } else {
        frames.forEach(function (frame, i) {
          var b = h('button', 'kvide-frame' +
            (i === state.selectedFrame ? ' kvide-frame-active' : ''), null, body);
          b.type = 'button';
          h('span', '', '#' + i, b);
          h('span', 'kvide-frame-fn', frame.fn || '(匿名函式)', b);
          h('span', 'kvide-frame-line',
            frame.line ? '第 ' + frame.line + ' 行' : '', b);
          b.addEventListener('click', function () {
            state.selectedFrame = i;
            renderDebugger(st);
            if (frame.line) {
              var tab = tabById(state.debugTabId);
              if (tab && state.activeId !== tab.id) activateTab(tab.id, false);
              state.execLine = frame.line;
              renderGutter();
              positionLineHighlights();
              jumpToLine(frame.line, 1);
            }
          });
        });
      }

      h('h4', '', '區域變數 Locals' +
        (frames[state.selectedFrame]
          ? '（' + (frames[state.selectedFrame].fn || '框架') + '）' : ''), body);
      var locals = frames[state.selectedFrame] && frames[state.selectedFrame].locals;
      var localNames = locals ? Object.keys(locals) : [];
      if (!localNames.length) {
        h('div', 'kvide-empty', '（無區域變數，或 VM 尚未暫停）', body);
      } else {
        var table = h('table', 'kvide-table', null, body);
        localNames.sort().forEach(function (name) {
          var tr = h('tr', '', null, table);
          h('td', '', name, tr);
          h('td', '', displayValue(locals[name]), tr);
        });
      }

      h('h4', '', '運算元堆疊 Operand Stack', body);
      var stack = Array.isArray(st.stack) ? st.stack : [];
      if (!stack.length) {
        h('div', 'kvide-empty', '（堆疊為空）', body);
      } else {
        h('div', 'kvide-stack',
          stack.map(function (v, i) {
            return '[' + i + '] ' + displayValue(v);
          }).join('\n'), body);
      }

      h('h4', '', 'Heap / GC', body);
      var heapTable = h('table', 'kvide-table', null, body);
      [['存活物件', typeof heap.objects === 'number' ? fmtNum(heap.objects) : '—'],
       ['Heap 大小', fmtBytes(heap.bytes)],
       ['GC 執行次數', typeof heap.gcRuns === 'number' ? fmtNum(heap.gcRuns) : '—'],
       ['累計配置', typeof heap.totalAllocated === 'number'
          ? fmtNum(heap.totalAllocated) + ' 物件' : '—'],
       ['累計回收', typeof heap.totalCollected === 'number'
          ? fmtNum(heap.totalCollected) + ' 物件' : '—'],
       ['執行步數', typeof st.steps === 'number' ? fmtNum(st.steps)
          : (state.lastStats && typeof state.lastStats.steps === 'number'
            ? fmtNum(state.lastStats.steps) : '—')]
      ].forEach(function (pair) {
        var tr = h('tr', '', null, heapTable);
        h('td', '', pair[0], tr);
        h('td', '', pair[1], tr);
      });
      if (typeof heap.objects === 'number' &&
          typeof heap.totalAllocated === 'number' && heap.totalAllocated > 0) {
        var pct = clamp(heap.objects / heap.totalAllocated * 100, 0, 100);
        var bar = h('div', 'kvide-heapbar', null, body);
        var fill = h('div', 'kvide-heapbar-fill', null, bar);
        fill.style.width = pct.toFixed(1) + '%';
        h('div', 'kvide-empty',
          '存活物件佔累計配置 ' + pct.toFixed(1) + '%（其餘已被 GC 回收）', body);
      }

      h('h4', '', '中斷點 Breakpoints', body);
      var t = activeTab();
      var bps = t ? Array.from(t.breakpoints).sort(function (a, b) { return a - b; }) : [];
      if (!bps.length) {
        h('div', 'kvide-empty', '（無中斷點 — 點編輯器左側行號即可設定）', body);
      } else {
        bps.forEach(function (line) {
          var b = h('button', 'kvide-frame', null, body);
          b.type = 'button';
          h('span', '', '🔴', b);
          h('span', 'kvide-frame-fn', (t ? t.name : '') + ' 第 ' + line + ' 行', b);
          h('span', 'kvide-frame-line', '點一下移除', b);
          b.addEventListener('click', function () { toggleBreakpoint(line); });
        });
        var clear = makeBtn('清除全部中斷點', '', '', body, 'clear-bps');
        clear.addEventListener('click', function () {
          if (t) t.breakpoints.clear();
          try {
            if (state.vm && typeof state.vm.clearBreakpoints === 'function') {
              state.vm.clearBreakpoints();
            }
          } catch (e) { /* ignore */ }
          renderGutter();
          renderDebugger();
        });
      }
    }

    /* ---------- 版面調整 ---------- */
    function applySplit() {
      var pct = (state.split * 100).toFixed(1) + '%';
      els.editorPane.style.flex = '0 0 ' + pct;
      els.panel.style.flex = '1 1 auto';
    }
    function updateNarrow() {
      var w = root.clientWidth || 0;
      var narrow = w > 0 && w < 760;
      if (narrow !== state.narrow) {
        state.narrow = narrow;
        root.classList.toggle('kvide-narrow', narrow);
        applySplit();
      }
    }
    var resizeObserver = null;
    try {
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(function () {
          updateNarrow();
          syncScroll();
        });
        resizeObserver.observe(root);
      }
    } catch (e) { resizeObserver = null; }
    if (win && typeof win.onResize === 'function') {
      win.onResize(function () { updateNarrow(); syncScroll(); });
    }
    els.splitter.addEventListener('pointerdown', function (ev) {
      ev.preventDefault();
      els.splitter.classList.add('kvide-dragging');
      var rect = els.main.getBoundingClientRect();
      function onMove(e2) {
        var ratio = state.narrow
          ? (e2.clientY - rect.top) / Math.max(1, rect.height)
          : (e2.clientX - rect.left) / Math.max(1, rect.width);
        state.split = clamp(ratio, 0.25, 0.85);
        applySplit();
        syncScroll();
      }
      function onUp() {
        els.splitter.classList.remove('kvide-dragging');
        doc.removeEventListener('pointermove', onMove);
        doc.removeEventListener('pointerup', onUp);
      }
      doc.addEventListener('pointermove', onMove);
      doc.addEventListener('pointerup', onUp);
    });
    els.splitter.addEventListener('dblclick', function () {
      state.split = 0.6;
      applySplit();
    });

    /* ---------- 事件接線 ---------- */
    els.btnNew.addEventListener('click', function () { newTab(); });
    els.btnOpen.addEventListener('click', openFilePicker);
    els.btnSave.addEventListener('click', function () { saveTab(); });
    els.btnSaveAs.addEventListener('click', function () { saveAs(); });
    els.btnExamples.addEventListener('click', showExamplesMenu);
    els.btnRun.addEventListener('click', function () { runProgram(false); });
    els.btnDebug.addEventListener('click', function () { runProgram(true); });
    els.btnStop.addEventListener('click', stopProgram);
    els.btnContinue.addEventListener('click', continueProgram);
    els.btnStep.addEventListener('click', function () { stepProgram(false); });
    els.btnStepOver.addEventListener('click', function () { stepProgram(true); });
    els.btnDisasm.addEventListener('click', showDisassembly);
    els.btnFind.addEventListener('click', openFindbar);
    els.btnMore.addEventListener('click', showMoreMenu);
    els.btnDbgContinue.addEventListener('click', continueProgram);
    els.btnDbgStep.addEventListener('click', function () { stepProgram(false); });
    els.btnDbgOver.addEventListener('click', function () { stepProgram(true); });
    els.btnDbgStop.addEventListener('click', stopProgram);
    els.btnClearConsole.addEventListener('click', consoleClear);
    els.btnCopyConsole.addEventListener('click', function () {
      copyText(els.console.textContent, '主控台內容');
    });
    els.btnRefreshDisasm.addEventListener('click', showDisassembly);
    els.btnCopyDisasm.addEventListener('click', function () {
      copyText(els.disasm.textContent, '反組譯內容');
    });
    els.btnFindNext.addEventListener('click', function () { findStep(1); });
    els.btnFindPrev.addEventListener('click', function () { findStep(-1); });
    els.btnReplace.addEventListener('click', replaceCurrent);
    els.btnReplaceAll.addEventListener('click', replaceAll);
    els.btnFindClose.addEventListener('click', closeFindbar);
    els.findInput.addEventListener('input', updateFindCount);
    els.findInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); findStep(ev.shiftKey ? -1 : 1); }
      if (ev.key === 'Escape') { ev.preventDefault(); closeFindbar(); }
    });
    els.replaceInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); replaceCurrent(); }
      if (ev.key === 'Escape') { ev.preventDefault(); closeFindbar(); }
    });
    els.argsInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); runProgram(false); }
    });

    els.editor.addEventListener('keydown', handleEditorKeydown);
    els.editor.addEventListener('input', function () {
      markDirty();
      refreshEditor(false);
      updateStatus();
      updateFindCount();
      // 輸入識別字字元時跳出自動完成；其他輸入則關閉或更新。
      var pos = els.editor.selectionStart || 0;
      var prevCh = els.editor.value[pos - 1] || '';
      if (/[A-Za-z_$]/.test(prevCh) &&
          pos === (els.editor.selectionEnd || 0)) {
        if (state.acTimer) clearTimeout(state.acTimer);
        state.acTimer = setTimeout(function () {
          if (!state.closed) showAutocomplete(false);
        }, 60);
      } else if (state.ac.open && /[A-Za-z0-9_$]/.test(prevCh)) {
        showAutocomplete(false);
      } else {
        closeAutocomplete();
      }
    });
    els.editor.addEventListener('scroll', function () {
      syncScroll();
      closeAutocomplete();
      var t = activeTab();
      if (t) {
        t.scrollTop = els.editor.scrollTop;
        t.scrollLeft = els.editor.scrollLeft;
      }
    });
    els.editor.addEventListener('click', function () {
      closeMenu();
      updateStatus();
    });
    els.editor.addEventListener('keyup', function (ev) {
      if (/^Arrow|Home|End|Page/.test(ev.key)) updateStatus();
    });
    els.gutterInner.addEventListener('click', function (ev) {
      var el = ev.target;
      while (el && el !== els.gutterInner &&
             !(el.classList && el.classList.contains('kvide-gutter-line'))) {
        el = el.parentNode;
      }
      if (el && el.getAttribute) {
        var line = parseInt(el.getAttribute('data-line'), 10);
        if (!isNaN(line)) toggleBreakpoint(line);
      }
      focusEditor();
    });
    els.console.addEventListener('click', function (ev) {
      var el = ev.target;
      while (el && el !== els.console && !(el.getAttribute && el.getAttribute('data-line'))) {
        el = el.parentNode;
      }
      if (el && el.getAttribute) {
        var line = parseInt(el.getAttribute('data-line'), 10);
        if (!isNaN(line)) {
          setErrorLine(line);
          jumpToLine(line, 1);
        }
      }
    });
    root.addEventListener('mousedown', function (ev) {
      if (state.menuEl && !state.menuEl.contains(ev.target) &&
          ev.target !== els.btnExamples && ev.target !== els.btnMore &&
          !els.btnExamples.contains(ev.target) && !els.btnMore.contains(ev.target)) {
        closeMenu();
      }
      if (state.ac.open && els.acBox && !els.acBox.contains(ev.target) &&
          ev.target !== els.editor) {
        closeAutocomplete();
      }
    });
    root.addEventListener('keydown', function (ev) {
      // 編輯器外的快捷鍵（焦點在面板/工具列時也可用）。
      if (ev.target === els.editor) return;
      var mod = ev.ctrlKey || ev.metaKey;
      if (ev.key === 'F5' || (mod && ev.key === 'Enter')) {
        ev.preventDefault();
        runProgram(false);
      } else if (mod && (ev.key === 's' || ev.key === 'S')) {
        ev.preventDefault();
        if (ev.shiftKey) saveAs(); else saveTab();
      } else if (mod && (ev.key === 'o' || ev.key === 'O')) {
        ev.preventDefault();
        openFilePicker();
      }
    });

    /* ---------- 初始化與清理 ---------- */
    showPanel('console');
    applySplit();
    renderDebugger();
    consoleLine('WhiskyBoss Lang IDE 就緒。按 F5 執行，Ctrl+Space 自動完成，點行號設定中斷點。', 'info');
    if (!KOS.lang) {
      consoleLine('提醒：WhiskyBoss Lang 執行環境（KOS.lang）尚未載入，編輯功能可用，執行/高亮將在載入後啟用。', 'warn');
    }
    var opened = null;
    if (args.path) opened = openPath(String(args.path));
    if (!opened) {
      if (typeof args.code === 'string') {
        newTab(args.code, args.name || '未命名.kv');
      } else {
        newTab(WELCOME, '未命名.kv');
      }
    }
    updateNarrow();
    updateStatus();
    later(function () { updateNarrow(); syncScroll(); }, 50);

    if (win && typeof win.onClose === 'function') {
      win.onClose(function () {
        state.closed = true;
        state.timers.forEach(function (id) { clearTimeout(id); });
        state.timers = [];
        if (state.hlTimer) clearTimeout(state.hlTimer);
        if (state.acTimer) clearTimeout(state.acTimer);
        try {
          if (state.vm && typeof state.vm.pause === 'function') state.vm.pause();
        } catch (e) { /* ignore */ }
        state.vm = null;
        if (resizeObserver) {
          try { resizeObserver.disconnect(); } catch (e) { /* ignore */ }
        }
        closeMenu();
        closeAutocomplete();
      });
    }
    return root;
  }

  if (typeof KOS.registerApp === 'function') {
    KOS.registerApp({
      id: 'lang-ide',
      name: 'WhiskyBoss Lang IDE',
      icon: '⌨️',
      category: '開發',
      width: 980,
      height: 640,
      open: function (args, win) { return openIDE(args, win); }
    });
  }
})();
