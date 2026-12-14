var KOS = globalThis.KOS || (globalThis.KOS = {});
// WhiskyBoss Lang virtual machine: explicit stack machine with call frames,
// upvalues, a heap registry with mark-sweep GC, builtin methods, and
// debugger hooks (breakpoints / step / step-over / locals inspection).
// Pure logic, no DOM. Requires lang-compiler.js to be loaded first for
// the opcode table (KOS.langCompiler.OPCODES).
//
// Value representation (shared contract with the stdlib):
//   number/string/bool = JS primitives, nil = null
//   array    {__type:'array', items:[]}
//   map      {__type:'map', entries:{}}        (string keys)
//   instance {__type:'instance', klass, fields:{}}
//   class    {__type:'class', name, methods:{}, superclass}
//   closure  {__type:'closure', chunk, upvalues:[]}
//   native   {__type:'native', name, arity, fn(ctx,args)}  arity -1 = variadic
//   bound    {__type:'bound', receiver, method}
// Truthiness: only false and nil are falsy; 0 and "" are truthy.
(function () {
  'use strict';

  var MAX_FRAMES = 1000;
  var DEFAULT_MAX_STEPS = 5000000;
  var DEFAULT_GC_THRESHOLD = 1024;

  function isHeapObject(v) {
    return v !== null && typeof v === 'object' && typeof v.__type === 'string';
  }

  function typeName(v) {
    if (v === null || v === undefined) return 'nil';
    if (typeof v === 'number') return 'number';
    if (typeof v === 'string') return 'string';
    if (typeof v === 'boolean') return 'bool';
    if (isHeapObject(v)) {
      if (v.__type === 'closure' || v.__type === 'native' ||
          v.__type === 'bound') return 'function';
      return v.__type; // array | map | instance | class
    }
    return typeof v;
  }

  function truthy(v) {
    return v !== false && v !== null && v !== undefined;
  }

  function displayNumber(n) {
    if (Number.isNaN(n)) return 'NaN';
    if (n === Infinity) return 'Infinity';
    if (n === -Infinity) return '-Infinity';
    return String(n); // integers print without a trailing .0
  }

  // Human-readable value rendering. Cycle-safe via a path set and a depth
  // cap; nested strings are quoted, top-level strings print as themselves.
  function display(v) {
    return displayInner(v, new Set(), 0, false);
  }

  function displayInner(v, seen, depth, nested) {
    if (v === null || v === undefined) return 'nil';
    if (typeof v === 'number') return displayNumber(v);
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (typeof v === 'string') return nested ? JSON.stringify(v) : v;
    if (!isHeapObject(v)) return String(v);
    switch (v.__type) {
      case 'array': {
        if (seen.has(v)) return '[...]';
        if (depth >= 8) return '[...]';
        seen.add(v);
        var parts = v.items.map(function (item) {
          return displayInner(item, seen, depth + 1, true);
        });
        seen.delete(v);
        return '[' + parts.join(', ') + ']';
      }
      case 'map': {
        if (seen.has(v)) return '{...}';
        if (depth >= 8) return '{...}';
        seen.add(v);
        var keys = Object.keys(v.entries);
        var entries = keys.map(function (key) {
          var label = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
            ? key : JSON.stringify(key);
          return label + ': ' +
            displayInner(v.entries[key], seen, depth + 1, true);
        });
        seen.delete(v);
        return '{' + entries.join(', ') + '}';
      }
      case 'instance':
        return '<' + (v.klass ? v.klass.name : '?') + ' instance>';
      case 'class':
        return '<class ' + v.name + '>';
      case 'closure':
        return '<fn ' + v.chunk.name + '>';
      case 'native':
        return '<native ' + v.name + '>';
      case 'bound': {
        var m = v.method;
        var name = m.__type === 'closure' ? m.chunk.name : m.name;
        return '<bound method ' + name + '>';
      }
      default:
        return '<' + v.__type + '>';
    }
  }

  function valuesEqual(a, b) {
    // Primitives by value, heap objects by identity, nil == nil.
    // NaN != NaN falls out of ===.
    if (a === undefined) a = null;
    if (b === undefined) b = null;
    return a === b;
  }

  // Catchable WhiskyBoss-level throw: carries the thrown value plus a message
  // and source line for the uncaught-error report.
  function kvThrow(value, message, line) {
    return {
      __kvThrow: true,
      value: value === undefined ? null : value,
      message: message,
      line: line || 1
    };
  }

  function runtimeError(message, line) {
    // Runtime errors are catchable; the catch variable receives the
    // message string.
    return kvThrow(message, message, line);
  }

  function fatalError(message, line) {
    // Not catchable (step limit): catching it would just loop again.
    return { __kvFatal: true, message: message, line: line || 1 };
  }

  function describeType(v) {
    var names = {
      number: '數字', string: '字串', bool: '布林值', nil: 'nil',
      array: '陣列', map: '對映', instance: '物件', 'class': '類別',
      'function': '函數'
    };
    return names[typeName(v)] || typeName(v);
  }

  // ------------------------------------------------------- builtin methods
  // Method implementations live here; the stdlib adds global functions.
  // Each entry: [arity (-1 = variadic), fn(ctx, args)] with the receiver
  // available as ctx.receiver.
  function needArgs(ctx, args, min, max, name) {
    if (args.length < min || (max >= 0 && args.length > max)) {
      var want = min === max ? String(min)
        : (max < 0 ? '至少 ' + min : min + ' 到 ' + max);
      throw runtimeError("方法 '" + name + "' 需要 " + want +
        ' 個引數，但收到 ' + args.length + ' 個', ctx.line);
    }
  }

  function needNumber(ctx, v, name) {
    if (typeof v !== 'number') {
      throw runtimeError("方法 '" + name + "' 的引數必須是數字，但收到" +
        describeType(v), ctx.line);
    }
    return v;
  }

  function needString(ctx, v, name) {
    if (typeof v !== 'string') {
      throw runtimeError("方法 '" + name + "' 的引數必須是字串，但收到" +
        describeType(v), ctx.line);
    }
    return v;
  }

  function makeArray(ctx, items) {
    return ctx.vm.alloc({ __type: 'array', items: items });
  }

  function codePoints(str) {
    return Array.from(str);
  }

  function sliceIndices(length, start, end) {
    var s = start === undefined ? 0 : Math.trunc(start);
    var e = end === undefined ? length : Math.trunc(end);
    if (s < 0) s = Math.max(0, length + s);
    if (e < 0) e = Math.max(0, length + e);
    s = Math.min(s, length);
    e = Math.min(Math.max(e, s), length);
    return [s, e];
  }

  var ARRAY_METHODS = {
    push: [-1, function (ctx, args) {
      for (var i = 0; i < args.length; i++) ctx.receiver.items.push(args[i]);
      return ctx.receiver.items.length;
    }],
    pop: [0, function (ctx) {
      var items = ctx.receiver.items;
      return items.length ? items.pop() : null;
    }],
    shift: [0, function (ctx) {
      var items = ctx.receiver.items;
      return items.length ? items.shift() : null;
    }],
    unshift: [-1, function (ctx, args) {
      ctx.receiver.items.unshift.apply(ctx.receiver.items, args);
      return ctx.receiver.items.length;
    }],
    insert: [2, function (ctx, args) {
      var items = ctx.receiver.items;
      var idx = Math.trunc(needNumber(ctx, args[0], 'insert'));
      if (idx < 0) idx = Math.max(0, items.length + idx);
      idx = Math.min(idx, items.length);
      items.splice(idx, 0, args[1]);
      return ctx.receiver;
    }],
    remove: [1, function (ctx, args) {
      var items = ctx.receiver.items;
      var idx = Math.trunc(needNumber(ctx, args[0], 'remove'));
      if (idx < 0 || idx >= items.length) {
        throw runtimeError('索引超出範圍', ctx.line);
      }
      return items.splice(idx, 1)[0];
    }],
    indexOf: [-1, function (ctx, args) {
      needArgs(ctx, args, 1, 2, 'indexOf');
      var items = ctx.receiver.items;
      var from = args.length > 1
        ? Math.trunc(needNumber(ctx, args[1], 'indexOf')) : 0;
      if (from < 0) from = Math.max(0, items.length + from);
      for (var i = from; i < items.length; i++) {
        if (valuesEqual(items[i], args[0])) return i;
      }
      return -1;
    }],
    includes: [1, function (ctx, args) {
      return ctx.receiver.items.some(function (item) {
        return valuesEqual(item, args[0]);
      });
    }],
    join: [-1, function (ctx, args) {
      needArgs(ctx, args, 0, 1, 'join');
      var sep = args.length ? needString(ctx, args[0], 'join') : ',';
      return ctx.receiver.items.map(function (item) {
        return item === null || item === undefined ? '' : display(item);
      }).join(sep);
    }],
    slice: [-1, function (ctx, args) {
      needArgs(ctx, args, 0, 2, 'slice');
      var items = ctx.receiver.items;
      var range = sliceIndices(items.length,
        args.length > 0 ? needNumber(ctx, args[0], 'slice') : undefined,
        args.length > 1 ? needNumber(ctx, args[1], 'slice') : undefined);
      return makeArray(ctx, items.slice(range[0], range[1]));
    }],
    map: [1, function (ctx, args) {
      var items = ctx.receiver.items;
      var out = makeArray(ctx, []);
      ctx.vm._withTempRoot(out, function () {
        for (var i = 0; i < items.length; i++) {
          out.items.push(ctx.vm.callValue(args[0],
            [items[i], i, ctx.receiver]));
        }
      });
      return out;
    }],
    filter: [1, function (ctx, args) {
      var items = ctx.receiver.items;
      var out = makeArray(ctx, []);
      ctx.vm._withTempRoot(out, function () {
        for (var i = 0; i < items.length; i++) {
          if (truthy(ctx.vm.callValue(args[0],
              [items[i], i, ctx.receiver]))) {
            out.items.push(items[i]);
          }
        }
      });
      return out;
    }],
    reduce: [-1, function (ctx, args) {
      needArgs(ctx, args, 1, 2, 'reduce');
      var items = ctx.receiver.items;
      var acc;
      var start;
      if (args.length > 1) { acc = args[1]; start = 0; }
      else {
        if (items.length === 0) {
          throw runtimeError('不能對空陣列做 reduce 且不給初始值', ctx.line);
        }
        acc = items[0];
        start = 1;
      }
      for (var i = start; i < items.length; i++) {
        acc = ctx.vm.callValue(args[0], [acc, items[i], i, ctx.receiver]);
      }
      return acc;
    }],
    forEach: [1, function (ctx, args) {
      var items = ctx.receiver.items;
      for (var i = 0; i < items.length; i++) {
        ctx.vm.callValue(args[0], [items[i], i, ctx.receiver]);
      }
      return null;
    }],
    sort: [-1, function (ctx, args) {
      needArgs(ctx, args, 0, 1, 'sort');
      var items = ctx.receiver.items;
      if (args.length === 1) {
        var cmp = args[0];
        items.sort(function (a, b) {
          var r = ctx.vm.callValue(cmp, [a, b]);
          if (typeof r !== 'number') {
            throw runtimeError('sort 的比較函數必須回傳數字', ctx.line);
          }
          return r;
        });
      } else {
        items.sort(function (a, b) {
          if (typeof a === 'number' && typeof b === 'number') return a - b;
          var sa = display(a);
          var sb = display(b);
          return sa < sb ? -1 : (sa > sb ? 1 : 0);
        });
      }
      return ctx.receiver;
    }],
    reverse: [0, function (ctx) {
      ctx.receiver.items.reverse();
      return ctx.receiver;
    }],
    len: [0, function (ctx) { return ctx.receiver.items.length; }],
    concat: [-1, function (ctx, args) {
      var out = ctx.receiver.items.slice();
      for (var i = 0; i < args.length; i++) {
        if (isHeapObject(args[i]) && args[i].__type === 'array') {
          out = out.concat(args[i].items);
        } else {
          out.push(args[i]);
        }
      }
      return makeArray(ctx, out);
    }],
    fill: [-1, function (ctx, args) {
      needArgs(ctx, args, 1, 3, 'fill');
      var items = ctx.receiver.items;
      var range = sliceIndices(items.length,
        args.length > 1 ? needNumber(ctx, args[1], 'fill') : undefined,
        args.length > 2 ? needNumber(ctx, args[2], 'fill') : undefined);
      for (var i = range[0]; i < range[1]; i++) items[i] = args[0];
      return ctx.receiver;
    }],
    find: [1, function (ctx, args) {
      var items = ctx.receiver.items;
      for (var i = 0; i < items.length; i++) {
        if (truthy(ctx.vm.callValue(args[0], [items[i], i, ctx.receiver]))) {
          return items[i];
        }
      }
      return null;
    }],
    some: [1, function (ctx, args) {
      var items = ctx.receiver.items;
      for (var i = 0; i < items.length; i++) {
        if (truthy(ctx.vm.callValue(args[0], [items[i], i, ctx.receiver]))) {
          return true;
        }
      }
      return false;
    }],
    every: [1, function (ctx, args) {
      var items = ctx.receiver.items;
      for (var i = 0; i < items.length; i++) {
        if (!truthy(ctx.vm.callValue(args[0], [items[i], i, ctx.receiver]))) {
          return false;
        }
      }
      return true;
    }],
    toString: [0, function (ctx) { return display(ctx.receiver); }]
  };
  ARRAY_METHODS.append = ARRAY_METHODS.push;
  ARRAY_METHODS.contains = ARRAY_METHODS.includes;
  ARRAY_METHODS.removeAt = ARRAY_METHODS.remove;

  var STRING_METHODS = {
    len: [0, function (ctx) { return codePoints(ctx.receiver).length; }],
    upper: [0, function (ctx) { return ctx.receiver.toUpperCase(); }],
    lower: [0, function (ctx) { return ctx.receiver.toLowerCase(); }],
    trim: [0, function (ctx) { return ctx.receiver.trim(); }],
    split: [-1, function (ctx, args) {
      needArgs(ctx, args, 0, 1, 'split');
      if (args.length === 0) return makeArray(ctx, codePoints(ctx.receiver));
      var sep = needString(ctx, args[0], 'split');
      if (sep === '') return makeArray(ctx, codePoints(ctx.receiver));
      return makeArray(ctx, ctx.receiver.split(sep));
    }],
    replace: [2, function (ctx, args) {
      var from = needString(ctx, args[0], 'replace');
      var to = needString(ctx, args[1], 'replace');
      if (from === '') return ctx.receiver;
      return ctx.receiver.split(from).join(to);
    }],
    includes: [1, function (ctx, args) {
      return ctx.receiver.indexOf(needString(ctx, args[0], 'includes')) !== -1;
    }],
    startsWith: [1, function (ctx, args) {
      return ctx.receiver.startsWith(needString(ctx, args[0], 'startsWith'));
    }],
    endsWith: [1, function (ctx, args) {
      return ctx.receiver.endsWith(needString(ctx, args[0], 'endsWith'));
    }],
    slice: [-1, function (ctx, args) {
      needArgs(ctx, args, 0, 2, 'slice');
      var chars = codePoints(ctx.receiver);
      var range = sliceIndices(chars.length,
        args.length > 0 ? needNumber(ctx, args[0], 'slice') : undefined,
        args.length > 1 ? needNumber(ctx, args[1], 'slice') : undefined);
      return chars.slice(range[0], range[1]).join('');
    }],
    repeat: [1, function (ctx, args) {
      var n = Math.trunc(needNumber(ctx, args[0], 'repeat'));
      if (n < 0) throw runtimeError('repeat 的次數不能是負數', ctx.line);
      if (n * ctx.receiver.length > 1000000) {
        throw runtimeError('repeat 的結果太長', ctx.line);
      }
      return ctx.receiver.repeat(n);
    }],
    charAt: [1, function (ctx, args) {
      var chars = codePoints(ctx.receiver);
      var idx = Math.trunc(needNumber(ctx, args[0], 'charAt'));
      if (idx < 0 || idx >= chars.length) return '';
      return chars[idx];
    }],
    indexOf: [-1, function (ctx, args) {
      needArgs(ctx, args, 1, 2, 'indexOf');
      var needle = needString(ctx, args[0], 'indexOf');
      var from = args.length > 1
        ? Math.trunc(needNumber(ctx, args[1], 'indexOf')) : 0;
      // Report the index in code points to match [] indexing.
      var chars = codePoints(ctx.receiver);
      var hay = chars.slice(Math.max(0, from)).join('');
      var found = hay.indexOf(needle);
      if (found === -1) return -1;
      return Math.max(0, from) + codePoints(hay.slice(0, found)).length;
    }],
    padStart: [-1, function (ctx, args) {
      needArgs(ctx, args, 1, 2, 'padStart');
      var width = Math.trunc(needNumber(ctx, args[0], 'padStart'));
      var pad = args.length > 1 ? needString(ctx, args[1], 'padStart') : ' ';
      return ctx.receiver.padStart(width, pad);
    }],
    padEnd: [-1, function (ctx, args) {
      needArgs(ctx, args, 1, 2, 'padEnd');
      var width = Math.trunc(needNumber(ctx, args[0], 'padEnd'));
      var pad = args.length > 1 ? needString(ctx, args[1], 'padEnd') : ' ';
      return ctx.receiver.padEnd(width, pad);
    }],
    toString: [0, function (ctx) { return ctx.receiver; }]
  };
  STRING_METHODS.contains = STRING_METHODS.includes;

  var MAP_METHODS = {
    keys: [0, function (ctx) {
      return makeArray(ctx, Object.keys(ctx.receiver.entries));
    }],
    values: [0, function (ctx) {
      var entries = ctx.receiver.entries;
      return makeArray(ctx, Object.keys(entries).map(function (k) {
        return entries[k];
      }));
    }],
    entries: [0, function (ctx) {
      var entries = ctx.receiver.entries;
      var out = makeArray(ctx, []);
      Object.keys(entries).forEach(function (k) {
        out.items.push(makeArray(ctx, [k, entries[k]]));
      });
      return out;
    }],
    has: [1, function (ctx, args) {
      return Object.prototype.hasOwnProperty.call(
        ctx.receiver.entries, String(args[0]));
    }],
    get: [-1, function (ctx, args) {
      needArgs(ctx, args, 1, 2, 'get');
      var key = String(args[0]);
      if (Object.prototype.hasOwnProperty.call(ctx.receiver.entries, key)) {
        return ctx.receiver.entries[key];
      }
      return args.length > 1 ? args[1] : null;
    }],
    set: [2, function (ctx, args) {
      ctx.receiver.entries[String(args[0])] = args[1];
      return ctx.receiver;
    }],
    delete: [1, function (ctx, args) {
      var key = String(args[0]);
      var had = Object.prototype.hasOwnProperty.call(
        ctx.receiver.entries, key);
      delete ctx.receiver.entries[key];
      return had;
    }],
    clear: [0, function (ctx) {
      ctx.receiver.entries = Object.create(null);
      return ctx.receiver;
    }],
    len: [0, function (ctx) {
      return Object.keys(ctx.receiver.entries).length;
    }],
    toString: [0, function (ctx) { return display(ctx.receiver); }]
  };
  MAP_METHODS.remove = MAP_METHODS.delete;
  MAP_METHODS.contains = MAP_METHODS.has;

  // ------------------------------------------------------------------- VM
  function createVM(opts) {
    opts = opts || {};
    if (!KOS.langCompiler || !KOS.langCompiler.OPCODES) {
      throw new Error('WhiskyBoss VM 需要先載入 lang-compiler.js（找不到 KOS.langCompiler.OPCODES）');
    }
    var OP = KOS.langCompiler.OPCODES;

    var vm = {
      status: 'ready', // ready | paused | done | error
      output: [],
      error: null,
      resultValue: null,
      globals: Object.create(null),
      breakpoints: new Set(),
      args: Array.isArray(opts.args) ? opts.args.slice() : [],
      maxSteps: opts.maxSteps || DEFAULT_MAX_STEPS,
      gcThreshold: opts.gcThreshold !== undefined
        ? opts.gcThreshold : DEFAULT_GC_THRESHOLD,
      heapSet: new Set()
    };

    var stack = [];
    var frames = [];   // {closure, chunk, ip, slotStart, line, isInit}
    var handlers = []; // {frameIndex, ip, stackHeight}
    var openUpvalues = []; // sorted by descending stack location
    var tempRoots = [];
    var builtinCache = Object.create(null);
    var steps = 0;
    var totalAllocated = 0;
    var totalCollected = 0;
    var gcRuns = 0;
    var allocationsSinceGC = 0;
    var gcPending = false;
    var pauseRequested = false;
    var lastBreakpointLine = null;
    var execDepth = 0;

    vm.print = function (line) {
      var text = String(line);
      vm.output.push(text);
      if (typeof opts.print === 'function') opts.print(text);
    };
    vm.input = function (prompt) {
      if (typeof opts.input === 'function') {
        var answer = opts.input(prompt === undefined ? '' : String(prompt));
        return answer === undefined ? null : answer;
      }
      return null;
    };

    // ------------------------------------------------------------ heap/GC
    vm.alloc = function (obj) {
      if (isHeapObject(obj)) {
        vm.heapSet.add(obj);
        totalAllocated++;
        allocationsSinceGC++;
        if (allocationsSinceGC > vm.gcThreshold) gcPending = true;
      }
      return obj;
    };

    // Keeps a JS-side value reachable across nested calls (callbacks) that
    // may trigger GC while the value is not yet on the VM stack.
    vm._withTempRoot = function (value, fn) {
      tempRoots.push(value);
      try {
        return fn();
      } finally {
        tempRoots.pop();
      }
    };

    function markValue(root, marked, work) {
      if (isHeapObject(root) && !marked.has(root)) work.push(root);
    }

    vm.collectGarbage = function () {
      gcRuns++;
      allocationsSinceGC = 0;
      gcPending = false;
      var marked = new Set();
      var work = [];
      var i;
      for (i = 0; i < stack.length; i++) markValue(stack[i], marked, work);
      var globalNames = Object.keys(vm.globals);
      for (i = 0; i < globalNames.length; i++) {
        markValue(vm.globals[globalNames[i]], marked, work);
      }
      for (i = 0; i < frames.length; i++) {
        markValue(frames[i].closure, marked, work);
      }
      for (i = 0; i < openUpvalues.length; i++) {
        // Open upvalues point into the stack (already rooted); a closed
        // value is reached through its closure, but root it anyway.
        if (openUpvalues[i].location < 0) {
          markValue(openUpvalues[i].closed, marked, work);
        }
      }
      for (i = 0; i < tempRoots.length; i++) {
        markValue(tempRoots[i], marked, work);
      }
      var builtinNames = Object.keys(builtinCache);
      for (i = 0; i < builtinNames.length; i++) {
        markValue(builtinCache[builtinNames[i]], marked, work);
      }
      markValue(vm.resultValue, marked, work);
      if (vm.error) markValue(vm.error.value, marked, work);

      while (work.length > 0) {
        var obj = work.pop();
        if (!isHeapObject(obj) || marked.has(obj)) continue;
        marked.add(obj);
        var j;
        if (obj.__type === 'array') {
          for (j = 0; j < obj.items.length; j++) {
            markValue(obj.items[j], marked, work);
          }
        } else if (obj.__type === 'map') {
          var keys = Object.keys(obj.entries);
          for (j = 0; j < keys.length; j++) {
            markValue(obj.entries[keys[j]], marked, work);
          }
        } else if (obj.__type === 'instance') {
          markValue(obj.klass, marked, work);
          var fields = Object.keys(obj.fields);
          for (j = 0; j < fields.length; j++) {
            markValue(obj.fields[fields[j]], marked, work);
          }
        } else if (obj.__type === 'class') {
          markValue(obj.superclass, marked, work);
          var methods = Object.keys(obj.methods);
          for (j = 0; j < methods.length; j++) {
            markValue(obj.methods[methods[j]], marked, work);
          }
        } else if (obj.__type === 'closure') {
          for (j = 0; j < obj.upvalues.length; j++) {
            var uv = obj.upvalues[j];
            if (uv.location >= 0) markValue(stack[uv.location], marked, work);
            else markValue(uv.closed, marked, work);
          }
        } else if (obj.__type === 'bound') {
          markValue(obj.receiver, marked, work);
          markValue(obj.method, marked, work);
        }
        // native: no outgoing references
      }

      var collected = 0;
      vm.heapSet.forEach(function (obj) {
        if (!marked.has(obj)) {
          vm.heapSet.delete(obj);
          collected++;
        }
      });
      totalCollected += collected;
      return collected;
    };

    // ------------------------------------------------------------- upvalues
    function captureUpvalue(location) {
      // openUpvalues is kept sorted by descending location so captures
      // of the same slot share one upvalue object.
      var insertAt = openUpvalues.length;
      for (var i = 0; i < openUpvalues.length; i++) {
        if (openUpvalues[i].location === location) return openUpvalues[i];
        if (openUpvalues[i].location < location) { insertAt = i; break; }
      }
      var created = { location: location, closed: null };
      openUpvalues.splice(insertAt, 0, created);
      return created;
    }

    function closeUpvaluesFrom(height) {
      for (var i = openUpvalues.length - 1; i >= 0; i--) {
        var uv = openUpvalues[i];
        if (uv.location >= height) {
          uv.closed = stack[uv.location];
          uv.location = -1;
          openUpvalues.splice(i, 1);
        }
      }
    }

    // -------------------------------------------------------- property access
    function builtinNative(kind, name) {
      var table = kind === 'array' ? ARRAY_METHODS
        : kind === 'string' ? STRING_METHODS : MAP_METHODS;
      var entry = table[name];
      if (!entry) return null;
      var key = kind + ':' + name;
      if (!builtinCache[key]) {
        builtinCache[key] = vm.alloc({
          __type: 'native', name: name, arity: entry[0], fn: entry[1]
        });
      }
      return builtinCache[key];
    }

    function findMethod(klass, name) {
      var current = klass;
      while (current) {
        if (Object.prototype.hasOwnProperty.call(current.methods, name)) {
          return current.methods[name];
        }
        current = current.superclass;
      }
      return null;
    }

    function boundMethod(receiver, method) {
      return vm.alloc({ __type: 'bound', receiver: receiver, method: method });
    }

    // Returns {found, value}. Throws on nil/number/bool receivers.
    function getProperty(obj, name, line) {
      if (obj === null || obj === undefined) {
        throw runtimeError("不能讀取 nil 的屬性 '" + name + "'", line);
      }
      if (typeof obj === 'number' || typeof obj === 'boolean') {
        throw runtimeError('不能讀取' + describeType(obj) +
          "的屬性 '" + name + "'", line);
      }
      if (typeof obj === 'string') {
        if (name === 'length') return { found: true, value: codePoints(obj).length };
        var sNative = builtinNative('string', name);
        if (sNative) return { found: true, value: boundMethod(obj, sNative) };
        return { found: false, value: null };
      }
      switch (obj.__type) {
        case 'array': {
          if (name === 'length') return { found: true, value: obj.items.length };
          var aNative = builtinNative('array', name);
          if (aNative) return { found: true, value: boundMethod(obj, aNative) };
          return { found: false, value: null };
        }
        case 'map': {
          if (Object.prototype.hasOwnProperty.call(obj.entries, name)) {
            return { found: true, value: obj.entries[name] };
          }
          if (name === 'size') {
            return { found: true, value: Object.keys(obj.entries).length };
          }
          var mNative = builtinNative('map', name);
          if (mNative) return { found: true, value: boundMethod(obj, mNative) };
          return { found: false, value: null };
        }
        case 'instance': {
          if (Object.prototype.hasOwnProperty.call(obj.fields, name)) {
            return { found: true, value: obj.fields[name] };
          }
          var method = findMethod(obj.klass, name);
          if (method) return { found: true, value: boundMethod(obj, method) };
          if (name === 'toString') {
            var native = vm.alloc({
              __type: 'native', name: 'toString', arity: 0,
              fn: function (ctx) { return display(ctx.receiver); }
            });
            return { found: true, value: boundMethod(obj, native) };
          }
          if (name === 'className') {
            return { found: true, value: obj.klass ? obj.klass.name : null };
          }
          return { found: false, value: null };
        }
        case 'class': {
          if (name === 'name') return { found: true, value: obj.name };
          if (name === 'superclass') return { found: true, value: obj.superclass };
          var classMethod = findMethod(obj, name);
          if (classMethod) return { found: true, value: classMethod };
          return { found: false, value: null };
        }
        case 'closure':
          if (name === 'name') return { found: true, value: obj.chunk.name };
          if (name === 'arity') return { found: true, value: obj.chunk.arity };
          return { found: false, value: null };
        case 'native':
          if (name === 'name') return { found: true, value: obj.name };
          if (name === 'arity') return { found: true, value: obj.arity };
          return { found: false, value: null };
        case 'bound': {
          var inner = obj.method;
          if (name === 'name') {
            return {
              found: true,
              value: inner.__type === 'closure' ? inner.chunk.name : inner.name
            };
          }
          return { found: false, value: null };
        }
        default:
          return { found: false, value: null };
      }
    }

    function setProperty(obj, name, value, line) {
      if (obj === null || obj === undefined) {
        throw runtimeError("不能設定 nil 的屬性 '" + name + "'", line);
      }
      if (typeof obj === 'string') {
        throw runtimeError('字串是不可變的，不能設定屬性', line);
      }
      if (typeof obj === 'number' || typeof obj === 'boolean') {
        throw runtimeError('不能設定' + describeType(obj) + '的屬性', line);
      }
      switch (obj.__type) {
        case 'instance':
          obj.fields[name] = value;
          return;
        case 'map':
          obj.entries[name] = value;
          return;
        case 'array':
          if (name === 'length') {
            if (typeof value !== 'number' || value < 0) {
              throw runtimeError('陣列長度必須是非負數字', line);
            }
            var newLength = Math.trunc(value);
            while (obj.items.length < newLength) obj.items.push(null);
            obj.items.length = newLength;
            return;
          }
          throw runtimeError("不能設定陣列的屬性 '" + name + "'", line);
        default:
          throw runtimeError('不能設定' + describeType(obj) +
            "的屬性 '" + name + "'", line);
      }
    }

    function indexValue(obj, index, line) {
      if (obj === null || obj === undefined) {
        throw runtimeError('不能用索引存取 nil', line);
      }
      if (typeof obj === 'string') {
        if (typeof index !== 'number') {
          throw runtimeError('字串索引必須是數字', line);
        }
        var chars = codePoints(obj);
        var si = Math.trunc(index);
        if (si < 0 || si >= chars.length) {
          throw runtimeError('索引超出範圍', line);
        }
        return chars[si];
      }
      if (typeof obj === 'number' || typeof obj === 'boolean') {
        throw runtimeError('不能用索引存取' + describeType(obj), line);
      }
      switch (obj.__type) {
        case 'array': {
          if (typeof index !== 'number') {
            throw runtimeError('陣列索引必須是數字', line);
          }
          var ai = Math.trunc(index);
          if (ai < 0 || ai >= obj.items.length) {
            throw runtimeError('索引超出範圍', line);
          }
          return obj.items[ai];
        }
        case 'map': {
          var key = typeof index === 'string' ? index : display(index);
          return Object.prototype.hasOwnProperty.call(obj.entries, key)
            ? obj.entries[key] : null;
        }
        case 'instance': {
          if (typeof index !== 'string') {
            throw runtimeError('物件索引必須是字串', line);
          }
          var prop = getProperty(obj, index, line);
          return prop.found ? prop.value : null;
        }
        default:
          throw runtimeError('不能用索引存取' + describeType(obj), line);
      }
    }

    function setIndexValue(obj, index, value, line) {
      if (obj === null || obj === undefined) {
        throw runtimeError('不能用索引存取 nil', line);
      }
      if (typeof obj === 'string') {
        throw runtimeError('字串是不可變的，不能用索引指派', line);
      }
      if (!isHeapObject(obj)) {
        throw runtimeError('不能用索引存取' + describeType(obj), line);
      }
      switch (obj.__type) {
        case 'array': {
          if (typeof index !== 'number') {
            throw runtimeError('陣列索引必須是數字', line);
          }
          var ai = Math.trunc(index);
          if (ai < 0 || ai > obj.items.length) {
            throw runtimeError('索引超出範圍', line);
          }
          if (ai === obj.items.length) obj.items.push(value);
          else obj.items[ai] = value;
          return;
        }
        case 'map': {
          var key = typeof index === 'string' ? index : display(index);
          obj.entries[key] = value;
          return;
        }
        case 'instance': {
          if (typeof index !== 'string') {
            throw runtimeError('物件索引必須是字串', line);
          }
          obj.fields[index] = value;
          return;
        }
        default:
          throw runtimeError('不能用索引存取' + describeType(obj), line);
      }
    }

    // ---------------------------------------------------------------- calls
    function currentLine() {
      var frame = frames[frames.length - 1];
      return frame ? frame.line : 1;
    }

    function makeContext(receiver, line) {
      return {
        vm: vm,
        print: vm.print,
        input: vm.input,
        line: line,
        args: vm.args,
        receiver: receiver === undefined ? null : receiver,
        display: display,
        truthy: truthy,
        callValue: function (callee, args, recv) {
          return vm.callValue(callee, args, recv);
        },
        error: function (message) {
          throw runtimeError(String(message), line);
        }
      };
    }

    function checkArity(name, arity, argc, line) {
      if (arity >= 0 && argc !== arity) {
        throw runtimeError("函數 '" + name + "' 需要 " + arity +
          ' 個引數，但收到 ' + argc + ' 個', line);
      }
    }

    function pushFrame(closure, slotStart, isInit, line) {
      if (frames.length >= MAX_FRAMES) {
        throw runtimeError('呼叫堆疊過深（遞迴太深）', line);
      }
      frames.push({
        closure: closure,
        chunk: closure.chunk,
        ip: 0,
        slotStart: slotStart,
        line: closure.chunk.lines[0] || line || 1,
        isInit: !!isInit
      });
    }

    // Stack layout on entry: [..., slot0Candidate, arg1..argN] where the
    // candidate slot is at slotStart. For a closure it becomes slot 0
    // (receiver, or the function itself); for a native/class the slots
    // are consumed and a single result is pushed. Returns 'frame' when a
    // new frame was pushed (caller keeps executing) or 'value' when the
    // result is already on the stack.
    function callFromStack(callee, argc, slotStart, receiver, line) {
      if (!isHeapObject(callee)) {
        throw runtimeError('只能呼叫函數或類別，但收到' +
          describeType(callee), line);
      }
      if (callee.__type === 'bound') {
        return callFromStack(callee.method, argc, slotStart,
          callee.receiver, line);
      }
      if (callee.__type === 'closure') {
        checkArity(callee.chunk.name, callee.chunk.arity, argc, line);
        stack[slotStart] = receiver === undefined ? callee : receiver;
        pushFrame(callee, slotStart, false, line);
        return 'frame';
      }
      if (callee.__type === 'native') {
        checkArity(callee.name, callee.arity, argc, line);
        var args = stack.slice(slotStart + 1, slotStart + 1 + argc);
        stack.length = slotStart;
        var result;
        tempRoots.push(callee);
        tempRoots.push(receiver === undefined ? null : receiver);
        for (var i = 0; i < args.length; i++) tempRoots.push(args[i]);
        try {
          result = callee.fn(makeContext(receiver, line), args);
        } catch (e) {
          if (e && (e.__kvThrow || e.__kvFatal)) throw e;
          throw runtimeError(e && e.message ? String(e.message)
            : '原生函數發生錯誤', line);
        } finally {
          tempRoots.length -= (2 + args.length);
        }
        stack.push(result === undefined ? null : result);
        return 'value';
      }
      if (callee.__type === 'class') {
        // Calling a class constructs an instance (same as `new`).
        var instance = vm.alloc({
          __type: 'instance', klass: callee, fields: Object.create(null)
        });
        var init = findMethod(callee, 'init');
        if (!init) {
          if (argc !== 0) {
            throw runtimeError("類別 '" + callee.name +
              "' 沒有 init，不能傳入引數", line);
          }
          stack.length = slotStart;
          stack.push(instance);
          return 'value';
        }
        checkArity('init', init.chunk.arity, argc, line);
        stack[slotStart] = instance;
        pushFrame(init, slotStart, true, line);
        return 'frame';
      }
      throw runtimeError('只能呼叫函數或類別，但收到' +
        describeType(callee), line);
    }

    // Re-entrant call used by natives (map/filter/sort callbacks, stdlib).
    // Runs the loop until the pushed frame returns; breakpoints are not
    // honoured inside callbacks, but the step limit still applies.
    vm.callValue = function (callee, args, receiver) {
      args = (args || []).slice();
      // Callback-style invocation is arity-flexible (like JS): builtin
      // map/filter pass (item, index, array), but a one-parameter
      // callback should still work. Extra args are dropped, missing
      // ones become nil. Direct CALL instructions remain strict.
      var target = callee;
      while (isHeapObject(target) && target.__type === 'bound') {
        target = target.method;
      }
      var wanted = -1;
      if (isHeapObject(target) && target.__type === 'closure') {
        wanted = target.chunk.arity;
      } else if (isHeapObject(target) && target.__type === 'native') {
        wanted = target.arity;
      } else if (isHeapObject(target) && target.__type === 'class') {
        var initMethod = findMethod(target, 'init');
        wanted = initMethod ? initMethod.chunk.arity : 0;
      }
      if (wanted >= 0) {
        if (args.length > wanted) args.length = wanted;
        while (args.length < wanted) args.push(null);
      }
      var slotStart = stack.length;
      stack.push(callee);
      for (var i = 0; i < args.length; i++) stack.push(args[i]);
      var line = currentLine();
      var outcome;
      try {
        outcome = callFromStack(callee, args.length, slotStart,
          receiver === undefined ? callee : receiver, line);
      } catch (e) {
        stack.length = slotStart;
        throw e;
      }
      if (outcome === 'value') {
        return stack.pop();
      }
      var stopDepth = frames.length - 1;
      var result = executeLoop({
        mode: 'run', stopDepth: stopDepth, ignoreBreakpoints: true
      });
      if (result.status === 'error') {
        // executeLoop records uncaught errors; rethrow as a catchable
        // throw so an enclosing try in the caller can still handle it.
        var err = vm.error || { message: '未知錯誤', line: line };
        throw kvThrow(err.value !== undefined ? err.value : err.message,
          err.message, err.line);
      }
      return result.value === undefined ? null : result.value;
    };

    // ----------------------------------------------------------- arithmetic
    function binaryOp(op, a, b, line) {
      if (op === OP.ADD) {
        if (typeof a === 'string' || typeof b === 'string') {
          return display(a) + display(b);
        }
        if (typeof a === 'number' && typeof b === 'number') return a + b;
        throw runtimeError('運算子 + 不能用在' + describeType(a) +
          '和' + describeType(b) + '上', line);
      }
      if (op === OP.EQ) return valuesEqual(a, b);
      if (op === OP.NEQ) return !valuesEqual(a, b);
      if (op === OP.LT || op === OP.LTE || op === OP.GT || op === OP.GTE) {
        var comparable = (typeof a === 'number' && typeof b === 'number') ||
          (typeof a === 'string' && typeof b === 'string');
        if (!comparable) {
          throw runtimeError('比較運算子不能用在' + describeType(a) +
            '和' + describeType(b) + '上', line);
        }
        if (op === OP.LT) return a < b;
        if (op === OP.LTE) return a <= b;
        if (op === OP.GT) return a > b;
        return a >= b;
      }
      if (typeof a !== 'number' || typeof b !== 'number') {
        var symbol = op === OP.SUB ? '-' : op === OP.MUL ? '*'
          : op === OP.DIV ? '/' : op === OP.MOD ? '%' : '**';
        throw runtimeError('運算子 ' + symbol + ' 只能用在數字上，但收到' +
          describeType(a) + '和' + describeType(b), line);
      }
      switch (op) {
        case OP.SUB: return a - b;
        case OP.MUL: return a * b;
        case OP.DIV:
          if (b === 0) throw runtimeError('除以零', line);
          return a / b;
        case OP.MOD:
          if (b === 0) throw runtimeError('除以零', line);
          return a % b;
        case OP.POW: return Math.pow(a, b);
        default:
          throw runtimeError('未知的運算子', line);
      }
    }

    function iterableItems(value, line) {
      if (isHeapObject(value) && value.__type === 'array') return value;
      if (typeof value === 'string') {
        return vm.alloc({ __type: 'array', items: codePoints(value) });
      }
      if (isHeapObject(value) && value.__type === 'map') {
        return vm.alloc({
          __type: 'array', items: Object.keys(value.entries)
        });
      }
      throw runtimeError('for-of 只能迭代陣列、字串或對映，但收到' +
        describeType(value), line);
    }

    // Unwinds to the innermost handler at or above minFrameIndex.
    // Returns true when a handler caught the throw.
    function unwindToHandler(thrown, minFrameIndex) {
      while (handlers.length > 0) {
        var handler = handlers[handlers.length - 1];
        if (handler.frameIndex < minFrameIndex) return false;
        handlers.pop();
        // Close upvalues pointing at slots that are about to vanish.
        closeUpvaluesFrom(handler.stackHeight);
        frames.length = handler.frameIndex + 1;
        stack.length = handler.stackHeight;
        stack.push(thrown.value);
        var frame = frames[frames.length - 1];
        frame.ip = handler.ip;
        frame.line = thrown.line;
        return true;
      }
      return false;
    }

    function recordError(message, line, value) {
      vm.status = 'error';
      vm.error = { message: message, line: line || 1, value: value };
    }

    // --------------------------------------------------------- execute loop
    // Explicit state machine over the frames array: WhiskyBoss calls never
    // recurse on the JS stack (except through native callbacks, which
    // re-enter via callValue). Options:
    //   mode: 'run' | 'step' | 'stepOver'
    //   stopDepth: return when frames drop to this depth
    //   ignoreBreakpoints, skipFirstBreakpoint
    function executeLoop(options) {
      var mode = options.mode || 'run';
      var stopDepth = options.stopDepth || 0;
      var initialDepth = frames.length;
      var initialLine = frames.length ? frames[frames.length - 1].line : 1;
      var executed = 0;
      var skipBreakpoint = !!options.skipFirstBreakpoint;
      execDepth++;
      try {
        for (;;) {
          try {
            while (frames.length > stopDepth) {
              var frame = frames[frames.length - 1];
              var chunk = frame.chunk;
              if (frame.ip >= chunk.code.length) {
                // Defensive: compiler always ends chunks with RETURN.
                stack.push(null);
                frame.ip = chunk.code.length;
                var done = finishReturn(stopDepth);
                if (done !== undefined) return done;
                continue;
              }
              var instrLine = chunk.lines[frame.ip] || frame.line;

              if (executed > 0 || mode === 'run') {
                if (pauseRequested && execDepth === 1) {
                  pauseRequested = false;
                  vm.status = 'paused';
                  return { status: 'paused', value: null };
                }
                if (!options.ignoreBreakpoints &&
                    vm.breakpoints.has(instrLine) &&
                    !(mode !== 'run' && instrLine === initialLine &&
                      frames.length <= initialDepth)) {
                  if (skipBreakpoint && executed === 0) {
                    // Resuming/stepping off a breakpoint line.
                  } else if (instrLine !== lastBreakpointLine) {
                    lastBreakpointLine = instrLine;
                    frame.line = instrLine;
                    vm.status = 'paused';
                    return { status: 'paused', value: null };
                  }
                }
                if (!vm.breakpoints.has(instrLine)) {
                  lastBreakpointLine = null;
                }
                if (executed > 0 && mode === 'step' &&
                    instrLine !== initialLine) {
                  frame.line = instrLine;
                  vm.status = 'paused';
                  return { status: 'paused', value: null };
                }
                if (executed > 0 && mode === 'stepOver' &&
                    frames.length <= initialDepth &&
                    instrLine !== initialLine) {
                  frame.line = instrLine;
                  vm.status = 'paused';
                  return { status: 'paused', value: null };
                }
              }
              if (gcPending) vm.collectGarbage();
              if (steps >= vm.maxSteps) {
                throw fatalError('執行步數超過上限（可能有無窮迴圈）',
                  instrLine);
              }

              var op = chunk.code[frame.ip++];
              frame.line = instrLine;
              steps++;
              executed++;
              var returned = dispatch(op, frame, instrLine, stopDepth);
              if (returned !== undefined) return returned;
            }
            return { status: 'done', value: vm.resultValue };
          } catch (e) {
            if (e && e.__kvThrow) {
              if (unwindToHandler(e, stopDepth)) {
                // Caught: keep executing at the handler. A step that was
                // interrupted by a throw pauses at the catch line.
                if (mode !== 'run') {
                  vm.status = 'paused';
                  return { status: 'paused', value: null };
                }
                continue;
              }
              if (stopDepth > 0) throw e; // handler lives in an outer loop
              recordError(e.message, e.line, e.value);
              return { status: 'error', value: null };
            }
            if (e && e.__kvFatal) {
              if (stopDepth > 0) throw e;
              recordError(e.message, e.line, e.message);
              return { status: 'error', value: null };
            }
            // Unexpected JS error: surface it as a VM error instead of
            // crashing the host page.
            if (stopDepth > 0) throw e;
            recordError(e && e.message ? String(e.message) : '未知錯誤',
              currentLine(), e && e.message ? String(e.message) : null);
            return { status: 'error', value: null };
          }
        }
      } finally {
        execDepth--;
      }
    }

    // Pops the top frame with the result on top of the stack. Returns a
    // loop result when the stop depth is reached, else undefined.
    function finishReturn(stopDepth) {
      var result = stack.pop();
      var frame = frames.pop();
      closeUpvaluesFrom(frame.slotStart);
      // Discard any handlers belonging to the returning frame.
      while (handlers.length > 0 &&
          handlers[handlers.length - 1].frameIndex >= frames.length) {
        handlers.pop();
      }
      stack.length = frame.slotStart;
      if (frames.length <= stopDepth) {
        return { status: 'done', value: result === undefined ? null : result };
      }
      stack.push(result === undefined ? null : result);
      return undefined;
    }

    function readOperand(frame) {
      return frame.chunk.code[frame.ip++];
    }

    // Executes one instruction. Returns a loop result object only when a
    // RETURN drops the frame count to stopDepth.
    function dispatch(op, frame, line, stopDepth) {
      var chunk = frame.chunk;
      var a;
      var b;
      switch (op) {
        case OP.CONST:
          stack.push(chunk.constants[readOperand(frame)]);
          return undefined;
        case OP.NIL:
          stack.push(null);
          return undefined;
        case OP.TRUE:
          stack.push(true);
          return undefined;
        case OP.FALSE:
          stack.push(false);
          return undefined;
        case OP.POP:
          stack.pop();
          return undefined;
        case OP.DUP:
          stack.push(stack[stack.length - 1]);
          return undefined;
        case OP.SWAP: {
          var top = stack[stack.length - 1];
          stack[stack.length - 1] = stack[stack.length - 2];
          stack[stack.length - 2] = top;
          return undefined;
        }
        case OP.ROT3: {
          // a b c -> b c a
          var c3 = stack[stack.length - 1];
          var b3 = stack[stack.length - 2];
          var a3 = stack[stack.length - 3];
          stack[stack.length - 3] = b3;
          stack[stack.length - 2] = c3;
          stack[stack.length - 1] = a3;
          return undefined;
        }
        case OP.GET_LOCAL:
          stack.push(stack[frame.slotStart + readOperand(frame)]);
          return undefined;
        case OP.SET_LOCAL:
          stack[frame.slotStart + readOperand(frame)] =
            stack[stack.length - 1];
          return undefined;
        case OP.GET_UPVALUE: {
          var uv = frame.closure.upvalues[readOperand(frame)];
          stack.push(uv.location >= 0 ? stack[uv.location] : uv.closed);
          return undefined;
        }
        case OP.SET_UPVALUE: {
          var uv2 = frame.closure.upvalues[readOperand(frame)];
          if (uv2.location >= 0) stack[uv2.location] = stack[stack.length - 1];
          else uv2.closed = stack[stack.length - 1];
          return undefined;
        }
        case OP.GET_GLOBAL: {
          var gName = chunk.constants[readOperand(frame)];
          if (!Object.prototype.hasOwnProperty.call(vm.globals, gName)) {
            throw runtimeError("未定義的變數 '" + gName + "'", line);
          }
          stack.push(vm.globals[gName]);
          return undefined;
        }
        case OP.SET_GLOBAL: {
          var sName = chunk.constants[readOperand(frame)];
          if (!Object.prototype.hasOwnProperty.call(vm.globals, sName)) {
            throw runtimeError("未定義的變數 '" + sName + "'", line);
          }
          vm.globals[sName] = stack[stack.length - 1];
          return undefined;
        }
        case OP.DEFINE_GLOBAL: {
          var dName = chunk.constants[readOperand(frame)];
          vm.globals[dName] = stack.pop();
          return undefined;
        }
        case OP.ADD: case OP.SUB: case OP.MUL: case OP.DIV:
        case OP.MOD: case OP.POW: case OP.EQ: case OP.NEQ:
        case OP.LT: case OP.LTE: case OP.GT: case OP.GTE:
          b = stack.pop();
          a = stack.pop();
          stack.push(binaryOp(op, a, b, line));
          return undefined;
        case OP.NEG: {
          a = stack.pop();
          if (typeof a !== 'number') {
            throw runtimeError('單元運算子 - 只能用在數字上，但收到' +
              describeType(a), line);
          }
          stack.push(-a);
          return undefined;
        }
        case OP.NOT:
          stack.push(!truthy(stack.pop()));
          return undefined;
        case OP.JUMP: {
          var jumpOffset = readOperand(frame);
          frame.ip += jumpOffset;
          return undefined;
        }
        case OP.JUMP_IF_FALSE: {
          var offF = readOperand(frame);
          if (!truthy(stack.pop())) frame.ip += offF;
          return undefined;
        }
        case OP.JUMP_IF_TRUE: {
          var offT = readOperand(frame);
          if (truthy(stack.pop())) frame.ip += offT;
          return undefined;
        }
        case OP.JUMP_IF_FALSE_KEEP: {
          var offFK = readOperand(frame);
          if (!truthy(stack[stack.length - 1])) frame.ip += offFK;
          return undefined;
        }
        case OP.JUMP_IF_TRUE_KEEP: {
          var offTK = readOperand(frame);
          if (truthy(stack[stack.length - 1])) frame.ip += offTK;
          return undefined;
        }
        case OP.CALL: {
          var argc = readOperand(frame);
          var slotStart = stack.length - argc - 1;
          var callee = stack[slotStart];
          callFromStack(callee, argc, slotStart, callee, line);
          return undefined;
        }
        case OP.RETURN:
          return finishReturn(stopDepth);
        case OP.MAKE_CLOSURE: {
          var constIdx = readOperand(frame);
          var fnChunk = chunk.constants[constIdx];
          var upvalues = [];
          for (var i = 0; i < fnChunk.upvalueCount; i++) {
            var isLocal = readOperand(frame);
            var index = readOperand(frame);
            if (isLocal) {
              upvalues.push(captureUpvalue(frame.slotStart + index));
            } else {
              upvalues.push(frame.closure.upvalues[index]);
            }
          }
          stack.push(vm.alloc({
            __type: 'closure', chunk: fnChunk, upvalues: upvalues
          }));
          return undefined;
        }
        case OP.CLOSE_UPVALUE:
          closeUpvaluesFrom(stack.length - 1);
          stack.pop();
          return undefined;
        case OP.BUILD_ARRAY: {
          var count = readOperand(frame);
          var items = stack.splice(stack.length - count, count);
          stack.push(vm.alloc({ __type: 'array', items: items }));
          return undefined;
        }
        case OP.BUILD_MAP: {
          var pairCount = readOperand(frame);
          var entries = Object.create(null);
          var base = stack.length - pairCount * 2;
          for (var p = 0; p < pairCount; p++) {
            entries[String(stack[base + p * 2])] = stack[base + p * 2 + 1];
          }
          stack.length = base;
          stack.push(vm.alloc({ __type: 'map', entries: entries }));
          return undefined;
        }
        case OP.INDEX: {
          var index = stack.pop();
          var obj = stack.pop();
          stack.push(indexValue(obj, index, line));
          return undefined;
        }
        case OP.SET_INDEX: {
          var value = stack[stack.length - 1];
          var idx = stack[stack.length - 2];
          var target = stack[stack.length - 3];
          setIndexValue(target, idx, value, line);
          stack.length -= 2;
          stack[stack.length - 1] = value;
          return undefined;
        }
        case OP.GET_PROP: {
          var propName = chunk.constants[readOperand(frame)];
          var receiver = stack.pop();
          var prop = getProperty(receiver, propName, line);
          stack.push(prop.found ? prop.value : null);
          return undefined;
        }
        case OP.SET_PROP: {
          var setName = chunk.constants[readOperand(frame)];
          var setValue = stack[stack.length - 1];
          var setTarget = stack[stack.length - 2];
          setProperty(setTarget, setName, setValue, line);
          stack.length -= 1;
          stack[stack.length - 1] = setValue;
          return undefined;
        }
        case OP.INVOKE: {
          var invokeName = chunk.constants[readOperand(frame)];
          var invokeArgc = readOperand(frame);
          var invokeSlot = stack.length - invokeArgc - 1;
          var invokeReceiver = stack[invokeSlot];
          var found = getProperty(invokeReceiver, invokeName, line);
          if (!found.found) {
            throw runtimeError(describeType(invokeReceiver) +
              "沒有方法 '" + invokeName + "'", line);
          }
          callFromStack(found.value, invokeArgc, invokeSlot,
            invokeReceiver, line);
          return undefined;
        }
        case OP.INVOKE_SUPER: {
          var superName = chunk.constants[readOperand(frame)];
          var superArgc = readOperand(frame);
          // Stack: superclass, receiver, args...
          var superSlot = stack.length - superArgc - 2;
          var superclass = stack[superSlot];
          var superReceiver = stack[superSlot + 1];
          var superMethod = superclass && superclass.__type === 'class'
            ? findMethod(superclass, superName) : null;
          if (!superMethod && superName === 'init') {
            // super(...) with no superclass initializer: no-op, yields this.
            stack.length = superSlot;
            stack.push(superReceiver);
            return undefined;
          }
          if (!superMethod) {
            throw runtimeError("父類別沒有方法 '" + superName + "'", line);
          }
          // Drop the receiver slot; the superclass slot becomes slot 0.
          stack.splice(superSlot + 1, 1);
          callFromStack(superMethod, superArgc, superSlot,
            superReceiver, line);
          return undefined;
        }
        case OP.CLASS: {
          var className = chunk.constants[readOperand(frame)];
          var superclassValue = stack.pop();
          if (superclassValue !== null &&
              !(isHeapObject(superclassValue) &&
                superclassValue.__type === 'class')) {
            throw runtimeError("類別 '" + className +
              "' 的父類別必須是類別，但收到" +
              describeType(superclassValue), line);
          }
          stack.push(vm.alloc({
            __type: 'class',
            name: className,
            methods: Object.create(null),
            superclass: superclassValue
          }));
          return undefined;
        }
        case OP.METHOD: {
          var methodName = chunk.constants[readOperand(frame)];
          var methodClosure = stack.pop();
          var klass = stack[stack.length - 1];
          if (!isHeapObject(klass) || klass.__type !== 'class') {
            throw runtimeError('METHOD 只能用在類別上', line);
          }
          klass.methods[methodName] = methodClosure;
          return undefined;
        }
        case OP.THROW: {
          var thrown = stack.pop();
          throw kvThrow(thrown,
            typeof thrown === 'string' ? thrown
              : '拋出的例外：' + display(thrown), line);
        }
        case OP.SETUP_TRY: {
          var tryOffset = readOperand(frame);
          handlers.push({
            frameIndex: frames.length - 1,
            ip: frame.ip + tryOffset,
            stackHeight: stack.length
          });
          return undefined;
        }
        case OP.POP_TRY:
          handlers.pop();
          return undefined;
        case OP.LEN: {
          a = stack.pop();
          if (typeof a === 'string') stack.push(codePoints(a).length);
          else if (isHeapObject(a) && a.__type === 'array') {
            stack.push(a.items.length);
          } else if (isHeapObject(a) && a.__type === 'map') {
            stack.push(Object.keys(a.entries).length);
          } else {
            throw runtimeError('len 只能用在陣列、字串或對映上，但收到' +
              describeType(a), line);
          }
          return undefined;
        }
        case OP.KEYS: {
          a = stack.pop();
          if (!isHeapObject(a) || a.__type !== 'map') {
            throw runtimeError('keys 只能用在對映上，但收到' +
              describeType(a), line);
          }
          stack.push(vm.alloc({
            __type: 'array', items: Object.keys(a.entries)
          }));
          return undefined;
        }
        case OP.TO_STRING:
          stack.push(display(stack.pop()));
          return undefined;
        case OP.ITERABLE:
          stack.push(iterableItems(stack.pop(), line));
          return undefined;
        default:
          throw runtimeError('未知的位元組碼指令：' + op, line);
      }
    }

    // ------------------------------------------------------------ public API
    function resultObject() {
      return {
        status: vm.status,
        value: vm.resultValue,
        error: vm.error,
        output: vm.output.slice(),
        stats: vm.stats()
      };
    }

    function continueExecution(mode, skipFirstBreakpoint) {
      if (frames.length === 0) return resultObject();
      vm.error = null;
      var result = executeLoop({
        mode: mode,
        stopDepth: 0,
        ignoreBreakpoints: false,
        skipFirstBreakpoint: skipFirstBreakpoint
      });
      if (result.status === 'done') {
        vm.status = 'done';
        vm.resultValue = result.value === undefined ? null : result.value;
      } else if (result.status === 'paused') {
        vm.status = 'paused';
      }
      // 'error' status/error were recorded by the loop.
      return resultObject();
    }

    vm.run = function (chunk) {
      if (!chunk || !Array.isArray(chunk.code)) {
        recordError('沒有可執行的程式碼', 1, '沒有可執行的程式碼');
        return resultObject();
      }
      stack.length = 0;
      frames.length = 0;
      handlers.length = 0;
      openUpvalues.length = 0;
      tempRoots.length = 0;
      vm.output = [];
      vm.error = null;
      vm.resultValue = null;
      vm.status = 'ready';
      steps = 0;
      pauseRequested = false;
      lastBreakpointLine = null;
      var mainClosure = vm.alloc({
        __type: 'closure', chunk: chunk, upvalues: []
      });
      stack.push(null); // slot 0 of the script frame
      pushFrame(mainClosure, 0, false, 1);
      return continueExecution('run', false);
    };

    vm.resume = function () {
      if (vm.status === 'done' || vm.status === 'error') {
        return resultObject();
      }
      return continueExecution('run', true);
    };

    vm.step = function () {
      if (vm.status === 'done' || vm.status === 'error') {
        return resultObject();
      }
      return continueExecution('step', true);
    };

    vm.stepOver = function () {
      if (vm.status === 'done' || vm.status === 'error') {
        return resultObject();
      }
      return continueExecution('stepOver', true);
    };

    vm.pause = function () {
      pauseRequested = true;
    };

    vm.setBreakpoint = function (line) {
      vm.breakpoints.add(line);
    };
    vm.clearBreakpoint = function (line) {
      vm.breakpoints.delete(line);
    };
    vm.clearBreakpoints = function () {
      vm.breakpoints.clear();
    };

    vm.stats = function () {
      return {
        steps: steps,
        gcRuns: gcRuns,
        heapObjects: vm.heapSet.size,
        totalAllocated: totalAllocated,
        totalCollected: totalCollected
      };
    };

    vm.state = function () {
      var frameInfos = frames.map(function (frame, frameIndex) {
        var locals = {};
        var nextSlotStart = frameIndex + 1 < frames.length
          ? frames[frameIndex + 1].slotStart : stack.length;
        var slotCount = Math.min(
          frame.chunk.localNames.length,
          Math.max(0, nextSlotStart - frame.slotStart));
        for (var slot = 0; slot < slotCount; slot++) {
          var name = frame.chunk.localNames[slot];
          if (!name || name.charAt(0) === '$') continue;
          locals[name] = display(stack[frame.slotStart + slot]);
        }
        return { fn: frame.chunk.name, line: frame.line, locals: locals };
      });
      var objects = vm.heapSet.size;
      return {
        status: vm.status,
        stack: stack.map(function (v) { return display(v); }),
        frames: frameInfos,
        heap: {
          objects: objects,
          bytes: objects * 96 + stack.length * 8, // rough estimate
          gcRuns: gcRuns,
          totalAllocated: totalAllocated,
          totalCollected: totalCollected
        },
        steps: steps
      };
    };

    vm.display = display;
    vm.truthy = truthy;
    vm.typeName = typeName;

    if (KOS.langStdlib && typeof KOS.langStdlib.install === 'function') {
      KOS.langStdlib.install(vm);
    }
    return vm;
  }

  KOS.langVM = {
    createVM: createVM,
    display: display,
    truthy: truthy,
    typeName: typeName
  };
})();
