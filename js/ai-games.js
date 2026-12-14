// ============================================================
// WhiskyBoss Everything — AI 實驗室：棋盤遊戲 AI 與求解器
// 純邏輯模組（無 DOM），可在瀏覽器與 Node vm 中載入。
// 內容：通用搜尋（minimax / alpha-beta / negamax / 疊代加深 /
// 置換表 Zobrist / 著法排序 / 靜態搜尋 / 主變例）、MCTS (UCT)、
// 井字棋、四子棋、黑白棋、五子棋、西洋棋、西洋跳棋，
// 以及八數碼 A*、N 皇后、數獨、迷宮尋路等求解器示範，
// 最後是自我對弈 / 錦標賽 / Elo / 難度分級輔助工具。
//
// 通用遊戲介面（adapter）約定：
//   legalMoves(state)        -> 著法陣列（空陣列代表終局或需 pass）
//   apply(state, move)       -> 新狀態（不修改原狀態）
//   isTerminal(state)        -> 是否終局
//   result(state)            -> 終局勝者 1 / -1，平局 0，未終局 null
//   currentPlayer(state)     -> 輪到誰下：1 或 -1
//   evaluate(state)          -> （選用）以「輪到下棋者」視角的評分
// 玩家編號一律用 1 與 -1，0 代表空格 / 平局。
// ============================================================
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  KOS.ai = KOS.ai || {};

  // ----------------------------------------------------------
  // 基礎工具：種子亂數、雜湊、優先佇列
  // ----------------------------------------------------------

  // mulberry32：小而快的種子 PRNG，回傳 [0,1) 亂數函式。
  function makeRng(seed) {
    var a = (seed === undefined ? 123456789 : seed) >>> 0;
    if (a === 0) a = 0x9e3779b9;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // xmur3 字串種子雜湊：把任意字串種子轉成 32-bit 整數。
  function hashSeed(str) {
    var h = 1779033703 ^ str.length;
    for (var i = 0; i < str.length; i++) {
      h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  }

  function rngFrom(seed) {
    if (typeof seed === 'function') return seed;
    if (typeof seed === 'string') return makeRng(hashSeed(seed));
    return makeRng(seed);
  }

  function randInt(rng, n) { return Math.floor(rng() * n); }

  function choice(rng, arr) {
    if (!arr.length) return null;
    return arr[randInt(rng, arr.length)];
  }

  function shuffle(rng, arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = randInt(rng, i + 1);
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function nowMs() {
    return (typeof performance !== 'undefined' && performance.now)
      ? performance.now() : Date.now();
  }

  // 二元堆積優先佇列（A* / Dijkstra 用），compare(a,b)<0 代表 a 優先。
  function Heap(compare) {
    this.items = [];
    this.compare = compare || function (a, b) { return a - b; };
  }
  Heap.prototype.size = function () { return this.items.length; };
  Heap.prototype.isEmpty = function () { return this.items.length === 0; };
  Heap.prototype.peek = function () { return this.items[0]; };
  Heap.prototype.push = function (item) {
    var items = this.items, cmp = this.compare;
    items.push(item);
    var i = items.length - 1;
    while (i > 0) {
      var parent = (i - 1) >> 1;
      if (cmp(items[i], items[parent]) < 0) {
        var t = items[i]; items[i] = items[parent]; items[parent] = t;
        i = parent;
      } else break;
    }
    return this;
  };
  Heap.prototype.pop = function () {
    var items = this.items, cmp = this.compare;
    if (!items.length) return undefined;
    var top = items[0];
    var last = items.pop();
    if (items.length) {
      items[0] = last;
      var i = 0;
      for (;;) {
        var left = i * 2 + 1, right = left + 1, best = i;
        if (left < items.length && cmp(items[left], items[best]) < 0) best = left;
        if (right < items.length && cmp(items[right], items[best]) < 0) best = right;
        if (best === i) break;
        var t = items[i]; items[i] = items[best]; items[best] = t;
        i = best;
      }
    }
    return top;
  };

  // ----------------------------------------------------------
  // Zobrist 雜湊與置換表（Transposition Table）
  // ----------------------------------------------------------

  // 產生 pieces x squares 的 64-bit（以兩個 32-bit 表示）Zobrist 表。
  function makeZobrist(pieces, squares, seed) {
    var rng = makeRng(seed === undefined ? 0xC0FFEE : seed);
    var table = [];
    for (var p = 0; p < pieces; p++) {
      var row = [];
      for (var s = 0; s < squares; s++) {
        row.push([Math.floor(rng() * 4294967296) >>> 0,
                  Math.floor(rng() * 4294967296) >>> 0]);
      }
      table.push(row);
    }
    var side = [Math.floor(rng() * 4294967296) >>> 0,
                Math.floor(rng() * 4294967296) >>> 0];
    return {
      table: table,
      side: side,
      // 把一格的棋子 XOR 進雜湊（同格再 XOR 一次即還原）。
      xorPiece: function (hash, piece, square) {
        var v = table[piece][square];
        hash[0] = (hash[0] ^ v[0]) >>> 0;
        hash[1] = (hash[1] ^ v[1]) >>> 0;
        return hash;
      },
      xorSide: function (hash) {
        hash[0] = (hash[0] ^ side[0]) >>> 0;
        hash[1] = (hash[1] ^ side[1]) >>> 0;
        return hash;
      },
      key: function (hash) { return hash[0].toString(36) + ':' + hash[1].toString(36); }
    };
  }

  // 置換表：key -> {depth, score, flag, move}
  // flag: 'exact' 精確值、'lower' 下界（beta 截斷）、'upper' 上界。
  function TranspositionTable(maxSize) {
    this.map = new Map();
    this.maxSize = maxSize || 200000;
    this.hits = 0;
    this.stores = 0;
  }
  TranspositionTable.prototype.probe = function (key, depth, alpha, beta) {
    var e = this.map.get(key);
    if (!e) return null;
    this.hits++;
    if (e.depth < depth) return { move: e.move, usable: false };
    if (e.flag === 'exact') return { move: e.move, score: e.score, usable: true };
    if (e.flag === 'lower' && e.score >= beta) {
      return { move: e.move, score: e.score, usable: true };
    }
    if (e.flag === 'upper' && e.score <= alpha) {
      return { move: e.move, score: e.score, usable: true };
    }
    return { move: e.move, usable: false };
  };
  TranspositionTable.prototype.store = function (key, depth, score, flag, move) {
    if (this.map.size >= this.maxSize) {
      // 簡單策略：滿了就清掉最舊的四分之一（Map 保留插入順序）。
      var drop = Math.floor(this.maxSize / 4), it = this.map.keys();
      for (var i = 0; i < drop; i++) {
        var k = it.next();
        if (k.done) break;
        this.map.delete(k.value);
      }
    }
    var old = this.map.get(key);
    if (old && old.depth > depth && old.flag === 'exact') return;
    this.map.set(key, { depth: depth, score: score, flag: flag, move: move });
    this.stores++;
  };
  TranspositionTable.prototype.clear = function () {
    this.map.clear(); this.hits = 0; this.stores = 0;
  };
  TranspositionTable.prototype.size = function () { return this.map.size; };

  var MATE = 1000000;

  // ----------------------------------------------------------
  // 通用搜尋：minimax / alpha-beta / negamax / 疊代加深
  // adapter 需提供 legalMoves / apply / isTerminal / result /
  // currentPlayer；evaluate(state) 以輪到下棋者視角評分。
  // opts: {depth, evaluate, orderMoves(state,moves)->moves,
  //        keyOf(state)->string（啟用置換表）, tt, timeMs,
  //        quiescence: bool, captureMoves(state)->moves}
  // ----------------------------------------------------------

  function terminalScore(game, state, ply) {
    var r = game.result(state);
    if (r === null || r === undefined) return null;
    if (r === 0) return 0;
    // 輪到下棋者已獲勝（少見）給 +MATE，已落敗給 -MATE；
    // 減 ply 讓引擎偏好「快贏、慢輸」。
    return r === game.currentPlayer(state) ? (MATE - ply) : -(MATE - ply);
  }

  function evalOf(game, state, opts) {
    if (opts && opts.evaluate) return opts.evaluate(state);
    if (game.evaluate) return game.evaluate(state);
    return 0;
  }

  function orderedMoves(game, state, moves, opts, ttMove) {
    var list = moves.slice();
    if (opts && opts.orderMoves) list = opts.orderMoves(state, list) || list;
    if (ttMove !== undefined && ttMove !== null) {
      var idx = -1;
      for (var i = 0; i < list.length; i++) {
        if (list[i] === ttMove ||
            JSON.stringify(list[i]) === JSON.stringify(ttMove)) { idx = i; break; }
      }
      if (idx > 0) { list.splice(idx, 1); list.unshift(ttMove); }
    }
    return list;
  }

  // 純 minimax（教學用，無剪枝）：評分以 root 玩家視角。
  function minimax(game, state, opts) {
    opts = opts || {};
    var depth = opts.depth === undefined ? 4 : opts.depth;
    var rootPlayer = game.currentPlayer(state);
    var nodes = 0;
    function search(s, d, ply) {
      nodes++;
      var t = terminalScore(game, s, ply);
      if (t !== null) {
        // terminalScore 以輪到下棋者視角，換算回 root 視角。
        return game.currentPlayer(s) === rootPlayer ? t : -t;
      }
      if (d === 0) {
        var e = evalOf(game, s, opts);
        return game.currentPlayer(s) === rootPlayer ? e : -e;
      }
      var moves = game.legalMoves(s);
      if (!moves.length) return 0;
      var maximizing = game.currentPlayer(s) === rootPlayer;
      var best = maximizing ? -Infinity : Infinity;
      for (var i = 0; i < moves.length; i++) {
        var sc = search(game.apply(s, moves[i]), d - 1, ply + 1);
        if (maximizing ? sc > best : sc < best) best = sc;
      }
      return best;
    }
    var moves = game.legalMoves(state);
    if (!moves.length) return { move: null, score: 0, nodes: nodes, pv: [] };
    var bestMove = moves[0], bestScore = -Infinity;
    for (var i = 0; i < moves.length; i++) {
      var sc = search(game.apply(state, moves[i]), depth - 1, 1);
      if (sc > bestScore) { bestScore = sc; bestMove = moves[i]; }
    }
    return { move: bestMove, score: bestScore, nodes: nodes, pv: [bestMove], depth: depth };
  }

  // negamax + alpha-beta + 置換表 + 靜態搜尋（quiescence-lite）。
  function negamax(game, state, opts) {
    opts = opts || {};
    var depth = opts.depth === undefined ? 4 : opts.depth;
    var tt = opts.tt || (opts.keyOf ? new TranspositionTable(opts.ttSize) : null);
    var deadline = opts.timeMs ? nowMs() + opts.timeMs : Infinity;
    var nodes = 0, qNodes = 0, aborted = false;
    var killers = []; // killers[ply] = [moveA, moveB]

    function quiescence(s, alpha, beta, ply) {
      qNodes++;
      var t = terminalScore(game, s, ply);
      if (t !== null) return t;
      var standPat = evalOf(game, s, opts);
      if (standPat >= beta) return beta;
      if (standPat > alpha) alpha = standPat;
      if (ply > 32) return alpha;
      var caps = opts.captureMoves ? opts.captureMoves(s) : [];
      caps = orderedMoves(game, s, caps, opts, null);
      for (var i = 0; i < caps.length; i++) {
        var sc = -quiescence(game.apply(s, caps[i]), -beta, -alpha, ply + 1);
        if (sc >= beta) return beta;
        if (sc > alpha) alpha = sc;
      }
      return alpha;
    }

    function search(s, d, alpha, beta, ply) {
      nodes++;
      if ((nodes & 2047) === 0 && nowMs() > deadline) { aborted = true; }
      if (aborted) return alpha;
      var t = terminalScore(game, s, ply);
      if (t !== null) return t;
      if (d === 0) {
        return opts.quiescence ? quiescence(s, alpha, beta, ply)
                                : evalOf(game, s, opts);
      }
      var key = null, ttMove = null;
      if (tt && opts.keyOf) {
        key = opts.keyOf(s);
        var hit = tt.probe(key, d, alpha, beta);
        if (hit) {
          ttMove = hit.move;
          if (hit.usable && ply > 0) return hit.score;
        }
      }
      var moves = orderedMoves(game, s, game.legalMoves(s), opts, ttMove);
      // 殺手著法排序：把同層造成截斷的安靜著法往前挪。
      var ks = killers[ply];
      if (ks) {
        for (var k = ks.length - 1; k >= 0; k--) {
          var ki = moves.indexOf(ks[k]);
          if (ki > 0) { moves.splice(ki, 1); moves.unshift(ks[k]); }
        }
      }
      if (!moves.length) return evalOf(game, s, opts);
      var alphaOrig = alpha, bestMove = moves[0], best = -Infinity;
      for (var i = 0; i < moves.length; i++) {
        var sc = -search(game.apply(s, moves[i]), d - 1, -beta, -alpha, ply + 1);
        if (aborted) return alpha;
        if (sc > best) { best = sc; bestMove = moves[i]; }
        if (best > alpha) alpha = best;
        if (alpha >= beta) {
          if (!killers[ply]) killers[ply] = [];
          if (killers[ply].indexOf(moves[i]) < 0) {
            killers[ply].unshift(moves[i]);
            killers[ply] = killers[ply].slice(0, 2);
          }
          break;
        }
      }
      if (tt && key !== null) {
        var flag = best <= alphaOrig ? 'upper'
                 : (best >= beta ? 'lower' : 'exact');
        tt.store(key, d, best, flag, bestMove);
      }
      return best;
    }

    var rootMoves = orderedMoves(game, state, game.legalMoves(state), opts, null);
    if (!rootMoves.length) {
      var ts = terminalScore(game, state, 0);
      return { move: null, score: ts === null ? 0 : ts, nodes: 0, pv: [], depth: depth };
    }
    var alpha = -Infinity, beta = Infinity;
    var bestMove = rootMoves[0], bestScore = -Infinity;
    var scored = [];
    for (var i = 0; i < rootMoves.length; i++) {
      var sc = -search(game.apply(state, rootMoves[i]), depth - 1,
                       -beta, -alpha, 1);
      scored.push({ move: rootMoves[i], score: sc });
      if (sc > bestScore) { bestScore = sc; bestMove = rootMoves[i]; }
      if (sc > alpha) alpha = sc;
    }
    scored.sort(function (a, b) { return b.score - a.score; });
    // 沿置換表追主變例（principal variation）。
    var pv = [bestMove];
    if (tt && opts.keyOf) {
      var cur = game.apply(state, bestMove);
      for (var p = 1; p < depth; p++) {
        var e = tt.map.get(opts.keyOf(cur));
        if (!e || e.move === null || e.move === undefined) break;
        pv.push(e.move);
        cur = game.apply(cur, e.move);
        if (game.isTerminal(cur)) break;
      }
    }
    return {
      move: bestMove, score: bestScore, nodes: nodes, qNodes: qNodes,
      pv: pv, depth: depth, scored: scored, aborted: aborted, tt: tt
    };
  }

  // alpha-beta 別名（以 root 玩家視角回報，內部用 negamax）。
  function alphaBeta(game, state, opts) { return negamax(game, state, opts); }

  // 疊代加深：在時間預算內逐層加深，保留最後完整一層的結果；
  // 上一層最佳著法排最前，大幅提升剪枝效率。
  function iterativeDeepening(game, state, opts) {
    opts = opts || {};
    var maxDepth = opts.maxDepth || 8;
    var timeMs = opts.timeMs || 1000;
    var start = nowMs();
    var tt = opts.tt || (opts.keyOf ? new TranspositionTable(opts.ttSize) : null);
    var result = null, history = [];
    for (var d = 1; d <= maxDepth; d++) {
      var remaining = timeMs - (nowMs() - start);
      if (d > 1 && remaining <= 0) break;
      var layerOpts = {};
      for (var k in opts) layerOpts[k] = opts[k];
      layerOpts.depth = d;
      layerOpts.tt = tt;
      layerOpts.timeMs = Math.max(1, remaining);
      if (result && result.move !== null) {
        var prevBest = result.move;
        var baseOrder = opts.orderMoves;
        layerOpts.orderMoves = function (s, moves) {
          var list = baseOrder ? baseOrder(s, moves.slice()) : moves.slice();
          var idx = list.indexOf(prevBest);
          if (idx > 0) { list.splice(idx, 1); list.unshift(prevBest); }
          return list;
        };
      }
      var r = negamax(game, state, layerOpts);
      if (r.aborted && result) break;
      result = r;
      history.push({ depth: d, score: r.score, nodes: r.nodes,
                     ms: Math.round(nowMs() - start) });
      if (Math.abs(r.score) > MATE - 1000) break; // 已找到殺棋
      if (nowMs() - start > timeMs * 0.6 && d >= 2) {
        // 下一層通常貴數倍，預算不足六成就不冒險。
        if (nowMs() - start > timeMs) break;
      }
    }
    if (result) {
      result.history = history;
      result.ms = Math.round(nowMs() - start);
    }
    return result;
  }

  // ----------------------------------------------------------
  // MCTS（蒙地卡羅樹搜尋，UCT 選擇）
  // opts: {iterations, timeMs, exploration(C), seed/rng,
  //        rolloutPolicy(state,moves,rng)->move,
  //        maxRolloutPlies}
  // result(state) 需回傳勝者 1/-1、平局 0、未終局 null。
  // ----------------------------------------------------------
  function mcts(game, state, opts) {
    opts = opts || {};
    var iterations = opts.iterations || 1000;
    var C = opts.exploration === undefined ? Math.SQRT2 : opts.exploration;
    var rng = rngFrom(opts.seed === undefined ? 42 : opts.seed);
    var deadline = opts.timeMs ? nowMs() + opts.timeMs : Infinity;
    var maxPlies = opts.maxRolloutPlies || 500;

    function Node(s, parent, move, movedBy) {
      this.state = s;
      this.parent = parent;
      this.move = move;         // 走到此節點的著法
      this.movedBy = movedBy;   // 下這步的玩家
      this.children = [];
      this.untried = game.isTerminal(s) ? [] : game.legalMoves(s).slice();
      this.visits = 0;
      this.wins = 0;            // 以 movedBy 視角的勝場（平局 0.5）
    }
    Node.prototype.ucb = function (child) {
      if (child.visits === 0) return Infinity;
      var exploit = child.wins / child.visits;
      var explore = C * Math.sqrt(Math.log(this.visits) / child.visits);
      return exploit + explore;
    };
    Node.prototype.bestChild = function () {
      var best = null, bestVal = -Infinity;
      for (var i = 0; i < this.children.length; i++) {
        var v = this.ucb(this.children[i]);
        if (v > bestVal) { bestVal = v; best = this.children[i]; }
      }
      return best;
    };

    var rootPlayer = game.currentPlayer(state);
    var root = new Node(state, null, null, -rootPlayer);
    if (!root.untried.length) {
      return { move: null, visits: 0, children: [], winRate: 0 };
    }

    function rollout(s) {
      var cur = s, plies = 0;
      while (!game.isTerminal(cur) && plies < maxPlies) {
        var moves = game.legalMoves(cur);
        if (!moves.length) break;
        var mv = opts.rolloutPolicy
          ? opts.rolloutPolicy(cur, moves, rng)
          : choice(rng, moves);
        cur = game.apply(cur, mv);
        plies++;
      }
      var r = game.result(cur);
      return r === null || r === undefined ? 0 : r;
    }

    var done = 0;
    for (var iter = 0; iter < iterations; iter++) {
      if ((iter & 255) === 0 && nowMs() > deadline) break;
      done++;
      // 1) Selection：沿 UCB 走到可擴展節點。
      var node = root;
      while (!node.untried.length && node.children.length) {
        node = node.bestChild();
      }
      // 2) Expansion：展開一個未試著法。
      if (node.untried.length && !game.isTerminal(node.state)) {
        var idx = randInt(rng, node.untried.length);
        var mv = node.untried.splice(idx, 1)[0];
        var child = new Node(game.apply(node.state, mv), node, mv,
                             game.currentPlayer(node.state));
        node.children.push(child);
        node = child;
      }
      // 3) Simulation：隨機（或啟發式） rollout 到終局。
      var winner = rollout(node.state);
      // 4) Backpropagation：沿路徑更新，勝場以各節點 movedBy 計。
      var n = node;
      while (n) {
        n.visits++;
        if (winner === 0) n.wins += 0.5;
        else if (winner === n.movedBy) n.wins += 1;
        n = n.parent;
      }
    }

    var children = root.children.map(function (c) {
      return {
        move: c.move, visits: c.visits,
        winRate: c.visits ? c.wins / c.visits : 0
      };
    }).sort(function (a, b) { return b.visits - a.visits; });
    var best = children[0] || null;
    return {
      move: best ? best.move : root.untried[0],
      visits: root.visits,
      iterations: done,
      winRate: best ? best.winRate : 0,
      children: children
    };
  }

  // 隨機著法 agent（基準線 / 測試用）。
  function randomAgent(game, seed) {
    var rng = rngFrom(seed === undefined ? 7 : seed);
    return function (state) {
      var moves = game.legalMoves(state);
      return moves.length ? choice(rng, moves) : null;
    };
  }

  // 貪婪 agent：一步看穿，挑 evaluate 最高的著法。
  function greedyAgent(game) {
    return function (state) {
      var moves = game.legalMoves(state);
      var best = null, bestScore = -Infinity;
      for (var i = 0; i < moves.length; i++) {
        var next = game.apply(state, moves[i]);
        var t = terminalScore(game, next, 1);
        var sc = t !== null ? -t : -evalOf(game, next, null);
        if (sc > bestScore) { bestScore = sc; best = moves[i]; }
      }
      return best;
    };
  }

  var Search = {
    MATE: MATE,
    minimax: minimax,
    alphaBeta: alphaBeta,
    negamax: negamax,
    iterativeDeepening: iterativeDeepening,
    mcts: mcts,
    randomAgent: randomAgent,
    greedyAgent: greedyAgent,
    TranspositionTable: TranspositionTable,
    makeZobrist: makeZobrist,
    terminalScore: terminalScore
  };

  // ----------------------------------------------------------
  // 井字棋（Tic-Tac-Toe）：完美 play + 全遊戲樹統計
  // 棋盤：長度 9 陣列，0 空、1 先手（X）、-1 後手（O）。
  // ----------------------------------------------------------
  var TTT_LINES = [
    [0, 1, 2], [3, 4, 5], [6, 7, 8],
    [0, 3, 6], [1, 4, 7], [2, 5, 8],
    [0, 4, 8], [2, 4, 6]
  ];

  var TicTacToe = {
    name: '井字棋',
    newGame: function () {
      return { board: [0, 0, 0, 0, 0, 0, 0, 0, 0], turn: 1, moves: [] };
    },
    fromBoard: function (board) {
      var x = 0, o = 0;
      for (var i = 0; i < 9; i++) {
        if (board[i] === 1) x++;
        else if (board[i] === -1) o++;
      }
      return { board: board.slice(), turn: x > o ? -1 : 1, moves: [] };
    },
    winner: function (state) {
      var b = state.board;
      for (var i = 0; i < TTT_LINES.length; i++) {
        var L = TTT_LINES[i];
        if (b[L[0]] !== 0 && b[L[0]] === b[L[1]] && b[L[1]] === b[L[2]]) {
          return b[L[0]];
        }
      }
      return b.indexOf(0) < 0 ? 0 : null;
    },
    winningLine: function (state) {
      var b = state.board;
      for (var i = 0; i < TTT_LINES.length; i++) {
        var L = TTT_LINES[i];
        if (b[L[0]] !== 0 && b[L[0]] === b[L[1]] && b[L[1]] === b[L[2]]) {
          return L.slice();
        }
      }
      return null;
    },
    legalMoves: function (state) {
      if (TicTacToe.winner(state) !== null) return [];
      var out = [];
      for (var i = 0; i < 9; i++) if (state.board[i] === 0) out.push(i);
      return out;
    },
    apply: function (state, move) {
      if (state.board[move] !== 0) throw new Error('井字棋：該格已有棋子');
      var board = state.board.slice();
      board[move] = state.turn;
      return { board: board, turn: -state.turn, moves: state.moves.concat([move]) };
    },
    isTerminal: function (state) { return TicTacToe.winner(state) !== null; },
    result: function (state) { return TicTacToe.winner(state); },
    currentPlayer: function (state) { return state.turn; },
    // 評估：每條線只有我方棋子時依數量給分（搜尋到終局時用不到）。
    evaluate: function (state) {
      var w = TicTacToe.winner(state);
      if (w !== null) return w === 0 ? 0 : (w === state.turn ? MATE : -MATE);
      var score = 0, table = [0, 1, 10, 100];
      for (var i = 0; i < TTT_LINES.length; i++) {
        var L = TTT_LINES[i], mine = 0, theirs = 0;
        for (var j = 0; j < 3; j++) {
          if (state.board[L[j]] === state.turn) mine++;
          else if (state.board[L[j]] === -state.turn) theirs++;
        }
        if (mine && !theirs) score += table[mine];
        else if (theirs && !mine) score -= table[theirs];
      }
      if (state.board[4] === state.turn) score += 3;
      return score;
    },
    // 完美著法：全搜尋 + 偏好快贏慢輸；同分時以 rng 挑一手增加變化。
    bestMove: function (state, opts) {
      opts = opts || {};
      var rng = rngFrom(opts.seed === undefined ? 1 : opts.seed);
      var memo = new Map();
      function solve(s) {
        var key = s.board.join(',') + '|' + s.turn;
        if (memo.has(key)) return memo.get(key);
        var w = TicTacToe.winner(s);
        var val;
        if (w !== null) {
          val = w === 0 ? 0 : (w === s.turn ? 10 : -10);
        } else {
          val = -Infinity;
          var moves = TicTacToe.legalMoves(s);
          for (var i = 0; i < moves.length; i++) {
            var child = solve(TicTacToe.apply(s, moves[i]));
            // 子節點分數以對手視角，取負並向 0 收縮一格表示多花一手。
            var mine = child === 0 ? 0 : -child + (child > 0 ? 1 : -1);
            if (mine > val) val = mine;
          }
        }
        memo.set(key, val);
        return val;
      }
      var moves = TicTacToe.legalMoves(state);
      if (!moves.length) return { move: null, score: 0, outcome: 'draw' };
      var scored = moves.map(function (m) {
        var child = solve(TicTacToe.apply(state, m));
        var mine = child === 0 ? 0 : -child + (child > 0 ? 1 : -1);
        return { move: m, score: mine };
      });
      var best = Math.max.apply(null, scored.map(function (s) { return s.score; }));
      var top = scored.filter(function (s) { return s.score === best; });
      // 難度雜訊：低難度有機率下次佳手。
      var pick = top[randInt(rng, top.length)];
      if (opts.noise && rng() < opts.noise && scored.length > 1) {
        pick = scored[randInt(rng, scored.length)];
      }
      return {
        move: pick.move, score: best, scored: scored,
        outcome: best > 0 ? 'win' : (best < 0 ? 'loss' : 'draw'),
        statesEvaluated: memo.size
      };
    },
    // 全遊戲樹統計：列舉所有對局路徑（已知總數 255,168）。
    gameTreeStats: function () {
      var stats = {
        totalGames: 0, firstWins: 0, secondWins: 0, draws: 0,
        nodes: 0, byLength: {}, uniquePositions: new Set()
      };
      function walk(s) {
        stats.nodes++;
        stats.uniquePositions.add(s.board.join(','));
        var w = TicTacToe.winner(s);
        if (w !== null) {
          stats.totalGames++;
          if (w === 1) stats.firstWins++;
          else if (w === -1) stats.secondWins++;
          else stats.draws++;
          var len = s.moves.length;
          stats.byLength[len] = (stats.byLength[len] || 0) + 1;
          return;
        }
        var moves = TicTacToe.legalMoves(s);
        for (var i = 0; i < moves.length; i++) {
          walk(TicTacToe.apply(s, moves[i]));
        }
      }
      walk(TicTacToe.newGame());
      stats.uniquePositions = stats.uniquePositions.size;
      return stats;
    },
    // 對稱約化後的不同局面數（旋轉/鏡射視為相同，已知 765）。
    canonicalPositions: function () {
      var transforms = [];
      for (var r = 0; r < 4; r++) {
        for (var flip = 0; flip < 2; flip++) {
          var perm = [];
          for (var i = 0; i < 9; i++) {
            var row = Math.floor(i / 3), col = i % 3;
            var rr = row, cc = col;
            for (var k = 0; k < r; k++) { var t = rr; rr = cc; cc = 2 - t; }
            if (flip) cc = 2 - cc;
            perm.push(rr * 3 + cc);
          }
          transforms.push(perm);
        }
      }
      var seen = new Set(), canonical = new Set();
      function walk(s) {
        var key = s.board.join(',');
        if (seen.has(key)) return;
        seen.add(key);
        var forms = transforms.map(function (perm) {
          var out = new Array(9);
          for (var i = 0; i < 9; i++) out[perm[i]] = s.board[i];
          return out.join(',');
        }).sort();
        canonical.add(forms[0]);
        if (TicTacToe.isTerminal(s)) return;
        var moves = TicTacToe.legalMoves(s);
        for (var i = 0; i < moves.length; i++) walk(TicTacToe.apply(s, moves[i]));
      }
      walk(TicTacToe.newGame());
      return { positions: seen.size, canonical: canonical.size };
    },
    // 威脅分析：我方立即獲勝點、對手威脅點、雙重威脅（fork）。
    threats: function (state, player) {
      function winningCells(p) {
        var cells = [];
        for (var i = 0; i < 9; i++) {
          if (state.board[i] !== 0) continue;
          var b = state.board.slice(); b[i] = p;
          if (TicTacToe.winner({ board: b, turn: -p, moves: [] }) === p) {
            cells.push(i);
          }
        }
        return cells;
      }
      var forks = [];
      var moves = TicTacToe.legalMoves(state);
      for (var i = 0; i < moves.length; i++) {
        var next = TicTacToe.apply(
          { board: state.board.slice(), turn: player, moves: [] }, moves[i]);
        if (TicTacToe.winner(next) === null &&
            winningCells.call(null, player) &&
            (function () {
              var b = next.board, count = 0;
              for (var c = 0; c < 9; c++) {
                if (b[c] !== 0) continue;
                var bb = b.slice(); bb[c] = player;
                if (TicTacToe.winner({ board: bb, turn: -player, moves: [] }) === player) count++;
              }
              return count >= 2;
            })()) {
          forks.push(moves[i]);
        }
      }
      return {
        winning: winningCells(player),
        opponentWinning: winningCells(-player),
        forks: forks
      };
    },
    toString: function (state) {
      var sym = { '1': 'X', '-1': 'O', '0': '.' };
      var rows = [];
      for (var r = 0; r < 3; r++) {
        rows.push([0, 1, 2].map(function (c) {
          return sym[String(state.board[r * 3 + c])];
        }).join(' '));
      }
      return rows.join('\n');
    },
    asGame: function () { return TicTacToe; }
  };

  // ----------------------------------------------------------
  // 四子棋（Connect Four）：7x6，視窗評分 + alpha-beta
  // 棋盤 index = row*7+col，row 0 為最底列。
  // ----------------------------------------------------------
  var C4_COLS = 7, C4_ROWS = 6;
  var C4_WINDOWS = (function () {
    var windows = [];
    var dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
    for (var r = 0; r < C4_ROWS; r++) {
      for (var c = 0; c < C4_COLS; c++) {
        for (var d = 0; d < dirs.length; d++) {
          var cells = [], ok = true;
          for (var k = 0; k < 4; k++) {
            var rr = r + dirs[d][0] * k, cc = c + dirs[d][1] * k;
            if (rr < 0 || rr >= C4_ROWS || cc < 0 || cc >= C4_COLS) { ok = false; break; }
            cells.push(rr * C4_COLS + cc);
          }
          if (ok) windows.push(cells);
        }
      }
    }
    return windows; // 共 69 個四連視窗
  })();
  var C4_ORDER = [3, 2, 4, 1, 5, 0, 6]; // 中央優先排序
  // 開局書（lite）：著法序列字串 -> 建議欄位。
  var C4_BOOK = {
    '': 3, '3': 3, '33': 2, '32': 4, '34': 2, '0': 3, '6': 3,
    '1': 3, '5': 3, '2': 3, '4': 3, '333': 2, '323': 4
  };

  var Connect4 = {
    name: '四子棋',
    COLS: C4_COLS, ROWS: C4_ROWS, WINDOWS: C4_WINDOWS,
    newGame: function () {
      return {
        board: new Array(42).fill(0),
        heights: [0, 0, 0, 0, 0, 0, 0],
        turn: 1, moves: [], winner: null
      };
    },
    clone: function (state) {
      return {
        board: state.board.slice(), heights: state.heights.slice(),
        turn: state.turn, moves: state.moves.slice(), winner: state.winner
      };
    },
    fromMoves: function (moves) {
      var s = Connect4.newGame();
      for (var i = 0; i < moves.length; i++) s = Connect4.apply(s, moves[i]);
      return s;
    },
    cell: function (state, row, col) { return state.board[row * 7 + col]; },
    legalMoves: function (state) {
      if (state.winner !== null) return [];
      return C4_ORDER.filter(function (c) { return state.heights[c] < 6; });
    },
    // 就地落子（搜尋用，搭配 undo），回傳落點 index 或 -1。
    dropInPlace: function (state, col) {
      var row = state.heights[col];
      if (row >= 6) return -1;
      var idx = row * 7 + col;
      state.board[idx] = state.turn;
      state.heights[col]++;
      state.moves.push(col);
      if (Connect4.winsThrough(state.board, idx, state.turn)) {
        state.winner = state.turn;
      } else if (state.moves.length === 42) {
        state.winner = 0;
      }
      state.turn = -state.turn;
      return idx;
    },
    undoInPlace: function (state) {
      var col = state.moves.pop();
      if (col === undefined) return;
      state.turn = -state.turn;
      state.heights[col]--;
      state.board[state.heights[col] * 7 + col] = 0;
      state.winner = null;
    },
    apply: function (state, col) {
      var next = Connect4.clone(state);
      if (Connect4.dropInPlace(next, col) < 0) throw new Error('四子棋：該欄已滿');
      return next;
    },
    // 檢查通過 idx 的四方向是否連成四子。
    winsThrough: function (board, idx, player) {
      var row = Math.floor(idx / 7), col = idx % 7;
      var dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
      for (var d = 0; d < 4; d++) {
        var count = 1;
        for (var s = -1; s <= 1; s += 2) {
          var r = row + dirs[d][0] * s, c = col + dirs[d][1] * s;
          while (r >= 0 && r < 6 && c >= 0 && c < 7 &&
                 board[r * 7 + c] === player) {
            count++;
            r += dirs[d][0] * s; c += dirs[d][1] * s;
          }
        }
        if (count >= 4) return true;
      }
      return false;
    },
    findWinner: function (board) {
      for (var i = 0; i < C4_WINDOWS.length; i++) {
        var w = C4_WINDOWS[i], v = board[w[0]];
        if (v !== 0 && v === board[w[1]] && v === board[w[2]] && v === board[w[3]]) {
          return { winner: v, line: w.slice() };
        }
      }
      return board.indexOf(0) < 0 ? { winner: 0, line: null } : null;
    },
    isTerminal: function (state) { return state.winner !== null; },
    result: function (state) { return state.winner; },
    currentPlayer: function (state) { return state.turn; },
    // 視窗評分：三連+空位重獎、兩連輕獎，中央欄加權。
    evaluate: function (state) {
      if (state.winner !== null) {
        if (state.winner === 0) return 0;
        return state.winner === state.turn ? MATE : -MATE;
      }
      var me = state.turn, score = 0;
      var table = [0, 1, 12, 140, 100000];
      for (var i = 0; i < C4_WINDOWS.length; i++) {
        var w = C4_WINDOWS[i], mine = 0, theirs = 0;
        for (var j = 0; j < 4; j++) {
          var v = state.board[w[j]];
          if (v === me) mine++;
          else if (v === -me) theirs++;
        }
        if (mine && theirs) continue;
        if (mine) score += table[mine];
        else if (theirs) score -= table[theirs] * 1.08; // 防守略優先
      }
      for (var r = 0; r < 6; r++) {
        var center = state.board[r * 7 + 3];
        if (center === me) score += 6;
        else if (center === -me) score -= 6;
        var left = state.board[r * 7 + 2], right = state.board[r * 7 + 4];
        if (left === me) score += 2; else if (left === -me) score -= 2;
        if (right === me) score += 2; else if (right === -me) score -= 2;
      }
      return Math.round(score);
    },
    // 某玩家下一步可直接獲勝的欄位（威脅偵測）。
    winningMoves: function (state, player) {
      var out = [];
      for (var c = 0; c < 7; c++) {
        var row = state.heights[c];
        if (row >= 6) continue;
        var idx = row * 7 + c;
        state.board[idx] = player;
        if (Connect4.winsThrough(state.board, idx, player)) out.push(c);
        state.board[idx] = 0;
      }
      return out;
    },
    // 雙重威脅：下完這手後我方同時有兩個獲勝點，對手擋不完。
    doubleThreats: function (state, player) {
      var out = [];
      var moves = Connect4.legalMoves(
        { board: state.board, heights: state.heights, turn: player,
          moves: state.moves, winner: null });
      for (var i = 0; i < moves.length; i++) {
        var sim = Connect4.clone(state);
        sim.turn = player; sim.winner = null;
        Connect4.dropInPlace(sim, moves[i]);
        if (sim.winner === player) continue; // 直接贏不算雙威脅
        if (Connect4.winningMoves(sim, player).length >= 2) out.push(moves[i]);
      }
      return out;
    },
    keyOf: function (state) {
      return state.board.join('') + '|' + state.turn;
    },
    // alpha-beta 搜尋（就地落子/復原，深度 6-8 仍很快）。
    bestMove: function (state, opts) {
      opts = opts || {};
      var depth = opts.depth === undefined ? 7 : opts.depth;
      var rng = rngFrom(opts.seed === undefined ? 3 : opts.seed);
      var legal = Connect4.legalMoves(state);
      if (!legal.length) return { move: null, score: 0, nodes: 0 };
      // 1) 立即獲勝直接下。
      var wins = Connect4.winningMoves(state, state.turn);
      if (wins.length) {
        return { move: wins[0], score: MATE - 1, nodes: 1, reason: '立即獲勝' };
      }
      // 2) 開局書（僅前幾手，且不覆蓋必擋局面）。
      var bookKey = state.moves.join('');
      if (!opts.noBook && C4_BOOK[bookKey] !== undefined &&
          legal.indexOf(C4_BOOK[bookKey]) >= 0 &&
          Connect4.winningMoves(state, -state.turn).length === 0) {
        return { move: C4_BOOK[bookKey], score: 0, nodes: 0, reason: '開局書' };
      }
      var work = Connect4.clone(state);
      var tt = new Map();
      var nodes = 0;
      var deadline = opts.timeMs ? nowMs() + opts.timeMs : Infinity;
      var aborted = false;
      function search(d, alpha, beta, ply) {
        nodes++;
        if ((nodes & 4095) === 0 && nowMs() > deadline) aborted = true;
        if (aborted) return alpha;
        if (work.winner !== null) {
          if (work.winner === 0) return 0;
          return work.winner === work.turn ? (MATE - ply) : -(MATE - ply);
        }
        if (d === 0) return Connect4.evaluate(work);
        var key = null;
        if (d >= 3) {
          key = Connect4.keyOf(work) + '|' + d;
          var hit = tt.get(key);
          if (hit !== undefined) return hit;
        }
        var moves = Connect4.legalMoves(work);
        // 排序：先算每手的快速威脅分（製造三連/擋威脅優先）。
        var oppWins = Connect4.winningMoves(work, -work.turn);
        moves.sort(function (a, b) {
          var sa = (oppWins.indexOf(a) >= 0 ? 1000 : 0) + (3 - Math.abs(3 - a));
          var sb = (oppWins.indexOf(b) >= 0 ? 1000 : 0) + (3 - Math.abs(3 - b));
          return sb - sa;
        });
        var best = -Infinity, alphaOrig = alpha;
        for (var i = 0; i < moves.length; i++) {
          Connect4.dropInPlace(work, moves[i]);
          var sc = -search(d - 1, -beta, -alpha, ply + 1);
          Connect4.undoInPlace(work);
          if (aborted) return alpha;
          if (sc > best) best = sc;
          if (best > alpha) alpha = best;
          if (alpha >= beta) break;
        }
        if (key !== null && best > alphaOrig && best < beta) tt.set(key, best);
        return best;
      }
      var scored = [];
      var alpha = -Infinity;
      for (var i = 0; i < legal.length; i++) {
        Connect4.dropInPlace(work, legal[i]);
        var sc = work.winner === state.turn ? MATE - 1
               : -search(depth - 1, -Infinity, -alpha, 1);
        Connect4.undoInPlace(work);
        scored.push({ move: legal[i], score: sc });
        if (sc > alpha) alpha = sc;
      }
      scored.sort(function (a, b) { return b.score - a.score; });
      var pick = scored[0];
      if (opts.noise && rng() < opts.noise && scored.length > 1) {
        // 低難度：從前三名隨機挑，避免下出明顯送頭棋。
        pick = scored[randInt(rng, Math.min(3, scored.length))];
      }
      return {
        move: pick.move, score: pick.score, nodes: nodes,
        scored: scored, depth: depth, aborted: aborted,
        reason: pick.score > MATE - 100 ? '強制獲勝'
              : (pick.score < -MATE + 100 ? '劣勢抵抗' : '搜尋評估')
      };
    },
    bestMoveMCTS: function (state, opts) {
      opts = opts || {};
      return mcts(Connect4, state, {
        iterations: opts.iterations || 2000,
        seed: opts.seed, exploration: opts.exploration,
        timeMs: opts.timeMs
      });
    },
    // 解說一步棋：給 UI 顯示的中文評語。
    explainMove: function (state, col) {
      var wins = Connect4.winningMoves(state, state.turn);
      if (wins.indexOf(col) >= 0) return '這手直接連成四子獲勝';
      var oppWins = Connect4.winningMoves(state, -state.turn);
      if (oppWins.indexOf(col) >= 0) return '擋住對手的立即獲勝威脅';
      var doubles = Connect4.doubleThreats(state, state.turn);
      if (doubles.indexOf(col) >= 0) return '製造雙重威脅，對手擋不完';
      if (col === 3) return '佔據中央欄，參與最多連線';
      return '發展局面，累積三連威脅';
    },
    toString: function (state) {
      var rows = [];
      for (var r = 5; r >= 0; r--) {
        var cells = [];
        for (var c = 0; c < 7; c++) {
          var v = state.board[r * 7 + c];
          cells.push(v === 1 ? 'X' : (v === -1 ? 'O' : '.'));
        }
        rows.push(cells.join(' '));
      }
      rows.push('0 1 2 3 4 5 6');
      return rows.join('\n');
    },
    asGame: function () { return Connect4; }
  };

  // ----------------------------------------------------------
  // 黑白棋（Othello / Reversi）：8x8，角落與行動力評估
  // 棋盤 index = row*8+col；1 = 黑（先手）、-1 = 白。
  // 著法為 index，-1 代表 pass（無合法著法時）。
  // ----------------------------------------------------------
  var OTH_DIRS = [[-1, -1], [-1, 0], [-1, 1], [0, -1],
                  [0, 1], [1, -1], [1, 0], [1, 1]];
  // 位置權重：角落最貴、角旁 X/C 位危險、邊次之。
  var OTH_WEIGHTS = [
    120, -20,  20,   5,   5,  20, -20, 120,
    -20, -40,  -5,  -5,  -5,  -5, -40, -20,
     20,  -5,  15,   3,   3,  15,  -5,  20,
      5,  -5,   3,   3,   3,   3,  -5,   5,
      5,  -5,   3,   3,   3,   3,  -5,   5,
     20,  -5,  15,   3,   3,  15,  -5,  20,
    -20, -40,  -5,  -5,  -5,  -5, -40, -20,
    120, -20,  20,   5,   5,  20, -20, 120
  ];
  var OTH_CORNERS = [0, 7, 56, 63];

  var Othello = {
    name: '黑白棋',
    WEIGHTS: OTH_WEIGHTS,
    newGame: function () {
      var board = new Array(64).fill(0);
      board[27] = -1; board[28] = 1;   // d4 白、e4 黑
      board[35] = 1;  board[36] = -1;  // d5 黑、e5 白
      return { board: board, turn: 1, moves: [], passes: 0 };
    },
    clone: function (state) {
      return { board: state.board.slice(), turn: state.turn,
               moves: state.moves.slice(), passes: state.passes || 0 };
    },
    fromString: function (str, turn) {
      // 64 字元：B/X=黑、W/O=白、.=空（可含換行）。
      var clean = str.replace(/[^BXWO.]/gi, '');
      if (clean.length !== 64) throw new Error('黑白棋：棋盤字串需 64 格');
      var board = [];
      for (var i = 0; i < 64; i++) {
        var ch = clean[i].toUpperCase();
        board.push(ch === 'B' || ch === 'X' ? 1 : (ch === 'W' || ch === 'O' ? -1 : 0));
      }
      return { board: board, turn: turn || 1, moves: [], passes: 0 };
    },
    toString: function (state) {
      var rows = [];
      for (var r = 0; r < 8; r++) {
        var cells = [];
        for (var c = 0; c < 8; c++) {
          var v = state.board[r * 8 + c];
          cells.push(v === 1 ? 'B' : (v === -1 ? 'W' : '.'));
        }
        rows.push(cells.join(' '));
      }
      return rows.join('\n');
    },
    squareName: function (idx) {
      if (idx < 0) return 'pass';
      return 'abcdefgh'[idx % 8] + (Math.floor(idx / 8) + 1);
    },
    parseSquare: function (name) {
      if (name === 'pass') return -1;
      var col = 'abcdefgh'.indexOf(name[0].toLowerCase());
      var row = parseInt(name[1], 10) - 1;
      if (col < 0 || row < 0 || row > 7) throw new Error('黑白棋：座標錯誤 ' + name);
      return row * 8 + col;
    },
    // 在 idx 落 player 的子會翻哪些子（不合法回傳空陣列）。
    flipsFor: function (board, idx, player) {
      if (board[idx] !== 0) return [];
      var row = Math.floor(idx / 8), col = idx % 8;
      var flips = [];
      for (var d = 0; d < 8; d++) {
        var dr = OTH_DIRS[d][0], dc = OTH_DIRS[d][1];
        var r = row + dr, c = col + dc, line = [];
        while (r >= 0 && r < 8 && c >= 0 && c < 8 &&
               board[r * 8 + c] === -player) {
          line.push(r * 8 + c);
          r += dr; c += dc;
        }
        if (line.length && r >= 0 && r < 8 && c >= 0 && c < 8 &&
            board[r * 8 + c] === player) {
          flips = flips.concat(line);
        }
      }
      return flips;
    },
    legalMovesFor: function (board, player) {
      var out = [];
      for (var i = 0; i < 64; i++) {
        if (board[i] === 0 && Othello.flipsFor(board, i, player).length) {
          out.push(i);
        }
      }
      return out;
    },
    // 是否存在任一合法著法（early-exit，搜尋熱路徑用）。
    hasMoveFor: function (board, player) {
      for (var i = 0; i < 64; i++) {
        if (board[i] === 0 && Othello.flipsFor(board, i, player).length) {
          return true;
        }
      }
      return false;
    },
    legalMoves: function (state) {
      var moves = Othello.legalMovesFor(state.board, state.turn);
      if (moves.length) return moves;
      // 我方無步但對手有步 -> pass；雙方皆無步 -> 終局空陣列。
      return Othello.hasMoveFor(state.board, -state.turn) ? [-1] : [];
    },
    apply: function (state, move) {
      var next = Othello.clone(state);
      if (move === -1) {
        next.turn = -state.turn;
        next.moves.push(-1);
        next.passes++;
        return next;
      }
      var flips = Othello.flipsFor(state.board, move, state.turn);
      if (!flips.length) throw new Error('黑白棋：不合法著法 ' + Othello.squareName(move));
      next.board[move] = state.turn;
      for (var i = 0; i < flips.length; i++) next.board[flips[i]] = state.turn;
      next.turn = -state.turn;
      next.moves.push(move);
      return next;
    },
    counts: function (state) {
      var black = 0, white = 0, empty = 0;
      for (var i = 0; i < 64; i++) {
        if (state.board[i] === 1) black++;
        else if (state.board[i] === -1) white++;
        else empty++;
      }
      return { black: black, white: white, empty: empty };
    },
    isTerminal: function (state) {
      return !Othello.hasMoveFor(state.board, 1) &&
             !Othello.hasMoveFor(state.board, -1);
    },
    result: function (state) {
      if (!Othello.isTerminal(state)) return null;
      var c = Othello.counts(state);
      return c.black > c.white ? 1 : (c.white > c.black ? -1 : 0);
    },
    currentPlayer: function (state) { return state.turn; },
    // 穩定子（stable discs）粗估：從已佔角落沿邊延伸的連續同色子。
    stableDiscs: function (board, player) {
      var stable = new Set();
      var cornerDirs = { 0: [[0, 1], [1, 0]], 7: [[0, -1], [1, 0]],
                         56: [[0, 1], [-1, 0]], 63: [[0, -1], [-1, 0]] };
      for (var ci = 0; ci < OTH_CORNERS.length; ci++) {
        var corner = OTH_CORNERS[ci];
        if (board[corner] !== player) continue;
        stable.add(corner);
        var dirs = cornerDirs[corner];
        for (var d = 0; d < dirs.length; d++) {
          var r = Math.floor(corner / 8) + dirs[d][0];
          var c = (corner % 8) + dirs[d][1];
          while (r >= 0 && r < 8 && c >= 0 && c < 8 &&
                 board[r * 8 + c] === player) {
            stable.add(r * 8 + c);
            r += dirs[d][0]; c += dirs[d][1];
          }
        }
      }
      return stable.size;
    },
    // 前沿子（frontier discs）：鄰接空格的子，越多越容易被翻。
    frontierCount: function (board, player) {
      var count = 0;
      for (var i = 0; i < 64; i++) {
        if (board[i] !== player) continue;
        var r = Math.floor(i / 8), c = i % 8, frontier = false;
        for (var d = 0; d < 8 && !frontier; d++) {
          var rr = r + OTH_DIRS[d][0], cc = c + OTH_DIRS[d][1];
          if (rr >= 0 && rr < 8 && cc >= 0 && cc < 8 &&
              board[rr * 8 + cc] === 0) frontier = true;
        }
        if (frontier) count++;
      }
      return count;
    },
    // 評估：位置權重 + 行動力 + 角落 + 前沿 + 終盤子數。
    evaluate: function (state) {
      var me = state.turn, board = state.board;
      var counts = Othello.counts(state);
      var myMobility = Othello.legalMovesFor(board, me).length;
      var oppMobility = Othello.legalMovesFor(board, -me).length;
      if (myMobility === 0 && oppMobility === 0) {
        var diff = (counts.black - counts.white) * me;
        return diff * 100 + (diff > 0 ? MATE / 2 : (diff < 0 ? -MATE / 2 : 0));
      }
      var positional = 0;
      for (var i = 0; i < 64; i++) {
        if (board[i] === me) positional += OTH_WEIGHTS[i];
        else if (board[i] === -me) positional -= OTH_WEIGHTS[i];
      }
      var mobility = 0;
      if (myMobility + oppMobility > 0) {
        mobility = 100 * (myMobility - oppMobility) /
                   (myMobility + oppMobility);
      }
      var corners = 0;
      for (var ci = 0; ci < OTH_CORNERS.length; ci++) {
        if (board[OTH_CORNERS[ci]] === me) corners += 25;
        else if (board[OTH_CORNERS[ci]] === -me) corners -= 25;
      }
      var stable = Othello.stableDiscs(board, me) -
                   Othello.stableDiscs(board, -me);
      var frontier = Othello.frontierCount(board, -me) -
                     Othello.frontierCount(board, me);
      var discDiff = (counts.black - counts.white) * me;
      // 階段權重：開局重行動力、終盤重子數（parity）。
      var phase = counts.empty > 20 ? 0 : (counts.empty > 10 ? 1 : 2);
      var discWeight = [0.1, 1, 8][phase];
      var mobilityWeight = [1.2, 0.8, 0.3][phase];
      return Math.round(
        positional * 0.6 +
        mobility * mobilityWeight +
        corners * 12 +
        stable * 10 +
        frontier * 2 +
        discDiff * discWeight
      );
    },
    keyOf: function (state) {
      return state.board.join('') + '|' + state.turn;
    },
    orderMoves: function (state, moves) {
      return moves.slice().sort(function (a, b) {
        return (OTH_WEIGHTS[b] || 0) - (OTH_WEIGHTS[a] || 0);
      });
    },
    // 終盤精確求解：空格 <= limit 時全搜尋，回傳確切子數差。
    solveEndgame: function (state, opts) {
      opts = opts || {};
      var nodes = 0;
      var tt = new Map();
      function search(s, alpha, beta) {
        nodes++;
        var moves = Othello.legalMoves(s);
        if (!moves.length) {
          var c = Othello.counts(s);
          return (c.black - c.white) * s.turn;
        }
        var key = Othello.keyOf(s);
        var hit = tt.get(key);
        if (hit !== undefined) return hit;
        // 排序：先下讓對手行動力最小的著法（終盤剪枝關鍵）。
        var ordered = moves.map(function (m) {
          var next = Othello.apply(s, m);
          return { move: m, next: next,
                   oppMob: Othello.legalMovesFor(next.board, next.turn).length,
                   weight: OTH_WEIGHTS[m] || 0 };
        }).sort(function (a, b) {
          return a.oppMob - b.oppMob || b.weight - a.weight;
        });
        var best = -Infinity, alphaOrig = alpha;
        for (var i = 0; i < ordered.length; i++) {
          var sc = -search(ordered[i].next, -beta, -alpha);
          if (sc > best) best = sc;
          if (best > alpha) alpha = best;
          if (alpha >= beta) break;
        }
        if (best > alphaOrig && best < beta) tt.set(key, best);
        return best;
      }
      var moves = Othello.legalMoves(state);
      if (!moves.length) {
        var c = Othello.counts(state);
        return { move: null, discDiff: (c.black - c.white) * state.turn,
                 nodes: nodes, exact: true };
      }
      var bestMove = moves[0], bestScore = -Infinity, alpha = -Infinity;
      var scored = [];
      for (var i = 0; i < moves.length; i++) {
        var sc = -search(Othello.apply(state, moves[i]), -Infinity, -alpha);
        scored.push({ move: moves[i], discDiff: sc });
        if (sc > bestScore) { bestScore = sc; bestMove = moves[i]; }
        if (sc > alpha) alpha = sc;
      }
      scored.sort(function (a, b) { return b.discDiff - a.discDiff; });
      return { move: bestMove, discDiff: bestScore, nodes: nodes,
               scored: scored, exact: true };
    },
    bestMove: function (state, opts) {
      opts = opts || {};
      var depth = opts.depth === undefined ? 6 : opts.depth;
      var endgameAt = opts.endgameAt === undefined ? 12 : opts.endgameAt;
      var counts = Othello.counts(state);
      var moves = Othello.legalMoves(state);
      if (!moves.length) return { move: null, score: 0, nodes: 0 };
      if (moves.length === 1 && moves[0] === -1) {
        return { move: -1, score: Othello.evaluate(state), nodes: 0,
                 reason: '無合法著法，被迫 pass' };
      }
      if (counts.empty <= endgameAt) {
        var solved = Othello.solveEndgame(state, opts);
        return {
          move: solved.move, score: solved.discDiff * 100,
          discDiff: solved.discDiff, nodes: solved.nodes,
          exact: true, reason: '終盤精確求解'
        };
      }
      var rng = rngFrom(opts.seed === undefined ? 5 : opts.seed);
      var result = negamax(Othello, state, {
        depth: depth, keyOf: Othello.keyOf,
        orderMoves: Othello.orderMoves,
        timeMs: opts.timeMs
      });
      var pick = result.move, score = result.score;
      if (opts.noise && rng() < opts.noise && result.scored.length > 1) {
        var alt = result.scored[randInt(rng,
          Math.min(4, result.scored.length))];
        pick = alt.move; score = alt.score;
      }
      return {
        move: pick, score: score, nodes: result.nodes,
        pv: result.pv, depth: depth, exact: false,
        reason: OTH_CORNERS.indexOf(pick) >= 0 ? '搶佔角落' : '搜尋評估'
      };
    },
    // 隨機對局模擬（MCTS rollout / 測試用）。
    randomPlayout: function (state, seed) {
      var rng = rngFrom(seed);
      var s = Othello.clone(state);
      while (!Othello.isTerminal(s)) {
        var moves = Othello.legalMoves(s);
        s = Othello.apply(s, choice(rng, moves));
      }
      return { state: s, result: Othello.result(s),
               counts: Othello.counts(s) };
    },
    asGame: function () { return Othello; }
  };

  // ----------------------------------------------------------
  // 五子棋 lite（Gomoku）：預設 15x15，可用 9x9 快速對局
  // 自由規則（連五或以上獲勝，無禁手）。1 = 黑先、-1 = 白。
  // ----------------------------------------------------------
  var GOM_DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];
  // 棋型分數：連五 > 活四 > 衝四/活三 > 眠三/活二 ...
  var GOM_PATTERN = {
    five: 10000000, openFour: 1000000, four: 100000,
    openThree: 50000, three: 5000, openTwo: 2000,
    two: 200, one: 10
  };

  var Gomoku = {
    name: '五子棋',
    PATTERN: GOM_PATTERN,
    newGame: function (size) {
      size = size || 15;
      return {
        size: size, board: new Array(size * size).fill(0),
        turn: 1, moves: [], winner: null, lastMove: -1
      };
    },
    clone: function (state) {
      return { size: state.size, board: state.board.slice(),
               turn: state.turn, moves: state.moves.slice(),
               winner: state.winner, lastMove: state.lastMove };
    },
    idx: function (state, row, col) { return row * state.size + col; },
    rowOf: function (state, idx) { return Math.floor(idx / state.size); },
    colOf: function (state, idx) { return idx % state.size; },
    // 通過 idx 的最長連線長度（player 視角）。
    lineThrough: function (state, idx, player) {
      var size = state.size, board = state.board;
      var row = Math.floor(idx / size), col = idx % size;
      var best = 0, bestLine = null;
      for (var d = 0; d < 4; d++) {
        var cells = [idx], count = 1;
        for (var s = -1; s <= 1; s += 2) {
          var r = row + GOM_DIRS[d][0] * s, c = col + GOM_DIRS[d][1] * s;
          while (r >= 0 && r < size && c >= 0 && c < size &&
                 board[r * size + c] === player) {
            count++; cells.push(r * size + c);
            r += GOM_DIRS[d][0] * s; c += GOM_DIRS[d][1] * s;
          }
        }
        if (count > best) { best = count; bestLine = cells; }
      }
      return { length: best, line: bestLine };
    },
    apply: function (state, move) {
      if (state.board[move] !== 0) throw new Error('五子棋：該點已有棋子');
      var next = Gomoku.clone(state);
      next.board[move] = state.turn;
      next.moves.push(move);
      next.lastMove = move;
      if (Gomoku.lineThrough(next, move, state.turn).length >= 5) {
        next.winner = state.turn;
      } else if (next.moves.length === state.size * state.size) {
        next.winner = 0;
      }
      next.turn = -state.turn;
      return next;
    },
    undo: function (state) {
      var next = Gomoku.clone(state);
      var move = next.moves.pop();
      if (move === undefined) return next;
      next.board[move] = 0;
      next.turn = -next.turn;
      next.winner = null;
      next.lastMove = next.moves.length
        ? next.moves[next.moves.length - 1] : -1;
      return next;
    },
    isTerminal: function (state) { return state.winner !== null; },
    result: function (state) { return state.winner; },
    currentPlayer: function (state) { return state.turn; },
    // 候選著法：已有棋子周圍兩格內的空點（大幅縮小分支）。
    candidateMoves: function (state, radius) {
      radius = radius === undefined ? 2 : radius;
      var size = state.size;
      if (!state.moves.length) {
        var center = Math.floor(size / 2);
        return [center * size + center];
      }
      var near = new Set();
      for (var i = 0; i < state.moves.length; i++) {
        var r = Math.floor(state.moves[i] / size);
        var c = state.moves[i] % size;
        for (var dr = -radius; dr <= radius; dr++) {
          for (var dc = -radius; dc <= radius; dc++) {
            var rr = r + dr, cc = c + dc;
            if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
            var idx = rr * size + cc;
            if (state.board[idx] === 0) near.add(idx);
          }
        }
      }
      return Array.from(near);
    },
    legalMoves: function (state) {
      if (state.winner !== null) return [];
      return Gomoku.candidateMoves(state);
    },
    // 單點棋型評分：假設 player 下在 idx，四方向各看連子與開口，
    // 含跳空型（X_XX、XX_X）以「五格視窗」補強。
    pointScore: function (state, idx, player) {
      var size = state.size, board = state.board;
      if (board[idx] !== 0) return 0;
      var row = Math.floor(idx / size), col = idx % size;
      var total = 0;
      for (var d = 0; d < 4; d++) {
        var dr = GOM_DIRS[d][0], dc = GOM_DIRS[d][1];
        var count = 1, openEnds = 0, blocked = 0;
        for (var s = -1; s <= 1; s += 2) {
          var r = row + dr * s, c = col + dc * s;
          while (r >= 0 && r < size && c >= 0 && c < size &&
                 board[r * size + c] === player) {
            count++;
            r += dr * s; c += dc * s;
          }
          if (r >= 0 && r < size && c >= 0 && c < size &&
              board[r * size + c] === 0) openEnds++;
          else blocked++;
        }
        // 跳空檢查：隔一空再連子（如 XX_X）視為潛在四/三。
        var gapBonus = 0;
        for (var s2 = -1; s2 <= 1; s2 += 2) {
          var gr = row + dr * s2, gc = col + dc * s2;
          var steps = 0;
          while (gr >= 0 && gr < size && gc >= 0 && gc < size &&
                 board[gr * size + gc] === player) {
            steps++; gr += dr * s2; gc += dc * s2;
          }
          // gr,gc 是第一個非我方格；若為空且再下一格是我方，計跳連。
          if (gr >= 0 && gr < size && gc >= 0 && gc < size &&
              board[gr * size + gc] === 0) {
            var hr = gr + dr * s2, hc = gc + dc * s2, extra = 0;
            while (hr >= 0 && hr < size && hc >= 0 && hc < size &&
                   board[hr * size + hc] === player) {
              extra++; hr += dr * s2; hc += dc * s2;
            }
            if (extra > 0 && count + extra >= 4) gapBonus = GOM_PATTERN.four;
            else if (extra > 0 && count + extra === 3) {
              gapBonus = Math.max(gapBonus, GOM_PATTERN.three);
            }
          }
        }
        var dirScore;
        if (count >= 5) dirScore = GOM_PATTERN.five;
        else if (count === 4) {
          dirScore = openEnds === 2 ? GOM_PATTERN.openFour
                   : (openEnds === 1 ? GOM_PATTERN.four : 0);
        } else if (count === 3) {
          dirScore = openEnds === 2 ? GOM_PATTERN.openThree
                   : (openEnds === 1 ? GOM_PATTERN.three : 0);
        } else if (count === 2) {
          dirScore = openEnds === 2 ? GOM_PATTERN.openTwo
                   : (openEnds === 1 ? GOM_PATTERN.two : 0);
        } else {
          dirScore = openEnds > 0 ? GOM_PATTERN.one : 0;
        }
        total += Math.max(dirScore, gapBonus);
        void blocked;
      }
      // 中央微加權，鼓勵往中心發展。
      var centerDist = Math.abs(row - (size - 1) / 2) +
                       Math.abs(col - (size - 1) / 2);
      total += Math.max(0, size - centerDist);
      return total;
    },
    // 全盤評估（輪到下棋者視角）：掃所有連線段計分。
    evaluate: function (state) {
      if (state.winner !== null) {
        if (state.winner === 0) return 0;
        return state.winner === state.turn ? MATE : -MATE;
      }
      var size = state.size, board = state.board;
      var score = 0;
      var table = [0, 10, 200, 5000, 100000, 10000000];
      for (var i = 0; i < board.length; i++) {
        var v = board[i];
        if (v === 0) continue;
        var r = Math.floor(i / size), c = i % size;
        for (var d = 0; d < 4; d++) {
          var dr = GOM_DIRS[d][0], dc = GOM_DIRS[d][1];
          var pr = r - dr, pc = c - dc;
          // 只從連線段起點計算，避免重複。
          if (pr >= 0 && pr < size && pc >= 0 && pc < size &&
              board[pr * size + pc] === v) continue;
          var count = 0, rr = r, cc = c;
          while (rr >= 0 && rr < size && cc >= 0 && cc < size &&
                 board[rr * size + cc] === v) {
            count++; rr += dr; cc += dc;
          }
          var openEnds = 0;
          if (pr >= 0 && pr < size && pc >= 0 && pc < size &&
              board[pr * size + pc] === 0) openEnds++;
          if (rr >= 0 && rr < size && cc >= 0 && cc < size &&
              board[rr * size + cc] === 0) openEnds++;
          if (count >= 5) {
            score += (v === state.turn ? 1 : -1) * table[5];
          } else if (openEnds > 0) {
            var base = table[count] * (openEnds === 2 ? 4 : 1);
            score += (v === state.turn ? 1 : -1) * base;
          }
        }
      }
      return score;
    },
    // 威脅點：player 下一步能連五 / 活四的點。
    threatPoints: function (state, player, minScore) {
      minScore = minScore || GOM_PATTERN.five;
      return Gomoku.candidateMoves(state).filter(function (idx) {
        return Gomoku.pointScore(state, idx, player) >= minScore;
      });
    },
    // 排序候選：攻防分數加權（防守略低於進攻，鼓勵主動）。
    rankedCandidates: function (state, limit) {
      var me = state.turn;
      var scored = Gomoku.candidateMoves(state).map(function (idx) {
        var attack = Gomoku.pointScore(state, idx, me);
        var defense = Gomoku.pointScore(state, idx, -me);
        return { move: idx, attack: attack, defense: defense,
                 score: attack + defense * 0.92 };
      }).sort(function (a, b) { return b.score - a.score; });
      return limit ? scored.slice(0, limit) : scored;
    },
    bestMove: function (state, opts) {
      opts = opts || {};
      var depth = opts.depth === undefined ? 3 : opts.depth;
      var limit = opts.candidateLimit || 12;
      var rng = rngFrom(opts.seed === undefined ? 11 : opts.seed);
      if (state.winner !== null) return { move: null, score: 0, nodes: 0 };
      if (!state.moves.length) {
        var center = Math.floor(state.size / 2);
        return { move: center * state.size + center, score: 0,
                 nodes: 0, reason: '開局佔天元' };
      }
      // 1) 自己能連五直接下；2) 對手能連五必須擋。
      var myFive = Gomoku.threatPoints(state, state.turn, GOM_PATTERN.five);
      if (myFive.length) {
        return { move: myFive[0], score: MATE - 1, nodes: 1, reason: '連五獲勝' };
      }
      var oppFive = Gomoku.threatPoints(state, -state.turn, GOM_PATTERN.five);
      if (oppFive.length) {
        return { move: oppFive[0], score: 0, nodes: 1, reason: '擋對手連五' };
      }
      if (opts.useMCTS) {
        var m = Gomoku.bestMoveMCTS(state, opts);
        return { move: m.move, score: Math.round(m.winRate * 1000),
                 nodes: m.visits, reason: 'MCTS 模擬', winRate: m.winRate };
      }
      // 淺層 alpha-beta：候選著法取前 limit 名。
      var nodes = 0;
      var deadline = opts.timeMs ? nowMs() + opts.timeMs : Infinity;
      var aborted = false;
      function search(s, d, alpha, beta, ply) {
        nodes++;
        if ((nodes & 255) === 0 && nowMs() > deadline) aborted = true;
        if (aborted) return alpha;
        if (s.winner !== null) {
          if (s.winner === 0) return 0;
          return s.winner === s.turn ? (MATE - ply) : -(MATE - ply);
        }
        if (d === 0) return Gomoku.evaluate(s);
        var cands = Gomoku.rankedCandidates(s, limit);
        var best = -Infinity;
        for (var i = 0; i < cands.length; i++) {
          var sc = -search(Gomoku.apply(s, cands[i].move),
                           d - 1, -beta, -alpha, ply + 1);
          if (sc > best) best = sc;
          if (best > alpha) alpha = best;
          if (alpha >= beta) break;
        }
        return best;
      }
      var cands = Gomoku.rankedCandidates(state, limit);
      var scored = [], alpha = -Infinity;
      for (var i = 0; i < cands.length; i++) {
        var next = Gomoku.apply(state, cands[i].move);
        var sc = next.winner === state.turn ? MATE - 1
               : -search(next, depth - 1, -Infinity, -alpha, 1);
        // 混合即時棋型分，讓同等搜尋分時偏好攻勢強的點。
        sc += Math.min(900, cands[i].score / 1000);
        scored.push({ move: cands[i].move, score: Math.round(sc),
                      attack: cands[i].attack, defense: cands[i].defense });
        if (sc > alpha) alpha = sc;
        if (aborted) break;
      }
      scored.sort(function (a, b) { return b.score - a.score; });
      var pick = scored[0];
      if (opts.noise && rng() < opts.noise && scored.length > 1) {
        pick = scored[randInt(rng, Math.min(5, scored.length))];
      }
      var reason = pick.attack >= GOM_PATTERN.openFour ? '製造活四'
        : pick.defense >= GOM_PATTERN.openFour ? '化解對手活四'
        : pick.attack >= GOM_PATTERN.openThree ? '製造活三'
        : '搜尋評估';
      return { move: pick.move, score: pick.score, nodes: nodes,
               scored: scored, depth: depth, reason: reason };
    },
    bestMoveMCTS: function (state, opts) {
      opts = opts || {};
      // rollout 用啟發式：優先下攻防分高的點，加一點隨機。
      var rng = rngFrom(opts.seed === undefined ? 13 : opts.seed);
      return mcts(Gomoku, state, {
        iterations: opts.iterations || 600,
        seed: opts.seed, exploration: opts.exploration,
        timeMs: opts.timeMs, maxRolloutPlies: 120,
        rolloutPolicy: function (s, moves) {
          var five = Gomoku.threatPoints(s, s.turn, GOM_PATTERN.five);
          if (five.length) return five[0];
          var block = Gomoku.threatPoints(s, -s.turn, GOM_PATTERN.five);
          if (block.length) return block[0];
          if (rng() < 0.25) return choice(rng, moves);
          var ranked = Gomoku.rankedCandidates(s, 5);
          return ranked.length ? choice(rng, ranked).move : choice(rng, moves);
        }
      });
    },
    toString: function (state) {
      var rows = [];
      for (var r = 0; r < state.size; r++) {
        var cells = [];
        for (var c = 0; c < state.size; c++) {
          var v = state.board[r * state.size + c];
          cells.push(v === 1 ? 'X' : (v === -1 ? 'O' : '.'));
        }
        rows.push(cells.join(' '));
      }
      return rows.join('\n');
    },
    asGame: function () { return Gomoku; }
  };

  // ----------------------------------------------------------
  // 西洋棋 lite（Chess）：完整合法著法生成
  // 棋盤 index 0=a8 ... 63=h1（與 FEN 順序一致）。
  // 棋子：兵1 馬2 象3 車4 后5 王6，白正黑負，0 空。
  // 含王車易位、吃過路兵、升變、將軍/將死/逼和判定、
  // FEN 解析與序列化、perft、alpha-beta + 靜態搜尋。
  // ----------------------------------------------------------
  var CH_P = 1, CH_N = 2, CH_B = 3, CH_R = 4, CH_Q = 5, CH_K = 6;
  var CH_VALUES = [0, 100, 320, 330, 500, 900, 20000];
  var CH_LETTERS = { 1: 'p', 2: 'n', 3: 'b', 4: 'r', 5: 'q', 6: 'k' };
  var CH_FROM_LETTER = { p: 1, n: 2, b: 3, r: 4, q: 5, k: 6 };
  var CH_NAMES_ZH = { 1: '兵', 2: '馬', 3: '象', 4: '車', 5: '后', 6: '王' };
  // 位置分數表（PST），以白方視角、a8 起算；黑方上下鏡射。
  var CH_PST = {
    1: [ // 兵
       0,  0,  0,  0,  0,  0,  0,  0,
      50, 50, 50, 50, 50, 50, 50, 50,
      10, 10, 20, 30, 30, 20, 10, 10,
       5,  5, 10, 25, 25, 10,  5,  5,
       0,  0,  0, 20, 20,  0,  0,  0,
       5, -5,-10,  0,  0,-10, -5,  5,
       5, 10, 10,-20,-20, 10, 10,  5,
       0,  0,  0,  0,  0,  0,  0,  0
    ],
    2: [ // 馬
      -50,-40,-30,-30,-30,-30,-40,-50,
      -40,-20,  0,  0,  0,  0,-20,-40,
      -30,  0, 10, 15, 15, 10,  0,-30,
      -30,  5, 15, 20, 20, 15,  5,-30,
      -30,  0, 15, 20, 20, 15,  0,-30,
      -30,  5, 10, 15, 15, 10,  5,-30,
      -40,-20,  0,  5,  5,  0,-20,-40,
      -50,-40,-30,-30,-30,-30,-40,-50
    ],
    3: [ // 象
      -20,-10,-10,-10,-10,-10,-10,-20,
      -10,  0,  0,  0,  0,  0,  0,-10,
      -10,  0,  5, 10, 10,  5,  0,-10,
      -10,  5,  5, 10, 10,  5,  5,-10,
      -10,  0, 10, 10, 10, 10,  0,-10,
      -10, 10, 10, 10, 10, 10, 10,-10,
      -10,  5,  0,  0,  0,  0,  5,-10,
      -20,-10,-10,-10,-10,-10,-10,-20
    ],
    4: [ // 車
       0,  0,  0,  0,  0,  0,  0,  0,
       5, 10, 10, 10, 10, 10, 10,  5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
       0,  0,  0,  5,  5,  0,  0,  0
    ],
    5: [ // 后
      -20,-10,-10, -5, -5,-10,-10,-20,
      -10,  0,  0,  0,  0,  0,  0,-10,
      -10,  0,  5,  5,  5,  5,  0,-10,
       -5,  0,  5,  5,  5,  5,  0, -5,
        0,  0,  5,  5,  5,  5,  0, -5,
      -10,  5,  5,  5,  5,  5,  0,-10,
      -10,  0,  5,  0,  0,  0,  0,-10,
      -20,-10,-10, -5, -5,-10,-10,-20
    ],
    6: [ // 王（中局）
      -30,-40,-40,-50,-50,-40,-40,-30,
      -30,-40,-40,-50,-50,-40,-40,-30,
      -30,-40,-40,-50,-50,-40,-40,-30,
      -30,-40,-40,-50,-50,-40,-40,-30,
      -20,-30,-30,-40,-40,-30,-30,-20,
      -10,-20,-20,-20,-20,-20,-20,-10,
       20, 20,  0,  0,  0,  0, 20, 20,
       20, 30, 10,  0,  0, 10, 30, 20
    ],
    kingEnd: [ // 王（殘局）
      -50,-40,-30,-20,-20,-30,-40,-50,
      -30,-20,-10,  0,  0,-10,-20,-30,
      -30,-10, 20, 30, 30, 20,-10,-30,
      -30,-10, 30, 40, 40, 30,-10,-30,
      -30,-10, 30, 40, 40, 30,-10,-30,
      -30,-10, 20, 30, 30, 20,-10,-30,
      -30,-30,  0,  0,  0,  0,-30,-30,
      -50,-30,-30,-30,-30,-30,-30,-50
    ]
  };
  var CH_KNIGHT_OFF = [[-2, -1], [-2, 1], [-1, -2], [-1, 2],
                       [1, -2], [1, 2], [2, -1], [2, 1]];
  var CH_KING_OFF = [[-1, -1], [-1, 0], [-1, 1], [0, -1],
                     [0, 1], [1, -1], [1, 0], [1, 1]];
  var CH_DIAG = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  var CH_STRAIGHT = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  // 易位權位元：1=K 2=Q 4=k 8=q
  var CH_START_FEN =
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  // 開局書 lite：UCI 著法序列 -> 建議著法。
  var CH_BOOK = {
    '': ['e2e4', 'd2d4', 'c2c4', 'g1f3'],
    'e2e4': ['e7e5', 'c7c5', 'e7e6', 'c7c6'],
    'e2e4 e7e5': ['g1f3', 'f1c4'],
    'e2e4 e7e5 g1f3': ['b8c6', 'g8f6'],
    'e2e4 c7c5': ['g1f3', 'c2c3'],
    'd2d4': ['d7d5', 'g8f6'],
    'd2d4 d7d5': ['c2c4', 'g1f3'],
    'd2d4 g8f6': ['c2c4', 'g1f3'],
    'c2c4': ['e7e5', 'c7c5'],
    'g1f3': ['d7d5', 'g8f6']
  };
  var chZobrist = makeZobrist(12, 64, 0xBADC0DE);
  var chZobristCastle = [];
  var chZobristEp = [];
  (function () {
    var rng = makeRng(0xFEED);
    for (var i = 0; i < 16; i++) {
      chZobristCastle.push([Math.floor(rng() * 4294967296) >>> 0,
                            Math.floor(rng() * 4294967296) >>> 0]);
    }
    for (var f = 0; f < 8; f++) {
      chZobristEp.push([Math.floor(rng() * 4294967296) >>> 0,
                        Math.floor(rng() * 4294967296) >>> 0]);
    }
  })();

  function chRow(idx) { return Math.floor(idx / 8); }
  function chCol(idx) { return idx % 8; }
  function chSquareName(idx) {
    return 'abcdefgh'[chCol(idx)] + (8 - chRow(idx));
  }
  function chParseSquare(name) {
    var col = 'abcdefgh'.indexOf(name[0]);
    var row = 8 - parseInt(name[1], 10);
    if (col < 0 || row < 0 || row > 7) throw new Error('西洋棋：座標錯誤 ' + name);
    return row * 8 + col;
  }

  var Chess = {
    name: '西洋棋',
    START_FEN: CH_START_FEN,
    VALUES: CH_VALUES,
    squareName: chSquareName,
    parseSquare: chParseSquare,
    newGame: function () { return Chess.fromFEN(CH_START_FEN); },
    clone: function (state) {
      return {
        board: state.board.slice(), turn: state.turn,
        castling: state.castling, ep: state.ep,
        halfmove: state.halfmove, fullmove: state.fullmove,
        history: state.history ? state.history.slice() : []
      };
    },
    fromFEN: function (fen) {
      var parts = fen.trim().split(/\s+/);
      if (parts.length < 2) throw new Error('西洋棋：FEN 格式錯誤');
      var board = new Array(64).fill(0);
      var rows = parts[0].split('/');
      if (rows.length !== 8) throw new Error('西洋棋：FEN 需 8 列');
      for (var r = 0; r < 8; r++) {
        var c = 0;
        for (var i = 0; i < rows[r].length; i++) {
          var ch = rows[r][i];
          if (ch >= '1' && ch <= '8') {
            c += parseInt(ch, 10);
          } else {
            var piece = CH_FROM_LETTER[ch.toLowerCase()];
            if (!piece) throw new Error('西洋棋：FEN 未知棋子 ' + ch);
            board[r * 8 + c] = ch === ch.toUpperCase() ? piece : -piece;
            c++;
          }
        }
        if (c !== 8) throw new Error('西洋棋：FEN 第 ' + (r + 1) + ' 列格數錯誤');
      }
      var turn = parts[1] === 'b' ? -1 : 1;
      var castling = 0;
      var castStr = parts[2] || '-';
      if (castStr.indexOf('K') >= 0) castling |= 1;
      if (castStr.indexOf('Q') >= 0) castling |= 2;
      if (castStr.indexOf('k') >= 0) castling |= 4;
      if (castStr.indexOf('q') >= 0) castling |= 8;
      var ep = (parts[3] && parts[3] !== '-') ? chParseSquare(parts[3]) : -1;
      return {
        board: board, turn: turn, castling: castling, ep: ep,
        halfmove: parseInt(parts[4] || '0', 10) || 0,
        fullmove: parseInt(parts[5] || '1', 10) || 1,
        history: []
      };
    },
    toFEN: function (state) {
      var rows = [];
      for (var r = 0; r < 8; r++) {
        var row = '', empty = 0;
        for (var c = 0; c < 8; c++) {
          var v = state.board[r * 8 + c];
          if (v === 0) { empty++; continue; }
          if (empty) { row += empty; empty = 0; }
          var letter = CH_LETTERS[Math.abs(v)];
          row += v > 0 ? letter.toUpperCase() : letter;
        }
        if (empty) row += empty;
        rows.push(row);
      }
      var cast = '';
      if (state.castling & 1) cast += 'K';
      if (state.castling & 2) cast += 'Q';
      if (state.castling & 4) cast += 'k';
      if (state.castling & 8) cast += 'q';
      return rows.join('/') + ' ' + (state.turn > 0 ? 'w' : 'b') + ' ' +
        (cast || '-') + ' ' + (state.ep >= 0 ? chSquareName(state.ep) : '-') +
        ' ' + state.halfmove + ' ' + state.fullmove;
    },
    // sq 是否被 by 方攻擊。
    isAttacked: function (board, sq, by) {
      var row = chRow(sq), col = chCol(sq), i, r, c;
      // 兵：白兵在 sq 下一列（row+1）攻擊上方；黑兵相反。
      var pawnRow = by > 0 ? row + 1 : row - 1;
      if (pawnRow >= 0 && pawnRow < 8) {
        for (var dc = -1; dc <= 1; dc += 2) {
          c = col + dc;
          if (c >= 0 && c < 8 && board[pawnRow * 8 + c] === by * CH_P) return true;
        }
      }
      for (i = 0; i < CH_KNIGHT_OFF.length; i++) {
        r = row + CH_KNIGHT_OFF[i][0]; c = col + CH_KNIGHT_OFF[i][1];
        if (r >= 0 && r < 8 && c >= 0 && c < 8 &&
            board[r * 8 + c] === by * CH_N) return true;
      }
      for (i = 0; i < CH_KING_OFF.length; i++) {
        r = row + CH_KING_OFF[i][0]; c = col + CH_KING_OFF[i][1];
        if (r >= 0 && r < 8 && c >= 0 && c < 8 &&
            board[r * 8 + c] === by * CH_K) return true;
      }
      var sliders = [
        { dirs: CH_DIAG, pieces: [CH_B, CH_Q] },
        { dirs: CH_STRAIGHT, pieces: [CH_R, CH_Q] }
      ];
      for (var s = 0; s < sliders.length; s++) {
        for (var d = 0; d < sliders[s].dirs.length; d++) {
          r = row + sliders[s].dirs[d][0];
          c = col + sliders[s].dirs[d][1];
          while (r >= 0 && r < 8 && c >= 0 && c < 8) {
            var v = board[r * 8 + c];
            if (v !== 0) {
              if (v === by * sliders[s].pieces[0] ||
                  v === by * sliders[s].pieces[1]) return true;
              break;
            }
            r += sliders[s].dirs[d][0];
            c += sliders[s].dirs[d][1];
          }
        }
      }
      return false;
    },
    kingSquare: function (board, player) {
      return board.indexOf(player * CH_K);
    },
    inCheck: function (state, player) {
      player = player || state.turn;
      var ksq = Chess.kingSquare(state.board, player);
      return ksq >= 0 && Chess.isAttacked(state.board, ksq, -player);
    },
    // 偽合法著法（不檢查自家王是否暴露；易位額外檢查經過格）。
    pseudoMoves: function (state, capturesOnly) {
      var board = state.board, turn = state.turn;
      var moves = [];
      function push(from, to, extra) {
        var move = {
          from: from, to: to, piece: board[from],
          captured: board[to], promotion: 0,
          castle: null, enPassant: false, doublePush: false
        };
        if (extra) for (var k in extra) move[k] = extra[k];
        moves.push(move);
      }
      for (var idx = 0; idx < 64; idx++) {
        var v = board[idx];
        if (v === 0 || (v > 0) !== (turn > 0)) continue;
        var piece = Math.abs(v), row = chRow(idx), col = chCol(idx);
        var i, r, c, target;
        if (piece === CH_P) {
          var dir = turn > 0 ? -1 : 1;
          var startRow = turn > 0 ? 6 : 1;
          var promoRow = turn > 0 ? 0 : 7;
          var oneRow = row + dir;
          if (oneRow >= 0 && oneRow < 8 && board[oneRow * 8 + col] === 0) {
            if (oneRow === promoRow) {
              [CH_Q, CH_R, CH_B, CH_N].forEach(function (promo) {
                push(idx, oneRow * 8 + col, { promotion: promo });
              });
            } else if (!capturesOnly) {
              push(idx, oneRow * 8 + col);
              var twoRow = row + dir * 2;
              if (row === startRow && board[twoRow * 8 + col] === 0) {
                push(idx, twoRow * 8 + col, { doublePush: true });
              }
            }
          }
          for (var dc = -1; dc <= 1; dc += 2) {
            c = col + dc; r = row + dir;
            if (c < 0 || c > 7 || r < 0 || r > 7) continue;
            target = r * 8 + c;
            var tv = board[target];
            var isEp = target === state.ep;
            if ((tv !== 0 && (tv > 0) !== (turn > 0)) || isEp) {
              var extra = isEp
                ? { enPassant: true, captured: -turn * CH_P } : null;
              if (r === promoRow) {
                [CH_Q, CH_R, CH_B, CH_N].forEach(function (promo) {
                  var e = { promotion: promo };
                  if (extra) for (var k in extra) e[k] = extra[k];
                  push(idx, target, e);
                });
              } else {
                push(idx, target, extra);
              }
            }
          }
        } else if (piece === CH_N || piece === CH_K) {
          var offs = piece === CH_N ? CH_KNIGHT_OFF : CH_KING_OFF;
          for (i = 0; i < offs.length; i++) {
            r = row + offs[i][0]; c = col + offs[i][1];
            if (r < 0 || r > 7 || c < 0 || c > 7) continue;
            target = r * 8 + c;
            var tv2 = board[target];
            if (tv2 === 0) { if (!capturesOnly) push(idx, target); }
            else if ((tv2 > 0) !== (turn > 0)) push(idx, target);
          }
          if (piece === CH_K && !capturesOnly) {
            Chess.castleMoves(state, idx, push);
          }
        } else {
          var dirs = piece === CH_B ? CH_DIAG
                   : piece === CH_R ? CH_STRAIGHT
                   : CH_DIAG.concat(CH_STRAIGHT);
          for (var d = 0; d < dirs.length; d++) {
            r = row + dirs[d][0]; c = col + dirs[d][1];
            while (r >= 0 && r < 8 && c >= 0 && c < 8) {
              target = r * 8 + c;
              var tv3 = board[target];
              if (tv3 === 0) {
                if (!capturesOnly) push(idx, target);
              } else {
                if ((tv3 > 0) !== (turn > 0)) push(idx, target);
                break;
              }
              r += dirs[d][0]; c += dirs[d][1];
            }
          }
        }
      }
      return moves;
    },
    castleMoves: function (state, kingIdx, push) {
      var board = state.board, turn = state.turn;
      var home = turn > 0 ? 60 : 4; // e1 / e8
      if (kingIdx !== home) return;
      if (Chess.isAttacked(board, home, -turn)) return;
      var rights = turn > 0 ? [1, 2] : [4, 8];
      // 王翼：f,g 空且不受攻擊，h 有車。
      if ((state.castling & rights[0]) &&
          board[home + 1] === 0 && board[home + 2] === 0 &&
          board[home + 3] === turn * CH_R &&
          !Chess.isAttacked(board, home + 1, -turn) &&
          !Chess.isAttacked(board, home + 2, -turn)) {
        push(home, home + 2, { castle: turn > 0 ? 'K' : 'k' });
      }
      // 后翼：d,c,b 空，d,c 不受攻擊，a 有車。
      if ((state.castling & rights[1]) &&
          board[home - 1] === 0 && board[home - 2] === 0 &&
          board[home - 3] === 0 &&
          board[home - 4] === turn * CH_R &&
          !Chess.isAttacked(board, home - 1, -turn) &&
          !Chess.isAttacked(board, home - 2, -turn)) {
        push(home, home - 2, { castle: turn > 0 ? 'Q' : 'q' });
      }
    },
    applyMove: function (state, move) {
      var next = Chess.clone(state);
      var board = next.board;
      var piece = board[move.from];
      var captured = move.enPassant
        ? board[move.to + (state.turn > 0 ? 8 : -8)]
        : board[move.to];
      board[move.from] = 0;
      if (move.enPassant) board[move.to + (state.turn > 0 ? 8 : -8)] = 0;
      board[move.to] = move.promotion
        ? state.turn * move.promotion : piece;
      if (move.castle) {
        var home = state.turn > 0 ? 60 : 4;
        if (move.to === home + 2) { // 王翼：車 h->f
          board[home + 1] = board[home + 3];
          board[home + 3] = 0;
        } else { // 后翼：車 a->d
          board[home - 1] = board[home - 4];
          board[home - 4] = 0;
        }
      }
      // 更新易位權：王/車移動、車被吃。
      if (Math.abs(piece) === CH_K) {
        next.castling &= state.turn > 0 ? ~3 : ~12;
      }
      var rookHomes = { 63: 1, 56: 2, 7: 4, 0: 8 };
      if (rookHomes[move.from]) next.castling &= ~rookHomes[move.from];
      if (rookHomes[move.to]) next.castling &= ~rookHomes[move.to];
      next.ep = move.doublePush ? (move.from + move.to) / 2 : -1;
      next.halfmove = (Math.abs(piece) === CH_P || captured !== 0)
        ? 0 : state.halfmove + 1;
      if (state.turn < 0) next.fullmove = state.fullmove + 1;
      next.turn = -state.turn;
      next.history.push(Chess.moveToUCI(move));
      return next;
    },
    // 輕量版落子：只複製棋盤（合法性檢查熱路徑，不更新歷史等）。
    boardAfterMove: function (state, move) {
      var board = state.board.slice();
      var piece = board[move.from];
      board[move.from] = 0;
      if (move.enPassant) board[move.to + (state.turn > 0 ? 8 : -8)] = 0;
      board[move.to] = move.promotion ? state.turn * move.promotion : piece;
      if (move.castle) {
        var home = state.turn > 0 ? 60 : 4;
        if (move.to === home + 2) {
          board[home + 1] = board[home + 3]; board[home + 3] = 0;
        } else {
          board[home - 1] = board[home - 4]; board[home - 4] = 0;
        }
      }
      return board;
    },
    isLegalPseudo: function (state, move) {
      var board = Chess.boardAfterMove(state, move);
      var ksq = Math.abs(move.piece) === CH_K
        ? move.to : Chess.kingSquare(board, state.turn);
      return ksq >= 0 && !Chess.isAttacked(board, ksq, -state.turn);
    },
    legalMoves: function (state) {
      var pseudo = Chess.pseudoMoves(state, false);
      var legal = [];
      for (var i = 0; i < pseudo.length; i++) {
        if (Chess.isLegalPseudo(state, pseudo[i])) legal.push(pseudo[i]);
      }
      return legal;
    },
    captureMoves: function (state) {
      var pseudo = Chess.pseudoMoves(state, true);
      var legal = [];
      for (var i = 0; i < pseudo.length; i++) {
        if (Chess.isLegalPseudo(state, pseudo[i])) legal.push(pseudo[i]);
      }
      return legal;
    },
    apply: function (state, move) {
      // 接受 move 物件或 UCI 字串。
      if (typeof move === 'string') move = Chess.parseUCI(state, move);
      return Chess.applyMove(state, move);
    },
    currentPlayer: function (state) { return state.turn; },
    insufficientMaterial: function (board) {
      var minors = [];
      for (var i = 0; i < 64; i++) {
        var p = Math.abs(board[i]);
        if (p === CH_P || p === CH_R || p === CH_Q) return false;
        if (p === CH_B || p === CH_N) minors.push({ piece: p, idx: i, side: board[i] > 0 ? 1 : -1 });
      }
      if (minors.length <= 1) return true;
      // 雙方各一象且同色格 -> 無法將死。
      if (minors.length === 2 && minors[0].piece === CH_B &&
          minors[1].piece === CH_B && minors[0].side !== minors[1].side) {
        var color = function (idx) { return (chRow(idx) + chCol(idx)) % 2; };
        return color(minors[0].idx) === color(minors[1].idx);
      }
      return false;
    },
    // 是否存在任一合法著法（找到第一手就停，搜尋熱路徑用）。
    hasLegalMove: function (state) {
      var pseudo = Chess.pseudoMoves(state, false);
      for (var i = 0; i < pseudo.length; i++) {
        if (Chess.isLegalPseudo(state, pseudo[i])) return true;
      }
      return false;
    },
    status: function (state) {
      var hasMove = Chess.hasLegalMove(state);
      var check = Chess.inCheck(state, state.turn);
      if (!hasMove) {
        return check
          ? { over: true, result: -state.turn, reason: '將死' }
          : { over: true, result: 0, reason: '逼和' };
      }
      if (state.halfmove >= 100) {
        return { over: true, result: 0, reason: '五十步規則和棋' };
      }
      if (Chess.insufficientMaterial(state.board)) {
        return { over: true, result: 0, reason: '子力不足和棋' };
      }
      return { over: false, result: null, check: check,
               reason: check ? '將軍' : '進行中' };
    },
    isTerminal: function (state) { return Chess.result(state) !== null; },
    // 快速終局判定（搜尋熱路徑，避免組 status 物件）。
    result: function (state) {
      if (state.halfmove >= 100) return 0;
      if (!Chess.hasLegalMove(state)) {
        return Chess.inCheck(state, state.turn) ? -state.turn : 0;
      }
      if (Chess.insufficientMaterial(state.board)) return 0;
      return null;
    },
    moveToUCI: function (move) {
      var uci = chSquareName(move.from) + chSquareName(move.to);
      if (move.promotion) uci += CH_LETTERS[move.promotion];
      return uci;
    },
    parseUCI: function (state, uci) {
      var from = chParseSquare(uci.slice(0, 2));
      var to = chParseSquare(uci.slice(2, 4));
      var promo = uci[4] ? CH_FROM_LETTER[uci[4].toLowerCase()] : 0;
      var legal = Chess.legalMoves(state);
      for (var i = 0; i < legal.length; i++) {
        if (legal[i].from === from && legal[i].to === to &&
            (legal[i].promotion || 0) === (promo || 0)) return legal[i];
      }
      // 升變未指定棋子時預設升后。
      if (!promo) {
        for (var j = 0; j < legal.length; j++) {
          if (legal[j].from === from && legal[j].to === to &&
              legal[j].promotion === CH_Q) return legal[j];
        }
      }
      throw new Error('西洋棋：不合法著法 ' + uci);
    },
    // SAN 記譜（標準代數記譜，含消歧義與 +/#）。
    moveToSAN: function (state, move) {
      if (move.castle) {
        var base = (move.castle === 'K' || move.castle === 'k')
          ? 'O-O' : 'O-O-O';
        return base + Chess.sanSuffix(state, move);
      }
      var piece = Math.abs(move.piece);
      var isCapture = move.captured !== 0 || move.enPassant;
      var san = '';
      if (piece === CH_P) {
        if (isCapture) san += 'abcdefgh'[chCol(move.from)] + 'x';
        san += chSquareName(move.to);
        if (move.promotion) san += '=' + CH_LETTERS[move.promotion].toUpperCase();
      } else {
        san += CH_LETTERS[piece].toUpperCase();
        // 消歧義：其他同種棋子也能走到同一格時標示列/行。
        var others = Chess.legalMoves(state).filter(function (m) {
          return m.to === move.to && m.from !== move.from &&
                 Math.abs(m.piece) === piece;
        });
        if (others.length) {
          var sameCol = others.some(function (m) {
            return chCol(m.from) === chCol(move.from);
          });
          var sameRow = others.some(function (m) {
            return chRow(m.from) === chRow(move.from);
          });
          if (!sameCol) san += 'abcdefgh'[chCol(move.from)];
          else if (!sameRow) san += (8 - chRow(move.from));
          else san += chSquareName(move.from);
        }
        if (isCapture) san += 'x';
        san += chSquareName(move.to);
      }
      return san + Chess.sanSuffix(state, move);
    },
    sanSuffix: function (state, move) {
      var next = Chess.applyMove(state, move);
      if (!Chess.inCheck(next, next.turn)) return '';
      return Chess.legalMoves(next).length === 0 ? '#' : '+';
    },
    parseSAN: function (state, san) {
      var clean = san.replace(/[+#!?]+$/, '');
      var legal = Chess.legalMoves(state);
      for (var i = 0; i < legal.length; i++) {
        if (Chess.moveToSAN(state, legal[i]).replace(/[+#]$/, '') === clean) {
          return legal[i];
        }
      }
      throw new Error('西洋棋：無法解析 SAN ' + san);
    },
    // perft：著法生成正確性驗證（起始局面 depth3 = 8902）。
    perft: function (state, depth) {
      if (depth === 0) return 1;
      var moves = Chess.legalMoves(state);
      if (depth === 1) return moves.length;
      var nodes = 0;
      for (var i = 0; i < moves.length; i++) {
        nodes += Chess.perft(Chess.applyMove(state, moves[i]), depth - 1);
      }
      return nodes;
    },
    divide: function (state, depth) {
      var moves = Chess.legalMoves(state);
      return moves.map(function (m) {
        return {
          move: Chess.moveToUCI(m),
          san: Chess.moveToSAN(state, m),
          nodes: Chess.perft(Chess.applyMove(state, m), depth - 1)
        };
      });
    },
    materialBalance: function (state) {
      var score = 0;
      for (var i = 0; i < 64; i++) {
        var v = state.board[i];
        if (v !== 0 && Math.abs(v) !== CH_K) {
          score += (v > 0 ? 1 : -1) * CH_VALUES[Math.abs(v)];
        }
      }
      return score; // 正值白方子力領先（厘兵）
    },
    // 評估（輪到下棋者視角）：子力 + PST + 兵形 + 象對 + 車開放線。
    evaluate: function (state) {
      var board = state.board;
      // 殘局判定：雙方后皆不在，或后+輕子很少。
      var queens = 0, minorsMajors = 0;
      for (var i = 0; i < 64; i++) {
        var p = Math.abs(board[i]);
        if (p === CH_Q) queens++;
        if (p === CH_N || p === CH_B || p === CH_R) minorsMajors++;
      }
      var endgame = queens === 0 || (queens <= 2 && minorsMajors <= 2);
      var score = 0; // 白方視角
      var bishops = { '1': 0, '-1': 0 };
      var pawnCols = { '1': new Array(8).fill(0), '-1': new Array(8).fill(0) };
      var rooks = [];
      for (i = 0; i < 64; i++) {
        var v = board[i];
        if (v === 0) continue;
        var piece = Math.abs(v), side = v > 0 ? 1 : -1;
        var pstIdx = side > 0 ? i : (7 - chRow(i)) * 8 + chCol(i);
        var table = piece === CH_K && endgame ? CH_PST.kingEnd : CH_PST[piece];
        score += side * (CH_VALUES[piece] + table[pstIdx]);
        if (piece === CH_B) bishops[String(side)]++;
        if (piece === CH_P) pawnCols[String(side)][chCol(i)]++;
        if (piece === CH_R) rooks.push({ idx: i, side: side });
      }
      if (bishops['1'] >= 2) score += 30;
      if (bishops['-1'] >= 2) score -= 30;
      // 疊兵 / 孤兵懲罰、通路兵獎勵。
      for (var s = 0; s < 2; s++) {
        var side2 = s === 0 ? 1 : -1;
        var cols = pawnCols[String(side2)];
        for (var c = 0; c < 8; c++) {
          if (cols[c] > 1) score -= side2 * 12 * (cols[c] - 1);
          if (cols[c] > 0 && (c === 0 || cols[c - 1] === 0) &&
              (c === 7 || cols[c + 1] === 0)) score -= side2 * 10;
        }
      }
      for (i = 0; i < 64; i++) {
        if (Math.abs(board[i]) !== CH_P) continue;
        var pside = board[i] > 0 ? 1 : -1;
        if (Chess.isPassedPawn(board, i, pside)) {
          var advance = pside > 0 ? 6 - chRow(i) : chRow(i) - 1;
          score += pside * (10 + advance * advance * 4);
        }
      }
      // 車在開放 / 半開放線獎勵。
      for (i = 0; i < rooks.length; i++) {
        var rc = chCol(rooks[i].idx);
        var ownPawns = pawnCols[String(rooks[i].side)][rc];
        var oppPawns = pawnCols[String(-rooks[i].side)][rc];
        if (ownPawns === 0 && oppPawns === 0) score += rooks[i].side * 20;
        else if (ownPawns === 0) score += rooks[i].side * 10;
      }
      return state.turn > 0 ? score : -score;
    },
    isPassedPawn: function (board, idx, side) {
      var row = chRow(idx), col = chCol(idx);
      var dir = side > 0 ? -1 : 1;
      var r = row + dir;
      while (r >= 0 && r < 8) {
        for (var dc = -1; dc <= 1; dc++) {
          var c = col + dc;
          if (c < 0 || c > 7) continue;
          if (board[r * 8 + c] === -side * CH_P) return false;
        }
        r += dir;
      }
      return true;
    },
    zobristKey: function (state) {
      var hash = [0, 0];
      for (var i = 0; i < 64; i++) {
        var v = state.board[i];
        if (v === 0) continue;
        var pieceIdx = (Math.abs(v) - 1) + (v > 0 ? 0 : 6);
        chZobrist.xorPiece(hash, pieceIdx, i);
      }
      if (state.turn < 0) chZobrist.xorSide(hash);
      var cast = chZobristCastle[state.castling];
      hash[0] = (hash[0] ^ cast[0]) >>> 0;
      hash[1] = (hash[1] ^ cast[1]) >>> 0;
      if (state.ep >= 0) {
        var epv = chZobristEp[chCol(state.ep)];
        hash[0] = (hash[0] ^ epv[0]) >>> 0;
        hash[1] = (hash[1] ^ epv[1]) >>> 0;
      }
      return chZobrist.key(hash);
    },
    keyOf: function (state) { return Chess.zobristKey(state); },
    // 著法排序：MVV-LVA 吃子優先、升變、將軍著法。
    orderMoves: function (state, moves) {
      return moves.slice().sort(function (a, b) {
        return Chess.moveOrderScore(b) - Chess.moveOrderScore(a);
      });
    },
    moveOrderScore: function (move) {
      var score = 0;
      if (move.captured !== 0) {
        score += 10000 + CH_VALUES[Math.abs(move.captured)] * 10 -
                 CH_VALUES[Math.abs(move.piece)] / 10;
      }
      if (move.promotion) score += 9000 + CH_VALUES[move.promotion];
      if (move.castle) score += 500;
      return score;
    },
    bestMove: function (state, opts) {
      opts = opts || {};
      var depth = opts.depth === undefined ? 3 : opts.depth;
      var rng = rngFrom(opts.seed === undefined ? 17 : opts.seed);
      var status = Chess.status(state);
      if (status.over) {
        return { move: null, score: 0, nodes: 0, status: status };
      }
      // 開局書：依歷史 UCI 序列查詢。
      if (!opts.noBook && state.history) {
        var bookMoves = CH_BOOK[state.history.join(' ')];
        if (bookMoves && bookMoves.length) {
          var uci = choice(rng, bookMoves);
          try {
            var bookMove = Chess.parseUCI(state, uci);
            return { move: bookMove, uci: uci,
                     san: Chess.moveToSAN(state, bookMove),
                     score: 0, nodes: 0, reason: '開局書' };
          } catch (e) { /* 書中著法不合法時落回搜尋 */ }
        }
      }
      var searchOpts = {
        depth: depth,
        keyOf: Chess.keyOf,
        orderMoves: Chess.orderMoves,
        quiescence: opts.quiescence !== false,
        captureMoves: function (s) { return Chess.captureMoves(s); },
        timeMs: opts.timeMs
      };
      var result = opts.iterative
        ? iterativeDeepening(Chess, state, Object.assign(
            {}, searchOpts, { maxDepth: depth }))
        : negamax(Chess, state, searchOpts);
      var pick = result.move, score = result.score;
      if (opts.noise && rng() < opts.noise && result.scored &&
          result.scored.length > 1) {
        // 低難度：挑分數差距在 150 厘兵內的次佳手，避免送后。
        var candidates = result.scored.filter(function (s) {
          return result.scored[0].score - s.score <= 150;
        });
        var alt = choice(rng, candidates);
        pick = alt.move; score = alt.score;
      }
      return {
        move: pick,
        uci: pick ? Chess.moveToUCI(pick) : null,
        san: pick ? Chess.moveToSAN(state, pick) : null,
        score: score, nodes: result.nodes, qNodes: result.qNodes || 0,
        pv: (result.pv || []).map(function (m) {
          return typeof m === 'object' ? Chess.moveToUCI(m) : m;
        }),
        depth: depth,
        mateIn: Math.abs(score) > MATE - 1000
          ? Math.ceil((MATE - Math.abs(score)) / 2) *
            (score > 0 ? 1 : -1)
          : null,
        reason: Math.abs(score) > MATE - 1000 ? '殺棋搜尋' : 'alpha-beta 搜尋'
      };
    },
    // 一步殺 / 兩步殺偵測（謎題模式用）。
    findMate: function (state, maxMoves) {
      maxMoves = maxMoves || 2;
      var result = Chess.bestMove(state, {
        depth: maxMoves * 2 - 1, noBook: true
      });
      if (result.mateIn !== null && result.mateIn > 0 &&
          result.mateIn <= maxMoves) {
        return { move: result.move, san: result.san,
                 mateIn: result.mateIn, pv: result.pv };
      }
      return null;
    },
    toString: function (state) {
      var rows = [];
      for (var r = 0; r < 8; r++) {
        var cells = [];
        for (var c = 0; c < 8; c++) {
          var v = state.board[r * 8 + c];
          if (v === 0) cells.push('.');
          else {
            var letter = CH_LETTERS[Math.abs(v)];
            cells.push(v > 0 ? letter.toUpperCase() : letter);
          }
        }
        rows.push((8 - r) + ' ' + cells.join(' '));
      }
      rows.push('  a b c d e f g h');
      return rows.join('\n');
    },
    pieceName: function (piece) {
      return CH_NAMES_ZH[Math.abs(piece)] || '?';
    },
    asGame: function () { return Chess; }
  };

  // ----------------------------------------------------------
  // 西洋跳棋（Checkers / English Draughts）：8x8 深色格
  // 1 = 白（下方，向上走）、-1 = 黑（上方，向下走）；
  // 王以 ±2 表示。吃子強制、多重跳躍算一手、升王停跳。
  // opts.allowBackwardCapture 可開啟兵向後吃子（國際跳棋風）。
  // ----------------------------------------------------------
  var CK_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

  var Checkers = {
    name: '西洋跳棋',
    newGame: function (opts) {
      var board = new Array(64).fill(0);
      for (var r = 0; r < 8; r++) {
        for (var c = 0; c < 8; c++) {
          if ((r + c) % 2 !== 1) continue;
          if (r < 3) board[r * 8 + c] = -1;
          else if (r > 4) board[r * 8 + c] = 1;
        }
      }
      return {
        board: board, turn: 1, moves: [], halfmove: 0,
        allowBackwardCapture: !!(opts && opts.allowBackwardCapture)
      };
    },
    clone: function (state) {
      return { board: state.board.slice(), turn: state.turn,
               moves: state.moves.slice(), halfmove: state.halfmove || 0,
               allowBackwardCapture: state.allowBackwardCapture };
    },
    fromString: function (str, turn) {
      // w/W 白兵/白王、b/B 黑兵/黑王、. 空。
      var clean = str.replace(/[^wWbB.]/g, '');
      if (clean.length !== 64) throw new Error('西洋跳棋：棋盤字串需 64 格');
      var board = [];
      for (var i = 0; i < 64; i++) {
        var ch = clean[i];
        board.push(ch === 'w' ? 1 : ch === 'W' ? 2
                 : ch === 'b' ? -1 : ch === 'B' ? -2 : 0);
      }
      return { board: board, turn: turn || 1, moves: [], halfmove: 0 };
    },
    toString: function (state) {
      var rows = [];
      for (var r = 0; r < 8; r++) {
        var cells = [];
        for (var c = 0; c < 8; c++) {
          var v = state.board[r * 8 + c];
          cells.push(v === 1 ? 'w' : v === 2 ? 'W'
                   : v === -1 ? 'b' : v === -2 ? 'B' : '.');
        }
        rows.push(cells.join(' '));
      }
      return rows.join('\n');
    },
    sideOf: function (v) { return v > 0 ? 1 : (v < 0 ? -1 : 0); },
    isKing: function (v) { return Math.abs(v) === 2; },
    forwardDir: function (player) { return player > 0 ? -1 : 1; },
    promotionRow: function (player) { return player > 0 ? 0 : 7; },
    // 從 idx 出發的所有吃子路徑（DFS 多重跳躍）。
    capturePathsFrom: function (board, idx, player, allowBackward) {
      var results = [];
      var piece = board[idx];
      var king = Checkers.isKing(piece);
      function dfs(b, pos, path, captures) {
        var r = Math.floor(pos / 8), c = pos % 8;
        var extended = false;
        for (var d = 0; d < 4; d++) {
          var dr = CK_DIRS[d][0], dc = CK_DIRS[d][1];
          if (!king && !allowBackward &&
              dr !== Checkers.forwardDir(player)) continue;
          var mr = r + dr, mc = c + dc;
          var lr = r + dr * 2, lc = c + dc * 2;
          if (lr < 0 || lr > 7 || lc < 0 || lc > 7) continue;
          var mid = mr * 8 + mc, land = lr * 8 + lc;
          if (Checkers.sideOf(b[mid]) !== -player) continue;
          if (b[land] !== 0) continue;
          extended = true;
          var next = b.slice();
          next[pos] = 0;
          var capturedPiece = next[mid];
          next[mid] = 0;
          var promotes = !king && lr === Checkers.promotionRow(player);
          next[land] = promotes ? player * 2 : piece;
          var newPath = path.concat([land]);
          var newCaps = captures.concat([mid]);
          if (promotes) {
            // 英式規則：跳進升王格立即停跳。
            results.push({ from: idx, to: land, path: newPath,
                           captures: newCaps, promotion: true,
                           capturedPieces: [capturedPiece] });
          } else {
            var before = results.length;
            dfs(next, land, newPath, newCaps);
            if (results.length === before) {
              results.push({ from: idx, to: land, path: newPath,
                             captures: newCaps, promotion: false });
            }
          }
        }
        return extended;
      }
      dfs(board.slice(), idx, [idx], []);
      return results;
    },
    legalMoves: function (state) {
      var board = state.board, player = state.turn;
      var captures = [], quiet = [];
      for (var idx = 0; idx < 64; idx++) {
        var v = board[idx];
        if (Checkers.sideOf(v) !== player) continue;
        var paths = Checkers.capturePathsFrom(
          board, idx, player, state.allowBackwardCapture);
        captures = captures.concat(paths);
        var r = Math.floor(idx / 8), c = idx % 8;
        var king = Checkers.isKing(v);
        for (var d = 0; d < 4; d++) {
          var dr = CK_DIRS[d][0], dc = CK_DIRS[d][1];
          if (!king && dr !== Checkers.forwardDir(player)) continue;
          var rr = r + dr, cc = c + dc;
          if (rr < 0 || rr > 7 || cc < 0 || cc > 7) continue;
          var to = rr * 8 + cc;
          if (board[to] === 0) {
            quiet.push({
              from: idx, to: to, path: [idx, to], captures: [],
              promotion: !king && rr === Checkers.promotionRow(player)
            });
          }
        }
      }
      // 吃子強制：有吃子著法時只能吃。
      return captures.length ? captures : quiet;
    },
    apply: function (state, move) {
      var next = Checkers.clone(state);
      var piece = next.board[move.from];
      next.board[move.from] = 0;
      for (var i = 0; i < move.captures.length; i++) {
        next.board[move.captures[i]] = 0;
      }
      next.board[move.to] = move.promotion ? state.turn * 2 : piece;
      next.halfmove = (move.captures.length || Math.abs(piece) === 1)
        ? 0 : (state.halfmove || 0) + 1;
      next.turn = -state.turn;
      next.moves.push(move);
      return next;
    },
    counts: function (state) {
      var white = 0, black = 0, whiteKings = 0, blackKings = 0;
      for (var i = 0; i < 64; i++) {
        var v = state.board[i];
        if (v === 1) white++;
        else if (v === 2) { white++; whiteKings++; }
        else if (v === -1) black++;
        else if (v === -2) { black++; blackKings++; }
      }
      return { white: white, black: black,
               whiteKings: whiteKings, blackKings: blackKings };
    },
    // 是否存在任一合法著法（early-exit，不列舉多重跳躍）。
    hasLegalMove: function (state) {
      var board = state.board, player = state.turn;
      for (var idx = 0; idx < 64; idx++) {
        var v = board[idx];
        if (Checkers.sideOf(v) !== player) continue;
        var r = Math.floor(idx / 8), c = idx % 8;
        var king = Checkers.isKing(v);
        for (var d = 0; d < 4; d++) {
          var dr = CK_DIRS[d][0], dc = CK_DIRS[d][1];
          var forward = dr === Checkers.forwardDir(player);
          var rr = r + dr, cc = c + dc;
          if (rr < 0 || rr > 7 || cc < 0 || cc > 7) continue;
          var to = rr * 8 + cc;
          if (board[to] === 0 && (king || forward)) return true;
          if (Checkers.sideOf(board[to]) === -player &&
              (king || forward || state.allowBackwardCapture)) {
            var lr = r + dr * 2, lc = c + dc * 2;
            if (lr >= 0 && lr <= 7 && lc >= 0 && lc <= 7 &&
                board[lr * 8 + lc] === 0) return true;
          }
        }
      }
      return false;
    },
    // 廉價行動力估計：可走格 + 可吃落點數（不展開多重跳躍）。
    mobilityEstimate: function (board, player, allowBackward) {
      var count = 0;
      for (var idx = 0; idx < 64; idx++) {
        var v = board[idx];
        if (Checkers.sideOf(v) !== player) continue;
        var r = Math.floor(idx / 8), c = idx % 8;
        var king = Checkers.isKing(v);
        for (var d = 0; d < 4; d++) {
          var dr = CK_DIRS[d][0], dc = CK_DIRS[d][1];
          var forward = dr === Checkers.forwardDir(player);
          var rr = r + dr, cc = c + dc;
          if (rr < 0 || rr > 7 || cc < 0 || cc > 7) continue;
          var to = rr * 8 + cc;
          if (board[to] === 0 && (king || forward)) count++;
          else if (Checkers.sideOf(board[to]) === -player &&
                   (king || forward || allowBackward)) {
            var lr = r + dr * 2, lc = c + dc * 2;
            if (lr >= 0 && lr <= 7 && lc >= 0 && lc <= 7 &&
                board[lr * 8 + lc] === 0) count += 2;
          }
        }
      }
      return count;
    },
    isTerminal: function (state) {
      return !Checkers.hasLegalMove(state) ||
             (state.halfmove || 0) >= 80;
    },
    result: function (state) {
      if ((state.halfmove || 0) >= 80) return 0;
      if (!Checkers.hasLegalMove(state)) return -state.turn;
      return null;
    },
    currentPlayer: function (state) { return state.turn; },
    // 評估：子力（兵100/王300）+ 推進 + 中央 + 底線防守 + 行動力。
    evaluate: function (state) {
      if ((state.halfmove || 0) >= 80) return 0;
      var score = 0; // 白方視角
      for (var i = 0; i < 64; i++) {
        var v = state.board[i];
        if (v === 0) continue;
        var side = Checkers.sideOf(v);
        var r = Math.floor(i / 8), c = i % 8;
        var value = Checkers.isKing(v) ? 300 : 100;
        if (!Checkers.isKing(v)) {
          var advance = side > 0 ? 7 - r : r;
          value += advance * 6;
          if (advance >= 5) value += 25; // 接近升王
          // 底線守衛：留在自家底線防止對手升王。
          if ((side > 0 && r === 7) || (side < 0 && r === 0)) value += 8;
        } else {
          // 王往中央靠攏。
          value += (3.5 - Math.abs(c - 3.5)) * 4;
        }
        if (c >= 2 && c <= 5 && r >= 2 && r <= 5) value += 8;
        // 邊線子較安全（少一側被吃）。
        if (c === 0 || c === 7) value += 6;
        score += side * value;
      }
      var myMoves = Checkers.mobilityEstimate(
        state.board, state.turn, state.allowBackwardCapture);
      if (myMoves === 0) return -MATE;
      var oppMoves = Checkers.mobilityEstimate(
        state.board, -state.turn, state.allowBackwardCapture);
      score += state.turn * (myMoves - oppMoves) * 3;
      return state.turn > 0 ? score : -score;
    },
    keyOf: function (state) {
      return state.board.join(',') + '|' + state.turn;
    },
    orderMoves: function (state, moves) {
      return moves.slice().sort(function (a, b) {
        return (b.captures.length * 10 + (b.promotion ? 5 : 0)) -
               (a.captures.length * 10 + (a.promotion ? 5 : 0));
      });
    },
    moveToString: function (move) {
      var sep = move.captures.length ? 'x' : '-';
      return move.path.map(function (idx) {
        return 'abcdefgh'[idx % 8] + (8 - Math.floor(idx / 8));
      }).join(sep);
    },
    bestMove: function (state, opts) {
      opts = opts || {};
      var depth = opts.depth === undefined ? 6 : opts.depth;
      var rng = rngFrom(opts.seed === undefined ? 19 : opts.seed);
      var moves = Checkers.legalMoves(state);
      if (!moves.length) return { move: null, score: -MATE, nodes: 0 };
      var result = negamax(Checkers, state, {
        depth: depth, keyOf: Checkers.keyOf,
        orderMoves: Checkers.orderMoves, timeMs: opts.timeMs,
        quiescence: true,
        captureMoves: function (s) {
          return Checkers.legalMoves(s).filter(function (m) {
            return m.captures.length > 0;
          });
        }
      });
      var pick = result.move, score = result.score;
      if (opts.noise && rng() < opts.noise && result.scored.length > 1) {
        var alt = result.scored[randInt(rng,
          Math.min(4, result.scored.length))];
        pick = alt.move; score = alt.score;
      }
      return {
        move: pick, notation: pick ? Checkers.moveToString(pick) : null,
        score: score, nodes: result.nodes, depth: depth,
        reason: pick && pick.captures.length >= 2 ? '多重跳躍吃子'
              : pick && pick.captures.length === 1 ? '吃子'
              : pick && pick.promotion ? '升王' : '搜尋評估'
      };
    },
    // 強制吃子鏈分析：最長吃子路徑（謎題/提示用）。
    longestCapture: function (state) {
      var moves = Checkers.legalMoves(state).filter(function (m) {
        return m.captures.length > 0;
      });
      if (!moves.length) return null;
      moves.sort(function (a, b) {
        return b.captures.length - a.captures.length;
      });
      return moves[0];
    },
    asGame: function () { return Checkers; }
  };

  // ----------------------------------------------------------
  // 求解器示範一：八數碼（8-puzzle）A* / IDA*
  // 棋盤長度 9，0 為空格，目標 [1..8,0]。
  // 啟發函數：曼哈頓距離 + 線性衝突（linear conflict）。
  // ----------------------------------------------------------
  var EightPuzzle = {
    name: '八數碼',
    GOAL: [1, 2, 3, 4, 5, 6, 7, 8, 0],
    isGoal: function (board) {
      for (var i = 0; i < 9; i++) if (board[i] !== EightPuzzle.GOAL[i]) return false;
      return true;
    },
    inversions: function (board) {
      var tiles = board.filter(function (v) { return v !== 0; });
      var inv = 0;
      for (var i = 0; i < tiles.length; i++) {
        for (var j = i + 1; j < tiles.length; j++) {
          if (tiles[i] > tiles[j]) inv++;
        }
      }
      return inv;
    },
    isSolvable: function (board) {
      return EightPuzzle.inversions(board) % 2 === 0;
    },
    manhattan: function (board) {
      var sum = 0;
      for (var i = 0; i < 9; i++) {
        var v = board[i];
        if (v === 0) continue;
        var goal = v - 1;
        sum += Math.abs(Math.floor(i / 3) - Math.floor(goal / 3)) +
               Math.abs((i % 3) - (goal % 3));
      }
      return sum;
    },
    misplaced: function (board) {
      var count = 0;
      for (var i = 0; i < 9; i++) {
        if (board[i] !== 0 && board[i] !== EightPuzzle.GOAL[i]) count++;
      }
      return count;
    },
    // 線性衝突：同列/同行兩子目標也在該列/行但順序顛倒，
    // 每對衝突至少多花 2 步。
    linearConflicts: function (board) {
      var conflicts = 0, r, c, i, j;
      for (r = 0; r < 3; r++) {
        var rowTiles = [];
        for (c = 0; c < 3; c++) {
          var v = board[r * 3 + c];
          if (v !== 0 && Math.floor((v - 1) / 3) === r) rowTiles.push(v);
        }
        for (i = 0; i < rowTiles.length; i++) {
          for (j = i + 1; j < rowTiles.length; j++) {
            if (rowTiles[i] > rowTiles[j]) conflicts++;
          }
        }
      }
      for (c = 0; c < 3; c++) {
        var colTiles = [];
        for (r = 0; r < 3; r++) {
          var v2 = board[r * 3 + c];
          if (v2 !== 0 && (v2 - 1) % 3 === c) colTiles.push(v2);
        }
        for (i = 0; i < colTiles.length; i++) {
          for (j = i + 1; j < colTiles.length; j++) {
            if (colTiles[i] > colTiles[j]) conflicts++;
          }
        }
      }
      return conflicts;
    },
    heuristic: function (board) {
      return EightPuzzle.manhattan(board) +
             2 * EightPuzzle.linearConflicts(board);
    },
    neighbors: function (board) {
      var blank = board.indexOf(0);
      var r = Math.floor(blank / 3), c = blank % 3;
      var out = [];
      var dirs = [[-1, 0, '上'], [1, 0, '下'], [0, -1, '左'], [0, 1, '右']];
      for (var d = 0; d < 4; d++) {
        var rr = r + dirs[d][0], cc = c + dirs[d][1];
        if (rr < 0 || rr > 2 || cc < 0 || cc > 2) continue;
        var next = board.slice();
        var swapIdx = rr * 3 + cc;
        next[blank] = next[swapIdx];
        next[swapIdx] = 0;
        out.push({ board: next, tile: board[swapIdx], direction: dirs[d][2] });
      }
      return out;
    },
    // 從目標隨機走 steps 步打亂（保證可解）。
    scramble: function (steps, seed) {
      var rng = rngFrom(seed === undefined ? 23 : seed);
      var board = EightPuzzle.GOAL.slice();
      var prevBlank = -1;
      for (var i = 0; i < steps; i++) {
        var options = EightPuzzle.neighbors(board).filter(function (n) {
          return n.board.indexOf(0) !== prevBlank;
        });
        prevBlank = board.indexOf(0);
        board = choice(rng, options).board;
      }
      return board;
    },
    // A* 求解，回傳最佳步數與完整路徑。
    solveAStar: function (board, opts) {
      opts = opts || {};
      if (!EightPuzzle.isSolvable(board)) {
        return { solvable: false, reason: '逆序數為奇數，無解' };
      }
      var heuristic = opts.heuristic || EightPuzzle.heuristic;
      var startKey = board.join(',');
      var open = new Heap(function (a, b) {
        return a.f - b.f || a.h - b.h;
      });
      var cameFrom = new Map(); // key -> {prevKey, tile, board}
      var gScore = new Map();
      gScore.set(startKey, 0);
      cameFrom.set(startKey, { prevKey: null, tile: null, board: board.slice() });
      open.push({ key: startKey, board: board.slice(), g: 0,
                  h: heuristic(board), f: heuristic(board) });
      var expanded = 0, generated = 0;
      var maxNodes = opts.maxNodes || 500000;
      while (!open.isEmpty()) {
        var current = open.pop();
        if (current.g > gScore.get(current.key)) continue;
        expanded++;
        if (expanded > maxNodes) {
          return { solvable: true, solved: false, expanded: expanded,
                   reason: '超過節點上限' };
        }
        if (EightPuzzle.isGoal(current.board)) {
          var path = [], tiles = [], key = current.key;
          while (key !== null) {
            var node = cameFrom.get(key);
            path.unshift(node.board);
            if (node.tile !== null) tiles.unshift(node.tile);
            key = node.prevKey;
          }
          return {
            solvable: true, solved: true, length: tiles.length,
            tiles: tiles, path: path, expanded: expanded,
            generated: generated, algorithm: 'A*'
          };
        }
        var neighbors = EightPuzzle.neighbors(current.board);
        for (var i = 0; i < neighbors.length; i++) {
          var nb = neighbors[i];
          var nKey = nb.board.join(',');
          var ng = current.g + 1;
          generated++;
          if (gScore.has(nKey) && gScore.get(nKey) <= ng) continue;
          gScore.set(nKey, ng);
          cameFrom.set(nKey, { prevKey: current.key, tile: nb.tile,
                               board: nb.board });
          var h = heuristic(nb.board);
          open.push({ key: nKey, board: nb.board, g: ng, h: h, f: ng + h });
        }
      }
      return { solvable: false, solved: false, expanded: expanded };
    },
    // IDA*：迭代加深 A*，記憶體 O(depth)。
    solveIDAStar: function (board, opts) {
      opts = opts || {};
      if (!EightPuzzle.isSolvable(board)) {
        return { solvable: false, reason: '逆序數為奇數，無解' };
      }
      var heuristic = opts.heuristic || EightPuzzle.heuristic;
      var bound = heuristic(board);
      var path = [board.slice()];
      var tiles = [];
      var expanded = 0;
      var maxNodes = opts.maxNodes || 2000000;
      function dfs(current, g, prevBlank) {
        expanded++;
        if (expanded > maxNodes) return -2;
        var f = g + heuristic(current);
        if (f > bound) return f;
        if (EightPuzzle.isGoal(current)) return -1;
        var minNext = Infinity;
        var neighbors = EightPuzzle.neighbors(current);
        // 依啟發值排序，讓 IDA* 更快找到解。
        neighbors.sort(function (a, b) {
          return heuristic(a.board) - heuristic(b.board);
        });
        for (var i = 0; i < neighbors.length; i++) {
          var nb = neighbors[i];
          if (nb.board.indexOf(0) === prevBlank) continue;
          path.push(nb.board);
          tiles.push(nb.tile);
          var t = dfs(nb.board, g + 1, current.indexOf(0));
          if (t === -1 || t === -2) return t;
          if (t < minNext) minNext = t;
          path.pop();
          tiles.pop();
        }
        return minNext;
      }
      for (;;) {
        var t = dfs(board.slice(), 0, -1);
        if (t === -1) {
          return { solvable: true, solved: true, length: tiles.length,
                   tiles: tiles.slice(), path: path.slice(),
                   expanded: expanded, algorithm: 'IDA*' };
        }
        if (t === -2 || t === Infinity) {
          return { solvable: true, solved: false, expanded: expanded,
                   reason: '超過節點上限' };
        }
        bound = t;
      }
    },
    // BFS（無啟發基準線，比較節點數用）。
    solveBFS: function (board, opts) {
      opts = opts || {};
      if (!EightPuzzle.isSolvable(board)) return { solvable: false };
      var queue = [{ board: board.slice(), tiles: [] }];
      var head = 0;
      var seen = new Set([board.join(',')]);
      var expanded = 0;
      var maxNodes = opts.maxNodes || 200000;
      while (head < queue.length) {
        var current = queue[head++];
        expanded++;
        if (expanded > maxNodes) {
          return { solvable: true, solved: false, expanded: expanded };
        }
        if (EightPuzzle.isGoal(current.board)) {
          return { solvable: true, solved: true,
                   length: current.tiles.length, tiles: current.tiles,
                   expanded: expanded, algorithm: 'BFS' };
        }
        var neighbors = EightPuzzle.neighbors(current.board);
        for (var i = 0; i < neighbors.length; i++) {
          var key = neighbors[i].board.join(',');
          if (seen.has(key)) continue;
          seen.add(key);
          queue.push({ board: neighbors[i].board,
                       tiles: current.tiles.concat([neighbors[i].tile]) });
        }
      }
      return { solvable: false, solved: false, expanded: expanded };
    },
    compareSolvers: function (board) {
      return [
        EightPuzzle.solveBFS(board),
        EightPuzzle.solveAStar(board),
        EightPuzzle.solveIDAStar(board)
      ].map(function (r) {
        return { algorithm: r.algorithm, solved: !!r.solved,
                 length: r.length, expanded: r.expanded };
      });
    },
    toString: function (board) {
      var rows = [];
      for (var r = 0; r < 3; r++) {
        rows.push(board.slice(r * 3, r * 3 + 3).map(function (v) {
          return v === 0 ? '.' : String(v);
        }).join(' '));
      }
      return rows.join('\n');
    }
  };

  // ----------------------------------------------------------
  // 求解器示範二：N 皇后（回溯計數 + min-conflicts 局部搜尋）
  // 解以 cols[row] = 皇后所在欄 表示。
  // ----------------------------------------------------------
  var NQueens = {
    name: 'N 皇后',
    isValid: function (cols) {
      var n = cols.length;
      for (var i = 0; i < n; i++) {
        for (var j = i + 1; j < n; j++) {
          if (cols[i] === cols[j]) return false;
          if (Math.abs(cols[i] - cols[j]) === j - i) return false;
        }
      }
      return true;
    },
    conflicts: function (cols) {
      var n = cols.length, count = 0;
      for (var i = 0; i < n; i++) {
        for (var j = i + 1; j < n; j++) {
          if (cols[i] === cols[j] ||
              Math.abs(cols[i] - cols[j]) === j - i) count++;
        }
      }
      return count;
    },
    // 回溯找一組解（位元遮罩加速）。
    solveOne: function (n) {
      var cols = new Array(n).fill(-1);
      var usedCol = 0, usedDiag1 = 0, usedDiag2 = 0, nodes = 0;
      function dfs(row) {
        nodes++;
        if (row === n) return true;
        for (var c = 0; c < n; c++) {
          var d1 = row + c, d2 = row - c + n - 1;
          if ((usedCol >> c) & 1) continue;
          if ((usedDiag1 >> d1) & 1) continue;
          if ((usedDiag2 >> d2) & 1) continue;
          cols[row] = c;
          usedCol |= (1 << c); usedDiag1 |= (1 << d1); usedDiag2 |= (1 << d2);
          if (dfs(row + 1)) return true;
          usedCol &= ~(1 << c); usedDiag1 &= ~(1 << d1); usedDiag2 &= ~(1 << d2);
          cols[row] = -1;
        }
        return false;
      }
      var found = dfs(0);
      return { n: n, solved: found, cols: found ? cols.slice() : null,
               nodes: nodes };
    },
    // 計數全部解（n=8 已知 92 組；n<=12 可行）。
    countSolutions: function (n, limit) {
      limit = limit || Infinity;
      var count = 0, nodes = 0;
      var all = (1 << n) - 1;
      function dfs(colsMask, diag1, diag2) {
        nodes++;
        if (colsMask === all) { count++; return; }
        var available = all & ~(colsMask | diag1 | diag2);
        while (available && count < limit) {
          var bit = available & -available;
          available -= bit;
          dfs(colsMask | bit, (diag1 | bit) << 1, (diag2 | bit) >> 1);
        }
      }
      dfs(0, 0, 0);
      return { n: n, count: count, nodes: nodes };
    },
    allSolutions: function (n, limit) {
      limit = limit || 100;
      var solutions = [];
      var cols = new Array(n).fill(-1);
      function safe(row, col) {
        for (var i = 0; i < row; i++) {
          if (cols[i] === col) return false;
          if (Math.abs(cols[i] - col) === row - i) return false;
        }
        return true;
      }
      function dfs(row) {
        if (solutions.length >= limit) return;
        if (row === n) { solutions.push(cols.slice()); return; }
        for (var c = 0; c < n; c++) {
          if (!safe(row, c)) continue;
          cols[row] = c;
          dfs(row + 1);
          cols[row] = -1;
        }
      }
      dfs(0);
      return solutions;
    },
    // min-conflicts：隨機初始 + 每次移動衝突皇后到衝突最少欄位，
    // 可解很大的 n（如 100+）。
    minConflicts: function (n, opts) {
      opts = opts || {};
      var rng = rngFrom(opts.seed === undefined ? 29 : opts.seed);
      var maxSteps = opts.maxSteps || 10000;
      var maxRestarts = opts.maxRestarts || 50;
      for (var restart = 0; restart < maxRestarts; restart++) {
        var cols = [];
        for (var i = 0; i < n; i++) cols.push(randInt(rng, n));
        // 衝突計數陣列：欄、兩組對角線。
        var colCount = new Array(n).fill(0);
        var diag1 = new Array(2 * n).fill(0);
        var diag2 = new Array(2 * n).fill(0);
        for (i = 0; i < n; i++) {
          colCount[cols[i]]++;
          diag1[i + cols[i]]++;
          diag2[i - cols[i] + n]++;
        }
        function conflictsAt(row, col) {
          return (colCount[col] - (cols[row] === col ? 1 : 0)) +
                 (diag1[row + col] - (cols[row] === col ? 1 : 0)) +
                 (diag2[row - col + n] - (cols[row] === col ? 1 : 0));
        }
        for (var step = 0; step < maxSteps; step++) {
          var conflicted = [];
          for (i = 0; i < n; i++) {
            if (conflictsAt(i, cols[i]) > 0) conflicted.push(i);
          }
          if (!conflicted.length) {
            return { n: n, solved: true, cols: cols.slice(),
                     steps: step, restarts: restart };
          }
          var row = choice(rng, conflicted);
          var bestCols = [], bestConf = Infinity;
          for (var c = 0; c < n; c++) {
            var conf = conflictsAt(row, c);
            if (conf < bestConf) { bestConf = conf; bestCols = [c]; }
            else if (conf === bestConf) bestCols.push(c);
          }
          var newCol = choice(rng, bestCols);
          if (newCol !== cols[row]) {
            colCount[cols[row]]--; diag1[row + cols[row]]--;
            diag2[row - cols[row] + n]--;
            cols[row] = newCol;
            colCount[newCol]++; diag1[row + newCol]++;
            diag2[row - newCol + n]++;
          }
        }
      }
      return { n: n, solved: false, cols: null,
               steps: maxSteps, restarts: maxRestarts };
    },
    toString: function (cols) {
      var n = cols.length, rows = [];
      for (var r = 0; r < n; r++) {
        var cells = [];
        for (var c = 0; c < n; c++) cells.push(cols[r] === c ? 'Q' : '.');
        rows.push(cells.join(' '));
      }
      return rows.join('\n');
    }
  };

  // ----------------------------------------------------------
  // 求解器示範三：數獨（約束傳播 + MRV 回溯）
  // 棋盤：長度 81 陣列或 81 字元字串（0/. 為空）。
  // ----------------------------------------------------------
  var SUDOKU_UNITS = (function () {
    var units = [], r, c, br, bc;
    for (r = 0; r < 9; r++) {
      var row = [];
      for (c = 0; c < 9; c++) row.push(r * 9 + c);
      units.push(row);
    }
    for (c = 0; c < 9; c++) {
      var col = [];
      for (r = 0; r < 9; r++) col.push(r * 9 + c);
      units.push(col);
    }
    for (br = 0; br < 3; br++) {
      for (bc = 0; bc < 3; bc++) {
        var box = [];
        for (r = 0; r < 3; r++) {
          for (c = 0; c < 3; c++) box.push((br * 3 + r) * 9 + bc * 3 + c);
        }
        units.push(box);
      }
    }
    return units;
  })();
  var SUDOKU_PEERS = (function () {
    var peers = [];
    for (var i = 0; i < 81; i++) peers.push(new Set());
    SUDOKU_UNITS.forEach(function (unit) {
      unit.forEach(function (cell) {
        unit.forEach(function (other) {
          if (other !== cell) peers[cell].add(other);
        });
      });
    });
    return peers.map(function (s) { return Array.from(s); });
  })();

  var Sudoku = {
    name: '數獨',
    parse: function (input) {
      if (Array.isArray(input)) {
        if (input.length !== 81) throw new Error('數獨：需 81 格');
        return input.slice();
      }
      var clean = String(input).replace(/[^0-9.]/g, '');
      if (clean.length !== 81) throw new Error('數獨：字串需 81 格');
      return clean.split('').map(function (ch) {
        return ch === '.' ? 0 : parseInt(ch, 10);
      });
    },
    toString: function (grid) {
      var rows = [];
      for (var r = 0; r < 9; r++) {
        if (r > 0 && r % 3 === 0) rows.push('------+-------+------');
        var cells = [];
        for (var c = 0; c < 9; c++) {
          if (c > 0 && c % 3 === 0) cells.push('|');
          var v = grid[r * 9 + c];
          cells.push(v === 0 ? '.' : String(v));
        }
        rows.push(cells.join(' '));
      }
      return rows.join('\n');
    },
    toCompact: function (grid) { return grid.join(''); },
    isValidGrid: function (grid) {
      for (var u = 0; u < SUDOKU_UNITS.length; u++) {
        var seen = new Set();
        var unit = SUDOKU_UNITS[u];
        for (var i = 0; i < 9; i++) {
          var v = grid[unit[i]];
          if (v === 0) continue;
          if (seen.has(v)) return false;
          seen.add(v);
        }
      }
      return true;
    },
    isSolved: function (grid) {
      return grid.indexOf(0) < 0 && Sudoku.isValidGrid(grid);
    },
    candidates: function (grid, idx) {
      if (grid[idx] !== 0) return [];
      var used = new Set();
      var peers = SUDOKU_PEERS[idx];
      for (var i = 0; i < peers.length; i++) {
        if (grid[peers[i]] !== 0) used.add(grid[peers[i]]);
      }
      var out = [];
      for (var d = 1; d <= 9; d++) if (!used.has(d)) out.push(d);
      return out;
    },
    allCandidates: function (grid) {
      var out = [];
      for (var i = 0; i < 81; i++) out.push(Sudoku.candidates(grid, i));
      return out;
    },
    // 約束傳播：反覆套用 naked singles 與 hidden singles。
    // 回傳 {grid, filled, stuck, contradiction}，不修改輸入。
    propagate: function (input) {
      var grid = Sudoku.parse(input);
      if (!Sudoku.isValidGrid(grid)) {
        return { grid: grid, filled: 0, contradiction: true };
      }
      var filled = 0, changed = true;
      while (changed) {
        changed = false;
        var cands = Sudoku.allCandidates(grid);
        // Naked singles：某格只剩一個候選。
        for (var i = 0; i < 81; i++) {
          if (grid[i] !== 0) continue;
          if (cands[i].length === 0) {
            return { grid: grid, filled: filled, contradiction: true };
          }
          if (cands[i].length === 1) {
            grid[i] = cands[i][0];
            filled++;
            changed = true;
          }
        }
        if (changed) continue;
        // Hidden singles：某數字在一個 unit 中只有一格能放。
        cands = Sudoku.allCandidates(grid);
        for (var u = 0; u < SUDOKU_UNITS.length && !changed; u++) {
          var unit = SUDOKU_UNITS[u];
          for (var d = 1; d <= 9; d++) {
            var places = unit.filter(function (cell) {
              return grid[cell] === 0 && cands[cell].indexOf(d) >= 0;
            });
            var already = unit.some(function (cell) {
              return grid[cell] === d;
            });
            if (!already && places.length === 0) {
              return { grid: grid, filled: filled, contradiction: true };
            }
            if (!already && places.length === 1) {
              grid[places[0]] = d;
              filled++;
              changed = true;
              break;
            }
          }
        }
      }
      return { grid: grid, filled: filled, contradiction: false,
               solved: Sudoku.isSolved(grid) };
    },
    // 完整求解：先傳播，再 MRV（候選最少優先）回溯。
    solve: function (input, opts) {
      opts = opts || {};
      var grid = Sudoku.parse(input);
      if (!Sudoku.isValidGrid(grid)) {
        return { solved: false, reason: '題目本身矛盾' };
      }
      var nodes = 0, backtracks = 0;
      var rng = opts.randomize ? rngFrom(opts.seed || 31) : null;
      function dfs(current) {
        nodes++;
        var prop = Sudoku.propagate(current);
        if (prop.contradiction) { backtracks++; return null; }
        var g = prop.grid;
        if (g.indexOf(0) < 0) return g;
        // MRV：挑候選最少的空格。
        var bestIdx = -1, bestCands = null;
        for (var i = 0; i < 81; i++) {
          if (g[i] !== 0) continue;
          var cands = Sudoku.candidates(g, i);
          if (!bestCands || cands.length < bestCands.length) {
            bestIdx = i; bestCands = cands;
            if (cands.length <= 2) break;
          }
        }
        var order = rng ? shuffle(rng, bestCands) : bestCands;
        for (var k = 0; k < order.length; k++) {
          var next = g.slice();
          next[bestIdx] = order[k];
          var result = dfs(next);
          if (result) return result;
        }
        backtracks++;
        return null;
      }
      var solution = dfs(grid);
      return {
        solved: !!solution, solution: solution,
        nodes: nodes, backtracks: backtracks,
        givens: grid.filter(function (v) { return v !== 0; }).length
      };
    },
    // 計數解的個數（上限 limit，驗證唯一解用）。
    countSolutions: function (input, limit) {
      limit = limit || 2;
      var grid = Sudoku.parse(input);
      if (!Sudoku.isValidGrid(grid)) return 0;
      var count = 0;
      function dfs(current) {
        if (count >= limit) return;
        var prop = Sudoku.propagate(current);
        if (prop.contradiction) return;
        var g = prop.grid;
        if (g.indexOf(0) < 0) { count++; return; }
        var bestIdx = -1, bestCands = null;
        for (var i = 0; i < 81; i++) {
          if (g[i] !== 0) continue;
          var cands = Sudoku.candidates(g, i);
          if (!bestCands || cands.length < bestCands.length) {
            bestIdx = i; bestCands = cands;
            if (cands.length <= 2) break;
          }
        }
        for (var k = 0; k < bestCands.length; k++) {
          var next = g.slice();
          next[bestIdx] = bestCands[k];
          dfs(next);
          if (count >= limit) return;
        }
      }
      dfs(grid);
      return count;
    },
    // 產生完整解（隨機化回溯）。
    generateSolution: function (seed) {
      var empty = new Array(81).fill(0);
      return Sudoku.solve(empty, { randomize: true, seed: seed }).solution;
    },
    // 出題：從完整解挖洞，保持唯一解。
    // difficulty: 'easy'(40提示) 'medium'(32) 'hard'(26) 或數字。
    generate: function (difficulty, seed) {
      var targets = { easy: 40, medium: 32, hard: 26, expert: 22 };
      var target = typeof difficulty === 'number'
        ? difficulty : (targets[difficulty] || 32);
      var rng = rngFrom(seed === undefined ? 37 : seed);
      var solution = Sudoku.generateSolution(seed);
      var puzzle = solution.slice();
      var order = shuffle(rng, Array.from({ length: 81 }, function (_, i) { return i; }));
      var givens = 81;
      for (var i = 0; i < order.length && givens > target; i++) {
        var idx = order[i];
        // 對稱挖洞：同時挖對角對稱格，題面較美觀。
        var mirror = 80 - idx;
        var backup = puzzle[idx], backupMirror = puzzle[mirror];
        puzzle[idx] = 0;
        var removed = 1;
        if (mirror !== idx && puzzle[mirror] !== 0 && givens - 2 >= target) {
          puzzle[mirror] = 0;
          removed = 2;
        }
        if (Sudoku.countSolutions(puzzle, 2) !== 1) {
          puzzle[idx] = backup;
          puzzle[mirror] = backupMirror;
        } else {
          givens -= removed;
        }
      }
      return { puzzle: puzzle, solution: solution, givens: givens,
               difficulty: difficulty || 'medium' };
    },
    // 提示：找一個可用 naked/hidden single 推出的格子。
    hint: function (input) {
      var grid = Sudoku.parse(input);
      var cands = Sudoku.allCandidates(grid);
      for (var i = 0; i < 81; i++) {
        if (grid[i] === 0 && cands[i].length === 1) {
          return { index: i, row: Math.floor(i / 9), col: i % 9,
                   value: cands[i][0], technique: '唯一候選（naked single）' };
        }
      }
      for (var u = 0; u < SUDOKU_UNITS.length; u++) {
        var unit = SUDOKU_UNITS[u];
        for (var d = 1; d <= 9; d++) {
          var places = unit.filter(function (cell) {
            return grid[cell] === 0 && cands[cell].indexOf(d) >= 0;
          });
          var already = unit.some(function (cell) { return grid[cell] === d; });
          if (!already && places.length === 1) {
            var idx = places[0];
            return { index: idx, row: Math.floor(idx / 9), col: idx % 9,
                     value: d, technique: '隱藏唯一（hidden single）' };
          }
        }
      }
      var solved = Sudoku.solve(grid);
      if (solved.solved) {
        for (var j = 0; j < 81; j++) {
          if (grid[j] === 0) {
            return { index: j, row: Math.floor(j / 9), col: j % 9,
                     value: solved.solution[j], technique: '搜尋推導' };
          }
        }
      }
      return null;
    },
    // 難度評估：依傳播能解多少 + 回溯節點數分級。
    rateDifficulty: function (input) {
      var grid = Sudoku.parse(input);
      var prop = Sudoku.propagate(grid);
      var solved = Sudoku.solve(grid);
      var empties = grid.filter(function (v) { return v === 0; }).length;
      var logicRatio = empties ? prop.filled / empties : 1;
      var level;
      if (!solved.solved) level = '無解';
      else if (logicRatio >= 0.99) level = '簡單（純邏輯可解）';
      else if (solved.backtracks <= 5) level = '中等';
      else if (solved.backtracks <= 50) level = '困難';
      else level = '專家';
      return { level: level, givens: 81 - empties,
               logicFilled: prop.filled, empties: empties,
               backtracks: solved.backtracks, nodes: solved.nodes };
    }
  };

  // ----------------------------------------------------------
  // 求解器示範四：迷宮生成與尋路（BFS / DFS / Dijkstra /
  // A* / 貪婪最佳優先 / IDA*）比較
  // 格網：0 通路、1 牆；座標 {r,c} 或 index。
  // ----------------------------------------------------------
  var Maze = {
    name: '迷宮尋路',
    // 遞迴回溯（recursive backtracker）生成完美迷宮。
    generate: function (rows, cols, seed) {
      rows = rows || 15; cols = cols || 21;
      if (rows % 2 === 0) rows++;
      if (cols % 2 === 0) cols++;
      var rng = rngFrom(seed === undefined ? 41 : seed);
      var grid = [];
      for (var r = 0; r < rows; r++) grid.push(new Array(cols).fill(1));
      var stack = [{ r: 1, c: 1 }];
      grid[1][1] = 0;
      var dirs = [[-2, 0], [2, 0], [0, -2], [0, 2]];
      while (stack.length) {
        var cur = stack[stack.length - 1];
        var options = [];
        for (var d = 0; d < 4; d++) {
          var nr = cur.r + dirs[d][0], nc = cur.c + dirs[d][1];
          if (nr > 0 && nr < rows - 1 && nc > 0 && nc < cols - 1 &&
              grid[nr][nc] === 1) {
            options.push({ r: nr, c: nc,
                           wallR: cur.r + dirs[d][0] / 2,
                           wallC: cur.c + dirs[d][1] / 2 });
          }
        }
        if (!options.length) { stack.pop(); continue; }
        var next = choice(rng, options);
        grid[next.wallR][next.wallC] = 0;
        grid[next.r][next.c] = 0;
        stack.push({ r: next.r, c: next.c });
      }
      return {
        grid: grid, rows: rows, cols: cols,
        start: { r: 1, c: 1 }, goal: { r: rows - 2, c: cols - 2 }
      };
    },
    // Prim 演算法生成（分支較多、死路較短）。
    generatePrim: function (rows, cols, seed) {
      rows = rows || 15; cols = cols || 21;
      if (rows % 2 === 0) rows++;
      if (cols % 2 === 0) cols++;
      var rng = rngFrom(seed === undefined ? 43 : seed);
      var grid = [];
      for (var r = 0; r < rows; r++) grid.push(new Array(cols).fill(1));
      grid[1][1] = 0;
      var walls = [{ r: 1, c: 2 }, { r: 2, c: 1 }];
      var dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
      while (walls.length) {
        var wi = randInt(rng, walls.length);
        var wall = walls.splice(wi, 1)[0];
        if (wall.r <= 0 || wall.r >= rows - 1 ||
            wall.c <= 0 || wall.c >= cols - 1) continue;
        if (grid[wall.r][wall.c] === 0) continue;
        var openNeighbors = dirs.filter(function (d) {
          return grid[wall.r + d[0]][wall.c + d[1]] === 0;
        }).length;
        if (openNeighbors !== 1) continue;
        grid[wall.r][wall.c] = 0;
        for (var d = 0; d < 4; d++) {
          var nr = wall.r + dirs[d][0], nc = wall.c + dirs[d][1];
          if (grid[nr][nc] === 1) walls.push({ r: nr, c: nc });
        }
      }
      return {
        grid: grid, rows: rows, cols: cols,
        start: { r: 1, c: 1 }, goal: { r: rows - 2, c: cols - 2 }
      };
    },
    // 隨機障礙格網（非完美迷宮，可能無路；weights 供 Dijkstra）。
    randomGrid: function (rows, cols, wallRatio, seed) {
      var rng = rngFrom(seed === undefined ? 47 : seed);
      var grid = [], weights = [];
      for (var r = 0; r < rows; r++) {
        var row = [], wrow = [];
        for (var c = 0; c < cols; c++) {
          row.push(rng() < (wallRatio || 0.25) ? 1 : 0);
          wrow.push(1 + randInt(rng, 9));
        }
        grid.push(row); weights.push(wrow);
      }
      grid[0][0] = 0;
      grid[rows - 1][cols - 1] = 0;
      return {
        grid: grid, weights: weights, rows: rows, cols: cols,
        start: { r: 0, c: 0 }, goal: { r: rows - 1, c: cols - 1 }
      };
    },
    neighbors: function (maze, pos, diagonal) {
      var dirs = diagonal
        ? [[-1, 0], [1, 0], [0, -1], [0, 1],
           [-1, -1], [-1, 1], [1, -1], [1, 1]]
        : [[-1, 0], [1, 0], [0, -1], [0, 1]];
      var out = [];
      for (var d = 0; d < dirs.length; d++) {
        var r = pos.r + dirs[d][0], c = pos.c + dirs[d][1];
        if (r < 0 || r >= maze.rows || c < 0 || c >= maze.cols) continue;
        if (maze.grid[r][c] === 1) continue;
        // 斜走不可切牆角。
        if (dirs[d][0] !== 0 && dirs[d][1] !== 0 &&
            (maze.grid[pos.r + dirs[d][0]][pos.c] === 1 ||
             maze.grid[pos.r][pos.c + dirs[d][1]] === 1)) continue;
        out.push({ r: r, c: c });
      }
      return out;
    },
    manhattan: function (a, b) {
      return Math.abs(a.r - b.r) + Math.abs(a.c - b.c);
    },
    euclidean: function (a, b) {
      var dr = a.r - b.r, dc = a.c - b.c;
      return Math.sqrt(dr * dr + dc * dc);
    },
    key: function (pos, cols) { return pos.r * cols + pos.c; },
    reconstruct: function (cameFrom, goalKey, cols) {
      var path = [], key = goalKey;
      while (key !== null && key !== undefined) {
        path.unshift({ r: Math.floor(key / cols), c: key % cols });
        key = cameFrom.get(key);
      }
      return path;
    },
    // 通用圖搜尋引擎：mode 決定優先序。
    // bfs / dfs / dijkstra / astar / greedy
    search: function (maze, mode, opts) {
      opts = opts || {};
      var start = opts.start || maze.start;
      var goal = opts.goal || maze.goal;
      var heuristic = opts.heuristic || Maze.manhattan;
      var diagonal = !!opts.diagonal;
      var startKey = Maze.key(start, maze.cols);
      var goalKey = Maze.key(goal, maze.cols);
      var cameFrom = new Map();
      cameFrom.set(startKey, null);
      var gScore = new Map();
      gScore.set(startKey, 0);
      var visitedOrder = [];
      var expanded = 0;
      function priority(node) {
        if (mode === 'bfs') return node.g;
        if (mode === 'dfs') return -node.g;
        if (mode === 'dijkstra') return node.g;
        if (mode === 'greedy') return node.h;
        return node.g + node.h; // astar
      }
      var open = new Heap(function (a, b) {
        return priority(a) - priority(b) || a.h - b.h;
      });
      var h0 = heuristic(start, goal);
      open.push({ pos: start, g: 0, h: h0, counter: 0 });
      var counter = 1;
      var closed = new Set();
      while (!open.isEmpty()) {
        var current = open.pop();
        var curKey = Maze.key(current.pos, maze.cols);
        if (closed.has(curKey) && mode !== 'dfs') continue;
        if (current.g > (gScore.get(curKey) === undefined
            ? Infinity : gScore.get(curKey)) && mode !== 'dfs') continue;
        closed.add(curKey);
        expanded++;
        visitedOrder.push(current.pos);
        if (curKey === goalKey) {
          var path = Maze.reconstruct(cameFrom, goalKey, maze.cols);
          return {
            found: true, algorithm: mode, path: path,
            length: path.length - 1, cost: current.g,
            expanded: expanded, visited: visitedOrder
          };
        }
        var neighbors = Maze.neighbors(maze, current.pos, diagonal);
        if (mode === 'dfs') neighbors.reverse();
        for (var i = 0; i < neighbors.length; i++) {
          var nb = neighbors[i];
          var nKey = Maze.key(nb, maze.cols);
          var stepCost = maze.weights ? maze.weights[nb.r][nb.c] : 1;
          if (diagonal && nb.r !== current.pos.r &&
              nb.c !== current.pos.c) stepCost *= Math.SQRT2;
          var ng = current.g + stepCost;
          if (gScore.has(nKey) && gScore.get(nKey) <= ng) continue;
          gScore.set(nKey, ng);
          cameFrom.set(nKey, curKey);
          open.push({ pos: nb, g: ng, h: heuristic(nb, goal),
                      counter: counter++ });
        }
      }
      return { found: false, algorithm: mode, path: [], length: -1,
               cost: Infinity, expanded: expanded, visited: visitedOrder };
    },
    bfs: function (maze, opts) { return Maze.search(maze, 'bfs', opts); },
    dfs: function (maze, opts) { return Maze.search(maze, 'dfs', opts); },
    dijkstra: function (maze, opts) {
      return Maze.search(maze, 'dijkstra', opts);
    },
    astar: function (maze, opts) { return Maze.search(maze, 'astar', opts); },
    greedy: function (maze, opts) { return Maze.search(maze, 'greedy', opts); },
    // IDA* 迷宮版（記憶體省、節點可能較多）。
    idaStar: function (maze, opts) {
      opts = opts || {};
      var start = opts.start || maze.start;
      var goal = opts.goal || maze.goal;
      var heuristic = opts.heuristic || Maze.manhattan;
      var bound = heuristic(start, goal);
      var path = [start];
      var inPath = new Set([Maze.key(start, maze.cols)]);
      var expanded = 0;
      var maxNodes = opts.maxNodes || 200000;
      function dfs(pos, g) {
        expanded++;
        if (expanded > maxNodes) return -2;
        var f = g + heuristic(pos, goal);
        if (f > bound) return f;
        if (pos.r === goal.r && pos.c === goal.c) return -1;
        var minNext = Infinity;
        var neighbors = Maze.neighbors(maze, pos, opts.diagonal)
          .sort(function (a, b) {
            return heuristic(a, goal) - heuristic(b, goal);
          });
        for (var i = 0; i < neighbors.length; i++) {
          var nb = neighbors[i];
          var k = Maze.key(nb, maze.cols);
          if (inPath.has(k)) continue;
          path.push(nb); inPath.add(k);
          var t = dfs(nb, g + 1);
          if (t === -1 || t === -2) return t;
          if (t < minNext) minNext = t;
          path.pop(); inPath.delete(k);
        }
        return minNext;
      }
      for (;;) {
        var t = dfs(start, 0);
        if (t === -1) {
          return { found: true, algorithm: 'ida*', path: path.slice(),
                   length: path.length - 1, cost: path.length - 1,
                   expanded: expanded };
        }
        if (t === -2 || t === Infinity) {
          return { found: false, algorithm: 'ida*', path: [],
                   length: -1, expanded: expanded };
        }
        bound = t;
      }
    },
    // 一次跑完所有演算法並比較（教學圖表用）。
    compare: function (maze, opts) {
      var modes = ['bfs', 'dfs', 'dijkstra', 'astar', 'greedy'];
      var results = modes.map(function (mode) {
        var r = Maze.search(maze, mode, opts);
        return { algorithm: mode, found: r.found, length: r.length,
                 cost: Math.round(r.cost * 100) / 100,
                 expanded: r.expanded };
      });
      var ida = Maze.idaStar(maze, opts);
      results.push({ algorithm: 'ida*', found: ida.found,
                     length: ida.length, cost: ida.cost,
                     expanded: ida.expanded });
      return results;
    },
    // 死路與分支統計（迷宮難度參考）。
    stats: function (maze) {
      var open = 0, deadEnds = 0, junctions = 0;
      for (var r = 0; r < maze.rows; r++) {
        for (var c = 0; c < maze.cols; c++) {
          if (maze.grid[r][c] === 1) continue;
          open++;
          var deg = Maze.neighbors(maze, { r: r, c: c }).length;
          if (deg === 1) deadEnds++;
          if (deg >= 3) junctions++;
        }
      }
      return { openCells: open, deadEnds: deadEnds, junctions: junctions };
    },
    toString: function (maze, path) {
      var pathSet = new Set((path || []).map(function (p) {
        return p.r * maze.cols + p.c;
      }));
      var rows = [];
      for (var r = 0; r < maze.rows; r++) {
        var cells = [];
        for (var c = 0; c < maze.cols; c++) {
          if (r === maze.start.r && c === maze.start.c) cells.push('S');
          else if (r === maze.goal.r && c === maze.goal.c) cells.push('G');
          else if (maze.grid[r][c] === 1) cells.push('#');
          else if (pathSet.has(r * maze.cols + c)) cells.push('*');
          else cells.push(' ');
        }
        rows.push(cells.join(''));
      }
      return rows.join('\n');
    }
  };

  // ----------------------------------------------------------
  // 自我對弈 / 錦標賽 / Elo 評級
  // agent 簽名：fn(state, ctx) -> move
  // ctx: {game, player, ply, rng}
  // ----------------------------------------------------------
  var Elo = {
    expected: function (ratingA, ratingB) {
      return 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
    },
    // scoreA: 1 勝 / 0.5 和 / 0 負；回傳 [newA, newB]。
    update: function (ratingA, ratingB, scoreA, k) {
      k = k === undefined ? 32 : k;
      var expectedA = Elo.expected(ratingA, ratingB);
      var delta = k * (scoreA - expectedA);
      return [ratingA + delta, ratingB - delta];
    },
    // 由勝率估計評級差。
    ratingDiffFromWinRate: function (winRate) {
      var p = clamp(winRate, 0.001, 0.999);
      return -400 * Math.log10(1 / p - 1);
    },
    // 依對手評級與得分率估計表現評級（performance rating）。
    performanceRating: function (opponentRatings, scoreRate) {
      if (!opponentRatings.length) return 1500;
      var avg = opponentRatings.reduce(function (a, b) { return a + b; }, 0) /
                opponentRatings.length;
      return avg + Elo.ratingDiffFromWinRate(scoreRate);
    }
  };

  var Tournament = {
    // 單局對弈：agentFirst 執 1、agentSecond 執 -1。
    playGame: function (game, agentFirst, agentSecond, opts) {
      opts = opts || {};
      var state = opts.initialState ||
        (game.newGame ? game.newGame(opts.gameOpts) : null);
      if (!state) throw new Error('Tournament：需要 initialState 或 game.newGame');
      var maxPlies = opts.maxPlies || 1000;
      var rng = rngFrom(opts.seed === undefined ? 53 : opts.seed);
      var history = [];
      var ply = 0;
      while (!game.isTerminal(state) && ply < maxPlies) {
        var player = game.currentPlayer(state);
        var agent = player > 0 ? agentFirst : agentSecond;
        var move = agent(state, { game: game, player: player, ply: ply, rng: rng });
        if (move === null || move === undefined) break;
        // agent 可能回傳 {move: ...} 形式的搜尋結果，自動拆包。
        if (typeof move === 'object' && 'move' in move &&
            !('from' in move) && !('path' in move) &&
            !Array.isArray(move)) {
          move = move.move;
          if (move === null || move === undefined) break;
        }
        history.push({ ply: ply, player: player, move: move });
        state = game.apply(state, move);
        ply++;
      }
      var result = game.isTerminal(state) ? game.result(state) : 0;
      return {
        result: result, winner: result, plies: ply,
        history: history, finalState: state,
        reason: game.isTerminal(state) ? '正常終局' : '達到步數上限判和'
      };
    },
    // 多局對抗：自動輪換先後手，統計勝和負與 Elo 變化。
    playMatch: function (game, agentA, agentB, opts) {
      opts = opts || {};
      var games = opts.games || 10;
      var ratingA = opts.ratingA || 1500;
      var ratingB = opts.ratingB || 1500;
      var stats = {
        games: games, aWins: 0, bWins: 0, draws: 0,
        aFirstWins: 0, aSecondWins: 0, totalPlies: 0, details: []
      };
      for (var i = 0; i < games; i++) {
        var aFirst = i % 2 === 0;
        var outcome = Tournament.playGame(
          game,
          aFirst ? agentA : agentB,
          aFirst ? agentB : agentA,
          { maxPlies: opts.maxPlies, gameOpts: opts.gameOpts,
            seed: (opts.seed || 59) + i * 7919,
            initialState: opts.initialState }
        );
        stats.totalPlies += outcome.plies;
        var scoreA;
        if (outcome.result === 0) { stats.draws++; scoreA = 0.5; }
        else if ((outcome.result > 0) === aFirst) {
          stats.aWins++; scoreA = 1;
          if (aFirst) stats.aFirstWins++; else stats.aSecondWins++;
        } else { stats.bWins++; scoreA = 0; }
        var updated = Elo.update(ratingA, ratingB, scoreA, opts.k);
        ratingA = updated[0]; ratingB = updated[1];
        stats.details.push({
          game: i + 1, aFirst: aFirst, result: outcome.result,
          plies: outcome.plies
        });
        if (opts.onGame) opts.onGame(stats.details[i], stats);
      }
      stats.scoreRateA = games
        ? (stats.aWins + stats.draws * 0.5) / games : 0;
      stats.ratingA = Math.round(ratingA);
      stats.ratingB = Math.round(ratingB);
      stats.avgPlies = games ? stats.totalPlies / games : 0;
      return stats;
    },
    // 循環賽：agents = [{name, agent, rating?}]，回傳排行榜。
    roundRobin: function (game, agents, opts) {
      opts = opts || {};
      var table = agents.map(function (a) {
        return { name: a.name, rating: a.rating || 1500,
                 wins: 0, draws: 0, losses: 0, points: 0, games: 0 };
      });
      var matches = [];
      for (var i = 0; i < agents.length; i++) {
        for (var j = i + 1; j < agents.length; j++) {
          var result = Tournament.playMatch(
            game, agents[i].agent, agents[j].agent, {
              games: opts.gamesPerPair || 4,
              maxPlies: opts.maxPlies, gameOpts: opts.gameOpts,
              seed: (opts.seed || 61) + i * 1000 + j,
              ratingA: table[i].rating, ratingB: table[j].rating
            });
          table[i].wins += result.aWins;
          table[i].losses += result.bWins;
          table[i].draws += result.draws;
          table[j].wins += result.bWins;
          table[j].losses += result.aWins;
          table[j].draws += result.draws;
          table[i].points += result.aWins + result.draws * 0.5;
          table[j].points += result.bWins + result.draws * 0.5;
          table[i].games += result.games;
          table[j].games += result.games;
          table[i].rating = result.ratingA;
          table[j].rating = result.ratingB;
          matches.push({ a: agents[i].name, b: agents[j].name,
                         aWins: result.aWins, bWins: result.bWins,
                         draws: result.draws });
        }
      }
      table.sort(function (a, b) {
        return b.points - a.points || b.rating - a.rating;
      });
      return { standings: table, matches: matches };
    },
    // 自我對弈產生訓練資料（局面 + 最終結果），供 RL/評估示範。
    selfPlay: function (game, agent, opts) {
      opts = opts || {};
      var games = opts.games || 10;
      var samples = [];
      var outcomes = { first: 0, second: 0, draws: 0 };
      for (var i = 0; i < games; i++) {
        var outcome = Tournament.playGame(game, agent, agent, {
          maxPlies: opts.maxPlies, gameOpts: opts.gameOpts,
          seed: (opts.seed || 67) + i * 104729
        });
        if (outcome.result > 0) outcomes.first++;
        else if (outcome.result < 0) outcomes.second++;
        else outcomes.draws++;
        // 重播歷史，把每個局面標上「下棋者最終勝負」。
        var state = opts.initialState ||
          (game.newGame ? game.newGame(opts.gameOpts) : null);
        if (state) {
          for (var h = 0; h < outcome.history.length; h++) {
            var entry = outcome.history[h];
            samples.push({
              state: state, player: entry.player, move: entry.move,
              value: outcome.result === 0 ? 0
                   : (outcome.result === entry.player ? 1 : -1),
              gameIndex: i, ply: entry.ply
            });
            state = game.apply(state, entry.move);
          }
        }
      }
      return { samples: samples, outcomes: outcomes, games: games };
    }
  };

  // ----------------------------------------------------------
  // 難度分級：等級 1（新手）~ 5（大師）
  // 對應搜尋深度、雜訊（下次佳手機率）、思考時間。
  // ----------------------------------------------------------
  var Difficulty = {
    LEVELS: [
      null,
      { level: 1, name: '新手', depth: 1, noise: 0.55, timeMs: 50,
        iterations: 60, description: '常常下錯，適合初學者練習' },
      { level: 2, name: '簡單', depth: 2, noise: 0.3, timeMs: 150,
        iterations: 200, description: '會擋明顯威脅，偶爾失誤' },
      { level: 3, name: '普通', depth: 4, noise: 0.12, timeMs: 400,
        iterations: 800, description: '有基本戰術，少有大失誤' },
      { level: 4, name: '困難', depth: 6, noise: 0.03, timeMs: 1000,
        iterations: 2500, description: '深算多步，幾乎不失誤' },
      { level: 5, name: '大師', depth: 8, noise: 0, timeMs: 2500,
        iterations: 6000, description: '全搜尋 + 開局書/終盤求解' }
    ],
    get: function (level) {
      return Difficulty.LEVELS[clamp(Math.round(level) || 3, 1, 5)];
    },
    // 依遊戲調整深度（分支大的遊戲深度要降）。
    paramsFor: function (gameName, level) {
      var base = Difficulty.get(level);
      var depthScale = {
        tictactoe: 9, connect4: 1, othello: 1, gomoku: 0.5,
        chess: 0.5, checkers: 1.2
      };
      var scale = depthScale[gameName] === undefined
        ? 1 : depthScale[gameName];
      var depth = gameName === 'tictactoe'
        ? 9 : Math.max(1, Math.round(base.depth * scale));
      return {
        level: base.level, name: base.name, depth: depth,
        noise: base.noise, timeMs: base.timeMs,
        iterations: base.iterations, description: base.description
      };
    },
    // 從已評分著法中依難度挑手（softmax 溫度抽樣）。
    pickWithNoise: function (scored, level, seed) {
      if (!scored.length) return null;
      var params = Difficulty.get(level);
      var rng = rngFrom(seed === undefined ? 71 : seed);
      var sorted = scored.slice().sort(function (a, b) {
        return b.score - a.score;
      });
      if (params.noise === 0 || rng() > params.noise) return sorted[0];
      // 溫度隨難度降低：新手幾乎均勻、困難只挑接近最佳者。
      var temperature = [0, 400, 200, 90, 35, 1][params.level];
      var best = sorted[0].score;
      var weights = sorted.map(function (s) {
        return Math.exp(-(best - s.score) / temperature);
      });
      var total = weights.reduce(function (a, b) { return a + b; }, 0);
      var roll = rng() * total;
      for (var i = 0; i < sorted.length; i++) {
        roll -= weights[i];
        if (roll <= 0) return sorted[i];
      }
      return sorted[sorted.length - 1];
    },
    // 建立指定遊戲 + 難度的 agent。
    agentFor: function (gameName, level, seed) {
      var params = Difficulty.paramsFor(gameName, level);
      var rng = rngFrom(seed === undefined ? 73 : seed);
      var counter = 0;
      function nextSeed() { return Math.floor(rng() * 1e9) + (counter++); }
      var makers = {
        tictactoe: function (state) {
          return TicTacToe.bestMove(state, {
            noise: params.noise, seed: nextSeed()
          }).move;
        },
        connect4: function (state) {
          return Connect4.bestMove(state, {
            depth: Math.max(2, params.depth + 1), noise: params.noise,
            seed: nextSeed(), timeMs: params.timeMs
          }).move;
        },
        othello: function (state) {
          return Othello.bestMove(state, {
            depth: params.depth, noise: params.noise,
            seed: nextSeed(), timeMs: params.timeMs,
            endgameAt: params.level >= 4 ? 12 : 8
          }).move;
        },
        gomoku: function (state) {
          return Gomoku.bestMove(state, {
            depth: Math.max(1, params.depth), noise: params.noise,
            seed: nextSeed(), timeMs: params.timeMs,
            candidateLimit: params.level >= 4 ? 14 : 10
          }).move;
        },
        chess: function (state) {
          return Chess.bestMove(state, {
            depth: Math.max(1, params.depth), noise: params.noise,
            seed: nextSeed(), timeMs: params.timeMs
          }).move;
        },
        checkers: function (state) {
          return Checkers.bestMove(state, {
            depth: Math.min(8, params.depth), noise: params.noise,
            seed: nextSeed(), timeMs: params.timeMs
          }).move;
        }
      };
      var maker = makers[gameName];
      if (!maker) throw new Error('Difficulty：未知遊戲 ' + gameName);
      maker.difficulty = params;
      maker.gameName = gameName;
      return maker;
    }
  };

  // ----------------------------------------------------------
  // 通用分析輔助：著法評級、失誤偵測
  // ----------------------------------------------------------
  var Analysis = {
    // 評估所有合法著法並排序（通用 adapter + evaluate）。
    rankMoves: function (game, state, opts) {
      opts = opts || {};
      var depth = opts.depth || 3;
      var result = negamax(game, state, {
        depth: depth,
        keyOf: opts.keyOf || game.keyOf,
        orderMoves: opts.orderMoves || game.orderMoves,
        evaluate: opts.evaluate,
        timeMs: opts.timeMs
      });
      return result.scored || [];
    },
    // 依分數差給著法評級（最佳/好棋/疑問/失誤/大失誤）。
    gradeMove: function (bestScore, playedScore) {
      var loss = bestScore - playedScore;
      if (loss <= 10) return { grade: '最佳', symbol: '!', loss: loss };
      if (loss <= 50) return { grade: '好棋', symbol: '', loss: loss };
      if (loss <= 120) return { grade: '疑問手', symbol: '?!', loss: loss };
      if (loss <= 300) return { grade: '失誤', symbol: '?', loss: loss };
      return { grade: '大失誤', symbol: '??', loss: loss };
    },
    // 勝率換算（logistic，厘兵分數 -> 0..1）。
    winProbability: function (score) {
      if (score > MATE - 1000) return 1;
      if (score < -MATE + 1000) return 0;
      return 1 / (1 + Math.exp(-score / 300));
    },
    scoreText: function (score) {
      if (Math.abs(score) > MATE - 1000) {
        var mateIn = Math.ceil((MATE - Math.abs(score)) / 2);
        return (score > 0 ? '殺棋 ' : '被殺 ') + mateIn + ' 步';
      }
      var pawns = score / 100;
      return (pawns >= 0 ? '+' : '') + pawns.toFixed(2);
    }
  };

  // ----------------------------------------------------------
  // 匯出
  // ----------------------------------------------------------
  KOS.ai.Games = {
    Search: Search,
    TicTacToe: TicTacToe,
    Connect4: Connect4,
    Othello: Othello,
    Gomoku: Gomoku,
    Chess: Chess,
    Checkers: Checkers,
    Solvers: {
      EightPuzzle: EightPuzzle,
      NQueens: NQueens,
      Sudoku: Sudoku,
      Maze: Maze
    },
    EightPuzzle: EightPuzzle,
    NQueens: NQueens,
    Sudoku: Sudoku,
    Maze: Maze,
    Tournament: Tournament,
    Elo: Elo,
    Difficulty: Difficulty,
    Analysis: Analysis,
    Heap: Heap,
    makeRng: makeRng,
    rngFrom: rngFrom,
    games: {
      tictactoe: TicTacToe, connect4: Connect4, othello: Othello,
      gomoku: Gomoku, chess: Chess, checkers: Checkers
    },
    gameNames: {
      tictactoe: '井字棋', connect4: '四子棋', othello: '黑白棋',
      gomoku: '五子棋', chess: '西洋棋', checkers: '西洋跳棋'
    }
  };
})();
