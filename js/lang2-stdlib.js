var KOS = globalThis.KOS || (globalThis.KOS = {});

/*
 * WhiskyBoss Lang 標準函式庫 2.0（JS 側函式庫）— js/lang2-stdlib.js
 *
 * 純邏輯、headless 安全：不碰 DOM、無外部相依，Node 可直接載入。
 * 掛載點：KOS.lang2.stdlib（同時提供分組命名空間與扁平別名）。
 *
 * 內容分組：
 *   collections  Deque / Heap / PriorityQueue / BST / AVLTree / Trie /
 *                Graph（BFS/DFS/Dijkstra/A* /拓撲/Kruskal）/ UnionFind /
 *                LRUCache / RingBuffer / BitSet / SortedList
 *   functional   pipe / compose / curry / memoize / debounce / throttle /
 *                lazy Seq（generator 驅動的 map/filter/take…）
 *   datetime     parse / format（strftime 風格）/ add / diff / 工作日 /
 *                相對時間（zh-TW）/ 月曆格
 *   stats        mean / median / quantile / variance / correlation /
 *                線性迴歸 / histogram
 *   string       slugify / levenshtein / diff（LCS 行差異）/ wrap /
 *                template 引擎-lite（{{var}}、{{#if}}、{{#each}}）
 *   validation   schema 驗證器（型別/必填/範圍/pattern/巢狀，zh-TW 錯誤）
 *   orm          ORM-lite：defineModel、記憶體 + VFS JSON adapter、CRUD、
 *                query builder、relations-lite、migrations-lite
 *   http         HTTP client「模擬（示意）」：假 router、middleware、
 *                request/response、latency、interceptors。完全不發真實網路請求。
 *   testing      describe / it / expect matchers、async 支援、reporter 摘要
 *   events       EventEmitter / StateMachine / TaskQueue / Result / Option
 *
 * KOS.fs 守衛：本檔只在 ORM 的 VFS adapter 被實際選用時才碰 KOS.fs，
 * 且每次使用前都檢查 exists/read/write/mkdir 是否存在；fs 不存在時
 * ORM 自動退回 in-memory adapter，功能不中斷。
 *
 * 約定：
 *   - 錯誤訊息一律 zh-TW，方便 IDE / REPL 直接呈現給使用者。
 *   - 集合類別的 iterator 皆為「快照式」或明確文件化的即時走訪，
 *     不在走訪中修改結構（除非該方法文件另有說明）。
 *   - 比較函數 cmp(a,b) 回傳負數/0/正數；預設用 < > 自然順序。
 */
