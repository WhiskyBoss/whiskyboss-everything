var KOS = globalThis.KOS || (globalThis.KOS = {});
// WhiskyBoss Lang compiler: AST -> stack-machine bytecode chunk.
// Pure logic, no DOM. See SPEC.md "WhiskyBoss Lang" and the shared contract:
// chunk = {name, arity, code[], constants[], lines[], localNames[], upvalueCount}
// Slot 0 of every frame is the receiver (`this`) or the function itself;
// parameters start at slot 1. MAKE_CLOSURE is followed inline by
// upvalueCount (isLocal, index) descriptor pairs taken from the nested chunk.
(function () {
  'use strict';

  // ---------------------------------------------------------------- opcodes
  var OPCODE_NAMES = [
    'CONST', 'NIL', 'TRUE', 'FALSE', 'POP', 'DUP', 'SWAP', 'ROT3',
    'GET_LOCAL', 'SET_LOCAL', 'GET_UPVALUE', 'SET_UPVALUE',
    'GET_GLOBAL', 'SET_GLOBAL', 'DEFINE_GLOBAL',
    'ADD', 'SUB', 'MUL', 'DIV', 'MOD', 'POW', 'NEG', 'NOT',
    'EQ', 'NEQ', 'LT', 'LTE', 'GT', 'GTE',
    'JUMP', 'JUMP_IF_FALSE', 'JUMP_IF_TRUE',
    'JUMP_IF_FALSE_KEEP', 'JUMP_IF_TRUE_KEEP',
    'CALL', 'RETURN', 'MAKE_CLOSURE', 'CLOSE_UPVALUE',
    'BUILD_ARRAY', 'BUILD_MAP', 'INDEX', 'SET_INDEX',
    'GET_PROP', 'SET_PROP', 'INVOKE', 'INVOKE_SUPER',
    'CLASS', 'METHOD', 'THROW', 'SETUP_TRY', 'POP_TRY',
    'LEN', 'KEYS', 'TO_STRING', 'ITERABLE'
  ];
  var OPCODES = {};
  var OP_NAMES = [];
  OPCODE_NAMES.forEach(function (name, i) {
    OPCODES[name] = i;
    OP_NAMES[i] = name;
  });
  // Operand counts; MAKE_CLOSURE is variable length (-1) because the inline
  // upvalue descriptors follow its constant index.
  var OPERAND_COUNT = {};
  OPCODE_NAMES.forEach(function (name) { OPERAND_COUNT[name] = 0; });
  [
    'CONST', 'GET_LOCAL', 'SET_LOCAL', 'GET_UPVALUE', 'SET_UPVALUE',
    'GET_GLOBAL', 'SET_GLOBAL', 'DEFINE_GLOBAL',
    'JUMP', 'JUMP_IF_FALSE', 'JUMP_IF_TRUE',
    'JUMP_IF_FALSE_KEEP', 'JUMP_IF_TRUE_KEEP',
    'CALL', 'BUILD_ARRAY', 'BUILD_MAP', 'GET_PROP', 'SET_PROP',
    'CLASS', 'METHOD', 'SETUP_TRY'
  ].forEach(function (name) { OPERAND_COUNT[name] = 1; });
  OPERAND_COUNT.INVOKE = 2;
  OPERAND_COUNT.INVOKE_SUPER = 2;
  OPERAND_COUNT.MAKE_CLOSURE = -1;

  var JUMP_OPS = {
    JUMP: true, JUMP_IF_FALSE: true, JUMP_IF_TRUE: true,
    JUMP_IF_FALSE_KEEP: true, JUMP_IF_TRUE_KEEP: true, SETUP_TRY: true
  };

  function pad4(n) {
    var s = String(n);
    while (s.length < 4) s = '0' + s;
    return s;
  }

  function formatConstant(value) {
    if (value === null || value === undefined) return 'nil';
    if (typeof value === 'string') return JSON.stringify(value);
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (typeof value === 'object' && Array.isArray(value.code)) {
      return '<fn ' + value.name + '/' + value.arity + '>';
    }
    return String(value);
  }

  // ------------------------------------------------------------ disassembler
  function disassembleChunk(chunk, indent, out) {
    var pad = indent || '';
    out.push(pad + '== ' + chunk.name + ' (arity ' + chunk.arity +
      ', upvalues ' + chunk.upvalueCount + ', locals ' +
      chunk.localNames.length + ') ==');
    if (chunk.constants.length > 0) {
      out.push(pad + '-- constants --');
      chunk.constants.forEach(function (c, i) {
        out.push(pad + '  [' + i + '] ' + formatConstant(c));
      });
    }
    out.push(pad + '-- code --');
    var code = chunk.code;
    var i = 0;
    while (i < code.length) {
      var offset = i;
      var op = code[i++];
      var name = OP_NAMES[op] || ('OP_' + op);
      var operands = [];
      var extra = '';
      if (name === 'MAKE_CLOSURE') {
        var constIdx = code[i++];
        operands.push(constIdx);
        var nested = chunk.constants[constIdx];
        var pairs = [];
        if (nested && typeof nested.upvalueCount === 'number') {
          for (var u = 0; u < nested.upvalueCount; u++) {
            var isLocal = code[i++];
            var index = code[i++];
            pairs.push((isLocal ? 'local ' : 'upvalue ') + index);
          }
        }
        extra = '  ; ' + formatConstant(nested) +
          (pairs.length ? ' captures [' + pairs.join(', ') + ']' : '');
      } else {
        var count = OPERAND_COUNT[name] || 0;
        for (var k = 0; k < count; k++) operands.push(code[i++]);
        if (JUMP_OPS[name] && operands.length === 1) {
          extra = '  ; -> ' + pad4(i + operands[0]);
        } else if ((name === 'CONST' || name === 'GET_GLOBAL' ||
            name === 'SET_GLOBAL' || name === 'DEFINE_GLOBAL' ||
            name === 'GET_PROP' || name === 'SET_PROP' ||
            name === 'CLASS' || name === 'METHOD') && operands.length >= 1) {
          extra = '  ; ' + formatConstant(chunk.constants[operands[0]]);
        } else if ((name === 'INVOKE' || name === 'INVOKE_SUPER') &&
            operands.length >= 1) {
          extra = '  ; ' + formatConstant(chunk.constants[operands[0]]);
        } else if ((name === 'GET_LOCAL' || name === 'SET_LOCAL') &&
            chunk.localNames[operands[0]]) {
          extra = '  ; ' + chunk.localNames[operands[0]];
        }
      }
      var line = chunk.lines[offset];
      out.push(pad + pad4(offset) + '  ' + name +
        (operands.length ? ' ' + operands.join(' ') : '') +
        (line !== undefined ? ' ; line ' + line : '') + extra);
    }
    // Nested function chunks, recursively, indented one level.
    chunk.constants.forEach(function (c) {
      if (c && typeof c === 'object' && Array.isArray(c.code)) {
        out.push('');
        disassembleChunk(c, pad + '  ', out);
      }
    });
  }

  function disassemble(chunk) {
    if (!chunk || !Array.isArray(chunk.code)) {
      return '（無可反組譯的程式碼）';
    }
    var out = [];
    disassembleChunk(chunk, '', out);
    return out.join('\n');
  }

  // ---------------------------------------------------------------- compiler
  var MAX_LOCALS = 255;
  var MAX_ARGS = 255;
  var MAX_UPVALUES = 255;
  var MAX_CONSTANTS = 65535;

  function Compiler(enclosing, type, name, arity, shared) {
    this.enclosing = enclosing || null;
    this.type = type; // 'script' | 'function' | 'method' | 'initializer'
    this.shared = shared; // {errors, globalDecls:Map, tempCounter}
    this.chunk = {
      name: name,
      arity: arity,
      code: [],
      constants: [],
      lines: [],
      localNames: [],
      upvalueCount: 0
    };
    this.constantIndex = new Map();
    this.locals = [];
    this.upvalues = []; // {index, isLocal, isConst}
    this.scopeDepth = type === 'script' ? 0 : 1;
    this.loops = [];
    this.tryDepth = 0;
    this.currentLine = 1;
    this.currentCol = 1;
    // Lexical class context, inherited by nested functions so a closure
    // inside a method may still use this/super (captured as upvalues).
    this.classContext = enclosing ? enclosing.classContext : null;
    // Slot 0: receiver for methods, the function itself otherwise, nil in
    // the top-level script. Named fn expressions store their name here so
    // they can call themselves recursively.
    var slot0Name = '';
    if (type === 'method' || type === 'initializer') slot0Name = 'this';
    this.locals.push({
      name: slot0Name, depth: 0, isConst: true,
      initialized: true, isCaptured: false
    });
    this.chunk.localNames[0] = slot0Name || null;
  }

  Compiler.prototype.error = function (node, message) {
    this.shared.errors.push({
      message: message,
      line: node && node.line ? node.line : this.currentLine,
      col: node && node.col ? node.col : this.currentCol
    });
  };

  Compiler.prototype.setLine = function (node) {
    if (node && node.line) this.currentLine = node.line;
    if (node && node.col) this.currentCol = node.col;
  };

  Compiler.prototype.emit = function (op) {
    this.chunk.code.push(op);
    this.chunk.lines.push(this.currentLine);
    return this.chunk.code.length - 1;
  };

  Compiler.prototype.emit2 = function (op, operand) {
    this.emit(op);
    this.chunk.code.push(operand);
    this.chunk.lines.push(this.currentLine);
  };

  Compiler.prototype.emitJump = function (op) {
    this.emit(op);
    this.chunk.code.push(0x7fffffff); // placeholder, patched later
    this.chunk.lines.push(this.currentLine);
    return this.chunk.code.length - 1; // operand position
  };

  Compiler.prototype.patchJumpTo = function (operandPos, target) {
    // Jump offsets are relative to the instruction after the operand.
    this.chunk.code[operandPos] = target - (operandPos + 1);
  };

  Compiler.prototype.patchJump = function (operandPos) {
    this.patchJumpTo(operandPos, this.chunk.code.length);
  };

  Compiler.prototype.emitLoop = function (loopStart) {
    this.emit(OPCODES.JUMP);
    var offset = loopStart - (this.chunk.code.length + 1);
    this.chunk.code.push(offset);
    this.chunk.lines.push(this.currentLine);
  };

  Compiler.prototype.addConstant = function (value) {
    if (typeof value === 'number' || typeof value === 'string' ||
        typeof value === 'boolean' || value === null) {
      var key = typeof value + ':' + String(value);
      if (this.constantIndex.has(key)) return this.constantIndex.get(key);
      if (this.chunk.constants.length >= MAX_CONSTANTS) {
        this.error(null, '常數數量過多');
        return 0;
      }
      var idx = this.chunk.constants.length;
      this.chunk.constants.push(value);
      this.constantIndex.set(key, idx);
      return idx;
    }
    // Nested chunks are never deduplicated.
    this.chunk.constants.push(value);
    return this.chunk.constants.length - 1;
  };

  Compiler.prototype.emitConstant = function (value) {
    this.emit2(OPCODES.CONST, this.addConstant(value));
  };

  Compiler.prototype.nameConstant = function (name) {
    return this.addConstant(String(name));
  };

  // ------------------------------------------------------------- scopes
  Compiler.prototype.beginScope = function () {
    this.scopeDepth++;
  };

  Compiler.prototype.endScope = function () {
    this.scopeDepth--;
    while (this.locals.length > 1 &&
        this.locals[this.locals.length - 1].depth > this.scopeDepth) {
      var local = this.locals.pop();
      this.emit(local.isCaptured ? OPCODES.CLOSE_UPVALUE : OPCODES.POP);
    }
  };

  Compiler.prototype.addLocal = function (name, isConst, node) {
    if (this.locals.length >= MAX_LOCALS) {
      this.error(node, '區域變數數量過多（上限 ' + MAX_LOCALS + ' 個）');
    }
    this.locals.push({
      name: name, depth: this.scopeDepth, isConst: !!isConst,
      initialized: false, isCaptured: false
    });
    var slot = this.locals.length - 1;
    this.chunk.localNames[slot] = name;
    return slot;
  };

  Compiler.prototype.tempName = function (base) {
    this.shared.tempCounter++;
    return '$' + base + this.shared.tempCounter;
  };

  // Declares a variable in the current scope. Returns the local slot, or
  // -1 for a top-level (global) declaration. The value is expected to be
  // pushed by the caller afterwards and becomes the slot / is stored by
  // defineVariable.
  Compiler.prototype.declareVariable = function (name, isConst, node) {
    if (this.scopeDepth === 0) {
      if (this.shared.globalDecls.has(name)) {
        this.error(node, "變數 '" + name + "' 已在此範圍宣告過，不能重複宣告");
      } else {
        this.shared.globalDecls.set(name, { isConst: !!isConst });
      }
      return -1;
    }
    for (var i = this.locals.length - 1; i >= 0; i--) {
      var local = this.locals[i];
      if (local.depth < this.scopeDepth) break;
      if (local.name === name) {
        this.error(node, "變數 '" + name + "' 已在此範圍宣告過，不能重複宣告");
        break;
      }
    }
    return this.addLocal(name, isConst, node);
  };

  Compiler.prototype.defineVariable = function (slot, name) {
    if (this.scopeDepth === 0) {
      this.emit2(OPCODES.DEFINE_GLOBAL, this.nameConstant(name));
    } else if (slot >= 0) {
      this.locals[slot].initialized = true;
    }
  };

  // ------------------------------------------------------- name resolution
  Compiler.prototype.resolveLocal = function (name) {
    for (var i = this.locals.length - 1; i >= 0; i--) {
      if (this.locals[i].name === name && name !== '') return i;
    }
    return -1;
  };

  Compiler.prototype.addUpvalue = function (index, isLocal, isConst, node) {
    for (var i = 0; i < this.upvalues.length; i++) {
      var uv = this.upvalues[i];
      if (uv.index === index && uv.isLocal === isLocal) return i;
    }
    if (this.upvalues.length >= MAX_UPVALUES) {
      this.error(node, '捕獲的外部變數數量過多（上限 ' + MAX_UPVALUES + ' 個）');
      return 0;
    }
    this.upvalues.push({ index: index, isLocal: isLocal, isConst: !!isConst });
    this.chunk.upvalueCount = this.upvalues.length;
    return this.upvalues.length - 1;
  };

  Compiler.prototype.resolveUpvalue = function (name, node) {
    if (!this.enclosing) return null;
    var localSlot = this.enclosing.resolveLocal(name);
    if (localSlot !== -1) {
      var local = this.enclosing.locals[localSlot];
      local.isCaptured = true;
      var idx = this.addUpvalue(localSlot, true, local.isConst, node);
      return { kind: 'upvalue', index: idx, isConst: local.isConst };
    }
    var outer = this.enclosing.resolveUpvalue(name, node);
    if (outer) {
      var idx2 = this.addUpvalue(outer.index, false, outer.isConst, node);
      return { kind: 'upvalue', index: idx2, isConst: outer.isConst };
    }
    return null;
  };

  // Returns {kind:'local'|'upvalue'|'global', index?, name, isConst}.
  // Unresolved names are globals: reading one that was never defined is a
  // runtime error, which also lets stdlib globals work without the
  // compiler knowing about them.
  Compiler.prototype.resolveVariable = function (name, node) {
    var slot = this.resolveLocal(name);
    if (slot !== -1) {
      var local = this.locals[slot];
      if (!local.initialized) {
        this.error(node, "不能在變數 '" + name + "' 自己的初始值中使用它");
      }
      return { kind: 'local', index: slot, name: name, isConst: local.isConst };
    }
    var upvalue = this.resolveUpvalue(name, node);
    if (upvalue) {
      upvalue.name = name;
      return upvalue;
    }
    var globalDecl = this.shared.globalDecls.get(name);
    if (this.shared.initializingGlobals.get(name) === this) {
      this.error(node, "不能在變數 '" + name + "' 自己的初始值中使用它");
    }
    return {
      kind: 'global', name: name,
      isConst: !!(globalDecl && globalDecl.isConst)
    };
  };

  Compiler.prototype.loadVariable = function (res) {
    if (res.kind === 'local') this.emit2(OPCODES.GET_LOCAL, res.index);
    else if (res.kind === 'upvalue') this.emit2(OPCODES.GET_UPVALUE, res.index);
    else this.emit2(OPCODES.GET_GLOBAL, this.nameConstant(res.name));
  };

  // Stores the value on top of the stack, leaving it there (peek).
  Compiler.prototype.storeVariable = function (res, node) {
    if (res.isConst) {
      this.error(node, "不能指派給常數 '" + res.name + "'");
    }
    if (res.kind === 'local') this.emit2(OPCODES.SET_LOCAL, res.index);
    else if (res.kind === 'upvalue') this.emit2(OPCODES.SET_UPVALUE, res.index);
    else this.emit2(OPCODES.SET_GLOBAL, this.nameConstant(res.name));
  };

  // Emits cleanup for leaving a loop (break) or jumping to its next
  // iteration (continue): pop try handlers entered inside the loop, then
  // pop/close locals deeper than the depth the target expects. The
  // compile-time locals list is left untouched because compilation
  // continues in the same scope after the break/continue statement.
  Compiler.prototype.unwindForLoopJump = function (loop, isContinue) {
    var tries = this.tryDepth - loop.tryDepth;
    for (var t = 0; t < tries; t++) this.emit(OPCODES.POP_TRY);
    var keepDepth = isContinue ? loop.continueScopeDepth : loop.breakScopeDepth;
    for (var i = this.locals.length - 1; i >= 1; i--) {
      var local = this.locals[i];
      if (local.depth <= keepDepth) break;
      this.emit(local.isCaptured ? OPCODES.CLOSE_UPVALUE : OPCODES.POP);
    }
  };

  // ------------------------------------------------------------- functions
  // Compiles a fn declaration / fn expression / method body into a nested
  // chunk and emits MAKE_CLOSURE (+ inline upvalue descriptors) here.
  Compiler.prototype.compileFunction = function (node, type, name) {
    var params = node.params || [];
    if (params.length > MAX_ARGS) {
      this.error(node, '參數數量過多（上限 ' + MAX_ARGS + ' 個）');
    }
    var child = new Compiler(this, type, name || '<fn>', params.length,
      this.shared);
    child.currentLine = node.line || this.currentLine;
    // A named function expression can refer to itself: slot 0 holds the
    // function itself for plain calls, so name that slot.
    if (type === 'function' && node.kind === 'fnExpr' && node.name) {
      child.locals[0].name = node.name;
      child.chunk.localNames[0] = node.name;
    }
    for (var i = 0; i < params.length; i++) {
      var paramName = typeof params[i] === 'string'
        ? params[i] : (params[i] && params[i].name);
      var slot = child.declareVariable(paramName, false, node);
      if (slot >= 0) child.locals[slot].initialized = true;
    }
    child.compileBodyStatements(node.body);
    // Implicit return: initializers return `this`, others return nil.
    if (type === 'initializer') child.emit2(OPCODES.GET_LOCAL, 0);
    else child.emit(OPCODES.NIL);
    child.emit(OPCODES.RETURN);
    child.chunk.upvalueCount = child.upvalues.length;
    // Trim trailing empty local names for a tidier chunk/debugger view.
    while (child.chunk.localNames.length > 1 &&
        !child.chunk.localNames[child.chunk.localNames.length - 1]) {
      child.chunk.localNames.pop();
    }
    var constIdx = this.addConstant(child.chunk);
    this.setLine(node);
    this.emit2(OPCODES.MAKE_CLOSURE, constIdx);
    for (var u = 0; u < child.upvalues.length; u++) {
      var uv = child.upvalues[u];
      this.chunk.code.push(uv.isLocal ? 1 : 0);
      this.chunk.lines.push(this.currentLine);
      this.chunk.code.push(uv.index);
      this.chunk.lines.push(this.currentLine);
    }
    return child.chunk;
  };

  // Function/method/try-catch bodies: a block node's statements compile in
  // the current scope (parameters and top-level lets share one scope).
  Compiler.prototype.compileBodyStatements = function (body) {
    if (!body) return;
    var stmts = Array.isArray(body) ? body
      : (body.kind === 'block' ? (body.body || []) : [body]);
    for (var i = 0; i < stmts.length; i++) this.compileStatement(stmts[i]);
  };

  // A statement used as an if/loop body: blocks scope themselves; a lone
  // declaration gets its own scope so its locals are cleaned up (and
  // captured bindings closed) at the end of each iteration/branch.
  Compiler.prototype.compileScopedStatement = function (node) {
    if (!node) return;
    if (node.kind === 'block') {
      this.compileStatement(node);
      return;
    }
    // Bodies may arrive as a bare statement array (parser shape) rather
    // than a block node; either way they get their own scope.
    this.beginScope();
    if (Array.isArray(node)) this.compileBodyStatements(node);
    else this.compileStatement(node);
    this.endScope();
  };

  // ------------------------------------------------------------- statements
  Compiler.prototype.compileStatement = function (node) {
    if (!node) return;
    if (Array.isArray(node)) {
      this.beginScope();
      this.compileBodyStatements(node);
      this.endScope();
      return;
    }
    this.setLine(node);
    switch (node.kind) {
      case 'program':
      case 'block': {
        if (node.kind === 'program') {
          this.compileBodyStatements(node.body);
        } else {
          this.beginScope();
          this.compileBodyStatements(node.body);
          this.endScope();
        }
        break;
      }
      case 'let':
      case 'const':
      case 'var': {
        var isConst = node.kind === 'const';
        var slot = this.declareVariable(node.name, isConst, node);
        if (this.scopeDepth === 0) {
          this.shared.initializingGlobals.set(node.name, this);
        }
        if (node.init) this.compileExpression(node.init);
        else {
          if (isConst) this.error(node, "常數 '" + node.name + "' 必須有初始值");
          this.emit(OPCODES.NIL);
        }
        if (this.scopeDepth === 0) {
          this.shared.initializingGlobals.delete(node.name);
        }
        this.setLine(node);
        this.defineVariable(slot, node.name);
        break;
      }
      case 'fn': {
        var fnSlot = this.declareVariable(node.name, false, node);
        // The closure may capture its own name (recursion) before the
        // slot is marked initialized; upvalue resolution allows that.
        this.compileFunction(node, 'function', node.name);
        this.setLine(node);
        this.defineVariable(fnSlot, node.name);
        break;
      }
      case 'class':
        this.compileClass(node);
        break;
      case 'if': {
        this.compileExpression(node.cond);
        var elseJump = this.emitJump(OPCODES.JUMP_IF_FALSE);
        this.compileScopedStatement(node.then);
        if (node.else) {
          var endJump = this.emitJump(OPCODES.JUMP);
          this.patchJump(elseJump);
          this.compileScopedStatement(node.else);
          this.patchJump(endJump);
        } else {
          this.patchJump(elseJump);
        }
        break;
      }
      case 'while':
        this.compileWhile(node);
        break;
      case 'for':
        this.compileFor(node);
        break;
      case 'forof':
        this.compileForOf(node);
        break;
      case 'return': {
        if (this.type === 'script') {
          this.error(node, "'return' 只能在函數中使用");
          if (node.value) { this.compileExpression(node.value); this.emit(OPCODES.POP); }
          break;
        }
        if (node.value) {
          this.compileExpression(node.value);
          if (this.type === 'initializer') {
            // init always returns `this`; the value is evaluated for its
            // side effects and discarded.
            this.emit(OPCODES.POP);
            this.emit2(OPCODES.GET_LOCAL, 0);
          }
        } else if (this.type === 'initializer') {
          this.emit2(OPCODES.GET_LOCAL, 0);
        } else {
          this.emit(OPCODES.NIL);
        }
        // Leave any try handlers active in this function. (The VM also
        // discards handlers of unwound frames as a safety net.)
        for (var t = 0; t < this.tryDepth; t++) this.emit(OPCODES.POP_TRY);
        this.emit(OPCODES.RETURN);
        break;
      }
      case 'break': {
        var loop = this.loops[this.loops.length - 1];
        if (!loop) {
          this.error(node, "'break' 只能在迴圈中使用");
          break;
        }
        this.unwindForLoopJump(loop, false);
        loop.breaks.push(this.emitJump(OPCODES.JUMP));
        break;
      }
      case 'continue': {
        var loop2 = this.loops[this.loops.length - 1];
        if (!loop2) {
          this.error(node, "'continue' 只能在迴圈中使用");
          break;
        }
        this.unwindForLoopJump(loop2, true);
        loop2.continues.push(this.emitJump(OPCODES.JUMP));
        break;
      }
      case 'try':
        this.compileTry(node);
        break;
      case 'throw': {
        if (node.value) this.compileExpression(node.value);
        else this.emit(OPCODES.NIL);
        this.setLine(node);
        this.emit(OPCODES.THROW);
        break;
      }
      case 'expr': {
        this.compileExpression(node.expr);
        this.setLine(node);
        this.emit(OPCODES.POP);
        break;
      }
      case 'empty':
        break;
      default:
        // Tolerate a bare expression node in statement position.
        if (this.isExpressionKind(node.kind)) {
          this.compileExpression(node);
          this.emit(OPCODES.POP);
        } else {
          this.error(node, '未知的陳述句種類：' + node.kind);
        }
        break;
    }
  };

  Compiler.prototype.isExpressionKind = function (kind) {
    return [
      'num', 'str', 'bool', 'nil', 'interp', 'ident', 'array', 'map',
      'unary', 'binary', 'ternary', 'assign', 'call', 'index', 'prop',
      'new', 'this', 'super', 'fnExpr'
    ].indexOf(kind) !== -1;
  };

  Compiler.prototype.compileWhile = function (node) {
    var loop = {
      breaks: [], continues: [], tryDepth: this.tryDepth,
      breakScopeDepth: this.scopeDepth,
      continueScopeDepth: this.scopeDepth
    };
    var loopStart = this.chunk.code.length;
    this.setLine(node);
    this.compileExpression(node.cond);
    var exitJump = this.emitJump(OPCODES.JUMP_IF_FALSE);
    this.loops.push(loop);
    this.compileScopedStatement(node.body);
    this.loops.pop();
    loop.continues.forEach(function (pos) {
      this.patchJumpTo(pos, loopStart);
    }, this);
    this.setLine(node);
    this.emitLoop(loopStart);
    this.patchJump(exitJump);
    loop.breaks.forEach(function (pos) { this.patchJump(pos); }, this);
  };

  Compiler.prototype.compileFor = function (node) {
    this.beginScope(); // loop scope holds the initializer variable
    if (node.init) {
      if (node.init.kind === 'let' || node.init.kind === 'const' ||
          node.init.kind === 'var' || node.init.kind === 'fn' ||
          node.init.kind === 'class') {
        this.compileStatement(node.init);
      } else if (node.init.kind === 'expr') {
        this.compileStatement(node.init);
      } else {
        this.compileExpression(node.init);
        this.emit(OPCODES.POP);
      }
    }
    // Per-iteration binding (JS let semantics): when the initializer
    // declares the loop variable, each iteration gets a fresh shadow
    // local copied from the loop variable, so closures capture distinct
    // values. Body writes copy back before the increment runs; continue
    // lands on the copy-back, break unwinds both bindings.
    var perIter = !!(node.init &&
      (node.init.kind === 'let' || node.init.kind === 'const'));
    var loopVarSlot = perIter ? this.resolveLocal(node.init.name) : -1;
    if (loopVarSlot < 0) perIter = false;
    var loop = {
      breaks: [], continues: [], tryDepth: this.tryDepth,
      breakScopeDepth: this.scopeDepth - 1, // break also drops loop var
      continueScopeDepth: perIter ? this.scopeDepth + 1 : this.scopeDepth
    };
    var loopStart = this.chunk.code.length;
    var exitJump = -1;
    this.setLine(node);
    if (node.cond) {
      this.compileExpression(node.cond);
      exitJump = this.emitJump(OPCODES.JUMP_IF_FALSE);
    }
    this.loops.push(loop);
    var shadowSlot = -1;
    if (perIter) {
      this.beginScope(); // iteration scope
      this.setLine(node);
      this.emit2(OPCODES.GET_LOCAL, loopVarSlot);
      shadowSlot = this.declareVariable(node.init.name,
        node.init.kind === 'const', node);
      if (shadowSlot >= 0) this.locals[shadowSlot].initialized = true;
    }
    this.compileScopedStatement(node.body);
    this.loops.pop();
    // Continue lands here: copy the iteration binding back, close it,
    // then run the increment expression.
    var continueTarget = this.chunk.code.length;
    if (perIter) {
      this.setLine(node);
      this.emit2(OPCODES.GET_LOCAL, shadowSlot);
      this.emit2(OPCODES.SET_LOCAL, loopVarSlot);
      this.emit(OPCODES.POP);
      this.endScope(); // iteration scope (closes captured shadow)
    }
    loop.continues.forEach(function (pos) {
      this.patchJumpTo(pos, continueTarget);
    }, this);
    if (node.incr) {
      this.compileExpression(node.incr);
      this.emit(OPCODES.POP);
    }
    this.setLine(node);
    this.emitLoop(loopStart);
    if (exitJump !== -1) this.patchJump(exitJump);
    this.endScope(); // drops the loop variable on normal exit
    // Break already unwound the loop variable, so it lands past endScope.
    loop.breaks.forEach(function (pos) { this.patchJump(pos); }, this);
  };

  Compiler.prototype.compileForOf = function (node) {
    // Desugared with hidden locals: $seq (array of items / chars / map
    // keys via ITERABLE) and $i (index), tested with LEN + INDEX.
    this.beginScope();
    this.compileExpression(node.iter);
    this.setLine(node);
    this.emit(OPCODES.ITERABLE);
    var seqSlot = this.addLocal(this.tempName('seq'), true, node);
    this.locals[seqSlot].initialized = true;
    this.emitConstant(0);
    var idxSlot = this.addLocal(this.tempName('i'), false, node);
    this.locals[idxSlot].initialized = true;

    var loop = {
      breaks: [], continues: [], tryDepth: this.tryDepth,
      breakScopeDepth: this.scopeDepth - 1,
      continueScopeDepth: this.scopeDepth
    };
    var loopStart = this.chunk.code.length;
    this.setLine(node);
    this.emit2(OPCODES.GET_LOCAL, idxSlot);
    this.emit2(OPCODES.GET_LOCAL, seqSlot);
    this.emit(OPCODES.LEN);
    this.emit(OPCODES.LT);
    var exitJump = this.emitJump(OPCODES.JUMP_IF_FALSE);

    this.loops.push(loop);
    // Fresh iteration scope: a declared loop variable is a new binding
    // every iteration, so closures capture distinct values. endScope (or
    // the break/continue unwind) closes its upvalue before the next round.
    this.beginScope();
    this.emit2(OPCODES.GET_LOCAL, seqSlot);
    this.emit2(OPCODES.GET_LOCAL, idxSlot);
    this.emit(OPCODES.INDEX);
    var declare = node.declare;
    if (declare) {
      var varSlot = this.declareVariable(node.name, declare === 'const', node);
      if (varSlot >= 0) this.locals[varSlot].initialized = true;
      else this.emit(OPCODES.POP); // cannot happen inside a scope
    } else {
      var res = this.resolveVariable(node.name, node);
      this.storeVariable(res, node);
      this.emit(OPCODES.POP);
    }
    this.compileScopedStatement(node.body);
    this.endScope(); // iteration scope
    this.loops.pop();

    var continueTarget = this.chunk.code.length;
    loop.continues.forEach(function (pos) {
      this.patchJumpTo(pos, continueTarget);
    }, this);
    this.setLine(node);
    this.emit2(OPCODES.GET_LOCAL, idxSlot);
    this.emitConstant(1);
    this.emit(OPCODES.ADD);
    this.emit2(OPCODES.SET_LOCAL, idxSlot);
    this.emit(OPCODES.POP);
    this.emitLoop(loopStart);
    this.patchJump(exitJump);
    this.endScope(); // hidden $seq / $i
    loop.breaks.forEach(function (pos) { this.patchJump(pos); }, this);
  };

  Compiler.prototype.compileTry = function (node) {
    var setupJump = this.emitJump(OPCODES.SETUP_TRY);
    this.tryDepth++;
    this.compileScopedStatement(node.body);
    this.tryDepth--;
    this.setLine(node);
    this.emit(OPCODES.POP_TRY);
    var endJump = this.emitJump(OPCODES.JUMP);
    // Catch entry: the VM has truncated the stack to the handler height
    // and pushed the thrown value.
    this.patchJump(setupJump);
    this.beginScope();
    if (node.catchName) {
      var slot = this.addLocal(node.catchName, false, node);
      this.locals[slot].initialized = true;
    } else {
      this.emit(OPCODES.POP);
    }
    // Catch body statements share the scope with the catch variable.
    if (node.catchBody) {
      if (node.catchBody.kind === 'block' || Array.isArray(node.catchBody)) {
        this.compileBodyStatements(node.catchBody);
      } else {
        this.compileStatement(node.catchBody);
      }
    }
    this.endScope();
    this.patchJump(endJump);
  };

  Compiler.prototype.compileClass = function (node) {
    var name = node.name;
    var classSlot = this.declareVariable(name, false, node);
    if (classSlot >= 0) {
      // Placeholder slot below the hidden `super` local; methods can
      // capture the class name and will see the finished class.
      this.emit(OPCODES.NIL);
      this.locals[classSlot].initialized = true;
    }
    // Superclass expression is evaluated in the enclosing context, so a
    // `super`/`this` inside it still refers to any outer class.
    if (node.superclass) this.compileExpression(node.superclass);
    else this.emit(OPCODES.NIL);
    this.setLine(node);
    this.beginScope();
    var superSlot = this.addLocal('super', true, node);
    this.locals[superSlot].initialized = true;
    this.emit(OPCODES.DUP);
    this.emit2(OPCODES.CLASS, this.nameConstant(name));
    var tempSlot = this.addLocal(this.tempName('class'), true, node);
    this.locals[tempSlot].initialized = true;

    var savedContext = this.classContext;
    this.classContext = {
      name: name, hasSuperclass: !!node.superclass
    };
    var seenMethods = {};
    var methods = node.methods || [];
    for (var i = 0; i < methods.length; i++) {
      var method = methods[i];
      this.setLine(method);
      if (seenMethods[method.name]) {
        this.error(method, "類別 '" + name + "' 的方法 '" + method.name +
          "' 重複定義");
      }
      seenMethods[method.name] = true;
      var type = method.name === 'init' ? 'initializer' : 'method';
      this.compileFunction(method, type, method.name);
      this.setLine(method);
      this.emit2(OPCODES.METHOD, this.nameConstant(method.name));
    }
    this.classContext = savedContext;

    // Publish the finished class, then drop the hidden locals. endScope
    // closes the `super` upvalue if any method captured it.
    this.setLine(node);
    this.emit2(OPCODES.GET_LOCAL, tempSlot);
    if (this.scopeDepth === 1 && classSlot === -1) {
      // Declared at top level (scopeDepth was 0 before beginScope).
      this.emit2(OPCODES.DEFINE_GLOBAL, this.nameConstant(name));
    } else if (classSlot >= 0) {
      this.emit2(OPCODES.SET_LOCAL, classSlot);
      this.emit(OPCODES.POP);
    } else {
      this.emit2(OPCODES.DEFINE_GLOBAL, this.nameConstant(name));
    }
    this.endScope();
  };

  // ------------------------------------------------------------ expressions
  var BINARY_OPS = {
    '+': 'ADD', '-': 'SUB', '*': 'MUL', '/': 'DIV', '%': 'MOD',
    '**': 'POW', '==': 'EQ', '===': 'EQ', '!=': 'NEQ', '!==': 'NEQ',
    '<': 'LT', '<=': 'LTE', '>': 'GT', '>=': 'GTE'
  };
  var COMPOUND_OPS = {
    '+=': 'ADD', '-=': 'SUB', '*=': 'MUL', '/=': 'DIV', '%=': 'MOD',
    '**=': 'POW'
  };

  Compiler.prototype.compileArguments = function (args, node) {
    args = args || [];
    if (args.length > MAX_ARGS) {
      this.error(node, '引數數量過多（上限 ' + MAX_ARGS + ' 個）');
    }
    for (var i = 0; i < args.length; i++) this.compileExpression(args[i]);
    return args.length;
  };

  // After a compound assignment the result sits on top of `count` hidden
  // temp locals. Move it into the first temp slot and pop the rest, so
  // the expression leaves exactly one value and the temps are gone.
  Compiler.prototype.finishTempScope = function (count) {
    var firstSlot = this.locals.length - count;
    this.emit2(OPCODES.SET_LOCAL, firstSlot);
    this.emit(OPCODES.POP); // the result copy
    for (var i = 1; i < count; i++) this.emit(OPCODES.POP);
    this.locals.length -= count;
    this.scopeDepth--;
  };

  Compiler.prototype.compileAssign = function (node) {
    var target = node.target;
    var op = node.op || '=';
    var compound = COMPOUND_OPS[op];
    if (op !== '=' && !compound) {
      this.error(node, '未知的指派運算子：' + op);
    }
    if (!target) {
      this.error(node, '指派缺少目標');
      this.compileExpression(node.value);
      return;
    }
    if (target.kind === 'ident') {
      var res = this.resolveVariable(target.name, target);
      if (compound) {
        this.loadVariable(res);
        this.compileExpression(node.value);
        this.setLine(node);
        this.emit(OPCODES[compound]);
      } else {
        this.compileExpression(node.value);
      }
      this.setLine(node);
      this.storeVariable(res, node); // reports const assignment
      return;
    }
    if (target.kind === 'index') {
      if (!compound) {
        this.compileExpression(target.object);
        this.compileExpression(target.index);
        this.compileExpression(node.value);
        this.setLine(node);
        this.emit(OPCODES.SET_INDEX);
        return;
      }
      // Receiver and index are evaluated exactly once into hidden temps.
      this.beginScope();
      this.compileExpression(target.object);
      var objSlot = this.addLocal(this.tempName('obj'), true, node);
      this.locals[objSlot].initialized = true;
      this.compileExpression(target.index);
      var idxSlot = this.addLocal(this.tempName('idx'), true, node);
      this.locals[idxSlot].initialized = true;
      this.emit2(OPCODES.GET_LOCAL, objSlot);
      this.emit2(OPCODES.GET_LOCAL, idxSlot);
      this.emit(OPCODES.INDEX);
      this.compileExpression(node.value);
      this.setLine(node);
      this.emit(OPCODES[compound]);
      this.emit2(OPCODES.GET_LOCAL, objSlot);
      this.emit2(OPCODES.GET_LOCAL, idxSlot);
      this.emit(OPCODES.ROT3); // result, obj, idx -> obj, idx, result
      this.emit(OPCODES.SET_INDEX);
      this.finishTempScope(2);
      return;
    }
    if (target.kind === 'prop') {
      if (!compound) {
        this.compileExpression(target.object);
        this.compileExpression(node.value);
        this.setLine(node);
        this.emit2(OPCODES.SET_PROP, this.nameConstant(target.name));
        return;
      }
      this.beginScope();
      this.compileExpression(target.object);
      var recvSlot = this.addLocal(this.tempName('obj'), true, node);
      this.locals[recvSlot].initialized = true;
      this.emit2(OPCODES.GET_LOCAL, recvSlot);
      this.emit2(OPCODES.GET_PROP, this.nameConstant(target.name));
      this.compileExpression(node.value);
      this.setLine(node);
      this.emit(OPCODES[compound]);
      this.emit2(OPCODES.GET_LOCAL, recvSlot);
      this.emit(OPCODES.SWAP); // result, obj -> obj, result
      this.emit2(OPCODES.SET_PROP, this.nameConstant(target.name));
      this.finishTempScope(1);
      return;
    }
    this.error(node, '無效的指派目標');
    this.compileExpression(node.value);
  };

  Compiler.prototype.compileExpression = function (node) {
    if (!node) {
      this.emit(OPCODES.NIL);
      return;
    }
    this.setLine(node);
    switch (node.kind) {
      case 'num':
        this.emitConstant(node.value);
        break;
      case 'str':
        this.emitConstant(node.value);
        break;
      case 'bool':
        this.emit(node.value ? OPCODES.TRUE : OPCODES.FALSE);
        break;
      case 'nil':
        this.emit(OPCODES.NIL);
        break;
      case 'interp': {
        // String interpolation is a concat chain; ADD coerces the other
        // operand with display() when one side is a string.
        this.emitConstant('');
        var parts = node.parts || [];
        for (var i = 0; i < parts.length; i++) {
          this.compileExpression(parts[i]);
          this.setLine(node);
          this.emit(OPCODES.ADD);
        }
        break;
      }
      case 'ident': {
        var res = this.resolveVariable(node.name, node);
        this.loadVariable(res);
        break;
      }
      case 'array': {
        var elements = node.elements || [];
        for (var a = 0; a < elements.length; a++) {
          this.compileExpression(elements[a]);
        }
        this.setLine(node);
        this.emit2(OPCODES.BUILD_ARRAY, elements.length);
        break;
      }
      case 'map': {
        var pairs = node.pairs || [];
        for (var m = 0; m < pairs.length; m++) {
          this.setLine(node);
          this.emitConstant(String(pairs[m][0]));
          this.compileExpression(pairs[m][1]);
        }
        this.setLine(node);
        this.emit2(OPCODES.BUILD_MAP, pairs.length);
        break;
      }
      case 'unary': {
        this.compileExpression(node.operand);
        this.setLine(node);
        if (node.op === '-') this.emit(OPCODES.NEG);
        else if (node.op === '!' || node.op === 'not') this.emit(OPCODES.NOT);
        else if (node.op === '+') { /* unary plus: value unchanged */ }
        else this.error(node, '未知的單元運算子：' + node.op);
        break;
      }
      case 'binary': {
        if (node.op === '&&' || node.op === 'and') {
          // Short-circuit, keeping the deciding operand as the result.
          this.compileExpression(node.left);
          var endAnd = this.emitJump(OPCODES.JUMP_IF_FALSE_KEEP);
          this.emit(OPCODES.POP);
          this.compileExpression(node.right);
          this.patchJump(endAnd);
        } else if (node.op === '||' || node.op === 'or') {
          this.compileExpression(node.left);
          var endOr = this.emitJump(OPCODES.JUMP_IF_TRUE_KEEP);
          this.emit(OPCODES.POP);
          this.compileExpression(node.right);
          this.patchJump(endOr);
        } else if (BINARY_OPS[node.op]) {
          this.compileExpression(node.left);
          this.compileExpression(node.right);
          this.setLine(node);
          this.emit(OPCODES[BINARY_OPS[node.op]]);
        } else {
          this.error(node, '未知的運算子：' + node.op);
          this.emit(OPCODES.NIL);
        }
        break;
      }
      case 'ternary': {
        this.compileExpression(node.cond);
        var elseJump = this.emitJump(OPCODES.JUMP_IF_FALSE);
        this.compileExpression(node.then);
        var endJump = this.emitJump(OPCODES.JUMP);
        this.patchJump(elseJump);
        this.compileExpression(node.else);
        this.patchJump(endJump);
        break;
      }
      case 'assign':
        this.compileAssign(node);
        break;
      case 'call': {
        if (node.callee && node.callee.kind === 'prop') {
          // Method call: INVOKE keeps the receiver for `this` binding
          // and also works for builtin methods / closure fields.
          this.compileExpression(node.callee.object);
          var argc = this.compileArguments(node.args, node);
          this.setLine(node);
          this.emit(OPCODES.INVOKE);
          this.chunk.code.push(this.nameConstant(node.callee.name));
          this.chunk.lines.push(this.currentLine);
          this.chunk.code.push(argc);
          this.chunk.lines.push(this.currentLine);
        } else {
          this.compileExpression(node.callee);
          var argc2 = this.compileArguments(node.args, node);
          this.setLine(node);
          this.emit2(OPCODES.CALL, argc2);
        }
        break;
      }
      case 'new': {
        // Calling a class constructs an instance, so `new` is just CALL.
        this.compileExpression(node.callee);
        var argc3 = this.compileArguments(node.args, node);
        this.setLine(node);
        this.emit2(OPCODES.CALL, argc3);
        break;
      }
      case 'index': {
        this.compileExpression(node.object);
        this.compileExpression(node.index);
        this.setLine(node);
        this.emit(OPCODES.INDEX);
        break;
      }
      case 'prop': {
        this.compileExpression(node.object);
        this.setLine(node);
        this.emit2(OPCODES.GET_PROP, this.nameConstant(node.name));
        break;
      }
      case 'this': {
        if (!this.classContext) {
          this.error(node, "'this' 只能在類別方法中使用");
          this.emit(OPCODES.NIL);
          break;
        }
        var thisRes = this.resolveVariable('this', node);
        if (thisRes.kind === 'global') {
          this.error(node, "'this' 只能在類別方法中使用");
          this.emit(OPCODES.NIL);
        } else {
          this.loadVariable(thisRes);
        }
        break;
      }
      case 'super': {
        if (!this.classContext) {
          this.error(node, "'super' 只能在類別方法中使用");
          this.emit(OPCODES.NIL);
          break;
        }
        if (!this.classContext.hasSuperclass) {
          this.error(node, "'super' 只能在有父類別的類別中使用");
          this.emit(OPCODES.NIL);
          break;
        }
        var superRes = this.resolveVariable('super', node);
        var selfRes = this.resolveVariable('this', node);
        this.loadVariable(superRes);
        this.loadVariable(selfRes);
        var sargc = this.compileArguments(node.args, node);
        this.setLine(node);
        this.emit(OPCODES.INVOKE_SUPER);
        // super(args) calls the superclass initializer.
        this.chunk.code.push(this.nameConstant(node.method || 'init'));
        this.chunk.lines.push(this.currentLine);
        this.chunk.code.push(sargc);
        this.chunk.lines.push(this.currentLine);
        break;
      }
      case 'fnExpr': {
        this.compileFunction(node, 'function', node.name || '<fn>');
        break;
      }
      default:
        this.error(node, '未知的運算式種類：' + node.kind);
        this.emit(OPCODES.NIL);
        break;
    }
  };

  // ------------------------------------------------------------------- API
  function compile(ast) {
    var shared = {
      errors: [],
      globalDecls: new Map(),
      initializingGlobals: new Map(),
      tempCounter: 0
    };
    var compiler = new Compiler(null, 'script', '<main>', 0, shared);
    if (!ast) {
      shared.errors.push({ message: '沒有可編譯的程式', line: 1, col: 1 });
      return { chunk: null, errors: shared.errors };
    }
    if (ast.kind === 'program') compiler.compileBodyStatements(ast.body);
    else compiler.compileStatement(ast);
    compiler.emit(OPCODES.NIL);
    compiler.emit(OPCODES.RETURN);
    compiler.chunk.upvalueCount = 0;
    if (shared.errors.length > 0) {
      return { chunk: null, errors: shared.errors };
    }
    return { chunk: compiler.chunk, errors: [] };
  }

  function compileSource(src) {
    if (!KOS.langParser || typeof KOS.langParser.parse !== 'function') {
      return {
        chunk: null,
        errors: [{ message: '解析器尚未載入', line: 1, col: 1 }]
      };
    }
    var parsed = KOS.langParser.parse(src);
    if (!parsed || (parsed.errors && parsed.errors.length > 0)) {
      return { chunk: null, errors: (parsed && parsed.errors) || [] };
    }
    return compile(parsed.ast);
  }

  KOS.langCompiler = {
    compile: compile,
    compileSource: compileSource,
    disassemble: disassemble,
    OPCODES: OPCODES,
    OPCODE_NAMES: OP_NAMES.slice()
  };
})();
