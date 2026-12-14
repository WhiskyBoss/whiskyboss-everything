var KOS = globalThis.KOS || (globalThis.KOS = {});

/*
 * WhiskyBoss Lang — 語法分析器 (parser)
 *
 * 遞迴下降 parser，把 lang-lexer.js 的 token 串流轉成 AST。
 * 運算子優先序（低→高）：
 *   指派（右結合）< 三元 ?: < ||(or) < &&(and) < == !=
 *   < 比較 < 加減 < 乘除餘 < **（右結合）< 一元 - !(not)
 *   < 後綴呼叫／索引／成員 < 主要運算式
 * 其中 -2**2 解析為 -(2**2)，2**-1 的指數可帶一元運算子。
 *
 * 分號為可選的敘述終止符。錯誤回復採 panic-mode 同步：
 * 跳到下一個敘述邊界繼續解析，一次收集多個錯誤，
 * 訊息為繁體中文並附預期／實際找到的內容。parse() 永不拋例外。
 */
(function () {
  'use strict';

  var FALLBACK_KEYWORDS = [
    'let', 'const', 'fn', 'return', 'if', 'else', 'while', 'for', 'of',
    'break', 'continue', 'class', 'extends', 'new', 'this', 'super',
    'try', 'catch', 'throw', 'true', 'false', 'nil', 'and', 'or', 'not'
  ];

  var ASSIGN_OPS = {
    '=': true, '+=': true, '-=': true, '*=': true,
    '/=': true, '%=': true, '**=': true
  };

  // 同步時可作為敘述起點的關鍵字。
  var STATEMENT_STARTERS = {
    'let': true, 'const': true, 'fn': true, 'class': true,
    'if': true, 'while': true, 'for': true, 'try': true,
    'return': true, 'break': true, 'continue': true, 'throw': true
  };

  var MAX_DEPTH = 400;

  function ParseError(message, line, col) {
    this.message = message;
    this.line = line;
    this.col = col;
    this.isParseError = true;
  }

  function Parser(tokens, errors) {
    this.tokens = tokens;
    this.pos = 0;
    this.errors = errors;      // 與 lexer 錯誤合併後的陣列
    this.depth = 0;            // 運算式巢狀深度保護
    this.programBody = [];     // 即使中途失敗也能回傳部分 AST
  }

  // ---------- token 串流基本操作 ----------

  Parser.prototype.peek = function () {
    return this.tokens[this.pos];
  };

  Parser.prototype.peekAt = function (offset) {
    var index = this.pos + offset;
    if (index >= this.tokens.length) index = this.tokens.length - 1;
    return this.tokens[index];
  };

  Parser.prototype.previous = function () {
    return this.tokens[this.pos - 1];
  };

  Parser.prototype.atEnd = function () {
    return this.peek().type === 'eof';
  };

  Parser.prototype.advance = function () {
    var tok = this.peek();
    if (tok.type !== 'eof') this.pos += 1;
    return tok;
  };

  Parser.prototype.checkOp = function (op) {
    var tok = this.peek();
    return tok.type === 'op' && tok.value === op;
  };

  Parser.prototype.checkKw = function (kw) {
    var tok = this.peek();
    return tok.type === 'kw' && tok.value === kw;
  };

  Parser.prototype.matchOp = function (op) {
    if (!this.checkOp(op)) return null;
    return this.advance();
  };

  Parser.prototype.matchKw = function (kw) {
    if (!this.checkKw(kw)) return null;
    return this.advance();
  };

  // 把 token 描述成人看得懂的文字，用於錯誤訊息。
  Parser.prototype.describe = function (tok) {
    switch (tok.type) {
      case 'eof': return '檔案結尾';
      case 'num': return '數字 ' + tok.value;
      case 'str': {
        var shown = tok.value.length > 16
          ? tok.value.slice(0, 16) + '…' : tok.value;
        return '字串 "' + shown + '"';
      }
      case 'ident': return '識別字 \'' + tok.value + '\'';
      case 'interp_start': return '\'${\'';
      case 'interp_end': return '\'}\'（字串插值結尾）';
      default: return '\'' + tok.value + '\'';
    }
  };

  Parser.prototype.fail = function (message, tok) {
    var at = tok || this.peek();
    throw new ParseError(message, at.line, at.col);
  };

  Parser.prototype.failExpected = function (what, tok) {
    var at = tok || this.peek();
    this.fail('預期 ' + what + '，但找到 ' + this.describe(at), at);
  };

  // 非致命錯誤：記錄後繼續解析目前的結構。
  Parser.prototype.report = function (message, tok) {
    var at = tok || this.peek();
    this.errors.push({ message: message, line: at.line, col: at.col });
  };

  Parser.prototype.consumeOp = function (op, what) {
    if (this.checkOp(op)) return this.advance();
    this.failExpected(what || ('\'' + op + '\''));
    return null; // 不會執行到（fail 會拋出）
  };

  Parser.prototype.consumeKw = function (kw, what) {
    if (this.checkKw(kw)) return this.advance();
    this.failExpected(what || ('\'' + kw + '\''));
    return null;
  };

  // 讀取一個識別字名稱；關鍵字不可當名稱用。
  Parser.prototype.consumeName = function (what) {
    var tok = this.peek();
    if (tok.type === 'ident') {
      this.advance();
      return tok;
    }
    if (tok.type === 'kw') {
      this.fail('\'' + tok.value + '\' 是保留關鍵字，不能當作' +
        (what || '名稱') + '使用', tok);
    }
    this.failExpected(what || '名稱');
    return null;
  };

  // 成員／方法／map 鍵名稱：允許關鍵字（例如 obj.class、{new: 1}）。
  Parser.prototype.consumeMemberName = function (what) {
    var tok = this.peek();
    if (tok.type === 'ident' || tok.type === 'kw') {
      this.advance();
      return tok;
    }
    this.failExpected(what || '成員名稱');
    return null;
  };

  Parser.prototype.node = function (kind, tok, fields) {
    var result = { kind: kind, line: tok.line, col: tok.col };
    for (var key in fields) {
      if (Object.prototype.hasOwnProperty.call(fields, key)) {
        result[key] = fields[key];
      }
    }
    return result;
  };

  Parser.prototype.optionalSemicolon = function () {
    this.matchOp(';');
  };

  // ---------- 錯誤回復 ----------

  // 跳到下一個敘述邊界：分號之後、'}' 之前、或敘述起點關鍵字之前。
  Parser.prototype.synchronize = function () {
    while (!this.atEnd()) {
      var prev = this.pos > 0 ? this.previous() : null;
      if (prev && prev.type === 'op' && prev.value === ';') return;
      var tok = this.peek();
      if (tok.type === 'op' && tok.value === '}') return;
      if (tok.type === 'kw' && STATEMENT_STARTERS[tok.value]) return;
      this.advance();
    }
  };

  Parser.prototype.handleError = function (err) {
    if (err && err.isParseError) {
      this.errors.push({
        message: err.message, line: err.line, col: err.col
      });
    } else if (err instanceof RangeError) {
      var tok = this.peek();
      this.errors.push({
        message: '程式巢狀結構太深，無法繼續分析',
        line: tok.line, col: tok.col
      });
    } else {
      var at = this.peek();
      this.errors.push({
        message: '語法分析發生內部錯誤：' +
          (err && err.message ? err.message : String(err)),
        line: at.line, col: at.col
      });
    }
  };

  // 解析一串敘述直到 EOF（程式頂層）或 '}'（區塊內）。
  // 每個敘述獨立回復，確保能收集多個錯誤且不會無限迴圈。
  Parser.prototype.parseStatementList = function (inBlock) {
    var body = [];
    while (!this.atEnd()) {
      if (inBlock && this.checkOp('}')) break;
      var before = this.pos;
      try {
        var stmt = this.parseStatement();
        if (stmt) body.push(stmt);
      } catch (err) {
        this.handleError(err);
        this.synchronize();
        // 同步後若完全沒前進（例如頂層多餘的 '}'），強制吃掉一個 token。
        if (this.pos === before && !this.atEnd() &&
            !(inBlock && this.checkOp('}'))) {
          this.advance();
        }
      }
    }
    return body;
  };

  Parser.prototype.parseProgram = function () {
    this.programBody = this.parseStatementList(false);
    return { kind: 'program', body: this.programBody, line: 1, col: 1 };
  };

  // '{' stmt* '}'，回傳敘述陣列。缺少 '}' 時報錯但不拋出，
  // 避免外層區塊連環報出同一個錯誤。
  Parser.prototype.parseBlock = function () {
    var open = this.consumeOp('{');
    var body = this.parseStatementList(true);
    if (!this.matchOp('}')) {
      this.report('預期 \'}\' 結束區塊，但找到 ' +
        this.describe(this.peek()), open);
    }
    return body;
  };

  // 控制結構的主體：大括號區塊，或單一敘述（包裝成陣列）。
  Parser.prototype.parseBody = function () {
    if (this.checkOp('{')) return this.parseBlock();
    if (this.matchOp(';')) return [];
    var stmt = this.parseStatement();
    return stmt ? [stmt] : [];
  };

  // ---------- 敘述 ----------

  Parser.prototype.parseStatement = function () {
    var tok = this.peek();

    if (tok.type === 'op') {
      if (tok.value === ';') {
        this.advance();
        return null; // 空敘述
      }
      if (tok.value === '{') {
        var body = this.parseBlock();
        return this.node('block', tok, { body: body });
      }
    }

    if (tok.type === 'kw') {
      switch (tok.value) {
        case 'let':
        case 'const':
          return this.parseVarDeclaration(false);
        case 'fn':
          // fn 後面接名稱是函數宣告；否則是函數運算式敘述。
          if (this.peekAt(1).type === 'ident') {
            return this.parseFunctionDeclaration();
          }
          break;
        case 'class':
          return this.parseClassDeclaration();
        case 'if':
          return this.parseIf();
        case 'while':
          return this.parseWhile();
        case 'for':
          return this.parseFor();
        case 'try':
          return this.parseTry();
        case 'return':
          return this.parseReturn();
        case 'break':
          return this.parseBreakContinue('break');
        case 'continue':
          return this.parseBreakContinue('continue');
        case 'throw':
          return this.parseThrow();
        default:
          break;
      }
    }

    return this.parseExpressionStatement();
  };

  Parser.prototype.parseExpressionStatement = function () {
    var expr = this.parseExpression();
    this.optionalSemicolon();
    return this.node('expr', expr, { expr: expr });
  };

  // let/const 宣告。inFor=true 時不吃分號（分號是 for 的分隔符）。
  Parser.prototype.parseVarDeclaration = function (inFor) {
    var kwTok = this.advance(); // let / const
    var nameTok = this.consumeName('變數名稱');
    var init = null;
    if (this.matchOp('=')) {
      init = this.parseAssignment();
    } else if (kwTok.value === 'const') {
      this.report('const 宣告必須提供初始值，例如 const x = 1;', nameTok);
    }
    if (!inFor) this.optionalSemicolon();
    return this.node(kwTok.value, kwTok, {
      name: nameTok.value,
      init: init
    });
  };

  Parser.prototype.parseFunctionDeclaration = function () {
    var fnTok = this.advance(); // fn
    var nameTok = this.consumeName('函數名稱');
    var rest = this.parseFunctionRest(fnTok);
    return this.node('fn', fnTok, {
      name: nameTok.value,
      params: rest.params,
      body: rest.body
    });
  };

  // 參數列 + 主體，函數宣告／運算式／方法共用。
  Parser.prototype.parseFunctionRest = function (fnTok) {
    var params = this.parseParams();
    if (!this.checkOp('{')) {
      this.failExpected('函數主體的 \'{\'');
    }
    var body = this.parseBlock();
    return { params: params, body: body, line: fnTok.line, col: fnTok.col };
  };

  Parser.prototype.parseParams = function () {
    this.consumeOp('(', '參數列的 \'(\'');
    var params = [];
    var seen = Object.create(null);
    if (this.matchOp(')')) return params;
    for (;;) {
      // 不支援 rest 參數 ...args：報錯後仍把名稱收進來回復。
      if (this.checkOp('.') && this.peekAt(1).value === '.' &&
          this.peekAt(2).value === '.') {
        this.report('不支援 rest 參數 \'...\'', this.peek());
        this.advance();
        this.advance();
        this.advance();
      }
      var nameTok = this.consumeName('參數名稱');
      if (seen[nameTok.value]) {
        this.report('參數名稱重複：\'' + nameTok.value + '\'', nameTok);
      }
      seen[nameTok.value] = true;
      params.push(nameTok.value);
      // 不支援預設參數值：報錯並丟棄預設值運算式。
      if (this.matchOp('=')) {
        this.report('不支援參數預設值', nameTok);
        this.parseAssignment();
      }
      if (this.matchOp(',')) {
        if (this.checkOp(')')) break; // 允許尾隨逗號
        continue;
      }
      break;
    }
    this.consumeOp(')', '參數列結尾的 \')\'');
    return params;
  };

  Parser.prototype.parseClassDeclaration = function () {
    var classTok = this.advance(); // class
    var nameTok = this.consumeName('類別名稱');
    var superclass = null;
    if (this.matchKw('extends')) {
      if (this.checkOp('{')) {
        this.failExpected('extends 之後的父類別運算式');
      }
      superclass = this.parseExpression();
    }
    this.consumeOp('{', '類別主體的 \'{\'');
    var methods = [];
    var seen = Object.create(null);
    while (!this.atEnd() && !this.checkOp('}')) {
      // 方法之間不需逗號；多餘的分號／逗號直接跳過。
      if (this.matchOp(';') || this.matchOp(',')) continue;
      var method = this.parseClassMethod();
      if (seen[method.name]) {
        this.report('方法名稱重複：\'' + method.name + '\'',
          { line: method.line, col: method.col });
      }
      seen[method.name] = true;
      methods.push(method);
    }
    if (!this.matchOp('}')) {
      this.report('預期 \'}\' 結束類別主體，但找到 ' +
        this.describe(this.peek()), classTok);
    }
    return this.node('class', classTok, {
      name: nameTok.value,
      superclass: superclass,
      methods: methods
    });
  };

  Parser.prototype.parseClassMethod = function () {
    var nameTok;
    var tok = this.peek();
    if (tok.type === 'str') {
      this.advance();
      nameTok = tok;
    } else {
      nameTok = this.consumeMemberName('方法名稱');
    }
    var params = this.parseParams();
    if (!this.checkOp('{')) {
      this.failExpected('方法主體的 \'{\'');
    }
    var body = this.parseBlock();
    return {
      name: nameTok.value,
      params: params,
      body: body,
      line: nameTok.line,
      col: nameTok.col
    };
  };

  Parser.prototype.parseCondition = function (keyword) {
    this.consumeOp('(', '\'' + keyword + '\' 之後的 \'(\'');
    var cond = this.parseExpression();
    this.consumeOp(')', '條件結尾的 \')\'');
    return cond;
  };

  Parser.prototype.parseIf = function () {
    var ifTok = this.advance(); // if
    var cond = this.parseCondition('if');
    var thenBody = this.parseBody();
    var elseBody = null;
    if (this.matchKw('else')) {
      if (this.checkKw('if')) {
        // else-if 鏈：else 分支就是一個 if 敘述。
        elseBody = [this.parseIf()];
      } else {
        elseBody = this.parseBody();
      }
    }
    return this.node('if', ifTok, {
      cond: cond,
      then: thenBody,
      else: elseBody
    });
  };

  Parser.prototype.parseWhile = function () {
    var whileTok = this.advance(); // while
    var cond = this.parseCondition('while');
    var body = this.parseBody();
    return this.node('while', whileTok, { cond: cond, body: body });
  };

  Parser.prototype.parseFor = function () {
    var forTok = this.advance(); // for
    this.consumeOp('(', '\'for\' 之後的 \'(\'');

    // for (let x of xs) / for (const x of xs)
    if (this.checkKw('let') || this.checkKw('const')) {
      var declKw = this.advance();
      var declName = this.consumeName('迴圈變數名稱');
      if (this.matchKw('of')) {
        var declIter = this.parseExpression();
        this.consumeOp(')', 'for-of 結尾的 \')\'');
        var declBody = this.parseBody();
        return this.node('forof', forTok, {
          name: declName.value,
          declare: true,
          iter: declIter,
          body: declBody
        });
      }
      // 經典 for：宣告是 init，之後必須是 ';'
      var declInit = null;
      if (this.matchOp('=')) {
        declInit = this.parseAssignment();
      } else if (declKw.value === 'const') {
        this.report('const 宣告必須提供初始值，例如 const x = 1;', declName);
      }
      var initStmt = this.node(declKw.value, declKw, {
        name: declName.value,
        init: declInit
      });
      this.consumeOp(';', 'for 迴圈 init 之後的 \';\'');
      return this.parseForRest(forTok, initStmt);
    }

    // for (x of xs)：不宣告，直接用既有變數。
    if (this.peek().type === 'ident' &&
        this.peekAt(1).type === 'kw' && this.peekAt(1).value === 'of') {
      var nameTok = this.advance();
      this.advance(); // of
      var iter = this.parseExpression();
      this.consumeOp(')', 'for-of 結尾的 \')\'');
      var body = this.parseBody();
      return this.node('forof', forTok, {
        name: nameTok.value,
        declare: false,
        iter: iter,
        body: body
      });
    }

    // 經典 for (init; cond; incr)
    var init = null;
    if (!this.checkOp(';')) {
      var initExpr = this.parseExpression();
      init = this.node('expr', initExpr, { expr: initExpr });
    }
    this.consumeOp(';', 'for 迴圈 init 之後的 \';\'');
    return this.parseForRest(forTok, init);
  };

  // 已吃掉第一個 ';' 之後，解析 cond; incr) body。
  Parser.prototype.parseForRest = function (forTok, init) {
    var cond = null;
    if (!this.checkOp(';')) {
      cond = this.parseExpression();
    }
    this.consumeOp(';', 'for 迴圈條件之後的 \';\'');
    var incr = null;
    if (!this.checkOp(')')) {
      incr = this.parseExpression();
    }
    this.consumeOp(')', 'for 迴圈結尾的 \')\'');
    var body = this.parseBody();
    return this.node('for', forTok, {
      init: init,
      cond: cond,
      incr: incr,
      body: body
    });
  };

  Parser.prototype.parseTry = function () {
    var tryTok = this.advance(); // try
    if (!this.checkOp('{')) {
      this.failExpected('\'try\' 之後區塊的 \'{\'');
    }
    var body = this.parseBlock();
    var catchName = null;
    var catchBody = [];
    if (!this.matchKw('catch')) {
      this.report('預期 \'catch\'，但找到 ' + this.describe(this.peek()) +
        '（try 必須搭配 catch）');
      return this.node('try', tryTok, {
        body: body,
        catchName: null,
        catchBody: catchBody
      });
    }
    if (this.matchOp('(')) {
      if (!this.checkOp(')')) {
        var nameTok = this.consumeName('catch 的錯誤變數名稱');
        catchName = nameTok.value;
      }
      this.consumeOp(')', 'catch 變數結尾的 \')\'');
    }
    if (!this.checkOp('{')) {
      this.failExpected('\'catch\' 之後區塊的 \'{\'');
    }
    catchBody = this.parseBlock();
    return this.node('try', tryTok, {
      body: body,
      catchName: catchName,
      catchBody: catchBody
    });
  };

  Parser.prototype.parseReturn = function () {
    var tok = this.advance(); // return
    var next = this.peek();
    var value = null;
    // return 後若同行有運算式才是回傳值；換行視為無值回傳，
    // 避免把下一行敘述誤吞成回傳值（分號可選的代價）。
    var hasValue = next.type !== 'eof' &&
      !(next.type === 'op' && (next.value === ';' || next.value === '}')) &&
      next.line === tok.line;
    if (hasValue) {
      value = this.parseExpression();
    }
    this.optionalSemicolon();
    return this.node('return', tok, { value: value });
  };

  Parser.prototype.parseBreakContinue = function (kind) {
    var tok = this.advance();
    var next = this.peek();
    if (next.type === 'ident' && next.line === tok.line) {
      this.report('不支援標籤（label），\'' + kind + '\' 之後不可接名稱',
        next);
      this.advance();
    }
    this.optionalSemicolon();
    return this.node(kind, tok, {});
  };

  Parser.prototype.parseThrow = function () {
    var tok = this.advance(); // throw
    var next = this.peek();
    if (next.type === 'eof' ||
        (next.type === 'op' && (next.value === ';' || next.value === '}'))) {
      this.fail('\'throw\' 之後必須有要拋出的值', tok);
    }
    var value = this.parseExpression();
    this.optionalSemicolon();
    return this.node('throw', tok, { value: value });
  };

  // ---------- 運算式 ----------

  Parser.prototype.parseExpression = function () {
    this.depth += 1;
    if (this.depth > MAX_DEPTH) {
      this.depth -= 1;
      this.fail('運算式巢狀太深');
    }
    try {
      return this.parseAssignment();
    } finally {
      this.depth -= 1;
    }
  };

  Parser.prototype.isAssignTarget = function (expr) {
    return expr.kind === 'ident' ||
      expr.kind === 'index' ||
      expr.kind === 'prop';
  };

  // 指派：右結合，目標必須是變數／索引／成員。
  Parser.prototype.parseAssignment = function () {
    var expr = this.parseTernary();
    var tok = this.peek();
    if (tok.type === 'op' && ASSIGN_OPS[tok.value]) {
      this.advance();
      if (!this.isAssignTarget(expr)) {
        this.report('無效的指派目標：只能指派給變數、索引或成員', tok);
      }
      var value = this.parseAssignment();
      return this.node('assign', expr, {
        target: expr,
        op: tok.value,
        value: value
      });
    }
    return expr;
  };

  Parser.prototype.parseTernary = function () {
    var cond = this.parseOr();
    var question = this.matchOp('?');
    if (!question) return cond;
    var thenExpr = this.parseAssignment();
    this.consumeOp(':', '三元運算子中間的 \':\'');
    var elseExpr = this.parseAssignment();
    return this.node('ternary', cond, {
      cond: cond,
      then: thenExpr,
      else: elseExpr
    });
  };

  // 二元運算子層級的共用骨架：左結合迴圈。
  // matchOperator() 回傳 {op, tok} 或 null。
  Parser.prototype.parseBinaryLevel = function (parseOperand, matchOperator) {
    var left = parseOperand.call(this);
    for (;;) {
      var matched = matchOperator.call(this);
      if (!matched) return left;
      var right = parseOperand.call(this);
      left = this.node('binary', left, {
        op: matched.op,
        left: left,
        right: right
      });
    }
  };

  Parser.prototype.matchBinaryOp = function (ops) {
    var tok = this.peek();
    if (tok.type === 'op' && ops.indexOf(tok.value) !== -1) {
      this.advance();
      return { op: tok.value, tok: tok };
    }
    return null;
  };

  Parser.prototype.parseOr = function () {
    return this.parseBinaryLevel(this.parseAnd, function () {
      var kwTok = this.matchKw('or');
      if (kwTok) return { op: '||', tok: kwTok };
      return this.matchBinaryOp(['||']);
    });
  };

  Parser.prototype.parseAnd = function () {
    return this.parseBinaryLevel(this.parseEquality, function () {
      var kwTok = this.matchKw('and');
      if (kwTok) return { op: '&&', tok: kwTok };
      return this.matchBinaryOp(['&&']);
    });
  };

  Parser.prototype.parseEquality = function () {
    return this.parseBinaryLevel(this.parseComparison, function () {
      return this.matchBinaryOp(['==', '!=']);
    });
  };

  Parser.prototype.parseComparison = function () {
    return this.parseBinaryLevel(this.parseAdditive, function () {
      return this.matchBinaryOp(['<', '<=', '>', '>=']);
    });
  };

  Parser.prototype.parseAdditive = function () {
    return this.parseBinaryLevel(this.parseMultiplicative, function () {
      return this.matchBinaryOp(['+', '-']);
    });
  };

  Parser.prototype.parseMultiplicative = function () {
    return this.parseBinaryLevel(this.parseFactor, function () {
      return this.matchBinaryOp(['*', '/', '%']);
    });
  };

  // 一元運算子與 ** 的交互：
  //   -2**2  -> -(2**2)   （一元運算子的運算元包含整個冪運算）
  //   2**-1  -> 2**(-1)   （指數可以是一元運算式）
  //   2**3**2 -> 2**(3**2)（右結合）
  Parser.prototype.parseFactor = function () {
    var tok = this.peek();
    if (tok.type === 'op' && (tok.value === '-' || tok.value === '!')) {
      this.advance();
      var operand = this.parseFactor();
      return this.node('unary', tok, { op: tok.value, operand: operand });
    }
    if (tok.type === 'kw' && tok.value === 'not') {
      this.advance();
      var notOperand = this.parseFactor();
      return this.node('unary', tok, { op: '!', operand: notOperand });
    }
    if (tok.type === 'op' && tok.value === '+') {
      // 一元正號視為無作用，直接回傳運算元（不產生節點）。
      this.advance();
      return this.parseFactor();
    }
    var left = this.parsePostfix();
    var powerTok = this.matchOp('**');
    if (powerTok) {
      var exponent = this.parseFactor();
      return this.node('binary', left, {
        op: '**',
        left: left,
        right: exponent
      });
    }
    return left;
  };

  // 後綴：呼叫、索引、成員存取，可任意串連 a.b().c[0].d()。
  Parser.prototype.parsePostfix = function () {
    var expr;
    if (this.checkKw('new')) {
      expr = this.parseNew();
    } else {
      expr = this.parsePrimary();
    }
    for (;;) {
      if (this.checkOp('(')) {
        var args = this.parseArguments();
        expr = this.node('call', expr, { callee: expr, args: args });
        continue;
      }
      if (this.checkOp('[')) {
        this.advance(); // '['
        var index = this.parseExpression();
        this.consumeOp(']', '索引結尾的 \']\'');
        expr = this.node('index', expr, { object: expr, index: index });
        continue;
      }
      if (this.checkOp('.')) {
        this.advance(); // '.'
        var nameTok = this.consumeMemberName('\'.\' 之後的成員名稱');
        expr = this.node('prop', expr, {
          object: expr,
          name: nameTok.value
        });
        continue;
      }
      return expr;
    }
  };

  // new Point(3, 4) / new ns.Point() / new Point（無括號時 args 為空）
  Parser.prototype.parseNew = function () {
    var newTok = this.advance(); // new
    var callee = this.parseNewCallee();
    var args = [];
    if (this.checkOp('(')) {
      args = this.parseArguments();
    }
    return this.node('new', newTok, { callee: callee, args: args });
  };

  // new 的被建構對象：主要運算式加上成員／索引串連，但不含呼叫，
  // 這樣 new A().m() 中 () 是建構參數、.m() 是後綴呼叫。
  Parser.prototype.parseNewCallee = function () {
    var expr;
    if (this.checkKw('new')) {
      expr = this.parseNew();
    } else {
      expr = this.parsePrimary();
    }
    for (;;) {
      if (this.checkOp('.')) {
        this.advance(); // '.'
        var nameTok = this.consumeMemberName('\'.\' 之後的成員名稱');
        expr = this.node('prop', expr, {
          object: expr,
          name: nameTok.value
        });
        continue;
      }
      if (this.checkOp('[')) {
        this.advance(); // '['
        var index = this.parseExpression();
        this.consumeOp(']', '索引結尾的 \']\'');
        expr = this.node('index', expr, { object: expr, index: index });
        continue;
      }
      return expr;
    }
  };

  Parser.prototype.parseArguments = function () {
    this.consumeOp('(');
    var args = [];
    if (this.matchOp(')')) return args;
    for (;;) {
      if (this.checkOp('.') && this.peekAt(1).value === '.' &&
          this.peekAt(2).value === '.') {
        this.report('不支援展開運算子 \'...\'', this.peek());
        this.advance();
        this.advance();
        this.advance();
      }
      args.push(this.parseAssignment());
      if (this.matchOp(',')) {
        if (this.checkOp(')')) break; // 尾隨逗號
        continue;
      }
      break;
    }
    this.consumeOp(')', '引數列結尾的 \')\'');
    return args;
  };

  // ---------- 主要運算式 ----------

  Parser.prototype.parsePrimary = function () {
    var tok = this.peek();

    if (tok.type === 'num') {
      this.advance();
      return this.node('num', tok, { value: tok.value });
    }

    if (tok.type === 'str' || tok.type === 'interp_start') {
      return this.parseStringLiteral();
    }

    if (tok.type === 'ident') {
      this.advance();
      return this.node('ident', tok, { name: tok.value });
    }

    if (tok.type === 'kw') {
      switch (tok.value) {
        case 'true':
          this.advance();
          return this.node('bool', tok, { value: true });
        case 'false':
          this.advance();
          return this.node('bool', tok, { value: false });
        case 'nil':
          this.advance();
          return this.node('nil', tok, {});
        case 'this':
          this.advance();
          return this.node('this', tok, {});
        case 'super':
          return this.parseSuper();
        case 'fn':
          return this.parseFunctionExpression();
        case 'class':
          this.fail('\'class\' 只能用於類別宣告，不能當作運算式', tok);
          break;
        case 'new':
          // 一般路徑由 parsePostfix 處理；走到這裡代表位置不對
          // （例如 new 的 callee 又是 new 已在 parseNewCallee 處理）。
          return this.parseNew();
        default:
          this.fail('預期運算式，但找到關鍵字 \'' + tok.value + '\'', tok);
      }
    }

    if (tok.type === 'op') {
      if (tok.value === '(') {
        this.advance();
        var inner = this.parseExpression();
        this.consumeOp(')', '括號運算式結尾的 \')\'');
        return inner;
      }
      if (tok.value === '[') {
        return this.parseArrayLiteral();
      }
      if (tok.value === '{') {
        return this.parseMapLiteral();
      }
    }

    this.failExpected('運算式');
    return null;
  };

  // 字串字面值與插值："hi ${name} bye" -> interp 節點，
  // parts 依序為 str 節點與插值運算式交錯。無插值時回傳 str 節點。
  Parser.prototype.parseStringLiteral = function () {
    var first = this.peek();
    var parts = [];
    var sawInterp = false;

    if (first.type === 'str') {
      this.advance();
      if (this.peek().type !== 'interp_start') {
        return this.node('str', first, { value: first.value });
      }
      if (first.value.length > 0) {
        parts.push(this.node('str', first, { value: first.value }));
      }
    }

    while (this.peek().type === 'interp_start') {
      sawInterp = true;
      this.advance(); // interp_start
      var expr = this.parseExpression();
      parts.push(expr);
      if (this.peek().type === 'interp_end') {
        this.advance();
      } else {
        this.failExpected('\'}\' 結束字串插值');
      }
      var next = this.peek();
      if (next.type === 'str') {
        this.advance();
        if (next.value.length > 0) {
          parts.push(this.node('str', next, { value: next.value }));
        }
      }
    }

    if (!sawInterp) {
      // 理論上不會走到這裡（上面已處理純字串），保底回傳空字串。
      return this.node('str', first, { value: '' });
    }
    return this.node('interp', first, { parts: parts });
  };

  Parser.prototype.parseArrayLiteral = function () {
    var open = this.advance(); // '['
    var elements = [];
    if (this.matchOp(']')) {
      return this.node('array', open, { elements: elements });
    }
    for (;;) {
      if (this.checkOp(',')) {
        // [1,,2] 的空洞：報錯並以 nil 佔位回復。
        this.report('陣列元素不可省略（不支援空洞）', this.peek());
        elements.push(this.node('nil', this.peek(), {}));
      } else {
        elements.push(this.parseAssignment());
      }
      if (this.matchOp(',')) {
        if (this.checkOp(']')) break; // 尾隨逗號
        continue;
      }
      break;
    }
    this.consumeOp(']', '陣列結尾的 \']\'');
    return this.node('array', open, { elements: elements });
  };

  // map 字面值 {a: 1, "b": 2}；鍵一律轉成字串。
  // 另外支援簡寫 {a}（等同 {a: a}）與方法簡寫 {f(x) { ... }}。
  Parser.prototype.parseMapLiteral = function () {
    var open = this.advance(); // '{'
    var pairs = [];
    if (this.matchOp('}')) {
      return this.node('map', open, { pairs: pairs });
    }
    for (;;) {
      var keyTok = this.peek();
      var key;
      if (keyTok.type === 'ident' || keyTok.type === 'kw') {
        this.advance();
        key = keyTok.value;
      } else if (keyTok.type === 'str') {
        this.advance();
        key = keyTok.value;
      } else if (keyTok.type === 'num') {
        this.advance();
        key = String(keyTok.value);
      } else {
        this.failExpected('map 的鍵（名稱或字串）');
      }

      if (this.matchOp(':')) {
        var value = this.parseAssignment();
        pairs.push([key, value]);
      } else if (this.checkOp('(')) {
        var rest = this.parseFunctionRest(keyTok);
        pairs.push([key, this.node('fnExpr', keyTok, {
          name: key,
          params: rest.params,
          body: rest.body
        })]);
      } else if (keyTok.type === 'ident') {
        pairs.push([key, this.node('ident', keyTok, { name: key })]);
      } else {
        this.failExpected('map 鍵之後的 \':\'');
      }

      if (this.matchOp(',')) {
        if (this.checkOp('}')) break; // 尾隨逗號
        continue;
      }
      break;
    }
    this.consumeOp('}', 'map 結尾的 \'}\'');
    return this.node('map', open, { pairs: pairs });
  };

  // super(args) 建構父類別；super.m(args) 呼叫父類別方法。
  // 裸的 super.m（沒呼叫）是語法錯誤。
  Parser.prototype.parseSuper = function () {
    var superTok = this.advance(); // super
    if (this.checkOp('(')) {
      var args = this.parseArguments();
      return this.node('super', superTok, { method: null, args: args });
    }
    if (this.matchOp('.')) {
      var nameTok = this.consumeMemberName('\'super.\' 之後的方法名稱');
      if (!this.checkOp('(')) {
        this.fail('\'super.' + nameTok.value +
          '\' 必須是方法呼叫，例如 super.' + nameTok.value + '()',
          nameTok);
      }
      var methodArgs = this.parseArguments();
      return this.node('super', superTok, {
        method: nameTok.value,
        args: methodArgs
      });
    }
    this.fail('\'super\' 之後必須是 \'(...)\' 或 \'.方法(...)\'', superTok);
    return null;
  };

  // 函數運算式（閉包）：fn(x) { ... } 或具名 fn fact(n) { ... }
  Parser.prototype.parseFunctionExpression = function () {
    var fnTok = this.advance(); // fn
    var name = null;
    if (this.peek().type === 'ident') {
      name = this.advance().value;
    }
    var rest = this.parseFunctionRest(fnTok);
    return this.node('fnExpr', fnTok, {
      name: name,
      params: rest.params,
      body: rest.body
    });
  };

  // ---------- 對外介面 ----------

  function parse(src) {
    var lexer = KOS.langLexer;
    if (!lexer || typeof lexer.tokenize !== 'function') {
      return {
        ast: { kind: 'program', body: [], line: 1, col: 1 },
        errors: [{
          message: '詞彙分析器尚未載入（lang-lexer.js）',
          line: 1,
          col: 1
        }]
      };
    }
    var text = src === null || src === undefined ? '' : String(src);
    var lexed = lexer.tokenize(text);
    var errors = lexed.errors.slice();
    var parser = new Parser(lexed.tokens, errors);
    var ast;
    try {
      ast = parser.parseProgram();
    } catch (err) {
      // parseStatementList 已逐敘述回復；這裡是最後保底，永不拋出。
      parser.handleError(err);
      ast = { kind: 'program', body: parser.programBody, line: 1, col: 1 };
    }
    return { ast: ast, errors: errors };
  }

  KOS.langParser = {
    parse: parse,
    KEYWORDS: (KOS.langLexer && KOS.langLexer.KEYWORDS)
      ? KOS.langLexer.KEYWORDS.slice()
      : FALLBACK_KEYWORDS.slice()
  };
})();
