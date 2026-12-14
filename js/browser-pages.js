/* WhiskyBoss Everything — browser-pages.js
 * 「WhiskyBoss Web」虛構語料庫：迷你瀏覽器引擎的示範網站群。
 *
 * 設計目標：
 *  - 純 script、無模組、無外部相依，ES2019，可在 Node vm 中 headless 載入。
 *  - 所有頁面只用引擎支援的子集：block/inline/flex/table 版面、常用 CSS、
 *    DOM getElementById/querySelector、addEventListener、textContent/
 *    innerHTML、style、setTimeout、localStorage、Math/JSON/Date。
 *    不用 grid、transform、canvas；fetch 只打 kavalan:// 語料庫。
 *  - 內容為 zh-TW 虛構示意資料：新聞、維基、商品、天氣、信件皆為示意，
 *    非真實資訊，不構成醫療／財務／投資建議。提及酒類時附法定警語。
 *  - 資料表（新聞／維基／商品／論壇／信件／文件支援表）與產生器分離：
 *    新增一篇文章或商品只需加一筆資料，列表、搜尋索引、相關推薦、
 *    sitemap、首頁區塊都會自動跟上。
 *
 * 對外 API（B.pages，其中 B = KOS.browser）：
 *  PAGES        canonical URL -> {title, favicon, html} 或
 *               generator(params, query) -> {title, favicon, html}
 *  ROUTES       動態路由表（pattern 如 kavalan://wiki/article/:slug）
 *  resolve(url) -> {status, title, favicon, html, redirect, contentType}
 *               處理尾斜線正規化、query 解析、動態路由、別名轉址、
 *               未知路徑回傳樣式化 404（status 404）。
 *               view-source: 由瀏覽器 runtime 處理，不在此。
 *  list()       -> [{url, title, favicon, category}] 主要頁面（書籤／捷徑）
 *  searchIndex()-> [{url, title, keywords, text, category}] 可搜尋索引
 *  search(q, opts) -> 排名結果 [{url,title,favicon,category,score,snippet}]
 *  normalizeUrl(url) / parseQuery(qs) / data（原始資料表，供 devtools 用）
 */
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  var B = KOS.browser = KOS.browser || {};

  /* ================================================================
   * 一、基礎工具：跳脫、格式化、雜湊、亂數、文字處理
   * ================================================================ */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escAttr(s) { return esc(s); }

  // 把數字加上千分位逗號（不依賴 toLocaleString 的 locale 行為）。
  function fmtNum(n) {
    var neg = n < 0;
    var s = String(Math.abs(Math.round(n)));
    var out = '';
    while (s.length > 3) {
      out = ',' + s.slice(-3) + out;
      s = s.slice(0, -3);
    }
    return (neg ? '-' : '') + s + out;
  }

  function fmtMoney(n) { return 'NT$ ' + fmtNum(n); }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  // '2026-12-15' -> '2026 年 12 月 15 日'
  function fmtDate(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    if (!m) return String(iso || '');
    return m[1] + ' 年 ' + Number(m[2]) + ' 月 ' + Number(m[3]) + ' 日';
  }

  function fmtDateTime(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(iso || ''));
    if (!m) return fmtDate(iso);
    return fmtDate(iso) + ' ' + m[4] + ':' + m[5];
  }

  var WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
  function weekdayOf(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    if (!m) return '';
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return '星期' + WEEKDAYS[d.getUTCDay()];
  }

  // 相對時間（以語料庫的「現在」為基準，見 CORPUS_NOW）。
  function relTime(iso, nowIso) {
    var a = Date.parse(String(iso).replace(' ', 'T'));
    var b = Date.parse(String(nowIso).replace(' ', 'T'));
    if (isNaN(a) || isNaN(b)) return fmtDate(iso);
    var diffMin = Math.round((b - a) / 60000);
    if (diffMin < 1) return '剛剛';
    if (diffMin < 60) return diffMin + ' 分鐘前';
    if (diffMin < 60 * 24) return Math.floor(diffMin / 60) + ' 小時前';
    if (diffMin < 60 * 24 * 30) return Math.floor(diffMin / 1440) + ' 天前';
    return fmtDate(iso);
  }

  // FNV-1a 雜湊：天氣等示意資料的 deterministic 種子來源。
  function hashStr(s) {
    var h = 0x811c9dc5;
    s = String(s);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  // mulberry32：小而快的 seeded PRNG，同種子永遠同序列。
  function rng(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function seededPick(seedText, arr) {
    return arr[hashStr(seedText) % arr.length];
  }

  function clamp(n, lo, hi) { return n < lo ? lo : (n > hi ? hi : n); }

  function stripTags(html) {
    return String(html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function truncate(s, max) {
    s = String(s || '');
    if (s.length <= max) return s;
    return s.slice(0, max - 1).trim() + '…';
  }

  // 在已跳脫的文字中把查詢詞包上 <mark>（先跳脫再標記，避免注入）。
  function highlight(text, terms) {
    var out = esc(text);
    var sorted = terms.slice().sort(function (a, b) { return b.length - a.length; });
    for (var i = 0; i < sorted.length; i++) {
      var t = sorted[i];
      if (!t || t.length < 1) continue;
      var safe = esc(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(safe, 'gi'), function (m) {
        return '<mark>' + m + '</mark>';
      });
    }
    return out;
  }

  // Levenshtein 距離：404 頁「你是不是想找…」與搜尋模糊比對用。
  function editDistance(a, b) {
    a = String(a); b = String(b);
    var m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= n; j++) prev[j] = j;
    for (i = 1; i <= m; i++) {
      cur[0] = i;
      for (j = 1; j <= n; j++) {
        var cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      var tmp = prev; prev = cur; cur = tmp;
    }
    return prev[n];
  }

  function slugify(s) {
    return String(s || '').trim().toLowerCase()
      .replace(/[\s_]+/g, '-')
      .replace(/[^a-z0-9\u4e00-\u9fff-]/g, '')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
  }

  function stars(rating) {
    var full = Math.round(clamp(rating, 0, 5));
    var s = '';
    for (var i = 0; i < 5; i++) s += i < full ? '★' : '☆';
    return s;
  }

  function uniq(arr) {
    var seen = {}, out = [];
    for (var i = 0; i < arr.length; i++) {
      if (!seen[arr[i]]) { seen[arr[i]] = 1; out.push(arr[i]); }
    }
    return out;
  }

  function groupBy(arr, keyFn) {
    var map = {}, order = [];
    for (var i = 0; i < arr.length; i++) {
      var k = keyFn(arr[i]);
      if (!map[k]) { map[k] = []; order.push(k); }
      map[k].push(arr[i]);
    }
    return { map: map, order: order };
  }

  function sumBy(arr, fn) {
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += fn(arr[i]);
    return s;
  }

  /* ================================================================
   * 二、URL 處理：query 解析、正規化、別名
   * ================================================================ */

  function safeDecode(s) {
    try { return decodeURIComponent(String(s).replace(/\+/g, ' ')); }
    catch (e) { return String(s); }
  }

  // 'a=1&b=2&b=3&flag' -> {a:'1', b:['2','3'], flag:''}
  function parseQuery(qs) {
    var out = {};
    if (!qs) return out;
    var parts = String(qs).replace(/^\?/, '').split('&');
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      var eq = parts[i].indexOf('=');
      var k = safeDecode(eq < 0 ? parts[i] : parts[i].slice(0, eq));
      var v = safeDecode(eq < 0 ? '' : parts[i].slice(eq + 1));
      if (Object.prototype.hasOwnProperty.call(out, k)) {
        if (Array.isArray(out[k])) out[k].push(v);
        else out[k] = [out[k], v];
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  function buildQuery(obj) {
    var parts = [];
    for (var k in obj) {
      if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
      var v = obj[k];
      if (v == null || v === '') continue;
      if (Array.isArray(v)) {
        for (var i = 0; i < v.length; i++) {
          parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(v[i]));
        }
      } else {
        parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
      }
    }
    return parts.length ? '?' + parts.join('&') : '';
  }

  // 主機別名：www. 前綴、舊網域、http(s) scheme 都收斂到 kavalan://
  var HOST_ALIASES = {
    'www.kavalan': '', 'kavalan': '', 'www.kavalan.tw': '',
    'kavalan.tw': '', 'www.kavalan-web': '', 'kavalan-web': ''
  };

  // 路徑別名（舊書籤相容）：左邊是舊路徑，右邊是 canonical。
  var PATH_ALIASES = {
    '': 'home',
    'index': 'home',
    'index.html': 'home',
    'portal': 'home',
    'start': 'home',
    'news/index': 'news',
    'wiki/index': 'wiki',
    'shop/index': 'shop',
    'store': 'shop',
    'mall': 'shop',
    'bbs': 'forum',
    'board': 'forum',
    'mail/index': 'mail',
    'inbox': 'mail',
    'game': 'games',
    'weather/index': 'weather',
    'doc': 'docs',
    'documentation': 'docs',
    'manual': 'docs',
    'faq': 'help',
    'support': 'help',
    'cart': 'shop/cart',
    'checkout': 'shop/cart',
    'sitemap.xml': 'sitemap',
    'robots.txt': 'assets/robots.txt'
  };

  /*
   * normalizeUrl(raw) -> {url, path, query, hash, redirected}
   * 接受的形式：
   *   kavalan://news/article/3?x=1#top
   *   http://kavalan/news/   https://www.kavalan.tw/wiki
   *   kavalan://www.kavalan/shop
   *   news/article/3（相對路徑，補上 kavalan://）
   *   /news（根相對）
   * 正規化：scheme/host 小寫、去尾斜線（根除外）、解碼路徑段、
   * 套用 PATH_ALIASES。redirected 表示輸入與 canonical 不同
   * （僅 scheme/host/別名層級；尾斜線差異不算轉址，直接服務）。
   */
  function normalizeUrl(raw) {
    var input = String(raw == null ? '' : raw).trim();
    var redirected = false;
    var hash = '';
    var hi = input.indexOf('#');
    if (hi >= 0) { hash = input.slice(hi + 1); input = input.slice(0, hi); }
    var query = {};
    var qi = input.indexOf('?');
    var queryString = '';
    if (qi >= 0) {
      queryString = input.slice(qi + 1);
      query = parseQuery(queryString);
      input = input.slice(0, qi);
    }
    var path = input;
    var schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.*)$/.exec(input);
    if (schemeMatch) {
      var scheme = schemeMatch[1].toLowerCase();
      var rest = schemeMatch[2];
      var slash = rest.indexOf('/');
      var host = (slash < 0 ? rest : rest.slice(0, slash)).toLowerCase();
      var restPath = slash < 0 ? '' : rest.slice(slash + 1);
      if (scheme === 'kavalan') {
        // kavalan://news/article/3 — host 段就是第一個路徑段，
        // 除非它是 www.kavalan 這類主機別名。
        if (Object.prototype.hasOwnProperty.call(HOST_ALIASES, host)) {
          path = restPath;
          redirected = true;
        } else {
          path = host + (restPath ? '/' + restPath : '');
        }
      } else if (scheme === 'http' || scheme === 'https') {
        if (Object.prototype.hasOwnProperty.call(HOST_ALIASES, host)) {
          path = restPath;
          redirected = true;
        } else {
          // 外部主機：把 host 當第一段，之後多半 404，但保持可預測。
          path = host + (restPath ? '/' + restPath : '');
          redirected = true;
        }
      } else {
        path = host + (restPath ? '/' + restPath : '');
        redirected = true;
      }
    } else {
      path = input.replace(/^\//, '');
      if (input && input.charAt(0) === '/') redirected = false;
    }
    // 解碼每一段、去掉空段與 '.'、處理 '..'
    var rawSegs = path.split('/');
    var segs = [];
    for (var i = 0; i < rawSegs.length; i++) {
      var seg = safeDecode(rawSegs[i]);
      if (seg === '' || seg === '.') continue;
      if (seg === '..') { segs.pop(); continue; }
      segs.push(seg);
    }
    path = segs.join('/');
    if (Object.prototype.hasOwnProperty.call(PATH_ALIASES, path)) {
      if (PATH_ALIASES[path] !== path) redirected = true;
      path = PATH_ALIASES[path];
    }
    var url = 'kavalan://' + path + (queryString ? '?' + queryString : '');
    return {
      url: url,
      path: path,
      segments: path ? path.split('/') : [],
      query: query,
      queryString: queryString,
      hash: hash,
      redirected: redirected
    };
  }

  function canonical(path, queryObj) {
    return 'kavalan://' + path + buildQuery(queryObj || {});
  }

  /* ================================================================
   * 三、站台常數與導覽
   * ================================================================ */

  // 語料庫的「現在」：新聞相對時間、天氣預報起點都以此為準，
  // 讓示意資料 deterministic，不隨真實日期漂移。
  var CORPUS_NOW = '2026-12-15 09:30';
  var SITE_NAME = 'WhiskyBoss Web';
  var SITE_TAGLINE = '迷你瀏覽器引擎的示範網路 — 全部頁面皆為虛構示意內容';

  var NAV = [
    { path: 'home', label: '首頁', icon: '🏠' },
    { path: 'news', label: '新聞', icon: '📰' },
    { path: 'wiki', label: '維基', icon: '📚' },
    { path: 'shop', label: '商店', icon: '🛒' },
    { path: 'forum', label: '論壇', icon: '💬' },
    { path: 'weather', label: '天氣', icon: '🌤️' },
    { path: 'mail', label: '信箱', icon: '✉️' },
    { path: 'games', label: '遊戲', icon: '🎮' },
    { path: 'docs', label: '文件', icon: '📖' },
    { path: 'help', label: '說明', icon: '❓' }
  ];

  var SHORTCUTS = [
    { path: 'news', title: 'WhiskyBoss 新聞', icon: '📰', desc: '示意頭條與專題報導', color: '#b91c1c' },
    { path: 'wiki', title: 'WhiskyBoss 維基', icon: '📚', desc: '威士忌、台灣、火車…', color: '#1d4ed8' },
    { path: 'shop', title: 'WhiskyBoss 商店', icon: '🛒', desc: '購物車存在 localStorage', color: '#047857' },
    { path: 'forum', title: 'WhiskyBoss 論壇', icon: '💬', desc: '回文即時上牆', color: '#7c3aed' },
    { path: 'weather', title: '天氣預報', icon: '🌤️', desc: '七日預報（示意）', color: '#0369a1' },
    { path: 'mail', title: 'WhiskyBoss 信箱', icon: '✉️', desc: '假收件匣，點開閱讀', color: '#b45309' },
    { path: 'games', title: '小遊戲', icon: '🎮', desc: '猜數字、翻牌、反應', color: '#be185d' },
    { path: 'docs', title: '引擎文件', icon: '📖', desc: 'HTML/CSS/JS 支援表', color: '#334155' },
    { path: 'search', title: '站內搜尋', icon: '🔎', desc: '全文索引即時排名', color: '#0f766e' },
    { path: 'about', title: '關於本站', icon: 'ℹ️', desc: '語料庫統計與聲明', color: '#57534e' },
    { path: 'settings-demo', title: '偏好設定', icon: '⚙️', desc: '主題與字級示範', color: '#6d28d9' },
    { path: 'sitemap', title: '網站地圖', icon: '🗺️', desc: '全部頁面一覽', color: '#15803d' }
  ];

  /* ================================================================
   * 四、資料表：新聞（虛構示意）
   * body 為段落陣列；產生器負責排版、相關推薦、分類彙整。
   * ================================================================ */

  var NEWS_CATEGORIES = ['科技', '文化', '旅遊', '生活', '科學', '體育'];

  var NEWS = [
    {
      id: 1, category: '科技', icon: '💻',
      title: '迷你瀏覽器引擎問世：在視窗裡再開一個網路',
      author: '陳小葵', date: '2026-12-15 08:12',
      tags: ['瀏覽器', '程式語言', '作業系統'],
      summary: '一支小團隊把 HTML 解析、CSS 排版與 JavaScript 直譯器全部塞進單一網頁，' +
        '宣稱「瀏覽器裡面再跑一個瀏覽器」不是笑話，而是教學工具。',
      body: [
        '這套被暱稱為「WhiskyBoss Web」的示範網路，全部頁面都由自製引擎渲染：HTML 先被切成 token、建樹，CSS 經過 cascade 計算後排版，最後由一個 JavaScript 子集直譯器執行頁面腳本。開發者表示，目的不是取代主流瀏覽器，而是讓學生能一步步看見每個階段發生了什麼事。',
        '與真實瀏覽器不同，這個引擎刻意只支援 block、inline、flex 與 table 版面，以及常用的顏色、間距、邊框與字體屬性。少了 grid 與複雜動畫，排版演算法變得可以在一堂課內講完，學生也能自己動手改一行 CSS，立刻在畫面上看到差異。',
        '值得注意的是，站內所有新聞、商品與天氣皆為虛構示意資料，網址使用 kavalan:// 協定，與真實網際網路完全隔離。團隊強調，這種「假網路」反而適合教學：沒有廣告、沒有追蹤、沒有不可預測的外部請求，每一次載入都 deterministic。',
        '下一步計畫包括更完整的表單驗證、開發者工具的 DOM 樹檢視，以及讓頁面腳本能透過 fetch 讀取站內的 JSON 資源。團隊笑說，等到有人在這個瀏覽器裡再寫一個瀏覽器，他們就正式退休。'
      ]
    },
    {
      id: 2, category: '文化', icon: '🥃',
      title: '威士忌品飲筆記怎麼寫？從聞香到尾韻的五個欄位',
      author: '林威廷', date: '2026-12-14 20:40',
      tags: ['威士忌', '品飲', '文化'],
      summary: '好的品飲筆記不是形容詞大賽，而是可重複的觀察紀錄。本文整理色澤、香氣、口感、尾韻與整體印象五個欄位，附示範寫法。',
      body: [
        '初學者寫品飲筆記常犯的錯誤，是一口氣堆疊「花香、果香、木質、煙燻」等詞彙，卻沒有記錄觀察條件：杯型、靜置時間、是否加水，都會改變香氣表現。有經驗的品飲者會先寫下環境，再開始描述酒液本身。',
        '色澤欄位只需誠實記錄深淺與清澈度，不必推測桶型；香氣則建議分「初聞」與「靜置十分鐘後」兩段。口感部分記錄甜、酸、苦、鹹與酒體厚薄，尾韻記錄長度與最後留下的味道。最後用一句話寫整體印象，並給出自己願意回購的價格區間。',
        '專家提醒，品飲是主觀感受，筆記的價值在於與未來的自己對照，而不是與他人比較分數。若要分享，請註明這是個人感受示意，並遵守理性飲酒原則。',
        '未滿十八歲禁止飲酒。飲酒過量，有害健康；酒後不開車，安全有保障。'
      ]
    },
    {
      id: 3, category: '旅遊', icon: '🚂',
      title: '慢火車環島提案：用七天把車站當景點',
      author: '高鐵蛋', date: '2026-12-14 09:05',
      tags: ['火車', '旅遊', '台灣'],
      summary: '不趕行程的環島方式：每天只移動一小段，把老車站、站前小吃與支線風景當主角。',
      body: [
        '多數環島行程把火車當交通工具，這份提案反其道而行：火車本身就是景點。第一天從北部出發，只坐到一個有老站房的小站，步行逛市場、吃一碗麵，下午再搭普通車慢慢往南。',
        '支線是這趟旅程的精華。平溪、內灣、集集等支線班次不多，正好逼人放慢節奏：錯過一班車，就在月台多看半小時山景。作者建議把時刻表印出來，用鉛筆畫掉已經搭過的班次，累積成一張專屬的旅行地圖。',
        '住宿以車站步行十分鐘內的旅店為優先，行李越少越好。作者提醒，本文班次與票價皆為示意，實際出行請查官方時刻表，並預留轉乘緩衝時間。',
        '七天後回到起點，你會發現自己記住的不是地標，而是每個車站廣播的聲音、月台便當的味道，和窗外依序變換的田野與海岸。'
      ]
    },
    {
      id: 4, category: '科學', icon: '🔭',
      title: '今晚抬頭看：冬季星空的入門導覽',
      author: '沈星塵', date: '2026-12-13 21:30',
      tags: ['天文', '星空', '科學'],
      summary: '獵戶座升起的季節到了。不用望遠鏡，肉眼就能找到冬季大三角與昴宿星團。',
      body: [
        '十二月的夜空是初學者最友善的教室。入夜後往東南方看，三顆排成直線的亮星就是獵戶座的腰帶；腰帶下方有一團朦朧的光，那是距離我們約一千三百光年的獵戶座大星雲，肉眼可見。',
        '把獵戶座的參宿四、天狼星與南河三連起來，就是冬季大三角。天狼星是全天最亮的恆星，在低空時會因大氣擾動閃爍出紅藍色光芒，常被誤認為不明飛行物體，其實只是物理。',
        '觀星前讓眼睛適應黑暗十五分鐘，避免直視手機螢幕；找一個光害較低、視野開闊的地點，帶一件保暖外套與熱飲。本文星象位置為概略示意，精確時間請使用星圖軟體依所在地查詢。',
        '最後提醒：星空不需要門票，但需要耐心。先學會認一個星座，下次抬頭，你就會想認第二個。'
      ]
    },
    {
      id: 5, category: '生活', icon: '☕',
      title: '手沖咖啡的變因實驗：水溫差五度，味道差多少？',
      author: '吳晨光', date: '2026-12-13 07:48',
      tags: ['咖啡', '生活', '實驗'],
      summary: '同一支豆子、同一研磨度，只改變水溫，盲測結果出乎意料地一致。',
      body: [
        '實驗設計很簡單：同一支中焙豆、十五克粉、二百五十毫升水，分別用八十八度、九十三度與九十八度沖煮，其餘手法完全相同，再請五位朋友盲測排序。',
        '結果顯示，水溫越高，酸質越收斂、苦味越明顯；八十八度版本被形容為「明亮但單薄」，九十三度獲得最多「平衡」的評價。沖煮者指出，研磨度與注水速度的影響其實不亞於水溫，單一變因實驗只是起點。',
        '給新手的建議是：先固定一個配方連沖一週，建立味覺基準，再一次只改一個變因。記錄每次的粉水比、水溫與總時間，筆記本就是你的實驗室。',
        '本文為生活風格示意報導，口味偏好因人而異，沒有所謂唯一正確的沖法。'
      ]
    },
    {
      id: 6, category: '科技', icon: '🧩',
      title: '為什麼程式設計師愛寫「假的」作業系統？',
      author: '陳小葵', date: '2026-12-12 16:20',
      tags: ['作業系統', '程式語言', '科技'],
      summary: '視窗管理、虛擬檔案系統、終端機、自製語言——在瀏覽器裡重造一台電腦，學到的是系統設計的取捨。',
      body: [
        '每隔一陣子，就有人在網頁裡重造一個作業系統：桌面、視窗、檔案總管、終端機一應俱全。旁人看是玩具，作者看的卻是教材——真實系統的每個功能，背後都是一連串取捨。',
        '以視窗管理為例：拖曳、縮放、貼齊邊緣、Alt-Tab 切換，看似理所當然，實作時卻要處理焦點、層級、最小尺寸與多視窗重疊。虛擬檔案系統則逼你思考：檔案到底是什麼？不過是名字、內容與一棵樹。',
        '更進階的版本甚至內建自製程式語言與試算表，讓使用者在假系統裡寫真程式。這些作品共同的價值，是把抽象概念變成可以戳、可以改、可以弄壞再重來的東西。',
        '教育者認為，這類專案適合當作期末專題：範圍可大可小，成果一眼可見，而且弄壞了只要重新整理頁面。'
      ]
    },
    {
      id: 7, category: '體育', icon: '🏃',
      title: '城市路跑新手指南：第一次十公里不爆掉的配速法',
      author: '跑者阿哲', date: '2026-12-12 06:10',
      tags: ['跑步', '體育', '健康'],
      summary: '前三公里跑太快，是新手最常見的錯誤。用「能說話的速度」跑完全程，反而更快到終點。',
      body: [
        '第一次參加十公里路跑的人，九成在起跑時被人群帶著衝。腎上腺素讓配速比平常快上一分鐘，代價在第七公里一次付清：呼吸亂掉、腳步變重，只能走走停停。',
        '教練建議的配速法很樸素：前三分之一用「能完整說出一句話」的速度，中段維持節奏，最後兩公里若還有餘力再加速。訓練時每週安排一次長跑、兩次輕鬆跑，距離增加不超過一成。',
        '裝備方面，一雙合腳的跑鞋勝過一切；賽前不要嘗試新食物、新鞋或新襪子。本文為一般運動資訊示意，非醫療建議；若有身體不適或慢性疾病，請先諮詢專業醫師再運動。',
        '完賽獎牌的意義不在名次，而是證明你能把一件需要耐心的事做完。下一場，再快一點點就好。'
      ]
    },
    {
      id: 8, category: '文化', icon: '🏮',
      title: '老街保存的兩難：修舊如舊，還是活化再利用？',
      author: '林威廷', date: '2026-12-11 14:55',
      tags: ['文化', '台灣', '城市'],
      summary: '一條老街的價值在建築，還是在生活？地方團隊用「居民優先」的修繕原則找平衡。',
      body: [
        '走進許多老街，招牌整齊、路面平整，卻總覺得少了點什麼。保存工作者指出，當修繕只追求「好看」，居民的生活需求被排在最後，老街就會變成佈景，而不是社區。',
        '某地方團隊的做法是先訪談住戶：漏水、無障礙、消防通道排在立面美化之前；店家招牌不強制統一字體，只約定尺寸與位置。結果老街看起來不那麼「整齊」，卻保留了各家各戶的痕跡。',
        '學者提醒，文化資產的保存沒有標準答案，關鍵在決策過程是否讓居民參與。本文地點與團隊為示意，實際案例各有脈絡。',
        '下次逛老街，不妨抬頭看二樓：那裡往往住著人，曬著衣服，提醒你這條街還活著。'
      ]
    },
    {
      id: 9, category: '科學', icon: '🌊',
      title: '海洋的聲音地圖：用麥克風聽鯨魚與船',
      author: '沈星塵', date: '2026-12-10 11:15',
      tags: ['海洋', '科學', '環境'],
      summary: '水下麥克風陣列記錄到鯨魚歌聲、蝦子彈螯與船舶噪音，拼出一張看不見的海洋地圖。',
      body: [
        '海洋不是安靜的。研究團隊在沿海布放水下麥克風，錄到座頭鯨的長歌、槍蝦群體的劈啪聲，以及遠處貨輪低沉的引擎轟鳴。聲音在水中傳播的速度約為空氣中的四倍半，讓麥克風能「聽見」很遠的動靜。',
        '分析顯示，船舶噪音最密集的時段，鯨魚的叫聲會變得更長、更頻繁，像是在吵雜的餐廳裡提高音量。研究者希望這些資料能協助規劃航道，避開鯨魚重要的溝通時段與區域。',
        '民眾也能參與：部分錄音已公開為示意音檔，學校可下載做為自然課教材，練習分辨生物聲與人為噪音。',
        '本文數據為科普示意，實際研究結論請以同儕審查論文為準。保護海洋，有時從學會傾聽開始。'
      ]
    },
    {
      id: 10, category: '生活', icon: '🌱',
      title: '陽台小菜園入門：三種最好種的香草',
      author: '吳晨光', date: '2026-12-09 08:30',
      tags: ['園藝', '生活', '食物'],
      summary: '羅勒、薄荷與迷迭香：給它們陽光和水，晚餐就多一味新鮮。',
      body: [
        '想在陽台種點能吃的，又怕失敗？香草是最寬容的起點。羅勒愛陽光與水分，摘心越勤長得越茂盛，適合拌麵與沙拉；薄荷生命力極強，務必單獨一盆，免得它佔領整個陽台。',
        '迷迭香則相反：怕濕、愛乾，澆水寧少勿多，適合烤馬鈴薯與煎肉。三者共同需求是排水良好的土與至少半日照；若陽台朝北，可改種耐陰的香菜與巴西里。',
        '採收原則是「少量多次」，每次剪下需要的量，讓植株持續生長。病蟲害初期可用清水沖洗葉背，多數情況不必用藥。',
        '本文為園藝入門示意，實際種植請依所在地氣候調整。自己種的香草，味道未必最好，但成就感無可取代。'
      ]
    },
    {
      id: 11, category: '旅遊', icon: '🏝️',
      title: '離島慢旅行：把船班當作行程的一部分',
      author: '高鐵蛋', date: '2026-12-08 17:22',
      tags: ['旅遊', '海洋', '台灣'],
      summary: '船班一天只有兩班，反而讓人學會留白。離島旅行的藝術，是接受天氣說了算。',
      body: [
        '離島旅行的第一課：行程表寫得再滿，海象一句話就能改掉。老手的做法是把必去景點排在前兩天，後面留一天「備用日」，船停開就去逛市場、睡午覺、看海。',
        '碼頭是離島的客廳。清晨的漁獲拍賣、傍晚等船的人、雜貨店門口的長椅，都是景點之外的景點。作者建議至少安排一個清晨去碼頭，看漁船卸貨，順便吃一碗魚湯。',
        '環保提醒：離島垃圾處理不易，請自備水壺與購物袋，垃圾帶回本島；浮潛時不觸摸珊瑚、不餵魚。本文船班資訊為示意，出發前請查官方公告。',
        '回程船上，夕陽把海面染成金色。你會明白，慢不是落後，而是另一種準時。'
      ]
    },
    {
      id: 12, category: '科技', icon: '🔐',
      title: '密碼管理入門：為什麼每個網站都要不同密碼',
      author: '資安阿姨', date: '2026-12-07 10:00',
      tags: ['資安', '科技', '生活'],
      summary: '一個網站外洩，駭客會拿同一組帳密去試遍所有網站。用密碼管理器，一次解決。',
      body: [
        '「撞庫」是攻擊者最省力的方法：拿某站外洩的帳號密碼，自動去試郵箱、購物與社群網站。只要你重複使用密碼，一個小站外洩就可能變成全面失守。',
        '解法是讓每個網站用不同且夠長的密碼，並交給密碼管理器記憶；你只需要記住一組主密碼，最好是一句只有你懂的長句。再開啟雙重驗證，就算密碼外洩也多一道門。',
        '本文為一般資安知識示意，不涉及任何真實帳號。若收到可疑登入通知，請直接前往官方網站確認，不要點訊息中的連結。',
        '安全習慣和刷牙一樣：每天一點點，勝過出事後的大工程。'
      ]
    }
  ];

  /* ================================================================
   * 五、資料表：維基條目（示意內容）
   * sections: [{h, paras:[...]}]；infobox: [[欄位, 值], ...]
   * ================================================================ */

  var WIKI = [
    {
      slug: 'whisky', title: '威士忌', icon: '🥃',
      keywords: ['whisky', '威士忌', '蒸餾', '橡木桶', '麥芽'],
      summary: '威士忌是以穀物為原料，經發酵、蒸餾後在橡木桶中熟成的烈酒，' +
        '依產地與原料可分為蘇格蘭、愛爾蘭、美國波本與日本等多種風格。',
      infobox: [
        ['類型', '蒸餾烈酒'], ['主要原料', '大麥、玉米、黑麥、小麥'],
        ['熟成容器', '橡木桶'], ['常見酒精度', '40%–46%（示意）'],
        ['飲用提醒', '未滿十八歲禁止飲酒']
      ],
      sections: [
        { h: '歷史', paras: [
          '蒸餾技術在中世紀傳入不列顛群島，修道院與農家以多餘穀物釀酒，逐漸發展出以大麥芽為主的蘇格蘭風格。十九世紀連續式蒸餾器出現後，產量大增，調和威士忌成為主流。',
          '二十世紀後，日本、台灣、印度等地也建立蒸餾廠，各自依氣候調整熟成方式：炎熱氣候下酒液與橡木桶互動更快，熟成節奏與蘇格蘭截然不同。'
        ] },
        { h: '製程', paras: [
          '製程依序為發麥、糖化、發酵、蒸餾與熟成。發麥讓大麥產生酵素，糖化把澱粉轉為糖，酵母發酵產生酒精，銅製蒸餾器分離並濃縮風味物質，最後在橡木桶中多年熟成。',
          '橡木桶是風味的主要來源之一：先前裝過波本或雪莉酒的桶，會賦予香草、焦糖、果乾等氣息。調酒師再依配方混合不同桶的酒液，追求穩定風格。'
        ] },
        { h: '分類', paras: [
          '單一麥芽指單一蒸餾廠、以大麥芽製成；調和威士忌混合麥芽與穀物威士忌；波本以玉米為主原料，在全新燒烤橡木桶熟成。分類規則依產地法規而異，本文為概略示意。'
        ] },
        { h: '品飲與責任', paras: [
          '品飲時可觀察色澤、聞香、啜飲並感受尾韻，加少量水有時能打開香氣。無論何種飲法，都應適量並遵守法規：未滿十八歲禁止飲酒，酒後不開車。'
        ] }
      ],
      seeAlso: ['taiwan', 'ocean', 'city']
    },
    {
      slug: 'taiwan', title: '台灣', icon: '🏝️',
      keywords: ['台灣', '島嶼', '台北', '高山', '夜市'],
      summary: '台灣是位於西太平洋的島嶼，地形以中央山脈為脊，西部平原人口稠密，' +
        '東部海岸陡峭，擁有豐富的高山、溫泉與夜市文化。',
      infobox: [
        ['位置', '西太平洋'], ['最高峰', '玉山（示意約 3,952 公尺）'],
        ['氣候', '亞熱帶至熱帶'], ['特色', '高山、溫泉、夜市、半導體產業']
      ],
      sections: [
        { h: '地理', paras: [
          '島嶼南北狹長，中央山脈縱貫，超過三千公尺的高山眾多。西部沖積平原適合農業與都市發展，東部則是斷層海岸與縱谷，景觀截然不同。',
          '周邊離島包括澎湖、金門、馬祖、綠島、蘭嶼等，各有地質與文化特色：玄武岩柱狀節理、戰地坑道、飛魚文化，都是旅行與研究的主題。'
        ] },
        { h: '氣候與生態', paras: [
          '夏季受西南氣流與颱風影響，降雨集中；冬季東北季風帶來北部與東部的雨。海拔落差造就從熱帶雨林到高山草原的垂直生態帶，物種多樣性高。'
        ] },
        { h: '文化', paras: [
          '夜市是庶民美食與社交的場域，廟宇節慶、布袋戲、原住民族祭典與客家、閩南文化交織。當代台灣也以半導體、自行車與珍珠奶茶聞名於世。',
          '本文為維基示意條目，數據與描述僅供本示範網路閱讀，非權威資料。'
        ] }
      ],
      seeAlso: ['train', 'ocean', 'city', 'whisky']
    },
    {
      slug: 'train', title: '火車', icon: '🚂',
      keywords: ['火車', '鐵道', '車站', '蒸汽機車', '高鐵'],
      summary: '火車是沿軌道行駛的列車，自十九世紀蒸汽機車問世以來，' +
        '深刻改變了人類移動、貿易與城市發展的方式。',
      infobox: [
        ['動力演進', '蒸汽 → 柴油 → 電力'], ['軌距', '多種標準（示意）'],
        ['特色', '運量大、能耗效率高、準點']
      ],
      sections: [
        { h: '歷史', paras: [
          '早期礦山軌道以馬匹牽引，蒸汽機車出現後，鐵路迅速連接港口與工業城市，標準時間也因鐵路時刻表而誕生——在鐵路之前，每個城鎮都有自己的正午。',
          '二十世紀電氣化與高速鐵路讓城際旅行以小時計，磁浮與自動駕駛列車則把鐵道推進下一個階段。'
        ] },
        { h: '種類', paras: [
          '依用途可分客運、貨運與觀光列車；依行駛環境有地面、高架與地下鐵；依動力有蒸汽、柴油、電力與混合動力。支線小火車雖慢，卻常是山區居民的生命線。'
        ] },
        { h: '文化', paras: [
          '車站便當、月台廣播、鐵道攝影與模型收藏，構成獨特的鐵道文化。許多廢棄路線改建為自行車道與步道，讓舊鐵道以新形式陪伴居民。'
        ] }
      ],
      seeAlso: ['taiwan', 'city', 'os']
    },
    {
      slug: 'programming-language', title: '程式語言', icon: '🧑‍💻',
      keywords: ['程式語言', '編譯', '直譯', '語法', 'JavaScript'],
      summary: '程式語言是人類與電腦溝通的形式語言，由語法與語意定義，' +
        '經編譯或直譯後在機器上執行。',
      infobox: [
        ['組成', '語法、語意、型別系統'], ['執行方式', '編譯、直譯、即時編譯'],
        ['範例', 'JavaScript、Python、C、WhiskyBoss Lang（示意）']
      ],
      sections: [
        { h: '概念', paras: [
          '程式語言把演算法寫成精確的文字：變數保存資料，條件與迴圈控制流程，函式封裝可重用的邏輯。好的語言在表達力與可讀性之間取得平衡。',
          '型別系統決定資料能做什麼運算；靜態型別在編譯期抓錯，動態型別開發較快但錯誤晚發現。兩者沒有絕對優劣，端看專案需求。'
        ] },
        { h: '編譯與直譯', paras: [
          '編譯器把原始碼整批翻成機器碼或位元組碼；直譯器逐行讀取執行；現代引擎常混合兩者，先直譯快速啟動，再把熱點程式碼即時編譯加速。',
          '本示範網路的頁面腳本由自製直譯器執行，支援變數、函式、閉包、陣列、物件與 DOM 操作，是學習語言實作的縮小模型。'
        ] },
        { h: '學習建議', paras: [
          '選一門語言寫完幾個小專案，比淺嚐十門語言更有效。閱讀錯誤訊息、學會除錯與版本控制，是進步最快的三件事。'
        ] }
      ],
      seeAlso: ['os', 'city']
    },
    {
      slug: 'os', title: '作業系統', icon: '🖥️',
      keywords: ['作業系統', '核心', '視窗', '檔案系統', '行程'],
      summary: '作業系統管理電腦硬體與軟體資源，提供檔案、行程、記憶體與' +
        '使用者介面等抽象，讓應用程式不必直接面對硬體細節。',
      infobox: [
        ['核心職責', '排程、記憶體、檔案、裝置'], ['介面', '圖形介面、命令列'],
        ['範例', 'Linux、Windows、macOS、WhiskyBoss OS（示意）']
      ],
      sections: [
        { h: '核心功能', paras: [
          '核心（kernel）負責行程排程、記憶體保護、檔案系統與裝置驅動。應用程式透過系統呼叫請求服務，核心在特權模式執行，確保程式彼此隔離、互不破壞。',
          '虛擬記憶體讓每個行程以為自己擁有連續的記憶體空間；檔案系統把磁碟區塊組織成樹狀目錄；排程器在毫秒尺度切換行程，製造多工的錯覺。'
        ] },
        { h: '使用者介面', paras: [
          '圖形介面以視窗、圖示與指標降低學習門檻；命令列以文字管線組合小工具，自動化能力強。成熟的系統通常兩者兼備。',
          '在瀏覽器裡模擬的作業系統（例如本專案的 WhiskyBoss OS）用 localStorage 保存虛擬檔案，用 DOM 畫視窗，是理解系統概念的玩具模型。'
        ] },
        { h: '歷史', paras: [
          '從批次處理、分時系統到個人電腦與行動裝置，作業系統的演進史就是計算普及史。每一次介面革命，都讓更多人能使用電腦。'
        ] }
      ],
      seeAlso: ['programming-language', 'city']
    },
    {
      slug: 'city', title: '城市', icon: '🏙️',
      keywords: ['城市', '都市', '交通', '規劃', '人口'],
      summary: '城市是人口與活動高度聚集的聚落，其形成與河流、港口、' +
        '貿易路線及產業密切相關，規劃良窳決定生活品質。',
      infobox: [
        ['形成因素', '水源、交通、貿易、產業'], ['挑戰', '塞車、房價、熱島效應'],
        ['解方', '大眾運輸、綠地、混合使用分區']
      ],
      sections: [
        { h: '形成與成長', paras: [
          '早期城市多位於河流交會與天然港灣，糧食與貨物在此集散。工業革命後工廠吸引人口，都市快速膨脹，也帶來衛生與居住問題，催生現代都市規劃。'
        ] },
        { h: '交通與土地使用', paras: [
          '城市的形狀由交通決定：步行城市緊密，鐵路城市沿線發展，汽車城市向外攤開。混合使用分區讓住家、商店與辦公室相鄰，減少通勤距離。',
          '模擬城市遊戲把分區、道路、水電與預算簡化成可玩的模型，幫助理解「蓋什麼」與「付多少」之間的取捨。'
        ] },
        { h: '永續', paras: [
          '綠建築、雨水回收、都市農園與十五分鐘生活圈，都是讓城市更宜居的嘗試。城市的未來，取決於居民如何共同決定公共空間的用途。'
        ] }
      ],
      seeAlso: ['taiwan', 'train', 'os']
    },
    {
      slug: 'ocean', title: '海洋', icon: '🌊',
      keywords: ['海洋', '潮汐', '洋流', '珊瑚', '深海'],
      summary: '海洋覆蓋地球表面約七成，調節氣候、孕育生命，' +
        '其洋流與潮汐深刻影響沿岸人類的生活。',
      infobox: [
        ['覆蓋率', '約 71%（示意）'], ['最深處', '馬里亞納海溝（示意）'],
        ['現象', '潮汐、洋流、聖嬰現象']
      ],
      sections: [
        { h: '洋流與氣候', paras: [
          '風與溫鹽差驅動洋流，把熱帶的熱量帶往高緯度。黑潮流經台灣東部，帶來溫暖海水與豐富漁場；洋流異常時，漁獲與降雨都會受影響。'
        ] },
        { h: '潮汐', paras: [
          '潮汐主要由月球引力造成，多數海岸一天兩次漲退。潮間帶生物演化出耐乾、耐曬的本領，退潮時露出的礁岩是觀察生態的天然教室。'
        ] },
        { h: '保育', paras: [
          '塑膠微粒、過漁與海水酸化是當前威脅。海洋保護區、減塑與永續漁業，是人類能做的事。本文為科普示意，數據請以權威來源為準。'
        ] }
      ],
      seeAlso: ['taiwan', 'astronomy']
    },
    {
      slug: 'astronomy', title: '天文學', icon: '🔭',
      keywords: ['天文', '星星', '行星', '望遠鏡', '宇宙'],
      summary: '天文學研究天體與宇宙的科學，從肉眼觀星到太空望遠鏡，' +
        '人類對宇宙的理解不斷被新觀測改寫。',
      infobox: [
        ['研究對象', '恆星、行星、星系、宇宙'], ['工具', '望遠鏡、光譜、重力波偵測'],
        ['入門', '認星座、觀月相、追流星雨']
      ],
      sections: [
        { h: '觀測史', paras: [
          '古代文明以天象定曆法；望遠鏡出現後，木星衛星與金星盈虧動搖了地心說。二十世紀發現宇宙膨脹，二十一世紀直接偵測到重力波。'
        ] },
        { h: '太陽系', paras: [
          '太陽佔太陽系絕大部分質量，八大行星依序公轉。地球位於適居帶，有液態水與磁場保護；火星與木星的衛星是尋找生命跡象的熱門目標。'
        ] },
        { h: '業餘觀星', paras: [
          '一副雙筒望遠鏡就能看月球環形山、昴宿星團與木星衛星。避開光害、讓眼睛適應黑暗，是觀星最重要的兩件事。'
        ] }
      ],
      seeAlso: ['ocean', 'taiwan']
    },
    {
      slug: 'coffee', title: '咖啡', icon: '☕',
      keywords: ['咖啡', '手沖', '烘焙', '咖啡豆', '萃取'],
      summary: '咖啡是以烘焙咖啡豆萃取的飲品，產地、處理法、烘焙度與' +
        '沖煮參數共同決定風味。',
      infobox: [
        ['主要品種', '阿拉比卡、羅布斯塔'], ['處理法', '水洗、日曬、蜜處理'],
        ['沖煮', '手沖、義式、法壓、虹吸']
      ],
      sections: [
        { h: '從種子到杯子', paras: [
          '咖啡櫻桃經去皮、發酵、乾燥成為生豆，烘焙時發生梅納反應產生香氣。烘焙越深，酸質越低、苦味與焦糖感越明顯。'
        ] },
        { h: '萃取', paras: [
          '萃取是水把可溶物質帶出來的過程：粉水比、水溫、研磨粗細與時間互相牽動。萃取不足偏酸、過度偏苦，調整時一次只改一個變因。'
        ] },
        { h: '文化', paras: [
          '咖啡館是城市的客廳：寫作、開會、相親都在此發生。公平貿易與產地直送，讓消費者更接近種植者。'
        ] }
      ],
      seeAlso: ['city', 'whisky']
    },
    {
      slug: 'browser', title: '瀏覽器引擎', icon: '🌐',
      keywords: ['瀏覽器', '引擎', 'HTML', 'CSS', '排版'],
      summary: '瀏覽器引擎負責解析 HTML 與 CSS、計算版面、繪製畫面並執行' +
        'JavaScript，是使用者與網路之間的翻譯者。',
      infobox: [
        ['階段', '解析 → 樣式 → 排版 → 繪製 → 合成'],
        ['本引擎', '教學子集：flex/table、DOM、JS 直譯（示意）']
      ],
      sections: [
        { h: '渲染管線', paras: [
          'HTML 被解析成 DOM 樹，CSS 被解析成規則並與元素比對（cascade），接著排版計算每個盒子的位置與大小，最後繪製成像素。任何一步改變，都可能觸發重排或重繪。'
        ] },
        { h: 'JavaScript 執行', paras: [
          '頁面腳本透過 DOM API 讀寫文件、監聽事件、設定計時器。事件迴圈依序處理任務，讓單執行緒也能應付非同步操作。'
        ] },
        { h: '教學引擎', paras: [
          '本示範網路的引擎刻意縮小範圍：只支援常用標籤與 CSS 屬性，腳本為 JS 子集。範圍小，原理反而清楚，適合拆解學習。詳見 kavalan://docs。'
        ] }
      ],
      seeAlso: ['programming-language', 'os']
    }
  ];

  /* ================================================================
   * 六、資料表：商店商品（虛構示意，不販售真實商品）
   * ================================================================ */

  var SHOP_CATEGORIES = ['文具', '生活', '電子', '書籍', '戶外'];

  var PRODUCTS = [
    { id: 1, name: 'WhiskyBoss 筆記本 A5', icon: '📓', category: '文具', price: 180, oldPrice: 240,
      rating: 4.8, reviews: 132, stock: 42, tags: ['筆記', '紙'],
      desc: '一百六十頁點陣內頁，攤平好寫，封面是霧面深藍。適合會議紀錄與草圖。',
      specs: [['尺寸', 'A5'], ['頁數', '160'], ['內頁', '點陣']] },
    { id: 2, name: '黃銅原子筆', icon: '🖊️', category: '文具', price: 450, oldPrice: 0,
      rating: 4.6, reviews: 58, stock: 17, tags: ['筆', '黃銅'],
      desc: '實心黃銅筆身，越用越有光澤。替芯為通用規格，書寫滑順不斷水。',
      specs: [['材質', '黃銅'], ['筆芯', '0.7mm'], ['重量', '38g']] },
    { id: 3, name: '手沖咖啡壺 600ml', icon: '🫖', category: '生活', price: 890, oldPrice: 1150,
      rating: 4.9, reviews: 264, stock: 23, tags: ['咖啡', '手沖'],
      desc: '細口壺嘴好控制水流，附溫度計孔位。新手也能穩定注水畫圈。',
      specs: [['容量', '600ml'], ['材質', '不鏽鋼'], ['適用', '瓦斯／電陶']] },
    { id: 4, name: '陶瓷馬克杯（海藍）', icon: '☕', category: '生活', price: 320, oldPrice: 0,
      rating: 4.5, reviews: 91, stock: 60, tags: ['杯子', '陶瓷'],
      desc: '三百五十毫升，手作感釉面，每個略有不同。微波與洗碗機可用（示意規格）。',
      specs: [['容量', '350ml'], ['材質', '陶瓷'], ['產地', '示意工坊']] },
    { id: 5, name: '機械鍵盤 75%', icon: '⌨️', category: '電子', price: 3290, oldPrice: 3990,
      rating: 4.7, reviews: 412, stock: 9, tags: ['鍵盤', '程式'],
      desc: '熱插拔軸座、三模連線、PBT 鍵帽。打程式一整天手指不累。',
      specs: [['配列', '75%'], ['連線', 'USB／藍牙／2.4G'], ['軸體', '線性軸']] },
    { id: 6, name: 'USB-C 集線器 7 合 1', icon: '🔌', category: '電子', price: 1290, oldPrice: 0,
      rating: 4.4, reviews: 187, stock: 35, tags: ['USB', '配件'],
      desc: 'HDMI、讀卡機、三個 USB 埠與充電孔，鋁合金外殼散熱佳。',
      specs: [['埠數', '7'], ['輸出', '4K 30Hz（示意）'], ['線長', '15cm']] },
    { id: 7, name: '《瀏覽器是怎麼運作的》', icon: '📘', category: '書籍', price: 560, oldPrice: 680,
      rating: 4.9, reviews: 98, stock: 28, tags: ['書', '瀏覽器', '程式'],
      desc: '從輸入網址到畫面出現，逐步拆解解析、排版與繪製。附練習題與示範程式。',
      specs: [['頁數', '320'], ['語言', '繁體中文'], ['程度', '入門至進階']] },
    { id: 8, name: '《台灣鐵道小旅行》', icon: '📗', category: '書籍', price: 420, oldPrice: 0,
      rating: 4.6, reviews: 143, stock: 51, tags: ['書', '火車', '旅遊'],
      desc: '十二條支線、三十個小站的散步地圖與站前小吃筆記。',
      specs: [['頁數', '240'], ['附錄', '路線圖'], ['程度', '大眾']] },
    { id: 9, name: '輕量登山背包 25L', icon: '🎒', category: '戶外', price: 2180, oldPrice: 2680,
      rating: 4.7, reviews: 76, stock: 14, tags: ['背包', '登山'],
      desc: '二十五公升一日行程剛好，背負透氣網布，附防雨罩。',
      specs: [['容量', '25L'], ['重量', '820g'], ['防水', '防潑水']] },
    { id: 10, name: '鈦合金露營杯', icon: '🥤', category: '戶外', price: 680, oldPrice: 0,
      rating: 4.8, reviews: 64, stock: 33, tags: ['露營', '杯子'],
      desc: '四百五十毫升，輕到忘記它的存在，可直火加熱（示意規格）。',
      specs: [['容量', '450ml'], ['材質', '鈦合金'], ['重量', '68g']] },
    { id: 11, name: '桌上型 LED 燈', icon: '💡', category: '生活', price: 1190, oldPrice: 1490,
      rating: 4.5, reviews: 221, stock: 26, tags: ['燈', '桌子'],
      desc: '三段色溫、無段調光，燈臂多角度調整，閱讀不刺眼。',
      specs: [['色溫', '3000–6000K'], ['功率', '9W'], ['供電', 'USB-C']] },
    { id: 12, name: '無線滑鼠（靜音）', icon: '🖱️', category: '電子', price: 790, oldPrice: 990,
      rating: 4.3, reviews: 358, stock: 48, tags: ['滑鼠', '辦公'],
      desc: '靜音微動、左右手皆可握，單顆電池續航數月（示意）。',
      specs: [['連線', '2.4G'], ['DPI', '1000–2400'], ['重量', '78g']] },
    { id: 13, name: '和紙膠帶組（六卷）', icon: '🎨', category: '文具', price: 240, oldPrice: 0,
      rating: 4.4, reviews: 47, stock: 80, tags: ['膠帶', '手作'],
      desc: '山、海、星空三種圖案各兩卷，手帳與禮物包裝都好用。',
      specs: [['卷數', '6'], ['寬度', '15mm'], ['長度', '7m／卷']] },
    { id: 14, name: '《威士忌品飲手冊》', icon: '📙', category: '書籍', price: 640, oldPrice: 780,
      rating: 4.8, reviews: 87, stock: 19, tags: ['書', '威士忌'],
      desc: '產區、製程與品飲筆記寫法，附空白筆記頁。未滿十八歲禁止飲酒。',
      specs: [['頁數', '280'], ['附錄', '品飲筆記頁'], ['程度', '入門']] },
    { id: 15, name: '不鏽鋼保溫瓶 750ml', icon: '🍶', category: '戶外', price: 850, oldPrice: 0,
      rating: 4.6, reviews: 193, stock: 44, tags: ['保溫瓶', '戶外'],
      desc: '真空斷熱，保冷保溫皆可，瓶口寬好清洗。',
      specs: [['容量', '750ml'], ['材質', '304 不鏽鋼'], ['重量', '340g']] },
    { id: 16, name: '藍牙小喇叭', icon: '🔊', category: '電子', price: 1490, oldPrice: 1890,
      rating: 4.5, reviews: 266, stock: 21, tags: ['喇叭', '音樂'],
      desc: '掌心大小，低音出乎意料，防水等級適合浴室與露營（示意）。',
      specs: [['續航', '12 小時（示意）'], ['防水', 'IPX6（示意）'], ['重量', '320g']] },
    { id: 17, name: '亞麻抱枕套', icon: '🛋️', category: '生活', price: 380, oldPrice: 0,
      rating: 4.2, reviews: 39, stock: 57, tags: ['居家', '布'],
      desc: '天然亞麻透氣親膚，隱形拉鍊，沙發與床頭都適合。',
      specs: [['尺寸', '45×45cm'], ['材質', '亞麻'], ['洗滌', '可機洗']] },
    { id: 18, name: '鋼筆墨水（深海藍）', icon: '🖋️', category: '文具', price: 290, oldPrice: 350,
      rating: 4.7, reviews: 72, stock: 38, tags: ['墨水', '鋼筆'],
      desc: '五十毫升，流動性佳、乾後防水性普通，適合日常書寫。',
      specs: [['容量', '50ml'], ['顏色', '深海藍'], ['適用', '鋼筆']] },
    { id: 19, name: '《城市的眼睛》攝影集', icon: '📷', category: '書籍', price: 980, oldPrice: 0,
      rating: 4.9, reviews: 54, stock: 12, tags: ['書', '攝影', '城市'],
      desc: '十年街頭攝影精選，附拍攝地點與參數筆記。',
      specs: [['頁數', '196'], ['裝幀', '精裝'], ['程度', '大眾']] },
    { id: 20, name: '摺疊登山杖（一對）', icon: '🥾', category: '戶外', price: 1680, oldPrice: 2080,
      rating: 4.6, reviews: 83, stock: 16, tags: ['登山', '杖'],
      desc: '碳纖維杖身、快速扣調整，收納長度僅三十五公分。',
      specs: [['材質', '碳纖維'], ['重量', '210g／支'], ['收納', '35cm']] },
    { id: 21, name: '電子書閱讀器 6 吋', icon: '📖', category: '電子', price: 4290, oldPrice: 4990,
      rating: 4.7, reviews: 174, stock: 8, tags: ['電子書', '閱讀'],
      desc: '電子紙螢幕不刺眼，前光可調色溫，支援多種文件格式（示意）。',
      specs: [['螢幕', '6 吋電子紙'], ['儲存', '32GB'], ['重量', '158g']] },
    { id: 22, name: '手工皂禮盒（四入）', icon: '🧼', category: '生活', price: 520, oldPrice: 0,
      rating: 4.4, reviews: 66, stock: 29, tags: ['禮盒', '清潔'],
      desc: '茶樹、薰衣草、燕麥、竹炭四種香氣，冷製法手工皂。',
      specs: [['數量', '4 入'], ['單顆', '100g'], ['保存', '12 個月']] },
    { id: 23, name: '素描本 B5（米色紙）', icon: '✏️', category: '文具', price: 260, oldPrice: 320,
      rating: 4.5, reviews: 88, stock: 46, tags: ['素描', '紙'],
      desc: '一百二十磅米色紙，鉛筆、炭筆、淡彩都適合。',
      specs: [['尺寸', 'B5'], ['頁數', '80'], ['紙重', '120lb']] },
    { id: 24, name: '野餐墊（防水）', icon: '🧺', category: '戶外', price: 590, oldPrice: 720,
      rating: 4.3, reviews: 112, stock: 37, tags: ['野餐', '戶外'],
      desc: '二百乘二百公分，四到六人剛好，收納成手提袋大小。',
      specs: [['尺寸', '200×200cm'], ['材質', '牛津布'], ['重量', '650g']] }
  ];

  /* ================================================================
   * 七、資料表：論壇（示意討論）
   * ================================================================ */

  var FORUM_BOARDS = [
    { id: 'tech', name: '科技討論', icon: '💻', desc: '瀏覽器、程式語言與系統設計' },
    { id: 'life', name: '生活日常', icon: '☕', desc: '咖啡、園藝、居家大小事' },
    { id: 'travel', name: '旅行筆記', icon: '🚂', desc: '火車、離島與慢旅行' },
    { id: 'whisky', name: '品飲交流', icon: '🥃', desc: '威士忌筆記分享（未滿十八歲禁止飲酒）' },
    { id: 'help', name: '站務與求助', icon: '🛟', desc: '使用問題與功能建議' }
  ];

  var FORUM_THREADS = [
    { id: 1, board: 'tech', title: '自製瀏覽器引擎最難的是哪一段？', author: '小葵', date: '2026-12-14 22:10',
      views: 842, pinned: true, posts: [
        { author: '小葵', date: '2026-12-14 22:10', text: '如題。個人覺得 CSS cascade 的優先級最容易寫錯，排版反而直觀。大家怎麼看？' },
        { author: '老陳', date: '2026-12-14 22:31', text: '排版+1。flex 的主軸交叉軸、margin 合併、table 欄寬分配，每個都是坑。' },
        { author: '阿哲', date: '2026-12-15 08:02', text: 'JS 直譯器的閉包與 this 綁定最燒腦，寫完才懂為什麼大家說 JS 怪。' },
        { author: '小葵', date: '2026-12-15 08:40', text: '感謝分享！看來每段都有人覺得最難，這正是做教學引擎的價值。' }
      ] },
    { id: 2, board: 'tech', title: 'WhiskyBoss Lang 寫遞迴會爆堆疊嗎？', author: '阿哲', date: '2026-12-13 15:44',
      views: 391, pinned: false, posts: [
        { author: '阿哲', date: '2026-12-13 15:44', text: '試了 fib(25) 沒事，fib(30) 開始慢。這是直譯器的正常現象嗎？' },
        { author: '小葵', date: '2026-12-13 16:02', text: '正常。位元組碼 VM 沒有 JIT，遞迴深度有上限，寫迭代版會快很多。' },
        { author: '路人甲', date: '2026-12-13 18:20', text: '我用 memoization 後快到飛起，推薦試試。' }
      ] },
    { id: 3, board: 'life', title: '手沖水溫實驗後續：研磨度影響更大', author: '晨光', date: '2026-12-14 09:12',
      views: 527, pinned: false, posts: [
        { author: '晨光', date: '2026-12-14 09:12', text: '延續新聞那篇，我把研磨調細一格，萃取時間拉長，甜感明顯提升。' },
        { author: '咖啡新手', date: '2026-12-14 10:05', text: '請問粉水比用多少？我用 1:15 覺得偏淡。' },
        { author: '晨光', date: '2026-12-14 10:30', text: '我用 1:14，水溫 93 度，總時間兩分半，供參考（口味主觀）。' }
      ] },
    { id: 4, board: 'life', title: '陽台薄荷失控了怎麼辦', author: '園丁小芬', date: '2026-12-12 19:03',
      views: 664, pinned: false, posts: [
        { author: '園丁小芬', date: '2026-12-12 19:03', text: '薄荷爬滿整個陽台，連羅勒的盆都被攻陷。求整治方法。' },
        { author: '晨光', date: '2026-12-12 19:40', text: '薄荷一定要單獨一盆，而且盆底要有托盤，根會從排水孔逃獄。' },
        { author: '阿哲', date: '2026-12-12 21:15', text: '剪下來的做薄荷茶或莫西多（無酒精版）消耗掉，眼不見為淨。' }
      ] },
    { id: 5, board: 'travel', title: '支線小站巡禮：一天跑三站的節奏', author: '鐵蛋', date: '2026-12-13 20:26',
      views: 458, pinned: true, posts: [
        { author: '鐵蛋', date: '2026-12-13 20:26', text: '分享我的支線玩法：每站停留至少一班車的時間，逛市場、吃小吃、拍站房。' },
        { author: '小芬', date: '2026-12-13 21:02', text: '上次照做，意外吃到超好吃的站前麵攤，謝謝推薦！' },
        { author: '鐵蛋', date: '2026-12-14 07:48', text: '小站的魅力就是不在攻略裡。記得查好回程班次，支線班次少。' }
      ] },
    { id: 6, board: 'travel', title: '離島船班被取消的備案清單', author: '海島人', date: '2026-12-11 13:37',
      views: 702, pinned: false, posts: [
        { author: '海島人', date: '2026-12-11 13:37', text: '整理多年經驗：備用日、彈性退改、碼頭附近住宿、雨天景點清單。' },
        { author: '鐵蛋', date: '2026-12-11 15:20', text: '補充：把重要行程排前面，紀念品最後買，行李才不會爆。' }
      ] },
    { id: 7, board: 'whisky', title: '品飲筆記格式分享（附範例）', author: '威廷', date: '2026-12-14 21:18',
      views: 389, pinned: false, posts: [
        { author: '威廷', date: '2026-12-14 21:18', text: '分享我的五欄位格式：色澤、初聞、靜置後、口感、尾韻。範例見新聞專欄。未滿十八歲禁止飲酒。' },
        { author: '新手品飲', date: '2026-12-14 22:01', text: '照格式寫了一次，真的比較有條理。請問加水前後要分開記嗎？' },
        { author: '威廷', date: '2026-12-14 22:20', text: '建議分開，加水後香氣變化本身就是重要觀察。理性飲酒，適量就好。' }
      ] },
    { id: 8, board: 'whisky', title: '聞香杯 vs 威士忌杯，差別大嗎？', author: '新手品飲', date: '2026-12-10 20:44',
      views: 276, pinned: false, posts: [
        { author: '新手品飲', date: '2026-12-10 20:44', text: '杯型真的影響香氣嗎？還是心理作用？' },
        { author: '威廷', date: '2026-12-10 21:30', text: '收口杯確實聚香，盲測可分辨。但開心最重要，別被器材綁架。未滿十八歲禁止飲酒。' }
      ] },
    { id: 9, board: 'help', title: '購物車的商品會保存多久？', author: '路人甲', date: '2026-12-15 08:55',
      views: 154, pinned: false, posts: [
        { author: '路人甲', date: '2026-12-15 08:55', text: '把商品加進購物車後關掉瀏覽器，下次還在嗎？' },
        { author: '站務小幫手', date: '2026-12-15 09:10', text: '購物車存在 localStorage，同一台裝置會保留，清除瀏覽資料才會消失。本站為示意商店，不會真的出貨。' }
      ] },
    { id: 10, board: 'help', title: '搜尋找不到想要的頁面？', author: '站務小幫手', date: '2026-12-09 10:00',
      views: 980, pinned: true, posts: [
        { author: '站務小幫手', date: '2026-12-09 10:00', text: '搜尋支援中文雙字詞與英文關鍵字，試試「威士忌」「火車」「鍵盤」。找不到時 404 頁會推薦相近頁面。' },
        { author: '小葵', date: '2026-12-09 11:22', text: '補充：搜尋結果依標題、關鍵字、內文加權排名，標題命中最優先。' }
      ] }
  ];

  /* ================================================================
   * 八、資料表：信箱（虛構示意信件）
   * ================================================================ */

  var MAILS = [
    { id: 1, from: 'WhiskyBoss Web 團隊', addr: 'team@kavalan', date: '2026-12-15 08:00',
      subject: '歡迎來到 WhiskyBoss Web！', folder: 'inbox', unread: true, starred: true,
      body: ['你好，歡迎使用 WhiskyBoss Web 示範網路。',
        '這裡的新聞、商店、天氣與信件全部是虛構示意資料，網址以 kavalan:// 開頭，與真實網際網路隔離。你可以放心點擊每個連結，試試搜尋、購物車、論壇回文與小遊戲。',
        '若想了解引擎支援哪些 HTML/CSS/JS，請前往 kavalan://docs。祝探索愉快！'] },
    { id: 2, from: 'WhiskyBoss 商店', addr: 'shop@kavalan', date: '2026-12-14 19:32',
      subject: '你的購物車裡有商品在等你（示意）', folder: 'inbox', unread: true, starred: false,
      body: ['提醒你：購物車內容保存在這台裝置的 localStorage。',
        '本站為示意商店，不販售真實商品、不收取任何款項。結帳頁的表單僅供練習輸入驗證。'] },
    { id: 3, from: '陳小葵', addr: 'xiaokui@kavalan', date: '2026-12-14 15:10',
      subject: '論壇那篇引擎討論很有趣', folder: 'inbox', unread: false, starred: true,
      body: ['嗨，看到你在論壇的回覆了。',
        '我把 cascade 優先級的整理貼在 kavalan://docs/css，歡迎指正。下次聚會可以一起拆排版演算法。'] },
    { id: 4, from: '天氣小幫手', addr: 'weather@kavalan', date: '2026-12-14 07:00',
      subject: '明日天氣示意：多雲時晴', folder: 'inbox', unread: false, starred: false,
      body: ['明日預報（示意資料）：多雲時晴，氣溫 18–24 度，降雨機率 20%。',
        '本信件由示意系統寄出，實際天氣請查官方氣象單位。詳細七日預報見 kavalan://weather。'] },
    { id: 5, from: '圖書館', addr: 'library@kavalan', date: '2026-12-13 12:45',
      subject: '預約書已到館：《瀏覽器是怎麼運作的》', folder: 'inbox', unread: true, starred: false,
      body: ['你預約的書已到館，請於七日內至櫃檯領取（示意通知）。',
        '若已不需要，請至線上系統取消預約，讓下一位讀者借閱。'] },
    { id: 6, from: '鐵道社', addr: 'rail@kavalan', date: '2026-12-12 20:18',
      subject: '週末支線小旅行集合通知', folder: 'inbox', unread: false, starred: false,
      body: ['本週六支線小旅行，早上八點車站大廳集合。',
        '請攜帶水壺、防曬與悠遊卡（示意活動）。班次可能調整，出發前請再確認。'] },
    { id: 7, from: '系統通知', addr: 'system@kavalan', date: '2026-12-11 09:00',
      subject: '偏好設定已更新', folder: 'inbox', unread: false, starred: false,
      body: ['你的主題與字級偏好已保存在 localStorage。',
        '可在 kavalan://settings-demo 隨時調整或重設。'] },
    { id: 8, from: '吳晨光', addr: 'chenguang@kavalan', date: '2026-12-10 08:26',
      subject: '咖啡實驗數據整理好了', folder: 'inbox', unread: false, starred: true,
      body: ['水溫與研磨度的交叉實驗數據整理完畢，結論寫在論壇生活版。',
        '下次想試不同濾杯，歡迎一起盲測。'] },
    { id: 9, from: '我', addr: 'me@kavalan', date: '2026-12-09 22:14',
      subject: '給自己的備忘：站台待辦', folder: 'sent', unread: false, starred: false,
      body: ['待辦：補 docs 的 JS 支援表、檢查 404 推薦、把遊戲最佳成績存起來。',
        '（這是寄件備份示意信件。）'] },
    { id: 10, from: '廣告信（示意）', addr: 'promo@example', date: '2026-12-08 03:33',
      subject: '限時優惠！！！點我領獎', folder: 'spam', unread: true, starred: false,
      body: ['這是一封示意垃圾信範例。',
        '真實世界請勿點擊不明連結、勿提供帳號密碼。資安觀念見新聞「密碼管理入門」。'] }
  ];

  /* ================================================================
   * 九、資料表：天氣城市與條件（示意預報的原料）
   * ================================================================ */

  var WEATHER_CITIES = [
    { id: 'taipei', name: '台北', base: 21, rainBias: 0.35, desc: '盆地地形，冬季多雨' },
    { id: 'taichung', name: '台中', base: 23, rainBias: 0.18, desc: '中部平原，日照充足' },
    { id: 'tainan', name: '台南', base: 25, rainBias: 0.12, desc: '南部古都，冬日溫暖' },
    { id: 'kaohsiung', name: '高雄', base: 26, rainBias: 0.10, desc: '港都，冬季少雨' },
    { id: 'hsinchu', name: '新竹', base: 21, rainBias: 0.22, desc: '風城，東北季風強' },
    { id: 'yilan', name: '宜蘭', base: 20, rainBias: 0.45, desc: '蘭陽平原，迎風面多雨' },
    { id: 'hualien', name: '花蓮', base: 22, rainBias: 0.30, desc: '東部海岸，山海之間' },
    { id: 'taitung', name: '台東', base: 24, rainBias: 0.20, desc: '東南沿海，焚風偶發' },
    { id: 'nantou', name: '南投', base: 20, rainBias: 0.20, desc: '山區縣份，日夜溫差大' },
    { id: 'penghu', name: '澎湖', base: 22, rainBias: 0.15, desc: '離島，冬季風勢強勁' },
    { id: 'alishan', name: '阿里山', base: 12, rainBias: 0.28, desc: '高山林區，雲海與日出' },
    { id: 'kenting', name: '墾丁', base: 27, rainBias: 0.12, desc: '南國半島，四季如夏' }
  ];

  var WEATHER_CONDITIONS = [
    { name: '晴', icon: '☀️', tempDelta: 2, rain: 0 },
    { name: '晴時多雲', icon: '🌤️', tempDelta: 1, rain: 10 },
    { name: '多雲', icon: '☁️', tempDelta: 0, rain: 20 },
    { name: '陰', icon: '🌥️', tempDelta: -1, rain: 30 },
    { name: '短暫雨', icon: '🌦️', tempDelta: -2, rain: 60 },
    { name: '雨', icon: '🌧️', tempDelta: -3, rain: 85 },
    { name: '雷陣雨', icon: '⛈️', tempDelta: -2, rain: 90 }
  ];

  /* ================================================================
   * 十、資料表：引擎文件支援表（docs 頁由資料產生表格）
   * level: 'full' 完整 / 'partial' 部分 / 'none' 不支援
   * ================================================================ */

  var DOC_HTML_TAGS = [
    ['html / head / body', 'full', '文件骨架，title 顯示於分頁'],
    ['h1–h6 / p / span / div', 'full', '標題、段落與通用容器'],
    ['a', 'full', '連結，支援 kavalan:// 與相對路徑、錨點'],
    ['ul / ol / li', 'full', '清單，含巢狀'],
    ['table / tr / td / th', 'full', '表格版面與欄寬分配'],
    ['form / input / button', 'full', '表單送出轉為 GET 導覽'],
    ['select / option / textarea', 'full', '下拉與多行輸入'],
    ['img', 'partial', '顯示 alt 與佔位框，不載入外部圖'],
    ['header / nav / main / footer', 'full', '語意區塊，等同 div 版面'],
    ['article / section / aside', 'full', '語意區塊'],
    ['strong / em / code / pre', 'full', '行內強調與程式碼'],
    ['blockquote / hr / br', 'full', '引言、分隔線、換行'],
    ['details / summary', 'partial', '可展開收合，樣式簡化'],
    ['mark / small / sub / sup', 'full', '標記與小字'],
    ['link rel=stylesheet', 'full', '載入 kavalan:// 語料庫 CSS'],
    ['script src / script', 'full', '載入語料庫 JS 或行內腳本'],
    ['canvas', 'none', '頁面內不支援，請用 DOM 繪圖'],
    ['iframe / video / audio', 'none', '不支援嵌入媒體'],
    ['svg', 'partial', '僅基本形狀，複雜路徑簡化']
  ];

  var DOC_CSS_PROPS = [
    ['color / background', 'full', '含線性漸層背景'],
    ['font-size / font-weight', 'full', 'px 與相對單位'],
    ['font-family', 'partial', '對應系統字體群'],
    ['text-align / line-height', 'full', '左右置中與行高'],
    ['margin / padding', 'full', '含 auto 置中'],
    ['border / border-radius', 'full', '邊框與圓角'],
    ['width / height / max-width', 'full', 'px 與 %'],
    ['display: block/inline', 'full', '基本盒模型'],
    ['display: flex', 'full', 'row/column、gap、justify、align、wrap'],
    ['display: table', 'full', '表格版面'],
    ['display: grid', 'none', '請改用 flex 或 table'],
    ['position: static/relative', 'full', '相對定位'],
    ['position: absolute/fixed', 'partial', '相對最近定位祖先'],
    ['transform', 'none', '不支援變形'],
    ['transition / animation', 'partial', '僅簡單屬性過渡（示意）'],
    ['box-shadow', 'partial', '單層陰影'],
    ['opacity / visibility', 'full', '透明與可見性'],
    ['overflow', 'partial', 'hidden 與 auto 捲動'],
    ['cursor', 'partial', 'pointer 等常用值'],
    ['@media', 'partial', '寬度條件查詢'],
    ['CSS 變數 var()', 'partial', '繼承與 fallback']
  ];

  var DOC_JS_FEATURES = [
    ['var / let / const', 'full', '區塊作用域支援'],
    ['function / 閉包', 'full', '一級函式與閉包'],
    ['箭頭函式', 'partial', '簡式與完整式皆可'],
    ['陣列 / 物件字面值', 'full', '含巢狀'],
    ['字串模板 `...${}`', 'partial', '插值支援'],
    ['if / for / while / switch', 'full', '流程控制'],
    ['try / catch', 'full', '例外處理'],
    ['Math / JSON / Date', 'full', '常用內建物件'],
    ['document.getElementById', 'full', 'DOM 查詢'],
    ['querySelector(All)', 'partial', '標籤、class、id、後代'],
    ['addEventListener', 'full', 'click、input、submit 等'],
    ['textContent / innerHTML', 'full', '讀寫內容'],
    ['element.style', 'full', '行內樣式讀寫'],
    ['setTimeout / setInterval', 'full', '計時器'],
    ['localStorage', 'full', '同源持久化'],
    ['fetch(kavalan://…)', 'partial', '僅語料庫資源，如 api/status.json'],
    ['Promise / async', 'partial', '基本鏈式呼叫'],
    ['class', 'partial', '建構子與方法'],
    ['模組 import/export', 'none', '頁面腳本為 classic script'],
    ['WebGL / Canvas 2D', 'none', '頁面內不支援']
  ];

  var HELP_SHORTCUTS = [
    ['Ctrl/⌘ + L', '聚焦網址列'],
    ['Ctrl/⌘ + T', '開啟新分頁'],
    ['Ctrl/⌘ + W', '關閉目前分頁'],
    ['Ctrl/⌘ + R / F5', '重新載入頁面'],
    ['Alt + ← / →', '上一頁 / 下一頁'],
    ['Ctrl/⌘ + F', '在頁面中尋找'],
    ['Ctrl/⌘ + D', '加入書籤'],
    ['Ctrl/⌘ + + / − / 0', '放大 / 縮小 / 還原字級'],
    ['F12', '開啟開發者工具'],
    ['Esc', '停止載入 / 關閉對話框']
  ];

  var HELP_FAQ = [
    { q: 'WhiskyBoss Web 是真的網路嗎？',
      a: '不是。所有頁面都是本機語料庫的虛構示意內容，以 kavalan:// 協定載入，不連外、不追蹤。新聞、商品、天氣、信件皆為示意。' },
    { q: '為什麼有些 CSS 沒有效果？',
      a: '引擎只支援子集：flex 與 table 版面、常用顏色與間距。grid、transform、canvas 不支援，詳見 kavalan://docs 的支援表。' },
    { q: '購物車和論壇回文存在哪裡？',
      a: '存在瀏覽器的 localStorage，同一台裝置會保留。清除瀏覽資料後會消失，也不會上傳到任何伺服器。' },
    { q: '搜尋是怎麼排名的？',
      a: '標題命中權重最高，其次關鍵字與內文出現次數；中文以雙字詞切分。結果頁會標示命中詞並附摘要片段。' },
    { q: '輸入 http:// 開頭的 kavalan 網址會怎樣？',
      a: '會自動轉址到 kavalan:// 的 canonical 網址，www. 前綴與舊別名（如 kavalan://store）也會收斂。' },
    { q: '可以看頁面原始碼嗎？',
      a: '可以，網址前加 view-source:（由瀏覽器 runtime 處理），或用 F12 開發者工具檢視 DOM 與樣式。' },
    { q: '天氣預報準嗎？',
      a: '不準，它是依城市與日期 deterministic 產生的示意資料，同一天查同一城市結果相同。真實天氣請查官方氣象單位。' },
    { q: '商店真的會出貨嗎？',
      a: '不會。本站不販售真實商品、不收取款項，結帳表單僅供練習。涉及酒類書籍時請注意：未滿十八歲禁止飲酒。' }
  ];

  var GAMES = [
    { id: 'guess', path: 'games/guess', title: '猜數字', icon: '🎯',
      desc: '一到一百之間，系統想了一個數。用最少次數猜中它，歷史紀錄會幫你縮小範圍。',
      skills: '邏輯推理' },
    { id: 'memory', path: 'games/memory', title: '記憶翻牌', icon: '🃏',
      desc: '十六張牌、八對圖案。翻開兩張相同就配對成功，挑戰最少步數與最快時間。',
      skills: '記憶力' },
    { id: 'reaction', path: 'games/reaction', title: '反應速度', icon: '⚡',
      desc: '等畫面變綠的瞬間立刻點擊，測你的反應毫秒數。太早點會判犯規重來。',
      skills: '反應力' }
  ];

  /* ================================================================
   * 十一、資料查詢輔助（產生器共用）
   * ================================================================ */

  function byId(arr, id) {
    for (var i = 0; i < arr.length; i++) {
      if (String(arr[i].id) === String(id)) return arr[i];
    }
    return null;
  }

  function newsByCategory(cat) {
    if (!cat || cat === '全部') return NEWS.slice();
    return NEWS.filter(function (n) { return n.category === cat; });
  }

  // 相關新聞：同分類 + 共同標籤計分，取前 k 名。
  function relatedNews(article, k) {
    return NEWS.filter(function (n) { return n.id !== article.id; })
      .map(function (n) {
        var score = n.category === article.category ? 2 : 0;
        for (var i = 0; i < n.tags.length; i++) {
          if (article.tags.indexOf(n.tags[i]) >= 0) score += 3;
        }
        return { item: n, score: score };
      })
      .filter(function (x) { return x.score > 0; })
      .sort(function (a, b) { return b.score - a.score; })
      .slice(0, k || 3)
      .map(function (x) { return x.item; });
  }

  function wikiBySlug(slug) {
    for (var i = 0; i < WIKI.length; i++) {
      if (WIKI[i].slug === slug) return WIKI[i];
    }
    return null;
  }

  function relatedProducts(product, k) {
    return PRODUCTS.filter(function (p) { return p.id !== product.id; })
      .map(function (p) {
        var score = p.category === product.category ? 2 : 0;
        for (var i = 0; i < p.tags.length; i++) {
          if (product.tags.indexOf(p.tags[i]) >= 0) score += 2;
        }
        score += p.rating / 10;
        return { item: p, score: score };
      })
      .sort(function (a, b) { return b.score - a.score; })
      .slice(0, k || 4)
      .map(function (x) { return x.item; });
  }

  function boardById(id) { return byId(FORUM_BOARDS, id); }

  function threadsByBoard(boardId) {
    var list = boardId
      ? FORUM_THREADS.filter(function (t) { return t.board === boardId; })
      : FORUM_THREADS.slice();
    return list.sort(function (a, b) {
      if (!!b.pinned !== !!a.pinned) return b.pinned ? 1 : -1;
      return a.date < b.date ? 1 : -1;
    });
  }

  function threadStats(t) {
    var last = t.posts[t.posts.length - 1];
    return {
      replies: t.posts.length - 1,
      lastAuthor: last ? last.author : t.author,
      lastDate: last ? last.date : t.date
    };
  }

  function corpusStats() {
    return {
      news: NEWS.length,
      wiki: WIKI.length,
      products: PRODUCTS.length,
      boards: FORUM_BOARDS.length,
      threads: FORUM_THREADS.length,
      posts: sumBy(FORUM_THREADS, function (t) { return t.posts.length; }),
      mails: MAILS.length,
      cities: WEATHER_CITIES.length,
      games: GAMES.length
    };
  }

  /* ================================================================
   * 十二、共用樣板：pageShell / header / footer / 卡片元件
   * 所有頁面 <link> 共用 site.css、<script src> 共用 site.js，
   * 順便練習引擎的子資源載入。
   * ================================================================ */

  function navHtml(activePath) {
    var links = NAV.map(function (n) {
      var active = activePath === n.path ||
        (activePath && activePath.indexOf(n.path + '/') === 0);
      return '<a class="nav-link' + (active ? ' nav-active' : '') +
        '" href="kavalan://' + n.path + '">' + n.icon + ' ' + esc(n.label) + '</a>';
    }).join('');
    return '<header class="site-header">' +
      '<div class="header-inner">' +
        '<a class="brand" href="kavalan://home">🌐 ' + SITE_NAME + '</a>' +
        '<form class="header-search" action="kavalan://search" method="get">' +
          '<input type="text" name="q" placeholder="搜尋 WhiskyBoss Web…" aria-label="站內搜尋">' +
          '<button type="submit">搜尋</button>' +
        '</form>' +
        '<a class="cart-link" href="kavalan://shop/cart">🛒 購物車 <span id="cart-count" class="badge">0</span></a>' +
      '</div>' +
      '<nav class="site-nav">' + links + '</nav>' +
    '</header>';
  }

  function footerHtml() {
    return '<footer class="site-footer">' +
      '<div class="footer-inner">' +
        '<p><strong>' + SITE_NAME + '</strong> — ' + esc(SITE_TAGLINE) + '。</p>' +
        '<p class="footer-links">' +
          '<a href="kavalan://about">關於</a> · ' +
          '<a href="kavalan://help">說明</a> · ' +
          '<a href="kavalan://docs">引擎文件</a> · ' +
          '<a href="kavalan://sitemap">網站地圖</a> · ' +
          '<a href="kavalan://assets/robots.txt">robots.txt</a> · ' +
          '<a href="kavalan://api/status.json">status.json</a>' +
        '</p>' +
        '<p class="disclaimer">本站所有新聞、商品、天氣、信件與討論皆為虛構示意內容，' +
          '不構成醫療、財務或投資建議。涉及酒類內容：未滿十八歲禁止飲酒。</p>' +
        '<p class="copyright">© 2026 WhiskyBoss Web（示意）· 語料庫時間 ' + CORPUS_NOW + '</p>' +
      '</div>' +
    '</footer>';
  }

  // opts: {title, active, body, extraHead, extraScript, wide}
  function pageShell(opts) {
    return '<!DOCTYPE html>\n<html lang="zh-TW">\n<head>\n' +
      '<meta charset="utf-8">\n' +
      '<title>' + esc(opts.title) + ' — ' + SITE_NAME + '</title>\n' +
      '<link rel="stylesheet" href="kavalan://assets/site.css">\n' +
      (opts.extraHead || '') +
      '</head>\n<body>\n' +
      navHtml(opts.active || '') +
      '<main class="page' + (opts.wide ? ' page-wide' : '') + '">\n' +
      opts.body +
      '\n</main>\n' +
      footerHtml() +
      '<button id="back-top" class="back-top" type="button">↑ 回到頂部</button>\n' +
      '<div id="toast" class="toast" role="status"></div>\n' +
      '<script src="kavalan://assets/site.js"></script>\n' +
      (opts.extraScript ? '<script>\n' + opts.extraScript + '\n</script>\n' : '') +
      '</body>\n</html>';
  }

  function crumbs(items) {
    // items: [[label, pathOrNull], ...]
    var parts = items.map(function (it, i) {
      if (it[1] && i < items.length - 1) {
        return '<a href="kavalan://' + it[1] + '">' + esc(it[0]) + '</a>';
      }
      return '<span>' + esc(it[0]) + '</span>';
    });
    return '<nav class="crumbs">' + parts.join(' <span class="crumb-sep">›</span> ') + '</nav>';
  }

  function tagChips(tags, basePath) {
    return '<span class="tags">' + tags.map(function (t) {
      var href = basePath
        ? 'kavalan://' + basePath + '?q=' + encodeURIComponent(t)
        : 'kavalan://search?q=' + encodeURIComponent(t);
      return '<a class="tag" href="' + href + '">' + esc(t) + '</a>';
    }).join(' ') + '</span>';
  }

  function categoryTabs(categories, active, basePath, param) {
    var all = ['全部'].concat(categories);
    return '<div class="tabs">' + all.map(function (c) {
      var href = 'kavalan://' + basePath +
        (c === '全部' ? '' : '?' + param + '=' + encodeURIComponent(c));
      return '<a class="tab' + (c === active ? ' tab-active' : '') +
        '" href="' + href + '">' + esc(c) + '</a>';
    }).join('') + '</div>';
  }

  function pagination(basePath, page, totalPages, extraQuery) {
    if (totalPages <= 1) return '';
    var q = extraQuery || {};
    function link(p, label, cls) {
      var obj = {};
      for (var k in q) obj[k] = q[k];
      if (p > 1) obj.page = p;
      return '<a class="page-link ' + (cls || '') + '" href="kavalan://' +
        basePath + buildQuery(obj) + '">' + label + '</a>';
    }
    var out = '<nav class="pagination">';
    if (page > 1) out += link(page - 1, '← 上一頁');
    for (var p = 1; p <= totalPages; p++) {
      if (p === page) out += '<span class="page-link page-current">' + p + '</span>';
      else out += link(p, String(p));
    }
    if (page < totalPages) out += link(page + 1, '下一頁 →');
    return out + '</nav>';
  }

  function paginate(arr, page, perPage) {
    var totalPages = Math.max(1, Math.ceil(arr.length / perPage));
    var p = clamp(Math.floor(page) || 1, 1, totalPages);
    return {
      items: arr.slice((p - 1) * perPage, p * perPage),
      page: p,
      totalPages: totalPages,
      total: arr.length
    };
  }

  function articleCard(n) {
    return '<article class="card article-card">' +
      '<div class="card-icon">' + n.icon + '</div>' +
      '<div class="card-body">' +
        '<p class="card-meta"><span class="chip">' + esc(n.category) + '</span> ' +
          esc(fmtDate(n.date)) + ' · ' + esc(relTime(n.date, CORPUS_NOW)) + '</p>' +
        '<h3><a href="kavalan://news/article/' + n.id + '">' + esc(n.title) + '</a></h3>' +
        '<p>' + esc(n.summary) + '</p>' +
        '<p class="card-meta">作者：' + esc(n.author) + ' ' + tagChips(n.tags) + '</p>' +
      '</div>' +
    '</article>';
  }

  function productCard(p) {
    var off = p.oldPrice > p.price
      ? '<span class="chip chip-sale">-' +
        Math.round((1 - p.price / p.oldPrice) * 100) + '%</span> '
      : '';
    var stockNote = p.stock <= 10
      ? '<span class="stock-low">僅剩 ' + p.stock + ' 件</span>'
      : '<span class="stock-ok">庫存充足</span>';
    return '<article class="card product-card" data-category="' + escAttr(p.category) +
      '" data-price="' + p.price + '" data-rating="' + p.rating +
      '" data-name="' + escAttr(p.name) + '">' +
      '<div class="product-icon">' + p.icon + '</div>' +
      '<p class="card-meta">' + off + '<span class="chip">' + esc(p.category) + '</span></p>' +
      '<h3><a href="kavalan://shop/product/' + p.id + '">' + esc(p.name) + '</a></h3>' +
      '<p class="rating">' + stars(p.rating) + ' ' + p.rating.toFixed(1) +
        '（' + p.reviews + ' 則評價）</p>' +
      '<p class="price">' + fmtMoney(p.price) +
        (p.oldPrice > p.price ? ' <s>' + fmtMoney(p.oldPrice) + '</s>' : '') + '</p>' +
      '<p class="card-meta">' + stockNote + '</p>' +
      '<button type="button" class="btn btn-primary add-cart" data-id="' + p.id +
        '">加入購物車</button>' +
    '</article>';
  }

  function threadRow(t) {
    var board = boardById(t.board);
    var st = threadStats(t);
    return '<tr>' +
      '<td>' + (t.pinned ? '📌 ' : '') +
        '<a href="kavalan://forum/thread/' + t.id + '">' + esc(t.title) + '</a>' +
        '<div class="card-meta">' + (board ? board.icon + ' ' + esc(board.name) : '') +
        ' · ' + esc(t.author) + ' 發表於 ' + esc(fmtDateTime(t.date)) + '</div></td>' +
      '<td class="num">' + st.replies + '</td>' +
      '<td class="num">' + fmtNum(t.views) + '</td>' +
      '<td>' + esc(st.lastAuthor) + '<div class="card-meta">' +
        esc(relTime(st.lastDate, CORPUS_NOW)) + '</div></td>' +
    '</tr>';
  }

  function infoTable(pairs, cls) {
    return '<table class="' + (cls || 'info-table') + '"><tbody>' +
      pairs.map(function (kv) {
        return '<tr><th>' + esc(kv[0]) + '</th><td>' + esc(kv[1]) + '</td></tr>';
      }).join('') +
    '</tbody></table>';
  }

  function supportBadge(level) {
    if (level === 'full') return '<span class="badge badge-ok">完整</span>';
    if (level === 'partial') return '<span class="badge badge-warn">部分</span>';
    return '<span class="badge badge-no">不支援</span>';
  }

  function supportTable(rows) {
    return '<table class="data-table"><thead><tr><th>項目</th><th>支援</th><th>說明</th></tr></thead><tbody>' +
      rows.map(function (r) {
        return '<tr><td><code>' + esc(r[0]) + '</code></td><td>' + supportBadge(r[1]) +
          '</td><td>' + esc(r[2]) + '</td></tr>';
      }).join('') +
    '</tbody></table>';
  }

  function supportSummary(rows) {
    var full = 0, partial = 0, none = 0;
    rows.forEach(function (r) {
      if (r[1] === 'full') full++;
      else if (r[1] === 'partial') partial++;
      else none++;
    });
    return { full: full, partial: partial, none: none, total: rows.length };
  }

  /* ================================================================
   * 十三、共用資產：site.css（所有頁面 <link> 載入）
   * 只用引擎支援的 CSS 子集：flex/table、顏色、間距、邊框、漸層。
   * ================================================================ */

  var SITE_CSS = [
    '/* WhiskyBoss Web 共用樣式（示意站台） */',
    '* { box-sizing: border-box; }',
    'body { margin: 0; font-family: sans-serif; color: #1f2937; background: #f3f4f6; line-height: 1.6; }',
    'a { color: #1d4ed8; text-decoration: none; }',
    'a:hover { text-decoration: underline; }',
    'h1 { font-size: 28px; margin: 8px 0 12px; }',
    'h2 { font-size: 22px; margin: 24px 0 10px; border-bottom: 2px solid #e5e7eb; padding-bottom: 6px; }',
    'h3 { font-size: 17px; margin: 6px 0; }',
    'p { margin: 8px 0; }',
    'code { background: #eef2ff; padding: 1px 5px; border-radius: 4px; font-family: monospace; }',
    'pre { background: #111827; color: #e5e7eb; padding: 14px; border-radius: 8px; overflow: auto; }',
    'pre code { background: transparent; color: inherit; padding: 0; }',
    'mark { background: #fde68a; padding: 0 2px; border-radius: 2px; }',
    '.site-header { background: linear-gradient(90deg, #1e3a8a, #0f766e); color: #ffffff; }',
    '.header-inner { display: flex; flex-direction: row; align-items: center; gap: 16px; max-width: 1080px; margin: 0 auto; padding: 12px 16px; }',
    '.brand { color: #ffffff; font-size: 22px; font-weight: bold; }',
    '.brand:hover { text-decoration: none; }',
    '.header-search { display: flex; flex-direction: row; gap: 6px; flex: 1; }',
    '.header-search input { flex: 1; padding: 7px 10px; border: 1px solid #93c5fd; border-radius: 6px; font-size: 15px; }',
    '.header-search button { padding: 7px 14px; border: 0; border-radius: 6px; background: #f59e0b; color: #111827; font-weight: bold; cursor: pointer; }',
    '.cart-link { color: #ffffff; font-weight: bold; }',
    '.badge { background: #dc2626; color: #ffffff; border-radius: 10px; padding: 0 7px; font-size: 13px; }',
    '.badge-ok { background: #047857; }',
    '.badge-warn { background: #b45309; }',
    '.badge-no { background: #6b7280; }',
    '.site-nav { display: flex; flex-direction: row; flex-wrap: wrap; gap: 4px; max-width: 1080px; margin: 0 auto; padding: 0 12px 10px; }',
    '.nav-link { color: #dbeafe; padding: 5px 11px; border-radius: 14px; font-size: 15px; }',
    '.nav-link:hover { background: #1e40af; text-decoration: none; }',
    '.nav-active { background: #ffffff; color: #1e3a8a; font-weight: bold; }',
    '.page { max-width: 1080px; margin: 0 auto; padding: 18px 16px 32px; }',
    '.page-wide { max-width: 1240px; }',
    '.site-footer { background: #111827; color: #d1d5db; margin-top: 24px; }',
    '.footer-inner { max-width: 1080px; margin: 0 auto; padding: 22px 16px; }',
    '.footer-links a { color: #93c5fd; }',
    '.disclaimer { font-size: 13px; color: #9ca3af; }',
    '.copyright { font-size: 13px; color: #6b7280; }',
    '.crumbs { font-size: 14px; color: #6b7280; margin-bottom: 10px; }',
    '.crumb-sep { color: #9ca3af; }',
    '.hero { background: linear-gradient(120deg, #1e3a8a, #0f766e); color: #ffffff; border-radius: 14px; padding: 28px 24px; margin-bottom: 18px; }',
    '.hero h1 { color: #ffffff; margin-top: 0; }',
    '.hero p { color: #dbeafe; }',
    '.hero-search { display: flex; flex-direction: row; gap: 8px; margin-top: 14px; }',
    '.hero-search input { flex: 1; padding: 11px 14px; font-size: 17px; border: 0; border-radius: 8px; }',
    '.hero-search button { padding: 11px 22px; font-size: 17px; border: 0; border-radius: 8px; background: #f59e0b; font-weight: bold; cursor: pointer; }',
    '.clock { font-size: 15px; color: #bfdbfe; }',
    '.shortcut-grid { display: flex; flex-direction: row; flex-wrap: wrap; gap: 12px; }',
    '.shortcut { display: block; width: 160px; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 14px; color: #1f2937; }',
    '.shortcut:hover { border-color: #93c5fd; text-decoration: none; }',
    '.shortcut .s-icon { font-size: 30px; }',
    '.shortcut .s-title { font-weight: bold; margin: 6px 0 2px; }',
    '.shortcut .s-desc { font-size: 13px; color: #6b7280; }',
    '.shortcut .s-bar { height: 5px; border-radius: 3px; margin-bottom: 10px; }',
    '.columns { display: flex; flex-direction: row; gap: 18px; align-items: flex-start; }',
    '.col-main { flex: 2; }',
    '.col-side { flex: 1; }',
    '.panel { background: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 16px; margin-bottom: 16px; }',
    '.panel h2 { margin-top: 0; }',
    '.card { background: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 14px 16px; margin-bottom: 12px; }',
    '.article-card { display: flex; flex-direction: row; gap: 14px; }',
    '.card-icon { font-size: 36px; }',
    '.card-body { flex: 1; }',
    '.card-meta { font-size: 13px; color: #6b7280; }',
    '.chip { background: #e0e7ff; color: #3730a3; border-radius: 10px; padding: 1px 9px; font-size: 13px; font-weight: bold; }',
    '.chip-sale { background: #fee2e2; color: #b91c1c; }',
    '.tag { background: #f3f4f6; border: 1px solid #e5e7eb; border-radius: 10px; padding: 0 8px; font-size: 13px; color: #374151; }',
    '.tabs { display: flex; flex-direction: row; flex-wrap: wrap; gap: 8px; margin: 12px 0; }',
    '.tab { background: #ffffff; border: 1px solid #d1d5db; border-radius: 16px; padding: 5px 14px; color: #374151; }',
    '.tab-active { background: #1d4ed8; color: #ffffff; border-color: #1d4ed8; font-weight: bold; }',
    '.pagination { display: flex; flex-direction: row; gap: 6px; margin: 16px 0; }',
    '.page-link { background: #ffffff; border: 1px solid #d1d5db; border-radius: 6px; padding: 4px 11px; color: #374151; }',
    '.page-current { background: #1d4ed8; color: #ffffff; font-weight: bold; }',
    '.btn { display: inline-block; padding: 8px 16px; border-radius: 8px; border: 1px solid #d1d5db; background: #ffffff; color: #1f2937; cursor: pointer; font-size: 15px; }',
    '.btn-primary { background: #1d4ed8; color: #ffffff; border-color: #1d4ed8; font-weight: bold; }',
    '.btn-danger { background: #dc2626; color: #ffffff; border-color: #dc2626; }',
    '.btn-small { padding: 3px 10px; font-size: 14px; }',
    '.product-grid { display: flex; flex-direction: row; flex-wrap: wrap; gap: 14px; }',
    '.product-card { width: 240px; margin-bottom: 0; }',
    '.product-icon { font-size: 52px; text-align: center; padding: 10px 0; background: #f9fafb; border-radius: 10px; }',
    '.price { font-size: 20px; font-weight: bold; color: #b91c1c; }',
    '.price s { color: #9ca3af; font-size: 15px; font-weight: normal; }',
    '.rating { color: #d97706; font-size: 14px; }',
    '.stock-low { color: #b91c1c; font-weight: bold; }',
    '.stock-ok { color: #047857; }',
    '.toolbar { display: flex; flex-direction: row; flex-wrap: wrap; gap: 10px; align-items: center; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 12px 14px; margin-bottom: 14px; }',
    '.toolbar label { font-size: 14px; color: #4b5563; }',
    '.toolbar select, .toolbar input { padding: 6px 9px; border: 1px solid #d1d5db; border-radius: 6px; font-size: 15px; }',
    '.data-table { width: 100%; border-collapse: collapse; background: #ffffff; }',
    '.data-table th, .data-table td { border: 1px solid #e5e7eb; padding: 9px 11px; text-align: left; }',
    '.data-table th { background: #eef2ff; }',
    '.data-table .num { text-align: right; }',
    '.info-table { border-collapse: collapse; width: 100%; }',
    '.info-table th, .info-table td { border: 1px solid #e5e7eb; padding: 7px 10px; text-align: left; }',
    '.info-table th { background: #f9fafb; width: 34%; }',
    '.infobox { float: right; width: 280px; background: #ffffff; border: 1px solid #d1d5db; border-radius: 12px; padding: 14px; margin: 0 0 14px 18px; }',
    '.infobox .ib-icon { font-size: 44px; text-align: center; }',
    '.infobox h3 { text-align: center; }',
    '.toc { background: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 12px 18px; margin: 14px 0; }',
    '.toc ol { margin: 6px 0; padding-left: 22px; }',
    '.article-body p { font-size: 17px; margin: 14px 0; }',
    '.lead { font-size: 18px; color: #374151; }',
    '.post { background: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 14px 16px; margin-bottom: 12px; }',
    '.post-head { display: flex; flex-direction: row; gap: 10px; align-items: center; border-bottom: 1px solid #f3f4f6; padding-bottom: 8px; margin-bottom: 8px; }',
    '.avatar { width: 38px; height: 38px; border-radius: 19px; background: #1d4ed8; color: #ffffff; text-align: center; font-size: 18px; line-height: 38px; font-weight: bold; }',
    '.form-row { margin-bottom: 14px; }',
    '.form-row label { display: block; font-weight: bold; margin-bottom: 5px; }',
    '.form-row input, .form-row textarea, .form-row select { width: 100%; padding: 9px 11px; border: 1px solid #d1d5db; border-radius: 8px; font-size: 16px; }',
    '.form-error { color: #b91c1c; font-size: 14px; }',
    '.form-ok { color: #047857; font-weight: bold; }',
    '.mail-layout { display: flex; flex-direction: row; gap: 16px; align-items: flex-start; }',
    '.mail-list { flex: 1; }',
    '.mail-pane { flex: 1; }',
    '.mail-item { background: #ffffff; border: 1px solid #e5e7eb; border-radius: 10px; padding: 11px 13px; margin-bottom: 8px; cursor: pointer; }',
    '.mail-item:hover { border-color: #93c5fd; }',
    '.mail-unread { border-left: 5px solid #1d4ed8; }',
    '.mail-subject { font-weight: bold; }',
    '.weather-now { display: flex; flex-direction: row; gap: 18px; align-items: center; }',
    '.weather-icon { font-size: 72px; }',
    '.weather-temp { font-size: 52px; font-weight: bold; }',
    '.forecast { display: flex; flex-direction: row; flex-wrap: wrap; gap: 10px; }',
    '.forecast-day { width: 128px; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 12px; text-align: center; }',
    '.forecast-day .f-icon { font-size: 34px; }',
    '.game-board { display: flex; flex-direction: row; flex-wrap: wrap; gap: 10px; max-width: 480px; }',
    '.memory-card { width: 100px; height: 100px; font-size: 44px; border-radius: 12px; border: 2px solid #1d4ed8; background: #1e3a8a; color: #ffffff; cursor: pointer; }',
    '.memory-open { background: #ffffff; color: #1f2937; }',
    '.memory-done { background: #d1fae5; border-color: #047857; }',
    '.reaction-box { height: 260px; border-radius: 14px; background: #9ca3af; color: #ffffff; font-size: 26px; font-weight: bold; text-align: center; line-height: 260px; cursor: pointer; }',
    '.reaction-wait { background: #dc2626; }',
    '.reaction-go { background: #059669; }',
    '.search-result { background: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 14px 16px; margin-bottom: 12px; }',
    '.search-url { color: #047857; font-size: 14px; }',
    '.empty { text-align: center; padding: 42px 16px; color: #6b7280; }',
    '.empty .e-icon { font-size: 56px; }',
    '.toast { position: fixed; left: 50%; bottom: 28px; background: #111827; color: #ffffff; padding: 10px 20px; border-radius: 22px; font-size: 15px; visibility: hidden; }',
    '.toast-show { visibility: visible; }',
    '.back-top { position: fixed; right: 18px; bottom: 18px; padding: 8px 14px; border-radius: 18px; border: 1px solid #d1d5db; background: #ffffff; cursor: pointer; visibility: hidden; }',
    '.back-top-show { visibility: visible; }',
    '.stat-row { display: flex; flex-direction: row; flex-wrap: wrap; gap: 12px; }',
    '.stat { flex: 1; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 14px; text-align: center; }',
    '.stat .s-num { font-size: 30px; font-weight: bold; color: #1d4ed8; }',
    '.notice { background: #fffbeb; border: 1px solid #fcd34d; border-radius: 10px; padding: 12px 14px; margin: 14px 0; }',
    '.notice-info { background: #eff6ff; border-color: #93c5fd; }',
    '.qty-btn { width: 30px; height: 30px; border-radius: 15px; border: 1px solid #d1d5db; background: #ffffff; cursor: pointer; font-size: 16px; }',
    '.total-row { display: flex; flex-direction: row; justify-content: space-between; padding: 6px 0; }',
    '.total-grand { font-size: 21px; font-weight: bold; border-top: 2px solid #e5e7eb; margin-top: 8px; padding-top: 10px; }',
    'body.theme-dark { background: #111827; color: #e5e7eb; }',
    'body.theme-dark .panel, body.theme-dark .card, body.theme-dark .post, body.theme-dark .shortcut { background: #1f2937; border-color: #374151; color: #e5e7eb; }',
    'body.theme-dark .data-table { background: #1f2937; }',
    'body.theme-dark a { color: #93c5fd; }'
  ].join('\n');

  /* ================================================================
   * 十四、共用資產：site.js（所有頁面 <script src> 載入）
   * 提供 window.KavalanSite：購物車、toast、時鐘、主題偏好。
   * 注意：這段是「頁面腳本」字串，執行於引擎的 JS 子集，
   * 因此避免箭頭函式與模板字串等進階語法。
   * ================================================================ */

  var SITE_JS = [
    '/* WhiskyBoss Web 共用腳本（示意站台） */',
    '(function () {',
    '  var CART_KEY = "kavalan-cart";',
    '  var PREF_KEY = "kavalan-prefs";',
    '',
    '  function readJSON(key, fallback) {',
    '    try {',
    '      var raw = localStorage.getItem(key);',
    '      return raw ? JSON.parse(raw) : fallback;',
    '    } catch (e) { return fallback; }',
    '  }',
    '  function writeJSON(key, value) {',
    '    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}',
    '  }',
    '',
    '  function getCart() { return readJSON(CART_KEY, []); }',
    '  function saveCart(cart) { writeJSON(CART_KEY, cart); updateCartBadge(); }',
    '  function cartCount() {',
    '    var cart = getCart(), n = 0;',
    '    for (var i = 0; i < cart.length; i++) n += cart[i].qty;',
    '    return n;',
    '  }',
    '  function addToCart(id, qty) {',
    '    var cart = getCart();',
    '    qty = qty || 1;',
    '    for (var i = 0; i < cart.length; i++) {',
    '      if (cart[i].id === id) { cart[i].qty += qty; saveCart(cart); return cart; }',
    '    }',
    '    cart.push({ id: id, qty: qty });',
    '    saveCart(cart);',
    '    return cart;',
    '  }',
    '  function updateCartBadge() {',
    '    var el = document.getElementById("cart-count");',
    '    if (el) el.textContent = String(cartCount());',
    '  }',
    '',
    '  var toastTimer = null;',
    '  function toast(msg) {',
    '    var el = document.getElementById("toast");',
    '    if (!el) return;',
    '    el.textContent = msg;',
    '    el.className = "toast toast-show";',
    '    if (toastTimer) clearTimeout(toastTimer);',
    '    toastTimer = setTimeout(function () { el.className = "toast"; }, 2400);',
    '  }',
    '',
    '  function pad2(n) { return (n < 10 ? "0" : "") + n; }',
    '  function tickClock() {',
    '    var el = document.getElementById("site-clock");',
    '    if (!el) return;',
    '    var d = new Date();',
    '    var days = ["日", "一", "二", "三", "四", "五", "六"];',
    '    el.textContent = d.getFullYear() + " 年 " + (d.getMonth() + 1) + " 月 " +',
    '      d.getDate() + " 日 星期" + days[d.getDay()] + " " +',
    '      pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());',
    '  }',
    '',
    '  function getPrefs() { return readJSON(PREF_KEY, { theme: "light", fontSize: 16 }); }',
    '  function applyPrefs() {',
    '    var prefs = getPrefs();',
    '    if (document.body) {',
    '      document.body.className = prefs.theme === "dark" ? "theme-dark" : "";',
    '      document.body.style.fontSize = prefs.fontSize + "px";',
    '    }',
    '  }',
    '  function savePrefs(prefs) { writeJSON(PREF_KEY, prefs); applyPrefs(); }',
    '',
    '  function bindAddCartButtons() {',
    '    var btns = document.querySelectorAll(".add-cart");',
    '    for (var i = 0; i < btns.length; i++) {',
    '      (function (btn) {',
    '        btn.addEventListener("click", function () {',
    '          var id = Number(btn.getAttribute("data-id"));',
    '          var qtyEl = document.getElementById("qty-input");',
    '          var qty = qtyEl ? Math.max(1, Number(qtyEl.value) || 1) : 1;',
    '          addToCart(id, qty);',
    '          toast("已加入購物車（示意商店）");',
    '        });',
    '      })(btns[i]);',
    '    }',
    '  }',
    '',
    '  function bindBackTop() {',
    '    var btn = document.getElementById("back-top");',
    '    if (!btn) return;',
    '    btn.addEventListener("click", function () {',
    '      if (window.scrollTo) window.scrollTo(0, 0);',
    '    });',
    '    btn.className = "back-top back-top-show";',
    '  }',
    '',
    '  window.KavalanSite = {',
    '    getCart: getCart,',
    '    saveCart: saveCart,',
    '    addToCart: addToCart,',
    '    cartCount: cartCount,',
    '    updateCartBadge: updateCartBadge,',
    '    toast: toast,',
    '    getPrefs: getPrefs,',
    '    savePrefs: savePrefs,',
    '    readJSON: readJSON,',
    '    writeJSON: writeJSON',
    '  };',
    '',
    '  updateCartBadge();',
    '  applyPrefs();',
    '  bindAddCartButtons();',
    '  bindBackTop();',
    '  tickClock();',
    '  setInterval(tickClock, 1000);',
    '})();'
  ].join('\n');

  var ROBOTS_TXT = [
    '# WhiskyBoss Web robots.txt（示意）',
    'User-agent: *',
    'Allow: kavalan://home',
    'Allow: kavalan://news',
    'Allow: kavalan://wiki',
    'Disallow: kavalan://mail',
    'Disallow: kavalan://shop/cart',
    '',
    '# 本站為虛構示意網路，爬蟲請勿當真。',
    'Sitemap: kavalan://sitemap'
  ].join('\n');

  function statusJson() {
    var stats = corpusStats();
    return JSON.stringify({
      service: 'kavalan-web',
      status: 'ok',
      simulated: true,
      note: '示意 API，資料為虛構語料庫統計',
      corpusTime: CORPUS_NOW,
      counts: stats,
      endpoints: [
        'kavalan://home', 'kavalan://news', 'kavalan://wiki',
        'kavalan://shop', 'kavalan://forum', 'kavalan://weather',
        'kavalan://search?q=威士忌', 'kavalan://api/status.json'
      ]
    }, null, 2);
  }

  /* ================================================================
   * 十五、天氣產生邏輯（deterministic 示意預報）
   * 同一城市＋同一日期永遠得到同一預報：種子 = hash(city+date)。
   * ================================================================ */

  function addDays(iso, days) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + days));
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' +
      pad2(d.getUTCDate());
  }

  function forecastDay(city, isoDate) {
    var rand = rng(hashStr(city.id + '@' + isoDate));
    // 依城市降雨傾向挑天氣狀況：rand 越小越晴。
    var r = rand();
    var cond;
    var rainCut = city.rainBias;
    if (r < 0.30 - rainCut * 0.3) cond = WEATHER_CONDITIONS[0];
    else if (r < 0.52 - rainCut * 0.2) cond = WEATHER_CONDITIONS[1];
    else if (r < 0.68) cond = WEATHER_CONDITIONS[2];
    else if (r < 0.78) cond = WEATHER_CONDITIONS[3];
    else if (r < 0.78 + rainCut * 0.35) cond = WEATHER_CONDITIONS[4];
    else if (r < 0.78 + rainCut * 0.55) cond = WEATHER_CONDITIONS[5];
    else cond = WEATHER_CONDITIONS[6];
    var seasonal = Math.round(Math.sin(hashStr(isoDate.slice(0, 7)) % 628 / 100) * 2);
    var high = city.base + cond.tempDelta + seasonal + Math.floor(rand() * 4);
    var low = high - 4 - Math.floor(rand() * 5);
    var rainChance = clamp(cond.rain + Math.floor(rand() * 16) - 8, 0, 100);
    var humidity = clamp(55 + rainChance / 2 + Math.floor(rand() * 14) - 7, 30, 98);
    var wind = 1 + Math.floor(rand() * 6); // 蒲福風級示意
    var uv = cond.name === '晴' ? 7 + Math.floor(rand() * 4)
      : cond.rain >= 60 ? 1 + Math.floor(rand() * 2)
      : 3 + Math.floor(rand() * 4);
    return {
      date: isoDate, weekday: weekdayOf(isoDate),
      condition: cond.name, icon: cond.icon,
      high: high, low: low, rainChance: rainChance,
      humidity: Math.round(humidity), wind: wind, uv: uv
    };
  }

  function forecast(city, startIso, days) {
    var out = [];
    for (var i = 0; i < (days || 7); i++) {
      out.push(forecastDay(city, addDays(startIso, i)));
    }
    return out;
  }

  // 逐時溫度曲線：清晨最低、午後最高，用正弦近似（示意）。
  function hourlyForecast(city, isoDate) {
    var day = forecastDay(city, isoDate);
    var rand = rng(hashStr(city.id + '@' + isoDate + '#hourly'));
    var rows = [];
    for (var h = 0; h < 24; h += 3) {
      var t = (h - 5) / 24 * Math.PI * 2; // 05 時最低、17 時最高附近
      var temp = Math.round(
        (day.high + day.low) / 2 +
        (day.high - day.low) / 2 * Math.sin(t - Math.PI / 2) * -1 +
        (rand() * 2 - 1)
      );
      var rain = clamp(day.rainChance + Math.floor(rand() * 21) - 10, 0, 100);
      rows.push({ hour: h, temp: temp, rainChance: rain, icon: day.icon });
    }
    return rows;
  }

  function uvLabel(uv) {
    if (uv <= 2) return '低量級';
    if (uv <= 5) return '中量級';
    if (uv <= 7) return '高量級';
    if (uv <= 10) return '過量級';
    return '危險級';
  }

  function weatherAdvice(day) {
    var tips = [];
    if (day.rainChance >= 60) tips.push('降雨機率高，記得帶傘');
    else if (day.rainChance >= 30) tips.push('可能有短暫雨，折疊傘備著');
    if (day.high >= 30) tips.push('天氣炎熱，補充水分');
    if (day.low <= 14) tips.push('早晚偏涼，加件外套');
    if (day.uv >= 8) tips.push('紫外線強，注意防曬');
    if (day.wind >= 5) tips.push('風勢較強，騎車小心');
    if (!tips.length) tips.push('天氣穩定，適合出門走走');
    return tips.join('；') + '。（示意建議）';
  }

  function cityById(id) { return byId(WEATHER_CITIES, id) || WEATHER_CITIES[0]; }

  /* ================================================================
   * 十六、首頁產生器
   * ================================================================ */

  function homePage() {
    var stats = corpusStats();
    var today = CORPUS_NOW.slice(0, 10);
    var taipei = cityById('taipei');
    var todayWx = forecastDay(taipei, today);
    var headlines = NEWS.slice(0, 5);
    var featuredWiki = seededPick('home-wiki@' + today, WIKI);
    var hotThreads = FORUM_THREADS.slice()
      .sort(function (a, b) { return b.views - a.views; }).slice(0, 5);
    var picks = PRODUCTS.slice()
      .sort(function (a, b) { return b.rating - a.rating; }).slice(0, 4);

    var shortcuts = SHORTCUTS.map(function (s) {
      return '<a class="shortcut" href="kavalan://' + s.path + '">' +
        '<div class="s-bar" style="background:' + s.color + '"></div>' +
        '<div class="s-icon">' + s.icon + '</div>' +
        '<div class="s-title">' + esc(s.title) + '</div>' +
        '<div class="s-desc">' + esc(s.desc) + '</div></a>';
    }).join('');

    var headlineHtml = headlines.map(function (n) {
      return '<p>' + n.icon + ' <a href="kavalan://news/article/' + n.id + '">' +
        esc(n.title) + '</a><br><span class="card-meta">' +
        '<span class="chip">' + esc(n.category) + '</span> ' +
        esc(relTime(n.date, CORPUS_NOW)) + ' · ' + esc(n.author) + '</span></p>';
    }).join('');

    var hotHtml = hotThreads.map(function (t) {
      var st = threadStats(t);
      return '<p>💬 <a href="kavalan://forum/thread/' + t.id + '">' + esc(t.title) +
        '</a><br><span class="card-meta">' + fmtNum(t.views) + ' 次瀏覽 · ' +
        st.replies + ' 則回覆</span></p>';
    }).join('');

    var body =
      '<section class="hero">' +
        '<h1>🌐 ' + SITE_NAME + '</h1>' +
        '<p>' + esc(SITE_TAGLINE) + '。新聞、維基、商店、論壇、天氣、信箱與遊戲，' +
          '全部由迷你瀏覽器引擎在本機渲染。</p>' +
        '<form class="hero-search" action="kavalan://search" method="get">' +
          '<input type="text" name="q" placeholder="搜尋：威士忌、火車、鍵盤、瀏覽器…" aria-label="搜尋">' +
          '<button type="submit">搜尋</button>' +
        '</form>' +
        '<p class="clock">🕐 <span id="site-clock">載入時鐘中…</span>' +
          '（語料庫時間 ' + CORPUS_NOW + '）</p>' +
      '</section>' +

      '<h2>⭐ 快捷入口</h2><div class="shortcut-grid">' + shortcuts + '</div>' +

      '<div class="columns" style="margin-top:18px">' +
        '<div class="col-main">' +
          '<section class="panel"><h2>📰 今日頭條（示意）</h2>' + headlineHtml +
            '<p><a href="kavalan://news">看全部新聞 →</a></p></section>' +
          '<section class="panel"><h2>🛒 商店精選（示意）</h2>' +
            '<div class="product-grid">' + picks.map(productCard).join('') + '</div>' +
            '<p><a href="kavalan://shop">逛商店 →</a></p></section>' +
        '</div>' +
        '<div class="col-side">' +
          '<section class="panel"><h2>🌤️ 台北天氣（示意）</h2>' +
            '<div class="weather-now"><div class="weather-icon">' + todayWx.icon + '</div>' +
            '<div><div class="weather-temp">' + todayWx.high + '°</div>' +
            '<p>' + esc(todayWx.condition) + ' · ' + todayWx.low + '–' + todayWx.high +
            '°C<br>降雨機率 ' + todayWx.rainChance + '%</p></div></div>' +
            '<p>' + esc(weatherAdvice(todayWx)) + '</p>' +
            '<p><a href="kavalan://weather?city=taipei">七日預報 →</a></p></section>' +
          '<section class="panel"><h2>📚 今日維基</h2>' +
            '<p style="font-size:40px;margin:0">' + featuredWiki.icon + '</p>' +
            '<h3><a href="kavalan://wiki/article/' + featuredWiki.slug + '">' +
              esc(featuredWiki.title) + '</a></h3>' +
            '<p>' + esc(featuredWiki.summary) + '</p>' +
            '<p><a href="kavalan://wiki">維基首頁 →</a></p></section>' +
          '<section class="panel"><h2>🔥 論壇熱門</h2>' + hotHtml +
            '<p><a href="kavalan://forum">進論壇 →</a></p></section>' +
        '</div>' +
      '</div>' +

      '<h2>📊 語料庫一覽</h2><div class="stat-row">' +
        '<div class="stat"><div class="s-num">' + stats.news + '</div>新聞</div>' +
        '<div class="stat"><div class="s-num">' + stats.wiki + '</div>維基條目</div>' +
        '<div class="stat"><div class="s-num">' + stats.products + '</div>商品</div>' +
        '<div class="stat"><div class="s-num">' + stats.threads + '</div>論壇主題</div>' +
        '<div class="stat"><div class="s-num">' + stats.cities + '</div>天氣城市</div>' +
        '<div class="stat"><div class="s-num">' + stats.games + '</div>小遊戲</div>' +
      '</div>' +
      '<div class="notice">ℹ️ 本站為教學示範：所有內容皆為虛構示意資料。' +
        '想知道引擎支援什麼，請看 <a href="kavalan://docs">引擎文件</a>；' +
        '第一次來，請看 <a href="kavalan://help">使用說明</a>。</div>';

    return {
      title: '首頁', favicon: '🏠',
      html: pageShell({ title: '首頁', active: 'home', body: body })
    };
  }

  /* ================================================================
   * 十七、新聞產生器（列表 / 分類 / 文章）
   * ================================================================ */

  function newsListPage(params, query) {
    var cat = query.category || query.cat || '全部';
    if (cat !== '全部' && NEWS_CATEGORIES.indexOf(cat) < 0) cat = '全部';
    var list = newsByCategory(cat);
    var pg = paginate(list, Number(query.page) || 1, 5);
    var counts = groupBy(NEWS, function (n) { return n.category; });

    var sideCats = NEWS_CATEGORIES.map(function (c) {
      return '<p><a href="kavalan://news?category=' + encodeURIComponent(c) + '">' +
        esc(c) + '</a> <span class="card-meta">（' +
        (counts.map[c] ? counts.map[c].length : 0) + ' 篇）</span></p>';
    }).join('');

    var body = crumbs([['首頁', 'home'], ['新聞', null]]) +
      '<h1>📰 WhiskyBoss 新聞</h1>' +
      '<p class="lead">虛構示意新聞，練習列表、分類與分頁。共 ' + NEWS.length + ' 篇。</p>' +
      categoryTabs(NEWS_CATEGORIES, cat, 'news', 'category') +
      '<div class="columns"><div class="col-main">' +
        (pg.items.length ? pg.items.map(articleCard).join('')
          : '<div class="empty"><div class="e-icon">🗞️</div><p>此分類暫無文章。</p></div>') +
        pagination('news', pg.page, pg.totalPages,
          cat === '全部' ? {} : { category: cat }) +
      '</div><div class="col-side">' +
        '<section class="panel"><h2>分類</h2>' + sideCats + '</section>' +
        '<section class="panel"><h2>熱門標籤</h2><p>' +
          tagChips(uniq(NEWS.reduce(function (acc, n) {
            return acc.concat(n.tags);
          }, [])).slice(0, 14)) + '</p></section>' +
      '</div></div>';

    return {
      title: cat === '全部' ? '新聞' : '新聞 · ' + cat, favicon: '📰',
      html: pageShell({ title: '新聞', active: 'news', body: body })
    };
  }

  function newsArticlePage(params) {
    var n = byId(NEWS, params.id);
    if (!n) return null;
    var related = relatedNews(n, 3);
    var idx = NEWS.indexOf(n);
    var prev = NEWS[idx - 1], next = NEWS[idx + 1];

    var body = crumbs([['首頁', 'home'], ['新聞', 'news'],
        [n.category, 'news?category=' + encodeURIComponent(n.category)],
        [truncate(n.title, 18), null]]) +
      '<article class="panel">' +
        '<p><span class="chip">' + esc(n.category) + '</span> ' + tagChips(n.tags) + '</p>' +
        '<h1>' + n.icon + ' ' + esc(n.title) + '</h1>' +
        '<p class="card-meta">作者：' + esc(n.author) + ' · ' +
          esc(fmtDateTime(n.date)) + '（' + esc(relTime(n.date, CORPUS_NOW)) +
          '）· 示意報導</p>' +
        '<p class="lead">' + esc(n.summary) + '</p>' +
        '<div class="article-body">' +
          n.body.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('') +
        '</div>' +
        '<div class="notice">本文為虛構示意內容，不代表真實事件或專業建議。' +
          (n.tags.indexOf('威士忌') >= 0 ? '未滿十八歲禁止飲酒。' : '') + '</div>' +
        '<p>' +
          (prev ? '<a class="btn" href="kavalan://news/article/' + prev.id +
            '">← 上一篇</a> ' : '') +
          (next ? '<a class="btn" href="kavalan://news/article/' + next.id +
            '">下一篇 →</a>' : '') +
        '</p>' +
      '</article>' +
      (related.length
        ? '<h2>相關報導</h2>' + related.map(articleCard).join('')
        : '');

    return {
      title: n.title, favicon: n.icon,
      html: pageShell({ title: n.title, active: 'news', body: body })
    };
  }

  /* ================================================================
   * 十八、維基產生器（索引 / 條目，含 infobox 與目錄錨點）
   * ================================================================ */

  function wikiIndexPage() {
    var featured = seededPick('wiki-featured@' + CORPUS_NOW.slice(0, 10), WIKI);
    var cards = WIKI.map(function (w) {
      return '<article class="card article-card">' +
        '<div class="card-icon">' + w.icon + '</div><div class="card-body">' +
        '<h3><a href="kavalan://wiki/article/' + w.slug + '">' + esc(w.title) +
          '</a></h3>' +
        '<p>' + esc(truncate(w.summary, 90)) + '</p>' +
        '<p class="card-meta">' + w.sections.length + ' 個章節 · ' +
          tagChips(w.keywords.slice(0, 4)) + '</p>' +
        '</div></article>';
    }).join('');

    var body = crumbs([['首頁', 'home'], ['維基', null]]) +
      '<h1>📚 WhiskyBoss 維基</h1>' +
      '<p class="lead">示意百科全書：' + WIKI.length +
        ' 個條目，含資訊框、目錄錨點與交叉連結。</p>' +
      '<section class="panel"><h2>🌟 特色條目：' + featured.icon + ' ' +
        esc(featured.title) + '</h2><p>' + esc(featured.summary) + '</p>' +
        '<p><a class="btn btn-primary" href="kavalan://wiki/article/' +
        featured.slug + '">閱讀條目</a></p></section>' +
      '<h2>全部條目</h2>' + cards;

    return {
      title: '維基', favicon: '📚',
      html: pageShell({ title: '維基', active: 'wiki', body: body })
    };
  }

  function wikiArticlePage(params) {
    var w = wikiBySlug(params.slug);
    if (!w) return null;

    var toc = '<nav class="toc"><strong>目錄</strong><ol>' +
      w.sections.map(function (s, i) {
        return '<li><a href="#sec-' + i + '">' + esc(s.h) + '</a></li>';
      }).join('') +
      '<li><a href="#see-also">參見</a></li></ol></nav>';

    var infobox = '<aside class="infobox">' +
      '<div class="ib-icon">' + w.icon + '</div>' +
      '<h3>' + esc(w.title) + '</h3>' +
      infoTable(w.infobox) +
      '<p class="card-meta">示意資訊框，數據僅供示範。</p></aside>';

    var sections = w.sections.map(function (s, i) {
      return '<h2 id="sec-' + i + '">' + esc(s.h) + '</h2>' +
        s.paras.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('');
    }).join('');

    var seeAlso = w.seeAlso.map(function (slug) {
      var other = wikiBySlug(slug);
      if (!other) return '';
      return '<li>' + other.icon + ' <a href="kavalan://wiki/article/' +
        other.slug + '">' + esc(other.title) + '</a> — ' +
        esc(truncate(other.summary, 50)) + '</li>';
    }).join('');

    var others = WIKI.filter(function (x) { return x.slug !== w.slug; });
    var randomOne = seededPick('wiki-random@' + w.slug, others);

    var body = crumbs([['首頁', 'home'], ['維基', 'wiki'], [w.title, null]]) +
      '<article class="panel">' +
        '<h1>' + w.icon + ' ' + esc(w.title) + '</h1>' +
        '<p class="card-meta">WhiskyBoss 維基示意條目 · 關鍵字：' +
          tagChips(w.keywords) + '</p>' +
        infobox +
        '<p class="lead">' + esc(w.summary) + '</p>' +
        toc + sections +
        '<h2 id="see-also">參見</h2><ul>' + seeAlso + '</ul>' +
        '<div class="notice">本條目為虛構示意內容，非權威資料。' +
          (w.slug === 'whisky' || w.slug === 'coffee'
            ? '涉及酒類時：未滿十八歲禁止飲酒。' : '') + '</div>' +
        '<p><a class="btn" href="kavalan://wiki">← 回維基首頁</a> ' +
          '<a class="btn" href="kavalan://wiki/article/' + randomOne.slug +
          '">🎲 隨機條目：' + esc(randomOne.title) + '</a></p>' +
      '</article>';

    return {
      title: w.title + '（維基）', favicon: w.icon,
      html: pageShell({ title: w.title, active: 'wiki', body: body })
    };
  }

  /* ================================================================
   * 十九、天氣頁產生器
   * ================================================================ */

  function weatherPage(params, query) {
    var city = cityById(query.city || 'taipei');
    var today = CORPUS_NOW.slice(0, 10);
    var days = forecast(city, today, 7);
    var now = days[0];
    var hourly = hourlyForecast(city, today);

    var cityTabs = '<div class="tabs">' + WEATHER_CITIES.map(function (c) {
      return '<a class="tab' + (c.id === city.id ? ' tab-active' : '') +
        '" href="kavalan://weather?city=' + c.id + '">' + esc(c.name) + '</a>';
    }).join('') + '</div>';

    var forecastCards = days.map(function (d, i) {
      return '<div class="forecast-day">' +
        '<p><strong>' + (i === 0 ? '今天' : esc(d.weekday)) + '</strong><br>' +
          '<span class="card-meta">' + esc(fmtDate(d.date)) + '</span></p>' +
        '<div class="f-icon">' + d.icon + '</div>' +
        '<p>' + esc(d.condition) + '</p>' +
        '<p><strong>' + d.low + '–' + d.high + '°C</strong></p>' +
        '<p class="card-meta">💧 ' + d.rainChance + '% · 💨 ' + d.wind + ' 級</p>' +
      '</div>';
    }).join('');

    var hourlyRows = hourly.map(function (h) {
      return '<tr><td>' + pad2(h.hour) + ':00</td><td>' + h.icon + '</td>' +
        '<td class="num">' + h.temp + '°C</td>' +
        '<td class="num">' + h.rainChance + '%</td></tr>';
    }).join('');

    var compareRows = WEATHER_CITIES.map(function (c) {
      var d = forecastDay(c, today);
      return '<tr><td><a href="kavalan://weather?city=' + c.id + '">' +
        esc(c.name) + '</a></td><td>' + d.icon + ' ' + esc(d.condition) +
        '</td><td class="num">' + d.low + '–' + d.high + '°C</td>' +
        '<td class="num">' + d.rainChance + '%</td></tr>';
    }).join('');

    var body = crumbs([['首頁', 'home'], ['天氣', null]]) +
      '<h1>🌤️ 天氣預報（示意）</h1>' +
      '<p class="lead">依城市與日期 deterministic 產生的示意預報，' +
        '同一天查同一城市結果相同。真實天氣請查官方氣象單位。</p>' +
      cityTabs +
      '<form class="toolbar" action="kavalan://weather" method="get">' +
        '<label>選擇城市 <select name="city">' +
          WEATHER_CITIES.map(function (c) {
            return '<option value="' + c.id + '"' +
              (c.id === city.id ? ' selected' : '') + '>' + esc(c.name) + '</option>';
          }).join('') +
        '</select></label><button class="btn btn-primary" type="submit">查詢</button>' +
        '<span class="card-meta">' + esc(city.desc) + '</span>' +
      '</form>' +
      '<section class="panel"><h2>' + esc(city.name) + ' · 今天 ' +
        esc(fmtDate(today)) + '（' + esc(weekdayOf(today)) + '）</h2>' +
        '<div class="weather-now"><div class="weather-icon">' + now.icon + '</div>' +
          '<div><div class="weather-temp">' + now.high + '°C</div>' +
          '<p>' + esc(now.condition) + ' · 低溫 ' + now.low + '°C</p></div>' +
          '<div>' + infoTable([
            ['降雨機率', now.rainChance + '%'],
            ['相對濕度', now.humidity + '%'],
            ['風力', now.wind + ' 級（蒲福示意）'],
            ['紫外線', now.uv + '（' + uvLabel(now.uv) + '）']
          ]) + '</div>' +
        '</div>' +
        '<div class="notice notice-info">🧭 ' + esc(weatherAdvice(now)) + '</div>' +
      '</section>' +
      '<h2>七日預報</h2><div class="forecast">' + forecastCards + '</div>' +
      '<div class="columns" style="margin-top:18px">' +
        '<div class="col-main"><section class="panel"><h2>逐時預報（今天）</h2>' +
          '<table class="data-table"><thead><tr><th>時間</th><th>天氣</th>' +
          '<th>氣溫</th><th>降雨機率</th></tr></thead><tbody>' + hourlyRows +
          '</tbody></table></section></div>' +
        '<div class="col-side"><section class="panel"><h2>各地一覽（今天）</h2>' +
          '<table class="data-table"><thead><tr><th>城市</th><th>天氣</th>' +
          '<th>氣溫</th><th>降雨</th></tr></thead><tbody>' + compareRows +
          '</tbody></table></section></div>' +
      '</div>';

    return {
      title: city.name + '天氣', favicon: now.icon,
      html: pageShell({ title: city.name + '天氣預報', active: 'weather', body: body })
    };
  }

  /* ================================================================
   * 二十、商店產生器（列表篩選排序 / 商品頁 / 購物車）
   * 篩選與排序在頁面 JS 即時進行；購物車存 localStorage。
   * ================================================================ */

  var SHOP_FILTER_JS = [
    '(function () {',
    '  var grid = document.getElementById("product-grid");',
    '  var catSel = document.getElementById("filter-category");',
    '  var sortSel = document.getElementById("sort-by");',
    '  var kwInput = document.getElementById("filter-keyword");',
    '  var countEl = document.getElementById("result-count");',
    '  var emptyEl = document.getElementById("shop-empty");',
    '  if (!grid) return;',
    '  var cards = [];',
    '  var nodes = grid.querySelectorAll(".product-card");',
    '  for (var i = 0; i < nodes.length; i++) cards.push(nodes[i]);',
    '',
    '  function apply() {',
    '    var cat = catSel ? catSel.value : "全部";',
    '    var kw = kwInput ? kwInput.value.replace(/^\\s+|\\s+$/g, "") : "";',
    '    var visible = [];',
    '    for (var i = 0; i < cards.length; i++) {',
    '      var c = cards[i];',
    '      var okCat = cat === "全部" || c.getAttribute("data-category") === cat;',
    '      var okKw = !kw || c.getAttribute("data-name").indexOf(kw) >= 0;',
    '      c.style.display = okCat && okKw ? "" : "none";',
    '      if (okCat && okKw) visible.push(c);',
    '    }',
    '    var mode = sortSel ? sortSel.value : "featured";',
    '    visible.sort(function (a, b) {',
    '      if (mode === "price-asc") return Number(a.getAttribute("data-price")) - Number(b.getAttribute("data-price"));',
    '      if (mode === "price-desc") return Number(b.getAttribute("data-price")) - Number(a.getAttribute("data-price"));',
    '      if (mode === "rating") return Number(b.getAttribute("data-rating")) - Number(a.getAttribute("data-rating"));',
    '      return 0;',
    '    });',
    '    for (var j = 0; j < visible.length; j++) grid.appendChild(visible[j]);',
    '    if (countEl) countEl.textContent = "共 " + visible.length + " 件商品";',
    '    if (emptyEl) emptyEl.style.display = visible.length ? "none" : "";',
    '  }',
    '',
    '  if (catSel) catSel.addEventListener("change", apply);',
    '  if (sortSel) sortSel.addEventListener("change", apply);',
    '  if (kwInput) kwInput.addEventListener("input", apply);',
    '  var reset = document.getElementById("filter-reset");',
    '  if (reset) reset.addEventListener("click", function () {',
    '    if (catSel) catSel.value = "全部";',
    '    if (sortSel) sortSel.value = "featured";',
    '    if (kwInput) kwInput.value = "";',
    '    apply();',
    '  });',
    '  apply();',
    '})();'
  ].join('\n');

  function shopListPage(params, query) {
    var cat = query.category || '全部';
    if (cat !== '全部' && SHOP_CATEGORIES.indexOf(cat) < 0) cat = '全部';
    var onSale = PRODUCTS.filter(function (p) { return p.oldPrice > p.price; });

    var body = crumbs([['首頁', 'home'], ['商店', null]]) +
      '<h1>🛒 WhiskyBoss 商店</h1>' +
      '<p class="lead">虛構示意商店：' + PRODUCTS.length +
        ' 件商品、' + onSale.length + ' 件特價中。不販售真實商品、不收取款項。</p>' +
      '<div class="toolbar">' +
        '<label>分類 <select id="filter-category">' +
          ['全部'].concat(SHOP_CATEGORIES).map(function (c) {
            return '<option value="' + escAttr(c) + '"' +
              (c === cat ? ' selected' : '') + '>' + esc(c) + '</option>';
          }).join('') +
        '</select></label>' +
        '<label>排序 <select id="sort-by">' +
          '<option value="featured">精選</option>' +
          '<option value="price-asc">價格：低到高</option>' +
          '<option value="price-desc">價格：高到低</option>' +
          '<option value="rating">評價最高</option>' +
        '</select></label>' +
        '<label>關鍵字 <input type="text" id="filter-keyword" placeholder="例如：咖啡"></label>' +
        '<button type="button" class="btn btn-small" id="filter-reset">重設</button>' +
        '<span id="result-count" class="card-meta"></span>' +
        '<a class="btn btn-primary" href="kavalan://shop/cart">查看購物車</a>' +
      '</div>' +
      '<div class="product-grid" id="product-grid">' +
        PRODUCTS.map(productCard).join('') +
      '</div>' +
      '<div class="empty" id="shop-empty" style="display:none">' +
        '<div class="e-icon">🔍</div><p>沒有符合條件的商品，試試放寬篩選。</p></div>' +
      '<div class="notice">🚚 示意運費規則：滿 NT$ 1,000 免運，未滿酌收 NT$ 80。' +
        '折扣碼 <code>KAVALAN10</code> 九折（示意）。</div>';

    return {
      title: '商店', favicon: '🛒',
      html: pageShell({
        title: '商店', active: 'shop', body: body, extraScript: SHOP_FILTER_JS
      })
    };
  }

  function shopProductPage(params) {
    var p = byId(PRODUCTS, params.id);
    if (!p) return null;
    var related = relatedProducts(p, 4);
    var discount = p.oldPrice > p.price
      ? '（省 ' + fmtMoney(p.oldPrice - p.price) + '）' : '';

    var body = crumbs([['首頁', 'home'], ['商店', 'shop'],
        [p.category, 'shop?category=' + encodeURIComponent(p.category)],
        [p.name, null]]) +
      '<article class="panel"><div class="columns">' +
        '<div class="col-side"><div class="product-icon" style="font-size:120px">' +
          p.icon + '</div>' +
          '<p class="card-meta" style="text-align:center">示意商品圖（emoji）</p></div>' +
        '<div class="col-main">' +
          '<p><span class="chip">' + esc(p.category) + '</span> ' + tagChips(p.tags) + '</p>' +
          '<h1>' + esc(p.name) + '</h1>' +
          '<p class="rating">' + stars(p.rating) + ' ' + p.rating.toFixed(1) +
            ' · ' + p.reviews + ' 則評價</p>' +
          '<p class="price">' + fmtMoney(p.price) +
            (p.oldPrice > p.price ? ' <s>' + fmtMoney(p.oldPrice) + '</s>' : '') +
            ' <span class="card-meta">' + discount + '</span></p>' +
          '<p class="lead">' + esc(p.desc) + '</p>' +
          '<p>' + (p.stock <= 10
            ? '<span class="stock-low">庫存僅剩 ' + p.stock + ' 件</span>'
            : '<span class="stock-ok">庫存充足（' + p.stock + ' 件）</span>') + '</p>' +
          '<div class="form-row"><label for="qty-input">數量</label>' +
            '<input type="number" id="qty-input" value="1" min="1" max="' +
            p.stock + '" style="width:110px"></div>' +
          '<p><button type="button" class="btn btn-primary add-cart" data-id="' +
            p.id + '">🛒 加入購物車</button> ' +
            '<a class="btn" href="kavalan://shop/cart">前往購物車</a></p>' +
          '<h2>規格</h2>' + infoTable(p.specs) +
          '<div class="notice">本站為示意商店，不販售真實商品。' +
            (p.tags.indexOf('威士忌') >= 0 ? '未滿十八歲禁止飲酒。' : '') + '</div>' +
        '</div>' +
      '</div></article>' +
      '<h2>你可能也喜歡</h2><div class="product-grid">' +
        related.map(productCard).join('') + '</div>';

    return {
      title: p.name, favicon: p.icon,
      html: pageShell({ title: p.name, active: 'shop', body: body })
    };
  }

  // 購物車頁：商品目錄以 JSON 內嵌，頁面 JS 讀 localStorage 渲染。
  function cartPage() {
    var catalog = PRODUCTS.map(function (p) {
      return { id: p.id, name: p.name, icon: p.icon, price: p.price, stock: p.stock };
    });

    var cartJs = [
      '(function () {',
      '  var CATALOG = ' + JSON.stringify(catalog) + ';',
      '  var byId = {};',
      '  for (var i = 0; i < CATALOG.length; i++) byId[CATALOG[i].id] = CATALOG[i];',
      '  var listEl = document.getElementById("cart-list");',
      '  var emptyEl = document.getElementById("cart-empty");',
      '  var summaryEl = document.getElementById("cart-summary");',
      '  var discountRate = 0;',
      '',
      '  function money(n) {',
      '    var s = String(Math.round(n)), out = "";',
      '    while (s.length > 3) { out = "," + s.slice(-3) + out; s = s.slice(0, -3); }',
      '    return "NT$ " + s + out;',
      '  }',
      '  function esc(s) {',
      '    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")',
      '      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");',
      '  }',
      '',
      '  function render() {',
      '    var cart = window.KavalanSite.getCart();',
      '    // 清掉目錄中不存在的舊商品',
      '    cart = cart.filter(function (item) { return byId[item.id]; });',
      '    if (!cart.length) {',
      '      listEl.innerHTML = "";',
      '      emptyEl.style.display = "";',
      '      summaryEl.style.display = "none";',
      '      return;',
      '    }',
      '    emptyEl.style.display = "none";',
      '    summaryEl.style.display = "";',
      '    var html = "<table class=\\"data-table\\"><thead><tr><th>商品</th>" +',
      '      "<th>單價</th><th>數量</th><th>小計</th><th></th></tr></thead><tbody>";',
      '    var subtotal = 0;',
      '    for (var i = 0; i < cart.length; i++) {',
      '      var item = cart[i], p = byId[item.id];',
      '      var line = p.price * item.qty;',
      '      subtotal += line;',
      '      html += "<tr><td>" + p.icon + " <a href=\\"kavalan://shop/product/" + p.id + "\\">" +',
      '        esc(p.name) + "</a></td>" +',
      '        "<td class=\\"num\\">" + money(p.price) + "</td>" +',
      '        "<td><button type=\\"button\\" class=\\"qty-btn\\" data-act=\\"dec\\" data-id=\\"" + p.id + "\\">−</button> " +',
      '        item.qty + " <button type=\\"button\\" class=\\"qty-btn\\" data-act=\\"inc\\" data-id=\\"" + p.id + "\\">+</button></td>" +',
      '        "<td class=\\"num\\">" + money(line) + "</td>" +',
      '        "<td><button type=\\"button\\" class=\\"btn btn-small\\" data-act=\\"del\\" data-id=\\"" + p.id + "\\">移除</button></td></tr>";',
      '    }',
      '    html += "</tbody></table>";',
      '    listEl.innerHTML = html;',
      '    var discount = Math.round(subtotal * discountRate);',
      '    var shipping = subtotal - discount >= 1000 ? 0 : 80;',
      '    var total = subtotal - discount + shipping;',
      '    document.getElementById("sum-subtotal").textContent = money(subtotal);',
      '    document.getElementById("sum-discount").textContent = discount ? "-" + money(discount) : money(0);',
      '    document.getElementById("sum-shipping").textContent = shipping ? money(shipping) : "免運";',
      '    document.getElementById("sum-total").textContent = money(total);',
      '    bindButtons();',
      '  }',
      '',
      '  function bindButtons() {',
      '    var btns = listEl.querySelectorAll("button");',
      '    for (var i = 0; i < btns.length; i++) {',
      '      (function (btn) {',
      '        btn.addEventListener("click", function () {',
      '          var id = Number(btn.getAttribute("data-id"));',
      '          var act = btn.getAttribute("data-act");',
      '          var cart = window.KavalanSite.getCart();',
      '          for (var j = 0; j < cart.length; j++) {',
      '            if (cart[j].id !== id) continue;',
      '            if (act === "inc") cart[j].qty = Math.min(cart[j].qty + 1, byId[id].stock);',
      '            if (act === "dec") cart[j].qty -= 1;',
      '            if (act === "del" || cart[j].qty <= 0) cart.splice(j, 1);',
      '            break;',
      '          }',
      '          window.KavalanSite.saveCart(cart);',
      '          render();',
      '        });',
      '      })(btns[i]);',
      '    }',
      '  }',
      '',
      '  var applyBtn = document.getElementById("coupon-apply");',
      '  if (applyBtn) applyBtn.addEventListener("click", function () {',
      '    var code = document.getElementById("coupon-input").value.replace(/^\\s+|\\s+$/g, "").toUpperCase();',
      '    var msg = document.getElementById("coupon-msg");',
      '    if (code === "KAVALAN10") {',
      '      discountRate = 0.1;',
      '      msg.textContent = "折扣碼已套用：九折（示意）";',
      '      msg.className = "form-ok";',
      '    } else {',
      '      discountRate = 0;',
      '      msg.textContent = "折扣碼無效，試試 KAVALAN10";',
      '      msg.className = "form-error";',
      '    }',
      '    render();',
      '  });',
      '',
      '  var clearBtn = document.getElementById("cart-clear");',
      '  if (clearBtn) clearBtn.addEventListener("click", function () {',
      '    window.KavalanSite.saveCart([]);',
      '    discountRate = 0;',
      '    render();',
      '    window.KavalanSite.toast("購物車已清空");',
      '  });',
      '',
      '  var form = document.getElementById("checkout-form");',
      '  if (form) form.addEventListener("submit", function (ev) {',
      '    if (ev && ev.preventDefault) ev.preventDefault();',
      '    var name = document.getElementById("co-name").value.replace(/^\\s+|\\s+$/g, "");',
      '    var email = document.getElementById("co-email").value.replace(/^\\s+|\\s+$/g, "");',
      '    var err = document.getElementById("co-error");',
      '    if (!name) { err.textContent = "請填寫姓名"; return; }',
      '    if (email.indexOf("@") < 1 || email.indexOf(".") < 0) {',
      '      err.textContent = "電子郵件格式不正確"; return;',
      '    }',
      '    err.textContent = "";',
      '    var ok = document.getElementById("co-ok");',
      '    ok.textContent = "訂單已建立（示意）：感謝 " + name + "，本站不會真的出貨或收款。";',
      '    window.KavalanSite.saveCart([]);',
      '    render();',
      '  });',
      '',
      '  render();',
      '})();'
    ].join('\n');

    var body = crumbs([['首頁', 'home'], ['商店', 'shop'], ['購物車', null]]) +
      '<h1>🛒 購物車</h1>' +
      '<p class="lead">購物車保存在 localStorage。示意商店，不會真的出貨或收款。</p>' +
      '<div id="cart-empty" class="empty" style="display:none">' +
        '<div class="e-icon">🛒</div><p>購物車是空的。</p>' +
        '<p><a class="btn btn-primary" href="kavalan://shop">去逛商店</a></p></div>' +
      '<div id="cart-list"></div>' +
      '<div id="cart-summary" class="columns" style="margin-top:16px">' +
        '<section class="panel col-main"><h2>折扣碼</h2>' +
          '<div class="form-row"><label for="coupon-input">折扣碼（試試 KAVALAN10）</label>' +
          '<input type="text" id="coupon-input" placeholder="KAVALAN10"></div>' +
          '<p><button type="button" class="btn" id="coupon-apply">套用</button> ' +
          '<span id="coupon-msg"></span></p>' +
          '<p><button type="button" class="btn btn-danger" id="cart-clear">清空購物車</button></p>' +
        '</section>' +
        '<section class="panel col-side"><h2>金額摘要</h2>' +
          '<div class="total-row"><span>小計</span><span id="sum-subtotal">NT$ 0</span></div>' +
          '<div class="total-row"><span>折扣</span><span id="sum-discount">NT$ 0</span></div>' +
          '<div class="total-row"><span>運費（滿千免運）</span><span id="sum-shipping">—</span></div>' +
          '<div class="total-row total-grand"><span>總計</span><span id="sum-total">NT$ 0</span></div>' +
        '</section>' +
      '</div>' +
      '<section class="panel"><h2>結帳（示意表單）</h2>' +
        '<form id="checkout-form">' +
          '<div class="form-row"><label for="co-name">姓名</label>' +
            '<input type="text" id="co-name" placeholder="王小明"></div>' +
          '<div class="form-row"><label for="co-email">電子郵件</label>' +
            '<input type="email" id="co-email" placeholder="you@example.com"></div>' +
          '<p id="co-error" class="form-error"></p>' +
          '<p id="co-ok" class="form-ok"></p>' +
          '<button type="submit" class="btn btn-primary">送出訂單（示意）</button>' +
        '</form></section>';

    return {
      title: '購物車', favicon: '🛒',
      html: pageShell({
        title: '購物車', active: 'shop', body: body, extraScript: cartJs
      })
    };
  }

  /* ================================================================
   * 二十一、論壇產生器（看板 / 主題列表 / 主題回文）
   * 回文存 localStorage（kavalan-forum-<id>），重新整理仍在。
   * ================================================================ */

  function forumIndexPage() {
    var boardCards = FORUM_BOARDS.map(function (b) {
      var threads = threadsByBoard(b.id);
      var posts = sumBy(threads, function (t) { return t.posts.length; });
      var latest = threads[0];
      return '<article class="card article-card">' +
        '<div class="card-icon">' + b.icon + '</div><div class="card-body">' +
        '<h3><a href="kavalan://forum/board/' + b.id + '">' + esc(b.name) + '</a></h3>' +
        '<p>' + esc(b.desc) + '</p>' +
        '<p class="card-meta">' + threads.length + ' 個主題 · ' + posts + ' 篇文章' +
          (latest ? ' · 最新：<a href="kavalan://forum/thread/' + latest.id + '">' +
            esc(truncate(latest.title, 24)) + '</a>' : '') + '</p>' +
        '</div></article>';
    }).join('');

    var recent = threadsByBoard(null).slice(0, 8);
    var body = crumbs([['首頁', 'home'], ['論壇', null]]) +
      '<h1>💬 WhiskyBoss 論壇</h1>' +
      '<p class="lead">示意討論區：回文會存在 localStorage，重新整理不會消失。</p>' +
      '<h2>看板</h2>' + boardCards +
      '<h2>最新主題</h2>' +
      '<table class="data-table"><thead><tr><th>主題</th><th>回覆</th>' +
      '<th>瀏覽</th><th>最後回覆</th></tr></thead><tbody>' +
      recent.map(threadRow).join('') + '</tbody></table>';

    return {
      title: '論壇', favicon: '💬',
      html: pageShell({ title: '論壇', active: 'forum', body: body })
    };
  }

  function forumBoardPage(params, query) {
    var board = boardById(params.id);
    if (!board) return null;
    var threads = threadsByBoard(board.id);
    var pg = paginate(threads, Number(query.page) || 1, 10);

    var body = crumbs([['首頁', 'home'], ['論壇', 'forum'], [board.name, null]]) +
      '<h1>' + board.icon + ' ' + esc(board.name) + '</h1>' +
      '<p class="lead">' + esc(board.desc) + '</p>' +
      (board.id === 'whisky'
        ? '<div class="notice">🥃 本板討論酒類：未滿十八歲禁止飲酒，理性飲酒、酒後不開車。</div>'
        : '') +
      '<table class="data-table"><thead><tr><th>主題</th><th>回覆</th>' +
      '<th>瀏覽</th><th>最後回覆</th></tr></thead><tbody>' +
      pg.items.map(threadRow).join('') + '</tbody></table>' +
      pagination('forum/board/' + board.id, pg.page, pg.totalPages) +
      '<p><a class="btn" href="kavalan://forum">← 回論壇首頁</a></p>';

    return {
      title: board.name + '（論壇）', favicon: board.icon,
      html: pageShell({ title: board.name, active: 'forum', body: body })
    };
  }

  function forumThreadPage(params) {
    var t = null;
    for (var i = 0; i < FORUM_THREADS.length; i++) {
      if (String(FORUM_THREADS[i].id) === String(params.id)) t = FORUM_THREADS[i];
    }
    if (!t) return null;
    var board = boardById(t.board);

    var postsHtml = t.posts.map(function (p, idx) {
      return '<article class="post">' +
        '<div class="post-head"><div class="avatar">' +
          esc(p.author.charAt(0)) + '</div>' +
          '<div><strong>' + esc(p.author) + '</strong>' +
          (idx === 0 ? ' <span class="chip">樓主</span>' : '') +
          '<div class="card-meta">#' + (idx + 1) + ' · ' +
          esc(fmtDateTime(p.date)) + '</div></div></div>' +
        '<p>' + esc(p.text) + '</p>' +
        '<p><button type="button" class="btn btn-small like-btn">👍 讚 ' +
          '<span class="like-count">0</span></button> ' +
          '<button type="button" class="btn btn-small quote-btn" data-author="' +
          escAttr(p.author) + '">引用回覆</button></p>' +
      '</article>';
    }).join('');

    var threadJs = [
      '(function () {',
      '  var KEY = "kavalan-forum-' + t.id + '";',
      '  var listEl = document.getElementById("local-posts");',
      '  var form = document.getElementById("reply-form");',
      '',
      '  function esc(s) {',
      '    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")',
      '      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");',
      '  }',
      '  function load() { return window.KavalanSite.readJSON(KEY, []); }',
      '  function render() {',
      '    var posts = load();',
      '    var html = "";',
      '    for (var i = 0; i < posts.length; i++) {',
      '      var p = posts[i];',
      '      html += "<article class=\\"post\\"><div class=\\"post-head\\">" +',
      '        "<div class=\\"avatar\\">" + esc(p.author.charAt(0)) + "</div>" +',
      '        "<div><strong>" + esc(p.author) + "</strong> " +',
      '        "<span class=\\"chip\\">本機回文</span>" +',
      '        "<div class=\\"card-meta\\">" + esc(p.date) + "</div></div></div>" +',
      '        "<p>" + esc(p.text) + "</p></article>";',
      '    }',
      '    listEl.innerHTML = html;',
      '    var count = document.getElementById("reply-count");',
      '    if (count) count.textContent = String(posts.length);',
      '  }',
      '',
      '  if (form) form.addEventListener("submit", function (ev) {',
      '    if (ev && ev.preventDefault) ev.preventDefault();',
      '    var nameEl = document.getElementById("reply-name");',
      '    var textEl = document.getElementById("reply-text");',
      '    var err = document.getElementById("reply-error");',
      '    var name = nameEl.value.replace(/^\\s+|\\s+$/g, "") || "訪客";',
      '    var text = textEl.value.replace(/^\\s+|\\s+$/g, "");',
      '    if (!text) { err.textContent = "回文內容不可空白"; return; }',
      '    if (text.length > 500) { err.textContent = "回文請控制在 500 字內"; return; }',
      '    err.textContent = "";',
      '    var posts = load();',
      '    var d = new Date();',
      '    function pad(n) { return (n < 10 ? "0" : "") + n; }',
      '    posts.push({ author: name, text: text,',
      '      date: d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +',
      '        " " + pad(d.getHours()) + ":" + pad(d.getMinutes()) });',
      '    window.KavalanSite.writeJSON(KEY, posts);',
      '    textEl.value = "";',
      '    render();',
      '    window.KavalanSite.toast("回文已發表（存在本機）");',
      '  });',
      '',
      '  var likes = document.querySelectorAll(".like-btn");',
      '  for (var i = 0; i < likes.length; i++) {',
      '    (function (btn) {',
      '      var liked = false;',
      '      btn.addEventListener("click", function () {',
      '        liked = !liked;',
      '        var span = btn.querySelector(".like-count");',
      '        if (span) span.textContent = liked ? "1" : "0";',
      '      });',
      '    })(likes[i]);',
      '  }',
      '  var quotes = document.querySelectorAll(".quote-btn");',
      '  for (var j = 0; j < quotes.length; j++) {',
      '    (function (btn) {',
      '      btn.addEventListener("click", function () {',
      '        var textEl = document.getElementById("reply-text");',
      '        if (textEl) textEl.value = "回覆 " + btn.getAttribute("data-author") + "：";',
      '      });',
      '    })(quotes[j]);',
      '  }',
      '  render();',
      '})();'
    ].join('\n');

    var body = crumbs([['首頁', 'home'], ['論壇', 'forum'],
        [board ? board.name : '看板', 'forum/board/' + t.board],
        [truncate(t.title, 20), null]]) +
      '<h1>' + (t.pinned ? '📌 ' : '') + esc(t.title) + '</h1>' +
      '<p class="card-meta">' + (board ? board.icon + ' ' + esc(board.name) : '') +
        ' · ' + fmtNum(t.views) + ' 次瀏覽 · 本機回文 ' +
        '<span id="reply-count">0</span> 篇</p>' +
      postsHtml +
      '<div id="local-posts"></div>' +
      '<section class="panel"><h2>✏️ 發表回文</h2>' +
        '<form id="reply-form">' +
          '<div class="form-row"><label for="reply-name">暱稱</label>' +
            '<input type="text" id="reply-name" placeholder="訪客"></div>' +
          '<div class="form-row"><label for="reply-text">內容（500 字內）</label>' +
            '<textarea id="reply-text" rows="4" placeholder="分享你的看法…"></textarea></div>' +
          '<p id="reply-error" class="form-error"></p>' +
          '<button type="submit" class="btn btn-primary">送出回文</button>' +
          '<span class="card-meta"> 回文存在 localStorage，不會上傳。</span>' +
        '</form></section>' +
      '<p><a class="btn" href="kavalan://forum/board/' + t.board +
        '">← 回' + esc(board ? board.name : '看板') + '</a></p>';

    return {
      title: t.title, favicon: '💬',
      html: pageShell({
        title: t.title, active: 'forum', body: body, extraScript: threadJs
      })
    };
  }

  /* ================================================================
   * 二十二、信箱產生器（列表＋閱讀窗格，JS 互動）
   * 已讀/星號狀態存 localStorage（kavalan-mail-state）。
   * ================================================================ */

  function mailPage(params, query) {
    var folder = query.folder || 'inbox';
    var folders = [
      ['inbox', '📥 收件匣'], ['sent', '📤 已寄出'], ['spam', '🚫 垃圾信']
    ];
    var valid = folders.some(function (f) { return f[0] === folder; });
    if (!valid) folder = 'inbox';

    var mailData = MAILS.map(function (m) {
      return {
        id: m.id, from: m.from, addr: m.addr, date: m.date,
        subject: m.subject, folder: m.folder,
        unread: m.unread, starred: m.starred, body: m.body
      };
    });

    var mailJs = [
      '(function () {',
      '  var MAILS = ' + JSON.stringify(mailData) + ';',
      '  var FOLDER = ' + JSON.stringify(folder) + ';',
      '  var KEY = "kavalan-mail-state";',
      '  var listEl = document.getElementById("mail-list");',
      '  var paneEl = document.getElementById("mail-pane");',
      '  var searchEl = document.getElementById("mail-search");',
      '',
      '  function esc(s) {',
      '    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")',
      '      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");',
      '  }',
      '  function state() { return window.KavalanSite.readJSON(KEY, {}); }',
      '  function saveState(s) { window.KavalanSite.writeJSON(KEY, s); }',
      '  function isUnread(m, s) {',
      '    return s["read-" + m.id] ? false : m.unread;',
      '  }',
      '  function isStarred(m, s) {',
      '    return Object.prototype.hasOwnProperty.call(s, "star-" + m.id)',
      '      ? !!s["star-" + m.id] : m.starred;',
      '  }',
      '',
      '  function renderList() {',
      '    var s = state();',
      '    var kw = searchEl ? searchEl.value.replace(/^\\s+|\\s+$/g, "") : "";',
      '    var html = "";',
      '    var shown = 0;',
      '    for (var i = 0; i < MAILS.length; i++) {',
      '      var m = MAILS[i];',
      '      if (m.folder !== FOLDER) continue;',
      '      if (kw && (m.subject + m.from).indexOf(kw) < 0) continue;',
      '      shown++;',
      '      html += "<div class=\\"mail-item' + '" + (isUnread(m, s) ? " mail-unread" : "") +',
      '        "\\" data-id=\\"" + m.id + "\\">" +',
      '        "<div class=\\"mail-subject\\">" + (isStarred(m, s) ? "⭐ " : "") +',
      '        esc(m.subject) + "</div>" +',
      '        "<div class=\\"card-meta\\">" + esc(m.from) + " · " + esc(m.date) +',
      '        (isUnread(m, s) ? " · 未讀" : "") + "</div></div>";',
      '    }',
      '    listEl.innerHTML = html || "<div class=\\"empty\\"><p>沒有符合的信件。</p></div>";',
      '    var count = document.getElementById("mail-count");',
      '    if (count) count.textContent = String(shown);',
      '    var items = listEl.querySelectorAll(".mail-item");',
      '    for (var j = 0; j < items.length; j++) {',
      '      (function (el) {',
      '        el.addEventListener("click", function () {',
      '          openMail(Number(el.getAttribute("data-id")));',
      '        });',
      '      })(items[j]);',
      '    }',
      '  }',
      '',
      '  function openMail(id) {',
      '    var s = state();',
      '    s["read-" + id] = true;',
      '    saveState(s);',
      '    var m = null;',
      '    for (var i = 0; i < MAILS.length; i++) if (MAILS[i].id === id) m = MAILS[i];',
      '    if (!m) return;',
      '    var paras = "";',
      '    for (var j = 0; j < m.body.length; j++) paras += "<p>" + esc(m.body[j]) + "</p>";',
      '    paneEl.innerHTML =',
      '      "<h2>" + esc(m.subject) + "</h2>" +',
      '      "<p class=\\"card-meta\\">寄件者：" + esc(m.from) + " &lt;" + esc(m.addr) + "&gt;<br>" +',
      '      "日期：" + esc(m.date) + "（示意信件）</p>" + paras +',
      '      "<p><button type=\\"button\\" class=\\"btn\\" id=\\"mail-star\\">" +',
      '      (isStarred(m, state()) ? "取消星號" : "加上星號") + "</button></p>";',
      '    var starBtn = document.getElementById("mail-star");',
      '    if (starBtn) starBtn.addEventListener("click", function () {',
      '      var s2 = state();',
      '      s2["star-" + id] = !isStarred(m, s2);',
      '      saveState(s2);',
      '      renderList();',
      '      openMail(id);',
      '    });',
      '    renderList();',
      '  }',
      '',
      '  if (searchEl) searchEl.addEventListener("input", renderList);',
      '  renderList();',
      '})();'
    ].join('\n');

    var folderTabs = '<div class="tabs">' + folders.map(function (f) {
      var count = MAILS.filter(function (m) { return m.folder === f[0]; }).length;
      return '<a class="tab' + (f[0] === folder ? ' tab-active' : '') +
        '" href="kavalan://mail?folder=' + f[0] + '">' + f[1] +
        '（' + count + '）</a>';
    }).join('') + '</div>';

    var body = crumbs([['首頁', 'home'], ['信箱', null]]) +
      '<h1>✉️ WhiskyBoss 信箱</h1>' +
      '<p class="lead">虛構示意信箱：點信件在右側閱讀，已讀與星號存在 localStorage。</p>' +
      folderTabs +
      '<div class="toolbar"><label>搜尋信件 ' +
        '<input type="text" id="mail-search" placeholder="主旨或寄件者"></label>' +
        '<span class="card-meta">顯示 <span id="mail-count">0</span> 封</span></div>' +
      '<div class="mail-layout">' +
        '<div class="mail-list" id="mail-list"></div>' +
        '<section class="panel mail-pane" id="mail-pane">' +
          '<div class="empty"><div class="e-icon">✉️</div>' +
          '<p>從左側選一封信閱讀。</p></div></section>' +
      '</div>' +
      '<div class="notice">本信箱為示意介面，不寄送也不接收真實郵件。' +
        '遇到可疑信件請勿點擊連結，觀念見 ' +
        '<a href="kavalan://news/article/12">密碼管理入門</a>。</div>';

    return {
      title: '信箱', favicon: '✉️',
      html: pageShell({
        title: '信箱', active: 'mail', body: body, extraScript: mailJs
      })
    };
  }

  /* ================================================================
   * 二十三、引擎文件產生器（總覽 / HTML / CSS / JS + 即時示範）
   * ================================================================ */

  function docsNav(active) {
    var items = [
      ['docs', '總覽'], ['docs/html', 'HTML'], ['docs/css', 'CSS'],
      ['docs/js', 'JavaScript'], ['docs/examples', '範例']
    ];
    return '<div class="tabs">' + items.map(function (it) {
      return '<a class="tab' + (it[0] === active ? ' tab-active' : '') +
        '" href="kavalan://' + it[0] + '">' + it[1] + '</a>';
    }).join('') + '</div>';
  }

  function docsIndexPage() {
    var h = supportSummary(DOC_HTML_TAGS);
    var c = supportSummary(DOC_CSS_PROPS);
    var j = supportSummary(DOC_JS_FEATURES);
    var body = crumbs([['首頁', 'home'], ['文件', null]]) +
      '<h1>📖 迷你瀏覽器引擎文件</h1>' +
      '<p class="lead">本引擎渲染 WhiskyBoss Web 的全部頁面。範圍刻意縮小，' +
        '讓解析、cascade、排版與直譯的原理一目了然。</p>' +
      docsNav('docs') +
      '<h2>渲染管線</h2>' +
      '<ol>' +
        '<li><strong>解析 HTML</strong>：tokenizer 切分標籤與文字，建樹成 DOM，' +
          '處理錯誤回復（未關閉標籤自動補齊）。</li>' +
        '<li><strong>載入子資源</strong>：<code>&lt;link&gt;</code> 與 ' +
          '<code>&lt;script src&gt;</code> 從 kavalan:// 語料庫取得，' +
          '例如每頁共用的 <code>assets/site.css</code> 與 <code>assets/site.js</code>。</li>' +
        '<li><strong>樣式計算</strong>：CSS 規則與元素比對，依 specificity 與' +
          '來源順序做 cascade，繼承字體與顏色等屬性。</li>' +
        '<li><strong>排版</strong>：block 由上而下、inline 由左而右換行、' +
          'flex 依主軸分配、table 分配欄寬。</li>' +
        '<li><strong>繪製</strong>：背景、邊框、文字依序畫到畫布上。</li>' +
        '<li><strong>執行腳本</strong>：JS 子集直譯器執行頁面腳本，' +
          '事件與計時器進入事件迴圈。</li>' +
      '</ol>' +
      '<h2>支援度總覽</h2><div class="stat-row">' +
        '<div class="stat"><div class="s-num">' + h.full + '/' + h.total +
          '</div>HTML 完整支援</div>' +
        '<div class="stat"><div class="s-num">' + c.full + '/' + c.total +
          '</div>CSS 完整支援</div>' +
        '<div class="stat"><div class="s-num">' + j.full + '/' + j.total +
          '</div>JS 完整支援</div>' +
      '</div>' +
      '<h2>寫頁面的原則</h2><ul>' +
        '<li>用語意標籤（header、nav、main、article、footer）組織結構。</li>' +
        '<li>版面用 flex 或 table，不要用 grid 與 transform。</li>' +
        '<li>互動用 getElementById、addEventListener、textContent。</li>' +
        '<li>持久化用 localStorage；fetch 只打 kavalan:// 語料庫。</li>' +
        '<li>示意資料請標示「示意」，酒類內容附「未滿十八歲禁止飲酒」。</li>' +
      '</ul>' +
      '<p><a class="btn btn-primary" href="kavalan://docs/examples">看即時範例</a> ' +
        '<a class="btn" href="kavalan://api/status.json">status.json</a></p>';

    return {
      title: '引擎文件', favicon: '📖',
      html: pageShell({ title: '引擎文件', active: 'docs', body: body })
    };
  }

  function docsSectionPage(kind) {
    var conf = {
      html: {
        title: 'HTML 支援表', rows: DOC_HTML_TAGS, active: 'docs/html',
        intro: '支援常用語意與表單標籤；canvas、iframe 與媒體標籤不支援。' +
          'img 只顯示 alt 佔位框，確保頁面離線 deterministic。',
        code: [
          '<article class="card">',
          '  <h3><a href="kavalan://wiki/article/train">火車</a></h3>',
          '  <p>沿軌道行駛的列車…</p>',
          '</article>',
          '<form action="kavalan://search" method="get">',
          '  <input type="text" name="q">',
          '  <button type="submit">搜尋</button>',
          '</form>'
        ].join('\n')
      },
      css: {
        title: 'CSS 支援表', rows: DOC_CSS_PROPS, active: 'docs/css',
        intro: '支援盒模型、flex、table、漸層與圓角；grid 與 transform 不支援，' +
          '請以 flex 的 row/column、gap、justify/align 組合版面。',
        code: [
          '.columns { display: flex; flex-direction: row; gap: 18px; }',
          '.col-main { flex: 2; }',
          '.card { background: #fff; border: 1px solid #e5e7eb;',
          '        border-radius: 12px; padding: 14px 16px; }',
          '.hero { background: linear-gradient(120deg, #1e3a8a, #0f766e); }'
        ].join('\n')
      },
      js: {
        title: 'JavaScript 支援表', rows: DOC_JS_FEATURES, active: 'docs/js',
        intro: '支援變數、函式、閉包、陣列物件、DOM 查詢與事件、計時器與 ' +
          'localStorage；模組與 Canvas 不支援，頁面腳本為 classic script。',
        code: [
          'var btn = document.getElementById("counter-btn");',
          'var n = 0;',
          'btn.addEventListener("click", function () {',
          '  n += 1;',
          '  document.getElementById("counter").textContent = String(n);',
          '});'
        ].join('\n')
      }
    }[kind];
    if (!conf) return null;
    var s = supportSummary(conf.rows);

    var body = crumbs([['首頁', 'home'], ['文件', 'docs'], [conf.title, null]]) +
      '<h1>📖 ' + esc(conf.title) + '</h1>' +
      '<p class="lead">' + esc(conf.intro) + '</p>' +
      docsNav(conf.active) +
      '<p>完整 ' + s.full + ' 項 · 部分 ' + s.partial + ' 項 · 不支援 ' +
        s.none + ' 項（共 ' + s.total + ' 項）</p>' +
      supportTable(conf.rows) +
      '<h2>範例程式碼</h2><pre><code>' + esc(conf.code) + '</code></pre>';

    return {
      title: conf.title, favicon: '📖',
      html: pageShell({ title: conf.title, active: 'docs', body: body })
    };
  }

  function docsExamplesPage() {
    var demoJs = [
      '(function () {',
      '  var n = 0;',
      '  var counter = document.getElementById("demo-counter");',
      '  document.getElementById("demo-inc").addEventListener("click", function () {',
      '    n += 1; counter.textContent = String(n);',
      '  });',
      '  document.getElementById("demo-dec").addEventListener("click", function () {',
      '    n -= 1; counter.textContent = String(n);',
      '  });',
      '  document.getElementById("demo-reset").addEventListener("click", function () {',
      '    n = 0; counter.textContent = "0";',
      '  });',
      '',
      '  var nameInput = document.getElementById("demo-name");',
      '  var greet = document.getElementById("demo-greet");',
      '  nameInput.addEventListener("input", function () {',
      '    var v = nameInput.value.replace(/^\\s+|\\s+$/g, "");',
      '    greet.textContent = v ? "你好，" + v + "！" : "在左邊輸入你的名字…";',
      '  });',
      '',
      '  var colors = ["#1d4ed8", "#047857", "#b45309", "#be185d", "#7c3aed"];',
      '  var ci = 0;',
      '  var box = document.getElementById("demo-color-box");',
      '  document.getElementById("demo-color").addEventListener("click", function () {',
      '    ci = (ci + 1) % colors.length;',
      '    box.style.background = colors[ci];',
      '    box.textContent = colors[ci];',
      '  });',
      '',
      '  var fetchBtn = document.getElementById("demo-fetch");',
      '  var fetchOut = document.getElementById("demo-fetch-out");',
      '  fetchBtn.addEventListener("click", function () {',
      '    fetchOut.textContent = "載入中…";',
      '    if (typeof fetch !== "function") {',
      '      fetchOut.textContent = "此環境未提供 fetch；可直接開啟 kavalan://api/status.json";',
      '      return;',
      '    }',
      '    fetch("kavalan://api/status.json").then(function (res) {',
      '      return res.text();',
      '    }).then(function (text) {',
      '      fetchOut.textContent = text;',
      '    }).catch(function (err) {',
      '      fetchOut.textContent = "fetch 失敗：" + err;',
      '    });',
      '  });',
      '})();'
    ].join('\n');

    var body = crumbs([['首頁', 'home'], ['文件', 'docs'], ['範例', null]]) +
      '<h1>🧪 即時範例</h1>' +
      '<p class="lead">以下示範都在本頁的 JS 子集內執行，' +
        '用 view-source 或 F12 可以看原始碼。</p>' +
      docsNav('docs/examples') +

      '<section class="panel"><h2>1. 計數器（事件 + textContent）</h2>' +
        '<p style="font-size:34px;font-weight:bold" id="demo-counter">0</p>' +
        '<p><button type="button" class="btn" id="demo-dec">−1</button> ' +
        '<button type="button" class="btn btn-primary" id="demo-inc">+1</button> ' +
        '<button type="button" class="btn" id="demo-reset">重設</button></p></section>' +

      '<section class="panel"><h2>2. 即時輸入（input 事件）</h2>' +
        '<div class="form-row"><label for="demo-name">你的名字</label>' +
        '<input type="text" id="demo-name" placeholder="例如：小葵"></div>' +
        '<p id="demo-greet" class="lead">在左邊輸入你的名字…</p></section>' +

      '<section class="panel"><h2>3. Flex 版面</h2>' +
        '<div class="columns">' +
          '<div class="stat"><div class="s-num">flex:2</div>主欄</div>' +
          '<div class="stat"><div class="s-num">flex:1</div>側欄</div>' +
          '<div class="stat"><div class="s-num">gap</div>間距</div>' +
        '</div>' +
        '<pre><code>.columns { display: flex; flex-direction: row; gap: 18px; }</code></pre></section>' +

      '<section class="panel"><h2>4. 動態樣式（element.style）</h2>' +
        '<div id="demo-color-box" style="background:#1d4ed8;color:#ffffff;' +
          'border-radius:12px;padding:26px;text-align:center;font-weight:bold">#1d4ed8</div>' +
        '<p><button type="button" class="btn" id="demo-color">換顏色</button></p></section>' +

      '<section class="panel"><h2>5. 表格與清單</h2>' +
        '<table class="data-table"><thead><tr><th>標籤</th><th>用途</th></tr></thead>' +
        '<tbody><tr><td><code>table</code></td><td>資料表</td></tr>' +
        '<tr><td><code>ul/li</code></td><td>清單</td></tr></tbody></table>' +
        '<details><summary>點我展開 details 示範</summary>' +
        '<p>details/summary 為部分支援，內容可正常顯示與收合。</p></details></section>' +

      '<section class="panel"><h2>6. fetch 語料庫 JSON</h2>' +
        '<p>讀取 <code>kavalan://api/status.json</code>（fetch 僅限語料庫）。</p>' +
        '<p><button type="button" class="btn btn-primary" id="demo-fetch">載入 status.json</button></p>' +
        '<pre><code id="demo-fetch-out">（尚未載入）</code></pre></section>';

    return {
      title: '引擎範例', favicon: '🧪',
      html: pageShell({
        title: '引擎範例', active: 'docs', body: body, extraScript: demoJs
      })
    };
  }

  /* ================================================================
   * 二十四、小遊戲產生器（DOM JS 可玩，成績存 localStorage）
   * ================================================================ */

  function gamesIndexPage() {
    var cards = GAMES.map(function (g) {
      return '<article class="card article-card">' +
        '<div class="card-icon">' + g.icon + '</div><div class="card-body">' +
        '<h3><a href="kavalan://' + g.path + '">' + esc(g.title) + '</a></h3>' +
        '<p>' + esc(g.desc) + '</p>' +
        '<p class="card-meta">訓練：' + esc(g.skills) + ' · 最佳成績存在本機</p>' +
        '<p><a class="btn btn-primary" href="kavalan://' + g.path + '">開始玩</a></p>' +
        '</div></article>';
    }).join('');

    var body = crumbs([['首頁', 'home'], ['遊戲', null]]) +
      '<h1>🎮 小遊戲</h1>' +
      '<p class="lead">三款用 DOM 與 JS 子集寫成的小遊戲，不用 canvas。</p>' +
      cards;

    return {
      title: '小遊戲', favicon: '🎮',
      html: pageShell({ title: '小遊戲', active: 'games', body: body })
    };
  }

  function guessGamePage() {
    var js = [
      '(function () {',
      '  var KEY = "kavalan-game-guess-best";',
      '  var answer = 0, tries = 0, lo = 1, hi = 100, done = false;',
      '  var msg = document.getElementById("guess-msg");',
      '  var range = document.getElementById("guess-range");',
      '  var history = document.getElementById("guess-history");',
      '  var input = document.getElementById("guess-input");',
      '  var bestEl = document.getElementById("guess-best");',
      '',
      '  function showBest() {',
      '    var best = window.KavalanSite.readJSON(KEY, null);',
      '    bestEl.textContent = best ? ("最佳紀錄：" + best + " 次猜中") : "尚無紀錄";',
      '  }',
      '  function newGame() {',
      '    answer = 1 + Math.floor(Math.random() * 100);',
      '    tries = 0; lo = 1; hi = 100; done = false;',
      '    msg.textContent = "我想了一個 1–100 的數字，開始猜吧！";',
      '    range.textContent = "目前範圍：1 – 100";',
      '    history.innerHTML = "";',
      '    input.value = "";',
      '  }',
      '  function guess() {',
      '    if (done) { msg.textContent = "這局結束了，按「新的一局」再來。"; return; }',
      '    var v = Number(input.value);',
      '    if (!v || v < 1 || v > 100 || Math.floor(v) !== v) {',
      '      msg.textContent = "請輸入 1–100 的整數。"; return;',
      '    }',
      '    tries += 1;',
      '    var li = document.createElement("li");',
      '    if (v === answer) {',
      '      done = true;',
      '      msg.textContent = "🎉 猜中了！答案是 " + answer + "，共猜了 " + tries + " 次。";',
      '      li.textContent = "第 " + tries + " 次：" + v + " ✔ 猜中";',
      '      var best = window.KavalanSite.readJSON(KEY, null);',
      '      if (!best || tries < best) window.KavalanSite.writeJSON(KEY, tries);',
      '      showBest();',
      '    } else if (v < answer) {',
      '      lo = Math.max(lo, v + 1);',
      '      msg.textContent = "太小了，再大一點。";',
      '      li.textContent = "第 " + tries + " 次：" + v + " ↑ 太小";',
      '    } else {',
      '      hi = Math.min(hi, v - 1);',
      '      msg.textContent = "太大了，再小一點。";',
      '      li.textContent = "第 " + tries + " 次：" + v + " ↓ 太大";',
      '    }',
      '    range.textContent = "目前範圍：" + lo + " – " + hi + "（已猜 " + tries + " 次）";',
      '    history.appendChild(li);',
      '    input.value = "";',
      '  }',
      '  document.getElementById("guess-btn").addEventListener("click", guess);',
      '  document.getElementById("guess-new").addEventListener("click", newGame);',
      '  input.addEventListener("keydown", function (ev) {',
      '    if (ev && (ev.key === "Enter" || ev.keyCode === 13)) guess();',
      '  });',
      '  showBest();',
      '  newGame();',
      '})();'
    ].join('\n');

    var body = crumbs([['首頁', 'home'], ['遊戲', 'games'], ['猜數字', null]]) +
      '<h1>🎯 猜數字</h1>' +
      '<section class="panel">' +
        '<p id="guess-msg" class="lead">載入中…</p>' +
        '<p id="guess-range" class="card-meta"></p>' +
        '<div class="form-row"><label for="guess-input">你的猜測（1–100）</label>' +
          '<input type="number" id="guess-input" min="1" max="100" style="width:160px"></div>' +
        '<p><button type="button" class="btn btn-primary" id="guess-btn">猜！</button> ' +
          '<button type="button" class="btn" id="guess-new">新的一局</button></p>' +
        '<p id="guess-best" class="card-meta"></p>' +
        '<h2>歷史紀錄</h2><ol id="guess-history"></ol>' +
      '</section>' +
      '<p><a class="btn" href="kavalan://games">← 回遊戲列表</a></p>';

    return {
      title: '猜數字', favicon: '🎯',
      html: pageShell({ title: '猜數字', active: 'games', body: body, extraScript: js })
    };
  }

  function memoryGamePage() {
    var js = [
      '(function () {',
      '  var ICONS = ["🍎", "🚂", "🥃", "🌊", "🔭", "☕", "🎮", "📚"];',
      '  var KEY = "kavalan-game-memory-best";',
      '  var board = document.getElementById("memory-board");',
      '  var status = document.getElementById("memory-status");',
      '  var bestEl = document.getElementById("memory-best");',
      '  var first = null, lock = false, moves = 0, matched = 0, startAt = 0;',
      '',
      '  function shuffle(arr) {',
      '    for (var i = arr.length - 1; i > 0; i--) {',
      '      var j = Math.floor(Math.random() * (i + 1));',
      '      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;',
      '    }',
      '    return arr;',
      '  }',
      '  function showBest() {',
      '    var best = window.KavalanSite.readJSON(KEY, null);',
      '    bestEl.textContent = best',
      '      ? ("最佳紀錄：" + best.moves + " 步 · " + best.seconds + " 秒")',
      '      : "尚無紀錄";',
      '  }',
      '  function newGame() {',
      '    var deck = shuffle(ICONS.concat(ICONS));',
      '    first = null; lock = false; moves = 0; matched = 0;',
      '    startAt = Date.now();',
      '    status.textContent = "翻開兩張相同的牌配對。步數：0";',
      '    board.innerHTML = "";',
      '    for (var i = 0; i < deck.length; i++) {',
      '      (function (icon) {',
      '        var card = document.createElement("button");',
      '        card.type = "button";',
      '        card.className = "memory-card";',
      '        card.textContent = "？";',
      '        card.setAttribute("data-icon", icon);',
      '        card.addEventListener("click", function () { flip(card); });',
      '        board.appendChild(card);',
      '      })(deck[i]);',
      '    }',
      '  }',
      '  function flip(card) {',
      '    if (lock) return;',
      '    if (card.className.indexOf("memory-open") >= 0) return;',
      '    if (card.className.indexOf("memory-done") >= 0) return;',
      '    card.className = "memory-card memory-open";',
      '    card.textContent = card.getAttribute("data-icon");',
      '    if (!first) { first = card; return; }',
      '    moves += 1;',
      '    var a = first, b = card;',
      '    first = null;',
      '    if (a.getAttribute("data-icon") === b.getAttribute("data-icon")) {',
      '      a.className = "memory-card memory-done";',
      '      b.className = "memory-card memory-done";',
      '      matched += 1;',
      '      if (matched === ICONS.length) {',
      '        var seconds = Math.round((Date.now() - startAt) / 1000);',
      '        status.textContent = "🎉 全部配對完成！" + moves + " 步 · " + seconds + " 秒";',
      '        var best = window.KavalanSite.readJSON(KEY, null);',
      '        if (!best || moves < best.moves) {',
      '          window.KavalanSite.writeJSON(KEY, { moves: moves, seconds: seconds });',
      '        }',
      '        showBest();',
      '        return;',
      '      }',
      '      status.textContent = "配對成功！步數：" + moves + " · 已配 " + matched + "/8";',
      '    } else {',
      '      lock = true;',
      '      status.textContent = "不一樣，記住位置。步數：" + moves;',
      '      setTimeout(function () {',
      '        a.className = "memory-card"; a.textContent = "？";',
      '        b.className = "memory-card"; b.textContent = "？";',
      '        lock = false;',
      '      }, 800);',
      '    }',
      '  }',
      '  document.getElementById("memory-new").addEventListener("click", newGame);',
      '  showBest();',
      '  newGame();',
      '})();'
    ].join('\n');

    var body = crumbs([['首頁', 'home'], ['遊戲', 'games'], ['記憶翻牌', null]]) +
      '<h1>🃏 記憶翻牌</h1>' +
      '<section class="panel">' +
        '<p id="memory-status" class="lead">載入中…</p>' +
        '<div class="game-board" id="memory-board"></div>' +
        '<p style="margin-top:14px"><button type="button" class="btn btn-primary" ' +
          'id="memory-new">重新洗牌</button> ' +
          '<span id="memory-best" class="card-meta"></span></p>' +
      '</section>' +
      '<p><a class="btn" href="kavalan://games">← 回遊戲列表</a></p>';

    return {
      title: '記憶翻牌', favicon: '🃏',
      html: pageShell({ title: '記憶翻牌', active: 'games', body: body, extraScript: js })
    };
  }

  function reactionGamePage() {
    var js = [
      '(function () {',
      '  var KEY = "kavalan-game-reaction-best";',
      '  var box = document.getElementById("reaction-box");',
      '  var status = document.getElementById("reaction-status");',
      '  var bestEl = document.getElementById("reaction-best");',
      '  var state = "idle"; // idle | waiting | go',
      '  var timer = null, goAt = 0, rounds = 0, total = 0;',
      '',
      '  function showBest() {',
      '    var best = window.KavalanSite.readJSON(KEY, null);',
      '    bestEl.textContent = best ? ("最佳反應：" + best + " 毫秒") : "尚無紀錄";',
      '  }',
      '  function setBox(cls, text) {',
      '    box.className = "reaction-box " + cls;',
      '    box.textContent = text;',
      '  }',
      '  function startWait() {',
      '    state = "waiting";',
      '    setBox("reaction-wait", "等綠色…不要先點！");',
      '    status.textContent = "準備好，綠色一出現就點。";',
      '    timer = setTimeout(function () {',
      '      state = "go";',
      '      goAt = Date.now();',
      '      setBox("reaction-go", "點！");',
      '    }, 1200 + Math.floor(Math.random() * 2800));',
      '  }',
      '  box.addEventListener("click", function () {',
      '    if (state === "idle") { startWait(); return; }',
      '    if (state === "waiting") {',
      '      clearTimeout(timer);',
      '      state = "idle";',
      '      setBox("", "太早了！點我重來");',
      '      status.textContent = "犯規：還沒變綠就點了。";',
      '      return;',
      '    }',
      '    if (state === "go") {',
      '      var ms = Date.now() - goAt;',
      '      rounds += 1; total += ms;',
      '      state = "idle";',
      '      setBox("", ms + " 毫秒！點我再來");',
      '      status.textContent = "本輪 " + ms + " 毫秒 · 平均 " +',
      '        Math.round(total / rounds) + " 毫秒（" + rounds + " 輪）";',
      '      var best = window.KavalanSite.readJSON(KEY, null);',
      '      if (!best || ms < best) window.KavalanSite.writeJSON(KEY, ms);',
      '      showBest();',
      '    }',
      '  });',
      '  showBest();',
      '})();'
    ].join('\n');

    var body = crumbs([['首頁', 'home'], ['遊戲', 'games'], ['反應速度', null]]) +
      '<h1>⚡ 反應速度</h1>' +
      '<section class="panel">' +
        '<p id="reaction-status" class="lead">點下方色塊開始，等它變綠立刻再點。</p>' +
        '<div class="reaction-box" id="reaction-box">點我開始</div>' +
        '<p id="reaction-best" class="card-meta" style="margin-top:12px"></p>' +
        '<p class="card-meta">一般人反應約 200–300 毫秒（示意參考）。</p>' +
      '</section>' +
      '<p><a class="btn" href="kavalan://games">← 回遊戲列表</a></p>';

    return {
      title: '反應速度', favicon: '⚡',
      html: pageShell({ title: '反應速度', active: 'games', body: body, extraScript: js })
    };
  }

  /* ================================================================
   * 二十五、關於 / 說明 / 偏好設定 / 網站地圖
   * ================================================================ */

  function aboutPage() {
    var stats = corpusStats();
    var body = crumbs([['首頁', 'home'], ['關於', null]]) +
      '<h1>ℹ️ 關於 WhiskyBoss Web</h1>' +
      '<p class="lead">WhiskyBoss Web 是 WhiskyBoss Everything 迷你瀏覽器引擎的示範語料庫：' +
        '一組互相連結的虛構網站，用來練習與展示 HTML 解析、CSS 排版與 JS 直譯。</p>' +
      '<h2>語料庫統計</h2><div class="stat-row">' +
        '<div class="stat"><div class="s-num">' + stats.news + '</div>新聞</div>' +
        '<div class="stat"><div class="s-num">' + stats.wiki + '</div>維基條目</div>' +
        '<div class="stat"><div class="s-num">' + stats.products + '</div>商品</div>' +
        '<div class="stat"><div class="s-num">' + stats.posts + '</div>論壇文章</div>' +
        '<div class="stat"><div class="s-num">' + stats.mails + '</div>示意信件</div>' +
        '<div class="stat"><div class="s-num">' + stats.cities + '</div>天氣城市</div>' +
      '</div>' +
      '<h2>內容聲明</h2><ul>' +
        '<li>所有新聞、維基、商品、天氣、信件與討論皆為虛構示意內容。</li>' +
        '<li>不構成醫療、財務、投資或法律建議。</li>' +
        '<li>涉及酒類內容：未滿十八歲禁止飲酒，理性飲酒、酒後不開車。</li>' +
        '<li>商店不販售真實商品、不收取款項；信箱不寄送真實郵件。</li>' +
        '<li>使用者資料（購物車、回文、偏好）只存在本機 localStorage。</li>' +
      '</ul>' +
      '<h2>技術</h2>' +
      '<p>頁面由資料表加產生器即時組裝：新增一篇文章或商品只需加一筆資料，' +
        '列表、搜尋索引、相關推薦與網站地圖自動跟上。共用樣式與腳本以子資源載入：' +
        '<code>kavalan://assets/site.css</code>、<code>kavalan://assets/site.js</code>；' +
        '另有純文字 <a href="kavalan://assets/robots.txt">robots.txt</a> 與 JSON ' +
        '<a href="kavalan://api/status.json">status.json</a> 供 fetch 示範。</p>' +
      '<p><a class="btn btn-primary" href="kavalan://docs">引擎文件</a> ' +
        '<a class="btn" href="kavalan://sitemap">網站地圖</a> ' +
        '<a class="btn" href="kavalan://home">回首頁</a></p>';

    return {
      title: '關於', favicon: 'ℹ️',
      html: pageShell({ title: '關於', active: 'about', body: body })
    };
  }

  function helpPage() {
    var shortcutRows = HELP_SHORTCUTS.map(function (s) {
      return '<tr><td><code>' + esc(s[0]) + '</code></td><td>' + esc(s[1]) + '</td></tr>';
    }).join('');
    var faq = HELP_FAQ.map(function (f) {
      return '<details class="card"><summary><strong>' + esc(f.q) +
        '</strong></summary><p>' + esc(f.a) + '</p></details>';
    }).join('');

    var body = crumbs([['首頁', 'home'], ['說明', null]]) +
      '<h1>❓ 使用說明</h1>' +
      '<p class="lead">第一次來 WhiskyBoss Web？這頁帶你快速上手。</p>' +
      '<h2>網址怎麼寫</h2>' +
      '<table class="data-table"><thead><tr><th>你輸入</th><th>會到哪裡</th></tr></thead><tbody>' +
        '<tr><td><code>kavalan://home</code></td><td>首頁（入口）</td></tr>' +
        '<tr><td><code>kavalan://news/article/1</code></td><td>新聞文章（動態路由）</td></tr>' +
        '<tr><td><code>kavalan://wiki/article/whisky</code></td><td>維基條目</td></tr>' +
        '<tr><td><code>kavalan://search?q=威士忌</code></td><td>搜尋結果</td></tr>' +
        '<tr><td><code>http://kavalan/news</code></td><td>自動轉址到 kavalan://news</td></tr>' +
        '<tr><td><code>kavalan://store</code></td><td>舊別名，轉址到商店</td></tr>' +
        '<tr><td><code>view-source:kavalan://home</code></td><td>檢視原始碼（runtime 處理）</td></tr>' +
      '</tbody></table>' +
      '<h2>鍵盤快捷鍵</h2>' +
      '<table class="data-table"><thead><tr><th>快捷鍵</th><th>功能</th></tr></thead>' +
      '<tbody>' + shortcutRows + '</tbody></table>' +
      '<h2>常見問題</h2>' + faq +
      '<div class="notice">找不到頁面時會出現 404 頁，並推薦相近的網址。' +
        '也可以用 <a href="kavalan://search">站內搜尋</a> 或 ' +
        '<a href="kavalan://sitemap">網站地圖</a> 找。</div>';

    return {
      title: '使用說明', favicon: '❓',
      html: pageShell({ title: '使用說明', active: 'help', body: body })
    };
  }

  function settingsDemoPage() {
    var js = [
      '(function () {',
      '  var themeSel = document.getElementById("pref-theme");',
      '  var sizeRange = document.getElementById("pref-size");',
      '  var sizeLabel = document.getElementById("pref-size-label");',
      '  var prefs = window.KavalanSite.getPrefs();',
      '  themeSel.value = prefs.theme;',
      '  sizeRange.value = String(prefs.fontSize);',
      '  sizeLabel.textContent = prefs.fontSize + "px";',
      '',
      '  function apply() {',
      '    var next = { theme: themeSel.value, fontSize: Number(sizeRange.value) };',
      '    sizeLabel.textContent = next.fontSize + "px";',
      '    window.KavalanSite.savePrefs(next);',
      '  }',
      '  themeSel.addEventListener("change", apply);',
      '  sizeRange.addEventListener("input", apply);',
      '  document.getElementById("pref-reset").addEventListener("click", function () {',
      '    themeSel.value = "light";',
      '    sizeRange.value = "16";',
      '    apply();',
      '    window.KavalanSite.toast("偏好已重設");',
      '  });',
      '  document.getElementById("pref-clear").addEventListener("click", function () {',
      '    var keys = ["kavalan-cart", "kavalan-prefs", "kavalan-mail-state"];',
      '    for (var i = 0; i < keys.length; i++) {',
      '      try { localStorage.removeItem(keys[i]); } catch (e) {}',
      '    }',
      '    themeSel.value = "light";',
      '    sizeRange.value = "16";',
      '    apply();',
      '    window.KavalanSite.updateCartBadge();',
      '    window.KavalanSite.toast("本機資料已清除（購物車/偏好/信箱狀態）");',
      '  });',
      '})();'
    ].join('\n');

    var body = crumbs([['首頁', 'home'], ['偏好設定', null]]) +
      '<h1>⚙️ 偏好設定（示範）</h1>' +
      '<p class="lead">主題與字級即時套用並存入 localStorage，' +
        '每個頁面載入 site.js 時都會套用。</p>' +
      '<section class="panel">' +
        '<div class="form-row"><label for="pref-theme">主題</label>' +
          '<select id="pref-theme"><option value="light">淺色</option>' +
          '<option value="dark">深色</option></select></div>' +
        '<div class="form-row"><label for="pref-size">字級 ' +
          '<span id="pref-size-label">16px</span></label>' +
          '<input type="range" id="pref-size" min="13" max="20" step="1"></div>' +
        '<p><button type="button" class="btn" id="pref-reset">重設偏好</button> ' +
          '<button type="button" class="btn btn-danger" id="pref-clear">' +
          '清除本機資料</button></p>' +
      '</section>' +
      '<section class="panel"><h2>預覽</h2>' +
        '<p>這段文字會即時反映主題與字級。The quick brown fox 跳過了懶狗。' +
        '連結範例：<a href="kavalan://home">回首頁</a>。</p></section>';

    return {
      title: '偏好設定', favicon: '⚙️',
      html: pageShell({
        title: '偏好設定', active: 'settings-demo', body: body, extraScript: js
      })
    };
  }

  function sitemapPage() {
    var groups = [
      ['主要頁面', listPages()],
      ['新聞文章', NEWS.map(function (n) {
        return { url: 'kavalan://news/article/' + n.id, title: n.title, favicon: n.icon };
      })],
      ['維基條目', WIKI.map(function (w) {
        return { url: 'kavalan://wiki/article/' + w.slug, title: w.title, favicon: w.icon };
      })],
      ['商品', PRODUCTS.map(function (p) {
        return { url: 'kavalan://shop/product/' + p.id, title: p.name, favicon: p.icon };
      })],
      ['論壇主題', FORUM_THREADS.map(function (t) {
        return { url: 'kavalan://forum/thread/' + t.id, title: t.title, favicon: '💬' };
      })],
      ['天氣城市', WEATHER_CITIES.map(function (c) {
        return { url: 'kavalan://weather?city=' + c.id, title: c.name + '天氣', favicon: '🌤️' };
      })]
    ];

    var body = crumbs([['首頁', 'home'], ['網站地圖', null]]) +
      '<h1>🗺️ 網站地圖</h1>' +
      '<p class="lead">語料庫全部頁面一覽，由資料表即時產生。</p>' +
      groups.map(function (g) {
        return '<h2>' + esc(g[0]) + '（' + g[1].length + '）</h2><ul>' +
          g[1].map(function (p) {
            return '<li>' + p.favicon + ' <a href="' + escAttr(p.url) + '">' +
              esc(p.title) + '</a> <span class="card-meta">' + esc(p.url) +
              '</span></li>';
          }).join('') + '</ul>';
      }).join('');

    return {
      title: '網站地圖', favicon: '🗺️',
      html: pageShell({ title: '網站地圖', active: 'sitemap', body: body })
    };
  }

  /* ================================================================
   * 二十六、搜尋引擎：索引建置、分詞、排名、摘要
   * 中文以雙字詞（bigram）切分，英文以單字切分；
   * 標題命中 10 分、關鍵字 6 分、內文每次 1 分（上限 8）。
   * ================================================================ */

  function tokenize(text) {
    var s = String(text || '').toLowerCase();
    var tokens = [];
    var latin = s.match(/[a-z0-9]+/g) || [];
    tokens = tokens.concat(latin);
    var cjk = s.replace(/[^一-鿿]/g, ' ').split(/\s+/);
    for (var i = 0; i < cjk.length; i++) {
      var run = cjk[i];
      if (!run) continue;
      if (run.length === 1) { tokens.push(run); continue; }
      for (var j = 0; j < run.length - 1; j++) {
        tokens.push(run.slice(j, j + 2));
      }
    }
    return tokens;
  }

  function countOccurrences(haystack, needle) {
    if (!needle) return 0;
    var count = 0, idx = 0;
    while (true) {
      idx = haystack.indexOf(needle, idx);
      if (idx < 0) break;
      count++;
      idx += needle.length;
    }
    return count;
  }

  var _searchIndexCache = null;

  function buildSearchIndex() {
    if (_searchIndexCache) return _searchIndexCache;
    var entries = [];

    function add(url, title, favicon, category, keywords, text) {
      entries.push({
        url: url, title: title, favicon: favicon, category: category,
        keywords: keywords || [], text: text || ''
      });
    }

    add('kavalan://home', 'WhiskyBoss Web 首頁', '🏠', '入口',
      ['首頁', '入口', 'portal'], SITE_TAGLINE + ' 新聞 維基 商店 論壇 天氣 信箱 遊戲');
    add('kavalan://news', 'WhiskyBoss 新聞', '📰', '新聞',
      ['新聞', '頭條'], NEWS.map(function (n) { return n.title; }).join(' '));
    NEWS.forEach(function (n) {
      add('kavalan://news/article/' + n.id, n.title, n.icon, '新聞',
        n.tags.concat([n.category, n.author]),
        n.summary + ' ' + n.body.join(' '));
    });
    add('kavalan://wiki', 'WhiskyBoss 維基', '📚', '維基',
      ['維基', '百科'], WIKI.map(function (w) { return w.title; }).join(' '));
    WIKI.forEach(function (w) {
      add('kavalan://wiki/article/' + w.slug, w.title, w.icon, '維基',
        w.keywords,
        w.summary + ' ' + w.sections.map(function (s) {
          return s.h + ' ' + s.paras.join(' ');
        }).join(' '));
    });
    add('kavalan://shop', 'WhiskyBoss 商店', '🛒', '商店',
      ['商店', '購物'], PRODUCTS.map(function (p) { return p.name; }).join(' '));
    PRODUCTS.forEach(function (p) {
      add('kavalan://shop/product/' + p.id, p.name, p.icon, '商店',
        p.tags.concat([p.category]),
        p.desc + ' ' + p.specs.map(function (kv) { return kv.join(' '); }).join(' '));
    });
    add('kavalan://forum', 'WhiskyBoss 論壇', '💬', '論壇',
      ['論壇', '討論'], FORUM_BOARDS.map(function (b) { return b.name; }).join(' '));
    FORUM_THREADS.forEach(function (t) {
      var board = boardById(t.board);
      add('kavalan://forum/thread/' + t.id, t.title, '💬', '論壇',
        [board ? board.name : '', t.author],
        t.posts.map(function (p) { return p.text; }).join(' '));
    });
    add('kavalan://weather', '天氣預報', '🌤️', '天氣',
      ['天氣', '預報', '降雨'],
      WEATHER_CITIES.map(function (c) { return c.name; }).join(' '));
    WEATHER_CITIES.forEach(function (c) {
      add('kavalan://weather?city=' + c.id, c.name + '天氣', '🌤️', '天氣',
        ['天氣', c.name], c.desc + ' 七日預報 降雨機率');
    });
    add('kavalan://mail', 'WhiskyBoss 信箱', '✉️', '信箱',
      ['信箱', '郵件', '收件匣'], '示意信箱 收件匣 已寄出 垃圾信');
    add('kavalan://games', '小遊戲', '🎮', '遊戲',
      ['遊戲', '小遊戲'], GAMES.map(function (g) { return g.title; }).join(' '));
    GAMES.forEach(function (g) {
      add('kavalan://' + g.path, g.title, g.icon, '遊戲',
        ['遊戲', g.skills], g.desc);
    });
    add('kavalan://docs', '迷你瀏覽器引擎文件', '📖', '文件',
      ['文件', '引擎', 'HTML', 'CSS', 'JavaScript'],
      '渲染管線 解析 cascade 排版 繪製 支援表 ' +
      DOC_HTML_TAGS.concat(DOC_CSS_PROPS, DOC_JS_FEATURES)
        .map(function (r) { return r[0]; }).join(' '));
    add('kavalan://about', '關於 WhiskyBoss Web', 'ℹ️', '站務',
      ['關於', '聲明'], '語料庫統計 內容聲明 示意資料');
    add('kavalan://help', '使用說明', '❓', '站務',
      ['說明', '快捷鍵', 'FAQ'],
      HELP_FAQ.map(function (f) { return f.q + ' ' + f.a; }).join(' '));
    add('kavalan://settings-demo', '偏好設定', '⚙️', '站務',
      ['設定', '主題', '字級'], '深色主題 字級 localStorage');
    add('kavalan://sitemap', '網站地圖', '🗺️', '站務',
      ['網站地圖', 'sitemap'], '全部頁面一覽');

    _searchIndexCache = entries;
    return entries;
  }

  function makeSnippet(text, terms, radius) {
    var lower = text.toLowerCase();
    var bestIdx = -1, bestTerm = '';
    for (var i = 0; i < terms.length; i++) {
      var idx = lower.indexOf(terms[i].toLowerCase());
      if (idx >= 0 && (bestIdx < 0 || idx < bestIdx)) {
        bestIdx = idx; bestTerm = terms[i];
      }
    }
    if (bestIdx < 0) return truncate(text, radius * 2);
    var start = Math.max(0, bestIdx - radius);
    var end = Math.min(text.length, bestIdx + bestTerm.length + radius);
    return (start > 0 ? '…' : '') + text.slice(start, end) +
      (end < text.length ? '…' : '');
  }

  /*
   * search(q, opts) -> [{url,title,favicon,category,score,snippet,matchedTerms}]
   * opts: {category, limit}
   * 計分：完整查詢字串出現在標題 +25；每個詞標題命中 +10、
   * 關鍵字命中 +6、內文出現次數（上限 8）每詞 +1；
   * 全部詞都命中（AND）再 +15。依分數降序、同分依標題。
   */
  function searchCorpus(q, opts) {
    opts = opts || {};
    var query = String(q || '').trim();
    if (!query) return [];
    var terms = uniq(tokenize(query));
    if (!terms.length) terms = [query.toLowerCase()];
    var index = buildSearchIndex();
    var results = [];

    for (var i = 0; i < index.length; i++) {
      var e = index[i];
      if (opts.category && e.category !== opts.category) continue;
      var titleLower = e.title.toLowerCase();
      var kwLower = e.keywords.join(' ').toLowerCase();
      var textLower = e.text.toLowerCase();
      var score = 0;
      var matched = [];
      if (titleLower.indexOf(query.toLowerCase()) >= 0) score += 25;
      for (var j = 0; j < terms.length; j++) {
        var term = terms[j];
        var termScore = 0;
        if (titleLower.indexOf(term) >= 0) termScore += 10;
        if (kwLower.indexOf(term) >= 0) termScore += 6;
        termScore += Math.min(8, countOccurrences(textLower, term));
        if (termScore > 0) matched.push(term);
        score += termScore;
      }
      if (matched.length === terms.length && terms.length > 1) score += 15;
      if (score <= 0) continue;
      results.push({
        url: e.url, title: e.title, favicon: e.favicon,
        category: e.category, score: score,
        snippet: makeSnippet(e.text, matched.length ? matched : terms, 42),
        matchedTerms: matched
      });
    }

    results.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return a.title < b.title ? -1 : 1;
    });
    return results.slice(0, opts.limit || 20);
  }

  function searchPage(params, query) {
    var q = String(query.q || '').trim();
    var cat = query.category || '';
    var results = q ? searchCorpus(q, { category: cat || undefined, limit: 30 }) : [];
    var terms = uniq(tokenize(q));
    var categories = uniq(buildSearchIndex().map(function (e) { return e.category; }));

    var form = '<form class="hero-search" action="kavalan://search" method="get" ' +
      'style="margin-bottom:14px">' +
      '<input type="text" name="q" value="' + escAttr(q) +
      '" placeholder="輸入關鍵字…" aria-label="搜尋">' +
      '<button type="submit">搜尋</button></form>';

    var catTabs = q
      ? '<div class="tabs"><a class="tab' + (!cat ? ' tab-active' : '') +
        '" href="kavalan://search?q=' + encodeURIComponent(q) + '">全部</a>' +
        categories.map(function (c) {
          return '<a class="tab' + (c === cat ? ' tab-active' : '') +
            '" href="kavalan://search?q=' + encodeURIComponent(q) +
            '&category=' + encodeURIComponent(c) + '">' + esc(c) + '</a>';
        }).join('') + '</div>'
      : '';

    var content;
    if (!q) {
      content = '<div class="empty"><div class="e-icon">🔎</div>' +
        '<p>輸入關鍵字搜尋整個 WhiskyBoss Web。</p>' +
        '<p>試試：' + tagChips(['威士忌', '火車', '鍵盤', '瀏覽器', '天氣', '咖啡']) +
        '</p></div>';
    } else if (!results.length) {
      content = '<div class="empty"><div class="e-icon">🕳️</div>' +
        '<p>找不到與「' + esc(q) + '」相關的頁面。</p>' +
        '<p>換個關鍵字，或逛逛 <a href="kavalan://sitemap">網站地圖</a>。</p></div>';
    } else {
      content = '<p class="card-meta">找到 ' + results.length + ' 筆結果' +
        (cat ? '（分類：' + esc(cat) + '）' : '') + '，依相關性排序。</p>' +
        results.map(function (r) {
          return '<article class="search-result">' +
            '<p class="search-url">' + r.favicon + ' ' + esc(r.url) +
              ' <span class="chip">' + esc(r.category) + '</span></p>' +
            '<h3><a href="' + escAttr(r.url) + '">' +
              highlight(r.title, terms) + '</a></h3>' +
            '<p>' + highlight(r.snippet, terms) + '</p>' +
            '<p class="card-meta">相關分數 ' + r.score + '</p></article>';
        }).join('');
    }

    var body = crumbs([['首頁', 'home'], ['搜尋', null]]) +
      '<h1>🔎 站內搜尋</h1>' + form + catTabs + content;

    return {
      title: q ? '搜尋：' + q : '站內搜尋', favicon: '🔎',
      html: pageShell({
        title: q ? '搜尋「' + q + '」' : '站內搜尋', active: 'search', body: body
      })
    };
  }

  /* ================================================================
   * 二十六之二、延伸產生器：標籤頁、分類頁、商品比較、列印版
   * ================================================================ */

  function allNewsTags() {
    var counts = {};
    NEWS.forEach(function (n) {
      n.tags.forEach(function (t) { counts[t] = (counts[t] || 0) + 1; });
    });
    return Object.keys(counts)
      .map(function (t) { return { tag: t, count: counts[t] }; })
      .sort(function (a, b) { return b.count - a.count; });
  }

  function newsTagPage(params) {
    var tag = params.tag;
    var list = NEWS.filter(function (n) { return n.tags.indexOf(tag) >= 0; });
    if (!list.length) return null;
    var relatedTags = allNewsTags().filter(function (x) { return x.tag !== tag; })
      .slice(0, 10);
    var body = crumbs([['首頁', 'home'], ['新聞', 'news'], ['標籤：' + tag, null]]) +
      '<h1>🏷️ 標籤：' + esc(tag) + '</h1>' +
      '<p class="lead">共 ' + list.length + ' 篇示意報導帶有這個標籤。</p>' +
      list.map(articleCard).join('') +
      '<h2>其他熱門標籤</h2><p>' + relatedTags.map(function (x) {
        return '<a class="tag" href="kavalan://news/tag/' +
          encodeURIComponent(x.tag) + '">' + esc(x.tag) + '（' + x.count + '）</a>';
      }).join(' ') + '</p>';
    return {
      title: '標籤：' + tag, favicon: '🏷️',
      html: pageShell({ title: '標籤 ' + tag, active: 'news', body: body })
    };
  }

  function shopCategoryPage(params) {
    var cat = params.cat;
    var list = PRODUCTS.filter(function (p) { return p.category === cat; });
    if (!list.length) return null;
    var avgPrice = Math.round(sumBy(list, function (p) { return p.price; }) / list.length);
    var avgRating = (sumBy(list, function (p) { return p.rating; }) / list.length).toFixed(1);
    var top = list.slice().sort(function (a, b) { return b.rating - a.rating; })[0];
    var cheapest = list.slice().sort(function (a, b) { return a.price - b.price; })[0];
    var body = crumbs([['首頁', 'home'], ['商店', 'shop'], [cat, null]]) +
      '<h1>🛒 ' + esc(cat) + '專區</h1>' +
      '<p class="lead">' + list.length + ' 件示意商品，平均價格 ' + fmtMoney(avgPrice) +
        '，平均評價 ' + avgRating + '。</p>' +
      '<div class="stat-row">' +
        '<div class="stat"><div class="s-num">' + list.length + '</div>商品數</div>' +
        '<div class="stat"><div class="s-num">' + fmtMoney(cheapest.price) +
          '</div>最低價（' + esc(cheapest.name) + '）</div>' +
        '<div class="stat"><div class="s-num">' + top.rating.toFixed(1) +
          '</div>最高評價（' + esc(top.name) + '）</div>' +
      '</div>' +
      '<div class="product-grid" style="margin-top:16px">' +
        list.map(productCard).join('') + '</div>' +
      '<p style="margin-top:14px"><a class="btn" href="kavalan://shop?category=' +
        encodeURIComponent(cat) + '">在商店中篩選此分類</a> ' +
        '<a class="btn" href="kavalan://shop/compare?ids=' +
        list.slice(0, 3).map(function (p) { return p.id; }).join(',') +
        '">比較前三件</a></p>';
    return {
      title: cat + '專區', favicon: '🛒',
      html: pageShell({ title: cat + '專區', active: 'shop', body: body })
    };
  }

  // 商品比較：?ids=1,5,7 — 規格聯集表、最佳價格/評價標示。
  function shopComparePage(params, query) {
    var ids = String(query.ids || '').split(',')
      .map(function (s) { return Number(s.trim()); })
      .filter(function (n) { return n > 0; })
      .slice(0, 4);
    var items = ids.map(function (id) { return byId(PRODUCTS, id); })
      .filter(Boolean);
    if (items.length < 2) {
      items = PRODUCTS.slice(0, 3);
    }
    var bestPrice = Math.min.apply(null, items.map(function (p) { return p.price; }));
    var bestRating = Math.max.apply(null, items.map(function (p) { return p.rating; }));
    var specKeys = uniq(items.reduce(function (acc, p) {
      return acc.concat(p.specs.map(function (kv) { return kv[0]; }));
    }, []));

    function specOf(p, key) {
      for (var i = 0; i < p.specs.length; i++) {
        if (p.specs[i][0] === key) return p.specs[i][1];
      }
      return '—';
    }

    var head = '<tr><th>項目</th>' + items.map(function (p) {
      return '<th>' + p.icon + ' <a href="kavalan://shop/product/' + p.id + '">' +
        esc(p.name) + '</a></th>';
    }).join('') + '</tr>';
    var rows = [
      '<tr><td>價格</td>' + items.map(function (p) {
        return '<td>' + fmtMoney(p.price) +
          (p.price === bestPrice ? ' <span class="chip">最低</span>' : '') + '</td>';
      }).join('') + '</tr>',
      '<tr><td>評價</td>' + items.map(function (p) {
        return '<td>' + stars(p.rating) + ' ' + p.rating.toFixed(1) +
          (p.rating === bestRating ? ' <span class="chip">最高</span>' : '') + '</td>';
      }).join('') + '</tr>',
      '<tr><td>分類</td>' + items.map(function (p) {
        return '<td>' + esc(p.category) + '</td>';
      }).join('') + '</tr>',
      '<tr><td>庫存</td>' + items.map(function (p) {
        return '<td>' + p.stock + ' 件</td>';
      }).join('') + '</tr>'
    ].concat(specKeys.map(function (key) {
      return '<tr><td>' + esc(key) + '</td>' + items.map(function (p) {
        return '<td>' + esc(specOf(p, key)) + '</td>';
      }).join('') + '</tr>';
    })).concat([
      '<tr><td></td>' + items.map(function (p) {
        return '<td><button type="button" class="btn btn-primary btn-small add-cart" ' +
          'data-id="' + p.id + '">加入購物車</button></td>';
      }).join('') + '</tr>'
    ]);

    var picker = PRODUCTS.map(function (p) {
      return '<option value="' + p.id + '">' + p.icon + ' ' + esc(p.name) + '</option>';
    }).join('');

    var body = crumbs([['首頁', 'home'], ['商店', 'shop'], ['商品比較', null]]) +
      '<h1>⚖️ 商品比較</h1>' +
      '<p class="lead">比較 ' + items.length + ' 件示意商品（網址參數 ids，最多四件）。</p>' +
      '<form class="toolbar" action="kavalan://shop/compare" method="get">' +
        '<label>商品編號（逗號分隔）<input type="text" name="ids" value="' +
          items.map(function (p) { return p.id; }).join(',') + '"></label>' +
        '<button class="btn btn-primary" type="submit">比較</button>' +
        '<span class="card-meta">全部商品：<select>' + picker + '</select></span>' +
      '</form>' +
      '<table class="data-table"><thead>' + head + '</thead><tbody>' +
      rows.join('') + '</tbody></table>';

    return {
      title: '商品比較', favicon: '⚖️',
      html: pageShell({ title: '商品比較', active: 'shop', body: body })
    };
  }

  // 維基列印版：去掉導覽裝飾，只留條目本文（仍套共用樣式）。
  function wikiPrintPage(params) {
    var w = wikiBySlug(params.slug);
    if (!w) return null;
    var body = '<article class="panel">' +
      '<p class="card-meta">WhiskyBoss 維基 · 列印版 · kavalan://wiki/article/' +
        w.slug + '</p>' +
      '<h1>' + w.icon + ' ' + esc(w.title) + '</h1>' +
      '<p class="lead">' + esc(w.summary) + '</p>' +
      infoTable(w.infobox) +
      w.sections.map(function (s) {
        return '<h2>' + esc(s.h) + '</h2>' +
          s.paras.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('');
      }).join('') +
      '<div class="notice">示意條目，非權威資料。' +
        (w.slug === 'whisky' ? '未滿十八歲禁止飲酒。' : '') + '</div>' +
      '<p><a class="btn" href="kavalan://wiki/article/' + w.slug + '">← 回一般版</a></p>' +
    '</article>';
    return {
      title: w.title + '（列印版）', favicon: '🖨️',
      html: pageShell({ title: w.title + ' 列印版', active: 'wiki', body: body })
    };
  }

  function weatherCityPage(params, query) {
    var q = {};
    for (var k in query) q[k] = query[k];
    q.city = params.city;
    return weatherPage(params, q);
  }

  /* ================================================================
   * 二十六之三、互動頁：發新主題、寫信、遊戲成績
   * ================================================================ */

  function forumNewPage() {
    var js = [
      '(function () {',
      '  var KEY = "kavalan-forum-local-threads";',
      '  var listEl = document.getElementById("local-threads");',
      '  var form = document.getElementById("new-thread-form");',
      '  function esc(s) {',
      '    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")',
      '      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");',
      '  }',
      '  function render() {',
      '    var threads = window.KavalanSite.readJSON(KEY, []);',
      '    if (!threads.length) {',
      '      listEl.innerHTML = "<p class=\\"card-meta\\">尚無本機主題，發表第一篇吧。</p>";',
      '      return;',
      '    }',
      '    var html = "";',
      '    for (var i = threads.length - 1; i >= 0; i--) {',
      '      var t = threads[i];',
      '      html += "<article class=\\"post\\"><h3>" + esc(t.title) + "</h3>" +',
      '        "<p class=\\"card-meta\\">" + esc(t.board) + " · " + esc(t.author) +',
      '        " · " + esc(t.date) + "</p><p>" + esc(t.text) + "</p></article>";',
      '    }',
      '    listEl.innerHTML = html;',
      '  }',
      '  if (form) form.addEventListener("submit", function (ev) {',
      '    if (ev && ev.preventDefault) ev.preventDefault();',
      '    var title = document.getElementById("nt-title").value.replace(/^\\s+|\\s+$/g, "");',
      '    var author = document.getElementById("nt-author").value.replace(/^\\s+|\\s+$/g, "") || "訪客";',
      '    var board = document.getElementById("nt-board").value;',
      '    var text = document.getElementById("nt-text").value.replace(/^\\s+|\\s+$/g, "");',
      '    var err = document.getElementById("nt-error");',
      '    if (title.length < 4) { err.textContent = "標題至少四個字"; return; }',
      '    if (!text) { err.textContent = "內容不可空白"; return; }',
      '    err.textContent = "";',
      '    var threads = window.KavalanSite.readJSON(KEY, []);',
      '    var d = new Date();',
      '    function pad(n) { return (n < 10 ? "0" : "") + n; }',
      '    threads.push({ title: title, author: author, board: board, text: text,',
      '      date: d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) });',
      '    window.KavalanSite.writeJSON(KEY, threads);',
      '    document.getElementById("nt-title").value = "";',
      '    document.getElementById("nt-text").value = "";',
      '    render();',
      '    window.KavalanSite.toast("主題已發表（存在本機）");',
      '  });',
      '  render();',
      '})();'
    ].join('\n');

    var body = crumbs([['首頁', 'home'], ['論壇', 'forum'], ['發表新主題', null]]) +
      '<h1>✏️ 發表新主題</h1>' +
      '<p class="lead">示意論壇：主題存在 localStorage，不會上傳。</p>' +
      '<section class="panel"><form id="new-thread-form">' +
        '<div class="form-row"><label for="nt-board">看板</label>' +
          '<select id="nt-board">' + FORUM_BOARDS.map(function (b) {
            return '<option value="' + escAttr(b.name) + '">' + b.icon + ' ' +
              esc(b.name) + '</option>';
          }).join('') + '</select></div>' +
        '<div class="form-row"><label for="nt-title">標題</label>' +
          '<input type="text" id="nt-title" placeholder="至少四個字"></div>' +
        '<div class="form-row"><label for="nt-author">暱稱</label>' +
          '<input type="text" id="nt-author" placeholder="訪客"></div>' +
        '<div class="form-row"><label for="nt-text">內容</label>' +
          '<textarea id="nt-text" rows="5" placeholder="想討論什麼？"></textarea></div>' +
        '<p id="nt-error" class="form-error"></p>' +
        '<button type="submit" class="btn btn-primary">發表</button>' +
      '</form></section>' +
      '<h2>我的本機主題</h2><div id="local-threads"></div>' +
      '<p><a class="btn" href="kavalan://forum">← 回論壇</a></p>';

    return {
      title: '發表新主題', favicon: '✏️',
      html: pageShell({
        title: '發表新主題', active: 'forum', body: body, extraScript: js
      })
    };
  }

  function mailComposePage() {
    var js = [
      '(function () {',
      '  var DRAFT_KEY = "kavalan-mail-draft";',
      '  var to = document.getElementById("mc-to");',
      '  var subject = document.getElementById("mc-subject");',
      '  var text = document.getElementById("mc-text");',
      '  var err = document.getElementById("mc-error");',
      '  var ok = document.getElementById("mc-ok");',
      '  var draft = window.KavalanSite.readJSON(DRAFT_KEY, null);',
      '  if (draft) {',
      '    to.value = draft.to || "";',
      '    subject.value = draft.subject || "";',
      '    text.value = draft.text || "";',
      '    ok.textContent = "已還原上次的草稿。";',
      '  }',
      '  function autosave() {',
      '    window.KavalanSite.writeJSON(DRAFT_KEY,',
      '      { to: to.value, subject: subject.value, text: text.value });',
      '  }',
      '  to.addEventListener("input", autosave);',
      '  subject.addEventListener("input", autosave);',
      '  text.addEventListener("input", autosave);',
      '  document.getElementById("mc-form").addEventListener("submit", function (ev) {',
      '    if (ev && ev.preventDefault) ev.preventDefault();',
      '    var addr = to.value.replace(/^\\s+|\\s+$/g, "");',
      '    if (addr.indexOf("@") < 1) { err.textContent = "收件者格式不正確（需含 @）"; return; }',
      '    if (!subject.value.replace(/^\\s+|\\s+$/g, "")) { err.textContent = "主旨不可空白"; return; }',
      '    if (!text.value.replace(/^\\s+|\\s+$/g, "")) { err.textContent = "內文不可空白"; return; }',
      '    err.textContent = "";',
      '    ok.textContent = "信件已寄出（示意）：寄給 " + addr + "，本站不寄送真實郵件。";',
      '    try { localStorage.removeItem(DRAFT_KEY); } catch (e) {}',
      '    subject.value = ""; text.value = "";',
      '  });',
      '})();'
    ].join('\n');

    var body = crumbs([['首頁', 'home'], ['信箱', 'mail'], ['寫信', null]]) +
      '<h1>✉️ 寫信（示意）</h1>' +
      '<p class="lead">草稿自動存在 localStorage；送出僅示範驗證，不寄真實郵件。</p>' +
      '<section class="panel"><form id="mc-form">' +
        '<div class="form-row"><label for="mc-to">收件者</label>' +
          '<input type="email" id="mc-to" placeholder="friend@kavalan"></div>' +
        '<div class="form-row"><label for="mc-subject">主旨</label>' +
          '<input type="text" id="mc-subject" placeholder="主旨"></div>' +
        '<div class="form-row"><label for="mc-text">內文</label>' +
          '<textarea id="mc-text" rows="7" placeholder="寫點什麼…"></textarea></div>' +
        '<p id="mc-error" class="form-error"></p>' +
        '<p id="mc-ok" class="form-ok"></p>' +
        '<button type="submit" class="btn btn-primary">寄出（示意）</button> ' +
        '<a class="btn" href="kavalan://mail">回信箱</a>' +
      '</form></section>';

    return {
      title: '寫信', favicon: '✉️',
      html: pageShell({
        title: '寫信', active: 'mail', body: body, extraScript: js
      })
    };
  }

  function gamesScoresPage() {
    var js = [
      '(function () {',
      '  function show(id, text) {',
      '    var el = document.getElementById(id);',
      '    if (el) el.textContent = text;',
      '  }',
      '  function render() {',
      '    var guess = window.KavalanSite.readJSON("kavalan-game-guess-best", null);',
      '    var memory = window.KavalanSite.readJSON("kavalan-game-memory-best", null);',
      '    var reaction = window.KavalanSite.readJSON("kavalan-game-reaction-best", null);',
      '    show("score-guess", guess ? guess + " 次猜中" : "尚無紀錄");',
      '    show("score-memory", memory ? memory.moves + " 步 · " + memory.seconds + " 秒" : "尚無紀錄");',
      '    show("score-reaction", reaction ? reaction + " 毫秒" : "尚無紀錄");',
      '  }',
      '  document.getElementById("score-clear").addEventListener("click", function () {',
      '    var keys = ["kavalan-game-guess-best", "kavalan-game-memory-best",',
      '      "kavalan-game-reaction-best"];',
      '    for (var i = 0; i < keys.length; i++) {',
      '      try { localStorage.removeItem(keys[i]); } catch (e) {}',
      '    }',
      '    render();',
      '    window.KavalanSite.toast("成績已清除");',
      '  });',
      '  render();',
      '})();'
    ].join('\n');

    var rows = GAMES.map(function (g) {
      return '<tr><td>' + g.icon + ' <a href="kavalan://' + g.path + '">' +
        esc(g.title) + '</a></td><td id="score-' + g.id + '">讀取中…</td>' +
        '<td>' + esc(g.skills) + '</td></tr>';
    }).join('');

    var body = crumbs([['首頁', 'home'], ['遊戲', 'games'], ['最佳成績', null]]) +
      '<h1>🏆 最佳成績</h1>' +
      '<p class="lead">成績存在 localStorage，只屬於這台裝置。</p>' +
      '<table class="data-table"><thead><tr><th>遊戲</th><th>最佳成績</th>' +
      '<th>訓練</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<p style="margin-top:14px"><button type="button" class="btn btn-danger" ' +
        'id="score-clear">清除全部成績</button> ' +
        '<a class="btn" href="kavalan://games">回遊戲列表</a></p>';

    return {
      title: '最佳成績', favicon: '🏆',
      html: pageShell({
        title: '最佳成績', active: 'games', body: body, extraScript: js
      })
    };
  }

  /* ================================================================
   * 二十六之四、機器可讀資源：RSS、JSON API、搜尋建議
   * ================================================================ */

  function xmlEsc(s) {
    return esc(s).replace(/&#39;/g, '&apos;');
  }

  // RSS 2.0 示意 feed：由新聞資料表產生，日期轉 RFC-822 格式。
  function newsFeedXml() {
    var items = NEWS.map(function (n) {
      var d = new Date(Date.parse(n.date.replace(' ', 'T') + ':00Z'));
      return '  <item>\n' +
        '    <title>' + xmlEsc(n.title) + '</title>\n' +
        '    <link>kavalan://news/article/' + n.id + '</link>\n' +
        '    <guid isPermaLink="false">kavalan-news-' + n.id + '</guid>\n' +
        '    <category>' + xmlEsc(n.category) + '</category>\n' +
        '    <author>' + xmlEsc(n.author) + '</author>\n' +
        '    <pubDate>' + d.toUTCString() + '</pubDate>\n' +
        '    <description>' + xmlEsc(n.summary) + '</description>\n' +
        '  </item>';
    }).join('\n');
    return {
      title: 'WhiskyBoss 新聞 RSS', favicon: '📡',
      contentType: 'application/rss+xml',
      html: '<?xml version="1.0" encoding="UTF-8"?>\n' +
        '<rss version="2.0">\n<channel>\n' +
        '  <title>WhiskyBoss 新聞（示意）</title>\n' +
        '  <link>kavalan://news</link>\n' +
        '  <description>虛構示意新聞 feed</description>\n' +
        '  <language>zh-TW</language>\n' +
        items + '\n</channel>\n</rss>'
    };
  }

  function apiSearchJson(params, query) {
    var q = String(query.q || '');
    var results = searchCorpus(q, { limit: 10 }).map(function (r) {
      return {
        url: r.url, title: r.title, category: r.category,
        score: r.score, snippet: r.snippet
      };
    });
    return {
      title: 'search.json', favicon: '🧾', contentType: 'application/json',
      html: JSON.stringify({
        simulated: true, query: q, count: results.length, results: results
      }, null, 2)
    };
  }

  function apiWeatherJson(params, query) {
    var city = cityById(query.city || 'taipei');
    var today = CORPUS_NOW.slice(0, 10);
    return {
      title: 'weather.json', favicon: '🧾', contentType: 'application/json',
      html: JSON.stringify({
        simulated: true,
        note: '示意預報，非真實氣象資料',
        city: city.name, cityId: city.id,
        forecast: forecast(city, today, 7).map(function (d) {
          return {
            date: d.date, condition: d.condition,
            high: d.high, low: d.low, rainChance: d.rainChance,
            humidity: d.humidity, wind: d.wind, uv: d.uv
          };
        })
      }, null, 2)
    };
  }

  /*
   * suggestQueries(prefix, limit)：搜尋框自動完成用。
   * 從索引標題與關鍵字收集以 prefix 開頭（或包含）的候選詞，
   * 依出現頻率排序；中文以雙字詞與完整關鍵字為候選。
   */
  function suggestQueries(prefix, limit) {
    var p = String(prefix || '').trim().toLowerCase();
    if (!p) return [];
    var freq = {};
    buildSearchIndex().forEach(function (e) {
      var candidates = e.keywords.concat([e.title]);
      candidates.forEach(function (c) {
        var lower = String(c).toLowerCase();
        if (lower.indexOf(p) === 0 || lower.indexOf(p) > 0) {
          freq[c] = (freq[c] || 0) + (lower.indexOf(p) === 0 ? 2 : 1);
        }
      });
      tokenize(e.title).forEach(function (tok) {
        if (tok.indexOf(p) === 0 && tok !== p) {
          freq[tok] = (freq[tok] || 0) + 1;
        }
      });
    });
    return Object.keys(freq)
      .sort(function (a, b) { return freq[b] - freq[a] || a.length - b.length; })
      .slice(0, limit || 8);
  }

  /* ================================================================
   * 二十七、404 頁（附相近網址推薦）
   * ================================================================ */

  function knownPaths() {
    var paths = Object.keys(PAGES);
    NEWS.forEach(function (n) { paths.push('news/article/' + n.id); });
    WIKI.forEach(function (w) { paths.push('wiki/article/' + w.slug); });
    PRODUCTS.forEach(function (p) { paths.push('shop/product/' + p.id); });
    FORUM_THREADS.forEach(function (t) { paths.push('forum/thread/' + t.id); });
    FORUM_BOARDS.forEach(function (b) { paths.push('forum/board/' + b.id); });
    return paths;
  }

  function suggestPaths(path, k) {
    var scored = knownPaths().map(function (p) {
      var d = editDistance(path, p);
      // 共同前綴加分：news/articel/1 應推薦 news/article/1
      var prefix = 0;
      while (prefix < path.length && prefix < p.length &&
             path.charAt(prefix) === p.charAt(prefix)) prefix++;
      return { path: p, score: d - prefix * 0.5 };
    });
    scored.sort(function (a, b) { return a.score - b.score; });
    return scored.slice(0, k || 5).map(function (x) { return x.path; });
  }

  function notFoundPage(path) {
    var suggestions = suggestPaths(path || '', 5);
    var titleOf = {};
    listPages().forEach(function (p) {
      titleOf[p.url.replace('kavalan://', '')] = p;
    });

    var body = '<div class="empty">' +
      '<div class="e-icon">🧭</div>' +
      '<h1>404 — 找不到這個頁面</h1>' +
      '<p class="lead">網址 <code>kavalan://' + esc(path || '') +
        '</code> 不在 WhiskyBoss Web 語料庫裡。</p>' +
      '<p>可能是打錯字，或頁面已搬家。你是不是想找：</p>' +
      '<ul style="text-align:left;max-width:480px;margin:12px auto">' +
        suggestions.map(function (p) {
          var meta = titleOf[p];
          return '<li>' + (meta ? meta.favicon + ' ' : '🔗 ') +
            '<a href="kavalan://' + escAttr(p) + '">kavalan://' + esc(p) + '</a>' +
            (meta ? ' — ' + esc(meta.title) : '') + '</li>';
        }).join('') +
      '</ul>' +
      '<form class="hero-search" action="kavalan://search" method="get" ' +
        'style="max-width:520px;margin:16px auto">' +
        '<input type="text" name="q" placeholder="或搜尋看看…" aria-label="搜尋">' +
        '<button type="submit">搜尋</button></form>' +
      '<p><a class="btn btn-primary" href="kavalan://home">回首頁</a> ' +
        '<a class="btn" href="kavalan://sitemap">網站地圖</a></p>' +
    '</div>';

    return {
      title: '404 找不到頁面', favicon: '🧭',
      html: pageShell({ title: '404 找不到頁面', active: '', body: body })
    };
  }

  /* ================================================================
   * 二十八、PAGES 對照表與動態路由
   * PAGES 的值可以是靜態 {title,favicon,html}，
   * 或 generator(params, query) -> {title,favicon,html}（回 null 表 404）。
   * ================================================================ */

  var PAGES = {
    'home': function () { return homePage(); },
    'news': function (params, query) { return newsListPage(params, query); },
    'wiki': function () { return wikiIndexPage(); },
    'shop': function (params, query) { return shopListPage(params, query); },
    'shop/cart': function () { return cartPage(); },
    'forum': function () { return forumIndexPage(); },
    'weather': function (params, query) { return weatherPage(params, query); },
    'mail': function (params, query) { return mailPage(params, query); },
    'games': function () { return gamesIndexPage(); },
    'games/guess': function () { return guessGamePage(); },
    'games/memory': function () { return memoryGamePage(); },
    'games/reaction': function () { return reactionGamePage(); },
    'docs': function () { return docsIndexPage(); },
    'docs/html': function () { return docsSectionPage('html'); },
    'docs/css': function () { return docsSectionPage('css'); },
    'docs/js': function () { return docsSectionPage('js'); },
    'docs/examples': function () { return docsExamplesPage(); },
    'search': function (params, query) { return searchPage(params, query); },
    'about': function () { return aboutPage(); },
    'help': function () { return helpPage(); },
    'settings-demo': function () { return settingsDemoPage(); },
    'sitemap': function () { return sitemapPage(); },
    'forum/new': function () { return forumNewPage(); },
    'mail/compose': function () { return mailComposePage(); },
    'games/scores': function () { return gamesScoresPage(); },
    'shop/compare': function (params, query) { return shopComparePage(params, query); },
    'news/feed.xml': function () { return newsFeedXml(); },
    'api/search.json': function (params, query) { return apiSearchJson(params, query); },
    'api/weather.json': function (params, query) { return apiWeatherJson(params, query); },
    'assets/site.css': {
      title: 'site.css', favicon: '🎨', html: SITE_CSS, contentType: 'text/css'
    },
    'assets/site.js': {
      title: 'site.js', favicon: '📜', html: SITE_JS, contentType: 'text/javascript'
    },
    'assets/robots.txt': {
      title: 'robots.txt', favicon: '🤖', html: ROBOTS_TXT, contentType: 'text/plain'
    },
    'api/status.json': function () {
      return {
        title: 'status.json', favicon: '🧾',
        html: statusJson(), contentType: 'application/json'
      };
    }
  };

  // 動態路由：pattern 中的 :name 捕捉一段路徑。
  var ROUTES = [
    { pattern: 'news/article/:id', handler: newsArticlePage },
    { pattern: 'wiki/article/:slug', handler: wikiArticlePage },
    { pattern: 'shop/product/:id', handler: shopProductPage },
    { pattern: 'forum/board/:id', handler: forumBoardPage },
    { pattern: 'forum/thread/:id', handler: forumThreadPage },
    { pattern: 'news/tag/:tag', handler: newsTagPage },
    { pattern: 'shop/category/:cat', handler: shopCategoryPage },
    { pattern: 'wiki/article/:slug/print', handler: wikiPrintPage },
    { pattern: 'weather/:city', handler: weatherCityPage }
  ];

  function compileRoute(pattern) {
    var names = [];
    var regexParts = pattern.split('/').map(function (seg) {
      if (seg.charAt(0) === ':') {
        names.push(seg.slice(1));
        return '([^/]+)';
      }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    });
    return { regex: new RegExp('^' + regexParts.join('/') + '$'), names: names };
  }

  ROUTES.forEach(function (r) {
    var compiled = compileRoute(r.pattern);
    r.regex = compiled.regex;
    r.names = compiled.names;
  });

  function matchRoute(path) {
    for (var i = 0; i < ROUTES.length; i++) {
      var m = ROUTES[i].regex.exec(path);
      if (!m) continue;
      var params = {};
      for (var j = 0; j < ROUTES[i].names.length; j++) {
        params[ROUTES[i].names[j]] = safeDecode(m[j + 1]);
      }
      return { route: ROUTES[i], params: params };
    }
    return null;
  }

  /* ================================================================
   * 二十九、resolve：路由器主入口
   * ================================================================ */

  function contentTypeFor(path, page) {
    if (page && page.contentType) return page.contentType;
    if (/\.css$/.test(path)) return 'text/css';
    if (/\.js$/.test(path)) return 'text/javascript';
    if (/\.json$/.test(path)) return 'application/json';
    if (/\.txt$/.test(path)) return 'text/plain';
    if (/\.xml$/.test(path)) return 'application/rss+xml';
    return 'text/html';
  }

  /*
   * resolve(rawUrl) -> {
   *   status: 200 | 302 | 404,
   *   title, favicon, html, redirect, contentType, url, path, query
   * }
   * - 別名 / http(s) / www 主機：status 302，redirect 為 canonical URL，
   *   html 為空字串，runtime 應導向 redirect 後再 resolve。
   * - 尾斜線差異不轉址，直接服務（kavalan://news/ == kavalan://news）。
   * - 未知路徑或動態路由查無資料：status 404 + 樣式化 404 頁。
   * - view-source: 由 runtime 處理；若傳入，這裡剝掉前綴照常解析，
   *   並在結果標記 viewSource: true 供 runtime 參考。
   */
  function resolve(rawUrl) {
    var input = String(rawUrl == null ? '' : rawUrl).trim();
    var viewSource = false;
    if (/^view-source:/i.test(input)) {
      viewSource = true;
      input = input.replace(/^view-source:/i, '');
    }
    var norm = normalizeUrl(input);

    if (norm.redirected) {
      var target = 'kavalan://' + norm.path +
        (norm.queryString ? '?' + norm.queryString : '');
      return {
        status: 302, title: '轉址中', favicon: '↪️', html: '',
        redirect: target, contentType: 'text/html',
        url: target, path: norm.path, query: norm.query,
        viewSource: viewSource
      };
    }

    var page = null;
    if (Object.prototype.hasOwnProperty.call(PAGES, norm.path)) {
      var entry = PAGES[norm.path];
      page = typeof entry === 'function' ? entry({}, norm.query) : entry;
    } else {
      var matched = matchRoute(norm.path);
      if (matched) page = matched.route.handler(matched.params, norm.query);
    }

    if (!page) {
      var nf = notFoundPage(norm.path);
      return {
        status: 404, title: nf.title, favicon: nf.favicon, html: nf.html,
        redirect: null, contentType: 'text/html',
        url: norm.url, path: norm.path, query: norm.query,
        viewSource: viewSource
      };
    }

    return {
      status: 200,
      title: page.title || SITE_NAME,
      favicon: page.favicon || '🌐',
      html: page.html || '',
      redirect: null,
      contentType: contentTypeFor(norm.path, page),
      url: norm.url, path: norm.path, query: norm.query,
      viewSource: viewSource
    };
  }

  /* ================================================================
   * 三十、list：主要頁面清單（書籤 / 首頁捷徑）
   * ================================================================ */

  function listPages() {
    return [
      { url: 'kavalan://home', title: 'WhiskyBoss Web 首頁', favicon: '🏠', category: '入口' },
      { url: 'kavalan://news', title: 'WhiskyBoss 新聞', favicon: '📰', category: '新聞' },
      { url: 'kavalan://wiki', title: 'WhiskyBoss 維基', favicon: '📚', category: '維基' },
      { url: 'kavalan://shop', title: 'WhiskyBoss 商店', favicon: '🛒', category: '商店' },
      { url: 'kavalan://shop/cart', title: '購物車', favicon: '🛒', category: '商店' },
      { url: 'kavalan://forum', title: 'WhiskyBoss 論壇', favicon: '💬', category: '論壇' },
      { url: 'kavalan://weather', title: '天氣預報', favicon: '🌤️', category: '天氣' },
      { url: 'kavalan://mail', title: 'WhiskyBoss 信箱', favicon: '✉️', category: '信箱' },
      { url: 'kavalan://games', title: '小遊戲', favicon: '🎮', category: '遊戲' },
      { url: 'kavalan://games/guess', title: '猜數字', favicon: '🎯', category: '遊戲' },
      { url: 'kavalan://games/memory', title: '記憶翻牌', favicon: '🃏', category: '遊戲' },
      { url: 'kavalan://games/reaction', title: '反應速度', favicon: '⚡', category: '遊戲' },
      { url: 'kavalan://docs', title: '引擎文件', favicon: '📖', category: '文件' },
      { url: 'kavalan://search', title: '站內搜尋', favicon: '🔎', category: '站務' },
      { url: 'kavalan://about', title: '關於', favicon: 'ℹ️', category: '站務' },
      { url: 'kavalan://help', title: '使用說明', favicon: '❓', category: '站務' },
      { url: 'kavalan://settings-demo', title: '偏好設定', favicon: '⚙️', category: '站務' },
      { url: 'kavalan://sitemap', title: '網站地圖', favicon: '🗺️', category: '站務' },
      { url: 'kavalan://games/scores', title: '最佳成績', favicon: '🏆', category: '遊戲' },
      { url: 'kavalan://mail/compose', title: '寫信', favicon: '✉️', category: '信箱' },
      { url: 'kavalan://forum/new', title: '發表新主題', favicon: '✏️', category: '論壇' }
    ];
  }

  /* ================================================================
   * 三十一、對外 API
   * ================================================================ */

  B.pages = {
    PAGES: PAGES,
    ROUTES: ROUTES.map(function (r) { return { pattern: r.pattern }; }),
    resolve: resolve,
    list: listPages,
    searchIndex: buildSearchIndex,
    search: searchCorpus,
    suggest: suggestQueries,
    normalizeUrl: normalizeUrl,
    parseQuery: parseQuery,
    // 原始資料表（devtools / 測試用，只讀約定）
    data: {
      news: NEWS, wiki: WIKI, products: PRODUCTS,
      boards: FORUM_BOARDS, threads: FORUM_THREADS, mails: MAILS,
      cities: WEATHER_CITIES, games: GAMES, shortcuts: SHORTCUTS,
      corpusNow: CORPUS_NOW
    },
    // 供其他模組重用的小工具
    util: {
      esc: esc, fmtNum: fmtNum, fmtMoney: fmtMoney, fmtDate: fmtDate,
      hashStr: hashStr, forecast: forecast, forecastDay: forecastDay,
      corpusStats: corpusStats, tokenize: tokenize
    }
  };
})();
