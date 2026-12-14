var KOS = globalThis.KOS || (globalThis.KOS = {});

/*
 * WhiskyBoss Lang 標準函式庫 + 範例程式 + KOS.lang 公開 API 組裝。
 *
 * 純邏輯檔案：Node 可直接載入，不碰 DOM、無外部相依。
 * lexer / parser / compiler / vm 由其他模組提供，本檔一律在「呼叫時」
 * 檢查它們是否存在，載入順序不影響本檔本身。
 *
 * 值表示法（與 VM 約定）：
 *   number / string / bool 為 JS 原生值，nil 為 null；
 *   array    {__type:'array',    items:[]}
 *   map      {__type:'map',      entries:Object.create(null)}
 *   instance {__type:'instance', klass, fields:{}}
 *   class    {__type:'class',    name, methods, superclass}
 *   closure  {__type:'closure',  chunk, upvalues}
 *   native   {__type:'native',   name, arity(-1=可變參數), fn(ctx,args)}
 *   bound    {__type:'bound',    receiver, method}
 * 所有新建的 array / map 都經 ctx.vm.alloc() 註冊，讓 GC 看得到。
 *
 * 幾個刻意的語意決定（文件化，避免使用者猜）：
 *   - print(...) 以空白連接各參數並換行；write(...) 不換行，先進
 *     per-vm 行緩衝，遇到換行或下一次 print / input / 程式結束時送出。
 *   - random() 回傳 [0,1) 浮點；random(n) 回傳 0..n-1 整數；
 *     random(a,b) 兩端皆整數時回傳含兩端的整數，否則 [a,b) 浮點。
 *   - sort(arr) 回傳「新」陣列，不改原陣列；比較函數回傳負/0/正數
 *     （也接受 bool：true 表示 a 應排在 b 前面）。
 *   - pop / shift 在空陣列回傳 nil，不丟錯誤。
 *   - sleep(ms) 是忙碌等待，上限 2000ms，會短暫卡住畫面，僅供示範。
 *   - exit(code) 以可捕捉錯誤結束程式，訊息為「程式結束 (exit N)」。
 *   - 真值：只有 false 與 nil 為假（0 與空字串為真），與 VM 一致時
 *     優先使用 ctx.truthy。
 */
