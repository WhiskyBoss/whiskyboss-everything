var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';

  var HOME = '/home/user';
  var PERSIST_KEY = 'kos:fs:v1';
  var SAVE_DELAY_MS = 300;

  var root = null;
  var initialized = false;
  var watchers = [];
  var saveTimer = null;
  var textEncoder = null;
  var textEncoderChecked = false;

  /* ---------------- errors & helpers ---------------- */

  function fsError(code, message) {
    var err = new Error(message);
    err.code = code;
    return err;
  }

  function enoent(path) {
    return fsError('ENOENT', '找不到檔案或目錄：' + path);
  }

  function enotdir(path) {
    return fsError('ENOTDIR', '不是目錄：' + path);
  }

  function eisdir(path) {
    return fsError('EISDIR', '是目錄，無法以檔案方式操作：' + path);
  }

  function eexist(path) {
    return fsError('EEXIST', '檔案或目錄已存在：' + path);
  }

  function einval(message) {
    return fsError('EINVAL', message);
  }

  function byteLength(text) {
    if (!textEncoderChecked) {
      textEncoderChecked = true;
      try {
        if (typeof TextEncoder !== 'undefined') textEncoder = new TextEncoder();
      } catch (err) {
        textEncoder = null;
      }
    }
    if (textEncoder) return textEncoder.encode(text).length;
    try {
      return unescape(encodeURIComponent(text)).length;
    } catch (err2) {
      return text.length;
    }
  }

  function makeDir(name, children) {
    var now = Date.now();
    return {
      type: 'dir',
      name: name,
      children: children || {},
      mtime: now,
      ctime: now
    };
  }

  function makeFile(name, content) {
    var now = Date.now();
    return {
      type: 'file',
      name: name,
      content: content === undefined || content === null ? '' : String(content),
      mtime: now,
      ctime: now
    };
  }

  function basename(path) {
    if (path === '/') return '/';
    var parts = path.split('/');
    return parts[parts.length - 1];
  }

  function dirname(path) {
    if (path === '/') return '/';
    var idx = path.lastIndexOf('/');
    if (idx <= 0) return '/';
    return path.slice(0, idx);
  }

  function extname(path) {
    var base = basename(path);
    var dot = base.lastIndexOf('.');
    if (dot <= 0) return '';
    return base.slice(dot).toLowerCase();
  }

  /* ---------------- path resolution ---------------- */

  function resolve(path, cwd) {
    if (path === undefined || path === null || path === '') {
      path = '.';
    }
    if (typeof path !== 'string') {
      throw einval('路徑必須是字串');
    }
    var base;
    if (path === '~') {
      return HOME;
    }
    if (path.indexOf('~/') === 0) {
      base = HOME;
      path = path.slice(2);
    } else if (path.charAt(0) === '/') {
      base = '/';
      path = path.slice(1);
    } else {
      base = resolve(cwd || HOME, HOME);
    }
    var stack = base === '/' ? [] : base.split('/').filter(function (p) { return p !== ''; });
    var parts = path.split('/');
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      if (part === '' || part === '.') continue;
      if (part === '..') {
        if (stack.length > 0) stack.pop();
        continue;
      }
      if (part.indexOf('\0') !== -1) {
        throw einval('路徑含有不合法字元');
      }
      stack.push(part);
    }
    return '/' + stack.join('/');
  }

  function lookup(absPath) {
    if (absPath === '/') return root;
    var parts = absPath.split('/').filter(function (p) { return p !== ''; });
    var node = root;
    for (var i = 0; i < parts.length; i++) {
      if (!node || node.type !== 'dir') return null;
      node = node.children[parts[i]] || null;
    }
    return node;
  }

  function lookupParent(absPath) {
    var parentPath = dirname(absPath);
    var parent = lookup(parentPath);
    return { parent: parent, parentPath: parentPath, name: basename(absPath) };
  }

  function requireParent(absPath) {
    var info = lookupParent(absPath);
    if (!info.parent) throw enoent(info.parentPath);
    if (info.parent.type !== 'dir') throw enotdir(info.parentPath);
    return info;
  }

  function requireNode(absPath) {
    var node = lookup(absPath);
    if (!node) throw enoent(absPath);
    return node;
  }

  function subtreeBytes(node) {
    if (node.type === 'file') return byteLength(node.content || '');
    var total = 0;
    for (var name in node.children) {
      if (Object.prototype.hasOwnProperty.call(node.children, name)) {
        total += subtreeBytes(node.children[name]);
      }
    }
    return total;
  }

  function cloneNode(node, newName) {
    var copy;
    if (node.type === 'file') {
      copy = makeFile(newName || node.name, node.content || '');
    } else {
      copy = makeDir(newName || node.name, {});
      for (var name in node.children) {
        if (Object.prototype.hasOwnProperty.call(node.children, name)) {
          copy.children[name] = cloneNode(node.children[name]);
        }
      }
    }
    copy.mtime = node.mtime;
    copy.ctime = node.ctime;
    return copy;
  }

  function statOf(node, absPath) {
    return {
      type: node.type,
      // 目錄大小 = 子樹總位元組數（du），檔案大小 = 內容 UTF-8 位元組數
      size: subtreeBytes(node),
      mtime: node.mtime,
      ctime: node.ctime,
      name: node.name,
      path: absPath
    };
  }

  /* ---------------- persistence ---------------- */

  function storageAvailable() {
    try {
      return typeof localStorage !== 'undefined' && !!localStorage;
    } catch (err) {
      return false;
    }
  }

  function saveNow() {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!storageAvailable() || !root) return false;
    try {
      localStorage.setItem(PERSIST_KEY, JSON.stringify(root));
      return true;
    } catch (err) {
      return false;
    }
  }

  function scheduleSave() {
    if (!storageAvailable()) return;
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      saveTimer = null;
      saveNow();
    }, SAVE_DELAY_MS);
    if (saveTimer && typeof saveTimer.unref === 'function') saveTimer.unref();
  }

  function sanitizeNode(node, name, depth, budget) {
    if (!node || typeof node !== 'object' || depth > 64) return null;
    budget.count += 1;
    if (budget.count > 20000) return null;
    var now = Date.now();
    var mtime = typeof node.mtime === 'number' && isFinite(node.mtime) ? node.mtime : now;
    var ctime = typeof node.ctime === 'number' && isFinite(node.ctime) ? node.ctime : mtime;
    if (node.type === 'file') {
      if (typeof node.content !== 'string') return null;
      return { type: 'file', name: name, content: node.content, mtime: mtime, ctime: ctime };
    }
    if (node.type === 'dir') {
      if (!node.children || typeof node.children !== 'object' || Array.isArray(node.children)) {
        return null;
      }
      var dir = { type: 'dir', name: name, children: {}, mtime: mtime, ctime: ctime };
      for (var childName in node.children) {
        if (!Object.prototype.hasOwnProperty.call(node.children, childName)) continue;
        if (!childName || childName.indexOf('/') !== -1) continue;
        var child = sanitizeNode(node.children[childName], childName, depth + 1, budget);
        if (child) dir.children[childName] = child;
      }
      return dir;
    }
    return null;
  }

  function loadPersisted() {
    if (!storageAvailable()) return null;
    var raw;
    try {
      raw = localStorage.getItem(PERSIST_KEY);
    } catch (err) {
      return null;
    }
    if (!raw) return null;
    var parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err2) {
      return null;
    }
    var clean = sanitizeNode(parsed, '', 0, { count: 0 });
    if (!clean || clean.type !== 'dir') return null;
    if (!lookupIn(clean, HOME)) return null;
    return clean;
  }

  function lookupIn(tree, absPath) {
    var parts = absPath.split('/').filter(function (p) { return p !== ''; });
    var node = tree;
    for (var i = 0; i < parts.length; i++) {
      if (!node || node.type !== 'dir') return null;
      node = node.children[parts[i]] || null;
    }
    return node;
  }

  /* ---------------- change notification ---------------- */

  function emitChange(op, path, extra) {
    var event = { op: op, path: path };
    if (extra) {
      for (var key in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, key)) event[key] = extra[key];
      }
    }
    var snapshot = watchers.slice();
    for (var i = 0; i < snapshot.length; i++) {
      try {
        snapshot[i](event);
      } catch (err) {
        if (typeof console !== 'undefined' && console.error) {
          console.error('[KOS.fs] watcher 錯誤:', err);
        }
      }
    }
    if (KOS.bus && typeof KOS.bus.emit === 'function') {
      try {
        KOS.bus.emit('fs:change', event);
      } catch (err2) {
        /* bus 已做錯誤隔離，這裡僅作最後防線 */
      }
    }
  }

  function mutated(op, path, extra) {
    scheduleSave();
    emitChange(op, path, extra);
  }

  /* ---------------- seed content ---------------- */

  function welcomeText() {
    return [
      '歡迎使用 WhiskyBoss OS！',
      '====================',
      '',
      '這是第 1001 個網站，一個完全在瀏覽器裡運作的作業系統。',
      '所有檔案都存在你的瀏覽器裡（localStorage），不會上傳到任何伺服器。',
      '',
      '快速開始',
      '--------',
      '1. 點兩下桌面圖示，或按工作列左下角的開始按鈕開啟應用程式。',
      '2. 到「檔案總管」逛逛你的家目錄 /home/user。',
      '3. 開啟 Programs/hello.kv，按執行看看 WhiskyBoss Lang 程式語言。',
      '4. 開啟 Sheets/預算範例.sheet，改改數字，公式會自動重算。',
      '5. 開啟 Cities/示範城市.city，蓋一座屬於你的城市。',
      '6. 打開「終端機」，輸入 help 看看有哪些指令。',
      '',
      '小提示',
      '------',
      '- 視窗可以拖曳、縮放、最大化；拖到螢幕左右邊緣會自動貼齊半邊。',
      '- 按 Super（Windows）鍵開關開始選單，Alt+Tab 切換視窗。',
      '- 在終端機輸入 kv run ~/Programs/fib.kv 可以直接執行程式。',
      '- 想重新開始？到「設定」裡可以恢復原廠設定。',
      '',
      '詳細說明請看同資料夾的「使用手冊.txt」。祝玩得開心！',
      ''
    ].join('\n');
  }

  function manualText() {
    return [
      'WhiskyBoss OS 使用手冊',
      '===================',
      '版本 1.0.0（第 1001 個網站）',
      '',
      '一、桌面與視窗',
      '--------------',
      '- 點兩下桌面圖示開啟應用程式；手機上點一下即可。',
      '- 視窗標題列可拖曳移動，邊緣與角落可縮放（最小 320x220）。',
      '- 點兩下標題列切換最大化；拖到螢幕左/右邊緣貼齊半邊畫面。',
      '- 工作列顯示執行中的視窗，點一下切換或最小化。',
      '- 右上角鈴鐺是通知中心；時鐘格式可在設定裡改 12/24 小時制。',
      '',
      '二、內建應用程式',
      '----------------',
      '- 終端機：指令列介面，支援管線 |、重新導向 > >>、分號串接。',
      '- 檔案總管：瀏覽虛擬檔案系統，新增/改名/刪除/複製貼上/搜尋。',
      '- 文字編輯器：開啟與儲存 .txt、尋找取代、行號、字型大小。',
      '- WhiskyBoss Lang IDE：寫 .kv 程式，語法上色、自動完成、',
      '  執行主控台、位元組碼反組譯、斷點除錯器。',
      '- WhiskyBoss Sheet：試算表，100+ 函式、圖表、CSV 匯入匯出。',
      '- WhiskyBoss City：城市模擬，區域規劃、電力/水源、預算、災害（示意）。',
      '- 小畫家：筆刷、圖形、填滿、復原，可匯出 PNG。',
      '- 小算盤：標準與科學模式，附歷史紙帶。',
      '- 音樂播放器：WebAudio 合成晶片音樂與視覺化。',
      '- 踩地雷：三種難度、插旗、最佳時間紀錄。',
      '- 系統監視器：視窗/檔案系統統計與程序清單（部分指標為示意）。',
      '- 設定：桌布、主題色、使用者名稱、時鐘、恢復原廠設定。',
      '- 關於：版本、網站編號、免責聲明。',
      '',
      '三、檔案系統',
      '------------',
      '家目錄是 /home/user，底下有 Documents、Programs、Sheets、',
      'Cities、Pictures、Music。/system 放系統檔案。',
      '檔案關聯：.kv 用 IDE 開、.sheet 用試算表開、.city 用城市開、',
      '.txt/.md/.json/.png 用文字編輯器開。',
      '所有變更即時存進瀏覽器 localStorage，重新整理不會遺失。',
      '',
      '四、終端機指令（輸入 help 看完整清單）',
      '--------------------------------------',
      '檔案：ls cd pwd cat echo mkdir touch rm cp mv tree find grep',
      '      wc head tail du df open',
      '系統：date whoami hostname uname clear history env export',
      '      apps ps kill neofetch cal exit',
      '趣味：cowsay fortune sudo chmod（玩笑指令）',
      '程式：kv run <檔案.kv>、kv repl、kv version、kv help',
      '資訊：sheet、city（顯示格式說明）',
      '技巧：Tab 自動完成指令與路徑，上下鍵翻歷史，$HOME 等變數可用。',
      '範例：ls ~/Programs | grep kv',
      '      echo 你好 > ~/Documents/筆記.txt',
      '      kv run ~/Programs/sort.kv',
      '',
      '五、WhiskyBoss Lang 快速入門',
      '-------------------------',
      'let name = "世界";',
      'fn fib(n) { if (n < 2) { return n; } return fib(n-1) + fib(n-2); }',
      'print("你好，" + name);',
      '支援數字、字串插值、陣列、map、閉包、類別與繼承、',
      'try/catch、for-of 等。範例程式在 ~/Programs。',
      '程式也能用 read_file / write_file 讀寫虛擬檔案系統。',
      '',
      '六、鍵盤快捷鍵',
      '--------------',
      '- Super 鍵：開關開始選單',
      '- Alt+Tab：切換視窗',
      '- 終端機 Tab：自動完成；上下鍵：歷史指令',
      '- 試算表方向鍵/Enter/Tab：移動儲存格',
      '',
      '七、疑難排解',
      '------------',
      '- 資料不見了？localStorage 可能被瀏覽器清除；重要檔案請自行備份。',
      '- 想全部重來：設定 → 恢復原廠設定（檔案與設定都會重置）。',
      '- 本系統為非營利教育用途的模擬示意，不取代真實作業系統。',
      ''
    ].join('\n');
  }

  function helloProgram() {
    return [
      '// hello.kv — 你的第一個 WhiskyBoss Lang 程式',
      'let name = "WhiskyBoss";',
      'let year = 2026;',
      '',
      'print("你好，${name}！");',
      'print("歡迎來到 WhiskyBoss OS，現在是 ${year} 年。");',
      '',
      'let langs = ["WhiskyBoss Lang", "試算表公式", "城市模擬"];',
      'for (let lang of langs) {',
      '  print("內建好玩的東西：" + lang);',
      '}',
      '',
      'fn greet(who, times) {',
      '  for (let i = 0; i < times; i += 1) {',
      '    print("嗨，" + who + "！（第 " + str(i + 1) + " 次）");',
      '  }',
      '}',
      '',
      'greet("世界", 3);',
      ''
    ].join('\n');
  }

  function fibProgram() {
    return [
      '// fib.kv — 遞迴與迴圈計算費氏數列',
      'fn fib(n) {',
      '  if (n < 2) { return n; }',
      '  return fib(n - 1) + fib(n - 2);',
      '}',
      '',
      'print("遞迴版 fib(0..15)：");',
      'for (let i = 0; i <= 15; i += 1) {',
      '  print("fib(" + str(i) + ") = " + str(fib(i)));',
      '}',
      '',
      '// 迴圈版：快得多',
      'fn fibFast(n) {',
      '  let a = 0;',
      '  let b = 1;',
      '  for (let i = 0; i < n; i += 1) {',
      '    let next = a + b;',
      '    a = b;',
      '    b = next;',
      '  }',
      '  return a;',
      '}',
      '',
      'print("迴圈版 fib(50) = " + str(fibFast(50)));',
      ''
    ].join('\n');
  }

  function sortProgram() {
    return [
      '// sort.kv — 氣泡排序',
      'fn bubbleSort(xs) {',
      '  let n = len(xs);',
      '  for (let i = 0; i < n; i += 1) {',
      '    let swapped = false;',
      '    for (let j = 0; j < n - 1 - i; j += 1) {',
      '      if (xs[j] > xs[j + 1]) {',
      '        let tmp = xs[j];',
      '        xs[j] = xs[j + 1];',
      '        xs[j + 1] = tmp;',
      '        swapped = true;',
      '      }',
      '    }',
      '    if (!swapped) { break; }',
      '  }',
      '  return xs;',
      '}',
      '',
      'fn show(label, xs) {',
      '  let line = label;',
      '  for (let x of xs) {',
      '    line += str(x) + " ";',
      '  }',
      '  print(line);',
      '}',
      '',
      'let numbers = [42, 7, 19, 73, 3, 58, 26, 91, 14, 65];',
      'show("排序前：", numbers);',
      'bubbleSort(numbers);',
      'show("排序後：", numbers);',
      ''
    ].join('\n');
  }

  function classProgram() {
    return [
      '// class.kv — 類別、方法與繼承',
      'class Point {',
      '  init(x, y) {',
      '    this.x = x;',
      '    this.y = y;',
      '  }',
      '  dist() {',
      '    return sqrt(this.x * this.x + this.y * this.y);',
      '  }',
      '  describe() {',
      '    return "點 (" + str(this.x) + ", " + str(this.y) + ")";',
      '  }',
      '}',
      '',
      '// 繼承 Point：沿用 init 與 dist，再加上自己的方法',
      'class NamedPoint extends Point {',
      '  label() {',
      '    return this.describe() + "，離原點 " + str(this.dist()) + " 單位";',
      '  }',
      '}',
      '',
      'let p = new Point(3, 4);',
      'print(p.describe());',
      'print("距離 = " + str(p.dist()));',
      '',
      'let home = new NamedPoint(6, 8);',
      'print(home.label());',
      ''
    ].join('\n');
  }

  function sheetSeed() {
    var workbook = {
      app: 'kavalan-sheet',
      version: 1,
      sheets: [
        {
          name: '預算',
          cells: {
            A1: { raw: '項目', fmt: { bold: true } },
            B1: { raw: '金額', fmt: { bold: true } },
            C1: { raw: '備註', fmt: { bold: true } },
            A2: { raw: '薪資' },
            B2: { raw: '60000', fmt: { numFmt: '#,##0' } },
            C2: { raw: '每月固定收入' },
            A3: { raw: '房租' },
            B3: { raw: '15000', fmt: { numFmt: '#,##0' } },
            C3: { raw: '含管理費' },
            A4: { raw: '餐飲' },
            B4: { raw: '12000', fmt: { numFmt: '#,##0' } },
            A5: { raw: '交通' },
            B5: { raw: '3000', fmt: { numFmt: '#,##0' } },
            A6: { raw: '娛樂' },
            B6: { raw: '5000', fmt: { numFmt: '#,##0' } },
            A7: { raw: '支出合計', fmt: { bold: true } },
            B7: { raw: '=SUM(B3:B6)', fmt: { bold: true, numFmt: '#,##0' } },
            A8: { raw: '結餘', fmt: { bold: true } },
            B8: { raw: '=B2-B7', fmt: { bold: true, numFmt: '#,##0' } },
            C8: { raw: '可以存起來或投資' },
            A9: { raw: '儲蓄率' },
            B9: { raw: '=IF(B2=0,0,B8/B2)', fmt: { numFmt: '0.0%' } },
            A10: { raw: '平均每日支出' },
            B10: { raw: '=ROUND(B7/30,0)', fmt: { numFmt: '#,##0' } }
          },
          colWidths: { A: 140, B: 100, C: 180 },
          charts: []
        },
        {
          name: '說明',
          cells: {
            A1: { raw: '這是 WhiskyBoss Sheet 範例：改 B2:B6 的數字，合計與結餘會自動重算。' },
            A2: { raw: '公式範例：=SUM(B3:B6)、=B2-B7、=IF(B2=0,0,B8/B2)' },
            A3: { raw: '本範例僅供教育示意，不構成投資或理財建議。' }
          },
          colWidths: { A: 520 },
          charts: []
        }
      ]
    };
    return JSON.stringify(workbook, null, 2) + '\n';
  }

  function citySeed() {
    // WhiskyBoss City 存檔格式 v1：tiles 每格為
    // [kindCode, level, pop, jobs, variant, burning]
    // kindCode: 0 草地 1 水域 2 森林 3 道路 4 住宅 5 商業 6 工業
    //           7 煤電 8 風電 9 太陽能 10 抽水站 11 警局 12 消防
    //           13 醫院 14 學校 15 公園 16 瓦礫
    var w = 64;
    var h = 64;
    var tiles = [];
    var x;
    var y;
    var i;
    for (i = 0; i < w * h; i++) tiles.push([0, 0, 0, 0, i % 8, 0]);

    function setTile(tx, ty, code, level, pop, jobs) {
      if (tx < 0 || ty < 0 || tx >= w || ty >= h) return;
      tiles[ty * w + tx] = [code, level || 0, pop || 0, jobs || 0,
        (tx * 7 + ty * 13) % 8, 0];
    }
    function kindAt(tx, ty) { return tiles[ty * w + tx][0]; }

    // 河流：左側蜿蜒而下
    for (y = 0; y < h; y++) {
      var riverX = 8 + Math.round(Math.sin(y / 7) * 2);
      setTile(riverX, y, 1);
      setTile(riverX + 1, y, 1);
    }
    // 森林：確定性偽隨機散布，避開中央開發區與河道
    var seed = 1001;
    function rand() {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    }
    for (var f = 0; f < 420; f++) {
      x = Math.floor(rand() * w);
      y = Math.floor(rand() * h);
      var nearCenter = x >= 15 && x <= 48 && y >= 15 && y <= 48;
      if (!nearCenter && kindAt(x, y) === 0) setTile(x, y, 2);
    }
    // 開發區 24x24（原點 20,20）：道路邊框 + 十字
    var ox = 20;
    var oy = 20;
    for (x = ox; x < ox + 24; x++) {
      setTile(x, oy, 3); setTile(x, oy + 23, 3);
      setTile(x, oy + 11, 3); setTile(x, oy + 12, 3);
    }
    for (y = oy; y < oy + 24; y++) {
      setTile(ox, y, 3); setTile(ox + 23, y, 3);
      setTile(ox + 11, y, 3); setTile(ox + 12, y, 3);
    }
    // 公共設施（先放，避免被分區覆蓋）
    setTile(ox + 2, oy + 2, 7);    // 煤電廠
    setTile(ox + 3, oy + 2, 10);   // 抽水站
    setTile(ox + 14, oy + 2, 11);  // 警局
    setTile(ox + 15, oy + 2, 12);  // 消防局
    setTile(ox + 2, oy + 14, 13);  // 醫院
    setTile(ox + 3, oy + 14, 14);  // 學校
    setTile(ox + 14, oy + 14, 15); // 公園
    setTile(ox + 15, oy + 14, 15);
    setTile(ox + 20, oy + 2, 8);   // 風力發電
    setTile(ox + 20, oy + 20, 9);  // 太陽能
    // 四個象限分區（已發展，帶人口/工作）
    function zone(x0, y0, x1, y1, code) {
      for (var zy = y0; zy <= y1; zy++) {
        for (var zx = x0; zx <= x1; zx++) {
          if (kindAt(zx, zy) !== 0) continue;
          var lvl = ((zx + zy) % 3 === 0) ? 2 : 1;
          if (code === 4) setTile(zx, zy, code, lvl, lvl * 9, 0);
          else setTile(zx, zy, code, lvl, 0, lvl * 6);
        }
      }
    }
    zone(ox + 1, oy + 1, ox + 10, oy + 10, 4);   // 住宅（西北）
    zone(ox + 13, oy + 1, ox + 22, oy + 10, 4);  // 住宅（東北）
    zone(ox + 1, oy + 13, ox + 10, oy + 22, 5);  // 商業（西南）
    zone(ox + 13, oy + 13, ox + 22, oy + 22, 6); // 工業（東南）

    var city = {
      app: 'kavalan-city',
      version: 1,
      name: '示範城市',
      w: w,
      h: h,
      seed: 1001,
      rngState: 1878256672,
      funds: 19231,
      month: 36,
      taxRate: 0.09,
      funding: { police: 1, fire: 1, health: 1, education: 1, transport: 1 },
      loans: [],
      tiles: tiles,
      history: {
        month: [12, 18, 24, 30, 36],
        population: [320, 540, 760, 910, 1000],
        funds: [8400, 11200, 14100, 16800, 19231],
        jobs: [90, 180, 260, 340, 420],
        demandR: [40, 30, 20, 12, 8],
        demandC: [25, 20, 15, 10, 6],
        demandI: [30, 22, 16, 10, 5]
      }
    };
    return JSON.stringify(city) + '\n';
  }

  function aboutText() {
    return [
      'WhiskyBoss OS',
      '==========',
      '版本：1.0.0',
      '網站編號：第 1001 個網站',
      '',
      '一個在瀏覽器裡運作的作業系統，內含自製程式語言與 IDE、',
      '試算表、城市模擬與多個小應用程式，共用同一個虛擬檔案系統。',
      '',
      '免責聲明：本網站為非營利、教育與資訊用途。所有模擬模型',
      '（城市、系統監視等）皆為示意，不代表真實數據或專業建議；',
      '試算表範例不構成投資或理財建議。',
      '',
      '未滿十八歲禁止飲酒。',
      ''
    ].join('\n');
  }

  function seedTree() {
    var documents = makeDir('Documents', {});
    documents.children['歡迎使用.txt'] = makeFile('歡迎使用.txt', welcomeText());
    documents.children['使用手冊.txt'] = makeFile('使用手冊.txt', manualText());

    var programs = makeDir('Programs', {});
    programs.children['hello.kv'] = makeFile('hello.kv', helloProgram());
    programs.children['fib.kv'] = makeFile('fib.kv', fibProgram());
    programs.children['sort.kv'] = makeFile('sort.kv', sortProgram());
    programs.children['class.kv'] = makeFile('class.kv', classProgram());

    var sheets = makeDir('Sheets', {});
    sheets.children['預算範例.sheet'] = makeFile('預算範例.sheet', sheetSeed());

    var cities = makeDir('Cities', {});
    cities.children['示範城市.city'] = makeFile('示範城市.city', citySeed());

    var user = makeDir('user', {});
    user.children['Documents'] = documents;
    user.children['Programs'] = programs;
    user.children['Sheets'] = sheets;
    user.children['Cities'] = cities;
    user.children['Pictures'] = makeDir('Pictures', {});
    user.children['Music'] = makeDir('Music', {});

    var home = makeDir('home', {});
    home.children['user'] = user;

    var system = makeDir('system', {});
    system.children['about.txt'] = makeFile('about.txt', aboutText());

    var tree = makeDir('', {});
    tree.children['home'] = home;
    tree.children['system'] = system;
    return tree;
  }

  /* ---------------- lifecycle ---------------- */

  function ensureInit() {
    if (!initialized) KOS.fs.init();
  }

  /* ---------------- public API ---------------- */

  KOS.fs = {
    HOME: HOME,

    init: function () {
      if (initialized) return false;
      root = loadPersisted() || seedTree();
      initialized = true;
      return true;
    },

    reset: function () {
      root = seedTree();
      initialized = true;
      saveNow();
      emitChange('reset', '/');
      return true;
    },

    flush: function () {
      ensureInit();
      return saveNow();
    },

    resolve: resolve,
    basename: function (path) { return basename(resolve(path)); },
    dirname: function (path) { return dirname(resolve(path)); },
    extname: function (path) { return extname(resolve(path)); },

    exists: function (path) {
      ensureInit();
      return lookup(resolve(path)) !== null;
    },

    stat: function (path) {
      ensureInit();
      var abs = resolve(path);
      var node = lookup(abs);
      if (!node) return null;
      return statOf(node, abs);
    },

    list: function (path) {
      ensureInit();
      var abs = resolve(path === undefined ? HOME : path);
      var node = lookup(abs);
      if (!node) throw enoent(abs);
      if (node.type !== 'dir') throw enotdir(abs);
      var entries = [];
      for (var name in node.children) {
        if (!Object.prototype.hasOwnProperty.call(node.children, name)) continue;
        var child = node.children[name];
        entries.push({
          name: child.name,
          type: child.type,
          size: subtreeBytes(child),
          mtime: child.mtime,
          ctime: child.ctime,
          path: abs === '/' ? '/' + child.name : abs + '/' + child.name
        });
      }
      entries.sort(function (a, b) {
        if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
        if (a.name < b.name) return -1;
        if (a.name > b.name) return 1;
        return 0;
      });
      return entries;
    },

    read: function (path) {
      ensureInit();
      var abs = resolve(path);
      var node = requireNode(abs);
      if (node.type === 'dir') throw eisdir(abs);
      return node.content || '';
    },

    write: function (path, content) {
      ensureInit();
      var abs = resolve(path);
      if (abs === '/') throw eisdir(abs);
      var existing = lookup(abs);
      if (existing && existing.type === 'dir') throw eisdir(abs);
      var text = content === undefined || content === null ? '' : String(content);
      if (existing) {
        existing.content = text;
        existing.mtime = Date.now();
        mutated('write', abs);
        return statOf(existing, abs);
      }
      var info = requireParent(abs);
      var file = makeFile(info.name, text);
      info.parent.children[info.name] = file;
      info.parent.mtime = Date.now();
      mutated('write', abs);
      return statOf(file, abs);
    },

    mkdir: function (path, parents) {
      ensureInit();
      var abs = resolve(path);
      if (abs === '/') throw eexist(abs);
      var existing = lookup(abs);
      if (existing) throw eexist(abs);
      if (!parents) {
        var info = requireParent(abs);
        var dir = makeDir(info.name, {});
        info.parent.children[info.name] = dir;
        info.parent.mtime = Date.now();
        mutated('mkdir', abs);
        return statOf(dir, abs);
      }
      var parts = abs.split('/').filter(function (p) { return p !== ''; });
      var node = root;
      var current = '';
      for (var i = 0; i < parts.length; i++) {
        current += '/' + parts[i];
        var child = node.children[parts[i]];
        if (!child) {
          child = makeDir(parts[i], {});
          node.children[parts[i]] = child;
          node.mtime = Date.now();
        } else if (child.type !== 'dir') {
          throw enotdir(current);
        }
        node = child;
      }
      mutated('mkdir', abs);
      return statOf(node, abs);
    },

    rm: function (path, recursive) {
      ensureInit();
      var abs = resolve(path);
      if (abs === '/') throw einval('拒絕刪除根目錄 /');
      var node = requireNode(abs);
      if (node.type === 'dir' && !recursive) {
        var count = 0;
        for (var name in node.children) {
          if (Object.prototype.hasOwnProperty.call(node.children, name)) count++;
        }
        if (count > 0) {
          throw fsError('ENOTEMPTY', '目錄不是空的（需要 recursive 才能刪除）：' + abs);
        }
      }
      var info = lookupParent(abs);
      delete info.parent.children[info.name];
      info.parent.mtime = Date.now();
      mutated('rm', abs);
      return true;
    },

    mv: function (src, dst) {
      ensureInit();
      var absSrc = resolve(src);
      var absDst = resolve(dst);
      if (absSrc === '/') throw einval('拒絕移動根目錄 /');
      var node = requireNode(absSrc);
      var dstNode = lookup(absDst);
      if (dstNode && dstNode.type === 'dir') {
        absDst = (absDst === '/' ? '' : absDst) + '/' + basename(absSrc);
        dstNode = lookup(absDst);
      }
      if (absDst === absSrc) throw einval('來源與目標相同：' + absSrc);
      if (node.type === 'dir' && absDst.indexOf(absSrc + '/') === 0) {
        throw einval('不能把目錄移動到自己的子目錄裡');
      }
      if (dstNode && node.type === 'dir' && dstNode.type === 'file') {
        throw einval('不能用目錄覆寫檔案：' + absDst);
      }
      var dstInfo = requireParent(absDst);
      var srcInfo = lookupParent(absSrc);
      delete srcInfo.parent.children[srcInfo.name];
      srcInfo.parent.mtime = Date.now();
      node.name = dstInfo.name;
      node.mtime = Date.now();
      dstInfo.parent.children[dstInfo.name] = node;
      dstInfo.parent.mtime = Date.now();
      mutated('mv', absDst, { from: absSrc });
      return statOf(node, absDst);
    },

    cp: function (src, dst) {
      ensureInit();
      var absSrc = resolve(src);
      var absDst = resolve(dst);
      if (absSrc === '/') throw einval('拒絕複製根目錄 /');
      var node = requireNode(absSrc);
      var dstNode = lookup(absDst);
      if (dstNode && dstNode.type === 'dir') {
        absDst = (absDst === '/' ? '' : absDst) + '/' + basename(absSrc);
        dstNode = lookup(absDst);
      }
      if (absDst === absSrc) throw einval('來源與目標相同：' + absSrc);
      if (node.type === 'dir' && absDst.indexOf(absSrc + '/') === 0) {
        throw einval('不能把目錄複製到自己的子目錄裡');
      }
      if (dstNode && node.type === 'dir' && dstNode.type === 'file') {
        throw einval('不能用目錄覆寫檔案：' + absDst);
      }
      var dstInfo = requireParent(absDst);
      var copy = cloneNode(node, dstInfo.name);
      dstInfo.parent.children[dstInfo.name] = copy;
      dstInfo.parent.mtime = Date.now();
      mutated('cp', absDst, { from: absSrc });
      return statOf(copy, absDst);
    },

    touch: function (path) {
      ensureInit();
      var abs = resolve(path);
      var node = lookup(abs);
      if (node) {
        node.mtime = Date.now();
        mutated('touch', abs);
        return statOf(node, abs);
      }
      if (abs === '/') throw eisdir(abs);
      var info = requireParent(abs);
      var file = makeFile(info.name, '');
      info.parent.children[info.name] = file;
      info.parent.mtime = Date.now();
      mutated('touch', abs);
      return statOf(file, abs);
    },

    du: function (path) {
      ensureInit();
      var abs = resolve(path === undefined ? HOME : path);
      var node = requireNode(abs);
      return subtreeBytes(node);
    },

    watch: function (fn) {
      if (typeof fn !== 'function') {
        throw einval('watch 需要一個函式');
      }
      watchers.push(fn);
      return function () {
        var idx = watchers.indexOf(fn);
        if (idx !== -1) watchers.splice(idx, 1);
      };
    }
  };
})();
