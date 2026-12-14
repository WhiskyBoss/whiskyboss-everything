/* WhiskyBoss Everything — browser-js.js
 * 迷你瀏覽器的 JavaScript 引擎：詞法分析（lexer）、語法分析（parser，
 * 產出 ESTree 風格 AST）、tree-walking 直譯器（evaluator），以及頁面
 * script 需要的內建物件庫（Object/Array/String/Math/JSON/Date/RegExp/
 * Map/Set/Promise/Error/Reflect/Proxy/Intl 等）。
 *
 * 設計目標：
 *  - 純 script、無模組、無外部相依，ES2019，可在 Node vm 中 headless 載入。
 *  - 值直接使用 host JS 值（number/string/boolean/null/undefined/host
 *    物件與陣列），所以 B.dom 產生的 DOM 節點可以無縫互通；直譯器建立的
 *    函式是 host 可呼叫的 wrapper function（帶 ._interp 標記），DOM 事件
 *    處理器與 timer 從 host 端呼叫時會回到直譯器執行。
 *  - 這是教學/迷你引擎：generator 只解析不執行、async/await 為同步近似、
 *    私有欄位 #x 以改名近似、property descriptor 為近似。所有近似之處
 *    都刻意保持 deterministic，並在對應函式旁註明。
 *  - 執行有 step limit 與遞迴深度保護，while(true){} 之類的無限迴圈會被
 *    RangeError 中止，不會凍結整個 OS。
 *
 * 對外 API（B.js，B = KOS.browser）：
 *  tokenize(src) -> { tokens:[{type,value,line,col,...}], errors }
 *  parse(src) -> AST（Program）；語法錯誤 throw SyntaxError 物件
 *  run(code, globalObj, opts) -> {ok:true,value} | {ok:false,error}
 *  createGlobal(extras) -> 預載內建物件的 global 物件
 *  evaluateExpression(code, globalObj) -> completion value（devtools 用）
 *  _drainMicrotasks() -> 排空 Promise/queueMicrotask 的 microtask 佇列
 */
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  var B = KOS.browser = KOS.browser || {};

  /* ================================================================
   * 一、共用常數與執行上下文
   * ================================================================ */

  // 預設 step 上限：run() 的 opts.stepLimit 可覆寫。
  var DEFAULT_STEP_LIMIT = 2000000;
  // 直譯器函式呼叫深度上限（host stack 每層要吃好幾個 frame，保守一點）。
  var MAX_CALL_DEPTH = 800;
  // microtask 一次 drain 的上限，避免 Promise 無限自我排程凍結。
  var MAX_MICROTASKS_PER_DRAIN = 100000;

  // 語句 completion value 的「無值」哨兵（與 undefined 區分）。
  var EMPTY = { __kosEmpty: true };
  // 迭代器結束哨兵。
  var ITER_DONE = { __kosIterDone: true };

  // 目前執行上下文：step 計數、呼叫堆疊、檔名、所屬 global。
  // host 端呼叫直譯器函式（事件/timer）時若無上下文，會建立新的。
  var currentCtx = null;
  var runCounter = 0;

  function makeContext(globalObj, opts) {
    opts = opts || {};
    runCounter += 1;
    return {
      steps: 0,
      stepLimit: (typeof opts.stepLimit === 'number' && opts.stepLimit > 0)
        ? opts.stepLimit : DEFAULT_STEP_LIMIT,
      depth: 0,
      filename: opts.filename || '<anonymous>',
      globalObj: globalObj || null,
      callStack: [],
      runId: runCounter,
      // 巢狀 run（例如 eval）共用 step 預算時由呼叫端決定是否繼承。
      parent: null
    };
  }

  // 每評估一個節點計一步；超過上限丟 RangeError 中止執行。
  function step(node) {
    var ctx = currentCtx;
    if (!ctx) return;
    ctx.steps += 1;
    if (ctx.steps > ctx.stepLimit) {
      throw rangeError(
        'Maximum call stack / step limit exceeded （示意）', node);
    }
  }

  /* ================================================================
   * 二、錯誤工廠
   * 直譯器丟出的 runtime error 是 host Error 物件（或以該 global 的
   * Error.prototype 為原型），帶 name/message/line/col/stack，
   * 讓頁面 try/catch 與 instanceof Error 都能正常運作。
   * ================================================================ */

  function errorConstructorFor(name) {
    var ctx = currentCtx;
    if (ctx && ctx.globalObj && ctx.globalObj._ctors) {
      var ctor = ctx.globalObj._ctors[name];
      if (ctor && ctor.prototype) return ctor;
    }
    return null;
  }

  function makeError(name, message, node) {
    var ctor = errorConstructorFor(name);
    var err;
    if (ctor) {
      err = Object.create(ctor.prototype);
      err.message = String(message);
      err.name = name;
    } else {
      var HostCtor = globalThis[name] || Error;
      err = new HostCtor(String(message));
      err.name = name;
    }
    if (node && node.loc) {
      err.line = node.loc.line;
      err.col = node.loc.col;
    }
    err.stack = formatStack(err);
    return err;
  }

  function formatStack(err) {
    var ctx = currentCtx;
    var head = err.name + ': ' + err.message;
    var lines = [head];
    var filename = ctx ? ctx.filename : '<anonymous>';
    if (typeof err.line === 'number') {
      lines.push('    at ' + filename + ':' + err.line + ':' +
        (typeof err.col === 'number' ? err.col : 1));
    }
    if (ctx && ctx.callStack.length) {
      for (var i = ctx.callStack.length - 1; i >= 0; i--) {
        var frame = ctx.callStack[i];
        lines.push('    at ' + (frame.name || '<anonymous>') + ' (' +
          filename + ':' + frame.line + ':' + frame.col + ')');
      }
    }
    return lines.join('\n');
  }

  function typeError(message, node) {
    return makeError('TypeError', message, node);
  }
  function referenceError(message, node) {
    return makeError('ReferenceError', message, node);
  }
  function rangeError(message, node) {
    return makeError('RangeError', message, node);
  }
  function syntaxErrorAt(message, line, col) {
    var err = new SyntaxError(message);
    err.name = 'SyntaxError';
    err.line = line;
    err.col = col;
    var filename = currentCtx ? currentCtx.filename : '<anonymous>';
    err.stack = 'SyntaxError: ' + message + '\n    at ' + filename +
      ':' + line + ':' + col;
    return err;
  }

  // 把 host 端丟出的錯誤（例如 DOM 方法、host RegExp）包成帶位置的
  // 錯誤物件；非 Error 的 throw 值原樣保留。
  function wrapHostError(err, node) {
    if (err && typeof err === 'object' && err.__kosSignal) return err;
    if (err instanceof Error) {
      if (node && node.loc && typeof err.line !== 'number') {
        try {
          err.line = node.loc.line;
          err.col = node.loc.col;
        } catch (ignore) { /* frozen error 物件就跳過 */ }
      }
      return err;
    }
    return err;
  }

  // 控制流訊號（return/break/continue）：以 throw 傳遞，try/catch 必須
  // 放行這些訊號，不能被頁面程式碼攔截。
  function signal(kind, value, label) {
    return { __kosSignal: true, kind: kind, value: value, label: label || null };
  }
  function isSignal(v) {
    return !!(v && typeof v === 'object' && v.__kosSignal);
  }

  /* ================================================================
   * 三、型別判定與強制轉換（ECMAScript abstract operations 近似）
   * ================================================================ */

  function isObjectLike(v) {
    return (typeof v === 'object' && v !== null) || typeof v === 'function';
  }
  function isCallable(v) {
    return typeof v === 'function';
  }
  function typeOfValue(v) {
    if (v === null) return 'object';
    return typeof v;
  }

  // ToPrimitive：依 hint 嘗試 Symbol.toPrimitive、valueOf、toString。
  function toPrimitive(value, hint, node) {
    if (!isObjectLike(value)) return value;
    var exotic = value[Symbol.toPrimitive];
    if (typeof exotic === 'function') {
      var result = callValue(exotic, value, [hint || 'default'], node);
      if (!isObjectLike(result)) return result;
      throw typeError('Cannot convert object to primitive value', node);
    }
    var order = hint === 'string'
      ? ['toString', 'valueOf']
      : ['valueOf', 'toString'];
    for (var i = 0; i < order.length; i++) {
      var method = value[order[i]];
      if (typeof method === 'function') {
        var out = callValue(method, value, [], node);
        if (!isObjectLike(out)) return out;
      }
    }
    throw typeError('Cannot convert object to primitive value', node);
  }

  function toNumber(value, node) {
    if (typeof value === 'number') return value;
    if (typeof value === 'bigint') {
      throw typeError('Cannot convert a BigInt value to a number', node);
    }
    if (typeof value === 'symbol') {
      throw typeError('Cannot convert a Symbol value to a number', node);
    }
    if (value === undefined) return NaN;
    if (value === null) return 0;
    if (value === true) return 1;
    if (value === false) return 0;
    if (typeof value === 'string') return stringToNumber(value);
    return toNumber(toPrimitive(value, 'number', node), node);
  }

  function stringToNumber(str) {
    var trimmed = str.trim();
    if (trimmed === '') return 0;
    // host Number() 處理 hex/bin/oct/Infinity/指數都符合規格。
    return Number(trimmed);
  }

  function toIntegerOrInfinity(value, node) {
    var n = toNumber(value, node);
    if (Number.isNaN(n)) return 0;
    if (n === Infinity || n === -Infinity) return n;
    return Math.trunc(n);
  }

  function toLength(value, node) {
    var len = toIntegerOrInfinity(value, node);
    if (len <= 0) return 0;
    return Math.min(len, 9007199254740991);
  }

  function toIndex(value, node) {
    var n = toIntegerOrInfinity(value, node);
    if (n < 0) throw rangeError('Invalid index', node);
    return n;
  }

  function toStringJS(value, node) {
    if (typeof value === 'string') return value;
    if (value === undefined) return 'undefined';
    if (value === null) return 'null';
    if (value === true) return 'true';
    if (value === false) return 'false';
    if (typeof value === 'number') return numberToString(value);
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'symbol') {
      throw typeError('Cannot convert a Symbol value to a string', node);
    }
    return toStringJS(toPrimitive(value, 'string', node), node);
  }

  function numberToString(n) {
    if (Number.isNaN(n)) return 'NaN';
    if (n === Infinity) return 'Infinity';
    if (n === -Infinity) return '-Infinity';
    if (Object.is(n, -0)) return '0';
    return String(n);
  }

  function toBoolean(value) {
    if (value === undefined || value === null) return false;
    if (value === false) return false;
    if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
    if (typeof value === 'bigint') return value !== 0n;
    if (typeof value === 'string') return value.length > 0;
    return true;
  }

  function toObject(value, node) {
    if (value === undefined || value === null) {
      throw typeError('Cannot convert undefined or null to object', node);
    }
    if (isObjectLike(value)) return value;
    return Object(value);
  }

  function toPropertyKey(value, node) {
    var prim = toPrimitive(value, 'string', node);
    if (typeof prim === 'symbol') return prim;
    return toStringJS(prim, node);
  }

  function toBigInt(value, node) {
    if (typeof value === 'bigint') return value;
    var prim = toPrimitive(value, 'number', node);
    if (typeof prim === 'bigint') return prim;
    if (typeof prim === 'boolean') return prim ? 1n : 0n;
    if (typeof prim === 'string') {
      try { return BigInt(prim.trim()); }
      catch (e) { throw syntaxErrorAt('Cannot convert ' + prim + ' to a BigInt', 1, 1); }
    }
    throw typeError('Cannot convert value to a BigInt', node);
  }

  // 嚴格相等（===）。
  function strictEqual(a, b) {
    if (typeof a !== typeof b) return false;
    if (typeof a === 'number') {
      if (Number.isNaN(a) || Number.isNaN(b)) return false;
      return a === b;
    }
    return a === b;
  }

  // SameValueZero（Map/Set/includes 用）。
  function sameValueZero(a, b) {
    if (typeof a === 'number' && typeof b === 'number') {
      if (Number.isNaN(a) && Number.isNaN(b)) return true;
      return a === b;
    }
    return a === b;
  }

  // 抽象相等（==）：依規格逐步轉換。
  function abstractEqual(a, b, node) {
    if (typeof a === typeof b) return strictEqual(a, b);
    if ((a === null && b === undefined) || (a === undefined && b === null)) {
      return true;
    }
    if (a === null || a === undefined || b === null || b === undefined) {
      return false;
    }
    if (typeof a === 'number' && typeof b === 'string') {
      return abstractEqual(a, toNumber(b, node), node);
    }
    if (typeof a === 'string' && typeof b === 'number') {
      return abstractEqual(toNumber(a, node), b, node);
    }
    if (typeof a === 'bigint' && typeof b === 'string') {
      try { return a === BigInt(b.trim()); } catch (e) { return false; }
    }
    if (typeof a === 'string' && typeof b === 'bigint') {
      try { return BigInt(a.trim()) === b; } catch (e) { return false; }
    }
    if (typeof a === 'boolean') return abstractEqual(toNumber(a, node), b, node);
    if (typeof b === 'boolean') return abstractEqual(a, toNumber(b, node), node);
    if (isObjectLike(a) && !isObjectLike(b)) {
      return abstractEqual(toPrimitive(a, 'default', node), b, node);
    }
    if (!isObjectLike(a) && isObjectLike(b)) {
      return abstractEqual(a, toPrimitive(b, 'default', node), node);
    }
    if (typeof a === 'bigint' && typeof b === 'number') {
      return Number.isInteger(b) && a === BigInt(b);
    }
    if (typeof a === 'number' && typeof b === 'bigint') {
      return Number.isInteger(a) && BigInt(a) === b;
    }
    return false;
  }

  // 關係比較：回傳 -1/0/1，無法比較（NaN）回傳 undefined。
  function relationalCompare(a, b, node) {
    var pa = toPrimitive(a, 'number', node);
    var pb = toPrimitive(b, 'number', node);
    if (typeof pa === 'string' && typeof pb === 'string') {
      if (pa < pb) return -1;
      if (pa > pb) return 1;
      return 0;
    }
    if (typeof pa === 'bigint' || typeof pb === 'bigint') {
      var ba, bb;
      try {
        ba = typeof pa === 'bigint' ? pa : BigInt(toNumber(pa, node));
        bb = typeof pb === 'bigint' ? pb : BigInt(toNumber(pb, node));
      } catch (e) { return undefined; }
      if (ba < bb) return -1;
      if (ba > bb) return 1;
      return 0;
    }
    var na = toNumber(pa, node);
    var nb = toNumber(pb, node);
    if (Number.isNaN(na) || Number.isNaN(nb)) return undefined;
    if (na < nb) return -1;
    if (na > nb) return 1;
    return 0;
  }

  // 加法：字串串接或數值/BigInt 相加。
  function addValues(a, b, node) {
    var pa = toPrimitive(a, 'default', node);
    var pb = toPrimitive(b, 'default', node);
    if (typeof pa === 'string' || typeof pb === 'string') {
      return toStringJS(pa, node) + toStringJS(pb, node);
    }
    if (typeof pa === 'bigint' || typeof pb === 'bigint') {
      if (typeof pa !== 'bigint' || typeof pb !== 'bigint') {
        throw typeError(
          'Cannot mix BigInt and other types, use explicit conversions', node);
      }
      return pa + pb;
    }
    return toNumber(pa, node) + toNumber(pb, node);
  }

  function numericBinary(op, a, b, node) {
    var pa = toPrimitive(a, 'number', node);
    var pb = toPrimitive(b, 'number', node);
    if (typeof pa === 'bigint' || typeof pb === 'bigint') {
      if (typeof pa !== 'bigint' || typeof pb !== 'bigint') {
        throw typeError(
          'Cannot mix BigInt and other types, use explicit conversions', node);
      }
      switch (op) {
        case '-': return pa - pb;
        case '*': return pa * pb;
        case '/':
          if (pb === 0n) throw rangeError('Division by zero', node);
          return pa / pb;
        case '%':
          if (pb === 0n) throw rangeError('Division by zero', node);
          return pa % pb;
        case '**':
          if (pb < 0n) throw rangeError('Exponent must be positive', node);
          return pa ** pb;
        case '&': return pa & pb;
        case '|': return pa | pb;
        case '^': return pa ^ pb;
        case '<<': return pa << pb;
        case '>>': return pa >> pb;
        case '>>>':
          throw typeError('BigInts have no unsigned right shift', node);
        default: break;
      }
    }
    var na = toNumber(pa, node);
    var nb = toNumber(pb, node);
    switch (op) {
      case '-': return na - nb;
      case '*': return na * nb;
      case '/': return na / nb;
      case '%': return na % nb;
      case '**': return na ** nb;
      case '&': return na & nb;
      case '|': return na | nb;
      case '^': return na ^ nb;
      case '<<': return na << nb;
      case '>>': return na >> nb;
      case '>>>': return na >>> nb;
      default:
        throw typeError('Unknown numeric operator ' + op, node);
    }
  }

  /* ================================================================
   * 四、屬性存取輔助
   * ================================================================ */

  function privateKey(name) {
    // 私有名稱 #x 改名近似：不是真正的私有，但一般程式碼碰不到。
    return '__kosPrivate_' + String(name).replace(/^#/, '');
  }

  function describeValueForError(value) {
    if (value === null) return 'null';
    if (value === undefined) return 'undefined';
    if (typeof value === 'string') return "'" + value + "'";
    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }
    if (typeof value === 'function') {
      return 'function ' + (value.name || '<anonymous>');
    }
    if (Array.isArray(value)) return 'array';
    return 'object';
  }

  function getProperty(base, key, node, env) {
    if (base === null || base === undefined) {
      throw typeError(
        'Cannot read properties of ' + describeValueForError(base) +
        " (reading '" + String(key) + "')", node);
    }
    // 內建方法分派層：Array/String/Number/Boolean/Object.prototype 的
    // 方法改由本引擎的實作回傳（見內建物件章節），讓頁面看到一致行為。
    var builtin = lookupBuiltinMethod(base, key, env);
    if (builtin) return builtin;
    try {
      return base[key];
    } catch (err) {
      throw wrapHostError(err, node);
    }
  }

  function setProperty(base, key, value, node, strict) {
    if (base === null || base === undefined) {
      throw typeError(
        'Cannot set properties of ' + describeValueForError(base) +
        " (setting '" + String(key) + "')", node);
    }
    try {
      base[key] = value;
    } catch (err) {
      throw wrapHostError(err, node);
    }
    // strict 模式下寫入唯讀屬性要丟錯（host 賦值在 sloppy 下靜默失敗，
    // 因為本檔案本身是 strict，賦值失敗其實會丟 TypeError；這裡再確認
    // 值真的寫進去，處理 accessor 無 setter 等情況）。
    if (strict && isObjectLike(base)) {
      var desc = findDescriptor(base, key);
      if (desc && !desc.writable && !desc.set && !('value' in desc && desc.value === value)) {
        if ('value' in desc) {
          throw typeError(
            "Cannot assign to read only property '" + String(key) + "'", node);
        }
      }
    }
    return value;
  }

  function findDescriptor(obj, key) {
    var cur = obj;
    while (cur !== null && cur !== undefined) {
      var desc = Object.getOwnPropertyDescriptor(cur, key);
      if (desc) return desc;
      cur = Object.getPrototypeOf(cur);
    }
    return undefined;
  }

  function findDescriptorOwner(obj, key) {
    var cur = obj;
    while (cur !== null && cur !== undefined) {
      if (Object.prototype.hasOwnProperty.call(cur, key)) return cur;
      cur = Object.getPrototypeOf(cur);
    }
    return null;
  }

  function hasProperty(base, key, node) {
    if (!isObjectLike(base)) {
      throw typeError(
        "Cannot use 'in' operator to search for '" + String(key) +
        "' in " + describeValueForError(base), node);
    }
    return key in base;
  }

  function deleteProperty(base, key, node, strict) {
    if (base === null || base === undefined) {
      throw typeError(
        'Cannot convert undefined or null to object', node);
    }
    var result;
    try {
      result = delete base[key];
    } catch (err) {
      throw wrapHostError(err, node);
    }
    if (!result && strict) {
      throw typeError(
        "Cannot delete property '" + String(key) + "'", node);
    }
    return result;
  }

  // for-in 列舉：整數鍵由小到大、其餘依插入序（host Object.keys 已如此），
  // 沿原型鏈往上、去重、只列 enumerable 的字串鍵。
  function enumerateKeys(obj) {
    var seen = Object.create(null);
    var result = [];
    var cur = obj;
    while (cur !== null && cur !== undefined) {
      var keys = Object.keys(cur);
      for (var i = 0; i < keys.length; i++) {
        if (!seen[keys[i]]) {
          seen[keys[i]] = true;
          result.push(keys[i]);
        }
      }
      cur = Object.getPrototypeOf(cur);
    }
    return result;
  }

  function ownEnumerableKeys(obj) {
    return Object.keys(obj);
  }

  function copyOwnEnumerable(target, source, excluded, node) {
    if (source === null || source === undefined) return target;
    var from = toObject(source, node);
    var keys = Reflect.ownKeys(from);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (excluded && excluded.indexOf(key) !== -1) continue;
      var desc = Object.getOwnPropertyDescriptor(from, key);
      if (desc && desc.enumerable) {
        target[key] = from[key];
      }
    }
    return target;
  }

  /* ================================================================
   * 五、迭代器輔助（for-of / spread / 解構共用）
   * ================================================================ */

  function getIterator(value, node, env) {
    if (value === null || value === undefined) {
      throw typeError(
        describeValueForError(value) + ' is not iterable', node);
    }
    var method = getProperty(value, Symbol.iterator, node, env);
    if (typeof method !== 'function') {
      throw typeError(
        describeValueForError(value) + ' is not iterable', node);
    }
    var iterator = callValue(method, value, [], node);
    if (!isObjectLike(iterator)) {
      throw typeError('Iterator is not an object', node);
    }
    return iterator;
  }

  function iteratorNext(iterator, node) {
    var nextMethod = iterator.next;
    if (typeof nextMethod !== 'function') {
      throw typeError('Iterator next is not a function', node);
    }
    var result = callValue(nextMethod, iterator, [], node);
    if (!isObjectLike(result)) {
      throw typeError('Iterator result is not an object', node);
    }
    if (result.done) return ITER_DONE;
    return result.value;
  }

  function iteratorClose(iterator, node) {
    try {
      if (iterator && typeof iterator.return === 'function') {
        callValue(iterator.return, iterator, [], node);
      }
    } catch (ignore) { /* close 失敗不覆蓋原始控制流 */ }
  }

  function iterableToArray(value, node, env) {
    var iterator = getIterator(value, node, env);
    var out = [];
    for (;;) {
      step(node);
      var item = iteratorNext(iterator, node);
      if (item === ITER_DONE) break;
      out.push(item);
    }
    return out;
  }

  // 陣列或 array-like 轉陣列（Array.from / apply 用）。
  function arrayLikeToArray(value, node, env) {
    if (value === null || value === undefined) {
      throw typeError('Cannot convert undefined or null to object', node);
    }
    if (typeof value[Symbol.iterator] === 'function' &&
        typeof value !== 'function') {
      return iterableToArray(value, node, env);
    }
    var obj = toObject(value, node);
    var len = toLength(obj.length, node);
    var out = new Array(len);
    for (var i = 0; i < len; i++) out[i] = obj[i];
    return out;
  }

  /* ================================================================
   * 六、值格式化（console 輸出與錯誤訊息用）
   * ================================================================ */

  function formatValue(value, depth, seen) {
    depth = depth || 0;
    seen = seen || [];
    if (value === undefined) return 'undefined';
    if (value === null) return 'null';
    if (typeof value === 'string') {
      return depth === 0 ? value : JSON.stringify(value);
    }
    if (typeof value === 'number') return numberToString(value);
    if (typeof value === 'boolean') return String(value);
    if (typeof value === 'bigint') return value.toString() + 'n';
    if (typeof value === 'symbol') return value.toString();
    if (typeof value === 'function') {
      return '[Function: ' + (value.name || 'anonymous') + ']';
    }
    if (value instanceof Error) {
      return value.stack || (value.name + ': ' + value.message);
    }
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
    }
    if (value instanceof RegExp) return String(value);
    if (seen.indexOf(value) !== -1) return '[Circular]';
    if (depth > 4) return Array.isArray(value) ? '[Array]' : '[Object]';
    seen.push(value);
    var out;
    if (Array.isArray(value)) {
      if (value.length === 0) out = '[]';
      else {
        var parts = [];
        for (var i = 0; i < value.length; i++) {
          parts.push(i in value
            ? formatValue(value[i], depth + 1, seen)
            : '<empty>');
        }
        out = '[ ' + parts.join(', ') + ' ]';
      }
    } else if (value instanceof Map) {
      var mp = [];
      value.forEach(function (v, k) {
        mp.push(formatValue(k, depth + 1, seen) + ' => ' +
          formatValue(v, depth + 1, seen));
      });
      out = 'Map(' + value.size + ') { ' + mp.join(', ') + ' }';
    } else if (value instanceof Set) {
      var sp = [];
      value.forEach(function (v) {
        sp.push(formatValue(v, depth + 1, seen));
      });
      out = 'Set(' + value.size + ') { ' + sp.join(', ') + ' }';
    } else {
      var keys = Object.keys(value);
      if (keys.length === 0) out = '{}';
      else {
        var op = [];
        for (var j = 0; j < keys.length; j++) {
          op.push(keys[j] + ': ' + formatValue(value[keys[j]], depth + 1, seen));
        }
        out = '{ ' + op.join(', ') + ' }';
      }
    }
    seen.pop();
    return out;
  }

  function formatConsoleArgs(args) {
    if (!args.length) return '';
    var first = args[0];
    if (typeof first === 'string' && args.length > 1 &&
        /%[sdifoO%]/.test(first)) {
      var idx = 1;
      var text = first.replace(/%([sdifoO%])/g, function (match, code) {
        if (code === '%') return '%';
        if (idx >= args.length) return match;
        var v = args[idx++];
        if (code === 's') return toStringJS(v, null);
        if (code === 'd' || code === 'i') return String(Math.trunc(toNumber(v, null)));
        if (code === 'f') return String(toNumber(v, null));
        return formatValue(v, 1, []);
      });
      var rest = [];
      for (; idx < args.length; idx++) rest.push(formatValue(args[idx], 0, []));
      return rest.length ? text + ' ' + rest.join(' ') : text;
    }
    return args.map(function (a) { return formatValue(a, 0, []); }).join(' ');
  }

  /* ================================================================
   * 七、詞法分析（Lexer）
   * 產出 token 陣列：{type, value, line, col, endLine, endCol,
   * newlineBefore, raw}。處理數字（含 hex/bin/oct/指數/分隔符/BigInt）、
   * 字串跳脫、template literal 巢狀 ${}、regex 與除號的上下文判定、
   * 註解、關鍵字、全部運算子、私有名稱 #x。
   * ================================================================ */

  var KEYWORDS = {};
  ('break case catch class const continue debugger default delete do else ' +
   'export extends false finally for function if import in instanceof new ' +
   'null return super switch this throw true try typeof var void while ' +
   'with yield let static enum await implements package protected ' +
   'interface private public abstract boolean byte char double final ' +
   'float goto int long native short synchronized transient volatile'
  ).split(' ').forEach(function (w) { KEYWORDS[w] = true; });

  // 這些關鍵字後面可以出現 regex literal（運算元位置）。
  var REGEX_ALLOWED_AFTER_KEYWORD = {};
  ('return typeof void delete in instanceof case do else yield await ' +
   'throw new').split(' ').forEach(function (w) {
    REGEX_ALLOWED_AFTER_KEYWORD[w] = true;
  });

  // 運算子表：長的排前面，lexer 依序比對。
  var OPERATORS = [
    '>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=',
    '??=', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++',
    '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<',
    '>>', '+', '-', '*', '/', '%', '(', ')', '[', ']', '{', '}', ';',
    ',', '<', '>', '=', '!', '~', '?', ':', '.', '&', '|', '^', '#'
  ];

  function isDigit(ch) { return ch >= '0' && ch <= '9'; }
  function isHexDigit(ch) {
    return isDigit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
  }
  function isIdentifierStart(ch) {
    if (!ch) return false;
    if (ch === '$' || ch === '_') return true;
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) return true;
    if (ch.charCodeAt(0) < 128) return false;
    // 非 ASCII：以 Unicode 類別近似（字母、表意文字等）。
    return /[\p{L}\p{Nl}]/u.test(ch);
  }
  function isIdentifierPart(ch) {
    if (!ch) return false;
    if (isIdentifierStart(ch) || isDigit(ch)) return true;
    if (ch === '\u200c' || ch === '\u200d') return true;
    if (ch.charCodeAt(0) < 128) return false;
    return /[\p{Mn}\p{Mc}\p{Pc}]/u.test(ch);
  }

  function Lexer(src) {
    this.src = String(src);
    this.pos = 0;
    this.line = 1;
    this.col = 1;
    this.tokens = [];
    this.errors = [];
    // template 插值堆疊：每層記錄 ${ 之後的大括號深度。
    this.templateStack = [];
    this.newlineBeforeNext = false;
  }

  Lexer.prototype.peek = function (offset) {
    return this.src[this.pos + (offset || 0)] || '';
  };

  Lexer.prototype.advance = function () {
    var ch = this.src[this.pos++];
    if (ch === '\n') { this.line += 1; this.col = 1; }
    else if (ch === '\r') {
      if (this.src[this.pos] === '\n') this.pos += 1;
      this.line += 1; this.col = 1;
    } else {
      this.col += 1;
    }
    return ch;
  };

  Lexer.prototype.error = function (message, line, col) {
    this.errors.push({
      name: 'SyntaxError', message: message,
      line: line || this.line, col: col || this.col
    });
  };

  Lexer.prototype.pushToken = function (type, value, line, col, raw, extra) {
    var token = {
      type: type, value: value, line: line, col: col,
      endLine: this.line, endCol: this.col,
      newlineBefore: this.newlineBeforeNext,
      raw: raw !== undefined ? raw : String(value)
    };
    if (extra) {
      for (var k in extra) token[k] = extra[k];
    }
    this.tokens.push(token);
    this.newlineBeforeNext = false;
    return token;
  };

  Lexer.prototype.lastToken = function () {
    return this.tokens.length ? this.tokens[this.tokens.length - 1] : null;
  };

  // 上一個 token 之後，'/' 是 regex 還是除號？
  Lexer.prototype.regexAllowed = function () {
    var last = this.lastToken();
    if (!last) return true;
    if (last.type === 'Number' || last.type === 'String' ||
        last.type === 'RegularExpression' ||
        last.type === 'NoSubstitutionTemplate' ||
        last.type === 'TemplateTail') {
      return false;
    }
    if (last.type === 'Identifier' || last.type === 'PrivateIdentifier') {
      return false;
    }
    if (last.type === 'Keyword') {
      return !!REGEX_ALLOWED_AFTER_KEYWORD[last.value];
    }
    if (last.type === 'Punctuator') {
      if (last.value === ')' || last.value === ']' ||
          last.value === '++' || last.value === '--') {
        return false;
      }
      // '}' 之後多半是新語句（block 結束），允許 regex；物件字面值後
      // 接除號的寫法罕見，屬已知近似。
      return true;
    }
    return true;
  };

  Lexer.prototype.skipWhitespaceAndComments = function () {
    for (;;) {
      var ch = this.peek();
      if (ch === ' ' || ch === '\t' || ch === '\v' || ch === '\f' ||
          ch === '\u00a0' || ch === '\ufeff' || ch === '\u2028' ||
          ch === '\u2029') {
        if (ch === '\u2028' || ch === '\u2029') this.newlineBeforeNext = true;
        this.advance();
        continue;
      }
      if (ch === '\n' || ch === '\r') {
        this.newlineBeforeNext = true;
        this.advance();
        continue;
      }
      if (ch === '/' && this.peek(1) === '/') {
        while (this.peek() && this.peek() !== '\n' && this.peek() !== '\r') {
          this.advance();
        }
        continue;
      }
      if (ch === '/' && this.peek(1) === '*') {
        var startLine = this.line, startCol = this.col;
        this.advance(); this.advance();
        var closed = false;
        while (this.peek()) {
          if (this.peek() === '*' && this.peek(1) === '/') {
            this.advance(); this.advance();
            closed = true;
            break;
          }
          if (this.peek() === '\n' || this.peek() === '\r') {
            this.newlineBeforeNext = true;
          }
          this.advance();
        }
        if (!closed) this.error('Unterminated comment', startLine, startCol);
        continue;
      }
      break;
    }
  };

  // 讀取跳脫序列（this.pos 在反斜線之後）。回傳解碼後字串。
  Lexer.prototype.readEscape = function (inTemplate) {
    var ch = this.peek();
    if (!ch) { this.error('Unterminated escape sequence'); return ''; }
    this.advance();
    switch (ch) {
      case 'n': return '\n';
      case 't': return '\t';
      case 'r': return '\r';
      case 'b': return '\b';
      case 'f': return '\f';
      case 'v': return '\v';
      case '0':
        if (!isDigit(this.peek())) return '\0';
        return this.readOctalEscape('0');
      case 'x': {
        var hex = '';
        for (var i = 0; i < 2 && isHexDigit(this.peek()); i++) {
          hex += this.advance();
        }
        if (hex.length !== 2) {
          this.error('Invalid hexadecimal escape sequence');
          return 'x' + hex;
        }
        return String.fromCharCode(parseInt(hex, 16));
      }
      case 'u': {
        if (this.peek() === '{') {
          this.advance();
          var cp = '';
          while (this.peek() && this.peek() !== '}') cp += this.advance();
          if (this.peek() === '}') this.advance();
          var code = parseInt(cp, 16);
          if (Number.isNaN(code) || code > 0x10ffff) {
            this.error('Invalid Unicode escape sequence');
            return '';
          }
          return String.fromCodePoint(code);
        }
        var uhex = '';
        for (var j = 0; j < 4 && isHexDigit(this.peek()); j++) {
          uhex += this.advance();
        }
        if (uhex.length !== 4) {
          this.error('Invalid Unicode escape sequence');
          return 'u' + uhex;
        }
        return String.fromCharCode(parseInt(uhex, 16));
      }
      case '\n': return ''; // line continuation
      case '\r':
        if (this.peek() === '\n') this.advance();
        return '';
      case '`': return '`';
      case '$': return '$';
      case '\\': return '\\';
      case "'": return "'";
      case '"': return '"';
      default:
        if (ch >= '1' && ch <= '7') return this.readOctalEscape(ch);
        if (inTemplate && ch === '{') return '{';
        return ch;
    }
  };

  Lexer.prototype.readOctalEscape = function (first) {
    var digits = first;
    while (digits.length < 3 && this.peek() >= '0' && this.peek() <= '7') {
      digits += this.advance();
    }
    return String.fromCharCode(parseInt(digits, 8) & 0xff);
  };

  Lexer.prototype.readString = function (quote) {
    var startLine = this.line, startCol = this.col;
    var rawStart = this.pos;
    this.advance(); // opening quote
    var value = '';
    for (;;) {
      var ch = this.peek();
      if (!ch) {
        this.error('Unterminated string literal', startLine, startCol);
        break;
      }
      if (ch === quote) { this.advance(); break; }
      if (ch === '\n' || ch === '\r') {
        this.error('Unterminated string literal', startLine, startCol);
        break;
      }
      if (ch === '\\') {
        this.advance();
        value += this.readEscape(false);
        continue;
      }
      value += this.advance();
    }
    var raw = this.src.slice(rawStart, this.pos);
    this.pushToken('String', value, startLine, startCol, raw);
  };

  // 讀取 template literal 的一段。isStart=true 從反引號開始；
  // isStart=false 從插值結束的 '}' 之後繼續（Middle/Tail）。
  Lexer.prototype.readTemplatePart = function (isStart) {
    var startLine = this.line, startCol = this.col;
    var rawStart = this.pos;
    this.advance(); // '`' 或 '}'
    var cooked = '';
    var raw = '';
    for (;;) {
      var ch = this.peek();
      if (!ch) {
        this.error('Unterminated template literal', startLine, startCol);
        var endType = isStart ? 'NoSubstitutionTemplate' : 'TemplateTail';
        this.pushToken(endType, cooked, startLine, startCol,
          this.src.slice(rawStart, this.pos), { rawValue: raw });
        return;
      }
      if (ch === '`') {
        this.advance();
        var type = isStart ? 'NoSubstitutionTemplate' : 'TemplateTail';
        this.pushToken(type, cooked, startLine, startCol,
          this.src.slice(rawStart, this.pos), { rawValue: raw });
        return;
      }
      if (ch === '$' && this.peek(1) === '{') {
        this.advance(); this.advance();
        var headType = isStart ? 'TemplateHead' : 'TemplateMiddle';
        this.pushToken(headType, cooked, startLine, startCol,
          this.src.slice(rawStart, this.pos), { rawValue: raw });
        this.templateStack.push({ braceDepth: 0 });
        return;
      }
      if (ch === '\\') {
        var escStart = this.pos;
        this.advance();
        cooked += this.readEscape(true);
        raw += this.src.slice(escStart, this.pos);
        continue;
      }
      if (ch === '\r') {
        // template 內 CRLF 正規化為 LF。
        this.advance();
        cooked += '\n';
        raw += '\n';
        continue;
      }
      raw += ch;
      cooked += this.advance();
    }
  };

  Lexer.prototype.readNumber = function () {
    var startLine = this.line, startCol = this.col;
    var rawStart = this.pos;
    var isBigInt = false;
    var value;
    if (this.peek() === '0' &&
        (this.peek(1) === 'x' || this.peek(1) === 'X' ||
         this.peek(1) === 'b' || this.peek(1) === 'B' ||
         this.peek(1) === 'o' || this.peek(1) === 'O')) {
      var kind = this.peek(1).toLowerCase();
      this.advance(); this.advance();
      var digits = '';
      var valid = kind === 'x' ? isHexDigit
        : kind === 'b' ? function (c) { return c === '0' || c === '1'; }
        : function (c) { return c >= '0' && c <= '7'; };
      while (valid(this.peek()) || this.peek() === '_') {
        if (this.peek() !== '_') digits += this.peek();
        this.advance();
      }
      if (!digits) this.error('Invalid number literal', startLine, startCol);
      if (this.peek() === 'n') { isBigInt = true; this.advance(); }
      var radix = kind === 'x' ? 16 : kind === 'b' ? 2 : 8;
      value = isBigInt
        ? BigInt('0' + kind + (digits || '0'))
        : parseInt(digits || '0', radix);
    } else {
      var text = '';
      while (isDigit(this.peek()) || this.peek() === '_') {
        if (this.peek() !== '_') text += this.peek();
        this.advance();
      }
      var isFloat = false;
      if (this.peek() === '.') {
        isFloat = true;
        text += this.advance();
        while (isDigit(this.peek()) || this.peek() === '_') {
          if (this.peek() !== '_') text += this.peek();
          this.advance();
        }
      }
      if (this.peek() === 'e' || this.peek() === 'E') {
        var savePos = this.pos, saveLine = this.line, saveCol = this.col;
        var exp = this.advance();
        if (this.peek() === '+' || this.peek() === '-') exp += this.advance();
        if (isDigit(this.peek())) {
          isFloat = true;
          while (isDigit(this.peek()) || this.peek() === '_') {
            if (this.peek() !== '_') exp += this.peek();
            this.advance();
          }
          text += exp;
        } else {
          this.pos = savePos; this.line = saveLine; this.col = saveCol;
        }
      }
      if (!isFloat && this.peek() === 'n') {
        isBigInt = true;
        this.advance();
      }
      // 舊式八進位 0755 近似當十進位（sloppy 模式行為）。
      value = isBigInt ? BigInt(text || '0') : Number(text);
      if (!isBigInt && text !== '' && Number.isNaN(value)) {
        this.error('Invalid number literal', startLine, startCol);
      }
    }
    if (isIdentifierStart(this.peek())) {
      this.error('Identifier directly after number', startLine, startCol);
      while (isIdentifierPart(this.peek())) this.advance();
    }
    var raw = this.src.slice(rawStart, this.pos);
    this.pushToken('Number', value, startLine, startCol, raw,
      { bigint: isBigInt });
  };

  Lexer.prototype.readIdentifier = function () {
    var startLine = this.line, startCol = this.col;
    var name = '';
    while (isIdentifierPart(this.peek())) {
      if (this.peek() === '\\' && this.peek(1) === 'u') {
        // 識別字中的 \u 跳脫近似支援。
        this.advance();
        name += this.readEscape(false);
        continue;
      }
      name += this.advance();
    }
    if (KEYWORDS[name]) {
      this.pushToken('Keyword', name, startLine, startCol, name);
    } else {
      this.pushToken('Identifier', name, startLine, startCol, name);
    }
  };

  Lexer.prototype.readRegex = function () {
    var startLine = this.line, startCol = this.col;
    var rawStart = this.pos;
    this.advance(); // '/'
    var pattern = '';
    var inClass = false;
    for (;;) {
      var ch = this.peek();
      if (!ch || ch === '\n' || ch === '\r') {
        this.error('Unterminated regular expression', startLine, startCol);
        break;
      }
      if (ch === '\\') {
        pattern += this.advance();
        if (this.peek()) pattern += this.advance();
        continue;
      }
      if (ch === '[') inClass = true;
      if (ch === ']') inClass = false;
      if (ch === '/' && !inClass) { this.advance(); break; }
      pattern += this.advance();
    }
    var flags = '';
    while (isIdentifierPart(this.peek())) flags += this.advance();
    // 驗證 pattern/flags 合法，錯誤記錄但仍產出 token。
    try {
      new RegExp(pattern, flags);
    } catch (err) {
      this.error('Invalid regular expression: ' + err.message,
        startLine, startCol);
    }
    var raw = this.src.slice(rawStart, this.pos);
    this.pushToken('RegularExpression', raw, startLine, startCol, raw,
      { pattern: pattern, flags: flags });
  };

  Lexer.prototype.tokenizeAll = function () {
    // hashbang 行（#!/usr/bin/env node）跳過。
    if (this.peek() === '#' && this.peek(1) === '!') {
      while (this.peek() && this.peek() !== '\n') this.advance();
    }
    for (;;) {
      this.skipWhitespaceAndComments();
      var ch = this.peek();
      if (!ch) break;
      var startLine = this.line, startCol = this.col;

      // template 插值結束：'}' 且目前插值層大括號深度為 0。
      if (ch === '}' && this.templateStack.length &&
          this.templateStack[this.templateStack.length - 1].braceDepth === 0) {
        this.templateStack.pop();
        this.readTemplatePart(false);
        continue;
      }
      if (ch === '{' && this.templateStack.length) {
        this.templateStack[this.templateStack.length - 1].braceDepth += 1;
      }
      if (ch === '}' && this.templateStack.length) {
        this.templateStack[this.templateStack.length - 1].braceDepth -= 1;
      }

      if (isDigit(ch) || (ch === '.' && isDigit(this.peek(1)))) {
        this.readNumber();
        continue;
      }
      if (ch === '"' || ch === "'") {
        this.readString(ch);
        continue;
      }
      if (ch === '`') {
        this.readTemplatePart(true);
        continue;
      }
      if (ch === '/' && this.regexAllowed()) {
        this.readRegex();
        continue;
      }
      if (ch === '#' && isIdentifierStart(this.peek(1))) {
        var privateName = this.advance();
        while (isIdentifierPart(this.peek())) privateName += this.advance();
        this.pushToken('PrivateIdentifier', privateName,
          startLine, startCol, privateName);
        continue;
      }
      if (isIdentifierStart(ch) ||
          (ch === '\\' && this.peek(1) === 'u')) {
        this.readIdentifier();
        continue;
      }
      // 運算子/標點：'?.' 後接數字時是 '?' + '.5'，需排除。
      var matched = null;
      for (var i = 0; i < OPERATORS.length; i++) {
        var op = OPERATORS[i];
        if (this.src.substr(this.pos, op.length) === op) {
          if (op === '?.' && isDigit(this.src[this.pos + 2] || '')) continue;
          matched = op;
          break;
        }
      }
      if (matched) {
        for (var j = 0; j < matched.length; j++) this.advance();
        this.pushToken('Punctuator', matched, startLine, startCol, matched);
        continue;
      }
      this.error('Unexpected character ' + JSON.stringify(ch),
        startLine, startCol);
      this.advance();
    }
    if (this.templateStack.length) {
      this.error('Unterminated template literal');
      this.templateStack = [];
    }
    this.pushToken('EOF', '<eof>', this.line, this.col, '');
    return { tokens: this.tokens, errors: this.errors };
  };

  function tokenize(src) {
    var lexer = new Lexer(src);
    var result = lexer.tokenizeAll();
    // 對外不含 EOF token（parser 內部自行處理時會再補上）。
    var tokens = result.tokens.filter(function (t) { return t.type !== 'EOF'; });
    return { tokens: tokens, errors: result.errors };
  }

  /* ================================================================
   * 八、語法分析（Parser）
   * 遞迴下降 + Pratt 運算子優先序，產出 ESTree 風格 AST。
   * 每個節點帶 loc:{line,col}。語法錯誤 throw
   * {name:'SyntaxError', message, line, col}。
   * ================================================================ */

  var BINARY_PRECEDENCE = {
    '??': 3, '||': 3, '&&': 4,
    '|': 5, '^': 6, '&': 7,
    '==': 8, '!=': 8, '===': 8, '!==': 8,
    '<': 9, '>': 9, '<=': 9, '>=': 9, 'in': 9, 'instanceof': 9,
    '<<': 10, '>>': 10, '>>>': 10,
    '+': 11, '-': 11,
    '*': 12, '/': 12, '%': 12,
    '**': 13
  };

  var ASSIGNMENT_OPERATORS = {};
  ('= += -= *= /= %= **= <<= >>= >>>= &= |= ^= &&= ||= ??=')
    .split(' ').forEach(function (op) { ASSIGNMENT_OPERATORS[op] = true; });

  function Parser(src) {
    var lexer = new Lexer(src);
    var result = lexer.tokenizeAll();
    this.tokens = result.tokens;
    this.lexErrors = result.errors;
    this.pos = 0;
    this.inFunction = 0;
    this.inLoop = 0;
    this.inSwitch = 0;
    this.labels = [];
    this.allowYield = false;
    this.allowAwait = false;
    this.allowIn = true;
    this.strict = false;
  }

  Parser.prototype.current = function () {
    return this.tokens[this.pos];
  };
  Parser.prototype.peekAt = function (offset) {
    var idx = this.pos + offset;
    if (idx >= this.tokens.length) idx = this.tokens.length - 1;
    return this.tokens[idx];
  };
  Parser.prototype.next = function () {
    var token = this.tokens[this.pos];
    if (this.pos < this.tokens.length - 1) this.pos += 1;
    return token;
  };
  Parser.prototype.atEOF = function () {
    return this.current().type === 'EOF';
  };
  Parser.prototype.isPunct = function (value, offset) {
    var t = this.peekAt(offset || 0);
    return t.type === 'Punctuator' && t.value === value;
  };
  Parser.prototype.isKeyword = function (value, offset) {
    var t = this.peekAt(offset || 0);
    return t.type === 'Keyword' && t.value === value;
  };
  Parser.prototype.isIdentifier = function (value, offset) {
    var t = this.peekAt(offset || 0);
    if (t.type !== 'Identifier') return false;
    return value === undefined || t.value === value;
  };
  Parser.prototype.matchPunct = function (value) {
    if (this.isPunct(value)) { this.next(); return true; }
    return false;
  };
  Parser.prototype.matchKeyword = function (value) {
    if (this.isKeyword(value)) { this.next(); return true; }
    return false;
  };
  Parser.prototype.expectPunct = function (value) {
    if (!this.isPunct(value)) {
      this.fail("Expected '" + value + "' but found '" +
        this.current().value + "'");
    }
    return this.next();
  };
  Parser.prototype.expectKeyword = function (value) {
    if (!this.isKeyword(value)) {
      this.fail("Expected '" + value + "' but found '" +
        this.current().value + "'");
    }
    return this.next();
  };
  Parser.prototype.fail = function (message, token) {
    var t = token || this.current();
    throw syntaxErrorAt(message, t.line, t.col);
  };
  Parser.prototype.node = function (type, token, props) {
    var n = { type: type, loc: { line: token.line, col: token.col } };
    if (props) {
      for (var k in props) n[k] = props[k];
    }
    return n;
  };
  Parser.prototype.identifierNode = function (token) {
    return this.node('Identifier', token, { name: token.value });
  };

  // ASI：分號可省略的條件（'}'、EOF、或下一個 token 換行）。
  Parser.prototype.consumeSemicolon = function () {
    if (this.matchPunct(';')) return;
    if (this.isPunct('}') || this.atEOF() ||
        this.current().newlineBefore) {
      return;
    }
    this.fail("Expected ';' but found '" + this.current().value + "'");
  };

  Parser.prototype.parseProgram = function () {
    if (this.lexErrors.length) {
      var e = this.lexErrors[0];
      throw syntaxErrorAt(e.message, e.line, e.col);
    }
    var start = this.current();
    var body = [];
    while (!this.atEOF()) {
      body.push(this.parseStatementListItem());
    }
    var program = this.node('Program', start, {
      body: body, sourceType: 'script'
    });
    program.strict = hasUseStrictDirective(body);
    return program;
  };

  function hasUseStrictDirective(body) {
    for (var i = 0; i < body.length; i++) {
      var stmt = body[i];
      if (stmt.type === 'ExpressionStatement' &&
          stmt.expression.type === 'Literal' &&
          typeof stmt.expression.value === 'string') {
        if (stmt.expression.value === 'use strict') return true;
        continue;
      }
      break;
    }
    return false;
  }

  // 頂層/區塊內的項目：宣告或語句。
  Parser.prototype.parseStatementListItem = function () {
    if (this.isKeyword('function')) return this.parseFunctionDeclaration(false);
    if (this.isKeyword('class')) return this.parseClass(true);
    if (this.isIdentifier('async') && this.isKeyword('function', 1) &&
        !this.peekAt(1).newlineBefore) {
      return this.parseFunctionDeclaration(false);
    }
    if (this.isKeyword('const')) return this.parseVariableDeclaration(false);
    if (this.isKeyword('let') && this.looksLikeLetDeclaration()) {
      return this.parseVariableDeclaration(false);
    }
    return this.parseStatement();
  };

  // 'let' 是宣告還是識別字？let x / let [ / let { 為宣告，
  // let; / let = / let.x 為識別字。
  Parser.prototype.looksLikeLetDeclaration = function () {
    var next = this.peekAt(1);
    if (next.type === 'Identifier') return true;
    if (next.type === 'Punctuator' &&
        (next.value === '[' || next.value === '{')) return true;
    if (next.type === 'Keyword' && (next.value === 'yield' ||
        next.value === 'let' || next.value === 'static')) return true;
    return false;
  };

  Parser.prototype.parseStatement = function () {
    var token = this.current();
    if (token.type === 'Punctuator') {
      if (token.value === '{') return this.parseBlock();
      if (token.value === ';') {
        this.next();
        return this.node('EmptyStatement', token, {});
      }
    }
    if (token.type === 'Keyword') {
      switch (token.value) {
        case 'var': return this.parseVariableDeclaration(true);
        case 'const': return this.parseVariableDeclaration(true);
        case 'let':
          if (this.looksLikeLetDeclaration()) {
            return this.parseVariableDeclaration(true);
          }
          break;
        case 'function': return this.parseFunctionDeclaration(false);
        case 'class': return this.parseClass(true);
        case 'if': return this.parseIf();
        case 'for': return this.parseFor();
        case 'while': return this.parseWhile();
        case 'do': return this.parseDoWhile();
        case 'switch': return this.parseSwitch();
        case 'try': return this.parseTry();
        case 'throw': return this.parseThrow();
        case 'return': return this.parseReturn();
        case 'break': return this.parseBreakContinue('BreakStatement');
        case 'continue': return this.parseBreakContinue('ContinueStatement');
        case 'debugger':
          this.next();
          this.consumeSemicolon();
          return this.node('DebuggerStatement', token, {});
        case 'with': return this.parseWith();
        case 'import': return this.parseImport();
        case 'export': return this.parseExport();
        default: break;
      }
    }
    if (this.isIdentifier('async') && this.isKeyword('function', 1) &&
        !this.peekAt(1).newlineBefore) {
      return this.parseFunctionDeclaration(false);
    }
    // 標籤語句：Identifier ':' Statement
    if (token.type === 'Identifier' && this.isPunct(':', 1)) {
      this.next(); this.next();
      this.labels.push(token.value);
      var body = this.parseStatement();
      this.labels.pop();
      return this.node('LabeledStatement', token, {
        label: this.identifierNode(token), body: body
      });
    }
    // 表達式語句（不能以 { 或 function 開頭，已在上面處理）。
    var expr = this.parseExpression();
    this.consumeSemicolon();
    return this.node('ExpressionStatement', token, { expression: expr });
  };

  Parser.prototype.parseBlock = function () {
    var token = this.expectPunct('{');
    var body = [];
    while (!this.isPunct('}') && !this.atEOF()) {
      body.push(this.parseStatementListItem());
    }
    this.expectPunct('}');
    return this.node('BlockStatement', token, { body: body });
  };

  Parser.prototype.parseVariableDeclaration = function (needSemicolon) {
    var token = this.next(); // var/let/const
    var kind = token.value;
    var declarations = [];
    for (;;) {
      var id = this.parseBindingTarget();
      var init = null;
      if (this.matchPunct('=')) {
        init = this.parseAssignmentExpression();
      } else if (kind === 'const') {
        this.fail('Missing initializer in const declaration');
      }
      declarations.push(this.node('VariableDeclarator', token, {
        id: id, init: init
      }));
      if (!this.matchPunct(',')) break;
    }
    if (needSemicolon) this.consumeSemicolon();
    return this.node('VariableDeclaration', token, {
      kind: kind, declarations: declarations
    });
  };

  // 綁定目標：識別字或解構 pattern。
  Parser.prototype.parseBindingTarget = function () {
    var token = this.current();
    if (token.type === 'Identifier' ||
        (token.type === 'Keyword' &&
         (token.value === 'yield' || token.value === 'let' ||
          token.value === 'static' || token.value === 'async'))) {
      this.next();
      return this.identifierNode(token);
    }
    if (this.isPunct('[')) return this.parseArrayPattern();
    if (this.isPunct('{')) return this.parseObjectPattern();
    this.fail('Unexpected token ' + token.value + ' in binding pattern');
    return null;
  };

  Parser.prototype.parseArrayPattern = function () {
    var token = this.expectPunct('[');
    var elements = [];
    while (!this.isPunct(']')) {
      if (this.matchPunct(',')) { elements.push(null); continue; }
      if (this.matchPunct('...')) {
        var restTarget = this.parseBindingTarget();
        elements.push(this.node('RestElement', token, { argument: restTarget }));
      } else {
        var element = this.parseBindingTarget();
        if (this.matchPunct('=')) {
          var defaultValue = this.parseAssignmentExpression();
          element = this.node('AssignmentPattern', token, {
            left: element, right: defaultValue
          });
        }
        elements.push(element);
      }
      if (!this.matchPunct(',')) break;
      if (this.isPunct(']')) break;
    }
    this.expectPunct(']');
    return this.node('ArrayPattern', token, { elements: elements });
  };

  Parser.prototype.parseObjectPattern = function () {
    var token = this.expectPunct('{');
    var properties = [];
    while (!this.isPunct('}')) {
      if (this.matchPunct('...')) {
        var restId = this.parseBindingTarget();
        properties.push(this.node('RestElement', token, { argument: restId }));
      } else {
        var keyInfo = this.parsePropertyKey();
        var value;
        if (this.matchPunct(':')) {
          value = this.parseBindingTarget();
        } else {
          if (keyInfo.computed || keyInfo.key.type !== 'Identifier') {
            this.fail('Invalid shorthand property in destructuring pattern');
          }
          value = keyInfo.key;
        }
        if (this.matchPunct('=')) {
          var defaultValue = this.parseAssignmentExpression();
          value = this.node('AssignmentPattern', token, {
            left: value, right: defaultValue
          });
        }
        properties.push(this.node('Property', token, {
          key: keyInfo.key, value: value, computed: keyInfo.computed,
          kind: 'init', shorthand: !keyInfo.computed &&
            value.type === 'Identifier' && value.name === keyInfo.key.name,
          method: false
        }));
      }
      if (!this.matchPunct(',')) break;
      if (this.isPunct('}')) break;
    }
    this.expectPunct('}');
    return this.node('ObjectPattern', token, { properties: properties });
  };

  // 物件鍵：識別字、關鍵字、字串、數字、[computed]、#private。
  Parser.prototype.parsePropertyKey = function () {
    var token = this.current();
    if (this.matchPunct('[')) {
      var expr = this.parseAssignmentExpression();
      this.expectPunct(']');
      return { key: expr, computed: true };
    }
    if (token.type === 'String' || token.type === 'Number') {
      this.next();
      return {
        key: this.node('Literal', token, { value: token.value }),
        computed: false
      };
    }
    if (token.type === 'PrivateIdentifier') {
      this.next();
      return {
        key: this.node('PrivateIdentifier', token, { name: token.value }),
        computed: false
      };
    }
    if (token.type === 'Identifier' || token.type === 'Keyword') {
      this.next();
      return { key: this.identifierNode(token), computed: false };
    }
    this.fail('Unexpected token ' + token.value + ' as property key');
    return null;
  };

  Parser.prototype.parseIf = function () {
    var token = this.expectKeyword('if');
    this.expectPunct('(');
    var test = this.parseExpression();
    this.expectPunct(')');
    var consequent = this.parseStatement();
    var alternate = null;
    if (this.matchKeyword('else')) {
      alternate = this.parseStatement();
    }
    return this.node('IfStatement', token, {
      test: test, consequent: consequent, alternate: alternate
    });
  };

  Parser.prototype.parseWhile = function () {
    var token = this.expectKeyword('while');
    this.expectPunct('(');
    var test = this.parseExpression();
    this.expectPunct(')');
    this.inLoop += 1;
    var body = this.parseStatement();
    this.inLoop -= 1;
    return this.node('WhileStatement', token, { test: test, body: body });
  };

  Parser.prototype.parseDoWhile = function () {
    var token = this.expectKeyword('do');
    this.inLoop += 1;
    var body = this.parseStatement();
    this.inLoop -= 1;
    this.expectKeyword('while');
    this.expectPunct('(');
    var test = this.parseExpression();
    this.expectPunct(')');
    if (this.isPunct(';')) this.next();
    return this.node('DoWhileStatement', token, { test: test, body: body });
  };

  Parser.prototype.parseFor = function () {
    var token = this.expectKeyword('for');
    var awaitFor = false;
    if (this.isKeyword('await')) { this.next(); awaitFor = true; }
    this.expectPunct('(');
    var init = null;
    var isDeclaration = false;
    var declarationKind = null;

    if (this.isPunct(';')) {
      init = null;
    } else if (this.isKeyword('var') || this.isKeyword('const') ||
               (this.isKeyword('let') && this.looksLikeLetDeclaration())) {
      isDeclaration = true;
      var declToken = this.next();
      declarationKind = declToken.value;
      var firstId = this.parseBindingTarget();
      // for-in / for-of 的宣告形式只有一個 declarator。
      if (this.isKeyword('in') || this.isIdentifier('of')) {
        var kindToken = this.next();
        var right = kindToken.value === 'in'
          ? this.parseExpression()
          : this.parseAssignmentExpression();
        this.expectPunct(')');
        this.inLoop += 1;
        var loopBody = this.parseStatement();
        this.inLoop -= 1;
        var declNode = this.node('VariableDeclaration', declToken, {
          kind: declarationKind,
          declarations: [this.node('VariableDeclarator', declToken, {
            id: firstId, init: null
          })]
        });
        return this.node(
          kindToken.value === 'in' ? 'ForInStatement' : 'ForOfStatement',
          token, { left: declNode, right: right, body: loopBody, await: awaitFor });
      }
      var declarations = [];
      var firstInit = null;
      if (this.matchPunct('=')) {
        firstInit = this.parseAssignmentExpression();
      }
      declarations.push(this.node('VariableDeclarator', declToken, {
        id: firstId, init: firstInit
      }));
      while (this.matchPunct(',')) {
        var id = this.parseBindingTarget();
        var initValue = null;
        if (this.matchPunct('=')) initValue = this.parseAssignmentExpression();
        declarations.push(this.node('VariableDeclarator', declToken, {
          id: id, init: initValue
        }));
      }
      init = this.node('VariableDeclaration', declToken, {
        kind: declarationKind, declarations: declarations
      });
    } else {
      // 表達式 init：禁止頂層 'in'，以便辨識 for-in。
      var savedAllowIn = this.allowIn;
      this.allowIn = false;
      init = this.parseExpression();
      this.allowIn = savedAllowIn;
      if (this.isKeyword('in') || this.isIdentifier('of')) {
        var kindToken2 = this.next();
        var right2 = kindToken2.value === 'in'
          ? this.parseExpression()
          : this.parseAssignmentExpression();
        this.expectPunct(')');
        this.inLoop += 1;
        var loopBody2 = this.parseStatement();
        this.inLoop -= 1;
        var left = init;
        if (left.type === 'ObjectExpression' || left.type === 'ArrayExpression') {
          left = this.convertToPattern(left);
        }
        return this.node(
          kindToken2.value === 'in' ? 'ForInStatement' : 'ForOfStatement',
          token, { left: left, right: right2, body: loopBody2, await: awaitFor });
      }
    }

    this.expectPunct(';');
    var test = null;
    if (!this.isPunct(';')) test = this.parseExpression();
    this.expectPunct(';');
    var update = null;
    if (!this.isPunct(')')) update = this.parseExpression();
    this.expectPunct(')');
    this.inLoop += 1;
    var body = this.parseStatement();
    this.inLoop -= 1;
    return this.node('ForStatement', token, {
      init: init, test: test, update: update, body: body
    });
  };

  Parser.prototype.parseSwitch = function () {
    var token = this.expectKeyword('switch');
    this.expectPunct('(');
    var discriminant = this.parseExpression();
    this.expectPunct(')');
    this.expectPunct('{');
    var cases = [];
    var seenDefault = false;
    this.inSwitch += 1;
    while (!this.isPunct('}') && !this.atEOF()) {
      var caseToken = this.current();
      var test = null;
      if (this.matchKeyword('case')) {
        test = this.parseExpression();
      } else if (this.matchKeyword('default')) {
        if (seenDefault) this.fail('More than one default clause in switch');
        seenDefault = true;
        test = null;
      } else {
        this.fail("Expected 'case' or 'default' in switch body");
      }
      this.expectPunct(':');
      var consequent = [];
      while (!this.isPunct('}') && !this.isKeyword('case') &&
             !this.isKeyword('default') && !this.atEOF()) {
        consequent.push(this.parseStatementListItem());
      }
      cases.push(this.node('SwitchCase', caseToken, {
        test: test, consequent: consequent
      }));
    }
    this.inSwitch -= 1;
    this.expectPunct('}');
    return this.node('SwitchStatement', token, {
      discriminant: discriminant, cases: cases
    });
  };

  Parser.prototype.parseTry = function () {
    var token = this.expectKeyword('try');
    var block = this.parseBlock();
    var handler = null;
    var finalizer = null;
    if (this.matchKeyword('catch')) {
      var param = null;
      if (this.matchPunct('(')) {
        param = this.parseBindingTarget();
        this.expectPunct(')');
      }
      var catchBody = this.parseBlock();
      handler = this.node('CatchClause', token, {
        param: param, body: catchBody
      });
    }
    if (this.matchKeyword('finally')) {
      finalizer = this.parseBlock();
    }
    if (!handler && !finalizer) {
      this.fail("Missing catch or finally after try");
    }
    return this.node('TryStatement', token, {
      block: block, handler: handler, finalizer: finalizer
    });
  };

  Parser.prototype.parseThrow = function () {
    var token = this.expectKeyword('throw');
    if (this.current().newlineBefore) {
      this.fail('Illegal newline after throw');
    }
    var argument = this.parseExpression();
    this.consumeSemicolon();
    return this.node('ThrowStatement', token, { argument: argument });
  };

  Parser.prototype.parseReturn = function () {
    var token = this.expectKeyword('return');
    if (this.inFunction === 0) {
      this.fail('Illegal return statement', token);
    }
    var argument = null;
    if (!this.isPunct(';') && !this.isPunct('}') && !this.atEOF() &&
        !this.current().newlineBefore) {
      argument = this.parseExpression();
    }
    this.consumeSemicolon();
    return this.node('ReturnStatement', token, { argument: argument });
  };

  Parser.prototype.parseBreakContinue = function (type) {
    var token = this.next();
    var label = null;
    if (this.current().type === 'Identifier' &&
        !this.current().newlineBefore) {
      label = this.identifierNode(this.next());
      if (this.labels.indexOf(label.name) === -1) {
        this.fail("Undefined label '" + label.name + "'", token);
      }
    } else if (type === 'BreakStatement' &&
               this.inLoop === 0 && this.inSwitch === 0) {
      this.fail('Illegal break statement', token);
    } else if (type === 'ContinueStatement' && this.inLoop === 0) {
      this.fail('Illegal continue statement', token);
    }
    this.consumeSemicolon();
    return this.node(type, token, { label: label });
  };

  Parser.prototype.parseWith = function () {
    var token = this.expectKeyword('with');
    this.expectPunct('(');
    var object = this.parseExpression();
    this.expectPunct(')');
    var body = this.parseStatement();
    return this.node('WithStatement', token, { object: object, body: body });
  };

  // import/export 近似：解析並保留宣告，執行時 import 綁定為 undefined
  // （迷你瀏覽器不載入外部模組），export 宣告照常執行。
  Parser.prototype.parseImport = function () {
    var token = this.expectKeyword('import');
    if (this.isPunct('(') || this.isPunct('.')) {
      // import() / import.meta 是表達式，退回用表達式解析。
      this.pos -= 1;
      var expr = this.parseExpression();
      this.consumeSemicolon();
      return this.node('ExpressionStatement', token, { expression: expr });
    }
    var specifiers = [];
    if (this.current().type === 'String') {
      var source = this.next();
      this.consumeSemicolon();
      return this.node('ImportDeclaration', token, {
        specifiers: specifiers,
        source: this.node('Literal', source, { value: source.value })
      });
    }
    if (this.current().type === 'Identifier') {
      var local = this.identifierNode(this.next());
      specifiers.push(this.node('ImportDefaultSpecifier', token, { local: local }));
      this.matchPunct(',');
    }
    if (this.matchPunct('*')) {
      this.expectKeyword('as');
      var nsLocal = this.identifierNode(this.next());
      specifiers.push(this.node('ImportNamespaceSpecifier', token, { local: nsLocal }));
    } else if (this.matchPunct('{')) {
      while (!this.isPunct('}')) {
        var importedToken = this.next();
        var imported = this.identifierNode(importedToken);
        var localName = imported;
        if (this.matchKeyword('as')) {
          localName = this.identifierNode(this.next());
        }
        specifiers.push(this.node('ImportSpecifier', token, {
          imported: imported, local: localName
        }));
        if (!this.matchPunct(',')) break;
        if (this.isPunct('}')) break;
      }
      this.expectPunct('}');
    }
    this.expectKeyword('from');
    var sourceToken = this.next();
    if (sourceToken.type !== 'String') {
      this.fail('Expected module specifier string', sourceToken);
    }
    this.consumeSemicolon();
    return this.node('ImportDeclaration', token, {
      specifiers: specifiers,
      source: this.node('Literal', sourceToken, { value: sourceToken.value })
    });
  };

  Parser.prototype.parseExport = function () {
    var token = this.expectKeyword('export');
    if (this.matchKeyword('default')) {
      if (this.isKeyword('function') || this.isKeyword('class') ||
          (this.isIdentifier('async') && this.isKeyword('function', 1))) {
        var declaration = this.isKeyword('class')
          ? this.parseClass(true)
          : this.parseFunctionDeclaration(true);
        return this.node('ExportDefaultDeclaration', token, {
          declaration: declaration
        });
      }
      var expr = this.parseAssignmentExpression();
      this.consumeSemicolon();
      return this.node('ExportDefaultDeclaration', token, { declaration: expr });
    }
    if (this.isKeyword('var') || this.isKeyword('let') ||
        this.isKeyword('const')) {
      var varDecl = this.parseVariableDeclaration(true);
      return this.node('ExportNamedDeclaration', token, {
        declaration: varDecl, specifiers: []
      });
    }
    if (this.isKeyword('function') ||
        (this.isIdentifier('async') && this.isKeyword('function', 1))) {
      var fnDecl = this.parseFunctionDeclaration(false);
      return this.node('ExportNamedDeclaration', token, {
        declaration: fnDecl, specifiers: []
      });
    }
    if (this.isKeyword('class')) {
      var classDecl = this.parseClass(true);
      return this.node('ExportNamedDeclaration', token, {
        declaration: classDecl, specifiers: []
      });
    }
    if (this.matchPunct('*')) {
      var source = null;
      if (this.matchKeyword('from')) {
        var st = this.next();
        source = this.node('Literal', st, { value: st.value });
      }
      this.consumeSemicolon();
      return this.node('ExportAllDeclaration', token, { source: source });
    }
    if (this.matchPunct('{')) {
      var specifiers = [];
      while (!this.isPunct('}')) {
        var localToken = this.next();
        var local = this.identifierNode(localToken);
        var exported = local;
        if (this.matchKeyword('as')) {
          exported = this.identifierNode(this.next());
        }
        specifiers.push(this.node('ExportSpecifier', token, {
          local: local, exported: exported
        }));
        if (!this.matchPunct(',')) break;
        if (this.isPunct('}')) break;
      }
      this.expectPunct('}');
      var fromSource = null;
      if (this.matchKeyword('from')) {
        var fst = this.next();
        fromSource = this.node('Literal', fst, { value: fst.value });
      }
      this.consumeSemicolon();
      return this.node('ExportNamedDeclaration', token, {
        declaration: null, specifiers: specifiers, source: fromSource
      });
    }
    this.fail('Unexpected token after export');
    return null;
  };

  /* ---------------- 函式與類別解析 ---------------- */

  Parser.prototype.parseFunctionDeclaration = function (allowAnonymous) {
    var token = this.current();
    var isAsync = false;
    if (this.isIdentifier('async')) { this.next(); isAsync = true; }
    this.expectKeyword('function');
    var generator = this.matchPunct('*');
    var id = null;
    if (this.current().type === 'Identifier' ||
        this.isKeyword('yield') || this.isKeyword('let')) {
      id = this.identifierNode(this.next());
    } else if (!allowAnonymous) {
      this.fail('Function statement requires a name');
    }
    var rest = this.parseFunctionRest(isAsync, generator);
    return this.node('FunctionDeclaration', token, {
      id: id, params: rest.params, body: rest.body,
      generator: generator, async: isAsync, expression: false
    });
  };

  Parser.prototype.parseFunctionExpression = function () {
    var token = this.current();
    var isAsync = false;
    if (this.isIdentifier('async')) { this.next(); isAsync = true; }
    this.expectKeyword('function');
    var generator = this.matchPunct('*');
    var id = null;
    if (this.current().type === 'Identifier') {
      id = this.identifierNode(this.next());
    }
    var rest = this.parseFunctionRest(isAsync, generator);
    return this.node('FunctionExpression', token, {
      id: id, params: rest.params, body: rest.body,
      generator: generator, async: isAsync, expression: true
    });
  };

  Parser.prototype.parseFunctionRest = function (isAsync, generator) {
    var params = this.parseParams();
    var savedYield = this.allowYield;
    var savedAwait = this.allowAwait;
    var savedLabels = this.labels;
    var savedLoop = this.inLoop;
    var savedSwitch = this.inSwitch;
    this.allowYield = !!generator;
    this.allowAwait = !!isAsync;
    this.labels = [];
    this.inLoop = 0;
    this.inSwitch = 0;
    this.inFunction += 1;
    var body = this.parseBlock();
    this.inFunction -= 1;
    this.allowYield = savedYield;
    this.allowAwait = savedAwait;
    this.labels = savedLabels;
    this.inLoop = savedLoop;
    this.inSwitch = savedSwitch;
    return { params: params, body: body };
  };

  Parser.prototype.parseParams = function () {
    this.expectPunct('(');
    var params = [];
    while (!this.isPunct(')')) {
      if (this.matchPunct('...')) {
        var restTarget = this.parseBindingTarget();
        params.push(this.node('RestElement', restTarget.loc, {
          argument: restTarget
        }));
        break;
      }
      var param = this.parseBindingTarget();
      if (this.matchPunct('=')) {
        var defaultValue = this.parseAssignmentExpression();
        param = this.node('AssignmentPattern', param.loc, {
          left: param, right: defaultValue
        });
      }
      params.push(param);
      if (!this.matchPunct(',')) break;
      if (this.isPunct(')')) break;
    }
    this.expectPunct(')');
    return params;
  };

  Parser.prototype.parseClass = function (isDeclaration) {
    var token = this.expectKeyword('class');
    var id = null;
    if (this.current().type === 'Identifier') {
      id = this.identifierNode(this.next());
    } else if (isDeclaration && !this.isKeyword('extends') &&
               !this.isPunct('{')) {
      this.fail('Class statement requires a name');
    }
    var superClass = null;
    if (this.matchKeyword('extends')) {
      superClass = this.parseLeftHandSideExpression();
    }
    this.expectPunct('{');
    var members = [];
    while (!this.isPunct('}') && !this.atEOF()) {
      if (this.matchPunct(';')) continue;
      members.push(this.parseClassMember());
    }
    this.expectPunct('}');
    return this.node(
      isDeclaration ? 'ClassDeclaration' : 'ClassExpression', token, {
        id: id, superClass: superClass,
        body: this.node('ClassBody', token, { body: members })
      });
  };

  Parser.prototype.parseClassMember = function () {
    var token = this.current();
    var isStatic = false;
    var kind = 'method';
    var isAsync = false;
    var generator = false;

    // static / get / set / async 都是上下文關鍵字：後面接 '(' 或 '=' 或 ';'
    // 時它們本身是方法/欄位名，否則是修飾詞。
    function isModifierAhead(parser, name) {
      if (!parser.isIdentifier(name) && !parser.isKeyword(name)) return false;
      var after = parser.peekAt(1);
      if (after.type === 'Punctuator' &&
          (after.value === '(' || after.value === '=' ||
           after.value === ';' || after.value === '}')) {
        return false;
      }
      return true;
    }

    if (isModifierAhead(this, 'static')) {
      this.next();
      isStatic = true;
      // static block: static { ... }
      if (this.isPunct('{')) {
        var block = this.parseBlock();
        return this.node('StaticBlock', token, { body: block.body });
      }
    }
    if (isModifierAhead(this, 'async')) {
      this.next();
      isAsync = true;
      if (this.matchPunct('*')) generator = true;
    } else if (this.matchPunct('*')) {
      generator = true;
    }
    if (!generator && !isAsync &&
        (isModifierAhead(this, 'get') || isModifierAhead(this, 'set'))) {
      kind = this.next().value;
    }

    var keyInfo = this.parsePropertyKey();
    var key = keyInfo.key;
    if (!isStatic && !keyInfo.computed && key.type === 'Identifier' &&
        key.name === 'constructor') {
      if (kind !== 'method') this.fail('Constructor cannot be a getter/setter');
      kind = 'constructor';
    }

    if (this.isPunct('(')) {
      var rest = this.parseFunctionRest(isAsync, generator);
      var fn = this.node('FunctionExpression', token, {
        id: null, params: rest.params, body: rest.body,
        generator: generator, async: isAsync, expression: true
      });
      return this.node('MethodDefinition', token, {
        key: key, value: fn, kind: kind,
        computed: keyInfo.computed, static: isStatic
      });
    }
    // 欄位定義：name [= initializer] ;
    var initializer = null;
    if (this.matchPunct('=')) {
      initializer = this.parseAssignmentExpression();
    }
    if (this.isPunct(';')) this.next();
    else if (!this.isPunct('}') && !this.current().newlineBefore) {
      this.fail("Expected ';' after class field");
    }
    return this.node('PropertyDefinition', token, {
      key: key, value: initializer,
      computed: keyInfo.computed, static: isStatic
    });
  };

  /* ---------------- 表達式解析 ---------------- */

  Parser.prototype.parseExpression = function () {
    var token = this.current();
    var expr = this.parseAssignmentExpression();
    if (this.isPunct(',')) {
      var expressions = [expr];
      while (this.matchPunct(',')) {
        expressions.push(this.parseAssignmentExpression());
      }
      return this.node('SequenceExpression', token, {
        expressions: expressions
      });
    }
    return expr;
  };

  Parser.prototype.parseAssignmentExpression = function () {
    var token = this.current();

    // yield 表達式
    if (this.isKeyword('yield') && this.allowYield) {
      this.next();
      var delegate = this.matchPunct('*');
      var yieldArg = null;
      if (!this.isPunct(';') && !this.isPunct(')') && !this.isPunct(']') &&
          !this.isPunct('}') && !this.isPunct(',') && !this.isPunct(':') &&
          !this.current().newlineBefore) {
        yieldArg = this.parseAssignmentExpression();
      }
      return this.node('YieldExpression', token, {
        argument: yieldArg, delegate: delegate
      });
    }

    // 箭頭函式：單一參數 x => ... 或 async x => ...
    if (token.type === 'Identifier' && this.isPunct('=>', 1)) {
      this.next(); this.next();
      return this.parseArrowBody(token, [this.identifierNode(token)], false);
    }
    if (this.isIdentifier('async') && this.peekAt(1).type === 'Identifier' &&
        this.isPunct('=>', 2) && !this.peekAt(1).newlineBefore) {
      this.next();
      var paramToken = this.next();
      this.next(); // =>
      return this.parseArrowBody(token, [this.identifierNode(paramToken)], true);
    }
    // 箭頭函式：(params) => ... 或 async (params) => ...
    if (this.isPunct('(') || (this.isIdentifier('async') && this.isPunct('(', 1))) {
      var arrow = this.tryParseArrowFunction();
      if (arrow) return arrow;
    }

    var left = this.parseConditionalExpression();
    var opToken = this.current();
    if (opToken.type === 'Punctuator' && ASSIGNMENT_OPERATORS[opToken.value]) {
      this.next();
      var target = left;
      if (target.type === 'ObjectExpression' ||
          target.type === 'ArrayExpression') {
        if (opToken.value !== '=') {
          this.fail('Invalid destructuring assignment target', opToken);
        }
        target = this.convertToPattern(target);
      }
      if (!isValidAssignmentTarget(target)) {
        this.fail('Invalid left-hand side in assignment', opToken);
      }
      var right = this.parseAssignmentExpression();
      return this.node('AssignmentExpression', token, {
        operator: opToken.value, left: target, right: right
      });
    }
    return left;
  };

  function isValidAssignmentTarget(node) {
    return node.type === 'Identifier' || node.type === 'MemberExpression' ||
      node.type === 'ObjectPattern' || node.type === 'ArrayPattern';
  }

  // 嘗試把 '(' ... ')' '=>' 解析為箭頭函式；失敗則還原位置回傳 null。
  Parser.prototype.tryParseArrowFunction = function () {
    var token = this.current();
    var savedPos = this.pos;
    var isAsync = false;
    try {
      if (this.isIdentifier('async')) { this.next(); isAsync = true; }
      var params = this.parseParams();
      if (!this.isPunct('=>')) {
        this.pos = savedPos;
        return null;
      }
      this.next();
      return this.parseArrowBody(token, params, isAsync);
    } catch (err) {
      this.pos = savedPos;
      return null;
    }
  };

  Parser.prototype.parseArrowBody = function (token, params, isAsync) {
    var savedAwait = this.allowAwait;
    var savedLabels = this.labels;
    var savedLoop = this.inLoop;
    this.allowAwait = !!isAsync;
    this.labels = [];
    this.inLoop = 0;
    this.inFunction += 1;
    var body;
    var expressionBody = false;
    if (this.isPunct('{')) {
      body = this.parseBlock();
    } else {
      body = this.parseAssignmentExpression();
      expressionBody = true;
    }
    this.inFunction -= 1;
    this.allowAwait = savedAwait;
    this.labels = savedLabels;
    this.inLoop = savedLoop;
    return this.node('ArrowFunctionExpression', token, {
      id: null, params: params, body: body,
      generator: false, async: isAsync, expression: expressionBody
    });
  };

  Parser.prototype.parseConditionalExpression = function () {
    var token = this.current();
    var test = this.parseBinaryExpression(0);
    if (this.matchPunct('?')) {
      var consequent = this.parseAssignmentExpression();
      this.expectPunct(':');
      var alternate = this.parseAssignmentExpression();
      return this.node('ConditionalExpression', token, {
        test: test, consequent: consequent, alternate: alternate
      });
    }
    return test;
  };

  Parser.prototype.binaryOperatorAtCurrent = function () {
    var token = this.current();
    if (token.type === 'Punctuator' &&
        BINARY_PRECEDENCE[token.value] !== undefined) {
      return token.value;
    }
    if (token.type === 'Keyword' &&
        (token.value === 'instanceof' ||
         (token.value === 'in' && this.allowIn))) {
      return token.value;
    }
    return null;
  };

  Parser.prototype.parseBinaryExpression = function (minPrecedence) {
    var token = this.current();
    var left = this.parseUnaryExpression();
    for (;;) {
      var op = this.binaryOperatorAtCurrent();
      if (!op) break;
      var precedence = BINARY_PRECEDENCE[op];
      if (precedence < minPrecedence) break;
      var opToken = this.next();
      // ** 為右結合；其餘左結合。
      var nextMin = op === '**' ? precedence : precedence + 1;
      var right = this.parseBinaryExpression(nextMin);
      var type = (op === '&&' || op === '||' || op === '??')
        ? 'LogicalExpression' : 'BinaryExpression';
      left = this.node(type, opToken, {
        operator: op, left: left, right: right
      });
    }
    return left;
  };

  Parser.prototype.parseUnaryExpression = function () {
    var token = this.current();
    if (token.type === 'Punctuator' &&
        (token.value === '!' || token.value === '~' ||
         token.value === '+' || token.value === '-')) {
      this.next();
      var argument = this.parseUnaryExpression();
      return this.node('UnaryExpression', token, {
        operator: token.value, argument: argument, prefix: true
      });
    }
    if (token.type === 'Keyword' &&
        (token.value === 'typeof' || token.value === 'void' ||
         token.value === 'delete')) {
      this.next();
      var arg2 = this.parseUnaryExpression();
      return this.node('UnaryExpression', token, {
        operator: token.value, argument: arg2, prefix: true
      });
    }
    if (token.type === 'Punctuator' &&
        (token.value === '++' || token.value === '--')) {
      this.next();
      var arg3 = this.parseUnaryExpression();
      if (!isValidAssignmentTarget(arg3) ||
          arg3.type === 'ObjectPattern' || arg3.type === 'ArrayPattern') {
        this.fail('Invalid left-hand side in prefix operation', token);
      }
      return this.node('UpdateExpression', token, {
        operator: token.value, argument: arg3, prefix: true
      });
    }
    if (this.isKeyword('await') && this.allowAwait) {
      this.next();
      var awaitArg = this.parseUnaryExpression();
      return this.node('AwaitExpression', token, { argument: awaitArg });
    }
    var expr = this.parseLeftHandSideExpression();
    // 後綴 ++/-- 不能與運算元之間換行。
    var post = this.current();
    if (post.type === 'Punctuator' &&
        (post.value === '++' || post.value === '--') &&
        !post.newlineBefore) {
      this.next();
      if (!isValidAssignmentTarget(expr)) {
        this.fail('Invalid left-hand side in postfix operation', post);
      }
      return this.node('UpdateExpression', post, {
        operator: post.value, argument: expr, prefix: false
      });
    }
    return expr;
  };

  // new / member / call / optional chain / tagged template。
  Parser.prototype.parseLeftHandSideExpression = function () {
    var token = this.current();
    var expr;
    if (this.isKeyword('new')) {
      this.next();
      if (this.matchPunct('.')) {
        var targetToken = this.next();
        if (targetToken.value !== 'target') {
          this.fail('Expected target after new.', targetToken);
        }
        expr = this.node('MetaProperty', token, {
          meta: this.identifierNode(token),
          property: this.identifierNode(targetToken)
        });
      } else {
        var callee = this.parseMemberOnlyExpression();
        var args = [];
        if (this.isPunct('(')) args = this.parseArguments();
        expr = this.node('NewExpression', token, {
          callee: callee, arguments: args
        });
      }
    } else {
      expr = this.parsePrimaryExpression();
    }
    return this.parseCallMemberSuffixes(expr);
  };

  // 只有 member 存取、沒有 call（new 的 callee 用）。
  Parser.prototype.parseMemberOnlyExpression = function () {
    var token = this.current();
    var expr;
    if (this.isKeyword('new')) {
      this.next();
      var callee = this.parseMemberOnlyExpression();
      var args = [];
      if (this.isPunct('(')) args = this.parseArguments();
      expr = this.node('NewExpression', token, {
        callee: callee, arguments: args
      });
    } else {
      expr = this.parsePrimaryExpression();
    }
    for (;;) {
      if (this.matchPunct('.')) {
        expr = this.parseMemberProperty(expr, false);
        continue;
      }
      if (this.isPunct('[')) {
        expr = this.parseComputedMember(expr, false);
        continue;
      }
      break;
    }
    return expr;
  };

  Parser.prototype.parseMemberProperty = function (object, optional) {
    var token = this.current();
    if (token.type === 'PrivateIdentifier') {
      this.next();
      return this.node('MemberExpression', token, {
        object: object,
        property: this.node('PrivateIdentifier', token, { name: token.value }),
        computed: false, optional: !!optional
      });
    }
    if (token.type === 'Identifier' || token.type === 'Keyword') {
      this.next();
      return this.node('MemberExpression', token, {
        object: object, property: this.identifierNode(token),
        computed: false, optional: !!optional
      });
    }
    this.fail('Unexpected token ' + token.value + ' after .');
    return null;
  };

  Parser.prototype.parseComputedMember = function (object, optional) {
    var token = this.expectPunct('[');
    var property = this.parseExpression();
    this.expectPunct(']');
    return this.node('MemberExpression', token, {
      object: object, property: property,
      computed: true, optional: !!optional
    });
  };

  Parser.prototype.parseArguments = function () {
    this.expectPunct('(');
    var args = [];
    while (!this.isPunct(')')) {
      if (this.matchPunct('...')) {
        var spreadArg = this.parseAssignmentExpression();
        args.push(this.node('SpreadElement', spreadArg.loc, {
          argument: spreadArg
        }));
      } else {
        args.push(this.parseAssignmentExpression());
      }
      if (!this.matchPunct(',')) break;
      if (this.isPunct(')')) break;
    }
    this.expectPunct(')');
    return args;
  };

  Parser.prototype.parseCallMemberSuffixes = function (expr) {
    for (;;) {
      var token = this.current();
      if (this.matchPunct('.')) {
        expr = this.parseMemberProperty(expr, false);
        continue;
      }
      if (this.isPunct('[')) {
        expr = this.parseComputedMember(expr, false);
        continue;
      }
      if (this.isPunct('?.')) {
        this.next();
        if (this.isPunct('(')) {
          var optArgs = this.parseArguments();
          expr = this.node('CallExpression', token, {
            callee: expr, arguments: optArgs, optional: true
          });
        } else if (this.isPunct('[')) {
          expr = this.parseComputedMember(expr, true);
        } else {
          expr = this.parseMemberProperty(expr, true);
        }
        continue;
      }
      if (this.isPunct('(')) {
        var args = this.parseArguments();
        expr = this.node('CallExpression', token, {
          callee: expr, arguments: args, optional: false
        });
        continue;
      }
      if (token.type === 'NoSubstitutionTemplate' ||
          token.type === 'TemplateHead') {
        var quasi = this.parseTemplateLiteral();
        expr = this.node('TaggedTemplateExpression', token, {
          tag: expr, quasi: quasi
        });
        continue;
      }
      break;
    }
    return expr;
  };

  Parser.prototype.parseTemplateLiteral = function () {
    var token = this.current();
    var quasis = [];
    var expressions = [];
    if (token.type === 'NoSubstitutionTemplate') {
      this.next();
      quasis.push(this.node('TemplateElement', token, {
        value: { cooked: token.value, raw: token.rawValue },
        tail: true
      }));
      return this.node('TemplateLiteral', token, {
        quasis: quasis, expressions: expressions
      });
    }
    if (token.type !== 'TemplateHead') {
      this.fail('Unexpected token ' + token.value + ' in template literal');
    }
    this.next();
    quasis.push(this.node('TemplateElement', token, {
      value: { cooked: token.value, raw: token.rawValue }, tail: false
    }));
    for (;;) {
      expressions.push(this.parseExpression());
      var part = this.current();
      if (part.type === 'TemplateMiddle') {
        this.next();
        quasis.push(this.node('TemplateElement', part, {
          value: { cooked: part.value, raw: part.rawValue }, tail: false
        }));
        continue;
      }
      if (part.type === 'TemplateTail') {
        this.next();
        quasis.push(this.node('TemplateElement', part, {
          value: { cooked: part.value, raw: part.rawValue }, tail: true
        }));
        break;
      }
      this.fail('Unexpected token ' + part.value + ' in template literal');
    }
    return this.node('TemplateLiteral', token, {
      quasis: quasis, expressions: expressions
    });
  };

  Parser.prototype.parsePrimaryExpression = function () {
    var token = this.current();

    if (token.type === 'Number' || token.type === 'String') {
      this.next();
      return this.node('Literal', token, {
        value: token.value, raw: token.raw
      });
    }
    if (token.type === 'RegularExpression') {
      this.next();
      var regex;
      try {
        regex = new RegExp(token.pattern, token.flags);
      } catch (err) {
        this.fail('Invalid regular expression: ' + err.message, token);
      }
      return this.node('Literal', token, {
        value: regex, raw: token.raw,
        regex: { pattern: token.pattern, flags: token.flags }
      });
    }
    if (token.type === 'NoSubstitutionTemplate' ||
        token.type === 'TemplateHead') {
      return this.parseTemplateLiteral();
    }
    if (token.type === 'PrivateIdentifier') {
      // #x in obj 形式。
      this.next();
      return this.node('PrivateIdentifier', token, { name: token.value });
    }
    if (this.isPunct('(')) {
      this.next();
      var inner = this.parseExpression();
      this.expectPunct(')');
      return inner;
    }
    if (this.isPunct('[')) return this.parseArrayLiteral();
    if (this.isPunct('{')) return this.parseObjectLiteral();

    if (token.type === 'Keyword') {
      switch (token.value) {
        case 'true':
          this.next();
          return this.node('Literal', token, { value: true, raw: 'true' });
        case 'false':
          this.next();
          return this.node('Literal', token, { value: false, raw: 'false' });
        case 'null':
          this.next();
          return this.node('Literal', token, { value: null, raw: 'null' });
        case 'this':
          this.next();
          return this.node('ThisExpression', token, {});
        case 'super':
          this.next();
          return this.node('Super', token, {});
        case 'function':
          return this.parseFunctionExpression();
        case 'class':
          return this.parseClass(false);
        case 'import': {
          this.next();
          if (this.matchPunct('.')) {
            var metaToken = this.next();
            return this.node('MetaProperty', token, {
              meta: this.identifierNode(token),
              property: this.identifierNode(metaToken)
            });
          }
          this.expectPunct('(');
          var sourceArg = this.parseAssignmentExpression();
          this.expectPunct(')');
          return this.node('ImportExpression', token, { source: sourceArg });
        }
        case 'yield':
        case 'let':
        case 'static':
          // 非嚴格模式下可作識別字。
          this.next();
          return this.identifierNode(token);
        default:
          break;
      }
    }

    if (token.type === 'Identifier') {
      // async function 表達式
      if (token.value === 'async' && this.isKeyword('function', 1) &&
          !this.peekAt(1).newlineBefore) {
        return this.parseFunctionExpression();
      }
      this.next();
      return this.identifierNode(token);
    }

    this.fail('Unexpected token ' + token.value);
    return null;
  };

  Parser.prototype.parseArrayLiteral = function () {
    var token = this.expectPunct('[');
    var elements = [];
    while (!this.isPunct(']')) {
      if (this.matchPunct(',')) { elements.push(null); continue; }
      if (this.matchPunct('...')) {
        var spreadArg = this.parseAssignmentExpression();
        elements.push(this.node('SpreadElement', spreadArg.loc, {
          argument: spreadArg
        }));
      } else {
        elements.push(this.parseAssignmentExpression());
      }
      if (!this.matchPunct(',')) break;
      if (this.isPunct(']')) break;
    }
    this.expectPunct(']');
    return this.node('ArrayExpression', token, { elements: elements });
  };

  Parser.prototype.parseObjectLiteral = function () {
    var token = this.expectPunct('{');
    var properties = [];
    while (!this.isPunct('}')) {
      if (this.matchPunct('...')) {
        var spreadArg = this.parseAssignmentExpression();
        properties.push(this.node('SpreadElement', spreadArg.loc, {
          argument: spreadArg
        }));
      } else {
        properties.push(this.parseObjectProperty());
      }
      if (!this.matchPunct(',')) break;
      if (this.isPunct('}')) break;
    }
    this.expectPunct('}');
    return this.node('ObjectExpression', token, { properties: properties });
  };

  Parser.prototype.parseObjectProperty = function () {
    var token = this.current();
    var kind = 'init';
    var isAsync = false;
    var generator = false;

    function modifierAhead(parser, name) {
      if (!parser.isIdentifier(name)) return false;
      var after = parser.peekAt(1);
      if (after.type === 'Punctuator' &&
          (after.value === ':' || after.value === ',' ||
           after.value === '}' || after.value === '(' ||
           after.value === '=')) {
        return false;
      }
      return true;
    }

    if (modifierAhead(this, 'async')) {
      this.next();
      isAsync = true;
      if (this.matchPunct('*')) generator = true;
    } else if (this.matchPunct('*')) {
      generator = true;
    }
    if (!isAsync && !generator &&
        (modifierAhead(this, 'get') || modifierAhead(this, 'set'))) {
      kind = this.next().value;
    }

    var keyInfo = this.parsePropertyKey();
    var key = keyInfo.key;

    // 方法：key ( params ) { body }
    if (this.isPunct('(')) {
      var rest = this.parseFunctionRest(isAsync, generator);
      var fn = this.node('FunctionExpression', token, {
        id: null, params: rest.params, body: rest.body,
        generator: generator, async: isAsync, expression: true
      });
      return this.node('Property', token, {
        key: key, value: fn, computed: keyInfo.computed,
        kind: kind, shorthand: false, method: kind === 'init'
      });
    }
    if (kind !== 'init') {
      this.fail('Getter/setter requires a method body');
    }
    if (this.matchPunct(':')) {
      var value = this.parseAssignmentExpression();
      return this.node('Property', token, {
        key: key, value: value, computed: keyInfo.computed,
        kind: 'init', shorthand: false, method: false
      });
    }
    // shorthand：{x} 或解構預設 {x = 1}（後者在轉 pattern 時處理）。
    if (key.type !== 'Identifier' || keyInfo.computed) {
      this.fail("Expected ':' after property key");
    }
    var shorthandValue = key;
    if (this.matchPunct('=')) {
      var defaultValue = this.parseAssignmentExpression();
      shorthandValue = this.node('AssignmentPattern', token, {
        left: key, right: defaultValue
      });
    }
    return this.node('Property', token, {
      key: key, value: shorthandValue, computed: false,
      kind: 'init', shorthand: true, method: false
    });
  };

  // 把物件/陣列字面值轉成解構 pattern（賦值解構用）。
  Parser.prototype.convertToPattern = function (node) {
    if (node.type === 'ArrayExpression') {
      var elements = [];
      for (var i = 0; i < node.elements.length; i++) {
        var el = node.elements[i];
        if (el === null) { elements.push(null); continue; }
        if (el.type === 'SpreadElement') {
          elements.push({
            type: 'RestElement', loc: el.loc,
            argument: this.convertToPattern(el.argument)
          });
          continue;
        }
        elements.push(this.convertToPattern(el));
      }
      return { type: 'ArrayPattern', loc: node.loc, elements: elements };
    }
    if (node.type === 'ObjectExpression') {
      var properties = [];
      for (var j = 0; j < node.properties.length; j++) {
        var prop = node.properties[j];
        if (prop.type === 'SpreadElement') {
          properties.push({
            type: 'RestElement', loc: prop.loc,
            argument: prop.argument
          });
          continue;
        }
        if (prop.kind !== 'init' || prop.method) {
          this.fail('Invalid destructuring assignment target', {
            line: prop.loc.line, col: prop.loc.col
          });
        }
        properties.push({
          type: 'Property', loc: prop.loc,
          key: prop.key, computed: prop.computed,
          value: this.convertToPattern(prop.value),
          kind: 'init', shorthand: prop.shorthand, method: false
        });
      }
      return { type: 'ObjectPattern', loc: node.loc, properties: properties };
    }
    if (node.type === 'AssignmentExpression' && node.operator === '=') {
      return {
        type: 'AssignmentPattern', loc: node.loc,
        left: this.convertToPattern(node.left), right: node.right
      };
    }
    return node;
  };

  function parse(src) {
    var parser = new Parser(src);
    return parser.parseProgram();
  }

  /* ================================================================
   * 九、作用域（Environment）
   * 詞彙作用域鏈：block/function/lexical（頂層 let/const/class）/
   * global（背後是 globalObj 屬性）/ object（with 語句）/ class 名稱。
   * var 與函式宣告提升（hoisting）到最近的 function/global 作用域；
   * let/const/class 在區塊進入時預先宣告為未初始化（TDZ 近似）。
   * ================================================================ */

  function Env(parent, kind) {
    this.parent = parent || null;
    this.kind = kind || 'block';
    this.vars = Object.create(null);
    this.object = null;          // with 語句的物件
    this.globalObj = null;       // kind==='global' 時的 global 物件
    this.hasThis = false;
    this.thisValue = undefined;
    this.thisInitialized = true; // derived class constructor 的 this TDZ
    this.homeObject = null;      // super 屬性查找的起點
    this.superClass = undefined; // super() 呼叫目標
    this.newTarget = undefined;
    this.strict = parent ? parent.strict : false;
    this.isArrowEnv = false;
  }

  Env.prototype.declare = function (name, kind, value, initialized) {
    this.vars[name] = {
      kind: kind, value: value,
      initialized: initialized !== false,
      runId: currentCtx ? currentCtx.runId : 0
    };
  };

  Env.prototype.rootGlobalObj = function () {
    var env = this;
    while (env) {
      if (env.kind === 'global') return env.globalObj;
      env = env.parent;
    }
    return currentCtx ? currentCtx.globalObj : null;
  };

  Env.prototype.lookupThis = function (node) {
    var env = this;
    while (env) {
      if (env.hasThis) {
        if (!env.thisInitialized) {
          throw referenceError(
            "Must call super constructor in derived class before accessing 'this'",
            node);
        }
        return env.thisValue;
      }
      env = env.parent;
    }
    var globalObj = this.rootGlobalObj();
    return globalObj || undefined;
  };

  Env.prototype.lookupSuperClass = function () {
    var env = this;
    while (env) {
      if (env.superClass !== undefined) return env.superClass;
      if (env.hasThis && !env.isArrowEnv) return undefined;
      env = env.parent;
    }
    return undefined;
  };

  Env.prototype.lookupHomeObject = function () {
    var env = this;
    while (env) {
      if (env.homeObject) return env.homeObject;
      if (env.hasThis && !env.isArrowEnv) return null;
      env = env.parent;
    }
    return null;
  };

  Env.prototype.lookupNewTarget = function () {
    var env = this;
    while (env) {
      if (env.hasThis && !env.isArrowEnv) return env.newTarget;
      env = env.parent;
    }
    return undefined;
  };

  // 找綁定所在環境；回傳 {env, binding} 或 {env:globalEnv, global:true}
  // 或 {env:objectEnv, object:true}，找不到回傳 null。
  function findBinding(env, name) {
    var cur = env;
    while (cur) {
      if (cur.kind === 'object' && cur.object !== null &&
          name in Object(cur.object)) {
        // Symbol.unscopables 近似忽略。
        return { env: cur, object: true };
      }
      if (Object.prototype.hasOwnProperty.call(cur.vars, name)) {
        return { env: cur, binding: cur.vars[name] };
      }
      if (cur.kind === 'global' && cur.globalObj &&
          name in cur.globalObj) {
        return { env: cur, global: true };
      }
      cur = cur.parent;
    }
    return null;
  }

  function envHas(env, name) {
    return findBinding(env, name) !== null;
  }

  function envGet(env, name, node) {
    var found = findBinding(env, name);
    if (!found) {
      throw referenceError(name + ' is not defined', node);
    }
    if (found.object) return found.env.object[name];
    if (found.global) return found.env.globalObj[name];
    if (!found.binding.initialized) {
      throw referenceError(
        "Cannot access '" + name + "' before initialization", node);
    }
    return found.binding.value;
  }

  function envSet(env, name, value, node) {
    var found = findBinding(env, name);
    if (!found) {
      if (env.strict) {
        throw referenceError(name + ' is not defined', node);
      }
      var globalObj = env.rootGlobalObj();
      if (globalObj) {
        globalObj[name] = value;
        return value;
      }
      throw referenceError(name + ' is not defined', node);
    }
    if (found.object) {
      found.env.object[name] = value;
      return value;
    }
    if (found.global) {
      return setProperty(found.env.globalObj, name, value, node, env.strict);
    }
    if (!found.binding.initialized) {
      throw referenceError(
        "Cannot access '" + name + "' before initialization", node);
    }
    if (found.binding.kind === 'const' || found.binding.kind === 'class') {
      throw typeError('Assignment to constant variable.', node);
    }
    if (found.binding.kind === 'function-name') {
      if (env.strict) throw typeError('Assignment to constant variable.', node);
      return value;
    }
    found.binding.value = value;
    return value;
  }

  // var/function 提升目標：最近的 function 或 global/lexical 頂層。
  function varScopeOf(env) {
    var cur = env;
    while (cur) {
      if (cur.kind === 'function' || cur.kind === 'global' ||
          cur.kind === 'lexical') {
        return cur;
      }
      cur = cur.parent;
    }
    return env;
  }

  function declareVar(env, name) {
    var scope = varScopeOf(env);
    if (scope.kind === 'global') {
      if (!(name in scope.globalObj)) {
        Object.defineProperty(scope.globalObj, name, {
          value: undefined, writable: true,
          enumerable: true, configurable: true
        });
      }
      return;
    }
    if (scope.kind === 'lexical') {
      // 頂層 var 應掛到 globalObj，lexical 環境的 parent 即 global。
      var globalEnv = scope.parent;
      if (globalEnv && globalEnv.kind === 'global' &&
          !(name in globalEnv.globalObj)) {
        Object.defineProperty(globalEnv.globalObj, name, {
          value: undefined, writable: true,
          enumerable: true, configurable: true
        });
      }
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(scope.vars, name)) {
      scope.declare(name, 'var', undefined, true);
    }
  }

  function setVarValue(env, name, value, node) {
    var scope = varScopeOf(env);
    if (scope.kind === 'global') {
      scope.globalObj[name] = value;
      return value;
    }
    if (scope.kind === 'lexical') {
      scope.parent.globalObj[name] = value;
      return value;
    }
    if (!Object.prototype.hasOwnProperty.call(scope.vars, name)) {
      scope.declare(name, 'var', value, true);
    } else {
      scope.vars[name].value = value;
      scope.vars[name].initialized = true;
    }
    return value;
  }

  // 收集 pattern 內所有綁定名稱。
  function collectPatternNames(pattern, out) {
    out = out || [];
    if (!pattern) return out;
    switch (pattern.type) {
      case 'Identifier':
        out.push(pattern.name);
        break;
      case 'ArrayPattern':
        pattern.elements.forEach(function (el) {
          collectPatternNames(el, out);
        });
        break;
      case 'ObjectPattern':
        pattern.properties.forEach(function (prop) {
          if (prop.type === 'RestElement') {
            collectPatternNames(prop.argument, out);
          } else {
            collectPatternNames(prop.value, out);
          }
        });
        break;
      case 'RestElement':
        collectPatternNames(pattern.argument, out);
        break;
      case 'AssignmentPattern':
        collectPatternNames(pattern.left, out);
        break;
      default:
        break;
    }
    return out;
  }

  // 提升掃描：遞迴收集 var 宣告與函式宣告（不進巢狀函式/類別）。
  function hoistDeclarations(statements, env) {
    for (var i = 0; i < statements.length; i++) {
      hoistFromStatement(statements[i], env);
    }
  }

  function hoistFromStatement(stmt, env) {
    if (!stmt) return;
    switch (stmt.type) {
      case 'VariableDeclaration':
        if (stmt.kind === 'var') {
          stmt.declarations.forEach(function (decl) {
            collectPatternNames(decl.id).forEach(function (name) {
              declareVar(env, name);
            });
          });
        }
        break;
      case 'FunctionDeclaration':
        if (stmt.id) {
          var fn = makeFunction(stmt, env, { name: stmt.id.name });
          declareVar(env, stmt.id.name);
          setVarValue(env, stmt.id.name, fn, stmt);
        }
        break;
      case 'BlockStatement':
        hoistDeclarations(stmt.body, env);
        break;
      case 'IfStatement':
        hoistFromStatement(stmt.consequent, env);
        hoistFromStatement(stmt.alternate, env);
        break;
      case 'ForStatement':
        if (stmt.init && stmt.init.type === 'VariableDeclaration') {
          hoistFromStatement(stmt.init, env);
        }
        hoistFromStatement(stmt.body, env);
        break;
      case 'ForInStatement':
      case 'ForOfStatement':
        if (stmt.left && stmt.left.type === 'VariableDeclaration') {
          hoistFromStatement(stmt.left, env);
        }
        hoistFromStatement(stmt.body, env);
        break;
      case 'WhileStatement':
      case 'DoWhileStatement':
      case 'WithStatement':
      case 'LabeledStatement':
        hoistFromStatement(stmt.body, env);
        break;
      case 'SwitchStatement':
        stmt.cases.forEach(function (c) {
          hoistDeclarations(c.consequent, env);
        });
        break;
      case 'TryStatement':
        hoistFromStatement(stmt.block, env);
        if (stmt.handler) hoistFromStatement(stmt.handler.body, env);
        if (stmt.finalizer) hoistFromStatement(stmt.finalizer, env);
        break;
      case 'ExportNamedDeclaration':
      case 'ExportDefaultDeclaration':
        if (stmt.declaration) hoistFromStatement(stmt.declaration, env);
        break;
      default:
        break;
    }
  }

  // 區塊進入時預宣告 let/const/class（TDZ），並檢查重複宣告。
  function predeclareLexical(statements, env, allowRedeclareAcrossRuns) {
    for (var i = 0; i < statements.length; i++) {
      var stmt = statements[i];
      var decl = stmt;
      if (stmt.type === 'ExportNamedDeclaration' ||
          stmt.type === 'ExportDefaultDeclaration') {
        decl = stmt.declaration;
      }
      if (!decl) continue;
      if (decl.type === 'VariableDeclaration' && decl.kind !== 'var') {
        decl.declarations.forEach(function (d) {
          collectPatternNames(d.id).forEach(function (name) {
            declareLexical(env, name, decl.kind, decl,
              allowRedeclareAcrossRuns);
          });
        });
      } else if (decl.type === 'ClassDeclaration' && decl.id) {
        declareLexical(env, decl.id.name, 'class', decl,
          allowRedeclareAcrossRuns);
      }
    }
  }

  function declareLexical(env, name, kind, node, allowRedeclareAcrossRuns) {
    if (Object.prototype.hasOwnProperty.call(env.vars, name)) {
      var existing = env.vars[name];
      var sameRun = currentCtx && existing.runId === currentCtx.runId;
      if (sameRun || !allowRedeclareAcrossRuns) {
        throw syntaxErrorAt(
          "Identifier '" + name + "' has already been declared",
          node && node.loc ? node.loc.line : 1,
          node && node.loc ? node.loc.col : 1);
      }
      // REPL/console：跨 run 重新宣告 let/const 允許覆寫（近似）。
      delete env.vars[name];
    }
    env.declare(name, kind, undefined, false);
  }

  function initializeLexical(env, name, value) {
    if (Object.prototype.hasOwnProperty.call(env.vars, name)) {
      env.vars[name].value = value;
      env.vars[name].initialized = true;
      env.vars[name].runId = currentCtx ? currentCtx.runId : 0;
    } else {
      env.declare(name, 'let', value, true);
    }
  }

  /* ================================================================
   * 十、語句執行
   * execStatement 回傳 completion value（EMPTY 表示無值），
   * 供 run()/evaluateExpression() 取得最後表達式的值。
   * ================================================================ */

  function execStatements(statements, env) {
    var completion = EMPTY;
    for (var i = 0; i < statements.length; i++) {
      var value = execStatement(statements[i], env);
      if (value !== EMPTY) completion = value;
    }
    return completion;
  }

  function execBlock(block, env) {
    var blockEnv = new Env(env, 'block');
    predeclareLexical(block.body, blockEnv, false);
    return execStatements(block.body, blockEnv);
  }

  function execStatement(stmt, env) {
    step(stmt);
    switch (stmt.type) {
      case 'EmptyStatement':
      case 'DebuggerStatement':
        return EMPTY;
      case 'ExpressionStatement':
        return evalExpression(stmt.expression, env);
      case 'BlockStatement':
        return execBlock(stmt, env);
      case 'VariableDeclaration':
        execVariableDeclaration(stmt, env);
        return EMPTY;
      case 'FunctionDeclaration':
        // 已在 hoisting 時建立；區塊層級函式在此綁定到區塊作用域。
        if (stmt.id && env.kind === 'block') {
          var blockFn = makeFunction(stmt, env, { name: stmt.id.name });
          if (!Object.prototype.hasOwnProperty.call(env.vars, stmt.id.name)) {
            env.declare(stmt.id.name, 'function', blockFn, true);
          } else {
            env.vars[stmt.id.name].value = blockFn;
            env.vars[stmt.id.name].initialized = true;
          }
        }
        return EMPTY;
      case 'ClassDeclaration': {
        var klass = evalClass(stmt, env, stmt.id ? stmt.id.name : null);
        if (stmt.id) initializeLexical(env, stmt.id.name, klass);
        return EMPTY;
      }
      case 'IfStatement':
        if (toBoolean(evalExpression(stmt.test, env))) {
          return execStatement(stmt.consequent, env);
        }
        if (stmt.alternate) return execStatement(stmt.alternate, env);
        return EMPTY;
      case 'WhileStatement':
        return execWhile(stmt, env, null);
      case 'DoWhileStatement':
        return execDoWhile(stmt, env, null);
      case 'ForStatement':
        return execFor(stmt, env, null);
      case 'ForInStatement':
        return execForIn(stmt, env, null);
      case 'ForOfStatement':
        return execForOf(stmt, env, null);
      case 'SwitchStatement':
        return execSwitch(stmt, env, null);
      case 'TryStatement':
        return execTry(stmt, env);
      case 'ThrowStatement':
        throw evalExpression(stmt.argument, env);
      case 'ReturnStatement':
        throw signal('return',
          stmt.argument ? evalExpression(stmt.argument, env) : undefined);
      case 'BreakStatement':
        throw signal('break', undefined,
          stmt.label ? stmt.label.name : null);
      case 'ContinueStatement':
        throw signal('continue', undefined,
          stmt.label ? stmt.label.name : null);
      case 'LabeledStatement':
        return execLabeled(stmt, env);
      case 'WithStatement': {
        var obj = toObject(evalExpression(stmt.object, env), stmt);
        var withEnv = new Env(env, 'object');
        withEnv.object = obj;
        return execStatement(stmt.body, withEnv);
      }
      case 'ImportDeclaration':
        // 模組載入近似：綁定宣告為 undefined。
        stmt.specifiers.forEach(function (spec) {
          if (spec.local && !envHas(env, spec.local.name)) {
            env.declare(spec.local.name, 'const', undefined, true);
          }
        });
        return EMPTY;
      case 'ExportNamedDeclaration':
      case 'ExportDefaultDeclaration':
        if (stmt.declaration) {
          if (stmt.declaration.type === 'VariableDeclaration' ||
              stmt.declaration.type === 'FunctionDeclaration' ||
              stmt.declaration.type === 'ClassDeclaration') {
            return execStatement(stmt.declaration, env);
          }
          return evalExpression(stmt.declaration, env);
        }
        return EMPTY;
      case 'ExportAllDeclaration':
        return EMPTY;
      default:
        throw typeError('Unsupported statement ' + stmt.type, stmt);
    }
  }

  function execVariableDeclaration(stmt, env) {
    for (var i = 0; i < stmt.declarations.length; i++) {
      var decl = stmt.declarations[i];
      var value = decl.init
        ? evalExpression(decl.init, env)
        : undefined;
      if (decl.init && decl.id.type === 'Identifier' &&
          isAnonymousFunctionNode(decl.init)) {
        inferFunctionName(value, decl.id.name);
      }
      bindPattern(decl.id, value, env, stmt.kind, decl);
    }
  }

  function isAnonymousFunctionNode(node) {
    return node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression' ||
      node.type === 'ClassExpression';
  }

  function inferFunctionName(fn, name) {
    if (typeof fn === 'function' && fn._interp && !fn._interp.name) {
      fn._interp.name = name;
      try {
        Object.defineProperty(fn, 'name', { value: name, configurable: true });
      } catch (ignore) { /* name 屬性不可寫就跳過 */ }
    }
  }

  // 把值綁定到 pattern（宣告形式）。kind: var/let/const/param/catch。
  function bindPattern(pattern, value, env, kind, node) {
    switch (pattern.type) {
      case 'Identifier': {
        if (kind === 'var') {
          declareVar(env, pattern.name);
          if (value !== undefined || nodeHasInit(node)) {
            setVarValue(env, pattern.name, value, node);
          }
        } else if (kind === 'param' || kind === 'catch') {
          env.declare(pattern.name, 'let', value, true);
        } else {
          initializeLexical(env, pattern.name, value);
        }
        return;
      }
      case 'AssignmentPattern': {
        var actual = value === undefined
          ? evalExpression(pattern.right, env)
          : value;
        bindPattern(pattern.left, actual, env, kind, node);
        return;
      }
      case 'ArrayPattern': {
        bindArrayPattern(pattern, value, env, kind, node, false);
        return;
      }
      case 'ObjectPattern': {
        bindObjectPattern(pattern, value, env, kind, node, false);
        return;
      }
      case 'RestElement':
        bindPattern(pattern.argument, value, env, kind, node);
        return;
      default:
        throw typeError('Invalid binding pattern ' + pattern.type, node);
    }
  }

  function nodeHasInit(node) {
    return !!(node && node.type === 'VariableDeclarator' && node.init);
  }

  function bindArrayPattern(pattern, value, env, kind, node, isAssignment) {
    var iterator = getIterator(value, node, env);
    var exhausted = false;
    try {
      for (var i = 0; i < pattern.elements.length; i++) {
        var element = pattern.elements[i];
        if (element && element.type === 'RestElement') {
          var rest = [];
          if (!exhausted) {
            for (;;) {
              var item = iteratorNext(iterator, node);
              if (item === ITER_DONE) { exhausted = true; break; }
              rest.push(item);
            }
          }
          assignOrBind(element.argument, rest, env, kind, node, isAssignment);
          continue;
        }
        var nextValue = undefined;
        if (!exhausted) {
          var next = iteratorNext(iterator, node);
          if (next === ITER_DONE) exhausted = true;
          else nextValue = next;
        }
        if (element === null) continue;
        assignOrBind(element, nextValue, env, kind, node, isAssignment);
      }
    } catch (err) {
      if (!exhausted) iteratorClose(iterator, node);
      throw err;
    }
    if (!exhausted) iteratorClose(iterator, node);
  }

  function bindObjectPattern(pattern, value, env, kind, node, isAssignment) {
    if (value === null || value === undefined) {
      throw typeError(
        'Cannot destructure ' + describeValueForError(value) +
        ' as it is ' + describeValueForError(value) + '.', node);
    }
    var obj = toObject(value, node);
    var pickedKeys = [];
    for (var i = 0; i < pattern.properties.length; i++) {
      var prop = pattern.properties[i];
      if (prop.type === 'RestElement') {
        var rest = {};
        copyOwnEnumerable(rest, obj, pickedKeys, node);
        assignOrBind(prop.argument, rest, env, kind, node, isAssignment);
        continue;
      }
      var key = prop.computed
        ? toPropertyKey(evalExpression(prop.key, env), node)
        : (prop.key.type === 'PrivateIdentifier'
            ? privateKey(prop.key.name)
            : String(prop.key.name !== undefined ? prop.key.name : prop.key.value));
      pickedKeys.push(key);
      var propValue = getProperty(obj, key, node, env);
      assignOrBind(prop.value, propValue, env, kind, node, isAssignment);
    }
  }

  function assignOrBind(target, value, env, kind, node, isAssignment) {
    if (target.type === 'AssignmentPattern') {
      var actual = value === undefined
        ? evalExpression(target.right, env)
        : value;
      assignOrBind(target.left, actual, env, kind, node, isAssignment);
      return;
    }
    if (isAssignment) {
      assignToTarget(target, value, env, node);
    } else {
      bindPattern(target, value, env, kind, node);
    }
  }

  // 賦值解構/一般賦值目標：Identifier、Member、巢狀 pattern。
  function assignToTarget(target, value, env, node) {
    switch (target.type) {
      case 'Identifier':
        envSet(env, target.name, value, node);
        return value;
      case 'MemberExpression': {
        var ref = evalReference(target, env);
        ref.set(value);
        return value;
      }
      case 'ArrayPattern':
        bindArrayPattern(target, value, env, null, node, true);
        return value;
      case 'ObjectPattern':
        bindObjectPattern(target, value, env, null, node, true);
        return value;
      case 'AssignmentPattern': {
        var actual = value === undefined
          ? evalExpression(target.right, env)
          : value;
        return assignToTarget(target.left, actual, env, node);
      }
      default:
        throw typeError('Invalid assignment target', node);
    }
  }

  function execLabeled(stmt, env) {
    var label = stmt.label.name;
    var body = stmt.body;
    try {
      switch (body.type) {
        case 'WhileStatement': return execWhile(body, env, label);
        case 'DoWhileStatement': return execDoWhile(body, env, label);
        case 'ForStatement': return execFor(body, env, label);
        case 'ForInStatement': return execForIn(body, env, label);
        case 'ForOfStatement': return execForOf(body, env, label);
        case 'SwitchStatement': return execSwitch(body, env, label);
        default: return execStatement(body, env);
      }
    } catch (err) {
      if (isSignal(err) && err.kind === 'break' && err.label === label) {
        return EMPTY;
      }
      throw err;
    }
  }

  // 迴圈主體執行：處理 break/continue 訊號，回傳 'break'/'continue'/'normal'。
  function execLoopBody(body, env, label) {
    try {
      execStatement(body, env);
      return 'normal';
    } catch (err) {
      if (isSignal(err)) {
        if (err.kind === 'break' &&
            (err.label === null || err.label === label)) return 'break';
        if (err.kind === 'continue' &&
            (err.label === null || err.label === label)) return 'continue';
      }
      throw err;
    }
  }

  function execWhile(stmt, env, label) {
    for (;;) {
      step(stmt);
      if (!toBoolean(evalExpression(stmt.test, env))) break;
      if (execLoopBody(stmt.body, env, label) === 'break') break;
    }
    return EMPTY;
  }

  function execDoWhile(stmt, env, label) {
    for (;;) {
      step(stmt);
      if (execLoopBody(stmt.body, env, label) === 'break') break;
      if (!toBoolean(evalExpression(stmt.test, env))) break;
    }
    return EMPTY;
  }

  function execFor(stmt, env, label) {
    var loopEnv = env;
    var perIterationNames = null;
    if (stmt.init) {
      if (stmt.init.type === 'VariableDeclaration') {
        if (stmt.init.kind === 'var') {
          execVariableDeclaration(stmt.init, env);
        } else {
          loopEnv = new Env(env, 'block');
          predeclareLexical([stmt.init], loopEnv, false);
          execVariableDeclaration(stmt.init, loopEnv);
          perIterationNames = [];
          stmt.init.declarations.forEach(function (d) {
            collectPatternNames(d.id, perIterationNames);
          });
        }
      } else {
        evalExpression(stmt.init, env);
      }
    }
    var iterationEnv = loopEnv;
    for (;;) {
      step(stmt);
      if (stmt.test &&
          !toBoolean(evalExpression(stmt.test, iterationEnv))) {
        break;
      }
      // let/const 每輪新綁定，讓閉包各自捕獲（for-let 語意）。
      var bodyEnv = iterationEnv;
      if (perIterationNames) {
        bodyEnv = new Env(env, 'block');
        perIterationNames.forEach(function (name) {
          var current = envGet(iterationEnv, name, stmt);
          bodyEnv.declare(name, stmt.init.kind, current, true);
        });
      }
      var result = execLoopBody(stmt.body, bodyEnv, label);
      if (result === 'break') break;
      if (perIterationNames) {
        // 下一輪環境繼承本輪可能被修改的值，再執行 update。
        var nextEnv = new Env(env, 'block');
        perIterationNames.forEach(function (name) {
          nextEnv.declare(name, stmt.init.kind,
            envGet(bodyEnv, name, stmt), true);
        });
        iterationEnv = nextEnv;
      }
      if (stmt.update) evalExpression(stmt.update, iterationEnv);
    }
    return EMPTY;
  }

  function forLoopTargetSetup(left, env) {
    // 回傳 {bind(value), kind}：宣告或賦值目標的每輪綁定方式。
    if (left.type === 'VariableDeclaration') {
      var decl = left.declarations[0];
      return {
        isDeclaration: true,
        kind: left.kind,
        pattern: decl.id
      };
    }
    return { isDeclaration: false, kind: null, pattern: left };
  }

  function execForIn(stmt, env, label) {
    var target = evalExpression(stmt.right, env);
    if (target === null || target === undefined) return EMPTY;
    var obj = toObject(target, stmt);
    var keys = enumerateKeys(obj);
    var setup = forLoopTargetSetup(stmt.left, env);
    for (var i = 0; i < keys.length; i++) {
      step(stmt);
      var key = keys[i];
      // 列舉中途被刪除的屬性跳過。
      if (!(key in obj)) continue;
      var iterationEnv = env;
      if (setup.isDeclaration && setup.kind !== 'var') {
        iterationEnv = new Env(env, 'block');
        collectPatternNames(setup.pattern).forEach(function (name) {
          iterationEnv.declare(name, setup.kind, undefined, false);
        });
        bindPattern(setup.pattern, key, iterationEnv, setup.kind, stmt);
      } else if (setup.isDeclaration) {
        bindPattern(setup.pattern, key, env, 'var', stmt);
      } else {
        assignToTarget(setup.pattern, key, env, stmt);
      }
      if (execLoopBody(stmt.body, iterationEnv, label) === 'break') break;
    }
    return EMPTY;
  }

  function execForOf(stmt, env, label) {
    var target = evalExpression(stmt.right, env);
    var iterator = getIterator(target, stmt, env);
    var setup = forLoopTargetSetup(stmt.left, env);
    var exhausted = false;
    try {
      for (;;) {
        step(stmt);
        var item = iteratorNext(iterator, stmt);
        if (item === ITER_DONE) { exhausted = true; break; }
        var value = item;
        if (stmt.await) value = unwrapAwait(value, stmt);
        var iterationEnv = env;
        if (setup.isDeclaration && setup.kind !== 'var') {
          iterationEnv = new Env(env, 'block');
          collectPatternNames(setup.pattern).forEach(function (name) {
            iterationEnv.declare(name, setup.kind, undefined, false);
          });
          bindPattern(setup.pattern, value, iterationEnv, setup.kind, stmt);
        } else if (setup.isDeclaration) {
          bindPattern(setup.pattern, value, env, 'var', stmt);
        } else {
          assignToTarget(setup.pattern, value, env, stmt);
        }
        if (execLoopBody(stmt.body, iterationEnv, label) === 'break') break;
      }
    } catch (err) {
      if (!exhausted) iteratorClose(iterator, stmt);
      throw err;
    }
    return EMPTY;
  }

  function execSwitch(stmt, env, label) {
    var discriminant = evalExpression(stmt.discriminant, env);
    var switchEnv = new Env(env, 'block');
    stmt.cases.forEach(function (c) {
      predeclareLexical(c.consequent, switchEnv, false);
    });
    var startIndex = -1;
    var defaultIndex = -1;
    for (var i = 0; i < stmt.cases.length; i++) {
      var c = stmt.cases[i];
      if (c.test === null) { defaultIndex = i; continue; }
      var caseValue = evalExpression(c.test, switchEnv);
      if (strictEqual(discriminant, caseValue)) {
        startIndex = i;
        break;
      }
    }
    if (startIndex === -1) startIndex = defaultIndex;
    if (startIndex === -1) return EMPTY;
    var completion = EMPTY;
    try {
      for (var j = startIndex; j < stmt.cases.length; j++) {
        var value = execStatements(stmt.cases[j].consequent, switchEnv);
        if (value !== EMPTY) completion = value;
      }
    } catch (err) {
      if (isSignal(err) && err.kind === 'break' &&
          (err.label === null || err.label === label)) {
        return completion;
      }
      throw err;
    }
    return completion;
  }

  function execTry(stmt, env) {
    var completion = EMPTY;
    try {
      try {
        completion = execBlock(stmt.block, env);
      } catch (err) {
        if (isSignal(err) || !stmt.handler) throw err;
        var catchEnv = new Env(env, 'block');
        if (stmt.handler.param) {
          collectPatternNames(stmt.handler.param).forEach(function (name) {
            catchEnv.declare(name, 'let', undefined, false);
          });
          bindPattern(stmt.handler.param, err, catchEnv, 'catch', stmt);
        }
        // catch 區塊的 let/const 與參數同層（近似）。
        predeclareLexical(stmt.handler.body.body, catchEnv, false);
        completion = execStatements(stmt.handler.body.body, catchEnv);
      }
    } finally {
      if (stmt.finalizer) {
        var finallyValue = execBlock(stmt.finalizer, env);
        if (finallyValue !== EMPTY) completion = finallyValue;
      }
    }
    return completion;
  }

  /* ================================================================
   * 十一、表達式求值
   * ================================================================ */

  function evalExpression(node, env) {
    step(node);
    switch (node.type) {
      case 'Literal':
        // regex literal 每次求值產生新 RegExp（lastIndex 獨立）。
        if (node.regex) return new RegExp(node.regex.pattern, node.regex.flags);
        return node.value;
      case 'Identifier':
        return envGet(env, node.name, node);
      case 'ThisExpression':
        return env.lookupThis(node);
      case 'Super':
        throw referenceError('super is only valid in class methods', node);
      case 'PrivateIdentifier':
        throw referenceError(
          'Private field ' + node.name + ' must be declared in an enclosing class',
          node);
      case 'ArrayExpression':
        return evalArrayLiteral(node, env);
      case 'ObjectExpression':
        return evalObjectLiteral(node, env);
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        return makeFunction(node, env, {});
      case 'ClassExpression':
        return evalClass(node, env, node.id ? node.id.name : null);
      case 'TemplateLiteral':
        return evalTemplateLiteral(node, env);
      case 'TaggedTemplateExpression':
        return evalTaggedTemplate(node, env);
      case 'MemberExpression':
      case 'CallExpression':
        return evalChain(node, env);
      case 'NewExpression':
        return evalNew(node, env);
      case 'UnaryExpression':
        return evalUnary(node, env);
      case 'UpdateExpression':
        return evalUpdate(node, env);
      case 'BinaryExpression':
        return evalBinary(node, env);
      case 'LogicalExpression':
        return evalLogical(node, env);
      case 'ConditionalExpression':
        return toBoolean(evalExpression(node.test, env))
          ? evalExpression(node.consequent, env)
          : evalExpression(node.alternate, env);
      case 'AssignmentExpression':
        return evalAssignment(node, env);
      case 'SequenceExpression': {
        var result = undefined;
        for (var i = 0; i < node.expressions.length; i++) {
          result = evalExpression(node.expressions[i], env);
        }
        return result;
      }
      case 'AwaitExpression':
        return unwrapAwait(evalExpression(node.argument, env), node);
      case 'YieldExpression':
        // generator 只解析不執行；走到這裡代表在一般函式誤用。
        throw typeError('yield is only valid inside generator functions （示意）', node);
      case 'MetaProperty':
        if (node.meta.name === 'new') return env.lookupNewTarget();
        // import.meta 近似。
        return { url: 'about:blank' };
      case 'ImportExpression': {
        evalExpression(node.source, env);
        var globalObj = env.rootGlobalObj();
        var PromiseCtor = globalObj && globalObj.Promise;
        var message = 'Dynamic import is not supported in the mini browser （示意）';
        if (PromiseCtor && PromiseCtor.reject) {
          return PromiseCtor.reject(typeError(message, node));
        }
        throw typeError(message, node);
      }
      case 'SpreadElement':
        return evalExpression(node.argument, env);
      default:
        throw typeError('Unsupported expression ' + node.type, node);
    }
  }

  function evalArrayLiteral(node, env) {
    var result = [];
    for (var i = 0; i < node.elements.length; i++) {
      var element = node.elements[i];
      if (element === null) {
        result.length += 1;
        continue;
      }
      if (element.type === 'SpreadElement') {
        var spreadValue = evalExpression(element.argument, env);
        var items = iterableToArray(spreadValue, element, env);
        for (var j = 0; j < items.length; j++) result.push(items[j]);
        continue;
      }
      result.push(evalExpression(element, env));
    }
    return result;
  }

  function evalObjectLiteral(node, env) {
    var obj = {};
    for (var i = 0; i < node.properties.length; i++) {
      var prop = node.properties[i];
      if (prop.type === 'SpreadElement') {
        var source = evalExpression(prop.argument, env);
        copyOwnEnumerable(obj, source, null, prop);
        continue;
      }
      var key = prop.computed
        ? toPropertyKey(evalExpression(prop.key, env), prop)
        : (prop.key.type === 'PrivateIdentifier'
            ? privateKey(prop.key.name)
            : String(prop.key.name !== undefined ? prop.key.name : prop.key.value));
      if (prop.kind === 'get' || prop.kind === 'set') {
        var accessor = makeFunction(prop.value, env, {
          name: (prop.kind === 'get' ? 'get ' : 'set ') + String(key),
          homeObject: obj
        });
        var existing = Object.getOwnPropertyDescriptor(obj, key) || {};
        var descriptor = {
          enumerable: true, configurable: true,
          get: prop.kind === 'get' ? accessor : existing.get,
          set: prop.kind === 'set' ? accessor : existing.set
        };
        Object.defineProperty(obj, key, descriptor);
        continue;
      }
      var value;
      if (prop.method) {
        value = makeFunction(prop.value, env, {
          name: String(key), homeObject: obj
        });
      } else if (prop.value.type === 'AssignmentPattern') {
        // 只應出現在解構 pattern；字面值中近似取左值。
        value = evalExpression(prop.value.left, env);
      } else {
        value = evalExpression(prop.value, env);
        if (isAnonymousFunctionNode(prop.value)) {
          inferFunctionName(value, String(key));
        }
      }
      if (key === '__proto__' && !prop.computed) {
        if (isObjectLike(value) || value === null) {
          Object.setPrototypeOf(obj, value);
        }
        continue;
      }
      Object.defineProperty(obj, key, {
        value: value, writable: true, enumerable: true, configurable: true
      });
    }
    return obj;
  }

  function evalTemplateLiteral(node, env) {
    var out = node.quasis[0].value.cooked;
    for (var i = 0; i < node.expressions.length; i++) {
      var value = evalExpression(node.expressions[i], env);
      out += toStringJS(value, node.expressions[i]);
      out += node.quasis[i + 1].value.cooked;
    }
    return out;
  }

  function evalTaggedTemplate(node, env) {
    var strings = node.quasi.quasis.map(function (q) { return q.value.cooked; });
    var raw = node.quasi.quasis.map(function (q) { return q.value.raw; });
    Object.defineProperty(strings, 'raw', {
      value: Object.freeze(raw), writable: false,
      enumerable: false, configurable: false
    });
    Object.freeze(strings);
    var args = [strings];
    node.quasi.expressions.forEach(function (expr) {
      args.push(evalExpression(expr, env));
    });
    // tag 可能是 member（this 綁定）或一般表達式。
    if (node.tag.type === 'MemberExpression') {
      var ref = evalReference(node.tag, env);
      return callValue(ref.get(), ref.base, args, node);
    }
    var tag = evalExpression(node.tag, env);
    return callValue(tag, undefined, args, node);
  }

  /* ---------------- 參照（reference）與 optional chain ---------------- */

  // 求值 member/identifier 參照，回傳 {base, key, get(), set(v)}，
  // 確保 base 與 computed key 只求值一次。
  function evalReference(node, env) {
    if (node.type === 'Identifier') {
      return {
        base: undefined, key: node.name, name: node.name,
        get: function () { return envGet(env, node.name, node); },
        set: function (value) { return envSet(env, node.name, value, node); }
      };
    }
    if (node.type === 'MemberExpression') {
      if (node.object.type === 'Super') {
        var home = env.lookupHomeObject();
        var thisValue = env.lookupThis(node);
        var superProto = home ? Object.getPrototypeOf(home) : null;
        var superKey = memberKey(node, env);
        return {
          base: thisValue, key: superKey, isSuper: true,
          get: function () {
            if (!superProto) {
              throw typeError('Cannot read super property', node);
            }
            var desc = findDescriptor(superProto, superKey);
            if (desc && desc.get) {
              return callValue(desc.get, thisValue, [], node);
            }
            var builtin = lookupBuiltinMethod(thisValue, superKey, env);
            if (builtin) return builtin;
            return superProto[superKey];
          },
          set: function (value) {
            return setProperty(thisValue, superKey, value, node, env.strict);
          }
        };
      }
      var base = evalExpression(node.object, env);
      var key = memberKey(node, env);
      return {
        base: base, key: key,
        get: function () { return getProperty(base, key, node, env); },
        set: function (value) {
          return setProperty(base, key, value, node, env.strict);
        }
      };
    }
    throw typeError('Invalid reference', node);
  }

  function memberKey(node, env) {
    if (node.computed) {
      return toPropertyKey(evalExpression(node.property, env), node);
    }
    if (node.property.type === 'PrivateIdentifier') {
      return privateKey(node.property.name);
    }
    return node.property.name;
  }

  function chainHasOptional(node) {
    var cur = node;
    while (cur && (cur.type === 'MemberExpression' ||
                   cur.type === 'CallExpression')) {
      if (cur.optional) return true;
      cur = cur.type === 'MemberExpression' ? cur.object : cur.callee;
    }
    return false;
  }

  // Member/Call 鏈求值：optional 節點遇到 nullish 時整條鏈短路為 undefined。
  function evalChain(node, env) {
    if (!chainHasOptional(node)) {
      return evalChainStep(node, env);
    }
    // 把鏈攤平：最底層表達式 + 由內而外的步驟。
    var steps = [];
    var cur = node;
    while (cur.type === 'MemberExpression' || cur.type === 'CallExpression') {
      steps.unshift(cur);
      cur = cur.type === 'MemberExpression' ? cur.object : cur.callee;
    }
    var value;
    var thisValue = undefined;
    if (cur.type === 'Super') {
      // super.method() 形式。
      var first = steps[0];
      var ref = evalReference(first, env);
      value = ref.get();
      thisValue = ref.base;
      steps.shift();
      if (steps.length && steps[0].type === 'CallExpression' &&
          steps[0].callee === first) {
        var superArgs = evalArguments(steps[0].arguments, env);
        value = callValue(value, thisValue, superArgs, steps[0]);
        thisValue = undefined;
        steps.shift();
      }
    } else {
      value = evalExpression(cur, env);
    }
    for (var i = 0; i < steps.length; i++) {
      var stepNode = steps[i];
      if (stepNode.type === 'MemberExpression') {
        if (stepNode.optional &&
            (value === null || value === undefined)) {
          return undefined;
        }
        var key = memberKey(stepNode, env);
        thisValue = value;
        value = getProperty(value, key, stepNode, env);
      } else {
        if (stepNode.optional &&
            (value === null || value === undefined)) {
          return undefined;
        }
        var args = evalArguments(stepNode.arguments, env);
        value = callValue(value, thisValue, args, stepNode, env);
        thisValue = undefined;
      }
    }
    return value;
  }

  function evalChainStep(node, env) {
    if (node.type === 'MemberExpression') {
      var ref = evalReference(node, env);
      return ref.get();
    }
    // CallExpression
    var callee = node.callee;
    if (callee.type === 'Super') {
      return evalSuperCall(node, env);
    }
    if (callee.type === 'MemberExpression') {
      var memberRef = evalReference(callee, env);
      var fn = memberRef.get();
      var memberArgs = evalArguments(node.arguments, env);
      return callValue(fn, memberRef.base, memberArgs, node, env);
    }
    if (callee.type === 'Identifier') {
      var calleeValue = envGet(env, callee.name, callee);
      var args = evalArguments(node.arguments, env);
      // 直接 eval 特判：全域 eval 被直接呼叫時在目前作用域執行。
      if (callee.name === 'eval' && calleeValue &&
          calleeValue._kosEval === true) {
        return directEval(args[0], env, node);
      }
      return callValue(calleeValue, undefined, args, node, env);
    }
    var fnValue = evalExpression(callee, env);
    var plainArgs = evalArguments(node.arguments, env);
    return callValue(fnValue, undefined, plainArgs, node, env);
  }

  function evalArguments(argNodes, env) {
    var args = [];
    for (var i = 0; i < argNodes.length; i++) {
      var arg = argNodes[i];
      if (arg.type === 'SpreadElement') {
        var spreadValue = evalExpression(arg.argument, env);
        var items = iterableToArray(spreadValue, arg, env);
        for (var j = 0; j < items.length; j++) args.push(items[j]);
      } else {
        args.push(evalExpression(arg, env));
      }
    }
    return args;
  }

  function evalNew(node, env) {
    var callee = evalExpression(node.callee, env);
    var args = evalArguments(node.arguments, env);
    return constructValue(callee, args, node, null, env);
  }

  function evalSuperCall(node, env) {
    var superClass = env.lookupSuperClass();
    if (!superClass) {
      throw referenceError('super() is only valid in a derived class constructor', node);
    }
    var args = evalArguments(node.arguments, env);
    var result = constructValue(
      superClass, args, node, env.lookupNewTarget() || null, env);
    // 把 this 綁定到 super 建構結果並初始化 instance fields。
    var fnEnv = env;
    while (fnEnv && !fnEnv.hasThis) fnEnv = fnEnv.parent;
    if (fnEnv) {
      if (fnEnv.thisInitialized && fnEnv.thisValue !== undefined &&
          fnEnv._superCalled) {
        throw referenceError('Super constructor may only be called once', node);
      }
      fnEnv.thisValue = result;
      fnEnv.thisInitialized = true;
      fnEnv._superCalled = true;
      if (fnEnv._pendingFields) {
        initializeInstanceFields(fnEnv._pendingFields, result, fnEnv);
        fnEnv._pendingFields = null;
      }
    }
    return result;
  }

  /* ---------------- 一元/二元/邏輯/賦值 ---------------- */

  function evalUnary(node, env) {
    var op = node.operator;
    if (op === 'typeof') {
      if (node.argument.type === 'Identifier' &&
          !envHas(env, node.argument.name)) {
        return 'undefined';
      }
      return typeOfValue(evalExpression(node.argument, env));
    }
    if (op === 'delete') {
      if (node.argument.type === 'MemberExpression') {
        if (node.argument.object.type === 'Super') {
          throw referenceError('Cannot delete a super property', node);
        }
        var base = evalExpression(node.argument.object, env);
        var key = memberKey(node.argument, env);
        return deleteProperty(base, key, node, env.strict);
      }
      if (node.argument.type === 'Identifier') {
        if (env.strict) {
          throw syntaxErrorAt('Deleting local variable in strict mode',
            node.loc.line, node.loc.col);
        }
        var globalObj = env.rootGlobalObj();
        if (globalObj && node.argument.name in globalObj) {
          return delete globalObj[node.argument.name];
        }
        return true;
      }
      evalExpression(node.argument, env);
      return true;
    }
    var value = evalExpression(node.argument, env);
    switch (op) {
      case '!': return !toBoolean(value);
      case '~': {
        var prim = toPrimitive(value, 'number', node);
        if (typeof prim === 'bigint') return ~prim;
        return ~toNumber(prim, node);
      }
      case '+': {
        var prim2 = toPrimitive(value, 'number', node);
        if (typeof prim2 === 'bigint') {
          throw typeError('Cannot convert a BigInt value to a number', node);
        }
        return toNumber(prim2, node);
      }
      case '-': {
        var prim3 = toPrimitive(value, 'number', node);
        if (typeof prim3 === 'bigint') return -prim3;
        return -toNumber(prim3, node);
      }
      case 'void': return undefined;
      default:
        throw typeError('Unknown unary operator ' + op, node);
    }
  }

  function evalUpdate(node, env) {
    var ref = evalReference(node.argument, env);
    var oldValue = ref.get();
    var prim = toPrimitive(oldValue, 'number', node);
    var newValue;
    var numericOld;
    if (typeof prim === 'bigint') {
      numericOld = prim;
      newValue = node.operator === '++' ? prim + 1n : prim - 1n;
    } else {
      numericOld = toNumber(prim, node);
      newValue = node.operator === '++' ? numericOld + 1 : numericOld - 1;
    }
    ref.set(newValue);
    return node.prefix ? newValue : numericOld;
  }

  function evalBinary(node, env) {
    var op = node.operator;
    if (op === 'in') {
      var key;
      if (node.left.type === 'PrivateIdentifier') {
        key = privateKey(node.left.name);
      } else {
        key = toPropertyKey(evalExpression(node.left, env), node);
      }
      var rightObj = evalExpression(node.right, env);
      return hasProperty(rightObj, key, node);
    }
    if (op === 'instanceof') {
      var leftValue = evalExpression(node.left, env);
      var rightValue = evalExpression(node.right, env);
      return instanceOfValue(leftValue, rightValue, node);
    }
    var left = evalExpression(node.left, env);
    var right = evalExpression(node.right, env);
    switch (op) {
      case '+': return addValues(left, right, node);
      case '-': case '*': case '/': case '%': case '**':
      case '&': case '|': case '^': case '<<': case '>>': case '>>>':
        return numericBinary(op, left, right, node);
      case '===': return strictEqual(left, right);
      case '!==': return !strictEqual(left, right);
      case '==': return abstractEqual(left, right, node);
      case '!=': return !abstractEqual(left, right, node);
      case '<': {
        var cmp = relationalCompare(left, right, node);
        return cmp !== undefined && cmp < 0;
      }
      case '>': {
        var cmp2 = relationalCompare(right, left, node);
        return cmp2 !== undefined && cmp2 < 0;
      }
      case '<=': {
        var cmp3 = relationalCompare(right, left, node);
        return cmp3 !== undefined && cmp3 >= 0;
      }
      case '>=': {
        var cmp4 = relationalCompare(left, right, node);
        return cmp4 !== undefined && cmp4 >= 0;
      }
      default:
        throw typeError('Unknown binary operator ' + op, node);
    }
  }

  function instanceOfValue(left, right, node) {
    if (typeof right !== 'function') {
      throw typeError(
        "Right-hand side of 'instanceof' is not callable", node);
    }
    var handler = right[Symbol.hasInstance];
    if (typeof handler === 'function' &&
        handler !== Function.prototype[Symbol.hasInstance]) {
      return toBoolean(callValue(handler, right, [left], node));
    }
    if (!isObjectLike(left)) return false;
    var proto = right.prototype;
    if (!isObjectLike(proto)) {
      throw typeError(
        "Function has non-object prototype in instanceof check", node);
    }
    var cur = Object.getPrototypeOf(left);
    while (cur !== null) {
      if (cur === proto) return true;
      cur = Object.getPrototypeOf(cur);
    }
    return false;
  }

  function evalLogical(node, env) {
    var left = evalExpression(node.left, env);
    if (node.operator === '&&') {
      return toBoolean(left) ? evalExpression(node.right, env) : left;
    }
    if (node.operator === '||') {
      return toBoolean(left) ? left : evalExpression(node.right, env);
    }
    if (node.operator === '??') {
      return (left === null || left === undefined)
        ? evalExpression(node.right, env) : left;
    }
    throw typeError('Unknown logical operator ' + node.operator, node);
  }

  var COMPOUND_OPERATORS = {
    '+=': '+', '-=': '-', '*=': '*', '/=': '/', '%=': '%', '**=': '**',
    '<<=': '<<', '>>=': '>>', '>>>=': '>>>',
    '&=': '&', '|=': '|', '^=': '^'
  };

  function evalAssignment(node, env) {
    var op = node.operator;
    if (op === '=') {
      var value = evalExpression(node.right, env);
      if (node.left.type === 'Identifier' &&
          isAnonymousFunctionNode(node.right)) {
        inferFunctionName(value, node.left.name);
      }
      if (node.left.type === 'MemberExpression') {
        var memberRef = evalReference(node.left, env);
        if (isAnonymousFunctionNode(node.right) &&
            node.left.property.type === 'Identifier') {
          inferFunctionName(value, node.left.property.name);
        }
        memberRef.set(value);
        return value;
      }
      return assignToTarget(node.left, value, env, node);
    }
    // 邏輯賦值與複合賦值：左值只求值一次。
    var ref = evalReference(node.left, env);
    var current = ref.get();
    if (op === '&&=') {
      if (!toBoolean(current)) return current;
      var andValue = evalExpression(node.right, env);
      ref.set(andValue);
      return andValue;
    }
    if (op === '||=') {
      if (toBoolean(current)) return current;
      var orValue = evalExpression(node.right, env);
      ref.set(orValue);
      return orValue;
    }
    if (op === '??=') {
      if (current !== null && current !== undefined) return current;
      var nullishValue = evalExpression(node.right, env);
      ref.set(nullishValue);
      return nullishValue;
    }
    var binaryOp = COMPOUND_OPERATORS[op];
    if (!binaryOp) throw typeError('Unknown assignment operator ' + op, node);
    var rightValue = evalExpression(node.right, env);
    var result = binaryOp === '+'
      ? addValues(current, rightValue, node)
      : numericBinary(binaryOp, current, rightValue, node);
    ref.set(result);
    return result;
  }

  // await 同步近似：已結算的 Promise-like 直接拆值，未結算回傳 undefined。
  function unwrapAwait(value, node) {
    if (value && (typeof value === 'object' || typeof value === 'function')) {
      if (value._kosPromise === true) {
        if (value._state === 'fulfilled') return value._value;
        if (value._state === 'rejected') throw value._value;
        return undefined;
      }
      if (typeof value.then === 'function') {
        var settled = false;
        var settledValue;
        var rejected = false;
        try {
          value.then(
            function (v) { settled = true; settledValue = v; },
            function (e) { settled = true; rejected = true; settledValue = e; });
        } catch (err) {
          throw err;
        }
        if (settled) {
          if (rejected) throw settledValue;
          return settledValue;
        }
        return undefined;
      }
    }
    return value;
  }

  function directEval(code, env, node) {
    if (typeof code !== 'string') return code;
    var program = parse(code);
    var strict = env.strict || program.strict;
    var evalEnv = env;
    if (strict) {
      evalEnv = new Env(env, 'block');
      evalEnv.strict = true;
    }
    hoistDeclarations(program.body, evalEnv);
    predeclareLexical(program.body, evalEnv, false);
    var completion = execStatements(program.body, evalEnv);
    return completion === EMPTY ? undefined : completion;
  }

  /* ================================================================
   * 十二、函式建立與呼叫
   * 直譯器函式是 host wrapper function：host 端（DOM 事件、timer、
   * Array.prototype.map 等）直接呼叫即可，wrapper 會回到直譯器。
   * ._interp 保存 AST、閉包環境、this/homeObject/super 資訊。
   * ================================================================ */

  function makeFunction(node, env, opts) {
    opts = opts || {};
    var isArrow = node.type === 'ArrowFunctionExpression';
    var name = opts.name || (node.id ? node.id.name : '');
    var lexicalThis = isArrow ? env.lookupThis(node) : undefined;
    var lexicalHome = isArrow ? env.lookupHomeObject() : null;
    var lexicalSuper = isArrow ? env.lookupSuperClass() : undefined;

    var wrapper = function () {
      var args = Array.prototype.slice.call(arguments);
      if (new.target !== undefined) {
        return constructInterpFunction(wrapper, args, null, new.target);
      }
      return invokeInterpFunction(wrapper, this, args, null, false, undefined);
    };

    var interp = {
      node: node,
      env: env,
      name: name,
      isArrow: isArrow,
      isAsync: !!node.async,
      isGenerator: !!node.generator,
      isMethod: !!opts.homeObject,
      isClassConstructor: !!opts.isClassConstructor,
      isDerivedConstructor: !!opts.isDerivedConstructor,
      homeObject: opts.homeObject || lexicalHome,
      superClass: opts.superClass !== undefined ? opts.superClass : lexicalSuper,
      lexicalThis: lexicalThis,
      classNode: opts.classNode || null,
      fields: opts.fields || null,
      strict: env.strict || (node.body && node.body.type === 'BlockStatement' &&
        hasUseStrictDirective(node.body.body))
    };
    Object.defineProperty(wrapper, '_interp', {
      value: interp, writable: true, enumerable: false, configurable: true
    });

    try {
      Object.defineProperty(wrapper, 'name', {
        value: name, configurable: true
      });
      Object.defineProperty(wrapper, 'length', {
        value: functionArity(node.params), configurable: true
      });
    } catch (ignore) { /* 忽略 */ }

    if (!isArrow && !opts.homeObject) {
      // 一般函式有 prototype 物件（constructor 指回自己）。
      var proto = {};
      Object.defineProperty(proto, 'constructor', {
        value: wrapper, writable: true, enumerable: false, configurable: true
      });
      wrapper.prototype = proto;
    }
    return wrapper;
  }

  function functionArity(params) {
    var count = 0;
    for (var i = 0; i < params.length; i++) {
      if (params[i].type === 'RestElement' ||
          params[i].type === 'AssignmentPattern') break;
      count += 1;
    }
    return count;
  }

  // 統一呼叫入口：直譯器函式走 invoke，host 函式走 apply。
  function callValue(fn, thisArg, args, node, env) {
    if (typeof fn !== 'function') {
      var nameHint = node && node.callee && node.callee.type === 'Identifier'
        ? node.callee.name
        : (node && node.callee && node.callee.property
            ? String(node.callee.property.name || 'value') : 'value');
      throw typeError(nameHint + ' is not a function', node);
    }
    if (fn._interp) {
      if (fn._interp.isClassConstructor) {
        throw typeError(
          'Class constructor ' + (fn._interp.name || '') +
          " cannot be invoked without 'new'", node);
      }
      return invokeInterpFunction(fn, thisArg, args, node, false, undefined);
    }
    try {
      return fn.apply(thisArg, args);
    } catch (err) {
      throw wrapHostError(err, node);
    }
  }

  function constructValue(fn, args, node, newTarget, env) {
    if (typeof fn !== 'function') {
      throw typeError(
        describeValueForError(fn) + ' is not a constructor', node);
    }
    if (fn._interp) {
      if (fn._interp.isArrow) {
        throw typeError(
          (fn._interp.name || 'Arrow function') + ' is not a constructor', node);
      }
      return constructInterpFunction(fn, args, node, newTarget || fn);
    }
    try {
      return Reflect.construct(fn, args, newTarget || fn);
    } catch (err) {
      throw wrapHostError(err, node);
    }
  }

  function constructInterpFunction(fn, args, node, newTarget) {
    var interp = fn._interp;
    var proto = (newTarget && isObjectLike(newTarget.prototype))
      ? newTarget.prototype
      : (isObjectLike(fn.prototype) ? fn.prototype : Object.prototype);
    var thisObj = Object.create(proto);
    var result = invokeInterpFunction(
      fn, thisObj, args, node, true, newTarget || fn);
    if (isObjectLike(result)) return result;
    // derived class constructor 回傳 this（super 建構結果）。
    if (interp.isDerivedConstructor && interp._lastThis) {
      return interp._lastThis;
    }
    return thisObj;
  }

  function invokeInterpFunction(fn, thisArg, args, node, isConstruct, newTarget) {
    var interp = fn._interp;
    var nodeAst = interp.node;

    // host 端呼叫（事件/timer）時建立執行上下文。
    var createdCtx = false;
    if (!currentCtx) {
      currentCtx = makeContext(interp.env.rootGlobalObj(), {});
      createdCtx = true;
    }
    var ctx = currentCtx;
    try {
      if (ctx.depth >= MAX_CALL_DEPTH) {
        throw rangeError(
          'Maximum call stack / step limit exceeded （示意）', node);
      }
      step(node || nodeAst);
      ctx.depth += 1;
      ctx.callStack.push({
        name: interp.name || '<anonymous>',
        line: nodeAst.loc ? nodeAst.loc.line : 1,
        col: nodeAst.loc ? nodeAst.loc.col : 1
      });
      try {
        var result = executeFunctionBody(
          fn, interp, thisArg, args, node, isConstruct, newTarget);
        if (interp.isGenerator) {
          return makeGeneratorObject(result);
        }
        if (interp.isAsync) {
          return promiseResolveFor(interp.env, result);
        }
        return result;
      } catch (err) {
        if (interp.isAsync && !isSignal(err)) {
          return promiseRejectFor(interp.env, err);
        }
        throw err;
      } finally {
        ctx.callStack.pop();
        ctx.depth -= 1;
      }
    } finally {
      if (createdCtx) {
        try { drainMicrotasks(); } catch (ignore) { /* 見 drain 說明 */ }
        currentCtx = null;
      }
    }
  }

  function executeFunctionBody(fn, interp, thisArg, args, node, isConstruct, newTarget) {
    var nodeAst = interp.node;

    // 具名函式表達式的名稱只在函式內可見。
    var closureEnv = interp.env;
    if (nodeAst.type === 'FunctionExpression' && nodeAst.id) {
      closureEnv = new Env(interp.env, 'block');
      closureEnv.declare(nodeAst.id.name, 'function-name', fn, true);
    }

    var fnEnv = new Env(closureEnv, 'function');
    fnEnv.strict = interp.strict;
    fnEnv.isArrowEnv = interp.isArrow;
    fnEnv.homeObject = interp.homeObject;
    fnEnv.superClass = interp.isClassConstructor
      ? interp.superClass
      : (interp.isArrow ? interp.superClass : undefined);
    fnEnv.newTarget = isConstruct ? newTarget : undefined;

    // this 綁定。
    fnEnv.hasThis = true;
    if (interp.isArrow) {
      fnEnv.thisValue = interp.lexicalThis;
      fnEnv.thisInitialized = true;
    } else if (interp.isDerivedConstructor && isConstruct) {
      fnEnv.thisValue = undefined;
      fnEnv.thisInitialized = false;
      fnEnv._pendingFields = interp.fields;
    } else {
      fnEnv.thisValue = normalizeThis(thisArg, interp, fnEnv);
      fnEnv.thisInitialized = true;
    }

    // 參數綁定（解構/預設值/rest）。
    bindParameters(nodeAst.params, args, fnEnv, nodeAst);

    // arguments 物件（arrow 沒有自己的，往外層找）。
    if (!interp.isArrow) {
      fnEnv.declare('arguments', 'var', makeArgumentsObject(args, fn), true);
    }

    // 預設 derived constructor：等同 constructor(...args){ super(...args); }
    if (interp.isDefaultDerivedConstructor) {
      var superResult = constructValue(
        interp.superClass, args, nodeAst, newTarget || null);
      fnEnv.thisValue = superResult;
      fnEnv.thisInitialized = true;
      fnEnv._superCalled = true;
      if (interp.fields) {
        initializeInstanceFields(interp.fields, superResult, fnEnv);
      }
      interp._lastThis = superResult;
      return superResult;
    }

    // base class constructor：先初始化 instance fields。
    if (interp.isClassConstructor && !interp.isDerivedConstructor &&
        isConstruct && interp.fields) {
      initializeInstanceFields(interp.fields, fnEnv.thisValue, fnEnv);
    }

    if (nodeAst.expression && interp.isArrow) {
      return evalExpression(nodeAst.body, fnEnv);
    }

    var body = nodeAst.body.body;
    hoistDeclarations(body, fnEnv);
    predeclareLexical(body, fnEnv, false);
    try {
      execStatements(body, fnEnv);
    } catch (err) {
      if (isSignal(err) && err.kind === 'return') {
        if (interp.isClassConstructor && isConstruct &&
            interp.isDerivedConstructor && !isObjectLike(err.value) &&
            err.value !== undefined) {
          throw typeError(
            'Derived constructors may only return object or undefined', node);
        }
        if (interp.isDerivedConstructor && err.value === undefined &&
            fnEnv.thisInitialized) {
          return fnEnv.thisValue;
        }
        return err.value;
      }
      throw err;
    }
    if (interp.isDerivedConstructor) {
      if (isConstruct && !fnEnv.thisInitialized) {
        throw referenceError(
          'Must call super constructor in derived class before returning from derived constructor',
          node);
      }
      interp._lastThis = fnEnv.thisValue;
      return fnEnv.thisValue;
    }
    return undefined;
  }

  function normalizeThis(thisArg, interp, fnEnv) {
    if (interp.strict) return thisArg;
    if (thisArg === undefined || thisArg === null) {
      return fnEnv.rootGlobalObj() || globalThis;
    }
    if (!isObjectLike(thisArg)) return Object(thisArg);
    return thisArg;
  }

  function bindParameters(params, args, fnEnv, node) {
    for (var i = 0; i < params.length; i++) {
      var param = params[i];
      if (param.type === 'RestElement') {
        var rest = args.slice(i);
        bindPattern(param.argument, rest, fnEnv, 'param', node);
        break;
      }
      var value = i < args.length ? args[i] : undefined;
      if (param.type === 'AssignmentPattern') {
        if (value === undefined) {
          value = evalExpression(param.right, fnEnv);
        }
        bindPattern(param.left, value, fnEnv, 'param', node);
      } else {
        bindPattern(param, value, fnEnv, 'param', node);
      }
    }
  }

  function makeArgumentsObject(args, fn) {
    var obj = {};
    for (var i = 0; i < args.length; i++) obj[i] = args[i];
    obj.length = args.length;
    Object.defineProperty(obj, 'callee', {
      value: fn, writable: true, enumerable: false, configurable: true
    });
    obj[Symbol.iterator] = Array.prototype.values;
    obj[Symbol.toStringTag] = 'Arguments';
    return obj;
  }

  // generator 近似：解析支援、呼叫回傳 iterator，next() 丟出示意錯誤。
  function makeGeneratorObject() {
    var iterator = {
      next: function () {
        throw typeError(
          'Generator functions are not supported in the mini browser （示意）',
          null);
      },
      return: function (value) { return { value: value, done: true }; },
      throw: function (err) { throw err; }
    };
    iterator[Symbol.iterator] = function () { return iterator; };
    return iterator;
  }

  function initializeInstanceFields(fields, instance, env) {
    if (!fields) return;
    fields.forEach(function (field) {
      var key = field.computed
        ? toPropertyKey(evalExpression(field.key, env), field)
        : (field.key.type === 'PrivateIdentifier'
            ? privateKey(field.key.name)
            : String(field.key.name !== undefined
                ? field.key.name : field.key.value));
      var value = field.value ? evalExpression(field.value, env) : undefined;
      if (isAnonymousFunctionNode(field.value)) {
        inferFunctionName(value, String(key));
      }
      Object.defineProperty(instance, key, {
        value: value, writable: true, enumerable: true, configurable: true
      });
    });
  }

  /* ================================================================
   * 十三、類別求值
   * constructor 函式 + prototype 鏈、方法/getter/setter、static、
   * instance/static fields、extends/super（super() 與 super.method）。
   * ================================================================ */

  function evalClass(node, env, nameHint) {
    var className = node.id ? node.id.name : (nameHint || '');
    var superClass = null;
    if (node.superClass) {
      superClass = evalExpression(node.superClass, env);
      if (superClass !== null && typeof superClass !== 'function') {
        throw typeError(
          'Class extends value ' + describeValueForError(superClass) +
          ' is not a constructor or null', node);
      }
    }
    var isDerived = !!node.superClass;

    // 類別名稱在類別內部可見（唯讀綁定）。
    var classEnv = new Env(env, 'block');
    classEnv.strict = true;

    var members = node.body.body;
    var ctorMember = null;
    var instanceFields = [];
    var staticFields = [];
    var staticBlocks = [];
    members.forEach(function (member) {
      if (member.type === 'MethodDefinition' && member.kind === 'constructor') {
        ctorMember = member;
      } else if (member.type === 'PropertyDefinition') {
        if (member.static) staticFields.push(member);
        else instanceFields.push(member);
      } else if (member.type === 'StaticBlock') {
        staticBlocks.push(member);
      }
    });

    var ctorNode;
    var isDefaultDerived = false;
    if (ctorMember) {
      ctorNode = ctorMember.value;
    } else {
      ctorNode = {
        type: 'FunctionExpression', loc: node.loc, id: null,
        params: [], generator: false, async: false, expression: false,
        body: { type: 'BlockStatement', loc: node.loc, body: [] }
      };
      isDefaultDerived = isDerived;
    }

    var ctor = makeFunction(ctorNode, classEnv, {
      name: className,
      isClassConstructor: true,
      isDerivedConstructor: isDerived,
      superClass: superClass,
      classNode: node,
      fields: instanceFields
    });
    ctor._interp.isDefaultDerivedConstructor = isDefaultDerived;
    ctor._interp.strict = true;

    // prototype 鏈。
    var protoParent = superClass
      ? (isObjectLike(superClass.prototype)
          ? superClass.prototype : Object.prototype)
      : Object.prototype;
    if (node.superClass && superClass === null) protoParent = null;
    var proto = Object.create(protoParent);
    Object.defineProperty(proto, 'constructor', {
      value: ctor, writable: true, enumerable: false, configurable: true
    });
    ctor.prototype = proto;
    if (superClass) {
      Object.setPrototypeOf(ctor, superClass);
    }

    if (className) {
      classEnv.declare(className, 'class', ctor, true);
    }

    // 方法定義（instance 在 prototype、static 在 ctor 上）。
    members.forEach(function (member) {
      if (member.type !== 'MethodDefinition') return;
      if (member.kind === 'constructor') return;
      var target = member.static ? ctor : proto;
      var key = member.computed
        ? toPropertyKey(evalExpression(member.key, classEnv), member)
        : (member.key.type === 'PrivateIdentifier'
            ? privateKey(member.key.name)
            : String(member.key.name !== undefined
                ? member.key.name : member.key.value));
      var methodFn = makeFunction(member.value, classEnv, {
        name: (member.kind === 'get' ? 'get ' :
               member.kind === 'set' ? 'set ' : '') + String(key),
        homeObject: target
      });
      methodFn._interp.strict = true;
      methodFn._interp.superClass = superClass;
      if (member.kind === 'get' || member.kind === 'set') {
        var existing = Object.getOwnPropertyDescriptor(target, key) || {};
        Object.defineProperty(target, key, {
          enumerable: false, configurable: true,
          get: member.kind === 'get' ? methodFn : existing.get,
          set: member.kind === 'set' ? methodFn : existing.set
        });
      } else {
        Object.defineProperty(target, key, {
          value: methodFn, writable: true,
          enumerable: false, configurable: true
        });
      }
    });

    // static fields 與 static blocks（this = ctor）。
    if (staticFields.length || staticBlocks.length) {
      var staticEnv = new Env(classEnv, 'function');
      staticEnv.hasThis = true;
      staticEnv.thisValue = ctor;
      staticEnv.thisInitialized = true;
      staticEnv.homeObject = ctor;
      staticEnv.superClass = superClass;
      staticEnv.strict = true;
      staticFields.forEach(function (field) {
        var key = field.computed
          ? toPropertyKey(evalExpression(field.key, staticEnv), field)
          : (field.key.type === 'PrivateIdentifier'
              ? privateKey(field.key.name)
              : String(field.key.name !== undefined
                  ? field.key.name : field.key.value));
        var value = field.value
          ? evalExpression(field.value, staticEnv) : undefined;
        Object.defineProperty(ctor, key, {
          value: value, writable: true, enumerable: true, configurable: true
        });
      });
      staticBlocks.forEach(function (block) {
        var blockEnv = new Env(staticEnv, 'block');
        predeclareLexical(block.body, blockEnv, false);
        execStatements(block.body, blockEnv);
      });
    }

    return ctor;
  }

  /* ================================================================
   * 十四、Microtask 佇列與 Promise
   * Promise 為自製實作：狀態機 + reaction 佇列，then/catch/finally
   * 回呼一律進 microtask；run() 結束後自動 drain，host 端也可呼叫
   * B.js._drainMicrotasks()。同時排程 host microtask，確保 timer/
   * 事件中建立的 Promise 也能推進。
   * ================================================================ */

  var microtaskQueue = [];
  var microtaskDraining = false;
  var microtaskHostScheduled = false;
  var microtaskErrors = [];

  function enqueueMicrotask(fn) {
    microtaskQueue.push(fn);
    scheduleHostMicrotaskDrain();
  }

  function scheduleHostMicrotaskDrain() {
    if (microtaskHostScheduled || microtaskDraining) return;
    microtaskHostScheduled = true;
    var schedule = typeof queueMicrotask === 'function'
      ? queueMicrotask
      : function (cb) { setTimeout(cb, 0); };
    schedule(function () {
      microtaskHostScheduled = false;
      drainMicrotasks();
    });
  }

  function drainMicrotasks() {
    if (microtaskDraining) return 0;
    microtaskDraining = true;
    var count = 0;
    try {
      while (microtaskQueue.length) {
        if (count >= MAX_MICROTASKS_PER_DRAIN) {
          microtaskErrors.push(rangeError(
            'Microtask queue limit exceeded （示意）', null));
          microtaskQueue.length = 0;
          break;
        }
        var task = microtaskQueue.shift();
        count += 1;
        try {
          task();
        } catch (err) {
          // microtask 例外比照瀏覽器：記錄不中斷其餘任務。
          microtaskErrors.push(err);
        }
      }
    } finally {
      microtaskDraining = false;
    }
    return count;
  }

  function makePromiseConstructor() {
    function PromiseCtor(executor) {
      if (!new.target) {
        throw typeError("Promise constructor cannot be invoked without 'new'", null);
      }
      if (typeof executor !== 'function') {
        throw typeError('Promise resolver is not a function', null);
      }
      var promise = this;
      definePromiseInternals(promise);
      var alreadyResolved = false;
      function resolve(value) {
        if (alreadyResolved) return;
        alreadyResolved = true;
        resolvePromise(promise, value);
      }
      function reject(reason) {
        if (alreadyResolved) return;
        alreadyResolved = true;
        settlePromise(promise, 'rejected', reason);
      }
      try {
        callValue(executor, undefined, [resolve, reject], null);
      } catch (err) {
        reject(err);
      }
    }

    var proto = Object.create(Object.prototype);
    PromiseCtor.prototype = proto;
    Object.defineProperty(proto, 'constructor', {
      value: PromiseCtor, writable: true, enumerable: false, configurable: true
    });
    Object.defineProperty(proto, Symbol.toStringTag, {
      value: 'Promise', configurable: true
    });

    defineBuiltinMethod(proto, 'then', 2, function (thisArg, args) {
      assertPromise(thisArg, 'then');
      var onFulfilled = typeof args[0] === 'function' ? args[0] : null;
      var onRejected = typeof args[1] === 'function' ? args[1] : null;
      thisArg._handled = true;
      var derived = createPendingPromise(PromiseCtor);
      var reaction = {
        onFulfilled: onFulfilled, onRejected: onRejected, derived: derived
      };
      if (thisArg._state === 'pending') {
        thisArg._reactions.push(reaction);
      } else {
        enqueueReaction(thisArg, reaction);
      }
      return derived;
    });

    defineBuiltinMethod(proto, 'catch', 1, function (thisArg, args) {
      assertPromise(thisArg, 'catch');
      return callValue(proto.then, thisArg, [undefined, args[0]], null);
    });

    defineBuiltinMethod(proto, 'finally', 1, function (thisArg, args) {
      assertPromise(thisArg, 'finally');
      var callback = args[0];
      if (typeof callback !== 'function') {
        return callValue(proto.then, thisArg, [callback, callback], null);
      }
      function onFulfilled(value) {
        var waited = callValue(callback, undefined, [], null);
        return callValue(PromiseCtor.resolve, PromiseCtor, [waited], null)
          .then(function () { return value; });
      }
      function onRejected(reason) {
        var waited = callValue(callback, undefined, [], null);
        return callValue(PromiseCtor.resolve, PromiseCtor, [waited], null)
          .then(function () { throw reason; });
      }
      return callValue(proto.then, thisArg, [onFulfilled, onRejected], null);
    });

    defineBuiltinMethod(PromiseCtor, 'resolve', 1, function (thisArg, args) {
      var value = args[0];
      if (value && value._kosPromise === true &&
          Object.getPrototypeOf(value) === proto) {
        return value;
      }
      var promise = createPendingPromise(PromiseCtor);
      resolvePromise(promise, value);
      return promise;
    });

    defineBuiltinMethod(PromiseCtor, 'reject', 1, function (thisArg, args) {
      var promise = createPendingPromise(PromiseCtor);
      settlePromise(promise, 'rejected', args[0]);
      return promise;
    });

    defineBuiltinMethod(PromiseCtor, 'all', 1, function (thisArg, args) {
      return promiseAllLike(PromiseCtor, args[0], 'all');
    });
    defineBuiltinMethod(PromiseCtor, 'race', 1, function (thisArg, args) {
      return promiseAllLike(PromiseCtor, args[0], 'race');
    });
    defineBuiltinMethod(PromiseCtor, 'allSettled', 1, function (thisArg, args) {
      return promiseAllLike(PromiseCtor, args[0], 'allSettled');
    });
    defineBuiltinMethod(PromiseCtor, 'any', 1, function (thisArg, args) {
      return promiseAllLike(PromiseCtor, args[0], 'any');
    });
    defineBuiltinMethod(PromiseCtor, 'withResolvers', 0, function () {
      var resolveFn, rejectFn;
      var promise = new PromiseCtor(function (resolve, reject) {
        resolveFn = resolve;
        rejectFn = reject;
      });
      return { promise: promise, resolve: resolveFn, reject: rejectFn };
    });

    return PromiseCtor;
  }

  function assertPromise(value, methodName) {
    if (!value || value._kosPromise !== true) {
      throw typeError(
        'Promise.prototype.' + methodName + ' called on incompatible receiver',
        null);
    }
  }

  function definePromiseInternals(promise) {
    Object.defineProperties(promise, {
      _kosPromise: { value: true, writable: true, enumerable: false },
      _state: { value: 'pending', writable: true, enumerable: false },
      _value: { value: undefined, writable: true, enumerable: false },
      _reactions: { value: [], writable: true, enumerable: false },
      _handled: { value: false, writable: true, enumerable: false }
    });
  }

  function createPendingPromise(PromiseCtor) {
    var promise = Object.create(PromiseCtor.prototype);
    definePromiseInternals(promise);
    return promise;
  }

  function settlePromise(promise, state, value) {
    if (promise._state !== 'pending') return;
    promise._state = state;
    promise._value = value;
    var reactions = promise._reactions;
    promise._reactions = [];
    reactions.forEach(function (reaction) {
      enqueueReaction(promise, reaction);
    });
  }

  function enqueueReaction(promise, reaction) {
    enqueueMicrotask(function () {
      var handler = promise._state === 'fulfilled'
        ? reaction.onFulfilled
        : reaction.onRejected;
      if (!handler) {
        settlePromise(reaction.derived, promise._state, promise._value);
        return;
      }
      try {
        var result = callValue(handler, undefined, [promise._value], null);
        resolvePromise(reaction.derived, result);
      } catch (err) {
        settlePromise(reaction.derived, 'rejected', err);
      }
    });
  }

  function resolvePromise(promise, value) {
    if (value === promise) {
      settlePromise(promise, 'rejected',
        typeError('Chaining cycle detected for promise', null));
      return;
    }
    if (value && (typeof value === 'object' || typeof value === 'function')) {
      var then;
      try {
        then = value.then;
      } catch (err) {
        settlePromise(promise, 'rejected', err);
        return;
      }
      if (typeof then === 'function') {
        var called = false;
        enqueueMicrotask(function () {
          try {
            callValue(then, value, [
              function (v) {
                if (called) return;
                called = true;
                resolvePromise(promise, v);
              },
              function (r) {
                if (called) return;
                called = true;
                settlePromise(promise, 'rejected', r);
              }
            ], null);
          } catch (err) {
            if (!called) {
              called = true;
              settlePromise(promise, 'rejected', err);
            }
          }
        });
        return;
      }
    }
    settlePromise(promise, 'fulfilled', value);
  }

  function promiseAllLike(PromiseCtor, iterable, mode) {
    var promise = createPendingPromise(PromiseCtor);
    var items;
    try {
      items = iterableToArray(iterable, null, null);
    } catch (err) {
      settlePromise(promise, 'rejected', err);
      return promise;
    }
    if (items.length === 0) {
      if (mode === 'all' || mode === 'allSettled') {
        settlePromise(promise, 'fulfilled', []);
      } else if (mode === 'any') {
        settlePromise(promise, 'rejected',
          makeAggregateError([], 'All promises were rejected'));
      }
      return promise;
    }
    var results = new Array(items.length);
    var remaining = items.length;
    var errors = new Array(items.length);
    items.forEach(function (item, index) {
      var wrapped = callValue(PromiseCtor.resolve, PromiseCtor, [item], null);
      callValue(wrapped.then, wrapped, [
        function (value) {
          if (mode === 'race' || mode === 'any') {
            settlePromise(promise, 'fulfilled', value);
            return;
          }
          results[index] = mode === 'allSettled'
            ? { status: 'fulfilled', value: value }
            : value;
          remaining -= 1;
          if (remaining === 0) settlePromise(promise, 'fulfilled', results);
        },
        function (reason) {
          if (mode === 'race' || mode === 'all') {
            settlePromise(promise, 'rejected', reason);
            return;
          }
          if (mode === 'allSettled') {
            results[index] = { status: 'rejected', reason: reason };
            remaining -= 1;
            if (remaining === 0) settlePromise(promise, 'fulfilled', results);
            return;
          }
          errors[index] = reason;
          remaining -= 1;
          if (remaining === 0) {
            settlePromise(promise, 'rejected',
              makeAggregateError(errors, 'All promises were rejected'));
          }
        }
      ], null);
    });
    return promise;
  }

  function makeAggregateError(errors, message) {
    var err = makeError('Error', message, null);
    err.name = 'AggregateError';
    err.errors = errors;
    return err;
  }

  function promiseResolveFor(env, value) {
    var globalObj = env ? env.rootGlobalObj() : null;
    if (globalObj && globalObj.Promise && globalObj.Promise.resolve) {
      return callValue(globalObj.Promise.resolve, globalObj.Promise, [value], null);
    }
    return Promise.resolve(value);
  }

  function promiseRejectFor(env, reason) {
    var globalObj = env ? env.rootGlobalObj() : null;
    if (globalObj && globalObj.Promise && globalObj.Promise.reject) {
      return callValue(globalObj.Promise.reject, globalObj.Promise, [reason], null);
    }
    return Promise.reject(reason);
  }

  /* ================================================================
   * 十五、內建方法分派層
   * Array/String/Number/Boolean/Function/Object.prototype 的方法
   * 由本引擎實作：member 存取時若屬性來自 host prototype 且本引擎
   * 有對應實作，回傳引擎版本（每個 global 一份、identity 穩定）。
   * 使用者自訂/覆寫的屬性（own 或自訂原型）不受影響。
   * ================================================================ */

  function makeBuiltinFunction(name, arity, impl) {
    var fn = function () {
      return impl(this, Array.prototype.slice.call(arguments));
    };
    try {
      Object.defineProperty(fn, 'name', { value: name, configurable: true });
      Object.defineProperty(fn, 'length', { value: arity, configurable: true });
    } catch (ignore) { /* 忽略 */ }
    Object.defineProperty(fn, '_builtin', {
      value: true, writable: true, enumerable: false, configurable: true
    });
    return fn;
  }

  function defineBuiltinMethod(target, name, arity, impl) {
    var fn = makeBuiltinFunction(name, arity, impl);
    Object.defineProperty(target, name, {
      value: fn, writable: true, enumerable: false, configurable: true
    });
    return fn;
  }

  function requireCallable(value, methodName) {
    if (typeof value !== 'function') {
      throw typeError(
        describeValueForError(value) + ' is not a function' +
        (methodName ? ' (in ' + methodName + ')' : ''), null);
    }
    return value;
  }

  function requireObjectCoercible(value, methodName) {
    if (value === null || value === undefined) {
      throw typeError(
        'Cannot convert undefined or null to object' +
        (methodName ? ' (in ' + methodName + ')' : ''), null);
    }
    return value;
  }

  function hostDelegate(hostMethod, thisArg, args) {
    try {
      return hostMethod.apply(thisArg, args);
    } catch (err) {
      throw wrapHostError(err, null);
    }
  }

  function lookupBuiltinMethod(base, key, env) {
    if (!env || typeof key !== 'string') return null;
    var globalObj = env.rootGlobalObj();
    if (!globalObj || !globalObj._builtinTables) return null;
    var tables = globalObj._builtinTables;

    if (Array.isArray(base) && tables.array[key] &&
        findDescriptorOwner(base, key) === Array.prototype) {
      return tables.array[key];
    }
    if (typeof base === 'string' && tables.string[key]) {
      return tables.string[key];
    }
    if (typeof base === 'number' && tables.number[key]) {
      return tables.number[key];
    }
    if (typeof base === 'boolean' && tables.boolean[key]) {
      return tables.boolean[key];
    }
    if (typeof base === 'bigint' && tables.bigint[key]) {
      return tables.bigint[key];
    }
    if (typeof base === 'symbol' && tables.symbol[key]) {
      return tables.symbol[key];
    }
    if (base instanceof String && tables.string[key] &&
        findDescriptorOwner(base, key) === String.prototype) {
      return tables.string[key];
    }
    if (base instanceof Number && tables.number[key] &&
        findDescriptorOwner(base, key) === Number.prototype) {
      return tables.number[key];
    }
    if (base instanceof Boolean && tables.boolean[key] &&
        findDescriptorOwner(base, key) === Boolean.prototype) {
      return tables.boolean[key];
    }
    if (typeof base === 'function' && tables.function[key] &&
        findDescriptorOwner(base, key) === Function.prototype) {
      return tables.function[key];
    }
    if (isObjectLike(base) && tables.object[key] &&
        findDescriptorOwner(base, key) === Object.prototype) {
      return tables.object[key];
    }
    return null;
  }

  /* ---------------- Array.prototype 方法 ---------------- */
  function buildArrayMethods() {
    var table = {};
    table.at = makeBuiltinFunction('at', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.at');
        return hostDelegate(Array.prototype.at, thisArg, args);
      });
    table.concat = makeBuiltinFunction('concat', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.concat');
        return hostDelegate(Array.prototype.concat, thisArg, args);
      });
    table.copyWithin = makeBuiltinFunction('copyWithin', 2,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.copyWithin');
        return hostDelegate(Array.prototype.copyWithin, thisArg, args);
      });
    table.entries = makeBuiltinFunction('entries', 0,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.entries');
        return hostDelegate(Array.prototype.entries, thisArg, args);
      });
    table.every = makeBuiltinFunction('every', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.every');
        requireCallable(args[0], 'Array.prototype.every');
        return hostDelegate(Array.prototype.every, thisArg, args);
      });
    table.fill = makeBuiltinFunction('fill', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.fill');
        return hostDelegate(Array.prototype.fill, thisArg, args);
      });
    table.filter = makeBuiltinFunction('filter', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.filter');
        requireCallable(args[0], 'Array.prototype.filter');
        return hostDelegate(Array.prototype.filter, thisArg, args);
      });
    table.find = makeBuiltinFunction('find', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.find');
        requireCallable(args[0], 'Array.prototype.find');
        return hostDelegate(Array.prototype.find, thisArg, args);
      });
    table.findIndex = makeBuiltinFunction('findIndex', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.findIndex');
        requireCallable(args[0], 'Array.prototype.findIndex');
        return hostDelegate(Array.prototype.findIndex, thisArg, args);
      });
    table.findLast = makeBuiltinFunction('findLast', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.findLast');
        requireCallable(args[0], 'Array.prototype.findLast');
        return hostDelegate(Array.prototype.findLast, thisArg, args);
      });
    table.findLastIndex = makeBuiltinFunction('findLastIndex', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.findLastIndex');
        requireCallable(args[0], 'Array.prototype.findLastIndex');
        return hostDelegate(Array.prototype.findLastIndex, thisArg, args);
      });
    table.flat = makeBuiltinFunction('flat', 0,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.flat');
        return hostDelegate(Array.prototype.flat, thisArg, args);
      });
    table.flatMap = makeBuiltinFunction('flatMap', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.flatMap');
        requireCallable(args[0], 'Array.prototype.flatMap');
        return hostDelegate(Array.prototype.flatMap, thisArg, args);
      });
    table.forEach = makeBuiltinFunction('forEach', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.forEach');
        requireCallable(args[0], 'Array.prototype.forEach');
        return hostDelegate(Array.prototype.forEach, thisArg, args);
      });
    table.includes = makeBuiltinFunction('includes', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.includes');
        return hostDelegate(Array.prototype.includes, thisArg, args);
      });
    table.indexOf = makeBuiltinFunction('indexOf', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.indexOf');
        return hostDelegate(Array.prototype.indexOf, thisArg, args);
      });
    table.join = makeBuiltinFunction('join', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.join');
        return hostDelegate(Array.prototype.join, thisArg, args);
      });
    table.keys = makeBuiltinFunction('keys', 0,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.keys');
        return hostDelegate(Array.prototype.keys, thisArg, args);
      });
    table.lastIndexOf = makeBuiltinFunction('lastIndexOf', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.lastIndexOf');
        return hostDelegate(Array.prototype.lastIndexOf, thisArg, args);
      });
    table.map = makeBuiltinFunction('map', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.map');
        requireCallable(args[0], 'Array.prototype.map');
        return hostDelegate(Array.prototype.map, thisArg, args);
      });
    table.pop = makeBuiltinFunction('pop', 0,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.pop');
        return hostDelegate(Array.prototype.pop, thisArg, args);
      });
    table.push = makeBuiltinFunction('push', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.push');
        return hostDelegate(Array.prototype.push, thisArg, args);
      });
    table.reduce = makeBuiltinFunction('reduce', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.reduce');
        requireCallable(args[0], 'Array.prototype.reduce');
        if (toLength(toObject(thisArg, null).length, null) === 0 &&
            args.length < 2) {
          throw typeError('Reduce of empty array with no initial value', null);
        }
        return hostDelegate(Array.prototype.reduce, thisArg, args);
      });
    table.reduceRight = makeBuiltinFunction('reduceRight', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.reduceRight');
        requireCallable(args[0], 'Array.prototype.reduceRight');
        if (toLength(toObject(thisArg, null).length, null) === 0 &&
            args.length < 2) {
          throw typeError('Reduce of empty array with no initial value', null);
        }
        return hostDelegate(Array.prototype.reduceRight, thisArg, args);
      });
    table.reverse = makeBuiltinFunction('reverse', 0,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.reverse');
        return hostDelegate(Array.prototype.reverse, thisArg, args);
      });
    table.shift = makeBuiltinFunction('shift', 0,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.shift');
        return hostDelegate(Array.prototype.shift, thisArg, args);
      });
    table.slice = makeBuiltinFunction('slice', 2,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.slice');
        return hostDelegate(Array.prototype.slice, thisArg, args);
      });
    table.some = makeBuiltinFunction('some', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.some');
        requireCallable(args[0], 'Array.prototype.some');
        return hostDelegate(Array.prototype.some, thisArg, args);
      });
    table.splice = makeBuiltinFunction('splice', 2,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.splice');
        return hostDelegate(Array.prototype.splice, thisArg, args);
      });
    table.toLocaleString = makeBuiltinFunction('toLocaleString', 0,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.toLocaleString');
        return hostDelegate(Array.prototype.toLocaleString, thisArg, args);
      });
    table.toString = makeBuiltinFunction('toString', 0,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.toString');
        return hostDelegate(Array.prototype.toString, thisArg, args);
      });
    table.unshift = makeBuiltinFunction('unshift', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.unshift');
        return hostDelegate(Array.prototype.unshift, thisArg, args);
      });
    table.values = makeBuiltinFunction('values', 0,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.values');
        return hostDelegate(Array.prototype.values, thisArg, args);
      });
    table.sort = makeBuiltinFunction('sort', 1, function (thisArg, args) {
      requireObjectCoercible(thisArg, 'Array.prototype.sort');
      var compareFn = args[0];
      if (compareFn !== undefined) {
        requireCallable(compareFn, 'Array.prototype.sort');
        return hostDelegate(Array.prototype.sort, thisArg, [
          function (a, b) {
            var result = callValue(compareFn, undefined, [a, b], null);
            return toNumber(result, null);
          }
        ]);
      }
      return hostDelegate(Array.prototype.sort, thisArg, []);
    });
    table.toReversed = makeBuiltinFunction('toReversed', 0,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.toReversed');
        if (typeof Array.prototype.toReversed === 'function') {
          return hostDelegate(Array.prototype.toReversed, thisArg, args);
        }
        return hostDelegate(Array.prototype.slice, thisArg, []).reverse();
      });
    table.toSorted = makeBuiltinFunction('toSorted', 1,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.toSorted');
        if (args[0] !== undefined) requireCallable(args[0], 'Array.prototype.toSorted');
        if (typeof Array.prototype.toSorted === 'function') {
          return hostDelegate(Array.prototype.toSorted, thisArg, args);
        }
        var copy = hostDelegate(Array.prototype.slice, thisArg, []);
        return callValue(table.sort, copy, args, null);
      });
    table.toSpliced = makeBuiltinFunction('toSpliced', 2,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.toSpliced');
        if (typeof Array.prototype.toSpliced === 'function') {
          return hostDelegate(Array.prototype.toSpliced, thisArg, args);
        }
        var copy2 = hostDelegate(Array.prototype.slice, thisArg, []);
        hostDelegate(Array.prototype.splice, copy2, args);
        return copy2;
      });
    table.with = makeBuiltinFunction('with', 2,
      function (thisArg, args) {
        requireObjectCoercible(thisArg, 'Array.prototype.with');
        if (typeof Array.prototype.with === 'function') {
          return hostDelegate(Array.prototype.with, thisArg, args);
        }
        var copy3 = hostDelegate(Array.prototype.slice, thisArg, []);
        var idx = toIntegerOrInfinity(args[0], null);
        if (idx < 0) idx += copy3.length;
        if (idx < 0 || idx >= copy3.length) throw rangeError('Invalid index', null);
        copy3[idx] = args[1];
        return copy3;
      });
    table[Symbol.iterator] = table.values;
    table[Symbol.unscopables] = {
      at: true, copyWithin: true, entries: true, fill: true,
      find: true, findIndex: true, findLast: true, findLastIndex: true,
      flat: true, flatMap: true, includes: true, keys: true,
      toReversed: true, toSorted: true, toSpliced: true, values: true
    };
    return table;
  }

  /* ---------------- String.prototype 方法 ---------------- */
  function requireStringThis(thisArg, methodName) {
    if (thisArg === null || thisArg === undefined) {
      throw typeError('String.prototype.' + methodName +
        ' called on null or undefined', null);
    }
    return toStringJS(thisArg, null);
  }

  function buildStringMethods() {
    var table = {};
    table.at = makeBuiltinFunction('at', 1,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'at');
        return hostDelegate(String.prototype.at, str, args);
      });
    table.charAt = makeBuiltinFunction('charAt', 1,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'charAt');
        return hostDelegate(String.prototype.charAt, str, args);
      });
    table.charCodeAt = makeBuiltinFunction('charCodeAt', 1,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'charCodeAt');
        return hostDelegate(String.prototype.charCodeAt, str, args);
      });
    table.codePointAt = makeBuiltinFunction('codePointAt', 1,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'codePointAt');
        return hostDelegate(String.prototype.codePointAt, str, args);
      });
    table.concat = makeBuiltinFunction('concat', 1,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'concat');
        return hostDelegate(String.prototype.concat, str, args);
      });
    table.endsWith = makeBuiltinFunction('endsWith', 1,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'endsWith');
        return hostDelegate(String.prototype.endsWith, str, args);
      });
    table.includes = makeBuiltinFunction('includes', 1,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'includes');
        return hostDelegate(String.prototype.includes, str, args);
      });
    table.indexOf = makeBuiltinFunction('indexOf', 1,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'indexOf');
        return hostDelegate(String.prototype.indexOf, str, args);
      });
    table.lastIndexOf = makeBuiltinFunction('lastIndexOf', 1,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'lastIndexOf');
        return hostDelegate(String.prototype.lastIndexOf, str, args);
      });
    table.localeCompare = makeBuiltinFunction('localeCompare', 1,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'localeCompare');
        return hostDelegate(String.prototype.localeCompare, str, args);
      });
    table.match = makeBuiltinFunction('match', 1,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'match');
        return hostDelegate(String.prototype.match, str, args);
      });
    table.matchAll = makeBuiltinFunction('matchAll', 1,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'matchAll');
        return hostDelegate(String.prototype.matchAll, str, args);
      });
    table.normalize = makeBuiltinFunction('normalize', 0,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'normalize');
        return hostDelegate(String.prototype.normalize, str, args);
      });
    table.padEnd = makeBuiltinFunction('padEnd', 1,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'padEnd');
        return hostDelegate(String.prototype.padEnd, str, args);
      });
    table.padStart = makeBuiltinFunction('padStart', 1,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'padStart');
        return hostDelegate(String.prototype.padStart, str, args);
      });
    table.repeat = makeBuiltinFunction('repeat', 1,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'repeat');
        var count = toIntegerOrInfinity(args[0], null);
        if (count < 0 || count === Infinity) {
          throw rangeError('Invalid count value', null);
        }
        return hostDelegate(String.prototype.repeat, str, args);
      });
    table.replace = makeBuiltinFunction('replace', 2,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'replace');
        if (args[0] === undefined || args[1] === undefined) {
          args = [args[0], args[1]];
        }
        return hostDelegate(String.prototype.replace, str, args);
      });
    table.replaceAll = makeBuiltinFunction('replaceAll', 2,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'replaceAll');
        if (args[0] === undefined || args[1] === undefined) {
          args = [args[0], args[1]];
        }
        return hostDelegate(String.prototype.replaceAll, str, args);
      });
    table.search = makeBuiltinFunction('search', 1,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'search');
        return hostDelegate(String.prototype.search, str, args);
      });
    table.slice = makeBuiltinFunction('slice', 2,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'slice');
        return hostDelegate(String.prototype.slice, str, args);
      });
    table.split = makeBuiltinFunction('split', 2,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'split');
        return hostDelegate(String.prototype.split, str, args);
      });
    table.startsWith = makeBuiltinFunction('startsWith', 1,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'startsWith');
        return hostDelegate(String.prototype.startsWith, str, args);
      });
    table.substring = makeBuiltinFunction('substring', 2,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'substring');
        return hostDelegate(String.prototype.substring, str, args);
      });
    table.toLocaleLowerCase = makeBuiltinFunction('toLocaleLowerCase', 0,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'toLocaleLowerCase');
        return hostDelegate(String.prototype.toLocaleLowerCase, str, args);
      });
    table.toLocaleUpperCase = makeBuiltinFunction('toLocaleUpperCase', 0,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'toLocaleUpperCase');
        return hostDelegate(String.prototype.toLocaleUpperCase, str, args);
      });
    table.toLowerCase = makeBuiltinFunction('toLowerCase', 0,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'toLowerCase');
        return hostDelegate(String.prototype.toLowerCase, str, args);
      });
    table.toUpperCase = makeBuiltinFunction('toUpperCase', 0,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'toUpperCase');
        return hostDelegate(String.prototype.toUpperCase, str, args);
      });
    table.trim = makeBuiltinFunction('trim', 0,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'trim');
        return hostDelegate(String.prototype.trim, str, args);
      });
    table.trimEnd = makeBuiltinFunction('trimEnd', 0,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'trimEnd');
        return hostDelegate(String.prototype.trimEnd, str, args);
      });
    table.trimStart = makeBuiltinFunction('trimStart', 0,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, 'trimStart');
        return hostDelegate(String.prototype.trimStart, str, args);
      });
    table.toString = makeBuiltinFunction('toString', 0,
      function (thisArg, args) {
        if (typeof thisArg !== 'string' &&
            !(thisArg instanceof String)) {
          throw typeError('String.prototype.toString requires that ' +
            "'this' be a String", null);
        }
        return hostDelegate(String.prototype.toString, thisArg, args);
      });
    table.valueOf = makeBuiltinFunction('valueOf', 0,
      function (thisArg, args) {
        if (typeof thisArg !== 'string' &&
            !(thisArg instanceof String)) {
          throw typeError('String.prototype.valueOf requires that ' +
            "'this' be a String", null);
        }
        return hostDelegate(String.prototype.valueOf, thisArg, args);
      });
    table[Symbol.iterator] = makeBuiltinFunction('[Symbol.iterator]', 0,
      function (thisArg, args) {
        var str = requireStringThis(thisArg, '[Symbol.iterator]');
        return hostDelegate(String.prototype[Symbol.iterator], str, args);
      });
    return table;
  }

  /* ---------------- Math 物件 ---------------- */
  function buildMathObject() {
    var math = {};
    Object.defineProperty(math, Symbol.toStringTag, {
      value: 'Math', configurable: true
    });
    Object.defineProperty(math, 'E', {
      value: Math.E, writable: false,
      enumerable: false, configurable: false
    });
    Object.defineProperty(math, 'LN10', {
      value: Math.LN10, writable: false,
      enumerable: false, configurable: false
    });
    Object.defineProperty(math, 'LN2', {
      value: Math.LN2, writable: false,
      enumerable: false, configurable: false
    });
    Object.defineProperty(math, 'LOG10E', {
      value: Math.LOG10E, writable: false,
      enumerable: false, configurable: false
    });
    Object.defineProperty(math, 'LOG2E', {
      value: Math.LOG2E, writable: false,
      enumerable: false, configurable: false
    });
    Object.defineProperty(math, 'PI', {
      value: Math.PI, writable: false,
      enumerable: false, configurable: false
    });
    Object.defineProperty(math, 'SQRT1_2', {
      value: Math.SQRT1_2, writable: false,
      enumerable: false, configurable: false
    });
    Object.defineProperty(math, 'SQRT2', {
      value: Math.SQRT2, writable: false,
      enumerable: false, configurable: false
    });
    defineBuiltinMethod(math, 'abs', 1, function (thisArg, args) {
      return Math.abs(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'acos', 1, function (thisArg, args) {
      return Math.acos(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'acosh', 1, function (thisArg, args) {
      return Math.acosh(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'asin', 1, function (thisArg, args) {
      return Math.asin(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'asinh', 1, function (thisArg, args) {
      return Math.asinh(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'atan', 1, function (thisArg, args) {
      return Math.atan(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'atanh', 1, function (thisArg, args) {
      return Math.atanh(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'cbrt', 1, function (thisArg, args) {
      return Math.cbrt(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'ceil', 1, function (thisArg, args) {
      return Math.ceil(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'clz32', 1, function (thisArg, args) {
      return Math.clz32(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'cos', 1, function (thisArg, args) {
      return Math.cos(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'cosh', 1, function (thisArg, args) {
      return Math.cosh(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'exp', 1, function (thisArg, args) {
      return Math.exp(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'expm1', 1, function (thisArg, args) {
      return Math.expm1(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'floor', 1, function (thisArg, args) {
      return Math.floor(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'fround', 1, function (thisArg, args) {
      return Math.fround(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'log', 1, function (thisArg, args) {
      return Math.log(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'log10', 1, function (thisArg, args) {
      return Math.log10(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'log1p', 1, function (thisArg, args) {
      return Math.log1p(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'log2', 1, function (thisArg, args) {
      return Math.log2(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'round', 1, function (thisArg, args) {
      return Math.round(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'sign', 1, function (thisArg, args) {
      return Math.sign(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'sin', 1, function (thisArg, args) {
      return Math.sin(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'sinh', 1, function (thisArg, args) {
      return Math.sinh(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'sqrt', 1, function (thisArg, args) {
      return Math.sqrt(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'tan', 1, function (thisArg, args) {
      return Math.tan(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'tanh', 1, function (thisArg, args) {
      return Math.tanh(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'trunc', 1, function (thisArg, args) {
      return Math.trunc(toNumber(args[0], null));
    });
    defineBuiltinMethod(math, 'atan2', 2, function (thisArg, args) {
      return Math.atan2(toNumber(args[0], null), toNumber(args[1], null));
    });
    defineBuiltinMethod(math, 'imul', 2, function (thisArg, args) {
      return Math.imul(toNumber(args[0], null), toNumber(args[1], null));
    });
    defineBuiltinMethod(math, 'pow', 2, function (thisArg, args) {
      return Math.pow(toNumber(args[0], null), toNumber(args[1], null));
    });
    defineBuiltinMethod(math, 'hypot', 2, function (thisArg, args) {
      var numbers = args.map(function (v) { return toNumber(v, null); });
      return Math.hypot.apply(null, numbers);
    });
    defineBuiltinMethod(math, 'max', 2, function (thisArg, args) {
      var numbers = args.map(function (v) { return toNumber(v, null); });
      return Math.max.apply(null, numbers);
    });
    defineBuiltinMethod(math, 'min', 2, function (thisArg, args) {
      var numbers = args.map(function (v) { return toNumber(v, null); });
      return Math.min.apply(null, numbers);
    });
    defineBuiltinMethod(math, 'random', 0, function () {
      return Math.random();
    });
    return math;
  }

  /* ---------------- Number/Boolean/BigInt/Symbol prototype ---------------- */

  function buildNumberMethods() {
    var table = {};
    function requireNumberThis(thisArg, name) {
      if (typeof thisArg !== 'number' && !(thisArg instanceof Number)) {
        throw typeError("Number.prototype." + name +
          " requires that 'this' be a Number", null);
      }
      return Number(thisArg);
    }
    table.toExponential = makeBuiltinFunction('toExponential', 1,
      function (thisArg, args) {
        var n = requireNumberThis(thisArg, 'toExponential');
        return hostDelegate(Number.prototype.toExponential, n, args);
      });
    table.toFixed = makeBuiltinFunction('toFixed', 1,
      function (thisArg, args) {
        var n = requireNumberThis(thisArg, 'toFixed');
        var digits = args[0] === undefined
          ? 0 : toIntegerOrInfinity(args[0], null);
        if (digits < 0 || digits > 100) {
          throw rangeError(
            'toFixed() digits argument must be between 0 and 100', null);
        }
        return hostDelegate(Number.prototype.toFixed, n, [digits]);
      });
    table.toLocaleString = makeBuiltinFunction('toLocaleString', 0,
      function (thisArg, args) {
        var n = requireNumberThis(thisArg, 'toLocaleString');
        return hostDelegate(Number.prototype.toLocaleString, n, args);
      });
    table.toPrecision = makeBuiltinFunction('toPrecision', 1,
      function (thisArg, args) {
        var n = requireNumberThis(thisArg, 'toPrecision');
        if (args[0] === undefined) return numberToString(n);
        return hostDelegate(Number.prototype.toPrecision, n, args);
      });
    table.toString = makeBuiltinFunction('toString', 1,
      function (thisArg, args) {
        var n = requireNumberThis(thisArg, 'toString');
        var radix = args[0] === undefined
          ? 10 : toIntegerOrInfinity(args[0], null);
        if (radix < 2 || radix > 36) {
          throw rangeError(
            'toString() radix argument must be between 2 and 36', null);
        }
        return hostDelegate(Number.prototype.toString, n, [radix]);
      });
    table.valueOf = makeBuiltinFunction('valueOf', 0,
      function (thisArg, args) {
        return requireNumberThis(thisArg, 'valueOf');
      });
    return table;
  }

  function buildBooleanMethods() {
    var table = {};
    function requireBooleanThis(thisArg, name) {
      if (typeof thisArg !== 'boolean' && !(thisArg instanceof Boolean)) {
        throw typeError("Boolean.prototype." + name +
          " requires that 'this' be a Boolean", null);
      }
      return Boolean(thisArg);
    }
    table.toString = makeBuiltinFunction('toString', 0,
      function (thisArg) {
        return requireBooleanThis(thisArg, 'toString') ? 'true' : 'false';
      });
    table.valueOf = makeBuiltinFunction('valueOf', 0,
      function (thisArg) {
        return requireBooleanThis(thisArg, 'valueOf');
      });
    return table;
  }

  function buildBigIntMethods() {
    var table = {};
    function requireBigIntThis(thisArg, name) {
      var value = thisArg instanceof Object &&
          typeof thisArg.valueOf === 'function'
        ? thisArg.valueOf() : thisArg;
      if (typeof value !== 'bigint') {
        throw typeError("BigInt.prototype." + name +
          " requires that 'this' be a BigInt", null);
      }
      return value;
    }
    table.toLocaleString = makeBuiltinFunction('toLocaleString', 0,
      function (thisArg, args) {
        var value = requireBigIntThis(thisArg, 'toLocaleString');
        return hostDelegate(BigInt.prototype.toLocaleString, value, args);
      });
    table.toString = makeBuiltinFunction('toString', 1,
      function (thisArg, args) {
        var value = requireBigIntThis(thisArg, 'toString');
        var radix = args[0] === undefined
          ? 10 : toIntegerOrInfinity(args[0], null);
        if (radix < 2 || radix > 36) {
          throw rangeError(
            'toString() radix argument must be between 2 and 36', null);
        }
        return hostDelegate(BigInt.prototype.toString, value, [radix]);
      });
    table.valueOf = makeBuiltinFunction('valueOf', 0,
      function (thisArg) {
        return requireBigIntThis(thisArg, 'valueOf');
      });
    return table;
  }

  function buildSymbolMethods() {
    var table = {};
    function requireSymbolThis(thisArg, name) {
      var value = thisArg instanceof Object &&
          typeof thisArg.valueOf === 'function'
        ? thisArg.valueOf() : thisArg;
      if (typeof value !== 'symbol') {
        throw typeError("Symbol.prototype." + name +
          " requires that 'this' be a Symbol", null);
      }
      return value;
    }
    table.toString = makeBuiltinFunction('toString', 0,
      function (thisArg) {
        return requireSymbolThis(thisArg, 'toString').toString();
      });
    table.valueOf = makeBuiltinFunction('valueOf', 0,
      function (thisArg) {
        return requireSymbolThis(thisArg, 'valueOf');
      });
    Object.defineProperty(table, 'description', {
      get: function () { return undefined; }, configurable: true
    });
    return table;
  }

  /* ---------------- Object.prototype 方法 ---------------- */

  function buildObjectMethods() {
    var table = {};
    table.hasOwnProperty = makeBuiltinFunction('hasOwnProperty', 1,
      function (thisArg, args) {
        var obj = toObject(thisArg, null);
        var key = toPropertyKey(args[0], null);
        return Object.prototype.hasOwnProperty.call(obj, key);
      });
    table.isPrototypeOf = makeBuiltinFunction('isPrototypeOf', 1,
      function (thisArg, args) {
        if (!isObjectLike(args[0])) return false;
        var proto = toObject(thisArg, null);
        var cur = Object.getPrototypeOf(args[0]);
        while (cur !== null) {
          if (cur === proto) return true;
          cur = Object.getPrototypeOf(cur);
        }
        return false;
      });
    table.propertyIsEnumerable = makeBuiltinFunction(
      'propertyIsEnumerable', 1, function (thisArg, args) {
        var obj = toObject(thisArg, null);
        var key = toPropertyKey(args[0], null);
        var desc = Object.getOwnPropertyDescriptor(obj, key);
        return !!desc && !!desc.enumerable;
      });
    table.toString = makeBuiltinFunction('toString', 0, function (thisArg) {
      if (thisArg === undefined) return '[object Undefined]';
      if (thisArg === null) return '[object Null]';
      var obj = toObject(thisArg, null);
      var tag = obj[Symbol.toStringTag];
      if (typeof tag === 'string') return '[object ' + tag + ']';
      if (Array.isArray(obj)) return '[object Array]';
      if (obj instanceof Date) return '[object Date]';
      if (obj instanceof RegExp) return '[object RegExp]';
      if (obj instanceof Map) return '[object Map]';
      if (obj instanceof Set) return '[object Set]';
      if (obj instanceof Error) return '[object Error]';
      if (typeof obj === 'function') return '[object Function]';
      return '[object Object]';
    });
    table.toLocaleString = makeBuiltinFunction('toLocaleString', 0,
      function (thisArg, args) {
        var obj = toObject(thisArg, null);
        var method = obj.toString;
        if (typeof method !== 'function') {
          throw typeError('toString is not a function', null);
        }
        return callValue(method, obj, args, null);
      });
    table.valueOf = makeBuiltinFunction('valueOf', 0, function (thisArg) {
      return toObject(thisArg, null);
    });
    table.__defineGetter__ = makeBuiltinFunction('__defineGetter__', 2,
      function (thisArg, args) {
        var obj = toObject(thisArg, null);
        var key = toPropertyKey(args[0], null);
        requireCallable(args[1], '__defineGetter__');
        Object.defineProperty(obj, key, {
          get: args[1], enumerable: true, configurable: true
        });
        return undefined;
      });
    table.__defineSetter__ = makeBuiltinFunction('__defineSetter__', 2,
      function (thisArg, args) {
        var obj = toObject(thisArg, null);
        var key = toPropertyKey(args[0], null);
        requireCallable(args[1], '__defineSetter__');
        Object.defineProperty(obj, key, {
          set: args[1], enumerable: true, configurable: true
        });
        return undefined;
      });
    table.__lookupGetter__ = makeBuiltinFunction('__lookupGetter__', 1,
      function (thisArg, args) {
        var obj = toObject(thisArg, null);
        var key = toPropertyKey(args[0], null);
        var desc = findDescriptor(obj, key);
        return desc && desc.get ? desc.get : undefined;
      });
    table.__lookupSetter__ = makeBuiltinFunction('__lookupSetter__', 1,
      function (thisArg, args) {
        var obj = toObject(thisArg, null);
        var key = toPropertyKey(args[0], null);
        var desc = findDescriptor(obj, key);
        return desc && desc.set ? desc.set : undefined;
      });
    return table;
  }

  /* ---------------- Function.prototype 方法 ---------------- */

  function buildFunctionMethods() {
    var table = {};
    table.call = makeBuiltinFunction('call', 1, function (thisArg, args) {
      requireCallable(thisArg, 'Function.prototype.call');
      return callValue(thisArg, args[0], args.slice(1), null);
    });
    table.apply = makeBuiltinFunction('apply', 2, function (thisArg, args) {
      requireCallable(thisArg, 'Function.prototype.apply');
      var argList = args[1] === null || args[1] === undefined
        ? []
        : arrayLikeToArray(args[1], null, null);
      return callValue(thisArg, args[0], argList, null);
    });
    table.bind = makeBuiltinFunction('bind', 1, function (thisArg, args) {
      requireCallable(thisArg, 'Function.prototype.bind');
      var target = thisArg;
      var boundThis = args[0];
      var boundArgs = args.slice(1);
      var bound = function () {
        var allArgs = boundArgs.concat(
          Array.prototype.slice.call(arguments));
        if (new.target !== undefined) {
          return constructValue(target, allArgs, null, new.target);
        }
        return callValue(target, boundThis, allArgs, null);
      };
      Object.defineProperties(bound, {
        _boundTarget: { value: target, enumerable: false },
        _boundThis: { value: boundThis, enumerable: false },
        _boundArgs: { value: boundArgs, enumerable: false }
      });
      var targetLength = typeof target.length === 'number' ? target.length : 0;
      try {
        Object.defineProperty(bound, 'length', {
          value: Math.max(0, targetLength - boundArgs.length),
          configurable: true
        });
        Object.defineProperty(bound, 'name', {
          value: 'bound ' + (target.name || ''), configurable: true
        });
      } catch (ignore) { /* 忽略 */ }
      Object.defineProperty(bound, Symbol.hasInstance, {
        value: function (instance) {
          return instanceOfValue(instance, target, null);
        },
        configurable: true
      });
      return bound;
    });
    table.toString = makeBuiltinFunction('toString', 0, function (thisArg) {
      requireCallable(thisArg, 'Function.prototype.toString');
      if (thisArg._interp) {
        var node = thisArg._interp.node;
        var kind = thisArg._interp.isClassConstructor ? 'class '
          : (node.async ? 'async function ' : 'function ');
        return kind + (thisArg._interp.name || '') +
          '() { [mini browser code] }';
      }
      if (thisArg._builtin) {
        return 'function ' + (thisArg.name || '') +
          '() { [native code] }';
      }
      return hostDelegate(Function.prototype.toString, thisArg, []);
    });
    return table;
  }

  function buildBuiltinTables() {
    return {
      array: buildArrayMethods(),
      string: buildStringMethods(),
      number: buildNumberMethods(),
      boolean: buildBooleanMethods(),
      bigint: buildBigIntMethods(),
      symbol: buildSymbolMethods(),
      object: buildObjectMethods(),
      function: buildFunctionMethods()
    };
  }

  /* ================================================================
   * 十六、核心建構子：Object / Array / String / Number / Boolean /
   * Function。prototype 直接指向 host prototype，讓字面值與 host
   * 物件的 instanceof 成立；靜態方法由本引擎實作。
   * ================================================================ */

  function toPropertyDescriptor(descObj, node) {
    if (!isObjectLike(descObj)) {
      throw typeError('Property description must be an object', node);
    }
    var desc = {};
    if ('enumerable' in descObj) desc.enumerable = toBoolean(descObj.enumerable);
    if ('configurable' in descObj) {
      desc.configurable = toBoolean(descObj.configurable);
    }
    if ('value' in descObj) desc.value = descObj.value;
    if ('writable' in descObj) desc.writable = toBoolean(descObj.writable);
    if ('get' in descObj) {
      if (descObj.get !== undefined) requireCallable(descObj.get, 'getter');
      desc.get = descObj.get;
    }
    if ('set' in descObj) {
      if (descObj.set !== undefined) requireCallable(descObj.set, 'setter');
      desc.set = descObj.set;
    }
    if (('get' in desc || 'set' in desc) &&
        ('value' in desc || 'writable' in desc)) {
      throw typeError(
        'Invalid property descriptor. Cannot both specify accessors and a value or writable attribute',
        node);
    }
    return desc;
  }

  function makeObjectConstructor() {
    function ObjectCtor(value) {
      if (value === undefined || value === null) return {};
      return toObject(value, null);
    }
    ObjectCtor.prototype = Object.prototype;

    defineBuiltinMethod(ObjectCtor, 'assign', 2, function (thisArg, args) {
      var target = toObject(args[0], null);
      for (var i = 1; i < args.length; i++) {
        copyOwnEnumerable(target, args[i], null, null);
      }
      return target;
    });
    defineBuiltinMethod(ObjectCtor, 'create', 2, function (thisArg, args) {
      var proto = args[0];
      if (proto !== null && !isObjectLike(proto)) {
        throw typeError(
          'Object prototype may only be an Object or null: ' +
          describeValueForError(proto), null);
      }
      var obj = Object.create(proto);
      if (args[1] !== undefined) {
        definePropertiesImpl(obj, args[1]);
      }
      return obj;
    });
    defineBuiltinMethod(ObjectCtor, 'defineProperty', 3,
      function (thisArg, args) {
        if (!isObjectLike(args[0])) {
          throw typeError('Object.defineProperty called on non-object', null);
        }
        var key = toPropertyKey(args[1], null);
        var desc = toPropertyDescriptor(args[2], null);
        try {
          Object.defineProperty(args[0], key, desc);
        } catch (err) {
          throw wrapHostError(err, null);
        }
        return args[0];
      });
    defineBuiltinMethod(ObjectCtor, 'defineProperties', 2,
      function (thisArg, args) {
        if (!isObjectLike(args[0])) {
          throw typeError('Object.defineProperties called on non-object', null);
        }
        return definePropertiesImpl(args[0], args[1]);
      });
    defineBuiltinMethod(ObjectCtor, 'entries', 1, function (thisArg, args) {
      var obj = toObject(args[0], null);
      return Object.keys(obj).map(function (key) {
        return [key, obj[key]];
      });
    });
    defineBuiltinMethod(ObjectCtor, 'values', 1, function (thisArg, args) {
      var obj = toObject(args[0], null);
      return Object.keys(obj).map(function (key) { return obj[key]; });
    });
    defineBuiltinMethod(ObjectCtor, 'keys', 1, function (thisArg, args) {
      return Object.keys(toObject(args[0], null));
    });
    defineBuiltinMethod(ObjectCtor, 'fromEntries', 1,
      function (thisArg, args) {
        var obj = {};
        var entries = iterableToArray(args[0], null, null);
        entries.forEach(function (entry) {
          if (!isObjectLike(entry)) {
            throw typeError('Iterator value is not an entry object', null);
          }
          obj[toPropertyKey(entry[0], null)] = entry[1];
        });
        return obj;
      });
    defineBuiltinMethod(ObjectCtor, 'freeze', 1, function (thisArg, args) {
      if (!isObjectLike(args[0])) return args[0];
      return Object.freeze(args[0]);
    });
    defineBuiltinMethod(ObjectCtor, 'seal', 1, function (thisArg, args) {
      if (!isObjectLike(args[0])) return args[0];
      return Object.seal(args[0]);
    });
    defineBuiltinMethod(ObjectCtor, 'preventExtensions', 1,
      function (thisArg, args) {
        if (!isObjectLike(args[0])) return args[0];
        return Object.preventExtensions(args[0]);
      });
    defineBuiltinMethod(ObjectCtor, 'isFrozen', 1, function (thisArg, args) {
      if (!isObjectLike(args[0])) return true;
      return Object.isFrozen(args[0]);
    });
    defineBuiltinMethod(ObjectCtor, 'isSealed', 1, function (thisArg, args) {
      if (!isObjectLike(args[0])) return true;
      return Object.isSealed(args[0]);
    });
    defineBuiltinMethod(ObjectCtor, 'isExtensible', 1,
      function (thisArg, args) {
        if (!isObjectLike(args[0])) return false;
        return Object.isExtensible(args[0]);
      });
    defineBuiltinMethod(ObjectCtor, 'getPrototypeOf', 1,
      function (thisArg, args) {
        return Object.getPrototypeOf(toObject(args[0], null));
      });
    defineBuiltinMethod(ObjectCtor, 'setPrototypeOf', 2,
      function (thisArg, args) {
        requireObjectCoercible(args[0], 'Object.setPrototypeOf');
        if (args[1] !== null && !isObjectLike(args[1])) {
          throw typeError(
            'Object prototype may only be an Object or null', null);
        }
        if (!isObjectLike(args[0])) return args[0];
        try {
          Object.setPrototypeOf(args[0], args[1]);
        } catch (err) {
          throw wrapHostError(err, null);
        }
        return args[0];
      });
    defineBuiltinMethod(ObjectCtor, 'getOwnPropertyDescriptor', 2,
      function (thisArg, args) {
        var obj = toObject(args[0], null);
        var key = toPropertyKey(args[1], null);
        return Object.getOwnPropertyDescriptor(obj, key);
      });
    defineBuiltinMethod(ObjectCtor, 'getOwnPropertyDescriptors', 1,
      function (thisArg, args) {
        var obj = toObject(args[0], null);
        var result = {};
        Reflect.ownKeys(obj).forEach(function (key) {
          Object.defineProperty(result, key, {
            value: Object.getOwnPropertyDescriptor(obj, key),
            writable: true, enumerable: true, configurable: true
          });
        });
        return result;
      });
    defineBuiltinMethod(ObjectCtor, 'getOwnPropertyNames', 1,
      function (thisArg, args) {
        return Object.getOwnPropertyNames(toObject(args[0], null));
      });
    defineBuiltinMethod(ObjectCtor, 'getOwnPropertySymbols', 1,
      function (thisArg, args) {
        return Object.getOwnPropertySymbols(toObject(args[0], null));
      });
    defineBuiltinMethod(ObjectCtor, 'hasOwn', 2, function (thisArg, args) {
      var obj = toObject(args[0], null);
      var key = toPropertyKey(args[1], null);
      return Object.prototype.hasOwnProperty.call(obj, key);
    });
    defineBuiltinMethod(ObjectCtor, 'is', 2, function (thisArg, args) {
      return Object.is(args[0], args[1]);
    });
    defineBuiltinMethod(ObjectCtor, 'groupBy', 2, function (thisArg, args) {
      var items = iterableToArray(args[0], null, null);
      var callback = requireCallable(args[1], 'Object.groupBy');
      var result = Object.create(null);
      items.forEach(function (item, index) {
        var key = toPropertyKey(
          callValue(callback, undefined, [item, index], null), null);
        if (!Object.prototype.hasOwnProperty.call(result, key)) {
          result[key] = [];
        }
        result[key].push(item);
      });
      return result;
    });
    return ObjectCtor;
  }

  function definePropertiesImpl(obj, properties) {
    var props = toObject(properties, null);
    var keys = Reflect.ownKeys(props);
    var descriptors = [];
    keys.forEach(function (key) {
      var desc = Object.getOwnPropertyDescriptor(props, key);
      if (desc && desc.enumerable) {
        descriptors.push([key, toPropertyDescriptor(props[key], null)]);
      }
    });
    descriptors.forEach(function (pair) {
      Object.defineProperty(obj, pair[0], pair[1]);
    });
    return obj;
  }

  function makeArrayConstructor() {
    function ArrayCtor() {
      var args = Array.prototype.slice.call(arguments);
      var result;
      if (args.length === 1 && typeof args[0] === 'number') {
        var len = args[0];
        if (!Number.isInteger(len) || len < 0 || len > 4294967295) {
          throw rangeError('Invalid array length', null);
        }
        result = new Array(len);
      } else {
        result = args.slice();
      }
      if (new.target && new.target !== ArrayCtor &&
          isObjectLike(new.target.prototype)) {
        Object.setPrototypeOf(result, new.target.prototype);
      }
      return result;
    }
    ArrayCtor.prototype = Array.prototype;

    defineBuiltinMethod(ArrayCtor, 'isArray', 1, function (thisArg, args) {
      return Array.isArray(args[0]);
    });
    defineBuiltinMethod(ArrayCtor, 'from', 1, function (thisArg, args) {
      var source = args[0];
      if (source === null || source === undefined) {
        throw typeError('Array.from requires an array-like object', null);
      }
      var items = arrayLikeToArray(source, null, null);
      var mapFn = args[1];
      if (mapFn !== undefined) {
        requireCallable(mapFn, 'Array.from');
        var thisArgForMap = args[2];
        return items.map(function (item, index) {
          return callValue(mapFn, thisArgForMap, [item, index], null);
        });
      }
      return items;
    });
    defineBuiltinMethod(ArrayCtor, 'of', 0, function (thisArg, args) {
      return args.slice();
    });
    defineBuiltinMethod(ArrayCtor, 'fromAsync', 1, function (thisArg, args) {
      var globalObj = currentCtx ? currentCtx.globalObj : null;
      var PromiseCtor = globalObj && globalObj.Promise;
      var items;
      try {
        items = arrayLikeToArray(args[0], null, null);
      } catch (err) {
        if (PromiseCtor) return PromiseCtor.reject(err);
        throw err;
      }
      if (!PromiseCtor) return Promise.all(items);
      return PromiseCtor.all(items);
    });
    return ArrayCtor;
  }

  function makeStringConstructor() {
    function StringCtor(value) {
      var text = arguments.length === 0
        ? ''
        : (typeof value === 'symbol'
            ? value.toString()
            : toStringJS(value, null));
      if (new.target) {
        var obj = new String(text);
        if (new.target !== StringCtor && isObjectLike(new.target.prototype)) {
          Object.setPrototypeOf(obj, new.target.prototype);
        }
        return obj;
      }
      return text;
    }
    StringCtor.prototype = String.prototype;

    defineBuiltinMethod(StringCtor, 'fromCharCode', 1,
      function (thisArg, args) {
        var units = args.map(function (v) {
          return toNumber(v, null) & 0xffff;
        });
        return String.fromCharCode.apply(null, units);
      });
    defineBuiltinMethod(StringCtor, 'fromCodePoint', 1,
      function (thisArg, args) {
        var points = args.map(function (v) {
          var n = toNumber(v, null);
          if (!Number.isInteger(n) || n < 0 || n > 0x10ffff) {
            throw rangeError('Invalid code point ' + n, null);
          }
          return n;
        });
        return String.fromCodePoint.apply(null, points);
      });
    defineBuiltinMethod(StringCtor, 'raw', 1, function (thisArg, args) {
      var template = toObject(args[0], null);
      var raw = toObject(template.raw, null);
      var len = toLength(raw.length, null);
      var result = '';
      for (var i = 0; i < len; i++) {
        result += toStringJS(raw[i], null);
        if (i + 1 < len && i + 1 < args.length) {
          result += toStringJS(args[i + 1], null);
        }
      }
      return result;
    });
    return StringCtor;
  }

  function makeNumberConstructor() {
    function NumberCtor(value) {
      var num = arguments.length === 0
        ? 0
        : (typeof value === 'bigint' ? Number(value) : toNumber(value, null));
      if (new.target) {
        var numObj = new Number(num);
        if (new.target !== NumberCtor && isObjectLike(new.target.prototype)) {
          Object.setPrototypeOf(numObj, new.target.prototype);
        }
        return numObj;
      }
      return num;
    }
    NumberCtor.prototype = Number.prototype;

    var constants = {
      MAX_VALUE: Number.MAX_VALUE, MIN_VALUE: Number.MIN_VALUE,
      NaN: NaN, NEGATIVE_INFINITY: -Infinity, POSITIVE_INFINITY: Infinity,
      MAX_SAFE_INTEGER: 9007199254740991,
      MIN_SAFE_INTEGER: -9007199254740991,
      EPSILON: Number.EPSILON
    };
    Object.keys(constants).forEach(function (key) {
      Object.defineProperty(NumberCtor, key, {
        value: constants[key], writable: false,
        enumerable: false, configurable: false
      });
    });

    defineBuiltinMethod(NumberCtor, 'isFinite', 1, function (thisArg, args) {
      return typeof args[0] === 'number' && Number.isFinite(args[0]);
    });
    defineBuiltinMethod(NumberCtor, 'isInteger', 1, function (thisArg, args) {
      return typeof args[0] === 'number' && Number.isInteger(args[0]);
    });
    defineBuiltinMethod(NumberCtor, 'isNaN', 1, function (thisArg, args) {
      return typeof args[0] === 'number' && Number.isNaN(args[0]);
    });
    defineBuiltinMethod(NumberCtor, 'isSafeInteger', 1,
      function (thisArg, args) {
        return typeof args[0] === 'number' &&
          Number.isSafeInteger(args[0]);
      });
    defineBuiltinMethod(NumberCtor, 'parseFloat', 1, function (thisArg, args) {
      return parseFloatImpl(args[0]);
    });
    defineBuiltinMethod(NumberCtor, 'parseInt', 2, function (thisArg, args) {
      return parseIntImpl(args[0], args[1]);
    });
    return NumberCtor;
  }

  function makeBooleanConstructor() {
    function BooleanCtor(value) {
      var bool = toBoolean(value);
      if (new.target) {
        var boolObj = new Boolean(bool);
        if (new.target !== BooleanCtor && isObjectLike(new.target.prototype)) {
          Object.setPrototypeOf(boolObj, new.target.prototype);
        }
        return boolObj;
      }
      return bool;
    }
    BooleanCtor.prototype = Boolean.prototype;
    return BooleanCtor;
  }

  function makeFunctionConstructor(globalObj) {
    function FunctionCtor() {
      var args = Array.prototype.slice.call(arguments);
      var body = args.length ? toStringJS(args[args.length - 1], null) : '';
      var paramNames = args.slice(0, -1).map(function (p) {
        return toStringJS(p, null);
      });
      var source = '(function anonymous(' + paramNames.join(',') +
        ') {\n' + body + '\n})';
      var program = parse(source);
      var exprStmt = program.body[0];
      var fnNode = exprStmt.expression;
      // Function 建構子只看得到 global 作用域。
      var env = ensureGlobalEnvs(globalObj).lexicalEnv;
      var fn = makeFunction(fnNode, env, { name: 'anonymous' });
      return fn;
    }
    FunctionCtor.prototype = Function.prototype;
    return FunctionCtor;
  }

  /* ================================================================
   * 十七、Date / RegExp / Map / Set / WeakMap / WeakSet / Error
   * host-backed：實例是 host 物件（內部槽位完整），prototype 換成
   * 本引擎的中介 prototype，方法由本引擎實作後委派 host。
   * ================================================================ */

  function makeDateConstructor() {
    function DateCtor() {
      var args = Array.prototype.slice.call(arguments);
      if (!new.target) {
        return new Date().toString();
      }
      var date = Reflect.construct(Date, args);
      Object.setPrototypeOf(date,
        new.target && isObjectLike(new.target.prototype)
          ? new.target.prototype : DateCtor.prototype);
      return date;
    }
    var proto = Object.create(Date.prototype);
    DateCtor.prototype = proto;
    Object.defineProperty(proto, 'constructor', {
      value: DateCtor, writable: true, enumerable: false, configurable: true
    });
    function requireDate(thisArg, name) {
      if (!(thisArg instanceof Date)) {
        throw typeError('Date.prototype.' + name +
          ' called on incompatible receiver', null);
      }
      return thisArg;
    }
    defineBuiltinMethod(proto, 'getDate', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getDate');
        return hostDelegate(Date.prototype.getDate, date, args);
      });
    defineBuiltinMethod(proto, 'getDay', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getDay');
        return hostDelegate(Date.prototype.getDay, date, args);
      });
    defineBuiltinMethod(proto, 'getFullYear', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getFullYear');
        return hostDelegate(Date.prototype.getFullYear, date, args);
      });
    defineBuiltinMethod(proto, 'getHours', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getHours');
        return hostDelegate(Date.prototype.getHours, date, args);
      });
    defineBuiltinMethod(proto, 'getMilliseconds', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getMilliseconds');
        return hostDelegate(Date.prototype.getMilliseconds, date, args);
      });
    defineBuiltinMethod(proto, 'getMinutes', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getMinutes');
        return hostDelegate(Date.prototype.getMinutes, date, args);
      });
    defineBuiltinMethod(proto, 'getMonth', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getMonth');
        return hostDelegate(Date.prototype.getMonth, date, args);
      });
    defineBuiltinMethod(proto, 'getSeconds', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getSeconds');
        return hostDelegate(Date.prototype.getSeconds, date, args);
      });
    defineBuiltinMethod(proto, 'getTime', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getTime');
        return hostDelegate(Date.prototype.getTime, date, args);
      });
    defineBuiltinMethod(proto, 'getTimezoneOffset', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getTimezoneOffset');
        return hostDelegate(Date.prototype.getTimezoneOffset, date, args);
      });
    defineBuiltinMethod(proto, 'getUTCDate', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getUTCDate');
        return hostDelegate(Date.prototype.getUTCDate, date, args);
      });
    defineBuiltinMethod(proto, 'getUTCDay', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getUTCDay');
        return hostDelegate(Date.prototype.getUTCDay, date, args);
      });
    defineBuiltinMethod(proto, 'getUTCFullYear', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getUTCFullYear');
        return hostDelegate(Date.prototype.getUTCFullYear, date, args);
      });
    defineBuiltinMethod(proto, 'getUTCHours', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getUTCHours');
        return hostDelegate(Date.prototype.getUTCHours, date, args);
      });
    defineBuiltinMethod(proto, 'getUTCMilliseconds', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getUTCMilliseconds');
        return hostDelegate(Date.prototype.getUTCMilliseconds, date, args);
      });
    defineBuiltinMethod(proto, 'getUTCMinutes', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getUTCMinutes');
        return hostDelegate(Date.prototype.getUTCMinutes, date, args);
      });
    defineBuiltinMethod(proto, 'getUTCMonth', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getUTCMonth');
        return hostDelegate(Date.prototype.getUTCMonth, date, args);
      });
    defineBuiltinMethod(proto, 'getUTCSeconds', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getUTCSeconds');
        return hostDelegate(Date.prototype.getUTCSeconds, date, args);
      });
    defineBuiltinMethod(proto, 'getYear', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'getYear');
        return hostDelegate(Date.prototype.getYear, date, args);
      });
    defineBuiltinMethod(proto, 'setDate', 1,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'setDate');
        return hostDelegate(Date.prototype.setDate, date, args);
      });
    defineBuiltinMethod(proto, 'setFullYear', 3,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'setFullYear');
        return hostDelegate(Date.prototype.setFullYear, date, args);
      });
    defineBuiltinMethod(proto, 'setHours', 4,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'setHours');
        return hostDelegate(Date.prototype.setHours, date, args);
      });
    defineBuiltinMethod(proto, 'setMilliseconds', 1,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'setMilliseconds');
        return hostDelegate(Date.prototype.setMilliseconds, date, args);
      });
    defineBuiltinMethod(proto, 'setMinutes', 3,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'setMinutes');
        return hostDelegate(Date.prototype.setMinutes, date, args);
      });
    defineBuiltinMethod(proto, 'setMonth', 2,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'setMonth');
        return hostDelegate(Date.prototype.setMonth, date, args);
      });
    defineBuiltinMethod(proto, 'setSeconds', 2,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'setSeconds');
        return hostDelegate(Date.prototype.setSeconds, date, args);
      });
    defineBuiltinMethod(proto, 'setTime', 1,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'setTime');
        return hostDelegate(Date.prototype.setTime, date, args);
      });
    defineBuiltinMethod(proto, 'setUTCDate', 1,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'setUTCDate');
        return hostDelegate(Date.prototype.setUTCDate, date, args);
      });
    defineBuiltinMethod(proto, 'setUTCFullYear', 3,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'setUTCFullYear');
        return hostDelegate(Date.prototype.setUTCFullYear, date, args);
      });
    defineBuiltinMethod(proto, 'setUTCHours', 4,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'setUTCHours');
        return hostDelegate(Date.prototype.setUTCHours, date, args);
      });
    defineBuiltinMethod(proto, 'setUTCMilliseconds', 1,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'setUTCMilliseconds');
        return hostDelegate(Date.prototype.setUTCMilliseconds, date, args);
      });
    defineBuiltinMethod(proto, 'setUTCMinutes', 3,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'setUTCMinutes');
        return hostDelegate(Date.prototype.setUTCMinutes, date, args);
      });
    defineBuiltinMethod(proto, 'setUTCMonth', 2,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'setUTCMonth');
        return hostDelegate(Date.prototype.setUTCMonth, date, args);
      });
    defineBuiltinMethod(proto, 'setUTCSeconds', 2,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'setUTCSeconds');
        return hostDelegate(Date.prototype.setUTCSeconds, date, args);
      });
    defineBuiltinMethod(proto, 'setYear', 1,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'setYear');
        return hostDelegate(Date.prototype.setYear, date, args);
      });
    defineBuiltinMethod(proto, 'toDateString', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'toDateString');
        return hostDelegate(Date.prototype.toDateString, date, args);
      });
    defineBuiltinMethod(proto, 'toISOString', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'toISOString');
        if (!Number.isFinite(date.getTime())) {
          throw rangeError('Invalid time value', null);
        }
        return hostDelegate(Date.prototype.toISOString, date, args);
      });
    defineBuiltinMethod(proto, 'toJSON', 1,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'toJSON');
        if (!Number.isFinite(date.getTime())) return null;
        return hostDelegate(Date.prototype.toJSON, date, args);
      });
    defineBuiltinMethod(proto, 'toLocaleDateString', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'toLocaleDateString');
        return hostDelegate(Date.prototype.toLocaleDateString, date, args);
      });
    defineBuiltinMethod(proto, 'toLocaleString', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'toLocaleString');
        return hostDelegate(Date.prototype.toLocaleString, date, args);
      });
    defineBuiltinMethod(proto, 'toLocaleTimeString', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'toLocaleTimeString');
        return hostDelegate(Date.prototype.toLocaleTimeString, date, args);
      });
    defineBuiltinMethod(proto, 'toString', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'toString');
        return hostDelegate(Date.prototype.toString, date, args);
      });
    defineBuiltinMethod(proto, 'toTimeString', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'toTimeString');
        return hostDelegate(Date.prototype.toTimeString, date, args);
      });
    defineBuiltinMethod(proto, 'toUTCString', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'toUTCString');
        return hostDelegate(Date.prototype.toUTCString, date, args);
      });
    defineBuiltinMethod(proto, 'valueOf', 0,
      function (thisArg, args) {
        var date = requireDate(thisArg, 'valueOf');
        return hostDelegate(Date.prototype.valueOf, date, args);
      });
    defineBuiltinMethod(proto, Symbol.toPrimitive, 1,
      function (thisArg, args) {
        var date = requireDate(thisArg, '[Symbol.toPrimitive]');
        var hint = args[0] === 'default' ? 'string' : args[0];
        return hostDelegate(Date.prototype[Symbol.toPrimitive], date, [hint]);
      });
    defineBuiltinMethod(DateCtor, 'now', 0, function () {
      return Date.now();
    });
    defineBuiltinMethod(DateCtor, 'parse', 1, function (thisArg, args) {
      return Date.parse(toStringJS(args[0], null));
    });
    defineBuiltinMethod(DateCtor, 'UTC', 7, function (thisArg, args) {
      var numbers = args.map(function (v) { return toNumber(v, null); });
      return Date.UTC.apply(null, numbers);
    });
    return DateCtor;
  }

  function makeRegExpConstructor() {
    function RegExpCtor(pattern, flags) {
      var regex;
      if (pattern instanceof RegExp && flags === undefined) {
        regex = new RegExp(pattern.source, pattern.flags);
        regex.lastIndex = pattern.lastIndex;
      } else {
        var source = pattern === undefined
          ? '(?:)'
          : (pattern instanceof RegExp
              ? pattern.source
              : toStringJS(pattern, null));
        var flagText = flags === undefined
          ? (pattern instanceof RegExp ? pattern.flags : '')
          : toStringJS(flags, null);
        try {
          regex = new RegExp(source, flagText);
        } catch (err) {
          throw wrapHostError(err, null);
        }
      }
      Object.setPrototypeOf(regex,
        new.target && isObjectLike(new.target.prototype)
          ? new.target.prototype : RegExpCtor.prototype);
      return regex;
    }
    var proto = Object.create(RegExp.prototype);
    RegExpCtor.prototype = proto;
    Object.defineProperty(proto, 'constructor', {
      value: RegExpCtor, writable: true, enumerable: false, configurable: true
    });

    function requireRegExp(thisArg, name) {
      if (!(thisArg instanceof RegExp)) {
        throw typeError('RegExp.prototype.' + name +
          ' called on incompatible receiver', null);
      }
      return thisArg;
    }

    defineBuiltinMethod(proto, 'exec', 1, function (thisArg, args) {
      var regex = requireRegExp(thisArg, 'exec');
      var text = toStringJS(args[0], null);
      return hostDelegate(RegExp.prototype.exec, regex, [text]);
    });
    defineBuiltinMethod(proto, 'test', 1, function (thisArg, args) {
      var regex = requireRegExp(thisArg, 'test');
      var text = toStringJS(args[0], null);
      return hostDelegate(RegExp.prototype.test, regex, [text]);
    });
    defineBuiltinMethod(proto, 'toString', 0, function (thisArg) {
      if (!isObjectLike(thisArg)) {
        throw typeError(
          'RegExp.prototype.toString called on incompatible receiver', null);
      }
      return '/' + toStringJS(thisArg.source, null) + '/' +
        toStringJS(thisArg.flags, null);
    });
    defineBuiltinMethod(proto, Symbol.match, 1, function (thisArg, args) {
      var regex = requireRegExp(thisArg, '[Symbol.match]');
      return hostDelegate(RegExp.prototype[Symbol.match], regex, args);
    });
    defineBuiltinMethod(proto, Symbol.matchAll, 1, function (thisArg, args) {
      var regex = requireRegExp(thisArg, '[Symbol.matchAll]');
      return hostDelegate(RegExp.prototype[Symbol.matchAll], regex, args);
    });
    defineBuiltinMethod(proto, Symbol.replace, 2, function (thisArg, args) {
      var regex = requireRegExp(thisArg, '[Symbol.replace]');
      return hostDelegate(RegExp.prototype[Symbol.replace], regex, args);
    });
    defineBuiltinMethod(proto, Symbol.search, 1, function (thisArg, args) {
      var regex = requireRegExp(thisArg, '[Symbol.search]');
      return hostDelegate(RegExp.prototype[Symbol.search], regex, args);
    });
    defineBuiltinMethod(proto, Symbol.split, 2, function (thisArg, args) {
      var regex = requireRegExp(thisArg, '[Symbol.split]');
      return hostDelegate(RegExp.prototype[Symbol.split], regex, args);
    });

    var flagGetters = ['source', 'flags', 'global', 'ignoreCase',
      'multiline', 'sticky', 'unicode', 'dotAll', 'hasIndices'];
    flagGetters.forEach(function (name) {
      var hostDesc = Object.getOwnPropertyDescriptor(RegExp.prototype, name);
      if (!hostDesc || !hostDesc.get) return;
      Object.defineProperty(proto, name, {
        get: makeBuiltinFunction('get ' + name, 0, function (thisArg) {
          if (thisArg === proto) {
            return name === 'source' ? '(?:)' :
              name === 'flags' ? '' : undefined;
          }
          var regex = requireRegExp(thisArg, name);
          return hostDesc.get.call(regex);
        }),
        enumerable: false, configurable: true
      });
    });
    return RegExpCtor;
  }

  function makeMapConstructor() {
    function MapCtor(iterable) {
      if (!new.target) {
        throw typeError("Map constructor cannot be invoked without 'new'", null);
      }
      var map = new Map();
      Object.setPrototypeOf(map,
        new.target && isObjectLike(new.target.prototype)
          ? new.target.prototype : MapCtor.prototype);
      if (iterable !== null && iterable !== undefined) {
        var entries = iterableToArray(iterable, null, null);
        entries.forEach(function (entry) {
          if (!isObjectLike(entry)) {
            throw typeError('Iterator value is not an entry object', null);
          }
          hostDelegate(Map.prototype.set, map, [entry[0], entry[1]]);
        });
      }
      return map;
    }
    var proto = Object.create(Map.prototype);
    MapCtor.prototype = proto;
    Object.defineProperty(proto, 'constructor', {
      value: MapCtor, writable: true, enumerable: false, configurable: true
    });
    Object.defineProperty(proto, Symbol.toStringTag, {
      value: 'Map', configurable: true
    });

    function requireMap(thisArg, name) {
      if (!(thisArg instanceof Map)) {
        throw typeError('Map.prototype.' + name +
          ' called on incompatible receiver', null);
      }
      return thisArg;
    }

    defineBuiltinMethod(proto, 'get', 1, function (thisArg, args) {
      return hostDelegate(Map.prototype.get,
        requireMap(thisArg, 'get'), [args[0]]);
    });
    defineBuiltinMethod(proto, 'set', 2, function (thisArg, args) {
      hostDelegate(Map.prototype.set,
        requireMap(thisArg, 'set'), [args[0], args[1]]);
      return thisArg;
    });
    defineBuiltinMethod(proto, 'has', 1, function (thisArg, args) {
      return hostDelegate(Map.prototype.has,
        requireMap(thisArg, 'has'), [args[0]]);
    });
    defineBuiltinMethod(proto, 'delete', 1, function (thisArg, args) {
      return hostDelegate(Map.prototype.delete,
        requireMap(thisArg, 'delete'), [args[0]]);
    });
    defineBuiltinMethod(proto, 'clear', 0, function (thisArg) {
      hostDelegate(Map.prototype.clear, requireMap(thisArg, 'clear'), []);
      return undefined;
    });
    defineBuiltinMethod(proto, 'forEach', 1, function (thisArg, args) {
      var map = requireMap(thisArg, 'forEach');
      var callback = requireCallable(args[0], 'Map.prototype.forEach');
      var thisForCallback = args[1];
      hostDelegate(Map.prototype.forEach, map, [
        function (value, key) {
          callValue(callback, thisForCallback, [value, key, map], null);
        }
      ]);
      return undefined;
    });
    defineBuiltinMethod(proto, 'entries', 0, function (thisArg) {
      return hostDelegate(Map.prototype.entries,
        requireMap(thisArg, 'entries'), []);
    });
    defineBuiltinMethod(proto, 'keys', 0, function (thisArg) {
      return hostDelegate(Map.prototype.keys,
        requireMap(thisArg, 'keys'), []);
    });
    defineBuiltinMethod(proto, 'values', 0, function (thisArg) {
      return hostDelegate(Map.prototype.values,
        requireMap(thisArg, 'values'), []);
    });
    var sizeDesc = Object.getOwnPropertyDescriptor(Map.prototype, 'size');
    Object.defineProperty(proto, 'size', {
      get: makeBuiltinFunction('get size', 0, function (thisArg) {
        return sizeDesc.get.call(requireMap(thisArg, 'size'));
      }),
      enumerable: false, configurable: true
    });
    proto[Symbol.iterator] = proto.entries;
    defineBuiltinMethod(MapCtor, 'groupBy', 2, function (thisArg, args) {
      var items = iterableToArray(args[0], null, null);
      var callback = requireCallable(args[1], 'Map.groupBy');
      var map = new MapCtor();
      items.forEach(function (item, index) {
        var key = callValue(callback, undefined, [item, index], null);
        var bucket = callValue(proto.get, map, [key], null);
        if (!bucket) {
          bucket = [];
          callValue(proto.set, map, [key, bucket], null);
        }
        bucket.push(item);
      });
      return map;
    });
    return MapCtor;
  }

  function makeSetConstructor() {
    function SetCtor(iterable) {
      if (!new.target) {
        throw typeError("Set constructor cannot be invoked without 'new'", null);
      }
      var set = new Set();
      Object.setPrototypeOf(set,
        new.target && isObjectLike(new.target.prototype)
          ? new.target.prototype : SetCtor.prototype);
      if (iterable !== null && iterable !== undefined) {
        iterableToArray(iterable, null, null).forEach(function (value) {
          hostDelegate(Set.prototype.add, set, [value]);
        });
      }
      return set;
    }
    var proto = Object.create(Set.prototype);
    SetCtor.prototype = proto;
    Object.defineProperty(proto, 'constructor', {
      value: SetCtor, writable: true, enumerable: false, configurable: true
    });
    Object.defineProperty(proto, Symbol.toStringTag, {
      value: 'Set', configurable: true
    });

    function requireSet(thisArg, name) {
      if (!(thisArg instanceof Set)) {
        throw typeError('Set.prototype.' + name +
          ' called on incompatible receiver', null);
      }
      return thisArg;
    }

    defineBuiltinMethod(proto, 'add', 1, function (thisArg, args) {
      hostDelegate(Set.prototype.add, requireSet(thisArg, 'add'), [args[0]]);
      return thisArg;
    });
    defineBuiltinMethod(proto, 'has', 1, function (thisArg, args) {
      return hostDelegate(Set.prototype.has,
        requireSet(thisArg, 'has'), [args[0]]);
    });
    defineBuiltinMethod(proto, 'delete', 1, function (thisArg, args) {
      return hostDelegate(Set.prototype.delete,
        requireSet(thisArg, 'delete'), [args[0]]);
    });
    defineBuiltinMethod(proto, 'clear', 0, function (thisArg) {
      hostDelegate(Set.prototype.clear, requireSet(thisArg, 'clear'), []);
      return undefined;
    });
    defineBuiltinMethod(proto, 'forEach', 1, function (thisArg, args) {
      var set = requireSet(thisArg, 'forEach');
      var callback = requireCallable(args[0], 'Set.prototype.forEach');
      var thisForCallback = args[1];
      hostDelegate(Set.prototype.forEach, set, [
        function (value) {
          callValue(callback, thisForCallback, [value, value, set], null);
        }
      ]);
      return undefined;
    });
    defineBuiltinMethod(proto, 'entries', 0, function (thisArg) {
      return hostDelegate(Set.prototype.entries,
        requireSet(thisArg, 'entries'), []);
    });
    defineBuiltinMethod(proto, 'keys', 0, function (thisArg) {
      return hostDelegate(Set.prototype.keys,
        requireSet(thisArg, 'keys'), []);
    });
    defineBuiltinMethod(proto, 'values', 0, function (thisArg) {
      return hostDelegate(Set.prototype.values,
        requireSet(thisArg, 'values'), []);
    });
    var sizeDesc = Object.getOwnPropertyDescriptor(Set.prototype, 'size');
    Object.defineProperty(proto, 'size', {
      get: makeBuiltinFunction('get size', 0, function (thisArg) {
        return sizeDesc.get.call(requireSet(thisArg, 'size'));
      }),
      enumerable: false, configurable: true
    });
    proto[Symbol.iterator] = proto.values;

    // ES2025 集合運算近似（host 有就委派，否則手作）。
    var setOps = ['union', 'intersection', 'difference',
      'symmetricDifference', 'isSubsetOf', 'isSupersetOf',
      'isDisjointFrom'];
    setOps.forEach(function (name) {
      defineBuiltinMethod(proto, name, 1, function (thisArg, args) {
        var set = requireSet(thisArg, name);
        if (typeof Set.prototype[name] === 'function') {
          var hostResult = hostDelegate(Set.prototype[name], set, args);
          if (hostResult instanceof Set) {
            Object.setPrototypeOf(hostResult, SetCtor.prototype);
          }
          return hostResult;
        }
        var other = new Set(iterableToArray(args[0], null, null));
        var result = new SetCtor();
        if (name === 'union') {
          set.forEach(function (v) { result.add(v); });
          other.forEach(function (v) { result.add(v); });
          return result;
        }
        if (name === 'intersection') {
          set.forEach(function (v) { if (other.has(v)) result.add(v); });
          return result;
        }
        if (name === 'difference') {
          set.forEach(function (v) { if (!other.has(v)) result.add(v); });
          return result;
        }
        if (name === 'symmetricDifference') {
          set.forEach(function (v) { if (!other.has(v)) result.add(v); });
          other.forEach(function (v) { if (!set.has(v)) result.add(v); });
          return result;
        }
        if (name === 'isSubsetOf') {
          var subset = true;
          set.forEach(function (v) { if (!other.has(v)) subset = false; });
          return subset;
        }
        if (name === 'isSupersetOf') {
          var superset = true;
          other.forEach(function (v) { if (!set.has(v)) superset = false; });
          return superset;
        }
        var disjoint = true;
        set.forEach(function (v) { if (other.has(v)) disjoint = false; });
        return disjoint;
      });
    });
    return SetCtor;
  }

  function makeWeakMapConstructor() {
    function WeakMapCtor(iterable) {
      if (!new.target) {
        throw typeError(
          "WeakMap constructor cannot be invoked without 'new'", null);
      }
      var weakMap = new WeakMap();
      Object.setPrototypeOf(weakMap,
        new.target && isObjectLike(new.target.prototype)
          ? new.target.prototype : WeakMapCtor.prototype);
      if (iterable !== null && iterable !== undefined) {
        iterableToArray(iterable, null, null).forEach(function (entry) {
          if (!isObjectLike(entry)) {
            throw typeError('Iterator value is not an entry object', null);
          }
          hostDelegate(WeakMap.prototype.set, weakMap, [entry[0], entry[1]]);
        });
      }
      return weakMap;
    }
    var proto = Object.create(WeakMap.prototype);
    WeakMapCtor.prototype = proto;
    Object.defineProperty(proto, 'constructor', {
      value: WeakMapCtor, writable: true, enumerable: false, configurable: true
    });
    Object.defineProperty(proto, Symbol.toStringTag, {
      value: 'WeakMap', configurable: true
    });
    function requireWeakMap(thisArg, name) {
      if (!(thisArg instanceof WeakMap)) {
        throw typeError('WeakMap.prototype.' + name +
          ' called on incompatible receiver', null);
      }
      return thisArg;
    }
    defineBuiltinMethod(proto, 'get', 1, function (thisArg, args) {
      return hostDelegate(WeakMap.prototype.get,
        requireWeakMap(thisArg, 'get'), [args[0]]);
    });
    defineBuiltinMethod(proto, 'set', 2, function (thisArg, args) {
      if (!isObjectLike(args[0]) && typeof args[0] !== 'symbol') {
        throw typeError('Invalid value used as weak map key', null);
      }
      hostDelegate(WeakMap.prototype.set,
        requireWeakMap(thisArg, 'set'), [args[0], args[1]]);
      return thisArg;
    });
    defineBuiltinMethod(proto, 'has', 1, function (thisArg, args) {
      return hostDelegate(WeakMap.prototype.has,
        requireWeakMap(thisArg, 'has'), [args[0]]);
    });
    defineBuiltinMethod(proto, 'delete', 1, function (thisArg, args) {
      return hostDelegate(WeakMap.prototype.delete,
        requireWeakMap(thisArg, 'delete'), [args[0]]);
    });
    return WeakMapCtor;
  }

  function makeWeakSetConstructor() {
    function WeakSetCtor(iterable) {
      if (!new.target) {
        throw typeError(
          "WeakSet constructor cannot be invoked without 'new'", null);
      }
      var weakSet = new WeakSet();
      Object.setPrototypeOf(weakSet,
        new.target && isObjectLike(new.target.prototype)
          ? new.target.prototype : WeakSetCtor.prototype);
      if (iterable !== null && iterable !== undefined) {
        iterableToArray(iterable, null, null).forEach(function (value) {
          hostDelegate(WeakSet.prototype.add, weakSet, [value]);
        });
      }
      return weakSet;
    }
    var proto = Object.create(WeakSet.prototype);
    WeakSetCtor.prototype = proto;
    Object.defineProperty(proto, 'constructor', {
      value: WeakSetCtor, writable: true, enumerable: false, configurable: true
    });
    Object.defineProperty(proto, Symbol.toStringTag, {
      value: 'WeakSet', configurable: true
    });
    function requireWeakSet(thisArg, name) {
      if (!(thisArg instanceof WeakSet)) {
        throw typeError('WeakSet.prototype.' + name +
          ' called on incompatible receiver', null);
      }
      return thisArg;
    }
    defineBuiltinMethod(proto, 'add', 1, function (thisArg, args) {
      if (!isObjectLike(args[0]) && typeof args[0] !== 'symbol') {
        throw typeError('Invalid value used in weak set', null);
      }
      hostDelegate(WeakSet.prototype.add,
        requireWeakSet(thisArg, 'add'), [args[0]]);
      return thisArg;
    });
    defineBuiltinMethod(proto, 'has', 1, function (thisArg, args) {
      return hostDelegate(WeakSet.prototype.has,
        requireWeakSet(thisArg, 'has'), [args[0]]);
    });
    defineBuiltinMethod(proto, 'delete', 1, function (thisArg, args) {
      return hostDelegate(WeakSet.prototype.delete,
        requireWeakSet(thisArg, 'delete'), [args[0]]);
    });
    return WeakSetCtor;
  }

  function makeErrorConstructor(name, parentProto) {
    var HostError = globalThis[name] || Error;
    function ErrorCtor(message, options) {
      var errProto = new.target && isObjectLike(new.target.prototype)
        ? new.target.prototype : ErrorCtor.prototype;
      var err = Object.create(errProto);
      err.message = message === undefined ? '' : toStringJS(message, null);
      err.name = name;
      if (options && isObjectLike(options) && 'cause' in options) {
        Object.defineProperty(err, 'cause', {
          value: options.cause, writable: true,
          enumerable: false, configurable: true
        });
      }
      err.stack = formatStack(err);
      return err;
    }
    try {
      Object.defineProperty(ErrorCtor, 'name', {
        value: name, configurable: true
      });
    } catch (ignore) { /* 忽略 */ }
    var proto = Object.create(parentProto || HostError.prototype);
    ErrorCtor.prototype = proto;
    Object.defineProperty(proto, 'constructor', {
      value: ErrorCtor, writable: true, enumerable: false, configurable: true
    });
    Object.defineProperty(proto, 'name', {
      value: name, writable: true, enumerable: false, configurable: true
    });
    Object.defineProperty(proto, 'message', {
      value: '', writable: true, enumerable: false, configurable: true
    });
    defineBuiltinMethod(proto, 'toString', 0, function (thisArg) {
      if (!isObjectLike(thisArg)) {
        throw typeError(
          'Error.prototype.toString called on incompatible receiver', null);
      }
      var errName = thisArg.name === undefined
        ? 'Error' : toStringJS(thisArg.name, null);
      var errMessage = thisArg.message === undefined
        ? '' : toStringJS(thisArg.message, null);
      if (errName === '') return errMessage;
      if (errMessage === '') return errName;
      return errName + ': ' + errMessage;
    });
    if (typeof Error.captureStackTrace === 'function') {
      defineBuiltinMethod(ErrorCtor, 'captureStackTrace', 1,
        function (thisArg, args) {
          if (isObjectLike(args[0]) && !args[0].stack) {
            args[0].stack = formatStack({
              name: args[0].name || 'Error',
              message: args[0].message || ''
            });
          }
          return undefined;
        });
    }
    return ErrorCtor;
  }

  /* ================================================================
   * 十八、JSON（自製 parser + stringifier）
   * ================================================================ */

  function buildJSONObject() {
    var json = {};
    Object.defineProperty(json, Symbol.toStringTag, {
      value: 'JSON', configurable: true
    });

    defineBuiltinMethod(json, 'parse', 2, function (thisArg, args) {
      var text = toStringJS(args[0], null);
      var reviver = args[1];
      if (reviver !== undefined) requireCallable(reviver, 'JSON.parse');
      var parser = new JSONParser(text);
      var value = parser.parseValue();
      parser.skipWhitespace();
      if (!parser.atEnd()) {
        throw syntaxErrorAt(
          'Unexpected token in JSON at position ' + parser.pos, 1, parser.pos + 1);
      }
      if (typeof reviver === 'function') {
        return jsonRevive({ '': value }, '', reviver);
      }
      return value;
    });

    defineBuiltinMethod(json, 'stringify', 3, function (thisArg, args) {
      var replacer = args[1];
      var space = args[2];
      var replacerFn = null;
      var propertyList = null;
      if (typeof replacer === 'function') {
        replacerFn = replacer;
      } else if (Array.isArray(replacer)) {
        propertyList = [];
        replacer.forEach(function (item) {
          if (typeof item === 'string' || typeof item === 'number' ||
              item instanceof String || item instanceof Number) {
            var key = toStringJS(item, null);
            if (propertyList.indexOf(key) === -1) propertyList.push(key);
          }
        });
      }
      var gap = '';
      if (typeof space === 'number' || space instanceof Number) {
        var count = Math.min(10, Math.max(0,
          toIntegerOrInfinity(Number(space), null)));
        gap = ' '.repeat(count);
      } else if (typeof space === 'string' || space instanceof String) {
        gap = String(space).slice(0, 10);
      }
      var state = {
        replacerFn: replacerFn, propertyList: propertyList,
        gap: gap, stack: []
      };
      return jsonStringifyValue('', { '': args[0] }, state, '');
    });

    defineBuiltinMethod(json, 'isRawJSON', 1, function (thisArg, args) {
      return !!(args[0] && args[0]._kosRawJSON === true);
    });
    defineBuiltinMethod(json, 'rawJSON', 1, function (thisArg, args) {
      var text = toStringJS(args[0], null);
      var parser = new JSONParser(text);
      parser.parseValue();
      parser.skipWhitespace();
      if (!parser.atEnd()) {
        throw syntaxErrorAt('Invalid raw JSON', 1, parser.pos + 1);
      }
      var raw = Object.create(null);
      raw.rawJSON = text;
      raw._kosRawJSON = true;
      return Object.freeze(raw);
    });

    return json;
  }

  function JSONParser(text) {
    this.text = text;
    this.pos = 0;
  }
  JSONParser.prototype.atEnd = function () {
    return this.pos >= this.text.length;
  };
  JSONParser.prototype.skipWhitespace = function () {
    while (this.pos < this.text.length) {
      var ch = this.text[this.pos];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        this.pos += 1;
      } else break;
    }
  };
  JSONParser.prototype.fail = function (message) {
    throw syntaxErrorAt(message + ' in JSON at position ' + this.pos,
      1, this.pos + 1);
  };
  JSONParser.prototype.parseValue = function () {
    this.skipWhitespace();
    var ch = this.text[this.pos];
    if (ch === '{') return this.parseObject();
    if (ch === '[') return this.parseArray();
    if (ch === '"') return this.parseString();
    if (ch === 't') return this.parseKeyword('true', true);
    if (ch === 'f') return this.parseKeyword('false', false);
    if (ch === 'n') return this.parseKeyword('null', null);
    if (ch === '-' || isDigit(ch || '')) return this.parseNumber();
    this.fail('Unexpected token ' + JSON.stringify(ch || '<end>'));
    return undefined;
  };
  JSONParser.prototype.parseKeyword = function (word, value) {
    if (this.text.substr(this.pos, word.length) !== word) {
      this.fail('Unexpected token');
    }
    this.pos += word.length;
    return value;
  };
  JSONParser.prototype.parseObject = function () {
    var obj = {};
    this.pos += 1;
    this.skipWhitespace();
    if (this.text[this.pos] === '}') { this.pos += 1; return obj; }
    for (;;) {
      this.skipWhitespace();
      if (this.text[this.pos] !== '"') {
        this.fail('Expected string key');
      }
      var key = this.parseString();
      this.skipWhitespace();
      if (this.text[this.pos] !== ':') this.fail("Expected ':'");
      this.pos += 1;
      var value = this.parseValue();
      // __proto__ 要建成 own property，不能改原型。
      Object.defineProperty(obj, key, {
        value: value, writable: true, enumerable: true, configurable: true
      });
      this.skipWhitespace();
      if (this.text[this.pos] === ',') { this.pos += 1; continue; }
      if (this.text[this.pos] === '}') { this.pos += 1; break; }
      this.fail("Expected ',' or '}'");
    }
    return obj;
  };
  JSONParser.prototype.parseArray = function () {
    var arr = [];
    this.pos += 1;
    this.skipWhitespace();
    if (this.text[this.pos] === ']') { this.pos += 1; return arr; }
    for (;;) {
      arr.push(this.parseValue());
      this.skipWhitespace();
      if (this.text[this.pos] === ',') { this.pos += 1; continue; }
      if (this.text[this.pos] === ']') { this.pos += 1; break; }
      this.fail("Expected ',' or ']'");
    }
    return arr;
  };
  JSONParser.prototype.parseString = function () {
    var result = '';
    this.pos += 1;
    for (;;) {
      if (this.atEnd()) this.fail('Unterminated string');
      var ch = this.text[this.pos++];
      if (ch === '"') break;
      if (ch === '\\') {
        var esc = this.text[this.pos++];
        switch (esc) {
          case '"': result += '"'; break;
          case '\\': result += '\\'; break;
          case '/': result += '/'; break;
          case 'b': result += '\b'; break;
          case 'f': result += '\f'; break;
          case 'n': result += '\n'; break;
          case 'r': result += '\r'; break;
          case 't': result += '\t'; break;
          case 'u': {
            var hex = this.text.substr(this.pos, 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              this.fail('Invalid unicode escape');
            }
            this.pos += 4;
            result += String.fromCharCode(parseInt(hex, 16));
            break;
          }
          default:
            this.fail('Invalid escape character');
        }
        continue;
      }
      if (ch.charCodeAt(0) < 0x20) {
        this.fail('Bad control character in string literal');
      }
      result += ch;
    }
    return result;
  };
  JSONParser.prototype.parseNumber = function () {
    var start = this.pos;
    if (this.text[this.pos] === '-') this.pos += 1;
    if (this.text[this.pos] === '0') {
      this.pos += 1;
    } else if (isDigit(this.text[this.pos] || '')) {
      while (isDigit(this.text[this.pos] || '')) this.pos += 1;
    } else {
      this.fail('Invalid number');
    }
    if (this.text[this.pos] === '.') {
      this.pos += 1;
      if (!isDigit(this.text[this.pos] || '')) this.fail('Invalid number');
      while (isDigit(this.text[this.pos] || '')) this.pos += 1;
    }
    if (this.text[this.pos] === 'e' || this.text[this.pos] === 'E') {
      this.pos += 1;
      if (this.text[this.pos] === '+' || this.text[this.pos] === '-') {
        this.pos += 1;
      }
      if (!isDigit(this.text[this.pos] || '')) this.fail('Invalid number');
      while (isDigit(this.text[this.pos] || '')) this.pos += 1;
    }
    return Number(this.text.slice(start, this.pos));
  };

  function jsonRevive(holder, key, reviver) {
    var value = holder[key];
    if (isObjectLike(value)) {
      if (Array.isArray(value)) {
        for (var i = 0; i < value.length; i++) {
          var revived = jsonRevive(value, String(i), reviver);
          if (revived === undefined) delete value[i];
          else value[i] = revived;
        }
      } else {
        Object.keys(value).forEach(function (prop) {
          var revivedProp = jsonRevive(value, prop, reviver);
          if (revivedProp === undefined) delete value[prop];
          else value[prop] = revivedProp;
        });
      }
    }
    return callValue(reviver, holder, [key, value], null);
  }

  function jsonQuoteString(str) {
    var result = '"';
    for (var i = 0; i < str.length; i++) {
      var ch = str[i];
      var code = str.charCodeAt(i);
      switch (ch) {
        case '"': result += '\\"'; break;
        case '\\': result += '\\\\'; break;
        case '\b': result += '\\b'; break;
        case '\f': result += '\\f'; break;
        case '\n': result += '\\n'; break;
        case '\r': result += '\\r'; break;
        case '\t': result += '\\t'; break;
        default:
          if (code < 0x20 || (code >= 0xd800 && code <= 0xdfff &&
              !isPairedSurrogate(str, i))) {
            result += '\\u' + ('0000' + code.toString(16)).slice(-4);
          } else {
            result += ch;
          }
      }
    }
    return result + '"';
  }

  function isPairedSurrogate(str, index) {
    var code = str.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      var next = str.charCodeAt(index + 1);
      return next >= 0xdc00 && next <= 0xdfff;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      var prev = str.charCodeAt(index - 1);
      return prev >= 0xd800 && prev <= 0xdbff;
    }
    return false;
  }

  function jsonStringifyValue(key, holder, state, indent) {
    var value = holder[key];
    if (isObjectLike(value) && typeof value.toJSON === 'function') {
      value = callValue(value.toJSON, value, [key], null);
    }
    if (state.replacerFn) {
      value = callValue(state.replacerFn, holder, [key, value], null);
    }
    if (value && value._kosRawJSON === true) return value.rawJSON;
    if (value instanceof Number) value = Number(value);
    else if (value instanceof String) value = String(value);
    else if (value instanceof Boolean) value = Boolean(value);
    else if (isObjectLike(value) && typeof value.valueOf === 'function' &&
             typeof value.valueOf() === 'bigint') {
      value = value.valueOf();
    }

    if (value === null) return 'null';
    if (value === true) return 'true';
    if (value === false) return 'false';
    if (typeof value === 'string') return jsonQuoteString(value);
    if (typeof value === 'number') {
      return Number.isFinite(value) ? numberToString(value) : 'null';
    }
    if (typeof value === 'bigint') {
      throw typeError('Do not know how to serialize a BigInt', null);
    }
    if (typeof value === 'function' || typeof value === 'symbol' ||
        value === undefined) {
      return undefined;
    }
    if (!isObjectLike(value)) return undefined;

    if (state.stack.indexOf(value) !== -1) {
      throw typeError('Converting circular structure to JSON', null);
    }
    state.stack.push(value);
    var nextIndent = indent + state.gap;
    var result;
    if (Array.isArray(value)) {
      var parts = [];
      for (var i = 0; i < value.length; i++) {
        var item = jsonStringifyValue(String(i), value, state, nextIndent);
        parts.push(item === undefined ? 'null' : item);
      }
      if (parts.length === 0) {
        result = '[]';
      } else if (state.gap) {
        result = '[\n' + nextIndent + parts.join(',\n' + nextIndent) +
          '\n' + indent + ']';
      } else {
        result = '[' + parts.join(',') + ']';
      }
    } else {
      var keys = state.propertyList || Object.keys(value);
      var members = [];
      keys.forEach(function (prop) {
        var memberValue = jsonStringifyValue(prop, value, state, nextIndent);
        if (memberValue !== undefined) {
          members.push(jsonQuoteString(prop) +
            (state.gap ? ': ' : ':') + memberValue);
        }
      });
      if (members.length === 0) {
        result = '{}';
      } else if (state.gap) {
        result = '{\n' + nextIndent + members.join(',\n' + nextIndent) +
          '\n' + indent + '}';
      } else {
        result = '{' + members.join(',') + '}';
      }
    }
    state.stack.pop();
    return result;
  }

  /* ================================================================
   * 十九、全域函式：parseInt/parseFloat/編碼/base64/structuredClone
   * ================================================================ */

  function parseIntImpl(value, radixValue) {
    var text = toStringJS(value, null).trimStart();
    var sign = 1;
    if (text[0] === '-') { sign = -1; text = text.slice(1); }
    else if (text[0] === '+') { text = text.slice(1); }
    var radix = radixValue === undefined
      ? 0 : toIntegerOrInfinity(radixValue, null);
    if (radix !== 0 && (radix < 2 || radix > 36)) return NaN;
    if (radix === 0 || radix === 16) {
      if (text.length >= 2 && text[0] === '0' &&
          (text[1] === 'x' || text[1] === 'X')) {
        text = text.slice(2);
        radix = 16;
      } else if (radix === 0) {
        radix = 10;
      }
    }
    var digits = '0123456789abcdefghijklmnopqrstuvwxyz';
    var result = 0;
    var any = false;
    for (var i = 0; i < text.length; i++) {
      var digitValue = digits.indexOf(text[i].toLowerCase());
      if (digitValue === -1 || digitValue >= radix) break;
      result = result * radix + digitValue;
      any = true;
    }
    if (!any) return NaN;
    return sign * result;
  }

  function parseFloatImpl(value) {
    var text = toStringJS(value, null).trimStart();
    var match = /^[+-]?(Infinity|(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?)/.exec(text);
    if (!match) return NaN;
    return Number(match[0]);
  }

  function utf8Encode(text) {
    var bytes = [];
    for (var i = 0; i < text.length; i++) {
      var code = text.codePointAt(i);
      if (code > 0xffff) i += 1;
      if (code >= 0xd800 && code <= 0xdfff) {
        throw makeError('URIError', 'URI malformed', null);
      }
      if (code < 0x80) {
        bytes.push(code);
      } else if (code < 0x800) {
        bytes.push(0xc0 | (code >> 6));
        bytes.push(0x80 | (code & 0x3f));
      } else if (code < 0x10000) {
        bytes.push(0xe0 | (code >> 12));
        bytes.push(0x80 | ((code >> 6) & 0x3f));
        bytes.push(0x80 | (code & 0x3f));
      } else {
        bytes.push(0xf0 | (code >> 18));
        bytes.push(0x80 | ((code >> 12) & 0x3f));
        bytes.push(0x80 | ((code >> 6) & 0x3f));
        bytes.push(0x80 | (code & 0x3f));
      }
    }
    return bytes;
  }

  function utf8Decode(bytes) {
    var result = '';
    var i = 0;
    while (i < bytes.length) {
      var first = bytes[i];
      var code;
      var length;
      if (first < 0x80) { code = first; length = 1; }
      else if ((first & 0xe0) === 0xc0) { code = first & 0x1f; length = 2; }
      else if ((first & 0xf0) === 0xe0) { code = first & 0x0f; length = 3; }
      else if ((first & 0xf8) === 0xf0) { code = first & 0x07; length = 4; }
      else throw makeError('URIError', 'URI malformed', null);
      if (i + length > bytes.length) {
        throw makeError('URIError', 'URI malformed', null);
      }
      for (var j = 1; j < length; j++) {
        var cont = bytes[i + j];
        if ((cont & 0xc0) !== 0x80) {
          throw makeError('URIError', 'URI malformed', null);
        }
        code = (code << 6) | (cont & 0x3f);
      }
      result += String.fromCodePoint(code);
      i += length;
    }
    return result;
  }

  function encodeURIImpl(value, component) {
    var text = toStringJS(value, null);
    var unreserved = component
      ? "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()"
      : "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'();/?:@&=+$,#";
    var bytes = utf8Encode(text);
    var result = '';
    var byteIndex = 0;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      var code = text.codePointAt(i);
      var charBytes = utf8Encode(String.fromCodePoint(code));
      if (code < 128 && unreserved.indexOf(ch) !== -1) {
        result += ch;
      } else {
        charBytes.forEach(function (byte) {
          result += '%' + ('0' + byte.toString(16).toUpperCase()).slice(-2);
        });
      }
      byteIndex += charBytes.length;
      if (code > 0xffff) i += 1;
    }
    void bytes;
    void byteIndex;
    return result;
  }

  function decodeURIImpl(value, component) {
    var text = toStringJS(value, null);
    var reserved = component ? '' : ';/?:@&=+$,#';
    var result = '';
    var i = 0;
    while (i < text.length) {
      var ch = text[i];
      if (ch !== '%') {
        result += ch;
        i += 1;
        continue;
      }
      var bytes = [];
      while (text[i] === '%') {
        var hex = text.substr(i + 1, 2);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
          throw makeError('URIError', 'URI malformed', null);
        }
        var byte = parseInt(hex, 16);
        if (byte < 0x80 && reserved.indexOf(String.fromCharCode(byte)) !== -1) {
          break;
        }
        bytes.push(byte);
        i += 3;
        if (byte < 0x80) break;
      }
      if (bytes.length === 0) {
        // 保留字元的 %XX 原樣保留（decodeURI 語意）。
        result += text.substr(i, 3);
        i += 3;
        continue;
      }
      result += utf8Decode(bytes);
    }
    return result;
  }

  var BASE64_ALPHABET =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  function btoaImpl(value) {
    var text = toStringJS(value, null);
    var result = '';
    for (var i = 0; i < text.length; i += 3) {
      var a = text.charCodeAt(i);
      var b = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      var c = i + 2 < text.length ? text.charCodeAt(i + 2) : 0;
      if (a > 255 || b > 255 || c > 255) {
        throw makeError('InvalidCharacterError',
          'The string to be encoded contains characters outside of the Latin1 range.',
          null);
      }
      var triple = (a << 16) | (b << 8) | c;
      result += BASE64_ALPHABET[(triple >> 18) & 63];
      result += BASE64_ALPHABET[(triple >> 12) & 63];
      result += i + 1 < text.length
        ? BASE64_ALPHABET[(triple >> 6) & 63] : '=';
      result += i + 2 < text.length
        ? BASE64_ALPHABET[triple & 63] : '=';
    }
    return result;
  }

  function atobImpl(value) {
    var text = toStringJS(value, null).replace(/[\t\n\f\r ]/g, '');
    if (text.length % 4 === 1) {
      throw makeError('InvalidCharacterError',
        'The string to be decoded is not correctly encoded.', null);
    }
    var padding = 0;
    if (text.endsWith('==')) padding = 2;
    else if (text.endsWith('=')) padding = 1;
    var core = padding ? text.slice(0, -padding) : text;
    var result = '';
    var buffer = 0;
    var bits = 0;
    for (var i = 0; i < core.length; i++) {
      var digit = BASE64_ALPHABET.indexOf(core[i]);
      if (digit === -1) {
        throw makeError('InvalidCharacterError',
          'The string to be decoded contains invalid characters.', null);
      }
      buffer = (buffer << 6) | digit;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        result += String.fromCharCode((buffer >> bits) & 0xff);
      }
    }
    return result;
  }

  function structuredCloneImpl(value, seen) {
    seen = seen || new Map();
    if (!isObjectLike(value)) {
      if (typeof value === 'symbol') {
        throw makeError('DataCloneError',
          'Symbol could not be cloned.', null);
      }
      return value;
    }
    if (typeof value === 'function') {
      throw makeError('DataCloneError',
        'Function could not be cloned.', null);
    }
    if (seen.has(value)) return seen.get(value);
    if (value instanceof Date) return new Date(value.getTime());
    if (value instanceof RegExp) {
      var regex = new RegExp(value.source, value.flags);
      regex.lastIndex = value.lastIndex;
      return regex;
    }
    if (value instanceof Map) {
      var map = new Map();
      seen.set(value, map);
      value.forEach(function (v, k) {
        map.set(structuredCloneImpl(k, seen), structuredCloneImpl(v, seen));
      });
      return map;
    }
    if (value instanceof Set) {
      var set = new Set();
      seen.set(value, set);
      value.forEach(function (v) {
        set.add(structuredCloneImpl(v, seen));
      });
      return set;
    }
    if (ArrayBuffer.isView(value)) {
      if (value instanceof DataView) {
        return new DataView(structuredCloneImpl(value.buffer, seen),
          value.byteOffset, value.byteLength);
      }
      return new value.constructor(value);
    }
    if (value instanceof ArrayBuffer) return value.slice(0);
    if (value instanceof Error) {
      var err = new Error(value.message);
      err.name = value.name;
      err.stack = value.stack;
      return err;
    }
    var clone = Array.isArray(value) ? [] : {};
    seen.set(value, clone);
    Object.keys(value).forEach(function (key) {
      clone[key] = structuredCloneImpl(value[key], seen);
    });
    return clone;
  }

  /* ================================================================
   * 二十、Reflect / Proxy / Intl / console / timer
   * ================================================================ */

  function buildReflectObject() {
    var reflect = {};
    Object.defineProperty(reflect, Symbol.toStringTag, {
      value: 'Reflect', configurable: true
    });

    defineBuiltinMethod(reflect, 'apply', 3, function (thisArg, args) {
      requireCallable(args[0], 'Reflect.apply');
      var argList = arrayLikeToArray(args[2], null, null);
      return callValue(args[0], args[1], argList, null);
    });
    defineBuiltinMethod(reflect, 'construct', 2, function (thisArg, args) {
      requireCallable(args[0], 'Reflect.construct');
      var argList = arrayLikeToArray(args[1], null, null);
      var newTarget = args[2] === undefined ? args[0] : args[2];
      return constructValue(args[0], argList, null, newTarget);
    });
    defineBuiltinMethod(reflect, 'defineProperty', 3,
      function (thisArg, args) {
        if (!isObjectLike(args[0])) {
          throw typeError('Reflect.defineProperty called on non-object', null);
        }
        var key = toPropertyKey(args[1], null);
        var desc = toPropertyDescriptor(args[2], null);
        try {
          Object.defineProperty(args[0], key, desc);
          return true;
        } catch (err) {
          return false;
        }
      });
    defineBuiltinMethod(reflect, 'deleteProperty', 2,
      function (thisArg, args) {
        if (!isObjectLike(args[0])) {
          throw typeError('Reflect.deleteProperty called on non-object', null);
        }
        var key = toPropertyKey(args[1], null);
        try {
          return delete args[0][key];
        } catch (err) {
          return false;
        }
      });
    defineBuiltinMethod(reflect, 'get', 2, function (thisArg, args) {
      if (!isObjectLike(args[0])) {
        throw typeError('Reflect.get called on non-object', null);
      }
      var key = toPropertyKey(args[1], null);
      var receiver = args[2] === undefined ? args[0] : args[2];
      var desc = findDescriptor(args[0], key);
      if (desc && desc.get) return callValue(desc.get, receiver, [], null);
      return args[0][key];
    });
    defineBuiltinMethod(reflect, 'set', 3, function (thisArg, args) {
      if (!isObjectLike(args[0])) {
        throw typeError('Reflect.set called on non-object', null);
      }
      var key = toPropertyKey(args[1], null);
      var receiver = args[3] === undefined ? args[0] : args[3];
      var desc = findDescriptor(args[0], key);
      if (desc && desc.set) {
        callValue(desc.set, receiver, [args[2]], null);
        return true;
      }
      if (desc && 'value' in desc && !desc.writable) return false;
      try {
        receiver[key] = args[2];
        return true;
      } catch (err) {
        return false;
      }
    });
    defineBuiltinMethod(reflect, 'getOwnPropertyDescriptor', 2,
      function (thisArg, args) {
        if (!isObjectLike(args[0])) {
          throw typeError(
            'Reflect.getOwnPropertyDescriptor called on non-object', null);
        }
        return Object.getOwnPropertyDescriptor(
          args[0], toPropertyKey(args[1], null));
      });
    defineBuiltinMethod(reflect, 'getPrototypeOf', 1,
      function (thisArg, args) {
        if (!isObjectLike(args[0])) {
          throw typeError('Reflect.getPrototypeOf called on non-object', null);
        }
        return Object.getPrototypeOf(args[0]);
      });
    defineBuiltinMethod(reflect, 'setPrototypeOf', 2,
      function (thisArg, args) {
        if (!isObjectLike(args[0])) {
          throw typeError('Reflect.setPrototypeOf called on non-object', null);
        }
        if (args[1] !== null && !isObjectLike(args[1])) {
          throw typeError(
            'Object prototype may only be an Object or null', null);
        }
        try {
          Object.setPrototypeOf(args[0], args[1]);
          return true;
        } catch (err) {
          return false;
        }
      });
    defineBuiltinMethod(reflect, 'has', 2, function (thisArg, args) {
      if (!isObjectLike(args[0])) {
        throw typeError('Reflect.has called on non-object', null);
      }
      return toPropertyKey(args[1], null) in args[0];
    });
    defineBuiltinMethod(reflect, 'isExtensible', 1, function (thisArg, args) {
      if (!isObjectLike(args[0])) {
        throw typeError('Reflect.isExtensible called on non-object', null);
      }
      return Object.isExtensible(args[0]);
    });
    defineBuiltinMethod(reflect, 'preventExtensions', 1,
      function (thisArg, args) {
        if (!isObjectLike(args[0])) {
          throw typeError(
            'Reflect.preventExtensions called on non-object', null);
        }
        try {
          Object.preventExtensions(args[0]);
          return true;
        } catch (err) {
          return false;
        }
      });
    defineBuiltinMethod(reflect, 'ownKeys', 1, function (thisArg, args) {
      if (!isObjectLike(args[0])) {
        throw typeError('Reflect.ownKeys called on non-object', null);
      }
      return Reflect.ownKeys(args[0]);
    });
    return reflect;
  }

  function buildProxyConstructor() {
    // Proxy 直接使用 host 實作：trap 是 host 可呼叫的直譯器函式，
    // 語意完整。revocable 一併提供。
    function ProxyCtor(target, handler) {
      if (!new.target) {
        throw typeError("Proxy constructor cannot be invoked without 'new'", null);
      }
      if (!isObjectLike(target)) {
        throw typeError('Cannot create proxy with a non-object as target', null);
      }
      if (!isObjectLike(handler)) {
        throw typeError('Cannot create proxy with a non-object as handler', null);
      }
      return new Proxy(target, handler);
    }
    defineBuiltinMethod(ProxyCtor, 'revocable', 2, function (thisArg, args) {
      if (!isObjectLike(args[0]) || !isObjectLike(args[1])) {
        throw typeError('Cannot create proxy with a non-object', null);
      }
      return Proxy.revocable(args[0], args[1]);
    });
    return ProxyCtor;
  }

  function buildIntlObject() {
    // Intl 近似：host 有就轉交（NumberFormat/DateTimeFormat 等），
    // 沒有就提供最小格式化 fallback。
    if (typeof Intl !== 'undefined') {
      var intl = {};
      Object.defineProperty(intl, Symbol.toStringTag, {
        value: 'Intl', configurable: true
      });
      ['NumberFormat', 'DateTimeFormat', 'Collator', 'PluralRules',
       'RelativeTimeFormat', 'ListFormat', 'DisplayNames', 'Segmenter',
       'Locale'].forEach(function (name) {
        if (typeof Intl[name] === 'function') intl[name] = Intl[name];
      });
      if (typeof Intl.getCanonicalLocales === 'function') {
        defineBuiltinMethod(intl, 'getCanonicalLocales', 1,
          function (thisArg, args) {
            return Intl.getCanonicalLocales(args[0]);
          });
      }
      if (typeof Intl.supportedValuesOf === 'function') {
        defineBuiltinMethod(intl, 'supportedValuesOf', 1,
          function (thisArg, args) {
            return Intl.supportedValuesOf(toStringJS(args[0], null));
          });
      }
      return intl;
    }
    return {
      NumberFormat: function () {
        return { format: function (n) { return String(n); } };
      },
      DateTimeFormat: function () {
        return {
          format: function (d) {
            return d instanceof Date ? d.toDateString() : String(d);
          }
        };
      }
    };
  }

  function makeConsole() {
    var logs = [];
    var counters = Object.create(null);
    var timers = Object.create(null);
    var groupDepth = 0;

    function record(level, args) {
      var indent = '';
      for (var i = 0; i < groupDepth; i++) indent += '  ';
      var text = indent + formatConsoleArgs(args);
      logs.push({ level: level, text: text, time: Date.now() });
      return text;
    }

    var consoleObj = { _logs: logs };
    ['log', 'info', 'warn', 'error', 'debug', 'trace'].forEach(function (level) {
      defineBuiltinMethod(consoleObj, level, 0, function (thisArg, args) {
        record(level, args);
        return undefined;
      });
    });
    defineBuiltinMethod(consoleObj, 'assert', 1, function (thisArg, args) {
      if (!toBoolean(args[0])) {
        var rest = args.slice(1);
        record('error', ['Assertion failed' +
          (rest.length ? ': ' + formatConsoleArgs(rest) : '')]);
      }
      return undefined;
    });
    defineBuiltinMethod(consoleObj, 'clear', 0, function () {
      logs.length = 0;
      return undefined;
    });
    defineBuiltinMethod(consoleObj, 'count', 0, function (thisArg, args) {
      var label = args[0] === undefined ? 'default' : toStringJS(args[0], null);
      counters[label] = (counters[label] || 0) + 1;
      record('log', [label + ': ' + counters[label]]);
      return undefined;
    });
    defineBuiltinMethod(consoleObj, 'countReset', 0, function (thisArg, args) {
      var label = args[0] === undefined ? 'default' : toStringJS(args[0], null);
      delete counters[label];
      return undefined;
    });
    defineBuiltinMethod(consoleObj, 'dir', 1, function (thisArg, args) {
      record('log', [formatValue(args[0], 1, [])]);
      return undefined;
    });
    defineBuiltinMethod(consoleObj, 'table', 1, function (thisArg, args) {
      record('log', [formatTable(args[0])]);
      return undefined;
    });
    defineBuiltinMethod(consoleObj, 'time', 0, function (thisArg, args) {
      var label = args[0] === undefined ? 'default' : toStringJS(args[0], null);
      timers[label] = Date.now();
      return undefined;
    });
    defineBuiltinMethod(consoleObj, 'timeLog', 0, function (thisArg, args) {
      var label = args[0] === undefined ? 'default' : toStringJS(args[0], null);
      var start = timers[label];
      var elapsed = start === undefined ? 0 : Date.now() - start;
      record('log', [label + ': ' + elapsed + 'ms'].concat(args.slice(1)));
      return undefined;
    });
    defineBuiltinMethod(consoleObj, 'timeEnd', 0, function (thisArg, args) {
      var label = args[0] === undefined ? 'default' : toStringJS(args[0], null);
      var start = timers[label];
      delete timers[label];
      var elapsed = start === undefined ? 0 : Date.now() - start;
      record('log', [label + ': ' + elapsed + 'ms']);
      return undefined;
    });
    defineBuiltinMethod(consoleObj, 'group', 0, function (thisArg, args) {
      if (args.length) record('log', args);
      groupDepth += 1;
      return undefined;
    });
    defineBuiltinMethod(consoleObj, 'groupCollapsed', 0,
      function (thisArg, args) {
        if (args.length) record('log', args);
        groupDepth += 1;
        return undefined;
      });
    defineBuiltinMethod(consoleObj, 'groupEnd', 0, function () {
      if (groupDepth > 0) groupDepth -= 1;
      return undefined;
    });
    return consoleObj;
  }

  function formatTable(data) {
    if (Array.isArray(data)) {
      var lines = ['(index)\tValue'];
      data.forEach(function (item, index) {
        lines.push(index + '\t' + formatValue(item, 1, []));
      });
      return lines.join('\n');
    }
    if (isObjectLike(data)) {
      var objectLines = ['(index)\tValue'];
      Object.keys(data).forEach(function (key) {
        objectLines.push(key + '\t' + formatValue(data[key], 1, []));
      });
      return objectLines.join('\n');
    }
    return formatValue(data, 0, []);
  }

  function makeTimerFunctions(globalObj) {
    var nextId = 1;
    var active = Object.create(null);

    function schedule(callback, delay, args, repeat) {
      if (typeof callback === 'string') {
        var code = callback;
        callback = function () { run(code, globalObj, {}); };
      }
      requireCallable(callback, 'setTimeout');
      var ms = Math.max(0, toNumber(delay, null) || 0);
      if (repeat && ms < 1) ms = 1;
      var id = nextId++;
      var hostId;
      function fire() {
        if (!repeat) delete active[id];
        try {
          callValue(callback, globalObj, args, null);
        } catch (err) {
          recordTimerError(globalObj, err);
        }
        drainMicrotasks();
      }
      hostId = repeat ? setInterval(fire, ms) : setTimeout(fire, ms);
      if (hostId && typeof hostId.unref === 'function') hostId.unref();
      active[id] = hostId;
      return id;
    }

    function cancel(id) {
      var hostId = active[id];
      if (hostId !== undefined) {
        clearTimeout(hostId);
        clearInterval(hostId);
        delete active[id];
      }
    }

    return {
      setTimeout: makeBuiltinFunction('setTimeout', 2,
        function (thisArg, args) {
          return schedule(args[0], args[1], args.slice(2), false);
        }),
      setInterval: makeBuiltinFunction('setInterval', 2,
        function (thisArg, args) {
          return schedule(args[0], args[1], args.slice(2), true);
        }),
      clearTimeout: makeBuiltinFunction('clearTimeout', 1,
        function (thisArg, args) { cancel(args[0]); return undefined; }),
      clearInterval: makeBuiltinFunction('clearInterval', 1,
        function (thisArg, args) { cancel(args[0]); return undefined; }),
      requestAnimationFrame: makeBuiltinFunction(
        'requestAnimationFrame', 1, function (thisArg, args) {
          var callback = requireCallable(args[0], 'requestAnimationFrame');
          return schedule(function () {
            callValue(callback, globalObj,
              [typeof performance !== 'undefined' && performance.now
                ? performance.now() : Date.now()], null);
          }, 16, [], false);
        }),
      cancelAnimationFrame: makeBuiltinFunction(
        'cancelAnimationFrame', 1, function (thisArg, args) {
          cancel(args[0]);
          return undefined;
        })
    };
  }

  function recordTimerError(globalObj, err) {
    if (globalObj && globalObj.console &&
        typeof globalObj.console.error === 'function') {
      try {
        globalObj.console.error(
          'Uncaught ' + formatValue(err, 0, []));
      } catch (ignore) { /* 忽略 */ }
    }
  }

  /* ---------------- URL / URLSearchParams / TextEncoder fallback ----------------
   * host 環境（瀏覽器/Node 主程序）通常有這些 API；Node vm 沙箱或
   * 精簡環境沒有時，提供夠用的近似實作讓頁面 script 不至於掛掉。 */

  function makeURLSearchParamsConstructor() {
    function URLSearchParamsCtor(init) {
      if (!new.target) {
        throw typeError(
          "URLSearchParams constructor cannot be invoked without 'new'", null);
      }
      this._pairs = [];
      if (init === undefined || init === null) return;
      if (typeof init === 'string') {
        var text = init[0] === '?' ? init.slice(1) : init;
        if (!text) return;
        var self = this;
        text.split('&').forEach(function (pair) {
          if (!pair) return;
          var eq = pair.indexOf('=');
          var name = eq === -1 ? pair : pair.slice(0, eq);
          var value = eq === -1 ? '' : pair.slice(eq + 1);
          self._pairs.push([
            decodeQueryComponent(name), decodeQueryComponent(value)
          ]);
        });
        return;
      }
      if (isObjectLike(init) && typeof init[Symbol.iterator] === 'function') {
        var self2 = this;
        iterableToArray(init, null, null).forEach(function (pair) {
          self2._pairs.push([
            toStringJS(pair[0], null), toStringJS(pair[1], null)
          ]);
        });
        return;
      }
      if (isObjectLike(init)) {
        var self3 = this;
        Object.keys(init).forEach(function (key) {
          self3._pairs.push([key, toStringJS(init[key], null)]);
        });
      }
    }
    var proto = URLSearchParamsCtor.prototype;
    function requireParams(thisArg, name) {
      if (!(thisArg instanceof URLSearchParamsCtor)) {
        throw typeError('URLSearchParams.prototype.' + name +
          ' called on incompatible receiver', null);
      }
      return thisArg;
    }
    defineBuiltinMethod(proto, 'get', 1, function (thisArg, args) {
      var params = requireParams(thisArg, 'get');
      var name = toStringJS(args[0], null);
      for (var i = 0; i < params._pairs.length; i++) {
        if (params._pairs[i][0] === name) return params._pairs[i][1];
      }
      return null;
    });
    defineBuiltinMethod(proto, 'getAll', 1, function (thisArg, args) {
      var params = requireParams(thisArg, 'getAll');
      var name = toStringJS(args[0], null);
      return params._pairs
        .filter(function (pair) { return pair[0] === name; })
        .map(function (pair) { return pair[1]; });
    });
    defineBuiltinMethod(proto, 'has', 1, function (thisArg, args) {
      var params = requireParams(thisArg, 'has');
      var name = toStringJS(args[0], null);
      return params._pairs.some(function (pair) { return pair[0] === name; });
    });
    defineBuiltinMethod(proto, 'set', 2, function (thisArg, args) {
      var params = requireParams(thisArg, 'set');
      var name = toStringJS(args[0], null);
      var value = toStringJS(args[1], null);
      var found = false;
      params._pairs = params._pairs.filter(function (pair) {
        if (pair[0] !== name) return true;
        if (found) return false;
        found = true;
        pair[1] = value;
        return true;
      });
      if (!found) params._pairs.push([name, value]);
      return undefined;
    });
    defineBuiltinMethod(proto, 'append', 2, function (thisArg, args) {
      var params = requireParams(thisArg, 'append');
      params._pairs.push([
        toStringJS(args[0], null), toStringJS(args[1], null)
      ]);
      return undefined;
    });
    defineBuiltinMethod(proto, 'delete', 1, function (thisArg, args) {
      var params = requireParams(thisArg, 'delete');
      var name = toStringJS(args[0], null);
      params._pairs = params._pairs.filter(function (pair) {
        return pair[0] !== name;
      });
      return undefined;
    });
    defineBuiltinMethod(proto, 'forEach', 1, function (thisArg, args) {
      var params = requireParams(thisArg, 'forEach');
      var callback = requireCallable(args[0], 'URLSearchParams.forEach');
      params._pairs.slice().forEach(function (pair) {
        callValue(callback, args[1], [pair[1], pair[0], params], null);
      });
      return undefined;
    });
    defineBuiltinMethod(proto, 'entries', 0, function (thisArg) {
      var params = requireParams(thisArg, 'entries');
      return params._pairs.map(function (pair) {
        return [pair[0], pair[1]];
      })[Symbol.iterator]();
    });
    defineBuiltinMethod(proto, 'keys', 0, function (thisArg) {
      var params = requireParams(thisArg, 'keys');
      return params._pairs.map(function (pair) {
        return pair[0];
      })[Symbol.iterator]();
    });
    defineBuiltinMethod(proto, 'values', 0, function (thisArg) {
      var params = requireParams(thisArg, 'values');
      return params._pairs.map(function (pair) {
        return pair[1];
      })[Symbol.iterator]();
    });
    defineBuiltinMethod(proto, 'sort', 0, function (thisArg) {
      var params = requireParams(thisArg, 'sort');
      params._pairs.sort(function (a, b) {
        return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
      });
      return undefined;
    });
    defineBuiltinMethod(proto, 'toString', 0, function (thisArg) {
      var params = requireParams(thisArg, 'toString');
      return params._pairs.map(function (pair) {
        return encodeQueryComponent(pair[0]) + '=' +
          encodeQueryComponent(pair[1]);
      }).join('&');
    });
    var sizeDesc = {
      get: makeBuiltinFunction('get size', 0, function (thisArg) {
        return requireParams(thisArg, 'size')._pairs.length;
      }),
      enumerable: false, configurable: true
    };
    Object.defineProperty(proto, 'size', sizeDesc);
    proto[Symbol.iterator] = proto.entries;
    return URLSearchParamsCtor;
  }

  function decodeQueryComponent(text) {
    try {
      return decodeURIImpl(text.replace(/\+/g, ' '), true);
    } catch (err) {
      return text;
    }
  }
  function encodeQueryComponent(text) {
    return encodeURIImpl(text, true).replace(/%20/g, '+');
  }

  function makeURLConstructor(URLSearchParamsCtor) {
    function URLCtor(url, base) {
      if (!new.target) {
        throw typeError("URL constructor cannot be invoked without 'new'", null);
      }
      var text = toStringJS(url, null);
      if (base !== undefined) {
        text = resolveURLText(text, toStringJS(base, null));
      }
      var parsed = parseURLText(text);
      if (!parsed) {
        throw typeError('Invalid URL: ' + text, null);
      }
      this._parsed = parsed;
      this.searchParams = new URLSearchParamsCtor(parsed.search);
    }
    var proto = URLCtor.prototype;
    var fields = ['href', 'protocol', 'host', 'hostname', 'port',
      'pathname', 'search', 'hash', 'origin', 'username', 'password'];
    fields.forEach(function (field) {
      Object.defineProperty(proto, field, {
        get: makeBuiltinFunction('get ' + field, 0, function (thisArg) {
          if (!(thisArg instanceof URLCtor)) {
            throw typeError('URL.prototype.' + field +
              ' called on incompatible receiver', null);
          }
          if (field === 'search') {
            var query = thisArg.searchParams.toString();
            return query ? '?' + query : '';
          }
          if (field === 'href') return buildURLText(thisArg);
          return thisArg._parsed[field];
        }),
        set: makeBuiltinFunction('set ' + field, 1,
          function (thisArg, args) {
            if (!(thisArg instanceof URLCtor)) {
              throw typeError('URL.prototype.' + field +
                ' called on incompatible receiver', null);
            }
            var value = toStringJS(args[0], null);
            if (field === 'href') {
              var parsed = parseURLText(value);
              if (!parsed) throw typeError('Invalid URL: ' + value, null);
              thisArg._parsed = parsed;
              thisArg.searchParams = new URLSearchParamsCtor(parsed.search);
              return;
            }
            if (field === 'search') {
              thisArg.searchParams = new URLSearchParamsCtor(value);
              return;
            }
            if (field === 'protocol') {
              thisArg._parsed.protocol = value.replace(/:?$/, ':');
              return;
            }
            if (field === 'hash') {
              thisArg._parsed.hash = value
                ? (value[0] === '#' ? value : '#' + value) : '';
              return;
            }
            if (field === 'pathname') {
              thisArg._parsed.pathname = value[0] === '/' ? value : '/' + value;
              return;
            }
            if (field === 'host' || field === 'hostname' ||
                field === 'port') {
              thisArg._parsed[field] = value;
              thisArg._parsed.host = thisArg._parsed.hostname +
                (thisArg._parsed.port ? ':' + thisArg._parsed.port : '');
              if (field === 'host') {
                var colon = value.lastIndexOf(':');
                if (colon !== -1) {
                  thisArg._parsed.hostname = value.slice(0, colon);
                  thisArg._parsed.port = value.slice(colon + 1);
                } else {
                  thisArg._parsed.hostname = value;
                  thisArg._parsed.port = '';
                }
              }
              thisArg._parsed.origin = thisArg._parsed.protocol +
                '//' + thisArg._parsed.host;
              return;
            }
            thisArg._parsed[field] = value;
          }),
        enumerable: true, configurable: true
      });
    });
    defineBuiltinMethod(proto, 'toString', 0, function (thisArg) {
      if (!(thisArg instanceof URLCtor)) {
        throw typeError(
          'URL.prototype.toString called on incompatible receiver', null);
      }
      return buildURLText(thisArg);
    });
    defineBuiltinMethod(proto, 'toJSON', 0, function (thisArg) {
      return buildURLText(thisArg);
    });
    defineBuiltinMethod(URLCtor, 'canParse', 1, function (thisArg, args) {
      try {
        var text = toStringJS(args[0], null);
        if (args[1] !== undefined) {
          text = resolveURLText(text, toStringJS(args[1], null));
        }
        return parseURLText(text) !== null;
      } catch (err) {
        return false;
      }
    });
    defineBuiltinMethod(URLCtor, 'createObjectURL', 1, function () {
      throw typeError(
        'URL.createObjectURL is not supported in the mini browser （示意）', null);
    });
    defineBuiltinMethod(URLCtor, 'revokeObjectURL', 1, function () {
      return undefined;
    });
    return URLCtor;
  }

  function parseURLText(text) {
    var match = /^([a-zA-Z][a-zA-Z0-9+.-]*:)(?:\/\/([^/?#]*))?([^?#]*)(\?[^#]*)?(#.*)?$/
      .exec(text.trim());
    if (!match) return null;
    var protocol = match[1].toLowerCase();
    var authority = match[2] || '';
    var pathname = match[3] || '';
    var search = match[4] || '';
    var hash = match[5] || '';
    var username = '';
    var password = '';
    var hostPort = authority;
    var atIndex = authority.lastIndexOf('@');
    if (atIndex !== -1) {
      var userInfo = authority.slice(0, atIndex);
      hostPort = authority.slice(atIndex + 1);
      var colon = userInfo.indexOf(':');
      if (colon === -1) username = userInfo;
      else {
        username = userInfo.slice(0, colon);
        password = userInfo.slice(colon + 1);
      }
    }
    var hostname = hostPort;
    var port = '';
    var portColon = hostPort.lastIndexOf(':');
    if (portColon !== -1 && /^\d*$/.test(hostPort.slice(portColon + 1))) {
      hostname = hostPort.slice(0, portColon);
      port = hostPort.slice(portColon + 1);
    }
    if (authority && !pathname) pathname = '/';
    var host = hostname + (port ? ':' + port : '');
    var origin = authority ? protocol + '//' + host : 'null';
    return {
      protocol: protocol, username: username, password: password,
      host: host, hostname: hostname, port: port,
      pathname: pathname, search: search, hash: hash, origin: origin,
      href: ''
    };
  }

  function buildURLText(urlObj) {
    var parsed = urlObj._parsed;
    var result = parsed.protocol;
    if (parsed.host) {
      result += '//';
      if (parsed.username) {
        result += parsed.username;
        if (parsed.password) result += ':' + parsed.password;
        result += '@';
      }
      result += parsed.host;
    }
    result += parsed.pathname;
    var query = urlObj.searchParams.toString();
    if (query) result += '?' + query;
    result += parsed.hash;
    return result;
  }

  function resolveURLText(url, base) {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) return url;
    var parsedBase = parseURLText(base);
    if (!parsedBase) throw typeError('Invalid base URL: ' + base, null);
    if (url.startsWith('//')) return parsedBase.protocol + url;
    var originPart = parsedBase.protocol +
      (parsedBase.host ? '//' + parsedBase.host : '');
    if (url.startsWith('/')) return originPart + url;
    if (url.startsWith('?')) {
      return originPart + parsedBase.pathname + url;
    }
    if (url.startsWith('#')) {
      return originPart + parsedBase.pathname + parsedBase.search + url;
    }
    if (url === '') {
      return originPart + parsedBase.pathname + parsedBase.search;
    }
    var directory = parsedBase.pathname.replace(/[^/]*$/, '');
    return originPart + directory + url;
  }

  function makeTextEncoderConstructor() {
    function TextEncoderCtor() {
      if (!new.target) {
        throw typeError(
          "TextEncoder constructor cannot be invoked without 'new'", null);
      }
    }
    Object.defineProperty(TextEncoderCtor.prototype, 'encoding', {
      get: function () { return 'utf-8'; }, configurable: true
    });
    defineBuiltinMethod(TextEncoderCtor.prototype, 'encode', 1,
      function (thisArg, args) {
        var text = args[0] === undefined ? '' : toStringJS(args[0], null);
        var bytes = [];
        for (var i = 0; i < text.length; i++) {
          var code = text.codePointAt(i);
          if (code > 0xffff) i += 1;
          if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
          bytes.push.apply(bytes,
            utf8Encode(String.fromCodePoint(code)));
        }
        return new Uint8Array(bytes);
      });
    defineBuiltinMethod(TextEncoderCtor.prototype, 'encodeInto', 2,
      function (thisArg, args) {
        var text = toStringJS(args[0], null);
        var destination = args[1];
        var encoded = callValue(
          TextEncoderCtor.prototype.encode, thisArg, [text], null);
        var written = Math.min(encoded.length, destination.length);
        for (var i = 0; i < written; i++) destination[i] = encoded[i];
        return { read: text.length, written: written };
      });
    return TextEncoderCtor;
  }

  function makeTextDecoderConstructor() {
    function TextDecoderCtor(label) {
      if (!new.target) {
        throw typeError(
          "TextDecoder constructor cannot be invoked without 'new'", null);
      }
      this.encoding = label === undefined
        ? 'utf-8' : toStringJS(label, null).toLowerCase();
    }
    defineBuiltinMethod(TextDecoderCtor.prototype, 'decode', 1,
      function (thisArg, args) {
        var input = args[0];
        if (input === undefined) return '';
        var bytes;
        if (input instanceof ArrayBuffer) {
          bytes = Array.prototype.slice.call(new Uint8Array(input));
        } else if (ArrayBuffer.isView(input)) {
          bytes = Array.prototype.slice.call(
            new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
        } else {
          throw typeError('TextDecoder.decode requires a BufferSource', null);
        }
        try {
          return utf8Decode(bytes);
        } catch (err) {
          // 非法序列以 U+FFFD 近似取代。
          return bytes.map(function (byte) {
            return byte < 128 ? String.fromCharCode(byte) : '\ufffd';
          }).join('');
        }
      });
    return TextDecoderCtor;
  }

  /* ================================================================
   * 二十一、createGlobal / run / evaluateExpression
   * ================================================================ */

  function ensureGlobalEnvs(globalObj) {
    if (globalObj._lexicalScope && globalObj._globalEnv) {
      return {
        lexicalEnv: globalObj._lexicalScope,
        globalEnv: globalObj._globalEnv
      };
    }
    var globalEnv = new Env(null, 'global');
    globalEnv.globalObj = globalObj;
    globalEnv.hasThis = true;
    globalEnv.thisValue = globalObj;
    globalEnv.thisInitialized = true;
    var lexicalEnv = new Env(globalEnv, 'lexical');
    try {
      Object.defineProperty(globalObj, '_lexicalScope', {
        value: lexicalEnv, writable: true,
        enumerable: false, configurable: true
      });
      Object.defineProperty(globalObj, '_globalEnv', {
        value: globalEnv, writable: true,
        enumerable: false, configurable: true
      });
    } catch (ignore) {
      globalObj._lexicalScope = lexicalEnv;
      globalObj._globalEnv = globalEnv;
    }
    return { lexicalEnv: lexicalEnv, globalEnv: globalEnv };
  }

  function defineGlobalValue(globalObj, name, value) {
    Object.defineProperty(globalObj, name, {
      value: value, writable: true, enumerable: false, configurable: true
    });
  }

  function makeAggregateErrorConstructor(parentProto) {
    var base = makeErrorConstructor('AggregateError', parentProto);
    function AggregateErrorCtor(errors, message, options) {
      var errProto = new.target && isObjectLike(new.target.prototype)
        ? new.target.prototype : AggregateErrorCtor.prototype;
      var err = Object.create(errProto);
      err.message = message === undefined ? '' : toStringJS(message, null);
      err.name = 'AggregateError';
      err.errors = errors === null || errors === undefined
        ? []
        : iterableToArray(errors, null, null);
      if (options && isObjectLike(options) && 'cause' in options) {
        Object.defineProperty(err, 'cause', {
          value: options.cause, writable: true,
          enumerable: false, configurable: true
        });
      }
      err.stack = formatStack(err);
      return err;
    }
    AggregateErrorCtor.prototype = base.prototype;
    Object.defineProperty(AggregateErrorCtor.prototype, 'constructor', {
      value: AggregateErrorCtor, writable: true,
      enumerable: false, configurable: true
    });
    return AggregateErrorCtor;
  }

  function installBuiltins(globalObj, extras) {
    extras = extras || {};
    var tables = buildBuiltinTables();
    var ctors = {};
    Object.defineProperty(globalObj, '_builtinTables', {
      value: tables, writable: true, enumerable: false, configurable: true
    });
    Object.defineProperty(globalObj, '_ctors', {
      value: ctors, writable: true, enumerable: false, configurable: true
    });

    ctors.Object = makeObjectConstructor();
    ctors.Array = makeArrayConstructor();
    ctors.String = makeStringConstructor();
    ctors.Number = makeNumberConstructor();
    ctors.Boolean = makeBooleanConstructor();
    ctors.Function = makeFunctionConstructor(globalObj);
    ctors.Date = makeDateConstructor();
    ctors.RegExp = makeRegExpConstructor();
    ctors.Map = makeMapConstructor();
    ctors.Set = makeSetConstructor();
    ctors.WeakMap = makeWeakMapConstructor();
    ctors.WeakSet = makeWeakSetConstructor();
    ctors.Promise = makePromiseConstructor();
    ctors.Error = makeErrorConstructor('Error');
    ctors.TypeError = makeErrorConstructor('TypeError', ctors.Error.prototype);
    ctors.RangeError = makeErrorConstructor('RangeError', ctors.Error.prototype);
    ctors.ReferenceError = makeErrorConstructor('ReferenceError', ctors.Error.prototype);
    ctors.SyntaxError = makeErrorConstructor('SyntaxError', ctors.Error.prototype);
    ctors.EvalError = makeErrorConstructor('EvalError', ctors.Error.prototype);
    ctors.URIError = makeErrorConstructor('URIError', ctors.Error.prototype);
    ctors.AggregateError = makeAggregateErrorConstructor(ctors.Error.prototype);

    var builtinValues = {
      Object: ctors.Object,
      Array: ctors.Array,
      String: ctors.String,
      Number: ctors.Number,
      Boolean: ctors.Boolean,
      Function: ctors.Function,
      Date: ctors.Date,
      RegExp: ctors.RegExp,
      Map: ctors.Map,
      Set: ctors.Set,
      WeakMap: ctors.WeakMap,
      WeakSet: ctors.WeakSet,
      Promise: ctors.Promise,
      Error: ctors.Error,
      TypeError: ctors.TypeError,
      RangeError: ctors.RangeError,
      ReferenceError: ctors.ReferenceError,
      SyntaxError: ctors.SyntaxError,
      EvalError: ctors.EvalError,
      URIError: ctors.URIError,
      AggregateError: ctors.AggregateError,
      Symbol: Symbol,
      BigInt: BigInt,
      Math: buildMathObject(),
      JSON: buildJSONObject(),
      Reflect: buildReflectObject(),
      Proxy: buildProxyConstructor(),
      Intl: buildIntlObject(),
      ArrayBuffer: ArrayBuffer,
      DataView: DataView,
      Int8Array: Int8Array,
      Uint8Array: Uint8Array,
      Uint8ClampedArray: Uint8ClampedArray,
      Int16Array: Int16Array,
      Uint16Array: Uint16Array,
      Int32Array: Int32Array,
      Uint32Array: Uint32Array,
      Float32Array: Float32Array,
      Float64Array: Float64Array,
      BigInt64Array: typeof BigInt64Array !== 'undefined'
        ? BigInt64Array : undefined,
      BigUint64Array: typeof BigUint64Array !== 'undefined'
        ? BigUint64Array : undefined,
      NaN: NaN,
      Infinity: Infinity,
      undefined: undefined
    };
    if (typeof WeakRef !== 'undefined') builtinValues.WeakRef = WeakRef;
    if (typeof FinalizationRegistry !== 'undefined') {
      builtinValues.FinalizationRegistry = FinalizationRegistry;
    }
    builtinValues.URLSearchParams = typeof URLSearchParams !== 'undefined'
      ? URLSearchParams : makeURLSearchParamsConstructor();
    builtinValues.URL = typeof URL !== 'undefined'
      ? URL : makeURLConstructor(builtinValues.URLSearchParams);
    builtinValues.TextEncoder = typeof TextEncoder !== 'undefined'
      ? TextEncoder : makeTextEncoderConstructor();
    builtinValues.TextDecoder = typeof TextDecoder !== 'undefined'
      ? TextDecoder : makeTextDecoderConstructor();
    if (typeof Blob !== 'undefined') builtinValues.Blob = Blob;
    if (typeof FormData !== 'undefined') builtinValues.FormData = FormData;
    if (typeof Headers !== 'undefined') builtinValues.Headers = Headers;
    if (typeof Request !== 'undefined') builtinValues.Request = Request;
    if (typeof Response !== 'undefined') builtinValues.Response = Response;
    if (typeof Event !== 'undefined') builtinValues.Event = Event;
    if (typeof EventTarget !== 'undefined') {
      builtinValues.EventTarget = EventTarget;
    }
    if (typeof CustomEvent !== 'undefined') {
      builtinValues.CustomEvent = CustomEvent;
    }
    if (typeof MutationObserver !== 'undefined') {
      builtinValues.MutationObserver = MutationObserver;
    }
    if (typeof AbortController !== 'undefined') {
      builtinValues.AbortController = AbortController;
    }
    if (typeof AbortSignal !== 'undefined') {
      builtinValues.AbortSignal = AbortSignal;
    }

    Object.keys(builtinValues).forEach(function (name) {
      if (builtinValues[name] !== undefined || name === 'undefined') {
        defineGlobalValue(globalObj, name, builtinValues[name]);
      }
    });
    // NaN/Infinity/undefined 在真實 global 上不可寫。
    ['NaN', 'Infinity', 'undefined'].forEach(function (name) {
      Object.defineProperty(globalObj, name, {
        value: builtinValues[name], writable: false,
        enumerable: false, configurable: false
      });
    });

    // 全域函式。
    var evalFn = makeBuiltinFunction('eval', 1, function (thisArg, args) {
      if (typeof args[0] !== 'string') return args[0];
      var result = run(args[0], globalObj, {});
      if (!result.ok) throw reviveError(result.error);
      return result.value;
    });
    evalFn._kosEval = true;

    var globalFunctions = {
      eval: evalFn,
      parseInt: makeBuiltinFunction('parseInt', 2, function (thisArg, args) {
        return parseIntImpl(args[0], args[1]);
      }),
      parseFloat: makeBuiltinFunction('parseFloat', 1,
        function (thisArg, args) {
          return parseFloatImpl(args[0]);
        }),
      isNaN: makeBuiltinFunction('isNaN', 1, function (thisArg, args) {
        return Number.isNaN(toNumber(args[0], null));
      }),
      isFinite: makeBuiltinFunction('isFinite', 1, function (thisArg, args) {
        var n = toNumber(args[0], null);
        return Number.isFinite(n);
      }),
      encodeURIComponent: makeBuiltinFunction('encodeURIComponent', 1,
        function (thisArg, args) { return encodeURIImpl(args[0], true); }),
      decodeURIComponent: makeBuiltinFunction('decodeURIComponent', 1,
        function (thisArg, args) { return decodeURIImpl(args[0], true); }),
      encodeURI: makeBuiltinFunction('encodeURI', 1,
        function (thisArg, args) { return encodeURIImpl(args[0], false); }),
      decodeURI: makeBuiltinFunction('decodeURI', 1,
        function (thisArg, args) { return decodeURIImpl(args[0], false); }),
      escape: makeBuiltinFunction('escape', 1, function (thisArg, args) {
        var text = toStringJS(args[0], null);
        var result = '';
        for (var i = 0; i < text.length; i++) {
          var ch = text[i];
          var code = text.charCodeAt(i);
          if (/[A-Za-z0-9@*_+\-./]/.test(ch)) result += ch;
          else if (code < 256) {
            result += '%' + ('0' + code.toString(16).toUpperCase()).slice(-2);
          } else {
            result += '%u' + ('0000' + code.toString(16).toUpperCase()).slice(-4);
          }
        }
        return result;
      }),
      unescape: makeBuiltinFunction('unescape', 1, function (thisArg, args) {
        var text = toStringJS(args[0], null);
        return text.replace(/%u([0-9a-fA-F]{4})|%([0-9a-fA-F]{2})/g,
          function (match, unicode, hex) {
            return String.fromCharCode(parseInt(unicode || hex, 16));
          });
      }),
      atob: makeBuiltinFunction('atob', 1, function (thisArg, args) {
        return atobImpl(args[0]);
      }),
      btoa: makeBuiltinFunction('btoa', 1, function (thisArg, args) {
        return btoaImpl(args[0]);
      }),
      structuredClone: makeBuiltinFunction('structuredClone', 1,
        function (thisArg, args) {
          return structuredCloneImpl(args[0]);
        }),
      queueMicrotask: makeBuiltinFunction('queueMicrotask', 1,
        function (thisArg, args) {
          var callback = requireCallable(args[0], 'queueMicrotask');
          enqueueMicrotask(function () {
            callValue(callback, undefined, [], null);
          });
          return undefined;
        })
    };
    Object.keys(globalFunctions).forEach(function (name) {
      defineGlobalValue(globalObj, name, globalFunctions[name]);
    });

    // console：extras 提供優先，否則收集式預設 console。
    defineGlobalValue(globalObj, 'console',
      extras.console || makeConsole());

    // timer：extras 提供優先，否則 host timer 包裝。
    var timers = makeTimerFunctions(globalObj);
    ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval',
     'requestAnimationFrame', 'cancelAnimationFrame'].forEach(function (name) {
      defineGlobalValue(globalObj, name, extras[name] || timers[name]);
    });

    defineGlobalValue(globalObj, 'performance', extras.performance || {
      now: makeBuiltinFunction('now', 0, function () {
        return typeof performance !== 'undefined' && performance.now
          ? performance.now() : Date.now();
      }),
      timeOrigin: Date.now(),
      toJSON: function () { return {}; }
    });

    if (typeof crypto !== 'undefined' && crypto &&
        typeof crypto.getRandomValues === 'function') {
      defineGlobalValue(globalObj, 'crypto', extras.crypto || {
        getRandomValues: function (array) {
          return crypto.getRandomValues(array);
        },
        randomUUID: typeof crypto.randomUUID === 'function'
          ? function () { return crypto.randomUUID(); }
          : undefined,
        subtle: crypto.subtle
      });
    }

    defineGlobalValue(globalObj, 'navigator', extras.navigator || {
      userAgent: 'WhiskyBoss Mini Browser （示意）',
      language: 'zh-TW',
      languages: ['zh-TW', 'en'],
      platform: 'WhiskyBoss OS',
      onLine: true,
      hardwareConcurrency: 4,
      clipboard: undefined
    });

    defineGlobalValue(globalObj, 'window', globalObj);
    defineGlobalValue(globalObj, 'self', globalObj);
    defineGlobalValue(globalObj, 'globalThis', globalObj);
    defineGlobalValue(globalObj, 'frames', globalObj);
    defineGlobalValue(globalObj, 'parent', globalObj);
    defineGlobalValue(globalObj, 'top', globalObj);

    // extras 其餘屬性（document/location/fetch 等由呼叫端提供）覆寫預設。
    Object.keys(extras).forEach(function (name) {
      if (name === 'console' || name === 'performance' ||
          name === 'navigator' || name === 'crypto') {
        return;
      }
      try {
        globalObj[name] = extras[name];
      } catch (ignore) {
        defineGlobalValue(globalObj, name, extras[name]);
      }
    });

    ensureGlobalEnvs(globalObj);
    return globalObj;
  }

  function createGlobal(extras) {
    var globalObj = {};
    installBuiltins(globalObj, extras || {});
    return globalObj;
  }

  function reviveError(errorInfo) {
    if (errorInfo && 'value' in errorInfo) return errorInfo.value;
    var err = new Error(errorInfo ? errorInfo.message : 'Unknown error');
    if (errorInfo) {
      err.name = errorInfo.name || 'Error';
      err.line = errorInfo.line;
      err.col = errorInfo.col;
      if (errorInfo.stack) err.stack = errorInfo.stack;
    }
    return err;
  }

  function normalizeRunError(err) {
    if (err instanceof Error) {
      return {
        name: err.name || 'Error',
        message: err.message || String(err),
        line: typeof err.line === 'number' ? err.line : undefined,
        col: typeof err.col === 'number' ? err.col : undefined,
        stack: err.stack || (err.name + ': ' + err.message)
      };
    }
    return {
      name: 'Error',
      message: formatValue(err, 0, []),
      line: undefined,
      col: undefined,
      stack: 'Error: ' + formatValue(err, 0, []),
      value: err
    };
  }

  function run(code, globalObj, opts) {
    opts = opts || {};
    if (!globalObj || typeof globalObj !== 'object') {
      globalObj = createGlobal({});
    } else if (!globalObj._ctors) {
      // 傳入普通物件時補上內建物件，保留既有屬性。
      var existing = {};
      Object.keys(globalObj).forEach(function (key) {
        existing[key] = globalObj[key];
      });
      installBuiltins(globalObj, {});
      Object.keys(existing).forEach(function (key) {
        globalObj[key] = existing[key];
      });
    }
    var envs = ensureGlobalEnvs(globalObj);
    var lexicalEnv = envs.lexicalEnv;

    var parentCtx = currentCtx;
    var ctx = makeContext(globalObj, opts);
    if (parentCtx) {
      // 巢狀 run 共用 step 預算與呼叫深度，防止 eval 繞過上限。
      ctx.steps = parentCtx.steps;
      if (opts.stepLimit === undefined) ctx.stepLimit = parentCtx.stepLimit;
      ctx.depth = parentCtx.depth;
      ctx.callStack = parentCtx.callStack.slice();
      ctx.parent = parentCtx;
    }
    currentCtx = ctx;
    var previousStrict = lexicalEnv.strict;
    try {
      var program;
      try {
        program = parse(String(code));
      } catch (parseErr) {
        return { ok: false, error: normalizeRunError(parseErr) };
      }
      lexicalEnv.strict = !!program.strict;
      hoistDeclarations(program.body, lexicalEnv);
      predeclareLexical(program.body, lexicalEnv, true);
      var completion = execStatements(program.body, lexicalEnv);
      return {
        ok: true,
        value: completion === EMPTY ? undefined : completion
      };
    } catch (err) {
      return { ok: false, error: normalizeRunError(err) };
    } finally {
      lexicalEnv.strict = previousStrict;
      if (parentCtx) parentCtx.steps = ctx.steps;
      currentCtx = parentCtx;
      // Promise/queueMicrotask：run 結束後自動 drain。
      drainMicrotasks();
    }
  }

  function evaluateExpression(code, globalObj) {
    var text = String(code);
    var trimmed = text.trim();
    var statementStart = /^(let|const|var|function|class|if|for|while|do|switch|try|throw|return|break|continue|debugger|with|import|export)\b/;
    var source = text;
    if (trimmed && !statementStart.test(trimmed)) {
      try {
        parse('(' + text + '\n)');
        source = '(' + text + '\n)';
      } catch (ignore) {
        source = text;
      }
    }
    var result = run(source, globalObj, { filename: '<console>' });
    if (!result.ok) throw reviveError(result.error);
    return result.value;
  }

  /* ================================================================
   * 二十二、對外 API
   * ================================================================ */

  B.js = {
    tokenize: tokenize,
    parse: parse,
    run: run,
    createGlobal: createGlobal,
    evaluateExpression: evaluateExpression,
    _drainMicrotasks: drainMicrotasks,
    _microtaskErrors: microtaskErrors,
    _formatValue: formatValue,
    version: '1.0.0'
  };
})();