(function () {
  'use strict';

  /* ============================================================
   * 共用小工具
   * ============================================================ */

  function isFn(v) { return typeof v === 'function'; }
  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v) &&
      !(v instanceof Date);
  }
  function defaultCmp(a, b) {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  }
  // 深複製（只處理 JSON 相容值 + Date；函數與類別實例原樣傳回）
  function deepClone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (v instanceof Date) return new Date(v.getTime());
    if (Array.isArray(v)) return v.map(deepClone);
    if (Object.getPrototypeOf(v) !== Object.prototype &&
        Object.getPrototypeOf(v) !== null) return v;
    var out = {};
    for (var k in v) {
      if (Object.prototype.hasOwnProperty.call(v, k)) out[k] = deepClone(v[k]);
    }
    return out;
  }
  function deepEqual(a, b) {
    if (Object.is(a, b)) return true;
    if (typeof a !== typeof b) return false;
    if (a === null || b === null || typeof a !== 'object') return false;
    if (a instanceof Date || b instanceof Date) {
      return a instanceof Date && b instanceof Date &&
        a.getTime() === b.getTime();
    }
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    var ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (var i = 0; i < ka.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(b, ka[i])) return false;
      if (!deepEqual(a[ka[i]], b[ka[i]])) return false;
    }
    return true;
  }
  function assert(cond, msg) {
    if (!cond) throw new Error(msg);
  }
  function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }
  // 取得可用的 KOS.fs（每次呼叫都重新檢查，載入順序不影響）
  function getFs() {
    var fs = KOS.fs;
    if (fs && isFn(fs.exists) && isFn(fs.read) && isFn(fs.write) &&
        isFn(fs.mkdir)) return fs;
    return null;
  }
  function nowMs() { return Date.now(); }
  function delay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  /* ============================================================
   * collections — Deque（雙端佇列，環狀緩衝實作）
   * pushFront/pushBack/popFront/popBack 皆攤銷 O(1)。
   * ============================================================ */

  function Deque(capacity) {
    this._cap = Math.max(8, capacity | 0 || 16);
    this._buf = new Array(this._cap);
    this._head = 0;          // 前端元素在 _buf 的索引
    this._size = 0;
  }
  Deque.prototype._grow = function () {
    var next = new Array(this._cap * 2);
    for (var i = 0; i < this._size; i++) {
      next[i] = this._buf[(this._head + i) % this._cap];
    }
    this._buf = next;
    this._cap *= 2;
    this._head = 0;
  };
  Object.defineProperty(Deque.prototype, 'size', {
    get: function () { return this._size; }
  });
  Object.defineProperty(Deque.prototype, 'isEmpty', {
    get: function () { return this._size === 0; }
  });
  Deque.prototype.pushBack = function (v) {
    if (this._size === this._cap) this._grow();
    this._buf[(this._head + this._size) % this._cap] = v;
    this._size++;
    return this;
  };
  Deque.prototype.pushFront = function (v) {
    if (this._size === this._cap) this._grow();
    this._head = (this._head - 1 + this._cap) % this._cap;
    this._buf[this._head] = v;
    this._size++;
    return this;
  };
  Deque.prototype.popBack = function () {
    if (this._size === 0) return undefined;
    var idx = (this._head + this._size - 1) % this._cap;
    var v = this._buf[idx];
    this._buf[idx] = undefined;
    this._size--;
    return v;
  };
  Deque.prototype.popFront = function () {
    if (this._size === 0) return undefined;
    var v = this._buf[this._head];
    this._buf[this._head] = undefined;
    this._head = (this._head + 1) % this._cap;
    this._size--;
    return v;
  };
  Deque.prototype.peekFront = function () {
    return this._size === 0 ? undefined : this._buf[this._head];
  };
  Deque.prototype.peekBack = function () {
    return this._size === 0
      ? undefined
      : this._buf[(this._head + this._size - 1) % this._cap];
  };
  // 索引存取：0 為前端，負數由後端數起（-1 為最後一個）
  Deque.prototype.get = function (i) {
    if (i < 0) i += this._size;
    if (i < 0 || i >= this._size) return undefined;
    return this._buf[(this._head + i) % this._cap];
  };
  Deque.prototype.set = function (i, v) {
    if (i < 0) i += this._size;
    assert(i >= 0 && i < this._size, 'Deque.set 索引超出範圍：' + i);
    this._buf[(this._head + i) % this._cap] = v;
    return this;
  };
  Deque.prototype.clear = function () {
    this._buf = new Array(this._cap);
    this._head = 0;
    this._size = 0;
    return this;
  };
  Deque.prototype.toArray = function () {
    var out = new Array(this._size);
    for (var i = 0; i < this._size; i++) {
      out[i] = this._buf[(this._head + i) % this._cap];
    }
    return out;
  };
  Deque.prototype.forEach = function (fn) {
    for (var i = 0; i < this._size; i++) fn(this.get(i), i, this);
    return this;
  };
  Deque.prototype[Symbol.iterator] = function () {
    return this.toArray()[Symbol.iterator]();
  };
  Deque.from = function (iterable) {
    var d = new Deque();
    for (var v of iterable) d.pushBack(v);
    return d;
  };

  /* ============================================================
   * collections — Heap（二元堆積）與 PriorityQueue
   * Heap 預設 min-heap；傳 cmp 可改 max-heap 或依欄位排序。
   * ============================================================ */

  function Heap(cmp) {
    this._cmp = isFn(cmp) ? cmp : defaultCmp;
    this._a = [];
  }
  Object.defineProperty(Heap.prototype, 'size', {
    get: function () { return this._a.length; }
  });
  Object.defineProperty(Heap.prototype, 'isEmpty', {
    get: function () { return this._a.length === 0; }
  });
  Heap.prototype.peek = function () { return this._a[0]; };
  Heap.prototype.push = function (v) {
    var a = this._a;
    a.push(v);
    var i = a.length - 1;
    while (i > 0) {
      var parent = (i - 1) >> 1;
      if (this._cmp(a[i], a[parent]) < 0) {
        var t = a[i]; a[i] = a[parent]; a[parent] = t;
        i = parent;
      } else break;
    }
    return this;
  };
  Heap.prototype.pop = function () {
    var a = this._a;
    if (a.length === 0) return undefined;
    var top = a[0];
    var last = a.pop();
    if (a.length > 0) {
      a[0] = last;
      this._siftDown(0);
    }
    return top;
  };
  Heap.prototype._siftDown = function (i) {
    var a = this._a, n = a.length;
    for (;;) {
      var l = i * 2 + 1, r = l + 1, best = i;
      if (l < n && this._cmp(a[l], a[best]) < 0) best = l;
      if (r < n && this._cmp(a[r], a[best]) < 0) best = r;
      if (best === i) break;
      var t = a[i]; a[i] = a[best]; a[best] = t;
      i = best;
    }
  };
  // 就地把任意陣列 heapify（Floyd 法 O(n)）
  Heap.prototype.buildFrom = function (arr) {
    this._a = arr.slice();
    for (var i = (this._a.length >> 1) - 1; i >= 0; i--) this._siftDown(i);
    return this;
  };
  // 取出全部（依堆積順序，即排序後順序），會清空 heap
  Heap.prototype.drain = function () {
    var out = [];
    while (this._a.length) out.push(this.pop());
    return out;
  };
  Heap.prototype.clear = function () { this._a = []; return this; };
  Heap.prototype.toArray = function () { return this._a.slice(); };
  // 驗證堆積性質（測試/除錯用）
  Heap.prototype.isValid = function () {
    var a = this._a;
    for (var i = 0; i < a.length; i++) {
      var l = i * 2 + 1, r = l + 1;
      if (l < a.length && this._cmp(a[l], a[i]) < 0) return false;
      if (r < a.length && this._cmp(a[r], a[i]) < 0) return false;
    }
    return true;
  };

  // PriorityQueue：數字越小越優先；同優先權以插入順序 FIFO（seq 保證穩定）
  function PriorityQueue() {
    this._heap = new Heap(function (x, y) {
      if (x.priority !== y.priority) return x.priority - y.priority;
      return x.seq - y.seq;
    });
    this._seq = 0;
  }
  Object.defineProperty(PriorityQueue.prototype, 'size', {
    get: function () { return this._heap.size; }
  });
  Object.defineProperty(PriorityQueue.prototype, 'isEmpty', {
    get: function () { return this._heap.isEmpty; }
  });
  PriorityQueue.prototype.enqueue = function (item, priority) {
    this._heap.push({
      item: item,
      priority: priority === undefined ? 0 : priority,
      seq: this._seq++
    });
    return this;
  };
  PriorityQueue.prototype.dequeue = function () {
    var e = this._heap.pop();
    return e === undefined ? undefined : e.item;
  };
  PriorityQueue.prototype.peek = function () {
    var e = this._heap.peek();
    return e === undefined ? undefined : e.item;
  };
  PriorityQueue.prototype.peekPriority = function () {
    var e = this._heap.peek();
    return e === undefined ? undefined : e.priority;
  };
  PriorityQueue.prototype.clear = function () {
    this._heap.clear(); this._seq = 0; return this;
  };
  PriorityQueue.prototype.drain = function () {
    var out = [];
    while (!this.isEmpty) out.push(this.dequeue());
    return out;
  };

  /* ============================================================
   * collections — BST（二元搜尋樹）與 AVLTree（自平衡）
   * 兩者 API 對齊：insert/remove/has/get/min/max/inOrder/…
   * 值以 key 索引；insert(key, value)，value 省略時等於 key。
   * ============================================================ */

  function bstNode(key, value) {
    return { key: key, value: value, left: null, right: null, height: 1 };
  }

  function BST(cmp) {
    this._cmp = isFn(cmp) ? cmp : defaultCmp;
    this._root = null;
    this._size = 0;
  }
  Object.defineProperty(BST.prototype, 'size', {
    get: function () { return this._size; }
  });
  BST.prototype._findNode = function (key) {
    var node = this._root;
    while (node) {
      var c = this._cmp(key, node.key);
      if (c === 0) return node;
      node = c < 0 ? node.left : node.right;
    }
    return null;
  };
  BST.prototype.has = function (key) { return this._findNode(key) !== null; };
  BST.prototype.get = function (key) {
    var n = this._findNode(key);
    return n ? n.value : undefined;
  };
  BST.prototype.insert = function (key, value) {
    if (value === undefined) value = key;
    if (!this._root) {
      this._root = bstNode(key, value);
      this._size++;
      return this;
    }
    var node = this._root;
    for (;;) {
      var c = this._cmp(key, node.key);
      if (c === 0) { node.value = value; return this; }
      if (c < 0) {
        if (!node.left) { node.left = bstNode(key, value); this._size++; return this; }
        node = node.left;
      } else {
        if (!node.right) { node.right = bstNode(key, value); this._size++; return this; }
        node = node.right;
      }
    }
  };
  BST.prototype.remove = function (key) {
    var self = this, removed = false;
    function rec(node, k) {
      if (!node) return null;
      var c = self._cmp(k, node.key);
      if (c < 0) { node.left = rec(node.left, k); return node; }
      if (c > 0) { node.right = rec(node.right, k); return node; }
      removed = true;
      if (!node.left) return node.right;
      if (!node.right) return node.left;
      // 兩個子節點：以右子樹最小者（successor）取代
      var succ = node.right;
      while (succ.left) succ = succ.left;
      node.key = succ.key;
      node.value = succ.value;
      node.right = rec(node.right, succ.key);
      return node;
    }
    this._root = rec(this._root, key);
    if (removed) this._size--;
    return removed;
  };
  BST.prototype.min = function () {
    var n = this._root;
    if (!n) return undefined;
    while (n.left) n = n.left;
    return { key: n.key, value: n.value };
  };
  BST.prototype.max = function () {
    var n = this._root;
    if (!n) return undefined;
    while (n.right) n = n.right;
    return { key: n.key, value: n.value };
  };
  BST.prototype.height = function () {
    function h(n) { return n ? 1 + Math.max(h(n.left), h(n.right)) : 0; }
    return h(this._root);
  };
  BST.prototype.inOrder = function () {
    var out = [];
    (function rec(n) {
      if (!n) return;
      rec(n.left);
      out.push({ key: n.key, value: n.value });
      rec(n.right);
    })(this._root);
    return out;
  };
  BST.prototype.preOrder = function () {
    var out = [];
    (function rec(n) {
      if (!n) return;
      out.push({ key: n.key, value: n.value });
      rec(n.left); rec(n.right);
    })(this._root);
    return out;
  };
  BST.prototype.postOrder = function () {
    var out = [];
    (function rec(n) {
      if (!n) return;
      rec(n.left); rec(n.right);
      out.push({ key: n.key, value: n.value });
    })(this._root);
    return out;
  };
  // 範圍查詢 [lo, hi]（含端點），利用 BST 性質剪枝
  BST.prototype.range = function (lo, hi) {
    var out = [], cmp = this._cmp;
    (function rec(n) {
      if (!n) return;
      if (cmp(n.key, lo) > 0) rec(n.left);
      if (cmp(n.key, lo) >= 0 && cmp(n.key, hi) <= 0) {
        out.push({ key: n.key, value: n.value });
      }
      if (cmp(n.key, hi) < 0) rec(n.right);
    })(this._root);
    return out;
  };
  // 小於 key 的最大者 / 大於 key 的最小者
  BST.prototype.floor = function (key) {
    var node = this._root, best = null;
    while (node) {
      var c = this._cmp(key, node.key);
      if (c === 0) return { key: node.key, value: node.value };
      if (c < 0) node = node.left;
      else { best = node; node = node.right; }
    }
    return best ? { key: best.key, value: best.value } : undefined;
  };
  BST.prototype.ceil = function (key) {
    var node = this._root, best = null;
    while (node) {
      var c = this._cmp(key, node.key);
      if (c === 0) return { key: node.key, value: node.value };
      if (c > 0) node = node.right;
      else { best = node; node = node.left; }
    }
    return best ? { key: best.key, value: best.value } : undefined;
  };
  BST.prototype.clear = function () {
    this._root = null; this._size = 0; return this;
  };
  BST.prototype.keys = function () {
    return this.inOrder().map(function (e) { return e.key; });
  };
  BST.prototype[Symbol.iterator] = function () {
    return this.inOrder()[Symbol.iterator]();
  };

  /* ---- AVLTree：插入/刪除後以旋轉維持 |balance| ≤ 1 ---- */

  function AVLTree(cmp) {
    this._cmp = isFn(cmp) ? cmp : defaultCmp;
    this._root = null;
    this._size = 0;
  }
  Object.defineProperty(AVLTree.prototype, 'size', {
    get: function () { return this._size; }
  });
  function avlH(n) { return n ? n.height : 0; }
  function avlUpdate(n) {
    n.height = 1 + Math.max(avlH(n.left), avlH(n.right));
  }
  function avlBalance(n) { return n ? avlH(n.left) - avlH(n.right) : 0; }
  function rotateRight(y) {
    var x = y.left, t = x.right;
    x.right = y; y.left = t;
    avlUpdate(y); avlUpdate(x);
    return x;
  }
  function rotateLeft(x) {
    var y = x.right, t = y.left;
    y.left = x; x.right = t;
    avlUpdate(x); avlUpdate(y);
    return y;
  }
  function avlRebalance(node) {
    avlUpdate(node);
    var bf = avlBalance(node);
    if (bf > 1) {
      if (avlBalance(node.left) < 0) node.left = rotateLeft(node.left);
      return rotateRight(node);
    }
    if (bf < -1) {
      if (avlBalance(node.right) > 0) node.right = rotateRight(node.right);
      return rotateLeft(node);
    }
    return node;
  }
  AVLTree.prototype.insert = function (key, value) {
    if (value === undefined) value = key;
    var cmp = this._cmp, added = false;
    function rec(node) {
      if (!node) { added = true; return bstNode(key, value); }
      var c = cmp(key, node.key);
      if (c === 0) { node.value = value; return node; }
      if (c < 0) node.left = rec(node.left);
      else node.right = rec(node.right);
      return avlRebalance(node);
    }
    this._root = rec(this._root);
    if (added) this._size++;
    return this;
  };
  AVLTree.prototype.remove = function (key) {
    var cmp = this._cmp, removed = false;
    function minNode(n) { while (n.left) n = n.left; return n; }
    function rec(node, k) {
      if (!node) return null;
      var c = cmp(k, node.key);
      if (c < 0) node.left = rec(node.left, k);
      else if (c > 0) node.right = rec(node.right, k);
      else {
        removed = true;
        if (!node.left || !node.right) {
          return node.left || node.right;
        }
        var succ = minNode(node.right);
        node.key = succ.key;
        node.value = succ.value;
        // 遞迴刪除 successor 時 removed 已為 true，避免重複計數：
        // 內層呼叫會再次把 removed 設 true，無副作用。
        node.right = rec(node.right, succ.key);
      }
      return avlRebalance(node);
    }
    this._root = rec(this._root, key);
    if (removed) this._size--;
    return removed;
  };
  AVLTree.prototype._findNode = BST.prototype._findNode;
  AVLTree.prototype.has = BST.prototype.has;
  AVLTree.prototype.get = BST.prototype.get;
  AVLTree.prototype.min = BST.prototype.min;
  AVLTree.prototype.max = BST.prototype.max;
  AVLTree.prototype.inOrder = BST.prototype.inOrder;
  AVLTree.prototype.preOrder = BST.prototype.preOrder;
  AVLTree.prototype.postOrder = BST.prototype.postOrder;
  AVLTree.prototype.range = BST.prototype.range;
  AVLTree.prototype.floor = BST.prototype.floor;
  AVLTree.prototype.ceil = BST.prototype.ceil;
  AVLTree.prototype.keys = BST.prototype.keys;
  AVLTree.prototype.clear = BST.prototype.clear;
  AVLTree.prototype.height = function () { return avlH(this._root); };
  // 驗證 AVL 不變量：BST 順序 + 高度欄位正確 + 平衡因子 ≤1
  AVLTree.prototype.isBalanced = function () {
    var cmp = this._cmp, ok = true;
    function rec(n, lo, hi) {
      if (!n || !ok) return 0;
      if (lo !== null && cmp(n.key, lo) <= 0) { ok = false; return 0; }
      if (hi !== null && cmp(n.key, hi) >= 0) { ok = false; return 0; }
      var lh = rec(n.left, lo, n.key);
      var rh = rec(n.right, n.key, hi);
      if (Math.abs(lh - rh) > 1) ok = false;
      if (n.height !== 1 + Math.max(lh, rh)) ok = false;
      return 1 + Math.max(lh, rh);
    }
    rec(this._root, null, null);
    return ok;
  };
  AVLTree.prototype[Symbol.iterator] = function () {
    return this.inOrder()[Symbol.iterator]();
  };

  /* ============================================================
   * collections — Trie（前綴樹）：insert/search/prefix 補全
   * ============================================================ */

  function trieNode() {
    return { children: new Map(), end: false, value: undefined, count: 0 };
  }
  function Trie() {
    this._root = trieNode();
    this._size = 0;   // 完整詞彙數
  }
  Object.defineProperty(Trie.prototype, 'size', {
    get: function () { return this._size; }
  });
  Trie.prototype.insert = function (word, value) {
    assert(typeof word === 'string', 'Trie.insert 需要字串');
    var node = this._root;
    node.count++;
    for (var ch of word) {
      if (!node.children.has(ch)) node.children.set(ch, trieNode());
      node = node.children.get(ch);
      node.count++;
    }
    if (!node.end) this._size++;
    node.end = true;
    node.value = value === undefined ? word : value;
    return this;
  };
  Trie.prototype._walk = function (prefix) {
    var node = this._root;
    for (var ch of prefix) {
      node = node.children.get(ch);
      if (!node) return null;
    }
    return node;
  };
  Trie.prototype.has = function (word) {
    var n = this._walk(word);
    return !!n && n.end;
  };
  Trie.prototype.get = function (word) {
    var n = this._walk(word);
    return n && n.end ? n.value : undefined;
  };
  Trie.prototype.hasPrefix = function (prefix) {
    return this._walk(prefix) !== null;
  };
  // 以 prefix 開頭的詞彙數（走過該節點的插入次數，含重複插入）
  Trie.prototype.countWithPrefix = function (prefix) {
    var n = this._walk(prefix);
    return n ? n.count : 0;
  };
  // 補全：回傳以 prefix 開頭的詞（字典序），limit 預設 20
  Trie.prototype.complete = function (prefix, limit) {
    limit = limit === undefined ? 20 : limit;
    var start = this._walk(prefix);
    if (!start) return [];
    var out = [];
    (function dfs(node, acc) {
      if (out.length >= limit) return;
      if (node.end) out.push(acc);
      var keys = Array.from(node.children.keys()).sort();
      for (var i = 0; i < keys.length; i++) {
        if (out.length >= limit) return;
        dfs(node.children.get(keys[i]), acc + keys[i]);
      }
    })(start, prefix);
    return out;
  };
  Trie.prototype.remove = function (word) {
    var path = [this._root];
    var node = this._root;
    for (var ch of word) {
      node = node.children.get(ch);
      if (!node) return false;
      path.push(node);
    }
    if (!node.end) return false;
    node.end = false;
    node.value = undefined;
    this._size--;
    // 由下往上修剪無子節點且非詞尾的節點，並遞減 count
    var chars = Array.from(word);
    for (var i = path.length - 1; i >= 0; i--) {
      path[i].count--;
      if (i > 0 && !path[i].end && path[i].children.size === 0) {
        path[i - 1].children.delete(chars[i - 1]);
      }
    }
    return true;
  };
  Trie.prototype.words = function () { return this.complete('', Infinity); };
  Trie.prototype.clear = function () {
    this._root = trieNode(); this._size = 0; return this;
  };

  /* ============================================================
   * collections — UnionFind（併查集，路徑壓縮 + 依大小合併）
   * ============================================================ */

  function UnionFind() {
    this._parent = new Map();
    this._sizeMap = new Map();
    this._components = 0;
  }
  Object.defineProperty(UnionFind.prototype, 'components', {
    get: function () { return this._components; }
  });
  UnionFind.prototype.add = function (x) {
    if (!this._parent.has(x)) {
      this._parent.set(x, x);
      this._sizeMap.set(x, 1);
      this._components++;
    }
    return this;
  };
  UnionFind.prototype.find = function (x) {
    this.add(x);
    var root = x;
    while (this._parent.get(root) !== root) root = this._parent.get(root);
    var cur = x;
    while (this._parent.get(cur) !== root) {
      var nxt = this._parent.get(cur);
      this._parent.set(cur, root);
      cur = nxt;
    }
    return root;
  };
  UnionFind.prototype.union = function (a, b) {
    var ra = this.find(a), rb = this.find(b);
    if (ra === rb) return false;
    var sa = this._sizeMap.get(ra), sb = this._sizeMap.get(rb);
    if (sa < sb) { var t = ra; ra = rb; rb = t; var ts = sa; sa = sb; sb = ts; }
    this._parent.set(rb, ra);
    this._sizeMap.set(ra, sa + sb);
    this._components--;
    return true;
  };
  UnionFind.prototype.connected = function (a, b) {
    return this.find(a) === this.find(b);
  };
  UnionFind.prototype.componentSize = function (x) {
    return this._sizeMap.get(this.find(x));
  };
  UnionFind.prototype.groups = function () {
    var out = new Map();
    var self = this;
    this._parent.forEach(function (_, x) {
      var r = self.find(x);
      if (!out.has(r)) out.set(r, []);
      out.get(r).push(x);
    });
    return out;
  };

  /* ============================================================
   * collections — Graph（有向/無向加權圖）
   * BFS / DFS / Dijkstra / A* / Bellman-Ford / 拓撲 / Kruskal /
   * 連通分量 / 環偵測。節點 id 可為字串/數字。
   * ============================================================ */

  function Graph(opts) {
    opts = opts || {};
    this.directed = !!opts.directed;
    this._adj = new Map();
    this._edgeCount = 0;
  }
  Object.defineProperty(Graph.prototype, 'nodeCount', {
    get: function () { return this._adj.size; }
  });
  Object.defineProperty(Graph.prototype, 'edgeCount', {
    get: function () { return this._edgeCount; }
  });
  Graph.prototype.addNode = function (id) {
    if (!this._adj.has(id)) this._adj.set(id, new Map());
    return this;
  };
  Graph.prototype.hasNode = function (id) { return this._adj.has(id); };
  Graph.prototype.nodes = function () { return Array.from(this._adj.keys()); };
  Graph.prototype.addEdge = function (from, to, weight) {
    if (weight === undefined) weight = 1;
    this.addNode(from); this.addNode(to);
    var isNew = !this._adj.get(from).has(to);
    this._adj.get(from).set(to, weight);
    if (!this.directed && from !== to) this._adj.get(to).set(from, weight);
    if (isNew) this._edgeCount++;
    return this;
  };
  Graph.prototype.removeEdge = function (from, to) {
    if (!this._adj.has(from) || !this._adj.get(from).has(to)) return false;
    this._adj.get(from).delete(to);
    if (!this.directed && this._adj.has(to)) this._adj.get(to).delete(from);
    this._edgeCount--;
    return true;
  };
  Graph.prototype.removeNode = function (id) {
    if (!this._adj.has(id)) return false;
    var self = this;
    // 先數與 id 相連的邊（無向邊只算一次：只數鄰接表 id 本身那份，
    // 再刪其他節點指向 id 的紀錄；有向則入邊+出邊都要扣）
    var outEdges = this._adj.get(id).size;
    var inEdges = 0;
    this._adj.forEach(function (edges, from) {
      if (from !== id && edges.has(id)) {
        inEdges++;
        edges.delete(id);
      }
    });
    if (this.directed) this._edgeCount -= (outEdges + inEdges);
    else this._edgeCount -= outEdges;
    void self;
    this._adj.delete(id);
    return true;
  };
  Graph.prototype.hasEdge = function (from, to) {
    return this._adj.has(from) && this._adj.get(from).has(to);
  };
  Graph.prototype.weight = function (from, to) {
    return this.hasEdge(from, to) ? this._adj.get(from).get(to) : undefined;
  };
  Graph.prototype.neighbors = function (id) {
    if (!this._adj.has(id)) return [];
    var out = [];
    this._adj.get(id).forEach(function (w, to) { out.push({ to: to, weight: w }); });
    return out;
  };
  Graph.prototype.degree = function (id) {
    return this._adj.has(id) ? this._adj.get(id).size : 0;
  };
  Graph.prototype.edges = function () {
    var out = [], seen = new Set(), self = this;
    this._adj.forEach(function (edges, from) {
      edges.forEach(function (w, to) {
        if (!self.directed && from !== to) {
          var key = JSON.stringify([from, to]);
          var rev = JSON.stringify([to, from]);
          if (seen.has(rev)) return;
          seen.add(key);
        }
        out.push({ from: from, to: to, weight: w });
      });
    });
    return out;
  };
  Graph.prototype.bfs = function (start, visit) {
    var order = [];
    if (!this._adj.has(start)) return order;
    var seen = new Set([start]);
    var queue = new Deque();
    queue.pushBack({ id: start, depth: 0 });
    while (!queue.isEmpty) {
      var cur = queue.popFront();
      order.push(cur.id);
      if (visit && visit(cur.id, cur.depth) === false) break;
      var adj = this._adj.get(cur.id);
      adj.forEach(function (_, to) {
        if (!seen.has(to)) {
          seen.add(to);
          queue.pushBack({ id: to, depth: cur.depth + 1 });
        }
      });
    }
    return order;
  };
  Graph.prototype.dfs = function (start, visit) {
    var order = [];
    if (!this._adj.has(start)) return order;
    var seen = new Set();
    var stack = [{ id: start, depth: 0 }];
    while (stack.length) {
      var cur = stack.pop();
      if (seen.has(cur.id)) continue;
      seen.add(cur.id);
      order.push(cur.id);
      if (visit && visit(cur.id, cur.depth) === false) break;
      var nbrs = this.neighbors(cur.id);
      for (var i = nbrs.length - 1; i >= 0; i--) {
        if (!seen.has(nbrs[i].to)) {
          stack.push({ id: nbrs[i].to, depth: cur.depth + 1 });
        }
      }
    }
    return order;
  };
  Graph.prototype.shortestPathUnweighted = function (start, goal) {
    if (!this._adj.has(start) || !this._adj.has(goal)) return null;
    var prev = new Map([[start, null]]);
    var queue = new Deque();
    queue.pushBack(start);
    while (!queue.isEmpty) {
      var cur = queue.popFront();
      if (cur === goal) break;
      this._adj.get(cur).forEach(function (_, to) {
        if (!prev.has(to)) { prev.set(to, cur); queue.pushBack(to); }
      });
    }
    if (!prev.has(goal)) return null;
    var path = [];
    for (var n = goal; n !== null; n = prev.get(n)) path.push(n);
    return path.reverse();
  };
  Graph.prototype.dijkstra = function (start) {
    var dist = new Map(), prev = new Map();
    this._adj.forEach(function (_, id) { dist.set(id, Infinity); });
    if (!this._adj.has(start)) return { dist: dist, prev: prev };
    dist.set(start, 0);
    var pq = new PriorityQueue();
    pq.enqueue(start, 0);
    var settled = new Set();
    while (!pq.isEmpty) {
      var u = pq.dequeue();
      if (settled.has(u)) continue;
      settled.add(u);
      var du = dist.get(u);
      this._adj.get(u).forEach(function (w, v) {
        if (w < 0) throw new Error('Dijkstra 不支援負權重邊，請改用 bellmanFord');
        var nd = du + w;
        if (nd < dist.get(v)) {
          dist.set(v, nd);
          prev.set(v, u);
          pq.enqueue(v, nd);
        }
      });
    }
    return { dist: dist, prev: prev };
  };
  Graph.prototype.shortestPath = function (start, goal) {
    var r = this.dijkstra(start);
    if (!r.dist.has(goal) || r.dist.get(goal) === Infinity) return null;
    var path = [goal], cur = goal;
    while (cur !== start) {
      cur = r.prev.get(cur);
      if (cur === undefined) return null;
      path.push(cur);
    }
    return { path: path.reverse(), cost: r.dist.get(goal) };
  };
  // A*：heuristic(id, goal) 須為可採納估計；省略時退化為 Dijkstra
  Graph.prototype.aStar = function (start, goal, heuristic) {
    var h = isFn(heuristic) ? heuristic : function () { return 0; };
    if (!this._adj.has(start) || !this._adj.has(goal)) return null;
    var gScore = new Map([[start, 0]]);
    var prev = new Map();
    var closed = new Set();
    var pq = new PriorityQueue();
    pq.enqueue(start, h(start, goal));
    while (!pq.isEmpty) {
      var u = pq.dequeue();
      if (u === goal) {
        var path = [goal], cur = goal;
        while (cur !== start) { cur = prev.get(cur); path.push(cur); }
        return { path: path.reverse(), cost: gScore.get(goal) };
      }
      if (closed.has(u)) continue;
      closed.add(u);
      var gu = gScore.get(u);
      this._adj.get(u).forEach(function (w, v) {
        var ng = gu + w;
        if (ng < (gScore.has(v) ? gScore.get(v) : Infinity)) {
          gScore.set(v, ng);
          prev.set(v, u);
          pq.enqueue(v, ng + h(v, goal));
        }
      });
    }
    return null;
  };
  Graph.prototype.bellmanFord = function (start) {
    var dist = new Map(), prev = new Map();
    this._adj.forEach(function (_, id) { dist.set(id, Infinity); });
    if (!this._adj.has(start)) {
      return { dist: dist, prev: prev, negativeCycle: false };
    }
    dist.set(start, 0);
    var edges = [];
    this._adj.forEach(function (es, from) {
      es.forEach(function (w, to) {
        edges.push({ from: from, to: to, weight: w });
      });
    });
    var n = this._adj.size;
    for (var i = 0; i < n - 1; i++) {
      var changed = false;
      for (var j = 0; j < edges.length; j++) {
        var e = edges[j];
        if (dist.get(e.from) !== Infinity &&
            dist.get(e.from) + e.weight < dist.get(e.to)) {
          dist.set(e.to, dist.get(e.from) + e.weight);
          prev.set(e.to, e.from);
          changed = true;
        }
      }
      if (!changed) break;
    }
    for (var k = 0; k < edges.length; k++) {
      var e2 = edges[k];
      if (dist.get(e2.from) !== Infinity &&
          dist.get(e2.from) + e2.weight < dist.get(e2.to)) {
        return { dist: dist, prev: prev, negativeCycle: true };
      }
    }
    return { dist: dist, prev: prev, negativeCycle: false };
  };
  // 拓撲排序（Kahn）；有環回傳 null
  Graph.prototype.topologicalSort = function () {
    var indeg = new Map();
    this._adj.forEach(function (_, id) { indeg.set(id, 0); });
    this._adj.forEach(function (edges) {
      edges.forEach(function (_, to) { indeg.set(to, indeg.get(to) + 1); });
    });
    var queue = new Deque();
    indeg.forEach(function (d, id) { if (d === 0) queue.pushBack(id); });
    var out = [];
    while (!queue.isEmpty) {
      var u = queue.popFront();
      out.push(u);
      this._adj.get(u).forEach(function (_, to) {
        indeg.set(to, indeg.get(to) - 1);
        if (indeg.get(to) === 0) queue.pushBack(to);
      });
    }
    return out.length === this._adj.size ? out : null;
  };
  Graph.prototype.hasCycle = function () {
    if (this.directed) return this.topologicalSort() === null;
    var seen = new Set(), self = this, found = false;
    function dfs(u, parent) {
      seen.add(u);
      self._adj.get(u).forEach(function (_, v) {
        if (found || v === parent) return;
        if (seen.has(v)) { found = true; return; }
        dfs(v, u);
      });
    }
    this._adj.forEach(function (_, id) {
      if (!seen.has(id) && !found) dfs(id, null);
    });
    return found;
  };
  Graph.prototype.kruskal = function () {
    assert(!this.directed, 'Kruskal 僅適用於無向圖');
    var sorted = this.edges().sort(function (a, b) { return a.weight - b.weight; });
    var uf = new UnionFind();
    this.nodes().forEach(function (id) { uf.add(id); });
    var chosen = [], total = 0;
    for (var i = 0; i < sorted.length; i++) {
      var e = sorted[i];
      if (uf.union(e.from, e.to)) {
        chosen.push(e);
        total += e.weight;
        if (chosen.length === this._adj.size - 1) break;
      }
    }
    return {
      edges: chosen,
      totalWeight: total,
      connected: this._adj.size <= 1 || chosen.length === this._adj.size - 1
    };
  };
  // 連通分量（有向圖為弱連通）
  Graph.prototype.connectedComponents = function () {
    var uf = new UnionFind();
    this.nodes().forEach(function (id) { uf.add(id); });
    this._adj.forEach(function (edges, from) {
      edges.forEach(function (_, to) { uf.union(from, to); });
    });
    return Array.from(uf.groups().values());
  };
  Graph.prototype.clone = function () {
    var g = new Graph({ directed: this.directed });
    this.nodes().forEach(function (id) { g.addNode(id); });
    var self = this;
    this._adj.forEach(function (edges, from) {
      edges.forEach(function (w, to) {
        if (self.directed || String(from) <= String(to)) g.addEdge(from, to, w);
      });
    });
    return g;
  };
  Graph.fromEdges = function (edges, opts) {
    var g = new Graph(opts);
    edges.forEach(function (e) { g.addEdge(e[0], e[1], e[2]); });
    return g;
  };

  /* ============================================================
   * collections — LRUCache（Map 插入序，get/put O(1)，可選 TTL）
   * ============================================================ */

  function LRUCache(capacity, opts) {
    opts = opts || {};
    assert(capacity >= 1, 'LRUCache capacity 至少為 1');
    this.capacity = capacity;
    this._ttl = opts.ttl || 0;
    this._onEvict = isFn(opts.onEvict) ? opts.onEvict : null;
    this._map = new Map();
    this._hits = 0;
    this._misses = 0;
  }
  Object.defineProperty(LRUCache.prototype, 'size', {
    get: function () { return this._map.size; }
  });
  LRUCache.prototype._expired = function (entry) {
    return entry.expires > 0 && nowMs() >= entry.expires;
  };
  LRUCache.prototype.get = function (key) {
    var entry = this._map.get(key);
    if (!entry) { this._misses++; return undefined; }
    if (this._expired(entry)) {
      this._map.delete(key);
      this._misses++;
      return undefined;
    }
    this._map.delete(key);
    this._map.set(key, entry);
    this._hits++;
    return entry.value;
  };
  LRUCache.prototype.peek = function (key) {
    var entry = this._map.get(key);
    if (!entry || this._expired(entry)) return undefined;
    return entry.value;
  };
  LRUCache.prototype.has = function (key) {
    var entry = this._map.get(key);
    return !!entry && !this._expired(entry);
  };
  LRUCache.prototype.put = function (key, value) {
    if (this._map.has(key)) this._map.delete(key);
    this._map.set(key, {
      value: value,
      expires: this._ttl ? nowMs() + this._ttl : 0
    });
    while (this._map.size > this.capacity) {
      var oldest = this._map.keys().next().value;
      var evicted = this._map.get(oldest);
      this._map.delete(oldest);
      if (this._onEvict) this._onEvict(oldest, evicted.value);
    }
    return this;
  };
  LRUCache.prototype.delete = function (key) { return this._map.delete(key); };
  LRUCache.prototype.clear = function () {
    this._map.clear(); this._hits = 0; this._misses = 0; return this;
  };
  LRUCache.prototype.keys = function () { return Array.from(this._map.keys()); };
  LRUCache.prototype.stats = function () {
    var total = this._hits + this._misses;
    return {
      hits: this._hits, misses: this._misses,
      hitRate: total ? this._hits / total : 0,
      size: this._map.size, capacity: this.capacity
    };
  };
  LRUCache.prototype.prune = function () {
    var removed = 0, self = this;
    Array.from(this._map.keys()).forEach(function (k) {
      if (self._expired(self._map.get(k))) { self._map.delete(k); removed++; }
    });
    return removed;
  };

  /* ============================================================
   * collections — RingBuffer（固定容量，滿了覆寫最舊）
   * ============================================================ */

  function RingBuffer(capacity) {
    assert(capacity >= 1, 'RingBuffer capacity 至少為 1');
    this.capacity = capacity;
    this._buf = new Array(capacity);
    this._head = 0;
    this._size = 0;
    this._dropped = 0;
  }
  Object.defineProperty(RingBuffer.prototype, 'size', {
    get: function () { return this._size; }
  });
  Object.defineProperty(RingBuffer.prototype, 'isFull', {
    get: function () { return this._size === this.capacity; }
  });
  Object.defineProperty(RingBuffer.prototype, 'dropped', {
    get: function () { return this._dropped; }
  });
  RingBuffer.prototype.push = function (v) {
    if (this._size === this.capacity) {
      this._buf[this._head] = v;
      this._head = (this._head + 1) % this.capacity;
      this._dropped++;
    } else {
      this._buf[(this._head + this._size) % this.capacity] = v;
      this._size++;
    }
    return this;
  };
  RingBuffer.prototype.get = function (i) {
    if (i < 0) i += this._size;
    if (i < 0 || i >= this._size) return undefined;
    return this._buf[(this._head + i) % this.capacity];
  };
  RingBuffer.prototype.latest = function () { return this.get(-1); };
  RingBuffer.prototype.oldest = function () { return this.get(0); };
  RingBuffer.prototype.toArray = function () {
    var out = new Array(this._size);
    for (var i = 0; i < this._size; i++) out[i] = this.get(i);
    return out;
  };
  RingBuffer.prototype.clear = function () {
    this._buf = new Array(this.capacity);
    this._head = 0; this._size = 0; this._dropped = 0;
    return this;
  };
  RingBuffer.prototype[Symbol.iterator] = function () {
    return this.toArray()[Symbol.iterator]();
  };

  /* ============================================================
   * collections — BitSet（Uint32Array 底層）
   * ============================================================ */

  function BitSet(bits) {
    this._n = Math.max(32, bits | 0 || 64);
    this._words = new Uint32Array(Math.ceil(this._n / 32));
  }
  Object.defineProperty(BitSet.prototype, 'capacity', {
    get: function () { return this._n; }
  });
  BitSet.prototype._ensure = function (i) {
    if (i < this._n) return;
    var newN = this._n;
    while (newN <= i) newN *= 2;
    var words = new Uint32Array(Math.ceil(newN / 32));
    words.set(this._words);
    this._words = words;
    this._n = newN;
  };
  BitSet.prototype.set = function (i, value) {
    assert(i >= 0, 'BitSet 索引不可為負');
    this._ensure(i);
    if (value === false) this._words[i >> 5] &= ~(1 << (i & 31));
    else this._words[i >> 5] |= (1 << (i & 31));
    return this;
  };
  BitSet.prototype.clearBit = function (i) { return this.set(i, false); };
  BitSet.prototype.get = function (i) {
    if (i < 0 || i >= this._n) return false;
    return (this._words[i >> 5] & (1 << (i & 31))) !== 0;
  };
  BitSet.prototype.toggle = function (i) {
    this._ensure(i);
    this._words[i >> 5] ^= (1 << (i & 31));
    return this;
  };
  BitSet.prototype.count = function () {
    var c = 0;
    for (var i = 0; i < this._words.length; i++) {
      var w = this._words[i];
      while (w) { w &= w - 1; c++; }
    }
    return c;
  };
  BitSet.prototype._combine = function (other, op) {
    var out = new BitSet(Math.max(this._n, other._n));
    for (var i = 0; i < out._words.length; i++) {
      out._words[i] = op(this._words[i] || 0, other._words[i] || 0);
    }
    return out;
  };
  BitSet.prototype.and = function (o) {
    return this._combine(o, function (a, b) { return a & b; });
  };
  BitSet.prototype.or = function (o) {
    return this._combine(o, function (a, b) { return a | b; });
  };
  BitSet.prototype.xor = function (o) {
    return this._combine(o, function (a, b) { return a ^ b; });
  };
  BitSet.prototype.andNot = function (o) {
    return this._combine(o, function (a, b) { return a & ~b; });
  };
  BitSet.prototype.equals = function (o) {
    var n = Math.max(this._words.length, o._words.length);
    for (var i = 0; i < n; i++) {
      if ((this._words[i] || 0) !== (o._words[i] || 0)) return false;
    }
    return true;
  };
  BitSet.prototype.toArray = function () {
    var out = [];
    for (var i = 0; i < this._n; i++) if (this.get(i)) out.push(i);
    return out;
  };
  BitSet.prototype.clear = function () { this._words.fill(0); return this; };
  BitSet.fromArray = function (arr) {
    var bs = new BitSet(arr.length ? Math.max.apply(null, arr) + 1 : 32);
    arr.forEach(function (i) { bs.set(i); });
    return bs;
  };

  /* ============================================================
   * collections — SortedList（二分搜尋插入，永遠有序）
   * ============================================================ */

  function SortedList(cmp) {
    this._cmp = isFn(cmp) ? cmp : defaultCmp;
    this._a = [];
  }
  Object.defineProperty(SortedList.prototype, 'size', {
    get: function () { return this._a.length; }
  });
  SortedList.prototype._lowerBound = function (v) {
    var lo = 0, hi = this._a.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (this._cmp(this._a[mid], v) < 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  SortedList.prototype._upperBound = function (v) {
    var lo = 0, hi = this._a.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (this._cmp(this._a[mid], v) <= 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  SortedList.prototype.add = function (v) {
    this._a.splice(this._upperBound(v), 0, v);
    return this;
  };
  SortedList.prototype.addAll = function (arr) {
    var self = this;
    arr.forEach(function (v) { self.add(v); });
    return this;
  };
  SortedList.prototype.indexOf = function (v) {
    var i = this._lowerBound(v);
    return i < this._a.length && this._cmp(this._a[i], v) === 0 ? i : -1;
  };
  SortedList.prototype.has = function (v) { return this.indexOf(v) >= 0; };
  SortedList.prototype.remove = function (v) {
    var i = this.indexOf(v);
    if (i < 0) return false;
    this._a.splice(i, 1);
    return true;
  };
  SortedList.prototype.removeAt = function (i) {
    if (i < 0 || i >= this._a.length) return undefined;
    return this._a.splice(i, 1)[0];
  };
  SortedList.prototype.get = function (i) {
    if (i < 0) i += this._a.length;
    return this._a[i];
  };
  SortedList.prototype.countOf = function (v) {
    return this._upperBound(v) - this._lowerBound(v);
  };
  SortedList.prototype.range = function (lo, hi) {
    return this._a.slice(this._lowerBound(lo), this._upperBound(hi));
  };
  SortedList.prototype.toArray = function () { return this._a.slice(); };
  SortedList.prototype.clear = function () { this._a = []; return this; };
  SortedList.prototype[Symbol.iterator] = function () {
    return this._a.slice()[Symbol.iterator]();
  };

  /* ============================================================
   * functional — pipe / compose / curry / memoize / debounce …
   * ============================================================ */

  function pipe() {
    var fns = Array.prototype.slice.call(arguments);
    return function (x) {
      var v = x;
      for (var i = 0; i < fns.length; i++) v = fns[i](v);
      return v;
    };
  }
  function compose() {
    var fns = Array.prototype.slice.call(arguments);
    return function (x) {
      var v = x;
      for (var i = fns.length - 1; i >= 0; i--) v = fns[i](v);
      return v;
    };
  }
  // curry：依 fn.length（或指定 arity）收集參數，集滿才呼叫
  function curry(fn, arity) {
    var need = arity === undefined ? fn.length : arity;
    function curried() {
      var args = Array.prototype.slice.call(arguments);
      if (args.length >= need) return fn.apply(this, args);
      var self = this;
      return function () {
        return curried.apply(self,
          args.concat(Array.prototype.slice.call(arguments)));
      };
    }
    return curried;
  }
  function partial(fn) {
    var preset = Array.prototype.slice.call(arguments, 1);
    return function () {
      return fn.apply(this,
        preset.concat(Array.prototype.slice.call(arguments)));
    };
  }
  // memoize：key 預設 JSON.stringify(args)；可自訂 keyFn；maxSize 用 LRU 淘汰
  function memoize(fn, opts) {
    opts = opts || {};
    var cache = new LRUCache(opts.maxSize || 1024);
    var keyFn = isFn(opts.keyFn) ? opts.keyFn
      : function () { return JSON.stringify(Array.prototype.slice.call(arguments)); };
    function wrapped() {
      var key = keyFn.apply(null, arguments);
      if (cache.has(key)) return cache.get(key);
      var result = fn.apply(this, arguments);
      cache.put(key, result);
      return result;
    }
    wrapped.cache = cache;
    wrapped.clearCache = function () { cache.clear(); };
    return wrapped;
  }
  // debounce：trailing 預設；leading=true 時首次立即執行
  function debounce(fn, wait, opts) {
    opts = opts || {};
    var timer = null, lastArgs = null, lastThis = null, lastResult;
    function debounced() {
      lastArgs = arguments;
      lastThis = this;
      var callNow = opts.leading && timer === null;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(function () {
        timer = null;
        if (!opts.leading) {
          lastResult = fn.apply(lastThis, lastArgs);
        }
        lastArgs = null; lastThis = null;
      }, wait);
      if (callNow) lastResult = fn.apply(this, arguments);
      return lastResult;
    }
    debounced.cancel = function () {
      if (timer !== null) clearTimeout(timer);
      timer = null; lastArgs = null; lastThis = null;
    };
    debounced.flush = function () {
      if (timer !== null && lastArgs && !opts.leading) {
        clearTimeout(timer);
        timer = null;
        lastResult = fn.apply(lastThis, lastArgs);
        lastArgs = null; lastThis = null;
      }
      return lastResult;
    };
    debounced.pending = function () { return timer !== null; };
    return debounced;
  }
  // throttle：間隔內最多執行一次；trailing=true 補執行最後一次呼叫
  function throttle(fn, wait, opts) {
    opts = opts || {};
    var lastRun = 0, timer = null, pendingArgs = null, pendingThis = null;
    var lastResult;
    function throttled() {
      var now = nowMs();
      var remaining = wait - (now - lastRun);
      if (remaining <= 0) {
        if (timer !== null) { clearTimeout(timer); timer = null; }
        lastRun = now;
        lastResult = fn.apply(this, arguments);
      } else if (opts.trailing !== false) {
        pendingArgs = arguments;
        pendingThis = this;
        if (timer === null) {
          timer = setTimeout(function () {
            timer = null;
            lastRun = nowMs();
            lastResult = fn.apply(pendingThis, pendingArgs);
            pendingArgs = null; pendingThis = null;
          }, remaining);
        }
      }
      return lastResult;
    }
    throttled.cancel = function () {
      if (timer !== null) clearTimeout(timer);
      timer = null; pendingArgs = null; pendingThis = null; lastRun = 0;
    };
    return throttled;
  }
  function once(fn) {
    var called = false, result;
    return function () {
      if (!called) { called = true; result = fn.apply(this, arguments); }
      return result;
    };
  }
  function identity(x) { return x; }
  function constant(x) { return function () { return x; }; }
  function flip(fn) {
    return function (a, b) {
      var rest = Array.prototype.slice.call(arguments, 2);
      return fn.apply(this, [b, a].concat(rest));
    };
  }
  // retry（async）：fn 失敗後以指數退避重試；sleep 可注入以便測試
  function retry(fn, opts) {
    opts = opts || {};
    var attempts = opts.attempts || 3;
    var baseDelay = opts.delay === undefined ? 100 : opts.delay;
    var factor = opts.factor || 2;
    var sleepFn = isFn(opts.sleep) ? opts.sleep : delay;
    var tryOnce = function (n) {
      return Promise.resolve().then(fn).catch(function (err) {
        if (n >= attempts) throw err;
        if (isFn(opts.onRetry)) opts.onRetry(err, n);
        return sleepFn(baseDelay * Math.pow(factor, n - 1))
          .then(function () { return tryOnce(n + 1); });
      });
    };
    return tryOnce(1);
  }
  function groupBy(arr, keyFn) {
    var out = {};
    arr.forEach(function (item, i) {
      var k = String(keyFn(item, i));
      if (!out[k]) out[k] = [];
      out[k].push(item);
    });
    return out;
  }
  function chunk(arr, size) {
    assert(size >= 1, 'chunk size 至少為 1');
    var out = [];
    for (var i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
  }
  function zip() {
    var arrays = Array.prototype.slice.call(arguments);
    if (!arrays.length) return [];
    var len = Math.min.apply(null, arrays.map(function (a) { return a.length; }));
    var out = [];
    for (var i = 0; i < len; i++) {
      out.push(arrays.map(function (a) { return a[i]; }));
    }
    return out;
  }
  function unique(arr, keyFn) {
    var seen = new Set(), out = [];
    arr.forEach(function (item) {
      var k = keyFn ? keyFn(item) : item;
      if (!seen.has(k)) { seen.add(k); out.push(item); }
    });
    return out;
  }
  function range(start, end, step) {
    if (end === undefined) { end = start; start = 0; }
    step = step === undefined ? (start <= end ? 1 : -1) : step;
    assert(step !== 0, 'range step 不可為 0');
    var out = [];
    if (step > 0) for (var i = start; i < end; i += step) out.push(i);
    else for (var j = start; j > end; j += step) out.push(j);
    return out;
  }

  /* ============================================================
   * functional — Seq：lazy 序列（generator 驅動）
   * map/filter/take/drop/flatMap 皆不立即求值；toArray/reduce/
   * first/count/forEach 為 terminal 操作。來源可為陣列、iterable、
   * generator function、或 Seq.range / Seq.iterate / Seq.repeat。
   * 注意：以一次性 iterator 為來源的 Seq 只能消費一次。
   * ============================================================ */

  function Seq(source) {
    // source: function() -> iterator
    this._make = source;
  }
  Seq.from = function (iterable) {
    assert(iterable && (typeof iterable[Symbol.iterator] === 'function' ||
      typeof iterable.next === 'function'),
      'Seq.from 需要 iterable 或 iterator');
    return new Seq(function () {
      return typeof iterable.next === 'function'
        ? iterable
        : iterable[Symbol.iterator]();
    });
  };
  Seq.of = function () {
    return Seq.from(Array.prototype.slice.call(arguments));
  };
  Seq.range = function (start, end, step) {
    if (end === undefined) { end = start; start = 0; }
    step = step === undefined ? 1 : step;
    return new Seq(function* () {
      if (step > 0) for (var i = start; i < end; i += step) yield i;
      else if (step < 0) for (var j = start; j > end; j += step) yield j;
    });
  };
  // 無限序列：x, fn(x), fn(fn(x)), …
  Seq.iterate = function (seed, fn) {
    return new Seq(function* () {
      var v = seed;
      for (;;) { yield v; v = fn(v); }
    });
  };
  Seq.repeat = function (value, times) {
    return new Seq(function* () {
      if (times === undefined) { for (;;) yield value; }
      else for (var i = 0; i < times; i++) yield value;
    });
  };
  Seq.prototype[Symbol.iterator] = function () { return this._make(); };
  Seq.prototype.map = function (fn) {
    var self = this;
    return new Seq(function* () {
      var i = 0;
      for (var v of self) yield fn(v, i++);
    });
  };
  Seq.prototype.filter = function (pred) {
    var self = this;
    return new Seq(function* () {
      var i = 0;
      for (var v of self) if (pred(v, i++)) yield v;
    });
  };
  Seq.prototype.take = function (n) {
    var self = this;
    return new Seq(function* () {
      if (n <= 0) return;
      var i = 0;
      for (var v of self) {
        yield v;
        if (++i >= n) return;
      }
    });
  };
  Seq.prototype.drop = function (n) {
    var self = this;
    return new Seq(function* () {
      var i = 0;
      for (var v of self) {
        if (i++ < n) continue;
        yield v;
      }
    });
  };
  Seq.prototype.takeWhile = function (pred) {
    var self = this;
    return new Seq(function* () {
      for (var v of self) {
        if (!pred(v)) return;
        yield v;
      }
    });
  };
  Seq.prototype.flatMap = function (fn) {
    var self = this;
    return new Seq(function* () {
      var i = 0;
      for (var v of self) {
        var inner = fn(v, i++);
        for (var w of inner) yield w;
      }
    });
  };
  Seq.prototype.zip = function (other) {
    var self = this;
    return new Seq(function* () {
      var itA = self[Symbol.iterator]();
      var itB = other[Symbol.iterator]();
      for (;;) {
        var a = itA.next(), b = itB.next();
        if (a.done || b.done) return;
        yield [a.value, b.value];
      }
    });
  };
  Seq.prototype.enumerate = function (start) {
    var base = start || 0;
    return this.map(function (v, i) { return [base + i, v]; });
  };
  Seq.prototype.toArray = function () { return Array.from(this); };
  Seq.prototype.reduce = function (fn, init) {
    var acc = init, started = arguments.length >= 2, i = 0;
    for (var v of this) {
      if (!started) { acc = v; started = true; i++; continue; }
      acc = fn(acc, v, i++);
    }
    assert(started, 'Seq.reduce：空序列且未提供初始值');
    return acc;
  };
  Seq.prototype.first = function (pred) {
    for (var v of this) {
      if (!pred || pred(v)) return v;
    }
    return undefined;
  };
  Seq.prototype.count = function (pred) {
    var n = 0;
    for (var v of this) if (!pred || pred(v)) n++;
    return n;
  };
  Seq.prototype.sum = function () {
    return this.reduce(function (a, b) { return a + b; }, 0);
  };
  Seq.prototype.forEach = function (fn) {
    var i = 0;
    for (var v of this) fn(v, i++);
  };
  Seq.prototype.some = function (pred) {
    for (var v of this) if (pred(v)) return true;
    return false;
  };
  Seq.prototype.every = function (pred) {
    for (var v of this) if (!pred(v)) return false;
    return true;
  };

  /* ============================================================
   * datetime — parse / format / add / diff / 工作日 / 相對時間
   * 全部以本地時間運算（除非輸入帶 Z 或時區偏移）。
   * ============================================================ */

  var WEEKDAYS_ZH = ['日', '一', '二', '三', '四', '五', '六'];
  var WEEKDAYS_ZH_FULL = ['星期日', '星期一', '星期二', '星期三',
    '星期四', '星期五', '星期六'];
  var MONTHS_ZH = ['一月', '二月', '三月', '四月', '五月', '六月',
    '七月', '八月', '九月', '十月', '十一月', '十二月'];

  // parse：接受 Date / timestamp / 'YYYY-MM-DD[ HH:mm[:ss]]' /
  // 'YYYY/MM/DD' / ISO 8601（含 Z 與偏移）。無法解析回傳 null。
  function parseDate(input) {
    if (input instanceof Date) {
      return isNaN(input.getTime()) ? null : new Date(input.getTime());
    }
    if (typeof input === 'number') {
      var d0 = new Date(input);
      return isNaN(d0.getTime()) ? null : d0;
    }
    if (typeof input !== 'string') return null;
    var s = input.trim();
    var m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (m) {
      var d1 = new Date(+m[1], +m[2] - 1, +m[3]);
      return isValidYmd(d1, +m[1], +m[2], +m[3]) ? d1 : null;
    }
    m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/);
    if (m) {
      var d2 = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5],
        +(m[6] || 0), +(m[7] || 0));
      return isValidYmd(d2, +m[1], +m[2], +m[3]) ? d2 : null;
    }
    // 其餘交給 Date.parse（ISO 含時區等）
    var t = Date.parse(s);
    return isNaN(t) ? null : new Date(t);
  }
  function isValidYmd(d, y, mo, da) {
    return d.getFullYear() === y && d.getMonth() === mo - 1 &&
      d.getDate() === da;
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  // format：strftime 風格 %Y %m %d %H %M %S %j %p %A %a %B %b %e %F %T %%
  function formatDate(date, fmt) {
    var d = parseDate(date);
    assert(d, 'formatDate：無法解析的日期 ' + date);
    fmt = fmt || '%Y-%m-%d %H:%M:%S';
    var dayOfYear = Math.floor(
      (Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) -
       Date.UTC(d.getFullYear(), 0, 0)) / 86400000);
    var h12 = d.getHours() % 12 || 12;
    var tokens = {
      Y: String(d.getFullYear()),
      y: pad2(d.getFullYear() % 100),
      m: pad2(d.getMonth() + 1),
      d: pad2(d.getDate()),
      e: String(d.getDate()),
      H: pad2(d.getHours()),
      I: pad2(h12),
      M: pad2(d.getMinutes()),
      S: pad2(d.getSeconds()),
      L: ('00' + d.getMilliseconds()).slice(-3),
      p: d.getHours() < 12 ? '上午' : '下午',
      A: WEEKDAYS_ZH_FULL[d.getDay()],
      a: '週' + WEEKDAYS_ZH[d.getDay()],
      B: MONTHS_ZH[d.getMonth()],
      b: (d.getMonth() + 1) + '月',
      j: ('00' + dayOfYear).slice(-3),
      u: String(d.getDay() === 0 ? 7 : d.getDay()),
      F: d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()),
      T: pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()),
      '%': '%'
    };
    return fmt.replace(/%([YymdeHIMSLpAaBbj uFT%])/g, function (_, k) {
      return tokens[k] !== undefined ? tokens[k] : '%' + k;
    }).replace(/% /g, '% ');
  }
  // add：unit = year/month/week/day/hour/minute/second/ms；回傳新 Date
  function addDate(date, amount, unit) {
    var d = parseDate(date);
    assert(d, 'addDate：無法解析的日期');
    var out = new Date(d.getTime());
    switch (unit) {
      case 'year': case 'years': out.setFullYear(out.getFullYear() + amount); break;
      case 'month': case 'months': {
        // 月末夾取：1/31 + 1 個月 -> 2/28（或 2/29），不溢位到 3 月
        var day = out.getDate();
        out.setDate(1);
        out.setMonth(out.getMonth() + amount);
        var last = daysInMonth(out.getFullYear(), out.getMonth());
        out.setDate(Math.min(day, last));
        break;
      }
      case 'week': case 'weeks': out.setDate(out.getDate() + amount * 7); break;
      case 'day': case 'days': out.setDate(out.getDate() + amount); break;
      case 'hour': case 'hours': out.setHours(out.getHours() + amount); break;
      case 'minute': case 'minutes':
        out.setMinutes(out.getMinutes() + amount); break;
      case 'second': case 'seconds':
        out.setSeconds(out.getSeconds() + amount); break;
      case 'ms': out.setMilliseconds(out.getMilliseconds() + amount); break;
      default: throw new Error('addDate：未知單位 ' + unit);
    }
    return out;
  }
  function daysInMonth(year, monthIndex) {
    return new Date(year, monthIndex + 1, 0).getDate();
  }
  // diff：b - a，以 unit 表示（浮點，不取整；day 以上以實際毫秒換算，
  // month/year 為曆法近似：年差*12+月差+日比例）
  function diffDate(a, b, unit) {
    var da = parseDate(a), db = parseDate(b);
    assert(da && db, 'diffDate：無法解析的日期');
    var ms = db.getTime() - da.getTime();
    switch (unit || 'day') {
      case 'ms': return ms;
      case 'second': case 'seconds': return ms / 1000;
      case 'minute': case 'minutes': return ms / 60000;
      case 'hour': case 'hours': return ms / 3600000;
      case 'day': case 'days': return ms / 86400000;
      case 'week': case 'weeks': return ms / 604800000;
      case 'month': case 'months': {
        var months = (db.getFullYear() - da.getFullYear()) * 12 +
          (db.getMonth() - da.getMonth());
        var anchor = addDate(da, months, 'month');
        var next = addDate(da, months + (ms >= 0 ? 1 : -1), 'month');
        var span = next.getTime() - anchor.getTime();
        return months + (span ? (db.getTime() - anchor.getTime()) / span : 0);
      }
      case 'year': case 'years': return diffDate(da, db, 'month') / 12;
      default: throw new Error('diffDate：未知單位 ' + unit);
    }
  }
  function startOfDay(date) {
    var d = parseDate(date);
    assert(d, 'startOfDay：無法解析的日期');
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }
  function isWeekend(date) {
    var d = parseDate(date);
    var day = d.getDay();
    return day === 0 || day === 6;
  }
  function isBusinessDay(date, holidays) {
    var d = parseDate(date);
    if (isWeekend(d)) return false;
    if (holidays && holidays.length) {
      var key = formatDate(d, '%F');
      return holidays.indexOf(key) < 0;
    }
    return true;
  }
  // addBusinessDays：往前/往後跳 n 個工作日（起點本身不計）
  function addBusinessDays(date, n, holidays) {
    var d = startOfDay(date);
    var step = n >= 0 ? 1 : -1;
    var remaining = Math.abs(n);
    while (remaining > 0) {
      d = addDate(d, step, 'day');
      if (isBusinessDay(d, holidays)) remaining--;
    }
    return d;
  }
  // businessDaysBetween：(a, b] 區間內工作日數；b<a 時為負
  function businessDaysBetween(a, b, holidays) {
    var da = startOfDay(a), db = startOfDay(b);
    if (da.getTime() === db.getTime()) return 0;
    var sign = db > da ? 1 : -1;
    var cur = da, count = 0;
    while (cur.getTime() !== db.getTime()) {
      cur = addDate(cur, sign, 'day');
      if (isBusinessDay(cur, holidays)) count++;
    }
    return sign * count;
  }
  // relativeTime：zh-TW 相對時間（「3 小時前」「明天」「剛剛」）
  function relativeTime(date, now) {
    var d = parseDate(date);
    assert(d, 'relativeTime：無法解析的日期');
    var ref = now === undefined ? new Date() : parseDate(now);
    var diffMs = d.getTime() - ref.getTime();
    var absSec = Math.abs(diffMs) / 1000;
    var future = diffMs > 0;
    function phrase(n, unit) {
      return future ? n + ' ' + unit + '後' : n + ' ' + unit + '前';
    }
    if (absSec < 45) return '剛剛';
    if (absSec < 90) return future ? '1 分鐘後' : '1 分鐘前';
    var minutes = Math.round(absSec / 60);
    if (minutes < 60) return phrase(minutes, '分鐘');
    var hours = Math.round(absSec / 3600);
    // 以曆日差判斷昨天/明天；但相隔不到 6 小時時「N 小時前/後」
    // 比跨午夜的「昨天/明天」更精確，優先顯示小時。
    var dayDiff = Math.round(
      (startOfDay(d).getTime() - startOfDay(ref).getTime()) / 86400000);
    if (absSec >= 6 * 3600) {
      if (dayDiff === -1) return '昨天';
      if (dayDiff === 1) return '明天';
    }
    if (hours < 24) return phrase(hours, '小時');
    if (Math.abs(dayDiff) < 30) return phrase(Math.abs(dayDiff), '天');
    var months = Math.round(Math.abs(dayDiff) / 30.44);
    if (months < 12) return phrase(months, '個月');
    var years = Math.round(Math.abs(dayDiff) / 365.25);
    return phrase(years, '年');
  }
  // calendarMonth：回傳 weeks 陣列（每週 7 格，格子為
  // {date, day, inMonth, isToday, weekday}）；weekStart 0=週日 1=週一
  function calendarMonth(year, month, opts) {
    opts = opts || {};
    var weekStart = opts.weekStart || 0;
    var today = opts.today ? startOfDay(opts.today) : startOfDay(new Date());
    var first = new Date(year, month - 1, 1);
    var offset = (first.getDay() - weekStart + 7) % 7;
    var start = addDate(first, -offset, 'day');
    var weeks = [];
    var cur = start;
    for (var w = 0; w < 6; w++) {
      var week = [];
      for (var i = 0; i < 7; i++) {
        week.push({
          date: new Date(cur.getTime()),
          day: cur.getDate(),
          inMonth: cur.getMonth() === month - 1,
          isToday: cur.getTime() === today.getTime(),
          weekday: cur.getDay()
        });
        cur = addDate(cur, 1, 'day');
      }
      weeks.push(week);
      // 若整週都已進入下個月且不要求固定 6 週，提早結束
      if (!opts.fixedWeeks && cur.getMonth() !== month - 1 &&
          cur.getDate() > 7) break;
      if (!opts.fixedWeeks && w >= 4 &&
          week.every(function (c) { return !c.inMonth; })) {
        weeks.pop();
        break;
      }
    }
    return {
      year: year, month: month,
      title: year + ' 年 ' + month + ' 月',
      weekdays: range(7).map(function (i) {
        return '週' + WEEKDAYS_ZH[(weekStart + i) % 7];
      }),
      weeks: weeks
    };
  }
  function isLeapYear(year) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  }
  function ageOn(birthDate, onDate) {
    var b = parseDate(birthDate);
    var on = onDate === undefined ? new Date() : parseDate(onDate);
    assert(b && on, 'ageOn：無法解析的日期');
    var age = on.getFullYear() - b.getFullYear();
    var m = on.getMonth() - b.getMonth();
    if (m < 0 || (m === 0 && on.getDate() < b.getDate())) age--;
    return age;
  }

  /* ============================================================
   * stats — 描述統計 / 相關 / 線性迴歸 / histogram
   * ============================================================ */

  function toNumbers(arr, name) {
    assert(Array.isArray(arr) && arr.length > 0,
      (name || 'stats') + ' 需要非空數字陣列');
    return arr.map(function (v) {
      var n = Number(v);
      assert(!isNaN(n), (name || 'stats') + ' 含非數字值：' + v);
      return n;
    });
  }
  function sum(arr) {
    return toNumbers(arr, 'sum').reduce(function (a, b) { return a + b; }, 0);
  }
  function mean(arr) {
    var xs = toNumbers(arr, 'mean');
    return xs.reduce(function (a, b) { return a + b; }, 0) / xs.length;
  }
  function sortedCopy(arr) {
    return toNumbers(arr).slice().sort(function (a, b) { return a - b; });
  }
  function median(arr) { return quantile(arr, 0.5); }
  // quantile：線性插值（type 7，與 R/NumPy 預設一致）；q ∈ [0,1]
  function quantile(arr, q) {
    assert(q >= 0 && q <= 1, 'quantile q 必須介於 0 與 1');
    var xs = sortedCopy(arr);
    if (xs.length === 1) return xs[0];
    var pos = q * (xs.length - 1);
    var lo = Math.floor(pos), hi = Math.ceil(pos);
    if (lo === hi) return xs[lo];
    return xs[lo] + (xs[hi] - xs[lo]) * (pos - lo);
  }
  function mode(arr) {
    var xs = toNumbers(arr, 'mode');
    var freq = new Map(), best = xs[0], bestCount = 0;
    xs.forEach(function (x) {
      var c = (freq.get(x) || 0) + 1;
      freq.set(x, c);
      if (c > bestCount) { bestCount = c; best = x; }
    });
    // 回傳所有並列眾數
    var modes = [];
    freq.forEach(function (c, x) { if (c === bestCount) modes.push(x); });
    return modes.sort(function (a, b) { return a - b; });
  }
  // variance：sample=true 為樣本變異數（除以 n-1），預設母體
  function variance(arr, sample) {
    var xs = toNumbers(arr, 'variance');
    if (sample && xs.length < 2) return 0;
    var m = mean(xs);
    var ss = xs.reduce(function (acc, x) {
      return acc + (x - m) * (x - m);
    }, 0);
    return ss / (sample ? xs.length - 1 : xs.length);
  }
  function stdev(arr, sample) { return Math.sqrt(variance(arr, sample)); }
  function minOf(arr) { return Math.min.apply(null, toNumbers(arr, 'min')); }
  function maxOf(arr) { return Math.max.apply(null, toNumbers(arr, 'max')); }
  function describe(arr) {
    var xs = toNumbers(arr, 'describe');
    return {
      count: xs.length,
      sum: sum(xs),
      mean: mean(xs),
      median: median(xs),
      mode: mode(xs),
      min: minOf(xs),
      max: maxOf(xs),
      range: maxOf(xs) - minOf(xs),
      q1: quantile(xs, 0.25),
      q3: quantile(xs, 0.75),
      iqr: quantile(xs, 0.75) - quantile(xs, 0.25),
      variance: variance(xs),
      sampleVariance: variance(xs, true),
      stdev: stdev(xs),
      sampleStdev: stdev(xs, true)
    };
  }
  function covariance(xs, ys, sample) {
    xs = toNumbers(xs, 'covariance'); ys = toNumbers(ys, 'covariance');
    assert(xs.length === ys.length, 'covariance 兩陣列長度須相同');
    var mx = mean(xs), my = mean(ys), acc = 0;
    for (var i = 0; i < xs.length; i++) acc += (xs[i] - mx) * (ys[i] - my);
    return acc / (sample ? xs.length - 1 : xs.length);
  }
  // Pearson 相關係數；任一序列為常數時回傳 0（未定義，避免 NaN 擴散）
  function correlation(xs, ys) {
    var sx = stdev(xs), sy = stdev(ys);
    if (sx === 0 || sy === 0) return 0;
    return clamp(covariance(xs, ys) / (sx * sy), -1, 1);
  }
  // 簡單線性迴歸 y = slope*x + intercept，附 R² 與 predict()
  function linearRegression(xs, ys) {
    xs = toNumbers(xs, 'linearRegression');
    ys = toNumbers(ys, 'linearRegression');
    assert(xs.length === ys.length && xs.length >= 2,
      'linearRegression 需要等長且至少 2 點');
    var mx = mean(xs), my = mean(ys);
    var sxy = 0, sxx = 0, syy = 0;
    for (var i = 0; i < xs.length; i++) {
      sxy += (xs[i] - mx) * (ys[i] - my);
      sxx += (xs[i] - mx) * (xs[i] - mx);
      syy += (ys[i] - my) * (ys[i] - my);
    }
    assert(sxx !== 0, 'linearRegression：x 全為相同值，斜率未定義');
    var slope = sxy / sxx;
    var intercept = my - slope * mx;
    var ssRes = 0;
    for (var j = 0; j < xs.length; j++) {
      var pred = slope * xs[j] + intercept;
      ssRes += (ys[j] - pred) * (ys[j] - pred);
    }
    return {
      slope: slope,
      intercept: intercept,
      r: correlation(xs, ys),
      r2: syy === 0 ? 1 : 1 - ssRes / syy,
      predict: function (x) { return slope * x + intercept; }
    };
  }
  // histogram：bins 為數量或邊界陣列；回傳 [{lo,hi,count}]，最後一格含右端
  function histogram(arr, bins) {
    var xs = toNumbers(arr, 'histogram');
    var edges;
    if (Array.isArray(bins)) {
      edges = bins.slice().sort(function (a, b) { return a - b; });
      assert(edges.length >= 2, 'histogram 邊界至少需要 2 個');
    } else {
      var n = bins || Math.ceil(Math.sqrt(xs.length));
      var lo = minOf(xs), hi = maxOf(xs);
      if (lo === hi) { lo -= 0.5; hi += 0.5; }
      edges = [];
      for (var i = 0; i <= n; i++) edges.push(lo + (hi - lo) * i / n);
    }
    var out = [];
    for (var b = 0; b < edges.length - 1; b++) {
      out.push({ lo: edges[b], hi: edges[b + 1], count: 0 });
    }
    xs.forEach(function (x) {
      if (x < edges[0] || x > edges[edges.length - 1]) return;
      var idx = out.length - 1;
      for (var i2 = 0; i2 < out.length; i2++) {
        if (x < out[i2].hi || i2 === out.length - 1) { idx = i2; break; }
      }
      out[idx].count++;
    });
    return out;
  }
  function zScores(arr) {
    var xs = toNumbers(arr, 'zScores');
    var m = mean(xs), s = stdev(xs);
    if (s === 0) return xs.map(function () { return 0; });
    return xs.map(function (x) { return (x - m) / s; });
  }
  // IQR 法找離群值
  function outliers(arr) {
    var xs = toNumbers(arr, 'outliers');
    var q1 = quantile(xs, 0.25), q3 = quantile(xs, 0.75);
    var iqr = q3 - q1;
    var lo = q1 - 1.5 * iqr, hi = q3 + 1.5 * iqr;
    return xs.filter(function (x) { return x < lo || x > hi; });
  }

  /* ============================================================
   * string — slugify / levenshtein / diff / wrap / template
   * ============================================================ */

  // slugify：去重音符號、轉小寫、非英數（含中文）以連字號取代。
  // 中文沒有羅馬拼音對照表時會被移除；opts.keepCjk=true 則保留中文。
  function slugify(str, opts) {
    opts = opts || {};
    var s = String(str);
    // NFD 分解後移除 combining marks（é -> e）
    if (s.normalize) s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    s = s.toLowerCase();
    if (opts.keepCjk) {
      s = s.replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-');
    } else {
      s = s.replace(/[^a-z0-9]+/g, '-');
    }
    s = s.replace(/^-+|-+$/g, '');
    if (opts.maxLength && s.length > opts.maxLength) {
      s = s.slice(0, opts.maxLength).replace(/-+$/, '');
    }
    return s;
  }
  // levenshtein 編輯距離（兩列 DP，O(min) 空間）
  function levenshtein(a, b) {
    a = String(a); b = String(b);
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    var prev = range(b.length + 1);
    var cur = new Array(b.length + 1);
    for (var i = 1; i <= a.length; i++) {
      cur[0] = i;
      for (var j = 1; j <= b.length; j++) {
        var cost = a[i - 1] === b[j - 1] ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      var t = prev; prev = cur; cur = t;
    }
    return prev[b.length];
  }
  function similarity(a, b) {
    var maxLen = Math.max(String(a).length, String(b).length);
    if (maxLen === 0) return 1;
    return 1 - levenshtein(a, b) / maxLen;
  }
  // 由候選清單找最接近的字（拼字建議）
  function closestMatch(word, candidates, maxDistance) {
    var best = null, bestDist = Infinity;
    candidates.forEach(function (c) {
      var d = levenshtein(word, c);
      if (d < bestDist) { bestDist = d; best = c; }
    });
    if (maxDistance !== undefined && bestDist > maxDistance) return null;
    return best === null ? null : { match: best, distance: bestDist };
  }
  // diffLines：LCS 行差異。回傳 [{type:'same'|'add'|'del', text,
  // oldLine, newLine}]；可再以 formatDiff 轉 unified 風格文字。
  function diffLines(oldText, newText) {
    var a = String(oldText).split('\n');
    var b = String(newText).split('\n');
    var n = a.length, m = b.length;
    // DP 表 (n+1)x(m+1)
    var dp = [];
    for (var i = 0; i <= n; i++) dp.push(new Array(m + 1).fill(0));
    for (var x = n - 1; x >= 0; x--) {
      for (var y = m - 1; y >= 0; y--) {
        dp[x][y] = a[x] === b[y]
          ? dp[x + 1][y + 1] + 1
          : Math.max(dp[x + 1][y], dp[x][y + 1]);
      }
    }
    var out = [], i2 = 0, j2 = 0;
    while (i2 < n && j2 < m) {
      if (a[i2] === b[j2]) {
        out.push({ type: 'same', text: a[i2], oldLine: i2 + 1, newLine: j2 + 1 });
        i2++; j2++;
      } else if (dp[i2 + 1][j2] >= dp[i2][j2 + 1]) {
        out.push({ type: 'del', text: a[i2], oldLine: i2 + 1, newLine: null });
        i2++;
      } else {
        out.push({ type: 'add', text: b[j2], oldLine: null, newLine: j2 + 1 });
        j2++;
      }
    }
    while (i2 < n) {
      out.push({ type: 'del', text: a[i2], oldLine: i2 + 1, newLine: null });
      i2++;
    }
    while (j2 < m) {
      out.push({ type: 'add', text: b[j2], oldLine: null, newLine: j2 + 1 });
      j2++;
    }
    return out;
  }
  function formatDiff(diff, opts) {
    opts = opts || {};
    var context = opts.context === undefined ? Infinity : opts.context;
    var lines = [];
    if (opts.header !== false) {
      lines.push('--- ' + (opts.oldName || '舊版'));
      lines.push('+++ ' + (opts.newName || '新版'));
    }
    // 計算每行與最近變更的距離，決定 context 內是否顯示
    var keep = diff.map(function (d, idx) {
      if (d.type !== 'same') return true;
      if (context === Infinity) return true;
      for (var k = 1; k <= context; k++) {
        if ((diff[idx - k] && diff[idx - k].type !== 'same') ||
            (diff[idx + k] && diff[idx + k].type !== 'same')) return true;
      }
      return false;
    });
    var skipped = false;
    diff.forEach(function (d, idx) {
      if (!keep[idx]) { skipped = true; return; }
      if (skipped) { lines.push('  …'); skipped = false; }
      var sign = d.type === 'add' ? '+' : d.type === 'del' ? '-' : ' ';
      lines.push(sign + ' ' + d.text);
    });
    return lines.join('\n');
  }
  // wrap：依寬度折行（中文全形算 2 寬，英文以詞為單位不切詞，
  // 單詞超過寬度才硬切）。opts.indent 為續行縮排。
  function displayWidth(str) {
    var w = 0;
    for (var ch of String(str)) {
      var code = ch.codePointAt(0);
      w += (code >= 0x1100 &&
        (code <= 0x115f || code >= 0x2e80)) ? 2 : 1;
    }
    return w;
  }
  function wrapText(str, width, opts) {
    opts = opts || {};
    width = width || 80;
    var indent = opts.indent || '';
    var outLines = [];
    String(str).split('\n').forEach(function (paragraph) {
      if (paragraph === '') { outLines.push(''); return; }
      // 切 token：英文詞（含尾隨空白）或單一 CJK 字
      var tokens = paragraph.match(/[A-Za-z0-9_]+ ?|\s+|./gu) || [];
      var line = '';
      var lineWidth = 0;
      var first = true;
      function flush() {
        outLines.push((first ? '' : indent) + line.replace(/\s+$/, ''));
        first = false;
        line = '';
        lineWidth = displayWidth(indent);
      }
      tokens.forEach(function (tok) {
        var tw = displayWidth(tok);
        // 尾隨空白不計入是否放得下（行尾空白會被 trim）
        var fitWidth = displayWidth(tok.replace(/\s+$/, ''));
        if (lineWidth + fitWidth > width && line.trim() !== '') flush();
        if (tw > width) {
          // 超長 token 硬切
          for (var ch of tok) {
            var cw = displayWidth(ch);
            if (lineWidth + cw > width && line !== '') flush();
            line += ch;
            lineWidth += cw;
          }
          return;
        }
        line += tok;
        lineWidth += tw;
      });
      flush();
    });
    return outLines.join('\n');
  }
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function truncate(str, maxLen, suffix) {
    str = String(str);
    suffix = suffix === undefined ? '…' : suffix;
    if (str.length <= maxLen) return str;
    return str.slice(0, Math.max(0, maxLen - suffix.length)) + suffix;
  }
  function titleCase(str) {
    return String(str).toLowerCase().replace(/\b[a-z]/g, function (c) {
      return c.toUpperCase();
    });
  }
  function camelCase(str) {
    return String(str).toLowerCase()
      .replace(/[^a-z0-9]+(.)/g, function (_, c) { return c.toUpperCase(); })
      .replace(/^[^a-z]+/, '');
  }
  function snakeCase(str) {
    return String(str)
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .toLowerCase();
  }
  function padCenter(str, width, fill) {
    str = String(str);
    fill = fill || ' ';
    var total = Math.max(0, width - displayWidth(str));
    var left = Math.floor(total / 2);
    return fill.repeat(left) + str + fill.repeat(total - left);
  }
  // 簡易表格輸出（等寬對齊，中文寬度正確）
  function textTable(headers, rows) {
    var widths = headers.map(function (h, i) {
      var w = displayWidth(h);
      rows.forEach(function (r) {
        w = Math.max(w, displayWidth(String(r[i] === undefined ? '' : r[i])));
      });
      return w;
    });
    function renderRow(cells) {
      return '| ' + cells.map(function (c, i) {
        var s = String(c === undefined ? '' : c);
        return s + ' '.repeat(widths[i] - displayWidth(s));
      }).join(' | ') + ' |';
    }
    var sep = '|' + widths.map(function (w) {
      return '-'.repeat(w + 2);
    }).join('|') + '|';
    return [renderRow(headers), sep]
      .concat(rows.map(renderRow)).join('\n');
  }

  /* ---- template 引擎-lite ----
   * 語法：
   *   {{ path.to.var }}        HTML escape 後輸出
   *   {{{ path }}}             原樣輸出（不 escape）
   *   {{#if cond}}…{{else}}…{{/if}}     cond 可加 ! 否定
   *   {{#each items}}…{{/each}}          內含 {{this}}、{{@index}}、
   *                                       {{@first}}、{{@last}}、欄位直取
   *   {{! 註解 }}
   * 路徑解析：先找目前 context，再往上層 scope 找（each 內可存取外層）。
   */
  function parseTemplate(src) {
    var root = { type: 'root', children: [] };
    var stack = [root];
    var re = /\{\{\{([\s\S]*?)\}\}\}|\{\{([\s\S]*?)\}\}/g;
    var last = 0, m;
    function top() { return stack[stack.length - 1]; }
    function currentChildren() {
      var t = top();
      return t.inElse ? t.elseChildren : t.children;
    }
    while ((m = re.exec(src)) !== null) {
      if (m.index > last) {
        currentChildren().push({ type: 'text', value: src.slice(last, m.index) });
      }
      last = re.lastIndex;
      if (m[1] !== undefined) {
        currentChildren().push({ type: 'var', path: m[1].trim(), raw: true });
        continue;
      }
      var tag = m[2].trim();
      if (tag.charAt(0) === '!') continue;               // 註解
      var block = tag.match(/^#(if|each)\s+([\s\S]+)$/);
      if (block) {
        var node = {
          type: block[1], path: block[2].trim(),
          children: [], elseChildren: [], inElse: false
        };
        currentChildren().push(node);
        stack.push(node);
        continue;
      }
      if (tag === 'else') {
        assert(stack.length > 1, 'template：{{else}} 沒有對應的區塊');
        top().inElse = true;
        continue;
      }
      var close = tag.match(/^\/(if|each)$/);
      if (close) {
        assert(stack.length > 1 && top().type === close[1],
          'template：{{/' + close[1] + '}} 沒有對應的開啟標籤');
        stack.pop();
        continue;
      }
      currentChildren().push({ type: 'var', path: tag, raw: false });
    }
    if (last < src.length) {
      currentChildren().push({ type: 'text', value: src.slice(last) });
    }
    assert(stack.length === 1,
      'template：未關閉的區塊 {{#' + top().type + ' ' + top().path + '}}');
    return root;
  }
  function resolvePath(path, scopes) {
    if (path === 'this' || path === '.') return scopes[scopes.length - 1].data;
    var negate = false;
    if (path.charAt(0) === '!') { negate = true; path = path.slice(1).trim(); }
    var parts = path.split('.');
    var value;
    var found = false;
    // @index / @first / @last 由 each scope 提供
    if (parts[0].charAt(0) === '@') {
      for (var s = scopes.length - 1; s >= 0; s--) {
        if (scopes[s].meta &&
            Object.prototype.hasOwnProperty.call(scopes[s].meta, parts[0])) {
          value = scopes[s].meta[parts[0]];
          found = true;
          break;
        }
      }
      parts = parts.slice(1);
    } else if (parts[0] === 'this') {
      value = scopes[scopes.length - 1].data;
      found = true;
      parts = parts.slice(1);
    } else {
      for (var s2 = scopes.length - 1; s2 >= 0; s2--) {
        var data = scopes[s2].data;
        if (data !== null && typeof data === 'object' &&
            Object.prototype.hasOwnProperty.call(data, parts[0])) {
          value = data[parts[0]];
          found = true;
          break;
        }
      }
      parts = parts.slice(1);
    }
    if (!found) return negate ? true : undefined;
    for (var i = 0; i < parts.length; i++) {
      if (value === null || value === undefined) return negate ? true : undefined;
      value = value[parts[i]];
    }
    if (isFn(value)) value = value();
    return negate ? !value : value;
  }
  function isTruthyTemplate(v) {
    if (Array.isArray(v)) return v.length > 0;
    return !!v;
  }
  function renderNodes(nodes, scopes, out) {
    nodes.forEach(function (node) {
      if (node.type === 'text') { out.push(node.value); return; }
      if (node.type === 'var') {
        var v = resolvePath(node.path, scopes);
        var s = v === null || v === undefined ? '' : String(v);
        out.push(node.raw ? s : escapeHtml(s));
        return;
      }
      if (node.type === 'if') {
        var cond = resolvePath(node.path, scopes);
        renderNodes(isTruthyTemplate(cond) ? node.children : node.elseChildren,
          scopes, out);
        return;
      }
      if (node.type === 'each') {
        var list = resolvePath(node.path, scopes);
        if (!Array.isArray(list) || list.length === 0) {
          renderNodes(node.elseChildren, scopes, out);
          return;
        }
        list.forEach(function (item, idx) {
          scopes.push({
            data: item,
            meta: {
              '@index': idx,
              '@first': idx === 0,
              '@last': idx === list.length - 1
            }
          });
          renderNodes(node.children, scopes, out);
          scopes.pop();
        });
      }
    });
  }
  // compileTemplate 回傳可重複使用的 render(data) 函數
  function compileTemplate(src) {
    var ast = parseTemplate(String(src));
    return function (data) {
      var out = [];
      renderNodes(ast.children, [{ data: data || {}, meta: null }], out);
      return out.join('');
    };
  }
  function renderTemplate(src, data) {
    return compileTemplate(src)(data);
  }

  /* ============================================================
   * validation — schema 驗證器（zh-TW 錯誤訊息）
   *
   * schema 格式（欄位 -> 規則）：
   *   {
   *     name:  { type:'string', required:true, minLength:1, maxLength:50 },
   *     age:   { type:'integer', min:0, max:150 },
   *     email: { type:'string', pattern:/^[^@]+@[^@]+$/, message:'自訂訊息' },
   *     role:  { type:'string', enum:['admin','user'], default:'user' },
   *     tags:  { type:'array', items:{ type:'string' }, minItems:1 },
   *     addr:  { type:'object', properties:{ city:{type:'string',required:true} } },
   *     score: { type:'number', custom:function(v){ return v%5===0 || '須為 5 的倍數'; } }
   *   }
   * validate(schema, data, opts) -> { valid, errors:[{path,message}], value }
   * value 為套用 default 後的深複製；opts.allowUnknown 預設 true，
   * false 時未知欄位報錯。opts.coerce=true 時嘗試型別轉換
   * （'42'->42、'true'->true）。
   * ============================================================ */

  var TYPE_NAMES_ZH = {
    string: '字串', number: '數字', integer: '整數', boolean: '布林值',
    array: '陣列', object: '物件', date: '日期', any: '任意型別'
  };
  function typeMatches(type, v) {
    switch (type) {
      case 'string': return typeof v === 'string';
      case 'number': return typeof v === 'number' && !isNaN(v);
      case 'integer': return typeof v === 'number' && Number.isInteger(v);
      case 'boolean': return typeof v === 'boolean';
      case 'array': return Array.isArray(v);
      case 'object': return isPlainObject(v);
      case 'date': return v instanceof Date && !isNaN(v.getTime());
      case 'any': return true;
      default: return true;
    }
  }
  function coerceValue(type, v) {
    if (type === 'number' || type === 'integer') {
      if (typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v))) {
        return Number(v);
      }
    }
    if (type === 'boolean' && typeof v === 'string') {
      if (v === 'true') return true;
      if (v === 'false') return false;
    }
    if (type === 'string' && (typeof v === 'number' || typeof v === 'boolean')) {
      return String(v);
    }
    if (type === 'date' && typeof v === 'string') {
      var d = parseDate(v);
      if (d) return d;
    }
    return v;
  }
  function validateValue(rule, value, path, errors, opts) {
    var label = rule.label || path;
    if (value === undefined || value === null) {
      if (rule.required) {
        errors.push({ path: path, message: label + ' 為必填欄位' });
      }
      return value;
    }
    if (opts.coerce && rule.type) value = coerceValue(rule.type, value);
    if (rule.type && !typeMatches(rule.type, value)) {
      errors.push({
        path: path,
        message: rule.message ||
          (label + ' 必須是' + (TYPE_NAMES_ZH[rule.type] || rule.type) +
           '，實際為 ' + (Array.isArray(value) ? '陣列' : typeof value))
      });
      return value;
    }
    if (typeof value === 'number') {
      if (rule.min !== undefined && value < rule.min) {
        errors.push({ path: path,
          message: rule.message || (label + ' 不可小於 ' + rule.min) });
      }
      if (rule.max !== undefined && value > rule.max) {
        errors.push({ path: path,
          message: rule.message || (label + ' 不可大於 ' + rule.max) });
      }
    }
    if (typeof value === 'string') {
      if (rule.minLength !== undefined && value.length < rule.minLength) {
        errors.push({ path: path,
          message: rule.message ||
            (label + ' 長度至少 ' + rule.minLength + ' 個字元') });
      }
      if (rule.maxLength !== undefined && value.length > rule.maxLength) {
        errors.push({ path: path,
          message: rule.message ||
            (label + ' 長度不可超過 ' + rule.maxLength + ' 個字元') });
      }
      if (rule.pattern) {
        var re = rule.pattern instanceof RegExp
          ? rule.pattern : new RegExp(rule.pattern);
        if (!re.test(value)) {
          errors.push({ path: path,
            message: rule.message || (label + ' 格式不正確') });
        }
      }
      if (rule.format === 'email' &&
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        errors.push({ path: path, message: label + ' 必須是有效的電子郵件' });
      }
      if (rule.format === 'url' && !/^https?:\/\/\S+$/.test(value)) {
        errors.push({ path: path, message: label + ' 必須是有效的網址' });
      }
    }
    if (rule.enum && rule.enum.indexOf(value) < 0) {
      errors.push({ path: path,
        message: rule.message ||
          (label + ' 必須是以下之一：' + rule.enum.join('、')) });
    }
    if (Array.isArray(value)) {
      if (rule.minItems !== undefined && value.length < rule.minItems) {
        errors.push({ path: path,
          message: label + ' 至少需要 ' + rule.minItems + ' 個項目' });
      }
      if (rule.maxItems !== undefined && value.length > rule.maxItems) {
        errors.push({ path: path,
          message: label + ' 不可超過 ' + rule.maxItems + ' 個項目' });
      }
      if (rule.items) {
        value = value.map(function (item, i) {
          return validateValue(rule.items, item,
            path + '[' + i + ']', errors, opts);
        });
      }
    }
    if (isPlainObject(value) && rule.properties) {
      value = validateObject(rule.properties, value, path, errors, opts);
    }
    if (isFn(rule.custom)) {
      var r = rule.custom(value);
      if (r !== true) {
        errors.push({ path: path,
          message: typeof r === 'string' ? r : (label + ' 未通過自訂驗證') });
      }
    }
    return value;
  }
  function validateObject(schema, data, basePath, errors, opts) {
    var out = {};
    Object.keys(data).forEach(function (k) { out[k] = deepClone(data[k]); });
    Object.keys(schema).forEach(function (field) {
      var rule = schema[field];
      var path = basePath ? basePath + '.' + field : field;
      var value = data[field];
      if ((value === undefined || value === null) &&
          rule.default !== undefined) {
        value = isFn(rule.default) ? rule.default() : deepClone(rule.default);
      }
      var validated = validateValue(rule, value, path, errors, opts);
      if (validated !== undefined) out[field] = validated;
      else delete out[field];
    });
    if (opts.allowUnknown === false) {
      Object.keys(data).forEach(function (k) {
        if (!Object.prototype.hasOwnProperty.call(schema, k)) {
          errors.push({
            path: basePath ? basePath + '.' + k : k,
            message: '未知欄位：' + k
          });
        }
      });
    }
    return out;
  }
  function validate(schema, data, opts) {
    opts = opts || {};
    var errors = [];
    if (!isPlainObject(data)) {
      return {
        valid: false,
        errors: [{ path: '', message: '資料必須是物件' }],
        value: data
      };
    }
    var value = validateObject(schema, data, '', errors, opts);
    return { valid: errors.length === 0, errors: errors, value: value };
  }
  // assertValid：驗證失敗丟出彙總錯誤（ORM 寫入前使用）
  function assertValid(schema, data, opts) {
    var r = validate(schema, data, opts);
    if (!r.valid) {
      var err = new Error('驗證失敗：' + r.errors.map(function (e) {
        return e.message;
      }).join('；'));
      err.name = 'ValidationError';
      err.errors = r.errors;
      throw err;
    }
    return r.value;
  }

  /* ============================================================
   * orm — ORM-lite
   *
   * 用法：
   *   var db = createDatabase({ adapter:'memory' });        // 或 'vfs'
   *   var User = db.defineModel('User', {
   *     name:{type:'string',required:true},
   *     age:{type:'integer',min:0,default:0}
   *   }, { relations:{ posts:{type:'hasMany',model:'Post',foreignKey:'authorId'} } });
   *   var u = User.create({name:'阿明'});
   *   User.query().where('age','>=',18).orderBy('name').limit(10).all();
   *   u.posts();  post.author();   // relations-lite
   *
   * Adapter：
   *   memory  純記憶體（預設，fs 不存在時自動使用）
   *   vfs     透過 KOS.fs 以 JSON 檔持久化（每張表一個檔案，
   *           預設目錄 /home/user/.kavalan-orm/<dbName>/）。
   *           每次寫入即同步存檔；KOS.fs 不存在時建立資料庫會
   *           自動退回 memory 並在 db.adapterKind 標示實際種類。
   *
   * 每筆紀錄自動有 id（自增整數）、createdAt、updatedAt（ISO 字串）。
   * 寫入前以 validation schema 驗證（allowUnknown 預設 false，
   * 可在 defineModel opts 關閉）。
   * Migrations-lite：db.migrate([{version:1, up:function(db){…}},…])
   * 依序執行未套用的版本並記錄於 meta；down 供 rollback 使用。
   * ============================================================ */

  function MemoryAdapter() {
    this.kind = 'memory';
    this._tables = {};   // name -> {rows:[], nextId:1}
    this._meta = {};
  }
  MemoryAdapter.prototype.loadTable = function (name) {
    if (!this._tables[name]) this._tables[name] = { rows: [], nextId: 1 };
    return this._tables[name];
  };
  MemoryAdapter.prototype.saveTable = function () { /* 記憶體即真相 */ };
  MemoryAdapter.prototype.loadMeta = function () { return this._meta; };
  MemoryAdapter.prototype.saveMeta = function (meta) { this._meta = meta; };
  MemoryAdapter.prototype.tableNames = function () {
    return Object.keys(this._tables);
  };

  function VfsAdapter(dbName, dir) {
    this.kind = 'vfs';
    this._dir = (dir || '/home/user/.kavalan-orm') + '/' + dbName;
    this._cache = {};
    this._meta = null;
    var fs = getFs();
    assert(fs, 'VfsAdapter 需要 KOS.fs');
    // 確保目錄存在（mkdir parents 模式）
    try {
      if (!fs.exists(this._dir)) fs.mkdir(this._dir, true);
    } catch (e) { /* 目錄可能已存在或父層問題，寫入時再報錯 */ }
  }
  VfsAdapter.prototype._path = function (name) {
    return this._dir + '/' + name + '.json';
  };
  VfsAdapter.prototype.loadTable = function (name) {
    if (this._cache[name]) return this._cache[name];
    var fs = getFs();
    var table = { rows: [], nextId: 1 };
    if (fs && fs.exists(this._path(name))) {
      try {
        var parsed = JSON.parse(fs.read(this._path(name)));
        if (parsed && Array.isArray(parsed.rows)) table = parsed;
      } catch (e) {
        throw new Error('ORM：資料表檔案損毀 ' + this._path(name) +
          '（' + e.message + '）');
      }
    }
    this._cache[name] = table;
    return table;
  };
  VfsAdapter.prototype.saveTable = function (name) {
    var fs = getFs();
    if (!fs) return;
    var table = this._cache[name];
    fs.write(this._path(name), JSON.stringify(table, null, 2));
  };
  VfsAdapter.prototype.loadMeta = function () {
    if (this._meta) return this._meta;
    var fs = getFs();
    var meta = {};
    if (fs && fs.exists(this._path('_meta'))) {
      try { meta = JSON.parse(fs.read(this._path('_meta'))) || {}; }
      catch (e) { meta = {}; }
    }
    this._meta = meta;
    return meta;
  };
  VfsAdapter.prototype.saveMeta = function (meta) {
    this._meta = meta;
    var fs = getFs();
    if (fs) fs.write(this._path('_meta'), JSON.stringify(meta, null, 2));
  };
  VfsAdapter.prototype.tableNames = function () {
    var fs = getFs();
    if (!fs || !isFn(fs.list)) return Object.keys(this._cache);
    try {
      return fs.list(this._dir)
        .filter(function (e) {
          return e.type === 'file' && /\.json$/.test(e.name) &&
            e.name !== '_meta.json';
        })
        .map(function (e) { return e.name.replace(/\.json$/, ''); });
    } catch (e) {
      return Object.keys(this._cache);
    }
  };

  var QUERY_OPS = {
    '=': function (a, b) { return deepEqual(a, b); },
    '==': function (a, b) { return deepEqual(a, b); },
    '!=': function (a, b) { return !deepEqual(a, b); },
    '<>': function (a, b) { return !deepEqual(a, b); },
    '>': function (a, b) { return a > b; },
    '>=': function (a, b) { return a >= b; },
    '<': function (a, b) { return a < b; },
    '<=': function (a, b) { return a <= b; },
    'in': function (a, b) {
      return Array.isArray(b) && b.some(function (x) { return deepEqual(a, x); });
    },
    'notIn': function (a, b) {
      return Array.isArray(b) && !b.some(function (x) { return deepEqual(a, x); });
    },
    'contains': function (a, b) {
      if (typeof a === 'string') return a.indexOf(String(b)) >= 0;
      if (Array.isArray(a)) {
        return a.some(function (x) { return deepEqual(x, b); });
      }
      return false;
    },
    'startsWith': function (a, b) {
      return typeof a === 'string' && a.indexOf(String(b)) === 0;
    },
    'isNull': function (a) { return a === null || a === undefined; },
    'notNull': function (a) { return a !== null && a !== undefined; }
  };

  function QueryBuilder(model) {
    this._model = model;
    this._conditions = [];   // {field, op, value} 或 {fn}
    this._orders = [];       // {field, dir}
    this._limit = null;
    this._offset = 0;
  }
  // where(field, value) 或 where(field, op, value) 或 where(fn)
  QueryBuilder.prototype.where = function (field, op, value) {
    if (isFn(field)) {
      this._conditions.push({ fn: field });
    } else if (arguments.length === 2) {
      this._conditions.push({ field: field, op: '=', value: op });
    } else {
      assert(QUERY_OPS[op], 'query.where：未知運算子 ' + op);
      this._conditions.push({ field: field, op: op, value: value });
    }
    return this;
  };
  QueryBuilder.prototype.orderBy = function (field, dir) {
    this._orders.push({
      field: field,
      dir: (dir === 'desc' || dir === -1) ? -1 : 1
    });
    return this;
  };
  QueryBuilder.prototype.limit = function (n) {
    this._limit = Math.max(0, n | 0);
    return this;
  };
  QueryBuilder.prototype.offset = function (n) {
    this._offset = Math.max(0, n | 0);
    return this;
  };
  QueryBuilder.prototype._matches = function (row) {
    return this._conditions.every(function (c) {
      if (c.fn) return !!c.fn(row);
      return QUERY_OPS[c.op](row[c.field], c.value);
    });
  };
  QueryBuilder.prototype.all = function () {
    var rows = this._model._table().rows.filter(this._matches.bind(this));
    if (this._orders.length) {
      var orders = this._orders;
      rows = rows.slice().sort(function (a, b) {
        for (var i = 0; i < orders.length; i++) {
          var f = orders[i].field;
          var c = defaultCmp(
            a[f] === undefined ? null : a[f],
            b[f] === undefined ? null : b[f]);
          if (c !== 0) return c * orders[i].dir;
        }
        return 0;
      });
    }
    if (this._offset) rows = rows.slice(this._offset);
    if (this._limit !== null) rows = rows.slice(0, this._limit);
    var model = this._model;
    return rows.map(function (r) { return model._wrap(r); });
  };
  QueryBuilder.prototype.first = function () {
    var rows = this.limit(1).all();
    return rows.length ? rows[0] : null;
  };
  QueryBuilder.prototype.count = function () {
    return this._model._table().rows.filter(this._matches.bind(this)).length;
  };
  QueryBuilder.prototype.exists = function () { return this.count() > 0; };
  // 批次更新/刪除符合條件的列，回傳影響列數
  QueryBuilder.prototype.update = function (patch) {
    var model = this._model, n = 0;
    this._model._table().rows.forEach(function (row) {
      if (this._matches(row)) {
        model._applyPatch(row, patch);
        n++;
      }
    }, this);
    if (n) model._persist();
    return n;
  };
  QueryBuilder.prototype.delete = function () {
    var table = this._model._table();
    var before = table.rows.length;
    var self = this;
    table.rows = table.rows.filter(function (row) {
      return !self._matches(row);
    });
    var n = before - table.rows.length;
    if (n) this._model._persist();
    return n;
  };

  function Model(db, name, schema, opts) {
    this.db = db;
    this.name = name;
    this.schema = schema || {};
    this.opts = opts || {};
    this.relations = this.opts.relations || {};
  }
  Model.prototype._table = function () {
    return this.db.adapter.loadTable(this.name);
  };
  Model.prototype._persist = function () {
    this.db.adapter.saveTable(this.name);
  };
  // 把原始 row 包成帶 save/delete/關聯方法的紀錄物件（欄位直接掛上）
  Model.prototype._wrap = function (row) {
    var model = this;
    var record = {};
    Object.keys(row).forEach(function (k) { record[k] = deepClone(row[k]); });
    Object.defineProperty(record, '_model', { value: model });
    record.save = function () {
      var patch = {};
      // 只送 schema 欄位（id/createdAt/updatedAt 與關聯方法不進驗證）
      Object.keys(model.schema).forEach(function (k) {
        if (record[k] !== undefined) patch[k] = record[k];
      });
      var updated = model.update(record.id, patch);
      Object.keys(updated).forEach(function (k) { record[k] = updated[k]; });
      return record;
    };
    record.delete = function () { return model.destroy(record.id); };
    record.toJSON = function () {
      var out = {};
      Object.keys(record).forEach(function (k) {
        if (k !== 'save' && k !== 'delete' && k !== 'toJSON' &&
            !Object.prototype.hasOwnProperty.call(model.relations, k)) {
          out[k] = deepClone(record[k]);
        }
      });
      return out;
    };
    // relations-lite：hasMany 回傳陣列、belongsTo 回傳單筆或 null
    Object.keys(model.relations).forEach(function (relName) {
      var rel = model.relations[relName];
      record[relName] = function () {
        var target = model.db.model(rel.model);
        assert(target, '關聯模型不存在：' + rel.model);
        if (rel.type === 'hasMany') {
          return target.query().where(rel.foreignKey, record.id).all();
        }
        if (rel.type === 'belongsTo') {
          var fk = record[rel.foreignKey];
          return fk === null || fk === undefined ? null : target.find(fk);
        }
        if (rel.type === 'hasOne') {
          return target.query().where(rel.foreignKey, record.id).first();
        }
        throw new Error('未知關聯類型：' + rel.type);
      };
    });
    return record;
  };
  Model.prototype._validateData = function (data, partial) {
    var schema = this.schema;
    if (partial) {
      // 部分更新：只驗證有提供的欄位，required 暫時解除
      var partialSchema = {};
      Object.keys(schema).forEach(function (k) {
        if (Object.prototype.hasOwnProperty.call(data, k)) {
          partialSchema[k] = Object.assign({}, schema[k], { required: false });
        }
      });
      schema = partialSchema;
    }
    return assertValid(schema, data, {
      allowUnknown: this.opts.allowUnknown === true,
      coerce: this.opts.coerce === true
    });
  };
  Model.prototype.create = function (data) {
    var clean = this._validateData(data || {}, false);
    var table = this._table();
    var now = new Date().toISOString();
    var row = Object.assign({}, clean, {
      id: table.nextId++,
      createdAt: now,
      updatedAt: now
    });
    table.rows.push(row);
    this._persist();
    return this._wrap(row);
  };
  Model.prototype.createMany = function (list) {
    var self = this;
    // 先全部驗證，任一失敗不寫入任何一筆（簡易原子性）
    var cleaned = list.map(function (d) {
      return self._validateData(d || {}, false);
    });
    var table = this._table();
    var now = new Date().toISOString();
    var rows = cleaned.map(function (clean) {
      return Object.assign({}, clean, {
        id: table.nextId++, createdAt: now, updatedAt: now
      });
    });
    rows.forEach(function (r) { table.rows.push(r); });
    this._persist();
    return rows.map(function (r) { return self._wrap(r); });
  };
  Model.prototype.find = function (id) {
    var row = this._table().rows.find(function (r) { return r.id === id; });
    return row ? this._wrap(row) : null;
  };
  Model.prototype.findOrFail = function (id) {
    var rec = this.find(id);
    assert(rec, this.name + ' id=' + id + ' 不存在');
    return rec;
  };
  Model.prototype.all = function () {
    var self = this;
    return this._table().rows.map(function (r) { return self._wrap(r); });
  };
  Model.prototype.count = function () { return this._table().rows.length; };
  Model.prototype.query = function () { return new QueryBuilder(this); };
  Model.prototype.where = function () {
    var q = this.query();
    return q.where.apply(q, arguments);
  };
  Model.prototype._applyPatch = function (row, patch) {
    // 系統欄位不參與驗證、也不可被 patch 覆寫
    var filtered = {};
    Object.keys(patch || {}).forEach(function (k) {
      if (k !== 'id' && k !== 'createdAt' && k !== 'updatedAt') {
        filtered[k] = patch[k];
      }
    });
    var clean = this._validateData(filtered, true);
    Object.keys(clean).forEach(function (k) {
      if (k !== 'id' && k !== 'createdAt') row[k] = clean[k];
    });
    row.updatedAt = new Date().toISOString();
    return row;
  };
  Model.prototype.update = function (id, patch) {
    var row = this._table().rows.find(function (r) { return r.id === id; });
    assert(row, this.name + ' id=' + id + ' 不存在，無法更新');
    this._applyPatch(row, patch || {});
    this._persist();
    return this._wrap(row);
  };
  Model.prototype.destroy = function (id) {
    var table = this._table();
    var idx = table.rows.findIndex(function (r) { return r.id === id; });
    if (idx < 0) return false;
    table.rows.splice(idx, 1);
    this._persist();
    return true;
  };
  Model.prototype.truncate = function () {
    var table = this._table();
    var n = table.rows.length;
    table.rows = [];
    table.nextId = 1;
    this._persist();
    return n;
  };
  // upsert：以 uniqueField 找既有列，存在則更新、不存在則建立
  Model.prototype.upsert = function (data, uniqueField) {
    uniqueField = uniqueField || 'id';
    var existing = null;
    if (data[uniqueField] !== undefined) {
      existing = this.query().where(uniqueField, data[uniqueField]).first();
    }
    if (existing) return this.update(existing.id, data);
    return this.create(data);
  };

  function Database(opts) {
    opts = opts || {};
    this.name = opts.name || 'default';
    var want = opts.adapter || 'memory';
    if (want === 'vfs' && getFs()) {
      this.adapter = new VfsAdapter(this.name, opts.dir);
    } else {
      // fs 不存在或未要求 vfs：一律記憶體，保證功能可用
      this.adapter = new MemoryAdapter();
    }
    this.adapterKind = this.adapter.kind;
    this._models = {};
  }
  Database.prototype.defineModel = function (name, schema, opts) {
    var model = new Model(this, name, schema, opts);
    this._models[name] = model;
    this.adapter.loadTable(name);
    return model;
  };
  Database.prototype.model = function (name) { return this._models[name]; };
  Database.prototype.modelNames = function () {
    return Object.keys(this._models);
  };
  // migrations-lite：依 version 升冪套用未執行的 up(db)；
  // 已套用版本記錄於 meta.appliedMigrations。回傳本次套用版本陣列。
  Database.prototype.migrate = function (migrations) {
    var meta = this.adapter.loadMeta();
    meta.appliedMigrations = meta.appliedMigrations || [];
    var applied = [];
    var sorted = migrations.slice().sort(function (a, b) {
      return a.version - b.version;
    });
    var self = this;
    sorted.forEach(function (mig) {
      if (meta.appliedMigrations.indexOf(mig.version) >= 0) return;
      assert(isFn(mig.up), 'migration v' + mig.version + ' 缺少 up 函數');
      mig.up(self);
      meta.appliedMigrations.push(mig.version);
      applied.push(mig.version);
    });
    meta.appliedMigrations.sort(function (a, b) { return a - b; });
    this.adapter.saveMeta(meta);
    return applied;
  };
  Database.prototype.rollback = function (migrations, steps) {
    steps = steps || 1;
    var meta = this.adapter.loadMeta();
    meta.appliedMigrations = meta.appliedMigrations || [];
    var byVersion = {};
    migrations.forEach(function (m) { byVersion[m.version] = m; });
    var rolled = [];
    var self = this;
    for (var i = 0; i < steps && meta.appliedMigrations.length; i++) {
      var v = meta.appliedMigrations[meta.appliedMigrations.length - 1];
      var mig = byVersion[v];
      assert(mig && isFn(mig.down),
        'migration v' + v + ' 缺少 down 函數，無法 rollback');
      mig.down(self);
      meta.appliedMigrations.pop();
      rolled.push(v);
    }
    this.adapter.saveMeta(meta);
    return rolled;
  };
  Database.prototype.appliedMigrations = function () {
    var meta = this.adapter.loadMeta();
    return (meta.appliedMigrations || []).slice();
  };
  // 匯出/匯入整庫 JSON（備份、跨 app 交換）
  Database.prototype.exportJSON = function () {
    var out = { name: this.name, tables: {}, meta: this.adapter.loadMeta() };
    var self = this;
    this.modelNames().forEach(function (name) {
      out.tables[name] = deepClone(self.adapter.loadTable(name));
    });
    return JSON.stringify(out, null, 2);
  };
  Database.prototype.importJSON = function (json) {
    var data = typeof json === 'string' ? JSON.parse(json) : json;
    assert(data && data.tables, 'importJSON：格式不正確');
    var self = this;
    Object.keys(data.tables).forEach(function (name) {
      var table = self.adapter.loadTable(name);
      table.rows = deepClone(data.tables[name].rows || []);
      table.nextId = data.tables[name].nextId || (table.rows.length + 1);
      self.adapter.saveTable(name);
    });
    if (data.meta) this.adapter.saveMeta(deepClone(data.meta));
    return this;
  };

  function createDatabase(opts) { return new Database(opts); }
  // 便捷：全域預設資料庫 + defineModel 直達
  var defaultDb = null;
  function defineModel(name, schema, opts) {
    if (!defaultDb) defaultDb = createDatabase({ name: 'default' });
    return defaultDb.defineModel(name, schema, opts);
  }

  /* ============================================================
   * http — HTTP client「模擬（示意）」
   *
   * ⚠️ 示意：這是完全在本機記憶體運作的假 HTTP 層，不發出任何
   * 真實網路請求。用途：教學、原型、離線測試 WhiskyBoss Lang 程式
   * 的 client 邏輯（路由、middleware、攔截器、錯誤處理）。
   *
   *   var server = createFakeServer({ latency: 10 });
   *   server.use(function(req, res, next){ … });
   *   server.get('/users/:id', function(req, res){
   *     res.json({ id: req.params.id });
   *   });
   *   var client = createHttpClient(server, { baseURL:'http://示意.local' });
   *   client.interceptors.request.use(function(cfg){ … return cfg; });
   *   var resp = await client.get('/users/1');
   *   // resp = { status, statusText, headers, data, config }
   * 非 2xx 預設 reject（error.response 帶回應），可用
   * validateStatus 自訂。
   * ============================================================ */

  var STATUS_TEXT = {
    200: 'OK', 201: 'Created', 204: 'No Content',
    301: 'Moved Permanently', 302: 'Found', 304: 'Not Modified',
    400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden',
    404: 'Not Found', 405: 'Method Not Allowed', 409: 'Conflict',
    422: 'Unprocessable Entity', 429: 'Too Many Requests',
    500: 'Internal Server Error', 503: 'Service Unavailable'
  };

  function parseQueryString(qs) {
    var out = {};
    if (!qs) return out;
    qs.split('&').forEach(function (pair) {
      if (!pair) return;
      var idx = pair.indexOf('=');
      var k = decodeURIComponent(idx < 0 ? pair : pair.slice(0, idx));
      var v = idx < 0 ? '' : decodeURIComponent(pair.slice(idx + 1)
        .replace(/\+/g, ' '));
      if (Object.prototype.hasOwnProperty.call(out, k)) {
        if (!Array.isArray(out[k])) out[k] = [out[k]];
        out[k].push(v);
      } else out[k] = v;
    });
    return out;
  }
  function buildQueryString(params) {
    if (!params) return '';
    var parts = [];
    Object.keys(params).forEach(function (k) {
      var v = params[k];
      if (v === undefined || v === null) return;
      if (Array.isArray(v)) {
        v.forEach(function (item) {
          parts.push(encodeURIComponent(k) + '=' +
            encodeURIComponent(String(item)));
        });
      } else {
        parts.push(encodeURIComponent(k) + '=' +
          encodeURIComponent(String(v)));
      }
    });
    return parts.join('&');
  }
  // 路徑樣板 '/users/:id/posts/:postId' -> {regex, keys}
  function compileRoute(pattern) {
    var keys = [];
    var regexStr = pattern.split('/').map(function (seg) {
      if (seg.charAt(0) === ':') {
        keys.push(seg.slice(1));
        return '([^/]+)';
      }
      if (seg === '*') { keys.push('wildcard'); return '(.*)'; }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }).join('/');
    return { regex: new RegExp('^' + regexStr + '/?$'), keys: keys };
  }

  function FakeResponse() {
    this.statusCode = 200;
    this.headers = {};
    this.body = undefined;
    this._sent = false;
  }
  FakeResponse.prototype.status = function (code) {
    this.statusCode = code;
    return this;
  };
  FakeResponse.prototype.set = function (name, value) {
    this.headers[String(name).toLowerCase()] = String(value);
    return this;
  };
  FakeResponse.prototype.json = function (data) {
    this.set('content-type', 'application/json');
    this.body = deepClone(data);
    this._sent = true;
    return this;
  };
  FakeResponse.prototype.send = function (data) {
    if (isPlainObject(data) || Array.isArray(data)) return this.json(data);
    this.set('content-type', 'text/plain; charset=utf-8');
    this.body = data === undefined ? '' : String(data);
    this._sent = true;
    return this;
  };

  function FakeServer(opts) {
    opts = opts || {};
    this.latency = opts.latency || 0;   // 模擬延遲 ms（示意）
    this._routes = [];                  // {method, pattern, regex, keys, handler}
    this._middlewares = [];
    this.requestLog = [];               // 供測試檢視的請求紀錄
  }
  FakeServer.prototype.use = function (mw) {
    assert(isFn(mw), 'server.use 需要 middleware 函數');
    this._middlewares.push(mw);
    return this;
  };
  ['get', 'post', 'put', 'patch', 'delete', 'head'].forEach(function (method) {
    FakeServer.prototype[method] = function (pattern, handler) {
      var compiled = compileRoute(pattern);
      this._routes.push({
        method: method.toUpperCase(), pattern: pattern,
        regex: compiled.regex, keys: compiled.keys, handler: handler
      });
      return this;
    };
  });
  FakeServer.prototype._match = function (method, path) {
    var pathMatched = false;
    for (var i = 0; i < this._routes.length; i++) {
      var route = this._routes[i];
      var m = route.regex.exec(path);
      if (!m) continue;
      if (route.method !== method) { pathMatched = true; continue; }
      var params = {};
      route.keys.forEach(function (key, idx) {
        params[key] = decodeURIComponent(m[idx + 1]);
      });
      return { route: route, params: params };
    }
    return pathMatched ? { methodNotAllowed: true } : null;
  };
  // handle：執行 middleware 鏈 + 路由，回傳 Promise<response 物件>
  FakeServer.prototype.handle = function (request) {
    var self = this;
    var req = {
      method: (request.method || 'GET').toUpperCase(),
      path: request.path || '/',
      query: request.query || {},
      params: {},
      headers: {},
      body: request.body,
      state: {}
    };
    Object.keys(request.headers || {}).forEach(function (k) {
      req.headers[k.toLowerCase()] = request.headers[k];
    });
    this.requestLog.push({
      method: req.method, path: req.path,
      query: deepClone(req.query), body: deepClone(req.body)
    });
    var res = new FakeResponse();
    var match = this._match(req.method, req.path);
    if (match && match.params) req.params = match.params;

    function runHandler() {
      if (res._sent) return;
      if (!match) {
        res.status(404).json({
          error: '找不到路由（示意）：' + req.method + ' ' + req.path
        });
        return;
      }
      if (match.methodNotAllowed) {
        res.status(405).json({
          error: '方法不允許（示意）：' + req.method + ' ' + req.path
        });
        return;
      }
      return match.route.handler(req, res);
    }
    // middleware 鏈：每個 mw(req,res,next)，可回傳 Promise
    var chain = this._middlewares.slice();
    function dispatch(index) {
      if (res._sent) return Promise.resolve();
      if (index >= chain.length) {
        return Promise.resolve().then(runHandler);
      }
      var mw = chain[index];
      var nextPromise = null;
      return Promise.resolve(mw(req, res, function () {
        nextPromise = dispatch(index + 1);
        return nextPromise;
      })).then(function () {
        // 即使 middleware 沒 return next() 的 Promise，也要等它完成，
        // 否則下游 handler 的錯誤會變成 unhandled rejection。
        // 若沒呼叫 next 也沒送回應，下方統一補 500，避免請求懸空。
        return nextPromise;
      });
    }
    var work = dispatch(0).then(function () {
      if (!res._sent) {
        res.status(500).json({
          error: 'middleware 未呼叫 next 也未送出回應（示意）'
        });
      }
      return {
        status: res.statusCode,
        statusText: STATUS_TEXT[res.statusCode] || '',
        headers: res.headers,
        data: res.body
      };
    }).catch(function (err) {
      return {
        status: 500,
        statusText: STATUS_TEXT[500],
        headers: { 'content-type': 'application/json' },
        data: { error: '伺服器錯誤（示意）：' +
          (err && err.message ? err.message : String(err)) }
      };
    });
    if (this.latency > 0) {
      return delay(this.latency).then(function () { return work; });
    }
    return work;
  };

  function createFakeServer(opts) { return new FakeServer(opts); }

  // 攔截器管理（request / response 各一組，依註冊順序執行）
  function InterceptorManager() { this._handlers = []; }
  InterceptorManager.prototype.use = function (onFulfilled, onRejected) {
    this._handlers.push({ fulfilled: onFulfilled, rejected: onRejected });
    return this._handlers.length - 1;
  };
  InterceptorManager.prototype.eject = function (id) {
    if (this._handlers[id]) this._handlers[id] = null;
  };
  InterceptorManager.prototype._run = function (value) {
    var promise = Promise.resolve(value);
    this._handlers.forEach(function (h) {
      if (!h) return;
      promise = promise.then(h.fulfilled, h.rejected);
    });
    return promise;
  };

  function HttpClient(server, opts) {
    opts = opts || {};
    assert(server && isFn(server.handle),
      'createHttpClient 需要 FakeServer（示意）');
    this._server = server;
    this.baseURL = opts.baseURL || 'http://kavalan.local';  // 示意網域
    this._defaultHeaders = opts.headers || {};
    this._timeout = opts.timeout || 0;
    this._validateStatus = isFn(opts.validateStatus)
      ? opts.validateStatus
      : function (status) { return status >= 200 && status < 300; };
    this.interceptors = {
      request: new InterceptorManager(),
      response: new InterceptorManager()
    };
  }
  HttpClient.prototype._parseUrl = function (url, params) {
    var path = String(url);
    // 去掉 baseURL / scheme+host（示意，不做真實 DNS）
    path = path.replace(/^https?:\/\/[^/]+/i, '');
    if (path.charAt(0) !== '/') path = '/' + path;
    var query = {};
    var qIdx = path.indexOf('?');
    if (qIdx >= 0) {
      query = parseQueryString(path.slice(qIdx + 1));
      path = path.slice(0, qIdx);
    }
    if (params) {
      Object.keys(params).forEach(function (k) { query[k] = params[k]; });
    }
    return { path: path, query: query };
  };
  HttpClient.prototype.request = function (config) {
    var self = this;
    config = Object.assign({}, config);
    config.method = (config.method || 'GET').toUpperCase();
    config.headers = Object.assign({}, this._defaultHeaders, config.headers);
    return this.interceptors.request._run(config).then(function (cfg) {
      var parsed = self._parseUrl(cfg.url || '/', cfg.params);
      var serverPromise = self._server.handle({
        method: cfg.method,
        path: parsed.path,
        query: parsed.query,
        headers: cfg.headers,
        body: cfg.data
      });
      var timeout = cfg.timeout === undefined ? self._timeout : cfg.timeout;
      var raced = serverPromise;
      if (timeout > 0) {
        raced = Promise.race([
          serverPromise,
          delay(timeout).then(function () {
            var err = new Error('請求逾時（示意）：' + timeout + 'ms');
            err.code = 'ECONNABORTED';
            err.config = cfg;
            throw err;
          })
        ]);
      }
      return raced.then(function (resp) {
        resp.config = cfg;
        resp.request = { simulated: true };   // 標示：模擬請求（示意）
        var validate = isFn(cfg.validateStatus)
          ? cfg.validateStatus : self._validateStatus;
        if (!validate(resp.status)) {
          var err = new Error('請求失敗，狀態碼 ' + resp.status +
            '（示意）');
          err.response = resp;
          err.config = cfg;
          throw err;
        }
        return resp;
      });
    }).then(function (resp) {
      return self.interceptors.response._run(resp);
    }, function (err) {
      // response 攔截器的 onRejected 有機會復原錯誤
      return self.interceptors.response._run(Promise.reject(err))
        .catch(function (e) { throw e; });
    });
  };
  ['get', 'delete', 'head'].forEach(function (method) {
    HttpClient.prototype[method] = function (url, config) {
      return this.request(Object.assign({}, config,
        { method: method, url: url }));
    };
  });
  ['post', 'put', 'patch'].forEach(function (method) {
    HttpClient.prototype[method] = function (url, data, config) {
      return this.request(Object.assign({}, config,
        { method: method, url: url, data: data }));
    };
  });
  function createHttpClient(server, opts) {
    return new HttpClient(server, opts);
  }

  /* ============================================================
   * testing — describe / it / expect（async 支援 + reporter）
   *
   *   var t = createTestRunner();
   *   t.describe('加法', function(){
   *     t.it('1+1=2', function(){ t.expect(1+1).toBe(2); });
   *     t.it('async', async function(){ … });
   *   });
   *   var summary = await t.run();   // {passed, failed, total, results, report()}
   * 每個 runner 獨立（不污染全域），方便 Lang 程式內嵌使用。
   * ============================================================ */

  function AssertionError(message) {
    this.name = 'AssertionError';
    this.message = message;
  }
  AssertionError.prototype = Object.create(Error.prototype);

  function fmtValue(v) {
    if (typeof v === 'string') return JSON.stringify(v);
    if (v === undefined) return 'undefined';
    try {
      var s = JSON.stringify(v);
      return s === undefined ? String(v) : s;
    } catch (e) { return String(v); }
  }
  function makeExpect(actual, negated) {
    function check(pass, message) {
      if (negated ? pass : !pass) {
        throw new AssertionError(
          (negated ? '（否定斷言失敗）' : '') + message);
      }
    }
    var matchers = {
      toBe: function (expected) {
        check(Object.is(actual, expected),
          '預期 ' + fmtValue(actual) + ' === ' + fmtValue(expected));
      },
      toEqual: function (expected) {
        check(deepEqual(actual, expected),
          '預期 ' + fmtValue(actual) + ' 深等於 ' + fmtValue(expected));
      },
      toBeTruthy: function () {
        check(!!actual, '預期 ' + fmtValue(actual) + ' 為 truthy');
      },
      toBeFalsy: function () {
        check(!actual, '預期 ' + fmtValue(actual) + ' 為 falsy');
      },
      toBeNull: function () {
        check(actual === null, '預期 ' + fmtValue(actual) + ' 為 null');
      },
      toBeUndefined: function () {
        check(actual === undefined,
          '預期 ' + fmtValue(actual) + ' 為 undefined');
      },
      toBeDefined: function () {
        check(actual !== undefined, '預期值已定義');
      },
      toContain: function (item) {
        var pass = false;
        if (typeof actual === 'string') pass = actual.indexOf(item) >= 0;
        else if (Array.isArray(actual)) {
          pass = actual.some(function (x) { return deepEqual(x, item); });
        }
        check(pass, '預期 ' + fmtValue(actual) + ' 包含 ' + fmtValue(item));
      },
      toHaveLength: function (n) {
        check(actual && actual.length === n,
          '預期長度 ' + n + '，實際 ' +
          (actual ? actual.length : fmtValue(actual)));
      },
      toBeGreaterThan: function (n) {
        check(actual > n, '預期 ' + actual + ' > ' + n);
      },
      toBeGreaterThanOrEqual: function (n) {
        check(actual >= n, '預期 ' + actual + ' >= ' + n);
      },
      toBeLessThan: function (n) {
        check(actual < n, '預期 ' + actual + ' < ' + n);
      },
      toBeLessThanOrEqual: function (n) {
        check(actual <= n, '預期 ' + actual + ' <= ' + n);
      },
      toBeCloseTo: function (expected, precision) {
        var p = precision === undefined ? 2 : precision;
        check(Math.abs(actual - expected) < Math.pow(10, -p) / 2,
          '預期 ' + actual + ' ≈ ' + expected + '（精度 ' + p + '）');
      },
      toMatch: function (pattern) {
        var re = pattern instanceof RegExp ? pattern : new RegExp(pattern);
        check(re.test(String(actual)),
          '預期 ' + fmtValue(actual) + ' 符合 ' + re);
      },
      toThrow: function (matcher) {
        assert(isFn(actual), 'toThrow 需要函數');
        var threw = false, err = null;
        try { actual(); } catch (e) { threw = true; err = e; }
        var pass = threw;
        if (pass && matcher !== undefined) {
          var msg = err && err.message ? err.message : String(err);
          pass = matcher instanceof RegExp
            ? matcher.test(msg)
            : msg.indexOf(String(matcher)) >= 0;
        }
        check(pass, threw
          ? '丟出的錯誤不符合預期：' + (err && err.message)
          : '預期函數丟出錯誤，但沒有');
      },
      toHaveProperty: function (key, value) {
        var has = actual !== null && actual !== undefined &&
          Object.prototype.hasOwnProperty.call(Object(actual), key);
        var pass = has &&
          (arguments.length < 2 || deepEqual(actual[key], value));
        check(pass, '預期物件有屬性 ' + key +
          (arguments.length >= 2 ? ' = ' + fmtValue(value) : ''));
      },
      toBeInstanceOf: function (ctor) {
        check(actual instanceof ctor,
          '預期為 ' + (ctor.name || '指定類別') + ' 的實例');
      }
    };
    Object.defineProperty(matchers, 'not', {
      get: function () { return makeExpect(actual, !negated); }
    });
    // async matcher：await expect(promise).resolves.toBe(x)
    Object.defineProperty(matchers, 'resolves', {
      get: function () {
        return {
          toBe: function (expected) {
            return Promise.resolve(actual).then(function (v) {
              makeExpect(v, negated).toBe(expected);
            });
          },
          toEqual: function (expected) {
            return Promise.resolve(actual).then(function (v) {
              makeExpect(v, negated).toEqual(expected);
            });
          }
        };
      }
    });
    Object.defineProperty(matchers, 'rejects', {
      get: function () {
        return {
          toThrow: function (matcher) {
            return Promise.resolve(actual).then(function () {
              throw new AssertionError('預期 Promise reject，但它 resolve 了');
            }, function (err) {
              if (matcher === undefined) return;
              var msg = err && err.message ? err.message : String(err);
              var pass = matcher instanceof RegExp
                ? matcher.test(msg)
                : msg.indexOf(String(matcher)) >= 0;
              if (!pass) {
                throw new AssertionError(
                  'reject 的錯誤不符合預期：' + msg);
              }
            });
          }
        };
      }
    });
    return matchers;
  }
  function expect(actual) { return makeExpect(actual, false); }

  function TestRunner() {
    this._suites = [];        // {name, tests:[], suites:[], hooks}
    this._stack = [];
    this._root = { name: '', tests: [], suites: [],
      beforeEach: [], afterEach: [], beforeAll: [], afterAll: [] };
    this._stack = [this._root];
  }
  TestRunner.prototype._current = function () {
    return this._stack[this._stack.length - 1];
  };
  TestRunner.prototype.describe = function (name, fn) {
    var suite = { name: name, tests: [], suites: [],
      beforeEach: [], afterEach: [], beforeAll: [], afterAll: [] };
    this._current().suites.push(suite);
    this._stack.push(suite);
    try { fn(); } finally { this._stack.pop(); }
    return this;
  };
  TestRunner.prototype.it = function (name, fn) {
    this._current().tests.push({ name: name, fn: fn, skip: !isFn(fn) });
    return this;
  };
  TestRunner.prototype.itSkip = function (name) {
    this._current().tests.push({ name: name, fn: null, skip: true });
    return this;
  };
  TestRunner.prototype.beforeEach = function (fn) {
    this._current().beforeEach.push(fn); return this;
  };
  TestRunner.prototype.afterEach = function (fn) {
    this._current().afterEach.push(fn); return this;
  };
  TestRunner.prototype.beforeAll = function (fn) {
    this._current().beforeAll.push(fn); return this;
  };
  TestRunner.prototype.afterAll = function (fn) {
    this._current().afterAll.push(fn); return this;
  };
  TestRunner.prototype.expect = expect;
  // run：依序執行（async 測試 await），回傳 summary
  TestRunner.prototype.run = function () {
    var results = [];
    var startedAt = nowMs();
    function runHooks(hooks) {
      return hooks.reduce(function (p, h) {
        return p.then(function () { return h(); });
      }, Promise.resolve());
    }
    function runSuite(suite, prefix, inherited) {
      var fullPrefix = prefix.concat(suite.name ? [suite.name] : []);
      var befores = inherited.beforeEach.concat(suite.beforeEach);
      var afters = suite.afterEach.concat(inherited.afterEach);
      var chain = runHooks(suite.beforeAll);
      suite.tests.forEach(function (test) {
        chain = chain.then(function () {
          var fullName = fullPrefix.concat([test.name]).join(' > ');
          if (test.skip) {
            results.push({ name: fullName, status: 'skipped', duration: 0 });
            return;
          }
          var t0 = nowMs();
          return runHooks(befores)
            .then(function () { return test.fn(); })
            .then(function () {
              results.push({ name: fullName, status: 'passed',
                duration: nowMs() - t0 });
            })
            .catch(function (err) {
              results.push({ name: fullName, status: 'failed',
                duration: nowMs() - t0,
                error: err && err.message ? err.message : String(err) });
            })
            .then(function () { return runHooks(afters).catch(function () {}); });
        });
      });
      suite.suites.forEach(function (child) {
        chain = chain.then(function () {
          return runSuite(child, fullPrefix,
            { beforeEach: befores, afterEach: afters });
        });
      });
      return chain.then(function () { return runHooks(suite.afterAll); });
    }
    return runSuite(this._root, [], { beforeEach: [], afterEach: [] })
      .then(function () {
        var passed = results.filter(function (r) {
          return r.status === 'passed';
        }).length;
        var failed = results.filter(function (r) {
          return r.status === 'failed';
        }).length;
        var skipped = results.filter(function (r) {
          return r.status === 'skipped';
        }).length;
        var summary = {
          total: results.length,
          passed: passed,
          failed: failed,
          skipped: skipped,
          duration: nowMs() - startedAt,
          results: results,
          ok: failed === 0
        };
        summary.report = function () {
          var lines = results.map(function (r) {
            var mark = r.status === 'passed' ? '✓'
              : r.status === 'failed' ? '✗' : '○';
            var line = mark + ' ' + r.name + ' (' + r.duration + 'ms)';
            if (r.error) line += '\n    ' + r.error;
            return line;
          });
          lines.push('—');
          lines.push('共 ' + summary.total + ' 項：通過 ' + passed +
            '、失敗 ' + failed + '、跳過 ' + skipped +
            '（' + summary.duration + 'ms）');
          return lines.join('\n');
        };
        return summary;
      });
  };
  function createTestRunner() { return new TestRunner(); }

  /* ============================================================
   * events — EventEmitter
   * on/once/off/emit；emit 回傳是否有監聽者；'*' 萬用監聽；
   * listener 丟錯不影響其他 listener（收集後以 onError 回報，
   * 預設 console.error 守衛）。
   * ============================================================ */

  function EventEmitter(opts) {
    opts = opts || {};
    this._listeners = new Map();   // event -> [{fn, once}]
    this._maxListeners = opts.maxListeners || 0;  // 0 = 不限
    this._onError = isFn(opts.onError) ? opts.onError : null;
  }
  EventEmitter.prototype.on = function (event, fn) {
    assert(isFn(fn), 'EventEmitter.on 需要函數');
    if (!this._listeners.has(event)) this._listeners.set(event, []);
    var list = this._listeners.get(event);
    list.push({ fn: fn, once: false });
    if (this._maxListeners && list.length > this._maxListeners &&
        typeof console !== 'undefined' && console.warn) {
      console.warn('[EventEmitter] 事件 ' + event + ' 監聽者超過 ' +
        this._maxListeners + '，可能有洩漏');
    }
    var self = this;
    return function unsubscribe() { self.off(event, fn); };
  };
  EventEmitter.prototype.once = function (event, fn) {
    assert(isFn(fn), 'EventEmitter.once 需要函數');
    if (!this._listeners.has(event)) this._listeners.set(event, []);
    this._listeners.get(event).push({ fn: fn, once: true });
    var self = this;
    return function unsubscribe() { self.off(event, fn); };
  };
  EventEmitter.prototype.off = function (event, fn) {
    if (!this._listeners.has(event)) return this;
    if (!fn) { this._listeners.delete(event); return this; }
    var list = this._listeners.get(event).filter(function (e) {
      return e.fn !== fn;
    });
    if (list.length) this._listeners.set(event, list);
    else this._listeners.delete(event);
    return this;
  };
  EventEmitter.prototype.removeAllListeners = function (event) {
    if (event === undefined) this._listeners.clear();
    else this._listeners.delete(event);
    return this;
  };
  EventEmitter.prototype.listenerCount = function (event) {
    var list = this._listeners.get(event);
    return list ? list.length : 0;
  };
  EventEmitter.prototype.eventNames = function () {
    return Array.from(this._listeners.keys());
  };
  EventEmitter.prototype.emit = function (event) {
    var args = Array.prototype.slice.call(arguments, 1);
    var targets = [];
    var direct = this._listeners.get(event);
    if (direct) targets = targets.concat(direct);
    if (event !== '*') {
      var wild = this._listeners.get('*');
      if (wild) {
        // 萬用監聽者第一個參數收到事件名
        wild.forEach(function (e) {
          targets.push({ fn: e.fn, once: e.once, wildcard: true, event: '*' });
        });
      }
    }
    if (!targets.length) return false;
    var self = this;
    // 先移除 once（避免 handler 內重入 emit 造成無限遞迴）
    targets.forEach(function (e) {
      if (e.once) self.off(e.wildcard ? '*' : event, e.fn);
    });
    targets.forEach(function (e) {
      try {
        if (e.wildcard) e.fn.apply(self, [event].concat(args));
        else e.fn.apply(self, args);
      } catch (err) {
        if (self._onError) self._onError(err, event);
        else if (typeof console !== 'undefined' && console.error) {
          console.error('[EventEmitter] ' + event + ' 監聽者錯誤:', err);
        }
      }
    });
    return true;
  };
  // waitFor：回傳 Promise，事件觸發時 resolve 參數陣列；timeout 逾時 reject
  EventEmitter.prototype.waitFor = function (event, timeout) {
    var self = this;
    return new Promise(function (resolve, reject) {
      var timer = null;
      var off = self.once(event, function () {
        if (timer) clearTimeout(timer);
        resolve(Array.prototype.slice.call(arguments));
      });
      if (timeout) {
        timer = setTimeout(function () {
          off();
          reject(new Error('等待事件 ' + event + ' 逾時（' + timeout + 'ms）'));
        }, timeout);
      }
    });
  };

  /* ============================================================
   * events — StateMachine（有限狀態機）
   *
   *   var sm = new StateMachine({
   *     initial: 'idle',
   *     context: { retries: 0 },
   *     states: {
   *       idle:    { on: { START: 'running' } },
   *       running: { on: { DONE: 'idle',
   *                        FAIL: { target:'error',
   *                                guard:function(ctx){…},
   *                                action:function(ctx,payload){…} } } },
   *       error:   { on: { RESET: 'idle' } }
   *     },
   *     onTransition: function(from, event, to) {}
   *   });
   *   sm.send('START'); sm.state; sm.can('DONE'); sm.history();
   * guard 回傳 false 時轉移被拒（send 回傳 false，不丟錯）；
   * 未定義的事件同樣回傳 false。history 記錄成功轉移。
   * ============================================================ */

  function StateMachine(config) {
    assert(config && config.states && config.initial,
      'StateMachine 需要 initial 與 states');
    assert(config.states[config.initial],
      'StateMachine initial 狀態不存在：' + config.initial);
    this._states = config.states;
    this._state = config.initial;
    this.context = config.context || {};
    this._onTransition = isFn(config.onTransition)
      ? config.onTransition : null;
    this._history = [];
    this._maxHistory = config.maxHistory || 100;
    this._emitter = new EventEmitter();
    var initDef = this._states[this._state];
    if (initDef && isFn(initDef.entry)) {
      initDef.entry(this.context, undefined);
    }
  }
  Object.defineProperty(StateMachine.prototype, 'state', {
    get: function () { return this._state; }
  });
  StateMachine.prototype._transitionDef = function (event) {
    var def = this._states[this._state];
    if (!def || !def.on) return null;
    var t = def.on[event];
    if (t === undefined) return null;
    return typeof t === 'string' ? { target: t } : t;
  };
  StateMachine.prototype.can = function (event, payload) {
    var t = this._transitionDef(event);
    if (!t) return false;
    if (isFn(t.guard) && !t.guard(this.context, payload)) return false;
    return true;
  };
  StateMachine.prototype.send = function (event, payload) {
    var t = this._transitionDef(event);
    if (!t) return false;
    if (isFn(t.guard) && !t.guard(this.context, payload)) return false;
    assert(this._states[t.target],
      'StateMachine 目標狀態不存在：' + t.target);
    var from = this._state;
    var fromDef = this._states[from];
    if (fromDef && isFn(fromDef.exit)) fromDef.exit(this.context, payload);
    if (isFn(t.action)) t.action(this.context, payload);
    this._state = t.target;
    var toDef = this._states[t.target];
    if (toDef && isFn(toDef.entry)) toDef.entry(this.context, payload);
    var record = { from: from, event: event, to: t.target, at: nowMs() };
    this._history.push(record);
    if (this._history.length > this._maxHistory) this._history.shift();
    if (this._onTransition) this._onTransition(from, event, t.target, payload);
    this._emitter.emit('transition', record);
    this._emitter.emit('enter:' + t.target, record);
    return true;
  };
  StateMachine.prototype.matches = function (state) {
    return this._state === state;
  };
  StateMachine.prototype.history = function () {
    return this._history.slice();
  };
  StateMachine.prototype.onTransition = function (fn) {
    return this._emitter.on('transition', fn);
  };
  StateMachine.prototype.reset = function (state) {
    var target = state || Object.keys(this._states)[0];
    assert(this._states[target], 'StateMachine reset 目標不存在：' + target);
    this._state = target;
    this._history = [];
    return this;
  };

  /* ============================================================
   * events — TaskQueue（並發限制的 async 工作佇列）
   * add(fn, priority) 回傳 Promise；同時執行數不超過 concurrency；
   * 優先權數字越小越先（同優先權 FIFO）。支援 pause/resume、
   * onIdle、stats。任務丟錯只 reject 該任務，不影響佇列。
   * ============================================================ */

  function TaskQueue(opts) {
    opts = opts || {};
    this.concurrency = Math.max(1, opts.concurrency || 1);
    this._pending = new PriorityQueue();
    this._running = 0;
    this._paused = false;
    this._idleWaiters = [];
    this._stats = { added: 0, completed: 0, failed: 0 };
    this._emitter = new EventEmitter();
  }
  Object.defineProperty(TaskQueue.prototype, 'size', {
    get: function () { return this._pending.size; }
  });
  Object.defineProperty(TaskQueue.prototype, 'running', {
    get: function () { return this._running; }
  });
  Object.defineProperty(TaskQueue.prototype, 'isPaused', {
    get: function () { return this._paused; }
  });
  TaskQueue.prototype.add = function (fn, priority) {
    assert(isFn(fn), 'TaskQueue.add 需要函數');
    var self = this;
    this._stats.added++;
    return new Promise(function (resolve, reject) {
      self._pending.enqueue(
        { fn: fn, resolve: resolve, reject: reject },
        priority === undefined ? 0 : priority);
      self._pump();
    });
  };
  TaskQueue.prototype._pump = function () {
    var self = this;
    while (!this._paused && this._running < this.concurrency &&
           !this._pending.isEmpty) {
      var task = this._pending.dequeue();
      this._running++;
      Promise.resolve()
        .then(task.fn)
        .then(function (result) {
          self._stats.completed++;
          task.resolve(result);
        })
        .catch(function (err) {
          self._stats.failed++;
          task.reject(err);
        })
        .then(function () {
          self._running--;
          self._pump();
          self._checkIdle();
        });
    }
  };
  TaskQueue.prototype._checkIdle = function () {
    if (this._running === 0 && this._pending.isEmpty) {
      var waiters = this._idleWaiters;
      this._idleWaiters = [];
      waiters.forEach(function (resolve) { resolve(); });
      this._emitter.emit('idle');
    }
  };
  // onIdle：佇列清空且無執行中任務時 resolve（已閒置則立即 resolve）
  TaskQueue.prototype.onIdle = function () {
    if (this._running === 0 && this._pending.isEmpty) {
      return Promise.resolve();
    }
    var self = this;
    return new Promise(function (resolve) {
      self._idleWaiters.push(resolve);
    });
  };
  TaskQueue.prototype.pause = function () {
    this._paused = true;
    return this;
  };
  TaskQueue.prototype.resume = function () {
    this._paused = false;
    this._pump();
    return this;
  };
  // 清除尚未開始的任務（以 Error reject）；回傳清除數
  TaskQueue.prototype.clear = function () {
    var n = 0;
    while (!this._pending.isEmpty) {
      var task = this._pending.dequeue();
      task.reject(new Error('任務已被清除（TaskQueue.clear）'));
      n++;
    }
    this._checkIdle();
    return n;
  };
  TaskQueue.prototype.stats = function () {
    return {
      added: this._stats.added,
      completed: this._stats.completed,
      failed: this._stats.failed,
      running: this._running,
      pending: this._pending.size,
      concurrency: this.concurrency
    };
  };
  TaskQueue.prototype.on = function (event, fn) {
    return this._emitter.on(event, fn);
  };

  /* ============================================================
   * events — Result / Option（函數式錯誤與可空值處理）
   *
   *   var r = Result.ok(42).map(function(x){ return x+1; })
   *     .andThen(function(x){ return Result.ok(x*2); });
   *   r.unwrapOr(0); r.isOk; r.match({ok:fn, err:fn});
   *   Result.try(function(){ return JSON.parse(s); });
   *
   *   var o = Option.some(5).filter(function(x){return x>0;})
   *     .map(function(x){ return x*2; });
   *   o.unwrapOr(0); Option.fromNullable(null) -> None
   * ============================================================ */

  function Result(isOk, value, error) {
    this.isOk = isOk;
    this.isErr = !isOk;
    this._value = value;
    this._error = error;
  }
  Result.ok = function (value) { return new Result(true, value, undefined); };
  Result.err = function (error) { return new Result(false, undefined, error); };
  Result.try = function (fn) {
    try { return Result.ok(fn()); }
    catch (e) { return Result.err(e); }
  };
  Result.prototype.map = function (fn) {
    return this.isOk ? Result.try(function () { return fn(this._value); }.bind(this))
      : this;
  };
  Result.prototype.mapErr = function (fn) {
    return this.isErr ? Result.err(fn(this._error)) : this;
  };
  Result.prototype.andThen = function (fn) {
    if (this.isErr) return this;
    var r = fn(this._value);
    assert(r instanceof Result, 'Result.andThen 回呼必須回傳 Result');
    return r;
  };
  Result.prototype.orElse = function (fn) {
    if (this.isOk) return this;
    var r = fn(this._error);
    assert(r instanceof Result, 'Result.orElse 回呼必須回傳 Result');
    return r;
  };
  Result.prototype.unwrap = function () {
    if (this.isErr) {
      throw this._error instanceof Error
        ? this._error
        : new Error('Result.unwrap 對 Err 呼叫：' + fmtValue(this._error));
    }
    return this._value;
  };
  Result.prototype.unwrapOr = function (fallback) {
    return this.isOk ? this._value : fallback;
  };
  Result.prototype.unwrapOrElse = function (fn) {
    return this.isOk ? this._value : fn(this._error);
  };
  Result.prototype.expect = function (message) {
    if (this.isErr) throw new Error(message);
    return this._value;
  };
  Result.prototype.match = function (handlers) {
    return this.isOk ? handlers.ok(this._value) : handlers.err(this._error);
  };
  Result.prototype.toOption = function () {
    return this.isOk ? Option.some(this._value) : Option.none();
  };
  Result.prototype.toString = function () {
    return this.isOk
      ? 'Ok(' + fmtValue(this._value) + ')'
      : 'Err(' + fmtValue(this._error && this._error.message
          ? this._error.message : this._error) + ')';
  };
  // all：全部 Ok 才 Ok（值陣列）；任一 Err 立即回傳該 Err
  Result.all = function (results) {
    var values = [];
    for (var i = 0; i < results.length; i++) {
      if (results[i].isErr) return results[i];
      values.push(results[i]._value);
    }
    return Result.ok(values);
  };

  function Option(isSome, value) {
    this.isSome = isSome;
    this.isNone = !isSome;
    this._value = value;
  }
  Option.some = function (value) { return new Option(true, value); };
  Option.none = function () { return new Option(false, undefined); };
  Option.fromNullable = function (value) {
    return value === null || value === undefined
      ? Option.none() : Option.some(value);
  };
  Option.prototype.map = function (fn) {
    return this.isSome ? Option.some(fn(this._value)) : this;
  };
  Option.prototype.andThen = function (fn) {
    if (this.isNone) return this;
    var r = fn(this._value);
    assert(r instanceof Option, 'Option.andThen 回呼必須回傳 Option');
    return r;
  };
  Option.prototype.filter = function (pred) {
    return this.isSome && pred(this._value) ? this : Option.none();
  };
  Option.prototype.orElse = function (fn) {
    return this.isSome ? this : fn();
  };
  Option.prototype.unwrap = function () {
    if (this.isNone) throw new Error('Option.unwrap 對 None 呼叫');
    return this._value;
  };
  Option.prototype.unwrapOr = function (fallback) {
    return this.isSome ? this._value : fallback;
  };
  Option.prototype.unwrapOrElse = function (fn) {
    return this.isSome ? this._value : fn();
  };
  Option.prototype.match = function (handlers) {
    return this.isSome ? handlers.some(this._value) : handlers.none();
  };
  Option.prototype.toResult = function (error) {
    return this.isSome ? Result.ok(this._value) : Result.err(error);
  };
  Option.prototype.toString = function () {
    return this.isSome ? 'Some(' + fmtValue(this._value) + ')' : 'None';
  };

  /* ============================================================
   * 匯出：KOS.lang2.stdlib（分組 + 扁平別名）
   * ============================================================ */

  var collections = {
    Deque: Deque, Heap: Heap, PriorityQueue: PriorityQueue,
    BST: BST, AVLTree: AVLTree, Trie: Trie, Graph: Graph,
    UnionFind: UnionFind, LRUCache: LRUCache, RingBuffer: RingBuffer,
    BitSet: BitSet, SortedList: SortedList
  };
  var functional = {
    pipe: pipe, compose: compose, curry: curry, partial: partial,
    memoize: memoize, debounce: debounce, throttle: throttle,
    once: once, identity: identity, constant: constant, flip: flip,
    retry: retry, groupBy: groupBy, chunk: chunk, zip: zip,
    unique: unique, range: range, Seq: Seq
  };
  var datetime = {
    parse: parseDate, format: formatDate, add: addDate, diff: diffDate,
    startOfDay: startOfDay, isWeekend: isWeekend,
    isBusinessDay: isBusinessDay, addBusinessDays: addBusinessDays,
    businessDaysBetween: businessDaysBetween,
    relativeTime: relativeTime, calendarMonth: calendarMonth,
    daysInMonth: daysInMonth, isLeapYear: isLeapYear, ageOn: ageOn,
    WEEKDAYS_ZH: WEEKDAYS_ZH, MONTHS_ZH: MONTHS_ZH
  };
  var stats = {
    sum: sum, mean: mean, median: median, mode: mode,
    quantile: quantile, variance: variance, stdev: stdev,
    min: minOf, max: maxOf, describe: describe,
    covariance: covariance, correlation: correlation,
    linearRegression: linearRegression, histogram: histogram,
    zScores: zScores, outliers: outliers
  };
  var stringUtils = {
    slugify: slugify, levenshtein: levenshtein, similarity: similarity,
    closestMatch: closestMatch, diffLines: diffLines,
    formatDiff: formatDiff, wrap: wrapText, displayWidth: displayWidth,
    escapeHtml: escapeHtml, truncate: truncate, titleCase: titleCase,
    camelCase: camelCase, snakeCase: snakeCase, padCenter: padCenter,
    textTable: textTable, compileTemplate: compileTemplate,
    renderTemplate: renderTemplate
  };
  var validation = {
    validate: validate, assertValid: assertValid
  };
  var orm = {
    createDatabase: createDatabase, defineModel: defineModel,
    Database: Database, Model: Model, QueryBuilder: QueryBuilder,
    MemoryAdapter: MemoryAdapter, VfsAdapter: VfsAdapter,
    get defaultDb() { return defaultDb; }
  };
  var http = {
    // ⚠️ 模擬（示意）：不發真實網路請求
    simulated: true,
    createFakeServer: createFakeServer, FakeServer: FakeServer,
    createHttpClient: createHttpClient, HttpClient: HttpClient,
    parseQueryString: parseQueryString,
    buildQueryString: buildQueryString,
    STATUS_TEXT: STATUS_TEXT
  };
  var testing = {
    createTestRunner: createTestRunner, TestRunner: TestRunner,
    expect: expect, AssertionError: AssertionError
  };
  var events = {
    EventEmitter: EventEmitter, StateMachine: StateMachine,
    TaskQueue: TaskQueue, Result: Result, Option: Option
  };

  KOS.lang2 = KOS.lang2 || {};
  KOS.lang2.stdlib = {
    version: '2.0.0',
    collections: collections,
    functional: functional,
    datetime: datetime,
    stats: stats,
    string: stringUtils,
    validation: validation,
    orm: orm,
    http: http,
    testing: testing,
    events: events,
    // 扁平別名（方便 Lang 程式直接取用）
    Deque: Deque, Heap: Heap, PriorityQueue: PriorityQueue,
    BST: BST, AVLTree: AVLTree, Trie: Trie, Graph: Graph,
    UnionFind: UnionFind, LRUCache: LRUCache, RingBuffer: RingBuffer,
    BitSet: BitSet, SortedList: SortedList,
    pipe: pipe, compose: compose, curry: curry, memoize: memoize,
    debounce: debounce, throttle: throttle, Seq: Seq,
    EventEmitter: EventEmitter, StateMachine: StateMachine,
    TaskQueue: TaskQueue, Result: Result, Option: Option,
    expect: expect, createTestRunner: createTestRunner,
    createDatabase: createDatabase, defineModel: defineModel,
    createFakeServer: createFakeServer,
    createHttpClient: createHttpClient,
    validate: validate, renderTemplate: renderTemplate,
    deepClone: deepClone, deepEqual: deepEqual
  };
})();
