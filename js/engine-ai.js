globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.engine = KOS.engine || {};
  var E = KOS.engine;

  /* ================================================================
   * WhiskyBoss Engine — AI 模組（純邏輯，無 DOM）
   * 內容：格子尋路（A* / Dijkstra / BFS / 流場）、視線判定、
   *       Steering 行為與群聚、有限狀態機、行為樹、效用 AI、
   *       感知系統、目標選擇／隊形／影響力地圖、GOAP 規劃。
   * 座標約定：格子座標為整數 {x, y}，x 向右、y 向下；
   *           世界座標為浮點 {x, y}。角度以弧度計，0 為 +x 方向。
   * ================================================================ */

  /* ---------------- 基礎數學（優先借用 engine.math，否則本地後備） ---------------- */

  var M = (E.math && typeof E.math.clamp === 'function') ? E.math : null;

  function clamp(v, lo, hi) {
    if (M) return M.clamp(v, lo, hi);
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  function lerp(a, b, t) {
    if (M && typeof M.lerp === 'function') return M.lerp(a, b, t);
    return a + (b - a) * t;
  }

  function isFiniteNumber(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function sign(v) {
    if (v > 0) return 1;
    if (v < 0) return -1;
    return 0;
  }

  /* 可重現的偽隨機數（mulberry32），讓 wander / 測試可固定種子 */
  function createRng(seed) {
    var state = (seed >>> 0) || 0x9e3779b9;
    function next() {
      state = (state + 0x6d2b79f5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    next.range = function (lo, hi) { return lo + next() * (hi - lo); };
    next.int = function (lo, hi) { return lo + Math.floor(next() * (hi - lo + 1)); };
    next.pick = function (arr) { return arr[Math.floor(next() * arr.length)]; };
    next.reseed = function (s) { state = (s >>> 0) || 0x9e3779b9; };
    return next;
  }

  var defaultRng = createRng(1337);

  /* ---------------- 二維向量工具（皆回傳新物件，不改動輸入） ---------------- */

  function vec(x, y) {
    return { x: x || 0, y: y || 0 };
  }

  function vecAdd(a, b) { return { x: a.x + b.x, y: a.y + b.y }; }
  function vecSub(a, b) { return { x: a.x - b.x, y: a.y - b.y }; }
  function vecScale(a, s) { return { x: a.x * s, y: a.y * s }; }
  function vecNeg(a) { return { x: -a.x, y: -a.y }; }
  function vecDot(a, b) { return a.x * b.x + a.y * b.y; }
  function vecCross(a, b) { return a.x * b.y - a.y * b.x; }
  function vecLenSq(a) { return a.x * a.x + a.y * a.y; }
  function vecLen(a) { return Math.sqrt(vecLenSq(a)); }
  function vecDist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
  function vecDistSq(a, b) {
    var dx = a.x - b.x;
    var dy = a.y - b.y;
    return dx * dx + dy * dy;
  }

  function vecNorm(a) {
    var len = vecLen(a);
    if (len < 1e-9) return { x: 0, y: 0 };
    return { x: a.x / len, y: a.y / len };
  }

  function vecTruncate(a, maxLen) {
    var lenSq = vecLenSq(a);
    if (lenSq <= maxLen * maxLen) return { x: a.x, y: a.y };
    var len = Math.sqrt(lenSq);
    if (len < 1e-9) return { x: 0, y: 0 };
    var s = maxLen / len;
    return { x: a.x * s, y: a.y * s };
  }

  function vecPerp(a) {
    /* 逆時針垂直向量 */
    return { x: -a.y, y: a.x };
  }

  function vecFromAngle(angle, len) {
    var l = (len === undefined) ? 1 : len;
    return { x: Math.cos(angle) * l, y: Math.sin(angle) * l };
  }

  function vecAngle(a) {
    return Math.atan2(a.y, a.x);
  }

  function angleDiff(a, b) {
    /* 回傳 a-b 正規化到 [-PI, PI] */
    var d = a - b;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  function vecRotate(a, angle) {
    var c = Math.cos(angle);
    var s = Math.sin(angle);
    return { x: a.x * c - a.y * s, y: a.x * s + a.y * c };
  }

  function vecLerp(a, b, t) {
    return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
  }

  function vecReflect(a, normal) {
    var d = 2 * vecDot(a, normal);
    return { x: a.x - d * normal.x, y: a.y - d * normal.y };
  }

  /* 點到線段最近點，回傳 {point, t, dist}，t 為 0..1 參數 */
  function closestPointOnSegment(p, a, b) {
    var abx = b.x - a.x;
    var aby = b.y - a.y;
    var lenSq = abx * abx + aby * aby;
    var t = 0;
    if (lenSq > 1e-12) {
      t = ((p.x - a.x) * abx + (p.y - a.y) * aby) / lenSq;
      t = clamp(t, 0, 1);
    }
    var point = { x: a.x + abx * t, y: a.y + aby * t };
    return { point: point, t: t, dist: vecDist(p, point) };
  }

  /* 從 agent 物件取出位置：支援 {pos}、{position}、{x,y} 三種形狀 */
  function agentPos(agent) {
    if (!agent) return { x: 0, y: 0 };
    if (agent.pos) return agent.pos;
    if (agent.position) return agent.position;
    return { x: agent.x || 0, y: agent.y || 0 };
  }

  function agentVel(agent) {
    if (!agent) return { x: 0, y: 0 };
    if (agent.vel) return agent.vel;
    if (agent.velocity) return agent.velocity;
    return { x: agent.vx || 0, y: agent.vy || 0 };
  }

  function agentMaxSpeed(agent, fallback) {
    if (agent && isFiniteNumber(agent.maxSpeed)) return agent.maxSpeed;
    return (fallback === undefined) ? 100 : fallback;
  }

  function agentMaxForce(agent, fallback) {
    if (agent && isFiniteNumber(agent.maxForce)) return agent.maxForce;
    return (fallback === undefined) ? 400 : fallback;
  }

  function targetPoint(target) {
    if (!target) return { x: 0, y: 0 };
    if (isFiniteNumber(target.x) && isFiniteNumber(target.y) &&
        !target.pos && !target.position) {
      return { x: target.x, y: target.y };
    }
    return agentPos(target);
  }

  /* ================================================================
   * Grid：可行走層 + 移動成本層
   * ================================================================ */

  var DIR4 = [
    { x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }
  ];
  var DIR8 = [
    { x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 },
    { x: 1, y: 1 }, { x: 1, y: -1 }, { x: -1, y: 1 }, { x: -1, y: -1 }
  ];
  var SQRT2 = Math.SQRT2;

  function Grid(width, height, options) {
    options = options || {};
    if (!(width > 0) || !(height > 0)) {
      throw new RangeError('Grid 寬高必須為正整數');
    }
    this.width = Math.floor(width);
    this.height = Math.floor(height);
    this.cellSize = options.cellSize || 1;
    this.originX = options.originX || 0;
    this.originY = options.originY || 0;
    var n = this.width * this.height;
    this.walkable = new Uint8Array(n);
    this.cost = new Float64Array(n);
    var defaultWalkable = options.defaultWalkable === false ? 0 : 1;
    var defaultCost = isFiniteNumber(options.defaultCost) ? options.defaultCost : 1;
    for (var i = 0; i < n; i++) {
      this.walkable[i] = defaultWalkable;
      this.cost[i] = defaultCost;
    }
    /* version 在每次修改時遞增，供路徑快取失效判斷 */
    this.version = 0;
  }

  Grid.prototype.inBounds = function (x, y) {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  };

  Grid.prototype.index = function (x, y) {
    return y * this.width + x;
  };

  Grid.prototype.coords = function (index) {
    return { x: index % this.width, y: Math.floor(index / this.width) };
  };

  Grid.prototype.isWalkable = function (x, y) {
    if (!this.inBounds(x, y)) return false;
    return this.walkable[this.index(x, y)] === 1;
  };

  Grid.prototype.getCost = function (x, y) {
    if (!this.inBounds(x, y)) return Infinity;
    return this.cost[this.index(x, y)];
  };

  Grid.prototype.setWalkable = function (x, y, walkable) {
    if (!this.inBounds(x, y)) return false;
    var idx = this.index(x, y);
    var value = walkable ? 1 : 0;
    if (this.walkable[idx] !== value) {
      this.walkable[idx] = value;
      this.version++;
    }
    return true;
  };

  Grid.prototype.setCost = function (x, y, cost) {
    if (!this.inBounds(x, y)) return false;
    if (!isFiniteNumber(cost) || cost <= 0) {
      throw new RangeError('格子成本必須為正數');
    }
    var idx = this.index(x, y);
    if (this.cost[idx] !== cost) {
      this.cost[idx] = cost;
      this.version++;
    }
    return true;
  };

  Grid.prototype.setCell = function (x, y, walkable, cost) {
    var ok = this.setWalkable(x, y, walkable);
    if (ok && cost !== undefined) this.setCost(x, y, cost);
    return ok;
  };

  Grid.prototype.fillRect = function (x, y, w, h, walkable, cost) {
    var changed = 0;
    for (var yy = y; yy < y + h; yy++) {
      for (var xx = x; xx < x + w; xx++) {
        if (this.inBounds(xx, yy)) {
          if (this.setCell(xx, yy, walkable, cost)) changed++;
        }
      }
    }
    return changed;
  };

  Grid.prototype.fillAll = function (walkable, cost) {
    return this.fillRect(0, 0, this.width, this.height, walkable, cost);
  };

  Grid.prototype.setBorderWalls = function () {
    var x;
    var y;
    for (x = 0; x < this.width; x++) {
      this.setWalkable(x, 0, false);
      this.setWalkable(x, this.height - 1, false);
    }
    for (y = 0; y < this.height; y++) {
      this.setWalkable(0, y, false);
      this.setWalkable(this.width - 1, y, false);
    }
    return this;
  };

  Grid.prototype.clone = function () {
    var copy = new Grid(this.width, this.height, {
      cellSize: this.cellSize,
      originX: this.originX,
      originY: this.originY
    });
    copy.walkable.set(this.walkable);
    copy.cost.set(this.cost);
    copy.version = this.version;
    return copy;
  };

  Grid.prototype.countWalkable = function () {
    var count = 0;
    for (var i = 0; i < this.walkable.length; i++) {
      if (this.walkable[i] === 1) count++;
    }
    return count;
  };

  /* 世界座標 -> 格子座標 */
  Grid.prototype.worldToCell = function (wx, wy) {
    return {
      x: Math.floor((wx - this.originX) / this.cellSize),
      y: Math.floor((wy - this.originY) / this.cellSize)
    };
  };

  /* 格子座標 -> 世界座標（格子中心） */
  Grid.prototype.cellToWorld = function (cx, cy) {
    return {
      x: this.originX + (cx + 0.5) * this.cellSize,
      y: this.originY + (cy + 0.5) * this.cellSize
    };
  };

  Grid.prototype.isWalkableWorld = function (wx, wy) {
    var cell = this.worldToCell(wx, wy);
    return this.isWalkable(cell.x, cell.y);
  };

  /*
   * 列出鄰居格。diagonal=true 時含斜向；
   * preventCornerCut=true 時斜向移動要求兩側正交格皆可走，
   * 避免單位「穿牆角」。
   * 回傳 [{x, y, index, stepCost}]，stepCost 已含地形倍率。
   */
  Grid.prototype.neighbors = function (x, y, diagonal, preventCornerCut) {
    var result = [];
    var dirs = diagonal ? DIR8 : DIR4;
    for (var i = 0; i < dirs.length; i++) {
      var dx = dirs[i].x;
      var dy = dirs[i].y;
      var nx = x + dx;
      var ny = y + dy;
      if (!this.isWalkable(nx, ny)) continue;
      var isDiagonal = dx !== 0 && dy !== 0;
      if (isDiagonal && preventCornerCut !== false) {
        if (!this.isWalkable(x + dx, y)) continue;
        if (!this.isWalkable(x, y + dy)) continue;
      }
      var base = isDiagonal ? SQRT2 : 1;
      result.push({
        x: nx,
        y: ny,
        index: this.index(nx, ny),
        stepCost: base * this.cost[this.index(nx, ny)]
      });
    }
    return result;
  };

  /* 找最近的可行走格（螺旋式 BFS 擴散），找不到回傳 null */
  Grid.prototype.nearestWalkable = function (x, y, maxRadius) {
    if (this.isWalkable(x, y)) return { x: x, y: y };
    var limit = (maxRadius === undefined) ? Math.max(this.width, this.height) : maxRadius;
    var visited = {};
    var queue = [{ x: x, y: y, d: 0 }];
    visited[x + ',' + y] = true;
    var head = 0;
    while (head < queue.length) {
      var cur = queue[head++];
      if (cur.d >= limit) continue;
      for (var i = 0; i < DIR8.length; i++) {
        var nx = cur.x + DIR8[i].x;
        var ny = cur.y + DIR8[i].y;
        var key = nx + ',' + ny;
        if (visited[key]) continue;
        visited[key] = true;
        if (this.isWalkable(nx, ny)) return { x: nx, y: ny };
        if (this.inBounds(nx, ny)) queue.push({ x: nx, y: ny, d: cur.d + 1 });
      }
    }
    return null;
  };

  /*
   * 由 ASCII 地圖建立 Grid。
   * 預設圖例：'#' 牆、'.' 地板(cost 1)、',' 泥地(cost 2)、
   * '~' 水(cost 4)、'^' 山(cost 6)、' ' 牆。
   * options.legend 可覆寫：{字元: {walkable, cost}} 或 {字元: cost數字}。
   */
  Grid.fromASCII = function (rows, options) {
    options = options || {};
    if (!rows || rows.length === 0) throw new RangeError('ASCII 地圖不可為空');
    var height = rows.length;
    var width = 0;
    var r;
    for (r = 0; r < height; r++) width = Math.max(width, rows[r].length);
    var legend = {
      '#': { walkable: false, cost: 1 },
      ' ': { walkable: false, cost: 1 },
      '.': { walkable: true, cost: 1 },
      ',': { walkable: true, cost: 2 },
      '~': { walkable: true, cost: 4 },
      '^': { walkable: true, cost: 6 },
      'S': { walkable: true, cost: 1 },
      'G': { walkable: true, cost: 1 }
    };
    if (options.legend) {
      for (var key in options.legend) {
        if (Object.prototype.hasOwnProperty.call(options.legend, key)) {
          var entry = options.legend[key];
          legend[key] = isFiniteNumber(entry)
            ? { walkable: true, cost: entry }
            : entry;
        }
      }
    }
    var grid = new Grid(width, height, options);
    grid.markers = {};
    for (var y = 0; y < height; y++) {
      var row = rows[y];
      for (var x = 0; x < width; x++) {
        var ch = x < row.length ? row.charAt(x) : '#';
        var cell = legend[ch] || { walkable: true, cost: 1 };
        grid.walkable[grid.index(x, y)] = cell.walkable ? 1 : 0;
        grid.cost[grid.index(x, y)] = cell.cost || 1;
        if (ch === 'S' || ch === 'G' || options.collectMarkers) {
          if (!grid.markers[ch]) grid.markers[ch] = [];
          grid.markers[ch].push({ x: x, y: y });
        }
      }
    }
    grid.version = 1;
    return grid;
  };

  Grid.prototype.toASCII = function () {
    var lines = [];
    for (var y = 0; y < this.height; y++) {
      var line = '';
      for (var x = 0; x < this.width; x++) {
        if (!this.isWalkable(x, y)) line += '#';
        else if (this.getCost(x, y) >= 5) line += '^';
        else if (this.getCost(x, y) >= 3) line += '~';
        else if (this.getCost(x, y) > 1) line += ',';
        else line += '.';
      }
      lines.push(line);
    }
    return lines;
  };

  /* ---------------- 啟發函數 ---------------- */

  var heuristics = {
    manhattan: function (dx, dy) {
      return Math.abs(dx) + Math.abs(dy);
    },
    octile: function (dx, dy) {
      var ax = Math.abs(dx);
      var ay = Math.abs(dy);
      var min = Math.min(ax, ay);
      var max = Math.max(ax, ay);
      return max + (SQRT2 - 1) * min;
    },
    euclidean: function (dx, dy) {
      return Math.hypot(dx, dy);
    },
    chebyshev: function (dx, dy) {
      return Math.max(Math.abs(dx), Math.abs(dy));
    },
    zero: function () { return 0; }
  };

  function resolveHeuristic(name, diagonal) {
    if (typeof name === 'function') return name;
    if (name && heuristics[name]) return heuristics[name];
    return diagonal ? heuristics.octile : heuristics.manhattan;
  }

  /* ---------------- 二元最小堆（A* / Dijkstra 共用） ---------------- */

  function MinHeap() {
    this.items = [];
    this.priorities = [];
  }

  MinHeap.prototype.size = function () { return this.items.length; };
  MinHeap.prototype.isEmpty = function () { return this.items.length === 0; };

  MinHeap.prototype.push = function (item, priority) {
    this.items.push(item);
    this.priorities.push(priority);
    var i = this.items.length - 1;
    while (i > 0) {
      var parent = (i - 1) >> 1;
      if (this.priorities[parent] <= this.priorities[i]) break;
      this._swap(i, parent);
      i = parent;
    }
  };

  MinHeap.prototype.pop = function () {
    var top = this.items[0];
    var lastItem = this.items.pop();
    var lastPriority = this.priorities.pop();
    if (this.items.length > 0) {
      this.items[0] = lastItem;
      this.priorities[0] = lastPriority;
      var i = 0;
      for (;;) {
        var left = i * 2 + 1;
        var right = left + 1;
        var smallest = i;
        if (left < this.items.length &&
            this.priorities[left] < this.priorities[smallest]) {
          smallest = left;
        }
        if (right < this.items.length &&
            this.priorities[right] < this.priorities[smallest]) {
          smallest = right;
        }
        if (smallest === i) break;
        this._swap(i, smallest);
        i = smallest;
      }
    }
    return top;
  };

  MinHeap.prototype.peek = function () { return this.items[0]; };

  MinHeap.prototype.peekPriority = function () {
    return this.priorities.length ? this.priorities[0] : Infinity;
  };

  MinHeap.prototype.clear = function () {
    this.items.length = 0;
    this.priorities.length = 0;
  };

  MinHeap.prototype._swap = function (a, b) {
    var ti = this.items[a];
    this.items[a] = this.items[b];
    this.items[b] = ti;
    var tp = this.priorities[a];
    this.priorities[a] = this.priorities[b];
    this.priorities[b] = tp;
  };

  /* ================================================================
   * 尋路：A*、雙向 A*、Dijkstra 洪泛、BFS 距離場、流場
   * ================================================================ */

  function reconstructPath(grid, cameFrom, goalIndex) {
    var path = [];
    var cur = goalIndex;
    while (cur !== -1 && cur !== undefined) {
      path.push(grid.coords(cur));
      cur = cameFrom[cur];
    }
    path.reverse();
    return path;
  }

  function pathCost(grid, path) {
    var total = 0;
    for (var i = 1; i < path.length; i++) {
      var dx = Math.abs(path[i].x - path[i - 1].x);
      var dy = Math.abs(path[i].y - path[i - 1].y);
      var base = (dx !== 0 && dy !== 0) ? SQRT2 : Math.max(dx, dy);
      /* 平滑後路徑可能跨多格，用歐氏距離近似 */
      if (dx > 1 || dy > 1) base = Math.hypot(dx, dy);
      total += base * grid.getCost(path[i].x, path[i].y);
    }
    return total;
  }

  /*
   * A* 尋路。
   * options: {
   *   diagonal: true(預設)/false,
   *   preventCornerCut: true(預設),
   *   heuristic: 'octile'|'manhattan'|'euclidean'|'chebyshev'|fn,
   *   weight: 啟發權重，>1 為加權 A*（較快但可能非最佳）,
   *   maxIterations: 展開上限,
   *   smooth: true 時做視線拉繩平滑,
   *   allowPartial: 找不到時回傳最接近目標的部分路徑,
   *   costFn(x,y): 額外動態成本（例如避開敵人），回傳 >=0
   * }
   * 回傳 {found, path, cost, visited, expanded}
   */
  function findPath(grid, start, goal, options) {
    options = options || {};
    var diagonal = options.diagonal !== false;
    var preventCornerCut = options.preventCornerCut !== false;
    var heuristicFn = resolveHeuristic(options.heuristic, diagonal);
    var weight = isFiniteNumber(options.weight) ? options.weight : 1;
    var maxIterations = options.maxIterations || Infinity;
    var empty = { found: false, path: [], cost: Infinity, visited: 0, expanded: 0 };

    if (!grid || !start || !goal) return empty;
    if (!grid.isWalkable(start.x, start.y)) return empty;
    if (!grid.isWalkable(goal.x, goal.y)) {
      if (!options.snapGoal) return empty;
      var snapped = grid.nearestWalkable(goal.x, goal.y, options.snapRadius);
      if (!snapped) return empty;
      goal = snapped;
    }
    if (start.x === goal.x && start.y === goal.y) {
      return {
        found: true,
        path: [{ x: start.x, y: start.y }],
        cost: 0,
        visited: 1,
        expanded: 0
      };
    }

    var n = grid.width * grid.height;
    var gScore = new Float64Array(n);
    var cameFrom = new Int32Array(n);
    var closed = new Uint8Array(n);
    var i;
    for (i = 0; i < n; i++) {
      gScore[i] = Infinity;
      cameFrom[i] = -1;
    }
    var startIndex = grid.index(start.x, start.y);
    var goalIndex = grid.index(goal.x, goal.y);
    gScore[startIndex] = 0;

    var open = new MinHeap();
    open.push(startIndex,
      weight * heuristicFn(goal.x - start.x, goal.y - start.y));

    var expanded = 0;
    var bestIndex = startIndex;
    var bestHeuristic = heuristicFn(goal.x - start.x, goal.y - start.y);

    while (!open.isEmpty()) {
      var current = open.pop();
      if (closed[current]) continue;
      closed[current] = 1;
      expanded++;
      if (current === goalIndex) break;
      if (expanded >= maxIterations) break;

      var cx = current % grid.width;
      var cy = Math.floor(current / grid.width);
      var hHere = heuristicFn(goal.x - cx, goal.y - cy);
      if (hHere < bestHeuristic) {
        bestHeuristic = hHere;
        bestIndex = current;
      }
      var neighbors = grid.neighbors(cx, cy, diagonal, preventCornerCut);
      for (i = 0; i < neighbors.length; i++) {
        var nb = neighbors[i];
        if (closed[nb.index]) continue;
        var extra = 0;
        if (typeof options.costFn === 'function') {
          extra = options.costFn(nb.x, nb.y) || 0;
        }
        var tentative = gScore[current] + nb.stepCost + extra;
        if (tentative < gScore[nb.index] - 1e-12) {
          gScore[nb.index] = tentative;
          cameFrom[nb.index] = current;
          var f = tentative +
            weight * heuristicFn(goal.x - nb.x, goal.y - nb.y);
          open.push(nb.index, f);
        }
      }
    }

    if (gScore[goalIndex] === Infinity) {
      if (options.allowPartial && bestIndex !== startIndex) {
        var partial = reconstructPath(grid, cameFrom, bestIndex);
        return {
          found: false,
          partial: true,
          path: options.smooth ? smoothPath(grid, partial) : partial,
          cost: gScore[bestIndex],
          visited: expanded,
          expanded: expanded
        };
      }
      empty.visited = expanded;
      empty.expanded = expanded;
      return empty;
    }

    var path = reconstructPath(grid, cameFrom, goalIndex);
    if (options.smooth) path = smoothPath(grid, path);
    return {
      found: true,
      path: path,
      cost: gScore[goalIndex],
      visited: expanded,
      expanded: expanded
    };
  }

  /*
   * 雙向 A*：同時從起點與終點擴展，在中間相遇。
   * 成本對稱假設下（地形倍率以進入格計，兩向近似）可大幅減少展開數；
   * 回傳格式同 findPath，並附 metAt 相遇格。
   */
  function findPathBidirectional(grid, start, goal, options) {
    options = options || {};
    var diagonal = options.diagonal !== false;
    var preventCornerCut = options.preventCornerCut !== false;
    var heuristicFn = resolveHeuristic(options.heuristic, diagonal);
    var empty = { found: false, path: [], cost: Infinity, visited: 0, expanded: 0 };
    if (!grid || !grid.isWalkable(start.x, start.y) ||
        !grid.isWalkable(goal.x, goal.y)) {
      return empty;
    }
    if (start.x === goal.x && start.y === goal.y) {
      return { found: true, path: [{ x: start.x, y: start.y }], cost: 0, visited: 1, expanded: 0 };
    }
    var n = grid.width * grid.height;
    var gF = new Float64Array(n);
    var gB = new Float64Array(n);
    var fromF = new Int32Array(n);
    var fromB = new Int32Array(n);
    var closedF = new Uint8Array(n);
    var closedB = new Uint8Array(n);
    var i;
    for (i = 0; i < n; i++) {
      gF[i] = Infinity;
      gB[i] = Infinity;
      fromF[i] = -1;
      fromB[i] = -1;
    }
    var startIndex = grid.index(start.x, start.y);
    var goalIndex = grid.index(goal.x, goal.y);
    gF[startIndex] = 0;
    gB[goalIndex] = 0;
    var openF = new MinHeap();
    var openB = new MinHeap();
    openF.push(startIndex, heuristicFn(goal.x - start.x, goal.y - start.y));
    openB.push(goalIndex, heuristicFn(start.x - goal.x, start.y - goal.y));

    var bestTotal = Infinity;
    var meetIndex = -1;
    var expanded = 0;
    var maxIterations = options.maxIterations || Infinity;

    function expandOne(open, g, from, closed, otherG, target) {
      while (!open.isEmpty()) {
        var current = open.pop();
        if (closed[current]) continue;
        closed[current] = 1;
        expanded++;
        var cx = current % grid.width;
        var cy = Math.floor(current / grid.width);
        if (otherG[current] < Infinity) {
          var total = g[current] + otherG[current];
          if (total < bestTotal) {
            bestTotal = total;
            meetIndex = current;
          }
        }
        var neighbors = grid.neighbors(cx, cy, diagonal, preventCornerCut);
        for (var k = 0; k < neighbors.length; k++) {
          var nb = neighbors[k];
          if (closed[nb.index]) continue;
          /* 反向擴展時，步成本用離開格（current）的地形近似對稱 */
          var step = nb.stepCost;
          var tentative = g[current] + step;
          if (tentative < g[nb.index] - 1e-12) {
            g[nb.index] = tentative;
            from[nb.index] = current;
            open.push(nb.index,
              tentative + heuristicFn(target.x - nb.x, target.y - nb.y));
            if (otherG[nb.index] < Infinity) {
              var joined = tentative + otherG[nb.index];
              if (joined < bestTotal) {
                bestTotal = joined;
                meetIndex = nb.index;
              }
            }
          }
        }
        return true;
      }
      return false;
    }

    while (!openF.isEmpty() && !openB.isEmpty() && expanded < maxIterations) {
      /* 任一方向的下界已不優於已知最佳解即可停 */
      if (bestTotal < Infinity &&
          openF.peekPriority() >= bestTotal &&
          openB.peekPriority() >= bestTotal) {
        break;
      }
      if (openF.peekPriority() <= openB.peekPriority()) {
        expandOne(openF, gF, fromF, closedF, gB, goal);
      } else {
        expandOne(openB, gB, fromB, closedB, gF, start);
      }
    }

    if (meetIndex === -1 || bestTotal === Infinity) {
      empty.visited = expanded;
      empty.expanded = expanded;
      return empty;
    }
    /* 前半：start -> meet；後半：meet -> goal（fromB 指向 goal 方向） */
    var front = reconstructPath(grid, fromF, meetIndex);
    var back = [];
    var cur = fromB[meetIndex];
    while (cur !== -1 && cur !== undefined) {
      back.push(grid.coords(cur));
      if (cur === goalIndex) break;
      cur = fromB[cur];
    }
    var path = front.concat(back);
    if (options.smooth) path = smoothPath(grid, path);
    return {
      found: true,
      path: path,
      cost: pathCost(grid, path),
      visited: expanded,
      expanded: expanded,
      metAt: grid.coords(meetIndex)
    };
  }

  /*
   * Dijkstra 洪泛：從一個或多個源頭計算全圖距離場。
   * options: {diagonal, preventCornerCut, maxCost, costFn}
   * 回傳 DistanceField 物件：dist / prev 陣列與查詢方法。
   */
  function dijkstra(grid, sources, options) {
    options = options || {};
    var diagonal = options.diagonal !== false;
    var preventCornerCut = options.preventCornerCut !== false;
    var maxCost = isFiniteNumber(options.maxCost) ? options.maxCost : Infinity;
    var n = grid.width * grid.height;
    var dist = new Float64Array(n);
    var prev = new Int32Array(n);
    var i;
    for (i = 0; i < n; i++) {
      dist[i] = Infinity;
      prev[i] = -1;
    }
    var open = new MinHeap();
    var srcList = Array.isArray(sources) ? sources : [sources];
    for (i = 0; i < srcList.length; i++) {
      var s = srcList[i];
      if (s && grid.isWalkable(s.x, s.y)) {
        var idx = grid.index(s.x, s.y);
        if (dist[idx] > 0) {
          dist[idx] = 0;
          open.push(idx, 0);
        }
      }
    }
    var expanded = 0;
    while (!open.isEmpty()) {
      var current = open.pop();
      var d = dist[current];
      if (d > maxCost) continue;
      expanded++;
      var cx = current % grid.width;
      var cy = Math.floor(current / grid.width);
      var neighbors = grid.neighbors(cx, cy, diagonal, preventCornerCut);
      for (i = 0; i < neighbors.length; i++) {
        var nb = neighbors[i];
        var extra = 0;
        if (typeof options.costFn === 'function') {
          extra = options.costFn(nb.x, nb.y) || 0;
        }
        var nd = d + nb.stepCost + extra;
        if (nd < dist[nb.index] - 1e-12 && nd <= maxCost) {
          dist[nb.index] = nd;
          prev[nb.index] = current;
          open.push(nb.index, nd);
        }
      }
    }
    return makeDistanceField(grid, dist, prev, expanded);
  }

  function makeDistanceField(grid, dist, prev, expanded) {
    var field = {
      grid: grid,
      width: grid.width,
      height: grid.height,
      dist: dist,
      prev: prev,
      expanded: expanded || 0
    };
    field.distAt = function (x, y) {
      if (!grid.inBounds(x, y)) return Infinity;
      return dist[grid.index(x, y)];
    };
    field.isReachable = function (x, y) {
      return field.distAt(x, y) < Infinity;
    };
    /* 沿 prev 回溯到源頭，得到 x,y 到源頭的路徑 */
    field.pathToSource = function (x, y) {
      if (!field.isReachable(x, y)) return [];
      return reconstructPath(grid, prev, grid.index(x, y)).reverse();
    };
    field.reachableCells = function (budget) {
      var limit = isFiniteNumber(budget) ? budget : Infinity;
      var cells = [];
      for (var yy = 0; yy < grid.height; yy++) {
        for (var xx = 0; xx < grid.width; xx++) {
          var d = dist[grid.index(xx, yy)];
          if (d <= limit) cells.push({ x: xx, y: yy, dist: d });
        }
      }
      return cells;
    };
    field.countReachable = function (budget) {
      return field.reachableCells(budget).length;
    };
    /* 梯度方向：指向距離下降最快的鄰居（單位向量） */
    field.gradientAt = function (x, y) {
      var here = field.distAt(x, y);
      if (here === Infinity || here === 0) return { x: 0, y: 0 };
      var best = null;
      var bestDist = here;
      var neighbors = grid.neighbors(x, y, true, true);
      for (var i = 0; i < neighbors.length; i++) {
        var nd = dist[neighbors[i].index];
        if (nd < bestDist) {
          bestDist = nd;
          best = neighbors[i];
        }
      }
      if (!best) return { x: 0, y: 0 };
      return vecNorm({ x: best.x - x, y: best.y - y });
    };
    return field;
  }

  /* 可達集合：預算內所有格（戰術移動範圍常用） */
  function reachableSet(grid, start, budget, options) {
    var field = dijkstra(grid, [start], Object.assign({}, options, {
      maxCost: budget
    }));
    return field.reachableCells(budget);
  }

  /*
   * BFS 距離場：無權重步數距離（忽略地形倍率）。
   * 回傳 DistanceField，dist 為步數。
   */
  function bfsField(grid, sources, options) {
    options = options || {};
    var diagonal = !!options.diagonal;
    var n = grid.width * grid.height;
    var dist = new Float64Array(n);
    var prev = new Int32Array(n);
    var i;
    for (i = 0; i < n; i++) {
      dist[i] = Infinity;
      prev[i] = -1;
    }
    var queue = [];
    var srcList = Array.isArray(sources) ? sources : [sources];
    for (i = 0; i < srcList.length; i++) {
      var s = srcList[i];
      if (s && grid.isWalkable(s.x, s.y)) {
        var idx = grid.index(s.x, s.y);
        if (dist[idx] === Infinity) {
          dist[idx] = 0;
          queue.push(idx);
        }
      }
    }
    var maxSteps = isFiniteNumber(options.maxSteps) ? options.maxSteps : Infinity;
    var head = 0;
    var expanded = 0;
    while (head < queue.length) {
      var current = queue[head++];
      expanded++;
      if (dist[current] >= maxSteps) continue;
      var cx = current % grid.width;
      var cy = Math.floor(current / grid.width);
      var neighbors = grid.neighbors(cx, cy, diagonal, true);
      for (i = 0; i < neighbors.length; i++) {
        var nb = neighbors[i];
        if (dist[nb.index] === Infinity) {
          dist[nb.index] = dist[current] + 1;
          prev[nb.index] = current;
          queue.push(nb.index);
        }
      }
    }
    return makeDistanceField(grid, dist, prev, expanded);
  }

  /* ================================================================
   * 視線：supercover 格子射線、能見度、掩體尋找
   * ================================================================ */

  /*
   * supercover 直線：回傳線段 (ax,ay)->(bx,by) 經過的所有格子，
   * 含恰好擦過角落時兩側的格子（比 Bresenham 更保守，適合 LOS）。
   */
  function lineCells(ax, ay, bx, by) {
    var cells = [];
    var dx = bx - ax;
    var dy = by - ay;
    var nx = Math.abs(dx);
    var ny = Math.abs(dy);
    var signX = sign(dx);
    var signY = sign(dy);
    var x = ax;
    var y = ay;
    cells.push({ x: x, y: y });
    var ix = 0;
    var iy = 0;
    while (ix < nx || iy < ny) {
      var decision = (1 + 2 * ix) * ny - (1 + 2 * iy) * nx;
      if (decision === 0) {
        /* 恰好穿過格角：兩側格與斜格都算經過 */
        cells.push({ x: x + signX, y: y });
        cells.push({ x: x, y: y + signY });
        x += signX;
        y += signY;
        ix++;
        iy++;
        cells.push({ x: x, y: y });
      } else if (decision < 0) {
        x += signX;
        ix++;
        cells.push({ x: x, y: y });
      } else {
        y += signY;
        iy++;
        cells.push({ x: x, y: y });
      }
    }
    return cells;
  }

  /* Bresenham 直線（較細，適合畫線／投射物軌跡） */
  function bresenhamCells(ax, ay, bx, by) {
    var cells = [];
    var dx = Math.abs(bx - ax);
    var dy = -Math.abs(by - ay);
    var sx = ax < bx ? 1 : -1;
    var sy = ay < by ? 1 : -1;
    var err = dx + dy;
    var x = ax;
    var y = ay;
    for (;;) {
      cells.push({ x: x, y: y });
      if (x === bx && y === by) break;
      var e2 = 2 * err;
      if (e2 >= dy) { err += dy; x += sx; }
      if (e2 <= dx) { err += dx; y += sy; }
    }
    return cells;
  }

  /*
   * 視線判定：a 到 b 之間（不含端點本身）若有不可走格即被擋。
   * options.blockFn(x,y) 可自訂阻擋（例如煙霧、高草）。
   */
  function hasLineOfSight(grid, a, b, options) {
    options = options || {};
    var cells = lineCells(a.x, a.y, b.x, b.y);
    for (var i = 1; i < cells.length - 1; i++) {
      var c = cells[i];
      if (typeof options.blockFn === 'function') {
        if (options.blockFn(c.x, c.y)) return false;
      } else if (!grid.isWalkable(c.x, c.y)) {
        return false;
      }
    }
    return true;
  }

  /* 半徑內所有看得見的可行走格（附距離），供感知／範圍技能使用 */
  function visibleCells(grid, origin, radius, options) {
    options = options || {};
    var result = [];
    var r = Math.ceil(radius);
    for (var y = origin.y - r; y <= origin.y + r; y++) {
      for (var x = origin.x - r; x <= origin.x + r; x++) {
        if (!grid.isWalkable(x, y)) continue;
        var d = Math.hypot(x - origin.x, y - origin.y);
        if (d > radius) continue;
        if (x === origin.x && y === origin.y) {
          result.push({ x: x, y: y, dist: 0 });
          continue;
        }
        if (hasLineOfSight(grid, origin, { x: x, y: y }, options)) {
          result.push({ x: x, y: y, dist: d });
        }
      }
    }
    result.sort(function (p, q) { return p.dist - q.dist; });
    return result;
  }

  /*
   * 掩體點尋找：在 searchCenter 半徑內找「威脅看不到、且貼著牆」的格。
   * 評分：被遮蔽 + 貼牆數 + 距離 searchCenter 近 + 距威脅遠。
   * 回傳依分數排序的 [{x,y,score,wallSides}]。
   */
  function findCoverPoints(grid, threat, options) {
    options = options || {};
    var center = options.near || threat;
    var radius = options.radius || 8;
    var maxResults = options.maxResults || 8;
    var requireHidden = options.requireHidden !== false;
    var results = [];
    var r = Math.ceil(radius);
    for (var y = center.y - r; y <= center.y + r; y++) {
      for (var x = center.x - r; x <= center.x + r; x++) {
        if (!grid.isWalkable(x, y)) continue;
        var distCenter = Math.hypot(x - center.x, y - center.y);
        if (distCenter > radius) continue;
        var hidden = !hasLineOfSight(grid, threat, { x: x, y: y });
        if (requireHidden && !hidden) continue;
        var wallSides = 0;
        for (var i = 0; i < DIR4.length; i++) {
          if (!grid.isWalkable(x + DIR4[i].x, y + DIR4[i].y)) wallSides++;
        }
        var distThreat = Math.hypot(x - threat.x, y - threat.y);
        var score = (hidden ? 100 : 0) + wallSides * 12 +
          distThreat * 1.5 - distCenter * 4;
        results.push({ x: x, y: y, score: score, wallSides: wallSides, hidden: hidden });
      }
    }
    results.sort(function (a, b) { return b.score - a.score; });
    return results.slice(0, maxResults);
  }

  /*
   * 路徑平滑（string pulling）：貪婪地從目前錨點跳到最遠可直視的路徑點，
   * 消除格子路徑的鋸齒。輸入輸出皆為格子座標陣列。
   */
  function smoothPath(grid, path) {
    if (!path || path.length <= 2) return path ? path.slice() : [];
    var result = [path[0]];
    var anchor = 0;
    while (anchor < path.length - 1) {
      var farthest = anchor + 1;
      for (var i = path.length - 1; i > anchor + 1; i--) {
        if (hasLineOfSight(grid, path[anchor], path[i])) {
          farthest = i;
          break;
        }
      }
      result.push(path[farthest]);
      anchor = farthest;
    }
    return result;
  }

  /* 檢查整條路徑目前是否仍可走（地圖變動後驗證用） */
  function validatePath(grid, path) {
    if (!path || path.length === 0) return false;
    for (var i = 0; i < path.length; i++) {
      if (!grid.isWalkable(path[i].x, path[i].y)) return false;
      if (i > 0) {
        var dx = Math.abs(path[i].x - path[i - 1].x);
        var dy = Math.abs(path[i].y - path[i - 1].y);
        if ((dx > 1 || dy > 1) &&
            !hasLineOfSight(grid, path[i - 1], path[i])) {
          return false;
        }
      }
    }
    return true;
  }

  /* ================================================================
   * 流場（Flow Field）：integration field + direction field
   * 大量單位朝同一目標移動時只需算一次。
   * ================================================================ */

  function FlowField(grid, goals, options) {
    options = options || {};
    this.grid = grid;
    this.goals = (Array.isArray(goals) ? goals : [goals]).slice();
    this.options = options;
    this.rebuild();
  }

  FlowField.prototype.rebuild = function (goals) {
    if (goals) this.goals = (Array.isArray(goals) ? goals : [goals]).slice();
    var grid = this.grid;
    this.integration = dijkstra(grid, this.goals, this.options);
    var n = grid.width * grid.height;
    this.dirX = new Float64Array(n);
    this.dirY = new Float64Array(n);
    for (var y = 0; y < grid.height; y++) {
      for (var x = 0; x < grid.width; x++) {
        if (!grid.isWalkable(x, y)) continue;
        var g = this.integration.gradientAt(x, y);
        var idx = grid.index(x, y);
        this.dirX[idx] = g.x;
        this.dirY[idx] = g.y;
      }
    }
    this.builtVersion = grid.version;
    return this;
  };

  FlowField.prototype.isStale = function () {
    return this.builtVersion !== this.grid.version;
  };

  FlowField.prototype.costAt = function (x, y) {
    return this.integration.distAt(x, y);
  };

  /* 格子方向向量；目標格與不可達格回傳零向量 */
  FlowField.prototype.directionAt = function (x, y) {
    if (!this.grid.inBounds(x, y)) return { x: 0, y: 0 };
    var idx = this.grid.index(x, y);
    return { x: this.dirX[idx], y: this.dirY[idx] };
  };

  /*
   * 世界座標取樣：對周圍四格方向做雙線性插值，讓移動更平滑。
   * 若插值結果近乎零（例如正好在目標），退回最近格方向。
   */
  FlowField.prototype.sampleWorld = function (wx, wy) {
    var grid = this.grid;
    var fx = (wx - grid.originX) / grid.cellSize - 0.5;
    var fy = (wy - grid.originY) / grid.cellSize - 0.5;
    var x0 = Math.floor(fx);
    var y0 = Math.floor(fy);
    var tx = fx - x0;
    var ty = fy - y0;
    var corners = [
      { x: x0, y: y0, w: (1 - tx) * (1 - ty) },
      { x: x0 + 1, y: y0, w: tx * (1 - ty) },
      { x: x0, y: y0 + 1, w: (1 - tx) * ty },
      { x: x0 + 1, y: y0 + 1, w: tx * ty }
    ];
    var sumX = 0;
    var sumY = 0;
    var totalWeight = 0;
    for (var i = 0; i < corners.length; i++) {
      var c = corners[i];
      if (!grid.isWalkable(c.x, c.y)) continue;
      var d = this.directionAt(c.x, c.y);
      if (d.x === 0 && d.y === 0) continue;
      sumX += d.x * c.w;
      sumY += d.y * c.w;
      totalWeight += c.w;
    }
    if (totalWeight < 1e-9) {
      var cell = grid.worldToCell(wx, wy);
      return this.directionAt(cell.x, cell.y);
    }
    var v = { x: sumX / totalWeight, y: sumY / totalWeight };
    if (vecLenSq(v) < 1e-9) {
      var nearest = grid.worldToCell(wx, wy);
      return this.directionAt(nearest.x, nearest.y);
    }
    return vecNorm(v);
  };

  /* 沿流場走一步：回傳新世界座標（不做碰撞，呼叫端自行檢查） */
  FlowField.prototype.followStep = function (pos, speed, dt) {
    var dir = this.sampleWorld(pos.x, pos.y);
    return {
      x: pos.x + dir.x * speed * dt,
      y: pos.y + dir.y * speed * dt,
      dir: dir
    };
  };

  /* 從某格沿流場走出完整格子路徑（防無限迴圈上限） */
  FlowField.prototype.tracePath = function (start, maxSteps) {
    var limit = maxSteps || this.grid.width * this.grid.height;
    var path = [{ x: start.x, y: start.y }];
    var seen = {};
    seen[start.x + ',' + start.y] = true;
    var cur = { x: start.x, y: start.y };
    for (var step = 0; step < limit; step++) {
      if (this.costAt(cur.x, cur.y) === 0) break;
      var dir = this.directionAt(cur.x, cur.y);
      if (dir.x === 0 && dir.y === 0) break;
      var next = {
        x: cur.x + Math.round(dir.x),
        y: cur.y + Math.round(dir.y)
      };
      if (!this.grid.isWalkable(next.x, next.y)) break;
      var key = next.x + ',' + next.y;
      if (seen[key]) break;
      seen[key] = true;
      path.push(next);
      cur = next;
    }
    return path;
  };

  function buildFlowField(grid, goals, options) {
    return new FlowField(grid, goals, options);
  }

  /* ================================================================
   * 路徑快取（LRU）與增量重規劃、預約表
   * ================================================================ */

  function PathCache(capacity) {
    this.capacity = capacity || 128;
    this.map = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  PathCache.prototype.keyFor = function (grid, start, goal, options) {
    options = options || {};
    return [
      grid.version,
      start.x, start.y, goal.x, goal.y,
      options.diagonal === false ? 4 : 8,
      options.heuristic || 'auto',
      options.smooth ? 's' : 'r'
    ].join(':');
  };

  PathCache.prototype.get = function (grid, start, goal, options) {
    var key = this.keyFor(grid, start, goal, options);
    var entry = this.map.get(key);
    if (!entry) {
      this.misses++;
      return null;
    }
    /* LRU：移到尾端 */
    this.map.delete(key);
    this.map.set(key, entry);
    this.hits++;
    return entry;
  };

  PathCache.prototype.set = function (grid, start, goal, options, result) {
    var key = this.keyFor(grid, start, goal, options);
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, result);
    while (this.map.size > this.capacity) {
      var oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    return result;
  };

  PathCache.prototype.findPath = function (grid, start, goal, options) {
    var cached = this.get(grid, start, goal, options);
    if (cached) return cached;
    var result = findPath(grid, start, goal, options);
    if (result.found) this.set(grid, start, goal, options, result);
    return result;
  };

  PathCache.prototype.clear = function () {
    this.map.clear();
    this.hits = 0;
    this.misses = 0;
  };

  PathCache.prototype.stats = function () {
    var total = this.hits + this.misses;
    return {
      size: this.map.size,
      capacity: this.capacity,
      hits: this.hits,
      misses: this.misses,
      hitRate: total ? this.hits / total : 0
    };
  };

  /*
   * 增量重規劃助手：保存目前路徑與地圖版本，
   * 地圖變動或前方被擋時才重新尋路，避免每幀全算。
   */
  function RepathHelper(grid, options) {
    this.grid = grid;
    this.options = options || {};
    this.path = [];
    this.goal = null;
    this.plannedVersion = -1;
    this.repathCount = 0;
    this.lastRepathTime = -Infinity;
    this.minInterval = this.options.minInterval || 0;
  }

  RepathHelper.prototype.plan = function (start, goal, now) {
    var result = findPath(this.grid, start, goal, this.options);
    this.path = result.found ? result.path : [];
    this.goal = goal ? { x: goal.x, y: goal.y } : null;
    this.plannedVersion = this.grid.version;
    this.repathCount++;
    this.lastRepathTime = isFiniteNumber(now) ? now : 0;
    return result;
  };

  /* 路徑是否失效：目標改變、地圖版本改變且路徑被擋、或路徑為空 */
  RepathHelper.prototype.needsRepath = function (goal) {
    if (!goal) return false;
    if (!this.goal || this.goal.x !== goal.x || this.goal.y !== goal.y) {
      return true;
    }
    if (this.path.length === 0) return true;
    if (this.plannedVersion !== this.grid.version) {
      return !validatePath(this.grid, this.path);
    }
    return false;
  };

  RepathHelper.prototype.update = function (start, goal, now) {
    var time = isFiniteNumber(now) ? now : 0;
    if (this.needsRepath(goal) &&
        time - this.lastRepathTime >= this.minInterval) {
      return this.plan(start, goal, time);
    }
    return { found: this.path.length > 0, path: this.path, cached: true };
  };

  /*
   * 多單位預約表（reservation-lite）：
   * 每個單位沿路徑以固定速度移動，預約各格的時間窗，
   * 其他單位查詢衝突後可延後出發或改道，避免走廊對撞。
   */
  function ReservationTable(options) {
    options = options || {};
    this.cellHoldTime = options.cellHoldTime || 0.5;
    this.claims = new Map(); /* "x,y" -> [{agentId, from, to}] */
  }

  ReservationTable.prototype._key = function (x, y) { return x + ',' + y; };

  ReservationTable.prototype.claimPath = function (agentId, path, startTime, secondsPerCell) {
    this.release(agentId);
    var spc = secondsPerCell || this.cellHoldTime;
    var made = [];
    for (var i = 0; i < path.length; i++) {
      var from = startTime + i * spc;
      var claim = {
        agentId: agentId,
        x: path[i].x,
        y: path[i].y,
        from: from,
        to: from + spc + this.cellHoldTime
      };
      var key = this._key(path[i].x, path[i].y);
      if (!this.claims.has(key)) this.claims.set(key, []);
      this.claims.get(key).push(claim);
      made.push(claim);
    }
    return made;
  };

  ReservationTable.prototype.conflictsFor = function (agentId, path, startTime, secondsPerCell) {
    var spc = secondsPerCell || this.cellHoldTime;
    var conflicts = [];
    for (var i = 0; i < path.length; i++) {
      var from = startTime + i * spc;
      var to = from + spc + this.cellHoldTime;
      var list = this.claims.get(this._key(path[i].x, path[i].y)) || [];
      for (var k = 0; k < list.length; k++) {
        var other = list[k];
        if (other.agentId === agentId) continue;
        if (from < other.to && to > other.from) {
          conflicts.push({
            x: path[i].x, y: path[i].y,
            withAgent: other.agentId,
            atTime: Math.max(from, other.from)
          });
        }
      }
    }
    return conflicts;
  };

  ReservationTable.prototype.isFree = function (agentId, path, startTime, secondsPerCell) {
    return this.conflictsFor(agentId, path, startTime, secondsPerCell).length === 0;
  };

  /* 找最早可出發時間（在 horizon 內以 step 遞增試探） */
  ReservationTable.prototype.earliestDeparture = function (agentId, path, earliest, secondsPerCell, horizon, step) {
    var limit = earliest + (horizon || 10);
    var delta = step || 0.25;
    for (var t = earliest; t <= limit; t += delta) {
      if (this.isFree(agentId, path, t, secondsPerCell)) return t;
    }
    return null;
  };

  ReservationTable.prototype.release = function (agentId) {
    var self = this;
    this.claims.forEach(function (list, key) {
      var kept = list.filter(function (c) { return c.agentId !== agentId; });
      if (kept.length) self.claims.set(key, kept);
      else self.claims.delete(key);
    });
  };

  ReservationTable.prototype.prune = function (now) {
    var self = this;
    this.claims.forEach(function (list, key) {
      var kept = list.filter(function (c) { return c.to >= now; });
      if (kept.length) self.claims.set(key, kept);
      else self.claims.delete(key);
    });
  };

  ReservationTable.prototype.claimCount = function () {
    var total = 0;
    this.claims.forEach(function (list) { total += list.length; });
    return total;
  };

  /* ================================================================
   * Steering 行為（Reynolds）：皆回傳轉向力向量，
   * 由呼叫端加總後以 applySteering 積分。agent 形狀見 agentPos。
   * ================================================================ */

  function desiredVelocity(agent, target, speed) {
    var pos = agentPos(agent);
    var to = vecSub(targetPoint(target), pos);
    if (vecLenSq(to) < 1e-12) return { x: 0, y: 0 };
    return vecScale(vecNorm(to), speed);
  }

  function steeringFromDesired(agent, desired) {
    var force = vecSub(desired, agentVel(agent));
    return vecTruncate(force, agentMaxForce(agent));
  }

  /* seek：全速朝目標 */
  function seek(agent, target) {
    return steeringFromDesired(agent,
      desiredVelocity(agent, target, agentMaxSpeed(agent)));
  }

  /* flee：全速遠離威脅；panicRadius 內才反應（預設無限） */
  function flee(agent, threat, panicRadius) {
    var pos = agentPos(agent);
    var threatPos = targetPoint(threat);
    var dist = vecDist(pos, threatPos);
    if (panicRadius !== undefined && dist > panicRadius) return { x: 0, y: 0 };
    var away = vecSub(pos, threatPos);
    if (vecLenSq(away) < 1e-12) away = { x: 1, y: 0 };
    var desired = vecScale(vecNorm(away), agentMaxSpeed(agent));
    return steeringFromDesired(agent, desired);
  }

  /*
   * arrive：進入 slowRadius 後線性減速，stopRadius 內視為抵達。
   * 回傳力向量；arriveInfo 額外回報距離與是否抵達。
   */
  function arrive(agent, target, slowRadius, stopRadius) {
    var info = arriveInfo(agent, target, slowRadius, stopRadius);
    return info.force;
  }

  function arriveInfo(agent, target, slowRadius, stopRadius) {
    var pos = agentPos(agent);
    var targetPos = targetPoint(target);
    var to = vecSub(targetPos, pos);
    var dist = vecLen(to);
    var slow = (slowRadius === undefined) ? 60 : slowRadius;
    var stop = (stopRadius === undefined) ? 1 : stopRadius;
    var maxSpeed = agentMaxSpeed(agent);
    if (dist <= stop) {
      return {
        force: steeringFromDesired(agent, { x: 0, y: 0 }),
        dist: dist,
        arrived: true,
        desiredSpeed: 0
      };
    }
    var speed = maxSpeed;
    if (dist < slow) speed = maxSpeed * (dist / slow);
    var desired = vecScale(vecNorm(to), speed);
    return {
      force: steeringFromDesired(agent, desired),
      dist: dist,
      arrived: false,
      desiredSpeed: speed
    };
  }

  /* 預測目標未來位置（pursue / evade / interpose 共用） */
  function predictPosition(targetAgent, seconds) {
    var pos = agentPos(targetAgent);
    var vel = agentVel(targetAgent);
    return { x: pos.x + vel.x * seconds, y: pos.y + vel.y * seconds };
  }

  function predictionTime(agent, targetAgent, maxPrediction) {
    var dist = vecDist(agentPos(agent), agentPos(targetAgent));
    var speed = agentMaxSpeed(agent);
    var t = speed > 1e-9 ? dist / speed : 0;
    var cap = (maxPrediction === undefined) ? 1.5 : maxPrediction;
    return Math.min(t, cap);
  }

  /* pursue：追預測位置；正對面衝來時直接 seek 本體避免繞圈 */
  function pursue(agent, targetAgent, maxPrediction) {
    var pos = agentPos(agent);
    var targetPos = agentPos(targetAgent);
    var toTarget = vecNorm(vecSub(targetPos, pos));
    var heading = vecNorm(agentVel(agent));
    var targetHeading = vecNorm(agentVel(targetAgent));
    var facing = vecDot(toTarget, heading);
    var relative = vecDot(heading, targetHeading);
    if (facing > 0.95 && relative < -0.95) {
      return seek(agent, targetPos);
    }
    var t = predictionTime(agent, targetAgent, maxPrediction);
    return seek(agent, predictPosition(targetAgent, t));
  }

  /* evade：逃離預測位置 */
  function evade(agent, threatAgent, maxPrediction, panicRadius) {
    var t = predictionTime(agent, threatAgent, maxPrediction);
    return flee(agent, predictPosition(threatAgent, t), panicRadius);
  }

  /*
   * wander：圓上隨機抖動的目標點，產生自然漫遊。
   * state 需跨幀保存：{angle}；options {circleDist, circleRadius, jitter, rng}
   */
  function wander(agent, state, dt, options) {
    options = options || {};
    state = state || {};
    if (!isFiniteNumber(state.angle)) {
      state.angle = Math.random() * Math.PI * 2;
    }
    var rng = options.rng || defaultRng;
    var jitter = (options.jitter === undefined) ? 2.4 : options.jitter;
    var circleDist = (options.circleDist === undefined) ? 40 : options.circleDist;
    var circleRadius = (options.circleRadius === undefined) ? 24 : options.circleRadius;
    state.angle += (rng() * 2 - 1) * jitter * Math.max(dt || 0.016, 0);
    var heading = vecNorm(agentVel(agent));
    if (vecLenSq(heading) < 1e-9) {
      heading = isFiniteNumber(agent.heading)
        ? vecFromAngle(agent.heading)
        : { x: 1, y: 0 };
    }
    var circleCenter = vecAdd(agentPos(agent), vecScale(heading, circleDist));
    var displacement = vecFromAngle(
      vecAngle(heading) + state.angle, circleRadius);
    var target = vecAdd(circleCenter, displacement);
    state.target = target;
    return seek(agent, target);
  }

  function createWanderState(rng) {
    var r = rng || defaultRng;
    return { angle: r() * Math.PI * 2, target: null };
  }

  /*
   * 圓形障礙物避讓：前方偵測盒（長度隨速度），
   * 找最具威脅的障礙，產生側向 + 煞車力。
   * obstacles: [{x,y,radius}] 或 [{pos,radius}]
   */
  function obstacleAvoidance(agent, obstacles, options) {
    options = options || {};
    var pos = agentPos(agent);
    var vel = agentVel(agent);
    var speed = vecLen(vel);
    var heading = speed > 1e-9
      ? vecScale(vel, 1 / speed)
      : vecFromAngle(isFiniteNumber(agent.heading) ? agent.heading : 0);
    var side = vecPerp(heading);
    var agentRadius = agent.radius || options.agentRadius || 8;
    var minBox = options.minDetectionBox || 40;
    var boxLength = minBox +
      (speed / Math.max(agentMaxSpeed(agent), 1e-9)) *
      (options.maxDetectionBox || 120);
    var closest = null;
    var closestLocalX = Infinity;
    var expandedRadius = 0;
    var i;
    for (i = 0; i < (obstacles || []).length; i++) {
      var ob = obstacles[i];
      var obPos = targetPoint(ob);
      var obRadius = ob.radius || ob.r || 10;
      var toOb = vecSub(obPos, pos);
      var range = boxLength + obRadius;
      if (vecLenSq(toOb) > range * range) continue;
      /* 轉到 agent 局部座標：x 前方、y 側向 */
      var localX = vecDot(toOb, heading);
      var localY = vecDot(toOb, side);
      if (localX < 0) continue;
      var expanded = obRadius + agentRadius;
      if (Math.abs(localY) >= expanded) continue;
      if (localX < closestLocalX) {
        closestLocalX = localX;
        closest = { localX: localX, localY: localY, radius: obRadius };
        expandedRadius = expanded;
      }
    }
    if (!closest) return { x: 0, y: 0 };
    var multiplier = 1 + (boxLength - closest.localX) / boxLength;
    var lateral = (expandedRadius - Math.abs(closest.localY)) * multiplier;
    var lateralSign = closest.localY > 0 ? -1 : 1;
    var braking = (expandedRadius - closest.localX) * 0.2;
    var forceLocal = {
      x: -Math.max(0, braking),
      y: lateral * lateralSign
    };
    var force = vecAdd(
      vecScale(heading, forceLocal.x),
      vecScale(side, forceLocal.y));
    var scale = options.strength || 6;
    return vecTruncate(vecScale(force, scale), agentMaxForce(agent));
  }

  /*
   * 牆壁避讓：牆為線段 [{a:{x,y}, b:{x,y}}]。
   * 以三根觸鬚（前、左前、右前）偵測，穿入時沿法線推回。
   */
  function wallAvoidance(agent, walls, options) {
    options = options || {};
    var pos = agentPos(agent);
    var vel = agentVel(agent);
    var speed = vecLen(vel);
    var headingAngle = speed > 1e-9
      ? vecAngle(vel)
      : (isFiniteNumber(agent.heading) ? agent.heading : 0);
    var feelerLength = options.feelerLength || 48;
    var spread = options.spreadAngle || 0.6;
    var angles = [0, -spread, spread];
    var totalForce = { x: 0, y: 0 };
    var hitAny = false;
    for (var f = 0; f < angles.length; f++) {
      var dir = vecFromAngle(headingAngle + angles[f]);
      var tip = vecAdd(pos, vecScale(dir, feelerLength));
      var nearest = null;
      var nearestDist = Infinity;
      for (var w = 0; w < (walls || []).length; w++) {
        var wall = walls[w];
        var hit = segmentIntersection(pos, tip, wall.a, wall.b);
        if (hit && hit.dist < nearestDist) {
          nearestDist = hit.dist;
          nearest = { point: hit.point, wall: wall };
        }
      }
      if (!nearest) continue;
      hitAny = true;
      var overshoot = vecSub(tip, nearest.point);
      var wallDir = vecNorm(vecSub(nearest.wall.b, nearest.wall.a));
      var normal = vecPerp(wallDir);
      /* 法線朝向 agent 一側 */
      if (vecDot(normal, vecSub(pos, nearest.point)) < 0) {
        normal = vecNeg(normal);
      }
      var push = vecScale(normal, vecLen(overshoot));
      totalForce = vecAdd(totalForce, push);
    }
    if (!hitAny) return { x: 0, y: 0 };
    var strength = options.strength || 8;
    return vecTruncate(vecScale(totalForce, strength), agentMaxForce(agent));
  }

  /* 線段交點：回傳 {point, dist（距 a）, t, u} 或 null */
  function segmentIntersection(a, b, c, d) {
    var r = vecSub(b, a);
    var s = vecSub(d, c);
    var denom = vecCross(r, s);
    if (Math.abs(denom) < 1e-12) return null;
    var qp = vecSub(c, a);
    var t = vecCross(qp, s) / denom;
    var u = vecCross(qp, r) / denom;
    if (t < 0 || t > 1 || u < 0 || u > 1) return null;
    var point = vecAdd(a, vecScale(r, t));
    return { point: point, dist: vecDist(a, point), t: t, u: u };
  }

  /* 沿牆行走：找最近牆，朝牆的切線方向移動並保持距離 */
  function wallFollowing(agent, walls, options) {
    options = options || {};
    var pos = agentPos(agent);
    var desiredDistance = options.distance || 32;
    var nearest = null;
    for (var i = 0; i < (walls || []).length; i++) {
      var cp = closestPointOnSegment(pos, walls[i].a, walls[i].b);
      if (!nearest || cp.dist < nearest.dist) {
        nearest = { point: cp.point, dist: cp.dist, wall: walls[i] };
      }
    }
    if (!nearest) return { x: 0, y: 0 };
    var wallDir = vecNorm(vecSub(nearest.wall.b, nearest.wall.a));
    if (options.direction === -1) wallDir = vecNeg(wallDir);
    /* 與目前速度同向的切線，避免回頭 */
    if (vecDot(wallDir, agentVel(agent)) < 0 && !options.direction) {
      wallDir = vecNeg(wallDir);
    }
    var normal = vecPerp(wallDir);
    if (vecDot(normal, vecSub(pos, nearest.point)) < 0) {
      normal = vecNeg(normal);
    }
    var target = vecAdd(
      vecAdd(nearest.point, vecScale(normal, desiredDistance)),
      vecScale(wallDir, options.lookAhead || 40));
    return seek(agent, target);
  }

  /* ---------------- 群聚（boids）三規則 ---------------- */

  function neighborsWithin(agent, others, radius, includeSelf) {
    var pos = agentPos(agent);
    var result = [];
    for (var i = 0; i < (others || []).length; i++) {
      var other = others[i];
      if (other === agent && !includeSelf) continue;
      var d = vecDist(pos, agentPos(other));
      if (d <= radius) result.push({ agent: other, dist: d });
    }
    return result;
  }

  /* 分離：越近推力越強（反比距離） */
  function separation(agent, others, radius) {
    var pos = agentPos(agent);
    var range = radius || 32;
    var force = { x: 0, y: 0 };
    var count = 0;
    var list = neighborsWithin(agent, others, range);
    for (var i = 0; i < list.length; i++) {
      var away = vecSub(pos, agentPos(list[i].agent));
      var d = Math.max(list[i].dist, 0.001);
      force = vecAdd(force, vecScale(vecNorm(away), 1 / d));
      count++;
    }
    if (count === 0) return { x: 0, y: 0 };
    var desired = vecScale(vecNorm(force), agentMaxSpeed(agent));
    return steeringFromDesired(agent, desired);
  }

  /* 對齊：朝鄰居平均速度 */
  function alignment(agent, others, radius) {
    var list = neighborsWithin(agent, others, radius || 64);
    if (list.length === 0) return { x: 0, y: 0 };
    var avg = { x: 0, y: 0 };
    for (var i = 0; i < list.length; i++) {
      avg = vecAdd(avg, agentVel(list[i].agent));
    }
    avg = vecScale(avg, 1 / list.length);
    if (vecLenSq(avg) < 1e-12) return { x: 0, y: 0 };
    var desired = vecScale(vecNorm(avg), agentMaxSpeed(agent));
    return steeringFromDesired(agent, desired);
  }

  /* 凝聚：朝鄰居重心 */
  function cohesion(agent, others, radius) {
    var list = neighborsWithin(agent, others, radius || 64);
    if (list.length === 0) return { x: 0, y: 0 };
    var center = { x: 0, y: 0 };
    for (var i = 0; i < list.length; i++) {
      center = vecAdd(center, agentPos(list[i].agent));
    }
    center = vecScale(center, 1 / list.length);
    return seek(agent, center);
  }

  /* 三規則加權合成 */
  function flock(agent, others, weights) {
    weights = weights || {};
    var sep = separation(agent, others, weights.separationRadius);
    var ali = alignment(agent, others, weights.perceptionRadius);
    var coh = cohesion(agent, others, weights.perceptionRadius);
    var total = vecAdd(
      vecAdd(
        vecScale(sep, weights.separation === undefined ? 1.5 : weights.separation),
        vecScale(ali, weights.alignment === undefined ? 1.0 : weights.alignment)),
      vecScale(coh, weights.cohesion === undefined ? 1.0 : weights.cohesion));
    return vecTruncate(total, agentMaxForce(agent));
  }

  /*
   * 空間分割（均勻格子雜湊）：boids 鄰居查詢由 O(n^2) 降為近 O(n)。
   */
  function SpatialHash(cellSize) {
    this.cellSize = cellSize || 64;
    this.buckets = new Map();
  }

  SpatialHash.prototype.clear = function () { this.buckets.clear(); };

  SpatialHash.prototype._key = function (cx, cy) { return cx + ',' + cy; };

  SpatialHash.prototype.insert = function (agent) {
    var pos = agentPos(agent);
    var cx = Math.floor(pos.x / this.cellSize);
    var cy = Math.floor(pos.y / this.cellSize);
    var key = this._key(cx, cy);
    if (!this.buckets.has(key)) this.buckets.set(key, []);
    this.buckets.get(key).push(agent);
  };

  SpatialHash.prototype.rebuild = function (agents) {
    this.clear();
    for (var i = 0; i < agents.length; i++) this.insert(agents[i]);
  };

  SpatialHash.prototype.query = function (pos, radius, exclude) {
    var result = [];
    var minCx = Math.floor((pos.x - radius) / this.cellSize);
    var maxCx = Math.floor((pos.x + radius) / this.cellSize);
    var minCy = Math.floor((pos.y - radius) / this.cellSize);
    var maxCy = Math.floor((pos.y + radius) / this.cellSize);
    for (var cy = minCy; cy <= maxCy; cy++) {
      for (var cx = minCx; cx <= maxCx; cx++) {
        var bucket = this.buckets.get(this._key(cx, cy));
        if (!bucket) continue;
        for (var i = 0; i < bucket.length; i++) {
          var agent = bucket[i];
          if (agent === exclude) continue;
          if (vecDistSq(pos, agentPos(agent)) <= radius * radius) {
            result.push(agent);
          }
        }
      }
    }
    return result;
  };

  /*
   * Boids 群體模擬器：管理一群 agent 的 flock + 可選目標/邊界。
   * agent 需有 pos/vel 物件（會被就地更新），或 x/y/vx/vy。
   */
  function Boids(agents, options) {
    options = options || {};
    this.agents = agents || [];
    this.weights = options.weights || {};
    this.perceptionRadius = options.perceptionRadius || 64;
    this.separationRadius = options.separationRadius || 32;
    this.hash = new SpatialHash(this.perceptionRadius);
    this.bounds = options.bounds || null; /* {minX,minY,maxX,maxY, margin} */
    this.target = options.target || null;
    this.targetWeight = options.targetWeight || 0;
  }

  Boids.prototype.step = function (dt) {
    var weights = {
      separation: this.weights.separation,
      alignment: this.weights.alignment,
      cohesion: this.weights.cohesion,
      separationRadius: this.separationRadius,
      perceptionRadius: this.perceptionRadius
    };
    this.hash.rebuild(this.agents);
    var forces = [];
    var i;
    for (i = 0; i < this.agents.length; i++) {
      var agent = this.agents[i];
      var neighbors = this.hash.query(
        agentPos(agent), this.perceptionRadius, agent);
      var force = flock(agent, neighbors, weights);
      if (this.target && this.targetWeight > 0) {
        force = vecAdd(force,
          vecScale(seek(agent, this.target), this.targetWeight));
      }
      if (this.bounds) {
        force = vecAdd(force, containment(agent, this.bounds));
      }
      forces.push(vecTruncate(force, agentMaxForce(agent)));
    }
    for (i = 0; i < this.agents.length; i++) {
      applySteering(this.agents[i], forces[i], dt);
    }
    return this.agents;
  };

  /* 邊界 containment：接近邊界時推回內部 */
  function containment(agent, bounds) {
    var pos = agentPos(agent);
    var margin = bounds.margin || 40;
    var force = { x: 0, y: 0 };
    var maxSpeed = agentMaxSpeed(agent);
    if (pos.x < bounds.minX + margin) {
      force.x += maxSpeed * (1 - (pos.x - bounds.minX) / margin);
    } else if (pos.x > bounds.maxX - margin) {
      force.x -= maxSpeed * (1 - (bounds.maxX - pos.x) / margin);
    }
    if (pos.y < bounds.minY + margin) {
      force.y += maxSpeed * (1 - (pos.y - bounds.minY) / margin);
    } else if (pos.y > bounds.maxY - margin) {
      force.y -= maxSpeed * (1 - (bounds.maxY - pos.y) / margin);
    }
    return vecTruncate(force, agentMaxForce(agent));
  }

  /* 領隊跟隨：在領隊後方 offset 處 arrive，並避開領隊正前方 */
  function leaderFollowing(agent, leader, options) {
    options = options || {};
    var behindDistance = options.behindDistance || 48;
    var leaderVel = agentVel(leader);
    var leaderHeading = vecLenSq(leaderVel) > 1e-9
      ? vecNorm(leaderVel)
      : vecFromAngle(isFiniteNumber(leader.heading) ? leader.heading : 0);
    var behind = vecSub(agentPos(leader),
      vecScale(leaderHeading, behindDistance));
    if (options.lateralOffset) {
      behind = vecAdd(behind,
        vecScale(vecPerp(leaderHeading), options.lateralOffset));
    }
    var force = arrive(agent, behind, options.slowRadius || 60);
    /* 若在領隊前方扇形內，額外側移讓路 */
    var ahead = vecAdd(agentPos(leader),
      vecScale(leaderHeading, behindDistance));
    if (vecDist(agentPos(agent), ahead) < behindDistance) {
      force = vecAdd(force, flee(agent, ahead));
    }
    /* 與其他跟隨者分離（可選） */
    if (options.others) {
      force = vecAdd(force,
        separation(agent, options.others, options.separationRadius || 32));
    }
    return vecTruncate(force, agentMaxForce(agent));
  }

  /*
   * 路徑跟隨：state {index} 記錄目前航點；
   * 進入 waypointRadius 即前進；最後一點用 arrive 停下（loop 時 seek）。
   */
  function pathFollowing(agent, path, state, options) {
    options = options || {};
    state = state || {};
    if (!isFiniteNumber(state.index)) state.index = 0;
    if (!path || path.length === 0) {
      return { force: { x: 0, y: 0 }, done: true, index: 0 };
    }
    var radius = options.waypointRadius || 16;
    var pos = agentPos(agent);
    while (state.index < path.length) {
      var wp = targetPoint(path[state.index]);
      if (vecDist(pos, wp) <= radius) {
        if (state.index === path.length - 1) break;
        state.index++;
      } else {
        break;
      }
    }
    var isLast = state.index >= path.length - 1;
    var target = targetPoint(path[Math.min(state.index, path.length - 1)]);
    var force;
    var done = false;
    if (isLast && !options.loop) {
      var info = arriveInfo(agent, target,
        options.slowRadius || 60, options.stopRadius || 4);
      force = info.force;
      done = info.arrived;
    } else {
      force = seek(agent, target);
      if (isLast && options.loop &&
          vecDist(pos, target) <= radius) {
        state.index = 0;
      }
    }
    return { force: force, done: done, index: state.index, target: target };
  }

  /*
   * 躲藏：對每個圓形障礙計算「背對威脅」的藏身點，
   * 選離自己最近者 arrive 過去；無障礙時直接 flee。
   */
  function hide(agent, threat, obstacles, options) {
    options = options || {};
    var threatPos = targetPoint(threat);
    var pos = agentPos(agent);
    var hideDistance = options.hideDistance || 12;
    var best = null;
    var bestDistSq = Infinity;
    for (var i = 0; i < (obstacles || []).length; i++) {
      var ob = obstacles[i];
      var obPos = targetPoint(ob);
      var obRadius = ob.radius || ob.r || 10;
      var awayFromThreat = vecNorm(vecSub(obPos, threatPos));
      if (vecLenSq(awayFromThreat) < 1e-9) continue;
      var spot = vecAdd(obPos,
        vecScale(awayFromThreat, obRadius + hideDistance));
      var dSq = vecDistSq(pos, spot);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = spot;
      }
    }
    if (!best) return flee(agent, threatPos);
    return arrive(agent, best, options.slowRadius || 50);
  }

  /* 插入：移動到 a、b 預測中點（護衛／攔截常用） */
  function interpose(agent, a, b, options) {
    options = options || {};
    var midNow = vecScale(vecAdd(agentPos(a), agentPos(b)), 0.5);
    var dist = vecDist(agentPos(agent), midNow);
    var speed = agentMaxSpeed(agent);
    var t = speed > 1e-9 ? dist / speed : 0;
    t = Math.min(t, options.maxPrediction || 1.5);
    var futureMid = vecScale(
      vecAdd(predictPosition(a, t), predictPosition(b, t)), 0.5);
    return arrive(agent, futureMid, options.slowRadius || 40);
  }

  /* 偏移追擊：保持在領隊的相對偏移（編隊飛行） */
  function offsetPursuit(agent, leader, offset) {
    var leaderVel = agentVel(leader);
    var heading = vecLenSq(leaderVel) > 1e-9
      ? vecNorm(leaderVel)
      : vecFromAngle(isFiniteNumber(leader.heading) ? leader.heading : 0);
    var side = vecPerp(heading);
    var worldOffset = vecAdd(
      vecScale(heading, offset.x), vecScale(side, offset.y));
    var targetNow = vecAdd(agentPos(leader), worldOffset);
    var t = predictionTime(agent, { pos: targetNow, vel: leaderVel,
      maxSpeed: agentMaxSpeed(agent) });
    var predicted = vecAdd(targetNow, vecScale(leaderVel, t));
    return arrive(agent, predicted, 40);
  }

  /*
   * 積分：force/mass 加到速度，截斷 maxSpeed，再更新位置。
   * 支援 pos/vel 物件與 x/y/vx/vy 兩種形狀，就地修改 agent。
   */
  function applySteering(agent, force, dt) {
    var mass = agent.mass || 1;
    var maxSpeed = agentMaxSpeed(agent);
    var accel = vecScale(force, 1 / mass);
    if (agent.pos && agent.vel) {
      agent.vel = vecTruncate(
        vecAdd(agent.vel, vecScale(accel, dt)), maxSpeed);
      agent.pos = vecAdd(agent.pos, vecScale(agent.vel, dt));
      if (vecLenSq(agent.vel) > 1e-9) agent.heading = vecAngle(agent.vel);
      return agent;
    }
    var vx = (agent.vx || 0) + accel.x * dt;
    var vy = (agent.vy || 0) + accel.y * dt;
    var vel = vecTruncate({ x: vx, y: vy }, maxSpeed);
    agent.vx = vel.x;
    agent.vy = vel.y;
    agent.x = (agent.x || 0) + vel.x * dt;
    agent.y = (agent.y || 0) + vel.y * dt;
    if (vecLenSq(vel) > 1e-9) agent.heading = vecAngle(vel);
    return agent;
  }

  /*
   * Steering 合成器：依優先序或加權累加多個行為，
   * 截斷至 maxForce。behaviors: [{force, weight}] 或函式陣列。
   */
  function combineSteering(agent, behaviors, mode) {
    var maxForce = agentMaxForce(agent);
    var total = { x: 0, y: 0 };
    var i;
    if (mode === 'priority') {
      for (i = 0; i < behaviors.length; i++) {
        var b = behaviors[i];
        var f = typeof b === 'function' ? b() : vecScale(b.force, b.weight || 1);
        var remaining = maxForce - vecLen(total);
        if (remaining <= 0) break;
        total = vecAdd(total, vecTruncate(f, remaining));
      }
      return total;
    }
    for (i = 0; i < behaviors.length; i++) {
      var item = behaviors[i];
      var force = typeof item === 'function'
        ? item()
        : vecScale(item.force, item.weight === undefined ? 1 : item.weight);
      total = vecAdd(total, force);
    }
    return vecTruncate(total, maxForce);
  }

  /* ================================================================
   * 有限狀態機 FSM：enter/update/exit、全域狀態、狀態堆疊、歷史、
   * 條件轉移（依優先序檢查）。
   * 狀態定義：{enter(owner, fsm, data), update(owner, dt, fsm),
   *            exit(owner, fsm)}，皆可省略。
   * ================================================================ */

  function FSM(owner) {
    this.owner = owner || null;
    this.states = {};
    this.current = null;
    this.currentName = null;
    this.previousName = null;
    this.globalState = null;
    this.globalName = null;
    this.stack = []; /* [{name, state}]，push/pop 用 */
    this.transitions = []; /* {from, to, condition, priority} */
    this.history = []; /* {from, to, time} */
    this.time = 0;
    this.timeInState = 0;
    this.data = null; /* 傳入 enter 的資料 */
  }

  FSM.prototype.addState = function (name, definition) {
    this.states[name] = definition || {};
    return this;
  };

  FSM.prototype.addStates = function (map) {
    for (var name in map) {
      if (Object.prototype.hasOwnProperty.call(map, name)) {
        this.addState(name, map[name]);
      }
    }
    return this;
  };

  FSM.prototype.setGlobalState = function (name) {
    this.globalName = name;
    this.globalState = name ? this.states[name] : null;
    return this;
  };

  FSM.prototype.isInState = function (name) {
    return this.currentName === name;
  };

  FSM.prototype._enter = function (name, data) {
    this.currentName = name;
    this.current = this.states[name] || null;
    this.timeInState = 0;
    this.data = data;
    if (this.current && typeof this.current.enter === 'function') {
      this.current.enter(this.owner, this, data);
    }
  };

  FSM.prototype._exitCurrent = function () {
    if (this.current && typeof this.current.exit === 'function') {
      this.current.exit(this.owner, this);
    }
  };

  /* 切換狀態（記錄歷史）；同狀態且非 force 時不重入 */
  FSM.prototype.changeState = function (name, data, force) {
    if (!this.states[name]) {
      throw new Error('FSM 未知狀態：' + name);
    }
    if (this.currentName === name && !force) return false;
    var from = this.currentName;
    this._exitCurrent();
    this.previousName = from;
    this.history.push({ from: from, to: name, time: this.time });
    if (this.history.length > 64) this.history.shift();
    this._enter(name, data);
    return true;
  };

  FSM.prototype.start = function (name, data) {
    this.history.push({ from: null, to: name, time: this.time });
    this._enter(name, data);
    return this;
  };

  /* 堆疊：push 暫停目前狀態（呼叫 exit），pop 恢復（重新 enter） */
  FSM.prototype.pushState = function (name, data) {
    if (!this.states[name]) throw new Error('FSM 未知狀態：' + name);
    if (this.currentName) {
      this._exitCurrent();
      this.stack.push({ name: this.currentName });
    }
    this.previousName = this.stack.length
      ? this.stack[this.stack.length - 1].name : null;
    this.history.push({
      from: this.previousName, to: name, time: this.time, push: true
    });
    this._enter(name, data);
    return true;
  };

  FSM.prototype.popState = function (data) {
    if (this.stack.length === 0) return false;
    this._exitCurrent();
    var entry = this.stack.pop();
    this.previousName = this.currentName;
    this.history.push({
      from: this.currentName, to: entry.name, time: this.time, pop: true
    });
    this._enter(entry.name, data);
    return true;
  };

  FSM.prototype.stackDepth = function () { return this.stack.length; };

  /* 回到前一狀態（無堆疊的簡單 revert） */
  FSM.prototype.revertState = function () {
    if (!this.previousName) return false;
    return this.changeState(this.previousName);
  };

  /*
   * 宣告式轉移：from 可為 '*'（任何狀態）。
   * condition(owner, fsm) 回傳 true 時觸發，priority 大者先檢查。
   */
  FSM.prototype.addTransition = function (from, to, condition, priority) {
    this.transitions.push({
      from: from,
      to: to,
      condition: condition,
      priority: priority || 0
    });
    this.transitions.sort(function (a, b) { return b.priority - a.priority; });
    return this;
  };

  FSM.prototype.checkTransitions = function () {
    for (var i = 0; i < this.transitions.length; i++) {
      var tr = this.transitions[i];
      if (tr.from !== '*' && tr.from !== this.currentName) continue;
      if (tr.to === this.currentName) continue;
      var ok = false;
      try {
        ok = !!tr.condition(this.owner, this);
      } catch (err) {
        ok = false;
      }
      if (ok) {
        this.changeState(tr.to);
        return tr;
      }
    }
    return null;
  };

  FSM.prototype.update = function (dt) {
    this.time += dt;
    this.timeInState += dt;
    if (this.globalState && typeof this.globalState.update === 'function') {
      this.globalState.update(this.owner, dt, this);
    }
    this.checkTransitions();
    if (this.current && typeof this.current.update === 'function') {
      this.current.update(this.owner, dt, this);
    }
    return this.currentName;
  };

  FSM.prototype.reset = function () {
    this._exitCurrent();
    this.current = null;
    this.currentName = null;
    this.previousName = null;
    this.stack = [];
    this.history = [];
    this.time = 0;
    this.timeInState = 0;
    return this;
  };

  /*
   * 敵人腦預設工廠：idle / patrol / chase / attack / flee / search。
   * 呼叫端每幀提供感測 context 給 brain.update(dt, ctx)：
   * ctx = {canSee, distToTarget, hpFrac, targetPos, lastKnownPos}
   * 行為以 hooks 委派：onPatrol(ctx)、onChase(ctx)、onAttack(ctx)、
   * onFlee(ctx)、onSearch(ctx)、onIdle(ctx)、onStateChange(from,to)。
   * config: {aggroRange, attackRange, loseRange, fleeHpFrac,
   *          patrolPoints, searchTime, attackCooldown}
   */
  function createEnemyBrain(config, hooks) {
    config = config || {};
    hooks = hooks || {};
    var brain = {
      config: {
        aggroRange: config.aggroRange || 220,
        attackRange: config.attackRange || 36,
        loseRange: config.loseRange || 360,
        fleeHpFrac: (config.fleeHpFrac === undefined) ? 0.2 : config.fleeHpFrac,
        searchTime: config.searchTime || 3,
        attackCooldown: config.attackCooldown || 1
      },
      patrolPoints: config.patrolPoints || [],
      patrolIndex: 0,
      ctx: {},
      attackTimer: 0,
      lastKnownPos: null
    };

    function callHook(name) {
      if (typeof hooks[name] === 'function') hooks[name](brain.ctx, brain);
    }

    var fsm = new FSM(brain);
    brain.fsm = fsm;

    fsm.addStates({
      idle: {
        update: function () { callHook('onIdle'); }
      },
      patrol: {
        update: function () {
          brain.currentPatrolPoint =
            brain.patrolPoints[brain.patrolIndex % Math.max(1, brain.patrolPoints.length)] || null;
          callHook('onPatrol');
        }
      },
      chase: {
        enter: function () { callHook('onChaseEnter'); },
        update: function () { callHook('onChase'); }
      },
      attack: {
        enter: function () { brain.attackTimer = 0; },
        update: function (owner, dt) {
          brain.attackTimer -= dt;
          if (brain.attackTimer <= 0) {
            brain.attackTimer = brain.config.attackCooldown;
            callHook('onAttack');
          } else {
            callHook('onAttackWait');
          }
        }
      },
      flee: {
        enter: function () { callHook('onFleeEnter'); },
        update: function () { callHook('onFlee'); }
      },
      search: {
        update: function () { callHook('onSearch'); }
      }
    });

    function seesTarget() {
      return !!brain.ctx.canSee &&
        (brain.ctx.distToTarget === undefined ||
         brain.ctx.distToTarget <= brain.config.aggroRange);
    }
    function lowHp() {
      return brain.ctx.hpFrac !== undefined &&
        brain.ctx.hpFrac <= brain.config.fleeHpFrac;
    }

    /* 逃跑優先序最高，其次攻擊、追擊、搜索、巡邏 */
    fsm.addTransition('*', 'flee', function () {
      return lowHp() && brain.ctx.canSee;
    }, 100);
    fsm.addTransition('flee', 'patrol', function () {
      return !brain.ctx.canSee || !lowHp();
    }, 90);
    fsm.addTransition('chase', 'attack', function () {
      return brain.ctx.canSee &&
        brain.ctx.distToTarget !== undefined &&
        brain.ctx.distToTarget <= brain.config.attackRange;
    }, 80);
    fsm.addTransition('attack', 'chase', function () {
      return !brain.ctx.canSee ||
        (brain.ctx.distToTarget !== undefined &&
         brain.ctx.distToTarget > brain.config.attackRange * 1.25);
    }, 70);
    fsm.addTransition('idle', 'chase', seesTarget, 60);
    fsm.addTransition('patrol', 'chase', seesTarget, 60);
    fsm.addTransition('search', 'chase', seesTarget, 60);
    fsm.addTransition('chase', 'search', function () {
      return !brain.ctx.canSee ||
        (brain.ctx.distToTarget !== undefined &&
         brain.ctx.distToTarget > brain.config.loseRange);
    }, 50);
    fsm.addTransition('search', 'patrol', function (owner, machine) {
      return machine.timeInState >= brain.config.searchTime;
    }, 40);
    fsm.addTransition('idle', 'patrol', function () {
      return brain.patrolPoints.length > 0;
    }, 10);

    brain.start = function (initial) {
      fsm.start(initial || (brain.patrolPoints.length ? 'patrol' : 'idle'));
      return brain;
    };

    brain.update = function (dt, ctx) {
      brain.ctx = ctx || {};
      if (brain.ctx.canSee && brain.ctx.targetPos) {
        brain.lastKnownPos = {
          x: brain.ctx.targetPos.x, y: brain.ctx.targetPos.y
        };
      }
      var before = fsm.currentName;
      fsm.update(dt);
      if (fsm.currentName !== before &&
          typeof hooks.onStateChange === 'function') {
        hooks.onStateChange(before, fsm.currentName, brain);
      }
      return fsm.currentName;
    };

    brain.state = function () { return fsm.currentName; };
    brain.nextPatrolPoint = function () {
      if (brain.patrolPoints.length === 0) return null;
      brain.patrolIndex =
        (brain.patrolIndex + 1) % brain.patrolPoints.length;
      return brain.patrolPoints[brain.patrolIndex];
    };

    return brain;
  }

  /* ================================================================
   * 行為樹 Behavior Tree
   * 狀態：SUCCESS / FAILURE / RUNNING。
   * 節點 tick(blackboard, dt, ctx)；reset() 清除記憶狀態。
   * ================================================================ */

  var BT = {
    SUCCESS: 'SUCCESS',
    FAILURE: 'FAILURE',
    RUNNING: 'RUNNING'
  };

  function Blackboard(initial) {
    this.data = {};
    if (initial) {
      for (var key in initial) {
        if (Object.prototype.hasOwnProperty.call(initial, key)) {
          this.data[key] = initial[key];
        }
      }
    }
  }

  Blackboard.prototype.get = function (key, fallback) {
    return Object.prototype.hasOwnProperty.call(this.data, key)
      ? this.data[key] : fallback;
  };
  Blackboard.prototype.set = function (key, value) {
    this.data[key] = value;
    return value;
  };
  Blackboard.prototype.has = function (key) {
    return Object.prototype.hasOwnProperty.call(this.data, key);
  };
  Blackboard.prototype.remove = function (key) { delete this.data[key]; };
  Blackboard.prototype.clear = function () { this.data = {}; };
  Blackboard.prototype.snapshot = function () {
    var copy = {};
    for (var key in this.data) {
      if (Object.prototype.hasOwnProperty.call(this.data, key)) {
        copy[key] = this.data[key];
      }
    }
    return copy;
  };

  function btNode(type, name) {
    return {
      type: type,
      name: name || type,
      children: [],
      tick: function () { return BT.SUCCESS; },
      reset: function () {
        for (var i = 0; i < this.children.length; i++) {
          if (this.children[i].reset) this.children[i].reset();
        }
      }
    };
  }

  function normalizeChildren(children) {
    if (!children) return [];
    return Array.isArray(children) ? children : [children];
  }

  /* Sequence：依序執行，任一 FAILURE 即失敗；memory 版記住 RUNNING 子節點 */
  function BTSequence(children, options) {
    options = options || {};
    var node = btNode('Sequence', options.name);
    node.children = normalizeChildren(children);
    node.memory = options.memory !== false;
    node._index = 0;
    node.tick = function (bb, dt, ctx) {
      var start = node.memory ? node._index : 0;
      for (var i = start; i < node.children.length; i++) {
        var status = node.children[i].tick(bb, dt, ctx);
        if (status === BT.RUNNING) {
          node._index = i;
          return BT.RUNNING;
        }
        if (status === BT.FAILURE) {
          node._index = 0;
          return BT.FAILURE;
        }
      }
      node._index = 0;
      return BT.SUCCESS;
    };
    var baseReset = node.reset;
    node.reset = function () { node._index = 0; baseReset.call(node); };
    return node;
  }

  /* Selector：依序嘗試，任一 SUCCESS 即成功 */
  function BTSelector(children, options) {
    options = options || {};
    var node = btNode('Selector', options.name);
    node.children = normalizeChildren(children);
    node.memory = options.memory !== false;
    node._index = 0;
    node.tick = function (bb, dt, ctx) {
      var start = node.memory ? node._index : 0;
      for (var i = start; i < node.children.length; i++) {
        var status = node.children[i].tick(bb, dt, ctx);
        if (status === BT.RUNNING) {
          node._index = i;
          return BT.RUNNING;
        }
        if (status === BT.SUCCESS) {
          node._index = 0;
          return BT.SUCCESS;
        }
      }
      node._index = 0;
      return BT.FAILURE;
    };
    var baseReset = node.reset;
    node.reset = function () { node._index = 0; baseReset.call(node); };
    return node;
  }

  /*
   * Parallel：同時 tick 所有子節點。
   * options.successThreshold / failureThreshold（預設：全成功才成功，
   * 任一失敗即失敗）。
   */
  function BTParallel(children, options) {
    options = options || {};
    var node = btNode('Parallel', options.name);
    node.children = normalizeChildren(children);
    node.successThreshold = options.successThreshold || node.children.length;
    node.failureThreshold = options.failureThreshold || 1;
    node.tick = function (bb, dt, ctx) {
      var successes = 0;
      var failures = 0;
      var running = 0;
      for (var i = 0; i < node.children.length; i++) {
        var status = node.children[i].tick(bb, dt, ctx);
        if (status === BT.SUCCESS) successes++;
        else if (status === BT.FAILURE) failures++;
        else running++;
      }
      if (successes >= node.successThreshold) return BT.SUCCESS;
      if (failures >= node.failureThreshold) return BT.FAILURE;
      if (running > 0) return BT.RUNNING;
      return failures > 0 ? BT.FAILURE : BT.SUCCESS;
    };
    return node;
  }

  function decorator(type, child, tickFn, options) {
    options = options || {};
    var node = btNode(type, options.name);
    node.children = child ? [child] : [];
    node.child = child;
    node.tick = function (bb, dt, ctx) {
      return tickFn(node, bb, dt, ctx);
    };
    return node;
  }

  /* Inverter：成功↔失敗互換，RUNNING 不變 */
  function BTInverter(child, options) {
    return decorator('Inverter', child, function (node, bb, dt, ctx) {
      var status = node.child.tick(bb, dt, ctx);
      if (status === BT.SUCCESS) return BT.FAILURE;
      if (status === BT.FAILURE) return BT.SUCCESS;
      return BT.RUNNING;
    }, options);
  }

  /* Succeeder：永遠成功（RUNNING 透傳） */
  function BTSucceeder(child, options) {
    return decorator('Succeeder', child, function (node, bb, dt, ctx) {
      var status = node.child.tick(bb, dt, ctx);
      return status === BT.RUNNING ? BT.RUNNING : BT.SUCCESS;
    }, options);
  }

  /* Failer：永遠失敗（RUNNING 透傳） */
  function BTFailer(child, options) {
    return decorator('Failer', child, function (node, bb, dt, ctx) {
      var status = node.child.tick(bb, dt, ctx);
      return status === BT.RUNNING ? BT.RUNNING : BT.FAILURE;
    }, options);
  }

  /*
   * Repeater：重複子節點 times 次（-1 無限）。
   * options.untilSuccess / untilFailure 提前結束。
   */
  function BTRepeater(child, times, options) {
    options = options || {};
    var node = decorator('Repeater', child, function (n, bb, dt, ctx) {
      while (n._count < n.times || n.times < 0) {
        var status = n.child.tick(bb, dt, ctx);
        if (status === BT.RUNNING) return BT.RUNNING;
        n._count++;
        if (n.child.reset) n.child.reset();
        if (options.untilSuccess && status === BT.SUCCESS) {
          n._count = 0;
          return BT.SUCCESS;
        }
        if (options.untilFailure && status === BT.FAILURE) {
          n._count = 0;
          return BT.FAILURE;
        }
        if (n.times < 0) return BT.RUNNING; /* 無限重複跨幀進行 */
      }
      n._count = 0;
      return BT.SUCCESS;
    }, options);
    node.times = (times === undefined) ? -1 : times;
    node._count = 0;
    var baseReset = node.reset;
    node.reset = function () { node._count = 0; baseReset.call(node); };
    return node;
  }

  /* Cooldown：子節點成功後冷卻 seconds 秒，期間回傳 FAILURE */
  function BTCooldown(child, seconds, options) {
    var node = decorator('Cooldown', child, function (n, bb, dt, ctx) {
      n._timer -= dt || 0;
      if (n._timer > 0) return BT.FAILURE;
      var status = n.child.tick(bb, dt, ctx);
      if (status === BT.SUCCESS) n._timer = n.seconds;
      return status;
    }, options);
    node.seconds = seconds || 1;
    node._timer = 0;
    var baseReset = node.reset;
    node.reset = function () { node._timer = 0; baseReset.call(node); };
    return node;
  }

  /* Condition：fn(bb, ctx) 為真 SUCCESS，否則 FAILURE */
  function BTCondition(fn, name) {
    var node = btNode('Condition', name || 'Condition');
    node.tick = function (bb, dt, ctx) {
      var ok = false;
      try { ok = !!fn(bb, ctx); } catch (err) { ok = false; }
      return ok ? BT.SUCCESS : BT.FAILURE;
    };
    return node;
  }

  /*
   * Action：fn(bb, dt, ctx) 回傳 BT 狀態；
   * 回傳 true/undefined 視為 SUCCESS，false 視為 FAILURE。
   */
  function BTAction(fn, name) {
    var node = btNode('Action', name || 'Action');
    node.tick = function (bb, dt, ctx) {
      var result = fn(bb, dt, ctx);
      if (result === BT.SUCCESS || result === BT.FAILURE ||
          result === BT.RUNNING) {
        return result;
      }
      return result === false ? BT.FAILURE : BT.SUCCESS;
    };
    return node;
  }

  /* Wait：等待 seconds 秒（跨幀 RUNNING） */
  function BTWait(seconds, name) {
    var node = btNode('Wait', name || 'Wait');
    node.seconds = seconds || 1;
    node._elapsed = 0;
    node.tick = function (bb, dt) {
      node._elapsed += dt || 0;
      if (node._elapsed >= node.seconds) {
        node._elapsed = 0;
        return BT.SUCCESS;
      }
      return BT.RUNNING;
    };
    node.reset = function () { node._elapsed = 0; };
    return node;
  }

  /* 樹的文字傾印（除錯用） */
  function btDump(node, indent) {
    indent = indent || '';
    var lines = [indent + node.type + (node.name !== node.type
      ? ' (' + node.name + ')' : '')];
    for (var i = 0; i < (node.children || []).length; i++) {
      lines.push(btDump(node.children[i], indent + '  '));
    }
    return lines.join('\n');
  }

  function btCountNodes(node) {
    var count = 1;
    for (var i = 0; i < (node.children || []).length; i++) {
      count += btCountNodes(node.children[i]);
    }
    return count;
  }

  /*
   * 預設敵人行為樹：
   * Selector[
   *   Sequence[血量低, 逃跑],
   *   Sequence[看見目標, Selector[Sequence[在攻擊範圍, 冷卻攻擊], 追擊]],
   *   Sequence[有最後已知位置, 前往搜索],
   *   巡邏
   * ]
   * hooks: {isLowHp, flee, canSee, inAttackRange, attack, chase,
   *         hasLastKnown, search, patrol}，皆收 (bb, dt, ctx)。
   */
  function createEnemyBT(hooks, options) {
    hooks = hooks || {};
    options = options || {};
    function cond(fn, name) {
      return BTCondition(function (bb, ctx) {
        return typeof fn === 'function' ? fn(bb, ctx) : false;
      }, name);
    }
    function act(fn, name) {
      return BTAction(function (bb, dt, ctx) {
        return typeof fn === 'function' ? fn(bb, dt, ctx) : BT.SUCCESS;
      }, name);
    }
    return BTSelector([
      BTSequence([
        cond(hooks.isLowHp, '血量低？'),
        act(hooks.flee, '逃跑')
      ], { name: '逃跑分支' }),
      BTSequence([
        cond(hooks.canSee, '看見目標？'),
        BTSelector([
          BTSequence([
            cond(hooks.inAttackRange, '在攻擊範圍？'),
            BTCooldown(act(hooks.attack, '攻擊'),
              options.attackCooldown || 1, { name: '攻擊冷卻' })
          ], { name: '攻擊分支' }),
          act(hooks.chase, '追擊')
        ], { name: '戰鬥' })
      ], { name: '交戰分支' }),
      BTSequence([
        cond(hooks.hasLastKnown, '有最後已知位置？'),
        act(hooks.search, '前往搜索')
      ], { name: '搜索分支' }),
      act(hooks.patrol, '巡邏')
    ], { name: '敵人根節點', memory: false });
  }

  /* ================================================================
   * 效用 AI（Utility AI）：考量因素 + 反應曲線 + 遲滯選取
   * ================================================================ */

  var responseCurves = {
    linear: function (x) { return clamp(x, 0, 1); },
    inverseLinear: function (x) { return 1 - clamp(x, 0, 1); },
    quadratic: function (x) {
      x = clamp(x, 0, 1);
      return x * x;
    },
    inverseQuadratic: function (x) {
      x = clamp(x, 0, 1);
      return 1 - x * x;
    },
    sqrt: function (x) { return Math.sqrt(clamp(x, 0, 1)); },
    /* logistic：steepness 越大越陡，midpoint 為轉折點 */
    logistic: function (x, steepness, midpoint) {
      var k = (steepness === undefined) ? 10 : steepness;
      var mid = (midpoint === undefined) ? 0.5 : midpoint;
      return 1 / (1 + Math.exp(-k * (x - mid)));
    },
    threshold: function (x, threshold) {
      return x >= ((threshold === undefined) ? 0.5 : threshold) ? 1 : 0;
    },
    /* 分段線性：points 為 [[x,y],...]，x 遞增 */
    piecewise: function (x, points) {
      if (!points || points.length === 0) return clamp(x, 0, 1);
      if (x <= points[0][0]) return points[0][1];
      for (var i = 1; i < points.length; i++) {
        if (x <= points[i][0]) {
          var x0 = points[i - 1][0];
          var y0 = points[i - 1][1];
          var x1 = points[i][0];
          var y1 = points[i][1];
          var t = x1 === x0 ? 0 : (x - x0) / (x1 - x0);
          return lerp(y0, y1, t);
        }
      }
      return points[points.length - 1][1];
    },
    /* 帶狀：接近 center 最高，width 外降為 0 */
    band: function (x, center, width) {
      var c = (center === undefined) ? 0.5 : center;
      var w = (width === undefined) ? 0.5 : width;
      return clamp(1 - Math.abs(x - c) / Math.max(w, 1e-9), 0, 1);
    }
  };

  function resolveCurve(curve, params) {
    if (typeof curve === 'function') return curve;
    var base = responseCurves[curve] || responseCurves.linear;
    if (!params) return base;
    return function (x) {
      return base(x, params.steepness !== undefined
        ? params.steepness : params.threshold !== undefined
          ? params.threshold : params.center,
        params.midpoint !== undefined ? params.midpoint : params.width);
    };
  }

  /*
   * 考量因素：input(ctx) 回傳原始值，經 normalize 正規化到 0..1，
   * 再套反應曲線。normalize 可為 {min,max} 或函式。
   */
  function Consideration(name, input, options) {
    options = options || {};
    this.name = name;
    this.input = input;
    this.curve = resolveCurve(options.curve, options.curveParams);
    this.weight = (options.weight === undefined) ? 1 : options.weight;
    this.normalize = options.normalize || null;
  }

  Consideration.prototype.evaluate = function (ctx) {
    var raw = typeof this.input === 'function' ? this.input(ctx) : this.input;
    var x = raw;
    if (typeof this.normalize === 'function') {
      x = this.normalize(raw, ctx);
    } else if (this.normalize && isFiniteNumber(this.normalize.min)) {
      var span = this.normalize.max - this.normalize.min;
      x = span === 0 ? 0 : (raw - this.normalize.min) / span;
    }
    x = clamp(isFiniteNumber(x) ? x : 0, 0, 1);
    return clamp(this.curve(x), 0, 1);
  };

  /*
   * 效用動作：分數 = 各考量加權幾何平均（任一為 0 則總分趨近 0，
   * 避免單一高分掩蓋致命短板），再乘 weight 與冷卻懲罰。
   */
  function UtilityAction(name, considerations, execute, options) {
    options = options || {};
    this.name = name;
    this.considerations = considerations || [];
    this.execute = execute || null;
    this.weight = (options.weight === undefined) ? 1 : options.weight;
    this.cooldown = options.cooldown || 0;
    this.cooldownTimer = 0;
    this.lastScore = 0;
    this.lastBreakdown = [];
  }

  UtilityAction.prototype.score = function (ctx) {
    var breakdown = [];
    var product = 1;
    var totalWeight = 0;
    for (var i = 0; i < this.considerations.length; i++) {
      var c = this.considerations[i];
      var value = c.evaluate(ctx);
      breakdown.push({ name: c.name, value: value, weight: c.weight });
      product *= Math.pow(Math.max(value, 1e-6), c.weight);
      totalWeight += c.weight;
    }
    var base = totalWeight > 0
      ? Math.pow(product, 1 / totalWeight)
      : 1;
    /* 補償因子：考量越多，幾何平均越低，乘回以利跨動作比較 */
    var compensation = this.considerations.length > 0
      ? 1 - (1 / this.considerations.length) * (1 - base)
      : 1;
    var score = base * compensation * this.weight;
    if (this.cooldownTimer > 0) score *= 0.05;
    this.lastScore = score;
    this.lastBreakdown = breakdown;
    return score;
  };

  function UtilityAI(options) {
    options = options || {};
    this.actions = [];
    this.current = null;
    /* 遲滯：挑戰者須高出目前動作 hysteresis 比例才切換，防抖動 */
    this.hysteresis = (options.hysteresis === undefined)
      ? 0.1 : options.hysteresis;
    this.minScore = options.minScore || 0;
    this.decisionInterval = options.decisionInterval || 0;
    this._timer = 0;
    this.history = [];
  }

  UtilityAI.prototype.addAction = function (action) {
    this.actions.push(action);
    return this;
  };

  UtilityAI.prototype.addActions = function (actions) {
    for (var i = 0; i < actions.length; i++) this.addAction(actions[i]);
    return this;
  };

  /* 回傳依分數排序的 [{action, score, breakdown}] */
  UtilityAI.prototype.evaluateAll = function (ctx) {
    var scored = [];
    for (var i = 0; i < this.actions.length; i++) {
      scored.push({
        action: this.actions[i],
        score: this.actions[i].score(ctx),
        breakdown: this.actions[i].lastBreakdown
      });
    }
    scored.sort(function (a, b) { return b.score - a.score; });
    return scored;
  };

  UtilityAI.prototype.pickBest = function (ctx) {
    var scored = this.evaluateAll(ctx);
    if (scored.length === 0) return null;
    var best = scored[0];
    if (best.score < this.minScore) return null;
    if (this.current && best.action !== this.current) {
      var currentScore = 0;
      for (var i = 0; i < scored.length; i++) {
        if (scored[i].action === this.current) currentScore = scored[i].score;
      }
      if (best.score < currentScore * (1 + this.hysteresis)) {
        return { action: this.current, score: currentScore, kept: true };
      }
    }
    return best;
  };

  /*
   * 每幀呼叫：冷卻計時、依間隔重新決策、執行目前動作。
   * 回傳目前動作（或 null）。
   */
  UtilityAI.prototype.update = function (dt, ctx) {
    var i;
    for (i = 0; i < this.actions.length; i++) {
      if (this.actions[i].cooldownTimer > 0) {
        this.actions[i].cooldownTimer -= dt;
      }
    }
    this._timer -= dt;
    if (this._timer <= 0 || !this.current) {
      this._timer = this.decisionInterval;
      var picked = this.pickBest(ctx);
      var next = picked ? picked.action : null;
      if (next !== this.current) {
        this.history.push({
          from: this.current ? this.current.name : null,
          to: next ? next.name : null,
          score: picked ? picked.score : 0
        });
        if (this.history.length > 64) this.history.shift();
        this.current = next;
      }
    }
    if (this.current && typeof this.current.execute === 'function') {
      var result = this.current.execute(ctx, dt);
      if (result === 'done' || result === BT.SUCCESS) {
        this.current.cooldownTimer = this.current.cooldown;
        this.current = null;
        this._timer = 0;
      }
    }
    return this.current;
  };

  /* ================================================================
   * 感知：視野錐、聽覺、記憶衰減、警覺度
   * ================================================================ */

  /*
   * 視野判定：距離、角度（fovDeg 全角）、LOS 三重檢查。
   * observer: {pos/position/x,y, heading}；options {range, fovDeg,
   * grid（格子 LOS）, losFn(a,b)->bool, peripheralRange}
   * peripheralRange 內不看角度（近身感知）。
   */
  function canSee(observer, target, options) {
    options = options || {};
    var obsPos = agentPos(observer);
    var targetPos = targetPoint(target);
    var range = (options.range === undefined) ? 300 : options.range;
    var dist = vecDist(obsPos, targetPos);
    if (dist > range) return false;
    var peripheral = options.peripheralRange || 0;
    if (dist > peripheral) {
      var fovDeg = (options.fovDeg === undefined) ? 120 : options.fovDeg;
      if (fovDeg < 360) {
        var heading = isFiniteNumber(observer.heading)
          ? observer.heading
          : vecAngle(agentVel(observer));
        var toTarget = Math.atan2(
          targetPos.y - obsPos.y, targetPos.x - obsPos.x);
        var diff = Math.abs(angleDiff(toTarget, heading));
        if (diff > (fovDeg * Math.PI / 180) / 2) return false;
      }
    }
    if (typeof options.losFn === 'function') {
      return !!options.losFn(obsPos, targetPos);
    }
    if (options.grid) {
      var a = options.grid.worldToCell(obsPos.x, obsPos.y);
      var b = options.grid.worldToCell(targetPos.x, targetPos.y);
      return hasLineOfSight(options.grid, a, b);
    }
    return true;
  }

  /* 視野強度 0..1：越近、越正前方越強（供警覺累積速率） */
  function visionStrength(observer, target, options) {
    options = options || {};
    if (!canSee(observer, target, options)) return 0;
    var range = options.range || 300;
    var dist = vecDist(agentPos(observer), targetPoint(target));
    var distFactor = 1 - clamp(dist / range, 0, 1);
    var heading = isFiniteNumber(observer.heading)
      ? observer.heading : vecAngle(agentVel(observer));
    var toTarget = Math.atan2(
      targetPoint(target).y - agentPos(observer).y,
      targetPoint(target).x - agentPos(observer).x);
    var angleFactor = 1 - Math.abs(angleDiff(toTarget, heading)) / Math.PI;
    return clamp(distFactor * 0.7 + angleFactor * 0.3, 0, 1);
  }

  /* 噪音事件：loudness 為可聽半徑（世界單位） */
  function makeNoise(pos, loudness, source) {
    return {
      pos: { x: pos.x, y: pos.y },
      loudness: loudness || 100,
      source: source || null,
      time: 0
    };
  }

  /*
   * 聽覺判定：距離衰減後強度 = loudness / (1 + dist) 形式化為
   * effectiveRange = loudness * hearingSensitivity；
   * options.wallAttenuation + grid 時，隔牆再乘衰減係數。
   */
  function canHear(listener, noise, options) {
    options = options || {};
    var sensitivity = options.hearingSensitivity || 1;
    var effective = noise.loudness * sensitivity;
    var dist = vecDist(agentPos(listener), noise.pos);
    if (dist > effective) return { heard: false, strength: 0, dist: dist };
    var strength = 1 - dist / effective;
    if (options.grid && options.wallAttenuation) {
      var a = options.grid.worldToCell(agentPos(listener).x, agentPos(listener).y);
      var b = options.grid.worldToCell(noise.pos.x, noise.pos.y);
      if (!hasLineOfSight(options.grid, a, b)) {
        strength *= options.wallAttenuation;
      }
    }
    var threshold = options.threshold || 0.05;
    return { heard: strength >= threshold, strength: strength, dist: dist };
  }

  /*
   * 感知記憶：記住目標最後已知位置與信心，
   * 未目擊時信心指數衰減，歸零後遺忘。
   */
  function PerceptionMemory(options) {
    options = options || {};
    this.decayRate = options.decayRate || 0.15; /* 每秒衰減比例 */
    this.forgetThreshold = options.forgetThreshold || 0.05;
    this.entries = new Map(); /* id -> {pos, vel, confidence, lastSeen, seen} */
    this.time = 0;
  }

  PerceptionMemory.prototype.observe = function (id, pos, vel) {
    this.entries.set(id, {
      pos: { x: pos.x, y: pos.y },
      vel: vel ? { x: vel.x, y: vel.y } : { x: 0, y: 0 },
      confidence: 1,
      lastSeen: this.time,
      seen: true
    });
  };

  PerceptionMemory.prototype.update = function (dt, visibleIds) {
    this.time += dt;
    var visible = {};
    (visibleIds || []).forEach(function (id) { visible[id] = true; });
    var self = this;
    var forgotten = [];
    this.entries.forEach(function (entry, id) {
      if (visible[id]) {
        entry.seen = true;
        entry.confidence = 1;
        entry.lastSeen = self.time;
      } else {
        entry.seen = false;
        entry.confidence *= Math.exp(-self.decayRate * dt);
        /* 以最後速度外推位置，不確定性隨時間擴大 */
        entry.pos = vecAdd(entry.pos, vecScale(entry.vel, dt));
        if (entry.confidence < self.forgetThreshold) forgotten.push(id);
      }
    });
    forgotten.forEach(function (id) { self.entries.delete(id); });
    return forgotten;
  };

  PerceptionMemory.prototype.get = function (id) {
    return this.entries.get(id) || null;
  };

  PerceptionMemory.prototype.lastKnownPos = function (id) {
    var entry = this.entries.get(id);
    return entry ? { x: entry.pos.x, y: entry.pos.y } : null;
  };

  PerceptionMemory.prototype.isSeen = function (id) {
    var entry = this.entries.get(id);
    return !!(entry && entry.seen);
  };

  /* 不確定半徑：信心越低，搜索範圍越大 */
  PerceptionMemory.prototype.uncertaintyRadius = function (id, baseRadius) {
    var entry = this.entries.get(id);
    if (!entry) return Infinity;
    var base = baseRadius || 20;
    return base / Math.max(entry.confidence, 0.01);
  };

  /*
   * 警覺度模型：刺激累積、自然衰減，
   * 等級 unaware < suspicious < alert < combat。
   */
  function Alertness(options) {
    options = options || {};
    this.value = 0; /* 0..1 */
    this.decayRate = options.decayRate || 0.05;
    this.thresholds = options.thresholds || {
      suspicious: 0.25, alert: 0.6, combat: 0.9
    };
    this.lastStimulusPos = null;
    this.lastStimulusTime = -Infinity;
    this.time = 0;
  }

  Alertness.prototype.addStimulus = function (amount, pos) {
    this.value = clamp(this.value + amount, 0, 1);
    if (pos) this.lastStimulusPos = { x: pos.x, y: pos.y };
    this.lastStimulusTime = this.time;
    return this.level();
  };

  Alertness.prototype.update = function (dt, decayScale) {
    this.time += dt;
    var scale = (decayScale === undefined) ? 1 : decayScale;
    /* 交戰狀態衰減較慢 */
    if (this.value >= this.thresholds.combat) scale *= 0.3;
    this.value = clamp(this.value - this.decayRate * scale * dt, 0, 1);
    return this.level();
  };

  Alertness.prototype.level = function () {
    if (this.value >= this.thresholds.combat) return 'combat';
    if (this.value >= this.thresholds.alert) return 'alert';
    if (this.value >= this.thresholds.suspicious) return 'suspicious';
    return 'unaware';
  };

  Alertness.prototype.reset = function () {
    this.value = 0;
    this.lastStimulusPos = null;
  };

  /*
   * 感知感測器整合：視野 + 聽覺 + 記憶 + 警覺，
   * 每幀 sense(targets, noises, dt) 回傳目前可見/可聽清單。
   */
  function Sensor(observer, options) {
    options = options || {};
    this.observer = observer;
    this.options = options;
    this.memory = new PerceptionMemory(options.memory);
    this.alertness = new Alertness(options.alertness);
  }

  Sensor.prototype.sense = function (targets, noises, dt) {
    var visible = [];
    var heard = [];
    var i;
    for (i = 0; i < (targets || []).length; i++) {
      var target = targets[i];
      var strength = visionStrength(this.observer, target, this.options);
      if (strength > 0) {
        visible.push({ target: target, strength: strength });
        var id = target.id !== undefined ? target.id : i;
        this.memory.observe(id, agentPos(target), agentVel(target));
        this.alertness.addStimulus(
          strength * (this.options.visionAlertRate || 0.8) * dt,
          agentPos(target));
      }
    }
    for (i = 0; i < (noises || []).length; i++) {
      var result = canHear(this.observer, noises[i], this.options);
      if (result.heard) {
        heard.push({ noise: noises[i], strength: result.strength });
        this.alertness.addStimulus(
          result.strength * (this.options.hearingAlertRate || 0.4),
          noises[i].pos);
      }
    }
    var visibleIds = visible.map(function (v, idx) {
      return v.target.id !== undefined ? v.target.id : idx;
    });
    this.memory.update(dt, visibleIds);
    /* 正在目擊時不衰減警覺 */
    this.alertness.update(dt, visible.length ? 0 : 1);
    return {
      visible: visible,
      heard: heard,
      alertLevel: this.alertness.level(),
      alertValue: this.alertness.value
    };
  };

  /* ================================================================
   * 決策輔助：目標選擇、隊形、群體協調、影響力地圖
   * ================================================================ */

  /*
   * 目標評分：距離、血量、威脅、是否可見等加權。
   * candidate 形狀：{pos/x/y, hp, maxHp, threat, id, alive}
   * options: {mode:'nearest'|'weakest'|'threat'|'balanced', weights, maxRange}
   */
  function scoreTarget(self, candidate, options) {
    options = options || {};
    var weights = options.weights || {};
    var dist = vecDist(agentPos(self), agentPos(candidate));
    var maxRange = options.maxRange || 600;
    var distScore = 1 - clamp(dist / maxRange, 0, 1);
    var hpFrac = (candidate.maxHp && candidate.hp !== undefined)
      ? clamp(candidate.hp / candidate.maxHp, 0, 1) : 1;
    var weakScore = 1 - hpFrac;
    var threatScore = clamp((candidate.threat || 0) / 100, 0, 1);
    var visibleBonus = candidate.visible ? 0.2 : 0;
    var mode = options.mode || 'balanced';
    if (mode === 'nearest') return distScore;
    if (mode === 'weakest') return weakScore * 0.8 + distScore * 0.2;
    if (mode === 'threat') return threatScore * 0.8 + distScore * 0.2;
    var wDist = weights.distance === undefined ? 0.45 : weights.distance;
    var wWeak = weights.weakness === undefined ? 0.3 : weights.weakness;
    var wThreat = weights.threat === undefined ? 0.25 : weights.threat;
    var total = wDist + wWeak + wThreat;
    return (distScore * wDist + weakScore * wWeak +
      threatScore * wThreat) / Math.max(total, 1e-9) + visibleBonus;
  }

  function selectTarget(self, candidates, options) {
    options = options || {};
    var best = null;
    var bestScore = -Infinity;
    var scored = [];
    for (var i = 0; i < (candidates || []).length; i++) {
      var c = candidates[i];
      if (c.alive === false) continue;
      if (c.hp !== undefined && c.hp <= 0) continue;
      var dist = vecDist(agentPos(self), agentPos(c));
      if (options.maxRange && dist > options.maxRange) continue;
      if (typeof options.filter === 'function' && !options.filter(c)) continue;
      var score = scoreTarget(self, c, options);
      scored.push({ target: c, score: score, dist: dist });
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    scored.sort(function (a, b) { return b.score - a.score; });
    return { target: best, score: bestScore, ranked: scored };
  }

  /*
   * 隊形偏移：以領隊為原點、面朝 +x 的局部座標。
   * type: 'line'（橫列）|'column'（縱隊）|'wedge'（楔形）|
   *       'circle'（環形）|'diamond'（菱形）|'vee'
   */
  function formationOffsets(type, count, spacing) {
    var s = spacing || 32;
    var offsets = [];
    var i;
    if (count <= 0) return offsets;
    if (type === 'line') {
      for (i = 0; i < count; i++) {
        offsets.push({ x: 0, y: (i - (count - 1) / 2) * s });
      }
    } else if (type === 'column') {
      for (i = 0; i < count; i++) {
        offsets.push({ x: -i * s, y: 0 });
      }
    } else if (type === 'wedge' || type === 'vee') {
      offsets.push({ x: 0, y: 0 });
      var placed = 1;
      var row = 1;
      while (placed < count) {
        for (var sideSign = -1; sideSign <= 1 && placed < count; sideSign += 2) {
          offsets.push({ x: -row * s, y: sideSign * row * s * 0.8 });
          placed++;
        }
        row++;
      }
    } else if (type === 'circle') {
      var radius = Math.max(s, (count * s) / (Math.PI * 2));
      for (i = 0; i < count; i++) {
        var angle = (i / count) * Math.PI * 2;
        offsets.push({
          x: Math.cos(angle) * radius,
          y: Math.sin(angle) * radius
        });
      }
    } else if (type === 'diamond') {
      var slots = [
        { x: s, y: 0 }, { x: 0, y: -s }, { x: 0, y: s }, { x: -s, y: 0 },
        { x: s, y: -s }, { x: s, y: s }, { x: -s, y: -s }, { x: -s, y: s }
      ];
      offsets.push({ x: 0, y: 0 });
      for (i = 1; i < count; i++) {
        var ring = Math.floor((i - 1) / slots.length) + 1;
        var slot = slots[(i - 1) % slots.length];
        offsets.push({ x: slot.x * ring, y: slot.y * ring });
      }
    } else {
      /* 未知隊形退回橫列 */
      return formationOffsets('line', count, spacing);
    }
    return offsets.slice(0, count);
  }

  /* 隊形世界座標：依領隊位置與朝向旋轉偏移 */
  function formationPositions(leaderPos, heading, type, count, spacing) {
    var offsets = formationOffsets(type, count, spacing);
    return offsets.map(function (offset) {
      var rotated = vecRotate(offset, heading || 0);
      return vecAdd(leaderPos, rotated);
    });
  }

  /*
   * 槽位指派：貪婪最近配對（所有 agent-slot 距離排序後依序指派），
   * 避免交叉路徑。回傳 [{agent, slot, pos, dist}]。
   */
  function assignSlots(agents, slotPositions) {
    var pairs = [];
    var i;
    var j;
    for (i = 0; i < agents.length; i++) {
      for (j = 0; j < slotPositions.length; j++) {
        pairs.push({
          agentIndex: i,
          slotIndex: j,
          dist: vecDist(agentPos(agents[i]), slotPositions[j])
        });
      }
    }
    pairs.sort(function (a, b) { return a.dist - b.dist; });
    var usedAgents = {};
    var usedSlots = {};
    var assignments = [];
    for (i = 0; i < pairs.length; i++) {
      var pair = pairs[i];
      if (usedAgents[pair.agentIndex] || usedSlots[pair.slotIndex]) continue;
      usedAgents[pair.agentIndex] = true;
      usedSlots[pair.slotIndex] = true;
      assignments.push({
        agent: agents[pair.agentIndex],
        slot: pair.slotIndex,
        pos: slotPositions[pair.slotIndex],
        dist: pair.dist
      });
      if (assignments.length >= Math.min(agents.length, slotPositions.length)) {
        break;
      }
    }
    assignments.sort(function (a, b) { return a.slot - b.slot; });
    return assignments;
  }

  /*
   * 群體協調器：管理一隊單位的隊形槽位，
   * 每幀 update 回傳每單位的目標位置與 arrive 力。
   */
  function GroupCoordinator(options) {
    options = options || {};
    this.agents = [];
    this.formation = options.formation || 'wedge';
    this.spacing = options.spacing || 36;
    this.assignments = [];
  }

  GroupCoordinator.prototype.addAgent = function (agent) {
    if (this.agents.indexOf(agent) === -1) this.agents.push(agent);
    return this;
  };

  GroupCoordinator.prototype.removeAgent = function (agent) {
    var idx = this.agents.indexOf(agent);
    if (idx !== -1) this.agents.splice(idx, 1);
    return this;
  };

  GroupCoordinator.prototype.setFormation = function (type, spacing) {
    this.formation = type;
    if (spacing) this.spacing = spacing;
    return this;
  };

  /* 依錨點（領隊位置/朝向）重新指派槽位 */
  GroupCoordinator.prototype.assign = function (anchorPos, heading) {
    var positions = formationPositions(
      anchorPos, heading, this.formation, this.agents.length, this.spacing);
    this.assignments = assignSlots(this.agents, positions);
    return this.assignments;
  };

  /* 回傳 [{agent, target, force}]，force 為 arrive 轉向力 */
  GroupCoordinator.prototype.update = function (anchorPos, heading, options) {
    options = options || {};
    if (options.reassign !== false) this.assign(anchorPos, heading);
    var results = [];
    for (var i = 0; i < this.assignments.length; i++) {
      var assignment = this.assignments[i];
      results.push({
        agent: assignment.agent,
        target: assignment.pos,
        slot: assignment.slot,
        force: arrive(assignment.agent, assignment.pos,
          options.slowRadius || 50)
      });
    }
    return results;
  };

  /* 群體重心與平均速度 */
  function groupCenter(agents) {
    if (!agents || agents.length === 0) return { x: 0, y: 0 };
    var sum = { x: 0, y: 0 };
    for (var i = 0; i < agents.length; i++) {
      sum = vecAdd(sum, agentPos(agents[i]));
    }
    return vecScale(sum, 1 / agents.length);
  }

  function groupAverageVelocity(agents) {
    if (!agents || agents.length === 0) return { x: 0, y: 0 };
    var sum = { x: 0, y: 0 };
    for (var i = 0; i < agents.length; i++) {
      sum = vecAdd(sum, agentVel(agents[i]));
    }
    return vecScale(sum, 1 / agents.length);
  }

  /*
   * 影響力地圖：多頻道（threat / ally / 自訂）格子場，
   * 來源以半徑衰減擴散；可查值、梯度與最佳格。
   */
  function InfluenceMap(width, height, options) {
    options = options || {};
    this.width = width;
    this.height = height;
    this.cellSize = options.cellSize || 32;
    this.originX = options.originX || 0;
    this.originY = options.originY || 0;
    this.channels = {};
    this.decayRate = options.decayRate || 0;
  }

  InfluenceMap.prototype._channel = function (name) {
    if (!this.channels[name]) {
      this.channels[name] = new Float64Array(this.width * this.height);
    }
    return this.channels[name];
  };

  InfluenceMap.prototype.worldToCell = function (wx, wy) {
    return {
      x: Math.floor((wx - this.originX) / this.cellSize),
      y: Math.floor((wy - this.originY) / this.cellSize)
    };
  };

  InfluenceMap.prototype.cellToWorld = function (cx, cy) {
    return {
      x: this.originX + (cx + 0.5) * this.cellSize,
      y: this.originY + (cy + 0.5) * this.cellSize
    };
  };

  /*
   * 加入影響來源：strength 可正可負，radius 為世界單位，
   * falloff: 'linear'|'quadratic'|'gaussian'
   */
  InfluenceMap.prototype.addSource = function (channel, wx, wy, strength, radius, falloff) {
    var data = this._channel(channel);
    var center = this.worldToCell(wx, wy);
    var cellRadius = Math.ceil(radius / this.cellSize);
    for (var y = center.y - cellRadius; y <= center.y + cellRadius; y++) {
      for (var x = center.x - cellRadius; x <= center.x + cellRadius; x++) {
        if (x < 0 || y < 0 || x >= this.width || y >= this.height) continue;
        var world = this.cellToWorld(x, y);
        var dist = Math.hypot(world.x - wx, world.y - wy);
        if (dist > radius) continue;
        var t = 1 - dist / radius;
        var factor;
        if (falloff === 'quadratic') factor = t * t;
        else if (falloff === 'gaussian') {
          var sigma = radius / 2;
          factor = Math.exp(-(dist * dist) / (2 * sigma * sigma));
        } else factor = t;
        data[y * this.width + x] += strength * factor;
      }
    }
    return this;
  };

  InfluenceMap.prototype.queryCell = function (channel, cx, cy) {
    var data = this.channels[channel];
    if (!data) return 0;
    if (cx < 0 || cy < 0 || cx >= this.width || cy >= this.height) return 0;
    return data[cy * this.width + cx];
  };

  InfluenceMap.prototype.query = function (channel, wx, wy) {
    var cell = this.worldToCell(wx, wy);
    return this.queryCell(channel, cell.x, cell.y);
  };

  /* 雙線性取樣（平滑版 query） */
  InfluenceMap.prototype.sample = function (channel, wx, wy) {
    var fx = (wx - this.originX) / this.cellSize - 0.5;
    var fy = (wy - this.originY) / this.cellSize - 0.5;
    var x0 = Math.floor(fx);
    var y0 = Math.floor(fy);
    var tx = fx - x0;
    var ty = fy - y0;
    var v00 = this.queryCell(channel, x0, y0);
    var v10 = this.queryCell(channel, x0 + 1, y0);
    var v01 = this.queryCell(channel, x0, y0 + 1);
    var v11 = this.queryCell(channel, x0 + 1, y0 + 1);
    return lerp(lerp(v00, v10, tx), lerp(v01, v11, tx), ty);
  };

  /* 梯度：值上升最快方向（有限差分） */
  InfluenceMap.prototype.gradient = function (channel, wx, wy) {
    var e = this.cellSize;
    var dx = this.sample(channel, wx + e, wy) -
      this.sample(channel, wx - e, wy);
    var dy = this.sample(channel, wx, wy + e) -
      this.sample(channel, wx, wy - e);
    return { x: dx / (2 * e), y: dy / (2 * e) };
  };

  /* 組合分數：例如 ally - threat，找最佳/最差格 */
  InfluenceMap.prototype.combinedAt = function (weights, cx, cy) {
    var total = 0;
    for (var channel in weights) {
      if (Object.prototype.hasOwnProperty.call(weights, channel)) {
        total += weights[channel] * this.queryCell(channel, cx, cy);
      }
    }
    return total;
  };

  InfluenceMap.prototype.bestCell = function (weights, nearWorld, radius) {
    var best = null;
    var bestScore = -Infinity;
    var center = nearWorld
      ? this.worldToCell(nearWorld.x, nearWorld.y)
      : { x: Math.floor(this.width / 2), y: Math.floor(this.height / 2) };
    var cellRadius = radius
      ? Math.ceil(radius / this.cellSize)
      : Math.max(this.width, this.height);
    for (var y = center.y - cellRadius; y <= center.y + cellRadius; y++) {
      for (var x = center.x - cellRadius; x <= center.x + cellRadius; x++) {
        if (x < 0 || y < 0 || x >= this.width || y >= this.height) continue;
        var score = this.combinedAt(weights, x, y);
        if (score > bestScore) {
          bestScore = score;
          best = { x: x, y: y, score: score, world: this.cellToWorld(x, y) };
        }
      }
    }
    return best;
  };

  InfluenceMap.prototype.decay = function (dt) {
    if (!this.decayRate) return;
    var factor = Math.exp(-this.decayRate * dt);
    for (var channel in this.channels) {
      if (!Object.prototype.hasOwnProperty.call(this.channels, channel)) continue;
      var data = this.channels[channel];
      for (var i = 0; i < data.length; i++) data[i] *= factor;
    }
  };

  InfluenceMap.prototype.clear = function (channel) {
    if (channel) {
      if (this.channels[channel]) this.channels[channel].fill(0);
    } else {
      for (var name in this.channels) {
        if (Object.prototype.hasOwnProperty.call(this.channels, name)) {
          this.channels[name].fill(0);
        }
      }
    }
  };

  /* ================================================================
   * GOAP-lite：目標導向行動規劃
   * 世界狀態為扁平物件；前置條件可為值、{op, value} 或函式；
   * 效果可為值（設定）或 {add: n}（增減）。
   * 規劃以 A* 在狀態空間搜尋，啟發 = 未滿足目標條件數。
   * ================================================================ */

  function GoapAction(name, options) {
    options = options || {};
    this.name = name;
    this.cost = (options.cost === undefined) ? 1 : options.cost;
    this.preconditions = options.preconditions || {};
    this.effects = options.effects || {};
    this.execute = options.execute || null;
    /* 動態成本：costFn(state) 覆寫固定 cost */
    this.costFn = options.costFn || null;
  }

  GoapAction.prototype.costIn = function (state) {
    if (typeof this.costFn === 'function') {
      var c = this.costFn(state);
      if (isFiniteNumber(c) && c >= 0) return c;
    }
    return this.cost;
  };

  function conditionMet(actual, condition) {
    if (typeof condition === 'function') return !!condition(actual);
    if (condition && typeof condition === 'object' && condition.op) {
      var v = condition.value;
      switch (condition.op) {
        case '>=': return actual >= v;
        case '>': return actual > v;
        case '<=': return actual <= v;
        case '<': return actual < v;
        case '!=': return actual !== v;
        case '==': return actual === v;
        default: return actual === v;
      }
    }
    return actual === condition;
  }

  function conditionsMet(state, conditions) {
    for (var key in conditions) {
      if (!Object.prototype.hasOwnProperty.call(conditions, key)) continue;
      if (!conditionMet(state[key], conditions[key])) return false;
    }
    return true;
  }

  function countUnmet(state, conditions) {
    var count = 0;
    for (var key in conditions) {
      if (!Object.prototype.hasOwnProperty.call(conditions, key)) continue;
      if (!conditionMet(state[key], conditions[key])) count++;
    }
    return count;
  }

  function applyEffects(state, effects) {
    var next = {};
    var key;
    for (key in state) {
      if (Object.prototype.hasOwnProperty.call(state, key)) next[key] = state[key];
    }
    for (key in effects) {
      if (!Object.prototype.hasOwnProperty.call(effects, key)) continue;
      var effect = effects[key];
      if (effect && typeof effect === 'object' &&
          isFiniteNumber(effect.add)) {
        next[key] = (isFiniteNumber(next[key]) ? next[key] : 0) + effect.add;
      } else {
        next[key] = effect;
      }
    }
    return next;
  }

  function goapStateKey(state) {
    var keys = Object.keys(state).sort();
    var parts = [];
    for (var i = 0; i < keys.length; i++) {
      parts.push(keys[i] + '=' + JSON.stringify(state[keys[i]]));
    }
    return parts.join('|');
  }

  /*
   * GOAP 規劃：回傳 {found, actions（GoapAction 陣列）, actionNames,
   * cost, finalState, expanded}。options.maxIterations 防爆炸。
   */
  function planGOAP(actions, initialState, goalState, options) {
    options = options || {};
    var maxIterations = options.maxIterations || 4096;
    if (conditionsMet(initialState, goalState)) {
      return {
        found: true, actions: [], actionNames: [], cost: 0,
        finalState: initialState, expanded: 0
      };
    }
    var open = new MinHeap();
    var startKey = goapStateKey(initialState);
    var nodes = new Map(); /* key -> {state, g, parentKey, action} */
    nodes.set(startKey, {
      state: initialState, g: 0, parentKey: null, action: null
    });
    open.push(startKey, countUnmet(initialState, goalState));
    var closed = new Set();
    var expanded = 0;

    while (!open.isEmpty() && expanded < maxIterations) {
      var currentKey = open.pop();
      if (closed.has(currentKey)) continue;
      closed.add(currentKey);
      expanded++;
      var node = nodes.get(currentKey);
      if (conditionsMet(node.state, goalState)) {
        var plan = [];
        var cursor = node;
        while (cursor && cursor.action) {
          plan.push(cursor.action);
          cursor = nodes.get(cursor.parentKey);
        }
        plan.reverse();
        return {
          found: true,
          actions: plan,
          actionNames: plan.map(function (a) { return a.name; }),
          cost: node.g,
          finalState: node.state,
          expanded: expanded
        };
      }
      for (var i = 0; i < actions.length; i++) {
        var action = actions[i];
        if (!conditionsMet(node.state, action.preconditions)) continue;
        var nextState = applyEffects(node.state, action.effects);
        var nextKey = goapStateKey(nextState);
        if (closed.has(nextKey)) continue;
        var g = node.g + action.costIn(node.state);
        var existing = nodes.get(nextKey);
        if (existing && existing.g <= g) continue;
        nodes.set(nextKey, {
          state: nextState, g: g, parentKey: currentKey, action: action
        });
        open.push(nextKey, g + countUnmet(nextState, goalState));
      }
    }
    return {
      found: false, actions: [], actionNames: [], cost: Infinity,
      finalState: null, expanded: expanded
    };
  }

  /*
   * GOAP 執行器：持有計畫，逐步執行；動作失敗或世界改變時重規劃。
   * execute 回傳 'running'|'success'|'failure'（或 BT 狀態）。
   */
  function GoapAgent(actions, options) {
    options = options || {};
    this.actions = actions || [];
    this.options = options;
    this.plan = [];
    this.planIndex = 0;
    this.goal = null;
    this.replanCount = 0;
  }

  GoapAgent.prototype.setGoal = function (goal, state) {
    this.goal = goal;
    return this.replan(state);
  };

  GoapAgent.prototype.replan = function (state) {
    if (!this.goal) return { found: false, actions: [] };
    var result = planGOAP(this.actions, state, this.goal, this.options);
    this.plan = result.found ? result.actions : [];
    this.planIndex = 0;
    this.replanCount++;
    this.lastPlanResult = result;
    return result;
  };

  GoapAgent.prototype.currentAction = function () {
    return this.planIndex < this.plan.length
      ? this.plan[this.planIndex] : null;
  };

  GoapAgent.prototype.isDone = function (state) {
    if (state && this.goal) return conditionsMet(state, this.goal);
    return this.planIndex >= this.plan.length;
  };

  /* 推進一步；回傳 'running'|'done'|'failed'|'no-plan' */
  GoapAgent.prototype.step = function (state, dt, ctx) {
    if (this.isDone(state)) return 'done';
    var action = this.currentAction();
    if (!action) {
      var replanned = this.replan(state);
      if (!replanned.found || replanned.actions.length === 0) {
        return this.isDone(state) ? 'done' : 'no-plan';
      }
      action = this.currentAction();
    }
    if (!conditionsMet(state, action.preconditions)) {
      var retry = this.replan(state);
      if (!retry.found) return 'failed';
      action = this.currentAction();
      if (!action) return 'done';
    }
    var result = typeof action.execute === 'function'
      ? action.execute(state, dt, ctx)
      : 'success';
    if (result === 'running' || result === BT.RUNNING) return 'running';
    if (result === 'failure' || result === BT.FAILURE || result === false) {
      var recovered = this.replan(state);
      return recovered.found ? 'running' : 'failed';
    }
    this.planIndex++;
    return this.isDone(state) ? 'done' : 'running';
  };

  /* ================================================================
   * 匯出
   * ================================================================ */

  var ai = {
    /* 基礎 */
    createRng: createRng,
    vec: vec,
    vecAdd: vecAdd,
    vecSub: vecSub,
    vecScale: vecScale,
    vecNorm: vecNorm,
    vecLen: vecLen,
    vecDist: vecDist,
    vecDot: vecDot,
    vecAngle: vecAngle,
    vecFromAngle: vecFromAngle,
    angleDiff: angleDiff,
    clamp: clamp,
    lerp: lerp,

    /* 格子與尋路 */
    Grid: Grid,
    MinHeap: MinHeap,
    heuristics: heuristics,
    findPath: findPath,
    findPathBidirectional: findPathBidirectional,
    dijkstra: dijkstra,
    bfsField: bfsField,
    reachableSet: reachableSet,
    pathCost: pathCost,
    smoothPath: smoothPath,
    validatePath: validatePath,
    FlowField: FlowField,
    buildFlowField: buildFlowField,
    PathCache: PathCache,
    RepathHelper: RepathHelper,
    ReservationTable: ReservationTable,

    /* 視線 */
    lineCells: lineCells,
    bresenhamCells: bresenhamCells,
    hasLineOfSight: hasLineOfSight,
    visibleCells: visibleCells,
    findCoverPoints: findCoverPoints,

    /* Steering */
    seek: seek,
    flee: flee,
    arrive: arrive,
    arriveInfo: arriveInfo,
    pursue: pursue,
    evade: evade,
    wander: wander,
    createWanderState: createWanderState,
    obstacleAvoidance: obstacleAvoidance,
    wallAvoidance: wallAvoidance,
    wallFollowing: wallFollowing,
    segmentIntersection: segmentIntersection,
    separation: separation,
    alignment: alignment,
    cohesion: cohesion,
    flock: flock,
    SpatialHash: SpatialHash,
    Boids: Boids,
    containment: containment,
    leaderFollowing: leaderFollowing,
    pathFollowing: pathFollowing,
    hide: hide,
    interpose: interpose,
    offsetPursuit: offsetPursuit,
    applySteering: applySteering,
    combineSteering: combineSteering,
    predictPosition: predictPosition,

    /* FSM */
    FSM: FSM,
    createEnemyBrain: createEnemyBrain,

    /* 行為樹 */
    BT: BT,
    Blackboard: Blackboard,
    Sequence: BTSequence,
    Selector: BTSelector,
    Parallel: BTParallel,
    Inverter: BTInverter,
    Repeater: BTRepeater,
    Succeeder: BTSucceeder,
    Failer: BTFailer,
    Cooldown: BTCooldown,
    Condition: BTCondition,
    Action: BTAction,
    Wait: BTWait,
    btDump: btDump,
    btCountNodes: btCountNodes,
    createEnemyBT: createEnemyBT,

    /* 效用 AI */
    responseCurves: responseCurves,
    Consideration: Consideration,
    UtilityAction: UtilityAction,
    UtilityAI: UtilityAI,

    /* 感知 */
    canSee: canSee,
    visionStrength: visionStrength,
    makeNoise: makeNoise,
    canHear: canHear,
    PerceptionMemory: PerceptionMemory,
    Alertness: Alertness,
    Sensor: Sensor,

    /* 決策輔助 */
    scoreTarget: scoreTarget,
    selectTarget: selectTarget,
    formationOffsets: formationOffsets,
    formationPositions: formationPositions,
    assignSlots: assignSlots,
    GroupCoordinator: GroupCoordinator,
    groupCenter: groupCenter,
    groupAverageVelocity: groupAverageVelocity,
    InfluenceMap: InfluenceMap,

    /* GOAP */
    GoapAction: GoapAction,
    planGOAP: planGOAP,
    GoapAgent: GoapAgent,
    conditionsMet: conditionsMet,
    applyEffects: applyEffects
  };

  E.ai = ai;
  KOS.engine.ai = ai;
})();