(function () {
  'use strict';

  /* ---------------- 基本型別判斷 ---------------- */

  function isHeap(v, type) {
    return v !== null && typeof v === 'object' && v.__type === type;
  }
  function isArrayVal(v) { return isHeap(v, 'array'); }
  function isMapVal(v) { return isHeap(v, 'map'); }
  function isCallable(v) {
    return isHeap(v, 'closure') || isHeap(v, 'native') ||
           isHeap(v, 'bound') || isHeap(v, 'class');
  }

  function typeOf(v) {
    if (v === null || v === undefined) return 'nil';
    var t = typeof v;
    if (t === 'number' || t === 'string' || t === 'boolean') {
      return t === 'boolean' ? 'bool' : t;
    }
    if (t === 'object') {
      switch (v.__type) {
        case 'array': return 'array';
        case 'map': return 'map';
        case 'instance': return 'instance';
        case 'class': return 'class';
        case 'closure': case 'native': case 'bound': return 'function';
        default: return 'object';
      }
    }
    return t;
  }

  function typeNameZh(v) {
    switch (typeOf(v)) {
      case 'number': return '數字';
      case 'string': return '字串';
      case 'bool': return '布林值';
      case 'nil': return 'nil';
      case 'array': return '陣列';
      case 'map': return 'Map';
      case 'instance': return '物件實例';
      case 'class': return '類別';
      case 'function': return '函數';
      default: return '物件';
    }
  }

  function truthyValue(v) {
    return v !== null && v !== undefined && v !== false;
  }
  function ctxTruthy(ctx, v) {
    if (ctx && typeof ctx.truthy === 'function') return !!ctx.truthy(v);
    return truthyValue(v);
  }

  /* ---------------- 顯示（display） ---------------- */

  function displayNumber(n) {
    if (Number.isNaN(n)) return 'NaN';
    if (n === Infinity) return 'Infinity';
    if (n === -Infinity) return '-Infinity';
    if (Object.is(n, -0)) return '0';
    return String(n);
  }

  function isIdentKey(k) {
    return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ||
           /^[^\s\d{}[\](),:;'"=<>!&|+\-*/%]+$/.test(k) && !/^\d/.test(k);
  }

  /* nested=true 時字串加引號（陣列 / Map 內部），頂層字串原樣輸出。 */
  function displayValue(v, nested, seen, depth) {
    if (v === null || v === undefined) return 'nil';
    var t = typeof v;
    if (t === 'number') return displayNumber(v);
    if (t === 'boolean') return v ? 'true' : 'false';
    if (t === 'string') return nested ? JSON.stringify(v) : v;
    if (t !== 'object') return String(v);
    seen = seen || new Set();
    depth = depth || 0;
    if (depth > 32) return '…';
    switch (v.__type) {
      case 'array': {
        if (seen.has(v)) return '[…循環參照…]';
        seen.add(v);
        var parts = (v.items || []).map(function (item) {
          return displayValue(item, true, seen, depth + 1);
        });
        seen.delete(v);
        return '[' + parts.join(', ') + ']';
      }
      case 'map': {
        if (seen.has(v)) return '{…循環參照…}';
        seen.add(v);
        var entries = v.entries || {};
        var mp = Object.keys(entries).map(function (k) {
          var key = isIdentKey(k) ? k : JSON.stringify(k);
          return key + ': ' + displayValue(entries[k], true, seen, depth + 1);
        });
        seen.delete(v);
        return '{' + mp.join(', ') + '}';
      }
      case 'instance': {
        var name = (v.klass && v.klass.name) || '物件';
        var fields = v.fields || {};
        var keys = Object.keys(fields);
        if (!keys.length) return '<' + name + ' 實例>';
        if (seen.has(v)) return '<' + name + ' …循環參照…>';
        seen.add(v);
        var fp = keys.map(function (k) {
          return k + ': ' + displayValue(fields[k], true, seen, depth + 1);
        });
        seen.delete(v);
        return name + ' {' + fp.join(', ') + '}';
      }
      case 'class': return '<類別 ' + (v.name || '?') + '>';
      case 'native': return '<內建函數 ' + (v.name || '?') + '>';
      case 'bound': {
        var m = v.method;
        return '<綁定方法 ' + ((m && m.name) || '?') + '>';
      }
      case 'closure': {
        var cname = v.chunk && (v.chunk.name || v.chunk.fnName);
        return '<函數' + (cname ? ' ' + cname : '') + '>';
      }
      default: return String(v);
    }
  }

  function ctxDisplay(ctx, v) {
    if (ctx && typeof ctx.display === 'function') {
      var s = ctx.display(v);
      return typeof s === 'string' ? s : String(s);
    }
    return displayValue(v);
  }

  function truncate(s, max) {
    s = String(s);
    return s.length > max ? s.slice(0, max) + '…' : s;
  }

  /* ---------------- 錯誤與參數驗證 ---------------- */

  /* ctx.error 依約定會丟出可被 try/catch 捕捉的 WhiskyBoss 錯誤；
     若它不存在或沒有丟出，退回丟 JS Error，至少不會靜默失敗。 */
  function fail(ctx, msg) {
    if (ctx && typeof ctx.error === 'function') ctx.error(msg);
    var e = new Error(msg);
    if (ctx && typeof ctx.line === 'number') e.line = ctx.line;
    throw e;
  }

  function needArgs(ctx, args, min, max, usage) {
    if (args.length < min || (max >= 0 && args.length > max)) {
      var want = min === max ? String(min)
        : (max < 0 ? '至少 ' + min : min + ' 到 ' + max);
      fail(ctx, usage.split('(')[0] + ' 參數數量錯誤：需要 ' + want +
        ' 個，收到 ' + args.length + ' 個。用法：' + usage);
    }
  }

  function needNumber(ctx, v, what) {
    if (typeof v !== 'number') {
      fail(ctx, what + ' 必須是數字，收到' + typeNameZh(v) +
        '（' + truncate(displayValue(v), 40) + '）');
    }
    return v;
  }
  function needInt(ctx, v, what) {
    needNumber(ctx, v, what);
    if (!Number.isInteger(v)) {
      fail(ctx, what + ' 必須是整數，收到 ' + displayNumber(v));
    }
    return v;
  }
  function needString(ctx, v, what) {
    if (typeof v !== 'string') {
      fail(ctx, what + ' 必須是字串，收到' + typeNameZh(v) +
        '（' + truncate(displayValue(v), 40) + '）');
    }
    return v;
  }
  function needArray(ctx, v, what) {
    if (!isArrayVal(v)) {
      fail(ctx, what + ' 必須是陣列，收到' + typeNameZh(v) +
        '（' + truncate(displayValue(v), 40) + '）');
    }
    return v;
  }
  function needMap(ctx, v, what) {
    if (!isMapVal(v)) {
      fail(ctx, what + ' 必須是 Map，收到' + typeNameZh(v) +
        '（' + truncate(displayValue(v), 40) + '）');
    }
    return v;
  }
  function needCallable(ctx, v, what) {
    if (!isCallable(v)) {
      fail(ctx, what + ' 必須是函數，收到' + typeNameZh(v) +
        '（' + truncate(displayValue(v), 40) + '）');
    }
    return v;
  }

  /* Map 的鍵在 entries 裡一律是字串；數字 / 布林鍵轉成字串形式，
     與 VM 以 m[1] 存取時的行為對齊。 */
  function keyString(ctx, key) {
    if (typeof key === 'string') return key;
    if (typeof key === 'number' || typeof key === 'boolean') return String(key);
    fail(ctx, 'Map 的鍵必須是字串、數字或布林值，收到' + typeNameZh(key));
    return '';
  }

  /* ---------------- heap 配置 ---------------- */

  function resolveVM(ctxOrVm, fallbackVm) {
    if (ctxOrVm && typeof ctxOrVm.alloc === 'function') return ctxOrVm;
    if (ctxOrVm && ctxOrVm.vm && typeof ctxOrVm.vm.alloc === 'function') {
      return ctxOrVm.vm;
    }
    return fallbackVm || null;
  }
  function allocWith(ctx, vm, obj) {
    var target = resolveVM(ctx, vm);
    if (target && typeof target.alloc === 'function') {
      var r = target.alloc(obj);
      return r === undefined ? obj : r;
    }
    return obj;
  }
  function makeArray(ctx, vm, items) {
    return allocWith(ctx, vm, { __type: 'array', items: items || [] });
  }
  function makeMap(ctx, vm, entries) {
    return allocWith(ctx, vm, {
      __type: 'map', entries: entries || Object.create(null)
    });
  }

  function callCallable(ctx, callee, args) {
    if (!ctx || typeof ctx.callValue !== 'function') {
      fail(ctx, '此環境不支援呼叫函數值（缺少 ctx.callValue）');
    }
    return ctx.callValue(callee, args);
  }

  /* ---------------- JS <-> WhiskyBoss 值轉換 ---------------- */

  var HEAP_TYPES = {
    array: 1, map: 1, instance: 1, class: 1,
    closure: 1, native: 1, bound: 1
  };

  /* JS 值 -> WhiskyBoss 值。vmOrCtx 可傳 vm、ctx 或省略（省略則不註冊 GC）。
     已是 WhiskyBoss heap 物件者原樣回傳；循環參照與函數會丟 Error。 */
  function toKavalan(js, vmOrCtx) {
    var vm = resolveVM(vmOrCtx, null);
    function conv(v, seen, depth) {
      if (v === null || v === undefined) return null;
      var t = typeof v;
      if (t === 'number' || t === 'string' || t === 'boolean') return v;
      if (t !== 'object') {
        throw new Error('無法將 ' + t + ' 轉換為 WhiskyBoss 值');
      }
      if (v.__type && HEAP_TYPES[v.__type]) return v;
      if (v instanceof Date) return v.toISOString();
      if (depth > 500) throw new Error('資料巢狀太深，無法轉換');
      if (seen.has(v)) throw new Error('偵測到循環參照，無法轉換');
      seen.add(v);
      var out;
      if (Array.isArray(v)) {
        out = { __type: 'array', items: [] };
        if (vm) out = allocWith(null, vm, out);
        out.items = v.map(function (item) { return conv(item, seen, depth + 1); });
      } else {
        out = { __type: 'map', entries: Object.create(null) };
        if (vm) out = allocWith(null, vm, out);
        Object.keys(v).forEach(function (k) {
          out.entries[k] = conv(v[k], seen, depth + 1);
        });
      }
      seen.delete(v);
      return out;
    }
    return conv(js, new Set(), 0);
  }

  /* WhiskyBoss 值 -> JS 值。instance 轉成其欄位物件；
     函數 / 類別 / 循環參照會丟 Error（訊息為 zh-TW）。 */
  function fromKavalan(v) {
    function conv(val, seen, depth) {
      if (val === null || val === undefined) return null;
      var t = typeof val;
      if (t === 'number' || t === 'string' || t === 'boolean') return val;
      if (t !== 'object') throw new Error('無法將 ' + t + ' 轉換為一般資料');
      if (depth > 500) throw new Error('資料巢狀太深，無法轉換');
      switch (val.__type) {
        case 'array': {
          if (seen.has(val)) throw new Error('偵測到循環參照，無法轉換為 JSON');
          seen.add(val);
          var arr = (val.items || []).map(function (item) {
            return conv(item, seen, depth + 1);
          });
          seen.delete(val);
          return arr;
        }
        case 'map': case 'instance': {
          if (seen.has(val)) throw new Error('偵測到循環參照，無法轉換為 JSON');
          seen.add(val);
          var src = val.__type === 'map' ? (val.entries || {}) : (val.fields || {});
          var obj = {};
          Object.keys(src).forEach(function (k) {
            obj[k] = conv(src[k], seen, depth + 1);
          });
          seen.delete(val);
          return obj;
        }
        case 'class': case 'closure': case 'native': case 'bound':
          throw new Error('函數與類別無法轉換為 JSON');
        default:
          throw new Error('無法轉換的物件型別：' + String(val.__type));
      }
    }
    return conv(v, new Set(), 0);
  }

  /* 深層相等：陣列 / Map / 實例逐項比較，循環參照安全。 */
  function deepEqual(a, b, seen) {
    if (a === b) return true;
    if (typeof a === 'number' && typeof b === 'number' &&
        Number.isNaN(a) && Number.isNaN(b)) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (a.__type !== b.__type) return false;
    seen = seen || new Map();
    var partners = seen.get(a);
    if (partners && partners.has(b)) return true;
    if (!partners) { partners = new Set(); seen.set(a, partners); }
    partners.add(b);
    if (a.__type === 'array') {
      if (a.items.length !== b.items.length) return false;
      for (var i = 0; i < a.items.length; i++) {
        if (!deepEqual(a.items[i], b.items[i], seen)) return false;
      }
      return true;
    }
    if (a.__type === 'map' || a.__type === 'instance') {
      var ea = a.__type === 'map' ? a.entries : a.fields;
      var eb = b.__type === 'map' ? b.entries : b.fields;
      var ka = Object.keys(ea), kb = Object.keys(eb);
      if (ka.length !== kb.length) return false;
      for (var j = 0; j < ka.length; j++) {
        if (!Object.prototype.hasOwnProperty.call(eb, ka[j])) return false;
        if (!deepEqual(ea[ka[j]], eb[ka[j]], seen)) return false;
      }
      return true;
    }
    return false;
  }

  /* ---------------- install：把標準函式庫裝進 vm.globals ---------------- */

  function install(vm) {
    if (!vm || typeof vm !== 'object') {
      throw new Error('langStdlib.install 需要一個 vm 物件');
    }
    if (!vm.globals || typeof vm.globals !== 'object') vm.globals = {};

    var buffer = '';      /* write() 的行緩衝，per-vm */
    var lastCtx = null;   /* 最近一次 native 呼叫的 ctx，供 flush 用 */
    var names = [];
    var docs = {};

    function emitText(ctx, text) {
      var lines = String(text).split('\n');
      for (var i = 0; i < lines.length; i++) {
        if (ctx && typeof ctx.print === 'function') ctx.print(lines[i]);
        else if (Array.isArray(vm.output)) vm.output.push(lines[i]);
      }
    }
    function flushBuffer(ctx) {
      if (buffer === '') return;
      var text = buffer;
      buffer = '';
      emitText(ctx || lastCtx, text);
    }
    /* KOS.lang.run() 在程式結束（或出錯）後呼叫，送出未換行的 write 內容。
       IDE 若直接用 createVM，也可在 run 結束後呼叫 vm.flushStdlibOutput()。 */
    try {
      vm.flushStdlibOutput = function (ctx) { flushBuffer(ctx || lastCtx); };
    } catch (e) { /* vm 被凍結時略過，不影響其他功能 */ }

    function def(name, arity, desc, fn) {
      names.push(name);
      docs[name] = desc;
      vm.globals[name] = {
        __type: 'native', name: name, arity: arity, desc: desc,
        fn: function (ctx, args) {
          if (ctx) lastCtx = ctx;
          return fn(ctx, args || []);
        }
      };
    }
    function defConst(name, value, desc) {
      names.push(name);
      docs[name] = desc;
      vm.globals[name] = value;
    }
    function joinArgs(ctx, args) {
      return args.map(function (a) { return ctxDisplay(ctx, a); }).join(' ');
    }

    /* ----- 輸出 / 輸入 ----- */

    function doPrint(ctx, args) {
      var text = buffer + joinArgs(ctx, args);
      buffer = '';
      emitText(ctx, text);
      return null;
    }
    def('print', -1, 'print(...)：以空白連接參數並換行輸出', doPrint);
    def('println', -1, 'println(...)：print 的別名', doPrint);

    def('write', -1, 'write(...)：輸出但不換行（行緩衝）', function (ctx, args) {
      buffer += joinArgs(ctx, args);
      var idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        emitText(ctx, buffer.slice(0, idx));
        buffer = buffer.slice(idx + 1);
      }
      return null;
    });

    def('input', -1, 'input(提示?)：讀取一行使用者輸入，回傳字串', function (ctx, args) {
      needArgs(ctx, args, 0, 1, 'input(提示?)');
      var prompt = args.length ? needString(ctx, args[0], 'input 的提示') : '';
      flushBuffer(ctx);
      if (!ctx || typeof ctx.input !== 'function') {
        fail(ctx, '此環境不支援 input');
      }
      var result;
      try {
        result = ctx.input(prompt);
      } catch (e) {
        fail(ctx, 'input 失敗：' + (e && e.message ? e.message : String(e)));
      }
      if (result === null || result === undefined) return '';
      return typeof result === 'string' ? result : String(result);
    });

    /* ----- 型別與轉換 ----- */

    def('len', 1, 'len(x)：陣列 / 字串 / Map 的長度', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'len(x)');
      var v = args[0];
      if (typeof v === 'string') return Array.from(v).length;
      if (isArrayVal(v)) return v.items.length;
      if (isMapVal(v)) return Object.keys(v.entries).length;
      fail(ctx, 'len 只接受陣列、字串或 Map，收到' + typeNameZh(v));
      return 0;
    });

    def('str', 1, 'str(x)：把值轉成顯示字串', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'str(x)');
      return ctxDisplay(ctx, args[0]);
    });

    def('num', 1, 'num(x)：把字串 / 數字轉成數字', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'num(x)');
      var v = args[0];
      if (typeof v === 'number') return v;
      if (typeof v === 'string') {
        var s = v.trim();
        if (s === '') fail(ctx, '無法將空字串轉成數字');
        var n = Number(s);
        if (Number.isNaN(n)) fail(ctx, '無法將 "' + truncate(v, 40) + '" 轉成數字');
        return n;
      }
      fail(ctx, 'num 只接受數字或字串，收到' + typeNameZh(v));
      return 0;
    });

    def('int', 1, 'int(x)：轉成整數（向零截斷）', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'int(x)');
      var v = args[0];
      if (typeof v === 'string') {
        var s = v.trim();
        var n = s === '' ? NaN : Number(s);
        if (Number.isNaN(n)) fail(ctx, '無法將 "' + truncate(v, 40) + '" 轉成整數');
        return Math.trunc(n);
      }
      needNumber(ctx, v, 'int 的參數');
      return Math.trunc(v);
    });

    def('bool', 1, 'bool(x)：依真值規則轉成布林值', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'bool(x)');
      return ctxTruthy(ctx, args[0]);
    });

    def('type', 1, 'type(x)：回傳型別名稱字串', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'type(x)');
      return typeOf(args[0]);
    });

    /* ----- 陣列 / 函數式 ----- */

    def('range', -1, 'range(終點) / range(起點, 終點, 步進?)：產生數字陣列',
      function (ctx, args) {
        needArgs(ctx, args, 1, 3, 'range(起點, 終點?, 步進?)');
        var start = 0, end, step = 1;
        if (args.length === 1) {
          end = needNumber(ctx, args[0], 'range 的終點');
        } else {
          start = needNumber(ctx, args[0], 'range 的起點');
          end = needNumber(ctx, args[1], 'range 的終點');
          if (args.length === 3) step = needNumber(ctx, args[2], 'range 的步進');
        }
        if (step === 0) fail(ctx, 'range 的步進不能是 0');
        var items = [];
        var i;
        if (step > 0) {
          for (i = start; i < end; i += step) {
            items.push(i);
            if (items.length > 1000000) fail(ctx, 'range 產生的陣列太大（上限 1000000）');
          }
        } else {
          for (i = start; i > end; i += step) {
            items.push(i);
            if (items.length > 1000000) fail(ctx, 'range 產生的陣列太大（上限 1000000）');
          }
        }
        return makeArray(ctx, vm, items);
      });

    def('map', 2, 'map(陣列, fn)：逐項套用 fn(值, 索引)，回傳新陣列',
      function (ctx, args) {
        needArgs(ctx, args, 2, 2, 'map(陣列, fn)');
        var arr = needArray(ctx, args[0], 'map 的第一個參數');
        var fn = needCallable(ctx, args[1], 'map 的第二個參數');
        var src = arr.items.slice();
        var out = src.map(function (item, idx) {
          return callCallable(ctx, fn, [item, idx]);
        });
        return makeArray(ctx, vm, out);
      });

    def('filter', 2, 'filter(陣列, fn)：保留 fn(值, 索引) 為真的項目',
      function (ctx, args) {
        needArgs(ctx, args, 2, 2, 'filter(陣列, fn)');
        var arr = needArray(ctx, args[0], 'filter 的第一個參數');
        var fn = needCallable(ctx, args[1], 'filter 的第二個參數');
        var src = arr.items.slice();
        var out = [];
        src.forEach(function (item, idx) {
          if (ctxTruthy(ctx, callCallable(ctx, fn, [item, idx]))) out.push(item);
        });
        return makeArray(ctx, vm, out);
      });

    def('reduce', -1, 'reduce(陣列, fn, 初始值?)：以 fn(累積, 值, 索引) 摺疊',
      function (ctx, args) {
        needArgs(ctx, args, 2, 3, 'reduce(陣列, fn, 初始值?)');
        var arr = needArray(ctx, args[0], 'reduce 的第一個參數');
        var fn = needCallable(ctx, args[1], 'reduce 的第二個參數');
        var src = arr.items.slice();
        var acc, startIdx;
        if (args.length === 3) {
          acc = args[2];
          startIdx = 0;
        } else {
          if (!src.length) fail(ctx, 'reduce 對空陣列需要提供初始值');
          acc = src[0];
          startIdx = 1;
        }
        for (var i = startIdx; i < src.length; i++) {
          acc = callCallable(ctx, fn, [acc, src[i], i]);
        }
        return acc;
      });

    def('sort', -1, 'sort(陣列, 比較fn?)：回傳排序後的新陣列（不改原陣列）',
      function (ctx, args) {
        needArgs(ctx, args, 1, 2, 'sort(陣列, 比較fn?)');
        var arr = needArray(ctx, args[0], 'sort 的第一個參數');
        var items = arr.items.slice();
        if (args.length === 2) {
          var cmp = needCallable(ctx, args[1], 'sort 的比較函數');
          items.sort(function (a, b) {
            var r = callCallable(ctx, cmp, [a, b]);
            if (typeof r === 'boolean') return r ? -1 : 1;
            if (typeof r !== 'number' || Number.isNaN(r)) {
              fail(ctx, 'sort 的比較函數必須回傳數字（負/0/正）或布林值');
            }
            return r;
          });
        } else {
          var allNum = items.every(function (x) { return typeof x === 'number'; });
          var allStr = items.every(function (x) { return typeof x === 'string'; });
          if (!allNum && !allStr) {
            fail(ctx, 'sort 預設只支援全數字或全字串陣列，' +
              '混合型別請提供比較函數：sort(陣列, fn)');
          }
          items.sort(function (a, b) { return a < b ? -1 : (a > b ? 1 : 0); });
        }
        return makeArray(ctx, vm, items);
      });

    def('reverse', 1, 'reverse(陣列|字串)：回傳反轉後的新值', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'reverse(x)');
      var v = args[0];
      if (typeof v === 'string') return Array.from(v).reverse().join('');
      needArray(ctx, v, 'reverse 的參數');
      return makeArray(ctx, vm, v.items.slice().reverse());
    });

    def('slice', -1, 'slice(陣列|字串, 起點?, 終點?)：切出一段（負數從尾算）',
      function (ctx, args) {
        needArgs(ctx, args, 1, 3, 'slice(x, 起點?, 終點?)');
        var start = args.length > 1 ? needInt(ctx, args[1], 'slice 的起點') : undefined;
        var end = args.length > 2 ? needInt(ctx, args[2], 'slice 的終點') : undefined;
        var v = args[0];
        if (typeof v === 'string') {
          return Array.from(v).slice(start, end).join('');
        }
        needArray(ctx, v, 'slice 的第一個參數');
        return makeArray(ctx, vm, v.items.slice(start, end));
      });

    def('push', 2, 'push(陣列, 值)：加到尾端，回傳新長度', function (ctx, args) {
      needArgs(ctx, args, 2, 2, 'push(陣列, 值)');
      var arr = needArray(ctx, args[0], 'push 的第一個參數');
      arr.items.push(args[1]);
      return arr.items.length;
    });
    def('pop', 1, 'pop(陣列)：取出尾端元素（空陣列回傳 nil）', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'pop(陣列)');
      var arr = needArray(ctx, args[0], 'pop 的參數');
      return arr.items.length ? arr.items.pop() : null;
    });
    def('shift', 1, 'shift(陣列)：取出頭端元素（空陣列回傳 nil）', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'shift(陣列)');
      var arr = needArray(ctx, args[0], 'shift 的參數');
      return arr.items.length ? arr.items.shift() : null;
    });
    def('unshift', 2, 'unshift(陣列, 值)：加到頭端，回傳新長度', function (ctx, args) {
      needArgs(ctx, args, 2, 2, 'unshift(陣列, 值)');
      var arr = needArray(ctx, args[0], 'unshift 的第一個參數');
      arr.items.unshift(args[1]);
      return arr.items.length;
    });

    def('contains', 2, 'contains(字串|陣列|Map, 值/鍵)：是否包含', function (ctx, args) {
      needArgs(ctx, args, 2, 2, 'contains(容器, 值)');
      var c = args[0], v = args[1];
      if (typeof c === 'string') {
        return c.indexOf(needString(ctx, v, 'contains 的第二個參數')) >= 0;
      }
      if (isArrayVal(c)) {
        return c.items.some(function (item) { return deepEqual(item, v); });
      }
      if (isMapVal(c)) {
        return Object.prototype.hasOwnProperty.call(c.entries, keyString(ctx, v));
      }
      fail(ctx, 'contains 只接受字串、陣列或 Map，收到' + typeNameZh(c));
      return false;
    });

    def('index_of', 2, 'index_of(字串|陣列, 值)：位置，找不到回傳 -1',
      function (ctx, args) {
        needArgs(ctx, args, 2, 2, 'index_of(容器, 值)');
        var c = args[0], v = args[1];
        if (typeof c === 'string') {
          return c.indexOf(needString(ctx, v, 'index_of 的第二個參數'));
        }
        if (isArrayVal(c)) {
          for (var i = 0; i < c.items.length; i++) {
            if (deepEqual(c.items[i], v)) return i;
          }
          return -1;
        }
        fail(ctx, 'index_of 只接受字串或陣列，收到' + typeNameZh(c));
        return -1;
      });

    def('sum', 1, 'sum(數字陣列)：總和', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'sum(陣列)');
      var arr = needArray(ctx, args[0], 'sum 的參數');
      var total = 0;
      arr.items.forEach(function (item, idx) {
        total += needNumber(ctx, item, 'sum 陣列的第 ' + idx + ' 項');
      });
      return total;
    });

    def('copy', 1, 'copy(陣列|Map)：淺拷貝', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'copy(x)');
      var v = args[0];
      if (isArrayVal(v)) return makeArray(ctx, vm, v.items.slice());
      if (isMapVal(v)) {
        var entries = Object.create(null);
        Object.keys(v.entries).forEach(function (k) { entries[k] = v.entries[k]; });
        return makeMap(ctx, vm, entries);
      }
      fail(ctx, 'copy 只接受陣列或 Map，收到' + typeNameZh(v));
      return null;
    });

    def('deep_equal', 2, 'deep_equal(a, b)：深層相等比較', function (ctx, args) {
      needArgs(ctx, args, 2, 2, 'deep_equal(a, b)');
      return deepEqual(args[0], args[1]);
    });

    /* ----- Map ----- */

    def('keys', 1, 'keys(Map)：所有鍵組成的陣列', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'keys(Map)');
      var m = needMap(ctx, args[0], 'keys 的參數');
      return makeArray(ctx, vm, Object.keys(m.entries));
    });
    def('values', 1, 'values(Map)：所有值組成的陣列', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'values(Map)');
      var m = needMap(ctx, args[0], 'values 的參數');
      return makeArray(ctx, vm, Object.keys(m.entries).map(function (k) {
        return m.entries[k];
      }));
    });
    def('entries', 1, 'entries(Map)：[鍵, 值] 配對陣列', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'entries(Map)');
      var m = needMap(ctx, args[0], 'entries 的參數');
      return makeArray(ctx, vm, Object.keys(m.entries).map(function (k) {
        return makeArray(ctx, vm, [k, m.entries[k]]);
      }));
    });
    def('has', 2, 'has(Map, 鍵)：鍵是否存在', function (ctx, args) {
      needArgs(ctx, args, 2, 2, 'has(Map, 鍵)');
      var m = needMap(ctx, args[0], 'has 的第一個參數');
      return Object.prototype.hasOwnProperty.call(m.entries, keyString(ctx, args[1]));
    });
    def('get_or', -1, 'get_or(Map, 鍵, 預設值?)：取值，缺鍵回傳預設值',
      function (ctx, args) {
        needArgs(ctx, args, 2, 3, 'get_or(Map, 鍵, 預設值?)');
        var m = needMap(ctx, args[0], 'get_or 的第一個參數');
        var k = keyString(ctx, args[1]);
        if (Object.prototype.hasOwnProperty.call(m.entries, k)) return m.entries[k];
        return args.length === 3 ? args[2] : null;
      });
    def('remove', 2, 'remove(Map, 鍵) / remove(陣列, 值)：移除並回傳是否成功',
      function (ctx, args) {
        needArgs(ctx, args, 2, 2, 'remove(容器, 鍵/值)');
        var c = args[0];
        if (isMapVal(c)) {
          var k = keyString(ctx, args[1]);
          if (!Object.prototype.hasOwnProperty.call(c.entries, k)) return false;
          delete c.entries[k];
          return true;
        }
        if (isArrayVal(c)) {
          for (var i = 0; i < c.items.length; i++) {
            if (deepEqual(c.items[i], args[1])) {
              c.items.splice(i, 1);
              return true;
            }
          }
          return false;
        }
        fail(ctx, 'remove 只接受 Map 或陣列，收到' + typeNameZh(c));
        return false;
      });

    /* ----- 字串 ----- */

    def('upper', 1, 'upper(字串)：轉大寫', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'upper(字串)');
      return needString(ctx, args[0], 'upper 的參數').toUpperCase();
    });
    def('lower', 1, 'lower(字串)：轉小寫', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'lower(字串)');
      return needString(ctx, args[0], 'lower 的參數').toLowerCase();
    });
    def('trim', 1, 'trim(字串)：去除頭尾空白', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'trim(字串)');
      return needString(ctx, args[0], 'trim 的參數').trim();
    });
    def('split', -1, 'split(字串, 分隔?)：切割成陣列（無分隔則逐字）',
      function (ctx, args) {
        needArgs(ctx, args, 1, 2, 'split(字串, 分隔?)');
        var s = needString(ctx, args[0], 'split 的第一個參數');
        if (args.length === 1) return makeArray(ctx, vm, Array.from(s));
        var sep = needString(ctx, args[1], 'split 的分隔字串');
        if (sep === '') return makeArray(ctx, vm, Array.from(s));
        return makeArray(ctx, vm, s.split(sep));
      });
    def('join', -1, 'join(陣列, 分隔?)：把項目顯示後串接成字串',
      function (ctx, args) {
        needArgs(ctx, args, 1, 2, 'join(陣列, 分隔?)');
        var arr = needArray(ctx, args[0], 'join 的第一個參數');
        var sep = args.length === 2
          ? needString(ctx, args[1], 'join 的分隔字串') : '';
        return arr.items.map(function (item) {
          return ctxDisplay(ctx, item);
        }).join(sep);
      });
    def('replace', 3, 'replace(字串, 尋找, 取代)：取代全部出現處',
      function (ctx, args) {
        needArgs(ctx, args, 3, 3, 'replace(字串, 尋找, 取代)');
        var s = needString(ctx, args[0], 'replace 的第一個參數');
        var from = needString(ctx, args[1], 'replace 的尋找字串');
        var to = needString(ctx, args[2], 'replace 的取代字串');
        if (from === '') fail(ctx, 'replace 的尋找字串不能是空字串');
        return s.split(from).join(to);
      });
    def('starts_with', 2, 'starts_with(字串, 前綴)：是否以此前綴開頭',
      function (ctx, args) {
        needArgs(ctx, args, 2, 2, 'starts_with(字串, 前綴)');
        return needString(ctx, args[0], 'starts_with 的第一個參數')
          .indexOf(needString(ctx, args[1], 'starts_with 的前綴')) === 0;
      });
    def('ends_with', 2, 'ends_with(字串, 後綴)：是否以此後綴結尾',
      function (ctx, args) {
        needArgs(ctx, args, 2, 2, 'ends_with(字串, 後綴)');
        var s = needString(ctx, args[0], 'ends_with 的第一個參數');
        var suf = needString(ctx, args[1], 'ends_with 的後綴');
        return suf === '' || s.slice(-suf.length) === suf;
      });
    def('substr', -1, 'substr(字串, 起點, 長度?)：取子字串（負起點從尾算）',
      function (ctx, args) {
        needArgs(ctx, args, 2, 3, 'substr(字串, 起點, 長度?)');
        var chars = Array.from(needString(ctx, args[0], 'substr 的第一個參數'));
        var start = needInt(ctx, args[1], 'substr 的起點');
        if (start < 0) start = Math.max(0, chars.length + start);
        if (args.length === 2) return chars.slice(start).join('');
        var count = needInt(ctx, args[2], 'substr 的長度');
        if (count < 0) fail(ctx, 'substr 的長度不能是負數');
        return chars.slice(start, start + count).join('');
      });
    def('repeat', 2, 'repeat(字串, 次數)：重複字串', function (ctx, args) {
      needArgs(ctx, args, 2, 2, 'repeat(字串, 次數)');
      var s = needString(ctx, args[0], 'repeat 的第一個參數');
      var n = needInt(ctx, args[1], 'repeat 的次數');
      if (n < 0) fail(ctx, 'repeat 的次數不能是負數');
      if (s.length * n > 1000000) fail(ctx, 'repeat 產生的字串太長（上限 1000000 字元）');
      return s.repeat(n);
    });

    /* ----- 數學 ----- */

    var MATH1 = [
      ['abs', Math.abs, '絕對值'],
      ['floor', Math.floor, '無條件捨去'],
      ['ceil', Math.ceil, '無條件進位'],
      ['round', Math.round, '四捨五入'],
      ['trunc', Math.trunc, '向零截斷'],
      ['sign', Math.sign, '正負號（-1/0/1）'],
      ['sin', Math.sin, '正弦（弧度）'],
      ['cos', Math.cos, '餘弦（弧度）'],
      ['tan', Math.tan, '正切（弧度）'],
      ['asin', Math.asin, '反正弦'],
      ['acos', Math.acos, '反餘弦'],
      ['atan', Math.atan, '反正切'],
      ['exp', Math.exp, 'e 的次方'],
      ['sqrt', Math.sqrt, '平方根'],
      ['log', Math.log, '自然對數'],
      ['ln', Math.log, '自然對數（log 的別名）'],
      ['log10', Math.log10, '以 10 為底的對數'],
      ['log2', Math.log2, '以 2 為底的對數']
    ];
    MATH1.forEach(function (entry) {
      var name = entry[0], fn = entry[1], desc = entry[2];
      def(name, 1, name + '(x)：' + desc, function (ctx, args) {
        needArgs(ctx, args, 1, 1, name + '(x)');
        var x = needNumber(ctx, args[0], name + ' 的參數');
        if (name === 'sqrt' && x < 0) fail(ctx, 'sqrt 的參數不能是負數');
        if ((name === 'log' || name === 'ln' || name === 'log10' ||
             name === 'log2') && x <= 0) {
          fail(ctx, name + ' 的參數必須大於 0');
        }
        if ((name === 'asin' || name === 'acos') && (x < -1 || x > 1)) {
          fail(ctx, name + ' 的參數必須介於 -1 與 1 之間');
        }
        return fn(x);
      });
    });

    def('pow', 2, 'pow(底數, 指數)：次方（同 ** 運算子）', function (ctx, args) {
      needArgs(ctx, args, 2, 2, 'pow(底數, 指數)');
      return Math.pow(needNumber(ctx, args[0], 'pow 的底數'),
                      needNumber(ctx, args[1], 'pow 的指數'));
    });
    def('atan2', 2, 'atan2(y, x)：二參數反正切', function (ctx, args) {
      needArgs(ctx, args, 2, 2, 'atan2(y, x)');
      return Math.atan2(needNumber(ctx, args[0], 'atan2 的 y'),
                        needNumber(ctx, args[1], 'atan2 的 x'));
    });
    def('hypot', 2, 'hypot(x, y)：斜邊長 sqrt(x²+y²)', function (ctx, args) {
      needArgs(ctx, args, 2, 2, 'hypot(x, y)');
      return Math.hypot(needNumber(ctx, args[0], 'hypot 的 x'),
                        needNumber(ctx, args[1], 'hypot 的 y'));
    });

    function minMax(isMin) {
      var name = isMin ? 'min' : 'max';
      return function (ctx, args) {
        needArgs(ctx, args, 1, -1, name + '(數字...) 或 ' + name + '(陣列)');
        var nums;
        if (args.length === 1 && isArrayVal(args[0])) {
          if (!args[0].items.length) fail(ctx, name + ' 不接受空陣列');
          nums = args[0].items.map(function (item, idx) {
            return needNumber(ctx, item, name + ' 陣列的第 ' + idx + ' 項');
          });
        } else {
          nums = args.map(function (a, idx) {
            return needNumber(ctx, a, name + ' 的第 ' + (idx + 1) + ' 個參數');
          });
        }
        return isMin ? Math.min.apply(null, nums) : Math.max.apply(null, nums);
      };
    }
    def('min', -1, 'min(數字...) / min(陣列)：最小值', minMax(true));
    def('max', -1, 'max(數字...) / max(陣列)：最大值', minMax(false));

    def('random', -1,
      'random()：[0,1) 浮點；random(n)：0..n-1 整數；' +
      'random(a,b)：整數時含兩端，否則 [a,b) 浮點',
      function (ctx, args) {
        needArgs(ctx, args, 0, 2, 'random(a?, b?)');
        if (args.length === 0) return Math.random();
        if (args.length === 1) {
          var n = needNumber(ctx, args[0], 'random 的參數');
          if (n <= 0) fail(ctx, 'random(n) 的 n 必須大於 0');
          if (Number.isInteger(n)) return Math.floor(Math.random() * n);
          return Math.random() * n;
        }
        var a = needNumber(ctx, args[0], 'random 的下限');
        var b = needNumber(ctx, args[1], 'random 的上限');
        if (b < a) fail(ctx, 'random(a, b) 的 b 不能小於 a');
        if (Number.isInteger(a) && Number.isInteger(b)) {
          return a + Math.floor(Math.random() * (b - a + 1));
        }
        return a + Math.random() * (b - a);
      });

    defConst('PI', Math.PI, '圓周率 π');
    defConst('E', Math.E, '自然常數 e');
    defConst('TAU', Math.PI * 2, 'τ = 2π');

    /* ----- 時間 / 控制 ----- */

    def('clock', 0, 'clock()：單調時鐘秒數（適合量測耗時）', function (ctx, args) {
      needArgs(ctx, args, 0, 0, 'clock()');
      if (typeof performance !== 'undefined' &&
          typeof performance.now === 'function') {
        return performance.now() / 1000;
      }
      return Date.now() / 1000;
    });

    def('sleep', 1, 'sleep(毫秒)：忙碌等待，上限 2000ms，回傳實際等待毫秒',
      function (ctx, args) {
        needArgs(ctx, args, 1, 1, 'sleep(毫秒)');
        var ms = needNumber(ctx, args[0], 'sleep 的毫秒數');
        var capped = Math.max(0, Math.min(2000, ms));
        var until = Date.now() + capped;
        while (Date.now() < until) { /* 忙碌等待：VM 同步執行，無法真正非同步 */ }
        return capped;
      });

    def('assert', -1, 'assert(條件, 訊息?)：條件為假時丟出錯誤',
      function (ctx, args) {
        needArgs(ctx, args, 1, 2, 'assert(條件, 訊息?)');
        if (!ctxTruthy(ctx, args[0])) {
          flushBuffer(ctx);
          var msg = args.length === 2
            ? needString(ctx, args[1], 'assert 的訊息') : '斷言失敗';
          fail(ctx, msg);
        }
        return true;
      });

    def('exit', -1, 'exit(代碼?)：以可捕捉錯誤結束程式', function (ctx, args) {
      needArgs(ctx, args, 0, 1, 'exit(代碼?)');
      var code = args.length ? needInt(ctx, args[0], 'exit 的代碼') : 0;
      flushBuffer(ctx);
      fail(ctx, '程式結束 (exit ' + code + ')');
      return null;
    });

    def('args', 0, 'args()：命令列參數字串陣列', function (ctx, args) {
      needArgs(ctx, args, 0, 0, 'args()');
      var list = (ctx && Array.isArray(ctx.args)) ? ctx.args : [];
      return makeArray(ctx, vm, list.map(function (a) { return String(a); }));
    });

    /* ----- 字元 / 格式化 ----- */

    def('chr', 1, 'chr(碼點)：由 Unicode 碼點產生字元', function (ctx, args) {
      needArgs(ctx, args, 1, 1, 'chr(碼點)');
      var n = needInt(ctx, args[0], 'chr 的碼點');
      if (n < 0 || n > 0x10FFFF || (n >= 0xD800 && n <= 0xDFFF)) {
        fail(ctx, 'chr 的碼點不合法：' + n);
      }
      return String.fromCodePoint(n);
    });
    def('ord', -1, 'ord(字串, 索引?)：字元的 Unicode 碼點', function (ctx, args) {
      needArgs(ctx, args, 1, 2, 'ord(字串, 索引?)');
      var chars = Array.from(needString(ctx, args[0], 'ord 的第一個參數'));
      var idx = args.length === 2 ? needInt(ctx, args[1], 'ord 的索引') : 0;
      if (idx < 0 || idx >= chars.length) {
        fail(ctx, 'ord 的索引超出範圍：' + idx + '（字串長度 ' + chars.length + '）');
      }
      return chars[idx].codePointAt(0);
    });

    function radix(name, base, prefix) {
      def(name, 1, name + '(整數)：轉成 ' + prefix + ' 開頭的字串',
        function (ctx, args) {
          needArgs(ctx, args, 1, 1, name + '(整數)');
          var n = needInt(ctx, args[0], name + ' 的參數');
          var sign = n < 0 ? '-' : '';
          return sign + prefix + Math.abs(n).toString(base);
        });
    }
    radix('hex', 16, '0x');
    radix('bin', 2, '0b');
    radix('oct', 8, '0o');

    def('format', -1, 'format(模板, 值...)：{} 依序、{0} 指定索引、{{ }} 逸出',
      function (ctx, args) {
        needArgs(ctx, args, 1, -1, 'format(模板, 值...)');
        var tpl = needString(ctx, args[0], 'format 的模板');
        var values = args.slice(1);
        var out = '';
        var auto = 0;
        for (var i = 0; i < tpl.length; i++) {
          var ch = tpl[i];
          if (ch === '{') {
            if (tpl[i + 1] === '{') { out += '{'; i++; continue; }
            var close = tpl.indexOf('}', i);
            if (close < 0) fail(ctx, 'format 模板格式錯誤：缺少 }');
            var inside = tpl.slice(i + 1, close).trim();
            var idx;
            if (inside === '') {
              idx = auto++;
            } else if (/^\d+$/.test(inside)) {
              idx = parseInt(inside, 10);
            } else {
              fail(ctx, 'format 模板格式錯誤：{' + inside + '} 不是合法索引');
            }
            if (idx >= values.length) {
              fail(ctx, 'format 參數不足：模板需要第 ' + idx + ' 個值');
            }
            out += ctxDisplay(ctx, values[idx]);
            i = close;
          } else if (ch === '}') {
            if (tpl[i + 1] === '}') { out += '}'; i++; continue; }
            fail(ctx, 'format 模板格式錯誤：多餘的 }');
          } else {
            out += ch;
          }
        }
        return out;
      });

    /* ----- JSON ----- */

    def('json_parse', 1, 'json_parse(字串)：解析 JSON 成 WhiskyBoss 值',
      function (ctx, args) {
        needArgs(ctx, args, 1, 1, 'json_parse(字串)');
        var s = needString(ctx, args[0], 'json_parse 的參數');
        var parsed;
        try {
          parsed = JSON.parse(s);
        } catch (e) {
          fail(ctx, 'JSON 解析失敗：' + (e && e.message ? e.message : String(e)));
        }
        try {
          return toKavalan(parsed, ctx && ctx.vm ? ctx.vm : vm);
        } catch (e2) {
          fail(ctx, 'JSON 轉換失敗：' + (e2 && e2.message ? e2.message : String(e2)));
          return null;
        }
      });

    def('json_stringify', -1, 'json_stringify(值, 縮排?)：轉成 JSON 字串',
      function (ctx, args) {
        needArgs(ctx, args, 1, 2, 'json_stringify(值, 縮排?)');
        var indent;
        if (args.length === 2) {
          indent = needInt(ctx, args[1], 'json_stringify 的縮排');
          indent = Math.max(0, Math.min(10, indent));
        }
        var js;
        try {
          js = fromKavalan(args[0]);
        } catch (e) {
          fail(ctx, e && e.message ? e.message : String(e));
        }
        return JSON.stringify(js, null, indent);
      });

    /* ----- 檔案（橋接 KOS.fs 虛擬檔案系統） ----- */

    function fsOrFail(ctx, method) {
      var fs = KOS.fs;
      if (!fs || typeof fs[method] !== 'function') {
        fail(ctx, '檔案系統不可用');
      }
      return fs;
    }
    function needPath(ctx, v, what) {
      var p = needString(ctx, v, what);
      if (p.trim() === '') fail(ctx, what + ' 不能是空字串');
      return p;
    }
    function fsFail(ctx, action, path, e) {
      var detail = '';
      var code = e && e.code;
      if (code === 'ENOENT') detail = '找不到檔案或目錄';
      else if (code === 'ENOTDIR') detail = '路徑中有不是目錄的項目';
      else if (code === 'EISDIR') detail = '這是目錄，不能當檔案處理';
      else if (code === 'EEXIST') detail = '目標已存在';
      else if (code === 'EPERM' || code === 'EACCES') detail = '沒有權限';
      else if (e && e.message) detail = e.message;
      fail(ctx, action + '失敗：' + path + (detail ? '（' + detail + '）' : ''));
    }

    def('read_file', 1, 'read_file(路徑)：讀取 VFS 檔案內容字串',
      function (ctx, args) {
        needArgs(ctx, args, 1, 1, 'read_file(路徑)');
        var path = needPath(ctx, args[0], 'read_file 的路徑');
        var fs = fsOrFail(ctx, 'read');
        var content;
        try {
          content = fs.read(path);
        } catch (e) {
          fsFail(ctx, '讀取檔案', path, e);
        }
        return typeof content === 'string' ? content
          : String(content === null || content === undefined ? '' : content);
      });

    def('write_file', 2, 'write_file(路徑, 內容)：寫入 VFS 檔案，回傳 true',
      function (ctx, args) {
        needArgs(ctx, args, 2, 2, 'write_file(路徑, 內容)');
        var path = needPath(ctx, args[0], 'write_file 的路徑');
        var content = typeof args[1] === 'string'
          ? args[1] : ctxDisplay(ctx, args[1]);
        var fs = fsOrFail(ctx, 'write');
        try {
          fs.write(path, content);
        } catch (e) {
          fsFail(ctx, '寫入檔案', path, e);
        }
        return true;
      });

    def('file_exists', 1, 'file_exists(路徑)：VFS 路徑是否存在',
      function (ctx, args) {
        needArgs(ctx, args, 1, 1, 'file_exists(路徑)');
        var path = needPath(ctx, args[0], 'file_exists 的路徑');
        var fs = fsOrFail(ctx, 'exists');
        try {
          return !!fs.exists(path);
        } catch (e) {
          return false;
        }
      });

    def('list_dir', 1, 'list_dir(路徑)：目錄項目陣列（每項為含 name/type/size 的 Map）',
      function (ctx, args) {
        needArgs(ctx, args, 1, 1, 'list_dir(路徑)');
        var path = needPath(ctx, args[0], 'list_dir 的路徑');
        var fs = fsOrFail(ctx, 'list');
        var entries;
        try {
          entries = fs.list(path);
        } catch (e) {
          fsFail(ctx, '列出目錄', path, e);
        }
        if (!Array.isArray(entries)) {
          fail(ctx, '列出目錄失敗：' + path + '（檔案系統回傳格式不正確）');
        }
        return makeArray(ctx, vm, entries.map(function (entry) {
          var mapEntries = Object.create(null);
          if (typeof entry === 'string') {
            mapEntries.name = entry;
            mapEntries.type = 'unknown';
            mapEntries.size = 0;
          } else if (entry && typeof entry === 'object') {
            mapEntries.name = String(entry.name);
            mapEntries.type = entry.type ? String(entry.type) : 'unknown';
            mapEntries.size = typeof entry.size === 'number' ? entry.size : 0;
            if (typeof entry.mtime === 'number') mapEntries.mtime = entry.mtime;
          } else {
            mapEntries.name = String(entry);
            mapEntries.type = 'unknown';
            mapEntries.size = 0;
          }
          return makeMap(ctx, vm, mapEntries);
        }));
      });

    def('mkdir', 1, 'mkdir(路徑)：在 VFS 建立目錄，回傳 true',
      function (ctx, args) {
        needArgs(ctx, args, 1, 1, 'mkdir(路徑)');
        var path = needPath(ctx, args[0], 'mkdir 的路徑');
        var fs = fsOrFail(ctx, 'mkdir');
        try {
          fs.mkdir(path);
        } catch (e) {
          fsFail(ctx, '建立目錄', path, e);
        }
        return true;
      });

    def('remove_file', 1, 'remove_file(路徑)：刪除 VFS 檔案，回傳 true',
      function (ctx, args) {
        needArgs(ctx, args, 1, 1, 'remove_file(路徑)');
        var path = needPath(ctx, args[0], 'remove_file 的路徑');
        var fs = fsOrFail(ctx, 'rm');
        try {
          fs.rm(path);
        } catch (e) {
          fsFail(ctx, '刪除檔案', path, e);
        }
        return true;
      });

    /* 供 IDE 自動完成 / 說明使用；每次 install 內容相同，直接覆寫。 */
    if (KOS.langStdlib) {
      KOS.langStdlib.names = names.slice();
      KOS.langStdlib.docs = docs;
    }
    return vm;
  }

  /* ---------------- 範例程式 ----------------
   * 每個範例都必須能端到端跑完（檔案範例以 try/catch 包住，
   * 沒有 VFS 時也會正常結束）。只使用規格內的語言功能：
   * let/const、fn、class/extends/new/this/super、if/else、while、
   * for、for-of、break/continue/return、try/catch/throw、**、%、&&、||、!、
   * 三元運算子、字串插值、Map 字面值、複合指定。
   * 注意：插值內只放變數名稱；匿名函數一律改用具名 fn 宣告，
   * 把對語法的假設降到最低。
   */
  function example(name, desc, lines) {
    return { name: name, desc: desc, code: lines.join('\n') };
  }

  var examples = [
    example('你好世界', 'print、write、字串插值與 format', [
      '// 範例 1：你好，世界！',
      'let name = "WhiskyBoss";',
      'let year = 2026;',
      'print("你好，${name}！");',
      'print("今年是 ${year} 年，這是第 1001 個網站的程式語言。");',
      'let a = 6;',
      'let b = 7;',
      'let product = a * b;',
      'print("${a} × ${b} = ${product}");',
      'print("圓周率 PI ≈ " + str(PI));',
      'write("write 不換行");',
      'write("，print 接著印");',
      'print("。");',
      'print(format("{} + {} = {}", 1, 2, 3));',
      'let mood = product > 40 ? "很開心" : "還好";',
      'print("現在的心情：" + mood);'
    ]),

    example('費氏數列', '遞迴 + Map 記憶化，算到 fib(50)', [
      '// 範例 2：費氏數列（遞迴 + 記憶化）',
      'fn fibSlow(n) {',
      '  if (n < 2) { return n; }',
      '  return fibSlow(n - 1) + fibSlow(n - 2);',
      '}',
      'print("fibSlow(15) = " + str(fibSlow(15)));',
      '',
      'const memo = {};',
      'fn fib(n) {',
      '  if (n < 2) { return n; }',
      '  if (has(memo, n)) { return memo[n]; }',
      '  let value = fib(n - 1) + fib(n - 2);',
      '  memo[n] = value;',
      '  return value;',
      '}',
      'let results = [];',
      'for (let i = 0; i <= 15; i += 1) {',
      '  push(results, fib(i));',
      '}',
      'print("fib(0..15) = " + str(results));',
      'let start = clock();',
      'print("fib(50) = " + str(fib(50)));',
      'let elapsed = clock() - start;',
      'print("耗時約 " + str(round(elapsed * 1000)) + " 毫秒");'
    ]),

    example('排序與陣列', '氣泡排序、快速排序與 map/filter/reduce', [
      '// 範例 3：排序 + 陣列函數',
      'fn bubbleSort(input) {',
      '  let xs = slice(input);',
      '  let n = len(xs);',
      '  for (let i = 0; i < n; i += 1) {',
      '    for (let j = 0; j + 1 < n - i; j += 1) {',
      '      if (xs[j] > xs[j + 1]) {',
      '        let tmp = xs[j];',
      '        xs[j] = xs[j + 1];',
      '        xs[j + 1] = tmp;',
      '      }',
      '    }',
      '  }',
      '  return xs;',
      '}',
      '',
      'fn quickSort(input) {',
      '  if (len(input) <= 1) { return slice(input); }',
      '  let pivot = input[0];',
      '  let smaller = [];',
      '  let bigger = [];',
      '  for (let i = 1; i < len(input); i += 1) {',
      '    if (input[i] < pivot) { push(smaller, input[i]); }',
      '    else { push(bigger, input[i]); }',
      '  }',
      '  let out = quickSort(smaller);',
      '  push(out, pivot);',
      '  for (let x of quickSort(bigger)) { push(out, x); }',
      '  return out;',
      '}',
      '',
      'let xs = [42, 7, 19, 73, 3, 56, 28];',
      'xs.push(15);',
      'print("原始陣列：" + str(xs) + "（共 " + str(len(xs)) + " 個）");',
      'print("氣泡排序：" + str(bubbleSort(xs)));',
      'print("快速排序：" + str(quickSort(xs)));',
      'print("內建 sort：" + str(sort(xs)));',
      'fn descending(a, b) { return b - a; }',
      'print("由大到小：" + str(sort(xs, descending)));',
      'fn double(x) { return x * 2; }',
      'fn isEven(x) { return x % 2 == 0; }',
      'fn add(acc, x) { return acc + x; }',
      'print("全部乘以 2：" + str(map(xs, double)));',
      'print("只留偶數：" + str(filter(xs, isEven)));',
      'print("總和：" + str(reduce(xs, add, 0)));',
      'print("最大值：" + str(max(xs)) + "，最小值：" + str(min(xs)));'
    ]),

    example('閉包工廠', '閉包計數器與函數工廠', [
      '// 範例 4：閉包 —— 函數記得它出生時的變數',
      'fn makeCounter(start) {',
      '  let count = start;',
      '  fn inc() {',
      '    count += 1;',
      '    return count;',
      '  }',
      '  return inc;',
      '}',
      'let c1 = makeCounter(0);',
      'print("c1：" + str(c1()) + ", " + str(c1()) + ", " + str(c1()));',
      'let c2 = makeCounter(100);',
      'print("c2：" + str(c2()));',
      'print("c1 不受 c2 影響：" + str(c1()));',
      '',
      'fn makeMultiplier(factor) {',
      '  fn multiply(x) { return x * factor; }',
      '  return multiply;',
      '}',
      'let triple = makeMultiplier(3);',
      'print("triple(14) = " + str(triple(14)));',
      'print("map 套用 triple：" + str(map([1, 2, 3, 4], triple)));',
      '',
      'fn applyTwice(f, x) { return f(f(x)); }',
      'print("applyTwice(triple, 2) = " + str(applyTwice(triple, 2)));'
    ]),

    example('類別繼承', '動物與狗：init、this、super 與覆寫', [
      '// 範例 5：類別與繼承',
      'class Animal {',
      '  init(name, sound) {',
      '    this.name = name;',
      '    this.sound = sound;',
      '  }',
      '  speak() {',
      '    return this.name + " 說：" + this.sound;',
      '  }',
      '  describe() {',
      '    return "我是一隻動物，名字叫 " + this.name;',
      '  }',
      '}',
      '',
      'class Dog extends Animal {',
      '  init(name) {',
      '    super(name, "汪汪");',
      '    this.tricks = [];',
      '  }',
      '  learn(trick) {',
      '    push(this.tricks, trick);',
      '  }',
      '  describe() {',
      '    return "我是一隻狗，名字叫 " + this.name +',
      '      "，會 " + str(len(this.tricks)) + " 種把戲";',
      '  }',
      '}',
      '',
      'let cat = new Animal("小貓", "喵喵");',
      'print(cat.speak());',
      'print(cat.describe());',
      'let dog = new Dog("阿黃");',
      'print(dog.speak());',
      'dog.learn("握手");',
      'dog.learn("翻滾");',
      'dog.learn("裝死");',
      'print(dog.describe());',
      'print("把戲清單：" + join(dog.tricks, "、"));',
      'print("type(dog) = " + type(dog) + "，type(Dog) = " + type(Dog));'
    ]),

    example('字頻統計', 'Map 統計字頻並依次數排序', [
      '// 範例 6：用 Map 統計字頻',
      'let text = "kavalan whisky kavalan os kavalan lang whisky code code kavalan";',
      'let words = split(text, " ");',
      'const counts = {};',
      'for (let word of words) {',
      '  if (has(counts, word)) {',
      '    counts[word] = counts[word] + 1;',
      '  } else {',
      '    counts[word] = 1;',
      '  }',
      '}',
      'fn byCount(a, b) {',
      '  if (counts[a] == counts[b]) {',
      '    if (a < b) { return -1; }',
      '    return 1;',
      '  }',
      '  return counts[b] - counts[a];',
      '}',
      'let ranked = sort(keys(counts), byCount);',
      'for (let word of ranked) {',
      '  print(word + "：" + str(counts[word]) + " 次");',
      '}',
      'print("JSON：" + json_stringify(counts));'
    ]),

    example('錯誤處理', 'try / catch / throw 與 assert', [
      '// 範例 7：錯誤處理',
      'fn divide(a, b) {',
      '  if (b == 0) { throw "除數不能是 0"; }',
      '  return a / b;',
      '}',
      'print("10 / 4 = " + str(divide(10, 4)));',
      'try {',
      '  print(divide(1, 0));',
      '  print("這一行不會執行");',
      '} catch (e) {',
      '  print("捕捉到錯誤：" + str(e));',
      '}',
      'try {',
      '  let data = json_parse("{這不是 JSON");',
      '  print(data);',
      '} catch (e) {',
      '  print("JSON 解析失敗：" + str(e));',
      '}',
      'try {',
      '  assert(1 + 1 == 3, "數學壞掉了");',
      '} catch (e) {',
      '  print("斷言失敗：" + str(e));',
      '}',
      'print("程式繼續正常執行。");'
    ]),

    example('猜數字', 'random 出題、二分搜尋猜測（不需 input）', [
      '// 範例 8：猜數字（電腦自己猜，自動跑完）',
      '// random(1, 100) 回傳 1 到 100 之間的整數（含兩端）',
      'let secret = random(1, 100);',
      'let lo = 1;',
      'let hi = 100;',
      'let tries = 0;',
      'let found = false;',
      'print("我想了一個 1 到 100 的數字，用二分搜尋來猜……");',
      'while (!found) {',
      '  let guess = int((lo + hi) / 2);',
      '  tries += 1;',
      '  if (guess == secret) {',
      '    print("第 ${tries} 次猜 ${guess}，猜中了！");',
      '    found = true;',
      '  } else if (guess < secret) {',
      '    print("猜 ${guess}，太小了");',
      '    lo = guess + 1;',
      '  } else {',
      '    print("猜 ${guess}，太大了");',
      '    hi = guess - 1;',
      '  }',
      '}',
      'print("總共猜了 ${tries} 次（最多只需要 7 次）");'
    ]),

    example('質數篩法', '埃拉托斯特尼篩法找 100 以內質數', [
      '// 範例 9：質數篩法（Sieve of Eratosthenes）',
      'let limit = 100;',
      'let isPrime = [];',
      'for (let i = 0; i <= limit; i += 1) { push(isPrime, true); }',
      'isPrime[0] = false;',
      'isPrime[1] = false;',
      'for (let p = 2; p ** 2 <= limit; p += 1) {',
      '  if (isPrime[p]) {',
      '    for (let m = p * p; m <= limit; m += p) {',
      '      isPrime[m] = false;',
      '    }',
      '  }',
      '}',
      'let primes = [];',
      'for (let i = 2; i <= limit; i += 1) {',
      '  if (isPrime[i]) { push(primes, i); }',
      '}',
      'let count = len(primes);',
      'print("${limit} 以內的質數有 ${count} 個：");',
      'print(join(primes, ", "));',
      'print("總和 = " + str(sum(primes)));'
    ]),

    example('檔案讀寫', 'read_file / write_file 橋接 VFS（無 VFS 也能跑）', [
      '// 範例 10：檔案讀寫（橋接到 WhiskyBoss OS 虛擬檔案系統）',
      'let path = "/home/user/Documents/kavalan-demo.txt";',
      'try {',
      '  write_file(path, "你好，WhiskyBoss OS！\\n這是 WhiskyBoss Lang 寫入的檔案。\\n");',
      '  print("已寫入 " + path);',
      '  print("檔案存在嗎？" + str(file_exists(path)));',
      '  let content = read_file(path);',
      '  print("讀回的內容：");',
      '  print(content);',
      '  let files = list_dir("/home/user/Documents");',
      '  let total = len(files);',
      '  print("Documents 裡有 ${total} 個項目：");',
      '  for (let f of files) {',
      '    print("- " + f.name + "（" + f.type + "）");',
      '  }',
      '} catch (e) {',
      '  print("檔案系統不可用，略過檔案示範：" + str(e));',
      '}'
    ])
  ];

  /* ---------------- KOS.lang 公開 API 組裝 ----------------
   * lexer / parser / compiler / vm 可能尚未載入（平行開發或 Node 單獨
   * 載入本檔），所有委派都在呼叫時檢查，缺席時回傳 zh-TW 錯誤而非崩潰。
   */

  function normalizeError(e) {
    if (e === null || e === undefined) {
      return { message: '未知錯誤', line: null, col: null, column: null };
    }
    if (typeof e === 'string') {
      return { message: e, line: null, col: null, column: null };
    }
    var line = (typeof e.line === 'number') ? e.line
      : (typeof e.lineNumber === 'number' ? e.lineNumber
        : (typeof e.lineno === 'number' ? e.lineno : null));
    var column = (typeof e.column === 'number') ? e.column
      : (typeof e.col === 'number' ? e.col : null);
    return {
      message: e.message || e.msg || String(e),
      line: line,
      col: column,
      column: column
    };
  }
  function normalizeErrors(list) {
    if (!list) return [];
    if (!Array.isArray(list)) return [normalizeError(list)];
    return list.map(normalizeError);
  }
  function notLoaded(what) {
    return { message: what + '尚未載入', line: null, col: null, column: null };
  }
  function checkSource(src) {
    return typeof src === 'string' ? null
      : { message: '程式碼必須是字串', line: null, col: null, column: null };
  }

  function langTokenize(src) {
    var bad = checkSource(src);
    if (bad) return { tokens: [], errors: [bad] };
    var lexer = KOS.langLexer;
    if (!lexer || typeof lexer.tokenize !== 'function') {
      return { tokens: [], errors: [notLoaded('詞法分析器')] };
    }
    try {
      var r = lexer.tokenize(src);
      return {
        tokens: (r && r.tokens) || [],
        errors: normalizeErrors(r && r.errors)
      };
    } catch (e) {
      return { tokens: [], errors: [normalizeError(e)] };
    }
  }

  function langParse(src) {
    var bad = checkSource(src);
    if (bad) return { ast: null, errors: [bad] };
    var parser = KOS.langParser;
    if (!parser || typeof parser.parse !== 'function') {
      return { ast: null, errors: [notLoaded('語法分析器')] };
    }
    try {
      var r = parser.parse(src);
      return {
        ast: (r && r.ast) || null,
        errors: normalizeErrors(r && r.errors)
      };
    } catch (e) {
      return { ast: null, errors: [normalizeError(e)] };
    }
  }

  function langCompile(src) {
    var bad = checkSource(src);
    if (bad) return { chunk: null, errors: [bad] };
    var compiler = KOS.langCompiler;
    if (!compiler ||
        (typeof compiler.compile !== 'function' &&
         typeof compiler.compileSource !== 'function')) {
      return { chunk: null, errors: [notLoaded('編譯器')] };
    }
    try {
      if (typeof compiler.compileSource === 'function') {
        var r = compiler.compileSource(src);
        return {
          chunk: (r && r.chunk) || null,
          errors: normalizeErrors(r && r.errors)
        };
      }
      var parsed = langParse(src);
      if (parsed.errors.length) return { chunk: null, errors: parsed.errors };
      var compiled = compiler.compile(parsed.ast);
      return {
        chunk: (compiled && compiled.chunk) || null,
        errors: normalizeErrors(compiled && compiled.errors)
      };
    } catch (e) {
      return { chunk: null, errors: [normalizeError(e)] };
    }
  }

  function langDisassemble(chunk) {
    if (!chunk) return '（沒有可反組譯的程式碼）';
    var compiler = KOS.langCompiler;
    if (!compiler || typeof compiler.disassemble !== 'function') {
      return '（反組譯器尚未載入）';
    }
    try {
      return String(compiler.disassemble(chunk));
    } catch (e) {
      return '反組譯失敗：' + normalizeError(e).message;
    }
  }

  function langCreateVM(opts) {
    var vmModule = KOS.langVM;
    if (!vmModule || typeof vmModule.createVM !== 'function') {
      throw new Error('WhiskyBoss 虛擬機尚未載入');
    }
    var vm = vmModule.createVM(opts || {});
    /* 約定上 createVM 會自動 install 標準函式庫；若沒有，這裡補上。 */
    if (vm && vm.globals && typeof vm.globals === 'object' &&
        !vm.globals.print) {
      try { install(vm); } catch (e) { /* 補裝失敗不遮蔽原本的 vm */ }
    }
    return vm;
  }

  function normalizeOutput(lines) {
    var out = [];
    (lines || []).forEach(function (entry) {
      var s = String(entry);
      if (s.endsWith('\n')) s = s.slice(0, -1);
      s.split('\n').forEach(function (line) { out.push(line); });
    });
    return out;
  }

  function extractStats(vm) {
    var stats = { steps: 0, gcRuns: 0, heapObjects: 0 };
    if (!vm) return stats;
    var raw = null;
    try {
      if (typeof vm.stats === 'function') raw = vm.stats();
    } catch (e) { raw = null; }
    if (raw && typeof raw === 'object') {
      if (typeof raw.steps === 'number') stats.steps = raw.steps;
      else if (typeof raw.stepCount === 'number') stats.steps = raw.stepCount;
      if (typeof raw.gcRuns === 'number') stats.gcRuns = raw.gcRuns;
      else if (raw.gc && typeof raw.gc.runs === 'number') stats.gcRuns = raw.gc.runs;
      else if (typeof raw.gcCount === 'number') stats.gcRuns = raw.gcCount;
      if (typeof raw.heapObjects === 'number') stats.heapObjects = raw.heapObjects;
      else if (raw.heap && typeof raw.heap.objects === 'number') {
        stats.heapObjects = raw.heap.objects;
      } else if (typeof raw.objects === 'number') stats.heapObjects = raw.objects;
    }
    if (!stats.heapObjects && typeof vm.state === 'function') {
      try {
        var st = vm.state();
        if (st && st.heap && typeof st.heap.objects === 'number') {
          stats.heapObjects = st.heap.objects;
        }
      } catch (e) { /* 統計只是輔助資訊，失敗就維持 0 */ }
    }
    return stats;
  }

  /* 一次跑完整支程式：編譯錯誤直接回報第一個錯誤；
     執行期錯誤保留已輸出的內容。opts: {print, input, maxSteps, args, gcThreshold} */
  function langRun(src, opts) {
    opts = opts || {};
    var compiled = langCompile(src);
    if (compiled.errors.length || !compiled.chunk) {
      return {
        ok: false,
        output: [],
        error: compiled.errors[0] || { message: '編譯失敗', line: null, col: null, column: null },
        value: undefined,
        stats: { steps: 0, gcRuns: 0, heapObjects: 0 }
      };
    }

    var collected = [];
    var userPrint = typeof opts.print === 'function' ? opts.print : null;
    var vmOpts = {
      print: function (line) {
        collected.push(String(line));
        if (userPrint) {
          try { userPrint(line); } catch (e) { /* 使用者回呼錯誤不中斷 VM */ }
        }
      },
      input: opts.input,
      maxSteps: opts.maxSteps,
      args: opts.args,
      gcThreshold: opts.gcThreshold
    };

    var vm;
    try {
      vm = langCreateVM(vmOpts);
    } catch (e) {
      return {
        ok: false, output: [], error: normalizeError(e),
        value: undefined, stats: { steps: 0, gcRuns: 0, heapObjects: 0 }
      };
    }

    var thrown = null;
    var returned;
    try {
      returned = vm.run(compiled.chunk);
    } catch (e) {
      thrown = e;
    }
    /* 送出 write() 尚未換行的殘餘內容（成功或出錯都要）。
       用 shim 同時寫入 collected 與 vm.output：VM 可能只記錄 output、
       只呼叫 print 回呼、或兩者都做，shim 保證殘餘行在任一來源都存在，
       且不會在同一來源重複。 */
    try {
      if (typeof vm.flushStdlibOutput === 'function') {
        vm.flushStdlibOutput({
          print: function (line) {
            collected.push(String(line));
            if (Array.isArray(vm.output)) {
              try { vm.output.push(String(line)); } catch (e) { /* 唯讀則略過 */ }
            }
            if (userPrint) {
              try { userPrint(line); } catch (e) { /* 同上，不中斷 */ }
            }
          }
        });
      }
    } catch (e) { /* flush 失敗不遮蔽主結果 */ }

    var vmOutput = Array.isArray(vm.output) ? vm.output : [];
    var output = normalizeOutput(vmOutput.length ? vmOutput : collected);

    var error = null;
    if (thrown) error = normalizeError(thrown);
    else if (vm.error) error = normalizeError(vm.error);
    else if (vm.status === 'error') {
      error = { message: '執行失敗', line: null, col: null, column: null };
    } else if (vm.status === 'paused') {
      error = { message: '程式已暫停（中斷點）', line: null, col: null, column: null };
    }

    var resultValue = vm.resultValue !== undefined ? vm.resultValue : returned;
    return {
      ok: !error,
      output: output,
      error: error,
      value: (!error && resultValue !== undefined)
        ? displayValue(resultValue) : undefined,
      stats: extractStats(vm)
    };
  }

  /* ---------------- 對外掛載 ---------------- */

  KOS.langStdlib = {
    install: install,
    examples: examples,
    toKavalan: toKavalan,
    fromKavalan: fromKavalan,
    display: displayValue,
    truthy: truthyValue,
    names: [],
    docs: {}
  };

  /* 用探針 vm 跑一次 install，預先填好 names/docs 供 IDE 自動完成，
     不必等第一台 VM 建立。探針的 natives 不會被呼叫。 */
  install({ globals: {}, output: [], alloc: function (o) { return o; } });

  KOS.lang = {
    tokenize: langTokenize,
    parse: langParse,
    compile: langCompile,
    disassemble: langDisassemble,
    createVM: langCreateVM,
    run: langRun,
    examples: examples
  };
})();
