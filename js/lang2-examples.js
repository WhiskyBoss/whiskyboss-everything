// WhiskyBoss Everything — WhiskyBoss Lang 範例程式庫（lang2-examples）
// 60 個可直接執行的範例程式：演算法 / 資料結構 / 數學 / 字串 / 遊戲 / 系統 / 函數式。
// 每支程式皆為自包含、確定性輸出（不用 random/clock，隨機需求以種子 LCG 代替），
// 可用 KOS.lang.run(source) 執行，或經 examplesLib.runExample(id) / installToVFS() 使用。
// Headless-safe：不碰 DOM，KOS.lang / KOS.fs 皆以 guard 存取。
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';

  KOS.lang2 = KOS.lang2 || {};

  // 範例物件格式：{id, title, category, difficulty, description, source}
  // difficulty：入門 / 進階 / 挑戰。source 為完整 WhiskyBoss Lang 程式碼字串。
  var EXAMPLES = [

    // ============================================================
    // 演算法
    // ============================================================
    {
      id: 'bubble-sort',
      title: '氣泡排序',
      category: '演算法',
      difficulty: '入門',
      description: '相鄰元素兩兩比較交換，含提早結束最佳化與比較次數統計。',
      source: `// 氣泡排序：大元素像氣泡一樣浮到尾端
fn bubbleSort(input) {
  let xs = slice(input);          // 複製一份，不改原陣列
  let n = len(xs);
  let comparisons = 0;
  let swaps = 0;
  for (let i = 0; i < n; i += 1) {
    let swapped = false;
    for (let j = 0; j + 1 < n - i; j += 1) {
      comparisons += 1;
      if (xs[j] > xs[j + 1]) {
        let tmp = xs[j];
        xs[j] = xs[j + 1];
        xs[j + 1] = tmp;
        swaps += 1;
        swapped = true;
      }
    }
    print("第 " + str(i + 1) + " 輪：" + str(xs));
    if (!swapped) { break; }      // 已排序，提早結束
  }
  print("比較 " + str(comparisons) + " 次，交換 " + str(swaps) + " 次");
  return xs;
}
let data = [64, 34, 25, 12, 22, 11, 90];
print("原始：" + str(data));
print("結果：" + str(bubbleSort(data)));
print("已排序輸入只需一輪：");
print(str(bubbleSort([1, 2, 3, 4])));`
    },
    {
      id: 'insertion-sort',
      title: '插入排序',
      category: '演算法',
      difficulty: '入門',
      description: '像整理撲克牌一樣把每個元素插入已排序區，適合近乎排序的資料。',
      source: `// 插入排序：左半邊永遠已排序，逐一插入新元素
fn insertionSort(input) {
  let xs = slice(input);
  for (let i = 1; i < len(xs); i += 1) {
    let key = xs[i];
    let j = i - 1;
    // 把比 key 大的元素往右挪一格
    while (j >= 0 && xs[j] > key) {
      xs[j + 1] = xs[j];
      j -= 1;
    }
    xs[j + 1] = key;
    print("插入 " + str(key) + " 後：" + str(xs));
  }
  return xs;
}
print(str(insertionSort([5, 2, 4, 6, 1, 3])));
print("--- 字串也可以 ---");
fn insertionSortStr(input) {
  let xs = slice(input);
  for (let i = 1; i < len(xs); i += 1) {
    let key = xs[i];
    let j = i - 1;
    while (j >= 0 && xs[j] > key) {
      xs[j + 1] = xs[j];
      j -= 1;
    }
    xs[j + 1] = key;
  }
  return xs;
}
print(str(insertionSortStr(["banana", "apple", "cherry", "date"])));`
    },
    {
      id: 'merge-sort',
      title: '合併排序',
      category: '演算法',
      difficulty: '進階',
      description: '分而治之：切半、遞迴排序、再線性合併，穩定 O(n log n)。',
      source: `// 合併排序：分割 -> 遞迴 -> 合併
fn merge(left, right) {
  let out = [];
  let i = 0;
  let j = 0;
  while (i < len(left) && j < len(right)) {
    if (left[i] <= right[j]) {    // <= 保證穩定性
      push(out, left[i]);
      i += 1;
    } else {
      push(out, right[j]);
      j += 1;
    }
  }
  while (i < len(left)) { push(out, left[i]); i += 1; }
  while (j < len(right)) { push(out, right[j]); j += 1; }
  return out;
}
fn mergeSort(xs) {
  if (len(xs) <= 1) { return slice(xs); }
  let mid = floor(len(xs) / 2);
  let left = mergeSort(slice(xs, 0, mid));
  let right = mergeSort(slice(xs, mid));
  let merged = merge(left, right);
  print("合併 " + str(left) + " + " + str(right) + " = " + str(merged));
  return merged;
}
let data = [38, 27, 43, 3, 9, 82, 10];
print("原始：" + str(data));
print("結果：" + str(mergeSort(data)));`
    },
    {
      id: 'quick-sort',
      title: '快速排序',
      category: '演算法',
      difficulty: '進階',
      description: '原地分割（Lomuto partition）版本，展示 pivot 歸位過程。',
      source: `// 快速排序（原地版）：選 pivot，把小的丟左邊、大的丟右邊
fn partition(xs, lo, hi) {
  let pivot = xs[hi];
  let i = lo;                     // 小於 pivot 區的尾端
  for (let j = lo; j < hi; j += 1) {
    if (xs[j] < pivot) {
      let tmp = xs[i];
      xs[i] = xs[j];
      xs[j] = tmp;
      i += 1;
    }
  }
  let tmp = xs[i];
  xs[i] = xs[hi];
  xs[hi] = tmp;
  print("pivot=" + str(pivot) + " 歸位到索引 " + str(i) + "：" + str(xs));
  return i;
}
fn quickSort(xs, lo, hi) {
  if (lo >= hi) { return; }
  let p = partition(xs, lo, hi);
  quickSort(xs, lo, p - 1);
  quickSort(xs, p + 1, hi);
}
let data = [10, 7, 8, 9, 1, 5];
print("原始：" + str(data));
quickSort(data, 0, len(data) - 1);
print("結果：" + str(data));
let big = [42, 7, 19, 73, 3, 56, 28, 15, 91, 2];
quickSort(big, 0, len(big) - 1);
print("十個數：" + str(big));`
    },
    {
      id: 'heap-sort',
      title: '堆積排序',
      category: '演算法',
      difficulty: '進階',
      description: '先建最大堆，再逐一把堆頂（最大值）換到尾端。',
      source: `// 堆積排序：陣列即二元樹，父節點 i 的子節點是 2i+1 與 2i+2
fn siftDown(xs, start, end) {
  let root = start;
  while (true) {
    let child = 2 * root + 1;
    if (child > end) { break; }
    // 選較大的子節點
    if (child + 1 <= end && xs[child] < xs[child + 1]) {
      child += 1;
    }
    if (xs[root] >= xs[child]) { break; }
    let tmp = xs[root];
    xs[root] = xs[child];
    xs[child] = tmp;
    root = child;
  }
}
fn heapSort(input) {
  let xs = slice(input);
  let n = len(xs);
  // 建堆：從最後一個父節點往前下沉
  for (let i = floor(n / 2) - 1; i >= 0; i -= 1) {
    siftDown(xs, i, n - 1);
  }
  print("建堆完成：" + str(xs));
  for (let end = n - 1; end > 0; end -= 1) {
    let tmp = xs[0];
    xs[0] = xs[end];
    xs[end] = tmp;
    siftDown(xs, 0, end - 1);
    print("取出最大值後：" + str(xs));
  }
  return xs;
}
print("結果：" + str(heapSort([4, 10, 3, 5, 1, 8, 7])));`
    },
    {
      id: 'binary-search',
      title: '二元搜尋',
      category: '演算法',
      difficulty: '入門',
      description: '在已排序陣列中每次砍半搜尋，並計算插入點（lower bound）。',
      source: `// 二元搜尋：每次排除一半，O(log n)
fn binarySearch(xs, target) {
  let lo = 0;
  let hi = len(xs) - 1;
  let steps = 0;
  while (lo <= hi) {
    steps += 1;
    let mid = floor((lo + hi) / 2);
    print("  檢查 xs[" + str(mid) + "] = " + str(xs[mid]));
    if (xs[mid] == target) {
      print("  找到！共 " + str(steps) + " 步");
      return mid;
    } else if (xs[mid] < target) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  print("  找不到，共 " + str(steps) + " 步");
  return -1;
}
// lowerBound：第一個 >= target 的位置（插入點）
fn lowerBound(xs, target) {
  let lo = 0;
  let hi = len(xs);
  while (lo < hi) {
    let mid = floor((lo + hi) / 2);
    if (xs[mid] < target) { lo = mid + 1; }
    else { hi = mid; }
  }
  return lo;
}
let xs = [2, 5, 8, 12, 16, 23, 38, 56, 72, 91];
print("陣列：" + str(xs));
print("搜尋 23 -> 索引 " + str(binarySearch(xs, 23)));
print("搜尋 50 -> 索引 " + str(binarySearch(xs, 50)));
print("50 的插入點：" + str(lowerBound(xs, 50)));
print("2 的插入點：" + str(lowerBound(xs, 2)));
print("100 的插入點：" + str(lowerBound(xs, 100)));`
    },
    {
      id: 'dijkstra',
      title: 'Dijkstra 最短路徑',
      category: '演算法',
      difficulty: '挑戰',
      description: '加權圖單源最短路徑，含路徑回溯重建。',
      source: `// Dijkstra：城市間道路網，求 A 到各城市的最短距離
// 鄰接表：graph[城市] = [[鄰居, 距離], ...]
let graph = {
  A: [["B", 4], ["C", 2]],
  B: [["A", 4], ["C", 1], ["D", 5]],
  C: [["A", 2], ["B", 1], ["D", 8], ["E", 10]],
  D: [["B", 5], ["C", 8], ["E", 2], ["F", 6]],
  E: [["C", 10], ["D", 2], ["F", 3]],
  F: [["D", 6], ["E", 3]]
};
fn dijkstra(graph, start) {
  let dist = {};
  let prev = {};
  let visited = {};
  for (let node of keys(graph)) { dist[node] = 999999; }
  dist[start] = 0;
  while (true) {
    // 選未拜訪中距離最小者（簡單版線性掃描）
    let u = nil;
    let best = 999999;
    for (let node of keys(graph)) {
      if (!has(visited, node) && dist[node] < best) {
        best = dist[node];
        u = node;
      }
    }
    if (u == nil) { break; }
    visited[u] = true;
    for (let edge of graph[u]) {
      let v = edge[0];
      let alt = dist[u] + edge[1];
      if (alt < dist[v]) {
        dist[v] = alt;
        prev[v] = u;
      }
    }
  }
  return {dist: dist, prev: prev};
}
fn showPath(prev, target) {
  let path = [target];
  let cur = target;
  while (has(prev, cur)) {
    cur = prev[cur];
    unshift(path, cur);
  }
  return join(path, " -> ");
}
let result = dijkstra(graph, "A");
for (let node of sort(keys(graph))) {
  print("A 到 " + node + "：距離 " + str(result.dist[node]) +
    "，路徑 " + showPath(result.prev, node));
}`
    },
    {
      id: 'bfs',
      title: '廣度優先搜尋 BFS',
      category: '演算法',
      difficulty: '進階',
      description: '用佇列逐層探索圖，找出無權圖最短跳數與走迷宮。',
      source: `// BFS：像水波紋一樣一層一層擴散
let graph = {
  A: ["B", "C"],
  B: ["A", "D", "E"],
  C: ["A", "F"],
  D: ["B"],
  E: ["B", "F"],
  F: ["C", "E", "G"],
  G: ["F"]
};
fn bfs(graph, start) {
  let dist = {};
  let queue = [start];
  dist[start] = 0;
  let order = [];
  while (len(queue) > 0) {
    let u = shift(queue);
    push(order, u);
    for (let v of graph[u]) {
      if (!has(dist, v)) {
        dist[v] = dist[u] + 1;
        push(queue, v);
      }
    }
  }
  return {order: order, dist: dist};
}
let r = bfs(graph, "A");
print("拜訪順序：" + str(r.order));
for (let node of sort(keys(graph))) {
  print("A 到 " + node + " 最少 " + str(r.dist[node]) + " 跳");
}
print("--- 迷宮最短路徑（# 是牆，S 起點，G 終點）---");
let maze = [
  "S....",
  ".##.#",
  ".#...",
  ".#.##",
  "...#G"
];
fn mazeBfs(maze) {
  let rows = len(maze);
  let cols = len(maze[0]);
  let dist = {};
  let queue = [[0, 0]];
  dist["0,0"] = 0;
  let dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  while (len(queue) > 0) {
    let cur = shift(queue);
    let x = cur[0];
    let y = cur[1];
    if (maze[y][x] == "G") { return dist[str(x) + "," + str(y)]; }
    for (let d of dirs) {
      let nx = x + d[0];
      let ny = y + d[1];
      let key = str(nx) + "," + str(ny);
      if (nx >= 0 && ny >= 0 && nx < cols && ny < rows &&
          maze[ny][nx] != "#" && !has(dist, key)) {
        dist[key] = dist[str(x) + "," + str(y)] + 1;
        push(queue, [nx, ny]);
      }
    }
  }
  return -1;
}
for (let row of maze) { print(row); }
print("最短步數：" + str(mazeBfs(maze)));`
    },
    {
      id: 'dfs',
      title: '深度優先搜尋 DFS',
      category: '演算法',
      difficulty: '進階',
      description: '遞迴深入到底再回溯，應用於連通分量與島嶼計數。',
      source: `// DFS：一條路走到底，走不通再回頭
let graph = {
  A: ["B", "C"],
  B: ["A", "D"],
  C: ["A", "D"],
  D: ["B", "C", "E"],
  E: ["D"],
  F: ["G"],
  G: ["F"]
};
fn dfs(graph, u, visited, order) {
  visited[u] = true;
  push(order, u);
  for (let v of graph[u]) {
    if (!has(visited, v)) {
      dfs(graph, v, visited, order);
    }
  }
}
// 數連通分量：每次從未拜訪節點出發就是一個新分量
let visited = {};
let components = 0;
for (let node of sort(keys(graph))) {
  if (!has(visited, node)) {
    components += 1;
    let order = [];
    dfs(graph, node, visited, order);
    print("分量 " + str(components) + "：" + str(order));
  }
}
print("共 " + str(components) + " 個連通分量");
print("--- 數島嶼（1 是陸地，上下左右相連算一座）---");
let grid = [
  "11000",
  "11000",
  "00100",
  "00011",
  "00011"
];
fn flood(grid, seen, x, y) {
  let key = str(x) + "," + str(y);
  if (x < 0 || y < 0 || y >= len(grid) || x >= len(grid[0])) { return; }
  if (grid[y][x] != "1" || has(seen, key)) { return; }
  seen[key] = true;
  flood(grid, seen, x + 1, y);
  flood(grid, seen, x - 1, y);
  flood(grid, seen, x, y + 1);
  flood(grid, seen, x, y - 1);
}
let seen = {};
let islands = 0;
for (let y = 0; y < len(grid); y += 1) {
  print(grid[y]);
  for (let x = 0; x < len(grid[0]); x += 1) {
    if (grid[y][x] == "1" && !has(seen, str(x) + "," + str(y))) {
      islands += 1;
      flood(grid, seen, x, y);
    }
  }
}
print("島嶼數量：" + str(islands));`
    },
    {
      id: 'knapsack',
      title: '0/1 背包問題（DP）',
      category: '演算法',
      difficulty: '挑戰',
      description: '動態規劃求容量限制下最大價值，並回溯選了哪些物品。',
      source: `// 0/1 背包：每件物品拿或不拿，總重不超過容量，價值最大化
let items = [
  {name: "筆電", weight: 3, value: 400},
  {name: "相機", weight: 2, value: 300},
  {name: "書", weight: 1, value: 100},
  {name: "外套", weight: 2, value: 150},
  {name: "水壺", weight: 1, value: 60},
  {name: "望遠鏡", weight: 4, value: 450}
];
let capacity = 7;
let n = len(items);
// dp[i][w] = 只考慮前 i 件、容量 w 時的最大價值
let dp = [];
for (let i = 0; i <= n; i += 1) {
  let row = [];
  for (let w = 0; w <= capacity; w += 1) { push(row, 0); }
  push(dp, row);
}
for (let i = 1; i <= n; i += 1) {
  let item = items[i - 1];
  for (let w = 0; w <= capacity; w += 1) {
    if (item.weight > w) {
      dp[i][w] = dp[i - 1][w];
    } else {
      let take = dp[i - 1][w - item.weight] + item.value;
      let skip = dp[i - 1][w];
      dp[i][w] = take > skip ? take : skip;
    }
  }
}
print("容量 " + str(capacity) + " 的最大價值：" + str(dp[n][capacity]));
// 回溯：從 dp[n][capacity] 往回看每件是否被選
let chosen = [];
let w = capacity;
for (let i = n; i >= 1; i -= 1) {
  if (dp[i][w] != dp[i - 1][w]) {
    unshift(chosen, items[i - 1].name);
    w -= items[i - 1].weight;
  }
}
print("選入背包：" + join(chosen, "、"));
print("DP 表（每列一件物品，每欄一種容量）：");
for (let i = 0; i <= n; i += 1) {
  print("  " + str(dp[i]));
}`
    },
    {
      id: 'lcs',
      title: '最長共同子序列 LCS',
      category: '演算法',
      difficulty: '挑戰',
      description: 'DP 求兩字串的最長共同子序列並重建該子序列。',
      source: `// LCS：不要求連續，順序相同即可（diff 工具的基礎）
fn lcs(a, b) {
  let m = len(a);
  let n = len(b);
  let dp = [];
  for (let i = 0; i <= m; i += 1) {
    let row = [];
    for (let j = 0; j <= n; j += 1) { push(row, 0); }
    push(dp, row);
  }
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      if (a[i - 1] == b[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1;
      } else {
        dp[i][j] = dp[i - 1][j] > dp[i][j - 1] ? dp[i - 1][j] : dp[i][j - 1];
      }
    }
  }
  // 回溯重建子序列
  let result = "";
  let i = m;
  let j = n;
  while (i > 0 && j > 0) {
    if (a[i - 1] == b[j - 1]) {
      result = a[i - 1] + result;
      i -= 1;
      j -= 1;
    } else if (dp[i - 1][j] >= dp[i][j - 1]) {
      i -= 1;
    } else {
      j -= 1;
    }
  }
  return {length: dp[m][n], sequence: result};
}
let pairs = [
  ["ABCBDAB", "BDCABA"],
  ["WHISKYBOSS", "WHISKYBOSS"],
  ["AGGTAB", "GXTXAYB"],
  ["程式語言", "程式設計"]
];
for (let p of pairs) {
  let r = lcs(p[0], p[1]);
  print(p[0] + " 與 " + p[1] + "：LCS 長度 " + str(r.length) +
    "，子序列「" + r.sequence + "」");
}`
    },
    {
      id: 'edit-distance',
      title: '編輯距離與操作重建',
      category: '演算法',
      difficulty: '挑戰',
      description: 'DP 求插入/刪除/取代的最小步數，並列出每一步操作。',
      source: `// 編輯距離：把 a 變成 b 最少要幾次插入、刪除或取代
fn editScript(a, b) {
  let m = len(a);
  let n = len(b);
  let dp = [];
  for (let i = 0; i <= m; i += 1) {
    let row = [];
    for (let j = 0; j <= n; j += 1) { push(row, 0); }
    push(dp, row);
  }
  for (let i = 0; i <= m; i += 1) { dp[i][0] = i; }
  for (let j = 0; j <= n; j += 1) { dp[0][j] = j; }
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      let cost = a[i - 1] == b[j - 1] ? 0 : 1;
      let del = dp[i - 1][j] + 1;
      let ins = dp[i][j - 1] + 1;
      let sub = dp[i - 1][j - 1] + cost;
      dp[i][j] = min(del, ins, sub);
    }
  }
  // 回溯操作序列
  let ops = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1] == b[j - 1]) {
      unshift(ops, "保留 " + a[i - 1]);
      i -= 1;
      j -= 1;
    } else if (j > 0 && dp[i][j] == dp[i][j - 1] + 1) {
      unshift(ops, "插入 " + b[j - 1]);
      j -= 1;
    } else if (i > 0 && dp[i][j] == dp[i - 1][j] + 1) {
      unshift(ops, "刪除 " + a[i - 1]);
      i -= 1;
    } else {
      unshift(ops, "把 " + a[i - 1] + " 改成 " + b[j - 1]);
      i -= 1;
      j -= 1;
    }
  }
  return {distance: dp[m][n], ops: ops};
}
let r = editScript("kitten", "sitting");
print("kitten -> sitting，距離 " + str(r.distance));
for (let op of r.ops) { print("  " + op); }
let r2 = editScript("WhiskyBoss", "WhiskyBossOS");
print("WhiskyBoss -> WhiskyBossOS，距離 " + str(r2.distance));
for (let op of r2.ops) { print("  " + op); }`
    },
    {
      id: 'sieve',
      title: '埃拉托斯特尼篩法',
      category: '演算法',
      difficulty: '入門',
      description: '篩出 200 以內所有質數，並統計質數間距。',
      source: `// 篩法：把每個質數的倍數全部劃掉，剩下的就是質數
fn sieve(limit) {
  let isPrime = [];
  for (let i = 0; i <= limit; i += 1) { push(isPrime, true); }
  isPrime[0] = false;
  if (limit >= 1) { isPrime[1] = false; }
  let p = 2;
  while (p * p <= limit) {
    if (isPrime[p]) {
      // 從 p*p 開始劃（更小的倍數已被更小的質數劃掉）
      for (let multiple = p * p; multiple <= limit; multiple += p) {
        isPrime[multiple] = false;
      }
    }
    p += 1;
  }
  let primes = [];
  for (let i = 2; i <= limit; i += 1) {
    if (isPrime[i]) { push(primes, i); }
  }
  return primes;
}
let primes = sieve(200);
print("200 以內共 " + str(len(primes)) + " 個質數：");
print(str(primes));
// 找最大的相鄰質數間距
let maxGap = 0;
let gapStart = 0;
for (let i = 1; i < len(primes); i += 1) {
  let gap = primes[i] - primes[i - 1];
  if (gap > maxGap) {
    maxGap = gap;
    gapStart = primes[i - 1];
  }
}
print("最大間距 " + str(maxGap) + "，出現在 " + str(gapStart) + " 之後");
// 孿生質數（相差 2）
let twins = 0;
for (let i = 1; i < len(primes); i += 1) {
  if (primes[i] - primes[i - 1] == 2) { twins += 1; }
}
print("孿生質數對：" + str(twins) + " 對");`
    },
    {
      id: 'gcd',
      title: '最大公因數與最小公倍數',
      category: '演算法',
      difficulty: '入門',
      description: '歐幾里得演算法（遞迴與迭代），及擴展歐幾里得求貝祖係數。',
      source: `// 歐幾里得演算法：gcd(a, b) = gcd(b, a mod b)
fn gcd(a, b) {
  while (b != 0) {
    let r = a % b;
    print("  gcd(" + str(a) + ", " + str(b) + ")，餘數 " + str(r));
    a = b;
    b = r;
  }
  return a;
}
fn lcm(a, b) {
  return a / gcdQuiet(a, b) * b;
}
fn gcdQuiet(a, b) {
  if (b == 0) { return a; }
  return gcdQuiet(b, a % b);
}
print("gcd(1071, 462) 計算過程：");
print("gcd = " + str(gcd(1071, 462)));
print("lcm(12, 18) = " + str(lcm(12, 18)));
print("lcm(7, 5) = " + str(lcm(7, 5)) + "（互質）");
// 擴展歐幾里得：找 x, y 使 a*x + b*y = gcd(a, b)
fn extGcd(a, b) {
  if (b == 0) { return {g: a, x: 1, y: 0}; }
  let r = extGcd(b, a % b);
  return {g: r.g, x: r.y, y: r.x - floor(a / b) * r.y};
}
let e = extGcd(240, 46);
print("240*" + str(e.x) + " + 46*" + str(e.y) + " = " +
  str(240 * e.x + 46 * e.y) + "（= gcd " + str(e.g) + "）");
// 多個數的 gcd
let nums = [48, 180, 72, 120];
let g = nums[0];
for (let i = 1; i < len(nums); i += 1) { g = gcdQuiet(g, nums[i]); }
print(str(nums) + " 的 gcd = " + str(g));`
    },
    {
      id: 'fast-power',
      title: '快速冪',
      category: '演算法',
      difficulty: '進階',
      description: '平方求冪把 O(n) 乘法降到 O(log n)，含模冪運算。',
      source: `// 快速冪：指數拆成二進位，邊平方邊乘
fn fastPow(base, exp) {
  let result = 1;
  let b = base;
  let e = exp;
  let steps = 0;
  while (e > 0) {
    if (e % 2 == 1) {
      result *= b;
      steps += 1;
    }
    b *= b;
    e = floor(e / 2);
    steps += 1;
  }
  print(str(base) + "^" + str(exp) + " = " + str(result) +
    "（乘法 " + str(steps) + " 次，土法要 " + str(exp - 1) + " 次）");
  return result;
}
fastPow(2, 10);
fastPow(3, 13);
fastPow(5, 7);
// 模冪：每步取模避免數字爆炸（密碼學基礎）
fn modPow(base, exp, mod) {
  let result = 1 % mod;
  let b = base % mod;
  let e = exp;
  while (e > 0) {
    if (e % 2 == 1) { result = (result * b) % mod; }
    b = (b * b) % mod;
    e = floor(e / 2);
  }
  return result;
}
print("7^128 mod 1000 = " + str(modPow(7, 128, 1000)));
print("123^456 mod 789 = " + str(modPow(123, 456, 789)));
// 費馬小定理驗證：a^(p-1) mod p = 1（p 質數）
print("2^16 mod 17 = " + str(modPow(2, 16, 17)) + "（費馬小定理）");
print("5^100 mod 101 = " + str(modPow(5, 100, 101)));`
    },
    {
      id: 'a-star',
      title: 'A* 路徑搜尋',
      category: '演算法',
      difficulty: '挑戰',
      description: '用曼哈頓距離啟發函數在格子地圖上找路，與 BFS 比較展開節點數。',
      source: `// A*：優先展開「已走距離 + 預估剩餘」最小的格子
let map = [
  "S......",
  ".####..",
  ".#.....",
  ".#.###.",
  "...#..G",
  "......."
];
fn findPath(map) {
  let rows = len(map);
  let cols = len(map[0]);
  let start = [0, 0];
  let goal = [6, 4];
  fn heuristic(x, y) {
    return abs(x - goal[0]) + abs(y - goal[1]);
  }
  let gScore = {};
  let cameFrom = {};
  let closed = {};
  gScore["0,0"] = 0;
  let open = [[0, 0]];
  let expanded = 0;
  let dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  while (len(open) > 0) {
    // 選 f = g + h 最小者
    let bestIdx = 0;
    let bestF = 999999;
    for (let i = 0; i < len(open); i += 1) {
      let node = open[i];
      let key = str(node[0]) + "," + str(node[1]);
      let f = gScore[key] + heuristic(node[0], node[1]);
      if (f < bestF) { bestF = f; bestIdx = i; }
    }
    let cur = open[bestIdx];
    remove(open, cur);
    let curKey = str(cur[0]) + "," + str(cur[1]);
    if (has(closed, curKey)) { continue; }
    closed[curKey] = true;
    expanded += 1;
    if (cur[0] == goal[0] && cur[1] == goal[1]) {
      // 回溯路徑
      let path = [cur];
      let k = curKey;
      while (has(cameFrom, k)) {
        let p = cameFrom[k];
        unshift(path, p);
        k = str(p[0]) + "," + str(p[1]);
      }
      return {path: path, expanded: expanded, cost: gScore[curKey]};
    }
    for (let d of dirs) {
      let nx = cur[0] + d[0];
      let ny = cur[1] + d[1];
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) { continue; }
      if (map[ny][nx] == "#") { continue; }
      let nKey = str(nx) + "," + str(ny);
      let tentative = gScore[curKey] + 1;
      if (!has(gScore, nKey) || tentative < gScore[nKey]) {
        gScore[nKey] = tentative;
        cameFrom[nKey] = cur;
        push(open, [nx, ny]);
      }
    }
  }
  return nil;
}
for (let row of map) { print(row); }
let r = findPath(map);
print("路徑長度：" + str(r.cost) + " 步，展開節點：" + str(r.expanded));
let coords = [];
for (let p of r.path) {
  push(coords, "(" + str(p[0]) + "," + str(p[1]) + ")");
}
print("路徑：" + join(coords, " -> "));`
    },

    // ============================================================
    // 資料結構
    // ============================================================
    {
      id: 'stack',
      title: '堆疊 Stack 與括號配對',
      category: '資料結構',
      difficulty: '入門',
      description: 'LIFO 堆疊類別，應用於括號配對檢查與後序式求值。',
      source: `// 堆疊：後進先出（LIFO），像疊盤子
class Stack {
  init() { this.items = []; }
  push(v) { push(this.items, v); }
  pop() {
    if (this.isEmpty()) { throw "堆疊是空的，無法 pop"; }
    return pop(this.items);
  }
  peek() {
    if (this.isEmpty()) { return nil; }
    return this.items[len(this.items) - 1];
  }
  isEmpty() { return len(this.items) == 0; }
  size() { return len(this.items); }
}
// 應用一：括號配對檢查
fn isBalanced(s) {
  let st = new Stack();
  let pairs = {")": "(", "]": "[", "}": "{"};
  for (let ch of s) {
    if (ch == "(" || ch == "[" || ch == "{") {
      st.push(ch);
    } else if (has(pairs, ch)) {
      if (st.isEmpty() || st.pop() != pairs[ch]) { return false; }
    }
  }
  return st.isEmpty();
}
let tests = ["(a[b]c)", "([)]", "((()))", "(()", "{[()]}", ""];
for (let t of tests) {
  print("「" + t + "」配對：" + str(isBalanced(t)));
}
// 應用二：後序式（RPN）求值
fn evalRpn(tokens) {
  let st = new Stack();
  for (let tok of tokens) {
    if (tok == "+" || tok == "-" || tok == "*" || tok == "/") {
      let b = st.pop();
      let a = st.pop();
      if (tok == "+") { st.push(a + b); }
      if (tok == "-") { st.push(a - b); }
      if (tok == "*") { st.push(a * b); }
      if (tok == "/") { st.push(a / b); }
    } else {
      st.push(num(tok));
    }
  }
  return st.pop();
}
print("3 4 + 5 * = " + str(evalRpn(["3", "4", "+", "5", "*"])));
print("10 2 8 * + 3 - = " + str(evalRpn(["10", "2", "8", "*", "+", "3", "-"])));
try {
  let empty = new Stack();
  empty.pop();
} catch (e) {
  print("捕捉到錯誤：" + e);
}`
    },
    {
      id: 'queue',
      title: '佇列 Queue 與環形緩衝',
      category: '資料結構',
      difficulty: '入門',
      description: 'FIFO 佇列（頭指標避免 shift 成本）與固定容量環形緩衝區。',
      source: `// 佇列：先進先出（FIFO），像排隊買票
// 用 head 指標前進，避免 shift 搬移整個陣列
class Queue {
  init() {
    this.items = [];
    this.head = 0;
  }
  enqueue(v) { push(this.items, v); }
  dequeue() {
    if (this.isEmpty()) { throw "佇列是空的"; }
    let v = this.items[this.head];
    this.head += 1;
    // 定期清理已消費的前段，避免無限成長
    if (this.head > 16 && this.head * 2 > len(this.items)) {
      this.items = slice(this.items, this.head);
      this.head = 0;
    }
    return v;
  }
  peek() {
    if (this.isEmpty()) { return nil; }
    return this.items[this.head];
  }
  isEmpty() { return this.head >= len(this.items); }
  size() { return len(this.items) - this.head; }
}
let q = new Queue();
for (let name of ["阿明", "小華", "阿哲", "小芬"]) {
  q.enqueue(name);
  print(name + " 加入排隊，佇列長度 " + str(q.size()));
}
while (!q.isEmpty()) {
  print("服務：" + q.dequeue() + "（剩下 " + str(q.size()) + " 人）");
}
print("--- 環形緩衝區（容量 4，滿了覆寫最舊）---");
class RingBuffer {
  init(capacity) {
    this.capacity = capacity;
    this.buffer = [];
    for (let i = 0; i < capacity; i += 1) { push(this.buffer, nil); }
    this.writePos = 0;
    this.count = 0;
  }
  put(v) {
    this.buffer[this.writePos] = v;
    this.writePos = (this.writePos + 1) % this.capacity;
    if (this.count < this.capacity) { this.count += 1; }
  }
  toArray() {
    let out = [];
    let start = (this.writePos - this.count + this.capacity) % this.capacity;
    for (let i = 0; i < this.count; i += 1) {
      push(out, this.buffer[(start + i) % this.capacity]);
    }
    return out;
  }
}
let ring = new RingBuffer(4);
for (let i = 1; i <= 7; i += 1) {
  ring.put(i * 10);
  print("放入 " + str(i * 10) + "，內容 " + str(ring.toArray()));
}`
    },
    {
      id: 'linked-list',
      title: '鏈結串列 Linked List',
      category: '資料結構',
      difficulty: '進階',
      description: '節點串接的單向鏈結串列：插入、刪除、反轉、找中間節點。',
      source: `// 鏈結串列：每個節點指向下一個，插入刪除 O(1)（已知位置時）
class Node {
  init(value) {
    this.value = value;
    this.next = nil;
  }
}
class LinkedList {
  init() {
    this.head = nil;
    this.length = 0;
  }
  append(value) {
    let node = new Node(value);
    if (this.head == nil) {
      this.head = node;
    } else {
      let cur = this.head;
      while (cur.next != nil) { cur = cur.next; }
      cur.next = node;
    }
    this.length += 1;
  }
  prepend(value) {
    let node = new Node(value);
    node.next = this.head;
    this.head = node;
    this.length += 1;
  }
  remove(value) {
    if (this.head == nil) { return false; }
    if (this.head.value == value) {
      this.head = this.head.next;
      this.length -= 1;
      return true;
    }
    let cur = this.head;
    while (cur.next != nil) {
      if (cur.next.value == value) {
        cur.next = cur.next.next;
        this.length -= 1;
        return true;
      }
      cur = cur.next;
    }
    return false;
  }
  reverse() {
    let prev = nil;
    let cur = this.head;
    while (cur != nil) {
      let next = cur.next;
      cur.next = prev;
      prev = cur;
      cur = next;
    }
    this.head = prev;
  }
  // 快慢指標找中間節點
  middle() {
    let slow = this.head;
    let fast = this.head;
    while (fast != nil && fast.next != nil) {
      slow = slow.next;
      fast = fast.next.next;
    }
    return slow.value;
  }
  display() {
    let parts = [];
    let cur = this.head;
    while (cur != nil) {
      push(parts, str(cur.value));
      cur = cur.next;
    }
    return join(parts, " -> ") + " -> nil";
  }
}
let list = new LinkedList();
for (let v of [10, 20, 30, 40, 50]) { list.append(v); }
print(list.display() + "（長度 " + str(list.length) + "）");
list.prepend(5);
print("prepend 5：" + list.display());
print("中間節點：" + str(list.middle()));
list.remove(30);
print("刪除 30：" + list.display());
list.reverse();
print("反轉後：" + list.display());
print("刪除不存在的 99：" + str(list.remove(99)));`
    },
    {
      id: 'bst',
      title: '二元搜尋樹 BST',
      category: '資料結構',
      difficulty: '進階',
      description: '插入、搜尋、三種走訪與刪除，左小右大的不變量。',
      source: `// 二元搜尋樹：左子樹 < 節點 < 右子樹
class BstNode {
  init(value) {
    this.value = value;
    this.left = nil;
    this.right = nil;
  }
}
fn insert(node, value) {
  if (node == nil) { return new BstNode(value); }
  if (value < node.value) {
    node.left = insert(node.left, value);
  } else if (value > node.value) {
    node.right = insert(node.right, value);
  }
  return node;
}
fn contains(node, value) {
  if (node == nil) { return false; }
  if (value == node.value) { return true; }
  if (value < node.value) { return contains(node.left, value); }
  return contains(node.right, value);
}
fn inorder(node, out) {
  if (node == nil) { return; }
  inorder(node.left, out);
  push(out, node.value);
  inorder(node.right, out);
}
fn preorder(node, out) {
  if (node == nil) { return; }
  push(out, node.value);
  preorder(node.left, out);
  preorder(node.right, out);
}
fn height(node) {
  if (node == nil) { return 0; }
  let l = height(node.left);
  let r = height(node.right);
  return 1 + (l > r ? l : r);
}
fn minValue(node) {
  let cur = node;
  while (cur.left != nil) { cur = cur.left; }
  return cur.value;
}
fn removeNode(node, value) {
  if (node == nil) { return nil; }
  if (value < node.value) {
    node.left = removeNode(node.left, value);
  } else if (value > node.value) {
    node.right = removeNode(node.right, value);
  } else {
    if (node.left == nil) { return node.right; }
    if (node.right == nil) { return node.left; }
    // 兩子俱全：以右子樹最小值取代，再刪掉那個最小值
    node.value = minValue(node.right);
    node.right = removeNode(node.right, node.value);
  }
  return node;
}
let root = nil;
for (let v of [50, 30, 70, 20, 40, 60, 80, 35]) {
  root = insert(root, v);
}
let sorted = [];
inorder(root, sorted);
print("中序走訪（=排序結果）：" + str(sorted));
let pre = [];
preorder(root, pre);
print("前序走訪：" + str(pre));
print("樹高：" + str(height(root)));
print("包含 40：" + str(contains(root, 40)) + "，包含 45：" + str(contains(root, 45)));
root = removeNode(root, 50);
let after = [];
inorder(root, after);
print("刪除根 50 後中序：" + str(after));`
    },
    {
      id: 'heap',
      title: '最小堆積 Min-Heap 優先佇列',
      category: '資料結構',
      difficulty: '進階',
      description: '以陣列實作的優先佇列，任務依優先級出列。',
      source: `// 最小堆積：堆頂永遠是最小值，push/pop 皆 O(log n)
class MinHeap {
  init() { this.data = []; }
  size() { return len(this.data); }
  peek() {
    if (this.size() == 0) { return nil; }
    return this.data[0];
  }
  push(v) {
    push(this.data, v);
    this.bubbleUp(this.size() - 1);
  }
  bubbleUp(i) {
    while (i > 0) {
      let parent = floor((i - 1) / 2);
      if (this.data[parent] <= this.data[i]) { break; }
      let tmp = this.data[parent];
      this.data[parent] = this.data[i];
      this.data[i] = tmp;
      i = parent;
    }
  }
  pop() {
    if (this.size() == 0) { throw "堆積是空的"; }
    let top = this.data[0];
    let last = pop(this.data);
    if (this.size() > 0) {
      this.data[0] = last;
      this.siftDown(0);
    }
    return top;
  }
  siftDown(i) {
    while (true) {
      let left = 2 * i + 1;
      let right = 2 * i + 2;
      let smallest = i;
      if (left < this.size() && this.data[left] < this.data[smallest]) {
        smallest = left;
      }
      if (right < this.size() && this.data[right] < this.data[smallest]) {
        smallest = right;
      }
      if (smallest == i) { break; }
      let tmp = this.data[i];
      this.data[i] = this.data[smallest];
      this.data[smallest] = tmp;
      i = smallest;
    }
  }
}
let heap = new MinHeap();
for (let v of [5, 3, 8, 1, 9, 2, 7]) { heap.push(v); }
print("堆積內容：" + str(heap.data) + "，堆頂 " + str(heap.peek()));
let sorted = [];
while (heap.size() > 0) { push(sorted, heap.pop()); }
print("依序取出（=排序）：" + str(sorted));
print("--- 找第 k 大元素（維護大小 k 的最小堆）---");
fn kthLargest(xs, k) {
  let h = new MinHeap();
  for (let x of xs) {
    h.push(x);
    if (h.size() > k) { h.pop(); }
  }
  return h.peek();
}
let scores = [88, 92, 75, 100, 64, 97, 81];
print("分數 " + str(scores));
print("第 1 大：" + str(kthLargest(scores, 1)));
print("第 3 大：" + str(kthLargest(scores, 3)));
print("第 5 大：" + str(kthLargest(scores, 5)));`
    },
    {
      id: 'hash-table',
      title: '雜湊表 Hash Table',
      category: '資料結構',
      difficulty: '挑戰',
      description: '從零實作雜湊函數、鏈結法處理碰撞與自動擴容 rehash。',
      source: `// 雜湊表：雜湊函數決定桶子，碰撞用鏈結串列串起來
class HashTable {
  init() {
    this.capacity = 8;
    this.count = 0;
    this.buckets = [];
    for (let i = 0; i < this.capacity; i += 1) {
      push(this.buckets, []);
    }
  }
  hash(key) {
    // djb2 雜湊
    let h = 5381;
    for (let ch of key) {
      h = (h * 33 + ord(ch)) % 1000000007;
    }
    return h % this.capacity;
  }
  set(key, value) {
    let bucket = this.buckets[this.hash(key)];
    for (let pair of bucket) {
      if (pair[0] == key) {
        pair[1] = value;
        return;
      }
    }
    push(bucket, [key, value]);
    this.count += 1;
    if (this.count * 4 > this.capacity * 3) {
      this.resize();
    }
  }
  get(key) {
    let bucket = this.buckets[this.hash(key)];
    for (let pair of bucket) {
      if (pair[0] == key) { return pair[1]; }
    }
    return nil;
  }
  delete(key) {
    let bucket = this.buckets[this.hash(key)];
    for (let i = 0; i < len(bucket); i += 1) {
      if (bucket[i][0] == key) {
        remove(bucket, bucket[i]);
        this.count -= 1;
        return true;
      }
    }
    return false;
  }
  resize() {
    let old = this.buckets;
    this.capacity *= 2;
    this.buckets = [];
    for (let i = 0; i < this.capacity; i += 1) {
      push(this.buckets, []);
    }
    let saved = this.count;
    this.count = 0;
    for (let bucket of old) {
      for (let pair of bucket) {
        // 直接放入新桶，避免遞迴觸發 resize
        push(this.buckets[this.hash(pair[0])], pair);
        this.count += 1;
      }
    }
    print("  （擴容至 " + str(this.capacity) + " 桶，共 " + str(saved) + " 筆）");
  }
  keysList() {
    let out = [];
    for (let bucket of this.buckets) {
      for (let pair of bucket) { push(out, pair[0]); }
    }
    return sort(out);
  }
}
let table = new HashTable();
let entries = [
  ["apple", "蘋果"], ["banana", "香蕉"], ["cherry", "櫻桃"],
  ["date", "椰棗"], ["elderberry", "接骨木莓"], ["fig", "無花果"],
  ["grape", "葡萄"], ["honeydew", "哈密瓜"]
];
for (let e of entries) {
  table.set(e[0], e[1]);
  print("set " + e[0] + " = " + e[1]);
}
print("get grape = " + str(table.get("grape")));
print("get mango = " + str(table.get("mango")) + "（不存在）");
table.set("apple", "富士蘋果");
print("更新後 apple = " + table.get("apple"));
print("刪除 date：" + str(table.delete("date")));
print("所有鍵：" + str(table.keysList()));
print("筆數：" + str(table.count) + "，容量：" + str(table.capacity));`
    },
    {
      id: 'trie',
      title: '字典樹 Trie 與自動完成',
      category: '資料結構',
      difficulty: '挑戰',
      description: '前綴樹儲存詞彙，支援前綴搜尋與輸入自動完成建議。',
      source: `// Trie：共用前綴的詞共用路徑，適合自動完成
class TrieNode {
  init() {
    this.children = {};
    this.isEnd = false;
  }
}
class Trie {
  init() { this.root = new TrieNode(); }
  insert(word) {
    let node = this.root;
    for (let ch of word) {
      if (!has(node.children, ch)) {
        node.children[ch] = new TrieNode();
      }
      node = node.children[ch];
    }
    node.isEnd = true;
  }
  findNode(prefix) {
    let node = this.root;
    for (let ch of prefix) {
      if (!has(node.children, ch)) { return nil; }
      node = node.children[ch];
    }
    return node;
  }
  contains(word) {
    let node = this.findNode(word);
    return node != nil && node.isEnd;
  }
  // 列出所有以 prefix 開頭的詞
  autocomplete(prefix) {
    let node = this.findNode(prefix);
    let out = [];
    if (node == nil) { return out; }
    this.collect(node, prefix, out);
    return sort(out);
  }
  collect(node, prefix, out) {
    if (node.isEnd) { push(out, prefix); }
    for (let ch of keys(node.children)) {
      this.collect(node.children[ch], prefix + ch, out);
    }
  }
}
let trie = new Trie();
let words = ["kavalan", "kava", "kavalanos", "kaohsiung", "taipei",
  "taiwan", "tainan", "taichung", "whisky", "wine"];
for (let w of words) { trie.insert(w); }
print("詞彙庫：" + str(words));
print("contains kavalan：" + str(trie.contains("kavalan")));
print("contains kaval：" + str(trie.contains("kaval")) + "（只是前綴）");
print("自動完成 ka：" + str(trie.autocomplete("ka")));
print("自動完成 tai：" + str(trie.autocomplete("tai")));
print("自動完成 w：" + str(trie.autocomplete("w")));
print("自動完成 xyz：" + str(trie.autocomplete("xyz")));`
    },
    {
      id: 'union-find',
      title: '並查集 Union-Find',
      category: '資料結構',
      difficulty: '進階',
      description: '路徑壓縮 + 按秩合併，判斷朋友圈與網路連通性。',
      source: `// 並查集：維護「誰和誰在同一組」，幾乎 O(1) 查詢
class UnionFind {
  init() {
    this.parent = {};
    this.rank = {};
    this.groups = 0;
  }
  makeSet(x) {
    if (!has(this.parent, x)) {
      this.parent[x] = x;
      this.rank[x] = 0;
      this.groups += 1;
    }
  }
  find(x) {
    this.makeSet(x);
    if (this.parent[x] != x) {
      // 路徑壓縮：直接指向根，之後查詢更快
      this.parent[x] = this.find(this.parent[x]);
    }
    return this.parent[x];
  }
  union(a, b) {
    let ra = this.find(a);
    let rb = this.find(b);
    if (ra == rb) { return false; }
    // 按秩合併：矮樹掛到高樹下
    if (this.rank[ra] < this.rank[rb]) {
      let tmp = ra;
      ra = rb;
      rb = tmp;
    }
    this.parent[rb] = ra;
    if (this.rank[ra] == this.rank[rb]) {
      this.rank[ra] += 1;
    }
    this.groups -= 1;
    return true;
  }
  connected(a, b) {
    return this.find(a) == this.find(b);
  }
}
let uf = new UnionFind();
let friendships = [
  ["阿明", "小華"], ["小華", "阿哲"], ["小芬", "阿強"],
  ["阿哲", "小美"], ["大雄", "靜香"]
];
for (let f of friendships) {
  uf.union(f[0], f[1]);
  print(f[0] + " 與 " + f[1] + " 成為朋友，目前 " + str(uf.groups) + " 個朋友圈");
}
print("阿明與小美同一圈：" + str(uf.connected("阿明", "小美")));
print("阿明與小芬同一圈：" + str(uf.connected("阿明", "小芬")));
uf.union("小美", "小芬");
print("小美認識小芬後，阿明與阿強同一圈：" + str(uf.connected("阿明", "阿強")));
print("最終朋友圈數：" + str(uf.groups));`
    },

    // ============================================================
    // 數學
    // ============================================================
    {
      id: 'fib-memo',
      title: '費氏數列：記憶化與矩陣快速冪',
      category: '數學',
      difficulty: '進階',
      description: '三種算法比較：樸素遞迴、記憶化、迭代，並看黃金比例收斂。',
      source: `// 費氏數列 fib(n) = fib(n-1) + fib(n-2)
let callCount = 0;
fn fibNaive(n) {
  callCount += 1;
  if (n < 2) { return n; }
  return fibNaive(n - 1) + fibNaive(n - 2);
}
print("樸素遞迴 fib(20) = " + str(fibNaive(20)) +
  "，函數呼叫 " + str(callCount) + " 次（指數爆炸）");
// 記憶化：算過的存起來
let memo = {};
let memoCalls = 0;
fn fibMemo(n) {
  memoCalls += 1;
  if (n < 2) { return n; }
  if (has(memo, n)) { return memo[n]; }
  let v = fibMemo(n - 1) + fibMemo(n - 2);
  memo[n] = v;
  return v;
}
print("記憶化 fib(50) = " + str(fibMemo(50)) +
  "，函數呼叫 " + str(memoCalls) + " 次");
// 迭代：只記住前兩個
fn fibIter(n) {
  let a = 0;
  let b = 1;
  for (let i = 0; i < n; i += 1) {
    let next = a + b;
    a = b;
    b = next;
  }
  return a;
}
let seq = [];
for (let i = 0; i <= 15; i += 1) { push(seq, fibIter(i)); }
print("fib(0..15) = " + str(seq));
// 相鄰比值趨近黃金比例 phi = 1.6180339887...
print("相鄰比值趨近黃金比例：");
for (let n of [5, 10, 15, 20, 30]) {
  let ratio = fibIter(n + 1) / fibIter(n);
  print("  fib(" + str(n + 1) + ")/fib(" + str(n) + ") = " + str(ratio));
}
print("phi = " + str((1 + sqrt(5)) / 2));`
    },
    {
      id: 'matrix',
      title: '矩陣運算',
      category: '數學',
      difficulty: '進階',
      description: '矩陣加法、乘法、轉置、行列式與旋轉變換應用。',
      source: `// 矩陣：二維陣列的線性代數運算
fn printMatrix(m, label) {
  print(label);
  for (let row of m) {
    let cells = [];
    for (let v of row) {
      // 右對齊寬度 4
      let s = str(v);
      while (len(s) < 4) { s = " " + s; }
      push(cells, s);
    }
    print("  [" + join(cells, " ") + " ]");
  }
}
fn matAdd(a, b) {
  let out = [];
  for (let i = 0; i < len(a); i += 1) {
    let row = [];
    for (let j = 0; j < len(a[0]); j += 1) {
      push(row, a[i][j] + b[i][j]);
    }
    push(out, row);
  }
  return out;
}
fn matMul(a, b) {
  let rows = len(a);
  let cols = len(b[0]);
  let inner = len(b);
  let out = [];
  for (let i = 0; i < rows; i += 1) {
    let row = [];
    for (let j = 0; j < cols; j += 1) {
      let sum = 0;
      for (let k = 0; k < inner; k += 1) {
        sum += a[i][k] * b[k][j];
      }
      push(row, sum);
    }
    push(out, row);
  }
  return out;
}
fn transpose(m) {
  let out = [];
  for (let j = 0; j < len(m[0]); j += 1) {
    let row = [];
    for (let i = 0; i < len(m); i += 1) {
      push(row, m[i][j]);
    }
    push(out, row);
  }
  return out;
}
fn det2(m) {
  return m[0][0] * m[1][1] - m[0][1] * m[1][0];
}
let a = [[1, 2], [3, 4]];
let b = [[5, 6], [7, 8]];
printMatrix(a, "A =");
printMatrix(b, "B =");
printMatrix(matAdd(a, b), "A + B =");
printMatrix(matMul(a, b), "A * B =");
printMatrix(transpose(a), "A 的轉置 =");
print("det(A) = " + str(det2(a)));
// 旋轉矩陣：把點 (1, 0) 旋轉 90 度
let angle = PI / 2;
let rot = [[cos(angle), -sin(angle)], [sin(angle), cos(angle)]];
let point = [[1], [0]];
let rotated = matMul(rot, point);
print("點 (1,0) 旋轉 90 度後約為 (" + str(round(rotated[0][0])) +
  ", " + str(round(rotated[1][0])) + ")");`
    },
    {
      id: 'complex-numbers',
      title: '複數運算',
      category: '數學',
      difficulty: '進階',
      description: '複數類別：四則運算、模長、共軛與極座標，驗證歐拉公式。',
      source: `// 複數 a + bi，其中 i*i = -1
class Complex {
  init(re, im) {
    this.re = re;
    this.im = im;
  }
  add(other) {
    return new Complex(this.re + other.re, this.im + other.im);
  }
  sub(other) {
    return new Complex(this.re - other.re, this.im - other.im);
  }
  mul(other) {
    // (a+bi)(c+di) = (ac-bd) + (ad+bc)i
    return new Complex(
      this.re * other.re - this.im * other.im,
      this.re * other.im + this.im * other.re);
  }
  conjugate() {
    return new Complex(this.re, -this.im);
  }
  modulus() {
    return sqrt(this.re * this.re + this.im * this.im);
  }
  div(other) {
    let denom = other.re * other.re + other.im * other.im;
    if (denom == 0) { throw "不能除以零複數"; }
    let num = this.mul(other.conjugate());
    return new Complex(num.re / denom, num.im / denom);
  }
  display() {
    let sign = this.im >= 0 ? " + " : " - ";
    return str(this.re) + sign + str(abs(this.im)) + "i";
  }
}
let z1 = new Complex(3, 4);
let z2 = new Complex(1, -2);
print("z1 = " + z1.display() + "，|z1| = " + str(z1.modulus()));
print("z2 = " + z2.display());
print("z1 + z2 = " + z1.add(z2).display());
print("z1 - z2 = " + z1.sub(z2).display());
print("z1 * z2 = " + z1.mul(z2).display());
print("z1 / z2 = " + z1.div(z2).display());
print("z1 的共軛 = " + z1.conjugate().display());
let i = new Complex(0, 1);
print("i*i = " + i.mul(i).display() + "（定義）");
print("i^4 = " + i.mul(i).mul(i).mul(i).display());
// 歐拉公式 e^(i*pi) + 1 = 0：cos(pi) + i*sin(pi)
let euler = new Complex(cos(PI), sin(PI));
print("e^(i*pi) 約為 " + str(round(euler.re)) + " + " +
  str(round(euler.im * 1000000) / 1000000) + "i（虛部趨近 0）");`
    },
    {
      id: 'fraction',
      title: '分數運算',
      category: '數學',
      difficulty: '進階',
      description: '自動約分的分數類別，精確有理數四則運算與比較。',
      source: `// 分數：永遠保持最簡形式，避免浮點誤差
fn gcdAbs(a, b) {
  a = abs(a);
  b = abs(b);
  while (b != 0) {
    let r = a % b;
    a = b;
    b = r;
  }
  return a;
}
class Fraction {
  init(num, den) {
    if (den == 0) { throw "分母不能是零"; }
    if (den < 0) {
      num = -num;
      den = -den;
    }
    let g = gcdAbs(num, den);
    this.num = num / g;
    this.den = den / g;
  }
  add(other) {
    return new Fraction(
      this.num * other.den + other.num * this.den,
      this.den * other.den);
  }
  sub(other) {
    return new Fraction(
      this.num * other.den - other.num * this.den,
      this.den * other.den);
  }
  mul(other) {
    return new Fraction(this.num * other.num, this.den * other.den);
  }
  div(other) {
    return new Fraction(this.num * other.den, this.den * other.num);
  }
  toFloat() { return this.num / this.den; }
  display() {
    if (this.den == 1) { return str(this.num); }
    return str(this.num) + "/" + str(this.den);
  }
}
let half = new Fraction(1, 2);
let third = new Fraction(1, 3);
print("1/2 + 1/3 = " + half.add(third).display());
print("1/2 - 1/3 = " + half.sub(third).display());
print("2/3 * 3/4 = " + new Fraction(2, 3).mul(new Fraction(3, 4)).display());
print("1/2 / 1/4 = " + half.div(new Fraction(1, 4)).display());
print("6/8 自動約分 = " + new Fraction(6, 8).display());
print("-3/-9 = " + new Fraction(-3, -9).display());
// 調和級數前 10 項的精確值
let sum = new Fraction(0, 1);
for (let i = 1; i <= 10; i += 1) {
  sum = sum.add(new Fraction(1, i));
}
print("1 + 1/2 + ... + 1/10 = " + sum.display() +
  " 約 " + str(sum.toFloat()));`
    },
    {
      id: 'statistics',
      title: '描述統計',
      category: '數學',
      difficulty: '入門',
      description: '平均、中位數、眾數、變異數、標準差與四分位數。',
      source: `// 描述統計：一組考試分數的分析
let scores = [72, 85, 90, 68, 85, 92, 77, 85, 60, 95, 88, 73];
fn mean(xs) {
  let total = 0;
  for (let x of xs) { total += x; }
  return total / len(xs);
}
fn median(xs) {
  let s = sort(xs);
  let mid = floor(len(s) / 2);
  if (len(s) % 2 == 1) { return s[mid]; }
  return (s[mid - 1] + s[mid]) / 2;
}
fn mode(xs) {
  let freq = {};
  for (let x of xs) {
    freq[x] = get_or(freq, x, 0) + 1;
  }
  let best = nil;
  let bestCount = 0;
  for (let k of keys(freq)) {
    if (freq[k] > bestCount) {
      bestCount = freq[k];
      best = num(k);
    }
  }
  return {value: best, count: bestCount};
}
fn variance(xs) {
  let m = mean(xs);
  let total = 0;
  for (let x of xs) {
    total += (x - m) * (x - m);
  }
  return total / len(xs);
}
fn percentile(xs, p) {
  let s = sort(xs);
  let idx = floor(p / 100 * (len(s) - 1));
  return s[idx];
}
print("分數：" + str(scores));
print("人數：" + str(len(scores)));
print("平均：" + str(mean(scores)));
print("中位數：" + str(median(scores)));
let mo = mode(scores);
print("眾數：" + str(mo.value) + "（出現 " + str(mo.count) + " 次）");
print("最小：" + str(min(scores)) + "，最大：" + str(max(scores)));
print("全距：" + str(max(scores) - min(scores)));
print("變異數：" + str(variance(scores)));
print("標準差：" + str(sqrt(variance(scores))));
print("第 25 百分位：" + str(percentile(scores, 25)));
print("第 75 百分位：" + str(percentile(scores, 75)));
let passing = filter(scores, fn(x) { return x >= 60; });
print("及格人數：" + str(len(passing)) + " / " + str(len(scores)));`
    },
    {
      id: 'monte-carlo-pi',
      title: '蒙地卡羅估計圓周率',
      category: '數學',
      difficulty: '進階',
      description: '用種子 LCG 偽隨機撒點估計 pi，輸出確定可重現。',
      source: `// 蒙地卡羅：在單位正方形撒點，落在四分之一圓內的比例約 pi/4
// 用種子 LCG 代替 random，確保每次執行結果相同
fn makeRng(seed) {
  let state = seed;
  return fn() {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}
fn estimatePi(samples, seed) {
  let rng = makeRng(seed);
  let inside = 0;
  for (let i = 0; i < samples; i += 1) {
    let x = rng();
    let y = rng();
    if (x * x + y * y <= 1) {
      inside += 1;
    }
  }
  return 4 * inside / samples;
}
for (let n of [100, 1000, 10000, 50000]) {
  let est = estimatePi(n, 42);
  print("樣本 " + str(n) + "：pi 約 " + str(est) +
    "，誤差 " + str(abs(est - PI)));
}
print("真實 pi = " + str(PI));
// 同方法估計積分：曲線 y = x*x 在 [0,1] 下的面積 = 1/3
fn estimateIntegral(samples, seed) {
  let rng = makeRng(seed);
  let total = 0;
  for (let i = 0; i < samples; i += 1) {
    let x = rng();
    total += x * x;
  }
  return total / samples;
}
print("積分 x^2 從 0 到 1 約 " + str(estimateIntegral(20000, 7)) +
  "（真值 " + str(1 / 3) + "）");`
    },
    {
      id: 'mandelbrot',
      title: 'ASCII Mandelbrot 分形',
      category: '數學',
      difficulty: '挑戰',
      description: '複數迭代 z = z^2 + c，以字元濃淡繪製曼德博集合。',
      source: `// Mandelbrot 集合：對每個 c 迭代 z = z^2 + c，看是否逃逸到無限
fn mandelbrot(width, height, maxIter) {
  let chars = " .:-=+*#%@";
  for (let row = 0; row < height; row += 1) {
    let line = "";
    // 虛部範圍 -1.2 到 1.2
    let cy = -1.2 + 2.4 * row / (height - 1);
    for (let col = 0; col < width; col += 1) {
      // 實部範圍 -2.2 到 1.0
      let cx = -2.2 + 3.2 * col / (width - 1);
      let zx = 0;
      let zy = 0;
      let iter = 0;
      while (zx * zx + zy * zy <= 4 && iter < maxIter) {
        let nextX = zx * zx - zy * zy + cx;
        zy = 2 * zx * zy + cy;
        zx = nextX;
        iter += 1;
      }
      if (iter == maxIter) {
        line += "@";               // 集合內部
      } else {
        let idx = floor(iter / maxIter * (len(chars) - 1));
        line += chars[idx];
      }
    }
    print(line);
  }
}
print("Mandelbrot 集合（@ 為集合內部）：");
mandelbrot(72, 28, 40);`
    },
    {
      id: 'newton-sqrt',
      title: '牛頓法求平方根',
      category: '數學',
      difficulty: '進階',
      description: '迭代逼近平方根與立方根，觀察二次收斂速度。',
      source: `// 牛頓法：猜測 x，下一猜測 = (x + n/x) / 2
fn newtonSqrt(n) {
  if (n < 0) { throw "負數沒有實數平方根"; }
  if (n == 0) { return 0; }
  let guess = n / 2;
  if (guess < 1) { guess = 1; }
  for (let i = 1; i <= 20; i += 1) {
    let next = (guess + n / guess) / 2;
    print("  第 " + str(i) + " 次：" + str(next));
    if (abs(next - guess) < 0.000000000001) {
      return next;
    }
    guess = next;
  }
  return guess;
}
print("sqrt(2) 的牛頓迭代：");
let r = newtonSqrt(2);
print("結果 " + str(r) + "，內建 sqrt(2) = " + str(sqrt(2)));
print("驗證 r*r = " + str(r * r));
print("sqrt(144) = " + str(newtonSqrt(144)));
// 推廣：牛頓法解 f(x) = x^3 - n = 0 求立方根
fn cbrt(n) {
  let guess = n / 3;
  if (guess < 1) { guess = 1; }
  for (let i = 0; i < 30; i += 1) {
    // x' = x - (x^3 - n) / (3x^2)
    let next = guess - (guess * guess * guess - n) / (3 * guess * guess);
    if (abs(next - guess) < 0.000000000001) {
      return next;
    }
    guess = next;
  }
  return guess;
}
print("cbrt(27) = " + str(cbrt(27)));
print("cbrt(1000) = " + str(cbrt(1000)));
print("cbrt(2) = " + str(cbrt(2)) + "，驗證立方 = " +
  str(cbrt(2) * cbrt(2) * cbrt(2)));`
    },
    {
      id: 'prime-factor',
      title: '質因數分解',
      category: '數學',
      difficulty: '入門',
      description: '試除法分解質因數，並由分解求因數個數與總和。',
      source: `// 質因數分解：試除到 sqrt(n) 即可
fn factorize(n) {
  let factors = [];
  let remaining = n;
  let p = 2;
  while (p * p <= remaining) {
    while (remaining % p == 0) {
      push(factors, p);
      remaining = remaining / p;
    }
    p += 1;
  }
  if (remaining > 1) {
    push(factors, remaining);
  }
  return factors;
}
fn factorString(n) {
  let factors = factorize(n);
  if (len(factors) == 0) { return str(n) + "（質數或 1）"; }
  // 合併相同質因數成指數形式
  let parts = [];
  let i = 0;
  while (i < len(factors)) {
    let p = factors[i];
    let count = 0;
    while (i < len(factors) && factors[i] == p) {
      count += 1;
      i += 1;
    }
    if (count == 1) {
      push(parts, str(p));
    } else {
      push(parts, str(p) + "^" + str(count));
    }
  }
  return str(n) + " = " + join(parts, " * ");
}
for (let n of [12, 100, 360, 1024, 97, 2026, 999983]) {
  print(factorString(n));
}
// 由指數求因數個數：各指數加一相乘
fn divisorCount(n) {
  let factors = factorize(n);
  let result = 1;
  let i = 0;
  while (i < len(factors)) {
    let p = factors[i];
    let count = 0;
    while (i < len(factors) && factors[i] == p) {
      count += 1;
      i += 1;
    }
    result *= (count + 1);
  }
  return result;
}
print("360 的因數個數：" + str(divisorCount(360)));
print("100 的因數個數：" + str(divisorCount(100)));`
    },

    // ============================================================
    // 字串
    // ============================================================
    {
      id: 'palindrome',
      title: '回文檢查與最長回文子字串',
      category: '字串',
      difficulty: '進階',
      description: '雙指標檢查回文，中心擴展法找最長回文子字串。',
      source: `// 回文：正讀反讀都一樣
fn isPalindrome(s) {
  let cleaned = "";
  for (let ch of lower(s)) {
    let code = ord(ch);
    // 只保留英數字
    if ((code >= 97 && code <= 122) || (code >= 48 && code <= 57)) {
      cleaned += ch;
    }
  }
  let i = 0;
  let j = len(cleaned) - 1;
  while (i < j) {
    if (cleaned[i] != cleaned[j]) { return false; }
    i += 1;
    j -= 1;
  }
  return true;
}
let tests = [
  "racecar",
  "A man, a plan, a canal: Panama",
  "hello",
  "Was it a car or a cat I saw",
  "12321",
  "WhiskyBoss"
];
for (let t of tests) {
  print("「" + t + "」是回文：" + str(isPalindrome(t)));
}
// 中心擴展：每個位置往兩邊長
fn longestPalindrome(s) {
  let best = "";
  for (let center = 0; center < len(s); center += 1) {
    // 奇數長度與偶數長度各擴展一次
    for (let offset of [0, 1]) {
      let i = center;
      let j = center + offset;
      while (i >= 0 && j < len(s) && s[i] == s[j]) {
        if (j - i + 1 > len(best)) {
          best = substr(s, i, j - i + 1);
        }
        i -= 1;
        j += 1;
      }
    }
  }
  return best;
}
print("babad 的最長回文：" + longestPalindrome("babad"));
print("cbbd 的最長回文：" + longestPalindrome("cbbd"));
print("forgeeksskeegfor 的最長回文：" + longestPalindrome("forgeeksskeegfor"));`
    },
    {
      id: 'anagram',
      title: '字謎 Anagram 分組',
      category: '字串',
      difficulty: '入門',
      description: '以排序後字串為鍵，把互為字謎的詞分組。',
      source: `// Anagram：字母相同、順序不同的詞
fn signature(word) {
  // 排序後的字母串當作指紋
  let chars = split(lower(word));
  return join(sort(chars), "");
}
fn isAnagram(a, b) {
  return signature(a) == signature(b);
}
print("listen / silent：" + str(isAnagram("listen", "silent")));
print("dormitory / dirtyroom：" + str(isAnagram("dormitory", "dirtyroom")));
print("hello / world：" + str(isAnagram("hello", "world")));
// 分組
let words = ["eat", "tea", "tan", "ate", "nat", "bat",
  "listen", "silent", "enlist", "hello"];
let groups = {};
for (let w of words) {
  let key = signature(w);
  if (!has(groups, key)) {
    groups[key] = [];
  }
  push(groups[key], w);
}
print("分組結果：");
for (let key of sort(keys(groups))) {
  print("  " + str(groups[key]));
}
// 字頻統計版檢查（不排序，O(n)）
fn isAnagramByCount(a, b) {
  if (len(a) != len(b)) { return false; }
  let freq = {};
  for (let ch of lower(a)) {
    freq[ch] = get_or(freq, ch, 0) + 1;
  }
  for (let ch of lower(b)) {
    if (get_or(freq, ch, 0) == 0) { return false; }
    freq[ch] -= 1;
  }
  return true;
}
print("字頻法 triangle / integral：" +
  str(isAnagramByCount("triangle", "integral")));`
    },
    {
      id: 'rle',
      title: 'RLE 游程編碼',
      category: '字串',
      difficulty: '入門',
      description: '把連續重複字元壓成「字元+次數」，並可完整解碼還原。',
      source: `// RLE（Run-Length Encoding）：AAAAABBB -> A5B3
fn encode(s) {
  if (len(s) == 0) { return ""; }
  let out = "";
  let current = s[0];
  let count = 1;
  for (let i = 1; i < len(s); i += 1) {
    if (s[i] == current) {
      count += 1;
    } else {
      out += current + str(count);
      current = s[i];
      count = 1;
    }
  }
  out += current + str(count);
  return out;
}
fn decode(s) {
  let out = "";
  let i = 0;
  while (i < len(s)) {
    let ch = s[i];
    i += 1;
    // 讀取後面的數字（可能多位數）
    let numStr = "";
    while (i < len(s) && ord(s[i]) >= 48 && ord(s[i]) <= 57) {
      numStr += s[i];
      i += 1;
    }
    out += repeat(ch, num(numStr));
  }
  return out;
}
let samples = [
  "AAAAABBBCCDAA",
  "WWWWWWWWWWWWBWWWWWWWWWWWWBBB",
  "ABCDEF",
  "AAAAAAAAAAAA"
];
for (let s of samples) {
  let encoded = encode(s);
  let decoded = decode(encoded);
  print(s + " -> " + encoded + " -> 還原正確：" + str(decoded == s) +
    "（" + str(len(s)) + " -> " + str(len(encoded)) + " 字元）");
}
print("注意：無重複時編碼反而變長，這是 RLE 的取捨");`
    },
    {
      id: 'caesar-cipher',
      title: '凱撒密碼',
      category: '字串',
      difficulty: '入門',
      description: '字母位移加密/解密，並以暴力破解 25 種位移示範。',
      source: `// 凱撒密碼：每個字母往後移 k 格（教學示範，非安全加密）
fn caesar(text, shift) {
  let out = "";
  let s = ((shift % 26) + 26) % 26;
  for (let ch of text) {
    let code = ord(ch);
    if (code >= 65 && code <= 90) {
      out += chr(65 + (code - 65 + s) % 26);
    } else if (code >= 97 && code <= 122) {
      out += chr(97 + (code - 97 + s) % 26);
    } else {
      out += ch;
    }
  }
  return out;
}
let message = "Hello, WhiskyBoss World!";
let encrypted = caesar(message, 3);
print("原文：" + message);
print("加密（位移 3）：" + encrypted);
print("解密（位移 -3）：" + caesar(encrypted, -3));
print("ROT13：" + caesar(message, 13));
print("ROT13 再一次還原：" + caesar(caesar(message, 13), 13));
print("--- 暴力破解：試遍 25 種位移找可讀文字 ---");
let secret = caesar("meet me at the park", 7);
print("密文：" + secret);
for (let shift = 1; shift < 26; shift += 1) {
  let candidate = caesar(secret, -shift);
  if (contains(candidate, "the")) {
    print("位移 " + str(shift) + " 可能是原文：" + candidate);
  }
}`
    },
    {
      id: 'word-count',
      title: '詞頻統計',
      category: '字串',
      difficulty: '入門',
      description: '統計文章詞頻、找最常見詞與詞彙豐富度。',
      source: `// 詞頻統計：切詞、計數、排序
let text = "the quick brown fox jumps over the lazy dog " +
  "the dog barked and the fox ran away the end";
fn tokenize(s) {
  let words = [];
  let current = "";
  for (let ch of lower(s)) {
    let code = ord(ch);
    if (code >= 97 && code <= 122) {
      current += ch;
    } else if (len(current) > 0) {
      push(words, current);
      current = "";
    }
  }
  if (len(current) > 0) { push(words, current); }
  return words;
}
let words = tokenize(text);
let freq = {};
for (let w of words) {
  freq[w] = get_or(freq, w, 0) + 1;
}
print("原文：" + text);
print("總詞數：" + str(len(words)) + "，不重複詞：" + str(len(keys(freq))));
// 依頻率排序（同頻率依字母序）
let pairs = entries(freq);
let ranked = sort(pairs, fn(a, b) {
  if (a[1] != b[1]) { return b[1] - a[1]; }
  if (a[0] < b[0]) { return -1; }
  return 1;
});
print("詞頻排行：");
for (let pair of ranked) {
  print("  " + pair[0] + "：" + str(pair[1]) + " 次 " + repeat("#", pair[1]));
}
print("最常見的詞：" + ranked[0][0]);
print("只出現一次的詞數：" +
  str(len(filter(values(freq), fn(c) { return c == 1; }))));`
    },
    {
      id: 'levenshtein',
      title: 'Levenshtein 距離與拼字建議',
      category: '字串',
      difficulty: '進階',
      description: '計算編輯距離，並在字典中找最接近的拼字建議。',
      source: `// Levenshtein 距離：插入、刪除、取代各算一步
fn levenshtein(a, b) {
  let m = len(a);
  let n = len(b);
  // 只保留兩列，節省記憶體
  let prev = range(n + 1);
  for (let i = 1; i <= m; i += 1) {
    let curr = [i];
    for (let j = 1; j <= n; j += 1) {
      let cost = a[i - 1] == b[j - 1] ? 0 : 1;
      let del = prev[j] + 1;
      let ins = curr[j - 1] + 1;
      let sub = prev[j - 1] + cost;
      push(curr, min(del, ins, sub));
    }
    prev = curr;
  }
  return prev[n];
}
let pairs = [
  ["kitten", "sitting"],
  ["flaw", "lawn"],
  ["kavalan", "kavalan"],
  ["saturday", "sunday"]
];
for (let p of pairs) {
  print(p[0] + " -> " + p[1] + "：距離 " + str(levenshtein(p[0], p[1])));
}
// 拼字建議：在字典中找距離最小的詞
let dictionary = ["apple", "apply", "apricot", "banana", "bandana",
  "computer", "compute", "commute", "kavalan", "whisky", "window"];
fn suggest(word, dictionary) {
  let scored = [];
  for (let candidate of dictionary) {
    push(scored, [levenshtein(word, candidate), candidate]);
  }
  let ranked = sort(scored, fn(a, b) { return a[0] - b[0]; });
  return slice(ranked, 0, 3);
}
for (let typo of ["aple", "compter", "kavlan", "whiski"]) {
  let top = suggest(typo, dictionary);
  let names = map(top, fn(p) { return p[1] + "(" + str(p[0]) + ")"; });
  print("「" + typo + "」你是不是想打：" + join(names, "、"));
}`
    },
    {
      id: 'kmp',
      title: 'KMP 字串搜尋',
      category: '字串',
      difficulty: '挑戰',
      description: '以失敗函數避免回溯，線性時間找所有出現位置。',
      source: `// KMP：預先計算模式的最長真前後綴，失配時不用從頭來
fn buildFailure(pattern) {
  let fail = [0];
  let k = 0;
  for (let i = 1; i < len(pattern); i += 1) {
    while (k > 0 && pattern[i] != pattern[k]) {
      k = fail[k - 1];
    }
    if (pattern[i] == pattern[k]) {
      k += 1;
    }
    push(fail, k);
  }
  return fail;
}
fn kmpSearch(text, pattern) {
  let fail = buildFailure(pattern);
  let positions = [];
  let k = 0;
  let comparisons = 0;
  for (let i = 0; i < len(text); i += 1) {
    while (k > 0 && text[i] != pattern[k]) {
      k = fail[k - 1];
      comparisons += 1;
    }
    comparisons += 1;
    if (text[i] == pattern[k]) {
      k += 1;
    }
    if (k == len(pattern)) {
      push(positions, i - k + 1);
      k = fail[k - 1];
    }
  }
  return {positions: positions, comparisons: comparisons, fail: fail};
}
let text = "ABABDABACDABABCABAB";
let pattern = "ABABCABAB";
let r = kmpSearch(text, pattern);
print("文字：" + text);
print("模式：" + pattern);
print("失敗函數：" + str(r.fail));
print("出現位置：" + str(r.positions));
print("比較次數：" + str(r.comparisons) +
  "（文字長 " + str(len(text)) + "，線性時間）");
let r2 = kmpSearch("aaaaabaaaaa", "aaa");
print("aaaaabaaaaa 中 aaa 出現於：" + str(r2.positions));
let r3 = kmpSearch("kavalan kavalanos kavalan", "kavalan");
print("kavalan 出現於：" + str(r3.positions));`
    },

// ============================================================
// 遊戲
// ============================================================
{
id: 'number-guessing',
title: '猜數字遊戲（策略模擬）',
category: '遊戲',
difficulty: '入門',
description: '非互動示範：二元搜尋策略猜數字，保證 7 次內猜中 1-100。',
source: `// 猜數字：電腦用二元搜尋策略猜，示範每一步
// 用種子 LCG 產生秘密數字，結果可重現
fn makeRng(seed) {
  let state = seed;
  return fn() {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}
fn playGame(secret, limit) {
  let lo = 1;
  let hi = limit;
  let tries = 0;
  print("秘密數字在 1.." + str(limit) + " 之間");
  while (lo <= hi) {
    tries += 1;
    let guess = floor((lo + hi) / 2);
    if (guess == secret) {
      print("第 " + str(tries) + " 次猜 " + str(guess) + "：猜中了！");
      return tries;
    } else if (guess < secret) {
      print("第 " + str(tries) + " 次猜 " + str(guess) + "：太小");
      lo = guess + 1;
    } else {
      print("第 " + str(tries) + " 次猜 " + str(guess) + "：太大");
      hi = guess - 1;
    }
  }
  return tries;
}
let rng = makeRng(2026);
let secret = 1 + floor(rng() * 100);
let tries = playGame(secret, 100);
print("秘密數字是 " + str(secret) + "，共猜 " + str(tries) + " 次");
print("--- 統計：1..100 每個秘密數字需要的次數 ---");
let total = 0;
let worst = 0;
for (let s = 1; s <= 100; s += 1) {
  let lo = 1;
  let hi = 100;
  let t = 0;
  while (true) {
    t += 1;
    let guess = floor((lo + hi) / 2);
    if (guess == s) { break;}
    if (guess < s) { lo = guess + 1;}
    else { hi = guess - 1;}
  }
  total += t;
  if (t > worst) { worst = t;}
}
print("平均 " + str(total / 100) + " 次，最多 " + str(worst) + " 次");`
},
{
id: 'tic-tac-toe-ai',
title: '井字棋 Minimax AI',
category: '遊戲',
difficulty: '挑戰',
description: 'Minimax + alpha-beta 剪枝搜尋棋步，AI 永遠不輸；示範完整對局。',
source: `// 井字棋 AI：Minimax 假設對手也下最佳步
// 棋盤以長度 9 的陣列表示，"" 空格，"X" 玩家，"O" 電腦
let lines = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6]
];
fn winner(board) {
  for (let line of lines) {
    let a = board[line[0]];
    if (a!= "" && a == board[line[1]] && a == board[line[2]]) {
      return a;
    }
  }
  return "";
}
fn isFull(board) {
  for (let cell of board) {
    if (cell == "") { return false;}
  }
  return true;
}
// Minimax + alpha-beta 剪枝：不可能影響結果的分支直接跳過
fn minimax(board, isMaximizing, depth, alpha, beta) {
  let w = winner(board);
  if (w == "O") { return 10 - depth; }
  if (w == "X") { return depth - 10; }
  if (isFull(board)) { return 0; }
  // 先試中心與角，剪枝效果最好
  let order = [4, 0, 2, 6, 8, 1, 3, 5, 7];
  if (isMaximizing) {
    let best = -100;
    for (let i of order) {
      if (board[i] == "") {
        board[i] = "O";
        let score = minimax(board, false, depth + 1, alpha, beta);
        board[i] = "";
        if (score > best) { best = score; }
        if (best > alpha) { alpha = best; }
        if (beta <= alpha) { break; }
      }
    }
    return best;
  } else {
    let best = 100;
    for (let i of order) {
      if (board[i] == "") {
        board[i] = "X";
        let score = minimax(board, true, depth + 1, alpha, beta);
        board[i] = "";
        if (score < best) { best = score; }
        if (best < beta) { beta = best; }
        if (beta <= alpha) { break; }
      }
    }
    return best;
  }
}
fn bestMove(board) {
  let bestScore = -100;
  let move = -1;
  for (let i = 0; i < 9; i += 1) {
    if (board[i] == "") {
      board[i] = "O";
      let score = minimax(board, false, 0, -100, 100);
      board[i] = "";
      if (score > bestScore) {
        bestScore = score;
        move = i;
      }
    }
  }
  return move;
}
fn showBoard(board) {
  for (let r = 0; r < 3; r += 1) {
    let cells = [];
    for (let c = 0; c < 3; c += 1) {
      let v = board[r * 3 + c];
      push(cells, v == ""? ".": v);
    }
    print(" " + join(cells, " | "));
  }
}
// 示範對局：玩家 X 依序下固定位置，電腦 O 用 Minimax 回應
let board = ["", "", "", "", "", "", "", "", ""];
let playerMoves = [0, 8, 6, 2, 4];
for (let move of playerMoves) {
  if (winner(board)!= "" || isFull(board)) { break;}
  if (board[move]!= "") { continue;}
  board[move] = "X";
  print("玩家 X 下位置 " + str(move) + "：");
  showBoard(board);
  if (winner(board)!= "" || isFull(board)) { break;}
  let ai = bestMove(board);
  board[ai] = "O";
  print("電腦 O 下位置 " + str(ai) + "：");
  showBoard(board);
}
let result = winner(board);
if (result == "") {
  print("結果：平手（Minimax AI 不會輸）");
} else {
  print("結果：" + result + " 獲勝");
}`
},
{
id: 'snake-sim',
title: '貪食蛇邏輯模擬',
category: '遊戲',
difficulty: '進階',
description: '非互動模擬貪食蛇移動、吃食物成長與撞牆判定，印出棋盤。',
source: `// 貪食蛇邏輯模擬：固定指令序列，逐步印出棋盤
class Snake {
  init(width, height) {
    this.width = width;
    this.height = height;
    // 蛇身由頭到尾的座標陣列
    this.body = [[5, 3], [4, 3], [3, 3]];
    this.dir = [1, 0];
    this.food = [8, 3];
    this.score = 0;
    this.alive = true;
  }
  setDirection(dx, dy) {
    // 不能直接掉頭
    if (dx == -this.dir[0] && dy == -this.dir[1]) { return;}
    this.dir = [dx, dy];
  }
  step() {
    if (!this.alive) { return;}
    let head = this.body[0];
    let newHead = [head[0] + this.dir[0], head[1] + this.dir[1]];
    // 撞牆
    if (newHead[0] < 0 || newHead[1] < 0 ||
      newHead[0] >= this.width || newHead[1] >= this.height) {
      this.alive = false;
      return;
    }
    // 撞到自己
    for (let part of this.body) {
      if (part[0] == newHead[0] && part[1] == newHead[1]) {
        this.alive = false;
        return;
      }
    }
    unshift(this.body, newHead);
    if (newHead[0] == this.food[0] && newHead[1] == this.food[1]) {
      this.score += 10;
      // 新食物放在固定輪替位置（確定性）
      let spots = [[2, 1], [9, 5], [1, 6], [6, 0]];
      this.food = spots[this.score / 10 % len(spots)];
    } else {
      pop(this.body);
    }
  }
  render() {
    for (let y = 0; y < this.height; y += 1) {
      let line = "";
      for (let x = 0; x < this.width; x += 1) {
        let ch = ".";
        if (x == this.food[0] && y == this.food[1]) { ch = "*";}
        for (let i = 0; i < len(this.body); i += 1) {
          if (this.body[i][0] == x && this.body[i][1] == y) {
            ch = i == 0? "@": "o";
          }
        }
        line += ch;
      }
      print(" " + line);
    }
  }
}
let snake = new Snake(12, 8);
// 指令序列：[dx, dy, 步數]
let script = [
  [1, 0, 3], // 向右吃到第一顆食物
  [0, -1, 2], // 向上
  [-1, 0, 6], // 向左
  [0, 1, 3], // 向下
  [1, 0, 4] // 向右
];
print("初始棋盤（@ 蛇頭，o 蛇身，* 食物）：");
snake.render();
for (let cmd of script) {
  snake.setDirection(cmd[0], cmd[1]);
  for (let i = 0; i < cmd[2]; i += 1) {
    snake.step();
  }
  print("移動後分數 " + str(snake.score) + "，長度 " + str(len(snake.body)) +
    "，存活 " + str(snake.alive) + "：");
  snake.render();
  if (!snake.alive) { break;}
}
print("最終分數：" + str(snake.score));`
},
{
id: 'minesweeper-gen',
title: '踩地雷棋盤產生',
category: '遊戲',
difficulty: '進階',
description: '種子隨機佈雷、計算周圍雷數，並模擬翻開空白區擴散。',
source: `// 踩地雷：佈雷、算數字、翻開擴散（flood fill）
fn makeRng(seed) {
  let state = seed;
  return fn() {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}
let width = 9;
let height = 9;
let mineCount = 10;
let rng = makeRng(12345);
let mines = {};
let placed = 0;
while (placed < mineCount) {
  let x = floor(rng() * width);
  let y = floor(rng() * height);
  let key = str(x) + "," + str(y);
  // 保證左上角 3x3 安全（第一次點擊不爆）
  if (x <= 1 && y <= 1) { continue;}
  if (!has(mines, key)) {
    mines[key] = true;
    placed += 1;
  }
}
fn neighborMines(x, y) {
  let count = 0;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx == 0 && dy == 0) { continue;}
      if (has(mines, str(x + dx) + "," + str(y + dy))) {
        count += 1;
      }
    }
  }
  return count;
}
print("完整棋盤（* 是雷）：");
for (let y = 0; y < height; y += 1) {
  let line = "";
  for (let x = 0; x < width; x += 1) {
    if (has(mines, str(x) + "," + str(y))) {
      line += "* ";
    } else {
      let n = neighborMines(x, y);
      line += (n == 0? ". ": str(n) + " ");
    }
  }
  print(" " + line);
}
// 模擬從 (0,0) 翻開：空白格自動擴散
let revealed = {};
fn reveal(x, y) {
  let key = str(x) + "," + str(y);
  if (x < 0 || y < 0 || x >= width || y >= height) { return;}
  if (has(revealed, key) || has(mines, key)) { return;}
  revealed[key] = true;
  if (neighborMines(x, y) == 0) {
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        reveal(x + dx, y + dy);
      }
    }
  }
}
reveal(0, 0);
print("從 (0,0) 翻開後（# 未翻開）：");
for (let y = 0; y < height; y += 1) {
  let line = "";
  for (let x = 0; x < width; x += 1) {
    if (has(revealed, str(x) + "," + str(y))) {
      let n = neighborMines(x, y);
      line += (n == 0? ". ": str(n) + " ");
    } else {
      line += "# ";
    }
  }
  print(" " + line);
}
print("已翻開 " + str(len(keys(revealed))) + " 格，共 " +
  str(width * height - mineCount) + " 個安全格");`
},
{
id: 'text-adventure',
title: '文字冒險小遊戲',
category: '遊戲',
difficulty: '進階',
description: '房間、物品、背包與指令解析的迷你冒險引擎，固定指令示範。',
source: `// 文字冒險：房間圖 + 背包 + 指令解析（固定指令序列示範）
let rooms = {
  hall: {
    name: "大廳",
    desc: "石造大廳，火把搖曳。北邊有扇門，東邊是走廊。",
    exits: {north: "library", east: "corridor"},
    items: ["火把"]
  },
  library: {
    name: "圖書館",
    desc: "書架高聳，空氣中有紙與灰塵的味道。",
    exits: {south: "hall"},
    items: ["古書", "鑰匙"]
  },
  corridor: {
    name: "走廊",
    desc: "狹長走廊，盡頭是上鎖的寶庫門。",
    exits: {west: "hall", east: "vault"},
    items: []
  },
  vault: {
    name: "寶庫",
    desc: "金光閃閃！寶藏就在眼前。",
    exits: {west: "corridor"},
    items: ["寶藏"]
  }
};
let state = {room: "hall", inventory: [], won: false};
fn look() {
  let room = rooms[state.room];
  print("" + room.desc);
  if (len(room.items) > 0) {
    print(" 這裡有：" + join(room.items, "、"));
  }
  print(" 出口：" + join(keys(room.exits), "、"));
}
fn command(cmd) {
  print("> " + cmd);
  let parts = split(cmd, " ");
  let verb = parts[0];
  let room = rooms[state.room];
  if (verb == "look") {
    look();
  } else if (verb == "go") {
    let dir = parts[1];
    if (!has(room.exits, dir)) {
      print(" 那個方向沒有路。");
      return;
    }
    let target = room.exits[dir];
    if (target == "vault" &&!contains(state.inventory, "鑰匙")) {
      print(" 寶庫門上鎖了，需要鑰匙。");
      return;
    }
    state.room = target;
    look();
  } else if (verb == "take") {
    let item = parts[1];
    if (contains(room.items, item)) {
      remove(room.items, item);
      push(state.inventory, item);
      print(" 撿起了" + item + "。");
      if (item == "寶藏") {
        state.won = true;
        print(" 你找到了寶藏，冒險成功！");
      }
    } else {
      print(" 這裡沒有「" + item + "」。");
    }
  } else if (verb == "inventory") {
    if (len(state.inventory) == 0) {
      print(" 背包是空的。");
    } else {
      print(" 背包：" + join(state.inventory, "、"));
    }
  } else {
    print(" 不懂這個指令。試試 look / go / take / inventory");
  }
}
look();
let script = [
  "take 火把",
  "go east",
  "go east",
  "go west",
  "go north",
  "take 鑰匙",
  "take 古書",
  "inventory",
  "go south",
  "go east",
  "go east",
  "take 寶藏"
];
for (let cmd of script) {
  command(cmd);
}
print("冒險完成：" + str(state.won));`
},
{
id: 'game-2048',
title: '2048 移動邏輯',
category: '遊戲',
difficulty: '挑戰',
description: '滑動合併核心邏輯：壓縮、合併相同數字、四方向移動。',
source: `// 2048 核心：滑動一列時，相同數字相鄰會合併成兩倍
fn slideRow(row) {
  // 先壓縮掉空格
  let tiles = filter(row, fn(v) { return v!= 0;});
  let out = [];
  let gained = 0;
  let i = 0;
  while (i < len(tiles)) {
    if (i + 1 < len(tiles) && tiles[i] == tiles[i + 1]) {
      let merged = tiles[i] * 2;
      push(out, merged);
      gained += merged;
      i += 2; // 合併後跳過兩個
    } else {
      push(out, tiles[i]);
      i += 1;
    }
  }
  while (len(out) < 4) { push(out, 0);}
  return {row: out, gained: gained};
}
fn showBoard(board) {
  for (let row of board) {
    let cells = [];
    for (let v of row) {
      let s = v == 0? ".": str(v);
      while (len(s) < 5) { s = " " + s;}
      push(cells, s);
    }
    print(" " + join(cells, ""));
  }
}
fn moveLeft(board) {
  let total = 0;
  let out = [];
  for (let row of board) {
    let r = slideRow(row);
    push(out, r.row);
    total += r.gained;
  }
  return {board: out, gained: total};
}
fn moveRight(board) {
  let total = 0;
  let out = [];
  for (let row of board) {
    let r = slideRow(reverse(row));
    push(out, reverse(r.row));
    total += r.gained;
  }
  return {board: out, gained: total};
}
fn transpose(board) {
  let out = [];
  for (let c = 0; c < 4; c += 1) {
    let row = [];
    for (let r = 0; r < 4; r += 1) {
      push(row, board[r][c]);
    }
    push(out, row);
  }
  return out;
}
fn moveUp(board) {
  let r = moveLeft(transpose(board));
  return {board: transpose(r.board), gained: r.gained};
}
fn moveDown(board) {
  let r = moveRight(transpose(board));
  return {board: transpose(r.board), gained: r.gained};
}
let board = [
  [2, 2, 4, 0],
  [0, 4, 4, 8],
  [2, 0, 2, 2],
  [16, 16, 8, 8]
];
print("初始棋盤：");
showBoard(board);
let left = moveLeft(board);
print("向左滑（得分 +" + str(left.gained) + "）：");
showBoard(left.board);
let up = moveUp(board);
print("向上滑（得分 +" + str(up.gained) + "）：");
showBoard(up.board);
let down = moveDown(board);
print("向下滑（得分 +" + str(down.gained) + "）：");
showBoard(down.board);
print("單列測試 [2,2,2,2] 向左：" + str(slideRow([2, 2, 2, 2]).row));
print("單列測試 [4,4,8,8] 向左：" + str(slideRow([4, 4, 8, 8]).row));`
},
{
id: 'game-of-life',
title: '康威生命遊戲',
category: '遊戲',
difficulty: '進階',
description: '細胞自動機：滑翔機圖案演化數代，規則簡單卻變化無窮。',
source: `// 康威生命遊戲：活細胞鄰居 2-3 存活，死細胞鄰居恰 3 誕生
let width = 20;
let height = 12;
fn makeGrid() {
  let grid = [];
  for (let y = 0; y < height; y += 1) {
    let row = [];
    for (let x = 0; x < width; x += 1) { push(row, 0);}
    push(grid, row);
  }
  return grid;
}
fn setCells(grid, cells) {
  for (let c of cells) {
    grid[c[1]][c[0]] = 1;
  }
}
fn nextGeneration(grid) {
  let next = makeGrid();
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let neighbors = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx == 0 && dy == 0) { continue;}
          let nx = (x + dx + width) % width; // 環面邊界
          let ny = (y + dy + height) % height;
          neighbors += grid[ny][nx];
        }
      }
      if (grid[y][x] == 1) {
        next[y][x] = (neighbors == 2 || neighbors == 3)? 1: 0;
      } else {
        next[y][x] = neighbors == 3? 1: 0;
      }
    }
  }
  return next;
}
fn showGrid(grid, gen) {
  let alive = 0;
  print("--- 第 " + str(gen) + " 代 ---");
  for (let row of grid) {
    let line = "";
    for (let cell of row) {
      line += cell == 1? "#": ".";
      alive += cell;
    }
    print(" " + line);
  }
  print(" 活細胞：" + str(alive));
}
let grid = makeGrid();
// 滑翔機（glider）：會斜向移動的圖案
setCells(grid, [[1, 0], [2, 1], [0, 2], [1, 2], [2, 2]]);
// 閃爍器（blinker）：週期 2 振盪
setCells(grid, [[14, 5], [15, 5], [16, 5]]);
// 方塊（block）：靜止圖案
setCells(grid, [[16, 9], [17, 9], [16, 10], [17, 10]]);
showGrid(grid, 0);
for (let gen = 1; gen <= 4; gen += 1) {
  grid = nextGeneration(grid);
  showGrid(grid, gen);
}
print("滑翔機每 4 代往右下移動一格，永遠飛行");`
},

    // ============================================================
    // 系統
    // ============================================================
    {
      id: 'mini-shell',
      title: '迷你 Shell 指令模擬',
      category: '系統',
      difficulty: '挑戰',
      description: '虛擬檔案系統 + 指令解析：ls、cd、cat、echo、mkdir、rm。',
      source: `// 迷你 Shell：在記憶體裡模擬檔案系統與指令
class MiniShell {
  init() {
    this.cwd = "/home/user";
    // 檔案系統：路徑 -> 內容（目錄以結尾 / 標記）
    this.files = {
      "/home/user/readme.txt": "歡迎來到 WhiskyBoss OS！",
      "/home/user/notes.txt": "記得買威士忌（未滿十八歲禁止飲酒）",
      "/home/user/docs/": "",
      "/home/user/docs/plan.txt": "第一步：征服世界"
    };
  }
  resolve(path) {
    if (starts_with(path, "/")) { return path; }
    return this.cwd + "/" + path;
  }
  ls() {
    let names = [];
    let prefix = this.cwd + "/";
    for (let path of keys(this.files)) {
      if (starts_with(path, prefix)) {
        let rest = substr(path, len(prefix));
        // 只顯示這一層
        let slash = index_of(rest, "/");
        if (slash == -1) {
          push(names, rest);
        } else if (slash == len(rest) - 1) {
          push(names, rest);
        }
      }
    }
    return sort(names);
  }
  exec(line) {
    print(this.cwd + " $ " + line);
    let parts = split(line, " ");
    let cmd = parts[0];
    let arg = len(parts) > 1 ? parts[1] : "";
    if (cmd == "pwd") {
      print(this.cwd);
    } else if (cmd == "ls") {
      for (let name of this.ls()) { print("  " + name); }
    } else if (cmd == "cat") {
      let path = this.resolve(arg);
      if (has(this.files, path)) {
        print(this.files[path]);
      } else {
        print("cat: " + arg + ": 沒有這個檔案");
      }
    } else if (cmd == "echo") {
      print(join(slice(parts, 1), " "));
    } else if (cmd == "cd") {
      let target = arg == ".." ? "/home/user" : this.resolve(arg);
      if (has(this.files, target + "/") || target == "/home/user") {
        this.cwd = target;
      } else {
        print("cd: " + arg + ": 沒有這個目錄");
      }
    } else if (cmd == "mkdir") {
      this.files[this.resolve(arg) + "/"] = "";
      print("已建立目錄 " + arg);
    } else if (cmd == "touch") {
      this.files[this.resolve(arg)] = "";
      print("已建立檔案 " + arg);
    } else if (cmd == "rm") {
      let path = this.resolve(arg);
      if (remove(this.files, path)) {
        print("已刪除 " + arg);
      } else {
        print("rm: " + arg + ": 沒有這個檔案");
      }
    } else if (cmd == "help") {
      print("可用指令：pwd ls cd cat echo mkdir touch rm help");
    } else {
      print("找不到指令：" + cmd + "（輸入 help 看說明）");
    }
  }
}
let shell = new MiniShell();
let script = [
  "pwd",
  "ls",
  "cat readme.txt",
  "echo 你好 世界",
  "cd docs",
  "ls",
  "cat plan.txt",
  "cd ..",
  "mkdir projects",
  "touch projects/main.kv",
  "ls",
  "rm notes.txt",
  "ls",
  "cat nothere.txt",
  "foobar"
];
for (let line of script) {
  shell.exec(line);
}`
    },
    {
      id: 'bank-account',
      title: '銀行帳戶系統',
      category: '系統',
      difficulty: '進階',
      description: '類別繼承：一般帳戶與儲蓄帳戶（利息），含交易紀錄與例外處理。',
      source: `// 銀行帳戶：繼承、封裝與例外處理（示意程式，非金融建議）
class BankAccount {
  init(owner, balance) {
    this.owner = owner;
    this.balance = balance;
    this.history = [];
    this.record("開戶", balance);
  }
  record(action, amount) {
    push(this.history, {
      action: action,
      amount: amount,
      balance: this.balance
    });
  }
  deposit(amount) {
    if (amount <= 0) { throw "存款金額必須為正數"; }
    this.balance += amount;
    this.record("存款", amount);
    return this.balance;
  }
  withdraw(amount) {
    if (amount <= 0) { throw "提款金額必須為正數"; }
    if (amount > this.balance) {
      throw "餘額不足：目前 " + str(this.balance) + "，想提 " + str(amount);
    }
    this.balance -= amount;
    this.record("提款", -amount);
    return this.balance;
  }
  transferTo(other, amount) {
    this.withdraw(amount);
    other.deposit(amount);
    print(this.owner + " 轉帳 " + str(amount) + " 給 " + other.owner);
  }
  statement() {
    print("=== " + this.owner + " 的對帳單 ===");
    for (let entry of this.history) {
      print("  " + entry.action + " " + str(entry.amount) +
        "，餘額 " + str(entry.balance));
    }
  }
}
class SavingsAccount extends BankAccount {
  init(owner, balance, rate) {
    super(owner, balance);
    this.rate = rate;
  }
  applyInterest() {
    let interest = floor(this.balance * this.rate);
    this.balance += interest;
    this.record("利息", interest);
    print(this.owner + " 獲得利息 " + str(interest));
    return interest;
  }
}
let alice = new SavingsAccount("Alice", 10000, 0.02);
let bob = new BankAccount("Bob", 500);
alice.deposit(2000);
alice.withdraw(1500);
alice.transferTo(bob, 1000);
alice.applyInterest();
try {
  bob.withdraw(99999);
} catch (e) {
  print("提款失敗：" + e);
}
try {
  alice.deposit(-100);
} catch (e) {
  print("存款失敗：" + e);
}
alice.statement();
bob.statement();
print("Alice 餘額：" + str(alice.balance) + "，Bob 餘額：" + str(bob.balance));`
    },
    {
      id: 'library-system',
      title: '圖書館借還書系統',
      category: '系統',
      difficulty: '進階',
      description: '書籍、會員、借閱紀錄與逾期罰款計算的物件模型。',
      source: `// 圖書館系統：書、會員、借閱與逾期罰款
class Book {
  init(isbn, title, author) {
    this.isbn = isbn;
    this.title = title;
    this.author = author;
    this.borrower = nil;
    this.dueDay = 0;
  }
  isAvailable() { return this.borrower == nil; }
}
class Library {
  init() {
    this.books = {};
    this.members = {};
    this.today = 0;
  }
  addBook(book) {
    this.books[book.isbn] = book;
    print("上架：《" + book.title + "》" + book.author);
  }
  addMember(id, name) {
    this.members[id] = {name: name, borrowed: []};
    print("新會員：" + name + "（" + id + "）");
  }
  borrow(memberId, isbn) {
    let book = this.books[isbn];
    let member = this.members[memberId];
    if (book == nil) { throw "查無此書：" + isbn; }
    if (member == nil) { throw "查無此會員：" + memberId; }
    if (!book.isAvailable()) {
      throw "《" + book.title + "》已被 " + book.borrower + " 借走";
    }
    if (len(member.borrowed) >= 3) {
      throw member.name + " 已達借閱上限 3 本";
    }
    book.borrower = member.name;
    book.dueDay = this.today + 14;
    push(member.borrowed, isbn);
    print(member.name + " 借走《" + book.title + "》，第 " +
      str(book.dueDay) + " 天到期");
  }
  returnBook(isbn) {
    let book = this.books[isbn];
    if (book == nil || book.isAvailable()) {
      throw "這本書不在借閱中：" + isbn;
    }
    let overdue = this.today - book.dueDay;
    let fine = overdue > 0 ? overdue * 5 : 0;
    print(book.borrower + " 歸還《" + book.title + "》" +
      (fine > 0 ? "，逾期 " + str(overdue) + " 天，罰款 " + str(fine) + " 元" : "，準時歸還"));
    book.borrower = nil;
    return fine;
  }
  catalog() {
    print("--- 館藏狀態（第 " + str(this.today) + " 天）---");
    for (let isbn of sort(keys(this.books))) {
      let book = this.books[isbn];
      let status = book.isAvailable() ? "可借" :
        "已借出（" + book.borrower + "，第 " + str(book.dueDay) + " 天到期）";
      print("  《" + book.title + "》" + status);
    }
  }
}
let lib = new Library();
lib.addBook(new Book("978-1", "程式設計入門", "王小明"));
lib.addBook(new Book("978-2", "演算法圖鑑", "李小華"));
lib.addBook(new Book("978-3", "威士忌品飲指南", "陳大文"));
lib.addMember("M001", "阿哲");
lib.addMember("M002", "小芬");
lib.borrow("M001", "978-1");
lib.borrow("M002", "978-3");
try {
  lib.borrow("M002", "978-1");
} catch (e) {
  print("借閱失敗：" + e);
}
lib.today = 20;
lib.catalog();
let fine = lib.returnBook("978-1");
print("罰款總計：" + str(fine) + " 元");
lib.returnBook("978-3");
lib.catalog();`
    },
    {
      id: 'todo-app',
      title: '待辦事項邏輯',
      category: '系統',
      difficulty: '入門',
      description: 'Todo 清單的新增、完成、優先級排序、篩選與 JSON 匯出。',
      source: `// 待辦事項：狀態管理邏輯（無 UI 純邏輯版）
class TodoApp {
  init() {
    this.todos = [];
    this.nextId = 1;
  }
  add(title, priority) {
    let todo = {
      id: this.nextId,
      title: title,
      priority: priority,
      done: false
    };
    this.nextId += 1;
    push(this.todos, todo);
    print("新增 #" + str(todo.id) + " [" + priority + "] " + title);
    return todo.id;
  }
  complete(id) {
    for (let todo of this.todos) {
      if (todo.id == id) {
        todo.done = true;
        print("完成 #" + str(id) + " " + todo.title);
        return true;
      }
    }
    print("找不到 #" + str(id));
    return false;
  }
  remove(id) {
    let before = len(this.todos);
    this.todos = filter(this.todos, fn(t) { return t.id != id; });
    if (len(this.todos) < before) {
      print("刪除 #" + str(id));
      return true;
    }
    return false;
  }
  list(filterName) {
    let items = this.todos;
    if (filterName == "active") {
      items = filter(items, fn(t) { return !t.done; });
    } else if (filterName == "done") {
      items = filter(items, fn(t) { return t.done; });
    }
    // 依優先級排序：high > medium > low
    let rank = {high: 0, medium: 1, low: 2};
    items = sort(items, fn(a, b) { return rank[a.priority] - rank[b.priority]; });
    print("--- " + filterName + "（" + str(len(items)) + " 項）---");
    for (let todo of items) {
      let box = todo.done ? "[x]" : "[ ]";
      print("  " + box + " #" + str(todo.id) + " [" +
        todo.priority + "] " + todo.title);
    }
    return items;
  }
  stats() {
    let done = len(filter(this.todos, fn(t) { return t.done; }));
    let total = len(this.todos);
    let pct = total == 0 ? 0 : floor(done * 100 / total);
    print("進度：" + str(done) + "/" + str(total) + "（" + str(pct) + "%）");
  }
}
let app = new TodoApp();
app.add("寫 WhiskyBoss Lang 範例", "high");
app.add("買咖啡豆", "low");
app.add("回覆 email", "medium");
app.add("運動 30 分鐘", "medium");
app.add("修 bug", "high");
app.complete(2);
app.complete(5);
app.list("all");
app.list("active");
app.stats();
app.remove(3);
app.list("done");
print("JSON 匯出：" + json_stringify(app.todos));`
    },
    {
      id: 'csv-analyzer',
      title: 'CSV 資料分析',
      category: '系統',
      difficulty: '進階',
      description: '解析 CSV 文字、依欄位分組彙總並產生報表。',
      source: `// CSV 分析：銷售資料分組彙總（示意資料）
let csv = "date,product,category,quantity,price\\n" +
  "2026-12-01,威士忌,酒類,3,1200\\n" +
  "2026-12-01,咖啡豆,食品,5,450\\n" +
  "2026-12-02,威士忌,酒類,2,1200\\n" +
  "2026-12-02,巧克力,食品,10,120\\n" +
  "2026-12-03,紅酒,酒類,4,800\\n" +
  "2026-12-03,咖啡豆,食品,3,450\\n" +
  "2026-12-03,起司,食品,6,300";
fn parseCsv(text) {
  let lines = split(text, "\\n");
  let headers = split(lines[0], ",");
  let rows = [];
  for (let i = 1; i < len(lines); i += 1) {
    let cells = split(lines[i], ",");
    let row = {};
    for (let j = 0; j < len(headers); j += 1) {
      row[headers[j]] = cells[j];
    }
    push(rows, row);
  }
  return rows;
}
let rows = parseCsv(csv);
print("共 " + str(len(rows)) + " 筆銷售紀錄");
// 依類別彙總
let byCategory = {};
let totalRevenue = 0;
for (let row of rows) {
  let revenue = num(row.quantity) * num(row.price);
  totalRevenue += revenue;
  if (!has(byCategory, row.category)) {
    byCategory[row.category] = {revenue: 0, quantity: 0, orders: 0};
  }
  let agg = byCategory[row.category];
  agg.revenue += revenue;
  agg.quantity += num(row.quantity);
  agg.orders += 1;
}
print("總營收：" + str(totalRevenue));
for (let cat of sort(keys(byCategory))) {
  let agg = byCategory[cat];
  let share = floor(agg.revenue * 100 / totalRevenue);
  print("  " + cat + "：營收 " + str(agg.revenue) + "（" + str(share) +
    "%），銷量 " + str(agg.quantity) + "，訂單 " + str(agg.orders) + " 筆");
}
// 依產品排行
let byProduct = {};
for (let row of rows) {
  let revenue = num(row.quantity) * num(row.price);
  byProduct[row.product] = get_or(byProduct, row.product, 0) + revenue;
}
let ranked = sort(entries(byProduct), fn(a, b) { return b[1] - a[1]; });
print("產品營收排行：");
for (let pair of ranked) {
  print("  " + pair[0] + "：" + str(pair[1]));
}
print("（酒類產品未滿十八歲禁止飲酒）");`
    },
    {
      id: 'grade-book',
      title: '學生成績系統',
      category: '系統',
      difficulty: '入門',
      description: '成績登錄、等第換算、班級排名與科目平均。',
      source: `// 成績系統：等第、排名與科目統計
let students = [
  {name: "阿明", scores: {國文: 85, 英文: 92, 數學: 78}},
  {name: "小華", scores: {國文: 90, 英文: 88, 數學: 95}},
  {name: "阿哲", scores: {國文: 72, 英文: 65, 數學: 80}},
  {name: "小芬", scores: {國文: 95, 英文: 97, 數學: 91}},
  {name: "大雄", scores: {國文: 60, 英文: 58, 數學: 64}}
];
fn gradeOf(score) {
  if (score >= 90) { return "A"; }
  if (score >= 80) { return "B"; }
  if (score >= 70) { return "C"; }
  if (score >= 60) { return "D"; }
  return "F";
}
fn averageOf(student) {
  let total = 0;
  let subjects = keys(student.scores);
  for (let subject of subjects) {
    total += student.scores[subject];
  }
  return total / len(subjects);
}
// 排名
let ranked = sort(students, fn(a, b) {
  return averageOf(b) - averageOf(a);
});
print("=== 班級排名 ===");
for (let i = 0; i < len(ranked); i += 1) {
  let s = ranked[i];
  let avg = averageOf(s);
  print("第 " + str(i + 1) + " 名 " + s.name + "：平均 " +
    str(round(avg * 10) / 10) + "（" + gradeOf(avg) + "）");
}
// 科目平均
print("=== 科目平均 ===");
let subjects = ["國文", "英文", "數學"];
for (let subject of subjects) {
  let total = 0;
  let best = nil;
  let bestScore = -1;
  for (let s of students) {
    total += s.scores[subject];
    if (s.scores[subject] > bestScore) {
      bestScore = s.scores[subject];
      best = s.name;
    }
  }
  print(subject + " 平均 " + str(total / len(students)) +
    "，最高分 " + best + " " + str(bestScore));
}
// 不及格名單
print("=== 需要輔導（任一科 < 60）===");
for (let s of students) {
  for (let subject of subjects) {
    if (s.scores[subject] < 60) {
      print("  " + s.name + " " + subject + " " + str(s.scores[subject]));
    }
  }
}`
    },
    {
      id: 'inventory',
      title: '庫存管理系統',
      category: '系統',
      difficulty: '進階',
      description: '進出貨、庫存警示、庫存總值與暢銷排行。',
      source: `// 庫存管理：進貨、出貨、低庫存警示
class Inventory {
  init() {
    this.products = {};
  }
  addProduct(sku, name, price, stock) {
    this.products[sku] = {
      name: name, price: price, stock: stock, sold: 0
    };
    print("建檔 " + sku + " " + name + "，單價 " + str(price) +
      "，庫存 " + str(stock));
  }
  restock(sku, qty) {
    let p = this.products[sku];
    if (p == nil) { throw "查無商品：" + sku; }
    p.stock += qty;
    print("進貨 " + p.name + " +" + str(qty) + "，庫存 " + str(p.stock));
  }
  sell(sku, qty) {
    let p = this.products[sku];
    if (p == nil) { throw "查無商品：" + sku; }
    if (p.stock < qty) {
      throw p.name + " 庫存不足：剩 " + str(p.stock) + "，想賣 " + str(qty);
    }
    p.stock -= qty;
    p.sold += qty;
    print("售出 " + p.name + " x" + str(qty) + "，金額 " +
      str(p.price * qty) + "，庫存 " + str(p.stock));
    if (p.stock <= 5) {
      print("  警示：" + p.name + " 庫存偏低（" + str(p.stock) + "）");
    }
  }
  totalValue() {
    let total = 0;
    for (let sku of keys(this.products)) {
      let p = this.products[sku];
      total += p.price * p.stock;
    }
    return total;
  }
  report() {
    print("--- 庫存報表 ---");
    let skus = sort(keys(this.products), fn(a, b) {
      return this.products[b].sold - this.products[a].sold;
    });
    for (let sku of skus) {
      let p = this.products[sku];
      print("  " + sku + " " + p.name + "：庫存 " + str(p.stock) +
        "，已售 " + str(p.sold) + "，庫存值 " + str(p.price * p.stock));
    }
    print("庫存總值：" + str(this.totalValue()));
  }
}
let inv = new Inventory();
inv.addProduct("W001", "單一麥芽威士忌", 1800, 24);
inv.addProduct("C001", "咖啡豆 1kg", 450, 50);
inv.addProduct("T001", "高山茶", 900, 12);
inv.sell("W001", 3);
inv.sell("C001", 20);
inv.sell("T001", 8);
try {
  inv.sell("T001", 100);
} catch (e) {
  print("出貨失敗：" + e);
}
inv.restock("T001", 30);
inv.report();
print("（酒類商品未滿十八歲禁止飲酒）");`
    },

    // ============================================================
    // 函數式
    // ============================================================
    {
      id: 'map-filter-reduce',
      title: '從零實作 map/filter/reduce',
      category: '函數式',
      difficulty: '進階',
      description: '不用內建函數，自己寫高階函數並串接成資料處理管線。',
      source: `// 高階函數：函數是值，可以當參數傳遞
fn myMap(xs, f) {
  let out = [];
  for (let i = 0; i < len(xs); i += 1) {
    push(out, f(xs[i]));
  }
  return out;
}
fn myFilter(xs, pred) {
  let out = [];
  for (let x of xs) {
    if (pred(x)) { push(out, x); }
  }
  return out;
}
fn myReduce(xs, f, initial) {
  let acc = initial;
  for (let x of xs) {
    acc = f(acc, x);
  }
  return acc;
}
let nums = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
print("原始：" + str(nums));
print("map 平方：" + str(myMap(nums, fn(x) { return x * x; })));
print("filter 偶數：" + str(myFilter(nums, fn(x) { return x % 2 == 0; })));
print("reduce 總和：" + str(myReduce(nums, fn(a, b) { return a + b; }, 0)));
print("reduce 乘積：" + str(myReduce([1, 2, 3, 4, 5], fn(a, b) { return a * b; }, 1)));
// 管線：偶數 -> 平方 -> 總和
let pipeline = myReduce(
  myMap(
    myFilter(nums, fn(x) { return x % 2 == 0; }),
    fn(x) { return x * x; }),
  fn(a, b) { return a + b; }, 0);
print("偶數平方和：" + str(pipeline));
// reduce 也能組裝出 map 與 filter 的效果
let doubled = myReduce(nums, fn(acc, x) {
    push(acc, x * 2);
    return acc;
  }, []);
print("用 reduce 做 map：" + str(doubled));
// 實際應用：訂單金額統計
let orders = [
  {item: "書", price: 300, qty: 2},
  {item: "筆", price: 50, qty: 10},
  {item: "包", price: 1200, qty: 1}
];
let amounts = myMap(orders, fn(o) { return o.price * o.qty; });
print("各訂單金額：" + str(amounts));
print("總金額：" + str(myReduce(amounts, fn(a, b) { return a + b; }, 0)));`
    },
    {
      id: 'curry',
      title: '柯里化 Curry 與部分套用',
      category: '函數式',
      difficulty: '進階',
      description: '把多參數函數拆成一連串單參數函數，產生專用函數。',
      source: `// Curry：f(a, b) 變成 f(a)(b)，先固定部分參數
fn curry2(f) {
  return fn(a) {
    return fn(b) {
      return f(a, b);
    };
  };
}
fn add(a, b) { return a + b; }
let curriedAdd = curry2(add);
let add5 = curriedAdd(5);
print("add5(10) = " + str(add5(10)));
print("add5(100) = " + str(add5(100)));
print("curriedAdd(3)(4) = " + str(curriedAdd(3)(4)));
// 產生專用比較函數
fn greaterThan(threshold, x) { return x > threshold; }
let greaterThan10 = curry2(greaterThan)(10);
let nums = [3, 15, 7, 22, 9, 30];
print("大於 10 的數：" + str(filter(nums, greaterThan10)));
// 折扣計算器工廠
fn discount(rate, price) { return price * (1 - rate); }
let tenPercentOff = curry2(discount)(0.1);
let halfPrice = curry2(discount)(0.5);
print("原價 1000，九折 " + str(tenPercentOff(1000)) +
  "，五折 " + str(halfPrice(1000)));
// 三參數柯里化
fn curry3(f) {
  return fn(a) {
    return fn(b) {
      return fn(c) {
        return f(a, b, c);
      };
    };
  };
}
fn formatDate(y, m, d) {
  return str(y) + "-" + str(m) + "-" + str(d);
}
let in2026 = curry3(formatDate)(2026);
let in2026Dec = in2026(12);
print("日期：" + in2026Dec(15) + "、" + in2026Dec(25));
// 部分套用：固定稅率
fn withTax(rate, price) { return price * (1 + rate); }
let taiwanTax = curry2(withTax)(0.05);
print("含稅價（5%）：1000 -> " + str(taiwanTax(1000)));`
    },
    {
      id: 'compose',
      title: '函數組合 Compose 與 Pipe',
      category: '函數式',
      difficulty: '進階',
      description: '把小函數拼成處理管線，compose 右至左、pipe 左至右。',
      source: `// 函數組合：compose(f, g)(x) = f(g(x))
fn compose(f, g) {
  return fn(x) { return f(g(x)); };
}
fn pipe(f, g) {
  return fn(x) { return g(f(x)); };
}
fn double(x) { return x * 2; }
fn increment(x) { return x + 1; }
fn square(x) { return x * x; }
let doubleThenInc = pipe(double, increment);
let incThenDouble = compose(double, increment);
print("pipe(double, inc)(5) = " + str(doubleThenInc(5)) + "（先乘2再加1）");
print("compose(double, inc)(5) = " + str(incThenDouble(5)) + "（先加1再乘2）");
// 多函數 pipe：依序套用任意多個函數
fn pipeAll(fns) {
  return fn(x) {
    let result = x;
    for (let f of fns) {
      result = f(result);
    }
    return result;
  };
}
let transform = pipeAll([increment, double, square]);
print("(5+1)*2 再平方 = " + str(transform(5)));
// 字串處理管線
fn trimLower(s) { return lower(trim(s)); }
fn exclaim(s) { return s + "!"; }
fn shout(s) { return upper(s); }
let greet = pipeAll([trimLower, exclaim, shout]);
print(greet("  hello kavalan  "));
// 資料清洗管線：字串 -> 數字 -> 加稅 -> 四捨五入
let pricePipeline = pipeAll([
    fn(s) { return num(s); },
    fn(p) { return p * 1.05; },
    fn(p) { return round(p); }
  ]);
print("價格字串 999 含稅四捨五入：" + str(pricePipeline("999")));
print("價格字串 250 含稅四捨五入：" + str(pricePipeline("250")));`
    },
    {
      id: 'y-combinator',
      title: 'Y 組合子：匿名遞迴',
      category: '函數式',
      difficulty: '挑戰',
      description: '不用函數名字也能遞迴：Y 組合子把自己傳給自己。',
      source: `// Y 組合子：讓匿名函數也能遞迴呼叫自己
// 一般寫法需要名字：fn fact(n) { ... fact(n-1) ... }
// Y 組合子把「遞迴能力」當參數傳進去
fn Y(f) {
  // 嚴格求值語言需要 eta 展開避免無限展開
  let g = fn(x) {
    return f(fn(v) { return x(x)(v); });
  };
  return g(g);
}
// 階乘：只接收 self，不引用自己的名字
let factorial = Y(fn(self) {
    return fn(n) {
      if (n <= 1) { return 1; }
      return n * self(n - 1);
    };
  });
print("factorial(5) = " + str(factorial(5)));
print("factorial(10) = " + str(factorial(10)));
// 費氏數列
let fib = Y(fn(self) {
    return fn(n) {
      if (n < 2) { return n; }
      return self(n - 1) + self(n - 2);
    };
  });
let seq = [];
for (let i = 0; i <= 12; i += 1) { push(seq, fib(i)); }
print("fib(0..12) = " + str(seq));
// 串列長度（遞迴版）
let listLength = Y(fn(self) {
    return fn(xs) {
      if (len(xs) == 0) { return 0; }
      return 1 + self(slice(xs, 1));
    };
  });
print("listLength([10,20,30,40]) = " + str(listLength([10, 20, 30, 40])));
// 串列總和
let listSum = Y(fn(self) {
    return fn(xs) {
      if (len(xs) == 0) { return 0; }
      return xs[0] + self(slice(xs, 1));
    };
  });
print("listSum([1,2,3,4,5]) = " + str(listSum([1, 2, 3, 4, 5])));`
    },
    {
      id: 'memoize',
      title: 'Memoize 記憶化裝飾器',
      category: '函數式',
      difficulty: '進階',
      description: '通用記憶化包裝器：任何純函數都能自動快取結果。',
      source: `// Memoize：包裝函數，相同參數直接回傳快取
fn memoize(f) {
  let cache = {};
  let hits = 0;
  let misses = 0;
  let wrapped = fn(n) {
    let key = str(n);
    if (has(cache, key)) {
      hits += 1;
      return cache[key];
    }
    misses += 1;
    let result = f(n);
    cache[key] = result;
    return result;
  };
  // 附上統計查詢（用 Map 包裝回傳）
  return {
    fn: wrapped,
    stats: fn() {
      return {hits: hits, misses: misses, size: len(keys(cache))};
    }
  };
}
// 模擬昂貴計算
fn expensiveSquare(n) {
  let total = 0;
  for (let i = 0; i < n; i += 1) {
    total += n;
  }
  return total;
}
let memoSquare = memoize(expensiveSquare);
for (let n of [10, 20, 10, 30, 20, 10]) {
  print("square(" + str(n) + ") = " + str(memoSquare.fn(n)));
}
let stats = memoSquare.stats();
print("快取命中 " + str(stats.hits) + " 次，未命中 " +
  str(stats.misses) + " 次，快取大小 " + str(stats.size));
// 遞迴函數的記憶化需要讓遞迴呼叫也走快取：用可變參照
let fibRef = {fn: nil};
fn fibSlow(n) {
  if (n < 2) { return n; }
  return fibRef.fn(n - 1) + fibRef.fn(n - 2);
}
let memoFib = memoize(fibSlow);
fibRef.fn = memoFib.fn;
print("memoized fib(40) = " + str(memoFib.fn(40)));
let fibStats = memoFib.stats();
print("fib 快取：未命中 " + str(fibStats.misses) +
  " 次（每種 n 只算一次），命中 " + str(fibStats.hits) + " 次");`
    },
    {
      id: 'lazy-sequence',
      title: '惰性序列與產生器',
      category: '函數式',
      difficulty: '挑戰',
      description: '用閉包做無限序列產生器，需要時才算下一個值。',
      source: `// 惰性序列：無限長也沒關係，用多少算多少
// 產生器是回傳下一個值的閉包
fn naturalsFrom(start) {
  let current = start;
  return fn() {
    let value = current;
    current += 1;
    return value;
  };
}
fn take(gen, n) {
  let out = [];
  for (let i = 0; i < n; i += 1) {
    push(out, gen());
  }
  return out;
}
let naturals = naturalsFrom(1);
print("自然數前 10 個：" + str(take(naturals, 10)));
print("接著 5 個：" + str(take(naturals, 5)) + "（狀態保留）");
// 惰性 map：包裝產生器
fn mapGen(gen, f) {
  return fn() { return f(gen()); };
}
let squares = mapGen(naturalsFrom(1), fn(x) { return x * x; });
print("平方數前 8 個：" + str(take(squares, 8)));
// 惰性 filter：跳過不符合的值
fn filterGen(gen, pred) {
  return fn() {
    while (true) {
      let value = gen();
      if (pred(value)) { return value; }
    }
  };
}
let evens = filterGen(naturalsFrom(1), fn(x) { return x % 2 == 0; });
print("偶數前 6 個：" + str(take(evens, 6)));
// 費氏產生器：狀態是相鄰兩項
fn fibGen() {
  let a = 0;
  let b = 1;
  return fn() {
    let value = a;
    let next = a + b;
    a = b;
    b = next;
    return value;
  };
}
print("費氏數前 12 個：" + str(take(fibGen(), 12)));
// 質數產生器（試除檢查）
fn isPrime(n) {
  if (n < 2) { return false; }
  let p = 2;
  while (p * p <= n) {
    if (n % p == 0) { return false; }
    p += 1;
  }
  return true;
}
let primes = filterGen(naturalsFrom(2), isPrime);
print("質數前 15 個：" + str(take(primes, 15)));`
    }
  ];

  // ============================================================
  // 程式庫 API
  // ============================================================

  var CATEGORIES = ['演算法', '資料結構', '數學', '字串', '遊戲', '系統', '函數式'];

  function cloneExample(ex) {
    return {
      id: ex.id,
      title: ex.title,
      category: ex.category,
      difficulty: ex.difficulty,
      description: ex.description,
      source: ex.source
    };
  }

  // list(category?)：全部範例（淺複本），可選擇只列某分類。
  function list(category) {
    var out = [];
    for (var i = 0; i < EXAMPLES.length; i++) {
      if (!category || EXAMPLES[i].category === category) {
        out.push(cloneExample(EXAMPLES[i]));
      }
    }
    return out;
  }

  // byCategory()：{分類: [範例...]}，分類順序固定。
  function byCategory() {
    var grouped = {};
    CATEGORIES.forEach(function (cat) { grouped[cat] = []; });
    EXAMPLES.forEach(function (ex) {
      if (!grouped[ex.category]) grouped[ex.category] = [];
      grouped[ex.category].push(cloneExample(ex));
    });
    return grouped;
  }

  function categories() {
    return CATEGORIES.slice();
  }

  function get(id) {
    for (var i = 0; i < EXAMPLES.length; i++) {
      if (EXAMPLES[i].id === id) return cloneExample(EXAMPLES[i]);
    }
    return null;
  }

  // search(query)：在 id / 標題 / 分類 / 說明 / 原始碼中做不分大小寫搜尋。
  function search(query) {
    var q = String(query == null ? '' : query).trim().toLowerCase();
    if (!q) return list();
    var out = [];
    EXAMPLES.forEach(function (ex) {
      var haystack = (ex.id + ' ' + ex.title + ' ' + ex.category + ' ' +
        ex.difficulty + ' ' + ex.description + ' ' + ex.source).toLowerCase();
      if (haystack.indexOf(q) !== -1) out.push(cloneExample(ex));
    });
    return out;
  }

  function countByCategory() {
    var counts = {};
    CATEGORIES.forEach(function (cat) { counts[cat] = 0; });
    EXAMPLES.forEach(function (ex) {
      counts[ex.category] = (counts[ex.category] || 0) + 1;
    });
    return counts;
  }

  // runExample(id, opts?)：經 KOS.lang.run 執行；lang 不存在時回傳錯誤物件而非拋出。
  function runExample(id, opts) {
    var ex = get(id);
    if (!ex) {
      return { ok: false, id: id, output: [], error: { message: '找不到範例：' + id } };
    }
    if (!KOS.lang || typeof KOS.lang.run !== 'function') {
      return { ok: false, id: id, output: [], error: { message: 'KOS.lang 尚未載入，無法執行範例' } };
    }
    try {
      var result = KOS.lang.run(ex.source, opts || {});
      result.id = id;
      result.title = ex.title;
      return result;
    } catch (err) {
      return {
        ok: false,
        id: id,
        output: [],
        error: { message: String((err && err.message) || err) }
      };
    }
  }

  function fileNameFor(ex) {
    return ex.id + '.kv';
  }

  function fileContentFor(ex) {
    return '// ' + ex.title + '（' + ex.category + '・' + ex.difficulty + '）\n' +
      '// ' + ex.description + '\n' + ex.source + '\n';
  }

  // installToVFS(dir?)：把全部範例寫入 VFS（預設 /home/user/examples）。
  // KOS.fs 不存在或寫入失敗時，改回傳 {ok:false, files:{路徑:內容}} 供呼叫端自行處理。
  function installToVFS(dir) {
    var base = String(dir || '/home/user/examples').replace(/\/+$/, '');
    var files = {};
    EXAMPLES.forEach(function (ex) {
      files[base + '/' + fileNameFor(ex)] = fileContentFor(ex);
    });

    var fs = KOS.fs;
    if (!fs || typeof fs.write !== 'function') {
      return { ok: false, installed: 0, dir: base, files: files, reason: 'KOS.fs 不存在' };
    }
    try {
      if (typeof fs.mkdir === 'function') {
        var exists = typeof fs.exists === 'function' ? fs.exists(base) : false;
        if (!exists) {
          try { fs.mkdir(base, true); } catch (e1) { fs.mkdir(base); }
        }
      }
      var paths = Object.keys(files);
      for (var i = 0; i < paths.length; i++) {
        fs.write(paths[i], files[paths[i]]);
      }
      return { ok: true, installed: paths.length, dir: base, files: files };
    } catch (err) {
      return {
        ok: false,
        installed: 0,
        dir: base,
        files: files,
        reason: String((err && err.message) || err)
      };
    }
  }

  KOS.lang2.EXAMPLES = EXAMPLES;
  KOS.lang2.examplesLib = {
    list: list,
    byCategory: byCategory,
    categories: categories,
    get: get,
    search: search,
    countByCategory: countByCategory,
    runExample: runExample,
    installToVFS: installToVFS
  };
})();
